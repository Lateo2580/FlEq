import { promises as fs, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClockReading, JsonValue, NotificationResult, RuntimeInput, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { DisplaySnapshot } from "../../contracts/p2-snapshot-sse.types";
import type { TsunamiUnitState } from "../../contracts/p3-tsunami-unit.types";
import { hashEnvelope, serializedEnvelope, UNREADABLE_CARDS_MAX_BYTES } from "../../src/checkpoint/checkpoint";
import { buildCapacityExceededLine, buildTsunamiPaint } from "../../src/display/chrome-eew/pure";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { eewUnitCodec } from "../../src/units/eew/eew-unit"; import { seismicUnitCodec } from "../../src/units/seismic/seismic-unit"; import { toTsunamiView, tsunamiUnitCodec } from "../../src/units/tsunami/tsunami-unit";
import { observation, vtse41 } from "../tsunami-unit/tsunami-fixture";
import type { NotificationAbortRequest, NotificationAttempt, NotificationDeliveryState } from "../../contracts/p2-notification-delivery.types";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { linkedRuntimeCalls, linkedUnitCodecs, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";
import type { ShutdownHooks } from "../../src/runtime/composition-root"; import { initialUnits } from "../../src/runtime/owner-runtime";
import { applyNotificationResult } from "../../src/notification-delivery/notification-delivery"; import { walkStart } from "../../src/recovery/recovery";
import { at, eewEnvelope } from "../notification-delivery/delivery-fixture";
import { envelope, harnessedRoot as ownedRoot, idleChannels, park, seeded, startHarness, submit, unitBodies } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";

// TEST-PATH (2): the publisher with its in-process owners; the probe result is dispatched after startup.
async function startProbed(h: Harness, clock: ClockReading,
  channels: Extract<RuntimeInput, { kind: "notificationProbeCompleted" }>["channels"]) {
  await startHarness(h, "t11", clock, false);
  h.root.dispatch({ kind: "notificationProbeCompleted", channels, clock });
  await h.settle();
}
const eew = (h: Harness, clock: ClockReading) => submit(h, eewEnvelope("t11", clock));

const paths: string[] = [], roots: Harness["root"][] = [], harnessedRoot = (...args: Parameters<typeof ownedRoot>) => { const h = ownedRoot(...args); roots.push(h.root); return h; };
afterEach(async () => { for (const root of roots.splice(0)) await root.diagnostics.flush(); for (const path of paths.splice(0)) await fs.rm(path, { recursive: true, force: true }); }); // 診断の sink の書き出しを待ってから消す（settle() は sink を待たず、rm と競うと ENOTEMPTY になる）

async function settings() {
  const path = await fs.mkdtemp(join(tmpdir(), "fleq-a3-t11-"));
  paths.push(path);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"),
    legacyStateDirectory: join(path, "legacy"), diagnosticDirectory: join(path, "diagnostics") } as const;
}

function adapter() {
  const attempts: NotificationAttempt[] = [];
  const aborts: { request: NotificationAbortRequest; stopBy: number }[] = [];
  const complete = new Map<string, (result: NotificationResult) => void>();
  return { attempts, aborts, complete,
    run: (attempt: NotificationAttempt) => {
      attempts.push(attempt);
      return new Promise<NotificationResult>((resolve) => { complete.set(attempt.attemptId, resolve); });
    },
    abort: async (request: NotificationAbortRequest, stopBy: number, clock: () => ClockReading) => {
      aborts.push({ request, stopBy });
      const attempt = attempts.find((item) => item.attemptId === request.attemptId)!;
      complete.get(request.attemptId)!({ kind: request.cause === "timeout" ? "timeout" : "aborted",
        ...(request.cause === "timeout" ? {} : { reason: request.cause }), stopped: true,
        attemptId: request.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() } as NotificationResult);
      return { attemptId: request.attemptId, stopped: true, completedAt: clock() };
    } };
}

it("P2-A3-T11 acceptance / AC11: a dirty owner reservation dispatches without the checkpoint acknowledgement after the 1 s wait and adopts one run result", async () => {
  const fake = adapter();
  let now = at(0);
  // The save's write never completes here: the reservation and its result proceed while the save is in flight.
  const files = nodeCheckpointFileSystem();
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
    checkpointFileSystem: { ...files, open: () => park(new Promise(() => {})) } });
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  // P3-NL-AC07 (3): ack の返らない保存は待たず、U-E は待ち始めから 1,000 ms（DLV-01）で adapter を呼ぶ。
  expect(fake.attempts).toHaveLength(0);
  now = at(1_000);
  h.root.tick(now);
  await h.settle();
  expect(fake.attempts).toHaveLength(1);
  expect(h.root.state.mirror["U-E"].persistence).toMatchObject({ kind: "pending", savedGeneration: 0 });
  void h.root.driveCheckpoint();
  await h.settle();
  expect(h.root.checkpoint.grantOf("U-E")).not.toBeNull();
  expect(h.root.state.mirror["U-E"].persistence.savedGeneration).toBe(0);
  const attempt = fake.attempts[0];
  now = at(1_001);
  fake.complete.get(attempt.attemptId)!({ kind: "delivered", attemptId: attempt.attemptId,
    intentId: attempt.intentId, channel: attempt.channel, completedAt: now });
  await h.settle();
  // P3-NL-AC05: delivered の intent は intents から外れ、結果は EventID の印に残る。
  expect([h.unit("U-E").intents.some((item) => item.id === attempt.intentId), h.unit("U-E").notices[0].deliveryEvidence]).toEqual([false, "unknown"]);
  expect(h.root.state.mirror["U-E"].persistence.savedGeneration).toBe(0);
  await h.root.diagnostics.flush();
});

it("P2-A3-T11 contractBoundary / AC11: timeout and shutdown forward A1 causes and stop deadlines; only run settles terminal", async () => {
  const fake = adapter();
  const abort = fake.abort;
  fake.abort = async (...args) => { await abort(...args); throw new Error("abort observation rejected"); };
  let now = at(0);
  const apply = vi.fn((state: NotificationDeliveryState, result: NotificationResult, clock: ClockReading) =>
    applyNotificationResult(state, result, clock));
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
    runtimeCalls: { ...linkedRuntimeCalls, applyNotificationResult: apply } });
  await startProbed(h, now, { desktop: { kind: "idle" }, sound: { kind: "idle" } });
  await eew(h, now);
  expect(fake.attempts).toHaveLength(2);
  now = at(5_000);
  h.root.tick(now);
  const desktop = h.root.state.notificationChannels.desktop;
  expect(fake.aborts.map((item) => item.request)).toEqual([{
    attemptId: fake.attempts.find((item) => item.channel === "desktop")!.attemptId, cause: "timeout" }]);
  expect(fake.aborts[0].stopBy).toBe(desktop.kind === "stopping" ? desktop.stopByMonotonicMs : NaN);
  await h.settle();
  const before = h.root.state.mirror["U-E"].persistence.currentGeneration;
  const summary = await h.root.shutdownRuntime(0, now);
  expect(fake.aborts[1]?.request.cause).toBe("shutdown");
  expect(fake.aborts[1]?.stopBy).toBeLessThanOrEqual(6_000);
  expect(h.root.state.shutdown.stageResults.sideEffectFinalization?.pending.notificationAttempts).toBe(0);
  expect(summary.reasons).not.toContain("sideEffectFinalization:unconfirmedNotifications");
  expect(h.root.state.mirror["U-E"].persistence.currentGeneration).toBeGreaterThanOrEqual(before);
  // Only the run settles a terminal: each attempt's result reaches A7 once.
  for (const attempt of fake.attempts)
    expect(apply.mock.calls.filter(([, result]) => result.attemptId === attempt.attemptId)).toHaveLength(1);
});

it("P2-A3-T11 contractBoundary / AC11: a failed batch hook still waits for notification until the stage deadline", async () => {
  let now = at(0);
  let finish!: (result: NotificationResult) => void;
  const fake = { run: () => new Promise<NotificationResult>((resolve) => { finish = resolve; }),
    abort: async () => ({ stopped: false }) };
  const finalize = vi.fn(async (_deadline: number, active: () => boolean) => {
    expect(active()).toBe(true);
    throw new Error("batch failed");
  });
  const attempts: NotificationAttempt[] = [];
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now,
    notificationAdapter: { ...fake, run: (value: NotificationAttempt) => { attempts.push(value); return fake.run(); } }, reportFailure: () => {},
    shutdownHooks: { finalizeBatchesAndSideEffects: finalize } });
  const root = h.root;
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  const attempt = attempts[0];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stopping = root.shutdownRuntime(0, now);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(root.state.shutdown.stage).toBe("sideEffectFinalization");
    expect(root.state.shutdown.stageResults.sideEffectFinalization).toBeUndefined();
    now = at(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await stopping;
    expect(root.state.shutdown.stageResults.sideEffectFinalization).toMatchObject({
      result: { kind: "failed", reason: "operationFailed" }, pending: { notificationAttempts: 1, batches: 1 },
    });
    now = at(5_001);
    finish({ kind: "aborted", reason: "shutdown", stopped: true, attemptId: attempt.attemptId,
      intentId: attempt.intentId, channel: attempt.channel, completedAt: now });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(finalize).toHaveBeenCalledTimes(1);
    await root.diagnostics.flush();
  } finally { vi.useRealTimers(); }
});

it("P2-A3-T11 regression / AC11: a notification result invariant rejects shutdown instead of completing a failed stage", async () => {
  const fake = adapter();
  fake.abort = async (request, _stopBy, clock) => ({ attemptId: request.attemptId, stopped: true, completedAt: clock() });
  const invariant = new Error("A1 result invariant");
  const now = at(0);
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now,
    notificationAdapter: fake, runtimeCalls: { ...linkedRuntimeCalls, applyNotificationResult: () => { throw invariant; } },
    shutdownHooks: { finalizeBatchesAndSideEffects: async () => {
      const attempt = fake.attempts[0];
      fake.complete.get(attempt.attemptId)!({ kind: "aborted", reason: "shutdown", stopped: true,
        attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: now });
      return { batches: 0, notificationAttempts: 0 };
    } } });
  const root = h.root;
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  await expect(root.shutdownRuntime(0, now)).rejects.toBe(invariant);
  expect(root.state.shutdown.stage).toBe("sideEffectFinalization");
  expect(root.state.shutdown.stageResults.sideEffectFinalization).toBeUndefined();
  expect(root.state.notificationChannels.sound.kind).toBe("stopping");
  await root.diagnostics.flush();
});

it("P2-A3-T11 regression / AC11: a resolved but unconfirmed stop remains an isolated shutdown attempt", async () => {
  const fake = adapter();
  fake.abort = async (request, _stopBy, clock) => {
    const attempt = fake.attempts[0];
    fake.complete.get(request.attemptId)!({ kind: "aborted", reason: "shutdown", stopped: false,
      attemptId: request.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() });
    return { attemptId: request.attemptId, stopped: false, completedAt: clock() };
  };
  const now = at(0);
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
  const root = h.root;
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  const summary = await root.shutdownRuntime(0, now);
  expect(root.state.notificationChannels.sound.kind).toBe("isolated");
  expect(root.state.shutdown.stageResults.sideEffectFinalization?.pending.notificationAttempts).toBe(1);
  expect(summary.code).toBe(4);
  expect(summary.reasons).toContain("sideEffectFinalization:unconfirmedNotifications");
});

it("P2-A3-T11 regression / AC11: a rejected run returns one adapterError terminal without unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const now = at(0);
    const attempts: NotificationAttempt[] = [];
    const apply = vi.fn((state: NotificationDeliveryState, result: NotificationResult, clock: ClockReading) =>
      applyNotificationResult(state, result, clock));
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now,
      runtimeCalls: { ...linkedRuntimeCalls, applyNotificationResult: apply },
      notificationAdapter: { run: async (value: NotificationAttempt) => { attempts.push(value); throw new Error("run rejected"); },
        abort: async () => {} } });
    const root = h.root;
    await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
    await eew(h, now);
    await h.settle();
    const attempt = attempts[0];
    expect(apply.mock.calls.map(([, result]) => result))
      .toEqual([{ kind: "failed", reason: "adapterError", attemptId: attempt.attemptId,
        intentId: attempt.intentId, channel: "sound", completedAt: now }]);
    expect(root.state.notificationChannels.sound.kind).toBe("idle");
    expect(h.unit("U-E").intents.find((item) => item.id === attempt.intentId))
      .toMatchObject({ attempts: 1, nextAttemptAt: now.wallTimeMs + 1_000, disposition: "pending" });
    await root.shutdownRuntime(0, now);
    expect(root.state.shutdown.stageResults.sideEffectFinalization?.pending.notificationAttempts).toBe(0);
    expect(unhandled).toEqual([]);
    await root.diagnostics.flush();
  } finally { process.off("unhandledRejection", onUnhandled); }
});

it("P2-A3-T11 regression / AC11: a terminal result at TTL does not re-abort its settled run", async () => {
  const fake = adapter();
  let now = at(0);
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  const attempt = fake.attempts[0];
  now = at(attempt.expiresAt - at(0).wallTimeMs);
  fake.complete.get(attempt.attemptId)!({ kind: "delivered", attemptId: attempt.attemptId,
    intentId: attempt.intentId, channel: attempt.channel, completedAt: now });
  await h.settle();
  expect(fake.aborts).toEqual([]);
  expect(h.unit("U-E").intents).toEqual([]);
  await h.root.diagnostics.flush();
});

it("P2-A3-T11 contractBoundary / R34: unavailable desktop is skipped from first selection, expires at original TTL, and four reasons survive restart", async () => {
  const config = await settings();
  const fake = adapter();
  let now = at(0);
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
  const root = h.root;
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" },
    sound: { kind: "unavailable", reason: "backendMissing" } });
  await root.diagnostics.flush();
  expect((await root.readDiagnostics({ limit: 100 })).records.filter((item) => item.reason === "notificationAttemptFailed"))
    .toMatchObject([{ level: "WARN", component: "notification-delivery", count: 2 }]);
  await eew(h, now);
  expect(fake.attempts).toEqual([]);
  const expiresAt = h.unit("U-E").intents[0].expiresAt;
  now = at(expiresAt - at(0).wallTimeMs);
  root.tick(now);
  await h.settle();
  expect(fake.attempts).toEqual([]);
  expect(h.unit("U-E").intents.every((item) => item.disposition === "expired")).toBe(true);
  expect(root.state.notificationDeadlines.desktop).toEqual({});
  for (const reason of ["notificationCapacityEvicted", "notificationAdapterIsolated"] as const)
    root.enqueueDiagnostic({ timestamp: now.wallTimeMs, runId: "t11", level: "WARN", component: "notification-delivery", reason });
  await root.diagnostics.flush();
  const restarted = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter() });
  const read = await restarted.root.readDiagnostics({ limit: 100 });
  expect(new Set(read.records.map((item) => item.reason))).toEqual(new Set([
    "notificationAttemptFailed", "notificationExpired", "notificationCapacityEvicted", "notificationAdapterIsolated",
  ]));
  expect(read.records.filter((item) => item.reason === "notificationAttemptFailed")).toHaveLength(1);
});

