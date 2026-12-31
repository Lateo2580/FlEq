import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import type { IncomingMessage } from "node:http";
import { Agent } from "node:http";
import { connect } from "node:net"; import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import type { DisplaySnapshot, DisplayWorkerView } from "../../contracts/p2-snapshot-sse.types";
import type { WeatherTimeseriesSubject } from "../../contracts/p2-weather-timeseries-unit.types";
import { acceptedHosts, startDisplayServer } from "../../src/http-sse/http-sse";
import { toWeatherTimeseriesView } from "../../src/units/weather-timeseries/weather-timeseries-unit";
import { projectSnapshot } from "../../src/view-projector/view-projector";
import { allSubjects, atTime, decode, eewReport, projected, projectionInput, received, startup, step } from "./projection-fixture";
import type { Step } from "./projection-fixture";

const at = 1780650000000;
const clock = { wallTimeMs: at, monotonicMs: 1 };
const healthy: DisplayWorkerView = { state: "healthy", lastProgressAtMonotonicMs: 1, lastResponseAtMonotonicMs: 1 };
let started: Step;
beforeAll(async () => { started = await startup(clock); largeSnapshot = await buildLarge(); });
const servers: Awaited<ReturnType<typeof startDisplayServer>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) await server.close();
});

async function serve() {
  const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy });
  servers.push(server);
  return server;
}

// A legal (<= 1 MiB, all full) snapshot of about 1 MB: one U-F series with a long area name.
let largeSnapshot: DisplaySnapshot | null = null;
function large(sequence: number): DisplaySnapshot {
  if (largeSnapshot == null) throw new Error("built in beforeAll");
  return { ...largeSnapshot, sequence };
}
async function buildLarge(): Promise<DisplaySnapshot> {
  const base = (await step(started.state, received("run", decode("81_02_01_260605_VPWP50_high_severity", "VPWP50"), clock))).state;
  const subject = base.units["U-F"].subjects[0];
  const strings = [...subject.strings];
  strings[subject.areas[0].code] = "x".repeat(1_000_000);
  const series: WeatherTimeseriesSubject = { ...subject, strings };
  const units = { ...base.units, "U-F": { ...base.units["U-F"], subjects: [series] } };
  const state = { ...base, units, views: { ...base.views,
    "U-F": { ...toWeatherTimeseriesView(units["U-F"]), contentRevision: "1" } } };
  const result = projected(projectSnapshot(projectionInput({ state, outcomes: [], displayChanges: allSubjects(state) }, at), null));
  expect(result.snapshot.current.weatherTimeseries.delivery).toBe("full");
  return result.snapshot;
}

type Stream = { response: IncomingMessage; frames: string[] };

function open(port: number, paused = false): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const request = get({ host: "127.0.0.1", port, path: "/events", agent: false }, (response) => {
      const stream: Stream = { response, frames: [] };
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) { stream.frames.push(buffer.slice(0, end)); buffer = buffer.slice(end + 2); }
      });
      response.on("error", () => {});
      if (paused) response.pause();
      resolve(stream);
    });
    request.on("error", reject);
  });
}

// A reading SSE client that discards frames (no parsing work on the measured event loop).
function sink(port: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path: "/events", agent: false }, (response) => {
      response.on("error", () => {});
      response.resume();
      resolve(response);
    }).on("error", reject);
  });
}

