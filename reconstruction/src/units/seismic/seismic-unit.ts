import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { MaterialValue, Operation } from "../../../contracts/p1-parser-boundary.types";
import type {
  ClockReading, WallBasis, DiagnosticDetails, FailureMark, JsonValue, NoticeEvidence, NoticeMark, PersistenceStatus, ReportRef, RuntimeDisplaySubject,
  RuntimeUnitDeadline, SubjectOutcome, SubjectUnavailable, UnreadableMark, DisplayRemoval,
} from "../../../contracts/p2-shared-runtime.types";
import type {
  CancelledSummary, EarthquakeContribution, EarthquakeEvent, EarthquakeEventView, EarthquakeFamily, LongPeriodSubject, PersistedSeismicUnit,
  SeismicDailyHistory, SeismicGuard, SeismicHypocenter, SeismicInput, SeismicIntensityItem, SeismicIntensityObservation, SeismicIntensityValue,
  SeismicIntent, SeismicNotificationPayload, SeismicRecentQuake, SeismicTsunamiComment, SeismicUnitCodec, SeismicUnitState,
  SeismicUnitStep, SeismicUnitView, SeismicUnreadableSite, StrongShakingHold,
} from "../../../contracts/p3-seismic-unit.types";
import type { UnitModule } from "../../../contracts/p3-unit-table.types";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, serializedEnvelope } from "../../checkpoint/checkpoint"; import { INPUT_ID_LIMIT, compareVersion, readReportRef, stepVersion } from "../../contracts-revision/version";
import { deliveryGrowth } from "../../notification-delivery/delivery-growth"; import { finite, isText, list, operationOf, record } from "../codec-base";
import {
  EARTHQUAKE_FAMILIES, EVENT_ID_LIMIT, INFO_RANK, REPORT_TIME_LIMIT, SERIAL_DIGITS, STAGE_LABEL, knownStage, lgRank, parseSeismic, safetyRank,
  validEventId, validReportTime, validSerial,
} from "../../domains/seismic/seismic";
import type { EarthquakeCandidate, LongPeriodCandidate, SeismicCandidate } from "../../domains/seismic/seismic";
import {
  FAILURE_MARKS_MAX_BYTES, applyIntentUpdate, cancelText, failureNoticeId, freshState, heard, markNotice, noticeId, noticeKind, noticeMarkBytes, noticed,
  raiseEvidence, readFailureMarks, readIntentState, readNoticeMark, restoreStarted, shown, updateEvidence,
  versionDigest,
} from "../notice-mark";
import { PENDING_MARK_BYTES, cachedMin } from "../expiry";
import {
  RAW_BUDGET, droppedIn, fitRawBudget, markView, rawTotal, rawTotalBy, readUnreadableMark, recordRawBytes, stripRaw, unreadableMarkBytes,
} from "../unreadable";
import type { RawPlan } from "../unreadable";

// P3-UNIT-Q-001（C7、I-U-Q）: U-Q の意味・当日履歴・通知・容量・codec・射影。

const SCHEMA = "p3-seismic-unit-v12" as const;
const OPERATIONS = ["normal", "training", "test"] as const;
// P3-C7-CAPACITY=A・P3-C7-RES-01・RET-01〜05。
const EVENT_LIMIT = 1024, LONG_PERIOD_LIMIT = 256;
const encoder = new TextEncoder();
// P3-VM-AC08（作者裁定 2026-10-21 午後）: 強震保持の事実の予算は、1024 件の全部の寄与に印が付く最悪の場合まで旧い形のまま守る。寄与 1 つの増え分の
// 上界は、読み戻しの上限いっぱいの欄の ReportRef の未確認の印 1 つと、寄与の source と容量不足の印の source の Control/DateTime。予算と器の両方に足す。
const LONGEST_REF: ReportRef = { inputId: "i".repeat(INPUT_ID_LIMIT), origin: "recovery", operation: "training", family: "VXSE53",
  subject: `training/VXSE53/${"E".repeat(EVENT_ID_LIMIT)}`, reportDateTimeRaw: "0".repeat(REPORT_TIME_LIMIT),
  controlDateTimeRaw: "0".repeat(REPORT_TIME_LIMIT), serialRaw: "9".repeat(SERIAL_DIGITS),
  infoTypeRaw: [...INFO_RANK.keys()].reduce((a, b) => encoder.encode(b).byteLength > encoder.encode(a).byteLength ? b : a) };
const sizeOf = (text: string) => encoder.encode(text).byteLength;
const HOLD_GROWTH = EVENT_LIMIT * EARTHQUAKE_FAMILIES.length * (sizeOf(`,"unconfirmed":${JSON.stringify(LONGEST_REF)}`)
  + 2 * sizeOf(`,"controlDateTimeRaw":"${LONGEST_REF.controlDateTimeRaw}"`));
// P3-NL-D-CAPACITY=A: 通知の印は寄与（1024×4）と長周期（256）の全部に付く最悪の場合まで、器と下の 2 つの予算に足す（印は取消記憶にも
// 強震保持の event にも残る）。外した終端 intent の予算 131,072（P3-NL-AC05 (2)）は器から引く。
const MARK_BYTES = noticeMarkBytes("notice"), CONTRIBUTION_MARKS = EVENT_LIMIT * EARTHQUAKE_FAMILIES.length * MARK_BYTES;
const NOTICE_GROWTH = CONTRIBUTION_MARKS + LONG_PERIOD_LIMIT * MARK_BYTES;
const RECENT_LIMIT: Readonly<Record<Operation, number>> = { normal: 256, training: 9, test: 9 }, COUNTED_LIMIT = 2048; // P4-UQR3-D-LIMIT=A（訓練・試験は 9 のまま、DS-QROW-52）
// P3-QC-AC05 (2)(3)・Q-QC-BYTES (3): 退去できない記録に本契約が足す欄の最悪の分。取り消した地震の一覧の印（震源名 64 文字・発生時刻 40 文字を
// 1 文字 3 byte）、当日の数えた組の段階（`["id",9]` は `"id"` より 4 byte 多い）、記憶にも残る守りの欄（from は有限な数の JSON の最長 25 文字）。
const SUMMARY_BYTES = sizeOf(`,"cancelledSummary":${JSON.stringify({ hypocenterName: "あ".repeat(64), originTimeRaw: "あ".repeat(40) })}`);
const GUARD_BYTES = sizeOf(`,"guard":${JSON.stringify({ from: -0.0000012345678901234567, on: 3 })}`); // P4-DW-AC16 (3)・P4-UQR-AC04 (2): 24 時間の行（P4-UQR3-RES-01: 通常 256・訓練と試験 9 行）の全欄の上限いっぱいを、復元の境界と同じ字の長さの単位で 1 字 6 byte（escape の最悪）に数え、283_209 の中にある P3-C7 の当日の行（5 行×3 区分、1 行 1,206 byte）を引く
const RECENT_GROWTH = OPERATIONS.reduce((sum, operation) => sum + RECENT_LIMIT[operation], 0) * (sizeOf(JSON.stringify({ depth: { kind: "text", value: "\u0001".repeat(32), raw: "\u0001".repeat(32) }, magnitudeDescription: "\u0001".repeat(32), tsunamiComment: "\u0001".repeat(128), strongest: Array.from({ length: 8 }, () => "99999999"), omittedStrongest: Number.MAX_SAFE_INTEGER, tsunamiCodes: Array.from({ length: 4 }, () => "9999"), omittedTsunamiCodes: Number.MAX_SAFE_INTEGER, overseas: false })) - 1 + sizeOf(JSON.stringify({ eventId: "E".repeat(40), originTimeRaw: "\u0001".repeat(40), reportDateTimeRaw: "\u0001".repeat(40), hypocenterName: "\u0001".repeat(64), magnitude: { kind: "text", value: "\u0001".repeat(32), raw: "\u0001".repeat(32) }, maxInt: { kind: "fromTo", from: { kind: "text", value: "\u0001".repeat(32), raw: "\u0001".repeat(32) }, to: { kind: "text", value: "\u0001".repeat(32), raw: "\u0001".repeat(32) } }, cancelled: false })) + 1) - OPERATIONS.length * 5 * 1_206; const MEMORY_GROWTH = EVENT_LIMIT * SUMMARY_BYTES + OPERATIONS.length * COUNTED_LIMIT * (sizeOf('["",-1,-9007199254740991]') - sizeOf('""')) /* P4-UQR3-D-PAIR-TIME: 組の時刻は負も通すので符号を含む最長 */
  + (EVENT_LIMIT + LONG_PERIOD_LIMIT) * GUARD_BYTES + RECENT_GROWTH;
// 4 MiB に、同時最大状態の Control/DateTime と印の分（121,513）と強震保持の増え分を足す。Q-QC-DECIDED (1): 退去できない記録の増えと同じ分だけ広げる。
// P3-UM-RES-09: 読めない所の印（寄与 1024×4 と長周期 256 の全部）・原文の予算・カードの分も足す。P3-SEV-RES-01: 全部の記録に付く保留の印の分も足す。
const GENERATION_LIMIT = 4_194_304 + 121_513 + EVENT_LIMIT * 1_833 + LONG_PERIOD_LIMIT * 530 + 283_209 + (EVENT_LIMIT * 4 + LONG_PERIOD_LIMIT) * 49 - 1_470_281 + HOLD_GROWTH + NOTICE_GROWTH + FAILURE_MARKS_MAX_BYTES - 131_072 + MEMORY_GROWTH
  + (EVENT_LIMIT * EARTHQUAKE_FAMILIES.length + LONG_PERIOD_LIMIT) * unreadableMarkBytes("unreadable") + RAW_BUDGET + UNREADABLE_CARDS_MAX_BYTES
  + (EVENT_LIMIT + LONG_PERIOD_LIMIT) * PENDING_MARK_BYTES;
const PENDING_ITEMS = 128, PENDING_BYTES = 131_072;
// I-U-Q.capacityReserve: 取消・期限切れの記憶だけの記録と当日履歴の上限。P3-VM-AC08: 取消記憶の ReportRef（1024×4＋256 件）に
// controlDateTimeRaw の 49 byte を足した予約。
const RESERVE_BYTES = EVENT_LIMIT * 1_833 + LONG_PERIOD_LIMIT * 530 + 283_209 + (EVENT_LIMIT * 4 + LONG_PERIOD_LIMIT) * 49 + NOTICE_GROWTH + MEMORY_GROWTH;
// P3-QC-AC03 (2): 畳んだ印 `,"folded":"<16 桁>"`。生きている記録にだけ付き、外した観測点より必ず小さいので器に足さない（Q-QC-BYTES (5)）。
const FOLDED_BYTES = sizeOf(`,"folded":"${"0".repeat(16)}"`);
// P3-C7-SEM-01〜06。
const EVENT_RETAIN_MS = 86_400_000, LONG_PERIOD_RETAIN_MS = 129_600_000, HOLD_MS = 43_200_000, DAY_MS = 86_400_000;
// P3-QC-SEM-01（守る 24 時間）・SEM-02（期限切れの記憶の長さ、P3-QC-D-EXPIRED-MEMORY=A）。
const GUARD_MS = 86_400_000, MEMORY_MS = 21_600_000;
const TTL = { desktop: 180_000, sound: 60_000 } as const;
const FAMILY_ORDER: Readonly<Record<EarthquakeFamily, number>> = { VXSE51: 0, VXSE52: 1, VXSE53: 2, VXSE61: 3 };

type Shown = EarthquakeEvent | LongPeriodSubject;
type Level = SeismicNotificationPayload["level"];
type InternalStep = Omit<SeismicUnitStep, "displayChanges" | "confirmationEvidence">;
type Change = readonly [before: Shown | null, after: Shown | null, removal?: DisplayRemoval, dueWallMs?: number]; // removal・dueWallMs: 表示から外す変化の理由と表示の期限（P4-RL-AC02・AC04 (4)）
// uncovered: この受信が印に結び付けられない取りこぼしを作った（unit/operation の未確認へ、P3-CC-AC02）。
type Result = Readonly<{ step: InternalStep; changes: readonly Change[]; uncovered?: boolean }>;
type Daily = SeismicUnitState["daily"];

const isEvent = (value: Shown): value is EarthquakeEvent => "contributions" in value;
const eventKey = (operation: Operation, eventId: string): string => `${operation}/earthquake/${eventId}`;
const keyOf = (value: Shown): string => isEvent(value) ? eventKey(value.operation, value.eventId) : value.subject;
const reportMs = (source: ReportRef): number => Date.parse(source.reportDateTimeRaw);
const visible = (value: Shown | null): boolean => value != null
  && (isEvent(value) ? value.contributions.some((item) => item.effective === "active") : value.effective === "active");
// P3-SEV-AC02: 保留の印のある記録は表示に出ない。守り・RESERVE・容量の段・当日の履歴は visible（active の寄与を持つ記録）で読む。
const onScreen = (value: Shown | null): boolean => visible(value) && value?.expiryPending !== true;
// 取消・期限切れの記憶だけの記録（P3-C7-CAPACITY の (4)。byte の超過では退去せず、予約の超過では退去する、P3-SEISMIC-RESERVE-CLOSE-001）。
const memoryOnly = (value: Shown): boolean => !visible(value);
// P3-QC-AC08: 期限切れの記憶（件数の超過で取消記憶より先に退去する、Q-QC-DECIDED (9)）。
const expiredMemory = (value: Shown): boolean => !visible(value)
  && (isEvent(value) ? value.contributions.some((item) => item.effective === "expired") : value.effective === "expired");
// P3-QC-AC07 (1): 取り消された地震（寄与が全部 cancelled）。件数を引く・一覧の印・decode の条件はこの 1 つ。
const allCancelled = (value: EarthquakeEvent): boolean => value.contributions.every((item) => item.effective === "cancelled");
// view の earthquakes に載る記録（active か取り消した地震の一覧の印を持つ、P3-QC-AC07 (4)）。
const listed = (value: Shown | null): boolean => value != null && (onScreen(value) || isEvent(value) && value.cancelledSummary != null);

// ---- byte の加算（I-U-Q.computation。受信 1 回で state 全体を直列化しない） ----

const byteCache = new WeakMap<object, number>();
function bytes(value: object): number {
  let size = byteCache.get(value);
  if (size == null) { size = Buffer.byteLength(JSON.stringify(value)); byteCache.set(value, size); }
  return size;
}
const commas = (length: number) => Math.max(length - 1, 0);
// event は寄与ごとの加算（311 KB の寄与を持つ event の続報で全寄与を直列化し直さない）。
function contentBytes(value: Shown): number {
  if (!isEvent(value)) return bytes(value);
  let size = byteCache.get(value);
  if (size == null) {
    size = bytes({ ...value, contributions: [] }) + commas(value.contributions.length)
      + value.contributions.reduce((sum, item) => sum + bytes(item), 0);
    byteCache.set(value, size);
  }
  return size;
}
// P3-SEV-AC06: 見えて印の無い記録は入力なしで付く印の分を予約に含める（受理の fit と decode の上限、退去の引き算が同じ和を読む）。
// byteCache は実 byte のまま（foldedBytes が読む）。
const shownBytes = (value: Shown): number => contentBytes(value) + (onScreen(value) ? PENDING_MARK_BYTES : 0);
const sumCache = new WeakMap<readonly unknown[], number>();
function listBytes<T>(values: readonly T[], size: (value: T) => number): number {
  let total = sumCache.get(values);
  if (total == null) { total = 2 + commas(values.length) + values.reduce((sum, item) => sum + size(item), 0); sumCache.set(values, total); }
  return total;
}
// counted は付け替えのたびに前の配列の byte から 1 組分を足し引きする（2048 組を毎回直列化しない）。
type Counted = SeismicDailyHistory["counted"];
const pairBytes = (pair: Counted[number]) => sizeOf(JSON.stringify(pair));
function countedBytes(values: Counted): number {
  return listBytes(values, pairBytes);
}
function historyBytes(value: SeismicDailyHistory): number {
  let size = byteCache.get(value);
  if (size == null) {
    size = bytes({ ...value, counted: [], recent: [] }) - 4 + countedBytes(value.counted)
      + listBytes(value.recent, bytes);
    byteCache.set(value, size);
  }
  return size;
}
const DAILY_KEYS = encoder.encode(JSON.stringify({ normal: 0, training: 0, test: 0 })).byteLength - 3;
function dailyBytes(daily: Daily): number {
  return DAILY_KEYS + historyBytes(daily.normal) + historyBytes(daily.training) + historyBytes(daily.test);
}
const intentBytes = (values: readonly SeismicIntent[]) => listBytes(values, bytes);
// 配送の更新で pending が伸びうる分の予約（P3-INTENT-UPDATE-RESERVE-001）。listBytes は配列だけで和を cache するので、予約は横で足す。
// 無いと上限ちょうどの pending が更新で伸び、decode が拒否する。
// 世代の計量でもこの別走査のままにする（intentBytes の sumCache は配列だけが鍵で、size 関数を混ぜると前の和が返る）。
function reserve(values: readonly SeismicIntent[]): number {
  return values.reduce((sum, item) => item.disposition === "pending" ? sum + deliveryGrowth(item) : sum, 0);
}
const emptyEnvelopeBytes = serializedEnvelope({ schemaVersion: SCHEMA, unit: "U-Q", generation: 0, capturedAt: 0,
  payload: { schemaVersion: SCHEMA, earthquakes: [], longPeriods: [], daily: {}, intents: [], failureMarks: [] }, sha256: "0".repeat(64) }).byteLength + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES; // P3-VM-AC06・P3-NL-AC14 (7)・P3-UM-AC11 (10): envelope の inputBoundary・losses・カードの最大（器からは引かない）
// 62: generation と capturedAt が 0 から 32 桁まで伸びる分（U-F・U-T と同じ予約）。
function generationBytes(earthquakes: readonly EarthquakeEvent[], longPeriods: readonly LongPeriodSubject[], daily: Daily,
  intents: readonly SeismicIntent[], failureMarks: readonly FailureMark[]): number {
  return emptyEnvelopeBytes + 62 - 8 + listBytes(earthquakes, shownBytes) + listBytes(longPeriods, shownBytes)
    + dailyBytes(daily) + intentBytes(intents) + reserve(intents) + listBytes(failureMarks, bytes) - 2;
}

// 退去できない記録（取消記憶だけの event・長周期と当日履歴）の byte。配列に結び付けて持つ（受信ごとに直列化しない）。
const reserveCache = new WeakMap<readonly Shown[], number>();
function memoryBytes(values: readonly Shown[]): number {
  let total = reserveCache.get(values);
  if (total == null) { total = values.reduce((sum, item) => memoryOnly(item) ? sum + shownBytes(item) : sum, 0); reserveCache.set(values, total); }
  return total;
}
function reservedBytes(earthquakes: readonly EarthquakeEvent[], longPeriods: readonly LongPeriodSubject[], daily: Daily): number {
  return memoryBytes(earthquakes) + memoryBytes(longPeriods) + dailyBytes(daily);
}

