import { EventEmitter } from "node:events";
import { promises as fileSystem, readFileSync } from "node:fs";
import { get } from "node:http";
import type { RequestOptions } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types";
import type { DmdataClassification } from "../../contracts/p3-dmdata-connect.types";
import { startP2Host } from "../../src/host/host";

// 一覧の要求だけが node:https へ来る（socket の 3 呼出しは下の mock が答える）。網へは出ない。
// raw・headers は本文（data.api.dmdata.jp/v1）の応答（【発注 3】）。
type Reply = Readonly<{ status: number; body?: unknown; raw?: Buffer; headers?: Readonly<Record<string, string>> }>;
// hold: 応答を held に溜めて試験が後で返す（停止の後に揃う結果の試験）。
const https = vi.hoisted(() => ({ handle: null as ((url: URL) => Reply) | null, paths: [] as string[], urls: [] as URL[], hold: false, held: [] as (() => void)[], destroyed: 0 }));
vi.mock("node:https", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  return { request: (options: RequestOptions, onResponse: (response: EventEmitter) => void) => {
    const outgoing = Object.assign(new Emitter(), { destroy: () => { https.destroyed += 1; }, end: () => {
      const url = new URL(`https://${options.hostname}${options.path}`);
      https.paths.push(url.pathname);
      https.urls.push(url);
      const reply = https.handle!(url);
      outgoing.emit("finish");
      const respond = () => {
        const response = Object.assign(new Emitter(), { statusCode: reply.status, headers: reply.headers ?? {} });
        onResponse(response);
        if (reply.raw !== undefined) response.emit("data", reply.raw);
        if (reply.body !== undefined) response.emit("data", Buffer.from(JSON.stringify(reply.body)));
        response.emit("end");
        response.emit("close");
      };
      if (https.hold) https.held.push(respond); else respond();
    } });
    return outgoing;
  } };
});
type SocketList = Awaited<ReturnType<typeof import("../../src/host/dmdata-rest").listSockets>>;
// list: socket の一覧の答えを試験が決める（null は空の一覧）。
const socket = vi.hoisted(() => ({ url: "", starts: 0, deleteAborted: null as boolean | null, list: null as ((status: "open" | "waiting", signal?: AbortSignal) => Promise<SocketList>) | null }));
vi.mock("../../src/host/dmdata-rest", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/host/dmdata-rest")>(),
  listSockets: async (_apiKey: string, status: "open" | "waiting", signal?: AbortSignal) => socket.list?.(status, signal) ?? { kind: "ok", sockets: [], date: null },
  closeSocket: async (_apiKey: string, _id: number, signal?: AbortSignal) => { socket.deleteAborted = signal?.aborted ?? false; return { kind: "ok" }; },
  startSocket: async () => { socket.starts += 1; return { kind: "ok", id: 7, url: socket.url, protocol: [] }; },
}));
// mailbox の受理の数を読むために root を控える（判定は product のまま）。
const roots = vi.hoisted(() => ({ root: null as import("../../src/runtime/composition-root").RuntimeCompositionRoot | null }));
vi.mock("../../src/runtime/composition-root", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/runtime/composition-root")>();
  class RuntimeCompositionRoot extends actual.RuntimeCompositionRoot {
    constructor(...args: ConstructorParameters<typeof actual.RuntimeCompositionRoot>) { super(...args); roots.root = this; }
  }
  return { ...actual, RuntimeCompositionRoot };
});
vi.mock("../../src/notification-delivery/adapter", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/notification-delivery/adapter")>(),
  probeDesktopBackend: () => ({ kind: "idle" }),
  probeSoundBackend: async () => ({ kind: "delivered" }),
  runNotificationAttempt: async (attempt: { attemptId: string; intentId: string; channel: string }, clock: () => unknown) =>
    ({ kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() }),
  abortNotificationAttempt: async () => ({ stopped: true }),
}));

