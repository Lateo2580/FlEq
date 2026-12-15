import { promises as fileSystem, readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

import type { DisplayWorkerView } from "../../contracts/p2-snapshot-sse.types";
import { startP2Host } from "../../src/host/host";
import { startDisplayServer } from "../../src/http-sse/http-sse";

// T01 契約境界（P4-MAP-AC01 (2)(3)）: 形の file の route と host の配線。host は test/screen/host.test.ts の boot と同じ隔離
// （XDG_CONFIG_HOME・保存・診断の dir は一時の dir、表示の port は 0、dmdata の REST と通知の backend は止める）。
const owners = vi.hoisted(() => ({ live: new Set<{ terminate(): Promise<number> }>() }));
vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  class Worker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      owners.live.add(this);
      this.once("exit", () => { owners.live.delete(this); });
    }
  }
  return { ...actual, Worker };
});
vi.mock("../../src/host/dmdata-rest", () => ({
  listSockets: () => Promise.resolve({ kind: "failed" }), closeSocket: () => Promise.resolve({ kind: "failed" }), startSocket: () => Promise.resolve({ kind: "failed" }),
}));
vi.mock("../../src/notification-delivery/adapter", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/notification-delivery/adapter")>(),
  probeDesktopBackend: () => ({ kind: "idle" }), probeSoundBackend: async () => ({ kind: "delivered" }),
  runNotificationAttempt: async (attempt: { attemptId: string; intentId: string; channel: string }, clock: () => unknown) =>
    ({ kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() }),
  abortNotificationAttempt: async () => ({ stopped: true }),
}));

const SHAPES = join(__dirname, "../../assets/gis/shapes");
const SCREEN = join(__dirname, "../../src/display/screen");
const LAYERS = ["pref", "forecastLocalE", "city", "tsunamiArea", "weatherPrefecture", "weatherPrimary", "weatherGroup", "weatherCity", "floodCity"];
const healthy: DisplayWorkerView = { state: "healthy", lastProgressAtMonotonicMs: 1, lastResponseAtMonotonicMs: 1 };
const cleanups: (() => Promise<unknown> | void)[] = [];
const savedConfig = process.env.XDG_CONFIG_HOME;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  const end = performance.now() + 15_000;
  while (owners.live.size > 0 && performance.now() < end) await new Promise((done) => setTimeout(done, 5));
  if (savedConfig == null) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedConfig;
});

function get(port: number, path: string): Promise<{ status: number; type: string | undefined; body: Buffer }> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { chunks.push(chunk); });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, type: response.headers["content-type"], body: Buffer.concat(chunks) }));
    }).on("error", reject).end();
  });
}

describe("P4-MAP-T01 形の file の route（AC01）", () => {
  it("9 層×3 種の v1 は file と同じ byte、ほかの名前と mapDirectory の無い wireAssets は 404、/display は今のまま", async () => {
    // moduleDirectory には main.js だけを置き、/display/<name>.js が地図の route を足した後もその file を返すかを見る
    const modules = await fileSystem.mkdtemp(join(tmpdir(), "fleq-m0-modules-"));
    cleanups.push(() => fileSystem.rm(modules, { recursive: true, force: true }));
    const script = "export const marker = \"m0-route\";\n";
    await fileSystem.writeFile(join(modules, "main.js"), script);
    const wire = { htmlPath: join(SCREEN, "index.html"), moduleDirectory: modules };
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy, wireAssets: { ...wire, mapDirectory: SHAPES } });
    cleanups.push(() => server.close());
    for (const layer of LAYERS) for (const kind of ["overview", "zoom", "anchors"]) {
      const name = `${layer}.${kind}.v1.json`, answer = await get(server.port, `/display/map/${name}`);
      expect(answer.status, name).toBe(200);
      expect(answer.body.equals(readFileSync(join(SHAPES, name))), name).toBe(true);
    }
    for (const path of ["/display/map/manifest.json", "/display/map/rivers.overview.v1.json", "/display/map/pref.overview.v2.json", "/display/map/pref.v1.json",
      "/display/map/..%2Fmanifest.json", "/display/map/../manifest.json", "/display/map/x/pref.overview.v1.json", "/display/map/pref.overview.v1.json/", "/display/map/"])
      expect((await get(server.port, path)).status, path).toBe(404);
    const html = await get(server.port, "/display");
    expect([html.status, html.body.equals(readFileSync(join(SCREEN, "index.html")))]).toEqual([200, true]);
    const main = await get(server.port, "/display/main.js");
    expect([main.status, main.body.toString("utf8")]).toEqual([200, script]);

    const plain = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy, wireAssets: wire });
    cleanups.push(() => plain.close());
    expect((await get(plain.port, "/display/map/pref.overview.v1.json")).status).toBe(404);
    expect((await get(plain.port, "/display")).status).toBe(200);
  });

  it("許した名前でも mapDirectory の外を指す symlink は 404、中を指す symlink は 200", async () => {
    const root = await fileSystem.mkdtemp(join(tmpdir(), "fleq-m0-link-"));
    cleanups.push(() => fileSystem.rm(root, { recursive: true, force: true }));
    const shapes = join(root, "shapes");
    await fileSystem.mkdir(shapes);
    await fileSystem.writeFile(join(root, "outside.json"), "{\"secret\":1}");
    await fileSystem.writeFile(join(shapes, "real.json"), "{\"inside\":1}");
    await fileSystem.symlink(join(root, "outside.json"), join(shapes, "pref.overview.v1.json"));
    await fileSystem.symlink(join(shapes, "real.json"), join(shapes, "pref.zoom.v1.json"));
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: healthy, wireAssets: { htmlPath: join(SCREEN, "index.html"), moduleDirectory: SCREEN, mapDirectory: shapes } });
    cleanups.push(() => server.close());
    expect((await get(server.port, "/display/map/pref.overview.v1.json")).status).toBe(404);
    const inside = await get(server.port, "/display/map/pref.zoom.v1.json");
    expect([inside.status, inside.body.toString("utf8")]).toEqual([200, "{\"inside\":1}"]);
  });

  it("host は wireAssets に reconstruction/assets/gis/shapes を渡す", async () => {
    const path = await fileSystem.mkdtemp(join(tmpdir(), "fleq-m0-host-"));
    cleanups.push(() => fileSystem.rm(path, { recursive: true, force: true }));
    process.env.XDG_CONFIG_HOME = join(path, "config");
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((done) => wss.once("listening", done));
    wss.on("connection", (ws) => { ws.on("error", () => {}); });
    cleanups.push(() => new Promise<void>((done) => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }));
    const host = await startP2Host({ wsUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, stateDirectory: join(path, "state"),
      diagnosticDirectory: join(path, "diagnostics"), displayPort: 0, clock: () => ({ wallTimeMs: Date.now(), monotonicMs: performance.now() }), observe: null });
    cleanups.push(() => host.stop().then(() => {}, () => {}));
    const answer = await get(host.displayPort as number, "/display/map/pref.overview.v1.json");
    expect(answer.status).toBe(200);
    expect(answer.body.equals(readFileSync(join(SHAPES, "pref.overview.v1.json")))).toBe(true);
  });
});
