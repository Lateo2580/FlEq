import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { ServerResponse, get } from "node:http";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { startDisplayServer } from "../../src/http-sse/http-sse";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { baseInput, projected, quietLosses } from "./display-wire-fixture";

// P4-DISPLAY-CAPACITY-001 の T04（公開の保留）・T05（遅い客の切断）。新しい経路の SSE を startDisplayServer の実物で開き、
// 書いた字は ServerResponse の write で数える（client に届く前の、サーバーが書いた版）。

const WORKER = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null } as const;
const directories: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.allSettled(harnesses.splice(0).map((h) => h.root.diagnostics.flush()));
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

// 書いた字の記録と、試験が決める write の結果（controlled の response は書かずに false を返す。drain は試験が emit する）。
function recordWrites() {
  const written = new Map<ServerResponse, string[]>(), controlled = new Set<ServerResponse>(), opened: ServerResponse[] = [];
  const write = ServerResponse.prototype.write, flushHeaders = ServerResponse.prototype.flushHeaders;
  vi.spyOn(ServerResponse.prototype, "flushHeaders").mockImplementation(function (this: ServerResponse) { opened.push(this); flushHeaders.call(this); });
  vi.spyOn(ServerResponse.prototype, "write").mockImplementation(function (this: ServerResponse, ...args: Parameters<ServerResponse["write"]>) {
    const [chunk] = args;
    if (typeof chunk === "string") written.set(this, [...written.get(this) ?? [], chunk]);
    if (controlled.has(this)) return false;
    // 本物の write は呼ぶが結果は true にする（Windows の既定の highWaterMark 16 KiB で false を返し、試験の意図と別の blocked が立つため）。
    write.apply(this, args);
    return true;
  });
  // 書いた snapshot の id（heartbeat は数えない）。
  const ids = (response: ServerResponse) => (written.get(response) ?? []).flatMap((text) => /^event: snapshot\nid: (\d+)\n/.exec(text)?.[1] ?? []).map(Number);
  return { opened, controlled, ids };
}
function connect(port: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = get({ host: "127.0.0.1", port, path: "/api/display/wire/events", agent: false }, (response) => { response.resume(); response.on("error", () => {}); resolve(response); });
    request.on("error", reject);
  });
}
// 入出力を待つ（setTimeout は試験が偽の時計にしているので使わない）。
const turns = async (check: () => boolean) => { for (let index = 0; index < 2_000 && !check(); index++) await new Promise((resolve) => setImmediate(resolve)); };
async function snapshots() {
  const { input, old } = await baseInput();
  const views = { eew: input.eew, tsunami: input.tsunami, earthquake: input.earthquake, weatherCurrent: input.weatherCurrent, weatherTimeseries: input.weatherTimeseries,
    nankai: input.nankai, volcano: input.volcano, landslide: input.landslide, flood: input.flood, briefing: input.briefing, localBulletins: input.localBulletins,
    typhoon: input.typhoon };
  const base = projected(projectDisplayWire({ projection: input, views, confirmation: input.confirmation, notices: old.notices, removalLoss: quietLosses }, null)).snapshot;
  return (sequence: number): DisplayWireSnapshot => ({ ...base, sequence });
}

