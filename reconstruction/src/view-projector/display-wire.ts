import { createHash } from "node:crypto";

import type { MaterialValue, Operation } from "../../contracts/p1-parser-boundary.types";
import type { EewCurrent, EewPredictionIntensity } from "../../contracts/p2-eew-unit.types";
import type { LossReason, LossTally, MarkViewed, PersistenceStatus, ReportRef, RuntimeConfirmation, RuntimeDisplayChange, RuntimeDisplaySubject, RuntimeUnitId, RuntimeViews,
  SubjectUnavailable, UnitId, UnreadableCardView } from "../../contracts/p2-shared-runtime.types";
import type { DisplayChannelView, DisplaySummaryItem, SnapshotProjectionInput, SnapshotProjectionState, VisibleNotice } from "../../contracts/p2-snapshot-sse.types";
import type { EarthquakeEventView, LongPeriodSubject, SeismicIntensityItem, SeismicIntensityValue, SeismicRecentQuake, SeismicUnitView } from "../../contracts/p3-seismic-unit.types";
import type { TsunamiAreaClass, TsunamiForecastSubject, TsunamiHeight, TsunamiObservationFamily, TsunamiObservationSubject, TsunamiStation, TsunamiUnitView } from "../../contracts/p3-tsunami-unit.types"; import type { NankaiUnitView } from "../../contracts/p3-nankai-unit.types";
import type { KnownCodeTable } from "../../contracts/p4-gis-assets.types";
import type {
  DisplayCutText, DisplayDetailRef, DisplayEewWindow, DisplayFromTo, DisplayHostView, DisplayLevel, DisplayLossRow, DisplayLossWire, DisplayPaint, DisplayRemovalItem, DisplayRemovalName, DisplayRemovalWire, DisplayStateMark, DisplayValueText, DisplayWireCard,
  DisplayHomeKinds, DisplayVocabDomain, DisplayWireSnapshot, EarthquakeRowWire, EarthquakeWire, EewAreaRow, EewCard, EewCardHeader, EewCardLetter, EewMini, EewWire, LongPeriodWire,
  TsunamiEstimationRow, TsunamiForecastRow, TsunamiForecastWire, TsunamiObservationWire, TsunamiTopStation, TsunamiWire, VocabFact, VocabItem, VocabUnit, VocabWire,
} from "../../contracts/p4-display-wire.types";
import known from "../../assets/gis/known-codes.v1.json";
import { knownStage } from "../domains/seismic/seismic";
import { KIND_CLASS } from "../domains/tsunami/tsunami"; import { formatJst } from "../display/screen/time";
import { WIRE_LIMITS, cutText, vocabItem } from "./display-vocab";
import { attempt, briefingTally, eewTally, emptyItems, floodTally, landslideTally, localBulletinsTally, nankaiTally, projectDomain, seismicTally, stoppedItems, timeseriesTally, tsunamiTally,
  typhoonTally, volcanoTally, weatherTally } from "./view-projector"; import type { ViewFailed } from "./view-projector";

// P4-DISPLAY-WIRE-001（B0）: 新しい経路の射影。区域の規則・合成・札の字・文字列の上限の表・共通部の写しをここだけに置く（P4-DW-AC02・AC03・AC10）。
// 入力は unit の view と表示差分なので、受理の後も復元の後も同じに効く。state は保存しない。

const table: KnownCodeTable = known;
const SUBAREAS = table.forecastLocalE.map((item) => item.code), CITIES = table.city.map((item) => item.code), TSUNAMI_AREAS = table.tsunamiArea.map((item) => item.code);
const SUBAREA_SET = new Set(SUBAREAS), CITY_SET = new Set(CITIES), TSUNAMI_SET = new Set(TSUNAMI_AREAS);
const OPERATIONS = ["normal", "training", "test"] as const;
const VERSION = "p4-display-wire-v3" as const;

// 文字列の上限の表 WIRE_LIMITS と cutText は display-vocab.ts に 1 つだけ置く（owner も読むので、domain を読むこの file から移した、P4-DV-AC03）。
// 件数の上限（表 §1.2。EEW 6 枚・今日の地震の行・長周期は板待ちの仮の数）。
const WIRE_COUNTS = { eewCards: 6, tsunamiEvents: 3, tsunamiObservations: 3, unkeyed: 8, closed: 4, longPeriods: 2, quakeRows: 55, topRows: 23 } as const; // tsunamiObservations: 海岸・沖合のそれぞれの件数（P4-TSO-D-KEEP=A）。quakeRows: P4-UQR3-D-WIRE-ROWS=A（閉じたカードの先頭 5 ページの分）。topRows: 2 件のカードの区域の行の上界（P4-EEW2-AC02、表 §7）
const LETTERS: readonly EewCardLetter[] = ["A", "B", "C", "D", "E", "F"];
// 津波の区分を上から見る順（既知の区分が unknown より先、P4-DW-AC02 の「既知の最大で塗る」）。
const TSUNAMI_ORDER: readonly TsunamiAreaClass[] = ["majorWarning", "warning", "unknown", "advisory", "forecast", "released", "none"];
const TSUNAMI_WEIGHT: Readonly<Record<TsunamiAreaClass, number>> = { majorWarning: 6, warning: 5, unknown: 5, advisory: 3, forecast: 2, released: 1, none: 0 };
const PERSISTENCE_REASON_BYTES = 256, TRUNCATED_MARKER = "[truncated:fieldLimit]";

// ---- 字と段 ----

const sha256 = (value: unknown): string => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const escapedBytes = (value: string): number => Buffer.byteLength(JSON.stringify(value)) - 2;
const cutOrNull = (value: string | null | undefined, limit: number): DisplayCutText | null => value == null ? null : cutText(value, limit);
// 時刻・EventID の生の字は上限を越えたら不明（null）にする（表 §1.3）。
const bounded = (value: string | null | undefined, limit: number): string | null => value == null || escapedBytes(value) > limit ? null : value;
function valueText(raw: string | null | undefined, description: string | null | undefined): DisplayValueText | null {
  if (raw == null) return null;
  const v = cutText(raw, WIRE_LIMITS.valueRaw), desc = description == null ? null : cutText(description, WIRE_LIMITS.description);
  return { v: v.text, desc: desc?.text ?? null, cut: v.cut || desc?.cut === true };
}
const rawOf = (value: MaterialValue): string | null => value.kind === "missing" ? null : value.raw;
const safeNumber = (raw: string): number => { const value = Number(raw.trim()); return Number.isSafeInteger(value) ? value : -1; };

// 震度の段（0〜9）。over は 10、不明は −1、表外は −2、欠けは null。
function level(value: MaterialValue): DisplayLevel {
  if (value.kind === "missing") return null;
  if (value.kind === "unknown") return -1;
  if (value.kind === "text" && value.value.normalize("NFKC").trim() === "over") return 10;
  return knownStage(value) ?? -2;
}
// 塗りの値: To が over か欠けなら From、ほかは To（DS-EEW-09・DS-INT-08 の「札の色は下の値」）。
function paintLevel(from: MaterialValue, to: MaterialValue): DisplayLevel {
  const top = level(to);
  return top == null || top === 10 ? level(from) : top;
}
// カードの最小の欄は「以上」を ＋10 で持つ。
function miniLevel(from: MaterialValue, to: MaterialValue): DisplayLevel {
  const bottom = level(from);
  return level(to) === 10 && bottom != null && bottom >= 0 ? bottom + 10 : paintLevel(from, to);
}
const intensityLevel = (value: SeismicIntensityValue): DisplayLevel => value.kind === "fromTo" ? paintLevel(value.from, value.to) : level(value);
// 長周期階級（0〜4）。over は 10、不明は −1、表外は −2。
function lgLevel(raw: string | null): DisplayLevel {
  if (raw == null) return null;
  const text = raw.normalize("NFKC").trim();
  return /^[0-4]$/.test(text) ? Number(text) : text === "over" ? 10 : text === "不明" ? -1 : -2;
}
function lgSeismic(value: SeismicIntensityValue): DisplayLevel {
  const item = value.kind === "fromTo" ? value.to.kind === "missing" ? value.from : value.to : value;
  return item.kind === "missing" ? null : item.kind === "unknown" ? -1 : lgLevel(item.raw);
}
// 到達の状況（Kind/Code の下 1 桁、0・1・9、表外は −2）。
function arrival(kindCodeRaw: string | null): EewAreaRow["ks"] {
  if (kindCodeRaw == null) return null;
  const digit = /^\d{2}$/.exec(kindCodeRaw.trim())?.[0][1];
  return digit === "0" ? 0 : digit === "1" ? 1 : digit === "9" ? 9 : -2;
}
// Condition は電文の字のまま送る（両端の空白だけ除く。空なら null、P4-EEW2-D-CD-SHAPE）。
const conditionText = (value: string | null): EewAreaRow["cd"] => { const text = value?.trim() ?? ""; return text === "" ? null : cutText(text, WIRE_LIMITS.condition); };
function marksOf(record: Readonly<{ unconfirmed?: ReportRef; unavailable?: SubjectUnavailable | readonly SubjectUnavailable[]; expiryPending?: true }>): readonly DisplayStateMark[] {
  const marks: DisplayStateMark[] = [];
  if (record.unconfirmed != null) marks.push("unconfirmed");
  if (record.expiryPending === true) marks.push("expiryPending");
  if (record.unavailable != null) marks.push("capacityExceeded");
  return marks;
}
const refOf = (unit: RuntimeUnitId, operation: Operation, subject: string, object: unknown, counts: Counts): DisplayDetailRef => {
  counts.hashed++;
  return { id: sha256([unit, operation, subject]), rev: sha256(object) };
};

// ---- 合成の参照数（表 §5.1） ----

// 区域ごとに段の参照数を持つ。最後の欄は既知でない段の参照（鍵 op|…|code|? に当たる）。0 になったら区域を消す（applyRefs の 0 なら削除）。
type Ranked = Map<string, number[]>;
// hashed は詳細の参照の rev を作った回数（表示差分のあった subject だけ、P4-DW-AC05）。
type Counts = { read: number; recomputed: number; built: number; hashed: number };
const freshCounts = (): Counts => ({ read: 0, recomputed: 0, built: 0, hashed: 0 });
function applyRefs(composite: Ranked, slots: number, refs: readonly (readonly [code: string, slot: number])[], delta: 1 | -1, changed: Set<string>): void {
  for (const [code, slot] of refs) {
    const counts = composite.get(code) ?? Array.from({ length: slots + 1 }, () => 0);
    counts[slot] += delta;
    if (counts.every((count) => count === 0)) composite.delete(code); else composite.set(code, counts);
    changed.add(code);
  }
}
// 参照数が変わった区域ごとに段を上から見て最大を引き直す。既知の段が無く既知でない段だけなら −1（塗りなしと分ける）。
function recompute<Value>(composite: Ranked, values: Map<string, Value>, changed: ReadonlySet<string>, pick: (slot: number) => Value,
  unknown: Value, counts: Counts): void {
  for (const code of changed) {
    counts.recomputed++;
    const found = composite.get(code);
    if (found == null) { values.delete(code); continue; }
    let value = unknown;
    for (let slot = found.length - 2; slot >= 0; slot--) if (found[slot] > 0) { value = pick(slot); break; }
    values.set(code, value);
  }
}
function buildPaints<Value>(codes: readonly string[], values: ReadonlyMap<string, Value>, counts: Counts): (readonly [string, Value])[] {
  counts.built++;
  const paints: (readonly [string, Value])[] = [];
  for (const code of codes) { const value = values.get(code); if (value !== undefined) paints.push([code, value]); }
  return paints;
}

// ---- 射影の state（保存しない） ----
// state は 1 本の列でだけ使う（前の state を別の入力にもう一度渡さない）。受信 1 件の手間を変わった subject と区域に比例させるため、
// Map・参照数・並びの配列はその場で書き換え、全件の複製をしない（P4-DW-AC05、表 §5.1）。

// 並びの配列に二分探索で入れる・外す（並べ替え直さない）。
function insertSorted<T>(list: T[], item: T, compare: (left: T, right: T) => number): void {
  let low = 0, high = list.length;
  while (low < high) { const middle = (low + high) >> 1; if (compare(list[middle], item) <= 0) low = middle + 1; else high = middle; }
  list.splice(low, 0, item);
}
function removeSorted<T>(list: T[], item: T, compare: (left: T, right: T) => number): void {
  let low = 0, high = list.length;
  while (low < high) { const middle = (low + high) >> 1; if (compare(list[middle], item) < 0) low = middle + 1; else high = middle; }
  for (let index = low; index < list.length && compare(list[index], item) === 0; index++) if (list[index] === item) { list.splice(index, 1); return; }
}
const normalFirst = (left: Readonly<{ operation: Operation }>, right: Readonly<{ operation: Operation }>) =>
  Number(right.operation === "normal") - Number(left.operation === "normal");
const bySubject = (left: Readonly<{ subject: string }>, right: Readonly<{ subject: string }>) => left.subject < right.subject ? -1 : left.subject > right.subject ? 1 : 0;

// ---- EEW ----
const leadsOf = (current: EewCurrent, home: string | null): boolean => current.cancel == null && (current.warningClass === "warning" || home != null && current.operation === "normal" && current.prediction.areas.some((area) => area.code === home)); // 7 件目と待ちの順でふつうの予報より先に出す報: 警報か、予測の一覧に設定した地域が在る通常の報（続いていれば「家の報」、最終報なら「家の最終報」）。家の最終報が先に出るのはカードに出るまでで、出た後はふつうの最終報と同じ（作者の答え「次の地震に替える」、P4-EHR-D-NEXT-QUAKE）。取消は、元の報が警報でも数えない（P4-EHR-AC04）。home は設定した地域の区域の番号で、設定が無ければ null
type EewEntry = Readonly<{ subject: string; key: string; operation: Operation; reportMs: number; family: string; terminal: boolean; leads: boolean;
  paints: readonly (readonly [string, number])[]; header: Omit<EewCardHeader, "letter" | "cancel" | "slot"> & Readonly<{ cancel: Omit<EewCancelWire, "form"> | null }>;
  rows: readonly EewAreaRow[]; mini: readonly EewMini[]; top: readonly EewAreaRow[] }>;
type EewCancelWire = NonNullable<EewCardHeader["cancel"]>;
// 消えたカードの一覧の U-E の 1 件（P4-EEW-D-REMOVAL-CARD）。at は projectRemovals が付ける。
type EewRemoval = Readonly<{ operation: Operation; subject: string; reason: DisplayRemovalItem["reason"]; updatedAt: number | null }>;
// 公開 1 回の費用の計数（P4-EEW-AC07、試験が読む）: 選び出す前の全差分・差分のあった異なる鍵・閉じた印の畳み込み・待ちの読み。
type EewCosts = { diffs: number; keys: number; folds: number; waitReads: number };
// カードは（運用区分、EventID）ごとに 1 枚（DS-LAYOUT-05「地震ごと」、統合担当の決め 2026-11-21）。6 枚の上限と omitted も EventID で数える。
type EewProjection = {
  readonly entries: Map<string, EewEntry>; readonly events: Map<string, Set<string>>; shown: string[]; readonly letters: Map<string, EewCardLetter>;
  // カードに出られなかった報の EventID。出す順は待ちの順（表 §4.2、P4-EEW-D-WAIT-ORDER）で、Map の順は使わない。
  readonly waiting: Map<string, true>; last: number;
  readonly composite: Ranked; readonly values: Map<string, number>; paints: readonly DisplayPaint[]; built: EewWire | null;
  // P4-EEW-DISPLAY-001（表 §4・§9.1、保存しない）: 列ごとの段・合成に入れた subject・初めて受けた順・終端になった順と種類・取消の形・
  // U-Q の記録に震度速報・地震情報がある鍵・閉じた印（鍵 → 閉じた時の勝ち手の subject）・この公開の一覧と計数。
  right: string[]; left: string[]; readonly painted: Set<string>; readonly arrival: Map<string, number>;
  readonly ended: Map<string, EewEnded>; readonly forms: Map<string, EewCancelWire["form"]>;
  readonly quake: Set<string>; readonly closed: Map<string, string>; seq: number; removals: readonly EewRemoval[]; costs: EewCosts;
  touched: ReadonlyMap<string, EewTouch>; // この公開で差分のあった鍵。計算が途中で投げた時に、公開の始まりの閉じた印を引く（P4-RF-AC06 (3)）
};
const freshEew = (): EewProjection => ({ entries: new Map(), events: new Map(), shown: [], letters: new Map(), waiting: new Map(), last: -1, composite: new Map(),
  values: new Map(), paints: [], built: null, right: [], left: [], painted: new Set(), arrival: new Map(), ended: new Map(), forms: new Map(),
  quake: new Set(), closed: new Map(), seq: 0, removals: [], costs: { diffs: 0, keys: 0, folds: 0, waitReads: 0 }, touched: new Map() });
