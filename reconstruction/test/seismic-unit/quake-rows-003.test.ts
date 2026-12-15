import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { SeismicDailyHistory, SeismicInput, SeismicRecentQuake, SeismicUnitState } from "../../contracts/p3-seismic-unit.types";
import type {
  DisplayCutText, DisplayStateMark, DisplayValueText, DisplayWireSnapshot, EarthquakeRowWire, WireDetailResponse,
} from "../../contracts/p4-display-wire.types";
import { CheckpointCoordinator, hashEnvelope, serializedEnvelope } from "../../src/checkpoint/checkpoint";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { knownStage } from "../../src/domains/seismic/seismic";
import { startDisplayServer } from "../../src/http-sse/http-sse";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { WIRE_INDEX_PAGE, wirePage } from "../../src/runtime/owner-runtime";
import { reduceSeismicUnit, seismicUnitCodec, toSeismicView } from "../../src/units/seismic/seismic-unit";
import { WIRE_LIMITS } from "../../src/view-projector/display-wire";
import { projectDomain, projectSnapshot, seismicTally } from "../../src/view-projector/view-projector";
import corpus from "../../tools/corpus/sequences.json";
import { baseInput, projected, wire } from "../display-wire/display-wire-fixture";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { clock, decodeFixture, decodeXml, emptyState, fixtureXml, receive, replaceTag, sentLater, vxse53 } from "./seismic-fixture";

// P4-UQ-QUAKE-ROWS-003 の試験（T01〜T03）。場面は表 §3、守る条件は表 §0.1。

