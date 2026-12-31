import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HostCommandPort } from "../../contracts/p3-cli-repl.types";
import { runCli } from "../../src/cli/cli"; import { parseReplLine } from "../../src/cli/repl"; import { TIP_CATEGORIES } from "../../src/terminal/tips-data"; import { PersistentDiagnosticSink } from "../../src/checkpoint/persistent-diagnostic-sink"; import { nodeDiagnosticFileSystem } from "../../src/runtime/composition-root";

type FakeReadline = { line(text: string): void; close(): void };
const mocks = vi.hoisted(() => ({ startP2Host: vi.fn(), exchange: vi.fn(), answers: [] as (string | (() => string))[], readline: null as FakeReadline | null, attached: false, startup: undefined as unknown }));
vi.mock("../../src/host/host", () => ({ startP2Host: mocks.startP2Host }));
vi.mock("../../src/host/dmdata-rest", () => ({ exchange: mocks.exchange }));
// P3-TO-AC02 の移行: 端末の列（writer の worker）の代わりに、行を同期で process.stdout へ書く（この file の期待は標準出力の文字）。起動画面の行は本物の端末の出力が出す（P3-TL7、startup.test.ts）ので、渡した startup と attach の呼び出しだけを見る。
vi.mock("../../src/terminal/output", () => ({ createTerminalOutput: (options: { startup?: unknown }) => { mocks.startup = options.startup; return {
  sink: { inputDone: () => {} }, output: process.stdout, line: (text: string) => { process.stdout.write(`${text}\n`); }, bind: () => {}, attach: () => { mocks.attached = true; }, close: async () => {}, drained: () => true,
  control: { setSummaryInterval: () => {}, summaryNow: () => {}, setTipInterval: () => {}, setEewLog: () => {}, clear: () => {}, promptLabel: () => "FlEq> ", promptFault: () => null } }; } }));
// T07 の question の答え方はそのまま。REPL（T12）が使う on・setPrompt・prompt と、行と close を試験から起こす口を足した。
vi.mock("node:readline", () => ({
  createInterface: () => {
    const handlers: Record<string, ((text: string) => void)[]> = {};
    let closed = false;
    const fake = {
      question: (_prompt: string, answer: (text: string) => void) => { const next = mocks.answers.shift() ?? ""; answer(typeof next === "function" ? next() : next); },
      on: (event: string, handler: (text: string) => void) => { (handlers[event] ??= []).push(handler); return fake; },
      setPrompt: () => {}, prompt: () => {},
      close: () => { if (closed) return; closed = true; for (const handler of handlers.close ?? []) handler(""); },
      line: (text: string) => { for (const handler of handlers.line ?? []) handler(text); },
    };
    mocks.readline = fake;
    return fake;
  },
}));
// T12 (d)(e): 設定の書き込みを rename の前（一時 file の書き込み）か、rename の後の directory の sync で止める。gate を開けるまで待つ。
const writes = vi.hoisted(() => ({ stall: null as "write" | "directorySync" | null, reached: false, release: () => {}, gate: Promise.resolve() }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args);
    const [, flags] = args;
    if (writes.stall === "write" && flags === "wx") {
      const writeFile = handle.writeFile.bind(handle);
      return Object.assign(handle, { writeFile: async (...rest: Parameters<typeof writeFile>) => { writes.reached = true; await writes.gate; return writeFile(...rest); } });
    }
    if (writes.stall === "directorySync" && flags === "r") {
      const sync = handle.sync.bind(handle);
      return Object.assign(handle, { sync: async () => { writes.reached = true; await writes.gate; return sync(); } });
    }
    return handle;
  };
  return { ...actual, open };
});

const REPO = join(__dirname, "../../..");
const FLEQ = join(REPO, "reconstruction/cli/fleq.mjs");
const VXSE52 = "test__fixtures__32-35_01_02_240613_VXSE52";
let tmp = "";
let stdout = "";
let stderr = "";
const configFile = () => join(tmp, "fleq-next", "config.json");
const legacyDirectory = () => join(tmp, "fleq");
const readConfig = (): Record<string, unknown> => JSON.parse(readFileSync(configFile(), "utf8"));
const writeAt = (directory: string, value: unknown) => { mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, "config.json"), JSON.stringify(value)); };
const clear = () => { stdout = ""; stderr = ""; mocks.attached = false; };
const sigintListeners = () => process.listeners("SIGINT");
// CLI が足した listener だけを直接呼ぶ（process.emit は vitest の handler も起こす）。
const fire = (before: readonly unknown[]) => sigintListeners().filter((listener) => !before.includes(listener)).forEach((listener) => listener("SIGINT"));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "fleq-cli-"));
  vi.stubEnv("XDG_CONFIG_HOME", tmp);
  vi.stubEnv("DMDATA_API_KEY", undefined);
  clear();
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { stderr += String(chunk); return true; });
  mocks.startP2Host.mockReset();
  mocks.exchange.mockReset();
  mocks.exchange.mockResolvedValue({ kind: "answered", status: 200, bytes: new Uint8Array(), date: null, retryAfter: null, contentType: "application/json", text: JSON.stringify({ items: ["telegram.earthquake", "eew.forecast", "eew.warning", "telegram.volcano", "telegram.weather"].map((classification) => ({ classification, isValid: true })) }) }); // P3-NC-AC05 (5): 通常起動は契約の一覧（GET /contract）を取る
  mocks.answers.length = 0;
  writes.stall = null; idles.quitAtOnce = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

