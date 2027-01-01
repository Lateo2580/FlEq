import { executionPlaces } from "../../src/runtime/unit-coverage";
import { ingestXmlData } from "../../src/ingress/ingress";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClockReading, JsonValue, MailboxEnvelope, NotificationIntent, NotificationIntentUpdate, RestoreUnitResult, RuntimeUnitId, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types"; import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import type { BodyResult, ListHead, UnitWalk, UnitWalkResult } from "../../contracts/p3-recovery.types";
import type { OwnerReply } from "../../contracts/p3-execution-split.types";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { Mailbox } from "../../src/mailbox/mailbox";
import { walkStart, windowOf } from "../../src/recovery/recovery"; import { weatherCurrentAreas, weatherCurrentDetail } from "../../src/units/weather-current/weather-current-public";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { tsunamiUnitCodec } from "../../src/units/tsunami/tsunami-unit";
import { envelope, harnessedRoot, idleChannels, manualAdapter, park, seeded, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { calls } from "../notification-delivery/delivery-fixture";
import { vtse41 } from "../tsunami-unit/tsunami-fixture"; import { fixtureXml as nankaiXml, retime as nankaiRetime } from "../nankai-unit/nankai-fixture";
import { eventId as floodEventId, fixtureXml as floodXml, retime as floodRetime } from "../flood-unit/flood-fixture";
import type { Area } from "../tsunami-unit/tsunami-fixture";
import { vxse53 } from "../seismic-unit/seismic-fixture";
import type { DmdataClassification } from "../../contracts/p3-dmdata-connect.types";
import { decodeMaterial } from "../../src/decode-material/decode-material";
import { linkedUnitTable } from "../../src/runtime/composition-root";
import { adoptRecoveryOwner, deadlineOwner, intentUpdateOwner, placeUnits, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import type { OwnerState } from "../../src/runtime/owner-runtime";

// P3-RECOVERY-001【発注 3】: 製品の publisher と in-process の owner（TEST-PATH (2)）で、取り直しの候補・採用・確認・穴の解決を通す。
// host の口（一覧の辿り・本文の取得・受信の順の列）だけを試験が答える。網へは出ない。

class MemoryFiles implements CheckpointFileSystem {
  readonly files = new Map<string, Uint8Array>();
  unlinkSync(path: string): void { this.files.delete(path); }
  readFile(path: string): Uint8Array | null { return this.files.get(path) ?? null; }
  async mkdir(): Promise<void> {}
  async open(path: string): Promise<WritableCheckpoint> {
    let bytes = new Uint8Array();
    return { write: async (value) => { bytes = value.slice(); }, sync: async () => {}, close: async () => { this.files.set(path, bytes); } };
  }
  async rename(from: string, to: string): Promise<void> { this.files.set(to, this.files.get(from)!); this.files.delete(from); }
  async syncDirectory(): Promise<void> {}
}
class MemoryDiagnostics implements DiagnosticFileSystem {
  readonly lines = new Map<string, string>();
  async mkdir(): Promise<void> {}
  async appendFile(path: string, data: string): Promise<void> { this.lines.set(path, (this.lines.get(path) ?? "") + data); }
  async readLastByte(path: string): Promise<number | null> { return Buffer.from(this.lines.get(path) ?? "").at(-1) ?? null; }
  async writeFile(path: string, data: string): Promise<void> { this.lines.set(path, data); }
  async rename(from: string, to: string): Promise<void> { this.lines.set(to, this.lines.get(from) ?? ""); this.lines.delete(from); }
  async readFile(path: string): Promise<string> { return this.lines.get(path) ?? ""; }
  async files(): Promise<readonly { name: string; size: number; mtimeMs: number }[]> { return []; }
  async unlink(path: string): Promise<void> { this.lines.delete(path); }
}

const config = { appName: "fleq-p3", stateDirectory: "rec-state", legacyAppName: "fleq", legacyStateDirectory: "legacy-state",
  diagnosticDirectory: "rec-diagnostics" } as const;
const T0 = Date.parse("2026-10-28T03:00:00Z");
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

// 一覧の頭（U-T の VTSE41）。id は英数字、eventId は subject の鍵。
function head(id: string, eventId: string, receivedAtMs: number, operation: ListHead["operation"] = "normal"): ListHead {
  return { id, unit: "U-T", headType: "VTSE41", receivedAtMs, operation, title: "津波警報", headline: null, reportDateTime: null, infoType: "発表",
    serial: null, eventId, controlDateTime: null, controlStatus: operation === "normal" ? "通常" : "訓練", test: operation !== "normal", editorialOffice: null };
}
const xml = (text: string): BodyResult => ({ kind: "ok", bytes: Buffer.from(text), contentType: "application/xml" });
const report = (eventId: string, atMs: number, areas: readonly Area[], operation: ListHead["operation"] = "normal") =>
  vtse41({ eventId, at: iso(atMs), operation, areas });

type RecoveryDoneReply = Extract<OwnerReply, { kind: "recoveryDone" }>;
// 試験の root と host の口。bodies は一覧の id → 本文、listed は run の中のきっかけの一覧の答え。
// files は owner の保存の file system（保存の ack を止める試験が門を置く）、seeds は U-T の state を置く行（seeded()）。
async function setup(files: CheckpointFileSystem = new MemoryFiles(), seeds?: ReturnType<typeof seeded>, probe = true,
  classifications: readonly DmdataClassification[] = ["telegram.earthquake"], startMs = T0) {
  let now: ClockReading = { wallTimeMs: startMs, monotonicMs: 1_000 };
  const snapshots: DisplaySnapshot[] = [], wires: DisplayWireSnapshot[] = []; // wires: 新しい画面へ渡した値
  let reflected: (reply: RecoveryDoneReply) => void = () => {}; // root が反映した採用（P4-TR の試験だけが本物の端末につなぐ）
  const diagnostics = new MemoryDiagnostics(), notification = manualAdapter();
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notification.adapter,
    checkpointFileSystem: files, diagnosticFileSystem: diagnostics, display: { publish: (snapshot) => { snapshots.push(snapshot); }, publishWire: (snapshot) => { wires.push(snapshot); } }, onRecoveryDone: (reply) => { reflected(reply); },
    ...seeds == null ? {} : { runtimeCalls: { ...calls, units: seeds.units } } });
  await startHarness(h, "rec3", now, probe);
  let sequence = 0;
  h.root.attachSequence(() => ++sequence, () => sequence);
  const bodies = new Map<string, BodyResult | (() => Promise<BodyResult>)>();
  const fetched: string[] = [];
  const walks: (readonly UnitWalk[])[] = [];
  let listed: (plan: readonly UnitWalk[]) => readonly UnitWalkResult[] = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [] }));
  const io = {
    classifications,
    walk: async (plan: readonly UnitWalk[]) => { walks.push(plan); return listed(plan); },
    fetchBody: async (item: ListHead) => {
      fetched.push(item.id);
      const body = bodies.get(item.id);
      return typeof body === "function" ? body() : body ?? { kind: "failed" as const };
    },
    notBefore: () => -Infinity,
  };
  const t = {
    h, io, bodies, fetched, walks, snapshots, wires, diagnostics, notification,
    get now() { return now; },
    advance(ms: number) { now = { wallTimeMs: now.wallTimeMs + ms, monotonicMs: now.monotonicMs + ms }; },
    set listed(value: (plan: readonly UnitWalk[]) => readonly UnitWalkResult[]) { listed = value; },
    set reflected(value: (reply: RecoveryDoneReply) => void) { reflected = value; },
    get sequence() { return sequence; },
    next() { return ++sequence; },
    // 起動の辿りがそのまま起動の取り直しになる（AC02 (7)）。
    async startup(heads: readonly ListHead[], unit: RuntimeUnitId = "U-T") {
      h.root.attachRecovery(io, { [unit]: walkStart(null, "empty", now.wallTimeMs) }, Promise.resolve([{ unit, kind: "listed", heads }]));
      await t.drive();
    },
    // 取り直しの非同期の段（本文の取得・owner の返信）が止まるまで回す。
    async drive() {
      for (let turn = 0; turn < 30; turn += 1) { await h.settle(); await new Promise((done) => setTimeout(done, 0)); }
    },
    progress(unit: RuntimeUnitId = "U-T") { return snapshots.at(-1)?.recovery.progress?.find((item) => item.unit === unit); },
    whole(unit: RuntimeUnitId, operation: "normal" | "training" | "test" = "normal") { return h.root.state.confirmation.units[unit][operation].whole; },
    // live の VTSE41 1 件（受信の順の列から番号を取る）。
    live(text: string) {
      const at = ++sequence;
      return submit(h, envelope(h.root.state.runId, "VTSE41", `input-${at}`, Buffer.from(text), now, at));
    },
    recoveryReplies() { return h.delivered.flatMap(({ reply }) => reply.kind === "recoveryDone" ? [reply] : []); },
    async warnings() {
      await h.root.diagnostics.flush();
      return [...diagnostics.lines.values()].join("").split("\n").filter((line) => line.includes('"component":"recovery"'))
        .map((line) => JSON.parse(line)).map(({ reason, unit, count }: { reason: string; unit?: string; count?: number }) => count == null ? [reason, unit] : [reason, unit, count]);
    },
  };
  return t;
}

describe("P3-REC-T15 acceptance: the adopt step (AC06 (a)(b), AC07, AC10)", () => {
  it("a recovered advisory→warning raise is one warning intent made at adoption with the recovered payload; the candidate is kept", async () => {
    const t = await setup();
    await t.live(report("20991231000001", T0 - 10 * MINUTE, [{ code: "311", name: "区域311", kind: "62" }]));
    const before = new Set(t.h.root.state.mirror["U-T"].pendingIntents.map((intent) => intent.id));
    t.bodies.set("b1", xml(report("20991231000001", T0 - 5 * MINUTE, [{ code: "311", name: "区域311", kind: "51" }])));
    await t.startup([head("b1", "20991231000001", T0 - 5 * MINUTE)]);
    const fresh = t.h.root.state.mirror["U-T"].pendingIntents.filter((intent) => !before.has(intent.id));
    expect(fresh.map((intent) => [intent.channel, intent.payload.level, intent.payload.recovered, intent.payload.reportDateTime]))
      .toEqual([["desktop", "warning", true, iso(T0 - 5 * MINUTE)], ["sound", "warning", true, iso(T0 - 5 * MINUTE)]]);
    expect(t.progress()).toEqual({ unit: "U-T", state: "recovered" });
    expect(t.whole("U-T")).toBeNull();
    // 保存して読み戻せる（payload の 2 欄を codec が項目ごとに確かめる、AC12）。
    expect(tsunamiUnitCodec.decode(tsunamiUnitCodec.encode(t.h.unit("U-T")))).toMatchObject({ kind: "restored",
      state: { intents: t.h.unit("U-T").intents } });
  });

  it("two unreadable VTSE41 bodies give one info intent per channel with the recoveryId; no coverage, whole unreadableReport", async () => {
    const t = await setup();
    // 同じ区域の code が 2 つある報は unit が断る（requiredStructureInvalid）→ unreadable のカードと負の証拠。
    const broken = (eventId: string) => xml(report(eventId, T0 - MINUTE, [{ code: "311", name: "a", kind: "51" }, { code: "311", name: "b", kind: "51" }]));
    t.bodies.set("u1", broken("20991231000002"));
    t.bodies.set("u2", broken("20991231000003"));
    await t.startup([head("u1", "20991231000002", T0 - 2 * MINUTE), head("u2", "20991231000003", T0 - MINUTE)]);
    const [adopted] = t.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    if (adopted?.result.kind !== "adopted") throw new Error("adopted reply expected");
    expect(adopted.result.inputs.map((item) => item.result)).toEqual(["unreadableReport", "unreadableReport"]);
    const info = t.h.root.state.mirror["U-T"].pendingIntents.filter((intent) => intent.subject === "normal/unreadable");
    expect(info.map((intent) => intent.id)).toEqual([`U-T:normal/unreadable:recovery:${adopted.recoveryId}:desktop`,
      `U-T:normal/unreadable:recovery:${adopted.recoveryId}:sound`]);
    expect(info.map((intent) => [intent.payload.level, intent.payload.title, intent.priorityGroup]))
      .toEqual([["info", "津波の情報（処理できなかった情報）を受信", "other"], ["info", "津波の情報（処理できなかった情報）を受信", "other"]]);
    expect([t.whole("U-T"), t.progress()]).toEqual(["unreadableReport", { unit: "U-T", state: "unsatisfied", reason: "notAdopted" }]);
    expect(tsunamiUnitCodec.decode(tsunamiUnitCodec.encode(t.h.unit("U-T")))).toMatchObject({ kind: "restored",
      state: { intents: t.h.unit("U-T").intents } });
    expect((await t.warnings()).filter(([, unit]) => unit === "U-T")).toEqual([["recoveryNotAdopted", "U-T", 2]]); // recoveryFetchFailed は並ばない
  });

  // P3-UNREADABLE-MARK-001 の P3-UM-T12（AC12 (10)）: 候補の step は読めない報の通知の入力を渡さない（渡すと候補の U-T に基点に無い intent ができ、
  // 部分集合の検査で候補ごと捨てられる）。U-T が断る 1 通と parser が断る 1 通で、採用の step の info だけが 1 回。
  it("P3-UM-T12 acceptance / AC12 (10): unreadable VTSE41 bodies in a candidate add no live-style notice; the candidate is adopted with one info", async () => {
    const t = await setup();
    t.bodies.set("u1", xml(report("20991231000004", T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "51" }, { code: "311", name: "b", kind: "51" }])));
    t.bodies.set("u2", xml(report("20991231000005", T0 - MINUTE, [{ code: "311", name: "a", kind: "51" }]).replace("</Head>", "</Hed>")));
    await t.startup([head("u1", "20991231000004", T0 - 2 * MINUTE), head("u2", "20991231000005", T0 - MINUTE)]);
    const [adopted] = t.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    if (adopted?.result.kind !== "adopted") throw new Error("adopted reply expected");
    expect(adopted.result.inputs.map((item) => item.result)).toEqual(["unreadableReport", "unreadable"]);
    expect(t.h.unit("U-T").intents.filter((intent) => intent.subject === "normal/unreadable").map((intent) => [intent.id, intent.payload.level]))
      .toEqual(["desktop", "sound"].map((channel) => [`U-T:normal/unreadable:recovery:${adopted.recoveryId}:${channel}`, "info"]));
  });

  it("an invalid-UTF-8 body is unreadable in the reply: no negative evidence, no coverage; a sequence missing from the reply blocks it too", async () => {
    const t = await setup();
    t.bodies.set("p1", { kind: "ok", bytes: Buffer.from([0x3c, 0xff, 0xfe, 0x3e]), contentType: "application/xml" });
    await t.startup([head("p1", "20991231000004", T0 - MINUTE)]);
    const [adopted] = t.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    expect(adopted?.result.kind === "adopted" && adopted.result.inputs.map((item) => item.result)).toEqual(["unreadable"]);
    expect([t.whole("U-T"), t.progress()?.state]).toEqual(["startup", "unsatisfied"]);
    // 送った本文が返信に無い（owner が候補の無い時に捨てた等）: 採用の返信から inputs を外して届ける。
    const t2 = await setup();
    t2.h.hold((_, reply) => reply.kind === "recoveryDone" && reply.result.kind === "adopted");
    t2.bodies.set("q1", xml(report("20991231000005", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    await t2.startup([head("q1", "20991231000005", T0 - MINUTE)]);
    const held = t2.h.held.splice(0);
    const reply = held[0].reply as Extract<OwnerReply, { kind: "recoveryDone" }>;
    if (reply.result.kind !== "adopted") throw new Error("adopted reply expected");
    t2.h.redeliver(held[0].place, { ...reply, result: { ...reply.result, inputs: [] } });
    await t2.drive();
    expect([t2.whole("U-T"), t2.progress()?.state]).toEqual(["startup", "unsatisfied"]);
  });

  it("a live VTSE41 during the candidate changes the base: the bodies are re-applied and adopted; a candidate over RES-08 is generationConflict", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("r1", xml(report("20991231000006", T0 - 3 * MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    t.bodies.set("r2", () => new Promise((done) => { release = () => done(xml(report("20991231000007", T0 - 2 * MINUTE, [{ code: "312", name: "b", kind: "62" }]))); }));
    void t.startup([head("r1", "20991231000006", T0 - 3 * MINUTE), head("r2", "20991231000007", T0 - 2 * MINUTE)]);
    await t.drive();
    await t.live(report("20991231000008", T0 - MINUTE, [{ code: "313", name: "c", kind: "51" }]));
    release();
    await t.drive();
    expect(t.progress()?.state).toBe("recovered");
    expect(t.h.unit("U-T").forecasts.map((item) => item.eventId).sort()).toEqual(["20991231000006", "20991231000007", "20991231000008"]);
    // RES-08（16 MiB）を越える候補は基点が変わると作り直さない。
    const big = await setup();
    const padded = (eventId: string, code: string) => report(eventId, T0 - MINUTE, [{ code, name: "a", kind: "62" }])
      .replace("<Body", `<!--${"x".repeat(6 * 1024 * 1024)}--><Body`);
    let late!: () => void;
    big.bodies.set("g1", xml(padded("20991231000011", "311")));
    big.bodies.set("g2", xml(padded("20991231000012", "312")));
    big.bodies.set("g3", () => new Promise((done) => { late = () => done(xml(padded("20991231000013", "313"))); }));
    void big.startup([head("g1", "20991231000011", T0 - 3 * MINUTE), head("g2", "20991231000012", T0 - 2 * MINUTE), head("g3", "20991231000013", T0 - MINUTE)]);
    await big.drive();
    await big.live(report("20991231000014", T0 - MINUTE, [{ code: "314", name: "d", kind: "62" }]));
    late();
    await big.drive();
    expect(big.progress()).toEqual({ unit: "U-T", state: "unsatisfied", reason: "generationConflict" });
    expect(await big.warnings()).toContainEqual(["recoveryGenerationConflict", "U-T"]);
  });
});

describe("P3-REC-T12・T16 (r4): a recovered training report carries head.test from the list (AC05)", () => {
  it("a training VTSE41 (32-39_12_02) is adopted as training, not an unreadable report; training gets no recovery confirmation", async () => {
    const t = await setup();
    t.bodies.set("tr1", { kind: "ok", bytes: readFileSync("test/fixtures/32-39_12_02_250206_VTSE41.xml"), contentType: "application/xml" });
    await t.startup([head("tr1", "20160901071000", T0 - MINUTE, "training")]);
    const [adopted] = t.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    expect(adopted?.result.kind === "adopted" && adopted.result.inputs.map((item) => item.result)).toEqual(["adopted"]);
    expect(t.h.unit("U-T").forecasts.map((item) => item.operation)).toEqual(["training"]);
    // 取り直しの確認は normal だけ（統合担当の決め 2026-10-28）。training の slot は確認されずに残る。
    expect([t.progress()?.state, t.whole("U-T", "training"), t.h.root.state.mirror["U-T"].view.unreadableCards ?? []]).toEqual(["recovered", "startup", []]);
  });
});

describe("P3-REC-T02 acceptance: no interim publication, live cancel and save ack during the candidate (AC06, AC07, AC17)", () => {
  it("while the candidate is built no view, outcome or coverage moves; a live cancel and a save ack only re-base it", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("c1", xml(report("20991231000021", T0 - 3 * MINUTE, [{ code: "311", name: "a", kind: "52" }])));
    t.bodies.set("c2", () => new Promise((done) => { release = () => done(xml(report("20991231000022", T0 - 2 * MINUTE, [{ code: "312", name: "b", kind: "51" }]))); }));
    await t.live(report("20991231000023", T0 - 4 * MINUTE, [{ code: "313", name: "c", kind: "62" }]));
    const view = t.h.root.state.mirror["U-T"].view;
    void t.startup([head("c1", "20991231000021", T0 - 3 * MINUTE), head("c2", "20991231000022", T0 - 2 * MINUTE)]);
    await t.drive();
    // 1 件目の本文は候補に入ったが、mirror の view・未確認・pending は動かない（途中公開 0）。
    expect([t.h.root.state.mirror["U-T"].view, t.whole("U-T")]).toEqual([view, "startup"]);
    expect(t.h.unit("U-T").forecasts.map((item) => item.eventId)).toEqual(["20991231000023"]);
    // live の取消と保存の ack の後でも候補は作り直されて採用される（generationConflict にならない）。
    await t.live(vtse41({ eventId: "20991231000023", at: iso(T0 - MINUTE), infoType: "取消" }));
    await t.h.root.driveCheckpoint();
    await t.drive();
    release();
    await t.drive();
    expect(t.progress()?.state).toBe("recovered");
    const forecasts = t.h.unit("U-T").forecasts;
    expect(forecasts.map((item) => [item.eventId, item.effective]).sort())
      .toEqual([["20991231000021", "active"], ["20991231000022", "active"], ["20991231000023", "cancelled"]]);
    // 候補を作る step では intent を作らない。採用で作るのは引上げの 1 件（段の最も高い大津波警報、critical）だけ。
    const recovered = t.h.root.state.mirror["U-T"].pendingIntents.filter((intent) => intent.payload.recovered === true);
    expect(recovered.map((intent) => [intent.subject, intent.payload.level])).toEqual([["normal/VTSE41/20991231000021", "critical"],
      ["normal/VTSE41/20991231000021", "critical"]]);
  });
});

describe("P3-REC-T03 acceptance: no deadline extension (AC08, AC17)", () => {
  it("a released report 8 days old is retained from its own report time and is collected at adoption", async () => {
    const t = await setup();
    t.bodies.set("e1", xml(report("20991231000031", T0 - 8 * 24 * 60 * MINUTE, [{ code: "311", name: "a", kind: "71" }])));
    await t.startup([head("e1", "20991231000031", T0 - 8 * 24 * 60 * MINUTE)]);
    expect(t.progress()?.state).toBe("recovered");
    expect(t.h.unit("U-T").forecasts).toEqual([]);
  });
});

describe("P3-REC-T04 / T16 acceptance: limits, progress and coverage (AC04, AC09, AC11)", () => {
  it("over 300 bodies U-T is recoveryLimit without fetching; within, coverage for normal only, other units notRecovered", async () => {
    const over = await setup();
    await over.startup(Array.from({ length: 301 }, (_, index) => head(`h${index}`, String(20991231100000 + index), T0 - index)));
    expect([over.fetched.length, over.progress(), over.whole("U-T")]).toEqual([0, { unit: "U-T", state: "unsatisfied", reason: "recoveryLimit" },
      "startup"]);
    expect(await over.warnings()).toContainEqual(["recoveryLimit", "U-T"]);
    const t = await setup();
    t.bodies.set("k1", xml(report("20991231000041", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    await t.startup([head("k1", "20991231000041", T0 - MINUTE)]);
    expect([t.whole("U-T"), t.whole("U-T", "training"), t.whole("U-T", "test")]).toEqual([null, "startup", "startup"]);
    expect(t.snapshots.at(-1)?.recovery.progress).toEqual([{ unit: "U-T", state: "recovered" }]);
  });

  it("a live capacityExceeded after the list start keeps that operation unconfirmed; the 513th recovered forecast is capacityExceeded (T15)", async () => {
    // U-T の normal の active の予報 512 件（P3-C5-CAPACITY）。
    const full = async () => {
      const seeds = seeded();
      const t = await setup(new MemoryFiles(), seeds);
      await t.live(report("20991231000500", T0 - 10 * MINUTE, [{ code: "311", name: "a", kind: "62" }]));
      const [template] = t.h.unit("U-T").forecasts;
      const forecasts = Array.from({ length: 512 }, (_, index) => {
        const eventId = String(20991231000500 + index), subject = `normal/VTSE41/${eventId}`;
        return { ...template, subject, eventId, source: { ...template.source, subject } };
      });
      await seeds.tsunami(t.h, { ...t.h.unit("U-T"), forecasts, intents: [] });
      return t;
    };
    const t = await full();
    let release!: () => void;
    // 手元の系列の新しい版（採用できる）を取り直す間に、live で別の EventID の報（513 件目）が容量で断られる。
    t.bodies.set("n1", () => new Promise((done) => { release = () => done(xml(report("20991231000500", T0 - 5 * MINUTE, [{ code: "311", name: "a", kind: "51" }]))); }));
    void t.startup([head("n1", "20991231000500", T0 - 5 * MINUTE)]);
    await t.drive();
    await t.live(report("20991231009999", T0 - MINUTE, [{ code: "312", name: "b", kind: "62" }]));
    expect(t.whole("U-T")).toBe("capacityExceeded");
    release();
    await t.drive();
    expect([t.progress()?.state, t.whole("U-T"), t.whole("U-T", "training")]).toEqual(["recovered", "capacityExceeded", "startup"]);
    // 取り直しの本文が 513 件目なら、採用の返信に capacityExceeded が載り、確認は出ない。
    const over = await full();
    over.bodies.set("n2", xml(report("20991231009998", T0 - MINUTE, [{ code: "312", name: "b", kind: "62" }])));
    await over.startup([head("n2", "20991231009998", T0 - MINUTE)]);
    const [adopted] = over.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    expect(adopted?.result.kind === "adopted" && adopted.result.inputs.map((item) => item.result)).toEqual(["capacityExceeded"]);
    expect([over.whole("U-T"), over.progress()?.state]).toEqual(["capacityExceeded", "unsatisfied"]);
  });
});

// 印の直し（Q-REC-PRECHECK-9 N4）: U-T（urgent）の後ろに U-Q（seismic）を置き、U-Q の本文を止めて回を走らせたままにする。
describe("P3-REC-T16 (印の直し): the redo mark and the owner stop during a run (AC11, P3-REC-D-COALESCE)", () => {
  function held(body: BodyResult) {
    const gate = { release: () => {} };
    return { gate, body: () => new Promise<BodyResult>((done) => { gate.release = () => done(body); }) };
  }
  async function twoUnits(tsunami: () => Promise<BodyResult>) {
    const t = await setup();
    const quake = held(xml(vxse53({ eventId: "20991231000502", at: iso(T0 - MINUTE) })));
    t.bodies.set("t1", tsunami);
    t.bodies.set("q1", quake.body);
    const starts = { "U-T": walkStart(null, "empty", t.now.wallTimeMs), "U-Q": walkStart(null, "empty", t.now.wallTimeMs) };
    t.h.root.attachRecovery(t.io, starts, Promise.resolve([{ unit: "U-T", kind: "listed", heads: [head("t1", "20991231000501", T0 - MINUTE)] },
      { unit: "U-Q", kind: "listed", heads: [{ ...head("q1", "20991231000502", T0 - MINUTE), unit: "U-Q", headType: "VXSE53" }] }]));
    await t.drive();
    return { t, quake: quake.gate };
  }
  const tsunamiBody = () => xml(report("20991231000501", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }]));
  const stateOf = (snapshot: DisplaySnapshot) => snapshot.recovery.progress?.find((item) => item.unit === "U-T")?.state;

  it("(a) a U-T marked during the run and adopted is published as running while the U-Q body is held", async () => {
    const tsunami = held(tsunamiBody());
    const { t, quake } = await twoUnits(tsunami.body);
    t.h.root.recoveryRefused("VTSE41");
    const from = t.snapshots.length;
    tsunami.gate.release();
    await t.drive();
    t.h.root.tick(t.now);
    expect([t.whole("U-T"), t.fetched]).toEqual([null, ["t1", "q1"]]);
    expect([...new Set(t.snapshots.slice(from).map(stateOf))]).toEqual(["running"]);
    quake.release();
    await t.drive();
  });

  it("(b) a reconnect while the U-T body waits, an adopt on the old epoch, then the owner stop: ownerStopped with one WARN, nothing running after the run", async () => {
    const tsunami = held(tsunamiBody());
    const { t, quake } = await twoUnits(tsunami.body);
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    t.h.root.recordConnected(t.now.wallTimeMs);
    tsunami.gate.release();
    await t.drive();
    expect([t.whole("U-T"), t.fetched]).toEqual(["disconnected", ["t1", "q1"]]);
    t.h.root.ownerFailed("urgent", new Error("stopped"));
    quake.release();
    await t.drive();
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect([t.walks.length, t.progress()]).toEqual([1, { unit: "U-T", state: "unsatisfied", reason: "ownerStopped" }]);
    expect((await t.warnings()).filter(([, unit]) => unit === "U-T")).toEqual([["recoveryOwnerStopped", "U-T"]]);
  });

  it("(c) a marked U-T whose body failed is running at the tick while the U-Q body is held; one fetchFailed WARN", async () => {
    const tsunami = held({ kind: "failed" });
    const { t, quake } = await twoUnits(tsunami.body);
    t.h.root.recoveryRefused("VTSE41");
    tsunami.gate.release();
    await t.drive();
    t.h.root.tick(t.now);
    expect([t.fetched, t.progress()?.state]).toEqual([["t1", "q1"], "running"]);
    expect(await t.warnings()).toEqual([["recoveryFetchFailed", "U-T"]]);
    quake.release();
    await t.drive();
  });

  it("(d) an owner stop before the startup list, which then says U-T fetchFailed through the digest: one ownerStopped, no fetchFailed", async () => {
    const t = await setup();
    const starts = { "U-T": walkStart(null, "empty", t.now.wallTimeMs) };
    let list!: (results: readonly UnitWalkResult[]) => void;
    const listed = new Promise<readonly UnitWalkResult[]>((done) => { list = done; });
    t.h.root.attachRecovery(t.io, starts, listed);
    // host と同じ順（attachRecovery の後に listed.then でダイジェスト）。ダイジェストは回の終わりより後に来る。
    const shown = listed.then((results) => t.h.root.showRecoveryDigest(results, starts, t.now));
    await t.drive();
    t.h.root.ownerFailed("urgent", new Error("stopped"));
    list([{ unit: "U-T", kind: "unsatisfied", reason: "fetchFailed", listedPages: 1 }]);
    await shown;
    await t.drive();
    expect([t.progress(), await t.warnings()]).toEqual([{ unit: "U-T", state: "unsatisfied", reason: "ownerStopped" }, [["recoveryOwnerStopped", "U-T"]]]);
  });
});

describe("P3-REC-T14 acceptance: the K7 handoff (a) on U-T (AC05 (a), 作者裁定 2026-10-28 午後)", () => {
  // 取り直しの本文は時刻の有無にかかわらず通常の版の比べだけにかける。決まらなければ採らず（held）、印も外さず、その unit は確認されない。
  const unconfirmedHeld = (t: Awaited<ReturnType<typeof setup>>) => {
    const [adopted] = t.recoveryReplies().filter((reply) => reply.result.kind === "adopted");
    return [adopted?.result.kind === "adopted" && adopted.result.inputs.map((item) => item.result), t.progress()?.state, t.whole("U-T")];
  };
  const cancelHead = (id: string, series: string) => ({ ...head(id, series, T0 - MINUTE), infoType: "取消", controlDateTime: "" });

  it("r0 の列: 時刻の無い取消の初報 → 古い警報①②（印あり）→ 一覧の最新の取消でも取消に戻さず、警報と印が残る（作者が受け入れた欠け）", async () => {
    const t = await setup();
    const series = "20991231000203";
    const cancel = vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" });
    await t.live(cancel);
    expect(tsunamiUnitCodec.decode(tsunamiUnitCodec.encode(t.h.unit("U-T"))).kind).toBe("restored");
    await t.live(report(series, T0 - 3 * MINUTE, [{ code: "311", name: "A", kind: "51" }]));
    await t.live(report(series, T0 - 2 * MINUTE, [{ code: "311", name: "A", kind: "52" }]));
    t.bodies.set("cancel", xml(cancel));
    await t.startup([cancelHead("cancel", series)]);
    expect(t.h.unit("U-T").forecasts.map((item) => [item.effective, item.source.reportDateTimeRaw, item.unconfirmed?.infoTypeRaw]))
      .toEqual([["active", iso(T0 - 2 * MINUTE), "取消"]]);
    expect(unconfirmedHeld(t)).toEqual([["held"], "unsatisfied", "startup"]);
  });

  it("r1 の T14 の 2 本目（期待を改めた）: 一覧の最新が手元の版②なら重複として採り、印は外さない（取り直しでは K7 の印を外さない）", async () => {
    const t = await setup();
    const series = "20991231000204";
    await t.live(vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" }));
    await t.live(report(series, T0 - 3 * MINUTE, [{ code: "311", name: "A", kind: "51" }]));
    const second = report(series, T0 - 2 * MINUTE, [{ code: "311", name: "A", kind: "52" }]);
    await t.live(second);
    t.bodies.set("second", xml(second));
    await t.startup([head("second", series, T0 - 2 * MINUTE)]);
    expect(t.h.unit("U-T").forecasts.map((item) => [item.effective, item.unconfirmed?.infoTypeRaw])).toEqual([["active", "取消"]]);
    expect(unconfirmedHeld(t)).toEqual([["adopted"], "recovered", null]);
  });

  it("ヘルツ r1（r1-probe:121）: 待ちの間の live の新しい警報が、一覧の時刻の無い取消で戻らない", async () => {
    const t = await setup();
    const series = "20991231000901";
    await t.live(report(series, T0 - 3 * MINUTE, [{ code: "311", name: "A", kind: "51" }]));
    const cancel = vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" });
    let release!: () => void;
    t.bodies.set("oldcancel", () => new Promise((done) => { release = () => done(xml(cancel)); }));
    await t.startup([cancelHead("oldcancel", series)]);
    await t.live(report(series, T0, [{ code: "311", name: "A", kind: "52" }]));
    release();
    await t.drive();
    expect(t.h.unit("U-T").forecasts[0]).toMatchObject({ effective: "active", source: { reportDateTimeRaw: iso(T0) } });
    expect(unconfirmedHeld(t)).toEqual([["held"], "unsatisfied", "startup"]);
  });

  it("ヘルツ r2（r2-probe:130）: 一覧を引いている間に届いた live の警報が、印と一致した取消で戻らない", async () => {
    const t = await setup();
    const series = "20991231000801";
    const cancel = vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" });
    await t.live(cancel);
    await t.live(report(series, T0 - 3 * MINUTE, [{ code: "311", name: "A", kind: "51" }]));
    let resolveList!: (value: readonly UnitWalkResult[]) => void;
    const listing = new Promise<readonly UnitWalkResult[]>((done) => { resolveList = done; });
    t.bodies.set("cancel", xml(cancel));
    t.h.root.attachRecovery(t.io, { "U-T": walkStart(null, "empty", t.now.wallTimeMs) }, listing);
    await t.drive();
    await t.live(report(series, T0, [{ code: "311", name: "A", kind: "52" }]));
    resolveList([{ unit: "U-T", kind: "listed", heads: [cancelHead("cancel", series)] }]);
    await t.drive();
    expect(t.h.unit("U-T").forecasts[0]).toMatchObject({ effective: "active", source: { reportDateTimeRaw: iso(T0) } });
    expect(unconfirmedHeld(t)).toEqual([["held"], "unsatisfied", "startup"]);
  });

  it("ヘルツ r2（r2-probe:143）: 候補を開いた後に live で付いた印をすり抜けない", async () => {
    const t = await setup();
    const series = "20991231000802";
    await t.live(report(series, T0 - 3 * MINUTE, [{ code: "311", name: "A", kind: "51" }]));
    const cancel = vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" });
    let release!: () => void;
    t.bodies.set("cancel", () => new Promise((done) => { release = () => done(xml(cancel)); }));
    await t.startup([cancelHead("cancel", series)]);
    await t.live(cancel);
    await t.live(report(series, T0, [{ code: "311", name: "A", kind: "52" }]));
    release();
    await t.drive();
    expect(t.h.unit("U-T").forecasts[0]).toMatchObject({ effective: "active", source: { reportDateTimeRaw: iso(T0) } });
    expect(unconfirmedHeld(t)).toEqual([["held"], "unsatisfied", "startup"]);
  });

  it("初回の空の起動で、時刻の無い取消が最初の報なら今どおり採られる（version.ts の初報）", async () => {
    const t = await setup();
    const series = "20991231000902";
    t.bodies.set("first", xml(vtse41({ eventId: series, at: iso(T0 - MINUTE), infoType: "取消", control: "" })));
    await t.startup([cancelHead("first", series)]);
    expect([t.h.unit("U-T").forecasts.map((item) => item.effective), t.progress()?.state]).toEqual([["cancelled"], "recovered"]);
  });
});

describe("P3-REC-T15 acceptance (r1): notices and the save ack", () => {
  it("an already-notified live warning of another series does not hide the recovered raise (H27)", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("newB", () => new Promise((done) => { release = () => done(xml(report("20991231000202", T0 - MINUTE, [{ code: "312", name: "B", kind: "51" }]))); }));
    void t.startup([head("newB", "20991231000202", T0 - MINUTE)]);
    await t.drive();
    await t.live(report("20991231000201", T0, [{ code: "311", name: "A", kind: "52" }]));
    release();
    await t.drive();
    expect(t.h.unit("U-T").intents.filter((item) => item.payload.recovered === true).map((item) => [item.subject, item.payload.level]))
      .toEqual([["normal/VTSE41/20991231000202", "warning"], ["normal/VTSE41/20991231000202", "warning"]]);
  });

  it("a save ack alone does not re-base a candidate over RES-08 (no generationConflict)", async () => {
    let ack!: () => void;
    const gate = new Promise<void>((done) => { ack = done; });
    const files = new MemoryFiles();
    files.syncDirectory = async () => { await park(gate); };
    const t = await setup(files);
    await t.live(report("20991231000300", T0 - MINUTE, [{ code: "311", name: "live", kind: "51" }]));
    let release!: () => void;
    const padded = (eventId: string) => report(eventId, T0 - MINUTE, [{ code: "312", name: "rest", kind: "62" }])
      .replace("<Body", `<!--${"x".repeat(6 * 1024 * 1024)}--><Body`);
    t.bodies.set("big1", () => new Promise((done) => { release = () => done(xml(padded("20991231000301"))); }));
    t.bodies.set("big2", xml(padded("20991231000302")));
    t.bodies.set("big3", xml(padded("20991231000303")));
    void t.startup([head("big1", "20991231000301", T0 - MINUTE), head("big2", "20991231000302", T0 - MINUTE), head("big3", "20991231000303", T0 - MINUTE)]);
    await t.drive();
    const before = t.h.unit("U-T");
    ack();
    await t.drive();
    expect([t.h.unit("U-T").forecasts, t.h.unit("U-T").persistence.currentGeneration]).toEqual([before.forecasts, before.persistence.currentGeneration]);
    release();
    await t.drive();
    expect(t.progress()?.state).toBe("recovered");
    expect(t.h.unit("U-T").persistence.savedGeneration).toBe(before.persistence.currentGeneration);
  });
});

describe("P3-REC-T13・T06 (r1): the first start after the startup list, and a hole left after the resolve", () => {
  it("the first start after a startup recovery that listed before it starts one more recovery from the boundary − 60 s; running from the request", async () => {
    const t = await setup();
    t.bodies.set("s1", xml(report("20991231000401", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    await t.startup([head("s1", "20991231000401", T0 - MINUTE)]);
    expect(t.progress()?.state).toBe("recovered");
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.h.root.tick(t.now);
    expect([t.progress()?.state, t.walks.length]).toEqual(["running", 0]);
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect(t.walks.map((plan) => plan[0].fetchFromMs)).toEqual([T0 - 2 * MINUTE]);
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    // 2 回目の start は通常の再接続のきっかけ（最初の接続の分は 1 回だけ）。
    expect(t.walks).toHaveLength(2);
  });

  it("a live input refused while the candidate is built leaves a hole after the resolve: no coverage", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("c1", () => new Promise((done) => { release = () => done(xml(report("20991231000402", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }]))); }));
    void t.startup([head("c1", "20991231000402", T0 - MINUTE)]);
    await t.drive();
    const sequence = t.next();
    t.h.root.checkpoint.boundaries.refused(envelope(t.h.root.state.runId, "VTSE41", `input-${sequence}`,
      Buffer.from(report("20991231000403", T0, [{ code: "311", name: "a", kind: "62" }])), t.now, sequence).payload.item, "verified");
    release();
    await t.drive();
    expect([t.whole("U-T"), t.h.root.checkpoint.boundaries.hasHole("U-T")]).toEqual(["startup", true]);
  });
});

describe("P3-REC-T06 contractBoundary: holes and the boundary (AC02, AC19)", () => {
  it("a refused input starts a recovery that resolves its hole; a hole opened during it is promoted; recovery inputs are not in the list", async () => {
    const t = await setup();
    t.h.root.recordConnected(t.now.wallTimeMs); // 接続のある回（接続の無い回は穴を残す、P3-RB-AC07。製品では断った入力は接続中にしか来ない）
    await t.startup([]);
    const boundaries = t.h.root.checkpoint.boundaries;
    const item = (sequence: number) => envelope(t.h.root.state.runId, "VTSE41", `input-${sequence}`,
      Buffer.from(report("20991231000061", T0, [{ code: "311", name: "a", kind: "62" }])), t.now, sequence).payload.item;
    const queued = item(t.next());
    boundaries.queued(queued, "verified");
    boundaries.completed(queued.inputSequence);
    t.advance(1_000);
    const refused = item(t.next());
    boundaries.refused(refused, "verified");
    t.h.root.recoveryRefused("VTSE41");
    expect(boundaries.boundary("U-T")).toMatchObject({ receivedAt: { wallTimeMs: queued.receivedAt }, oldestHole: "refused" });
    let release!: () => void;
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [head("d1", "20991231000062", T0 + MINUTE)] }));
    t.bodies.set("d1", () => new Promise((done) => { release = () => done(xml(report("20991231000062", T0 + MINUTE, [{ code: "311", name: "a", kind: "62" }]))); }));
    // 終わりから 60 秒は起こさない（P3-REC-D-COALESCE=A）。
    t.h.root.tick(t.now);
    await t.drive();
    expect(t.walks).toHaveLength(0);
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect(t.walks).toHaveLength(1);
    // 取り直しの間に開いた穴（2 件目の断った入力）は、採用の後に最古の穴へ繰り上がる（最初の穴は解ける）。
    const later = item(t.next());
    boundaries.refused(later, "verified");
    release();
    await t.drive();
    expect(t.progress()?.state).toBe("recovered");
    expect(boundaries.boundary("U-T")).toMatchObject({ receivedAt: { wallTimeMs: refused.receivedAt }, oldestHole: "refused" });
  });

  it("without a disconnect the adopted recovery resolves the hole to the newest list item", async () => {
    const t = await setup();
    t.h.root.recordConnected(t.now.wallTimeMs); // 接続のある回（接続の無い回は穴を残す、P3-RB-AC07。製品では断った入力は接続中にしか来ない）
    await t.startup([]);
    const boundaries = t.h.root.checkpoint.boundaries;
    const item = (sequence: number) => envelope(t.h.root.state.runId, "VTSE41", `input-${sequence}`,
      Buffer.from(report("20991231000063", T0, [{ code: "311", name: "a", kind: "62" }])), t.now, sequence).payload.item;
    boundaries.refused(item(t.next()), "verified");
    t.h.root.recoveryRefused("VTSE41");
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [head("x1", "20991231000064", T0 + 2 * MINUTE)] }));
    t.bodies.set("x1", xml(report("20991231000064", T0 + 2 * MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect(boundaries.boundary("U-T")).toEqual({ receivedAt: null, dmdataTime: T0 + 2 * MINUTE, dmdataId: "x1", oldestHole: null });
  });
});