// ---- 期限（I-U-Q.deadlines） ----

const deadlineCache = new WeakMap<readonly object[], number>();
function minOf<T extends object>(values: readonly T[], at: (value: T) => number): number {
  let min = deadlineCache.get(values);
  if (min == null) { min = values.reduce((least, item) => Math.min(least, at(item)), Infinity); deadlineCache.set(values, min); }
  return min;
}
const eventDeadline = (value: EarthquakeEvent) => Math.min(value.retainUntil, value.strongHold?.until ?? Infinity);
// P3-EF-AC11 (2): 根拠で当てない種類を比べないよう、表示の期限と保留の記録の最小を別の cache で持つ（minOf は配列だけが鍵）。
const displayMin = cachedMin<Shown>((item) => onScreen(item) ? item.retainUntil : Infinity);
const pendingMin = cachedMin<Shown>((item) => item.expiryPending === true ? 0 : Infinity);
// P4-UQR3-D-WINDOW・AC03: 行の期限は鍵の時刻、組の期限は組の時刻の＋24 時間で、区分の次の期限はその最小（0 時は期限にならない。最小は配列ごとに覚える、deadlineAt は毎 step 走る）。期限の入力は期限の来た行と組だけを外し（上限のある一括の O(n)）、外した組の段階が最大以上のときだけ残りの組から最大震度を数え直す（I4）。
const JST_MS = 32_400_000;
const historyDeadline = (history: SeismicDailyHistory): number => Math.min(minOf(history.recent, rowMs), minOf(history.counted, (pair) => pair[2])) + DAY_MS;
function expireHistory(history: SeismicDailyHistory, now: number): SeismicDailyHistory {
  const recent = history.recent.filter((row) => rowMs(row) + DAY_MS > now), counted = history.counted.filter((pair) => pair[2] + DAY_MS > now), top = history.maxInt == null ? null : knownStage(history.maxInt);
  const rest = top != null && history.counted.some((pair) => pair[2] + DAY_MS <= now && pair[1] >= top) ? counted.reduce((max, [, stage]) => Math.max(max, stage), -1) : null;
  if (counted.length !== history.counted.length) sumCache.set(counted, countedBytes(history.counted) - history.counted.reduce((sum, pair) => pair[2] + DAY_MS > now ? sum : sum + pairBytes(pair), 0) - commas(history.counted.length) + commas(counted.length)); return { maxInt: rest == null ? history.maxInt : rest < 0 ? null : stageText(rest), counted: counted.length === history.counted.length ? history.counted : counted, recent: recent.length === history.recent.length ? history.recent : recent }; // AC07 (2): 残った組は数え直さず、外した組の byte を引く
}
function dailyDeadline(daily: Daily): number {
  return Math.min(...OPERATIONS.map((operation) => historyDeadline(daily[operation])));
}
function deadlineAt(state: SeismicUnitState): number {
  return Math.min(minOf(state.earthquakes, eventDeadline), minOf(state.longPeriods, (item) => item.retainUntil),
    dailyDeadline(state.daily), minOf(state.intents, (item) => item.expiresAt), minOf(state.failureMarks, (item) => item.until));
}
function nextDeadline(state: SeismicUnitState): RuntimeUnitDeadline | null {
  const at = deadlineAt(state);
  return at === Infinity ? null : { wallTimeMs: at, monotonicMs: null };
}
function dirty(persistence: PersistenceStatus, monotonicMs: number): PersistenceStatus {
  const progress = { ...persistence, currentGeneration: persistence.currentGeneration + 1,
    dirtySince: persistence.dirtySince ?? monotonicMs };
  return persistence.kind === "saved" ? { ...progress, kind: "pending" } : progress;
}
function idle(state: SeismicUnitState): InternalStep {
  return { state, nextDeadline: nextDeadline(state), decisions: [], intents: [], outcomes: [], diagnostics: [] };
}

// ---- 公開事実（I-U-Q.earthquakeSemantics・originTime） ----

// active で ReportDateTime が最も新しい寄与（同時刻は order の先）。事実を持たない寄与は数えない。
function newest(event: EarthquakeEvent, order: readonly EarthquakeFamily[], has: (item: EarthquakeContribution) => boolean):
  EarthquakeContribution | null {
  let best: EarthquakeContribution | null = null;
  for (const item of event.contributions) {
    if (item.effective !== "active" || !order.includes(item.family) || !has(item)) continue;
    if (best == null) { best = item; continue; }
    const time = reportMs(item.source) - reportMs(best.source);
    if (time > 0 || time === 0 && order.indexOf(item.family) < order.indexOf(best.family)) best = item;
  }
  return best;
}
function originOf(event: EarthquakeEvent): string | null {
  return newest(event, ["VXSE61", "VXSE53", "VXSE52"], (item) => item.hypocenter?.originTimeRaw != null)?.hypocenter?.originTimeRaw
    ?? newest(event, ["VXSE51"], (item) => item.targetDateTimeRaw != null)?.targetDateTimeRaw ?? null;
}
const factsCache = new WeakMap<EarthquakeEvent, EarthquakeEventView>();
// 公開事実の全部（観測点まで）。事実の変化・強震保持・当日履歴はこれで決める。
function factsOf(event: EarthquakeEvent): EarthquakeEventView {
  let view = factsCache.get(event);
  if (view != null) return view;
  const hypocenter = newest(event, ["VXSE61", "VXSE53", "VXSE52"], (item) => item.hypocenter != null)?.hypocenter ?? null;
  const intensity = newest(event, ["VXSE53", "VXSE51"], (item) => item.intensity != null)?.intensity ?? null;
  // 津波の有無は VXSE52/53 の新しい方、どちらも無いときだけ VXSE51（評価ではない）。VXSE61 からは取らない。
  const comment = newest(event, ["VXSE53", "VXSE52"], () => true) ?? newest(event, ["VXSE51"], () => true);
  const tsunamiFamily = comment?.tsunamiComment == null ? null : comment.family === "VXSE61" ? null : comment.family;
  view = { subject: eventKey(event.operation, event.eventId), eventId: event.eventId, operation: event.operation,
    sources: event.contributions.filter((item) => item.effective === "active").map((item) => item.source),
    originTimeRaw: originOf(event), hypocenter, intensity, tsunamiComment: tsunamiFamily == null ? null : comment?.tsunamiComment ?? null,
    tsunamiCommentFamily: tsunamiFamily, strongHold: event.strongHold };
  factsCache.set(event, view);
  return view;
}
// view には観測点（IntensityStation）を載せない。全件は state の寄与に残す。urgent の owner は入力ごとに U-Q の view を publisher へ
// 複製して送るので、観測点 1,248 点の event が積もると EEW の待ちが 40 ms を超えた（P3-C7-AC12、台帳 63）。
const VIEW_LEVELS: ReadonlySet<SeismicIntensityItem["level"]> = new Set(["pref", "area", "city"]);
const shownIntensity = new WeakMap<SeismicIntensityObservation, SeismicIntensityObservation>();
const viewCache = new WeakMap<EarthquakeEvent, EarthquakeEventView>();
function eventView(event: EarthquakeEvent): EarthquakeEventView {
  let view = viewCache.get(event);
  if (view != null) return view;
  const facts = factsOf(event);
  let intensity = facts.intensity == null ? null : shownIntensity.get(facts.intensity) ?? null;
  if (facts.intensity != null && intensity == null) {
    intensity = { ...facts.intensity, items: facts.intensity.items.filter((item) => VIEW_LEVELS.has(item.level)) };
    shownIntensity.set(facts.intensity, intensity);
  }
  // P3-UM-AC10: active の寄与の印を family の順に写す（原文の本文は渡さない）。
  const marks = event.contributions.flatMap((item) => item.effective === "active" && item.unreadable != null
    ? [{ family: item.family, ...markView(item.unreadable) }] : []);
  view = { ...facts, intensity, ...event.unavailable == null ? {} : { unavailable: event.unavailable },
    ...event.cancelledSummary == null ? {} : { cancelledSummary: event.cancelledSummary }, ...marks.length === 0 ? {} : { unreadableView: marks } };
  viewCache.set(event, view);
  return view;
}
const FACT_FIELDS = ["originTimeRaw", "hypocenter", "intensity", "tsunamiComment", "tsunamiCommentFamily", "strongHold"] as const;
function changedFacts(before: EarthquakeEventView | null, after: EarthquakeEventView): string[] {
  return FACT_FIELDS.filter((field) => !isDeepStrictEqual(before?.[field] ?? null, after[field]))
    .map((field) => field === "tsunamiCommentFamily" ? "tsunamiComment" : field === "originTimeRaw" ? "hypocenter" : field)
    .filter((field, index, list) => list.indexOf(field) === index);
}

// I-U-Q.strongHold（P3-C7-INTENSITY-CARRY=A）: event が導いた全体 MaxInt が既知の段階の 7 になった採用で作り、既知の段階で 7 未満に
// なったとき・震度を持つ active の寄与が無くなったとき・until の到来だけで外れる。新しい報で延ばさず、発生時刻が変わったときだけ計算し直す。
function holdOf(before: StrongShakingHold | null, view: EarthquakeEventView, candidate: EarthquakeCandidate, now: number): StrongShakingHold | null {
  if (view.intensity == null) return null;
  const stage = knownStage(view.intensity.maxInt);
  if (stage != null && stage < 9) return null;
  const origin = view.originTimeRaw;
  if (before != null) {
    if (origin == null || origin === before.originTimeRaw) return before;
    const until = Date.parse(origin) + HOLD_MS;
    return Number.isFinite(until) && until > now ? { ...before, originTimeRaw: origin, until } : null;
  }
  if (stage !== 9 || origin == null) return null;
  const until = Date.parse(origin) + HOLD_MS;
  if (!Number.isFinite(until) || until <= now) return null;
  const { family, reportDateTimeRaw, serialRaw, infoTypeRaw } = candidate.source;
  return { originTimeRaw: origin, until, establishedBy: { family, reportDateTimeRaw, serialRaw, infoTypeRaw } };
}

// ---- 守る線（P3-QC-AC01、H35） ----

// 線の判定: true は線以上、false は既知の値で線より下、null は外さない値（unknown・欠け・上限の無い range・表に無い値、(3)(c)）。
function aboveLine(value: SeismicIntensityValue | undefined, rank: (value: SeismicIntensityValue) => number | null, line: number): boolean | null {
  const found = value == null ? null : rank(value);
  if (value == null || found == null) return null;
  if (found >= line) return true;
  const open = value.kind === "range" ? value.bound === "lower" : value.kind === "fromTo" && rank(value.to) == null;
  return open ? null : false;
}
const ON = [0, 1, 2, 3] as const;
// bit ごとに: 根拠になれる active の寄与が無ければ外し（(3)(b)）、線以上なら立て、既知の値で線より下なら外す。
function nextOn(on: number, bit: 1 | 2, judged: boolean | null, capable: boolean): number {
  return !capable || judged === false ? on & ~bit : judged === true ? on | bit : on;
}
function eventOn(prior: number, event: EarthquakeEvent): SeismicGuard["on"] {
  const active = event.contributions.filter((item) => item.effective === "active");
  if (active.length === 0) return 0;
  const intensity = factsOf(event).intensity;
  const on = nextOn(prior, 1, aboveLine(intensity?.maxInt, safetyRank, 5), active.some((item) => item.family === "VXSE51" || item.family === "VXSE53"));
  return ON[nextOn(on, 2, aboveLine(intensity?.maxLgInt, lgRank, 2), active.some((item) => item.family === "VXSE53")) & 3];
}
function longPeriodOn(prior: number, value: LongPeriodSubject): SeismicGuard["on"] {
  return value.effective !== "active" ? 0 : ON[nextOn(prior & 2, 2, aboveLine(value.intensity?.maxLgInt, lgRank, 2), true) & 3];
}
// (2): from は記録を作る採用で 1 度だけ決める（同じ operation・EventID の相手の記録の from、無ければその報の発生時刻、読めなければ
// ReportDateTime）。training/test は守らない（(5)）。値が同じなら前の参照を返す。
function guardOf(operation: Operation, prior: SeismicGuard | undefined, partner: number | undefined, origin: string | null,
  reportDateTimeMs: number, on: (prior: number) => SeismicGuard["on"]): SeismicGuard | undefined {
  if (operation !== "normal") return undefined;
  const parsed = origin == null ? NaN : Date.parse(origin);
  const from = prior?.from ?? partner ?? (Number.isFinite(parsed) ? parsed : reportDateTimeMs);
  const next = on(prior?.on ?? 0);
  return prior != null && prior.from === from && prior.on === next ? prior : { from, on: next };
}
// 同じ operation・EventID の相手の記録（event なら長周期、長周期なら event）の from（索引の参照 1 回、Q-QC-COST (1)）。
function partnerFrom(state: SeismicUnitState, operation: Operation, eventId: string, ofEvent: boolean): number | undefined {
  return ofEvent ? state.longPeriods[indexOf(state.longPeriods, `${operation}/VXSE62/${eventId}`) ?? -1]?.guard?.from
    : state.earthquakes[indexOf(state.earthquakes, eventKey(operation, eventId)) ?? -1]?.guard?.from;
}
// 守る単位は operation・EventID（event と長周期を合わせて 1 つの地震、(1)(2)）。
type Quake = { records: Shown[]; from: number; on: boolean };
const quakeKey = (value: Shown): string => `${value.operation}/${value.eventId}`;
function quakesOf(values: readonly Shown[]): Map<string, Quake> {
  const found = new Map<string, Quake>();
  for (const item of values) {
    if (item.operation !== "normal" || item.guard == null) continue;
    const key = quakeKey(item);
    const entry = found.get(key) ?? { records: [], from: item.guard.from, on: false };
    entry.records.push(item);
    if (visible(item) && item.guard.on !== 0) entry.on = true;
    found.set(key, entry);
  }
  return found;
}
// (3)(a): verified でない時計の入力では from＋24 時間を過ぎたと見えても期限の内として扱う。
const guarded = (entry: Quake | undefined, now: number, verified: boolean): boolean =>
  entry != null && entry.on && (!verified || now < entry.from + GUARD_MS);

// ---- 観測点の畳み（P3-QC-AC03） ----

const isStation = (item: SeismicIntensityItem): boolean => item.level === "station";
const stationsOf = (value: SeismicIntensityObservation | null): readonly SeismicIntensityItem[] => value?.items.filter(isStation) ?? [];
const fingerprint = (items: readonly SeismicIntensityItem[]): string =>
  createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 16);
function withoutStations(value: SeismicIntensityObservation | null): SeismicIntensityObservation | null {
  return value == null ? null : { ...value, items: value.items.filter((item) => !isStation(item)) };
}
// (3)(b)(c): 受けた報の観測点の列が畳んだ印と同じか。
const refolds = (folded: string | undefined, value: SeismicIntensityObservation | null): boolean =>
  folded != null && fingerprint(stationsOf(value)) === folded;
// 畳んだ後の byte は外す要素の byte の和で引く（記録を直列化し直さない、P3-QC-AC11 (1)）。観測点の無い記録は null。
function foldedBytes(before: number, value: SeismicIntensityObservation, stations: readonly SeismicIntensityItem[]): number {
  return before - stations.reduce((sum, item) => sum + bytes(item), 0) - commas(value.items.length)
    + commas(value.items.length - stations.length) + FOLDED_BYTES;
}
function foldContribution(item: EarthquakeContribution): EarthquakeContribution | null {
  const stations = stationsOf(item.intensity);
  if (item.intensity == null || stations.length === 0) return null;
  const after = { ...item, intensity: withoutStations(item.intensity), folded: fingerprint(stations) };
  byteCache.set(after, foldedBytes(bytes(item), item.intensity, stations));
  return after;
}
function foldEvent(value: EarthquakeEvent): EarthquakeEvent | null {
  const contributions = value.contributions.map((item) => foldContribution(item) ?? item);
  return contributions.every((item, at) => item === value.contributions[at]) ? null : { ...value, contributions };
}
function foldLongPeriod(value: LongPeriodSubject): LongPeriodSubject | null {
  const stations = stationsOf(value.intensity);
  if (value.intensity == null || stations.length === 0) return null;
  const after = { ...value, intensity: withoutStations(value.intensity), folded: fingerprint(stations) };
  byteCache.set(after, foldedBytes(bytes(value), value.intensity, stations));
  return after;
}

// ---- 当日履歴（P3-C7-DAILY=A・P3-C7-DAILY-BASIS=B） ----

const EMPTY_HISTORY: SeismicDailyHistory = { maxInt: null, counted: [], recent: [] };
const EMPTY_GENERATION = generationBytes([], [], { normal: EMPTY_HISTORY, training: EMPTY_HISTORY, test: EMPTY_HISTORY }, [], []);
// 切り詰めでサロゲートの対を割らない（割ると JSON で \uXXXX の 6 byte になり、予約の式の 1 文字 3 byte を超える）。
const cut = (value: string, limit: number) => {
  if (value.length <= limit) return value;
  const head = value.slice(0, limit);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
};
function boundValue(value: MaterialValue): MaterialValue {
  if (value.kind === "missing") return value;
  if (value.kind === "text") return { ...value, value: cut(value.value, 32), raw: cut(value.raw, 32) };
  return { ...value, raw: cut(value.raw, 32) };
}
function boundIntensity(value: SeismicIntensityValue): SeismicIntensityValue {
  return value.kind === "fromTo" ? { kind: "fromTo", from: boundValue(value.from), to: boundValue(value.to) } : boundValue(value);
}
const boundTime = (value: string | null) => value == null || value.length > 40 ? null : value; const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/; const rowMs = (row: SeismicRecentQuake): number => ((text) => ((at) => Number.isFinite(at) ? at : -Infinity)(text != null && ISO_TIME.test(text) ? Date.parse(text) : Number.NaN))(row.originTimeRaw ?? row.reportDateTimeRaw); const byRecent = (a: SeismicRecentQuake, b: SeismicRecentQuake): number => { const [x, y] = [rowMs(a), rowMs(b)]; return x > y ? -1 : x < y ? 1 : a.eventId > b.eventId ? -1 : a.eventId < b.eventId ? 1 : 0; }; // P4-UQR-D-KEY・D-TIE=A: 行の並び（rowMs は行の鍵で、行の期限と復元の確かめも読む）。鍵は行の発生時刻（無ければ報の時刻）の降順で読めなければ最も古い、同じ鍵は EventID の字（UTF-16）の降順。時差を明示した ISO の形で、Date.parse が有限の値を返す字だけを読む（時差の無い字は process のタイムゾーンで読まれ、復元の並びの確かめが機械で変わる）。引き算にしない（読めない鍵どうしが NaN になる）
// counted（最大 2048 組）は配列に結び付けた索引で引く（受信ごとに配列を走査しない、I-U-Q.computation）。
const countedCache = new WeakMap<Counted, ReadonlyMap<string, number>>();
function countedIndex(values: Counted): ReadonlyMap<string, number> {
  let found = countedCache.get(values);
  if (found == null) { found = new Map(values.map(([eventId], at) => [eventId, at])); countedCache.set(values, found); }
  return found;
}
// 付け替えた配列の byte を前の配列の byte から数える。
function withPairs(next: Counted, previous: Counted, added: Counted[number] | null, removed: Counted[number] | null): Counted {
  sumCache.set(next, countedBytes(previous) + (added == null ? 0 : pairBytes(added)) - (removed == null ? 0 : pairBytes(removed))
    + commas(next.length) - commas(previous.length)); // D-PAIR: 区切りは新旧の長さの差で数える（長さ 1 の配列での書き換えで 1 byte ずれない）
  return next;
}
const stageText = (stage: number): MaterialValue => ({ kind: "text", value: STAGE_LABEL[stage], raw: STAGE_LABEL[stage] });