describe("P3-CLI-REPL-001 発注 1", () => {
  // P3-CLI-T01 acceptance (AC03・AC08)
  it("config は旧築と別の directory に 0600 で書き、apiKey を伏せて見せ、region を持つ", async () => {
    const listeners = [sigintListeners().length, process.listenerCount("SIGTERM")];
    expect(await runCli(["config", "path"])).toBe(0);
    expect(stdout.trim()).toBe(configFile());
    for (const [key, value] of [["apiKey", "abcdefgh1234"], ["appName", "fleq-new-test"], ["classifications", "telegram.earthquake,eew.forecast"],
      ["displayPort", "7790"], ["region", "栃木県宇都宮市"], ["regionScope", "regionOnly"]]) expect(await runCli(["config", "set", key, value])).toBe(0);
    clear();
    expect(await runCli(["config", "show"])).toBe(0);
    expect(stdout).toContain("apiKey = abcd****1234");
    expect(stdout).toContain("region = 栃木県宇都宮市");
    expect(stdout).toContain("regionScope = regionOnly");
    expect(readConfig()).toMatchObject({ classifications: ["telegram.earthquake", "eew.forecast"], displayPort: 7790 });
    if (process.platform !== "win32") {
      expect(statSync(configFile()).mode & 0o777).toBe(0o600);
      expect(statSync(join(tmp, "fleq-next")).mode & 0o777).toBe(0o700);
    }
    expect(readdirSync(join(tmp, "fleq-next")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await runCli(["config", "unset", "region"])).toBe(0);
    clear();
    await runCli(["config", "show"]);
    expect(stdout).not.toContain("region = ");
    clear();
    expect(await runCli(["config", "keys"])).toBe(0);
    const keys = stdout.split("\n").filter((line) => /^\S/.test(line) && !line.endsWith(":"));
    expect(keys).toHaveLength(17);
    expect(stdout).not.toMatch(/backup|tableWidth/);
    expect(stdout).toContain("sound\n  通知音の有効/無効 (true/false)\n");
    expect([sigintListeners().length, process.listenerCount("SIGTERM")]).toEqual(listeners);
    // P4-TUK-AC04 (5): 比べるのは場所の字だけ。config path は設定を読まず書かないので、本物の置き場を指しても触らない
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    vi.stubEnv("APPDATA", join(tmp, "Roaming"));
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      for (const [platform, directory] of [["darwin", join(homedir(), "Library", "Application Support")], ["win32", join(tmp, "Roaming")], ["linux", join(homedir(), ".config")]]) {
        Object.defineProperty(process, "platform", { ...real, value: platform });
        clear();
        expect(await runCli(["config", "path"])).toBe(0);
        expect(stdout.trim(), platform).toBe(join(directory, "fleq-next", "config.json"));
      }
    } finally { Object.defineProperty(process, "platform", real); }
  });

  // P3-CLI-T02 contractBoundary (AC09・AC02・AC03)
  it("無効な入力は 1 と理由だけで、何も作らず書かず host を呼ばない", async () => {
    const rejected = async (...argv: string[]) => { clear(); expect(await runCli(argv), argv.join(" ")).toBe(1); expect(stderr, argv.join(" ")).not.toBe(""); };
    await rejected("-c", "telegram.earthquake,foo");
    await rejected("-c", " , ");
    await rejected("--display-bind", "::1");
    vi.stubEnv("DMDATA_API_KEY", "env-key-1234"); // 下位の出どころに有効な鍵があっても、明示した空白だけの -k は拒否する
    await rejected("-k", "  ");
    expect(stderr).toContain("空白だけでない文字列"); // appName の欠けではなく、-k の検査で断られたこと
    vi.stubEnv("DMDATA_API_KEY", undefined);
    await rejected("config", "set", "displayPort", "7e3");
    await rejected("config", "set", "backup", "true");
    await rejected("config", "set", "appName", "あいうえおかきくけ");
    expect(existsSync(join(tmp, "fleq-next"))).toBe(false);
    writeAt(legacyDirectory(), { apiKey: "legacy-key-1234" });
    await rejected("config", "set", "displayPort", "70000");
    expect(existsSync(join(tmp, "fleq-next"))).toBe(false);
    writeAt(join(tmp, "fleq-next"), { apiKey: 1 });
    const before = readFileSync(configFile());
    await rejected("config", "show");
    expect(readFileSync(configFile()).equals(before)).toBe(true);
    expect(mocks.startP2Host).not.toHaveBeenCalled();
  });

  // P3-CLI-T03 acceptance (AC04)
  it("今までの fleq の設定は読むだけで、写す key だけを新しい file に 1 回で書く", async () => {
    writeAt(legacyDirectory(), { apiKey: "legacy-key-1234", appName: "fleq-mac", classifications: ["telegram.earthquake", "foo", "telegram.earthquake"], backup: true,
      tableWidth: 80, notify: { weather: true, bogus: true, tsunami: "x" }, displayHost: "0.0.0.0", displayPort: 8000, displayToken: "t12345678" });
    const legacy = join(legacyDirectory(), "config.json");
    chmodSync(legacy, 0o644);
    const before = { bytes: readFileSync(legacy), mode: statSync(legacy).mode, mtime: statSync(legacy).mtimeMs, names: readdirSync(legacyDirectory()) };
    expect(await runCli(["config", "show"])).toBe(0);
    expect(readConfig()).toEqual({ apiKey: "legacy-key-1234", classifications: ["telegram.earthquake"], notify: { weather: true } });
    expect(stderr).toMatch(/引き継がなかった項目: .*appName.*backup.*displayPort/);
    expect(readFileSync(legacy).equals(before.bytes)).toBe(true);
    expect([statSync(legacy).mode, statSync(legacy).mtimeMs, readdirSync(legacyDirectory())]).toEqual([before.mode, before.mtime, before.names]);
    clear();
    await runCli(["config", "show"]);
    expect(stderr).not.toContain("引き継ぎました");
    expect(await runCli(["config", "set", "appName", "fleq-mac"])).toBe(1);
  });

  // P3-CLI-T04 acceptance (AC05・AC06)
  it("通常起動は引数＞環境変数＞設定の順で host を起こし、終了の要求を code にする", async () => {
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", testMode: "only", classifications: ["eew.forecast"] });
    vi.stubEnv("DMDATA_API_KEY", "k1");
    const stop = vi.fn(async () => ({ code: 3 }));
    const listeners = [sigintListeners().length, process.listenerCount("SIGTERM")];
    let requests = 1;
    const start = async (...argv: string[]) => {
      clear();
      mocks.startP2Host.mockResolvedValue({ displayPort: 12345, stop, flushDiagnostics: async () => {} });
      const before = sigintListeners();
      const result = runCli(argv);
      await vi.waitFor(() => expect(mocks.attached).toBe(true));
      for (let count = 0; count < requests; count += 1) fire(before);
      return result;
    };
    expect(await start("-c", "eew.forecast,eew.forecast", "--test", "including")).toBe(3);
    expect(mocks.startP2Host.mock.calls[0][0]).toMatchObject({ dmdata: { apiKey: "k1", appName: "fleq-new-test", classifications: ["eew.forecast"], testMode: "including" },
      displayPort: null, stateDirectory: join(tmp, "fleq-next", "state"), diagnosticDirectory: join(tmp, "fleq-next", "diag") });
    expect(await start("-k", "k2")).toBe(3);
    expect(mocks.startP2Host.mock.calls[1][0]).toMatchObject({ dmdata: { apiKey: "k2", testMode: "only" } });
    // (a) startP2Host が戻る前の要求は、戻った直後に stop を 1 回呼ぶ
    stop.mockClear();
    clear();
    let resolveHost: (value: unknown) => void = () => {};
    mocks.startP2Host.mockReturnValue(new Promise((resolve) => { resolveHost = resolve; }));
    const before = sigintListeners();
    const early = runCli([]);
    await vi.waitFor(() => expect(mocks.startP2Host).toHaveBeenCalledTimes(3));
    fire(before);
    resolveHost({ displayPort: 12345, stop, flushDiagnostics: async () => {} });
    expect(await early).toBe(3);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mocks.attached).toBe(false);
    // (b) 戻った後は 2 回呼んでも stop は 1 回
    stop.mockClear();
    requests = 2;
    expect(await start()).toBe(3);
    expect(stop).toHaveBeenCalledTimes(1);
    // (c) 認証の失敗は認証の文だけで、鍵を出さない
    clear();
    mocks.startP2Host.mockRejectedValue(new Error("dmdata authentication rejected"));
    expect(await runCli([])).toBe(1);
    expect(stderr).toContain("認証に失敗しました");
    expect(stderr + stdout).not.toContain("k1");
    // (d) appName の無い設定は host を呼ばない
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", classifications: ["eew.forecast"] });
    mocks.startP2Host.mockClear();
    clear();
    expect(await runCli([])).toBe(1);
    expect(stderr).toContain("接続名");
    expect(mocks.startP2Host).not.toHaveBeenCalled();
    expect([sigintListeners().length, process.listenerCount("SIGTERM")]).toEqual(listeners);
  });

  // P3-CLI-T12 acceptance (AC18・AC19・AC05)
  // stop は要約の code だけを返す（T04 と同じ）。
  const fakeHost = (stop: () => Promise<{ code: number }>): Omit<HostCommandPort, "stop"> & { stop: () => Promise<{ code: number }>; flushDiagnostics: () => Promise<void> } => ({
    displayPort: null, stop, flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
  const startRepl = async (code: number) => {
    clear();
    const stop = vi.fn(async () => ({ code }));
    mocks.startP2Host.mockResolvedValue(fakeHost(stop));
    const before = sigintListeners();
    const result = runCli([]);
    await vi.waitFor(() => expect(mocks.attached).toBe(true));
    return { stop, result, before };
  };

  it("通常起動は門と displayPort null を渡して REPL を起こし、quit・close は 1 つの終了の要求で、保存を待って戻る", async () => {
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.forecast", "eew.warning", "telegram.volcano", "telegram.weather"] });
    const listeners = [sigintListeners().length, process.listenerCount("SIGTERM")];
    let { stop, result, before } = await startRepl(3);
    expect(mocks.startP2Host.mock.calls[0][0]).toMatchObject({ displayPort: null });
    expect(typeof mocks.startP2Host.mock.calls[0][0].notificationGate).toBe("function");
    expect(mocks.startup).toEqual({ appName: "fleq-new-test", version: JSON.parse(readFileSync("package.json", "utf8")).version, testMode: "テスト電文を受信しない", classifications: ["telegram.earthquake", "eew.forecast", "eew.warning", "telegram.volcano", "telegram.weather"], label: expect.any(Function) });
    // (a) quit は stop を 1 回呼び、要約の code で戻る
    mocks.readline!.line("quit");
    expect(await result).toBe(3);
    expect(stop).toHaveBeenCalledTimes(1);
    // (b) readline の close の後に SIGINT が来ても stop は 1 回
    ({ stop, result, before } = await startRepl(3));
    mocks.readline!.close();
    fire(before);
    expect(await result).toBe(3);
    expect(stop).toHaveBeenCalledTimes(1);
    // (c) 保存が終わる前の quit でも、rename の後に戻る
    ({ result } = await startRepl(3));
    mocks.readline!.line("notify eew off");
    mocks.readline!.line("quit");
    expect(await result).toBe(3);
    expect(readConfig()).toEqual({ apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.forecast", "eew.warning", "telegram.volcano", "telegram.weather"], notify: { eew: false } });
    expect([sigintListeners().length, process.listenerCount("SIGTERM")]).toEqual(listeners);
  });

  it("保存が期限までに終わらなければ、stop の後 5 秒で確かめられない旨を出し、code 0 を 1 にする", async () => {
    for (const stall of (["write", "directorySync"] as const).filter((item) => item === "write" || process.platform !== "win32")) { // win32 の設定の保存は directory を開かない（P3-CLI-D-WRITE、P3-WINDOWS-CI-001）
      writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.forecast", "eew.warning", "telegram.volcano", "telegram.weather"] });
      writes.stall = stall;
      writes.reached = false;
      writes.gate = new Promise<void>((done) => { writes.release = done; });
      const { result } = await startRepl(0);
      // vi.waitFor（startRepl）が終わってから入れる。以後の fake の timer は stop の後の 5 秒だけ（REPL も保存も timer を使わない）。
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      mocks.readline!.line("notify eew off");
      mocks.readline!.line("quit");
      while (!writes.reached || vi.getTimerCount() === 0) await new Promise((done) => setImmediate(done));
      vi.advanceTimersByTime(4_999);
      await new Promise((done) => setImmediate(done));
      expect(stderr, stall).toBe("");
      vi.advanceTimersByTime(1);
      expect(await result, stall).toBe(1);
      expect(stderr, stall).toBe(`設定ファイル ${configFile()} に最後の変更が保存されたか確認できませんでした。fleq config show で設定を確かめてください\n`);
      // rename の後で止めたときは、file はもう新しい中身（文は次の起動の値を言い切らない）。
      if (stall === "directorySync") expect(readConfig()).toMatchObject({ notify: { eew: false } });
      writes.release();
      writes.stall = null;
      vi.useRealTimers();
      await vi.waitFor(() => expect(readConfig()).toMatchObject({ notify: { eew: false } }));
      await vi.waitFor(() => expect(readdirSync(join(tmp, "fleq-next")).filter((name) => name.endsWith(".tmp"))).toEqual([]));
    }
  });

  // P3-CLI-T06 acceptance (AC01・AC02)
  it("fleq.mjs は版・案内・未知の option・replay の振り分けを子プロセスで返す", () => {
    const empty = mkdtempSync(join(tmp, "cwd-"));
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: tmp };
    delete env.DMDATA_API_KEY;
    const run = (...args: string[]) => spawnSync("node", [FLEQ, ...args], { cwd: empty, env, encoding: "utf8", timeout: 60_000 });
    const version = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version;
    const a = run("--version");
    expect([a.status, a.stdout.trim()]).toEqual([0, version]);
    const b = run("--help");
    expect(b.status).toBe(0);
    for (const word of ["-k", "-c", "--test", "--summary-interval", "--display ", "--display-port", "--display-bind", "--display-token", "--debug", "init", "config", "replay"])
      expect(b.stdout, word).toContain(word);
    for (const word of ["--night", "--mode", "--filter", "--keep-existing"]) expect(b.stdout, word).not.toContain(word);
    const c = run("--night");
    expect(c.status).toBe(1);
    expect(c.stderr).toContain("unknown option");
    const occupied = join(tmp, "occupied");
    mkdirSync(occupied);
    writeFileSync(join(occupied, "keep.txt"), "x");
    const d = run("replay", "--out", occupied, VXSE52);
    expect(d.status).toBe(1);
    expect(d.stdout).toBe("");
    expect(JSON.parse(d.stderr.trim())).toHaveProperty("error");
    expect(readdirSync(occupied)).toEqual(["keep.txt"]);
  }, 70_000);

  // P3-CLI-T07 acceptance (AC07・AC04)
  it("init は 5 段で聞き、不正な答えを聞き直し、保存の Y のときだけ移行の分も 1 回で書く", async () => {
    mocks.exchange.mockResolvedValue({ kind: "answered", status: 200, bytes: new Uint8Array(), date: null, retryAfter: null, contentType: "application/json",
      text: JSON.stringify({ items: [{ classification: "telegram.earthquake", isValid: true }, { classification: "eew.forecast", isValid: false }] }) });
    mocks.answers.push("k1234567890", "fleq", "fleq-new-test", "9", "3 1", "", "Y");
    expect(await runCli(["init"])).toBe(0);
    expect(readConfig()).toEqual({ apiKey: "k1234567890", appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.warning"], testMode: "no" });
    rmSync(join(tmp, "fleq-next"), { recursive: true });
    writeAt(legacyDirectory(), { apiKey: "k0legacy1234", appName: "fleq-mac", sound: false });
    mocks.answers.push("", "fleq-mac", "fleq-new-test", "", "", "n");
    clear();
    expect(await runCli(["init"])).toBe(0);
    expect(existsSync(join(tmp, "fleq-next"))).toBe(false);
    mocks.answers.push("", "fleq-mac", "fleq-new-test", "", "", "Y");
    clear();
    expect(await runCli(["init"])).toBe(0);
    expect(readConfig()).toMatchObject({ apiKey: "k0legacy1234", sound: false, appName: "fleq-new-test", classifications: ["telegram.earthquake"] });
    expect(stdout.split("旧版の fleq と同じ接続名は使えません")).toHaveLength(2);
    // (d) 対話の途中で別の端末が保存したら、Y でも上書きせず code 1（途中の変更を消さない）
    rmSync(join(tmp, "fleq-next"), { recursive: true });
    mocks.answers.push("", "fleq-new-test", "", "", () => { writeAt(join(tmp, "fleq-next"), { apiKey: "other-terminal" }); return "Y"; });
    clear();
    expect(await runCli(["init"])).toBe(1);
    expect(stderr).toContain("途中で変わりました");
    expect(stderr).not.toContain("引き継ぎました");
    expect(readConfig()).toEqual({ apiKey: "other-terminal" });
  });

  // P3-CLI-T21 acceptance (AC26)
  it("REPL の summary・tipinterval・eewlog は起動の値（引数＞設定）から始まる", async () => {
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"], summaryInterval: 20, waitTipIntervalMin: 5, eewLog: true });
    for (const [argv, summary] of [[[], "  定期要約: ON (20分間隔)"], [["--summary-interval", "0"], "  定期要約: OFF"], [["--summary-interval", "5"], "  定期要約: ON (5分間隔)"]] as const) {
      clear();
      mocks.startP2Host.mockResolvedValue(fakeHost(async () => ({ code: 0 })));
      const result = runCli([...argv]);
      await vi.waitFor(() => expect(mocks.attached).toBe(true));
      for (const line of ["summary", "tipinterval", "eewlog", "quit"]) mocks.readline!.line(line);
      expect(await result).toBe(0);
      for (const expected of [summary, "  待機中ヒント間隔: 5分", "  EEW ログ記録: ON"]) expect(stdout.split("\n"), expected).toContain(expected);
    }
  });
});

// P3-RC-T04: cli.ts が呼んだ repl.idle() の Promise を記録する（保存の列の終わりを一時 file の消滅で待たない。unlink の後に失敗の扱いが続く）。
const idles = vi.hoisted(() => ({ calls: [] as Promise<string | null>[], quitAtOnce: false }));
vi.mock("../../src/cli/repl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/cli/repl")>();
  return { ...actual, runRepl: (...args: Parameters<typeof actual.runRepl>) => {
    const repl = actual.runRepl(...args);
    if (idles.quitAtOnce) mocks.readline!.line("quit"); // P4-CM-T04: REPL の timer が 1 度も動かないうちに終える
    return { ...repl, idle: () => { const pending = repl.idle(); idles.calls.push(pending); return pending; } };
  } };
});

// describe の中の fakeHost・startRepl は使えないので、host の偽物（stop は code 0）と起動をここに書く。
const startCli = async (): Promise<{ result: Promise<number> }> => {
  clear();
  mocks.startP2Host.mockResolvedValue({ displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
  const result = runCli([]);
  await vi.waitFor(() => expect(mocks.attached).toBe(true));
  return { result }; // 包むのは、async の戻りに Promise を返すと runCli の終わりまで待ってしまうため
};

// P3-RC-T02 regression (AC02・AC03 (1)): 実不具合の再発防止。閉じた後に分かった保存の失敗が、終了の途中の端末に返事として出て code 0 だった。
it("閉じた後に分かった保存の失敗は返事に出さず標準エラーへ 1 行で code 1、閉じる前に見せた失敗は code 0 のまま", async () => {
  // (a) 2 行を同じ tick で流す（notify の保存の読みが返る前に quit が閉じる）
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  let { result } = await startCli();
  writeFileSync(configFile(), "{");
  mocks.readline!.line("notify eew off");
  mocks.readline!.line("quit");
  expect(await result).toBe(1);
  expect(stderr).toBe(`設定ファイル ${configFile()} を読めないので、最後の変更を保存できませんでした\n`);
  expect(stdout).not.toContain("読めないので");
  expect(readFileSync(configFile(), "utf8")).toBe("{");
  // (b) 返事の 1 行が出てから quit
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  ({ result } = await startCli());
  writeFileSync(configFile(), "{");
  mocks.readline!.line("notify eew off");
  await vi.waitFor(() => expect(stdout).toContain(`  設定ファイル ${configFile()} を読めないので、この変更は保存しません（今の実行には効いています）\n`));
  mocks.readline!.line("quit");
  expect(await result).toBe(0);
  expect(stderr).toBe("");
});

// P3-RC-T04 contractBoundary (AC03 (4)): 期限を過ぎてから分かった失敗は、期限の診断のほかに何も出さない。
it("5 秒の期限を過ぎてから分かった保存の失敗は、確かめられない旨の 1 行だけで終わる", async () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  writes.stall = "write";
  writes.reached = false;
  writes.gate = new Promise<void>((done) => { writes.release = done; });
  idles.calls.length = 0;
  const { result } = await startCli();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.readline!.line("notify eew off");
  mocks.readline!.line("quit");
  while (!writes.reached || vi.getTimerCount() === 0) await new Promise((done) => setImmediate(done));
  vi.advanceTimersByTime(5_000);
  expect(await result).toBe(1);
  const deadline = `設定ファイル ${configFile()} に最後の変更が保存されたか確認できませんでした。fleq config show で設定を確かめてください\n`;
  expect(stderr).toBe(deadline);
  // rename を空でない directory へ向けて、Windows でも権限に頼らず書き込みを失敗させる。
  rmSync(configFile());
  mkdirSync(join(configFile(), "x"), { recursive: true });
  writes.release();
  writes.stall = null;
  vi.useRealTimers();
  expect(idles.calls).toHaveLength(1);
  expect(await idles.calls[0]).toMatch(/に最後の変更を保存できませんでした（E[A-Z]+）$/);
  expect(stderr).toBe(deadline);
  expect(stdout).not.toContain("書けません");
});

// P3-DMDATA-NO-CONTRACT-001: 起動の時点で契約の無い区分を申し込まない（AC02）。GET /contract の答えと、host を起こして SIGINT で終える口。
const NC_KEY = "KEY-SECRET-NC";
const contractList = (body: unknown) => ({ kind: "answered", status: 200, bytes: new Uint8Array(), date: null, retryAfter: null, contentType: "application/json", text: JSON.stringify(body) });
const ncStart = async (): Promise<number> => {
  clear();
  mocks.startP2Host.mockClear();
  mocks.startP2Host.mockResolvedValue({ displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
  const before = sigintListeners();
  const result = runCli([]);
  const ended = await Promise.race([result.then(() => true), vi.waitFor(() => expect(mocks.attached).toBe(true)).then(() => false)]);
  if (!ended) fire(before);
  return result;
};
const ncClassifications = () => mocks.startP2Host.mock.calls[0][0].dmdata.classifications;

// P3-NC-T03 acceptance (P3-NC-AC02 (1)〜(6))
it("P3-NC-T03: 区分が無ければ断り、契約の一覧で外して申し込み、0 件なら断り、一覧の失敗は設定の区分のまま、一覧を待つ間の終了の要求で host を起こさない", async () => {
  const both = ["telegram.earthquake", "eew.forecast"];
  // (a) 区分が引数にも設定にも無い
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test" });
  mocks.exchange.mockClear();
  expect(await ncStart()).toBe(1);
  expect(stderr).toBe("受信区分が設定されていません。fleq init で設定してください\n");
  expect([mocks.exchange.mock.calls.length, mocks.startP2Host.mock.calls.length]).toEqual([0, 0]);
  expect(stdout + stderr).not.toContain(NC_KEY);
  // (b) 契約に無い区分を外して host に渡し、端末の startup には外す前の区分
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test", classifications: both });
  mocks.exchange.mockClear();
  mocks.exchange.mockResolvedValue(contractList({ items: [{ classification: "telegram.earthquake", isValid: false }, { classification: "eew.forecast", isValid: true }] }));
  expect(await ncStart()).toBe(0);
  expect(mocks.exchange.mock.calls.map(([method, path]) => `${method} ${path}`)).toEqual(["GET /contract"]);
  expect(ncClassifications()).toEqual(["eew.forecast"]);
  expect((mocks.startup as { classifications: unknown }).classifications).toEqual(both);
  expect(stdout + stderr).not.toContain(NC_KEY);
  // (c) 有効な区分が 0 件
  mocks.exchange.mockResolvedValue(contractList({ items: [{ classification: "telegram.earthquake", isValid: false }, { classification: "eew.forecast", isValid: false }] }));
  expect(await ncStart()).toBe(1);
  expect(stderr).toBe("有効な契約区分がありません。dmdata.jp で区分を契約してください。\n");
  expect(mocks.startP2Host).not.toHaveBeenCalled();
  expect(stdout + stderr).not.toContain(NC_KEY);
  // (d) 一覧の失敗は 2 行を出して設定の区分のまま
  mocks.exchange.mockResolvedValue({ kind: "lost" });
  expect(await ncStart()).toBe(0);
  expect(stdout).toMatch(/契約状況の確認に失敗しました\n指定された区分のまま接続を試みます\n/);
  expect(ncClassifications()).toEqual(both);
  expect(stdout + stderr).not.toContain(NC_KEY);
  // (e) 一覧の答えを待つ間の SIGINT
  clear();
  mocks.startP2Host.mockClear();
  mocks.exchange.mockClear();
  let answer: (value: unknown) => void = () => {};
  mocks.exchange.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const before = sigintListeners();
  const result = runCli([]);
  await vi.waitFor(() => expect(mocks.exchange).toHaveBeenCalledTimes(1));
  fire(before);
  answer(contractList({ items: [{ classification: "eew.forecast", isValid: true }] }));
  expect(await result).toBe(0);
  expect(mocks.startP2Host).not.toHaveBeenCalled();
  expect(stdout + stderr).not.toContain(NC_KEY);
});

// P3-NC-T07 contractBoundary (P3-NC-AC02 (7))
it("P3-NC-T07: 形の不正な項目を含む一覧は一覧の失敗、正しい形の空の一覧だけが 0 件", async () => {
  const both = ["telegram.earthquake", "eew.forecast"];
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test", classifications: both });
  for (const items of [[null], [{ classification: "eew.forecast", isValid: "true" }]]) {
    mocks.exchange.mockResolvedValue(contractList({ items }));
    expect(await ncStart(), JSON.stringify(items)).toBe(0);
    expect(stdout).toMatch(/契約状況の確認に失敗しました\n指定された区分のまま接続を試みます\n/);
    expect(ncClassifications()).toEqual(both);
  }
  mocks.exchange.mockResolvedValue(contractList({ items: [] }));
  expect(await ncStart()).toBe(1);
  expect(stderr).toBe("有効な契約区分がありません。dmdata.jp で区分を契約してください。\n");
});

// P3-DIAG-EXIT-FLUSH-001: 本物の sink を偽 host の後ろに置き、stop() が戻る直前に 1 行入れる。追記は gate を開けるまで止める（時間の幅に頼らない、Q-DXF-TEST）。
const exitFlushStart = () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  const directory = join(tmp, "diag");
  const state = { reached: false, stopped: false, returned: false, release: () => {} };
  const gate = new Promise<void>((done) => { state.release = done; });
  const fileSystem = nodeDiagnosticFileSystem();
  const sink = new PersistentDiagnosticSink(directory, { ...fileSystem, appendFile: async (path, data) => { state.reached = true; await gate; return fileSystem.appendFile(path, data); } }, () => Date.now(), () => {});
  clear();
  mocks.startP2Host.mockResolvedValue({ displayPort: null, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    stop: async () => { sink.enqueueDiagnostic({ timestamp: Date.now(), level: "WARN", component: "host", reason: "dmdataSocketCloseFailed", runId: "dxf" }); state.stopped = true; return { code: 0 }; },
    flushDiagnostics: () => sink.flush(),
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
  const result = runCli([]);
  void result.then(() => { state.returned = true; });
  const lines = () => readdirSync(directory).filter((name) => /^diagnostics-.*\.jsonl$/.test(name)).flatMap((name) => readFileSync(join(directory, name), "utf8").split("\n")).filter((line) => line.includes("dmdataSocketCloseFailed"));
  return { result: { result }, state, sink, lines }; // 包むのは startCli と同じ理由
};
const turns = async (count: number) => { for (let turn = 0; turn < count; turn += 1) await new Promise((done) => setImmediate(done)); };

// P3-DXF-T01 acceptance (P3-DXF-AC01 (1)(4)・AC02)
it("P3-DXF-T01: 停止の後に入った診断の行を、CLI の終わりで file へ書き終えてから戻る", async () => {
  const { result: { result }, state, lines } = exitFlushStart();
  await vi.waitFor(() => expect(mocks.attached).toBe(true));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.readline!.line("quit");
  // getTimerCount は待ちの条件に使わない（直す前のコードは timer を張らず、落ちる代わりに期限切れになる）。
  while (!state.reached || !state.stopped) await turns(1);
  await turns(10);
  expect(state.returned).toBe(false);
  state.release();
  expect(await result).toBe(0);
  expect(lines()).toHaveLength(1);
});

// P3-DXF-T02 contractBoundary (P3-DXF-RES-01・AC03 (1))
it("P3-DXF-T02: 書き出しが 1 秒で終わらなければ待ちをやめ、stop の code で戻る", async () => {
  const { result: { result }, state, sink, lines } = exitFlushStart();
  await vi.waitFor(() => expect(mocks.attached).toBe(true));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.readline!.line("quit");
  while (!state.reached || !state.stopped || vi.getTimerCount() !== 1) await turns(1);
  await turns(10);
  vi.advanceTimersByTime(999);
  await turns(1);
  expect(state.returned).toBe(false);
  vi.advanceTimersByTime(1);
  expect(await result).toBe(0);
  expect(lines()).toEqual([]);
  state.release();
  await sink.flush(); // afterEach の rm と書き出しを競わせない（0f3d1b9e と同じ理由）
});

// P3-SSW-T01 acceptance (P3-SSW-AC01 (1)(2)): stop() が reject しても、止まった設定の保存を待ってから、同じ例外で終わる。
it("P3-SSW-T01: stop() が reject しても保存の待ちを通り、保存が済んでから同じ例外で reject する", async () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  writes.stall = "write";
  writes.reached = false;
  writes.gate = new Promise<void>((done) => { writes.release = done; });
  clear();
  const error = new Error("final shutdown summary could not be persisted");
  const stop = vi.fn(async (): Promise<{ code: number }> => { throw error; });
  mocks.startP2Host.mockResolvedValue({ displayPort: null, stop, flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
  let settled: { ok: boolean; value: unknown } | null = null;
  const result = runCli([]);
  void result.then((value) => { settled = { ok: true, value }; }, (reason: unknown) => { settled = { ok: false, value: reason }; });
  await vi.waitFor(() => expect(mocks.attached).toBe(true));
  mocks.readline!.line("notify eew off");
  mocks.readline!.line("quit");
  while (!writes.reached) await new Promise((done) => setImmediate(done));
  for (let turn = 0; turn < 50; turn += 1) await new Promise((done) => setImmediate(done));
  expect(settled).toBeNull();
  writes.release();
  await expect(result).rejects.toBe(error);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(readConfig().notify).toEqual({ eew: false });
  expect(stderr).toBe("");
  writes.stall = null;
});

// P3-DC3-T04 acceptance (P3-DC3-AC01): 上限は isValid が true の項目の connectionCounts の和。読めなければ渡さず（host は 4 で数える）、0 は渡す。
it("P3-DC3-T04: connectionCounts の和を connectionLimit に渡し、無い・負・小数・字なら渡さず、0 と 0 なら 0 を渡す", async () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.forecast"] });
  const dmdataFor = async (items: readonly unknown[]): Promise<Record<string, unknown>> => {
    mocks.exchange.mockResolvedValue(contractList({ items }));
    expect(await ncStart(), JSON.stringify(items)).toBe(0);
    return mocks.startP2Host.mock.calls[0][0].dmdata;
  };
  // 有効な追加オプション websocket.plus2 は購読に入らないが上限には足す（購読する区分だけを足す実装を落とす）。
  expect(await dmdataFor([{ classification: "telegram.earthquake", isValid: true, connectionCounts: 1 }, { classification: "websocket.plus2", isValid: true, connectionCounts: 2 },
    { classification: "eew.forecast", isValid: true, connectionCounts: 0 }, { classification: "eew.warning", isValid: false, connectionCounts: 5 }])).toMatchObject({ connectionLimit: 3, classifications: ["telegram.earthquake", "eew.forecast"] });
  // 読めない項目の後に読める項目が来ても上限は戻らない。区分の外し方は今のまま。
  const missing = await dmdataFor([{ classification: "telegram.earthquake", isValid: true }, { classification: "eew.forecast", isValid: false, connectionCounts: 1 }, { classification: "eew.warning", isValid: true, connectionCounts: 1 }]);
  expect([missing.classifications, "connectionLimit" in missing]).toEqual([["telegram.earthquake"], false]);
  expect(await dmdataFor([{ classification: "telegram.earthquake", isValid: true, connectionCounts: 0 }, { classification: "eew.forecast", isValid: true, connectionCounts: 0 }])).toMatchObject({ connectionLimit: 0 });
  for (const bad of [-1, 1.5, "2"]) {
    const dmdata = await dmdataFor([{ classification: "telegram.earthquake", isValid: true, connectionCounts: bad }, { classification: "eew.forecast", isValid: true, connectionCounts: 1 }]);
    expect("connectionLimit" in dmdata, String(bad)).toBe(false);
  }
});

// P3-NC2-T03 contractBoundary (P3-NC2-AC04・AC03): host に契約の一覧を読み直す口を渡す。鍵は host が渡し、signal は exchange へそのまま渡す。
it("P3-NC2-T03: 通常の起動は startP2Host に contracts を渡し、それは GET /contract を渡された鍵と signal で読む。起動の一覧の失敗でも渡す", async () => {
  const both = ["telegram.earthquake", "eew.forecast"];
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test", classifications: both });
  // (a)
  expect(await ncStart()).toBe(0);
  const config: import("../../src/host/host").P2HostConfig = mocks.startP2Host.mock.calls[0][0];
  expect(typeof config.contracts).toBe("function");
  mocks.exchange.mockClear();
  mocks.exchange.mockResolvedValue(contractList({ items: [{ classification: "telegram.earthquake", isValid: false }, { classification: "eew.forecast", isValid: true }] }));
  const controller = new AbortController();
  const read = await config.contracts?.("k-test", controller.signal);
  expect(mocks.exchange.mock.calls).toEqual([["GET", "/contract", "k-test", controller.signal]]);
  expect(read?.classifications).toEqual(["eew.forecast"]);
  // (b)
  mocks.exchange.mockResolvedValue({ kind: "lost" });
  expect(await ncStart()).toBe(0);
  expect(stdout).toMatch(/契約状況の確認に失敗しました\n指定された区分のまま接続を試みます\n/);
  const lost: import("../../src/host/host").P2HostConfig = mocks.startP2Host.mock.calls[0][0];
  expect([lost.dmdata?.classifications, typeof lost.contracts]).toEqual([both, "function"]);
});

// P3-CSTOP-T03 contractBoundary (P3-CSTOP-AC03): 終了の要求の signal を起動の GET /contract と startP2Host に同じ object で渡し、FLEQ_WS_URL の起動には渡さない。
it("P3-CSTOP-T03: 終了の要求は起動の GET /contract と host に渡した同じ stopRequest を abort し、FLEQ_WS_URL の起動には stopRequest を渡さない", async () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: NC_KEY, appName: "fleq-new-test", classifications: ["telegram.earthquake", "eew.forecast"] });
  const status = () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null });
  const fakeHost = (stop: () => Promise<{ code: number }>) => ({ displayPort: null, stop, flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen", status });
  // win32 は SIGHUP を登録しない（cli.ts の signals）。fire は SIGINT しか見ないので、CLI が足した listener を signal ごとに差分で取る。
  const send = (signal: NodeJS.Signals, before: readonly unknown[]) => process.listeners(signal).filter((listener) => !before.includes(listener)).forEach((listener) => listener(signal));
  for (const signal of process.platform === "win32" ? ["SIGTERM"] as const : ["SIGHUP", "SIGTERM"] as const) {
    // (a) host の起動を待つ間
    clear();
    mocks.startP2Host.mockReset();
    mocks.exchange.mockClear();
    let started: (host: unknown) => void = () => {};
    mocks.startP2Host.mockReturnValue(new Promise((done) => { started = done; }));
    const stop = vi.fn(async () => ({ code: 0 }));
    const before = process.listeners(signal);
    const result = runCli([]);
    // runCli が戻るまで投げない（保留のまま落ちると CLI の listener が次の試験に残る）。値だけ取り、期待は戻った後に見る
    await vi.waitFor(() => expect(mocks.startP2Host).toHaveBeenCalledTimes(1)).catch(() => {});
    const request: unknown = mocks.startP2Host.mock.calls[0]?.[0].stopRequest;
    const passedA = [request instanceof AbortSignal, (request as AbortSignal | undefined)?.aborted, mocks.exchange.mock.calls[0]?.[3] === request];
    send(signal, before);
    const abortedA = (request as AbortSignal | undefined)?.aborted;
    started(fakeHost(stop));
    const code = await result;
    expect([code, ...passedA, abortedA], signal).toEqual([0, true, false, true, true]);
    expect(stop, signal).toHaveBeenCalledTimes(1);
    // (b) 起動の GET /contract を待つ間
    clear();
    mocks.startP2Host.mockReset();
    mocks.exchange.mockClear();
    let answer: (value: unknown) => void = () => {};
    mocks.exchange.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    const beforeB = process.listeners(signal);
    const resultB = runCli([]);
    await vi.waitFor(() => expect(mocks.exchange).toHaveBeenCalledTimes(1)).catch(() => {});
    send(signal, beforeB);
    const passed: unknown = mocks.exchange.mock.calls[0]?.[3];
    const passedB = [passed instanceof AbortSignal, (passed as AbortSignal | undefined)?.aborted];
    answer({ kind: "lost" });
    const codeB = await resultB;
    expect([codeB, ...passedB], signal).toEqual([0, true, true]);
    expect(mocks.startP2Host, signal).not.toHaveBeenCalled();
    expect(stdout, signal).not.toContain("契約状況の確認に失敗しました");
  }
  // (c) FLEQ_WS_URL の起動（XDG_CONFIG_HOME は一時 directory の下なので replayWsFor が受ける）
  vi.stubEnv("FLEQ_WS_URL", "ws://127.0.0.1:1/");
  expect(await ncStart()).toBe(0);
  const replay: Record<string, unknown> = mocks.startP2Host.mock.calls[0][0];
  expect(["stopRequest" in replay, replay.wsUrl]).toEqual([false, "ws://127.0.0.1:1/"]);
});

// P4-USER-WORDS-004: 偽の dmdata（FLEQ_WS_URL）に繋いだ起動だけ、status の見出しを分ける（作者裁定 A、2026-12-08）。2 本の違いは FLEQ_WS_URL だけ。
describe("P4-USER-WORDS-004 偽の dmdata の起動の status の見出し", () => {
  // P4-UW4-T01 acceptance (P4-UW4-AC01 (1))
  it("P4-UW4-T01: FLEQ_WS_URL を受けた起動では status の見出しが偽の dmdata の字になる", async () => {
    vi.stubEnv("FLEQ_WS_URL", "ws://127.0.0.1:1/");
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
    const { result } = await startCli();
    for (const line of ["status", "quit"]) mocks.readline!.line(line);
    expect(await result).toBe(0);
    expect(mocks.startP2Host.mock.calls[0][0]).toEqual(expect.objectContaining({ wsUrl: "ws://127.0.0.1:1/", origin: "replay" }));
    expect(stdout).toContain("\n  偽の dmdata（npm run watch）との接続:\n  状態: 接続中\n  ミュート: なし\n\n");
    expect(stdout).not.toContain("dmdata.jp との接続");
  });

  // P4-UW4-T02 contractBoundary (P4-UW4-AC01 (1)・AC02 (2)): 空の字は FLEQ_WS_URL が無いのと同じで、本物の dmdata.jp の見出しのまま。
  it("P4-UW4-T02: FLEQ_WS_URL が空の字の起動では status の見出しは dmdata.jp の字のまま", async () => {
    vi.stubEnv("FLEQ_WS_URL", "");
    writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
    const { result } = await startCli();
    for (const line of ["status", "quit"]) mocks.readline!.line(line);
    expect(await result).toBe(0);
    expect("wsUrl" in mocks.startP2Host.mock.calls[0][0]).toBe(false);
    expect(stdout).toContain("\n  dmdata.jp との接続:\n  状態: 接続中\n  ミュート: なし\n\n");
    expect(stdout).not.toContain("偽の dmdata");
  });
});

describe("P4-REPL-SAVE-OVERLAY-001 保存の失敗と、保存の途中の変更", () => {
  const BASE = { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] };
  const stallAt = (stall: "write" | "directorySync") => { writes.stall = stall; writes.reached = false; writes.gate = new Promise<void>((done) => { writes.release = done; }); };
  const reached = () => vi.waitFor(() => expect(writes.reached).toBe(true));
  // 途中で落ちても止めを外して CLI の終わりまで待つ。残すと、続きの保存が共有の tmp にある次の試験の設定を書き換える。
  const withCli = async (body: (result: Promise<number>) => Promise<void>) => {
    writeAt(join(tmp, "fleq-next"), BASE);
    const { result } = await startCli();
    try { await body(result); } finally {
      writes.release();
      writes.stall = null;
      mocks.readline!.close();
      await result;
    }
  };

  // P4-RSO-T02 contractBoundary (AC02): 失敗した保存の欄は、直った後の別の欄の保存で書く。
  it("P4-RSO-T02 読めない・書けないで終わった保存の欄は、次の保存で書く", async () => {
    const saveClock = async (result: Promise<number>) => {
      writeAt(join(tmp, "fleq-next"), BASE);
      mocks.readline!.line("clock now");
      mocks.readline!.line("quit");
      expect(await result).toBe(0);
      expect(readConfig()).toEqual({ ...BASE, eewLog: false, promptClock: "clock" });
    };
    // (a) 読めない
    await withCli(async (result) => {
      writeFileSync(configFile(), "{");
      mocks.readline!.line("eewlog off");
      await vi.waitFor(() => expect(stdout).toContain(`  設定ファイル ${configFile()} を読めないので、この変更は保存しません（今の実行には効いています）\n`));
      await saveClock(result);
    });
    // (b) 書けない（rename を空でない directory へ向ける、P3-RC-T04 と同じ）
    await withCli(async (result) => {
      stallAt("write");
      mocks.readline!.line("eewlog off");
      await reached();
      rmSync(configFile());
      mkdirSync(join(configFile(), "x"), { recursive: true });
      writes.release();
      writes.stall = null;
      await vi.waitFor(() => expect(stdout).toMatch(/ を書けません（E[A-Z]+）。この変更は今の実行にだけ効いています\n/));
      expect(stdout).toContain(`  設定ファイル ${configFile()} を書けません（`);
      rmSync(configFile(), { recursive: true });
      await saveClock(result);
    });
  });

  // P4-RSO-T03 contractBoundary (AC04 (2)): rename の後の directory の sync で止めた間の変更。win32 の設定の保存は directory を開かない（P3-CLI-D-WRITE）。
  it.skipIf(process.platform === "win32").each<readonly [string, readonly string[], string, Record<string, unknown>]>([
    ["(a) 別の欄の変更は、書けた欄を書き直さない", ["clock now"], "  プロンプト時計を 現在時刻 に変更しました。\n", { eewLog: true, promptClock: "clock" }],
    ["(b) 同じ欄の打ち直しは、値が同じでも次の保存で書く", ["eewlog on", "eewlog off"], "  EEW ログ記録を OFF にしました。\n", { eewLog: false }],
  ])("P4-RSO-T03 保存の途中: %s", async (_name, lines, lastReply, after) => {
    await withCli(async (result) => {
      stallAt("directorySync");
      mocks.readline!.line("eewlog off");
      await reached();
      expect(readConfig()).toEqual({ ...BASE, eewLog: false });
      writeAt(join(tmp, "fleq-next"), { ...BASE, eewLog: true });
      stdout = "";
      for (const line of lines) mocks.readline!.line(line);
      await vi.waitFor(() => expect(stdout).toContain(lastReply));
      writes.release();
      writes.stall = null;
      mocks.readline!.line("quit");
      expect(await result).toBe(0);
      expect(readConfig()).toEqual({ ...BASE, ...after });
    });
  });
});

// P4-SINGLE-INSTANCE-001: host は偽物、保存先の socket（win32 は pipe）は本物。
import { createHash } from "node:crypto";
import { lstatSync, symlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";

describe("P4-SINGLE-INSTANCE-001 同じ保存先の FlEq を 1 つに限る", () => {
  const SETTINGS = { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] };
  const WAITING = "この保存先は別の FlEq がすでに使っています。40 秒以内に終われば、起動を試みます（やめるには Ctrl+C）\n";
  const REFUSED = "40 秒待ちましたが、もう一方の FlEq が終わらないので、起動をやめました。もう一方を終えてから、もう一度起動してください\n";
  const UNPROVEN = "この保存先で別の FlEq が動いているかを確かめられませんでした\n";
  const directory = () => join(tmp, "fleq-next");
  const endpoint = () => process.platform === "win32" ? `\\\\.\\pipe\\fleq-next-${createHash("sha256").update(directory()).digest("hex").slice(0, 32)}` : join(directory(), "run.sock");
  // 1 つ目の FlEq の代わり。runCli が持った物ではないので、同じ process でも待つ。
  const opened: { close(): void; cut(): void }[] = [];
  const occupy = (name: string) => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => { sockets.push(socket); socket.on("error", () => {}); socket.resume(); });
    const listening = new Promise<void>((done, failed) => { server.once("error", failed); server.listen(name, done); });
    const held = { sockets, listening, close: () => { server.close(); }, cut: () => { for (const socket of sockets) socket.destroy(); } };
    opened.push(held);
    return held;
  };
  afterEach(() => { for (const held of opened.splice(0)) { held.close(); held.cut(); } });
  // 偽の timer の間の待ち。vi.waitFor は呼ぶたびに偽の時計を進めるので使わない。
  const turnsUntil = async (done: () => boolean) => {
    for (const limit = Date.now() + 5_000; !done() && Date.now() < limit;) await turns(1);
    expect(done()).toBe(true);
  };
  const wait = async () => {
    writeAt(directory(), SETTINGS);
    const first = occupy(endpoint());
    await first.listening;
    mocks.startup = undefined;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = sigintListeners();
    const state: { code: number | null } = { code: null };
    const result = runCli([]);
    void result.then((code) => { state.code = code; });
    await turnsUntil(() => stderr !== "" && first.sockets.length === 1);
    expect(stderr).toBe(WAITING);
    return { first, before, state, result: { result } }; // 包むのは startCli と同じ理由
  };

  // P4-SI-T02 contractBoundary (P4-SI-AC02)
  it.each(["quit で終えた", "startP2Host が reject した"])("P4-SI-T02 (a) 通常の起動を%s後も持ち続け、同じ process の次の起動は待たない", async (end) => {
    writeAt(directory(), SETTINGS);
    if (end === "quit で終えた") {
      mocks.startP2Host.mockResolvedValue({ displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {} });
      const result = runCli([]);
      await vi.waitFor(() => expect(mocks.attached).toBe(true));
      mocks.readline!.line("quit");
      expect(await result).toBe(0);
    } else {
      mocks.startP2Host.mockRejectedValue(new Error("x"));
      expect(await runCli([])).toBe(1);
    }
    await new Promise<void>((done, failed) => { const socket = connect(endpoint(), () => { socket.destroy(); done(); }); socket.once("error", failed); });
    expect(await ncStart()).toBe(0);
    expect(stderr).toBe("");
  });

  // P4-SI-T02 contractBoundary (P4-SI-AC01・AC10)
  // win32 の pipe は、繋がった相手が残る間は close の直後に同じ名前で listen できず、この入れ替えを作れない（P4-SI-AC12）。
  it.skipIf(process.platform === "win32")("P4-SI-T02 (b) ほかの待ちが先に取っても、待ち始めから 40 秒で断る", async () => {
    const { first, state } = await wait();
    vi.advanceTimersByTime(10_000);
    first.close();
    const second = occupy(endpoint());
    first.cut();
    await turnsUntil(() => second.sockets.length === 1);
    vi.advanceTimersByTime(29_999);
    await turns(50);
    expect([state.code, stderr]).toEqual([null, WAITING]);
    vi.advanceTimersByTime(1);
    await turnsUntil(() => state.code != null);
    expect([state.code, stderr, stdout]).toEqual([1, WAITING + REFUSED, ""]);
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.startP2Host).not.toHaveBeenCalled();
    expect(mocks.startup).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await turnsUntil(() => second.sockets.every((socket) => socket.destroyed));
  });

  // P4-SI-T02 contractBoundary (P4-SI-AC01・AC04・AC10)
  it.each<readonly [string, (first: ReturnType<typeof occupy>) => void]>([
    ["(c) 40 秒の前に 1 つ目が終われば", (first) => { first.close(); first.cut(); }],
    ["(d) 終わった知らせより 40 秒が先に来ても", (first) => { first.close(); vi.advanceTimersByTime(40_000); }],
  ])("P4-SI-T02 %s、断らずに起動する", async (_name, finish) => {
    let timers = -1;
    mocks.startP2Host.mockImplementation(async () => { timers = vi.getTimerCount(); return { displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {} }; });
    const { first, before, result: { result } } = await wait();
    finish(first);
    await turnsUntil(() => mocks.attached);
    fire(before);
    expect(await result).toBe(0);
    expect(mocks.startP2Host).toHaveBeenCalledTimes(1);
    expect([stderr, timers]).toEqual([WAITING, 0]);
  });

  // P4-SI-T03 contractBoundary (P4-SI-AC03・AC04)
  it.skipIf(process.platform === "win32")("P4-SI-T03 (a) run.sock が普通の file・symlink・繋ぐ権限の無い socket なら、触らず、1 行出して待たずに起動する", async () => {
    writeAt(directory(), SETTINGS);
    writeFileSync(endpoint(), "mine");
    expect(await ncStart()).toBe(0);
    expect([stderr, readFileSync(endpoint(), "utf8")]).toEqual([UNPROVEN, "mine"]);
    rmSync(endpoint());
    const elsewhere = occupy(join(tmp, "other.sock"));
    await elsewhere.listening;
    symlinkSync(join(tmp, "other.sock"), endpoint());
    expect(await ncStart()).toBe(0);
    expect([stderr, lstatSync(endpoint()).isSymbolicLink()]).toEqual([UNPROVEN, true]);
    // 繋ぐ権限の無い socket は、相手が動いていることがあるので消さない。root は権限を迂回して繋がるので、この場面を作れない。
    if (process.getuid?.() === 0) return;
    rmSync(endpoint());
    await occupy(endpoint()).listening;
    chmodSync(endpoint(), 0);
    expect(await ncStart()).toBe(0);
    expect([stderr, lstatSync(endpoint()).isSocket()]).toEqual([UNPROVEN, true]);
  });

  // P4-SI-T03 contractBoundary (P4-SI-AC04 の 103 byte の境界)
  it.skipIf(process.platform === "win32")("P4-SI-T03 (b) run.sock の path が 103 byte なら持って起動し、104 byte なら 1 行出して持たずに起動する", async () => {
    for (const [bytes, line, made] of [[103, "", true], [104, UNPROVEN, false]] as const) {
      const base = join(tmp, "d".repeat(bytes - Buffer.byteLength(join(tmp, "/fleq-next/run.sock")) - 1));
      const sock = join(base, "fleq-next", "run.sock");
      expect(Buffer.byteLength(sock)).toBe(bytes);
      writeAt(join(base, "fleq-next"), SETTINGS);
      vi.stubEnv("XDG_CONFIG_HOME", base);
      expect(await ncStart()).toBe(0);
      expect([stderr, lstatSync(sock, { throwIfNoEntry: false })?.isSocket() ?? false]).toEqual([line, made]);
    }
  });

  // P4-SI-T03 contractBoundary (P4-SI-AC04: 切り詰めた名前が重なる 2 つの保存先)
  it.skipIf(process.platform === "win32")("P4-SI-T03 (b) 頭の 108 byte が同じ長い path の 2 つの保存先は、どちらも 1 行出して起動する", async () => {
    const names = ["a", "b"].map((tail) => `${"d".repeat(108)}${tail}`);
    const [a, b] = names.map((name) => Buffer.from(join(tmp, name, "fleq-next", "run.sock")));
    expect([a.length > 108, a.subarray(0, 108).equals(b.subarray(0, 108))]).toEqual([true, true]);
    for (const name of names) {
      writeAt(join(tmp, name, "fleq-next"), SETTINGS);
      vi.stubEnv("XDG_CONFIG_HOME", join(tmp, name));
      expect(await ncStart()).toBe(0);
      expect(stderr).toBe(UNPROVEN);
    }
    expect(readdirSync(tmp).sort()).toEqual(names);
  });
});