// ---- P3-CURRENCY-COVERAGE-001（C1）AC08: owner の受信から確認状態・snapshot・chrome-eew の pure 関数・A7 の候補まで（TEST-PATH (2)） ----

const CC_RUN = "cc";
let ccSequence = 0;
const ccRaw = (minute: number) => `2099-01-01T09:${String(minute).padStart(2, "0")}:00+09:00`;
const ccStart: ClockReading = { wallTimeMs: Date.parse(ccRaw(0)), monotonicMs: 0 };
type Channels = Extract<RuntimeInput, { kind: "notificationProbeCompleted" }>["channels"];
const unavailable = { kind: "unavailable", reason: "backendMissing" } as const;

// 試験の中で組む VTSE41（tsunami-fixture の合成、区域コード 100 から count 区域）。
function forecastEnvelope(clock: ClockReading, eventId: string, minute: number, kind: string, count = 1) {
  const areas = Array.from({ length: count }, (_, index) => ({ code: String(100 + index), name: `区域${index}`, kind }));
  return envelope(CC_RUN, "VTSE41", `cc-${++ccSequence}`, Buffer.from(vtse41({ eventId, at: ccRaw(minute), areas })), clock, 1_000 + ccSequence);
}
function ccEnvelope(clock: ClockReading, headType: string, xml: string) {
  return envelope(CC_RUN, headType, `cc-${++ccSequence}`, Buffer.from(xml), clock, 1_000 + ccSequence);
}
// 世代を 4 MiB − slack にする終端記録を足す（記録の見え方は変えないので A8 の差分と食い違わない）。
function crowdTsunami(state: TsunamiUnitState, slack: number): TsunamiUnitState {
  const size = (value: TsunamiUnitState) => serializedEnvelope({ schemaVersion: "p3-tsunami-unit-v9", unit: "U-T", generation: 0, capturedAt: 0,
    payload: tsunamiUnitCodec.encode(value) as JsonValue, sha256: "0".repeat(64) }).byteLength + 62 + UNREADABLE_CARDS_MAX_BYTES
    + value.intents.reduce((sum, item) => sum + deliveryGrowth(item), 0);
  // 詰め物は別の EventID の normal の active な予報（退去の候補にならない）。P3-NL-AC05 で終端記録は無くなり、器は印の分だけ 4 MiB より大きい。
  const { notice: _notice, ...template } = state.forecasts[0];
  const subject = "normal/VTSE41/20990101009999";
  const pad = (name: string): TsunamiUnitState => ({ ...state, forecasts: [...state.forecasts, { ...template, subject, eventId: "20990101009999",
    source: { ...template.source, subject }, areas: template.areas.map((area) => ({ ...area, name: area.name + name })) }] });
  const limit = tsunamiUnitCodec.maxEnvelopeBytes! - 196_608; // 津波情報から受けた到達の字の分は、受理の上限に入らない（P4-TSW-RES-03）
  const crowded = pad("x".repeat(limit - slack - size(pad(""))));
  expect(size(crowded)).toBe(limit - slack);
  return crowded;
}
async function ccRuntime(channels: Channels, start: ClockReading, config?: Awaited<ReturnType<typeof settings>>) {
  const fake = adapter();
  const seeds = seeded();
  const published: DisplaySnapshot[] = [];
  const directory = config ?? await settings();
  let now = start;
  const h = harnessedRoot(directory, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
    runtimeCalls: { ...linkedRuntimeCalls, units: seeds.units }, display: { publish: (snapshot) => { published.push(snapshot); } } });
  await startHarness(h, CC_RUN, now, false);
  h.root.dispatch({ kind: "notificationProbeCompleted", channels, clock: now });
  await h.settle();
  return { h, fake, seeds, published, config: directory, get now() { return now; }, set(time: ClockReading) { now = time; },
    crowd: (slack = 5_000) => seeds.tsunami(h, crowdTsunami(h.unit("U-T"), slack), null, now) };
}
const pendingOf = (state: TsunamiUnitState, subject: string, channel: "desktop" | "sound") =>
  state.intents.find((item) => item.subject === subject && item.channel === channel && item.disposition === "pending")!;
const lastTsunami = (published: readonly DisplaySnapshot[]) => published.at(-1)!.current.tsunami;

it("P3-CC-T01 regression / AC01・AC08(1): an observation refused by the station limit leaves its event's VTSE41 shown and sounding", async () => {
  const quake = "20110311144640";
  const r = await ccRuntime({ desktop: unavailable, sound: { kind: "idle" } }, { wallTimeMs: Date.parse("2011-03-11T15:00:00+09:00"), monotonicMs: 0 });
  // 別の event の観測 4 本（各 255 点、XML の要素数の上限の内）で VTSE51 の station を 1,020 点にし、この event の先の観測（1 点）を採る。
  // 続報（同じ event の合成、観測点 2,053 点）で 3,072 点を越える。点は断られる続報の側に寄せ、state を 1,021 点に保って津波の分野を full のまま見る。normal の active は退去の候補にならない。
  for (let filler = 0; filler < 4; filler++)
    await submit(r.h, ccEnvelope(r.now, "VTSE51", observation({ eventId: `2011031100000${filler + 1}`, at: "2011-03-11T14:50:00+09:00",
      serial: 1, stations: Array.from({ length: 255 }, (_, index) => ({ code: String(30_000 + filler * 255 + index) })) })));
  expect(r.h.unit("U-T").observations.reduce((sum, item) => sum + item.stations.length, 0)).toBe(1_020);
  await submit(r.h, ccEnvelope(r.now, "VTSE51", observation({ eventId: quake, at: "2011-03-11T14:55:00+09:00", serial: 2, stations: [{ code: "21001" }] })));
  const observed = `normal/tsunamiObservation:VTSE51/${quake}`;
  const before = r.h.unit("U-T").observations.find((item) => item.subject === observed)!;
  await submit(r.h, ccEnvelope(r.now, "VTSE51", observation({ eventId: quake, at: "2011-03-11T15:10:00+09:00", serial: 3, stations: Array.from({ length: 2_053 }, (_, index) => ({ code: String(21_001 + index) })) })));
  expect(r.h.unit("U-T").observations.find((item) => item.subject === observed)).toBe(before);
  expect(before).not.toHaveProperty("unavailable");
  expect(r.h.root.state.confirmation.units["U-T"].normal.whole).toBe("capacityExceeded");
  expect([pendingOf(r.h.unit("U-T"), observed, "desktop").payload.title, pendingOf(r.h.unit("U-T"), observed, "sound").payload.title])
    .toEqual(["【14:55 発表・遅れて通知】津波観測に関する情報", "津波観測に関する情報"]);
  // 同じ event の大津波警報は view・A8・chrome-eew に出て、その critical の音は A7 の緊急群で選ばれる。
  await submit(r.h, ccEnvelope(r.now, "VTSE41", readFileSync("test/fixtures/32-39_11_11_250206_VTSE41.xml", "utf8")));
  const tsunami = lastTsunami(r.published);
  if (tsunami.delivery !== "full") throw new Error("tsunami is not delivered in full");
  expect(tsunami.view.forecasts.map((item) => item.subject)).toEqual([`normal/VTSE41/${quake}`]);
  expect(tsunami.items[0]).toMatchObject({ activeCount: 1, highestSeverity: "specialWarning", unconfirmed: { capacityExceeded: 1 } });
  const paint = buildTsunamiPaint(tsunami.view.forecasts);
  expect([paint.cards[0]?.className, paint.segments.length > 0]).toEqual(["tsu-major", true]);
  expect(buildCapacityExceededLine(tsunami.items[0])).toBe("[通常] 津波: 処理できていない報がある（容量超過）");
  const critical = pendingOf(r.h.unit("U-T"), `normal/VTSE41/${quake}`, "sound");
  expect(critical.payload.level).toBe("critical");
  expect(r.fake.attempts.filter((item) => item.intentId === critical.id).map((item) => item.priorityGroup)).toEqual(["normalTsunamiEmergency"]);
  await r.h.root.diagnostics.flush();
});

