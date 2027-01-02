import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import type { EewCurrent } from "../../contracts/p2-eew-unit.types";
import type { DiagnosticReason, JsonValue, PersistenceStatus, ReportRef, RuntimeDisplayChange, RuntimeRestoration, UnitId } from "../../contracts/p2-shared-runtime.types";
import type { DisplayAreaSystem, DisplayConnectionView, DisplayRecoveryView, DisplaySummaryItem, DisplayWorkerView } from "../../contracts/p2-snapshot-sse.types";
import { CARD_TEXT } from "../../src/checkpoint/checkpoint";
import type { EarthquakeEventView, SeismicRecentQuake } from "../../contracts/p3-seismic-unit.types";
import type { TsunamiObservationSubject } from "../../contracts/p3-tsunami-unit.types";
import type { RecoveryProgressUnit } from "../../contracts/p3-recovery.types";
import type { KnownCodeTable } from "../../contracts/p4-gis-assets.types";
import type {
  DisplayCutText, DisplayDetailRef, DisplayHostView, DisplayLossRow, DisplayPaint, DisplayRemovalItem, DisplayStateMark, DisplayValueText, DisplayWireCard, DisplayWireSnapshot, EarthquakeRowWire, EarthquakeWire, EewAreaRow, EewCardHeader,
  EewMini, EewWire, LongPeriodWire, TsunamiClosedWire, TsunamiEstimationRow, TsunamiForecastRow, TsunamiForecastWire, TsunamiObservationWire, TsunamiWire,
} from "../../contracts/p4-display-wire.types";
import known from "../../assets/gis/known-codes.v1.json";
import { currentSubject, reduceEewUnit, toEewView } from "../../src/units/eew/eew-unit";
import { reduceSeismicUnit, seismicUnitCodec, toSeismicView } from "../../src/units/seismic/seismic-unit";
import { reduceTsunamiUnit, toTsunamiView, tsunamiUnitCodec } from "../../src/units/tsunami/tsunami-unit";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root"; import { confirmOutput, initialConfirmation } from "../../src/runtime/shared-runtime";
import { deadlineOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { NEW_PATH_FIXED_BOUND, projectDisplayWire, WIRE_COUNTS, WIRE_LIMITS } from "../../src/view-projector/display-wire"; import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { decodeFixture, receive as receiveQuake, vxse53 } from "../seismic-unit/seismic-fixture";
import { clock, decodeFixture as decodeTsunami, decodeXml, observation, receive as receiveTsunami, vtse41 } from "../tsunami-unit/tsunami-fixture";
import { baseInput, eewStep, eewXml, emptyEew, emptyQuake, emptyTsunami, fixture, projected, quietLosses, wire } from "./display-wire-fixture";

const table: KnownCodeTable = known;
const AT = "2099-01-01T09:00:00+09:00";
const at = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString().replace("Z", "+00:00");
const eewId = (index: number) => `2099010100${String(index).padStart(4, "0")}`;
function eewChange(before: EewCurrent | null, after: EewCurrent | null): RuntimeDisplayChange {
  const one = (item: EewCurrent) => ({ unit: "U-E" as const, operation: item.operation, subject: item.subject, office: null, current: item, subjects: [currentSubject(item)] });
  const value = (after ?? before)!;
  return { unit: "U-E", operation: value.operation, subject: value.subject, before: before == null ? null : one(before), ...(after == null ? { after: null, removal: "unknown" as const } : { after: one(after) }) };
}

// 契約の境界 P4-DW-AC04・AC03・P4-TSW-AC02（型の最大値）: display-wire.ts の型と上限の表で最大の形を組み、script の組 A短 と共通部の数と照らす。
describe("P4-DW-T01 contractBoundary: the protected three, the notices and the common part fit NEW_PATH_FIXED_BOUND", () => {
  it("builds the widest wire from the types and limits and matches the script's group A短 and common part", () => {
    const MS = Number.MAX_SAFE_INTEGER;
    const x = (n: number) => "x".repeat(n);
    // 同じ欄に入りうる値のうち直列化が最も長いもの（null・false・負の番号を含む）。
    const cut = (n: number): DisplayCutText => ({ text: x(n), cut: false });
    const value = (): DisplayValueText => ({ v: x(WIRE_LIMITS.valueRaw), desc: x(WIRE_LIMITS.description), cut: false });
    const marks: readonly DisplayStateMark[] = ["unconfirmed", "restored", "expiryPending", "capacityExceeded"];
    const ref: DisplayDetailRef = { id: x(64), rev: x(64) };
    const fromTo = { f: null, t: null };
    const subareas = table.forecastLocalE.length, cities = table.city.length, tsunamiAreas = table.tsunamiArea.length;
    const paint = (code: string, n: number): readonly DisplayPaint[] => Array.from({ length: n }, () => [code, -1] as const);
    const header: Omit<EewCardHeader, "letter"> = { eventId: x(WIRE_LIMITS.eventId), operation: "training", warning: false, serial: MS, final: false,
      reportTime: x(WIRE_LIMITS.time), max: fromTo, hypo: cut(WIRE_LIMITS.hypocenter), mag: value(), depth: value(), epi: cut(WIRE_LIMITS.coordinate),
      assumed: false, detectOnly: false, place: cut(WIRE_LIMITS.place), lg: fromTo, unread: false, marks, unknownAreas: MS, dupAreas: MS, ref , cancel: { at: x(WIRE_LIMITS.time), text: cut(WIRE_LIMITS.cancelText), form: "small" }, slot: { column: "right", row: 0 } }; // P4-EEW-T06
    const row: EewAreaRow = { c: "622", f: null, t: null, cd: cut(WIRE_LIMITS.condition), ks: null, at: x(WIRE_LIMITS.time), lg: fromTo };
    const mini: readonly EewMini[] = Array.from({ length: subareas }, () => ["622", null] as const);
    const eewBytes = Math.max(...[1, 2, WIRE_COUNTS.eewCards].map((count): number => {
      const cards = Array.from({ length: count }, () => count === 1 ? { ...header, letter: "A" as const, rows: Array.from({ length: subareas }, () => row) }
        : count === 2 ? { ...header, letter: "A" as const, mini, home: row, top: Array.from({ length: WIRE_COUNTS.topRows }, () => row) } : { ...header, letter: "A" as const, mini, home: row });
      const eew: EewWire = { cards, composites: [paint("622", subareas)], omitted: MS };
      return Buffer.byteLength(JSON.stringify(eew));
    }));
    const forecastRow: TsunamiForecastRow = { c: "100", k: "majorWarning", first: { raw: x(WIRE_LIMITS.time), cond: cut(WIRE_LIMITS.firstWave) }, h: value() };
    const forecast: TsunamiForecastWire = { eventId: x(WIRE_LIMITS.eventId), operation: "training", serial: MS, reportTime: x(WIRE_LIMITS.time),
      comment: cut(WIRE_LIMITS.comment), unread: false, marks, omittedUnkeyed: MS, unknownAreas: MS, dupAreas: MS, ref,
      rows: Array.from({ length: tsunamiAreas }, () => forecastRow), unkeyed: Array.from({ length: WIRE_COUNTS.unkeyed }, () => ({ name: cut(WIRE_LIMITS.unkeyedName), k: "majorWarning" as const })) };
    // P4-TSO-AC05 (4): 推定の行は沖合の報だけが持つ。
    const estimation: TsunamiEstimationRow = { c: "100", first: forecastRow.first, h: value(), hCond: cut(WIRE_LIMITS.firstWave), cond: cut(WIRE_LIMITS.firstWave) };
    const observed: TsunamiObservationWire = { eventId: x(WIRE_LIMITS.eventId), operation: "training", family: "VTSE51", reportTime: x(WIRE_LIMITS.time), stations: MS,
      top: { name: cut(WIRE_LIMITS.unkeyedName), h: value(), hCond: cut(WIRE_LIMITS.firstWave), cond: cut(WIRE_LIMITS.firstWave), at: x(WIRE_LIMITS.time) },
      unread: false, marks, unknownAreas: MS, ref, estimations: [] };
    const offshore: TsunamiObservationWire = { ...observed, family: "VTSE52", estimations: Array.from({ length: tsunamiAreas }, () => estimation) };
    const closed: TsunamiClosedWire = { eventId: x(WIRE_LIMITS.eventId), family: "VTSE51", closedAt: MS };
    const tsunami: TsunamiWire = { forecasts: Array.from({ length: WIRE_COUNTS.tsunamiEvents }, () => forecast), omittedEvents: MS,
      observations: [observed, offshore].flatMap((item) => Array.from({ length: WIRE_COUNTS.tsunamiObservations }, () => item)), omittedObservations: MS,
      composites: [{ forecast: Array.from({ length: tsunamiAreas }, () => ["100", "majorWarning"] as const), observed: Array.from({ length: tsunamiAreas }, () => ["100", value()] as const) }],
      closed: Array.from({ length: 3 }, () => ({ items: Array.from({ length: WIRE_COUNTS.closed }, () => closed), omitted: MS })) };
    const quakeRow: EarthquakeRowWire = { eventId: x(WIRE_LIMITS.eventId), operation: "training", origin: x(WIRE_LIMITS.time), reportTime: x(WIRE_LIMITS.time),
      hypo: cut(WIRE_LIMITS.hypocenter), mag: value(), depth: value(), depthBound: "upper", maxInt: null, cancelled: false, overseas: false, maxLg: null, tsunami: cut(WIRE_LIMITS.tsunamiEval),
      strongest: Array.from({ length: 8 }, () => "99999999"), omittedStrongest: MS, tsunamiCodes: Array.from({ length: 4 }, () => "9999"), omittedTsunamiCodes: MS, marks, unknownAreas: MS, ref: { id: x(64), rev: x(64) } };
    const longPeriod: LongPeriodWire = { eventId: x(WIRE_LIMITS.eventId), operation: "training", reportTime: x(WIRE_LIMITS.time), maxLg: null, marks, unknownAreas: MS, ref };
    // 地震 24時間の行は 3 区分を混ぜた表示の順の先頭 55 行（P4-UQR3-D-WIRE-ROWS=A）。heldRows・droppedOld も型の最大で数える。
    const quake: EarthquakeWire = { rows: Array.from({ length: WIRE_COUNTS.quakeRows }, () => quakeRow), heldRows: MS, daily: Array.from({ length: 3 }, () => ({ operation: "training" as const, count: MS, droppedOld: MS })),
      composites: [{ areas: paint("2230600", cities), unknownAreas: MS }], longPeriods: [longPeriod, longPeriod], omittedLongPeriods: MS,
      longPeriodComposites: [{ areas: paint("622", subareas), unknownAreas: MS }] };
    // 分野の包み（unit・contentRevision・items 3 つ）と読めない報のカード 8 枚も型の最大の形で組む。
    const counts = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, MS]));
    const item = (informationType: DisplaySummaryItem["informationType"], systems: readonly DisplayAreaSystem[]): DisplaySummaryItem => ({ operation: "training", informationType,
      activeCount: MS, highestSeverity: "specialWarning", areaCounts: counts(systems), updatedAt: MS,
      unavailable: counts(["capacityExceeded", "historyUnavailable", "coverageIncomplete"]),
      unconfirmed: counts(["startup", "disconnected", "scopeCapacity", "scopeRetired", "capacityExceeded", "freshnessSuspect", "unreadableReport"]),
      unknownCode: counts(["unknown", "missing", "empty"]),
      freshness: counts(["headMissing", "reportDateTimeMissing", "reportDateTimeInvalid", "identityMissing", "identityInvalid", "requiredStructureMissing", "requiredStructureInvalid", "stale"]),
      confirmation: { state: "unconfirmed", confirmedAt: MS } });
    // 保護 3 分野のカードは区域の一覧（U-Y だけが持つ）を持たない。理由の語は DiagnosticReason の最長の語。
    const card: DisplayWireCard = { kind: "unidentified", inputId: x(64), headType: x(CARD_TEXT.headType), operation: "training", receivedAt: MS,
      reason: "notificationExpiredClockUnverified" satisfies DiagnosticReason, title: cut(WIRE_LIMITS.cardTitle), headline: cut(WIRE_LIMITS.cardHeadline),
      reportDateTimeRaw: x(CARD_TEXT.reportDateTimeRaw), rawCut: false, rawDropped: true, count: MS, hasRaw: false };
    const domain = <W>(unit: "U-E" | "U-T" | "U-Q", wire: W, informationType: DisplaySummaryItem["informationType"], systems: readonly DisplayAreaSystem[]) =>
      Buffer.byteLength(JSON.stringify({ unit, contentRevision: String(MS), items: [item(informationType, systems), item(informationType, systems), item(informationType, systems)],
        wire, cards: Array.from({ length: 8 }, () => card) })) - Buffer.byteLength(JSON.stringify(wire));
    const wrappers = domain("U-E", 0, "eew", ["eewArea"]) + domain("U-T", 0, "tsunami", ["tsunamiForecastArea", "tsunamiStation"])
      + domain("U-Q", 0, "earthquake", ["prefecture", "seismicArea", "municipality"]);
    const parts = [eewBytes, Buffer.byteLength(JSON.stringify(tsunami)), Buffer.byteLength(JSON.stringify(quake))];
    const total = parts.reduce((sum, value) => sum + value, 0) + wrappers;
    const script: unknown = JSON.parse(execFileSync(process.execPath, ["reconstruction/contracts/p4-display-wire-max.mjs"], { encoding: "utf8" }));
    const groups = typeof script === "object" && script != null && "groups" in script && Array.isArray(script.groups) ? script.groups : [];
    const ruled = groups.find((group: { name?: unknown }) => group.name === "A短");
    // 保護 3 分野の wire は script の組 A短 と同じ数。包みとカードは型から組んだ数で、script の 3 × 3,882 と 459 byte の置き値とは違う（成果物に書く）。
    expect(parts).toEqual([ruled?.eew, ruled?.tsunami, ruled?.earthquake]);
    // 共通部（P4-TSW-AC02 (2)）: 分野の中身とお知らせの中身を除いた snapshot を型のとおりに組む。Required は省ける欄の数え忘れも型検査で見つけるため。
    // 取り直しのまとめだけは、作るときに収める上限 16,384 byte で数える（P3-REC-RES-06）。
    const perUnit = <T>(value: T): Readonly<Record<UnitId, T>> => ({ "U-E": value, "U-W": value, "U-F": value, "U-T": value, "U-Q": value, "U-N": value, "U-V": value,
      "U-L": value, "U-R": value, "U-B": value, "U-M": value, "U-Y": value });
    const monotonic = 1.2345678901234567e-300;
    const connection: Required<DisplayConnectionView> = { state: "reconnecting", disconnectedAt: MS, lastInputAt: MS };
    const worker: Required<DisplayWorkerView> = { state: "unresponsive", lastProgressAtMonotonicMs: monotonic, lastResponseAtMonotonicMs: monotonic };
    const failed: Required<PersistenceStatus> = { currentGeneration: MS, savedGeneration: MS, savedCapturedAt: MS, savedAckAt: MS, dirtySince: monotonic, kind: "failed",
      stage: "directorySync", reason: "\u0001".repeat(256) };
    const unrestored: Required<RuntimeRestoration["U-E"]> = { kind: "unavailable", reason: "conflictingGeneration" };
    const progress: Required<RecoveryProgressUnit> = { unit: "U-E", state: "unsatisfied", reason: "clockEvidenceMissing" };
    const recovery: Required<DisplayRecoveryView> = { restoration: perUnit(unrestored), digest: null, eewUnverified: { fromWallMs: MS, toWallMs: MS }, progress: Object.keys(perUnit(0)).map(() => progress) };
    // 消えた物の名前は、分野ごとに起こりうる一番長い形で組む（P4-RN-RES-01）。火山は区分のある形、府県の番号は 2 桁。
    const removal: Omit<Required<DisplayRemovalItem>, "name"> = { unit: "U-E", operation: "training", at: MS, ref: { id: x(64) }, reason: "retentionEnded", updatedAt: MS }, part = cut(WIRE_LIMITS.removalPart);
    const removalNames: Readonly<Record<UnitId, DisplayRemovalItem["name"]>> = { ...perUnit({ k: "title", text: cut(WIRE_LIMITS.removalTitle) }), "U-E": null, "U-F": null, "U-Q": null, "U-W": { k: "prefecture", code: "18" }, "U-T": { k: "tsunami", cls: "majorWarning" }, "U-V": { k: "volcano", volcano: part, text: part, family: null }, "U-Y": { k: "typhoon", number: x(WIRE_LIMITS.rawText), name: part, kana: part, text: part } };
    const loss: Omit<Required<DisplayLossRow>, "eewWindow"> = { dropped: MS, evicted: MS, missed: MS, outcomeUnknown: MS, unreadable: MS, hole: false, rev: x(64) };
    const domains: Readonly<Record<keyof DisplayWireSnapshot["current"], 0>> = { eew: 0, tsunami: 0, earthquake: 0, weatherCurrent: 0, weatherTimeseries: 0, nankai: 0, volcano: 0,
      landslide: 0, flood: 0, briefing: 0, localBulletins: 0, typhoon: 0 };
    const shell: Required<Omit<DisplayWireSnapshot, "current">> = { schemaVersion: "p4-display-wire-v3", streamId: x(256), sequence: MS, generatedAt: x(27),
      semanticRevision: JSON.stringify(Object.keys(domains).map(() => String(MS))), connection, worker, persistence: perUnit(failed), recovery,
      channels: { desktop: "unavailable", sound: "unavailable" }, notices: [], removals: Object.fromEntries(Object.entries(removalNames).map(([unit, name]) => [unit, { items: Array.from({ length: 4 }, () => ({ ...removal, name })), omitted: MS }])),
      losses: { ...perUnit(loss), "U-E": { ...loss, eewWindow: { count: MS, from: MS, to: MS } } }, host: { failure: "startUncertain", lostFrameAt: MS, faults: Array.from({ length: 4 }, () => ({ place: "weatherCurrent" as const, kind: "unresponsive" as const })), home: { pref: "09", city: "0920600", weather: "0920601", eew: "310", tsunami: ["102", "111"] }, tsunamiBlink: false, scale: 100, clock: "unverified" } };
    const commonOf = (value: object) => Buffer.byteLength(JSON.stringify({ ...value, current: domains })) - Object.keys(domains).length + 16_384 - "null".length;
    const { removals: _removals, losses: _losses, host: _host, ...rest } = shell;
    const common = { legacy: commonOf({ ...rest, schemaVersion: 1 }), sum: commonOf(shell) };
    expect(typeof script === "object" && script != null && "common" in script ? script.common : null).toEqual(common);
    expect(total + 131_072 + common.sum).toBeLessThanOrEqual(NEW_PATH_FIXED_BOUND);
    // 古い経路は共通部が 65,536 byte を越えると snapshot の全体を断る（P2-A8-RES-04。T0 で古い経路が消えるまで、P4-TSW-AC02 (6)）。
    expect(common.legacy).toBeLessThanOrEqual(65_536);
  });
});

// 受入条件 P4-DW-AC02（区域の規則）。
describe("P4-DW-T03 acceptance: the area rule", () => {
  // P4-EEWC-T03 実不具合の再発防止（P4-EEWC-AC07 (3)）
  it("keeps the readable arrival time when a repeated area has an unreadable one, in either order", async () => {
    const GOOD = "2099-01-01T09:00:20+09:00", LATER = "2099-01-01T09:00:30+09:00";
    const kept = async (...times: readonly string[]) => {
      const rest = [...times], body = (xml: string) => xml.replaceAll("</ForecastInt></Area>", () => `</ForecastInt><ArrivalTime>${rest.shift()}</ArrivalTime></Area>`);
      const eew = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: times.map(() => ["622", "4", "4"]), body }));
      const card = projected(await wire({ eew: eew.state }, eew.displayChanges, null)).snapshot.current.eew.wire.cards[0];
      return "rows" in card ? card.rows.map((row) => row.at) : null;
    };
    for (const bad of ["2099-13-31T09:00:10+09:00", "2099-02-30T09:00:10+09:00", "不明"])
      expect([bad, await kept(bad, GOOD), await kept(GOOD, bad)]).toEqual([bad, [GOOD], [GOOD]]);
    expect([await kept(LATER, GOOD), await kept(GOOD, LATER)]).toEqual([[GOOD], [GOOD]]);
  });

  it("paints known codes once at the heaviest level, counts duplicates and unknown codes, for EEW, tsunami and earthquake", async () => {
    const eew = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "5-", "5-", "11"], ["632", "4", "4"], ["622", "6-", "6-"], ["998", "7", "7"]] }));
    // U-T の parser は同じコードの重なりを断るので、津波の dupAreas は受理の経路では 0。
    const tsunami = receiveTsunami(emptyTsunami(), decodeXml(vtse41({ at: AT, areas: [{ code: "100", name: "北海道太平洋沿岸東部", kind: "51" },
      { code: "999", name: "不明の区", kind: "51" }, { name: "コードなし", kind: "71" }] }), "VTSE41"), clock(Date.parse(AT) + 1000));
    const city = (code: string, value: string) => `<City><Name>市${code}</Name><Code>${code}</Code><MaxInt>${value}</MaxInt></City>`;
    const quake = receiveQuake(emptyQuake(), decodeXml(vxse53({ at: AT, maxInt: "5-", city: city("0110100", "5-") + city("9999999", "4") }), "VXSE53"), clock(Date.parse(AT) + 1000));
    const result = projected(await wire({ eew: eew.state, tsunami: tsunami.state, quake: quake.state }, [...eew.displayChanges, ...tsunami.displayChanges, ...quake.displayChanges], null));
    const card = result.snapshot.current.eew.wire.cards[0];
    expect(card).toMatchObject({ unknownAreas: 1, dupAreas: 1, letter: "A" });
    expect("rows" in card ? card.rows.map((row) => [row.c, row.t, row.ks]) : null).toEqual([["622", 7, 0], ["632", 4, 0]]);
    expect(result.snapshot.current.eew.wire.composites).toEqual([[["622", 7], ["632", 4]]]);
    const forecast = result.snapshot.current.tsunami.wire.forecasts[0];
    expect(forecast).toMatchObject({ unknownAreas: 1, dupAreas: 0, omittedUnkeyed: 0 });
    expect(forecast.rows.map((row) => [row.c, row.k])).toEqual([["100", "warning"]]);
    expect(forecast.unkeyed.map((row) => row.name.text)).toEqual(["コードなし"]);
    expect(result.snapshot.current.tsunami.wire.composites[0].forecast).toEqual([["100", "warning"]]);
    const composite = result.snapshot.current.earthquake.wire.composites[0];
    expect(composite).toEqual({ areas: [["0110100", 5]], unknownAreas: 1 });
    // P4-TSW-AC05 (6): 「6弱以上」（To が over）の区域は、下の値の段 7 で塗る（震度 7 の区域は P4-EEW2-T01 の並びが見る）。
    const openEnded = eewStep(emptyEew(), eewXml({ eventId: eewId(2), at: AT, areas: [["632", "6-", "over"]] }));
    expect(projected(await wire({ eew: openEnded.state }, openEnded.displayChanges, null)).snapshot.current.eew.wire.composites).toEqual([[["632", 7]]]);
    // 復元の後の view からも同じ結果（保存の中身から作り直した state を、起動の追加として渡す）。
    const restored = (payload: JsonValue) => { const value = tsunamiUnitCodec.decode(payload); if (value.kind !== "restored") throw new Error("restore"); return value.state; };
    const tsunamiBack = reduceTsunamiUnit(emptyTsunami(), { kind: "restore", persisted: (() => { const r = restored(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(tsunami.state)))); return tsunamiUnitCodec.encode(r); })(), clock: clock(Date.parse(AT) + 2000) });
    const quakeDecoded = seismicUnitCodec.decode(JSON.parse(JSON.stringify(seismicUnitCodec.encode(quake.state))));
    if (quakeDecoded.kind !== "restored") throw new Error("restore");
    const quakeBack = reduceSeismicUnit(emptyQuake(), { kind: "restore", persisted: seismicUnitCodec.encode(quakeDecoded.state), clock: clock(Date.parse(AT) + 2000) });
    const again = projected(await wire({ tsunami: tsunamiBack.state, quake: quakeBack.state }, [...tsunamiBack.displayChanges, ...quakeBack.displayChanges], null));
    expect(again.snapshot.current.tsunami.wire.forecasts[0].rows).toEqual(forecast.rows);
    expect(again.snapshot.current.tsunami.wire.composites).toEqual(result.snapshot.current.tsunami.wire.composites);
    expect(again.snapshot.current.earthquake.wire.composites).toEqual(result.snapshot.current.earthquake.wire.composites);
  });
});

