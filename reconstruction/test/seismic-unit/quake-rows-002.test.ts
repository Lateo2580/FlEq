import { describe, expect, it } from "vitest";

import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { EarthquakeEvent, SeismicRecentQuake, SeismicUnitState } from "../../contracts/p3-seismic-unit.types";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, serializedEnvelope } from "../../src/checkpoint/checkpoint";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { PENDING_MARK_BYTES } from "../../src/units/expiry";
import { knownStage } from "../../src/domains/seismic/seismic";
import { reduceSeismicUnit, seismicUnitCodec } from "../../src/units/seismic/seismic-unit";
import { projected, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, decodeXml, emptyState, fixtureXml, receive, replaceTag, vxse53 } from "./seismic-fixture";

// P4-UQ-QUAKE-ROWS-002 の試験（T01〜T03）。

const D26 = (hm: string) => `2026-11-26T${hm}:00+09:00`, D27 = (hm: string) => `2026-11-27T${hm}:00+09:00`;
const reportMs = (xml: string) => Date.parse(/<ReportDateTime>([^<]+)/.exec(xml)![1]);
type Origin = "replay" | "recovery";
const feed = (state: SeismicUnitState, xml: string, headType = "VXSE53", origin: Origin = "replay") =>
  receive(state, decodeXml(xml, headType, undefined, origin), clock(reportMs(xml))).state;
const day = (state: SeismicUnitState) => state.daily.normal;
// 取消は本文を Text だけにして InfoType を替える（family は問わない）。
const cancelOf = (xml: string) => replaceTag("InfoType", "取消")(xml).replace(/(<Body[^>]*>)[\s\S]*(<\/Body>)/, "$1<Text>先ほどの情報を取り消します。</Text>$2");
// 実の fixture の EventID・時刻を替えた字（followHead が送信の時刻も動かす）。
const from = (file: string, id: string, report: string, origin?: string, target = report) => decodeFixture(file, (xml) => {
  let out = replaceTag("TargetDateTime", target)(replaceTag("ReportDateTime", report)(replaceTag("EventID", id)(xml)));
  if (origin != null) out = replaceTag("OriginTime", origin)(out);
  return out;
});
const at = (state: SeismicUnitState, material: ReturnType<typeof from>, ms: number) => receive(state, material, clock(ms)).state;
const s52 = (id: string, report: string, origin: string) => from("33_12_01_240613_VXSE52", id, report, origin);
const s61 = (id: string, report: string, origin: string) => from("telegram-foundation/phase7_5_VXSE61_20260728162718_d7e630bbb653", id, report, origin);
const tick = (hm: string) => Date.parse(D27(hm));

// 守る条件 I2〜I5（表 §0.1）。exempt は E1・E2（組を持たない行）。
function holds(state: SeismicUnitState, exempt: ReadonlySet<string> = new Set()): void {
  const history = day(state), stages = new Map(history.counted.map(([id, stage]) => [id, stage]));
  expect(history.count).toBeGreaterThanOrEqual(history.counted.length); // I5
  expect(history.maxInt == null ? -1 : knownStage(history.maxInt) ?? -1).toBe(Math.max(-1, ...stages.values())); // I4
  for (const row of history.recent) {
    if (row.cancelled || exempt.has(row.eventId)) continue;
    expect(stages.has(row.eventId)).toBe(true); // I2
    expect(stages.get(row.eventId)!).toBeGreaterThanOrEqual(knownStage(row.maxInt) ?? -1); // I3
  }
}
const shape = (state: SeismicUnitState) => ({ count: day(state).count, max: day(state).maxInt == null ? null : knownStage(day(state).maxInt!), counted: day(state).counted,
  rows: day(state).recent.map((row) => [row.eventId, row.cancelled, row.overseas, knownStage(row.maxInt)]) });

