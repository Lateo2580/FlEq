import { testNotificationChannels, recordingNotificationAdapter } from "../checkpoint-shutdown/runtime-fixture";
import { promises as fs, readFileSync, readdirSync } from "node:fs";
import * as fileSystem from "node:fs";
import * as childProcess from "node:child_process";
import { probeDesktopBackend } from "../../src/notification-delivery/adapter";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClockReading, NotificationIntent, NotificationResult, RuntimeInput, RuntimeUnitId } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAttempt, NotificationDeliveryState, NotificationDomain, NotificationLevel, NotificationPriorityGroup } from "../../contracts/p2-notification-delivery.types";
import { applyNotificationResult, resolveSoundAsset, selectNotificationAttempt } from "../../src/notification-delivery/notification-delivery";
import { linkedUnitCodecs, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";
import type { PublisherState } from "../../src/runtime/shared-runtime";
import { runtimeUnits } from "../../src/runtime/unit-coverage";
import { freshState } from "../../src/units/notice-mark";
import { fitPending } from "../../src/units/pending";
import { harnessedRoot, manualAdapter, park, seeded, startHarness, submit } from "../execution-split/owner-harness";
import { at, background, calls, eewEnvelope, notice } from "./delivery-fixture";

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const directories: string[] = [], roots: { diagnostics: { flush(): Promise<void> } }[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await root.diagnostics.flush(); for (const path of directories.splice(0)) await fs.rm(path, { recursive: true, force: true }); }); // 診断の sink の書き出しを待ってから消す（settle() は sink を待たず、rm と競うと ENOTEMPTY になる）
function config() {
  const directory = fileSystem.mkdtempSync(join(tmpdir(), "fleq-a7-"));
  directories.push(directory);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
    legacyStateDirectory: join(directory, "legacy"), diagnosticDirectory: join(directory, "diagnostics") } as const;
}
// TEST-PATH (2): the real A1/A7 path with in-process owners; attempts end when the test finishes them.
async function delivery(start: ClockReading, options: Readonly<{ probe?: boolean; channels?: Extract<RuntimeInput,
  { kind: "notificationProbeCompleted" }>["channels"] }> = {}) {
  let now = start;
  const seeds = seeded(calls.units);
  const notices = manualAdapter();
  const h = harnessedRoot(config(), linkedUnitCodecs, { clock: () => now, notificationAdapter: notices.adapter,
    runtimeCalls: { ...calls, units: seeds.units } }); roots.push(h.root);
  await startHarness(h, "a7", start, false);
  if (options.probe !== false) {
    h.root.dispatch({ kind: "notificationProbeCompleted", channels: options.channels ?? testNotificationChannels, clock: start });
    await h.settle();
  }
  return { h, root: h.root, seeds, notices,
    at(time: ClockReading) { now = time; },
    async tick(time: ClockReading) { now = time; h.root.tick(time); await h.settle(); },
    async finish(result: NotificationResult) { now = result.completedAt; notices.finish(result); await h.settle(); },
    started(from: number) { return notices.runs.slice(from).map((run) => run.attempt); } };
}
const key = (item: NotificationIntent) => JSON.stringify([item.unit, item.id]);
const mapSize = (state: PublisherState) => Object.values(state.notificationDeadlines).reduce((n, map) => n + Object.keys(map).length, 0);