it("P3-CC-T02 acceptance / AC02・AC06・AC08(2): a new EEW for a full family leaves every card and pending and shows the EEW line", async () => {
  const report = Date.parse("2024-04-17T23:14:59+09:00");
  const r = await ccRuntime({ desktop: unavailable, sound: unavailable }, { wallTimeMs: report, monotonicMs: 0 });
  const xml = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
  const eew = (eventId: string) => ccEnvelope(r.now, "VXSE43", xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`));
  // EEW は mailbox の予約の枠（8 件）を使うので 8 件ずつ入れる。
  for (let from = 0; from < 512; from += 8)
    await submit(r.h, ...Array.from({ length: 8 }, (_, index) => eew(String(from + index + 1).padStart(14, "0"))));
  const before = r.h.unit("U-E");
  expect(before.current).toHaveLength(512);
  await submit(r.h, eew("00000000009999"));
  expect([r.h.unit("U-E").current, r.h.unit("U-E").intents]).toEqual([before.current, before.intents]);
  expect(r.h.root.state.confirmation.units["U-E"].normal.whole).toBe("capacityExceeded");
  const item = r.published.at(-1)!.current.eew.items[0];
  expect(item).toMatchObject({ activeCount: 512, unconfirmed: { capacityExceeded: 1 } });
  expect(buildCapacityExceededLine(item)).toBe("[通常] 緊急地震速報: 処理できていない報がある（容量超過）");
  await r.h.root.diagnostics.flush();
}, 120_000);

// owner へ送った入力の後に、main が今の mirror から予約を選ぶ（入力も予約もまだ owner へ渡していない）。
async function reserveBehind(r: Awaited<ReturnType<typeof ccRuntime>>, input: ReturnType<typeof forecastEnvelope>, running: NotificationAttempt,
  intentId: string) {
  r.h.pause();
  expect(r.h.root.mailbox.enqueue(input).kind).toBe("accepted");
  r.h.root.pump();
  r.fake.complete.get(running.attemptId)!({ kind: "delivered", attemptId: running.attemptId, intentId: running.intentId,
    channel: running.channel, completedAt: r.now });
  await new Promise((done) => setImmediate(done));
  const sentInput = r.h.sent.findIndex((item) => item.request.kind === "input" && item.request.envelope.messageId === input.messageId);
  const reservation = r.h.sent.findIndex((item) => item.request.kind === "intentUpdate"
    && item.request.updates.some((update) => update.id === intentId));
  expect([sentInput >= 0, reservation > sentInput]).toEqual([true, true]);
  await r.h.settle();
}

it("P3-CC-T06 acceptance / AC04(4)・AC08(3): a reservation chosen before the rewrite starts with the chosen text, one chosen after carries the time", async () => {
  const r = await ccRuntime({ desktop: { kind: "idle" }, sound: unavailable }, ccStart);
  const [b, c] = ["normal/VTSE41/20990101000002", "normal/VTSE41/20990101000003"];
  // A（大津波警報）の desktop の試行が走る間、B と C（津波注意報）の desktop は待つ。
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "52"));
  await submit(r.h, forecastEnvelope(r.now, "20990101000002", 1, "62"));
  await submit(r.h, forecastEnvelope(r.now, "20990101000003", 2, "62"));
  const running = r.fake.attempts.find((item) => item.channel === "desktop")!;
  const before = { b: pendingOf(r.h.unit("U-T"), b, "desktop"), c: pendingOf(r.h.unit("U-T"), c, "desktop") };
  await r.crowd();
  // C の続報（300 区域、段階は normal）は先に容量で入らず、C の desktop は時刻付きになる。
  await submit(r.h, forecastEnvelope(r.now, "20990101000003", 4, "62", 300));
  expect(pendingOf(r.h.unit("U-T"), c, "desktop").payload.title).toBe(`【09:02 発表・遅れて通知】${before.c.payload.title}`);
  // B の続報が owner へ向かった後に A の試行が終わり、main は B を元の文面で選ぶ。owner は書き換えの後に予約を採り、試行は選んだ時の
  // 文面・同じ id・元の期限で始まる。
  await reserveBehind(r, forecastEnvelope(r.now, "20990101000002", 3, "62", 300), running, before.b.id);
  const chosen = r.fake.attempts.at(-1)!;
  expect([chosen.intentId, chosen.expiresAt, chosen.payload.title]).toEqual([before.b.id, before.b.expiresAt, before.b.payload.title]);
  expect(pendingOf(r.h.unit("U-T"), b, "desktop")).toMatchObject({ id: before.b.id, attempts: 1, expiresAt: before.b.expiresAt,
    payload: { title: `【09:01 発表・遅れて通知】${before.b.payload.title}` } });
  // 書き換えの後に選ばれる C は時刻付きの文面で始まる。
  r.fake.complete.get(chosen.attemptId)!({ kind: "delivered", attemptId: chosen.attemptId, intentId: chosen.intentId,
    channel: "desktop", completedAt: r.now });
  await r.h.settle();
  const next = r.fake.attempts.at(-1)!;
  expect([next.intentId, next.expiresAt, next.payload.title]).toEqual([before.c.id, before.c.expiresAt, `【09:02 発表・遅れて通知】${before.c.payload.title}`]);
  await r.h.root.diagnostics.flush();
});

it("P3-CC-T18 acceptance / AC10(6)・AC08(12)(a): a reservation of the light failure notice reaching the owner after its promotion starts no attempt", async () => {
  const r = await ccRuntime({ desktop: unavailable, sound: { kind: "idle" } }, ccStart);
  // A（津波警報）の音が走る間に、新しい subject の津波警報が容量で入らず warning の失敗警報が待つ。
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "51"));
  const running = r.fake.attempts.find((item) => item.channel === "sound")!;
  await r.crowd();
  await submit(r.h, forecastEnvelope(r.now, "20990101000002", 1, "51", 300));
  const failSound = () => r.h.unit("U-T").intents.filter((item) => item.subject === "normal/capacityRejected" && item.channel === "sound");
  const [light] = failSound();
  expect(light.payload.level).toBe("warning");
  // 大津波警報の拒否（昇格）が owner へ向かった後に、main が軽い失敗警報を選ぶ。owner は昇格の後なので予約を採らず、旧い試行は始まらない。
  await reserveBehind(r, forecastEnvelope(r.now, "20990101000003", 2, "52", 300), running, light.id);
  // P3-NL-AC05 (1): 置き換えた軽い失敗警報は intents から外れる。
  const [heavy, ...rest] = failSound();
  expect([rest, heavy.payload.level]).toEqual([[], "critical"]);
  expect(r.fake.attempts.some((item) => item.intentId === light.id)).toBe(false);
  expect(r.fake.attempts.at(-1)).toMatchObject({ intentId: heavy.id, priorityGroup: "normalTsunamiEmergency" });
  await r.h.root.diagnostics.flush();
});

// AC08(4)(5): 印と書き換えを含む世代を保存してから（saveAfter）か、拒否の前の世代だけを保存してから再起動する。
async function restarted(saveAfter: boolean) {
  const r = await ccRuntime({ desktop: unavailable, sound: unavailable }, ccStart);
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "51"));
  const save = async () => { await r.h.root.driveCheckpoint(); await r.h.settle(); };
  await save();
  // 拒否の前の世代 G だけを保存した窓: G+1 の保存（書込み権の付与）を止めたまま再起動する。
  if (!saveAfter) r.h.holdRequests((_place, request) => request.kind === "checkpointGrant");
  await r.crowd();
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 2, "62", 300));
  if (saveAfter) await save();
  expect(r.h.root.state.mirror["U-T"].persistence.kind).toBe(saveAfter ? "saved" : "pending");
  const original = r.h.unit("U-T");
  await r.h.root.diagnostics.flush();
  return { original, next: await ccRuntime({ desktop: unavailable, sound: unavailable }, { wallTimeMs: ccStart.wallTimeMs + 60_000, monotonicMs: 0 },
    r.config) };
}
const CC_SUBJECT = "normal/VTSE41/20990101000001";

it("P3-CC-T07 acceptance / AC05・AC08(4): after the saved rejection the mark and the stamped desktop return, confirmation starts over", async () => {
  const { original, next } = await restarted(true);
  const unit = next.h.unit("U-T");
  expect(unit.forecasts.find((item) => item.subject === CC_SUBJECT)?.unavailable).toMatchObject({ reason: "capacityExceeded",
    source: { reportDateTimeRaw: ccRaw(2) } });
  const desktop = pendingOf(original, CC_SUBJECT, "desktop");
  expect(pendingOf(unit, CC_SUBJECT, "desktop")).toMatchObject({ id: desktop.id, expiresAt: desktop.expiresAt, payload: { title: desktop.payload.title } });
  expect(desktop.payload.title.startsWith("【09:00 発表・遅れて通知】")).toBe(true);
  expect(next.h.root.state.confirmation.units["U-T"].normal.whole).toBe("startup");
  const tsunami = lastTsunami(next.published);
  expect(tsunami.items[0].unavailable).toEqual({ capacityExceeded: 1 });
  // 詰め物（別の EventID の予報の区域名で器を埋める）で A8 の全文の配信は上限を越えるので、view は unit から作る。
  expect(toTsunamiView(unit).forecasts.find((item) => item.subject === CC_SUBJECT)?.unavailable).toMatchObject({ reason: "capacityExceeded" });
  // 拒否の前の世代だけを保存していたなら、印も書き換えも戻らない。
  const earlier = (await restarted(false)).next.h.unit("U-T");
  expect(earlier.forecasts.find((item) => item.subject === CC_SUBJECT)).not.toHaveProperty("unavailable");
  expect(pendingOf(earlier, CC_SUBJECT, "desktop").payload.title.startsWith("【")).toBe(false);
});

it("P3-CC-T08 acceptance / AC03・AC08(5): right after the restart a newer report of the subject clears the mark and notifies", async () => {
  const { next } = await restarted(true);
  await submit(next.h, forecastEnvelope(next.now, "20990101000001", 4, "51"));
  const unit = next.h.unit("U-T");
  expect(unit.forecasts.find((item) => item.subject === CC_SUBJECT)).not.toHaveProperty("unavailable");
  expect(unit.intents.filter((item) => item.subject === CC_SUBJECT && item.source.reportDateTimeRaw === ccRaw(4)).map((item) => item.channel))
    .toEqual(["desktop", "sound"]);
  expect(lastTsunami(next.published).items[0].unavailable).toEqual({});
  await next.h.root.diagnostics.flush();
});

it("P3-CC-T12 acceptance / AC04・AC08(6): an undelivered warning keeps its stamped desktop and its sound while the forecast shows last-confirmed", async () => {
  const r = await ccRuntime({ desktop: unavailable, sound: unavailable }, ccStart);
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "51"));
  const issued = { desktop: pendingOf(r.h.unit("U-T"), CC_SUBJECT, "desktop"), sound: pendingOf(r.h.unit("U-T"), CC_SUBJECT, "sound") };
  await r.crowd();
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 3, "51", 300));
  expect(pendingOf(r.h.unit("U-T"), CC_SUBJECT, "desktop")).toMatchObject({ id: issued.desktop.id, expiresAt: issued.desktop.expiresAt,
    payload: { level: "warning", title: `【09:00 発表・遅れて通知】${issued.desktop.payload.title}` } });
  expect(pendingOf(r.h.unit("U-T"), CC_SUBJECT, "sound")).toBe(issued.sound);
  const tsunami = lastTsunami(r.published);
  if (tsunami.delivery !== "full") throw new Error("tsunami is not delivered in full");
  expect(buildTsunamiPaint(tsunami.view.forecasts).cards[0]).toMatchObject({ head: expect.stringMatching(/^最終確認：/),
    unavailableLine: "09:03 の情報を処理できていません" });
  await r.h.root.diagnostics.flush();
});

it("P3-CC-T15 contractBoundary / AC04(2)・AC08(10): a stamped desktop keeps its id and monotonic deadline when the wall clock steps back", async () => {
  const r = await ccRuntime({ desktop: { kind: "idle" }, sound: unavailable }, ccStart);
  const b = "normal/VTSE41/20990101000002";
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "52"));
  await submit(r.h, forecastEnvelope(r.now, "20990101000002", 1, "62"));
  const waiting = { desktop: pendingOf(r.h.unit("U-T"), b, "desktop"), sound: pendingOf(r.h.unit("U-T"), b, "sound") };
  const key = JSON.stringify(["U-T", waiting.desktop.id]);
  const deadline = r.h.root.state.notificationDeadlines.desktop[key]!;
  await r.crowd();
  await submit(r.h, forecastEnvelope(r.now, "20990101000002", 3, "62", 300));
  expect(pendingOf(r.h.unit("U-T"), b, "desktop")).toMatchObject({ id: waiting.desktop.id, expiresAt: waiting.desktop.expiresAt,
    payload: { title: `【09:01 発表・遅れて通知】${waiting.desktop.payload.title}` } });
  expect(pendingOf(r.h.unit("U-T"), b, "sound")).toBe(waiting.sound);
  expect(r.h.root.state.notificationDeadlines.desktop[key]).toEqual(deadline);
  r.set({ wallTimeMs: r.now.wallTimeMs - 30_000, monotonicMs: deadline.expiresAtMonotonicMs });
  r.h.root.tick(r.now);
  await r.h.settle();
  // P3-NL-AC05 (1): 期限切れの intent は intents から外れる。
  expect(r.h.unit("U-T").intents.some((item) => item.id === waiting.desktop.id)).toBe(false);
  expect(r.h.root.state.notificationDeadlines.desktop[key]).toBeUndefined();
  await r.h.root.diagnostics.flush();
});

it("P3-CC-T16 acceptance / AC10・AC08(11): a refused upgrade to a major warning sounds a critical failure notice without superseding the subject", async () => {
  const r = await ccRuntime({ desktop: unavailable, sound: { kind: "idle" } }, ccStart);
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 0, "51"));
  const issued = pendingOf(r.h.unit("U-T"), CC_SUBJECT, "desktop");
  const running = r.fake.attempts.find((item) => item.channel === "sound")!;
  await r.crowd();
  await submit(r.h, forecastEnvelope(r.now, "20990101000001", 3, "52", 300));
  const notices = r.h.unit("U-T").intents.filter((item) => item.subject === "normal/capacityRejected");
  expect(notices.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([
    ["desktop", "critical", "【処理できず】大津波警報（09:03 発表）"], ["sound", "critical", "【処理できず】大津波警報（09:03 発表）"]]);
  expect(pendingOf(r.h.unit("U-T"), CC_SUBJECT, "desktop")).toMatchObject({ id: issued.id, disposition: "pending" });
  // 走っている同じ群の音が終わると、次は失敗警報の音が緊急群で選ばれる。
  r.fake.complete.get(running.attemptId)!({ kind: "delivered", attemptId: running.attemptId, intentId: running.intentId,
    channel: "sound", completedAt: r.now });
  await r.h.settle();
  expect(r.fake.attempts.at(-1)).toMatchObject({ intentId: notices[1].id, priorityGroup: "normalTsunamiEmergency" });
  // 津波注意報以下の拒否は失敗警報を足さない。
  await submit(r.h, forecastEnvelope(r.now, "20990101000009", 4, "62", 300));
  expect(r.h.unit("U-T").intents.filter((item) => item.subject === "normal/capacityRejected").map((item) => [item.id, item.payload.level]))
    .toEqual(notices.map((item) => [item.id, item.payload.level]));
  await r.h.root.diagnostics.flush();
});

// ---- P3-CLOCK-CHECK-001（K9）T02 contractBoundary / AC02・AC03: 復元した通知の保留（publisher の境界、TEST-PATH (2)）。実 owner を
// 通した保存→復元の受入は K10 との結合受入（P3-CK-AC08 の(6)）。 ----

const K9_AT = Date.parse("2026-01-01T12:00:31+09:00");
const k9At = (ms: number): ClockReading => ({ wallTimeMs: K9_AT + ms, monotonicMs: ms });
const vxse45Final = readFileSync("test/fixtures/77_01_30_260101_VXSE45_FINAL.xml");

// 前回の起動: 両 channel が使えないまま 77_01_30 の EEW を受け、desktop と sound の pending（15 秒）を保存する。
async function savedEewPending() {
  const config = await settings();
  const now = k9At(0);
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter() });
  await startProbed(h, now, { desktop: unavailable, sound: unavailable });
  await submit(h, envelope("t11", "VXSE45", "k9-final", vxse45Final, now));
  await h.root.driveCheckpoint();
  await h.settle();
  expect(h.unit("U-E").intents.map((item) => [item.channel, item.disposition])).toEqual([["desktop", "pending"], ["sound", "pending"]]);
  await h.root.diagnostics.flush();
  return config;
}

// 次の起動: basis が null なら wallBasis を渡さない構成。probe の結果を渡すまでは選択しない（startHarness の probe なし）。
async function restoredEew(config: Awaited<ReturnType<typeof settings>>, start: ClockReading, basis: { value: WallBasis } | null,
  shutdownHooks?: ShutdownHooks) {
  const fake = adapter();
  let now = start;
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, shutdownHooks,
    ...(basis == null ? {} : { wallBasis: () => basis.value, contentBasis: () => basis.value }) });
  await startHarness(h, "k9", now, false);
  expect(h.root.state.mirror["U-E"].pendingIntents).toHaveLength(2);
  const probe = async (clock = now) => { h.root.dispatch({ kind: "notificationProbeCompleted", channels: idleChannels, clock }); await h.settle(); };
  const tick = async (clock: ClockReading) => { now = clock; h.root.tick(clock); await h.settle(); };
  const lines = async () => { await h.root.diagnostics.flush();
    return (await h.root.readDiagnostics({ limit: 100 })).records.filter((item) => item.reason === "notificationExpiredClockUnverified"); };
  return { h, fake, probe, tick, lines, set: (clock: ClockReading) => { now = clock; }, restored: h.root.state.mirror["U-E"].pendingIntents, restoredIds: h.root.state.mirror["U-E"].pendingIntents.map((item) => item.id) };
}
const rows = (h: Harness) => Object.keys(h.root.state.notificationDeadlines.desktop).length + Object.keys(h.root.state.notificationDeadlines.sound).length;

describe("P3-CK-T02 contractBoundary / AC02・AC03: the publisher holds a restored notification until the host has checked its clock", () => {
  it("(a)(e) while awaiting nothing is tried, rowed or reclaimed, even past expiresAt; verified at the right wall rows and tries it", async () => {
    const basis = { value: "awaiting" as WallBasis };
    // (a) 復元の時計の wall が 1 時間遅れている。
    const r = await restoredEew(await savedEewPending(), { wallTimeMs: K9_AT - 3_600_000, monotonicMs: 0 }, basis);
    await r.probe();
    expect([r.fake.attempts.length, rows(r.h)]).toEqual([0, 0]);
    // (e) 評価の wall が expiresAt（受けてから 15 秒）より後でも、awaiting の間は失効させない。
    await r.probe(k9At(20_000));
    await r.tick({ wallTimeMs: K9_AT - 3_600_000, monotonicMs: 1_000 });
    expect(r.h.sent.some((item) => item.request.kind === "intentUpdate" && item.request.updates.some((update) => update.disposition === "expired"))).toBe(false);
    expect([r.fake.attempts.length, rows(r.h), r.h.root.state.mirror["U-E"].pendingIntents.length]).toEqual([0, 0, 2]);
    basis.value = "verified";
    await r.tick(k9At(2_000));
    expect(r.fake.attempts.map((item) => item.intentId).sort()).toEqual([...r.restoredIds].sort());
    expect(rows(r.h)).toBe(2);
    await r.h.root.diagnostics.flush();
  });

  it("(b) an unverified evaluation expires both without a try, one INFO with count 2; verified later leaves them expired", async () => {
    const basis = { value: "awaiting" as WallBasis };
    const r = await restoredEew(await savedEewPending(), k9At(1_000), basis);
    basis.value = "unverified";
    await r.probe();
    expect(await r.lines()).toMatchObject([{ level: "INFO", component: "runtime", unit: "U-E", count: 2 }]);
    // P3-NL-T04 (e)・P3-NL-AC06 (1): reclaimExpired の失効の更新は、診断と同じ理由を lossReason に持つ。
    expect(r.h.sent.flatMap((item) => item.request.kind === "intentUpdate" ? item.request.updates : []).map((update) => update.lossReason))
      .toEqual(["notificationExpiredClockUnverified", "notificationExpiredClockUnverified"]);
    basis.value = "verified";
    await r.tick(k9At(2_000));
    expect([r.fake.attempts.length, r.h.root.state.mirror["U-E"].pendingIntents.length]).toEqual([0, 0]);
  });

  it("(c) back to awaiting before the reservation's answer: no try then, and none at the next evaluation", async () => {
    const basis = { value: "verified" as WallBasis };
    const r = await restoredEew(await savedEewPending(), k9At(1_000), basis);
    const unhold = r.h.hold((_place, reply) => reply.kind === "intentUpdateDone");
    await r.probe();
    const reservations = () => r.h.sent.filter((item) => item.request.kind === "intentUpdate").length;
    expect([reservations(), r.h.held.length]).toEqual([2, 2]);
    basis.value = "awaiting";
    unhold();
    r.h.release();
    await r.h.settle();
    await r.tick(k9At(2_000));
    // P3-NL-AC06 (5)（Q-NL-PRECHECK (0)(b)）: adapter を呼ばずに捨てた予約は lastAttempt を failed に戻す更新を送る。
    const sent = r.h.sent.flatMap((item) => item.request.kind === "intentUpdate" ? item.request.updates : []);
    expect([r.fake.attempts.length, reservations(), sent.map((update) => update.lastAttempt)]).toEqual([0, 4, ["started", "started", "failed", "failed"]]);
    await r.h.root.diagnostics.flush();
  });

  it("(d) a new EEW received after the restore is tried while awaiting; the restored ones still wait", async () => {
    const r = await restoredEew(await savedEewPending(), k9At(1_000), { value: "awaiting" });
    await r.probe();
    await submit(r.h, eewEnvelope(r.h.root.state.runId, k9At(1_000), "A"));
    expect(r.fake.attempts).toHaveLength(2);
    expect(r.fake.attempts.some((item) => r.restoredIds.includes(item.intentId))).toBe(false);
    await r.h.root.diagnostics.flush();
  });

  it("(f) P4-NMK-T03 acceptance / P4-NMK-AC03 (1): stopping while awaiting or with the reservation answers pending keeps the wait, and the next start tries it once verified", async () => {
    const cases: readonly [string, WallBasis, (basis: { value: WallBasis }, release: () => void) => void][] = [
      ["awaiting", "awaiting", () => {}],
      ["reservation answers pending", "verified", (basis, release) => { basis.value = "awaiting"; release(); }],
    ];
    for (const [name, initial, during] of cases) {
      const config = await savedEewPending();
      const basis = { value: initial };
      let release = () => {};
      const r = await restoredEew(config, k9At(1_000), basis, { drainMailbox: async () => { during(basis, release); } });
      const unhold = r.h.hold((_place, reply) => reply.kind === "intentUpdateDone" && initial === "verified");
      release = () => { unhold(); r.h.release(); };
      await r.probe();
      await r.h.root.shutdownRuntime(0, k9At(1_000));
      expect([name, r.fake.attempts.length, await r.lines()]).toEqual([name, 0, []]);
      // 次の起動は、保存した期限（計算し直さない）の内なら確かめた後に試し、過ぎていれば試さない。緊急地震速報は 15 秒。
      for (const [ms, tried] of [[2_000, 2], [16_000, 0]] as const) {
        const copied = await settings(), later = { value: "awaiting" as WallBasis };
        await fs.cp(config.stateDirectory, copied.stateDirectory, { recursive: true });
        const next = await restoredEew(copied, k9At(ms), later);
        await next.probe();
        const waiting = next.h.root.state.mirror["U-E"].pendingIntents.map((intent) => [intent.id, intent.expiresAt]);
        expect([name, ms, waiting, next.fake.attempts.length]).toEqual([name, ms, r.restored.map((intent) => [intent.id, intent.expiresAt]), 0]);
        later.value = "verified";
        await next.tick(k9At(ms));
        expect([name, ms, next.fake.attempts.length]).toEqual([name, ms, tried]);
        await next.h.root.diagnostics.flush();
      }
    }
  });

  it("(f) P4-NMK-T03 regression / P4-NMK-AC03 (2): a try begun while verified whose end arrives after the stop began is reconciled and not tried again", async () => {
    const config = await savedEewPending();
    const basis = { value: "verified" as WallBasis };
    let finishLate = () => {};
    const r = await restoredEew(config, k9At(1_000), basis, { finalizeBatchesAndSideEffects: async () => {
      // 停止の打ち切りへの adapter の終わりを、回収の段より後の turn に届ける。
      await new Promise((done) => setImmediate(done));
      finishLate();
      return { batches: 0, notificationAttempts: 0 };
    } });
    r.fake.abort = async (request) => ({ attemptId: request.attemptId, stopped: true, completedAt: k9At(1_000) });
    finishLate = () => { for (const attempt of r.fake.attempts) r.fake.complete.get(attempt.attemptId)!({ kind: "aborted", reason: "shutdown",
      stopped: true, attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: k9At(1_000) }); };
    await r.probe();
    expect(r.fake.attempts).toHaveLength(2);
    basis.value = "awaiting";
    await r.h.root.shutdownRuntime(0, k9At(1_000));
    // P3-NL-AC06 (2): 起動した後に止めた試行の終わりは通知したか不明で終端になり、時計の未確認での失効の行は出ない。
    expect((await r.lines()).map((line) => line.count)).toEqual([]);
    const next = harnessedRoot(config, linkedUnitCodecs, { clock: () => k9At(2_000), notificationAdapter: adapter() });
    await startHarness(next, "k9-after", k9At(2_000), false);
    expect(next.root.state.mirror["U-E"].pendingIntents).toEqual([]);
    await next.root.diagnostics.flush();
  });

  // 止める時の失効が無くなり、その返信が間に合わない場面も無くなった。段の後の遅い返信は P3-NFR-T04、段に間に合わない時に保存の権利を出さない事は P3-C3A-T13 の (3) が見る。
  it("(f) P4-NMK-T03 regression / P4-NMK-AC03 (1): the stop sends no expiry for the waiting ones, so the other units still get their final save", async () => {
    const hooks: { drain: () => Promise<void> } = { drain: async () => {} };
    const config = await savedEewPending();
    const r = await restoredEew(config, k9At(1_000), { value: "awaiting" }, { drainMailbox: () => hooks.drain() });
    await r.probe();
    // 別の健全な owner（weatherCurrent）の U-W に、停止の時点で未保存の変更を作る（その inputDone を停止の後まで留保する）。
    const unholdInput = r.h.hold((_place, reply) => reply.kind === "inputDone");
    expect(r.h.root.mailbox.enqueue(envelope(r.h.root.state.runId, unitBodies["U-W"].headType, "k9-w", unitBodies["U-W"].body, k9At(1_000), 9)).kind).toBe("accepted");
    r.h.root.pump();
    await r.h.settle();
    hooks.drain = async () => { unholdInput(); r.h.release(); await r.h.settle(); };
    const summary = await r.h.root.shutdownRuntime(0, k9At(1_000));
    expect([summary.persistence["U-W"]?.kind, r.h.sent.filter((item) => item.request.kind === "intentUpdate"), r.h.unit("U-E").intents.map((intent) => intent.id)])
      .toEqual(["saved", [], r.restoredIds]);
    await r.h.root.diagnostics.flush();
  });

  it("(g) without wallBasis the restored intents are tried at the first evaluation", async () => {
    const r = await restoredEew(await savedEewPending(), k9At(1_000), null);
    await r.probe();
    expect(r.fake.attempts.map((item) => item.intentId).sort()).toEqual([...r.restoredIds].sort());
    await r.h.root.diagnostics.flush();
  });

  it("(h) a try begun while verified is not superseded by awaiting and is delivered; the retry after a failure waits", async () => {
    const basis = { value: "verified" as WallBasis };
    const r = await restoredEew(await savedEewPending(), k9At(1_000), basis);
    await r.probe();
    expect(r.fake.attempts).toHaveLength(2);
    basis.value = "awaiting";
    await r.tick(k9At(1_500));
    const [desktop, sound] = (["desktop", "sound"] as const).map((channel) => r.fake.attempts.find((item) => item.channel === channel)!);
    r.fake.complete.get(sound.attemptId)!({ kind: "delivered", attemptId: sound.attemptId, intentId: sound.intentId, channel: "sound", completedAt: k9At(1_600) });
    // P3-NL-AC06 (2): 再試行するのは送っていないと確定した失敗（notStarted）だけ。
    r.fake.complete.get(desktop.attemptId)!({ kind: "failed", reason: "notStarted", attemptId: desktop.attemptId, intentId: desktop.intentId,
      channel: "desktop", completedAt: k9At(1_600) });
    await r.h.settle();
    await r.tick(k9At(4_000));
    expect(r.fake.aborts).toEqual([]);
    expect(r.h.unit("U-E").intents.some((item) => item.id === sound.intentId)).toBe(false);
    expect([r.fake.attempts.length, r.h.unit("U-E").intents.find((item) => item.id === desktop.intentId)?.disposition]).toEqual([2, "pending"]);
    await r.h.root.diagnostics.flush();
  });
});

// P3-NL-T04 の保存 ack の行（P3-NL-AC07）。保存の open を止める・失敗させる fake（止めた open は release で全部進む）。
function savesControl() {
  const files = nodeCheckpointFileSystem();
  let gate: Promise<void> = Promise.resolve(), open = () => {};
  const control = { mode: "ok" as "ok" | "fail" | "park",
    hold() { control.mode = "park"; gate = new Promise((resolve) => { open = resolve; }); },
    release() { control.mode = "ok"; open(); } };
  const system: CheckpointFileSystem = { ...files, open: (path) => control.mode === "fail" ? Promise.reject(new Error("disk full"))
    : control.mode === "park" ? park(gate).then(() => files.open(path)) : files.open(path) };
  return { control, system };
}
// U-Q の震源・震度情報（warning 以下の普通の通知）。期限で回収されないよう報時刻を試験の時計の近くにする。
const quake = (inputId: string, clock: ClockReading, eventId = "20240417231400", sequence = 40) => envelope("t11", "VXSE53", inputId,
  Buffer.from(Buffer.from(unitBodies["U-Q"].body).toString("utf8").replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`)
    .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:14:00+09:00</ReportDateTime>")), clock, sequence);
const delivered = (attempt: NotificationAttempt, completedAt: ClockReading): NotificationResult => ({ kind: "delivered",
  attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt });

describe("P3-NL-T04 contractBoundary / AC07: the adapter waits for the save of the generation that adopted the attempt", () => {
  it("(a) a non-urgent desktop reservation waits past 5 s for its save, and its attempt deadline counts from the call", async () => {
    const saves = savesControl();
    saves.control.hold();
    const fake = adapter();
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
    await startProbed(h, now, { desktop: { kind: "idle" }, sound: unavailable });
    await submit(h, quake("q1", now));
    expect([fake.attempts.length, h.unit("U-Q").intents.map((item) => [item.channel, item.lastAttempt])]).toEqual([0, [["desktop", "started"], ["sound", null]]]);
    now = at(5_001);
    h.root.tick(now);
    await h.settle();
    expect(fake.attempts).toHaveLength(0);
    saves.control.release();
    await h.settle();
    expect(fake.attempts.map((item) => [item.unit, item.channel, item.timeoutAtMonotonicMs])).toEqual([["U-Q", "desktop", 10_001]]);
    await h.root.diagnostics.flush();
  });

  it("(b)(d) while the save fails a non-urgent reservation is tried at once; after an ack the next one waits for its save again", async () => {
    const saves = savesControl();
    saves.control.mode = "fail";
    const fake = adapter();
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
    await startProbed(h, now, { desktop: { kind: "idle" }, sound: unavailable });
    await submit(h, quake("q1", now));
    expect([h.root.state.mirror["U-Q"].persistence.kind, fake.attempts.length]).toEqual(["failed", 1]);
    fake.complete.get(fake.attempts[0].attemptId)!(delivered(fake.attempts[0], now));
    await h.settle();
    saves.control.mode = "ok";
    now = at(2_000);
    await h.root.driveCheckpoint();
    await h.settle();
    expect(h.root.state.mirror["U-Q"].persistence.kind).toBe("saved");
    saves.control.hold();
    await submit(h, quake("q2", now, "20240417231401", 41));
    expect(fake.attempts).toHaveLength(1);
    saves.control.release();
    await h.settle();
    expect(fake.attempts).toHaveLength(2);
    await h.root.diagnostics.flush();
  });

  it("(c) without an ack an EEW reserved 10 ms after a tick starts on its own 1 s timer; a non-urgent one waits 10 s", async () => {
    const saves = savesControl();
    saves.control.hold();
    const fake = adapter();
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await startProbed(h, now, { desktop: unavailable, sound: { kind: "idle" } });
      h.root.tick(now);
      await h.settle();
      const ticks = vi.spyOn(h.root, "tick");
      now = at(10);
      await eew(h, now);
      now = at(1_009);
      vi.advanceTimersByTime(999);
      await h.settle();
      expect(fake.attempts).toHaveLength(0);
      now = at(1_010);
      vi.advanceTimersByTime(1);
      await h.settle();
      expect([fake.attempts.map((item) => [item.unit, item.channel]), ticks.mock.calls.length]).toEqual([[["U-E", "sound"]], 0]);
      fake.complete.get(fake.attempts[0].attemptId)!(delivered(fake.attempts[0], now));
      await h.settle();
      now = at(2_000);
      await submit(h, quake("q1", now));
      now = at(3_000);
      h.root.tick(now);
      await h.settle();
      expect(fake.attempts).toHaveLength(1);
      now = at(12_000);
      vi.advanceTimersByTime(10_000);
      await h.settle();
      expect(fake.attempts.map((item) => [item.unit, item.channel])).toEqual([["U-E", "sound"], ["U-Q", "sound"]]);
    } finally { vi.useRealTimers(); }
    await h.root.diagnostics.flush();
  });

  // 境界: 保存の ack が届く評価で、上位群の通知の再試行の時刻にも達したら、先に選び直して上位群を予約し、待っていた予約は adapter を呼ばずに
  // failed に戻す（鳴らしてから上位群で中断しない、P3-NL-AC07 (5)）。
  it("(e) when the ack lands as a higher group's retry falls due, the waiting reservation yields before any call", async () => {
    const saves = savesControl();
    const fake = adapter();
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
    await startProbed(h, now, { desktop: unavailable, sound: { kind: "idle" } });
    await eew(h, now);
    // EEW の音は起動しなかった（notStarted）ので 1,000 ms 後に再試行する。その間に U-Q の音を予約し、保存（U-Q の分だけ）を待たせる。
    const eewAttempt = fake.attempts[0];
    fake.complete.get(eewAttempt.attemptId)!({ kind: "failed", reason: "notStarted", attemptId: eewAttempt.attemptId, intentId: eewAttempt.intentId,
      channel: "sound", completedAt: now });
    await h.settle();
    saves.control.hold();
    await submit(h, quake("q1", now));
    const waiting = h.unit("U-Q").intents.find((item) => item.channel === "sound")!;
    expect([waiting.lastAttempt, fake.attempts.length]).toEqual(["started", 1]);
    now = at(1_000);
    saves.control.release();
    await h.settle();
    expect([fake.attempts.map((item) => [item.unit, item.channel]), fake.aborts]).toEqual([[["U-E", "sound"], ["U-E", "sound"]], []]);
    expect(h.unit("U-Q").intents.find((item) => item.id === waiting.id)?.lastAttempt).toBe("failed");
    await h.root.diagnostics.flush();
  });

  it("(f) a reservation waiting at the stop goes back to failed before the final save, even behind a busy update slot", async () => {
    const saves = savesControl();
    saves.control.hold();
    const fake = adapter();
    const config = await settings();
    let now = at(0), releaseHeld = () => {};
    const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system,
      shutdownHooks: { drainMailbox: async () => { saves.control.release(); releaseHeld(); } } });
    await startProbed(h, now, { desktop: unavailable, sound: { kind: "idle" } });
    await eew(h, now);
    now = at(1_000);
    h.root.tick(now);
    await h.settle();
    expect(fake.attempts).toHaveLength(1);
    // EEW の音の結果の更新（同じ owner・channel の更新枠）が返事待ちの間に、津波の音の予約が保存を待つ。
    const from = h.sent.length;
    const unhold = h.hold((_place, reply) => reply.kind === "intentUpdateDone" && h.sent.slice(from).some(({ request }) =>
      request.kind === "intentUpdate" && request.requestId === reply.requestId && request.updates.some((update) => update.disposition === "delivered")));
    fake.complete.get(fake.attempts[0].attemptId)!(delivered(fake.attempts[0], now));
    await h.settle();
    await submit(h, envelope("t11", unitBodies["U-T"].headType, "t1", unitBodies["U-T"].body, now, 50));
    const waiting = h.unit("U-T").intents.find((item) => item.channel === "sound")!;
    expect([waiting.lastAttempt, fake.attempts.length, h.held.length, h.root["ackTimer"] == null]).toEqual(["started", 1, 1, false]);
    releaseHeld = () => { unhold(); h.release(); };
    await h.root.shutdownRuntime(0, now);
    expect(h.root["ackTimer"]).toBeNull();
    expect(h.sent.flatMap(({ request }) => request.kind === "intentUpdate" ? request.updates : [])
      .filter((update) => update.lastAttempt === "failed").map((update) => update.id)).toEqual([waiting.id]);
    const next = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter() });
    await startHarness(next, "t11-next", now, false);
    expect(next.root.state.mirror["U-T"].pendingIntents.filter((item) => item.channel === "sound").map((item) => [item.id, item.lastAttempt]))
      .toEqual([[waiting.id, "failed"]]);
    await h.root.diagnostics.flush();
    await next.root.diagnostics.flush();
  });
});

