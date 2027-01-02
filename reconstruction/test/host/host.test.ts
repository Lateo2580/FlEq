import { execFileSync } from "node:child_process";
import { existsSync, promises as fileSystem, readFileSync } from "node:fs";
import { get } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import type { P2HostObservation } from "../../contracts/p2-eew-e01.types";
import type { ClockReading } from "../../contracts/p2-shared-runtime.types";
import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types";
import type { DmdataSubscription } from "../../contracts/p3-dmdata-connect.types";
import type { DmdataSocket, SocketCloseResult, SocketListResult, SocketStartResult } from "../../src/host/dmdata-rest";
import { createNotificationGate, receiveDmdataTime } from "../../src/cli/notification-gate";
import { notificationSettingsFrom } from "../../src/cli/repl";
import { startP2Host } from "../../src/host/host";
import type { P2HostConfig } from "../../src/host/host";
import { RuntimeCompositionRoot, linkedUnitTable } from "../../src/runtime/composition-root";
import type { CompositionOptions } from "../../src/runtime/composition-root";

// channelsDown: 前回の起動の通知を pending のまま保存するため、probe で両 channel を使えなくする（P3-CK-T01）。
const hook = vi.hoisted(() => ({ probeGate: null as Promise<void> | null, channelsDown: false }));
// AC11(f): 本物の owner の thread（TEST-PATH (3)）。返信を host から止めるのは stall の試験と、溢れを決め打ちにする容量の拒否の試験だけで、
// 既定ではどの返信もそのまま通す。
const owners = vi.hoisted(() => ({ hold: false, held: [] as (() => void)[], live: new Set<{ terminate(): Promise<number> }>(), workerData: [] as unknown[],
  // restart の試験が 2 台目の owner の復元結果（U-E の保存世代）を読む。
  restored: [] as { unit: string; persistence: { savedGeneration: number | null }; pendingIntents?: readonly unknown[] }[] }));
vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  class Worker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      owners.workerData.push(args[1]?.workerData);
      owners.live.add(this);
      this.once("exit", () => { owners.live.delete(this); });
    }
    override emit(event: string | symbol, ...args: unknown[]): boolean {
      const reply = args[0] as { kind?: string; units?: typeof owners.restored } | undefined;
      if (event === "message" && reply?.kind === "restored") owners.restored.push(...reply.units!);
      if (event !== "message" || !owners.hold) return super.emit(event, ...args);
      owners.held.push(() => { super.emit(event, ...args); });
      return true;
    }
  }
  return { ...actual, Worker };
});
// P3-C2-AC09: no test reaches dmdata. Every host REST call goes to the test's handler; a call without one fails the test.
const rest = vi.hoisted(() => ({
  list: null as ((status: "open" | "waiting") => Promise<SocketListResult>) | null,
  close: null as ((id: number) => Promise<SocketCloseResult>) | null,
  start: null as ((signal?: AbortSignal) => Promise<SocketStartResult>) | null,
  calls: [] as string[],
  subscriptions: [] as DmdataSubscription[],
  unmocked: [] as string[],
}));
vi.mock("../../src/host/dmdata-rest", () => {
  const unmocked = (name: string) => { rest.unmocked.push(name); return Promise.resolve({ kind: "failed" as const, answered: false, retryAfterMs: null }); };
  return {
    listSockets: (_apiKey: string, status: "open" | "waiting") => { rest.calls.push(`list:${status}`); return rest.list?.(status) ?? unmocked("list"); },
    closeSocket: (_apiKey: string, id: number) => { rest.calls.push(`delete:${id}`); return rest.close?.(id) ?? unmocked("delete"); },
    startSocket: (subscription: DmdataSubscription, signal?: AbortSignal) => {
      rest.calls.push("start");
      rest.subscriptions.push(subscription);
      return rest.start?.(signal) ?? unmocked("start");
    },
  };
});
// P3-CK-T01: host が composition root へ渡した根拠の状態と締切の印を試験が読む（判定は product のまま通す）。
const roots = vi.hoisted(() => ({ options: null as CompositionOptions | null }));
vi.mock("../../src/runtime/composition-root", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/runtime/composition-root")>();
  class RuntimeCompositionRoot extends actual.RuntimeCompositionRoot {
    constructor(...args: ConstructorParameters<typeof actual.RuntimeCompositionRoot>) { super(...args); roots.options = args[2]; }
  }
  return { ...actual, RuntimeCompositionRoot };
});
// 配送の完了を数える（restart の試験が両 channel の配送の世代を待つ）。
const deliveries = vi.hoisted(() => ({ delivered: 0, channels: [] as string[] }));
// AC12: the publisher thread must not decode; every call made in this thread is counted.
const decodes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/decode-material/decode-material", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/decode-material/decode-material")>();
  return { ...actual, decodeMaterial: (item: Parameters<typeof actual.decodeMaterial>[0]) => {
    decodes.count += 1;
    return actual.decodeMaterial(item);
  } };
});
// The product notification backends would pop a real notification and play a sound for every EEW; the asset base is real.
vi.mock("../../src/notification-delivery/adapter", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/notification-delivery/adapter")>(),
  probeDesktopBackend: () => hook.channelsDown ? { kind: "unavailable", reason: "backendMissing" } : { kind: "idle" },
  probeSoundBackend: async () => { await hook.probeGate; return hook.channelsDown ? { kind: "failed", reason: "notStarted" } : { kind: "delivered" }; },
  runNotificationAttempt: async (attempt: { attemptId: string; intentId: string; channel: string }, clock: () => unknown) =>
    (deliveries.delivered += 1, deliveries.channels.push(attempt.channel), { kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() }),
  abortNotificationAttempt: async () => ({ stopped: true }),
}));

const EEW_AT = 1_713_363_299_001; // 37_01_01 VXSE43 ReportDateTime + 1 ms (same anchor as display-wiring)
const base = performance.now();
const skew = { ms: 0 };
const clock = () => {
  const monotonicMs = performance.now() + skew.ms;
  return { wallTimeMs: EEW_AT + Math.trunc(monotonicMs - base), monotonicMs };
};

// P3-CK-T01: 試験が決める時計。monotonic は進めた分だけ進み、wall は Wb＋ずれ＋進み。休止（pause）は wall と本当の時刻にだけ足す。
const K9_WB = Date.parse("2026-01-01T03:00:00Z");
const K9_M0 = 1_000_000;
const k9 = { advanced: 0, skew: 0, pause: 0 };
const k9Clock = (): ClockReading => ({ wallTimeMs: K9_WB + k9.skew + k9.advanced + k9.pause, monotonicMs: K9_M0 + k9.advanced });
const k9True = () => K9_WB + k9.advanced + k9.pause;

// K6（P3-LIFE-AC13）: 既存の start の mock は host の時計と同じ time を持つ（無いと接続ごとに hostClockUnverified が出る）。
const startTime = () => new Date(clock().wallTimeMs).toISOString();

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  hook.probeGate = null;
  hook.channelsDown = false;
  Object.assign(k9, { advanced: 0, skew: 0, pause: 0 });
  owners.hold = false;
  owners.held.length = 0;
  owners.restored.length = 0;
  deliveries.delivered = 0;
  deliveries.channels.length = 0;
  skew.ms = 0;
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  // Y6: no test leaves an owner thread running.
  await until(() => owners.live.size === 0);
  const unmocked = rest.unmocked.splice(0);
  Object.assign(rest, { list: null, close: null, start: null, calls: [], subscriptions: [] });
  expect(unmocked).toEqual([]);
});

async function until(condition: () => boolean | Promise<boolean>, milliseconds = 8_000): Promise<void> {
  const end = performance.now() + milliseconds;
  while (!(await condition())) {
    if (performance.now() > end) throw new Error("condition not reached");
    await new Promise((done) => setImmediate(done));
  }
}

async function localServer() {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.once("listening", done));
  const sockets: WebSocket[] = [];
  const received: string[] = [];
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("message", (data) => { received.push(data.toString()); });
    ws.on("error", () => {});
  });
  cleanups.push(() => new Promise<void>((done) => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }));
  return { sockets, received, url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/?token=secret-value` };
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as AddressInfo; probe.close(() => done(port)); });
  });
}

async function directories() {
  const path = await fileSystem.mkdtemp(join(tmpdir(), "fleq-a10-host-"));
  cleanups.push(() => fileSystem.rm(path, { recursive: true, force: true }));
  return { stateDirectory: join(path, "state"), diagnosticDirectory: join(path, "diagnostics") };
}

async function start(url: string, dirs: Awaited<ReturnType<typeof directories>>, observations: P2HostObservation[] = []) {
  const host = await startP2Host({ wsUrl: url, ...dirs, displayPort: 0, clock, observe: (o) => { observations.push(o); } });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  return host;
}

function fetchJson<Body>(port: number, path: string): Promise<Body> {
  return new Promise((resolveBody, reject) => {
    get({ host: "127.0.0.1", port, path, agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("end", () => resolveBody(JSON.parse(body)));
    }).on("error", reject);
  });
}

type Sse = { snapshots: DisplaySnapshot[]; heartbeats: string[]; closed: boolean };
function events(port: number): Promise<Sse> {
  return new Promise((resolveStream, reject) => {
    get({ host: "127.0.0.1", port, path: "/events", agent: false }, (response) => {
      const stream: Sse = { snapshots: [], heartbeats: [], closed: false };
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const lines = frame.split("\n");
          const data = JSON.parse(lines[lines.length - 1].slice("data: ".length));
          if (frame.startsWith("event: snapshot")) stream.snapshots.push(data);
          else stream.heartbeats.push(data.worker.state);
        }
      });
      response.on("close", () => { stream.closed = true; });
      response.on("error", () => {});
      resolveStream(stream);
    }).on("error", reject);
  });
}

const snapshot = (port: number) => fetchJson<DisplaySnapshot>(port, "/snapshot");
const vxse43 = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
function dataFrame(headType: string, body: string): string {
  return JSON.stringify({ type: "data", version: "2.0", classification: "eew.forecast", id: "id", format: "xml",
    encoding: "utf-8", compression: null, head: { type: headType, author: "JMA", time: "2024-06-13T00:00:00Z", test: false, xml: true },
    xmlReport: { control: { status: "通常" } }, body });
}
const junk = () => dataFrame("VPWW57", "x");
async function diagnostics(dir: string): Promise<string> {
  const names = await fileSystem.readdir(dir).catch(() => [] as string[]);
  return (await Promise.all(names.map((name) => fileSystem.readFile(join(dir, name), "utf8")))).join("");
}

describe("P2-A10-T06 host wiring (AC12, AC13)", () => {
  it("frames: ping gets its pong, control frames are not input, a rejected frame is, data reaches the snapshot; observe and signal", async () => {
    const server = await localServer();
    const dirs = await directories();
    const observations: P2HostObservation[] = [];
    let releaseProbe = () => {};
    hook.probeGate = new Promise<void>((done) => { releaseProbe = done; });
    const host = await start(server.url, dirs, observations);
    const stream = await events(host.displayPort);
    await until(() => server.sockets.length === 1 && stream.snapshots.length >= 1);
    // Startup publishes the checking snapshot first; the probe result changes it afterwards.
    expect(stream.snapshots[0].channels).toEqual({ desktop: "checking", sound: "checking" });
    releaseProbe();
    await until(() => stream.snapshots.some((item) => item.channels.sound !== "checking" && item.channels.desktop !== "checking"));
    const [ws] = server.sockets;
    ws.send(JSON.stringify({ type: "start", socketId: 1, classifications: ["eew.forecast"], time: startTime() }));
    ws.send(JSON.stringify({ type: "ping", pingId: "ping-7" }));
    ws.send(JSON.stringify({ type: "surprise" }));
    await until(() => server.received.length === 1);
    expect(JSON.parse(server.received[0])).toEqual({ type: "pong", pingId: "ping-7" });
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("unknown-control"));
    // Control frames are not input: after a tick has projected, lastInputAt is still null.
    await new Promise((done) => setTimeout(done, 1_300));
    expect((await snapshot(host.displayPort)).connection.lastInputAt).toBeNull();
    // A frame ingress rejects is still an input.
    ws.send("not json");
    await until(async () => (await snapshot(host.displayPort)).connection.lastInputAt != null);
    ws.send(dataFrame("VXSE43", vxse43));
    await until(async () => (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    await until(() => stream.snapshots.length >= 2);
    const times = (point: "T0" | "T1" | "T2" | "T3" | "T4") => observations.flatMap((o) =>
      o.kind === "marker" && o.point === point && (!("inputId" in o) || o.inputId === "input-2") ? [o.monotonicMs] : []);
    const decoded = () => observations.find((o) => o.kind === "decode" && o.inputId === "input-2");
    // T3/T4 carry no input id: take the first ones at or after this input's decode.
    const after = (point: "T3" | "T4", from: number) => times(point).find((time) => time >= from);
    await until(() => { const d = decoded(); const t3 = d?.kind === "decode" ? after("T3", d.endedMonotonicMs) : undefined;
      return t3 != null && after("T4", t3) != null && observations.some((o) => o.kind === "publishSerialization")
        && observations.some((o) => o.kind === "processing"); });
    const decode = decoded();
    if (decode?.kind !== "decode") throw new Error("decode observation missing");
    const t3 = after("T3", decode.endedMonotonicMs)!;
    const order = [times("T0")[0], times("T1")[0], times("T2")[0], decode.startedMonotonicMs, decode.endedMonotonicMs, t3, after("T4", t3)!];
    expect(order.every((value, index) => index === 0 || value >= order[index - 1])).toBe(true);
    expect(observations.some((o) => o.kind === "processing")).toBe(true);
    expect(observations.some((o) => o.kind === "publishSerialization")).toBe(true);
    // The termination signal reaches shutdownRuntime: the last published snapshot says stopped.
    process.emit("SIGTERM");
    await until(() => stream.snapshots.at(-1)?.connection.state === "stopped" && stream.snapshots.at(-1)?.worker.state === "stopped");
  });

  // P4-NC-T06 受入（P4-NC-AC05）: 確かめの前は欄が無く、道具の無い起動の後は使えない出口の名前が入る。
  it("P4-NC-T06 status() names the channels the startup probe found unavailable", async () => {
    const server = await localServer();
    let releaseProbe = () => {};
    hook.probeGate = new Promise<void>((done) => { releaseProbe = done; });
    hook.channelsDown = true;
    const host = await start(server.url, await directories());
    expect(host.status()).not.toHaveProperty("unavailableChannels");
    releaseProbe();
    await until(async () => (await snapshot(host.displayPort)).channels.sound !== "checking");
    expect(host.status().unavailableChannels).toEqual(["desktop", "sound"]);
  });

  it("initial connection failure rejects without leaking the URL, and shutdownRuntime and the display server close", async () => {
    const [wsPort, displayPort, dirs] = [await freePort(), await freePort(), await directories()];
    const error = await startP2Host({ wsUrl: `ws://127.0.0.1:${wsPort}/?token=secret-value`, ...dirs, displayPort,
      clock, observe: null }).catch((rejected: Error) => rejected);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("secret-value");
    expect(await fileSystem.readdir(dirs.diagnosticDirectory)).toContain("shutdown-summary.json");
    await new Promise<void>((done, fail) => {
      const connection = connect(displayPort, "127.0.0.1", () => { connection.destroy(); fail(new Error("display server still open")); });
      connection.on("error", () => done());
    });
  });

  it("close and error frame: connectionLost then reconnecting, one connection again after exactly 5 s, none after stop()", async () => {
    const server = await localServer();
    const host = await start(server.url, await directories());
    await until(() => server.sockets.length === 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    server.sockets[0].terminate();
    await until(async () => (await snapshot(host.displayPort)).connection.state === "reconnecting");
    vi.advanceTimersByTime(4_999);
    await new Promise((done) => setImmediate(done));
    expect(server.sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await until(() => server.sockets.length === 2);
    await until(() => server.sockets[1].readyState === 1);
    // An error frame is treated as a close: the host drops the connection and reconnects after 5 s.
    server.sockets[1].send(JSON.stringify({ type: "error", error: { message: "server error", code: 4000 } }));
    await until(() => server.sockets[1].readyState === 3);
    vi.advanceTimersByTime(4_999);
    await new Promise((done) => setImmediate(done));
    expect(server.sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    await until(() => server.sockets.length === 3);
    await until(() => server.sockets[2].readyState === 1);
    await host.stop();
    vi.advanceTimersByTime(20_000);
    await new Promise((done) => setImmediate(done));
    expect(server.sockets).toHaveLength(3);
  });

  it("capacity rejection: stop own connection, record the boundary, reconnect only after the mailbox drained", async () => {
    const server = await localServer();
    const dirs = await directories();
    const observations: P2HostObservation[] = [];
    const host = await start(server.url, dirs, observations);
    await until(() => server.sockets.length === 1);
    // 130 small frames fill the 120-item normal lane; a frame arriving after that is rejected by itemLimit.
    // burst は複数の turn に分かれて届くことがあり、その間に owner が捌くと 120 件に届かず溢れない（CI で 8 秒切れ）。owner の返信を
    // 止めて溢れを決め打ちにし、host が自分の接続を切った（server 側の close）ところで返信を流す。
    owners.hold = true;
    for (let index = 0; index < 130; index++) server.sockets[0].send(junk());
    await until(() => server.sockets[0].readyState === 3);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    // CI の 8 秒切れ（12-18）は記録から筋を分けられなかった。切れたら最後の mailbox の観測を失敗の文に載せる（T06 案 A）。
    await until(() => server.sockets.length === 2).catch((error: Error) => {
      const mailboxes = observations.filter((o) => o.kind === "mailbox").slice(-2);
      const decodes = observations.filter((o) => o.kind === "decode");
      const { connection, failedAttempts, lastFailure } = host.status();
      throw new Error(`${error.message} at ${performance.now()}: last mailboxes ${JSON.stringify(mailboxes)}, decode ${decodes.length} (last ended ${
        decodes.at(-1)?.endedMonotonicMs}), held ${owners.held.length}, connection ${connection} failedAttempts ${failedAttempts} lastFailure ${lastFailure}`);
    });
    const decodedBeforeReconnect = observations.filter((o) => o.kind === "decode").length;
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes('"component":"host"'));
    const boundary = (await diagnostics(dirs.diagnosticDirectory)).split("\n").filter((line) => line.includes('"component":"host"'));
    const { count } = JSON.parse(boundary[0]) as { count: number };
    expect(count).toBeGreaterThanOrEqual(120);
    expect(JSON.parse(boundary[0])).toMatchObject({ reason: "mailboxRejectedItemLimit", inputId: `input-${count}` });
    // Reconnect only after every accepted input was drained.
    expect(decodedBeforeReconnect).toBe(count);
    // The event timestamp is the wall clock of the rejected frame's receive callback, i.e. the loss start.
    const t0 = observations.find((o) => o.kind === "marker" && o.point === "T0" && o.inputId === `input-${count + 1}`);
    if (t0?.kind !== "marker") throw new Error(`T0 of the rejected input-${count + 1} missing`);
    expect(Math.abs(JSON.parse(boundary[0]).timestamp - (EEW_AT + Math.trunc(t0.monotonicMs - base)))).toBeLessThanOrEqual(1);
    // Parser input past the boundary ends "reconnecting".
    await until(() => server.sockets[1].readyState === 1);
    server.sockets[1].send(junk());
    await until(async () => (await snapshot(host.displayPort)).connection.state === "connected");
  });

  it("stall: unfinished work for 5 s becomes stalled with an immediate heartbeat, progress makes it healthy again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = await localServer();
    const dirs = await directories();
    const host = await start(server.url, dirs);
    const stream = await events(host.displayPort);
    await until(() => server.sockets.length === 1);
    // The owner's reply is held, so the input stays unfinished while 5 s pass and the tick runs.
    owners.hold = true;
    server.sockets[0].send(junk());
    await until(() => owners.held.length === 1);
    skew.ms += 5_000;
    vi.advanceTimersByTime(1_000);
    await until(() => stream.heartbeats.length === 1);
    // P3-C3B-AC06(b): every owner reply is held, so the weatherCurrent owner is stalled and unresponsive (shown).
    expect(stream.heartbeats).toEqual(["unresponsive"]);
    // The same tick's drainDiagnostics reports the stop.
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("mailboxStalled"));
    expect((await fetchJson<{ worker: string }>(host.displayPort, "/healthz")).worker).toBe("unresponsive");
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    vi.advanceTimersByTime(1_000);
    await until(() => stream.heartbeats.length === 2);
    expect(stream.heartbeats).toEqual(["unresponsive", "healthy"]);
    expect((await fetchJson<{ worker: string }>(host.displayPort, "/healthz")).worker).toBe("healthy");
  });

  it("restart: the saved U-E generation is restored by a second host on the same directories", async () => {
    const server = await localServer();
    const dirs = await directories();
    const first = await start(server.url, dirs);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    // 入力の保存は世代 1 に過ぎず、配送の結果（intentUpdate）が後から世代を進める。両 channel の配送が終わる前に比べる元を
    // 取ると、stop() が保存する世代より古くなる。
    await until(async () => {
      const persistence = (await snapshot(first.displayPort)).persistence["U-E"];
      return deliveries.delivered === 2 && persistence?.kind === "saved" && (persistence.savedGeneration ?? 0) > 0;
    });
    const saved = (await first.stop()).persistence["U-E"];
    expect(saved?.kind).toBe("saved");
    expect(saved?.savedGeneration).toBeGreaterThan(0);
    owners.restored.length = 0;
    const second = await start(server.url, dirs);
    const restored = await snapshot(second.displayPort);
    expect(restored.recovery.restoration["U-E"].kind).toBe("restored");
    // 復元直後は通知の期限で deadlineOwner が世代を進めうるので、currentGeneration は比べない。
    expect(owners.restored.find((unit) => unit.unit === "U-E")?.persistence.savedGeneration).toBe(saved?.savedGeneration);
    expect(restored.current.eew.items[0].activeCount).toBe(0); // 緊急地震速報の現況は保存しない（P4-EEX-AC02 (2)）
  });

  it("sound asset base does not depend on cwd (compiled layout)", () => {
    const adapter = resolve("reconstruction/dist/src/notification-delivery/adapter.js");
    const path = execFileSync(process.execPath, ["-e", `process.stdout.write(require(${JSON.stringify(adapter)}).resolveRepoPath("reconstruction/assets/sounds/weather-info.wav"))`],
      { cwd: tmpdir(), encoding: "utf8" });
    expect(path).toBe(resolve("reconstruction/assets/sounds/weather-info.wav"));
    expect(existsSync(path)).toBe(true);
  });
});

const subscription: DmdataSubscription = { apiKey: "KEY-SECRET-2", appName: "fleq-p3-test", classifications: ["eew.forecast", "eew.warning"] };
const socketOf = (id: number, appName: string | null, status = "open"): DmdataSocket => ({ id, appName, status, classifications: ["eew.forecast"] });
const listing = (open: readonly DmdataSocket[], waiting: readonly DmdataSocket[] = []) =>
  async (status: "open" | "waiting"): Promise<SocketListResult> => ({ kind: "ok", sockets: status === "open" ? open : waiting, date: null });
