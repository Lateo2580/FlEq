import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { describe, expect, it } from "vitest";

import type { EewCurrent } from "../../contracts/p2-eew-unit.types";
import type { ClockReading, InputBoundary, RuntimeDisplayChange, UnitId } from "../../contracts/p2-shared-runtime.types";
import type { ListHead } from "../../contracts/p3-recovery.types";
import type { DisplayLossWire, DisplayRemovalName, DisplayRemovalWire, DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import { InputBoundaries } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { startDisplayServer } from "../../src/http-sse/http-sse";
import { ingestXmlData } from "../../src/ingress/ingress";
import { RECOVERABLE_UNITS, walkStart } from "../../src/recovery/recovery";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { currentSubject } from "../../src/units/eew/eew-unit";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { envelope, harnessedRoot, startHarness, submit } from "../execution-split/owner-harness";
import { clock as tsunamiClock, decodeXml, receive as receiveTsunami, vtse41 } from "../tsunami-unit/tsunami-fixture";
import { baseInput, eewStep, eewXml, emptyEew, emptyTsunami, projected, quietLosses, wire } from "./display-wire-fixture";

// P4-REMOVAL-LOSS-001 の試験（発注 1: P4-RL-T04 (c)(d)・T05 (a)(c)(d)・T06・T07・T10、発注 2: T04 (a)(b)・T08）。保存と診断は手元の memory に置き、作者の設定と disk を読まない。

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

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const VXSE43 = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
const REPORT_MS = Date.parse("2024-04-17T14:14:59Z");
const MINUTE = 60_000;

// publisher と in-process の owner。start は報時刻からの ms（EEW の currentUntil は報時刻＋10 分）。
async function boot(start = 1_000) {
  let at: ClockReading = { wallTimeMs: REPORT_MS + start, monotonicMs: 1 };
  const wires: DisplayWireSnapshot[] = [];
  const h = harnessedRoot({ appName: "fleq-p4", legacyAppName: "fleq", stateDirectory: "rl-state", legacyStateDirectory: "rl-old", diagnosticDirectory: "rl-diagnostics" },
    linkedUnitCodecs, { clock: () => at, checkpointFileSystem: new MemoryFiles(), diagnosticFileSystem: new MemoryDiagnostics(),
      display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
  await startHarness(h, "rl", at);
  let sequence = 0;
  const send = (xml: string) => submit(h, envelope("rl", "VXSE43", `input-${++sequence}`, Buffer.from(xml), at, sequence));
  const move = (ms: number) => { at = { wallTimeMs: at.wallTimeMs + ms, monotonicMs: at.monotonicMs + ms }; return at; };
  // wall だけを動かす（実運用の wall は Date.now() で戻りうる）。
  const shift = (ms: number) => { at = { wallTimeMs: at.wallTimeMs + ms, monotonicMs: at.monotonicMs + 1 }; return at; };
  return { h, wires, send, move, shift, get at() { return at; } };
}
const lastWire = (wires: readonly DisplayWireSnapshot[]) => wires.at(-1)!;
// 画面へ送った洪水の行。
const floodItems = (wires: readonly DisplayWireSnapshot[]) => { const { flood } = lastWire(wires).current; return flood.delivery === "full" ? flood.wire.items : null; };
// 読めない VXSE43（Head の無い報は U-E が断り、H43 のカードになる）。
const unreadable = (index: number) => VXSE43.replace("<Head", "<Hd").replace("</Head>", "</Hd>").replace("20240417231454", `2024041723${String(1000 + index)}`);

function eewChange(before: EewCurrent | null, after: EewCurrent | null): RuntimeDisplayChange {
  const one = (item: EewCurrent) => ({ unit: "U-E" as const, operation: item.operation, subject: item.subject, office: null, current: item, subjects: [currentSubject(item)] });
  const value = (after ?? before)!;
  return { unit: "U-E", operation: value.operation, subject: value.subject, before: before == null ? null : one(before),
    ...(after == null ? { after: null, removal: "unknown" as const } : { after: one(after) }) };
}
const AT = "2099-01-01T09:00:00+09:00";
const eewAt = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString().replace("Z", "+00:00");
const eews = (count: number) => Array.from({ length: count }, (_, index) =>
  eewStep(emptyEew(), eewXml({ eventId: `2099010100${String(index).padStart(4, "0")}`, at: eewAt(index), areas: [["622", "5-", "5-"]] })));

// 契約境界 P4-RL-AC01（運び）。
describe("P4-RL-T04 contractBoundary: removals ride the display changes into the new projection", () => {
  it("(c) a subject that leaves and comes back in the same publication is not listed", async () => {
    const [step] = eews(1), current = step.state.current[0];
    const first = await wire({ eew: step.state }, [eewChange(null, current)], null);
    const again = await wire({ eew: step.state }, [eewChange(current, null), eewChange(null, current)], first.state);
    expect(again.state.removals).toEqual({});
  });

  // 発注 2 で U-E の期限の回収が expired を付けるので、発注 1 の (d) の unknown の期待を expired に替え、(b) を兼ねる（統合担当の許し 2026-11-22）。
  it("T04 (b) the deadline removal reaches the list as expired through an owner reply and, after the shutdown finalization, in the next publication", async () => {
    // owner の返信: 期限の要求の deadlineDone が消した EEW。
    const live = await boot();
    await live.send(VXSE43);
    const eventKey = lastWire(live.wires).current.eew.wire.cards[0].ref.id;
    live.h.root.tick(live.move(10 * MINUTE));
    await live.h.settle();
    expect(lastWire(live.wires).removals["U-E"]).toEqual({ items: [{ unit: "U-E", operation: "normal", at: live.at.wallTimeMs, ref: { id: eventKey }, reason: "expired",
      updatedAt: Date.parse("2024-04-17T14:14:59Z"), name: null }], omitted: 0 });
    // 停止の確定: finalizeDone の差分（停止の入力の期限の回収）は次の公開の新しい射影にだけ渡る。
    const stop = await boot();
    await stop.send(VXSE43);
    const stopAt = stop.move(10 * MINUTE);
    await stop.h.root.shutdownRuntime(0, stopAt);
    await stop.h.settle();
    expect(lastWire(stop.wires).removals["U-E"]?.items.map((item) => [item.ref.id, item.reason])).toEqual([[eventKey, "expired"]]);
  });

  // 前置きの期限（U-E の reclaimDeadlineBeforeReceive）で消えた EventID と、同じ入力の取消で消えた別の EventID が 1 つの inputDone の output に並ぶ。
  it("T04 (a) a reclaimed subject and a cancelled subject of one inputDone are listed as expired and cancelled", async () => {
    const t = await boot();
    const other = "20240417231700";
    const later = (xml: string, minutes: number) => xml.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${new Date(REPORT_MS + minutes * MINUTE + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00")}</ReportDateTime>`)
      .replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(REPORT_MS + minutes * MINUTE).toISOString()}`).replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${other}</EventID>`);
    await t.send(VXSE43);
    const first = lastWire(t.wires).current.eew.wire.cards[0].ref.id;
    t.move(2 * MINUTE);
    await t.send(later(VXSE43, 2));
    const second = lastWire(t.wires).current.eew.wire.cards.find((card) => card.ref.id !== first)!.ref.id;
    t.move(8 * MINUTE);
    const mark = t.h.delivered.length;
    await t.send(later(readFileSync("test/fixtures/37_01_03_240613_VXSE43.xml", "utf8"), 3));
    expect(t.h.delivered.slice(mark).filter(({ reply }) => reply.kind === "inputDone").map(({ reply }) => "output" in reply ? reply.output.displayChanges
      .map((change) => change.after == null ? change.removal : "shown") : [])).toEqual([["expired", "shown"]]);
    expect(lastWire(t.wires).removals["U-E"]?.items.map((item) => [item.ref.id, item.reason]).sort()).toEqual([[first, "expired"]]); // P4-EEW-AC03: 取消のカードは 10 分残り、cancelled は終端の current の期限で
  });

  // 発注 2 の後、12 unit の消える所は全部が理由を付け、owner の返信・停止の確定・取り直しの採用の 3 経路では unknown を作れない（成果物に理由）。
  // unit が unknown を付けた差分が新しい射影の一覧に unknown で載ることは、射影の口で見る。
  it("(d) an unknown removal in the display changes is listed as unknown", async () => {
    const [step] = eews(1), current = step.state.current[0];
    const first = await wire({ eew: step.state }, [eewChange(null, current)], null);
    const gone = await wire({ eew: emptyEew() }, [eewChange(current, null)], first.state);
    expect(projected(gone).snapshot.removals["U-E"]?.items.map((item) => item.reason)).toEqual(["unknown"]);
  });
});

// 受入条件 P4-RL-AC05・AC07。
describe("P4-RL-T05 acceptance: H39 counts reach the new projection", () => {
  it("(a) a reply whose counts grew carries losses to the mirror and the H39 field; a reply with the same counts carries null", async () => {
    const t = await boot();
    for (let index = 0; index < 8; index++) await t.send(unreadable(index));
    // 9 枚目でカードの上限 8 を越え、最も古いカードを容量で外す（原文の予算でも外す。unreadableDropped は H39 の押し出したもの）。
    const ninth = t.h.delivered.length;
    await t.send(unreadable(8));
    const rows = t.h.root.state.mirror["U-E"].losses, dropped = rows.find((row) => row.reason === "unreadableDropped")?.count ?? 0;
    expect([rows.find((row) => row.reason === "unreadableReport")?.count, dropped > 0]).toEqual([9, true]);
    expect(t.h.delivered.slice(ninth).flatMap(({ reply }) => "output" in reply ? reply.output.units : []).find((delta) => delta.unit === "U-E" && delta.losses != null)?.losses).toEqual(rows);
    expect(lastWire(t.wires).losses["U-E"]).toMatchObject({ unreadable: 9, evicted: dropped, dropped: 0, missed: 0, outcomeUnknown: 0, rev: sha256(rows) });
    const mark = t.h.delivered.length;
    await t.send(VXSE43);
    const deltas = t.h.delivered.slice(mark).flatMap(({ reply }) => "output" in reply ? reply.output.units : []).filter((delta) => delta.unit === "U-E");
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas.map((delta) => delta.losses)).toEqual(deltas.map(() => null));
    expect(t.h.root.state.mirror["U-E"].losses).toBe(rows);
  });

  it("(c) ten minutes after an EEW cut the H39 field of U-E holds one window with the card's from and to", async () => {
    const t = await boot();
    t.h.root.watchEewWindow();
    const lastFrame = t.at.wallTimeMs;
    t.h.root.recordFrame(lastFrame);
    t.move(5 * MINUTE);
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: -1, clock: t.at });
    t.h.root.recordFrame(t.at.wallTimeMs);
    t.h.root.recordConnected(t.at.wallTimeMs);
    t.h.root.tick(t.at);
    await t.h.settle();
    const card = lastWire(t.wires).recovery.eewUnverified;
    expect(card).toEqual({ fromWallMs: lastFrame, toWallMs: t.at.wallTimeMs });
    expect(lastWire(t.wires).losses["U-E"].eewWindow).toEqual({ count: 0, from: null, to: null });
    t.h.root.tick(t.move(10 * MINUTE));
    await t.h.settle();
    expect(lastWire(t.wires).recovery.eewUnverified).toBeNull();
    expect(lastWire(t.wires).losses["U-E"].eewWindow).toEqual({ count: 1, from: card?.fromWallMs, to: card?.toWallMs });
  });

  // 契約境界 P4-RL-AC07 (3)（RL-RET-02）: 最後の追加＋24 時間で値を捨て、その後に wall が戻っても同じ区間を出し直さない（ヘルツの品質レビューの P2）。
  it("(c) the window value leaves at the last addition plus 24 hours and stays at zero when the wall goes back", async () => {
    const t = await boot();
    t.h.root.watchEewWindow();
    t.h.root.recordFrame(t.at.wallTimeMs);
    t.move(5 * MINUTE);
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: -1, clock: t.at });
    t.h.root.recordFrame(t.at.wallTimeMs);
    t.h.root.recordConnected(t.at.wallTimeMs);
    t.h.root.tick(t.at);
    await t.h.settle();
    t.h.root.tick(t.move(10 * MINUTE));
    await t.h.settle();
    const addedAt = t.at.wallTimeMs, window = (count: number) => lastWire(t.wires).losses["U-E"].eewWindow?.count === count;
    expect(window(1)).toBe(true);
    t.h.root.tick(t.shift(86_400_000 - 1));
    await t.h.settle();
    expect(window(1)).toBe(true);
    t.h.root.tick(t.shift(1));
    await t.h.settle();
    expect([t.at.wallTimeMs - addedAt, window(0)]).toEqual([86_400_000, true]);
    t.h.root.tick(t.shift(-1_000));
    await t.h.settle();
    expect(window(0)).toBe(true);
    expect(lastWire(t.wires).losses["U-E"].eewWindow).toEqual({ count: 0, from: null, to: null });
  });
});

