import { isDeepStrictEqual } from "node:util";

import type { MaterialValue, Operation } from "../../../contracts/p1-parser-boundary.types";
import type {
  ClockReading, DiagnosticDetails, FailureMark, JsonValue, NoticeEvidence, NoticeMark, PersistenceStatus, ReportRef,
  RuntimeDisplaySubject, RuntimeUnitDeadline, SubjectOutcome, SubjectUnavailable, UnreadableMark, WallBasis, DisplayRemoval,
} from "../../../contracts/p2-shared-runtime.types";
import type {
  PersistedTsunamiUnit, TsunamiAreaClass, TsunamiEstimation, TsunamiForecastArea, TsunamiForecastSubject, TsunamiHeight, TsunamiInformedArrival,
  TsunamiInput, TsunamiIntent, TsunamiNotificationPayload, TsunamiObservationFamily, TsunamiObservationSubject,
  TsunamiReportSeries, TsunamiStation, TsunamiTransitionRecord, TsunamiUnitCodec, TsunamiUnitState, TsunamiUnitStep,
  TsunamiUnitView, TsunamiUnkeyedArea, TsunamiUnreadableSite,
} from "../../../contracts/p3-tsunami-unit.types";
import type { UnitModule } from "../../../contracts/p3-unit-table.types";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, serializedEnvelope } from "../../checkpoint/checkpoint"; import { compareVersion, controlDateTimeOf, readReportRef, stepVersion } from "../../contracts-revision/version";
import { deliveryGrowth } from "../../notification-delivery/delivery-growth"; import { finite, isText as text, list, operationOf, record } from "../codec-base";
import { AREA_RANK, INFO_RANK, KIND_CLASS, parseTsunami, sameObservation } from "../../domains/tsunami/tsunami";
import type { ForecastCandidate, ObservationCandidate } from "../../domains/tsunami/tsunami";
import {
  FAILURE_MARKS_MAX_BYTES, readFailureMarks, readUnreadableNotices, extendUnreadableNotices, unreadableBody, unreadableNoticeDue, unreadableSource, withUnreadableNotice, applyIntentUpdate, cancelText, failureNoticeId, freshState, heard, markNotice, noticeId, noticeKind, noticeMarkBytes, noticed, raiseEvidence,
  readIntentState, readNoticeMark, recoveredCancels, rememberCancel, restoreStarted, shown, updateEvidence, versionDigest,
} from "../notice-mark";
import { chosen, dropEnded, dropUntold, renewed, restoreUntold, ringUntold } from "../pending"; import type { UntoldUnit } from "../pending";
import { PENDING_MARK_BYTES, cachedMin } from "../expiry";
import {
  RAW_BUDGET, UNREAD_TEXT, droppedIn, fitRawBudget, hasPart, rawTotal, readUnreadableMark, stripAll,
  unreadableMarkBytes,
} from "../unreadable";

// P3-TSUNAMI-UNIT-001（C5、I-U-T）: U-T の意味・通知・容量・codec・射影。

const SCHEMA = "p3-tsunami-unit-v9" as const;
// P3-C5-CAPACITY=A と P3-C5-RES-01・RET-01〜03（RET-02 は P3-UNIT-T-CAPACITY-001 で 3,072）。
const FORECAST_LIMIT = 512, OBSERVATION_LIMIT = 512, STATION_LIMIT = 3072;
// P3-NL-D-CAPACITY=A: 4 MiB に印（予報 512・観測 512×2 family、観測は fragment の鍵 16 件。鍵をやめた後も引かない。下げると上限の近くまで埋まった前の保存を断る、P4-NMK-RES-02）と失敗の印（operation 3 つ）の最悪の分を足す。
// P3-EF-AC06 (3)・AC10 (5): 入力なしで起きる期限切れの保留の印の分（観測 512×2 family）も足す（4,698,345）。
// P3-UM-RES-09: 読めない所の印（予報 512・観測 512×2 family）・原文の予算・カードの分も足す。
const GENERATION_LIMIT = 4_194_304 + FORECAST_LIMIT * noticeMarkBytes("notice") + OBSERVATION_LIMIT * 2 * noticeMarkBytes("notice", true)
  + FAILURE_MARKS_MAX_BYTES + OBSERVATION_LIMIT * 2 * PENDING_MARK_BYTES
  + (FORECAST_LIMIT + OBSERVATION_LIMIT * 2) * unreadableMarkBytes("unreadable") + RAW_BUDGET + UNREADABLE_CARDS_MAX_BYTES;
// P4-TSW-RES-03: VTSE51 から受けた到達の字は世代の上限に数えず、運用区分ごとの自分の上限だけを持つ（ほかの報の採否・退去・通知を変えない）。
const ARRIVALS_LIMIT = 65_536;
const PENDING_ITEMS = 128, PENDING_BYTES = 131_072;
// P3-C5-SEM-01（観測 24 時間）・SEM-02（非 active 7 日）・SEM-03/04（sound 60 秒・desktop 180 秒）。
const VALID_MS = 86_400_000, RETAIN_MS = 604_800_000;
const TTL = { desktop: 180_000, sound: 60_000 } as const;
const FAMILIES = ["VTSE51", "VTSE52"] as const;

type Subject = TsunamiForecastSubject | TsunamiObservationSubject;
type Level = TsunamiNotificationPayload["level"];
type InternalStep = Omit<TsunamiUnitStep, "displayChanges" | "confirmationEvidence">;
type Change = readonly [before: Subject | null, after: Subject | null, removal?: DisplayRemoval, dueWallMs?: number]; type Marks = Pick<TsunamiUnitState, "failureMarks" | "unreadableNotices">; // Change の removal・dueWallMs: 表示から外す変化の理由と表示の期限（P4-RL-AC02・AC04 (4)）
// uncovered: この受信が印に結び付けられない取りこぼしを作った（unit/operation の未確認へ、P3-CC-AC02）。
type Result = Readonly<{ step: InternalStep; changes: readonly Change[]; uncovered?: boolean }>;

// I-U-T.computation: 値に結び付けた encode byte を加算する（受信 1 回で state 全体を直列化しない）。
const encoder = new TextEncoder();
const byteCache = new WeakMap<object, number>();
function bytes(value: object): number {
  let size = byteCache.get(value);
  if (size == null) { size = encoder.encode(JSON.stringify(value)).byteLength; byteCache.set(value, size); }
  return size;
}
function listBytes(values: readonly object[]): number {
  return values.reduce((sum, item) => sum + bytes(item), 2 + Math.max(values.length - 1, 0));
}
// 配送の更新で pending が伸びうる分の予約（P3-INTENT-UPDATE-RESERVE-001）。無いと上限ちょうどの pending が更新で伸び、decode が拒否する。
function reserve(values: readonly TsunamiIntent[]): number {
  return values.reduce((sum, item) => item.disposition === "pending" ? sum + deliveryGrowth(item) : sum, 0);
}
// 観測 subject は station・推定ごとの加算（station 1 点の更新で 1024 点を直列化し直さない）。印の無い active の観測は、入力なしで付く
// 期限切れの保留の印の分を予約に含める（P3-EF-AC10 (5)。受理の fit と decode の上限の両方がこの和を使い、退去は予約ごと差し引く）。
function subjectBytes(value: Subject): number {
  if (!("stations" in value)) return bytes(value) - arrivalsBytes(value);
  let size = byteCache.get(value);
  if (size == null) {
    size = encoder.encode(JSON.stringify({ ...value, stations: [], estimations: [] })).byteLength - 4
      + listBytes(value.stations) + listBytes(value.estimations) + (visible(value) ? PENDING_MARK_BYTES : 0);
    byteCache.set(value, size);
  }
  return size;
}
function sumBytes(values: readonly Subject[]): number {
  return values.reduce((sum, item) => sum + subjectBytes(item), Math.max(values.length - 1, 0));
}
const emptyEnvelopeBytes = serializedEnvelope({ schemaVersion: SCHEMA, unit: "U-T", generation: 0, capturedAt: 0,
  payload: { schemaVersion: SCHEMA, forecasts: [], observations: [], intents: [], failureMarks: [], unreadableNotices: [] }, sha256: "0".repeat(64) }).byteLength + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES; // P3-VM-AC06・P3-NL-AC14 (7)・P3-UM-AC11 (10): envelope の inputBoundary・losses・カードの最大（器からは引かない）
// 62: generation と capturedAt が 0 から 32 桁まで伸びる分（U-F と同じ予約）。
function generationBytes(forecasts: readonly Subject[], observations: readonly Subject[], intents: readonly TsunamiIntent[],
  marks: Marks): number { // P3-UM-AC12 (4): 読めない報の印も failureMarks と同じ加算
  return emptyEnvelopeBytes + 62 + sumBytes(forecasts) + sumBytes(observations)
    + intents.reduce((sum, item) => sum + bytes(item) + deliveryGrowth(item), Math.max(intents.length - 1, 0))
    + [marks.failureMarks, marks.unreadableNotices].reduce((total, list) => total + list.reduce((sum: number, item: object) => sum + bytes(item), Math.max(list.length - 1, 0)), 0);
}

// nextDeadline の最小値は配列に結び付けて持つ（weather-timeseries-unit の先例）。
const deadlineCache = new WeakMap<readonly object[], number>();
function subjectDeadline(values: readonly Subject[]): number {
  let at = deadlineCache.get(values);
  if (at == null) {
    at = values.reduce((min, item) => Math.min(min,
      item.effective === "active" ? ("validUntil" in item ? item.validUntil ?? Infinity : Infinity) : item.retainUntil ?? Infinity), Infinity);
    deadlineCache.set(values, at);
  }
  return at;
}
// P3-EF-AC11 (2): 根拠で当てない種類を比べないよう、観測の表示の期限・回収の期限・保留の観測を別々に持つ（nextDeadline は上の全部の最小）。
const displayMin = cachedMin<TsunamiObservationSubject>((item) => visible(item) ? item.validUntil ?? Infinity : Infinity);
const recallMin = cachedMin<Subject>((item) => item.effective === "active" ? Infinity : item.retainUntil ?? Infinity);
const pendingMin = cachedMin<TsunamiObservationSubject>((item) => item.effective === "active" && item.expiryPending === true ? 0 : Infinity);
function intentDeadline(values: readonly TsunamiIntent[]): number {
  let at = deadlineCache.get(values);
  if (at == null) { at = values.reduce((min, item) => Math.min(min, item.expiresAt), Infinity); deadlineCache.set(values, at); }
  return at;
}
function deadlineAt(state: TsunamiUnitState): number {
  return Math.min(subjectDeadline(state.forecasts), subjectDeadline(state.observations), intentDeadline(state.intents),
    ...state.failureMarks.map((item) => item.until));
}
function nextDeadline(state: TsunamiUnitState): RuntimeUnitDeadline | null {
  const at = deadlineAt(state);
  return at === Infinity ? null : { wallTimeMs: at, monotonicMs: null };
}
function dirty(persistence: PersistenceStatus, monotonicMs: number): PersistenceStatus {
  const progress = { ...persistence, currentGeneration: persistence.currentGeneration + 1,
    dirtySince: persistence.dirtySince ?? monotonicMs };
  return persistence.kind === "saved" ? { ...progress, kind: "pending" } : progress;
}
function idle(state: TsunamiUnitState): InternalStep {
  return { state, nextDeadline: nextDeadline(state), decisions: [], intents: [], outcomes: [], diagnostics: [] };
}
// 期限切れの保留の印のある観測は見えない記録として扱う（P3-EF-AC06 (1)）。
function visible(value: Subject | null): boolean {
  return value != null && value.effective === "active" && !("stations" in value && value.expiryPending === true);
}
function classOf(area: TsunamiForecastArea | TsunamiUnkeyedArea): TsunamiAreaClass {
  return "areaClass" in area ? area.areaClass : KIND_CLASS.get(area.kindCode) ?? "unknown";
}
// 期限で情報の消えた系列は未確認の印を持たない（P3-VM-AC04 の (b) の (ii)）。読めない所の印も事実と一緒に外す（P3-UM-AC01 (6)）。
function expireObservation({ unconfirmed: _mark, expiryPending: _pending, unreadable: _unreadable, ...value }: TsunamiObservationSubject,
  now: number): TsunamiObservationSubject {
  return { ...value, effective: "expired", stations: [], estimations: [], validUntil: null,
    retainUntil: (value.validUntil ?? now) + RETAIN_MS };
}
// validUntil の来た観測の形（P3-EF-AC02・AC06 (1)）: verified は観測点を捨てて expired、unverified は保留の印、awaiting は active のまま。
function lapseObservation(value: TsunamiObservationSubject, now: number, basis: WallBasis): TsunamiObservationSubject {
  if (basis === "verified") return expireObservation(value, now);
  const active: TsunamiObservationSubject = { ...value, effective: "active", retainUntil: null };
  return basis === "awaiting" ? active : { ...active, expiryPending: true };
}

// ---- 通知（questionResolutions[Q-NOTICE]） ----

const LEVELS = ["info", "normal", "warning", "critical"] as const;
const PREFIX: Readonly<Record<Operation, string>> = { normal: "", training: "【訓練】", test: "【試験】" };
// P2-A4 と同じ区分の注記行。
const LEAD: Readonly<Record<Operation, string>> = { normal: "",
  training: "訓練の電文です。通常運用の警報ではありません。\n", test: "試験の電文です。通常運用の警報ではありません。\n" };
const CANCEL_TITLE = "津波警報・注意報・予報";
const OBSERVATION_TITLE: Readonly<Record<TsunamiObservationFamily, string>> = {
  VTSE51: "津波観測に関する情報", VTSE52: "沖合の津波観測に関する情報" };

function maxLevel(left: Exclude<Level, "cancel">, right: Exclude<Level, "cancel">): Exclude<Level, "cancel"> {
  return LEVELS.indexOf(left) >= LEVELS.indexOf(right) ? left : right;
}
// P3-C5-NOTICE-LEVELS=A の変化の段階。注意報への発令・引上げ・区域拡大は警報の音（P3-NL-AC11 (1)、H09）。
function riseLevel(value: TsunamiAreaClass): Exclude<Level, "cancel"> {
  return value === "majorWarning" ? "critical" : value === "warning" || value === "unknown" || value === "advisory" ? "warning" : "info";
}
// P3-NL-AC11 (4): 置換・退去の群は intent の群（A7 と同じ欄）で比べる。
function groupRank(intent: TsunamiIntent): number {
  return intent.priorityGroup === "normalTsunamiEmergency" ? 1 : 2;
}
function payloadOf(operation: Operation, level: Level, title: string, body: string, correction: boolean): TsunamiNotificationPayload {
  return { domain: "tsunami", level, title: PREFIX[operation] + (correction ? `[訂正] ${title}` : title),
    body: LEAD[operation] + (correction ? `訂正: ${body}` : body) };
}
// P3-CC-D-PENDING=A・D-FAILNOTICE=A の文面の時刻（報の ReportDateTime を JST の HH:MM に）。
function jstClock(raw: string): string {
  return new Date(Date.parse(raw) + 32_400_000).toISOString().slice(11, 16);
}
const FAIL_BODY = "保持できる量の上限に達したため、この情報を処理できませんでした。";
// P3-NL-AC01: ID は世代番号を含まない。系列の印に同じ版の鍵と種類があれば作らない。
// emergency は報が警報以上（未知の区分を含む）への発令・引上げ・区域拡大を含むか（P3-NL-AC11 (2)）。
function intentsFor(source: ReportRef, transition: TsunamiIntent["transition"], payload: TsunamiNotificationPayload,
  now: number, notice: Readonly<{ mark: NoticeMark | undefined; version: string }>, emergency = false): TsunamiIntent[] {
  if (noticed(notice.mark, notice.version, noticeKind(transition))) return [];
  // P3-C5-TRAINING=A: training/test は desktop だけ。
  const channels = source.operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const;
  return channels.map((channel) => ({ id: noticeId("U-T", source.subject, "", source, transition, channel), unit: "U-T",
    subject: source.subject, operation: source.operation, source, transition, channel, payload, createdAt: now, expiresAt: now + TTL[channel],
    nextAttemptAt: now, attempts: 0, configRevision: SCHEMA, disposition: "pending", ...freshState("U-T", source.operation, emergency) }));
}