const failed = async () => ({ kind: "failed" as const, answered: false, retryAfterMs: null });
const opened = (url: string, id: number) => async (): Promise<SocketStartResult> => ({ kind: "ok", id, url, protocol: ["dmdata.v2"] });
const deletes = () => rest.calls.filter((call) => call.startsWith("delete:"));
const turn = () => new Promise((done) => setImmediate(done));
// Real time while setTimeout is faked (the host tick stays a real setInterval).
const pause = (milliseconds: number) => { const end = performance.now() + milliseconds; return until(() => performance.now() >= end, milliseconds + 1_000); };

async function startDmdata(dirs: Awaited<ReturnType<typeof directories>>, observations: P2HostObservation[] = []) {
  const host = await startP2Host({ dmdata: subscription, ...dirs, displayPort: 0, clock, observe: (o) => { observations.push(o); } });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  return host;
}
type HostLine = { level: string; reason: string; count?: number; durationMs?: number };
async function hostLines(dir: string): Promise<HostLine[]> {
  return (await diagnostics(dir)).split("\n").filter((line) => line.includes('"component":"host"')).map((line): HostLine => JSON.parse(line));
}
async function firstLine(dir: string, reason: string): Promise<HostLine> {
  await until(async () => (await hostLines(dir)).some((line) => line.reason === reason));
  return (await hostLines(dir)).find((line) => line.reason === reason)!;
}
// WARN and ERROR carry neither count nor durationMs (AC05).
function expectBare(line: HostLine, level: "WARN" | "ERROR"): void {
  expect(line.level).toBe(level);
  expect(line).not.toHaveProperty("count");
  expect(line).not.toHaveProperty("durationMs");
}
// Waits until the host has handled the close (dispatchLost and the reconnect timer happen together).
// disconnectedAt has 1 ms resolution and a fake-timer reconnect can follow the previous loss within that millisecond,
// so the test clock moves 1 s first: each loss then has its own disconnectedAt and its own snapshot.
async function lose(port: number, ws: WebSocket): Promise<void> {
  const before = (await snapshot(port)).connection.disconnectedAt;
  skew.ms += 1_000;
  ws.terminate();
  await until(async () => (await snapshot(port)).connection.disconnectedAt !== before);
}
function refused(port: number): Promise<void> {
  return new Promise<void>((done, fail) => {
    const connection = connect(port, "127.0.0.1", () => { connection.destroy(); fail(new Error("display server open")); });
    connection.on("error", () => done());
  });
}

describe("P3-DMDATA-CONNECT-001 live dmdata entry, connection and liveness", () => {
  it("P3-C2-T01: { dmdata } lists then starts, opens the start URL with its subprotocol, records start; data reaches the snapshot after T0", async () => {
    const server = await localServer();
    const dirs = await directories();
    const observations: P2HostObservation[] = [];
    rest.list = listing([socketOf(3, "fleq")]);
    rest.start = opened(server.url, 41);
    rest.close = async () => ({ kind: "ok" });
    const host = await startDmdata(dirs, observations);
    expect(rest.calls).toEqual(["list:open", "list:waiting", "start"]);
    expect(rest.subscriptions).toEqual([subscription]);
    await until(() => server.sockets.length === 1);
    expect(server.sockets[0].protocol).toBe("dmdata.v2");
    // dmdata granted eew.warning only: eew.forecast is narrowed away, so the VXSE43 below is used (P3-ED43-AC01).
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 41, classifications: ["eew.warning"], time: startTime() }));
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataSubscriptionNarrowed"), "WARN");
    expect((await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataSocketStarted"))
      .toEqual([expect.objectContaining({ level: "INFO", count: 41 })]);
    expect(observations.filter((o) => o.kind === "controlFrame")).toEqual([expect.objectContaining({ frameType: "start", errorClose: null })]); expect(host.status().classifications).toEqual(["eew.warning"]); // P3-TL7-T04: 起動画面の区分の行は受理した start の区分を status から読む
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    // Wait for the owner's decode as well: the snapshot may already list EEW rows before this input is applied.
    await until(async () => observations.some((o) => o.kind === "decode")
      && (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    const t0 = observations.find((o) => o.kind === "marker" && o.point === "T0");
    const decode = observations.find((o) => o.kind === "decode");
    if (t0?.kind !== "marker" || decode?.kind !== "decode") throw new Error("T0 or decode observation missing");
    expect(t0.monotonicMs).toBeLessThanOrEqual(decode.startedMonotonicMs);
  });

  it("P3-C2-T01: an invalid subscription rejects before the display server and REST; appName fleq rejects before REST; the sources are exclusive", async () => {
    const dirs = await directories();
    // The port is taken: a display server started before the check would fail with another error.
    const taken = createServer().listen(0, "127.0.0.1");
    await new Promise((done) => taken.once("listening", done));
    cleanups.push(() => new Promise<void>((done) => taken.close(() => done())));
    const invalid: DmdataSubscription[] = [{ ...subscription, classifications: [] }, { ...subscription, apiKey: " " },
      { ...subscription, classifications: ["eew.forecast", "eew.forecast"] },
      // @ts-expect-error an unknown classification is the input under test
      { ...subscription, classifications: ["telegram.unknown"] }];
    for (const dmdata of invalid) {
      const error = await startP2Host({ dmdata, ...dirs, displayPort: (taken.address() as AddressInfo).port, clock, observe: null })
        .catch((rejected: Error) => rejected);
      expect((error as Error).message).toBe("invalid dmdata subscription");
    }
    const displayPort = await freePort();
    const error = await startP2Host({ dmdata: { ...subscription, appName: "fleq" }, ...dirs, displayPort, clock, observe: null })
      .catch((rejected: Error) => rejected);
    expect((error as Error).message).toBe("new and legacy appName must differ");
    await refused(displayPort);
    expect(rest.calls).toEqual([]);
    // @ts-expect-error { wsUrl } and { dmdata } cannot both be given
    const both: P2HostConfig = { wsUrl: "ws://127.0.0.1:1/", dmdata: subscription, ...dirs, displayPort: 0, clock, observe: null };
    expect(both).toBeDefined();
  });

  it("P3-C2-T02: only the own socket is closed, before the next start; a released id is not counted; a vanished id is forgotten; stop() closes the own socket", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    const dirs = await directories();
    // 同じ appName のほかのプロセスと、ほかの app の 2 本は数え、waiting の 1 本は数えない（P3-DC3-AC02）。どれも閉じない。
    const others = [socketOf(7, subscription.appName), socketOf(8, "other-app"), socketOf(10, "third-app")];
    let own: DmdataSocket[] = [];
    let nextId = 21;
    rest.list = async (status) => ({ kind: "ok", sockets: status === "open" ? [...others, ...own] : [socketOf(9, null, "waiting")], date: null });
    rest.start = async () => {
      const id = nextId++;
      own = [socketOf(id, subscription.appName)];
      return { kind: "ok", id, url: server.url, protocol: ["dmdata.v2"] };
    };
    rest.close = async (id) => { own = own.filter((item) => item.id !== id); return { kind: "ok" }; };
    const host = await startDmdata(dirs);
    const reconnect = async (index: number) => {
      await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
      // The pong shows the host side has opened too; a close before that is a handshake failure, not a loss.
      server.sockets[index].send(JSON.stringify({ type: "ping", pingId: `p${index}` }));
      await until(() => server.received.length === index + 1);
      await lose(host.displayPort, server.sockets[index]);
      vi.advanceTimersByTime(index === 0 ? 5_000 : 10_000); // start を送らない接続なので数え直さず、2 回目の切断は n＝2（P3-DC2-AC02）
      await until(() => server.sockets.length === index + 2 && server.sockets[index + 1].readyState === 1);
      expect(server.sockets.filter((ws) => ws.readyState === 1)).toHaveLength(1);
    };
    // Own 21 is listed: it is closed before the next start, and not counted (3 others + 21 + 1 would be 5).
    await reconnect(0);
    expect(rest.calls.slice(3)).toEqual(["list:open", "list:waiting", "delete:21", "start"]);
    // dmdata no longer lists 22: no DELETE, straight to start.
    own = [];
    await reconnect(1);
    expect(rest.calls.slice(7)).toEqual(["list:open", "list:waiting", "start"]);
    await host.stop();
    expect(deletes()).toEqual(["delete:21", "delete:23"]);
    expect(server.sockets.every((ws) => ws.readyState !== 1)).toBe(true);
  });

  const failures: { name: string; reason: string; list: (status: "open" | "waiting") => Promise<SocketListResult>;
    start?: () => Promise<SocketStartResult> }[] = [
    { name: "the open list fails", reason: "dmdataSocketListFailed",
      list: async (status) => status === "open" ? { kind: "failed", answered: false, retryAfterMs: null } : { kind: "ok", sockets: [], date: null } },
    { name: "the waiting list fails", reason: "dmdataSocketListFailed",
      list: async (status) => status === "waiting" ? { kind: "failed", answered: false, retryAfterMs: null } : { kind: "ok", sockets: [], date: null } },
    { name: "four open sockets of another app fill the capacity", reason: "dmdataConnectionCapacityExceeded",
      list: listing([1, 2, 3, 4].map((id) => socketOf(id, "other-app"))) },
    { name: "the start fails", reason: "dmdataSocketStartFailed", list: listing([]), start: failed },
  ];
  it.each(failures)("P3-C2-T02: when $name: one WARN, no reject, reconnecting, then the next attempts 5 s and 10 s apart (P3-DC2-AC01)", async ({ reason, list, start }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const dirs = await directories();
    rest.list = list;
    rest.start = start ?? null;
    const host = await startDmdata(dirs);
    const perAttempt = rest.calls.length;
    await until(async () => (await snapshot(host.displayPort)).connection.state === "reconnecting");
    expectBare(await firstLine(dirs.diagnosticDirectory, reason), "WARN");
    for (const [attempt, wait] of [[2, 5_000], [3, 10_000]]) {
      await turn();
      vi.advanceTimersByTime(wait - 1);
      await turn();
      expect(rest.calls).toHaveLength(perAttempt * (attempt - 1));
      vi.advanceTimersByTime(1);
      await until(() => rest.calls.length === perAttempt * attempt);
    }
  });

  it("P3-C2-T02: a failed DELETE of the listed own socket writes one WARN and starts nothing until the retry 10 s later (P3-DC2-AC01)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    const dirs = await directories();
    let own: DmdataSocket[] = [];
    let nextId = 31;
    rest.list = async (status) => ({ kind: "ok", sockets: status === "open" ? own : [], date: null });
    rest.start = async () => { own = [socketOf(nextId, subscription.appName)]; return { kind: "ok", id: nextId++, url: server.url, protocol: ["dmdata.v2"] }; };
    rest.close = failed;
    const host = await startDmdata(dirs);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    await lose(host.displayPort, server.sockets[0]);
    vi.advanceTimersByTime(5_000);
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataSocketCloseFailed"), "WARN");
    expect(rest.calls.slice(3)).toEqual(["list:open", "list:waiting", "delete:31"]);
    rest.close = async () => { own = []; return { kind: "ok" }; };
    await turn();
    vi.advanceTimersByTime(9_999);
    await turn();
    expect(rest.calls).toHaveLength(6);
    expect(server.sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await until(() => server.sockets.length === 2);
    expect(rest.calls.slice(6)).toEqual(["list:open", "list:waiting", "delete:31", "start"]);
  });

  it("P3-C2-T02: 401/403 write one ERROR and stop retrying; on the first attempt startP2Host rejects", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = await directories();
    rest.list = async () => ({ kind: "authRejected" });
    const error = await startP2Host({ dmdata: subscription, ...first, displayPort: 0, clock, observe: null }).catch((rejected: Error) => rejected);
    expect((error as Error).message).toBe("dmdata authentication rejected");
    const rejections = (await hostLines(first.diagnosticDirectory)).filter((line) => line.reason === "dmdataAuthRejected");
    expect(rejections).toHaveLength(1);
    expectBare(rejections[0], "ERROR");
    // On a reconnect the 401/403 ends the retries; startP2Host had already returned.
    const server = await localServer();
    const dirs = await directories();
    rest.list = listing([]);
    rest.start = opened(server.url, 45);
    rest.close = async () => ({ kind: "ok" });
    const host = await startDmdata(dirs);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    rest.list = async () => ({ kind: "authRejected" });
    await lose(host.displayPort, server.sockets[0]);
    vi.advanceTimersByTime(5_000);
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataAuthRejected"), "ERROR");
    const calls = rest.calls.length;
    await turn();
    vi.advanceTimersByTime(600_000);
    await turn();
    expect(rest.calls).toHaveLength(calls);
  });

  it("P3-C2-T02: stop() while the start answer is pending opens no WS and closes the id the answer returns", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    rest.list = failed;
    const host = await startDmdata(await directories());
    let answer: (result: SocketStartResult) => void = () => {};
    rest.list = listing([]);
    rest.start = () => new Promise((done) => { answer = done; });
    rest.close = async () => ({ kind: "ok" });
    await turn();
    vi.advanceTimersByTime(60_000);
    await until(() => rest.calls.includes("start"));
    const stopped = host.stop();
    answer({ kind: "ok", id: 51, url: server.url, protocol: ["dmdata.v2"] });
    await stopped;
    await turn();
    expect(server.sockets).toHaveLength(0);
    expect(deletes()).toEqual(["delete:51"]);
  });

  it("P3-C2-T07: an uncertain start writes one WARN and opens no WS without rejecting; the retry 5 s later (P3-DC2-AC01) decides by capacity alone and never adopts or closes an unreturned socket", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const dirs = await directories();
    rest.list = listing([]);
    rest.start = async () => ({ kind: "uncertain" });
    const host = await startDmdata(dirs);
    await until(async () => (await snapshot(host.displayPort)).connection.state === "reconnecting");
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataSocketStartUncertain"), "WARN");
    expect((await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataSocketStartUncertain")).toHaveLength(1);
    // 結果不明の POST が残したかもしれないこの appName の waiting は、数えず（P3-DC3-AC02）、自分のものとも取らない。
    const leftover = socketOf(61, subscription.appName, "waiting");
    rest.list = listing([socketOf(7, "a"), socketOf(8, "b")], [leftover]);
    rest.start = failed;
    await turn();
    vi.advanceTimersByTime(4_999);
    await turn();
    expect(rest.calls).toHaveLength(3);
    vi.advanceTimersByTime(1);
    await until(() => rest.calls.length === 6);
    expect(rest.calls.slice(3)).toEqual(["list:open", "list:waiting", "start"]);
    rest.list = listing([socketOf(7, "a"), socketOf(8, "b"), socketOf(9, "c"), socketOf(10, "d")], [leftover]);
    await turn();
    vi.advanceTimersByTime(60_000);
    await firstLine(dirs.diagnosticDirectory, "dmdataConnectionCapacityExceeded");
    expect(rest.calls.slice(6)).toEqual(["list:open", "list:waiting"]);
    await host.stop();
    expect(deletes()).toEqual([]);
  });

  it("P3-C2-T05: apiKey, ticket and ipAddress reach no diagnostic, snapshot, rejection or observation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    const dirs = await directories();
    const observations: P2HostObservation[] = [];
    const secret = { apiKey: "KEY-SECRET-5", ticket: "TICKET-SECRET-5", ipAddress: "203.0.113.55" };
    const leaky = { ...socketOf(3, "fleq"), ticket: secret.ticket, ipAddress: secret.ipAddress };
    const dmdata = { ...subscription, apiKey: secret.apiKey };
    rest.list = listing([leaky]);
    rest.start = opened(`${server.url}&ticket=${secret.ticket}`, 71);
    rest.close = failed;
    const host = await startP2Host({ dmdata, ...dirs, displayPort: 0, clock, observe: (o) => { observations.push(o); } });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 71, classifications: ["eew.warning"], time: startTime() }));
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(async () => (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    // An error frame (close flag recorded), a failed DELETE of the listed own socket, then an uncertain start.
    server.sockets[0].send(JSON.stringify({ type: "error", error: { message: secret.ticket, code: 4808 }, close: true }));
    await until(async () => (await snapshot(host.displayPort)).connection.disconnectedAt != null);
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataErrorFrame"), "WARN");
    rest.list = listing([leaky, socketOf(71, dmdata.appName)]);
    vi.advanceTimersByTime(5_000);
    await firstLine(dirs.diagnosticDirectory, "dmdataSocketCloseFailed");
    rest.list = listing([leaky]);
    rest.close = async () => ({ kind: "ok" });
    rest.start = async () => ({ kind: "uncertain" });
    await turn();
    vi.advanceTimersByTime(60_000);
    await firstLine(dirs.diagnosticDirectory, "dmdataSocketStartUncertain");
    const shown = JSON.stringify(await snapshot(host.displayPort));
    await host.stop();
    rest.list = async () => ({ kind: "authRejected" });
    const rejected = await startP2Host({ dmdata, ...(await directories()), displayPort: 0, clock, observe: null })
      .then(() => "resolved", (error: Error) => `${error.message} ${String(error.stack)}`);
    expect(observations.flatMap((o) => o.kind === "controlFrame" ? [[o.frameType, o.errorClose]] : []))
      .toEqual([["start", null], ["error", true]]);
    for (const text of [await diagnostics(dirs.diagnosticDirectory), shown, JSON.stringify(observations), rejected])
      for (const value of Object.values(secret)) expect(text).not.toContain(value);
  });

  it("P3-C2-T09: stop() during a pending start begins shutdownRuntime at once with the stop request clock; at +30 s the REST in flight is destroyed and none starts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const shutdown = vi.spyOn(RuntimeCompositionRoot.prototype, "shutdownRuntime");
    cleanups.push(() => shutdown.mockRestore());
    // A host whose reconnect attempt waits on a POST that does not answer by itself.
    const pendingStart = async () => {
      const dirs = await directories();
      rest.list = failed;
      const host = await startDmdata(dirs);
      rest.list = listing([]);
      const request: { answer: (result: SocketStartResult) => void; signal: AbortSignal | undefined } = { answer: () => {}, signal: undefined };
      rest.start = (signal) => new Promise((done) => { request.answer = done; request.signal = signal; });
      rest.close = async () => ({ kind: "ok" });
      await turn();
      vi.advanceTimersByTime(60_000);
      await until(() => request.signal != null);
      return { dirs, host, request };
    };
    const { dirs, host, request } = await pendingStart();
    const requestedAt = clock().wallTimeMs;
    let settled = false;
    const stopped = host.stop().then((summary) => { settled = true; return summary; });
    // A clock read after the cleanup would be 2 s later.
    skew.ms += 2_000;
    // shutdownRuntime already started inside stop(), with the stop request clock.
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(shutdown.mock.calls[0][1].wallTimeMs - requestedAt).toBeGreaterThanOrEqual(0);
    expect(shutdown.mock.calls[0][1].wallTimeMs - requestedAt).toBeLessThan(2_000);
    // It completes, every stage in time, while the cleanup still waits. Fake time moves only after that:
    // the shutdown stage deadlines are setTimeouts too, and advancing during a stage would cut it.
    const summary = await shutdown.mock.results[0].value;
    expect(summary.reasons).toEqual([]);
    expect(settled).toBe(false);
    vi.advanceTimersByTime(29_000);
    await turn();
    expect(settled).toBe(false);
    expect(request.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(await stopped).toBe(summary);
    // The POST still in flight is destroyed at the limit, not only left unwaited.
    expect(request.signal?.aborted).toBe(true);
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataSocketCloseFailed"), "WARN");
    // An answer arriving anyway after the limit starts no DELETE (its socket stays, a known residual risk).
    const callsAtLimit = rest.calls.length;
    request.answer({ kind: "ok", id: 53, url: "ws://127.0.0.1:1/", protocol: ["dmdata.v2"] });
    await turn();
    expect(rest.calls).toHaveLength(callsAtLimit);
    // The monotonic clock is past the limit before the limit's timer has run: still no DELETE starts.
    const late = await pendingStart();
    const lateStopped = late.host.stop();
    await shutdown.mock.results[1].value;
    skew.ms += 31_000;
    late.request.answer({ kind: "ok", id: 54, url: "ws://127.0.0.1:1/", protocol: ["dmdata.v2"] });
    await lateStopped;
    expect(deletes()).toEqual([]);
    // 打切りの診断は sink に入れただけで stop() が返り、書き込みはその後に終わる（P3-C2-RES-07）。afterEach の rm と競わないよう行が出るまで待つ。
    await firstLine(late.dirs.diagnosticDirectory, "dmdataSocketCloseFailed");
  });

  it("P3-C2-T02: stop() in the turn right after the start answer opens no WS, and the returned id is closed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    rest.list = failed;
    const host = await startDmdata(await directories());
    let stopped: Promise<unknown> | null = null;
    rest.list = listing([]);
    rest.close = async () => ({ kind: "ok" });
    rest.start = () => {
      const answer = Promise.resolve<SocketStartResult>({ kind: "ok", id: 52, url: server.url, protocol: ["dmdata.v2"] });
      // One microtask after the answer: past the stop check that follows the start, before connect() goes on to the WS.
      void answer.then(() => {}).then(() => { stopped = host.stop(); });
      return answer;
    };
    await turn();
    vi.advanceTimersByTime(60_000);
    await until(() => stopped != null);
    await stopped;
    // Room for a WS that would still be opening to reach the server.
    await pause(300);
    expect(server.sockets).toHaveLength(0);
    expect(deletes()).toEqual(["delete:52"]);
  });

  it("P3-C2-T03: pings under 90 s keep the WS; 90 s without a frame cuts it with one WARN, reconnecting, and a new WS after 5 s", async () => {
    const server = await localServer();
    const dirs = await directories();
    const host = await start(server.url, dirs);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    skew.ms += 60_000;
    server.sockets[0].send(JSON.stringify({ type: "ping", pingId: "p1" }));
    await until(() => server.received.length === 1);
    skew.ms += 60_000;
    await new Promise((done) => setTimeout(done, 1_300));
    expect(server.sockets[0].readyState).toBe(1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    skew.ms += 30_000;
    await until(() => server.sockets[0].readyState === 3);
    await until(async () => (await snapshot(host.displayPort)).connection.state === "reconnecting");
    expectBare(await firstLine(dirs.diagnosticDirectory, "connectionLivenessExpired"), "WARN");
    expect((await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "connectionLivenessExpired")).toHaveLength(1);
    vi.advanceTimersByTime(4_999);
    await turn();
    expect(server.sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await until(() => server.sockets.length === 2);
  });

  it("P3-C2-T03: a server that never answers the upgrade fails the handshake at the limit, and the host gives 15 s", async () => {
    const held: Socket[] = [];
    const tcp = createServer((connection) => { held.push(connection); });
    await new Promise<void>((done) => tcp.listen(0, "127.0.0.1", () => done()));
    cleanups.push(() => new Promise<void>((done) => { for (const connection of held) connection.destroy(); tcp.close(() => done()); }));
    wsRoute.limitMs = 200;
    cleanups.push(() => { wsRoute.limitMs = null; wsRoute.limits.length = 0; wsRoute.failures.length = 0; });
    const error = await startP2Host({ wsUrl: `ws://127.0.0.1:${(tcp.address() as AddressInfo).port}/`, ...(await directories()),
      displayPort: 0, clock, observe: null }).catch((rejected: Error) => rejected);
    expect((error as Error).message).toBe("WebSocket connection failed");
    expect(wsRoute.limits).toEqual([15_000]);
    // host の例外は切断の理由によらず同じ字なので、期限で切れた事は WS の error で見る。
    expect(wsRoute.failures).toEqual(["Opening handshake has timed out"]);
  });

  it("P3-C2-T04: after a reconnect, open alone and a malformed start stay reconnecting; a valid start connects within a tick, recovery unchanged", async () => {
    const server = await localServer();
    const dirs = await directories();
    const host = await start(server.url, dirs);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await lose(host.displayPort, server.sockets[0]);
    vi.advanceTimersByTime(5_000);
    await until(() => server.sockets.length === 2 && server.sockets[1].readyState === 1);
    await pause(1_300);
    const lost = await snapshot(host.displayPort);
    expect(lost.connection.state).toBe("reconnecting");
    server.sockets[1].send(JSON.stringify({ type: "start", socketId: "41", classifications: ["eew.forecast"], time: startTime() }));
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("unknown-control"));
    await pause(1_300);
    expect((await snapshot(host.displayPort)).connection.state).toBe("reconnecting");
    server.sockets[1].send(JSON.stringify({ type: "start", socketId: 41, classifications: ["eew.forecast"], time: startTime() }));
    await until(async () => (await snapshot(host.displayPort)).connection.state === "connected", 2_000);
    const back = await snapshot(host.displayPort);
    // 繋がり直すと切れていた間の EEW の札が載る（P3-REC-AC14）。札の他は変わらない
    expect({ ...back.recovery, eewUnverified: null }).toEqual(lost.recovery);
    expect(back.recovery.eewUnverified).toMatchObject({ fromWallMs: expect.any(Number), toWallMs: expect.any(Number) });
    expect(back.connection).toEqual({ ...lost.connection, state: "connected" });
  });
});