describe("P2-A7 notification delivery", () => {
  it("T01 acceptance C1: real A4 A/B generation preempts the frozen four-pending background on both channels", async () => {
    const foreground = at(1_000);
    const d = await delivery(at(900));
    await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: background(foreground) });
    // AC11(d): the lower attempts start once their owner adopted the reservation.
    const lower = d.started(0);
    expect(lower.map(item => item.intentId)).toEqual(["lower-desktop", "lower-sound"]);
    expect(d.h.unit("U-W").intents.filter(item => item.disposition === "pending")).toHaveLength(4);
    d.at(foreground);
    await submit(d.h, eewEnvelope("a7", foreground, "A"));
    expect(d.notices.aborts).toEqual(lower.map((item) => item.attemptId));
    expect(lower.map((item) => d.root.state.notificationChannels[item.channel])).toMatchObject([
      { kind: "stopping", cause: "higherPriority" }, { kind: "stopping", cause: "higherPriority" }]);
    expect(d.h.unit("U-E").intents).toHaveLength(2);
    d.at(at(1_010));
    await submit(d.h, eewEnvelope("a7", at(1_010), "B"));
    expect(d.h.unit("U-E").intents).toHaveLength(4);
    expect(d.started(2)).toEqual([]);
    const starts: { event: string; channel: string; elapsed: number }[] = [];
    let active: NotificationAttempt[] = [];
    for (const attempt of lower) {
      // Natural completion is +700ms; injected abort close is +50ms.
      const before = d.notices.runs.length;
      await d.finish({ kind: "aborted", reason: "higherPriority", stopped: true,
        attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: at(1_050) });
      active.push(...d.started(before));
    }
    for (const [event, generated, complete] of [["A", 1_000, 1_150], ["B", 1_010, 1_250]] as const) {
      const following: NotificationAttempt[] = [];
      expect(active).toHaveLength(2);
      for (const selected of active) {
        expect(selected.payload).toEqual(d.h.unit("U-E").intents.find(item => item.id === selected.intentId)!.payload);
        expect(selected.subject).toContain(event === "A" ? "20990101000001" : "20990101000002");
        starts.push({ event, channel: selected.channel, elapsed: selected.selectedAtMonotonicMs - generated });
        const before = d.notices.runs.length;
        await d.finish({ kind: "delivered",
          attemptId: selected.attemptId, intentId: selected.intentId, channel: selected.channel, completedAt: at(complete) });
        following.push(...d.started(before));
      }
      active = following;
    }
    // P3-NL-AC06 (2): 止められた desktop は、上位の群の後に、待たずに戻る。
    expect(active.map(item => item.intentId)).toEqual(["lower-desktop", "retry-sound"]);
    expect(starts.map(item => item.elapsed)).toEqual([50, 50, 140, 140]);
    console.info("A7 C1 generation-to-call markers", starts);
  });

  it("T02 regression #1: simultaneous TTL/timeout terminal releases the expired channel and dispatches its successor", async () => {
    const first = { ...notice("one"), expiresAt: at(5_000).wallTimeMs };
    const next = { ...notice("two"), nextAttemptAt: at(5_000).wallTimeMs };
    const d = await delivery(at(0));
    await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: [first, next] });
    const attempt = d.started(0)[0];
    expect(attempt.intentId).toBe("one");
    await d.finish({ kind: "timeout", stopped: true, attemptId: attempt.attemptId,
      intentId: attempt.intentId, channel: attempt.channel, completedAt: at(5_000) });
    // The run already settled, so its expiry needs no abort call (as before: no abort for the completed run).
    expect(d.notices.aborts).toEqual([]);
    // P3-NL-AC05 (1): 終端の intent は intents から外れる。
    expect(d.h.unit("U-W").intents.some((item) => item.id === "one")).toBe(false);
    expect(d.started(1).map(item => item.intentId)).toEqual(["two"]);
    expect(d.root.state.notificationDeadlines.desktop[key(first)]).toBeUndefined();
    await d.root.diagnostics.flush();
    expect((await d.root.readDiagnostics({ limit: 256 })).records.some(item => item.reason === "notificationAttemptFailed")).toBe(false);
  });

  // P3-NL-AC06 (2): 試行の期限の後の終わり（desktop の timeout）は通知したか不明で終端にし、再試行しない（旧: timeout の backoff）。
  it("T02 regression #3: success after the attempt deadline ends as outcome unknown instead of a retry", async () => {
    const first = { ...notice("one"), expiresAt: at(15_000).wallTimeMs };
    const d = await delivery(at(0));
    await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: [first] });
    const attempt = d.started(0)[0];
    await d.finish({ kind: "delivered",
      attemptId: attempt.attemptId, intentId: attempt.intentId, channel: "desktop", completedAt: at(5_001) });
    expect(d.started(1)).toEqual([]);
    expect(d.h.unit("U-W").intents).toEqual([]);
    await d.root.diagnostics.flush();
    expect((await d.root.readDiagnostics({ limit: 256 })).records.filter(item => item.reason === "notificationAttemptFailed")).toHaveLength(1);
    await d.tick(at(6_001));
    expect(d.started(1)).toEqual([]);
  });

  it("T03 contractBoundary: A1 adopts 384 keys and reclaims terminal/deleted owners in the same step, including capacity-sized ticks", async () => {
    const adoptedRun = await delivery(at(0));
    await submit(adoptedRun.h, eewEnvelope("a7", at(0)));
    const adopted = adoptedRun.h.unit("U-E").intents[0];
    const pending = (unit: NotificationIntent["unit"]) => Array.from({ length: 128 }, (_, i) => ({
      ...(unit === "U-E" ? adopted : notice(`${unit}-${i}`)), unit, id: `${unit}-${i}`,
      channel: i % 2 === 0 ? "desktop" as const : "sound" as const, attempts: 0,
      expiresAt: at(15_000).wallTimeMs, nextAttemptAt: at(0).wallTimeMs,
    }));
    const d = await delivery(at(0));
    await d.seeds.eew(d.h, { ...d.h.unit("U-E"), intents: pending("U-E").map(item => ({ ...item, payload: adopted.payload })) });
    await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: pending("U-W") });
    await d.seeds.series(d.h, { ...d.h.unit("U-F"), intents: pending("U-F") });
    expect(mapSize(d.root.state)).toBe(384);
    expect(d.started(0)).toHaveLength(2);
    const attempt = d.started(0)[0];
    await d.finish({ kind: "delivered",
      attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: at(1) });
    expect(mapSize(d.root.state)).toBe(383);
    expect(d.root.state.notificationDeadlines[attempt.channel][JSON.stringify([attempt.unit, attempt.intentId])]).toBeUndefined();
    const weather = d.h.unit("U-W");
    const removed = weather.intents.find((item) => item.disposition === "pending")!;
    await d.seeds.weather(d.h, { ...weather, intents: weather.intents.filter((item) => item !== removed) }, null, at(2));
    await d.tick(at(2));
    expect(mapSize(d.root.state)).toBe(382);
    expect(d.root.state.notificationDeadlines[removed.channel][key(removed)]).toBeUndefined();
    await d.tick({ wallTimeMs: at(0).wallTimeMs - 100, monotonicMs: 15_000 });
    expect(mapSize(d.root.state)).toBe(0);

    // AC04/TIME.complexity: the same real A1/A7 tick with 128 pending + 4000 terminal per weather owner.
    const large = (unit: "U-W" | "U-F") => [...Array.from({ length: 4_000 }, (_, i) => ({
      ...notice(`${unit}-terminal-${i}`), unit, disposition: "delivered" as const,
    })), ...pending(unit)];
    const big = await delivery(at(0), { probe: false });
    await big.seeds.weather(big.h, { ...big.h.unit("U-W"), intents: large("U-W") });
    await big.seeds.series(big.h, { ...big.h.unit("U-F"), intents: large("U-F") });
    const started = performance.now();
    big.root.dispatch({ kind: "notificationProbeCompleted", channels: testNotificationChannels, clock: at(0) });
    await big.h.settle();
    console.info(`A7 capacity tick: ${(performance.now() - started).toFixed(2)}ms`);
    expect(mapSize(big.root.state)).toBe(256);
    expect(big.started(0)).toHaveLength(2);
  });

  it("T03 contractBoundary R34: unavailable desktop never attempts and is reclaimed at its original TTL", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const exists = vi.mocked(fileSystem.existsSync).mockClear().mockReturnValue(false);
    const spawn = vi.mocked(childProcess.spawn).mockClear();
    try {
      const desktop = probeDesktopBackend();
      expect(desktop).toEqual({ kind: "unavailable", reason: "backendMissing" });
      expect(exists).toHaveBeenCalledExactlyOnceWith("/usr/bin/notify-send");
      expect(spawn).not.toHaveBeenCalled();
      const original = { ...notice("unavailable"), expiresAt: at(1_000).wallTimeMs };
      const d = await delivery(at(0), { channels: { desktop, sound: { kind: "idle" } } });
      await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: [original] });
      await d.tick(at(999));
      expect(d.started(0)).toEqual([]);
      expect(d.h.unit("U-W").intents).toEqual([original]);
      await d.root.diagnostics.flush();
      expect((await d.root.readDiagnostics({ limit: 256 })).records.map((item) => item.reason)).toEqual(["notificationAttemptFailed"]);
      const deliveryState = { intents: d.h.unit("U-W").intents,
        channels: d.root.state.notificationChannels, deadlines: d.root.state.notificationDeadlines };
      const expiry = selectNotificationAttempt(deliveryState, at(1_000));
      expect(expiry.attempts).toEqual([]);
      expect(expiry.state.intents).toEqual([{ ...original, disposition: "expired" }]);
      await d.tick(at(1_000));
      expect(d.started(0)).toEqual([]);
      expect(d.root.state.notificationChannels.desktop).toEqual(desktop);
      expect(d.root.state.notificationDeadlines.desktop).toEqual({});
      expect(d.h.unit("U-W").intents.every(item => item.disposition === "expired" && item.attempts === 0)).toBe(true);
      expect(exists).toHaveBeenCalledTimes(1);
    } finally { platform.mockRestore(); exists.mockRestore(); spawn.mockRestore(); }
  });

  it("T04 corpusHistory: O07 acknowledged pending restores original times; a separate delayed ack holds dispatch up to the 1 s wait", async () => {
    const settings = config();
    let clock = at(0), held = true;
    const gated = { ...calls, selectNotificationAttempt: (state: Parameters<typeof selectNotificationAttempt>[0], now: typeof clock) =>
      held ? { state, attempts: [], abortRequests: [], diagnostics: [] } : selectNotificationAttempt(state, now) };
    // The restored root's saves can be held at open (the separate delayed acknowledgement below).
    const files = nodeCheckpointFileSystem();
    let gate: Promise<void> | null = null;
    const notices = manualAdapter();
    const h = harnessedRoot(settings, linkedUnitCodecs, { notificationAdapter: notices.adapter, runtimeCalls: gated, clock: () => clock });
    const restored = harnessedRoot(settings, linkedUnitCodecs, { notificationAdapter: notices.adapter, runtimeCalls: gated, clock: () => clock,
      checkpointFileSystem: { ...files, open: async (path) => { await park(gate); return files.open(path); } } });
    try {
      await startHarness(h, "o07", clock, false);
      expect(h.root.state.notificationProbeComplete).toBe(false);
      await submit(h, eewEnvelope("o07", clock));
      expect(h.root.state.notificationChannels.desktop.kind).toBe("idle");
      h.root.dispatch({ kind: "notificationProbeCompleted", channels: testNotificationChannels, clock });
      await h.settle();
      const original = h.unit("U-E").intents;
      expect(original).toHaveLength(2);
      await h.root.driveCheckpoint();
      await h.settle();
      expect(h.root.state.mirror["U-E"].persistence.kind).toBe("saved");
      expect(h.unit("U-E").intents).toEqual(original);
      clock = at(500);
      await startHarness(restored, "restored", clock, false);
      expect(restored.unit("U-E").intents).toEqual(original);
      expect(restored.root.state.notificationProbeComplete).toBe(false);
      expect(Object.values(restored.root.state.notificationDeadlines.desktop)[0]).toEqual({ retryAtMonotonicMs: 500, expiresAtMonotonicMs: 15_000 });
      clock = { wallTimeMs: at(-500).wallTimeMs, monotonicMs: 550 };
      restored.root.tick(clock);
      await restored.settle();
      expect(notices.runs).toEqual([]);
      restored.root.dispatch({ kind: "notificationProbeCompleted", channels: testNotificationChannels, clock });
      await restored.settle();
      expect(Object.values(restored.root.state.notificationDeadlines.desktop)[0]).toEqual({ retryAtMonotonicMs: 500, expiresAtMonotonicMs: 15_000 });
      // Separate fault: grant the selected generation's save but hold its acknowledgement while the adapter result arrives.
      // The selection's adoption saves at once (P3-UWR-AC03), so the gate comes before it (AC10(7)).
      let release!: () => void;
      gate = new Promise<void>((resolve) => { release = resolve; });
      held = false;
      restored.root.tick(clock);
      await restored.settle();
      // P3-NL-AC07 (1)(3): 予約は採った世代の保存の ack を待ち、ack が返らなければ U-E は待ち始めから 1,000 ms（DLV-01）で adapter を呼ぶ。
      expect(notices.runs).toEqual([]);
      clock = { wallTimeMs: clock.wallTimeMs, monotonicMs: 1_550 };
      restored.root.tick(clock);
      await restored.settle();
      const attempt = notices.runs[0].attempt;
      const startedCount = notices.runs.length;
      expect(attempt.expiresAt).toBe(original[0].expiresAt);
      const delayed = restored.root.checkpoint.grantOf("U-E")?.grantId;
      await restored.settle();
      expect(restored.root.checkpoint.grantOf("U-E")).not.toBeNull();
      expect(restored.root.state.mirror["U-E"].persistence.kind).not.toBe("saved");
      clock = { wallTimeMs: at(600).wallTimeMs, monotonicMs: 1_600 };
      // P3-NL-AC06 (2): 再試行するのは起動しなかった試行（notStarted）。起動した後の失敗は通知したか不明で終端になる。
      notices.finish({ kind: "failed", reason: "notStarted",
        attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock });
      await restored.settle();
      const deadline = restored.root.state.notificationDeadlines[attempt.channel][JSON.stringify(["U-E", attempt.intentId])];
      expect(deadline).toEqual({ retryAtMonotonicMs: 2_600, expiresAtMonotonicMs: 15_000 });
      release();
      await restored.settle();
      expect(restored.newDone().map((reply) => reply.grantId)).toContain(delayed);
      clock = { wallTimeMs: at(-1_000).wallTimeMs, monotonicMs: 2_599 };
      restored.root.tick(clock);
      await restored.settle();
      expect(notices.runs).toHaveLength(startedCount);
      expect(restored.root.state.notificationDeadlines[attempt.channel][JSON.stringify(["U-E", attempt.intentId])]).toEqual(deadline);
      clock = { wallTimeMs: original[0].expiresAt, monotonicMs: 2_600 };
      restored.root.tick(clock);
      await restored.settle();
      expect(notices.runs).toHaveLength(startedCount);
      expect(mapSize(restored.root.state)).toBe(0);
      expect(restored.unit("U-E").intents).toEqual([]);
    } finally {
      await h.root.diagnostics.flush(); await restored.root.diagnostics.flush();
    }
  });

  it("T05 contractBoundary: every WAV uses the same normalization multiplier and sound operation/domain boundaries hold", async () => {
    const files = readdirSync("reconstruction/assets/sounds").filter(file => file.endsWith(".wav"));
    expect(files).toHaveLength(21); // 分野 × 段の 20 本と、最終報で鳴らす警報の音（P4-EFS-T05）
    let multiplier: number | undefined, peak = 0;
    // Independent first-note sample from sound-design-system: before a second hit and before release.
    // One multiplier is inferred once, then checked across all domains/levels (individual normalization fails).
    for (const [domain, root] of Object.entries({ weather: 261.63, volcano: 392, "earthquake-eew": 523.25, tsunami: 698.46 })) {
      for (const level of ["normal", "info", "warning", "critical", "cancel"] as const) {
        const bytes = readFileSync(`reconstruction/assets/sounds/${domain}-${level}.wav`);
        expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
        expect(resolveSoundAsset({ domain, level })).toBe(`reconstruction/assets/sounds/${domain}-${level}.wav`);
        const chord = domain === "tsunami" ? [0, 1, 6] : [0, 3, 7];
        const notes = level === "normal" ? [0] : level === "info" ? [-3] : level === "cancel" ? [7]
          : level === "critical" ? chord.map(n => n + (domain === "weather" ? 13 : 12)) : chord;
        const gain = { normal: .8, info: .5, warning: .9, critical: 1, cancel: .6 }[level];
        const decay = level === "critical" ? 14 : level === "cancel" ? 8 : 9;
        const t = 400 / 44100;
        const raw = notes.reduce((sum, n) => { const phase = 2 * Math.PI * root * 2 ** (n / 12) * t;
          return sum + Math.sin(phase) + .25 * Math.sin(2 * phase); }, 0) / notes.length * gain * Math.exp(-decay * t);
        const pcm = bytes.readInt16LE(44 + 400 * 2);
        multiplier ??= pcm / raw;
        expect(Math.abs(pcm - raw * multiplier)).toBeLessThan(2);
        for (let i = 44; i < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
      }
    }
    expect(peak).toBe(Math.round(32767 * 10 ** (-3 / 20)));
    expect(resolveSoundAsset({ domain: "unknown", level: "critical" })).toBeNull();
    const d = await delivery(at(0));
    await d.seeds.weather(d.h, { ...d.h.unit("U-W"), intents: (["training", "test"] as const).map(operation => ({ ...notice(operation, "sound"), operation })) });
    await d.tick(at(0));
    expect(d.started(0)).toEqual([]);
  });
});