// P4-UQR3-AC01〜AC03: 受信では行も組も外さない（外すのは確かめた時計の期限の入力だけ、expireHistory）。verified は読まない（日の切替えが無くなった）。
function nextHistory(history: SeismicDailyHistory, candidate: EarthquakeCandidate, before: EarthquakeEvent | null, after: EarthquakeEvent,
  now: number, verified: boolean): SeismicDailyHistory {
  const report = reportMs(candidate.source); // 窓の判定 J24 の上の端（I9: 行は記録より長く残らない）
  const base = history;
  let next = base;
  // P3-QC-AC07 (2)(3): 寄与が全部取消になった採用で、数えた地震なら組を外し（件数は組の数、P4-UQR3-D-COUNT-CAP）、最大震度を数え直す。
  // 数え直しは外した段階が最大以上のときだけ組を 1 回なめる（Q-QC-COST (4)）。
  // 容量で退去された記録（before が null）の取消も、counted に残る地震なら引く（記録の無い取消に一覧の印は付けない、settled）。
  const at = (before == null || !allCancelled(before)) && allCancelled(after) ? countedIndex(base.counted).get(candidate.eventId) : undefined;
  if (at != null) {
    const pair = base.counted[at];
    const pairs = withPairs(base.counted.filter((_, index) => index !== at), base.counted, null, pair);
    const top = base.maxInt == null ? null : knownStage(base.maxInt);
    let maxInt = base.maxInt;
    if (top != null && pair[1] >= top) {
      const rest = pairs.reduce((max, [, stage]) => Math.max(max, stage), -1);
      maxInt = rest < 0 ? null : stageText(rest);
    }
    next = { ...base, maxInt, counted: pairs };
  }
  // D-COUNT-GATE・P4-UQR3-D-MOVED-24: 採用の後の event が visible で、窓の判定 J24（live は行と同じ鍵、recovery は発生時刻だけで ReportDateTime へ代えない、D-DAY-READ=B・P4-UQR3-D-RECOVERY-24=A）を通り組が 2,048 未満か、EventID が counted にあるときだけ、数える・段階を上げる（D-COUNT-CAP: 埋まった後の地震は数えない）。
  // 段階は 32 字で切った後の値から読み（D-BOUNDED-STAGE）、組の段階・候補・facts の最大を 1 本の規則 S にする（AC09 の I3・I4）。組の時刻は J24 を通った受信で鍵の時刻に揃え、通らない受信では変えない（D-PAIR-TIME、表 §2.5）。
  const view = factsOf(after), readDay = (text: string) => text.length > 40 || !ISO_TIME.test(text) ? Number.NaN : Date.parse(text), inWindow = (at: number) => Number.isFinite(at) && now - DAY_MS < at && at <= report && at <= now + DAY_MS;
  const origin = readDay(view.originTimeRaw ?? candidate.source.reportDateTimeRaw); // P4-UQR-D-KEY=A: 40 字を超える・時差の無い時刻は行の鍵と食い違うので、窓の判定を通さない
  const read = (value: SeismicIntensityValue | undefined): readonly [number, MaterialValue | null] => {
    const bound = value == null ? null : boundIntensity(value), known = bound == null ? null : knownStage(bound);
    return bound == null || bound.kind === "fromTo" || known == null ? [-1, null] : [known, bound]; };
  const [candidateStage, candidateValue] = read(candidate.contribution.intensity?.maxInt), [factsStage, factsValue] = read(view.intensity?.maxInt), slot = countedIndex(base.counted).get(candidate.eventId);
  if (visible(after) && (slot != null || base.counted.length < COUNTED_LIMIT && inWindow(candidate.source.origin === "recovery" ? readDay(view.originTimeRaw ?? "") : origin))) {
    const known = slot == null ? -1 : base.counted[slot][1], top = Math.max(candidateStage, factsStage), stage = Math.max(known, top), higher = top > (base.maxInt == null ? -1 : knownStage(base.maxInt) ?? -1), time = slot == null || inWindow(origin) ? origin : base.counted[slot][2];
    if (slot == null || higher || stage > known || time !== base.counted[slot][2]) {
      let pairs = base.counted;
      if (slot == null) pairs = withPairs([...pairs, [candidate.eventId, stage, time]], pairs, [candidate.eventId, stage, time], null);
      else if (stage > known || time !== pairs[slot][2]) pairs = withPairs(pairs.map((pair, index) => index === slot ? [candidate.eventId, stage, time] as const : pair), pairs, [candidate.eventId, stage, time], pairs[slot]);
      next = { ...base, maxInt: higher ? (candidateStage >= factsStage ? candidateValue : factsValue) : base.maxInt, counted: pairs };
    }
  }
  // recent は鍵（発生時刻、無ければ報の時刻）が窓の内（J24）のときだけ作る・作り直す（P4-UQR3-AC01）。全取消の印だけは窓の判定の外で付ける（AC03 (3)）。
  if (inWindow(origin) || (before == null || !allCancelled(before)) && allCancelled(after)) {
    const found = next.recent.find((item) => item.eventId === candidate.eventId);
    const active = visible(after);
    if (active || found != null && !found.cancelled) { // B8: 取消済みの行は作り直さない（daily の参照を替えず、保存の世代を進めない）
      const row: SeismicRecentQuake = active || found == null ? { eventId: candidate.eventId,
        originTimeRaw: boundTime(view.originTimeRaw), reportDateTimeRaw: boundTime(candidate.source.reportDateTimeRaw),
        hypocenterName: view.hypocenter?.name == null ? null : cut(view.hypocenter.name, 64),
        magnitude: boundValue(view.hypocenter?.magnitude ?? { kind: "missing" }), depth: boundValue(view.hypocenter?.depthKm ?? { kind: "missing" }), magnitudeDescription: view.hypocenter?.magnitudeDescription == null ? null : cut(view.hypocenter.magnitudeDescription, 32),
        maxInt: boundIntensity(view.intensity?.maxInt ?? { kind: "missing" }), tsunamiComment: view.tsunamiCommentFamily == null || view.tsunamiCommentFamily === "VXSE51" || view.tsunamiComment?.text == null ? null : cut(view.tsunamiComment.text, 128), ...((codes: readonly string[]) => ({ strongest: codes.slice(0, 8), omittedStrongest: Math.max(0, codes.length - 8) }))(view.sources.length === 0 || view.sources.some((item) => item.family !== "VXSE51") || view.intensity == null || view.intensity.maxInt.kind === "fromTo" ? [] : view.intensity.items.flatMap((item) => item.level === "area" && item.code != null && /^\d{1,8}$/.test(item.code) && item.maxInt.kind !== "fromTo" && view.intensity != null && view.intensity.maxInt.kind !== "fromTo" && knownStage(item.maxInt) != null && knownStage(item.maxInt) === knownStage(view.intensity.maxInt) ? [item.code] : [])), ...((codes: readonly string[]) => ((kept: readonly string[]) => ({ tsunamiCodes: kept, omittedTsunamiCodes: codes.length - kept.length }))(codes.filter((code) => /^\d{4}$/.test(code)).slice(0, 4)))(view.tsunamiComment?.codes ?? []), overseas: newest(after, ["VXSE53"], () => true)?.title === "遠地地震に関する情報", cancelled: !active } // P4-UQR-AC02 (2): 公開事実の寄与の固定付加文のコード（4 桁の数字を 4 個まで、残りは件数）。P4-DW-AC09: 震度速報だけの行の最も強い地域のコード（8 個まで、残りは件数）
        : { ...found, cancelled: true };
      const kept = found != null && isDeepStrictEqual(found, row) ? found : row, rest = next.recent.filter((item) => item.eventId !== candidate.eventId), index = rest.findIndex((item) => byRecent(kept, item) < 0), place = index < 0 ? rest.length : index; if (place < RECENT_LIMIT[candidate.operation]) next = { ...next, recent: [...rest.slice(0, place), kept, ...rest.slice(place)].slice(0, RECENT_LIMIT[candidate.operation]) }; // P4-UQR3-AC01 (3)・D-EDGE-24: 並べ直さず挿す位置を 1 回探す（AC07 (1)）。上限の内に入らない新しい地震では履歴を作り替えない。全欄が同じ行は前の object を残す（byte を覚えた参照を保つ、AC07 (2)）
    }
  }
  // 何も記録しなかった報は当日履歴を変えない（行と組を外すのは期限の入力）。
  return next === base ? history : next;
}

// ---- 通知（questionResolutions[Q-NOTICE]） ----

const PREFIX: Readonly<Record<Operation, string>> = { normal: "", training: "【訓練】", test: "【試験】" };
function intensityLabel(value: SeismicIntensityValue, scale: "intensity" | "lg"): string | null {
  const label = (item: MaterialValue): string | null => {
    if (item.kind === "missing" || item.kind === "empty") return null;
    if (item.kind === "unknown") return "不明";
    // 未入電の「5弱以上」は旧築の通知の表記（境界の段階＋以上・以下）に揃える。
    const bound = item.kind === "range" && scale === "intensity" ? safetyRank(item) : null;
    if (item.kind === "range") return `${bound == null ? item.value : STAGE_LABEL[bound]}${item.bound === "lower" ? "以上" : "以下"}`;
    const stage = scale === "intensity" ? knownStage(item) : lgRank(item);
    return stage == null ? item.raw.trim() : scale === "intensity" ? STAGE_LABEL[stage] : String(stage);
  };
  if (value.kind !== "fromTo") return label(value);
  const from = label(value.from), to = label(value.to);
  return from != null && to != null ? `${from}〜${to}` : from ?? to;
}
function magnitudeLabel(value: MaterialValue, description: string | null): string | null { // kind が unknown のときは端末の magnitudeText と同じく description を出す（telegram-foundation.md の「巨大 Magnitude は description を表示源」）。32 字は器の上限で今の description は 10 字（P4-NOTICE-TEXT-SOUND-001）
  if (value.kind === "missing" || value.kind === "empty") return null;
  if (value.kind === "unknown") { const text = (description ?? "").normalize("NFKC").trim(); return text === "" ? "M不明" : cut(text, 32); }
  if (value.kind === "range") return `M${value.value}${value.bound === "lower" ? "以上" : "以下"}`;
  return `M${value.kind === "number" ? value.value.toFixed(1) : value.raw.trim()}`;
}
// P3-C7-NOTICE-LEVELS=A: その報自身の全体 MaxInt（長周期は全体 MaxLgInt）で決める。P3-QC-AC06（H08）: 5 弱以上か長周期階級 2 以上は critical。
function levelOf(candidate: SeismicCandidate): Level {
  if (candidate.cancelled) return "cancel";
  if (candidate.kind === "longPeriod") {
    const rank = candidate.intensity == null ? null : lgRank(candidate.intensity.maxLgInt);
    return rank != null && rank >= 2 ? "critical" : rank != null && rank >= 1 ? "warning" : "normal";
  }
  const intensity = candidate.contribution.intensity;
  const rank = intensity == null ? null : safetyRank(intensity.maxInt), lg = intensity == null ? null : lgRank(intensity.maxLgInt);
  if (rank != null && rank >= 5 || lg != null && lg >= 2) return "critical";
  if (intensity?.maxInt.kind === "unknown") return "info";
  return rank != null && rank >= 4 ? "warning" : "normal";
}
// cancelled は取り消した記録の ReportDateTime と震源名（P3-NL-AC10、P3-NL-D-CANCEL-EPICENTER=A）。
type Cancelled = Readonly<{ at: string; name: string | null }>;
function payloadOf(candidate: SeismicCandidate, cancelled: Cancelled | null): SeismicNotificationPayload {
  const prefix = PREFIX[candidate.operation];
  if (candidate.cancelled) {
    const text = cancelText(candidate.title, cancelled?.at ?? null, cancelled?.name ?? null);
    return { domain: "earthquake-eew", level: "cancel", title: prefix + text.title, body: text.body };
  }
  const hypocenter = candidate.kind === "longPeriod" ? candidate.hypocenter : candidate.contribution.hypocenter;
  const intensity = candidate.kind === "longPeriod" ? candidate.intensity : candidate.contribution.intensity;
  const maxInt = intensity == null ? null : intensityLabel(intensity.maxInt, "intensity");
  const parts = candidate.kind === "longPeriod"
    ? [hypocenter?.name ?? null, intensity == null ? null : intensityLabel(intensity.maxLgInt, "lg"), maxInt]
      .map((part, index) => part == null || index === 0 ? part : `${index === 1 ? "長周期階級" : "最大震度"}${part}`)
    : [hypocenter?.name ?? null, hypocenter == null ? null : magnitudeLabel(hypocenter.magnitude, hypocenter.magnitudeDescription),
      maxInt == null ? null : `最大震度${maxInt}`];
  const joined = parts.filter((part): part is string => part != null && part !== "").join(" / ");
  // 部品が無ければ地震は Headline、それも無ければ Head/Title。長周期は旧築どおり Head/Title に落ちる。
  const body = joined || (candidate.kind === "earthquake" ? candidate.headline : null) || candidate.title;
  const correction = candidate.infoRank === 2;
  return { domain: "earthquake-eew", level: levelOf(candidate), title: prefix + (correction ? `[訂正] ${candidate.title}` : candidate.title),
    body: correction ? `訂正: ${body}` : body };
}
// P3-NL-AC01: ID は世代番号を含まない。family の系列の印に同じ版の鍵と種類があれば作らない。
function intentsFor(candidate: SeismicCandidate, transition: SeismicIntent["transition"], now: number,
  notice: Readonly<{ mark: NoticeMark | undefined; version: string }>, cancelled: Cancelled | null = null): SeismicIntent[] {
  if (noticed(notice.mark, notice.version, noticeKind(transition))) return [];
  // P3-C7-TRAINING=A: training/test は desktop だけ。
  const channels = candidate.operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const;
  const payload = payloadOf(candidate, cancelled);
  return channels.map((channel) => ({ id: noticeId("U-Q", candidate.subject, "", candidate.source, transition, channel), unit: "U-Q",
    subject: candidate.subject, operation: candidate.operation, source: candidate.source, transition, channel, payload, createdAt: now,
    expiresAt: now + TTL[channel], nextAttemptAt: now, attempts: 0, configRevision: SCHEMA, disposition: "pending",
    ...freshState("U-Q", candidate.operation) }));
}

