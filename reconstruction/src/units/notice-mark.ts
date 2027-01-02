import { createHash } from "node:crypto";

import type { AcquisitionOrigin, Operation } from "../../contracts/p1-parser-boundary.types";
import type { NotificationPriorityGroup } from "../../contracts/p2-notification-delivery.types";
import type {
  FailureMark, NoticeEvidence, NoticeKind, NoticeMark, NotificationIntent, NotificationIntentUpdate, MarkViewed, ReportRef, UnitId, UnreadableMark, UnreadableNoticeMark,
} from "../../contracts/p2-shared-runtime.types";
import type { VolcanoKind, VolcanoUnitView, VolcanoWarnedAt } from "../../contracts/p3-volcano-unit.types";
import type { TsunamiForecastSubject } from "../../contracts/p3-tsunami-unit.types";
import { versionKey } from "../contracts-revision/version";
import type { VersionRef } from "../contracts-revision/version";
import { markView } from "./unreadable";

// P3-NOTICE-LEDGER-001（K8）: 通知の ID・印の照合と更新・intent の新しい欄の読み戻しの正本。無いと 10 unit が同じ規則と codec の
// 検査を別々に持ち、規則の直しが 10 か所に散る（P3-VM-AC02 の version.ts と同じ理由）。

const KINDS: readonly NoticeKind[] = ["report", "cancel", "expiry"];
// P3-NL-RES-02（置き値）: fragment の鍵は系列・版ごとに 16 件まで。今の印で持つのは U-M の竜巻の目撃だけで、U-T の観測は前の版の保存を読む時だけ（P4-NMK-AC06 (2)）。
const FRAGMENT_LIMIT = 16;
const HEX16 = /^[0-9a-f]{16}$/;

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

// P3-NL-AC02 (1): 印の版は versionKey の sha256 の先頭 16 桁（上界を 16 文字に縛る、Q-NL-BYTES）。受理 1 回に 1 回だけ呼ぶ。
function versionDigest(ref: VersionRef): string {
  return digest(versionKey(ref));
}

// P3-NL-AC01 (2): 遷移を 3 つの種類にまとめる（報・取消・期限）。
function noticeKind(transition: NotificationIntent["transition"]): NoticeKind {
  return transition === "cancelled" ? "cancel" : transition === "expired" ? "expiry" : "report";
}

// P3-NL-AC01 (1): 世代番号を含まない ID。series は通知の識別を補う欄で、U-V の海上は "marine"、U-V の定時のまとめは火山の番号を字の順に並べた物（P4-VREC-AC11）、U-B の VPBS50 は EventID の全体（P4-UB-SNOW-BRANCH-001）、ほかは空文字。照合（noticed）は記録の通知の印で行い series を使わない（未確認の印・通知の印の置き場所とは別）。fragment は U-M の竜巻の目撃だけ。
function noticeId(unit: UnitId, subject: string, series: string, ref: VersionRef, transition: NotificationIntent["transition"],
  channel: NotificationIntent["channel"], fragment?: string): string {
  return JSON.stringify([unit, subject, series, versionKey(ref), transition, channel, ...fragment == null ? [] : [fragment]]);
}

// P3-NL-AC01 (4): U-T・U-Q の失敗警報の ID（段階の照合は失敗の印で行う）。末尾の拒否の受信の時刻は、同じ報の作り直しを古い回と別の id にして配送の側の古い状態を当てない（P3-NOTICE-REGEN-001）。observed は U-T の観測の拒否だけ（同じ送信時刻・同じ受信の時刻の予報の拒否と id を分ける、P3-UTON-AC02）。
function failureNoticeId(unit: UnitId, subject: string, rejected: VersionRef, channel: NotificationIntent["channel"], now: number, observed?: string): string {
  return JSON.stringify([unit, subject, versionKey(rejected), channel, now, ...observed == null ? [] : [observed]]);
}

// P3-NL-AC01 (2): 系列の印に同じ版の鍵と同じ種類（竜巻の目撃は同じ fragment の鍵も）があれば、もう作らない。channel は問わない。
function noticed(mark: NoticeMark | undefined, version: string, kind: NoticeKind, fragment?: string): boolean {
  return mark != null && mark.version === version && mark.kinds.includes(kind)
    && (fragment == null || mark.fragments?.includes(fragment) === true);
}

