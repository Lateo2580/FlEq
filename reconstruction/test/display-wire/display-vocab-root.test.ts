import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { ClockReading } from "../../contracts/p2-shared-runtime.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { walkStart } from "../../src/recovery/recovery";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { detailOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces } from "../../src/runtime/unit-coverage";
import { envelope, harnessedRoot, startHarness, submit } from "../execution-split/owner-harness";

// P4-DISPLAY-VOCAB-002 の P4-DV2-T02（P4-DV-T06 の full の列を composition root に通す）。保存と診断は手元の memory に置き、作者の設定と disk を読まない。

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

// 実際の不具合の再発防止 P4-DV2-AC02（台帳 147、P4-DV-T06 の列）。
describe("P4-DV2-T02 regression: the flood items through the composition root", () => {
  it("drops a restored flood collected by the shutdown finalization from activeCount, the vocabulary and the index", async () => {
    const R0 = Date.parse("2026-01-10T00:00:00Z"), HOUR = 3_600_000;
    const jst = (ms: number) => new Date(ms + 9 * HOUR).toISOString().replace(".000Z", "+09:00");
    const flood = (eventId: string, reported: number) => Buffer.from(readFileSync("test/fixtures/16_02_01_220728_VXKO50.xml", "utf8")
      .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`).replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(reported).toISOString()}`)
      .replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${jst(reported)}`).replace(/<TargetDateTime>[^<]*/, `<TargetDateTime>${jst(reported)}`));
    const files = new MemoryFiles(), wiresA: DisplayWireSnapshot[] = [], wiresB: DisplayWireSnapshot[] = [];
    let now: ClockReading = { wallTimeMs: R0 + 1_000, monotonicMs: 1_000 };
    // wall だけを動かし、monotonic は 1 秒ずつ進める（停止の段の期限は monotonic で数える、Q-DV2-DRAFT-FACTS (2)）。
    const shift = (wallTimeMs: number) => { now = { wallTimeMs, monotonicMs: now.monotonicMs + 1_000 }; return now; };
    const root = (wires: DisplayWireSnapshot[]) => harnessedRoot({ appName: "fleq-p4", legacyAppName: "fleq", stateDirectory: "dv2-t02", legacyStateDirectory: "dv2-t02-old", diagnosticDirectory: "dv2-t02-d" },
      linkedUnitCodecs, { clock: () => now, checkpointFileSystem: files, diagnosticFileSystem: new MemoryDiagnostics(),
        display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
    const activeCount = (wires: readonly DisplayWireSnapshot[], at = -1) => wires.at(at)!.current.flood.items[0].activeCount;
    const before = root(wiresA);
    await startHarness(before, "dv2-a", now);
    await submit(before, envelope("dv2-a", "VXKO50", "e1", flood("100000000001", R0), now, 1));
    expect(activeCount(wiresA)).toBe(1);
    // E1 の表示の期限を tick で越す。
    const e1 = before.unit("U-R").currents[0];
    if (e1.effective !== "active") throw new Error("e1");
    before.root.tick(shift(e1.retainUntil + 1_000));
    await before.settle();
    expect(activeCount(wiresA)).toBe(0);
    await submit(before, envelope("dv2-a", "VXKO50", "e2", flood("100000000002", now.wallTimeMs), now, 2));
    expect(activeCount(wiresA)).toBe(1);
    await before.root.driveCheckpoint();
    await before.settle();
    await before.root.diagnostics.flush();
    // 同じ保存先で起こし直して E2 を復元し、本文 0 件の取り直しを採用する（removal-loss.test.ts の P4-RL-AC04 (4) の形）。公開の列は root ごとに分け、A の列で B の公開の欠けを隠さない。起動の直後は B の列の先頭（復元の後の最初の公開）と末尾の両方を読む（P4-DISPLAY-VOCAB-003）。
    const after = root(wiresB);
    await startHarness(after, "dv2-b", shift(now.wallTimeMs + 1_000));
    expect([activeCount(wiresB, 0), activeCount(wiresB)]).toEqual([1, 1]);
    const e2 = after.unit("U-R").currents.find((item) => item.eventId === "100000000002");
    if (e2?.effective !== "active") throw new Error("e2");
    let sequence = 2;
    after.root.attachSequence(() => ++sequence, () => sequence);
    after.root.attachRecovery({ classifications: ["telegram.earthquake"] as const, walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })),
      fetchBody: async () => ({ kind: "failed" as const }), notBefore: () => -Infinity }, { "U-R": walkStart(null, "empty", now.wallTimeMs) },
      Promise.resolve([{ unit: "U-R", kind: "listed", heads: [] }]));
    for (let turn = 0; turn < 30; turn += 1) { await after.settle(); await new Promise((done) => setTimeout(done, 0)); }
    expect(after.delivered.some(({ reply }) => reply.kind === "recoveryDone" && reply.result.kind === "adopted")).toBe(true);
    expect(activeCount(wiresB)).toBe(1);
    // 停止を E2 の期限の前に始め、shutdownInputDone の返信を止めている間に wall だけを期限の後へ動かす。回収は停止の確定（finalize の cutoff）で起きる。
    const unhold = after.hold((_, reply) => reply.kind === "shutdownInputDone");
    const stopping = after.root.shutdownRuntime(sequence, shift(now.wallTimeMs + 1_000));
    for (let turn = 0; turn < 30 && !after.held.some(({ place }) => place === executionPlaces["U-R"]); turn += 1) {
      await after.settle(); await new Promise((done) => setTimeout(done, 0));
    }
    expect(after.held.some(({ place, reply }) => place === executionPlaces["U-R"] && reply.kind === "shutdownInputDone")).toBe(true);
    shift(e2.retainUntil + 1_000);
    unhold();
    after.release();
    for (let turn = 0; turn < 30; turn += 1) { await after.settle(); await new Promise((done) => setTimeout(done, 0)); }
    await stopping;
    const finalized = after.delivered.flatMap(({ reply }) => reply.kind === "finalizeDone" ? reply.output.displayChanges : []);
    expect(finalized.filter((change) => change.unit === "U-R").map((change) => [change.subject, change.after])).toEqual([[e2.subject, null]]);
    const last = wiresB.at(-1)!.current.flood;
    expect([last.items[0].activeCount, last.delivery === "full" ? last.wire.items.length : -1]).toEqual([0, 0]);
    const owner = after.owners.get(executionPlaces["U-R"])!["state"];
    if (owner == null) throw new Error("owner");
    expect(detailOwner(owner, { unit: "U-R", part: "index", revision: String(owner.units["U-R"]?.contentRevision), page: 0 })).toMatchObject({ kind: "ok", entries: [] });
    await after.root.diagnostics.flush();
  });
});