// 受入条件 P4-TSW-AC03（津波の高さは電文の字のまま）。
describe("P4-TSW-T03 acceptance: the tsunami heights keep the wording of the telegram", () => {
  const no = { cut: false };
  it("sends 巨大・高い・１０ｍ超・１０ｍ, tells an unknown height from a missing one, and prefers 以上 among equal observed heights", async () => {
    const heights = async (file: string, time: string) => {
      const step = receiveTsunami(emptyTsunami(), decodeTsunami(file, "VTSE41"), clock(Date.parse(time)));
      const { snapshot } = projected(await wire({ tsunami: step.state }, step.displayChanges, null));
      const rows = new Map(snapshot.current.tsunami.wire.forecasts[0].rows.map((row) => [row.c, row.h]));
      return (codes: readonly string[]) => codes.map((code) => rows.get(code));
    };
    const first = await heights("32-39_11_02_250206_VTSE41", "2011-03-11T14:49:01+09:00");
    expect(first(["210", "220", "250", "201", "100"])).toEqual([{ v: "NaN", desc: "巨大", ...no }, { v: "NaN", desc: "巨大", ...no }, { v: "NaN", desc: "巨大", ...no },
      { v: "NaN", desc: "高い", ...no }, { v: "NaN", desc: null, ...no }]);
    const later = await heights("32-39_11_11_250206_VTSE41", "2011-03-11T15:12:01+09:00");
    expect(later(["210", "220", "250"])).toEqual([{ v: "10", desc: "１０ｍ超", ...no }, { v: "10", desc: "１０ｍ超", ...no }, { v: "10", desc: "１０ｍ", ...no }]);
    // 高さの値の無い予報区は null（vtse41 の合成は MaxHeight を持たない）。
    const bare = receiveTsunami(emptyTsunami(), decodeXml(vtse41({ at: AT, areas: [{ code: "100", name: "区", kind: "62" }] }), "VTSE41"), clock(Date.parse(AT) + 1000));
    expect(projected(await wire({ tsunami: bare.state }, bare.displayChanges, null)).snapshot.current.tsunami.wire.forecasts[0].rows[0].h).toBeNull();

    const seen = receiveTsunami(emptyTsunami(), decodeTsunami("32-39_11_10_250206_VTSE51", "VTSE51"), clock(Date.parse("2011-03-11T15:01:01+09:00")));
    const observed = async (step: typeof seen, state: Parameters<typeof wire>[2]) => {
      const result = projected(await wire({ tsunami: step.state }, step.displayChanges, state));
      return { state: result.state, iwate: new Map(result.snapshot.current.tsunami.wire.composites[0].observed).get("210") };
    };
    expect((await observed(seen, null)).iwate).toEqual({ v: "3.2", desc: "３．２ｍ", ...no });
    // 同じ数の 2 点（手製、「１．２ｍ以上」の字は 2024-01-01 の実配信）。続報で「以上」の付く点が入れ替わり、最後に両方から外れる。
    const pair = (serial: number, words: readonly [string, string]) => {
      const stations = ["21001", "21003"].map((code) => ({ code, height: "1.2" }));
      let index = 0;
      return decodeXml(observation({ at: at(serial), serial, stations }).replace(/unit="m">/g, () => `unit="m" description="${words[index++]}">`), "VTSE51");
    };
    const words: string[] = [];
    let unit = emptyTsunami(), state: Parameters<typeof wire>[2] = null;
    for (const [index, item] of ([["１．２ｍ", "１．２ｍ以上"], ["１．２ｍ以上", "１．２ｍ"], ["１．２ｍ", "１．２ｍ"]] as const).entries()) {
      const step = receiveTsunami(unit, pair(index + 1, item), clock(Date.parse(at(index + 1)) + 1000));
      const next = await observed(step, state);
      unit = step.state;
      state = next.state;
      words.push(`${next.iwate?.v} ${next.iwate?.desc}`);
    }
    expect(words).toEqual(["1.2 １．２ｍ以上", "1.2 １．２ｍ以上", "1.2 １．２ｍ"]);
    // 送る字が上限で切れても、選び方は電文の字のまま（合成）: 切った後の字が同じ 3 と 1 は別の高さで、96 byte より後の「以上」も見る。
    const iwateOf = async (heights: readonly (readonly [height: string, word: string])[]) => {
      let index = 0;
      const xml = observation({ at: AT, serial: 1, stations: heights.map(([height], station) => ({ code: `2100${station + 1}`, height })) })
        .replace(/unit="m">/g, () => `unit="m" description="${heights[index++][1]}">`);
      return (await observed(receiveTsunami(emptyTsunami(), decodeXml(xml, "VTSE51"), clock(Date.parse(AT) + 1000)), null)).iwate;
    };
    const zeros = "0".repeat(WIRE_LIMITS.valueRaw), long = "約".repeat(WIRE_LIMITS.description / 3);
    expect([await iwateOf([[`${zeros}3`, ""], [`${zeros}1`, ""], ["2", ""]]), await iwateOf([["1.2", ""], ["1.20", `${long}以上`]])])
      .toEqual([{ v: zeros, desc: null, cut: true }, { v: "1.20", desc: long, cut: true }]);
    // 「以上」が condition にだけある点は、送る説明の字を持たない。説明の字に「以上」がある点を送る（合成）。
    const attributes = ['condition="1.2m以上"', 'description="１．２ｍ以上"'];
    const mixed = observation({ at: AT, serial: 1, stations: ["21001", "21002"].map((code) => ({ code, height: "1.2" })) }).replace(/unit="m">/g, () => `unit="m" ${attributes.shift()}>`);
    expect((await observed(receiveTsunami(emptyTsunami(), decodeXml(mixed, "VTSE51"), clock(Date.parse(AT) + 1000)), null)).iwate).toEqual({ v: "1.2", desc: "１．２ｍ以上", ...no });
  });
});

// 受入条件 P4-TSW-AC04・AC05 (2)（津波の到達を津波情報からも受ける。続けて届いた時に前の報の値が残らない）。
describe("P4-TSW-T04 acceptance: the arrivals follow VTSE51 while the rest stays with VTSE41", () => {
  it("updates only the arrivals at 11_10 and every value at 11_11, on one projection state", async () => {
    let unit = emptyTsunami(), state: Parameters<typeof wire>[2] = null;
    const publish = async (file: string, family: "VTSE41" | "VTSE51", time: string) => {
      const step = receiveTsunami(unit, decodeTsunami(file, family), clock(Date.parse(time)));
      const result = projected(await wire({ tsunami: step.state }, step.displayChanges, state));
      unit = step.state;
      state = result.state;
      const { forecasts: [sent], composites } = result.snapshot.current.tsunami.wire, rows = new Map(sent.rows.map((row) => [row.c, row]));
      const change = step.displayChanges.find((item) => item.subject === "normal/VTSE41/20110311144640")?.after;
      return { sent, forecastPaint: composites[0].forecast, first: ["201", "220"].map((code) => rows.get(code)?.first.cond?.text ?? rows.get(code)?.first.raw), notices: step.intents.map((item) => item.subject),
        rest: sent.rows.map(({ first: _first, ...row }) => row), names: [Object.keys(sent), change?.unit === "U-T" && change.current != null ? Object.keys(change.current) : null, Object.keys(toTsunamiView(unit).forecasts[0])], height: rows.get("210")?.h?.desc };
    };
    const first = await publish("32-39_11_09_250206_VTSE41", "VTSE41", "2011-03-11T15:00:01+09:00");
    expect([first.first, first.height, first.sent.unread]).toEqual([["2011-03-11T15:30:00+09:00", "津波到達中と推測"], "５ｍ", false]); // 読めた報に「読めず」を付けない（P4-TSW-AC05 (5)）
    const second = await publish("32-39_11_10_250206_VTSE51", "VTSE51", "2011-03-11T15:01:56+09:00");
    expect(second.first).toEqual(["第１波の到達を確認", "第１波の到達を確認"]);
    expect([second.rest, second.sent.reportTime, second.forecastPaint, second.names]).toEqual([first.rest, "2011-03-11T15:00:00+09:00", first.forecastPaint, first.names]);
    expect(new Set(second.notices)).toEqual(new Set(["normal/tsunamiObservation:VTSE51/20110311144640"]));
    const third = await publish("32-39_11_11_250206_VTSE41", "VTSE41", "2011-03-11T15:12:01+09:00");
    // 期待は 11_11 だけを初めて公開した時の値（前の 2 通を受けていない）。行の数と岩手県の高さは電文の字。
    unit = emptyTsunami();
    state = null;
    const alone = await publish("32-39_11_11_250206_VTSE41", "VTSE41", "2011-03-11T15:12:01+09:00");
    expect([third.sent.rows, third.sent.reportTime, third.forecastPaint, third.height]).toEqual([alone.sent.rows, "2011-03-11T15:12:00+09:00", alone.forecastPaint, "１０ｍ超"]);
    expect(third.sent.rows).toHaveLength((fixture("32-39_11_11_250206_VTSE41").match(/<LastKind>/g) ?? []).length);
  });
});

// 受入条件 P4-DW-AC10・AC03（合成の引き直しと札の字・7 件目の通常の報）。
describe("P4-DW-T04 acceptance: recomputing the composite and the card letters", () => {
  it("falls back to the next level, keeps −1 apart from no paint, and assigns letters in order", async () => {
    const strong = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "6+", "6+"]] }));
    const weak = eewStep(strong.state, eewXml({ eventId: eewId(2), at: at(1), areas: [["622", "4", "4"], ["632", "不明", "不明"]] }));
    let result = projected(await wire({ eew: weak.state }, [...strong.displayChanges, ...weak.displayChanges], null));
    expect(result.snapshot.current.eew.wire.composites[0]).toEqual([["622", 8], ["632", -1]]);
    expect(result.snapshot.current.eew.wire.cards.map((card) => card.letter)).toEqual(["A", "B"]);
    const cancelled = eewStep(weak.state, eewXml({ eventId: eewId(1), at: at(2), serial: 2, cancel: true }));
    result = projected(await wire({ eew: cancelled.state }, cancelled.displayChanges, result.state));
    expect(result.snapshot.current.eew.wire.composites[0]).toEqual([["622", 4], ["632", -1]]);
    // 取消のカード A は出たまま（spec:205）なので次は C。F の次は 7 件目の段 1 で外した取消の A（空いている一番前）。
    let state = cancelled.state;
    const letters: string[][] = [];
    for (const index of [3, 4, 5, 6]) {
      const next = eewStep(state, eewXml({ eventId: eewId(index), at: at(index), areas: [["752", "3", "3"]] }));
      state = next.state;
      result = projected(await wire({ eew: state }, next.displayChanges, result.state));
      letters.push(result.snapshot.current.eew.wire.cards.map((card) => card.letter));
    }
    expect(letters.at(-1)).toEqual(["A", "B", "C", "D", "E", "F"]);
    const wrap = eewStep(state, eewXml({ eventId: eewId(7), at: at(7), areas: [["752", "3", "3"]] }));
    result = projected(await wire({ eew: wrap.state }, wrap.displayChanges, result.state));
    expect(result.snapshot.current.eew.wire.cards.map((card) => card.letter)).toEqual(["B", "C", "D", "E", "F", "A"]);
  });

  it("puts a seventh normal report on a card by dropping the oldest training card, which then only counts", async () => {
    let state = emptyEew();
    let previous = null;
    const changes: RuntimeDisplayChange[] = [];
    for (const index of [1, 2, 3, 4, 5, 6]) {
      const step = eewStep(state, eewXml({ eventId: eewId(index), at: at(index), status: index <= 2 ? "訓練" : "通常", areas: [["622", "3", "3"]] }));
      state = step.state;
      changes.push(...step.displayChanges);
    }
    let result = projected(await wire({ eew: state }, changes, previous));
    previous = result.state;
    const seventh = eewStep(state, eewXml({ eventId: eewId(7), at: at(7), areas: [["632", "4", "4"]] }));
    result = projected(await wire({ eew: seventh.state }, seventh.displayChanges, previous));
    const wire7 = result.snapshot.current.eew.wire;
    expect(wire7.cards.map((card) => [card.eventId, card.operation])).toEqual([[eewId(2), "training"], [eewId(3), "normal"], [eewId(4), "normal"],
      [eewId(5), "normal"], [eewId(6), "normal"], [eewId(7), "normal"]]);
    expect(wire7.omitted).toBe(1);
    // 訓練は地図に塗らない（P4-DW-D-OPERATION=A）。
    expect(wire7.composites).toEqual([[["622", 3], ["632", 4]]]);
    // 7 件目が訓練の報なら待ちに入る（07:06 の問い 8 の C）。待ちも件数に数えるので数は同じ。
    const eighth = eewStep(seventh.state, eewXml({ eventId: eewId(8), at: at(8), status: "訓練", areas: [["752", "5-", "5-"]] }));
    result = projected(await wire({ eew: eighth.state }, eighth.displayChanges, result.state));
    expect(result.snapshot.current.eew.wire.omitted).toBe(2);
    expect(result.snapshot.current.eew.wire.cards).toHaveLength(6);
  });
});

describe("P4-DW-T04 acceptance: normal reports first when the tsunami and long-period slots are full", () => {
  it("puts a normal tsunami EventID and a normal long period before training ones, and counts the dropped ones", async () => {
    // 津波: 訓練の大津波警報 3 件の後の通常の注意報は行に入り、最も古い訓練の 1 件が件数になる（spec:1636 を当てる、統合担当の決め）。
    let tsunami = emptyTsunami();
    const changes: RuntimeDisplayChange[] = [];
    for (const [index, operation, kind] of [[1, "training", "52"], [2, "training", "52"], [3, "training", "52"], [4, "normal", "62"]] as const) {
      const step = receiveTsunami(tsunami, decodeXml(vtse41({ eventId: `2099010100000${index}`, at: at(index), operation, areas: [{ code: "100", name: "区", kind }] }), "VTSE41"),
        clock(Date.parse(at(index)) + 1000));
      tsunami = step.state;
      changes.push(...step.displayChanges);
    }
    const wired = projected(await wire({ tsunami }, changes, null)).snapshot.current.tsunami.wire;
    expect(wired.forecasts.map((item) => [item.eventId, item.operation])).toEqual([["20990101000004", "normal"], ["20990101000003", "training"], ["20990101000002", "training"]]);
    expect(wired.omittedEvents).toBe(1);
    // 長周期: 新しい訓練の 2 件より古い通常の 1 件が先に入る。
    const lpMaterial = decodeFixture("synthetic_phase4a_VXSE62_special");
    const quake = receiveQuake(emptyQuake(), lpMaterial, clock(Date.parse(lpMaterial.reportDateTimeRaw) + 1000));
    const found = quake.displayChanges.find((item) => item.after?.unit === "U-Q" && item.after.current != null && !("sources" in item.after.current))?.after;
    if (found?.unit !== "U-Q" || found.current == null || "sources" in found.current) throw new Error("no long period");
    const template = found.current;
    const long = (index: number, operation: "normal" | "training"): RuntimeDisplayChange => {
      const subject = `${operation}/VXSE62/L${index}`;
      const current = { ...template, subject, eventId: `L${index}`, operation, source: { ...template.source, operation, subject, reportDateTimeRaw: at(index) } };
      return { unit: "U-Q", operation, subject, before: null, after: { ...found, operation, subject, current } };
    };
    const longs = projected(await wire({ quake: quake.state }, [long(1, "normal"), long(2, "training"), long(3, "training")], null)).snapshot.current.earthquake.wire;
    expect(longs.longPeriods.map((item) => [item.eventId, item.operation])).toEqual([["L1", "normal"], ["L3", "training"]]);
    expect(longs.omittedLongPeriods).toBe(1);
  });
});

describe("P4-DW-T04 acceptance: one card per EventID, refill, expiry and eviction", () => {
  it("shows one card for the VXSE45 and VXSE43 of the same EventID with the newer report", async () => {
    const forecast = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, family: "VXSE45", areas: [["622", "3", "3"]] }), "VXSE45");
    const warning = eewStep(forecast.state, eewXml({ eventId: eewId(1), at: at(1), family: "VXSE43", areas: [["622", "5-", "5-"], ["632", "4", "4"]] }));
    expect(warning.state.current).toHaveLength(2);
    const wired = projected(await wire({ eew: warning.state }, [...forecast.displayChanges, ...warning.displayChanges], null)).snapshot.current.eew.wire;
    expect(wired.cards.map((card) => [card.letter, card.warning, "rows" in card ? card.rows.length : -1])).toEqual([["A", true, 2]]);
    expect(wired.omitted).toBe(0);
    // P4-TSW-AC05 (1): 予報 → 5強の警報 → 6強の続報を 1 通ずつ公開する。3 通目でカードの震度・発表時刻・塗りが 3 通目の値になる（合成）。
    const seen: unknown[] = [];
    let unit = emptyEew(), previous: Parameters<typeof wire>[2] = null;
    for (const [seconds, family, level] of [[1, "VXSE45", "4"], [3, "VXSE43", "5+"], [6, "VXSE45", "6+"]] as const) {
      const step = eewStep(unit, eewXml({ eventId: eewId(1), at: at(seconds), serial: seconds, family, areas: [["622", level, level]] }), family);
      const result = projected(await wire({ eew: step.state }, step.displayChanges, previous));
      unit = step.state;
      previous = result.state;
      const { cards: [card], composites } = result.snapshot.current.eew.wire;
      seen.push(["rows" in card ? card.rows.map((row) => [row.c, row.f, row.t]) : null, Date.parse(card.reportTime ?? ""), composites[0]]);
    }
    expect(seen).toEqual(([[1, 4], [3, 6], [6, 8]] as const).map(([seconds, level]) => [[["622", level, level]], Date.parse(at(seconds)), [["622", level]]]));
  });

  it("gives the slot of a cancel card to the waiting warning (P4-ER-D-CANCEL-WAIT)", async () => {
    let state = emptyEew();
    const changes: RuntimeDisplayChange[] = [];
    for (const index of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const step = eewStep(state, eewXml({ eventId: eewId(index), at: at(index), areas: [["622", "3", "3"]] }));
      state = step.state;
      changes.push(...step.displayChanges);
    }
    let result = projected(await wire({ eew: state }, changes, null));
    expect([result.snapshot.current.eew.wire.cards.length, result.snapshot.current.eew.wire.omitted]).toEqual([6, 2]);
    const cancel = eewStep(state, eewXml({ eventId: eewId(2), at: at(20), serial: 2, cancel: true }));
    result = projected(await wire({ eew: cancel.state }, cancel.displayChanges, result.state));
    expect(result.snapshot.current.eew.wire.cards.map((card) => [card.eventId, card.letter])).toEqual([[eewId(1), "A"], [eewId(3), "C"], [eewId(4), "D"],
      [eewId(5), "E"], [eewId(6), "F"], [eewId(7), "B"]]);
    expect(result.snapshot.current.eew.wire.omitted).toBe(2);
  });

  it("falls back to the next level when the strongest EEW expires", async () => {
    const strong = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "6+", "6+"]] }));
    const weak = eewStep(strong.state, eewXml({ eventId: eewId(2), at: at(30), areas: [["622", "4", "4"]] }));
    let result = projected(await wire({ eew: weak.state }, [...strong.displayChanges, ...weak.displayChanges], null));
    const expired = reduceEewUnit(weak.state, { kind: "deadline", clock: { wallTimeMs: Date.parse(AT) + 600_000 + 10, monotonicMs: 0 } });
    expect(expired.state.current.map((item) => item.eventId)).toEqual([eewId(2)]);
    result = projected(await wire({ eew: expired.state }, expired.displayChanges, result.state));
    expect(result.snapshot.current.eew.wire.composites).toEqual([[["622", 4]]]);
  });

  it("removes the card of a training EEW evicted for capacity and lets the normal report in", async () => {
    const first = eewStep(emptyEew(), eewXml({ eventId: eewId(0), at: AT, status: "訓練", areas: [["622", "3", "3"]] }));
    const template = first.state.current[0], gate = first.state.gates[0];
    const ids = Array.from({ length: 512 }, (_, index) => eewId(index));
    const current = ids.map((id) => ({ ...template, eventId: id, subject: `training/VXSE43/${id}`, source: { ...template.source, subject: `training/VXSE43/${id}` } }));
    const full = { ...first.state, current, gates: current.map((item) => ({ ...gate, subject: item.subject, source: item.source })) };
    let result = projected(await wire({ eew: full }, current.map((item) => eewChange(null, item)), null));
    expect([result.snapshot.current.eew.wire.cards.length, result.snapshot.current.eew.wire.omitted]).toEqual([6, 506]);
    const normal = eewStep(full, eewXml({ eventId: "20990101009999", at: at(5), areas: [["632", "4", "4"]] }));
    expect(normal.displayChanges.some((change) => change.after == null)).toBe(true);
    result = projected(await wire({ eew: normal.state }, normal.displayChanges, result.state));
    const cards = result.snapshot.current.eew.wire.cards;
    expect(cards.some((card) => card.operation === "normal")).toBe(true);
    expect(cards).toHaveLength(6);
    expect(result.snapshot.current.eew.wire.composites).toEqual([[["632", 4]]]);
  });
});

