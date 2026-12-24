import { isDeepStrictEqual } from "node:util";

import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type {
  ClockReading, DiagnosticDetails, JsonValue, NoticeEvidence, NoticeMark, PersistenceStatus, ReportRef, RuntimeDisplaySubject, RuntimeUnitDeadline,
  SubjectOutcome, UnreadableMark, WallBasis, DisplayRemoval,
} from "../../../contracts/p2-shared-runtime.types";
import type {
  BriefingArea, BriefingCurrent, BriefingInput, BriefingRecordRainCurrent, BriefingReportCurrent, BriefingIntent, BriefingItem, BriefingKind, BriefingNotificationPayload, BriefingObservation,
  BriefingUnitCodec, BriefingUnitState, BriefingUnitStep, BriefingUnitView, BriefingUnreadableSite, PersistedBriefingUnit,
} from "../../../contracts/p3-briefing-unit.types";
import type { UnitModule } from "../../../contracts/p3-unit-table.types";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, serializedEnvelope } from "../../checkpoint/checkpoint"; import { readReportRef, stepVersion } from "../../contracts-revision/version";
import { deliveryGrowth } from "../../notification-delivery/delivery-growth"; import { bounded, count, finite, isText, list, operationOf, record } from "../codec-base";
import { BOUNDS, LIMITS, kindOf, parseBriefing, validCode, validHeadline, validSeries, validUnit } from "../../domains/briefing/briefing";
import type { BriefingCandidate } from "../../domains/briefing/briefing";
import { cut, infoRankOf, validEventId, validName, validReportDateTime, validSerial, validTime, validValue } from "../../domains/flood/flood";
import {
  applyIntentUpdate, cancelText, freshState, heard, markNotice, noticeId, noticeKind, noticed, raiseEvidence, readIntentState, readNoticeMark, restoreStarted,
  shown, updateEvidence, versionDigest,
} from "../notice-mark";
import { cachedMin } from "../expiry"; import { codesOf, indexOf, predicted, shownCurrents, shownIn, shownKind, visible, visibleForm, withoutAreas } from "./briefing-shown"; import type { Visible } from "./briefing-shown";
import {
  RAW_BUDGET, compareColumns, droppedIn, fitRawBudget, hasPart, rawTotal, readUnreadableMark, stripAll, unreadableMarkBytes,
} from "../unreadable";

// P3-UNIT-B-001（C12、I-U-B）: U-B の系列の current・予測の置換・alias・通知・容量・codec・射影。

const SCHEMA = "p3-briefing-unit-v8" as const;
// P3-C12-BOUNDS=A・P3-C12-RES-01・RET-01〜04。P3-UM-RES-09: 器は記録の上限×印 1 件（一覧の欄 observations の 1 つ）＋原文の予算＋カードの分だけ広げる。
const CURRENT_LIMIT = 256;
const GENERATION_LIMIT = 2_097_152 + CURRENT_LIMIT * unreadableMarkBytes("unreadable", 1) + RAW_BUDGET + UNREADABLE_CARDS_MAX_BYTES;
const PENDING_ITEMS = 128, PENDING_BYTES = 131_072;
// P3-C12-TTL=B（SEM-01・02、元報の ReportDateTime から）と相関の窓（SEM-03、受理の時計から）。
const SHORT_MS = 7_200_000, LONG_MS = 10_800_000, HOLD_MS = 60_000;
// 期限切れの記憶は元報から 9 時間に固定（表示の期限 3 時間＋6 時間。どちらの表示の期限だったかの欄を持たない、P3-EF-AC05 (3) の D9）。
const EXPIRED_MS = 32_400_000;
const TTL = { desktop: 180_000, sound: 60_000 } as const;
const NOTICE_BOUNDS = { title: 160, body: 512 } as const;
const UNCONFIRMED = "（対応電文未確認）";

type Level = BriefingNotificationPayload["level"];
type InternalStep = Omit<BriefingUnitStep, "displayChanges" | "confirmationEvidence">;
type Decision = BriefingUnitStep["decisions"][number];
type Change = readonly [before: BriefingCurrent | null, after: BriefingCurrent | null, removal?: DisplayRemoval, dueWallMs?: number]; // removal・dueWallMs: 表示から外す変化の理由と表示の期限（P4-RL-AC02・AC04 (4)）
type Result = Readonly<{ step: InternalStep; changes: readonly Change[] }>;
// eventId は VPBS50 の記録だけが持つ（VPOA50 は系列が EventID の全体）。VPOA50 の記録を組むときは外す（vpoa50Of）。
type Base = Readonly<{ subject: string; operation: Operation; series: string; eventId: string; source: ReportRef;
  unconfirmed?: ReportRef; notice?: NoticeMark }>;
type Text = Readonly<{ title: string; headline: string; editorialOffice: string; truncated: boolean; unreadable?: UnreadableMark }>;

const reportMs = (source: ReportRef): number => Date.parse(source.reportDateTimeRaw);
// P3-UM-AC03 (3): 原文を外す順は source の ReportDateTime の古い順（同じなら subject の順）。
const rawKey = (item: BriefingCurrent): readonly [number, string] => [reportMs(item.source), item.subject];

// ---- 記録の組み立て（retainUntil は P3-C12-TTL=B の等式。decode も同じ関数で確かめる） ----

// 未確認の印は系列の版の採用（取消を含む）と記録の回収でだけ外れ、他の系列の作用（置換・alias）と held の解放では残る（P3-VM-AC04）。
// 通知の印は記録と同じに生きる（P3-NL-AC02 (4)）。
const baseOf = (value: BriefingCurrent): Base => ({ subject: value.subject, operation: value.operation, series: value.series,
  eventId: value.headType === "VPBS50" ? value.eventId : value.series,
  source: value.source,
  ...value.unconfirmed == null ? {} : { unconfirmed: value.unconfirmed }, ...value.notice == null ? {} : { notice: value.notice } });
const textOf = (value: Text): Text => ({ title: value.title, headline: value.headline, editorialOffice: value.editorialOffice,
  truncated: value.truncated, ...value.unreadable == null ? {} : { unreadable: value.unreadable } });
const after = (base: Base, ms: number) => reportMs(base.source) + ms;
function activeOf(base: Base, text: Text, items: readonly BriefingItem[], observations: readonly BriefingObservation[]): BriefingCurrent {
  const longer = items.length !== 0 && items.every(predicted);
  return { ...base, headType: "VPBS50", retainUntil: after(base, longer ? LONG_MS : SHORT_MS), effective: "active", ...text, items, observations };
}
const vpoa50Of = ({ eventId: _eventId, ...base }: Base) => base;
// 通知の段（P3-WN-AC09）: items が 1 件以上で全部 recordRain の VPBS50 は normal（短時間大雪を含む報は warning）。
const allRecordRain = (items: readonly BriefingItem[]) => items.length !== 0 && items.every((item) => item.kind === "recordRain");
function memoryOf(base: Base, headType: "VPBS50" | "VPOA50", effective: "replaced" | "cancelled"): BriefingCurrent {
  return headType === "VPOA50" ? { ...vpoa50Of(base), headType, retainUntil: after(base, LONG_MS), effective: "cancelled" }
    : { ...base, headType, retainUntil: after(base, LONG_MS), effective };
}
function recordRainOf(base: Base, text: Text, areas: readonly BriefingArea[], effective: "released" | "aliased"): BriefingCurrent {
  return { ...vpoa50Of(base), headType: "VPOA50", retainUntil: after(base, effective === "aliased" ? LONG_MS : SHORT_MS), effective, ...text, areas };
}
function heldOf(base: Base, text: Text, areas: readonly BriefingArea[], holdUntil: number): BriefingCurrent {
  return { ...vpoa50Of(base), headType: "VPOA50", retainUntil: after(base, SHORT_MS), effective: "held", holdUntil, ...text, areas };
}
function expiredOf(base: Base, headType: "VPBS50" | "VPOA50"): BriefingCurrent {
  return headType === "VPOA50" ? { ...vpoa50Of(base), headType, retainUntil: after(base, EXPIRED_MS), effective: "expired" }
    : { ...base, headType, retainUntil: after(base, EXPIRED_MS), effective: "expired" };
}
// 表示の期限の来た見える記録の形（P3-EF-AC02・AC05 (5)）: verified は記憶、unverified は保留の印、awaiting はそのまま。
function lapsed(value: Visible, basis: WallBasis): BriefingCurrent {
  return basis === "verified" ? expiredOf(baseOf(value), value.headType) : basis === "awaiting" || value.expiryPending === true ? value
    : { ...value, expiryPending: true };
}

// ---- byte の加算（I-U-B.computation。受信 1 回で state 全体を直列化しない） ----

const encoder = new TextEncoder();
const byteCache = new WeakMap<object, number>();
function bytes(value: object): number {
  let size = byteCache.get(value);
  if (size == null) { size = encoder.encode(JSON.stringify(value)).byteLength; byteCache.set(value, size); }
  return size;
}
const commas = (length: number) => Math.max(length - 1, 0);
const listBytes = (values: readonly object[]): number => 2 + commas(values.length) + values.reduce((sum, item) => sum + bytes(item), 0);
const emptyEnvelopeBytes = serializedEnvelope({ schemaVersion: SCHEMA, unit: "U-B", generation: 0, capturedAt: 0,
  payload: { schemaVersion: SCHEMA, currents: [], intents: [] }, sha256: "0".repeat(64) }).byteLength + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES; // P3-VM-AC06・P3-NL-AC14 (7)・P3-UM-AC11 (10): envelope の inputBoundary・losses・カードの最大（器からは引かない）
// 62: generation と capturedAt が 0 から 32 桁まで伸びる分（U-R ほかと同じ予約）。4: 空の配列 2 つ。
function generationBytes(value: PersistedBriefingUnit): number {
  return emptyEnvelopeBytes + 62 - 4 + listBytes(value.currents) + listBytes(value.intents);
}

// ---- 期限（I-U-B.deadlines: retainUntil・held の holdUntil・intent の expiresAt の最小） ----

