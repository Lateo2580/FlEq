import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import type { ClockReading } from "../../contracts/p2-shared-runtime.types";
import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { envelope, harnessedRoot, startHarness, submit, unitBodies } from "../execution-split/owner-harness";

// P3-EEW-CONFIRM-001: U-E の 10 分の確認（AC01〜AC03・AC07）を、製品の publisher と in-process の owner（TEST-PATH (2)）で通す。
// host の 1 秒の tick（root.tick の後に monitorOwners）と、host の断りの行（refuseInput が true なら boundaries.refused）を試験が呼ぶ。

class MemoryFiles implements CheckpointFileSystem {
  readonly files = new Map<string, Uint8Array>();
  unlinkSync(path: string): void { this.files.delete(path); }
  readFile(path: string): Uint8Array | null { return this.files.get(path) ?? null; }
  async mkdir(): Promise<void> {}
  async open(path: string): Promise<WritableCheckpoint> {
    let bytes = new Uint8Array();
    return { write: async (value) => { bytes = value.slice(); }, sync: async () => {}, close: async () => { this.files.set(path, bytes); } };
  }
  async rename(from: string, to: string): Promise<void> { this.files.set(to, this.files.get(from)!); this.files.delete(from); }
  async syncDirectory(): Promise<void> {}
}
class MemoryDiagnostics implements DiagnosticFileSystem {
  readonly lines = new Map<string, string>();
  async mkdir(): Promise<void> {}
  async appendFile(path: string, data: string): Promise<void> { this.lines.set(path, (this.lines.get(path) ?? "") + data); }
  async readLastByte(path: string): Promise<number | null> { return Buffer.from(this.lines.get(path) ?? "").at(-1) ?? null; }
  async writeFile(path: string, data: string): Promise<void> { this.lines.set(path, data); }
  async rename(from: string, to: string): Promise<void> { this.lines.set(to, this.lines.get(from) ?? ""); this.lines.delete(from); }
  async readFile(path: string): Promise<string> { return this.lines.get(path) ?? ""; }
  async files(): Promise<readonly { name: string; size: number; mtimeMs: number }[]> { return []; }
  async unlink(path: string): Promise<void> { this.lines.delete(path); }
}

const config = { appName: "fleq-ecf", stateDirectory: "ecf-state", legacyAppName: "fleq", legacyStateDirectory: "legacy-state",
  diagnosticDirectory: "ecf-diagnostics" } as const;
