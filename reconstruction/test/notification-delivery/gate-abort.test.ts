import { promises as fs, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClockReading, NotificationResult, RuntimeInput, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import { createNotificationGate } from "../../src/cli/notification-gate";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { envelope, harnessedRoot as ownedRoot, idleChannels, manualAdapter, seeded, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { vtse41 } from "../tsunami-unit/tsunami-fixture";
import { at, calls, notice } from "./delivery-fixture";

// TEST-PATH (2): 製品の publisher と in-process の owner（P4-NOTIFY-GATE-ABORT-001）。
const paths: string[] = [], roots: Harness["root"][] = [];
const harnessedRoot = (...args: Parameters<typeof ownedRoot>) => { const h = ownedRoot(...args); roots.push(h.root); return h; };
// 診断の sink の書き出しを待ってから消す（settle() は sink を待たない）。
afterEach(async () => { for (const root of roots.splice(0)) await root.diagnostics.flush(); for (const path of paths.splice(0)) await fs.rm(path, { recursive: true, force: true }); });

async function settings() {
  const path = await fs.mkdtemp(join(tmpdir(), "fleq-nga-"));
  paths.push(path);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"),
    legacyStateDirectory: join(path, "legacy"), diagnosticDirectory: join(path, "diagnostics") } as const;
}

let sequence = 0;
const EEW_A = "20990101000001", EEW_B = "20990101000002";
// 凍結の A4 の EEW（37_01_01）を、指定の EventID の予報（区分 30）か警報（区分 31 のまま）にする。
function eewReport(runId: string, clock: ClockReading, eventId: string, kind: "forecast" | "warning", serial: number) {
  let xml = readFileSync("test/fixtures/37_01_01_240613_VXSE43.xml", "utf8");
  if (kind === "forecast") xml = xml.replace(/<Code>31<\/Code>/g, "<Code>30</Code>").replace(/<Code>1[0-9]<\/Code>/g, "<Code>00</Code>");
  xml = xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`).replace(/<Serial>[^<]*<\/Serial>/, `<Serial>${serial}</Serial>`)
    .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${new Date(clock.wallTimeMs).toISOString()}</ReportDateTime>`);
  return envelope(runId, "VXSE45", `nga-eew#${++sequence}`, Buffer.from(xml), clock, sequence);
}
// 千葉県内房の大津波警報（311、区分 52 → critical）。
function tsunamiReport(runId: string, clock: ClockReading) {
  const xml = vtse41({ eventId: "20990101000011", at: new Date(clock.wallTimeMs).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind: "52" }] });
  return envelope(runId, "VTSE41", `nga-tsunami#${++sequence}`, Buffer.from(xml), clock, sequence);
}

type Channels = Extract<RuntimeInput, { kind: "notificationProbeCompleted" }>["channels"];

async function runtime(gateSettings: NotificationSettings | null, options: Readonly<{ channels?: Channels; seeds?: ReturnType<typeof seeded>;
  config?: Awaited<ReturnType<typeof settings>>; probeLater?: boolean }> = {}) {
  let now = at(-100);
  const notices = manualAdapter();
  const config = options.config ?? await settings();
  const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notices.adapter,
    ...(options.seeds == null ? {} : { runtimeCalls: { ...calls, units: options.seeds.units } }),
    ...(gateSettings == null ? {} : { notificationGate: createNotificationGate(gateSettings, () => now) }) });
  await startHarness(h, "nga", now, false);
  const probe = async (time: ClockReading) => { now = time; h.root.dispatch({ kind: "notificationProbeCompleted", channels: options.channels ?? idleChannels, clock: now }); await h.settle(); };
  if (options.probeLater !== true) await probe(now);
  return { h, notices, config, probe,
    async send(time: ClockReading, ...inputs: ((runId: string, clock: ClockReading) => ReturnType<typeof envelope>)[]) {
      now = time; await submit(h, ...inputs.map((input) => input(h.root.state.runId, time)));
    },
    async finish(attempt: NotificationAttempt, time: ClockReading, kind: "delivered" | "aborted" | "failed" = "delivered") {
      now = time;
      const ids = { attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: time };
      const result: NotificationResult = kind === "delivered" ? { kind, ...ids } : kind === "failed" ? { kind, reason: "adapterError", ...ids }
        : { kind, reason: "higherPriority", stopped: true, ...ids };
      notices.finish(result);
      await h.settle();
    },
    // 次の評価（設定を変えた後の選択）。
    async tick(time: ClockReading) { now = time; h.root.tick(time); await h.settle(); },
    started: (unit: string) => notices.runs.map((run) => run.attempt).filter((attempt) => attempt.unit === unit),
    // owner へ送った intent の更新（予約の started、結果・門の delivered、失効の expired）。
    updates: (unit: string) => h.sent.flatMap((item) => item.request.kind === "intentUpdate" && item.request.unit === unit ? item.request.updates : []),
    async diagnostics(reason: string) { await h.root.diagnostics.flush(); return (await h.root.readDiagnostics({ limit: 100 })).records.filter((item) => item.reason === reason); },
  };
}
type Runtime = Awaited<ReturnType<typeof runtime>>;