// P3-NL-AC02 (3): admit を通った版と種類を印に足す。版が変われば種類と fragment は新しい版から数え直し、evidence は下げない。
function markNotice(mark: NoticeMark | undefined, version: string, kind: NoticeKind, fragment?: string): NoticeMark {
  const same = mark?.version === version;
  const kinds = same ? KINDS.filter((item) => item === kind || mark.kinds.includes(item)) : [kind];
  const kept = same ? mark.fragments ?? [] : [];
  const fragments = fragment == null ? same ? mark.fragments : undefined
    : [...kept.filter((item) => item !== fragment), fragment].slice(-FRAGMENT_LIMIT);
  return { version, kinds, evidence: mark?.evidence ?? "unattempted", ...mark?.untold === true ? { untold: true } : {}, ...fragments == null ? {} : { fragments } };
}

// unattempted → unknown の向きだけ（下げない）。U-E の latch の証拠も同じ規則。
function strongerEvidence(current: NoticeEvidence, evidence: NoticeEvidence): NoticeEvidence {
  return current === "unknown" ? current : evidence;
}
// P4-NMK-AC02 (4): 前の保存の possible は unknown と読む（短い字へ替えるので、上限ちょうどの前の保存も断らない）。形の外は null。
function readEvidence(value: unknown): NoticeEvidence | null {
  return value === "possible" || value === "unknown" ? "unknown" : value === "unattempted" ? value : null;
}
function raiseEvidence(mark: NoticeMark, evidence: NoticeEvidence): NoticeMark {
  const next = strongerEvidence(mark.evidence, evidence);
  return next === mark.evidence ? mark : { ...mark, evidence: next };
}

// P4-NMK-AC04: 未通知の印を立てる・外す。起動の後の報の知らせでは外さないので、markNotice は引き継ぐ。
function withUntold(mark: NoticeMark, untold: boolean): NoticeMark {
  if ((mark.untold === true) === untold) return mark;
  const { untold: _untold, ...rest } = mark;
  return untold ? { ...rest, untold: true } : rest;
}
// P4-NMK-AC04 (6): 作り直す知らせの ID。同じ版のほかの知らせとも、前の回の作り直しとも重ならない（recoveryId は起動ごとに同じ番号へ戻るので、作った時刻も入れる）。
const renewedId = (id: string, recoveryId: string, now: number): string => JSON.stringify([id, recoveryId, now]);

// P3-NL-AC02 (3): 試行の開始（lastAttempt started の採用）と delivered の採用で「出たかもしれない」。
function updateEvidence(intent: NotificationIntent): NoticeEvidence | null {
  return intent.lastAttempt === "started" || intent.disposition === "delivered" ? "unknown" : null;
}

// P3-NL-AC05 (1)・AC06 (1): 更新を intent に写す。変化が無ければ null（採らない）。disposition が pending でなければ呼ぶ側が intents から外す。
function applyIntentUpdate<T extends NotificationIntent>(current: T, update: NotificationIntentUpdate): T | null {
  if (update.attempts < current.attempts || update.attempts === current.attempts && update.nextAttemptAt === current.nextAttemptAt
    && update.disposition === current.disposition && update.lastAttempt === current.lastAttempt && update.replayed === current.replayed
    && update.expiresAt === current.expiresAt) return null;
  return { ...current, attempts: update.attempts, nextAttemptAt: update.nextAttemptAt, disposition: update.disposition,
    lastAttempt: update.lastAttempt, replayed: update.replayed, expiresAt: update.expiresAt };
}

// P3-NL-AC08 (1): 復元で started のまま残った pending（通知したか不明。再試行しない）を外す。
function restoreStarted<T extends NotificationIntent>(intents: readonly T[]): Readonly<{ intents: readonly T[]; started: readonly T[] }> {
  const started = intents.filter((item) => item.lastAttempt === "started");
  return started.length === 0 ? { intents, started } : { intents: intents.filter((item) => item.lastAttempt !== "started"), started };
}