describe("P3-REC-T13 acceptance: one recovery and its redo (AC02, AC03, P3-REC-D-COALESCE)", () => {
  it("a reconnect during a recovery only marks a redo, run once after 60 s; a stopped owner's unit is ownerStopped", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("m1", () => new Promise((done) => { release = () => done(xml(report("20991231000071", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }]))); }));
    void t.startup([head("m1", "20991231000071", T0 - MINUTE)]);
    await t.drive();
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.h.root.recoveryRefused("VTSE41");
    release();
    await t.drive();
    expect([t.walks.length, t.whole("U-T")]).toEqual([0, "disconnected"]);
    t.advance(59_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect(t.walks).toHaveLength(0);
    t.advance(1_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect([t.walks.length, t.whole("U-T"), t.progress()?.state]).toEqual([1, null, "recovered"]);
    // 停止した owner の unit は範囲から外れて ownerStopped。
    t.h.root.ownerFailed("urgent", new Error("stopped"));
    t.h.root.recoveryRefused("VTSE41");
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    expect([t.walks.length, t.progress()]).toEqual([1, { unit: "U-T", state: "unsatisfied", reason: "ownerStopped" }]);
  });
});

describe("P3-REC-T17 acceptance: freshness starts a recovery (AC13 (4), AC02 (7))", () => {
  it("an empty U-T whose startup recovery failed walks the startup range when a freshness suspicion starts it", async () => {
    const t = await setup();
    t.bodies.set("f0", { kind: "authRejected" }); // 取り損ねた後の予約（P4-BODY-RETRY-001）が付かない終わり方で、疑いだけをきっかけにする
    await t.startup([head("f0", "20991231000081", T0 - MINUTE)]);
    expect(t.progress()?.state).toBe("unsatisfied");
    t.h.root.watchFreshness(["telegram.earthquake"]);
    const ledger = t.h.root["freshness"]!.ledger;
    ledger.compare("telegram.earthquake", [head("A", "20991231000082", T0 + MINUTE)], t.h.root.state.confirmation.epoch, t.now.monotonicMs, t.now.monotonicMs);
    for (let tick = 0; tick < 3; tick += 1) { t.advance(60_000); t.h.root.tick(t.now); }
    await t.drive();
    expect(t.walks).toHaveLength(1);
    // 起点は A の受信時刻 − 60 秒ではなく、まだ覆っていない起動の範囲（7 日）。
    expect(t.walks[0][0].fetchFromMs).toBe(walkStart(null, "empty", T0).fetchFromMs);
  });
});

describe("P4-RCF-T02 acceptance: when a recovery confirms (P4-RCF-AC01 K1・K5, AC02 (1)(2))", () => {
  const E = (n: number) => `209912310004${n}`;
  const areas: readonly Area[] = [{ code: "311", name: "a", kind: "51" }];
  const shown = (t: Awaited<ReturnType<typeof setup>>) => t.h.unit("U-T").forecasts.map((item) => item.eventId).sort();
  const step = async (t: Awaited<ReturnType<typeof setup>>, ms: number) => { t.advance(ms); t.h.root.tick(t.now); await t.drive(); };
  const listing = (...heads: readonly ListHead[]) => (plan: readonly UnitWalk[]): readonly UnitWalkResult[] => plan.map(({ unit, fetchFromMs }) =>
    ({ unit, kind: "listed", heads: unit === "U-T" ? heads.filter((item) => item.receivedAtMs >= fetchFromMs) : [] }));

  it("a run that lists while the connection is cut shows its values but confirms nothing; the run after the reconnection confirms", async () => {
    const t = await setup();
    t.h.root.recordConnected(t.now.wallTimeMs);
    await t.startup([]);
    expect(t.whole("U-T")).toBeNull();
    const cut = () => t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    // 繋がり直した時の頼みが 60 秒を待つ間に、もう 1 回切れる。
    cut(); t.h.root.recordConnected(t.now.wallTimeMs); cut();
    t.listed = listing(head("w1", E(41), T0 + MINUTE));
    const body = xml(report(E(41), T0 + MINUTE, areas));
    let release = () => {};
    t.bodies.set("w1", () => new Promise((done) => { release = () => done(body); }));
    await step(t, MINUTE);
    // 本文を待つ間に繋がっても、切れている間に引いた一覧では確認しない（進み具合は、繋がった時に頼んだ次の回があるので running）。
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.bodies.set("w1", body);
    release();
    await t.drive();
    expect([t.walks.length, shown(t), t.progress()?.state, t.whole("U-T")]).toEqual([1, [E(41)], "running", "disconnected"]);
    await step(t, MINUTE);
    expect([t.walks.length, t.progress()?.state, t.whole("U-T")]).toEqual([2, "recovered", null]);
  });

  it("a suspicion that expires during a run stays through that run's adoption; the next adoption confirms", async () => {
    const t = await setup(), missed = head("missed", E(42), T0 - 20 * MINUTE), fresh = head("fresh", E(43), T0);
    t.h.root.watchFreshness(["telegram.earthquake"]);
    t.h.root.recordConnected(t.now.wallTimeMs);
    await t.startup([]);
    t.h.root["freshness"]!.ledger.compare("telegram.earthquake", [missed], t.h.root.state.confirmation.epoch, t.now.monotonicMs, t.now.monotonicMs);
    let release = () => {};
    t.bodies.set("fresh", () => new Promise((done) => { release = () => done(xml(report(E(43), T0, areas))); }));
    t.bodies.set("missed", xml(report(E(42), T0 - 20 * MINUTE, areas)));
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: unit === "U-T" ? [t.walks.length === 1 ? fresh : missed] : [] }));
    t.h.root.recoveryRefused("VTSE41");
    await step(t, MINUTE);
    await step(t, MINUTE);
    expect([t.walks.length, t.whole("U-T")]).toEqual([1, "freshnessSuspect"]);
    release();
    await t.drive();
    expect([shown(t), t.whole("U-T")]).toEqual([[E(43)], "freshnessSuspect"]);
    await step(t, MINUTE);
    expect([shown(t), t.progress()?.state, t.whole("U-T")]).toEqual([[E(42), E(43)], "recovered", null]);
  });
});

// 見直し P5-発見1・P5-発見2（受入条件 P3-REC-AC02 (7)）: 鮮度の疑いで起きる取り直しも、残っている穴と、待っている疑いの、古い方から辿る。
describe("P3-REC-AC02 (7) acceptance: a cut and a freshness suspicion together", () => {
  const A = "20991231000451", B = "20991231000452", FIRST = "20991231000453";
  const missed = (id: string, eventId: string, atMs: number) => ({ head: head(id, eventId, atMs), body: xml(report(eventId, atMs, [{ code: "311", name: "a", kind: "51" }])) });
  async function world(...later: readonly ReturnType<typeof missed>[]) {
    const t = await setup(), first = missed("first", FIRST, T0 - MINUTE);
    t.h.root.watchFreshness(["telegram.earthquake"]);
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.bodies.set("first", first.body);
    await t.startup([first.head]);
    // 本物の一覧と同じく、新しい順に、止める id の手前か下限までを返す。
    const newest = () => [first, ...later].map((item) => item.head).filter((item) => item.receivedAtMs <= t.now.wallTimeMs).sort((left, right) => right.receivedAtMs - left.receivedAtMs);
    t.listed = (plan) => plan.map(({ unit, fetchFromMs, stopAtId }) => {
      const heads = newest(), end = heads.findIndex((item) => item.id === stopAtId || item.receivedAtMs < fetchFromMs);
      return { unit, kind: "listed", heads: end < 0 ? heads : heads.slice(0, end) };
    });
    // 10 分ごとの突き合わせの一覧。前の位置より後の報だけを返す。
    t.h.root.startFreshness(async (_classification, before) => {
      const heads = newest(), position = { token: "p", latestRawReceivedAtMs: heads[0].receivedAtMs };
      return before == null ? { kind: "seeded", position } : { kind: "ok", heads: heads.filter((item) => item.receivedAtMs > before.latestRawReceivedAtMs!), position };
    });
    return { t, step: async (ms: number) => { t.advance(ms); t.h.root.tick(t.now); await t.drive(); },
      reconnect: () => { t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now }); t.h.root.recordConnected(t.now.wallTimeMs); },
      shown: () => [t.h.unit("U-T").forecasts.map((item) => item.eventId).sort(), t.whole("U-T")] };
  }

  it("a warning missed in a cut whose recovery failed is shown by a later recovery that a suspicion starts", async () => {
    const a = missed("a", A, T0 + 6 * MINUTE), b = missed("b", B, T0 + 30 * MINUTE), { t, step, reconnect, shown } = await world(a, b);
    reconnect();
    await step(8 * MINUTE);
    expect([t.fetched, shown()]).toEqual([["first", "a"], [[FIRST], "disconnected"]]); // a の本文が取れない
    for (const { head: { id }, body } of [a, b]) t.bodies.set(id, body);
    for (const ms of [1_000, 23 * MINUTE, 2 * MINUTE, MINUTE]) await step(ms); // 突き合わせが b を見つけ、2 分後に疑い、取り直す
    expect(shown()).toEqual([[A, B, FIRST], null]);
  });

  it("a report suspected before a cut is still shown by the recovery after the reconnection", async () => {
    const a = missed("a", A, T0 + MINUTE), b = missed("b", B, T0 + 12 * MINUTE), { t, step, reconnect, shown } = await world(a, b);
    for (const { head: { id }, body } of [a, b]) t.bodies.set(id, body);
    for (const ms of [1_000, 10 * MINUTE, 2 * MINUTE]) await step(ms); // 突き合わせが a を見つけ、2 分後に疑う
    // b は届く（境界が a より 10 分の余白を越えて後ろへ進む。host と同じく境界にも入れる）。
    const text = report(B, T0 + 12 * MINUTE, [{ code: "311", name: "a", kind: "51" }]), sequence = t.sequence + 1;
    t.h.root.checkpoint.boundaries.queued({ ...envelope(t.h.root.state.runId, "VTSE41", `input-${sequence}`, Buffer.from(text), t.now, sequence).payload.item, dmdataId: "b" }, "verified");
    await t.live(text);
    reconnect();
    for (const ms of [MINUTE, MINUTE]) await step(ms);
    expect(shown()).toEqual([[A, B, FIRST], null]);
  });
});

describe("P3-REC-T18 acceptance: the U-E confirmation (AC09 (4), P3-REC-D-EEW-CONFIRM=B)", () => {
  it("10 minutes after the start frame U-E normal and training are confirmed once; a cut within the 10 minutes gives none", async () => {
    const t = await setup();
    t.h.root.watchEewWindow();
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.advance(10 * MINUTE - 1);
    t.h.root.tick(t.now);
    expect(t.whole("U-E")).toBe("startup");
    t.advance(1);
    t.h.root.tick(t.now);
    expect([t.whole("U-E"), t.whole("U-E", "training"), t.whole("U-E", "test")]).toEqual([null, null, "startup"]);
    const cut = await setup();
    cut.h.root.watchEewWindow();
    cut.h.root.recordConnected(cut.now.wallTimeMs);
    cut.advance(5 * MINUTE);
    cut.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: 0, clock: cut.now });
    cut.advance(5 * MINUTE);
    cut.h.root.tick(cut.now);
    expect(cut.whole("U-E")).toBe("disconnected");
  });
});

describe("P3-REC-T20 contractBoundary: the order of the candidate requests (AC05, AC07)", () => {
  it("open→opened, adopt only after every body is done; a body after discard is dropped with a WARN; stop sends no adopt", async () => {
    const t = await setup();
    t.bodies.set("o1", xml(report("20991231000091", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }])));
    await t.startup([head("o1", "20991231000091", T0 - MINUTE)]);
    const sent = t.h.sent.filter(({ request }) => request.kind === "recovery" || request.kind === "input")
      .map(({ request }) => request.kind === "recovery" ? request.phase : "input");
    expect(sent).toEqual(["open", "input", "adopt"]);
    expect(t.recoveryReplies().map((reply) => reply.result.kind)).toEqual(["opened", "adopted"]);
    // 候補の無い owner への取り直しの本文は適用せずに WARN だけ（discard の後に mailbox に残った本文）。
    const stray = envelope(t.h.root.state.runId, "VTSE41", "input-900", Buffer.from(report("20991231000092", T0, [{ code: "311", name: "a", kind: "62" }])), t.now, 900);
    await submit(t.h, { ...stray, payload: { kind: "parser", item: { ...stray.payload.item, origin: "recovery" } } });
    expect(t.h.unit("U-T").forecasts.map((item) => item.eventId)).toEqual(["20991231000091"]);
    expect(await t.warnings()).toContainEqual(["recoveryBaseMissing", undefined]);
    // 停止の開始の後は adopt を送らない。
    const s = await setup();
    let release!: () => void;
    s.bodies.set("s1", () => new Promise((done) => { release = () => done(xml(report("20991231000093", T0 - MINUTE, [{ code: "311", name: "a", kind: "62" }]))); }));
    void s.startup([head("s1", "20991231000093", T0 - MINUTE)]);
    await s.drive();
    const stopping = s.h.root.shutdownRuntime(0, s.now);
    release();
    await s.drive();
    expect(s.h.sent.some(({ request }) => request.kind === "recovery" && request.phase === "adopt")).toBe(false);
    await s.drive();
    void stopping.catch(() => {});
  });
});

describe("P3-REC-T10 contractBoundary: the REST body lane and its slots (AC03 (2)(8)(11), RES-01)", () => {
  it("two 8 MiB bodies sit outside the live limits: a live EEW is accepted and taken first, a REST VTSE41 never blocks a live VTSE41", () => {
    const mailbox = new Mailbox();
    const at = { wallTimeMs: T0, monotonicMs: 0 };
    const sized = (inputId: string, headType: string, origin: "live" | "recovery", bytes = 16): MailboxEnvelope => {
      // mailbox は encodedByteLength で数える（本文の bytes は小さいままにする）。
      const base = envelope("run", headType, inputId, Buffer.from("<Report/>"), at, Number(inputId.slice(6)));
      return { ...base, priorityReason: headType === "VXSE43" ? "eewCandidate" : headType === "VTSE41" ? "tsunamiCandidate" : "normal",
        payload: { kind: "parser", item: { ...base.payload.item, origin, encodedByteLength: bytes, headTest: { kind: "provided", value: false },
          envelopeStatus: { kind: "provided", value: "normal" } } } };
    };
    for (const id of ["input-1", "input-2"]) expect(mailbox.enqueue(sized(id, "VTSE41", "recovery", 8 * 1024 * 1024)).kind).toBe("accepted");
    expect(mailbox.enqueue(sized("input-3", "VTSE41", "recovery")).kind).toBe("rejected");
    // 本文の枠は live の上限（16 MiB）に入れない。live の 14 MiB と EEW は受け付け、pendingItems にも数えない。
    expect(mailbox.enqueue(sized("input-4", "VPWW54", "live", 13 * 1024 * 1024)).kind).toBe("accepted");
    expect(mailbox.enqueue(sized("input-5", "VXSE43", "live")).kind).toBe("accepted");
    expect(mailbox.enqueue(sized("input-6", "VTSE41", "live")).kind).toBe("accepted");
    expect(mailbox.stats(0).pendingItems).toBe(3);
    // 処理中の REST の本文も数えない（overload の後の再接続が本文を待たない、AC03 (8)）。
    const rest = new Mailbox();
    rest.enqueue(sized("input-7", "VTSE41", "recovery"));
    expect([rest.takeNext(0)?.messageId, rest.stats(0).inFlightItems, rest.stats(0).pendingItems]).toEqual(["input-7", 0, 0]);
    const eew = mailbox.takeNext(0)!;
    expect(eew.messageId).toBe("input-5");
    expect(mailbox.takeNext(0)?.messageId).toBe("input-4");
    // EEW が終わると、先に入った REST の VTSE41 より live の VTSE41 が先に出る。
    const { item } = eew.payload;
    mailbox.complete("urgent", { kind: "parser", messageId: eew.messageId, runId: eew.runId, encodedByteLength: item.encodedByteLength, startedMonotonicMs: 0,
      completedMonotonicMs: 1, inputId: item.inputId, inputSequence: item.inputSequence });
    expect(mailbox.takeNext(1)?.messageId).toBe("input-6");
  });

  it("failures before the mailbox return the slot every time; a stop during a fetch returns it; an owner stop after inputDone returns it once", async () => {
    const t = await setup();
    t.bodies.set("w1", { kind: "failed" }); // content-type の違う本文（fetchBody が failed にする）
    await t.startup([head("w1", "20991231000101", T0 - MINUTE)]);
    for (const id of ["w2", "w3"]) {
      t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [head(id, "20991231000102", T0)] }));
      t.bodies.set(id, id === "w2" ? { kind: "lost" } : xml(report("20991231000102", T0, [{ code: "311", name: "a", kind: "62" }])));
      t.h.root.recoveryRefused("VTSE41");
      t.advance(60_000);
      t.h.root.tick(t.now);
      await t.drive();
    }
    expect([t.fetched, t.progress()?.state, t.h.root["slotsHeld"]]).toEqual([["w1", "w2", "w3"], "recovered", 0]);
    // owner の停止は本文の終わりの出来事。枠は 1 回だけ返り、遅れた返信は何も返さない。
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [head("w4", "20991231000103", T0)] }));
    t.bodies.set("w4", xml(report("20991231000103", T0, [{ code: "311", name: "a", kind: "62" }])));
    t.h.pause();
    t.h.root.recoveryRefused("VTSE41");
    t.advance(60_000);
    t.h.root.tick(t.now);
    for (let turn = 0; turn < 10; turn += 1) { t.h.flush(); await new Promise((done) => setTimeout(done, 0)); }
    t.h.root.ownerFailed("urgent", new Error("stopped"));
    t.h.flush();
    await t.drive();
    expect([t.h.root["slotsHeld"], t.progress()]).toEqual([0, { unit: "U-T", state: "unsatisfied", reason: "ownerStopped" }]);
    // 本文の取得の最中の停止: host の停止の signal で取得が lost に終わり、枠が返る。
    const s = await setup();
    let abort!: () => void;
    s.bodies.set("z1", () => new Promise((done) => { abort = () => done({ kind: "lost" }); }));
    void s.startup([head("z1", "20991231000104", T0)]);
    await s.drive();
    expect(s.h.root["slotsHeld"]).toBe(1);
    const stopping = s.h.root.shutdownRuntime(0, s.now);
    abort();
    await s.drive();
    expect(s.h.root["slotsHeld"]).toBe(0);
    void stopping.catch(() => {});
  });
});