// P3-C5-REPLACEMENT=A と Q-NOTICE.capacity。置換は同じ subject・channel で同群以上の pending だけ、取消は subject の全 pending。lowered（区分の最大が直前の記録より下がった報の subject）は、新しい intent が容量で入るかによらず、その subject の緊急群の pending を外す（P3-C5-REPLACEMENT の ruling、作者の裁定 2026-10-29「保存待ちの古い音を残さない」。r1 の統合担当の決め）。
function admit(current: readonly TsunamiIntent[], fresh: readonly TsunamiIntent[], cancelSubject: string | null, sounding = false, lowered: string | null = null, room = Infinity):
  Readonly<{ intents: readonly TsunamiIntent[]; admitted: readonly TsunamiIntent[]; dropped: number }> {
  const pending = current;
  const superseded = new Set(cancelSubject == null ? [] : pending.filter((item) => item.subject === cancelSubject));
  const evicted = new Set<TsunamiIntent>();
  const admitted: TsunamiIntent[] = [];
  let refused = 0; if (lowered != null) for (const item of pending) if (item.subject === lowered && groupRank(item) === 1) superseded.add(item); // 取り直しの候補の intent（origin=recovery）は足さずに置換だけを当てる（P3-REC-D-UNIT-ENTRANCE=A、live なら置き換える古い pending を外す）。採用の step の音（sounding）は足す
  for (const intent of fresh) { if (!sounding && intent.source.origin === "recovery") { for (const item of pending) if (item.subject === intent.subject && item.channel === intent.channel && groupRank(item) >= groupRank(intent)) superseded.add(item); continue; }
    const rank = groupRank(intent);
    const live = pending.filter((item) => !superseded.has(item) && !evicted.has(item));
    const replaced = live.filter((item) => item.subject === intent.subject && item.channel === intent.channel && groupRank(item) >= rank);
    // P4-TRL-AC01・AC04 (1)(2)(3): live の続報が同じ channel の緊急群の未配送を置き換えるときは、その段との重いほうを保つ（緊急群を置き換えるのは緊急群の続報だけ〔同群以上〕。容量もこの形で数える、AC04 (5)）。取り直しの採用の音には当てない（P4-TRL-D-RECOVERY=A）。
    let level = intent.payload.level;
    if (!sounding && level !== "cancel")
      for (const item of replaced) if (groupRank(item) === 1 && item.payload.level !== "cancel") level = maxLevel(level, item.payload.level);
    const entry = level === intent.payload.level ? intent : { ...intent, payload: { ...intent.payload, level } };
    const kept = live.filter((item) => !replaced.includes(item));
    // 台帳 239: 残す待ちと同じ ID は足さない（記録の退去で印を失った版を受け直すと出る。無いと ID が重なり、保存を読み戻せない。P4-NQ-AC02 (1) と同じ）。
    if (kept.some((item) => item.id === intent.id)) continue;
    const values = [...kept, ...admitted, entry];
    const out: TsunamiIntent[] = [];
    // 予約込みの byte は初回に数え、退去のたびに 1 件分を引く（受理 1 回を O(pending) に保つ、P3-IUR-RES-03）。
    let count = values.length, size = listBytes(values) + reserve(values);
    const fits = () => count <= PENDING_ITEMS && size <= Math.min(PENDING_BYTES, room);
    if (!fits()) {
      // 下位群だけを A7 の選択順の逆（期限・生成時刻・ID の遅い順）で必要数だけ退去する。同群以上は退去しない。
      const lower = kept.filter((item) => groupRank(item) > rank).sort((left, right) => right.expiresAt - left.expiresAt
        || right.createdAt - left.createdAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
      for (const item of lower) {
        if (fits()) break;
        out.push(item);
        count--;
        size -= bytes(item) + 1 + deliveryGrowth(item);
      }
      // channel ごとに全採用か未採用。未採用なら既存の pending を保つ。
      if (!fits()) { refused++; continue; }
    }
    for (const item of replaced) superseded.add(item);
    for (const item of out) evicted.add(item);
    admitted.push(entry);
  }
  // P3-NL-AC05 (1): 置換・退去した intent は intents から外す（結果は系列の印に残る）。
  const intents = [...current.filter((item) => !superseded.has(item) && !evicted.has(item)), ...admitted];
  return { intents, admitted, dropped: evicted.size + refused };
}

// ---- 容量（P3-C5-CAPACITY=A） ----

// training/test の受理は normal の記録を active・非 active とも退去しない（D-OPERATION=A、P3-OPCAP-AC01）。
// 第 1 段は受けた入力の根拠が verified のときだけ。保留の観測は見えない記録の段に入る（P3-EF-AC03・AC06 (5)）。
function tier(value: Subject, now: number, incoming: Operation, verified: boolean): number | null {
  if (value.operation === "normal" && incoming !== "normal") return null;
  if (!visible(value)) return verified && value.retainUntil != null && value.retainUntil <= now ? 0 : 1;
  return value.operation === "normal" ? null : 2;
}
function oldest(left: Subject, right: Subject): number {
  const time = Date.parse(left.source.reportDateTimeRaw) - Date.parse(right.source.reportDateTimeRaw);
  if (time !== 0) return time;
  const a = [left.operation, left.subject, left.source.inputId], b = [right.operation, right.subject, right.source.inputId];
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  return 0;
}

// 超過した上限ごとに、その超過を実際に減らす subject だけを (1) 期限切れの非 active (2) 最古の非 active (3) training/test の
// active の順に退去する。受ける報が training/test なら normal の subject は (1)(2) とも候補にしない（P3-OPCAP-AC01）。候補で収まらなければ
// null（capacityExceeded）。
// ponytail: 退去の順は超過の種類ごとに 1 回並べる。退去は稀で上限 512・1024 に限られる（AGENTS.md の稀な一括処理）。
function fit(forecasts: readonly TsunamiForecastSubject[], observations: readonly TsunamiObservationSubject[],
  intents: readonly TsunamiIntent[], marks: Marks, target: string, now: number, incoming: Operation, verified: boolean):
  Readonly<{ forecasts: readonly TsunamiForecastSubject[]; observations: readonly TsunamiObservationSubject[];
    evicted: readonly Subject[] }> | null {
  const obsCount = { VTSE51: 0, VTSE52: 0 }, stationCount = { VTSE51: 0, VTSE52: 0 };
  for (const item of observations) { obsCount[item.family]++; stationCount[item.family] += item.stations.length; }
  let forecastCount = forecasts.length;
  let size = generationBytes(forecasts, observations, intents, marks);
  if (forecastCount <= FORECAST_LIMIT && size <= GENERATION_LIMIT && FAMILIES.every((family) =>
    obsCount[family] <= OBSERVATION_LIMIT && stationCount[family] <= STATION_LIMIT)) return { forecasts, observations, evicted: [] };
  const evicted = new Set<Subject>();
  const remove = (item: Subject) => {
    if (evicted.has(item)) return;
    evicted.add(item);
    size -= subjectBytes(item) + 1;
    if ("stations" in item) { obsCount[item.family]--; stationCount[item.family] -= item.stations.length; return; }
    forecastCount--;
    // P3-C5-OBS-LIFETIME=A: VTSE41 の退去は同じ operation・EventID の forecastEnded の観測を同じ参照交換で消す。
    for (const value of observations) if (value.effective === "forecastEnded" && value.operation === item.operation
      && value.eventId === item.eventId && value.subject !== target) remove(value);
  };
  const run = (pool: readonly Subject[], over: () => boolean): boolean => {
    if (!over()) return true;
    const ranked = pool.flatMap((item) => {
      const rank = item.subject === target || evicted.has(item) ? null : tier(item, now, incoming, verified);
      return rank == null ? [] : [{ item, rank }];
    }).sort((left, right) => left.rank - right.rank || oldest(left.item, right.item));
    for (const { item } of ranked) { if (!over()) break; remove(item); }
    return !over();
  };
  const ok = run(forecasts, () => forecastCount > FORECAST_LIMIT)
    && FAMILIES.every((family) => run(observations.filter((item) => item.family === family), () => obsCount[family] > OBSERVATION_LIMIT))
    && FAMILIES.every((family) => run(observations.filter((item) => item.family === family && item.stations.length > 0),
      () => stationCount[family] > STATION_LIMIT))
    && run([...forecasts, ...observations], () => size > GENERATION_LIMIT);
  if (!ok) return null;
  return { forecasts: forecasts.filter((item) => !evicted.has(item)),
    observations: observations.filter((item) => !evicted.has(item)), evicted: [...evicted] };
}

// ---- outcome と view ----

function highest(value: Subject): TsunamiAreaClass | null {
  if ("stations" in value) return null;
  let best: TsunamiAreaClass | null = null;
  for (const area of [...value.areas, ...value.unkeyedAreas]) {
    const current = classOf(area);
    if (AREA_RANK[current] > 0 && (best == null || AREA_RANK[current] > AREA_RANK[best])) best = current;
  }
  return best;
}
const viewOutcomeCache = new WeakMap<Subject, SubjectOutcome>();
function subjectOutcome(value: Subject, extra: Readonly<Record<string, JsonValue>> | null = null,
  changedFields: readonly string[] = []): SubjectOutcome {
  const reusable = extra == null && changedFields.length === 0;
  const cached = reusable ? viewOutcomeCache.get(value) : undefined;
  if (cached != null) return cached;
  const facts: Record<string, JsonValue> = "stations" in value
    ? { family: value.family, eventId: value.eventId, effective: value.effective, stationCount: value.stations.length }
    : { family: "VTSE41", eventId: value.eventId, effective: value.effective };
  const result: SubjectOutcome = { subject: value.subject, operation: value.operation, informationType: value.source.infoTypeRaw,
    transition: value.effective, severity: highest(value), source: value.source, facts: { ...facts, ...extra }, changedFields };
  if (reusable) viewOutcomeCache.set(value, result);
  return result;
}
function displaySubject(value: Subject): Extract<RuntimeDisplaySubject, Readonly<{ unit: "U-T" }>> {
  return { unit: "U-T", operation: value.operation, subject: value.subject, office: null,
    current: shown(value), subjects: [subjectOutcome(value)] };
}

// P4-NMK-AC05 (6)・台帳 240: 発表時刻と報番号（予報は空のまま）が同じ取消の送り直しは、比べる時刻だけを進める。待っている取消の知らせを外さず、もう 1 度は知らせない（予報は、前の知らせが待っているか外へ出た時だけ、P4-NMK-AC01 (9)）。
const resentCancel = (existing: Subject | null, { cancelled, source }: ForecastCandidate | ObservationCandidate): boolean => cancelled && existing?.effective === "cancelled"
  && Number(existing.source.serialRaw) === Number(source.serialRaw) && Date.parse(existing.source.reportDateTimeRaw) === Date.parse(source.reportDateTimeRaw);

// ---- VTSE41（I-U-T.forecastSemantics、Q-ENUM.revisionOrder） ----

// P3-VM-AC03: 手元の版を残して系列に未確認の印を付ける（同じ時刻の食い違い・比べる時刻の欠け）。
// 印は保存の byte に入るので採用と同じ fit を通す。収まらなければ印を置かず unit/operation の未確認へ寄せる（P3-CC-AC02 と同じ）。
function hold(state: TsunamiUnitState, candidate: ForecastCandidate | ObservationCandidate, clock: ClockReading, basis: WallBasis, mark: ReportRef | null,
  missing: boolean): Result {
  const step: InternalStep = { ...idle(state), decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged",
    reason: "stale" }], diagnostics: [{ level: "WARN", component: "tsunami", reason: missing ? "requiredStructureMissing" : "tsunamiRevisionConflict",
    inputId: candidate.source.inputId, unit: "U-T" }] };
  const found = (candidate.kind === "forecast" ? state.forecasts : state.observations).find((item) => item.subject === candidate.subject);
  if (found == null || mark == null || found.unconfirmed === mark) return { changes: [], step };
  const marked = <T extends Subject>(values: readonly T[]): readonly T[] => values.map((item) => item === found ? { ...item, unconfirmed: mark } : item);
  const forecasts = candidate.kind === "forecast" ? marked(state.forecasts) : state.forecasts;
  const observations = candidate.kind === "observation" ? marked(state.observations) : state.observations;
  const fitted = fit(forecasts, observations, state.intents, state, candidate.subject, clock.wallTimeMs, candidate.operation,
    basis === "verified");
  if (fitted == null) return { changes: [], step, uncovered: true };
  const next: TsunamiUnitState = { ...state, forecasts: fitted.forecasts, observations: fitted.observations,
    persistence: dirty(state.persistence, clock.monotonicMs) };
  return { changes: [...(candidate.kind === "forecast" ? fitted.forecasts : fitted.observations).filter((item) => item.subject === candidate.subject).map((item): Change => [found, item]), ...fitted.evicted.map((item): Change => [item, null, "evicted"])], step: { ...step, state: next, nextDeadline: nextDeadline(next), // P3-THM-AC01 (1): 印も表示差分に積む（無いと再起動まで view に出ない）。fit は target を退去しないので after は 1 件
    diagnostics: [...step.diagnostics, ...fitted.evicted.length === 0 ? [] : [{ level: "INFO" as const, component: "tsunami",
      reason: "tsunamiCapacityEvicted" as const, unit: "U-T" as const, count: fitted.evicted.length }]] } };
}

function transitionOf(from: TsunamiAreaClass, to: TsunamiAreaClass, wasActive: boolean): TsunamiTransitionRecord["transition"] | null {
  const before = AREA_RANK[from], after = AREA_RANK[to];
  if (before === 0) return after === 0 ? null : wasActive ? "expanded" : "issued";
  if (after === 0) return "released";
  return after > before ? "upgraded" : after < before ? "downgraded" : null;
}

function forecastTitle(next: TsunamiForecastSubject, wasActive: boolean): string {
  // Q-NOTICE.payload: 直前が active の released は予報区域が残っていても解除。直前が active でない released は下の式で予報か解除。
  if (next.effective === "released" && wasActive) return "津波警報・注意報の解除";
  const areas = [...next.areas, ...next.unkeyedAreas];
  const named: readonly [TsunamiAreaClass, string][] = [["majorWarning", "大津波警報"], ["warning", "津波警報"]];
  for (const [value, name] of named) if (areas.some((area) => classOf(area) === value)) return name;
  const unknown = areas.find((area) => classOf(area) === "unknown");
  if (unknown != null) return readable(unknown.kindName);
  return areas.some((area) => classOf(area) === "advisory") ? "津波注意報"
    : areas.some((area) => classOf(area) === "forecast") ? "津波予報" : "津波警報・注意報の解除";
}

