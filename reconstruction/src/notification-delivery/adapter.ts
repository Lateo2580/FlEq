import * as childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ClockReading, NotificationResult } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAbortRequest, NotificationAttempt, NotificationChannel, NotificationChannelState } from "../../contracts/p2-notification-delivery.types";

// P2-A10-AC12: without a base resolved once, a start outside the repo root loses the WAV and the probe reports sound unavailable.
// The nearest ancestor of this module holding reconstruction/assets works from both src/ and the compiled dist/ layout.
const repoRoot = (() => {
  for (let directory = __dirname; ; directory = dirname(directory)) {
    if (existsSync(join(directory, "reconstruction", "assets", "sounds"))) return directory;
    if (dirname(directory) === directory) return process.cwd();
  }
})();
function resolveRepoPath(path: string): string { return resolve(repoRoot, path); }

type StopObservation = Readonly<{ attemptId: string; stopped: boolean; completedAt: ClockReading }>;
type Active = {
  attempt: NotificationAttempt;
  child: childProcess.ChildProcess | null;
  cause: NotificationAbortRequest["cause"] | null;
  closed: boolean;
  noChild: boolean;
  stopObservation: StopObservation | null;
  waiters: ((observation: StopObservation) => void)[]; onLateStop?: (observation: StopObservation) => void;
  stop: (stopped: boolean, completedAt: ClockReading) => void;
};
const active: Record<NotificationChannel, Active | null> = { desktop: null, sound: null };

// P3-NW-D-HIDE: 3 番目は win32 の組だけが持つ spawn の option（darwin と linux の組は 2 つのまま）。
type Backend = readonly [executable: string, argv: readonly string[], options?: Readonly<{ windowsHide: true; env: NodeJS.ProcessEnv }>];