// P3-NL-AC11 (2): 群は owner が作るときに決め、A7 はこの欄を読むだけ（level から決めない）。emergency は U-T の報が警報以上
// （未知の区分を含む）への発令・引上げ・区域拡大を含むか。
function priorityGroupOf(unit: UnitId, operation: Operation, emergency = false): NotificationPriorityGroup {
  if (operation !== "normal") return "other";
  if (unit === "U-E") return "normalEew";
  return unit === "U-T" && emergency ? "normalTsunamiEmergency" : "other";
}

// 新しく作る intent の 3 つの欄（P3-NL-AC06 (1)・AC11 (2)）。
function freshState(unit: UnitId, operation: Operation, emergency = false): Pick<NotificationIntent, "lastAttempt" | "replayed" | "priorityGroup"> {
  return { lastAttempt: null, replayed: false, priorityGroup: priorityGroupOf(unit, operation, emergency) };
}

// P3-NL-AC09 (1): 取消を通知する条件の後ろ半分。系列の印の証拠が unknown（通知が外へ出たかもしれない）。
function heard(mark: NoticeMark | undefined): boolean {
  return mark != null && mark.evidence !== "unattempted";
}

// P3-NL-AC10 (3): 取消の title（接頭辞の前）と body。kind は取消の報の Head/Title（末尾の「の取消」は除く。付けたままだと「…の取消を
// 取り消しました」になり、承認した表の形と食い違う）、at は取り消した記録の ReportDateTime（JST の HH:MM、読めなければ書かない）、
// name は震源名・火山名（無ければ書かない）。
const cancelKind = (kind: string): string => kind.replace(/\s+/g, " ").trim().replace(/の取消$/, "") || kind.trim();
function jstTime(raw: string | null): string | null {
  const ms = raw == null ? Number.NaN : Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms + 32_400_000).toISOString().slice(11, 16) : null;
}
const cancelledWhat = (at: string | null, name: string | null): string => {
  const time = jstTime(at);
  return [name, time == null ? null : `${time} 発表`].filter((part) => part != null && part !== "").join(" ");
};
function cancelText(kind: string, at: string | null, name: string | null = null): Readonly<{ title: string; body: string }> {
  const type = cancelKind(kind), what = cancelledWhat(at, name);
  return what === "" ? { title: `[取消] ${type}`, body: `${type}を取り消しました` }
    : { title: `[取消] ${type}（${what}）`, body: `${what}の${type}を取り消しました` };
}

// P4-NMK-AC01 (4): 取り直しで採った取消の Head/Title。記録は題を持たず、候補の間は通知を作れないので、記録の source に結び付けて採用の時まで持つ（保存しない）。
const cancelTitles = new WeakMap<ReportRef, string>();
function rememberCancel(source: ReportRef, title: string): void {
  if (source.origin === "recovery") cancelTitles.set(source, title);
}
type CancelRow = Readonly<{ subject: string; source: ReportRef | null; notice?: NoticeMark }>;
const isCancel = (source: ReportRef): boolean => source.infoTypeRaw.trim() === "取消";
/**
 * P4-NMK-AC01 (1)(4)(5): 取り直しの採用で新しく取消になった系列のうち、通知が 1 度でも外へ出たかもしれない物の文面。live は採用の直前の記録、candidate は
 * 採用する記録。取り消した報の時刻と名前（nameOf）は live の記録から取る（切れている間の続報は、手元で知らせていないので数えない）。
 */
function recoveredCancels<L extends CancelRow, R extends CancelRow>(live: readonly L[], candidate: readonly R[], nameOf: (was: L) => string | null = () => null):
  Readonly<{ record: R; source: ReportRef; title: string; body: string }>[] {
  const before = new Map(live.map((item) => [item.subject, item]));
  return candidate.flatMap((record) => {
    const { source } = record, was = before.get(record.subject);
    if (source == null || source.origin !== "recovery" || !isCancel(source) || was?.source == null || isCancel(was.source) || !heard(record.notice)) return [];
    const kind = cancelTitles.get(source) ?? "情報", at = was.source.reportDateTimeRaw, name = nameOf(was), what = cancelledWhat(at, name), time = jstTime(source.reportDateTimeRaw);
    return [{ record, source, title: cancelText(kind, at, name).title,
      body: `${what === "" ? "" : `${what}の`}${cancelKind(kind)}は、${time == null ? "" : `${time} に`}取り消されました` }];
  });
}