// origin=recovery（C16 の候補の作成）は意味を当てるが intent を作らない（P3-REC-D-UNIT-ENTRANCE=A。引上げの音は採用の step の recoveryNotices）。
function receiveForecast(state: TsunamiUnitState, candidate: ForecastCandidate, clock: ClockReading, basis: WallBasis): Result {
  const recovering = candidate.source.origin === "recovery";
  const index = state.forecasts.findIndex((item) => item.subject === candidate.subject);
  const existing = index < 0 ? null : state.forecasts[index];
  const unchanged = (reason: "duplicate" | "stale", diagnostics: readonly DiagnosticDetails[] = []): Result => ({ changes: [],
    step: { ...idle(state), decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged", reason }],
      diagnostics } });
  // P3-VM-AC03: compareVersion で比べ、InfoType の順位は使わない。同じ版で中身（InfoType を含む）が違えば先着を保って印を付ける。
  const version = stepVersion(existing == null ? null : { version: existing.source, source: existing.source, cancelled: existing.effective === "cancelled" },
    existing?.unconfirmed ?? null, candidate.source, () => existing != null && existing.source.infoTypeRaw.trim() === candidate.source.infoTypeRaw.trim()
      && (existing.effective === "cancelled" ? candidate.cancelled : !candidate.cancelled
        && isDeepStrictEqual(existing.areas, candidate.areas) && isDeepStrictEqual(existing.unkeyedAreas, candidate.unkeyedAreas)), candidate.cancelled);
  if (version.kind === "older" || version.kind === "duplicate") return unchanged(version.kind === "older" ? "stale" : "duplicate");
  // 取り直しの本文も通常の版の比べだけにかけ、決まらなければ採らない（印も置かず、K7 の印も外さない）。noChange の結果を owner が adopted
  // 以外（held）にし、その unit は確認されない（作者裁定 2026-10-28 午後: 一覧の順による強制の採用はしない）。
  if (version.kind === "held") return recovering ? { changes: [], step: { ...idle(state), decisions: [{ subject: candidate.subject,
    operation: candidate.operation, decision: "unchanged", reason: "noChange" }] } } : hold(state, candidate, clock, basis, version.mark, version.missing);
  // P3-REC-AC08: 取り直しの報は元報の ReportDateTime を時刻にする（採用の時刻から数えると保持の期限が延びる）。
  const now = recovering ? Math.min(clock.wallTimeMs, candidate.reportDateTimeMs) : clock.wallTimeMs;
  const wasActive = existing?.effective === "active";
  // P3-NL-AC02 (2)(4): 印は系列の記録と同じに生きるので、作り直す記録へ引き継ぐ。版の鍵の digest は受理 1 回に 1 回（P3-NL-AC16）。
  const notice = { mark: existing?.notice, version: versionDigest(candidate.source) };
  const kept = existing?.notice == null ? {} : { notice: existing.notice };
  // P3-C5-TRANSITION-BASIS=A: 保存している区域との差。subject が無いか取消なら直前は全区域 none。
  const prior = existing == null || existing.effective === "cancelled" ? [] : existing.areas;
  const transitions: TsunamiTransitionRecord[] = [];
  let next: TsunamiForecastSubject;
  if (candidate.cancelled) {
    rememberCancel(candidate.source, candidate.title ?? CANCEL_TITLE);
    next = { subject: candidate.subject, eventId: candidate.eventId, operation: candidate.operation, source: candidate.source,
      effective: "cancelled", areas: [], unkeyedAreas: [],
      retainUntil: existing != null && !wasActive && existing.retainUntil != null ? existing.retainUntil : now + RETAIN_MS, ...kept };
  } else {
    const before = new Map(prior.map((area) => [area.code, area]));
    const codes = new Set(candidate.areas.map((area) => area.code));
    for (const area of candidate.areas) {
      const from = before.get(area.code)?.areaClass ?? "none";
      const transition = transitionOf(from, area.areaClass, wasActive);
      if (transition != null) transitions.push({ areaCode: area.code, from, to: area.areaClass, transition });
    }
    for (const area of prior) if (!codes.has(area.code)) {
      const transition = transitionOf(area.areaClass, "none", wasActive);
      if (transition != null) transitions.push({ areaCode: area.code, from: area.areaClass, to: "none", transition });
    }
    // unkeyedAreas は effective と残った区分の段階にだけ数える（P3-C5-KIND-ENUM=B）。
    const active = [...candidate.areas, ...candidate.unkeyedAreas].some((area) => AREA_RANK[classOf(area)] >= 2);
    next = { subject: candidate.subject, eventId: candidate.eventId, operation: candidate.operation, source: candidate.source,
      effective: active ? "active" : "released", areas: candidate.areas, unkeyedAreas: candidate.unkeyedAreas,
      retainUntil: active ? null : existing?.effective === "released" && existing.retainUntil != null ? existing.retainUntil : now + RETAIN_MS, ...kept, ...active ? keptArrivals(existing, candidate.source) : {},
      ...candidate.unreadable == null ? {} : { unreadable: candidate.unreadable }, ...active && candidate.warningComment != null ? { warningComment: candidate.warningComment } : {} };
  }
  // P3-CC-AC03(3)(4): 印は印の版以上の採用で消える。古い報の採用では active の記録へ引き継ぎ、active でなければ外して unit の未確認へ移す。
  const mark = existing?.unavailable;
  const keep = mark != null && compareVersion(mark.source, candidate.source) === "older";
  if (keep && next.effective === "active") next = { ...next, unavailable: mark };
  if (version.mark != null) next = { ...next, unconfirmed: version.mark };
  const lost = keep && next.effective !== "active";
  const raised = transitions.filter((item) => item.transition === "issued" || item.transition === "expanded" || item.transition === "upgraded");
  const lowered = transitions.some((item) => item.transition === "downgraded" || item.transition === "released");
  const series: TsunamiReportSeries = raised.length !== 0 ? lowered ? "mixed" : "escalation" : lowered ? "deescalation" : "none";

  // P3-C5-OBS-LIFETIME=A: 同じ採用の中で同じ operation・EventID の観測の生死を決める。
  const changes: Change[] = [];
  let observationsChanged = false;
  const observations = state.observations.map((item) => {
    // 保留の観測は予報の生死で形を変えない（見える状態に戻さない、P3-EF-AC06 (5)）。
    if (item.operation !== candidate.operation || item.eventId !== candidate.eventId || item.expiryPending === true) return item;
    let after = item;
    if (next.effective !== "active") {
      if ((item.effective === "active" || item.effective === "forecastEnded") && (item.effective !== "forecastEnded"
        || item.retainUntil !== next.retainUntil)) after = { ...item, effective: "forecastEnded", retainUntil: next.retainUntil };
    } else if (item.effective === "forecastEnded")
      after = item.validUntil != null && item.validUntil > now ? { ...item, effective: "active", retainUntil: null }
        : lapseObservation(item, now, basis);
    if (after !== item) { observationsChanged = true; changes.push([item, after, next.effective !== "active" ? candidate.cancelled ? "cancelled" : "ended" : "expired"]); } // 観測は予報の原因と同じ語（表 §1.2 の U-T）
    return after;
  });

  const same = existing != null && existing.effective === next.effective && !observationsChanged && existing.unavailable === next.unavailable && existing.warningComment === next.warningComment
    && isDeepStrictEqual(existing.areas, next.areas) && isDeepStrictEqual(existing.unkeyedAreas, next.unkeyedAreas);
  // P4-NTS-AC10・P4-NMK-AC04 (10): 有効な予報の同じ中身の続報は、最も新しい知らせが全部届いた系列では知らせない。到達の字だけの違いは数えない。
  const repeated = same && wasActive && next.effective === "active" && candidate.infoRank !== 2 && state.undelivered?.get(candidate.subject)?.length === 0;
  // 台帳 240・P4-NMK-AC01 (9): 取消の送り直しを黙らせるのは、前の取消の知らせの全部が、待っているか外へ出た時だけ（門が止めた・待ちに入らなかった・期限で消えた時は知らせる）。起動の後は出たか分からないので、通知と音（訓練・試験は通知だけ）が揃って待っている時だけ黙る。
  const told = state.undelivered?.get(candidate.subject), again = resentCancel(existing, candidate);
  const waiting = !again ? [] : state.intents.flatMap((item) => item.subject === candidate.subject && item.transition === "cancelled" ? [item.id] : []);
  const resent = again && (told == null ? waiting.length === (candidate.operation === "normal" ? 2 : 1) : told.every((id) => waiting.includes(id)));
  let fresh: TsunamiIntent[] = [];
  const raisedToWarning = raised.some((item) => AREA_RANK[item.to] >= AREA_RANK.warning);
  if (candidate.cancelled) {
    // P3-NL-AC09 (1): 取消の前に active だったか、系列の印に通知の証拠がある subject だけ通知する（H19）。文面は AC10。
    if (!recovering && !resent && existing != null && (wasActive || heard(existing.notice))) {
      const text = cancelText(candidate.title ?? CANCEL_TITLE, existing.effective === "cancelled" ? null : existing.source.reportDateTimeRaw); // もう取消の記録の時刻は、取り消した報の時刻ではない（P3-NL-AC10 (1)）
      fresh = intentsFor(candidate.source, "cancelled", payloadOf(candidate.operation, "cancel", text.title, text.body, false), now, notice);
    }
  } else if (!repeated) {
    const change = raised.reduce<Exclude<Level, "cancel">>((level, item) => maxLevel(level, riseLevel(item.to)), "info");
    const remaining = next.effective === "active" ? "normal" : "info";
    const title = forecastTitle(next, wasActive);
    // P4-NTX-D-LASTKIND: 本文の「新たに」「引き下げ」「解除」は電文が書く前の区分で、音の段は手元の前の記録（transitions）で決める。
    const moves = movesOf(candidate);
    // P4-NTX-AC02 (2): 津波予報の組は、注意報以上の区域も下がった区域も無い報でだけ書く。
    const [top, ...others] = next.effective === "active" || moves.lowered.length === 0
      ? currentParts([...candidate.areas, ...candidate.unkeyedAreas], moves.raised, moves.settled) : [];
    const [evacuate, headline] = top == null ? ["", candidate.headline ?? ""] : splitEvacuation(candidate.headline ?? "");
    const parts = [top ?? "", evacuate, others.join("・"), ...moves.lowered, ...moves.stated, headline].filter((part) => part !== "");
    const transition = !wasActive && next.effective === "active" ? "activated" : wasActive && next.effective !== "active" ? "released" : "updated";
    fresh = intentsFor(candidate.source, transition, payloadOf(candidate.operation, maxLevel(change, remaining), title,
      parts.length === 0 ? title : parts.join(" / "), candidate.infoRank === 2), now, notice, raisedToWarning);
  }
  changes.push([existing, next, candidate.cancelled ? "cancelled" : "ended"]);
  const forecasts = index < 0 ? [...state.forecasts, next] : state.forecasts.map((item, at) => at === index ? next : item);
  const semantic = !same || !isDeepStrictEqual(existing?.arrivals, next.arrivals);
  const result = adopt(state, candidate, clock, basis, { forecasts, observations, fresh, cancelSubject: candidate.cancelled && !(again && fresh.length === 0) ? candidate.subject : null, // 送り直しは、替わりの知らせを作った時だけ待ちを外す（台帳 240）
    semantic, changes, target: next, facts: { areaTransitions: transitions, series, ...cancelledFact(candidate, existing) }, missing: version.missing, notice,
    emergency: raisedToWarning && !recovering, lowered: !candidate.cancelled && existing != null && existing.effective !== "cancelled" && topRank(next) < topRank(existing) ? candidate.subject : null });
  // uncovered があるのは拒否の結果だけ（refuse）。採用できたときだけ、外した印を unit の未確認へ移す。
  return lost && result.uncovered == null ? { ...result, uncovered: true } : result;
}

// ---- VTSE51/52（P3-C5-OBS-MERGE=B、P3-C5-OBS-LIFETIME=A） ----

function receiveObservation(state: TsunamiUnitState, candidate: ObservationCandidate, clock: ClockReading, basis: WallBasis): Result {
  const index = state.observations.findIndex((item) => item.subject === candidate.subject);
  const existing = index < 0 ? null : state.observations[index];
  const unchanged = (reason: "duplicate" | "stale", diagnostics: readonly DiagnosticDetails[] = []): Result => ({ changes: [],
    step: { ...idle(state), decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged", reason }],
      diagnostics } });
  // 取消・期限切れの記録は中身を捨てているので、同じ時刻の報は比べられず、印も付けずに捨てる（P3-VM-AC04 の (b) の (ii)）。
  const retained = existing == null || existing.effective === "cancelled" || existing.effective === "expired" ? null : existing;
  if (existing != null && retained == null && !candidate.cancelled && compareVersion(existing.source, candidate.source) === "same") return unchanged("stale");
  // 保留の観測は中身を持つので、同じ時刻の食い違いを比べる（P4-NMK-AC05 (2)）。画面から外れているので、より新しい報は空の直前から始め直す。
  const matches = retained != null && !candidate.cancelled && sameObservation(retained, candidate);
  const base = retained?.expiryPending === true ? null : retained;
  const same = base != null && matches;
  // P4-NMK-AC05 (2): 予報と同じく Control/DateTime で比べ、採った 1 通で丸ごと置き換える。
  const version = stepVersion(existing == null ? null : { version: existing.source, source: existing.source, cancelled: existing.effective === "cancelled" },
    existing?.unconfirmed ?? null, candidate.source, () => candidate.cancelled ? existing?.effective === "cancelled"
      : matches && existing?.source.infoTypeRaw.trim() === candidate.source.infoTypeRaw.trim(), candidate.cancelled);
  if (version.kind === "older" || version.kind === "duplicate") return unchanged(version.kind === "older" ? "stale" : "duplicate");
  if (version.kind === "held") return hold(state, candidate, clock, basis, version.mark, version.missing);
  const now = clock.wallTimeMs;
  const wasActive = visible(existing);
  const forecast = state.forecasts.find((item) => item.operation === candidate.operation && item.eventId === candidate.eventId);
  // P3-NL-AC02 (2)(4): 印は記録へ引き継ぐ。
  const kept = existing?.notice == null ? {} : { notice: existing.notice };
  const notice = { mark: existing?.notice, version: versionDigest(candidate.source) };
  // P3-UM-AC04 (4): Serial の読めない版の前後は、中身が同じなら通知しない（Serial だけ違う同じ中身の報）。報を 1 度も知らせていない系列は知らせる。
  const repeated = same && (hasPart(candidate.unreadable ?? undefined, "serial") || hasPart(base.unreadable, "serial"))
    && base.notice?.kinds.includes("report") === true;
  const resent = candidate.source.serialRaw !== "" && resentCancel(existing, candidate);
  let next: TsunamiObservationSubject, late = false;
  if (candidate.cancelled) {
    next = { subject: candidate.subject, eventId: candidate.eventId, operation: candidate.operation, family: candidate.family,
      source: candidate.source, effective: "cancelled", stations: [], estimations: [], validUntil: null,
      retainUntil: existing != null && existing.effective !== "active" && existing.retainUntil != null ? existing.retainUntil : now + RETAIN_MS, ...kept };
  } else {
    const validUntil = candidate.reportDateTimeMs + VALID_MS;
    const ended = forecast != null && forecast.effective !== "active";
    next = { subject: candidate.subject, eventId: candidate.eventId, operation: candidate.operation, family: candidate.family,
      source: candidate.source, effective: ended ? "forecastEnded" : "active", stations: candidate.stations,
      estimations: candidate.estimations, validUntil, retainUntil: ended ? forecast.retainUntil : null,
      ...version.mark == null ? {} : { unconfirmed: version.mark }, ...kept, ...candidate.unreadable == null ? {} : { unreadable: candidate.unreadable } };
    // 表示の期限を過ぎてから採る観測は期限切れの形にし、鳴らさない（P3-EF-AC05 (5) と同じ形）。
    late = !ended && validUntil <= now;
    if (late) next = lapseObservation(next, now, basis);
  }
  const title = OBSERVATION_TITLE[candidate.family];
  // P3-C5-NOTICE-OBSERVATION=C: 観測は info。forecastEnded のままの採用では作らない（P3-C5-OBS-LIFETIME=A の例外）。
  const cancel = candidate.cancelled && !resent && existing != null && (wasActive || heard(existing.notice))
    ? cancelText(candidate.title ?? title, existing.source.reportDateTimeRaw) : null;
  const fresh = candidate.cancelled
    ? cancel != null ? intentsFor(candidate.source, "cancelled", payloadOf(candidate.operation, "cancel", cancel.title, cancel.body, false),
      now, notice) : []
    : visible(next) && !late && !repeated ? intentsFor(candidate.source, wasActive ? "updated" : "activated", payloadOf(candidate.operation,
      "info", title, [...observedParts(candidate.stations), candidate.headline ?? ""]
        .filter((part) => part !== "").join(" / ") || title, candidate.infoRank === 2), now, notice) : [];
  const observations = index < 0 ? [...state.observations, next] : state.observations.map((item, at) => at === index ? next : item);
  // P4-TSW-AC04 (7): 予報区に見える字が変わった時だけ、予報の表示の変化に積む。
  const informed = forecast == null ? undefined : receiveArrivals(state.forecasts, forecast, candidate);
  const arrived = forecast != null && informed != null && !isDeepStrictEqual(shown(forecast).areas, shown(informed).areas);
  return adopt(state, candidate, clock, basis, { forecasts: informed == null ? state.forecasts : state.forecasts.map((item) => item === forecast ? informed : item), observations, fresh,
    cancelSubject: candidate.cancelled && !resent ? candidate.subject : null,
    semantic: !same || existing?.effective !== next.effective || arrived, changes: [[existing, next, candidate.cancelled ? "cancelled" : late ? "expired" : "ended"], ...arrived ? [[forecast, informed] as const] : []], target: next, facts: cancelledFact(candidate, existing), missing: version.missing, notice,
    emergency: false });
}