// 受入条件 P4-DC-AC04（表 §4.3・§4.4）。
describe("P4-DC-T04 acceptance: the publication hold", () => {
  it("(c)〜(e) hands a client joining in a hold the last published snapshot, publishes one window 1,000 ms after its first hold, and an urgent one at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { opened, ids } = recordWrites();
    const snapshot = await snapshots();
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    try {
      const a = await connect(server.port);
      await turns(() => opened.length === 1);
      const [first] = opened;
      server.publishWire(snapshot(1), true);
      server.publishWire(snapshot(2), false);
      expect(ids(first)).toEqual([1]);
      // (c) 保留中につないだ客には最後に公開した 1 通（1）を書き、保留（2）は先に公開しない。
      const b = await connect(server.port);
      await turns(() => opened.length === 2);
      const second = opened[1];
      expect([ids(first), ids(second)]).toEqual([[1], [1]]);
      // (e) 続く通常の更新は保留を置き換えるだけで期限を延ばさない。最初の保留から 1,000ms で最新（3）を全客に書く。
      vi.advanceTimersByTime(500);
      server.publishWire(snapshot(3), false);
      vi.advanceTimersByTime(499);
      expect(ids(first)).toEqual([1]);
      vi.advanceTimersByTime(1);
      expect([ids(first), ids(second)]).toEqual([[1, 3], [1, 3]]);
      // 発火の後の次の通常の更新は新しい窓（もう 1 回 1,000ms 以内）で公開する。
      vi.advanceTimersByTime(200);
      server.publishWire(snapshot(4), false);
      vi.advanceTimersByTime(600);
      server.publishWire(snapshot(5), false);
      vi.advanceTimersByTime(399);
      expect(ids(first)).toEqual([1, 3]);
      vi.advanceTimersByTime(1);
      expect(ids(first)).toEqual([1, 3, 5]);
      // (d) 保留中の緊急の更新は待たずに公開し、保留と timer を捨てる。6 の古い期限（1,000ms 後）に、後の保留（8）が前倒しで出ないこと
      // （取り消した timer が発火しない、AC04 (3)）を見る。8 は自分の窓の 1,000ms で出る。
      server.publishWire(snapshot(6), false);
      server.publishWire(snapshot(7), true);
      expect(ids(first)).toEqual([1, 3, 5, 7]);
      vi.advanceTimersByTime(500);
      server.publishWire(snapshot(8), false);
      vi.advanceTimersByTime(500);
      expect(ids(first)).toEqual([1, 3, 5, 7]);
      vi.advanceTimersByTime(500);
      expect([ids(first), ids(second)]).toEqual([[1, 3, 5, 7, 8], [1, 3, 5, 7, 8]]);
      // flushWire は保留が無ければ何もしない。
      server.flushWire();
      expect(ids(first)).toEqual([1, 3, 5, 7, 8]);
      for (const response of [a, b]) response.destroy();
    } finally {
      await server.close();
    }
  });

  // composition root の harness（host の配線は E0 発注 2）。表示の口を新しい経路の実物の server につなぐ。
  async function boot(server: Awaited<ReturnType<typeof startDisplayServer>>, startMs: number) {
    const path = mkdtempSync(join(tmpdir(), "fleq-dc-"));
    directories.push(path);
    let at = { wallTimeMs: startMs, monotonicMs: 1 };
    const calls: string[] = [], wires: DisplayWireSnapshot[] = [], flushing: (() => void)[] = [], flushed: (() => void)[] = [];
    const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "old"),
      diagnosticDirectory: join(path, "diagnostics") }, linkedUnitCodecs, { clock: () => at, notificationAdapter: manualAdapter().adapter,
      display: { publish: () => {}, publishWire: (snapshot, urgent) => { calls.push(urgent ? "urgent" : "held"); wires.push(snapshot); server.publishWire(snapshot, urgent); },
        flushWire: () => { for (const look of flushing) look(); calls.push("flush"); server.flushWire(); for (const look of flushed) look(); } } });
    harnesses.push(h);
    await startHarness(h, "dc", at);
    let sequence = 0;
    const send = (headType: string, xml: string) => submit(h, envelope("dc", headType, `dc-${++sequence}`, Buffer.from(xml), at, sequence));
    return { h, calls, wires, flushing, flushed, send, move: (ms: number) => { at = { wallTimeMs: at.wallTimeMs + ms, monotonicMs: at.monotonicMs + ms }; return at; } };
  }
  const VPBS50 = readFileSync("test/fixtures/82_01_01_260324_VPBS50.xml", "utf8");
  // 同じ系列の続報（Serial を進め、送信と報の時刻を 10 分後へ、見出しの字を替える）。
  const followUp = VPBS50.replace("<Serial>2</Serial>", "<Serial>3</Serial>").replace("2023-09-08T01:19:55Z", "2023-09-08T01:29:55Z")
    .replace(/2023-09-08T10:19:00\+09:00/g, "2023-09-08T10:29:00+09:00").replace("命に危険が及ぶ", "命の危険が及ぶ");
  const START = Date.parse("2023-09-08T10:20:00+09:00");

  it("(a) answers 409 for a held item's old revision and 200 for the revision of the next publication", async () => {
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    try {
      const t = await boot(server, START);
      const { opened, ids } = recordWrites();
      const stream = await connect(server.port);
      await turns(() => opened.length === 1);
      await t.send("VPBS50", VPBS50);
      server.flushWire();
      const shown = t.wires.at(-1)!, item = shown.current.briefing.delivery === "full" ? shown.current.briefing.wire.items[0] : null;
      expect(ids(opened[0]).at(-1)).toBe(shown.sequence);
      if (item == null) throw new Error("U-B item");
      t.move(600_000);
      await t.send("VPBS50", followUp);
      expect(t.calls.at(-1)).toBe("held");
      const ask = async (revision: string) => {
        const asked = t.h.root.requestDetail({ streamId: shown.streamId, detail: { unit: "U-B", part: "item", id: item.id, revision } });
        await t.h.settle();
        const response = await asked.response;
        asked.done();
        return response;
      };
      // 画面は保留の前の版（item.rev）のまま。owner の版は先に進んでいる。
      expect(await ask(item.rev)).toMatchObject({ kind: "error", reason: "versionChanged" });
      server.flushWire();
      const next = t.wires.at(-1)!, nextItem = next.current.briefing.delivery === "full" ? next.current.briefing.wire.items[0] : null;
      expect(ids(opened[0]).at(-1)).toBe(next.sequence);
      expect([nextItem?.id, nextItem?.rev === item.rev]).toEqual([item.id, false]);
      expect(await ask(nextItem!.rev)).toMatchObject({ kind: "ok", part: "item", id: item.id });
      stream.destroy();
    } finally {
      await server.close();
    }
  });

  // P4-DC2-T01（契約境界 P4-DC2-AC01、P4-DC2-D-RACE=A）: 次の公開から owner の照合までに同じ項目の続報が owner に入ると、取り直しも 409 で、続報の公開の版で開ける。
  it("P4-DC2-T01: a follow-up entering the owner before the retry makes it 409 with the follow-up's revision, and the follow-up's publication opens", async () => {
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    try {
      const t = await boot(server, START);
      const { opened, ids } = recordWrites();
      const stream = await connect(server.port);
      await turns(() => opened.length === 1);
      await t.send("VPBS50", VPBS50);
      server.flushWire();
      t.move(600_000);
      await t.send("VPBS50", followUp);
      server.flushWire();
      // 客に書いた最後の snapshot が続報の公開（B）で、その項目の rev で取り直す。
      const shown = t.wires.at(-1)!, item = shown.current.briefing.delivery === "full" ? shown.current.briefing.wire.items[0] : null;
      expect(ids(opened[0]).at(-1)).toBe(shown.sequence);
      if (item == null) throw new Error("U-B item");
      // 2 つ目の続報（Serial 4、さらに 10 分後）は mailbox に入れるだけ。submit も pump もしない（詳細の要求が先に pump して owner へ送る）。
      const second = VPBS50.replace("<Serial>2</Serial>", "<Serial>4</Serial>").replace("2023-09-08T01:19:55Z", "2023-09-08T01:39:55Z")
        .replace(/2023-09-08T10:19:00\+09:00/g, "2023-09-08T10:39:00+09:00").replace("命に危険が及ぶ", "命に危険の及ぶ");
      expect(t.h.root.mailbox.enqueue(envelope("dc", "VPBS50", "dc-race", Buffer.from(second), t.move(600_000), 3)).kind).toBe("accepted");
      const retry = async (revision: string) => {
        const asked = t.h.root.requestDetail({ streamId: shown.streamId, detail: { unit: "U-B", part: "item", id: item.id, revision } });
        await t.h.settle();
        const response = await asked.response;
        asked.done();
        return response;
      };
      const refused = await retry(item.rev);
      expect(refused).toMatchObject({ kind: "error", reason: "versionChanged" });
      expect([refused.revision == null, refused.revision === item.rev]).toEqual([false, false]);
      server.flushWire();
      const next = t.wires.at(-1)!, nextItem = next.current.briefing.delivery === "full" ? next.current.briefing.wire.items[0] : null;
      expect([ids(opened[0]).at(-1), nextItem?.id, nextItem?.rev]).toEqual([next.sequence, item.id, refused.revision]);
      expect(await retry(nextItem!.rev)).toMatchObject({ kind: "ok", part: "item", id: item.id });
      stream.destroy();
    } finally {
      await server.close();
    }
  });

  it("(b) publishes the held update at the shutdown completion after an owner stopped first, and no publication follows the close", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    let closed = false;
    try {
      const t = await boot(server, START);
      const { opened, ids } = recordWrites();
      const stream = await connect(server.port);
      await turns(() => opened.length === 1);
      // owner が 1 つ先に止まり、監視が worker を stopped にする（U-B の owner は動いたまま）。
      t.h.root.ownerFailed("urgent", new Error("stopped"));
      t.h.root.setWorker(t.h.root.monitorOwners(t.move(1_000)));
      await t.h.settle();
      await t.send("VPBS50", VPBS50);
      server.flushWire();
      const before = t.calls.length;
      // root が flushWire を呼ぶ直前と直後の、書いた版・最後に射影した版・書いた数・偽の timer の数。
      const looks: Readonly<{ written: number | undefined; last: number | undefined; count: number; timers: number }>[] = [];
      const look = () => looks.push({ written: ids(opened[0]).at(-1), last: t.wires.at(-1)?.sequence, count: ids(opened[0]).length, timers: vi.getTimerCount() });
      t.flushing.push(look); t.flushed.push(look);
      // 停止の要求（U-B の記録は停止の確定で期限を過ぎ、その差分〔expired、待つ側〕が保留に入る）。直後に注入の時計を段の期限の先へ進めるので、各段は
      // timer を張らずに期限切れで進み、偽の時計は進まない（保留の 1,000ms の timer は停止の完了まで発火しない）。
      let stopped = false;
      void t.h.root.shutdownRuntime(0, t.move(3 * 86_400_000)).then(() => { stopped = true; });
      t.move(600_000);
      for (let index = 0; index < 200 && !stopped; index++) await t.h.settle();
      expect([stopped, t.h.root.state.shutdown.stage]).toEqual([true, "completed"]);
      const calls = t.calls.slice(before);
      expect(calls.indexOf("flush")).toBeGreaterThan(calls.indexOf("held"));
      expect(calls.indexOf("held")).toBeGreaterThanOrEqual(0);
      // flushWire の直前は送った版が保留中の版より古く、保留の timer が 1 つある。直後は一致し、書いた数が 1 増え、保留の timer は取り消されている。
      const [atStart, atEnd] = looks;
      expect([looks.length, (atStart.written ?? 0) < (atStart.last ?? 0)]).toEqual([2, true]);
      expect([atEnd.written === atEnd.last, atEnd.count - atStart.count, atStart.timers - atEnd.timers]).toEqual([true, 1, 1]);
      stream.destroy();
      await server.close();
      closed = true;
      // close の後に偽の時計を進めても、新しい経路の公開（snapshot の直列化）は起きない。
      const stringify = vi.spyOn(JSON, "stringify");
      vi.advanceTimersByTime(5_000);
      expect(stringify.mock.calls.filter(([value]) => t.wires.includes(value))).toEqual([]);
    } finally {
      if (!closed) await server.close();
    }
  });
});