// P4-CM-T04 acceptance (P4-CM-AC01・AC04): cli.ts が host に渡す門と、dmdata の時刻を受ける関数は、同じミュートの終わりを読む。
it("P4-CM-T04: 終わりの後の dmdata の時刻を受けると同じ門が通し、host が戻る前に受けた起動ではミュート中の 1 行が出ず、直後に quit しても設定の mute の欄が消える", async () => {
  const START = "ミュート中です（";
  const base = { apiKey: NC_KEY, appName: "fleq-new-test", classifications: ["telegram.earthquake"] };
  const host = { displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
    status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) };
  const reading = () => ({ wallTimeMs: Date.now(), monotonicMs: performance.now() });
  const tsunami = { unit: "U-T", subject: "normal/VTSE41/1", channel: "desktop", payload: { level: "critical" } };
  for (const [early, quit] of [[false, false], [true, false], [true, true]]) {
    clear();
    idles.quitAtOnce = quit;
    const until = Date.now() + 5 * 60_000, dmdataUntil = until + 3_600_000;
    writeAt(join(tmp, "fleq-next"), { ...base, mute: { until, dmdataUntil, rules: [] } });
    let passed: { notificationGate(attempt: typeof tsunami): { allow: boolean }; onDmdataTime(asked: unknown, received: unknown, serverMs: number): void } | undefined;
    mocks.startP2Host.mockReset();
    mocks.startP2Host.mockImplementation(async (config: NonNullable<typeof passed>) => {
      passed = config;
      if (early) config.onDmdataTime(reading(), reading(), dmdataUntil + 1);
      return host;
    });
    const before = sigintListeners();
    const result = runCli([]);
    await vi.waitFor(() => expect(mocks.attached).toBe(true));
    if (quit) expect(await result).toBe(0);
    if (early) await vi.waitFor(() => expect(readConfig()).toEqual(base));
    else {
      expect(passed!.notificationGate(tsunami).allow).toBe(false);
      passed!.onDmdataTime(reading(), reading(), dmdataUntil + 1);
    }
    expect(passed!.notificationGate(tsunami).allow).toBe(true);
    expect(stdout.includes(START)).toBe(!early);
    fire(before);
    expect(await result).toBe(0);
  }
});