// P3-RECOVERY-001 発注 4a: urgent の候補の当て直しの上限（P3-REC-D-REAPPLY-SHAPE=A）と、U-N の H27 が採用の step の表から作られること（P3-REC-AC12）。
describe("P3-REC-T18 acceptance: the urgent re-apply limit and the U-N raise at adoption (REAPPLY-SHAPE=A, N2-RAISE=A)", () => {
  // n 件の VTSE41（最後の 1 件は live の報の後に届く）。changeBase なら候補の途中で live の報が基点を変える。
  async function run(n: number, changeBase: boolean) {
    const t = await setup();
    let release!: () => void;
    const heads = Array.from({ length: n }, (_, at) => head(`m${at}`, String(20991231000400 + at), T0 - 2 * MINUTE));
    heads.forEach((item, at) => {
      const body = xml(report(item.eventId!, T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "62" }]));
      t.bodies.set(item.id, at < n - 1 ? body : () => new Promise((done) => { release = () => done(body); }));
    });
    void t.startup(heads);
    for (let turn = 0; turn < 4; turn += 1) await t.drive();
    if (changeBase) await t.live(report("20991231000499", T0 - MINUTE, [{ code: "313", name: "c", kind: "51" }]));
    release();
    for (let turn = 0; turn < 4; turn += 1) await t.drive();
    return t.progress();
  }
  it("28 bodies are re-applied on a changed base; 29 are generationConflict only when the base changed", async () => {
    expect(await run(28, true)).toEqual({ unit: "U-T", state: "recovered" });
    expect(await run(29, true)).toEqual({ unit: "U-T", state: "unsatisfied", reason: "generationConflict" });
    expect(await run(29, false)).toEqual({ unit: "U-T", state: "recovered" });
  });
  it("a recovered VYSE50 megaquake advisory is adopted into U-N with one info per channel carrying the pair", async () => {
    const t = await setup();
    const at = new Date(T0 - 60 * MINUTE + 32_400_000).toISOString().replace(".000Z", "+09:00");
    t.bodies.set("n1", xml(nankaiRetime(at)(nankaiXml("74_01_05_200512_VYSE50"))));
    await t.startup([{ ...head("n1", "20200512163200", T0 - 60 * MINUTE), unit: "U-N", headType: "VYSE50" }], "U-N");
    expect(t.progress("U-N")).toEqual({ unit: "U-N", state: "recovered" });
    expect(t.h.root.state.mirror["U-N"].pendingIntents.map((intent) => [intent.channel, intent.payload.level, intent.payload.recovered, intent.payload.reportDateTime]))
      .toEqual(["desktop", "sound"].map((channel) => [channel, "info", true, at]));
  });
  // 実不具合の再発防止（4a の品質レビュー r0 の P2）: 取り直しの引き下げは intent を作らないが、live なら新しい intent が置き換える古い pending
  // （保存待ちの巨大地震警戒の通知）は live と同じ規則で外す。外さないと保存の ack の後に古い警戒が鳴る。
  it("a recovered downgrade withdraws the pending megaquake-warning notices before the save ack releases them", async () => {
    let ack!: () => void;
    const gate = new Promise<void>((done) => { ack = done; });
    const files = new MemoryFiles();
    files.syncDirectory = async () => { await park(gate); };
    const t = await setup(files);
    await submit(t.h, envelope(t.h.root.state.runId, "VYSE50", "live-warning", Buffer.from(nankaiRetime(iso(T0 - 2 * MINUTE))(nankaiXml("74_01_04_200512_VYSE50"))), t.now, t.next()));
    expect(t.h.unit("U-N").intents.map((intent) => intent.payload.level)).toEqual(["critical", "critical"]);
    t.bodies.set("n2", xml(nankaiRetime(iso(T0 - MINUTE))(nankaiXml("74_01_05_200512_VYSE50"))));
    await t.startup([{ ...head("n2", "20200512163200", T0 - MINUTE), unit: "U-N", headType: "VYSE50" }], "U-N");
    expect([t.progress("U-N")?.state, t.h.unit("U-N").currents]).toMatchObject(["recovered", [{ effective: "active", status: "megaquakeAdvisory" }]]);
    ack();
    await t.drive();
    expect([t.h.unit("U-N").intents, t.notification.runs]).toEqual([[], []]);
  });
  // U-T も同じ形（津波注意報→津波予報）。Q-REC-PRECHECK-6 の M1（発注 4c）: 外した保存待ちの注意報の代わりに、live で受け続けていれば鳴る解除の info を採用の step で 1 回足す（N4）。
  it("a recovered tsunami downgrade withdraws the pending advisory notices; the save ack releases one recovered release info per channel instead (U-T, N4)", async () => {
    let ack!: () => void;
    const gate = new Promise<void>((done) => { ack = done; });
    const files = new MemoryFiles();
    files.syncDirectory = async () => { await park(gate); };
    const t = await setup(files);
    await t.live(report("20991231000500", T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "62" }]));
    expect([t.h.unit("U-T").intents.map((intent) => intent.priorityGroup), t.notification.runs.length]).toEqual([["other", "other"], 0]);
    t.bodies.set("d1", xml(report("20991231000500", T0 - MINUTE, [{ code: "311", name: "a", kind: "71" }])));
    await t.startup([head("d1", "20991231000500", T0 - MINUTE)]);
    expect([t.progress()?.state, t.h.unit("U-T").forecasts.map((item) => item.areas.map((area) => area.areaClass))]).toEqual(["recovered", [["forecast"]]]);
    ack();
    await t.drive();
    expect(t.notification.runs.map(({ attempt }) => [attempt.channel, attempt.payload.level, attempt.payload.title, attempt.payload.recovered]).sort())
      .toEqual(["desktop", "sound"].map((channel) => [channel, "info", "津波警報・注意報の解除（11:59 発表）", true]));
  });
});

// 実不具合の再発防止（C16 発注 4b-1 の品質レビュー r0 の P2、ヘルツが実走で再現）: 取り直しの本文の受信の前の回収で、拾った洪水の記録の 36 時間が
// 来ても期限切れの intent を shadow に足さない（足すと候補が live の部分集合でなく U-R が丸ごと generationConflict）。採用の後の live の期限が鳴る列は flood-unit.test.ts の同じ ID。
describe("P3-REC-T19 regression (U-R): the expiry of a recovered flood record", () => {
  const flood = (eventId: string, at: number) => floodEventId(eventId)(floodRetime(iso(at))(floodXml("16_06_01_220728_VXKO50")));
  const floodHead = (id: string, eventId: string, at: number): ListHead => ({ ...head(id, eventId, at), unit: "U-R", headType: "VXKO50" });
  const expiries = (t: Awaited<ReturnType<typeof setup>>) => t.h.unit("U-R").intents.filter((item) => item.transition === "expired");
  it("an expiry reached while the next body is awaited makes no intent and the candidate is adopted", async () => {
    const t = await setup(), old = T0 - 36 * 3_600_000 + 4_000;
    t.bodies.set("r1", xml(flood("123456789012", old)));
    let release!: () => void;
    t.bodies.set("r2", () => new Promise((done) => { release = () => done(xml(flood("123456789013", T0 - MINUTE))); }));
    await t.startup([floodHead("r1", "123456789012", old), floodHead("r2", "123456789013", T0 - MINUTE)], "U-R");
    t.advance(7_500);
    release();
    await t.drive();
    expect([t.progress("U-R")?.state, t.h.unit("U-R").currents.map((item) => [item.eventId, item.effective]), expiries(t)])
      .toEqual(["recovered", [["123456789012", "expired"], ["123456789013", "active"]], []]);
  });
  // 実不具合の再発防止 P4-URS-T03（P4-URS-AC03 (1)、見直しのパート 7 の発見 E）: 「（河川）」の節の無い続報だけを取り直しても、段が分かって確認済みになる。
  it("P4-URS-T03 regression / P4-URS-AC03: a listed follow-up without the river section is adopted with its level and confirms U-R", async () => {
    const t = await setup(), eventId = "890910000100";
    t.bodies.set("r1", xml(floodRetime(iso(T0 - MINUTE))(floodXml("16_10_01_260312_VXKO50"))
      .replace(/<Information type="指定河川洪水予報（河川）">[\s\S]*?<\/Information>/, "")));
    await t.startup([floodHead("r1", eventId, T0 - MINUTE)], "U-R");
    expect([t.progress("U-R")?.state, t.whole("U-R"), t.h.unit("U-R").currents.map((item) => item.effective === "active" ? [item.eventId, item.kinds.map((kind) => kind.level)] : null)])
      .toEqual(["recovered", null, [[eventId, [4]]]]);
  });
  // r1 の P2（Opus）: live から引き継いだ記録の期限が候補の受信の前の回収で来たら、その intent を落とさない。候補は generationConflict になり、
  // 期限切れの通知は live の回収で出る（落とすと、採用の後はもう expired で、通知がどこにも出ない）。
  it("an expiry of a record inherited from live reached in the candidate is not dropped: generationConflict, and live notifies", async () => {
    const t = await setup(), old = T0 - 36 * 3_600_000 + 4_000, at = t.next();
    await submit(t.h, envelope(t.h.root.state.runId, "VXKO50", `input-${at}`, Buffer.from(flood("123456789012", old)), t.now, at));
    await t.drive();
    // 先に 1 本を採ってから（候補が入れた本文がある状態で）、次の本文の受信の前の回収で live の記録の期限が来る。
    t.bodies.set("r1", xml(flood("123456789014", T0 - MINUTE)));
    let release!: () => void;
    t.bodies.set("r2", () => new Promise((done) => { release = () => done(xml(flood("123456789013", T0 - MINUTE))); }));
    await t.startup([floodHead("r1", "123456789014", T0 - MINUTE), floodHead("r2", "123456789013", T0 - MINUTE)], "U-R");
    t.advance(7_500);
    release();
    await t.drive();
    expect([t.progress("U-R"), t.h.unit("U-R").currents.map((item) => [item.eventId, item.effective])])
      .toEqual([{ unit: "U-R", state: "unsatisfied", reason: "generationConflict" }, [["123456789012", "active"]]]);
    t.h.root.tick(t.now);
    await t.drive();
    expect(expiries(t).map((item) => [item.subject, item.channel])).toEqual([["normal/VXKO50/123456789012", "desktop"]]);
  });
  // r2 の P2（ヘルツ）: 候補が新しい版で置き換えた live の記録の期限が同じ候補の中で来ても、基点で見えていた subject の intent は落とさない。
  it("an expiry of a live record the candidate replaced with a newer version is not dropped: generationConflict, and live notifies", async () => {
    const t = await setup(), old = T0 - 36 * 3_600_000 + 7_100, newer = old + 300, at = t.next();
    await submit(t.h, envelope(t.h.root.state.runId, "VXKO50", `input-${at}`, Buffer.from(flood("123456789012", old)), t.now, at));
    await t.drive();
    t.bodies.set("r1", xml(flood("123456789012", newer)));
    let release!: () => void;
    t.bodies.set("r2", () => new Promise((done) => { release = () => done(xml(flood("123456789013", T0 - MINUTE))); }));
    await t.startup([floodHead("r1", "123456789012", newer), floodHead("r2", "123456789013", T0 - MINUTE)], "U-R");
    // 1〜7 秒の live の tick は、live の記録の期限（7.1 秒）の前で基点を変えない。
    for (let second = 0; second < 7; second++) { t.advance(1_000); t.h.root.tick(t.now); await t.drive(); }
    t.advance(500);
    release();
    await t.drive();
    expect(t.progress("U-R")).toEqual({ unit: "U-R", state: "unsatisfied", reason: "generationConflict" });
    t.h.root.tick(t.now);
    await t.drive();
    expect(expiries(t).map((item) => [item.subject, item.channel])).toEqual([["normal/VXKO50/123456789012", "desktop"]]);
  });
});

// P3-REC-T23 acceptance（C16 発注 4c、Q-REC-PRECHECK-6 の N2〜N4、作者の裁定 2026-10-29 朝）: 取り直しの引き下げは、保存待ちの緊急群の pending を
// 候補の作成で外し、採用の step で今の段の音（normal）を 1 回足す。外した critical では adapter が呼ばれない。試験の時計は進めない（待ち始めから 1,000 ms 未満）。
describe("P3-REC-T23 acceptance (U-T): a recovered lowering replaces the waiting critical with one current-level notice", () => {
  const notices = (t: Awaited<ReturnType<typeof setup>>) => t.h.unit("U-T").intents.map((intent) => [intent.channel, intent.payload.level,
    intent.payload.title, intent.payload.recovered, intent.payload.reportDateTime]);
  const normal = ["desktop", "sound"].map((channel) => [channel, "normal", "津波警報（11:59 発表）", true, iso(T0 - MINUTE)]);
  const sent = (t: Awaited<ReturnType<typeof setup>>) => t.notification.runs.map(({ attempt }) => [attempt.channel, attempt.payload.level]).sort();
  it("(a) a reserved critical waiting for its save is withdrawn; the adopt reply changes that subject once; only the normal reaches the adapter", async () => {
    let ack!: () => void;
    const gate = new Promise<void>((done) => { ack = done; });
    const files = new MemoryFiles();
    files.syncDirectory = async () => { await park(gate); };
    const t = await setup(files);
    await t.live(report("20991231000600", T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "52" }]));
    expect(t.h.unit("U-T").intents.map((intent) => [intent.payload.level, intent.lastAttempt])).toEqual([["critical", "started"], ["critical", "started"]]);
    t.bodies.set("w1", xml(report("20991231000600", T0 - MINUTE, [{ code: "311", name: "a", kind: "51" }])));
    await t.startup([head("w1", "20991231000600", T0 - MINUTE)]);
    expect([t.progress()?.state, notices(t)]).toEqual(["recovered", normal]);
    const adopted = t.recoveryReplies().filter((reply) => reply.unit === "U-T" && reply.result.kind === "adopted");
    expect(adopted.flatMap((reply) => reply.output.displayChanges).map((change) => [change.subject, change.before?.subjects[0].severity, change.after?.subjects[0].severity]))
      .toEqual([["normal/VTSE41/20991231000600", "majorWarning", "warning"]]);
    expect(t.notification.runs).toEqual([]);
    ack();
    await t.drive();
    expect(sent(t)).toEqual([["desktop", "normal"], ["sound", "normal"]]);
  });
  it("(b) a failed critical kept over a stop is withdrawn before the probe completes; the probe then releases only the normal", async () => {
    const seeds = seeded();
    const t = await setup(new MemoryFiles(), seeds, false);
    await t.live(report("20991231000601", T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "52" }]));
    const live = t.h.unit("U-T");
    await seeds.tsunami(t.h, { ...live, intents: live.intents.map((intent) => ({ ...intent, attempts: 1, lastAttempt: "failed" as const })) });
    expect(t.h.unit("U-T").intents.map((intent) => [intent.payload.level, intent.lastAttempt])).toEqual([["critical", "failed"], ["critical", "failed"]]);
    t.bodies.set("w2", xml(report("20991231000601", T0 - MINUTE, [{ code: "311", name: "a", kind: "51" }])));
    await t.startup([head("w2", "20991231000601", T0 - MINUTE)]);
    expect([t.progress()?.state, notices(t)]).toEqual(["recovered", normal]);
    t.h.root.dispatch({ kind: "notificationProbeCompleted", channels: idleChannels, clock: t.now });
    await t.drive();
    expect(sent(t)).toEqual([["desktop", "normal"], ["sound", "normal"]]);
  });
});

// 実不具合の再発防止（C16 発注 4c の品質レビュー r0 の P2 2 件、ヘルツが実の入力の経路で再現）: 通知の容量（pending 128）の境。
describe("P3-REC-T23 regression (U-T): the lowering at the pending capacity", () => {
  // P2-1: 採用の step は H27 を N4 より先に収容する（先に足した下位群の N4 は退去の対象にならず、別系列の大津波警報を拒ませる）。
  it("a recovered major warning of another series is admitted on both channels when the lowering's N4 would fill the last two places", async () => {
    const t = await setup(new MemoryFiles(), undefined, false);
    for (let at = 0; at < 63; at++) await t.live(report(String(20991231001000 + at), T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "52" }]));
    const lowered = "20991231004000", raised = "20991231002000";
    await t.live(report(lowered, T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "62" }]));
    expect(t.h.unit("U-T").intents).toHaveLength(128);
    t.bodies.set("lower", xml(report(lowered, T0 - MINUTE, [{ code: "311", name: "a", kind: "71" }])));
    t.bodies.set("raise", xml(report(raised, T0 - MINUTE, [{ code: "311", name: "a", kind: "52" }])));
    await t.startup([head("lower", lowered, T0 - MINUTE), head("raise", raised, T0 - MINUTE)]);
    expect(t.progress()?.state).toBe("recovered");
    expect(t.h.unit("U-T").intents.filter((intent) => intent.subject.endsWith(raised)).map((intent) => [intent.channel, intent.payload.level]))
      .toEqual([["desktop", "critical"], ["sound", "critical"]]);
  });
  // P2-2: 引き下げは、新しい intent が容量で入るかによらず、その subject の緊急群の pending を外す（入らなかった channel の古い critical が保存の後に鳴らない）。
  it("a live lowering whose sound does not fit still withdraws the waiting critical sound; the save ack starts no critical", async () => {
    let ack!: () => void;
    const gate = new Promise<void>((done) => { ack = done; });
    const files = new MemoryFiles();
    files.syncDirectory = async () => { await park(gate); };
    const t = await setup(files);
    const id = "20991231003000";
    await t.live(report(id, T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "52" }]));
    for (let at = 0; at < 63; at++) await t.live(report(String(20991231005000 + at), T0 - 2 * MINUTE, [{ code: "311", name: "a", kind: "52" }]));
    await t.live(report(id, T0 - MINUTE, [{ code: "311", name: "a".repeat(10_000), kind: "51" }]));
    expect(t.h.unit("U-T").forecasts.find((item) => item.eventId === id)?.areas.map((area) => area.areaClass)).toEqual(["warning"]);
    expect(t.h.unit("U-T").intents.filter((intent) => intent.subject.endsWith(id) && intent.payload.level === "critical")).toEqual([]);
    ack();
    await t.drive();
    expect(t.notification.runs.filter(({ attempt }) => attempt.subject.endsWith(id) && attempt.payload.level === "critical")).toEqual([]);
  });
});

// P3-RECOVERY-001 発注 4b-2（Q-REC-PRECHECK-8）: U-W の取り直し。本文は fixture の京都の VPWW57 と、全国は synthetic の VPWS50 を市町村等の警報に書き換えた報。
const uwText = (name: string) => readFileSync(`test/fixtures/${name}.xml`, "utf8");
const KYOTO = uwText("15_16_02_251222_VPWW57");
const uwAt = (text: string, time: string) => text.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${time}</ReportDateTime>`);
const uwCancel = (text: string, time: string) => uwAt(text, time).replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>").replace(/<Body[\s\S]*<\/Body>/, "<Body/>");
const kyoto = (minute: number) => uwAt(KYOTO, `2020-06-22T23:${String(minute).padStart(2, "0")}:00+09:00`);
const NATIONAL = ((xml: string) => {
  const information = /<Information type="気象警報・注意報（市町村等）">([\s\S]*?)<\/Information>/.exec(xml)![1];
  const items = information.replace(/<\/Kind>/g, "<Status>発表</Status></Kind>").replace(/<Areas[^>]*>([\s\S]*?)<\/Areas>/g, "$1");
  return xml.replace(/<Body[^>]*\/>/, `<Body><Warning type="気象警報・注意報（市町村等）">${items}</Warning></Body>`);
})(uwText("weather-alert-kind-area/synthetic-vpws50-change-density-before"));
const uwHead = (id: string, headType: string, receivedAtMs: number, editorialOffice: string | null = "京都地方気象台"): ListHead =>
  ({ ...head(id, "", receivedAtMs), unit: "U-W", headType, eventId: null, editorialOffice });
async function uwLive(t: Awaited<ReturnType<typeof setup>>, type: string, text: string) {
  const at = t.next();
  await submit(t.h, envelope(t.h.root.state.runId, type, `input-${at}`, Buffer.from(text), t.now, at));
  await t.drive();
}
const uwResults = (t: Awaited<ReturnType<typeof setup>>) => t.recoveryReplies()
  .flatMap((reply) => reply.unit === "U-W" && reply.result.kind === "adopted" ? [reply.result.inputs.map((item) => item.result)] : []);
// 京都の partial の報時刻と、U-W の unavailable。
const kyotoRow = (t: Awaited<ReturnType<typeof setup>>) => [t.h.unit("U-W").partials.flatMap((item) => item.office === "京都地方気象台" ? [item.source.reportDateTimeRaw] : []),
  t.h.unit("U-W").unavailable.map((item) => [item.subject, item.reason])];

describe("P3-REC-T11 contractBoundary: the U-W entrance through the candidate (AC12, AC06; T19 の U-W の行)", () => {
  it("(a) a same-time conflict recovered is held: no FreshnessRecord or mark in the shadow, and U-W is not confirmed", async () => {
    const t = await setup();
    await uwLive(t, "VPWW57", kyoto(0));
    t.bodies.set("w1", xml(kyoto(0).replace(/(<Body[\s\S]*?<Status>)[^<]*(<\/Status>)/, "$1解除$2")));
    await t.startup([uwHead("w1", "VPWW57", T0 - MINUTE)], "U-W");
    expect([uwResults(t), t.whole("U-W") != null, t.h.unit("U-W").freshness, t.h.unit("U-W").unconfirmed]).toEqual([[["held"]], true, [], []]);
  });
  it("(b) a cancelling VPNO50 and a VPNO50 with no ending item are stale, not held, and U-W normal gets coverageVerified", async () => {
    const t = await setup();
    t.bodies.set("w1", xml(uwText("18_00_01_260830_VPNO50_issue")));
    t.bodies.set("w2", xml(uwCancel(uwText("18_00_01_260830_VPNO50_switch"), "2026-08-30T10:00:00+09:00")));
    await t.startup([uwHead("w1", "VPNO50", T0 - 2 * MINUTE, null), uwHead("w2", "VPNO50", T0 - MINUTE, null)], "U-W");
    expect([uwResults(t), t.progress("U-W")?.state, t.whole("U-W"), t.h.unit("U-W").intents]).toEqual([[["adopted", "adopted"]], "recovered", null, []]);
  });
  // 実不具合の再発防止（4b-2 の品質レビュー r0 の P2、ヘルツが再現）: 本文を待つ間に live で別の官署の新しい全国の報を採ると、当て直しで取り直しの
  // 古い VPWS50 が官署の違いで比べられずに全国の現況を巻き戻していた。
  it("(e) a recovered older VPWS50 does not roll back a newer national report of another office taken live during the candidate", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("s1", () => new Promise((done) => { release = () => done(xml(NATIONAL)); }));
    void t.startup([uwHead("s1", "VPWS50", T0 - MINUTE, "気象庁")], "U-W");
    await t.drive();
    await uwLive(t, "VPWS50", uwAt(NATIONAL, "2026-09-06T10:10:00+09:00").replace("<EditorialOffice>気象庁</EditorialOffice>", "<EditorialOffice>大阪管区気象台</EditorialOffice>"));
    release();
    await t.drive();
    const national = t.h.unit("U-W").national.normal;
    expect([uwResults(t).length, national?.office, national?.source.reportDateTimeRaw]).toEqual([1, "大阪管区気象台", "2026-09-06T10:10:00+09:00"]);
  });
  // 実不具合の再発防止（C16 の節目の総合レビューの P2-1、Q-REC-PRECHECK-10 N1）: 本文を待つ間に別の官署の live の全国報とその取消を採ると、
  // 全国の現況が空になり、取り直しの古い VPWS50 が初報として戻っていた（live の順なら空のまま、AC07・AC17）。
  it("(f) after a live cancel of the newer national report of another office, the recovered older VPWS50 does not come back", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("s1", () => new Promise((done) => { release = () => done(xml(NATIONAL)); }));
    void t.startup([uwHead("s1", "VPWS50", T0 - MINUTE, "気象庁")], "U-W");
    await t.drive();
    const osaka = (text: string) => text.replace("<EditorialOffice>気象庁</EditorialOffice>", "<EditorialOffice>大阪管区気象台</EditorialOffice>");
    await uwLive(t, "VPWS50", osaka(uwAt(NATIONAL, "2026-09-06T10:10:00+09:00")));
    await uwLive(t, "VPWS50", osaka(uwCancel(NATIONAL, "2026-09-06T10:20:00+09:00")));
    release();
    await t.drive();
    expect([uwResults(t), t.h.unit("U-W").national, t.h.unit("U-W").unavailable.map((item) => [item.subject, item.reason])])
      .toEqual([[["adopted"]], {}, [["normal/VPWS50/大阪管区気象台", "historyUnavailable"]]]);
  });
  // 契約の境界（Q-REC-PRECHECK-10 の N1 r1、AC07・AC17）: 候補と同じ官署の全国の現況があるときは同じ系列の版で比べ、別の官署の新しい取消の墓標で
  // 止めない（live の順でも A 10:10 は採られる）。
  it("(g) a recovered newer VPWS50 of the current office is adopted past a newer live cancel of another office with no current", async () => {
    const t = await setup();
    await uwLive(t, "VPWS50", uwAt(NATIONAL, "2026-09-06T10:00:00+09:00"));
    let release!: () => void;
    t.bodies.set("s1", () => new Promise((done) => { release = () => done(xml(uwAt(NATIONAL, "2026-09-06T10:10:00+09:00"))); }));
    void t.startup([uwHead("s1", "VPWS50", T0 - MINUTE, "気象庁")], "U-W");
    await t.drive();
    await uwLive(t, "VPWS50", uwCancel(NATIONAL, "2026-09-06T10:20:00+09:00").replace("<EditorialOffice>気象庁</EditorialOffice>", "<EditorialOffice>大阪管区気象台</EditorialOffice>"));
    release();
    await t.drive();
    const state = t.h.unit("U-W"), osaka = "normal/VPWS50/大阪管区気象台";
    expect([uwResults(t), state.national.normal?.office, state.national.normal?.source.reportDateTimeRaw,
      state.tombstones.some((item) => item.subject === osaka), state.unavailable.map((item) => [item.subject, item.reason])])
      .toEqual([[["adopted"]], "気象庁", "2026-09-06T10:10:00+09:00", true, [[osaka, "historyUnavailable"]]]);
  });
  it("(c) recovering a report live already has is a duplicate and does not stop the confirmation", async () => {
    const t = await setup();
    await uwLive(t, "VPWW57", kyoto(0));
    t.bodies.set("w1", xml(kyoto(0)));
    await t.startup([uwHead("w1", "VPWW57", T0 - MINUTE)], "U-W");
    expect([uwResults(t), t.progress("U-W")?.state, t.whole("U-W")]).toEqual([[["adopted"]], "recovered", null]);
  });
  it("(d) an unreadable newer version recovered keeps its freshnessSuspect after the adoption (no coverageConfirmed, M2)", async () => {
    const t = await setup();
    await uwLive(t, "VPWW57", kyoto(0));
    t.bodies.set("w1", xml(kyoto(1).replace(/(<Body[\s\S]*?<Status>)[^<]*(<\/Status>)/, "$1未知$2")));
    await t.startup([uwHead("w1", "VPWW57", T0 - MINUTE)], "U-W");
    expect(uwResults(t)).toHaveLength(1);
    expect(t.h.unit("U-W").freshness.map((item) => [item.target.subject, item.freshnessSuspect])).toEqual([["normal/VPWW57/京都地方気象台", true]]);
  });
});

// P4-URC-T02（P4-UW-RECOVERY-CUT-001 の AC01、範囲 α）: 切りの選び方を、製品の root と in-process の owner に通す。(a) は福井の府県の報と全国報、(b)(c) は京都の VPWW57 と 23 時台の全国報（X は 23:00）。
describe("P4-URC-T02 regression: the U-W cut through the root and the owner (AC01)", () => {
  const at = (minute: number) => `2020-06-22T23:${String(minute).padStart(2, "0")}:00+09:00`;
  const listHead = (id: string, headType: string, receivedAtMs: number, reportDateTime: string, office: string, infoType = "発表"): ListHead =>
    ({ ...uwHead(id, headType, receivedAtMs, office), reportDateTime, infoType });
  const weather = () => setup(undefined, undefined, true, ["telegram.earthquake", "telegram.weather"]);
  // [progress, U-W の normal の whole, 京都の partial の報時刻, 全国の現況の報時刻]
  const covered = (t: Awaited<ReturnType<typeof setup>>) => [t.progress("U-W")?.state, t.whole("U-W"), kyotoRow(t)[0], t.h.unit("U-W").national.normal?.source.reportDateTimeRaw];

  // R3 の場面の形（P3-WN-T03 と同じ組み方）: 福井の府県の報 fukui_L5 の L5 の区域を 43（L4）にした報と、同じ報時刻 06:51・Control/DateTime が 38 秒後の全国報
  // （15_18_01_250630_VPWS50 の Kind をその区域だけ 03 にした報）。X はその区域が 03 の 06:41 の全国報。
  const FUKUI = uwText("18_00_01_260830_VPWW55_fukui_L5"), BIG = uwText("15_18_01_250630_VPWS50");
  const areaOf = (item: string) => /<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/.exec(item)?.[1] ?? "";
  const raised = new Set([...FUKUI.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(([, inner]) => /<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>33<\/Code>/.test(inner) ? [areaOf(inner)] : []));
  const fukuiNational = (time: string, control: string) => uwAt(BIG, time).replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${control}</DateTime>`)
    .replace(/<Item>([\s\S]*?)<\/Item>/g, (item: string, inner: string) => !raised.has(areaOf(inner)) ? item
      : `<Item>${inner.replace(/<Kind>[\s\S]*?<\/Kind>\s*/g, "").replace("<Area>", "<Kind><Name>レベル３大雨警報</Name><Code>03</Code><Status>発表</Status></Kind><Area>")}</Item>`);

  it("(a) R3: a partial raising areas to L4 (43) and a national report of the same report time still at 03, both missed while disconnected; the reconnect run shows 43 and confirms", async () => {
    const t = await weather();
    await uwLive(t, "VPWS50", fukuiNational("2026-08-30T06:41:00+09:00", "2026-08-29T21:41:40Z"));
    await t.startup([], "U-W");
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    t.advance(5 * MINUTE);
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.bodies.set("p", xml(FUKUI.replace(/<Code>33<\/Code>/g, "<Code>43</Code>")));
    t.bodies.set("a", xml(fukuiNational("2026-08-30T06:51:00+09:00", "2026-08-29T21:51:40Z")));
    // 府県の報を受けた 38 秒後に同じ報時刻の全国報を受けた（2026-09-21 13:50 の横浜の形）。
    const p = listHead("p", "VPWW55", t.now.wallTimeMs - 3 * MINUTE, "2026-08-30T06:51:00+09:00", "福井地方気象台"),
      a = listHead("a", "VPWS50", t.now.wallTimeMs - 3 * MINUTE + 38_000, "2026-08-30T06:51:00+09:00", "気象庁");
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [p, a] }));
    t.advance(60_000);
    t.h.root.tick(t.now);
    await t.drive();
    const view = t.h.root.state.mirror["U-W"].view, fukui = view.unit === "U-W" ? view.areas.filter((area) => area.prefecture === "18" && area.operation === "normal").map((area) => Object.keys(area.codes).sort()) : null;
    // 書き換えた 7 区域の公開の行（合わせた後の勝った行）は 03 でなく 43。坂井市・永平寺町は fixture で元から 43 なので数えない（r4 のヘルツ P2）。
    const state = t.h.unit("U-W"), area = weatherCurrentAreas(state).find((item) => item.prefecture === "18" && item.operation === "normal")!;
    const detail = weatherCurrentDetail(state, { unit: "U-W", part: "areas", id: area.id, revision: area.revision, page: 0 }, { contentRevision: String(state.contentRevision) });
    const shown = detail.kind === "ok" && detail.part !== "index" ? detail.rows.flatMap(({ row }) => raised.has(row[1]) && (row[2] === "03" || row[2] === "43") ? [`${row[1]}:${row[2]}`] : []) : null;
    expect(shown).toEqual([...raised].map((code) => `${code}:43`));
    // 採用の step の音の targets（[府県, 層, 区域, 現象, 段]）に 7 区域が L4 で入る。
    expect(state.intents.map((item) => [...raised].every((code) => Array.isArray(item.payload.targets) && item.payload.targets.some((target) =>
      Array.isArray(target) && String(target[2]).split(" ").includes(code) && target[4] === 4)))).toEqual([true, true]);
    // 区域の公開の Code に 43 が入り、確認が出る。採用の step の音（H27 の引上げ、recovered の info）が desktop と sound に 1 つずつ。
    expect([t.fetched, t.progress("U-W")?.state, t.whole("U-W"), fukui?.map((codes) => codes.includes("43")), t.h.unit("U-W").intents.map((item) => [item.channel, item.payload.level])])
      .toEqual([["p", "a"], "recovered", null, [true], [["desktop", "info"], ["sound", "info"]]]);
  });

  it("(b) the r2 column: P received after A is taken, so a live A and its cancel during the wait still end with P", async () => {
    const t = await weather();
    await uwLive(t, "VPWS50", uwAt(NATIONAL, at(0)));
    let release!: () => void;
    t.bodies.set("a", () => new Promise((done) => { release = () => done(xml(uwAt(NATIONAL, at(10)))); }));
    t.bodies.set("p", xml(kyoto(5)));
    void t.startup([listHead("a", "VPWS50", T0 - 2 * MINUTE, at(10), "気象庁"), listHead("p", "VPWW57", T0 - MINUTE, at(5), "京都地方気象台")], "U-W");
    await t.drive();
    await uwLive(t, "VPWS50", uwAt(NATIONAL, at(10)));
    await uwLive(t, "VPWS50", uwCancel(NATIONAL, at(13)));
    release();
    await t.drive();
    expect([t.fetched, ...covered(t)]).toEqual([["a", "p"], "recovered", null, [at(5)], undefined]); // P4-WH-AC03 (6): 全国の報の取消の後は、全国の値が無い
  });

  it("(c) a partial whose report time is not a calendar date (2月30日) is not cut; its body is unreadable and U-W is not confirmed", async () => {
    const t = await weather();
    await uwLive(t, "VPWS50", uwAt(NATIONAL, at(0)));
    const invalid = "2020-02-30T23:05:00+09:00";
    t.bodies.set("p", xml(uwAt(KYOTO, invalid)));
    t.bodies.set("a", xml(uwAt(NATIONAL, at(10))));
    await t.startup([listHead("p", "VPWW57", T0 - 2 * MINUTE, invalid, "京都地方気象台"), listHead("a", "VPWS50", T0 - MINUTE, at(10), "気象庁")], "U-W");
    expect([t.fetched, ...covered(t)]).toEqual([["p", "a"], "unsatisfied", "unreadableReport", [], at(10)]);
  });
});