// 契約境界 P4-RL-AC06（ヘルツの返事の 1 (g) のイベント列、台帳 146）。
describe("P4-RL-T06 contractBoundary: the H39 hole reads past the confirmable mark", () => {
  it("a refusal after the mark leaves hasHole false and the H39 hole true until the next connected adoption; U-E and U-F are null", () => {
    const boundaries = new InputBoundaries(RECOVERABLE_UNITS);
    const item = (inputSequence: number) => {
      const frame = Buffer.from(JSON.stringify({ type: "data", id: `id-${inputSequence}`, format: "xml", encoding: "utf-8", compression: null,
        head: { type: "VTSE41", test: false }, body: "<Report/>" }));
      const entered = ingestXmlData({ kind: "ws", inputId: `in-${inputSequence}`, inputSequence, receivedAt: 1_000 + inputSequence, origin: "live", frame });
      if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
      return entered.item;
    };
    const position = (sequence: number): Omit<InputBoundary, "oldestHole"> => ({ receivedAt: { wallTimeMs: 1_000 + sequence, basis: "verified" }, dmdataTime: null, dmdataId: `id-${sequence}` });
    boundaries.disconnected(0);
    boundaries.recoveryStarted("U-T", 1);
    boundaries.advanceHole("U-T", position(1));
    expect([boundaries.hasHole("U-T"), boundaries.lossHole("U-T")]).toEqual([false, false]);
    boundaries.refused(item(2), "verified");
    expect([boundaries.hasHole("U-T"), boundaries.lossHole("U-T")]).toEqual([false, true]);
    boundaries.recoveryStarted("U-T", 3);
    boundaries.resolve("U-T", 3, position(3));
    expect([boundaries.hasHole("U-T"), boundaries.lossHole("U-T")]).toEqual([false, false]);
    expect([boundaries.lossHole("U-E"), boundaries.lossHole("U-F")]).toEqual([null, null]);
  });
});