// 普通の音と同じ長さでないと、後ろで待つ別の地震の警報や大津波警報が鳴らない列が出る（P4-EFS-D-LENGTH）。
it("P4-EFS-T05 contractBoundary / AC01 (6): the final-report warning sound is the warning sound cut to the length of the normal sound", () => {
  const [cut, critical, normal] = ["critical-final", "critical", "normal"].map((name) => readFileSync(`reconstruction/assets/sounds/earthquake-eew-${name}.wav`));
  expect([cut.length, cut.subarray(0, 44).equals(normal.subarray(0, 44))]).toEqual([normal.length, true]);
  const count = (cut.length - 44) / 2, off: number[] = [];
  for (let i = 0; i < count; i++) if (cut.readInt16LE(44 + i * 2) !== Math.round(critical.readInt16LE(44 + i * 2) * Math.min(1, (count - 1 - i) / 220))) off.push(i);
  expect(off).toEqual([]);
});

// P3-NL-T04 (e)（P3-NL-AC06 (2)）: notStarted は再試行（lastAttempt failed）。sound の起動した後の失敗・timeout・上位群の中断は 1 回だけ
// 鳴らし直し（replayed、期限は終わった時＋元の長さ）、鳴らし直しも同じに終わると通知したか不明で終端。desktop は上位群の中断だけを出し直す。
it("P3-NL-T04 contractBoundary / AC06 (e): notStarted retries, a started sound replays once, then the outcome is unknown", () => {
  const end = (intent: NotificationIntent, result: (attempt: NotificationAttempt) => NotificationResult) => {
    const deadline = { [JSON.stringify([intent.unit, intent.id])]: { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e12 } };
    const selected = selectNotificationAttempt({ intents: [intent], channels: { desktop: { kind: "idle" }, sound: { kind: "idle" } },
      deadlines: { desktop: intent.channel === "desktop" ? deadline : {}, sound: intent.channel === "sound" ? deadline : {} } }, at(0));
    return applyNotificationResult(selected.state, result(selected.attempts[0]), at(1_000));
  };
  const of = (attempt: NotificationAttempt) => ({ attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: at(1_000) });
  const sound = notice("s", "sound"), desktop = notice("d", "desktop");
  expect(end(sound, (attempt) => ({ kind: "failed", reason: "notStarted", ...of(attempt) })).state.intents[0])
    .toMatchObject({ disposition: "pending", lastAttempt: "failed", replayed: false, expiresAt: sound.expiresAt });
  const unknown = (step: ReturnType<typeof end>) => [step.state.intents[0].disposition, step.diagnostics.some((item) => item.reason === "notificationOutcomeUnknown")];
  for (const result of [(attempt: NotificationAttempt): NotificationResult => ({ kind: "failed", reason: "adapterRejected", ...of(attempt) }),
    (attempt: NotificationAttempt): NotificationResult => ({ kind: "timeout", stopped: true, ...of(attempt) }),
    (attempt: NotificationAttempt): NotificationResult => ({ kind: "aborted", reason: "higherPriority", stopped: true, ...of(attempt) })]) {
    const replay = end(sound, result).state.intents[0];
    expect(replay).toMatchObject({ disposition: "pending", lastAttempt: "failed", replayed: true, expiresAt: at(1_000).wallTimeMs + 60_000 });
    expect(unknown(end(replay, result))).toEqual(["expired", true]);
  }
  expect(unknown(end(desktop, (attempt) => ({ kind: "failed", reason: "adapterRejected", ...of(attempt) })))).toEqual(["expired", true]);
  // 上位の群が止めた desktop だけは、期限を延ばさず何度でも出し直す。止めた事を確かめられない時と、止める前に届いていた時は出し直さない。
  const aborted = (stopped: boolean) => (attempt: NotificationAttempt): NotificationResult => ({ kind: "aborted", reason: "higherPriority", stopped, ...of(attempt) });
  const again = end(desktop, aborted(true)).state.intents[0];
  for (const intent of [again, end(again, aborted(true)).state.intents[0]])
    expect(intent).toMatchObject({ disposition: "pending", lastAttempt: "failed", replayed: false, expiresAt: desktop.expiresAt, nextAttemptAt: at(1_000).wallTimeMs });
  expect(unknown(end(desktop, aborted(false)))).toEqual(["expired", true]);
  const running = selectNotificationAttempt({ intents: [desktop], channels: { desktop: { kind: "idle" }, sound: { kind: "idle" } },
    deadlines: { desktop: { [key(desktop)]: { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e12 } }, sound: {} } }, at(0));
  const attempt = running.attempts[0];
  const stopping = { ...running.state, channels: { ...running.state.channels, desktop: { kind: "stopping" as const, attempt, cause: "higherPriority" as const, stopByMonotonicMs: 2_000 } } };
  expect(applyNotificationResult(stopping, { kind: "delivered", ...of(attempt) }, at(1_000)).state.intents[0].disposition).toBe("expired");
});

