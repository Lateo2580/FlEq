import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:http";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { formatJst } from "../../src/display/screen/time";
import { warningsOf } from "../../src/display/screen/warnings";
import { startDisplayServer } from "../../src/http-sse/http-sse";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { projectSnapshot } from "../../src/view-projector/view-projector";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { decode, projectionInput, received, startup, step } from "../snapshot-sse/projection-fixture";
import { renderWire } from "./wire-client"; import { quietLosses } from "./display-wire-fixture";

// 旧の射影の戻り値を unchanged に固定する境界（P4-DW-T08）。各試験の前に戻す。
const forced = vi.hoisted(() => ({ unchanged: false, sizes: [] as (readonly [counted: number, serialized: number])[] })); // sizes は旧の射影が数えた byte と、直列化した byte（P4-NTM-T02）
vi.mock("../../src/view-projector/view-projector", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/view-projector/view-projector")>();
  return { ...actual, projectSnapshot: (...args: Parameters<typeof actual.projectSnapshot>) => {
    const result = actual.projectSnapshot(...args);
    if (result.kind === "projected") forced.sizes.push([result.utf8Bytes, Buffer.byteLength(JSON.stringify(result.snapshot))]);
    return forced.unchanged ? { kind: "unchanged" as const, state: result.state, diagnostics: result.diagnostics } : result;
  } };
});

