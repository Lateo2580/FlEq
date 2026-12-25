import type { NoticeEvidence, NotificationIntent, NotificationIntentUpdate } from "../../contracts/p2-shared-runtime.types";
import { deliveryGrowth } from "../notification-delivery/delivery-growth";
import { deliveryOrder, heavy } from "../notification-delivery/notification-delivery";
import { applyIntentUpdate, updateEvidence } from "./notice-mark";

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
  return { intents, raised, step: {
    decisions: adopted.map((item) => ({ subject: item.subject, operation: item.operation, decision: "changed" as const, reason: null,
      change: "deliveryOnly" as const, currentEstablished: null })),
    intents: adopted.filter((item) => item.disposition === "pending"),
    outcomes: adopted.map((item) => ({ kind: "accepted" as const, change: "deliveryOnly" as const, subjects: [{ subject: item.subject,
      operation: item.operation, informationType: item.source.infoTypeRaw, transition: item.disposition, severity: null,
      source: item.source, facts: { intentId: item.id, channel: item.channel }, changedFields: ["intents"] }] })) } };
}

export { adoptUpdates, fitPending };