// 契約の境界 P4-DW-AC05（P2-A8-COST の継承の計数と受信経路の計算量）。
describe("P4-DW-T02 contractBoundary: the work per update", () => {
  it("reads only the changed subject's areas near capacity, for EEW, earthquake and tsunami", async () => {
    const first = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "5-", "5-"], ["632", "4", "4"], ["752", "3", "3"]] }));
    const template = first.state.current[0];
    const clones: EewCurrent[] = Array.from({ length: 511 }, (_, index) => ({ ...template, eventId: eewId(index), subject: `normal/VXSE43/${eewId(index)}` }));
    let result = projected(await wire({ eew: { ...first.state, current: clones } }, clones.map((item) => eewChange(null, item)), null));
    const updated: EewCurrent = { ...clones[5], prediction: { ...clones[5].prediction, areas: clones[5].prediction.areas.slice(0, 1) },
      reportAreas: clones[5].reportAreas.slice(0, 1) };
    const step1 = await wire({ eew: { ...first.state, current: clones.map((item) => item === clones[5] ? updated : item) } }, [eewChange(clones[5], updated)], result.state);
    // (1) 変わった subject の before 3 区域と after 1 区域、(2) 参照数が変わった 3 区域、(3) 配列を 1 回組む。ほかの EEW の区域は読まない。
    expect(step1.counts.eew).toEqual({ read: 4, recomputed: 3, built: 1, hashed: 1 });
    const remaining = clones.map((item) => item === clones[5] ? updated : item).filter((item) => item !== clones[6]);
    const step2 = await wire({ eew: { ...first.state, current: remaining } }, [eewChange(clones[6], null)], step1.state);
    expect(step2.counts.eew).toEqual({ read: 3, recomputed: 3, built: 1, hashed: 0 });
    // metadata だけ（表示差分なし）は内容を読まない。
    const step3 = await wire({ eew: { ...first.state, current: remaining } }, [], step2.state);
    expect(step3.counts.eew).toEqual({ read: 0, recomputed: 0, built: 0, hashed: 0 });
    expect(step3.kind).toBe("unchanged");
    result = projected(step2);
    expect(result.snapshot.current.eew.wire.composites[0]).toEqual([["622", 5], ["632", 4], ["752", 3]]);

    const quake = receiveQuake(emptyQuake(), decodeFixture("32-35_01_03_240613_VXSE53"), clock(Date.parse("2009-10-01T13:51:00+09:00")));
    const change = quake.displayChanges.find((item) => item.after?.unit === "U-Q" && "sources" in (item.after.current ?? {}));
    if (change?.after?.unit !== "U-Q" || change.after.current == null || !("sources" in change.after.current)) throw new Error("no event");
    const event: EarthquakeEventView = change.after.current, items = event.intensity?.items.length ?? 0;
    const eventChange = (before: EarthquakeEventView | null, after: EarthquakeEventView | null): RuntimeDisplayChange => {
      const one = (item: EarthquakeEventView) => ({ unit: "U-Q" as const, operation: item.operation, subject: item.subject, office: null, current: item, subjects: [] });
      const value = (after ?? before)!;
      return { unit: "U-Q", operation: value.operation, subject: value.subject, before: before == null ? null : one(before), ...(after == null ? { after: null, removal: "unknown" as const } : { after: one(after) }) };
    };
    const events = Array.from({ length: 1023 }, (_, index): EarthquakeEventView => ({ ...event, operation: "normal", subject: `normal/earthquake/E${index}`, eventId: `E${index}` }));
    const filled = await wire({ quake: quake.state }, events.map((item) => eventChange(null, item)), null);
    const moved = await wire({ quake: quake.state }, [eventChange(events[9], null)], filled.state);
    const keyed = event.intensity?.items.filter((item) => item.code != null && (item.level === "city" || item.level === "area")).length ?? 0;
    expect(items).toBeGreaterThan(0);
    // 読むのは消えた 1 件の塗りだけで、event の数に比例しない。
    expect(moved.counts.earthquake.read).toBeLessThanOrEqual(keyed);
    expect(moved.counts.earthquake.recomputed).toBeLessThanOrEqual(keyed);

    const forecast = receiveTsunami(emptyTsunami(), decodeXml(vtse41({ at: AT, areas: [{ code: "100", name: "区", kind: "51" }, { code: "101", name: "区", kind: "62" }] }), "VTSE41"), clock(Date.parse(AT) + 1000));
    const record = forecast.displayChanges[0].after;
    if (record?.unit !== "U-T" || record.current == null) throw new Error("no forecast");
    const one = record.current;
    const tsunamiChanges = Array.from({ length: 511 }, (_, index): RuntimeDisplayChange => ({ unit: "U-T", operation: "normal", subject: `normal/VTSE41/T${index}`,
      before: null, after: { ...record, subject: `normal/VTSE41/T${index}`, current: { ...one, subject: `normal/VTSE41/T${index}` } } }));
    const tsunamiFilled = await wire({ tsunami: forecast.state }, tsunamiChanges, null);
    const tsunamiMoved = await wire({ tsunami: forecast.state }, [{ ...tsunamiChanges[3], before: tsunamiChanges[3].after, after: null, removal: "unknown" as const }], tsunamiFilled.state);
    expect(tsunamiMoved.counts.tsunami.read).toBe(2 + 0);
    expect(tsunamiMoved.counts.tsunami.recomputed).toBe(0 + 2);
  });

  it("keeps the closed marks from the changed records, without reading every expired record on each view", () => {
    const source = (index: number): ReportRef => ({ inputId: `input-${index}`, origin: "replay", operation: "normal", family: "VTSE51",
      subject: `normal/tsunamiObservation:VTSE51/E${index}`, reportDateTimeRaw: AT, controlDateTimeRaw: AT, serialRaw: "1", infoTypeRaw: "発表" });
    let reads = 0;
    const counted = (index: number): TsunamiObservationSubject => {
      const record = { subject: `normal/tsunamiObservation:VTSE51/E${index}`, eventId: `E${index}`, operation: "normal" as const, family: "VTSE51" as const,
        source: source(index), effective: "expired" as const, stations: [], estimations: [], validUntil: null, retainUntil: 0 };
      // 閉じた時刻（retainUntil）を読むたびに数える。
      Object.defineProperty(record, "retainUntil", { get: () => { reads++; return Date.parse(AT) + 604_800_000 + index * 1000; }, enumerable: true });
      return record;
    };
    const live = receiveTsunami(emptyTsunami(), decodeXml(observation({ at: AT, serial: 1, stations: [{ code: "21001", height: "0.3" }] }), "VTSE51"), clock(Date.parse(AT) + 1000));
    const base = { ...live.state, observations: [...Array.from({ length: 50 }, (_, index) => counted(index)), ...live.state.observations] };
    toTsunamiView(base);
    reads = 0;
    const validUntil = live.state.observations[0].validUntil!;
    // step の中の期限の回収は既存の走査で期限切れの記録を読む（P3 の reducer）。数えるのは view を作るときの読み直し。
    const closed = reduceTsunamiUnit(base, { kind: "deadline", clock: clock(validUntil + 1), basis: "verified" });
    reads = 0;
    const view = toTsunamiView(closed.state);
    toTsunamiView(closed.state);
    toTsunamiView(closed.state);
    // 3 回の view で、閉じた印のために期限切れの記録を読み直さない（変わった 1 件は step の中で足し引きした）。
    expect(reads).toBe(0);
    expect(view.closedObservations.normal.items[0]).toEqual({ eventId: "20990101000011", family: "VTSE51", closedAt: validUntil });
    expect(view.closedObservations.normal.omitted).toBe(47);
  });

  it("reads only the closed marks the unit listed, however many records expired", async () => {
    const source = (index: number): ReportRef => ({ inputId: `input-${index}`, origin: "replay", operation: "normal", family: "VTSE51",
      subject: `normal/tsunamiObservation:VTSE51/E${index}`, reportDateTimeRaw: AT, controlDateTimeRaw: AT, serialRaw: "1", infoTypeRaw: "発表" });
    const expired = Array.from({ length: 50 }, (_, index): TsunamiObservationSubject => ({ subject: `normal/tsunamiObservation:VTSE51/E${index}`, eventId: `E${index}`,
      operation: "normal", family: "VTSE51", source: source(index), effective: "expired", stations: [], estimations: [], validUntil: null,
      retainUntil: Date.parse(AT) + index * 1000 + 604_800_000 }));
    const result = projected(await wire({ tsunami: { ...emptyTsunami(), observations: expired } }, [], null));
    expect(result.snapshot.current.tsunami.wire.closed[0].items.map((item) => item.eventId)).toEqual(["E49", "E48", "E47", "E46"]);
    expect(result.snapshot.current.tsunami.wire.closed[0].omitted).toBe(46);
    expect(result.counts.tsunami.read).toBe(4);
  });
});

// 実際の不具合の再発防止 P4-DW-AC07（表 §1.6 の 2 件）。
describe("P4-DW-T05 regression: values that did not reach the screen", () => {
  it("re-emits the tsunami view when an observation waiting for the clock expires and when its record is deleted", () => {
    const start = Date.parse(AT);
    const adopted = receiveTsunami(emptyTsunami(), decodeXml(observation({ at: AT, serial: 1, stations: [{ code: "21001", height: "0.3" }] }), "VTSE51"), clock(start + 1000));
    const validUntil = adopted.state.observations[0].validUntil!;
    const pending = reduceTsunamiUnit(adopted.state, { kind: "deadline", clock: clock(validUntil + 1), basis: "unverified" });
    expect(pending.state.observations[0].expiryPending).toBe(true);
    const closed = reduceTsunamiUnit(pending.state, { kind: "deadline", clock: clock(validUntil + 2), basis: "verified" });
    expect(closed.displayChanges).toEqual([]);
    expect(closed.state.contentRevision).toBe(pending.state.contentRevision + 1);
    expect(toTsunamiView(closed.state).closedObservations.normal.items).toEqual([{ eventId: "20990101000011", family: "VTSE51", closedAt: validUntil }]);
    const deleted = reduceTsunamiUnit(closed.state, { kind: "deadline", clock: clock(closed.state.observations[0].retainUntil! + 1), basis: "verified" });
    expect(deleted.state.contentRevision).toBe(closed.state.contentRevision + 1);
    expect(toTsunamiView(deleted.state).closedObservations.normal).toEqual({ items: [], omitted: 0 });
  });

  it("re-emits the U-T view from the owner when only the closed set changes", () => {
    const owner = restoreOwner({ runId: "run", place: "urgent", clock: { wallTimeMs: Date.parse(AT), monotonicMs: 1 }, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const xml = observation({ at: AT, serial: 1, stations: [{ code: "21001", height: "0.3" }] });
    const decoded = decodeXml(xml, "VTSE51");
    const received = receiveOwner(owner, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: Date.parse(AT) + 1000, monotonicMs: 2 }, linkedUnitTable);
    const validUntil = received.state.units["U-T"]!.observations[0].validUntil!;
    const pending = deadlineOwner(received.state, { wallTimeMs: validUntil + 1, monotonicMs: 3 }, linkedUnitTable, "unverified");
    const closed = deadlineOwner(pending.state, { wallTimeMs: validUntil + 2, monotonicMs: 4 }, linkedUnitTable, "verified");
    const view = closed.views.find((item) => item.unit === "U-T");
    expect(view?.unit === "U-T" ? view.closedObservations.normal.items.length : -1).toBe(1);
  });

  it("keeps the unconfirmed mark on the current when a timed report is adopted after a held one without a readable time", () => {
    const first = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "4", "4"]] }));
    const untimed = eewXml({ eventId: eewId(1), at: AT, serial: 2, areas: [["622", "5-", "5-"]] }).replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime></DateTime>");
    const held = eewStep(first.state, untimed);
    expect(held.decisions[0]).toMatchObject({ decision: "unchanged" });
    expect(held.state.current[0].unconfirmed).toBeDefined();
    const adopted = eewStep(held.state, eewXml({ eventId: eewId(1), at: at(3), serial: 3, areas: [["622", "5+", "5+"]] }));
    expect(adopted.decisions[0]).toMatchObject({ decision: "changed" });
    expect(adopted.state.gates[0].unconfirmed).toBeDefined();
    expect(adopted.state.current[0].unconfirmed).toBe(adopted.state.gates[0].unconfirmed);
    const after = adopted.displayChanges[0].after;
    expect(after?.unit === "U-E" ? after.current?.unconfirmed : null).toBe(adopted.state.gates[0].unconfirmed);
  });

  it("copies the unconfirmed mark of a held EEW report to its current with a display change, keeping the decision and the version", () => {
    const first = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "4", "4"]] }));
    const held = eewStep(first.state, eewXml({ eventId: eewId(1), at: AT, areas: [["622", "5-", "5-"]] }));
    expect(held.decisions[0]).toMatchObject({ decision: "unchanged", reason: "stale" });
    expect(held.state.current[0].source).toBe(first.state.current[0].source);
    expect(held.state.current[0].unconfirmed).toBeDefined();
    expect(held.displayChanges).toHaveLength(1);
    expect(held.state.contentRevision).toBe(first.state.contentRevision + 1);
  });
});