const slotOf = (value: DisplayLevel): number => value != null && value >= 0 && value <= 9 ? value : 10;
function eewEntry(current: EewCurrent, counts: Counts, home: string | null): EewEntry {
  // 同じ報の中の同じコードは最も重い段で 1 回数え、1 行にまとめる（同じ段なら到達予想時刻の早い行）。既知でないコードは件数だけ（P4-DW-AC02）。
  const byCode = new Map<string, Readonly<{ row: EewAreaRow; mini: number | null; paint: DisplayLevel; order: number }>>();
  let unknownAreas = 0, rowsSeen = 0;
  current.prediction.areas.forEach((area, index) => {
    counts.read++;
    if (!SUBAREA_SET.has(area.code)) { unknownAreas++; return; }
    rowsSeen++;
    const report = current.reportAreas[index];
    const paint = paintLevel(area.intensity.from, area.intensity.to);
    const row: EewAreaRow = { c: area.code, f: level(area.intensity.from), t: level(area.intensity.to), cd: conditionText(area.intensity.condition),
      ks: arrival(report?.kindCodeRaw ?? null), at: bounded(report?.arrivalTimeRaw, WIRE_LIMITS.time),
      lg: { f: lgLevel(report?.lgInt?.from ?? null), t: lgLevel(report?.lgInt?.to ?? null) } };
    const found = byCode.get(area.code), arrivalMs = (at: string | null): number => (formatJst(at) === "時刻不明" ? Infinity : Date.parse(at ?? "")); // 画面が読めない時刻は、無い時刻と同じ（P4-EEWC-AC07 (3)）
    const heavier = found == null || (paint ?? -3) > (found.paint ?? -3)
      || paint === found.paint && arrivalMs(row.at) < arrivalMs(found.row.at);
    if (heavier) byCode.set(area.code, { row, mini: miniLevel(area.intensity.from, area.intensity.to), paint, order: found?.order ?? index });
  });
  const kept = [...byCode.values()].sort((left, right) => left.order - right.order);
  const top = [...kept].sort((left, right) => (right.paint ?? -3) - (left.paint ?? -3) || left.order - right.order).slice(0, WIRE_COUNTS.topRows).map((item) => item.row);
  const assumed = current.isAssumedHypocenter;
  const maximum: EewPredictionIntensity = current.prediction.maximum;
  return {
    subject: current.subject, key: `${current.operation}/${current.eventId}`, operation: current.operation, reportMs: Date.parse(current.source.reportDateTimeRaw),
    family: current.family, terminal: current.terminal, leads: leadsOf(current, home), paints: kept.map((item) => [item.row.c, slotOf(item.paint)] as const),
    header: {
      eventId: current.eventId, operation: current.operation, warning: current.warningClass === "warning", serial: current.serial, final: current.terminal && current.cancel == null,
      reportTime: bounded(current.cancel?.reportDateTimeRaw ?? current.source.reportDateTimeRaw, WIRE_LIMITS.time), max: { f: level(maximum.from), t: level(maximum.to) },
      hypo: cutOrNull(current.hypocenterName, WIRE_LIMITS.hypocenter),
      // 仮定震源の報では M・深さ・epi を null で送る（A15b、P4-EEW-D-ASSUMED-EPI=A）。取消のカードは元の報の時刻を reportTime に、取消の報の時刻を cancel.at に（P4-EEW-AC03 (1)）。
      mag: assumed ? null : valueText(current.magnitude?.raw, current.magnitude?.description), depth: assumed ? null : valueText(current.depthRaw, null),
      epi: assumed ? null : cutOrNull(current.coordinateRaw, WIRE_LIMITS.coordinate), assumed, detectOnly: current.detectOnly,
      place: cutOrNull(current.place, WIRE_LIMITS.place), lg: { f: lgLevel(current.maxLgInt?.from ?? null), t: lgLevel(current.maxLgInt?.to ?? null) },
      unread: false, marks: marksOf(current), unknownAreas, dupAreas: rowsSeen - kept.length,
      ref: refOf("U-E", current.operation, current.subject, current, counts),
      cancel: current.cancel == null ? null : { at: bounded(current.source.reportDateTimeRaw, WIRE_LIMITS.time), text: cutOrNull(current.cancel.text, WIRE_LIMITS.cancelText) },
    },
    rows: kept.map((item) => item.row), mini: kept.map((item) => [item.row.c, item.mini] as const), top,
  };
}
// 札の字: 出た順・空いたら次の字・F の次は空いている一番前・0 枚で A（DS-LAYOUT-06・08・10・11、P4-DW-D-LETTER）。
function nextLetter(letters: ReadonlyMap<string, EewCardLetter>, last: number): number {
  if (letters.size === 0) return 0;
  const used = new Set(letters.values());
  for (let index = last + 1; index < LETTERS.length; index++) if (!used.has(LETTERS[index])) return index;
  return LETTERS.findIndex((letter) => !used.has(letter));
}
// 鍵は subject の運用区分と EventID（U-E は `${operation}/${family}/${eventId}`、U-Q の地震は `${operation}/earthquake/${eventId}`）。
const eewKeyOf = (subject: string): string => { const parts = subject.split("/"); return `${parts[0]}/${parts[2]}`; };
const QUAKE_CLOSERS = new Set(["VXSE51", "VXSE52", "VXSE53"]);
type EewEnded = Readonly<{ cancel: boolean; seq: number; lateWarning?: boolean }>; // lateWarning は、最終報で初めて警報になった通常の地震（P4-EHR-D-LATE-WARNING）
type EewKind = "live" | "final" | "cancel";
type EewLite = WinnerFacts & Readonly<{ kind: EewKind; warning: boolean; leads: boolean }>;
// 鍵ごとの公開の始まりの状態と、差分の列の中の候補（番号は差分の位置で予約する）。畳み込みの中で state に書くのは quake と closed だけで、
// 届いた順・終端の順・段 4・取消の形は公開の末尾で始まりと末尾を比べて決める（途中の区切りで書くと公開の途中だけの閉じや null が残る、r20）。start は公開の始まりのカードの報で、無い鍵と閉じていた鍵は null。
type EewTouch = { first: number; last: number; back: number; arrival: number; warnAt: number; start: EewLite | null; startEnded: EewEnded | undefined;
  ended: EewEnded | undefined; wasEvent: boolean; wasClosed: boolean;
  lost: Readonly<{ subject: string; removal: Extract<RuntimeDisplayChange, { after: null }>["removal"]; before: RuntimeDisplaySubject | null }> | null };
// 読むのは owner の表示差分だけ（view の object は worker を越えるたびに別の参照になるので、参照で比べない、P4-DW-AC05）。
// changes は subject ごとにまとめた U-E の差分、sequence は公開の差分の列そのまま（閉じた印の畳み込みと鍵の決めの順、表 §9.1 (m) の 8・9）。
function projectEew(projection: EewProjection | null, changes: readonly Change[], sequence: readonly RuntimeDisplayChange[], counts: Counts, home: string | null): EewProjection {
  const state: EewProjection = projection ?? freshEew(), touched = new Map<string, EewTouch>();
  state.touched = touched;
  state.removals = [];
  state.costs = { diffs: sequence.length, keys: 0, folds: 0, waitReads: 0 };
  const overlay = new Map<string, EewLite | null>(), shownBefore = new Set(state.shown);
  const liteOf = (subject: string): EewLite | null => {
    if (overlay.has(subject)) return overlay.get(subject) ?? null;
    const entry = state.entries.get(subject);
    return entry == null ? null : { kind: entry.header.cancel != null ? "cancel" : entry.terminal ? "final" : "live", terminal: entry.terminal, warning: entry.header.warning, leads: entry.leads, reportMs: entry.reportMs, family: entry.family };
  };
  const kindOf = (subject: string): EewKind | null => liteOf(subject)?.kind ?? null;
  // この差分の時点の勝ち手（cardEntry と同じ outranks）。
  const subjectsOf = (key: string) => { const [operation, eventId] = key.split("/"); return [`${operation}/VXSE43/${eventId}`, `${operation}/VXSE45/${eventId}`]; };
  const winnerOf = (key: string): EewLite | null => {
    let best: EewLite | null = null;
    for (const item of subjectsOf(key).map(liteOf)) if (item != null && outranks(item, best)) best = item;
    return best;
  };
  const sortOf = (item: EewLite | null) => item == null ? null : item.kind === "cancel" ? "cancel" : `${item.kind}/${item.kind === "final" ? item.warning : leadRank(item)}`; // 家の最終報はふつうの最終報と同じに外すので、地域の有無では並びが崩れない
  // (m) の 8: U-E と U-Q の差分を受けた順に 1 つずつ見て、鍵の閉じた印を畳み込む（P4-EEW-D-CLOSED-FOLD）。この時点の entries は公開の前の物。U-Q の差分は地震の記録でなくても（VXSE62 も）その鍵の差分に数える（鍵の最初・最後の差分、表 §4.2・§9.1 (h)、AC03 (8)）。閉じる元は地震の記録だけ。
  sequence.forEach((change, index) => {
    if (change.unit !== "U-E" && change.unit !== "U-Q") return;
    const key = eewKeyOf(change.subject);
    let touch = touched.get(key);
    if (touch == null) {
      // 公開の前に閉じていた鍵は、戻ったなら新しいカード（表 §9.1 (g)(h)）。届いた順はこの公開のその鍵の最初の差分（表 §4.2、r19。番号はここで取り、
      // 戻ったかは末尾で見る）。閉じる前の勝ち手と終端の順は始まりに使わない（警報で戻れば段 4、終端の順は戻ってから数える、r20）。
      // 段 4 の始まりは、閉じていた鍵も current の無かった新しい鍵も警報でない扱い（r20）。
      const wasClosed = state.closed.has(key), ended = wasClosed ? undefined : state.ended.get(key);
      touch = { first: index, last: index, back: wasClosed ? ++state.seq : -1, arrival: -1, warnAt: -1, start: wasClosed ? null : winnerOf(key), startEnded: ended, ended,
        wasEvent: (state.events.get(key)?.size ?? 0) !== 0, wasClosed, lost: null };
      touched.set(key, touch);
    }
    touch.last = index;
    const subjects = subjectsOf(key);
    // 閉じている間の勝ち手は警報でない扱い（段 4 の位置、r20）。家の報は予報と警報の間に数える（P4-EHR-AC04 (6)）。
    const sortBefore = state.closed.has(key) ? null : sortOf(winnerOf(key));
    if (change.unit === "U-E") {
      const after = change.after?.unit === "U-E" ? change.after.current : null;
      overlay.set(change.subject, after == null ? null : { kind: after.cancel != null ? "cancel" : after.terminal ? "final" : "live", terminal: after.terminal,
        warning: after.warningClass === "warning", leads: leadsOf(after, home), reportMs: Date.parse(after.source.reportDateTimeRaw), family: after.family });
      // 待ちの順の「初めて受けた順」は、差分の列でその鍵の current が初めてできた位置（P4-EEW-D-WAIT-ORDER）。
      if (after != null && touch.arrival < 0 && !state.arrival.has(key)) touch.arrival = ++state.seq;
      if (after == null && subjects.every((subject) => kindOf(subject) == null))
        touch.lost = { subject: change.subject, removal: change.after == null ? change.removal : "unknown", before: change.before };
    } else if (change.subject.split("/")[1] === "earthquake") {
      const record = change.after?.unit === "U-Q" ? change.after.current : null;
      if (record != null && "sources" in record && record.sources.some((source) => QUAKE_CLOSERS.has(source.family))) state.quake.add(key); else state.quake.delete(key);
    }
    state.costs.folds++;
    const terminal = subjects.find((subject) => kindOf(subject) === "final" || kindOf(subject) === "cancel");
    if (terminal == null) state.closed.delete(key);
    else if (!state.closed.has(key) && state.quake.has(key)) state.closed.set(key, terminal);
    // 勝ち手の区分（sortOf）が最後に替わった差分の位置で、終わりの区分になった所。昇格するかは公開の始まりと終わりの勝ち手で決め、位置は順にだけ使う（下の畳み込みの後）。
    if (!state.closed.has(key) && sortOf(winnerOf(key)) !== sortBefore) touch.warnAt = index;
    // 取消・最終報になった順（7 件目で外す順、表 §4.2 の段 1・段 2）: カードを取消（最終報）にした差分そのものの順で数え、同じ種類のまま続く報は進めない。
    // current が全部無くなった差分では消さない（終端 → null → 同じ種類の終端は最初の終端で数える、r19）。取消でない報が勝ち手になった時と閉じている間は持たない（r20）。
    // 公開の途中で閉じた鍵も、戻った後の終端で数え、公開の始まりの順を引き継がない（作者 2026-12-10 15:25〜15:26、r20）。
    if (state.closed.has(key)) touch.startEnded = touch.ended = undefined;
    else if (terminal == null && subjects.some((subject) => kindOf(subject) != null)) touch.ended = undefined;
    else if (terminal != null) { const cancel = kindOf(terminal) === "cancel"; if (touch.ended?.cancel !== cancel) touch.ended = { cancel, seq: ++state.seq }; }
  });
  // 段 1〜4 の昇格を差分の列の所で当てるのは、公開の始まりが予報か無し（閉じていた鍵を含む）で終わりが続いている警報の鍵だけ（途中で current が無くなっても、勝ち手でない古い警報では動かない。P4-ER-AC04 (1)）。
  // 終端の順は、末尾で閉じていない終端の鍵だけが持つ。始まりと終わりで終端の種類が同じなら前の番号（作者の答え、r19。公開の前か途中で閉じた鍵は除く、r20）、
  // ほかは列の中の候補（7 件目の placeEew が読むので段の前に決める）。
  // 出ているカードと待ちの並びが崩れうるのは、新しい地震があるか、警報・予報・最終報・取消の別か、続いている予報が家の報かどうか（P4-EHR-AC04 (6)）が変わった公開だけ。閉じる・消えるだけの地震は並びを崩さず、空いた段は枚数で分かる（P4-ER-AC04 (5)）。
  let resorted = false;
  const lateFinals: string[] = [];
  for (const [key, touch] of touched) {
    const { start } = touch, end = state.closed.has(key) ? null : winnerOf(key);
    if (end?.kind !== "live" || start != null && start.kind !== "live" || leadRank(start) >= leadRank(end)) touch.warnAt = -1;
    // 最終報で初めて、警報か家の報になった。取消から始まった鍵は、元の報が警報でも警報でなかったと数える（P4-ER-AC03 (1)）。
    const late = !isTrainingKey(key) && end?.kind === "final" && leadRank(end) > leadRank(start);
    if (end != null && sortOf(start) !== sortOf(end) && !(start?.kind === "final" && late)) resorted = true; // 最終報のまま警報に替わっただけなら、外せるカードは増えない
    if (end != null && !isTrainingKey(key) && !state.letters.has(key)) {
      if (late) lateFinals.push(key);
      // 外れた地震は、カードにも待ちにも無い事で分かる。最終報でも取消でもない報か、上の最終報が届いたら待ちに戻す（P4-ER-AC01・AC03）。上の最終報は、新しい地震でも待ちから入れる。届いた所で入れると、同じ公開の次の地震に外され、1 度も出ない（P4-EHR-AC04 (9)）。
      if (late || start != null && end.kind === "live") state.waiting.set(key, true);
    }
    const terminal = subjectsOf(key).find((subject) => kindOf(subject) === "final" || kindOf(subject) === "cancel");
    const ended = terminal == null || state.closed.has(key) ? undefined : touch.startEnded?.cancel === (kindOf(terminal) === "cancel") ? touch.startEnded : touch.ended;
    // 印は警報の最終報の間だけ持つ。公開の始まりの印は、途中で閉じても、終わりも警報の最終報なら保つ（順の ended とは別に見る）。
    if (ended == null) state.ended.delete(key); else state.ended.set(key, { cancel: ended.cancel, seq: ended.seq, lateWarning: end?.kind === "final" && end.warning && (late || state.ended.get(key)?.lateWarning === true) });
    if (touch.back >= 0 && !state.closed.has(key)) state.arrival.set(key, touch.back);
    else if (touch.arrival >= 0) state.arrival.set(key, touch.arrival);
  }
  if (touched.size === 0 && projection != null) return state;
  state.costs.keys = touched.size;
  const changed = new Set<string>();
  for (const change of changes) {
    const before = state.entries.get(change.subject);
    const current = change.after?.unit === "U-E" ? change.after.current : null;
    if (before != null) {
      counts.read += before.paints.length;
      if (state.painted.delete(change.subject)) applyRefs(state.composite, 10, before.paints, -1, changed);
    }
    if (current == null) {
      if (before == null) continue;
      state.entries.delete(change.subject);
      state.events.get(before.key)?.delete(change.subject);
      continue;
    }
    const entry = eewEntry(current, counts, home);
    state.entries.set(change.subject, entry);
    const subjects = state.events.get(entry.key);
    if (subjects != null) subjects.add(change.subject);
    else state.events.set(entry.key, new Set([change.subject]));
  }
  const target = (key: string): boolean => (state.events.get(key)?.size ?? 0) !== 0 && !state.closed.has(key);
  // (m) の 9: 差分の列の順に、新しい鍵は最初の差分の所で R1 と 7 件目、消える・閉じる鍵は最後の差分の所で R2・R3（表 §4.2）。
  const removals: EewRemoval[] = [];
  sequence.forEach((change, index) => {
    if (change.unit !== "U-E" && change.unit !== "U-Q") return;
    const key = eewKeyOf(change.subject), touch = touched.get(key);
    if (touch == null) return;
    if (index === touch.first && target(key) && (!touch.wasEvent || touch.wasClosed) && !state.waiting.has(key)) placeEew(state, key);
    // 待ちの報が警報に変わったら段 1〜4（訓練・試験の待ちは段 0 のまま入れ替えない、閉じる鍵は昇格しない）。
    if (index === touch.warnAt && target(key) && !isTrainingKey(key) && state.waiting.has(key) && state.shown.length >= WIRE_COUNTS.eewCards) placeEew(state, key);
    if (index !== touch.last || target(key)) return;
    state.waiting.delete(key);
    if (state.letters.has(key)) { unshowEew(state, key); rebalance(state); }
    // (i): 前の公開で出ていた鍵、待ち・7 件目で外した鍵（閉じていない）が消える・閉じるときだけ 1 件。
    if (!touch.wasEvent || touch.wasClosed) return;
    const closedBy = state.closed.get(key);
    const [operation] = key.split("/");
    if (closedBy != null && (state.events.get(key)?.size ?? 0) !== 0)
      removals.push({ operation: operation as Operation, subject: closedBy, reason: "ended", updatedAt: null });
    else if (touch.lost != null && touch.lost.removal !== "expiredWhileStopped")
      removals.push({ operation: operation as Operation, subject: touch.lost.subject, reason: touch.lost.removal,
        updatedAt: touch.lost.removal === "expired" && touch.lost.before != null ? updatedAtOf(touch.lost.before) : null });
  });
  // 全部の鍵を当てた後に、空いた段を待ちの順に埋め、続いている警報か家の報が残れば 1 枚ずつ入れ替える（P4-ER-AC02・AC04 (3)）。
  while (state.waiting.size !== 0 && (state.shown.length < WIRE_COUNTS.eewCards || resorted)) {
    let best: string | null = null;
    for (const key of state.waiting.keys()) { state.costs.waitReads++; if (best == null || waitOrder(state, key, best) < 0) best = key; }
    if (state.shown.length >= WIRE_COUNTS.eewCards && waitRank(state, best!) > 1) break;
    placeEew(state, best!);
    if (state.waiting.has(best!)) break;
  }
  // 残る警報と家の最終報は、この公開で入れた警報と家の最終報を外さずに入れる（P4-ER-AC03 (3)）。
  const entered = (key: string): boolean => !shownBefore.has(key) && [2, 3].includes(waitRank(state, key));
  for (const key of lateFinals.sort((left, right) => waitOrder(state, left, right))) if (state.waiting.has(key)) placeEew(state, key, entered);
  for (const key of touched.keys()) {
    const winner = cardEntry(state, key);
    if (winner == null) {
      state.events.delete(key); state.arrival.delete(key); state.ended.delete(key); state.forms.delete(key); state.closed.delete(key);
      continue;
    }
    // 取消の形は公開の末尾で決める（表 §4.3）。表示中か待ちの取消の鍵だけが持ち、ほか（取消でない・閉じた・7 件目で外した）は解く。
    if (winner.header.cancel == null || !(state.letters.has(key) || state.waiting.has(key))) state.forms.delete(key);
    else if (!state.forms.has(key)) state.forms.set(key, state.shown.length === 1 ? "one" : "small");
    // 合成に入るのは通常の報で閉じていない鍵（訓練・試験は塗らない P4-DW-D-OPERATION=A、閉じた鍵は外す 表 §4.3）。
    for (const subject of state.events.get(key) ?? []) {
      const entry = state.entries.get(subject), paint = entry != null && entry.operation === "normal" && !state.closed.has(key);
      if (entry == null || paint === state.painted.has(subject)) continue;
      if (paint) state.painted.add(subject); else state.painted.delete(subject);
      applyRefs(state.composite, 10, entry.paints, paint ? 1 : -1, changed);
    }
  }
  // 出ているカードが 3 枚以上になった公開の末尾で、大きい形の取消のカードを小さい形にする（P4-EEW2-D-CANCEL-TO-SMALL）。差分の無い鍵にも当たるので shown（6 以下）を見る
  if (state.shown.length >= 3) for (const key of state.shown) if (state.forms.get(key) === "one") state.forms.set(key, "small");
  if (state.letters.size === 0) state.last = -1;
  state.removals = removals;
  recompute(state.composite, state.values, changed, (slot) => slot, -1, counts);
  if (changed.size !== 0 || projection == null) state.paints = buildPaints(SUBAREAS, state.values, counts);
  state.built = null;
  return state;
}
const isCancelKey = (state: EewProjection, key: string): boolean => cardEntry(state, key)?.header.cancel != null;
const isTrainingKey = (key: string): boolean => key.split("/")[0] !== "normal";
// R1・R5（表 §4.1）: 右の列が 3 枚未満なら右、ほかは左の一番下。取消でない通常のカードは右の列の取消でない訓練・試験のカードの前に入る。取消のカードは段を動かさない（AC04 (4)）ので、取消でないカードの並びに入れて、取消のカードの無い段へ上から順に置く。
function showEew(state: EewProjection, key: string): void {
  const column = state.right.length < 3 ? state.right : state.left;
  const normal = column === state.right && !isTrainingKey(key) && !isCancelKey(state, key), moving = normal ? column.filter((item) => !isCancelKey(state, item)) : [], at = moving.findIndex(isTrainingKey);
  moving.splice(at < 0 ? moving.length : at, 0, key);
  if (normal) column.splice(0, column.length, ...Array.from({ length: column.length + 1 }, (_, row) => row < column.length && isCancelKey(state, column[row]) ? column[row] : moving.shift()!)); else column.push(key);
  state.last = nextLetter(state.letters, state.last);
  state.letters.set(key, LETTERS[state.last]);
  state.shown.push(key);
}
// R2: 外した列の下が上へ詰める（列を移らない）。
function unshowEew(state: EewProjection, key: string): void {
  state.right = state.right.filter((item) => item !== key);
  state.left = state.left.filter((item) => item !== key);
  state.shown = state.shown.filter((item) => item !== key);
  // 画面から外れたら取消の形を解く（r18）。また出て取消なら、その公開の末尾の枚数で決め直す。
  state.letters.delete(key); state.forms.delete(key);
}
// R3: 右の列の取消でないカードが 0 枚なら、左の列の取消でないカードを出た順のまま右へ移す。取消のカードと合わせて 3 枚を越えるなら移さない。
function rebalance(state: EewProjection): void {
  if (state.right.some((key) => !isCancelKey(state, key))) return;
  const moving = state.left.filter((key) => !isCancelKey(state, key));
  if (moving.length === 0 || state.right.length + moving.length > 3) return;
  // 右に残る取消のカードは出た順で上に（運用区分によらず、表 R3）。
  state.right = state.shown.filter((key) => state.right.includes(key));
  state.left = state.left.filter((key) => isCancelKey(state, key));
  for (const key of moving) {
    const at = isTrainingKey(key) ? -1 : state.right.findIndex((item) => isTrainingKey(item) && !isCancelKey(state, item));
    state.right.splice(at < 0 ? state.right.length : at, 0, key);
  }
}
const leadRank = (item: Readonly<{ warning: boolean; leads: boolean }> | null): number => item?.leads !== true ? 0 : item.warning ? 2 : 1; // 警報 2、家の報 1、ほか 0（P4-EHR-D-WARNING-FIRST）
// 出ているカードを外す順（表 §4.2 の段 1〜4、P4-EHR-AC04 (1)）。数の小さい物から外す。warning は外さない。
// 家の報を、最終報で初めて警報になったカードより先に外すのは、作者の答え（P4-EHR-D-HOME-OR-FINAL）。
const HOLD = { cancel: 0, final: 1, training: 2, forecast: 3, home: 4, lateWarning: 5, warning: 6 } as const;
function holdOf(state: EewProjection, key: string): number {
  const mark = state.ended.get(key), entry = cardEntry(state, key);
  if (mark != null) return mark.cancel ? HOLD.cancel : mark.lateWarning === true ? HOLD.lateWarning : HOLD.final;
  if (isTrainingKey(key) && !isCancelKey(state, key)) return HOLD.training;
  // この公開で消える・閉じる地震は、自分の最後の差分で外れるので、ここでは外さない。
  if (entry == null || entry.terminal) return HOLD.warning;
  return !entry.leads ? HOLD.forecast : entry.header.warning ? HOLD.warning : HOLD.home;
}
// 7 件目と、待ちの報の入れ替え（表 §4.2、P4-ER-AC02・AC03、P4-EHR-AC04 (2)）。訓練・試験の 7 件目は待つ。通常の地震は、続いている警報なら warning でない物まで、警報の最終報・家の報・家の最終報は
// ふつうの予報まで、ほかは訓練・試験までを外す。同じ順位の中は、終端になった順、無ければ出た順。外した予報だけが待ちに回り、最終報・取消・訓練・試験は件数の箱に数える（P4-ER-AC01）。keep のカードは外さない。
function placeEew(state: EewProjection, key: string, keep: (item: string) => boolean = () => false): void {
  state.waiting.delete(key);
  if (state.shown.length < WIRE_COUNTS.eewCards) { showEew(state, key); return; }
  if (isTrainingKey(key)) { state.waiting.set(key, true); return; }
  const entry = cardEntry(state, key);
  // 外せるのは自分より小さい順位だけ。同じ順位まで外せる形にすると、外した予報が待ちから戻って、入れ替えが終わらない。
  const below = entry?.leads !== true ? HOLD.forecast : entry.header.warning && !entry.terminal ? HOLD.warning : HOLD.forecast + 1;
  let victim: string | null = null, hold: number = below, seq = 0;
  for (const item of state.shown) {
    const itemHold = holdOf(state, item), itemSeq = state.ended.get(item)?.seq ?? 0;
    if ((itemHold < hold || victim != null && itemHold === hold && itemSeq < seq) && !keep(item)) { victim = item; hold = itemHold; seq = itemSeq; }
  }
  if (victim == null) { state.waiting.set(key, true); return; }
  const demoted = !isTrainingKey(victim) && !state.ended.has(victim);
  unshowEew(state, victim);
  if (demoted) state.waiting.set(victim, true);
  showEew(state, key);
}
// 待ちの順（P4-ER-AC01 (4)、P4-EHR-AC04 (5)）: 続いている警報 0 → 家の報 1 → 警報の最終報 2 → 家の最終報 3 → ほかの通常（予報と取消）4 → 訓練・試験 5、同じなら初めて受けた順。
function waitRank(state: EewProjection, key: string): number {
  if (isTrainingKey(key)) return 5;
  const entry = cardEntry(state, key);
  return entry?.leads !== true ? 4 : (entry.header.final ? 2 : 0) + (entry.header.warning ? 0 : 1);
}
function waitOrder(state: EewProjection, left: string, right: string): number {
  return waitRank(state, left) - waitRank(state, right) || (state.arrival.get(left) ?? 0) - (state.arrival.get(right) ?? 0);
}
// 勝ち手（表 §9.1 (a)）: その EventID に終端の current があればそれ（U-E が多くて 1 つに保つ）。無ければ報時刻の新しい方の family（同じ時刻なら VXSE43）。
type WinnerFacts = Readonly<{ terminal: boolean; reportMs: number; family: string }>;
const outranks = (item: WinnerFacts, best: WinnerFacts | null): boolean =>
  best == null || item.terminal || !best.terminal && (item.reportMs > best.reportMs || item.reportMs === best.reportMs && item.family === "VXSE43");