// 採用の共通部: 通知の収容、容量の退去、保存世代を一回の参照交換で確定する。
function adopt(state: TsunamiUnitState, candidate: ForecastCandidate | ObservationCandidate, clock: ClockReading, basis: WallBasis, proposal: Readonly<{
  forecasts: readonly TsunamiForecastSubject[]; observations: readonly TsunamiObservationSubject[]; fresh: readonly TsunamiIntent[];
  cancelSubject: string | null; semantic: boolean; changes: readonly Change[]; target: Subject; facts: Readonly<Record<string, JsonValue>>;
  missing: boolean; notice: Readonly<{ version: string }>; emergency: boolean; lowered?: string | null;
}>): Result {
  const notices = admit(state.intents, proposal.fresh, proposal.cancelSubject, false, proposal.lowered ?? null);
  // P3-NL-AC02 (3): admit を通った版と種類を系列の印に足す（全 channel が断られた版は入れない）。
  let { forecasts, observations, changes } = proposal;
  if (notices.admitted.length !== 0) {
    const target = proposal.target, notice = markNotice(target.notice, proposal.notice.version,
      noticeKind(notices.admitted[0].transition));
    if ("stations" in target) {
      const marked = { ...target, notice };
      observations = observations.map((item) => item === target ? marked : item);
      changes = changes.map(([before, after, ...cause]): Change => [before, after === target ? marked : after, ...cause]);
    } else {
      const marked = { ...target, notice };
      forecasts = forecasts.map((item) => item === target ? marked : item);
      changes = changes.map(([before, after, ...cause]): Change => [before, after === target ? marked : after, ...cause]);
    }
  }
  // P3-UM-AC03 (3): 原文の合計（予報と観測の和）が予算を越えたら古い記録の原文から外す（印は残る）。器の退去（fit）より先に当てる。
  const slices = { forecasts, observations };
  const raw = fitRawBudget<Subject>(rawTotal(slices.forecasts, slices.observations), RAW_BUDGET, () => [...slices.forecasts, ...slices.observations],
    (item) => [Date.parse(item.source.reportDateTimeRaw), item.subject]);
  if (raw != null) {
    const pairs: (readonly [Subject, Subject])[] = [], push = (before: Subject, after: Subject) => { pairs.push([before, after]); };
    forecasts = stripAll(forecasts, raw, push);
    observations = stripAll(observations, raw, push);
    const touched = new Map(pairs);
    changes = [...changes.map(([before, after, ...cause]): Change => [before, after == null ? after : touched.get(after) ?? after, ...cause]),
      ...pairs.filter(([item]) => !changes.some(([, after]) => after === item))];
  }
  const fitted = fit(forecasts, observations, notices.intents, state, candidate.subject, clock.wallTimeMs, candidate.operation,
    basis === "verified");
  if (fitted == null) return refuse(state, candidate, clock, basis, proposal.fresh, proposal.emergency);
  const evidence = { family: candidate.family, reportDateTimeMs: candidate.reportDateTimeMs, affectedScope: "subject" as const };
  const next: TsunamiUnitState = { ...state, forecasts: fitted.forecasts, observations: fitted.observations, intents: notices.intents,
    persistence: dirty(state.persistence, clock.monotonicMs), ...candidate.kind === "forecast" ? awaiting(state.undelivered, fitted.forecasts, proposal.fresh) : {} };
  const change = proposal.semantic || fitted.evicted.length !== 0 ? "semantic" as const : "revisionOnly" as const;
  // P3-VM-D-MISSING=A の (2): 手元の版の無い比べる時刻を欠く報は採って WARN を添える。
  const diagnostics: DiagnosticDetails[] = proposal.missing ? [{ level: "WARN", component: "tsunami", reason: "requiredStructureMissing",
    inputId: candidate.source.inputId, unit: "U-T" }] : [];
  if (fitted.evicted.length !== 0) diagnostics.push({ level: "INFO", component: "tsunami", reason: "tsunamiCapacityEvicted",
    unit: "U-T", count: fitted.evicted.length });
  if (notices.dropped !== 0) diagnostics.push({ level: "INFO", component: "tsunami", reason: "notificationCapacityEvicted",
    unit: "U-T", count: notices.dropped });
  const dropped = droppedIn(raw, [...fitted.forecasts, ...fitted.observations]);
  if (dropped !== 0) diagnostics.push({ level: "INFO", component: "tsunami", reason: "unreadableDropped", unit: "U-T", count: dropped });
  return {
    changes: [...changes, ...fitted.evicted.map((item): Change => [item, null, "evicted"])],
    step: { state: next, nextDeadline: nextDeadline(next),
      decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "changed", reason: null, change,
        currentEstablished: evidence }],
      intents: notices.admitted,
      outcomes: [{ kind: "accepted", change, subjects: [subjectOutcome(proposal.target, proposal.facts,
        "stations" in proposal.target ? ["observations"] : ["forecasts"])] }],
      diagnostics },
  };
}

// 容量の拒否（P3-CC-AC03・AC04・AC10）。印 → 失敗警報 → 系列の desktop の title の書き換えの順に、前の段を確定した state へ当てる。
// 印は採用と同じ fit を通し（退去の適格性も同じ）、失敗警報と書き換えは追加の退去なしで収まるときだけ当てる。fresh は拒否した報の通知、
// emergency は拒否した報が警報以上への発令・引上げ・区域拡大を含むか（P3-NL-AC11 (4)。operation によらない）。
// ponytail: 拒否のときだけ intents（pending 128 件と終端記録）を数回なめる。平常の受信には足さない（Q-CC-COST）。
function refuse(state: TsunamiUnitState, candidate: ForecastCandidate | ObservationCandidate, clock: ClockReading, basis: WallBasis,
  made: readonly TsunamiIntent[], emergency: boolean, fresh = made.filter((item) => item.source.origin !== "recovery")): Result {
  const now = clock.wallTimeMs, operation = candidate.operation, verified = basis === "verified";
  let forecasts = state.forecasts, observations = state.observations, evicted: readonly Subject[] = [];
  let record: TsunamiForecastSubject | null = null, marked: TsunamiForecastSubject | null = null, covered = false;
  // 印は新しい版の採用が中身を包含する VTSE41 の active の記録だけに付ける。観測は unit の未確認へ寄せる（Q-CC-MARK）。
  const found = candidate.kind === "forecast" ? state.forecasts.find((item) => item.subject === candidate.subject && visible(item)) : undefined;
  if (candidate.kind === "forecast" && found != null) {
    record = found;
    if (found.unavailable != null && ["older", "same"].includes(compareVersion(found.unavailable.source, candidate.source))) covered = true;
    else {
      const next = { ...found, unavailable: { reason: "capacityExceeded" as const, source: candidate.source } };
      const fitted = fit(state.forecasts.map((item) => item === found ? next : item), state.observations, state.intents,
        state, candidate.subject, now, operation, verified);
      if (fitted != null) {
        ({ forecasts, observations, evicted } = fitted);
        marked = next;
        covered = true;
      }
    }
  }
  const fits = (values: readonly TsunamiIntent[], marks: readonly FailureMark[]) =>
    values.length <= PENDING_ITEMS && listBytes(values) + reserve(values) <= PENDING_BYTES
      && generationBytes(forecasts, observations, values, { failureMarks: marks, unreadableNotices: state.unreadableNotices }) <= GENERATION_LIMIT;
  let intents = state.intents, failureMarks = state.failureMarks;
  // D-FAILNOTICE=A: unit×operation の固定の subject。段階は上げるだけで、失敗の印の until まで同じか軽ければ鳴らさない（P3-NL-AC02 (6)）。
  const level = fresh[0]?.payload.level, failSubject = `${operation}/capacityRejected`;
  // P3-EF-AC06 (4): until を過ぎた印も、確かめた時計でなければ有効として扱う（失敗警報を重ねない）。
  const failed = state.failureMarks.find((item) => item.operation === operation && (!verified || item.until > now));
  if ((emergency && (level === "warning" || level === "critical") || candidate.kind === "observation" && level === "info") && (failed == null || LEVELS.indexOf(level) > LEVELS.indexOf(failed.level))) { // P3-UTON-AC01: 観測は info でも作る
    const at = jstClock(candidate.source.reportDateTimeRaw);
    const notices = fresh.map((item): TsunamiIntent => ({ ...item, id: failureNoticeId("U-T", failSubject, candidate.source, item.channel, now, candidate.kind === "observation" ? candidate.subject : undefined),
      subject: failSubject, payload: { ...item.payload, body: FAIL_BODY,
        title: `${PREFIX[operation]}【処理できず】${item.payload.title.slice(PREFIX[operation].length)}（${at} 発表）` } }));
    const next = [...intents.filter((item) => item.subject !== failSubject), ...notices];
    const marks = [...state.failureMarks.filter((item) => item.operation !== operation),
      { operation, level, until: Math.max(...notices.map((item) => item.expiresAt)) }];
    if (fits(next, marks)) { intents = next; failureMarks = marks; }
  }
  // D-PENDING=A: 失敗した subject のまだ鳴っていない desktop の title にだけ元の報の時刻を付ける（同じ id・期限のまま、音は変えない）。
  const rewritten = intents.map((item) => {
    if (item.subject !== candidate.subject || item.channel !== "desktop" || item.disposition !== "pending") return item;
    const tag = `${PREFIX[item.operation]}【${jstClock(item.source.reportDateTimeRaw)} 発表・遅れて通知】`;
    return item.payload.title.startsWith(tag) ? item
      : { ...item, payload: { ...item.payload, title: tag + item.payload.title.slice(PREFIX[item.operation].length) } };
  });
  if (rewritten.some((item, at) => item !== intents[at]) && fits(rewritten, failureMarks)) intents = rewritten;
  const before = new Set(state.intents);
  const touched = forecasts !== state.forecasts || intents !== state.intents;
  const next: TsunamiUnitState = touched ? { ...state, forecasts, observations, intents, failureMarks,
    persistence: dirty(state.persistence, clock.monotonicMs) } : state;
  const diagnostics: DiagnosticDetails[] = [{ level: "WARN", component: "tsunami", reason: "capacityRejected", unit: "U-T",
    inputId: candidate.source.inputId }];
  if (evicted.length !== 0) diagnostics.push({ level: "INFO", component: "tsunami", reason: "tsunamiCapacityEvicted",
    unit: "U-T", count: evicted.length });
  return {
    changes: marked == null ? [] : [[record, marked], ...evicted.map((item): Change => [item, null, "evicted"])], uncovered: !covered,
    step: { state: next, nextDeadline: nextDeadline(next),
      decisions: [marked == null ? { subject: candidate.subject, operation, decision: "capacityExceeded" }
        : { subject: candidate.subject, operation, decision: "changed", reason: null, change: "semantic", currentEstablished: null }],
      intents: intents.filter((item) => !before.has(item)),
      outcomes: marked == null ? [] : [{ kind: "accepted", change: "semantic", subjects: [{ subject: candidate.subject, operation,
        informationType: candidate.source.infoTypeRaw, transition: "unavailable", severity: null, source: candidate.source,
        facts: { family: candidate.family, eventId: candidate.eventId }, changedFields: ["unavailable"] }] }],
      diagnostics },
  };
}

// ---- 期限（I-U-T.deadlines） ----

// 到来した分だけを当てる。到来していなければ同じ state 参照を返す。時計の根拠ごとに（P3-EF-AC02）、awaiting は何も当てず、unverified は
// validUntil の来た観測に保留の印を付けるだけ、verified は観測の失効（保留の観測は時計によらず）と retainUntil・intent・失敗の印の回収まで。
function collect(state: TsunamiUnitState, clock: ClockReading, basis: WallBasis): Readonly<{ state: TsunamiUnitState; changes: readonly Change[];
  expired: readonly TsunamiObservationSubject[]; expiredIntents: number }> {
  const now = clock.wallTimeMs, verified = basis === "verified";
  const none = { state, changes: [], expired: [], expiredIntents: 0 };
  if (basis === "awaiting" || deadlineAt(state) > now && !(verified && pendingMin(state.observations) !== Infinity)) return none;
  const changes: Change[] = [];
  const expired: TsunamiObservationSubject[] = [];
  const forecasts = !verified || recallMin(state.forecasts) > now ? state.forecasts : state.forecasts.filter((item) => {
    if (item.retainUntil == null || item.retainUntil > now) return true;
    changes.push([item, null, "expired"]);
    return false;
  });
  const touches = displayMin(state.observations) <= now
    || verified && (recallMin(state.observations) <= now || pendingMin(state.observations) !== Infinity);
  const observations = !touches ? state.observations : state.observations.flatMap((item) => {
    if (item.effective !== "active") {
      if (!verified || item.retainUntil == null || item.retainUntil > now) return [item];
      changes.push([item, null, "expired"]);
      return [];
    }
    if (item.expiryPending !== true && (item.validUntil == null || item.validUntil > now) || !verified && item.expiryPending === true) return [item];
    const after = lapseObservation(item, now, basis);
    if (after.effective === "expired") expired.push(after);
    const kept = after.effective === "active" || after.retainUntil != null && after.retainUntil > now;
    changes.push([item, kept ? after : null, "expired", item.validUntil ?? undefined]);
    return kept ? [after] : [];
  });
  const intents = !verified || intentDeadline(state.intents) > now ? state.intents : state.intents.filter((item) => item.expiresAt > now);
  const expiredIntents = state.intents.length - intents.length;
  // P3-NL-AC02 (6)・P3-EF-AC06 (4): until を過ぎた失敗の印は確かめた時計の期限の入力でだけ外す。
  const failureMarks = !verified || state.failureMarks.every((item) => item.until > now) ? state.failureMarks
    : state.failureMarks.filter((item) => item.until > now);
  if (forecasts === state.forecasts && changes.length === 0 && intents === state.intents && failureMarks === state.failureMarks) return none;
  return { state: { ...state, forecasts, observations: changes.length === 0 ? state.observations : observations, intents, failureMarks,
    persistence: dirty(state.persistence, clock.monotonicMs) }, changes, expired, expiredIntents };
}

function deadlineStep(state: TsunamiUnitState, clock: ClockReading, basis: WallBasis, shutdown: boolean): Result {
  const applied = collect(state, clock, basis);
  const subjects = applied.expired.map((item) => subjectOutcome(item, null, ["effective", "stations", "validUntil"]));
  const diagnostics: DiagnosticDetails[] = applied.expiredIntents === 0 ? [] : [{ level: "INFO", component: "tsunami",
    reason: "notificationExpired", unit: "U-T", count: applied.expiredIntents }];
  return { changes: applied.changes, step: { ...idle(applied.state),
    decisions: applied.expired.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const,
      reason: null, change: "semantic" as const, currentEstablished: null })),
    outcomes: shutdown ? [{ kind: "batchCompleted", reason: "shutdown", subjects }]
      : subjects.length === 0 ? [] : [{ kind: "deadlineApplied", subjects }],
    diagnostics } };
}

// ---- intentUpdate（Q-NOTICE.intentUpdate） ----

// P3-NL-AC02 (3)・AC08 (1): intent の系列の印の証拠を上げる（下げない）。失敗警報は系列の印を持たない。
function changeNotices<V>(state: TsunamiUnitState, values: ReadonlyMap<string, V>, change: (mark: NoticeMark, value: V) => NoticeMark): TsunamiUnitState {
  if (values.size === 0) return state;
  const raise = <T extends Subject>(item: T): T => {
    const value = values.get(item.subject);
    const notice = value === undefined || item.notice == null ? item.notice : change(item.notice, value);
    return notice === item.notice ? item : { ...item, notice };
  };
  // ponytail: 更新 1 回に記録を 1 回なめる（予報 512・観測 1,024、更新は 2 件ほど）。受理 1 回の線形 1 回に収まる。
  const forecasts = state.forecasts.map(raise), observations = state.observations.map(raise);
  return forecasts.every((item, at) => item === state.forecasts[at]) && observations.every((item, at) => item === state.observations[at])
    ? state : { ...state, forecasts, observations };
}