// P4-CHECKPOINT-UNREADABLE-001 発注 2。EEW の確かめでは時刻を進めない（進めると 1 秒の上限で出たのと分けられない）。
it("P4-CKU-T08 acceptance / AC08: a unit started from unreadable slots notifies without waiting for its save; one restored beside a broken slot still waits", async () => {
  const slot = (unit: "U-E" | "U-Q", schemaVersion: string = initialUnits[unit].schemaVersion) => serializedEnvelope(hashEnvelope({ schemaVersion, unit,
    generation: 1, capturedAt: 1, inputBoundary: null,
    payload: unit === "U-E" ? eewUnitCodec.encode(initialUnits["U-E"]) : seismicUnitCodec.encode(initialUnits["U-Q"]) }));
  const start = async (slots: Readonly<Record<string, Uint8Array>>) => {
    const config = await settings(), saves = savesControl(), fake = adapter();
    await fs.mkdir(config.stateDirectory, { recursive: true });
    for (const [name, bytes] of Object.entries(slots)) await fs.writeFile(join(config.stateDirectory, name), bytes);
    saves.control.hold();
    const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => at(0), notificationAdapter: fake, checkpointFileSystem: saves.system });
    await startProbed(h, at(0), { desktop: unavailable, sound: { kind: "idle" } });
    const finish = async () => { const last = fake.attempts.at(-1)!; fake.complete.get(last.attemptId)!(delivered(last, at(0))); await h.settle(); };
    return { h, saves: saves.control, finish, units: () => fake.attempts.map((item) => item.unit) };
  };
  const broken = Buffer.from("broken");
  const r = await start({ "U-E-A.json": broken, "U-E-B.json": broken, "U-Q-A.json": broken, "U-Q-B.json": slot("U-Q") });
  expect([r.h.root.state.restoration["U-E"], r.h.root.state.restoration["U-Q"]]).toEqual([{ kind: "unavailable", reason: "noValidSlot" }, { kind: "restored" }]);
  await submit(r.h, eewEnvelope("t11", at(0), "A"));
  expect(r.units()).toEqual(["U-E"]);
  await r.finish();
  await submit(r.h, quake("q1", at(0)));
  expect([r.units(), r.h.unit("U-Q").intents.find((item) => item.channel === "sound")?.lastAttempt]).toEqual([["U-E"], "started"]);
  r.saves.release();
  await r.h.settle();
  expect([r.units(), r.h.root.state.mirror["U-E"].persistence.kind]).toEqual([["U-E", "U-Q"], "saved"]);
  await r.finish();
  r.saves.hold();
  await submit(r.h, eewEnvelope("t11", at(0), "B"));
  expect(r.units()).toEqual(["U-E", "U-Q", "U-E"]);

  const beside = await start({ "U-E-A.json": slot("U-E", "p3-eew-unit-other"), "U-E-B.json": slot("U-E") });
  expect(beside.h.root.state.restoration["U-E"]).toEqual({ kind: "restored" });
  await submit(beside.h, eewEnvelope("t11", at(0), "A"));
  expect(beside.units()).toEqual(["U-E"]);
  for (const { h, saves } of [r, beside]) { saves.release(); await h.settle(); }
});

