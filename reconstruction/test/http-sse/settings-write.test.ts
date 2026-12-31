import { connect } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

import { startDisplayServer } from "../../src/http-sse/http-sse";

// P4-SET-T01 contractBoundary (P4-SET-AC01・RES-01・RES-02): 本物の表示の server へ、header を自分で書いて送る（同じ header が 2 つの要求と、本文を閉じない要求を作るため）。
type Options = Parameters<typeof startDisplayServer>[0];
type Settings = NonNullable<Options["settings"]>;
type Answer = Readonly<{ status: number; head: string; body: string }>;

const servers: Awaited<ReturnType<typeof startDisplayServer>>[] = [];
afterEach(async () => { for (const server of servers.splice(0)) { server.server.closeAllConnections(); await server.close(); } });

async function serve(settings: Settings | undefined, host: Options["host"] = "127.0.0.1") {
  const server = await startDisplayServer({ host, port: 0, worker: { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null }, settings });
  servers.push(server);
  return server;
}
const saving = (save: Settings["save"] = async () => "saved") => { const spy = vi.fn(save); return { settings: { waiting: 0, save: spy } satisfies Settings, spy }; };

const PATH = "/api/display/settings", BODY = '{"key":"displayScale","value":80}', JSON_TYPE = "Content-Type: application/json";
const origin = (port: number) => `Origin: http://127.0.0.1:${port}`;
function send(port: number, body: string, headers: readonly string[] = [origin(port), JSON_TYPE], { method = "POST", path = PATH, length = Buffer.byteLength(body) } = {}) {
  let text = "";
  const socket = connect(port, "127.0.0.1", () => socket.write([`${method} ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Content-Length: ${length}`, "Connection: close", ...headers, "", body].join("\r\n")));
  const answer = new Promise<Answer>((resolve, reject) => {
    socket.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; }).on("error", reject);
    socket.on("close", () => { const at = text.indexOf("\r\n\r\n"); resolve({ status: Number(text.split(" ")[1]), head: text.slice(0, at), body: text.slice(at + 4).replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/g, "") }); });
  });
  return { answer, socket };
}
const result = async (sent: ReturnType<typeof send>) => { const { status, head, body } = await sent.answer; expect(head).not.toMatch(/access-control-/i); return [status, JSON.parse(body)]; };

it("P4-SET-T01: 送り元・本文の種類・本文の形のどれかが外れた要求は、保存を 1 度も呼ばずに断る", async () => {
  const { settings, spy } = saving(), { port } = await serve(settings), own = origin(port);
  const rejected: [string, number, string, string, readonly string[]][] = [
    ...([["Origin が無い", [JSON_TYPE]], ["null", ["Origin: null", JSON_TYPE]], ["別の origin", ["Origin: http://example.com", JSON_TYPE]], ["別の port", [`Origin: http://127.0.0.1:${port + 1}`, JSON_TYPE]],
      ["Host と違う名前", [`Origin: http://localhost:${port}`, JSON_TYPE]], ["Origin が 2 つ（合う物が先）", [own, "Origin: http://example.com", JSON_TYPE]], ["Origin が 2 つ（合う物が後）", ["Origin: http://example.com", own, JSON_TYPE]],
    ] as const).map(([name, headers]): [string, number, string, string, readonly string[]] => [name, 403, "originRejected", BODY, headers]),
    ...([["種類が無い", [own]], ["text/plain", [own, "Content-Type: text/plain"]], ["種類が 2 つ（合う物が先）", [own, JSON_TYPE, "Content-Type: text/plain"]], ["種類が 2 つ（合う物が後）", [own, "Content-Type: text/plain", JSON_TYPE]],
    ] as const).map(([name, headers]): [string, number, string, string, readonly string[]] => [name, 415, "contentTypeRejected", BODY, headers]),
    ["1,025 byte", 413, "bodyTooLarge", `{"key":"${"x".repeat(1_005)}","value":1}`, [own, JSON_TYPE]],
    ...['{"key":"displayScale"}', '{"value":80}', '{"key":1,"value":80}', '{"key":"displayScale","value":80,"more":1}', '{"value":80,"key":"displayScale"}', '{"key":"displayScale", "value":80}',
      '{"key":"tsunamiBlink","key":"displayScale","value":80}', '{"key":"displayScale","value":50,"value":80}', "{", "null", ""].map((body): [string, number, string, string, readonly string[]] => [body, 400, "invalidSetting", body, [own, JSON_TYPE]]),
  ];
  expect(Buffer.byteLength(rejected.find(([name]) => name === "1,025 byte")![3])).toBe(1_025);
  for (const [name, status, reason, body, headers] of rejected) expect(await result(send(port, body, headers)), name).toEqual([status, { reason }]);
  expect(spy).not.toHaveBeenCalled();
  // 1,024 byte ちょうどと、種類の後ろの charset・大文字は受ける。
  const full = `{"key":"${"x".repeat(1_004)}","value":1}`;
  expect(await result(send(port, full))).toEqual([200, { result: "saved" }]);
  expect(await result(send(port, BODY, [own, "Content-Type: Application/JSON; charset=utf-8"]))).toEqual([200, { result: "saved" }]);
  expect(spy.mock.calls).toEqual([["x".repeat(1_004), 1], ["displayScale", 80]]);
});