type Fields = Readonly<Record<string, unknown>>;

// P3-NL-AC06・AC11 (5)・AC05: codec が intent の新しい欄を項目ごとに確かめる。保存するのは pending だけ（終端は印に置き換わる）、
// 群は owner の作る値と一致（U-T の normal は other か、level が warning・critical のときの normalTsunamiEmergency。群は level から
// 決められないので上界だけを確かめる）、desktop は鳴らし直さないので replayed は false。
function readIntentState(row: Fields, unit: UnitId, operation: Operation, level: unknown):
  Pick<NotificationIntent, "lastAttempt" | "replayed" | "priorityGroup"> | null {
  const lastAttempt = row.lastAttempt === "started" || row.lastAttempt === "failed" || row.lastAttempt === null ? row.lastAttempt : undefined;
  const priorityGroup = row.priorityGroup === priorityGroupOf(unit, operation) ? priorityGroupOf(unit, operation)
    : row.priorityGroup === "normalTsunamiEmergency" && unit === "U-T" && operation === "normal" && (level === "warning" || level === "critical")
      ? row.priorityGroup : null;
  if (lastAttempt === undefined || typeof row.replayed !== "boolean" || priorityGroup == null
    || row.disposition !== "pending" || row.replayed && row.channel === "desktop") return null;
  return { lastAttempt, replayed: row.replayed, priorityGroup };
}

// P3-NL-AC02 (5): 印の読み戻し。version は 16 桁の 16 進、kinds は 1〜3 件の決まった順、fragments は竜巻の目撃と、前の版の U-T の観測の保存だけで 16 件以下。
// untold は AC04 (1) の対象の印だけで true だけ（P4-NMK-AC06 (3)）。形の外は null。
function readNoticeMark(value: unknown, allowed: "fragments" | "untold" | null = null): NoticeMark | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const row: Fields = Object.fromEntries(Object.entries(value));
  const { version, kinds, evidence, untold, fragments } = row;
  if (typeof version !== "string" || !HEX16.test(version) || !Array.isArray(kinds) || kinds.length === 0
    || Object.keys(row).some((key) => key !== "version" && key !== "kinds" && key !== "evidence" && key !== "untold" && key !== "fragments")
    || "untold" in row && (untold !== true || allowed !== "untold")) return null;
  const read = KINDS.filter((item) => kinds.includes(item));
  const proof = readEvidence(evidence);
  if (proof == null || read.length !== kinds.length || read.some((item, index) => kinds[index] !== item)) return null;
  if (fragments === undefined) return { version, kinds: read, evidence: proof, ...untold === true ? { untold } : {} };
  if (allowed !== "fragments" || !Array.isArray(fragments) || fragments.length === 0 || fragments.length > FRAGMENT_LIMIT
    || !fragments.every((item): item is string => typeof item === "string" && HEX16.test(item)) || new Set(fragments).size !== fragments.length) return null;
  return { version, kinds: read, evidence: proof, fragments: [...fragments] };
}

// 印は配送の記録で、表示（view と表示の変化）には出さない。無いと表示の変化の前後と view の byte が印の変化（証拠の更新）で
// 食い違い、snapshot の件数・byte の差分の計量が合わなくなる。印の無い記録は同じ参照を返す。
// 判別共用体の記録（U-N の現況など）でも型を保つよう、印の鍵を外した形を共用体の各型ごとに返す（実装はその鍵だけを外す）。
// 読めない所の印（P3-UM-AC10）は原文の本文を外した view の形（鍵 unreadableView）に置き換える（原文は snapshot の予算に入らない、P3-UM-D-VIEW）。
// 台風の残した予報は、期限切れの保留の印が付いたら欄ごと外す（P4-TF-AC05 (1)。無いと索引と詳細にだけ期限切れの予報が残る）。
// 津波の予報は、VTSE51 から受けた到達の字を区域に重ね、別の欄を外す（P4-TSW-AC04 (3)。view・表示の変化・詳細の rev がどれもここを通る）。
// 火山の警報の本文の下限と、海上の警報の記録に覚えた陸の取消も外し（P4-VREC-AC04 (2)(6)）、採った警報の時刻を warned で足す（P4-VCC-AC01）。
type Shown<T> = T extends unknown ? MarkViewed<Omit<T, "notice" | "marineNotice" | "arrivals" | "bodyDateTime" | "landWarned">>
  & (T extends Readonly<{ marineKind: unknown }> ? Pick<VolcanoUnitView["alerts"][number], "warned"> : unknown) : never;
