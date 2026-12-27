import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import type { ClockReading, UnitId } from "../../contracts/p2-shared-runtime.types";
import type { HostCommandPort, HostStatus, LegacyNotifyCategory, ReplCommand } from "../../contracts/p3-cli-repl.types";
import { categoryOf, createNotificationGate, receiveDmdataTime } from "../../src/cli/notification-gate";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { notificationSettingsFrom, parseReplLine, runRepl } from "../../src/cli/repl";
import { checkSettings } from "../../src/cli/settings";

// readline は行と close を試験から起こす fake（REPL が使うのは on・setPrompt・prompt・close だけ）。
type FakeReadline = { line(text: string): void; close(): void };
const mocks = vi.hoisted(() => ({ readline: null as FakeReadline | null }));
vi.mock("node:readline", () => ({
  createInterface: () => {
    const handlers: Record<string, ((text: string) => void)[]> = {};
    let closed = false;
    const fake = {
      on: (event: string, handler: (text: string) => void) => { (handlers[event] ??= []).push(handler); return fake; },
      setPrompt: () => {}, prompt: () => {},
      close: () => { if (closed) return; closed = true; for (const handler of handlers.close ?? []) handler(""); },
      line: (text: string) => { for (const handler of handlers.line ?? []) handler(text); },
    };
    mocks.readline = fake;
    return fake;
  },
}));

let tmp = "";
let stdout = "";
const configFile = () => join(tmp, "fleq-next", "config.json");
const readConfig = (): Record<string, unknown> => JSON.parse(readFileSync(configFile(), "utf8"));
const writeConfig = (value: unknown) => { mkdirSync(join(tmp, "fleq-next"), { recursive: true }); writeFileSync(configFile(), JSON.stringify(value)); };
const turn = () => new Promise((done) => setImmediate(done));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "fleq-repl-"));
  vi.stubEnv("XDG_CONFIG_HOME", tmp);
  stdout = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { stdout += String(chunk); return true; });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

const attempt = (unit: UnitId, subject: string, level: string, channel: "desktop" | "sound" = "desktop"): NotificationAttempt => ({
  attemptId: "attempt-1", intentId: "intent-1", unit, subject, operation: "normal", channel, priorityGroup: "other", payload: { level },
  soundAsset: null, selectedAtMonotonicMs: 0, timeoutAtMonotonicMs: 0, expiresAt: 0,
});
const quake = (level: string) => attempt("U-Q", "normal/VXSE53/20240613000000", level);
const fakeClock = () => {
  const now = { wallTimeMs: Date.now(), monotonicMs: 1_000_000 };
  return { now, clock: (): ClockReading => ({ ...now }), advance: (ms: number) => { now.wallTimeMs += ms; now.monotonicMs += ms; } };
};
const settingsOf = (notify: NotificationSettings["notify"] = {}): NotificationSettings => ({ notify, sound: true, mute: null, version: 0 });
const fakeHost = (status: Partial<HostStatus> = {}) => {
  const port = {
    displayPort: null, stop: vi.fn(), reconnect: vi.fn((): ReturnType<HostCommandPort["reconnect"]> => "connected"),
    openDisplay: vi.fn(async (): Promise<Awaited<ReturnType<HostCommandPort["openDisplay"]>>> => ({ kind: "portInUse" })),
    closeDisplay: vi.fn(async (): Promise<"closed" | "notOpen"> => "notOpen"),
    status: vi.fn((): HostStatus => ({ connection: "connected", socketId: 77, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null, ...status })),
  };
  return port;
};
// 1 行を流し、REPL がその行を捌き終えるまで待つ（行は届いた順に 1 つずつ、AC12 (5)）。
async function type(...lines: string[]): Promise<void> {
  for (const line of lines) mocks.readline!.line(line);
  for (let index = 0; index < 20; index++) await turn();
}