// P3-NW-AC01 (1): 試験が SystemRoot を替えるので platform と同じく呼ぶたびに読む。path.join は macOS で / を挟むので文字列で繋ぐ。
function powerShellPath(): string {
  return `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}
// P3-NW-D-TEXT: 題・本文・WAV は env で渡す（-Command の後ろの引数は script に繋がってコードになる）。script に二重引用符を書かない（Node が
// argv を引用符で包む）。P3-NW-D-HIDE: windowsHide が無いと親の console を共有し、Ctrl+C が子にも届いて音が途中で切れる。
function powerShell(script: string, values: Readonly<Record<string, string>>): Backend {
  return [powerShellPath(), ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, env: { ...process.env, ...values } }];
}
// P3-NW-AC01 (2)・AC02 (2) の固定の文字列（一字も変えない）。先頭の Stop は .NET の例外を exit 1 にする（AC03 (1)）。toast の audio を silent に
// するのは、Windows の既定の通知音と WAV が重ならないため（AC01 (5)）。送り主は Windows PowerShell の AppUserModelID（P3-NW-D-SENDER=A）。
const toastScript = "$ErrorActionPreference='Stop';"
  + "$m=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];"
  + "[void][Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime];"
  + "$x=$m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);$t=$x.GetElementsByTagName('text');"
  + "[void]$t.Item(0).AppendChild($x.CreateTextNode($env:FLEQ_NOTIFY_TITLE));[void]$t.Item(1).AppendChild($x.CreateTextNode($env:FLEQ_NOTIFY_BODY));"
  + "$a=$x.CreateElement('audio');$a.SetAttribute('silent','true');[void]$x.DocumentElement.AppendChild($a);"
  + "$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe')"
  + ".Show([Windows.UI.Notifications.ToastNotification]::new($x))";
const soundScript = "$ErrorActionPreference='Stop';(New-Object System.Media.SoundPlayer $env:FLEQ_NOTIFY_WAV).PlaySync()";

function commands(attempt: Pick<NotificationAttempt, "channel" | "payload"> & Readonly<{ soundAsset: string | null }>, probeWav?: string): readonly Backend[] { // P3-OSN-AC03 (1): soundNotice も同じ組を使う（資材は文字列で受ける）
  if (attempt.channel === "desktop") {
    const { title, body } = attempt.payload;
    if (typeof title !== "string" || typeof body !== "string" || title.length === 0 || body.length === 0)
      throw new RangeError("invalid desktop payload");
    if (process.platform === "darwin") return [["/usr/bin/osascript", ["-e", "on run argv", "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, body]]];
    if (process.platform === "linux") return [["/usr/bin/notify-send", ["--expire-time=10000", "--", title, body]]];
    if (process.platform === "win32") return [powerShell(toastScript, { FLEQ_NOTIFY_TITLE: title, FLEQ_NOTIFY_BODY: body })];
  } else {
    if (attempt.soundAsset == null) throw new RangeError("missing sound asset");
    const wav = resolveRepoPath(probeWav ?? attempt.soundAsset);
    if (process.platform === "darwin") return [["/usr/bin/afplay", [wav]]];
    if (process.platform === "linux") return [
      ["/usr/bin/ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", wav]],
      ["/usr/bin/paplay", [wav]], ["/usr/bin/aplay", ["-q", wav]],
    ];
    if (process.platform === "win32") return [powerShell(soundScript, { FLEQ_NOTIFY_WAV: wav })];
  }
  throw new RangeError("unsupported notification backend");
}

// P3-NL-D-SOUND-BACKEND=B: 音の backend の列の位置。composition root が run の中だけで 1 つ持ち、probe と各試行に渡す。試行は index から
// 始め、起動した backend を書き、起動した後に失敗したか時間内に終わらなかったら次へ進める（列の最後の次は先頭）。desktop は使わない。
type SoundBackend = { index: number };

function runAttempt(attempt: NotificationAttempt, clock: () => ClockReading, probeWav?: string, soundBackend?: SoundBackend): Promise<NotificationResult> {
  if (active[attempt.channel] != null) throw new Error("notification channel occupied");
  let resolveResult!: (result: NotificationResult) => void;
  const terminal = new Promise<NotificationResult>((resolvePromise) => { resolveResult = resolvePromise; });
  let settled = false;
  const base = (completedAt: ClockReading) => ({ attemptId: attempt.attemptId, intentId: attempt.intentId,
    channel: attempt.channel, completedAt });
  const finish = (result: NotificationResult) => {
    if (settled) return;
    settled = true;
    if (result.kind !== "timeout" && result.kind !== "aborted" || result.stopped) active[attempt.channel] = null;
    resolveResult(result);
  };
  const context: Active = { attempt, child: null, cause: null, closed: false, noChild: true,
    stopObservation: null, waiters: [], stop: (stopped, completedAt) => {
      if (context.stopObservation != null || context.cause == null) return;
      context.stopObservation = { attemptId: attempt.attemptId, stopped, completedAt };
      finish(context.cause === "timeout" ? { ...base(completedAt), kind: "timeout", stopped }
        : { ...base(completedAt), kind: "aborted", reason: context.cause, stopped });
      for (const waiter of context.waiters.splice(0)) waiter(context.stopObservation);
    } };
  active[attempt.channel] = context;
  let backends: ReturnType<typeof commands>;
  // P3-NL-AC06 (2): 列を組めなかった試行は外へ何も出していない。
  try { backends = commands(attempt, probeWav); }
  catch { finish({ ...base(clock()), kind: "failed", reason: "notStarted" }); return terminal; }
  const sound = attempt.channel === "sound" ? soundBackend : undefined;
  const first = sound == null ? 0 : sound.index % backends.length;
  // 起動した後の失敗と timeout は、その backend の次から始めさせる（上位群・期限・置換・停止の中断では backend は悪くないので進めない）。
  const advance = (index: number) => { if (sound != null) sound.index = (index + 1) % backends.length; };
  const stop = context.stop;
  let launched: number | null = null, ran = false; // ran: この試行で process を 1 つでも生成できた
  // P4-NC-AC03: 確かめは起動した後の失敗でも次の道具へ進むので、残りが起動できずに終わっても、1 つでも起動していれば notStarted と返さない。
  const notStarted = () => ran ? "adapterRejected" as const : "notStarted" as const;
  context.stop = (stopped, completedAt) => {
    if (context.stopObservation == null && context.cause === "timeout" && launched != null) advance(launched);
    stop(stopped, completedAt);
  };

  // offset は列の先頭（first）から数えた位置。列を 1 周したら終える。
  const launch = (offset: number) => {
    if (settled || context.cause != null) return;
    const index = (first + offset) % backends.length;
    const next = () => offset + 1 < backends.length;
    // 止める理由は A1 が持つ。プロセスを起動していなければ試行は始まっていない（P3-NL-AC06 (2)）。結果の採用は TTL（A1 の表だけが知る
    // monotonic の TTL を含む）を先に当てる。
    const adapterCalledAt = clock();
    if (adapterCalledAt.wallTimeMs >= attempt.expiresAt || adapterCalledAt.monotonicMs >= attempt.timeoutAtMonotonicMs) {
      // 確かめでは、試していない道具が残るので「起動できない」とは返さない（P4-NC-AC03）。
      finish({ ...base(adapterCalledAt), kind: "failed", reason: probeWav == null ? "notStarted" : "adapterRejected" });
      return;
    }
    const [executable, argv, options] = backends[index];
    context.child = null;
    context.closed = false;
    context.noChild = true;
    let child: childProcess.ChildProcess;
    try { child = childProcess.spawn(executable, [...argv], { ...options, shell: false, stdio: "ignore" }); }
    catch {
      // spawn の同期の失敗は子が無いことの証拠で、close は来ない。
      if (next()) launch(offset + 1);
      else finish({ ...base(clock()), kind: "failed", reason: notStarted() });
      return;
    }
    context.child = child;
    context.noChild = false;
    launched = index;
    ran ||= child.pid != null;
    if (sound != null) sound.index = index;
    let errored = false;
    child.once("error", () => {
      errored = true;
      context.noChild = child.pid == null;
      // これは停止の証拠だけ。次の backend へ進むのは、この handle の本当の close を待ってから。
      if (context.noChild && context.cause != null) context.stop(true, clock());
    });
    child.once("close", (code: number | null) => {
      const completedAt = clock();
      context.closed = true;
      if (settled) { if (context.stopObservation?.stopped === false && active[attempt.channel] === context) { active[attempt.channel] = null; context.onLateStop?.({ attemptId: attempt.attemptId, stopped: true, completedAt }); } return; } // P3-NFR-AC01 (1): 遅い close は停止の証拠で、二件目の結果にしない
      if (context.cause != null) { context.stop(true, completedAt); return; }
      if (!errored && code === 0) { finish({ ...base(completedAt), kind: "delivered" }); return; }
      // P3-NL-AC06 (3): 次の backend へ進むのは、プロセスを生成できなかった（pid の無い error）ときだけ。起動した後の失敗は
      // 結果の分からない終わりで返す。probe は無音なので、前の close を確かめた後なら起動した後の失敗でも次を試す。
      const started = !(errored && child.pid == null);
      if (started) advance(index); // 確かめでも先に進める。次の道具を期限切れで試さずに終わると、失敗した道具が先頭に残る（P4-NC-AC03）
      if (next() && (!started || probeWav != null)) { launch(offset + 1); return; }
      finish({ ...base(completedAt), kind: "failed", reason: !started ? notStarted() : errored ? "adapterError" : "adapterRejected" });
    });
  };
  launch(0);
  // 止める理由と絶対の停止の期限は A1 の期限の入力が作る。run は中断の要求を自分では作らない。
  return terminal;
}

function runNotificationAttempt(attempt: NotificationAttempt, clock: () => ClockReading, soundBackend?: SoundBackend): Promise<NotificationResult> {
  return runAttempt(attempt, clock, undefined, soundBackend);
}

function abortNotificationAttempt(request: NotificationAbortRequest, stopByMonotonicMs: number,
  clock: () => ClockReading, onLateStop?: (observation: StopObservation) => void): Promise<StopObservation> {
  const { attemptId } = request;
  const context = active.desktop?.attempt.attemptId === attemptId ? active.desktop
    : active.sound?.attempt.attemptId === attemptId ? active.sound : null;
  if (context == null) return Promise.resolve({ attemptId, stopped: true, completedAt: clock() });
  if (context.stopObservation != null) return Promise.resolve(context.stopObservation);
  const firstRequest = context.cause == null;
  context.cause ??= request.cause; context.onLateStop ??= onLateStop;
  const kill = (signal: "SIGTERM" | "SIGKILL") => { try { context.child?.kill(signal); } catch { /* A failed kill is not stop evidence. */ } };
  const stopped = new Promise<StopObservation>((resolveStop) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    context.waiters.push((observation) => { clearTimeout(timer); resolveStop(observation); });
    const waitUntilDeadline = () => {
      const now = clock();
      const remaining = stopByMonotonicMs - now.monotonicMs;
      if (context.closed || context.noChild) context.stop(true, now);
      else if (remaining <= 0) { kill("SIGKILL"); context.stop(false, now); } // P4-NC-AC04: 送っても停止の証拠にはしない。出口は後の close で戻る
      else timer = setTimeout(waitUntilDeadline, remaining);
    };
    if (firstRequest) kill("SIGTERM");
    if (context.stopObservation == null) waitUntilDeadline();
  });
  return stopped;
}

// R34: startup calls once; missing desktop must not become a per-intent spawn/retry loop.
function probeDesktopBackend(): Extract<NotificationChannelState, { kind: "idle" | "unavailable" }> {
  const executable = process.platform === "win32" ? powerShellPath() : process.platform === "darwin" ? "/usr/bin/osascript"
    : process.platform === "linux" ? "/usr/bin/notify-send" : null;
  return executable != null && existsSync(executable) ? { kind: "idle" }
    : { kind: "unavailable", reason: "backendMissing" };
}

// AC06: 無音の WAV は呼ぶ側が os.tmpdir() に持つ。probe は配送と同じ有限の player と close の経路を使う。
// P3-NL-D-SOUND-BACKEND=B: soundBackend には鳴った backend の位置が残る（delivery はそこから始める）。
async function probeSoundBackend(silentWavPath: string, clock: () => ClockReading, soundBackend?: SoundBackend,
  onLateStop?: (observation: StopObservation) => void): Promise<NotificationResult> {
  const start = clock();
  const attempt: NotificationAttempt = { attemptId: "sound-probe", intentId: "sound-probe", unit: "U-W",
    subject: "sound-probe", operation: "normal", channel: "sound", priorityGroup: "other",
    payload: { domain: "weather", level: "info" }, soundAsset: "reconstruction/assets/sounds/weather-info.wav",
    selectedAtMonotonicMs: start.monotonicMs, timeoutAtMonotonicMs: start.monotonicMs + 5_000,
    expiresAt: start.wallTimeMs + 5_000 };
  const run = runAttempt(attempt, clock, silentWavPath, soundBackend);
  // probe には業務の owner が無いので、自分の期限で止まった player も終わらせる。
  const timer = setTimeout(() => {
    const now = clock();
    void abortNotificationAttempt({ attemptId: attempt.attemptId, cause: "timeout" }, now.monotonicMs + 1_000, clock, onLateStop);
  }, Math.max(0, attempt.timeoutAtMonotonicMs - clock().monotonicMs));
  try { return await run; } finally { clearTimeout(timer); }
}

export { runNotificationAttempt, abortNotificationAttempt, probeDesktopBackend, probeSoundBackend, resolveRepoPath, desktopNotice };
export type { SoundBackend, StopObservation };

// P3-TO-D-CONN-NOTIFY-PATH: 回線の切断の通知（端末の出力の側、C19）。intent・保存・通知の門を通らず、音は付けない。
// 起動と終わりを待たない（10 秒で止める）。backend の無い環境と起動の失敗は何もしない（R34 と同じく再試行しない）。
function desktopNotice(title: string, body: string): Promise<void> {
  const command: Backend | null = process.platform === "darwin" ? ["/usr/bin/osascript", ["-e", "on run argv", "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, body]]
    : process.platform === "linux" ? ["/usr/bin/notify-send", ["--expire-time=10000", "--", title, body]]
    : process.platform === "win32" ? powerShell(toastScript, { FLEQ_NOTIFY_TITLE: title, FLEQ_NOTIFY_BODY: body }) : null;
  if (command == null || !existsSync(command[0])) return Promise.resolve();
  return new Promise((done) => {
    try { childProcess.execFile(command[0], command[1], { ...command[2], timeout: 10_000 }, () => done()).unref(); } catch { done(); }
  });
}
// P3-OSN-D-SOUND-PATH=A・AC03: 止まった owner の代わりに音を 1 回だけ鳴らす。A7 の試行・active・backend の位置に触れず子は追わない。組は試行と同じ順に試し、起動できなかった（無い・spawn の例外・pid の無い子の error、P3-NL-AC06 (3) と同じ見分け）ときだけ次へ（起動した後の失敗で進むと 2 回鳴りうる）。
function soundNotice(asset: string): Promise<void> {
  let backends: readonly Backend[];
  try { backends = commands({ channel: "sound", payload: { domain: "weather", level: "warning" }, soundAsset: asset }); } catch { return Promise.resolve(); }
  return new Promise((done) => {
    const launch = (index: number): void => {
      if (index >= backends.length) { done(); return; }
      const [file, argv, options] = backends[index];
      if (!existsSync(file)) { launch(index + 1); return; }
      try {
        const child = childProcess.execFile(file, argv, { ...options, timeout: 10_000 }, (error) => { if (error != null && child.pid == null) launch(index + 1); else done(); });
        child.unref();
      } catch { launch(index + 1); }
    };
    launch(0);
  });
}
// 末尾の 228 行の export を変えないため、足した口はここで出す（P3-OSN-AC03）。
export { soundNotice };