const directories: string[] = [];
const harnesses: Harness[] = [];
beforeEach(() => { forced.unchanged = false; forced.sizes = []; });
afterEach(async () => {
  forced.unchanged = false;
  await Promise.allSettled(harnesses.splice(0).map((h) => h.root.diagnostics.flush()));
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
const VXSE43 = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
// 震源名だけが変わる続報（Serial を 1 つ進め、送信の時刻を 1 秒後へ）。
const renamed = (serial: number, name: string) => VXSE43.replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`)
  .replace(/<Name>豊後水道<\/Name>/, `<Name>${name}</Name>`).replace("2024-04-17T14:14:59Z", `2024-04-17T14:15:0${serial}Z`);

async function boot(server?: Awaited<ReturnType<typeof startDisplayServer>>, startAt = "2024-04-17T23:15:00+09:00") {
  const path = mkdtempSync(join(tmpdir(), "fleq-dw-"));
  directories.push(path);
  let at = { wallTimeMs: Date.parse(startAt), monotonicMs: 1 };
  const published: DisplaySnapshot[] = [], wires: DisplayWireSnapshot[] = [];
  const h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "old"),
    diagnosticDirectory: join(path, "diagnostics") }, linkedUnitCodecs, { clock: () => at, notificationAdapter: manualAdapter().adapter,
    display: { publish: (snapshot) => { published.push(snapshot); server?.publish(snapshot); },
      publishWire: (snapshot, urgent) => { wires.push(snapshot); server?.publishWire(snapshot, urgent); }, flushWire: () => server?.flushWire() } });
  harnesses.push(h);
  await startHarness(h, "dw", at);
  let sequence = 0;
  const send = (xml: string, headType = "VXSE43") => submit(h, envelope("dw", headType, `dw-${++sequence}`, Buffer.from(xml), at, sequence));
  return { h, published, wires, send, move: (ms: number) => { at = { wallTimeMs: at.wallTimeMs + ms, monotonicMs: at.monotonicMs + ms }; return at; } };
}
type Stream = { response: IncomingMessage; frames: string[] };
function open(port: number, path: string): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const request = get({ host: "127.0.0.1", port, path, agent: false }, (response) => {
      const stream: Stream = { response, frames: [] };
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) { stream.frames.push(buffer.slice(0, end)); buffer = buffer.slice(end + 2); }
      });
      response.on("error", () => {});
      resolve(stream);
    });
    request.on("error", reject);
  });
}
const dataOf = (frame: string) => frame.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
const until = async (check: () => boolean) => { for (let index = 0; index < 200 && !check(); index++) await new Promise((resolve) => setTimeout(resolve, 5)); };

// 受入条件 P4-DW-AC01（新しい経路）。
describe("P4-DW-T08 acceptance: the new path", () => {
  it("carries the twelve domains and the common part, and the follow-up with a new hypocenter name publishes on both paths", async () => {
    const t = await boot();
    await t.send(VXSE43);
    const first = t.wires.at(-1)!;
    expect(Object.keys(first.current)).toEqual(["eew", "tsunami", "earthquake", "weatherCurrent", "weatherTimeseries", "nankai", "volcano", "landslide", "flood", "briefing",
      "localBulletins", "typhoon"]);
    for (const [key, domain] of Object.entries(first.current))
      expect(Object.keys(domain)).toEqual(["eew", "tsunami", "earthquake"].includes(key) ? ["unit", "contentRevision", "items", "wire", "cards"]
        : ["unit", "contentRevision", "items", "delivery", "wire", "cards", ...key === "weatherCurrent" ? ["nationalReportMs"] : []]);
    expect(JSON.stringify(first.current)).not.toContain('"view"');
    expect(first.current.eew.wire.cards[0]).toMatchObject({ letter: "A", hypo: { text: "豊後水道" } });
    expect(renderWire(first)).toEqual({ kind: "rendered", sequence: first.sequence });
    expect(renderWire({ ...first, schemaVersion: 1 })).toEqual({ kind: "unsupported", version: 1 });
    // カードの ref をそのまま詳細の要求にすると、urgent の owner が同じ式で作り直した rev と合って 1 ページを返す（P4-DW-AC08）。
    const ref = first.current.eew.wire.cards[0].ref;
    const asked = t.h.root.requestDetail({ streamId: first.streamId, detail: { unit: "U-E", part: "areas", id: ref.id, revision: ref.rev, page: 0 } });
    await t.h.settle();
    expect(await asked.response).toMatchObject({ kind: "ok", part: "areas", id: ref.id, revision: ref.rev, itemCount: 9, omitted: [] });
    asked.done();
    const [old, wired] = [t.published.length, t.wires.length];
    await t.send(renamed(2, "四国沖"));
    // 受信の step と保存の完了の step で、どちらの経路も公開する。
    expect(t.published.length).toBeGreaterThan(old);
    expect(t.wires.length).toBeGreaterThan(wired);
    expect(t.wires.at(-1)!.current.eew.wire.cards[0].hypo?.text).toBe("四国沖");
  });

  it("publishes the new path from its own previous snapshot while the old projector is held at unchanged", async () => {
    const t = await boot();
    await t.send(VXSE43);
    forced.unchanged = true;
    const [old, wired] = [t.published.length, t.wires.length];
    await t.send(renamed(2, "四国沖"));
    expect(t.published.length).toBe(old);
    expect(t.wires.length).toBeGreaterThan(wired);
    expect(t.wires[wired].sequence).toBe(t.wires[wired - 1].sequence + 1);
    expect(t.wires.at(-1)!.current.eew.wire.cards[0].hypo?.text).toBe("四国沖");
  });

  // 実際の不具合の再発防止（ヘルツ H1）: 停止の確定（finalizeDone）で失効した EEW の表示差分は publisher の射影に渡らない。次の公開で
  // view を記録と照らし、失効したカードと区域を消す。
  it("drops an EEW that expires inside the shutdown finalization from the next publication", async () => {
    const t = await boot();
    await t.send(VXSE43);
    expect(t.wires.at(-1)!.current.eew.wire.cards).toHaveLength(1);
    const stopAt = t.move(600_000);
    await t.h.root.shutdownRuntime(0, stopAt);
    await t.h.settle();
    const last = t.wires.at(-1)!;
    expect(t.h.root.state.mirror["U-E"].view.unit === "U-E" && t.h.root.state.mirror["U-E"].view.current).toEqual([]);
    expect([last.current.eew.wire.cards, last.current.eew.wire.composites, last.current.eew.wire.omitted]).toEqual([[], [[]], 0]);
  });

  // 実際の不具合の再発防止 P4-DV-T06（台帳 147、保護 3 分野）: 包みの件数の見出しも新しい経路の差分から数えるので、停止の確定で回収した EEW を数えない。
  it("counts no active EEW in the items after the shutdown finalization collects it", async () => {
    const t = await boot();
    await t.send(VXSE43);
    expect(t.wires.at(-1)!.current.eew.items[0].activeCount).toBe(1);
    const stopAt = t.move(600_000);
    await t.h.root.shutdownRuntime(0, stopAt);
    await t.h.settle();
    expect(t.wires.at(-1)!.current.eew.items[0].activeCount).toBe(0);
  });

  // 本契約の後は 12 分野とも新しい経路に載るので、旧だけが変わる受信の step は組めない（表 §5.4）。旧の射影の入力だけを変え、新しい経路の入力
  // （差分・views・共通部）が前と同じ step で、旧が projected でも新しい経路は unchanged（P4-DW-T08 の条文、P4-DV-AC07 (3)）。
  it("does not publish the new path for a step that changes only the old projector's input", async () => {
    const at = { wallTimeMs: Date.parse("2026-06-05T17:00:00+09:00"), monotonicMs: 1 };
    const started = await startup(at);
    const before = projectionInput(started, at.wallTimeMs);
    const old = projectSnapshot(before, null);
    const views = { eew: before.eew, tsunami: before.tsunami, earthquake: before.earthquake, weatherCurrent: before.weatherCurrent, weatherTimeseries: before.weatherTimeseries,
      nankai: before.nankai, volcano: before.volcano, landslide: before.landslide, flood: before.flood, briefing: before.briefing, localBulletins: before.localBulletins,
      typhoon: before.typhoon };
    const first = projectDisplayWire({ projection: before, views, confirmation: before.confirmation, notices: old.state.notices, removalLoss: quietLosses }, null);
    const next = await step(started.state, received(started.state.runId, decode("81_02_01_260605_VPWP50_high_severity", "VPWP50"), { ...at, wallTimeMs: at.wallTimeMs + 1000 }));
    // 旧の射影には U-F の変わった step を渡す。
    const after = { ...projectionInput(next, at.wallTimeMs + 1000), persistence: before.persistence, generatedAt: before.generatedAt };
    const oldNext = projectSnapshot(after, old.state);
    expect(oldNext.kind).toBe("projected");
    const wireNext = projectDisplayWire({ projection: { ...before, displayChanges: [] }, views, confirmation: before.confirmation, notices: old.state.notices, removalLoss: quietLosses }, first.state);
    expect(wireNext.kind).toBe("unchanged");
  });

  it("serves /events byte for byte as the projector's output, and the new SSE path with one serialization per publish", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null } });
    let left: number;
    try {
      const [events, wireA, wireB] = await Promise.all([open(server.port, "/events"), open(server.port, "/api/display/wire/events"), open(server.port, "/api/display/wire/events")]);
      const t = await boot(server);
      const stringify = vi.spyOn(JSON, "stringify");
      await t.send(VXSE43);
      // 待つ側の公開（P4-DC-AC04）は保留に入るので出してから比べる。比べる相手は最後に書かれた snapshot、直列化は書いた公開ごとに 1 回（P4-DC-AC08 (4)）。
      server.flushWire();
      const written = t.wires.filter((wire) => stringify.mock.calls.some(([value]) => value === wire));
      const wireCalls = written.map((wire) => stringify.mock.calls.filter(([value]) => value === wire).length);
      stringify.mockRestore();
      const lastWritten = written.at(-1)!;
      const last = (stream: Stream) => stream.frames.length === 0 ? null : dataOf(stream.frames.at(-1)!);
      await until(() => last(events) === JSON.stringify(t.published.at(-1)) && last(wireA) === JSON.stringify(lastWritten) && last(wireB) === last(wireA));
      expect(dataOf(events.frames.at(-1)!)).toBe(JSON.stringify(t.published.at(-1)));
      expect(dataOf(wireA.frames.at(-1)!)).toBe(JSON.stringify(lastWritten));
      expect(dataOf(wireB.frames.at(-1)!)).toBe(dataOf(wireA.frames.at(-1)!));
      expect(wireCalls).toEqual(written.map(() => 1));
      // heartbeat は旧の /events と同じ 15 秒ごとに、新しい経路にも同じ形で来る。
      const beats = (stream: Stream) => stream.frames.filter((frame) => frame.startsWith("event: heartbeat")).length;
      const [oldBeats, wireBeats] = [beats(events), beats(wireA)];
      vi.advanceTimersByTime(15_000);
      await until(() => beats(events) > oldBeats && beats(wireA) > wireBeats);
      const beat = JSON.parse(dataOf(wireA.frames.filter((frame) => frame.startsWith("event: heartbeat")).at(-1)!));
      expect(beat).toMatchObject({ worker: { state: "healthy" }, latestVersion: { sequence: lastWritten.sequence } });
      for (const stream of [events, wireA, wireB]) stream.response.destroy();
    } finally {
      // 実時計に戻すと偽の timer は数えられなくなるので、戻す前に閉じて数える。
      try { await server.close(); left = vi.getTimerCount(); } finally { vi.useRealTimers(); }
    }
    expect(left).toBe(0);
  });
});

// 契約境界 P4-NTM-AC01・AC02・AC03: 製品の経路で、全国の報の時刻が新しい画面へだけ届く。
describe("P4-NTM-T02 contract boundary: the national report time on the wire", () => {
  // 福井の報の Head を借り、府県予報区の 180000 の 1 行だけを持つ合成の報。
  const report = (at: string, code: string, office: string) => (xml: string) => xml
    .replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(Date.parse(at)).toISOString()}`).replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${at}`)
    .replace(/<EditorialOffice>[^<]*/, `<EditorialOffice>${office}`)
    .replace(/<Body([^>]*)>[\s\S]*<\/Body>/, `<Body$1><Warning type="気象警報・注意報（府県予報区等）"><Item><Kind><Name>警報${code}</Name><Code>${code}</Code><Status>発表</Status></Kind>`
      + "<Area><Name>福井県</Name><Code>180000</Code></Area></Item></Warning></Body>");
  const FUKUI = "18_00_01_260830_VPWW55_fukui_L5", T = (hhmm: string) => `2026-08-30T${hhmm}:00+09:00`;
  const none = { normal: null, training: null, test: null };

  it("publishes a change of the time alone to the new path only, and both byte counts match the serialized values", async () => {
    const t = await boot(undefined, T("13:00")), xml = readFileSync(`test/fixtures/${FUKUI}.xml`, "utf8");
    const last = () => t.wires.at(-1)!.current.weatherCurrent;
    expect(last().nationalReportMs).toEqual(none);
    await t.send(report(T("12:30"), "03", "気象庁本庁")(xml), "VPWS50");
    expect(last().nationalReportMs).toEqual({ ...none, normal: Date.parse(T("12:30")) });
    await t.send(report(T("12:50"), "10", "福井地方気象台")(xml), "VPWW55");
    const before = last();
    await t.send(report(T("12:40"), "03", "気象庁本庁")(xml), "VPWS50");
    expect(last()).toEqual({ ...before, contentRevision: String(Number(before.contentRevision) + 1), nationalReportMs: { ...none, normal: Date.parse(T("12:40")) } });
    expect(t.published.at(-1)!.current.weatherCurrent.contentRevision).toBe(last().contentRevision);
    expect(JSON.stringify(t.published)).not.toContain("nationalReportMs");
    expect(forced.sizes.length).toBeGreaterThan(0);
    for (const [counted, serialized] of forced.sizes) expect(counted).toBe(serialized);
  });

  it("carries the same field in the summary and in a stopped domain, and counts it in the domain's bytes", async () => {
    const at = { wallTimeMs: Date.parse(T("13:00")), monotonicMs: 1 }, started = await startup(at);
    const next = await step(started.state, received(started.state.runId, decode(FUKUI, "VPWS50", report(T("12:30"), "03", "気象庁本庁")), at));
    const input = projectionInput(next, at.wallTimeMs), nationalReportMs = { ...none, normal: Date.parse(T("12:30")) };
    // 区域の行を増やして気象の分野を 65,536 byte より大きくし、残りはお知らせの字で全体を 1 MiB より大きくする。
    const areaKinds = Array.from({ length: 30_000 }, (_, index) => ["municipality", String(1_000_000 + index), ["03"]] as const);
    const displayChanges = input.displayChanges.map((change) => change.after == null || change.after.unit !== "U-W" || change.after.current == null ? change
      : { ...change, after: { ...change.after, areaKinds } });
    const project = (views: typeof input, text: string, previous: Parameters<typeof projectDisplayWire>[1], failed?: () => void) => {
      const result = projectDisplayWire({ projection: { ...input, displayChanges: previous == null ? displayChanges : [] }, views, confirmation: input.confirmation, removalLoss: quietLosses,
        notices: [{ id: "n", targetId: "n", unit: "U-W", kind: "unavailable", operation: "normal", text, source: null, expiresAt: 0 }] }, previous, failed);
      if (result.kind !== "projected") throw new Error("expected projected");
      return result;
    };
    const wireOf = (views: typeof input, text: string, failed?: () => void) => project(views, text, null, failed).snapshot.current.weatherCurrent;
    const full = wireOf(input, ""), summary = wireOf(input, "x".repeat(700_000));
    expect([full.delivery, full.nationalReportMs, summary.delivery, summary.nationalReportMs]).toEqual(["full", nationalReportMs, "summary", nationalReportMs]);
    expect(summary).toMatchObject({ originalBytes: Buffer.byteLength(JSON.stringify(full)) });
    // 要約のまま時刻だけが替わった後に、計算が失敗した時: 替わった時刻が載り、止まった後も残る。
    const later = { ...input, weatherCurrent: { ...input.weatherCurrent, contentRevision: String(Number(input.weatherCurrent.contentRevision) + 1), nationalReportMs: { ...none, normal: Date.parse(T("12:40")) } } };
    const text = "x".repeat(700_000), moved = project(later, text, project(input, text, null).state);
    const unread = vi.fn(), stopped = project({ ...later, weatherCurrent: { ...later.weatherCurrent, get nationalReportMs(): never { throw new Error("unread"); } } }, text, moved.state, unread);
    expect(unread).toHaveBeenCalledTimes(1);
    for (const { snapshot } of [moved, stopped]) expect(snapshot.current.weatherCurrent).toMatchObject({ delivery: "summary", nationalReportMs: later.weatherCurrent.nationalReportMs });
    // 1 度も送らずに計算が失敗した分野（起動の差分が view を覆わない）: 新しい画面は 3 つとも null、古い画面には欄が無い。
    const broken = { ...input, weatherCurrent: { ...input.weatherCurrent, areas: [] } }, failed = vi.fn();
    expect(wireOf(broken, "", failed).nationalReportMs).toEqual(none);
    const old = projectSnapshot(broken, null, { failed, empty: () => projectionInput(started, at.wallTimeMs) });
    expect(failed.mock.calls.map(([unit]) => unit)).toEqual(["U-W", "U-W"]);
    expect(JSON.stringify(old.state.snapshot)).not.toContain("nationalReportMs");
  });
});

// 契約境界 P4-HAC-AC06: 気象と土砂災害の要約が運ぶ、設定した市の種別。期待は、要約でない時に画面（warnings.ts）が同じ受信から採る値。
describe("P4-HAC-T01 contract boundary: the configured city's kinds in the weather and landslide summaries", () => {
  const CITY = "2220300", MIB = 1_048_576, size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const at = { wallTimeMs: Date.parse("2019-10-12T09:30:00+09:00"), monotonicMs: 1 };
  // 稚内の報の官署・時刻・番号を替え、稚内市の行を沼津市にした合成の報。
  const office = (name: string, hhmm: string, code: string, label: string) => decode("15_16_01_241031_VPWW56", "VPWW56", (xml) => xml.replaceAll("稚内地方気象台", name)
    .replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(Date.parse(`2019-10-12T${hhmm}:00+09:00`)).toISOString()}`).replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>2019-10-12T${hhmm}:00+09:00`)
    .replaceAll("0121400", CITY).replaceAll(/<Name>レベル４土砂災害危険警報<\/Name>\s*<Code>49</g, `<Name>${label}</Name><Code>${code}<`), `${name}-${hhmm}-${code}`);
  type Inputs = Readonly<{ input: ReturnType<typeof projectionInput>; changes: ReturnType<typeof projectionInput>["displayChanges"] }>;
  async function receive(...reports: readonly ReturnType<typeof decode>[]): Promise<Inputs & Readonly<{ last: Inputs["changes"] }>> { // last は、最後の報だけの差分
    let value = await startup(at); let last = projectionInput(value, at.wallTimeMs).displayChanges; const changes = [...last];
    for (const report of reports) { value = await step(value.state, received(value.state.runId, report, at)); last = value.displayChanges; changes.push(...last); }
    return { input: projectionInput(value, at.wallTimeMs), changes, last };
  }
  const homeOf = (weather: string | null) => ({ pref: "22", city: CITY, weather, eew: "442", tsunami: [] });
  type Options = Readonly<{ notice?: number; home?: ReturnType<typeof homeOf> | "notFound"; previous?: Parameters<typeof projectDisplayWire>[1]; failed?: () => void }>;
  function project({ input, changes }: Inputs, { notice = 0, home, previous = null, failed }: Options) {
    const result = projectDisplayWire({ projection: { ...input, displayChanges: changes }, views: input, confirmation: input.confirmation, removalLoss: quietLosses,
      host: { failure: null, lostFrameAt: null, faults: [], ...home == null ? {} : { home } },
      notices: [{ id: "n", targetId: "n", unit: "U-W", kind: "unavailable", operation: "normal", text: "x".repeat(notice), source: null, expiresAt: 0 }] }, previous, failed);
    if (result.kind !== "projected") throw new Error("expected projected");
    return result;
  }
  const deliveries = ({ current }: DisplayWireSnapshot) => [current.weatherCurrent.delivery, current.landslide.delivery];
  const homes = ({ current: { weatherCurrent: w, landslide: l } }: DisplayWireSnapshot) => [w.delivery === "summary" ? w.home : "full", l.delivery === "summary" ? l.home : "full"];
  // 要約でない snapshot の、片方の分野だけから画面が採る種別と、その種別を出した項目（府県か官署）の時刻。
  function screen(snapshot: DisplayWireSnapshot, key: "weatherCurrent" | "landslide") {
    const other = key === "landslide" ? { weatherCurrent: { ...snapshot.current.weatherCurrent, delivery: "full" as const, wire: { items: [], facts: [] }, cards: [] } }
      : { landslide: { ...snapshot.current.landslide, delivery: "full" as const, wire: { items: [], facts: [] }, cards: [] } };
    const read = warningsOf({ ...snapshot, current: { ...snapshot.current, ...other } }), area = read.areas.find((item) => item.operation === "normal" && item.city === CITY);
    const kinds = sorted((area?.kinds ?? []).map(({ code, name }) => [code, name])), domain = snapshot.current[key], holders = (domain.delivery === "full" ? domain.wire.items : []).filter((item) => item.op === "normal"
      && item.lists.some((part) => part.rows.some(([code]) => code === CITY) && (key === "weatherCurrent" || part.facts.some(([name, code]) => name === "code" && code === kinds[0]?.[0]))));
    if (holders.length !== 1) throw new Error(`expected one holder, got ${holders.length}`);
    return { time: formatJst(holders[0].time), kinds };
  }
  const sorted = (kinds: readonly (readonly [string, string | null])[]) => [...kinds].sort(([a], [b]) => a < b ? -1 : 1);
  const sent = (home: unknown) => { const { time, kinds } = home as Readonly<{ time: string; kinds: readonly (readonly [string, string | null])[] }>; return { time: formatJst(time), kinds: sorted(kinds) }; };
  // 読めない報のカードで分野の包みを大きくする（9 分野の和が小さいと、全体を数えずに full のままになる）。
  const heavy = ({ input, changes }: Inputs, ...keys: readonly ("weatherCurrent" | "landslide")[]): Inputs => ({ changes, input: { ...input, ...Object.fromEntries(keys.map((key) => [key, { ...input[key],
    unreadableCards: [{ kind: "unreadable", inputId: key, headType: "VPWW54", operation: "normal", receivedAt: 1, reason: "xmlInvalid", title: null, headline: null, reportDateTimeRaw: null,
      rawCut: false, count: 1, hasRaw: true, areas: Array.from({ length: 12_000 / keys.length }, () => ({ code: "1000000", name: "地域", value: 0 })) }] }])) } });
  // 受信から作れない値を、表示差分と view の両方に入れる。area と kinds は静岡県の行だけに当てる。
  type Area = Inputs["input"]["weatherCurrent"]["areas"][number]; type Office = Inputs["input"]["landslide"]["currents"][number];
  function edit({ input, changes }: Inputs, { area = (value) => value, kinds, office: one = (value) => value }: Readonly<{ area?: (value: Area) => Area; kinds?: readonly (readonly ["municipality", string, readonly string[]])[]; office?: (value: Office) => Office }>): Inputs {
    return { input: { ...input, weatherCurrent: { ...input.weatherCurrent, areas: input.weatherCurrent.areas.map((value) => value.prefecture === "22" ? area(value) : value) },
      landslide: { ...input.landslide, currents: input.landslide.currents.map(one) } },
    changes: changes.map((change) => change.after == null ? change
      : change.after.unit === "U-W" && change.after.current != null && change.after.current.prefecture === "22" ? { ...change, after: { ...change.after, current: area(change.after.current), areaKinds: kinds ?? change.after.areaKinds } }
        : change.after.unit === "U-L" && change.after.current != null ? { ...change, after: { ...change.after, current: one(change.after.current) } } : change) };
  }
  const NATIONAL = decode("15_18_01_250630_VPWS50", "VPWS50"), home = homeOf(CITY);
  // 対象の市の値にしない報: 同じ市の訓練の報（どちらも通常の報より新しく、土砂災害は重い）と、同じ県の別の市だけの、いちばん新しい報。
  const training = (xml: string) => xml.replace("<Status>通常</Status>", "<Status>訓練</Status>");
  const OTHERS = [decode("15_18_01_250630_VPWS50", "VPWS50", (xml) => training(xml).replace(/<ReportDateTime>[^<]*/, "<ReportDateTime>2019-10-12T09:25:00+09:00"), "drill-w"),
    ((report) => ({ ...report, inputId: "drill-l", body: Buffer.from(training(Buffer.from(report.body).toString("utf8"))) }))(office("丙地方気象台", "09:25", "39", "レベル５土砂災害特別警報")),
    ((report) => ({ ...report, body: Buffer.from(Buffer.from(report.body).toString("utf8").replaceAll(CITY, "2220700")) }))(office("丁地方気象台", "09:28", "49", "レベル４土砂災害危険警報"))];

  // 全国の報の時刻を替え、沼津市の行を from の市の行と入れ替えた（無ければ消した）合成の報。
  const national = (hhmm: string, from?: string) => decode("15_18_01_250630_VPWS50", "VPWS50", (xml) => xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(Date.parse(`2019-10-12T${hhmm}:00+09:00`)).toISOString()}`)
    .replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>2019-10-12T${hhmm}:00+09:00`).replaceAll(CITY, "swap").replaceAll(from ?? "swap", from == null ? "2299999" : CITY).replaceAll("swap", from ?? "2299999"), `national-${hhmm}`);

  it("carries what the screen picks from the full domains, for each one summarized alone and for both", async () => {
    const older = office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報");
    for (const [second, code] of [[office("乙地方気象台", "09:20", "09", "レベル３土砂災害警報"), "09"], [office("乙地方気象台", "09:05", "39", "レベル５土砂災害特別警報"), "39"], [office("乙地方気象台", "09:05", "29", "レベル２土砂災害注意報"), "49"]] as const) {
      const inputs = await receive(NATIONAL, older, second, ...OTHERS), full = project(inputs, { home }).snapshot;
      expect(deliveries(full)).toEqual(["full", "full"]);
      const weather = screen(full, "weatherCurrent"), landslide = screen(full, "landslide");
      expect([weather.kinds.length, landslide.kinds.map(([kind]) => kind)]).toEqual([6, [code]]);
      const over = (one: Inputs, notice?: number) => project(one, { home, notice: notice ?? MIB - size(project(one, { home }).snapshot) + 1 }).snapshot;
      const light = over(heavy(inputs, "weatherCurrent")), alone = over(heavy(inputs, "landslide")), both = over(heavy(inputs, "weatherCurrent", "landslide"), 1_018_000);
      expect([light, alone, both].map(deliveries)).toEqual([["summary", "full"], ["full", "summary"], ["summary", "summary"]]);
      expect(sent(homes(light)[0])).toEqual(weather);
      expect(sent(homes(alone)[1])).toEqual(landslide);
      expect(homes(both).map(sent)).toEqual([weather, landslide]);
    }
  });

  it("is empty for a city without kinds and null when the weather area is not decided, and stays off the old path", async () => {
    const inputs = await receive(NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報")), none = { time: null, kinds: [] }, notice = 1_018_000;
    const sentFor = (value?: Options["home"]) => homes(project(heavy(inputs, "weatherCurrent", "landslide"), { notice, home: value }).snapshot);
    expect(sentFor(homeOf("0000000"))).toEqual([none, none]);
    for (const value of [undefined, "notFound", homeOf(null)] as const) expect(sentFor(value)).toEqual([null, null]);
    const old = projectSnapshot(inputs.input, null, { failed: vi.fn(), empty: () => inputs.input });
    expect(JSON.stringify(old.state.snapshot)).not.toContain('"home"');
  });

  it("counts the added bytes: one more domain is summarized exactly when the whole no longer fits, and a stopped domain keeps its last kinds", async () => {
    const inputs = heavy(await receive(NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報")), "weatherCurrent", "landslide");
    // 土砂災害だけを要約にした全体が、ちょうど 1 MiB になる字数と、1 字多い時。
    const over = MIB - size(project(inputs, { home }).snapshot) + 1, fit = over + MIB - size(project(inputs, { home, notice: over }).snapshot);
    const exact = project(inputs, { home, notice: fit }), next = project(inputs, { home, notice: fit + 1 }).snapshot;
    expect([size(exact.snapshot), deliveries(exact.snapshot), deliveries(next)]).toEqual([MIB, ["full", "summary"], ["summary", "summary"]]);
    expect(size(next)).toBeLessThanOrEqual(MIB);
    // 前の要約の包みを使い回す 2 回目からも、同じ境で替わる。
    let { state } = project(inputs, { home, notice: fit - 1 });
    for (const [notice, bytes, expected] of [[fit, MIB, ["full", "summary"]], [fit + 1, size(next), ["summary", "summary"]]] as const) {
      const again = project({ ...inputs, changes: [] }, { home, notice, previous: state });
      expect([size(again.snapshot), deliveries(again.snapshot), again.snapshot.current.landslide === state.snapshot?.current.landslide]).toEqual([bytes, expected, true]);
      state = again.state;
    }
    // full を送った後、続報で市の種別を替えた直後に両方の計算が失敗し、その公開で要約になる。残るのは、送った full の時の値。
    const all = await receive(NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報"), national("09:20", "2220700"), office("甲地方気象台", "09:21", "09", "レベル３土砂災害警報"));
    const full = project(inputs, { home }), failed = vi.fn(), broken = { changes: all.changes.slice(inputs.changes.length), input: { ...heavy(all, "weatherCurrent", "landslide").input,
      weatherCurrent: { ...all.input.weatherCurrent, get contentRevision(): never { throw new Error("unread"); } }, landslide: { ...all.input.landslide, get contentRevision(): never { throw new Error("unread"); } } } };
    const stopped = project(broken, { home, notice: 1_018_000, previous: full.state, failed }).snapshot;
    expect(failed).toHaveBeenCalledTimes(2);
    expect(homes(stopped).map(sent)).toEqual([screen(full.snapshot, "weatherCurrent"), screen(full.snapshot, "landslide")]);
    expect(homes(stopped).map((home) => sent(home).time)).toEqual(["2019/10/12 09:09:00", "2019/10/12 09:05:00"]);
  });

  const big = (inputs: Inputs) => heavy(inputs, "weatherCurrent", "landslide"), SUMMARY = { home, notice: 1_018_000 };

  it("follows later reports while it stays a summary, and becomes empty when the city is released", async () => {
    const first = [NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報")], second = [...first, national("09:20", "2220700")], third = [...second, office("甲地方気象台", "09:21", "09", "レベル３土砂災害警報")];
    const fourth = [...third, national("09:24")], fifth = [...fourth, office("甲地方気象台", "09:25", "00", "解除")], none = { time: null, kinds: [] };
    const start = project(big(await receive(...first)), SUMMARY), seen = [homes(start.snapshot).map(sent)];
    let { state } = start;
    for (const reports of [second, third]) {
      const all = await receive(...reports), full = project(all, { home }).snapshot, next = project(big({ input: all.input, changes: all.last }), { ...SUMMARY, previous: state });
      expect(homes(next.snapshot).map(sent)).toEqual([screen(full, "weatherCurrent"), screen(full, "landslide")]);
      seen.push(homes(next.snapshot).map(sent));
      state = next.state;
    }
    // 2 回目は気象だけ、3 回目は土砂災害だけが替わる。
    expect([seen[1][0].time, seen[1][1], seen[2][0], seen[2][1].time]).toEqual(["2019/10/12 09:20:00", seen[0][1], seen[1][0], "2019/10/12 09:21:00"]);
    expect(seen[1][0].kinds).not.toEqual(seen[0][0].kinds);
    for (const [reports, landslide] of [[fourth, seen[2][1]], [fifth, { time: formatJst(null), kinds: [] }]] as const) {
      const all = await receive(...reports), next = project(big({ input: all.input, changes: all.last }), { ...SUMMARY, previous: state });
      expect([homes(next.snapshot)[0], sent(homes(next.snapshot)[1])]).toEqual([none, landslide]);
      state = next.state;
    }
  });

  // 沼津市の種別の字を読む回数を数え、fails なら読むと投げる合成の値。直列化では読まない。
  function counted(fails: boolean) {
    const read = vi.fn(() => { if (fails) throw new Error("合成の故障"); return "03"; });
    return { read, kinds: [["municipality", CITY, { join: () => ({ toJSON: () => "03", toString: read }) } as unknown as readonly string[]]] as const };
  }

  it("reads the city once per changed report, and a failure stops only its own domain", async () => {
    const first = [NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報")], once = counted(false), start = project(big(edit(await receive(...first), { kinds: once.kinds })), SUMMARY);
    const quiet = project({ ...big(await receive(...first)), changes: [] }, { home, notice: 1_018_001, previous: start.state });
    expect([once.read.mock.calls.length, quiet.snapshot.current.weatherCurrent === start.snapshot.current.weatherCurrent]).toEqual([1, true]);
    // 気象の計算が失敗する公開: 気象は最後に送った段で止まり、同じ公開の土砂災害の続報は届く。次の公開でも計算しない。
    const all = await receive(...first, national("09:20", "2220700"), office("甲地方気象台", "09:21", "09", "レベル３土砂災害警報")), before = await receive(...first), bad = counted(true), failed = vi.fn();
    const failing = project(big(edit({ input: all.input, changes: all.changes.slice(before.changes.length) }, { kinds: bad.kinds })), { ...SUMMARY, previous: quiet.state, failed });
    const after = project({ ...big(all), changes: [] }, { home, notice: 1_018_002, previous: failing.state, failed });
    for (const { snapshot } of [failing, after]) expect([homes(snapshot)[0], screen(snapshot, "landslide").time]).toEqual([homes(start.snapshot)[0], "2019/10/12 09:21:00"]);
    expect([failed.mock.calls.map(([unit]) => unit), bad.read.mock.calls.length]).toEqual([["U-W"], 1]);
  });

  it("reads a restored 24:00 as the screen does when it picks the office", async () => {
    // 受信では断る時刻で、保存からだけ戻る（合成）。画面は読めないので、重い方を採る。
    const inputs = edit(await receive(NATIONAL, office("甲地方気象台", "09:05", "39", "レベル５土砂災害特別警報"), office("乙地方気象台", "09:20", "09", "レベル３土砂災害警報")), {
      office: (current) => current.kinds.some(({ code }) => code === "39") ? { ...current, source: { ...current.source, reportDateTimeRaw: "2019-10-11T23:59:00+09:00" } } : { ...current, source: { ...current.source, reportDateTimeRaw: "2019-10-11T24:00:00+09:00" } } });
    const landslide = screen(project(inputs, { home }).snapshot, "landslide");
    expect([landslide.time, landslide.kinds.map(([code]) => code)]).toEqual(["2019/10/11 23:59:00", ["39"]]);
    expect(sent(homes(project(big(inputs), SUMMARY).snapshot)[1])).toEqual(landslide);
  });

  it("stays within P4-HAC-RES-03 and 04 at the largest field", async () => {
    // 容量の検算用の合成値。受信から作れるのは、00 を除く 99 種まで。
    const inputs = await receive(NATIONAL, office("甲地方気象台", "09:05", "49", "レベル４土砂災害危険警報")), name = "x".repeat(1_536);
    const codes = Array.from({ length: 100 }, (_, index) => String(index).padStart(2, "0"));
    const edited = edit(inputs, { kinds: [["municipality", CITY, codes]], area: (area) => ({ ...area, codes: Object.fromEntries(codes.map((code) => [code, 1])), names: Object.fromEntries(codes.map((code) => [code, name])) }),
      office: (current) => ({ ...current, kinds: current.kinds.map((kind) => ({ ...kind, name })) }) });
    const { weatherCurrent: weather, landslide } = project(heavy(edited, "weatherCurrent", "landslide"), { home, notice: 1_018_000 }).snapshot.current;
    if (weather.delivery !== "summary" || landslide.delivery !== "summary") throw new Error("expected summaries");
    expect([weather.home?.kinds.length, landslide.home?.kinds.length]).toEqual([100, 1]);
    expect([size(weather) <= 158_653, size(landslide) <= 5_497]).toEqual([true, true]);
    const bare = ({ home: _, ...rest }: typeof weather | typeof landslide) => size(rest);
    expect([bare(weather) <= 3_984, bare(landslide) <= 3_882]).toEqual([true, true]);
  });
});