describe("P3-C3A host with the dist owner threads (TEST-PATH (3))", () => {
  const fixtureText = (name: string) => readFileSync(`test/fixtures/${name}.xml`, "utf8");
  const marker = (observations: readonly P2HostObservation[], point: "T0" | "T1" | "T2", inputId: string) =>
    observations.flatMap((o) => o.kind === "marker" && o.point === point && "inputId" in o && o.inputId === inputId ? [o.monotonicMs] : [])[0];
  const decodeOf = (observations: readonly P2HostObservation[], inputId: string) => {
    const found = observations.find((o) => o.kind === "decode" && o.inputId === inputId);
    return found?.kind === "decode" ? found : undefined;
  };
  const processingOf = (observations: readonly P2HostObservation[], inputId: string) => {
    const found = observations.find((o) => o.kind === "processing" && o.measurement.inputId === inputId);
    return found?.kind === "processing" ? found.measurement : undefined;
  };

  it("P3-C3A-T02 acceptance / AC01,AC12,AC13: an EEW passes the maximum VPWS50 being decoded in another owner; no decode in the publisher thread", async () => {
    const reduces = (["U-E", "U-W", "U-F"] as const).flatMap((unit) =>
      [vi.spyOn(linkedUnitTable[unit], "reduce"), vi.spyOn(linkedUnitTable[unit], "toView")]);
    decodes.count = 0;
    owners.workerData.length = 0;
    const server = await localServer();
    const observations: P2HostObservation[] = [];
    const dirs = await directories();
    const host = await start(server.url, dirs, observations);
    // P3-SP-T01: 立つ owner は 4 本で、場所は ExecutionPlace の全部。
    expect(owners.live.size).toBe(4);
    expect(owners.workerData.map((data) => /"place":"(\w+)"/.exec(JSON.stringify(data))?.[1]).sort())
      .toEqual(["deferred", "seismic", "urgent", "weatherCurrent"]);
    const stream = await events(host.displayPort);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VPWS50", fixtureText("15_18_01_250630_VPWS50")));
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(() => processingOf(observations, "input-1") != null && processingOf(observations, "input-2") != null, 20_000);
    // Y5: the EEW's T3 is the marker of the first snapshot that carries it.
    await until(() => stream.snapshots.some((item) => item.current.eew.items.some((row) => row.activeCount > 0)));
    const eewSequence = stream.snapshots.find((item) => item.current.eew.items.some((row) => row.activeCount > 0))!.sequence;
    const t3Index = observations.findIndex((o) => o.kind === "marker" && o.point === "T3" && o.displayVersion.sequence === eewSequence);
    const [weather, eew] = [decodeOf(observations, "input-1")!, decodeOf(observations, "input-2")!];
    const weatherProcessing = processingOf(observations, "input-1")!;
    // The EEW's T0 and T2 come before the VPWS50 decode ends, and its T3 before the VPWS50 processing ends.
    expect(marker(observations, "T0", "input-2")).toBeLessThan(weather.endedMonotonicMs);
    expect(marker(observations, "T2", "input-2")).toBeLessThan(weather.endedMonotonicMs);
    const t3Marker = observations[t3Index];
    if (t3Marker?.kind !== "marker") throw new Error("T3 of the EEW snapshot missing");
    const t3 = t3Marker.monotonicMs;
    expect(t3).toBeLessThan(weatherProcessing.endedMonotonicMs);
    // Y2 (AC13): the EEW's T2 and decode are observed before its T3.
    const observedAt = (match: (o: P2HostObservation) => boolean) => observations.findIndex(match);
    expect(observedAt((o) => o.kind === "marker" && o.point === "T2" && "inputId" in o && o.inputId === "input-2")).toBeLessThan(t3Index);
    expect(observedAt((o) => o.kind === "decode" && o.inputId === "input-2")).toBeLessThan(t3Index);
    for (const [inputId, decode] of [["input-1", weather], ["input-2", eew]] as const) {
      const order = [marker(observations, "T0", inputId), marker(observations, "T1", inputId), marker(observations, "T2", inputId),
        decode.startedMonotonicMs, decode.endedMonotonicMs];
      expect(order, inputId).toEqual([...order].sort((left, right) => left - right));
    }
    expect(eew.endedMonotonicMs).toBeLessThanOrEqual(t3);
    await until(async () => (await snapshot(host.displayPort)).current.eew.items.some((item) => item.activeCount > 0));
    expect(decodes.count).toBe(0);
    expect(reduces.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(0);
    await host.stop();
    await until(() => owners.live.size === 0);
    // X9: after stop() no owner is left to take a write right, so the state directory stays as it is.
    const files = async () => Promise.all((await fileSystem.readdir(dirs.stateDirectory)).sort().map(async (name) =>
      [name, (await fileSystem.stat(join(dirs.stateDirectory, name))).mtimeMs] as const));
    const stopped = await files();
    await new Promise((done) => setTimeout(done, 1_500));
    expect(await files()).toEqual(stopped);
  });

  it("P3-C3A-T02 acceptance / AC01: a rejected start leaves no owner thread", async () => {
    const [wsPort, dirs] = [await freePort(), await directories()];
    await expect(startP2Host({ wsUrl: `ws://127.0.0.1:${wsPort}/`, ...dirs, displayPort: 0, clock, observe: null })).rejects.toThrow();
    await until(() => owners.live.size === 0);
  });

  it("P3-C3A-T04 regression / AC04: each frame is JSON-parsed at most once; bad UTF-8 is never parsed", async () => {
    const server = await localServer();
    const dirs = await directories();
    const observations: P2HostObservation[] = [];
    const host = await start(server.url, dirs, observations);
    await until(() => server.sockets.length === 1);
    const parse = vi.spyOn(JSON, "parse");
    const small = dataFrame("VXSE43", vxse43).replace('"id":"id"', '"id":"small-frame"');
    const large = dataFrame("VPWS50", fixtureText("15_18_01_250630_VPWS50")).replace('"id":"id"', '"id":"large-frame"');
    const invalidJson = '{"type":"data","marker":"invalid-json-frame"';
    const invalidUtf8 = Buffer.concat([Buffer.from('{"type":"data","marker":"invalid-utf8-frame","x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]);
    expect([Buffer.byteLength(small) <= 16 * 1024, Buffer.byteLength(large) > 16 * 1024]).toEqual([true, true]);
    for (const frame of [small, large, invalidJson]) server.sockets[0].send(frame);
    server.sockets[0].send(invalidUtf8);
    await until(() => ["input-1", "input-2", "input-3", "input-4"].every((inputId) => marker(observations, "T0", inputId) != null));
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).split("envelopeInvalid").length - 1 >= 2);
    const calls = (needle: string) => parse.mock.calls.filter(([text]) => typeof text === "string" && text.includes(needle)).length;
    expect([calls("small-frame"), calls("large-frame"), calls("invalid-json-frame"), calls("invalid-utf8-frame")])
      .toEqual([1, 1, 1, 0]);
    parse.mockRestore();
    await host.stop();
  });

  it("P3-C3A-T06 acceptance / AC05: U-W and U-F each saved with their own right after their own input, both within 3 s", async () => {
    const server = await localServer();
    const observations: P2HostObservation[] = [];
    const host = await start(server.url, await directories(), observations);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VPWW57", fixtureText("15_16_02_251222_VPWW57")));
    server.sockets[0].send(dataFrame("VPWP50", fixtureText("81_02_01_260605_VPWP50_high_severity")));
    const writes = (unit: "U-W" | "U-F") => observations.flatMap((o) => o.kind === "checkpoint" && o.measurement.unit === unit
      && o.measurement.stage !== "encode" ? [o.measurement] : []);
    await until(() => (["U-W", "U-F"] as const).every((unit) => writes(unit).some((m) => m.stage === "directorySync")), 10_000);
    const span = (unit: "U-W" | "U-F") => ({ start: Math.min(...writes(unit).map((m) => m.startedMonotonicMs)),
      end: Math.max(...writes(unit).map((m) => m.endedMonotonicMs)) });
    const [weather, series] = [span("U-W"), span("U-F")];
    // P3-UWR-AC01/AC03 (AC10(2)(9)): each save starts once its own input is applied, without waiting for the other unit's
    // save (the spans may overlap).
    const applied = (inputId: string) => decodeOf(observations, inputId)!.endedMonotonicMs;
    expect(weather.start).toBeGreaterThanOrEqual(applied("input-1"));
    expect(series.start).toBeGreaterThanOrEqual(applied("input-2"));
    expect(weather.end - marker(observations, "T0", "input-1")).toBeLessThanOrEqual(3_000);
    expect(series.end - marker(observations, "T0", "input-2")).toBeLessThanOrEqual(3_000);
    await host.stop();
  });

  it("P3-C3A-T10 contractBoundary / AC10: an owner exit outside stop reaches ownerFailed; exits during stop do not", async () => {
    const failed = vi.spyOn(RuntimeCompositionRoot.prototype, "ownerFailed").mockImplementation(() => undefined as never);
    const server = await localServer();
    const host = await start(server.url, await directories());
    await until(() => server.sockets.length === 1);
    const [first] = owners.live;
    await first.terminate();
    await until(() => failed.mock.calls.length === 1);
    expect(failed.mock.calls[0][1]).toBeInstanceOf(Error);
    failed.mockClear();
    await host.stop();
    await until(() => owners.live.size === 0);
    expect(failed).not.toHaveBeenCalled();
    failed.mockRestore();
  });
});

describe("P3-C4-T05 contractBoundary / AC04(4), AC07: the mailbox observation (P3-C4-E07-SOURCE=B)", () => {
  it("(3) one row per host tick and per injector ping; a ping's row holds the frames received before it and none after", async () => {
    const server = await localServer();
    const observations: P2HostObservation[] = [];
    const host = await start(server.url, await directories(), observations);
    await until(() => server.sockets.length === 1);
    const [ws] = server.sockets;
    ws.send(dataFrame("VXSE43", vxse43));
    ws.send(dataFrame("VXSE43", vxse43));
    ws.send(JSON.stringify({ type: "ping", pingId: "boundary" }));
    ws.send(dataFrame("VXSE43", vxse43));
    const rows = () => observations.flatMap((o) => o.kind === "mailbox" ? [o] : []);
    await until(() => rows().some((row) => row.trigger === "ping") && rows().filter((row) => row.trigger === "tick").length >= 2, 5_000);
    const pings = rows().filter((row) => row.trigger === "ping");
    const pingAt = observations.flatMap((o) => o.kind === "controlFrame" && o.frameType === "ping" ? [o.monotonicMs] : []);
    expect(pings.map((row) => [row.accepted, row.monotonicMs])).toEqual([[2, pingAt[0]]]);
    await until(() => rows().some((row) => row.trigger === "tick" && row.accepted === 3));
    await host.stop();
  });
});

describe("P3-C4-T11 contractBoundary / AC13(4): the ownerHeap rows (P3-C4-OWNER-HEAP=B')", () => {
  it("a row per deadlineDone (no input id) with the mark; per inputDone (with its input id) only when measureInputHeap is set too", async () => {
    for (const measureInputHeap of [true, false]) {
      const server = await localServer();
      const observations: P2HostObservation[] = [];
      const host = await startP2Host({ wsUrl: server.url, ...await directories(), displayPort: 0, clock, measureInputHeap,
        observe: (o) => { observations.push(o); } });
      cleanups.push(() => host.stop().then(() => {}, () => {}));
      await until(() => server.sockets.length === 1);
      server.sockets[0].send(dataFrame("VXSE43", vxse43));
      const rows = () => observations.flatMap((o) => o.kind === "ownerHeap" ? [o] : []);
      await until(() => rows().some((row) => row.replyKind === "deadlineDone")
        && observations.some((o) => o.kind === "processing" && o.measurement.inputId === "input-1"), 5_000);
      expect(rows().filter((row) => row.replyKind === "deadlineDone").every((row) => row.inputId === null && row.heapUsedBytes > 0)).toBe(true);
      expect(rows().filter((row) => row.replyKind === "inputDone").map((row) => [row.place, row.inputId]))
        .toEqual(measureInputHeap ? [["urgent", "input-1"]] : []);
      await host.stop();
    }
  });

  it("without the mark measureInputHeap is ignored: no owner gets inputHeap", async () => {
    const server = await localServer();
    owners.workerData.length = 0;
    const host = await startP2Host({ wsUrl: server.url, ...await directories(), displayPort: 0, clock, measureInputHeap: true, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    expect(owners.workerData.map((data) => JSON.stringify(data).includes('"inputHeap":true'))).toEqual([false, false, false, false]);
    expect(owners.workerData.map((data) => JSON.stringify(data).includes('"measured":false'))).toEqual([true, true, true, true]);
    await host.stop();
  });
});

describe("P3-LIFETIME-AND-EEW-GATE-001 start clock check (AC13)", () => {
  it("P3-LIFE-T05 contractBoundary / AC13: 59/60/299/300 s each way grade the skew once per start; a start without time is WARN hostClockUnverified and still connects", async () => {
    const server = await localServer();
    const dirs = await directories();
    // wall は固定値にする（performance.now で進むと遅れ側の skew が送ってから受けるまでの分だけ縮み、60 秒・300 秒ちょうどが下の段に落ちる）。
    const fixed = () => ({ wallTimeMs: EEW_AT, monotonicMs: performance.now() });
    const host = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: 0, clock: fixed, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    await until(() => server.sockets.length === 1);
    const [ws] = server.sockets;
    const lines = async (prefix: string) => (await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason.startsWith(prefix));
    const expected: { level: string; reason: string }[] = [];
    let socketId = 0;
    // 各段の行が書き出されるのを待ってから次を送る（待たないと同じ診断が sink の count にまとまる）。
    const send = async (time: string | undefined) => {
      ws.send(JSON.stringify({ type: "start", socketId: ++socketId, classifications: ["eew.forecast"], ...(time == null ? {} : { time }) }));
      await until(async () => (await lines("dmdataSocketStarted")).length === socketId && (await lines("hostClock")).length === expected.length);
    };
    for (const [offsetMs, level] of [[59_000, null], [60_000, "WARN"], [299_000, "WARN"], [300_000, "ERROR"]] as const)
      for (const direction of [1, -1]) {
        if (level != null) expected.push({ level, reason: direction > 0 ? "hostClockAhead" : "hostClockBehind" });
        await send(new Date(EEW_AT - direction * offsetMs).toISOString());
      }
    expected.push({ level: "WARN", reason: "hostClockUnverified" });
    await send(undefined);
    expect((await snapshot(host.displayPort)).connection.state).toBe("connected");
    ws.send(dataFrame("VXSE43", vxse43));
    await until(async () => (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    await host.stop();
    const clockLines = await lines("hostClock");
    expect(clockLines.map(({ level, reason }) => ({ level, reason }))).toEqual(expected);
    for (const line of clockLines) expectBare(line, line.level === "ERROR" ? "ERROR" : "WARN");
  });
});

const text = (name: string) => readFileSync(`test/fixtures/${name}.xml`, "utf8");
const frame = (headType: string, body: string, id: string) => JSON.stringify({ ...JSON.parse(dataFrame(headType, body)), id });
// The newest slot of a unit, as the next start would restore it, and its boundary (null: no slot or no boundary).
const newest = async (dirs: Awaited<ReturnType<typeof directories>>, unit: string) => {
  const slots = await Promise.all(["A", "B"].map((side) => fileSystem.readFile(join(dirs.stateDirectory, `${unit}-${side}.json`), "utf8")
    .then((body) => JSON.parse(body) as { generation: number; inputBoundary?: { dmdataId: string | null; oldestHole: string | null } | null },
      () => null)));
  return slots.reduce((best, slot) => slot != null && (best == null || slot.generation > best.generation) ? slot : best, null);
};
const saved = async (dirs: Awaited<ReturnType<typeof directories>>, unit: string) => (await newest(dirs, unit))?.inputBoundary ?? null;

describe("P3-VERSION-MATERIAL-001 the host lists its inputs for the saved boundary (AC06, AC07)", () => {
  it("P3-VM-T06 contractBoundary / AC06・AC07 (2)(6): an overload-refused input and the disconnect stop the saved boundary, also in the next run", async () => {
    const server = await localServer();
    const dirs = await directories();
    const first = await start(server.url, dirs);
    await until(() => server.sockets.length === 1);
    // (6) nothing unresolved: each unit's boundary is its last input, with the dmdata id of its frame.
    server.sockets[0].send(frame("VPWW57", text("15_16_02_251222_VPWW57"), "id-w1"));
    server.sockets[0].send(frame("VPWP50", text("81_02_01_260605_VPWP50_high_severity"), "id-f1"));
    await until(async () => (await saved(dirs, "U-W"))?.dmdataId === "id-w1" && (await saved(dirs, "U-F"))?.dmdataId === "id-f1", 10_000);
    // P3-CK-AC04: start の前（30 秒の内）に受けた入力の根拠は "awaiting"（K9 の前は null）。
    expect(await saved(dirs, "U-W")).toMatchObject({ oldestHole: null, receivedAt: { basis: "awaiting" }, dmdataTime: null });
    // (2) 130 U-W frames while every owner reply is held: the 120-item normal lane fills however the frames arrive, the mailbox
    // refuses the next one by itemLimit and the host cuts the connection. Released at once, well inside the 5 s owner monitor.
    owners.hold = true;
    for (let index = 0; index < 130; index++) server.sockets[0].send(frame("VPWW57", "x", `id-junk-${index}`));
    await until(() => server.sockets[0].readyState === 3);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    await until(() => server.sockets.length === 2);
    await until(() => server.sockets[1].readyState === 1);
    server.sockets[1].send(frame("VPWW58", text("15_16_04_251222_VPWW58"), "id-w2"));
    server.sockets[1].send(frame("VPWP50", text("81_04_01_260605_VPWP50_cancel"), "id-f2"));
    // U-W stops before its refused input; U-F holds no hole (its bodies are not recovered, P3-RB-AC04) and passes the disconnect.
    await until(async () => (await saved(dirs, "U-W"))?.oldestHole === "refused" && (await saved(dirs, "U-F"))?.dmdataId === "id-f2", 10_000);
    expect(await saved(dirs, "U-F")).toMatchObject({ dmdataId: "id-f2", oldestHole: null });
    await first.stop();
    // 最後の境界は stop の後に読む。途中の保存は id-junk-118 で止まっていることがある（処理中の入力も 120 件に数えるので、断られるのは id-junk-120）。
    const refused = await saved(dirs, "U-W");
    expect(refused).toMatchObject({ dmdataId: "id-junk-119", oldestHole: "refused" });
    const restored = (await newest(dirs, "U-W"))!.generation;
    // The next run starts behind the restored boundary and does not pass it.
    await start(server.url, dirs);
    await until(() => server.sockets.length === 3);
    server.sockets[2].send(frame("VPWW59", text("15_16_05_241226_VPWW59"), "id-w3"));
    await until(async () => ((await newest(dirs, "U-W"))?.generation ?? 0) > restored, 10_000);
    expect(await saved(dirs, "U-W")).toEqual(refused);
  });
});

describe("P3-CLOCK-CHECK-001 the host checks its clock against dmdata's times (P3-CK-T01 acceptance / AC01〜AC04)", () => {
  const vtse41 = text("synthetic_VTSE41_e01_311warning");
  const basisNow = () => roots.options!.wallBasis!(k9Clock());
  // 「接続の試行の外の」listSockets("open")（試行の中の open は waiting と対になる）。
  const probes = () => rest.calls.filter((call) => call === "list:open").length - rest.calls.filter((call) => call === "list:waiting").length;
  const runtimeLines = async (dir: string, reason: string) => (await diagnostics(dir)).split("\n").filter((line) => line.includes(`"reason":"${reason}"`))
    .map((line): { level: string; unit?: string; count?: number } => JSON.parse(line));
  // 1 tick を進める（host の tick は偽の setInterval）。owner の返信と、その返信ごとの評価が済むまで実時間で少し待つ。
  const tickAt = async (advancedMs: number) => { k9.advanced = advancedMs; vi.advanceTimersByTime(1_000); await pause(150); };
  const startFrame = (socketId: number, time: number | string) => JSON.stringify({ type: "start", socketId, classifications: ["eew.forecast"],
    time: typeof time === "string" ? time : new Date(time).toISOString() });
  const started = async (dir: string, count: number) => until(async () => (await hostLines(dir)).filter((line) => line.reason === "dmdataSocketStarted").length === count);

  // 前回の起動: 両 channel を使えないまま津波警報を受け、pending の通知（sound 60 秒・desktop 180 秒）を最終保存に残す。
  async function savePendingTsunami(dirs: Awaited<ReturnType<typeof directories>>) {
    hook.channelsDown = true;
    const server = await localServer();
    const first = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: 0, clock: k9Clock, observe: null });
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VTSE41", vtse41));
    await until(async () => (await snapshot(first.displayPort)).current.tsunami.items.length > 0);
    await first.stop();
    hook.channelsDown = false;
    owners.restored.length = 0;
  }
  const restoredTsunami = () => owners.restored.find((unit) => unit.unit === "U-T")?.pendingIntents?.length;
  async function k9Host(dirs: Awaited<ReturnType<typeof directories>>, source: { wsUrl: string } | { dmdata: DmdataSubscription }) {
    const host = await startP2Host({ ...source, ...dirs, displayPort: 0, clock: k9Clock, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return host;
  }

  it("(a) the Pi after a power cut: a start 1 h off tries nothing; after NTP the REST check at T0+15 s matches and the notices go out; one extra list by 30 s", async () => {
    const dirs = await directories();
    await savePendingTsunami(dirs);
    const server = await localServer();
    rest.list = async () => ({ kind: "ok", sockets: [], date: new Date(k9True()).toUTCString() });
    rest.start = opened(server.url, 61);
    rest.close = async () => ({ kind: "ok" });
    k9.skew = -3_600_000;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await k9Host(dirs, { dmdata: subscription });
    expect(restoredTsunami()).toBe(2);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(startFrame(61, k9True()));
    await started(dirs.diagnosticDirectory, 1);
    expect(basisNow()).toBe("awaiting");
    k9.skew = 0;
    await tickAt(10_000);
    expect([deliveries.delivered, probes()]).toEqual([0, 0]);
    expect(roots.options!.display!.hostView!()).toHaveProperty("clock", "unverified");
    await tickAt(15_000);
    expect([probes(), basisNow(), deliveries.delivered]).toEqual([1, "verified", 0]);
    // 確かめた後の最初の評価（次の tick）から効く（P3-CK-AC01 の(6)）。
    await tickAt(16_000);
    expect(roots.options!.display!.hostView!()).not.toHaveProperty("clock"); // P4-ECM-T01: 30 秒の締切の前に合った時も消える
    await until(() => deliveries.delivered === 2);
    await tickAt(30_000);
    expect([probes(), basisNow()]).toEqual([1, "verified"]);
  });

  it("(b)(d) start boundaries: d within [G−5 s, 5 s] matches; G over 5 s or a pause over 1 s is no check; a later wall jump keeps verified until the next start", async () => {
    const server = await localServer();
    const dirs = await directories();
    const host = await k9Host(dirs, { wsUrl: server.url });
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let socketId = 0;
    // d（受けた wall − 接続先の時刻）を決めて start を送り、その後の根拠の状態を返す。time を渡すとその字のまま送る。
    const check = async (d: number, time?: string) => {
      server.sockets.at(-1)!.send(startFrame(++socketId, time ?? k9Clock().wallTimeMs - d));
      await started(dirs.diagnosticDirectory, socketId);
      return basisNow();
    };
    // 新しい WS（R はそれを作る直前の読み）。切断の時刻を 1 ms ずらして、host が切断を処理したのを見分ける。
    const reconnect = async () => {
      const before = (await snapshot(host.displayPort)).connection.disconnectedAt;
      const count = server.sockets.length;
      k9.skew += 1;
      server.sockets.at(-1)!.terminate();
      await until(async () => (await snapshot(host.displayPort)).connection.disconnectedAt !== before);
      vi.advanceTimersByTime(5_000);
      await until(() => server.sockets.length === count + 1 && server.sockets[count].readyState === 1);
    };
    const seen: [string, string][] = [];
    const expectBasis = async (name: string, d: number, expected: string, time?: string) => {
      seen.push([name, await check(d, time)]);
      expect(seen.at(-1)).toEqual([name, expected]);
    };
    // (b) G = 0（R も M も 0）、ミリ秒つきの time。
    for (const [d, expected] of [[5_001, "awaiting"], [5_000, "verified"], [-5_001, "awaiting"], [-5_000, "verified"]] as const)
      await expectBasis(`G=0 d=${d}`, d, expected);
    // 暦に無い日付（Date.parse は 3 月 2 日に丸める）は確かめにならず、verified のまま。
    await expectBasis("2026-02-30 is no check", 0, "verified", "2026-02-30T00:00:00Z");
    k9.advanced = 2_000;
    for (const [d, expected] of [[-3_001, "awaiting"], [-3_000, "verified"], [5_001, "awaiting"]] as const)
      await expectBasis(`G=2000 d=${d}`, d, expected);
    k9.advanced = 5_001;
    // G が 5,001 なら d=5,000 は区間 [1, 5,000] に入るが、確かめにならないので awaiting のまま。
    await expectBasis("G=5001 is no check", 5_000, "awaiting");
    await reconnect();
    // R〜M に wall だけが monotonic より進む（休止）。1,000 ms までは確かめで、G は wall の差。
    k9.pause += 1_000;
    await expectBasis("pause 1000", 0, "verified");
    // 休止の 1,000 ms も G に入る（G を monotonic だけで数えると −4,001 が合ってしまう）。
    await expectBasis("pause 1000 d=-4001", -4_001, "awaiting");
    await expectBasis("pause 1000 d=-4000", -4_000, "verified");
    await expectBasis("pause 1000 d=5001", 5_001, "awaiting");
    k9.pause += 1;
    await expectBasis("pause 1001 is no check", 0, "awaiting");
    // (d) 合った後に手元の時計が 1 時間飛んでも次の確かめまでは verified、締切の後の合わない start で unverified。
    await reconnect();
    await expectBasis("matched", 0, "verified");
    k9.skew += 3_600_000;
    expect(basisNow()).toBe("verified");
    k9.advanced = 31_000;
    await reconnect();
    server.sockets.at(-1)!.send(startFrame(++socketId, k9True()));
    await started(dirs.diagnosticDirectory, socketId);
    expect(basisNow()).toBe("unverified");
  });

  it("(f) K7's boundary: an input received after a matching start is saved with receivedAt.basis \"verified\" (before a start: P3-VM-T06)", async () => {
    const server = await localServer();
    const dirs = await directories();
    await k9Host(dirs, { wsUrl: server.url });
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    server.sockets[0].send(startFrame(1, k9True()));
    await started(dirs.diagnosticDirectory, 1);
    expect(basisNow()).toBe("verified");
    // 保存の段取りは時計の進みで動くので、ここからは試験の時計を実時間で進める（切断が無いので境界は入力まで進む）。
    const running = setInterval(() => { k9.advanced += 100; }, 100);
    cleanups.push(() => clearInterval(running));
    server.sockets[0].send(frame("VPWW57", text("15_16_02_251222_VPWW57"), "id-k9"));
    await until(async () => (await saved(dirs, "U-W"))?.dmdataId === "id-k9", 10_000);
    expect(await saved(dirs, "U-W")).toMatchObject({ receivedAt: { basis: "verified" } });
  });

  it("(c) offline: nothing is tried, at 30 s both expire with one INFO; REST asks every 10 min until a Date matches (G + 1 s), then never; expired stays", async () => {
    const dirs = await directories();
    await savePendingTsunami(dirs);
    let answer: () => Promise<SocketListResult> = failed;
    rest.list = () => answer();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await k9Host(dirs, { dmdata: subscription });
    expect(restoredTsunami()).toBe(2);
    await tickAt(15_000);
    await tickAt(29_000);
    expect([probes(), deliveries.delivered, await runtimeLines(dirs.diagnosticDirectory, "notificationExpiredClockUnverified")]).toEqual([1, 0, []]);
    await tickAt(30_000);
    await until(async () => (await runtimeLines(dirs.diagnosticDirectory, "notificationExpiredClockUnverified")).length === 1);
    expect(await runtimeLines(dirs.diagnosticDirectory, "notificationExpiredClockUnverified")).toMatchObject([{ level: "INFO", unit: "U-T", count: 2 }]);
    // REST の Date は秒までなので G に 1,000 ms を足す: ずれ −4,001 ms は合わず、−4,000 ms は合う。
    let dayName: string | null = "Foo";
    answer = async () => ({ kind: "ok", sockets: [], date: new Date(k9True()).toUTCString().replace(/^[A-Za-z]{3}/, (day) => dayName ?? day) });
    await tickAt(629_000);
    expect(probes()).toBe(1);
    // IMF-fixdate でない曜日の名前と、日付と合わない曜日（2026-01-01 は木曜）は、時刻が合っていても確かめにならない。
    await tickAt(630_000);
    expect([probes(), basisNow()]).toEqual([2, "unverified"]);
    dayName = "Mon";
    await tickAt(1_230_000);
    expect([probes(), basisNow()]).toEqual([3, "unverified"]);
    dayName = null;
    k9.skew = -4_001;
    await tickAt(1_830_000);
    expect([probes(), basisNow()]).toEqual([4, "unverified"]);
    k9.skew = -4_000;
    await tickAt(2_430_000);
    expect([probes(), basisNow()]).toEqual([5, "unverified"]);
    await tickAt(3_030_000);
    expect([probes(), deliveries.delivered]).toEqual([5, 0]);
  });

  it("(e) the deadline is judged by the check's M: a match received at 30.1 s expires the notices, one at 29.95 s lets them go; a past clock keeps the mark", async () => {
    for (const [receivedMs, expired] of [[30_100, true], [29_950, false]] as const) {
      Object.assign(k9, { advanced: 0, skew: 0, pause: 0 });
      deliveries.delivered = 0;
      const dirs = await directories();
      await savePendingTsunami(dirs);
      const server = await localServer();
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
      const host = await k9Host(dirs, { wsUrl: server.url });
      await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
      // R を 29 秒に置くため、そこで新しい WS を作らせる。
      server.sockets[0].terminate();
      await until(async () => (await snapshot(host.displayPort)).connection.state === "reconnecting");
      k9.advanced = 29_000;
      vi.advanceTimersByTime(5_000);
      await until(() => server.sockets.length === 2 && server.sockets[1].readyState === 1);
      await tickAt(29_900);
      k9.advanced = receivedMs;
      server.sockets[1].send(startFrame(1, k9True()));
      await started(dirs.diagnosticDirectory, 1);
      await tickAt(30_200);
      if (expired) {
        await until(async () => (await runtimeLines(dirs.diagnosticDirectory, "notificationExpiredClockUnverified")).length === 1);
        expect([deliveries.delivered, roots.options!.wallBasis!({ wallTimeMs: K9_WB, monotonicMs: K9_M0 + 29_000 })]).toEqual([0, "unverified"]);
      } else {
        await until(() => deliveries.delivered === 2);
        expect(basisNow()).toBe("verified");
      }
      await host.stop();
      vi.useRealTimers();
    }
  });

  it("(h) stop() during the T0+15 s REST check waits for its answer; that answer counts for nothing and starts no try and no call", async () => {
    const dirs = await directories();
    await savePendingTsunami(dirs);
    const server = await localServer();
    let answer: ((result: SocketListResult) => void) | null = null;
    rest.list = (status) => status === "open" && k9.advanced >= 15_000
      ? new Promise((done) => { answer = done; }) : Promise.resolve({ kind: "ok", sockets: [], date: null });
    rest.start = opened(server.url, 62);
    rest.close = async () => ({ kind: "ok" });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const host = await k9Host(dirs, { dmdata: subscription });
    await until(() => server.sockets.length === 1);
    await tickAt(15_000);
    await until(() => answer != null);
    let settled = false;
    const stopped = host.stop().then(() => { settled = true; });
    await pause(500);
    expect(settled).toBe(false);
    const callsAtAnswer = rest.calls.length;
    answer!({ kind: "ok", sockets: [], date: new Date(k9True()).toUTCString() });
    await stopped;
    expect([deliveries.delivered, basisNow(), rest.calls.slice(callsAtAnswer)]).toEqual([0, "awaiting", ["delete:62"]]);
  });
});

describe("P3-CLI-REPL-001 発注 2 の host の command port（P3-CLI-T13 contractBoundary / AC16・AC13）", () => {
  const begin = async (url: string, dirs: Awaited<ReturnType<typeof directories>>, extra: Partial<Pick<P2HostConfig, "notificationGate">> = {}) => {
    const host = await startP2Host({ wsUrl: url, ...dirs, displayPort: null, clock, observe: null, ...extra });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return host;
  };
  const statusOf = (port: number, path: string) => new Promise<number | undefined>((done, fail) => {
    get({ host: "127.0.0.1", port, path, agent: false }, (response) => { response.resume(); done(response.statusCode); }).on("error", fail);
  });
  // 要求の header を途中まで書いて残す読みかけの接続（SSE の client の集合に入らない普通の接続）。node 19 以降の server.close() は idle の
  // keep-alive の接続を自分で切るので、読み終えた接続では closeAllConnections を確かめられない。
  const keepAlive = async (port: number) => {
    const socket = await new Promise<Socket>((done, fail) => {
      const opened = connect(port, "127.0.0.1", () => opened.write("GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n", () => done(opened)));
      opened.on("error", () => {});
      opened.once("error", fail);
      cleanups.push(() => { opened.destroy(); });
    });
    // server が header の途中まで読むのを待つ（読む前は idle の接続として server.close() 自身が切ってしまう）。
    await pause(200);
    return socket;
  };
  const opened = async (host: Awaited<ReturnType<typeof begin>>) => {
    const result = await host.openDisplay(0);
    if (result.kind !== "opened") throw new Error(`display not opened: ${result.kind}`);
    return result.port;
  };

  it("(a)(d)(e)(f) 表示は起動で開かず、開け閉めは 1 本に並び、keep-alive の接続も切って閉じる", async () => {
    const server = await localServer();
    const host = await begin(server.url, await directories());
    expect(host.displayPort).toBeNull();
    expect(host.status().display).toBeNull();
    // (a)
    const port = await opened(host);
    expect(await statusOf(port, "/snapshot")).toBe(200);
    expect(await host.openDisplay(0)).toEqual({ kind: "alreadyOpen", port });
    expect(await host.closeDisplay()).toBe("closed");
    await refused(port);
    expect(host.status().display).toBeNull();
    // (d) keep-alive の接続を残したまま閉じる
    const second = await opened(host);
    await keepAlive(second);
    const closing = performance.now();
    expect(await host.closeDisplay()).toBe("closed");
    expect(performance.now() - closing).toBeLessThan(1_000);
    // (e) 閉じている途中の openDisplay は close の終わりを待つ
    const third = await opened(host);
    const order: string[] = [];
    const closed = host.closeDisplay().then((result) => { order.push(result); });
    const reopened = host.openDisplay(0).then((result) => { order.push(result.kind); return result; });
    await Promise.all([closed, reopened]);
    expect(order).toEqual(["closed", "opened"]);
    await refused(third);
    // (f) close・open・stop の順に呼ぶと、open は stopping で、どの port も開いていない
    const last = await reopened;
    if (last.kind !== "opened") throw new Error("display not reopened");
    await keepAlive(last.port);
    void host.closeDisplay();
    const late = host.openDisplay(0);
    const stopped = host.stop();
    expect(await late).toEqual({ kind: "stopping" });
    await stopped;
    await refused(last.port);
    expect(host.status().display).toBeNull();
  });

  it("(d) keep-alive の接続を残したままでも stop() は終わる", async () => {
    const server = await localServer();
    const host = await begin(server.url, await directories());
    const port = await opened(host);
    await keepAlive(port);
    await host.stop();
    await refused(port);
  });

  it("(b) 切れた後の reconnect は 5 秒を待たずに繋ぎ直し、繋がっている間は何もしない", async () => {
    const server = await localServer();
    const host = await begin(server.url, await directories());
    await until(() => server.sockets.length === 1 && host.status().connection === "connected");
    expect(host.reconnect()).toBe("connected");
    server.sockets[0].terminate();
    await until(() => host.status().connection === "disconnected");
    // close の処理（socket を外して 5 秒の timer を張る）まで待つ。閉じかけの間の retry は始めない（F1 の試験）。
    await pause(200);
    const asked = performance.now();
    expect(host.reconnect()).toBe("started");
    await until(() => server.sockets.length === 2 && host.status().connection === "connected");
    expect(performance.now() - asked).toBeLessThan(4_000);
    expect(host.reconnect()).toBe("connected");
    await pause(300);
    expect(server.sockets).toHaveLength(2);
  });

  it("(c) 門が止めた試行は adapter を呼ばず、notificationSuppressed に版と段を書く", async () => {
    const server = await localServer();
    const dirs = await directories();
    await begin(server.url, dirs, { notificationGate: () => ({ allow: false, stage: "mute", settingsVersion: 2 }) });
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("notificationSuppressed"));
    expect(deliveries.delivered).toBe(0);
    const line = (await diagnostics(dirs.diagnosticDirectory)).split("\n").find((text) => text.includes("notificationSuppressed"))!;
    expect(JSON.parse(line)).toMatchObject({ level: "INFO", component: "host", reason: "notificationSuppressed", unit: "U-E", generation: 2, count: 3 });
  });

  // 実不具合の再発防止（レビュー r0 の F1）: 相手の close frame の後、TCP の close が遅れて届く間の retry と、その close が張る timer で
  // 試行が 2 本走り、stop が片方の接続しか片付けなかった。
  it("閉じかけの WS の間の retry は始めず、遅れた close の後の試行は 1 本で、stop の後に接続が残らない", async () => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((done) => wss.once("listening", done));
    const raws: Socket[] = [];
    wss.on("connection", (ws, request) => { ws.on("error", () => {}); raws.push(request.socket); });
    cleanups.push(() => new Promise<void>((done) => { for (const raw of raws) raw.destroy(); wss.close(() => done()); }));
    let hold: Promise<void> = Promise.resolve();
    let release = () => {};
    let id = 0;
    rest.list = async () => { await hold; return { kind: "ok", sockets: [], date: null }; };
    rest.start = async () => ({ kind: "ok", id: ++id, url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, protocol: [] });
    rest.close = async () => ({ kind: "ok" });
    const host = await startP2Host({ dmdata: subscription, ...await directories(), displayPort: null, clock, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    // 途中で落ちても止めた一覧の答えを開ける（cleanups は後ろから走るので stop より先）。
    cleanups.push(() => { release(); });
    await until(() => raws.length === 1 && host.status().connection === "connected");
    // 以後の一覧の答えを止め、試行が始まったら REST の段で待たせる（直す前はここで 2 本目が重なった）。
    hold = new Promise<void>((done) => { release = done; });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // server は client の close frame を読まずに close frame だけ送る（client は CLOSING のまま TCP の close を待つ）。
    raws[0].pause();
    raws[0].write(Buffer.from([0x88, 0x00]));
    await until(() => host.status().connection === "disconnected");
    expect(host.reconnect()).toBe("connecting");
    raws[0].destroy();
    // ws の閉じる待ちの timer も fake なので、timer の数では待てない。close の処理を実時間で待つ。
    await pause(300);
    vi.advanceTimersByTime(5_000);
    expect(host.reconnect()).toBe("connecting");
    release();
    await until(() => raws.length === 2 && host.status().connection === "connected");
    await pause(300);
    expect([rest.calls.filter((call) => call === "start").length, raws.length]).toEqual([2, 2]);
    await host.stop();
    await pause(300);
    expect(raws.filter((raw) => !raw.destroyed && !raw.readableEnded)).toEqual([]);
  });

  // 契約境界 P4-NGA-AC03 (2)(3): host は受けた門を root の options にも渡し、root が選択の前に終えた EEW は adapter を呼ばない。
  it("P4-NGA-T06 contractBoundary / AC03: 門は root の options にも渡り、門が投げれば EEW は adapter に届き、門なしは undefined", async () => {
    // U-E（上の群）は root が選択の前に、U-T の津波注意報（群 other）は host の adapter の前の門で止まる。
    const off: NonNullable<P2HostConfig["notificationGate"]> = (attempt) => attempt.unit === "U-E" || attempt.unit === "U-T"
      ? { allow: false, stage: "category", settingsVersion: 4 } : { allow: true };
    const server = await localServer();
    const dirs = await directories();
    const host = await begin(server.url, dirs, { notificationGate: off });
    expect(roots.options!.notificationGate).toBe(off);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VTSE41", text("synthetic_VTSE41_e01_311warning").replace("<Kind><Name>津波警報</Name><Code>51</Code>",
      "<Kind><Name>津波注意報</Name><Code>62</Code>")));
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    const suppressed = async () => (await diagnostics(dirs.diagnosticDirectory)).split("\n").filter((text) => text.includes("notificationSuppressed"))
      .map((text): Record<string, unknown> => JSON.parse(text));
    await until(async () => { const lines = await suppressed(); return lines.some((line) => line.unit === "U-E") && lines.some((line) => line.unit === "U-T"); });
    expect(deliveries.delivered).toBe(0);
    for (const line of await suppressed()) {
      expect(line).toMatchObject({ level: "INFO", component: "host", reason: "notificationSuppressed", generation: 4, count: 2 });
      // 試行の無い root の終わりは attemptId を持たず、adapter の前の門は持つ。
      expect("attemptId" in line).toBe(line.unit === "U-T");
    }
    await host.stop();

    const thrower = await localServer();
    await begin(thrower.url, await directories(), { notificationGate: () => { throw new Error("gate"); } });
    await until(() => thrower.sockets.length === 1);
    thrower.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(() => deliveries.delivered > 0);

    const plain = await localServer();
    await begin(plain.url, await directories());
    expect(roots.options!.notificationGate).toBeUndefined();
  });
});

describe("P3-DMDATA-CONNECT-002 繋ぎ直しの待ち・繋がらない理由・最後の frame の時刻・切断の数", () => {
  // 時計の確かめの問い合わせ（P3-CK-AC01 (2)）は一覧の open だけを呼ぶので、試行は waiting の一覧で数える。
  const attempts = () => rest.calls.filter((call) => call === "list:waiting").length;
  const unanswered = async (): Promise<SocketListResult> => ({ kind: "failed", answered: false, retryAfterMs: null });
  // 待ちの境目: 1 ms 前に試行が無く、境目で 1 回。timer は REST の await の後に張られるので、進める前に 1 turn 回す。
  const nextAttemptAfter = async (waitMs: number) => {
    const before = attempts();
    await turn();
    vi.advanceTimersByTime(waitMs - 1);
    await turn();
    expect(attempts()).toBe(before);
    vi.advanceTimersByTime(1);
    await until(() => attempts() === before + 1);
    await turn();
  };
  // host の側も open した（pong が返った）のを待つ。その前の close は handshake の失敗で、切断ではない。
  const openedAt = async (server: Awaited<ReturnType<typeof localServer>>, index: number) => {
    await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
    const pongs = server.received.length;
    server.sockets[index].send(JSON.stringify({ type: "ping", pingId: `p${index}` }));
    await until(() => server.received.length === pongs + 1);
  };
  const sendStart = (ws: WebSocket) => ws.send(JSON.stringify({ type: "start", socketId: 95, classifications: subscription.classifications, time: startTime() }));

  it("P3-DC2-T01 acceptance / AC01・AC02: 待ちは 5・10・20・40・60 秒と延び、start の無い接続では戻らず、60 秒以上続いた接続を失うと 5 秒から数え直す", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    rest.list = unanswered;
    const host = await startDmdata(await directories());
    expect(host.status().failedAttempts).toBe(1);
    for (const [index, wait] of [5_000, 10_000, 20_000, 40_000, 60_000].entries()) {
      await nextAttemptAfter(wait);
      expect(host.status().failedAttempts).toBe(index + 2);
    }
    // open の後に start が来ないまま閉じても n は 0 に戻らない。
    rest.list = listing([]);
    rest.start = opened(server.url, 95);
    rest.close = async () => ({ kind: "ok" });
    await nextAttemptAfter(60_000);
    await openedAt(server, 0);
    await lose(host.displayPort, server.sockets[0]);
    expect(host.status().failedAttempts).toBe(7);
    await nextAttemptAfter(60_000);
    await openedAt(server, 1);
    sendStart(server.sockets[1]);
    await until(() => host.status().failedAttempts === 0);
    // 確立から失うまで約 59 秒（lose が 1 秒進める）: 前の続きから 1 増え、待ちも 60 秒のまま。
    skew.ms += 58_000;
    await lose(host.displayPort, server.sockets[1]);
    expect(host.status().failedAttempts).toBe(8);
    await nextAttemptAfter(60_000);
    await openedAt(server, 2);
    sendStart(server.sockets[2]);
    await until(() => host.status().failedAttempts === 0);
    // 60 秒以上続いた接続を失うと数え直し、待ちは 5 秒（P3-DC2-D-RESET）。
    skew.ms += 59_000;
    await lose(host.displayPort, server.sockets[2]);
    expect(host.status().failedAttempts).toBe(1);
    await nextAttemptAfter(5_000);
  });

  it("P3-DC2-T02 (b) contractBoundary / AC03: lastFailure は入口ごとの理由になり、start の受理で null", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    const nobody = await freePort();
    rest.list = unanswered;
    const host = await startDmdata(await directories());
    const reason = () => host.status().lastFailure;
    expect(reason()).toBe("network");
    rest.list = async () => ({ kind: "failed", answered: true, retryAfterMs: null });
    await nextAttemptAfter(5_000);
    expect(reason()).toBe("dmdata");
    rest.list = listing([1, 2, 3, 4].map((id) => socketOf(id, "other-app")));
    await nextAttemptAfter(10_000);
    expect(reason()).toBe("capacity");
    rest.list = listing([]);
    rest.start = async () => ({ kind: "uncertain" });
    await nextAttemptAfter(20_000);
    expect(reason()).toBe("startUncertain");
    // WS の段の失敗: 誰も listen していない port への handshake。
    rest.start = opened(`ws://127.0.0.1:${nobody}/`, 91);
    await nextAttemptAfter(40_000);
    await until(() => reason() === "network");
    rest.start = opened(server.url, 95);
    rest.close = async () => ({ kind: "ok" });
    await nextAttemptAfter(60_000);
    await openedAt(server, 0);
    sendStart(server.sockets[0]);
    await until(() => reason() === null);
    rest.list = async () => ({ kind: "authRejected" });
    await lose(host.displayPort, server.sockets[0]);
    await nextAttemptAfter(60_000);
    expect(reason()).toBe("authRejected");
  });

  it("P3-DC2-T03 contractBoundary / AC05 (c): timer を待つ間の reconnect() は試行を 1 回だけ始め、止めた timer は発火せず、失敗の後の timer は 1 本", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rest.list = unanswered;
    const host = await startDmdata(await directories());
    expect(host.reconnect()).toBe("started");
    expect(attempts()).toBe(2);
    await turn();
    expect(host.status().failedAttempts).toBe(2);
    // 止めた 5 秒の timer の時刻を過ぎても始まらず、新しい 10 秒の timer で 1 回だけ。
    vi.advanceTimersByTime(5_000);
    await turn();
    expect(attempts()).toBe(2);
    await nextAttemptAfter(5_000);
    expect([attempts(), host.status().failedAttempts]).toEqual([3, 3]);
  });

  it("P3-DC2-T04 acceptance / AC04: lastFrameWallMs は frame を受けるまで null、ping の wall が入り、切断で消えない", async () => {
    const server = await localServer();
    const host = await start(server.url, await directories());
    await until(() => server.sockets.length === 1 && host.status().connection === "connected");
    expect(host.status().lastFrameWallMs).toBeNull();
    const before = clock().wallTimeMs;
    server.sockets[0].send(JSON.stringify({ type: "ping", pingId: "p0" }));
    await until(() => server.received.length === 1);
    const after = clock().wallTimeMs;
    const received = host.status().lastFrameWallMs!;
    expect(received).toBeGreaterThanOrEqual(before);
    expect(received).toBeLessThanOrEqual(after);
    await lose(host.displayPort, server.sockets[0]);
    const { connection } = await snapshot(host.displayPort);
    expect(host.status().lastFrameWallMs).toBe(received);
    // disconnectedAt は切断を処理した時の wall（lose が時計を 1 秒進めてから切る）、lastInputAt は ping で変わらない。
    expect(connection.disconnectedAt).toBeGreaterThanOrEqual(received + 1_000);
    expect(connection.lastInputAt).toBeNull();
  });

  it("P3-DC2-T05 contractBoundary / AC01: 60 秒の待ちが 10 回続いた後は 120 秒（14 回目は 675 秒、15 回目は 795 秒、16 回目は 915 秒）", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rest.list = unanswered;
    const host = await startDmdata(await directories());
    const reached: number[] = [];
    let elapsed = 0;
    for (const wait of [5_000, 10_000, 20_000, 40_000, ...Array<number>(10).fill(60_000), 120_000, 120_000]) {
      await nextAttemptAfter(wait);
      reached.push(elapsed += wait);
    }
    expect(reached.slice(13)).toEqual([675_000, 795_000, 915_000]);
    expect(host.status().failedAttempts).toBe(17);
  });

  it("P3-DC2-T06 contractBoundary / AC05 (a): timer を待つ間に stop() すると、120 秒を過ぎても REST を呼ばず、3 欄も変えない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rest.list = unanswered;
    const host = await startDmdata(await directories());
    const { failedAttempts, lastFailure, lostConnections } = host.status();
    expect([failedAttempts, lastFailure, lostConnections]).toEqual([1, "network", 0]);
    const calls = rest.calls.length;
    await host.stop();
    vi.advanceTimersByTime(120_001);
    await turn();
    expect(rest.calls).toHaveLength(calls);
    expect(host.status()).toMatchObject({ failedAttempts, lastFailure, lostConnections });
  });

  it("P3-DC2-T07 contractBoundary / AC01: Retry-After は下限 5 秒・上限 2,147,483,647 ms に収めて式の代わりに使い、無ければ式の値", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hint: { ms: number | null } = { ms: 0 };
    rest.list = async () => ({ kind: "failed", answered: true, retryAfterMs: hint.ms });
    await startDmdata(await directories());
    // 前の試行が返した Retry-After の待ちで次の試行が来る。その試行が返す値を先に入れる。
    for (const [next, wait] of [[6_000, 5_000], [2_147_483_000, 6_000], [2_147_484_000, 2_147_483_000], [null, 2_147_483_647]] as const) {
      hint.ms = next;
      await nextAttemptAfter(wait);
    }
    // n＝5 の式の値。
    await nextAttemptAfter(60_000);
  });

  it("P3-DC2-T08 acceptance / AC09: lostConnections は確立した接続を失うたびに 1 増え、起動の失敗と start の前の close では増えない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    const observations: P2HostObservation[] = [];
    rest.list = unanswered;
    const host = await startDmdata(await directories(), observations);
    const lost = () => host.status().lostConnections;
    const accepted = async (index: number) => {
      const starts = () => observations.filter((o) => o.kind === "controlFrame" && o.frameType === "start").length;
      const before = starts();
      await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
      sendStart(server.sockets[index]);
      await until(() => starts() === before + 1);
    };
    // (1)
    expect(lost()).toBe(0);
    // (2) start の前に閉じた接続は数えず、start を受理した接続を失うと 1。
    rest.list = listing([]);
    rest.start = opened(server.url, 95);
    rest.close = async () => ({ kind: "ok" });
    await nextAttemptAfter(5_000);
    await openedAt(server, 0);
    await lose(host.displayPort, server.sockets[0]);
    expect(lost()).toBe(0);
    await nextAttemptAfter(10_000);
    await accepted(1);
    await lose(host.displayPort, server.sockets[1]);
    expect(lost()).toBe(1);
    // (3) 過負荷の切断も数える。
    await nextAttemptAfter(20_000);
    await accepted(2);
    owners.hold = true;
    for (let index = 0; index < 130; index++) server.sockets[2].send(junk());
    await until(() => server.sockets[2].readyState === 3);
    expect(lost()).toBe(2);
    // (4) 片付けの後の試行（resumeIfDrained）を REST で 1 度失敗させ、timer を待つ間の reconnect() で繋ぐ。この間は status() を読まない。
    rest.list = unanswered;
    const before = attempts();
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    await until(() => attempts() === before + 1);
    await turn();
    rest.list = listing([]);
    expect(host.reconnect()).toBe("started");
    await accepted(3);
    await lose(host.displayPort, server.sockets[3]);
    expect(lost()).toBe(3);
  });
});

