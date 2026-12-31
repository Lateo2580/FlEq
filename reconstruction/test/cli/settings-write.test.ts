import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { P2HostConfig } from "../../src/host/host";
import { runCli } from "../../src/cli/cli";

// P4-SET-T02 acceptance (P4-SET-AC02): 起動の入口（runCli）が host に渡した保存の口と、本物の REPL を、同じ一時 directory の設定の file で動かす。host と端末は偽物。
type FakeReadline = { line: (text: string) => void };
const mocks = vi.hoisted(() => ({ startP2Host: vi.fn(), readline: null as FakeReadline | null }));
vi.mock("../../src/host/host", () => ({ startP2Host: mocks.startP2Host }));
vi.mock("../../src/host/dmdata-rest", () => ({ exchange: async () => ({ kind: "failed" }) }));
vi.mock("../../src/terminal/output", () => ({ createTerminalOutput: () => ({ sink: {}, control: { promptLabel: () => "FlEq> ", promptFault: () => null }, output: process.stdout, drained: () => true,
  line: () => {}, bind: () => {}, attach: () => {}, close: async () => {} }) }));
vi.mock("node:readline", () => ({ createInterface: () => {
  const handlers: Record<string, ((text: string) => void)[]> = {};
  const fake = { on: (event: string, handler: (text: string) => void) => { (handlers[event] ??= []).push(handler); return fake; }, setPrompt: () => {}, prompt: () => {}, line: (text: string) => handlers.line.forEach((handler) => handler(text)),
    close: () => handlers.close.splice(0).forEach((handler) => handler("")) };
  mocks.readline = fake;
  return fake;
} }));
// 設定の書き込み 1 回ごとの中身。gate が在る間は、一時 file を開いた後、書く前で止まる。read が在る間は、読み直しの返事が止まる。fail なら開けない。
const writes = vi.hoisted(() => ({ log: [] as unknown[], gate: null as Promise<void> | null, read: null as Promise<void> | null, fail: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...args) => {
    if (args[1] !== "wx") return actual.open(...args);
    if (writes.fail) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    const handle = await actual.open(...args), writeFile = handle.writeFile.bind(handle);
    return Object.assign(handle, { writeFile: async (...rest: Parameters<typeof writeFile>) => { writes.log.push(JSON.parse(String(rest[0]))); await writes.gate; return writeFile(...rest); } });
  };
  const readFile: typeof actual.readFile = Object.assign(async (...args: Parameters<typeof actual.readFile>) => { await writes.read; return actual.readFile(...args); });
  return { ...actual, open, readFile };
});

// 試験が時間切れで終わり、残った保存が後で保存先を引いても、本物の設定に書かない。
process.env.XDG_CONFIG_HOME = join(tmpdir(), "fleq-set-none");
const BASE = { apiKey: "k0", appName: "fleq-new-test", classifications: ["eew.forecast"] };
let tmp = "";
const configFile = () => join(tmp, "fleq-next", "config.json");
const readConfig = (): unknown => JSON.parse(readFileSync(configFile(), "utf8"));
const writeConfig = (value: unknown) => writeFileSync(configFile(), JSON.stringify(value));
const ended: Promise<unknown>[] = [];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "fleq-set-"));
  vi.stubEnv("XDG_CONFIG_HOME", tmp);
  vi.stubEnv("DMDATA_API_KEY", undefined);
  vi.stubEnv("FLEQ_WS_URL", undefined);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  mkdirSync(join(tmp, "fleq-next"));
  writeConfig(BASE);
  mocks.startP2Host.mockReset();
  Object.assign(writes, { log: [], gate: null, read: null, fail: false });
});
// 途中で落ちた試験も終わらせる。runCli は保存の列を待って戻るので、それを待ってから環境を戻す（残った保存が本物の設定へ書かないため）。
afterEach(async () => { release(); mocks.readline?.line("quit"); await Promise.all(ended.splice(0)); vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(tmp, { recursive: true, force: true }); });

const fakeHost = () => ({ displayPort: null, stop: async () => ({ code: 0 }), flushDiagnostics: async () => {}, reconnect: () => "connected", openDisplay: async () => ({ kind: "failed" }), closeDisplay: async () => "notOpen",
  status: () => ({ connection: "connected", socketId: null, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0, display: null, lastLossFrameWallMs: null, classifications: null }) });
const saveOf = () => { const config: P2HostConfig = mocks.startP2Host.mock.calls[0][0]; return config.saveSetting!; };
async function start() {
  mocks.readline = null;
  mocks.startP2Host.mockResolvedValue(fakeHost());
  const result = runCli([]);
  ended.push(result);
  await vi.waitFor(() => expect(mocks.readline).not.toBeNull());
  return { save: saveOf(), type: (line: string) => mocks.readline!.line(line), quit: () => { mocks.readline!.line("quit"); return result; } };
}
let release = () => {};
function hold(): void { writes.gate = new Promise((done) => { release = () => { writes.gate = null; done(); }; }); }