// 契約境界 P4-DC-AC05（O11:6 の SSE の側、表 §5）。write は書かずに false を返し、drain は試験が出す。
describe("P4-DC-T05 contractBoundary: slow clients", () => {
  async function open(clients: number) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const record = recordWrites();
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    const streams: IncomingMessage[] = [];
    for (let index = 0; index < clients; index++) streams.push(await connect(server.port));
    await turns(() => record.opened.length === clients);
    const snapshot = await snapshots();
    let sequence = 0, now = 0;
    const publish = () => server.publishWire(snapshot(++sequence), true);
    const to = (ms: number) => { vi.advanceTimersByTime(ms - now); now = ms; };
    return { server, streams, ...record, publish, to, close: async () => { for (const stream of streams) stream.destroy(); await server.close(); } };
  }

  it("keeps a client that drains before every next publication even though every write returns false", async () => {
    const t = await open(1);
    const [slow] = t.opened;
    t.controlled.add(slow);
    try {
      for (let at = 0; at <= 6_000; at += 500) { t.to(at); t.publish(); t.to(at + 400); slow.emit("drain"); }
      t.to(12_000);
      expect([slow.destroyed, t.ids(slow)]).toEqual([false, Array.from({ length: 13 }, (_, index) => index + 1)]);
    } finally { await t.close(); }
  });

  it("cuts a client whose waiting snapshot keeps being overwritten 5 s after the first overwrite", async () => {
    const t = await open(1);
    const [slow] = t.opened;
    t.controlled.add(slow);
    try {
      t.publish();
      t.to(300); t.publish();
      t.to(600); t.publish();
      for (let at = 800; at < 5_600; at += 200) { t.to(at); slow.emit("drain"); t.to(at + 50); t.publish(); t.to(at + 100); t.publish(); }
      t.to(5_599);
      expect(slow.destroyed).toBe(false);
      t.to(5_600);
      expect(slow.destroyed).toBe(true);
    } finally { await t.close(); }
  });

  it("keeps a client that skipped a version once and then drains without overwrites (the skip clears on the next drain)", async () => {
    const t = await open(1);
    const [slow] = t.opened;
    t.controlled.add(slow);
    try {
      // t=0 に A を書いて false、B を待ちに置き、C で上書き（版の飛びの始まり 10ms）。以後 20ms ごとの drain の直前に 1 通ずつ来て毎回書けて false。
      t.publish();
      t.to(5); t.publish();
      t.to(10); t.publish();
      for (let at = 20; at <= 6_000; at += 20) { t.to(at); slow.emit("drain"); t.to(at + 19); t.publish(); }
      t.to(6_100);
      expect(slow.destroyed).toBe(false);
      expect(t.ids(slow).at(-1)).toBe(t.ids(slow).length + 1);
    } finally { await t.close(); }
  });

  it("cuts a client whose one write never drains 5 s later", async () => {
    const t = await open(1);
    const [stuck] = t.opened;
    t.controlled.add(stuck);
    try {
      t.publish();
      t.to(4_999);
      expect(stuck.destroyed).toBe(false);
      t.to(5_000);
      expect(stuck.destroyed).toBe(true);
    } finally { await t.close(); }
  });

  it("keeps a healthy client whose big snapshot returned false and drained 20 ms later", async () => {
    const t = await open(1);
    const [healthy] = t.opened;
    t.controlled.add(healthy);
    try {
      t.publish();
      t.to(20); healthy.emit("drain");
      t.controlled.delete(healthy); // 排出した後の健康な客は書ける
      t.publish();
      t.to(12_000);
      expect([healthy.destroyed, t.ids(healthy)]).toEqual([false, [1, 2]]);
    } finally { await t.close(); }
  });

  it("keeps writing to the other clients while one client is blocked (spec:1405)", async () => {
    const t = await open(2);
    const [stuck, other] = t.opened;
    t.controlled.add(stuck);
    try {
      t.publish();
      t.to(1_000); t.publish();
      t.to(2_000); t.publish();
      expect([t.ids(stuck), t.ids(other), stuck.destroyed]).toEqual([[1], [1, 2, 3], false]);
    } finally { await t.close(); }
  });
});