// 契約境界 P4-RL-AC08。
describe("P4-RL-T07 contractBoundary: the removal list and the H39 field on the wire", () => {
  it("(a) the script's one overall margin stays non-negative and its byte counts match the widest typed fields", () => {
    const script: unknown = JSON.parse(execFileSync(process.execPath, ["reconstruction/contracts/p4-display-wire-max.mjs"], { encoding: "utf8" }));
    const counted = typeof script === "object" && script != null && "removalLoss" in script ? script.removalLoss : null;
    const whole = typeof script === "object" && script != null && "newPath" in script ? script.newPath : null;
    const MS = Number.MAX_SAFE_INTEGER, units: readonly UnitId[] = ["U-E", "U-W", "U-F", "U-T", "U-Q", "U-N", "U-V", "U-L", "U-R", "U-B", "U-M", "U-Y"];
    const cut = (n: number) => ({ text: "x".repeat(n), cut: false }), part = cut(96), names: Partial<Record<UnitId, DisplayRemovalName | null>> = { "U-E": null, "U-F": null, "U-Q": null, "U-W": { k: "prefecture", code: "18" }, "U-T": { k: "tsunami", cls: "majorWarning" }, "U-V": { k: "volcano", volcano: part, text: part, family: null }, "U-Y": { k: "typhoon", number: "x".repeat(40), name: part, kana: part, text: part } };
    const removals: DisplayRemovalWire = Object.fromEntries(units.map((unit) => [unit, { items: Array.from({ length: 4 }, () => ({ unit: "U-E" as const, operation: "training" as const, at: MS, ref: { id: "x".repeat(64) }, reason: "retentionEnded" as const, updatedAt: MS, name: unit in names ? names[unit] ?? null : { k: "title" as const, text: cut(192) } })), omitted: MS }]));
    const row = { dropped: MS, evicted: MS, missed: MS, outcomeUnknown: MS, unreadable: MS, hole: false, rev: "x".repeat(64) };
    const losses: Partial<DisplayLossWire> = Object.fromEntries(units.map((unit) => [unit, unit === "U-E" ? { ...row, eewWindow: { count: MS, from: MS, to: MS } } : row]));
    expect(counted).toMatchObject({ removals: Buffer.byteLength(JSON.stringify(removals)), losses: Buffer.byteLength(JSON.stringify(losses)) });
    expect(whole != null && typeof whole === "object" && "margin" in whole && typeof whole.margin === "number" && whole.margin >= 0).toBe(true);
  });

  it("(b)(c)(d) keeps the newest four per unit, counts the dropped one, starts empty on a new stream and keeps the objects of an unchanged step", async () => {
    const steps = eews(6), currents = steps.map((step) => step.state.current[0]);
    const forecast = receiveTsunami(emptyTsunami(), decodeXml(vtse41({ at: AT, areas: [{ code: "100", name: "区", kind: "51" }] }), "VTSE41"), tsunamiClock(Date.parse(AT) + 1000));
    const record = forecast.displayChanges[0].after;
    if (record?.unit !== "U-T" || record.current == null) throw new Error("no forecast");
    const tsunamis = Array.from({ length: 4 }, (_, index): RuntimeDisplayChange => ({ unit: "U-T", operation: "normal", subject: `normal/VTSE41/T${index}`,
      before: null, after: { ...record, subject: `normal/VTSE41/T${index}`, current: { ...record.current!, subject: `normal/VTSE41/T${index}`, eventId: `T${index}` } } }));
    const gone = (change: RuntimeDisplayChange): RuntimeDisplayChange => ({ unit: change.unit, operation: change.operation, subject: change.subject, before: change.after,
      after: null, removal: "evicted" });
    const filled = await wire({ eew: steps[0].state, tsunami: forecast.state }, [...currents.map((item) => eewChange(null, item)), ...tsunamis], null);
    const four = await wire({ eew: steps[0].state }, [...currents.slice(0, 4).map((item) => eewChange(item, null)), ...tsunamis.map(gone)], filled.state);
    const tsunamiList = projected(four).snapshot.removals["U-T"];
    expect([projected(four).snapshot.removals["U-E"]?.items.length, tsunamiList?.items.length, tsunamiList?.omitted]).toEqual([4, 4, 0]);
    const fifth = await wire({ eew: steps[0].state }, [eewChange(currents[4], null)], four.state);
    const eewList = projected(fifth).snapshot.removals["U-E"]!;
    const eventIds = (list: typeof eewList) => list.items.map((item) => item.ref.id);
    const id = (item: EewCurrent) => sha256(["U-E", item.operation, item.subject]);
    expect([eventIds(eewList), eewList.omitted]).toEqual([[id(currents[4]), id(currents[3]), id(currents[2]), id(currents[1])], 1]);
    expect(projected(fifth).snapshot.removals["U-T"]).toBe(tsunamiList);
    // (d) 一覧と H39 の欄の変わらない step（EEW の追加だけ）は前の snapshot の object を使う。
    const quiet = await wire({ eew: steps[0].state }, [eewChange(currents[5], null), eewChange(null, currents[5])], fifth.state);
    const added = await wire({ eew: steps[0].state }, [eewChange(null, currents[0])], quiet.state);
    const before = quiet.state.snapshot!, after = projected(added).snapshot;
    expect([after.removals === before.removals, after.losses === before.losses, after.sequence > before.sequence]).toEqual([true, true, true]);
    // (c) 新しい streamId の射影は一覧を空から始める。
    const { input, old } = await baseInput();
    const other = projectDisplayWire({ projection: { ...input, streamId: "another-stream", displayChanges: [] }, views: { eew: input.eew, tsunami: input.tsunami,
      earthquake: input.earthquake, weatherCurrent: input.weatherCurrent, weatherTimeseries: input.weatherTimeseries, nankai: input.nankai, volcano: input.volcano,
      landslide: input.landslide, flood: input.flood, briefing: input.briefing, localBulletins: input.localBulletins, typhoon: input.typhoon },
    confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses }, added.state);
    expect(projected(other).snapshot.removals).toEqual({});
  });

  it("(e) the five classes add up the unit's rows, and part=losses opens the same rows by rev; an old rev gets versionChanged with the current rev", async () => {
    const t = await boot();
    await t.send(unreadable(0));
    const old = lastWire(t.wires);
    await t.send(unreadable(1));
    const now = lastWire(t.wires), rows = t.h.root.state.mirror["U-E"].losses;
    expect(now.losses["U-E"]).toMatchObject({ unreadable: 2, evicted: 0, rev: sha256(rows) });
    // 5 区分の分け方: 区分ごとに別の 0 でない値を置き、同じ区分の 2 つの理由（dropped と evicted）は足し合わせる。
    const mixed = [{ reason: "notificationExpired" as const, count: 1, lastAt: 0 }, { reason: "notificationCapacityEvicted" as const, count: 2, lastAt: 0 },
      { reason: "eewCapacityEvicted" as const, count: 4, lastAt: 0 }, { reason: "noticeMarkEvicted" as const, count: 8, lastAt: 0 },
      { reason: "capacityRejected" as const, count: 16, lastAt: 0 }, { reason: "notificationOutcomeUnknown" as const, count: 32, lastAt: 0 },
      { reason: "unreadableReport" as const, count: 64, lastAt: 0 }];
    const classes = await wire({}, [], null, undefined, { ...quietLosses, mirror: { ...quietLosses.mirror, "U-E": { losses: mixed } } });
    expect(projected(classes).snapshot.losses["U-E"]).toEqual({ dropped: 3, evicted: 12, missed: 16, outcomeUnknown: 32, unreadable: 64, hole: null, rev: sha256(mixed),
      eewWindow: { count: 0, from: null, to: null } });
    const opened = t.h.root.requestDetail({ streamId: now.streamId, detail: { unit: "U-E", part: "losses", revision: now.losses["U-E"].rev } });
    const stale = t.h.root.requestDetail({ streamId: now.streamId, detail: { unit: "U-E", part: "losses", revision: old.losses["U-E"].rev } });
    await t.h.settle();
    expect(await opened.response).toEqual({ kind: "ok", part: "losses", unit: "U-E", revision: now.losses["U-E"].rev, rows });
    expect(await stale.response).toEqual({ kind: "error", reason: "versionChanged", revision: now.losses["U-E"].rev });
    opened.done(); stale.done();
    // HTTP の経路は id と page の無い part=losses だけを受ける。
    const seen: unknown[] = [];
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null },
      detail: (input) => { seen.push(input); return { response: Promise.resolve({ kind: "error", reason: "unavailable", revision: null }), done: () => {} }; } });
    const get = (path: string) => new Promise<number>((resolve, reject) => {
      const sent = httpRequest({ host: "127.0.0.1", port: server.port, path, agent: false }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
      sent.on("error", reject);
      sent.end();
    });
    const rev = "a".repeat(64);
    try {
      expect(await get(`/api/display/wire/detail?streamId=s&unit=U-F&part=losses&revision=${rev}`)).toBe(503);
      expect(seen).toEqual([{ streamId: "s", detail: { unit: "U-F", part: "losses", revision: rev } }]);
      expect(await get(`/api/display/wire/detail?streamId=s&unit=U-F&part=losses&id=${rev}&revision=${rev}`)).toBe(400);
      expect(await get(`/api/display/wire/detail?streamId=s&unit=U-F&part=losses&revision=${rev}&page=0`)).toBe(400);
    } finally {
      await server.close();
    }
  });
});

// 受入条件 P4-RL-AC08 (8)。
describe("P4-RL-T10 acceptance: a notice of a record the shutdown finalization removed leaves the new path", () => {
  it("drops the eewNew notice from the new path while the old projection keeps it, and does not bring it back on the next publication", async () => {
    // 報時刻の 595 秒後に受け、currentUntil（報時刻＋10 分）が 5 秒後に来る。お知らせの寿命は 15 秒。
    const t = await boot(595_000);
    await t.send(VXSE43);
    expect(lastWire(t.wires).notices.map((notice) => notice.kind)).toEqual(["eewNew"]);
    const stopAt = t.move(6_000);
    await t.h.root.shutdownRuntime(0, stopAt);
    await t.h.settle();
    const old = t.h.root["projection"]!.notices;
    expect([old.map((notice) => notice.kind), lastWire(t.wires).notices]).toEqual([["eewNew"], []]);
    const published = t.wires.length;
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: -1, clock: t.move(1_000) });
    await t.h.settle();
    expect(t.h.root["projection"]!.notices.map((notice) => notice.kind)).toEqual(["eewNew"]);
    expect([t.wires.length > published, t.wires.slice(published).every((snapshot) => snapshot.notices.length === 0)]).toEqual([true, true]);
  });
});