describe("P3-EEW-DROP43-001 the host does not use VXSE43 while eew.forecast is granted", () => {
  it("P3-ED43-T01 acceptance / AC01: with eew.forecast in the start frame a VXSE43 frame is not used and the VXSE45 after it is", async () => {
    const server = await localServer();
    const dirs = await directories();
    rest.list = listing([]);
    rest.start = opened(server.url, 43);
    rest.close = async () => ({ kind: "ok" });
    const host = await startDmdata(dirs);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 43, classifications: ["eew.forecast", "eew.warning"], time: startTime() }));
    await firstLine(dirs.diagnosticDirectory, "dmdataSocketStarted");
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    server.sockets[0].send(dataFrame("VXSE45", readFileSync("test/fixtures/77_01_01_240613_VXSE45.xml", "utf8")));
    await until(async () => (await snapshot(host.displayPort)).current.eew.items.some((item) => item.activeCount > 0));
    expect((await snapshot(host.displayPort)).current.eew.items.find((item) => item.activeCount > 0))
      .toMatchObject({ activeCount: 1, highestSeverity: "forecast" });
  });

  it("P3-ED43-T03 regression / AC01 (1): a reconnect does not carry the previous start frame's eew.forecast; a VXSE43 before the new start is used", async () => {
    const server = await localServer();
    const dirs = await directories();
    rest.list = listing([]);
    rest.start = opened(server.url, 44);
    rest.close = async () => ({ kind: "ok" });
    const host = await startDmdata(dirs);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 44, classifications: ["eew.forecast", "eew.warning"], time: startTime() }));
    await firstLine(dirs.diagnosticDirectory, "dmdataSocketStarted");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await lose(host.displayPort, server.sockets[0]);
    vi.advanceTimersByTime(5_000);
    await until(() => server.sockets.length === 2 && server.sockets[1].readyState === 1);
    server.sockets[1].send(dataFrame("VXSE43", vxse43));
    await until(async () => (await snapshot(host.displayPort)).current.eew.items.some((item) => item.activeCount > 0));
    expect((await snapshot(host.displayPort)).current.eew.items.find((item) => item.activeCount > 0))
      .toMatchObject({ activeCount: 1, highestSeverity: "warning" });
  });
});