// P4-NQ-T03 契約境界（P4-NQ-AC03 (1)(2)）: 同じ群の中では通常運用の最も重い段が先。群の順・訓練の扱い・止めない事は変わらない。
it("P4-NQ-T03 contractBoundary / AC03: a normal critical goes first inside its group, below the upper groups, and stops nothing", () => {
  const item = (id: string, level: NotificationLevel, expires: number, patch: Partial<NotificationIntent> = {}): NotificationIntent => ({ ...notice(id),
    payload: { domain: "weather", level, title: id, body: id }, expiresAt: at(expires).wallTimeMs, ...patch });
  const select = (intents: readonly NotificationIntent[], desktop: NotificationDeliveryState["channels"]["desktop"] = { kind: "idle" }) =>
    selectNotificationAttempt({ intents, channels: { desktop, sound: { kind: "idle" } }, deadlines: { sound: {},
      desktop: Object.fromEntries(intents.map((intent) => [key(intent), { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e9 }])) } }, at(0));
  const order = (intents: readonly NotificationIntent[]): string[] => {
    const picked = select(intents).attempts[0]?.intentId;
    return picked == null ? [] : [picked, ...order(intents.filter((intent) => intent.id !== picked))];
  };
  const normal = item("normal", "normal", 100_000), critical = item("critical", "critical", 200_000);
  expect(order([normal, item("cancel", "cancel", 150_000), item("training", "critical", 50_000, { operation: "training" }), critical]))
    .toEqual(["critical", "training", "normal", "cancel"]);
  expect(order([critical, item("tsunami", "warning", 300_000, { unit: "U-T", priorityGroup: "normalTsunamiEmergency" })])).toEqual(["tsunami", "critical"]);
  const running = select([normal]).state;
  expect(select([...running.intents, critical], running.channels.desktop)).toMatchObject({ attempts: [], abortRequests: [], state: { channels: running.channels } });
  // 待ちが一杯の時（AC03 (3)、総合レビュー）: 最も重い 2 件が入るように、出し始めた軽い物が外れる。単独で入らない最も重い通知は入らず、軽い物はそのまま残る。
  const bytes = (intent: NotificationIntent) => Buffer.byteLength(JSON.stringify(intent));
  const sized = (id: string, level: NotificationLevel, size: number, patch: Partial<NotificationIntent> = {}) =>
    item(id, level, 200_000, { payload: { domain: "weather", level, title: id, body: "x".repeat(size) }, ...patch });
  const waiting = [sized("started", "normal", 75_000, { lastAttempt: "started" }), normal];
  const pair = (size: number) => [sized("a", "critical", size), sized("b", "critical", size)];
  expect(fitPending(waiting, new Set(), pair(60_000), bytes)).toEqual({ intents: [normal, ...pair(60_000)], admitted: pair(60_000), dropped: 1 });
  expect(fitPending(waiting, new Set(), pair(150_000), bytes)).toEqual({ intents: waiting, admitted: [], dropped: 2 });
  // 出し始めた最も重い物は、期限の早い最も重い物が来ても外さない。
  const sounding = sized("started", "critical", 75_000, { lastAttempt: "started" }), early = pair(60_000).map((intent) => ({ ...intent, expiresAt: at(1_000).wallTimeMs }));
  expect(fitPending([sounding], new Set(), early, bytes)).toEqual({ intents: [sounding], admitted: [], dropped: 2 });
});