const recordDeadline = (item: BriefingCurrent) => item.effective === "held" ? Math.min(item.retainUntil, item.holdUntil) : item.retainUntil;
// P3-EF-AC11 (2): 根拠で当てない種類を比べないよう、表示の期限・相関の窓・回収の期限・保留の記録・intent の期限を別々に持つ。nextDeadline は
// 根拠によらず全部の最小（保留の記録は元の表示の期限）。
const recordMin = cachedMin<BriefingCurrent>(recordDeadline);
const displayMin = cachedMin<BriefingCurrent>((item) => visible(item) ? item.retainUntil : Infinity);
const holdMin = cachedMin<BriefingCurrent>((item) => item.effective === "held" ? item.holdUntil : Infinity);
const recallMin = cachedMin<BriefingCurrent>((item) => shownKind(item) ? Infinity : item.retainUntil);
const pendingMin = cachedMin<BriefingCurrent>((item) => shownKind(item) && item.expiryPending === true ? item.retainUntil : Infinity);
const intentMin = cachedMin<BriefingIntent>((item) => item.expiresAt);
const deadlineAt = (state: BriefingUnitState): number => Math.min(recordMin(state.currents), intentMin(state.intents));
function nextDeadline(state: BriefingUnitState): RuntimeUnitDeadline | null {
  const at = deadlineAt(state);
  return at === Infinity ? null : { wallTimeMs: at, monotonicMs: null };
}
function dirty(persistence: PersistenceStatus, monotonicMs: number): PersistenceStatus {
  const progress = { ...persistence, currentGeneration: persistence.currentGeneration + 1,
    dirtySince: persistence.dirtySince ?? monotonicMs };
  return persistence.kind === "saved" ? { ...progress, kind: "pending" } : progress;
}
function idle(state: BriefingUnitState): InternalStep {
  return { state, nextDeadline: nextDeadline(state), decisions: [], intents: [], outcomes: [], diagnostics: [] };
}

// ---- 記録を引く（索引は briefing-shown.ts） ----

function recordAt(values: readonly BriefingCurrent[], subject: string | null): Readonly<{ at: number; value: BriefingCurrent }> | null {
  const at = subject == null ? undefined : indexOf(values).subjects.get(subject);
  return at == null ? null : { at, value: values[at] };
}
// P3-C12-ALIAS=A・P3-EF-AC09 (2): VPBS50 の EventID の全体が「K」＋VPOA50 の全体か、両者が一致するとき、同じ運用区分の中でだけ結ぶ。
// 引くのは記録の EventID の全体で、全体の subject の記録か、系列の subject にあって EventID の全体が一致する記録（retarget で引き継いだ記録）。
function reportAt(values: readonly BriefingCurrent[], operation: Operation, eventId: string) {
  for (const subject of [`${operation}/VPBS50/${eventId}`, `${operation}/VPBS50/${eventId.split("_")[0]}`]) {
    const found = recordAt(values, subject);
    if (found?.value.headType === "VPBS50" && found.value.eventId === eventId) return found;
  }
  return null;
}
const counterpartOf = (values: readonly BriefingCurrent[], operation: Operation, eventId: string, skip: readonly (string | undefined)[] = []) => // P4-UBV-D-CANCEL=B: 見えている active の対応報だけ。skip は同じ受理で外れる subject
  [reportAt(values, operation, `K${eventId}`), reportAt(values, operation, eventId)].find((found) => found != null && found.value.effective === "active" && shownIn(values, found.value) != null && !skip.includes(found.value.subject)) ?? null;
const aliasOf = (values: readonly BriefingCurrent[], operation: Operation, eventId: string) => // P4-UBV-D-ALIASES=A: K を除いた ID と EventID の全体の最大 2 件
  [...eventId.startsWith("K") ? [recordAt(values, `${operation}/VPOA50/${eventId.slice(1)}`)] : [], recordAt(values, `${operation}/VPOA50/${eventId}`)].filter((found) => found != null);
// 記録の外から見える形（P4-BF-AC04）。発生に全部隠れた予測は、事実の無い replaced と同じに扱う。
const faceOf = (values: readonly BriefingCurrent[], item: BriefingCurrent, skip?: number): BriefingCurrent =>
  visibleForm(values, item, skip) ?? memoryOf(baseOf(item), "VPBS50", "replaced");

// P3-C12-CAPACITY=A と P3-C12-EVICT-OPERATION: 257 件目は (1) retainUntil を過ぎた記録 (2) 記憶（replaced・aliased・cancelled。見えている対応報のある aliased を除く）
// (3) training/test の生きた記録 (4) normal の生きた記録、それぞれ ReportDateTime の古い順で退去する。受ける報が training/test なら
// normal の記録は (1)〜(4) とも候補にせず、候補が無ければ null（受けた記録自身を退去する）。第 1 段は受けた入力の根拠が verified のときだけ。保留の印のある記録は記憶の段に入る（P3-EF-AC03）。
// 見えている対応報（第 1 段でないもの。2 つなら順の後の方）のある aliased の VPOA50 はその対応報の直前に置き、同じ対応報の直前の 2 件の間は元の順にする。隠れたまま先に押し出すと最後の対応報の取消で出せない（P4-UBE-D-ORDER・D-PLACE・D-GUARD・D-TIE、作者裁定 Q-UBV-EVICT）。
// ponytail: 満杯の 256 件の素朴な線形の走査（上限は CURRENT_LIMIT で、保持と decode の両方で効く。台帳 47 の例外）。比べ 1 回の Map の引きは 8 回まで（P4-UBE-RES-01）。
function evictOne(values: readonly BriefingCurrent[], now: number, incoming: Operation, verified: boolean): BriefingCurrent | null {
  const seen = new Set(values.filter((item) => shownIn(values, item) != null)); // 発生に全部隠れた予測は記憶の段（P4-BF-AC04 (6)）
  const live = (item: BriefingCurrent) => seen.has(item) || item.effective === "held", due = (item: BriefingCurrent) => verified && item.retainUntil <= now;
  const tier = (item: BriefingCurrent) => due(item) ? 0 : !live(item) ? 1 : item.operation !== "normal" ? 2 : 3, plain = (a: BriefingCurrent, b: BriefingCurrent) => tier(a) - tier(b) || reportMs(a.source) - reportMs(b.source) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0), key = (item: BriefingCurrent) => item.effective !== "aliased" || due(item) ? item : [reportAt(values, item.operation, `K${item.series}`), reportAt(values, item.operation, item.series)].reduce<BriefingCurrent>((found, report) => report != null && report.value.effective === "active" && seen.has(report.value) && !due(report.value) && (found === item || plain(found, report.value) < 0) ? report.value : found, item);
  let worst: BriefingCurrent | null = null;
  for (const item of values) {
    if (item.operation === "normal" && incoming !== "normal") continue;
    const a = key(item), b = worst == null ? item : key(worst);
    const order = worst == null ? -1 : plain(a, b) || Number(a === item) - Number(b === worst) || plain(item, worst);
    if (order < 0) worst = item;
  }
  return worst;
}

// ---- 版の比較（Q-ENUM.revisionOrder） ----

// P3-VM-AC03: 系列ごとに compareVersion で比べる（報番号・InfoType の順位は使わない）。同じ版の中身には InfoType を含める。
// held は手元の版を残して印を付ける報（印は保存の byte に入るが、上界が予算の内側なので fit を要さない、P3-VM-AC08）。
function judge(existing: BriefingCurrent | null, next: BriefingCurrent, candidate: BriefingCandidate) {
  return stepVersion(existing == null ? null : { version: existing.source, source: existing.source, cancelled: existing.effective === "cancelled" },
    existing?.unconfirmed ?? null, candidate.source, () => existing != null && existing.source.infoTypeRaw.trim() === candidate.source.infoTypeRaw.trim()
    // 期限切れの記憶は事実を持たないので InfoType だけで見る（Q-EF-PRECHECK (0)(b)、U-M と同じ）。
    && (existing.effective === "expired" || changed(existing, next).length === 0), candidate.cancelled);
}

// 公開事実（Q-ENUM.revisionOrder の重複の判定と、I-U-B.currentSemantics(6) の見える記録の変化）。
const FACTS = ["effective", "title", "headline", "editorialOffice", "items", "observations", "areas"] as const;
const read = (record: BriefingCurrent | null, field: string): unknown => record == null ? null
  : Object.getOwnPropertyDescriptor(record, field)?.value ?? null;
function changed(before: BriefingCurrent | null, value: BriefingCurrent | null): string[] {
  return FACTS.filter((field) => !isDeepStrictEqual(read(before, field), read(value, field)));
}
// P3-UM-AC04: 通知を作るかの判定の比べ（ほかの使い道は changed のまま、Q-UM-PRECHECK-2 (8)(d)）。(i) editorialOffice (ii) observations
// (iii) items の condition（kind は condition から決まるので一緒に除く）。after は compare・compareKeys を書いた記録。
const markOf = (value: BriefingCurrent | null) => value != null && "unreadable" in value ? value.unreadable : undefined;
const reportOf = (value: BriefingCurrent | null) => value?.headType === "VPBS50" && value.effective === "active" ? value : null;
function noticeChange(before: BriefingCurrent | null, after: BriefingCurrent): Readonly<{ changed: boolean; after: BriefingCurrent }> {
  const was = markOf(before), now = markOf(after);
  const inner = hasPart(was, "condition") || hasPart(now, "condition");
  const items = (value: BriefingCurrent | null) => inner ? reportOf(value)?.items.map(({ condition: _condition, kind: _kind, ...rest }) => rest) ?? null
    : read(value, "items");
  const compared = compareColumns(was, now, [{ keys: [["editorialOffice"]], before: read(before, "editorialOffice"), after: read(after, "editorialOffice") },
    { list: "observation", before: reportOf(before)?.observations ?? [], after: reportOf(after)?.observations ?? [] },
    { keys: [], before: items(before), after: items(after) }]);
  const plain = FACTS.some((field) => field !== "editorialOffice" && field !== "observations" && field !== "items"
    && !isDeepStrictEqual(read(before, field), read(after, field)));
  return { changed: plain || compared.changed,
    after: compared.mark == null || compared.mark === now || !("title" in after) ? after : { ...after, unreadable: compared.mark } };
}

// ---- 系列の current（I-U-B.currentSemantics(1)(3)(4)） ----

