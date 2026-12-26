import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { CarriedNotice, ClockReading, NoticeEvidence, NoticeMark, NotificationIntent, NotificationIntentUpdate, WallBasis } from "../../contracts/p2-shared-runtime.types";
import { deliveryGrowth } from "../notification-delivery/delivery-growth";
import { deliveryOrder, heavy } from "../notification-delivery/notification-delivery";
import { applyIntentUpdate, markNotice, noticeKind, renewedId, updateEvidence, versionDigest, withUntold } from "./notice-mark";

// P4-NOTICE-SHARE-001: 分野ごとに持つ通知の待ち（intents）の、分野によらない処理。無いと落とす順を 1 つ変えるのに 9 分野を同じに直す事になる。
// どの待ちを外すか・byte の数え方・通知の印の付け方は分野が持つ。

const PENDING_ITEMS = 128, PENDING_BYTES = 131_072;

// Q-NOTICE.capacity: superseded を外して fresh を足し、上限を越えれば、残す順で前から入る物だけを残す。新しい intent が外れることもある（channel ごとに全採用か未採用）。
// P4-NQ-AC02 (1): 残す待ちと同じ ID の新しい intent は足さない（記録の退去で印を失った版を受け直すと出る。無いと ID が重なり、保存を読み戻せない）。
// 待っている通知がその版を知らせるので、admitted にも dropped にも数えない。
function fitPending<T extends NotificationIntent>(current: readonly T[], superseded: ReadonlySet<T>, offered: readonly T[], bytes: (item: T) => number):
  Readonly<{ intents: readonly T[]; admitted: readonly T[]; dropped: number }> {
  const kept = superseded.size === 0 ? current : current.filter((item) => !superseded.has(item));
  const ids = new Set(offered.length === 0 ? [] : kept.map((item) => item.id)), fresh = offered.filter((item) => !ids.has(item.id));
  // 置換も新しい intent も無ければ元の配列を返す（保存世代を進めない、P3-FINAL-AC01(5)）。
  if (superseded.size === 0 && fresh.length === 0) return { intents: current, admitted: [], dropped: 0 };
  const pool = [...kept, ...fresh];
  const out = new Set<T>();
  // P4-NQ-AC03 (3): 残す順（最も重い物が先、同じ重さなら出し始めた物が先、その中は A7 の選択順）で前から見て、入る物だけを残す（途中の大きい 1 件が入らなくても、後ろの小さい物は消えない）。
  // 出し始めた物を外すと、publisher が置き換えと読んで鳴っている音を止める。軽い物でそれをするのは、最も重い物が入らない時だけ（無いと、大きいレベル 4 の 2 件が出始めている間の特別警報が両方落ちる）。
  // 予約は配送の更新で伸びうる byte（P3-INTENT-UPDATE-RESERVE-001、式は写さない）。1 件ごとの 1 は区切りのコンマ。
  const room = (item: T) => bytes(item) + deliveryGrowth(item) + 1, waits = (item: T) => Number(item.lastAttempt !== "started");
  if (pool.length > PENDING_ITEMS || pool.reduce((sum, item) => sum + room(item), 1) > PENDING_BYTES) {
    let count = 0, size = 1;
    for (const item of [...pool].sort((left, right) => heavy(left) - heavy(right) || waits(left) - waits(right) || deliveryOrder(left, right))) {
      if (count === PENDING_ITEMS || size + room(item) > PENDING_BYTES) out.add(item);
      else { count++; size += room(item); }
    }
  }
  const admitted = fresh.filter((item) => !out.has(item));
  // 新しい intent が容量で外れただけなら、既存の intent は変わらないので元の配列を返す（C9 の Q-C9-IMPL-AMEND(9)(e)）。
  if (superseded.size === 0 && admitted.length === 0 && out.size === fresh.length)
    return { intents: current, admitted: [], dropped: fresh.length };
  // P3-NL-AC05 (1)(2): 置換・退去した intent は外す（結果は系列の印に残り、終端記録の予算と回収は無い）。
  const intents = [...kept.filter((item) => !out.has(item)), ...admitted];
  return { intents, admitted, dropped: out.size };
}