type Marks = Readonly<{ notice?: NoticeMark; marineNotice?: NoticeMark; unreadable?: UnreadableMark; marineUnreadable?: UnreadableMark;
  forecast?: Readonly<{ expiryPending?: true }>; arrivals?: TsunamiForecastSubject["arrivals"] }> & AlertMemory;
// 覚えた取消（下限を持つ VFVO50 の版）は、海上の側が無い記録では記録そのものなので残す。覚えには陸の事実も印も無いので、外す時は陸の側を全部外す
// （陸の版の無い記録に陸の印が残ると、保存を読み戻せない）。
type AlertMemory = Readonly<{ bodyDateTime?: string; source?: ReportRef | null; marineSource?: ReportRef | null; landEventId?: string | null; landKind?: VolcanoKind | null;
  marineKind?: VolcanoKind | null; effective?: string; landWarned?: VolcanoWarnedAt;
  retainUntil?: number | null; notice?: NoticeMark; unconfirmed?: ReportRef; unreadable?: UnreadableMark; prevention?: string }>;
// 火山の警報の記録を残す期限。今の記録の陸と海の版だけから決め、前の期限は引き継がない（読み戻しも同じ式で確かめるので、ずれると火山の保存が丸ごと戻らない）。
function alertRetainUntil(source: ReportRef | null, marineSource: ReportRef | null): number {
  return Math.max(...[source, marineSource].map((ref) => ref == null ? -Infinity : Date.parse(ref.reportDateTimeRaw))) + 30 * 86_400_000;
}
const INACTIVE_KINDS: ReadonlySet<string> = new Set(["11", "21", "35"]);
// active はレベル 2〜5・22・23・36 と表に無い code。解除の Condition は inactive。
const activeKind = (kind: VolcanoKind): boolean => !INACTIVE_KINDS.has(kind.code) && !(kind.condition ?? "").includes("解除");
// 読めない版の時刻は null。発表時刻が読めなければ時刻を持たない（P4-VCC-AC01 (1)）。
function warnedAt(ref: ReportRef): VolcanoWarnedAt | null {
  const report = Date.parse(ref.reportDateTimeRaw), control = Date.parse(ref.controlDateTimeRaw);
  return Number.isNaN(report) ? null : [report, Number.isNaN(control) ? null : control];
}
// 陸の側の、有効な噴火警報の時刻。陸の版が解説なら、記録に残した警報の時刻（P4-VCC-AC01 (2)(5)）。
const landWarnedOf = (record: AlertMemory): VolcanoWarnedAt | null => record.effective !== "active" || record.source == null || record.landKind == null
  || !activeKind(record.landKind) ? null : record.source.family === "VFVO50" ? warnedAt(record.source) : record.landWarned ?? null;