// 受入条件 P4-RL-T08（P4-RL-AC04 (4)、P4-RL-D-RESTART=A）: 時計の確認待ち（awaiting）で起動した U-R の保存に、停止中に期限が来ていた見える記録 E1・起動の後に期限が来る E2・
// 起動の後に更新する E3 を入れる。時計が verified になった後の最初の回収で、E1 は expiredWhileStopped で一覧に載らず、E2 と更新した後に期限が来た E3 は expired で載る。
describe("P4-RL-T08 acceptance: a run restored while the clock is awaiting keeps records expired while stopped off the removal list", () => {
  it("lists E2 and the updated E3 as expired and leaves E1 out", async () => {
    const R0 = Date.parse("2026-01-10T00:00:00Z");
    const at = (offset: number, monotonic = offset): ClockReading => ({ wallTimeMs: R0 + offset, monotonicMs: monotonic });
    const jst = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00");
    const flood = (eventId: string, reported: number) => Buffer.from(readFileSync("test/fixtures/16_02_01_220728_VXKO50.xml", "utf8")
      .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`).replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(reported).toISOString()}`)
      .replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${jst(reported)}`).replace(/<TargetDateTime>[^<]*/, `<TargetDateTime>${jst(reported)}`));
    const files = new MemoryFiles(), HOUR = 3_600_000, basis = { value: "verified" as const satisfies string as "verified" | "awaiting" };
    const now = { value: at(10 * HOUR + 1_000) }, wires: DisplayWireSnapshot[] = [];
    const root = () => harnessedRoot({ appName: "fleq-p4", legacyAppName: "fleq", stateDirectory: "rl-t08", legacyStateDirectory: "rl-t08-old", diagnosticDirectory: "rl-t08-d" },
      linkedUnitCodecs, { clock: () => now.value, checkpointFileSystem: files, diagnosticFileSystem: new MemoryDiagnostics(), wallBasis: () => basis.value, contentBasis: () => basis.value,
        display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
    const before = root();
    await startHarness(before, "rl-t08-a", now.value);
    await submit(before, envelope("rl-t08-a", "VXKO50", "e1", flood("100000000001", R0), now.value, 1),
      envelope("rl-t08-a", "VXKO50", "e2", flood("100000000002", R0 + 10 * HOUR), now.value, 2),
      envelope("rl-t08-a", "VXKO50", "e3", flood("100000000003", R0), now.value, 3));
    await before.root.driveCheckpoint();
    await before.settle();
    await before.root.diagnostics.flush();
    // 40 時間目に awaiting で起動（E1・E3 の表示の期限 36 時間は停止中に過ぎ、E2 の 46 時間は起動の後）。
    (basis as { value: string }).value = "awaiting";
    now.value = at(40 * HOUR, 0);
    const after = root();
    await startHarness(after, "rl-t08-b", now.value);
    now.value = at(40 * HOUR + 1_000, 1_000);
    await submit(after, envelope("rl-t08-b", "VXKO50", "e3b", flood("100000000003", R0 + 5 * HOUR), now.value, 4));
    (basis as { value: string }).value = "verified";
    now.value = at(47 * HOUR, 7 * HOUR);
    // 最初の合図は、洪水と同じ owner の VPWP50 にする。前置きで当てた期限切れも、その入力の返信に載る（P4-RF-AC01 (1)）。
    await submit(after, envelope("rl-t08-b", "VPWP50", "f1", Buffer.from(vpwp50("81_01_01", "稚内地方気象台")), now.value, 5));
    expect(floodItems(wires)).toEqual([]);
    const id = (eventId: string) => sha256(["U-R", "normal", `normal/VXKO50/${eventId}`]);
    // E1・E3 は記憶の期限（表示の期限＋6 時間）も過ぎて同じ回収で消え、E2 は記憶に移る。
    expect(after.unit("U-R").currents.map((item) => [item.eventId, item.effective])).toEqual([["100000000002", "expired"]]);
    expect(lastWire(wires).removals["U-R"]?.items.map((item) => [item.ref.id, item.reason]).sort())
      .toEqual([[id("100000000002"), "expired"], [id("100000000003"), "expired"]].sort());
    await after.root.diagnostics.flush();
  });
});

// 受入条件 P4-RL-AC04 (4)（品質レビューの P2 の 1、統合担当の決め 2026-11-22）: awaiting で起動して回収を見送った洪水の記録（表示の期限＝報時刻＋36 時間、＋40 時間に起動）が、
// 本文 0 件の取り直しの open を待つ間に時計が verified になり、採用の期限の step で回収されても、正味の差分は期限（dueWallMs）を保ち、owner が expiredWhileStopped に置き換えて一覧に載せない。
describe("P4-RL-AC04 (4) acceptance: an adopt step's deadline keeps the record expired while stopped off the removal list", () => {
  it("adopts an empty candidate after the clock turns verified and lists nothing", async () => {
    const R0 = Date.parse("2026-01-10T00:00:00Z"), HOUR = 3_600_000;
    const at = (offset: number, monotonic = offset): ClockReading => ({ wallTimeMs: R0 + offset, monotonicMs: monotonic });
    const jst = (ms: number) => new Date(ms + 9 * HOUR).toISOString().replace(".000Z", "+09:00");
    const flood = Buffer.from(readFileSync("test/fixtures/16_02_01_220728_VXKO50.xml", "utf8").replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(R0).toISOString()}`)
      .replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${jst(R0)}`).replace(/<TargetDateTime>[^<]*/, `<TargetDateTime>${jst(R0)}`));
    const files = new MemoryFiles(), basis: { value: "verified" | "awaiting" } = { value: "verified" }, now = { value: at(1_000) }, wires: DisplayWireSnapshot[] = [];
    const root = () => harnessedRoot({ appName: "fleq-p4", legacyAppName: "fleq", stateDirectory: "rl-ac04", legacyStateDirectory: "rl-ac04-old", diagnosticDirectory: "rl-ac04-d" },
      linkedUnitCodecs, { clock: () => now.value, checkpointFileSystem: files, diagnosticFileSystem: new MemoryDiagnostics(), wallBasis: () => basis.value, contentBasis: () => basis.value,
        display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
    const before = root();
    await startHarness(before, "rl-ac04-a", now.value);
    await submit(before, envelope("rl-ac04-a", "VXKO50", "f1", flood, now.value, 1));
    await before.root.driveCheckpoint();
    await before.settle();
    await before.root.diagnostics.flush();
    basis.value = "awaiting";
    now.value = at(40 * HOUR, 0);
    const after = root();
    await startHarness(after, "rl-ac04-b", now.value);
    let sequence = 1;
    after.root.attachSequence(() => ++sequence, () => sequence);
    const heldOpen = after.holdRequests((_, request) => request.kind === "recovery" && request.phase === "open");
    after.root.attachRecovery({ classifications: ["telegram.earthquake"] as const, walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })),
      fetchBody: async () => ({ kind: "failed" as const }), notBefore: () => -Infinity }, { "U-R": walkStart(null, "empty", now.value.wallTimeMs) },
      Promise.resolve([{ unit: "U-R", kind: "listed", heads: [] }]));
    for (let turn = 0; turn < 10; turn += 1) { await after.settle(); await new Promise((done) => setTimeout(done, 0)); }
    basis.value = "verified";
    now.value = at(41 * HOUR, HOUR);
    heldOpen();
    after.releaseRequests();
    for (let turn = 0; turn < 30; turn += 1) { await after.settle(); await new Promise((done) => setTimeout(done, 0)); }
    const adopted = after.delivered.flatMap(({ reply }) => reply.kind === "recoveryDone" && reply.result.kind === "adopted" ? [reply] : []);
    expect(adopted.map((reply) => reply.output.displayChanges.map((change) => [change.subject, change.after == null ? change.removal : "shown"])))
      .toEqual([[["normal/VXKO50/123456789012", "expiredWhileStopped"]]]);
    expect(lastWire(wires).removals["U-R"]).toBeUndefined();
    await after.root.diagnostics.flush();
  });

  // P4-RF-AC01 (3): 時計が verified になった後の最初の要求が取り直しの本文。取り直す分野を同じ owner の土砂にし、洪水の記録が採用の返信でなく本文の返信で外れる形にする。
  it("drops the record from the display with the reply to a recovery body and lists nothing", async () => {
    const R0 = Date.parse("2026-01-10T00:00:00Z"), bodyAt = R0 + 41 * HOUR_MS;
    const report = (name: string, ms: number) => retime(new Date(ms + 9 * HOUR_MS).toISOString().replace(".000Z", "+09:00"))(readFileSync(`test/fixtures/${name}.xml`, "utf8"));
    const t = await restartedRun(R0, "rl-ac04-body", 1_000, 40 * HOUR_MS, (send) => send("VXKO50", report("16_02_01_220728_VXKO50", R0)));
    expect(floodItems(t.wires)).toHaveLength(1);
    const head: ListHead = { id: "b1", unit: "U-L", headType: "VPWW56", receivedAtMs: bodyAt, operation: "normal", title: "土砂災害警報", headline: null, reportDateTime: null,
      infoType: "発表", serial: null, eventId: null, controlDateTime: null, controlStatus: "通常", test: false, editorialOffice: null };
    let sequence = 1;
    t.after.root.attachSequence(() => ++sequence, () => sequence);
    t.after.root.attachRecovery({ classifications: ["telegram.earthquake"], walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })),
      fetchBody: async () => { t.move(HOUR_MS, "verified"); return { kind: "ok", bytes: Buffer.from(report("15_16_01_241031_VPWW56", bodyAt)), contentType: "application/xml" }; },
      notBefore: () => -Infinity }, { "U-L": walkStart(null, "empty", R0 + 40 * HOUR_MS) }, Promise.resolve([{ unit: "U-L", kind: "listed", heads: [head] }]));
    for (let turn = 0; turn < 30; turn += 1) { await t.after.settle(); await new Promise((done) => setTimeout(done, 0)); }
    expect(t.after.delivered.flatMap(({ reply }) => reply.kind === "recoveryDone" && reply.result.kind === "adopted" ? [[reply.unit, reply.result.inputs.length]] : [])).toEqual([["U-L", 1]]);
    expect(t.after.unit("U-R").currents.map((item) => item.effective)).toEqual(["expired"]);
    expect(floodItems(t.wires)).toEqual([]);
    expect(lastWire(t.wires).removals["U-R"]).toBeUndefined();
    await t.after.root.diagnostics.flush();
  });
});

// P4-REMOVAL-LOSS-002 は既存の行を動かさず末尾に足すので（P4-RL2-AC04 (2)）、足した試験の import はここに置く。
import type { WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { Harness } from "../execution-split/owner-harness";
import { rawTotal } from "../../src/units/unreadable";
import { retime, stationsXml } from "../flood-unit/flood-fixture";

// P4-REMOVAL-LOSS-002 の試験の 2 回の起動（P4-RL-T08 の形。保存と診断は手元の memory に置き、作者の設定と disk を読まない）。1 回目は verified で受けて保存し、
// 2 回目は awaiting で起動する。saveAt・startAt は R0 からの ms、offset は 2 回目の起動からの ms で、monotonic も同じ値にする。
async function restartedRun(R0: number, name: string, saveAt: number, startAt: number, save: (send: (headType: string, xml: string) => Promise<void>, h: Harness) => Promise<void>) {
  const files = new MemoryFiles(), basis: { value: WallBasis } = { value: "verified" }, now: { value: ClockReading } = { value: { wallTimeMs: R0 + saveAt, monotonicMs: saveAt } };
  const wires: DisplayWireSnapshot[] = [];
  const root = () => harnessedRoot({ appName: "fleq-p4", legacyAppName: "fleq", stateDirectory: name, legacyStateDirectory: `${name}-old`, diagnosticDirectory: `${name}-d` },
    linkedUnitCodecs, { clock: () => now.value, checkpointFileSystem: files, diagnosticFileSystem: new MemoryDiagnostics(), wallBasis: () => basis.value, contentBasis: () => basis.value,
      display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
  let sequence = 0;
  const sender = (h: Harness, runId: string) => (headType: string, xml: string) =>
    submit(h, envelope(runId, headType, `input-${++sequence}`, Buffer.from(xml), now.value, sequence));
  const before = root();
  await startHarness(before, `${name}-a`, now.value);
  await save(sender(before, `${name}-a`), before);
  await before.root.driveCheckpoint();
  await before.settle();
  await before.root.diagnostics.flush();
  basis.value = "awaiting";
  now.value = { wallTimeMs: R0 + startAt, monotonicMs: 0 };
  const after = root();
  await startHarness(after, `${name}-b`, now.value);
  const send = sender(after, `${name}-b`);
  const move = (offset: number, value: WallBasis) => { basis.value = value; now.value = { wallTimeMs: R0 + startAt + offset, monotonicMs: offset }; };
  return {
    after, wires, move,
    receive: async (offset: number, value: WallBasis, headType: string, xml: string) => { move(offset, value); await send(headType, xml); },
    tick: async (offset: number, value: WallBasis) => {
      move(offset, value);
      after.root.tick(now.value);
      await after.settle();
    },
  };
}

const HOUR_MS = 3_600_000;
// 81_01_01 の報時刻（2023-06-22 05:00 JST）。validUntil は報の 67 時間後、retainUntil は 168 時間後。
const VPWP50_R0 = Date.parse("2023-06-21T20:00:00Z");
const vpwp50 = (fixture: string, office: string) => readFileSync(`test/fixtures/${fixture}_260129_VPWP50.xml`, "utf8")
  .replace("<EditorialOffice>稚内地方気象台</EditorialOffice>", `<EditorialOffice>${office}</EditorialOffice>`);
const ufId = (office: string) => sha256(["U-F", "normal", `normal/VPWP50/${office}`]);
const ufList = (wires: readonly DisplayWireSnapshot[]) => lastWire(wires).removals["U-F"]?.items.map((item) => [item.ref.id, item.reason]) ?? [];

// 受入条件 P4-RL2-T01・T03（P4-RL2-AC01、P4-RL-D-RESTART=A）: 停止中に保持の期限が過ぎた稚内の予報は、時計の確認が 30 秒を越えて保留の印が付いた後でも、
// 報の版が復元版と同じなので一覧に載らない。起動の後に新しい報を受けた旭川だけが retentionEnded で載る。
describe("P4-RL2-T01・T03 acceptance: a U-F forecast held pending after an unverified clock stays off the removal list", () => {
  const boot = (name: string) => restartedRun(VPWP50_R0, name, 1_000, 192 * HOUR_MS, async (send) => {
    await send("VPWP50", vpwp50("81_01_01", "稚内地方気象台"));
    await send("VPWP50", vpwp50("81_01_01", "旭川地方気象台"));
  });

  it("T01 lists only the office that took a new report when the pending mark came from the deadline request", async () => {
    const t = await boot("rl2-t01");
    await t.tick(31_000, "unverified");
    expect(t.after.unit("U-F").subjects.map((item) => [item.subject, item.expiryPending])).toEqual([
      ["normal/VPWP50/稚内地方気象台", true], ["normal/VPWP50/旭川地方気象台", true]]);
    await t.receive(32_000, "unverified", "VPWP50", vpwp50("81_01_02", "旭川地方気象台"));
    await t.tick(2 * HOUR_MS, "verified");
    expect(ufList(t.wires)).toEqual([[ufId("旭川地方気象台"), "retentionEnded"]]);
    await t.after.root.diagnostics.flush();
  });

  it("T03 lists only the office that took a new report when the pending mark came from the collection inside that receive", async () => {
    const t = await boot("rl2-t03");
    await t.receive(32_000, "unverified", "VPWP50", vpwp50("81_01_02", "旭川地方気象台"));
    await t.tick(2 * HOUR_MS, "verified");
    expect(ufList(t.wires)).toEqual([[ufId("旭川地方気象台"), "retentionEnded"]]);
    await t.after.root.diagnostics.flush();
  });
});

// 受入条件 P4-RL2-T04（P4-RL2-AC01 (5)・AC07、P4-RL2-D-STRIP=A）: 起動の後に原文の予算で原文を外しただけの稚内の記録は、報で置き換わっていないので一覧に載らない。
describe("P4-RL2-T04 acceptance: a U-F record whose raw text the budget dropped after the restart stays off the removal list", () => {
  it("lists nothing whether the raw text goes after the pending mark or in the receive that marks it", async () => {
    const until = Date.parse("2024-01-01T00:00:00Z");
    const part = (scope: string) => ({ site: "Item", reason: "requiredStructureMissing" as const, scope, raw: "x".repeat(1_022) });
    // 原文の合計を U-F の予算（1,048,576 byte）ちょうどにする: 稚内は part 4 つ（4,096）、60 官署は part 16 と見出し文（各 17,408）。
    const save = async (send: (headType: string, xml: string) => Promise<void>, h: Harness) => {
      await send("VPWP50", vpwp50("81_01_01", "稚内地方気象台"));
      const state = h.unit("U-F"), wakkanai = state.subjects[0];
      const marked = { ...wakkanai, unreadable: { parts: [0, 1, 2, 3].map((index) => part(`s${index}`)), headline: null } };
      const others = Array.from({ length: 60 }, (_, index) => {
        const subject = `normal/VPWP50/office${index}`;
        return { ...wakkanai, subject, source: { ...wakkanai.source!, subject, reportDateTimeRaw: "2023-06-23T05:00:00+09:00" }, validUntil: until, retainUntil: until,
          unreadable: { parts: Array.from({ length: 16 }, (_, scope) => part(`s${scope}`)), headline: "y".repeat(1_022) } };
      });
      const subjects = [marked, ...others];
      Object.assign(state, { subjects });
      expect(rawTotal(h.unit("U-F").subjects)).toBe(1_048_576);
      await send("VPWP50", vpwp50("81_01_01", "函館地方気象台"));
    };
    // 原文を持つ報: 旭川の 1 か月後の報で、Body の直下に読めない Other を 1 つ持つ。
    const withRaw = vpwp50("81_01_01", "旭川地方気象台").replaceAll("2023-06-", "2023-07-").replace(/(<Body[^>]*>)/, "$1<Other>x</Other>");
    const wakkanaiRaw = (t: Awaited<ReturnType<typeof restartedRun>>) =>
      t.after.unit("U-F").subjects.find((item) => item.subject === "normal/VPWP50/稚内地方気象台")?.unreadable?.rawDropped;
    // (a) 保留の印の後に原文を外す。
    const a = await restartedRun(VPWP50_R0, "rl2-t04a", 1_000, 192 * HOUR_MS, save);
    await a.tick(31_000, "unverified");
    expect(a.after.unit("U-F").subjects.find((item) => item.subject === "normal/VPWP50/稚内地方気象台")?.expiryPending).toBe(true);
    await a.receive(33_000, "unverified", "VPWP50", withRaw);
    expect(wakkanaiRaw(a)).toBe(true);
    await a.tick(2 * HOUR_MS, "verified");
    expect(ufList(a.wires)).toEqual([]);
    await a.after.root.diagnostics.flush();
    // (b) 同じ受信の中の回収が印を付け、同じ step で原文を外す。
    const b = await restartedRun(VPWP50_R0, "rl2-t04b", 1_000, 192 * HOUR_MS, save);
    await b.receive(32_000, "unverified", "VPWP50", withRaw);
    expect(wakkanaiRaw(b)).toBe(true);
    await b.tick(2 * HOUR_MS, "verified");
    expect(ufList(b.wires)).toEqual([]);
    await b.after.root.diagnostics.flush();
  });
});

// 契約境界 P4-RL2-T05（P4-RL2-AC02 (1)、P4-RL2-D-SCOPE=A）: 報の版で比べるのは U-F だけ。U-R で起動の後に原文の予算で原文を外した E1 は今どおり expired で載る。
describe("P4-RL2-T05 contractBoundary: U-R still compares the whole record after the raw budget drops a restored record's raw text", () => {
  it("lists E1 as expired", async () => {
    const R0 = Date.parse("2026-01-10T00:00:00Z");
    const jst = (ms: number) => new Date(ms + 9 * HOUR_MS).toISOString().replace(".000Z", "+09:00");
    const flood = (eventId: string, reported: number, n: number) => retime(jst(reported))(stationsXml(4, [{ code: "27000000000000001", name: "観測所",
      values: ["1.00", "a".repeat(n), "1.20", "1.30"], levels: ["3", "3", "3", "3"] }])(readFileSync("test/fixtures/16_02_01_220728_VXKO50.xml", "utf8"))
      .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`));
    const t = await restartedRun(R0, "rl2-t05", 10 * HOUR_MS + 1_000, 40 * HOUR_MS, async (send, h) => {
      await send("VXKO50", flood("100000000001", R0, 500));
      // U-R の原文の合計（予算 131,072）に次の n=1,500 の報の分を足すと越えるところまで埋める。
      for (let index = 2; rawTotal(h.unit("U-R").currents) + 1_400 <= 131_072; index += 1)
        await send("VXKO50", flood(String(100000000000 + index), R0 + 10 * HOUR_MS, 1_200));
    });
    await t.receive(1_000, "awaiting", "VXKO50", flood("300000000001", R0 + 11 * HOUR_MS, 1_500));
    const e1 = t.after.unit("U-R").currents.find((item) => item.eventId === "100000000001");
    expect(e1?.effective === "active" ? e1.unreadable?.rawDropped : null).toBe(true);
    await t.tick(HOUR_MS, "verified");
    expect(lastWire(t.wires).removals["U-R"]?.items.map((item) => [item.ref.id, item.reason])).toContainEqual(
      [sha256(["U-R", "normal", "normal/VXKO50/100000000001"]), "expired"]);
    await t.after.root.diagnostics.flush();
  });
});

