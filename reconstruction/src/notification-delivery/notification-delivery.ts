import type { ClockReading, DiagnosticDetails, NotificationIntent, NotificationResult } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAttempt, NotificationChannel, NotificationDeliveryState, NotificationDeliveryStep,
  NotificationDomain, NotificationLevel, NotificationPriorityGroup, NotificationSelection } from "../../contracts/p2-notification-delivery.types";

const channels = ["desktop", "sound"] as const;
const domains = ["weather", "volcano", "earthquake-eew", "tsunami"] as const;
const levels = ["info", "normal", "warning", "critical", "cancel"] as const;
const key = (intent: NotificationIntent) => JSON.stringify([intent.unit, intent.id]);
const same = (intent: NotificationIntent, attempt: NotificationAttempt) => intent.id === attempt.intentId
  && intent.unit === attempt.unit && intent.subject === attempt.subject && intent.operation === attempt.operation
  && intent.channel === attempt.channel;

function resolveSoundAsset(payload: NotificationIntent["payload"]): NotificationAttempt["soundAsset"] {
  if (!domains.some((value) => value === payload.domain) || !levels.some((value) => value === payload.level)) return null;
  return `reconstruction/assets/sounds/${payload.domain as NotificationDomain}-${payload.level as NotificationLevel}.wav`;
}

function group(intent: NotificationIntent): NotificationPriorityGroup {
  // P3-NL-AC11 (3): 群は owner が intent を作るときに決める（音の段から切り離す、H09）。
  return intent.priorityGroup;
}