describe("P3-CLI-REPL-001 発注 2 の REPL と通知の門", () => {
  // P3-CLI-T08 acceptance (AC12)
  it("12 入口の各形が期待の typed command になる", () => {
    const cases: [string, ReplCommand][] = [
      ["help", { kind: "help", topic: null, sub: null }], ["help notify", { kind: "help", topic: "notify", sub: null }],
      ["help mute", { kind: "help", topic: "mute", sub: null }], ["?", { kind: "help", topic: null, sub: null }],
      ["commands", { kind: "commands", query: null }], ["commands settings", { kind: "commands", query: "settings" }], ["cmds", { kind: "commands", query: null }],
      ["status", { kind: "status" }], ["stat", { kind: "status" }], ["config", { kind: "config" }],
      ["notify", { kind: "notify", action: { kind: "show" } }], ["notify all:on", { kind: "notify", action: { kind: "all", enabled: true } }],
      ["notify aoff", { kind: "notify", action: { kind: "all", enabled: false } }],
      ["notify eq off", { kind: "notify", action: { kind: "category", category: "earthquake", enabled: false } }],
      ["notify EEW", { kind: "notify", action: { kind: "category", category: "eew", enabled: null } }],
      ["sound", { kind: "sound", enabled: null }], ["snd on", { kind: "sound", enabled: true }],
      ["mute", { kind: "mute", action: { kind: "on", durationMs: null, rules: [] } }],
      ["mute 30m", { kind: "mute", action: { kind: "on", durationMs: 1_800_000, rules: [] } }], ["mute off", { kind: "mute", action: { kind: "off" } }],
      ["mute earthquake:warning", { kind: "mute", action: { kind: "on", durationMs: null, rules: [{ category: "earthquake", level: "warning" }] } }],
      ["mute 1h earthquake:warning,eew:critical,earthquake:warning", { kind: "mute", action: { kind: "on", durationMs: 3_600_000,
        rules: [{ category: "earthquake", level: "warning" }, { category: "eew", level: "critical" }] } }],
      ["retry", { kind: "retry" }], ["display", { kind: "display", action: "status" }], ["display on", { kind: "display", action: "on" }],
      ["quit", { kind: "quit" }], ["exit", { kind: "quit" }],
    ];
    for (const [line, expected] of cases) expect(parseReplLine(line), line).toEqual({ kind: "command", command: expected });
    expect(parseReplLine("   ")).toEqual({ kind: "empty" });
  });

  // P3-CLI-T09 contractBoundary (AC12)
  it("変えられない行は旧築の文の 1 行だけを出し、port も通知の設定も設定ファイルも変えない", async () => {
    writeConfig({ apiKey: "k0" });
    const before = readFileSync(configFile());
    const host = fakeHost();
    const settings = settingsOf();
    const { clock } = fakeClock();
    const repl = runRepl({ host, settings, savedMute: undefined, displayPort: 7789, clock, onClose: () => {}, terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    const lines: [string, string][] = [
      ["hlep", "  不明なコマンド: hlep — もしかして: help"], ["foo", "  不明なコマンド: foo (help で一覧を表示)"],
      ["notify bogus", "  不明なカテゴリ: bogus (有効: eew, earthquake, tsunami, seismicText, nankaiTrough, lgObservation, volcano, weather, tornado, briefing, earlyWeather, weatherWarningTimeseries, climateInfo, weatherExplanation, heatAlert, typhoonAnalysis, typhoonProbability, floodForecast, connection)"],
      ["notify eew maybe", "  使い方: notify [all] / notify <category> [on|off] / notify all:on|all:off"], ["sound loud", "  on または off を指定してください。"],
      ["mute 0m", "  無効な時間指定です。例: 30m, 1h, 90s"], ["mute 5x", "  無効な時間指定です。例: 30m, 1h, 90s"], ["mute 24h1", "  無効な時間指定です。例: 30m, 1h, 90s"],
      ["mute 86401s", "  ミュートは 24 時間（24h・1440m・86400s）までです。"], [`mute ${"9".repeat(309)}s`, "  ミュートは 24 時間（24h・1440m・86400s）までです。"],
      ...["mute eew:loud", "mute bogus:critical", "mute earthquake:warning 1h", "mute 1h eew:critical extra"].map((line): [string, string] =>
        [line, "  使い方: mute / mute <時間> / mute [<時間>] <category>:<normal|warning|critical>[,...] / mute off（時間の例: 30m, 1h, 90s）"]),
      ["display foo", "  使い方: display / display on / display off"],
    ];
    for (const [line, message] of lines) {
      stdout = "";
      await type(line);
      expect(stdout, line).toBe(`${message}\n`);
    }
    await repl.idle();
    for (const call of [host.stop, host.reconnect, host.openDisplay, host.closeDisplay, host.status]) expect(call).not.toHaveBeenCalled();
    expect(settings).toEqual(settingsOf());
    expect(readFileSync(configFile()).equals(before)).toBe(true);
    repl.close();
    for (const line of ["mute 24h", "mute 86400s"]) expect(parseReplLine(line)).toEqual({ kind: "command", command: { kind: "mute", action: { kind: "on", durationMs: 86_400_000, rules: [] } } });
  });

  // P3-CLI-T10 contractBoundary (AC13)
  it("門は分野の表・sound・分野・mute の順で決め、条件は分野の off と sound off を越えない", () => {
    const { clock, advance } = fakeClock();
    // (a) 分野の表: 各 domain の subject の書式どおりの試行 1 つずつ
    const rows: [NotificationAttempt, LegacyNotifyCategory][] = [
      [attempt("U-E", "normal/eew/20240613000000", "critical"), "eew"], [attempt("U-T", "normal/VTSE41/1", "warning"), "tsunami"],
      [attempt("U-N", "normal/VYSE50/1", "warning"), "nankaiTrough"], [attempt("U-V", "normal/VFVO50/1", "warning"), "volcano"],
      [attempt("U-L", "normal/VPWW56/1", "warning"), "weather"], [attempt("U-R", "normal/VXKO50/1", "warning"), "floodForecast"],
      [attempt("U-W", "normal/VPWW54/1", "warning"), "weather"], [attempt("U-F", "normal/VPWW54/1", "warning"), "weatherWarningTimeseries"],
      [quake("normal"), "earthquake"], [attempt("U-Q", "normal/VXSE62/20240613000000", "normal"), "lgObservation"],
      [attempt("U-Q", "normal/capacityRejected", "normal"), "earthquake"],
      [attempt("U-M", "normal/tornado/宇都宮地方気象台/竜巻注意情報", "warning"), "tornado"], [attempt("U-M", "normal/VPAW51/090000/早期天候情報", "normal"), "earlyWeather"],
      [attempt("U-M", "normal/VPFT50/20240613", "normal"), "heatAlert"], [attempt("U-M", "normal/VXSE56/20240613", "normal"), "seismicText"],
      [attempt("U-M", "normal/VPZI50/20240613", "normal"), "climateInfo"], [attempt("U-M", "normal/VPCJ51/20240613", "normal"), "weatherExplanation"],
      [attempt("U-Y", "normal/typhoonAnalysis/TC2401", "normal"), "typhoonAnalysis"], [attempt("U-Y", "normal/typhoonProbability/TC2401", "normal"), "typhoonProbability"],
      [attempt("U-B", "normal/VPBS50/20240613", "normal"), "briefing"], [attempt("U-B", "normal/VPOA50/20240613_1", "warning"), "weather"],
    ];
    for (const [tried, category] of rows) {
      expect(categoryOf(tried), tried.subject).toBe(category);
      expect(createNotificationGate(settingsOf({ [category]: false }), clock)(tried).allow, tried.subject).toBe(false);
      expect(createNotificationGate(settingsOf({ [category]: true }), clock)(tried).allow, tried.subject).toBe(true);
    }
    const allOff = settingsOf(Object.fromEntries(rows.map(([, category]) => [category, false])));
    expect(createNotificationGate(allOff, clock)(attempt("U-M", "normal/VXXX99/1", "normal")).allow).toBe(true);
    // (b) 順
    const settings = settingsOf();
    const gate = createNotificationGate(settings, clock);
    settings.sound = false;
    expect(gate(attempt("U-Q", "normal/VXSE53/1", "critical", "sound"))).toEqual({ allow: false, stage: "sound", settingsVersion: 0 });
    expect(gate(quake("critical")).allow).toBe(true);
    settings.sound = true;
    settings.notify.earthquake = false;
    settings.version = 4;
    expect(gate(quake("critical"))).toEqual({ allow: false, stage: "category", settingsVersion: 4 });
    delete settings.notify.earthquake;
    settings.mute = { endsAtMonotonicMs: clock().monotonicMs + 60_000, until: null, rules: [] };
    expect([gate(quake("critical")), gate(attempt("U-E", "normal/eew/1", "critical"))].map((verdict) => verdict.allow)).toEqual([false, false]);
    expect(gate(quake("critical"))).toMatchObject({ stage: "mute" });
    settings.mute = { endsAtMonotonicMs: clock().monotonicMs + 60_000, until: null, rules: [{ category: "eew", level: "critical" }, { category: "earthquake", level: "critical" }] };
    expect([quake("critical"), quake("warning"), attempt("U-T", "normal/VTSE41/1", "critical"), quake("cancel")].map((tried) => gate(tried).allow))
      .toEqual([true, false, false, false]);
    settings.notify.earthquake = false;
    expect(gate(quake("critical")).allow).toBe(false);
    delete settings.notify.earthquake;
    advance(60_000);
    expect(gate(quake("warning")).allow).toBe(true);
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    advance(30 * 86_400_000);
    expect(gate(quake("warning")).allow).toBe(false);
    // (c) weather の欄の無い設定では U-L が鳴る（P3-CLI-D-O2-WEATHER-NOW=B の「C20 の配送で on」、P3-WN-AC10）
    expect(createNotificationGate(settingsOf(), clock)(attempt("U-L", "normal/VPWW56/1", "warning")).allow).toBe(true);
  });

  // P3-WN-T10 acceptance（P3-WEATHER-NOTICE-001 の AC10）: weather の既定 on と、記録的短時間大雨の対応報（K の VPBS50）の分野。
  it("P3-WN-T10 acceptance / AC10: weather is on by default, U-F and briefing stay off, a K VPBS50 rings as weather", () => {
    const { clock } = fakeClock();
    const weather = [attempt("U-W", "normal/VPWW55/福井地方気象台", "critical"), attempt("U-L", "normal/VPWW56/1", "warning"),
      attempt("U-B", "normal/VPOA50/JPTK202608221709_202608221709", "normal"), attempt("U-B", "normal/VPBS50/KJPTK202608221709_202608221709", "normal")];
    const off = [attempt("U-F", "normal/VPWW54/1", "warning"), attempt("U-B", "normal/VPBS50/YJPNB202608270448", "warning")];
    const allow = (settings: NotificationSettings, tried: NotificationAttempt) => createNotificationGate(settings, clock)(tried).allow;
    expect([...weather, ...off].map((tried) => allow(settingsOf(), tried))).toEqual([true, true, true, true, false, false]);
    expect(weather.map((tried) => [categoryOf(tried), allow(settingsOf({ weather: false }), tried)])).toEqual(weather.map(() => ["weather", false]));
  });

  // P4-NTS-T05 acceptance（P4-NTS-AC07 (1)）
  it("P4-NTS-T05 acceptance / P4-NTS-AC07: floodForecast is on by default and stops when turned off", () => {
    const { clock } = fakeClock();
    const flood = (["desktop", "sound"] as const).map((channel) => attempt("U-R", "normal/VXKO50/1", "critical", channel));
    const allow = (settings: NotificationSettings) => flood.map((tried) => createNotificationGate(settings, clock)(tried).allow);
    expect([allow(settingsOf()), allow(settingsOf({ floodForecast: false }))]).toEqual([[true, true], [false, false]]);
  });

  // P3-CLI-T11 acceptance (AC15・AC17・AC14)
  it("mute・notify・sound は今の実行に効き、変えた欄だけを保存し、mute は起動し直しても続く", async () => {
    const { clock, advance } = fakeClock();
    const start = (settings: NotificationSettings, savedMute?: Parameters<typeof runRepl>[0]["savedMute"], host = fakeHost()) =>
      ({ repl: runRepl({ host, settings, savedMute, displayPort: 7789, clock, onClose: () => {}, terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() }), gate: createNotificationGate(settings, clock) });
    const fromFile = () => {
      const checked = checkSettings(readConfig());
      if (!checked.ok) throw new Error(checked.reason);
      return checked.settings;
    };
    // (a) mute 30m
    let { repl, gate } = start(settingsOf());
    stdout = "";
    await type("mute 30m");
    expect(stdout).toBe("  通知を 30分 ミュートしました。\n  ミュートの間は、通知も音も出ません。\n");
    expect(gate(quake("critical")).allow).toBe(false);
    // (b) 条件つきの mute と保存
    stdout = "";
    await type("mute 1h earthquake:warning");
    expect(stdout.split("\n")[1]).toBe("  ミュートの間も、次に当たる通知は鳴ります: 地震情報（警報の音以上）。");
    expect([gate(quake("warning")).allow, gate(attempt("U-T", "normal/VTSE41/1", "critical")).allow]).toEqual([true, false]);
    await repl.idle();
    const saved = readConfig().mute as { until: number; rules: unknown };
    expect(Math.abs(saved.until - (Date.now() + 3_600_000))).toBeLessThan(60_000);
    expect(saved.rules).toEqual([{ category: "earthquake", level: "warning" }]);
    repl.close();
    // (c) 続けて 2 つの変更（1 つ目の保存が終わる前に 2 つ目）: 変えた欄だけを重ね、ほかの欄を残す
    writeConfig({ region: "栃木県宇都宮市" });
    ({ repl } = start(settingsOf()));
    await type("notify eew off", "sound off");
    await repl.idle();
    expect(readConfig()).toEqual({ region: "栃木県宇都宮市", notify: { eew: false }, sound: false });
    repl.close();
    // (d) status・display on・retry の文
    const host = fakeHost({ failedAttempts: 2, connection: "disconnected" });
    ({ repl } = start(settingsOf(), undefined, host));
    stdout = "";
    await type("status", "display on", "retry");
    expect(stdout).toBe("\n  dmdata.jp との接続:\n  状態: 切断\n  socketId: 77\n  繋ぎ直しの試行: #2\n  ミュート: なし\n\n"
      + "  情報ディスプレイのポート 7789 は使われています\n  既に接続中です。\n");
    repl.close();
    // (e) mute 1h の後に設定ファイルから起こし直しても mute のまま。時間なしの mute も同じで until は null
    for (const line of ["mute 1h eew:critical,eew:warning,tsunami:critical", "mute"]) {
      ({ repl } = start(settingsOf()));
      await type(line);
      await repl.idle();
      repl.close();
      const file = fromFile();
      expect([file.mute?.until === null, file.mute?.rules]).toEqual(line === "mute" ? [true, []] : [false, [{ category: "eew", level: "critical" }, { category: "eew", level: "warning" }, { category: "tsunami", level: "critical" }]]);
      ({ repl, gate } = start(notificationSettingsFrom(file, clock), file.mute));
      expect(gate(quake("critical")).allow).toBe(false);
      await repl.idle();
      expect(fromFile().mute).toEqual(file.mute);
      repl.close();
    }
    // (f) 終わりを過ぎた mute は解けた扱いで、起動の後に欄が消える
    writeConfig({ mute: { until: clock().wallTimeMs - 1, rules: [] } });
    ({ repl, gate } = start(notificationSettingsFrom(fromFile(), clock), fromFile().mute));
    expect(gate(quake("critical")).allow).toBe(true);
    await repl.idle();
    expect(readConfig()).toEqual({});
    repl.close();
    // (g) mute off の保存で欄が消える
    ({ repl } = start(settingsOf()));
    await type("mute 1h", "mute off");
    await repl.idle();
    expect(readConfig()).not.toHaveProperty("mute");
    repl.close();
    // (h) 読み戻しは mute の形の外を断る
    expect(checkSettings({ mute: { until: "x", rules: [] } }).ok).toBe(false);
    expect(checkSettings({ mute: { until: null, rules: [{ category: "bogus", level: "critical" }] } }).ok).toBe(false);
    // (i) mute 1h の後の mute 2h は、1 時間を過ぎても古い timer に解かれない
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    ({ repl, gate } = start(settingsOf()));
    await type("mute 1h", "mute 2h");
    advance(3_600_001);
    vi.advanceTimersByTime(3_600_001);
    expect(gate(quake("critical")).allow).toBe(false);
    await repl.idle();
    expect(Math.abs((readConfig().mute as { until: number }).until - (Date.now() + 7_200_000))).toBeLessThan(60_000);
    repl.close();
  });
});

// 【発注 3】runRepl の新しい欄（AC26 (2)）。control は値を変える関数の呼び出しを記録する（promptLabel は入力の行の文字を作るだけで、T17 が見る）。
type ReplOptions = Parameters<typeof runRepl>[0];
function fakeControl() {
  const calls: unknown[][] = [];
  const control: ReplOptions["control"] = {
    setSummaryInterval: (minutes) => { calls.push(["setSummaryInterval", minutes]); }, summaryNow: () => { calls.push(["summaryNow"]); },
    setTipInterval: (minutes) => { calls.push(["setTipInterval", minutes]); }, setEewLog: (enabled, fields) => { calls.push(["setEewLog", enabled, fields]); },
    clear: () => { calls.push(["clear"]); }, promptLabel: () => "FlEq> ", promptFault: () => null,
  };
  return { calls, control };
}
function terminalOptions(control = fakeControl().control): Pick<ReplOptions, "control" | "drained" | "initial"> {
  return { control, drained: () => true, initial: { summaryMinutes: 0, tipMinutes: 30, clock: "elapsed", eewLog: false, eewLogFields: {} } };
}

describe("P3-CLI-REPL-001 発注 3 の 5 入口と一覧・状態の表示", () => {
  // P3-CLI-T14 acceptance (AC21・AC25・AC24)
  it("5 入口と、見せるだけになった notify の形が期待の typed command になる", () => {
    const cases: [string, ReplCommand][] = [
      ["summary", { kind: "summary", action: { kind: "show" } }], ["summary on", { kind: "summary", action: { kind: "on", minutes: 10 } }],
      ["summary ON 30", { kind: "summary", action: { kind: "on", minutes: 30 } }], ["summary off", { kind: "summary", action: { kind: "off" } }],
      ["summary now", { kind: "summary", action: { kind: "now" } }], ["eewlog", { kind: "eewlog", action: { kind: "show" } }],
      ["ewlg on", { kind: "eewlog", action: { kind: "enabled", enabled: true } }], ["eewlog off", { kind: "eewlog", action: { kind: "enabled", enabled: false } }],
      ["eewlog fields", { kind: "eewlog", action: { kind: "fields" } }], ["eewlog fld", { kind: "eewlog", action: { kind: "fields" } }],
      ["eewlog fields magnitude off", { kind: "eewlog", action: { kind: "field", field: "magnitude", enabled: false } }],
      ["eewlog fld Magnitude", { kind: "eewlog", action: { kind: "field", field: "magnitude", enabled: null } }],
      ["tipinterval", { kind: "tipinterval", minutes: null }], ["tint 15", { kind: "tipinterval", minutes: 15 }], ["tipinterval 0", { kind: "tipinterval", minutes: 0 }],
      ["clock", { kind: "clock", mode: null }], ["clock now", { kind: "clock", mode: "clock" }], ["CLOCK UPTIME", { kind: "clock", mode: "uptime" }],
      ["clock elapsed", { kind: "clock", mode: "elapsed" }], ["clear", { kind: "clear" }], ["cls", { kind: "clear" }], ["clear foo", { kind: "clear" }],
      ["notify eq", { kind: "notify", action: { kind: "category", category: "earthquake", enabled: null } }], ["notify all", { kind: "notify", action: { kind: "show" } }],
      ["notify connection off", { kind: "notify", action: { kind: "category", category: "connection", enabled: false } }],
      ["notify all:off", { kind: "notify", action: { kind: "all", enabled: false } }],
    ];
    for (const [line, expected] of cases) expect(parseReplLine(line), line).toEqual({ kind: "command", command: expected });
  });

  // P3-CLI-T15 contractBoundary (AC21・AC24)
  it("5 入口の変えられない行は旧築の文の 1 行だけを出し、control も通知の設定も設定ファイルも変えない", async () => {
    writeConfig({ apiKey: "k0" });
    const before = readFileSync(configFile());
    const { calls, control } = fakeControl();
    const settings = settingsOf();
    const { clock } = fakeClock();
    const repl = runRepl({ host: fakeHost(), settings, savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions(control) });
    const summaryRange = "  summary on の間隔は 1〜1440 の整数（分）で指定してください。", summaryUsage = "  使い方: summary on [N] / summary off / summary now";
    const eewUsage = "  使い方: eewlog on/off / eewlog fields / eewlog fields <field> [on|off]", tip = "  tipinterval は 0〜1440 の整数を指定してください。";
    const lines: [string, string][] = [
      ["summary on 0", summaryRange], ["summary on 1441", summaryRange], ["summary on 1e3", summaryRange], ["summary maybe", summaryUsage], ["summary on 5 x", summaryUsage],
      ["eewlog maybe", eewUsage],
      ["eewlog fields bogus", "  不明な項目: bogus (有効: hypocenter, originTime, coordinates, magnitude, forecastIntensity, maxLgInt, forecastAreas, lgIntensity, isPlum, hasArrived, diff, maxIntChangeReason)"],
      ["eewlog fields magnitude maybe", eewUsage], ["tipinterval 1441", tip], ["tipinterval -1", tip], ["tipinterval 0x10", tip], ["tipinterval 5 6", tip],
      ["clock later", "  elapsed, now, uptime のいずれかを指定してください。"],
      ["mute connection:critical", "  使い方: mute / mute <時間> / mute [<時間>] <category>:<normal|warning|critical>[,...] / mute off（時間の例: 30m, 1h, 90s）"],
    ];
    for (const [line, message] of lines) {
      stdout = "";
      await type(line);
      expect(stdout, line).toBe(`${message}\n`);
    }
    await repl.idle();
    expect(calls).toEqual([]);
    expect(settings).toEqual(settingsOf());
    expect(readFileSync(configFile()).equals(before)).toBe(true);
    repl.close();
  });

  // P4-NC-T06 受入（P4-NC-AC05）: 使えない道具の行は、ミュートの行の位置のすぐ下で、分野の行の前。無ければ出さない。
  it("P4-NC-T06 notify の一覧に、使えない通知の道具を 1 行ずつ出す", async () => {
    const { clock } = fakeClock(), control = fakeControl().control;
    const head = async (unavailableChannels: HostStatus["unavailableChannels"], muted: boolean) => {
      const settings: NotificationSettings = { ...settingsOf(), mute: muted ? { endsAtMonotonicMs: null, until: null, rules: [] } : null };
      const repl = runRepl({ host: fakeHost({ unavailableChannels }), settings, savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
        terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions(control) });
      stdout = "";
      await type("notify");
      const all = stdout;
      stdout = "";
      await type("notify all");
      expect(stdout).toBe(all);
      await repl.idle();
      repl.close();
      return all.slice(0, all.indexOf("  eew "));
    };
    expect(await head(undefined, false)).toBe("\n  通知設定:\n\n");
    expect(await head(["desktop"], false)).toBe("\n  通知設定:\n  デスクトップ通知: 使用不可\n\n");
    expect(await head(["desktop", "sound"], true)).toMatch(/^\n {2}通知設定:\n {2}\(ミュート中: [^\n]+\n {2}デスクトップ通知: 使用不可\n {2}音声通知: 使用不可\n\n$/);
  });

  // P3-CLI-T16 acceptance (AC22・AC25・AC26・AC24)。1 振る舞い 1 it。初めの値は 定期要約 0・tips 30・elapsed・EEW ログ off・項目 {}。
  // 返事を出し終えてから保存の終わりを待って閉じる（保存を残すと、片付けの後に利用者の設定の場所へ書く）。
  const t16 = () => {
    writeConfig({ region: "栃木県宇都宮市" });
    const { calls, control } = fakeControl();
    const settings = settingsOf();
    const repl = runRepl({ host: fakeHost(), settings, savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions(control) });
    const said = async (...lines: string[]) => { stdout = ""; calls.length = 0; await type(...lines); return stdout; };
    return { calls, settings, said, done: async () => { await repl.idle(); repl.close(); } };
  };

  it("T16 (a) summary は setSummaryInterval を呼んで旧築の文を返し、now は要約の 1 行だけ", async () => {
    const { calls, said, done } = t16();
    expect(await said("summary on 15")).toBe("  定期要約を ON にしました (15分間隔)。\n");
    expect(calls).toEqual([["setSummaryInterval", 15]]);
    expect(await said("summary")).toBe("  定期要約: ON (15分間隔)\n  使い方: summary on [N] / summary off / summary now\n");
    expect(await said("summary off")).toBe("  定期要約を OFF にしました。\n");
    expect(calls).toEqual([["setSummaryInterval", 0]]);
    expect(await said("summary now")).toBe("");
    expect(calls).toEqual([["summaryNow"]]);
    await done();
  });

  it("T16 (b) tipinterval 0 は setTipInterval(0) と無効化の文", async () => {
    const { calls, said, done } = t16();
    expect(await said("tipinterval 0")).toBe("  待機中ヒントを無効化しました。\n");
    expect(calls).toEqual([["setTipInterval", 0]]);
    await done();
  });

  it("T16 (c) clock の引数なしは旧築どおり順に切り替える（P3-CLI-D-O3-CLOCK=B）", async () => {
    const { said, done } = t16();
    expect(await said("clock now", "clock", "clock", "clock now")).toBe("  プロンプト時計を 現在時刻 に変更しました。\n  プロンプト時計を 稼働時間 に切り替えました。\n"
      + "  プロンプト時計を 経過時間 に切り替えました。\n  プロンプト時計を 現在時刻 に変更しました。\n");
    await done();
  });

  it("T16 (d) eewlog は setEewLog を今の値で呼び、fields <項目> は見せるだけ", async () => {
    const { calls, said, done } = t16();
    await said("eewlog on");
    expect(calls).toEqual([["setEewLog", true, {}]]);
    expect(await said("eewlog fields magnitude off")).toBe("  M値・深さ (magnitude): OFF\n");
    expect(calls).toEqual([["setEewLog", true, { magnitude: false }]]);
    expect(await said("eewlog fields magnitude")).toBe("  M値・深さ (magnitude): OFF（変えるには eewlog fields magnitude on か off）\n");
    expect(calls).toEqual([]);
    await done();
  });

  it("T16 (e) clear は control.clear だけで文を出さない", async () => {
    const { calls, said, done } = t16();
    expect(await said("clear")).toBe("");
    expect(calls).toEqual([["clear"]]);
    await done();
  });

  it("T16 (f) help・?・commands は同じ一覧で、[値] に tipinterval・clock・eewlog と 19 分野の notify", async () => {
    const { said, done } = t16();
    await said("tipinterval 0", "clock now", "eewlog on", "eewlog fields magnitude off");
    const listed = await said("help");
    expect([await said("?"), await said("commands")]).toEqual([listed, listed]);
    for (const value of ["[10/19 ON]", "[無効]", "[現在時刻]", "[ON (11/12項目)]"]) expect(listed).toContain(value);
    await done();
  });

  it("T16 (g) notify <分野> は見せるだけ、notify all は notify と同じ一覧で、最後の分野が connection", async () => {
    const { settings, said, done } = t16();
    expect(await said("notify eq")).toBe("  地震情報 (earthquake): ON（変えるには notify earthquake on か off）\n");
    expect(settings.version).toBe(0);
    const all = await said("notify all");
    expect(all).toBe(await said("notify"));
    expect(all.split("\n").filter((line) => /^ {2}\w+ +\S/.test(line)).at(-1)).toBe("  connection    回線の切断  ON");
    await done();
  });

  it("T16 (h) status の最後の空行の前にミュートの行", async () => {
    const { said, done } = t16();
    const muteLine = (text: string) => text.split("\n").at(-3);
    expect(muteLine(await said("status"))).toBe("  ミュート: なし");
    await said("mute 1h earthquake:warning");
    expect(muteLine(await said("status"))).toBe("  ミュート中: 残り 1時間、条件: 地震情報（警報の音以上）");
    await done();
  });

  it("T16 (i) notify connection off で通知の設定の connection が false", async () => {
    const { settings, said, done } = t16();
    await said("notify connection off");
    expect(settings.notify.connection).toBe(false);
    await done();
  });

  it("T16 (j) 保存は変えた欄だけで、summary は書かない（P3-CLI-D-O3-SUMMARY-SAVE=A）", async () => {
    const { said, done } = t16();
    await said("summary on 15", "tipinterval 0", "clock now", "eewlog on", "eewlog fields magnitude off", "notify connection off", "mute 1h earthquake:warning");
    await done();
    expect(readConfig()).toEqual({ region: "栃木県宇都宮市", waitTipIntervalMin: 0, promptClock: "clock", eewLog: true, eewLogFields: { magnitude: false },
      notify: { connection: false }, mute: { until: expect.any(Number), rules: [{ category: "earthquake", level: "warning" }] } });
  });
});

// 実不具合の再発防止（発注 3 の品質レビュー r1 の G1、発注 2 から）: 閉じた REPL の mute の期限の timer が、後から保存を要求していた。
// 試験の片付けの後に鳴ると、利用者の設定の場所に書く。
it("閉じた REPL は、復元した mute の期限を過ぎても保存を要求せず、設定の file を変えない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { clock, advance } = fakeClock();
  const mute = { until: clock().wallTimeMs + 60_000, rules: [] };
  writeConfig({ region: "栃木県宇都宮市", mute });
  const before = readFileSync(configFile());
  const checked = checkSettings(readConfig());
  if (!checked.ok) throw new Error(checked.reason);
  const repl = runRepl({ host: fakeHost(), settings: notificationSettingsFrom(checked.settings, clock), savedMute: mute, displayPort: 7789, clock, onClose: () => {},
    terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
  repl.close();
  advance(60_001);
  vi.advanceTimersByTime(60_001);
  for (let index = 0; index < 20; index++) await turn();
  await repl.idle();
  expect(readFileSync(configFile()).equals(before)).toBe(true);
});

// P3-RC-T01・T03: node:fs/promises の readFile を 1 回ずつ止める（止めが無いときは素通し）。returned は止めた読みが返り終えた数。
const reads = vi.hoisted(() => ({ stall: false, waiting: [] as (() => void)[], returned: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = async (...args: Parameters<typeof actual.readFile>): ReturnType<typeof actual.readFile> => {
    if (!reads.stall) return actual.readFile(...args);
    await new Promise<void>((done) => { reads.waiting.push(done); });
    try { return await actual.readFile(...args); } finally { reads.returned += 1; }
  };
  return { ...actual, readFile };
});

describe("P3-REPL-CLOSED-001 閉じた REPL の残りの出力", () => {
  afterEach(() => { reads.stall = false; reads.waiting.splice(0).forEach((go) => { go(); }); reads.returned = 0; });
  const start = () => runRepl({ host: fakeHost(), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
    terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
  const reached = async () => { while (reads.waiting.length === 0) await turn(); };

  // P3-RC-T01 regression (AC01): 実不具合の再発防止。閉じた後に読み終えた config の一覧が終了の途中の端末に出ていた。
  it("config の読みの最中に閉じた REPL は、読み終えても一覧を出さない", async () => {
    writeConfig({ region: "栃木県宇都宮市" });
    const repl = start();
    reads.stall = true;
    mocks.readline!.line("config");
    await reached();
    stdout = "";
    repl.close();
    reads.stall = false;
    reads.waiting.shift()!();
    while (reads.returned === 0) await turn();
    for (let index = 0; index < 20; index++) await turn();
    expect(stdout).toBe("");
  });

  // P3-RC-T03 contractBoundary (AC03 (2)): 持つのは最後の 1 回の保存の結果だけ。
  it("閉じた後の 1 回目の保存が失敗し、予約済みの 2 回目が成功したら、idle は null で何も出さない", async () => {
    mkdirSync(join(tmp, "fleq-next"), { recursive: true });
    writeFileSync(configFile(), "{");
    const repl = start();
    reads.stall = true;
    mocks.readline!.line("notify eew off");
    await reached();
    await type("notify eew on");
    stdout = "";
    repl.close();
    reads.waiting.shift()!();
    await reached();
    writeConfig({ region: "栃木県宇都宮市" });
    reads.stall = false;
    reads.waiting.shift()!();
    expect(await repl.idle()).toBeNull();
    expect(stdout).toBe("");
    expect(readConfig()).toEqual({ region: "栃木県宇都宮市", notify: { eew: true } });
  });
});

describe("P4-UW3-T02 retry の返事の語（P4-USER-WORDS-003 AC02）", () => {
  // P4-UW3-T02 regression (AC02): 実不具合の再発防止。retry の返事だけが「再接続」で、3-1 の語の表の「繋ぎ直す」と食い違っていた。
  it("繋ぎ直しを始めた retry は「繋ぎ直しを試行中...」と返す", async () => {
    const host = fakeHost();
    host.reconnect.mockReturnValue("started");
    const repl = runRepl({ host, settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    stdout = "";
    await type("retry");
    expect([stdout, host.reconnect.mock.calls.length]).toEqual(["  繋ぎ直しを試行中...\n", 1]);
    repl.close();
  });
});

describe("P4-UW5-T01 help の retry と status の説明（P4-USER-WORDS-005 AC01）", () => {
  // P4-UW5-T01 acceptance (AC01 (1)・(2)): help の字は起動を見ないので、偽の dmdata の起動でも正しい字にするため接続先の名を言わない。
  it("help の retry の行と help status の詳細に dmdata.jp が出ない", async () => {
    const repl = runRepl({ host: fakeHost(), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    stdout = "";
    await type("help", "help status");
    expect(stdout).toContain("retry         接続を繋ぎ直す\n");
    expect(stdout).toContain("\n  接続の状態、socketId、繋ぎ直しを試した回数と、ミュートの状態（残り・条件）を表示します。\n");
    expect(stdout).not.toContain("dmdata.jp");
    repl.close();
  });
});

describe("P4-MUTE-NOTE-001 mute の注意文を門が通すものから書く", () => {
  const eewTry = (channel: "desktop" | "sound") => attempt("U-E", "normal/VXSE43/20240613000000", "critical", channel);
  const tsunamiTry = (channel: "desktop" | "sound") => attempt("U-T", "normal/VTSE41/1", "critical", channel);
  const start = (settings: NotificationSettings, clock = fakeClock().clock) => ({
    repl: runRepl({ host: fakeHost(), settings, savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() }),
    gate: createNotificationGate(settings, clock),
  });

  // P4-MN-T01 regression (AC01): 実不具合（台帳 207）。notify eew off の後の mute eew:critical が「鳴ります」と書いていた。
  it("T01 notify eew off の後の mute eew:critical は M3 を出し、門は段 category で止める", async () => {
    const { repl, gate } = start(settingsOf());
    stdout = "";
    await type("notify eew off", "mute eew:critical");
    expect(stdout).toBe("  緊急地震速報 (eew): OFF\n  通知をミュートしました (mute off まで)。\n"
      + "  ミュートの間は、通知も音も出ません。条件の 緊急地震速報（最も重大な情報の音）は notify で OFF です。\n");
    expect([gate(eewTry("desktop")), gate(eewTry("sound"))].map((verdict) => verdict.allow === false && verdict.stage)).toEqual(["category", "category"]);
    await repl.idle();
    repl.close();
  });

  // P4-MN-T02 acceptance (AC02): 起動の 1 行の後半 S2〜S5 と、時間つきの前半。
  it("T02 起動の 1 行の後半は起動の時の設定で S2〜S5 を書き分ける", async () => {
    const { muteStartLine } = await import("../../src/cli/repl");
    const { now, clock } = fakeClock();
    const rule = (category: LegacyNotifyCategory, level: "warning" | "critical") => ({ category, level });
    const line = (notify: NotificationSettings["notify"], sound: boolean, rules: ReturnType<typeof rule>[], endsAtMonotonicMs: number | null = null) =>
      muteStartLine({ notify, sound, mute: { endsAtMonotonicMs, until: null, rules }, version: 0 }, clock);
    expect(line({ eew: false }, true, [rule("eew", "critical")]))
      .toBe("ミュート中です（mute off まで）。条件の 緊急地震速報（最も重大な情報の音）は notify で OFF なので、通知も音も出ません。");
    const at = new Date(now.wallTimeMs + 3_600_000);
    const until = `${at.getMonth() + 1}月${at.getDate()}日 ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    expect(line({ eew: false }, true, [rule("eew", "critical")], now.monotonicMs + 3_600_000))
      .toBe(`ミュート中です（${until} まで。解除は mute off）。条件の 緊急地震速報（最も重大な情報の音）は notify で OFF なので、通知も音も出ません。`);
    expect(line({ eew: false }, true, [rule("eew", "critical"), rule("earthquake", "warning")]))
      .toBe("ミュート中です（mute off まで）。次に当たる通知は鳴ります: 地震情報（警報の音以上）。緊急地震速報（最も重大な情報の音）は notify で OFF なので出ません。");
    expect(line({}, false, [rule("tsunami", "critical")]))
      .toBe("ミュート中です（mute off まで）。次に当たる通知は出ます（sound off なので音は鳴りません）: 津波情報（最も重大な情報の音）。");
    expect(line({}, false, [rule("tsunami", "critical"), rule("tornado", "warning")]))
      .toBe("ミュート中です（mute off まで）。次に当たる通知は出ます（sound off なので音は鳴りません）: 津波情報（最も重大な情報の音）。竜巻注意情報（警報の音以上）は notify で OFF なので出ません。");
  });

  // P4-MN-T03 acceptance (AC03): mute の後の notify で注意文の字が変わるときだけ、返事の後に 1 行。
  it("T03 条件のある mute の間の notify は、注意文の字が変わるときだけ返事の後に M2・M3 を出す", async () => {
    const { repl, gate } = start(settingsOf());
    const reply = async (line: string) => { stdout = ""; await type(line); return stdout; };
    expect(await reply("mute 1h eew:critical,earthquake:warning")).toBe("  通知を 1時間 ミュートしました。\n"
      + "  ミュートの間も、次に当たる通知は鳴ります: 緊急地震速報（最も重大な情報の音）、地震情報（警報の音以上）。\n");
    expect(await reply("notify eew off")).toBe("  緊急地震速報 (eew): OFF\n"
      + "  ミュートの間も、次に当たる通知は鳴ります: 地震情報（警報の音以上）。緊急地震速報（最も重大な情報の音）は notify で OFF なので出ません。\n");
    expect(await reply("notify weather off")).toBe("  気象警報・注意報 (weather): OFF\n");
    expect(await reply("notify all:off")).toBe("  全通知を無効にしました\n"
      + "  ミュートの間は、通知も音も出ません。条件の 緊急地震速報（最も重大な情報の音）、地震情報（警報の音以上）は notify で OFF です。\n");
    expect(await reply("notify eew on")).toBe("  緊急地震速報 (eew): ON\n"
      + "  ミュートの間も、次に当たる通知は鳴ります: 緊急地震速報（最も重大な情報の音）。地震情報（警報の音以上）は notify で OFF なので出ません。\n");
    expect([gate(eewTry("desktop")).allow, gate(eewTry("sound")).allow]).toEqual([true, true]);
    await repl.idle();
    repl.close();
  });

  // P4-MN-T04 acceptance (AC04): sound off の M4・M5 と、sound on の後の M1。
  it("T04 sound off の間の mute は M4・M5、sound の切替は返事の後に注意文を出す", async () => {
    const { repl, gate } = start(settingsOf());
    const reply = async (line: string) => { stdout = ""; await type(line); return stdout; };
    expect(await reply("sound off")).toBe("  通知音を OFF にしました。\n");
    expect(await reply("mute 1h tsunami:critical")).toBe("  通知を 1時間 ミュートしました。\n"
      + "  ミュートの間も、次に当たる通知は出ます（sound off なので音は鳴りません）: 津波情報（最も重大な情報の音）。\n");
    expect([gate(tsunamiTry("desktop")), gate(tsunamiTry("sound"))].map((verdict) => verdict.allow || verdict.stage)).toEqual([true, "sound"]);
    expect(await reply("sound on")).toBe("  通知音を ON にしました。\n  ミュートの間も、次に当たる通知は鳴ります: 津波情報（最も重大な情報の音）。\n");
    expect(await reply("sound off")).toBe("  通知音を OFF にしました。\n"
      + "  ミュートの間も、次に当たる通知は出ます（sound off なので音は鳴りません）: 津波情報（最も重大な情報の音）。\n");
    expect(await reply("mute 1h tsunami:critical,tornado:warning")).toBe("  通知を 1時間 ミュートしました。\n"
      + "  ミュートの間も、次に当たる通知は出ます（sound off なので音は鳴りません）: 津波情報（最も重大な情報の音）。竜巻注意情報（警報の音以上）は notify で OFF なので出ません。\n");
    await repl.idle();
    repl.close();
  });

  // P4-MN-T05 contractBoundary (AC05 (1)〜(4)): 既定 OFF の分野、条件の無い mute、mute の無い時・明けた後、設定を変えない返事。
  it("T05 既定 OFF の分野は M3、注意文の字が変わらない返事には行を足さない", async () => {
    const reply = async (...lines: string[]) => { stdout = ""; await type(...lines); return stdout; };
    // (1)
    let { repl } = start(settingsOf());
    expect((await reply("mute tornado:warning")).split("\n")[1]).toBe("  ミュートの間は、通知も音も出ません。条件の 竜巻注意情報（警報の音以上）は notify で OFF です。");
    await repl.idle();
    repl.close();
    // (2)
    ({ repl } = start(settingsOf()));
    expect(await reply("mute 30m", "notify eew off", "sound off"))
      .toBe("  通知を 30分 ミュートしました。\n  ミュートの間は、通知も音も出ません。\n  緊急地震速報 (eew): OFF\n  通知音を OFF にしました。\n");
    await repl.idle();
    repl.close();
    // (3) mute の無い時と、条件のある mute が明けた後
    const { clock, advance } = fakeClock();
    ({ repl } = start(settingsOf(), clock));
    expect(await reply("notify eew off")).toBe("  緊急地震速報 (eew): OFF\n");
    await reply("mute 1m eew:critical");
    advance(60_001);
    expect(await reply("notify eew on")).toBe("  緊急地震速報 (eew): ON\n");
    await repl.idle();
    repl.close();
    // (4) 条件のある mute の間でも、設定を変えない返事と条件に関わらない変更には足さない
    ({ repl } = start(settingsOf({ eew: false })));
    await reply("mute eew:critical", "sound off");
    const out = await reply("notify eew off", "notify eew", "notify", "sound", "notify connection off", "notify weather off", "sound off");
    expect(out).toContain("  緊急地震速報 (eew): 既に OFF です\n");
    expect(out.endsWith("  気象警報・注意報 (weather): OFF\n  通知音を OFF にしました。\n")).toBe(true);
    expect(out).not.toContain("ミュートの間");
    await repl.idle();
    repl.close();
  });

  // P4-MN-T06 acceptance (AC06): 比べの場面。通知が出る組だけの時は今と同じ字で、門も通す。
  it("T06 空の設定の mute eew:critical は今と同じ M1・S1 で、門は通す", async () => {
    const { muteStartLine } = await import("../../src/cli/repl");
    const settings = settingsOf(), { clock } = fakeClock();
    const { repl, gate } = start(settings, clock);
    stdout = "";
    await type("mute eew:critical");
    expect(stdout).toBe("  通知をミュートしました (mute off まで)。\n  ミュートの間も、次に当たる通知は鳴ります: 緊急地震速報（最も重大な情報の音）。\n");
    expect(muteStartLine(settings, clock)).toBe("ミュート中です（mute off まで）。次に当たる通知は鳴ります: 緊急地震速報（最も重大な情報の音）。");
    expect([gate(eewTry("desktop")).allow, gate(eewTry("sound")).allow]).toEqual([true, true]);
    await repl.idle();
    repl.close();
  });
});

describe("P4-REPL-SAVE-OVERLAY-001 REPL の保存が重ねる欄", () => {
  type Config = Record<string, unknown>;
  // 1 回の起動: lines を 1 行ずつ打って保存を待つ → 別の端末の代わりに設定ファイルを書き換える（null は消す）→ last を打って保存を待つ。
  type Session = readonly [lines: readonly string[], edit: (file: Config) => Config | null, last: string];
  const REGION = { region: "栃木県宇都宮市" };
  const CRITICAL = [{ category: "eew", level: "critical" }];
  const { now, clock } = fakeClock();
  const play = async (before: Config, ...sessions: readonly Session[]): Promise<Config> => {
    writeConfig(before);
    for (const [lines, edit, last] of sessions) {
      const checked = checkSettings(readConfig());
      if (!checked.ok) throw new Error(checked.reason);
      const { notify, eewLogFields = {} } = checked.settings, options = terminalOptions();
      const repl = runRepl({ host: fakeHost(), settings: settingsOf({ ...notify }), savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
        terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...options, initial: { ...options.initial, eewLogFields } });
      for (const line of lines) {
        const unsaved = readFileSync(configFile(), "utf8");
        await type(line);
        await repl.idle();
        // 保存が失敗していると、書けた欄の扱いを確かめないまま合格しうる。保存は整形して書くので、値が同じ「mute off」でも中身の字が変わる。
        expect(readFileSync(configFile(), "utf8"), `${line} の保存`).not.toBe(unsaved);
      }
      const edited = edit(readConfig());
      if (edited == null) rmSync(configFile()); else writeConfig(edited);
      await type(last);
      await repl.idle();
      repl.close();
    }
    return readConfig();
  };

  // P4-RSO-T01 regression (AC01・AC04): 実不具合（台帳 208）の再発防止。書けた欄を、後の別の欄の保存が書き直していた。
  it.each<readonly [string, Session, Config]>([
    ["(1) eewLog を true に", [["eewlog off"], (file) => ({ ...file, eewLog: true }), "clock now"], { ...REGION, eewLog: true, promptClock: "clock" }],
    ["(2) eewLog の欄を消す", [["eewlog off"], () => REGION, "clock now"], { ...REGION, promptClock: "clock" }],
    ["(3) waitTipIntervalMin を 30 に", [["tipinterval 10"], (file) => ({ ...file, waitTipIntervalMin: 30 }), "clock now"], { ...REGION, waitTipIntervalMin: 30, promptClock: "clock" }],
    ["(4) 設定ファイルを消す", [["eewlog off"], () => null, "clock now"], { promptClock: "clock" }],
    ["(5) promptClock を elapsed に", [["clock now"], (file) => ({ ...file, promptClock: "elapsed" }), "tipinterval 10"], { ...REGION, promptClock: "elapsed", waitTipIntervalMin: 10 }],
  ])("P4-RSO-T01 書けた欄の後の別の端末の変更は、別の欄の保存の後も残る: %s", async (_name, session, after) => {
    expect(await play(REGION, session)).toEqual(after);
  });

  // P4-RSO-T04 acceptance (AC03): 比べの場面。REPL が触らない欄は残り、後で打ち直した値は別の端末の前の変更の上に書く。
  it("P4-RSO-T04 触らない欄は別の端末の値のまま、打ち直した欄は REPL の値になる", async () => {
    expect(await play(REGION, [[], (file) => ({ ...file, eewLog: true }), "clock now"])).toEqual({ ...REGION, eewLog: true, promptClock: "clock" });
    expect(await play(REGION, [["eewlog off"], (file) => ({ ...file, eewLog: true }), "eewlog off"])).toEqual({ ...REGION, eewLog: false });
  });

  // P4-RSO-T05 contractBoundary (AC08): notify・mute・sound は直す前と同じく、REPL が変えた分を保存のたびに書く。(8) は eewLogFields も同じであること。
  it.each<readonly [string, Config, readonly Session[], Config]>([
    ["(1) sound off", {}, [[["sound off"], (file) => ({ ...file, sound: true }), "clock now"]], { sound: false }],
    ["(2) notify eew on", { notify: { eew: false } }, [[["notify eew on"], (file) => ({ ...file, notify: { eew: false } }), "clock now"]], { notify: { eew: true } }],
    ["(3) notify eew off", {}, [[["notify eew off"], (file) => ({ ...file, notify: { eew: true } }), "clock now"]], { notify: { eew: false } }],
    ["(4) mute eew:critical", {}, [[["mute eew:critical"], (file) => ({ ...file, mute: { until: null, rules: [] } }), "clock now"]], { mute: { until: null, rules: CRITICAL } }],
    ["(5) mute off", {}, [[["mute off"], (file) => ({ ...file, mute: { until: null, rules: [] } }), "clock now"]], {}],
    ["(6) mute 1h", {}, [[["mute 1h"], () => REGION, "clock now"]], { mute: { until: now.wallTimeMs + 3_600_000, rules: [] } }],
    ["(7) notify の変えた分野と変えない分野", { notify: { eew: false, earthquake: true } },
      [[["notify eew on", "notify tsunami off"], (file) => ({ ...file, notify: { eew: false, earthquake: false, tsunami: false } }), "clock now"]], { notify: { eew: true, earthquake: false, tsunami: false } }],
    ["(8) 起動し直した後の eewlog fields が sound を書く", {}, [[["eewlog fields magnitude off"], (file) => ({ ...file, eewLogFields: { magnitude: true } }), "clock now"],
      [["sound on"], (file) => ({ ...file, sound: false }), "eewlog fields magnitude on"]], { eewLogFields: { magnitude: true }, sound: true }],
  ])("P4-RSO-T05 notify・mute・sound は REPL の値を書く: %s", async (_name, before, sessions, after) => {
    expect(await play({ ...REGION, ...before }, ...sessions)).toEqual({ ...REGION, promptClock: "clock", ...after });
  });
});

describe("P4-TERMINAL-WORDS-001 notify の一覧", () => {
  // P4-TW-T01 regression (AC01): 実不具合の再発防止。14 字以上の名前と日本語がつながって出ていた。lgObservation は境界の 13 字。
  it("P4-TW-T01 14 字以上の名前の後にも空白が 1 つある", async () => {
    const repl = runRepl({ host: fakeHost(), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    await type("notify");
    await repl.idle();
    repl.close();
    expect(stdout.split("\n").filter((line) => /^ {2}(lgObservation|weatherWarningTimeseries|weatherExplanation|typhoon)/.test(line))).toEqual([
      "  lgObservation 長周期地震動  ON (lgob)",
      "  weatherWarningTimeseries 気象警報・注意報時系列  OFF (wwt)",
      "  weatherExplanation 気象解説情報  OFF (we)",
      "  typhoonAnalysis 台風解析・予報情報  OFF (ta)",
      "  typhoonProbability 台風の暴風域に入る確率  OFF",
    ]);
  });
});

describe("P4-TERMINAL-MARKS-001 help の下位操作の一覧", () => {
  // P4-TMK-T02 regression (AC02): 実不具合の再発防止。10 字以上の見出しと説明がつながって出ていた。<0-1440> は境界の 8 字。
  it("P4-TMK-T02 長い見出しの後にも空白が 1 つあり、短い見出しの行は変わらない", async () => {
    const repl = runRepl({ host: fakeHost(), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    await type("help notify", "help mute", "help tipinterval");
    await repl.idle();
    repl.close();
    expect(stdout.split("\n").filter((line) => /^ {6}[├└]─ </.test(line))).toEqual([
      "      ├─ <category> 今の状態の表示 / on / off",
      "      ├─ <category>:<level> 条件に当たる通知だけ鳴らしてミュート",
      "      ├─ <duration> 指定時間ミュート (例: 30m, 1h)",
      "      └─ <0-1440>  ヒント間隔を分で変更 (0で無効)",
    ]);
  });
});

describe("P4-HELP-NOTIFY-WORDS-001 help notify の説明と使い方の行", () => {
  // P4-HNW-T01 acceptance (AC01・AC02): 作者が選んだ字（2026-12-20）。打ち間違いの使い方の行は P3-CLI-T09 が照らす。
  it("P4-HNW-T01 help notify の説明と、notify・notify all の一覧の最後の使い方の行が、作者の選んだ字で出る", async () => {
    const repl = runRepl({ host: fakeHost(), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
      terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
    await type("help notify");
    await repl.idle();
    const help = stdout;
    stdout = "";
    await type("notify", "notify all");
    await repl.idle();
    repl.close();
    expect(help.split("\n")).toEqual([
      "",
      "  notify — 通知設定の表示・切替 (例: notify eew on)",
      "",
      "  notify: 全分野の ON・OFF を一覧表示",
      "    notify all: notify と同じ（一覧を出すだけで、設定は変えない）",
      "    notify <category>: その分野が ON か OFF かを表示",
      "    notify <category> on / off: その分野の通知を ON / OFF にする",
      "    notify all:on / all:off: 全分野の通知を ON / OFF にする",
      "    カテゴリ: eew, earthquake, tsunami, seismicText, nankaiTrough, lgObservation, volcano, weather, tornado, briefing, earlyWeather, weatherWarningTimeseries, climateInfo, weatherExplanation, heatAlert, typhoonAnalysis, typhoonProbability, floodForecast, connection",
      "",
      "      ├─ <category> 今の状態の表示 / on / off",
      "      ├─ all:off   全カテゴリを無効にする",
      "      └─ all:on    全カテゴリを有効にする",
      "",
      "",
    ]);
    const usage = "  使い方: notify [all] / notify <category> [on|off] / notify all:on|all:off";
    expect(stdout.split("\n").filter((line) => line.startsWith("  使い方"))).toEqual([usage, usage]);
  });
});

describe("P4-OWNER-STOP-STATE-001 status の停止の行", () => {
  // P4-OSS-T05 acceptance (P4-OSS-AC04)
  it("P4-OSS-T05 急ぐ側の owner が止まっている間は、ミュートの行のすぐ上に停止の 2 行が出る（切断中も同じ置き場）", async () => {
    const from = new Date(2026, 10, 3, 21, 12, 0).getTime();
    const urgent: HostStatus["ownerFaults"] = [{ place: "urgent", kind: "stopped", fromWallMs: from }];
    const shown = async (status: Partial<HostStatus>) => {
      const repl = runRepl({ host: fakeHost({ ownerFaults: urgent, ...status }), settings: settingsOf(), savedMute: undefined, displayPort: 7789, clock: fakeClock().clock, onClose: () => {},
        terminal: { output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {} }, ...terminalOptions() });
      stdout = "";
      await type("status");
      repl.close();
      return stdout.split("\n");
    };
    const stop = ["  緊急地震速報などの処理: 21:12:00 から停止中", "  FlEq を起動し直してください。", "  ミュート: なし", "", ""];
    expect(await shown({ socketId: 25031 })).toEqual(["", "  dmdata.jp との接続:", "  状態: 接続中", "  socketId: 25031", ...stop]);
    expect(await shown({ connection: "disconnected", socketId: null, failedAttempts: 2 })).toEqual(["", "  dmdata.jp との接続:", "  状態: 切断", "  繋ぎ直しの試行: #2", ...stop]);
    // P4-RF-T08 受入条件（P4-RF-AC05 (7)）: 止まった場所と応答しない場所の全部を渡された順に並べ、最後の 1 行は停止が 1 つでもあれば今の字。
    const faults = (ownerFaults: HostStatus["ownerFaults"]) => shown({ socketId: null, ownerFaults }).then((lines) => lines.slice(3, -3));
    expect(await faults([{ place: "urgent", kind: "unresponsive", fromWallMs: from }, { place: "seismic", kind: "stopped", fromWallMs: from },
      { place: "weatherCurrent", kind: "stopped", fromWallMs: from }, { place: "deferred", kind: "unresponsive", fromWallMs: from }])).toEqual([
      "  緊急地震速報などの処理: 21:12:00 から応答なし", "  地震の処理: 21:12:00 から停止中", "  気象警報の処理: 21:12:00 から停止中",
      "  洪水などの処理: 21:12:00 から応答なし", "  FlEq を起動し直してください。"]);
    expect(await faults([{ place: "deferred", kind: "unresponsive", fromWallMs: from }])).toEqual(["  洪水などの処理: 21:12:00 から応答なし", "  続く時は FlEq を起動し直してください。"]);
    expect(await faults([])).toEqual([]);
  });
});

describe("P4-CLOCK-MUTE-001 dmdata の時刻で数えるミュートの終わり", () => {
  const SECOND = 1_000, MINUTE = 60_000, HOUR = 3_600_000;
  // truth は本当の時刻、behindMs は手元の時計の遅れ。単調な時計の読みには端数がある（AC03 (4)）。
  const machine = (behindMs: number) => {
    const at = { truthMs: Date.parse("2026-01-10T14:02:00Z"), behindMs, monotonicMs: 1_000_000.25 };
    const clock = (): ClockReading => ({ wallTimeMs: at.truthMs - at.behindMs, monotonicMs: at.monotonicMs });
    const advance = (ms: number, monotonicMs = ms) => { at.truthMs += ms; at.monotonicMs += monotonicMs; };
    // 答えに tookMs かかり、S の刻は要求の stampedMs 後（Date と同じ秒までの切り捨て）の要求を 1 回。
    const ask = (settings: NotificationSettings, tookMs = 0, stampedMs = 0) => {
      const asked = clock(), serverMs = Math.floor((at.truthMs + stampedMs) / SECOND) * SECOND;
      advance(tookMs);
      receiveDmdataTime(settings, asked, clock(), serverMs);
    };
    return { at, clock, advance, ask };
  };
  type Machine = ReturnType<typeof machine>;
  const allowed = (settings: NotificationSettings, clock: () => ClockReading, level = "critical") => createNotificationGate(settings, clock)(quake(level)).allow;
  const run = (settings: NotificationSettings, clock: () => ClockReading) => runRepl({ host: fakeHost(), settings, savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
    terminal: { output: process.stdout, line: () => {}, bind: () => {} }, ...terminalOptions() });
  // 1 行を打ち、設定の確かめを通した保存の mute を返す。
  const typed = async (settings: NotificationSettings, clock: () => ClockReading, line: string) => {
    const repl = run(settings, clock);
    await type(line);
    await repl.idle();
    repl.close();
    const checked = checkSettings(readConfig());
    if (!checked.ok) throw new Error(checked.reason);
    return checked.settings.mute!;
  };
  // 門が止め続ける長さが、ちょうど leftMs であること。
  const expectLeft = ({ clock, advance }: Machine, settings: NotificationSettings, leftMs: number) => {
    if (leftMs > 0) { advance(leftMs - 1); expect(allowed(settings, clock)).toBe(false); advance(1); }
    expect(allowed(settings, clock)).toBe(true);
  };

  // P4-CM-T01 contractBoundary (AC01・AC02)。until は手元の時計から、dmdataUntil（E）と S は本当の時刻から数えた長さ。
  it.each<readonly [name: string, behindMs: number, saved: readonly [until: number, dmdataUntil: number | null], times: readonly number[], leftMs: number]>([
    ["S が終わりの 1 ms 前なら 1 ms 後に解ける", HOUR, [58 * MINUTE, -2 * MINUTE], [-2 * MINUTE - 1], 1],
    ["S が終わりちょうどならその場で通る", HOUR, [58 * MINUTE, 0], [0], 0],
    ["S が終わりの後ならその場で通る", HOUR, [58 * MINUTE, -2 * MINUTE], [0], 0],
    ["1 時間遅れの時計の残り 58 分が 28 分になる", HOUR, [58 * MINUTE, 28 * MINUTE], [0], 28 * MINUTE],
    ["2 回目の S が遅い答えになっても延びない", HOUR, [58 * MINUTE, 28 * MINUTE], [0, -10 * MINUTE], 28 * MINUTE],
    ["時計が正しい時は変わらない", 0, [28 * MINUTE, 28 * MINUTE], [0], 28 * MINUTE],
    ["dmdataUntil の無いミュートは until を S と比べない", HOUR, [58 * MINUTE, null], [0], 58 * MINUTE],
  ])("P4-CM-T01 %s", (_name, behindMs, [until, dmdataUntil], times, leftMs) => {
    const pc = machine(behindMs), { at, clock } = pc, now = clock();
    const settings = notificationSettingsFrom({ mute: { until: now.wallTimeMs + until, ...(dmdataUntil == null ? {} : { dmdataUntil: at.truthMs + dmdataUntil }), rules: [] } }, clock);
    for (const time of times) receiveDmdataTime(settings, now, now, at.truthMs + time);
    expectLeft(pc, settings, leftMs);
  });

  it("P4-CM-T01 この起動で打った mute 1h と時間なしのミュートは変わらず、条件つきは終わりだけが変わる", async () => {
    let pc = machine(HOUR), settings = settingsOf();
    pc.ask(settings); // S を知っている時だけ、保存に dmdataUntil が入る
    expect(await typed(settings, pc.clock, "mute 1h")).toHaveProperty("dmdataUntil");
    receiveDmdataTime(settings, pc.clock(), pc.clock(), pc.at.truthMs + 5 * HOUR);
    expectLeft(pc, settings, HOUR);
    pc = machine(HOUR);
    settings = notificationSettingsFrom({ mute: { until: null, rules: [] } }, pc.clock);
    pc.ask(settings);
    pc.advance(48 * HOUR);
    expect(allowed(settings, pc.clock)).toBe(false);
    pc = machine(HOUR);
    settings = notificationSettingsFrom({ mute: { until: pc.clock().wallTimeMs + 58 * MINUTE, dmdataUntil: pc.at.truthMs + 28 * MINUTE, rules: [{ category: "earthquake", level: "critical" }] } }, pc.clock);
    pc.ask(settings);
    expect([allowed(settings, pc.clock), allowed(settings, pc.clock, "warning")]).toEqual([true, false]);
    pc.advance(28 * MINUTE);
    expect(allowed(settings, pc.clock, "warning")).toBe(true);
  });

  // P4-CM-T03 contractBoundary (AC03)
  it("P4-CM-T03 1 時間遅れの時計で打った mute 1h は、起動し直しても S の有無によらず続く", async () => {
    const pc = machine(HOUR), { at, clock, advance, ask } = pc, settings = settingsOf();
    const serverMs = at.truthMs;
    ask(settings);
    advance(2_000, 2_000.5);
    const wallTimeMs = clock().wallTimeMs, endMs = at.truthMs + HOUR;
    const mute = await typed(settings, clock, "mute 1h");
    expect(mute).toEqual({ until: wallTimeMs + HOUR, dmdataUntil: serverMs + 2_000 + SECOND + HOUR, rules: [] });
    advance(10 * MINUTE);
    const without = notificationSettingsFrom({ mute }, clock), withTime = notificationSettingsFrom({ mute }, clock);
    ask(withTime);
    advance(endMs - at.truthMs - 1);
    expect([allowed(without, clock), allowed(withTime, clock)]).toEqual([false, false]);
    advance(1);
    expect([allowed(without, clock), allowed(withTime, clock)]).toEqual([true, true]);
  });

  it("P4-CM-T03 答えが 10 秒遅れて届いた後に打っても、起動し直しの計り直しで本当の終わりより早く解けない", async () => {
    const pc = machine(HOUR), { clock, advance, ask } = pc, settings = settingsOf();
    ask(settings, 10 * SECOND);
    const mute = await typed(settings, clock, "mute 1m");
    advance(52 * SECOND);
    const restarted = notificationSettingsFrom({ mute }, clock);
    ask(restarted);
    expectLeft(pc, restarted, 8 * SECOND);
  });

  it("P4-CM-T03 覚える S は 1 つで、休止も矛盾も無い時だけ、先に得た速い答えを残す", async () => {
    // 2 つ目の S を受けた時に mute 1m を打つ。余りは、dmdataUntil が本当の終わりより後ろにある長さ。
    const slack = async (between: (pc: Machine, settings: NotificationSettings) => void) => {
      const pc = machine(HOUR), settings = settingsOf();
      pc.ask(settings);
      between(pc, settings);
      return (await typed(settings, pc.clock, "mute 1m")).dmdataUntil! - (pc.at.truthMs + MINUTE);
    };
    // 後の答えに 11 秒かかり、S の刻が要求の 10 秒後: 後の S で数えると余りは 11 秒、速い方なら 1 秒。
    expect(await slack((pc, settings) => { pc.advance(SECOND); pc.ask(settings, 11 * SECOND, 10 * SECOND); })).toBe(SECOND);
    // 5 秒の休止（単調な時計だけが止まる）を挟むと、後の S で数える。
    expect(await slack((pc, settings) => { pc.advance(5 * SECOND, 0); pc.ask(settings, 11 * SECOND); })).toBe(SECOND);
    // 前の S から数えた「今」（本当の今 ＋ 1 秒）が、後の S より前。
    expect(await slack((pc, settings) => { pc.advance(SECOND); pc.ask(settings, 0, 3 * SECOND); })).toBe(4 * SECOND);
  });

  it("P4-CM-T03 時計が合った後に打ち、また 1 時間遅れで起こし直しても、打った長さで解ける（AC03 の場面 2）", async () => {
    const pc = machine(HOUR), { at, clock, advance, ask } = pc, settings = settingsOf();
    ask(settings);
    advance(5 * MINUTE);
    at.behindMs = 0;
    const mute = await typed(settings, clock, "mute 1h");
    advance(17 * MINUTE);
    at.behindMs = HOUR;
    const restarted = notificationSettingsFrom({ mute }, clock);
    ask(restarted);
    expectLeft(pc, restarted, 43 * MINUTE + SECOND);
  });

  it("P4-CM-T03 dmdataUntil は、時計が進んでいれば until と同じで、S が無い時と時間なしの時は欄が無い", async () => {
    const ahead = machine(-HOUR), settings = settingsOf();
    ahead.ask(settings);
    const mute = await typed(settings, ahead.clock, "mute 1h");
    expect(mute.dmdataUntil).toBe(mute.until);
    expect(await typed(settings, ahead.clock, "mute")).toEqual({ until: null, rules: [] });
    expect(Object.keys(await typed(settingsOf(), ahead.clock, "mute 1h"))).toEqual(["until", "rules"]);
  });

  it("P4-CM-T03 dmdataUntil の外れた設定は今の mute の欄と同じ字で断り、欄の無い設定は読める", () => {
    const refusedText = checkSettings({ mute: { until: "x", rules: [] } });
    expect(refusedText.ok).toBe(false);
    for (const mute of [{ until: 1, dmdataUntil: 1.5, rules: [] }, { until: 1, dmdataUntil: "1", rules: [] }, { until: 1, dmdataUntil: null, rules: [] }, { until: 1, dmdataUntil: -1, rules: [] }, { until: null, dmdataUntil: 1, rules: [] }])
      expect(checkSettings({ mute }), JSON.stringify(mute)).toEqual(refusedText);
    expect(checkSettings({ mute: { until: 1, rules: [] } })).toMatchObject({ ok: true, settings: { mute: { until: 1, rules: [] } } });
    expect(checkSettings({ mute: { until: 1, dmdataUntil: 2, rules: [] } })).toMatchObject({ ok: true, settings: { mute: { until: 1, dmdataUntil: 2, rules: [] } } });
  });
});