it("P4-SET-T02: 変えてよい 2 つの項目だけを、直前の file に重ねて保存する。ほかの項目と使えない値は同じ答えで、file を変えない", async () => {
  const { save, quit } = await start();
  // 起動の後に別の端末が書き終えた値（鍵を含む）は残る。
  writeConfig({ ...BASE, apiKey: "k1", sound: false });
  expect([await save("tsunamiBlink", false), await save("displayScale", 80), await save("tsunamiBlink", true)]).toEqual([{ view: { tsunamiBlink: false } }, { view: { scale: 80 } }, { view: { tsunamiBlink: undefined } }]);
  const saved = { ...BASE, apiKey: "k1", sound: false, tsunamiBlink: true, displayScale: 80 };
  expect(readConfig()).toEqual(saved);
  for (const [key, value] of [["apiKey", "k2"], ["sound", true], ["displayToken", "t"], ["nosuch", 1], ["constructor", 1], ["displayScale", "80"], ["displayScale", 85], ["displayScale", null], ["tsunamiBlink", "false"]] as const)
    expect(await save(key, value), key).toBe("invalid");
  expect([readConfig(), writes.log.length]).toEqual([saved, 3]);
  // 読めない file と書けない file では、file も渡した値も変わらない。
  writes.fail = true;
  expect([await save("displayScale", 50), readConfig()]).toEqual(["failed", saved]);
  writes.fail = false;
  writeConfig({ ...BASE, sound: "yes" });
  expect([await save("displayScale", 50), readConfig()]).toEqual(["failed", { ...BASE, sound: "yes" }]);
  rmSync(configFile());
  expect([await save("displayScale", 50), readConfig()]).toEqual([{ view: { scale: 50 } }, { displayScale: 50 }]);
  await quit();
});

it("P4-SET-T02: REPL の保存の途中 → 画面 → REPL の続けた変更 3 つ は、画面、REPL の 1 件の順に終わり、全部が残る", async () => {
  const { save, type, quit } = await start();
  hold();
  type("sound off");
  await vi.waitFor(() => expect(writes.log).toHaveLength(1));
  const pressed = save("displayScale", 80);
  for (const line of ["notify eew off", "notify tsunami off", "clock now"]) type(line);
  await new Promise((done) => setTimeout(done, 20));
  expect(writes.log).toHaveLength(1);
  release();
  expect(await pressed).toEqual({ view: { scale: 80 } });
  await vi.waitFor(() => expect(writes.log).toHaveLength(3));
  const first = { ...BASE, sound: false }, second = { ...first, displayScale: 80 }, last = { ...second, notify: { eew: false, tsunami: false }, promptClock: "clock" };
  expect(await quit()).toBe(0);
  expect([writes.log, readConfig()]).toEqual([[first, second, last], last]);
});

it("P4-SET-T02: 画面の保存は、REPL が持ち続ける値を重ねない", async () => {
  const { save, type, quit } = await start();
  type("sound off");
  await vi.waitFor(() => expect(readConfig()).toEqual({ ...BASE, sound: false }));
  writeConfig({ ...BASE, sound: true });
  await save("displayScale", 80);
  expect(readConfig()).toEqual({ ...BASE, sound: true, displayScale: 80 });
  await quit();
});

it("P4-SET-T02: 終わりは、画面だけが保存している時も、途中の 1 件を待つ", async () => {
  const { save, quit } = await start();
  hold();
  const pressed = save("displayScale", 80);
  await vi.waitFor(() => expect(writes.log).toHaveLength(1));
  let done = false;
  const result = quit().finally(() => { done = true; });
  await new Promise((wait) => setTimeout(wait, 50));
  expect(done).toBe(false);
  release();
  expect([await result, await pressed, readConfig()]).toEqual([0, { view: { scale: 80 } }, { ...BASE, displayScale: 80 }]);
});

it("P4-SET-T02: REPL の保存が file を読み直している間に、画面、REPL の順に届いた変更は、その順に保存される", async () => {
  const { save, type, quit } = await start();
  let read = () => {};
  writes.read = new Promise((done) => { read = () => { writes.read = null; done(); }; });
  release = () => read();
  type("sound off");
  await new Promise((done) => setTimeout(done, 20));
  const pressed = save("displayScale", 80);
  for (const line of ["clock now", "notify tsunami off"]) type(line);
  read();
  expect(await pressed).toEqual({ view: { scale: 80 } });
  expect(await quit()).toBe(0);
  const screen = writes.log.findIndex((item) => JSON.stringify(item).includes("displayScale"));
  expect(JSON.stringify(writes.log.slice(0, screen + 1))).not.toMatch(/promptClock|tsunami/);
  expect(readConfig()).toEqual({ ...BASE, sound: false, displayScale: 80, notify: { tsunami: false }, promptClock: "clock" });
});