const DAY = 86_400_000;
const OPS = ["normal", "training", "test"] as const;
const LIMIT = { normal: 256, training: 9, test: 9 } as const;
const D = (day: number, hms: string) => `2026-12-${String(day).padStart(2, "0")}T${hms}+09:00`;
const ms = (day: number, hms: string) => Date.parse(D(day, hms));
const iso = (at: number) => new Date(at + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00");
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const keyText = (row: SeismicRecentQuake) => row.originTimeRaw ?? row.reportDateTimeRaw ?? "";
const keyOf = (row: SeismicRecentQuake) => Date.parse(keyText(row));
type Quake = Readonly<{ id: string; at: string; origin?: string; maxInt?: string; serial?: number; infoType?: "訂正" | "取消"; training?: boolean }>;
const quake = (q: Quake) => vxse53({ eventId: q.id, at: q.at, origin: q.origin, maxInt: q.maxInt, serial: q.serial, infoType: q.infoType, operation: q.training ? "訓練" : undefined });

// 表 §0.1 の I1〜I4・I6・I9（区分ごと。I5 は件数の欄を外したので形で成り立つ）。exempt は名指しの例外 E1・E2 の行。I7 は確かめた時計の期限の入力の後に tick が見る。
function holds(state: SeismicUnitState, exempt: ReadonlySet<string> = new Set()): void {
  const broken: string[] = [];
  for (const operation of OPS) {
    const history = state.daily[operation], pairs = new Map(history.counted.map(([id, stage, at]) => [id, { stage, at }]));
    if (pairs.size !== history.counted.length || history.counted.length > 2048) broken.push(`${operation} I1 pairs`);
    if ((history.maxInt == null ? -1 : knownStage(history.maxInt) ?? -1) !== Math.max(-1, ...[...pairs.values()].map((pair) => pair.stage))) broken.push(`${operation} I4`);
    if (history.recent.length > LIMIT[operation]) broken.push(`${operation} I6 limit`);
    history.recent.forEach((row, index) => {
      const next = history.recent[index + 1];
      if (!ISO.test(keyText(row)) || keyText(row).length > 40) broken.push(`${operation} I6 key ${row.eventId}`);
      if (next != null && !(keyOf(row) > keyOf(next) || keyOf(row) === keyOf(next) && row.eventId > next.eventId)) broken.push(`${operation} I6 order ${row.eventId}`);
      if (row.reportDateTimeRaw != null && keyOf(row) > Date.parse(row.reportDateTimeRaw)) broken.push(`${operation} I9 ${row.eventId}`);
      if (row.cancelled || exempt.has(row.eventId)) return;
      if (pairs.get(row.eventId)?.at !== keyOf(row)) broken.push(`${operation} I2 ${row.eventId}`);
      if ((pairs.get(row.eventId)?.stage ?? -2) < (knownStage(row.maxInt) ?? -1)) broken.push(`${operation} I3 ${row.eventId}`);
    });
  }
  expect(broken).toEqual([]);
}
// 1 段を流し、I8（daily が変わった回は contentRevision が上がる）と守る条件を見る。
function go(state: SeismicUnitState, input: SeismicInput, exempt?: ReadonlySet<string>): SeismicUnitState {
  const next = reduceSeismicUnit(state, input).state;
  if (next.daily !== state.daily) expect(next.contentRevision).toBeGreaterThan(state.contentRevision);
  holds(next, exempt);
  return next;
}
const take = (state: SeismicUnitState, xml: string, now = Date.parse(/<ReportDateTime>([^<]+)/.exec(xml)![1]), origin: "replay" | "recovery" = "replay") =>
  go(state, { kind: "receive", material: decodeXml(xml, "VXSE53", undefined, origin), clock: clock(now) });
// 期限の入力。確かめた時計の後は I7（どの行の鍵と組の時刻も ＋24 時間が今より後）。
function tick(state: SeismicUnitState, now: number, basis?: "unverified"): SeismicUnitState {
  const next = go(state, { kind: "deadline", clock: clock(now), ...basis == null ? {} : { basis } });
  if (basis == null) for (const operation of OPS)
    expect([...next.daily[operation].recent.map(keyOf), ...next.daily[operation].counted.map(([, , at]) => at)].filter((at) => at + DAY <= now)).toEqual([]);
  return next;
}
const rows = (state: SeismicUnitState, operation: (typeof OPS)[number] = "normal") => state.daily[operation].recent.map((row) => [row.eventId, row.cancelled]);
const pairs = (state: SeismicUnitState, operation: (typeof OPS)[number] = "normal") => state.daily[operation].counted;
const max = (state: SeismicUnitState) => state.daily.normal.maxInt == null ? null : knownStage(state.daily.normal.maxInt);
// 行数／件数／droppedOld（D-DROPPED=A: 組のうち同じ EventID の行が無いもの）。
const trio = (state: SeismicUnitState) => { const ids = new Set(state.daily.normal.recent.map((row) => row.eventId));
  return [state.daily.normal.recent.length, state.daily.normal.counted.length, state.daily.normal.counted.filter(([id]) => !ids.has(id)).length]; };
const wireOf = async (state: SeismicUnitState) => projected(await wire({ quake: state }, [], null));
const roundTrip = (state: SeismicUnitState) => seismicUnitCodec.decode(JSON.parse(JSON.stringify(seismicUnitCodec.encode(state))) as JsonValue);

describe("P4-UQ-QUAKE-ROWS-003", () => {
  // 受入条件 P4-UQR3-AC01・AC02・AC03・AC08: 表 §3 の S1〜S10・S12〜S14・S16。
  it("P4-UQR3-T01 acceptance / AC01・AC02・AC03・AC08: rows and counts live 24 hours from the origin", async () => {
    // S1: 前の日 23:58 の地震を 00:01 に受けると行と件数に入る。S12: 時計を確かめていない期限の入力では外れない。S2: 確かめた時計の 23:58:00 で外れ、最大震度を残りから数え直す。
    const A = "20261213235800", B = "20261214003000";
    let s = take(emptyState(), quake({ id: A, at: D(14, "00:01:00"), origin: D(13, "23:58:00"), maxInt: "5-" }));
    expect([rows(s), pairs(s), max(s)]).toEqual([[[A, false]], [[A, 5, ms(13, "23:58:00")]], 5]);
    s = take(s, quake({ id: B, at: D(14, "00:31:00"), origin: D(14, "00:30:00"), maxInt: "3" }));
    const due = ms(14, "23:58:00");
    expect([tick(s, due, "unverified").daily, tick(s, due - 1).daily]).toEqual([s.daily, s.daily]);
    expect(tick(s, due, "unverified").daily).toBe(s.daily);
    const s2 = tick(s, due);
    expect([rows(s2), pairs(s2), max(s2)]).toEqual([[[B, false]], [[B, 3, ms(14, "00:30:00")]], 3]);
    // S3: 時計が 2 分遅れていても、報の時刻までに起きた地震は入る。
    const C = "20261214100200";
    const s3 = take(emptyState(), quake({ id: C, at: D(14, "10:03:30"), origin: D(14, "10:02:00") }), ms(14, "10:00:00"));
    expect([rows(s3), pairs(s3)]).toEqual([[[C, false]], [[C, 4, ms(14, "10:02:00")]]]);
    // S8: (a) 発生が報の時刻より後 (b) 報も発生も 30 時間先。どちらも行にも件数にもならない。
    const a8 = take(emptyState(), quake({ id: "20261214110500", at: D(14, "11:00:00"), origin: D(14, "11:05:00") }));
    const far = ms(14, "12:00:00") + 30 * 3_600_000;
    const b8 = take(emptyState(), quake({ id: "20261215180000", at: iso(far), origin: iso(far - 60_000) }), ms(14, "12:00:00"));
    expect([a8.daily, b8.daily]).toEqual([emptyState().daily, emptyState().daily]);
    // S7: 数えた地震の訂正で発生時刻が 25 時間前になる: 行も組の時刻も前のまま、段階は上がり、前の時刻の 24 時間後に外れる。
    const C7 = "20261214120000";
    const s7a = take(emptyState(), quake({ id: C7, at: D(14, "12:01:00"), origin: D(14, "12:00:00"), maxInt: "3" }));
    const s7 = take(s7a, quake({ id: C7, at: D(14, "14:00:00"), origin: D(13, "13:00:00"), maxInt: "5+", serial: 2, infoType: "訂正" }));
    expect([s7.daily.normal.recent, pairs(s7), max(s7)]).toEqual([s7a.daily.normal.recent, [[C7, 6, ms(14, "12:00:00")]], 6]);
    expect(trio(tick(s7, ms(14, "12:00:00") + DAY))).toEqual([0, 0, 0]);

    // S4: 24 時間に通常の地震 300 件、うち 10 件が全取消（新しい 256 件の中に 6 件、古い 44 件の中に 4 件）。
    const base = ms(14, "00:00:00"), id4 = (index: number) => String(20261214000000 + index);
    let s4 = emptyState();
    for (let index = 0; index < 300; index++)
      s4 = take(s4, quake({ id: id4(index), at: iso(base + index * 240_000 + 60_000), origin: iso(base + index * 240_000), maxInt: "3" }));
    const gone = [0, 10, 20, 30, 100, 150, 200, 250, 280, 299];
    for (const index of gone) s4 = take(s4, quake({ id: id4(index), at: iso(base + 20 * 3_600_000), origin: iso(base + index * 240_000), serial: 2, infoType: "取消" }));
    const newest = Array.from({ length: 256 }, (_, index) => 299 - index);
    expect(rows(s4)).toEqual(newest.map((index) => [id4(index), gone.includes(index)]));
    expect([pairs(s4).length, s4.daily.normal.recent.filter((row) => !row.cancelled && pairs(s4).some(([id]) => id === row.eventId)).length, trio(s4)])
      .toEqual([290, 250, [256, 290, 40]]);
    const w4 = (await wireOf(s4)).snapshot.current.earthquake;
    expect(w4.wire.daily.find((item) => item.operation === "normal")).toMatchObject({ count: 290, droppedOld: 40 });
    // S5: 外れた古い地震の 1 件が全取消 → 件数 289・droppedOld 39、行は変わらない。
    const s5 = take(s4, quake({ id: id4(5), at: iso(base + 20 * 3_600_000 + 60_000), origin: iso(base + 5 * 240_000), serial: 2, infoType: "取消" }));
    expect([s5.daily.normal.recent === s4.daily.normal.recent, trio(s5)]).toEqual([true, [256, 289, 39]]);
    // S6: 外れた古い地震の続報（震度 6強、発生時刻は同じ）→ 行は戻らず、組の段階と最大震度が上がる。
    const s6 = take(s4, quake({ id: id4(6), at: iso(base + 20 * 3_600_000 + 60_000), origin: iso(base + 6 * 240_000), maxInt: "6+", serial: 2 }));
    expect([s6.daily.normal.recent === s4.daily.normal.recent, pairs(s6).find(([id]) => id === id4(6))?.[1], max(s6), trio(s6)]).toEqual([true, 8, 8, [256, 290, 40]]);
    // S10: 訓練の地震 10 件 → 訓練の行は新しい 9 行、通常の件数は変わらない。
    let s10 = s4;
    const idT = (index: number) => String(20261214500000 + index);
    for (let index = 0; index < 10; index++)
      s10 = take(s10, quake({ id: idT(index), at: iso(base + 20 * 3_600_000 + (index + 1) * 60_000), origin: iso(base + 20 * 3_600_000 + index * 60_000), training: true }));
    expect([rows(s10, "training"), s10.daily.normal]).toEqual([Array.from({ length: 9 }, (_, index) => [idT(9 - index), false]), s4.daily.normal]);
    // S9: 30 時間止まった後の復元は通り、確かめた時計の期限の入力 1 回で全部の行と組が外れる（確かめた時計の復元は同じ期限の処理を通る）。
    const stop = base + 20 * 3_600_000 + 30 * 3_600_000, persisted = JSON.parse(JSON.stringify(seismicUnitCodec.encode(s10)));
    const restored = reduceSeismicUnit(emptyState(), { kind: "restore", persisted, clock: clock(stop), basis: "unverified" });
    expect([restored.decisions, restored.state.daily]).toEqual([[], s10.daily]);
    expect(reduceSeismicUnit(emptyState(), { kind: "restore", persisted, clock: clock(stop) }).state.daily).toEqual(tick(restored.state, stop).daily);
    const s9 = tick(restored.state, stop);
    expect(OPS.map((operation) => [rows(s9, operation), pairs(s9, operation), s9.daily[operation].maxInt])).toEqual(OPS.map(() => [[], [], null]));

    // S13: ヘルツの反例の列（通常、行数／件数／droppedOld）。
    const HA = "20261213235700", HB = "20261213235800";
    let h = take(emptyState(), quake({ id: HA, at: D(13, "23:58:00"), origin: D(13, "23:57:00") }));
    h = take(h, quake({ id: HB, at: D(13, "23:59:00"), origin: D(13, "23:58:00") }));
    expect(trio(h)).toEqual([2, 2, 0]); // (1)
    h = take(h, quake({ id: HB, at: D(13, "23:59:20"), origin: D(13, "23:58:00"), maxInt: "5-", serial: 2 }));
    expect(trio(h)).toEqual([2, 2, 0]); // (2)
    h = take(h, quake({ id: HB, at: D(13, "23:59:40"), origin: D(13, "23:58:00"), serial: 3, infoType: "取消" }));
    expect([trio(h), rows(h)]).toEqual([[2, 1, 0], [[HB, true], [HA, false]]]); // (3)
    const crossed = tick(h, ms(14, "00:00:30"));
    expect([crossed.daily === h.daily, trio(crossed)]).toEqual([true, [2, 1, 0]]); // (4)
    const saved = roundTrip(crossed);
    if (saved.kind !== "restored") throw new Error(saved.reason);
    expect([seismicUnitCodec.encode(crossed).schemaVersion, trio(saved.state)]).toEqual(["p3-seismic-unit-v12", [2, 1, 0]]); // (5)
    h = saved.state;
    for (let index = 0; index < 255; index++)
      h = take(h, quake({ id: String(20261214100000 + index), at: iso(ms(14, "00:01:30") + index * 60_000), origin: iso(ms(14, "00:01:00") + index * 60_000) }));
    const w6 = await wireOf(h), q6 = w6.snapshot.current.earthquake;
    expect([trio(h), rows(h).some(([id]) => id === HA), q6.wire.rows.length, q6.wire.heldRows, q6.wire.daily[0].droppedOld,
      wirePage(0, WIRE_INDEX_PAGE, w6.state.earthquake?.rows ?? [], () => ({}))?.pageCount]).toEqual([[256, 256, 1], false, 55, 256, 1, 8]); // (6)
    h = take(h, quake({ id: HA, at: D(14, "04:17:00"), origin: D(14, "04:16:00"), serial: 2, infoType: "訂正" }));
    const q7 = (await wireOf(h)).snapshot.current.earthquake;
    expect([trio(h), rows(h)[0], rows(h).some(([id]) => id === HB), pairs(h).find(([id]) => id === HA)?.[2], q7.wire.rows[0].eventId])
      .toEqual([[256, 256, 0], [HA, false], false, ms(14, "04:16:00"), HA]); // (7)

    // S14: 時計 0・発生 −1,000 ms・報 0 は窓の内で、組の時刻 −1,000 で保存・復元できる。
    const s14 = take(emptyState(), quake({ id: "19700101085959", at: "1970-01-01T09:00:00+09:00", origin: "1970-01-01T08:59:59+09:00" }), 0);
    const back14 = roundTrip(s14);
    expect([pairs(s14), back14.kind === "restored" ? back14.state.daily : back14.kind]).toEqual([[["19700101085959", 4, -1_000]], s14.daily]);
    // S16: 取り直しで前の日 23:59 発生の VXSE53 を翌 07:00 に当てると 1 件（D-RECOVERY-24=A）。
    const s16 = take(emptyState(), quake({ id: "20261213235900", at: D(14, "00:01:00"), origin: D(13, "23:59:00") }), ms(14, "07:00:00"), "recovery");
    expect([rows(s16), pairs(s16)]).toEqual([[["20261213235900", false]], [["20261213235900", 4, ms(13, "23:59:00")]]]);
  }, 120_000);
});

// 3 区分の行と組を上限まで持つ state（行の鍵は読める ISO、組の段階は −1、鍵の時刻は窓の内）。
function fullState(rowsOf: Readonly<Record<(typeof OPS)[number], number>>, pairCount = 0, pairAt = ms(14, "12:00:00")): SeismicUnitState {
  const template = take(emptyState(), quake({ id: "20261214000000", at: D(14, "00:01:00"), origin: D(14, "00:00:00") })).daily.normal.recent[0];
  const history = (operation: string, count: number): SeismicDailyHistory => ({ maxInt: null,
    counted: Array.from({ length: pairCount }, (_, index) => [`${operation}-${String(index).padStart(4, "0")}`, -1, pairAt] as const),
    recent: Array.from({ length: count }, (_, index) => ({ ...template, eventId: String(20261214000000 + count - index), originTimeRaw: iso(ms(14, "12:00:00") - index * 1_000) })) });
  return { ...emptyState(), daily: { normal: history("normal", rowsOf.normal), training: history("training", rowsOf.training), test: history("test", rowsOf.test) } };
}
// run の間の JSON.stringify のうち、地震 24時間の行（SeismicRecentQuake）と数えた組（[EventID, 段階, 時刻]）の数。
async function serialized(run: () => unknown): Promise<readonly [number, number]> {
  const spy = vi.spyOn(JSON, "stringify");
  let values: unknown[] = [];
  try { await run(); values = spy.mock.calls.map(([value]) => value as unknown); } finally { spy.mockRestore(); }
  const row = (value: unknown) => value != null && typeof value === "object" && "hypocenterName" in value && "eventId" in value;
  const pair = (value: unknown) => Array.isArray(value) && value.length === 3 && typeof value[0] === "string" && typeof value[2] === "number";
  return [values.filter(row).length, values.filter(pair).length];
}
// 読むだけの checkpoint の file system（slot の名前 → 中身）。
const slots = (files: Readonly<Record<string, Uint8Array>>): CheckpointFileSystem => ({ readFile: (path) => files[path.split(/[\\/]/).at(-1) ?? ""] ?? null,
  unlinkSync: () => {}, mkdir: async () => {}, open: async () => { throw new Error("read only"); }, rename: async () => {}, syncDirectory: async () => {} });
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

const WORKER = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null } as const;
const AT = Date.parse("2099-01-01T12:00:00+09:00");
// owner を structuredClone で越える harness（worker を通した経路）。send は U-Q の報を 1 件流す。
async function bootRows() {
  const path = mkdtempSync(join(tmpdir(), "fleq-uqr3-"));
  directories.push(path);
  const wires: DisplayWireSnapshot[] = [];
  let at = { wallTimeMs: AT, monotonicMs: 1 }, sequence = 0;
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "old"),
    diagnosticDirectory: join(path, "diagnostics") }, linkedUnitCodecs, { clock: () => at, notificationAdapter: manualAdapter().adapter,
    display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); }, flushWire: () => {} } });
  harnesses.push(h);
  await startHarness(h, "q3", at);
  const send = (id: string, origin: string, training = false) => submit(h, envelope("q3", "VXSE53", `q3-${++sequence}`,
    Buffer.from(quake({ id, at: iso(Date.parse(origin) + 20_000), origin, training })), at, sequence));
  return { h, wires, send, advance: (ms: number) => { at = { wallTimeMs: at.wallTimeMs + ms, monotonicMs: at.monotonicMs + ms }; } };
}
const directories: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  await Promise.allSettled(harnesses.splice(0).map((h) => h.root.diagnostics.flush()));
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("P4-UQ-QUAKE-ROWS-003 boundaries", () => {
  // 契約境界 P4-UQR3-AC04: v12 の保存と復元の境界。
  it("P4-UQR3-T02 contractBoundary / AC04 (a): v12 round trip, refusals, and the v11 slots", () => {
    const full = fullState({ normal: 256, training: 9, test: 9 });
    const state: SeismicUnitState = { ...full, daily: { ...full.daily, test: { ...full.daily.test, counted: [["P", -1, -1_000]] } } };
    const payload = JSON.parse(JSON.stringify(seismicUnitCodec.encode(state))) as Record<string, JsonValue> & { daily: Record<string, Record<string, JsonValue[]>> };
    const back = seismicUnitCodec.decode(payload);
    expect(back.kind === "restored" ? back.state.daily : back.kind).toEqual(state.daily); // (a1)
    const edit = (operation: string, field: "recent" | "counted", value: JsonValue[]) =>
      seismicUnitCodec.decode({ ...payload, daily: { ...payload.daily, [operation]: { ...payload.daily[operation], [field]: value } } }).kind;
    const row = payload.daily.normal.recent[0] as Record<string, JsonValue>;
    expect([seismicUnitCodec.decode({ ...payload, schemaVersion: "p3-seismic-unit-v11" }).kind,
      edit("normal", "recent", [{ ...row, eventId: "20261214999999" }, ...payload.daily.normal.recent]),
      edit("training", "recent", [{ ...row, eventId: "20261214999999" }, ...payload.daily.training.recent]),
      edit("normal", "recent", [{ ...row, originTimeRaw: "2026-99-14T12:00:00+09:00" }, ...payload.daily.normal.recent.slice(1)]),
      edit("test", "counted", [["P", -1, 0.5]]), edit("test", "counted", [["P", -1, 2 ** 53]])]).toEqual(Array.from({ length: 6 }, () => "invalid"));
    // (a2) slot が v11 だけ: unknownSchema で復元しない。(a3) v11 と v12 が並ぶ: v12 から復元し、その run の U-Q の保存は止まる。
    const slot = (schemaVersion: string, generation: number) =>
      serializedEnvelope(hashEnvelope({ schemaVersion, unit: "U-Q", generation, capturedAt: 1, payload: { ...payload, schemaVersion }, inputBoundary: null }));
    const coordinator = (files: Readonly<Record<string, Uint8Array>>) =>
      new CheckpointCoordinator("state", { "U-Q": seismicUnitCodec }, slots(files), () => ({ wallTimeMs: 5_000, monotonicMs: 5 }), () => {});
    const old = coordinator({ "U-Q-A.json": slot("p3-seismic-unit-v11", 1) });
    expect([old.restoreUnit("U-Q"), old.saves("U-Q")]).toEqual([{ kind: "unavailable", reason: "unknownSchema" }, false]);
    const mixed = coordinator({ "U-Q-A.json": slot("p3-seismic-unit-v11", 1), "U-Q-B.json": slot("p3-seismic-unit-v12", 2) });
    const restored = mixed.restoreUnit("U-Q");
    const decoded = restored.kind === "restored" ? seismicUnitCodec.decode(restored.envelope.payload) : null;
    expect([restored.kind === "restored" ? restored.envelope.schemaVersion : restored, decoded?.kind === "restored" ? decoded.state.daily : decoded, mixed.saves("U-Q")])
      .toEqual(["p3-seismic-unit-v12", state.daily, false]);
  });

  // 契約境界 P4-UQR3-AC05・AC06 (4)・AC07 (4)・AC09: wire の行とページ、型の最大のページ、旧の経路、固定の部分の byte。
  it("P4-UQR3-T02 contractBoundary / AC05・AC06・AC07・AC09 (b)(c)(d)(f): pages, the widest page, the legacy cut and the fixed bytes", async () => {
    // (c) 型の最大の 32 行の part: "rows" の応答は 65,536 以下（pageBudget で外れる行が無い）。
    const MS = Number.MAX_SAFE_INTEGER, x = (n: number) => "x".repeat(n), cut = (n: number): DisplayCutText => ({ text: x(n), cut: false });
    const value = (): DisplayValueText => ({ v: x(WIRE_LIMITS.valueRaw), desc: x(WIRE_LIMITS.description), cut: false });
    const marks: readonly DisplayStateMark[] = ["unconfirmed", "restored", "expiryPending", "capacityExceeded"];
    const widest: EarthquakeRowWire = { eventId: x(WIRE_LIMITS.eventId), operation: "training", origin: x(WIRE_LIMITS.time), reportTime: x(WIRE_LIMITS.time),
      hypo: cut(WIRE_LIMITS.hypocenter), mag: value(), depth: value(), depthBound: "upper", maxInt: null, cancelled: false, overseas: false, maxLg: null, tsunami: cut(WIRE_LIMITS.tsunamiEval),
      strongest: Array.from({ length: 8 }, () => "99999999"), omittedStrongest: MS, tsunamiCodes: Array.from({ length: 4 }, () => "9999"), omittedTsunamiCodes: MS, marks, unknownAreas: MS, ref: { id: x(64), rev: x(64) } };
    const revision = "9".repeat(16), wrap = (pageCount: number) => ({ kind: "ok" as const, part: "rows" as const, revision, page: 0, pageCount });
    const page = wirePage(0, WIRE_INDEX_PAGE, Array.from({ length: 32 }, () => widest), wrap);
    expect([page?.items.length, page?.omitted, Buffer.byteLength(JSON.stringify({ streamId: x(64), ...wrap(page!.pageCount), ...page })) <= 65_536]).toEqual([32, [], true]);

    // (d) 旧の経路の U-Q の view の daily は区分ごとに新しい 9 行。toSeismicView は切らない。
    const big = fullState({ normal: 256, training: 9, test: 9 }, 2048);
    const { input } = await baseInput();
    const legacy = projectSnapshot({ ...input, earthquake: toSeismicView(big) }, null).state.domains.earthquake.full.view.daily;
    expect([OPS.map((operation) => legacy[operation].recent), toSeismicView(big).daily.normal.recent.length])
      .toEqual([OPS.map((operation) => big.daily[operation].recent.slice(0, 9)), 256]);

    // (f) 分野の投影の U-Q の固定の部分の byte は daily を直列化した値と同じ（行 274・組 6,144 の state と、その受信 1 回の後）。
    const meta = { confirmation: input.confirmation.units["U-Q"] };
    const first = projectDomain("U-Q", null, toSeismicView(big), [], meta, new Map(), new Set(), seismicTally);
    const step = receive(big, decodeXml(quake({ id: "20261214130000", at: D(14, "13:01:00"), origin: D(14, "13:00:00") }), "VXSE53"), clock(ms(14, "13:01:00")));
    const second = projectDomain("U-Q", first.projection, toSeismicView(step.state), step.displayChanges, meta, first.eventRefs, new Set(), seismicTally);
    expect([first.projection.utf8Bytes, second.projection.utf8Bytes, step.state.daily.normal.recent[0].eventId])
      .toEqual([Buffer.byteLength(JSON.stringify(first.projection.full)), Buffer.byteLength(JSON.stringify(second.projection.full)), "20261214130000"]);
  });

  // 契約境界 P4-UQR3-AC05 (3)(4): composition-root の part: "rows"（S11）と HTTP の往復。
  it("P4-UQR3-T02 contractBoundary / AC05 (b)(e): S11 pages through composition-root and the HTTP detail request", async () => {
    const { h, wires, send } = await bootRows();
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER, detail: (input) => h.root.requestDetail(input) });
    try {
      // S11: 通常 55 行と訓練 5 行（訓練は混ざった時刻、1 行は通常の行と同じ鍵）。
      const sent: { origin: string; operation: "normal" | "training"; id: string }[] = [];
      for (let index = 0; index < 55; index++) sent.push({ origin: iso(AT - (60 - index) * 60_000), operation: "normal", id: String(20990101100000 + index) });
      for (const [index, minutes] of [[0, 10], [1, 23], [2, 31], [3, 47], [4, 58]] as const)
        sent.push({ origin: iso(AT - minutes * 60_000 - (index === 0 ? 0 : 30_000)), operation: "training", id: String(20990101200000 + index) });
      for (const item of sent) await send(item.id, item.origin, item.operation === "training");
      const order = (item: (typeof sent)[number]) => [-Date.parse(item.origin), item.operation === "normal" ? 0 : 1] as const;
      const expected = [...sent].sort((left, right) => order(left)[0] - order(right)[0] || order(left)[1] - order(right)[1] || (left.id < right.id ? 1 : -1))
        .map((item) => [item.origin, item.operation, item.id, false, sha256(["U-Q", item.operation, `${item.operation}/earthquake/${item.id}`])]);
      const shown = wires.at(-1)!, quakeDomain = shown.current.earthquake;
      const ask = async (detail: Readonly<{ revision: string; page: number }>, streamId = shown.streamId) => {
        const asked = h.root.requestDetail({ streamId, detail: { unit: "U-Q", part: "rows", ...detail } });
        const response = await asked.response;
        asked.done();
        return response as WireDetailResponse;
      };
      const rev = quakeDomain.contentRevision, pages = [await ask({ revision: rev, page: 0 }), await ask({ revision: rev, page: 1 })];
      const items = pages.flatMap((response) => response.kind === "ok" && response.part === "rows" ? response.items.map((entry) => entry.item) : []);
      expect([quakeDomain.wire.rows.length, quakeDomain.wire.heldRows, pages.map((response) => response.kind === "ok" && response.part === "rows" ? [response.items.length, response.pageCount] : response)])
        .toEqual([55, 60, [[32, 2], [28, 2]]]);
      expect(items.map((row) => [row.origin, row.operation, row.eventId, row.cancelled, row.ref.id])).toEqual(expected);
      expect(items.slice(0, 55)).toEqual(quakeDomain.wire.rows);
      expect(await ask({ revision: String(Number(rev) + 1), page: 0 })).toEqual({ kind: "error", reason: "versionChanged", revision: rev });

      // (e) HTTP: id の無い要求は 200 で行を返し、id を付けると 400、前の stream の streamId は versionChanged。
      const get = (query: string) => new Promise<Readonly<{ status: number; body: Record<string, unknown> }>>((resolve, reject) => {
        const sentRequest = httpRequest({ host: "127.0.0.1", port: server.port, path: `/api/display/wire/detail?${query}`, agent: false }, (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => { text += chunk; });
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text === "" ? {} : JSON.parse(text) as Record<string, unknown> }));
        });
        sentRequest.on("error", reject);
        sentRequest.end();
      });
      const query = (streamId: string) => `streamId=${streamId}&unit=U-Q&part=rows&revision=${rev}&page=0`;
      const ok = await get(query(shown.streamId));
      expect([ok.status, (ok.body.items as { item: unknown }[] | undefined)?.map((entry) => entry.item)]).toEqual([200, items.slice(0, 32)]);
      expect((await get(`${query(shown.streamId)}&id=${"0".repeat(64)}`)).status).toBe(400);
      const stale = await get(query("0".repeat(64)));
      expect(stale.body).toMatchObject({ kind: "error", reason: "versionChanged" });
    } finally {
      await server.close();
    }
  }, 60_000);

  // 契約境界 P4-UQR3-AC03 (2): 記録の期限を過ぎて届いた報の受信は、ほかの地震の行と組を外さない（外すのは確かめた時計の期限の入力だけ）。
  it("P4-UQR3-T02 contractBoundary / AC03 (2): a receive past its record's deadline leaves other rows and pairs to the deadline input", () => {
    const A = "20261214100000", now = ms(15, "10:00:30");
    const s = take(emptyState(), quake({ id: A, at: D(14, "10:01:00"), origin: D(14, "10:00:00") }));
    const late = go(s, { kind: "receive", material: decodeXml(quake({ id: "20261214092900", at: D(14, "09:30:00"), origin: D(14, "09:29:00") }), "VXSE53"), clock: clock(now) });
    expect([rows(late), pairs(late)]).toEqual([[[A, false]], [[A, 4, ms(14, "10:00:00")]]]);
    expect(trio(tick(late, now))).toEqual([0, 0, 0]);
  });

  // 契約境界 P4-UQR3-AC07 (2): 変わらない行・組の byte を数え直さない。期待は「変わった要素の数 × 数える所の数」で書く。
  // 数える所は unit の予約（owner）・新しい経路の投影・旧の経路の投影の 3 つ（root の 2 つは structuredClone の後の view を数える）。
  it("P4-UQR3-T02 contractBoundary / AC07 (2): through the owner's clone, one new quake is measured once per counting site", async () => {
    const { h, send } = await bootRows();
    for (let index = 0; index < 40; index++) await send(String(20990101100000 + index), iso(AT - (60 - index) * 60_000));
    // 変わった要素は新しい行 1・新しい組 1（通常の区分。新しい行は旧の経路の 9 行に入る）。
    expect(await serialized(() => send("20990101113000", iso(AT - 15 * 60_000)))).toEqual([3, 3]);
  }, 60_000);

  it("P4-UQR3-T02 contractBoundary / AC07 (2): a later send of the same report keeps the equal row and measures nothing again", async () => {
    const xml = quake({ id: "20261214100000", at: D(14, "10:01:00"), origin: D(14, "10:00:00") });
    const s = receive(emptyState(), decodeXml(xml, "VXSE53"), clock(ms(14, "10:01:30"))).state;
    let next = s;
    // 送信時刻だけが進んだ続報は新しい版として採るが、行と組の値は変わらない（変わった要素 0）。
    const counts = await serialized(() => { next = receive(s, decodeXml(sentLater(xml, 5), "VXSE53"), clock(ms(14, "10:01:40"))).state; });
    expect([next.contentRevision > s.contentRevision, next.daily.normal.recent[0] === s.daily.normal.recent[0], counts]).toEqual([true, true, [0, 0]]);
  });

  it("P4-UQR3-T02 contractBoundary / AC07 (2): after the deadline takes one pair, the next receive measures only that pair and the new one", async () => {
    let s = emptyState();
    for (let index = 0; index < 40; index++)
      s = receive(s, decodeXml(quake({ id: String(20261214000000 + index), at: iso(ms(14, "00:01:00") + index * 60_000), origin: iso(ms(14, "00:00:00") + index * 60_000) }), "VXSE53"), clock(ms(14, "12:00:00"))).state;
    const due = ms(15, "00:00:00");
    // 期限の入力で外れるのは最も古い 1 行・1 組。その組の byte を引く 1 回だけ数える（行は外すだけ）。続く受信で変わるのは新しい行 1・組 1 で、残った 39 組は数え直さない。
    let expired = s;
    const deadline = await serialized(() => { expired = reduceSeismicUnit(s, { kind: "deadline", clock: clock(due) }).state; });
    const next = await serialized(() => receive(expired, decodeXml(quake({ id: "20261215000100", at: D(15, "00:02:00"), origin: D(15, "00:01:00") }), "VXSE53"), clock(due + 60_000)));
    expect([trio(expired), deadline, next]).toEqual([[39, 39, 0], [0, 1], [1, 1]]);
  });

  it("P4-UQR3-T02 contractBoundary / AC07 (2) AC09: the legacy path's cut 9 rows are not re-measured across a structuredClone", async () => {
    const { input } = await baseInput();
    const big = fullState({ normal: 256, training: 9, test: 9 }, 2047); // 組は上限の 1 つ手前（新しい地震が組に入る）
    const first = projectSnapshot({ ...input, earthquake: structuredClone(toSeismicView(big)) }, null);
    const step = receive(big, decodeXml(quake({ id: "20261214130000", at: D(14, "13:01:00"), origin: D(14, "13:00:00") }), "VXSE53"), clock(ms(14, "13:01:00")));
    const view = structuredClone(toSeismicView(step.state));
    // 変わった要素は新しい行 1（通常の 9 行の先頭に入る）と新しい組 1。ほかの 26 行・6,141 組は数え直さない。
    expect(await serialized(() => projectSnapshot({ ...input, earthquake: view, displayChanges: step.displayChanges }, first.state))).toEqual([1, 1]);
  });

  it("P4-UQR3-T02 contractBoundary / AC07 (2) AC09: when the rows grow from 9 to 10, the legacy path measures only the new row and pair", async () => {
    const { input } = await baseInput();
    const nine = fullState({ normal: 9, training: 0, test: 0 }, 9);
    const first = projectSnapshot({ ...input, earthquake: structuredClone(toSeismicView(nine)) }, null);
    const step = receive(nine, decodeXml(quake({ id: "20261214130000", at: D(14, "13:01:00"), origin: D(14, "13:00:00") }), "VXSE53"), clock(ms(14, "13:01:00")));
    const view = structuredClone(toSeismicView(step.state));
    // 変わった要素は 10 行目の新しい行 1（旧の経路の 9 行の先頭に入る）と新しい組 1。残る 8 行と 27 組（訓練・試験の 18 組を含む）は数え直さない。
    expect([step.state.daily.normal.recent.length, await serialized(() => projectSnapshot({ ...input, earthquake: view, displayChanges: step.displayChanges }, first.state))])
      .toEqual([10, [1, 1]]);
  });

  // 契約境界 P4-UQR3-AC05 (3): 12:00:00 に受け付けの上限 8 を埋め、切断・完了・12:00:02 の期限・owner の停止が重なっても、枠は 1 回ずつ戻って 0 に戻る。
  it("P4-UQR3-T02 contractBoundary / AC05 (3): the 8 detail slots come back once each through disconnect, completion, the deadline and an owner stop", async () => {
    const { h, wires, send, advance } = await bootRows();
    await send("20990101115000", iso(AT - 10 * 60_000));
    const shown = wires.at(-1)!;
    const rowsAt = () => h.root.requestDetail({ streamId: shown.streamId, detail: { unit: "U-Q", part: "rows", revision: shown.current.earthquake.contentRevision, page: 0 } });
    const tsunamiAt = () => h.root.requestDetail({ streamId: shown.streamId, detail: { unit: "U-T", part: "index", revision: shown.current.tsunami.contentRevision, page: 0 } });
    // 空いている枠の数: 9 件を頼み、busy でない数を数えて全部返す（8 を越えて受けたら数えが負に漏れている）。
    const free = async () => { const asked = Array.from({ length: 9 }, rowsAt), answers = await Promise.all(asked.map((item) => item.response));
      asked.forEach((item) => item.done()); return answers.filter((answer) => !(answer.kind === "error" && answer.reason === "busy")).length; };
    const unhold = h.holdRequests((_place, request) => request.kind === "detail");
    // 行 5 件（待たずに答える）、津波 2 件（urgent の owner）、気象の時系列 1 件（deferred の owner）。
    const filled = [rowsAt(), rowsAt(), rowsAt(), rowsAt(), rowsAt(), tsunamiAt(), tsunamiAt(),
      h.root.requestDetail({ streamId: shown.streamId, detail: { part: "index", revision: "0", page: 0 } })];
    await h.settle();
    const seen = [await free()];
    filled[0].done(); filled[0].done(); // 応答を読む前の切断（二重の done）
    seen.push(await free());
    await filled[1].response; filled[1].done(); // 完了
    seen.push(await free());
    h.root.ownerFailed("deferred", new Error("stopped")); // owner の停止
    const stopped = await filled[7].response; filled[7].done(); filled[7].done();
    seen.push(await free());
    advance(2_000); unhold(); h.releaseRequests("urgent"); await h.settle(); // 12:00:02 の期限の後に owner が答える
    const late = await Promise.all(filled.slice(5, 7).map((item) => item.response)); filled.slice(5, 7).forEach((item) => { item.done(); item.done(); });
    seen.push(await free());
    filled.slice(2, 5).forEach((item) => { item.done(); item.done(); });
    seen.push(await free());
    expect([seen, stopped, late.map((answer) => answer.kind === "error" ? answer.reason : answer.kind)])
      .toEqual([[0, 1, 2, 3, 5, 8], { kind: "error", reason: "unavailable", revision: null }, ["timeout", "timeout"]]);
  }, 60_000);
});