// 配送の更新を待ちへ写す。変わった intent が無ければ null（呼ぶ側は元の状態を返す）。raised は印の証拠を上げる subject。
function adoptUpdates<T extends NotificationIntent>(current: readonly T[], input: NotificationIntentUpdate | readonly NotificationIntentUpdate[]) {
  const originals = new Map(current.map((item) => [item.id, item]));
  const changed = new Map<string, T>();
  const raised = new Map<string, NoticeEvidence>();
  for (const update of "id" in input ? [input] : input) {
    const original = originals.get(update.id);
    const updated = original == null ? null : applyIntentUpdate(original, update);
    if (updated == null) continue;
    changed.set(updated.id, updated);
    const evidence = updateEvidence(updated);
    if (evidence != null) raised.set(updated.subject, evidence);
  }
  if (changed.size === 0) return null;
  // 所有配列は一括で索引化して一度だけ置き換える（P2-A4・C5 の先例）。pending でなくなった intent は外す（P3-NL-AC05 (1)）。
  const intents = current.flatMap((item) => {
    const updated = changed.get(item.id);
    return updated == null ? [item] : updated.disposition === "pending" ? [updated] : [];
  });
  const adopted = [...changed.values()];
  return { intents, raised, adopted, step: {
    decisions: adopted.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const, reason: null,
      change: "deliveryOnly" as const, currentEstablished: null })),
    intents: adopted.filter((item) => item.disposition === "pending"),
    outcomes: adopted.map((item) => ({ kind: "accepted" as const, change: "deliveryOnly" as const, subjects: [{ subject: item.subject,
      operation: item.operation, informationType: item.source.infoTypeRaw, transition: item.disposition, severity: null,
      source: item.source, facts: { intentId: item.id, channel: item.channel }, changedFields: ["intents"] }] })) } };
}

// P4-NMK-AC04 (5)・AC07 (5): 取り直しの採用で足す取消は、先に待っている知らせを外さずに入る時だけ足す（津波の P4-TSR-AC03 (5) と同じ）。外すと、同じ採用で未通知を外したばかりの警報が、知らせないまま消える。
const joins = <T>(current: readonly T[], notices: Readonly<{ intents: readonly T[]; admitted: readonly T[] }>): boolean =>
  notices.admitted.length !== 0 && notices.intents.length === current.length + notices.admitted.length;
// P4-NMK-AC01 (1): 取り直しの採用で作った取消の知らせを、報ごとに 1 組ずつ待ちへ足す。入らない取消は印も付けない（AC07 (5)）。mark は系列の印へ版と種類を足す。
function admitCancels<T extends NotificationIntent, S extends Readonly<{ intents: readonly T[] }>>(state: S, groups: readonly (readonly T[])[], bytes: (item: T) => number,
  mark: (state: S, subject: string, version: string) => S): S {
  return groups.reduce((next, fresh) => {
    const notices = fitPending(next.intents, new Set<T>(), fresh, bytes);
    return !joins(next.intents, notices) ? next : { ...mark(next, fresh[0].subject, versionDigest(fresh[0].source)), intents: notices.intents };
  }, state);
}
const markCancel = (mark: NoticeMark, version: string): NoticeMark => markNotice(mark, version, "cancel");

// ---- 鳴る前に終わった警報（P4-NMK-AC04） ----

// 分野ごとの読み書き。series は対象の系列の知らせか（対象の外は null）、marks は対象の系列の印、active はその系列の警報がまだ有効か、fits は保存 1 世代の上限の内か。
type UntoldUnit<S, T> = Readonly<{ series: (intent: T) => string | null; marks: (state: S) => readonly (readonly [series: string, mark: NoticeMark | undefined])[];
  change: <V>(state: S, values: ReadonlyMap<string, V>, change: (mark: NoticeMark, value: V) => NoticeMark) => S;
  active: (state: S, clock: ClockReading) => ReadonlySet<string>; fits: (state: S) => boolean }>;
type Carrying<T> = Readonly<{ intents: readonly T[]; carried?: readonly CarriedNotice[] }>;
// 前の回の待ちが鳴れば知らせたと見る系列（取消と期限切れの知らせは見ない。通常は音、音の無い訓練・試験はデスクトップ通知）。
const soundSeries = <T extends NotificationIntent, S>(item: T, unit: UntoldUnit<S, T>): string | null =>
  noticeKind(item.transition) === "report" && item.channel === (item.operation === "normal" ? "sound" : "desktop") ? unit.series(item) : null;