// P3-C7-REPLACEMENT=A の系統: 地震の 4 family は一つ、長周期は別。subject は `${operation}/${family}/${eventId}`。
function lineOf(subject: string): string {
  const [operation, family, ...rest] = subject.split("/");
  return `${operation}/${family === "VXSE62" ? "long" : "quake"}/${rest.join("/")}`;
}
// A7 の選択順（期限 → 生成時刻 → ID）。U-Q の intent は全部 other の群（P3-C7-NOTICE-GROUP=A）。
function a7Order(left: SeismicIntent, right: SeismicIntent): number {
  return left.expiresAt - right.expiresAt || left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

// Q-NOTICE.capacity と P3-C7-REPLACEMENT=A。新しい intent は同じ系統・channel の pending を、取消は同じ family subject の全 pending を置き換える。
function admit(current: readonly SeismicIntent[], replacing: readonly SeismicIntent[], cancelSubject: string | null, fresh = replacing.filter((item) => item.source.origin !== "recovery")):
  Readonly<{ intents: readonly SeismicIntent[]; admitted: readonly SeismicIntent[]; dropped: number }> {
  const superseded = new Set<SeismicIntent>();
  for (const item of current) {
    if (item.subject === cancelSubject || replacing.some((intent) => intent.subject !== cancelSubject
      && lineOf(intent.subject) === lineOf(item.subject) && intent.channel === item.channel)) superseded.add(item);
  }
  // 置換も新しい intent も無ければ元の配列を返す（保存世代を進めない、P3-FINAL-AC01(5)）。
  if (superseded.size === 0 && fresh.length === 0) return { intents: current, admitted: [], dropped: 0 };
  const pool = [...current.filter((item) => !superseded.has(item)), ...fresh];
  const out = new Set<SeismicIntent>();
  // 同じ群の中で A7 の選択順の後ろのものから外す。新しい intent が外れることもある（channel ごとに全採用か未採用）。
  const poolReserve = reserve(pool);
  if (pool.length > PENDING_ITEMS || listBytes(pool, bytes) + poolReserve > PENDING_BYTES) {
    let count = pool.length, size = listBytes(pool, bytes) + poolReserve;
    for (const item of [...pool].sort(a7Order).reverse()) {
      if (count <= PENDING_ITEMS && size <= PENDING_BYTES) break;
      out.add(item);
      count--;
      size -= bytes(item) + 1 + deliveryGrowth(item);
    }
  }
  const admitted = fresh.filter((item) => !out.has(item));
  // P3-NL-AC05 (1)(2): 置換・退去した intent は外す（結果は系列の印に残り、終端記録の予算と回収は無い）。
  const intents = [...current.filter((item) => !superseded.has(item) && !out.has(item)), ...admitted];
  return { intents, admitted, dropped: [...out].filter((item) => !fresh.includes(item)).length + fresh.length - admitted.length };
}

// ---- 容量（P3-C7-CAPACITY=A、P3-C7-CAPACITY-BUDGET=A） ----

function latestMs(value: Shown): number {
  return isEvent(value) ? value.contributions.reduce((max, item) => Math.max(max, reportMs(item.source)), -Infinity) : reportMs(value.source);
}
function oldest(left: Shown, right: Shown): number {
  const time = latestMs(left) - latestMs(right);
  if (time !== 0) return time;
  const a = keyOf(left), b = keyOf(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
// P3-SEISMIC-RESERVE-CLOSE-001（作者裁定 2026-11-14 A）: 予約を越えたら、退去できる記憶を件数の超過の (4) と同じ順（(1)(2)・期限切れ・取消、同じ段は古い順）に外す。
// 記憶を全部外しても残る当日履歴の最大は予約より小さい（P3-SRC-AC02）。ponytail: 越えたときだけ並べる（記憶は件数の上限まで）。
function overReserve(records: readonly Shown[], reserve: number, now: number, verified: boolean): Shown[] {
  const out: Shown[] = [];
  if (reserve <= RESERVE_BYTES) return out;
  const rank = (item: Shown) => verified && item.retainUntil <= now ? 1 : item.operation !== "normal" ? 2 : expiredMemory(item) ? 3 : 5;
  for (const item of records.filter(memoryOnly).sort((left, right) => rank(left) - rank(right) || oldest(left, right))) {
    if (reserve <= RESERVE_BYTES) break;
    out.push(item);
    reserve -= shownBytes(item);
  }
  return out;
}
// P3-QC-AC02: 器の超過を解く案。採用・印のどちらの fit も同じ段を通り、案は一回の参照交換で確定する（呼ぶ側が state に当てる）。
// received は受けた報の記録 1 件の byte で、印だけを置く fit（holdVersion・refuse）は null（第 6 段に入らない、(1) の (8)）。
// folded は畳んだ記録の元と後の組（退去しなかったものだけ）、target は畳んだ後の target。
type Plan = Readonly<{ earthquakes: readonly EarthquakeEvent[]; longPeriods: readonly LongPeriodSubject[]; evicted: readonly Shown[];
  folded: readonly (readonly [Shown, Shown])[]; target: Shown }>;
// ponytail: 退去と畳みは稀で件数 1024・256 に限られる（AGENTS.md の稀な一括処理、Q-QC-COST (2)）。超過の種類ごとに候補を 1 回並べる。
function fit(earthquakes: readonly EarthquakeEvent[], longPeriods: readonly LongPeriodSubject[], daily: Daily,
  intents: readonly SeismicIntent[], failureMarks: readonly FailureMark[], target: Shown, now: number, verified: boolean,
  received: number | null): Plan | null {
  // (0)(a): 1 件で器を越える報（空の世代にその報の記録 1 件だけを置いても越える）は何も畳まず退去せず断る。
  if (received != null && received + EMPTY_GENERATION > GENERATION_LIMIT) return null;
  let events = earthquakes.length, periods = longPeriods.length;
  let size = generationBytes(earthquakes, longPeriods, daily, intents, failureMarks);
  // decode と同じ予約の境界（I-U-Q.capacityReserve）。受理した報の生の文字列が式の仮定を外れても、保存できない state を作らない。
  let reserve = reservedBytes(earthquakes, longPeriods, daily);
  const targetKey = keyOf(target), targetIsEvent = isEvent(target), normalTarget = target.operation === "normal";
  const countOver = () => targetIsEvent ? events > EVENT_LIMIT : periods > LONG_PERIOD_LIMIT;
  const byteOver = () => size > GENERATION_LIMIT;
  if (!countOver() && !byteOver() && reserve <= RESERVE_BYTES) return { earthquakes, longPeriods, evicted: [], folded: [], target };
  const evicted = new Set<Shown>(), foldedEvents = new Map<EarthquakeEvent, EarthquakeEvent>();
  const foldedPeriods = new Map<LongPeriodSubject, LongPeriodSubject>();
  const current = (item: Shown): Shown => (isEvent(item) ? foldedEvents.get(item) : foldedPeriods.get(item)) ?? item;
  const remove = (item: Shown) => {
    evicted.add(item);
    // 区切りのカンマは同じ種類の記録が 2 件以上残っていたときだけ減る（最後の 1 件を外して 1 byte 引くと L＋1 の世代を採る）。
    size -= shownBytes(current(item)) + ((isEvent(item) ? events : periods) > 1 ? 1 : 0);
    if (memoryOnly(item)) reserve -= shownBytes(item);
    if (isEvent(item)) events--; else periods--;
  };
  // 畳みは normal の生きている記録だけ（Q-QC-DECIDED (6)）。各記録は 1 回の受信で 1 回だけ。
  const shrink = (item: Shown) => {
    const after = isEvent(item) ? foldEvent(item) : foldLongPeriod(item);
    if (after == null) return;
    if (isEvent(item) && isEvent(after)) foldedEvents.set(item, after);
    else if (!isEvent(item) && !isEvent(after)) foldedPeriods.set(item, after);
    size -= shownBytes(item) - shownBytes(after);
  };
  // operationContract: training/test の受理で normal を畳まず退去しない。target は退去しない。
  const eligible = (item: Shown) => keyOf(item) !== targetKey && !evicted.has(item) && (normalTarget || item.operation !== "normal");
  const ranked = (pool: readonly Shown[], rank: (item: Shown) => number | null) => pool.flatMap((item) => {
    const found = eligible(item) ? rank(item) : null;
    return found == null ? [] : [{ item, rank: found }];
  }).sort((left, right) => left.rank - right.rank || oldest(left.item, right.item)).map(({ item }) => item);
  // 第 1 段は受けた入力の根拠が verified のときだけ（P3-EF-AC03）。
  const early = (item: Shown) => verified && item.retainUntil <= now ? 1 : item.operation !== "normal" ? 2 : null;
  // 第 6 段: from が target の EventID の from より古い守る地震だけを、from の古い順（同じ from は EventID の順）に。target の EventID は外さない。
  const elders = (quakes: ReadonlyMap<string, Quake>) => {
    const own = quakes.get(quakeKey(target));
    if (!guarded(own, now, verified) || own == null) return [];
    return [...quakes].filter(([key, entry]) => key !== quakeKey(target) && guarded(entry, now, verified) && entry.from < own.from)
      .sort(([left, a], [right, b]) => a.from - b.from || (left < right ? -1 : left > right ? 1 : 0)).map(([, entry]) => entry);
  };
  // (4) 件数の超過: 同じ種類の中で (1)(2) → 期限切れの記憶 → 守らない normal → 取消記憶 → 古い守る地震の同じ種類の記録 1 件。
  if (countOver()) {
    const quakes = quakesOf([...earthquakes, ...longPeriods]);
    const safe = (item: Shown) => guarded(quakes.get(quakeKey(item)), now, verified);
    for (const item of ranked(targetIsEvent ? earthquakes : longPeriods, (item) =>
      early(item) ?? (expiredMemory(item) ? 3 : !visible(item) ? 5 : safe(item) ? null : item.expiryPending === true ? 3 : 4))) {
      if (!countOver()) break;
      remove(item);
    }
    for (const entry of received == null ? [] : elders(quakes)) {
      if (!countOver()) break;
      const record = entry.records.find((item) => isEvent(item) === targetIsEvent && visible(item) && !evicted.has(item));
      if (record != null) remove(record);
    }
  }
  if (countOver()) return null;
  // (1) byte の超過: (1)(2) を先に当て、残った記録で EventID ごとの守りと第 3〜6 段の候補を 1 回だけ作る（r5）。取消・期限切れの記憶は退去しない。
  if (byteOver()) {
    const all: readonly Shown[] = [...earthquakes, ...longPeriods];
    for (const item of ranked(all, (item) => memoryOnly(item) ? null : early(item))) {
      if (!byteOver()) break;
      remove(item);
    }
    if (byteOver() && normalTarget) {
      const left = all.filter((item) => !evicted.has(item));
      const quakes = quakesOf(left);
      // 古い順（最新の採用報が古い順）。target は最も新しいものとして最後に置く。
      const aged = (keep: boolean) => [...left.filter((item) => keyOf(item) !== targetKey && item.operation === "normal" && visible(item)
        && guarded(quakes.get(quakeKey(item)), now, verified) === keep).sort(oldest), ...left.filter((item) => keyOf(item) === targetKey
        && visible(item) && guarded(quakes.get(quakeKey(item)), now, verified) === keep)];
      const loose = aged(false), kept = aged(true);
      for (const item of loose) { if (!byteOver()) break; shrink(item); }
      for (const item of loose) { if (!byteOver()) break; if (keyOf(item) !== targetKey) remove(item); }
      for (const item of kept) { if (!byteOver()) break; shrink(item); }
      // EventID ごとにまとめて消すので、残る記録の守りは案の途中で変わらない（r4）。
      for (const entry of received == null ? [] : elders(quakes)) {
        if (!byteOver()) break;
        for (const item of entry.records) if (visible(item) && !evicted.has(item)) remove(item);
      }
    }
    if (byteOver()) return null;
  }
  for (const item of received == null || reserve <= RESERVE_BYTES ? [] : overReserve([...earthquakes, ...longPeriods].filter(eligible), reserve, now, verified)) remove(item);
  if (reserve > RESERVE_BYTES) return null;
  return { earthquakes: earthquakes.filter((item) => !evicted.has(item)).map((item) => foldedEvents.get(item) ?? item),
    longPeriods: longPeriods.filter((item) => !evicted.has(item)).map((item) => foldedPeriods.get(item) ?? item), evicted: [...evicted],
    folded: [...foldedEvents, ...foldedPeriods].filter(([item]) => !evicted.has(item)), target: current(target) };
}

// ---- outcome と view ----

function contributionOutcome(event: EarthquakeEvent, item: EarthquakeContribution): SubjectOutcome {
  return { subject: item.source.subject, operation: event.operation, informationType: item.source.infoTypeRaw,
    transition: item.effective, severity: null, source: item.source,
    facts: { eventId: event.eventId, family: item.family, effective: item.effective }, changedFields: [] };
}
// 採用の outcome の事実は記録のまま。読めない所の印だけ原文の本文を外した view の形にする（P3-UM-D-VIEW）。
function shownFacts(value: LongPeriodSubject): Readonly<Record<string, JsonValue>> {
  if (value.unreadable == null) return value;
  const { unreadable, ...rest } = value;
  return { ...rest, unreadableView: markView(unreadable) };
}
function longPeriodOutcome(value: LongPeriodSubject, facts: Readonly<Record<string, JsonValue>> | null = null,
  changedFields: readonly string[] = []): SubjectOutcome {
  return { subject: value.subject, operation: value.operation, informationType: value.source.infoTypeRaw, transition: value.effective,
    severity: null, source: value.source, facts: facts ?? { eventId: value.eventId, family: "VXSE62", effective: value.effective },
    changedFields };
}
const outcomeCache = new WeakMap<Shown, readonly SubjectOutcome[]>();
function shownOutcomes(value: Shown): readonly SubjectOutcome[] {
  let found = outcomeCache.get(value);
  if (found == null) {
    found = isEvent(value) ? value.contributions.filter((item) => item.effective === "active").map((item) => contributionOutcome(value, item))
      : [longPeriodOutcome(value)];
    outcomeCache.set(value, found);
  }
  return found;
}
function displaySubject(value: Shown): Extract<RuntimeDisplaySubject, Readonly<{ unit: "U-Q" }>> {
  return { unit: "U-Q", operation: value.operation, subject: keyOf(value), office: null,
    current: isEvent(value) ? eventView(value) : shown(value), subjects: shownOutcomes(value) };
}

// ---- 採用 ----

// P3-VM-AC03: family の系列ごとに compareVersion で比べる（報番号・InfoType の順位は使わない）。同じ版の中身には InfoType を含める。
const sameReportKind = (left: ReportRef, right: ReportRef): boolean => left.infoTypeRaw.trim() === right.infoTypeRaw.trim();
// 通知の印（P3-NL-AC02）は中身の比べに入れない。
// 畳んだ印（P3-QC-AC03）も中身の比べに入れない（観測点の列は指紋で比べる）。読めない所の印（P3-UM-AC01）も入れない（原文の予算で
// 原文を外した寄与を同じ版の再送で食い違いにしない）。
const withoutSource = ({ unconfirmed: _mark, notice: _notice, folded: _folded, unreadable: _unreadable, ...value }: EarthquakeContribution | LongPeriodSubject) =>
  ({ ...value, source: null });
// 印の鍵ごと外す（undefined の鍵を残すと isDeepStrictEqual と保存の形が変わる）。
const eventWithoutMarks = ({ unavailable: _marks, ...rest }: EarthquakeEvent): EarthquakeEvent => rest;
// 守りの欄と畳んだ印は長周期の事実でない（P3-QC-AC01・AC03）。
const longPeriodWithoutMarks = ({ unavailable: _mark, unconfirmed: _unconfirmed, notice: _notice, guard: _guard, folded: _folded,
  unreadable: _unreadable, expiryPending: _pending, ...rest }: LongPeriodSubject): LongPeriodSubject => rest;
// P3-CC-D-PENDING=A・D-FAILNOTICE=A の文面の時刻（報の ReportDateTime を JST の HH:MM に）。
const jstClock = (raw: string): string => new Date(Date.parse(raw) + JST_MS).toISOString().slice(11, 16);
const FAIL_BODY = "容量の上限のため、この報を処理できていません。";
const LEVEL_ORDER: readonly Level[] = ["info", "normal", "warning", "critical"];

// 確定した案の表示の変化と診断（P3-QC-AC02 (5)）。event の畳みは view を変えないので表示の変化にしない（P3-QC-AC03 (4)）。
// target の変化は呼ぶ側が持つ。
function planChanges(plan: Plan): Change[] {
  const own = keyOf(plan.target);
  return [...plan.folded.filter(([item]) => !isEvent(item) && keyOf(item) !== own), ...plan.evicted.map((item): Change => [item, null, "evicted"])];
}
const evictedNote = (count = 0): DiagnosticDetails[] => count === 0 ? []
  : [{ level: "INFO", component: "seismic", reason: "seismicCapacityEvicted", unit: "U-Q", count }];
function planDiagnostics(plan: Plan): DiagnosticDetails[] {
  return [...evictedNote(plan.evicted.length), ...plan.folded.length === 0 ? [] : [{ level: "INFO" as const, component: "seismic",
    reason: "seismicStationsFolded" as const, unit: "U-Q" as const, count: plan.folded.length }]];
}

function unchanged(state: SeismicUnitState, candidate: SeismicCandidate, reason: "duplicate" | "stale" | "noChange",
  diagnostics: readonly DiagnosticDetails[] = []): Result {
  return { changes: [], step: { ...idle(state), decisions: [{ subject: candidate.subject, operation: candidate.operation,
    decision: "unchanged", reason }], diagnostics } };
}
// P3-VM-AC03・AC04: 手元の版を残して系列に未確認の印を付ける。印は保存の byte に入るので採用と同じ fit を通し、収まらなければ
// 印を置かず unit/operation の未確認へ寄せる（P3-CC-AC02 と同じ）。
function holdVersion(state: SeismicUnitState, candidate: SeismicCandidate, clock: ClockReading, basis: WallBasis, mark: ReportRef | null, missing: boolean): Result {
  const plain = unchanged(state, candidate, "stale", [{ level: "WARN", component: "seismic",
    reason: missing ? "requiredStructureMissing" : "seismicRevisionConflict", inputId: candidate.source.inputId, unit: "U-Q" }]);
  let earthquakes = state.earthquakes, longPeriods = state.longPeriods, target: Shown | null = null;
  if (candidate.kind === "earthquake") {
    const index = indexOf(state.earthquakes, eventKey(candidate.operation, candidate.eventId)), found = state.earthquakes[index ?? -1];
    const prior = found?.contributions.find((item) => item.family === candidate.family);
    if (found != null && prior != null && mark != null && prior.unconfirmed !== mark) {
      target = { ...found, contributions: found.contributions.map((item) => item === prior ? { ...item, unconfirmed: mark } : item) };
      earthquakes = replaceAt(earthquakes, index, target);
    }
  } else {
    const index = indexOf(state.longPeriods, candidate.subject), found = state.longPeriods[index ?? -1];
    if (found != null && mark != null && found.unconfirmed !== mark) {
      target = { ...found, unconfirmed: mark };
      longPeriods = replaceAt(longPeriods, index, target);
    }
  }
  if (target == null) return plain;
  const fitted = fit(earthquakes, longPeriods, state.daily, state.intents, state.failureMarks, target, clock.wallTimeMs, basis === "verified", null);
  if (fitted == null) return { ...plain, uncovered: true };
  const next: SeismicUnitState = { ...state, earthquakes: fitted.earthquakes, longPeriods: fitted.longPeriods,
    persistence: dirty(state.persistence, clock.monotonicMs) };
  // 印は表示に出ない（view は unconfirmed を見せない）ので、target の変化は畳んだ長周期のときだけ。
  const own: Change[] = !isEvent(fitted.target) && fitted.target !== target ? [[target, fitted.target]] : [];
  return { changes: [...own, ...planChanges(fitted)], step: { ...plain.step, state: next, nextDeadline: nextDeadline(next),
    diagnostics: [...plain.step.diagnostics, ...planDiagnostics(fitted)] } };
}

const indexCache = new WeakMap<readonly Shown[], ReadonlyMap<string, number>>();
function indexOf(values: readonly Shown[], key: string): number | undefined {
  let index = indexCache.get(values);
  if (index == null) { index = new Map(values.map((item, at) => [keyOf(item), at])); indexCache.set(values, index); }
  return index.get(key);
}
function replaceAt<T>(values: readonly T[], index: number | undefined, value: T): readonly T[] {
  return index == null ? [...values, value] : values.map((item, at) => at === index ? value : item);
}

// P3-QC-AC01 (2) の守りの欄と、P3-QC-AC07 (4) の取り消した地震の一覧の印を採用の後の event に当てる。印は寄与が全部取消になった採用で
// 採用の前の公開事実から写し、取消でなくなる採用で外す（前に記録の無い取消には付けない）。
function settled(event: EarthquakeEvent, existing: EarthquakeEvent | null, partner: number | undefined, reportDateTimeMs: number): EarthquakeEvent {
  const guard = guardOf(event.operation, existing?.guard, partner, factsOf(event).originTimeRaw, reportDateTimeMs, (on) => eventOn(on, event));
  const summary = !allCancelled(event) || existing == null ? undefined : existing.cancelledSummary ?? (allCancelled(existing) ? undefined : summaryOf(existing));
  if (guard === event.guard && summary === event.cancelledSummary) return event;
  const { guard: _guard, cancelledSummary: _summary, ...rest } = event;
  return { ...rest, ...guard == null ? {} : { guard }, ...summary == null ? {} : { cancelledSummary: summary } };
}
function summaryOf(event: EarthquakeEvent): CancelledSummary {
  const facts = factsOf(event);
  return { hypocenterName: facts.hypocenter?.name == null ? null : cut(facts.hypocenter.name, 64), originTimeRaw: boundTime(facts.originTimeRaw) };
}

function receiveEarthquake(state: SeismicUnitState, candidate: EarthquakeCandidate, clock: ClockReading, basis: WallBasis): Result {
  const index = indexOf(state.earthquakes, eventKey(candidate.operation, candidate.eventId));
  const existing = index == null ? null : state.earthquakes[index];
  const prior = existing?.contributions.find((item) => item.family === candidate.family) ?? null;
  const wasPending = existing?.expiryPending === true;
  // P3-QC-AC08 (4): 期限切れの記憶は事実を持たないので、同じ版の取消でない報は中身を比べず duplicate（同じ版の取消は ends で勝つ）。
  // P3-QC-AC03 (3)(b): 畳んだ寄与は観測点を除いた中身と観測点の列の指紋で比べる。
  const version = stepVersion(prior == null ? null : { version: prior.source, source: prior.source, cancelled: prior.effective === "cancelled" },
    prior?.unconfirmed ?? null, candidate.source, () => prior != null && (prior.effective === "expired" ? !candidate.cancelled
      : sameReportKind(prior.source, candidate.source) && (prior.folded == null ? isDeepStrictEqual(withoutSource(prior), withoutSource(candidate.contribution))
        : refolds(prior.folded, candidate.contribution.intensity) && isDeepStrictEqual(withoutSource(prior),
          withoutSource({ ...candidate.contribution, intensity: withoutStations(candidate.contribution.intensity) })))), candidate.cancelled);
  if (version.kind === "older" || version.kind === "duplicate") return unchanged(state, candidate, version.kind === "older" ? "stale" : "duplicate");
  if (version.kind === "held") return candidate.source.origin === "recovery" ? unchanged(state, candidate, "noChange") : holdVersion(state, candidate, clock, basis, version.mark, version.missing);
  const now = clock.wallTimeMs;
  // P3-NL-AC02 (2)(4): family の系列の通知の印は寄与へ引き継ぐ。版の鍵の digest は受理 1 回に 1 回（P3-NL-AC16）。
  const notice = { mark: prior?.notice, version: versionDigest(candidate.source) };
  const adopted = { ...candidate.contribution, ...version.mark == null ? {} : { unconfirmed: version.mark },
    ...prior?.notice == null ? {} : { notice: prior.notice } };
  const contributions = [...(existing?.contributions ?? []).filter((item) => item.family !== candidate.family), adopted]
    .sort((left, right) => FAMILY_ORDER[left.family] - FAMILY_ORDER[right.family]);
  // P3-QC-AC08 (4): 記憶に届いた取消は記憶の期限まで残す（同じ時刻の取消で期限を戻すと、同じ reduce で回収されて取消を通知できない）。
  const latest = contributions.reduce((max, item) => Math.max(max, reportMs(item.source)), -Infinity) + EVENT_RETAIN_MS;
  // P3-SEV-AC04 (6): 保留の記録の取消は、先に記憶へ移った順と同じ期限にする。
  const active = contributions.some((item) => item.effective === "active");
  const retainUntil = active || existing == null ? latest : Math.max(latest, existing.retainUntil + (wasPending ? MEMORY_MS : 0));
  // P3-CC-AC03(3): この family の印は印の版以上の採用で消え、古い報の採用では残る。ほかの family の印は残る。
  const marks = existing?.unavailable?.filter((item) => item.source.family !== candidate.family
    || compareVersion(item.source, candidate.source) === "older");
  const kept = marks?.length === existing?.unavailable?.length ? existing?.unavailable : marks;
  const draft: EarthquakeEvent = { eventId: candidate.eventId, operation: candidate.operation, contributions,
    strongHold: existing?.strongHold ?? null, retainUntil, ...existing?.guard == null ? {} : { guard: existing.guard },
    ...existing?.cancelledSummary == null ? {} : { cancelledSummary: existing.cancelledSummary }, ...kept == null || kept.length === 0 ? {} : { unavailable: kept },
    // P3-SEV-AC04: 印を外すのは見える期限の内へ戻る取消でない報だけ（1 family の取消でほかの事実を戻さない、§7 の 8）。
    ...wasPending && active && (candidate.cancelled || retainUntil <= now) ? { expiryPending: true } : {} };
  const hold = holdOf(existing?.strongHold ?? null, factsOf(draft), candidate, now);
  const held: EarthquakeEvent = hold === draft.strongHold ? draft : { ...draft, strongHold: hold };
  // (4): 取消記憶だけになった event は印を持たない（RESERVE_BYTES の式に入れない）。外した印は unit の未確認へ移す。
  const lost = held.unavailable != null && !visible(held);
  const next = settled(lost ? eventWithoutMarks(held) : held, existing, partnerFrom(state, candidate.operation, candidate.eventId, true),
    candidate.reportDateTimeMs);
  const before = existing == null ? null : factsOf(existing), after = factsOf(next);
  // P3-QC-AC03 (3)(c): 畳んだ寄与の新しい版は、観測点が畳む前と同じ（指紋が一致）なら観測点を除いて事実の変化を比べる。
  const refolded = prior?.folded != null && !candidate.cancelled && refolds(prior.folded, candidate.contribution.intensity)
    ? factsOf({ ...next, contributions: next.contributions.map((item) => item === adopted ? { ...item, intensity: withoutStations(item.intensity) } : item) })
    : after;
  const fields = onScreen(next) || onScreen(existing) ? changedFacts(onScreen(existing) ? before : null, refolded) : [];
  // P3-EF-AC02 (2): 保留の記録は通知の判定では見えない記録として扱う。
  const wasActive = prior?.effective === "active" && !wasPending;
  // 事実の同じ遅着の報（例: VXSE53 の後の古い VXSE51）は revisionOnly。active だった family の取消は事実が同じでも semantic。
  // 印の付け外しも公開の意味の変化（P3-CC-AC03）。
  const semantic = fields.length !== 0 || wasActive && candidate.cancelled || existing?.unavailable !== next.unavailable;
  // Q-SEV-CANCEL-DUE: 保留の記録への取消は期限より通知の証拠を優先する（同じ時刻の取消は元の期限のままなので、ここで止めると鳴らし損ねる）。
  const due = next.retainUntil <= now && !(wasPending && candidate.cancelled);
  // Q-NOTICE.generationTable: 公開事実の変わった採用・訂正・取消の前に active だったか印に通知の証拠のある family の取消（P3-NL-AC09）。
  // 期限で回収される報では作らない。
  const notify = !due && (candidate.cancelled ? wasActive || heard(prior?.notice) : candidate.infoRank === 2 || fields.length !== 0);
  const fresh = notify ? intentsFor(candidate, candidate.cancelled ? "cancelled" : wasActive ? "updated" : "activated", now, notice,
    candidate.cancelled && prior != null && existing != null ? { at: prior.source.reportDateTimeRaw, name: factsOf(existing).hypocenter?.name ?? null }
      : null) : [];
  const history = nextHistory(state.daily[candidate.operation], candidate, existing, next, now, basis === "verified");
  const daily = history === state.daily[candidate.operation] ? state.daily : { ...state.daily, [candidate.operation]: history };
  const result = adopt(state, candidate, clock, basis, { earthquakes: replaceAt(state.earthquakes, index, next), longPeriods: state.longPeriods, daily,
    fresh, semantic, changes: [[existing, next, candidate.cancelled ? "cancelled" : "expired"]], target: next, missing: version.missing, version: notice.version,
    outcome: { subject: candidate.subject, operation: candidate.operation, informationType: candidate.source.infoTypeRaw,
      transition: candidate.contribution.effective, severity: null, source: candidate.source, facts: eventView(next), changedFields: fields } });
  // uncovered があるのは拒否の結果だけ（refuse）。採用できたときだけ、外した印を unit の未確認へ移す。
  return lost && result.uncovered == null ? { ...result, uncovered: true } : result;
}

function receiveLongPeriod(state: SeismicUnitState, candidate: LongPeriodCandidate, clock: ClockReading, basis: WallBasis): Result {
  const index = indexOf(state.longPeriods, candidate.subject);
  const existing = index == null ? null : state.longPeriods[index];
  const wasPending = existing?.expiryPending === true;
  let next: LongPeriodSubject = { subject: candidate.subject, eventId: candidate.eventId, operation: candidate.operation,
    source: candidate.source, effective: candidate.cancelled ? "cancelled" : "active", title: candidate.cancelled ? "" : candidate.title,
    headline: candidate.cancelled ? null : candidate.headline, hypocenter: candidate.hypocenter, intensity: candidate.intensity,
    // P3-QC-AC08 (4)・P3-SEV-AC04 (6): receiveEarthquake と同じく、記憶に届いた取消は記憶の期限まで残す。
    retainUntil: Math.max(candidate.reportDateTimeMs + LONG_PERIOD_RETAIN_MS,
      candidate.cancelled && existing != null ? existing.retainUntil + (wasPending ? MEMORY_MS : 0) : -Infinity),
    ...candidate.cancelled || candidate.unreadable == null ? {} : { unreadable: candidate.unreadable } };
  // P3-QC-AC08 (4)・AC03 (3)(b): receiveEarthquake と同じ比べ方。
  const version = stepVersion(existing == null ? null : { version: existing.source, source: existing.source,
    cancelled: existing.effective === "cancelled" }, existing?.unconfirmed ?? null, candidate.source, () => existing != null
      && (existing.effective === "expired" ? !candidate.cancelled : sameReportKind(existing.source, candidate.source)
        && (existing.folded == null || refolds(existing.folded, next.intensity)) && isDeepStrictEqual(withoutSource(longPeriodWithoutMarks(existing)),
          withoutSource(existing.folded == null ? next : { ...next, intensity: withoutStations(next.intensity) }))),
    candidate.cancelled);
  if (version.kind === "older" || version.kind === "duplicate") return unchanged(state, candidate, version.kind === "older" ? "stale" : "duplicate");
  if (version.kind === "held") return candidate.source.origin === "recovery" ? unchanged(state, candidate, "noChange") : holdVersion(state, candidate, clock, basis, version.mark, version.missing);
  // P3-CC-AC03(3)(4): 印は印の版以上の採用で消え、古い報の採用では active の記録へ引き継ぐ。取消（取消記憶だけ）なら外して unit の未確認へ。
  const mark = existing?.unavailable;
  const keep = mark != null && compareVersion(mark.source, candidate.source) === "older";
  if (keep && next.effective === "active") next = { ...next, unavailable: mark };
  if (version.mark != null) next = { ...next, unconfirmed: version.mark };
  // P3-NL-AC02 (2)(4): 通知の印は記録へ引き継ぐ。
  if (existing?.notice != null) next = { ...next, notice: existing.notice };
  // P3-SEV-AC04: 見える期限の内へ戻らない採用は印を残す（§7 の 8）。
  if (wasPending && !candidate.cancelled && next.retainUntil <= clock.wallTimeMs) next = { ...next, expiryPending: true };
  const draft = next;
  const guard = guardOf(candidate.operation, existing?.guard, partnerFrom(state, candidate.operation, candidate.eventId, false),
    candidate.hypocenter?.originTimeRaw ?? null, candidate.reportDateTimeMs, (on) => longPeriodOn(on, draft));
  if (guard != null) next = { ...next, guard };
  const notice = { mark: existing?.notice, version: versionDigest(candidate.source) };
  const lost = keep && next.effective !== "active";
  const now = clock.wallTimeMs;
  const wasActive = existing?.effective === "active" && !wasPending;
  // P3-QC-AC03 (3)(c): 畳んだ記録の新しい版は、指紋が一致すれば観測点を除いて比べる。
  const compared = existing?.folded != null && !candidate.cancelled && refolds(existing.folded, next.intensity)
    ? { ...next, intensity: withoutStations(next.intensity) } : next;
  const factsChanged = existing == null || wasPending || !isDeepStrictEqual({ ...longPeriodWithoutMarks(existing), source: null, retainUntil: 0 },
    { ...longPeriodWithoutMarks(compared), source: null, retainUntil: 0 });
  // 通知は事実の変化だけで決める（印の付け外しで鳴らさない、P3-CC-AC10(9)）。
  const semantic = factsChanged || existing?.unavailable !== next.unavailable;
  const due = next.retainUntil <= now && !(wasPending && candidate.cancelled); // Q-SEV-CANCEL-DUE
  const notify = !due && (candidate.cancelled ? wasActive || heard(existing?.notice) : candidate.infoRank === 2 || factsChanged);
  const fresh = notify ? intentsFor(candidate, candidate.cancelled ? "cancelled" : wasActive ? "updated" : "activated", now, notice,
    existing == null ? null : { at: existing.source.reportDateTimeRaw, name: existing.hypocenter?.name ?? null }) : [];
  const result = adopt(state, candidate, clock, basis, { earthquakes: state.earthquakes, longPeriods: replaceAt(state.longPeriods, index, next),
    daily: state.daily, fresh, semantic, changes: [[existing, next, candidate.cancelled ? "cancelled" : "expired"]], target: next, missing: version.missing, version: notice.version,
    outcome: longPeriodOutcome(next, shownFacts(next), semantic ? ["longPeriod"] : []) });
  return lost && result.uncovered == null ? { ...result, uncovered: true } : result;
}

// 採用の共通部: 通知の収容、容量の退去、保存世代を一回の参照交換で確定する。到着の時点で期限を過ぎた報は同じ reduce で回収する。
function adopt(state: SeismicUnitState, candidate: SeismicCandidate, clock: ClockReading, basis: WallBasis, proposal: Readonly<{
  earthquakes: readonly EarthquakeEvent[]; longPeriods: readonly LongPeriodSubject[]; daily: Daily; fresh: readonly SeismicIntent[];
  semantic: boolean; changes: readonly Change[]; target: Shown; outcome: SubjectOutcome; missing: boolean; version: string;
}>): Result {
  const notices = admit(state.intents, proposal.fresh, candidate.cancelled ? candidate.subject : null);
  // P3-NL-AC02 (3): admit を通った版と種類を系列（event なら受けた family の寄与）の印に足す（全 channel が断られた版は入れない）。
  let { earthquakes, longPeriods, changes, target } = proposal;
  if (notices.admitted.length !== 0) {
    const kind = noticeKind(notices.admitted[0].transition), original = target;
    if (isEvent(original)) {
      const marked: EarthquakeEvent = { ...original, contributions: original.contributions.map((item) => item.family !== candidate.family ? item
        : { ...item, notice: markNotice(item.notice, proposal.version, kind) }) };
      earthquakes = earthquakes.map((item) => item === original ? marked : item);
      target = marked;
    } else {
      const marked: LongPeriodSubject = { ...original, notice: markNotice(original.notice, proposal.version, kind) };
      longPeriods = longPeriods.map((item) => item === original ? marked : item);
      target = marked;
    }
    changes = changes.map(([before, after, ...cause]): Change => [before, after === original ? target : after, ...cause]);
  }
  // 到着の時点で期限を過ぎた記録の無い subject の報は配列へ入れない。同じ reduce で回収される記録のために他の記録を退去しない（予約の超過〔当日履歴の増え〕では fit が記憶を外す、P3-SEISMIC-RESERVE-CLOSE-001）
  // （P3-FINAL-AC01）。before は受信で引いた索引の結果で、記録の有無を引き直さない（P3-FINAL-RES-01）。
  const due = target.retainUntil <= clock.wallTimeMs;
  const [before] = changes[0];
  const fresh = due && before == null;
  // P3-UM-AC03 (3): 原文の合計（寄与と長周期の和）が予算を越えたら古い記録の原文から外す（印は残る）。器の退去（fit）より先に当てる。
  const raw = fresh ? null : rawPlan(earthquakes, longPeriods);
  if (raw != null) {
    const pairs: (readonly [Shown, Shown])[] = [], original = target;
    const strip = <T extends Shown>(item: T, after: T): T => { if (after !== item) pairs.push([item, after]); return after; };
    earthquakes = earthquakes.map((item) => strip(item, stripEvent(item, raw)));
    longPeriods = longPeriods.map((item) => strip(item, stripRaw(item, raw)));
    target = pairs.find(([item]) => item === original)?.[1] ?? original;
    const own = target;
    changes = [...changes.map(([prior, after, ...cause]): Change => [prior, after === original ? own : after, ...cause]),
      ...pairs.filter(([item]) => item !== original)];
  }
  // (0)(a): 受けた報 1 件の byte（event は受けた family の寄与）。
  const received = isEvent(target) ? target.contributions.reduce((sum, item) => item.family === candidate.family ? sum + bytes(item) : sum, 0)
    : shownBytes(target);
  const fitted = fit(fresh ? state.earthquakes : earthquakes, fresh ? state.longPeriods : longPeriods, proposal.daily,
    notices.intents, state.failureMarks, target, clock.wallTimeMs, basis === "verified", received);
  if (fitted == null) return refuse(state, candidate, clock, basis, proposal.fresh);
  // 案が target を畳んだら、表示の変化も畳んだ後を指す（P3-QC-AC03 (4)）。
  if (fitted.target !== target) {
    const planned = target;
    changes = changes.map(([before, after, ...cause]): Change => [before, after === planned ? fitted.target : after, ...cause]);
  }
  const evidence = { family: candidate.family, reportDateTimeMs: candidate.reportDateTimeMs, affectedScope: "subject" as const };
  // 保存の射影が変わらなければ保存世代を進めない（P3-X-C3、P3-FINAL-AC01(5)）。
  const stored = fitted.earthquakes !== state.earthquakes || fitted.longPeriods !== state.longPeriods || proposal.daily !== state.daily
    || notices.intents !== state.intents;
  const adopted: SeismicUnitState = { ...state, earthquakes: fitted.earthquakes, longPeriods: fitted.longPeriods, daily: proposal.daily,
    intents: notices.intents,
    persistence: stored ? dirty(state.persistence, clock.monotonicMs) : state.persistence };
  const collected = due ? collect(adopted, clock, basis, false) : null; // P4-UQR3-AC03 (2): 行と組は期限の入力でだけ外す
  const next = collected?.state ?? adopted;
  // 結果は回収の後の state で決める（D-OUTCOME=A・D-VANISHED=A、P3-FINAL-AC02）。期限を過ぎた報の記録は最終の state に残らないので
  // accepted に載せず currentEstablished も null、change は前の表示が消えたかで決める。
  const semantic = due ? onScreen(before) : proposal.semantic;
  const change = semantic || fitted.evicted.length !== 0 ? "semantic" as const : "revisionOnly" as const;
  // P3-VM-D-MISSING=A の (2): 手元の版の無い比べる時刻を欠く報は採って WARN を添える。
  const diagnostics: DiagnosticDetails[] = proposal.missing ? [{ level: "WARN", component: "seismic", reason: "requiredStructureMissing",
    inputId: candidate.source.inputId, unit: "U-Q" }] : [];
  diagnostics.push(...planDiagnostics(fitted), ...evictedNote(collected?.evicted));
  if (notices.dropped !== 0) diagnostics.push({ level: "INFO", component: "seismic", reason: "notificationCapacityEvicted",
    unit: "U-Q", count: notices.dropped });
  const dropped = droppedIn(raw, [...next.earthquakes.flatMap((item) => item.contributions), ...next.longPeriods]);
  if (dropped !== 0) diagnostics.push({ level: "INFO", component: "seismic", reason: "unreadableDropped", unit: "U-Q", count: dropped });
  return {
    changes: [...fresh ? [] : changes, ...planChanges(fitted), ...collected?.changes ?? []],
    step: { state: next, nextDeadline: nextDeadline(next),
      decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "changed", reason: null, change,
        currentEstablished: due ? null : evidence }],
      intents: notices.admitted,
      outcomes: [{ kind: "accepted", change, subjects: due ? [] : [proposal.outcome] }],
      diagnostics },
  };
}

// P3-UM-AC03 (3): 原文の予算の計画。原文を持つのは寄与と長周期の記録で、外す順は報の ReportDateTime の古い順（同じなら subject の順）。
const eventRawBytes = (item: EarthquakeEvent): number => item.contributions.reduce((sum, entry) => sum + recordRawBytes(entry), 0);
function rawPlan(earthquakes: readonly EarthquakeEvent[], longPeriods: readonly LongPeriodSubject[]): RawPlan<EarthquakeContribution | LongPeriodSubject> | null {
  return fitRawBudget<EarthquakeContribution | LongPeriodSubject>(rawTotalBy(earthquakes, eventRawBytes) + rawTotal(longPeriods), RAW_BUDGET,
    () => [...earthquakes.flatMap((item) => item.contributions), ...longPeriods], (item) => [reportMs(item.source), item.source.subject]);
}
function stripEvent(item: EarthquakeEvent, plan: Pick<RawPlan, "modes">): EarthquakeEvent {
  const contributions = item.contributions.map((entry) => stripRaw(entry, plan));
  return contributions.every((entry, at) => entry === item.contributions[at]) ? item : { ...item, contributions };
}

// 容量の拒否（P3-CC-AC03・AC04・AC10）。印 → 失敗警報 → 系統の desktop の title の書き換えの順に、前の段を確定した state へ当てる。
// 印は採用と同じ fit を通し（退去の適格性も同じ）、失敗警報と書き換えは追加の退去なしで収まるときだけ当てる。fresh は拒否した報の通知。
// ponytail: 拒否のときだけ intents（pending 128 件と終端記録）を数回なめる。平常の受信には足さない（Q-CC-COST）。
function refuse(state: SeismicUnitState, candidate: SeismicCandidate, clock: ClockReading, basis: WallBasis, made: readonly SeismicIntent[], fresh = made.filter((item) => item.source.origin !== "recovery")): Result {
  const now = clock.wallTimeMs, operation = candidate.operation, verified = basis === "verified";
  let earthquakes = state.earthquakes, longPeriods = state.longPeriods, plan: Plan | null = null;
  let record: Shown | null = null, marked: Shown | null = null, covered = false;
  const mark = { reason: "capacityExceeded" as const, source: candidate.source };
  // 印は view に出ている記録（visible）だけに付ける。event は family ごとに 1 つで、巻き戻さない（Q-CC-MARK）。
  const place = (fitted: Plan | null) => {
    if (fitted == null) return;
    ({ earthquakes, longPeriods } = fitted);
    plan = fitted;
    marked = fitted.target;
    covered = true;
  };
  if (candidate.kind === "earthquake") {
    const found = state.earthquakes[indexOf(state.earthquakes, eventKey(operation, candidate.eventId)) ?? -1];
    const old = found?.unavailable?.find((item) => item.source.family === candidate.family);
    if (found != null && onScreen(found)) {
      record = found;
      if (old != null && ["older", "same"].includes(compareVersion(old.source, candidate.source))) covered = true;
      else {
        const next: EarthquakeEvent = { ...found, unavailable: [...(found.unavailable ?? []).filter((item) => item !== old), mark] };
        place(fit(state.earthquakes.map((item) => item === found ? next : item), state.longPeriods, state.daily, state.intents,
          state.failureMarks, next, now, verified, null));
      }
    }
  } else {
    const found = state.longPeriods[indexOf(state.longPeriods, candidate.subject) ?? -1];
    if (found != null && onScreen(found)) {
      record = found;
      if (found.unavailable != null && ["older", "same"].includes(compareVersion(found.unavailable.source, candidate.source))) covered = true;
      else {
        const next: LongPeriodSubject = { ...found, unavailable: mark };
        place(fit(state.earthquakes, state.longPeriods.map((item) => item === found ? next : item), state.daily, state.intents,
          state.failureMarks, next, now, verified, null));
      }
    }
  }
  const fits = (values: readonly SeismicIntent[], marks: readonly FailureMark[]) =>
    values.length <= PENDING_ITEMS && listBytes(values, bytes) + reserve(values) <= PENDING_BYTES
      && generationBytes(earthquakes, longPeriods, state.daily, values, marks) <= GENERATION_LIMIT;
  let intents = state.intents, failureMarks = state.failureMarks;
  // D-FAILNOTICE=A: unit×operation の固定の subject。段階は上げるだけで、失敗の印の until まで同じか軽ければ鳴らさない（P3-NL-AC02 (6)）。
  const level = fresh[0]?.payload.level, failSubject = `${operation}/capacityRejected`;
  // P3-EF-AC04: until を過ぎた印も、確かめた時計でなければ有効として扱う（失敗警報を重ねない）。
  const failed = state.failureMarks.find((item) => item.operation === operation && (!verified || item.until > now));
  if ((level === "warning" || level === "critical") && (failed == null || LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(failed.level))) {
    const at = jstClock(candidate.source.reportDateTimeRaw);
    const notices = fresh.map((item): SeismicIntent => ({ ...item, id: failureNoticeId("U-Q", failSubject, candidate.source, item.channel, now),
      subject: failSubject, payload: { ...item.payload, body: FAIL_BODY,
        title: `${PREFIX[operation]}【処理できていません】${item.payload.title.slice(PREFIX[operation].length)}（${at} 発表）` } }));
    const next = [...intents.filter((item) => item.subject !== failSubject), ...notices];
    const marks = [...state.failureMarks.filter((item) => item.operation !== operation),
      { operation, level, until: Math.max(...notices.map((item) => item.expiresAt)) }];
    if (fits(next, marks)) { intents = next; failureMarks = marks; }
  }
  // D-PENDING=A: 失敗した系統のまだ鳴っていない desktop の title にだけ元の報の時刻を付ける（同じ id・期限のまま、音は変えない）。
  const line = lineOf(candidate.subject);
  const rewritten = intents.map((item) => {
    if (item.channel !== "desktop" || lineOf(item.subject) !== line) return item;
    const tag = `${PREFIX[item.operation]}【${jstClock(item.source.reportDateTimeRaw)} 発表】`;
    return item.payload.title.startsWith(tag) ? item
      : { ...item, payload: { ...item.payload, title: tag + item.payload.title.slice(PREFIX[item.operation].length) } };
  });
  if (rewritten.some((item, at) => item !== intents[at]) && fits(rewritten, failureMarks)) intents = rewritten;
  const before = new Set(state.intents);
  const touched = earthquakes !== state.earthquakes || longPeriods !== state.longPeriods || intents !== state.intents;
  const next: SeismicUnitState = touched ? { ...state, earthquakes, longPeriods, intents, failureMarks,
    persistence: dirty(state.persistence, clock.monotonicMs) } : state;
  const fitted: Plan | null = plan;
  const diagnostics: DiagnosticDetails[] = [{ level: "WARN", component: "seismic", reason: "capacityRejected", unit: "U-Q",
    inputId: candidate.source.inputId }, ...fitted == null ? [] : planDiagnostics(fitted)];
  return {
    changes: marked == null || fitted == null ? [] : [[record, marked], ...planChanges(fitted)], uncovered: !covered,
    step: { state: next, nextDeadline: nextDeadline(next),
      decisions: [marked == null ? { subject: candidate.subject, operation, decision: "capacityExceeded" }
        : { subject: candidate.subject, operation, decision: "changed", reason: null, change: "semantic", currentEstablished: null }],
      intents: intents.filter((item) => !before.has(item)),
      outcomes: marked == null ? [] : [{ kind: "accepted", change: "semantic", subjects: [{ subject: candidate.subject, operation,
        informationType: candidate.source.infoTypeRaw, transition: "unavailable", severity: null, source: candidate.source,
        facts: { eventId: candidate.eventId, family: candidate.family }, changedFields: ["unavailable"] }] }],
      diagnostics },
  };
}

// ---- 期限（I-U-Q.deadlines。到来分だけを回収する） ----

// P3-EF-AC04・P3-SEV-AC01: 回収（記録・失敗の印・intent）、強震保持の解除、当日の履歴の切替えは verified の入力でだけ当て、unverified は保留の印だけを付ける。
// 当てるものが無ければ同じ参照を返す（P3-EF-AC11 (2)）。
// P3-QC-AC08 (1): 期限切れの記憶にする。事実と印を捨てて source・notice だけを残し、強震保持を外し、守りの on を 0 にして from を残す。
function forget(item: EarthquakeContribution): EarthquakeContribution {
  return { family: item.family, source: item.source, effective: "expired", targetDateTimeRaw: null, title: "", headline: null, hypocenter: null,
    intensity: null, tsunamiComment: null, ...item.notice == null ? {} : { notice: item.notice } };
}
const asleep = (guard: SeismicGuard | undefined): Readonly<{ guard?: SeismicGuard }> => guard == null ? {} : { guard: { from: guard.from, on: 0 } };
function expireEvent(item: EarthquakeEvent): EarthquakeEvent {
  return { eventId: item.eventId, operation: item.operation, contributions: item.contributions.map((entry) => entry.effective === "active" ? forget(entry) : entry),
    strongHold: null, retainUntil: item.retainUntil + MEMORY_MS, ...asleep(item.guard) };
}
function expireLongPeriod(item: LongPeriodSubject): LongPeriodSubject {
  return { subject: item.subject, eventId: item.eventId, operation: item.operation, source: item.source, effective: "expired", title: "",
    headline: null, hypocenter: null, intensity: null, retainUntil: item.retainUntil + MEMORY_MS,
    ...item.notice == null ? {} : { notice: item.notice }, ...asleep(item.guard) };
}

// P3-SEV-AC01: unverified は表示の期限の来た見える記録に印を付けるだけ。事実・守り・当日の履歴に触れず、outcome も通知も作らない。
function markPending(state: SeismicUnitState, clock: ClockReading): Readonly<{ state: SeismicUnitState; changes: readonly Change[] }> {
  const now = clock.wallTimeMs, changes: Change[] = [];
  const lapsed = (item: Shown) => onScreen(item) && item.retainUntil <= now;
  const note = <T extends Shown>(item: T, after: T): T => {
    // P3-SEV-AC06 (4): 長周期は実 byte を足して覚える（event は寄与の byte の cache をそのまま使う）。
    if (!isEvent(after)) byteCache.set(after, bytes(item) + PENDING_MARK_BYTES);
    changes.push([item, after, "expired", item.retainUntil]);
    return after;
  };
  const earthquakes = displayMin(state.earthquakes) > now ? state.earthquakes
    : state.earthquakes.map((item) => lapsed(item) ? note<EarthquakeEvent>(item, { ...item, expiryPending: true }) : item);
  const longPeriods = displayMin(state.longPeriods) > now ? state.longPeriods
    : state.longPeriods.map((item) => lapsed(item) ? note<LongPeriodSubject>(item, { ...item, expiryPending: true }) : item);
  return changes.length === 0 ? { state, changes }
    : { state: { ...state, earthquakes, longPeriods, persistence: dirty(state.persistence, clock.monotonicMs) }, changes };
}

// expired は期限切れの記憶にした寄与と長周期の outcome（transition "expired"、source は最終更新の報、P3-QC-AC08 (2)）。
function collect(state: SeismicUnitState, clock: ClockReading, basis: WallBasis, expireDaily = true): Readonly<{ state: SeismicUnitState; changes: readonly Change[];
  expiredIntents: number; expired: readonly SubjectOutcome[]; evicted?: number }> {
  const now = clock.wallTimeMs;
  if (basis === "awaiting") return { state, changes: [], expiredIntents: 0, expired: [] };
  if (basis === "unverified") return { ...markPending(state, clock), expiredIntents: 0, expired: [] };
  // P3-EF-AC02 (3): 保留の記録は wall によらず記憶へ移す（時計が後ろへ直った記録を到来の判定で止めない）。
  const heldEvents = pendingMin(state.earthquakes) === 0, heldPeriods = pendingMin(state.longPeriods) === 0;
  if (deadlineAt(state) > now && !heldEvents && !heldPeriods) return { state, changes: [], expiredIntents: 0, expired: [] };
  const changes: Change[] = [], expired: SubjectOutcome[] = [];
  // 生きている記録は期限で記憶にし（記憶の期限がもう来ていれば同じ回で消す）、記憶だけの記録は期限で消す。
  const keep = <T extends Shown>(before: T, after: T | null, removal: DisplayRemoval): T[] => { // removal: 保持の期限の削除は retentionEnded、記憶へ移すのは expired（表 §1.2 の U-Q）
    changes.push([before, after != null && after.retainUntil > now ? after : null, removal, before.retainUntil]);
    return after != null && after.retainUntil > now ? [after] : [];
  };
  // ponytail: event 1024・長周期 256 の同時の期限だけが一括の回収になる（上限は保持件数と decode で効く）。
  const aged = minOf(state.earthquakes, eventDeadline) > now && !heldEvents ? state.earthquakes : state.earthquakes.flatMap((item) => {
    if (item.retainUntil <= now && !visible(item)) return keep(item, null, "retentionEnded");
    if (item.retainUntil <= now || item.expiryPending === true) {
      const after = expireEvent(item);
      item.contributions.forEach((entry, at) => { if (entry.effective === "active") expired.push(contributionOutcome(after, after.contributions[at])); });
      return keep(item, after, "expired");
    }
    if (item.strongHold == null || item.strongHold.until > now) return [item];
    const after = { ...item, strongHold: null };
    changes.push([item, after]);
    return [after];
  });
  const kept = minOf(state.longPeriods, (item) => item.retainUntil) > now && !heldPeriods ? state.longPeriods
    : state.longPeriods.flatMap((item) => {
      if (item.retainUntil > now && item.expiryPending !== true) return [item];
      if (!visible(item)) return keep(item, null, "retentionEnded");
      const after = expireLongPeriod(item);
      expired.push(longPeriodOutcome(after));
      return keep(item, after, "expired");
    });
  let daily = state.daily;
  for (const operation of OPERATIONS) {
    const history = daily[operation];
    if (expireDaily && historyDeadline(history) <= now) daily = { ...daily, [operation]: expireHistory(history, now) };
  }
  // P3-SRC-AC01: 記憶へ移した回だけ（予約が増えるのはここだけ）、越えたら同じ回で古い記憶から外す。
  const victims = new Set(expired.length === 0 ? [] : overReserve([...aged, ...kept], reservedBytes(aged, kept, daily), now, true));
  victims.forEach((item) => changes.push([item, null, "evicted"]));
  const earthquakes = victims.size === 0 ? aged : aged.filter((item) => !victims.has(item));
  const longPeriods = victims.size === 0 ? kept : kept.filter((item) => !victims.has(item));
  const intents = minOf(state.intents, (item) => item.expiresAt) > now ? state.intents : state.intents.filter((item) => item.expiresAt > now);
  const expiredIntents = state.intents.length - intents.length;
  // P3-NL-AC02 (6): until を過ぎた失敗の印は期限の入力で外す。
  const failureMarks = minOf(state.failureMarks, (item) => item.until) > now ? state.failureMarks
    : state.failureMarks.filter((item) => item.until > now);
  if (earthquakes === state.earthquakes && longPeriods === state.longPeriods && daily === state.daily && intents === state.intents
    && failureMarks === state.failureMarks) return { state, changes: [], expiredIntents: 0, expired: [] };
  return { state: { ...state, earthquakes, longPeriods, daily, intents, failureMarks, persistence: dirty(state.persistence, clock.monotonicMs) },
    changes, expiredIntents, expired, evicted: victims.size };
}

function deadlineStep(state: SeismicUnitState, clock: ClockReading, basis: WallBasis, shutdown: boolean): Result {
  const applied = collect(state, clock, basis);
  const subjects = [...applied.changes.flatMap(([, after]) => after == null || !isEvent(after) || !onScreen(after) ? [] : shownOutcomes(after)
    .map((item) => ({ ...item, facts: eventView(after), changedFields: ["strongHold"] }))), ...applied.expired];
  const diagnostics: DiagnosticDetails[] = [...applied.expiredIntents === 0 ? [] : [{ level: "INFO" as const, component: "seismic",
    reason: "notificationExpired" as const, unit: "U-Q" as const, count: applied.expiredIntents }], ...evictedNote(applied.evicted)];
  return { changes: applied.changes, step: { ...idle(applied.state),
    outcomes: shutdown ? [{ kind: "batchCompleted", reason: "shutdown", subjects }]
      : subjects.length === 0 ? [] : [{ kind: "deadlineApplied", subjects }],
    diagnostics } };
}

// ---- intentUpdate（Q-NOTICE.intentUpdate） ----

// P3-NL-AC02 (3)・AC08 (1): intent の系列（event の family の寄与か長周期）の印の証拠を上げる（下げない）。失敗警報は系列の印を持たない。
function raiseNotices(state: SeismicUnitState, raised: ReadonlyMap<string, NoticeEvidence>): SeismicUnitState {
  let { earthquakes, longPeriods } = state;
  for (const [subject, evidence] of raised) {
    const [operation, family, eventId] = subject.split("/");
    if (family === "VXSE62") {
      const index = indexOf(longPeriods, subject), found = longPeriods[index ?? -1];
      const notice = found?.notice == null ? undefined : raiseEvidence(found.notice, evidence);
      if (found != null && notice !== found.notice) longPeriods = replaceAt(longPeriods, index, { ...found, notice });
    } else if (operation === "normal" || operation === "training" || operation === "test") {
      const index = indexOf(earthquakes, eventKey(operation, eventId ?? "")), found = earthquakes[index ?? -1];
      const prior = found?.contributions.find((item) => item.family === family);
      const notice = prior?.notice == null ? undefined : raiseEvidence(prior.notice, evidence);
      if (found != null && prior != null && notice !== prior.notice) earthquakes = replaceAt(earthquakes, index,
        { ...found, contributions: found.contributions.map((item) => item === prior ? { ...prior, notice } : item) });
    }
  }
  return earthquakes === state.earthquakes && longPeriods === state.longPeriods ? state : { ...state, earthquakes, longPeriods };
}

function intentUpdate(state: SeismicUnitState, input: Extract<SeismicInput, { kind: "intentUpdate" }>): Result {
  const updates = "id" in input.intentUpdate ? [input.intentUpdate] : input.intentUpdate;
  const originals = new Map(state.intents.map((item) => [item.id, item]));
  const changed = new Map<string, SeismicIntent>();
  const raised = new Map<string, NoticeEvidence>();
  for (const update of updates) {
    const current = originals.get(update.id);
    const updated = current == null ? null : applyIntentUpdate(current, update);
    if (updated == null) continue;
    changed.set(updated.id, updated);
    const evidence = updateEvidence(updated);
    if (evidence != null) raised.set(updated.subject, evidence);
  }
  if (changed.size === 0) return { changes: [], step: idle(state) };
  // 所有配列は一括で索引化して一度だけ置き換える（P2-A4・C5 の先例）。pending でなくなった intent は外す（P3-NL-AC05 (1)）。
  const next = { ...raiseNotices(state, raised), intents: state.intents.flatMap((item) => {
    const updated = changed.get(item.id);
    return updated == null ? [item] : updated.disposition === "pending" ? [updated] : [];
  }), persistence: dirty(state.persistence, input.clock.monotonicMs) };
  const adopted = [...changed.values()];
  return { changes: [], step: { ...idle(next),
    decisions: adopted.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const, reason: null,
      change: "deliveryOnly" as const, currentEstablished: null })),
    intents: adopted.filter((item) => item.disposition === "pending"),
    outcomes: adopted.map((item) => ({ kind: "accepted" as const, change: "deliveryOnly" as const, subjects: [{ subject: item.subject,
      operation: item.operation, informationType: item.source.infoTypeRaw, transition: item.disposition, severity: null,
      source: item.source, facts: { intentId: item.id, channel: item.channel }, changedFields: ["intents"] }] })) } };
}