// P4-NQ-T05 受入（P4-NQ-AC03 (1)(4)）: 保存が返らず軽い音が待つ間に、別の地震の最も重い音が来たら、重い音がその待ち始めから 1,000 ms で先に鳴り、軽い音は後で鳴る。
it("P4-NQ-T05 acceptance / AC03: a critical quake overtakes a lighter one waiting for its save and does not inherit its 10 s wait", async () => {
  const saves = savesControl(), fake = adapter(), calls: (readonly [string, number])[] = [];
  const time = (ms: number): ClockReading => ({ wallTimeMs: Date.parse("2026-07-28T16:28:50+09:00") + ms, monotonicMs: ms });
  const strong = readFileSync("test/fixtures/telegram-foundation/phase7_5_VXSE51_20260728162718_fd74a5616fbb.xml", "utf8");
  const light = strong.replace("<EventID>20260728162718</EventID>", "<EventID>20260728162600</EventID>").replace(/<MaxInt>[^<]*<\/MaxInt>/g, "<MaxInt>3</MaxInt>");
  let now = time(0);
  saves.control.hold();
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
  await startProbed(h, now, { desktop: unavailable, sound: { kind: "idle" } });
  await submit(h, envelope("t11", "VXSE51", "light", Buffer.from(light), now, 1));
  now = time(2_000);
  await submit(h, envelope("t11", "VXSE51", "strong", Buffer.from(strong), now, 2));
  expect(h.unit("U-Q").intents.filter((item) => item.channel === "sound").map((item) => item.payload.level)).toEqual(["normal", "critical"]);
  for (let ms = 2_500; ms <= 14_000; ms += 500) {
    now = time(ms);
    h.root.tick(now);
    await h.settle();
    for (const attempt of fake.attempts.slice(calls.length)) {
      calls.push([attempt.subject, ms]);
      fake.complete.get(attempt.attemptId)!(delivered(attempt, now));
      await h.settle();
    }
  }
  expect(calls.map(([subject]) => subject)).toEqual(["normal/VXSE51/20260728162718", "normal/VXSE51/20260728162600"]);
  expect(calls[0][1]).toBeLessThanOrEqual(3_000);
  await h.root.diagnostics.flush();
});

// P4-NQ-T04 受入（P4-NQ-AC03 (2)(3)）: 鳴っている軽い音は、最も重い通知が入る間は止まらず、入らなくなった時だけ止まって、出口はすぐ次の最も重い音へ進む。
it("P4-NQ-T04 acceptance / AC03: a sounding light notice is stopped only when a critical would not fit, and the channel moves on to a critical", async () => {
  const fake = adapter(), now: ClockReading = { wallTimeMs: Date.parse("2026-07-28T16:28:50+09:00"), monotonicMs: 0 };
  const strong = readFileSync("test/fixtures/telegram-foundation/phase7_5_VXSE51_20260728162718_fd74a5616fbb.xml", "utf8");
  const quake = (event: number, xml = strong) => Buffer.from(xml.replace("<EventID>20260728162718</EventID>", `<EventID>${event}</EventID>`));
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await submit(h, envelope("t11", "VXSE51", "light", quake(20260728162600, strong.replace(/<MaxInt>[^<]*<\/MaxInt>/g, "<MaxInt>3</MaxInt>")), now, 1));
  await vi.waitFor(() => { expect(fake.attempts).toHaveLength(1); });
  const strongs = async (from: number, to: number) => { for (let index = from; index < to; index++) await submit(h, envelope("t11", "VXSE51", `strong-${index}`, quake(20260728162700 + index), now, 2 + index)); };
  await strongs(0, 63);
  expect(fake.aborts).toEqual([]);
  expect(h.unit("U-Q").intents.filter((item) => item.payload.level !== "critical" && item.channel === "sound").map((item) => item.id)).toEqual([fake.attempts[0].intentId]);
  await strongs(63, 64);
  expect(fake.aborts.map(({ request }) => request)).toEqual([{ attemptId: fake.attempts[0].attemptId, cause: "superseded" }]);
  expect([h.unit("U-Q").intents.length, h.unit("U-Q").intents.every((item) => item.payload.level === "critical")]).toEqual([128, true]);
  await vi.waitFor(() => { expect(fake.attempts.map((item) => [item.channel, item.payload.level])).toEqual([["sound", "normal"], ["sound", "critical"]]); });
  await h.root.diagnostics.flush();
});

// P3-NL-T06 の publisher の行（P3-NL-AC14 (4)）: reclaimExpired の失効は main の診断の行のままで owner は数えない。owner が数えるのは unit の
// 診断か採用した更新の lossReason のどちらか一方（ここでは unit の期限が先に外し、publisher の失効の更新は採られない）。道具の無いデスクトップの分は数えない（P4-RN-AC04）ので、2 件のうち音の 1 件だけ。
it("P3-NL-T06 contractBoundary / AC14: the publisher's reclaim is not counted again by the owner", async () => {
  let now = at(0);
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter() });
  await startProbed(h, now, { desktop: unavailable, sound: unavailable });
  await eew(h, now);
  expect(h.root.state.mirror["U-E"].pendingIntents).toHaveLength(2);
  now = at(16_000);
  h.root.tick(now);
  await h.settle();
  await h.root.diagnostics.flush();
  const lines = (await h.root.readDiagnostics({ limit: 100 })).records.filter((item) => item.reason === "notificationExpired");
  expect([lines.map((item) => [item.component, item.count]), h.root.state.mirror["U-E"].pendingIntents]).toEqual([[["runtime", 2], ["eew", 2]], []]);
  expect(h.owners.get("urgent")!["state"]!.losses["U-E"]).toMatchObject([{ reason: "notificationExpired", count: 1 }]);
});

// P3-NFR-T02 受入（P3-NFR-AC03 (4)）: 直近の試行が失敗で終わった sound は公開の snapshot で failing、次の delivered で available に戻る。
it("P3-NFR-T02 acceptance / AC03: a failed sound attempt shows failing until the next delivered attempt", async () => {
  const fake = adapter();
  let now = at(0);
  const published: DisplaySnapshot[] = [];
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
    display: { publish: (snapshot) => { published.push(snapshot); } } });
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  const sound = () => published.at(-1)?.channels.sound;
  const end = async (index: number, delivered: boolean) => {
    const attempt = fake.attempts[index];
    const base = { attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: now };
    fake.complete.get(attempt.attemptId)!(delivered ? { ...base, kind: "delivered" } : { ...base, kind: "failed", reason: "adapterRejected" });
    await h.settle();
  };
  await eew(h, now);
  expect(fake.attempts).toHaveLength(1);
  // (1) PulseAudio が落ちた後の最初の試行が失敗する。
  now = at(100);
  await end(0, false);
  expect(sound()).toBe("failing");
  // (2) 1 秒後の鳴らし直しも失敗する。
  now = at(1_100);
  h.root.tick(now);
  await h.settle();
  expect(fake.attempts).toHaveLength(2);
  now = at(1_200);
  await end(1, false);
  expect(sound()).toBe("failing");
  // (3) 次の音の intent の試行が delivered で終わる。
  now = at(2_000);
  await submit(h, eewEnvelope("t11", now, "A"));
  expect(fake.attempts.map((item) => item.channel)).toEqual(["sound", "sound", "sound"]);
  now = at(2_100);
  await end(2, true);
  expect(sound()).toBe("available");
  await h.root.diagnostics.flush();
});

// P3-NFR-T04 契約境界（P3-NFR-AC02 (4)、D-SHUTDOWN=A）: 最終化の段を締めた後の遅い close は捨てる。段は finalizationAt が null のまま
// 期限で切れる形で組む（見本は P3-CK-T02 の (f) の期限切れ）。finalizationAt だけを見る実装では見分けられない形。
it("P3-NFR-T04 contractBoundary / AC02 (4): a late stop after the finalization stage closed changes neither the channel nor the snapshot", async () => {
  type LateStop = (observation: { attemptId: string; stopped: boolean; completedAt: ClockReading }) => void;
  const base = adapter();
  let captured: LateStop | undefined;
  const fake = { run: base.run,
    abort: async (request: NotificationAbortRequest, _stopBy: number, clock: () => ClockReading, onLateStop?: LateStop) => {
      captured = onLateStop;
      const attempt = base.attempts.find((item) => item.attemptId === request.attemptId)!;
      base.complete.get(request.attemptId)!({ kind: "aborted", reason: "shutdown", stopped: false,
        attemptId: request.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() });
      return { attemptId: request.attemptId, stopped: false, completedAt: clock() };
    } };
  let now = at(0);
  const published: DisplaySnapshot[] = [];
  const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
    display: { publish: (snapshot) => { published.push(snapshot); } } });
  await startProbed(h, now, { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "idle" } });
  await eew(h, now);
  expect(base.attempts).toHaveLength(1);
  // 中断した intent の更新への返信を、副作用の最終化の段の期限より後まで留保する。
  const unhold = h.hold((_place, reply) => reply.kind === "intentUpdateDone");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stopping = h.root.shutdownRuntime(0, now);
    for (let turn = 0; turn < 200 && !(h.root.state.shutdown.stage === "sideEffectFinalization" && h.held.length > 0); turn++)
      await new Promise((done) => setImmediate(done));
    expect([h.root.state.shutdown.stage, h.held.length > 0]).toEqual(["sideEffectFinalization", true]);
    now = at(6_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(20_000);
    await stopping;
  } finally { vi.useRealTimers(); }
  expect([h.root.state.notificationChannels.sound.kind, h.root.state.shutdown.finalizationAt]).toEqual(["isolated", null]);
  expect(h.root.state.shutdown.stageResults.sideEffectFinalization).toMatchObject({ result: { kind: "deadlineExceeded" },
    pending: { notificationAttempts: 1 } });
  const count = published.length;
  expect(typeof captured).toBe("function");
  captured!({ attemptId: base.attempts[0].attemptId, stopped: true, completedAt: at(6_100) });
  expect([h.root.state.notificationChannels.sound.kind, published.length]).toEqual(["isolated", count]);
  unhold();
  await h.root.diagnostics.flush();
});

