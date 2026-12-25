import { EventEmitter } from "node:events";
import { promises as fileSystem, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { startP2Host } from "../../src/host/host";
import { createRenderer } from "../../src/terminal/format";
import type { TerminalBatch } from "../../src/terminal/format";
import { createTerminalOutput } from "../../src/terminal/output";

const fakes = vi.hoisted(() => ({ spawn: null as null | ((...args: unknown[]) => unknown) }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: (...args: Parameters<typeof real.spawn>) => fakes.spawn == null ? real.spawn(...args) : fakes.spawn(...args) };
});
// 本物の通知を出さない（prompt-host.test.ts と同じ）。
vi.mock("../../src/notification-delivery/adapter", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/notification-delivery/adapter")>(),
  probeDesktopBackend: () => ({ kind: "idle" }),
  probeSoundBackend: async () => ({ kind: "delivered" }),
  runNotificationAttempt: async (attempt: { attemptId: string; intentId: string; channel: string }, clock: () => unknown) =>
    ({ kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() }),
  abortNotificationAttempt: async () => ({ stopped: true }),
}));

const cleanups: (() => Promise<void> | void)[] = [];
const ttys = [process.stdout, process.stderr].map((stream) => ({ stream, before: Object.getOwnPropertyDescriptor(stream, "isTTY") }));
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  fakes.spawn = null;
  for (const { stream, before } of ttys) if (before == null) Reflect.deleteProperty(stream, "isTTY"); else Object.defineProperty(stream, "isTTY", before);
  vi.restoreAllMocks();
});
function mainStderr(): string[] {
  const written: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { written.push(String(chunk)); return true; });
  return written;
}

describe("P4-TOUT-T03 接続を閉じられなかった 1 行（P4-TOUT-AC09 (2)(3)）", () => {
  const LINE = "終了時に dmdata.jp との接続を閉じられませんでした\n";
  type Writer = EventEmitter & { unref(): void; kill: ReturnType<typeof vi.fn> };
  function closing(spawned: () => Writer) {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    fakes.spawn = (...args) => { calls.push(args); return spawned(); };
    const written = mainStderr();
    const output = createTerminalOutput({ tipInterval: 0, write: (_batch, done) => { done(); } });
    output.sink.socketCloseFailed();
    const state = { closed: false };
    void output.close().then(() => { state.closed = true; });
    return { calls, written, state };
  }
  const writer = (): Writer => Object.assign(new EventEmitter(), { unref() {}, kill: vi.fn() });

  it("別の process に 1 回書かせ、その終わりまで close が終わらない。main は標準エラーへ書かない", async () => {
    const child = writer();
    const { calls, written, state } = closing(() => child);
    await vi.advanceTimersByTimeAsync(500);
    expect(state.closed).toBe(false);
    child.emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.closed).toBe(true);
    expect(calls).toEqual([[process.execPath, ["-e", "process.stderr.write(process.argv[1])", LINE], { stdio: ["ignore", "ignore", "inherit"] }]]);
    expect(written).toEqual([]);
  });

  it("終わらない process は 1 秒で待つのをやめ、止めない", async () => {
    const child = writer();
    const { state } = closing(() => child);
    await vi.advanceTimersByTimeAsync(999);
    expect(state.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.closed).toBe(true);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it.each(["例外", "error"])("起動の失敗（%s）は 1 秒を待たない", async (failure) => {
    const child = writer();
    const { state } = closing(() => { if (failure === "例外") throw new Error("spawn"); return child; });
    if (failure === "error") child.emit("error", new Error("spawn"));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.closed).toBe(true);
  });
});

describe("P4-TOUT-T04 診断の失敗の 1 行（P4-TOUT-AC02）", () => {
  const base = performance.now();
  const clock = () => ({ wallTimeMs: Date.parse("2011-03-11T14:49:01+09:00") + Math.trunc(performance.now() - base), monotonicMs: performance.now() });
  async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
    const end = performance.now() + 15_000;
    while (!await condition()) {
      if (performance.now() > end) throw new Error("condition not reached");
      await new Promise((done) => { setTimeout(done, 5); });
    }
  }

  it("標準エラーが端末なら main は書かず、書き手が返事をしない間も次の報が画面の値まで進み、返事の後に 1 行と打ちかけの入力の行が出る", async () => {
    for (const { stream } of ttys) Object.defineProperty(stream, "isTTY", { value: true, configurable: true, writable: true });
    const written = mainStderr();
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((done) => wss.once("listening", done));
    const sockets: WebSocket[] = [];
    wss.on("connection", (ws) => { sockets.push(ws); ws.on("error", () => {}); });
    cleanups.push(() => new Promise<void>((done) => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }));
    const path = await fileSystem.mkdtemp(join(tmpdir(), "fleq-tout-"));
    cleanups.push(() => fileSystem.rm(path, { recursive: true, force: true }));
    const batches: TerminalBatch[] = [], waiting: (() => void)[] = [];
    const output = createTerminalOutput({ tipInterval: 0, clock, write: (batch, done) => { batches.push(batch); waiting.push(done); } });
    cleanups.push(() => output.close());
    const readline = createInterface({ input: new PassThrough(), output: new PassThrough(), terminal: true, prompt: "FlEq> " });
    cleanups.push(() => { readline.close(); });
    output.bind(readline);
    readline.write("sta");
    const host = await startP2Host({ wsUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, stateDirectory: join(path, "state"),
      diagnosticDirectory: join(path, "diagnostics"), displayPort: 0, clock, observe: null, terminal: output.sink });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    await until(() => sockets.length === 1);
    const snapshot = async (): Promise<string> => (await fetch(`http://127.0.0.1:${host.displayPort}/snapshot`)).text();
    expect(await snapshot()).not.toContain("大津波警報");
    output.line("書き手を詰まらせる 1 行");
    // 次の追記だけを失敗させる。
    await host.flushDiagnostics();
    const append = vi.spyOn(fileSystem, "appendFile").mockRejectedValueOnce(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }));
    sockets[0].send("not json");
    await until(() => output.held() > 0 || written.length > 0);
    expect(append.mock.calls[0]?.[0]).toMatch(/diagnostics-\d{4}-\d{2}-\d{2}\.jsonl$/);
    expect(written).toEqual([]);

    sockets[0].send(JSON.stringify({ type: "data", version: "2.0", classification: "telegram.earthquake", id: "id", format: "xml", encoding: "utf-8", compression: null,
      head: { type: "VTSE41", author: "JMA", time: "2024-06-13T00:00:00Z", test: false, xml: true }, xmlReport: { control: { status: "通常" } },
      body: readFileSync("test/fixtures/32-39_11_02_250206_VTSE41.xml", "utf8") }));
    await until(async () => (await snapshot()).includes("大津波警報"));
    expect(batches).toHaveLength(1);

    waiting.shift()!();
    const text = createRenderer(0).render(batches[1]);
    expect(text).toMatch(/^\r\x1b\[K診断ログに書けなかった記録: \{[^\n]*"reason":"diagnosticSinkFailed"[^\n]*\}\nFlEq> sta/);
    expect(text).toContain("大津波警報");
    expect(written).toEqual([]);
  });
});