// 受入条件 P4-DW-AC09（EEW と今日の地震の行に足す値）。
describe("P4-DW-T09 acceptance: values added to the EEW card and the quake rows", () => {
  const detect = (edit: (xml: string) => string = (xml) => xml) => {
    const xml = edit(fixture("77_01_01_240613_VXSE45").replace(/<OriginTime>[^<]*<\/OriginTime>/, "")
      .replace("</Intensity>", "</Intensity><Text>最大予測震度のみ\n石川県能登地方　　震度５弱程度以上</Text>"));
    return eewStep(emptyEew(), xml, "VXSE45").state.current[0];
  };
  it("sets detectOnly only when all six conditions hold, and cuts the place out of the second line", async () => {
    const only = detect();
    expect([only.detectOnly, only.place]).toEqual([true, "石川県能登地方"]);
    expect(detect((xml) => xml.replace("<Text>最大予測震度のみ\n石川県能登地方　　震度５弱程度以上</Text>", "")).detectOnly).toBe(false);
    expect(detect((xml) => xml.replace("</Hypocenter>", "</Hypocenter>").replace("<ArrivalTime>", "<OriginTime>2024-04-17T23:14:47+09:00</OriginTime><ArrivalTime>")).detectOnly).toBe(false);
    expect(detect((xml) => xml.replace("</ForecastLgInt>", "</ForecastLgInt><Pref><Name>石川</Name><Code>9170</Code><Area><Name>石川県能登</Name><Code>390</Code><ForecastInt><From>5-</From><To>5-</To></ForecastInt></Area></Pref>")).detectOnly).toBe(false);
    const asVxse43 = eewStep(emptyEew(), fixture("77_01_01_240613_VXSE45").replace(/<OriginTime>[^<]*<\/OriginTime>/, "").replace("</Intensity>", "</Intensity><Text>a\nb c</Text>"), "VXSE43");
    expect(asVxse43.state.current[0]?.detectOnly ?? false).toBe(false);
    // P4-ENI-AC04 (2)・AC01 (7): OriginTime が無く Text のある Intensity の無い報は current を作るが、detectOnly は偽・place は null（台帳 98）。
    expect([detect((xml) => xml.replace(/<Intensity>[\s\S]*<\/Intensity>/, "")).detectOnly, detect((xml) => xml.replace(/<Intensity>[\s\S]*<\/Intensity>/, "")).place]).toEqual([false, null]);
    // 非取消: 取消の報は current を作らない。Intensity はあるが全体の ForecastInt が無い報も受理しない（台帳 98 は別の契約）。
    expect(eewStep(emptyEew(), fixture("77_01_01_240613_VXSE45").replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>"), "VXSE45").state.current).toEqual([]);
    expect(eewStep(emptyEew(), fixture("77_01_01_240613_VXSE45").replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/, ""), "VXSE45").state.current).toEqual([]);
    // 2 行目が空白で始まると、切り出した字が空なので null。192 byte を越える場所の文は wire で切って印を付ける。
    expect(detect((xml) => xml.replace("石川県能登地方　　震度５弱程度以上", "　　震度５弱程度以上")).place).toBeNull();
    const longPlace = detect((xml) => xml.replace("石川県能登地方　　", `${"能".repeat(80)}　　`));
    expect(longPlace.place).toBe("能".repeat(80));
    const longCard = projected(await wire({ eew: { ...emptyEew(), current: [longPlace] } }, [eewChange(null, longPlace)], null)).snapshot.current.eew.wire.cards[0];
    expect(longCard.place).toEqual({ text: "能".repeat(64), cut: true });
    expect(detect((xml) => xml.replace("\n石川県能登地方　　震度５弱程度以上", "")).place).toBeNull();
    expect(detect((xml) => xml.replace("石川県能登地方　　震度５弱程度以上", "石川県能登地方")).place).toBeNull();
    // 仮定震源の報では M・深さ・epi を null で送る。
    const assumed = eewStep(emptyEew(), eewXml({ eventId: eewId(1), at: AT, areas: [["622", "4", "4"]],
      body: (body) => body.replace("<OriginTime>", "<Condition>仮定震源要素</Condition><OriginTime>") }));
    const header = projected(await wire({ eew: assumed.state }, assumed.displayChanges, null)).snapshot.current.eew.wire.cards[0];
    expect([header.assumed, header.mag, header.depth, header.epi, header.hypo?.text]).toEqual([true, null, null, null, "豊後水道"]);
  });

  it("carries depth, magnitude description and the tsunami comment on a VXSE53 row", async () => {
    const quake = receiveQuake(emptyQuake(), decodeFixture("32-35_01_03_240613_VXSE53"), clock(Date.parse("2009-10-01T13:51:00+09:00")));
    const sent = projected(await wire({ quake: quake.state }, quake.displayChanges, null)).snapshot.current.earthquake.wire, row = sent.rows[0];
    const recent: SeismicRecentQuake = quake.state.daily.training.recent[0];
    expect(row).toMatchObject({ operation: "training", depth: { v: recent.depth.kind === "missing" ? "" : recent.depth.raw },
      mag: { desc: recent.magnitudeDescription }, tsunami: { text: recent.tsunamiComment, cut: false }, strongest: [], omittedStrongest: 0 });
    expect(recent.tsunamiComment).not.toBeNull();
    expect(row.ref.rev).not.toBeNull();
    expect(sent.daily.map((item) => Object.keys(item).sort())).toEqual(sent.daily.map(() => ["count", "droppedOld", "operation"])); // P4-QR-AC03 (1)
    expect(sent.daily).toHaveLength(3);
  });

  // 受入条件 P4-QR-AC01 (4): 2520300 は長浜市 3 と余呉町 2。塗りは番号ごとに 1 つで、重い方。
  it("P4-QR-T03: paints a code shared by two cities once, at the heavier level", async () => {
    const quake = receiveQuake(emptyQuake(), decodeFixture("32-35_07_06_240613_VXSE53"), clock(Date.parse("2009-08-11T05:13:15+09:00")));
    const sent = projected(await wire({ quake: quake.state }, quake.displayChanges, null)).snapshot.current.earthquake.wire;
    expect(sent.composites[0].areas.filter(([code]) => code === "2520300")).toEqual([["2520300", 3]]);
    // 弱い市町が先に来ても重い方（2 つの震度を入れ替えた写し）。
    const swapped = receiveQuake(emptyQuake(), decodeFixture("32-35_07_06_240613_VXSE53", (xml) => xml
      .replace("<Name>長浜市</Name><Code>2520300</Code><MaxInt>3<", "<Name>長浜市</Name><Code>2520300</Code><MaxInt>2<")
      .replace("<Name>余呉町</Name><Code>2520300</Code><MaxInt>2<", "<Name>余呉町</Name><Code>2520300</Code><MaxInt>3<")), clock(Date.parse("2009-08-11T05:13:15+09:00")));
    expect(swapped.state.earthquakes[0].contributions[0].intensity!.items.filter((item) => item.code === "2520300").map((item) => item.maxInt))
      .toMatchObject([{ value: 2 }, { value: 3 }]);
    expect(projected(await wire({ quake: swapped.state }, swapped.displayChanges, null)).snapshot.current.earthquake.wire.composites[0].areas
      .filter(([code]) => code === "2520300")).toEqual([["2520300", 3]]);
    expect(sent.rows).toMatchObject([{ eventId: "20090811050711", maxInt: 7 }]);
    expect(sent.daily.map((item) => Object.keys(item).sort())).toEqual(sent.daily.map(() => ["count", "droppedOld", "operation"]));
  });

  // 再発防止 P4-QR-AC06 (4): 震度速報だけの地震の行は、最も強い地域（静岡県中部・静岡県西部）の番号を送る。
  it("P4-QR-T03: sends the strongest areas of a VXSE51-only row", async () => {
    const quake = receiveQuake(emptyQuake(), decodeFixture("32-35_07_01_100915_VXSE51"), clock(Date.parse("2009-08-11T05:09:01+09:00")));
    expect(projected(await wire({ quake: quake.state }, quake.displayChanges, null)).snapshot.current.earthquake.wire.rows)
      .toMatchObject([{ strongest: ["442", "443"], omittedStrongest: 0 }]);
  });
});

// 契約の境界 P4-DW-AC16（U-Q の保存の版）。
describe("P4-DW-T12 contractBoundary: the U-Q save version", () => {
  const filled = () => {
    const quake = receiveQuake(emptyQuake(), decodeFixture("32-35_01_03_240613_VXSE53"), clock(Date.parse("2009-10-01T13:51:00+09:00")));
    const wide = (n: number) => "\u0001".repeat(n);
    const row: SeismicRecentQuake = { ...quake.state.daily.training.recent[0], depth: { kind: "text", value: wide(32), raw: wide(32) },
      magnitudeDescription: wide(32), tsunamiComment: wide(128), strongest: Array.from({ length: 8 }, () => "99999999"), omittedStrongest: Number.MAX_SAFE_INTEGER, tsunamiCodes: Array.from({ length: 4 }, () => "9999"), omittedTsunamiCodes: Number.MAX_SAFE_INTEGER };
    return { ...quake.state, daily: { ...quake.state.daily, training: { ...quake.state.daily.training, recent: [row] } } };
  };
  const roundTrip = (payload: unknown) => seismicUnitCodec.decode(JSON.parse(JSON.stringify(payload)));
  it("round-trips a row whose new fields are full, refuses one over each limit and the v8 save, and grows by the script's amount", () => {
    const state = filled();
    const decoded = roundTrip(seismicUnitCodec.encode(state));
    if (decoded.kind !== "restored") throw new Error(decoded.reason);
    expect(decoded.state.daily).toEqual(state.daily);
    const encoded = seismicUnitCodec.encode(state);
    const over = (edit: (row: Record<string, unknown>) => Record<string, unknown>) => {
      const daily = JSON.parse(JSON.stringify(encoded.daily));
      daily.training.recent[0] = edit(daily.training.recent[0]);
      return roundTrip({ ...encoded, daily }).kind;
    };
    expect(over((row) => ({ ...row, magnitudeDescription: "a".repeat(33) }))).toBe("invalid");
    expect(over((row) => ({ ...row, tsunamiComment: "a".repeat(129) }))).toBe("invalid");
    expect(over((row) => ({ ...row, strongest: Array.from({ length: 9 }, () => "1") }))).toBe("invalid");
    expect(over((row) => ({ ...row, strongest: ["123456789"] }))).toBe("invalid");
    expect(over((row) => ({ ...row, depth: { kind: "text", value: "a", raw: "a".repeat(33) } }))).toBe("invalid");
    expect(over((row) => ({ ...row, omittedStrongest: -1 }))).toBe("invalid");
    expect(roundTrip({ ...encoded, schemaVersion: "p3-seismic-unit-v8" }).kind).toBe("invalid");
    // 増え分は 1 字 6 byte で数えた 8 欄の上限いっぱい（script の seismicRecent、行は区分の上限の和 274、P4-UQR3-D-LIMIT）と同じ。
    const row = state.daily.training.recent[0];
    const { depth, magnitudeDescription, tsunamiComment, strongest, omittedStrongest, tsunamiCodes, omittedTsunamiCodes, overseas, ...rest } = row;
    const added = Buffer.byteLength(JSON.stringify(row)) - Buffer.byteLength(JSON.stringify(rest));
    const script: unknown = JSON.parse(execFileSync(process.execPath, ["reconstruction/contracts/p4-display-wire-max.mjs"], { encoding: "utf8" }));
    const recent = typeof script === "object" && script != null && "seismicRecent" in script ? script.seismicRecent : null;
    expect(recent).toEqual({ perRow: added, baseRow: 2_310, rows: 274, reservedRows: 15, reservedRow: 1_206, growth: 274 * (added + 2_310) - 15 * 1_206 });
    expect(toSeismicView(state).daily.training.recent[0].strongest).toHaveLength(8);
  });
});

// ---- P4-EEW-DISPLAY-001: 取消・最終報のカード、段、7 件目、閉じた印、消えたカードの一覧（表 §3・§4・§9） ----
type Shown = ReturnType<typeof projected>;
type QuakeFamily = "VXSE51" | "VXSE52" | "VXSE53" | "VXSE61" | "VXSE62";
const QUAKE_FILES = { VXSE51: "32-35_01_01_260824_VXSE51", VXSE52: "32-35_01_02_240613_VXSE52", VXSE61: "32-35_03_02_240613_VXSE61", VXSE62: "synthetic_phase4a_VXSE62_special" } as const;
type EewScreen = Readonly<{
  eew: (xml: string, family?: "VXSE43" | "VXSE45") => readonly RuntimeDisplayChange[];
  // 受ける時刻を決めて受ける（eewStep は報時刻＋1 秒で受けるので、遅れた最終報や報時刻より前の受信はこちら）。
  eewAt: (xml: string, family: "VXSE43" | "VXSE45", receivedSeconds: number) => readonly RuntimeDisplayChange[];
  quake: (eventId: string, seconds: number, cancel?: boolean, family?: QuakeFamily) => readonly RuntimeDisplayChange[];
  tick: (seconds: number) => readonly RuntimeDisplayChange[];
  publish: (changes: readonly RuntimeDisplayChange[]) => Promise<Shown>;
}>;
async function eewScreen(home?: string): Promise<EewScreen> { // home は設定した地域の区域の番号（P4-EHR-AC04）
  let shown: Shown | null = null;
  let previous: Shown["state"] | null = null;
  let eew = emptyEew(), quake = emptyQuake();
  return {
    // owner は U-E の受信の直前に期限を回収し、同じ返信に並べる（owner-runtime の reclaimDeadlineBeforeReceive、表 §9.1 (m) の 1）。
    eew: (xml, family = "VXSE43") => {
      const due = reduceEewUnit(eew, { kind: "deadline", clock: { wallTimeMs: Date.parse(/<ReportDateTime>([^<]*)</.exec(xml)![1]) + 1000, monotonicMs: 0 } });
      const step = eewStep(due.state, xml, family);
      eew = step.state;
      return [...due.displayChanges, ...step.displayChanges];
    },
    eewAt: (xml, family, receivedSeconds) => {
      const clock = { wallTimeMs: Date.parse(at(receivedSeconds)), monotonicMs: 0 };
      const due = reduceEewUnit(eew, { kind: "deadline", clock });
      const step = reduceEewUnit(due.state, { kind: "receive", material: decodeXml(xml, family), clock });
      eew = step.state;
      return [...due.displayChanges, ...step.displayChanges];
    },
    quake: (eventId, seconds, cancel = false, family = "VXSE53") => {
      // 地震情報の parser はミリ秒付きの時刻を断るので、JST の秒までの字で組む。
      const jst = new Date(Date.parse(at(seconds)) + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00");
      // VXSE51・VXSE52・VXSE61・VXSE62 は corpus の報の EventID・報時刻・運用区分を替えて使う（取消は VXSE53 だけ）。
      const material = family === "VXSE53" ? decodeXml(vxse53({ eventId, at: jst, serial: cancel ? 2 : 1, infoType: cancel ? "取消" : "発表" }), "VXSE53")
        : decodeFixture(QUAKE_FILES[family], (xml) => xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`)
          .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${jst}</ReportDateTime>`).replace(/<Status>[^<]*<\/Status>/, "<Status>通常</Status>"));
      const step = receiveQuake(quake, material, clock(Date.parse(jst) + 1000));
      quake = step.state;
      return step.displayChanges;
    },
    tick: (seconds) => { const step = reduceEewUnit(eew, { kind: "deadline", clock: { wallTimeMs: Date.parse(at(seconds)), monotonicMs: 0 } }); eew = step.state; return step.displayChanges; },
    // 前と同じ snapshot なら wire は unchanged を返すので、前の projected の snapshot を今の state と組んで返す。
    publish: async (changes) => {
      const { input } = await baseInput(), views = { ...input, eew: toEewView(eew), earthquake: toSeismicView(quake) };
      const result: Awaited<ReturnType<typeof wire>> = home == null ? await wire({ eew, quake }, changes, previous) : projectDisplayWire({ projection: { ...input, displayChanges: changes }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses,
        host: { failure: null, lostFrameAt: null, faults: [], home: { pref: "46", city: "4621500", weather: null, eew: home, tsunami: [] } } }, previous);
      shown = result.kind === "projected" ? result : { ...shown!, state: result.state };
      previous = result.state;
      return shown;
    },
  };
}
const finalBody = (body: string) => body + "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory>";
const live = (index: number, seconds: number, options: Partial<Parameters<typeof eewXml>[0]> = {}) => eewXml({ eventId: eewId(index), at: at(seconds), areas: [["622", "3", "3"]], ...options });
const finalOf = (index: number, seconds: number, options: Partial<Parameters<typeof eewXml>[0]> = {}) => live(index, seconds, { body: finalBody, ...options });
const cancelOf = (index: number, seconds: number, options: Partial<Parameters<typeof eewXml>[0]> = {}) => eewXml({ eventId: eewId(index), at: at(seconds), serial: 9, cancel: true, ...options });
const cardsOf = (result: Shown) => result.snapshot.current.eew.wire.cards.map((card) =>
  [card.eventId.slice(-2), card.letter, card.final ? "final" : card.cancel != null ? `cancel-${card.cancel.form}` : "live", `${card.slot.column}${card.slot.row}`]);
const removalsOf = (result: Shown) => result.snapshot.removals["U-E"]?.items.map((item) => item.reason) ?? [];
type Scene = (screen: EewScreen) => readonly RuntimeDisplayChange[];
// 1 回の公開にまとめる（split false）か、1 手ずつ公開する（split true）。
async function play(scenes: readonly Scene[], split: boolean): Promise<Shown> {
  const screen = await eewScreen();
  if (!split) return screen.publish(scenes.flatMap((scene) => scene(screen)));
  let result: Shown | null = null;
  for (const scene of scenes) result = await screen.publish(scene(screen));
  return result!;
}

describe("P4-EEW-T03 acceptance / P4-EEW-AC03: cancel and final cards, U-Q closing and the closed fold", () => {
  it("a cancel card keeps the original time and hypocentre of the winner, leaves the composite, and a newer report rebuilds a live card", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0, { areas: [["622", "5-", "5-"]] })));
    const cancelled = await screen.publish(screen.eew(cancelOf(1, 10)));
    const card = cancelled.snapshot.current.eew.wire.cards[0];
    expect([card.cancel?.form, card.cancel?.at, card.final, card.reportTime, card.mag, card.depth, card.epi, card.max, card.lg, "rows" in card ? card.rows : null])
      .toEqual(["one", at(10), false, at(0), null, null, null, { f: null, t: null }, { f: null, t: null }, []]);
    expect(cancelled.snapshot.current.eew.wire.composites).toEqual([[]]);
    const rebuilt = await screen.publish(screen.eew(live(1, 20, { serial: 10 })));
    expect(cardsOf(rebuilt)).toEqual([["01", "A", "live", "right0"]]);
    // dot J2: N45[1000] → C43[995] で取消のカード、元の時刻と震源は 45 のもの。
    const j2 = await eewScreen();
    await j2.publish(j2.eew(live(2, 1000, { family: "VXSE45", hypocenter: "遠州灘" }), "VXSE45"));
    const j2card = (await j2.publish(j2.eew(cancelOf(2, 995)))).snapshot.current.eew.wire.cards[0];
    expect([j2card.cancel != null, j2card.reportTime, j2card.hypo?.text]).toEqual([true, at(1000), "遠州灘"]);
  });

  it("a final card paints for 2 minutes and closes on U-Q before or after it, a live card does not", async () => {
    const screen = await eewScreen();
    const final = await screen.publish(screen.eew(finalOf(1, 0)));
    expect([cardsOf(final), final.snapshot.current.eew.wire.composites]).toEqual([[["01", "A", "final", "right0"]], [[["622", 3]]]]);
    const ended = await screen.publish(screen.tick(121));
    expect([cardsOf(ended), ended.snapshot.current.eew.wire.composites, removalsOf(ended)]).toEqual([[], [[]], ["ended"]]);
    // 最終報の後の U-Q（U-E の差分の無い公開）で閉じ、一覧に ended 1 件。
    const after = await play([(s) => s.eew(finalOf(2, 0)), (s) => s.quake(eewId(2), 30)], true);
    expect([cardsOf(after), removalsOf(after), after.snapshot.current.eew.wire.omitted]).toEqual([[], ["ended"], 0]);
    // U-Q 先着（無し×最終報）: カードなし・omitted 0・一覧 0。
    const first = await play([(s) => s.quake(eewId(3), 0), (s) => s.eew(finalOf(3, 10))], true);
    expect([cardsOf(first), first.snapshot.current.eew.wire.omitted, removalsOf(first)]).toEqual([[], 0, []]);
    const liveCard = await play([(s) => s.eew(live(4, 0)), (s) => s.quake(eewId(4), 30)], true);
    expect(cardsOf(liveCard)).toEqual([["04", "A", "live", "right0"]]);
  });

  it("CANCEL-UQ=A: a cancel card closes on U-Q, and a live card with U-Q closes at the cancel", async () => {
    const cancelFirst = await play([(s) => s.eew(live(1, 0)), (s) => s.eew(cancelOf(1, 10)), (s) => s.quake(eewId(1), 30)], true);
    expect([cardsOf(cancelFirst), removalsOf(cancelFirst)]).toEqual([[], ["ended"]]);
    const quakeFirst = await play([(s) => s.eew(live(2, 0)), (s) => s.quake(eewId(2), 5), (s) => s.eew(cancelOf(2, 10))], true);
    expect(cardsOf(quakeFirst)).toEqual([]);
  });

  it("CLOSED-SPAN=A and dot J4: the closed mark holds across the U-Q cancel until the final current is gone", async () => {
    const base: Scene[] = [(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10), (s) => s.quake(eewId(1), 20, true)];
    const reopened = await play([...base, (s) => s.tick(121), (s) => s.eew(finalOf(1, 130, { serial: 2 }))], true);
    expect(cardsOf(reopened)).toEqual([["01", "A", "final", "right0"]]);
    const stillClosed = await play([(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10), (s) => s.tick(121), (s) => s.eew(finalOf(1, 130, { serial: 2 }))], true);
    expect(cardsOf(stillClosed)).toEqual([]);
    expect(cardsOf(await play([...base, (s) => s.eew(finalOf(1, 30, { serial: 2 }))], true))).toEqual([]);
    expect(cardsOf(await play([...base, (s) => s.eew(cancelOf(1, 30, { family: "VXSE45" }), "VXSE45")], true))).toEqual([]);
    // 期限と次の報が同じ公開（表 §9.1 (m) の 8）: 2 分ちょうどの新しい版の F43 と期限の差分を 1 回に入れても、分けても最終報のカードが出る。
    for (const split of [false, true]) {
      const screen = await eewScreen();
      for (const scene of base) await screen.publish(scene(screen));
      const result = split ? (await screen.publish(screen.tick(120)), await screen.publish(screen.eew(finalOf(1, 120, { serial: 2 }))))
        : await screen.publish([...screen.tick(120), ...screen.eew(finalOf(1, 120, { serial: 2 }))]);
      expect([split, cardsOf(result)]).toEqual([split, [["01", "A", "final", "right0"]]]);
    }
  });

  it("(h): one receive that ends the VXSE45 current and makes the VXSE43 cancel current keeps the letter and the slot", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    await screen.publish(screen.eew(live(2, 1, { family: "VXSE45" }), "VXSE45"));
    const cancelled = await screen.publish(screen.eew(cancelOf(2, 10)));
    expect(cardsOf(cancelled)).toEqual([["01", "A", "live", "right0"], ["02", "B", "cancel-small", "right1"]]);
  });

  it("P4-EEW-D-CLOSED-FOLD: batched and split publishes agree on the closed mark and the card (dot #19)", async () => {
    const closedFinal: Scene[] = [(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10), (s) => s.quake(eewId(1), 20, true)];
    const rows: readonly (readonly [readonly Scene[], unknown])[] = [
      [[...closedFinal, (s) => s.eew(live(1, 30, { serial: 2 })), (s) => s.eew(finalOf(1, 40, { serial: 3 }))], [["01", "A", "final", "right0"]]],
      [[...closedFinal, (s) => s.eew(live(1, 30, { serial: 2, family: "VXSE45" }), "VXSE45"), (s) => s.eew(cancelOf(1, 40))], [["01", "A", "cancel-one", "right0"]]],
      [[(s) => s.eew(finalOf(1, 0)), (s) => [...s.quake(eewId(1), 10), ...s.quake(eewId(1), 20, true)]], []],
      [[(s) => s.quake(eewId(1), 0), (s) => s.eew(finalOf(1, 5)), (s) => s.quake(eewId(1), 20, true)], []],
      [[(s) => s.quake(eewId(1), 0), (s) => s.quake(eewId(1), 20, true), (s) => s.eew(finalOf(1, 25))], [["01", "A", "final", "right0"]]],
      [[(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10), (s) => s.quake(eewId(1), 20, true)], []],
    ];
    for (const [index, [scenes, expected]] of rows.entries())
      for (const split of [false, true]) expect([index, split, cardsOf(await play(scenes, split))]).toEqual([index, split, expected]);
  });
});

describe("P4-EEW-T04 acceptance / P4-EEW-AC04: slots R1〜R5", () => {
  it("fills the right column first, packs a column upward, moves the left column right when the right has no live card", async () => {
    const screen = await eewScreen();
    for (const [index, seconds] of [[1, 0], [2, 100], [3, 100], [4, 200]] as const) await screen.publish(screen.eew(live(index, seconds)));
    const four = await screen.publish([]);
    expect(cardsOf(four).map((card) => card[3])).toEqual(["right0", "right1", "right2", "left0"]);
    const packed = await screen.publish(screen.tick(650));
    expect(cardsOf(packed)).toEqual([["02", "B", "live", "right0"], ["03", "C", "live", "right1"], ["04", "D", "live", "left0"]]);
    const moved = await screen.publish(screen.tick(750));
    expect(cardsOf(moved)).toEqual([["04", "D", "live", "right0"]]);
  });

  it("R5 puts a normal card above a training card, and a cancel card keeps its slot with the form of two cards", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0, { status: "訓練" })));
    const normal = await screen.publish(screen.eew(live(2, 1)));
    expect(cardsOf(normal)).toEqual([["01", "A", "live", "right1"], ["02", "B", "live", "right0"]]);
    const cancelled = await screen.publish(screen.eew(cancelOf(2, 10)));
    expect(cardsOf(cancelled)[1]).toEqual(["02", "B", "cancel-small", "right0"]);
  });
});

describe("P4-EEW-T05 acceptance / P4-EEW-AC05: the seventh card, the waiting order and the AC07 counts", () => {
  // 予報（VXSE45、最大予測震度 3・区域の Kind/Code 00 で警報でない）の通常のカード 6 枚。
  const forecast = { family: "VXSE45" as const, areas: [["622", "3", "3", "00"]] as const, body: (body: string) => body.replace("<ForecastInt><From>5-</From><To>5-</To></ForecastInt><ForecastLgInt>",
    "<ForecastInt><From>3</From><To>3</To></ForecastInt><ForecastLgInt>") };
  const six = async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, index, forecast), "VXSE45"));
    return screen;
  };
  it("stage 0 and stage 1: a training seventh waits behind a cancel card, a normal seventh replaces the earliest cancel card", async () => {
    const screen = await six();
    await screen.publish(screen.eew(cancelOf(3, 20)));
    await screen.publish(screen.eew(cancelOf(2, 21)));
    const training = await screen.publish(screen.eew(live(7, 30, { status: "訓練" })));
    expect([cardsOf(training).length, training.snapshot.current.eew.wire.omitted]).toEqual([6, 1]);
    const normal = await screen.publish(screen.eew(live(8, 31)));
    expect(cardsOf(normal).map((card) => [card[0], card[1]])).toEqual([["01", "A"], ["02", "B"], ["04", "D"], ["05", "E"], ["06", "F"], ["08", "C"]]);
  });

  it("stage 4: a waiting report that turns into a warning takes the oldest normal forecast card, and that card waits", async () => {
    const screen = await six();
    await screen.publish(screen.eew(live(7, 30, forecast), "VXSE45"));
    const promoted = await screen.publish(screen.eew(live(7, 40)));
    expect(cardsOf(promoted).map((card) => [card[0], card[1], card[3]])).toEqual([["02", "B", "right0"], ["03", "C", "right1"], ["04", "D", "left0"],
      ["05", "E", "left1"], ["06", "F", "left2"], ["07", "A", "right2"]]);
    expect(promoted.snapshot.current.eew.wire.omitted).toBe(1);
  });

  it("two keys gone in one publish: the waiting W and V fill after all keys, W right row 2 letter A, V left row 2 letter D", async () => {
    const screen = await eewScreen();
    for (const [index, seconds] of [[1, 0], [2, 100], [3, 100], [4, 1], [5, 100], [6, 100], [7, 100], [8, 100]] as const)
      await screen.publish(screen.eew(live(index, seconds)));
    // 差分の列は D（4）、A（1）の順。
    const expired = screen.tick(601);
    const gone = await screen.publish([...expired.filter((change) => change.subject.endsWith(eewId(4))), ...expired.filter((change) => change.subject.endsWith(eewId(1)))]);
    expect(cardsOf(gone).filter((card) => card[0] === "07" || card[0] === "08")).toEqual([["07", "A", "live", "right2"], ["08", "D", "live", "left2"]]);
  });

  it("AC07: a publish with every slot full, a waiting report and one key update reads no waiting entry", async () => {
    const screen = await six();
    await screen.publish(screen.eew(live(7, 30, forecast), "VXSE45"));
    const update = await screen.publish(screen.eew(live(3, 40, { ...forecast, serial: 2 }), "VXSE45"));
    expect(update.state.eew?.costs).toMatchObject({ keys: 1, waitReads: 0 });
  });
});

describe("P4-EEW-T09 acceptance / P4-EEW-AC03 (7): the U-E removals are one per card (dot J7)", () => {
  it("lists ended once when the winner closes, nothing for an in-time final, and expired for a waiting card", async () => {
    expect(removalsOf(await play([(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10)], true))).toEqual(["ended"]);
    expect(removalsOf(await play([(s) => s.eew(live(1, 0)), (s) => s.eew(live(1, 1, { family: "VXSE45", serial: 2 }), "VXSE45"), (s) => s.eew(finalOf(1, 5, { serial: 3 }))], true))).toEqual([]);
    const closedThenEnded = await play([(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10), (s) => s.tick(121)], true);
    expect(closedThenEnded.snapshot.removals["U-E"]?.items).toHaveLength(1);
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish(screen.eew(live(7, 0)));
    const waitingExpired = await screen.publish(screen.tick(601));
    expect(removalsOf(waitingExpired)).toEqual(["expired"]);
  });
});

// ---- P4-EEW-DISPLAY-001: 残りの場面（表 §2 の S6〜S9b、§4.1・§4.2、§9.1 (i)） ----
// 予報（VXSE45、最大予測震度 3・区域の Kind/Code 00 で警報でない）。
const forecastOf = (index: number, seconds: number, options: Partial<Parameters<typeof eewXml>[0]> = {}) => live(index, seconds, {
  family: "VXSE45", areas: [["622", "3", "3", "00"]], body: (body: string) => body.replace("<ForecastInt><From>5-</From><To>5-</To></ForecastInt><ForecastLgInt>",
    "<ForecastInt><From>3</From><To>3</To></ForecastInt><ForecastLgInt>"), ...options });
const removalCount = (result: Shown) => result.snapshot.removals["U-E"]?.items.length ?? 0;

describe("P4-EEW-T04 acceptance / P4-EEW-AC04: R3 with cancel cards, R5 with a training cancel, S7b", () => {
  it("does not move the left column when it would pass 3 cards with the cancel cards", async () => {
    const screen = await eewScreen();
    for (const [index, seconds] of [[1, 0], [2, 0], [3, 0], [4, 100], [5, 100]] as const) await screen.publish(screen.eew(live(index, seconds)));
    await screen.publish(screen.eew(cancelOf(1, 50)));
    await screen.publish(screen.eew(cancelOf(2, 50)));
    expect(cardsOf(await screen.publish(screen.tick(601)))).toEqual([["01", "A", "cancel-small", "right0"], ["02", "B", "cancel-small", "right1"],
      ["04", "D", "live", "left0"], ["05", "E", "live", "left1"]]);
  });

  it("moves D under the training cancel card T (T・D)", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 100, { status: "訓練" })));
    for (const [index, seconds] of [[2, 0], [3, 0], [4, 100]] as const) await screen.publish(screen.eew(live(index, seconds)));
    await screen.publish(screen.eew(cancelOf(1, 110, { status: "訓練" })));
    expect(cardsOf(await screen.publish(screen.tick(601)))).toEqual([["01", "A", "cancel-small", "right0"], ["04", "D", "live", "right1"]]);
  });

  it("S7b: with Y・W・T on the right, a normal Z goes to the left top and T stays third on the right", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    await screen.publish(screen.eew(live(2, 1)));
    await screen.publish(screen.eew(live(3, 2, { status: "訓練" })));
    expect(cardsOf(await screen.publish(screen.eew(live(4, 3))))).toEqual([["01", "A", "live", "right0"], ["02", "B", "live", "right1"],
      ["03", "C", "live", "right2"], ["04", "D", "live", "left0"]]);
  });
});