// ---- P4-EEW-DISPLAY-001 AC01 (7): 取消の current と音の配送の境界（P4-EEW-T01 の通知の満杯の列、ヘルツ r5・r7・r9 の P2） ----
describe("P4-EEW-T01 acceptance / P4-EEW-AC01 (7): a cancel at full notification capacity keeps the cancel current and runs no new sound", () => {
  const live = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8"), cancel = readFileSync("test/fixtures/37_01_03_240613_VXSE43.xml", "utf8");
  const report = Date.parse("2024-04-17T23:14:59+09:00");
  async function cancelBehind(others: number) {
    // ccRuntime と同じ組み方に、新しい経路の公開（publishWire）を足す（取消のカード・閉じた印・一覧を wire で見る）。
    const fake = adapter(), seeds = seeded(), wires: DisplayWireSnapshot[] = [];
    let now: ClockReading = { wallTimeMs: report, monotonicMs: 0 };
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake,
      runtimeCalls: { ...linkedRuntimeCalls, units: seeds.units }, display: { publish: () => {}, publishWire: (snapshot) => { wires.push(snapshot); } } });
    await startHarness(h, CC_RUN, now, false);
    h.root.dispatch({ kind: "notificationProbeCompleted", channels: { desktop: unavailable, sound: { kind: "idle" } }, clock: now });
    await h.settle();
    const r = { h, fake, seeds, get now() { return now; }, set(time: ClockReading) { now = time; } };
    const tick = async (ms: number) => {
      r.set({ wallTimeMs: report + ms, monotonicMs: ms }); r.h.root.tick(r.now); await r.h.settle();
    };
    await submit(r.h, ccEnvelope(r.now, "VXSE43", live));
    const desktop = r.h.unit("U-E").intents.find((item) => item.channel === "desktop")!;
    await tick(1_000);
    const sound = r.fake.attempts.find((item) => item.channel === "sound")!;
    r.fake.complete.get(sound.attemptId)!({ kind: "delivered", attemptId: sound.attemptId, intentId: sound.intentId, channel: sound.channel, completedAt: r.now });
    await r.h.settle();
    // desktop は unavailable なので pending のまま残る。受けてから 15,000 ms の期限の後まで進めて X の intent を 0 にする。
    await tick(16_000);
    expect(r.h.unit("U-E").intents).toEqual([]);
    const fillers = Array.from({ length: others }, (_, index) => {
      const subject = `normal/VXSE43/${String(index + 1).padStart(14, "0")}`;
      return { ...desktop, id: `U-E:${subject}:${report}:desktop`, subject, source: { ...desktop.source, subject }, expiresAt: report + 600_000 };
    });
    const withOthers = { ...r.h.unit("U-E"), intents: fillers };
    expect([withOthers.intents.length, Buffer.byteLength(JSON.stringify(withOthers.intents)) + withOthers.intents.reduce((sum, item) => sum + deliveryGrowth(item), 0) <= 131_072]).toEqual([others, true]);
    await r.seeds.eew(r.h, withOthers, null, r.now);
    const before = r.fake.attempts.length;
    r.set({ wallTimeMs: report + 121_000, monotonicMs: 121_000 });
    await submit(r.h, ccEnvelope(r.now, "VXSE43", cancel));
    await tick(122_000);
    return { r, runs: r.fake.attempts.slice(before), wire: wires.at(-1)! };
  }

  it("128 other intents: the cancel current stays and no run is added", async () => {
    const { r, runs, wire } = await cancelBehind(128);
    expect(runs).toEqual([]);
    expect(r.h.unit("U-E").current.map((item) => [item.terminal, item.cancel != null])).toEqual([[true, true]]);
    // 取消のカードが出たまま（閉じた印なし）で、消えたカードの一覧に U-E の項目は無い。
    expect([wire.current.eew.wire.cards.map((card) => card.cancel != null), wire.removals["U-E"]?.items ?? []]).toEqual([[true], []]);
    await r.h.root.diagnostics.flush();
  }, 60_000);

  it("126 other intents: the cancel's desktop and sound fit and its sound runs once", async () => {
    const { r, runs } = await cancelBehind(126);
    const cancelSound = r.h.unit("U-E").intents.find((item) => item.channel === "sound" && item.source.infoTypeRaw === "取消");
    expect([runs.length, runs[0]?.intentId]).toEqual([1, cancelSound?.id]);
    await r.h.root.diagnostics.flush();
  }, 60_000);
});

// ---- P4-EEW-FINAL-SOUND-001: 警報の音がまだ終わっていない間の、危険の増えない最終報。実の root と偽の道具、列は全部合成 ----
describe("P4-EEW-FINAL-SOUND-001 a final report that replaces an unfinished warning sound", () => {
  type Kind = "予報" | "警報" | "最終報" | "大津波警報";
  const fixture = (file: string) => readFileSync(`test/fixtures/${file}.xml`, "utf8");
  // place は震源名の字の数（既定は「豊後水道」のまま）。
  const report = (event: string, kind: Kind, place: number) => {
    const xml = fixture(kind === "予報" ? "77_01_01_240613_VXSE45" : "37_01_01_240613_VXSE43").replace(/<EventID>[^<]*<\/EventID>/, `<EventID>209901010000${event.charCodeAt(0)}</EventID>`);
    const named = place === 0 ? xml : xml.replace("<Name>豊後水道</Name>", `<Name>${"あ".repeat(place)}</Name>`);
    return kind !== "最終報" ? named : named.replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2024-04-17T14:15:02Z</DateTime>")
      .replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>");
  };
  // 列を流し、音の道具の呼び出し・中断・起動の失敗を時刻の順に、鳴らしたファイルと並べて返す。道具は tool の ms で閉じ、負なら起動の失敗。tool の fileMs は、渡されたファイルの実の長さ。デスクトップ通知はすぐ済む。
  // 評価の時刻は、電文・道具の終わり・1 秒ごとの tick。
  async function played(lane: readonly (readonly [seconds: number, event: string, kind: Kind, place?: number])[], tool: (label: string, fileMs: number) => number) {
    const fake = adapter(), rows: string[] = [], files: string[] = [], events = new Map<string, string>();
    let now = at(0), seen = 0, stopped = 0, sequence = 0;
    const speaker: { running: Readonly<{ attempt: NotificationAttempt; label: string; endsAt: number; failed: boolean }> | null } = { running: null };
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
    await startProbed(h, now, idleChannels);
    const drain = async () => {
      while (seen < fake.attempts.length || stopped < fake.aborts.length) {
        for (; stopped < fake.aborts.length; stopped += 1) { rows.push(`${now.monotonicMs / 1_000} ${speaker.running?.label} 中断`); speaker.running = null; }
        for (; seen < fake.attempts.length; seen += 1) {
          const attempt = fake.attempts[seen];
          if (attempt.channel === "desktop") { fake.complete.get(attempt.attemptId)!(delivered(attempt, now)); continue; }
          const label = `${events.get(attempt.subject.split("/")[2])} ${attempt.payload.level}`, file = attempt.soundAsset!, ms = tool(label, Math.round((readFileSync(file).length - 44) / 88.2));
          speaker.running = { attempt, label, endsAt: now.monotonicMs + Math.abs(ms), failed: ms < 0 };
          rows.push(`${now.monotonicMs / 1_000} ${label}`);
          files.push(file.replace(/^.*\//, ""));
        }
        await h.settle();
      }
    };
    const inputs = lane.map(([seconds, event, kind, place]) => ({ ms: seconds * 1_000, event, kind, place: place ?? 0 }));
    const last = inputs.at(-1)!.ms + 15_000;
    for (let time = 0; time <= last;) {
      now = at(time);
      if (speaker.running?.endsAt === time) {
        const { attempt, label, failed } = speaker.running;
        speaker.running = null;
        if (failed) rows.push(`${time / 1_000} ${label} 起動の失敗`);
        fake.complete.get(attempt.attemptId)!(failed ? { ...delivered(attempt, now), kind: "failed", reason: "notStarted" } : delivered(attempt, now));
        await h.settle();
        await drain();
      }
      for (const input of inputs.filter((item) => item.ms === time)) {
        const xml = input.kind === "大津波警報" ? vtse41({ at: "2024-04-17T23:15:00+09:00", areas: [{ code: "100", name: "合成の区域", kind: "52" }] }) : report(input.event, input.kind, input.place);
        events.set(/<EventID>([^<]*)</.exec(xml)![1], input.event);
        await submit(h, envelope("t11", input.kind === "大津波警報" ? "VTSE41" : input.kind === "予報" ? "VXSE45" : "VXSE43", `efs-${++sequence}`, Buffer.from(xml), now, sequence));
        await drain();
      }
      if (time % 1_000 === 0) { h.root.tick(now); await h.settle(); await drain(); }
      time = Math.min((Math.floor(time / 1_000) + 1) * 1_000, speaker.running?.endsAt ?? Infinity, ...inputs.filter((item) => item.ms > time).map((item) => item.ms));
    }
    return { rows, files };
  }

  // rows（順番・時刻・段・中断）は main 71a90a72 で流して取った値と同じ。変わるのは files だけ。
  const short = (label: string) => label === "A warning" ? 4_000 : 700;
  it.each<[string, Parameters<typeof played>[0], Parameters<typeof played>[1], readonly string[], readonly string[]]>([
    ["(a) waiting for its turn", [[0, "A", "予報"], [1, "B", "警報"], [3, "B", "最終報"]], short,
      ["0 A warning", "4 B normal"], ["warning", "critical-final"]],
    ["(b) sounding", [[0, "B", "警報"], [0.5, "B", "最終報"]], short,
      ["0 B critical", "0.5 B critical 中断", "0.5 B normal"], ["critical", "critical-final"]],
    ["(c) waiting for its retry", [[0, "B", "警報"], [0.5, "B", "最終報"]], (label) => label === "B critical" ? -100 : 700,
      ["0 B critical", "0.1 B critical 起動の失敗", "0.5 B normal"], ["critical", "critical-final"]],
    ["(d) already finished: the normal file", [[0, "B", "警報"], [1, "B", "最終報"]], short,
      ["0 B critical", "1 B normal"], ["critical", "normal"]],
  ])("P4-EFS-T03 acceptance / AC01: %s", async (_, lane, tool, rows, levels) => {
    expect(await played(lane, tool)).toEqual({ rows, files: levels.map((level) => `earthquake-eew-${level}.wav`) });
  });

  // 前の形（警報の音を最終報の音と並べて残す）で、main より悪くなった 4 列。P1①・P2① は別の地震の警報が鳴らず、P1②・P2② は大津波警報の音が鳴らないか途中で終わった。
  it.each<[string, Parameters<typeof played>[0], Parameters<typeof played>[1], readonly string[]]>([
    ["P1① a long pending text before the warning of another earthquake", [[0, "O", "予報"], [1, "A", "警報", 13_000], [3, "A", "最終報", 13_000], [8, "B", "警報", 16_000]],
      (label) => label === "O warning" ? 4_000 : 3_000, ["0 O warning", "4 A normal", "8 B critical"]],
    ["P1② a major tsunami warning near its deadline", [[0, "P", "予報"], [0.5, "T", "大津波警報"], [8, "Q", "予報"], [17, "R", "予報"], [26, "S", "予報"], [35, "U", "予報"], [44, "V", "予報"], [50, "A", "警報"], [51, "A", "最終報"]],
      (label) => label.endsWith("warning") ? 9_000 : 1_000,
      ["0 P warning", "9 Q warning", "18 R warning", "27 S warning", "36 U warning", "45 V warning", "54 A normal", "55 T critical"]],
    ["P2① three earthquakes", [[0, "O", "予報"], [1, "A", "警報"], [3, "A", "最終報"], [7.2, "B", "警報"], [8.5, "C", "警報"], [9.5, "B", "最終報"]],
      (label) => label === "O warning" ? 4_000 : label.startsWith("A") ? 3_000 : 1_000,
      ["0 O warning", "4 A normal", "7.2 B critical", "8.5 C critical", "9.5 B normal"]],
    ["P2② the replay of an interrupted major tsunami warning", [[0, "T", "大津波警報"], [0.2, "A", "警報"], [0.7, "A", "最終報"]],
      (label) => label === "A critical" ? -400 : label === "T critical" ? 1_500 : 700,
      ["0 T critical", "0.2 T critical 中断", "0.2 A critical", "0.6 A critical 起動の失敗", "0.7 A normal", "1.4 T critical"]],
    // 待ちの 131,072 byte の境。欄 tone の 18 byte を数えると、B の 2 件が入らない。
    ["the byte limit of the pending notices", [[0, "O", "予報"], [1, "A", "警報", 13_000], [3, "A", "最終報", 13_000], [5, "B", "警報", 14_885]],
      (label) => label === "O warning" ? 4_000 : 3_000, ["0 O warning", "4 A normal", "7 B critical"]],
    // 音の長さが順番に効く 2 列。最終報の音は、渡されたファイルの実の長さで閉じる。元の警報の音（659 ms）を鳴らすと、普通の音（562 ms）の終わりとの間に来た B で順番が変わる。
    ["the byte limit, a warning just after the final sound ends", [[0, "O", "予報"], [1, "A", "警報", 13_000], [3, "A", "最終報", 13_000], [4.6, "B", "警報", 16_000]],
      (label, fileMs) => label === "O warning" ? 4_000 : fileMs, ["0 O warning", "4 A normal", "4.6 B critical"]],
    ["a major tsunami warning that starts just after the final sound ends", [[0, "P", "予報"], [0.5, "T", "大津波警報"], [8, "Q", "予報"], [17, "R", "予報"], [26, "S", "予報"], [35, "U", "予報"], [44, "V", "予報"], [50, "A", "警報"], [51, "A", "最終報"], [54.6, "B", "警報"]],
      (label, fileMs) => label.endsWith("warning") ? 9_000 : label === "B critical" ? 7_000 : fileMs,
      ["0 P warning", "9 Q warning", "18 R warning", "27 S warning", "36 U warning", "45 V warning", "54 A normal", "54.562 T critical", "54.6 T critical 中断", "54.6 B critical", "61.6 T critical"]],
  ])("P4-EFS-T04 regression / AC02 (1): the order and the times stay as before: %s", async (_, lane, tool, rows) => {
    expect((await played(lane, tool)).rows).toEqual(rows);
  });
});

import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";

// ---- P4-NMK-T05 (d) acceptance / P4-NMK-AC04 (3)(6): 手元の時計が遅れて、前の回の待ちが期限の内に見えるまま取り直しを採用する（停電の後の Pi など） ----
it("P4-NMK-T05 (d) acceptance / P4-NMK-AC04: with a clock that is behind, the adoption's pair is tried at once and the old wait never rings after the clock is corrected", async () => {
  const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings(), first = { wallTimeMs: ISSUED, monotonicMs: 0 };
  const before = harnessedRoot(config, linkedUnitCodecs, { clock: () => first, notificationAdapter: adapter() });
  await startProbed(before, first, { desktop: unavailable, sound: unavailable });
  await submit(before, envelope("t11", "VTSE41", "d-1", Buffer.from(vtse41({ eventId: "20261028120000", at: new Date(ISSUED).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "51" }] })), first));
  await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
  // 本当は 200 秒後。手元の時計は 20 秒後を指す。
  let now: ClockReading = { wallTimeMs: ISSUED + 20_000, monotonicMs: 0 };
  let basis: WallBasis = "awaiting";
  const fake = adapter(), h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, wallBasis: () => basis, contentBasis: () => basis });
  await startHarness(h, "behind", now, false);
  const old = h.root.state.mirror["U-T"].pendingIntents.map((item) => item.id);
  h.root.dispatch({ kind: "notificationProbeCompleted", channels: idleChannels, clock: now }); await h.settle();
  expect([old.length, fake.attempts.length]).toEqual([2, 0]);
  h.root.attachRecovery({ classifications: ["telegram.earthquake"], walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })), fetchBody: async () => ({ kind: "lost" }), notBefore: () => -Infinity },
    { "U-T": walkStart(null, "empty", now.wallTimeMs) }, Promise.resolve([{ unit: "U-T", kind: "listed", heads: [] }]));
  for (let turn = 0; turn < 30; turn += 1) { await h.settle(); await new Promise((done) => setTimeout(done, 0)); }
  const tried = () => fake.attempts.map((item) => [item.channel, item.payload.level, old.includes(item.intentId)]);
  expect(tried()).toEqual([["desktop", "warning", false], ["sound", "warning", false]]);
  for (const attempt of fake.attempts) fake.complete.get(attempt.attemptId)!({ kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: now });
  await h.settle();
  basis = "verified"; now = { wallTimeMs: ISSUED + 201_000, monotonicMs: 1_000 };
  h.root.tick(now); await h.settle();
  expect([tried().length, h.root.state.mirror["U-T"].pendingIntents]).toEqual([2, []]);
  await h.root.diagnostics.flush();
});