function restore(state: SeismicUnitState, persisted: PersistedSeismicUnit, clock: ClockReading, basis: WallBasis): Result {
  const decoded = seismicUnitCodec.decode(persisted);
  if (decoded.kind === "invalid") return { changes: [], step: { ...idle(state), decisions: [{ subject: "", operation: "normal",
    decision: "rejected", reason: "requiredStructureInvalid" }], diagnostics: [{ level: "WARN", component: "seismic",
    reason: "requiredStructureInvalid", unit: "U-Q" }] } };
  // Q-NOTICE.restart: 復元で intent を作らず、pending は元の createdAt/expiresAt のまま戻る。P3-NL-AC08 (1)(4): started のまま残った
  // pending（失敗警報を含む）は通知したか不明として外し、系列の印の証拠を unknown にする。
  const restored = restoreStarted(decoded.state.intents);
  const base = { ...raiseNotices(decoded.state, new Map(restored.started.map((item) => [item.subject, "unknown" as const]))),
    intents: restored.intents, persistence: restored.started.length === 0 ? state.persistence : dirty(state.persistence, clock.monotonicMs) };
  const applied = collect(base, clock, basis);
  const active: Shown[] = [...applied.state.earthquakes, ...applied.state.longPeriods].filter(onScreen);
  const shownAfter: Shown[] = [...applied.state.earthquakes, ...applied.state.longPeriods].filter(listed);
  const diagnostics: DiagnosticDetails[] = [...applied.expiredIntents === 0 ? [] : [{ level: "INFO" as const, component: "seismic",
    reason: "notificationExpired" as const, unit: "U-Q" as const, count: applied.expiredIntents }], ...evictedNote(applied.evicted)];
  if (restored.started.length !== 0) diagnostics.push({ level: "INFO", component: "seismic", reason: "notificationOutcomeUnknown",
    unit: "U-Q", count: restored.started.length });
  return { changes: shownAfter.map((item): Change => [null, item]), step: { ...idle(applied.state),
    // P3-SEV-AC03 (3): 復元で記憶へ移した記録の expired はここで 1 回出す（直後の期限要求では active の寄与が無い）。
    outcomes: [{ kind: "recoveryApplied", scope: ["U-Q"], coverage: active.map(keyOf), subjects: applied.expired }], diagnostics } };
}