function intentUpdate(state: TsunamiUnitState, input: Extract<TsunamiInput, { kind: "intentUpdate" }>): Result {
  const updates = "id" in input.intentUpdate ? [input.intentUpdate] : input.intentUpdate;
  const originals = new Map(state.intents.map((item) => [item.id, item]));
  const changed = new Map<string, TsunamiIntent>();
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
  // 所有配列は一括で索引化して一度だけ置き換える（P2-A4 の先例）。pending でなくなった intent は外す（P3-NL-AC05 (1)）。
  const adopted = [...changed.values()];
  // 門（ミュート・分野の off・sound off）が止めた物は届いていないので、同じ中身の続報を知らせる（P4-NTS-AC10）。
  const arrived = new Set(updates.flatMap((item) => item.disposition === "delivered" && item.gated !== true && changed.has(item.id) ? [item.id] : []));
  const undelivered = arrived.size === 0 ? undefined : state.undelivered;
  const next = { ...ringUntold(changeNotices(state, raised, raiseEvidence), UNTOLD, adopted), ...undelivered == null ? {} : { undelivered: new Map([...undelivered].map(([subject, ids]) => [subject, ids.filter((id) => !arrived.has(id))])) }, intents: state.intents.flatMap((item) => {
    const updated = changed.get(item.id);
    return updated == null ? [item] : updated.disposition === "pending" ? [updated] : [];
  }), persistence: dirty(state.persistence, input.clock.monotonicMs), unreadableNotices: extendUnreadableNotices(state.unreadableNotices, adopted) };
  return { changes: [], step: { ...idle(next),
    decisions: adopted.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const, reason: null,
      change: "deliveryOnly" as const, currentEstablished: null })),
    intents: adopted.filter((item) => item.disposition === "pending"),
    outcomes: adopted.map((item) => ({ kind: "accepted" as const, change: "deliveryOnly" as const, subjects: [{ subject: item.subject,
      operation: item.operation, informationType: item.source.infoTypeRaw, transition: item.disposition, severity: null,
      source: item.source, facts: { intentId: item.id, channel: item.channel }, changedFields: ["intents"] }] })) } };
}

function restore(state: TsunamiUnitState, persisted: PersistedTsunamiUnit, clock: ClockReading, basis: WallBasis): Result {
  const decoded = tsunamiUnitCodec.decode(persisted);
  if (decoded.kind === "invalid") return { changes: [], step: { ...idle(state), decisions: [{ subject: "", operation: "normal",
    decision: "rejected", reason: "requiredStructureInvalid" }], diagnostics: [{ level: "WARN", component: "tsunami",
    reason: "requiredStructureInvalid", unit: "U-T" }] } };
  // Q-NOTICE.restart: 復元で intent を作らず、pending は元の createdAt/expiresAt のまま戻る。P3-NL-AC08 (1)(4): started のまま残った
  // pending（失敗警報を含む）は通知したか不明として外し、系列の印の証拠を unknown にする。
  const restored = restoreStarted(decoded.state.intents);
  const unknown = new Map(restored.started.map((item) => [item.subject, "unknown" as const]));
  const settled = { ...changeNotices(decoded.state, unknown, raiseEvidence), intents: restored.intents };
  // P4-NMK-AC04 (2)(8): 鳴る前に終わった警報の印を立て、起動の後の最初の保存に入れる。
  // 起動の後に受けた続報の軽い音は、鳴らなかった警報の代わりにならない。作り直す知らせより軽い音の started では、印を外さない。
  const retold = new Map(settled.forecasts.map((item) => [item.subject, LEVELS.indexOf([...item.areas, ...item.unkeyedAreas].map((area) => raiseSound(classOf(area))).reduce(maxLevel, "info"))]));
  const told = restoreUntold(settled, restored.started.filter((item) => LEVELS.findIndex((level) => level === item.payload.level) >= (retold.get(item.subject) ?? 0)), UNTOLD);
  const base = { ...told, persistence: restored.started.length === 0 && told === settled ? state.persistence : dirty(state.persistence, clock.monotonicMs) };
  const applied = collect(base, clock, basis);
  const visibleSubjects = [...applied.state.forecasts, ...applied.state.observations].filter(visible);
  const diagnostics: DiagnosticDetails[] = applied.expiredIntents === 0 ? [] : [{ level: "INFO", component: "tsunami",
    reason: "notificationExpired", unit: "U-T", count: applied.expiredIntents }];
  if (restored.started.length !== 0) diagnostics.push({ level: "INFO", component: "tsunami", reason: "notificationOutcomeUnknown",
    unit: "U-T", count: restored.started.length });
  return { changes: visibleSubjects.map((item): Change => [null, item]), step: { ...idle(applied.state),
    outcomes: [{ kind: "recoveryApplied", scope: ["U-T"], coverage: visibleSubjects.map((item) => item.subject), subjects: [] }],
    diagnostics } };
}

// 受けた報の読めなかった所の WARN を先に置く（P3-EF-AC13 (2)）。
function warned(result: Result, diagnostics: readonly DiagnosticDetails[]): Result {
  return diagnostics.length === 0 ? result : { ...result, step: { ...result.step, diagnostics: [...diagnostics, ...result.step.diagnostics] } };
}
function receive(state: TsunamiUnitState, input: Extract<TsunamiInput, { kind: "receive" }>): Result {
  const parsed = parseTsunami(input.material);
  const noChange = (subject: string, operation: Operation): Result => ({ changes: [], step: { ...idle(state),
    decisions: [{ subject, operation, decision: "unchanged", reason: "noChange" }] } });
  switch (parsed.kind) {
    case "rejected": return { changes: [], step: { ...idle(state), decisions: [{ subject: parsed.subject,
      operation: input.material.operation, decision: "rejected", reason: parsed.reason }], diagnostics: [parsed.diagnostic] } };
    // Q-ENUM の VTSE51.legalMissing: 観測の無い報は state・watermark を変えず、intent・outcome を出さない（診断は読めなかった所だけ）。
    case "noObservation": return warned(noChange(parsed.subject, parsed.operation), parsed.diagnostics);
    case "accepted": {
      const { candidate } = parsed;
      // P3-REC-AC12（C16 発注 3）: origin=recovery は候補の作成のときだけ owner から届く。VTSE41 は意味を当て（intent は作らない）、
      // 観測（VTSE51・VTSE52）は取り直さない（P3-C5-N2 の range）。
      if (candidate.source.origin === "recovery" && candidate.kind !== "forecast") return noChange(candidate.subject, candidate.operation);
      const basis = input.basis ?? "verified";
      return warned(candidate.kind === "forecast" ? receiveForecast(state, candidate, input.clock, basis)
        : receiveObservation(state, candidate, input.clock, basis), parsed.diagnostics);
    }
    default: { const missing: never = parsed; throw new Error(`tsunami parse result ${String(missing)} is not handled`); }
  }
}

function reduceCore(state: TsunamiUnitState, input: TsunamiInput): Result {
  switch (input.kind) {
    case "unreadable": return unreadableNotice(state, input); case "restore": return restore(state, input.persisted, input.clock, input.basis ?? "verified");
    case "intentUpdate": return intentUpdate(state, input);
    case "deadline": return deadlineStep(state, input.clock, input.basis ?? "verified", false);
    case "shutdown": return deadlineStep(state, input.clock, input.basis ?? "verified", true);
    case "receive": return receive(state, input);
    default: { const missing: never = input; throw new Error(`tsunami input ${String(missing)} is not handled`); }
  }
}