describe("P4-UQ-QUAKE-ROWS-002", () => {
  // 受入条件 P4-UQR2-AC02・AC03・AC07・AC09: 件数は取消を除いた今日の地震の数、日は起きた日、組の段階は 1 本の規則。表 §3.3 の場面。
  it("P4-UQR2-T01 acceptance / AC02・AC03・AC09: counts follow the day of occurrence and the stage rule", () => {
    // 1: 23:58 発生・00:01 着は live も recovery も数えず行にも出ない（dayKey は null のまま）。
    const late = vxse53({ eventId: "20261126235800", at: D27("00:01"), origin: D26("23:58"), maxInt: "4" });
    for (const origin of ["replay", "recovery"] as const) {
      const state = feed(emptyState(), late, "VXSE53", origin);
      expect([day(state).dayKey, day(state).count, day(state).maxInt, day(state).counted, day(state).recent]).toEqual([null, 0, null, [], []]);
      holds(state);
    }
    // 3: 23:59 の震度速報（TargetDateTime 23:58）は前の日の 1 件。0 時の期限で空になり、00:01 の前の日発生の報は新しい日に数えない。
    const flash = at(emptyState(), from("32-35_01_01_260824_VXSE51", "20261126235800", D26("23:59"), undefined, D26("23:58")), Date.parse(D26("23:59")));
    expect(shape(flash)).toMatchObject({ count: 1, max: 3 });
    holds(flash);
    const next = reduceSeismicUnit(flash, { kind: "deadline", clock: clock(Date.parse(D27("00:00"))) }).state;
    const crossed = feed(next, vxse53({ eventId: "20261126235801", at: D27("00:01"), origin: D26("23:58") }));
    expect(shape(crossed)).toMatchObject({ count: 0, max: null, counted: [], rows: [] });
    holds(crossed);
    // 4: 前の日 23:30 に起きた遠地の報が 00:20 に着いても、今日の地震 1 件の件数 1・行 1 本のまま。
    const today = feed(emptyState(), vxse53({ eventId: "20261127000500", at: D27("00:10"), origin: D27("00:05"), maxInt: "3" }));
    const far = at(today, from("32-35_01_03_100514_VXSE53", "20261126233000", D27("00:20"), D26("23:30")), Date.parse(D27("00:20")));
    expect(shape(far)).toMatchObject({ count: 1, max: 3 });
    expect(day(far).recent).toHaveLength(1);
    holds(far);
    // 7: VXSE61 だけの今日の地震も 1 件（組 −1）。6: 同じ地震の VXSE52 だけ → 後の VXSE53（震度 4）で段階が上がる。
    const only61 = at(emptyState(), s61("20261127000000", D27("00:03"), D27("00:00")), tick("00:03"));
    expect(shape(only61)).toMatchObject({ count: 1, max: null, counted: [["20261127000000", -1]] });
    holds(only61);
    const six = feed(at(emptyState(), s52("20261127000100", D27("00:01"), D27("00:00")), tick("00:01")), vxse53({ eventId: "20261127000100", at: D27("00:02"), origin: D27("00:00"), maxInt: "4" }));
    expect(shape(six)).toMatchObject({ count: 1, max: 4, counted: [["20261127000100", 4]] });
    holds(six);
    // 11: 数えた地震（震度 3）の発生日が 01:10 の訂正で前の日になり、01:20 の取り直しの訂正で震度 5弱: 件数 1・組 5・最大 5弱、行は最初の中身のまま（D-MOVED=C）。
    const id11 = "20261127010000";
    let moved = feed(emptyState(), vxse53({ eventId: id11, at: D27("01:01"), origin: D27("01:00"), maxInt: "3" }));
    moved = feed(moved, vxse53({ eventId: id11, at: D27("01:10"), origin: D26("23:50"), maxInt: "3", serial: 2, infoType: "訂正" }));
    moved = feed(moved, vxse53({ eventId: id11, at: D27("01:20"), origin: D26("23:50"), maxInt: "5-", serial: 3, infoType: "訂正" }), "VXSE53", "recovery");
    expect(shape(moved)).toMatchObject({ count: 1, max: 5, counted: [[id11, 5]], rows: [[id11, false, false, 3]] });
    holds(moved);
    // 13・13': 発生時刻の無い震度速報（報の時刻が今日）は recovery では行だけ（E2）、live では 1 件。
    const noTarget = (origin: Origin) => decodeXml(replaceTag("ReportDateTime", "2026-11-27T00:00:30+09:00")(replaceTag("EventID", "20261127000030")(
      fixtureXml("32-35_01_01_260824_VXSE51").replace(/<TargetDateTime>[^<]*<\/TargetDateTime>/, ""))), "VXSE51", undefined, origin);
    const recovered = receive(emptyState(), noTarget("recovery"), clock(tick("00:01"))).state, liveOne = receive(emptyState(), noTarget("replay"), clock(tick("00:01"))).state;
    expect([shape(recovered).count, shape(recovered).counted, day(recovered).recent.length, knownStage(day(recovered).recent[0].maxInt)]).toEqual([0, [], 1, 3]);
    expect([shape(liveOne).count, shape(liveOne).counted]).toEqual([1, [["20261127000030", 3]]]);
    holds(recovered, new Set(["20261127000030"]));
    holds(liveOne);
    // 17: 2,048 組の日の 2,049 件目は件数だけ足し、その全取消で件数は引かず行は取消の印だけ（E1）。
    let full = emptyState();
    for (let index = 0; index < 2048; index++) full = feed(full, vxse53({ eventId: `2026112700${String(index).padStart(4, "0")}`, at: D27("12:01"), origin: D27("12:00"), maxInt: "1" }));
    const extra = "20261127120030", over = feed(full, vxse53({ eventId: extra, at: D27("12:31"), origin: D27("12:30"), maxInt: "1" }));
    expect([day(over).count, day(over).counted.length]).toEqual([2049, 2048]);
    const gone = feed(over, vxse53({ eventId: extra, at: D27("12:40"), origin: D27("12:30"), serial: 2, infoType: "取消" }));
    expect([day(gone).count, day(gone).counted.length, day(gone).recent.find((row) => row.eventId === extra)?.cancelled]).toEqual([2049, 2048, true]);
    holds(gone);
    // 19: 前日の VXSE53（recovery）→ 今日の VXSE52（段階は facts の 4）→ VXSE52 の取消（一部取消）→ VXSE53 の取消（全取消で組を外し行に印）→ 保存して復元。
    const id19 = "20261127000200";
    const recover = (state: SeismicUnitState, xml: string, ms: number) => receive(state, decodeXml(xml, "VXSE53", undefined, "recovery"), clock(ms)).state;
    let s = recover(emptyState(), vxse53({ eventId: id19, at: D26("23:57"), origin: D26("23:55"), maxInt: "4" }), tick("00:01"));
    expect(shape(s)).toMatchObject({ count: 0, counted: [], rows: [] });
    holds(s);
    s = at(s, s52(id19, D27("00:02"), D27("00:00")), tick("00:02"));
    expect(shape(s)).toMatchObject({ count: 1, max: 4, counted: [[id19, 4]] });
    holds(s);
    const withCancel = at(s, decodeFixture("33_12_01_240613_VXSE52", (xml) => cancelOf(replaceTag("ReportDateTime", D27("00:03"))(replaceTag("EventID", id19)(xml)))), tick("00:03"));
    expect(shape(withCancel)).toEqual(shape(s));
    const all = recover(withCancel, vxse53({ eventId: id19, at: D26("23:58"), origin: D26("23:55"), serial: 2, infoType: "取消" }), tick("00:04"));
    expect(shape(all)).toMatchObject({ count: 0, max: null, counted: [], rows: [[id19, true, false, 4]] });
    holds(all);
    const back = seismicUnitCodec.decode(JSON.parse(JSON.stringify(seismicUnitCodec.encode(all))) as JsonValue);
    if (back.kind !== "restored") throw new Error(back.reason);
    expect(back.state.daily).toEqual(all.daily);
    // 20: VXSE52（今日）→ 前日発生の VXSE53（震度 4、counted にあるので組と最大が上がる、行は変わらない）→ VXSE61（今日）で行の maxInt 4。
    const id20 = "20261127000300";
    let t20 = at(only61, s52(id20, D27("00:01"), D27("00:00")), tick("00:01"));
    t20 = feed(t20, vxse53({ eventId: id20, at: D27("00:02"), origin: D26("23:55"), maxInt: "4" }), "VXSE53", "recovery");
    expect(shape(t20)).toMatchObject({ count: 2, max: 4, counted: [["20261127000000", -1], [id20, 4]] });
    expect(day(t20).recent.find((row) => row.eventId === id20)?.maxInt).toEqual({ kind: "missing" });
    t20 = at(t20, s61(id20, D27("00:03"), D27("00:00")), tick("00:03"));
    expect(shape(t20)).toMatchObject({ count: 2, max: 4, counted: [["20261127000000", -1], [id20, 4]] });
    expect(knownStage(day(t20).recent.find((row) => row.eventId === id20)!.maxInt)).toBe(4);
    holds(t20);
    // 21: 32 字で切った後の値で段階を読む。(a) 空白 32 個＋「5-」は −1、(b)「4」＋空白 31 個＋「x」は 4。
    const wide = (id: string, maxInt: string) => feed(emptyState(), vxse53({ eventId: id, at: D27("12:01"), origin: D27("12:00"), maxInt }));
    const a = wide("20261127120100", `${" ".repeat(32)}5-`), b = wide("20261127120200", `4${" ".repeat(31)}x`);
    expect([shape(a).count, shape(a).max, shape(a).counted]).toEqual([1, null, [["20261127120100", -1]]]);
    expect([shape(b).count, shape(b).max, shape(b).counted]).toEqual([1, 4, [["20261127120200", 4]]]);
    holds(a);
    holds(b);
    // 22: 全取消の後に Control/DateTime が新しい取消を受けても、採用されて件数・最大・組・行は変わらない。
    const id22 = "20261127120300";
    const first = feed(emptyState(), vxse53({ eventId: id22, at: D27("12:03"), origin: D27("12:02"), maxInt: "4" }));
    const cancelled = feed(first, vxse53({ eventId: id22, at: D27("12:05"), origin: D27("12:02"), serial: 2, infoType: "取消" }));
    const againStep = receive(cancelled, decodeXml(vxse53({ eventId: id22, at: D27("12:06"), origin: D27("12:02"), serial: 3, infoType: "取消" }), "VXSE53"), clock(tick("12:06")));
    const again = againStep.state;
    expect(againStep.decisions.map((item) => item.decision)).toEqual(["changed"]); // 新しい取消は採用される
    expect(shape(cancelled)).toMatchObject({ count: 0, max: null, counted: [], rows: [[id22, true, false, 4]] });
    expect(shape(again)).toEqual(shape(cancelled));
    holds(again);
    // B8: 取消済みの行を作り直さないので、daily は同じ参照のまま（記録そのものの版は進んでよい）。
    expect(again.daily.normal).toBe(cancelled.daily.normal);
    // 15: 時計を確かめていない間（unverified）は前の日の履歴を使い続け、前の日の地震は数えず行にも入れない。
    const kept = feed(emptyState(), vxse53({ eventId: "20261126230000", at: D26("23:01"), origin: D26("22:55"), maxInt: "3" }));
    const unverified = reduceSeismicUnit(kept, { kind: "receive", clock: clock(tick("00:01")), basis: "unverified",
      material: decodeXml(vxse53({ eventId: "20261126235800", at: D27("00:01"), origin: D26("23:58"), maxInt: "4" }), "VXSE53") }).state;
    expect(shape(unverified)).toEqual(shape(kept));
    holds(unverified);
    // ヘルツの列: 今日 23:59:59 に、報時刻が昨日 23:59:58（24 時間保持を既に過ぎている）・発生が今日 00:00:00 の報を受ける → 同じ報時刻・ID の全取消 → その再送。
    // event は残らず（採用と同じ reduce で回収）、取消済みの行は再送で作り直されないので daily は同じ参照・保存の世代は進まない。
    const idH = "20261127000000", edge = Date.parse("2026-11-27T23:59:59+09:00");
    const sent = (state: SeismicUnitState, xml: string) => receive(state, decodeXml(xml, "VXSE53"), clock(edge));
    const h1 = sent(emptyState(), vxse53({ eventId: idH, at: "2026-11-26T23:59:58+09:00", origin: D27("00:00") })).state;
    expect(shape(h1)).toMatchObject({ count: 1, max: 4, rows: [[idH, false, false, 4]] });
    const cancelH = vxse53({ eventId: idH, at: "2026-11-26T23:59:58+09:00", origin: D27("00:00"), serial: 2, infoType: "取消" });
    const h2 = sent(h1, cancelH).state, h3 = sent(h2, cancelH);
    expect(h2.earthquakes).toEqual([]);
    expect(shape(h2)).toMatchObject({ count: 0, counted: [], rows: [[idH, true, false, 4]] });
    expect([h3.state.daily.normal === h2.daily.normal, h3.state.persistence.currentGeneration]).toEqual([true, h2.persistence.currentGeneration]);
    holds(h2);
  }, 120_000);

  // 契約境界 P4-UQR2-AC01・AC05: 保存の版 v11、行の overseas、組の段階 −1、件数は組の数以上。
  it("P4-UQR2-T02 contractBoundary / AC01・AC05: v11 round trip and refusals", () => {
    const row = (index: number): SeismicRecentQuake => ({ eventId: `2026112700000${index}`, originTimeRaw: D27(`0${index}:00`), reportDateTimeRaw: D27(`0${index}:01`),
      hypocenterName: "合成震央", magnitude: { kind: "missing" }, maxInt: { kind: "missing" }, cancelled: false, depth: { kind: "missing" }, magnitudeDescription: null,
      tsunamiComment: null, strongest: [], omittedStrongest: 0, tsunamiCodes: [], omittedTsunamiCodes: 0, overseas: index % 2 === 0 });
    const history = { dayKey: "2026-11-27", count: 12, maxInt: { kind: "text" as const, value: "7", raw: "7" }, counted: [["20261127000000", -1], ["20261127000001", 9]] as const,
      recent: [8, 7, 6, 5, 4, 3, 2, 1, 0].map(row) };
    const state: SeismicUnitState = { ...emptyState(), daily: { normal: history, training: history, test: history } };
    const payload = JSON.parse(JSON.stringify(seismicUnitCodec.encode(state))) as Record<string, JsonValue>;
    const decoded = seismicUnitCodec.decode(payload as JsonValue);
    if (decoded.kind !== "restored") throw new Error(decoded.reason);
    expect(decoded.state.daily).toEqual(state.daily);
    const edited = (patch: Partial<typeof history> | Record<string, unknown>) => seismicUnitCodec.decode(JSON.parse(JSON.stringify({ ...payload,
      daily: { ...state.daily, normal: { ...history, ...patch } } })) as JsonValue).kind;
    const withRow = (patch: Record<string, unknown>) => edited({ recent: [{ ...row(8), ...patch }] });
    expect([withRow({ overseas: undefined }), withRow({ overseas: "true" }), withRow({ overseas: null })]).toEqual(["invalid", "invalid", "invalid"]);
    expect([edited({ counted: [["20261127000000", -2]] }), edited({ counted: [["20261127000000", 10]] }), edited({ counted: [["20261127000000", 0.5]] })]).toEqual(["invalid", "invalid", "invalid"]);
    expect([edited({ count: 1 }), edited({ count: 2 })]).toEqual(["invalid", "restored"]);
    expect(seismicUnitCodec.decode({ ...payload, schemaVersion: "p3-seismic-unit-v10" } as JsonValue).kind).toBe("invalid");
  });

  // 契約境界 P4-UQR2-AC02 (3)・D-PAIR: 組の段階を −1 から上げた直後の state と、それを保存・復元した state とで、容量の境界の両側の採否が同じ。
  // 内部の byte の和が 1 byte ずれると、実の世代がちょうど器の上限のときの採否が復元した state と食い違う。
  it("P4-UQR2-T02 contractBoundary / AC02 (3): the counted byte sum after a stage raise matches the restored state at the capacity edge", () => {
    const limit = seismicUnitCodec.maxEnvelopeBytes!;
    const generation = (state: SeismicUnitState) => serializedEnvelope({ schemaVersion: "p3-seismic-unit-v11", unit: "U-Q", generation: 0, capturedAt: 0,
      payload: seismicUnitCodec.encode(state) as JsonValue, sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES
      + UNREADABLE_CARDS_MAX_BYTES + state.intents.filter((item) => item.disposition === "pending").reduce((sum, item) => sum + deliveryGrowth(item), 0)
      + state.earthquakes.filter((item) => item.expiryPending !== true && item.contributions.some((entry) => entry.effective === "active")).length * PENDING_MARK_BYTES;
    const ms = Date.parse(D27("13:00"));
    const pad = (length: number): EarthquakeEvent => ({ eventId: "PAD", operation: "normal", retainUntil: ms + 86_400_000, strongHold: null, guard: { from: ms, on: 1 },
      contributions: [{ family: "VXSE52", title: "pad", headline: "x".repeat(length), targetDateTimeRaw: null, effective: "active", hypocenter: null, intensity: null, tsunamiComment: null,
        source: { inputId: "pad", origin: "replay", operation: "normal", family: "VXSE52", subject: "normal/VXSE52/PAD", reportDateTimeRaw: D27("13:00"),
          controlDateTimeRaw: D27("13:00"), serialRaw: "1", infoTypeRaw: "発表" } }] });
    const target = decodeXml(vxse53({ eventId: "20261127130000", at: D27("13:00"), origin: D27("12:59"), maxInt: "3" }), "VXSE53");
    const outcome = (state: SeismicUnitState, deficit: number) => {
      // 退去できる記録を入力から外し（守りの立つ pad だけを置く）、容量の拒否が byte の和だけで決まるようにする。
      const bare = { ...state, earthquakes: [], intents: [] };
      const roomy = receive({ ...bare, earthquakes: [pad(0)] }, target, clock(ms)).state;
      const step = receive({ ...bare, earthquakes: [pad(limit + deficit - generation(roomy))] }, target, clock(ms));
      return [step.decisions[0]?.decision, step.diagnostics.map((item) => item.reason), step.state.earthquakes.map((item) => item.eventId)];
    };
    for (const ids of [["20261127120000"], ["20261127120000", "20261127120100"]]) {
      let raised = emptyState();
      for (const id of ids) raised = feed(raised, vxse53({ eventId: id, at: D27("12:01"), origin: D27("12:00"), maxInt: "不明" }));
      expect(day(raised).counted.map(([, stage]) => stage)).toEqual(ids.map(() => -1));
      raised = feed(raised, vxse53({ eventId: ids[0], at: D27("12:10"), origin: D27("12:00"), maxInt: "4", serial: 2, infoType: "訂正" }));
      expect(day(raised).counted[0][1]).toBe(4);
      const back = seismicUnitCodec.decode(JSON.parse(JSON.stringify(seismicUnitCodec.encode(raised))) as JsonValue);
      if (back.kind !== "restored") throw new Error(back.reason);
      const inside = [outcome(raised, 0), outcome(back.state, 0)], outside = [outcome(raised, 1), outcome(back.state, 1)];
      expect(inside[0]).toEqual(inside[1]);
      expect(outside[0]).toEqual(outside[1]);
      expect(inside[0]).toEqual(["changed", [], ["PAD", "20261127130000"]]); // 上限ちょうどは採用
      expect(outside[0]).toEqual(["capacityExceeded", ["capacityRejected"], ["PAD"]]); // 1 byte 超えは容量の拒否（退去できる記録は無い）
    }
  }, 60_000);

  // corpus 履歴 P4-UQR2-AC01・AC04・AC06: 受信から wire の行まで、電文の値で照らす。
  it("P4-UQR2-T03 corpusHistory / AC01・AC04: wire rows carry overseas and the long-period grade", async () => {
    const view = async (state: SeismicUnitState, changes: Parameters<typeof wire>[1]) => projected(await wire({ quake: state }, changes, null)).snapshot.current.earthquake.wire;
    const run = (state: SeismicUnitState, material: ReturnType<typeof from>, ms: number) => { const step = receive(state, material, clock(ms)); return { state: step.state, changes: step.displayChanges }; };
    // 遠地の発表: overseas・震度 null・階級 null・件数 1。続けて全取消: 行は取消のまま overseas を保ち、件数 0。
    const far = run(emptyState(), decodeFixture("32-35_01_03_100514_VXSE53"), Date.parse("2009-11-09T20:15:30+09:00"));
    const farWire = await view(far.state, far.changes);
    expect(farWire.rows[0]).toMatchObject({ overseas: true, maxInt: null, maxLg: null, cancelled: false });
    expect(farWire.daily.find((item) => item.operation === "normal")).toMatchObject({ count: 1, maxInt: null });
    const cancel = run(far.state, decodeFixture("32-39_05_12_100915_VXSE53", (xml) => replaceTag("ReportDateTime", "2009-11-09T21:00:00+09:00")(replaceTag("EventID", "20091109194822")(xml))), Date.parse("2009-11-09T21:00:30+09:00"));
    const cancelWire = await view(cancel.state, [...far.changes, ...cancel.changes]);
    expect([cancelWire.rows[0]?.cancelled, cancelWire.rows[0]?.overseas, cancelWire.daily.find((item) => item.operation === "normal")?.count]).toEqual([true, true, 0]);
    // 国内の VXSE53: overseas false・階級 null。同じ EventID の VXSE62 を受けると同じ行の階級 4。別の EventID の行と訓練の行は null。
    const f53 = "telegram-foundation/phase7_5_VXSE53_20260728162718_99e82c812e72", f62 = "telegram-foundation/phase7_5_VXSE62_20260728162718_f9786edc27df";
    const base = decodeFixture(f53), after = (file: string) => Date.parse(/<ReportDateTime>([^<]+)/.exec(fixtureXml(file))![1]) + 30_000;
    const domestic = run(emptyState(), base, after(f53));
    expect((await view(domestic.state, domestic.changes)).rows[0]).toMatchObject({ overseas: false, maxLg: null });
    const long = run(domestic.state, decodeFixture(f62), after(f62));
    const other = run(long.state, decodeXml(vxse53({ eventId: "20260728165000", at: "2026-07-28T17:00:00+09:00", origin: "2026-07-28T16:50:00+09:00" }), "VXSE53"), Date.parse("2026-07-28T17:00:30+09:00"));
    const training = run(other.state, decodeFixture(f53, (xml) => xml.replace("<Status>通常</Status>", "<Status>訓練</Status>")), after(f53) + 60_000);
    const changes = [...domestic.changes, ...long.changes, ...other.changes, ...training.changes];
    const rows = (await view(training.state, changes)).rows;
    const lg = (operation: string, id: string) => rows.find((item) => item.operation === operation && item.eventId === id)?.maxLg;
    expect([lg("normal", "20260728162718"), lg("normal", "20260728165000"), lg("training", "20260728162718")]).toEqual([4, null, null]);
    // VXSE62 の取消で階級は null に戻る。VXSE62 を先に受けてから VXSE53 を受けても階級 4。
    const withdrawn = run(training.state, decodeFixture(f62, (xml) => cancelOf(replaceTag("ReportDateTime", "2026-07-28T17:30:00+09:00")(xml))), Date.parse("2026-07-28T17:30:30+09:00"));
    expect((await view(withdrawn.state, [...changes, ...withdrawn.changes])).rows.find((item) => item.operation === "normal" && item.eventId === "20260728162718")?.maxLg).toBeNull();
    const first62 = run(emptyState(), decodeFixture(f62), after(f62)), then53 = run(first62.state, base, after(f53));
    expect((await view(then53.state, [...first62.changes, ...then53.changes])).rows[0]).toMatchObject({ maxLg: 4, overseas: false });
  });
});