describe("P4-EEW-T05 acceptance / P4-EEW-AC05: S6・S8・S9・S9b, the order of cancels, ヘルツ r10 and B・G・T", () => {
  it("S6: the seventh G replaces the earliest cancel card A and lands third on the right with letter A", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    for (const [index, seconds] of [[1, 130], [2, 220], [3, 280]] as const) await screen.publish(screen.eew(cancelOf(index, seconds)));
    expect(cardsOf(await screen.publish(screen.eew(live(7, 300))))).toEqual([["02", "B", "cancel-small", "right0"], ["03", "C", "cancel-small", "right1"],
      ["04", "D", "live", "left0"], ["05", "E", "live", "left1"], ["06", "F", "live", "left2"], ["07", "A", "live", "right2"]]);
  });

  it("cancels at the same time leave in the order the wire received them", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish(screen.eew(cancelOf(2, 150)));
    await screen.publish(screen.eew(cancelOf(1, 150)));
    const seventh = await screen.publish(screen.eew(live(7, 200)));
    expect(cardsOf(seventh).map((card) => card[0])).toEqual(["01", "03", "04", "05", "06", "07"]);
    expect(cardsOf(await screen.publish(screen.eew(live(8, 201)))).map((card) => card[0])).toEqual(["03", "04", "05", "06", "07", "08"]);
  });

  it("r16: in one publish of X live → Y cancel → X cancel, Y became a cancel first and leaves first", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish([...screen.eew(live(1, 140, { serial: 2 })), ...screen.eew(cancelOf(2, 150)), ...screen.eew(cancelOf(1, 150))]);
    const seventh = await screen.publish(screen.eew(live(7, 200)));
    expect(cardsOf(seventh).map((card) => card[0])).toEqual(["01", "03", "04", "05", "06", "07"]);
    expect(cardsOf(await screen.publish(screen.eew(live(8, 201)))).map((card) => card[0])).toEqual(["03", "04", "05", "06", "07", "08"]);
  });

  it("S8: a training seventh W waits behind a training cancel card and comes in under the packed column when that card ends", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0, { status: "訓練" })));
    for (const index of [2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish(screen.eew(cancelOf(1, 10, { status: "訓練" })));
    const waiting = await screen.publish(screen.eew(live(7, 200, { status: "訓練" })));
    expect([cardsOf(waiting).some((card) => card[0] === "07"), waiting.snapshot.current.eew.wire.omitted]).toEqual([false, 1]);
    const ended = await screen.publish(screen.tick(611));
    expect(cardsOf(ended).find((card) => card[0] === "07")).toEqual(["07", "A", "live", "right2"]);
  });

  it("S9 and 06:29: a warning seventh G takes the forecast C to waiting with letter C, and C returns with the freed letter D", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 100)));
    await screen.publish(screen.eew(live(2, 100)));
    await screen.publish(screen.eew(forecastOf(3, 100), "VXSE45"));
    await screen.publish(screen.eew(live(4, 0)));
    for (const index of [5, 6]) await screen.publish(screen.eew(live(index, 100)));
    const seventh = await screen.publish(screen.eew(live(7, 200)));
    expect(cardsOf(seventh).find((card) => card[0] === "07")).toEqual(["07", "C", "live", "right2"]);
    expect(cardsOf(seventh).some((card) => card[0] === "03")).toBe(false);
    expect(cardsOf(await screen.publish(screen.tick(601))).find((card) => card[0] === "03")).toEqual(["03", "D", "live", "left2"]);
  });

  it("S9b: a freed slot goes to the waiting warning Q before the earlier forecast P", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    for (const index of [2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100)));
    await screen.publish(screen.eew(forecastOf(7, 150), "VXSE45"));
    await screen.publish(screen.eew(live(8, 160)));
    const freed = await screen.publish(screen.tick(601));
    expect([cardsOf(freed).some((card) => card[0] === "08"), cardsOf(freed).some((card) => card[0] === "07")]).toEqual([true, false]);
  });

  it("ヘルツ r10: the order of W's warning update and the new warning G in one publish decides who takes forecast A", async () => {
    for (const order of ["W,G", "G,W"] as const) {
      const screen = await eewScreen();
      await screen.publish(screen.eew(forecastOf(1, 100), "VXSE45"));
      await screen.publish(screen.eew(live(2, 0)));
      for (const index of [3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100)));
      await screen.publish(screen.eew(forecastOf(7, 150), "VXSE45"));
      const w = () => screen.eew(live(7, 160)), g = () => screen.eew(live(8, 161));
      const both = await screen.publish(order === "W,G" ? [...w(), ...g()] : [...g(), ...w()]);
      const shown = cardsOf(both).map((card) => card[0]);
      expect([order, shown.includes("01"), shown.includes("07"), shown.includes("08")]).toEqual([order, false, order === "W,G", order === "G,W"]);
      // 空いた段には待ちの警報を先に出す（予報の A より先）。
      const freed = cardsOf(await screen.publish(screen.tick(601))).map((card) => card[0]);
      expect([order, freed.includes("01"), freed.includes("07") && freed.includes("08")]).toEqual([order, false, true]);
    }
  });

  it("B・G・T: with a normal cancel A, normal B and training T on the right, the seventh G goes between B and T", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 100)));
    await screen.publish(screen.eew(live(2, 101)));
    await screen.publish(screen.eew(live(3, 102, { status: "訓練" })));
    for (const index of [4, 5, 6]) await screen.publish(screen.eew(live(index, 103)));
    await screen.publish(screen.eew(cancelOf(1, 110)));
    const seventh = await screen.publish(screen.eew(live(7, 120)));
    expect(cardsOf(seventh).filter((card) => String(card[3]).startsWith("right")).map((card) => [card[0], card[3]]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))))
      .toEqual([["02", "right0"], ["07", "right1"], ["03", "right2"]]);
  });
});

describe("P4-EEW-T09 acceptance / P4-EEW-AC03 (7): the remaining U-E removal rows (dot J7, ヘルツ r4・r9)", () => {
  it("N43 → N45 → a late F43 lists ended once", async () => {
    const result = await play([(s) => s.eew(live(1, 0)), (s) => s.eew(live(1, 1, { family: "VXSE45", serial: 2 }), "VXSE45"),
      (s) => s.eewAt(finalOf(1, 5, { serial: 3 }), "VXSE43", 200)], true);
    expect([cardsOf(result), removalsOf(result)]).toEqual([[], ["ended"]]);
  });

  it("a cancel card taken off by the seventh adds nothing at that time", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    const cancelled = await screen.publish(screen.eew(cancelOf(1, 150)));
    expect(removalCount(await screen.publish(screen.eew(live(7, 160))))).toBe(removalCount(cancelled));
  });

  it("a final X taken off by the seventh, or waiting and turned final, lists ended once at its U-Q and nothing at its expiry", async () => {
    for (const waiting of [false, true]) {
      const screen = await eewScreen();
      for (const index of waiting ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]) await screen.publish(screen.eew(live(index, 100 + index)));
      if (waiting) {
        await screen.publish(screen.eew(live(9, 110)));
        await screen.publish(screen.eew(finalOf(9, 115, { serial: 2 })));
      } else {
        await screen.publish(screen.eew(finalOf(9, 110)));
        await screen.publish(screen.eew(live(8, 112)));
      }
      const before = await screen.publish([]);
      expect(cardsOf(before).some((card) => card[0] === "09")).toBe(false);
      const closed = await screen.publish(screen.quake(eewId(9), 120));
      const expired = await screen.publish(screen.tick(240));
      expect([waiting, removalCount(closed) - removalCount(before), removalsOf(closed)[0], removalCount(expired) - removalCount(closed)]).toEqual([waiting, 1, "ended", 0]);
    }
  });

  it("ヘルツ r9: the expiry of the 43 winner and the end of 45 in one reply list one ended for the 45 subject", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eewAt(live(1, 1060), "VXSE43", 1000));
    const n45 = await screen.publish(screen.eewAt(live(1, 1020, { family: "VXSE45", serial: 2 }), "VXSE45", 1020));
    const before = removalCount(n45);
    // owner は受信の前に期限を回収し、同じ返信に並べる（owner-runtime の reclaimDeadlineBeforeReceive）。
    const changes = [...screen.tick(1600), ...screen.eewAt(finalOf(1, 1400, { family: "VXSE45", serial: 3 }), "VXSE45", 1600)];
    expect(changes.map((change) => [change.subject.split("/")[1], change.after == null ? change.removal : "shown"])).toEqual([["VXSE43", "expired"], ["VXSE45", "ended"]]);
    const result = await screen.publish(changes);
    const subject45 = `normal/VXSE45/${eewId(1)}`;
    expect([removalCount(result) - before, removalsOf(result)[0], result.snapshot.removals["U-E"]?.items[0].ref.id])
      .toEqual([1, "ended", createHash("sha256").update(JSON.stringify(["U-E", "normal", subject45]), "utf8").digest("hex")]);
  });
});

import { createHash } from "node:crypto";

// ---- P4-EEW-DISPLAY-001: ヘルツの品質レビュー（thread 01a25d88）の場面 ----
describe("P4-EEW-T03・T09 acceptance / P4-EEW-AC03: the closing U-Q families", () => {
  it("VXSE51 and VXSE52 close a final card and list ended once, VXSE61 does not close it", async () => {
    for (const family of ["VXSE51", "VXSE52"] as const) {
      const closed = await play([(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10, false, family)], true);
      const ref = createHash("sha256").update(JSON.stringify(["U-E", "normal", `normal/VXSE43/${eewId(1)}`]), "utf8").digest("hex");
      expect([family, cardsOf(closed), removalsOf(closed), closed.snapshot.removals["U-E"]?.items[0].ref.id]).toEqual([family, [], ["ended"], ref]);
    }
    const open = await play([(s) => s.eew(finalOf(1, 0)), (s) => s.quake(eewId(1), 10, false, "VXSE61")], true);
    expect([cardsOf(open), removalsOf(open)]).toEqual([[["01", "A", "final", "right0"]], []]);
  });
});

describe("P4-EEW-T04・T05 acceptance / P4-EEW-AC04・AC05: ヘルツ 01a25d88", () => {
  const sixForecasts = async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 30), "VXSE45"));
    return screen;
  };
  const right = [["01", "A", "live", "right0"], ["02", "B", "live", "right1"], ["03", "C", "live", "right2"]];

  it("段 4: an older first 43 warning of the waiting W that does not win leaves A on the screen and W waiting", async () => {
    const screen = await sixForecasts();
    const older = screen.eewAt(live(7, 20), "VXSE43", 31);
    expect(older.map((change) => change.subject)).toEqual([`normal/VXSE43/${eewId(7)}`]);
    const result = await screen.publish(older);
    expect([cardsOf(result).slice(0, 3), cardsOf(result).some((card) => card[0] === "07"), result.snapshot.current.eew.wire.omitted]).toEqual([right, false, 1]);
  });

  it("段 4: the waiting W closed by its VXSE51 and a new 43 final in one publish moves no card", async () => {
    const screen = await sixForecasts();
    await screen.publish(screen.quake(eewId(7), 35, false, "VXSE51"));
    const result = await screen.publish(screen.eew(finalOf(7, 40)));
    expect([cardsOf(result).slice(0, 3), cardsOf(result).some((card) => card[0] === "07")]).toEqual([right, false]);
  });

  it("the waiting order counts the first current of a key in the diff list, even when that family's current goes in the same publish", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    for (const index of [2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100)));
    const training = { status: "訓練" as const };
    await screen.publish([...screen.eew(forecastOf(7, 590, training), "VXSE45"), ...screen.eew(live(8, 591, training)), ...screen.eew(finalOf(7, 592, training))]);
    const freed = await screen.publish(screen.tick(601));
    expect([cardsOf(freed).map((card) => card[0]), cardsOf(freed).find((card) => card[0] === "07")?.[3]]).toEqual([["02", "03", "04", "05", "06", "07"], "right2"]);
  });

  it("r18: a closed cancel card that comes back and turns cancel again with Y on the screen is small", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    expect(cardsOf(await screen.publish(screen.eew(cancelOf(1, 10))))).toEqual([["01", "A", "cancel-one", "right0"]]);
    expect(cardsOf(await screen.publish(screen.quake(eewId(1), 20)))).toEqual([]);
    await screen.publish(screen.quake(eewId(1), 25, true));
    await screen.publish(screen.eew(live(2, 30)));
    const again = await screen.publish([...screen.eew(live(1, 40, { serial: 2 })), ...screen.eew(cancelOf(1, 50, { serial: 10 }))]);
    expect(cardsOf(again)).toEqual([["02", "A", "live", "right0"], ["01", "B", "cancel-small", "right1"]]);
  });

  it("R3: the cancel cards left on the right keep the order they came out in, above the moved D", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0, { status: "訓練" })));
    for (const index of [2, 3, 4]) await screen.publish(screen.eew(live(index, index)));
    await screen.publish(screen.eew(cancelOf(1, 10, { status: "訓練" })));
    await screen.publish(screen.eew(cancelOf(2, 11)));
    await screen.publish(screen.eew(finalOf(3, 12)));
    const moved = await screen.publish(screen.quake(eewId(3), 20));
    expect(cardsOf(moved)).toEqual([["01", "A", "cancel-small", "right0"], ["02", "B", "cancel-small", "right1"], ["04", "D", "live", "right2"]]);
  });

  it("段 2: X final → Y final → X still final with a newer version, and the seventh takes X first", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish(screen.eew(finalOf(1, 130)));
    await screen.publish(screen.eew(finalOf(2, 140)));
    await screen.publish(screen.eew(finalOf(1, 150, { serial: 2 })));
    const seventh = await screen.publish(screen.eew(live(7, 160)));
    expect(cardsOf(seventh).map((card) => [card[0], card[3]])).toEqual([["02", "right0"], ["03", "right1"], ["04", "left0"], ["05", "left1"], ["06", "left2"], ["07", "right2"]]);
  });
});

describe("P4-EEW-T05・T03 acceptance / P4-EEW-AC05・AC03: ヘルツ 01a25d88 の再レビュー", () => {
  it("段 4: the waiting forecast W expires as its new warning arrives (forecast → null → warning in one reply) and takes the oldest forecast A", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, 100 + index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 30), "VXSE45"));
    const changes = screen.eew(live(7, 630, { family: "VXSE45", serial: 2 }), "VXSE45");
    expect(changes.map((change) => change.after == null ? change.removal : "shown")).toEqual(["expired", "shown"]);
    const promoted = await screen.publish(changes);
    expect([cardsOf(promoted).map((card) => [card[0], card[1], card[3]]), promoted.snapshot.current.eew.wire.omitted]).toEqual([[["02", "B", "right0"],
      ["03", "C", "right1"], ["04", "D", "left0"], ["05", "E", "left1"], ["06", "F", "left2"], ["07", "A", "right2"]], 1]);
  });

  it("r18: a closed cancel card that comes back alone and turns cancel again is one", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    expect(cardsOf(await screen.publish(screen.eew(cancelOf(1, 10))))).toEqual([["01", "A", "cancel-one", "right0"]]);
    expect(cardsOf(await screen.publish(screen.quake(eewId(1), 20)))).toEqual([]);
    await screen.publish(screen.quake(eewId(1), 25, true));
    const again = await screen.publish([...screen.eew(live(1, 40, { serial: 2 })), ...screen.eew(cancelOf(1, 50, { serial: 10 }))]);
    expect(cardsOf(again)).toEqual([["01", "A", "cancel-one", "right0"]]);
  });
});

// 予報（VXSE45、最大 3・Kind/Code 00）の最終報。
const forecastFinal = (index: number, seconds: number, serial: number, options: Partial<Parameters<typeof eewXml>[0]> = {}) => forecastOf(index, seconds, { ...options, serial, body: (body: string) => finalBody(body.replace(
  "<ForecastInt><From>5-</From><To>5-</To></ForecastInt><ForecastLgInt>", "<ForecastInt><From>3</From><To>3</To></ForecastInt><ForecastLgInt>")) });

describe("P4-EEW-T05 acceptance / P4-EEW-AC05: 字の無かった 3 マスの決め", () => {
  it("a waiting key that comes back after its U-Q close counts as arrived then: Y waiting before it comes out first", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, 100 + index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 200), "VXSE45"));
    await screen.publish(screen.eew(forecastFinal(7, 210, 2), "VXSE45"));
    await screen.publish(screen.quake(eewId(7), 220));
    await screen.publish(screen.eew(forecastOf(8, 230), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 240, { serial: 3 }), "VXSE45"));
    const freed = await screen.publish(screen.tick(701));
    expect([cardsOf(freed).map((card) => card[0]), freed.snapshot.current.eew.wire.omitted]).toEqual([["02", "03", "04", "05", "06", "08"], 1]);
  });

  it("段 2: X's final expiring and its new final in one publish keep X's order, and the seventh takes X before Y", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    await screen.publish(screen.eew(finalOf(1, 130)));
    await screen.publish(screen.eew(finalOf(2, 140)));
    const renewed = screen.eew(finalOf(1, 250, { serial: 2 }));
    expect(renewed.map((change) => change.after == null ? change.removal : "shown")).toEqual(["ended", "shown"]);
    await screen.publish(renewed);
    const seventh = await screen.publish(screen.eew(live(7, 255)));
    expect(cardsOf(seventh).map((card) => [card[0], card[3]])).toEqual([["02", "right0"], ["03", "right1"], ["04", "left0"], ["05", "left1"], ["06", "left2"], ["07", "right2"]]);
  });

  it("段 4: forecast → warning → forecast of the waiting W in one publish does not promote W (表 §9.1 (h))", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 30), "VXSE45"));
    const flicker = await screen.publish([...screen.eew(live(7, 40, { family: "VXSE45", serial: 2 }), "VXSE45"), ...screen.eew(forecastOf(7, 50, { serial: 3 }), "VXSE45")]);
    expect([cardsOf(flicker).slice(0, 3).map((card) => [card[0], card[1], card[3]]), cardsOf(flicker).some((card) => card[0] === "07")])
      .toEqual([[["01", "A", "right0"], ["02", "B", "right1"], ["03", "C", "right2"]], false]);
  });

  // ヘルツの品質レビュー 3 巡目: 同じ公開の中で、番号を振る差分の位置（r19）。
  it("段 2: live X → X final → Y final → X expiry → X new final in one publish counts X at its first final, and the seventh takes X", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
    const ended = [...screen.eew(finalOf(1, 130)), ...screen.eew(finalOf(2, 140))];
    const renewed = screen.eew(finalOf(1, 250, { serial: 2 }));
    expect(renewed.map((change) => change.after == null ? change.removal : "shown")).toEqual(["ended", "shown"]);
    await screen.publish([...ended, ...renewed]);
    const seventh = await screen.publish(screen.eew(live(7, 255)));
    expect(cardsOf(seventh).map((card) => [card[0], card[3]])).toEqual([["02", "right0"], ["03", "right1"], ["04", "left0"], ["05", "left1"], ["06", "left2"], ["07", "right2"]]);
  });

  it("the waiting order: X closed by final and U-Q, then its U-Q cancel → new Y → X forecast in one publish, and the freed slot goes to X", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, 100 + index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 200), "VXSE45"));
    await screen.publish(screen.eew(forecastFinal(7, 210, 2), "VXSE45"));
    await screen.publish(screen.quake(eewId(7), 220));
    const reopened = [...screen.quake(eewId(7), 225, true), ...screen.eew(forecastOf(8, 230), "VXSE45"), ...screen.eew(forecastOf(7, 240, { serial: 3 }), "VXSE45")];
    expect(reopened[0].subject).toBe(`normal/earthquake/${eewId(7)}`);
    expect((await screen.publish(reopened)).snapshot.current.eew.wire.omitted).toBe(2);
    const freed = await screen.publish(screen.tick(701));
    expect([cardsOf(freed).map((card) => card[0]), freed.snapshot.current.eew.wire.omitted]).toEqual([["02", "03", "04", "05", "06", "07"], 1]);
  });

  it("表 §4.3: a waiting cancel X closed by U-Q drops its small form, and X back alone as a cancel in one publish is one (dot #20)", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(forecastOf(index, 100 + index), "VXSE45"));
    await screen.publish(screen.eew(forecastOf(7, 300), "VXSE45"));
    await screen.publish(screen.eew(cancelOf(7, 310)));
    expect((await screen.publish(screen.quake(eewId(7), 315))).snapshot.current.eew.wire.omitted).toBe(0);
    await screen.publish(screen.quake(eewId(7), 320, true));
    expect(cardsOf(await screen.publish(screen.tick(707)))).toEqual([]);
    const back = [...screen.eew(forecastOf(7, 710, { serial: 2 }), "VXSE45"), ...screen.eew(cancelOf(7, 720, { serial: 10 }))];
    expect(cardsOf(await screen.publish(back))).toEqual([["07", "A", "cancel-one", "right0"]]);
  });
});