describe("P3-REC-T25 acceptance: a cancel after the U-W recovery (AC12, AC17, P3-REC-D-UW-CANCEL-HISTORY=B)", () => {
  it("(a)(b) a live cancel of a recovered partial or national report has no history: historyUnavailable", async () => {
    const t = await setup();
    t.bodies.set("s1", xml(NATIONAL));
    t.bodies.set("w1", xml(kyoto(10)));
    await t.startup([uwHead("s1", "VPWS50", T0 - 2 * MINUTE, "気象庁"), uwHead("w1", "VPWW57", T0 - MINUTE)], "U-W");
    expect([t.progress("U-W")?.state, Object.keys(t.h.unit("U-W").national), kyotoRow(t)]).toEqual(["recovered", ["normal"], [["2020-06-22T23:10:00+09:00"], []]]);
    await uwLive(t, "VPWW57", uwCancel(KYOTO, "2020-06-22T23:20:00+09:00"));
    expect(kyotoRow(t)).toEqual([[], [["normal/VPWW57/京都地方気象台", "historyUnavailable"]]]);
    await uwLive(t, "VPWS50", uwCancel(NATIONAL, "2026-09-06T11:00:00+09:00"));
    expect([t.h.unit("U-W").national, t.h.unit("U-W").unavailable.map((item) => [item.subject, item.reason])]).toEqual([{},
      [["normal/VPWW57/京都地方気象台", "historyUnavailable"], ["normal/VPWS50/気象庁", "historyUnavailable"]]]);
  });
  // X1（23:00）と X2（23:10）を受けて保存して閉じ、同じ file から起動する。
  async function restoredBase() {
    const files = new MemoryFiles();
    const saved = await setup(files);
    await uwLive(saved, "VPWW57", kyoto(0));
    await uwLive(saved, "VPWW57", kyoto(10));
    return setup(files);
  }
  // 公開の view の partials（官署と報時刻）と normal の active の件数。
  const shown = (t: Awaited<ReturnType<typeof setup>>) => { const domain = t.snapshots.at(-1)!.current.weatherCurrent;
    return [domain.delivery === "full" ? domain.view.areas.filter((item) => item.cellCount > item.restoredCellCount).map((item) => [item.source.subject.split("/")[2], item.source.reportDateTimeRaw]) : null, domain.items[0].activeCount]; };
  for (const rebased of [false, true]) it(`(c) the latest of the key is a cancel: a restored base does not go back to X1 and is historyUnavailable${rebased ? " (re-applied)" : ""}`, async () => {
    const t = await restoredBase();
    expect(kyotoRow(t)).toEqual([["2020-06-22T23:10:00+09:00"], []]);
    let release!: () => void;
    t.bodies.set("c1", () => new Promise((done) => { release = () => done(xml(uwCancel(KYOTO, "2020-06-22T23:20:00+09:00"))); }));
    void t.startup([uwHead("w1", "VPWW57", T0 - 2 * MINUTE), uwHead("c1", "VPWW57", T0 - MINUTE)], "U-W");
    await t.drive();
    if (rebased) await uwLive(t, "VPWW58", uwText("15_16_04_251222_VPWW58"));
    release();
    await t.drive();
    expect([uwResults(t), t.progress("U-W")?.state, t.whole("U-W"), kyotoRow(t)])
      .toEqual([[["adopted"]], "recovered", null, [[], [["normal/VPWW57/京都地方気象台", "historyUnavailable"]]]]);
    // 公開に出るのは、当て直しで基点に入った稚内の live の報だけ。
    const wakkanai = [["稚内地方気象台", "2020-06-22T23:00:00+09:00"]];
    expect(shown(t)).toEqual([rebased ? wakkanai : [], rebased ? 1 : 0]);
    await uwLive(t, "VPWW57", kyoto(30));
    expect(shown(t)).toEqual([[...rebased ? wakkanai : [], ["京都地方気象台", "2020-06-22T23:30:00+09:00"]], rebased ? 2 : 1]);
  });
  it("(c) on an empty base the cancel is historyUnavailable, U-W is not held and is confirmed", async () => {
    const t = await setup();
    t.bodies.set("c1", xml(uwCancel(KYOTO, "2020-06-22T23:20:00+09:00")));
    await t.startup([uwHead("c1", "VPWW57", T0 - MINUTE)], "U-W");
    expect([t.progress("U-W")?.state, t.whole("U-W"), kyotoRow(t)]).toEqual(["recovered", null, [[], [["normal/VPWW57/京都地方気象台", "historyUnavailable"]]]]);
  });
  it("(d) a live X2 during the recovery re-applies the cancel without history: historyUnavailable (the accepted loss)", async () => {
    const t = await setup();
    let release!: () => void;
    t.bodies.set("c1", () => new Promise((done) => { release = () => done(xml(uwCancel(KYOTO, "2020-06-22T23:20:00+09:00"))); }));
    void t.startup([uwHead("c1", "VPWW57", T0 - MINUTE)], "U-W");
    await t.drive();
    await uwLive(t, "VPWW57", kyoto(10));
    release();
    await t.drive();
    expect([t.progress("U-W")?.state, kyotoRow(t)]).toEqual(["recovered", [[], [["normal/VPWW57/京都地方気象台", "historyUnavailable"]]]]);
  });
});

describe("P3-REC-T26 regression: bodies are taken in the fixed order (AC04, RES-03, P3-REC-D-ORDER-AND-LIMIT=A)", () => {
  const listedHeads = (unit: RuntimeUnitId, count: number): ListHead[] => Array.from({ length: count }, (_, index) => unit === "U-Q"
    ? { ...head(`q${index}`, String(20991231200000 + index), T0 - MINUTE + index), unit, headType: "VXSE53" }
    : unit === "U-L" ? { ...uwHead(`l${index}`, "VPWW56", T0 - MINUTE + index, `office-${index}`), unit } : uwHead(`w${index}`, "VPWW57", T0 - MINUTE + index));
  it("triggers U-Q → U-L → W with 279・22・1 bodies: U-Q and U-W are recovered, U-L is recoveryLimit", async () => {
    const t = await setup(new MemoryFiles(), undefined, true, ["telegram.earthquake", "telegram.weather"]);
    const units = ["U-Q", "U-L", "U-W"] as const;
    t.h.root.attachRecovery(t.io, Object.fromEntries(units.map((unit) => [unit, walkStart(null, "empty", t.now.wallTimeMs)])),
      Promise.resolve(units.map((unit) => ({ unit, kind: "listed" as const, heads: [] }))));
    await t.drive();
    const counts = { "U-Q": 279, "U-L": 22, "U-W": 1 } as const;
    t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: listedHeads(unit, unit in counts ? counts[unit as keyof typeof counts] : 0) }));
    for (let index = 0; index < 279; index++) t.bodies.set(`q${index}`, xml(vxse53({ eventId: String(20991231200000 + index), at: iso(T0 - MINUTE) })));
    t.bodies.set("w0", xml(kyoto(0)));
    for (const type of ["VXSE53", "VPWW56", "VPWS50"]) t.h.root.recoveryRefused(type);
    t.advance(60_000);
    t.h.root.tick(t.now);
    for (let turn = 0; turn < 100 && units.some((unit) => t.progress(unit)?.state === "running"); turn++) await t.drive();
    expect(units.map((unit) => t.progress(unit))).toEqual([{ unit: "U-Q", state: "recovered" }, { unit: "U-L", state: "unsatisfied", reason: "recoveryLimit" },
      { unit: "U-W", state: "recovered" }]);
    expect([t.fetched.filter((id) => id.startsWith("l")), t.fetched.indexOf("w0") > t.fetched.indexOf("q278")]).toEqual([[], true]);
  });
  it("the startup recovery counts U-Q before U-N", async () => {
    const t = await setup();
    t.h.root.attachRecovery(t.io, { "U-N": walkStart(null, "empty", t.now.wallTimeMs), "U-Q": walkStart(null, "empty", t.now.wallTimeMs) },
      Promise.resolve([{ unit: "U-N", kind: "listed", heads: [{ ...head("n1", "E1", T0 - MINUTE), unit: "U-N", headType: "VYSE50" }] },
        { unit: "U-Q", kind: "listed", heads: [{ ...head("q1", "E2", T0 - MINUTE), unit: "U-Q", headType: "VXSE53" }] }]));
    await t.drive();
    expect(t.fetched).toEqual(["q1", "n1"]);
  });
});

// P3-RECOVERY-BOUNDARY-001: 取り直しで進んだ境界を保存に載せ、次の起動の起点にする。保存は MemoryFiles の世代の最も大きい slot を読む（次の起動が復元するもの）。
describe("P3-RECOVERY-BOUNDARY-001: the boundary a recovery advances reaches the save", () => {
  const DAY = 24 * 60 * MINUTE;
  const saved = (files: MemoryFiles, unit: RuntimeUnitId = "U-T") => {
    let best: { generation: number; inputBoundary: unknown } | null = null;
    for (const [path, bytes] of files.files) if (path.endsWith(`${unit}-A.json`) || path.endsWith(`${unit}-B.json`)) {
      const slot: { generation: number; inputBoundary: unknown } = JSON.parse(Buffer.from(bytes).toString("utf8"));
      if (best == null || slot.generation > best.generation) best = slot;
    }
    return best;
  };
  const save = async (t: Awaited<ReturnType<typeof setup>>) => { const done = t.h.root.driveCheckpoint(); await t.drive(); await done; };
  const listing = (heads: readonly ListHead[], listedThroughMs?: number): Promise<readonly UnitWalkResult[]> =>
    Promise.resolve([{ unit: "U-T", kind: "listed", heads, ...listedThroughMs == null ? {} : { listedThroughMs } }]);
  const body = (eventId: string, atMs: number, kind = "62") => xml(report(eventId, atMs, [{ code: "311", name: "a", kind }]));
  // host と同じく mailbox が受けた live の入力を境界の列へ入れてから owner へ渡す。
  const liveQueued = async (t: Awaited<ReturnType<typeof setup>>, text: string) => {
    const at = t.next();
    const input = envelope(t.h.root.state.runId, "VTSE41", `input-${at}`, Buffer.from(text), t.now, at);
    t.h.root.checkpoint.boundaries.queued(input.payload.item, "verified");
    await submit(t.h, input);
  };

  it("P3-RB-T01 acceptance / AC01・AC03・AC07: the listed-through time is saved, kept as the hole's before until the connected round, and starts the next runs", async () => {
    const files = new MemoryFiles();
    // (a) 保存の無い起動。接続の前の起動の取り直し（a1 は state を変える）→ 穴は残り、before が一覧の時刻 T1。
    const t1 = T0 - MINUTE;
    const a = await setup(files, undefined, false); // 通知の試行を始めない（停止の段が通知の確定を待たない）
    a.bodies.set("a1", body("20991231000701", T0 - 2 * MINUTE));
    a.h.root.attachRecovery(a.io, { "U-T": walkStart(null, "empty", a.now.wallTimeMs) }, listing([head("a1", "20991231000701", T0 - 2 * MINUTE)], t1));
    await a.drive();
    await save(a);
    expect(saved(files)?.inputBoundary).toEqual({ receivedAt: null, dmdataTime: t1, dmdataId: null, oldestHole: "restarted" });
    // 最初の接続の 2 巡目は T1 − 60 秒から時刻だけで止まり、空の一覧の時刻 T1' で穴を解く。
    a.h.root.recordConnected(a.now.wallTimeMs);
    const t1b = T0 + MINUTE / 2;
    a.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [], listedThroughMs: t1b }));
    a.advance(60_000);
    a.h.root.tick(a.now);
    await a.drive();
    expect(a.walks.map((plan) => plan.map((walk) => [walk.unit, walk.fetchFromMs, walk.stopAtId]))).toEqual([[["U-T", t1 - MINUTE, null]]]);
    await save(a);
    expect(saved(files)?.inputBoundary).toEqual({ receivedAt: null, dmdataTime: t1b, dmdataId: null, oldestHole: null });
    expect((await a.h.root.shutdownRuntime(a.sequence, a.now)).code).toBe(0);
    // (b) 6 日後の起動。空の一覧の採用で世代が 1 つ進み、境界は一覧の時刻 T2（接続の前なので穴は残る）。
    const b = await setup(files, undefined, true, ["telegram.earthquake"], t1b + 6 * DAY);
    const restored = b.h.root.restoredBoundaries["U-T"]!;
    expect(restored).toEqual({ restoration: "restored", boundary: { receivedAt: null, dmdataTime: t1b, dmdataId: null, oldestHole: null } });
    const generation = b.h.unit("U-T").persistence.currentGeneration, t2 = b.now.wallTimeMs + 1_000;
    b.h.root.attachRecovery(b.io, { "U-T": walkStart(restored.boundary, restored.restoration, b.now.wallTimeMs, windowOf("U-T")) }, listing([], t2));
    await b.drive();
    expect(b.h.unit("U-T").persistence.currentGeneration).toBe(generation + 1);
    await save(b);
    expect(saved(files)?.inputBoundary).toEqual({ receivedAt: null, dmdataTime: t2, dmdataId: null, oldestHole: "restarted" });
    // (c) 保存の ack の後、停止を通さずに 8 日後の起動: T2 から辿り、「7 日より前」の印は立たない。
    const c = await setup(files, undefined, true, ["telegram.earthquake"], t1b + 8 * DAY);
    const back = c.h.root.restoredBoundaries["U-T"]!;
    expect(back.boundary).toEqual({ receivedAt: null, dmdataTime: t2, dmdataId: null, oldestHole: "restarted" });
    expect(walkStart(back.boundary, back.restoration, c.now.wallTimeMs, windowOf("U-T"))).toMatchObject({ beforeWindow: false, fetchFromMs: t2 - MINUTE, stopAtId: null });
  });

  it("P3-RB-T02 contractBoundary / AC02: no grant for the unit while its adopt reply waits; a grant right after the reply carries the resolved boundary", async () => {
    const files = new MemoryFiles();
    const open = files.open.bind(files);
    let failing = true;
    files.open = async (path) => { if (failing) { failing = false; throw new Error("EIO"); } return open(path); };
    const t = await setup(files);
    await liveQueued(t, report("20991231000702", T0 - 3 * MINUTE, [{ code: "311", name: "a", kind: "62" }]));
    expect(t.h.root.checkpoint.retryAfter("U-T")).toBe(t.now.monotonicMs + 1_000);
    // 採用の返信から後の同じ owner の返信を全部止める（返信の順を入れ替えない）。owner は採用を終えている。
    let holding: string | null = null;
    t.h.hold((place, reply) => { if (reply.kind === "recoveryDone" && reply.result.kind === "adopted") holding = place; return place === holding; });
    t.bodies.set("b2", body("20991231000703", T0 - 2 * MINUTE));
    await t.startup([head("b2", "20991231000703", T0 - 2 * MINUTE)]);
    expect(t.h.held.map(({ reply }) => reply.kind)).toEqual(["recoveryDone"]);
    const from = t.h.sent.length;
    const grants = () => t.h.sent.slice(from).flatMap(({ request }) => request.kind === "checkpointGrant" && request.unit === "U-T" ? [request] : []);
    t.advance(1_000);
    t.h.root.tick(t.now);
    void t.h.root.driveCheckpoint();
    await t.drive();
    expect(grants()).toEqual([]);
    t.h.release();
    void t.h.root.driveCheckpoint();
    const resolved = { receivedAt: null, dmdataTime: T0 - 2 * MINUTE, dmdataId: "b2", oldestHole: "restarted" };
    expect(grants().map((grant) => grant.inputBoundary)).toEqual([resolved]);
    await t.drive();
    expect(saved(files)).toMatchObject({ generation: t.h.unit("U-T").persistence.currentGeneration, inputBoundary: resolved });
  });

  it("P3-RB-T04 regression / AC03 (4): a connected recovery with no list head keeps the restored boundary instead of null (2026-11-08 Mac mini, U-Q round 1)", async () => {
    const files = new MemoryFiles();
    const first = await setup(files);
    first.h.root.recordConnected(first.now.wallTimeMs);
    first.bodies.set("r1", body("20991231000704", T0 - 2 * MINUTE));
    await first.startup([head("r1", "20991231000704", T0 - 2 * MINUTE)]);
    await save(first);
    const restored = { receivedAt: null, dmdataTime: T0 - 2 * MINUTE, dmdataId: "r1", oldestHole: null };
    const second = await setup(files);
    expect(second.h.root.restoredBoundaries["U-T"]).toEqual({ restoration: "restored", boundary: restored });
    const before = saved(files)!.generation;
    second.h.root.recordConnected(second.now.wallTimeMs);
    await second.startup([]);
    expect(second.h.root.checkpoint.boundaries.boundary("U-T")).toEqual(restored);
    await save(second);
    expect(saved(files)).toMatchObject({ generation: second.h.unit("U-T").persistence.currentGeneration, inputBoundary: restored });
    expect(saved(files)!.generation).toBeGreaterThan(before);
    const third = await setup(files);
    const back = third.h.root.restoredBoundaries["U-T"]!;
    expect(walkStart(back.boundary, back.restoration, third.now.wallTimeMs, windowOf("U-T"))).toMatchObject({ fetchFromMs: T0 - 3 * MINUTE, stopAtId: "r1" });
  });

  it("P3-RB-T06 acceptance / AC05・AC07: before the startup adopt the first run saves null; after it, before round 2, the listed-through time and not the live B", async () => {
    // 保存の無い起動で、本文を止めている間に接続と live B が U-T を変えて保存する。
    const connectedBeforeAdopt = async (files: MemoryFiles) => {
      const t = await setup(files);
      let release!: () => void;
      t.bodies.set("l1", () => new Promise((done) => { release = () => done(body("20991231000705", T0 - 2 * MINUTE)); }));
      t.h.root.attachRecovery(t.io, { "U-T": walkStart(null, "empty", t.now.wallTimeMs) }, listing([head("l1", "20991231000705", T0 - 2 * MINUTE)], T0 - MINUTE));
      await t.drive();
      t.h.root.recordConnected(t.now.wallTimeMs);
      t.advance(20_000);
      await liveQueued(t, report("20991231000706", t.now.wallTimeMs, [{ code: "312", name: "b", kind: "62" }]));
      expect(saved(files)?.inputBoundary).toBeNull();
      return { t, release };
    };
    const stopped = new MemoryFiles();
    await connectedBeforeAdopt(stopped);
    const next = await setup(stopped, undefined, true, ["telegram.earthquake"], T0 + 5 * MINUTE);
    const empty = next.h.root.restoredBoundaries["U-T"]!;
    expect(empty).toEqual({ restoration: "restored", boundary: null });
    expect(walkStart(empty.boundary, empty.restoration, next.now.wallTimeMs, windowOf("U-T"))).toMatchObject({ beforeWindow: true,
      fetchFromMs: next.now.wallTimeMs - 7 * DAY });
    // 別の列（品質 r0 の P1-1）: 採用が終わった後、2 巡目の前に止める。
    const adopted = new MemoryFiles();
    const { t, release } = await connectedBeforeAdopt(adopted);
    release();
    await t.drive();
    await save(t);
    expect(saved(adopted)?.inputBoundary).toEqual({ receivedAt: null, dmdataTime: T0 - MINUTE, dmdataId: null, oldestHole: "restarted" });
    const after = await setup(adopted, undefined, true, ["telegram.earthquake"], T0 + 5 * MINUTE);
    const back = after.h.root.restoredBoundaries["U-T"]!;
    expect(walkStart(back.boundary, back.restoration, after.now.wallTimeMs, windowOf("U-T"))).toMatchObject({ fetchFromMs: T0 - 2 * MINUTE, stopAtId: null });
  });

  it("P3-RB-T07 contractBoundary / AC06: a held body keeps the hole and its before, raises one generation, and the next start fetches it again", async () => {
    const files = new MemoryFiles();
    const series = "20991231000707";
    const first = await setup(files);
    first.h.root.recordConnected(first.now.wallTimeMs);
    first.bodies.set("v1", body(series, T0 - 3 * MINUTE));
    await first.startup([head("v1", series, T0 - 3 * MINUTE)]);
    await save(first);
    const second = await setup(files);
    const generation = second.h.unit("U-T").persistence.currentGeneration;
    // 手元と同じ版（同じ EventID・ReportDateTime）で中身の違う本文。
    const changed = head("v2", series, T0 - 2 * MINUTE);
    second.bodies.set("v2", body(series, T0 - 3 * MINUTE, "51"));
    await second.startup([changed]);
    const [reply] = second.recoveryReplies().filter((item) => item.result.kind === "adopted");
    expect(reply?.result.kind === "adopted" && reply.result.inputs.map((item) => item.result)).toEqual(["held"]);
    expect([second.h.root.checkpoint.boundaries.hasHole("U-T"), second.h.unit("U-T").persistence.currentGeneration]).toEqual([true, generation + 1]);
    await save(second);
    expect(saved(files)?.inputBoundary).toEqual({ receivedAt: null, dmdataTime: T0 - 3 * MINUTE, dmdataId: "v1", oldestHole: "restarted" });
    const third = await setup(files);
    const back = third.h.root.restoredBoundaries["U-T"]!;
    third.bodies.set("v2", body(series, T0 - 3 * MINUTE, "51"));
    third.h.root.attachRecovery(third.io, { "U-T": walkStart(back.boundary, back.restoration, third.now.wallTimeMs, windowOf("U-T")) }, listing([changed]));
    await third.drive();
    expect(third.fetched).toEqual(["v2"]);
  });
});

// P3-UNIT-L-002: U-L の取り直しの H27 は採用の直前の live（at.live）と比べる（P3-UL2-D-REACH=B・P3-UL2-D-LIVE-ONLY=A）。
// 本文は 15_16_01 の VPWW56 の稚内市の Kind と ReportDateTime を替えた写し（49 = レベル 4、39 = レベル 5）。
import { areas as landslideAreas, fixtureXml as landslideXml, retime as landslideRetime } from "../landslide-unit/landslide-fixture";

const jst = (ms: number) => `${new Date(ms + 9 * 3_600_000).toISOString().slice(0, 19)}+09:00`;
const soya = (atMs: number, kind: "49" | "39") =>
  landslideRetime(jst(atMs))(landslideAreas([{ code: "0121400", kind }])(landslideXml("15_16_01_241031_VPWW56")));
const ulHead = (id: string, receivedAtMs: number): ListHead => ({ ...uwHead(id, "VPWW56", receivedAtMs, "稚内地方気象台"), unit: "U-L" });
// 本文の取得を止めて取り直しを開く（release で本文を返す）。
async function heldStartup(t: Awaited<ReturnType<typeof setup>>, text: string) {
  let release!: () => void;
  t.bodies.set("l1", () => new Promise((done) => { release = () => done(xml(text)); }));
  void t.startup([ulHead("l1", T0 - MINUTE)], "U-L");
  await t.drive();
  return async () => { release(); await t.drive(); };
}
const ulRecovered = (t: Awaited<ReturnType<typeof setup>>) => t.h.unit("U-L").intents
  .filter((intent) => "recovered" in intent.payload).map((intent) => [intent.channel, intent.payload.level]);

describe("P3-UNIT-L-002: the U-L recovery H27 compares with at.live", () => {
  it("P3-UL2-T01 regression / AC02: an L5 taken live during the candidate is not rung again as info and keeps its critical pending", async () => {
    const t = await setup();
    const c = soya(T0 - MINUTE, "39");
    await uwLive(t, "VPWW56", soya(T0 - 3 * MINUTE, "49"));
    const adopt = await heldStartup(t, c);
    await uwLive(t, "VPWW56", soya(T0 - 2 * MINUTE, "39"));
    await uwLive(t, "VPWW56", c);
    await adopt();
    expect(t.progress("U-L")).toEqual({ unit: "U-L", state: "recovered" });
    expect(ulRecovered(t)).toEqual([]);
    expect(t.h.unit("U-L").intents.map((intent) => [intent.channel, intent.payload.level])).toEqual([["desktop", "critical"], ["sound", "critical"]]);
  });

  it("P3-UL2-T02 acceptance / AC03: a recovered L4→L5 raise still makes one info pair, with and without a live L4 during the candidate", async () => {
    const still = await setup();
    await uwLive(still, "VPWW56", soya(T0 - 3 * MINUTE, "49"));
    still.bodies.set("l1", xml(soya(T0 - MINUTE, "39")));
    await still.startup([ulHead("l1", T0 - MINUTE)], "U-L");
    const moved = await setup();
    await uwLive(moved, "VPWW56", soya(T0 - 3 * MINUTE, "49"));
    const adopt = await heldStartup(moved, soya(T0 - MINUTE, "39"));
    await uwLive(moved, "VPWW56", soya(T0 - 2 * MINUTE, "49"));
    await adopt();
    for (const t of [still, moved]) {
      expect(t.progress("U-L")).toEqual({ unit: "U-L", state: "recovered" });
      expect(ulRecovered(t)).toEqual([["desktop", "info"], ["sound", "info"]]);
    }
  });

  it("P3-UL2-T03 contractBoundary / AC01 (3): after a live L5→L4 during the candidate, a newer recovered L5 is compared with live L4, not open L5", async () => {
    const t = await setup();
    await uwLive(t, "VPWW56", soya(T0 - 4 * MINUTE, "39"));
    const adopt = await heldStartup(t, soya(T0 - MINUTE, "39"));
    await uwLive(t, "VPWW56", soya(T0 - 2 * MINUTE, "49"));
    await adopt();
    expect(t.progress("U-L")).toEqual({ unit: "U-L", state: "recovered" });
    expect(ulRecovered(t)).toEqual([["desktop", "info"], ["sound", "info"]]);
  });
});

// P3-H27-LIVE-UNITS-001: U-T・U-N・U-V・U-R の取り直しの H27 も採用の直前の live（at.live）と比べる（P3-H27L-D-BASIS=A）。
// 本文は unit ごとに低い段と引上げの段の写し（U-T は津波注意報 62→津波警報 51、U-N は巨大地震注意→巨大地震警戒、U-V は浅間山のレベル 2→3、U-R は code 30→40）。
import { SAMPLE_RIVERS, rivers } from "../flood-unit/flood-fixture";
import { fixtureXml as volcanoXml, followHead as volcanoFollow, retime as volcanoRetime } from "../volcano-unit/volcano-fixture";

type H27Unit = "U-T" | "U-N" | "U-V" | "U-R";
const ASAMA = volcanoXml("45_01_01_200522_VFVO50");
const nankaiAt = (atMs: number, name: string) => { const original = nankaiXml(name); return volcanoFollow(original, nankaiRetime(jst(atMs))(original)); };
const H27_ROWS: readonly Readonly<{ unit: H27Unit; headType: string; eventId: string; low: (atMs: number) => string; high: (atMs: number) => string; ring: string }>[] = [
  { unit: "U-T", headType: "VTSE41", eventId: "20991231000601", ring: "warning",
    low: (atMs) => report("20991231000601", atMs, [{ code: "311", name: "a", kind: "62" }]), high: (atMs) => report("20991231000601", atMs, [{ code: "311", name: "a", kind: "51" }]) },
  { unit: "U-N", headType: "VYSE50", eventId: "20200512163200", ring: "info",
    low: (atMs) => nankaiAt(atMs, "74_01_05_200512_VYSE50"), high: (atMs) => nankaiAt(atMs, "74_01_04_200512_VYSE50") },
  { unit: "U-V", headType: "VFVO50", eventId: "306", ring: "info",
    low: (atMs) => volcanoFollow(ASAMA, volcanoRetime(jst(atMs))(ASAMA.replaceAll("<Code>13</Code>", "<Code>12</Code>"))), high: (atMs) => volcanoFollow(ASAMA, volcanoRetime(jst(atMs))(ASAMA)) },
  { unit: "U-R", headType: "VXKO50", eventId: "123456789012", ring: "info",
    low: (atMs) => floodEventId("123456789012")(floodRetime(jst(atMs))(rivers([{ code: "30", rivers: SAMPLE_RIVERS }])(floodXml("16_02_01_220728_VXKO50")))),
    high: (atMs) => floodEventId("123456789012")(floodRetime(jst(atMs))(rivers([{ code: "40", rivers: SAMPLE_RIVERS }])(floodXml("16_02_01_220728_VXKO50")))) },
];
// 本文の取得を止めて取り直しを開く（返り値で本文を返して採用まで回す）。
async function h27Held(t: Awaited<ReturnType<typeof setup>>, row: (typeof H27_ROWS)[number], text: string) {
  let release!: () => void;
  t.bodies.set("h1", () => new Promise((done) => { release = () => done(xml(text)); }));
  void t.startup([{ ...head("h1", row.eventId, T0 - MINUTE), unit: row.unit, headType: row.headType }], row.unit);
  await t.drive();
  return async () => { release(); await t.drive(); };
}
function h27Levels(t: Awaited<ReturnType<typeof setup>>, unit: H27Unit, recoveredOnly = false) {
  const intents: readonly Readonly<{ channel: string; payload: Readonly<{ level: string }> }>[] = t.h.unit(unit).intents;
  return intents.filter((intent) => !recoveredOnly || "recovered" in intent.payload).map((intent) => [intent.channel, intent.payload.level]);
}
const h27Recovered = (t: Awaited<ReturnType<typeof setup>>, unit: H27Unit) => h27Levels(t, unit, true);