function reduceTsunamiUnit(state: TsunamiUnitState, input: TsunamiInput): TsunamiUnitStep {
  const { step, changes, uncovered } = reduceCore(state, input);
  // 同じ subject の変化は最初の before と最後の after にまとめ、view に出る側（active）だけを表示の変化にする。
  const merged = new Map<string, { before: Subject | null; after: Subject | null; cause?: readonly [DisplayRemoval | undefined, number | undefined] }>();
  for (const [before, after, removal, dueWallMs] of changes) {
    const key = (after ?? before)!.subject;
    const found = merged.get(key); // P4-RL-AC01 (3): 理由は表示から外した変化のもの（見えるようになれば外す）。同じ reduce の回収が記録を消したときは expired（P4-RL-D-LATE=B）
    merged.set(key, { before: found == null ? before : found.before, after, cause: visible(after) ? undefined : visible(before) ? [removal, dueWallMs] : after == null && removal === "expired" ? [removal, found?.cause == null ? dueWallMs : found.cause[1]] : found?.cause });
  }
  const displayChanges: TsunamiUnitStep["displayChanges"][number][] = [];
  for (const [subject, { before, after, cause }] of merged) {
    const shownBefore = visible(before) ? before : null, shownAfter = visible(after) ? after : null;
    if (shownBefore === shownAfter) continue;
    displayChanges.push({ unit: "U-T", operation: (after ?? before)!.operation, subject,
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: cause?.[0] ?? "unknown", ...cause?.[1] == null ? {} : { dueWallMs: cause[1] } } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02: 理由は消える所が付けた語（表 §1.2）
  }
  if (displayChanges.length !== 0 && !Number.isSafeInteger(state.contentRevision + 1)) throw new RangeError("U-T content revision exhausted");
  // I-U-T.confirmationScope: scope は常態を確立した（active になった）VTSE41 の採用からだけ出す。観測は対象外（P3-C5-N2）。
  const confirmationEvidence: TsunamiUnitStep["confirmationEvidence"] = input.kind !== "receive" ? []
    : [...step.decisions.flatMap((item) => {
      const current = item.decision === "changed" && item.currentEstablished?.family === "VTSE41"
        ? step.state.forecasts.find((value) => value.subject === item.subject) : undefined;
      return current?.effective === "active" ? [{ source: "acceptedReport" as const, scopes: [{ unit: "U-T" as const,
        operation: item.operation, kind: "event" as const, eventId: current.eventId }] }] : [];
    }), ...uncovered === true ? [{ source: "capacityExceeded" as const,
      scopes: [{ unit: "U-T" as const, operation: input.material.operation, kind: "unit" as const }] }] : []];
  return { ...step, state: closedStep(state.observations, step.state.observations, merged.values()) || displayChanges.length !== 0 ? { ...step.state, contentRevision: state.contentRevision + 1 } : step.state, // P4-DW-AC07 (1): 閉じた印の集合が変わった step（期限待ち→expired・記録の削除）も内容版を上げる。集合はこの step で変わった記録から足し引きする（AC05 (6)）
    displayChanges, confirmationEvidence };
}

function toTsunamiView(state: TsunamiUnitState): TsunamiUnitView {
  const forecasts = state.forecasts.filter(visible), observations = state.observations.filter(visible);
  const active: Subject[] = [...forecasts, ...observations];
  return { unit: "U-T", semanticRevision: active.map((item) => `${item.subject}:${item.source.reportDateTimeRaw}:${item.source.serialRaw}:`
    + `${item.source.infoTypeRaw}`).sort().join("|"), contentRevision: String(state.contentRevision),
  subjects: active.map((item) => subjectOutcome(item)), forecasts: forecasts.map((item) => shown(item)),
  observations: observations.map((item) => shown(item)), closedObservations: closedView(state.observations) }; // P4-DW-AC07 (1): 閉じた印は運用区分ごとに新しい 4 件と件数
}

// ---- 取り直しの採用の step（P3-RECOVERY-001 発注 3、P3-REC-AC06 (a)・AC10） ----

// H27 の音の段（P3-REC-D-RAISE-SOUND=A）: 大津波警報への引上げは critical、津波警報は warning、ほかの引上げは info。
const raiseSound = (to: TsunamiAreaClass): Exclude<Level, "cancel"> => to === "majorWarning" ? "critical" : to === "warning" ? "warning" : "info";

// prior より上がった区域と、その音の段。無ければ null。番号の無い区域は前と比べられないので、比べる相手の無い未通知の時だけ渡す。
type Risen = Readonly<{ level: Exclude<Level, "cancel">; areas: readonly NoticeArea[] }>;
function risen(areas: readonly NoticeArea[], prior: TsunamiForecastSubject | undefined): Risen | null {
  const from = new Map((prior == null || prior.effective === "cancelled" ? [] : prior.areas).map((area) => [area.code, area.areaClass]));
  const up = areas.filter((area) => {
    const transition = transitionOf("code" in area ? from.get(area.code) ?? "none" : "none", classOf(area), prior?.effective === "active");
    return transition === "issued" || transition === "expanded" || transition === "upgraded";
  });
  return up.length === 0 ? null : { level: up.map((area) => raiseSound(classOf(area))).reduce(maxLevel), areas: up };
}

/**
 * 候補の部分集合の検査の後に、採用の step で作る intent（P3-REC-AC06 (a)）。比べる予報は live（採用の直前、P3-H27-LIVE-UNITS-001）で、live に subject の記録が無いときだけ open（取り直しを始めた時の state、P3-H27L-D-EVICT=A）、
 * candidate は採用する state。(1) H27: いまも有効な引上げ（live の規則で段が上がる区域）を unit で 1 件（段の最も高い subject）、ID と重ねない照合は
 * K8 の印。(2) 取り直しで拾った読めない報のカードがあれば info を 1 件（P3-UM-AC12 の (3)(7)(10)）。(3) 採用の直前の live で保存待ちだった pending を候補の作成が引き下げで外したら、今の段の音を 1 件（loweredNotice、Q-REC-PRECHECK-6 の N4）。(4) 新しく取消になった予報ごとに取消を 1 組（P4-NMK-AC01）。
 * 未通知の予報（P4-NMK-AC04 (3)〜(6)）は、比べる相手を無しとして区域の全部を数え、(1) の照合にかけずに、(1) と別に 1 件選ぶ。(1) と同じ予報なら、区域の全部を書く 1 件だけにする。
 * 無ければ candidate をそのまま返す。
 */
function recoveryNotices(open: TsunamiUnitState, candidate: TsunamiUnitState, recoveryId: string,
  unreadable: Readonly<{ operation: Operation | null; receivedAt: number; inputId: string; headType: string }> | null, clock: ClockReading, live: TsunamiUnitState): TsunamiUnitState {
  const now = clock.wallTimeMs;
  const before = new Map([...open.forecasts, ...live.forecasts].map((item) => [item.subject, item]));
  const found = candidate.forecasts.flatMap((record) => {
    if (record.effective !== "active") return [];
    const up = risen(record.areas, before.get(record.subject)), all = record.notice?.untold === true ? risen([...record.areas, ...record.unkeyedAreas], undefined) : null;
    // 通知済みの版（K8 の印）は選ぶ前に除く（除かないと、通知済みの系列が別の系列の未通知の引上げを消す）。
    const news = up == null || noticed(record.notice, versionDigest(record.source), noticeKind("updated")) ? null : up;
    return [{ record, operation: record.operation, news, all, raised: news == null ? null : LEVELS.indexOf(news.level), lost: all == null ? null : LEVELS.indexOf(all.level) }];
  });
  const { raised, lost } = chosen(found), unread: TsunamiIntent[] = [];
  const lowered = loweredNotice(live, candidate, (subject) => subject !== raised?.record.subject, now);
  const urgent = raised?.news?.level === "warning" || raised?.news?.level === "critical";
  // drop を持つ形は未通知の知らせ。選んだ未通知を知らせた時は、選ばれなかった予報の未通知も外す（P4-NMK-AC04 (4)）。
  type Form = Readonly<{ intents: readonly TsunamiIntent[]; drop?: (series: string) => boolean }>;
  const form = (record: TsunamiForecastSubject, told: Risen | null, untold: boolean, floor = untold): Form[] => {
    if (told == null) return [];
    // floor: 引下げが元の待ちを外した未通知の予報は、今の段の音に選ばれなくても（上がった区域もある・別の予報が選ばれた）、その音より軽くしない（P4-NMK-AC04 (3)）。
    const level = floor && loweredNotice(live, candidate, (subject) => subject === record.subject, now) != null ? maxLevel(told.level, "normal") : told.level, at = jstClock(record.source.reportDateTimeRaw);
    const payload = payloadOf(record.operation, level, `${forecastTitle(record, true)}（${at} 発表）`,
      // P4-NTX-AC02 (8): 取り直しは電文が書く前の区分を持たないので、上がった区域を区分ごとに分けるだけで「新たに」と書かない。
      classGroups(told.areas).map(([label, areas]) => `${label} ${areaNames(areas)}`).join(" / "), false);
    const made = intentsFor(record.source, "updated", { ...payload, reportDateTime: record.source.reportDateTimeRaw, recovered: true }, now,
      { mark: untold ? undefined : record.notice, version: versionDigest(record.source) }, urgent && record === raised?.record); // 割り込むのは、上がった区域を含む組だけ（P4-NMK-AC04 (3)）
    return [untold ? { intents: renewed(made, candidate.intents, recoveryId, now), drop: (series) => record === lost?.record || series === record.subject } : { intents: made }];
  };
  if (unreadable != null) {
    const operation = unreadable.operation ?? "normal", subject = `${operation}/unreadable`;
    // source は読めない報の入力を指すだけ（版の比べに使わない）。codec の ReportRef の検査に合わせ、時刻は受信時刻、InfoType は発表にする。
    const received = new Date(unreadable.receivedAt).toISOString();
    const source: ReportRef = { inputId: unreadable.inputId, origin: "recovery", operation, family: unreadable.headType, subject,
      reportDateTimeRaw: received, controlDateTimeRaw: "", serialRaw: "", infoTypeRaw: "発表" };
    const payload = payloadOf(operation, "info", "津波の情報（処理できなかった情報）を受信", `受信 ${jstClock(received)}。内容を処理できませんでした`, false);
    for (const channel of operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const)
      unread.push({ id: `U-T:${subject}:recovery:${recoveryId}:${channel}`, unit: "U-T", subject, operation, source, transition: "activated", channel,
        payload, createdAt: now, expiresAt: now + TTL[channel], nextAttemptAt: now, attempts: 0, configRevision: SCHEMA, disposition: "pending",
        ...freshState("U-T", operation) });
  }
  // P4-NMK-AC01: 新しく取消になった予報の知らせ。
  const cancels = recoveredCancels(live.forecasts, candidate.forecasts).map(({ record, source, title, body }) => intentsFor(source, "cancelled",
    payloadOf(record.operation, "cancel", title, body, false), now, { mark: record.notice, version: versionDigest(source) }));
  let adopted = candidate, made: readonly TsunamiIntent[] = []; // P4-TSR-AC03 (5)・AC06 (13): 候補はもう決まっていて断れないので、通知の側を上限に合わせる。live の受信と違い、世代の残りも admit の上限に渡す（渡さないと、世代だけが詰まった時に軽い待ちが退かず、大津波警報が鳴らない）。
  // own を渡すのは未通知の予報の知らせ: 待っている知らせを 1 件も外さず、空きに入る時だけ足す（P4-NMK-AC04 (3)）。替えるのは、この採用で先に足した同じ予報の知らせ（own）だけ。
  const add = ({ intents, drop }: Form, batch: readonly TsunamiIntent[], own: readonly TsunamiIntent[] | null): boolean => {
    if (batch.length === 0) return false;
    // P4-NMK-AC04 (4)(5): 引上げの音（訓練・試験はデスクトップ通知）が入る組だけ、知らせたとして未通知を外した大きさで見る。入らなければ残り、次の採用で作る。
    const from = drop != null && batch[batch.length - 1] === intents[intents.length - 1] ? dropUntold(adopted, UNTOLD, drop) : adopted;
    const forecasts = from.forecasts.map((value) => value.subject !== batch[0].subject ? value // P3-NL-AC02 (3): 版と種類を系列の印に足す（読めない報は系列の印を持たない）
      : { ...value, notice: markNotice(value.notice, versionDigest(value.source), noticeKind(batch[0].transition)) });
    const room = GENERATION_LIMIT - generationBytes(forecasts, from.observations, [], from) + 2; // 2: admit は配列の括弧も数える
    if (own == null) {
      const notices = admit(from.intents, batch, null, true, null, room);
      if (notices.admitted.length !== batch.length) return false;
      adopted = { ...from, forecasts, intents: notices.intents };
    } else {
      const joined = [...from.intents.filter((item) => !own.includes(item) || batch.every((other) => other.channel !== item.channel)), ...batch];
      if (joined.length > PENDING_ITEMS || listBytes(joined) + reserve(joined) > Math.min(PENDING_BYTES, room)) return false;
      adopted = { ...from, forecasts, intents: joined };
    }
    return true;
  };
  // forms は同じ予報の知らせの形で、前の物から試す。通知と音の組がどの形でも入らない時だけ、音、通知の順に 1 件ずつ足す。
  // 未通知の予報で、この採用の先の組が両方入っているなら、組で替えられる時だけ替える（片方だけ替えない）。
  const put = (untold: boolean, ...forms: readonly Form[]): void => {
    const subject = forms[0]?.intents[0]?.subject, prior = made.filter((item) => item.subject === subject), own = untold ? prior : null;
    const whole = forms.find((item) => add(item, item.intents, own));
    if (whole == null && prior.length !== 0 && prior.every((item) => adopted.intents.includes(item))) return;
    const one = whole ?? forms.find((item) => add(item, item.intents.slice(-1), own)) ?? forms[0];
    if (whole == null && one != null) add(one, one.intents.slice(0, 1), own);
    made = [...made.filter((item) => item.subject !== subject), ...one?.intents ?? []];
  };
  // 上がった物（上がった区域だけ）・読めない報・今の段を先に全部足す（P4-NMK-AC04 (5)）。大きくなる形（未通知の予報の区域の全部、重くした段）は、その後で、先に足した物が残る時だけ替える。
  if (raised != null) put(false, ...form(raised.record, raised.news, false));
  put(false, { intents: unread });
  put(false, { intents: lowered?.intents ?? [] });
  if (raised?.all != null) put(true, ...form(raised.record, raised.all, true), ...form(raised.record, raised.news, false, true));
  if (lost != null && lost !== raised) put(true, ...form(lost.record, lost.all, true));
  if (lost != null && lost !== raised && lowered?.subject === lost.record) // 今の段の音がこの予報の物だった時は、まとまらなくても、ほかの下がった予報を知らせる
    put(false, { intents: loweredNotice(live, candidate, (subject) => subject !== raised?.record.subject && subject !== lost.record.subject, now)?.intents ?? [] });
  for (const intents of cancels) put(false, { intents });
  return { ...adopted, ...awaiting(adopted.undelivered, adopted.forecasts, made.filter((item) => !unread.includes(item))) };
}
// P4-NTS-AC10: 作った知らせの系列は、全部が届くまで「届いていない」。待ちに入らなかった物も、取り直しの候補で作らなかった物も、届かないので残る。無くなった予報の系列は外す
// （予報を 1 回なめる。知らせを作った受信だけで、記録の置き換えと同じ線形 1 回に収まる）。
function awaiting(undelivered: TsunamiUnitState["undelivered"], forecasts: readonly TsunamiForecastSubject[], made: readonly TsunamiIntent[]): Pick<TsunamiUnitState, "undelivered"> {
  if (made.length === 0) return {};
  const live = new Set(forecasts.map((item) => item.subject)), own = new Set(made.map((item) => item.subject));
  return { undelivered: new Map([...[...undelivered ?? []].filter(([subject]) => live.has(subject) && !own.has(subject)), ...[...own].map((subject) => [subject, made.filter((item) => item.subject === subject).map((item) => item.id)] as const)]) };
}
// 未通知の対象は予報（VTSE41）だけ。観測は対象の外（P4-NMK-AC07 (9)）。
const UNTOLD: UntoldUnit<TsunamiUnitState, TsunamiIntent> = { series: (intent) => intent.subject, marks: (state) => state.forecasts.map((item) => [item.subject, item.notice]), change: changeNotices,
  active: (state) => new Set(state.forecasts.filter(visible).map((item) => item.subject)),
  fits: (state) => generationBytes(state.forecasts, state.observations, state.intents, state) <= GENERATION_LIMIT };

// ---- codec（I-U-T.persisted・I-U-T.decode、唯一の TsunamiUnitCodec） ----

type Fields = Readonly<Record<string, unknown>>;
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const finiteOrNull = (value: unknown): value is number | null => value === null || finite(value);
function reportRef(value: unknown): ReportRef | null {
  const ref = readReportRef(value);
  return ref == null || !Number.isFinite(Date.parse(ref.reportDateTimeRaw)) || !INFO_RANK.has(ref.infoTypeRaw.trim()) ? null : ref;
}
function materialValue(value: unknown): MaterialValue | null {
  const row = record(value);
  if (row == null) return null;
  if (row.kind === "missing") return { kind: "missing" };
  if ((row.kind === "empty" || row.kind === "unknown") && text(row.raw)) return { kind: row.kind, raw: row.raw };
  if (row.kind === "text" && text(row.raw) && text(row.value)) return { kind: "text", value: row.value, raw: row.raw };
  if (row.kind === "number" && text(row.raw) && finite(row.value)) return { kind: "number", value: row.value, raw: row.raw };
  if (row.kind === "range" && text(row.raw) && finite(row.value) && (row.bound === "lower" || row.bound === "upper"))
    return { kind: "range", bound: row.bound, value: row.value, raw: row.raw };
  return null;
}
function heightOf(value: unknown): TsunamiHeight | null | "invalid" {
  if (value === null) return null;
  const row = record(value);
  const material = materialValue(row?.value);
  if (row == null || material == null || !textOrNull(row.condition) || !textOrNull(row.description)) return "invalid";
  return { value: material, condition: row.condition, description: row.description };
}
// station・推定の高さは parser が作る種類（数値・NaN・範囲表記、Q-ENUM.invalid）だけ。
function measured(height: TsunamiHeight | null): boolean {
  return height == null || height.value.kind === "number" || height.value.kind === "unknown" || height.value.kind === "range";
}
function forecastArea(value: unknown): TsunamiForecastArea | null {
  const row = record(value), first = record(row?.firstHeight);
  const maxHeight = heightOf(row?.maxHeight);
  if (row == null || first == null || maxHeight === "invalid" || !text(row.code) || !/^\d{3}$/.test(row.code) || !text(row.name)
    || !text(row.kindCode) || !text(row.kindName) || !textOrNull(first.arrivalTimeRaw) || !textOrNull(first.condition)
    || row.areaClass !== (KIND_CLASS.get(row.kindCode) ?? "unknown")) return null;
  return { code: row.code, name: row.name, areaClass: KIND_CLASS.get(row.kindCode) ?? "unknown", kindCode: row.kindCode,
    kindName: row.kindName, firstHeight: { arrivalTimeRaw: first.arrivalTimeRaw, condition: first.condition }, maxHeight };
}
function unkeyedArea(value: unknown): TsunamiUnkeyedArea | null {
  const row = record(value);
  return row != null && text(row.name) && text(row.kindCode) && text(row.kindName)
    ? { name: row.name, kindCode: row.kindCode, kindName: row.kindName } : null;
}
function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}
// 印（P3-CC-AC05）: 鍵があれば reason と拒否した報の ReportRef を確かめる。所属の確認は呼ぶ側。
function unavailableOf(value: unknown): SubjectUnavailable | null {
  const row = record(value), source = reportRef(row?.source);
  return row?.reason === "capacityExceeded" && source != null ? { reason: "capacityExceeded", source } : null;
}
// P3-VM-AC04: 未確認の印。鍵があれば共有の読み戻しを通し、系列と同じ subject・operation の報であること（取消の後の時刻の無い報の印も残る）。
function unconfirmedOf(row: Fields, subject: string, operation: Operation): ReportRef | null | "invalid" {
  if (!("unconfirmed" in row)) return null;
  const mark = reportRef(row.unconfirmed);
  return mark == null || mark.subject !== subject || mark.operation !== operation ? "invalid" : mark;
}
// P3-UM-AC01 (2)（TsunamiUnreadableSite）・(6): 印は事実を持つ記録だけが持つ（欄が無ければ {}、形の外は null）。
const UNREADABLE_SITES: ReadonlySet<string> = new Set(["serial", "forecastHeight", "station", "estimation", "areaName", "kindCode"] satisfies readonly TsunamiUnreadableSite[]);
function unreadableOf(row: Fields, allowed: boolean): Readonly<{ unreadable?: UnreadableMark }> | null {
  if (!("unreadable" in row)) return {};
  const mark = allowed ? readUnreadableMark(row.unreadable, UNREADABLE_SITES) : null;
  return mark == null ? null : { unreadable: mark };
}
function informedArrival(value: unknown): TsunamiInformedArrival | null {
  const row = record(value), first = record(row?.firstHeight);
  if (row == null || !text(row.code) || !/^\d{3}$/.test(row.code) || !finite(row.controlDateTimeMs) || new Date(row.controlDateTimeMs).getTime() !== row.controlDateTimeMs) return null; // Date の値だけ（P4-TSW-RES-03 の 17 桁の前提）
  if (row.firstHeight === null) return { code: row.code, controlDateTimeMs: row.controlDateTimeMs, firstHeight: null };
  return first == null || !textOrNull(first.arrivalTimeRaw) || !textOrNull(first.condition) ? null
    : { code: row.code, controlDateTimeMs: row.controlDateTimeMs, firstHeight: { arrivalTimeRaw: first.arrivalTimeRaw, condition: first.condition } };
}
function forecastSubject(value: unknown): TsunamiForecastSubject | null {
  const row = record(value);
  const operation = operationOf(row?.operation), source = reportRef(row?.source);
  const areas = list(row?.areas, forecastArea), unkeyedAreas = list(row?.unkeyedAreas, unkeyedArea);
  if (row == null || operation == null || source == null || areas == null || unkeyedAreas == null || !text(row.eventId)
    || !/^\d{14}$/.test(row.eventId) || row.subject !== `${operation}/VTSE41/${row.eventId}` || source.subject !== row.subject
    || source.operation !== operation || source.family !== "VTSE41" || !finiteOrNull(row.retainUntil)
    || !unique(areas.map((area) => area.code))) return null;
  const active = [...areas, ...unkeyedAreas].some((area) => AREA_RANK[classOf(area)] >= 2);
  const effective = row.effective === "active" || row.effective === "released" || row.effective === "cancelled" ? row.effective : null;
  if (effective == null || (effective === "cancelled" ? areas.length !== 0 || unkeyedAreas.length !== 0 : active !== (effective === "active"))
    || (effective === "active") !== (row.retainUntil === null)) return null;
  // 印は active の記録だけが持ち、source は同じ subject の VTSE41（版の比較に使う欄は reportRef が確かめる）。
  const mark = "unavailable" in row ? unavailableOf(row.unavailable) : null;
  if ("unavailable" in row && (mark == null || effective !== "active" || mark.source.subject !== row.subject
    || mark.source.operation !== operation || mark.source.family !== "VTSE41")) return null;
  const unconfirmed = unconfirmedOf(row, row.subject, operation);
  const notice = "notice" in row ? readNoticeMark(row.notice, "untold") : undefined;
  const unreadable = unreadableOf(row, effective !== "cancelled"), comment = row.warningComment;
  // P4-TSW-AC04 (8): VTSE51 から受けた到達の字は有効な記録だけが持つ。欄の無い前の保存はそのまま読む。
  const arrivals = "arrivals" in row ? list(row.arrivals, informedArrival) : undefined;
  if (arrivals === null || arrivals != null && (effective !== "active" || !unique(arrivals.map((item) => item.code)))) return null;
  if (unconfirmed === "invalid" || notice === null || unreadable == null || comment !== undefined && (typeof comment !== "string" || comment === "" || comment.length > 4096 || effective !== "active")) return null;
  return { subject: row.subject, eventId: row.eventId, operation, source, effective, areas, unkeyedAreas, retainUntil: row.retainUntil,
    ...mark == null ? {} : { unavailable: mark }, ...unconfirmed == null ? {} : { unconfirmed }, ...notice == null ? {} : { notice }, ...unreadable, ...comment === undefined ? {} : { warningComment: comment }, ...arrivals == null ? {} : { arrivals } };
}
function station(value: unknown): TsunamiStation | null {
  const row = record(value), first = record(row?.firstHeight), max = record(row?.maxHeight);
  const maxHeight = heightOf(max?.height);
  if (row == null || first == null || max == null || maxHeight === "invalid" || !measured(maxHeight)
    || !text(row.code) || row.code === ""
    || !text(row.name) || !textOrNull(row.areaCode) || !textOrNull(row.areaName) || !textOrNull(row.sensor)
    || !textOrNull(first.arrivalTimeRaw) || !textOrNull(first.initial) || !textOrNull(first.condition)
    || !textOrNull(max.dateTimeRaw) || !textOrNull(max.condition)) return null;
  return { code: row.code, name: row.name, areaCode: row.areaCode, areaName: row.areaName, sensor: row.sensor,
    firstHeight: { arrivalTimeRaw: first.arrivalTimeRaw, initial: first.initial, condition: first.condition },
    maxHeight: { dateTimeRaw: max.dateTimeRaw, condition: max.condition, height: maxHeight } };
}
function estimation(value: unknown): TsunamiEstimation | null {
  const row = record(value), first = record(row?.firstHeight), max = record(row?.maxHeight);
  const height = heightOf(max?.height);
  if (row == null || first == null || max == null || height === "invalid" || !measured(height) || !text(row.areaCode) || row.areaCode === ""
    || !text(row.areaName) || !textOrNull(first.arrivalTimeRaw) || !textOrNull(first.condition) || !textOrNull(max.condition)) return null;
  return { areaCode: row.areaCode, areaName: row.areaName, firstHeight: { arrivalTimeRaw: first.arrivalTimeRaw, condition: first.condition },
    maxHeight: { condition: max.condition, height } };
}
function observationSubject(value: unknown): TsunamiObservationSubject | null {
  const row = record(value);
  const operation = operationOf(row?.operation), source = reportRef(row?.source);
  const family = row?.family === "VTSE51" || row?.family === "VTSE52" ? row.family : null;
  const stations = list(row?.stations, station), estimations = list(row?.estimations, estimation);
  const effective = row?.effective === "active" || row?.effective === "cancelled" || row?.effective === "forecastEnded"
    || row?.effective === "expired" ? row.effective : null;
  // 観測は容量の印を持たない（P3-CC-AC03(1)）。
  if (row == null || "unavailable" in row || operation == null || source == null || family == null || stations == null || estimations == null
    || effective == null || !text(row.eventId) || !/^\d{14}$/.test(row.eventId)
    // reducer は serialRaw を数として比べる（Q-ENUM.priorityRule の Serial: 正整数）。
    // 読めなかった Serial は空で保存する（P3-EF-AC13 (5)、Q-EF-PRECHECK-2 (a)）。
    || source.serialRaw !== "" && (!/^[1-9]\d*$/.test(source.serialRaw.trim()) || !Number.isSafeInteger(Number(source.serialRaw)))
    || row.subject !== `${operation}/tsunamiObservation:${family}/${row.eventId}` || source.subject !== row.subject
    || source.operation !== operation || source.family !== family || !finiteOrNull(row.validUntil) || !finiteOrNull(row.retainUntil)
    || !unique(stations.map((item) => item.code)) || !unique(estimations.map((item) => item.areaCode))
    || family === "VTSE51" && estimations.length !== 0
    || (effective === "cancelled" || effective === "expired") && (stations.length !== 0 || estimations.length !== 0)
    || (effective === "active") !== (row.retainUntil === null) || effective === "active" && row.validUntil === null
    // 保留の印は active の観測にだけ置ける（P3-EF-AC06 (1)）。
    || "expiryPending" in row && (row.expiryPending !== true || effective !== "active")) return null;
  const unconfirmed = unconfirmedOf(row, row.subject, operation);
  const saved = "notice" in row ? readNoticeMark(row.notice, "fragments") : undefined;
  const unreadable = unreadableOf(row, effective === "active" || effective === "forecastEnded");
  if (unconfirmed === "invalid" || saved === null || unreadable == null) return null;
  // P4-NMK-AC06 (2): 前の版の保存の観測点の版と、印の部分の鍵は読み捨てる。比べる用の時刻は、報の時刻より新しければ引き継ぐ（無いと、間の時刻の古い報を採って観測点が消える）。
  const notice = saved == null ? undefined : { version: saved.version, kinds: saved.kinds, evidence: saved.evidence };
  const compared = { ...source, controlDateTimeRaw: text(row.controlDateTimeRaw) ? controlDateTimeOf(row.controlDateTimeRaw) : "" };
  return { subject: row.subject, eventId: row.eventId, operation, family, source: compareVersion(source, compared) === "newer" ? compared : source, effective, stations,
    estimations, validUntil: row.validUntil, retainUntil: row.retainUntil, ...unconfirmed == null ? {} : { unconfirmed },
    ...notice == null ? {} : { notice }, ...row.expiryPending === true ? { expiryPending: true } : {}, ...unreadable };
}
const SUBJECT_FORM = /^(normal|training|test)\/(?:VTSE41|tsunamiObservation:VTSE5[12])\/\d{14}$/;
// D-FAILNOTICE=A の失敗警報の固定の subject。source は拒否した報なので subject と一致しない（P3-CC-AC05）。
const FAIL_FORM = /^(normal|training|test)\/capacityRejected$/;
// P3-UM-AC12 (10): 取り直しで拾った読めない報の固定の subject（source は読めない報の入力で、subject は同じ形）。
const UNREADABLE_FORM = /^(normal|training|test)\/unreadable$/;
const LEVEL_SET: readonly Level[] = ["info", "normal", "warning", "critical", "cancel"];
function intent(value: unknown): TsunamiIntent | null {
  const row = record(value), payload = record(row?.payload);
  const operation = operationOf(row?.operation), source = reportRef(row?.source);
  const level = LEVEL_SET.find((item) => item === payload?.level);
  const channel = row?.channel === "desktop" || row?.channel === "sound" ? row.channel : null;
  const transition = (["activated", "updated", "cancelled", "released", "expired"] as const).find((item) => item === row?.transition);
  const fields = row == null || operation == null ? null : readIntentState(row, "U-T", operation, level);
  // P3-REC-AC12: 発表時刻と「取り直しで拾った」印は両方あるか両方無いか（項目ごとに確かめる）。
  const recovered = payload == null ? null : payload.recovered === undefined && payload.reportDateTime === undefined ? "none" as const
    : payload.recovered === true && text(payload.reportDateTime) ? { reportDateTime: payload.reportDateTime } : null;
  if (row == null || payload == null || operation == null || source == null || level == null || channel == null || transition == null
    || fields == null || recovered == null || !text(row.id) || row.unit !== "U-T" || !text(row.subject)
    || (FAIL_FORM.exec(row.subject) ?? UNREADABLE_FORM.exec(row.subject) ?? SUBJECT_FORM.exec(row.subject))?.[1] !== operation
    || (FAIL_FORM.test(row.subject) ? SUBJECT_FORM.exec(source.subject)?.[1] !== operation : source.subject !== row.subject)
    || source.operation !== operation
    || payload.domain !== "tsunami" || !text(payload.title) || payload.title === ""
    || !text(payload.body) || payload.body === "" || !finite(row.createdAt) || !finite(row.expiresAt) || !finite(row.nextAttemptAt)
    || !Number.isSafeInteger(row.attempts) || !text(row.configRevision) || row.expiresAt < row.createdAt) return null;
  const attempts = Number(row.attempts);
  if (attempts < 0) return null;
  return { id: row.id, unit: "U-T", subject: row.subject, operation, source, transition, channel,
    payload: recovered === "none" ? { domain: "tsunami", level, title: payload.title, body: payload.body }
      : { domain: "tsunami", level, title: payload.title, body: payload.body, reportDateTime: recovered.reportDateTime, recovered: true },
    createdAt: row.createdAt, expiresAt: row.expiresAt,
    nextAttemptAt: row.nextAttemptAt, attempts, configRevision: row.configRevision, disposition: "pending", ...fields };
}