describe("P4-EEW-T05・T03 acceptance / P4-EEW-AC05・AC03: r20 の閉じた後に戻った鍵・新しい鍵の段と取消の形", () => {
  // 公開の末尾の不変条件（表 §4.3・§9.1 (g)(h) から言える分）: 表示の対象でない鍵（勝ち手が無い・閉じている）は待ち・札・取消の形・終端の順に残らず、
  // 取消の形があるのは表示中か待ちの取消の鍵だけ。下の試験は公開のたびにこれを確かめる。
  const watched = (screen: EewScreen): EewScreen => ({ ...screen, publish: async (changes) => {
    const result = await screen.publish(changes), eew = result.state.eew!;
    const entries = (key: string) => [...eew.events.get(key) ?? []].flatMap((subject) => eew.entries.get(subject) ?? []);
    const target = (key: string) => entries(key).length !== 0 && !eew.closed.has(key);
    const stray = [...new Set([...eew.waiting.keys(), ...eew.letters.keys(), ...eew.forms.keys(), ...eew.ended.keys()])].filter((key) => !target(key));
    const loose = [...eew.forms.keys()].filter((key) => !(eew.letters.has(key) || eew.waiting.has(key)) || !entries(key).some((entry) => entry.header.cancel != null));
    expect([stray, loose]).toEqual([[], []]);
    return result;
  } });
  const kinds = (changes: readonly RuntimeDisplayChange[]) => changes.map((change) => [change.subject.split("/")[1], change.after == null ? change.removal : "shown"]);

  // ヘルツの品質レビュー 4 巡目: 公開の途中で閉じて末尾で戻った取消のカードは画面から外れていない（表 §4.3、形を解くのは公開の区切り）。
  it("表 §4.3: a cancel card closed by U-Q and back as a cancel in the middle of one publish keeps the form one", async () => {
    const screen = watched(await eewScreen());
    await screen.publish(screen.eew(live(1, 0)));
    expect(cardsOf(await screen.publish(screen.eew(cancelOf(1, 10))))).toEqual([["01", "A", "cancel-one", "right0"]]);
    const two = [["01", "A", "cancel-one", "right0"], ["02", "B", "live", "right1"]];
    expect(cardsOf(await screen.publish(screen.eew(live(2, 20))))).toEqual(two);
    const spike = [...screen.quake(eewId(1), 30), ...screen.quake(eewId(1), 35, true), ...screen.eew(live(1, 40, { serial: 2 })), ...screen.eew(cancelOf(1, 50, { serial: 10 }))];
    expect(kinds(spike)).toEqual([["earthquake", "shown"], ["earthquake", "shown"], ["VXSE43", "shown"], ["VXSE43", "shown"]]);
    expect(cardsOf(await screen.publish(spike))).toEqual(two);
  });

  // r20 問い 1: 閉じていた鍵は戻った時に新しいカードとして数え、閉じる前の終端の順を使わない（表 §4.2 の段 2、§9.1 (g)(h)）。
  it("r20 問い 1: X closed by U-Q and back as a final counts from its return, and the seventh takes the earlier final Y", async () => {
    const paths: readonly (readonly [string, (screen: EewScreen) => Promise<unknown>])[] = [
      ["live and final", async (screen) => {
        await screen.publish(screen.quake(eewId(1), 137, true));
        await screen.publish(screen.eew(finalOf(2, 140)));
        await screen.publish([...screen.eew(live(1, 150, { serial: 2 })), ...screen.eew(finalOf(1, 160, { serial: 3 }))]);
      }],
      ["expiry and new final", async (screen) => {
        await screen.publish(screen.quake(eewId(1), 137, true));
        await screen.publish(screen.eew(finalOf(2, 140)));
        const renewed = screen.eew(finalOf(1, 250, { serial: 2 }));
        expect(kinds(renewed)).toEqual([["VXSE43", "ended"], ["VXSE43", "shown"]]);
        await screen.publish(renewed);
      }],
      ["U-Q cancel, Y final, expiry and new final in one publish", async (screen) => {
        const mixed = [...screen.quake(eewId(1), 137, true), ...screen.eew(finalOf(2, 140)), ...screen.eew(finalOf(1, 250, { serial: 2 }))];
        expect(kinds(mixed)).toEqual([["earthquake", "shown"], ["VXSE43", "shown"], ["VXSE43", "ended"], ["VXSE43", "shown"]]);
        await screen.publish(mixed);
      }],
    ];
    const seen: unknown[] = [];
    for (const [name, path] of paths) {
      const screen = watched(await eewScreen());
      for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
      await screen.publish(screen.eew(finalOf(1, 130)));
      expect(cardsOf(await screen.publish(screen.quake(eewId(1), 135))).map((card) => card[0])).toEqual(["02", "03", "04", "05", "06"]);
      await path(screen);
      seen.push([name, cardsOf(await screen.publish(screen.eew(live(7, 255)))).map((card) => card[0])]);
    }
    expect(seen).toEqual(paths.map(([name]) => [name, ["03", "04", "05", "06", "01", "07"]]));
  });

  // r20 問い 1 の 6 巡目（作者 2026-12-10 15:25〜15:26 の答え「Y を外す (Recommended)」）: 公開の途中だけ閉じた X も戻った後の終端で数え、区切り方によらず Y を外す。
  it("r20 問い 1: X final → U-Q close → its cancel → Y final → X expiry and new final takes Y in all seven ways of splitting the publishes", async () => {
    const steps: Readonly<Record<number, (screen: EewScreen) => readonly RuntimeDisplayChange[]>> = {
      130: (screen) => screen.eew(finalOf(1, 130)), 135: (screen) => screen.quake(eewId(1), 135), 137: (screen) => screen.quake(eewId(1), 137, true),
      140: (screen) => screen.eew(finalOf(2, 140)), 250: (screen) => screen.eew(finalOf(1, 250, { serial: 2 })),
    };
    const splits = [[[130, 135, 137, 140, 250]], [[130], [135], [137], [140], [250]], [[130], [135], [137, 140, 250]], [[130, 135], [137, 140, 250]],
      [[130], [135, 137], [140, 250]], [[130], [135, 137, 140, 250]], [[130], [135, 137, 140], [250]]];
    const seen: unknown[] = [];
    for (const split of splits) {
      const screen = watched(await eewScreen());
      for (const index of [1, 2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
      for (const group of split) await screen.publish(group.flatMap((second) => steps[second](screen)));
      // X の札の位置は区切り方で違ってよい（公開の区切りで閉じていなければ位置を保つ、表 §9.1 (h)）ので、出ている EventID だけを比べる。
      seen.push([split, cardsOf(await screen.publish(screen.eew(live(7, 255)))).map((card) => card[0]).sort()]);
    }
    expect(seen).toEqual(splits.map((split) => [split, ["01", "03", "04", "05", "06", "07"]]));
  });

  // r20 問い 2: 閉じていた鍵が公開の中で警報になったら段 4 を当てる（表 §4.2、閉じる前の種類によらない）。
  it("r20 問い 2: closed W back as a warning takes the slot freed in the same publish over the new forecast Y, whether W's final was a forecast or a warning", async () => {
    const seen: unknown[] = [];
    for (const warned of [false, true]) {
      const screen = watched(await eewScreen());
      await screen.publish(screen.eew(live(1, 0)));
      for (const index of [2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
      await screen.publish(screen.eew(forecastOf(7, 490), "VXSE45"));
      await screen.publish(screen.eew(warned ? finalOf(7, 500, { family: "VXSE45", serial: 2 }) : forecastFinal(7, 500, 2), "VXSE45"));
      expect((await screen.publish(screen.quake(eewId(7), 510))).snapshot.current.eew.wire.omitted).toBe(0);
      const changes = [...screen.quake(eewId(7), 590, true), ...screen.tick(601), ...screen.eew(forecastOf(8, 602), "VXSE45"),
        ...screen.eew(live(7, 605, { family: "VXSE45", serial: 3 }), "VXSE45")];
      expect(kinds(changes)).toEqual([["earthquake", "shown"], ["VXSE43", "expired"], ["VXSE45", "shown"], ["VXSE45", "shown"]]);
      const result = await screen.publish(changes);
      seen.push([warned, cardsOf(result).map((card) => card[0]), result.snapshot.current.eew.wire.omitted]);
    }
    expect(seen).toEqual([false, true].map((warned) => [warned, ["02", "03", "04", "05", "06", "07"], 1]));
  });

  // r20 の 3 問目: 公開の始まりに current が無い鍵も、末尾で警報なら段 4 を当てる（表 §4.2。公開を分けた時と同じ結果）。
  it("r20 問い 3: a new W forecast → A expiry → a new V forecast → W warning in one publish puts W out and V waiting, as when split in two", async () => {
    const seen: unknown[] = [];
    for (const split of [false, true]) {
      const screen = watched(await eewScreen());
      await screen.publish(screen.eew(live(1, 0)));
      for (const index of [2, 3, 4, 5, 6]) await screen.publish(screen.eew(live(index, 100 + index)));
      const first = [...screen.eew(forecastOf(7, 595), "VXSE45"), ...screen.tick(601), ...screen.eew(forecastOf(8, 602), "VXSE45")];
      // 分けた形は 1 回目を公開してから W の警報を受ける（ヘルツ 5 巡目の P3。受けた後の units を 1 回目の公開に見せない）。
      if (split) await screen.publish(first);
      const warning = screen.eew(live(7, 605, { family: "VXSE45", serial: 3 }), "VXSE45");
      expect(kinds([...first, ...warning])).toEqual([["VXSE45", "shown"], ["VXSE43", "expired"], ["VXSE45", "shown"], ["VXSE45", "shown"]]);
      const result = await screen.publish(split ? warning : [...first, ...warning]);
      seen.push([split, cardsOf(result).map((card) => card[0]), result.snapshot.current.eew.wire.omitted]);
    }
    expect(seen).toEqual([false, true].map((split) => [split, ["02", "03", "04", "05", "06", "07"], 1]));
  });
});

describe("P4-EEW-T04・T05 acceptance / P4-EEW-AC04・AC05: ヘルツの総合レビュー 01a25ec6", () => {
  // 鍵の最初の差分は U-Q の差分も数える（表 §4.2 の鍵どうしの順、§9.1 (h)(m) の 8、AC03 (8)）。VXSE62 の subject も運用区分・EventID を持つ。
  it("P4-EEW-T05: with five warnings and one free slot, X's VXSE62 → a new forecast Y → a new forecast X in one publish puts X sixth and Y waiting", async () => {
    const screen = await eewScreen();
    for (const index of [1, 2, 3, 4, 5]) await screen.publish(screen.eew(live(index, 100 + index)));
    const changes = [...screen.quake(eewId(6), 200, false, "VXSE62"), ...screen.eew(forecastOf(7, 205), "VXSE45"), ...screen.eew(forecastOf(6, 210), "VXSE45")];
    expect(changes.map((change) => change.subject.split("/")[1])).toEqual(["VXSE62", "VXSE45", "VXSE45"]);
    const result = await screen.publish(changes);
    expect([cardsOf(result).map((card) => card[0]).sort(), [...result.state.eew!.waiting.keys()].map((key) => key.slice(-2)), result.snapshot.current.eew.wire.omitted])
      .toEqual([["01", "02", "03", "04", "05", "06"], ["07"], 1]);
  });

  // R5（表 §4.1、AC04 (4)）: 取消のカードは R5 で動かさず、通常のカードは取消でない訓練の前に入る。
  it("P4-EEW-T04: with the training T and the training C on the right, C cancelled and then a normal N gives N・C・T", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0, { status: "訓練" })));
    await screen.publish(screen.eew(live(2, 1, { status: "訓練" })));
    await screen.publish(screen.eew(cancelOf(2, 10, { status: "訓練" })));
    const result = await screen.publish(screen.eew(live(3, 20)));
    expect(cardsOf(result).map((card) => [card[0], card[3]]).sort()).toEqual([["01", "right2"], ["02", "right1"], ["03", "right0"]]);
  });
});