// P3-DE-T01〜T05: host が new WebSocket に渡した URL と protocol を向け直す前の constructor の引数で記録し、127.0.0.1 の試験の server へ向け直す。
// 書き換えた先は本物の dmdata の host なので、向け直さないと試験が外へ繋ぐ（P3-C2-AC09）。指定の無い試験では素通しで、記録もしない。
const wsRoute = vi.hoisted(() => ({ to: null as ((url: string) => string) | null, calls: [] as { url: string; protocols: unknown }[],
  // P4-TUK-AC05 (3): limitMs のある試験だけ、host が渡した確立待ちの期限を控えて短い値に替える。期限を渡さない host には足さない。
  limitMs: null as number | null, limits: [] as (number | undefined)[], failures: [] as string[] }));
vi.mock("ws", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ws")>();
  class WebSocket extends actual.WebSocket {
    constructor(...args: ConstructorParameters<typeof actual.WebSocket>) {
      const [address, ...rest] = args, options = rest[1];
      if (wsRoute.limitMs != null) {
        const given = options != null && "handshakeTimeout" in options ? options.handshakeTimeout : undefined;
        wsRoute.limits.push(given);
        if (given != null) rest[1] = { ...options, handshakeTimeout: wsRoute.limitMs };
      }
      if (wsRoute.to != null) wsRoute.calls.push({ url: String(address), protocols: rest[0] });
      super(wsRoute.to == null ? address : wsRoute.to(String(address)), ...rest);
      if (wsRoute.limitMs != null) this.on("error", (error) => { wsRoute.failures.push(error.message); });
    }
  }
  return { ...actual, WebSocket };
});

describe("P3-DMDATA-ENDPOINT-001 切れた WS の host を次の start が返したら反対の地域の入口へ繋ぐ", () => {
  type Host = Awaited<ReturnType<typeof startDmdata>>;
  type Server = Awaited<ReturnType<typeof localServer>>;
  const dmdataUrl = (host: string, ticket: string, extra = "") => `wss://${host}/v2/websocket?ticket=${ticket}${extra}`;
  const urls = () => wsRoute.calls.map((call) => call.url);
  // 向け直しは host より先に cleanups へ積み、host の stop の後に戻す（戻した後に試行が残ると本物の host へ繋ぐ）。
  const begin = async (server: Server, first: string, to: (url: string) => string = () => server.url) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    wsRoute.to = to;
    cleanups.push(() => { wsRoute.to = null; wsRoute.calls.length = 0; });
    rest.list = listing([]);
    rest.close = async () => ({ kind: "ok" });
    rest.start = opened(first, 95);
    return startDmdata(await directories());
  };
  // index 番目の WS が開いて start を受理するまで待つ（status の区分は WS ごとに null から始まる）。
  const accepted = async (host: Host, server: Server, index: number) => {
    await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
    server.sockets[index].send(JSON.stringify({ type: "start", socketId: 95, classifications: subscription.classifications, time: startTime() }));
    await until(() => host.status().classifications != null);
  };
  // dmdata が閉じた接続を host が失ったと数えるまで待つ。繋ぎ直しの timer は同じ close の handler の中で張られる。
  const closedByDmdata = async (host: Host, ws: WebSocket) => {
    const before = host.status().lostConnections;
    ws.close(4503);
    await until(() => host.status().lostConnections === before + 1);
  };
  // 次の試行を起こし、その WS の constructor まで待つ。
  const nextWs = async (waitMs: number) => {
    const before = wsRoute.calls.length;
    vi.advanceTimersByTime(waitMs);
    await until(() => wsRoute.calls.length === before + 1);
  };
  // 失敗した試行が決着し、次の timer が張られるまで待つ（timer は試行の then の次の then で張られる）。
  const failedAttempt = async (host: Host) => {
    await until(() => host.status().connection === "disconnected");
    await turn();
  };

  it("P3-DE-T01 acceptance / AC01: 開いた後に 4503 で切れた ws003 を次の start が返すと、port・path・query と protocol を保って ws-tokyo へ繋ぐ", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp:8443", "T1", "&extra=1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp:8443", "T2", "&extra=1"), 95);
    await nextWs(5_000);
    expect(wsRoute.calls).toEqual([
      { url: "wss://ws003.api.dmdata.jp:8443/v2/websocket?ticket=T1&extra=1", protocols: ["dmdata.v2"] },
      { url: "wss://ws-tokyo.api.dmdata.jp:8443/v2/websocket?ticket=T2&extra=1", protocols: ["dmdata.v2"] },
    ]);
  });

  it("P3-DE-T02 acceptance / AC02: 起動の最初の ws001 が開く前に拒まれると、5 秒後の start の ws001 は ws-osaka へ繋ぐ", async () => {
    const server = await localServer();
    await begin(server, dmdataUrl("ws001.api.dmdata.jp", "T1"), (url) => url.includes("ticket=T1") ? "ws://127.0.0.1:1/" : server.url);
    rest.start = opened(dmdataUrl("ws001.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    expect(urls()).toEqual(["wss://ws001.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws-osaka.api.dmdata.jp/v2/websocket?ticket=T2"]);
  });

  it("P3-DE-T03 (a) contractBoundary / AC03 (1): ws003 が切れた後の start が ws004 を返すと ws004 のまま（host 単位）", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp", "T1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws004.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    expect(urls()).toEqual(["wss://ws003.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws004.api.dmdata.jp/v2/websocket?ticket=T2"]);
  });

  it("P3-DE-T03 (b) contractBoundary / AC03 (2): 表に無い ws.api.dmdata.jp が切れた後の start がまた ws.api.dmdata.jp を返すとそのまま", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws.api.dmdata.jp", "T1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    expect(urls()).toEqual(["wss://ws.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws.api.dmdata.jp/v2/websocket?ticket=T2"]);
  });

  it("P3-DE-T03 (c) contractBoundary / AC03 (5): ws003 が切れた後の一覧の失敗は覚えを変えず、10 秒後の start の ws003 は ws-tokyo", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp", "T1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.list = failed;
    vi.advanceTimersByTime(5_000);
    await failedAttempt(host);
    expect(rest.calls.filter((call) => call === "start")).toHaveLength(1);
    rest.list = listing([]);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T3"), 95);
    await nextWs(10_000);
    expect(urls()).toEqual(["wss://ws003.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws-tokyo.api.dmdata.jp/v2/websocket?ticket=T3"]);
  });

  it("P3-DE-T04 (a) contractBoundary / AC04 (1): 書き換えた ws-tokyo が開いて start を受け、60 秒を過ぎて切れると、次の start の ws003 はそのまま", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp", "T1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    await accepted(host, server, 1);
    skew.ms += 60_000;
    await closedByDmdata(host, server.sockets[1]);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T3"), 95);
    await nextWs(5_000); // 60 秒以上続いた接続なので待ちは 5 秒から（P3-DC2-D-RESET）
    expect(urls()).toEqual(["wss://ws003.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws-tokyo.api.dmdata.jp/v2/websocket?ticket=T2",
      "wss://ws003.api.dmdata.jp/v2/websocket?ticket=T3"]);
  });

  it("P3-DE-T04 (b) contractBoundary / AC04 (2): 書き換えた ws-tokyo の WS が拒まれると、10 秒後の start の ws003 はそのまま", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp", "T1"), (url) => url.includes("ws-tokyo") ? "ws://127.0.0.1:1/" : server.url);
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    await failedAttempt(host);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T3"), 95);
    await nextWs(10_000);
    expect(urls()).toEqual(["wss://ws003.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws-tokyo.api.dmdata.jp/v2/websocket?ticket=T2",
      "wss://ws003.api.dmdata.jp/v2/websocket?ticket=T3"]);
  });

  it("P3-DE-T05 contractBoundary / AC04 (1)・AC03 (4): 比べた時に覚えを消すので、ws001 の後に host が溢れで自分から切った後の start の ws003 はそのまま（D-FORGET=B）", async () => {
    const server = await localServer();
    const host = await begin(server, dmdataUrl("ws003.api.dmdata.jp", "T1"));
    await accepted(host, server, 0);
    await closedByDmdata(host, server.sockets[0]);
    rest.start = opened(dmdataUrl("ws001.api.dmdata.jp", "T2"), 95);
    await nextWs(5_000);
    await accepted(host, server, 1);
    // 容量の拒否の試験と同じ手: owner の返信を止めて 120 件の普通の列を溢れさせ、host が自分の接続を切ったところで返信を流す。
    owners.hold = true;
    for (let index = 0; index < 130; index++) server.sockets[1].send(junk());
    await until(() => server.sockets[1].readyState === 3);
    rest.start = opened(dmdataUrl("ws003.api.dmdata.jp", "T3"), 95);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    await until(() => wsRoute.calls.length === 3);
    expect(urls()).toEqual(["wss://ws003.api.dmdata.jp/v2/websocket?ticket=T1", "wss://ws001.api.dmdata.jp/v2/websocket?ticket=T2",
      "wss://ws003.api.dmdata.jp/v2/websocket?ticket=T3"]);
  });
});

// P3-DMDATA-NO-CONTRACT-001: 402（有効な契約が無い）は noContract の理由で繋ぎ直しを続ける。試行は waiting の一覧で数える（時計の確かめは open だけを呼ぶ）。
const noContractAttempts = () => rest.calls.filter((call) => call === "list:waiting").length;
const noContractNextAttemptAfter = async (waitMs: number) => {
  const before = noContractAttempts();
  await turn();
  vi.advanceTimersByTime(waitMs - 1);
  await turn();
  expect(noContractAttempts()).toBe(before);
  vi.advanceTimersByTime(1);
  await until(() => noContractAttempts() === before + 1);
  await turn();
};
// 確立まで（host が open し、dmdata の start の frame を受けて lastFailure が null）を待つ。
const noContractEstablished = async (host: Awaited<ReturnType<typeof startDmdata>>, server: Awaited<ReturnType<typeof localServer>>, index: number) => {
  await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
  server.sockets[index].send(JSON.stringify({ type: "start", socketId: 95, classifications: subscription.classifications, time: startTime() }));
  await until(() => host.status().connection === "connected" && host.status().lastFailure === null);
};

// P3-NC-T02 acceptance (P3-NC-AC03 (6))
it("P3-NC-T02: 最初の試行の start が noContract でも startP2Host は resolve し、WARN 1 行・lastFailure noContract で 5 秒後に次の試行", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = async () => ({ kind: "noContract" });
  const host = await startDmdata(dirs);
  expect(host.status()).toMatchObject({ lastFailure: "noContract", connection: "disconnected", socketId: null });
  const warned = async () => (await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataSocketStartFailed");
  await until(async () => (await warned()).length === 1);
  expectBare((await warned())[0], "WARN");
  await noContractNextAttemptAfter(5_000);
  expect(host.status().lastFailure).toBe("noContract");
});

// P3-NC-T04 acceptance (P3-NC-AC03・AC04 (1))
it("P3-NC-T04: 確立の後に切れ、繋ぎ直しの start が noContract なら lastFailure noContract、式の待ちで次の試行、通れば connected・null", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  rest.list = listing([]);
  rest.start = opened(server.url, 95);
  rest.close = async () => ({ kind: "ok" });
  const host = await startDmdata(await directories());
  await noContractEstablished(host, server, 0);
  await lose(host.displayPort, server.sockets[0]);
  rest.start = async () => ({ kind: "noContract" });
  await noContractNextAttemptAfter(5_000);
  await until(() => host.status().lastFailure === "noContract");
  rest.start = opened(server.url, 96);
  await noContractNextAttemptAfter(10_000);
  await noContractEstablished(host, server, 1);
});

// P3-NC-T06 contractBoundary (P3-NC-AC01 (3)(4))
it("P3-NC-T06: 一覧の noContract は Retry-After を使わず式の待ち、authRejected は noContract より先", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 95);
  rest.close = async () => ({ kind: "ok" });
  const host = await startDmdata(dirs);
  await noContractEstablished(host, server, 0);
  await lose(host.displayPort, server.sockets[0]);
  // (a) open が noContract、waiting が Retry-After 7 秒の failed: 次は 7 秒でなく式の 10 秒
  rest.list = async (status) => status === "open" ? { kind: "noContract" } : { kind: "failed", answered: true, retryAfterMs: 7_000 };
  await noContractNextAttemptAfter(5_000);
  expect(host.status().lastFailure).toBe("noContract");
  await noContractNextAttemptAfter(10_000);
  // (b) open が authRejected、waiting が noContract: authRejected で繋ぎ直しを止める
  rest.list = async (status) => status === "open" ? { kind: "authRejected" } : { kind: "noContract" };
  await noContractNextAttemptAfter(20_000);
  expect(host.status().lastFailure).toBe("authRejected");
  expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataAuthRejected"), "ERROR");
  expect((await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataAuthRejected")).toHaveLength(1);
  const calls = rest.calls.length;
  vi.advanceTimersByTime(600_000);
  await turn();
  expect(rest.calls).toHaveLength(calls);
});