function warnedOf(record: AlertMemory): VolcanoUnitView["alerts"][number]["warned"] {
  const land = landWarnedOf(record);
  const sea = record.effective !== "active" || record.marineSource == null || record.marineKind == null || !activeKind(record.marineKind) ? null : warnedAt(record.marineSource);
  return land == null && sea == null ? undefined : { ...land == null ? {} : { land }, ...sea == null ? {} : { sea } };
}
function withoutMemory<T extends AlertMemory>(record: T): T;
function withoutMemory(record: AlertMemory): AlertMemory {
  if (record.bodyDateTime == null) return record;
  const { bodyDateTime: _body, ...rest } = record, { source, marineSource } = rest;
  if (source?.family !== "VFVO50" || marineSource == null) return rest;
  const { notice: _notice, unconfirmed: _unconfirmed, unreadable: _unreadable, prevention: _prevention, ...sea } = rest;
  return { ...sea, source: null, landKind: null, landEventId: null, retainUntil: alertRetainUntil(null, marineSource) };
}
function shown<T extends Marks>(record: T): Shown<T>;
function shown(record: Marks & Readonly<{ areas?: TsunamiForecastSubject["areas"] }>): object {
  if (record.bodyDateTime != null) return shown(withoutMemory(record));
  if (record.arrivals != null) {
    const { arrivals, ...kept } = record, informed = new Map(arrivals.map((item) => [item.code, item.firstHeight]));
    return shown({ ...kept, areas: kept.areas?.map((area) => ({ ...area, firstHeight: informed.get(area.code) ?? area.firstHeight })) });
  }
  if (record.forecast?.expiryPending === true) { const { forecast: _forecast, ...kept } = record; return shown(kept); }
  const warned = warnedOf(record); // landWarned が在る記録には warned も必ず在るので、次の早い戻りで landWarned は漏れない
  if (warned == null && record.notice == null && record.marineNotice == null && record.unreadable == null && record.marineUnreadable == null) return record;
  const { notice: _notice, marineNotice: _marine, unreadable, marineUnreadable, landWarned: _warned, ...rest } = record;
  return { ...rest, ...warned == null ? {} : { warned }, ...unreadable == null ? {} : { unreadableView: markView(unreadable) },
    ...marineUnreadable == null ? {} : { marineUnreadableView: markView(marineUnreadable) } };
}

// 印 1 件の上界（キーの ,"<key>": を含む JSON UTF-8）。上界の式に系列の数を掛けて足す（P3-NL-AC15 (2)）。
function noticeMarkBytes(key: string, fragments = false): number {
  const longest: NoticeMark = { version: "0".repeat(16), kinds: KINDS, evidence: "unattempted",
    ...fragments ? { fragments: Array.from({ length: FRAGMENT_LIMIT }, () => "0".repeat(16)) } : {} };
  return new TextEncoder().encode(`,${JSON.stringify(key)}:${JSON.stringify(longest)}`).byteLength;
}

// P3-NL-AC02 (6): 失敗の印の読み戻し。operation ごとに 1 件まで（最大 3 件）。形の外は null。
function readMarks<L extends string>(value: unknown, levels: readonly L[]): readonly Readonly<{ operation: Operation; level: L; until: number }>[] | null {
  if (!Array.isArray(value) || value.length > 3) return null;
  const marks: Readonly<{ operation: Operation; level: L; until: number }>[] = [];
  for (const item of value) {
    if (item == null || typeof item !== "object" || Array.isArray(item)) return null;
    const row: Fields = Object.fromEntries(Object.entries(item));
    const operation = row.operation === "normal" || row.operation === "training" || row.operation === "test" ? row.operation : null;
    const level = levels.find((candidate) => candidate === row.level);
    if (operation == null || level == null || typeof row.until !== "number" || !Number.isFinite(row.until)
      || marks.some((mark) => mark.operation === operation)) return null;
    marks.push({ operation, level, until: row.until });
  }
  return marks;
}
const readFailureMarks = (value: unknown): readonly FailureMark[] | null => readMarks(value, ["info", "warning", "critical"] as const);

// ---- 読めない報の通知（P3-UM-AC12、U-E・U-T） ----

const UNREADABLE_LEVELS = ["info", "normal", "warning", "critical"] as const;
const readUnreadableNotices = (value: unknown): readonly UnreadableNoticeMark[] | null => readMarks(value, UNREADABLE_LEVELS);
// (4): 同じ operation の印の until の内で段が上がらなければ鳴らさない（重ねないのは時間の窓だけ）。
function unreadableNoticeDue(marks: readonly UnreadableNoticeMark[], operation: Operation, level: UnreadableNoticeMark["level"], now: number): boolean {
  const mark = marks.find((item) => item.operation === operation);
  return mark == null || mark.until <= now || UNREADABLE_LEVELS.indexOf(level) > UNREADABLE_LEVELS.indexOf(mark.level);
}
const withUnreadableNotice = (marks: readonly UnreadableNoticeMark[], mark: UnreadableNoticeMark): readonly UnreadableNoticeMark[] =>
  [...marks.filter((item) => item.operation !== mark.operation), mark];