// 報が作る自分の記録。予測の採用では、同じ時刻か後に発表された見える発生のある区域を除く（後で出さない区域、P4-BF-AC02 (1)）。発生より後に
// 発表された予測の区域は残し、見せる時に隠す。found は置き換える前の版。VPOA50 は対応報が
// active なら aliased、released の続報は released、それ以外は held（holdUntil は最初の値のまま、P3-C12-VPOA.holdRules (4)）。
function nextOf(candidate: BriefingCandidate, found: ReturnType<typeof recordAt>, values: readonly BriefingCurrent[], now: number): BriefingCurrent {
  const existing = found?.value ?? null;
  // P4-UBS-D-INHERIT=B: 訂正で雨雪になった報は記録ごと EventID の全体の subject へ移す（P4-UBS-D-MOVE）ので、
  // 系列の記録を引き継ぐ印は持たない。
  const base: Base = { subject: candidate.subject, operation: candidate.operation, series: candidate.series, eventId: candidate.eventId,
    source: candidate.source };
  if (candidate.cancelled) return memoryOf(base, candidate.headType, "cancelled");
  const text: Text = { title: candidate.title, headline: candidate.headline, editorialOffice: candidate.editorialOffice,
    truncated: candidate.truncated, ...candidate.unreadable == null ? {} : { unreadable: candidate.unreadable } };
  if (candidate.headType === "VPBS50") {
    // 置き換える前の版自身の発生は数えず、この報の発生は数える。
    const { observed } = indexOf(values), issued = reportMs(candidate.source), fresh = codesOf(candidate.items, "linearRainObserved");
    const items = withoutAreas(candidate.items, (code) => fresh.has(code)
      || observed.get(`${candidate.operation}|${code}`)?.some((at) => at !== found?.at && reportMs(values[at].source) >= issued) === true);
    return candidate.items.length !== 0 && items.length === 0 ? memoryOf(base, "VPBS50", "replaced")
      : activeOf(base, text, items, candidate.observations);
  }
  const counterpart = counterpartOf(values, candidate.operation, candidate.eventId)?.value ?? null;
  if (counterpart != null) return recordRainOf(base, text, candidate.areas, "aliased");
  if (existing?.effective === "released") return recordRainOf(base, text, candidate.areas, "released");
  return heldOf(base, text, candidate.areas, existing?.effective === "held" ? existing.holdUntil : now + HOLD_MS);
}

// ---- 通知（questionResolutions[Q-NOTICE]） ----

const PREFIX: Readonly<Record<Operation, string>> = { normal: "", training: "【訓練】", test: "【試験】" };
// 題は operationPrefix＋訂正・取消の前置き＋Head/Title、VPOA50 は末尾に「（対応電文未確認）」。本文は Headline、無ければ item ごとの
// 種別と区域、それも無ければ題。接頭辞・接尾辞は切る範囲の外に置き、本体だけを上限から引いた長さで切る（Q-NOTICE.payload、K5 の F15 の型）。
// 取消は取り消した記録の ReportDateTime（cancelledAt）を書き、「（対応電文未確認）」を付けない（P3-NL-AC10 (3)）。
function payloadOf(operation: Operation, headType: "VPBS50" | "VPOA50", level: Level, title: string, body: string,
  mark: "plain" | "correction" | "cancel", cancelledAt: string | null = null): BriefingNotificationPayload {
  if (mark === "cancel") {
    const text = cancelText(title, cancelledAt);
    return { domain: "weather", level, title: PREFIX[operation] + cut(text.title, NOTICE_BOUNDS.title - PREFIX[operation].length),
      body: cut(text.body, NOTICE_BOUNDS.body) };
  }
  const suffix = headType === "VPOA50" ? UNCONFIRMED : "";
  const titleHead = PREFIX[operation] + (mark === "correction" ? "[訂正] " : "");
  const bodyHead = mark === "correction" ? "訂正: " : "";
  return { domain: "weather", level, title: titleHead + cut(title, NOTICE_BOUNDS.title - titleHead.length - suffix.length) + suffix,
    body: bodyHead + cut(body, NOTICE_BOUNDS.body - bodyHead.length - suffix.length) + suffix };
}
function bodyOf(value: Visible): string {
  if (value.headline !== "") return value.headline;
  const summary = value.headType === "VPBS50" ? value.items.map((item) => [item.condition ?? "種別不明", item.areas.map((area) => area.name).join("・")]
    .filter((part) => part !== "").join(" ")).join(" / ") : "";
  return summary !== "" ? summary : value.title;
}
// P3-NL-AC01: ID は世代番号を含まない。系列の印に同じ版の鍵と種類があれば作らない。
function intentsFor(source: Readonly<{ subject: string; operation: Operation; source: ReportRef }>, transition: BriefingIntent["transition"],
  payload: BriefingNotificationPayload, now: number, mark: NoticeMark | undefined, version: string): BriefingIntent[] {
  if (noticed(mark, version, noticeKind(transition))) return [];
  // P3-C12-TRAINING=A: training/test は desktop だけ。
  const channels = source.operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const;
  return channels.map((channel) => ({ id: noticeId("U-B", source.subject, source.source.family === "VPBS50" && "eventId" in source && typeof source.eventId === "string" ? source.eventId : "", source.source, transition, channel), unit: "U-B", // 同じ親番で同じ版の時刻の別枝の報が同じ ID にならないよう、VPBS50 は系列の欄に EventID の全体を置く（P4-UBS-T05）
    subject: source.subject, operation: source.operation, source: source.source, transition, channel, payload, createdAt: now,
    expiresAt: now + TTL[channel], nextAttemptAt: now, attempts: 0, configRevision: SCHEMA, disposition: "pending",
    ...freshState("U-B", source.operation) }));
}
// P3-NL-AC02 (3): admit を通った intent の版と種類を、その系列の記録の印に足す（全 channel が断られた版は入れない）。
function markAdmitted(currents: readonly BriefingCurrent[], admitted: readonly BriefingIntent[]): readonly BriefingCurrent[] {
  if (admitted.length === 0) return currents;
  const marks = new Map(admitted.map((item) => [item.subject, item]));
  return currents.map((item) => {
    const intent = marks.get(item.subject);
    return intent == null ? item : { ...item, notice: markNotice(item.notice, versionDigest(intent.source), noticeKind(intent.transition)) };
  });
}
// A7 の選択順（期限 → 生成時刻 → ID）。U-B の intent は全部 other の群（P3-C12-NOTICE-GROUP=A）。
function a7Order(left: BriefingIntent, right: BriefingIntent): number {
  return left.expiresAt - right.expiresAt || left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}
// Q-NOTICE.capacity と P3-C12-REPLACEMENT=A。新しい intent は同じ subject・channel の pending を、withdrawn の subject（取消・alias・
// 置換で replaced・遅着の撤回）は全 pending を置き換える。
function admit(current: readonly BriefingIntent[], fresh: readonly BriefingIntent[], withdrawn: ReadonlySet<string>, replacing: readonly BriefingIntent[] = fresh):
  Readonly<{ intents: readonly BriefingIntent[]; admitted: readonly BriefingIntent[]; dropped: number }> {
  const superseded = new Set<BriefingIntent>();
  const replaced = new Set(replacing.map((intent) => `${intent.subject}\n${intent.channel}`));
  for (const item of current)
    if (withdrawn.has(item.subject) || replaced.has(`${item.subject}\n${item.channel}`)) superseded.add(item);
  if (superseded.size === 0 && fresh.length === 0) return { intents: current, admitted: [], dropped: 0 };
  const pool = [...current.filter((item) => !superseded.has(item)), ...fresh];
  const out = new Set<BriefingIntent>();
  // 同じ群の中で A7 の選択順の後ろのものから外す。予約は配送の更新で伸びうる byte（P3-INTENT-UPDATE-RESERVE-001、式は写さない）。
  let count = pool.length, size = listBytes(pool) + pool.reduce((sum, item) => sum + deliveryGrowth(item), 0);
  if (count > PENDING_ITEMS || size > PENDING_BYTES)
    for (const item of [...pool].sort(a7Order).reverse()) {
      if (count <= PENDING_ITEMS && size <= PENDING_BYTES) break;
      out.add(item);
      count--;
      size -= bytes(item) + 1 + deliveryGrowth(item);
    }
  const admitted = fresh.filter((item) => !out.has(item));
  // 新しい intent が容量で外れただけなら、既存の intent は変わらないので元の配列を返す（C9 の Q-C9-IMPL-AMEND(9)(e)）。
  if (superseded.size === 0 && admitted.length === 0 && [...out].every((item) => fresh.includes(item)))
    return { intents: current, admitted: [], dropped: fresh.length };
  // P3-NL-AC05 (1)(2): 置換・退去した intent は外す（結果は系列の印に残り、終端記録の予算と回収は無い）。
  const intents = [...current.filter((item) => !superseded.has(item) && !out.has(item)), ...admitted];
  return { intents, admitted, dropped: [...out].filter((item) => !fresh.includes(item)).length + fresh.length - admitted.length };
}

// ---- outcome と view ----

function factsOf(value: BriefingCurrent): Readonly<Record<string, JsonValue>> {
  if (value.effective === "active") return { series: value.series, effective: value.effective, title: value.title, headline: value.headline,
    editorialOffice: value.editorialOffice, items: value.items, observations: value.observations, truncated: value.truncated };
  if (value.effective === "released" || value.effective === "aliased" || value.effective === "held")
    return { series: value.series, effective: value.effective, title: value.title, headline: value.headline, editorialOffice: value.editorialOffice,
      areas: value.areas, truncated: value.truncated };
  return { series: value.series, effective: value.effective };
}
function outcomeOf(value: BriefingCurrent, changedFields: readonly string[]): SubjectOutcome {
  return { subject: value.subject, operation: value.operation, informationType: value.source.infoTypeRaw, transition: value.effective,
    severity: null, source: value.source, facts: factsOf(value), changedFields };
}
// view の subject は識別だけを持つ（事実は currents にあり、二重に載せると snapshot の予算を食う。U-L・U-R の先例）。
const outcomeCache = new WeakMap<BriefingCurrent, SubjectOutcome>();
function shownOutcome(value: BriefingCurrent): SubjectOutcome {
  let found = outcomeCache.get(value);
  if (found == null) {
    found = { ...outcomeOf(value, []), facts: { series: value.series, effective: value.effective } };
    outcomeCache.set(value, found);
  }
  return found;
}
function displaySubject(value: BriefingCurrent): Extract<RuntimeDisplaySubject, Readonly<{ unit: "U-B" }>> {
  return { unit: "U-B", operation: value.operation, subject: value.subject, office: null, current: visible(value) ? shown(value) : null,
    subjects: [shownOutcome(value)] };
}

// ---- 受信（P3-C12-PARAMETERS.adoptionOutcome の順。一入力の変更は一回の参照交換で確定する、spec:616） ----