// P4-DISPLAY-CLOSE-FLUSH-001 の T02（受入条件 P4-DCF-AC02、表 §1 の S4）・T03（契約境界 P4-DCF-AC03、表 §3）。閉じる前の settleWire。
// http-sse が読む時計（node:perf_hooks の performance）を T03 で差し替える。import は既存の行を動かさないため describe の前に置く（宣言は巻き上がる）。
import { performance } from "node:perf_hooks";
describe("P4-DCF-T02・T03: settleWire before the close", () => {
  it("P4-DCF-T02・P4-DCF2-T01 (P4-DCF-AC02・P4-DCF2-AC01): a reading client receives the small snapshot that waited behind a 2 MB one, written before settleWire ends", async () => {
    const snapshot = await snapshots();
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    // 本物の write の結果を記録するだけ（2 MB の write はどの OS の既定の highWaterMark でも false を返し、次の 1 通は待ちに入る）。
    const results: boolean[] = [], write = ServerResponse.prototype.write;
    // secondCallbackAtSettle は照合に使う（settleWire が戻った時に版 2 の書き込みが終わっている、P4-DCF2-AC01 (7)）。ほかの値は落ちたときに欠落の場所を絞る参考（callback の ok は OS が引き受けたことまでで、客が読んだことは言わない）。
    const seen: { response?: ServerResponse; secondText?: string; secondCallback?: string; secondCallbackAtSettle?: string; writableLengthAtClose?: number } = {};
    vi.spyOn(ServerResponse.prototype, "write").mockImplementation(function (this: ServerResponse, ...args: Parameters<ServerResponse["write"]>) {
      seen.response = this;
      const second = typeof args[0] === "string" && args[0].startsWith("event: snapshot\nid: 2\n");
      if (second) seen.secondText = args[0];
      const ok = second ? write.call(this, args[0], "utf8", (error: Error | null | undefined) => { seen.secondCallback = error == null ? "ok" : String(error); }) : write.apply(this, args);
      results.push(ok); return ok;
    });
    let shut = false;
    try {
      const stream = await connect(server.port);
      const socket = stream.socket, raw: Buffer[] = [];
      // 客の http の parser に渡る前の生の bytes（listener を並べるだけで流れは変えない）。
      socket.on("data", (chunk: Buffer) => { raw.push(chunk); });
      let text = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => { text += chunk; });
      const closed = new Promise((done) => stream.on("close", done));
      server.publishWire({ ...snapshot(1), streamId: "x".repeat(2_000_000) }, true);
      server.publishWire(snapshot(2), true);
      expect(results).toEqual([false]);
      await server.settleWire();
      seen.writableLengthAtClose = seen.response?.writableLength; seen.secondCallbackAtSettle = seen.secondCallback;
      await server.close();
      shut = true;
      await closed;
      // 空行まで届いた snapshot の event だけを数え、画面と同じく data を JSON として読む（screen/host.test.ts の listen と同じ読み方）。
      const received = text.split("\n\n").slice(0, -1).flatMap((block) => { const data = /^data: (.*)$/m.exec(block)?.[1]; return data != null && /^event: snapshot$/m.test(block) ? [JSON.parse(data).sequence] : []; });
      // 版 2 は 1 回の write なので chunked の 1 つの chunk（長さの 16 進・CRLF・本文・CRLF）として生の bytes に並ぶ。枠ごと探して、版 2 が 1 つの chunk のまま全部届いたかを見る。
      const secondChunk = seen.secondText == null ? null : `${Buffer.byteLength(seen.secondText).toString(16)}\r\n${seen.secondText}\r\n`;
      const observed = { secondWritten: seen.secondText != null, secondCallbackAtSettle: seen.secondCallbackAtSettle ?? "not called", secondCallback: seen.secondCallback ?? "not called",
        writableLengthAtClose: seen.writableLengthAtClose, secondInRawBytes: secondChunk != null && Buffer.concat(raw).includes(secondChunk), clientBytesRead: socket.bytesRead, clientTextBytes: Buffer.byteLength(text) };
      expect(received, JSON.stringify(observed)).toEqual([1, 2]);
      expect(observed.secondCallbackAtSettle, JSON.stringify(observed)).toBe("ok");
    } finally {
      if (!shut) await server.close();
    }
  });

  it("P4-DCF-T03 (P4-DCF-AC03): waits for blocked clients until 2,000 ms or stopByMs, not past a passed limit, and ends early on their drain", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { opened, controlled, ids } = recordWrites();
    const snapshot = await snapshots();
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER });
    const streams = [await connect(server.port), await connect(server.port)];
    await turns(() => opened.length === 2);
    const [slow, other] = opened;
    // 偽の時計と同じだけ進める。
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const advance = (ms: number) => { vi.advanceTimersByTime(ms); now += ms; };
    let ended = false, seen: number[] = [];
    const settle = (stopByMs?: number) => { ended = false; void server.settleWire(stopByMs).then(() => { ended = true; seen = ids(slow); }); };
    const still = async () => { for (let index = 0; index < 20; index++) await new Promise((resolve) => setImmediate(resolve)); return ended; };
    try {
      // (e) どの客も blocked でなければ、timer を張らず時計を進めずに終わる。
      let timers = vi.getTimerCount();
      settle();
      await turns(() => ended);
      expect([ended, vi.getTimerCount()]).toEqual([true, timers]);
      controlled.add(slow);
      server.publishWire(snapshot(1), true);
      server.publishWire(snapshot(2), true);
      // (a) 期限は 2,000ms。客は切らず、ほかの客は公開の版を書かれている。
      settle();
      advance(1_999);
      expect(await still()).toBe(false);
      advance(1);
      await turns(() => ended);
      expect([ended, slow.destroyed, ids(slow), ids(other)]).toEqual([true, false, [1], [1, 2]]);
      // (b) stopByMs が 2,000ms より近ければ stopByMs まで。
      settle(now + 500);
      advance(499);
      expect(await still()).toBe(false);
      advance(1);
      await turns(() => ended);
      expect(ended).toBe(true);
      // (d) 過ぎた stopByMs では timer を張らず時計を進めずに終わる。
      timers = vi.getTimerCount();
      settle(now - 1);
      await turns(() => ended);
      expect([ended, vi.getTimerCount()]).toEqual([true, timers]);
      // (c) drain の後に待ちを書いてまた blocked なら待ち続け、次の drain で blocked でなくなれば期限の前に終わる。終わる前に待ちの版が書かれている。
      settle();
      slow.emit("drain");
      expect(await still()).toBe(false);
      controlled.delete(slow);
      slow.emit("drain");
      await turns(() => ended);
      expect([ended, seen, slow.destroyed]).toEqual([true, [1, 2], false]);
    } finally {
      for (const stream of streams) stream.destroy();
      await server.close();
    }
  });
});