function fetchText(port: number, path: string, agent: Agent | false = false): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path, agent }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    }).on("error", reject);
  });
}

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = performance.now();
  while (!condition()) {
    if (performance.now() - start > timeoutMs) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const sequences = (stream: Stream) => stream.frames.filter((frame) => frame.startsWith("event: snapshot"))
  .map((frame) => (JSON.parse(frame.split("\n")[2].slice("data: ".length)) as DisplaySnapshot).sequence);

describe("P2-A8-T02 contractBoundary (AC03/AC14)", () => {
  it("P2-A8-T02: loopback only, 8 clients then 503, each gets the latest snapshot as JSON-framed SSE", async () => {
    // The runtime guard backs the type: a non-loopback host is refused before listening.
    // @ts-expect-error host is typed loopback-only
    await expect(startDisplayServer({ host: "0.0.0.0", port: 0, worker: healthy })).rejects.toThrow(RangeError);
    const server = await serve();
    expect(server.server.address()).toMatchObject({ address: "127.0.0.1" });
    const injected = "s\n\nevent: injected\r\ndata: {}";
    const snapshot = projected(projectSnapshot(projectionInput(started, at, { streamId: injected }), null)).snapshot;
    server.publish(snapshot);
    const clients = await Promise.all(Array.from({ length: 8 }, () => open(server.port)));
    await until(() => clients.every((client) => client.frames.length === 1));
    const ninth = await fetchText(server.port, "/events");
    expect(ninth).toEqual({ status: 503, body: JSON.stringify({ reason: "clientLimit" }) });
    for (const client of clients) {
      const lines = client.frames[0].split("\n");
      expect(lines).toHaveLength(3);
      expect(lines.slice(0, 2)).toEqual(["event: snapshot", "id: 1"]);
      expect(JSON.parse(lines[2].slice("data: ".length))).toEqual(snapshot);
    }
  });

  it("P2-A8-T02: after write() returns false only the newest waiting snapshot follows drain; written bytes are intact", async () => {
    const server = await serve();
    const client = await open(server.port, true);
    const [a, b, c, d] = [1, 2, 3, 4].map(large);
    server.publish(a);
    server.publish(b);
    server.publish(c);
    server.publish(d);
    client.response.resume();
    await until(() => client.frames.length === 2);
    expect(sequences(client)).toEqual([1, 4]);
    expect(JSON.parse(client.frames[0].split("\n")[2].slice("data: ".length))).toEqual(a);
  });

  it("P2-A8-T02: a client that never drains is closed 5000 ms after its last false write; later events do not extend it", async () => {
    const writes: number[] = [];
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy,
      onMarker: (marker) => writes.push(marker.monotonicMs) });
    servers.push(server);
    const client = await open(server.port, true);
    // Keep publishing (and heartbeating) until kernel buffers are full and the write stays blocked.
    let published = 0;
    const events: number[] = [];
    const load = setInterval(() => {
      events.push(performance.now());
      server.publish(large(++published));
      if (published % 5 === 0) server.heartbeat();
    }, 100);
    // A paused client never reads the FIN, so the server-side release is the observable close.
    await until(() => server.clientCount() === 0, 20_000);
    const closedAt = performance.now();
    clearInterval(load);
    client.response.destroy();
    const blockedAt = writes[writes.length - 1];
    expect(closedAt - blockedAt).toBeGreaterThanOrEqual(4_990);
    expect(closedAt - blockedAt).toBeLessThan(6_000);
    // Publishes/heartbeats arrived after the blocking write, yet the deadline was not extended.
    expect(events.filter((time) => time > blockedAt).length).toBeGreaterThanOrEqual(1);
  });
});

describe("P3-PH-T01 contractBoundary (P3-PH-AC01)", () => {
  it("P3-PH-T01: a measurement bind opens one explicit IPv4 and nothing else", async () => {
    const server = await startDisplayServer({ host: { measurementAddress: "127.0.0.1" }, port: 0, worker: healthy });
    servers.push(server);
    expect(server.server.address()).toMatchObject({ address: "127.0.0.1" });
    expect((await fetchText(server.port, "/healthz")).status).toBe(200);
    for (const measurementAddress of ["0.0.0.0", "localhost", "::1"]) {
      await expect(startDisplayServer({ host: { measurementAddress }, port: 0, worker: healthy })).rejects.toThrow(RangeError);
    }
  });
});