// P3-TERMINAL-DEBUG-REJECT-001: host が入力 ID を振って owner に渡さなかった入力の --debug の行。import を file の頭に足さないのは、
// 他の契約の «» が引く本 file の行を動かさないため（import は file のどこに置いても先に読まれる）。
import { harness } from "../terminal/terminal-fixture";
describe("P3-TERMINAL-DEBUG-REJECT-001 the --debug line of an input the host numbered but did not hand to an owner", () => {
  // startP2Host を直に呼ぶ（P3-TP-T09 の形）。既存の start・startDmdata は terminal を渡さない。
  async function debugHost(source: { wsUrl: string } | { dmdata: DmdataSubscription }, displayPort: number | null) {
    const dirs = await directories();
    const terminal = harness({ debug: true });
    cleanups.push(() => terminal.output.close());
    const host = await startP2Host({ ...source, ...dirs, displayPort, clock, observe: null, terminal: terminal.output.sink });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return { host, dirs, lines: terminal.lines };
  }

  it("P3-TDR-T01 regression / AC01 (1): a format json frame ingress rejects gets its line, and the next input's reply line still follows", async () => {
    const server = await localServer();
    const { lines } = await debugHost({ wsUrl: server.url }, null);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(JSON.stringify({ ...JSON.parse(dataFrame("WTJP21", "x")) as object, format: "json" }));
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(() => lines.includes("debug: VXSE43 input-2（U-E、出した）"));
    expect(lines).toContain("debug: input-1（出さない・断った formatUnsupported）");
    expect(lines.indexOf("debug: input-1（出さない・断った formatUnsupported）")).toBeLessThan(lines.indexOf("debug: VXSE43 input-2（U-E、出した）"));
  });

  it("P3-TDR-T02 acceptance / AC01 (2): with eew.forecast in the start frame the dropped VXSE43 gets its line", async () => {
    const server = await localServer();
    rest.list = listing([]);
    rest.start = opened(server.url, 43);
    rest.close = async () => ({ kind: "ok" });
    const { dirs, lines } = await debugHost({ dmdata: subscription }, null);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 43, classifications: ["eew.forecast", "eew.warning"], time: startTime() }));
    await firstLine(dirs.diagnosticDirectory, "dmdataSocketStarted");
    server.sockets[0].send(dataFrame("VXSE43", vxse43));
    await until(() => lines.includes("debug: VXSE43 input-1（出さない・捨てた）"));
  });

  it("P3-TDR-T03 contractBoundary / AC01 (3)・AC02 (3): an input refused for the unresponsive owner gets its line while the held input has none yet", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = await localServer();
    const { host, lines } = await debugHost({ wsUrl: server.url }, 0);
    if (host.displayPort == null) throw new Error("displayPort 0 opens the display server");
    const stream = await events(host.displayPort);
    await until(() => server.sockets.length === 1);
    // 既存の stall の試験と同じ手順で weatherCurrent の owner を unresponsive にする。
    owners.hold = true;
    server.sockets[0].send(junk());
    await until(() => owners.held.length === 1);
    skew.ms += 5_000;
    vi.advanceTimersByTime(1_000);
    await until(() => stream.heartbeats.includes("unresponsive"));
    server.sockets[0].send(junk());
    await until(() => lines.includes("debug: VPWW57 input-2（出さない・断った ownerStopped）"));
    expect(lines.filter((line) => line.includes("input-1"))).toEqual([]);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
  });

  it("P3-TDR-T04 acceptance / AC01 (4): the input the mailbox refuses by itemLimit gets exactly one line", async () => {
    const server = await localServer();
    const { lines } = await debugHost({ wsUrl: server.url }, null);
    await until(() => server.sockets.length === 1);
    // 既存の容量の拒否の試験と同じ手順。溢れの後の frame は host が番号を振る前に捨てるので行も番号も無い。
    owners.hold = true;
    for (let index = 0; index < 130; index++) server.sockets[0].send(junk());
    await until(() => server.sockets[0].readyState === 3);
    const refused = () => lines.filter((line) => /^debug: VPWW57 input-\d+（出さない・断った itemLimit）$/.test(line));
    await until(() => refused().length > 0);
    expect(refused()).toHaveLength(1);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
  });

  it("P3-TDR-T05 contractBoundary / AC02 (2): without --debug inputDropped writes nothing", () => {
    const terminal = harness();
    cleanups.push(() => terminal.output.close());
    terminal.output.sink.inputDropped("input-1", null, { refused: "formatUnsupported" });
    terminal.output.sink.inputDropped("input-2", "VXSE43", "discarded");
    expect(terminal.lines).toEqual([]);
  });
});

// P3-OWNER-STOP-NOTICE-001・P4-REPORT-FAULT-001: owner が止まった時と応答しない時に端末へ 1 回渡す。import を file の頭に足さないのは、他の契約の «» が引く本 file の行を動かさないため。
import { EventEmitter } from "node:events";
import type { OwnerNotice } from "../../contracts/p3-cli-repl.types";
import type { TerminalSink } from "../../src/terminal/output"; import * as wirePath from "../../src/view-projector/display-wire";
describe("P3-OWNER-STOP-NOTICE-001 the host hands an owner's stop to the terminal once", () => {
  // 偽の sink は ownerNotice の値だけを積む。owner は workerData の place と live の並び（どちらも作った順）で起こした直後に控える。
  async function stopHost() {
    await until(() => owners.live.size === 0);
    owners.workerData.length = 0;
    const server = await localServer();
    const dirs = await directories();
    const notices: OwnerNotice[] = [];
    const terminal: TerminalSink = { inputDone() {}, recoveryDone() {}, inputDropped() {}, digest() {}, mirror() {}, ownerNotice(notice) { notices.push(notice); }, diagnosticFailed() {}, socketCloseFailed() {} };
    const host = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null, terminal });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    const live = [...owners.live];
    const worker = (place: string): EventEmitter & { terminate(): Promise<number> } => {
      const found = live[owners.workerData.findIndex((data) => typeof data === "object" && data != null && "place" in data && data.place === place)];
      if (!(found instanceof EventEmitter)) throw new Error(`no owner worker for ${place}`);
      return found;
    };
    await until(() => server.sockets.length === 1);
    return { host, dirs, notices, worker, urgent: worker("urgent") };
  }
  const ownerStopLine = async (dir: string, place: string) => {
    let found: { timestamp: number } | undefined;
    await until(async () => {
      found = (await diagnostics(dir)).split("\n").filter((line) => line.includes(`"component":"owner.${place}"`) && line.includes('"reason":"ownerStopped"'))
        .map((line): { timestamp: number } => JSON.parse(line))[0];
      return found != null;
    });
    return found!;
  };

  it("P3-OSN-T01・P4-OSS-T01・P4-RF-T06 acceptance / P4-RF-AC05 (2)(4)(7): each owner's first stop reaches the terminal once with its ERROR ownerStopped time, status() keeps them all in the display order, and nothing after stop()", async () => {
    const first = await stopHost();
    expect(first.host.status().ownerFaults).toEqual([]);
    const expected = new Map<string, OwnerNotice>();
    for (const place of ["deferred", "weatherCurrent", "seismic", "urgent"] as const) {
      // Node の worker の例外は error と exit を続けて出す（host の ownerFailed が 2 回呼ばれる）。
      first.worker(place).emit("error", new Error(`${place} owner failed`));
      await first.worker(place).terminate();
      expected.set(place, { place, kind: "stopped", fromWallMs: (await ownerStopLine(first.dirs.diagnosticDirectory, place)).timestamp });
      expect(first.notices).toEqual([...expected.values()]);
    }
    expect(first.host.status().ownerFaults).toEqual(["urgent", "seismic", "weatherCurrent", "deferred"].map((place) => expected.get(place)));
    await first.host.stop();
    // 停止を求めた後の error は渡さない（AC05 (4)）。
    const second = await stopHost();
    const stopping = second.host.stop();
    second.urgent.emit("error", new Error("urgent owner failed during stop"));
    await stopping;
    expect([second.notices, second.host.status().ownerFaults]).toEqual([[], []]);
  });

  it("P4-RF-T07 acceptance / P4-RF-AC05 (2)(3)(7): an unanswered owner reaches the terminal and status() once, and leaves status() when it responds", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { host, dirs, notices } = await stopHost();
    owners.hold = true;
    const tick = (ms: number) => { skew.ms += ms; vi.advanceTimersByTime(1_000); };
    tick(1_000);
    tick(5_000);
    for (let second = 1; second < 15; second++) tick(1_000);
    expect([notices, host.status().ownerFaults]).toEqual([[], []]);
    tick(1_000);
    const places = ["urgent", "seismic", "weatherCurrent", "deferred"];
    expect(notices.map((notice) => ["place" in notice ? notice.place : null, notice.kind]).sort()).toEqual(places.map((place) => [place, "unresponsive"]).sort());
    expect(host.status().ownerFaults?.map(({ place, kind }) => [place, kind])).toEqual(places.map((place) => [place, "unresponsive"]));
    // 期限の要求 1 つずつの返信（この試験の判定の間は event loop に戻らないので、ここで初めて届く）。
    await until(() => owners.held.length === 4);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    tick(1_000);
    expect(notices.slice(4).map((notice) => ["place" in notice ? notice.place : null, notice.kind]).sort()).toEqual(places.map((place) => [place, "responded"]).sort());
    expect(host.status().ownerFaults).toEqual([]);
    // 測る材料の診断が file に残る（P4-RF-AC07）。
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).split('"reason":"ownerResponded"').length === 5);
  });

  it("P4-RF-T06 acceptance / P4-RF-AC06 (6)(8): 1 分野の画面の値の計算が投げると端末へ 1 回渡り、処理の停止の一覧にも処理の状態にも入らない", async () => {
    const { host, notices } = await stopHost(), { projectDisplayWire } = wirePath, sent: ReturnType<typeof projectDisplayWire>[] = [];
    const spy = vi.spyOn(wirePath, "projectDisplayWire").mockImplementation((input, ...rest) => {
      const units = Object.defineProperty({ ...input.confirmation.units }, "U-R", { get() { throw new TypeError("合成の故障"); } });
      const result = projectDisplayWire({ ...input, confirmation: { ...input.confirmation, units } }, ...rest);
      sent.push(result);
      return result;
    });
    try {
      await until(() => sent.length >= 2);
      expect(notices).toEqual([{ kind: "viewStopped", units: ["U-R"], fromWallMs: expect.any(Number) }]);
      const snapshot = sent.at(-1)?.state.snapshot;
      expect([host.status().ownerFaults, snapshot?.host.faults, snapshot?.worker.state, snapshot?.current.flood.items[0].confirmation.state]).toEqual([[], [], "healthy", "unconfirmed"]);
    } finally { spy.mockRestore(); }
  });
});

// P3-TET-T01（台帳 135）: WS の head.type が種類のコードの形でない報は ingress で断り、U-M の帯・debug の行へ外部の字を出さない（P3-TERMINAL-EXTERNAL-TEXT-001）。
describe("P3-TET-T01 head.type の形", () => {
  it("regression / AC01: VPWW57 の後に ESC の head.type の報は envelopeInvalid で断り、端末の行に ESC も VPWW57 も出ない", async () => {
    const server = await localServer();
    const dirs = await directories();
    const terminal = harness({ debug: true });
    cleanups.push(() => terminal.output.close());
    const host = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null, terminal: terminal.output.sink });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VPWW57\u001b[2J", "x"));
    server.sockets[0].send(dataFrame("VZZZ99", "x"));
    await until(() => terminal.lines.some((line) => line.startsWith("━ 処理できなかった電文 VZZZ99 ")));
    const leaked = terminal.lines.filter((line) => line.includes("\u001b") || line.includes("VPWW57"));
    expect([terminal.lines.includes("debug: input-1（出さない・断った envelopeInvalid）"), leaked]).toEqual([true, []]);
  });
});

// P3-FRF-T02（台帳 140・R2 の根）: 入力の番号は前の起動の保存にある input-N の次から振る。起動ごとに 1 から振ると、保存から戻ったカード・報・intent の番号と
// 今の入力の番号が重なり、別の報を同じ報と取り違える。番号にするのは inputId の欄だけで、カードの原文の字は数えない（P3-FINAL-REVIEW-FIX-001）。
describe("P3-FRF-T02 起動をまたぐ入力の番号", () => {
  it("regression / AC02: 本文が input-999999999999999 の報を受けた後の 2・3 回目の起動は input-2・input-3 で、前の起動の U-M のカードを今の入力のカードとして出さない", async () => {
    const server = await localServer();
    const dirs = await directories();
    const terminal = harness({ debug: true });
    cleanups.push(() => terminal.output.close());
    const run = () => startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null, terminal: terminal.output.sink });
    const launch = async (frame: string, marker: string) => {
      terminal.lines.length = 0;
      const socket = server.sockets.length;
      const host = await run();
      cleanups.push(() => host.stop().then(() => {}, () => {}));
      await until(() => server.sockets.length === socket + 1);
      server.sockets[socket].send(frame);
      await until(() => terminal.lines.some((line) => line.startsWith(marker)));
      return { host, lines: [...terminal.lines] };
    };
    // 1 回目: 本文が XML でない報は U-M のカードの原文（raw）に残り、保存される。
    await (await launch(dataFrame("VZZZ97", "input-999999999999999"), "debug: VZZZ97 input-1")).host.stop();
    await (await launch(dataFrame("VZZZ99", "x"), "debug: ")).host.stop();
    const third = await launch(dataFrame("VZZZ98", vxse43), "debug: ");
    expect(third.lines).toEqual(["debug: input-3（出さない・採らなかった）"]);
    // 番号の起点を変えても、3 回目の起動の入力（U-M の unknownType のカード）の世代は停止の最終保存で保存される。
    expect((await third.host.stop()).persistence["U-M"]).toMatchObject({ kind: "saved", savedGeneration: expect.any(Number) });
  });

  it("P3-FRF-T06 contractBoundary / AC02: 保存の inputId の番号の次が安全な整数でなければ、低い番号へ戻さず起動を断る", async () => {
    const server = await localServer();
    const dirs = await directories();
    const first = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null });
    cleanups.push(() => first.stop().then(() => {}, () => {}));
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VZZZ99", "x"));
    await until(async () => (await fileSystem.readdir(dirs.stateDirectory).catch(() => [] as string[])).some((name) => /^U-M-[AB]\.json$/.test(name)));
    await first.stop();
    // U-M のカードの inputId を 2^53 にし、readSlot と同じ式（sha256 の 64 字を 0 にした bytes の sha256）で封を付け直す。
    const { createHash } = await import("node:crypto");
    for (const name of (await fileSystem.readdir(dirs.stateDirectory)).filter((item) => /^U-M-[AB]\.json$/.test(item))) {
      const path = join(dirs.stateDirectory, name);
      const zeroed = (await fileSystem.readFile(path, "utf8")).replaceAll('"inputId":"input-1"', '"inputId":"input-9007199254740990"').replace(/[0-9a-f]{64}"}$/, `${"0".repeat(64)}"}`);
      await fileSystem.writeFile(path, zeroed.replace(/0{64}"}$/, `${createHash("sha256").update(zeroed).digest("hex")}"}`));
    }
    const second = startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null });
    cleanups.push(() => second.then((host) => host.stop()).then(() => {}, () => {}));
    await expect(second).rejects.toThrow();
  });
});

// P4-TET2-T02（台帳 139）: WS の start の frame の区分の制御の字は起動画面の「区分:」の行に生で出ない（P4-TERMINAL-EXTERNAL-TEXT-002）。
import { createRenderer } from "../../src/terminal/format";
describe("P4-TET2-T02 start の区分の制御の字", () => {
  it("regression / AC02: 区分の ESC・BEL・TAB・CR・U+0085 は 1 字ずつ半角の空白になり、区分の行に生の制御の字が出ない", async () => {
    const server = await localServer();
    const dirs = await directories();
    const host = await startP2Host({ wsUrl: server.url, ...dirs, displayPort: null, clock, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(JSON.stringify({ type: "start", socketId: 1, classifications: ["eew.forecast", "x\u001b[2J\u0007\t\r\u0085y"], time: startTime() }));
    await until(() => host.status().classifications != null);
    const text = createRenderer(0).render({ columns: 80, dropped: 0, units: [{ kind: "notice",
      notice: { kind: "session", socketId: 1, classifications: host.status().classifications ?? [], missing: [], testMode: "no" }, prompt: null }] });
    expect(text.split("\n").filter((line) => line.startsWith("受信区分: "))).toEqual(["受信区分: eew.forecast, x [2J    y"]);
  });
});

// P3-DMDATA-CONNECT-003: 上限は契約の一覧から読んだ connectionLimit（無ければ 4）、数えは open だけ、start の 409 と WS の 4409 は容量の不足。
describe("P3-DMDATA-CONNECT-003 上限と数え・start の 409・WS の 4409", () => {
  // 時計の確かめの問い合わせは一覧の open だけを呼ぶので、試行は waiting の一覧で数える（P3-DMDATA-CONNECT-002 の試験と同じ）。
  const attempts = () => rest.calls.filter((call) => call === "list:waiting").length;
  const startLimited = async (connectionLimit: number, dirs: Awaited<ReturnType<typeof directories>>) => {
    const host = await startP2Host({ dmdata: { ...subscription, connectionLimit }, ...dirs, displayPort: 0, clock, observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return host;
  };
  // 最初の接続にだけ、手で組んだ frame を連結して 1 回で write する（ws.send を 2 回では 2 つ目が届かない回がある、表 §1.1）。
  const rawServer = async (frames: readonly Buffer[]): Promise<string> => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((done) => wss.once("listening", done));
    let sent = false;
    wss.on("connection", (ws, request) => {
      ws.on("error", () => {});
      if (!sent && frames.length > 0) { sent = true; request.socket.write(Buffer.concat(frames)); }
    });
    cleanups.push(() => new Promise<void>((done) => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }));
    const address = wss.address();
    return `ws://127.0.0.1:${address == null || typeof address === "string" ? 0 : address.port}/`;
  };
  // mask なし・125 byte 以下の 1 frame（0x80 | opcode、長さ、本文）。
  const frame = (opcode: number, payload: Buffer) => Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
  const text = (value: unknown) => frame(0x1, Buffer.from(JSON.stringify(value)));
  const close4409 = frame(0x8, Buffer.from([4409 >> 8, 4409 & 0xff]));

  it("P3-DC3-T01 acceptance / AC02・AC03: 上限 0 は 4 と取り違えず、上限 2 ではほかの app の open 2 本で断り、open 1 本と waiting 3 本なら start し、waiting だけに残る自分の id を DELETE する", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const zero = await directories();
    rest.list = listing([]);
    rest.start = failed;
    const none = await startLimited(0, zero);
    expectBare(await firstLine(zero.diagnosticDirectory, "dmdataConnectionCapacityExceeded"), "WARN");
    await none.stop();
    expect(rest.calls).toEqual(["list:open", "list:waiting"]);
    rest.calls.length = 0;
    const server = await localServer();
    const dirs = await directories();
    const other = (id: number, status?: string) => socketOf(id, "other-app", status);
    rest.list = listing([other(1), other(2)]);
    const host = await startLimited(2, dirs);
    expectBare(await firstLine(dirs.diagnosticDirectory, "dmdataConnectionCapacityExceeded"), "WARN");
    expect(rest.calls).toEqual(["list:open", "list:waiting"]);
    rest.list = listing([other(1)], [other(2, "waiting"), other(3, "waiting"), other(4, "waiting")]);
    rest.start = opened(server.url, 31);
    rest.close = async () => ({ kind: "ok" });
    await turn();
    vi.advanceTimersByTime(5_000);
    await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1 && host.status().connection === "connected");
    expect(rest.calls.slice(2)).toEqual(["list:open", "list:waiting", "start"]);
    // 自分の id 31 が waiting の一覧だけに残る。次の試行で DELETE してから start する（DELETE の 404 は dmdata-rest が ok にする）。
    rest.list = listing([], [socketOf(31, subscription.appName, "waiting")]);
    rest.start = failed;
    server.sockets[0].terminate();
    await until(() => host.status().connection === "disconnected");
    await turn();
    vi.advanceTimersByTime(10_000);
    await until(() => rest.calls.length === 9);
    expect(rest.calls.slice(5)).toEqual(["list:open", "list:waiting", "delete:31", "start"]);
  });

  it("P3-DC3-T03 contractBoundary / AC05・AC06: start の 409 と WS の 4409 の入口ごとに lastFailure は capacity、WARN は 1 行で dmdataErrorFrame は無く、次の試行は 5 秒後に 1 回", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { WebSocket: Client } = await import("ws");
    // open の前の拒否: upgrade に HTTP 400 を返して切る server（空いた port を使うと、後の rawServer が同じ port を取って handshake が通りうる）。
    const refusing = createServer((socket) => { socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy()); }).listen(0, "127.0.0.1");
    await new Promise((done) => refusing.once("listening", done));
    cleanups.push(() => new Promise<void>((done) => refusing.close(() => done())));
    const refusingAddress = refusing.address();
    const nobody = refusingAddress == null || typeof refusingAddress === "string" ? 0 : refusingAddress.port;
    const fullError = text({ type: "error", error: "full", code: 4409 });
    const cases: { name: string; start?: () => Promise<SocketStartResult>; frames?: readonly Buffer[]; lastFailure: "capacity" | "network"; controlErrors: number; capacityLines: number; errorFrameLines: number }[] = [
      { name: "(a) start の 409", start: async () => ({ kind: "capacity" }), lastFailure: "capacity", controlErrors: 0, capacityLines: 1, errorFrameLines: 0 },
      { name: "(b) error.code の 4409", frames: [text({ type: "error", error: { message: "full", code: 4409 }, close: true })], lastFailure: "capacity", controlErrors: 1, capacityLines: 1, errorFrameLines: 0 },
      { name: "(c) top-level の code の 4409", frames: [fullError], lastFailure: "capacity", controlErrors: 1, capacityLines: 1, errorFrameLines: 0 },
      { name: "(d) close code 4409", frames: [close4409], lastFailure: "capacity", controlErrors: 0, capacityLines: 1, errorFrameLines: 0 },
      // (e1) の 2 件は 2 つ目の error frame が onFrame に届いたことを示す（controlFrame の emit は印に依らない）。
      { name: "(e1) 4409 の error frame 2 つ", frames: [fullError, text({ type: "error", error: { message: "full", code: 4409 } })], lastFailure: "capacity", controlErrors: 2, capacityLines: 1, errorFrameLines: 0 },
      { name: "(e2) 4409 の error frame と close frame", frames: [fullError, close4409], lastFailure: "capacity", controlErrors: 1, capacityLines: 1, errorFrameLines: 0 },
      { name: "4808 の error frame", frames: [text({ type: "error", error: "Closed by user.", code: 4808, close: true })], lastFailure: "network", controlErrors: 1, capacityLines: 0, errorFrameLines: 1 },
      { name: "open の前の拒否", start: opened(`ws://127.0.0.1:${nobody}/`, 91), lastFailure: "network", controlErrors: 0, capacityLines: 0, errorFrameLines: 0 },
    ];
    for (const item of cases) {
      const dirs = await directories();
      const observations: P2HostObservation[] = [];
      // (e2) は host の WS の close の code を記録する（server の側の WS は mock の class でないので入らない）。
      const emits = item.name.startsWith("(e2)") ? vi.spyOn(Client.prototype, "emit") : null;
      if (emits != null) cleanups.push(() => emits.mockRestore());
      rest.list = listing([]);
      rest.close = async () => ({ kind: "ok" });
      rest.start = item.start ?? opened(await rawServer(item.frames ?? []), 95);
      const host = await startDmdata(dirs, observations);
      const controlErrors = () => observations.filter((o) => o.kind === "controlFrame" && o.frameType === "error").length;
      await until(() => host.status().lastFailure === item.lastFailure && controlErrors() === item.controlErrors);
      if (emits != null) {
        await until(() => emits.mock.calls.some(([event]) => event === "close"));
        expect(emits.mock.calls.filter(([event]) => event === "close").map(([, code]) => code), item.name).toEqual([4409]);
      }
      rest.start = failed;
      const before = attempts();
      await turn();
      vi.advanceTimersByTime(4_999);
      await turn();
      expect(attempts(), item.name).toBe(before);
      vi.advanceTimersByTime(1);
      await until(() => attempts() === before + 1);
      for (let index = 0; index < 5; index += 1) await turn();
      expect([attempts(), controlErrors()], item.name).toEqual([before + 1, item.controlErrors]);
      await host.stop();
      emits?.mockRestore();
      const lines = await hostLines(dirs.diagnosticDirectory);
      const capacity = lines.filter((line) => line.reason === "dmdataConnectionCapacityExceeded");
      expect([capacity.length, lines.filter((line) => line.reason === "dmdataErrorFrame").length], item.name).toEqual([item.capacityLines, item.errorFrameLines]);
      for (const line of capacity) expectBare(line, "WARN");
    }
  });
});

