import { relative } from "node:path";
import { describe, expect, it } from "vitest";

import type { JsonValue, RestoreUnitResult, RuntimeUnitStates, UnitCodec } from "../../contracts/p2-shared-runtime.types";
import { CheckpointCoordinator, hashEnvelope, serializedEnvelope } from "../../src/checkpoint/checkpoint";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { fixtureState, stringCodec } from "./runtime-fixture";

// P4-CHECKPOINT-UNREADABLE-001: 読めない保存の file は名前を変えて残し、保存を続ける（TEST-PATH (1): owner の側の coordinator だけ）。

type Operation = "open" | "write" | "sync" | "close" | "rename" | "syncDirectory";
const encoder = new TextEncoder();
const nameOf = (path: string) => relative("/state", path); // 製品は node:path の join で組む（win32 では区切りが逆斜線）

class Files implements CheckpointFileSystem {
  readonly files = new Map<string, Uint8Array>();
  fail: Readonly<{ operation: Operation; nth: number; thenRead?: boolean }> | null = null;
  private readFails = false; // 失敗の次の読み取りを 1 回だけ誤りにする（照合が失敗し、同じ世代の試し直しに進む）
  atFailure: ReadonlyMap<string, Uint8Array> = new Map(); // 失敗させた時の file の写し
  stopAfter = Infinity; // この数の操作の後は何も起きない（プロセスが止まった形）
  onStop = (): void => {};
  onSynced = (): void => {};
  private readonly counts: Partial<Record<Operation, number>> = {};
  private total = 0;

  constructor(slots: Readonly<Record<string, Uint8Array>>) { for (const [name, bytes] of Object.entries(slots)) this.files.set(name, bytes); }

  private async step(operation: Operation): Promise<void> {
    if (++this.total > this.stopAfter) { this.onStop(); await new Promise(() => {}); }
    this.counts[operation] = (this.counts[operation] ?? 0) + 1;
    if (this.fail?.operation === operation && this.fail.nth === this.counts[operation]) {
      this.atFailure = new Map(this.files);
      this.readFails = this.fail.thenRead === true;
      throw new Error(`${operation} failed`);
    }
  }
  readFile(path: string): Uint8Array | null {
    if (this.readFails) { this.readFails = false; throw new Error("EIO"); }
    return this.files.get(nameOf(path)) ?? null;
  }
  unlinkSync(path: string): void { this.files.delete(nameOf(path)); }
  async mkdir(): Promise<void> {}
  async open(path: string) {
    await this.step("open");
    const name = nameOf(path);
    this.files.set(name, new Uint8Array());
    return { write: async (data: Uint8Array) => { await this.step("write"); this.files.set(name, data.slice()); },
      sync: () => this.step("sync"), close: () => this.step("close") };
  }
  async rename(from: string, to: string): Promise<void> {
    await this.step("rename");
    const source = nameOf(from), bytes = this.files.get(source);
    if (bytes == null) throw new Error("ENOENT");
    this.files.set(nameOf(to), bytes);
    this.files.delete(source);
  }
  async syncDirectory(): Promise<void> { await this.step("syncDirectory"); this.onSynced(); }
  names(): readonly string[] { return [...this.files.keys()].sort(); }
}

const slot = (schemaVersion: string, generation: number, payload: string) =>
  serializedEnvelope(hashEnvelope({ schemaVersion, unit: "U-F", generation, capturedAt: 1, payload, inputBoundary: null }));
const current = stringCodec("U-F").schemaVersion;

// One run over the files: the startup restore, then the saves as the owner runs them.
function start(files: Files, schemaVersion = current) {
  const codec: UnitCodec<RuntimeUnitStates["U-F"], JsonValue> = { ...stringCodec("U-F"), schemaVersion };
  const reasons: string[] = [];
  const coordinator = new CheckpointCoordinator("/state", { "U-F": codec }, files, () => ({ wallTimeMs: 5, monotonicMs: 5 }),
    (event) => { reasons.push(event.reason); });
  const restored = coordinator.restoreUnit("U-F");
  let generation = generationOf(restored);
  // 1 世代を、完了するまで照合と試し直しで続ける。返すのは途中の結果の種類。
  const save = async (value = `v${generation + 1}`): Promise<readonly string[]> => {
    generation += 1;
    const kinds: string[] = [], state = fixtureState({ "U-F": value }).units["U-F"], ids = { inputIds: ["input-1"], retryReason: "notRetry" as const };
    while (kinds.at(-1) !== "acknowledged" && kinds.length < 8) {
      const { request } = coordinator.capture("U-F", state, generation, "run", ids);
      if (request == null) throw new Error("checkpoint not captured");
      let { result } = await coordinator.executeCheckpoint(request, "run", ids.inputIds, "notRetry");
      coordinator.ended(result, false);
      kinds.push(result.kind);
      while (result.kind === "uncertain" && kinds.length < 8) {
        ({ result } = await coordinator.reconcile("U-F", request.attemptId));
        coordinator.ended(result, true);
        kinds.push(result.kind);
      }
    }
    return kinds;
  };
  return { restored, reasons, save, current: () => generation };
}
const generationOf = (result: RestoreUnitResult) => result.kind === "restored" ? result.envelope.generation : 0;