describe("P3-H27-LIVE-UNITS-001: the U-T・U-N・U-V・U-R recovery H27 compares with at.live", () => {
  for (const row of H27_ROWS) {
    it(`P3-H27L-T01 regression / AC02 (${row.unit}): a raise taken live during the candidate is not rung again at adoption and keeps its pending`, async () => {
      for (const liveC of row.unit === "U-T" ? [false] : [false, true]) {
        const t = await setup();
        const c = row.high(T0 - MINUTE);
        await uwLive(t, row.headType, row.low(T0 - 3 * MINUTE));
        const adopt = await h27Held(t, row, c);
        await uwLive(t, row.headType, row.high(T0 - 2 * MINUTE));
        if (liveC) await uwLive(t, row.headType, c);
        const before = h27Levels(t, row.unit);
        await adopt();
        expect([liveC, t.progress(row.unit)]).toEqual([liveC, { unit: row.unit, state: "recovered" }]);
        expect([liveC, h27Recovered(t, row.unit), h27Levels(t, row.unit)]).toEqual([liveC, [], before]);
      }
    });

    it(`P3-H27L-T02 acceptance / AC03 (${row.unit}): a raise first seen by the recovery still makes one recovered pair, with and without a live low report`, async () => {
      const still = await setup();
      await uwLive(still, row.headType, row.low(T0 - 3 * MINUTE));
      await (await h27Held(still, row, row.high(T0 - MINUTE)))();
      const moved = await setup();
      await uwLive(moved, row.headType, row.low(T0 - 3 * MINUTE));
      const adopt = await h27Held(moved, row, row.high(T0 - MINUTE));
      await uwLive(moved, row.headType, row.low(T0 - 2 * MINUTE));
      await adopt();
      for (const t of [still, moved]) {
        expect(t.progress(row.unit)).toEqual({ unit: row.unit, state: "recovered" });
        expect(h27Recovered(t, row.unit)).toEqual([["desktop", row.ring], ["sound", row.ring]]);
      }
    });

    it(`P3-H27L-T03 contractBoundary / AC04・AC01 (3) (${row.unit}): after a live lowering during the candidate, a newer recovered raise is compared with live, not open`, async () => {
      const t = await setup();
      await uwLive(t, row.headType, row.high(T0 - 4 * MINUTE));
      const adopt = await h27Held(t, row, row.high(T0 - MINUTE));
      await uwLive(t, row.headType, row.low(T0 - 2 * MINUTE));
      await adopt();
      expect(t.progress(row.unit)).toEqual({ unit: row.unit, state: "recovered" });
      expect(h27Recovered(t, row.unit)).toEqual([["desktop", row.ring], ["sound", row.ring]]);
    });
  }
});

// P4-TERMINAL-RECOVERED-WARNING-001: 切断中に出た警報を取り直しの採用で端末に出す。root が反映した採用の口に本物の端末をつなぎ、書いた行を見る。
import { createRenderer } from "../../src/terminal/format";
import { createTerminalOutput } from "../../src/terminal/output";

const DAY_MS = 24 * 60 * MINUTE, HOUR = 60 * MINUTE;
const tagOf = (tag: string, text: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(text)?.[1] ?? null;
const atOf = (text: string) => Date.parse(tagOf("ReportDateTime", text)!);
const typeOf = (text: string) => /<Title>震度速報/.test(text) ? "VXSE51" : /<Title>震源・震度に関する情報/.test(text) ? "VXSE53" : /<Title>津波警報/.test(text) ? "VTSE41" : /<Title>火山現象に関する海上警報/.test(text) ? "VFSV52" : /<Title>噴火警報/.test(text) ? "VFVO50" : /<Title>指定河川/.test(text) ? "VXKO50" : /<Title>北海道/.test(text) ? "VYSE60"
  : /<Title>南海トラフ/.test(text) ? "VYSE50" : /（集約通報）/.test(text) ? "VPWS50" : /（土砂）/.test(text) ? "VPWW56" : /（暴風）/.test(text) ? "VPWW58" : /特別警報報知/.test(text) ? "VPNO50" : "VPWW55";
const TR_UNITS: Readonly<Record<string, RuntimeUnitId>> = { VTSE41: "U-T", VFVO50: "U-V", VXKO50: "U-R", VYSE60: "U-N", VYSE50: "U-N", VPWW56: "U-L", VXSE51: "U-Q", VXSE53: "U-Q" };
// 発表と送信の時刻（Control/DateTime）を一緒に替える（新旧は送信の時刻でも比べる）。
const timed = (text: string, time: string) => uwAt(text, time).replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${new Date(Date.parse(time)).toISOString()}</DateTime>`);
const bandTitle = (line: string) => /^━ (.*?) ━/.exec(line)?.[1] ?? null;

const trOpen: (() => Promise<void>)[] = [];
const closeTerminals = async () => { for (const close of trOpen.splice(0)) await close(); };
async function trWorld(startMs: number, probe = true, files?: MemoryFiles) {
  const t = await setup(files, undefined, probe, ["telegram.earthquake", "telegram.weather", "telegram.volcano"], startMs);
  const renderer = createRenderer(0), lines: string[] = [];
  const terminal = createTerminalOutput({ clock: () => t.now, tipInterval: 0, notify: async () => {},
    write: (batch, done) => { const text = renderer.render({ ...batch, columns: 80 }); if (text !== "") lines.push(...text.replace(/\n$/, "").split("\n")); done(); } });
  // host と同じく、届いた順に inputDone を端末へ渡す（採用の返信の前に届いた分は先に渡す）。
  let fed = 0, read = 0, attached = false, count = 0;
  const feed = () => { for (; fed < t.h.delivered.length; fed += 1) { const { reply } = t.h.delivered[fed]; if (reply.kind === "inputDone") terminal.sink.inputDone(reply); } };
  t.reflected = (reply) => { feed(); terminal.sink.recoveryDone(reply); };
  const added = () => { feed(); const from = lines.slice(read); read = lines.length; return from; };
  const w = {
    t, added,
    moveTo(ms: number) { if (ms > t.now.wallTimeMs) t.advance(ms - t.now.wallTimeMs); },
    async live(text: string): Promise<readonly string[]> { w.moveTo(atOf(text) + 1_000); await uwLive(t, typeOf(text), text); return added(); },
    // 取り直しの一覧に texts（受けた順）を載せて採用まで回す。before は最後の本文の応答を止めている間にすること。noEvent は一覧の頭の EventID が欠けた形（本文を絞らずに取る）。
    async recover(texts: readonly string[], before?: () => Promise<unknown>, noEvent = false): Promise<readonly string[]> {
      const unit = TR_UNITS[typeOf(texts[0])] ?? "U-W", replies = t.recoveryReplies().length;
      if (attached) { t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now }); t.advance(1_000); t.h.root.recordConnected(t.now.wallTimeMs); t.advance(60_000); }
      let release = () => {};
      const heads = texts.map((text, at): ListHead => {
        const id = `tr${count += 1}`, status = tagOf("Status", text), operation = status === "訓練" ? "training" : status === "試験" ? "test" : "normal", body = xml(text);
        t.bodies.set(id, before == null || at < texts.length - 1 ? body : () => new Promise((done) => { release = () => done(body); }));
        return { ...head(id, "", t.now.wallTimeMs - 1_000 + at, operation), unit, headType: typeOf(text), eventId: noEvent ? null : tagOf("EventID", text), editorialOffice: tagOf("EditorialOffice", text), controlStatus: status ?? "" };
      });
      const listed: UnitWalkResult = { unit, kind: "listed", heads };
      if (attached) { t.listed = (plan) => plan.map((walk) => walk.unit === unit ? listed : { unit: walk.unit, kind: "listed", heads: [] }); t.h.root.tick(t.now); }
      else t.h.root.attachRecovery(t.io, { [unit]: walkStart(null, "empty", t.now.wallTimeMs, windowOf(unit)) }, Promise.resolve([listed]));
      attached = true;
      const ended = () => t.recoveryReplies().slice(replies).find((reply) => reply.result.kind !== "opened")?.result;
      for (let turn = 0; turn < 60 && ended() == null; turn += 1) { await t.drive(); if (turn === 3 && before != null) { await before(); release(); } }
      const result = ended();
      // 採用できた取り直しは本文が全部当たっている（0 行が「本文を取らなかった」で通らないように）。
      if (result?.kind === "adopted") expect(result.inputs.map((input) => input.result)).toEqual(texts.map(() => "adopted"));
      w.last = result?.kind ?? null;
      return added();
    },
    last: null as string | null,
  };
  trOpen.push(() => terminal.close());
  return w;
}
const recoveredTitles = (lines: readonly string[]) => lines.flatMap((line) => { const title = bandTitle(line); return title == null ? [] : [title]; });
const trForecast = (eventId: string, atMs: number, kind: string, infoType?: "取消") => vtse41({ eventId, at: jst(atMs), infoType, areas: [{ code: "311", name: "千葉県内房", kind }] });

describe("P4-TERMINAL-RECOVERED-WARNING-001 の受入条件", () => {
  const A = "20991231000801", AGAIN = "津波警報（再取得）";
  afterEach(closeTerminals);

  it("P4-TR-T01 acceptance: 切断中の津波警報・解除・段の下がり・取消が、採用の時に 1 ブロックだけ出る", async () => {
    // (a) 実物の大津波警報。題名の後の行は live で受けた時と同じ。
    const real = uwText("32-39_11_02_250206_VTSE41"), start = Date.parse("2011-03-11T14:52:00+09:00");
    const live = await (await trWorld(start)).live(real), lost = await (await trWorld(start)).recover([real]);
    expect(recoveredTitles(lost)).toEqual(["大津波警報・津波警報・津波注意報・津波予報（再取得）"]);
    expect([lost.filter((line) => line.includes("（再取得）")).length, lost.some((line) => line.endsWith("14:49:00 発表 ━")), lost.some((line) => /岩手県 +巨大 /.test(line)), lost.some((line) => /宮城県 +巨大 +15:00/.test(line))])
      .toEqual([1, true, true, true]);
    const below = (lines: readonly string[]) => lines.slice(lines.findIndex((line) => bandTitle(line) != null) + 1);
    expect(below(lost)).toEqual(below(live));

    // (b) 警報 → 警報解除。同じ本文の 2 回目は 0 行。
    const b = await trWorld(T0);
    await b.live(trForecast(A, T0, "51"));
    const released = trForecast(A, T0 + MINUTE, "50");
    b.moveTo(T0 + 2 * MINUTE);
    expect(recoveredTitles(await b.recover([released]))).toEqual([AGAIN]);
    expect([await b.recover([released]), b.last]).toEqual([[], "adopted"]);
    // (c) 警報 → 津波注意報解除（報の字からは警報だったと分からない）。
    const c = await trWorld(T0);
    await c.live(trForecast(A, T0, "51"));
    c.moveTo(T0 + 2 * MINUTE);
    expect(recoveredTitles(await c.recover([trForecast(A, T0 + MINUTE, "60")]))).toEqual([AGAIN]);
    // (d) 記録なし → 警報解除だけ。番号の要素が無い形と、空の形も同じ（P4-TSR-T02）。
    for (const code of ["<Code>50</Code>", "", "<Code></Code>"])
      expect(recoveredTitles(await (await trWorld(T0 + 2 * MINUTE)).recover([released.replace("<Code>50</Code></Kind>", `${code}</Kind>`)])), code).toEqual([AGAIN]);
    // (e) 取消。題名は live の取消の題名の全体の後に印。
    const cancel = trForecast(A, T0 + MINUTE, "51", "取消"), liveCancel = await trWorld(T0), e = await trWorld(T0);
    await liveCancel.live(trForecast(A, T0, "51"));
    await e.live(trForecast(A, T0, "51"));
    const [title] = recoveredTitles(await liveCancel.live(cancel));
    e.moveTo(T0 + 2 * MINUTE);
    expect(recoveredTitles(await e.recover([cancel]))).toEqual([`${title}（再取得）`]);
    expect(title).toContain(" 取消");
    // (f) 段の下がり。その後の live の警報は、電文に前の区分が無いので引き上げの行を出さない（端末は取り直した報と比べない、P4-TLT-AC01 (1)）。
    const f = await trWorld(T0);
    await f.live(trForecast(A, T0, "51"));
    f.moveTo(T0 + 2 * MINUTE);
    expect(recoveredTitles(await f.recover([trForecast(A, T0 + MINUTE, "62")]))).toEqual([AGAIN]);
    const raised = await f.live(trForecast(A, f.t.now.wallTimeMs, "51"));
    expect([raised.filter((line) => line.includes("津波警報に引き上げ")), recoveredTitles(raised)]).toEqual([[], ["津波警報"]]);
    // (g) 地震 A の警報と「A B」の警報解除を同じ採用で採る。
    const g = await (await trWorld(T0 + 2 * MINUTE)).recover([trForecast(A, T0, "51"), trForecast(`${A} 20991231000802`, T0 + MINUTE, "50")]);
    expect([recoveredTitles(g), g.some((line) => line.includes("警報解除"))]).toEqual([[AGAIN], true]);
    // (h) live で津波注意報 → 見ていない津波警報 → 津波注意報に下がった報だけを取る。前の区分の字で 1。前の区分も注意報なら 0。
    for (const [last, titles] of [["51", [AGAIN]], ["62", []]] as const) {
      const h = await trWorld(T0);
      await h.live(trForecast(A, T0, "62"));
      h.moveTo(T0 + 2 * MINUTE);
      const text = trForecast(A, T0 + MINUTE, "62").replace(/(<Category>\s*<Kind>[\s\S]*?<\/Kind>)(?:\s*<LastKind>[\s\S]*?<\/LastKind>)?/, `$1<LastKind><Name>前の区分</Name><Code>${last}</Code></LastKind>`);
      expect(text).toContain("前の区分");
      expect(recoveredTitles(await h.recover([text]))).toEqual(titles);
    }
    // (i) live で X に津波警報 → 見ていない報で X は注意報・Y に津波警報 → 「A B」で取消。途中の報は出さず、最後に採った取消だけが出る。要約の件数は live の 1 だけ。
    const i = await trWorld(T0);
    await i.live(trForecast(A, T0, "51"));
    i.moveTo(T0 + 3 * MINUTE);
    const moved = vtse41({ eventId: A, at: jst(T0 + MINUTE), areas: [{ code: "311", name: "千葉県内房", kind: "62" }, { code: "312", name: "千葉県九十九里・外房", kind: "51" }] });
    expect(recoveredTitles(await i.recover([moved, trForecast(`${A} 20991231000802`, T0 + 2 * MINUTE, "51", "取消")]))).toEqual([`${title}（再取得）`]);
    // (k) 記録なし → 本文に「警報解除」の区分が残った取消。取り消した警報は端末に出ていないので 0。
    expect(await (await trWorld(T0 + 2 * MINUTE)).recover([released.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>")])).toEqual([]);
    // (j) 記録なし → Area/Code の無い区域の警報解除。
    expect(recoveredTitles(await (await trWorld(T0 + 2 * MINUTE)).recover([vtse41({ eventId: A, at: jst(T0 + MINUTE), areas: [{ name: "千葉県内房", kind: "50" }] })]))).toEqual([AGAIN]);
  });

  const KIND33 = /(<Kind>\s*<Name>)レベル５大雨特別警報(<\/Name>\s*<Code>)33(<\/Code>)/g;
  // Body の Item のうち、区域 code のものだけを書き換える。
  const itemAt = (text: string, code: string, change: (item: string) => string) => { const from = text.indexOf("<Body"); return text.slice(0, from)
    + text.slice(from).replace(/<Item>[\s\S]*?<\/Item>/g, (item) => new RegExp(`<Code>${code}</Code>\\s*</Area>`).test(item) ? change(item) : item); };
  const special = (item: string) => item.replace("<Area>", "<Kind><Name>レベル５大雨特別警報</Name><Code>33</Code><Status>発表</Status></Kind><Area>");
  const day = (time: string) => `2026-08-30T${time}:00+09:00`;
  const L5 = uwText("18_00_01_260830_VPWW55_fukui_L5"), LOWER = uwText("18_00_01_260830_VPWW55_fukui_downgrade"), BASE = uwText("synthetic_VPWS50_fukui_base");
  const lowered = (time: string) => timed(BASE.replace(KIND33, "$1レベル４大雨危険警報$243$3"), day(time));

  it("P4-TR-T02 contractBoundary: 対象の段の範囲と、出さない報（分野の表）", async () => {
    const volcano = uwText("45_02_01_200522_VFVO50"), flood = uwText("16_11_01_260312_VXKO50"), investigating = nankaiXml("74_01_01_200512_VYSE50"), alert = nankaiXml("74_01_04_200512_VYSE50");
    const training = uwText("32-39_12_02_250206_VTSE41");
    const advisory = timed(nankaiXml("74_01_05_200512_VYSE50"), new Date(atOf(alert) + DAY_MS + 9 * 60 * MINUTE).toISOString().replace(".000Z", "+09:00"));
    const marine = timed(uwText("46_01_01_170103_VFSVii").replaceAll("506", "315").replaceAll("桜島", "箱根山"), "2020-05-22T14:26:00+09:00");
    const lastKind = (text: string, code: string) => text.replace(/(<LastKind>\s*<Name>[^<]*<\/Name>\s*<Code>)\d+/g, `$1${code}`);
    // 福井の嶺北に暴風警報（前の区分は特別警報でない）も載る全国の報と、その後の府県の解除。
    const stormy = itemAt(lowered("07:00"), "180010", (item) => item.replace("<Area>", "<Kind><Name>暴風警報</Name><Code>05</Code><Status>発表</Status></Kind><Area>"));
    const clear = timed(uwText("18_00_01_260830_VPWW55_fukui_release"), day("11:55"));
    const landslide = uwText("15_16_01_241031_VPWW56").replace(/<Code>49<\/Code>/g, "<Code>39</Code>");
    // 暴風の報を福井の官署と区域に書き換える。石川の報は福井の危険警報の報から作る。
    const storm = timed(uwText("15_16_04_251222_VPWW58"), day("07:00")).replaceAll("稚内地方気象台", "福井地方気象台").replace(/(<Area>\s*<Name>[^<]*<\/Name>\s*<Code>)01/g, "$118");
    const ishikawa = timed(LOWER, day("07:05")).replaceAll("福井地方気象台", "金沢地方気象台").replace(/(<Area>\s*<Name>[^<]*<\/Name>\s*<Code>)18/g, "$117");
    type Row = Readonly<{ name: string; live?: readonly string[]; texts: readonly string[]; at?: number; titles: readonly string[]; notices?: readonly (readonly string[])[] }>;
    const WEATHER = "福井県大雨警報・注意報", NATIONWIDE = "気象警報・注意報（集約通報） 全国（再取得）";
    const rows: readonly Row[] = [
      // 記録なしで 1
      { name: "大雨特別警報", texts: [L5], titles: [`${WEATHER}（再取得）`] },
      { name: "噴火警戒レベル 5", texts: [volcano], titles: ["噴火警報・予報 箱根山（再取得）"] },
      { name: "洪水のレベル 5", texts: [flood], titles: ["最上川中流レベル５氾濫特別警報（再取得）"] },
      { name: "土砂のレベル 5", texts: [landslide], titles: ["宗谷地方土砂災害警報・注意報（再取得）"] },
      { name: "巨大地震警戒", texts: [alert], titles: ["南海トラフ地震臨時情報（巨大地震警戒）（再取得）"] },
      { name: "後発地震注意情報", texts: [nankaiXml("80_01_01_240821_VYSE60")], titles: ["北海道・三陸沖後発地震注意情報（再取得）"] },
      { name: "前の区分が特別警報の危険警報", texts: [LOWER], titles: [`${WEATHER}（再取得）`] },
      // live の後で 1
      { name: "洪水 5 → 3", live: [flood], texts: [uwText("16_11_02_260312_VXKO50").replace(/<Code>51<\/Code>/g, "<Code>31</Code>")], titles: ["最上川中流レベル５氾濫特別警報（再取得）"] },
      { name: "噴火 5 → 3", live: [volcano], texts: [timed(volcano.replaceAll("<Code>15</Code>", "<Code>13</Code>"), "2020-05-22T14:26:00+09:00")], titles: ["噴火警報・予報 箱根山（再取得）"] },
      { name: "全国の報が下げる（端末の最後の表と同じ）", live: [lowered("06:40"), L5], texts: [lowered("07:00")], titles: [NATIONWIDE] },
      // P4-WH-T03 (c)（P4-WH-AC07 (7)）: 解除済みの特別警報が、全国の報の値から戻って 1 回知らせる。
      { name: "解除の報の取消で、全国の報の特別警報が出る", live: [timed(BASE, day("06:50")), timed(BASE, day("07:00")), timed(clear, day("07:01")), timed(clear, day("07:02"))],
        texts: [timed(uwCancel(clear, day("07:03")), day("07:03"))], titles: [`${WEATHER} 取消（再取得）`],
        notices: ["desktop", "sound"].map((channel) => [channel, "info", "大雨特別警報（07:00 発表）"]) },
      { name: "全国の報と府県の報がどちらも下げる", live: [L5], texts: [lowered("07:00"), LOWER], titles: [NATIONWIDE] },
      { name: "終了の報知が先に特別警報を消し、後の危険警報の報が続く", live: [L5], texts: [uwText("18_00_01_260830_VPNO50_switch"), timed(LOWER, day("11:50"))], titles: [`${WEATHER}（再取得）`] },
      { name: "レベル 5 の後に海上警報を live で受けた火山", live: [marine], texts: [volcano], titles: ["噴火警報・予報 箱根山（再取得）"] },
      { name: "記録なしで、前の区分がレベル 5 の火山", texts: [lastKind(volcano.replaceAll("<Code>15</Code>", "<Code>13</Code>"), "15")], titles: ["噴火警報・予報 箱根山（再取得）"] },
      { name: "記録なしで、前の区分がレベル 5 の土砂", texts: [lastKind(uwText("15_16_01_241031_VPWW56"), "39")], titles: ["宗谷地方土砂災害警報・注意報（再取得）"] },
      { name: "暴風警報も載る全国の報", texts: [stormy], titles: [NATIONWIDE] },
      // 0
      { name: "危険警報の報の取消（前の特別警報の報へ戻らない）", live: [L5, LOWER], texts: [timed(uwCancel(LOWER, day("11:50")), day("11:50"))], titles: [] },
      { name: "府県の解除の後の、暴風警報も載る古い全国の報", live: [clear], texts: [stormy], titles: [] },
      { name: "津波注意報だけ", texts: [uwText("38-39_02_01_250206_VTSE41")], titles: [] },
      { name: "噴火警戒レベル 3", texts: [uwText("45_01_01_200522_VFVO50")], titles: [] },
      { name: "訓練の大津波警報", texts: [training], titles: [] },
      { name: "試験の大津波警報", texts: [training.replace("<Status>訓練</Status>", "<Status>試験</Status>")], titles: [] },
      { name: "同じ府県の別の現象", live: [L5], texts: [storm], titles: [] },
      { name: "特別警報の終了の報知だけ", live: [L5], texts: [uwText("18_00_01_260830_VPNO50_switch")], titles: [] },
      { name: "下がった後の、古い全国の特別警報の表", live: [LOWER], texts: [BASE], titles: [] },
      { name: "対象の段の区域が全部負けた全国の表（AC02 の (iv)）", live: [L5, ishikawa], texts: [itemAt(lowered("07:00"), "170000", special)], titles: [] },
      // 南海トラフ
      { name: "調査中と巨大地震警戒を同じ採用で", texts: [investigating, alert], titles: ["南海トラフ地震臨時情報（巨大地震警戒）（再取得）"] },
      { name: "期限の切れた巨大地震警戒", texts: [alert], at: atOf(alert) + 15 * DAY_MS, titles: [] },
      { name: "live の警戒の翌日の注意", live: [alert], texts: [advisory], at: atOf(alert) + 2 * DAY_MS, titles: ["南海トラフ地震臨時情報（巨大地震注意）（再取得）"] },
      { name: "live の警戒の翌日の、取り直す時には期限の切れた注意", live: [alert], texts: [advisory], at: atOf(alert) + 9 * DAY_MS, titles: [] },
    ];
    const results: [string, readonly string[], string | null][] = [];
    for (const row of rows) {
      const w = await trWorld(atOf(row.live?.[0] ?? row.texts[0]));
      for (const text of row.live ?? []) await w.live(text);
      w.moveTo(row.at ?? Math.max(...row.texts.map(atOf)) + MINUTE);
      const lines = await w.recover(row.texts);
      results.push([row.name, row.titles.length === 0 ? lines : recoveredTitles(lines), w.last]);
      if (row.notices != null) expect([row.name, w.t.h.unit("U-W").intents.map((item) => [item.channel, item.payload.level, item.payload.title])]).toEqual([row.name, row.notices]);
      await closeTerminals();
    }
    expect(results).toEqual(rows.map((row) => [row.name, row.titles, "adopted"]));
  }, 120_000);

  it("P4-TR-T03 contractBoundary: 二度出さない・当て直し・捨てた取り直し・反映されない返信・全国の表", async () => {
    const ids = (w: Awaited<ReturnType<typeof trWorld>>, unit: "U-T" | "U-W") => { const intents: readonly Readonly<{ id: string }>[] = w.t.h.unit(unit).intents; return intents.map((intent) => intent.id); };
    // (a) live で出した警報と同じ本文。
    const a = await trWorld(T0), warning = trForecast(A, T0, "51");
    await a.live(warning);
    const rung = ids(a, "U-T");
    expect([await a.recover([warning]), a.last, ids(a, "U-T")]).toEqual([[], "adopted", rung]);
    expect(rung).toHaveLength(2);
    // (b) 本文の応答を止めている間に live で新しい報を受けた古い警報は、当て直しで負ける。
    const b = await trWorld(T0 + MINUTE);
    const shown = await b.recover([warning], async () => { await uwLive(b.t, "VTSE41", trForecast(A, T0 + MINUTE, "52")); });
    expect([recoveredTitles(shown), b.last, ids(b, "U-T").length]).toEqual([["津波警報"], "adopted", 2]);
    // (c)(e) 28 通を越えた候補: 基点が変われば捨てて 0、変わらなければ 29 通とも出る。
    const many = Array.from({ length: 29 }, (_, at) => trForecast(String(20991231000900 + at), T0, "51"));
    const c = await trWorld(T0 + MINUTE);
    const dropped = await c.recover(many, async () => { await uwLive(c.t, "VTSE41", trForecast(A, T0 + MINUTE, "62")); });
    expect([recoveredTitles(dropped), c.last, ids(c, "U-T").length]).toEqual([["津波警報"], "generationConflict", 2]);
    const e = await trWorld(T0 + MINUTE);
    expect([recoveredTitles(await e.recover(many)), e.last]).toEqual([many.map(() => AGAIN), "adopted"]);
    // (d) 前の区分がレベル 5 の土砂の解除。発表から 48 時間未満は記録が残るので、手元の記録によらず 1 回だけ出る。48 時間を過ぎ、期限の処理も済んでいれば出ない（P4-L48-AC04）。
    const soil = uwText("15_16_01_241031_VPWW56"), from = soil.indexOf("<Body");
    const five = soil.replace(/<Code>49<\/Code>/g, "<Code>39</Code>");
    const ended = timed(soil.slice(0, from) + soil.slice(from).replace(/<Code>[0-9]{2}<\/Code>/g, "<Code>39</Code>").replace(/<Status>[^<]*<\/Status>/g, "<Status>解除</Status>"), "2020-06-22T23:30:00+09:00");
    for (const [first, hours, blocks] of [[[], 7, 1], [[five], 7, 1], [[], 49, 0], [[five], 49, 0]] as const) {
      const d = await trWorld(atOf(soil));
      for (const text of first) await d.live(text);
      d.moveTo(atOf(ended) + hours * 60 * MINUTE);
      d.t.h.root.tick(d.t.now);
      await d.t.drive();
      expect([recoveredTitles(await d.recover([ended])).length, d.last]).toEqual([blocks, "adopted"]);
      expect([await d.recover([ended]), d.last]).toEqual([[], "adopted"]);
    }
    // (f) 採用の返信が、停止の期限を過ぎてから root に届く（同じ owner の後の返信も順のまま遅れる）。
    const f = await trWorld(T0 + MINUTE, false);
    let holding: string | null = null;
    f.t.h.hold((place, reply) => { if (reply.kind === "recoveryDone" && reply.result.kind === "adopted") holding = place; return place === holding; });
    await f.recover([warning]);
    expect(f.t.h.held.map(({ reply }) => reply.kind)).toEqual(["recoveryDone"]);
    const stopping = f.t.h.root.shutdownRuntime(f.t.sequence, f.t.now);
    for (let turn = 0; turn < 50 && f.t.h.root.state.shutdown.stage !== "sideEffectFinalization"; turn += 1) await f.t.h.settle();
    f.t.advance(20_000);
    f.t.h.release((_, reply) => reply.kind === "recoveryDone");
    expect([f.t.h.root.lateReplyCount, f.added(), f.t.h.root.state.mirror["U-T"].view]).toMatchObject([1, [], { forecasts: [] }]);
    f.t.h.release();
    await stopping;
  }, 120_000);

  it("P4-TR-T03 (h) contractBoundary: 同じ採用の後の報に容量で押し出された噴火警報は出さない", async () => {
    const text = uwText("45_02_01_200522_VFVO50"), w = await trWorld(atOf(text));
    const of = (code: number, minute: number) => timed(text.replaceAll("315", String(code)), new Date(atOf(text) + minute * MINUTE + 9 * 60 * MINUTE).toISOString().replace(".000Z", "+09:00"));
    await w.live(of(500, 0));
    w.moveTo(atOf(text) + 10 * MINUTE);
    await w.recover([of(500, 0)]); // live の報の保存と通知を済ませる。残っていると基点が変わり、29 通を越える取り直しは捨てられる
    const shown = recoveredTitles(await w.recover([of(500, 1), ...Array.from({ length: 128 }, (_, at) => of(501 + at, 2))]));
    expect([shown.length, w.last]).toEqual([128, "adopted"]);
  }, 120_000);

  it("P4-TR-T03 (g) contractBoundary: 全国の表は、新しい通知も段の下がりも無ければ前と同じ表を出さない", async () => {
    const g = await trWorld(atOf(BASE)), intents = () => g.t.h.unit("U-W").intents.map((intent) => intent.id);
    expect(recoveredTitles(await g.live(BASE))).toHaveLength(1);
    const pending = intents();
    expect(pending).toHaveLength(2);
    g.moveTo(atOf(BASE) + 10_000);
    expect([await g.recover([timed(BASE, "2026-08-30T06:50:05+09:00")]), g.last, intents()]).toEqual([[], "adopted", pending]);
    // 市町村等の層だけに特別警報を足す（坂井市）。表は同じでも通知が 1 組できる。
    const wider = (time: string) => timed(itemAt(BASE, "1821000", special), day(time));
    g.moveTo(Date.parse(day("07:11")));
    expect([recoveredTitles(await g.recover([wider("07:10")])).length, intents().filter((id) => !pending.includes(id)).length]).toEqual([1, 2]);
    // 表の違う報（石川県も特別警報）を取り直した後、live の同じ表は 0 行。
    const both = (time: string) => timed(itemAt(itemAt(BASE, "1821000", special), "170000", special), day(time));
    g.moveTo(Date.parse(day("07:21")));
    expect(recoveredTitles(await g.recover([both("07:20")]))).toHaveLength(1);
    expect(await g.live(both("07:30"))).toEqual([]);
  }, 120_000);
});

// P4-WEATHER-RESTART-CONFIRM-001: 保存 → 再起動 → startupPlan → walkList → 採用を、製品の root と owner に通す。試験が返すのは一覧の応答と本文だけ。
import { ListRequestLane, startupPlan, walkList } from "../../src/recovery/recovery";
const listAnswer = vi.hoisted(() => ({ text: (_path: string): string => "" }));
vi.mock("../../src/host/dmdata-rest", async (original) => ({ ...await original<typeof import("../../src/host/dmdata-rest")>(),
  exchange: async (_method: string, path: string) => ({ kind: "answered", status: 200, text: listAnswer.text(path), bytes: new Uint8Array(), date: null, retryAfter: null, contentType: "application/json" }) }));

describe("P4-WEATHER-RESTART-CONFIRM-001: the special warning after a restart", () => {
  afterEach(closeTerminals);
  // at: 手元で受けた時刻（無ければ発表の 1 秒後）。office: 一覧の官署の欄（null は欄が無い形）。
  type Sent = Readonly<{ id: string; text: string; at?: number; office?: null }>;
  const receivedAt = ({ text, at }: Sent) => at ?? atOf(text) + 1_000;
  const headType = (text: string) => /（高潮）/.test(text) ? "VPWW57" : typeOf(text);
  const day = (time: string) => `2026-08-30T${time}:00+09:00`;
  const BIG = uwText("15_18_01_250630_VPWS50"), FUKUI = uwText("18_00_01_260830_VPWW55_fukui_L5"), ENDED = uwText("18_00_01_260830_VPNO50_switch");
  const areaOf = (item: string) => /<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/.exec(item)?.[1] ?? "";
  // 福井の報が 33 にする区域。
  const raised = [...FUKUI.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(([, inner]) => /<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>33<\/Code>/.test(inner) ? [areaOf(inner)] : []);
  const special = (areas: readonly string[]) => BIG.replace(/<Item>([\s\S]*?)<\/Item>/g, (item: string, inner: string) => !areas.includes(areaOf(inner)) ? item
    : `<Item>${inner.replace(/<Kind>[\s\S]*?<\/Kind>\s*/g, "").replace("<Area>", "<Kind><Name>レベル５大雨特別警報</Name><Code>33</Code><Status>発表</Status></Kind><Area>")}</Item>`);
  const sent = (id: string, time: string, text: string): Sent => ({ id, text: timed(text, day(time)) });
  const fukui = sent("fukui", "06:52", FUKUI);
  // 一覧の受信時刻は手元で受けた時刻の 500 ms 後（手元の時計が dmdata より遅れている形）。
  const listItem = (item: Sent) => { const { id, text } = item; return { id, url: `https://data.api.dmdata.jp/v1/${id}`, format: "xml", receivedTime: new Date(receivedAt(item) + 500).toISOString(),
    head: { type: headType(text), test: false }, xmlReport: { control: { dateTime: tagOf("DateTime", text), status: "通常", editorialOffice: item.office === null ? null : tagOf("EditorialOffice", text) },
      head: { title: "t", headline: null, reportDateTime: tagOf("ReportDateTime", text), infoType: tagOf("InfoType", text), serial: null, eventId: null } } }; };
  // before を live で受けて保存する。basis は受けた時の時計の根拠。
  async function stored(before: readonly Sent[], basis: "verified" | null = "verified") {
    const files = new MemoryFiles(), first = await trWorld(atOf(before[0].text), true, files);
    for (const item of before) {
      const { id, text } = item;
      first.moveTo(receivedAt(item));
      // host と同じく、一覧の id を持つ入力を境界の列へ入れてから owner へ渡す。
      const at = first.t.next(), input = envelope(first.t.h.root.state.runId, headType(text), `input-${at}`, Buffer.from(text), first.t.now, at);
      first.t.h.root.checkpoint.boundaries.queued({ ...input.payload.item, dmdataId: id }, basis);
      await submit(first.t.h, input);
    }
    // 前の回の知らせは鳴り終えた形にする（鳴る前に終わった警報は P4-NMK-T05 が見る）。
    const { runs } = first.t.notification;
    for (let at = 0; at < runs.length; at += 1) {
      const { attemptId, intentId, channel } = runs[at].attempt;
      runs[at].finish({ kind: "delivered", attemptId, intentId, channel, completedAt: first.t.now });
      await first.t.h.settle();
    }
    const saving = first.t.h.root.driveCheckpoint();
    await first.t.drive();
    await saving;
    return files;
  }
  // 保存の写しから 06:57 に起動する（元の保存は変えない）。list は一覧にある報（古い順）。
  async function restarted(saved: MemoryFiles, list: readonly Sent[]) {
    const files = new MemoryFiles();
    for (const [path, bytes] of saved.files) files.files.set(path, bytes);
    const w = await trWorld(Date.parse(day("06:57")), true, files), { t } = w;
    for (const { id, text } of list) t.bodies.set(id, xml(text));
    listAnswer.text = (path) => {
      const types = new URL(path, "https://api.dmdata.jp").searchParams.get("type")?.split(",") ?? [];
      return JSON.stringify({ status: "ok", responseTime: new Date(t.now.wallTimeMs).toISOString(), items: [...list].reverse().map(listItem).filter(({ head }) => types.includes(head.type)) });
    };
    // 一覧の要求の間隔（500 ms）は本物の時計で待たない。
    let ticks = 0;
    const walk = (plan: readonly UnitWalk[]) => walkList(new ListRequestLane(), "key", plan, new AbortController().signal, () => ticks += 1_000);
    t.io.walk = walk;
    const start = async () => {
      const started = startupPlan(t.io.classifications, t.h.root.restoredBoundaries, t.now.wallTimeMs)!, listed = walk(started.plan);
      t.h.root.attachRecovery(t.io, started.starts, listed);
      t.h.root.showRecoveryDigest(await listed, started.starts, t.now);
      await t.drive();
      return started.starts["U-W"];
    };
    // 接続して 60 秒の後の 2 回目の取り直し。
    const again = async () => { t.h.root.recordConnected(t.now.wallTimeMs); t.advance(60_000); t.h.root.tick(t.now); await t.drive(); };
    return { t, added: w.added, start, again, payload: () => JSON.stringify(linkedUnitCodecs["U-W"]!.encode(t.h.unit("U-W"))) };
  }
  // 公開の view の、府県ごとの種別（復元して未確認の行は入らない）。
  const codes = (t: Awaited<ReturnType<typeof setup>>, prefecture: string): readonly string[] => {
    const view = t.h.root.state.mirror["U-W"].view;
    return view.unit === "U-W" ? view.areas.flatMap((area) => area.prefecture === prefecture ? Object.keys(area.codes) : []) : [];
  };

  it("P4-WRC-T01 acceptance / AC01・AC02・AC05: the saved special warning is shown once the startup recovery confirms it", async () => {
    const text = special(["260000", ...raised]), kyotoEnded = ENDED.replaceAll("福井地方気象台", "京都地方気象台").replace("<Name>福井県</Name>", "<Name>京都府</Name>").replace("<Code>180000</Code>", "<Code>260000</Code>");
    // 福井の報の 200 ms 前に受けた別の官署の報。一覧の受信時刻は、保存した手元の時刻より新しい。
    const ishikawa: Sent = { ...sent("ishikawa", "06:52", FUKUI.replaceAll("福井地方気象台", "金沢地方気象台").replace(/(<Area>\s*<Name>[^<]*<\/Name>\s*<Code>)18/g, "$117")), at: receivedAt(fukui) - 200 };
    const before = [sent("n0640", "06:40", text), sent("n0650", "06:50", text), sent("kyoto", "06:51", kyotoEnded), ishikawa, fukui];
    const { t, start, added, payload } = await restarted(await stored(before), before), saved = payload();
    expect([["18", "26", "13"].map((item) => codes(t, item)), t.h.unit("U-W").intents]).toEqual([[[], [], []], []]);
    // まとめの前に、福井の同じ報を live でもう一度受ける。
    t.h.root.watchFreshness(t.io.classifications);
    await uwLive(t, "VPWW55", fukui.text);
    t.h.root.recordLiveId("VPWW55", fukui.id, t.now.monotonicMs);
    const revision = t.h.unit("U-W").contentRevision;
    expect((await start())?.fetchFromMs).toBe(receivedAt(fukui) - 60 * MINUTE);
    expect(t.fetched).toEqual(["n0650", "kyoto", "ishikawa", "fukui"]);
    expect(t.h.unit("U-W").contentRevision).toBe(revision + 1);
    expect([...new Set(weatherCurrentAreas(t.h.unit("U-W")).map((area) => area.revision))]).toEqual([String(revision + 1)]);
    expect([codes(t, "18"), codes(t, "26")]).toEqual([expect.arrayContaining(["33", "43"]), expect.not.arrayContaining(["33"])]);
    expect([codes(t, "26").length > 0, codes(t, "13").length > 0]).toEqual([true, true]);
    expect([uwResults(t), t.progress("U-W")?.state, t.h.unit("U-W").intents, added()]).toEqual([[["adopted", "adopted", "adopted", "adopted"]], "recovered", [], []]);
    expect(payload()).toEqual(saved);
    expect(t.snapshots.at(-1)?.recovery.digest?.units.find((item) => item.unit === "U-W")).toEqual({ unit: "U-W", beforeWindow: false, kind: "listed", heads: [], omitted: {} });
  }, 120_000);

  it("P4-WRC-T02 regression / AC01・AC02（台帳 224）: an ending followed by another report of the same office still ends the special warning", async () => {
    const saved = sent("n0640", "06:40", BIG);
    const { t, start } = await restarted(await stored([saved]), [saved, sent("n0650", "06:50", special(raised)), sent("ended", "06:53", ENDED), sent("issue", "06:55", uwText("18_00_01_260830_VPNO50_issue"))]);
    await start();
    expect([t.fetched, t.progress("U-W")?.state, codes(t, "18").length > 0, codes(t, "18").includes("33"), t.h.unit("U-W").intents.map((item) => item.channel)])
      .toEqual([["n0650", "ended", "issue"], "recovered", true, false, []]);
  }, 120_000);

  it("P4-WRC-T03 contractBoundary / AC01・AC02: nothing is confirmed unless the recovery ended cleanly", async () => {
    const national = sent("n0650", "06:50", special(raised)), base = [national, fukui], saved = await stored(base), results: Record<string, unknown> = {};
    const cancel: Sent = { id: "cancel", text: timed(uwCancel(FUKUI, day("06:54")), day("06:54")) };
    const unreadable: Sent = { id: "unreadable", text: timed(FUKUI, day("06:54")).replace(/(<Body[\s\S]*?<Status>)[^<]*(<\/Status>)/, "$1未知$2") };
    // 全国の本文の応答を止め、その間に during をする。
    const held = async (w: Awaited<ReturnType<typeof restarted>>, during: () => Promise<unknown> | void) => {
      let release = () => {};
      w.t.bodies.set(national.id, () => new Promise((done) => { release = () => done(xml(national.text)); }));
      await w.start();
      await during();
      w.t.bodies.set(national.id, xml(national.text));
      release();
      await w.t.drive();
    };
    const seen = (w: Awaited<ReturnType<typeof restarted>>) => [uwResults(w.t).length, codes(w.t, "18")];
    const special18 = (w: Awaited<ReturnType<typeof restarted>>) => codes(w.t, "18").filter((code) => code === "33" || code === "43");
    const a = await restarted(saved, [...base, cancel]);
    await a.start();
    results.a = [a.t.fetched, ...seen(a)];
    const b = await restarted(saved, [...base, unreadable]);
    await b.start();
    results.b = [b.t.fetched, ...seen(b)];
    const c = await restarted(saved, base);
    c.t.bodies.set(national.id, { kind: "failed" });
    await c.start();
    results.c = seen(c);
    c.t.bodies.set(national.id, xml(national.text));
    await c.again();
    results.c2 = special18(c);
    const d = await restarted(saved, base);
    await held(d, () => d.t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: d.t.sequence, clock: d.t.now }));
    results.d = seen(d);
    await d.again();
    results.d2 = special18(d);
    const e = await restarted(saved, base);
    await held(e, () => uwLive(e.t, "VPWW55", cancel.text));
    results.e = seen(e);
    const f = await restarted(await stored(base, null), base);
    await f.start();
    results.f = [f.t.fetched, ...seen(f)];
    // (g) 府県の報が上限の 384 件ある時の、新しい系列（福井）の解除。1 回で終わる起動と、切断の後に 2 回目で辿り直す起動。
    const small = FUKUI.replace(/<Body([^>]*)>[\s\S]*<\/Body>/, '<Body$1><Warning type="気象警報・注意報（府県予報区等）"><Item><Kind><Name>大雨注意報</Name><Code>10</Code><Status>発表</Status></Kind><Area><Name>東京地方</Name><Code>130010</Code></Area></Item></Warning></Body>');
    const full = await stored([...Array.from({ length: 384 }, (_, at) => sent(`p${at}`, "06:45", small.replaceAll("福井地方気象台", `架空${at}`))), national]);
    const released = [national, sent("released", "06:52", uwText("18_00_01_260830_VPWW55_fukui_release"))];
    const lost = (w: Awaited<ReturnType<typeof restarted>>) => w.t.h.unit("U-W").unavailable.map((item) => item.reason);
    const g = await restarted(full, released);
    await g.start();
    results.g = [uwResults(g.t), lost(g), codes(g.t, "18")];
    const g2 = await restarted(full, released);
    await held(g2, () => g2.t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: g2.t.sequence, clock: g2.t.now }));
    await g2.again();
    results.g2 = [uwResults(g2.t), lost(g2), codes(g2.t, "18")];
    // (h) 一覧に官署の欄が無く、府県の報とその取消を両方取る。全国の報には無い高潮予報区間の行で、06:30 の報へ戻らない事を見る。
    const late: Sent = { ...sent("k0649", "06:49", KYOTO), at: Date.parse(day("06:51")), office: null }, undo = "2026-08-30T06:49:30+09:00";
    const kyotoSaved = await stored([sent("k0630", "06:30", KYOTO), national, late]);
    const h = await restarted(kyotoSaved, [national, late, { id: "undo", text: timed(uwCancel(KYOTO, undo), undo), at: Date.parse(day("06:54")), office: null }]);
    await h.start();
    const hView = h.t.h.root.state.mirror["U-W"].view, kyotoArea = hView.unit === "U-W" ? hView.areas.find((area) => area.prefecture === "26") : undefined;
    results.h = [h.t.fetched, uwResults(h.t), kyotoRow(h.t)[0], codes(h.t, "18").includes("33"), kyotoArea?.areas.filter(([system]) => system === "stormSurge"), (kyotoArea?.restoredCellCount ?? 0) > 0];
    expect(results).toEqual({ a: [["n0650", "cancel"], 1, []], b: [["n0650", "unreadable"], 1, []], c: [0, []], c2: ["33", "43"], d: [1, []], d2: ["33", "43"], e: [1, []], f: [[], 1, []],
      g: [[["adopted", "adopted"]], ["capacityExceeded"], []], g2: [[["adopted", "adopted"], ["adopted", "adopted"]], ["capacityExceeded"], []],
      h: [["n0650", "k0649", "undo"], [["adopted", "adopted", "adopted"]], [], true, [], false] });
  }, 120_000);
});