function receiveCandidate(state: BriefingUnitState, candidate: BriefingCandidate, clock: ClockReading, basis: WallBasis, from: ReturnType<typeof recordAt>): Result {
  const now = clock.wallTimeMs, recovering = candidate.source.origin === "recovery";
  const { subject, operation } = candidate;
  const found = from ?? recordAt(state.currents, subject); // P4-UBS-D-MOVE=A（表 N5）: 移すときは比べる元が親番の記録
  const existing = found == null ? null : faceOf(state.currents, found.value); // 版の中身と通知の比べは、どちらもその時の見える形でする（P4-BF-AC04 (3)・AC05 (5)）
  let next = nextOf(candidate, found, state.currents, now);
  const unchanged = (reason: "duplicate" | "stale" | "noChange", diagnostics: readonly DiagnosticDetails[] = []): Result => ({ changes: [],
    step: { ...idle(state), decisions: [{ subject, operation, decision: "unchanged", reason }], diagnostics } });
  const version = judge(existing, faceOf(state.currents, next, found?.at), candidate);
  const warn = (missing: boolean): DiagnosticDetails => ({ level: "WARN", component: "briefing", inputId: candidate.source.inputId, unit: "U-B",
    reason: missing ? "requiredStructureMissing" : "briefingRevisionConflict" });
  // 取消以前の版は stale で、取消した subject を戻さない。同じ版で中身が同じなら duplicate、違えば先着を保って印を付ける（P3-VM-AC04）。
  if (version.kind !== "adopt") {
    if (version.kind !== "held") return unchanged(version.kind === "duplicate" ? "duplicate" : "stale");
    // P3-REC-AC12（C16 発注 4b-1）: 取り直しの版の決まらない本文は印も WARN も置かずに noChange（owner が held と読む、P3-REC-AC05 の (a)）。
    if (recovering) return unchanged("noChange");
    const after = found == null || version.mark == null || found.value.unconfirmed === version.mark ? null : { ...found.value, unconfirmed: from == null ? version.mark : { ...version.mark, subject: from.value.subject } };
    const marked = after == null || found == null ? state : { ...state, currents: state.currents.map((item, at) => at === found.at ? after : item), persistence: dirty(state.persistence, clock.monotonicMs) };
    return { changes: after == null || found == null ? [] : [[found.value, after]], step: { ...idle(marked), decisions: [{ subject, operation, decision: "unchanged", reason: "stale" }], diagnostics: [warn(version.missing)] } }; // P3-HMU-AC01 (1): 印も表示差分に積む（無いと再起動まで view に出ない）
  }
  if (version.mark != null) next = { ...next, unconfirmed: from == null ? version.mark : { ...version.mark, subject } }; // 移すときは印の subject を全体に（decode は記録の subject と照らす）
  // P3-NL-AC02 (2)(4): 通知の印は記録へ引き継ぐ。
  if (existing?.notice != null) next = { ...next, notice: existing.notice };
  const withdrawn = new Set<string>();
  const vanished = (diagnostics: readonly DiagnosticDetails[], kept: BriefingUnitState, changes: readonly Change[], change: "semantic" | "revisionOnly"): Result =>
    ({ changes, step: { ...idle(kept), decisions: [{ subject, operation, decision: "changed", reason: null, change, currentEstablished: null }],
      outcomes: [{ kind: "accepted", change, subjects: [] }], diagnostics } });
  // P3-C12-TTL.lateRule（版の比較の後）: 受理の時点で自分の記録の retainUntil を過ぎた報は state を変えない。前の見える記録より新しい
  // 版なら採用し、前の記録の pending を撤回する（P3-C12-LATE-INVERSION=A、他の subject へ作用しない。例外は aliased の VPOA50 の無音の解放だけ、P4-UBN-D-LATE=B）。採った報の記録は期限切れの形にし
  // （P3-EF-AC05 (5)）、見えない記録の回収は verified のときだけ。鳴らさない。
  if (next.retainUntil <= now) {
    if (found == null || !visible(existing)) return unchanged("stale");
    withdrawn.add(subject); if (from != null) withdrawn.add(from.value.subject);
    const notices = admit(state.intents, [], withdrawn);
    const late = visible(next) ? lapsed(next, basis) : next;
    const kept = basis === "verified" && late.retainUntil <= now ? null : late;
    const result = { ...state, currents: kept == null ? state.currents.filter((_, at) => at !== found.at)
      : state.currents.map((item, at) => at === found.at ? kept : item), intents: notices.intents,
    persistence: dirty(state.persistence, clock.monotonicMs) };
    // P4-UBN-D-LATE=B: 取消以外の遅着で前の見える対応報が外れたら、処理の後の配列で aliased の VPOA50 を判定する。decision・outcome は
    // 今の形のまま、解放は表示の変化にだけ載せる（P4-UBN-AC01 (5)）。処理の後も同じ EventID の見える VPBS50 が残るとき（awaiting の時計）は数えない（P4-UBN-RES-01）。
    // 残るかは見える形で決める（自分の続報が発生に全部隠れたら、残っていない）。時計を待っている間に見えたまま残る発生が、新しく全部隠した予測も外れた対応報に数える（無いと解放の機会が無くなり、VPOA50 が自分の期限の内でも出ない、P4-BF-AC04 (5)）。
    // 隠した予測の待っている通知は外さない（この発生は鳴らないので、外すと一度も鳴らない。P4-UBN-AC03 (4)・P4-BF-AC07 (14)）。
    const left = shownIn(result.currents, kept), covered = new Set(left?.effective !== "active" ? [] : [...codesOf(left.items, "linearRainObserved")].flatMap((code) => indexOf(result.currents).predicted.get(`${operation}|${code}`) ?? []));
    const hidden = [...covered].map((at) => result.currents[at]).filter((item) => shownIn(state.currents, item) != null && shownIn(result.currents, item) == null);
    const freed = orphansOf(result.currents, candidate.cancelled || found.value.headType === "VPBS50" && left?.headType === "VPBS50" && left.eventId === found.value.eventId ? hidden : [found.value, ...hidden], now);
    return vanished([], freed.size === 0 ? result : { ...result, currents: result.currents.map((item) => freed.get(item) ?? item) }, [...from == null ? [[found.value, kept, "expired"] as const] : [[found.value, null, "expired"] as const, ...left != null ? [[null, kept] as const] : []], ...freed], "semantic"); // 遅着の採用で消える自分の系列の記録は expired（P4-RL-D-LATE=B）
  }

  // P3-C12-CAPACITY=A・P3-C12-EVICT-OPERATION: 退去は入力の前の配列から 1 件を決め、作用は残った記録に当てる。
  let values = state.currents;
  let evicted: BriefingCurrent | null = null;
  const evictedDiagnostic: DiagnosticDetails = { level: "INFO", component: "briefing", reason: "briefingCapacityEvicted", unit: "U-B", count: 1 };
  if (found == null && values.length >= CURRENT_LIMIT) {
    evicted = evictOne(values, now, operation, basis === "verified");
    // training/test の報で退去できる記録が無ければ、受けた記録自身を退去する（currents の参照を変えない、通知しない）。採用した取消は
    // その subject の pending を置き換え、intents が変わったときだけ保存世代を進める。
    if (evicted == null) {
      if (candidate.cancelled) withdrawn.add(subject);
      const notices = admit(state.intents, [], withdrawn);
      const kept = notices.intents === state.intents ? state
        : { ...state, intents: notices.intents, persistence: dirty(state.persistence, clock.monotonicMs) };
      return vanished([evictedDiagnostic], kept, [], "revisionOnly");
    }
    const gone = evicted;
    const remaining = values.filter((item) => item !== gone);
    next = nextOf(candidate, null, remaining, now);
    // 退去の後の候補（対応報が退去で消えた VPOA50 は aliased の 3 時間から held の 2 時間へ変わる）で遅着を判定し直し、遅着なら退去も
    // 確定しない（P3-C12-TTL.lateRule・P3-C12-EVICT-OPERATION(5)、品質レビュー P2）。
    if (next.retainUntil <= now) return unchanged("stale");
    values = remaining;
  }
  // P3-UM-AC04: 通知の判定の比べ。compare・compareKeys は自分の記録の印に書く。
  next = noticeChange(existing, next).after;
  const face = faceOf(values, next, found?.at);

  // 置換・alias・対応報の取消（P3-C12-REPLACE=B・P3-C12-ALIAS=A・P3-C12-COUNTERPART-CANCEL=B）。edits は values の位置ごとの新しい記録（null は除く）。
  const own = found == null ? undefined : indexOf(values).subjects.get(subject);
  const edits = new Map<number, BriefingCurrent | null>(); if (from != null) { edits.set(from.at, null); withdrawn.add(from.value.subject); } // 移す元の親番の記録を同じ受理で外す（表 N5）
  if (candidate.cancelled || next.effective === "aliased" || visible(existing) && face.effective === "replaced") withdrawn.add(subject);
  const targets = new Set<number>();
  if (face.effective === "active") {
    const codes = codesOf(face.items, "linearRainObserved");
    for (const code of codes) for (const at of indexOf(values).predicted.get(`${operation}|${code}`) ?? []) if (at !== own) targets.add(at);
    for (const at of targets) {
      const target = values[at];
      // この発生より後に発表された予測は記録を変えず、見せる時に隠す（P4-BF-AC02 (2)）。
      if (target.effective !== "active" || reportMs(target.source) > reportMs(next.source)) continue;
      const items = withoutAreas(target.items, (code) => codes.has(code));
      edits.set(at, items.length === 0 ? memoryOf(baseOf(target), "VPBS50", "replaced") : { ...target, items }); // 組み直すと鍵の順が変わり、見える形が同じでも一覧の revision だけが動く（P4-BF-AC04 (1)）
    }
    for (const alias of aliasOf(values, operation, candidate.eventId))
    if (alias.value.effective === "held" || alias.value.effective === "released" && visible(alias.value)) {
      edits.set(alias.at, recordRainOf(baseOf(alias.value), textOf(alias.value), alias.value.areas, "aliased"));
      withdrawn.add(alias.value.subject);
    }
  }
  if (candidate.cancelled && candidate.headType === "VPBS50") {
    // 対応報の取消で、結び付く見えている対応報が他に残らない aliased の VPOA50 を無音で released にし、retainUntil を 2 時間へ付け替える（P4-UBV-D-CANCEL=B）。
    // 過ぎていれば除かず期限切れの形にする（P3-EF-AC09 (2) の例外、AC05 (5)。記憶の期限も過ぎていれば verified で回収する）。
    for (const alias of aliasOf(values, operation, candidate.eventId))
    if (alias.value.effective === "aliased" && counterpartOf(values, operation, alias.value.series, [subject, from?.value.subject]) == null) {
      const released = recordRainOf(baseOf(alias.value), textOf(alias.value), alias.value.areas, "released");
      const late = released.retainUntil <= now && visible(released) ? lapsed(released, basis) : released;
      edits.set(alias.at, basis === "verified" && late.retainUntil <= now ? null : late);
    }
  }
  if (own != null) edits.set(own, next);
  // P4-UBN-AC03（作者裁定 Q-UBV-NONCANCEL＝イ、D-OVERWRITE=A）: 取消以外の受理で置換・上書き・replaced に当たった見えていた対応報を、処理の後の
  // 配列（edits を当て自分の記録を足した形）で判定し、解放は edits に載せて置換と同じく結果に通す。取消・退去・移す元の親番と、処理の後も同じ EventID の見える VPBS50 が残る記録は数えない（P4-UBN-RES-01）。
  // 発生に隠れただけの予測（targets）は記録が変わらないので、edits と合わせて見る（P4-BF-AC04 (5)）。
  const editedAt = (at: number): BriefingCurrent | null => { const value = edits.get(at); return value === undefined ? values[at] : value; };
  const assemble = () => [...values.flatMap((_, at) => editedAt(at) ?? []), ...own == null ? [next] : []];
  let currents = assemble();
  // 見える区域が 0 になった予測の pending は撤回し、区域が減っただけなら保つ（P3-C12-REPLACE-PENDING=A）。
  for (const at of targets) if (shownIn(currents, editedAt(at)) == null) withdrawn.add(values[at].subject);
  const lost = candidate.cancelled ? [] : [...new Set([...edits.keys(), ...targets])].flatMap((at) => { const was = values[at], value = shownIn(currents, editedAt(at)); return at !== from?.at && was.headType === "VPBS50" && shownIn(state.currents, was) != null && !(value?.headType === "VPBS50" && value.eventId === was.eventId) ? [was] : []; });
  if (lost.length !== 0) {
    for (const [alias, opened] of orphansOf(currents, lost, now)) { const at = indexOf(values).subjects.get(alias.subject); if (at != null) edits.set(at, opened); }
    currents = assemble();
  }

  // Q-NOTICE.generationTable（自分の subject だけ、一 channel 1 件）。訂正は事実が同じでも作る。
  const correction = candidate.infoRank === 2;
  // P3-NL-AC09 (1): 取消は active だったか、系列の印に通知の証拠があるとき（H19）。
  const payload = candidate.cancelled ? existing != null && (visible(existing) || heard(existing.notice))
    ? payloadOf(operation, candidate.headType, "cancel", candidate.title, "", "cancel", existing.source.reportDateTimeRaw) : null
    : visible(face) && (correction || !visible(existing) || noticeChange(existing, face).changed)
      ? payloadOf(operation, candidate.headType, candidate.headType === "VPOA50" || allRecordRain(candidate.items) ? "normal" : "warning", face.title, bodyOf(face), correction ? "correction" : "plain") : null; // P3-WN-AC09: VPOA50 と記録雨だけの VPBS50 は normal（作者の足し、P3-WN-D-VPBS50=A）
  const transition = candidate.cancelled ? "cancelled" as const : correction || visible(existing) ? "updated" as const : "activated" as const;
  // 版の鍵の digest は受理 1 回に 1 回（P3-NL-AC16）。
  const fresh = payload == null ? [] : intentsFor(candidate, transition, payload, now, existing?.notice, versionDigest(candidate.source));
  // 取り直しは intent を作らず、live の新しい intent が置き換える古い pending だけを外す（P3-REC-D-UNIT-ENTRANCE=A）。
  const notices = admit(state.intents, recovering ? [] : fresh, withdrawn, fresh);
  const marked = markAdmitted(currents, notices.admitted);
  // P3-UM-AC03 (3): 原文の合計が予算を越えたら古い記録の原文から外す（印は残る）。外した記録の view も変わるので表示の変化に足す。
  const fit = fitRawBudget(rawTotal(marked), RAW_BUDGET, () => marked, rawKey);
  const after = new Map<BriefingCurrent, BriefingCurrent>();
  const settled = fit == null ? marked : stripAll(marked, fit, (item, stripped) => { after.set(item, stripped); });
  const result: BriefingUnitState = { ...state, currents: settled, intents: notices.intents,
    persistence: dirty(state.persistence, clock.monotonicMs) };

  // change は最終の表示の変化で決める（I-U-B.currentSemantics(6)）。accepted は触れた subject のうち最終の状態に記録が残るもの。
  // 自分の記録は印を足した後の state の記録（表示の変化の after を state に揃える）。
  const ownAfter = settled === currents ? next : settled[indexOf(settled).subjects.get(subject) ?? -1] ?? next;
  const settle = (value: BriefingCurrent | null) => value == null ? null : after.get(value) ?? value;
  // 前と後の見える形。
  const saw = (value: BriefingCurrent | null) => value == null ? null : faceOf(state.currents, value), sees = (value: BriefingCurrent | null) => value == null ? null : faceOf(settled, value);
  const ownFace = sees(ownAfter)?.effective;
  const touched: Change[] = [[from == null ? found?.value ?? null : null, ownAfter, candidate.cancelled ? "cancelled" : ownFace === "replaced" || ownFace === "aliased" ? "replaced" : undefined], ...[...new Set([...edits.keys(), ...targets])].filter((at) => at !== own).map((at): Change => [values[at], settle(editedAt(at)), candidate.cancelled && at === from?.at ? "cancelled" : "replaced"]) // ほかの記録の作用で外れるのは置換・alias と、取消で移す元の記録（取り消したカードを置換と配らない、P4-UBS2-D-REMOVAL=A。表 §1.2 の U-B）
    .filter(([before, value]) => value == null || changed(saw(before), sees(value)).length !== 0)]; // 前から隠れていた予測は触れた subject に数えない
  const listed = new Set(touched.map(([, value]) => value));
  const stripped: Change[] = [...after].filter(([, value]) => !listed.has(value));
  const shownChange = ([before, value]: Change) => { const was = saw(before), now = sees(value); return visible(was) !== visible(now) || visible(was) && changed(was, now).length !== 0; };
  const change = evicted != null || touched.some(shownChange) ? "semantic" as const : "revisionOnly" as const;
  const decision: Decision = { subject, operation, decision: "changed", reason: null, change,
    currentEstablished: { family: candidate.headType, reportDateTimeMs: candidate.reportDateTimeMs, affectedScope: "subject" } };
  const diagnostics: DiagnosticDetails[] = version.missing ? [warn(true)] : [];
  if (evicted != null) diagnostics.push(evictedDiagnostic);
  if (notices.dropped !== 0) diagnostics.push({ level: "INFO", component: "briefing", reason: "notificationCapacityEvicted", unit: "U-B",
    count: notices.dropped });
  const dropped = droppedIn(fit, settled);
  if (dropped !== 0) diagnostics.push({ level: "INFO", component: "briefing", reason: "unreadableDropped", unit: "U-B", count: dropped });
  return {
    changes: [...evicted == null ? [] : [[evicted, null, "evicted"] as const], ...touched, ...stripped],
    step: { state: result, nextDeadline: nextDeadline(result), decisions: [decision], intents: notices.admitted,
      outcomes: [{ kind: "accepted", change, subjects: touched.flatMap(([before, value]) => { const now = sees(value); return now == null ? [] : [outcomeOf(now, changed(saw(before), now))]; }) }],
      diagnostics },
  };
}