const API_KEY = "KEY-SECRET-REC-HOST";
const EEW_AT = 1_713_363_299_001; // 37_01_01 VXSE43 ReportDateTime + 1 ms
const base = performance.now();
// 一覧の間隔（500 ms ごと）と繋ぎ直しの 5 秒を待つ試験は hurry() で始める。試験の時計を実の時間の 10 倍で進め、製品の待ち（setTimeout・setInterval）を
// 実の 2 ms ごとに同じ時刻まで進める（P4-TUK-AC05 (4)）。1 度に大きく進めると、製品の待ちが縮んでも空き（4.9 秒以上）の確かめが通る。
const RATE = 10, realTimeout = setTimeout;
let gained = 0, hurriedAt: number | null = null, timersAt = 0;
const monotonic = () => { const now = performance.now(); return now + gained + (hurriedAt == null ? 0 : (now - hurriedAt) * (RATE - 1)); };
const clock = () => { const monotonicMs = monotonic(); return { wallTimeMs: EEW_AT + Math.trunc(monotonicMs - base), monotonicMs }; };
function hurry(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  timersAt = Math.trunc(monotonic());
  hurriedAt = performance.now();
}
async function pause(): Promise<void> {
  await new Promise((done) => realTimeout(done, hurriedAt == null ? 20 : 2));
  if (hurriedAt == null) return;
  const now = Math.trunc(monotonic());
  vi.advanceTimersByTime(now - timersAt);
  timersAt = now;
}
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const real = JSON.parse(readFileSync("test/fixtures/rest/telegram-list-vtse41-real.json", "utf8")).items[0];
const vxse43 = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
const vtse41 = readFileSync("test/fixtures/rest/telegram-body-vtse41-real.xml");
const xmlBody = (raw: Buffer = vtse41): Reply => ({ status: 200, raw, headers: { "content-type": "application/xml" } });
let serial = 0;
function item(type: string, receivedAtMs: number, headline: string) {
  const id = (++serial).toString(16).padStart(96, "0");
  return { ...real, id, url: `https://data.api.dmdata.jp/v1/${id}`, receivedTime: new Date(receivedAtMs).toISOString(),
    head: { ...real.head, type }, xmlReport: { ...real.xmlReport, head: { ...real.xmlReport.head, headline } } };
}
const page = (items: readonly unknown[], nextToken?: string): Reply =>
  ({ status: 200, body: { status: "ok", items, ...(nextToken == null ? {} : { nextToken }) } });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  // 時計は戻さず、進んだ所から実の速さに戻す。
  gained = monotonic() - performance.now();
  hurriedAt = null;
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  https.handle = null; serial = 0; // 本文の path の期待は試験ごとに id 1 から数える（shuffle で順が変わっても同じ id）
  https.paths.length = 0;
  https.urls.length = 0;
  Object.assign(https, { hold: false, held: [], destroyed: 0 });
  Object.assign(socket, { url: "", starts: 0, deleteAborted: null, list: null });
});

async function until(condition: () => boolean | Promise<boolean>, milliseconds = 20_000): Promise<void> {
  const end = performance.now() + milliseconds;
  while (!(await condition())) {
    if (performance.now() > end) throw new Error("condition not reached");
    await pause();
  }
}

function snapshot(port: number): Promise<DisplaySnapshot> {
  return new Promise((resolveBody, reject) => {
    get({ host: "127.0.0.1", port, path: "/snapshot", agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("end", () => resolveBody(JSON.parse(body)));
    }).on("error", reject);
  });
}

// greet: 繋がった時に送る frame（省けば形の正しい start。null は何も送らない）。
const startFrame = (classifications: readonly DmdataClassification[]) =>
  JSON.stringify({ type: "start", socketId: 7, classifications, time: new Date(clock().wallTimeMs).toISOString() });
