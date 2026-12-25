import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import * as childProcess from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, promises as fs, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotificationResult } from "../../contracts/p2-shared-runtime.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import * as rootAdapter from "../../src/notification-delivery/adapter";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { harnessedRoot, seeded, startHarness, submit } from "../execution-split/owner-harness";
import { at, calls, eewEnvelope, notice } from "./delivery-fixture";
import type { NotificationAbortRequest, NotificationAttempt } from "../../contracts/p2-notification-delivery.types";

vi.mock("node:child_process", () => ({ spawn: vi.fn(), execFile: vi.fn() }));
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const child = (pid: number | undefined = 12345) => Object.assign(new EventEmitter(), { pid, kill: vi.fn(() => true) }) as unknown as ChildProcess;
const attempt: NotificationAttempt = { attemptId: "one", intentId: "one", unit: "U-W", subject: "one",
  operation: "normal", channel: "desktop", priorityGroup: "other", payload: { title: "-title", body: "\"body\"\n$(unchanged)" },
  soundAsset: null, selectedAtMonotonicMs: 0, timeoutAtMonotonicMs: 5_000, expiresAt: 15_000 };

it("T02 regression: kill and exit alone do not confirm stop; late close cannot deliver or allow overlap", async () => {
  const { abortNotificationAttempt, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  const handle = child();
  vi.mocked(childProcess.spawn).mockReturnValue(handle);
  let now = { wallTimeMs: 0, monotonicMs: 0 };
  const clock = () => now;
  // TEST-PATH (2) decides selection, abort and isolation; the real adapter runs here by hand (its timers are fake).
  vi.useRealTimers();
  const directory = mkdtempSync(join(tmpdir(), "fleq-a7-adapter-"));
  const seeds = seeded(calls.units);
  const started: NotificationAttempt[] = [];
  const aborts: NotificationAbortRequest[] = [];
  let settleRun!: (result: NotificationResult) => void;
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
    legacyStateDirectory: join(directory, "legacy"), diagnosticDirectory: join(directory, "diagnostics") }, linkedUnitCodecs, {
    clock, runtimeCalls: { ...calls, units: seeds.units },
    notificationAdapter: { run: (value) => { started.push(value); return new Promise((resolve) => { settleRun = resolve; }); },
      abort: async (request) => { aborts.push(request); return {}; } } });
  try {
    await startHarness(h, "a7", now);
    await seeds.weather(h, { ...h.unit("U-W"), intents: [notice("one", "desktop", 0)] });
    const active = started[0];
    vi.useFakeTimers();
    const run = runNotificationAttempt(active, clock);
    vi.useRealTimers();
    await seeds.weather(h, { ...h.unit("U-W"), intents: [] });
    expect(aborts).toEqual([{ attemptId: active.attemptId, cause: "superseded" }]);
    vi.useFakeTimers();
    const stop = abortNotificationAttempt(aborts[0], 1_000, clock);
    expect(handle.kill).toHaveBeenCalledWith("SIGTERM");
    handle.emit("exit", 0);
    now = { wallTimeMs: 100, monotonicMs: 1_000 };
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await stop).toEqual({ attemptId: active.attemptId, stopped: false, completedAt: now });
    expect(await run).toMatchObject({ kind: "aborted", reason: "superseded", stopped: false });
    expect(() => runNotificationAttempt({ ...attempt, attemptId: "two" }, clock)).toThrow("notification channel occupied");
    vi.useRealTimers();
    settleRun(await run);
    await h.settle();
    expect(h.root.state.notificationChannels.desktop.kind).toBe("isolated");
    handle.emit("close", 0);
    expect(await run).toMatchObject({ kind: "aborted", reason: "superseded", stopped: false });
    // The isolated channel takes no new attempt; the successor stays pending (a late success has no run to arrive by).
    await seeds.weather(h, { ...h.unit("U-W"), intents: [notice("two", "desktop", now.wallTimeMs)] });
    expect(h.root.state.notificationChannels.desktop.kind).toBe("isolated");
    expect(started).toHaveLength(1);
    expect(h.unit("U-W").intents[0].disposition).toBe("pending");
    await h.root.diagnostics.flush();
  } finally {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("T02 regression #2 / R31: argv remains literal and completion samples the actual wall clock", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const { runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  const handle = child();
  vi.mocked(childProcess.spawn).mockReturnValue(handle);
  let now = { wallTimeMs: 0, monotonicMs: 0 };
  const run = runNotificationAttempt(attempt, () => now);
  expect(childProcess.spawn).toHaveBeenCalledWith("/usr/bin/osascript", ["-e", "on run argv", "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--",
    attempt.payload.title, attempt.payload.body], { shell: false, stdio: "ignore" });
  now = { wallTimeMs: 20_000, monotonicMs: 1 };
  handle.emit("close", 0);
  expect(await run).toMatchObject({ kind: "delivered", completedAt: now });
});

// P4-NC-T08 契約境界（P4-NC-AC07 (1)）: デスクトップ通知と回線の切断の通知は、macOS と Linux のどちらでも同じ道具と引数で起こす。
// 試験の機械に道具が無くても切断の通知が起きるよう、existsSync だけを差し替える。
it("P4-NC-T08 contractBoundary / AC07 (1): the desktop attempt and desktopNotice start the same backend on macOS and Linux", async () => {
  const platform = vi.spyOn(process, "platform", "get");
  vi.doMock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return { ...actual, existsSync: (path: string) => path === "/usr/bin/osascript" || path === "/usr/bin/notify-send" || actual.existsSync(path) };
  });
  try {
    const { desktopNotice, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
    const title = "-title", body = "\"body\"\n$(unchanged)", now = { wallTimeMs: 0, monotonicMs: 0 };
    for (const [os, file, argv] of [
      ["darwin", "/usr/bin/osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, body]],
      ["linux", "/usr/bin/notify-send", ["--expire-time=10000", "--", title, body]]] as const) {
      platform.mockReturnValue(os);
      const handle = child();
      const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValue(handle);
      const execFile = vi.mocked(childProcess.execFile).mockReset().mockReturnValue(Object.assign(child(), { unref: vi.fn() }));
      const run = runNotificationAttempt({ ...attempt, attemptId: os, payload: { title, body } }, () => now);
      handle.emit("close", 0);
      expect(await run).toMatchObject({ kind: "delivered" });
      const sent = desktopNotice(title, body);
      execFile.mock.calls[0]?.[3]?.(null, "", "");
      await sent;
      expect([spawn.mock.calls, execFile.mock.calls.map((call) => call.slice(0, 3))])
        .toEqual([[[file, argv, { shell: false, stdio: "ignore" }]], [[file, argv, { timeout: 10_000 }]]]);
    }
  } finally { vi.doUnmock("node:fs"); }
});

it("T02 regression #4: fallback waits for close, survives synchronous spawn failure, and obeys the original deadline", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const { runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  const first = child(); Object.defineProperty(first, "pid", { value: undefined });
  const last = child();
  const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValueOnce(first)
    .mockImplementationOnce(() => { throw new Error("ENOENT"); }).mockReturnValueOnce(last);
  let now = { wallTimeMs: 0, monotonicMs: 0 };
  const sound = { ...attempt, channel: "sound" as const, soundAsset: "reconstruction/assets/sounds/weather-info.wav" as const };
  const run = runNotificationAttempt(sound, () => now);
  first.emit("error", new Error("ENOENT"));
  expect(spawn).toHaveBeenCalledTimes(1);
  first.emit("close", null);
  expect(spawn.mock.calls.map(([exe]) => exe)).toEqual(["/usr/bin/ffplay", "/usr/bin/paplay", "/usr/bin/aplay"]);
  last.emit("close", 0);
  expect(await run).toMatchObject({ kind: "delivered", attemptId: "one" });
  const atDeadline = child(); spawn.mockReset().mockReturnValue(atDeadline);
  const expired = runNotificationAttempt({ ...sound, attemptId: "deadline" }, () => now);
  now = { wallTimeMs: 1, monotonicMs: 5_000 };
  atDeadline.emit("close", 1);
  expect(spawn).toHaveBeenCalledTimes(1);
  // P3-NL-AC06 (3): 起動した後の失敗は次の backend へ進まず、結果の分からない終わり（adapterRejected）で返す。
  expect(await expired).toMatchObject({ kind: "failed", reason: "adapterRejected", attemptId: "deadline" });
});

// P3-NL-T08（P3-NL-AC06 (2)(3)、P3-NL-D-SOUND-BACKEND=B）: 起動しなかった試行は notStarted、起動した後の失敗は次の backend へ進まない。
// probe は無音なので起動した後の失敗の次を試し、鳴った backend の位置を残す。起動した後に失敗した試行の次は列の次の backend から始まる。
it("P3-NL-T08 contractBoundary / AC06: notStarted, no fallback after a launch, probe fallback and the sound backend position", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const { abortNotificationAttempt, probeSoundBackend, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  const now = { wallTimeMs: 0, monotonicMs: 0 };
  const sound = { ...attempt, channel: "sound" as const, soundAsset: "reconstruction/assets/sounds/weather-info.wav" as const };
  const spawn = vi.mocked(childProcess.spawn).mockReset().mockImplementation(() => { throw new Error("ENOENT"); });
  expect(await runNotificationAttempt(sound, () => now)).toMatchObject({ kind: "failed", reason: "notStarted" });
  spawn.mockReset();
  expect(await runNotificationAttempt({ ...sound, attemptId: "late", timeoutAtMonotonicMs: 0 }, () => now))
    .toMatchObject({ kind: "failed", reason: "notStarted" });
  expect(spawn).not.toHaveBeenCalled();
  const backend = { index: 0 };
  const first = child(), second = child();
  spawn.mockReset().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const probe = probeSoundBackend("silent.wav", () => now, backend);
  await vi.advanceTimersByTimeAsync(1_000); // P4-NC-T08: 確かめの期限は 5 秒で、1 秒では止めない
  expect(first.kill).not.toHaveBeenCalled();
  first.emit("close", 1);
  second.emit("close", 0);
  expect([await probe, backend.index]).toMatchObject([{ kind: "delivered" }, 1]);
  const launched = child();
  spawn.mockReset().mockReturnValue(launched);
  const run = runNotificationAttempt({ ...sound, attemptId: "b" }, () => now, backend);
  launched.emit("close", 1);
  expect(await run).toMatchObject({ kind: "failed", reason: "adapterRejected" });
  expect([spawn.mock.calls.map(([exe]) => exe), backend.index]).toEqual([["/usr/bin/paplay"], 2]);
  const last = child();
  spawn.mockReset().mockReturnValue(last);
  const wrap = runNotificationAttempt({ ...sound, attemptId: "c" }, () => now, backend);
  last.emit("close", 1);
  await wrap;
  expect([spawn.mock.calls.map(([exe]) => exe), backend.index]).toEqual([["/usr/bin/aplay"], 0]);
  // P4-NC-T08（P4-NC-AC07 (1)）: 音を止める合図は音の道具へ 1 回だけ届き、時間切れの後の試行は次の道具から始まる。
  const cut = child(), after = child();
  spawn.mockReset().mockReturnValueOnce(cut).mockReturnValueOnce(after);
  const timedOut = runNotificationAttempt({ ...sound, attemptId: "d" }, () => now, backend);
  const stop = abortNotificationAttempt({ attemptId: "d", cause: "timeout" }, 1_000, () => now);
  expect(cut.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  cut.emit("close", null);
  expect([await timedOut, await stop]).toMatchObject([{ kind: "timeout", stopped: true }, { stopped: true }]);
  const resumed = runNotificationAttempt({ ...sound, attemptId: "e" }, () => now, backend);
  after.emit("close", 0);
  await resumed;
  expect(spawn.mock.calls.map(([exe]) => exe)).toEqual(["/usr/bin/ffplay", "/usr/bin/paplay"]);
});

// P3-NW-AC01 (2)・AC02 (2) の文字列を契約から写した期待（adapter の定数を import しない）。
const toastScript = "$ErrorActionPreference='Stop';$m=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];"
  + "[void][Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime];$x=$m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);"
  + "$t=$x.GetElementsByTagName('text');[void]$t.Item(0).AppendChild($x.CreateTextNode($env:FLEQ_NOTIFY_TITLE));[void]$t.Item(1).AppendChild($x.CreateTextNode($env:FLEQ_NOTIFY_BODY));"
  + "$a=$x.CreateElement('audio');$a.SetAttribute('silent','true');[void]$x.DocumentElement.AppendChild($a);"
  + "$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
const soundScript = "$ErrorActionPreference='Stop';(New-Object System.Media.SoundPlayer $env:FLEQ_NOTIFY_WAV).PlaySync()";
const powerShellArgv = (script: string) => ["-NoProfile", "-NonInteractive", "-Command", script];
const powerShellPath = (root: string) => `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
// adapter は SystemRoot を呼ぶたびに読む（P3-NW-AC01 (1)）。元が無ければ消し、有れば戻す（順序を変えても他の試験へ漏らさない）。
async function withSystemRoot(value: string, body: () => Promise<void>): Promise<void> {
  const saved = process.env.SystemRoot;
  process.env.SystemRoot = value;
  try { await body(); } finally { if (saved == null) delete process.env.SystemRoot; else process.env.SystemRoot = saved; }
}

// P3-NW-T01 受入条件（AC01・AC02・AC03 (2)・AC06 (1) は darwin と linux の既存の期待がそのまま通ること）
it("P3-NW-T01 acceptance: win32 spawns powershell.exe with the fixed scripts, values only in env, windowsHide, and the same result mapping", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  await withSystemRoot("C:\\Windows", async () => {
    const { resolveRepoPath, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
    const now = { wallTimeMs: 0, monotonicMs: 0 };
    const exe = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    const title = "\"引用\" <山括弧> 'single'", body = "本文\n$(unchanged)";
    const delivered = child(), rejected = child(), missing = child();
    Object.defineProperty(missing, "pid", { value: undefined });
    const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValueOnce(delivered).mockReturnValueOnce(rejected).mockReturnValueOnce(missing);
    const desktop = runNotificationAttempt({ ...attempt, payload: { title, body } }, () => now);
    delivered.emit("close", 0);
    expect(await desktop).toMatchObject({ kind: "delivered" });
    const sound: NotificationAttempt = { ...attempt, attemptId: "sound", channel: "sound", soundAsset: "reconstruction/assets/sounds/weather-info.wav" };
    const played = runNotificationAttempt(sound, () => now);
    rejected.emit("close", 1);
    expect(await played).toMatchObject({ kind: "failed", reason: "adapterRejected" });
    const notStarted = runNotificationAttempt({ ...attempt, attemptId: "missing" }, () => now);
    missing.emit("error", new Error("ENOENT"));
    missing.emit("close", null);
    expect(await notStarted).toMatchObject({ kind: "failed", reason: "notStarted" });
    const options = (env: Record<string, string>) => ({ shell: false, stdio: "ignore", windowsHide: true, env: { ...process.env, ...env } });
    expect(spawn.mock.calls.slice(0, 2)).toEqual([
      [exe, powerShellArgv(toastScript), options({ FLEQ_NOTIFY_TITLE: title, FLEQ_NOTIFY_BODY: body })],
      [exe, powerShellArgv(soundScript), options({ FLEQ_NOTIFY_WAV: resolveRepoPath("reconstruction/assets/sounds/weather-info.wav") })],
    ]);
  });
});

// P3-NW-T02 契約境界（AC04 (1)(3)）: 実在しない SystemRoot で powershell.exe の無い状態を OS に頼らずに作る。
it("P3-NW-T02 contractBoundary: without powershell.exe the desktop probe is unavailable and desktopNotice starts nothing", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  const directory = mkdtempSync(join(tmpdir(), "fleq-nw-t02-"));
  try {
    await withSystemRoot(join(directory, "root"), async () => {
      const { desktopNotice, probeDesktopBackend } = await import("../../src/notification-delivery/adapter");
      const execFile = vi.mocked(childProcess.execFile).mockReset();
      expect(probeDesktopBackend()).toEqual({ kind: "unavailable", reason: "backendMissing" });
      await desktopNotice("回線が切れました", "再接続を待っています");
      expect(execFile).not.toHaveBeenCalled();
    });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// P3-NW-T04 受入条件（AC04 (3)）
it("P3-NW-T04 acceptance: desktopNotice on win32 runs the toast script through execFile with env, windowsHide and the 10 s timeout", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "fleq-nw-t04-"));
  const root = join(directory, "root");
  try {
    await withSystemRoot(root, async () => {
      // macOS では \ を含む 1 つの file 名になり、一時 dir の中に収まる。
      mkdirSync(dirname(powerShellPath(root)), { recursive: true });
      writeFileSync(powerShellPath(root), "");
      const { desktopNotice, probeDesktopBackend } = await import("../../src/notification-delivery/adapter");
      expect(probeDesktopBackend()).toEqual({ kind: "idle" }); // AC04 (1) の有る側（無い側は T02）
      const execFile = vi.mocked(childProcess.execFile).mockReset().mockReturnValue(Object.assign(child(), { unref: vi.fn() }));
      const sent = desktopNotice("回線が切れました", "再接続を待っています");
      expect(execFile).toHaveBeenCalledTimes(1);
      const [file, argv, options, callback] = execFile.mock.calls[0];
      expect([file, argv, options]).toEqual([powerShellPath(root), powerShellArgv(toastScript), { windowsHide: true, timeout: 10_000,
        env: { ...process.env, FLEQ_NOTIFY_TITLE: "回線が切れました", FLEQ_NOTIFY_BODY: "再接続を待っています" } }]);
      callback?.(null, "", "");
      await sent;
    });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// P3-NFR-T01 受入（P3-NFR-AC01）: 本物の adapter（abort は 4 つの引数のまま）で、停止を確かめられずに隔離した channel が遅い close で戻り、
// 後の intent を試す。AC01 の音・EEW の場面でなく U-W の desktop で組む（adapter と root の道は channel を問わず同じ）。
it("P3-NFR-T01 acceptance / AC01: a late close returns the isolated channel and the next intent starts", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const { abortNotificationAttempt, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  vi.useRealTimers();
  const first = child(), second = child();
  const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValueOnce(first).mockReturnValueOnce(second);
  let now = { wallTimeMs: 0, monotonicMs: 0 };
  const clock = () => now;
  const directory = mkdtempSync(join(tmpdir(), "fleq-nfr-t01-"));
  const seeds = seeded(calls.units);
  const apply = vi.fn(calls.applyNotificationResult);
  const runs: Promise<NotificationResult>[] = [];
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
    legacyStateDirectory: join(directory, "legacy"), diagnosticDirectory: join(directory, "diagnostics") }, linkedUnitCodecs, {
    clock, runtimeCalls: { ...calls, units: seeds.units, applyNotificationResult: apply },
    notificationAdapter: { run: (value, at, backend) => { const run = runNotificationAttempt(value, at, backend); runs.push(run); return run; },
      abort: abortNotificationAttempt } });
  try {
    await startHarness(h, "nfr-t01", now);
    await seeds.weather(h, { ...h.unit("U-W"), intents: [notice("one", "desktop", 0)] });
    expect(spawn).toHaveBeenCalledTimes(1);
    // (2) one を消して superseded の中断。停止の期限の timer だけを偽にする（settle は本物の setImmediate で回る）。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await seeds.weather(h, { ...h.unit("U-W"), intents: [] });
    expect(first.kill).toHaveBeenCalledWith("SIGTERM");
    now = { wallTimeMs: 100, monotonicMs: 1_000 };
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await h.settle();
    expect(h.root.state.notificationChannels.desktop.kind).toBe("isolated");
    // (3) 隔離の間は後の intent を試さない。
    await seeds.weather(h, { ...h.unit("U-W"), intents: [notice("two", "desktop", now.wallTimeMs)] });
    expect([h.root.state.notificationChannels.desktop.kind, spawn.mock.calls.length]).toEqual(["isolated", 1]);
    // (4) 遅れて閉じると channel が戻り、two の試行が始まる。one の結果を A7 が照合したのは 1 回だけ。
    first.emit("close", null);
    await h.settle();
    expect([h.root.state.notificationChannels.desktop.kind === "isolated", spawn.mock.calls.length]).toEqual([false, 2]);
    expect(await runs[0]).toMatchObject({ kind: "aborted", reason: "superseded", stopped: false });
    const one = (await runs[0]).attemptId;
    expect(apply.mock.calls.filter(([, result]) => result.attemptId === one)).toHaveLength(1);
    expect(runs).toHaveLength(2);
    await h.root.diagnostics.flush();
  } finally {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

// P3-NFR-T05 の組み立て: root に本物の adapter を 4 つの引数のまま薄く包んで渡し、停止の期限までの残り・abort の停止の観測・terminal の
// stopped・close の直前の channel を控える（then で控えるだけで、試験の流れに await を挟まない）。one と two を初めに入れ、one を試させる。
async function lateStopOrder(name: string) {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const adapter = await import("../../src/notification-delivery/adapter");
  vi.useRealTimers();
  const first = child(), second = child();
  const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const clock = { now: { wallTimeMs: 0, monotonicMs: 0 } };
  const record: { remaining?: number; abortStopped?: boolean; runStopped?: boolean; beforeClose?: string } = {};
  const started: NotificationAttempt[] = [];
  const directory = mkdtempSync(join(tmpdir(), `fleq-nfr-t05-${name}-`));
  const seeds = seeded(calls.units);
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
    legacyStateDirectory: join(directory, "legacy"), diagnosticDirectory: join(directory, "diagnostics") }, linkedUnitCodecs, {
    clock: () => clock.now, runtimeCalls: { ...calls, units: seeds.units },
    notificationAdapter: {
      run: (attempt, at, backend) => {
        started.push(attempt);
        const run = adapter.runNotificationAttempt(attempt, at, backend);
        void run.then((result) => { if (result.kind === "aborted" || result.kind === "timeout") record.runStopped = result.stopped; });
        return run;
      },
      abort: (request, stopBy, at, onLateStop) => {
        record.remaining = stopBy - at().monotonicMs;
        const stop = adapter.abortNotificationAttempt(request, stopBy, at, onLateStop);
        void stop.then((observation) => { record.abortStopped = observation.stopped; });
        return stop;
      } } });
  await startHarness(h, `nfr-t05-${name}`, clock.now);
  await seeds.weather(h, { ...h.unit("U-W"), intents: [notice("one", "desktop", 0), notice("two", "desktop", 1)] });
  expect(started.map((item) => item.intentId)).toEqual(["one"]);
  const close = () => { record.beforeClose = h.root.state.notificationChannels.desktop.kind; first.emit("close", null); };
  // close の後に settle してから、6 つの事実をまとめて確かめる（前の 4 つが無いと、close が先に来て stop(true) で終わっても後の 2 つで緑になる）。
  const settled = async (closed: Promise<void>) => {
    await closed;
    await h.settle();
    expect([record.abortStopped, record.runStopped, record.beforeClose]).toEqual([false, false, "isolated"]);
    expect([h.root.state.notificationChannels.desktop.kind === "isolated", started.map((item) => item.intentId), spawn.mock.calls.length])
      .toEqual([false, ["one", "two"], 2]);
    await h.root.diagnostics.flush();
  };
  return { h, clock, record, attempt: started[0], close, settled, directory };
}

// P3-NFR-T05 契約境界（P3-NFR-AC01 (5)、Q-NFR-ORDER）: 隔離の反映（terminal の解決から続く microtask）は、遅い close（別の macrotask）より
// 先に済む。偽の timer は microtask を流す境目が Node と違うので、本物の timer で 2 つの道を別の it で見る。
it("P3-NFR-T05 contractBoundary / AC01 (5) (a): stop(false) in the stop deadline timer callback is reflected before a close in the next timer", async () => {
  const t = await lateStopOrder("timer");
  try {
    // 試行の期限ちょうどの tick で timeout の中断。停止の期限は 1,000 ms 先で、adapter は waitUntilDeadline の setTimeout を張る。
    const at = t.attempt.timeoutAtMonotonicMs;
    t.clock.now = { wallTimeMs: at, monotonicMs: at };
    t.h.root.tick(t.clock.now);
    const remaining = t.record.remaining!;
    // waitUntilDeadline は callback の中で clock を読み直すので、先に停止の期限の後へ進める。同じ遅れの timer は張った順に呼ばれる。
    t.clock.now = { wallTimeMs: at + remaining + 1, monotonicMs: at + remaining + 1 };
    const closed = new Promise<void>((done) => { setTimeout(() => { t.close(); done(); }, remaining); });
    await t.settled(closed);
    expect(remaining).toBeGreaterThan(0);
  } finally { rmSync(t.directory, { recursive: true, force: true }); }
});

it("P3-NFR-T05 contractBoundary / AC01 (5) (b): stop(false) inside the synchronous abort past the stop deadline is reflected before a close in the next macrotask", async () => {
  const t = await lateStopOrder("expired");
  try {
    // 古い clock（試行の期限ちょうど、root の clock より 2,000 ms 前）の tick: stopBy は古い読み＋1,000 ms なので、abortAttempts の同期の
    // 呼び出しの中で remaining ≤ 0 になり stop(false) に入る。owner の出力の superseded は stopBy がその場の clock＋1,000 ms になるので使わない。
    const at = t.attempt.timeoutAtMonotonicMs;
    t.clock.now = { wallTimeMs: at + 2_000, monotonicMs: at + 2_000 };
    t.h.root.tick({ wallTimeMs: at, monotonicMs: at });
    const closed = new Promise<void>((done) => { setImmediate(() => { t.close(); done(); }); });
    await t.settled(closed);
    expect(t.record.remaining).toBeLessThanOrEqual(0);
  } finally { rmSync(t.directory, { recursive: true, force: true }); }
});

// P3-OSN-T03 受入（P3-OSN-AC03 (1)(2)）: 音の組は試行と同じ。win32 で組むのは darwin と linux の実行ファイルの有無が試験の機械で変わるため。
it("P3-OSN-T03 acceptance / AC03: soundNotice plays the WAV once through execFile, starts nothing without a backend, and moves on only when a player did not start", async () => {
  const WAV = "reconstruction/assets/sounds/weather-warning.wav";
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "fleq-osn-t03-"));
  const root = join(directory, "root");
  const unrefed = () => Object.assign(child(), { unref: vi.fn() });
  try {
    // (1) powershell.exe の有る root
    await withSystemRoot(root, async () => {
      mkdirSync(dirname(powerShellPath(root)), { recursive: true });
      writeFileSync(powerShellPath(root), "");
      const { resolveRepoPath, soundNotice } = await import("../../src/notification-delivery/adapter");
      const handle = unrefed();
      const execFile = vi.mocked(childProcess.execFile).mockReset().mockReturnValue(handle);
      const played = soundNotice(WAV);
      expect(execFile).toHaveBeenCalledTimes(1);
      const [file, argv, options, callback] = execFile.mock.calls[0];
      expect([file, argv, options]).toEqual([powerShellPath(root), powerShellArgv(soundScript), { windowsHide: true, timeout: 10_000,
        env: { ...process.env, FLEQ_NOTIFY_WAV: resolveRepoPath(WAV) } }]);
      expect(handle.unref).toHaveBeenCalledTimes(1);
      callback?.(null, "", "");
      await played;
    });
    // (2) powershell.exe の無い root
    await withSystemRoot(join(directory, "empty"), async () => {
      const { soundNotice } = await import("../../src/notification-delivery/adapter");
      const execFile = vi.mocked(childProcess.execFile).mockReset();
      await soundNotice(WAV);
      expect(execFile).not.toHaveBeenCalled();
    });
    // (3) linux の組の順。実機の player の有無に頼らないよう existsSync だけを差し替え、ほかの path（repoRoot の解決）は元へ渡す。
    platform.mockReturnValue("linux");
    const players = ["/usr/bin/ffplay", "/usr/bin/paplay", "/usr/bin/aplay"];
    vi.doMock("node:fs", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs")>();
      return { ...actual, existsSync: (path: Parameters<typeof actual.existsSync>[0]) => typeof path === "string" && players.includes(path) || actual.existsSync(path) };
    });
    vi.resetModules();
    const { soundNotice } = await import("../../src/notification-delivery/adapter");
    // (a) ffplay は起動できない（pid の無い子と ENOENT）→ paplay で鳴らし、aplay は試さない
    const missing = unrefed();
    Object.defineProperty(missing, "pid", { value: undefined });
    let execFile = vi.mocked(childProcess.execFile).mockReset().mockReturnValueOnce(missing).mockReturnValueOnce(unrefed());
    const fallback = soundNotice(WAV);
    execFile.mock.calls[0][3]?.(Object.assign(new Error("spawn /usr/bin/ffplay ENOENT"), { code: "ENOENT" }), "", "");
    execFile.mock.calls[1][3]?.(null, "", "");
    await fallback;
    expect(execFile.mock.calls.map((call) => call[0])).toEqual(["/usr/bin/ffplay", "/usr/bin/paplay"]);
    // (b) ffplay が起動した後に code 1 で終わる → 次へ進まない（鳴らすのは 1 回）
    execFile = vi.mocked(childProcess.execFile).mockReset().mockReturnValueOnce(unrefed());
    const launched = soundNotice(WAV);
    execFile.mock.calls[0][3]?.(Object.assign(new Error("exit 1"), { code: 1 }), "", "");
    await launched;
    expect(execFile.mock.calls.map((call) => call[0])).toEqual(["/usr/bin/ffplay"]);
  } finally {
    vi.doUnmock("node:fs");
    vi.resetModules();
    rmSync(directory, { recursive: true, force: true });
  }
});

// P4-NC-T03 契約境界（P4-NC-AC03）: 確かめの結果が「1 つも起動していない」（notStarted）になるのは、linux の 3 つの道具が全部起動できなかった時だけ。
it("P4-NC-T03 contractBoundary / AC03: the probe reports notStarted only when no sound tool ever launched", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const { probeSoundBackend, runNotificationAttempt } = await import("../../src/notification-delivery/adapter");
  const spawn = vi.mocked(childProcess.spawn);
  const absent = () => Object.defineProperty(child(), "pid", { value: undefined });
  const missing = (handle: ChildProcess) => { handle.emit("error", new Error("ENOENT")); handle.emit("close", null); };
  const refuse = () => { throw new Error("EACCES"); };
  let now = { wallTimeMs: 0, monotonicMs: 0 }, backend = { index: 0 };
  const probe = async (tools: readonly (() => ChildProcess)[], drive: (handles: readonly ChildProcess[]) => void | Promise<void>) => {
    now = { wallTimeMs: 0, monotonicMs: 0 };
    backend = { index: 0 };
    const handles: ChildProcess[] = [];
    spawn.mockReset().mockImplementation(() => { const handle = tools[spawn.mock.calls.length - 1](); handles.push(handle); return handle; });
    const run = probeSoundBackend("silent.wav", () => now, backend);
    await drive(handles);
    const result = await run;
    return [result.kind, result.kind === "failed" ? result.reason : null, spawn.mock.calls.length];
  };
  expect(await probe([absent, absent, absent], (handles) => { for (let i = 0; i < 3; i++) missing(handles[i]); })).toEqual(["failed", "notStarted", 3]);
  expect(await probe([refuse, refuse, refuse], () => {})).toEqual(["failed", "notStarted", 3]);
  // 1 つ目が起動して失敗した後、残りは見つからない・起動の例外・時間切れで試さない。
  expect(await probe([child, absent, absent], (handles) => { handles[0].emit("close", 1); missing(handles[1]); missing(handles[2]); })).toEqual(["failed", "adapterRejected", 3]);
  expect(await probe([child, refuse, refuse], (handles) => { handles[0].emit("close", 1); })).toEqual(["failed", "adapterRejected", 3]);
  expect(await probe([child], (handles) => { now = { wallTimeMs: 5_000, monotonicMs: 5_000 }; handles[0].emit("close", 1); })).toEqual(["failed", "adapterRejected", 1]);
  // 時間切れで残りを試さなかった後の通知は、失敗した 1 つ目でなく、2 つ目の道具から始まる。
  now = { wallTimeMs: 0, monotonicMs: 0 };
  const following = child();
  spawn.mockReset().mockReturnValue(following);
  const run = runNotificationAttempt({ ...attempt, channel: "sound", soundAsset: "reconstruction/assets/sounds/weather-info.wav" }, () => now, backend);
  following.emit("close", 0);
  await run;
  expect(spawn.mock.calls.map(([exe]) => exe)).toEqual(["/usr/bin/paplay"]);
  // 5 秒で止めた。
  expect(await probe([child], async (handles) => { now = { wallTimeMs: 5_000, monotonicMs: 5_000 }; await vi.advanceTimersByTimeAsync(5_000); handles[0].emit("close", null); }))
    .toEqual(["timeout", null, 1]);
});

// P4-NC-T04・T05 の組み立て: 実の root と、root が確かめに使うのと同じ module の adapter に、偽の道具だけを渡す。音の道具は players に起動の順に
// 並び、試験が閉じる。デスクトップ通知の道具はすぐ成功する。timer は setTimeout だけを偽にする（settle は本物の setImmediate で回る）。
async function toolScene(startTool: () => ChildProcess = child) {
  vi.useRealTimers();
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const directory = mkdtempSync(join(tmpdir(), "fleq-nc-tool-"));
  const clock = { now: at(0) };
  const players: ChildProcess[] = [], shown: DisplayWireSnapshot[] = [];
  const attempts = { sound: 0 }; // 確かめを含む、音の道具を起こそうとした回数
  const probes: Promise<unknown>[] = [];
  vi.mocked(childProcess.spawn).mockReset().mockImplementation((file) => {
    if (file === "/usr/bin/afplay") { attempts.sound += 1; const player = startTool(); players.push(player); return player; }
    const desktop = child();
    setImmediate(() => desktop.emit("close", 0));
    return desktop;
  });
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
    legacyStateDirectory: join(directory, "legacy"), diagnosticDirectory: join(directory, "diagnostics") }, linkedUnitCodecs, {
    clock: () => clock.now, notificationAdapter: { run: rootAdapter.runNotificationAttempt, abort: rootAdapter.abortNotificationAttempt },
    display: { publish: () => {}, publishWire: (snapshot) => { shown.push(snapshot); } } });
  await startHarness(h, "a7", clock.now, false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return { h, clock, players, attempts,
    probe() { const probing = h.root.probeNotificationChannels(); probes.push(probing); return probing; },
    // 時計と偽の timer を同じだけ進める。
    async advance(ms: number) { clock.now = at(clock.now.monotonicMs + ms); await vi.advanceTimersByTimeAsync(ms); },
    async launched(count: number) { for (let turn = 0; players.length < count && turn < 10_000; turn++) await new Promise((done) => setImmediate(done)); expect(players).toHaveLength(count); },
    // host と同じく、確かめの結果をその場で渡す。試験の機械に osascript が無くても同じになるよう、デスクトップ通知は使える事にする。
    async adopt(probing: ReturnType<typeof h.root.probeNotificationChannels>) {
      const channels = await probing;
      h.root.dispatch({ kind: "notificationProbeCompleted", channels: { ...channels, desktop: { kind: "idle" } }, clock: clock.now });
      await h.settle();
      return channels.sound.kind;
    },
    async eew(event?: "A" | "B") { await submit(h, eewEnvelope("a7", clock.now, event)); },
    async close(player: ChildProcess, code: number | null) { player.emit("close", code); await h.settle(); },
    sound: () => shown.at(-1)!.channels.sound,
    async failures() { await h.root.diagnostics.flush(); return (await h.root.readDiagnostics({ limit: 256 })).records.filter((item) => item.reason === "notificationAttemptFailed").map((item) => [item.level, item.count]); },
    // 失敗した試験の道具を残すと、module の持つ音の出口がふさがったまま次の試験へ漏れるので、全部閉じる。
    async end() {
      vi.useRealTimers();
      vi.mocked(childProcess.spawn).mockImplementation(() => { throw new Error("the scene ended"); });
      for (const player of players) player.emit("close", null);
      await Promise.all(probes); // 確かめ用の一時 file を消し終えるまで待つ
      await h.settle();
      await h.root.diagnostics.flush();
      rmSync(directory, { recursive: true, force: true });
    } };
}

// P4-NC-T04 実不具合の再発防止（P4-NC-AC03、合成）: 起動の時の無音の確かめが 1 回失敗すると、その起動の間は緊急地震速報の音が 1 回も出なかった。
it("P4-NC-T04 regression / AC03: a sound tool that failed the startup probe is tried again on the next EEW; only a tool that never launched is unavailable", async () => {
  const failed = await toolScene();
  try {
    const probing = failed.probe();
    await failed.launched(1);
    failed.players[0].emit("close", 1);
    const adopted = [await failed.adopt(probing), failed.sound(), await failed.failures()];
    await failed.eew();
    expect(failed.players).toHaveLength(2); // 緊急地震速報の音が起きた事を先に見る（直す前は確かめの 1 回だけ）
    expect([adopted, failed.sound()]).toEqual([["idle", "failing", [["WARN", 1]]], "failing"]);
    await failed.close(failed.players[1], 0);
    expect(failed.sound()).toBe("available");
  } finally { await failed.end(); }
  const none = await toolScene(() => { throw new Error("ENOENT"); });
  try {
    expect([await none.adopt(none.probe()), none.sound(), await none.failures()]).toEqual(["unavailable", "unavailable", [["WARN", 1]]]);
    await none.eew();
    expect(none.attempts.sound).toBe(1); // 確かめの 1 回だけ
  } finally { await none.end(); }
  // 確かめ用の一時 file を作れない（道具は試していない）。
  const full = await toolScene();
  try {
    vi.spyOn(fs, "mkdtemp").mockRejectedValueOnce(new Error("ENOSPC"));
    expect([await full.adopt(full.probe()), full.sound(), full.players.length]).toEqual(["idle", "failing", 0]);
    await full.eew();
    expect(full.players).toHaveLength(1);
    await full.close(full.players[0], 0);
  } finally { await full.end(); }
});

// P4-NC-T05 実不具合の再発防止（P4-NC-AC04、合成）: 止める合図で閉じない音の道具が、自分で終わるまで音の出口をふさいでいた。
it("P4-NC-T05 regression / AC04: a tool that ignores the stop signal gets one SIGKILL at the stop deadline, and only its close frees the channel", async () => {
  const t = await toolScene();
  try {
    const probing = t.probe();
    await t.launched(1);
    t.players[0].emit("close", 0);
    expect(await t.adopt(probing)).toBe("idle");
    await t.eew("A");
    await t.eew("B");
    const [, stuck] = t.players;
    expect(t.players).toHaveLength(2);
    // 試行の期限（10 秒）で止める合図。停止の期限の直前までは強い信号を送らない。
    await t.advance(10_000);
    t.h.root.tick(t.clock.now);
    await t.advance(999);
    expect(vi.mocked(stuck.kill).mock.calls).toEqual([["SIGTERM"]]);
    await t.advance(1);
    await t.h.settle();
    expect([vi.mocked(stuck.kill).mock.calls, t.sound(), t.players.length]).toEqual([[["SIGTERM"], ["SIGKILL"]], "isolated", 2]);
    await t.close(stuck, null);
    expect([t.players.length, vi.mocked(stuck.kill).mock.calls.length]).toEqual([3, 2]);
    // 期限の前に閉じた道具には、強い信号が届かない。
    const prompt = t.players[2];
    await t.advance(10_000);
    t.h.root.tick(t.clock.now);
    await t.close(prompt, null);
    await t.advance(1_000);
    expect(vi.mocked(prompt.kill).mock.calls).toEqual([["SIGTERM"]]);
  } finally { await t.end(); }
});

it.each([["結果を root が受け取る前", true], ["受け取った後", false]] as const)(
  "P4-NC-T05 regression / AC04: the startup probe that does not stop holds the EEW sound until its close (%s に閉じる)", async (_name, early) => {
    const t = await toolScene();
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    try {
      const remove = fs.rm;
      const removing = vi.spyOn(fs, "rm").mockImplementationOnce(async (...args) => { await held; await remove(...args); });
      const probing = t.probe();
      await t.launched(1);
      const [stuck] = t.players;
      await t.advance(4_000);
      await t.eew("A");
      await t.advance(1_000);
      await t.advance(1_000);
      expect([vi.mocked(stuck.kill).mock.calls, removing.mock.calls.length]).toEqual([[["SIGTERM"], ["SIGKILL"]], 1]);
      if (early) stuck.emit("close", null);
      release();
      expect(await t.adopt(probing)).toBe(early ? "idle" : "isolated");
      if (!early) {
        expect([t.sound(), t.players.length]).toEqual(["isolated", 1]);
        await t.close(stuck, null);
      }
      expect([t.sound(), t.players.length]).toEqual(["failing", 2]);
      await t.close(t.players[1], 0);
      expect([t.sound(), t.players.length, await t.failures()]).toEqual(["available", 2, [["WARN", 1]]]);
    } finally { release(); await t.end(); }
  });

// 終了処理は、起動の確かめの途中の道具も止め、閉じるのを待ち、閉じなければ数える。
it.each([
  ["止める合図で閉じる", 1_000, true, { code: 0, reasons: [] }],
  ["確かめの時間切れの合図の後に終え、強い信号でも閉じない", 5_500, false, { code: 4, reasons: ["sideEffectFinalization:unconfirmedNotifications"] }],
] as const)("P4-NC-T05 regression / AC04: shutting down during the startup probe stops its tool and accounts for it (%s)", async (_name, after, closes, summary) => {
  const t = await toolScene();
  try {
    const probing = t.probe();
    await t.launched(1);
    const [tool] = t.players;
    for (let at = 0; at < after; at += 500) await t.advance(500);
    if (closes) vi.mocked(tool.kill).mockImplementation(() => { setImmediate(() => tool.emit("close", null)); return true; });
    const stopping = t.h.root.shutdownRuntime(0, t.clock.now);
    await t.h.settle();
    if (!closes) {
      expect(t.h.root.state.shutdown.stage).toBe("sideEffectFinalization"); // 強い信号の前に終えると、道具が残る
      await t.advance(500); // 時間切れの合図から 1 秒
    }
    expect(await stopping).toMatchObject(summary);
    expect(vi.mocked(tool.kill).mock.calls).toEqual(closes ? [["SIGTERM"]] : [["SIGTERM"], ["SIGKILL"]]);
    await probing;
  } finally { await t.end(); }
});

it("P4-NC-T05 regression / AC04: a shutdown that begins while the startup probe is being prepared starts no tool", async () => {
  const t = await toolScene(() => { throw new Error("ENOENT"); });
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  try {
    const make = fs.mkdtemp;
    vi.spyOn(fs, "mkdtemp").mockImplementationOnce(async (prefix) => { await held; return make(prefix); });
    const probing = t.probe();
    expect(await t.h.root.shutdownRuntime(0, t.clock.now)).toMatchObject({ code: 0 });
    release();
    await probing;
    expect(t.attempts.sound).toBe(0);
  } finally { release(); await t.end(); }
});