type Form = Readonly<{ slots: Readonly<Record<string, Uint8Array>>; restored: Readonly<Record<string, unknown>>; aside: Readonly<Record<string, string>> }>;
const broken = encoder.encode("broken"), torn = encoder.encode("{\"torn\":");
const forms: Readonly<Record<string, Form>> = {
  "(a) both of another version": { slots: { "U-F-A.json": slot("v0", 3, "a"), "U-F-B.json": slot("v9", 4, "b") },
    restored: { kind: "unavailable", reason: "unknownSchema" }, aside: { "U-F-A.json": "U-F-A.v0.unread.json", "U-F-B.json": "U-F-B.v9.unread.json" } },
  "(b) another version beside a readable one": { slots: { "U-F-A.json": slot("v0", 3, "a"), "U-F-B.json": slot(current, 2, "b") },
    restored: { kind: "restored", slot: "B" }, aside: { "U-F-A.json": "U-F-A.v0.unread.json" } },
  "(b') a broken one beside a readable one": { slots: { "U-F-A.json": slot(current, 2, "a"), "U-F-B.json": broken },
    restored: { kind: "restored", slot: "A" }, aside: { "U-F-B.json": "U-F-B.broken.unread.json" } },
  "(c) both broken": { slots: { "U-F-A.json": broken, "U-F-B.json": torn },
    restored: { kind: "unavailable", reason: "noValidSlot" }, aside: { "U-F-A.json": "U-F-A.broken.unread.json", "U-F-B.json": "U-F-B.broken.unread.json" } },
  "(d) only one, of another version": { slots: { "U-F-A.json": slot("v0", 3, "a") },
    restored: { kind: "unavailable", reason: "unknownSchema" }, aside: { "U-F-A.json": "U-F-A.v0.unread.json" } },
  "(d) only one, broken": { slots: { "U-F-B.json": broken },
    restored: { kind: "unavailable", reason: "noValidSlot" }, aside: { "U-F-B.json": "U-F-B.broken.unread.json" } },
  "(e) the same generation twice": { slots: { "U-F-A.json": slot(current, 5, "a"), "U-F-B.json": slot(current, 5, "b") },
    restored: { kind: "unavailable", reason: "conflictingGeneration" }, aside: { "U-F-A.json": "U-F-A.broken.unread.json", "U-F-B.json": "U-F-B.broken.unread.json" } },
};
// 読めなかった file が、全部、退避の名前に同じ byte で在り、元の名前には残っていない（AC02 (5)）。
function expectAside(files: Files, { slots, aside }: Form, label: string): void {
  for (const [name, kept] of Object.entries(aside)) {
    expect(files.files.get(kept), `${label} ${kept}`).toEqual(slots[name]);
    expect(files.files.get(name), `${label} ${name}`).not.toEqual(slots[name]);
  }
}