describe("P2-A8-T03 regression (AC04)", () => {
  it("P2-A8-T03: heartbeats carry a stopped worker without advancing sequence or sending snapshots; health stays honest", async () => {
    const server = await serve();
    expect(JSON.parse((await fetchText(server.port, "/healthz")).body)).toEqual({ transport: "ok", worker: "healthy",
      latestVersion: null, ready: false });
    expect(await fetchText(server.port, "/snapshot")).toEqual({ status: 503, body: JSON.stringify({ reason: "snapshotUnavailable" }) });
    const snapshot = projected(projectSnapshot(projectionInput(started, at), null)).snapshot;
    server.publish(snapshot);
    const client = await open(server.port);
    await until(() => client.frames.length === 1);
    const stopped: DisplayWorkerView = { state: "stopped", lastProgressAtMonotonicMs: 1, lastResponseAtMonotonicMs: 2 };
    server.setWorker(stopped);
    server.heartbeat();
    server.heartbeat();
    await until(() => client.frames.length === 3);
    const version = { streamId: "stream", semanticRevision: snapshot.semanticRevision, sequence: 1 };
    for (const frame of client.frames.slice(1)) {
      const lines = frame.split("\n");
      expect(lines[0]).toBe("event: heartbeat");
      expect(JSON.parse(lines[1].slice("data: ".length))).toMatchObject({ worker: stopped, latestVersion: version });
    }
    expect(sequences(client)).toEqual([1]);
    expect(JSON.parse((await fetchText(server.port, "/healthz")).body)).toEqual({ transport: "ok", worker: "stopped",
      latestVersion: version, ready: true });
  });
});

describe("P2-A8-T04 acceptance (AC05)", () => {
  it("P2-A8-T04: /healthz transport latency and worker judgement are tallied separately (not the formal E02 run)", async () => {
    const server = await serve();
    server.publish(large(1));
    const listeners = await Promise.all(Array.from({ length: 7 }, () => sink(server.port)));
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const latencies: number[] = [];
    const workers: Record<string, number> = {};
    for (let index = 0; index < 120; index++) {
      if (index % 10 === 0) server.publish(large(index + 2));
      if (index === 60) server.setWorker({ ...healthy, state: "unresponsive" });
      const start = performance.now();
      const { status, body } = await fetchText(server.port, "/healthz", agent);
      latencies.push(performance.now() - start);
      const parsed = JSON.parse(body) as { transport: string; worker: string };
      expect([status, parsed.transport]).toEqual([200, "ok"]);
      workers[parsed.worker] = (workers[parsed.worker] ?? 0) + 1;
    }
    agent.destroy();
    for (const listener of listeners) listener.destroy();
    // Too few samples is never a pass.
    expect(latencies.length).toBeGreaterThanOrEqual(100);
    const sorted = [...latencies].sort((left, right) => left - right);
    const p99 = sorted[Math.ceil(sorted.length * 0.99) - 1];
    console.info(JSON.stringify({ test: "P2-A8-T04", samples: sorted.length, p50: sorted[Math.floor(sorted.length / 2)], p99, workers }));
    // p99 は値だけ残す。実時間の絶対値は CI の負荷で揺れ（130.2 ms で落ちた実例）、判定は A10 の正式 E02 が持つ。
    expect(workers).toEqual({ healthy: 60, unresponsive: 60 });
  });
});

describe("P2-A8-T05 / AC07 and P2-A8-T06 / AC13 on the HTTP side", () => {
  it("P2-A8-T05 / AC07: the T4 marker is emitted when a corpus EEW snapshot is handed to the SSE writer", async () => {
    const markers: unknown[] = [];
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy,
      onMarker: (marker, version) => markers.push({ ...marker, version }) });
    servers.push(server);
    const first = projected(projectSnapshot(projectionInput(started, at), null));
    // K6（P3-LIFE-AC10）: 報時刻を試験の時計（at）へ寄せる。2024 年の報のままだと horizon 外で stale になる。
    const adopted = await step(started.state, received("run", eewReport("20240417231454", "normal", "37_01_01_240613_VXSE43",
      (xml) => atTime(xml, "2026-06-05T18:00:00+09:00")), clock));
    const result = projected(projectSnapshot(projectionInput(adopted, at), first.state));
    server.publish(result.snapshot);
    const client = await open(server.port);
    await until(() => client.frames.length === 1);
    expect(markers).toEqual([{ point: "T4", clock: "node", monotonicMs: expect.any(Number),
      version: { streamId: "stream", semanticRevision: result.snapshot.semanticRevision, sequence: 2 } }]);
  });
});