function cardEntry(projection: EewProjection, key: string): EewEntry | null {
  let best: EewEntry | null = null;
  for (const subject of projection.events.get(key) ?? []) {
    const entry = projection.entries.get(subject);
    if (entry != null && outranks(entry, best)) best = entry;
  }
  return best;
}
function cardSlot(projection: EewProjection, key: string): EewCardHeader["slot"] {
  const right = projection.right.indexOf(key), row = right >= 0 ? right : projection.left.indexOf(key);
  return { column: right >= 0 ? "right" : "left", row: row === 0 ? 0 : row === 1 ? 1 : 2 };
}
function eewWire(projection: EewProjection, home: DisplayHostView["home"]): EewWire { // home は起動の時に決まり、動いている間は替わらないので、built は作り直さない
  if (projection.built != null) return projection.built;
  const count = projection.shown.length;
  const cards = projection.shown.flatMap((key): EewCard[] => {
    const entry = cardEntry(projection, key), letter = projection.letters.get(key);
    if (entry == null || letter == null) return [];
    const header = { ...entry.header, letter, slot: cardSlot(projection, key), cancel: entry.header.cancel == null ? null : { ...entry.header.cancel, form: projection.forms.get(key) ?? "small" } }; const row = typeof home === "object" ? entry.rows.find((item) => item.c === home.eew) : undefined, own = row == null ? {} : { home: row }; // P4-EHR-AC03。取消の報は区域を持たないので当たらない
    return [count === 1 ? { ...header, rows: entry.rows } : count === 2 ? { ...header, mini: entry.mini, top: entry.top, ...own } : { ...header, mini: entry.mini, ...own }];
  });
  // 閉じた鍵は件数に入れない（表 §4.3）。待ちと 7 件目で外した鍵は current が残るので数える。
  projection.built = { cards, composites: [projection.paints], omitted: projection.events.size - projection.closed.size - cards.length };
  return projection.built;
}

// ---- 津波 ----

type ForecastEntry = Readonly<{ subject: string; operation: Operation; weight: number; reportMs: number; paints: readonly (readonly [string, number])[]; wire: TsunamiForecastWire }>;
type ObservedHeight = Readonly<{ key: string; wire: DisplayValueText; value: number; openEnded: boolean }>; // key は比べる値と送る字の全部（切った後の字だけでは、違う高さが同じ字になる、P4-TSW-AC03 (5)）
type ObservationEntry = Readonly<{ subject: string; operation: Operation; heights: readonly (readonly [code: string, height: ObservedHeight])[]; reportMs: number; wire: TsunamiObservationWire }>;
type TsunamiProjection = {
  readonly forecasts: Map<string, ForecastEntry>; readonly ranked: ForecastEntry[]; readonly observations: Map<string, ObservationEntry>; readonly observationRanked: Readonly<Record<TsunamiObservationFamily, ObservationEntry[]>>;
  readonly composite: Ranked; readonly values: Map<string, TsunamiAreaClass>; readonly observed: Map<string, Map<string, Readonly<{ count: number; height: ObservedHeight }>>>;
  readonly maxima: Map<string, DisplayValueText>; forecastPaints: readonly (readonly [string, TsunamiAreaClass])[]; observedPaints: readonly (readonly [string, DisplayValueText])[];
  revision: string | null; closed: TsunamiUnitView["closedObservations"] | null; built: TsunamiWire | null;
};
// 予報区の行を載せる EventID は 3 件（P4-DW-D-TSUNAMI-COUNT=A）。通常の報が訓練・試験より先（spec:1636 を当てる、統合担当の決め 2026-11-21）、
// その中で最も重い区分が上、同じ区分は新しい発表が上（表 §1.2）。外したものは件数に数える。
const forecastOrder = (left: ForecastEntry, right: ForecastEntry) => normalFirst(left, right) || right.weight - left.weight || right.reportMs - left.reportMs || bySubject(left, right);
const classOf = (kindCode: string): TsunamiAreaClass => KIND_CLASS.get(kindCode) ?? "unknown";
const heightValue = (value: MaterialValue): number => value.kind === "number" ? value.value : value.kind === "range" ? value.value + (value.bound === "lower" ? 0 : -1e-9) : -Infinity;
// 説明の字が空の電文（高さ不明の注意報など）は、字が無いのと同じに null で送る（P4-TSW-AC03 (2)）。
const heightText = (height: TsunamiHeight): DisplayValueText | null => valueText(rawOf(height.value), height.description === "" ? null : height.description);
// 「以上」「超」の付いた高さは、同じ数の付かない高さより大きい（P4-TSW-AC03 (5)）。付くかは切る前の説明の字で見る（送る字も説明なので、condition だけの「以上」を大きいとすると字が落ちる）。
const higher = (left: ObservedHeight, right: ObservedHeight): boolean => left.value !== right.value ? left.value > right.value
  : left.openEnded !== right.openEnded ? left.openEnded : left.key < right.key;