// 場面の時刻は 2026/12/19 の日本時間。
const DAY = Date.parse("2026-12-19T00:00:00+09:00");
const at = (hms: string) => { const [hour, minute, second] = hms.split(":").map(Number); return DAY + ((hour * 60 + minute) * 60 + second) * 1_000; };
const ORIGIN = at("06:59:00");
const VXSE45_XML = readFileSync("test/fixtures/77_01_04_240613_VXSE45.xml", "utf8");
// fixture の時刻を、受ける時刻が ReportDateTime になるよう同じ幅でずらす（古い報は EEW の unit がカードにしない）。
const jst = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 19) + "+09:00";
const vxse45 = (hms: string) => {
  const delta = at(hms) - Date.parse("2024-04-17T23:14:59+09:00");
  return Buffer.from(VXSE45_XML.replace(/2024-04-17T\d\d:\d\d:\d\d(\+09:00|Z)/g, (time, zone: string) =>
    zone === "Z" ? new Date(Date.parse(time) + delta).toISOString().slice(0, 19) + "Z" : jst(Date.parse(time) + delta)));
};
// EventID を外した通常の VXSE43（unit が断り、U-E の normal に unreadableReport を付ける。unreadable-order4.test.ts と同じ作り方）。
const UNREADABLE_VXSE43 = Buffer.from(readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8").replace(/<EventID>[^<]*<\/EventID>/, ""));

async function setup() {
  let now: ClockReading = { wallTimeMs: ORIGIN, monotonicMs: 1_000 };
  const snapshots: DisplaySnapshot[] = [];
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, checkpointFileSystem: new MemoryFiles(),
    diagnosticFileSystem: new MemoryDiagnostics(), display: { publish: (snapshot) => { snapshots.push(snapshot); } } });
  await startHarness(h, "ecf", now);
  let sequence = 0;
  h.root.attachSequence(() => ++sequence, () => sequence);
  h.root.watchEewWindow();
  let unhold: (() => void) | null = null;
  const t = {
    h, snapshots,
    move(hms: string) { now = { wallTimeMs: at(hms), monotonicMs: 1_000 + at(hms) - ORIGIN }; return now; },
    // host の 1 秒の tick と同じ順。
    async tick(hms: string) {
      t.move(hms);
      h.root.tick(now);
      h.root.setWorker(h.root.monitorOwners(now));
      await h.settle();
    },
    connect(hms: string, eew?: boolean) { t.move(hms); h.root.recordConnected(now.wallTimeMs, eew); },
    lose(hms: string) { h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: sequence, clock: t.move(hms) }); },
    // 急ぐ側の返信を止め、1 秒ずつ 7 回 tick して応答しないと判じさせる（from から from+7 秒）。
    async hang(from: string) {
      unhold = h.hold((place) => place === "urgent");
      const start = at(from);
      for (let second = 1; second <= 7; second += 1) {
        const time = new Date(start + second * 1_000 + 9 * 3_600_000).toISOString().slice(11, 19);
        await t.tick(time);
      }
    },
    // 止めた返信を戻し、時計を進めずに tick と monitorOwners を 1 回（healthy に戻る）。
    async resume(hms: string) {
      unhold?.(); unhold = null;
      h.release();
      await h.settle();
      await t.tick(hms);
    },
    // host の断りの行: refuseInput が true なら boundaries.refused。
    refuse(hms: string, headType = "VXSE45") {
      t.move(hms);
      const number = ++sequence, inputId = `input-${number}`;
      const { item } = envelope(h.root.state.runId, headType, inputId, headType === "VXSE45" ? vxse45(hms) : unitBodies["U-T"].body, now, number).payload;
      const refused = h.root.refuseInput(inputId, headType, now);
      if (refused) h.root.checkpoint.boundaries.refused(item, null);
      return refused;
    },
    async receive(hms: string, headType: string, body: Uint8Array) {
      t.move(hms);
      const number = ++sequence;
      await submit(h, envelope(h.root.state.runId, headType, `input-${number}`, body, now, number));
    },
    // 急ぐ側の返信を止めたまま入力を mailbox に入れる（owner が処理中・待ちのまま）。
    async park(hms: string, headType: string, body: Uint8Array) {
      unhold ??= h.hold((place) => place === "urgent");
      await t.receive(hms, headType, body);
    },
    stop(hms: string) { t.move(hms); h.root.ownerFailed("urgent", new Error("stopped")); },
    whole(operation: "normal" | "training" = "normal") { return h.root.state.confirmation.units["U-E"][operation].whole; },
    confirmedAt(operation: "normal" | "training" = "normal") { return h.root.state.confirmation.units["U-E"][operation].confirmedAt; },
    both() { return [t.whole("normal"), t.whole("training")].map((whole) => whole == null ? "confirmed" : "unconfirmed"); },
    line() { return snapshots.at(-1)?.current.eew.items[0].confirmation.state; },
  };
  return t;
}