function persisted(value: unknown): PersistedTsunamiUnit | null {
  const row = record(value);
  if (row == null || row.schemaVersion !== SCHEMA) return null;
  const forecasts = list(row.forecasts, forecastSubject), observations = list(row.observations, observationSubject);
  const intents = list(row.intents, intent), failureMarks = readFailureMarks(row.failureMarks), unreadableNotices = readUnreadableNotices(row.unreadableNotices);
  if (forecasts == null || observations == null || intents == null || failureMarks == null || unreadableNotices == null || forecasts.length > FORECAST_LIMIT
    || !unique([...forecasts, ...observations].map((item) => item.subject)) || !unique(intents.map((item) => item.id))) return null;
  for (const family of FAMILIES) {
    const own = observations.filter((item) => item.family === family);
    if (own.length > OBSERVATION_LIMIT || own.reduce((sum, item) => sum + item.stations.length, 0) > STATION_LIMIT) return null;
  }
  // P3-UM-AC16 (3)(c)（AC03 (1) の数え方）。
  if (intents.length > PENDING_ITEMS || listBytes(intents) + reserve(intents) > PENDING_BYTES
    || (["normal", "training", "test"] as const).some((operation) => arrivalsTotal(forecasts, operation) > ARRIVALS_LIMIT)
    || generationBytes(forecasts, observations, intents, { failureMarks, unreadableNotices }) > GENERATION_LIMIT || rawTotal(forecasts, observations) > RAW_BUDGET) return null;
  return { schemaVersion: SCHEMA, forecasts, observations, intents, failureMarks, unreadableNotices };
}

const cleanPersistence: PersistenceStatus = { kind: "saved", currentGeneration: 0, savedGeneration: 0,
  savedCapturedAt: null, savedAckAt: null, dirtySince: null };
const tsunamiUnitCodec: TsunamiUnitCodec = {
  schemaVersion: SCHEMA, maxEnvelopeBytes: GENERATION_LIMIT + 3 * ARRIVALS_LIMIT, // P4-TSW-RES-03: 3 つの運用区分の到達の字の分は、保存を書く所の最後の守りにだけ足す。 P3-VM-AC05・AC06（修正波 3）: 保存 1 世代の上限。旧い版の一覧は持たない（P3-MIG-AC01・AC02: 前の版の保存は名前を変えて残る、P4-CHECKPOINT-UNREADABLE-001）
  // state は reducer が上限の内側で作るので、encode は保存 field だけを並べる（contentRevision・persistence は保存しない）。
  encode: (state) => ({ schemaVersion: SCHEMA, forecasts: state.forecasts, observations: state.observations, intents: state.intents,
    failureMarks: state.failureMarks, unreadableNotices: state.unreadableNotices }),
  decode(payload) {
    const value = persisted(payload);
    return value == null ? { kind: "invalid", reason: `invalid ${SCHEMA} payload` }
      : { kind: "restored", state: { ...value, contentRevision: 0, persistence: cleanPersistence } };
  },
};

// P3-UM-AC12（P3-UM-D-CARD-SOUND=A）: 読めない津波の報の通知。VTSE41 は warning で津波緊急の群（読めない区分は unknown と同じ）、観測は info。
// training・test は desktop だけ。operation の印の窓（intent の expiresAt の最大）の内で段が上がらなければ鳴らさない。印は保存の世代に入るので、
// 器に収まらなければ鳴らさない（無いと器の際で capture が落ちる）。取り直しの音は recoveryNotices で、ここは通らない（AC12 (10)）。
function unreadableNotice(state: TsunamiUnitState, input: Extract<TsunamiInput, { kind: "unreadable" }>): Result {
  const operation = input.operation ?? "normal", forecast = input.headType === "VTSE41", level = forecast ? "warning" as const : "info" as const;
  const now = input.clock.wallTimeMs;
  if (!unreadableNoticeDue(state.unreadableNotices, operation, level, now)) return { changes: [], step: idle(state) };
  const source = unreadableSource(input, operation);
  const payload = payloadOf(operation, level, "津波の情報（処理できなかった情報）を受信", unreadableBody(input.receivedAt), false);
  const fresh = (operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const).map((channel): TsunamiIntent => ({
    id: `U-T:${source.subject}:${input.inputId}:${channel}`, unit: "U-T", subject: source.subject, operation, source, transition: "activated", channel,
    payload, createdAt: now, expiresAt: now + TTL[channel], nextAttemptAt: now, attempts: 0, configRevision: SCHEMA, disposition: "pending",
    ...freshState("U-T", operation, forecast) }));
  const notices = admit(state.intents, fresh, null);
  if (notices.admitted.length === 0) return { changes: [], step: idle(state) };
  const unreadableNotices = withUnreadableNotice(state.unreadableNotices, { operation, level, until: Math.max(...notices.admitted.map((item) => item.expiresAt)) });
  if (generationBytes(state.forecasts, state.observations, notices.intents, { failureMarks: state.failureMarks, unreadableNotices }) > GENERATION_LIMIT)
    return { changes: [], step: idle(state) };
  const next: TsunamiUnitState = { ...state, intents: notices.intents, unreadableNotices, persistence: dirty(state.persistence, input.clock.monotonicMs) };
  return { changes: [], step: { ...idle(next), intents: notices.admitted,
    diagnostics: notices.dropped === 0 ? [] : [{ level: "INFO", component: "tsunami", reason: "notificationCapacityEvicted", unit: "U-T", count: notices.dropped }] } };
}

// P3-UNIT-TABLE-001: この unit の行（I-U-T.runtimeRows）。
const tsunamiUnit = {
  unit: "U-T",
  reduce: reduceTsunamiUnit,
  toView: toTsunamiView,
  persistence: { kind: "durable", codec: tsunamiUnitCodec },
  confirmationScopeLimit: 512,
  reclaimDeadlineBeforeReceive: true,
  recoveryNotices: (open, adopted, at) => recoveryNotices(open, dropEnded(adopted, UNTOLD, at.clock, at.basis), at.recoveryId, at.card, at.clock, at.live),
  recoveryChanges,
} satisfies UnitModule<"U-T">;