function forecastEntry(forecast: MarkViewed<TsunamiForecastSubject>, counts: Counts): ForecastEntry {
  const byCode = new Map<string, TsunamiForecastRow>();
  let unknownAreas = 0, keyed = 0;
  for (const area of forecast.areas) {
    counts.read++;
    if (!TSUNAMI_SET.has(area.code)) { unknownAreas++; continue; }
    keyed++;
    const found = byCode.get(area.code);
    if (found != null && TSUNAMI_WEIGHT[found.k] >= TSUNAMI_WEIGHT[area.areaClass]) continue;
    byCode.set(area.code, { c: area.code, k: area.areaClass, first: { raw: bounded(area.firstHeight.arrivalTimeRaw, WIRE_LIMITS.time),
      cond: cutOrNull(area.firstHeight.condition, WIRE_LIMITS.firstWave) },
    h: area.maxHeight == null ? null : heightText(area.maxHeight) });
  }
  const unkeyed = [...forecast.unkeyedAreas].sort((left, right) => TSUNAMI_WEIGHT[classOf(right.kindCode)] - TSUNAMI_WEIGHT[classOf(left.kindCode)]);
  const rows = [...byCode.values()];
  const weight = Math.max(-1, ...rows.map((row) => TSUNAMI_WEIGHT[row.k]), ...unkeyed.map((item) => TSUNAMI_WEIGHT[classOf(item.kindCode)]));
  return {
    subject: forecast.subject, operation: forecast.operation, weight, reportMs: Date.parse(forecast.source.reportDateTimeRaw),
    paints: rows.map((row) => [row.c, TSUNAMI_ORDER.length - 1 - TSUNAMI_ORDER.indexOf(row.k)] as const),
    wire: {
      eventId: forecast.eventId, operation: forecast.operation, serial: safeNumber(forecast.source.serialRaw),
      reportTime: bounded(forecast.source.reportDateTimeRaw, WIRE_LIMITS.time), comment: cutOrNull(forecast.warningComment, WIRE_LIMITS.comment),
      unread: forecast.unreadableView != null, marks: marksOf(forecast), omittedUnkeyed: Math.max(0, unkeyed.length - WIRE_COUNTS.unkeyed),
      unknownAreas, dupAreas: keyed - rows.length, ref: refOf("U-T", forecast.operation, forecast.subject, forecast, counts), rows,
      unkeyed: unkeyed.slice(0, WIRE_COUNTS.unkeyed).map((item) => ({ name: cutText(item.name, WIRE_LIMITS.unkeyedName), k: classOf(item.kindCode) })),
    },
  };
}
function observationEntry(observation: MarkViewed<TsunamiObservationSubject>, counts: Counts): ObservationEntry {
  const heights: (readonly [string, ObservedHeight])[] = []; let highest: Readonly<{ value: number; openEnded: boolean; top: TsunamiTopStation }> | null = null;
  for (const station of observation.stations) {
    counts.read++;
    const height = station.maxHeight.height, wire = height == null ? null : heightText(height);
    if (height == null || wire == null) continue;
    const value = heightValue(height.value), openEnded = /以上|超/.test(height.description ?? ""); if (!blankHeight(height) && (highest == null || value > highest.value || value === highest.value && openEnded && !highest.openEnded)) highest = { value, openEnded, top: topStation(station, height, wire) }; // 同じ高さなら並びが先の方（P4-TSO-AC02 (3)。higher は最後に字の順で決めるので使わない）
    if (station.areaCode != null && TSUNAMI_SET.has(station.areaCode)) heights.push([station.areaCode, { key: JSON.stringify([value, openEnded, wire]), wire, value, openEnded }]);
  }
  return { subject: observation.subject, operation: observation.operation, heights, reportMs: Date.parse(observation.source.reportDateTimeRaw), wire: observationWire(observation, highest?.top ?? null, counts) };
}
function projectTsunami(projection: TsunamiProjection | null, view: RuntimeViews["U-T"], changes: readonly Change[], counts: Counts): TsunamiProjection {
  const state: TsunamiProjection = projection ?? { forecasts: new Map(), ranked: [], observations: new Map(), observationRanked: { VTSE51: [], VTSE52: [] }, composite: new Map(), values: new Map(), observed: new Map(),
    maxima: new Map(), forecastPaints: [], observedPaints: [], revision: null, closed: null, built: null };
  // 閉じた印は unit が区分ごとに並べた新しい 4 件と件数を写す（P4-DW-AC07 (1)）。集合が変われば unit が内容版を上げるので、内容版で読む。
  if (view.contentRevision !== state.revision) { state.revision = view.contentRevision; state.closed = view.closedObservations; state.built = null; }
  if (changes.length === 0 && projection != null) return state;
  const changed = new Set<string>(), observedChanged = new Set<string>();
  const applyHeights = (heights: ObservationEntry["heights"], delta: 1 | -1) => {
    for (const [code, height] of heights) {
      const area = state.observed.get(code) ?? new Map<string, Readonly<{ count: number; height: ObservedHeight }>>();
      const count = (area.get(height.key)?.count ?? 0) + delta;
      if (count === 0) area.delete(height.key); else area.set(height.key, { count, height });
      if (area.size === 0) state.observed.delete(code); else state.observed.set(code, area);
      observedChanged.add(code);
    }
  };
  for (const change of changes) {
    const record = change.after?.unit === "U-T" ? change.after.current : null;
    const oldForecast = state.forecasts.get(change.subject), oldObservation = state.observations.get(change.subject);
    counts.read += (oldForecast?.paints.length ?? 0) + (oldObservation?.heights.length ?? 0);
    if (oldForecast != null) {
      if (oldForecast.operation === "normal") applyRefs(state.composite, 7, oldForecast.paints, -1, changed);
      state.forecasts.delete(change.subject);
      removeSorted(state.ranked, oldForecast, forecastOrder);
    }
    if (oldObservation != null) { if (oldObservation.operation === "normal") applyHeights(oldObservation.heights, -1); state.observations.delete(change.subject); removeSorted(state.observationRanked[oldObservation.wire.family], oldObservation, observationOrder); }
    if (record == null) continue;
    if ("stations" in record) {
      const entry = observationEntry(record, counts);
      state.observations.set(change.subject, entry); insertSorted(state.observationRanked[entry.wire.family], entry, observationOrder);
      if (entry.operation === "normal") applyHeights(entry.heights, 1);
    } else {
      const entry = forecastEntry(record, counts);
      state.forecasts.set(change.subject, entry);
      insertSorted(state.ranked, entry, forecastOrder);
      if (entry.operation === "normal") applyRefs(state.composite, 7, entry.paints, 1, changed);
    }
  }
  recompute(state.composite, state.values, changed, (slot) => TSUNAMI_ORDER[TSUNAMI_ORDER.length - 1 - slot], "unknown", counts);
  for (const code of observedChanged) {
    counts.recomputed++;
    const area = state.observed.get(code);
    if (area == null) { state.maxima.delete(code); continue; }
    let best: ObservedHeight | null = null;
    for (const { height } of area.values()) if (best == null || higher(height, best)) best = height;
    if (best != null) state.maxima.set(code, best.wire);
  }
  if (changed.size !== 0 || projection == null) state.forecastPaints = buildPaints(TSUNAMI_AREAS, state.values, counts);
  if (observedChanged.size !== 0 || projection == null) state.observedPaints = buildPaints(TSUNAMI_AREAS, state.maxima, counts);
  state.built = null;
  return state;
}
function tsunamiWire(projection: TsunamiProjection, counts: Counts): TsunamiWire {
  if (projection.built != null) return projection.built;
  const closed = projection.closed;
  const built: TsunamiWire = { forecasts: projection.ranked.slice(0, WIRE_COUNTS.tsunamiEvents).map((item) => item.wire),
    omittedEvents: Math.max(0, projection.ranked.length - WIRE_COUNTS.tsunamiEvents), ...observationWires(projection),
    composites: [{ forecast: projection.forecastPaints, observed: projection.observedPaints }],
    // 閉じた印は開ける part が無いので ref を付けない（統合担当の決め 2026-11-21、契約適合レビューの P3-5）。
    closed: OPERATIONS.map((operation) => closed == null ? { items: [], omitted: 0 } : { items: closed[operation].items.map((item) => {
      counts.read++;
      return { eventId: item.eventId, family: item.family, closedAt: item.closedAt };
    }), omitted: closed[operation].omitted }) };
  projection.built = built;
  return built;
}

// ---- 地震 ----

type QuakeEntry = Readonly<{ subject: string; operation: Operation; paints: readonly (readonly [string, number])[]; unknownPaint: number; unknownAreas: number;
  marks: readonly DisplayStateMark[]; ref: DisplayDetailRef }>;
type LongEntry = Readonly<{ subject: string; operation: Operation; paints: readonly (readonly [string, number])[]; unknownPaint: number; reportMs: number; wire: LongPeriodWire }>;
type QuakeProjection = {
  readonly events: Map<string, QuakeEntry>; readonly longs: Map<string, LongEntry>; readonly longRanked: LongEntry[];
  readonly composite: Ranked; readonly values: Map<string, number>; paints: readonly DisplayPaint[]; unknown: number;
  readonly longComposite: Ranked; readonly longValues: Map<string, number>; longPaints: readonly DisplayPaint[]; longUnknown: number;
  revision: string | null; built: EarthquakeWire | null; rows: readonly EarthquakeRowWire[] | null; // rows: 3 区分を混ぜた表示の順の全部の行。wire は先頭 55 行、part: "rows" も同じ配列から答える（P4-UQR3-AC05 (4)）
};
// 長周期の見出しは 2 件（表 §1.2、板待ちの仮の数）。通常の報が先（spec:1636 を当てる、統合担当の決め 2026-11-21）、その中で新しい順。外したものは件数。
const longOrder = (left: LongEntry, right: LongEntry) => normalFirst(left, right) || right.reportMs - left.reportMs || bySubject(left, right);
// 地域（細分区域）と市区町村の要素を区域の規則に通す。塗るのは level の合う既知コードだけ、既知でないコードは件数（P4-DW-AC02）。
function itemPaints(items: readonly SeismicIntensityItem[], paintLevelOf: "city" | "area", value: (item: SeismicIntensityItem) => DisplayLevel,
  counts: Counts): Readonly<{ paints: (readonly [string, number])[]; unknownPaint: number; unknownAreas: number }> {
  const paints = new Map<string, number>();
  let unknownPaint = 0, unknownAreas = 0;
  for (const item of items) {
    if (item.code == null || item.level !== "city" && item.level !== "area") continue;
    counts.read++;
    const knownCode = (item.level === "city" ? CITY_SET : SUBAREA_SET).has(item.code);
    if (!knownCode) { unknownAreas++; if (item.level === paintLevelOf) unknownPaint++; continue; }
    if (item.level !== paintLevelOf) continue;
    const slot = slotOf(value(item));
    const found = paints.get(item.code);
    // 同じコードは最も重い段で 1 回（既知でない段は既知の段より軽い）。
    if (found == null || found === 10 || slot !== 10 && slot > found) paints.set(item.code, slot);
  }
  return { paints: [...paints], unknownPaint, unknownAreas };
}
function projectQuake(projection: QuakeProjection | null, view: RuntimeViews["U-Q"], changes: readonly Change[], counts: Counts): QuakeProjection {
  const state: QuakeProjection = projection ?? { events: new Map(), longs: new Map(), longRanked: [], composite: new Map(), values: new Map(), paints: [], unknown: 0,
    longComposite: new Map(), longValues: new Map(), longPaints: [], longUnknown: 0, revision: null, built: null, rows: null };
  // 当日の行は当日履歴が変わると unit が内容版を上げるので、内容版で読む（P3-C7-SEM-04）。
  if (view.contentRevision !== state.revision) { state.revision = view.contentRevision; state.built = null; }
  if (changes.length === 0 && projection != null) return state;
  const changed = new Set<string>(), longChanged = new Set<string>();
  for (const change of changes) {
    const oldEvent = state.events.get(change.subject), oldLong = state.longs.get(change.subject);
    counts.read += (oldEvent?.paints.length ?? 0) + (oldLong?.paints.length ?? 0);
    if (oldEvent != null) { if (oldEvent.operation === "normal") { applyRefs(state.composite, 10, oldEvent.paints, -1, changed); state.unknown -= oldEvent.unknownPaint; } state.events.delete(change.subject); }
    if (oldLong != null) {
      if (oldLong.operation === "normal") { applyRefs(state.longComposite, 10, oldLong.paints, -1, longChanged); state.longUnknown -= oldLong.unknownPaint; }
      state.longs.delete(change.subject);
      removeSorted(state.longRanked, oldLong, longOrder);
    }
    const record = change.after?.unit === "U-Q" ? change.after.current : null;
    if (record == null) continue;
    if ("sources" in record) {
      const read = itemPaints(record.intensity?.items ?? [], "city", (item) => intensityLevel(item.maxInt), counts);
      const entry: QuakeEntry = { subject: record.subject, operation: record.operation, paints: read.paints, unknownPaint: read.unknownPaint,
        unknownAreas: read.unknownAreas, marks: marksOf(record), ref: refOf("U-Q", record.operation, record.subject, record, counts) };
      state.events.set(change.subject, entry);
      if (entry.operation === "normal") { applyRefs(state.composite, 10, entry.paints, 1, changed); state.unknown += entry.unknownPaint; }
    } else {
      const read = itemPaints(record.intensity?.items ?? [], "area", (item) => lgSeismic(item.maxLgInt), counts);
      const entry: LongEntry = { subject: record.subject, operation: record.operation, paints: read.paints, unknownPaint: read.unknownPaint,
        reportMs: Date.parse(record.source.reportDateTimeRaw),
        wire: { eventId: record.eventId, operation: record.operation, reportTime: bounded(record.source.reportDateTimeRaw, WIRE_LIMITS.time),
          maxLg: record.intensity == null ? null : lgSeismic(record.intensity.maxLgInt), marks: marksOf(record), unknownAreas: read.unknownAreas,
          ref: refOf("U-Q", record.operation, record.subject, record, counts) } };
      state.longs.set(change.subject, entry);
      insertSorted(state.longRanked, entry, longOrder);
      if (entry.operation === "normal") { applyRefs(state.longComposite, 10, entry.paints, 1, longChanged); state.longUnknown += entry.unknownPaint; }
    }
  }
  recompute(state.composite, state.values, changed, (slot) => slot, -1, counts);
  recompute(state.longComposite, state.longValues, longChanged, (slot) => slot, -1, counts);
  if (changed.size !== 0 || projection == null) state.paints = buildPaints(CITIES, state.values, counts);
  if (longChanged.size !== 0 || projection == null) state.longPaints = buildPaints(SUBAREAS, state.longValues, counts);
  state.built = null;
  return state;
}
function quakeRow(row: SeismicRecentQuake, operation: Operation, event: QuakeEntry | undefined, long: LongEntry | undefined): EarthquakeRowWire {
  const subject = `${operation}/earthquake/${row.eventId}`;
  // 最も強い地域のコードも区域の規則を通す（既知の細分区域だけ、既知でないものは件数、P4-DW-AC02）。
  const strongest = row.strongest.filter((code) => SUBAREA_SET.has(code));
  return {
    eventId: row.eventId, operation, origin: bounded(row.originTimeRaw, WIRE_LIMITS.time), reportTime: bounded(row.reportDateTimeRaw, WIRE_LIMITS.time),
    hypo: cutOrNull(row.hypocenterName, WIRE_LIMITS.hypocenter), mag: valueText(rawOf(row.magnitude), row.magnitudeDescription),
    depth: valueText(rawOf(row.depth), null), depthBound: row.depth.kind === "range" ? row.depth.bound : null, maxInt: intensityLevel(row.maxInt), cancelled: row.cancelled, overseas: row.overseas, maxLg: long?.wire.maxLg ?? null, // P4-UQR2-D-LONG-PATH: 同じ区分・同じ EventID の VXSE62 の階級
    tsunami: cutOrNull(row.tsunamiComment, WIRE_LIMITS.tsunamiEval), strongest, omittedStrongest: row.omittedStrongest, tsunamiCodes: row.tsunamiCodes, omittedTsunamiCodes: row.omittedTsunamiCodes,
    // event があればその既知でない区域の件数（地域の要素を含む）、無ければ最も強い地域のうち既知でないコードの数。
    marks: event?.marks ?? [], unknownAreas: event?.unknownAreas ?? row.strongest.length - strongest.length,
    // 日次行の ref は id を必ず持ち、rev は同じ snapshot に event があるときだけ（表 §5.6）。
    ref: { id: sha256(["U-Q", operation, subject]), rev: event?.ref.rev ?? null },
  };
}
function quakeWire(projection: QuakeProjection, view: SeismicUnitView): EarthquakeWire {
  if (projection.built != null) return projection.built; // P4-UQR3-AC05 (1)・DS-QROW-47: 区分ごとに鍵の降順の行を 1 本に合わせる（同じ鍵は区分の順、内容版が変わった回だけ O(m)）
  const lists = OPERATIONS.map((operation) => view.daily[operation].recent), at = [0, 0, 0], all: EarthquakeRowWire[] = [], key = (row: SeismicRecentQuake) => ((ms) => Number.isNaN(ms) ? -Infinity : ms)(Date.parse(row.originTimeRaw ?? row.reportDateTimeRaw ?? "")); for (let pick = 0; pick >= 0;) { pick = -1; for (let index = 0; index < lists.length; index++) if (at[index] < lists[index].length && (pick < 0 || key(lists[index][at[index]]) > key(lists[pick][at[pick]]))) pick = index; if (pick >= 0) { const row = lists[pick][at[pick]++], operation = OPERATIONS[pick]; all.push(quakeRow(row, operation, projection.events.get(`${operation}/earthquake/${row.eventId}`), projection.longs.get(`${operation}/VXSE62/${row.eventId}`))); } }
  projection.rows = all; projection.built = { rows: all.slice(0, WIRE_COUNTS.quakeRows), heldRows: all.length,
    daily: OPERATIONS.map((operation, index) => ((ids: ReadonlySet<string>) => ({ operation, count: view.daily[operation].counted.length, droppedOld: view.daily[operation].counted.reduce((sum, [eventId]) => ids.has(eventId) ? sum : sum + 1, 0) }))(new Set(lists[index].map((row) => row.eventId)))), // D-DROPPED=A: 組のうち同じ EventID の行が無いもの
    composites: [{ areas: projection.paints, unknownAreas: projection.unknown }],
    longPeriods: projection.longRanked.slice(0, WIRE_COUNTS.longPeriods).map((item) => item.wire),
    omittedLongPeriods: Math.max(0, projection.longRanked.length - WIRE_COUNTS.longPeriods),
    longPeriodComposites: [{ areas: projection.longPaints, unknownAreas: projection.longUnknown }],
  };
  return projection.built;
}

// ---- 共通部（今の型のまま、表 §12） ----

const wireCard = (card: UnreadableCardView): DisplayWireCard =>
  ({ ...card, title: cutOrNull(card.title, WIRE_LIMITS.cardTitle), headline: cutOrNull(card.headline, WIRE_LIMITS.cardHeadline) });
// 旧の射影と同じ規則（P2-SNAPSHOT-SSE-001 の RES-05、P3-NFR-AC03 (3)）。旧の関数は T0 まで変えないので写す。
function channel(state: SnapshotProjectionInput["notificationChannels"]["desktop"], probeComplete: boolean, failing: boolean): DisplayChannelView {
  if (!probeComplete) return "checking";
  return state.kind === "unavailable" || state.kind === "isolated" ? state.kind : failing ? "failing" : "available";
}
function boundedPersistence(persistence: SnapshotProjectionInput["persistence"]): SnapshotProjectionInput["persistence"] {
  const result: Partial<Record<UnitId, PersistenceStatus>> = { ...persistence };
  for (const [unit, item] of Object.entries(persistence)) {
    if (item == null || item.kind !== "failed" || Buffer.byteLength(item.reason) <= PERSISTENCE_REASON_BYTES) continue;
    let text = "", size = 0;
    for (const char of item.reason) {
      const point = char.codePointAt(0) ?? 0, scalar = point >= 0xd800 && point <= 0xdfff ? "�" : char, width = Buffer.byteLength(scalar);
      if (size + width > PERSISTENCE_REASON_BYTES - TRUNCATED_MARKER.length) break;
      text += scalar; size += width;
    }
    const known = runtimeUnit(unit);
    if (known != null) result[known] = { ...item, reason: text + TRUNCATED_MARKER };
  }
  return result;
}
const UNIT_IDS: readonly UnitId[] = ["U-E", "U-W", "U-F", "U-T", "U-Q", "U-N", "U-V", "U-L", "U-R", "U-B", "U-M", "U-Y"];
const runtimeUnit = (value: string): UnitId | undefined => UNIT_IDS.find((unit) => unit === value);

// ---- 9 分野の語彙（P4-DISPLAY-VOCAB-001） ----