const rank = { normalEew: 0, normalTsunamiEmergency: 1, other: 2 } as const;
// 試行の期限の長さ。P3-NL-AC06 (4): publisher は adapter を実際に呼ぶ時に同じ長さで期限を作り直す。
const ATTEMPT_TIMEOUT_MS: Readonly<Record<NotificationChannel, number>> = { sound: 10_000, desktop: 5_000 };
// P4-NQ-AC03: 同じ群の中では通常運用の最も重い通知を先に出す（訓練・試験は本番を追い越さない）。待ちが一杯の時に残す順（units/pending.ts）も同じ式を使う。
const heavy = (intent: NotificationIntent) => intent.operation === "normal" && intent.payload.level === "critical" ? 0 : 1;
function deliveryOrder(a: NotificationIntent, b: NotificationIntent): number {
  return rank[group(a)] - rank[group(b)] || heavy(a) - heavy(b) || a.expiresAt - b.expiresAt || a.createdAt - b.createdAt
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function expired(intent: NotificationIntent, state: NotificationDeliveryState, clock: ClockReading): boolean {
  return clock.wallTimeMs >= intent.expiresAt
    || clock.monotonicMs >= (state.deadlines[intent.channel][key(intent)]?.expiresAtMonotonicMs ?? Infinity);
}

function selectNotificationAttempt(state: NotificationDeliveryState, clock: ClockReading): NotificationSelection {
  const intents = state.intents.map((intent) => intent.disposition === "pending" && expired(intent, state, clock)
    ? { ...intent, disposition: "expired" as const } : intent);
  const nextChannels: Record<NotificationChannel, NotificationDeliveryState["channels"][NotificationChannel]> = { ...state.channels };
  const attempts: NotificationAttempt[] = [];
  const abortRequests: NotificationSelection["abortRequests"][number][] = [];
  const diagnostics: DiagnosticDetails[] = [];
  const counts = new Map<NotificationIntent["unit"], number>();
  for (let i = 0; i < intents.length; i++) if (state.intents[i].disposition === "pending" && intents[i].disposition === "expired")
    counts.set(intents[i].unit, (counts.get(intents[i].unit) ?? 0) + 1);
  for (const [unit, count] of counts) diagnostics.push({ level: "INFO", component: "notification-delivery", reason: "notificationExpired", unit, count });

  for (const channelName of channels) {
    const channel = nextChannels[channelName];
    // R34: TTL reclamation above still applies; no candidate scan or attempt on unavailable channels.
    if (channel.kind === "unavailable") continue;
    let best: NotificationIntent | null = null;
    for (const intent of intents) {
      const deadline = state.deadlines[channelName][key(intent)];
      if (intent.channel !== channelName || intent.disposition !== "pending" || deadline == null
        || clock.monotonicMs < deadline.retryAtMonotonicMs || intent.operation !== "normal" && channelName === "sound") continue;
      if (best == null || deliveryOrder(intent, best) < 0) best = intent;
    }
    if (channel.kind === "running") {
      const owner = intents.find((intent) => same(intent, channel.attempt));
      const cause = owner == null || owner.disposition === "superseded" ? "superseded"
        : owner.disposition === "expired" || expired(owner, state, clock) ? "expired"
          : clock.monotonicMs >= channel.attempt.timeoutAtMonotonicMs ? "timeout"
            : best != null && rank[group(best)] < rank[channel.attempt.priorityGroup] ? "higherPriority" : null;
      if (cause != null) {
        nextChannels[channelName] = { kind: "stopping", attempt: channel.attempt, cause,
          stopByMonotonicMs: clock.monotonicMs + 1_000 };
        abortRequests.push({ attemptId: channel.attempt.attemptId, cause });
      }
    } else if (channel.kind === "idle" && best != null) {
      const deadline = state.deadlines[channelName][key(best)]!;
      const soundAsset = channelName !== "sound" ? null : best.tone == null ? resolveSoundAsset(best.payload) : "reconstruction/assets/sounds/earthquake-eew-critical-final.wav"; // P4-EFS-AC01: 変わるのはファイルだけ（順番・mute は payload.level）。普通の音と同じ長さの警報の音
      if (channelName === "sound" && soundAsset == null) {
        diagnostics.push({ level: "WARN", component: "notification-delivery", reason: "notificationAttemptFailed", unit: best.unit });
        continue;
      }
      const attempt: NotificationAttempt = { attemptId: `${best.unit}:${best.id}:${best.attempts + 1}`,
        intentId: best.id, unit: best.unit, subject: best.subject, operation: best.operation, channel: channelName,
        priorityGroup: group(best), payload: best.payload, soundAsset,
        selectedAtMonotonicMs: clock.monotonicMs,
        timeoutAtMonotonicMs: Math.min(clock.monotonicMs + ATTEMPT_TIMEOUT_MS[channelName], deadline.expiresAtMonotonicMs),
        expiresAt: best.expiresAt };
      const index = intents.indexOf(best);
      intents[index] = { ...best, attempts: best.attempts + 1 };
      nextChannels[channelName] = { kind: "running", attempt };
      attempts.push(attempt);
    }
  }
  return { state: { ...state, intents, channels: nextChannels }, attempts, abortRequests, diagnostics };
}

function applyNotificationResult(state: NotificationDeliveryState, result: NotificationResult,
  clock: ClockReading): NotificationDeliveryStep {
  const channel = state.channels[result.channel];
  if (channel.kind !== "running" && channel.kind !== "stopping") return { state, diagnostics: [] };
  const attempt = channel.attempt;
  if (attempt.attemptId !== result.attemptId || attempt.intentId !== result.intentId || attempt.channel !== result.channel)
    return { state, diagnostics: [] };
  const index = state.intents.findIndex((intent) => same(intent, attempt));
  const intent = state.intents[index];
  const cause = channel.kind === "stopping" ? channel.cause : null;
  const isExpired = cause === "expired" || clock.wallTimeMs >= attempt.expiresAt
    || intent != null && expired(intent, state, clock);
  const timedOut = !isExpired && (cause === "timeout" || cause == null
    && (clock.monotonicMs >= attempt.timeoutAtMonotonicMs || result.kind === "timeout"));
  const failed = !isExpired && (timedOut || cause == null && result.kind === "failed");
  const stopped = result.kind !== "timeout" && result.kind !== "aborted" || result.stopped;
  const nextChannel = stopped ? { kind: "idle" as const } : { kind: "isolated" as const,
    attemptId: attempt.attemptId, sinceMonotonicMs: clock.monotonicMs, reason: "stopUnconfirmed" as const };
  const nextChannels = { ...state.channels, [result.channel]: nextChannel };
  let intents = state.intents;
  let deadlines = state.deadlines;
  const diagnostics: DiagnosticDetails[] = [];
  if (!stopped) diagnostics.push({ level: "ERROR", component: "notification-delivery", reason: "notificationAdapterIsolated", attemptId: attempt.attemptId });
  if (intent != null && intent.disposition === "pending") {
    let changed: NotificationIntent | null = null;
    const higherPriority = cause === "higherPriority" || cause == null && result.kind === "aborted" && result.reason === "higherPriority";
    // P3-NL-AC06 (2): 上位の群が止めた desktop は、出たか分からなくても元の期限の内で出し直す（二重より、出ないままを避ける）。
    // 待たずに順番へ戻す（待つと、一部を解除した続報が先に出て、解除済みの区域を含む前の通知が後から出る）。
    const preempted = stopped && higherPriority && intent.channel === "desktop" && result.kind !== "delivered";
    const delay = preempted ? 0 : Math.min(10_000, 1_000 * 2 ** Math.min(intent.attempts - 1, 4));
    const deadline = state.deadlines[result.channel][key(intent)];
    const retry = (expiresAtMonotonicMs = deadline?.expiresAtMonotonicMs) => {
      if (deadline != null && expiresAtMonotonicMs != null) deadlines = { ...state.deadlines, [result.channel]: { ...state.deadlines[result.channel],
        [key(intent)]: { retryAtMonotonicMs: result.completedAt.monotonicMs + delay, expiresAtMonotonicMs } } };
      return result.completedAt.wallTimeMs + delay;
    };
    // P3-NL-AC06 (2): 起動した後に結果の分からずに終わった sound（起動後の失敗・timeout・上位群の中断）は 1 回だけ鳴らし直す。
    const replayable = stopped && intent.channel === "sound" && !intent.replayed
      && (timedOut || higherPriority || cause == null && result.kind === "failed");
    if (isExpired) {
      changed = { ...intent, disposition: "expired" };
      diagnostics.push({ level: "INFO", component: "notification-delivery", reason: "notificationExpired", unit: intent.unit, count: 1 });
    } else if (channel.kind === "running" && result.kind === "delivered" && !timedOut)
      changed = { ...intent, disposition: "delivered" };
    else if (result.kind === "failed" && result.reason === "notStarted" || preempted)
      changed = { ...intent, lastAttempt: "failed", nextAttemptAt: retry() };
    else if (replayable) {
      // 期限は終わった時から元の長さを数え直し、作成から元の長さの 2 倍（monotonic は元の期限＋元の長さ）を上界にする。
      const length = intent.expiresAt - intent.createdAt;
      // 延ばした期限は整数にそろえる（小数の時計で桁が伸びると配送の更新の予約 deliveryGrowth を越える）。切り捨てで元の期限を下回るなら
      // 元の期限のまま（作成＋2 倍の長さの上界も越えない）。
      const extended = Math.min(Math.max(intent.expiresAt, result.completedAt.wallTimeMs + length), intent.createdAt + 2 * length);
      const expiresAt = extended === intent.expiresAt ? extended : Math.max(intent.expiresAt, Math.floor(extended));
      const monotonic = deadline == null ? undefined : Math.min(Math.max(deadline.expiresAtMonotonicMs,
        result.completedAt.monotonicMs + length), deadline.expiresAtMonotonicMs + length);
      changed = { ...intent, lastAttempt: "failed", replayed: true, expiresAt, nextAttemptAt: retry(monotonic) };
    } else {
      // 通知したか不明: 意味上まだ有効でも再試行しない（P3-NL-AC06 (2)）。publisher はこの診断で更新の lossReason を決める。
      changed = { ...intent, disposition: "expired" };
      diagnostics.push({ level: "INFO", component: "notification-delivery", reason: "notificationOutcomeUnknown", unit: intent.unit, count: 1 });
    }
    intents = state.intents.map((value, at) => at === index ? changed! : value);
  }
  if (failed) diagnostics.push({ level: "WARN",
    component: "notification-delivery", reason: "notificationAttemptFailed", attemptId: attempt.attemptId });
  return { state: { ...state, intents, channels: nextChannels, deadlines }, diagnostics };
}

export { ATTEMPT_TIMEOUT_MS, deliveryOrder, heavy, resolveSoundAsset, selectNotificationAttempt, applyNotificationResult };