// P4-REMOVAL-NAMES-001 の試験。既存の行を動かさず末尾に足すので、足した試験の import はここに置く。
import type { DecodedMaterial } from "../../contracts/p1-parser-boundary.types";
import type { DisplayRemovalItem } from "../../contracts/p4-display-wire.types";
import { linkedUnitTable } from "../../src/runtime/composition-root";
import { initialUnits } from "../../src/runtime/owner-runtime";
import type { DisplayWireInput, DisplayWireState } from "../../src/view-projector/display-wire";
import { replaceTag } from "../flood-unit/flood-fixture";
import { emptyState as noTsunami, observation, run as runTsunami } from "../tsunami-unit/tsunami-fixture";
import { fixture, material } from "./display-wire-fixture";

type Views = DisplayWireInput["views"];
const DAY_MS = 24 * HOUR_MS;
// 分野の処理の 1 歩が出した表示差分と、その後の view を、そのまま新しい射影へ渡す。
const publish = async (views: Partial<Views>, changes: readonly RuntimeDisplayChange[], previous: DisplayWireState | null, at = 0) =>
  projected(await wire({}, changes, previous, (base) => ({ ...base, ...views }), { ...quietLosses, at }));
type Step<S> = Readonly<{ state: S; displayChanges: readonly RuntimeDisplayChange[] }>;
type Reduce<S> = (state: S, input: Readonly<{ kind: "receive"; material: DecodedMaterial; clock: ClockReading }> | Readonly<{ kind: "deadline"; clock: ClockReading }>) => Step<S>;
// 電文（受信は報の 1 秒後か、名指した時刻）と期限の処理（数だけの時刻）を順に当て、公開ごとの、その分野の一覧を返す。
type Input = DecodedMaterial | readonly [DecodedMaterial, number] | number;
async function lists<S>(unit: UnitId, empty: S, reduce: Reduce<S>, view: (state: S) => Partial<Views>, inputs: readonly Input[]) {
  let state = empty, wired: DisplayWireState | null = null;
  const found: (readonly DisplayRemovalItem[])[] = [], omitted: number[] = [], texts: string[] = [];
  for (const input of inputs) {
    const at = typeof input === "number" ? input : "operation" in input ? Date.parse(input.reportDateTimeRaw) + 1_000 : input[1], clock = { wallTimeMs: at, monotonicMs: 0 };
    const step = reduce(state, typeof input === "number" ? { kind: "deadline", clock } : { kind: "receive", material: "operation" in input ? input : input[0], clock });
    const result = await publish(view(step.state), step.displayChanges, wired, at);
    state = step.state;
    wired = result.state;
    found.push(result.snapshot.removals[unit]?.items ?? []);
    omitted.push(result.snapshot.removals[unit]?.omitted ?? 0);
    texts.push(JSON.stringify(result.snapshot));
  }
  return { found, omitted, last: found.at(-1)!, text: texts.at(-1)! };
}
const flood = (inputs: readonly Input[]) => lists("U-R", initialUnits["U-R"], linkedUnitTable["U-R"].reduce, (state) => ({ flood: linkedUnitTable["U-R"].toView(state) }), inputs);
const tornado = (inputs: readonly Input[]) => lists("U-M", initialUnits["U-M"], linkedUnitTable["U-M"].reduce, (state) => ({ localBulletins: linkedUnitTable["U-M"].toView(state) }), inputs);
const typhoon = (inputs: readonly Input[]) => lists("U-Y", initialUnits["U-Y"], linkedUnitTable["U-Y"].reduce, (state) => ({ typhoon: linkedUnitTable["U-Y"].toView(state) }), inputs);
const nankai = (inputs: readonly Input[]) => lists("U-N", initialUnits["U-N"], linkedUnitTable["U-N"].reduce, (state) => ({ nankai: linkedUnitTable["U-N"].toView(state) }), inputs);
const volcano = (inputs: readonly Input[]) => lists("U-V", initialUnits["U-V"], linkedUnitTable["U-V"].reduce, (state) => ({ volcano: linkedUnitTable["U-V"].toView(state) }), inputs);
const briefing = (inputs: readonly Input[]) => lists("U-B", initialUnits["U-B"], linkedUnitTable["U-B"].reduce, (state) => ({ briefing: linkedUnitTable["U-B"].toView(state) }), inputs);
const weather = (inputs: readonly Input[]) => lists("U-W", initialUnits["U-W"], linkedUnitTable["U-W"].reduce, (state) => ({ weatherCurrent: linkedUnitTable["U-W"].toView(state) }), inputs);