/** (2)(8): 起動の読み戻しで、まだ鳴り始めていない知らせの残る系列に印を立てる（途中まで鳴った音の鳴らし直し〔replayed〕は鳴った物）。立てる物が上限を越えるなら足さない（AC06 (4)）。
 *  started は読み戻しで外した、鳴らし始めた記録のある待ち。知らせたか不明として出し直さない（AC07 (15)）ので、保存に立っていた印をここだけで外す。 */
function restoreUntold<T extends NotificationIntent, S extends Carrying<T>>(saved: S, started: readonly T[], unit: UntoldUnit<S, T>): S {
  const state = unit.change(saved, new Map(started.flatMap((item) => { const series = soundSeries(item, unit); return series == null ? [] : [[series, false] as const]; })), withUntold);
  const marks = new Map(unit.marks(state));
  const carried = state.intents.flatMap((item): CarriedNotice[] => {
    const series = item.replayed ? null : soundSeries(item, unit), mark = series == null ? undefined : marks.get(series);
    // (4): 読み戻した保存で既に立っていた印は、この回の待ちが鳴っても外さないので覚えない。
    return series == null || mark == null || mark.untold === true ? [] : [{ id: item.id, series }];
  });
  if (carried.length === 0) return state;
  const next = { ...unit.change(state, new Map(carried.map((item) => [item.series, true])), withUntold), carried };
  return unit.fits(next) ? next : state;
}
/** (4) の 3 つ目: 前の回の待ちの音が全部鳴り終えた（delivered）系列の印を外す。予約・試行の開始・失敗・期限・置き換えでは触らない（鳴ったと決まらない）。待ちの一覧を 1 回なめるだけにする（配送の結果 1 回ごとに走る）。 */
function ringUntold<T extends NotificationIntent, S extends Carrying<T>>(state: S, unit: UntoldUnit<S, T>, updated: readonly T[]): S {
  const before = state.carried ?? [], rang = new Set(updated.flatMap((item) => item.disposition === "delivered" ? [item.id] : []));
  const carried = before.filter((item) => !rang.has(item.id));
  if (carried.length === before.length) return state;
  const left = new Set(carried.map((item) => item.series));
  return { ...unit.change(state, new Map(before.flatMap((item) => left.has(item.series) ? [] : [[item.series, false] as const])), withUntold), carried };
}
/** (4) の 1 つ目と 2 つ目: 取り直しの採用で、drop に当たる系列の未通知を外す。 */
function dropUntold<T extends NotificationIntent, S extends Carrying<T>>(state: S, unit: UntoldUnit<S, T>, drop: (series: string) => boolean = () => true): S {
  const gone = new Map(unit.marks(state).flatMap(([series, mark]) => mark?.untold === true && drop(series) ? [[series, false] as const] : []));
  if (gone.size === 0) return state;
  return { ...unit.change(state, gone, withUntold), ...state.carried == null ? {} : { carried: state.carried.filter((item) => !gone.has(item.series)) } };
}
/** (4) の 2 つ目: 採用の時に有効でない警報の未通知を外す。時計を確かめる前は、画面と同じく期限切れと見ない（進んだ時計で外すと、続いている警報を後で知らせられない）。 */
function dropEnded<T extends NotificationIntent, S extends Carrying<T>>(state: S, unit: UntoldUnit<S, T>, clock: ClockReading, basis: WallBasis): S {
  if (!unit.marks(state).some(([, mark]) => mark?.untold === true)) return state;
  const active = unit.active(state, basis === "awaiting" ? { ...clock, wallTimeMs: -Infinity } : clock);
  return dropUntold(state, unit, (series) => !active.has(series));
}
// (3): 未通知から作る知らせは、自分より重い段の待ちを外さない。段は音の段で、取消は重い側に数えない（AC07 (3)）。
const LOUDNESS = ["info", "normal", "warning", "critical"];
const outranks = (item: NotificationIntent, level: string): boolean => LOUDNESS.indexOf(String(item.payload.level)) > LOUDNESS.indexOf(level);
// (6): pending は今の待ち。戻った時計で前の回と同じ時刻になっても、残っている待ちと重ならない ID にする。
function renewed<T extends NotificationIntent>(intents: readonly T[], pending: readonly T[], recoveryId: string, now: number): T[] {
  const taken = new Set(pending.map((item) => item.id));
  let at = now;
  while (intents.some((item) => taken.has(renewedId(item.id, recoveryId, at)))) at++;
  return intents.map((item) => ({ ...item, id: renewedId(item.id, recoveryId, at) }));
}