// P3-DMDATA-NO-CONTRACT-002: 402 の後に契約の一覧を読み直して区分を絞る。既定の start は送った区分に eew.warning があれば 402（eew.warning の契約が無い dmdata）。
const nc2Start = (url: string, firstId = 61) => {
  let id = firstId;
  return async (): Promise<SocketStartResult> => rest.subscriptions.at(-1)?.classifications.includes("eew.warning") ? { kind: "noContract" } : { kind: "ok", id: id++, url, protocol: ["dmdata.v2"] };
};
async function nc2Host(contracts: NonNullable<P2HostConfig["contracts"]>) {
  const host = await startP2Host({ dmdata: subscription, contracts, ...await directories(), displayPort: 0, clock, observe: null });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  return host;
}
const nc2Sent = () => rest.subscriptions.map((item) => item.classifications);
const nc2Starts = () => rest.calls.filter((call) => call === "start").length;
const nc2Established = async (host: Awaited<ReturnType<typeof nc2Host>>, server: Awaited<ReturnType<typeof localServer>>, index: number, classifications: readonly string[]) => {
  await until(() => server.sockets.length === index + 1 && server.sockets[index].readyState === 1);
  server.sockets[index].send(JSON.stringify({ type: "start", socketId: host.status().socketId, classifications, time: startTime() }));
  await until(() => host.status().connection === "connected" && host.status().classifications != null);
};

// P3-NC2-T01 acceptance (P3-NC2-AC01・AC03)
it("P3-NC2-T01: start の 402 の後に同じ試行で契約の一覧を読み直し、契約のある区分で申し込み直す。絞った区分を覚え、繋ぎ直しでは読み直さない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  const asked: { apiKey: string; signal: boolean }[] = [];
  rest.list = listing([]);
  rest.start = nc2Start(server.url);
  rest.close = async () => ({ kind: "ok" });
  const host = await nc2Host(async (apiKey, signal) => { asked.push({ apiKey, signal: signal instanceof AbortSignal }); return { classifications: ["eew.forecast"] }; });
  expect(nc2Sent()).toEqual([["eew.forecast", "eew.warning"], ["eew.forecast"]]);
  expect(rest.subscriptions[0]).toBe(subscription);
  expect([noContractAttempts(), asked]).toEqual([2, [{ apiKey: subscription.apiKey, signal: true }]]);
  await nc2Established(host, server, 0, ["eew.forecast"]);
  expect(host.status().lastFailure).toBeNull();
  await lose(host.displayPort, server.sockets[0]);
  await noContractNextAttemptAfter(5_000);
  await until(() => server.sockets.length === 2);
  expect([nc2Sent().slice(2), asked.length]).toEqual([[["eew.forecast"]], 1]);
});

// P3-NC2-T02 contractBoundary (P3-NC2-AC01・AC02・AC05)
it("P3-NC2-T02: 絞れない読み直しは 1 回目の 402 を結果にし、402 でない失敗では読まず、起動の区分から絞り、読み直しの前と後に停止を確かめ、2 本目の 402 では読み直さない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  const fresh = () => { rest.calls.length = 0; rest.subscriptions.length = 0; rest.list = listing([]); rest.close = async () => ({ kind: "ok" }); };
  // (a)(b)(c) 0 件・一覧の失敗・送った列と同じ
  const answers: readonly (readonly [string, Readonly<{ classifications: readonly string[] }> | null])[] = [
    ["(a)", { classifications: [] }], ["(b)", null], ["(c)", { classifications: ["eew.forecast", "eew.warning"] }]];
  for (const [name, answer] of answers) {
    fresh();
    rest.start = nc2Start(server.url);
    let asked = 0;
    const host = await nc2Host(async () => { asked += 1; return answer; });
    expect([nc2Starts(), host.status().lastFailure, asked], name).toEqual([1, "noContract", 1]);
    await noContractNextAttemptAfter(5_000);
    await until(() => asked === 2);
    expect(nc2Sent(), name).toEqual([subscription.classifications, subscription.classifications]);
    await host.stop();
  }
  // (d) 402 でない失敗では読み直さない
  fresh();
  rest.start = async () => ({ kind: "failed", answered: true, retryAfterMs: null });
  let readD = 0;
  const hostD = await nc2Host(async () => { readD += 1; return { classifications: ["eew.forecast"] }; });
  expect([hostD.status().lastFailure, readD]).toEqual(["dmdata", 0]);
  await hostD.stop();
  // (e) 絞った後の 402 は起動の区分から絞る
  fresh();
  rest.start = nc2Start(server.url);
  let granted: readonly string[] = ["eew.forecast"];
  const hostE = await nc2Host(async () => ({ classifications: granted }));
  await nc2Established(hostE, server, 0, ["eew.forecast"]);
  await lose(hostE.displayPort, server.sockets[0]);
  granted = ["eew.warning"];
  rest.start = async () => rest.subscriptions.at(-1)?.classifications.includes("eew.forecast") ? { kind: "noContract" } : { kind: "ok", id: 71, url: server.url, protocol: ["dmdata.v2"] };
  await noContractNextAttemptAfter(5_000);
  await until(() => server.sockets.length === 2);
  expect(nc2Sent().slice(2)).toEqual([["eew.forecast"], ["eew.warning"]]);
  await hostE.stop();
  // (f) 読み直しを待った後の停止の確かめ
  fresh();
  rest.list = failed;
  let release: (answer: Readonly<{ classifications: readonly string[] }>) => void = () => {};
  let readF = 0;
  const hostF = await nc2Host(() => { readF += 1; return new Promise((done) => { release = done; }); });
  const socketsF = server.sockets.length;
  rest.list = listing([]);
  rest.start = nc2Start(server.url);
  await turn();
  vi.advanceTimersByTime(5_000);
  await until(() => readF === 1);
  const beforeF = [nc2Starts(), noContractAttempts()];
  const stoppedF = hostF.stop();
  release({ classifications: ["eew.forecast"] });
  await stoppedF;
  await pause(300);
  expect([nc2Starts(), noContractAttempts(), server.sockets.length]).toEqual([...beforeF, socketsF]);
  // (g) 読み直しの前の停止の確かめ: 次の試行の start の答えの 1 マイクロタスク後（startDmdataSocket の中の確かめの後、connect が続く前）に止める。この確かめを外すと contracts が 1 回呼ばれて落ちる
  fresh();
  rest.list = failed;
  let readG = 0;
  const hostG = await nc2Host(async () => { readG += 1; return { classifications: ["eew.forecast"] }; });
  const socketsG = server.sockets.length;
  let stoppedG: Promise<unknown> | null = null;
  rest.list = listing([]);
  rest.start = () => {
    const answer = Promise.resolve<SocketStartResult>({ kind: "noContract" });
    void answer.then(() => {}).then(() => { stoppedG = hostG.stop(); });
    return answer;
  };
  await turn();
  vi.advanceTimersByTime(5_000);
  await until(() => stoppedG != null);
  await stoppedG;
  await pause(300);
  expect([readG, nc2Starts(), server.sockets.length]).toEqual([0, 1, socketsG]);
  // (h) 2 本目も 402 なら読み直さない
  fresh();
  rest.start = async () => ({ kind: "noContract" });
  let readH = 0;
  const hostH = await nc2Host(async () => { readH += 1; return { classifications: ["eew.forecast"] }; });
  expect([readH, nc2Starts(), hostH.status().lastFailure]).toEqual([1, 2, "noContract"]);
  await noContractNextAttemptAfter(5_000);
  await until(() => nc2Starts() === 3);
  expect(nc2Sent()).toEqual([subscription.classifications, ["eew.forecast"], ["eew.forecast"]]);
});

// P3-NC2-T05 acceptance (P3-NC2-AC09)
it("P3-NC2-T05: dropCounts は確立ごとに前の確立の start から外れた区分を数え、前に渡した object を書き換えない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  let id = 81;
  rest.list = listing([]);
  rest.start = async () => ({ kind: "ok", id: id++, url: server.url, protocol: ["dmdata.v2"] });
  rest.close = async () => ({ kind: "ok" });
  const host = await nc2Host(async () => null);
  const both = ["eew.forecast", "eew.warning"], forecast = ["eew.forecast"];
  const seen: unknown[] = [];
  for (const [index, classifications] of [both, forecast, forecast, both, forecast].entries()) {
    await nc2Established(host, server, index, classifications);
    seen.push(host.status().dropCounts);
    await lose(host.displayPort, server.sockets[index]);
    await turn();
    vi.advanceTimersByTime(60_000);
  }
  expect(seen).toEqual([{}, { "eew.warning": 1 }, { "eew.warning": 1 }, { "eew.warning": 1 }, { "eew.warning": 2 }]);
});

// P3-CLI-START-STOP-001: CLI の終了の要求（stopRequest）が起動の途中の host を止める。
// P3-CSTOP-T01 acceptance (P3-CSTOP-AC01 (2)(6))
it("P3-CSTOP-T01: 最初の試行の一覧を待つ間に stopRequest を abort すると、一覧の答えの後に POST も WebSocket の open もせずに戻る", async () => {
  const server = await localServer();
  const answers: (() => void)[] = [];
  rest.list = (status) => new Promise((done) => { answers.push(() => { void listing([])(status).then(done); }); });
  rest.start = opened(server.url, 91);
  rest.close = async () => ({ kind: "ok" });
  const controller = new AbortController();
  const starting = startP2Host({ dmdata: subscription, stopRequest: controller.signal, ...await directories(), displayPort: 0, clock, observe: null });
  cleanups.push(() => starting.then((host) => host.stop()).then(() => {}, () => {}));
  await until(() => rest.calls.length === 2);
  controller.abort();
  for (const answer of answers) answer();
  await starting;
  await pause(300);
  expect([rest.calls, server.sockets.length]).toEqual([["list:open", "list:waiting"], 0]);
  // 一覧の答えの片方が 401: :370 の停止の確かめが 401 より先なので reject せず、認証の失敗の行も書かない（P3-CSTOP-D-AUTH=A）
  rest.calls.length = 0;
  const held: ((answer: SocketListResult) => void)[] = [];
  rest.list = () => new Promise((done) => { held.push(done); });
  const rejectedDirs = await directories();
  const rejecting = new AbortController();
  const startingR = startP2Host({ dmdata: subscription, stopRequest: rejecting.signal, ...rejectedDirs, displayPort: 0, clock, observe: null });
  cleanups.push(() => startingR.then((host) => host.stop()).then(() => {}, () => {}));
  await until(() => held.length === 2);
  rejecting.abort();
  held[0]({ kind: "authRejected" });
  held[1]({ kind: "ok", sockets: [], date: null });
  const outcome = await startingR.then((host) => host.stop().then((summary) => summary.code), (error: Error) => error.message);
  await pause(300);
  const rejections = (await hostLines(rejectedDirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataAuthRejected").length;
  expect([outcome, rejections, rest.calls, server.sockets.length]).toEqual([0, 0, ["list:open", "list:waiting"], 0]);
});

// P3-CSTOP-T02 acceptance (P3-CSTOP-AC01 (2)(5)・AC02 (1)(2))
it("P3-CSTOP-T02: host が SIGINT・SIGTERM を聞き始める前に abort した stopRequest でも止まり、一覧・POST・open・起動の辿りを始めず、停止の code は 0", async () => {
  const server = await localServer();
  const attach = vi.spyOn(RuntimeCompositionRoot.prototype, "attachRecovery");
  cleanups.push(() => attach.mockRestore());
  rest.list = listing([]);
  rest.start = opened(server.url, 91);
  rest.close = async () => ({ kind: "ok" });
  const controller = new AbortController();
  const dirs = await directories();
  // telegram.* を含めて起動の辿りの計画を作らせる（EEW だけの subscription では計画が null で、辿りの条件を確かめられない）。
  const starting = startP2Host({ dmdata: { ...subscription, classifications: ["telegram.earthquake", "eew.forecast"] }, stopRequest: controller.signal, ...dirs, displayPort: 0, clock, observe: null });
  controller.abort();
  const host = await starting;
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  await pause(300);
  expect([rest.calls, server.sockets.length, attach.mock.calls.length]).toEqual([[], 0, 0]);
  expect((await host.stop()).code).toBe(0);
});

// P3-ECF-T01 regression（P3-EEW-CONFIRM-001 の AC01、構造的欠陥台帳 195）
it("P3-ECF-T01: EEW の区分の無い start で繋がった dmdata の接続は、ping で保って 10 分を過ぎても U-E の normal を確認済みにしない", async () => {
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 71);
  rest.close = async () => ({ kind: "ok" });
  // 起動の区分は subscription（EEW の 2 つ）のまま。telegram.* を足すと起動の辿りが本物の一覧の REST へ出る（dmdata-rest の mock の外）。
  const observations: P2HostObservation[] = [];
  const host = await startDmdata(dirs, observations);
  await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
  server.sockets[0].send(JSON.stringify({ type: "start", socketId: 71, classifications: ["telegram.volcano"], time: startTime() }));
  // connected は WS の OPEN だけで立つので、start を受理したこと（status の区分）を待つ。
  await until(() => host.status().classifications?.join() === "telegram.volcano");
  // frame が 90 秒届かないと host が切るので、60 秒ごとに ping を送って 11 分進める。
  for (let ping = 1; ping <= 11; ping += 1) {
    skew.ms += 60_000;
    server.sockets[0].send(JSON.stringify({ type: "ping", pingId: `ecf-${ping}` }));
    await until(() => server.received.length === ping);
  }
  // 11 分進めた後の host の tick を待つ（tick の行は同じ tick の root.tick の直前に出るので、行が見えた時には root.tick も済んでいる）。
  const advanced = performance.now();
  await until(() => observations.some((o) => o.kind === "mailbox" && o.trigger === "tick" && o.monotonicMs > advanced));
  expect([server.sockets.length, server.sockets[0].readyState]).toEqual([1, 1]);
  expect((await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "connectionLivenessExpired")).toEqual([]);
  expect((await snapshot(host.displayPort)).current.eew.items[0].confirmation.state).toBe("unconfirmed");
});

// P3-ECF-T01（比べ）: EEW の区分の有る接続は 10 分で確認済みになり、eew.forecast を許された接続で捨てた VXSE43 では外れない（AC01 (1)・AC03 (viii)）
it("P3-ECF-T01 (比べ): EEW の区分で繋がった接続は 10 分後に U-E の normal が確認済み、その後に捨てた VXSE43 でも確認済みのまま", async () => {
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 72);
  rest.close = async () => ({ kind: "ok" });
  const observations: P2HostObservation[] = [];
  const host = await startDmdata(dirs, observations);
  await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
  server.sockets[0].send(JSON.stringify({ type: "start", socketId: 72, classifications: ["telegram.volcano", "eew.forecast", "eew.warning"], time: startTime() })); // P4-RCF-T01: 契約のほかの区分が混ざる形
  await until(() => host.status().classifications?.join() === "telegram.volcano,eew.forecast,eew.warning");
  // tick の行は同じ tick の root.tick の直前に同期で出るので、行が見えた時には root.tick も済んでいる。
  const ticked = async () => {
    const after = performance.now();
    await until(() => observations.some((o) => o.kind === "mailbox" && o.trigger === "tick" && o.monotonicMs > after));
  };
  for (let ping = 1; ping <= 11; ping += 1) {
    skew.ms += 60_000;
    server.sockets[0].send(JSON.stringify({ type: "ping", pingId: `ecf-${ping}` }));
    await until(() => server.received.length === ping);
  }
  await ticked();
  expect((await snapshot(host.displayPort)).current.eew.items[0].confirmation.state).toBe("confirmed");
  // VXSE43 は受けた frame の処理の中で同期に捨てる（T0 の印は出て、mailbox に入れた T1 の印は出ない）。
  server.sockets[0].send(dataFrame("VXSE43", vxse43));
  await until(() => observations.some((o) => o.kind === "marker" && o.point === "T0"));
  const dropped = observations.find((o) => o.kind === "marker" && o.point === "T0");
  const droppedId = dropped?.kind === "marker" && "inputId" in dropped ? dropped.inputId : null;
  expect(droppedId).not.toBeNull();
  await ticked();
  expect(observations.some((o) => o.kind === "marker" && o.point === "T1" && "inputId" in o && o.inputId === droppedId)).toBe(false);
  expect([server.sockets.length, server.sockets[0].readyState]).toEqual([1, 1]);
  expect((await snapshot(host.displayPort)).current.eew.items[0].confirmation.state).toBe("confirmed");
});

// P4-RCF-T01 regression（P4-RCF-AC01、見直しの候補 P5-43）: 設定も start の区分も緊急地震速報（警報）だけの契約でも、10 分後に確認済みになる。
it("P4-RCF-T01: 緊急地震速報（警報）だけの契約でも、繋がって 10 分後に U-E の normal が確認済み", async () => {
  const server = await localServer();
  rest.list = listing([]);
  rest.start = opened(server.url, 74);
  rest.close = async () => ({ kind: "ok" });
  const observations: P2HostObservation[] = [];
  const host = await startP2Host({ dmdata: { ...subscription, classifications: ["eew.warning"] }, ...await directories(), displayPort: 0, clock, observe: (o) => { observations.push(o); } });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
  server.sockets[0].send(JSON.stringify({ type: "start", socketId: 74, classifications: ["eew.warning"], time: startTime() }));
  await until(() => host.status().classifications?.join() === "eew.warning");
  for (let ping = 1; ping <= 11; ping += 1) {
    skew.ms += 60_000;
    server.sockets[0].send(JSON.stringify({ type: "ping", pingId: `rcf-${ping}` }));
    await until(() => server.received.length === ping);
  }
  const advanced = performance.now();
  await until(() => observations.some((o) => o.kind === "mailbox" && o.trigger === "tick" && o.monotonicMs > advanced));
  expect((await snapshot(host.displayPort)).current.eew.items[0].confirmation.state).toBe("confirmed");
});

// P3-EW43-T17（AC07 (1)・(4)）: eew.forecast を許された接続では host が VXSE43 を U-E に渡さないので、配送の数は P3-EEW-WARNING43-001 の前と後で同じ。
it("P3-EW43-T17 contractBoundary / P3-EW43-AC07: with eew.forecast in the start frame 77_01_01, 37_01_01 and 77_01_04 leave 2, 2 and 4 deliveries", async () => {
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 73);
  rest.close = async () => ({ kind: "ok" });
  const observations: P2HostObservation[] = [];
  const host = await startDmdata(dirs, observations);
  await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
  server.sockets[0].send(JSON.stringify({ type: "start", socketId: 73, classifications: ["eew.forecast", "eew.warning"], time: startTime() }));
  await until(() => host.status().classifications?.join() === "eew.forecast,eew.warning");
  server.sockets[0].send(dataFrame("VXSE45", readFileSync("test/fixtures/77_01_01_240613_VXSE45.xml", "utf8")));
  await until(() => deliveries.delivered === 2);
  // VXSE43 は受けた frame の処理の中で同期に捨てる（T0 の印は出て、mailbox に入れた T1 の印は出ない）。
  server.sockets[0].send(dataFrame("VXSE43", vxse43));
  await until(() => observations.filter((o) => o.kind === "marker" && o.point === "T0").length === 2);
  const afterWarning = deliveries.delivered;
  server.sockets[0].send(dataFrame("VXSE45", readFileSync("test/fixtures/77_01_04_240613_VXSE45.xml", "utf8")));
  await until(() => deliveries.delivered >= 4);
  const dropped = observations.filter((o) => o.kind === "marker" && o.point === "T0")[1];
  const forwarded = observations.some((o) => o.kind === "marker" && o.point === "T1" && "inputId" in o && "inputId" in dropped && o.inputId === dropped.inputId);
  expect([afterWarning, forwarded, deliveries.delivered]).toEqual([2, false, 4]);
});