// P4-NC-T09 契約境界（P4-NC-AC07 (2)）: 全部の分野を緊急の印つき・最も重い段・その分野の音の種類の名前で渡しても、上の群は通常の緊急地震速報と津波だけ。
// 地震と南海トラフは音の種類の名前が緊急地震速報と同じで、前は地震の通知が緊急地震速報の群に入り、鳴っている津波の緊急を止めた。
it("P4-NC-T09 contractBoundary / AC07 (2): only normal U-E and U-T reach the upper groups, whatever the unit, the sound domain or the training", () => {
  const rows: Readonly<Record<RuntimeUnitId, readonly [NotificationDomain, NotificationPriorityGroup]>> = {
    "U-E": ["earthquake-eew", "normalEew"], "U-W": ["weather", "other"], "U-F": ["weather", "other"], "U-T": ["tsunami", "normalTsunamiEmergency"],
    "U-Q": ["earthquake-eew", "other"], "U-N": ["earthquake-eew", "other"], "U-V": ["volcano", "other"], "U-L": ["weather", "other"],
    "U-R": ["weather", "other"], "U-B": ["weather", "other"], "U-M": ["weather", "other"], "U-Y": ["weather", "other"] };
  const picked = (unit: RuntimeUnitId, operation: NotificationIntent["operation"]) => {
    const item: NotificationIntent = { ...notice(unit), unit, operation, payload: { domain: rows[unit][0], level: "critical", title: unit, body: unit },
      ...freshState(unit, operation, true) };
    return selectNotificationAttempt({ intents: [item], channels: { desktop: { kind: "idle" }, sound: { kind: "idle" } },
      deadlines: { desktop: { [key(item)]: { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e9 } }, sound: {} } }, at(0)).attempts.map((attempt) => attempt.priorityGroup);
  };
  expect(runtimeUnits.map((unit) => [unit, picked(unit, "normal"), picked(unit, "training")]))
    .toEqual(runtimeUnits.map((unit) => [unit, [rows[unit][1]], ["other"]]));
});