// ---- P4-NMK-T05 (j) regression / P4-NMK-AC04 (3)、総合レビューの P1-1: 起こした後の津波警報は割り込まない。中断した通知は出し直さないので、sound off だと気象の特別警報が通知も音も出ないまま終わる ----
it("P4-NMK-T05 (j) regression / P4-NMK-AC04 (3): with the sound off, the adoption's tsunami warning does not stop the special warning whose desktop notice has begun", async () => {
  const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings(), first = { wallTimeMs: ISSUED, monotonicMs: 0 };
  const before = harnessedRoot(config, linkedUnitCodecs, { clock: () => first, notificationAdapter: adapter() });
  await startProbed(before, first, { desktop: unavailable, sound: unavailable });
  await submit(before, envelope("t11", "VTSE41", "j-1", Buffer.from(vtse41({ eventId: "20261028120000", at: new Date(ISSUED).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "51" }] })), first));
  await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
  const now: ClockReading = { wallTimeMs: ISSUED + 200_000, monotonicMs: 0 }, fake = adapter(), run = fake.run;
  // 音の門は、試行を子を作らずに delivered で返す。
  fake.run = (attempt) => attempt.channel === "sound" ? Promise.resolve({ kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: now }) : run(attempt);
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, notificationGate: (item) => item.channel === "sound" ? { allow: false, stage: "sound", settingsVersion: 1 } : { allow: true } });
  await startProbed(h, now, idleChannels);
  const special = readFileSync("test/fixtures/18_00_01_260830_VPWW55_fukui_L5.xml", "utf8").replace(/(<(?:Report)?DateTime>)[^<]*/g, `$1${new Date(now.wallTimeMs).toISOString()}`);
  await submit(h, envelope("t11", "VPWW55", "j-2", Buffer.from(special), now));
  h.root.attachRecovery({ classifications: ["telegram.earthquake"], walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })), fetchBody: async () => ({ kind: "lost" }), notBefore: () => -Infinity },
    { "U-T": walkStart(null, "empty", now.wallTimeMs) }, Promise.resolve([{ unit: "U-T", kind: "listed", heads: [] }]));
  for (let turn = 0; turn < 30; turn += 1) { await h.settle(); await new Promise((done) => setTimeout(done, 0)); }
  const tried = () => fake.attempts.map((item) => `${item.unit} ${item.payload.level}`);
  expect([tried(), fake.aborts, h.unit("U-T").intents.map((item) => item.channel)]).toEqual([["U-W critical"], [], ["desktop"]]);
  const [begun] = fake.attempts;
  fake.complete.get(begun.attemptId)!({ kind: "delivered", attemptId: begun.attemptId, intentId: begun.intentId, channel: begun.channel, completedAt: now }); await h.settle();
  expect(tried()).toEqual(["U-W critical", "U-T warning"]);
  await h.root.diagnostics.flush();
});

// ---- P4-NMK-T05 (c) acceptance / P4-NMK-AC04 (4): 音を予約して保存の返事を待つ間（最長 1 秒）に、同じ段の新しい報の取り直しが元の待ちを置き換える ----
it("P4-NMK-T05 (c) acceptance / P4-NMK-AC04: an advisory whose reserved sound is replaced by the adoption before the tool starts is still heard once", async () => {
  const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings(), first = { wallTimeMs: ISSUED, monotonicMs: 0 };
  const advisory = (ms: number) => vtse41({ eventId: "20261028120000", at: new Date(ms).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "62" }] });
  const before = harnessedRoot(config, linkedUnitCodecs, { clock: () => first, notificationAdapter: adapter() });
  await startProbed(before, first, { desktop: unavailable, sound: unavailable });
  await submit(before, envelope("t11", "VTSE41", "c-1", Buffer.from(advisory(ISSUED)), first));
  await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
  let now: ClockReading = { wallTimeMs: ISSUED + 20_000, monotonicMs: 0 };
  const saves = savesControl(), fake = adapter(), h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
  saves.control.hold();
  await startHarness(h, "reserved", now, false);
  h.root.dispatch({ kind: "notificationProbeCompleted", channels: idleChannels, clock: now }); await h.settle();
  expect([fake.attempts.length, h.unit("U-T").intents.map((item) => item.lastAttempt)]).toEqual([0, ["started", "started"]]);
  h.root.attachRecovery({ classifications: ["telegram.earthquake"], walk: async (plan) => plan.map(({ unit }) => ({ unit, kind: "listed" as const, heads: [] })),
    fetchBody: async () => ({ kind: "ok", bytes: Buffer.from(advisory(ISSUED + 10_000)), contentType: "application/xml" }), notBefore: () => -Infinity }, { "U-T": walkStart(null, "empty", now.wallTimeMs) },
    Promise.resolve([{ unit: "U-T", kind: "listed", heads: [{ id: "newer", unit: "U-T", headType: "VTSE41", receivedAtMs: ISSUED + 10_000, operation: "normal", title: "津波注意報", headline: null, reportDateTime: null,
      infoType: "発表", serial: null, eventId: "20261028120000", controlDateTime: null, controlStatus: "通常", test: false, editorialOffice: null }] }]));
  for (let turn = 0; turn < 30; turn += 1) { await h.settle(); await new Promise((done) => setTimeout(done, 0)); }
  saves.control.release(); now = { wallTimeMs: ISSUED + 21_000, monotonicMs: 1_000 };
  h.root.tick(now); await h.settle();
  expect(fake.attempts.map((item) => [item.channel, item.payload.level, item.payload.recovered])).toEqual([["desktop", "info", true], ["sound", "info", true]]);
  await h.root.diagnostics.flush();
});

// ---- P4-NMK-T05 (c) contractBoundary / P4-NMK-AC04 (4)・AC07 (15): 予約しただけの待ちを started のまま保存に残すと、次の起動が「知らせたか不明」と読んで未通知を外す ----
it("P4-NMK-T05 (c) contractBoundary / P4-NMK-AC04: a normal stop while the sound is only reserved saves no started wait and keeps the warning untold, even past its deadline on an unverified clock", async () => {
  const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings(), first = { wallTimeMs: ISSUED, monotonicMs: 0 };
  const shown = adapter(), before = harnessedRoot(config, linkedUnitCodecs, { clock: () => first, notificationAdapter: shown });
  await startProbed(before, first, { desktop: { kind: "idle" }, sound: unavailable });
  await submit(before, envelope("t11", "VTSE41", "s-1", Buffer.from(vtse41({ eventId: "20261028120000", at: new Date(ISSUED).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "51" }] })), first));
  await before.root.driveCheckpoint(); await before.settle();
  shown.complete.get(shown.attempts[0].attemptId)!(delivered(shown.attempts[0], first)); await before.settle();
  await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
  // 期限は、手元の時計（wall）と経過の時計（mono）のどちらか片方だけが越える事もある（手元の時計が戻るか進む時）。
  for (const stopped of ["verified", "awaiting", "unverified"] as const) for (const [wall, mono] of [[0, 0], [1_500, 1_500], [0, 1_500], [1_500, 0]] as const) {
    const copied = await settings(); await fs.cp(config.stateDirectory, copied.stateDirectory, { recursive: true });
    let now: ClockReading = { wallTimeMs: ISSUED + 59_000, monotonicMs: 0 }, basis: WallBasis = "verified";
    const saves = savesControl(), fake = adapter(), h = harnessedRoot(copied, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system, wallBasis: () => basis, contentBasis: () => basis });
    saves.control.hold();
    await startHarness(h, "stop", now, false);
    h.root.dispatch({ kind: "notificationProbeCompleted", channels: idleChannels, clock: now }); await h.settle();
    expect(h.unit("U-T").intents.map((item) => item.lastAttempt)).toEqual(["started"]);
    now = { wallTimeMs: now.wallTimeMs + wall, monotonicMs: mono }; basis = stopped;
    // 停止の返信が遅い時は、publisher の期限の回収がもう走らない。
    const unhold = h.hold((_, reply) => reply.kind === "shutdownInputDone");
    const stopping = h.root.shutdownRuntime(0, now); await h.settle(); saves.control.release(); await h.settle();
    unhold(); h.release(); await stopping;
    const waits = h.unit("U-T").intents.map((item) => item.lastAttempt);
    expect([stopped, wall, mono, fake.attempts.length, waits.includes("started"), h.unit("U-T").forecasts[0].notice?.untold]).toEqual([stopped, wall, mono, 0, false, true]);
    // 最後の保存を次の起動が読む。
    const next = harnessedRoot(copied, linkedUnitCodecs, { clock: () => now });
    now = { wallTimeMs: ISSUED + 200_000, monotonicMs: 0 };
    await startHarness(next, "next", now, false);
    expect([stopped, wall, mono, next.unit("U-T").forecasts[0].notice?.untold]).toEqual([stopped, wall, mono, true]);
  }
}, 60_000);

// 期限の回収は unit と channel ごとにまとめて送る。その中の 1 件が先に取り消されて owner が全部を断っても、予約しただけの津波警報は started のまま残らない。
it("P4-NMK-T05 (c) contractBoundary / P4-NMK-AC04: a reserved warning whose expiry is refused together with a cancelled advisory's is not saved as started by a stop", async () => {
  const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings(), first = { wallTimeMs: ISSUED, monotonicMs: 0 };
  const report = (eventId: string, kind: string, extra = {}) => Buffer.from(vtse41({ eventId, at: new Date(ISSUED).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind }], ...extra }));
  const before = harnessedRoot(config, linkedUnitCodecs, { clock: () => first, notificationAdapter: adapter() });
  await startProbed(before, first, { desktop: unavailable, sound: unavailable });
  await submit(before, envelope("t11", "VTSE41", "w-1", report("20261028120000", "51"), first, 1));
  await submit(before, envelope("t11", "VTSE41", "a-1", report("20261028120001", "62"), first, 2));
  await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
  let now: ClockReading = { wallTimeMs: ISSUED + 55_000, monotonicMs: 0 };
  const saves = savesControl(), fake = adapter(), h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system });
  saves.control.hold();
  await startHarness(h, "refused", now, false);
  h.root.dispatch({ kind: "notificationProbeCompleted", channels: { desktop: unavailable, sound: { kind: "idle" } }, clock: now }); await h.settle();
  const sounds = () => h.unit("U-T").intents.filter((item) => item.channel === "sound").map((item) => [item.subject.slice(-1), item.lastAttempt]);
  expect(sounds()).toEqual([["0", "started"], ["1", null]]);
  // 注意報の取消を owner が採り、その返信が届く前に、手元の時計だけが両方の期限を越えて戻る。
  const unhold = h.hold((_, reply) => reply.kind === "inputDone" || reply.kind === "intentUpdateDone");
  await submit(h, envelope("refused", "VTSE41", "a-2", report("20261028120001", "62", { infoType: "取消" }), now, 3));
  now = { wallTimeMs: ISSUED + 60_500, monotonicMs: 100 };
  // 予約の待ちの締切の timer（実の 1 秒）が評価を始め、2 件の期限切れを送る。tick では owner が先に自分の期限で外す。
  await vi.waitFor(() => { expect(JSON.stringify(h.sent)).toContain('"disposition":"expired"'); }, 5_000); await h.settle();
  now = { wallTimeMs: ISSUED + 55_200, monotonicMs: 200 };
  const stopping = h.root.shutdownRuntime(3, now); unhold(); h.release(); await h.settle(); saves.control.release(); await h.settle(); await stopping;
  const warning = (state: TsunamiUnitState) => state.forecasts.find((item) => item.subject.includes("20261028120000"))?.notice?.untold;
  expect([fake.attempts.length, sounds().some(([event, last]) => event === "0" && last === "started"), warning(h.unit("U-T"))]).toEqual([0, false, true]);
  const next = harnessedRoot(config, linkedUnitCodecs, { clock: () => now });
  now = { wallTimeMs: ISSUED + 200_000, monotonicMs: 0 };
  await startHarness(next, "next", now, false);
  expect(warning(next.unit("U-T"))).toBe(true);
}, 60_000);

// 緊急地震速報の unit は、手元の時計で期限の外の failed を期限切れとして採る。owner がそれを照合の不一致として止まると、津波・南海トラフ・火山の最後の保存も残らない。
for (const stopped of ["verified", "awaiting"] as const)
  it(`P4-NMK-T05 (c) contractBoundary / P4-NMK-AC04: a stop after a reserved EEW sound passed its deadline leaves the urgent owner alive and saved (${stopped})`, async () => {
    const basis: { value: WallBasis } = { value: "verified" }, r = await restoredEew(await savedEewPending(), k9At(14_500), basis);
    // 保存の返信から後を届いた順のまま止める（保存の返信だけを遅らせると、publisher の写しが古い世代へ戻る）。
    let blocked = false;
    const unhold = r.h.hold((place, reply) => place === "urgent" && (blocked ||= reply.kind === "checkpointDone"));
    await r.probe();
    expect([r.fake.attempts.length, r.h.unit("U-E").intents.map((item) => item.lastAttempt)]).toEqual([0, ["started", "started"]]);
    const now = k9At(15_100); r.set(now); basis.value = stopped;
    const stopping = r.h.root.shutdownRuntime(0, now); await r.h.settle(); unhold(); r.h.release(); await r.h.settle(); await stopping;
    const { savedGeneration, currentGeneration } = r.h.unit("U-E").persistence;
    expect([r.fake.attempts.length, savedGeneration]).toEqual([0, currentGeneration]);
  }, 60_000);