// P4-RECOVERY-DIGEST-001: 取り直した最大震度 6 弱以上の地震の 1 行と、材料を作るための本文の読みの回数。trWorld の端末（製品の owner・publisher・端末の出力）で書いた行を見る。
const decodes = vi.hoisted(() => ({ recovery: [] as string[] }));
vi.mock("../../src/decode-material/decode-material", async (original) => {
  const real = await original<typeof import("../../src/decode-material/decode-material")>();
  return { ...real, decodeMaterial: (...args: Parameters<typeof real.decodeMaterial>) => { if (args[0].origin === "recovery") decodes.recovery.push(args[0].inputId); return real.decodeMaterial(...args); } };
});

describe("P4-RECOVERY-DIGEST-001: strong earthquakes taken again", () => {
  afterEach(closeTerminals);
  const kumamoto = (name: string) => uwText(`telegram-foundation/phase7_5_${name}`);
  const QUICK = kumamoto("VXSE51_20260728162718_059a2b392646"), DETAIL = kumamoto("VXSE53_20260728162718_99e82c812e72");
  const AFTER = Date.parse("2026-07-28T16:36:00+09:00"), WHOLE = "16:27ころ発生 熊本県熊本地方 M7.1 最大震度7（再取得）";

  it("P4-RDG-T01 acceptance / AC01・AC02: the Kumamoto earthquake is one line, once, without a notice", async () => {
    // (a) 震度速報と震源・震度の報を 1 回で。(c) その後の同じ本文は 0 行。
    const a = await trWorld(AFTER), intents = a.t.h.unit("U-Q").intents.length;
    expect([await a.recover([QUICK, DETAIL]), a.last, a.t.h.unit("U-Q").intents.length]).toEqual([[WHOLE], "adopted", intents]);
    expect([await a.recover([QUICK, DETAIL]), a.last]).toEqual([[], "adopted"]);
    // (b) 震度速報だけ: 地域の名前。
    expect(await (await trWorld(AFTER)).recover([QUICK])).toEqual(["16:27ころ発生 熊本県熊本 最大震度7（再取得）"]);
    // (c) 受け続けて受けた報と同じ本文。
    const c = await trWorld(atOf(DETAIL));
    expect(await c.live(DETAIL)).not.toEqual([]);
    expect([await c.recover([DETAIL]), c.last]).toEqual([[], "adopted"]);
    // (d) 6 弱の見本を、次の日の 04:00 に取り直す。
    expect(await (await trWorld(Date.parse("2009-08-12T04:00:00+09:00"))).recover([uwText("32-35_07_01_100915_VXSE51")])).toEqual(["11日 05:07ころ発生 静岡県中部　静岡県西部 最大震度6弱（再取得）"]);
    // (e) 端末の列が詰まった時は、緊急地震速報・津波・地震の組（後で落とす側）に入る（AC06 (ク)、統合担当の決め 2026-12-25）。
    const adopted = a.t.recoveryReplies().find((reply) => reply.result.kind === "adopted")!, written: string[] = [], renderer = createRenderer(0);
    let free = () => {};
    const stuck = createTerminalOutput({ clock: () => a.t.now, tipInterval: 0, notify: async () => {}, write: (batch, done) => { written.push(renderer.render({ ...batch, columns: 80 })); free = done; } });
    trOpen.push(() => stuck.close());
    stuck.line("先に書く行");
    stuck.sink.recoveryDone(adopted);
    for (let at = 0; at < 6; at += 1) stuck.line("x".repeat(300 * 1024));
    free();
    expect(written.join("")).toContain(WHOLE);
  }, 60_000);

  // 合成の列。どれも 12:00 の地震で、minute は発表と送信の時刻。
  const EVENT = "20261028120000";
  type Made = Readonly<{ operation?: "訓練"; infoType?: "取消"; eventId?: string }>;
  const detail = (maxInt: string, minute: number, made: Made = {}) => vxse53({ eventId: EVENT, at: jst(T0 + minute * MINUTE), origin: jst(T0), control: iso(T0 + minute * MINUTE), maxInt, ...made });
  const quick = (maxInt: string, minute: number, made: Made = {}) => detail(maxInt, minute, made).replace("<Title>震源・震度に関する情報</Title>", "<Title>震度速報</Title>")
    .replace(/<Earthquake>[\s\S]*<\/Earthquake>/, "").replace(/<TargetDateTime>[^<]*/, `<TargetDateTime>${jst(T0)}`);
  const byQuick = (max: string, day = "") => [`${day}12:00ころ発生 合成地域 最大震度${max}（再取得）`], byDetail = (max: string) => [`12:00ころ発生 合成震央 M5.0 最大震度${max}（再取得）`];

  it("P4-RDG-T02 contractBoundary / AC01・AC02: which report gives the intensity", async () => {
    const LATER = 30 * HOUR;
    // 保存する送信の時刻は 25 字まで（越えると空になり、発表の時刻で比べる）。速報の送信は、震源・震度の報の発表と送信の間。
    const sent = (text: string, time: string) => text.replace(/<DateTime>[^<]*/, `<DateTime>${time}`);
    const LONG_SENT = sent(detail("5+", 1), jst(T0 + MINUTE + 40_000).replace("+09:00", ".000+09:00")), SENT_BETWEEN = sent(quick("7", 1), jst(T0 + MINUTE + 20_000));
    const DECOY = (text: string) => text.replace("<EventID>", "<x:EventID>1</x:EventID><EventID>");
    type Row = Readonly<{ name: string; live?: string; texts: readonly string[]; at?: number; noEvent?: true; before?: number; lines: readonly string[] }>;
    const rows: readonly Row[] = [
      { name: "震源・震度の報 5 弱を受けた後の、後の速報 6 強", live: detail("5-", 1), texts: [quick("6+", 2)], lines: byQuick("6強") },
      { name: "震源・震度の報 7 と後の速報 3", texts: [detail("7", 1), quick("3", 2)], lines: byDetail("7") },
      { name: "先の速報 6 弱と後の震源・震度の報 5 強", texts: [quick("6-", 1), detail("5+", 2)], lines: [] },
      { name: "速報 6 弱と、送信が同じ秒の震源・震度の報 5 強", texts: [detail("5+", 1), quick("6-", 1)], lines: [] },
      { name: "速報 7 と、後の震度の無い震源・震度の報", texts: [quick("7", 1), detail("7", 2).replace(/<Intensity>[\s\S]*<\/Intensity>/, "")], lines: byQuick("7") },
      { name: "震源・震度の報 7 を受けた後の、後の速報 6 弱", live: detail("7", 1), texts: [quick("6-", 2)], lines: byQuick("6弱") },
      { name: "震源・震度の報 7 を受けた後の、後の速報 5 強", live: detail("7", 1), texts: [quick("5+", 2)], lines: [] },
      { name: "震源・震度の報 5 強を受けた後の、前に送信された速報 7", live: detail("5+", 2), texts: [quick("7", 1)], lines: [] },
      { name: "30 時間前の、速報 7 と後の震源・震度の報 5 強", texts: [quick("7", 0), detail("5+", 1)], at: LATER, lines: [] },
      { name: "当てた後、採用までに 24 時間を過ぎた速報 7", texts: [quick("7", 0), detail("3", 1, { eventId: "20261028110000" })], at: 24 * HOUR - 2 * MINUTE, before: 5 * MINUTE, lines: byQuick("7", "28日 ") },
      { name: "30 時間前の、速報 7 と後の速報の取消（一覧の頭の EventID が欠ける）", texts: [quick("7", 0), quick("7", 1, { infoType: "取消" })], at: LATER, noEvent: true, lines: [] },
      { name: "震源・震度の報 7 と後の震源・震度の報 5 強（一覧の頭の EventID が欠ける）", texts: [detail("7", 1), detail("5+", 2)], noEvent: true, lines: [] },
      { name: "震源・震度の報の取消だけ", texts: [detail("7", 1, { infoType: "取消" })], lines: [] },
      { name: "5 強", texts: [detail("5+", 1)], lines: [] },
      { name: "6未満（上の端しか分からない）", texts: [detail("6未満", 1)], lines: [] },
      { name: "6弱以上", texts: [detail("6弱以上", 1)], lines: byDetail("6弱以上") },
      { name: "速報 7 と、後の 6未満の震源・震度の報", texts: [quick("7", 1), detail("6未満", 2)], lines: byQuick("7") },
      { name: "範囲で書いた 6未満の震源・震度の報を受けた後の、前に送信された速報 7", live: detail("<To>6未満</To>", 2), texts: [quick("7", 1)], lines: byQuick("7") },
      { name: "その 2 通を一緒に取る", texts: [quick("7", 1), detail("<To>6未満</To>", 2)], lines: byQuick("7") },
      { name: "送信の時刻が 25 字を越える震源・震度の報 5 強を受けた後の、速報 7", live: LONG_SENT, texts: [SENT_BETWEEN], lines: byQuick("7") },
      { name: "同じ 2 通を一緒に取る", texts: [LONG_SENT, SENT_BETWEEN], lines: byQuick("7") },
      { name: "別の名前空間の同じ番号が先にある、2 つの地震", texts: [DECOY(detail("7", 1)), DECOY(detail("6-", 1, { eventId: "20261028115900" }))], lines: [...byDetail("7"), ...byDetail("6弱")] },
      { name: "震源の名前の欄が空の震源・震度の報 7", texts: [detail("7", 1).replace("合成震央", "")], lines: ["12:00ころ発生 合成地域 M5.0 最大震度7（再取得）"] },
      { name: "発生時刻を世界時で書いた（字の日付は前の日の）震源・震度の報 7", texts: [detail("7", 1).replaceAll(jst(T0), iso(T0 - 4 * HOUR))], lines: ["08:00ころ発生 合成震央 M5.0 最大震度7（再取得）"] },
      { name: "発生時刻が無い暦日の、震源・震度の報 7", texts: [detail("7", 1).replaceAll(jst(T0), "2026-02-30T12:00:00+09:00")], lines: ["合成震央 M5.0 最大震度7（再取得）"] },
      { name: "訓練の 7", texts: [detail("7", 1, { operation: "訓練" })], lines: [] },
      { name: "2 つの地震は受けた順", texts: [detail("7", 1), quick("6-", 2, { eventId: "20261028115900" })], lines: [...byDetail("7"), ...byQuick("6弱")] },
    ];
    const results: [string, readonly string[], string | null][] = [];
    for (const row of rows) {
      const w = await trWorld(T0 + MINUTE);
      if (row.live != null) await w.live(row.live);
      w.moveTo(T0 + (row.at ?? 5 * MINUTE));
      results.push([row.name, await w.recover(row.texts, row.before == null ? undefined : async () => { w.t.advance(row.before!); }, row.noEvent), w.last]);
      await closeTerminals();
    }
    expect(results).toEqual(rows.map((row) => [row.name, row.lines, "adopted"]));
    // 地震の記録に残らない 30 時間前の速報 7: 日の付いた 1 行で、同じ端末にもう 1 度取り直しても出ない。
    const old = await trWorld(T0 + LATER), text = quick("7", 0);
    expect([await old.recover([text]), old.t.h.unit("U-Q").earthquakes, await old.recover([text]), old.last]).toEqual([byQuick("7", "28日 "), [], [], "adopted"]);
    // 発表から 24 時間の境をまたいで同じ 2 通を取り直す: 速報だけが記録から外れていても、出した震源・震度の報より前の速報の行は増えない。後に送信された速報は出る（送信の時刻が 25 字を越える報は、発表の時刻で比べる）。
    {
      const edge = await trWorld(T0 + 24 * HOUR + 2 * MINUTE), both = [quick("6-", 0), detail("7", 3)];
      expect([await edge.recover(both), edge.last]).toEqual([byDetail("7").map((line) => `28日 ${line}`), "adopted"]);
      edge.moveTo(T0 + 24 * HOUR + 4 * MINUTE);
      expect([await edge.recover(both), edge.last]).toEqual([[], "adopted"]);
      expect(await edge.recover([quick("6+", 5)])).toEqual(byQuick("6強", "28日 "));
      const long = await trWorld(T0 + 5 * MINUTE);
      expect(await long.recover([LONG_SENT.replaceAll("5+", "6-")])).toEqual(byDetail("6弱"));
      expect(await long.recover([SENT_BETWEEN])).toEqual(byQuick("7"));
    }
    // 当て直せずに捨てた取り直し: 当て直し用に持つ本文が 16 MiB を越え、本文を待つ間に live で基点が変わる。
    const dropped = await trWorld(T0 + 5 * MINUTE), wide = (n: number) => detail("7", 1, { eventId: `2026102812000${n}` }).replace("</Report>", `${" ".repeat(6 * 1024 * 1024)}</Report>`);
    const lines = await dropped.recover([wide(1), wide(2), wide(3)], async () => { await uwLive(dropped.t, "VXSE53", detail("3", 4, { eventId: "20261028110000" })); });
    expect([dropped.last, lines.filter((line) => line.includes("（再取得）"))]).toEqual(["generationConflict", []]);
  }, 120_000);

  it("P4-RDG-T05 contractBoundary / AC05: a recovered body is read once, and once more only when it is applied again", async () => {
    const counts = () => { const seen = new Map<string, number>(); for (const id of decodes.recovery.splice(0)) seen.set(id, (seen.get(id) ?? 0) + 1); return [...seen.values()]; };
    counts();
    const tsunami = uwText("32-39_11_02_250206_VTSE41"), volcano = uwText("45_02_01_200522_VFVO50");
    for (const [text, other] of [[tsunami, trForecast("20110311144600", atOf(tsunami), "62")], [volcano, volcano.replaceAll("315", "500")]] as const) {
      const once = await trWorld(atOf(text) + MINUTE);
      expect([recoveredTitles(await once.recover([text])).length, once.last, counts()]).toEqual([1, "adopted", [1]]);
      const twice = await trWorld(atOf(text) + MINUTE);
      const shown = recoveredTitles(await twice.recover([text], async () => { await uwLive(twice.t, typeOf(other), other); }));
      expect([shown.filter((title) => title.endsWith("（再取得）")).length, twice.last, counts()]).toEqual([1, "adopted", [2]]);
    }
  }, 60_000);
});

// ---- P4-NOTICE-MARK-001: 切れた・止まった後の知らせ ----