// 受けた報の読めなかった所の WARN を先に置く（P3-EF-AC13 (2)）。
function warned(result: Result, diagnostics: readonly DiagnosticDetails[]): Result {
  return diagnostics.length === 0 ? result : { ...result, step: { ...result.step, diagnostics: [...diagnostics, ...result.step.diagnostics] } };
}
function receive(state: BriefingUnitState, input: Extract<BriefingInput, { kind: "receive" }>): Result {
  const parsed = parseBriefing(input.material);
  if (parsed.kind === "rejected") return { changes: [], step: { ...idle(state), decisions: [{ subject: parsed.subject,
    operation: input.material.operation, decision: "rejected", reason: parsed.reason }], diagnostics: [parsed.diagnostic] } };
  const { candidate } = parsed;
  // P3-REC-AC12（C16 発注 4b-1）・P3-C12-N2: origin=recovery は候補の作成のときだけ owner から届く。意味を当てて intent を作らない（H27 は無し、
  // P3-REC-D-N2-RAISE-4B=A）。
  return warned(receiveCandidate(state, retarget(candidate, state.currents), input.clock, input.basis ?? "verified", movedFrom(candidate, state.currents)),
    parsed.diagnostics);
}

// P4-UBS-D-MOVE=A（表 N5）・P4-UBS2-D-PLACE=A（002 の表 C2）: 雨雪の報（記録雨・短時間大雪）と取消（どちらも系列が EventID の全体）で、全体の記録が無く、親番に同じ EventID の
// 全体の記録があれば、その記録を移す元にする（無いと親番の次の報が訂正した報の記録を上書きし、同じ報の再送が別のカードになって鳴る。取消では報そのものの取消が記録に当たらず鳴らない、H19）。
// 全体の記録が無いので、reportAt が返すのは親番の記録だけ。取消の記憶は全体に置き、親番の記録は同じ受理で外す。
function movedFrom(candidate: BriefingCandidate, values: readonly BriefingCurrent[]): ReturnType<typeof recordAt> {
  if (candidate.headType !== "VPBS50" || candidate.series !== candidate.eventId) return null;
  return recordAt(values, candidate.subject) == null ? reportAt(values, candidate.operation, candidate.eventId) : null;
}
// P3-EF-AC09 (1)・P4-UBS-D-FORWARD=A: 訂正で情報タグの組が替わっても記録を 2 枚にしない（無いと元の記録が残って 2 枚になる）。親番の報は、
// 同じ運用区分に同じ EventID の全体を subject とする記録があればそれを当て先にする（中身は線状になり全体のまま、表 N6）。
function retarget(candidate: BriefingCandidate, values: readonly BriefingCurrent[]): BriefingCandidate {
  if (candidate.headType !== "VPBS50" || candidate.series === candidate.eventId) return candidate;
  const whole = `${candidate.operation}/VPBS50/${candidate.eventId}`;
  return recordAt(values, whole) == null ? candidate
    : { ...candidate, series: candidate.eventId, subject: whole, source: { ...candidate.source, subject: whole } };
}

// ---- 期限（I-U-B.deadlines。到来分だけを回収・移行する） ----