const whole = (text: string) => ({ text, cut: false });
const cancelled = (xml: string) => xml.replace("<InfoType>発表", "<InfoType>取消");
const idOf = (unit: UnitId, subject: string, operation = "normal") => sha256([unit, operation, subject]);
const told = (items: readonly DisplayRemovalItem[]) => items.map(({ name, reason, updatedAt }) => [name, reason, updatedAt]);
// 福井県の府県予報区等の 1 行だけの報（weather-current-unit.test.ts の P4-RL-T01 と同じ切り出し）。
const FUKUI = fixture("18_00_01_260830_VPWW55_fukui_L5").replace(/(<Warning type="気象警報・注意報（府県予報区等）">[\s\S]*?<\/Warning>)[\s\S]*<\/Body>/, "$1</Body>");
const VXKO50 = fixture("16_02_01_220728_VXKO50");
// 手製の差分の元: 見本の洪水の記録。subject・題を替えて使う。
function floodChange(subject: string, title?: string) {
  const step = linkedUnitTable["U-R"].reduce(initialUnits["U-R"], { kind: "receive", material: material(VXKO50, "VXKO50"), clock: { wallTimeMs: Date.parse("2019-05-27T09:00:01+09:00"), monotonicMs: 0 } });
  const after = step.displayChanges[0].after;
  if (after?.unit !== "U-R" || after.current == null) throw new Error("no flood");
  const shown = { ...after, subject, current: { ...after.current, subject, title: title ?? after.current.title } }, base = { unit: "U-R" as const, operation: "normal" as const, subject };
  return { on: { ...base, before: null, after: shown }, off: { ...base, before: shown, after: null, removal: "ended" as const } };
}