const off = (): NotificationSettings => ({ notify: { eew: false }, sound: true, mute: null, version: 1 });
const muted = (endsAtMonotonicMs: number | null): NotificationSettings =>
  ({ notify: {}, sound: true, mute: { endsAtMonotonicMs, until: null, rules: [{ category: "tsunami", level: "critical" }] }, version: 1 });
const forecast = (eventId: string, serial = 1) => (id: string, clock: ClockReading) => eewReport(id, clock, eventId, "forecast", serial);

// AC01 の場面: 大津波警報の試行を adapter まで進めた後に EventID A の予報、続けて A の警報。
async function tsunamiThenEew(r: Runtime) {
  await r.send(at(0), tsunamiReport);
  const tsunami = r.started("U-T");
  expect(tsunami.map((attempt) => [attempt.channel, attempt.payload.level])).toEqual([["desktop", "critical"], ["sound", "critical"]]);
  await r.send(at(100), forecast(EEW_A));
  await r.send(at(1_200), (id, clock) => eewReport(id, clock, EEW_A, "warning", 2));
  return tsunami;
}

// AC01 の期待: 大津波警報は中断されず結果どおりに終わり、EEW は adapter を通らずに delivered で終わる。count は止めた段（category 2・mute 3）。
async function expectTsunamiUntouched(r: Runtime, tsunami: readonly NotificationAttempt[], count: number) {
  expect(r.notices.aborts).toEqual([]);
  expect(r.started("U-E")).toEqual([]);
  for (const attempt of tsunami) await r.finish(attempt, at(2_000));
  expect(r.updates("U-T").filter((update) => update.disposition === "delivered").map((update) => update.id).sort())
    .toEqual(tsunami.map((attempt) => attempt.intentId).sort());
  expect(await r.diagnostics("notificationOutcomeUnknown")).toEqual([]);
  const ended = r.updates("U-E").filter((update) => update.disposition === "delivered");
  expect(ended).toHaveLength(4);
  expect(r.updates("U-E").filter((update) => update.lastAttempt === "started")).toEqual([]);
  const suppressed = await r.diagnostics("notificationSuppressed");
  expect(suppressed).toHaveLength(ended.length);
  for (const line of suppressed) expect(line).toMatchObject({ level: "INFO", component: "host", unit: "U-E", count });
  expect(suppressed.some((line) => "attemptId" in line)).toBe(false);
}