it("P4-SET-T01: 接続元が 127.0.0.1 でない要求は 403", async () => {
  const { settings, spy } = saving(), { port, server } = await serve(settings);
  // 同じ機械のほかの住所からの接続は、住所の持ち方が機械ごとに違うので、受けた接続の住所だけを替える。
  server.prependListener("connection", (socket) => { Object.defineProperty(socket, "remoteAddress", { value: "192.0.2.1" }); });
  expect(await result(send(port, BODY))).toEqual([403, { reason: "originRejected" }]);
  expect(spy).not.toHaveBeenCalled();
});

it("P4-SET-T01: 本文を閉じない要求は 2 秒で終わり、途中で切れた要求の後も、次の要求を受ける", async () => {
  const { settings, spy } = saving(), { port } = await serve(settings);
  const cut = send(port, BODY.slice(0, 9), undefined, { length: BODY.length });
  await vi.waitFor(() => expect(cut.socket.bytesWritten).toBeGreaterThan(0));
  cut.socket.destroy();
  const from = performance.now();
  expect(await result(send(port, BODY.slice(0, 9), undefined, { length: BODY.length }))).toEqual([408, { reason: "bodyTimeout" }]);
  expect(performance.now() - from).toBeGreaterThanOrEqual(1_990);
  expect(performance.now() - from).toBeLessThan(5_000);
  expect(spy).not.toHaveBeenCalled();
  expect(await result(send(port, BODY))).toEqual([200, { result: "saved" }]);
});

it("P4-SET-T01: 届いた順に渡し、保存の終わっていない 8 件を越えた分は 429。切れた要求も、開き直した server でも数え続ける", async () => {
  const ends: ((value: Awaited<ReturnType<Settings["save"]>>) => void)[] = [];
  const { settings, spy } = saving(() => new Promise((done) => { ends.push(done); })), { port } = await serve(settings);
  const sent: ReturnType<typeof send>[] = [];
  for (let index = 0; index < 8; index++) {
    sent.push(send(port, `{"key":"displayScale","value":${index}}`));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(index + 1));
  }
  expect(spy.mock.calls.map(([, value]) => value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  sent[7].socket.destroy();
  await sent[7].answer;
  const reopened = await serve(settings);
  for (const at of [port, reopened.port]) expect(await result(send(at, BODY))).toEqual([429, { reason: "busy" }]);
  expect(spy).toHaveBeenCalledTimes(8);
  // 口の答えの種類ごとの status。1 件が終わると、次の 1 件が入る。
  ends[0]("saved"); ends[1]("invalid"); ends[2]("failed"); ends[3]("unavailable");
  expect(await Promise.all(sent.slice(0, 4).map(result))).toEqual([[200, { result: "saved" }], [400, { reason: "invalidSetting" }], [500, { reason: "saveFailed" }], [503, { reason: "unavailable" }]]);
  const next = send(port, BODY);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(9));
  ends.slice(4).forEach((end) => end("saved"));
  expect(await result(next)).toEqual([200, { result: "saved" }]);
});

it("P4-SET-T01: 口の無い起動・測定用の IPv4 の起動の POST と、ほかの経路の POST・ほかの method は 405", async () => {
  const { settings, spy } = saving(), { port } = await serve(settings);
  const refused = [405, { reason: "methodNotAllowed" }];
  for (const at of [(await serve(undefined)).port, (await serve(settings, { measurementAddress: "127.0.0.1" })).port]) expect(await result(send(at, BODY))).toEqual(refused);
  for (const [method, path] of [["POST", "/healthz"], ["PUT", PATH], ["OPTIONS", PATH]]) expect(await result(send(port, BODY, undefined, { method, path })), `${method} ${path}`).toEqual(refused);
  expect(spy).not.toHaveBeenCalled();
});