describe("P4-RN-T01 acceptance / P4-RN-AC01: the removal list carries the name and the report time of what left the display", () => {
  it("names each unit's record from the last one shown, whatever the reason", async () => {
    const asked = replaceTag("EventID", "20220318193600")(retime("2022-03-18T19:36:00+09:00")(fixture("selected_xml/74_01_01_200512_VYSE50")));
    const mistaken = await nankai([material(asked, "VYSE50"), material(fixture("selected_xml/74_03_01_220318_VYSE50"), "VYSE50")]);
    const named = fixture("synthetic_VPTW60_TC2606");
    expect([
      told((await flood([material(VXKO50, "VXKO50"), material(cancelled(retime("2019-05-27T09:10:00+09:00")(VXKO50)), "VXKO50")])).last),
      told((await tornado([material(fixture("synthetic_VPHW50_tokyo_pair"), "VPHW50"), material(fixture("synthetic_VPHW50_tokyo_cancel"), "VPHW50")])).last),
      told((await typhoon([material(named, "VPTW60"), material(cancelled(retime("2026-06-02T09:20:00+09:00")(named)), "VPTW60")])).last),
      told(mistaken.last),
      told((await volcano([material(fixture("67_01_03_140927_VFVO56"), "VFVO56"), material(fixture("67_01_04_140927_VFVO56"), "VFVO56")])).last),
      told((await volcano([material(fixture("45_01_01_200522_VFVO50"), "VFVO50"), material(fixture("synthetic_VFVO50_cancel"), "VFVO50")])).last),
      told((await volcano([material(fixture("66_01_02_210514_VFVO54"), "VFVO54"), Date.parse("2021-05-14T13:31:00+09:00")])).last),
      told((await weather([material(FUKUI, "VPWW55"), material(fixture("18_00_01_260830_VPNO50_switch"), "VPNO50")])).last),
    ]).toEqual([
      [[{ k: "title", text: whole("○○川上流氾濫警戒情報") }, "cancelled", Date.parse("2019-05-27T09:00:00+09:00")]],
      [[{ k: "title", text: whole("東京都竜巻注意情報") }, "cancelled", Date.parse("2014-02-12T13:19:00+09:00")]],
      [[{ k: "typhoon", number: "2606", name: whole("JANGMI"), kana: whole("チャンミー"), text: whole("台風解析・予報情報") }, "cancelled", Date.parse("2026-06-02T09:10:00+09:00")]],
      [[{ k: "title", text: whole("南海トラフ地震臨時情報（調査中）") }, "cancelled", Date.parse("2022-03-18T19:36:00+09:00")]],
      [[{ k: "volcano", volcano: whole("御嶽山"), text: whole("噴火したもよう"), family: null }, "cancelled", Date.parse("2014-09-27T12:10:00+09:00")]],
      [[{ k: "volcano", volcano: whole("浅間山"), text: whole("レベル３（入山規制）"), family: null }, "cancelled", Date.parse("2020-05-22T13:03:00+09:00")]],
      [[{ k: "volcano", volcano: whole("桜島"), text: null, family: "VFVO54" }, "expired", Date.parse("2021-05-14T12:40:00+09:00")]],
      [[{ k: "prefecture", code: "18" }, "ended", Date.parse("2026-08-30T06:51:00+09:00")]],
    ]);
    // 取り消した理由の字は、値のどこにも載らない（P4-RN-D-TEXT）。
    expect(mistaken.text).not.toContain("誤り");
  });

  it("cuts a title over 192 bytes and a volcano name over 96 bytes, and sends no name for an empty title or an EEW", async () => {
    const eruption = linkedUnitTable["U-V"].reduce(initialUnits["U-V"], { kind: "receive", material: material(fixture("67_01_03_140927_VFVO56"), "VFVO56"), clock: { wallTimeMs: Date.parse("2014-09-27T12:10:01+09:00"), monotonicMs: 0 } }).displayChanges[0];
    if (eruption.after?.unit !== "U-V" || eruption.after.current == null || !("phenomenon" in eruption.after.current)) throw new Error("no eruption");
    const mountain = { unit: "U-V" as const, operation: "normal" as const, subject: eruption.subject }, erupting = { ...eruption.after, current: { ...eruption.after.current, volcanoName: "山".repeat(33) } };
    const floods = [["1", "川".repeat(65)], ["2", "川".repeat(64)], ["3", ""]].map(([id, title]) => floodChange(`normal/VXKO50/${id}`, title));
    const [step] = eews(1), current = step.state.current[0];
    const start = await publish({}, [], null);
    const shown = await publish({}, [...floods.map(({ on }) => on), { ...mountain, before: null, after: erupting }, eewChange(null, current)], start.state);
    const { removals } = (await publish({}, [...floods.map(({ off }) => off), { ...mountain, before: erupting, after: null, removal: "expired" }, eewChange(current, null)], shown.state)).snapshot;
    expect(removals["U-R"]?.items.map(({ name }) => name)).toEqual([null, { k: "title", text: whole("川".repeat(64)) }, { k: "title", text: { text: "川".repeat(64), cut: true } }]);
    expect(removals["U-V"]?.items.map(({ name }) => name)).toEqual([{ k: "volcano", volcano: { text: "山".repeat(32), cut: true }, text: whole("噴火したもよう"), family: null }]);
    expect(removals["U-E"]?.items.map(({ name }) => name)).toEqual([null]);
  });
});