const SNAPSHOT_BYTES = 1_048_576, DOMAIN_BUDGET = 65_536;
// 保護 3 分野・通知・共通部の上界の和（p4-display-wire-max.mjs の newPath.sum、表 §4.1）。9 分野の full の和がこれと合わせて 1 MiB に届かない間は、
// 全体を数えなくても要約にならないと決まる。届きうるときだけ全体を数える（稀な分岐。共通部と保護 3 分野の直列化は全公開の中で 1 回）。
const NEW_PATH_FIXED_BOUND = 588_831;
const VOCAB_KEYS = ["weatherCurrent", "weatherTimeseries", "nankai", "volcano", "landslide", "flood", "briefing", "localBulletins", "typhoon"] as const;
type VocabKey = typeof VOCAB_KEYS[number];
const VOCAB_UNIT: Readonly<Record<VocabKey, VocabUnit>> = { weatherCurrent: "U-W", weatherTimeseries: "U-F", nankai: "U-N", volcano: "U-V", landslide: "U-L",
  flood: "U-R", briefing: "U-B", localBulletins: "U-M", typhoon: "U-Y" };
const utf8 = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
const byKey = <T>(make: (key: VocabKey) => T): Readonly<Record<VocabKey, T>> => ({ weatherCurrent: make("weatherCurrent"), weatherTimeseries: make("weatherTimeseries"),
  nankai: make("nankai"), volcano: make("volcano"), landslide: make("landslide"), flood: make("flood"), briefing: make("briefing"), localBulletins: make("localBulletins"),
  typhoon: make("typhoon") });
const commas = (count: number): number => Math.max(count - 1, 0);
// P4-DV-AC06 の計数（試験が読む）: 作り直した項目・直列化した項目・並びの併合で書いた要素の数。
type VocabCounts = { rebuilt: number; serialized: number; moved: number };
type VocabEntry = Readonly<{ item: VocabItem; bytes: number }>;
// 設定した気象の区域 city の通常の報の種別（P4-HAC-AC06）。画面が要約でない時に採る値（screen/warnings.ts）と同じ物を採る。読むのは変わった項目だけ（P4-UAK-AC04）。
const NO_KINDS: DisplayHomeKinds = { time: null, kinds: [] };
const LANDSLIDE_CODES: readonly unknown[] = ["29", "09", "49", "39"]; // 軽い段から
const landslideLevel = ({ kinds: [[code]] }: DisplayHomeKinds): number => LANDSLIDE_CODES.indexOf(code);
function itemHome(item: VocabItem, city: string): DisplayHomeKinds | null {
  if (item.op !== "normal") return null;
  if (item.k === "weatherCurrent.area") {
    const row = item.lists.flatMap((part) => part.role === "areas" && part.sys === "municipality" ? part.rows : []).find(([code]) => code === city);
    if (row == null) return null;
    const names = new Map(item.lists.flatMap((part) => part.role === "phenomena" ? part.rows : []).map(([code, name]) => [code, name != null && typeof name === "object" ? name.text : null]));
    return { time: item.time, kinds: String(row[2]).split(" ").map((code) => [code, names.get(code) ?? null]) };
  }
  if (item.k !== "landslide.office") return null;
  let top: DisplayHomeKinds | null = null;
  for (const part of item.lists) {
    const code = part.role === "kinds" ? part.facts.find(([key]) => key === "code")?.[1] : null;
    if (typeof code !== "string" || !LANDSLIDE_CODES.includes(code) || !part.rows.some(([area]) => area === city)) continue;
    const home: DisplayHomeKinds = { time: item.time, kinds: [[code, part.label]] };
    if (top == null || landslideLevel(home) > landslideLevel(top)) top = home;
  }
  return top;
}
// 土砂災害が 2 つの官署に在れば、発表の新しい方、同じ分か時刻が読めなければ重い方（P4-WCD-AC03 (4)）。時刻は画面と同じ関数で読む（保存から戻した 24 時は、どちらも読めない）。順は画面と同じ id の昇順。
function pickHome(unit: VocabUnit, homes: ReadonlyMap<string, DisplayHomeKinds>): DisplayHomeKinds {
  const found = [...homes].sort(([left], [right]) => left < right ? -1 : 1).map(([, home]) => home);
  if (found.length === 0) return NO_KINDS;
  if (unit !== "U-L") return found[0];
  const minute = ({ time }: DisplayHomeKinds): string | null => { const at = formatJst(time); return at === "時刻不明" ? null : at.slice(0, 16); };
  return found.reduce((top, home) => {
    const [before, after] = [minute(top), minute(home)];
    return (before == null || after == null || before === after ? landslideLevel(home) > landslideLevel(top) : after > before) ? home : top;
  });
}
// 項目は (operation, subject) の鍵で持ち、並びは id の昇順の配列（P4-DV-D-ITEM-ID=A）。itemBytes は項目の JSON の byte の和で、変わった項目の差だけを足し引きする。
// homes は設定した区域の種別を持つ項目の id ごとの値、home はそこから選んだ 1 つ。
type VocabProjection = {
  readonly entries: Map<string, VocabEntry>; sorted: readonly VocabItem[]; itemBytes: number;
  view: RuntimeViews[VocabUnit] | null; facts: readonly VocabFact<"freshnessSuspectCount">[]; wire: VocabWire | null;
  cards: readonly DisplayWireCard[]; cardsBytes: number; readonly homes: Map<string, DisplayHomeKinds>; home: DisplayHomeKinds;
};
const freshVocab = (): VocabProjection => ({ entries: new Map(), sorted: [], itemBytes: 0, view: null, facts: [], wire: null, cards: [], cardsBytes: 2, homes: new Map(), home: NO_KINDS });
const subjectKey = (operation: Operation, subject: string): string => `${operation}\u0000${subject}`;
// 表示差分の after（view の要素と同じ形）を語彙の入力にする。U-W の監視の行は current を持たない。
function vocabSource(value: RuntimeDisplaySubject): Parameters<typeof vocabItem>[0] | null {
  switch (value.unit) {
    case "U-W": return value.current == null ? null : { k: "weatherCurrent.area", value: { ...value.current, areaKinds: value.areaKinds } };
    case "U-F": return value.current == null ? null : { k: "weatherTimeseries.subject", value: value.current };
    case "U-N": {
      const current = value.current;
      if (current == null) return null;
      if (!("line" in current)) return { k: "nankai.information", value: current };
      return current.effective === "active" ? { k: "nankai.current", value: current } : null;
    }
    case "U-V": {
      const current = value.current;
      if (current == null) return null;
      if ("family" in current) return { k: "volcano.bulletin", value: current };
      // 表示差分の after は view に載る active の記録だけ（I-U-V.view）。型は終わった記録も含むので effective で絞る。
      if (current.effective !== "active") return null;
      if ("marineSource" in current) return { k: "volcano.alert", value: current };
      return "flash" in current ? { k: "volcano.eruption", value: current } : { k: "volcano.ashfall", value: current };
    }
    case "U-L": return value.current == null ? null : { k: "landslide.office", value: value.current };
    case "U-R": return value.current == null ? null : { k: "flood.event", value: value.current };
    case "U-B": return value.current == null ? null : { k: "briefing.current", value: value.current };
    case "U-M": {
      const current = value.current;
      if (current == null) return null;
      return "sighted" in current ? { k: "localBulletins.tornado", value: current } : "targetDate" in current ? { k: "localBulletins.heat", value: current }
        : { k: "localBulletins.transient", value: current };
    }
    case "U-Y": return value.current == null ? null : "frames" in value.current ? { k: "typhoon.analysis", value: value.current } : { k: "typhoon.probability", value: value.current };
    default: return null;
  }
}
// id は sha256([unit, operation, subject])、rev は view の object の JSON の sha256（U-W・U-F は公開形の id と revision が同じ式、P4-DV-AC02）。
function idsOf(unit: VocabUnit, source: Parameters<typeof vocabItem>[0]): Readonly<{ id: string; rev: string }> {
  if (source.k === "weatherCurrent.area" || source.k === "weatherTimeseries.subject") return { id: source.value.id, rev: source.value.revision };
  return { id: sha256([unit, source.value.operation, source.value.subject]), rev: sha256(source.value) };
}
// 受信 1 回の手間: 変わった subject の K 件だけを作り直して直列化し、並びは前の N 件と 1 度だけ併合する（O(N ＋ K log K)、P4-DV-AC06）。
function projectVocab(unit: VocabUnit, projection: VocabProjection | null, view: RuntimeViews[VocabUnit], changes: readonly RuntimeDisplayChange[],
  counts: VocabCounts, city: string | null): VocabProjection {
  const state: VocabProjection = projection ?? freshVocab();
  const updates = new Map<string, Parameters<typeof vocabItem>[0] | null>();
  for (const change of changes) updates.set(subjectKey(change.operation, change.subject), change.after == null ? null : vocabSource(change.after));
  // view の固定の部分（表示差分に来ない欄、表 §6 の 7）は view の object が前と違うときだけ読み直す（view-projector の metadata only と同じ条件）。
  if (view !== state.view) {
    if (view.unit === "U-W" && state.facts[0]?.[1] !== view.freshnessSuspectCount) { state.facts = [["freshnessSuspectCount", view.freshnessSuspectCount]]; state.wire = null; }
    // カードは view に載る（unit ごとに 8 枚、U-M は 16 枚）。view が同じ object なら同じカード。
    const next = (view.unreadableCards ?? []).map(wireCard);
    if (next.length !== state.cards.length || next.some((card, index) => JSON.stringify(card) !== JSON.stringify(state.cards[index]))) {
      state.cards = next;
      state.cardsBytes = utf8(next);
    }
    state.view = view;
  }
  if (updates.size === 0) return state;
  const removed = new Set<string>(), added: VocabItem[] = [];
  for (const [key, source] of updates) {
    const old = state.entries.get(key);
    if (old != null) { removed.add(old.item.id); state.itemBytes -= old.bytes; state.entries.delete(key); state.homes.delete(old.item.id); }
    if (source == null) continue;
    const item = vocabItem(source, idsOf(unit, source), false);
    counts.rebuilt++;
    const bytes = utf8(item);
    counts.serialized++;
    state.entries.set(key, { item, bytes });
    state.itemBytes += bytes;
    added.push(item);
    const home = city == null ? null : itemHome(item, city);
    if (home != null) state.homes.set(item.id, home);
  }
  // 何も変わらない差分（U-W の監視の行など、項目の無い subject の取消）は並びも wire も前のまま（P4-DV-AC06 の変わらない分野）。
  if (removed.size === 0 && added.length === 0) return state;
  added.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const merged: VocabItem[] = [];
  let index = 0;
  for (const item of state.sorted) {
    if (removed.has(item.id)) continue;
    while (index < added.length && added[index].id < item.id) merged.push(added[index++]);
    merged.push(item);
  }
  while (index < added.length) merged.push(added[index++]);
  counts.moved += merged.length;
  state.sorted = merged;
  state.wire = null;
  state.home = pickHome(unit, state.homes);
  return state;
}
// ---- 射影 ----

type Change = Readonly<{ subject: string; after: RuntimeDisplayChange["after"] }>;
// 新しい経路が読む共通部の欄（旧の射影の入力から、新しい経路が使う欄だけ。publisher は公開ごとに 1 回だけ組む）。
type DisplayWireSource = Pick<SnapshotProjectionInput, "streamId" | "generatedAt" | "connection" | "worker" | "persistence" | "recovery" | "notificationChannels"
  | "channelProbeComplete" | "channelFailing" | "displayChanges">;
type DisplayWireViews = Readonly<{
  eew: RuntimeViews["U-E"]; tsunami: RuntimeViews["U-T"]; earthquake: RuntimeViews["U-Q"]; weatherCurrent: RuntimeViews["U-W"]; weatherTimeseries: RuntimeViews["U-F"];
  nankai: RuntimeViews["U-N"]; volcano: RuntimeViews["U-V"]; landslide: RuntimeViews["U-L"]; flood: RuntimeViews["U-R"]; briefing: RuntimeViews["U-B"];
  localBulletins: RuntimeViews["U-M"]; typhoon: RuntimeViews["U-Y"];
}>;
type DisplayWireInput = Readonly<{
  projection: DisplayWireSource;
  // 12 分野の view（読めない報のカードを含む形）。
  views: DisplayWireViews;
  // 包みの items の確認の状態（P4-DV-AC11。旧の射影の state は読まない）。
  confirmation: RuntimeConfirmation;
  // 画面のお知らせは旧の射影の state から写す（本契約の範囲外、表 §12.5）。
  notices: readonly VisibleNotice[]; removalLoss: RemovalLossSource; host?: DisplayHostView; forced?: boolean; // forced: 設定を保存した後の作り直し。sameHost は設定の項目を見ないので、比べずに待たせず公開する（P4-SET-AC03 (1)）。removalLoss: P4-REMOVAL-LOSS-001 の材料（file の末尾の RemovalLossSource）。host: 渡さない起動（replay・試験）では hostWire の空の形
}>;
// seen は公開した snapshot を作った欄（参照の比べにだけ使い、snapshot には載せない）。
// 共通部と読めない報のカードも worker を越えて来るので、参照ではなく欄で比べる（どちらも件数の上限が決まっている）。
type Seen = Readonly<{ persistence: string }>;
type Domains = SnapshotProjectionState["domains"];
type DisplayWireState = Readonly<{
  streamId: string; snapshot: DisplayWireSnapshot | null; seen: Seen | null;
  eew: EewProjection | null; tsunami: TsunamiProjection | null; earthquake: QuakeProjection | null;
  // 12 分野の包みの items を数える新しい経路の自分の state（旧の射影と同じ projectDomain、P4-DV-D-OWN-ITEMS=A。移行中は 1 step に 2 回走る、P4-DV-D-DOUBLE-PROJECTION=A）。
  domains: Partial<Domains> | null;
  vocab: Readonly<Record<VocabKey, VocabProjection>> | null; removals: DisplayRemovalWire; losses: LossProjection | null; hidden: ReadonlySet<string>; // 後の 3 つは P4-REMOVAL-LOSS-001（保存しない）
  stops: WireStops; // 表示を止めた分野。その分野の上の state は捨てる（計算の途中まで書き換わっている、P4-RF-AC06 (1)(10)）
}>;
// P4-DW-AC05 の計数（試験が読む）: 変わった subject の区域を読んだ数・引き直した区域の数・公開する配列を組んだ数。
type DisplayWireCounts = Readonly<Record<"eew" | "tsunami" | "earthquake", Counts>>;
type DisplayWireVocabCounts = Readonly<Record<VocabKey, Readonly<VocabCounts>>>;
type DisplayWireResult =
  | Readonly<{ kind: "unchanged"; state: DisplayWireState; counts: DisplayWireCounts; vocabCounts: DisplayWireVocabCounts }>
  | Readonly<{ kind: "projected"; state: DisplayWireState; snapshot: DisplayWireSnapshot; counts: DisplayWireCounts; vocabCounts: DisplayWireVocabCounts; urgent: boolean }>; // urgent は待たずに公開する更新か（P4-DC-AC03、その公開だけ）