// holdUntil の到来で held を released にし（P3-C12-VPOA=A）、表示の期限の来た見える記録と、記録の回収は時計の根拠ごとに当てる（P3-EF-AC02:
// awaiting は何も当てない、unverified は保留の印だけ、verified は記憶への移行〔保留の記録は時計によらず〕と retainUntil・intent の回収）。
// 解放の通知は期限処理の時刻が holdUntil+60 秒より前で、見える記録になるときだけ（holdRules (2)）。restore・終了入力（silent）は held を
// 全部無音で released にする（holdRules (3)(5)。期限ではないので根拠によらない）。
// ponytail: 256 subject の同時の期限だけが一括の回収になる（上限は保持件数と decode で効く）。
function collect(state: BriefingUnitState, clock: ClockReading, basis: WallBasis, silent: boolean): Readonly<{ state: BriefingUnitState;
  changes: readonly Change[]; expiredIntents: number; intents: readonly BriefingIntent[]; dropped: number }> {
  const now = clock.wallTimeMs, verified = basis === "verified", applies = basis !== "awaiting";
  const held = silent && holdMin(state.currents) !== Infinity;
  const touches = held || applies && (displayMin(state.currents) <= now || holdMin(state.currents) <= now)
    || verified && (recallMin(state.currents) <= now || pendingMin(state.currents) !== Infinity);
  if (!touches && !(verified && intentMin(state.intents) <= now)) return { state, changes: [], expiredIntents: 0, intents: [], dropped: 0 };
  const changes: Change[] = [];
  const released: BriefingIntent[] = [];
  // P4-UBN-AC02（D-PENDING=A）: この回に外れる対応報（表示の期限の来た見える記録と、verified で記憶へ移る保留の印の記録）を先に数え、当てる前の
  // 配列でこの回に外れる記録を除いて判定し、解放を同じ回で当てる（無いと VPOA50 が自分の期限の内でも出ない）。
  const due = (item: BriefingCurrent) => applies && visible(item) && item.retainUntil <= now;
  const freed = !touches ? new Map<BriefingCurrent, BriefingCurrent>() : orphansOf(state.currents, state.currents.filter((item) => item.headType === "VPBS50" && item.effective === "active" && (due(item) && shownIn(state.currents, item) != null || verified && item.expiryPending === true)), now, due);
  const currents = !touches ? state.currents : state.currents.flatMap((item) => {
    const opened = freed.get(item); if (opened != null) { changes.push([item, opened]); return [opened]; } // 解放は無音（P4-UBN-D-SOUND=A）
    if (verified && !shownKind(item) && item.retainUntil <= now) { changes.push([item, null]); return []; }
    let value: BriefingCurrent = item;
    if (item.effective === "held" && (silent || applies && item.holdUntil <= now)) value = recordRainOf(baseOf(item), textOf(item), item.areas, "released");
    if (applies && shownKind(value) && (value.expiryPending === true || value.retainUntil <= now)) value = lapsed(value, basis);
    const kept = verified && value.effective === "expired" && value.retainUntil <= now ? null : value;
    if (kept === item) return [item];
    changes.push([item, kept, "expired", item.retainUntil]);
    if (item.effective === "held" && kept != null && !silent && now < item.holdUntil + HOLD_MS && visible(kept))
      released.push(...intentsFor(kept, "activated", payloadOf(kept.operation, "VPOA50", "normal", kept.title, bodyOf(kept), "plain"),
        now, kept.notice, versionDigest(kept.source)));
    return kept == null ? [] : [kept];
  });
  const remaining = !verified || intentMin(state.intents) > now ? state.intents : state.intents.filter((item) => item.expiresAt > now);
  const expiredIntents = state.intents.length - remaining.length;
  // 取り直しで拾った VPOA50（source が origin=recovery）の解放は鳴らさない。候補の shadow でも採用の後の live でも、本文の間や採用までの時間に
  // よらず解放は起こりうる（P3-REC-D-UNIT-ENTRANCE=A）。置き換える古い pending は live と同じに外す。
  const notices = admit(remaining, released.filter((item) => item.source.origin !== "recovery"), new Set(), released);
  const persisted = changes.length !== 0 || notices.intents !== state.intents;
  // 解放の通知の印は released の記録へ足し、表示の変化の after もその記録に揃える。
  const marked = markAdmitted(changes.length === 0 ? state.currents : currents, notices.admitted);
  const settled = notices.admitted.length === 0 ? changes : changes.map(([before, value, ...cause]): Change =>
    [before, value == null ? value : marked[indexOf(marked).subjects.get(value.subject) ?? -1] ?? value, ...cause]);
  return { state: persisted ? { ...state, currents: marked, intents: notices.intents,
    persistence: dirty(state.persistence, clock.monotonicMs) } : state, changes: settled, expiredIntents, intents: notices.admitted, dropped: notices.dropped };
}

// P4-UBN-AC01（作者裁定 Q-UBV-NONCANCEL＝イ）: 取消以外で外れた対応報（lost）から aliasOf で引ける aliased の VPOA50 のうち、values で見えている
// active の対応報（gone を除く）が残らないものを released にする。自分の released の期限を過ぎていれば aliased のまま（D-RETAIN=A・D-PAST=A）。
// values は受理では処理の後の配列、期限処理では当てる前の配列で、gone はその回に外れる記録。Map の引きは lost 1 件につき 10 回まで（P4-UBN-RES-01）。
function orphansOf(values: readonly BriefingCurrent[], lost: readonly BriefingCurrent[], now: number, gone: (item: BriefingCurrent) => boolean = () => false):
  ReadonlyMap<BriefingCurrent, BriefingCurrent> {
  const freed = new Map<BriefingCurrent, BriefingCurrent>();
  for (const report of lost) {
    if (report.headType !== "VPBS50") continue;
    for (const { value } of aliasOf(values, report.operation, report.eventId)) {
      if (value.effective !== "aliased") continue;
      const linked = [reportAt(values, value.operation, `K${value.series}`), reportAt(values, value.operation, value.series)];
      if (linked.some((found) => found != null && found.value.effective === "active" && shownIn(values, found.value) != null && !gone(found.value))) continue;
      const opened = recordRainOf(baseOf(value), textOf(value), value.areas, "released");
      if (opened.retainUntil > now) freed.set(value, opened);
    }
  }
  return freed;
}

function deadlineStep(state: BriefingUnitState, clock: ClockReading, basis: WallBasis, shutdown: boolean): Result {
  const applied = collect(state, clock, basis, shutdown);
  const diagnostics: DiagnosticDetails[] = [];
  if (applied.expiredIntents !== 0) diagnostics.push({ level: "INFO", component: "briefing", reason: "notificationExpired", unit: "U-B",
    count: applied.expiredIntents });
  if (applied.dropped !== 0) diagnostics.push({ level: "INFO", component: "briefing", reason: "notificationCapacityEvicted", unit: "U-B",
    count: applied.dropped });
  return { changes: applied.changes, step: { ...idle(applied.state), intents: applied.intents,
    outcomes: shutdown ? [{ kind: "batchCompleted", reason: "shutdown", subjects: [] }] : [], diagnostics } };
}

// ---- intentUpdate（Q-NOTICE.intentUpdate） ----

// P3-NL-AC02 (3)・AC08 (1): intent の系列の印の証拠を上げる（下げない）。
function raiseNotices(state: BriefingUnitState, raised: ReadonlyMap<string, NoticeEvidence>): BriefingUnitState {
  if (raised.size === 0) return state;
  let touched = false;
  const currents = state.currents.map((item) => {
    const evidence = raised.get(item.subject);
    const notice = evidence == null || item.notice == null ? item.notice : raiseEvidence(item.notice, evidence);
    if (notice === item.notice) return item;
    touched = true;
    return { ...item, notice };
  });
  return touched ? { ...state, currents } : state;
}

function intentUpdate(state: BriefingUnitState, input: Extract<BriefingInput, { kind: "intentUpdate" }>): Result {
  const updates = "id" in input.intentUpdate ? [input.intentUpdate] : input.intentUpdate;
  const originals = new Map(state.intents.map((item) => [item.id, item]));
  const changedIntents = new Map<string, BriefingIntent>();
  const raised = new Map<string, NoticeEvidence>();
  for (const update of updates) {
    const current = originals.get(update.id);
    const updated = current == null ? null : applyIntentUpdate(current, update);
    if (updated == null) continue;
    changedIntents.set(updated.id, updated);
    const evidence = updateEvidence(updated);
    if (evidence != null) raised.set(updated.subject, evidence);
  }
  if (changedIntents.size === 0) return { changes: [], step: idle(state) };
  // 所有配列は一括で索引化して一度だけ置き換える（P2-A4・C5・C7〜C11 の先例）。pending でなくなった intent は外す（P3-NL-AC05 (1)）。
  const next = { ...raiseNotices(state, raised), intents: state.intents.flatMap((item) => {
    const updated = changedIntents.get(item.id);
    return updated == null ? [item] : updated.disposition === "pending" ? [updated] : [];
  }), persistence: dirty(state.persistence, input.clock.monotonicMs) };
  const adopted = [...changedIntents.values()];
  return { changes: [], step: { ...idle(next),
    decisions: adopted.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const, reason: null,
      change: "deliveryOnly" as const, currentEstablished: null })),
    intents: adopted.filter((item) => item.disposition === "pending"),
    outcomes: adopted.map((item) => ({ kind: "accepted" as const, change: "deliveryOnly" as const, subjects: [{ subject: item.subject,
      operation: item.operation, informationType: item.source.infoTypeRaw, transition: item.disposition, severity: null,
      source: item.source, facts: { intentId: item.id, channel: item.channel }, changedFields: ["intents"] }] })) } };
}