describe("P4-RN-T02 acceptance / P4-RN-AC02: one tsunami takes one row, once nothing of it is left on the display", () => {
  const EVENT = "20240101161010", T0730 = "2024-01-02T07:30:00+09:00", ROW = `normal/VTSE41/${EVENT}`;
  const forecast = (at: string, kind: string, more: Partial<Parameters<typeof vtse41>[0]> = {}) => decodeXml(vtse41({ eventId: EVENT, at, areas: [{ code: "390", name: "石川県能登", kind }], ...more }), "VTSE41");
  const observed = (at: string, serial: number, more: Partial<Parameters<typeof observation>[0]> = {}) =>
    decodeXml(observation({ eventId: EVENT, at, serial, stations: [{ code: "21001", height: "1.2" }], ...more }), more.family ?? "VTSE51");
  const tsunami = (inputs: readonly Input[]) => lists("U-T", noTsunami(), runTsunami, (state) => ({ tsunami: linkedUnitTable["U-T"].toView(state) }), inputs);
  const rows = (items: readonly DisplayRemovalItem[]) => items.map(({ ref, name, reason, updatedAt }) => [ref.id, name, reason, updatedAt]);

  it("lists the lifted forecast and observation as one advisory, and drops the row when a forecast of the tsunami is back", async () => {
    const { found } = await tsunami([forecast(T0730, "62"), observed("2024-01-02T07:31:00+09:00", 1), forecast("2024-01-02T10:00:00+09:00", "71"), forecast("2024-01-02T10:30:00+09:00", "62")]);
    expect(found.map(rows)).toEqual([[], [], [[idOf("U-T", ROW), { k: "tsunami", cls: "advisory" }, "ended", Date.parse(T0730)]], []]);
    // 見本の津波注意報の取消（元の報は作り物）。
    const issued = "2021-08-05T10:40:00+09:00", { last } = await tsunami([forecast(issued, "62", { eventId: "20210805103531" }), material(fixture("38-39_03_01_210805_VTSE41"), "VTSE41")]);
    expect(rows(last)).toEqual([[idOf("U-T", "normal/VTSE41/20210805103531"), { k: "tsunami", cls: "advisory" }, "cancelled", Date.parse(issued)]]);
  });

  it("does not list a cancelled observation while the warning goes on, and lists a tsunami with observations alone by the newer report", async () => {
    const watched = await tsunami([forecast(T0730, "51"), observed("2024-01-02T07:31:00+09:00", 1), observed("2024-01-02T07:31:00+09:00", 1, { infoType: "取消", control: "2024-01-01T22:40:00Z" })]);
    expect(watched.found).toEqual([[], [], []]);
    expect(JSON.parse(watched.text).current.tsunami.wire).toMatchObject({ forecasts: [{ eventId: EVENT }], observations: [] });
    const alone = await tsunami([observed("2024-01-02T07:33:00+09:00", 1, { family: "VTSE52" }), observed("2024-01-02T07:31:00+09:00", 1), Date.parse("2024-01-03T07:33:00+09:00")]);
    expect(rows(alone.last)).toEqual([[idOf("U-T", ROW), { k: "tsunami", cls: null }, "expired", Date.parse("2024-01-02T07:33:00+09:00")]]);
  });

  it("keeps a drill of the same EventID on its own row, named by the heaviest class including an area without a code", async () => {
    const drill = { operation: "training" as const, areas: [{ code: "390", name: "石川県能登", kind: "62" }, { name: "番号の無い区", kind: "51" }] };
    const { last } = await tsunami([forecast(T0730, "62"), forecast(T0730, "62", drill), forecast("2024-01-02T10:00:00+09:00", "60"),
      forecast("2024-01-02T10:01:00+09:00", "60", { ...drill, areas: drill.areas.map((area) => ({ ...area, kind: "60" })) })]);
    expect(rows(last)).toEqual([[idOf("U-T", `training/VTSE41/${EVENT}`, "training"), { k: "tsunami", cls: "warning" }, "ended", Date.parse(T0730)],
      [idOf("U-T", ROW), { k: "tsunami", cls: "advisory" }, "ended", Date.parse(T0730)]]);
  });
});

describe("P4-RN-T03 contractBoundary / P4-RN-AC03: what stays off the removal list", () => {
  it("drops a flood that is shown again without touching the omitted count, and puts it first when it leaves again", async () => {
    const at = (index: number) => floodChange(`normal/VXKO50/${index}`), id = (index: number) => idOf("U-R", `normal/VXKO50/${index}`);
    const start = await publish({}, [], null), shown = await publish({}, [1, 2, 3, 4, 5].map((index) => at(index).on), start.state);
    const five = await publish({}, [1, 2, 3, 4, 5].map((index) => at(index).off), shown.state, 1);
    const back = await publish({}, [at(3).on], five.state, 2);
    const other = await publish({}, [at(9).on], back.state, 3);
    const again = await publish({}, [at(3).off], other.state, 4);
    // また出た公開の一覧の計算が失敗した時は、出た事が一覧に伝わらないまま、もう 1 度消える
    const twice = await publish({}, [at(3).off], again.state, 5);
    const list = ({ snapshot }: typeof five) => [snapshot.removals["U-R"]?.items.map((item) => [item.ref.id, item.at]), snapshot.removals["U-R"]?.omitted];
    expect([five, back, again, twice].map(list)).toEqual([[[[id(5), 1], [id(4), 1], [id(3), 1], [id(2), 1]], 1], [[[id(5), 1], [id(4), 1], [id(2), 1]], 1],
      [[[id(3), 4], [id(5), 1], [id(4), 1], [id(2), 1]], 1], [[[id(3), 5], [id(5), 1], [id(4), 1], [id(2), 1]], 1]]);
    expect(other.snapshot.removals).toBe(back.snapshot.removals);
  });

  it("leaves out a replaced briefing but keeps a replaced prefecture row", async () => {
    const t = Date.parse("2026-08-27T04:48:00+09:00"), report = (name: string) => material(fixture(name), "VPBS50");
    const replaced = await briefing([[report("VPBS50_YJPNB202608270448"), t], [report("VPBS50_HJPNB202608270308"), t + 30_000]]);
    expect([replaced.found, replaced.omitted]).toEqual([[[], []], [0, 0]]);
    const moved = retime("2026-08-30T11:10:00+09:00")(FUKUI).replaceAll("<Code>180000</Code>", "<Code>170000</Code>");
    expect(told((await weather([material(FUKUI, "VPWW55"), material(moved, "VPWW55")])).last)).toEqual([[{ k: "prefecture", code: "18" }, "replaced", Date.parse("2026-08-30T06:51:00+09:00")]]);
  });

  it("lists the Nankai current and information of one report once", async () => {
    const report = (name: string, family = "VYSE50") => material(fixture(`selected_xml/${name}`), family), ids = (items: readonly DisplayRemovalItem[]) => items.map((item) => item.ref.id);
    const CURRENT = idOf("U-N", "normal/nankai/current");
    const advisory = await nankai([report("74_01_05_200512_VYSE50"), Date.parse("2020-05-12T16:32:00+09:00") + 7 * DAY_MS]);
    const bulletin = await nankai([report("75_01_01_200512_VYSE51", "VYSE51"), Date.parse("2020-05-12T16:38:00+09:00") + 7 * DAY_MS]);
    const issued = Date.parse("2020-05-12T16:28:00+09:00"), warning = await nankai([report("74_01_04_200512_VYSE50"), issued + 7 * DAY_MS, issued + 14 * DAY_MS]);
    expect([advisory.found, bulletin.found, warning.found].map((found) => found.map(ids))).toEqual([[[], [CURRENT]], [[], [idOf("U-N", "normal/VYSE51/20200512163800")]], [[], [], [CURRENT]]]);
    expect(warning.omitted).toEqual([0, 0, 0]);
  });
});