describe("P3-ECF-T02 acceptance: a connection without the EEW classifications does not count (AC01 scene 2)", () => {
  it("unconfirmed past 10 minutes on the narrowed connection; 10 minutes after a connection with EEW, confirmed at that time", async () => {
    const t = await setup();
    t.connect("10:00:00", false);
    await t.tick("10:10:00");
    await t.tick("10:59:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    t.lose("10:59:30");
    t.connect("11:00:00", true);
    await t.tick("11:09:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("11:10:00");
    expect([t.both(), t.confirmedAt("normal"), t.confirmedAt("training")]).toEqual([["confirmed", "confirmed"], at("11:10:00"), at("11:10:00")]);
  });
});

describe("P3-ECF-T03 regression: an EEW refused before the confirmation (AC02 scene 1, ledger 194)", () => {
  it("unconfirmed until 7:19:59, confirmed at 7:20:00, 10 minutes after the owner answered again; later refusals republish nothing", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    // AC05: 応答しない 1 つの区間で断りが 21 件続いても、確認を外して射影を組み直すのは 1 回（root の射影の呼び出しを数える。
    // 公開の数では、同じ結果を射影が捨てるので重ねた組み直しが見えない）。
    const projected = vi.spyOn(t.h.root as unknown as { project: (...args: unknown[]) => void }, "project");
    for (let index = 0; index < 21; index += 1) expect(t.refuse("07:09:59")).toBe(true);
    expect(projected).toHaveBeenCalledTimes(1);
    projected.mockRestore();
    await t.resume("07:10:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:19:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:20:00");
    expect([t.both(), t.confirmedAt("normal"), t.confirmedAt("training")]).toEqual([["confirmed", "confirmed"], at("07:20:00"), at("07:20:00")]);
  });
});

describe("P3-ECF-T04 regression: an EEW refused after the confirmation (AC02 scene 2)", () => {
  it("the refusal at 7:11:59 unconfirms normal and training; confirmed again at 7:22:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.tick("07:10:00");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
    await t.hang("07:11:45");
    expect(t.refuse("07:11:59")).toBe(true);
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    expect(t.line()).toBe("unconfirmed");
    await t.resume("07:12:00");
    await t.tick("07:21:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:22:00");
    expect([t.both(), t.confirmedAt("normal")]).toEqual([["confirmed", "confirmed"], at("07:22:00")]);
  });
});

describe("P3-ECF-T05 acceptance: an unresponsive owner without a refused EEW (AC02 scene 3)", () => {
  it("confirmed at 7:10:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    await t.resume("07:10:00");
    expect([t.whole("normal"), t.confirmedAt("normal")]).toEqual([null, at("07:10:00")]);
  });

  it("AC02 (4): a refused VTSE41 of the same urgent owner leaves U-E confirmed at 7:10:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    expect(t.refuse("07:09:59", "VTSE41")).toBe(true);
    await t.resume("07:10:00");
    expect([t.whole("normal"), t.whole("training"), t.confirmedAt("normal")]).toEqual([null, null, at("07:10:00")]);
  });
});

describe("P3-ECF-T06 acceptance: the EEW received instead of refused (AC02 scene 4)", () => {
  it("one current EEW and normal confirmed at 7:10:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.receive("07:09:59", "VXSE45", vxse45("07:09:59"));
    expect(t.h.unit("U-E").current).toHaveLength(1);
    await t.tick("07:10:00");
    expect([t.whole("normal"), t.confirmedAt("normal")]).toEqual([null, at("07:10:00")]);
  });
});