// P3-REC-AC07（投影の直し、Q-REC-PRECHECK-7 の N2）: 取り直しの採用の step の正味の表示の変化（採用の直前の live → 最終の state）。
// 両状態の記録を鍵の Map で突き合わせ、reduce の merged の loop と同じ述語・displaySubject・鍵で作る。同じ参照の記録は省く（O(N前＋N後)）。
function recoveryChanges(before: TsunamiUnitState, after: TsunamiUnitState): TsunamiUnitStep["displayChanges"] {
  const old = new Map<string, Subject>();
  for (const item of before.forecasts) old.set(item.subject, item); for (const item of before.observations) old.set(item.subject, item);
  const changes: TsunamiUnitStep["displayChanges"][number][] = [];
  const add = (was: Subject | null, now: Subject | null) => {
    const shownBefore = visible(was) ? was : null, shownAfter = visible(now) ? now : null;
    if (shownBefore === shownAfter) return;
    const value = (now ?? was)!;
    changes.push({ unit: "U-T", operation: value.operation, subject: value.subject,
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: "unknown" as const } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02 (4): 理由は発注 2 で消える所が付ける
  };
  for (const item of [...after.forecasts, ...after.observations]) { add(old.get(item.subject) ?? null, item); old.delete(item.subject); }
  for (const item of old.values()) add(item, null);
  return changes;
}

// Q-REC-PRECHECK-6 の N2・N4: 記録の区分の最大（highest と同じ AREA_RANK、unkeyedAreas を含む。区分が無ければ 0）。
function topRank(value: TsunamiForecastSubject): number {
  return AREA_RANK[highest(value) ?? "none"];
}

// P3-REC-AC12【発注 4c】・Q-REC-PRECHECK-6 の N4: 採用の直前の live にあって候補に無い期限の内の pending（候補の作成の置換が外した保存待ちの音）のうち、
// その subject の候補の記録が取消でなく区分の最大が live の記録より下がったものから、外した level の最も高い subject を 1 つ選び、今の段の音を作る。
// among に当たらない subject と K8 で通知済みの版は選ぶ前に除く。段は live の式の残った区分の段（候補が active なら normal、ほかは info）で、緊急群に入れない。
// ponytail: 採用の step に数回だけ、live の pending（128 件まで）を 1 回ずつなめる。受信経路ではない。
function loweredNotice(live: TsunamiUnitState, candidate: TsunamiUnitState, among: (subject: string) => boolean, now: number):
  Readonly<{ subject: TsunamiForecastSubject; intents: readonly TsunamiIntent[] }> | null {
  const kept = new Set(candidate.intents.map((item) => item.id));
  const before = new Map(live.forecasts.map((item) => [item.subject, item])), after = new Map(candidate.forecasts.map((item) => [item.subject, item]));
  let best: Readonly<{ was: TsunamiForecastSubject; next: TsunamiForecastSubject; transition: "released" | "updated"; level: number }> | null = null;
  for (const intent of live.intents) {
    if (kept.has(intent.id) || intent.expiresAt <= now || !among(intent.subject)) continue;
    const was = before.get(intent.subject), next = after.get(intent.subject);
    if (was == null || next == null || next.effective === "cancelled" || topRank(next) >= topRank(was)) continue;
    const transition = was.effective === "active" && next.effective !== "active" ? "released" : "updated";
    if (noticed(next.notice, versionDigest(next.source), noticeKind(transition))) continue;
    const level = intent.payload.level === "cancel" ? -1 : LEVELS.indexOf(intent.payload.level);
    if (best == null || level > best.level) best = { was, next, transition, level };
  }
  if (best == null) return null;
  const { next, transition } = best, areas = [...next.areas, ...next.unkeyedAreas];
  const title = `${forecastTitle(next, best.was.effective === "active")}（${jstClock(next.source.reportDateTimeRaw)} 発表）`;
  const [top, ...others] = currentParts(areas, new Set(), new Set()), parts = [top ?? "", others.join("・")].filter((part) => part !== ""); // P4-NTX-AC02 (8)
  const payload = payloadOf(next.operation, next.effective === "active" ? "normal" : "info", title, parts.length === 0 ? title : parts.join(" / "), false);
  return { subject: next, intents: intentsFor(next.source, transition, { ...payload, reportDateTime: next.source.reportDateTimeRaw, recovered: true }, now,
    { mark: next.notice, version: versionDigest(next.source) }) };
}

export { recoveryChanges, recoveryNotices, reduceTsunamiUnit, toTsunamiView, tsunamiUnit, tsunamiUnitCodec };

// ---- P4-DISPLAY-WIRE-001（B0）: 津波の観測の表が閉じた印（P4-DW-AC07 (1)・AC05 (6)）。行を足さない書き方のため file の最後に置く ----
// 閉じた印の集合（expired の記録）を運用区分ごとに閉じた時刻の新しい順で持ち、observations の配列に結び付ける（保存しない）。受信の step では
// その step で変わった記録の before と after だけから足し引きし、全記録を走査しない。結び付けの無い配列（復元・codec の読み戻しの直後）は 1 回だけ数える。
type ClosedEntry = TsunamiUnitView["closedObservations"][Operation]["items"][number] & Readonly<{ subject: string }>;
type ClosedSet = Readonly<Record<Operation, ClosedEntry[]>>;
const closedSets = new WeakMap<readonly TsunamiObservationSubject[], ClosedSet>();
const closedOrder = (left: ClosedEntry, right: ClosedEntry) => right.closedAt - left.closedAt || (left.subject < right.subject ? -1 : left.subject > right.subject ? 1 : 0);
const closedOf = (value: Subject | null): ClosedEntry | null => value != null && "stations" in value && value.effective === "expired" && value.retainUntil != null
  ? { eventId: value.eventId, family: value.family, closedAt: value.retainUntil - RETAIN_MS, subject: value.subject } : null;
function closedAll(observations: readonly TsunamiObservationSubject[]): ClosedSet {
  const found = closedSets.get(observations);
  if (found != null) return found;
  const all: Record<Operation, ClosedEntry[]> = { normal: [], training: [], test: [] };
  for (const item of observations) { const entry = closedOf(item); if (entry != null) all[item.operation].push(entry); }
  for (const operation of ["normal", "training", "test"] as const) all[operation].sort(closedOrder);
  closedSets.set(observations, all);
  return all;
}
// 前の配列の集合があれば、変わった記録で足し引きして次の配列に移す（その場で書き換え、複製しない）。前の配列からは外すので、前の state の
// view をもう一度作るときは数え直す。集合が変わったかを返す（内容版を上げる条件）。
function closedStep(before: readonly TsunamiObservationSubject[], after: readonly TsunamiObservationSubject[],
  changes: Iterable<Readonly<{ before: Subject | null; after: Subject | null }>>): boolean {
  const lists = closedSets.get(before);
  let moved = false;
  for (const change of changes) {
    const old = closedOf(change.before), fresh = closedOf(change.after);
    if (old?.closedAt === fresh?.closedAt && old?.subject === fresh?.subject) continue;
    moved = true;
    if (lists == null) continue;
    for (const [entry, add] of [[old, false], [fresh, true]] as const) {
      if (entry == null) continue;
      const list = lists[change.before?.operation ?? change.after!.operation];
      let low = 0, high = list.length;
      while (low < high) { const middle = (low + high) >> 1; if (closedOrder(list[middle], entry) < 0) low = middle + 1; else high = middle; }
      if (add) list.splice(low, 0, entry); else if (low < list.length && list[low].subject === entry.subject) list.splice(low, 1);
    }
  }
  if (lists != null && after !== before) { closedSets.delete(before); closedSets.set(after, lists); }
  return moved;
}
function closedView(observations: readonly TsunamiObservationSubject[]): TsunamiUnitView["closedObservations"] {
  const all = closedAll(observations);
  const of = (operation: Operation) => ({ items: all[operation].slice(0, 4).map(({ eventId, family, closedAt }) => ({ eventId, family, closedAt })),
    omitted: Math.max(0, all[operation].length - 4) });
  return { normal: of("normal"), training: of("training"), test: of("test") };
}

// ---- P4-TSUNAMI-WIRE-001（発注 2）: VTSE51 から受けた到達の字（P4-TSW-AC04） ----
function arrivalsBytes(value: TsunamiForecastSubject): number {
  return value.arrivals == null ? 0 : ',"arrivals":'.length + bytes(value.arrivals);
}
// P4-TSW-RES-03: 上限に数える量。取消は残した時刻を書き換えるので、時刻は Date.parse の値の最長 17 桁で数える（実の桁で数えると、上限ちょうどの記録が取消で伸びて読み戻せない）。
function arrivalsReserved(value: TsunamiForecastSubject): number {
  return (value.arrivals ?? []).reduce((sum, item) => sum + 17 - String(item.controlDateTimeMs).length, arrivalsBytes(value));
}
function arrivalsTotal(forecasts: readonly TsunamiForecastSubject[], operation: Operation): number {
  return forecasts.reduce((sum, item) => item.operation === operation ? sum + arrivalsReserved(item) : sum, 0);
}
// 採った VTSE41 より新しい VTSE51 の字だけを引き継ぐ（同じ時刻なら VTSE41 の字、AC04 (1)）。区域の集まりは問わない（後の VTSE41 にまた出うる）。
function keptArrivals(existing: TsunamiForecastSubject | null, source: ReportRef): Pick<TsunamiForecastSubject, "arrivals"> {
  const arrivals = (existing?.arrivals ?? []).filter((item) => item.controlDateTimeMs > Date.parse(source.controlDateTimeRaw));
  return arrivals.length === 0 ? {} : { arrivals };
}
// 採った VTSE51 の到達の字か取消を、有効な予報の記録に当てる。変わらなければ undefined。読めない時刻は NaN で、どの比べも false になり字を受けない。
function receiveArrivals(forecasts: readonly TsunamiForecastSubject[], forecast: TsunamiForecastSubject, candidate: ObservationCandidate): TsunamiForecastSubject | undefined {
  if (candidate.family !== "VTSE51" || forecast.effective !== "active") return undefined;
  const at = Date.parse(candidate.source.controlDateTimeRaw), held = forecast.arrivals ?? [];
  if (candidate.cancelled) {
    // AC04 (5): 取消の時刻を残し、取消の記録の回収の後に取り消した報がまた届いても数えない。時刻の読めない取消は全部を外し、外した字の時刻を残す。
    const arrivals = held.map((item) => item.controlDateTimeMs > at ? item
      : { code: item.code, controlDateTimeMs: Number.isNaN(at) ? item.controlDateTimeMs : at, firstHeight: null });
    return held.length === 0 ? undefined : { ...forecast, arrivals };
  }
  const issued = Date.parse(forecast.source.controlDateTimeRaw), codes = new Set(forecast.areas.map((area) => area.code));
  const next = new Map(held.map((item) => [item.code, item]));
  for (const { code, firstHeight } of candidate.arrivals)
    if (codes.has(code) && at > (next.get(code)?.controlDateTimeMs ?? issued)) next.set(code, { code, controlDateTimeMs: at, firstHeight });
  if (next.size === 0 || held.length === next.size && held.every((item) => next.get(item.code) === item)) return undefined;
  const informed = { ...forecast, arrivals: [...next.values()] };
  // AC04 (8): 越える VTSE51 からは 1 区域も受けない（前に受けた字は残る）。
  return arrivalsTotal(forecasts, forecast.operation) - arrivalsReserved(forecast) + arrivalsReserved(informed) > ARRIVALS_LIMIT ? undefined : informed;
}

// ---- P4-TSUNAMI-RECORD-001 ----
// P4-TSR-AC01 (5)・AC02 (6): 通知の字にだけ使う。記録の値は空のまま。印は 16 件で切れるので、印でなく空の字を見る。
function readable(name: string): string {
  return name === "" ? UNREAD_TEXT : name;
}
// P4-TSR-AC05: 取り消した発表の時刻。もう取消の記録からは載せない（前の取消の時刻を、取り消した発表と読ませない）。
function cancelledFact(candidate: ForecastCandidate | ObservationCandidate, existing: Subject | null): Readonly<{ cancelledAt?: string }> {
  return candidate.cancelled && existing != null && existing.effective !== "cancelled" ? { cancelledAt: existing.source.reportDateTimeRaw } : {};
}

// ---- P4-NOTICE-TEXT-002（発注 1）: 津波の通知の本文 ----
type NoticeArea = TsunamiForecastArea | TsunamiUnkeyedArea;
const CLASS_NAME = { majorWarning: "大津波警報", warning: "津波警報", advisory: "津波注意報" } as const;
// P4-NTX-D-THREE: 津波の本文の全体を切る所は無いので、名前はどの並びも 3 つで止める。
function threeNames(names: readonly string[], unit: "地域" | "地点"): string {
  return names.slice(0, 3).map(readable).join("、") + (names.length > 3 ? ` ほか ${names.length - 3} ${unit}` : "");
}
const areaNames = (areas: readonly NoticeArea[]): string => threeNames(areas.map((area) => area.name), "地域");
// 重い区分から 1 組ずつ（AC02 (2)(7)）。区分の分からない区域と津波予報は電文の種別の名前ごと。津波予報は、注意報以上の区域が 1 つも無い時だけ。
function classGroups(areas: readonly NoticeArea[]): readonly (readonly [label: string, areas: readonly NoticeArea[]])[] {
  const of = (value: "majorWarning" | "warning" | "unknown" | "advisory" | "forecast") => {
    const groups = new Map<string, NoticeArea[]>();
    for (const area of areas) {
      if (classOf(area) !== value) continue;
      const label = value === "unknown" ? readable(area.kindName) : value === "forecast" ? area.kindName || "津波予報" : CLASS_NAME[value];
      const group = groups.get(label);
      if (group == null) groups.set(label, [area]); else group.push(area);
    }
    return [...groups];
  };
  const groups = [...of("majorWarning"), ...of("warning"), ...of("unknown"), ...of("advisory")];
  return groups.length === 0 ? of("forecast") : groups;
}
// 電文が書く前の区分と今の区分の比べ（AC02 (5)(6)）。前の区分が全部「津波なし」か無い報（その津波の最初の報）は、どちらも無い物とする。
function movesOf({ areas, unkeyedAreas, lastClasses }: ForecastCandidate): Readonly<{ raised: ReadonlySet<NoticeArea>; lowered: readonly string[]; stated: readonly string[]; settled: ReadonlySet<NoticeArea> }> {
  const all = [...areas, ...unkeyedAreas], first = all.every((area) => (lastClasses.get(area) ?? "none") === "none");
  const raised = new Set(all.filter((area) => {
    const from = lastClasses.get(area), to = classOf(area);
    return !first && from != null && from !== "unknown" && to !== "unknown" && AREA_RANK[to] >= AREA_RANK.advisory && AREA_RANK[to] > AREA_RANK[from];
  }));
  const lowered: string[] = [];
  for (const from of ["majorWarning", "warning", "advisory"] as const) for (const to of ["warning", "advisory", null] as const) {
    if (to != null && AREA_RANK[to] >= AREA_RANK[from]) continue;
    const moved = all.filter((area) => lastClasses.get(area) === from && (to == null ? AREA_RANK[classOf(area)] < AREA_RANK.advisory : classOf(area) === to));
    if (moved.length !== 0) lowered.push(`${CLASS_NAME[from]}${to == null ? "を解除" : `から${CLASS_NAME[to]}に引き下げ`} ${areaNames(moved)}`);
  }
  // 下がった区域がある報で、前の区分と比べて上がっていないと分かる区域（AC02 (3)）。前か今の区分が無いか決められない区域は、新しく出たかもしれないので入れない。
  const settled = new Set(lowered.length === 0 ? [] : all.filter((area) => !raised.has(area) && classOf(area) !== "unknown" && (lastClasses.get(area) ?? "unknown") !== "unknown"));
  // 今の種別が解除（50・60）か津波なし（00）と書く区域は、前の区分が無いか決められなくても、電文の種別の名前で書く（AC02 (6)）。下がったとは数えない（数えると、津波予報の組や最も重い組の名前まで省く）。
  const released = new Map<string, NoticeArea[]>();
  for (const area of all) {
    const from = lastClasses.get(area);
    if (AREA_RANK[classOf(area)] !== 0 || from === "majorWarning" || from === "warning" || from === "advisory") continue;
    const group = released.get(area.kindName);
    if (group == null) released.set(area.kindName, [area]); else group.push(area);
  }
  return { raised, lowered, stated: [...released].map(([kindName, group]) => `${readable(kindName)} ${areaNames(group)}`), settled };
}
// 今の区分の組の字（AC02 (3)(4)）。1 つ目が最も重い組で、名前を付けるのはその組と、大津波警報がある報の津波警報だけ。
function currentParts(areas: readonly NoticeArea[], raised: ReadonlySet<NoticeArea>, settled: ReadonlySet<NoticeArea>): readonly string[] {
  return classGroups(areas).map(([label, group], index, groups) => {
    const count = `${label} ${group.length}地域`, fresh = group.filter((area) => raised.has(area));
    if (index !== 0) return fresh.length !== 0 && label === CLASS_NAME.warning && groups[0][0] === CLASS_NAME.majorWarning ? `${count}（新たに ${areaNames(fresh)}）` : count;
    if (fresh.length !== 0 && fresh.length !== group.length) return `${count}（新たに ${areaNames(fresh)}）`;
    return raised.size === 0 && group.every((area) => settled.has(area)) ? count : `${count} ${areaNames(group)}`;
  });
}
// 避難の文を、通知の見える行数の中（最も重い組のすぐ後）に置くために見出し文から抜く。残りの字は変えない（P4-NTX-D-EVACUATE、AC02 (1)）。文の頭から始まる物だけで、長い文の終わりに同じ字がある物は別の文なので動かさない。
function splitEvacuation(headline: string): readonly [evacuate: string, rest: string] {
  const rest = headline.replace(/(?:^|\n|(?<=。))ただちに避難してください。/g, "");
  return rest === headline ? ["", headline] : ["ただちに避難してください。", rest.replace(/^\n+/, "")];
}
// 観測の本文（AC03）。「観測中」は「観測中　欠測」のように並ぶ事がある。
function observedParts(stations: readonly TsunamiStation[]): readonly string[] {
  const waiting = stations.filter((item) => item.maxHeight.condition?.split(/\s+/).includes("観測中"));
  const highest = stations.reduce<Readonly<{ value: number; text: string }> | null>((best, { name, maxHeight: { height } }) => {
    if (height == null || height.value.kind !== "number" && height.value.kind !== "range" || best != null && best.value >= height.value.value) return best;
    const said = (height.description ?? "").normalize("NFKC").trim();
    return { value: height.value.value, text: `${readable(name)} ${said === "" ? `${height.value.raw.normalize("NFKC").trim()}m` : said}` };
  }, null);
  if (highest != null) return [`観測の最大 ${highest.text}`, ...waiting.length === 0 ? [] : ["観測中の所あり"]];
  const names = (values: readonly TsunamiStation[]) => threeNames(values.map((item) => item.name), "地点");
  return waiting.length !== 0 ? [`観測中 ${names(waiting)}`] : [names(stations)].filter((part) => part !== "");
}