async function start(classifications: readonly DmdataClassification[], greet: (() => string | null) = () => startFrame(classifications)) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.once("listening", done));
  const sockets: WebSocket[] = [];
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("error", () => {});
    const frame = greet();
    if (frame != null) ws.send(frame);
  });
  cleanups.push(() => new Promise<void>((done) => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }));
  socket.url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`;
  const path = await fileSystem.mkdtemp(join(tmpdir(), "fleq-rec-host-"));
  cleanups.push(() => fileSystem.rm(path, { recursive: true, force: true }));
  const dirs = { stateDirectory: join(path, "state"), diagnosticDirectory: join(path, "diagnostics") };
  const host = await startP2Host({ dmdata: { apiKey: API_KEY, appName: "fleq-rec-test", classifications }, ...dirs,
    displayPort: 0, clock, observe: null });
  cleanups.push(() => host.stop().then(() => {}, () => {}));
  await until(() => sockets.length === 1);
  return { host, sockets, dirs };
}

async function diagnostics(dir: string): Promise<string> {
  const names = await fileSystem.readdir(dir).catch(() => [] as string[]);
  return (await Promise.all(names.map((name) => fileSystem.readFile(join(dir, name), "utf8")))).join("");
}
const eewFrame = { type: "data", version: "2.0", classification: "eew.warning", id: "id", format: "xml",
  encoding: "utf-8", compression: null, head: { type: "VXSE43", author: "JMA", time: "2024-06-13T00:00:00Z", test: false, xml: true },
  xmlReport: { control: { status: "通常" } }, body: vxse43 }, liveEew = () => JSON.stringify(eewFrame);

describe("P3-REC-T08 acceptance: the startup digest reaches the snapshot (AC15, AC04)", () => {
  it("heads after the start, overflow by type within 16,384 bytes, a failed unit without a count; no mailbox input; live goes on", async () => {
    hurry();
    const startedAt = clock().wallTimeMs;
    https.handle = (url) => {
      // 【発注 3】起動の辿りの後に U-T の本文（EventID ごとの最新の 1 件）を取る。応答は試験が start の処理の後に返す（印の直し）。
      if (url.hostname === "data.api.dmdata.jp") { https.hold = true; return xmlBody(); }
      const types = url.searchParams.get("type"), cursor = Number(url.searchParams.get("cursorToken") ?? "0");
      if (types === "VTSE41,VTSE51,VTSE52") {
        // 600 件（RES-04 を超える）。見出しは 256 byte を超える。最後のページは nextToken が無い。
        const items = Array.from({ length: 100 }, (_, index) => item(index % 2 === 0 ? "VTSE41" : "VTSE51",
          startedAt - (cursor * 100 + index) * MINUTE, "津波".repeat(100)));
        return page(items, cursor < 5 ? String(cursor + 1) : undefined);
      }
      if (types === "VXSE51,VXSE52,VXSE53,VXSE61,VXSE62") return { status: 500 };
      if (types === "VXSE56,VXSE60,VZSE40") return page([item("VXSE56", startedAt - DAY, "長周期"), item("VXSE60", startedAt - 8 * DAY, "古い")], "x");
      return page([]);
    };
    const { host, sockets, dirs } = await start(["telegram.earthquake", "eew.warning"]);
    await until(async () => (await snapshot(host.displayPort)).recovery.digest != null);
    const first = await snapshot(host.displayPort);
    const digest = first.recovery.digest!;
    expect(Buffer.byteLength(JSON.stringify(digest))).toBeLessThanOrEqual(16_384);
    expect(digest.units.map((unit) => [unit.unit, unit.kind, unit.beforeWindow])).toEqual([["U-T", "listed", true],
      ["U-Q", "unsatisfied", true], ["U-N", "listed", true], ["U-M", "listed", true]]);
    const [tsunami, seismic, nankai, local] = digest.units;
    if (tsunami.kind !== "listed" || nankai.kind !== "listed" || local.kind !== "listed") throw new Error("listed units expected");
    expect(tsunami.heads.length).toBeGreaterThan(0);
    expect(tsunami.heads.map((head) => head.receivedAt)).toEqual(tsunami.heads.map((_, index) => startedAt - index * MINUTE));
    expect(tsunami.heads[0].headline).toMatch(/\[truncated:fieldLimit\]$/);
    expect(tsunami.heads.length + Object.values(tsunami.omitted).reduce((sum, count) => sum + count, 0)).toBe(600);
    // U-Q は理由だけで件数を持たない（件数不明）。U-M は 7 日より前の item で止まり、P3-REC-D-DIGEST-BUDGET=D で見出しが載る（T08【発注 2】）。
    expect(seismic).toEqual({ unit: "U-Q", beforeWindow: true, kind: "unsatisfied", reason: "fetchFailed" });
    expect(tsunami.heads).toHaveLength(3);
    expect([nankai.heads, nankai.omitted, local.heads.map((head) => [head.headType, head.headline]), local.omitted])
      .toEqual([[], {}, [["VXSE56", "長周期"]], {}]);
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("recoveryFetchFailed"));
    // 起動の取り直しの採用で U-T の未確認が外れる。最初の start の印（recordConnected）を採用より前に付けるため、本文の応答は印の後に返す
    // （socket の数や接続の成立では start の処理の後と言えない）。印のある U-T は採用の直後から取り直し中（Q-REC-PRECHECK-9 N1・N4）。
    await until(() => https.paths.some((path) => path !== "/v2/telegram") && roots.root!["wanted"].has("U-T"));
    https.hold = false;
    for (const respond of https.held.splice(0)) respond();
    await until(() => roots.root!.state.confirmation.units["U-T"].normal.whole === null);
    expect((await snapshot(host.displayPort)).recovery.progress?.find((unit) => unit.unit === "U-T")?.state).toBe("running");
    const lines = (await diagnostics(dirs.diagnosticDirectory)).split("\n").filter((line) => line.includes('"component":"recovery"'));
    expect(lines.map((line) => JSON.parse(line)).map(({ level, reason, unit }) => ({ level, reason, unit })))
      .toEqual([{ level: "WARN", reason: "recoveryFetchFailed", unit: "U-Q" }]);
    expect(await diagnostics(dirs.diagnosticDirectory)).not.toContain("SECRET");
    expect(https.paths.filter((path) => path !== "/v2/telegram")).toEqual([`/v1/${"0".repeat(95)}1`]);
    // 一覧の頭は mailbox へ入れない（入るのは U-T の本文 1 件だけ、【発注 3】）。live の返信の採用で snapshot は公開され続ける。
    expect(roots.root!.mailbox.stats(clock().monotonicMs).accepted).toBe(1);
    sockets[0].send(liveEew());
    await until(async () => (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    const after = await snapshot(host.displayPort);
    expect(after.sequence).toBeGreaterThan(first.sequence);
    expect(after.recovery.digest).toEqual(digest);
    expect(roots.root!.mailbox.stats(clock().monotonicMs).accepted).toBe(2);
  });
});

describe("P3-REC-T01 contractBoundary (host side): a list 401/403 does not reach the connection (AC03 (3))", () => {
  it("every unit is authRejected, one recoveryAuthRejected, no dmdataAuthRejected; the WebSocket stays and live is received", async () => {
    https.handle = () => ({ status: 403 });
    const { host, sockets, dirs } = await start(["telegram.volcano", "eew.warning"]);
    await until(async () => (await snapshot(host.displayPort)).recovery.digest != null);
    expect((await snapshot(host.displayPort)).recovery.digest!.units.map((unit) => [unit.unit, unit.kind === "unsatisfied" && unit.reason]))
      .toEqual([["U-V", "authRejected"]]);
    expect(https.paths).toHaveLength(1);
    await until(async () => (await diagnostics(dirs.diagnosticDirectory)).includes("recoveryAuthRejected"));
    const text = await diagnostics(dirs.diagnosticDirectory);
    expect([text.split("recoveryAuthRejected").length - 1, text.includes("dmdataAuthRejected")]).toEqual([1, false]);
    sockets[0].send(liveEew());
    await until(async () => (await snapshot(host.displayPort)).current.eew.items[0].activeCount > 0);
    expect([socket.starts, sockets.length, (await snapshot(host.displayPort)).connection.state]).toEqual([1, 1, "connected"]);
  });
});

describe("P3-REC-T01 contractBoundary (host side): stop ends the walk (AC03 (6))", () => {
  it("a list answered after the stop request publishes no digest; the own socket DELETE is not aborted", async () => {
    https.hold = true;
    https.handle = () => page([]);
    const { host } = await start(["telegram.volcano"]);
    await until(() => https.held.length === 1);
    const shown = vi.spyOn(roots.root!, "showRecoveryDigest");
    await host.stop();
    expect(https.destroyed).toBe(1);
    // 停止の後に揃った応答は、歩き専用の signal で壊した要求に届くだけで、公開に至らない。
    for (const respond of https.held.splice(0)) respond();
    await new Promise((done) => setTimeout(done, 600));
    expect([https.paths.length, shown.mock.calls.length, socket.deleteAborted]).toEqual([1, 0, false]);
  });
});

describe("P3-REC-T09 acceptance (host side): the card from the frames, only with EEW subscribed (AC14 (1)(3)), and H41 after the walk (AC13 (5))", () => {
  it("a ping before the cut starts the card, the start of the new WS ends it; H41 seeded by classification once the walk ended", async () => {
    hurry();
    https.handle = () => page([]);
    const { host, sockets } = await start(["telegram.earthquake", "eew.forecast"]);
    await until(() => https.urls.some((url) => url.searchParams.get("classification") === "telegram.earthquake"));
    expect(https.urls.filter((url) => url.searchParams.has("classification")).map((url) => url.searchParams.get("cursorToken"))).toEqual([null]);
    const beforePing = clock().wallTimeMs;
    const ponged = new Promise((done) => sockets[0].once("message", done));
    sockets[0].send(JSON.stringify({ type: "ping", pingId: "p" }));
    await ponged;
    await pause();
    // 試験の時計ではなく、合わせた待ちの時計で読む（繋ぎ直しの 5 秒はここから数えるので、間の処理が遅い機械でも空きが短く見えない）。
    const afterPing = EEW_AT + Math.trunc(timersAt - base);
    sockets[0].terminate();
    await until(async () => (await snapshot(host.displayPort)).recovery.eewUnverified != null);
    const card = (await snapshot(host.displayPort)).recovery.eewUnverified!;
    expect([card.fromWallMs >= beforePing && card.fromWallMs <= afterPing, card.toWallMs - afterPing >= 4_900, sockets.length]).toEqual([true, true, 2]);
  });

  it("without eew.* in the subscription no card is made", async () => {
    hurry();
    https.handle = () => page([]);
    const { host, sockets } = await start(["telegram.volcano"]);
    sockets[0].terminate();
    await until(() => sockets.length === 2);
    await until(async () => (await snapshot(host.displayPort)).connection.state === "connected");
    const waited = clock().monotonicMs + 1_200;
    await until(() => clock().monotonicMs >= waited);
    expect((await snapshot(host.displayPort)).recovery.eewUnverified).toBeNull();
  });
});

describe("P3-REC-T08 acceptance (Q-REC-PRECHECK-10 N2・N3): the startup digest keeps 7 days past the N2 window (AC02 (8), AC15 (1))", () => {
  it("with no saved state, U-B heads 8 hours and 1 day old both reach the digest, and only the 8-hour one is fetched as a body", async () => {
    hurry();
    const startedAt = clock().wallTimeMs;
    // subject（operation/型/EventID）の違う 2 件。U-B の N2 の窓は 9 時間。
    const bulletin = (receivedAtMs: number, headline: string, eventId: string) => {
      const value = item("VPBS50", receivedAtMs, headline);
      return { ...value, xmlReport: { ...value.xmlReport, head: { ...value.xmlReport.head, eventId } } };
    };
    const recent = bulletin(startedAt - 8 * 60 * MINUTE, "8h", "B-RECENT"), older = bulletin(startedAt - DAY, "1d", "B-OLDER");
    https.handle = (url) => {
      if (url.hostname === "data.api.dmdata.jp") return xmlBody(readFileSync("test/fixtures/82_01_01_260324_VPBS50.xml"));
      return url.searchParams.get("type")?.split(",").includes("VPBS50") ? page([recent, older]) : page([]);
    };
    const { host } = await start(["telegram.weather"]);
    await until(async () => (await snapshot(host.displayPort)).recovery.digest != null);
    const unit = (await snapshot(host.displayPort)).recovery.digest!.units.find((item) => item.unit === "U-B");
    expect(unit?.kind === "listed" ? [unit.heads.map((head) => head.headline), unit.omitted] : unit).toEqual([["8h", "1d"], {}]);
    await until(() => roots.root!["recoveryNotBefore"] > -Infinity);
    expect(https.paths.filter((path) => path !== "/v2/telegram")).toEqual([`/v1/${recent.id}`]);
  });
});

describe("P3-RDL-T01 acceptance: a report received live during the walk is left out of the startup digest (AC01 (1)(2), AC02)", () => {
  it("the oldest of five VTSE41 heads, received live before the U-T list answers, is neither a headline nor counted", async () => {
    const startedAt = clock().wallTimeMs;
    const heads = Array.from({ length: 5 }, (_, index) => item("VTSE41", startedAt - index * MINUTE, `h${index}`));
    https.handle = (url) => {
      if (url.hostname === "data.api.dmdata.jp") return xmlBody();
      return url.searchParams.get("type") === "VTSE41,VTSE51,VTSE52" ? page(heads) : page([]);
    };
    https.hold = true;
    const { host, sockets } = await start(["telegram.earthquake"]);
    await until(() => https.held.length === 1);
    // X は新しい順で 5 件目。見出し（3 件）の外に置き、buildDigest の後で見出しだけを除く誤りを件数で落とす。
    sockets[0].send(JSON.stringify({ type: "data", version: "2.0", classification: "telegram.earthquake", id: heads[4].id, format: "xml",
      encoding: "utf-8", compression: null, head: { type: "VTSE41", author: "JMA", time: new Date(startedAt).toISOString(), test: false, xml: true },
      xmlReport: { control: { status: "通常" } }, body: vtse41.toString("utf8") }));
    await until(() => roots.root!.mailbox.stats(clock().monotonicMs).accepted >= 1);
    https.hold = false;
    for (const respond of https.held.splice(0)) respond();
    await until(async () => (await snapshot(host.displayPort)).recovery.digest != null);
    const tsunami = (await snapshot(host.displayPort)).recovery.digest!.units.find((unit) => unit.unit === "U-T");
    expect(tsunami?.kind === "listed" ? [tsunami.heads.map((head) => head.headline), tsunami.omitted] : tsunami)
      .toEqual([["h0", "h1", "h2"], { VTSE41: 1 }]);
  });
});

describe("P4-RCF-T06 acceptance: the startup lists begin when the first connection is receiving (P4-RCF-AC06, AC01 K1)", () => {
  // 取り直しの一覧の要求（突き合わせの一覧は classification で引くので除く）。
  const tsunamiLists = () => https.urls.filter((url) => url.searchParams.get("type") === "VTSE41,VTSE51,VTSE52" && !url.searchParams.has("classification")).length;
  const whole = () => roots.root!.state.confirmation.units["U-T"].normal.whole;
  const shown = () => roots.root!.state.mirror["U-T"].view.subjects.length;
  // 走っている回の終わりを待ち、次の回までの 60 秒を飛ばす（間隔は recovery-adopt.test.ts が見る）。
  const nextRound = async () => {
    await until(() => roots.root!["runStopped"] == null && roots.root!["recoveryNotBefore"] > -Infinity);
    roots.root!["recoveryNotBefore"] = -Infinity;
  };
  // 発令中の津波（見本の VTSE41）が一覧に 1 件。published を立てると載る。
  function dmdata() {
    const listed = { published: false };
    const listing = item("VTSE41", clock().wallTimeMs, "津波警報");
    const warning = { ...listing, xmlReport: { ...listing.xmlReport, head: { ...listing.xmlReport.head, eventId: "20110311144640" } } };
    https.handle = (url) => url.hostname === "data.api.dmdata.jp" ? xmlBody(readFileSync("test/fixtures/32-39_11_02_250206_VTSE41.xml"))
      : page(listed.published && url.searchParams.get("type") === "VTSE41,VTSE51,VTSE52" ? [warning] : []);
    return listed;
  }

  it("no list request before the start frame; a tsunami listed just before it is in the first list, shown and confirmed", async () => {
    hurry();
    const listed = dmdata();
    const { sockets } = await start(["telegram.earthquake"], () => null);
    const waited = clock().monotonicMs + 3_000;
    await until(() => clock().monotonicMs >= waited);
    expect(https.paths).toEqual([]);
    listed.published = true;
    sockets[0].send(startFrame(["telegram.earthquake"]));
    await until(() => whole() === null);
    expect([tsunamiLists(), shown()]).toEqual([1, 1]);
  });

  it("15 seconds without receiving starts the lists anyway: the value is shown, not confirmed, and the first connection asks once more", async () => {
    hurry();
    dmdata().published = true;
    const startedAt = clock().monotonicMs;
    const { sockets } = await start(["telegram.earthquake"], () => null);
    // 遅すぎる開始は tick の時刻で見る（実の時間で比べると、試験の process が止まった分だけ揺れる）。
    const deadline = clock().monotonicMs + 15_000, late: number[] = [], root = roots.root!, tick = root.tick.bind(root);
    vi.spyOn(root, "tick").mockImplementation((now = clock()) => { if (root["recoveryIo"] == null && now.monotonicMs >= deadline) late.push(now.monotonicMs); tick(now); });
    await until(() => https.paths.length > 0);
    expect(late).toEqual([]);
    expect(clock().monotonicMs - startedAt).toBeGreaterThanOrEqual(15_000);
    await until(() => roots.root!["recoveryNotBefore"] > -Infinity); // 起動の回の終わり
    expect([shown(), whole(), roots.root!["wanted"].has("U-T")]).toEqual([1, "startup", false]);
    sockets[0].send(startFrame(["telegram.earthquake"]));
    await until(() => roots.root!["wanted"].has("U-T"));
    await nextRound();
    await until(() => whole() === null);
    expect(tsunamiLists()).toBe(2);
  });

  // open は認証で断り、waiting は打ち切られるまで答えない。left は答えの出ていない要求。
  const deniedLists = () => { const left = new Set<string>();
    socket.list = async (status, signal) => status === "open" ? { kind: "authRejected" } : new Promise((settle) => {
      left.add(status);
      signal?.addEventListener("abort", () => { left.delete(status); settle({ kind: "failed", answered: false, retryAfterMs: null }); });
    });
    return left; };

  it("a first attempt denied by one socket list cuts the other request and ends the start without its answer; no list is requested", async () => {
    hurry();
    dmdata();
    const left = deniedLists(), startedAt = clock().monotonicMs;
    let error: unknown = null, leftAtEnd: number | null = null;
    void start(["telegram.earthquake"]).catch((rejected: unknown) => { error = rejected; leftAtEnd = left.size; });
    await until(() => clock().monotonicMs >= startedAt + 18_000);
    expect([https.paths, error instanceof Error && error.message, leftAtEnd]).toEqual([[], "dmdata authentication rejected", 0]);
  });

  // 繋ぎ直しは、close の後は 5 秒の timer を、過負荷の後は timer を通らずに始まる。どちらも host は残る。
  const oversized = () => JSON.stringify({ ...eewFrame, classification: "telegram.earthquake", head: { ...eewFrame.head, type: "VTSE41" },
    body: vtse41.toString("utf8") + " ".repeat(3 * 1024 * 1024) }); // 予約の枠 2 MiB を 1 通で越える津波の電文
  it.each([["a close", (ws: WebSocket) => ws.terminate(), "network"], ["an overload", (ws: WebSocket) => ws.send(oversized()), "mailboxRejectedByteLimit"]] as const)(
    "a reconnection denied after %s leaves the host running: no list at the denial, and 15 seconds still start the lists", async (_name, cut, reason) => {
      hurry();
      dmdata().published = true;
      const answered = https.handle!, startedAt = clock().monotonicMs;
      let listedAt: number | null = null;
      https.handle = (url) => { listedAt ??= clock().monotonicMs; return answered(url); };
      const { host, sockets, dirs } = await start(["telegram.earthquake"], () => null);
      const left = deniedLists(), answer = socket.list!, atDenial: number[] = []; // 3 つ目は起動から 15 秒の時計の確かめ
      socket.list = (status, signal) => { atDenial.push(https.paths.length); return answer(status, signal); };
      cut(sockets[0]);
      await until(() => shown() === 1);
      expect([atDenial.slice(0, 2), host.status().lastFailure, whole()]).toEqual([[0, 0], "authRejected", "disconnected"]);
      expect(listedAt! - startedAt).toBeGreaterThanOrEqual(15_000);
      if (reason !== "network") expect(await diagnostics(dirs.diagnosticDirectory)).toContain(reason);
      // 打ち切るのは一覧だけ。自分の socket の DELETE は打ち切られていない信号で出る。
      await host.stop();
      expect([left.size, socket.deleteAborted]).toEqual([0, false]);
    });

  it("after a malformed start the first processed report starts them once; a later start adds nothing; a reconnection uses the same signal", async () => {
    hurry();
    dmdata().published = true;
    const { host, sockets } = await start(["telegram.earthquake"], () => JSON.stringify({ type: "start", socketId: "7" }));
    await until(async () => (await snapshot(host.displayPort)).connection.state === "connected");
    expect(https.paths).toEqual([]);
    sockets[0].send(liveEew());
    await until(() => whole() === null);
    expect([tsunamiLists(), shown()]).toEqual([1, 1]);
    // 最初の接続の 2 巡目と、10 分ごとの突き合わせも同じきっかけで始まる。
    await nextRound();
    await until(() => tsunamiLists() === 2 && https.urls.some((url) => url.searchParams.has("classification")));
    sockets[0].terminate();
    await until(() => sockets.length === 2);
    await nextRound();
    expect(roots.root!["wanted"].size).toBe(0);
    sockets[1].send(liveEew());
    await until(() => tsunamiLists() === 3);
    // 繋ぎ直しの取り直しが始まった後（やり直しの印が空）に正しい start が来ても、もう 1 回は頼まない。
    sockets[1].send(startFrame(["telegram.earthquake"]));
    await until(() => host.status().classifications != null);
    expect(roots.root!["wanted"].size).toBe(0);
  });
});