describe("P2-A8-T08 contractBoundary (AC15)", () => {
  function raw(port: number, path: string, method = "GET"): Promise<{ status: number; type: string | undefined; body: string }> {
    return new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port, path, method, agent: false }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => { body += chunk; });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, type: response.headers["content-type"], body }));
      }).on("error", reject).end();
    });
  }

  it("P2-A8-T08: only the fixed HTML entry and flat [a-z0-9-].js modules are served; everything else is refused", async () => {
    const root = mkdtempSync(join(tmpdir(), "fleq-a8-t08-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const moduleDirectory = join(root, "modules");
    mkdirSync(join(moduleDirectory, "nested.js"), { recursive: true });
    writeFileSync(join(root, "index.html"), "<!doctype html><script type=module src=/chrome-eew/app-1.js></script>");
    writeFileSync(join(moduleDirectory, "app-1.js"), "import './util.js';");
    writeFileSync(join(moduleDirectory, "Upper.js"), "x");
    writeFileSync(join(root, "secret.js"), "secret");
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy,
      browserAssets: { htmlPath: join(root, "index.html"), moduleDirectory } });
    servers.push(server);

    expect(await raw(server.port, "/")).toEqual({ status: 200, type: "text/html; charset=utf-8",
      body: "<!doctype html><script type=module src=/chrome-eew/app-1.js></script>" });
    expect(await raw(server.port, "/chrome-eew/app-1.js")).toEqual({ status: 200,
      type: "text/javascript; charset=utf-8", body: "import './util.js';" });
    for (const path of ["/chrome-eew/missing.js", "/chrome-eew/Upper.js", "/chrome-eew/nested.js", "/chrome-eew/",
      "/chrome-eew", "/chrome-eew/../secret.js", "/chrome-eew/..%2Fsecret.js", "/chrome-eew/%2e%2e%2fsecret.js",
      "/chrome-eew/nested.js/x.js", "/chrome-eew/app-1.js/", "/index.html", "/secret.js"])
      expect((await raw(server.port, path)).status, path).toBe(404);
    expect((await raw(server.port, "/", "POST")).status).toBe(405);
    expect((await raw(server.port, "/chrome-eew/app-1.js", "POST")).status).toBe(405);

    const plain = await serve();
    expect((await raw(plain.port, "/")).status).toBe(404);
    expect((await raw(plain.port, "/chrome-eew/app-1.js")).status).toBe(404);
  });

  it("P2-A8-T06 / AC13 + P2-A8-T08: a publish to several clients serializes once and onSerialize reports it without a second JSON.stringify", async () => {
    const observed: unknown[] = [];
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy,
      onSerialize: (observation) => observed.push(observation) });
    servers.push(server);
    const clients = await Promise.all(Array.from({ length: 2 }, () => open(server.port)));
    const snapshot = large(1);
    const stringify = vi.spyOn(JSON, "stringify");
    server.publish(snapshot);
    expect(stringify.mock.calls.filter(([value]) => value === snapshot)).toHaveLength(1);
    stringify.mockRestore();
    expect(observed).toEqual([{ version: { streamId: snapshot.streamId, semanticRevision: snapshot.semanticRevision,
      sequence: 1 }, bytes: Buffer.byteLength(JSON.stringify(snapshot)), durationMs: expect.any(Number) }]);
    await until(() => clients.every((client) => client.frames.length === 1));
  });
});

// P4-SMALL-HYGIENE-001（台帳 151）: ポートが使用中の間に開き直すたび、heartbeat の timer が 1 つずつ残っていた。
it("P4-SH-T02 regression / P4-SH-AC02: listen に失敗したら、繰り返しの timer を残さない", async () => {
  const held = await serve();
  const made = vi.spyOn(globalThis, "setInterval"), cleared = vi.spyOn(globalThis, "clearInterval");
  await expect(startDisplayServer({ host: "127.0.0.1", port: held.port, worker: healthy })).rejects.toMatchObject({ code: "EADDRINUSE" });
  const left = made.mock.results.filter(({ value }) => !cleared.mock.calls.some(([timer]) => timer === value));
  expect(left).toHaveLength(0);
});