// 見直しの P6-42 regression: 実不具合の再発防止。案内のとおりに notify vc と打つと断られ、fleq init に無い通知の設定をやり直せると案内していた。
it("待機中の案内に書いた命令が全部受け付けられ、fleq init の案内が挙げる項目を init が聞く", async () => {
  writeAt(join(tmp, "fleq-next"), { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] });
  mocks.startP2Host.mockRejectedValue(new Error("起こさない"));
  const refused: string[] = [];
  for (const tip of TIP_CATEGORIES.filter(({ id }) => id.startsWith("commands-")).flatMap(({ tips }) => tips)) {
    // 案内の中の英小文字・?・-- で始まる並びは、下の 3 つのほかは命令。「, 」で並ぶのは notify の分野の名前
    const words = (tip.replace("Tip: ", "").match(/(?<![A-Za-z])(?:[a-z?]|--)[\w?:<>,/ -]*/g) ?? []).map((word) => word.trim());
    for (const line of words.filter((word) => !["socketId", "on / off", "elapsed"].includes(word)).flatMap((word) => word.includes(", ") ? word.split(", ").map((name) => `notify ${name}`) : [word])) {
      if (!/^(fleq |--)/.test(line)) { if (parseReplLine(line).kind !== "command") refused.push(line); continue; }
      clear();
      mocks.startP2Host.mockClear();
      // 起動の引数は、host を起こす所まで進めば受け付けられている
      if (await runCli(line.replace("fleq ", "").replace("<key>", "region").split(" ")) !== 0 && mocks.startP2Host.mock.calls.length === 0) refused.push(line);
      if (line === "fleq init") for (const item of /。(.+)をやり直したい時/.exec(tip)![1].split("や")) expect(stdout, tip).toContain(item);
    }
  }
  expect(refused).toEqual([]);
});