describe("P4-CLOCK-MUTE-001 host が dmdata の時刻を渡す（P4-CM-T02 acceptance / AC01）", () => {
  const HOUR = 3_600_000;
  // 渡った時刻と、その時までの REST の呼び出し。時計はどの場面も 1 時間遅れ（時計の確かめは合わない）。
  type Passed = { askedMs: number; receivedMs: number; serverMs: number; calls: string[] };
  async function begin(source: { wsUrl: string } | { dmdata: DmdataSubscription }, extra: Partial<Pick<P2HostConfig, "onDmdataTime" | "notificationGate" | "contracts">> = {}, onPassed = () => {}) {
    k9.skew = -HOUR;
    const passed: Passed[] = [];
    const host = await startP2Host({ ...source, ...await directories(), displayPort: 0, clock: k9Clock, observe: null,
      onDmdataTime: (asked, received, serverMs) => { passed.push({ askedMs: asked.monotonicMs - K9_M0, receivedMs: received.monotonicMs - K9_M0, serverMs, calls: [...rest.calls] }); onPassed(); }, ...extra });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return { host, passed };
  }
  const dated = async (): Promise<SocketListResult> => ({ kind: "ok", sockets: [], date: new Date(k9True()).toUTCString() });
  const startFrame = () => JSON.stringify({ type: "start", socketId: 71, classifications: ["eew.forecast"], time: new Date(k9True()).toISOString() });

  it("P4-CM-T02 open の一覧の Date が接続の申し込みの前に 1 回、受信の開始の知らせの time がもう 1 回、要求の直前の読みと渡る", async () => {
    const server = await localServer();
    // open の答えに 10 秒、申し込みに 7 秒かかる。waiting の一覧は、open の時刻が渡るまで答えない。
    let openPassed = () => {};
    const waiting = new Promise<void>((done) => { openPassed = done; });
    rest.list = async (status) => {
      if (status === "waiting") { await waiting; return { kind: "ok", sockets: [], date: null }; }
      await turn();
      k9.advanced = 10_000;
      return dated();
    };
    rest.start = async () => { await turn(); k9.advanced = 17_000; return opened(server.url, 71)(); };
    rest.close = async () => ({ kind: "ok" });
    const { passed } = await begin({ dmdata: subscription }, {}, () => openPassed());
    expect(passed).toEqual([{ askedMs: 0, receivedMs: 10_000, serverMs: K9_WB + 10_000, calls: ["list:open", "list:waiting"] }]);
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(startFrame());
    await until(() => passed.length === 2);
    expect(passed[1]).toMatchObject({ askedMs: 10_000, receivedMs: 17_000, serverMs: K9_WB + 17_000 });
  });

  it("P4-CM-T02 上限で断られた試み、waiting の一覧だけが失敗した試み、402 の後に取り直した一覧でも渡る", async () => {
    rest.list = dated;
    expect((await begin({ dmdata: { ...subscription, connectionLimit: 0 } })).passed).toHaveLength(1);
    rest.list = (status) => status === "open" ? dated() : failed();
    expect((await begin({ dmdata: subscription })).passed).toHaveLength(1);
    const server = await localServer();
    rest.list = dated;
    rest.start = nc2Start(server.url);
    rest.close = async () => ({ kind: "ok" });
    expect((await begin({ dmdata: subscription }, { contracts: async () => ({ classifications: ["eew.forecast"] }) })).passed).toHaveLength(2);
  });

  it("P4-CM-T02 Date の無い・暦に無い日の答えと open の一覧の失敗では渡らず、受信の開始の知らせか 15 秒の時計の確かめの答えで渡る。{ wsUrl } の起動では渡らない", async () => {
    const server = await localServer();
    rest.list = listing([]);
    rest.start = opened(server.url, 71);
    rest.close = async () => ({ kind: "ok" });
    const connected = await begin({ dmdata: subscription });
    await until(() => server.sockets.length === 1);
    expect(connected.passed).toEqual([]);
    server.sockets[0].send(startFrame());
    await until(() => connected.passed.length === 1);
    await connected.host.stop();

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    for (const open of [async (): Promise<SocketListResult> => ({ kind: "ok", sockets: [], date: "Mon, 30 Feb 2026 03:00:00 GMT" }), failed]) {
      k9.advanced = 0;
      rest.list = (status) => status === "open" ? open() : failed();
      const offline = await begin({ dmdata: subscription });
      expect(offline.passed).toEqual([]);
      rest.list = async (status) => { k9.advanced += 3_000; return status === "open" ? dated() : failed(); };
      k9.advanced = 15_000;
      vi.advanceTimersByTime(1_000);
      await until(() => offline.passed.length === 1);
      expect(offline.passed[0]).toMatchObject({ askedMs: 15_000, receivedMs: 18_000, serverMs: K9_WB + 18_000 });
      await offline.host.stop();
    }
    vi.useRealTimers();

    const replay = await localServer();
    const direct = await begin({ wsUrl: replay.url });
    await until(() => replay.sockets.length === 1);
    replay.sockets[0].send(startFrame());
    await until(() => direct.host.status().classifications != null);
    expect(direct.passed).toEqual([]);
  });

  it("P4-CM-T02 1 時間遅れの時計で起動しても、10 分前に終わったミュートは津波警報の通知と音を止めない", async () => {
    k9.skew = -HOUR;
    const settings = notificationSettingsFrom({ mute: { until: k9Clock().wallTimeMs + 50 * 60_000, dmdataUntil: k9True() - 10 * 60_000, rules: [] } }, k9Clock);
    const server = await localServer();
    rest.list = dated;
    rest.start = opened(server.url, 71);
    rest.close = async () => ({ kind: "ok" });
    await begin({ dmdata: subscription }, { notificationGate: createNotificationGate(settings, k9Clock),
      onDmdataTime: (asked, received, serverMs) => { receiveDmdataTime(settings, asked, received, serverMs); } });
    // 通知の選択は時計の進みで動くので、試験の時計を実時間で進める。
    const running = setInterval(() => { k9.advanced += 100; }, 100);
    cleanups.push(() => clearInterval(running));
    await until(() => server.sockets.length === 1);
    server.sockets[0].send(dataFrame("VTSE41", text("synthetic_VTSE41_e01_311warning")));
    await until(() => deliveries.delivered === 2);
    await pause(300);
    expect([...deliveries.channels].sort()).toEqual(["desktop", "sound"]);
  });
});

// P4-TOUT-T03 acceptance (P4-TOUT-AC09 (1)): 診断が書ける起動でも、停止の時に接続を閉じられなければ端末の出力の口へ 1 回知らせる。
it.each([["failed", 1], ["ok", 0]] as const)("P4-TOUT-T03: 停止の時の閉じる要求の答えが %s なら、端末の出力の口への知らせは %i 回", async (answer, expected) => {
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 97);
  rest.close = answer === "ok" ? async () => ({ kind: "ok" }) : failed;
  const { output } = harness();
  cleanups.push(() => output.close());
  let told = 0;
  const host = await startP2Host({ dmdata: subscription, ...dirs, displayPort: null, clock, observe: null, terminal: { ...output.sink, socketCloseFailed() { told += 1; } } });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  await until(() => server.sockets.length === 1);
  await host.stop();
  await host.flushDiagnostics();
  expect(deletes()).toEqual(["delete:97"]);
  expect([told, (await hostLines(dirs.diagnosticDirectory)).filter((line) => line.reason === "dmdataSocketCloseFailed").length]).toEqual([expected, expected]);
});

// P4-CN-T04 acceptance (P4-CN-AC01): 本物の host の状態を端末の出力が読む経路で、繋ぎ直しの 401 から retry で戻るまで。
it("P4-CN-T04: 繋ぎ直しで断られると端末に 1 行出て次の試みは無く、retry でまた断られても増えず、繋がると戻った帯が出る", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const server = await localServer();
  const dirs = await directories();
  rest.list = listing([]);
  rest.start = opened(server.url, 98);
  rest.close = async () => ({ kind: "ok" });
  const { output, lines } = harness();
  cleanups.push(() => output.close());
  const host = await startP2Host({ dmdata: subscription, ...dirs, displayPort: 0, clock, observe: null, terminal: output.sink });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  output.attach(host);
  const refusals = () => lines.filter((line) => line.includes("API キーを受け付けなかったため、受信を止めています")).length;
  const start = () => { server.sockets.at(-1)!.send(JSON.stringify({ type: "start", socketId: 98, classifications: subscription.classifications, time: startTime() })); };
  await until(() => server.sockets.length === 1 && server.sockets[0].readyState === 1);
  start();
  await until(() => host.status().classifications != null);
  rest.list = async () => ({ kind: "authRejected" });
  await lose(host.displayPort, server.sockets[0]);
  await until(() => lines.some((line) => line.includes("自動で繋ぎ直しています")));
  expect(refusals()).toBe(0);
  vi.advanceTimersByTime(5_000);
  await until(() => refusals() === 1);
  const calls = rest.calls.length;
  vi.advanceTimersByTime(600_000);
  await turn();
  expect(rest.calls).toHaveLength(calls);
  expect(host.reconnect()).toBe("started");
  await until(() => rest.calls.length > calls);
  await pause(1_200);
  expect([refusals(), host.status().lastFailure]).toEqual([1, "authRejected"]);
  rest.list = listing([]);
  expect(host.reconnect()).toBe("started");
  await until(() => server.sockets.length === 2 && server.sockets[1].readyState === 1);
  start();
  await until(() => lines.some((line) => line.includes("回線が戻りました")));
  expect(refusals()).toBe(1);
});

// P4-SN-T04 acceptance (P4-SN-AC01): 本物の host が画面へ送る値。publishWire に渡す所で読む（http-sse が公開をまとめる前）。
describe("P4-STATUS-NOTICES-001 the host values on the new wire", () => {
  // displayPort が null の起動は root を作るまで同期なので、保存を読み戻した最初の公開から読める。
  async function watched(source: { wsUrl: string } | { dmdata: DmdataSubscription }, at = clock) {
    const dirs = await directories();
    const starting = startP2Host({ ...source, ...dirs, displayPort: null, clock: at, observe: null });
    const display = roots.options?.display, seen: DisplayWireSnapshot[] = [];
    if (display == null) throw new Error("no display option");
    const publish = display.publishWire;
    Object.assign(display, { publishWire: (...args: Parameters<NonNullable<typeof publish>>) => { seen.push(args[0]); publish?.(...args); } });
    const host = await starting;
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    return { host, seen, last: () => seen[seen.length - 1], firstLoss: () => seen.find((item) => item.connection.state === "reconnecting")?.host };
  }
  const EMPTY = { failure: null, lostFrameAt: null, faults: [], clock: "unverified" }; // clock: 開始の知らせの前なので、まだ 1 度も確かめていない（P4-ECM-AC05 (1)）

  it("P4-SN-T04 (a): the first published value is empty, and the first loss already carries network or, for a 4409 before the start frame, capacity", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rest.list = listing([]);
    rest.close = async () => ({ kind: "ok" });
    rest.start = failed;
    const offline = await watched({ dmdata: subscription });
    expect([offline.seen[0].host, offline.firstLoss()]).toEqual([EMPTY, { ...EMPTY, failure: "network" }]);
    await offline.host.stop();
    const server = await localServer();
    rest.start = opened(server.url, 99);
    const full = await watched({ dmdata: subscription });
    await until(() => server.sockets.length === 1);
    server.sockets[0].close(4409);
    await until(() => full.firstLoss() != null);
    expect(full.firstLoss()).toEqual({ ...EMPTY, failure: "capacity" });
  });

  it("P4-SN-T04 (b)(c): the loss keeps the time of the ping after the last input, and a refused reconnect publishes authRejected without any input", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await localServer();
    rest.list = listing([]);
    rest.close = async () => ({ kind: "ok" });
    rest.start = opened(server.url, 100);
    const { host, last } = await watched({ dmdata: subscription });
    await until(() => server.sockets.length === 1);
    const [ws] = server.sockets;
    ws.send(JSON.stringify({ type: "start", socketId: 100, classifications: subscription.classifications, time: startTime() }));
    ws.send(junk());
    await until(() => last().connection.lastInputAt != null);
    skew.ms += 5_000;
    const pinged = clock().wallTimeMs;
    ws.send(JSON.stringify({ type: "ping", pingId: "p" }));
    await until(() => server.received.length === 1);
    skew.ms += 20_000;
    ws.terminate();
    await until(() => last().connection.state === "reconnecting");
    const lost = last();
    expect(lost.connection.lastInputAt).toBeLessThan(pinged);
    expect(lost.host.lostFrameAt).toBeGreaterThanOrEqual(pinged);
    expect(lost.host.lostFrameAt).toBeLessThan(pinged + 20_000);
    rest.list = async () => ({ kind: "authRejected" });
    skew.ms += 20_000;
    vi.advanceTimersByTime(5_000);
    await until(() => host.status().lastFailure === "authRejected" && last().host.failure === "authRejected");
    expect([last().host, last().connection]).toEqual([{ ...lost.host, failure: "authRejected" }, lost.connection]);
  });

  it("P4-SN-T04 (d): a stopped place enters the faults, an unanswered one enters after its notice and leaves when it responds", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await until(() => owners.live.size === 0);
    owners.workerData.length = 0;
    const server = await localServer();
    const { last } = await watched({ wsUrl: server.url });
    const tick = (ms: number) => { skew.ms += ms; vi.advanceTimersByTime(1_000); };
    const seismic = [...owners.live][owners.workerData.findIndex((data) => typeof data === "object" && data != null && "place" in data && data.place === "seismic")];
    if (!(seismic instanceof EventEmitter)) throw new Error("no seismic owner");
    seismic.emit("error", new Error("seismic owner failed"));
    tick(1_000);
    const stopped = { place: "seismic", kind: "stopped" };
    expect(last().host.faults).toEqual([stopped]);
    owners.hold = true;
    tick(1_000);
    tick(5_000);
    for (let second = 0; second < 13; second++) tick(1_000);
    expect(last().host.faults).toEqual([stopped]);
    for (let second = 0; second < 4; second++) tick(1_000);
    expect(last().host.faults).toEqual([{ place: "urgent", kind: "unresponsive" }, stopped, { place: "weatherCurrent", kind: "unresponsive" }, { place: "deferred", kind: "unresponsive" }]);
    await until(() => owners.held.length === 3);
    owners.hold = false;
    for (const deliver of owners.held.splice(0)) deliver();
    tick(1_000);
    tick(1_000);
    expect(last().host.faults).toEqual([stopped]);
  });

  // P4-RGN-T04 acceptance (P4-RGN-AC04 (3)): 設定した地域の番号は、最初に公開する値から載る。
  it("P4-RGN-T04: the home codes given at start are on the first published value", async () => {
    const source = { wsUrl: (await localServer()).url, tsunamiBlink: false as const, home: { pref: "14", city: "1420100", weather: "1420100", eew: "360", tsunami: ["312", "330"] } };
    expect((await watched(source)).seen[0].host).toEqual({ ...EMPTY, home: source.home, tsunamiBlink: false }); // tsunamiBlink は P4-TSL-T06
  });

  // P4-DSC-T02 contractBoundary (P4-DSC-AC02 (1)(2)): 起動に渡した表示スケールは、最初に公開する値から載る。
  it("P4-DSC-T02: the display scale given at start is on the first published value", async () => {
    const source = { wsUrl: (await localServer()).url, scale: 80 };
    expect((await watched(source)).seen[0].host).toEqual({ ...EMPTY, scale: 80 });
  });

  // P4-ECM-T01 acceptance (P4-ECM-AC01・AC02): 手元の時計を確かめ終えていない間だけ、画面へ送る値に clock が在る。
  it("P4-ECM-T01: clock is there from the first published value until a check matches, even after the 30 s deadline, and is back after a reconnect that does not match", async () => {
    const server = await localServer();
    rest.start = opened(server.url, 71);
    rest.close = async () => ({ kind: "ok" });
    rest.list = async () => ({ kind: "ok", sockets: [], date: new Date(k9True()).toUTCString() });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    k9.skew = -3_600_000;
    const { seen, last } = await watched({ dmdata: subscription }, k9Clock);
    const start = (index: number, off = 0) => server.sockets[index].send(JSON.stringify({ type: "start", socketId: 71, classifications: subscription.classifications, time: new Date(k9True() + off).toISOString() }));
    // 時計を進めてから生存確認を 1 つ受けさせる（無いと、90 秒の無受信として host が切る）
    const tickAt = async (advancedMs: number) => {
      k9.advanced = advancedMs;
      const answered = server.received.length;
      server.sockets[server.sockets.length - 1].send(JSON.stringify({ type: "ping", pingId: "p" }));
      await until(() => server.received.length > answered);
      vi.advanceTimersByTime(1_000);
      await pause(150);
    };
    await until(() => server.sockets.length === 1);
    start(0);
    for (const at of [15_000, 31_000]) await tickAt(at);
    expect([seen[0].host.clock, last().host.clock]).toEqual(["unverified", "unverified"]);
    // 30 秒の締切の後に時計が直り、10 分ごとの問い合わせで合う。電文は 1 通も送らない
    k9.skew = 0;
    for (const at of [630_000, 631_000]) await tickAt(at);
    expect(last().host).not.toHaveProperty("clock");
    server.sockets[0].terminate();
    await until(() => last().connection.state === "reconnecting");
    expect(last().host).not.toHaveProperty("clock");
    vi.advanceTimersByTime(5_000);
    await until(() => server.sockets.length === 2);
    start(1, 3_600_000);
    await tickAt(632_000);
    expect([last().connection.state, last().host.clock]).toEqual(["connected", "unverified"]);
  });
});
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";

// P4-SET-T03 acceptance (P4-SET-AC03・AC01 (5)(6)): 本物の host・表示の server・保存の関数。設定の file は一時 directory。
describe("P4-SETTINGS-REGION-001 a saved setting reaches the screen without a restart", () => {
  type Pressed = readonly [status: number, body: unknown];
  const post = (port: number, key: string, value: unknown) => new Promise<Pressed>((done, reject) => {
    const sent = request({ host: "127.0.0.1", port, path: "/api/display/settings", method: "POST", agent: false, headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" } }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; }).on("end", () => done([response.statusCode ?? 0, JSON.parse(text)]));
    });
    sent.on("error", reject).end(JSON.stringify({ key, value }));
  });
  const SAVED: Pressed = [200, { result: "saved" }];
  async function pressing(displayPort: number, wsUrl?: string) {
    const dirs = await directories(), url = wsUrl ?? (await localServer()).url, home = join(dirs.stateDirectory, "..", "xdg"), file = join(home, "fleq-next", "config.json");
    vi.stubEnv("XDG_CONFIG_HOME", home);
    const saves = createSaveQueue(), asked: unknown[] = [];
    // 列に残った保存が、環境を戻した後に本物の設定へ書かないよう、先に待つ。
    cleanups.push(async () => { await saves.idle(); vi.unstubAllEnvs(); });
    const starting = startP2Host({ wsUrl: url, ...dirs, displayPort, clock, observe: null, saveSetting: (key, value) => { asked.push(value); return saveScreenSetting(saves, key, value); } });
    cleanups.push(() => starting.then((host) => host.stop()).then(() => {}, () => {}));
    // 待たせない公開だけを数える（1 秒ごとの処理の、中身が同じ作り直しは入らない）。
    const watch = () => {
      const display = roots.options?.display, seen: DisplayWireSnapshot["host"][] = [];
      if (display == null) throw new Error("no display option");
      const publish = display.publishWire;
      Object.assign(display, { publishWire: (...args: Parameters<NonNullable<typeof publish>>) => { if (args[1]) seen.push(args[0].host); publish?.(...args); } });
      return seen;
    };
    return { starting, saves, asked, watch, file, read: async (): Promise<unknown> => JSON.parse(await fileSystem.readFile(file, "utf8")) };
  }

  it("P4-SET-T03: each save publishes the new value at once, in order, and a failed one publishes nothing", async () => {
    const { starting, saves, asked, watch, file, read } = await pressing(0), host = await starting, port = host.displayPort!, seen = watch();
    const values = () => seen.splice(0).map(({ tsunamiBlink, scale }) => [tsunamiBlink, scale]);
    // どちらか 1 つだけを往復で替える。同じ値の保存でも 1 回公開する。
    for (const [key, value] of [["tsunamiBlink", false], ["tsunamiBlink", true], ["displayScale", 80], ["displayScale", 100], ["displayScale", 100]] as const) expect(await post(port, key, value)).toEqual(SAVED);
    expect(values()).toEqual([[false, undefined], [undefined, undefined], [undefined, 80], [undefined, 100], [undefined, 100]]);
    // 80% の保存の途中に 100% を受ける。
    const hold = () => { let release = () => {}; void saves.add(() => new Promise<void>((done) => { release = done; })); cleanups.push(() => release()); return () => release(); };
    let release = hold();
    const first = post(port, "displayScale", 80);
    await until(() => asked.length === 6);
    const second = post(port, "displayScale", 100);
    await until(() => asked.length === 7);
    expect(values()).toEqual([]);
    release();
    expect([await first, await second]).toEqual([SAVED, SAVED]);
    expect([values(), await read()]).toEqual([[[undefined, 80], [undefined, 100]], { tsunamiBlink: true, displayScale: 100 }]);
    // 保存を待つ間に表示を閉じても、保存は続き、開き直した後の最初の値は替えた後の値。
    release = hold();
    const cut = post(port, "displayScale", 70).catch(() => "cut");
    await until(() => asked.length === 8);
    expect(await host.closeDisplay()).toBe("closed");
    release();
    expect(await cut).toBe("cut");
    await until(() => seen.length === 1);
    const reopened = await host.openDisplay(0);
    if (reopened.kind !== "opened") throw new Error(reopened.kind);
    const shown = await new Promise<string>((done, reject) => {
      const stream = get({ host: "127.0.0.1", port: reopened.port, path: "/api/display/wire/events", agent: false }, (response) => {
        let text = "";
        response.setEncoding("utf8").on("error", () => {}).on("data", (chunk: string) => { text += chunk; if (text.includes("\n\n")) { stream.destroy(); done(text); } });
      }).on("error", reject);
    });
    expect(JSON.parse(shown.split("data: ")[1]).host.scale).toBe(70);
    // 保存の失敗では、file も公開も替わらない。
    seen.splice(0);
    await fileSystem.writeFile(file, "{");
    expect(await post(reopened.port, "displayScale", 50)).toEqual([500, { reason: "saveFailed" }]);
    expect(await post(reopened.port, "apiKey", "k")).toEqual([400, { reason: "invalidSetting" }]);
    expect([values(), await fileSystem.readFile(file, "utf8")]).toEqual([[], "{"]);
    // 失敗した 50 は、次の公開にも出ない。止める途中に終わった保存は、file に残り、200 を返し、公開には出ない。
    await fileSystem.writeFile(file, "{}");
    expect(await post(reopened.port, "tsunamiBlink", false)).toEqual(SAVED);
    expect(values()).toEqual([[false, 70]]);
    release = hold();
    const late = post(reopened.port, "displayScale", 60), before = asked.length;
    await until(() => asked.length === before + 1);
    owners.hold = true;
    const stopped = host.stop();
    release();
    expect(await late).toEqual(SAVED);
    owners.hold = false; for (const deliver of owners.held.splice(0)) deliver();
    await stopped;
    expect([values().filter(([, scale]) => scale !== 70), await read()]).toEqual([[], { tsunamiBlink: false, displayScale: 60 }]);
  });

  it("P4-SET-T01: a press while the host is starting or stopping is refused with 503 before anything is saved", async () => {
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => probe.close(done));
    const release = () => { owners.hold = false; for (const deliver of owners.held.splice(0)) deliver(); };
    owners.hold = true;
    const { starting, asked } = await pressing(port);
    await until(() => owners.held.length > 0);
    expect(await post(port, "displayScale", 80)).toEqual([503, { reason: "unavailable" }]);
    release();
    const host = await starting;
    owners.hold = true;
    const stopped = host.stop();
    expect(await post(port, "displayScale", 80)).toEqual([503, { reason: "unavailable" }]);
    release();
    await stopped;
    expect(asked).toEqual([]);
  });

  it("P4-SET-T01: a press while the first connection is still being tried is refused, so a failed start leaves no change", async () => {
    const waiting: Socket[] = [], silent = createServer((socket) => { waiting.push(socket); socket.on("error", () => {}); });
    await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
    cleanups.push(() => new Promise<void>((done) => { for (const socket of waiting) socket.destroy(); silent.close(() => done()); }));
    const port = await freePort(), { starting, asked } = await pressing(port, `ws://127.0.0.1:${(silent.address() as AddressInfo).port}/`);
    await until(() => waiting.length === 1);
    expect(await post(port, "displayScale", 80)).toEqual([503, { reason: "unavailable" }]);
    waiting[0].destroy();
    await expect(starting).rejects.toThrow("WebSocket connection failed");
    expect(asked).toEqual([]);
  });
});
import { request } from "node:http";
import { createSaveQueue, saveScreenSetting } from "../../src/cli/settings";