// ---- 取り直しの採用で知らせる物（P4-NMK-AC04 (5)） ----

// 1 つの系列の候補。raised は、未通知の印を見ずに前の記録と比べて上がった段（上がっていないか、知らせ済みなら null）。lost は、未通知の系列の今の段（未通知でなければ null）。
type Found = Readonly<{ operation: Operation; raised: number | null; lost: number | null }>;
type Chosen<F> = Readonly<{ raised: F | null; lost: F | null }>;
// 同じ段は先頭が勝つ。
function heaviest<F>(found: readonly F[], rank: (item: F) => number | null): F | null {
  return found.reduce<F | null>((best, item) => { const value = rank(item); return value != null && value > (best == null ? -Infinity : rank(best) ?? -Infinity) ? item : best; }, null);
}
/** 上がった物と未通知を 1 つの比べに入れると、停止中に新しく出た警報が、古い未通知に負けて消える。別々に 1 件ずつ選び、未通知は通常を訓練・試験より先にする。 */
const chosen = <F extends Found>(found: readonly F[]): Chosen<F> => ({ raised: heaviest(found, (item) => item.raised),
  lost: heaviest(found, (item) => item.operation === "normal" ? item.lost : null) ?? heaviest(found, (item) => item.lost) });
/**
 * 選んだ物を待ちへ足す。上がった物を先に全部足し、未通知は、先に在る待ちを外さず、保存の上限の内に入る時だけ足す。上がった系列が未通知でもあれば、足した 1 件を未通知の形
 * （今の段の全部）に替え、入らなければそのままにして未通知を残す（大きい形を先に足すと、後の上がった物が入らなくなる）。covers は、未通知の 1 件を足した時に一緒に外す系列（選ばれなかった物、AC04 (4)）。
 */
function tellRecovered<T extends NotificationIntent, S extends Carrying<T>, F extends Found & Readonly<{ series: string }>>(state: S, picks: readonly Chosen<F>[], unit: UntoldUnit<S, T>,
  at: Readonly<{ recoveryId: string; now: number }>, make: (item: F, lost: boolean) => readonly T[],
  admit: (current: readonly T[], fresh: readonly T[], spared: (item: T) => boolean) => Readonly<{ intents: readonly T[]; admitted: readonly T[]; dropped: number }>,
  mark: (state: S, item: F) => S, covers: (series: string, item: F) => boolean = () => true): S {
  const tell = (from: S, item: F, drop: ((series: string) => boolean) | null): S | null => {
    const made = make(item, drop != null), fresh = drop == null ? made : renewed(made, from.intents, at.recoveryId, at.now);
    const notices = admit(from.intents, fresh, (other) => drop != null && outranks(other, String(fresh[0].payload.level)));
    if (notices.admitted.length === 0 || drop != null && (notices.dropped !== 0 || notices.admitted.length < fresh.length)) return null;
    const told = { ...mark(from, item), intents: notices.intents }, next = drop == null ? told : dropUntold(told, unit, drop);
    return unit.fits(next) ? next : null;
  };
  let next = state;
  for (const { raised } of picks) if (raised != null) next = tell(next, raised, null) ?? next;
  for (const { raised, lost } of picks) if (raised?.lost != null) next = tell(next, raised, (series) => raised === lost ? covers(series, raised) : series === raised.series) ?? next;
  for (const { raised, lost } of picks) if (lost != null && lost !== raised) next = tell(next, lost, (series) => covers(series, lost)) ?? next;
  return next;
}

export { admitCancels, adoptUpdates, chosen, dropEnded, dropUntold, fitPending, joins, markCancel, outranks, renewed, restoreUntold, ringUntold, tellRecovered };
export type { UntoldUnit };