// corpus 履歴 P4-UQR3-AC01・AC02: O07 の列と fixtureIds の報を、発生の翌日の 0 時をまたぐ時計で流す。
describe("P4-UQ-QUAKE-ROWS-003 corpus", () => {
  it("P4-UQR3-T03 corpusHistory / AC01・AC02: rows and counts stay over midnight and leave 24 hours after the origin", () => {
    const midnightAfter = (at: number) => Math.floor((at + 9 * 3_600_000) / DAY) * DAY + DAY - 9 * 3_600_000 + 60_000;
    const lastKey = (state: SeismicUnitState) => Math.max(...state.daily.normal.recent.map(keyOf), ...state.daily.normal.counted.map(([, , at]) => at));
    const run = (state: SeismicUnitState, last: number, counted: number, cancelled: readonly string[] = []) => {
      expect([state.daily.normal.counted.length, state.daily.normal.recent.filter((row) => row.cancelled).map((row) => row.eventId)]).toEqual([counted, cancelled]);
      expect(state.daily.normal.recent.length).toBeGreaterThan(0);
      const night = tick(state, Math.max(midnightAfter(last), last + 60_000));
      expect(night.daily).toBe(state.daily); // 0 時の後も行と件数が残る
      const end = tick(night, lastKey(state) + DAY);
      expect([end.daily.normal.recent, end.daily.normal.counted, end.daily.normal.maxInt]).toEqual([[], [], null]);
    };
    const feed = (state: SeismicUnitState, file: string, at: number, transform?: (xml: string) => string) =>
      go(state, { kind: "receive", material: decodeFixture(file, transform), clock: clock(at) });
    const after = (file: string) => Date.parse(/<ReportDateTime>([^<]+)/.exec(fixtureXml(file))![1]) + 30_000;
    // O07 の 1〜5（U-Q の段）: 受信・保存・再起動・受信。
    const steps = corpus.sequences.find((item) => item.sequenceId === "O07")!.steps.filter((item) => item.position <= 5);
    let o07 = emptyState(), last = 0;
    for (const step of steps) {
      if (step.action === "save") { const back = roundTrip(o07); if (back.kind !== "restored") throw new Error(back.reason); o07 = back.state; }
      if (step.action === "receive" && step.fixtureId != null) { o07 = feed(o07, step.fixtureId.replace("test__fixtures__", "").replaceAll("__", "/"), step.evaluatedAt); last = step.evaluatedAt; }
    }
    run(o07, last, 1);
    // 同じ地震の VXSE53・VXSE62・VXSE61（phase7_5）、震度速報だけ、震源に関する情報だけ。
    const p75 = (name: string) => `telegram-foundation/phase7_5_${name}`;
    const files = [p75("VXSE53_20260728162718_99e82c812e72"), p75("VXSE62_20260728162718_f9786edc27df"), p75("VXSE61_20260728162718_d7e630bbb653")];
    const same = files.reduce((state, file) => feed(state, file, after(file)), emptyState());
    run(same, Math.max(...files.map(after)), 1);
    run(feed(emptyState(), "32-35_01_01_260824_VXSE51", after("32-35_01_01_260824_VXSE51")), after("32-35_01_01_260824_VXSE51"), 1);
    run(feed(emptyState(), "33_12_01_240613_VXSE52", after("33_12_01_240613_VXSE52")), after("33_12_01_240613_VXSE52"), 1);
    // 遠地の発表と、その全取消（取消の行は残り件数 0、24 時間後に外れる）。
    const far = feed(emptyState(), "32-35_01_03_100514_VXSE53", Date.parse("2009-11-09T20:15:30+09:00"));
    const withdrawn = feed(far, "32-39_05_12_100915_VXSE53", Date.parse("2009-11-09T21:00:30+09:00"),
      (xml) => replaceTag("ReportDateTime", "2009-11-09T21:00:00+09:00")(replaceTag("EventID", "20091109194822")(xml)));
    run(withdrawn, Date.parse("2009-11-09T21:00:30+09:00"), 0, ["20091109194822"]);
  });
});
