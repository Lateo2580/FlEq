import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import type { ClockReading, UnitId } from "../../contracts/p2-shared-runtime.types";
import type { LegacyNotifyCategory, MuteRule, NotificationGate, NotificationGateVerdict } from "../../contracts/p3-cli-repl.types";

// P3-CLI-AC13: notify・sound・mute を効かせる通知の門（P3-CLI-D-O2-GATE）と、試行から旧築の 18 分野を引く表（P3-CLI-D-O2-CATEGORY）。

// CLI が持つ通知の設定。REPL が書き換え、門はその場で読む（REPL の変更は次の試行から効く）。
type NotificationSettings = {
  // 欄の無い分野は既定（AC13 (2)）。REPL で変えた分野と、設定ファイルから読んだ分野だけを持つ。
  notify: Partial<Record<import("../../contracts/p3-cli-repl.types").NotifyCategory, boolean>>;
  sound: boolean;
  // 実行中の終わりは monotonic（null は mute off まで）、until は保存する wall の時刻（P3-CLI-D-O2-MUTE-PERSIST=B）。rules が空なら完全 mute。dmdataUntil は設定から戻した mute だけが持つ（この起動で打った mute は計り直さない、P4-CM-AC02 (3)）。
  mute: Readonly<{ endsAtMonotonicMs: number | null; until: number | null; dmdataUntil?: number; rules: readonly MuteRule[] }> | null;
  // 起動から REPL で通知の設定を変えた回数（P3-CLI-D-O2-SETTINGS-VERSION）。
  version: number; dmdataTime?: DmdataTime; // dmdataTime: この起動で覚えている dmdata の時刻 1 つ（P4-CM-AC03 (5)）
};

// unit で決まる分野。U-F は intent を作らない（P3-WN-D-UF=A）ので weatherWarningTimeseries の switch は何も止めない。
const UNIT_CATEGORIES: ReadonlyMap<UnitId, LegacyNotifyCategory> = new Map<UnitId, LegacyNotifyCategory>([
  ["U-E", "eew"], ["U-T", "tsunami"], ["U-N", "nankaiTrough"], ["U-V", "volcano"], ["U-L", "weather"], ["U-R", "floodForecast"],
  ["U-W", "weather"], ["U-F", "weatherWarningTimeseries"],
]);
// subject（<operation>/<family など>/…）の 2 つ目で決まる分野。書式は各 domain が組む（AC13 (1) の evidenceRefs）。
const SUBJECT_CATEGORIES: ReadonlyMap<UnitId, ReadonlyMap<string, LegacyNotifyCategory>> = new Map<UnitId, ReadonlyMap<string, LegacyNotifyCategory>>([
  ["U-Q", new Map<string, LegacyNotifyCategory>([["VXSE62", "lgObservation"], ["VXSE51", "earthquake"], ["VXSE52", "earthquake"], ["VXSE53", "earthquake"],
    ["VXSE61", "earthquake"], ["capacityRejected", "earthquake"]])],
  ["U-M", new Map<string, LegacyNotifyCategory>([["tornado", "tornado"], ["VPAW51", "earlyWeather"], ["VPFT50", "heatAlert"], ["VXSE56", "seismicText"],
    ["VXSE60", "seismicText"], ["VZSE40", "seismicText"], ["VPZI50", "climateInfo"], ["VPCI50", "climateInfo"], ["VPZJ51", "weatherExplanation"],
    ["VPCJ51", "weatherExplanation"], ["VPFJ51", "weatherExplanation"], ["VMCJ53", "weatherExplanation"], ["VMCJ54", "weatherExplanation"],
    ["VMCJ55", "weatherExplanation"]])],
  ["U-Y", new Map<string, LegacyNotifyCategory>([["typhoonAnalysis", "typhoonAnalysis"], ["typhoonProbability", "typhoonProbability"]])],
  ["U-B", new Map<string, LegacyNotifyCategory>([["VPBS50", "briefing"], ["VPOA50", "weather"]])],
]);
// 欄の無い分野で on のもの。weather は C20 の配送から on（P3-CLI-D-O2-WEATHER-NOW=B、P3-WN-AC10）、floodForecast は P4-NTS-AC07 (1) から on。残りの 9 分野は off。
const ON_BY_DEFAULT: ReadonlySet<LegacyNotifyCategory> = new Set<LegacyNotifyCategory>([
  "eew", "earthquake", "tsunami", "seismicText", "nankaiTrough", "lgObservation", "volcano", "weather", "floodForecast",
]);
const LEVEL_RANK: Readonly<Record<MuteRule["level"], number>> = { normal: 1, warning: 2, critical: 3 };