// P4-EEW2-T01 受入条件（P4-EEW2-AC01・AC02・AC04 (3)）: 区域の Condition の字、2 件のカードの区域の行、大きい形の取消のカードを 3 枚目で小さい形に。
describe("P4-EEW2-T01 acceptance: the Condition text, the two-card rows and the cancel form at three cards", () => {
  const codes = table.forecastLocalE.map((item) => item.code);
  const condition = (code: string, text: string) => (xml: string) => xml.replace(`<Code>${code}</Code>`, `<Code>${code}</Code>`)
    .replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`), `$1<Condition>${text}</Condition>`);
  const rowsOf = (result: Shown, index = 0) => { const card = result.snapshot.current.eew.wire.cards[index]; return "rows" in card ? card.rows : "top" in card ? card.top ?? [] : []; };

  it("AC01: the Condition is the report's text (77_02_01's 360 and 350), null when absent or blank, and cut at 36 bytes", async () => {
    const plum = await eewScreen();
    const rows = rowsOf(await plum.publish(plum.eew(fixture("77_02_01_260101_VXSE45_PLUM"), "VXSE45")));
    expect([rows.find((row) => row.c === "360")?.cd, rows.find((row) => row.c === "350")?.cd])
      .toEqual([{ text: "ＰＬＵＭ法で推定", cut: false }, { text: "既に主要動到達と推測", cut: false }]);
    const screen = await eewScreen();
    const [none, blank, over, wide] = codes.slice(0, 4);
    // wide は 1 byte の字の後に 3 byte の字を 12 字（37 byte）。36 byte に入らない最後の字を割らずに落とす
    const xml = live(1, 0, { areas: [[none, "4", "4"], [blank, "4", "4"], [over, "4", "4"], [wide, "4", "4"]],
      body: (body) => condition(wide, `x${"震".repeat(12)}`)(condition(over, "x".repeat(WIRE_LIMITS.condition + 1))(condition(blank, "　 ")(body))) });
    const synthetic = rowsOf(await screen.publish(screen.eew(xml)));
    expect([none, blank, over, wide].map((code) => synthetic.find((row) => row.c === code)?.cd))
      .toEqual([null, null, { text: "x".repeat(WIRE_LIMITS.condition), cut: true }, { text: `x${"震".repeat(11)}`, cut: true }]);
  });

  it("AC02: with two cards, top carries up to topRows known rows, heaviest first and in report order on ties; a cancel card (no rows) has an empty top", async () => {
    const levels = ["1", "2", "3", "4", "5-", "5+", "6-", "6+", "7"];
    const areas = codes.slice(0, WIRE_COUNTS.topRows + 1).map((code, i) => [code, levels[i % levels.length], levels[i % levels.length]] as const);
    const screen = await eewScreen();
    const one = await screen.publish(screen.eew(live(1, 0, { areas })));
    expect(rowsOf(one)).toHaveLength(WIRE_COUNTS.topRows + 1);
    await screen.publish(screen.eew(live(2, 1)));
    // 取消のカードは区域の行を持たない（K＝0）
    const two = await screen.publish(screen.eew(cancelOf(2, 2)));
    const want = areas.map((area, i) => ({ code: area[0], rank: levels.indexOf(area[1]), i })).sort((a, b) => b.rank - a.rank || a.i - b.i).slice(0, WIRE_COUNTS.topRows).map((item) => item.code);
    expect(rowsOf(two, 0).map((row) => row.c)).toEqual(want);
    expect(rowsOf(two, 1)).toEqual([]);
  });

  it("AC04 (3) S26: a one-form cancel card stays one with two cards and becomes small at the end of the publish that shows three", async () => {
    const screen = await eewScreen();
    await screen.publish(screen.eew(live(1, 0)));
    expect(cardsOf(await screen.publish(screen.eew(cancelOf(1, 10))))).toEqual([["01", "A", "cancel-one", "right0"]]);
    expect(cardsOf(await screen.publish(screen.eew(live(2, 20))))[0]).toEqual(["01", "A", "cancel-one", "right0"]);
    expect(cardsOf(await screen.publish(screen.eew(live(3, 30))))[0]).toEqual(["01", "A", "cancel-small", "right0"]);
  });
});

// ---- P4-EEW-RETURN-001: 外れた地震と待つ警報をカードに出す（構造的欠陥台帳 206・217）。場面はどれも合成 ----
// 予報・予報の最終報・警報・警報の最終報・取消・震度速報・期限。通し番号、報時刻の秒、版の順。
const fc = (index: number, seconds: number, serial = 1): Scene => (screen) => screen.eew(forecastOf(index, seconds, { serial }), "VXSE45");
const fcFinal = (index: number, seconds: number, serial = 2): Scene => (screen) => screen.eew(forecastFinal(index, seconds, serial), "VXSE45");
const warn = (index: number, seconds: number, serial = 1): Scene => (screen) => screen.eew(live(index, seconds, { family: "VXSE45", serial }), "VXSE45");
const warnFinal = (index: number, seconds: number, serial = 2): Scene => (screen) => screen.eew(finalOf(index, seconds, { family: "VXSE45", serial }), "VXSE45");
const cancelled = (index: number, seconds: number): Scene => (screen) => screen.eew(cancelOf(index, seconds));
const closing = (index: number, seconds: number): Scene => (screen) => screen.quake(eewId(index), seconds, false, "VXSE51");
const expiring = (seconds: number): Scene => (screen) => screen.tick(seconds);
// 1 枚を「地震 札 段 報の別」の字にし、カード・ほか N 件・消えたカードの件数を並べる。
type Board = readonly [cards: readonly string[], omitted: number, removals: number];
const boardOf = (result: Shown): Board => [result.snapshot.current.eew.wire.cards.map((card) => [card.eventId.slice(-1), card.letter, `${card.slot.column}${card.slot.row}`,
  card.cancel != null ? "cancel" : `${card.warning ? "warning" : "forecast"}${card.final ? "-final" : ""}`].join(" ")).sort(), result.snapshot.current.eew.wire.omitted, removalCount(result)];
type ReturnRow = readonly [name: string, setup: readonly Scene[], steps: readonly (readonly [Scene, Board])[]];
async function follow(setup: readonly Scene[], steps: ReturnRow[2]): Promise<void> {
  const screen = await eewScreen();
  for (const scene of setup) await screen.publish(scene(screen));
  for (const [scene, expected] of steps) expect(boardOf(await screen.publish(scene(screen)))).toEqual(expected);
}
// AC01 の場面の 09:00:06: 予報の最終報の 1 が 7 の予報で外れ、最終報の 2 が残る。
const pushedOut: readonly Scene[] = [fc(1, 0), fc(2, 1), fc(3, 2), fc(4, 2), fc(5, 3), fc(6, 3), fcFinal(1, 4), fcFinal(2, 5), fc(7, 6)];
const LEFT = ["4 D left0 forecast", "5 E left1 forecast", "6 F left2 forecast"] as const;

describe("P4-ER-T01 regression / P4-ER-AC02・AC03: a report taken off its card comes back as a warning", () => {
  const scene1: ReturnRow[2][number] = [warn(1, 10, 4), [["1 B right2 warning", "3 C right0 forecast", ...LEFT, "7 A right1 forecast"], 1, 0]];
  it.each<ReturnRow>([
    ["場面 1: takes the final card, and the removals grow only when that quake closes", pushedOut,
      [scene1, [closing(2, 35), [["1 B right2 warning", "3 C right0 forecast", ...LEFT, "7 A right1 forecast"], 0, 1]]]],
    ["場面 2: takes the cancel card before the final card", [...pushedOut, cancelled(3, 7)],
      [[warn(1, 10, 4), [["1 C right2 warning", "2 B right0 forecast-final", ...LEFT, "7 A right1 forecast"], 1, 0]]]],
    ["場面 3: the final taken off for it comes back too, and the oldest forecast 3 waits for the next free slot", pushedOut, [scene1,
      [warn(2, 12, 3), [["1 B right1 warning", "2 C right2 warning", ...LEFT, "7 A right0 forecast"], 1, 0]],
      [fcFinal(4, 20), [["1 B right1 warning", "2 C right2 warning", "4 D left0 forecast-final", LEFT[1], LEFT[2], "7 A right0 forecast"], 1, 0]],
      [closing(4, 30), [["1 B right1 warning", "2 C right2 warning", "3 D left2 forecast", "5 E left0 forecast", "6 F left1 forecast", "7 A right0 forecast"], 0, 1]]]],
    ["場面 8: a waiting forecast that turns into a warning takes the final card, not the oldest forecast",
      [fc(1, 0), fc(2, 1), fc(3, 2), fc(4, 2), fc(5, 3), fc(6, 3), fc(7, 6), fcFinal(2, 8)],
      [[warn(7, 10, 2), [["1 A right0 forecast", "3 C right1 forecast", ...LEFT, "7 B right2 warning"], 1, 0]]]],
    ["a warning final taken off comes back as a continuing warning",
      [warn(1, 0), fc(2, 1), fc(3, 2), fc(4, 2), fc(5, 3), fc(6, 3), warnFinal(1, 4), fc(7, 6)],
      [[warn(1, 10, 3), [["1 B right2 warning", "3 C right0 forecast", ...LEFT, "7 A right1 forecast"], 1, 0]]]],
    ["AC03: a forecast final taken off turns into a VXSE43 warning final, and the forecast 6 waits",
      [fc(1, 0), warn(2, 1), warn(3, 1), warn(4, 2), warn(5, 2), fc(6, 3), fcFinal(1, 4), warn(7, 6)],
      [[(screen) => screen.eew(finalOf(1, 10, { serial: 3 })), [["1 F left2 warning-final", "2 B right0 warning", "3 C right1 warning", "4 D left0 warning", "5 E left1 warning", "7 A right2 warning"], 1, 0]],
        [closing(1, 20), [["2 B right0 warning", "3 C right1 warning", "4 D left0 warning", "5 E left1 warning", "6 F left2 forecast", "7 A right2 warning"], 0, 1]]]],
    ["a training report taken off does not come back", [(screen) => screen.eew(live(1, 0, { status: "訓練" })), fc(2, 1), fc(3, 2), fc(4, 2), fc(5, 3), fc(6, 3), fc(7, 6)],
      [[(screen) => screen.eew(live(1, 10, { status: "訓練", serial: 2 })), [["2 B right0 forecast", "3 C right1 forecast", ...LEFT, "7 A right2 forecast"], 1, 0]]]],
  ])("%s", async (_name, setup, steps) => follow(setup, steps));
});

describe("P4-ER-T02 acceptance / P4-ER-AC01・AC02: a report taken off its card comes back as a forecast", () => {
  // 1 が外れて、2〜7 が続いている警報。
  const allWarnings = (second: number): readonly Scene[] => [warn(2, 0), warn(3, second), warn(4, 100), warn(5, 100), warn(6, 100), fc(1, 100), fcFinal(1, 101), warn(7, 102)];
  const six = ["2 A right0 warning", "3 B right1 warning", "4 C right2 warning", "5 D left0 warning", "6 E left1 warning", "7 F left2 warning"];
  it.each<ReturnRow>([
    ["waits while the final card 2 stays, and comes out when 2 closes", pushedOut,
      [[fc(1, 10, 3), [["2 B right0 forecast-final", "3 C right1 forecast", ...LEFT, "7 A right2 forecast"], 1, 0]],
        [closing(2, 35), [["1 B right2 forecast", "3 C right0 forecast", ...LEFT, "7 A right1 forecast"], 0, 1]]]],
    ["comes out at once with five cards", [...pushedOut, closing(2, 8)],
      [[fc(1, 10, 3), [["1 B right2 forecast", "3 C right0 forecast", ...LEFT, "7 A right1 forecast"], 0, 1]]]],
    ["comes out after the waiting warning 8 when two cards expire", [...allWarnings(0), warn(8, 103)],
      [[fc(1, 110, 3), [six, 2, 0]],
        [expiring(601), [["1 B right2 forecast", "4 C right0 warning", "5 D left0 warning", "6 E left1 warning", "7 F left2 warning", "8 A right1 warning"], 0, 2]]]],
    ["waits as a warning behind six warnings, and as a cancel comes out after the later warning 8", allWarnings(50),
      [[warn(1, 110, 3), [six, 1, 0]], [warn(8, 111), [six, 2, 0]], [cancelled(1, 120), [six, 2, 0]],
        [expiring(601), [["3 B right0 warning", "4 C right1 warning", "5 D left0 warning", "6 E left1 warning", "7 F left2 warning", "8 A right2 warning"], 1, 1]],
        [expiring(651), [["1 B right2 cancel", "4 C right0 warning", "5 D left0 warning", "6 E left1 warning", "7 F left2 warning", "8 A right1 warning"], 0, 2]]]],
  ])("%s", async (_name, setup, steps) => follow(setup, steps));
});

describe("P4-ER-T03 regression / P4-ER-AC02・AC01: a waiting warning takes the slot of a card that is no longer a continuing warning", () => {
  // 1〜6 が続いている警報で、7 の警報が待つ。first・second は 1・2 の報時刻（期限で消す行だけ早くする）。
  const waiting = (first: number, second: number): readonly Scene[] => [warn(1, first), warn(2, second), warn(3, 100), warn(4, 100), warn(5, 100), warn(6, 100), warn(7, 110)];
  const rest = ["2 B right0 warning", "3 C right1 warning", "4 D left0 warning", "5 E left1 warning", "6 F left2 warning"];
  const swapped = [...rest, "7 A right2 warning"];
  it.each<ReturnRow>([
    ["場面 4: 1 is cancelled, its cancel card never shows, not even at the next free slot", waiting(100, 0),
      [[cancelled(1, 130), [swapped, 1, 0]], [expiring(601), [["3 C right0 warning", "4 D left0 warning", "5 E left1 warning", "6 F left2 warning", "7 A right1 warning"], 1, 1]]]],
    ["場面 5: 1 turns final, and a new forecast after it changes no card", waiting(100, 100), [[warnFinal(1, 111), [swapped, 1, 0]], [fc(8, 112), [swapped, 2, 0]]]],
    // screen.eew は受信の前に期限を回収し、同じ公開に並べる。
    ["場面 6: 1 expires as the new forecast 8 arrives in one publish", waiting(0, 100), [[fc(8, 602), [swapped, 1, 1]]]],
    ["場面 7: 1 falls to a forecast", waiting(100, 100), [[fc(1, 120, 2), [swapped, 1, 0]]]],
    ["the warnings 7 and 8 wait, and 7 comes out first", [...waiting(100, 100), warn(8, 111)], [[warnFinal(1, 120), [swapped, 2, 0]]]],
    ["the warnings 7 and 8 wait, 7 is cancelled, and 8 comes out while 7 waits for the next free slot (the expiries of 1 and 2 are listed)", [...waiting(100, 0), warn(8, 111), cancelled(7, 115)],
      [[warnFinal(1, 120), [[...rest, "8 A right2 warning"], 2, 0]],
        [expiring(601), [["3 C right0 warning", "4 D left0 warning", "5 E left1 warning", "6 F left2 warning", "7 B right2 cancel", "8 A right1 warning"], 0, 2]]]],
  ])("%s", async (_name, setup, steps) => follow(setup, steps));
});

// setup を 1 手ずつ公開した後、orders のそれぞれを 1 回の公開で流し、出ている地震と待つ地震の番号を見る。
async function settle(setup: readonly Scene[], orders: readonly (readonly Scene[])[], shown: string, waiting: string, home?: string): Promise<void> {
  const ids = (keys: Iterable<string>) => [...keys].map((key) => key.slice(-1)).sort().join("");
  for (const order of orders) {
    const screen = await eewScreen(home);
    for (const scene of setup) await screen.publish(scene(screen));
    const eew = (await screen.publish(order.flatMap((scene) => scene(screen)))).state.eew!;
    expect([ids(eew.shown), ids(eew.waiting.keys())]).toEqual([shown, waiting]);
  }
}
describe("P4-ER-T04 contractBoundary / P4-ER-AC04・AC03: several reports in one publish", () => {
  const forecasts = [fc(1, 0), fc(2, 1), fc(3, 2), fc(4, 2), fc(5, 3), fc(6, 3)];
  it.each<readonly [name: string, setup: readonly Scene[], orders: readonly (readonly Scene[])[], shown: string, waiting: string]>([
    ["例 1: 2 closes and 1 comes back as a warning, 3 stays final", [...pushedOut, fcFinal(3, 7)], [[warn(1, 10, 3), closing(2, 10)], [closing(2, 10), warn(1, 10, 3)]], "134567", ""],
    ["例 2: the new warning 8 takes the final 2, 1 takes the oldest forecast 3", pushedOut,
      [[fc(1, 10, 3), warn(8, 11), warn(1, 12, 4)], [warn(8, 11), fc(1, 11, 3), warn(1, 12, 4)], [fc(1, 10, 3), warn(1, 11, 4), warn(8, 12)]], "145678", "3"],
    ["例 2 without a forecast card: 1 waits", [fc(1, 0), fc(2, 1), warn(3, 2), warn(4, 2), warn(5, 3), warn(6, 3), fcFinal(1, 4), fcFinal(2, 5), warn(7, 6)],
      [[fc(1, 10, 3), warn(8, 11), warn(1, 12, 4)], [fc(1, 10, 3), warn(1, 11, 4), warn(8, 12)]], "345678", "1"],
    ["例 3: the waiting warning 7 takes the slot of the cancelled 1, the warning final 9 waits", [fc(9, 0), ...[1, 2, 3, 4, 5].map((index) => warn(index, 1)), fcFinal(9, 2), warn(6, 3), warn(7, 4)],
      [[cancelled(1, 10), warnFinal(9, 11, 3)], [warnFinal(9, 11, 3), cancelled(1, 12)]], "234567", "9"],
    ["例 4: the warning final 8 takes the slot of 2, the final 3 stays, the forecast 1 waits", [...forecasts, fcFinal(1, 4), fc(7, 5), fc(8, 6), fcFinal(2, 7), fcFinal(3, 8)],
      [[closing(2, 10), fc(1, 11, 3), warnFinal(8, 12)], [warnFinal(8, 12), fc(1, 13, 3), closing(2, 14)]], "345678", "1"],
    ["AC04 (4): the new 8 is a warning only in the middle of the publish and does not take the slot of the new final 9", [fc(1, 0), ...[2, 3, 4, 5, 6].map((index) => fc(index, 500)), fc(7, 501)],
      [[fc(8, 590), expiring(601), fcFinal(9, 602, 1), warn(8, 603, 2), fc(8, 604, 3)]], "234569", "78"],
    ["P4-EHR-AC04 (2): the new 7, a warning cancelled in the same publish, takes no forecast", forecasts, [[warn(7, 10), cancelled(7, 11)]], "123456", "7"],
    ["two waiting forecasts turned warning finals do not take each other's slot", [...forecasts, fc(7, 5), fc(8, 6)],
      [[warnFinal(7, 10), warnFinal(8, 11)], [warnFinal(8, 11), warnFinal(7, 12)]], "345678", "12"],
  ])("%s", async (_name, setup, orders, shown, waiting) => settle(setup, orders, shown, waiting));

  it.each<readonly [name: string, scenes: readonly Scene[]]>([
    ["one of six warnings gets an update", [...[1, 2, 3, 4, 5, 6, 7].map((index) => warn(index, index)), warn(3, 20, 2)]],
    ["a final card turns into a warning final", [...forecasts, fc(7, 4), fcFinal(2, 5), warnFinal(2, 6, 3)]],
    ["a final taken off its card closes", [...forecasts, fcFinal(1, 4), ...[2, 3, 4, 5, 6].map((index) => warn(index, 5, 2)), warn(7, 6), warn(8, 7), closing(1, 20)]],
  ])("reads no waiting entry while a report waits behind six cards: %s", async (_name, scenes) => {
    const result = await play(scenes, true);
    expect([result.state.eew?.costs.waitReads, result.snapshot.current.eew.wire.omitted]).toEqual([0, 1]);
  });
});

// P4-NC-T10 契約境界（P4-NC-AC07 (1)）: 使えない・隔離中の出口は、画面の値にそのまま出る（隔離中を使用可と出さない）。
it("P4-NC-T10 contractBoundary / AC07 (1): an unavailable and an isolated channel reach the new wire as they are", async () => {
  const { input, old } = await baseInput();
  const shown = projected(projectDisplayWire({ projection: { ...input, channelProbeComplete: true, notificationChannels: {
    desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "isolated", attemptId: "a", sinceMonotonicMs: 0, reason: "stopUnconfirmed" } } },
  views: input, confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses }, null));
  expect(shown.snapshot.channels).toEqual({ desktop: "unavailable", sound: "isolated" });
});

// P4-SN-T03 契約境界（P4-SN-AC01 (1)〜(3)）: host の値だけが変わった時の公開。
it("P4-SN-T03 contractBoundary / AC01: each host value alone publishes once, the same values in another object do not, and no host gives the empty form", async () => {
  const { input, old } = await baseInput();
  let state: DisplayWireState | null = null;
  const step = (host?: DisplayHostView): DisplayHostView | "unchanged" => {
    const result = projectDisplayWire({ projection: { ...input, displayChanges: [] }, views: input, confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses, host }, state);
    state = result.state;
    if (result.kind !== "projected") return "unchanged";
    expect(result.urgent).toBe(false); // P4-ECM-AC02 (3): host の値だけの変化は、すぐの公開にしない
    return result.snapshot.host;
  };
  const none: DisplayHostView = { failure: null, lostFrameAt: null, faults: [] };
  expect([step(), step(structuredClone(none))]).toEqual([none, "unchanged"]);
  // 停止した時刻の付いた host の object を渡しても、時刻は載らない。
  const stopped = { place: "urgent", kind: "stopped", fromWallMs: 5 } as const, silent = { place: "seismic", kind: "unresponsive" } as const;
  const { fromWallMs: _at, ...sent } = stopped;
  for (const [name, host, published] of [
    ["1 度も繋がっていない時の理由", { ...none, failure: "network" }, true], ["別の理由", { ...none, failure: "capacity" }, true],
    ["失った時刻", { ...none, failure: "network", lostFrameAt: 1 }, true], ["次に失った時刻", { ...none, failure: "network", lostFrameAt: 2 }, true],
    ["画面が読まない理由", { ...none, failure: "dmdata", lostFrameAt: 2 }, false], ["断られた", { ...none, failure: "authRejected", lostFrameAt: 2 }, true],
    ["断られた後の retry が回線の失敗で終わる", { ...none, failure: "network", lostFrameAt: 2 }, true],
    ["処理が止まる", { failure: "network", lostFrameAt: 2, faults: [stopped] }, true], ["別の処理が応答しない", { failure: "network", lostFrameAt: 2, faults: [stopped, silent] }, true],
    ["応答しない処理が止まる", { failure: "network", lostFrameAt: 2, faults: [stopped, { ...silent, kind: "stopped" }] }, true], ["1 つ減る", { failure: "network", lostFrameAt: 2, faults: [stopped] }, true],
    ["場所だけが替わる", { failure: "network", lostFrameAt: 2, faults: [{ place: "seismic", kind: "stopped" }] }, true],
    // P4-ECM-T03 契約境界（P4-ECM-AC02 (1)(5)）: 時計の欄だけが現れる・無くなる
    ["時計が合わなくなる", { failure: "network", lostFrameAt: 2, faults: [{ place: "seismic", kind: "stopped" }], clock: "unverified" }, true],
    ["時計を確かめ終える", { failure: "network", lostFrameAt: 2, faults: [{ place: "seismic", kind: "stopped" }] }, true],
  ] as const) {
    const want = { ...host, faults: host.faults.map((fault) => (fault === stopped ? sent : fault)) };
    expect([name, step(host), step(structuredClone(host))]).toEqual([name, published ? want : "unchanged", "unchanged"]);
  }
});

// P4-RGN-T03 契約境界（P4-RGN-AC04 (1)(3)）: 設定した地域の番号は host の欄 home にそのまま載り、公開のきっかけにならない。
it("P4-RGN-T03 contractBoundary / AC04: home goes out as given, is absent when not given, and never publishes again by itself", async () => {
  const { input, old } = await baseInput();
  const none: DisplayHostView = { failure: null, lostFrameAt: null, faults: [] }, yokosuka = { pref: "14", city: "1420100", weather: "1420100", eew: "360", tsunami: ["312", "330"] };
  for (const home of [yokosuka, { ...yokosuka, weather: null }, "notFound" as const, undefined]) {
    const step = (state: DisplayWireState | null) => projectDisplayWire({ projection: { ...input, displayChanges: [] }, views: input, confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses, host: { ...none, home: structuredClone(home) } }, state);
    const first = projected(step(null));
    expect(first.snapshot.host).toStrictEqual(home == null ? none : { ...none, home });
    expect(step(first.state).kind).toBe("unchanged");
  }
});

// P4-EHR-T01 受入条件（P4-EHR-AC03）: 2 枚以上の時だけ、設定した地域の行が欄 home で届く。期待は 77_01_26 の電文の値。
it("P4-EHR-T01 acceptance / AC03: a card among two or more carries the home area row, whatever its rank, and nothing else changes", async () => {
  const { input } = await baseInput(), host: DisplayHostView = { failure: null, lostFrameAt: null, faults: [] };
  const cards = (count: number, code: string | null, cancel = false) => {
    const home: DisplayHostView["home"] = code == null ? undefined : code === "notFound" ? code : { pref: "46", city: "4621500", weather: null, eew: code, tsunami: [] };
    let eew = emptyEew(), state: DisplayWireState | null = null;
    const others = Array.from({ length: count - 1 }, (_, index) => eewXml({ eventId: eewId(index + 1), at: AT, areas: [["622", "3", "3"]] }));
    for (const xmls of [[], [fixture("77_01_26_240613_VXSE45"), ...others], ...(cancel ? [[eewXml({ eventId: "20240417231454", at: AT, serial: 99, cancel: true })]] : [])]) {
      const displayChanges: RuntimeDisplayChange[] = [];
      for (const [index, xml] of xmls.entries()) { const step = eewStep(eew, xml, index === 0 ? "VXSE45" : "VXSE43"); eew = step.state; displayChanges.push(...step.displayChanges); }
      state = projectDisplayWire({ projection: { ...input, displayChanges }, views: { ...input, eew: toEewView(eew) }, confirmation: input.confirmation, notices: [], removalLoss: quietLosses, host: { ...host, ...(home == null ? {} : { home }) } }, state).state;
    }
    return state!.snapshot!.current.eew.wire.cards;
  };
  const json = (value: unknown) => JSON.stringify(value, (key, item: unknown) => (key === "ref" ? undefined : item)); // ref は電文を読んだ回数で替わる
  for (const [code, f, at] of [["770", 4, "2024-04-17T23:15:45+09:00"], ["731", 3, "2024-04-17T23:15:44+09:00"]] as const) for (const count of [2, 3]) {
    const [card, ...rest] = cards(count, code), [single] = cards(1, null);
    if (!("mini" in card) || !("rows" in single)) throw new Error("mini");
    const { home, ...others } = card;
    expect(home).toMatchObject({ c: code, f, t: 4, cd: null, ks: 0, at });
    expect(single.rows.find((row) => row.c === code)).toEqual(home);
    expect(card.top?.some((row) => row.c === code) ?? false).toBe(false);
    expect(json([others, ...rest])).toBe(json(cards(count, null)));
  }
  // 1 枚の形・表に無い設定・一覧に無い番号・取消のカードは、設定が無い時と同じ字
  for (const [count, code, cancel] of [[1, "770", false], [2, "notFound", false], [2, "100", false], [2, "770", true]] as const) expect(json(cards(count, code, cancel))).toBe(json(cards(count, null, cancel)));
});

// 津波の観測の見出し（P4-TSUNAMI-OBSERVATION-001）。1 つの射影の state に 1 通ずつ届けて、公開された津波の値を返す。
function tsunamiFeed() {
  let unit = emptyTsunami(), state: DisplayWireState | null = null;
  return { unit: () => unit, state: () => state, send: async (material: ReturnType<typeof decodeXml>, seconds?: number) => {
    const step = receiveTsunami(unit, material, clock(seconds == null ? Date.parse(material.reportDateTimeRaw) + 60_000 : Date.parse(at(seconds))));
    const result = await wire({ tsunami: step.state }, step.displayChanges, state);
    unit = step.state;
    state = result.state;
    return { step, counts: result.counts.tsunami, wire: result.state.snapshot!.current.tsunami.wire };
  } };
}
const withoutRef = (wire: TsunamiWire) => wire.observations.map(({ ref: _ref, ...head }) => head);
const kept = (text: string): DisplayCutText => ({ text, cut: false });
const heightOf = (v: string, desc: string | null): DisplayValueText => ({ v, desc, cut: false });
const huge = (c: string, raw: string, cond: string | null): TsunamiEstimationRow => ({ c, first: { raw, cond: kept("早いところでは既に津波到達と推定") }, h: heightOf("NaN", "巨大"), hCond: kept("不明"),
  cond: cond == null ? null : kept(cond) });

// 受入条件 P4-TSO-AC01 (1)(2)(4)・AC02 (4)・AC03 (4)(5)・AC04 (1)(6)。期待は電文の字。
describe("P4-TSO-T01 acceptance: the observation headings carry the highest station and the coastal estimations", () => {
  it("replaces the heading at each report, keeps the offshore one beside the coastal one, restores both, and keeps a training one off the paints", async () => {
    const feed = tsunamiFeed(), common = { eventId: "20110311144640", operation: "normal", unread: false, marks: [], unknownAreas: 0 };
    const first = await feed.send(decodeTsunami("61_11_01_250206_VTSE52", "VTSE52"));
    expect(withoutRef(first.wire)).toEqual([{ ...common, family: "VTSE52", reportTime: "2011-03-11T14:50:00+09:00", stations: 3, top: null,
      estimations: [huge("210", "2011-03-11T14:55:00+09:00", "重要")] }]);
    const second = await feed.send(decodeTsunami("61_11_02_250206_VTSE52", "VTSE52"));
    const offshore = { ...common, family: "VTSE52", reportTime: "2011-03-11T14:55:00+09:00", stations: 4,
      top: { name: kept("青森八戸沖"), h: heightOf("1.0", "１．０ｍ"), hCond: null, cond: kept("重要"), at: "2011-03-11T14:52:00+09:00" },
      estimations: [huge("201", "2011-03-11T14:56:00+09:00", "重要"), huge("210", "2011-03-11T14:55:00+09:00", null)] };
    expect(withoutRef(second.wire)).toEqual([offshore]);
    const third = await feed.send(decodeTsunami("32-39_11_10_250206_VTSE51", "VTSE51"));
    const both = [{ ...common, family: "VTSE51", reportTime: "2011-03-11T15:01:00+09:00", stations: 5,
      top: { name: kept("釜石"), h: heightOf("3.2", "３．２ｍ"), hCond: kept("上昇中"), cond: kept("重要"), at: "2011-03-11T14:56:00+09:00" }, estimations: [] }, offshore];
    expect([withoutRef(third.wire), third.wire.omittedObservations]).toEqual([both, 0]);
    // 推定の高さ（巨大）は予報区ごとの観測の最大に入らない。
    expect(third.wire.composites[0].observed).toEqual([["210", heightOf("3.2", "３．２ｍ")]]);
    const decoded = tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(feed.unit()))));
    if (decoded.kind !== "restored") throw new Error("restore");
    const back = reduceTsunamiUnit(emptyTsunami(), { kind: "restore", persisted: tsunamiUnitCodec.encode(decoded.state), clock: clock(Date.parse("2011-03-11T15:03:00+09:00")) });
    expect(withoutRef(projected(await wire({ tsunami: back.state }, back.displayChanges, null)).snapshot.current.tsunami.wire)).toEqual(both);

    const drill = await tsunamiFeed().send(decodeTsunami("32-39_12_05_250206_VTSE52", "VTSE52"));
    expect(withoutRef(drill.wire)).toEqual([{ ...common, eventId: "20160901071000", operation: "training", family: "VTSE52", reportTime: "2016-09-01T07:15:00+09:00", stations: 8,
      top: { name: kept("三重尾鷲沖"), h: heightOf("2.0", "２．０ｍ"), hCond: null, cond: kept("重要"), at: "2016-09-01T07:15:00+09:00" },
      estimations: [["380", "17"], ["400", "14"], ["530", "15"], ["580", "21"], ["610", "20"]].map(([code, minute]) => huge(code, `2016-09-01T07:${minute}:00+09:00`, "重要")) }]);
    expect(drill.wire.composites).toEqual([{ forecast: [], observed: [] }]);
  });
});

// 契約境界 P4-TSO-AC02 (1)(3)・AC03 (1)(3)・AC05 (3)。高さの字は 2024-01-01 の実配信と同じ書き方。
describe("P4-TSO-T02 contractBoundary: choosing the highest station and the missing values", () => {
  it("takes the larger number, then 以上 or 超, then the earlier station, and keeps the words of the telegram", async () => {
    type Point = Readonly<{ name?: string; height?: string; condition?: string; attributes?: string }>;
    const headOf = async (points: readonly Point[], family: "VTSE51" | "VTSE52" = "VTSE51", edit = (xml: string) => xml) => {
      const attributes = points.flatMap((point) => point.height == null ? [] : [point.attributes ?? ""]);
      const xml = edit(observation({ family, at: AT, serial: 1, stations: points.map((point, index) => ({ code: `2100${index + 1}`, name: point.name, height: point.height, condition: point.condition ?? "" })) })
        .replace(/unit="m">/g, () => `unit="m" ${attributes.shift()}>`));
      return (await tsunamiFeed().send(decodeXml(xml, family))).wire.observations[0];
    };
    const described = (name: string, height: string, words: string): Point => ({ name, height, attributes: `description="${words}"` });
    const bothWays = async (left: Point, right: Point) => [(await headOf([left, right])).top, (await headOf([right, left])).top].map((top) => [top?.name.text, top?.h]);
    // (a) 「観測中」「微弱」の地点は数えるが選ばない。
    expect(await headOf([{ name: "観測中の点", condition: "観測中" }, described("金沢", "0.9", "０．９ｍ"), described("輪島港", "1.2", "１．２ｍ以上"), { name: "微弱の点", condition: "微弱" }]))
      .toMatchObject({ stations: 4, unread: false, top: { name: kept("輪島港"), h: heightOf("1.2", "１．２ｍ以上"), hCond: null, cond: null, at: null } });
    // (b) 同じ数なら「以上」「超」の付く方。並びによらない。
    for (const words of ["１．２ｍ以上", "１．２ｍ超"])
      expect(await bothWays(described("付かない点", "1.2", "１．２ｍ"), described("付く点", "1.2", words))).toEqual([["付く点", heightOf("1.2", words)], ["付く点", heightOf("1.2", words)]]);
    // (c) それも同じなら並びが先の方で、字の順ではない。
    expect(await bothWays(described("い", "0.50", "０．５０ｍ"), described("あ", "0.5", "０．５ｍ"))).toEqual([["い", heightOf("0.50", "０．５０ｍ")], ["あ", heightOf("0.5", "０．５ｍ")]]);
    // 予報区の番号が表に無い海岸の観測点も選ぶ相手に入る。
    expect(await headOf([described("番号の在る点", "1.0", "１．０ｍ"), described("表に無い点", "3.0", "３．０ｍ")], "VTSE51", (xml) =>
      xml.replace("</Station><Station>", "</Station></Item><Item><Area><Name>表に無い区</Name><Code>999</Code></Area><Station>"))).toMatchObject({ stations: 2, top: { name: kept("表に無い点") } });
    // (d) 数にならない高さは、どの数よりも下。
    const nan: Point = { name: "数でない点", height: "NaN", attributes: 'condition="不明"' };
    expect(await bothWays(nan, described("低い点", "0.1", "０．１ｍ"))).toEqual([["低い点", heightOf("0.1", "０．１ｍ")], ["低い点", heightOf("0.1", "０．１ｍ")]]);
    expect((await headOf([nan])).top).toEqual({ name: kept("数でない点"), h: heightOf("NaN", null), hCond: kept("不明"), cond: null, at: null });
    // (e) 高さの値が 1 つも無い。
    expect(await headOf([{ condition: "観測中" }, { condition: "微弱" }])).toMatchObject({ top: null, stations: 2 });
    // (f) 送る字が上限で切れても、切る前の数と説明の字で選ぶ。
    const zeros = "0".repeat(WIRE_LIMITS.valueRaw), long = "約".repeat(WIRE_LIMITS.description / 3);
    expect((await headOf([{ name: "一", height: `${zeros}1` }, { name: "三", height: `${zeros}3` }])).top).toMatchObject({ name: kept("三"), h: { v: zeros, desc: null, cut: true } });
    expect((await headOf([described("切れない点", "1.2", "１．２ｍ"), described("切れる点", "1.2", `${long}以上`)])).top).toMatchObject({ name: kept("切れる点"), h: { v: "1.2", desc: long, cut: true } });
    // (g) 高さの読めない地点。
    expect(await headOf([described("読める点", "0.5", "０．５ｍ"), { name: "読めない点", height: "高さ" }])).toMatchObject({ stations: 2, unread: true, top: { name: kept("読める点") } });
    // (h) 空の字。名前だけは空の字のまま。
    expect((await headOf([{ name: "", height: "0.5", condition: "", attributes: 'condition="" description="０．５ｍ"' }, described("低い点", "0.2", "０．２ｍ")])).top)
      .toEqual({ name: kept(""), h: heightOf("0.5", "０．５ｍ"), hCond: null, cond: null, at: null });
    // (i) 沿岸の推定。
    const item = (code: string, max: string, first = "") => `<Item><Area><Name>区${code}</Name><Code>${code}</Code></Area>${first}<MaxHeight>${max}</MaxHeight></Item>`;
    const height = (value: string, attributes: string) => `<jmx_eb:TsunamiHeight type="津波の高さ" unit="m" ${attributes}>${value}</jmx_eb:TsunamiHeight>`;
    const none = { raw: null, cond: null }, estimated = (...items: readonly string[]) => (xml: string) => xml.replace("</Observation>", () => `</Observation><Estimation>${items.join("")}</Estimation>`);
    expect(await headOf([{ condition: "観測中" }], "VTSE52", estimated(item("999", "<Condition>推定中</Condition>"), item("210", "<Condition>推定中</Condition>"),
      item("201", height("1.2", 'condition="1.2m以上"')), item("220", height("NaN", 'condition="不明" description="巨大"'))))).toMatchObject({ unknownAreas: 1, unread: false, estimations: [
      { c: "210", first: none, h: null, hCond: null, cond: kept("推定中") }, { c: "201", first: none, h: heightOf("1.2", null), hCond: kept("1.2m以上"), cond: null },
      { c: "220", first: none, h: heightOf("NaN", "巨大"), hCond: kept("不明"), cond: null }] });
    // 数の字も説明の字も空の高さは、condition が付いていても「高さが無い」。説明の字だけの高さは残る。
    const blank: Point = { height: "", attributes: 'condition="不明"' };
    expect(await headOf([blank], "VTSE52", estimated(item("210", height("", 'condition="不明"')), item("220", height("", 'condition="不明" description="巨大"'))))).toMatchObject({ stations: 1, top: null,
      estimations: [{ c: "210", h: null, hCond: kept("不明") }, { c: "220", h: heightOf("", "巨大"), hCond: kept("不明") }] });
    expect((await headOf([blank, nan])).top?.name).toEqual(kept("数でない点"));
    // 観測点と推定の行の、名前・状態の字・時刻の上限。字は切り、時刻は null にする。
    const over = (limit: number) => "字".repeat(limit / 3 + 1), short = (limit: number): DisplayCutText => ({ text: "字".repeat(limit / 3), cut: true });
    const words = over(WIRE_LIMITS.firstWave), time = `${AT}${"0".repeat(WIRE_LIMITS.time)}`, state = short(WIRE_LIMITS.firstWave), max = `<Condition>${words}</Condition>`;
    expect(await headOf([{ name: over(WIRE_LIMITS.unkeyedName), height: "0.5", condition: words, attributes: `condition="${words}"` }], "VTSE52", (xml) =>
      estimated(item("210", max + height("0.5", `condition="${words}"`), `<FirstHeight><ArrivalTime>${time}</ArrivalTime>${max}</FirstHeight>`))(xml.replace("<MaxHeight>", `<MaxHeight><DateTime>${time}</DateTime>`))))
      .toMatchObject({ unread: false, top: { name: short(WIRE_LIMITS.unkeyedName), h: heightOf("0.5", null), hCond: state, cond: state, at: null },
        estimations: [{ c: "210", first: { raw: null, cond: state }, h: heightOf("0.5", null), hCond: state, cond: state }] });
  });
});

// 契約境界 P4-TSO-AC04 (1)(2)(3)・AC05 (1)(5)（合成）。
describe("P4-TSO-T03 contractBoundary: when a heading leaves, which ones are kept, and the work per update", () => {
  const minute = (value: number) => at(value * 60);
  const seen = (options: Partial<Parameters<typeof observation>[0]> & Readonly<{ height?: string }>, time: number, serial = 1) =>
    decodeXml(observation({ at: minute(time), serial, stations: [{ code: "21001", height: options.height ?? "1.0" }], ...options }), options.family ?? "VTSE51");
  const warned = (eventId: string, kind: string, time: number, infoType: "発表" | "訂正" | "取消" = "発表", sentAt = time) =>
    decodeXml(vtse41({ eventId, at: minute(time), infoType, control: minute(sentAt), areas: [{ code: "210", name: "岩手県", kind }] }), "VTSE41");
  const heads = (wire: TsunamiWire) => wire.observations.map((item) => `${item.family} ${item.eventId}`);

  it("(a)(b) removes only the cancelled family, and both families when the forecast is released", async () => {
    const event = "20990101000011", coastal = tsunamiFeed();
    await coastal.send(seen({}, 0));
    expect(heads((await coastal.send(seen({ family: "VTSE52" }, 1))).wire)).toEqual([`VTSE51 ${event}`, `VTSE52 ${event}`]);
    expect(heads((await coastal.send(seen({ infoType: "取消" }, 2, 2))).wire)).toEqual([`VTSE52 ${event}`]);

    const released = tsunamiFeed();
    await released.send(warned(event, "51", 0));
    await released.send(seen({}, 1));
    expect(heads((await released.send(seen({ family: "VTSE52" }, 2))).wire)).toHaveLength(2);
    expect(heads((await released.send(warned(event, "50", 3))).wire)).toEqual([]);
    expect(heads((await released.send(seen({}, 4, 2))).wire)).toEqual([]);
  });

  it("(c) keeps the observations of the forecasts that are sent, and chooses again when only the forecasts change", async () => {
    const [a, b, c, d, drill] = ["a", "b", "c", "d", "e"].map((_, index) => `2099010100010${index}`), feed = tsunamiFeed();
    for (const [event, kind, time] of [[a, "52", 0], [c, "51", 1], [b, "51", 2], [d, "62", 3]] as const) await feed.send(warned(event, kind, time), 600);
    for (const [event, time, height] of [[a, 55, "0.2"], [c, 56, "1.0"], [b, 56, "1.0"], [d, 57, "1.0"]] as const) await feed.send(seen({ eventId: event, height }, time), 3600);
    await feed.send(seen({ eventId: drill, operation: "training", height: "5.0" }, 58), 3600);
    const state = async (material: ReturnType<typeof decodeXml>) => {
      const { wire: sent } = await feed.send(material, 3660);
      return [sent.forecasts.map((item) => item.eventId), heads(sent), sent.omittedObservations];
    };
    for (const [event, time] of [[a, 50], [c, 51], [b, 51]] as const) await feed.send(seen({ family: "VTSE52", eventId: event }, time), 3600);
    const both = (...events: readonly string[]) => ["VTSE51", "VTSE52"].flatMap((family) => events.map((event) => `${family} ${event}`));
    expect(await state(seen({ family: "VTSE52", eventId: d }, 52))).toEqual([[a, b, c], both(b, c, a), 3]);
    expect(await state(warned(d, "52", 3, "訂正", 59))).toEqual([[d, a, b], both(d, b, a), 3]);
    expect(await state(warned(d, "52", 60, "取消"))).toEqual([[a, b, c], both(b, c, a), 1]);
    // 訓練どうしでも、送る予報と同じ津波が先。
    const mixed = tsunamiFeed();
    await mixed.send(decodeXml(vtse41({ eventId: drill, at: minute(0), operation: "training", areas: [{ code: "210", name: "岩手県", kind: "52" }] }), "VTSE41"), 600);
    for (const [event, time] of [[drill, 4], [a, 5], [b, 6]] as const) await mixed.send(seen({ eventId: event, operation: "training" }, time), 600);
    const { wire: drills } = await mixed.send(seen({ eventId: c, operation: "training" }, 7), 600);
    expect([heads(drills), drills.omittedObservations]).toEqual([[drill, c, b].map((event) => `VTSE51 ${event}`), 1]);
    // 通常は、予報の送られている訓練よりも先。同じ時刻なら記録の名前の順（届いた順ではない）。
    for (const [event, time] of [[c, 2], [b, 2]] as const) await mixed.send(seen({ eventId: event }, time), 600);
    const { wire: full } = await mixed.send(seen({ eventId: a }, 1), 600);
    expect([full.forecasts.map((item) => item.eventId), heads(full), full.omittedObservations]).toEqual([[drill], [b, c, a].map((event) => `VTSE51 ${event}`), 4]);
  });

  it("(d) keeps the height of a report that was not adopted, marking the heading or the domain", async () => {
    const feed = tsunamiFeed(), control = minute(0), many = Array.from({ length: 3073 }, (_, index) => ({ code: String(30000 + index), height: "9.0" }));
    const head = (wire: TsunamiWire) => wire.observations.map((item) => [item.stations, item.top?.h.v, item.marks]);
    expect(head((await feed.send(seen({ height: "0.5", control }, 0))).wire)).toEqual([[1, "0.5", []]]);
    expect(head((await feed.send(seen({ height: "0.7", control, infoType: "訂正" }, 0))).wire)).toEqual([[1, "0.5", ["unconfirmed"]]]);
    const over = await feed.send(seen({ stations: many }, 1, 2));
    const { input, old } = await baseInput();
    // 観測点の数の上限で断った報は、unit の確認の材料から分野の確認の状態に入る。
    const confirmation = confirmOutput(initialConfirmation(), linkedUnitTable, { units: [], outcomes: [], displayChanges: over.step.displayChanges,
      confirmationEvidence: over.step.confirmationEvidence, retiredEvents: [], diagnostics: [] }, clock(Date.parse(minute(1))), null);
    const { snapshot, state } = projected(projectDisplayWire({ projection: { ...input, displayChanges: over.step.displayChanges }, views: { ...input, tsunami: toTsunamiView(over.step.state) },
      confirmation, notices: old.notices, removalLoss: quietLosses }, feed.state()));
    expect(head(snapshot.current.tsunami.wire)).toEqual([[1, "0.5", ["unconfirmed"]]]);
    expect(snapshot.current.tsunami.items.map((item) => [item.operation, item.unconfirmed.capacityExceeded])).toEqual([["normal", 1], ["training", undefined], ["test", undefined]]);
    const last = receiveTsunami(over.step.state, seen({ height: "0.9", infoType: "訂正" }, 0, 3), clock(Date.parse(minute(1))));
    expect(head(projected(await wire({ tsunami: last.state }, last.displayChanges, state)).snapshot.current.tsunami.wire)).toEqual([[1, "0.9", []]]);
  });

  it("(e) reads only the changed observation, however many others are held", async () => {
    const costs = async (others: number) => {
      const feed = tsunamiFeed();
      for (let index = 0; index < others; index++) await feed.send(seen({ eventId: `2099010100${String(1000 + index)}` }, 0), 600);
      await feed.send(seen({}, 1), 600);
      return (await feed.send(seen({ height: "1.5" }, 2, 2), 600)).counts;
    };
    const few = await costs(1);
    expect(few.hashed).toBe(1);
    expect((await costs(100)).read).toBe(few.read);
  });
});

// P4-SET-T03 acceptance (P4-SET-AC03 (1)(3)): 比べを飛ばすのは、設定を保存した後の作り直しだけ。
it("P4-SET-T03: publishes an unchanged value at once only when the projection is forced", async () => {
  const { input, old } = await baseInput(), step = (previous: DisplayWireState | null, extra: { forced?: boolean; host?: DisplayHostView } = {}) =>
    projectDisplayWire({ projection: { ...input, displayChanges: [] }, views: input, confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses, ...extra }, previous);
  const host: DisplayHostView = { failure: null, lostFrameAt: null, faults: [], scale: 80 };
  const first = projected(await wire({}, input.displayChanges, null));
  expect([step(first.state).kind, step(first.state, { host }).kind]).toEqual(["unchanged", "unchanged"]);
  const saved = projected(step(first.state, { host, forced: true })), again = projected(step(saved.state, { host, forced: true }));
  expect([saved, again].map(({ snapshot, urgent }) => [snapshot.sequence - first.snapshot.sequence, snapshot.host.scale, urgent])).toEqual([[1, 80, true], [2, 80, true]]);
});

// P4-EHR-T02 受入条件（P4-EHR-AC04）: 続いている警報 → 設定した地域（770）に予測がある続いている予報 → ふつうの予報、の順に先に出す。最終報で初めて 770 に予測が出た報はすぐ出し（作者の答え P4-EHR-D-HOME-FINAL）、出た後はふつうの最終報と同じに次の地震に替える（作者の答え P4-EHR-D-NEXT-QUAKE）。場面はどれも合成
describe("P4-EHR-T02 acceptance / P4-EHR-AC04: a forecast with the home area comes after the continuing warnings and before the other forecasts", () => {
  const AREAS = { areas: [["622", "3", "3", "00"], ["770", "3", "3", "00"]] } as const;
  const home = (index: number, seconds: number, serial = 1): Scene => (screen) => screen.eew(forecastOf(index, seconds, { ...AREAS, serial }), "VXSE45");
  const homeFinal = (index: number, seconds: number, serial = 2): Scene => (screen) => screen.eew(forecastFinal(index, seconds, serial, AREAS), "VXSE45");
  const homeWarn = (index: number, seconds: number): Scene => (screen) => screen.eew(live(index, seconds, { family: "VXSE45", areas: [["770", "3", "3"]] }), "VXSE45");
  const forecasts = [1, 2, 3, 4, 5, 6].map((index) => fc(index, index)), five = [1, 2, 3, 4, 5].map((index) => warn(index, index));
  // 1・2 が先に期限で消える。待ちは届いた順に、予報 7・家の報の最終報 8・家の報 9。
  const queue = (second: number): readonly Scene[] => [warn(1, 0), warn(2, second), ...[3, 4, 5, 6].map((index) => warn(index, 500)), fc(7, 501), home(8, 502), homeFinal(8, 503), home(9, 504)];
  it.each<readonly [name: string, setup: readonly Scene[], orders: readonly (readonly Scene[])[], shown: string, waiting: string]>([
    ["場面 1: the seventh forecast 7 has the home area and takes the oldest forecast 1", forecasts, [[home(7, 10)]], "234567", "1"],
    ["the home forecast 6 loses the home area, and the waiting home forecast 7 comes out", [...five, home(6, 6), home(7, 7)], [[fc(6, 10, 2)]], "123457", "6"],
    ["a warning 6 that loses the home area stays as a warning without the home area", [...five, homeWarn(6, 6), warn(7, 7)], [[warn(6, 10, 2)]], "123456", "7"],
    ["場面 2: a new warning takes the home forecast 6, a new home report waits", [...five, home(6, 6)], [[warn(7, 10), home(8, 11)], [home(8, 10), warn(7, 11)]], "123457", "68"],
    ["a warning that falls to a home forecast gives its slot to the waiting warning", [...five, warn(6, 6), warn(7, 7)], [[home(6, 10, 2)]], "123457", "6"],
    ["the waiting home forecast 7 turns into a warning and takes the oldest home forecast 5", [...five.slice(0, 4), home(5, 5), home(6, 6), home(7, 7)], [[warn(7, 10, 2)]], "123467", "5"],
    ["the waiting home forecast 7 turns into a warning before the new warning 8 arrives in the same publish", [...five, home(6, 6), home(7, 7)], [[warn(7, 10, 2), warn(8, 11)]], "123457", "68"],
    ["the waiting forecast 7 is a warning in the middle of the publish and ends as a home forecast after the new home forecast 8", [...five, fc(6, 6), fc(7, 7)], [[warn(7, 10, 2), home(8, 11), home(7, 12, 3)]], "123458", "67"],
    ["the home forecast 7 waits, and comes out as 1 is cancelled", [...five, warn(6, 6), home(7, 7)], [[cancelled(1, 10)]], "234567", ""],
    ["the waiting forecast 7 gets the home area", [...forecasts, fc(7, 7)], [[home(7, 10, 2)]], "234567", "1"],
    ["the waiting forecast 7 gets the home area in its final, and takes the oldest forecast 1", [...forecasts, fc(7, 7)], [[homeFinal(7, 10)]], "234567", "1"],
    ["the seventh is a home final, and takes the oldest forecast 1", forecasts, [[homeFinal(7, 10, 1)]], "234567", "1"],
    ["the waiting 7 and the new 8 turn home finals in one publish and take two forecasts, not each other", [...forecasts, fc(7, 7)], [[homeFinal(7, 10), homeFinal(8, 11)], [homeFinal(8, 10), homeFinal(7, 11)]], "345678", "12"],
    ["a new home final 7 waits in either order when a new warning, home forecast or warning final 8 in the same publish takes the last slot", [...five, fc(6, 6)],
      [warn, home, warnFinal].flatMap((other) => [[homeFinal(7, 10), other(8, 11)], [other(8, 10), homeFinal(7, 11)]]), "123458", "67"],
    ["the home final 7 that never showed, before 8 in the publish, gets the next free slot", [warn(1, 0), ...[2, 3, 4, 5].map((index) => warn(index, 500)), fc(6, 501), (screen) => [...homeFinal(7, 510)(screen), ...warnFinal(8, 511)(screen)]], [[expiring(601)]], "234578", "6"],
    ["the home final 7 that never showed, after 8 in the publish, gets the next free slot", [warn(1, 0), ...[2, 3, 4, 5].map((index) => warn(index, 500)), fc(6, 501), (screen) => [...warnFinal(8, 510)(screen), ...homeFinal(7, 511)(screen)]], [[expiring(601)]], "234578", "6"],
    ["the home final 7 that 8 took does not come back with its next version", [...forecasts, homeFinal(7, 10), fc(8, 14)], [[homeFinal(7, 16, 3)]], "234568", "1"],
    ["the freed slot goes to the earlier home 7, and the home final 8 does not take it", [warn(1, 0), ...[2, 3, 4, 5, 6].map((index) => warn(index, 500)), home(7, 501), fc(8, 502)], [[homeFinal(7, 601), homeFinal(8, 602)], [homeFinal(8, 601), homeFinal(7, 602)]], "234567", "8"],
    ["the next earthquake 8, a forecast or a warning, takes the home final 7 like any final, not the forecast 2", [...forecasts, homeFinal(7, 10)], [[fc(8, 14)], [warn(8, 14)]], "234568", "1"],
    ["a new warning 8 takes the home final 7, not the continuing home forecast 5", [...five.slice(0, 4), home(5, 5), fc(6, 6), homeFinal(7, 10)], [[warn(8, 14)]], "123458", "6"],
    ["a new home forecast or a warning final 8 takes the home final 7", [...five, fc(6, 6), homeFinal(7, 10)], [[home(8, 14)], [warnFinal(8, 14)]], "123458", "6"],
    ["the last forecast card goes to the later warning final 8, not to the home final 7", [...five, fc(6, 6), fc(7, 7), fc(8, 8)], [[homeFinal(7, 10), warnFinal(8, 11)], [warnFinal(8, 10), homeFinal(7, 11)]], "123458", "67"],
    ["a shown home forecast 6 that turns final is an ordinary final: the new forecast 7 takes it", [...forecasts.slice(0, 5), home(6, 6), homeFinal(6, 10)], [[fc(7, 14)]], "123457", ""],
    ["a forecast taken off its card comes in as a home final with the first warning of the shown 5: the warning final 5 stays", [warn(1, 1), warn(2, 2), warn(3, 3), warn(4, 4), fc(5, 5), fc(6, 6), fcFinal(6, 7), fc(7, 8)], [[warnFinal(5, 10), homeFinal(6, 11, 3)], [homeFinal(6, 10, 3), warnFinal(5, 11)]], "123456", "7"],
    ["the waiting home forecast 7 turns warning final as 1 is cancelled", [...five, warn(6, 6), home(7, 7)], [[cancelled(1, 10), warnFinal(7, 11)], [warnFinal(7, 10), cancelled(1, 11)]], "234567", ""],
    ["one free slot goes to the later warning 0 before the home forecast 9", [...queue(500), warn(10, 505)], [[expiring(601)]], "023456", "789"],
    ["two free slots go to the home forecast 9 and the home final 8, before the earlier forecast 7", queue(0), [[expiring(601)]], "345689", "7"],
  ])("%s", async (_name, setup, orders, shown, waiting) => settle(setup, orders, shown, waiting, "770"));

  // 最終報で初めて警報になったカード（作者の答え 2027-01-01「外さない」）。6 を外せるのは続いている警報だけで、ほかに外せるカードが無い時だけ。
  const quiet = (setup: readonly Scene[], index: number, seconds: number) => [...setup, warnFinal(index, seconds)], alone = quiet([...five, fc(6, 6)], 6, 8);
  it.each<readonly [name: string, setup: readonly Scene[], orders: readonly (readonly Scene[])[], shown: string, waiting: string]>([
    ["1 comes back as a warning final and takes the oldest forecast 3, not the warning final 2", quiet([...forecasts, home(7, 10)], 2, 14), [[warnFinal(1, 18)]], "124567", "3"],
    ["1 takes the later forecast final 4, not the warning final 2", [...quiet([...forecasts, home(7, 10)], 2, 14), fcFinal(4, 15)], [[warnFinal(1, 18)]], "123567", ""],
    ["a forecast final that turns into a warning final is kept too", [...forecasts, fcFinal(2, 8), warnFinal(2, 9, 3)], [[warn(7, 10)]], "234567", "1"],
    ["a new home report in the same publish as the warning final of 1 takes 2", forecasts, [[warnFinal(1, 10), home(7, 11)], [home(7, 10), warnFinal(1, 11)]], "134567", "2"],
    ["1 closes, reopens and gets a new version in one publish, and is still kept", [...quiet(forecasts, 1, 10), (screen) => [...screen.quake(eewId(1), 15), ...screen.quake(eewId(1), 17, true), ...warnFinal(1, 130, 3)(screen)]], [[home(7, 135)]], "134567", "2"],
    ["only the warning final 6 is not a continuing warning: a new warning takes it", alone, [[warn(7, 10)]], "123457", ""],
    ["a new forecast, a new home report and a warning final that comes back wait", [...five.slice(1), fc(1, 5), fc(6, 6), fcFinal(1, 7), warn(8, 8), warnFinal(6, 9)], [[fc(7, 10), home(9, 11), warnFinal(1, 12, 3)]], "234568", "179"],
    ["the warning final 6 falls to a forecast final, and the waiting home forecast 7 takes it", [...alone, home(7, 9)], [[fcFinal(6, 10, 3)]], "123457", ""],
    ["a new warning final 7 waits in either order when the new warning 8 in the same publish takes the last slot", [...five, fc(6, 6)], [[warnFinal(7, 10), warn(8, 11)], [warn(8, 10), warnFinal(7, 11)]], "123458", "67"],
    ["the warning final 7 that never showed gets the next free slot", [warn(1, 0), ...[2, 3, 4, 5].map((index) => warn(index, 500)), fc(6, 501), (screen) => [...warnFinal(7, 510)(screen), ...warn(8, 511)(screen)]], [[expiring(601)]], "234578", "6"],
    // 作者の答え 2027-01-01「設定した地域の予報を外す」（P4-EHR-D-HOME-OR-FINAL = A）
    ["a new warning takes the home forecast 5 before the warning final 6", quiet([...five.slice(0, 4), home(5, 5), fc(6, 6)], 6, 8), [[warn(7, 10)]], "123467", "5"],
  ])("warning only in the final: %s", async (_name, setup, orders, shown, waiting) => settle(setup, orders, shown, waiting, "770"));

  // 契約境界（P4-ER-AC04 (5)）
  it.each<readonly [name: string, setup: readonly Scene[], update: Scene]>([
    ["an update changes neither the kind nor the home area", [...five, home(6, 6), warn(7, 7)], home(6, 10, 2)],
    ["the next version of a home final loses the home area", [...forecasts, homeFinal(7, 10)], fcFinal(7, 14, 3)],
  ])("reads no waiting entry when %s", async (_name, setup, update) => {
    const screen = await eewScreen("770");
    for (const scene of setup) await screen.publish(scene(screen));
    const { eew } = (await screen.publish(update(screen))).state;
    expect([eew?.costs.waitReads, eew?.waiting.size]).toEqual([0, 1]);
  });
});