// Q-NOTICE.restart: 復元で intent を作らず、pending は元の createdAt/expiresAt のまま戻る。先に retainUntil を過ぎた記録を除き、残る held を
// 無音で released にする（相関待ちを再開しない、P3-C12-AC16）。どちらかが起きれば保存世代を進める。
function restore(state: BriefingUnitState, persisted: PersistedBriefingUnit, clock: ClockReading, basis: WallBasis): Result {
  const decoded = briefingUnitCodec.decode(persisted);
  if (decoded.kind === "invalid") return { changes: [], step: { ...idle(state), decisions: [{ subject: "", operation: "normal",
    decision: "rejected", reason: "requiredStructureInvalid" }], diagnostics: [{ level: "WARN", component: "briefing",
    reason: "requiredStructureInvalid", unit: "U-B" }] } };
  // P3-NL-AC08 (1): started のまま残った pending は通知したか不明として外し、系列の印の証拠を unknown にする。
  const restored = restoreStarted(decoded.state.intents);
  const base = { ...raiseNotices(decoded.state, new Map(restored.started.map((item) => [item.subject, "unknown" as const]))),
    intents: restored.intents, persistence: restored.started.length === 0 ? state.persistence : dirty(state.persistence, clock.monotonicMs) };
  const applied = collect(base, clock, basis, true);
  const active = applied.state.currents.filter((item) => shownIn(applied.state.currents, item) != null);
  const diagnostics: DiagnosticDetails[] = applied.expiredIntents === 0 ? [] : [{ level: "INFO", component: "briefing",
    reason: "notificationExpired", unit: "U-B", count: applied.expiredIntents }];
  if (restored.started.length !== 0) diagnostics.push({ level: "INFO", component: "briefing", reason: "notificationOutcomeUnknown",
    unit: "U-B", count: restored.started.length });
  return { changes: active.map((item): Change => [null, item]), step: { ...idle(applied.state),
    outcomes: [{ kind: "recoveryApplied", scope: ["U-B"], coverage: active.map((item) => item.subject), subjects: [] }], diagnostics } };
}

function reduceCore(state: BriefingUnitState, input: BriefingInput): Result {
  switch (input.kind) {
    case "restore": return restore(state, input.persisted, input.clock, input.basis ?? "verified");
    case "intentUpdate": return intentUpdate(state, input);
    case "deadline": return deadlineStep(state, input.clock, input.basis ?? "verified", false);
    case "shutdown": return deadlineStep(state, input.clock, input.basis ?? "verified", true);
    case "receive": return receive(state, input);
    default: { const missing: never = input; throw new Error(`briefing input ${String(missing)} is not handled`); }
  }
}