describe("P3-ECF-T07 contractBoundary: the later of the connection and the owner's return (AC03)", () => {
  it("(i) across a cut, the owner's return is later: 7:21:59 unconfirmed, 7:22:00 confirmed", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    t.refuse("07:09:59");
    t.lose("07:10:30");
    t.connect("07:11:00");
    await t.resume("07:12:00");
    await t.tick("07:21:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:22:00");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
  });

  it("(ii) the owner returns while cut, the connection is later: 7:24:59 unconfirmed, 7:25:00 confirmed", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    t.refuse("07:09:59");
    t.lose("07:10:30");
    await t.resume("07:11:00");
    t.connect("07:15:00");
    await t.tick("07:24:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:25:00");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
  });

  it("(iii) the owner never answers again: unconfirmed at 7:30:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    t.refuse("07:09:59");
    for (const time of ["07:10:00", "07:20:00", "07:30:00"]) await t.tick(time);
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
  });

  it("(iv) a refusal and then a connection without EEW: unconfirmed after 7:22:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.hang("07:09:45");
    t.refuse("07:09:59");
    t.lose("07:10:30");
    t.connect("07:11:00", false);
    await t.resume("07:12:00");
    await t.tick("07:22:00");
    await t.tick("07:30:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
  });

  it("(v) the negative evidence after the connection stays: training confirmed at 7:20:00, normal not", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.receive("07:05:00", "VXSE43", UNREADABLE_VXSE43);
    expect(t.whole("normal")).toBe("unreadableReport");
    await t.hang("07:09:45");
    t.refuse("07:09:59");
    await t.resume("07:10:00");
    await t.tick("07:19:59");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:20:00");
    expect([t.both(), t.confirmedAt("training")]).toEqual([["unconfirmed", "confirmed"], at("07:20:00")]);
  });

  it("(vi) a refusal for the stopped owner: unconfirmed for the rest of the run, across a reconnection", async () => {
    const t = await setup();
    t.connect("07:00:00");
    t.stop("07:05:00");
    expect(t.refuse("07:09:59")).toBe(true);
    await t.tick("07:10:00");
    t.lose("07:20:00");
    t.connect("07:21:00");
    await t.tick("07:40:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
  });

  it("(vii) with a confirmed EEW card the stopped owner turns the line unconfirmed and it stays so (P4-RF-AC06 (9))", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.tick("07:10:00");
    await t.receive("07:11:00", "VXSE45", vxse45("07:11:00"));
    expect(t.h.unit("U-E").current).toHaveLength(1);
    t.stop("07:11:30");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
    expect(t.refuse("07:11:59")).toBe(true);
    expect(t.line()).toBe("unconfirmed");
    await t.tick("07:40:00");
    expect(t.line()).toBe("unconfirmed");
  });

  it("(viii) the overload's refusal is a cut as now, and alone it unconfirms nothing", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.tick("07:10:00");
    // host の overload の行が root に渡すのは recoveryRefused と boundaries.refused だけ（refuseInput を通らない）。
    // forecastGranted の接続で捨てる VXSE43 は host.test.ts の P3-ECF-T01（比べ）が host を通して見る。
    t.move("07:11:00");
    t.h.root.recoveryRefused("VXSE45");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
    t.lose("07:11:00");
    t.connect("07:11:05");
    await t.tick("07:21:04");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:21:05");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
  });
});

describe("P3-ECF-T08 regression: an EEW removed when the urgent owner stops (AC07, ledger 213)", () => {
  it("scene 1: the EEW in process at the stop keeps normal and training unconfirmed at 7:10:00 and 7:40:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.park("07:04:59", "VXSE45", vxse45("07:04:59"));
    t.stop("07:05:00");
    await t.tick("07:10:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    await t.tick("07:40:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
  });

  it("scene 2: only a VTSE41 removed, confirmed at 7:10:00", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.park("07:04:59", "VTSE41", unitBodies["U-T"].body);
    t.stop("07:05:00");
    await t.tick("07:10:00");
    expect([t.both(), t.confirmedAt("normal")]).toEqual([["confirmed", "confirmed"], at("07:10:00")]);
  });

  it("scene 3: an EEW waiting behind a VTSE41 unconfirms at the stop and stays so across a reconnection", async () => {
    const t = await setup();
    t.connect("07:00:00");
    await t.tick("07:10:00");
    expect(t.both()).toEqual(["confirmed", "confirmed"]);
    await t.park("07:15:00", "VTSE41", unitBodies["U-T"].body);
    await t.park("07:15:01", "VXSE45", vxse45("07:15:01"));
    expect(t.h.root.mailbox.stats(t.move("07:15:01").monotonicMs).pendingItems).toBe(1);
    t.stop("07:15:05");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
    t.lose("07:20:00");
    t.connect("07:21:00");
    await t.tick("07:40:00");
    expect(t.both()).toEqual(["unconfirmed", "unconfirmed"]);
  });
});