// 1 つの分野を、owner の製品の関数（受信・配送の更新・取り直しの採用・保存の読み戻し）だけで動かす。通知は出さず、作った待ちを読む。
function savedOf<K extends RuntimeUnitId>(unit: K, state: OwnerState): JsonValue {
  const value = state.units[unit], codec = linkedUnitCodecs[unit];
  if (value == null || codec == null) throw new Error(`unit ${unit} is not owned`);
  return JSON.parse(JSON.stringify(codec.encode(value)));
}
type Made = Readonly<{ channel: string; level: string; title: string; body: string }>;
function owned(unit: RuntimeUnitId, startMs: number, basis: WallBasis = "verified") {
  const place = executionPlaces[unit], removals = () => [new Map<string, null>(), new Map<string, never[]>()] as const;
  let wallTimeMs = startMs, monotonicMs = 1_000, sequence = 0, runs = 0;
  const now = (): ClockReading => ({ wallTimeMs, monotonicMs });
  const start = (saved: RestoreUnitResult, at: WallBasis) => restoreOwner({ runId: `owned${++runs}`, place, clock: now(), basis: at,
    restored: Object.fromEntries(placeUnits(place).map((item) => [item, item === unit ? saved : { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  let state = start({ kind: "empty" }, basis);
  const take = (from: OwnerState, headType: string, xml: string, origin: "live" | "recovery") => {
    const inputId = `${origin}-${runs}-${++sequence}`;
    const entered = ingestXmlData({ kind: "replay", inputId, inputSequence: sequence, receivedAt: wallTimeMs, origin: origin === "live" ? "replay" : origin, headType, body: Buffer.from(xml) });
    if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
    return receiveOwner(from, { runId: from.runId, inputId, result: decodeMaterial(entered.item), headType }, now(), linkedUnitTable, undefined, basis).state;
  };
  const pending = () => state.units[unit]!.intents;
  const text = (items: ReturnType<typeof pending>): Made[] => items.map(({ channel, payload }) => ({ channel, level: String(payload.level), title: String(payload.title), body: String(payload.body) }));
  const t = {
    get state() { return state; }, pending, text, now,
    levels: () => pending().map((item) => `${item.channel}:${String(item.payload.level)}`),
    marks: () => JSON.stringify(state.units[unit]),
    advance(ms: number) { wallTimeMs += ms; monotonicMs += ms; },
    setWall(ms: number) { wallTimeMs = ms; }, setBasis(value: WallBasis) { basis = value; },
    live(headType: string, xml: string) { state = take(state, headType, xml, "live"); },
    // 待ちのうち選んだ物へ配送の更新を渡す。
    update(change: Partial<NotificationIntentUpdate>, match: (item: NotificationIntent) => boolean = () => true) {
      const updates = pending().filter(match).map((item): NotificationIntentUpdate => ({ ...item, attempts: item.attempts + 1, lossReason: null, ...change }));
      if (updates.length !== 0) state = intentUpdateOwner(state, unit, updates, now(), linkedUnitTable).state;
    },
    deadline() { state = deadlineOwner(state, now(), linkedUnitTable, basis).state; },
    // 本文の列を候補に当てて採用し、採用で足した待ちを返す。
    recover(...bodies: readonly (readonly [headType: string, xml: string])[]) {
      const before = new Set(pending().map((item) => item.id));
      const shadow = bodies.reduce((from, [headType, xml]) => take(from, headType, xml, "recovery"), state);
      const step = adoptRecoveryOwner(state, shadow, unit, "1/1", state, [], now(), linkedUnitTable, basis, ...removals());
      if (step == null) throw new Error("the candidate was refused");
      state = step.state;
      return pending().filter((item) => !before.has(item.id));
    },
    saved: () => savedOf(unit, state),
    // 保存して ms の後に起こす。保存は JSON を通す。
    restart(ms: number, at: WallBasis = basis) {
      const payload = t.saved();
      wallTimeMs += ms; monotonicMs = 1_000; basis = at;
      const schemaVersion = state.units[unit]!.schemaVersion;
      state = start({ kind: "restored", slot: "A", envelope: { schemaVersion, unit, generation: 1, capturedAt: wallTimeMs - ms, payload, sha256: "" } }, at);
    },
  };
  return t;
}
const fixture = (name: string) => readFileSync(`test/fixtures/${name}.xml`, "utf8");
// 電文の発表と送信の時刻だけを替える（見本の番号と時刻が合わない組を合わせる）。
const issuedAt = (text: string, ms: number) => text.replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${iso(ms)}</DateTime>`)
  .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${iso(ms)}</ReportDateTime>`);
const cancelOf = (text: string) => text.replace(/<InfoType>[^<]*<\/InfoType>/, "<InfoType>取消</InfoType>").replace(/<Body([^>]*)>[\s\S]*<\/Body>/, "<Body$1><Text>取消</Text></Body>");
const reportMs = (text: string) => Date.parse(/<ReportDateTime>([^<]*)</.exec(text)![1]);
const hhmm = (ms: number) => new Date(ms + 9 * 60 * MINUTE).toISOString().slice(11, 16);
// 気象の見本: 福井の府県の報（レベル 5 と 4）と、その区域の Kind/Code を code にした全国の報。also は府県（先頭 2 桁）ごとの Code。
const FUKUI = fixture("18_00_01_260830_VPWW55_fukui_L5");
const areaOf = (item: string) => /<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/.exec(item)?.[1] ?? "";
const FUKUI_L5 = new Set([...FUKUI.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(([, inner]) => /<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>33<\/Code>/.test(inner) ? [areaOf(inner)] : []));
const national = (code: string, ms: number, also: Readonly<Record<string, string>> = {}) => issuedAt(fixture("15_18_01_250630_VPWS50"), ms).replace(/<Item>([\s\S]*?)<\/Item>/g, (item: string, inner: string) => {
  const area = areaOf(inner), value = FUKUI_L5.has(area) ? code : also[area.slice(0, 2)];
  return value == null ? item : `<Item>${inner.replace(/<Kind>[\s\S]*?<\/Kind>\s*/g, "").replace("<Area>", `<Kind><Name>大雨 ${value}</Name><Code>${value}</Code><Status>発表</Status></Kind><Area>`)}</Item>`;
});

describe("P4-NMK-T01 acceptance / P4-NMK-AC01: a report cancelled while cut off or stopped is notified once at the adoption", () => {
  const quake = fixture("telegram-foundation/phase7_5_VXSE53_20260728162718_99e82c812e72"), quakeCancel = fixture("synthetic_VXSE53_cancel");
  const major = fixture("32-39_11_02_250206_VTSE41"), majorCancel = fixture("synthetic_VTSE41_cancel");

  it("(a) an earthquake: one pair with the cancel sound names both times; not again by the next recovery or after a restart", () => {
    const T = reportMs(quake), C = reportMs(quakeCancel), t = owned("U-Q", T);
    t.live("VXSE53", quake); t.update({ disposition: "delivered" });
    const live = owned("U-Q", T); live.live("VXSE53", quake); live.live("VXSE53", quakeCancel);
    t.advance(15 * MINUTE);
    const made = t.text(t.recover(["VXSE53", quakeCancel]));
    expect(made.map((item) => [item.channel, item.level])).toEqual([["desktop", "cancel"], ["sound", "cancel"]]);
    // 題は受信中の取消と同じ。受信中の本文は変えない（AC01 (4)）。
    const [now] = live.text(live.pending()), name = /（(.*) \d\d:\d\d 発表）/.exec(now.title)![1];
    expect(made[0]).toMatchObject({ title: now.title, body: `${name} ${hhmm(T)} 発表の震源・震度情報は、${hhmm(C)} に取り消されました` });
    expect(now.body).toBe(`${name} ${hhmm(T)} 発表の震源・震度情報を取り消しました`);
    expect(t.recover(["VXSE53", quakeCancel])).toEqual([]);
    t.update({ disposition: "delivered" }); t.restart(MINUTE);
    expect([t.recover(["VXSE53", quakeCancel]), t.pending()]).toEqual([[], []]);
  });

  it("(b) a tsunami warning stopped after it was told gives one pair; stopped while it waits gives none and the wait is gone", () => {
    for (const told of [true, false]) {
      const t = owned("U-T", reportMs(major));
      t.live("VTSE41", major);
      if (told) t.update({ disposition: "delivered" });
      t.restart(20_000);
      const body = "14:49 発表の大津波警報・津波警報・津波注意報・津波予報は、15:05 に取り消されました";
      expect(t.text(t.recover(["VTSE41", majorCancel])).map((item) => `${item.channel}:${item.level} ${item.body}`)).toEqual(told ? [`desktop:cancel ${body}`, `sound:cancel ${body}`] : []);
      expect(t.levels()).toEqual(told ? ["desktop:cancel", "sound:cancel"] : []);
    }
  });

  it("(c) every unit: told is one pair, untold is none, cancelled before the cut is none, reissued after the cancel is no cancel; a drill is desktop only", () => {
    const rows: readonly (readonly [unit: RuntimeUnitId, headType: string, report: string, cancel: string, named: string])[] = [
      ["U-T", "VTSE41", major, majorCancel, ""], ["U-Q", "VXSE53", quake, quakeCancel, "熊本県熊本地方 "],
      ["U-N", "VYSE50", fixture("selected_xml/74_01_05_200512_VYSE50"), fixture("synthetic_VYSE50_cancel"), ""],
      ["U-V", "VFVO50", fixture("45_01_01_200522_VFVO50"), fixture("synthetic_VFVO50_cancel"), "浅間山 "],
      ["U-V", "VFVO55", fixture("66_01_03_210514_VFVO55"), cancelOf(fixture("66_01_03_210514_VFVO55")), "桜島 "],
      ["U-W", "VPWW55", fixture("18_00_01_260830_VPWW55_fukui_L5"), cancelOf(fixture("18_00_01_260830_VPWW55_fukui_L5")), ""],
      ["U-L", "VPWW56", fixture("15_16_01_241031_VPWW56"), fixture("synthetic_VPWW56_cancel"), ""],
      ["U-R", "VXKO50", fixture("16_06_01_220728_VXKO50"), fixture("synthetic_VXKO50_cancel"), ""],
      ["U-B", "VPBS50", fixture("phase6b_VPBS50_KJPTK202608221709_202608221727"), fixture("synthetic_VPBS50_KJPTK_cancel"), ""],
      ["U-M", "VPHW50", fixture("synthetic_VPHW50_tokyo_pair"), fixture("synthetic_VPHW50_tokyo_cancel"), ""],
      ["U-Y", "VPTW60", fixture("10_05_01_200826_VPTW60"), fixture("synthetic_VPTW60_cancel"), ""],
    ];
    for (const [unit, headType, report, sample, named] of rows) {
      const T = reportMs(report), cancel = issuedAt(sample, T + 2 * MINUTE), sent = issuedAt(report, T);
      const scene = (told: boolean, before = false) => {
        const t = owned(unit, T);
        t.live(headType, sent);
        expect([unit, t.levels().length]).toEqual([unit, 2]);
        if (told) t.update({ disposition: "delivered" });
        if (before) t.live(headType, cancel);
        t.advance(4 * MINUTE); t.deadline();
        return t;
      };
      const told = scene(true), made = told.text(told.recover([headType, cancel]));
      expect([unit, headType, made.map((item) => `${item.channel}:${item.level}`)]).toEqual([unit, headType, ["desktop:cancel", "sound:cancel"]]);
      expect(made[0].body).toMatch(new RegExp(`^${named}${hhmm(T)} 発表の.+は、${hhmm(T + 2 * MINUTE)} に取り消されました$`));
      expect([unit, told.recover([headType, cancel]), scene(false).recover([headType, cancel]), scene(true, true).recover([headType, cancel])]).toEqual([unit, [], [], []]);
      const reissued = scene(true);
      expect([unit, reissued.text(reissued.recover([headType, cancel], [headType, issuedAt(report, T + 3 * MINUTE)])).filter((item) => item.level === "cancel")]).toEqual([unit, []]);
      const training = (text: string) => text.replace("<Status>通常</Status>", "<Status>訓練</Status>"), drill = owned(unit, T);
      drill.live(headType, training(sent)); drill.update({ disposition: "delivered" });
      expect([unit, drill.text(drill.recover([headType, training(cancel)])).map((item) => `${item.channel}:${item.level} ${item.title.slice(0, 4)}`)]).toEqual([unit, ["desktop:cancel 【訓練】"]]);
    }
  });

  it("(d) a waiting special warning stays when the national report still carries the level 5 of the cancelled prefecture report", () => {
    const T = reportMs(FUKUI), t = owned("U-W", T);
    t.live("VPWW55", FUKUI);
    const waiting = t.pending().map((item) => item.id);
    expect([t.recover(["VPWS50", national("33", T + MINUTE)], ["VPWW55", issuedAt(cancelOf(FUKUI), T + 2 * MINUTE)]), t.pending().map((item) => item.id), t.levels()])
      .toEqual([[], waiting, ["desktop:critical", "sound:critical"]]);
  });
});

describe("P4-NMK-T05 acceptance / P4-NMK-AC04: a warning that never rang before FlEq ended is told once after the start", () => {
  const T = Date.parse("2026-10-28T03:00:00Z"), EVENT = "20261028120000", INFO = ["desktop:info", "sound:info"], CRITICAL = ["desktop:critical", "sound:critical"], WARNING = ["desktop:warning", "sound:warning"];
  const wave = (minutes: number, areas: readonly Area[]) => vtse41({ eventId: EVENT, at: iso(T + minutes * MINUTE), areas });
  const area = (kind: string, code = "311"): Area => ({ code, name: `区域${code}`, kind });
  const levelsOf = (items: ReturnType<ReturnType<typeof owned>["recover"]>) => items.map((item) => `${item.channel}:${String(item.payload.level)}`);
  const untold = (t: ReturnType<typeof owned>) => t.marks().split('"untold":true').length - 1;
  // 保存を読み戻せる（ID も重ならない）。
  const readable = (t: ReturnType<typeof owned>) => { const before = t.levels(); t.restart(0); expect(t.levels()).toEqual(before); };

  it("(a)(b)(e) a tsunami warning whose sound never started: one pair at the adoption, in its own level; not again; cancelled meanwhile is only the cancel", () => {
    for (const [name, reports, expected] of [["warning", [wave(0, [area("51")])], WARNING], ["raised", [wave(-5, [area("62")]), wave(0, [area("52")])], CRITICAL]] as const) {
      const t = owned("U-T", T);
      for (const [at, text] of reports.entries()) { t.live("VTSE41", text); if (at < reports.length - 1) t.update({ disposition: "delivered" }); }
      t.update({ disposition: "delivered" }, (item) => item.channel === "desktop");
      t.restart(200_000); t.deadline();
      const latest = reports[reports.length - 1];
      expect([name, t.levels(), untold(t)]).toEqual([name, [], 1]);
      expect([name, levelsOf(t.recover(["VTSE41", latest])), untold(t)]).toEqual([name, expected, 0]);
      readable(t);
      expect([name, levelsOf(t.recover(["VTSE41", latest]))]).toEqual([name, expected]); // 読み戻した時に、待ちはまだ鳴っていない
      t.update({ disposition: "delivered" });
      expect([name, t.recover(["VTSE41", latest])]).toEqual([name, []]);
      t.restart(MINUTE);
      expect([name, t.recover(["VTSE41", latest]), untold(t)]).toEqual([name, [], 0]);
    }
    const cancelled = owned("U-T", T), cancel = vtse41({ eventId: EVENT, at: iso(T + 2 * MINUTE), infoType: "取消" });
    cancelled.live("VTSE41", wave(0, [area("51")])); cancelled.update({ disposition: "delivered" }, (item) => item.channel === "desktop");
    cancelled.restart(200_000); cancelled.deadline();
    expect([levelsOf(cancelled.recover(["VTSE41", cancel])), untold(cancelled)]).toEqual([["desktop:cancel", "sound:cancel"], 0]);
    // P4-NTX-AC02 (8): 今出ている区域の全部を区分ごとに書く。番号の無い区域の名も落とさない。
    const named = owned("U-T", T);
    named.live("VTSE41", wave(0, [area("51"), area("52", "312"), { name: "番号の無い区域", kind: "52" }, area("62", "313")])); named.restart(200_000); named.deadline();
    expect(named.text(named.recover())[0].body).toBe("大津波警報 区域312、番号の無い区域 / 津波警報 区域311 / 津波注意報 区域313");
  });

  it("(c) started again within the minute: the old wait that rings is the only pair, and one still waiting stays beside the adoption's", () => {
    const start = () => { const t = owned("U-T", T); t.live("VTSE41", wave(0, [area("51")])); t.restart(20_000); return t; };
    const rang = start(), old = rang.pending().map((item) => item.id);
    // 外すのは鳴り終えた時だけ。予約と試行の開始では残る。
    rang.update({ lastAttempt: "started" }); expect(untold(rang)).toBe(1);
    rang.update({ disposition: "delivered" });
    expect([rang.recover(), rang.levels(), untold(rang)]).toEqual([[], [], 0]);
    // 前の保存で既に立っていた印は、この回の待ちが鳴り終えても外れない。
    const again = start(); again.restart(5_000); again.update({ disposition: "delivered" }); expect(untold(again)).toBe(1);
    const waiting = start();
    // 起こした後の知らせは譲る: 同じ予報の待ちも外さず、割り込む群に入らない（AC04 (3)、AC07 (12)）。
    expect([levelsOf(waiting.recover()), waiting.levels(), waiting.pending().map((item) => [old.includes(item.id), item.priorityGroup])])
      .toEqual([WARNING, [...WARNING, ...WARNING], [[true, "normalTsunamiEmergency"], [true, "normalTsunamiEmergency"], [false, "other"], [false, "other"]]]);
    // 起動の後に受けた報の知らせが鳴っても外れない。同じ段の続報の後の採用は、今の段の音で 1 組。
    const later = owned("U-T", T);
    later.live("VTSE41", wave(0, [area("52")])); later.restart(200_000); later.deadline();
    later.live("VTSE41", wave(4, [area("52")]));
    later.update({ disposition: "delivered" });
    expect([levelsOf(later.recover()), untold(later)]).toEqual([CRITICAL, 0]);
  });

  const UNITS = [["U-T", "VTSE41", wave(0, [area("62")])], ["U-V", "VFVO50", fixture("45_01_01_200522_VFVO50")], ["U-N", "VYSE50", fixture("selected_xml/74_01_04_200512_VYSE50")],
    ["U-W", "VPWW55", FUKUI], ["U-L", "VPWW56", fixture("15_16_01_241031_VPWW56")], ["U-R", "VXKO50", fixture("16_06_01_220728_VXKO50")]] as const;
  // デスクトップ通知だけが届いて止まり、ms の後に起こして、音を予約する（started は、鳴る前も鳴っている間も同じ字）。
  const reserved = ([unit, headType, text]: (typeof UNITS)[number], ms: number) => {
    const t = owned(unit, reportMs(text));
    t.live(headType, text); t.update({ disposition: "delivered" }, (item) => item.channel === "desktop");
    t.restart(ms); t.update({ lastAttempt: "started" });
    return t;
  };

  it("(c) every unit: a sound that was only reserved is still told at the adoption, whatever ends the wait; not again once it has rung", () => {
    for (const row of UNITS) for (const [name, ms, between] of [
      ["adopted while reserved", 20_000, () => {}],
      ["expired, then stopped before any adoption", 59_000, (t: ReturnType<typeof owned>) => { t.advance(1_500); t.deadline(); expect(t.levels()).toEqual([]); t.restart(MINUTE); }],
      ["the adoption comes before the expiry is applied", 59_000, (t: ReturnType<typeof owned>) => { t.advance(1_500); }],
    ] as const) {
      const [unit, headType, text] = row, t = reserved(row, ms);
      // 期限をまたぐ列は本文 0 通で採用する（本文を当てると、受信の前の期限の回収が先に走る分野がある）。
      const bodies = name.startsWith("the adoption") ? [] : [[headType, text] as const];
      between(t);
      expect([unit, name, levelsOf(t.recover(...bodies)), untold(t)]).toEqual([unit, name, INFO, 0]);
      t.update({ disposition: "delivered" }); t.restart(MINUTE);
      expect([unit, name, t.recover([headType, text]), untold(t)]).toEqual([unit, name, [], 0]);
    }
  });

  it("(c) every unit: a sound that FlEq died under is not repeated, but a follow-up it died under does not stand for a warning that never rang", () => {
    for (const row of UNITS) {
      const [unit, headType, text] = row, t = reserved(row, 20_000);
      // 印がもう保存に立っていて、その次の起動の音の途中で落ちた時も同じ。
      t.update({ lastAttempt: "failed" }); t.restart(5_000); expect([unit, untold(t)]).toEqual([unit, 1]);
      t.update({ lastAttempt: "started" }); t.restart(MINUTE);
      expect([unit, untold(t), t.recover([headType, text])]).toEqual([unit, 0, []]);
    }
    const major = owned("U-T", T);
    major.live("VTSE41", wave(0, [area("52")])); major.restart(200_000); major.deadline();
    major.live("VTSE41", wave(4, [area("52")]));
    expect(major.levels()).toEqual(["desktop:normal", "sound:normal"]);
    major.update({ lastAttempt: "started" }); major.restart(MINUTE);
    expect([untold(major), levelsOf(major.recover())]).toEqual([1, CRITICAL]);
    // 階級の分からない区域（順位は警報と同じ、音は軽い）が津波警報の前に並んでも、比べるのは採用と同じ音。
    const mixed = owned("U-T", T), areas = [area("99", "312"), area("51")];
    mixed.live("VTSE41", wave(0, areas)); mixed.restart(200_000); mixed.deadline();
    mixed.live("VTSE41", wave(4, areas));
    expect(mixed.levels()).toEqual(["desktop:normal", "sound:normal"]);
    mixed.update({ lastAttempt: "started" }); mixed.restart(MINUTE);
    expect([untold(mixed), levelsOf(mixed.recover())]).toEqual([1, WARNING]);
    // 気象の全国の報は 1 つの系列に全県が入る。福井のレベル 5 が未通知のまま、栃木のレベル 4 の音で落ちる。
    const F = reportMs(FUKUI), weather = owned("U-W", F);
    weather.live("VPWS50", national("33", F)); weather.restart(200_000); weather.deadline();
    weather.live("VPWS50", national("33", F + 5 * MINUTE, { "09": "43" }));
    weather.update({ lastAttempt: "started" }); weather.restart(MINUTE);
    const made = weather.recover();
    expect([levelsOf(made), untold(weather)]).toEqual([INFO, 0]); expect(made[0].payload.title).toMatch(/33/);
  });

  it("(f) the weather is seen by operation: the special warning is told in one pair whichever report carries it now, and nothing when it is over", () => {
    const F = reportMs(FUKUI);
    // 全国の報の福井のレベル 5 が未通知 → 起動の後に栃木のレベル 4 を受けて鳴る → 採用で、福井を含む 1 組。
    const t = owned("U-W", F);
    t.live("VPWS50", national("33", F)); t.restart(200_000); t.deadline();
    t.live("VPWS50", national("33", F + 5 * MINUTE, { "09": "43" }));
    expect(t.levels()).toEqual(WARNING); t.update({ disposition: "delivered" });
    const made = t.recover();
    expect([levelsOf(made), untold(t)]).toEqual([INFO, 0]);
    expect(made[0].payload.body).toMatch(/福井.*栃木|栃木.*福井/); expect(made[0].payload.title).toMatch(/33/);
    expect(t.recover()).toEqual([]);
    const cancel = issuedAt(cancelOf(FUKUI), F + 2 * MINUTE);
    for (const [name, bodies, expected] of [["(i)", [["VPWS50", national("33", F + MINUTE)]], INFO], ["(ii)", [["VPWS50", national("33", F + MINUTE)], ["VPWW55", cancel]], INFO],
      ["(iii)", [["VPWS50", national("03", F + 3 * MINUTE)], ["VPWW55", issuedAt(FUKUI, F + 4 * MINUTE).replace(/<Code>[34]3<\/Code>/g, "<Code>03</Code>")]], []]] as const) {
      const w = owned("U-W", F);
      w.live("VPWW55", FUKUI); w.restart(200_000); w.deadline();
      expect([name, untold(w)]).toEqual([name, 1]);
      expect([name, levelsOf(w.recover(...bodies)), untold(w)]).toEqual([name, [...expected], 0]);
      readable(w);
    }
    // 特別警報の音を予約しただけの間に、採用がその区域をレベル 4 へ下げて待ちを外す: 今のレベル 4 を 1 組。
    const booked = owned("U-W", F);
    booked.live("VPWS50", national("33", F)); booked.restart(20_000);
    booked.update({ lastAttempt: "started" }, (item) => item.channel === "sound");
    expect([untold(booked), levelsOf(booked.recover(["VPWS50", national("43", F + MINUTE)])), booked.levels(), untold(booked)]).toEqual([1, INFO, INFO, 0]);
  });

  it("(g) the other four units tell once in the light sound; a heavier wait is not replaced, whether it waits, plays, or came after the start", () => {
    const watch = fixture("selected_xml/74_01_05_200512_VYSE50"), alert = fixture("selected_xml/74_01_04_200512_VYSE50");
    for (const [unit, headType, text] of [["U-V", "VFVO50", fixture("45_01_01_200522_VFVO50")], ["U-N", "VYSE50", alert], ["U-L", "VPWW56", fixture("15_16_01_241031_VPWW56")],
      ["U-R", "VXKO50", fixture("16_06_01_220728_VXKO50")]] as const) {
      for (const rang of [false, true]) {
        const t = owned(unit, reportMs(text));
        t.live(headType, text); t.update({ disposition: "delivered" }, (item) => rang || item.channel === "desktop");
        t.restart(200_000); t.deadline();
        expect([unit, rang, untold(t)]).toEqual([unit, rang, rang ? 0 : 1]);
        expect([unit, rang, levelsOf(t.recover([headType, text])), untold(t)]).toEqual([unit, rang, rang ? [] : INFO, 0]);
        readable(t);
      }
    }
    // P4-NTX-AC04 (3): 何日も後に起こした時の題は、日付と今の段を書く。
    const late = owned("U-N", reportMs(alert)); late.live("VYSE50", alert); late.restart(8 * 24 * 60 * MINUTE); late.deadline();
    expect(late.text(late.recover())[0].title).toBe("南海トラフ地震臨時情報（巨大地震警戒）（5月12日 16:28 発表、今は巨大地震注意）");
    // 元の音の待ちが期限の内に残ったまま採用する: 元の音と軽い音が 1 回ずつ。
    const nankai = owned("U-N", reportMs(alert)); nankai.live("VYSE50", alert); nankai.restart(20_000);
    expect([levelsOf(nankai.recover()), nankai.levels()]).toEqual([INFO, [...CRITICAL, ...INFO]]);
    const advisory = owned("U-T", T); advisory.live("VTSE41", wave(0, [area("62")])); advisory.restart(20_000);
    expect([levelsOf(advisory.recover()), advisory.levels()]).toEqual([INFO, [...WARNING, ...INFO]]);
    // 注意が未通知のまま、起動の後に警戒を受けた。ID は重ならない。
    for (const state of [{}, { lastAttempt: "started" as const }]) {
      const t = owned("U-N", reportMs(watch)); t.live("VYSE50", watch); t.restart(200_000); t.deadline();
      t.live("VYSE50", issuedAt(alert, reportMs(watch) + 4 * MINUTE)); t.update(state);
      expect([levelsOf(t.recover()), t.levels(), new Set(t.pending().map((item) => item.id)).size]).toEqual([INFO, [...CRITICAL, ...INFO], 4]);
    }
    // 前の保存で既に立っていた印は、この回の待ちが鳴っても外れない。鳴っている音は止めない。
    const twice = owned("U-N", reportMs(alert)); twice.live("VYSE50", alert); twice.restart(20_000); twice.restart(20_000);
    twice.update({ lastAttempt: "started" }, (item) => item.channel === "sound");
    expect(untold(twice)).toBe(1);
    expect([levelsOf(twice.recover()), twice.pending().filter((item) => item.lastAttempt === "started").map((item) => item.payload.level)]).toEqual([INFO, ["critical"]]);
  });

  it("(i) an untold warning and a warning newly issued while FlEq was stopped are both told; the newer one is never lost to the older", () => {
    const report = (eventId: string, minutes: number, kind: string, operation: "normal" | "training" = "normal") => ["VTSE41", vtse41({ eventId, operation, at: iso(T + minutes * MINUTE), areas: [area(kind)] })] as const;
    const NEW = "20261028130000", said = (items: ReturnType<ReturnType<typeof owned>["recover"]>) => items.map((item) => `${item.operation} ${item.channel}:${String(item.payload.level)}`).sort();
    const normal = (levels: readonly string[]) => levels.map((level) => `normal ${level}`), told = (...levels: readonly (readonly string[])[]) => levels.flat().sort();
    const tsunami = (before: readonly (readonly [string, string])[], ms: number, ...bodies: readonly (readonly [string, string])[]) => {
      const t = owned("U-T", T);
      for (const body of before) t.live(...body);
      t.restart(ms); t.deadline();
      const made = said(t.recover(...bodies)), left = untold(t); readable(t);
      return [made, left];
    };
    const drill = "training desktop:critical", NORMAL = ["desktop:normal", "sound:normal"];
    expect({
      training: tsunami([report(EVENT, 0, "52", "training")], 200_000, report(NEW, 2, "52")),
      sameLevel: tsunami([report(EVENT, 0, "52")], 200_000, report(NEW, 2, "52")),
      lighter: tsunami([report(EVENT, 0, "52")], 200_000, report(NEW, 2, "51")),
      // 同じ予報が未通知で、止まっている間に上がった時は 1 組。
      sameSeries: tsunami([report(EVENT, 0, "62")], 200_000, report(EVENT, 2, "51")),
      // 未通知が 2 つなら、訓練より通常を先に選ぶ。
      twoUntold: tsunami([report(EVENT, 0, "52", "training"), report(NEW, 1, "51")], 200_000),
      // 期限の内に起こし、止まっている間に下がった時は、今の段の音（普通の段）より軽くしない。
      lowered: tsunami([report(EVENT, 0, "52")], 20_000, report(EVENT, 2, "62")),
      // 同じ報で別の区域に注意報が新しく出ていても同じ。
      loweredWider: tsunami([report(EVENT, 0, "52")], 20_000, ["VTSE41", vtse41({ eventId: EVENT, at: iso(T + 2 * MINUTE), areas: [area("62"), area("62", "312")] })]),
      // 下がった予報が 2 つで、どちらも未通知の時は、選ばれた方も軽くしない。
      loweredTwo: tsunami([report(EVENT, 0, "51"), report(NEW, 0.1, "52")], 20_000, report(EVENT, 2, "62"), report(NEW, 2.1, "62")),
    }).toEqual({ training: [told(normal(CRITICAL), [drill]), 0], sameLevel: [told(normal(CRITICAL), normal(CRITICAL)), 0], lighter: [told(normal(CRITICAL), normal(WARNING)), 0],
      sameSeries: [told(normal(WARNING)), 0], twoUntold: [told(normal(WARNING)), 0], lowered: [told(normal(NORMAL)), 0], loweredWider: [told(normal(NORMAL)), 0],
      loweredTwo: [told(normal(NORMAL), normal(NORMAL)), 0] });
    const volcano = fixture("45_01_01_200522_VFVO50"), flood = fixture("16_06_01_220728_VXKO50"), slide = fixture("15_16_01_241031_VPWW56");
    for (const [unit, [oldType, old], [newType, newer]] of [
      ["U-V", ["VFVO50", volcano], ["VFVO50", volcano.replaceAll("<EventID>306<", "<EventID>314<").replaceAll("<Code>306<", "<Code>314<").replaceAll("浅間山", "富士山")]],
      ["U-R", ["VXKO50", flood], ["VXKO50", flood.replace(/<EventID>[^<]*/, "<EventID>850101000299")]],
      ["U-N", ["VYSE50", fixture("selected_xml/74_01_04_200512_VYSE50")], ["VYSE60", fixture("selected_xml/80_01_01_240821_VYSE60")]],
      ["U-L", ["VPWW56", slide], ["VPWW56", slide.replaceAll(/<EditorialOffice>[^<]*/g, "<EditorialOffice>旭川地方気象台")]],
    ] as const) {
      const t = owned(unit, T); t.live(oldType, issuedAt(old, T)); const first = t.pending()[0].subject;
      t.restart(200_000); t.deadline();
      const made = t.recover([newType, issuedAt(newer, T + 2 * MINUTE)]);
      expect([unit, said(made), new Set(made.map((item) => item.subject)).size, made.some((item) => item.subject === first), untold(t)]).toEqual([unit, told(normal(INFO), normal(INFO)), 2, true, 0]);
    }
  });

  it("(g) a clock far ahead before it is checked does not drop the mark: the next adoption with the right clock tells it", () => {
    for (const [unit, headType, text] of [["U-N", "VYSE50", fixture("selected_xml/74_01_04_200512_VYSE50")], ["U-L", "VPWW56", fixture("15_16_01_241031_VPWW56")],
      ["U-R", "VXKO50", fixture("16_06_01_220728_VXKO50")], ["U-V", "VFVO56", fixture("67_01_01_140927_VFVO56")]] as const) {
      const at = reportMs(text), t = owned(unit, at);
      t.live(headType, text); t.restart(30 * 24 * 60 * MINUTE, "awaiting");
      expect([unit, levelsOf(t.recover()), untold(t)]).toEqual([unit, [], 1]);
      t.setWall(at + 200_000); t.setBasis("verified"); t.deadline();
      expect([unit, levelsOf(t.recover()), untold(t)]).toEqual([unit, INFO, 0]);
    }
  });

  it("(h) a flash eruption report is told from the record at hand, apart from the eruption warning", () => {
    const flash = fixture("67_01_01_140927_VFVO56"), F = reportMs(flash), warned = issuedAt(fixture("45_01_01_200522_VFVO50"), F);
    const start = (ms: number, also = false, rang = false) => {
      const t = owned("U-V", F);
      t.live("VFVO56", flash); if (also) t.live("VFVO50", warned);
      if (rang) t.update({ disposition: "delivered" });
      t.restart(ms); t.deadline();
      return t;
    };
    const t = start(200_000), live = owned("U-V", F); live.live("VFVO56", flash);
    const made = t.text(t.recover());
    expect(made).toEqual(["desktop", "sound"].map((channel) => ({ channel, level: "info", title: "噴火速報（12:00 発表）", body: live.text(live.pending())[0].body })));
    expect([t.recover(), untold(t)]).toEqual([[], 0]); readable(t);
    expect(levelsOf(start(200_000, true).recover())).toEqual([...INFO, ...INFO]);
    // 火山名も現象名も無い報は、題を本文にする。空の本文は、保存の全部を読み戻せなくする。
    const bare = owned("U-V", F); bare.live("VFVO56", flash.replaceAll(/<Name>(噴火|御嶽山)<\/Name>/g, "")); bare.restart(200_000); bare.deadline();
    expect(bare.text(bare.recover())).toEqual(["desktop", "sound"].map((channel) => ({ channel, level: "info", title: "噴火速報（12:00 発表）", body: "噴火速報（12:00 発表）" }))); readable(bare);
    expect([start(200_000, false, true).recover(), start(24 * 60 * MINUTE).recover()]).toEqual([[], []]);
    const cancelled = start(200_000); cancelled.live("VFVO56", issuedAt(cancelOf(flash), F + 3 * MINUTE)); cancelled.update({ disposition: "delivered" });
    expect([cancelled.recover(), untold(cancelled)]).toEqual([[], 0]);
    // 最も重い待ちが残ったまま、時計を確かめる前に採用する: 期限の内なら両方、期限切れなら軽い音だけ。
    for (const [ms, expected] of [[20_000, [...CRITICAL, ...INFO]], [200_000, INFO]] as const) {
      const w = owned("U-V", F); w.live("VFVO56", flash); w.restart(ms, "awaiting");
      w.recover(); expect(w.levels()).toEqual([...CRITICAL, ...INFO]);
      w.setBasis("verified"); w.deadline();
      expect(w.levels()).toEqual([...expected]);
    }
  });
});

describe("P4-FAILED-REPORT-HOLE-001: a unit whose report failed stays unconfirmed after a reconnection", () => {
  const UNITS = ["U-T", "U-N", "U-V"] as const;
  type World = Awaited<ReturnType<typeof setup>>;
  const E = (n: number) => `2099123100070${n}`;
  const tsunami = (n: number, atMs: number, operation: ListHead["operation"] = "normal") => report(E(n), atMs, [{ code: "311", name: "a", kind: "62" }], operation);
  // 同じ区域の code が 2 つある報は U-T が断る。
  const refused = (n: number, atMs: number, operation: ListHead["operation"] = "normal") =>
    report(E(n), atMs, [{ code: "311", name: "a", kind: "51" }, { code: "311", name: "b", kind: "51" }], operation);
  const confirmed = (t: World) => UNITS.filter((unit) => t.whole(unit) == null);
  // 起動の取り直しで 3 分野が確認済みになった所から始める。
  async function world(seeds?: ReturnType<typeof seeded>): Promise<World> {
    const t = await setup(undefined, seeds, true, ["telegram.earthquake", "telegram.volcano"]);
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.h.root.attachRecovery(t.io, Object.fromEntries(UNITS.map((unit) => [unit, walkStart(null, "empty", t.now.wallTimeMs)])),
      Promise.resolve(UNITS.map((unit) => ({ unit, kind: "listed" as const, heads: [] }))));
    await t.drive();
    expect(confirmed(t)).toEqual(UNITS);
    return t;
  }
  // 切れてすぐ戻り、60 秒の後の取り直しが成功するまで。
  async function reconnected(t: World) {
    t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now });
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.advance(MINUTE);
    t.h.root.tick(t.now);
    await t.drive();
    expect(UNITS.map((unit) => t.progress(unit)?.state)).toEqual(["recovered", "recovered", "recovered"]);
    return confirmed(t);
  }

  it("P4-FRH-T01 acceptance / AC01・AC02: the failed unit alone stays unconfirmed for its range, and is confirmed by the next recovery after it", async () => {
    const t = await world();
    await t.live(refused(1, T0));
    expect(await reconnected(t)).toEqual(["U-N", "U-V"]);
    expect(t.h.unit("U-T").intents.filter((intent) => intent.id.startsWith("U-T:normal/unreadable:recovery:"))).toEqual([]); // 見直し P5-発見6: 前からある読めない報のカードを、読めない報の無い取り直しがもう一度知らせない
    // 後の報を正しく採っても外れず、日数も変わらない。取り直しの結果を採る時が、失敗から 7 日の 1 ms 前。
    await t.live(tsunami(2, T0 + MINUTE));
    expect(t.h.unit("U-T").forecasts.map((item) => item.eventId)).toEqual([E(2)]);
    t.advance(7 * 24 * 60 * MINUTE - 2 * MINUTE - 1);
    expect(await reconnected(t)).toEqual(["U-N", "U-V"]);
    // 日数が過ぎただけでは戻らず、次の取り直しで戻る。
    t.advance(MINUTE);
    t.h.root.tick(t.now);
    await t.drive();
    expect(confirmed(t)).toEqual(["U-N", "U-V"]);
    expect(await reconnected(t)).toEqual(UNITS);
    // また失敗し、取り直しの結果を採る時がちょうど 7 日なら戻る。
    await t.live(refused(6, t.now.wallTimeMs));
    expect(confirmed(t)).toEqual(["U-N", "U-V"]);
    t.advance(7 * 24 * 60 * MINUTE - MINUTE);
    expect(await reconnected(t)).toEqual(UNITS);
  });

  it("P4-FRH-T02 contractBoundary / AC01 (2): the reports that are not remembered are confirmed by the next recovery", async () => {
    const cards = (t: World, unit: "U-T" | "U-V") => (t.h.root.state.mirror[unit].view.unreadableCards ?? []).map((card) => card.kind);
    // seen は、切れる前にその報がその扱いになった事。
    const rows: readonly Readonly<{ name: string; send: (t: World, seeds: ReturnType<typeof seeded>) => Promise<unknown>; seen: (t: World) => unknown; expected: unknown }>[] = [
      { name: "古い続報", send: async (t) => { await t.live(tsunami(3, T0)); await t.live(tsunami(3, T0 - 5 * MINUTE)); },
        seen: (t) => [t.h.unit("U-T").forecasts.length, cards(t, "U-T"), confirmed(t)], expected: [1, [], UNITS] },
      { name: "噴火速報の失敗", send: (t) => uwLive(t, "VFVO56", volcanoXml("67_01_01_140927_VFVO56").replace(/<ReportDateTime>[^<]*/, "<ReportDateTime>x")),
        seen: (t) => [cards(t, "U-V"), t.whole("U-V")], expected: [["unreadable"], "unreadableReport"] },
      { name: "訓練の津波の失敗", send: (t) => t.live(refused(4, T0, "training")),
        seen: (t) => [cards(t, "U-T"), t.whole("U-T", "training")], expected: [["unreadable"], "unreadableReport"] },
      { name: "電文として読めない津波の報", send: (t) => t.live(tsunami(5, T0).replace("</Head>", "</Hed>")),
        seen: (t) => cards(t, "U-T"), expected: ["unidentified"] },
      // 予報 512 件（P3-C5-CAPACITY）の後の 513 件目。
      { name: "容量で断った報", send: async (t, seeds) => {
        await t.live(tsunami(7, T0));
        const [template] = t.h.unit("U-T").forecasts;
        const forecasts = Array.from({ length: 512 }, (_, index) => {
          const eventId = String(20991231000500 + index), subject = `normal/VTSE41/${eventId}`;
          return { ...template, subject, eventId, source: { ...template.source, subject } };
        });
        await seeds.tsunami(t.h, { ...t.h.unit("U-T"), forecasts, intents: [] });
        await t.live(report("20991231009999", T0, [{ code: "312", name: "b", kind: "62" }]));
      }, seen: (t) => [cards(t, "U-T"), t.whole("U-T")], expected: [[], "capacityExceeded"] },
    ];
    for (const { name, send, seen, expected } of rows) {
      const seeds = seeded(), t = await world(seeds);
      await send(t, seeds);
      expect(seen(t), name).toEqual(expected);
      expect(await reconnected(t), name).toEqual(UNITS);
    }
  });
});

// P4-BODY-RETRY-001: 一覧か本文を取り損ねた分野を、60 秒後の普通の回で 1 回だけ取り直す。
describe("P4-BODY-RETRY-001: a unit that could not be fetched is recovered once more", () => {
  const failed: BodyResult = { kind: "failed" };
  const row = (unit: RuntimeUnitId, headType: string, id: string, eventId: string, receivedAtMs = T0 - MINUTE): ListHead => ({ ...head(id, eventId, receivedAtMs), unit, headType });
  const HEADS: Partial<Record<RuntimeUnitId, ListHead>> = { "U-T": row("U-T", "VTSE41", "t1", "20991231000901"), "U-V": row("U-V", "VFVO50", "v1", "306"),
    "U-Q": row("U-Q", "VXSE53", "q1", "20991231000902"), "U-N": row("U-N", "VYSE50", "n1", "20200512163200") };
  const tsunami = (eventId: string, atMs: number) => xml(report(eventId, atMs, [{ code: "311", name: "a", kind: "51" }]));
  const BODIES: Readonly<Record<string, BodyResult>> = { t1: tsunami("20991231000901", T0 - MINUTE), v1: xml(volcanoFollow(ASAMA, volcanoRetime(jst(T0 - MINUTE))(ASAMA))),
    q1: xml(vxse53({ eventId: "20991231000902", at: iso(T0 - MINUTE) })), n1: xml(nankaiAt(T0 - MINUTE, "74_01_04_200512_VYSE50")) };
  // 空の起動の回の後に切れて戻り、60 秒後の回が units の報を 1 通ずつ取る。first は id ごとの、始めからの応答（使い切ったら取れる）。
  async function world(units: readonly RuntimeUnitId[], first: Readonly<Record<string, readonly BodyResult[]>>, listed?: (plan: readonly UnitWalk[], turn: number) => readonly UnitWalkResult[]) {
    const t = await setup(undefined, undefined, true, ["telegram.earthquake", "telegram.volcano"]), left = new Map(Object.entries(first).map(([id, items]) => [id, [...items]]));
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.h.root.attachRecovery(t.io, Object.fromEntries(units.map((unit) => [unit, walkStart(null, "empty", t.now.wallTimeMs)])),
      Promise.resolve(units.map((unit) => ({ unit, kind: "listed" as const, heads: [] }))));
    await t.drive();
    t.listed = (plan) => listed?.(plan, t.walks.length) ?? plan.map(({ unit }) => ({ unit, kind: "listed", heads: HEADS[unit] == null ? [] : [HEADS[unit]] }));
    for (const [id, body] of Object.entries(BODIES)) t.bodies.set(id, async () => left.get(id)?.shift() ?? body);
    const step = async (ms: number) => { t.advance(ms); t.h.root.tick(t.now); await t.drive(); };
    const planned = () => t.walks.map((plan) => plan.map(({ unit }) => unit).join(" "));
    const reconnect = () => { t.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: t.sequence, clock: t.now }); t.h.root.recordConnected(t.now.wallTimeMs); };
    reconnect();
    await step(MINUTE);
    return { t, step, planned, reconnect };
  }

  it("P4-BR-T01 acceptance / AC01・AC02 (1): the later units keep their order; the tsunami is taken by the ordinary run 60 s after the run", async () => {
    const { t, step, planned } = await world(["U-T", "U-V", "U-Q"], { t1: [failed] });
    expect([t.fetched, t.progress("U-V")?.state, t.progress("U-Q")?.state, t.progress()?.state]).toEqual([["t1", "v1", "q1"], "recovered", "recovered", "running"]);
    await step(MINUTE - 1);
    expect(planned()).toEqual(["U-T U-V U-Q"]);
    await step(1);
    expect([planned(), t.fetched]).toEqual([["U-T U-V U-Q", "U-T"], ["t1", "v1", "q1", "t1"]]);
    expect([t.progress()?.state, t.whole("U-T"), h27Recovered(t, "U-T")]).toEqual(["recovered", null, [["desktop", "warning"], ["sound", "warning"]]]);
    expect(await t.warnings()).toEqual([["recoveryFetchFailed", "U-T"]]);
  });

  it("P4-BR-T02 contractBoundary / AC02 (2): a body that never comes adds one run, and one more after the next trigger", async () => {
    const { t, step, planned } = await world(["U-T"], { t1: Array.from({ length: 9 }, () => failed) });
    await step(MINUTE);
    await step(60 * MINUTE);
    expect([planned().length, t.progress(), await t.warnings()]).toEqual([2, { unit: "U-T", state: "unsatisfied", reason: "fetchFailed" }, [["recoveryFetchFailed", "U-T"], ["recoveryFetchFailed", "U-T"]]]);
    t.h.root.recoveryRefused("VTSE41");
    for (const ms of [0, MINUTE, 60 * MINUTE]) await step(ms);
    expect(planned()).toHaveLength(4);
    // 待つ間にほかのきっかけが重なると、その回は予約の回に数えない。
    t.h.root.recoveryRefused("VTSE41");
    await step(0);
    t.h.root.recoveryRefused("VTSE41");
    for (const ms of [MINUTE, MINUTE, 60 * MINUTE]) await step(ms);
    expect(planned()).toHaveLength(7);
  });

  it("P4-BR-T03 contractBoundary / AC02 (4): no wait after a run of the added units only; 60 s after a run another trigger joined", async () => {
    const alone = await world(["U-T", "U-Q"], { t1: [failed] });
    await alone.step(MINUTE);
    alone.t.h.root.recoveryRefused("VXSE53");
    await alone.step(0);
    expect(alone.planned()).toEqual(["U-T U-Q", "U-T", "U-Q"]);
    const joined = await world(["U-T", "U-Q"], { t1: [failed] });
    joined.t.h.root.recoveryRefused("VXSE53");
    await joined.step(MINUTE);
    joined.t.h.root.recoveryRefused("VXSE53");
    await joined.step(MINUTE - 1);
    expect(joined.planned()).toEqual(["U-T U-Q", "U-T U-Q"]);
    await joined.step(1);
    expect(joined.planned()).toEqual(["U-T U-Q", "U-T U-Q", "U-Q"]);
  });

  it("P4-BR-T04 contractBoundary / AC01 (1)(2): every way of not being fetched adds a run, the units a 429 stopped included; the other ends and U-N do not", async () => {
    const list = (reason: "fetchFailed" | "authRejected" | "recoveryLimit") => (plan: readonly UnitWalk[]): readonly UnitWalkResult[] => plan.map(({ unit }) => ({ unit, kind: "unsatisfied", reason, listedPages: 0 }));
    const broken: BodyResult = { kind: "ok", bytes: Buffer.from("<x>"), contentType: "application/xml" };
    const added = async (units: readonly RuntimeUnitId[], first: Readonly<Record<string, readonly BodyResult[]>>, listed?: (plan: readonly UnitWalk[]) => readonly UnitWalkResult[]) => {
      const { step, planned } = await world(units, first, listed);
      await step(60 * MINUTE);
      return planned().slice(1);
    };
    expect(await added(["U-T"], { t1: [failed] })).toEqual(["U-T"]);
    expect(await added(["U-T"], { t1: [{ kind: "lost" }] })).toEqual(["U-T"]);
    expect(await added(["U-T", "U-Q"], { t1: [{ kind: "throttled", retryAfterMs: null }] })).toEqual(["U-T U-Q"]);
    expect(await added(["U-T"], {}, list("fetchFailed"))).toEqual(["U-T"]);
    expect(await added(["U-T"], {}, () => { throw new Error("list"); })).toEqual(["U-T"]);
    expect(await added(["U-T"], { t1: [{ kind: "authRejected" }] })).toEqual([]);
    expect(await added(["U-T"], {}, list("authRejected"))).toEqual([]);
    expect(await added(["U-T"], {}, list("recoveryLimit"))).toEqual([]);
    expect(await added(["U-T"], { t1: [broken] })).toEqual([]);
    expect(await added(["U-N"], { n1: [failed] })).toEqual([]);
  });

  // 本物の一覧と同じく、新しい順に、止める id の手前か下限までを返す（レビュー 1 巡目の P1-1・P1-4 の列）。
  it("P4-BR-T06 regression / AC01 (3), AC02 (3): the added run reaches both the suspected report and the boundary; another trigger drops it with its start", async () => {
    const suspected = [{ unit: "U-T", state: "running" }, "freshnessSuspect"];
    for (const scene of ["received", "cut", "older"] as const) {
      const known: ListHead[] = [];
      const listed = (plan: readonly UnitWalk[]): readonly UnitWalkResult[] => plan.map(({ unit, fetchFromMs, stopAtId }) => {
        const heads = [...known].sort((left, right) => right.receivedAtMs - left.receivedAtMs), end = heads.findIndex((item) => item.id === stopAtId || item.receivedAtMs < fetchFromMs);
        return { unit, kind: "listed", heads: end < 0 ? heads : heads.slice(0, end) };
      });
      const { t, step, reconnect } = await world(["U-T"], {}, listed);
      t.h.root.watchFreshness(["telegram.earthquake"]);
      // 突き合わせで受けていないと分かった報が、2 分の保留を過ぎて疑いになり、次の tick の回で落ちる。
      const suspect = async (id: string) => {
        t.bodies.set(id, failed);
        t.h.root["freshness"]!.ledger.compare("telegram.earthquake", known.filter((item) => item.id === id), t.h.root.state.confirmation.epoch, t.now.monotonicMs, t.now.monotonicMs);
        await step(2 * MINUTE);
        await step(0);
      };
      const add = (id: string, eventId: string, atMs: number) => { known.push(row("U-T", "VTSE41", id, eventId, atMs)); t.bodies.set(id, tsunami(eventId, atMs)); };
      const missed = t.now.wallTimeMs + MINUTE;
      t.advance(20 * MINUTE);
      add("a1", "20991231000911", missed);
      if (scene === "older") { // a1 は気づかれないまま。後の b1 の疑いで始めた回が落ちても、境界からの a1 も取る
        const later = t.now.wallTimeMs - 5 * MINUTE, from = t.fetched.length;
        add("b1", "20991231000913", later);
        await suspect("b1");
        expect([t.fetched.slice(from), t.progress(), t.whole("U-T")]).toEqual([["b1"], ...suspected]);
        t.bodies.set("b1", tsunami("20991231000913", later));
        await step(MINUTE);
        expect([t.fetched.slice(from), t.whole("U-T")]).toEqual([["b1", "a1", "b1"], null]);
        continue;
      }
      // 疑いの報より後の報をふだんの受信で受け、境界が疑いの報を越える。
      const at = t.next(), text = report("20991231000912", t.now.wallTimeMs, [{ code: "312", name: "b", kind: "62" }]), live = envelope(t.h.root.state.runId, "VTSE41", `input-${at}`, Buffer.from(text), t.now, at);
      const item = { ...live.payload.item, dmdataId: "x1" };
      t.h.root.checkpoint.boundaries.queued(item, "verified");
      await submit(t.h, { ...live, payload: { ...live.payload, item } });
      add("x1", "20991231000912", t.now.wallTimeMs);
      t.bodies.set("x1", xml(text));
      const from = t.fetched.length;
      await suspect("a1");
      expect([t.fetched.slice(from), t.progress(), t.whole("U-T")]).toEqual([["a1"], ...suspected]);
      if (scene === "cut") { // 古い報 a1 はずっと取れない。切れて戻った回は、a1 に触れずに新しい警報を取る
        add("b1", "20991231000913", t.now.wallTimeMs + 1_000);
        reconnect();
        await step(MINUTE);
        expect([t.fetched.slice(from), t.progress()?.state]).toEqual([["a1", "b1"], "recovered"]);
      } else {
        let release = () => {};
        t.bodies.set("a1", () => new Promise((done) => { release = () => done(tsunami("20991231000911", missed)); }));
        await step(MINUTE);
        expect([t.fetched.slice(from), t.whole("U-T")]).toEqual([["a1", "a1"], "freshnessSuspect"]); // 本文を待つ間も、確認は外れたまま
        release();
        await t.drive();
        expect([t.fetched.slice(from), t.whole("U-T")]).toEqual([["a1", "a1", "x1"], null]);
      }
    }
  });
});

// P4-REFUSED-RETRY-001: 応答しない処理あての報を断ったら、取り直しが済むまでその分野の確認を外す。断りは製品の入口（refuseInput）から。
describe("P4-REFUSED-RETRY-001: a refused report leaves its unit unconfirmed until the recovery", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const E = (n: number) => `2099123100100${n}`;
  const tsunami = (n: number, atMs: number) => report(E(n), atMs, [{ code: "311", name: "a", kind: "51" }]);
  const step = async (t: World, ms: number) => { t.advance(ms); t.h.root.tick(t.now); t.h.root.monitorOwners(t.now); await t.drive(); };
  const seen = (t: World, unit: RuntimeUnitId = "U-T") => [t.whole(unit), t.progress(unit)?.state];
  // 起動の取り直しで units が確認済みになった所から始める。
  async function world(units: readonly RuntimeUnitId[] = ["U-T"]): Promise<World> {
    const t = await setup(undefined, undefined, true, ["telegram.earthquake", "telegram.volcano", "telegram.weather"]);
    t.h.root.recordConnected(t.now.wallTimeMs);
    t.h.root.attachRecovery(t.io, Object.fromEntries(units.map((unit) => [unit, walkStart(null, "empty", t.now.wallTimeMs)])),
      Promise.resolve(units.map((unit) => ({ unit, kind: "listed" as const, heads: [] }))));
    await t.drive();
    expect(units.map((unit) => seen(t, unit))).toEqual(units.map(() => [null, "recovered"]));
    return t;
  }
  // 処理の返信を止め、1 秒の tick を 7 回で応答しないと判じさせる。戻り値は、返信を戻して healthy にする口。
  async function hang(t: World, unit: RuntimeUnitId = "U-T") {
    const unhold = t.h.hold((place) => place === executionPlaces[unit]);
    for (let second = 0; second < 7; second += 1) { t.advance(1_000); t.h.root.tick(t.now); t.h.root.monitorOwners(t.now); await t.h.settle(); }
    return async () => { unhold(); t.h.release(); await step(t, 0); };
  }
  // host の断りの行と同じ順。本文は読まれない。
  function refuse(t: World, headType = "VTSE41") {
    const sequence = t.next(), inputId = `input-${sequence}`;
    const { item } = envelope(t.h.root.state.runId, headType, inputId, Buffer.from(tsunami(9, t.now.wallTimeMs)), t.now, sequence).payload;
    expect(t.h.root.refuseInput(inputId, headType, t.now)).toBe(true);
    t.h.root.checkpoint.boundaries.refused(item, null);
  }

  const second = (t: World) => { t.advance(1_000); t.h.root.tick(t.now); }; // 断った後の公開は、次の 1 秒の tick まで待って読む

  const WIRE = { "U-T": "tsunami", "U-V": "volcano", "U-Q": "earthquake", "U-N": "nankai", "U-W": "weatherCurrent", "U-L": "landslide", "U-R": "flood",
    "U-B": "briefing", "U-M": "localBulletins", "U-Y": "typhoon" } as const;
  // [分野, 断る電文, 比べる相手（地震と気象警報だけは、同じ処理に別の分野が無い）]
  it.each([
    ["U-T", "VTSE41", "U-V"], ["U-V", "VFVO50", "U-T"], ["U-Q", "VXSE53", "U-T"], ["U-N", "VYSE50", "U-T"], ["U-W", "VPWW57", "U-L"],
    ["U-L", "VPWW56", "U-R"], ["U-R", "VXKO50", "U-L"], ["U-B", "VPOA50", "U-L"], ["U-M", "VPHW50", "U-L"], ["U-Y", "VPTW60", "U-L"],
  ] as const)("P4-RFR-T01 acceptance / AC01・AC02・AC03: %s (%s) is unconfirmed and running by the next tick, and confirmed by the recovery", async (unit, headType, peer) => {
    const t = await world([unit, peer]), before = t.h.root.state.confirmation.units[peer];
    // 新しい画面へ最後に渡した値の、通常の側の確認と、取り直しの進み。
    const shown = (of: keyof typeof WIRE) => [t.wires.at(-1)?.current[WIRE[of]].items.find((item) => item.operation === "normal")?.confirmation.state,
      t.wires.at(-1)?.recovery.progress?.find((item) => item.unit === of)?.state];
    const resume = await hang(t, unit);
    expect([shown(unit), shown(peer)]).toEqual([["confirmed", "recovered"], ["confirmed", "recovered"]]);
    refuse(t, headType);
    second(t);
    expect([shown(unit), shown(peer)]).toEqual([["unconfirmed", "running"], ["confirmed", "recovered"]]);
    expect(t.h.root.state.confirmation.units[peer]).toBe(before);
    await resume();
    if (unit === "U-T") { // 取り直しの本文を待つ間に、もう 1 通断る。1 回目の一覧は、その報を見ていない
      let release = () => {};
      t.bodies.set("a1", () => new Promise((done) => { release = () => done(xml(tsunami(1, T0))); }));
      t.listed = (plan) => plan.map((item) => ({ unit: item.unit, kind: "listed", heads: [head("a1", E(1), T0)] }));
      await step(t, MINUTE);
      expect(t.fetched).toEqual(["a1"]);
      const again = await hang(t);
      refuse(t);
      t.bodies.set("a1", xml(tsunami(1, T0)));
      release();
      await again();
      expect([t.recoveryReplies().filter((reply) => reply.result.kind === "adopted").length, t.walks.length, t.whole(unit), ...shown(unit)]).toEqual([3, 1, "freshnessSuspect", "unconfirmed", "running"]);
    }
    await step(t, MINUTE);
    expect([t.whole(unit), ...shown(unit)]).toEqual([null, "confirmed", "recovered"]);
  });

  it("P4-RFR-T02 contractBoundary / AC01 (3), AC02 (2), AC03: which states a refusal takes the confirmation from", async () => {
    // (a) 切れる前に番号を取った津波の報が、確認の後に処理された: その津波だけが未確認。
    const a = await world(), sequence = a.next();
    a.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: a.sequence, clock: a.now });
    a.h.root.recordConnected(a.now.wallTimeMs);
    await step(a, MINUTE);
    await submit(a.h, envelope(a.h.root.state.runId, "VTSE41", `input-${sequence}`, Buffer.from(tsunami(1, T0)), a.now, sequence));
    const scopes = () => a.h.root.state.confirmation.units["U-T"].normal.scopes.map((item) => item.confirmedAt != null);
    expect([a.whole("U-T"), scopes()]).toEqual([null, [false]]);
    const back = await hang(a);
    refuse(a);
    await back();
    await a.live(tsunami(1, T0 + MINUTE));
    expect([scopes(), ...seen(a)], "(a)").toEqual([[true], "freshnessSuspect", "running"]);
    await step(a, MINUTE);
    expect(seen(a)).toEqual([null, "recovered"]);

    // (b) 確認済みのまま取り直しが取れず、やり直しを待っている時。(e) やり直しも取れなかった時。
    for (const [name, runs, state] of [["(b)", 1, "running"], ["(e)", 2, "unsatisfied"]] as const) {
      const t = await world();
      t.listed = (plan) => plan.map(({ unit }) => ({ unit, kind: "listed", heads: [head("gone", E(2), T0)] }));
      t.h.root.recoveryRefused("VTSE41"); // 受信の列があふれた時の入口。確認は外れない
      for (let run = 0; run < runs; run += 1) await step(t, MINUTE);
      expect([t.walks.length, ...seen(t)], name).toEqual([runs, null, state]);
      await hang(t);
      refuse(t);
      second(t);
      expect(seen(t), name).toEqual(["freshnessSuspect", "running"]);
    }

    // (c) 止まった処理には、戻す取り直しが無い。
    const c = await world(), confirmation = c.h.root.state.confirmation;
    c.h.root.ownerFailed("urgent", new Error("stopped"));
    refuse(c);
    expect(c.h.root.state.confirmation, "(c)").toBe(confirmation);

    // (d) 切断で外れている間は、理由も切断のまま。
    const d = await world();
    d.h.root.dispatch({ kind: "connectionLost", acceptedThroughSequence: d.sequence, clock: d.now });
    d.h.root.recordConnected(d.now.wallTimeMs);
    await hang(d);
    refuse(d);
    second(d);
    expect(seen(d), "(d)").toEqual(["disconnected", "running"]);
  });

  it("P4-RFR-T03 contractBoundary / AC04 (3): 21 refusals in a row rebuild the published value at most once", async () => {
    const t = await world();
    await hang(t);
    const projected = vi.spyOn(t.h.root as unknown as { project: (...args: unknown[]) => void }, "project");
    for (let index = 0; index < 21; index += 1) refuse(t);
    expect(projected.mock.calls.length).toBeLessThanOrEqual(1);
    projected.mockRestore();
  });
});