describe("P4-NOTIFY-GATE-ABORT-001 外へ出ない上の群の通知は選択の前に終わり、下の群の試行を中断しない", () => {
  // 実不具合（台帳 201、外部レポートの B1）: notify eew off で EEW が大津波警報の試行を中断していた。
  it("P4-NGA-T01 regression / AC01: notify eew off の EEW は大津波警報の試行を中断せず、adapter を通らずに delivered で終わる", async () => {
    const r = await runtime(off());
    await expectTsunamiUntouched(r, await tsunamiThenEew(r), 2);
  });

  // 受入条件 AC01 の場面 2（mute の段）。
  it("P4-NGA-T02 acceptance / AC01: mute tsunami:critical でも同じに終わる（段は mute）", async () => {
    const r = await runtime(muted(null));
    await expectTsunamiUntouched(r, await tsunamiThenEew(r), 3);
  });

  // 受入条件 AC02 (1)(3): 設定で外へ出る EEW と門の無い起動は今どおり中断する（P2-A7-IR03）。
  it.each([["設定を変えていない門", { notify: {}, sound: true, mute: null, version: 0 } satisfies NotificationSettings], ["門なし", null]] as const)(
    "P4-NGA-T03 acceptance / AC02: %s では EEW が大津波警報の両方の試行を中断して adapter に届く", async (_name, gate) => {
      const r = await runtime(gate);
      await r.send(at(0), tsunamiReport);
      const tsunami = r.started("U-T");
      await r.send(at(100), forecast(EEW_A));
      expect(r.notices.aborts.sort()).toEqual(tsunami.map((attempt) => attempt.attemptId).sort());
      for (const attempt of tsunami) await r.finish(attempt, at(150), "aborted");
      expect(r.started("U-E").map((attempt) => attempt.channel).sort()).toEqual(["desktop", "sound"]);
    });

  // 契約境界 AC03 (1)(4)(5)。
  it("P4-NGA-T04 contractBoundary / AC03: 下の群も中断しない・答えは intent ごと・failing を下ろす", async () => {
    // (1) notify eew off: 気象の音（群 other）へ EEW と大津波警報が同時に届くと、気象の音は大津波警報で中断され、EEW は adapter を通らない。
    const seeds = seeded(calls.units);
    const weather = await runtime(off(), { seeds });
    await seeds.weather(weather.h, { ...weather.h.unit("U-W"), intents: [notice("lower-sound", "sound", at(-100).wallTimeMs)] });
    const lower = weather.started("U-W");
    expect(lower.map((attempt) => attempt.channel)).toEqual(["sound"]);
    await weather.send(at(100), forecast(EEW_A), tsunamiReport);
    expect(weather.notices.aborts).toEqual([lower[0].attemptId]);
    await weather.finish(lower[0], at(150), "aborted");
    expect(weather.started("U-T").map((attempt) => attempt.channel).sort()).toEqual(["desktop", "sound"]);
    expect(weather.started("U-E")).toEqual([]);

    // (4) sound off: EEW のデスクトップは外へ出るので大津波警報のデスクトップを中断し、EEW の音は adapter を通らない。
    const sound = await runtime({ notify: {}, sound: false, mute: null, version: 1 });
    await sound.send(at(0), tsunamiReport);
    const desktop = sound.started("U-T");
    expect(desktop.map((attempt) => attempt.channel)).toEqual(["desktop"]);
    await sound.send(at(100), forecast(EEW_A));
    expect(sound.notices.aborts).toEqual([desktop[0].attemptId]);
    await sound.finish(desktop[0], at(150), "aborted");
    expect(sound.started("U-E").map((attempt) => attempt.channel)).toEqual(["desktop"]);

    // (5) 音の channel が failing の時、オフの EEW の音が選択の前に終わると failing が下りる。
    const failSeeds = seeded(calls.units);
    const failing = await runtime(off(), { seeds: failSeeds });
    await failSeeds.weather(failing.h, { ...failing.h.unit("U-W"), intents: [notice("lower-sound", "sound", at(-100).wallTimeMs)] });
    await failing.finish(failing.started("U-W")[0], at(50), "failed");
    // channelFailing は publisher の private な欄で、表示の射影を組まずに直に読む。
    expect(failing.h.root["channelFailing"].sound).toBe(true);
    await failing.send(at(100), forecast(EEW_A));
    expect(failing.updates("U-E").filter((update) => update.disposition === "delivered")).toHaveLength(2);
    expect(failing.h.root["channelFailing"].sound).toBe(false);
  });

  // 受入条件 AC04 (a)〜(d): オフの間に届いた EEW は、設定を戻した後の選択でも試行が終わった後の選択でも adapter に届かない。
  it.each([
    ["(a) notify eew を戻す", off(), (s: NotificationSettings) => { s.notify.eew = true; s.version += 1; }],
    ["(b) mute が時間で明ける", muted(3_000), () => {}],
    ["(c) EventID A と B", off(), (s: NotificationSettings) => { s.notify.eew = true; s.version += 1; }],
    ["(d) A が鳴っている間にオフにして B", { notify: {}, sound: true, mute: null, version: 0 } satisfies NotificationSettings,
      (s: NotificationSettings) => { s.notify.eew = true; s.version += 1; }],
    ["(a) A の予約の返事を待つ間にオフにして戻す", { notify: {}, sound: true, mute: null, version: 0 } satisfies NotificationSettings,
      (s: NotificationSettings) => { s.notify.eew = true; s.version += 1; }],
  ] as const)("P4-NGA-T05 acceptance / AC04: %s", async (name, initial, turnOn) => {
    const gate: NotificationSettings = { ...initial, notify: { ...initial.notify } };
    const r = await runtime(gate);
    let running: NotificationAttempt[];
    if (name.includes("予約")) {
      // 予約（lastAttempt started）の返事を owner から publisher へ渡さずに止める。
      const unhold = r.h.hold((_place, reply) => reply.kind === "intentUpdateDone");
      await r.send(at(0), forecast(EEW_A));
      const reserved = r.updates("U-E").filter((update) => update.lastAttempt === "started").map((update) => update.id).sort();
      expect(reserved).toHaveLength(2);
      gate.notify.eew = false; gate.version += 1;
      await r.tick(at(500));
      // 返事を待つ間は終えない（mirror の attempts・lastAttempt が owner より古い）。
      expect(r.updates("U-E").filter((update) => update.disposition === "delivered")).toEqual([]);
      unhold();
      r.h.release();
      await r.h.settle();
      // 返事の後の選択で終え、adapter は呼ばない。
      expect(r.updates("U-E").filter((update) => update.disposition === "delivered").map((update) => update.id).sort()).toEqual(reserved);
      running = [];
    } else if (name.startsWith("(d)")) {
      await r.send(at(0), forecast(EEW_A));
      running = r.started("U-E");
      expect(running.map((attempt) => attempt.channel).sort()).toEqual(["desktop", "sound"]);
      gate.notify.eew = false; gate.version += 1;
      await r.send(at(2_000), forecast(EEW_B));
    } else {
      await r.send(at(0), tsunamiReport);
      running = r.started("U-T");
      await r.send(at(100), forecast(EEW_A));
      if (name.startsWith("(c)")) await r.send(at(200), forecast(EEW_B));
    }
    turnOn(gate);
    await r.tick(at(3_000));
    for (const attempt of running) await r.finish(attempt, at(4_000));
    await r.tick(at(5_000));
    expect(r.notices.aborts).toEqual([]);
    expect(r.notices.runs.map((run) => run.attempt.attemptId).sort()).toEqual(running.map((attempt) => attempt.attemptId).sort());
    if (running.length !== 0) expect(r.updates(running[0].unit).filter((update) => update.disposition === "delivered").map((update) => update.id).sort())
      .toEqual(expect.arrayContaining(running.map((attempt) => attempt.intentId)));
  });

  // 実不具合の再発防止 P4-NTS-T07（P4-NTS-AC10、配送 9 の総合レビューの P1-1）: 門が止めた知らせは届いていないので、戻した後の同じ中身の続報が 1 組を作る。
  it.each([
    ["mute の間の大津波警報（選択の前に終わる）", "52", { mute: { endsAtMonotonicMs: null, until: null, rules: [] } }],
    ["mute の間の津波注意報（試行の時に止まる）", "62", { mute: { endsAtMonotonicMs: null, until: null, rules: [] } }],
    ["津波の通知を切った間の大津波警報", "52", { notify: { tsunami: false } }],
    ["sound off の間の津波注意報（音だけが止まる）", "62", { sound: false }],
  ] as const)("P4-NTS-T07 regression / P4-NTS-AC10: %s", async (_name, kind, off) => {
    const gate: NotificationSettings = { notify: {}, sound: true, mute: null, version: 1, ...off };
    const r = await runtime(gate);
    const report = (runId: string, clock: ClockReading) => envelope(runId, "VTSE41", `nts-tsunami#${++sequence}`,
      Buffer.from(vtse41({ eventId: "20990101000011", at: new Date(clock.wallTimeMs).toISOString(), areas: [{ code: "311", name: "千葉県内房", kind }] })), clock, sequence);
    // host の包みは、門が止めた試行を子を作らずに delivered で返す。
    const send = async (ms: number) => {
      const before = r.started("U-T").length;
      await r.send(at(ms), report);
      const made = r.started("U-T").slice(before);
      for (const attempt of made) await r.finish(attempt, at(ms + 100));
      return made.map((attempt) => `${attempt.channel}:${attempt.payload.level}`);
    };
    await send(0);
    expect([r.updates("U-T").filter((update) => update.disposition === "delivered").length, r.h.root.state.mirror["U-T"].pendingIntents]).toEqual([2, []]);
    Object.assign(gate, { notify: {}, sound: true, mute: null, version: 2 });
    expect(await send(4 * 60_000)).toEqual(["desktop:normal", "sound:normal"]);
    expect(await send(8 * 60_000)).toEqual([]);
  });

  // 契約境界 AC04 (e): オンに戻した後の新しい intent（A の警報）は外へ出るので、今どおり大津波警報を中断して出る。
  it("P4-NGA-T07 contractBoundary / AC04 (e): オンに戻した後の A の警報は大津波警報を中断して adapter に届く", async () => {
    const gate = off();
    const r = await runtime(gate);
    await r.send(at(0), tsunamiReport);
    const tsunami = r.started("U-T");
    await r.send(at(100), forecast(EEW_A));
    gate.notify.eew = true; gate.version += 1;
    await r.tick(at(3_000));
    expect(r.notices.aborts).toEqual([]);
    await r.send(at(4_000), (id, clock) => eewReport(id, clock, EEW_A, "warning", 2));
    expect(r.notices.aborts.sort()).toEqual(tsunami.map((attempt) => attempt.attemptId).sort());
    for (const attempt of tsunami) await r.finish(attempt, at(4_050), "aborted");
    expect(r.started("U-E").map((attempt) => attempt.channel).sort()).toEqual(["desktop", "sound"]);
  });

  // 契約境界 AC03 (1)・AC04 (i): 候補に入らない intent は選択の前に終えない。
  it("P4-NGA-T08 contractBoundary / AC03・AC04: unavailable の音と時計の確かめを待つ復元の EEW は終えず、probe の前のオフの EEW は終える", async () => {
    // (1) 音の backend が無い起動: オフの EEW のデスクトップは終わり、音は今どおり期限で終わる。
    const r = await runtime(off(), { channels: { desktop: { kind: "idle" }, sound: { kind: "unavailable", reason: "backendMissing" } } });
    await r.send(at(100), forecast(EEW_A));
    expect(r.updates("U-E").map((update) => [update.disposition, update.lossReason])).toEqual([["delivered", null]]);
    expect(r.h.root.state.mirror["U-E"].pendingIntents.map((intent) => intent.channel)).toEqual(["sound"]);
    await r.tick(at(20_000));
    expect(r.updates("U-E").map((update) => [update.disposition, update.lossReason])).toEqual([["delivered", null], ["expired", "notificationExpired"]]);

    // (3) probe の前に届いたオフの EEW は probe を待たずに終わり、probe の前にオンへ戻しても probe の後に adapter に届かない。
    const gateBefore = off();
    const early = await runtime(gateBefore, { probeLater: true });
    await early.send(at(100), forecast(EEW_A));
    expect(early.updates("U-E").filter((update) => update.disposition === "delivered")).toHaveLength(2);
    gateBefore.notify.eew = true; gateBefore.version += 1;
    await early.probe(at(3_000));
    expect(early.notices.runs).toEqual([]);

    // (2) 時計の確かめを待つ間（held）の復元の EEW は終わらず、その間にオンにすると確かめの後の選択で adapter に届く。
    const config = await settings();
    const before = await runtime(null, { config, channels: { desktop: { kind: "unavailable", reason: "backendMissing" }, sound: { kind: "unavailable", reason: "backendMissing" } } });
    await before.send(at(100), forecast(EEW_A));
    await before.h.root.driveCheckpoint();
    await before.h.settle();
    expect(before.h.root.state.mirror["U-E"].pendingIntents).toHaveLength(2);
    await before.h.root.diagnostics.flush();
    const gate = off(), basis = { value: "awaiting" as WallBasis };
    let now = at(1_000);
    const notices = manualAdapter();
    const h = harnessedRoot(config, linkedUnitCodecs, { clock: () => now, notificationAdapter: notices.adapter, wallBasis: () => basis.value,
      notificationGate: createNotificationGate(gate, () => now) });
    await startHarness(h, "nga-held", now);
    const restored = h.root.state.mirror["U-E"].pendingIntents.map((intent) => intent.id);
    expect(restored).toHaveLength(2);
    expect([notices.runs.length, h.sent.filter((item) => item.request.kind === "intentUpdate").length]).toEqual([0, 0]);
    gate.notify.eew = true; gate.version += 1;
    basis.value = "verified";
    now = at(2_000);
    h.root.tick(now);
    await h.settle();
    expect(notices.runs.map((run) => run.attempt.intentId).sort()).toEqual([...restored].sort());
  });

  // 受入条件 AC04 (g): 選択の前に終えた EEW は、保存の後に起こし直しても戻らない。
  it("P4-NGA-T09 acceptance / AC04 (g): 終えた EEW の保存の後に、オンの門で起こし直しても adapter に届かない", async () => {
    const r = await runtime(off());
    await r.send(at(100), forecast(EEW_A));
    expect(r.updates("U-E").filter((update) => update.disposition === "delivered")).toHaveLength(2);
    await r.h.root.driveCheckpoint();
    await r.h.settle();
    const persistence = r.h.root.state.mirror["U-E"].persistence;
    expect(persistence.savedGeneration).toBe(persistence.currentGeneration);
    await r.h.root.shutdownRuntime(0, at(500));
    await r.h.root.diagnostics.flush();
    const next = await runtime({ notify: {}, sound: true, mute: null, version: 0 }, { config: r.config });
    expect(next.h.root.state.mirror["U-E"].pendingIntents).toEqual([]);
    await next.tick(at(1_000));
    expect(next.notices.runs).toEqual([]);
  });
});