// 同じ subject の変化が 1 step に 2 回あれば最後の after を使う（before は projector の記録から引く）。
function changesOf(changes: readonly RuntimeDisplayChange[], unit: "U-E" | "U-T" | "U-Q"): readonly Change[] {
  const merged = new Map<string, Change>();
  for (const change of changes) if (change.unit === unit) merged.set(`${change.operation}\u0000${change.subject}`, { subject: change.subject, after: change.after });
  return [...merged.values()];
}
// 同じ (unit, operation, subject) の差分が 2 回以上あれば最初の before と最後の after（projectSnapshot と同じ、表 §4.3）。停止の確定の差分は呼び出し側が 1 度だけ前に足す。
function mergedByUnit(changes: readonly RuntimeDisplayChange[]): ReadonlyMap<RuntimeUnitId, readonly RuntimeDisplayChange[]> {
  const merged = new Map<string, RuntimeDisplayChange>();
  for (const change of changes) {
    const key = JSON.stringify([change.unit, change.operation, change.subject]), found = merged.get(key);
    merged.set(key, found == null ? change : { ...change, before: found.before });
  }
  // unit ごとの配列を 1 度作って足す（差分の数に線形）。
  const byUnit = new Map<RuntimeUnitId, RuntimeDisplayChange[]>();
  for (const change of merged.values()) {
    const list = byUnit.get(change.unit);
    if (list == null) byUnit.set(change.unit, [change]); else list.push(change);
  }
  return byUnit;
}
const NO_CHANGES: readonly RuntimeDisplayChange[] = [];
const NO_GATES: ReadonlySet<string> = new Set();
// 12 分野の包みの items（件数の見出し）を新しい経路の差分と確認の状態から数える計算を、分野ごとに返す（P4-DV-AC11。分野の失敗をその分野で止めるため、P4-RF-AC06）。gates はお知らせにだけ効くので空。
function itemRuns(previous: Partial<Domains> | null, views: DisplayWireViews, byUnit: ReadonlyMap<RuntimeUnitId, readonly RuntimeDisplayChange[]>,
  confirmation: RuntimeConfirmation): Readonly<{ [Key in keyof Domains]: () => Domains[Key] }> {
  const changes = (unit: RuntimeUnitId) => byUnit.get(unit) ?? NO_CHANGES;
  const meta = (unit: RuntimeUnitId) => ({ confirmation: confirmation.units[unit] });
  // 表示差分の無い分野は前の view を渡して projectDomain の metadata only の道に入れる。worker を越えた view は差分が無くても別の object なので、
  // そのまま渡すと索引の Map を写し直す（P4-DW-AC05、H5）。items は差分と確認の状態だけで決まり、view の byte はここでは使わない。
  const view = <View>(unit: RuntimeUnitId, previousView: View | undefined, current: View): View => previousView !== undefined && changes(unit).length === 0 ? previousView : current;
  const none = new Map<string, Readonly<{ forecast: number; warning: number }>>();
  return {
    eew: () => {
      const { projection, eventRefs } = projectDomain("U-E", previous?.eew ?? null, view("U-E", previous?.eew?.full.view, views.eew), changes("U-E"), meta("U-E"), previous?.eew?.eventRefs ?? none, NO_GATES, eewTally);
      return { ...projection, eventRefs };
    },
    weatherCurrent: () => projectDomain("U-W", previous?.weatherCurrent ?? null, view("U-W", previous?.weatherCurrent?.full.view, views.weatherCurrent), changes("U-W"), meta("U-W"), none, NO_GATES, weatherTally).projection,
    weatherTimeseries: () => projectDomain("U-F", previous?.weatherTimeseries ?? null, view("U-F", previous?.weatherTimeseries?.full.view, views.weatherTimeseries), changes("U-F"), meta("U-F"), none, NO_GATES, timeseriesTally).projection,
    tsunami: () => projectDomain("U-T", previous?.tsunami ?? null, view("U-T", previous?.tsunami?.full.view, views.tsunami), changes("U-T"), meta("U-T"), none, NO_GATES, tsunamiTally).projection,
    earthquake: () => projectDomain("U-Q", previous?.earthquake ?? null, view("U-Q", previous?.earthquake?.full.view, views.earthquake), changes("U-Q"), meta("U-Q"), none, NO_GATES, seismicTally).projection,
    nankai: () => projectDomain("U-N", previous?.nankai ?? null, view("U-N", previous?.nankai?.full.view, views.nankai), changes("U-N"), meta("U-N"), none, NO_GATES, nankaiTally).projection,
    volcano: () => projectDomain("U-V", previous?.volcano ?? null, view("U-V", previous?.volcano?.full.view, views.volcano), changes("U-V"), meta("U-V"), none, NO_GATES, volcanoTally).projection,
    landslide: () => projectDomain("U-L", previous?.landslide ?? null, view("U-L", previous?.landslide?.full.view, views.landslide), changes("U-L"), meta("U-L"), none, NO_GATES, landslideTally).projection,
    flood: () => projectDomain("U-R", previous?.flood ?? null, view("U-R", previous?.flood?.full.view, views.flood), changes("U-R"), meta("U-R"), none, NO_GATES, floodTally).projection,
    briefing: () => projectDomain("U-B", previous?.briefing ?? null, view("U-B", previous?.briefing?.full.view, views.briefing), changes("U-B"), meta("U-B"), none, NO_GATES, briefingTally).projection,
    localBulletins: () => projectDomain("U-M", previous?.localBulletins ?? null, view("U-M", previous?.localBulletins?.full.view, views.localBulletins), changes("U-M"), meta("U-M"), none, NO_GATES, localBulletinsTally).projection,
    typhoon: () => projectDomain("U-Y", previous?.typhoon ?? null, view("U-Y", previous?.typhoon?.full.view, views.typhoon), changes("U-Y"), meta("U-Y"), none, NO_GATES, typhoonTally).projection,
  };
}
type Items = readonly [DisplaySummaryItem, DisplaySummaryItem, DisplaySummaryItem];
const sameItems = (left: Items, right: Items): boolean => left === right || JSON.stringify(left) === JSON.stringify(right);
// P4-NTM-AC01: weatherCurrent の包みだけが持つ欄。full・要約・止めた時の包みの全部に同じ物を載せる。
type OwnFields = Readonly<{ nationalReportMs?: Current["weatherCurrent"]["nationalReportMs"] }>;
type VocabDomain<Unit extends VocabUnit> = DisplayVocabDomain<Unit> & OwnFields;
const ownFields = ({ nationalReportMs }: Readonly<{ unit: VocabUnit }> & OwnFields): OwnFields => nationalReportMs == null ? {} : { nationalReportMs };
const hasNational = (domain: VocabDomain<"U-W">): domain is Current["weatherCurrent"] => domain.nationalReportMs != null;
// P4-HAC-AC06: 気象と土砂災害の要約だけが持つ欄。区域が決まらなければ（city が null）null。
type HomeField = Readonly<{ home?: DisplayHomeKinds | null }>;
const homeField = (unit: VocabUnit, home: DisplayHomeKinds, city: string | null): HomeField => unit !== "U-W" && unit !== "U-L" ? {} : { home: city == null ? null : home };
// 9 分野の full の包みの byte（語彙の形、表 §4.2）。項目は足し引きした和を使い、包みの残り（items 3 行・分野の値・空の配列）だけを直列化する。
function fullBytes(unit: VocabUnit, contentRevision: string, items: Items, projection: VocabProjection, own: OwnFields): number {
  return utf8({ unit, contentRevision, items, delivery: "full", wire: { items: [], facts: projection.facts }, cards: [], ...own })
    + projection.itemBytes + commas(projection.sorted.length) + projection.cardsBytes - 2;
}
// 共通部と分野の包みの比べ（全体を直列化しない、P4-DW-AC05）。比べないのは sequence と generatedAt。
function sameSnapshot(left: DisplayWireSnapshot, right: Omit<DisplayWireSnapshot, "sequence" | "generatedAt">): boolean {
  const sameDomain = <D extends Readonly<{ contentRevision: string; items: Items; wire: unknown; cards: readonly unknown[] }>>(a: D, b: D) =>
    // wire とカードはこの射影が作った object（変わらなければ前の object を使う）。items は projectDomain が差分のある step で作り直すので欄で比べる（3 行の固定）。
    a.wire === b.wire && a.contentRevision === b.contentRevision && sameItems(a.items, b.items) && a.cards === b.cards;
  const units = (a: DisplayWireSnapshot["persistence"], b: DisplayWireSnapshot["persistence"]) => UNIT_IDS.every((unit) => a[unit] === b[unit]);
  return left.streamId === right.streamId && left.semanticRevision === right.semanticRevision
    && left.connection.state === right.connection.state && left.connection.disconnectedAt === right.connection.disconnectedAt
    && left.connection.lastInputAt === right.connection.lastInputAt && left.worker.state === right.worker.state
    && left.worker.lastProgressAtMonotonicMs === right.worker.lastProgressAtMonotonicMs && left.worker.lastResponseAtMonotonicMs === right.worker.lastResponseAtMonotonicMs
    // digest は参照で、札・進み具合・復元の状態は定数の上界なので字で比べる（旧の射影と同じ、P3-REC-AC14 (6)・AC11・AC16）。
    && units(left.persistence, right.persistence) && left.recovery.digest === right.recovery.digest
    && JSON.stringify([left.recovery.restoration, left.recovery.eewUnverified, left.recovery.progress])
      === JSON.stringify([right.recovery.restoration, right.recovery.eewUnverified, right.recovery.progress])
    && left.channels.desktop === right.channels.desktop && left.channels.sound === right.channels.sound
    && sameDomain(left.current.eew, right.current.eew) && sameDomain(left.current.tsunami, right.current.tsunami)
    && sameDomain(left.current.earthquake, right.current.earthquake)
    // 9 分野の包みは変わらなければ前の object を使う（vocabDomain）。
    && VOCAB_KEYS.every((key) => left.current[key] === right.current[key])
    && left.notices.length === right.notices.length && left.notices.every((notice, index) => notice === right.notices[index]) && left.removals === right.removals && left.losses === right.losses && sameHost(left.host, right.host); // 一覧と H39 の欄は参照（P4-RL-AC08 (5)）
}
const sameUnit = <Unit extends VocabUnit>(domain: VocabDomain<VocabUnit>, unit: Unit): domain is VocabDomain<Unit> => domain.unit === unit;
// 9 分野の 1 つの、この公開の材料。止めた分野（stop がある）は、止めた時に作った包みを送る。
type VocabPart = Readonly<{ stop: VocabStop | null; contentRevision: string; items: Items; projection: VocabProjection; bytes: number; own: OwnFields; home: HomeField }>;
const summaryDomain = <Unit extends VocabUnit>(unit: Unit, contentRevision: string, items: Items, originalBytes: number, own: OwnFields & HomeField): VocabDomain<Unit> =>
  ({ unit, contentRevision, items, delivery: "summary", reason: "snapshotBudget", originalBytes, budgetBytes: DOMAIN_BUDGET, ...own });
// 9 分野の包みを組む。前に公開した包みと同じなら前の object を使う（公開の比べを参照で済ませる）。own と要約の home は比べない: 替われば contentRevision も替わり（P4-NTM-AC02 (1)）、city は起動の時に決まる。
function vocabDomain<Unit extends VocabUnit>(unit: Unit, part: VocabPart, summary: boolean, previous: VocabDomain<VocabUnit> | undefined): VocabDomain<Unit> {
  if (part.stop != null) {
    const kept = summary ? part.stop.summary : part.stop.full;
    if (!sameUnit(kept, unit)) throw new Error(`${unit} was stopped with another unit's domain`);
    return kept;
  }
  const { contentRevision, items, projection, bytes, own, home } = part;
  if (summary) {
    if (previous != null && sameUnit(previous, unit) && previous.delivery === "summary" && previous.contentRevision === contentRevision && previous.originalBytes === bytes
      && sameItems(previous.items, items)) return previous;
    return summaryDomain(unit, contentRevision, items, bytes, { ...own, ...home });
  }
  const wire = projection.wire ??= { items: projection.sorted, facts: projection.facts };
  if (previous != null && sameUnit(previous, unit) && previous.delivery === "full" && previous.wire === wire && previous.cards === projection.cards
    && previous.contentRevision === contentRevision && sameItems(previous.items, items)) return previous;
  return { unit, contentRevision, items, delivery: "full", wire, cards: projection.cards, ...own };
}

// ---- 表示を止めた分野（P4-RF-AC06） ----

type Current = DisplayWireSnapshot["current"];
// 要約にしない 3 分野の、この公開の結果。止めた分野は projection も domain（見出しの控え）も持たない。
type ProtectedStep<Key extends "eew" | "tsunami" | "earthquake", Projection, Stop = Current[Key]> = Readonly<{ stop: Stop | null; projection: Projection | null; domain?: Domains[Key]; current: Current[Key] }>;
// 分野ごとの、止めた後に送る包み。最後に送った包み（まだ送っていなければ 0 件）から 1 度だけ作り、起動し直すまで替えない（緊急地震速報だけは終わった物を外す）。
type WireStops = Readonly<{ eew: EewStop | null; tsunami: Current["tsunami"] | null; earthquake: Current["earthquake"] | null; vocab: Readonly<Partial<Record<VocabKey, VocabStop>>> }>;
// 要約で送っていた時に止まった分野は、full にも要約を持つ（同 (4)）。
type VocabStop = Readonly<{ full: VocabDomain<VocabUnit>; summary: VocabDomain<VocabUnit> }>;
const EMPTY_REVISION = "0"; // まだ 1 度も送っていない分野の内容版（unit の初めの値と同じ字）
function stopVocab(unit: VocabUnit, sent: VocabDomain<VocabUnit> | undefined, home: HomeField): VocabStop { // home は、最後に送った中身の時の値
  const full: VocabDomain<VocabUnit> = sent == null ? { unit, contentRevision: EMPTY_REVISION, items: stoppedItems(emptyItems(unit)), delivery: "full", wire: { items: [], facts: [] }, cards: [],
    ...unit === "U-W" ? { nationalReportMs: { normal: null, training: null, test: null } } : {} }
    : { ...sent, items: stoppedItems(sent.items) };
  return { full, summary: full.delivery === "summary" ? full : summaryDomain(unit, full.contentRevision, full.items, bytesOf(full), { ...ownFields(full), ...home }) };
}
const stopTsunami = (sent: Current["tsunami"] | undefined): Current["tsunami"] => sent != null ? { ...sent, items: stoppedItems(sent.items) }
  : { unit: "U-T", contentRevision: EMPTY_REVISION, items: stoppedItems(emptyItems("U-T")), cards: [], wire: { forecasts: [], omittedEvents: 0, observations: [], omittedObservations: 0,
    composites: [{ forecast: [], observed: [] }], closed: OPERATIONS.map(() => ({ items: [], omitted: 0 })) } };
const stopQuake = (sent: Current["earthquake"] | undefined): Current["earthquake"] => sent != null ? { ...sent, items: stoppedItems(sent.items) }
  : { unit: "U-Q", contentRevision: EMPTY_REVISION, items: stoppedItems(emptyItems("U-Q")), cards: [], wire: { rows: [], heldRows: 0, daily: OPERATIONS.map((operation) => ({ operation, count: 0, droppedOld: 0 })),
    composites: [{ areas: [], unknownAreas: 0 }], longPeriods: [], omittedLongPeriods: 0, longPeriodComposites: [{ areas: [], unknownAreas: 0 }] } };
// 緊急地震速報（同 (3)）。live は取消でない報の subject と鍵、closed は最後に送った公開までに地震の情報で閉じた鍵、painted は最後に送った公開で続いていた通常の鍵、
// slots は残るカードの列と段だけを持つ（今ある unshowEew と rebalance を当てる）。
type EewStop = { domain: Current["eew"]; readonly live: Map<string, string>; readonly closed: ReadonlySet<string>; readonly painted: ReadonlySet<string>; readonly slots: EewProjection };
const cardKey = (card: EewCard): string => `${card.operation}/${card.eventId}`;
function setLive(live: Map<string, string>, subject: string, value: RuntimeDisplaySubject | null): void {
  if (value?.unit === "U-E" && value.current != null && value.current.cancel == null) live.set(subject, eewKeyOf(subject)); else live.delete(subject);
}
// last は途中まで書き換わっている。書き換わるのはこの公開で差分のあった鍵だけなので、差分の before と touched で、最後に送った公開の時点へ戻して読む。changes は subject ごとに 1 件。
function stopEew(last: EewProjection | null, sent: Current["eew"] | undefined, changes: readonly RuntimeDisplayChange[]): EewStop {
  const live = new Map<string, string>(), closed = new Set(last?.closed.keys()), slots = freshEew();
  for (const [key, touch] of last?.touched ?? []) if (touch.wasClosed) closed.add(key); else closed.delete(key);
  for (const [subject, entry] of last?.entries ?? []) if (entry.header.cancel == null) live.set(subject, entry.key);
  for (const change of changes) setLive(live, change.subject, change.before);
  const painted = new Set([...live.values()].filter((key) => !isTrainingKey(key) && !closed.has(key)));
  for (const card of sent?.wire.cards ?? []) { slots.shown.push(cardKey(card)); slots[card.slot.column][card.slot.row] = cardKey(card); }
  const domain = { unit: "U-E" as const, contentRevision: sent?.contentRevision ?? EMPTY_REVISION, items: stoppedItems(sent?.items ?? emptyItems("U-E")),
    wire: sent?.wire ?? { cards: [], composites: [[]], omitted: 0 }, cards: sent?.cards ?? [] };
  const stop: EewStop = { domain, live, closed, painted, slots };
  endStoppedEew(stop, changes);
  return stop;
}
// 続いていない地震のカードを外し、1 つでも終われば塗りを空にする。取消のカードは、同じ地震に新しい報が来ていても外す（中身を作り直せず、続いている地震が取消のまま見えるため）。
// 外した後の値から次を作るので、外したカードと空にした塗りは戻らない。
function endStoppedEew(stop: EewStop, changes: readonly RuntimeDisplayChange[]): void {
  for (const change of changes) setLive(stop.live, change.subject, change.after);
  const live = new Set([...stop.live.values()].filter((key) => !stop.closed.has(key))), { wire } = stop.domain;
  const cards = wire.cards.filter((card) => card.cancel == null && live.has(cardKey(card))), unpaint = [...stop.painted].some((key) => !live.has(key));
  const omitted = live.size - cards.length;
  if (cards.length === wire.cards.length && omitted === wire.omitted && !(unpaint && wire.composites.some((paints) => paints.length !== 0))) return;
  for (const card of wire.cards) if (!cards.includes(card)) { unshowEew(stop.slots, cardKey(card)); rebalance(stop.slots); }
  stop.domain = { ...stop.domain, contentRevision: sha256([stop.domain.contentRevision, cards.length, omitted]), // 中身が替われば内容版も前と違う字（P4-DS-AC03 (4)(5)(7) の前提）
    wire: { cards: cards.map((card) => ({ ...card, slot: cardSlot(stop.slots, cardKey(card)) })), composites: unpaint ? [[]] : wire.composites, omitted } };
}

// 1 MiB の判定に使う byte（9 分野の和が上界を越えている間だけ）。大きな部分（保護 3 分野の wire・カード・items、通知の 1 件、復旧の digest）は
// object ごとに byte を覚え、変わった object だけを数え直す（P4-DV-AC06、P2-A8-COST の公開ごとに 1 回の直列化）。残りの欄は件数の決まった小さい部分。
const remembered = new WeakMap<object, number>();
function bytesOf(value: object): number {
  const found = remembered.get(value);
  if (found != null) return found;
  const size = utf8(value);
  remembered.set(value, size);
  return size;
}
function protectedBytes(domain: Readonly<{ unit: string; contentRevision: string; items: Items; wire: object; cards: readonly object[] }>): number {
  // 空の items・cards と 0 の wire の字（2・2・1 byte）を覚えた byte に置き換える。
  return utf8({ unit: domain.unit, contentRevision: domain.contentRevision, items: [], wire: 0, cards: [] }) - 5
    + bytesOf(domain.items) + bytesOf(domain.wire) + bytesOf(domain.cards);
}
function commonBytes(shell: Omit<DisplayWireSnapshot, "sequence" | "generatedAt">, sequence: number, generatedAt: string): number {
  const current = Object.fromEntries(Object.keys(shell.current).map((key) => [key, 0])), digest = shell.recovery.digest;
  const notices = shell.notices.reduce((sum, notice) => sum + bytesOf(notice), 0) + commas(shell.notices.length);
  return utf8({ ...shell, sequence, generatedAt, current, notices: [], recovery: { ...shell.recovery, digest: null } }) - Object.keys(current).length
    + notices + (digest == null ? 0 : bytesOf(digest) - 4);
}