describe("P4-CHECKPOINT-UNREADABLE-001", () => {
  it("P4-CKU-T01 acceptance / AC01・AC02: every unreadable form keeps saving, restarts from the last save and keeps the bytes", async () => {
    for (const [label, form] of Object.entries(forms)) {
      const files = new Files(form.slots), run = start(files);
      expect(run.restored, label).toMatchObject(form.restored);
      expect([await run.save(), await run.save()], label).toEqual([["acknowledged"], ["acknowledged"]]);
      expectAside(files, form, label);
      expect(start(files).restored, label).toMatchObject({ kind: "restored", envelope: { generation: run.current(), payload: `v${run.current()}` } });
    }
  });

  it("P4-CKU-T03 contractBoundary / AC03: the aside name carries the version, is replaced by a newer one, and stays one name in the folder", async () => {
    const files = new Files({});
    const run = async (version: string, payload: string) => {
      const next = start(files, version);
      expect([await next.save(payload), await next.save(payload)]).toEqual([["acknowledged"], ["acknowledged"]]);
    };
    const payload = (name: string) => (JSON.parse(new TextDecoder().decode(files.files.get(name))) as { schemaVersion: string; payload: string });
    await run("v2", "first"); await run("v1", "second"); await run("v2", "third");
    const asides = ["U-F-A.v1.unread.json", "U-F-A.v2.unread.json", "U-F-B.v1.unread.json", "U-F-B.v2.unread.json"];
    expect(files.names()).toEqual(["U-F-A.json", ...asides.slice(0, 2), "U-F-B.json", ...asides.slice(2)]);
    expect(asides.map((name) => [payload(name).schemaVersion, payload(name).payload])).toEqual([["v1", "second"], ["v2", "first"], ["v1", "second"], ["v2", "first"]]);
    await run("v1", "fourth");
    expect(asides.map((name) => payload(name).payload)).toEqual(["second", "third", "second", "third"]);

    const damaged = new Files({ "U-F-A.json": broken });
    await start(damaged).save();
    damaged.files.set("U-F-A.json", torn);
    await start(damaged).save();
    expect(damaged.files.get("U-F-A.broken.unread.json")).toEqual(torn);

    const hostile = new Files({ "U-F-A.json": slot("../U-E-A.json", 1, "a"), "U-F-B.json": slot("版".repeat(65), 1, "b") });
    await start(hostile).save();
    expect(hostile.names()).toEqual(["U-F-A..._U-E-A.json.unread.json", "U-F-A.json", `U-F-B.${"_".repeat(64)}.unread.json`].sort());
    const unnamed = new Files({ "U-F-A.json": slot("", 1, "a") });
    await start(unnamed).save();
    expect(unnamed.names()).toEqual(["U-F-A.broken.unread.json", "U-F-B.json"]);
  });

  it("P4-CKU-T04 contractBoundary / AC02 (2)-(5): one failed operation or a stop between two never loses an unreadable file", async () => {
    const faults = [["write", 1], ["sync", 1], ["close", 1], ["rename", 1], ["rename", 2], ["rename", 3],
      ["rename", 2, true], ["rename", 3, true]] as const;
    for (const [name, form] of Object.entries(forms)) {
      for (const [operation, nth, thenRead] of faults) {
        const label = `${name} ${operation} ${nth}${thenRead === true ? " and the next read" : ""}`, files = new Files(form.slots), run = start(files);
        files.fail = { operation, nth, thenRead };
        const kinds = await run.save();
        expect(kinds.at(-1), label).toBe("acknowledged");
        if (operation !== "rename") {
          // 名前替えの前の失敗では、どの file も動いていない。
          expect(kinds, label).toEqual(["failed", "acknowledged"]);
          expect(Object.fromEntries([...files.atFailure].filter(([file]) => !file.endsWith(".tmp"))), label).toEqual(form.slots);
        }
        expectAside(files, form, label);
      }
      for (let stopAfter = 0; ; stopAfter += 1) {
        const label = `${name} stop ${stopAfter}`, files = new Files(form.slots), run = start(files);
        files.stopAfter = stopAfter;
        const stopped = new Promise<true>((resolve) => { files.onStop = () => resolve(true); });
        if (await Promise.race([stopped, run.save().then(() => false)]) === false) break;
        const left = new Files(Object.fromEntries(files.files));
        for (const [slotName, kept] of Object.entries(form.aside))
          expect([left.files.get(slotName), left.files.get(kept)], label).toContainEqual(form.slots[slotName]);
        const next = start(left);
        expect(next.restored.kind, label).not.toBe("empty");
        expect((await next.save()).at(-1), label).toBe("acknowledged");
        expect(start(left).restored, label).toMatchObject({ kind: "restored", envelope: { generation: next.current() } });
      }
    }
    // 照合の最後の読み直しで、もう片方が初めて読めなくなった時も、退避を終えてから完了にする。
    const late: Form = { slots: { "U-F-A.json": broken }, restored: {}, aside: { "U-F-A.json": "U-F-A.broken.unread.json" } };
    const readable = new Files({ "U-F-A.json": slot(current, 2, "a") }), reread = start(readable);
    readable.fail = { operation: "syncDirectory", nth: 1 };
    readable.onSynced = () => { readable.files.set("U-F-A.json", broken); readable.onSynced = () => {}; };
    expect(await reread.save()).toEqual(["uncertain", "failed", "acknowledged"]);
    expectAside(readable, late, "late");
    expect(start(readable).restored).toMatchObject({ kind: "restored", slot: "B", envelope: { generation: 3 } });
    // AC07 (7): 新しい保存を置いた後、もう 1 つの退避の前に止まり、世代が同じなら、また空から始まって最初の退避が置き換わる。
    const files = new Files({ "U-F-A.json": slot(current, 1, "a"), "U-F-B.json": slot(current, 1, "b") });
    files.stopAfter = 6; // open・write・sync・close・退避・名前替え
    const stopped = new Promise<void>((resolve) => { files.onStop = resolve; });
    void start(files).save("new");
    await stopped;
    const placed = files.files.get("U-F-A.json"), left = new Files(Object.fromEntries(files.files)), next = start(left);
    expect(next.restored).toEqual({ kind: "unavailable", reason: "conflictingGeneration" });
    await next.save("after");
    expect(left.files.get("U-F-A.broken.unread.json")).toEqual(placed);
    expect(left.files.get("U-F-B.broken.unread.json")).toEqual(slot(current, 1, "b"));
  });

  it("P4-CKU-T05 acceptance / AC04: a broken slot beside the restored one is diagnosed once, whichever side is newer", () => {
    const readable = (generation: number) => slot(current, generation, "v");
    for (const [slots, count] of [
      [{ "U-F-A.json": readable(1), "U-F-B.json": broken }, 1], [{ "U-F-A.json": broken, "U-F-B.json": readable(2) }, 1],
      [{ "U-F-A.json": readable(1), "U-F-B.json": readable(2) }, 0], [{ "U-F-A.json": readable(1) }, 0],
    ] as const) {
      const run = start(new Files(slots));
      expect([run.restored.kind, run.reasons]).toEqual(["restored", Array.from({ length: count }, () => "checkpointRestoreRejected")]);
    }
  });
});