// P4-RGN-T02 acceptance (P4-RGN-AC02・AC03)
describe("P4-REGION-READ-001 設定した地域", () => {
  const SETTINGS = { apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake"] };
  const NOTICE = "設定した地域（region）";
  const start = async (region?: string): Promise<{ home?: unknown }> => {
    writeAt(join(tmp, "fleq-next"), { ...SETTINGS, ...(region == null ? {} : { region }) });
    expect(await ncStart(), region).toBe(0);
    return mocks.startP2Host.mock.calls[0][0];
  };
  // 製品が読み書きする設定の場所が、一時 directory に向いている。
  beforeEach(async () => { await runCli(["config", "path"]); expect(stdout.trim()).toBe(configFile()); clear(); });
  const notices = () => stdout.split("\n").filter((line) => line.includes(NOTICE));

  it("config set region は名前の付いた 1 行を出して打った字のまま保存し、決まらない字は一覧を出して何も書かない", async () => {
    expect(await runCli(["config", "set", "region", " 0920100 "])).toBe(0);
    expect(stdout).toBe("設定しました: region\n栃木県宇都宮市（0920100）。動いている FlEq では、起動し直すとこの地域に替わります。画面の表示にはまだ効きません\n");
    expect(readConfig()).toEqual({ region: "0920100" });
    clear();
    expect(await runCli(["config", "set", "region", "栃木県日光市/日光市今市"])).toBe(0);
    expect(stdout).toContain("\n栃木県日光市（0920600）、気象の区域は日光市今市（0920601）。動いている");
    const before = readFileSync(configFile());
    for (const [text, shown] of [["栃木県", "\n0920100 栃木県宇都宮市\n"], ["栃木県日光市", "\n0920605 日光市栗山\n"], ["宇都宮", "市区町村の一覧にありません。"]]) {
      clear();
      expect(await runCli(["config", "set", "region", text]), text).toBe(1);
      expect([stdout, stderr.startsWith("region に設定できない値です: "), stderr.includes(shown)], text).toEqual(["", true, true]);
      expect(readFileSync(configFile()).equals(before), text).toBe(true);
    }
  });

  it("起動は番号を host へ渡し、決まらない時だけ、設定の字を入れない 1 行を出す", async () => {
    // 表に無い字が入った file でも起動し、ほかの key も region も config set で直せる。
    expect((await start("宇都宮")).home).toBe("notFound");
    expect(notices()).toEqual([`${NOTICE}は、市区町村の一覧にありません。fleq config show で今の値を確かめ、fleq config set region で設定し直してください`]);
    expect(stdout + stderr).not.toContain("宇都宮");
    expect(await runCli(["config", "set", "sound", "false"])).toBe(0);
    expect(await runCli(["config", "set", "region", "0920100"])).toBe(0);
    expect(readConfig()).toEqual({ ...SETTINGS, region: "0920100", sound: false });
    expect((await start("栃木県日光市")).home).toEqual({ pref: "09", city: "0920600", weather: null, eew: "310", tsunami: [] });
    expect(notices()).toEqual([`${NOTICE}の気象の区域が決まりません。fleq config set region で選び直してください`]);
    expect((await start("栃木県宇都宮市")).home).toEqual({ pref: "09", city: "0920100", weather: "0920100", eew: "311", tsunami: [] });
    expect(notices()).toEqual([]);
    expect("home" in await start()).toBe(false);
    expect(notices()).toEqual([]);
  });
});

// P4-TSL-T06 acceptance (P4-TSL-AC11)
describe("P4-TSUNAMI-LINE-001 津波の線の点滅の設定", () => {
  it("config set tsunamiBlink は真偽だけを保存し、false の時だけ起動が host へ渡す", async () => {
    const SETTINGS = { apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake"] };
    const start = async (file: object) => { writeAt(join(tmp, "fleq-next"), file); expect(await ncStart()).toBe(0); return mocks.startP2Host.mock.calls[0][0]; };
    expect(await runCli(["config", "set", "tsunamiBlink", "false"])).toBe(0);
    expect([stdout, readConfig()]).toEqual(["設定しました: tsunamiBlink\n動いている FlEq では、起動し直すと替わります\n", { tsunamiBlink: false }]);
    expect(await runCli(["config", "set", "tsunamiBlink", "3"])).toBe(1);
    expect(readConfig()).toEqual({ tsunamiBlink: false });
    expect((await start({ ...SETTINGS, tsunamiBlink: false })).tsunamiBlink).toBe(false);
    for (const file of [SETTINGS, { ...SETTINGS, tsunamiBlink: true }]) expect("tsunamiBlink" in await start(file)).toBe(false);
  });
});

// P4-DSC-T01 acceptance (P4-DSC-AC01・AC02)
describe("P4-DISPLAY-SCALE-001 表示スケール", () => {
  const SETTINGS = { apiKey: "k0", appName: "fleq-new-test", classifications: ["telegram.earthquake"] };
  const NOTICE = "表示スケール（displayScale）は、100, 90, 80, 70, 60, 50 のどれでもないので、100% にします。fleq config set displayScale で設定し直してください";
  const start = async (file: object): Promise<{ scale?: unknown }> => {
    writeAt(join(tmp, "fleq-next"), file);
    expect(await ncStart()).toBe(0);
    return mocks.startP2Host.mock.calls[0][0];
  };
  const notices = () => stdout.split("\n").filter((line) => line.includes("表示スケール"));

  it("config set displayScale は 6 つの値だけを数で保存し、起動がその値を host へ渡す", async () => {
    expect(await runCli(["config", "set", "displayScale", "80"])).toBe(0);
    expect(stdout).toBe("設定しました: displayScale\n動いている FlEq では、起動し直すとこの大きさに替わります。開いている画面の大きさが替わらない時は、ブラウザで読み直してください\n");
    expect(readConfig()).toEqual({ displayScale: 80 });
    const before = readFileSync(configFile());
    for (const text of ["75", "110", "80%"]) {
      clear();
      expect(await runCli(["config", "set", "displayScale", text]), text).toBe(1);
      expect([stdout, stderr], text).toEqual(["", "displayScale に設定できない値です: 100, 90, 80, 70, 60, 50 のどれか（% は付けない）\n"]);
      expect(readFileSync(configFile()).equals(before), text).toBe(true);
    }
    expect((await start({ ...SETTINGS, displayScale: 80 })).scale).toBe(80);
    expect(notices()).toEqual([]);
    expect("scale" in await start(SETTINGS)).toBe(false);
    expect(notices()).toEqual([]);
  });

  it.each([[85], ["80"], [null], [[{ toString: 0 }]]])("file に手で書いた %j は、起動も設定の命令も断らず、端末の 1 行で知らせる", async (displayScale) => {
    expect("scale" in await start({ ...SETTINGS, displayScale })).toBe(false);
    expect(notices()).toEqual([NOTICE]);
    clear();
    expect(await runCli(["config", "show"])).toBe(0);
    expect(stdout).toContain("\ndisplayScale = （表示スケールに使えない値）\n");
    expect(await runCli(["config", "set", "sound", "false"])).toBe(0);
    expect(readConfig()).toEqual({ ...SETTINGS, displayScale, sound: false });
    expect(await runCli(["config", "set", "displayScale", "80"])).toBe(0);
    expect(readConfig()).toEqual({ ...SETTINGS, displayScale: 80, sound: false });
  });
});