// 新しい経路の射影。自分の前の snapshot と比べて変わったときだけ projected を返し、旧の射影の projected・unchanged・rejected に依らない（P4-DW-AC01）。
function projectDisplayWire(input: DisplayWireInput, previous: DisplayWireState | null, failed?: ViewFailed): DisplayWireResult {
  const base = previous != null && previous.streamId === input.projection.streamId ? previous : null;
  const counts: DisplayWireCounts = { eew: freshCounts(), tsunami: freshCounts(), earthquake: freshCounts() };
  const vocabCounts = byKey((): VocabCounts => ({ rebuilt: 0, serialized: 0, moved: 0 }));
  const source = input.projection;
  const views = input.views;
  const published = base?.snapshot ?? null, last = base?.seen ?? undefined, persistenceKey = JSON.stringify(source.persistence);
  const byUnit = mergedByUnit(source.displayChanges), runs = itemRuns(base?.domains ?? null, views, byUnit, input.confirmation);
  const eewChanges = changesOf(source.displayChanges, "U-E"), tsunamiChanges = changesOf(source.displayChanges, "U-T"), quakeChanges = changesOf(source.displayChanges, "U-Q");
  // カード（unit ごとに 8 枚まで、P3-UM-AC11）は欄が同じなら前に作ったカードを使う。
  const cardsOf = (cards: readonly UnreadableCardView[] | undefined, previousWire: readonly DisplayWireCard[] | undefined): readonly DisplayWireCard[] => {
    const next = (cards ?? []).map(wireCard);
    return previousWire !== undefined && next.length === previousWire.length && next.every((card, index) => JSON.stringify(card) === JSON.stringify(previousWire[index]))
      ? previousWire : next;
  };
  // P4-RF-AC06: 1 つの分野の計算（中身・見出し・カード・byte の数え）の失敗は、その分野だけを最後に送った包みで止める。止めた分野は起動し直すまで計算しない。
  const eewStep = (stop: EewStop): ProtectedStep<"eew", EewProjection, EewStop> => ({ stop, projection: null, current: stop.domain }), eewStop = base?.stops.eew;
  if (eewStop != null) endStoppedEew(eewStop, byUnit.get("U-E") ?? NO_CHANGES);
  const eew = eewStop != null ? eewStep(eewStop) : attempt(failed, "U-E", (): ProtectedStep<"eew", EewProjection, EewStop> => {
    const projection = projectEew(base?.eew ?? null, eewChanges, source.displayChanges, counts.eew, typeof input.host?.home === "object" ? input.host.home.eew : null), domain = runs.eew();
    return { stop: null, projection, domain, current: { unit: "U-E", contentRevision: views.eew.contentRevision, items: domain.full.items, wire: eewWire(projection, input.host?.home),
      cards: cardsOf(views.eew.unreadableCards, published?.current.eew.cards) } };
  }, () => eewStep(stopEew(base?.eew ?? null, published?.current.eew, byUnit.get("U-E") ?? NO_CHANGES)));
  const tsunamiStep = (stop: Current["tsunami"]): ProtectedStep<"tsunami", TsunamiProjection> => ({ stop, projection: null, current: stop }), tsunamiStop = base?.stops.tsunami;
  const tsunami = tsunamiStop != null ? tsunamiStep(tsunamiStop) : attempt(failed, "U-T", (): ProtectedStep<"tsunami", TsunamiProjection> => {
    const projection = projectTsunami(base?.tsunami ?? null, views.tsunami, tsunamiChanges, counts.tsunami), domain = runs.tsunami();
    return { stop: null, projection, domain, current: { unit: "U-T", contentRevision: views.tsunami.contentRevision, items: domain.full.items, wire: tsunamiWire(projection, counts.tsunami),
      cards: cardsOf(views.tsunami.unreadableCards, published?.current.tsunami.cards) } };
  }, () => tsunamiStep(stopTsunami(published?.current.tsunami)));
  const quakeStep = (stop: Current["earthquake"]): ProtectedStep<"earthquake", QuakeProjection> => ({ stop, projection: null, current: stop }), quakeStop = base?.stops.earthquake;
  const earthquake = quakeStop != null ? quakeStep(quakeStop) : attempt(failed, "U-Q", (): ProtectedStep<"earthquake", QuakeProjection> => {
    const projection = projectQuake(base?.earthquake ?? null, views.earthquake, quakeChanges, counts.earthquake), domain = runs.earthquake();
    return { stop: null, projection, domain, current: { unit: "U-Q", contentRevision: views.earthquake.contentRevision, items: domain.full.items, wire: quakeWire(projection, views.earthquake),
      cards: cardsOf(views.earthquake.unreadableCards, published?.current.earthquake.cards) } };
  }, () => quakeStep(stopQuake(published?.current.earthquake)));
  const domains: { -readonly [Key in keyof Domains]?: Domains[Key] } = { eew: eew.domain, tsunami: tsunami.domain, earthquake: earthquake.domain };
  const vocabStops: Partial<Record<VocabKey, VocabStop>> = {}, city = typeof input.host?.home === "object" ? input.host.home.weather : null;
  const partOf = <Key extends VocabKey>(key: Key): VocabPart => {
    const unit = VOCAB_UNIT[key], stop = base?.stops.vocab[key], sentHome = homeField(unit, base?.vocab?.[key].home ?? NO_KINDS, city); // projectVocab が base を書き換える前に読む
    const stopped = (stop: VocabStop): VocabPart => {
      vocabStops[key] = stop;
      return { stop, contentRevision: stop.full.contentRevision, items: stop.full.items, projection: freshVocab(), bytes: bytesOf(stop.full), own: ownFields(stop.full), home: {} };
    };
    if (stop != null) return stopped(stop);
    return attempt(failed, unit, (): VocabPart => {
      const projection = projectVocab(unit, base?.vocab?.[key] ?? null, views[key], byUnit.get(unit) ?? NO_CHANGES, vocabCounts[key], city), domain = runs[key]();
      const { contentRevision } = views[key], { items } = domain.full, own = ownFields(views[key]), bytes = fullBytes(unit, contentRevision, items, projection, own);
      domains[key] = domain;
      return { stop: null, contentRevision, items, projection, bytes, own, home: homeField(unit, projection.home, city) };
    }, () => stopped(stopVocab(unit, published?.current[key], sentHome)));
  };
  const parts = byKey(partOf);
  const removals = attempt(failed, "removals", () => projectRemovals(base?.removals ?? NO_REMOVALS, byUnit, input.removalLoss, eew.projection?.removals ?? [], views), () => base?.removals ?? NO_REMOVALS);
  const losses = attempt(failed, "losses", () => projectLosses(base?.losses ?? null, input.removalLoss), () => base?.losses ?? emptyLosses());
  // 隠す計算の失敗は、この公開のお知らせを 0 件にし、次の公開でまた前の印から計算する。
  const hidden = attempt<ReadonlySet<string> | null>(failed, "notices", () => hiddenNotices(base?.hidden ?? NO_HIDDEN, byUnit,
    eew.projection?.events ?? new Set(eew.stop?.live.values()), input.notices), () => null);
  const notices = hidden == null ? [] : hidden.size === 0 ? input.notices : input.notices.filter((notice) => !hidden.has(notice.targetId));
  const protectedCurrent = { eew: eew.current, tsunami: tsunami.current, earthquake: earthquake.current };
  const shellOf = (current: DisplayWireSnapshot["current"]): Omit<DisplayWireSnapshot, "sequence" | "generatedAt"> => ({
    schemaVersion: VERSION, streamId: source.streamId,
    semanticRevision: JSON.stringify([current.eew.contentRevision, current.tsunami.contentRevision, current.earthquake.contentRevision,
      ...VOCAB_KEYS.map((key) => current[key].contentRevision)]),
    connection: source.connection, worker: source.worker,
    persistence: published != null && last != null && persistenceKey === last.persistence ? published.persistence : boundedPersistence(source.persistence),
    recovery: source.recovery,
    channels: { desktop: channel(source.notificationChannels.desktop, source.channelProbeComplete, source.channelFailing.desktop),
      sound: channel(source.notificationChannels.sound, source.channelProbeComplete, source.channelFailing.sound) },
    current, notices, removals, losses: losses.wire, host: hostWire(input.host),
  });
  const build = (summarize: ReadonlySet<VocabKey>): DisplayWireSnapshot["current"] => {
    const domainOf = <Unit extends VocabUnit>(unit: Unit, key: VocabKey) => vocabDomain(unit, parts[key], summarize.has(key), published?.current[key]);
    const weatherCurrent = domainOf("U-W", "weatherCurrent");
    if (!hasNational(weatherCurrent)) throw new Error("U-W domain without nationalReportMs");
    return { ...protectedCurrent, weatherCurrent, weatherTimeseries: domainOf("U-F", "weatherTimeseries"), nankai: domainOf("U-N", "nankai"),
      volcano: domainOf("U-V", "volcano"), landslide: domainOf("U-L", "landslide"), flood: domainOf("U-R", "flood"), briefing: domainOf("U-B", "briefing"),
      localBulletins: domainOf("U-M", "localBulletins"), typhoon: domainOf("U-Y", "typhoon") };
  };
  // 全体が 1,048,576 を超えたときだけ、包みが 65,536 を超えた 9 分野を U-F → U-M → U-Y → U-B → U-L → U-R → U-W → U-V → U-N の順に 1 つずつ要約にし、
  // 全体が 1,048,576 以下になったら止める（作者裁定 P4-DC-D-SUMMARY-ORDER=B）。1 つごとに full の byte を引いて要約の包みの実の byte を足す（上界 3,882〔気象と土砂災害は P4-HAC-RES-03・04〕で
  // 代用すると止まる位置が後ろにずれる）。次の公開は同じ式を最初から当て、履歴を持たない。保護 3 分野は要約にしない（H37）。
  // それでも越えるときだけ、2 巡目で 65,536 以下の分野を同じ順に要約にする（P4-TSW-AC01 (3)）。要約で byte が増える分野は full のまま残す（同 (4)）。
  let shell = shellOf(build(new Set()));
  const summarize = attempt(failed, "summaries", () => {
    const chosen = new Set<VocabKey>(), vocabTotal = VOCAB_KEYS.reduce((sum, key) => sum + parts[key].bytes, 0);
    if (vocabTotal + NEW_PATH_FIXED_BOUND <= SNAPSHOT_BYTES) return chosen;
    let total = commonBytes(shell, (published?.sequence ?? 0) + 1, source.generatedAt)
      + protectedBytes(protectedCurrent.eew) + protectedBytes(protectedCurrent.tsunami) + protectedBytes(protectedCurrent.earthquake) + vocabTotal;
    const order = ["weatherTimeseries", "localBulletins", "typhoon", "briefing", "landslide", "flood", "weatherCurrent", "volcano", "nankai"] as const;
    for (const key of [...order.filter((item) => parts[item].bytes > DOMAIN_BUDGET), ...order.filter((item) => parts[item].bytes <= DOMAIN_BUDGET)]) {
      if (total <= SNAPSHOT_BYTES) break;
      const saved = parts[key].bytes - bytesOf(vocabDomain(VOCAB_UNIT[key], parts[key], true, published?.current[key]));
      if (saved <= 0) continue;
      chosen.add(key);
      total -= saved;
    }
    return chosen;
  }, () => new Set(VOCAB_KEYS)); // P4-RF-AC06 (5): 選べない回は 9 分野の全部。NEW_PATH_FIXED_BOUND と要約 9 つの和は上限に入る（P4-DC-RES-01）
  if (summarize.size > 0) shell = shellOf(build(summarize));
  const state = (snapshot: DisplayWireSnapshot | null, seen: Seen | null): DisplayWireState =>
    ({ streamId: source.streamId, snapshot, seen, eew: eew.projection, tsunami: tsunami.projection, earthquake: earthquake.projection, domains,
      vocab: byKey((key) => parts[key].projection), removals, losses, hidden: hidden ?? base?.hidden ?? NO_HIDDEN,
      stops: { eew: eew.stop, tsunami: tsunami.stop, earthquake: earthquake.stop, vocab: vocabStops } });
  if (input.forced !== true && published != null && sameSnapshot(published, shell)) return { kind: "unchanged", state: state(published, last ?? null), counts, vocabCounts };
  const snapshot: DisplayWireSnapshot = { ...shell, sequence: (published?.sequence ?? 0) + 1, generatedAt: source.generatedAt };
  return { kind: "projected", state: state(snapshot, { persistence: persistenceKey }), snapshot, counts, vocabCounts, urgent: input.forced === true || attempt(failed, "urgent", () => urgentOf(byUnit), () => true) };
}

// 待つ・待たないの判定（P4-DC-AC03、表 §4.2）。mergedByUnit の後の差分のどれか 1 つが待たない行に当たれば待たない（取消・解除が通常の更新と
// 同じ公開に重なっても待たない）。費用は差分の数と差分の subject の区域の数に比例し、全 subject を見ない。worker.state は見ない（停止の完了は root が渡す）。
function urgentOf(byUnit: ReadonlyMap<RuntimeUnitId, readonly RuntimeDisplayChange[]>): boolean {
  if (byUnit.has("U-E") || byUnit.has("U-Q")) return true;
  for (const changes of byUnit.values()) for (const change of changes) {
    if (change.after == null && (change.removal === "cancelled" || change.removal === "ended")) return true;
    if (change.unit === "U-T" && !sameForecastShape(forecastShape(change.before), forecastShape(change.after))) return true;
    // U-W の府県の行: 前にあった [層, Code] が後に無ければ解除・取消（同じ件数の置き換えも含む。Kind だけ減るのは待つ、Q-DC-URGENT-REMAINING）。
    if (change.after?.unit === "U-W" && change.before?.unit === "U-W" && change.before.current != null) {
      const kept = new Set((change.after.current?.areas ?? []).map(([system, code]) => `${system}\u0000${code}`));
      if (change.before.current.areas.some(([system, code]) => !kept.has(`${system}\u0000${code}`))) return true;
    }
  }
  return false;
}
// 津波の予報の区域ごとの区分と effective（発令・引上げ・区域拡大・解除・降格・取消が変える欄）。予報でなければ null（観測と、記録の無い側）。
type ForecastShape = Readonly<{ effective: string; areas: ReadonlySet<string> }> | null;
function forecastShape(subject: RuntimeDisplaySubject | null): ForecastShape {
  const current = subject?.unit === "U-T" ? subject.current : null;
  if (current == null || "stations" in current) return null;
  return { effective: current.effective, areas: new Set([...current.areas.map((area) => `k\u0000${area.code}\u0000${area.areaClass}`),
    ...current.unkeyedAreas.map((area) => `u\u0000${area.name}\u0000${classOf(area.kindCode)}`)]) };
}
const sameForecastShape = (left: ForecastShape, right: ForecastShape): boolean => left === right
  || left != null && right != null && left.effective === right.effective && left.areas.size === right.areas.size && [...left.areas].every((key) => right.areas.has(key));

// ---- 消えた理由の一覧・H39 の欄・停止の確定で消えた記録のお知らせ（P4-REMOVAL-LOSS-001、表 §3） ----

// publisher が組む材料（P4-RL-AC04 (2)・AC05〜AC08）: at は publisher の wall、restored は表示差分が restored の返信のものか（一覧に載せない）、
// mirror は unit の LossTally の行、hole は H39 の欠け（穴を持たない unit は null）、eewWindow は H28 の外した区間（publisher の手元）。
type RemovalLossSource = Readonly<{ at: number; restored: boolean; mirror: Readonly<Record<UnitId, Readonly<{ losses: readonly LossTally[] }>>>;
  hole: (unit: UnitId) => boolean | null; eewWindow: DisplayEewWindow }>;
const REMOVALS_PER_UNIT = 4;
const NO_REMOVALS: DisplayRemovalWire = {};
const NO_HIDDEN: ReadonlySet<string> = new Set();
// 消える前の記録の最終更新: before の subject の報時刻の最も新しいもの（報時刻を持たなければ null、P4-RL-AC08 (2)）。
function updatedAtOf(before: RuntimeDisplaySubject): number | null {
  let latest: number | null = null;
  for (const item of before.subjects) {
    const time = item.source == null ? Number.NaN : Date.parse(item.source.reportDateTimeRaw);
    if (Number.isFinite(time) && (latest == null || time > latest)) latest = time;
  }
  return latest;
}
// 一覧は mergedByUnit の後の差分から作る（同じ公開で消えて戻った subject は載らない、P4-RL-AC01 (3)）。載せるのは before.current のある消失だけで、
// expiredWhileStopped と restored の返信の差分は載せない（AC04 (2)(4)）。分野ごとに新しい 4 件を残し、落とした数を数える（1 件 O(1)）。
function projectRemovals(previous: DisplayRemovalWire, byUnit: ReadonlyMap<RuntimeUnitId, readonly RuntimeDisplayChange[]>, source: RemovalLossSource,
  eew: readonly EewRemoval[], views: DisplayWireViews): DisplayRemovalWire {
  if (source.restored) return previous;
  let next = previous;
  const add = (unit: UnitId, item: DisplayRemovalItem) => {
    const old = next[unit], items = [item, ...old?.items ?? []];
    next = { ...next, [unit]: { items: items.slice(0, REMOVALS_PER_UNIT), omitted: (old?.omitted ?? 0) + Math.max(0, items.length - REMOVALS_PER_UNIT) } };
  };
  // U-E の分はカードごとに wire が決めた 1 件（P4-EEW-D-REMOVAL-CARD、表 §9.1 (i)）。
  for (const item of eew) {
    const ref = { id: sha256(["U-E", item.operation, item.subject]) };
    add("U-E", { unit: "U-E", operation: item.operation, at: source.at, ref, reason: item.reason, updatedAt: item.updatedAt, name: null });
  }
  for (const [unit, changes] of byUnit) if (unit !== "U-E") {
    next = withoutReturned(next, unit, changes);
    for (const { operation, subject, before, reason } of goneOf(unit, changes, views))
      add(unit, { unit, operation, at: source.at, ref: { id: sha256([unit, operation, subject]) }, reason, updatedAt: updatedAtOf(before), name: removalName(before) });
  }
  return next;
}

