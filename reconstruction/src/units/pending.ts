import type { NoticeEvidence, NotificationIntent, NotificationIntentUpdate } from "../../contracts/p2-shared-runtime.types";
import { deliveryGrowth } from "../notification-delivery/delivery-growth";
import { deliveryOrder } from "../notification-delivery/notification-delivery";
import { applyIntentUpdate, updateEvidence } from "./notice-mark";

// P4-NOTICE-SHARE-001: 分野ごとに持つ通知の待ち（intents）の、分野によらない処理。無いと落とす順を 1 つ変えるのに 9 分野を同じに直す事になる。
// どの待ちを外すか・byte の数え方・通知の印の付け方は分野が持つ。

const PENDING_ITEMS = 128, PENDING_BYTES = 131_072;

// Q-NOTICE.capacity: superseded を外して fresh を足し、上限を越えれば A7 の選択順（deliveryOrder、P4-NQ-AC03 (3)）の後ろから外す。新しい intent が外れることもある（channel ごとに全採用か未採用）。
function fitPending<T extends NotificationIntent>(current: readonly T[], superseded: ReadonlySet<T>, fresh: readonly T[], bytes: (item: T) => number):
  Readonly<{ intents: readonly T[]; admitted: readonly T[]; dropped: number }> {
  // 置換も新しい intent も無ければ元の配列を返す（保存世代を進めない、P3-FINAL-AC01(5)）。
  if (superseded.size === 0 && fresh.length === 0) return { intents: current, admitted: [], dropped: 0 };
  const pool = [...current.filter((item) => !superseded.has(item)), ...fresh];
  const out = new Set<T>();
  // 予約は配送の更新で伸びうる byte（P3-INTENT-UPDATE-RESERVE-001、式は写さない）。
  let count = pool.length, size = 2 + Math.max(count - 1, 0) + pool.reduce((sum, item) => sum + bytes(item) + deliveryGrowth(item), 0);
  // 1 件だけで上限を越える物は、ほかを全部外しても入らないので先に外す（後にすると、重い 1 件のために軽い待ちが全部消える）。
  const alone = (item: T) => Number(2 + bytes(item) + deliveryGrowth(item) > PENDING_BYTES);
  if (count > PENDING_ITEMS || size > PENDING_BYTES)
    // P4-NQ-AC03 (3): 候補は待機中の物だけ（P0 仕様 §6.4）。出し始めた物を外すと、publisher が置き換えと読んで鳴っている音を止める。
    for (const item of pool.filter((item) => item.lastAttempt !== "started").sort((left, right) => alone(right) - alone(left) || deliveryOrder(right, left))) {
      if (count <= PENDING_ITEMS && size <= PENDING_BYTES) break;
      out.add(item);
      count--;
      size -= bytes(item) + 1 + deliveryGrowth(item);
    }
  const admitted = fresh.filter((item) => !out.has(item));
  // 新しい intent が容量で外れただけなら、既存の intent は変わらないので元の配列を返す（C9 の Q-C9-IMPL-AMEND(9)(e)）。
  if (superseded.size === 0 && admitted.length === 0 && out.size === fresh.length)
    return { intents: current, admitted: [], dropped: fresh.length };
  // P3-NL-AC05 (1)(2): 置換・退去した intent は外す（結果は系列の印に残り、終端記録の予算と回収は無い）。
  const intents = [...current.filter((item) => !superseded.has(item) && !out.has(item)), ...admitted];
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