/** 試行の分野。表に無い unit・2 つ目は null（分野の on/off で止めず、mute の条件にも当たらない）。 */
function categoryOf(attempt: Pick<NotificationAttempt, "unit" | "subject">): LegacyNotifyCategory | null {
  const [, family = "", series = ""] = attempt.subject.split("/", 3);
  // P3-WN-D-RECORD-RAIN-CATEGORY=A: 記録的短時間大雨情報の対応報（EventID が K の VPBS50）は VPOA50 と同じ weather。
  if (attempt.unit === "U-B" && family === "VPBS50" && series.startsWith("K")) return "weather";
  return UNIT_CATEGORIES.get(attempt.unit) ?? SUBJECT_CATEGORIES.get(attempt.unit)?.get(family) ?? null;
}

const notifyEnabled = (settings: Readonly<NotificationSettings>, category: keyof NotificationSettings["notify"]): boolean => // connection は既定 on（P3-CLI-D-O3-CONN）
  settings.notify[category] ?? (category === "connection" || ON_BY_DEFAULT.has(category));

const muteActive = (settings: Readonly<NotificationSettings>, monotonicMs: number): boolean =>
  settings.mute != null && (settings.mute.endsAtMonotonicMs == null || monotonicMs < settings.mute.endsAtMonotonicMs);

/** 門は試行 1 つに表の引き 1 回と条件の走査 1 回（P3-CLI-RES-04）。順は sound → 分野 → mute（AC13 (3)）。 */
function createNotificationGate(settings: Readonly<NotificationSettings>, clock: () => ClockReading): NotificationGate {
  return (attempt): NotificationGateVerdict => {
    const stop = (stage: "sound" | "category" | "mute"): NotificationGateVerdict => ({ allow: false, stage, settingsVersion: settings.version });
    if (attempt.channel === "sound" && !settings.sound) return stop("sound");
    const category = categoryOf(attempt);
    // P3-CLI-D-O2-CRITICAL=A: 分野を切った通知は critical でも止める。
    if (category != null && !notifyEnabled(settings, category)) return stop("category");
    const mute = settings.mute;
    if (mute != null && muteActive(settings, clock().monotonicMs)) {
      const level = attempt.payload.level;
      // info・cancel・5 つの外の段はどの条件にも当たらない（取消も黙る、Q-CLI-O2-AUTHOR-3 の問い 2=A）。
      const rank = level === "normal" || level === "warning" || level === "critical" ? LEVEL_RANK[level] : 0;
      if (category == null || rank === 0 || !mute.rules.some((rule) => rule.category === category && rank >= LEVEL_RANK[rule.level])) return stop("mute");
    }
    return { allow: true };
  };
}

// dmdata の時刻と、それを求める要求を送る直前の手元の読み。
type DmdataTime = Readonly<{ serverMs: number; asked: ClockReading }>;
// 前の時刻を残してよい、手元の時計と単調な時計の進みの差（休止・時計の直しの見分け）。host.ts の CLOCK_PAUSE_MS と同じ値。
const HELD_TIME_DRIFT_MS = 1_000;

/** 覚えた時刻から数えた「今」。要求の直前から数えるので答えが遅れても本当の今より前にならない。1 秒は Date が秒までの切り捨てである分（P4-CM-AC03 (2)）。 */
const dmdataNowMs = ({ serverMs, asked }: DmdataTime, monotonicMs: number): number => serverMs + (monotonicMs - asked.monotonicMs) + 1_000;

/** dmdata の時刻を受けるたびに、設定から戻した mute の終わりを早い方へだけ計り直し（P4-CM-AC01 (2)・AC02 (1)）、覚える時刻を決める（AC03 (5)）。 */
function receiveDmdataTime(settings: NotificationSettings, asked: ClockReading, received: ClockReading, serverMs: number): void {
  const { mute, dmdataTime: held } = settings, next: DmdataTime = { serverMs, asked };
  if (mute?.dmdataUntil != null && mute.endsAtMonotonicMs != null)
    settings.mute = { ...mute, endsAtMonotonicMs: Math.min(mute.endsAtMonotonicMs, received.monotonicMs + (mute.dmdataUntil - serverMs)) };
  if (held != null) {
    const heldNowMs = dmdataNowMs(held, received.monotonicMs);
    const driftMs = (received.wallTimeMs - held.asked.wallTimeMs) - (received.monotonicMs - held.asked.monotonicMs);
    // 先に得た速い答えを遅い答えに替えると、次に打つ mute の終わりが後ろへずれる。
    if (heldNowMs >= serverMs && heldNowMs <= dmdataNowMs(next, received.monotonicMs) && Math.abs(driftMs) <= HELD_TIME_DRIFT_MS) return;
  }
  settings.dmdataTime = next;
}

export { categoryOf, createNotificationGate, dmdataNowMs, muteActive, notifyEnabled, receiveDmdataTime };
export type { NotificationSettings };