function receive(state: SeismicUnitState, input: Extract<SeismicInput, { kind: "receive" }>): Result {
  const parsed = parseSeismic(input.material);
  if (parsed.kind === "rejected") return { changes: [], step: { ...idle(state), decisions: [{ subject: parsed.subject,
    operation: input.material.operation, decision: "rejected", reason: parsed.reason }], diagnostics: [parsed.diagnostic] } };
  const { candidate } = parsed;
  // P3-REC-AC12（C16 発注 4a）・P3-C7-N2: origin=recovery は候補の作成のときだけ owner から届く。意味を当てて intent を作らず（P3-REC-D-UNIT-ENTRANCE=A、
  // U-Q は H27 でも鳴らさない＝P3-REC-D-N2-RAISE=A。live と同じに作った intent は admit・refuse が外し、live なら置き換える古い pending だけを外す）、版が決まらなければ印を置かずに noChange で返す（owner がその結果を held にする、P3-REC-AC05 の (a)）。
  // 当日の件数（Q-REC-PRECHECK-6 の N1、作者の裁定 2026-10-29 朝「数えない」）: 取り直しの報も live と同じ 24 時間の窓で数え（発生時刻だけで判定、P4-UQR3-D-RECOVERY-24=A）、一度数えたものは引かない（nextHistory）。
  const basis = input.basis ?? "verified";
  const result = candidate.kind === "earthquake" ? receiveEarthquake(state, candidate, input.clock, basis) : receiveLongPeriod(state, candidate, input.clock, basis);
  // P3-QC-AC09: §13 の 4 か所の WARN を受けた報の結果に添える。
  return parsed.diagnostics.length === 0 ? result : { ...result, step: { ...result.step, diagnostics: [...parsed.diagnostics, ...result.step.diagnostics] } };
}