// H39 の 5 区分（P4-RL-AC08 (3)、B0 の表 r7 §13.2）。閉集合の語を全部書くので、語が増えたらコンパイラが止める。
const LOSS_CLASS: Readonly<Record<LossReason, "dropped" | "evicted" | "missed" | "outcomeUnknown" | "unreadable">> = {
  notificationExpired: "dropped", notificationExpiredClockUnverified: "dropped", notificationCapacityEvicted: "dropped", notificationOutcomeUnknown: "outcomeUnknown",
  capacityRejected: "missed", unreadableReport: "unreadable", noticeMarkEvicted: "evicted", seismicStationsFolded: "evicted", unreadableDropped: "evicted",
  eewCapacityEvicted: "evicted", weatherCurrentCapacityEvicted: "evicted", seriesCapacityEvicted: "evicted", tsunamiCapacityEvicted: "evicted", seismicCapacityEvicted: "evicted",
  nankaiCapacityEvicted: "evicted", volcanoCapacityEvicted: "evicted", landslideCapacityEvicted: "evicted", floodCapacityEvicted: "evicted", briefingCapacityEvicted: "evicted",
  localBulletinsCapacityEvicted: "evicted", typhoonCapacityEvicted: "evicted",
};
// seen は欄を作った行の参照と欠けの値。unit ごとに前と同じなら前の欄の object を使い、変わった unit だけ和と rev を作り直す（公開ごとに 12 回 hash しない）。
type LossSeen = Readonly<{ rows: readonly LossTally[]; hole: boolean | null }>;
type LossProjection = Readonly<{ wire: DisplayLossWire; seen: Readonly<Record<UnitId, LossSeen>> }>;
const perUnit = <T>(make: (unit: UnitId) => T): Readonly<Record<UnitId, T>> => ({ "U-E": make("U-E"), "U-W": make("U-W"), "U-F": make("U-F"), "U-T": make("U-T"),
  "U-Q": make("U-Q"), "U-N": make("U-N"), "U-V": make("U-V"), "U-L": make("U-L"), "U-R": make("U-R"), "U-B": make("U-B"), "U-M": make("U-M"), "U-Y": make("U-Y") });
const sameWindow = (left: DisplayEewWindow | undefined, right: DisplayEewWindow): boolean =>
  left != null && left.count === right.count && left.from === right.from && left.to === right.to;
function lossRow(seen: LossSeen, eewWindow: DisplayEewWindow | null): DisplayLossRow {
  const sums = { dropped: 0, evicted: 0, missed: 0, outcomeUnknown: 0, unreadable: 0 };
  for (const row of seen.rows) { const key = LOSS_CLASS[row.reason]; sums[key] = Math.min(sums[key] + row.count, Number.MAX_SAFE_INTEGER); }
  return { ...sums, hole: seen.hole, rev: sha256(seen.rows), ...eewWindow == null ? {} : { eewWindow } };
}
// P4-RF-AC06 (5): 1 度も送っていない時の空の欄。
const emptyLosses = (): LossProjection => {
  const seen = perUnit((): LossSeen => ({ rows: [], hole: null }));
  return { seen, wire: perUnit((unit) => lossRow(seen[unit], unit === "U-E" ? { count: 0, from: null, to: null } : null)) };
};
function projectLosses(previous: LossProjection | null, source: RemovalLossSource): LossProjection {
  const seen = perUnit((unit): LossSeen => {
    const rows = source.mirror[unit].losses, hole = source.hole(unit), old = previous?.seen[unit];
    return old != null && old.rows === rows && old.hole === hole ? old : { rows, hole };
  });
  const kept = (unit: UnitId) => previous != null && previous.seen[unit] === seen[unit] && (unit !== "U-E" || sameWindow(previous.wire["U-E"].eewWindow, source.eewWindow));
  if (previous != null && UNIT_IDS.every(kept)) return previous;
  return { seen, wire: perUnit((unit) => previous != null && kept(unit) ? previous.wire[unit] : lossRow(seen[unit], unit === "U-E" ? source.eewWindow : null)) };
}

// P4-RL-AC08 (8): 旧の射影は停止の確定の差分を受けないので、その差分で消えた記録のお知らせが旧の notices に残る。この公開の差分で U-W・U-F の記録が
// 消えた subject と、U-E の EventID の最後の報が外れた（EEW の events の鍵が消えた）EventID の targetId を新しい経路から外す。持つのは旧の notices に
// 今ある targetId だけ（上限は notices の 64 件）で、旧から消えたら捨てる。stream が替われば state ごと捨てる。
function hiddenNotices(previous: ReadonlySet<string>, byUnit: ReadonlyMap<RuntimeUnitId, readonly RuntimeDisplayChange[]>, held: Pick<ReadonlySet<string>, "has">,
  notices: readonly VisibleNotice[]): ReadonlySet<string> {
  const leaving: string[] = [];
  for (const unit of ["U-E", "U-W", "U-F"] as const) for (const change of byUnit.get(unit) ?? NO_CHANGES) {
    if (change.after != null || change.before == null) continue;
    if (change.before.unit !== "U-E") leaving.push(sha256([unit, change.operation, change.subject]));
    else if (change.before.current != null && !held.has(`${change.operation}/${change.before.current.eventId}`))
      leaving.push(sha256(["U-E", change.operation, change.before.current.eventId]));
  }
  if (leaving.length === 0 && previous.size === 0) return previous;
  const present = new Set(notices.map((notice) => notice.targetId));
  const next = new Set([...previous, ...leaving].filter((id) => present.has(id)));
  return next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next;
}

// ---- host の値（P4-STATUS-NOTICES-001） ----

// 欄ごとに写すので、host が渡す object に時刻などが付いていても画面へは出ない（P4-SN-AC01 (1)）。home だけは、cli/region.ts が番号だけで組んだ値をそのまま渡す（P4-RGN-AC04 (2)）。
function hostWire(host: DisplayHostView | undefined): DisplayHostView {
  return { failure: host?.failure ?? null, lostFrameAt: host?.lostFrameAt ?? null, faults: (host?.faults ?? []).map(({ place, kind }) => ({ place, kind })), ...(host?.home == null ? {} : { home: host.home }), ...(host?.tsunamiBlink == null ? {} : { tsunamiBlink: host.tsunamiBlink }), ...(host?.scale == null ? {} : { scale: host.scale }), ...(host?.clock == null ? {} : { clock: host.clock }) };
}
// failure は繋ぎ直しの試みのたびに変わりうるので、画面が理由を読む状態（1 度も繋がっていない・キーを断られた）が前か後にある時だけ公開のきっかけにする（P4-SN-AC01 (2)）。
const readsFailure = (host: DisplayHostView): boolean => host.lostFrameAt == null || host.failure === "authRejected";
const sameHost = (left: DisplayHostView, right: DisplayHostView): boolean => left.lostFrameAt === right.lostFrameAt && left.clock === right.clock
  && (left.failure === right.failure || !readsFailure(left) && !readsFailure(right))
  && left.faults.length === right.faults.length && left.faults.every((fault, index) => fault.place === right.faults[index].place && fault.kind === right.faults[index].kind);

// ---- 津波の観測の見出し（P4-TSUNAMI-OBSERVATION-001） ----

const filled = (value: string | null): string | null => value === "" ? null : value;
// 数の字も説明の字も空の高さは、condition が付くと読み取りが「不明」や範囲の値にするので、見出しと推定の行ではここで「高さが無い」に数える（P4-TSO-AC02 (1)(3)・AC03 (1)）。
const blankHeight = (height: TsunamiHeight): boolean => rawOf(height.value)?.trim() === "" && filled(height.description) == null;
function topStation(station: TsunamiStation, height: TsunamiHeight, h: DisplayValueText): TsunamiTopStation {
  return { name: cutText(station.name, WIRE_LIMITS.unkeyedName), h, hCond: cutOrNull(filled(height.condition), WIRE_LIMITS.firstWave),
    cond: cutOrNull(filled(station.maxHeight.condition), WIRE_LIMITS.firstWave), at: bounded(filled(station.maxHeight.dateTimeRaw), WIRE_LIMITS.time) };
}
function observationWire(observation: MarkViewed<TsunamiObservationSubject>, top: TsunamiTopStation | null, counts: Counts): TsunamiObservationWire {
  const estimations: TsunamiEstimationRow[] = [];
  for (const { areaCode, firstHeight, maxHeight } of observation.estimations) {
    counts.read++;
    if (!TSUNAMI_SET.has(areaCode)) continue;
    estimations.push({ c: areaCode, first: { raw: bounded(firstHeight.arrivalTimeRaw, WIRE_LIMITS.time), cond: cutOrNull(firstHeight.condition, WIRE_LIMITS.firstWave) },
      h: maxHeight.height == null || blankHeight(maxHeight.height) ? null : heightText(maxHeight.height), hCond: cutOrNull(filled(maxHeight.height?.condition ?? null), WIRE_LIMITS.firstWave),
      cond: cutOrNull(filled(maxHeight.condition), WIRE_LIMITS.firstWave) });
  }
  return { eventId: observation.eventId, operation: observation.operation, family: observation.family,
    reportTime: bounded(observation.source.reportDateTimeRaw, WIRE_LIMITS.time), stations: observation.stations.length, top,
    unread: observation.unreadableView != null, marks: marksOf(observation), unknownAreas: observation.estimations.length - estimations.length,
    ref: refOf("U-T", observation.operation, observation.subject, observation, counts), estimations };
}
const observationOrder = (left: ObservationEntry, right: ObservationEntry) => normalFirst(left, right) || right.reportMs - left.reportMs || bySubject(left, right);
// 残す順（P4-TSO-AC05 (1)）のうち「送る予報と同じ津波が先」は予報が替わるたびに変わるので、並びの配列には入れず、ここで選ぶ。
function observationWires(projection: TsunamiProjection): Pick<TsunamiWire, "observations" | "omittedObservations"> {
  const sent = projection.ranked.slice(0, WIRE_COUNTS.tsunamiEvents);
  const observations = (["VTSE51", "VTSE52"] as const).flatMap((family) => {
    const linked = new Set(sent.flatMap((item) => projection.observations.get(`${item.operation}/tsunamiObservation:${family}/${item.wire.eventId}`) ?? []));
    // 頭の 3 件に入らず linked でもない観測の前には、運用区分も時刻も先か同じ物が必ず 3 件あり、残る事がない。だから持っている観測の全部は並べ直さない（同 (5)）。
    const candidates = new Set([...linked, ...projection.observationRanked[family].slice(0, WIRE_COUNTS.tsunamiObservations)]);
    return [...candidates].sort((left, right) => normalFirst(left, right) || Number(linked.has(right)) - Number(linked.has(left)) || observationOrder(left, right))
      .slice(0, WIRE_COUNTS.tsunamiObservations).map((item) => item.wire);
  });
  return { observations, omittedObservations: projection.observations.size - observations.length };
}

// ---- 消えた物の名前と、載せる物（P4-REMOVAL-NAMES-001） ----

// 消える直前まで画面に出ていた記録から名前を取る（取消・解除の報の字は使わない、P4-RN-AC01 (1)）。
function removalName(before: RuntimeDisplaySubject): DisplayRemovalName | null {
  const title = (value: string): DisplayRemovalName | null => value === "" ? null : { k: "title", text: cutText(value, WIRE_LIMITS.removalTitle) };
  const part = (value: string | null) => cutOrNull(filled(value), WIRE_LIMITS.removalPart);
  const code = (value: string | null) => bounded(filled(value), WIRE_LIMITS.rawText);
  if (before.current == null) return null;
  switch (before.unit) {
    case "U-E": case "U-F": case "U-Q": return null; // 一覧に載せるかも名前も、まとめの 1 か所の契約が決める（P4-RN-D-NO-NAME）
    case "U-W": return { k: "prefecture", code: code(before.current.prefecture) };
    case "U-T": {
      if ("stations" in before.current) return { k: "tsunami", cls: null };
      const held = new Set([...before.current.areas.map((area) => area.areaClass), ...before.current.unkeyedAreas.map((area) => classOf(area.kindCode))]);
      return { k: "tsunami", cls: TSUNAMI_ORDER.find((item) => held.has(item)) ?? null };
    }
    case "U-V": {
      const { current } = before;
      if ("title" in current) return title(current.title);
      if (current.effective !== "active") return null;
      return { k: "volcano", volcano: part(current.volcanoName), text: part("kind" in current ? current.kind.name : "phenomenon" in current ? current.phenomenon.name : null),
        family: code("variant" in current ? current.variant : null) };
    }
    case "U-Y": {
      const { name, title: text } = before.current;
      return { k: "typhoon", number: code(name.number), name: part(name.name), kana: part(name.nameKana), text: part(text) };
    }
    case "U-N": return "title" in before.current ? title(before.current.title) : null;
    case "U-L": case "U-R": case "U-B": case "U-M": return title(before.current.title);
  }
}

// 一覧の番号の元。津波は予報も観測も 1 つの津波の番号にする（P4-RN-AC02 (2)）。
const rowSubject = (value: RuntimeDisplaySubject): string => value.unit === "U-T" && value.current != null ? tsunamiSubject(value.current) : value.subject;
const tsunamiSubject = (value: Readonly<{ operation: Operation; eventId: string }>): string => `${value.operation}/VTSE41/${value.eventId}`;
// また画面に出た物を外す（P4-RN-AC03 (2)）。一覧に在る物は画面に無いので、前に無くて今在る差分だけを見る。
function withoutReturned(wire: DisplayRemovalWire, unit: UnitId, changes: readonly RuntimeDisplayChange[]): DisplayRemovalWire {
  const old = wire[unit];
  if (old == null || old.items.length === 0) return wire;
  const returned = new Set(changes.flatMap(({ before, after, operation }) => after?.current == null || before?.current != null ? [] : [sha256([unit, operation, rowSubject(after)])]));
  const items = old.items.filter((item) => !returned.has(item.ref.id));
  return items.length === old.items.length ? wire : { ...wire, [unit]: { ...old, items } };
}
// この公開で消えた物のうち載せる物。置き換えは新しい報が画面に在るので載せない。気象警報の府県の行だけは代わりのカードが無いので載せる（P4-RN-D-REPLACED）。
type Gone = Readonly<{ operation: Operation; subject: string; before: RuntimeDisplaySubject; reason: DisplayRemovalItem["reason"] }>;
function goneOf(unit: UnitId, changes: readonly RuntimeDisplayChange[], views: DisplayWireViews): readonly Gone[] {
  const gone = changes.flatMap((change): Gone[] => change.after != null || change.before?.current == null || change.removal === "expiredWhileStopped"
    || change.removal === "replaced" && unit !== "U-W" ? [] : [{ operation: change.operation, subject: rowSubject(change.before), before: change.before, reason: change.removal }]);
  if (gone.length === 0) return gone;
  return unit === "U-T" ? goneTsunamis(gone, views.tsunami) : unit === "U-N" ? goneNankai(gone, views.nankai) : gone;
}
// 予報も観測も画面から無くなった津波だけを 1 行にする。値は予報の物、予報が消えていなければ発表の新しい観測（同じ時刻なら海岸）の物（P4-RN-AC02 (1)(3)）。
function goneTsunamis(gone: readonly Gone[], view: TsunamiUnitView): readonly Gone[] {
  const rank = ({ before }: Gone): readonly [number, number] => before.unit === "U-T" && before.current != null && "stations" in before.current
    ? [updatedAtOf(before) ?? -Infinity, before.current.family === "VTSE51" ? 1 : 0] : [Infinity, 0];
  const rows = new Map<string, Gone>();
  for (const item of gone) {
    const held = rows.get(item.subject), [time, coast] = rank(item), [heldTime, heldCoast] = held == null ? [-Infinity, -1] : rank(held);
    if (time > heldTime || time === heldTime && coast > heldCoast) rows.set(item.subject, item);
  }
  // 津波が消えた公開でだけ、出ている記録（予報 512・観測 512×2 まで）を 1 度見る。射影の Map でなく view を見るのは、津波の表示が止まった後も決められるように。
  for (const shown of [...view.forecasts, ...view.observations]) rows.delete(tsunamiSubject(shown));
  return [...rows.values()];
}
// 1 つの報から作った現況と情報は、現況の 1 件にまとめる。情報だけが消えた時も、同じ報の現況がまだ出ていれば載せない（P4-RN-AC03 (4)）。
function goneNankai(gone: readonly Gone[], view: NankaiUnitView): readonly Gone[] {
  const report = ({ operation, eventId, source }: Readonly<{ operation: Operation; eventId: string; source: ReportRef }>) =>
    JSON.stringify([operation, eventId, source.family, source.reportDateTimeRaw, source.controlDateTimeRaw]);
  const shown = new Set(view.currents.map(report));
  const lost = new Set(gone.flatMap(({ before, reason }) => before.unit === "U-N" && before.current != null && "line" in before.current ? [`${reason} ${report(before.current)}`] : []));
  return gone.filter(({ before, reason }) => before.unit !== "U-N" || before.current == null || "line" in before.current
    || !shown.has(report(before.current)) && !lost.has(`${reason} ${report(before.current)}`));
}

export { NEW_PATH_FIXED_BOUND, WIRE_COUNTS, WIRE_LIMITS, cutText, projectDisplayWire };
export type { DisplayWireCounts, DisplayWireInput, DisplayWireResult, DisplayWireSource, DisplayWireState, DisplayWireVocabCounts, DisplayWireViews };