// (4): 配送の更新（再試行）で読めない報の通知の期限が延びたら、同じ operation の印の until も延ばす（無いと延びた音の鳴る間に同じ段の報がまた
// 鳴る、ヘルツ r0 の P2）。取り直しの音（origin recovery）は印を読まず書かない（AC12 (10)）。
function extendUnreadableNotices(marks: readonly UnreadableNoticeMark[], updated: readonly NotificationIntent[]): readonly UnreadableNoticeMark[] {
  let next = marks;
  for (const item of updated) {
    if (item.disposition !== "pending" || item.source.origin === "recovery" || item.subject !== `${item.operation}/unreadable`) continue;
    next = next.map((mark) => mark.operation === item.operation && mark.until < item.expiresAt ? { ...mark, until: item.expiresAt } : mark);
  }
  return next.every((mark, at) => mark === marks[at]) ? marks : next;
}
// (5)(7): 固定の subject と、読めない報の入力を指すだけの source（版の比べに使わない。codec の ReportRef の検査に合わせ、時刻は受信時刻、
// InfoType は発表、Control/DateTime と Serial は空。tsunami-unit.ts の recoveryNotices と同じ形、Q-UM-PRECHECK-4 の M2）。
function unreadableSource(input: Readonly<{ inputId: string; origin: AcquisitionOrigin; headType: string; receivedAt: number }>, operation: Operation): ReportRef {
  const subject = `${operation}/unreadable`;
  return { inputId: input.inputId, origin: input.origin, operation, family: input.headType, subject,
    reportDateTimeRaw: new Date(input.receivedAt).toISOString(), controlDateTimeRaw: "", serialRaw: "", infoTypeRaw: "発表" };
}
// (7): 本文は受信時刻（JST の HH:MM）と「内容を処理できませんでした」。
const unreadableBody = (receivedAt: number): string => `受信 ${new Date(receivedAt + 32_400_000).toISOString().slice(11, 16)}。内容を処理できませんでした`;
// 失敗の印 3 件の上界（要素と区切り。キーと [] は空の envelope の式に含める）。until は有限な数の JSON の最長 25 文字。
const FAILURE_MARKS_MAX_BYTES = new TextEncoder().encode(JSON.stringify((["training", "training", "training"] as const).map((operation) =>
  ({ operation, level: "critical", until: -0.0000012345678901234567 })))).byteLength - 2;
// P3-REC-AC12（C16 発注 4a）: H27 の payload の 2 欄（発表時刻と「取り直しで拾った」印）は両方あるか両方無いか。片方だけは null（invalid）。
// 無いと U-N・U-V の codec が同じ対の確かめを別々に書く。
function recoveredPayload(payload: Fields): Readonly<Record<never, never>> | Readonly<{ reportDateTime: string; recovered: true }> | null {
  if (payload.recovered === undefined && payload.reportDateTime === undefined) return {};
  return payload.recovered === true && typeof payload.reportDateTime === "string" ? { reportDateTime: payload.reportDateTime, recovered: true } : null;
}

export {
  activeKind, landWarnedOf, warnedAt,
  FAILURE_MARKS_MAX_BYTES, readFailureMarks, recoveredPayload, readUnreadableNotices, extendUnreadableNotices, unreadableBody, unreadableNoticeDue, unreadableSource, withUnreadableNotice,
  alertRetainUntil, applyIntentUpdate, cancelText, failureNoticeId, freshState, heard, markNotice, noticeId, noticeKind, noticeMarkBytes, noticed,
  priorityGroupOf, raiseEvidence, readEvidence, readIntentState, readNoticeMark, recoveredCancels, rememberCancel, renewedId, restoreStarted, shown, strongerEvidence, updateEvidence, versionDigest, withUntold, withoutMemory,
};