function reduceBriefingUnit(state: BriefingUnitState, input: BriefingInput): BriefingUnitStep {
  const { step, changes } = reduceCore(state, input);
  const saw = (value: BriefingCurrent | null) => shownIn(state.currents, value), sees = (value: BriefingCurrent | null) => shownIn(step.state.currents, value);
  // 同じ subject の変化は最初の before と最後の after にまとめ、view に出る側（active・released）だけを表示の変化にする。
  const merged = new Map<string, { before: BriefingCurrent | null; after: BriefingCurrent | null; cause?: readonly [DisplayRemoval | undefined, number | undefined] }>();
  for (const [before, value, removal, dueWallMs] of changes) {
    const key = (value ?? before)!.subject;
    const found = merged.get(key); // P4-RL-AC01 (3): 理由は表示から外した変化のもの（見えるようになれば外す）。同じ reduce の回収が記録を消したときは expired（P4-RL-D-LATE=B）
    merged.set(key, { before: found == null ? before : found.before, after: value, cause: sees(value) != null ? undefined : saw(before) != null ? [removal, dueWallMs] : value == null && removal === "expired" ? [removal, found?.cause == null ? dueWallMs : found.cause[1]] : found?.cause });
  }
  // 発生が出た・消えた・区域を変えた時に、記録は同じまま見え方だけが変わる予測（P4-BF-AC01〜03）。区域ごとに索引を 1 度引く（P4-BF-RES-02）。
  const areas = new Set(changes.flatMap(([before, value]) => [before, value]).flatMap((item) => item?.effective === "active"
    ? [...codesOf(item.items, "linearRainObserved")].map((code) => `${item.operation}|${code}`) : []));
  for (const values of [state.currents, step.state.currents]) for (const area of areas) for (const at of indexOf(values).predicted.get(area) ?? []) {
    const { subject } = values[at];
    if (!merged.has(subject)) merged.set(subject, { before: recordAt(state.currents, subject)?.value ?? null, after: recordAt(step.state.currents, subject)?.value ?? null });
  }
  const displayChanges: BriefingUnitStep["displayChanges"][number][] = [];
  for (const [subject, { before, after: value, cause }] of merged) {
    const shownBefore = saw(before), shownAfter = sees(value);
    if (shownBefore === shownAfter || isDeepStrictEqual(shownBefore, shownAfter)) continue; // 隠れた区域だけを捨てた予測は、記録が変わっても見え方は同じ
    displayChanges.push({ unit: "U-B", operation: (value ?? before)!.operation, subject,
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: cause?.[0] ?? (visible(value) ? "replaced" : "unknown"), ...cause?.[1] == null ? {} : { dueWallMs: cause[1] } } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02: 理由は消える所が付けた語（表 §1.2）。記録が残って発生に隠れた予測は replaced（P4-BF-AC04 (2)）
  }
  if (displayChanges.length !== 0 && !Number.isSafeInteger(state.contentRevision + 1)) throw new RangeError("U-B content revision exhausted");
  // P3-C12-N2: U-B は確認 scope を作らない。
  return { ...step, state: displayChanges.length !== 0 ? { ...step.state, contentRevision: state.contentRevision + 1 } : step.state,
    displayChanges, confirmationEvidence: [] };
}

function toBriefingView(state: BriefingUnitState): BriefingUnitView {
  const currents = shownCurrents(state.currents);
  const subjects = currents.map(shownOutcome);
  return { unit: "U-B", semanticRevision: subjects.map((item) => `${item.subject}:${item.source?.reportDateTimeRaw}:`
    + `${item.source?.serialRaw}:${item.source?.infoTypeRaw}`).sort().join("|"),
  contentRevision: String(state.contentRevision), subjects, currents: currents.map((item) => shown(item)) };
}

// ---- codec（I-U-B.persisted・I-U-B.decode、唯一の BriefingUnitCodec。受理と同じ上限を確かめる） ----

type Fields = Readonly<Record<string, unknown>>;
const boundedName = (value: unknown, limit: number): value is string => bounded(value, limit) && validName(value);
// I-U-B.subjects の形（`${operation}/${headType}/${series}`、Q-ENUM.identity の文字と長さ）。
function subjectParts(subject: string): Readonly<{ operation: Operation; headType: "VPBS50" | "VPOA50"; series: string }> | null {
  const match = /^(normal|training|test)\/(VPBS50|VPOA50)\/([\s\S]*)$/.exec(subject);
  const operation = operationOf(match?.[1]);
  const headType = match?.[2] === "VPBS50" || match?.[2] === "VPOA50" ? match[2] : null;
  return match == null || operation == null || headType == null || !validSeries(match[3]) ? null : { operation, headType, series: match[3] };
}
function reportRef(value: unknown, subject: string): ReportRef | null {
  const ref = readReportRef(value);
  const parts = subjectParts(subject);
  return ref == null || parts == null || ref.family !== parts.headType || ref.subject !== subject || parts.operation !== ref.operation
    // 読めなかった Serial は空で保存する（P3-EF-AC13 (5)、Q-EF-PRECHECK-2 (a)）。
    || !validReportDateTime(ref.reportDateTimeRaw) || ref.serialRaw !== "" && !validSerial(ref.serialRaw)
    || infoRankOf(ref.infoTypeRaw) == null ? null : ref;
}
function areaRecord(value: unknown): BriefingArea | null {
  const row = record(value);
  return row == null || !isText(row.code) || !validCode(row.code) || !boundedName(row.name, BOUNDS.name) ? null : { code: row.code, name: row.name };
}
const KIND_SET: readonly BriefingKind[] = ["linearRainObserved", "linearRainPredicted", "recordRain", "shortSnow", "unknown"];
// 受理と同じ上限（item 4・区域の延べ 16・kind と condition の一致・予測の item の区域が 0 でない）。
function itemsRecord(value: unknown): BriefingItem[] | null {
  let total = 0;
  const items = list(value, (entry): BriefingItem | null => {
    const row = record(entry);
    const kind = KIND_SET.find((item) => item === row?.kind);
    const condition = row?.condition === null ? null : boundedName(row?.condition, BOUNDS.condition) ? row.condition : undefined;
    const areas = list(row?.areas, areaRecord, LIMITS.areas);
    if (row == null || kind == null || condition === undefined || kind !== kindOf(condition) || areas == null
      || kind === "linearRainPredicted" && areas.length === 0) return null;
    total += areas.length;
    return { kind, condition, areas };
  }, LIMITS.items);
  return items == null || total > LIMITS.areas ? null : items;
}
const PART_SET = ["event", "precipitation", "snowfall"] as const;
const APPROXIMATION_SET = ["exact", "approx", "atLeast", "unknown"] as const;
function observationRecord(value: unknown): BriefingObservation | null {
  const row = record(value);
  const part = PART_SET.find((item) => item === row?.part), approximation = APPROXIMATION_SET.find((item) => item === row?.approximation);
  // 受理が作りうる数（11 文字以下の `-?[0-9]{1,6}(\.[0-9]{1,3})?`）か null。
  const measured = row?.value === null ? null : finite(row?.value) && validValue(String(row.value)) ? row.value : undefined;
  const unit = row?.unit === null ? null : isText(row?.unit) && row.unit !== "" && validUnit(row.unit) ? row.unit : undefined;
  const time = row?.time === null ? null : isText(row?.time) && validTime(row.time) ? row.time : undefined;
  if (row == null || part == null || approximation == null || measured === undefined || unit === undefined || time === undefined
    || !isText(row.areaCode) || !validCode(row.areaCode) || !boundedName(row.areaName, BOUNDS.name) || !boundedName(row.label, BOUNDS.name)) return null;
  return { part, areaCode: row.areaCode, areaName: row.areaName, label: row.label, value: measured, unit, approximation, time };
}
// P3-UM-AC01 (2)（BriefingUnreadableSite）。
const UNREADABLE_SITES: ReadonlySet<string> = new Set(["serial", "editorialOffice", "condition", "observation"] satisfies readonly BriefingUnreadableSite[]);
// P3-UM-AC04 (2): compareKeys を持てる一覧の欄の site。
const LIST_SITES: ReadonlySet<string> = new Set(["observation"] satisfies readonly BriefingUnreadableSite[]);
function textRecord(row: Fields): Text | null {
  const unreadable = "unreadable" in row ? readUnreadableMark(row.unreadable, UNREADABLE_SITES, LIST_SITES) : undefined;
  return unreadable === null || typeof row.truncated !== "boolean" || !boundedName(row.title, BOUNDS.title) || !bounded(row.headline, BOUNDS.headline)
    // 読めなかった官署は空で受ける（P3-EF-AC13）。
    || !validHeadline(row.headline) || !bounded(row.editorialOffice, BOUNDS.office) || row.editorialOffice !== "" && !validName(row.editorialOffice) ? null
    : { title: row.title, headline: row.headline, editorialOffice: row.editorialOffice, truncated: row.truncated, ...unreadable == null ? {} : { unreadable } };
}
// 枝ごとに持ってよい事実の field（types.ts の判別共用体）。ほかの枝の field を持つ保存物は拒む。
// 保留の印は表示の期限を持つ見える記録（VPBS50 の active と VPOA50 の released）にだけ置ける（P3-EF-AC14 (20)）。
const FACT_KEYS = ["title", "headline", "editorialOffice", "truncated", "unreadable", "items", "observations", "areas", "holdUntil", "expiryPending"] as const;
const BRANCH_KEYS: Readonly<Record<string, readonly string[]>> = {
  "VPBS50/active": ["title", "headline", "editorialOffice", "truncated", "unreadable", "items", "observations", "expiryPending"],
  "VPOA50/held": ["title", "headline", "editorialOffice", "truncated", "unreadable", "areas", "holdUntil"],
  "VPOA50/released": ["title", "headline", "editorialOffice", "truncated", "unreadable", "areas", "expiryPending"],
  "VPOA50/aliased": ["title", "headline", "editorialOffice", "truncated", "unreadable", "areas"],
};
function currentRecord(value: unknown): BriefingCurrent | null {
  const row = record(value);
  const operation = operationOf(row?.operation);
  const parts = isText(row?.subject) ? subjectParts(row.subject) : null;
  if (row == null || operation == null || parts == null || !isText(row.subject) || parts.operation !== operation || row.headType !== parts.headType
    || row.series !== parts.series || !isText(row.effective)) return null;
  const source = reportRef(row.source, row.subject);
  if (source == null) return null;
  const allowed = BRANCH_KEYS[`${parts.headType}/${row.effective}`] ?? [];
  if (FACT_KEYS.some((key) => key in row && !allowed.includes(key))) return null;
  // P3-VM-AC04: 印は同じ系列（subject・operation）の報（取消の後の時刻の無い報の印も残る）。
  const mark = "unconfirmed" in row ? reportRef(row.unconfirmed, row.subject) : undefined;
  const notice = "notice" in row ? readNoticeMark(row.notice) : undefined;
  if (mark === null || notice === null || "expiryPending" in row && row.expiryPending !== true) return null;
  // VPBS50 の EventID の全体は受理と同じ文字と長さで、系列はその全体か「_」より前。VPOA50 は欄を持たない（系列が全体）。
  const eventId = parts.headType === "VPOA50" ? "eventId" in row ? null : parts.series
    : isText(row.eventId) && validEventId(row.eventId) && (row.eventId === parts.series || row.eventId.split("_")[0] === parts.series) ? row.eventId : null;
  // P4-UBS-D-INHERIT=B: 印 inherited は無いので、欄を持つ行は拒む。
  if (eventId == null || "inherited" in row) return null;
  const base: Base = { subject: row.subject, operation, series: parts.series, eventId, source,
    ...mark == null ? {} : { unconfirmed: mark }, ...notice == null ? {} : { notice } };
  const text = textRecord(row);
  let built: BriefingCurrent | null = null;
  if (parts.headType === "VPBS50") {
    if (row.effective === "replaced" || row.effective === "cancelled") built = memoryOf(base, "VPBS50", row.effective);
    else if (row.effective === "expired") built = expiredOf(base, "VPBS50");
    else if (row.effective === "active") {
      const items = itemsRecord(row.items), observations = list(row.observations, observationRecord, LIMITS.observations);
      if (text != null && items != null && observations != null) built = activeOf(base, text, items, observations);
    }
  } else if (row.effective === "cancelled") built = memoryOf(base, "VPOA50", "cancelled");
  else if (row.effective === "expired") built = expiredOf(base, "VPOA50");
  else {
    const areas = list(row.areas, areaRecord, LIMITS.areas);
    if (text != null && areas != null) {
      if (row.effective === "held") built = finite(row.holdUntil) ? heldOf(base, text, areas, row.holdUntil) : null;
      else if (row.effective === "released" || row.effective === "aliased") built = recordRainOf(base, text, areas, row.effective);
    }
  }
  // retainUntil は source の ReportDateTime と枝・種別の等式（P3-C12-TTL=B。記憶は元報＋9 時間、P3-EF-AC14 (20)）。保留の印のある記録は印の無い同じ枝の等式。
  return built == null || row.retainUntil !== built.retainUntil ? null : row.expiryPending !== true ? built
    : shownKind(built) ? { ...built, expiryPending: true } : null;
}
const LEVEL_SET: readonly Level[] = ["normal", "warning", "critical", "cancel"];
function intentRecord(value: unknown): BriefingIntent | null {
  const row = record(value), payload = record(row?.payload);
  const operation = operationOf(row?.operation);
  const source = isText(row?.subject) ? reportRef(row.source, row.subject) : null;
  const level = LEVEL_SET.find((entry) => entry === payload?.level);
  const channel = row?.channel === "desktop" || row?.channel === "sound" ? row.channel : null;
  const transition = (["activated", "updated", "cancelled", "released", "expired"] as const).find((entry) => entry === row?.transition);
  const fields = row == null || operation == null ? null : readIntentState(row, "U-B", operation, level);
  // state に残る subject との一致は求めない（記録の回収の後も pending は期限まで残る、I-U-B.decode）。
  if (row == null || payload == null || operation == null || source == null || level == null || channel == null || transition == null
    || fields == null || !isText(row.id) || row.unit !== "U-B" || !isText(row.subject) || source.operation !== operation
    || payload.domain !== "weather" || !isText(payload.title) || payload.title === "" || !isText(payload.body) || payload.body === ""
    || !finite(row.createdAt) || !finite(row.expiresAt) || !finite(row.nextAttemptAt) || !count(row.attempts) || !isText(row.configRevision)
    || row.expiresAt < row.createdAt) return null;
  return { id: row.id, unit: "U-B", subject: row.subject, operation, source, transition, channel,
    payload: { domain: "weather", level, title: payload.title, body: payload.body }, createdAt: row.createdAt,
    expiresAt: row.expiresAt, nextAttemptAt: row.nextAttemptAt, attempts: Number(row.attempts), configRevision: row.configRevision,
    disposition: "pending", ...fields };
}
function persisted(value: unknown): PersistedBriefingUnit | null {
  const row = record(value);
  if (row == null || row.schemaVersion !== SCHEMA) return null;
  const currents = list(row.currents, currentRecord, CURRENT_LIMIT), intents = list(row.intents, intentRecord);
  if (currents == null || intents == null || new Set(currents.map((item) => item.subject)).size !== currents.length
    || new Set(intents.map((item) => item.id)).size !== intents.length) return null;
  // 受理と同じ式（実 byte＋配送の更新の予約、deliveryGrowth）。保存する intent は pending だけ（P3-NL-AC05）。
  const pendingBytes = listBytes(intents) + intents.reduce((sum, item) => sum + deliveryGrowth(item), 0);
  const result: PersistedBriefingUnit = { schemaVersion: SCHEMA, currents, intents };
  // P3-UM-AC16 (3)(c)（AC03 (1) の数え方）。
  if (intents.length > PENDING_ITEMS || pendingBytes > PENDING_BYTES || generationBytes(result) > GENERATION_LIMIT
    || rawTotal(currents) > RAW_BUDGET) return null;
  return result;
}

const cleanPersistence: PersistenceStatus = { kind: "saved", currentGeneration: 0, savedGeneration: 0,
  savedCapturedAt: null, savedAckAt: null, dirtySince: null };
const briefingUnitCodec: BriefingUnitCodec = {
  schemaVersion: SCHEMA, maxEnvelopeBytes: GENERATION_LIMIT, // P3-VM-AC05・AC06（修正波 3）: 保存 1 世代の上限。旧い版の一覧は持たない（P3-MIG-AC01・AC02: 版を上げても一覧に足さず、開発機の保存を消す）
  // contentRevision・persistence は保存しない（I-U-B.persisted）。
  encode: (state) => ({ schemaVersion: SCHEMA, currents: state.currents, intents: state.intents }),
  decode(payload) {
    const value = persisted(payload);
    return value == null ? { kind: "invalid", reason: `invalid ${SCHEMA} payload` }
      : { kind: "restored", state: { ...value, contentRevision: 0, persistence: cleanPersistence } };
  },
};

// P3-UNIT-TABLE-001: この unit の行（I-U-B.runtimeRows）。
const briefingUnit = {
  unit: "U-B",
  reduce: reduceBriefingUnit,
  toView: toBriefingView,
  persistence: { kind: "durable", codec: briefingUnitCodec },
  confirmationScopeLimit: CURRENT_LIMIT,
  reclaimDeadlineBeforeReceive: true,
  recoveryChanges,
} satisfies UnitModule<"U-B">;

// P3-REC-AC07（投影の直し、Q-REC-PRECHECK-7 の N2）: 取り直しの採用の step の正味の表示の変化（採用の直前の live → 最終の state）。
// 両状態の記録を鍵の Map で突き合わせ、reduce の merged の loop と同じ述語・displaySubject・鍵で作る。同じ参照の記録は省く（O(N前＋N後)）。
function recoveryChanges(before: BriefingUnitState, after: BriefingUnitState): BriefingUnitStep["displayChanges"] {
  const old = new Map<string, BriefingCurrent>();
  for (const item of before.currents) old.set(item.subject, item);
  const changes: BriefingUnitStep["displayChanges"][number][] = [];
  const add = (was: BriefingCurrent | null, now: BriefingCurrent | null) => {
    const shownBefore = shownIn(before.currents, was), shownAfter = shownIn(after.currents, now);
    if (shownBefore === shownAfter) return;
    const value = (now ?? was)!;
    changes.push({ unit: "U-B", operation: value.operation, subject: value.subject,
      before: shownBefore == null ? null : displaySubject(shownBefore), ...(shownAfter == null ? { after: null, removal: "unknown" as const } : { after: displaySubject(shownAfter) }) }); // P4-RL-AC02 (4): 理由は発注 2 で消える所が付ける
  };
  for (const item of after.currents) { add(old.get(item.subject) ?? null, item); old.delete(item.subject); }
  for (const item of old.values()) add(item, null);
  return changes;
}

export { briefingUnit, briefingUnitCodec, recoveryChanges, reduceBriefingUnit, toBriefingView };