// ---- P4-NMK-T03 regression / P4-NMK-AC03 (1)(4): 前の回の待ちが無い起動では、受けたばかりの待ちに時計の保留が当たらない。停止の中の回収（始めと、予約の返信の後の評価）が手元の時計の期限を当てると、鳴らなかった警報が次の起動で未通知にならない ----
for (const basis of ["awaiting", "unverified"] as const) for (const reserved of ["none", "replyPending", "savePending"] as const)
  it(`P4-NMK-T03 regression / P4-NMK-AC03: a stop while the clock is ${basis} keeps this run's silent waits when only the wall clock jumped past their deadlines (reservation: ${reserved})`, async () => {
    const ISSUED = Date.parse("2026-10-28T03:00:00Z"), config = await settings();
    let now: ClockReading = { wallTimeMs: ISSUED, monotonicMs: 0 };
    const saves = savesControl(), fake = adapter(), h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, checkpointFileSystem: saves.system, wallBasis: () => basis, contentBasis: () => basis });
    if (reserved === "none") await startHarness(h, "t11", now, false);
    else await startProbed(h, now, { desktop: { kind: "idle" }, sound: unavailable });
    saves.control.hold();
    const unhold = h.hold((_, reply) => reserved === "replyPending" && reply.kind === "intentUpdateDone");
    await submit(h, envelope("t11", "VTSE41", "j-1", Buffer.from(vtse41({ eventId: "20261028120000", at: new Date(ISSUED).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "51" }] })), now));
    const waits = () => h.unit("U-T").intents.map((item) => [item.channel, item.lastAttempt]);
    expect(waits()).toEqual([["desktop", reserved === "none" ? null : "started"], ["sound", null]]);
    now = { wallTimeMs: ISSUED + 200_000, monotonicMs: 100 };
    const stopping = h.root.shutdownRuntime(1, now); await h.settle(); unhold(); h.release(); await h.settle(); saves.control.release(); await h.settle(); await stopping;
    expect([fake.attempts.length, waits()]).toEqual([0, [["desktop", reserved === "none" ? null : "failed"], ["sound", null]]]);
    const next = harnessedRoot(config, linkedUnitCodecs, { clock: () => now });
    await startHarness(next, "next", now, false);
    expect(next.unit("U-T").forecasts[0].notice?.untold).toBe(true);
  }, 60_000);

// 緊急地震速報の unit は、手元の時計で期限の外の更新を期限切れとして採る。捨てた予約を failed に戻せないと、鳴っていないのに次の起動が「知らせたか不明」と読んで鳴らさない。
for (const basis of ["awaiting", "unverified"] as const) for (const reserved of ["replyPending", "savePending"] as const)
  it(`P4-NMK-T03 regression / P4-NMK-AC03 (1)(4): a stop while the clock is ${basis} saves this run's reserved EEW as untried when only the wall clock jumped past its deadline, and the next start tries it (reservation: ${reserved})`, async () => {
    const config = await settings();
    let now = at(0);
    const saves = savesControl(), h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter(), checkpointFileSystem: saves.system, wallBasis: () => basis, contentBasis: () => basis });
    await startProbed(h, now, idleChannels);
    saves.control.hold();
    const unhold = h.hold((_, reply) => reserved === "replyPending" && reply.kind === "intentUpdateDone");
    await eew(h, now);
    const waits = () => h.unit("U-E").intents.map((item) => [item.channel, item.lastAttempt]);
    expect(waits()).toEqual([["desktop", "started"], ["sound", "started"]]);
    now = { wallTimeMs: at(0).wallTimeMs + 20_000, monotonicMs: at(0).monotonicMs + 100 };
    const stopping = h.root.shutdownRuntime(1, now); await h.settle(); unhold(); h.release(); await h.settle(); saves.control.release(); await h.settle(); await stopping;
    expect(waits()).toEqual([["desktop", "failed"], ["sound", "failed"]]);
    // 時計が正しく戻った次の起動は、保存した元の 15 秒の内なので試す。
    now = { wallTimeMs: at(0).wallTimeMs + 2_000, monotonicMs: 0 };
    const fake = adapter(), next = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: fake });
    await startProbed(next, now, idleChannels);
    expect(fake.attempts.map((item) => item.channel)).toEqual(["desktop", "sound"]);
  }, 60_000);

// 経過の時計の期限は停止でも当てる（P2-A7-TIME.order。手元の時計が戻っても待ちの寿命を延ばさない）。残すと、次の起動が古い緊急地震速報を鳴らしうる。
for (const basis of ["verified", "awaiting"] as const)
  it(`P4-NMK-T03 regression / P4-NMK-AC03 (4): a stop drops this run's EEW whose monotonic deadline passed while the wall clock went back (${basis})`, async () => {
    let now = at(0);
    const fake = adapter(), h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: fake, wallBasis: () => basis, contentBasis: () => basis });
    await startProbed(h, now, { desktop: unavailable, sound: unavailable });
    await eew(h, now);
    expect(h.unit("U-E").intents.length).toBe(2);
    now = { wallTimeMs: at(0).wallTimeMs + 1_000, monotonicMs: at(0).monotonicMs + 15_100 };
    // 停止の返信が遅いと、始めの回収の後に評価が走らない。
    const unhold = h.hold((_, reply) => reply.kind === "shutdownInputDone");
    const stopping = h.root.shutdownRuntime(1, now); await h.settle(); unhold(); h.release(); await stopping;
    expect([fake.attempts.length, h.unit("U-E").intents]).toEqual([0, []]);
  }, 60_000);

// P4-REMOVAL-NAMES-001 発注 2（P4-RN-AC04）: 通知の道具が無い機械（作者の Pi の形。notify-send は無く、音は在る）での H39 の件数。外へ出せずに期限で終わる形は、
// 道具を 1 つも起動できない返事（notStarted）で作る。
describe("P4-RN-T04 regression / P4-RN-AC04: a desktop notice of this run that expires unsent is not counted when the desktop tool is missing", () => {
  const notStarted = { run: async (attempt: NotificationAttempt, clock: () => ClockReading): Promise<NotificationResult> => ({ kind: "failed", reason: "notStarted",
    attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() }), abort: async () => ({ stopped: true }) };
  const counted = (h: Harness) => (h.owners.get("urgent")!["state"]!.losses["U-E"] ?? []).map((row) => [row.reason, row.count]);
  const waits = (h: Harness) => h.unit("U-E").intents.map((item) => item.channel);
  // 期限の 1 秒後に、毎秒の処理（分野の側が先）か、別の場所への入力（返信を受けた通知の側が先）のどちらかを起こす。
  const lapse = async (order: "unit" | "publisher", desktop: Channels["desktop"]) => {
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted });
    await startProbed(h, now, { desktop, sound: { kind: "idle" } });
    await eew(h, now);
    expect([waits(h), counted(h)]).toEqual([["desktop", "sound"], []]);
    const mark = h.sent.length;
    now = at(16_000);
    if (order === "unit") { h.root.tick(now); await h.settle(); } else await submit(h, envelope("t11", "VPWS50", "other-place", unitBodies["U-W"].body, now, 90));
    const urgent = h.sent.slice(mark).flatMap(({ place, request }) => place === "urgent" ? [request.kind] : []);
    expect([urgent[0], waits(h)]).toEqual([order === "unit" ? "deadline" : "intentUpdate", []]);
    await h.root.diagnostics.flush();
    return counted(h);
  };

  it("(a)(b) counts only the sound, whether the unit or the publisher ends the notices first; with the tool both count", async () => {
    const found = [];
    for (const desktop of [unavailable, { kind: "idle" }] as const) for (const order of ["unit", "publisher"] as const) found.push(await lapse(order, desktop));
    expect(found).toEqual([[["notificationExpired", 1]], [["notificationExpired", 1]], [["notificationExpired", 2]], [["notificationExpired", 2]]]);
  });

  // 緊急地震速報のほかの分野は、音が 60 秒、デスクトップが 180 秒で期限が来る。
  it("counts the sound that expires while the desktop notice of the same report still waits, and not the desktop after it", async () => {
    let now = at(0);
    const h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted });
    await startProbed(h, now, { desktop: unavailable, sound: { kind: "idle" } });
    await submit(h, quake("rn-quake", now));
    const found = [];
    for (const time of [61_000, 181_000]) {
      now = at(time);
      h.root.tick(now);
      await h.settle();
      found.push([h.unit("U-Q").intents.map((item) => item.channel), h.owners.get("seismic")!["state"]!.losses["U-Q"]?.map((row) => [row.reason, row.count])]);
    }
    expect(found).toEqual([[["desktop"], [["notificationExpired", 1]]], [[], [["notificationExpired", 1]]]]);
  });

  // 契約境界 P4-RN-AC04 (4): 前の回の保存から戻した通知は、道具が無くても今どおり数える。
  it("still counts a desktop notice restored from the previous run", async () => {
    const config = await settings();
    let now = at(0);
    const before = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted });
    await startProbed(before, now, { desktop: unavailable, sound: unavailable });
    await eew(before, now);
    await before.root.driveCheckpoint();
    await before.settle();
    now = at(1_000);
    const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted });
    await startProbed(h, now, { desktop: unavailable, sound: unavailable });
    expect(waits(h)).toEqual(["desktop", "sound"]);
    now = at(16_000);
    h.root.tick(now);
    await h.settle();
    expect([waits(h), counted(h)]).toEqual([[], [["notificationExpired", 2]]]);
  });

  const expiredOf = (h: Harness, place: "urgent" | "seismic", unit: "U-T" | "U-Q") => h.owners.get(place)!["state"]!.losses[unit]?.find((row) => row.reason === "notificationExpired")?.count ?? 0;
  const drive = async (h: Harness) => { for (let turn = 0; turn < 30; turn += 1) { await h.settle(); await new Promise((done) => setTimeout(done, 0)); } };
  // 1 分野・本文 1 件の取り直し。body は本文の取得を待たせる口。
  const recover = (h: Harness, unit: "U-T" | "U-Q", headType: string, clock: ClockReading, body: () => Promise<string>) => h.root.attachRecovery({ classifications: ["telegram.earthquake"],
    walk: async (plan) => plan.map((item) => ({ unit: item.unit, kind: "listed" as const, heads: [] })), fetchBody: async () => ({ kind: "ok", bytes: Buffer.from(await body()), contentType: "application/xml" }), notBefore: () => -Infinity },
  { [unit]: walkStart(null, "empty", clock.wallTimeMs) }, Promise.resolve([{ unit, kind: "listed", heads: [{ id: "rn", unit, headType, receivedAtMs: clock.wallTimeMs, operation: "normal", title: "", headline: null, reportDateTime: null,
    infoType: "発表", serial: null, eventId: null, controlDateTime: null, controlStatus: "通常", test: false, editorialOffice: null }] }]));
  const adoptions = (h: Harness) => h.delivered.flatMap(({ reply }) => reply.kind === "recoveryDone" ? [reply.result.kind] : []);

  // 受入条件 P4-RN-AC04 (2): 道具の確かめの前に開いた取り直しの候補の中で期限が来て、毎秒の処理より先に採られる順（ヘルツのレビューの P2-1）。
  it("does not count a desktop notice that expires inside a recovery candidate opened before the tool was found missing", async () => {
    let now = at(0), give!: (xml: string) => void;
    const text = Buffer.from(unitBodies["U-Q"].body).toString("utf8").replace(/<ReportDateTime>[^<]*/, "<ReportDateTime>2024-04-17T23:14:00+09:00"), h = harnessedRoot(await settings(), linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted });
    await startHarness(h, "t11", now, false);
    await submit(h, envelope("t11", "VXSE53", "drill", Buffer.from(text.replace("<Status>通常</Status>", "<Status>訓練</Status>")), now));
    expect(h.unit("U-Q").intents.map((item) => [item.channel, item.expiresAt - item.createdAt])).toEqual([["desktop", 180_000]]);
    now = at(1_000);
    recover(h, "U-Q", "VXSE53", now, () => new Promise((done) => { give = done; }));
    await drive(h);
    expect(adoptions(h)).toEqual(["opened"]);
    now = at(3_000);
    h.root.dispatch({ kind: "notificationProbeCompleted", channels: { desktop: unavailable, sound: { kind: "idle" } }, clock: now });
    // 本文は期限の 10 ms 前に送られ、分野の側が期限の 10 ms 後に読む。
    now = at(179_990);
    const unhold = h.holdRequests((place, request) => place === "seismic" && request.kind === "input");
    give(text.replace(/<EventID>[^<]*<\/EventID>/, "<EventID>20240417231500</EventID>"));
    await drive(h);
    expect(h.heldRequests.map(({ request }) => request.kind)).toEqual(["input"]);
    now = at(180_010);
    unhold();
    h.releaseRequests("seismic");
    await drive(h);
    expect([adoptions(h), h.unit("U-Q").intents.filter((item) => item.operation === "training"), expiredOf(h, "seismic", "U-Q")]).toEqual([["opened", "adopted"], [], 0]);
    await h.root.diagnostics.flush();
  });

  // 契約境界 P4-RN-AC04 (4): 読めない報の通知の ID は取り直しの番号から作るので、次の起動の別の通知と同じになる（ヘルツのレビューの P2-2）。
  it("counts the restored notice once and not this run's notice that reuses its ID", async () => {
    const config = await settings(), unread = vtse41({ eventId: "20240417231400", at: "2024-04-17T23:14:00+09:00", areas: [] }).replace("<Head", "<Hd").replace("</Head>", "</Hd>");
    let now = at(0);
    const run = async () => { const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notStarted }); await startProbed(h, now, { desktop: unavailable, sound: unavailable }); return h; };
    const desktops = (h: Harness) => h.unit("U-T").intents.flatMap((item) => item.channel === "desktop" ? [item.id] : []);
    const before = await run();
    recover(before, "U-T", "VTSE41", now, async () => unread);
    await drive(before);
    const old = desktops(before);
    expect(old).toHaveLength(1);
    await before.root.driveCheckpoint(); await before.settle(); await before.root.diagnostics.flush();
    now = { wallTimeMs: at(300_000).wallTimeMs, monotonicMs: 0 };
    const h = await run();
    h.root.tick(now); await h.settle();
    const restored = expiredOf(h, "urgent", "U-T");
    expect([desktops(h), restored]).toEqual([[], old.length + 1]); // 戻したデスクトップと音
    recover(h, "U-T", "VTSE41", now, async () => unread);
    await drive(h);
    expect(desktops(h)).toEqual(old);
    now = { wallTimeMs: at(481_000).wallTimeMs, monotonicMs: 181_000 };
    h.root.tick(now); await h.settle();
    expect([desktops(h), expiredOf(h, "urgent", "U-T") - restored]).toEqual([[], 1]); // 今回の分は音だけ
    await h.root.diagnostics.flush();
  });
});