function reduceCore(state: SeismicUnitState, input: SeismicInput): Result {
  switch (input.kind) {
    case "restore": return restore(state, input.persisted, input.clock, input.basis ?? "verified");
    case "intentUpdate": return intentUpdate(state, input);
    case "deadline": return deadlineStep(state, input.clock, input.basis ?? "verified", false);
    case "shutdown": return deadlineStep(state, input.clock, input.basis ?? "verified", true);
    case "receive": return receive(state, input);
    default: { const missing: never = input; throw new Error(`seismic input ${String(missing)} is not handled`); }
  }
}

function reduceSeismicUnit(state: SeismicUnitState, input: SeismicInput): SeismicUnitStep {
  const { step, changes, uncovered } = reduceCore(state, input);
  // 同じ鍵の変化は最初の before と最後の after にまとめ、view に出る側（active）だけを表示の変化にする。
  const merged = new Map<string, { before: Shown | null; after: Shown | null; cause?: readonly [DisplayRemoval | undefined, number | undefined] }>();
  for (const [before, after, removal, dueWallMs] of changes) {
    const key = keyOf((after ?? before)!);
    const found = merged.get(key); // P4-RL-AC01 (3): 理由は表示から外した変化のもの（見えるようになれば外す）。同じ reduce の回収が記録を消したときは expired（P4-RL-D-LATE=B）
    merged.set(key, { before: found == null ? before : found.before, after, cause: listed(after) ? undefined : listed(before) ? [removal, dueWallMs] : after == null && removal === "expired" ? [removal, found?.cause == null ? dueWallMs : found.cause[1]] : found?.cause });
  }
  const displayChanges: SeismicUnitStep["displayChanges"][number][] = [];
  for (const [subject, { before, after, cause }] of merged) {
    const shownBefore = listed(before) ? before : null, shownAfter = listed(after) ? after : null;
    if (shownBefore === shownAfter) continue;
    displayChanges.push({ unit: "U-Q", operation: (after ?? before)!.operation, subject,
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: cause?.[0] ?? "unknown", ...cause?.[1] == null ? {} : { dueWallMs: cause[1] } } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02: 理由は消える所が付けた語（表 §1.2）
  }
  // 当日履歴も view の一部なので、表示の変化が無くても内容の版を進める。
  const bump = displayChanges.length !== 0 || step.state.daily !== state.daily;
  if (bump && !Number.isSafeInteger(state.contentRevision + 1)) throw new RangeError("U-Q content revision exhausted");
  // P3-C7-N2: U-Q は確認 scope を作らない。印に結び付けられない容量の取りこぼしだけを負の証拠で返す（P3-CC-AC02）。
  return { ...step, state: bump ? { ...step.state, contentRevision: state.contentRevision + 1 } : step.state,
    displayChanges, confirmationEvidence: uncovered === true && input.kind === "receive" ? [{ source: "capacityExceeded",
      scopes: [{ unit: "U-Q", operation: input.material.operation, kind: "unit" }] }] : [] };
}

function toSeismicView(state: SeismicUnitState): SeismicUnitView {
  const shownEvents = state.earthquakes.filter(listed), longPeriods = state.longPeriods.filter(onScreen);
  // 確認の subjects は active の寄与だけ（取り消した地震の一覧の印は shownOutcomes が空、P3-QC-AC07 (4)）。
  const subjects = [...shownEvents, ...longPeriods].flatMap(shownOutcomes);
  return { unit: "U-Q", semanticRevision: [...subjects.map((item) => `${item.subject}:${item.source?.reportDateTimeRaw}:`
    + `${item.source?.serialRaw}:${item.source?.infoTypeRaw}`), ...OPERATIONS.map((operation) => `${operation}:`
    + `${state.daily[operation].counted.length}`)].sort().join("|"),
  contentRevision: String(state.contentRevision), subjects, earthquakes: shownEvents.map(eventView), longPeriods: longPeriods.map((item) => shown(item)),
  daily: state.daily };
}

// ---- codec（I-U-Q.persisted・I-U-Q.decode、唯一の SeismicUnitCodec） ----

type Fields = Readonly<Record<string, unknown>>;
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;
const familyOf = (value: unknown): EarthquakeFamily | null => EARTHQUAKE_FAMILIES.find((item) => item === value) ?? null;
// subject は `${operation}/${family}/${eventId}`（Q-ENUM.identity の EventID）。
function subjectParts(subject: string): Readonly<{ operation: Operation; family: string; eventId: string }> | null {
  const [operation, family, eventId, ...rest] = subject.split("/");
  const op = operationOf(operation);
  return op == null || rest.length !== 0 || eventId == null || !validEventId(eventId) || (familyOf(family) == null && family !== "VXSE62")
    ? null : { operation: op, family, eventId };
}
function reportRef(value: unknown): ReportRef | null {
  const ref = readReportRef(value, REPORT_TIME_LIMIT);
  if (ref == null || !validReportTime(ref.reportDateTimeRaw) || !Number.isFinite(Date.parse(ref.reportDateTimeRaw))
    || !validSerial(ref.serialRaw) || !INFO_RANK.has(ref.infoTypeRaw)) return null;
  const parts = subjectParts(ref.subject);
  return parts == null || parts.operation !== ref.operation || parts.family !== ref.family ? null : ref;
}
function materialValue(value: unknown): MaterialValue | null {
  const row = record(value);
  if (row == null) return null;
  if (row.kind === "missing") return { kind: "missing" };
  if ((row.kind === "empty" || row.kind === "unknown") && isText(row.raw)) return { kind: row.kind, raw: row.raw };
  if (row.kind === "text" && isText(row.raw) && isText(row.value)) return { kind: "text", value: row.value, raw: row.raw };
  if (row.kind === "number" && isText(row.raw) && finite(row.value)) return { kind: "number", value: row.value, raw: row.raw };
  if (row.kind === "range" && isText(row.raw) && finite(row.value) && (row.bound === "lower" || row.bound === "upper"))
    return { kind: "range", bound: row.bound, value: row.value, raw: row.raw };
  return null;
}
function intensityValue(value: unknown): SeismicIntensityValue | null {
  const row = record(value);
  if (row?.kind !== "fromTo") return materialValue(value);
  const from = materialValue(row.from), to = materialValue(row.to);
  return from == null || to == null ? null : { kind: "fromTo", from, to };
}
function hypocenter(value: unknown): SeismicHypocenter | null | "invalid" {
  if (value === null) return null;
  const row = record(value);
  const latitude = materialValue(row?.latitude), longitude = materialValue(row?.longitude), depthKm = materialValue(row?.depthKm);
  const magnitude = materialValue(row?.magnitude);
  if (row == null || latitude == null || longitude == null || depthKm == null || magnitude == null || typeof row.depthConflict !== "boolean"
    || !textOrNull(row.originTimeRaw) || !textOrNull(row.arrivalTimeRaw) || !textOrNull(row.name) || !textOrNull(row.code)
    || !textOrNull(row.coordinateRaw) || !textOrNull(row.magnitudeType) || !textOrNull(row.magnitudeCondition)
    || !textOrNull(row.magnitudeDescription)) return "invalid";
  return { originTimeRaw: row.originTimeRaw, arrivalTimeRaw: row.arrivalTimeRaw, name: row.name, code: row.code,
    coordinateRaw: row.coordinateRaw, latitude, longitude, depthKm, depthConflict: row.depthConflict, magnitude,
    magnitudeType: row.magnitudeType, magnitudeCondition: row.magnitudeCondition, magnitudeDescription: row.magnitudeDescription };
}
function item(value: unknown): SeismicIntensityItem | null {
  const row = record(value);
  const level = (["pref", "area", "city", "station"] as const).find((entry) => entry === row?.level);
  const maxInt = intensityValue(row?.maxInt), maxLgInt = intensityValue(row?.maxLgInt);
  if (row == null || level == null || maxInt == null || maxLgInt == null || !textOrNull(row.code) || !isText(row.name)
    || !textOrNull(row.parentCode)) return null;
  return { level, code: row.code, name: row.name, parentCode: row.parentCode, maxInt, maxLgInt };
}
function observation(value: unknown): SeismicIntensityObservation | null | "invalid" {
  if (value === null) return null;
  const row = record(value);
  const maxInt = intensityValue(row?.maxInt), maxLgInt = intensityValue(row?.maxLgInt), items = list(row?.items, item);
  if (row == null || maxInt == null || maxLgInt == null || items == null || !textOrNull(row.lgCategory)) return "invalid";
  // Q-ENUM.invalid: 同じ階層の code の重複は採用しない。
  for (const level of ["pref", "area", "city", "station"] as const)
    if (!unique(items.flatMap((entry) => entry.level === level && entry.code != null ? [entry.code] : []))) return "invalid";
  return { maxInt, maxLgInt, lgCategory: row.lgCategory, items };
}
function tsunamiComment(value: unknown): SeismicTsunamiComment | null | "invalid" {
  if (value === null) return null;
  const row = record(value);
  const codes = list(row?.codes, (entry) => isText(entry) ? entry : null);
  return row == null || codes == null || !textOrNull(row.text) ? "invalid" : { codes, text: row.text };
}
const effectiveOf = (value: unknown): EarthquakeContribution["effective"] | null =>
  value === "active" || value === "cancelled" || value === "expired" ? value : null;
// P3-QC-AC10 (2): 畳んだ印は 16 桁の 16 進で、active で intensity を持ち station の無い記録だけが持つ。
const FOLDED = /^[0-9a-f]{16}$/;
function foldedOf(row: Fields, effective: string, intensity: SeismicIntensityObservation | null): string | null | undefined {
  if (!("folded" in row)) return undefined;
  return typeof row.folded === "string" && FOLDED.test(row.folded) && effective === "active" && intensity != null
    && !intensity.items.some(isStation) ? row.folded : null;
}
// guard は from が有限な数、on が 0〜3 の整数（bit 4 は保存しない、r4）。
function guardRow(value: unknown): SeismicGuard | null {
  const row = record(value), on = ON.find((entry) => entry === row?.on);
  return row != null && finite(row.from) && on != null ? { from: row.from, on } : null;
}
// normal の記録は必ず持ち、training/test は持たない。active の寄与の無い記録の on は 0。
function guardFor(row: Fields, operation: Operation, active: boolean): Readonly<{ guard?: SeismicGuard }> | null {
  if (operation !== "normal") return "guard" in row ? null : {};
  const guard = guardRow(row.guard);
  return guard == null || !active && guard.on !== 0 ? null : { guard };
}
// P3-UM-AC01 (2)(6): 印は active の記録だけが持ち、site は SeismicUnreadableSite の表の内（欄が無ければ {}、形の外は null）。
const UNREADABLE_SITES: ReadonlySet<string> = new Set(["serial", "intensity", "hypocenter", "name"] satisfies readonly SeismicUnreadableSite[]);
function unreadableOf(row: Fields, effective: string): Readonly<{ unreadable?: UnreadableMark }> | null {
  if (!("unreadable" in row)) return {};
  const mark = effective === "active" ? readUnreadableMark(row.unreadable, UNREADABLE_SITES) : null;
  return mark == null ? null : { unreadable: mark };
}
function contribution(value: unknown): EarthquakeContribution | null {
  const row = record(value);
  const family = familyOf(row?.family), source = reportRef(row?.source);
  const effective = effectiveOf(row?.effective);
  const facts = { hypocenter: hypocenter(row?.hypocenter), intensity: observation(row?.intensity), comment: tsunamiComment(row?.tsunamiComment) };
  if (row == null || family == null || source == null || effective == null || source.family !== family
    || facts.hypocenter === "invalid" || facts.intensity === "invalid" || facts.comment === "invalid"
    || !textOrNull(row.targetDateTimeRaw) || !isText(row.title) || !textOrNull(row.headline)) return null;
  // cancelled・expired は事実を持たず title は空文字（取消記憶の byte 上限、I-U-Q.decode）。
  if (effective !== "active" && (row.title !== "" || row.headline !== null || row.targetDateTimeRaw !== null
    || facts.hypocenter != null || facts.intensity != null || facts.comment != null)) return null;
  // P3-VM-AC04: 未確認の印は同じ family の系列（subject・operation）の報（取消の後の時刻の無い報の印も残る）。
  const mark = "unconfirmed" in row ? reportRef(row.unconfirmed) : undefined;
  const notice = "notice" in row ? readNoticeMark(row.notice) : undefined;
  const folded = foldedOf(row, effective, facts.intensity), unreadable = unreadableOf(row, effective);
  if (mark === null || notice === null || folded === null || unreadable === null
    || mark != null && (mark.subject !== source.subject || mark.operation !== source.operation)) return null;
  return { family, source, effective, targetDateTimeRaw: row.targetDateTimeRaw, title: row.title, headline: row.headline,
    hypocenter: facts.hypocenter, intensity: facts.intensity, tsunamiComment: facts.comment, ...mark == null ? {} : { unconfirmed: mark },
    ...notice == null ? {} : { notice }, ...folded == null ? {} : { folded }, ...unreadable };
}
function strongHold(value: unknown): StrongShakingHold | null | "invalid" {
  if (value === null) return null;
  const row = record(value), by = record(row?.establishedBy);
  if (row == null || by == null || !isText(row.originTimeRaw) || !finite(row.until)
    || row.until !== Date.parse(row.originTimeRaw) + HOLD_MS || familyOf(by.family) == null || !isText(by.family)
    || !isText(by.reportDateTimeRaw) || !isText(by.serialRaw) || !isText(by.infoTypeRaw)) return "invalid";
  return { originTimeRaw: row.originTimeRaw, until: row.until, establishedBy: { family: by.family,
    reportDateTimeRaw: by.reportDateTimeRaw, serialRaw: by.serialRaw, infoTypeRaw: by.infoTypeRaw } };
}
// 印（P3-CC-AC05）: reason と拒否した報の ReportRef（subject の形と Serial・InfoType は reportRef が確かめる）。所属は呼ぶ側が確かめる。
function unavailableOf(value: unknown): SubjectUnavailable | null {
  const row = record(value), source = reportRef(row?.source);
  return row?.reason === "capacityExceeded" && source != null ? { reason: "capacityExceeded", source } : null;
}
// 文字列は当日履歴の行と同じ上限（cut の 64 文字・boundTime の 40 文字）。
function summaryRow(value: unknown): CancelledSummary | null {
  const row = record(value);
  return row == null || !textOrNull(row.hypocenterName) || !textOrNull(row.originTimeRaw)
    || (row.hypocenterName?.length ?? 0) > 64 || (row.originTimeRaw?.length ?? 0) > 40 ? null
    : { hypocenterName: row.hypocenterName, originTimeRaw: row.originTimeRaw };
}
function event(value: unknown): EarthquakeEvent | null {
  const row = record(value);
  const operation = operationOf(row?.operation), contributions = list(row?.contributions, contribution), hold = strongHold(row?.strongHold);
  const marks = row != null && "unavailable" in row ? list(row.unavailable, unavailableOf) : undefined;
  if (row == null || operation == null || contributions == null || contributions.length === 0 || hold === "invalid"
    // EventID の形は寄与の subject（reportRef の subjectParts）で確かめる。
    || !isText(row.eventId) || !finite(row.retainUntil)
    || !unique(contributions.map((entry) => entry.family))
    || contributions.some((entry) => entry.source.subject !== `${operation}/${entry.family}/${row.eventId}`)) return null;
  const active = contributions.some((entry) => entry.effective === "active");
  // 印は visible な event だけが持ち、family ごとに 1 つ（1〜4 件）、source は同じ operation・EventID の地震の報。
  if (marks === null || marks != null && (marks.length === 0 || marks.length > 4 || !unique(marks.map((entry) => entry.source.family))
    || marks.some((entry) => familyOf(entry.source.family) == null
      || entry.source.subject !== `${operation}/${entry.source.family}/${row.eventId}`)
    || !active)) return null;
  // P3-SEV-AC07 (2): 保留の印は true だけで、active の寄与を持つ記録だけが持つ。
  if ("expiryPending" in row && (row.expiryPending !== true || !active)) return null;
  // P3-QC-AC10 (2): active の寄与の無い記録は強震保持を持たない。取り消した地震の印は寄与が全部 cancelled の event だけが持つ。
  const guard = guardFor(row, operation, active);
  const summary = "cancelledSummary" in row ? summaryRow(row.cancelledSummary) : undefined;
  if (guard == null || !active && hold != null || summary === null
    || summary != null && !contributions.every((entry) => entry.effective === "cancelled")) return null;
  return { eventId: row.eventId, operation, contributions, strongHold: hold, retainUntil: row.retainUntil,
    ...marks == null ? {} : { unavailable: marks }, ...guard, ...summary == null ? {} : { cancelledSummary: summary },
    ...row.expiryPending === true ? { expiryPending: true } : {} };
}
function longPeriod(value: unknown): LongPeriodSubject | null {
  const row = record(value);
  const operation = operationOf(row?.operation), source = reportRef(row?.source);
  const effective = effectiveOf(row?.effective);
  const facts = { hypocenter: hypocenter(row?.hypocenter), intensity: observation(row?.intensity) };
  if (row == null || operation == null || source == null || effective == null || facts.hypocenter === "invalid"
    || facts.intensity === "invalid" || !isText(row.eventId)
    || row.subject !== `${operation}/VXSE62/${row.eventId}` || source.subject !== row.subject || !isText(row.title)
    || !textOrNull(row.headline) || !finite(row.retainUntil)) return null;
  if (effective !== "active" && (row.title !== "" || row.headline !== null || facts.hypocenter != null || facts.intensity != null))
    return null;
  // 印は active の記録だけが持ち、source は同じ subject の VXSE62。
  const mark = "unavailable" in row ? unavailableOf(row.unavailable) : null;
  if ("unavailable" in row && (mark == null || effective !== "active" || mark.source.subject !== row.subject)) return null;
  const unconfirmed = "unconfirmed" in row ? reportRef(row.unconfirmed) : undefined;
  const notice = "notice" in row ? readNoticeMark(row.notice) : undefined;
  const folded = foldedOf(row, effective, facts.intensity), guard = guardFor(row, operation, effective === "active");
  const unreadable = unreadableOf(row, effective);
  if (unconfirmed === null || notice === null || folded === null || guard == null || unreadable === null || unconfirmed != null && (unconfirmed.subject !== row.subject
    || unconfirmed.operation !== operation) || "expiryPending" in row && (row.expiryPending !== true || effective !== "active")) return null;
  return { subject: row.subject, eventId: row.eventId, operation, source, effective, title: row.title, headline: row.headline,
    hypocenter: facts.hypocenter, intensity: facts.intensity, retainUntil: row.retainUntil, ...mark == null ? {} : { unavailable: mark },
    ...unconfirmed == null ? {} : { unconfirmed }, ...notice == null ? {} : { notice }, ...folded == null ? {} : { folded }, ...guard, ...unreadable,
    ...row.expiryPending === true ? { expiryPending: true } : {} };
}
// 当日履歴の文字列の上限（SeismicRecentQuake の注記）。
function boundedValue(value: MaterialValue): boolean {
  return value.kind === "missing" || value.raw.length <= 32 && (value.kind !== "text" || value.value.length <= 32);
}
function recent(value: unknown): SeismicRecentQuake | null {
  const row = record(value);
  const magnitude = materialValue(row?.magnitude), maxInt = intensityValue(row?.maxInt), depth = materialValue(row?.depth), listed: unknown = row?.strongest, listedCodes: unknown = row?.tsunamiCodes; // P4-DW-AC16 (2)・P4-UQR-AC02 (3): 足した欄も項目ごとに確かめる
  const strongest = Array.isArray(listed) && listed.length <= 8 ? listed.flatMap((code: unknown) => typeof code === "string" && /^\d{1,8}$/.test(code) ? [code] : []) : null; const tsunamiCodes = Array.isArray(listedCodes) && listedCodes.length <= 4 ? listedCodes.flatMap((code: unknown) => typeof code === "string" && /^\d{4}$/.test(code) ? [code] : []) : null; if (row == null || magnitude == null || maxInt == null || !isText(row.eventId) || !validEventId(row.eventId)
    || !textOrNull(row.originTimeRaw) || !textOrNull(row.reportDateTimeRaw) || !textOrNull(row.hypocenterName)
    || typeof row.cancelled !== "boolean" || typeof row.overseas !== "boolean" || (row.originTimeRaw?.length ?? 0) > 40 || (row.reportDateTimeRaw?.length ?? 0) > 40
    || (row.hypocenterName?.length ?? 0) > 64 || !boundedValue(magnitude) || depth == null || !boundedValue(depth) || !textOrNull(row.magnitudeDescription) || (row.magnitudeDescription?.length ?? 0) > 32 || !textOrNull(row.tsunamiComment) || (row.tsunamiComment?.length ?? 0) > 128 || strongest == null || !Array.isArray(listed) || strongest.length !== listed.length || typeof row.omittedStrongest !== "number" || !Number.isSafeInteger(row.omittedStrongest) || row.omittedStrongest < 0 || tsunamiCodes == null || !Array.isArray(listedCodes) || tsunamiCodes.length !== listedCodes.length || typeof row.omittedTsunamiCodes !== "number" || !Number.isSafeInteger(row.omittedTsunamiCodes) || row.omittedTsunamiCodes < 0
    || !(maxInt.kind === "fromTo" ? boundedValue(maxInt.from) && boundedValue(maxInt.to) : boundedValue(maxInt))) return null;
  return { eventId: row.eventId, originTimeRaw: row.originTimeRaw, reportDateTimeRaw: row.reportDateTimeRaw,
    hypocenterName: row.hypocenterName, magnitude, depth, magnitudeDescription: row.magnitudeDescription, maxInt, tsunamiComment: row.tsunamiComment, strongest, omittedStrongest: row.omittedStrongest, tsunamiCodes, omittedTsunamiCodes: row.omittedTsunamiCodes, overseas: row.overseas, cancelled: row.cancelled };
}
// [EventID, 段階, 組の時刻 ms]。段階は I-U-Q.intensityScale の rank（0〜9 の整数、P3-QC-D-DAILY-MAX=A）。時刻は安全な整数で負も通す（受信で通る鍵の時刻、P4-UQR3-AC04 (3)）。
function pair(value: unknown): Counted[number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [eventId, stage, keyMs]: readonly unknown[] = value;
  return isText(eventId) && validEventId(eventId) && typeof stage === "number" && Number.isInteger(stage) && stage >= -1 && stage < STAGE_LABEL.length && typeof keyMs === "number" && Number.isSafeInteger(keyMs)
    ? [eventId, stage, keyMs] : null;
}
function history(value: unknown, limit: number): SeismicDailyHistory | null {
  const row = record(value);
  const pairs = list(row?.counted, pair);
  const rows = list(row?.recent, recent);
  const maxInt = row?.maxInt === null ? null : materialValue(row?.maxInt);
  if (row == null || pairs == null || rows == null || (row.maxInt !== null && (maxInt == null || !boundedValue(maxInt)))
    || rows.length > limit || pairs.length > COUNTED_LIMIT || rows.some((item) => !Number.isFinite(rowMs(item)))
    || !unique(pairs.map(([eventId]) => eventId)) || !unique(rows.map((item) => item.eventId)) || rows.some((item, at) => at > 0 && byRecent(rows[at - 1], item) >= 0)) return null;
  // P4-UQR3-AC04 (3)・表 §2.11: 行と組の期限が過ぎた保存は通す（次の確かめた時計の期限の入力で外す）。
  return { maxInt, counted: pairs, recent: rows };
}
const LEVEL_SET: readonly Level[] = ["info", "normal", "warning", "critical", "cancel"];
function intent(value: unknown): SeismicIntent | null {
  const row = record(value), payload = record(row?.payload);
  const operation = operationOf(row?.operation), source = reportRef(row?.source);
  const level = LEVEL_SET.find((entry) => entry === payload?.level);
  const channel = row?.channel === "desktop" || row?.channel === "sound" ? row.channel : null;
  const transition = (["activated", "updated", "cancelled", "released", "expired"] as const).find((entry) => entry === row?.transition);
  const fields = row == null || operation == null ? null : readIntentState(row, "U-Q", operation, level);
  // state に残る subject との一致は求めない（容量退去の直後の再起動を unavailable にしない、I-U-Q.decode）。
  if (row == null || payload == null || operation == null || source == null || level == null || channel == null || transition == null
    || fields == null || !isText(row.id) || row.unit !== "U-Q" || !isText(row.subject)
    // D-FAILNOTICE=A の失敗警報は固定の subject で、source は拒否した報（P3-CC-AC05）。reportRef が source の subject の形を確かめる。
    || (row.subject === `${operation}/capacityRejected` ? source.operation !== operation
      : subjectParts(row.subject)?.operation !== operation || source.subject !== row.subject)
    || payload.domain !== "earthquake-eew" || !isText(payload.title) || payload.title === "" || !isText(payload.body) || payload.body === ""
    || !finite(row.createdAt) || !finite(row.expiresAt) || !finite(row.nextAttemptAt) || !Number.isSafeInteger(row.attempts)
    || Number(row.attempts) < 0 || !isText(row.configRevision) || row.expiresAt < row.createdAt) return null;
  return { id: row.id, unit: "U-Q", subject: row.subject, operation, source, transition, channel,
    payload: { domain: "earthquake-eew", level, title: payload.title, body: payload.body }, createdAt: row.createdAt,
    expiresAt: row.expiresAt, nextAttemptAt: row.nextAttemptAt, attempts: Number(row.attempts), configRevision: row.configRevision,
    disposition: "pending", ...fields };
}
function persisted(value: unknown): PersistedSeismicUnit | null {
  const row = record(value), days = record(row?.daily);
  if (row == null || days == null || row.schemaVersion !== SCHEMA) return null;
  const earthquakes = list(row.earthquakes, event), longPeriods = list(row.longPeriods, longPeriod), intents = list(row.intents, intent);
  const normal = history(days.normal, RECENT_LIMIT.normal), training = history(days.training, RECENT_LIMIT.training), test = history(days.test, RECENT_LIMIT.test), failureMarks = readFailureMarks(row.failureMarks);
  if (earthquakes == null || longPeriods == null || intents == null || normal == null || training == null || test == null || failureMarks == null
    || earthquakes.length > EVENT_LIMIT || longPeriods.length > LONG_PERIOD_LIMIT
    || !unique(earthquakes.map((entry) => eventKey(entry.operation, entry.eventId))) || !unique(longPeriods.map((entry) => entry.subject))
    || !unique(intents.map((entry) => entry.id))) return null;
  // P3-QC-AC10 (2): 同じ operation・EventID の event と長周期の guard の from は同じ（守りの起点は地震ごとに 1 つ）。
  const froms = new Map(earthquakes.flatMap((entry) => entry.guard == null ? [] : [[eventKey(entry.operation, entry.eventId), entry.guard.from] as const]));
  if (longPeriods.some((entry) => entry.guard != null && (froms.get(eventKey(entry.operation, entry.eventId)) ?? entry.guard.from) !== entry.guard.from))
    return null;
  const daily = { normal, training, test };
  // P3-UM-AC16 (3)(c): 原文の合計（AC03 (1) の数え方）が予算の内。
  if (intents.length > PENDING_ITEMS || listBytes(intents, bytes) + reserve(intents) > PENDING_BYTES || reservedBytes(earthquakes, longPeriods, daily) > RESERVE_BYTES
    || generationBytes(earthquakes, longPeriods, daily, intents, failureMarks) > GENERATION_LIMIT
    || rawTotalBy(earthquakes, eventRawBytes) + rawTotal(longPeriods) > RAW_BUDGET) return null;
  return { schemaVersion: SCHEMA, earthquakes, longPeriods, daily, intents, failureMarks };
}

const cleanPersistence: PersistenceStatus = { kind: "saved", currentGeneration: 0, savedGeneration: 0,
  savedCapturedAt: null, savedAckAt: null, dirtySince: null };
const emptyDaily: Daily = { normal: EMPTY_HISTORY, training: EMPTY_HISTORY, test: EMPTY_HISTORY };
const seismicUnitCodec: SeismicUnitCodec = {
  schemaVersion: SCHEMA, maxEnvelopeBytes: GENERATION_LIMIT, // P3-VM-AC05・AC06（修正波 3）: 保存 1 世代の上限。旧い版の一覧は持たない（P3-MIG-AC01・AC02: 版を上げても一覧に足さず、開発機の保存を消す）
  // state は reducer が上限の内側で作るので、encode は保存 field だけを並べる（contentRevision・persistence は保存しない）。
  encode: (state) => ({ schemaVersion: SCHEMA, earthquakes: state.earthquakes, longPeriods: state.longPeriods, daily: state.daily,
    intents: state.intents, failureMarks: state.failureMarks }),
  decode(payload) {
    const value = persisted(payload);
    return value == null ? { kind: "invalid", reason: `invalid ${SCHEMA} payload` }
      : { kind: "restored", state: { ...value, contentRevision: 0, persistence: cleanPersistence } };
  },
};

// P3-UNIT-TABLE-001: この unit の行（I-U-Q.runtimeRows）。
const seismicUnit = {
  unit: "U-Q",
  reduce: reduceSeismicUnit,
  toView: toSeismicView,
  persistence: { kind: "durable", codec: seismicUnitCodec },
  confirmationScopeLimit: 512,
  reclaimDeadlineBeforeReceive: true,
  recoveryChanges,
} satisfies UnitModule<"U-Q">;

// P3-REC-AC07（投影の直し、Q-REC-PRECHECK-7 の N2）: 取り直しの採用の step の正味の表示の変化（採用の直前の live → 最終の state）。
// 両状態の記録を鍵の Map で突き合わせ、reduce の merged の loop と同じ述語・displaySubject・鍵で作る。同じ参照の記録は省く（O(N前＋N後)）。
function recoveryChanges(before: SeismicUnitState, after: SeismicUnitState): SeismicUnitStep["displayChanges"] {
  const old = new Map<string, Shown>();
  for (const item of before.earthquakes) old.set(keyOf(item), item); for (const item of before.longPeriods) old.set(keyOf(item), item);
  const changes: SeismicUnitStep["displayChanges"][number][] = [];
  const add = (was: Shown | null, now: Shown | null) => {
    const shownBefore = listed(was) ? was : null, shownAfter = listed(now) ? now : null;
    if (shownBefore === shownAfter) return;
    const value = (now ?? was)!;
    changes.push({ unit: "U-Q", operation: value.operation, subject: keyOf(value),
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: "unknown" as const } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02 (4): 理由は発注 2 で消える所が付ける
  };
  for (const item of [...after.earthquakes, ...after.longPeriods]) { add(old.get(keyOf(item)) ?? null, item); old.delete(keyOf(item)); }
  for (const item of old.values()) add(item, null);
  return changes;
}

export { emptyDaily, recoveryChanges, reduceSeismicUnit, seismicUnit, seismicUnitCodec, toSeismicView };
export { EVENT_LIMIT, LONG_PERIOD_LIMIT };