describe("P4-HTTP-HOST-001 contractBoundary", () => {
  // Host の行を自分で書いて送る（http.request は Host が 2 つの要求と HTTP/1.0 を送れない）。SSE が開いた時は閉じるのを待たずに返す
  const exchange = (port: number, path: string, hostLines: readonly string[], method = "GET", http = "1.1") => new Promise<{ status: number; head: string; body: string }>((resolve, reject) => {
    let text = "";
    const socket = connect(port, "127.0.0.1", () => socket.write([`${method} ${path} HTTP/${http}`, ...hostLines.map((host) => `Host: ${host}`), "Connection: close", "", ""].join("\r\n")));
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => { text += chunk; if (text.includes("text/event-stream")) socket.destroy(); });
    socket.on("error", reject);
    socket.on("close", () => { const at = text.indexOf("\r\n\r\n"); resolve({ status: Number(text.split(" ")[1]), head: text.slice(0, at), body: text.slice(at + 4).replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/g, "") }); /* chunk の区切りを外す */ });
  });
  const MAP_FILE = "/display/map/pref.overview.v1.json";
  async function full(host: Parameters<typeof startDisplayServer>[0]["host"] = "127.0.0.1") {
    const root = mkdtempSync(join(tmpdir(), "fleq-hh-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, "index.html"), "<!doctype html>");
    writeFileSync(join(root, "app.js"), "1;");
    writeFileSync(join(root, "pref.overview.v1.json"), "{}");
    const assets = { htmlPath: join(root, "index.html"), moduleDirectory: root }, detail = vi.fn<NonNullable<Parameters<typeof startDisplayServer>[0]["detail"]>>(() => ({ response: Promise.resolve({ kind: "error", reason: "unavailable", revision: null }), done: () => {} }));
    const server = await startDisplayServer({ host, port: 0, worker: healthy, detail, browserAssets: assets, wireAssets: { ...assets, mapDirectory: root } });
    servers.push(server);
    return { server, detail };
  }

  it("P4-HH-T01: 自分の宛先でない Host は、どの経路でも同じ 403 で、SSE の本数にも詳細の受け付けにも入らない", async () => {
    const { server, detail } = await full(), port = server.port;
    for (const host of ["127.0.0.1", "localhost", "LOCALHOST", "[::1]"]) {
      expect((await exchange(port, "/healthz", [`${host}:${port}`])).status, host).toBe(200);
      expect((await exchange(port, "/healthz", [`${host}:${port}`], "POST")).status, host).toBe(405);
    }
    const good = `127.0.0.1:${port}`, refused = { status: 403, body: JSON.stringify({ reason: "hostRejected" }) };
    // 詳細の経路の全部に、受付まで届く正しいクエリを付ける（欠けた要求は受付の前に 400 で終わり、順の入れ替わりを見つけられない）
    const query = "?streamId=s&part=index&revision=1&page=0", details = [`/api/display/domains/U-F/detail${query}`, `/api/display/domains/U-W/detail${query}`,
      ...[["U-V", "VFVO51"], ["U-N", "VYSE50"], ["U-M", "VXSE56"]].map(([unit, family]) => `/api/display/domains/${unit}/detail?${new URLSearchParams({ streamId: "s", part: "text", id: `normal/${family}/x`, revision: JSON.stringify(["input", "", ""]) })}`), "/api/display/wire/detail?streamId=s&unit=U-Q&part=rows&revision=1&page=0"];
    const paths = ["/events", "/api/display/wire/events", "/snapshot", "/healthz", "/", "/display", "/chrome-eew/app.js", "/display/app.js", MAP_FILE,
      ...details, "/no-such-path"];
    for (const path of paths) expect(await exchange(port, path, [`rebound.example:${port}`]), path).toMatchObject(refused);
    expect(detail).not.toHaveBeenCalled();
    for (const [index, path] of details.entries()) expect([(await exchange(port, path, [good])).status, detail.mock.calls.length], path).toEqual([503, index + 1]);
    for (const hosts of [["rebound.example"], [`127.0.0.1:${port + 1}`], ["127.0.0.1"], ["localhost"], [`127.0.0.1.:${port}`], [`localhost.:${port}`], [`user@${good}`], [`127.0.0.1.rebound.example:${port}`],
      [`${good}.rebound.example`], [`${good},${good}`], [`${good}/`], [""], [good, "rebound.example"], ["rebound.example", good], [good, good]])
      for (const path of ["/events", "/api/display/wire/events", "/healthz"]) expect(await exchange(port, path, hosts), `${path} ${hosts.join(" + ")}`).toMatchObject(refused);
    expect(await exchange(port, "/healthz", [], "GET", "1.0")).toMatchObject(refused);
    expect(await exchange(port, "/healthz", ["rebound.example"], "POST")).toMatchObject(refused);
    expect(await exchange(port, "/healthz", ["rebound.example"], "HEAD")).toMatchObject({ status: 403, body: "" });
    // 同じ接続の 2 つ目の要求も、その要求の Host で判定する
    const agent = new Agent({ keepAlive: true, maxSockets: 1 }), reused: unknown[] = [];
    onTestFinished(() => agent.destroy());
    for (const host of [good, `rebound.example:${port}`]) reused.push(await new Promise((resolve, reject) => {
      const sent = get({ host: "127.0.0.1", port, path: "/healthz", agent, headers: { host } }, (response) => { response.resume(); response.on("end", () => resolve([sent.reusedSocket, response.statusCode])); }).on("error", reject);
    }));
    expect(reused).toEqual([[false, 200], [true, 403]]);
    // 断った SSE は残らない: 8 本の上限の後でも、正しい 1 本が 1 本目として開く
    for (const path of ["/events", "/api/display/wire/events"]) {
      await Promise.all(Array.from({ length: 8 }, () => exchange(port, path, ["rebound.example"])));
      expect([server.clientCount(), server.wireClientCount()]).toEqual([0, 0]);
      const opened = await new Promise<IncomingMessage>((resolve, reject) => { get({ host: "127.0.0.1", port, path, agent: false }, resolve).on("error", reject); });
      expect([opened.statusCode, server.clientCount() + server.wireClientCount()]).toEqual([200, 1]);
      opened.on("error", () => {}); opened.destroy();
      await until(() => server.clientCount() + server.wireClientCount() === 0);
    }
    expect(detail).toHaveBeenCalledTimes(details.length);
  });

  it("P4-HH-T01: 測定用の IPv4 の起動はその IPv4 だけを受け、80 番の時だけ「:80」の無い形も受ける", async () => {
    const { server } = await full({ measurementAddress: "127.0.0.1" }), port = server.port;
    expect((await exchange(port, "/healthz", [`127.0.0.1:${port}`])).status).toBe(200);
    for (const host of ["localhost", "[::1]"]) expect((await exchange(port, "/healthz", [`${host}:${port}`])).status, host).toBe(403);
    expect(acceptedHosts("127.0.0.1", 80)).toEqual(["127.0.0.1", "127.0.0.1:80", "localhost", "localhost:80", "[::1]", "[::1]:80"]);
    expect(acceptedHosts({ measurementAddress: "100.64.0.1" }, 80)).toEqual(["100.64.0.1", "100.64.0.1:80"]);
  });

  it("P4-HH-T02: 埋め込みの header は画面の HTML 2 つだけに付く", async () => {
    const { server } = await full(), host = [`127.0.0.1:${server.port}`];
    const headers = async (path: string) => (await exchange(server.port, path, host)).head.split("\r\n").slice(1).filter((line) => !/^(Date|Connection|Transfer-Encoding|Content-Length):/i.test(line)).sort();
    for (const path of ["/", "/display"]) expect(await headers(path), path).toEqual(["cache-control: no-store",
      "content-security-policy: frame-ancestors http://127.0.0.1:* http://localhost:*", "content-type: text/html; charset=utf-8"]);
    for (const path of [MAP_FILE, "/healthz"]) expect(await headers(path), path).toEqual(["cache-control: no-store", "content-type: application/json; charset=utf-8"]);
  });
});
