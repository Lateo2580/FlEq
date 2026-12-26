import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClockReading, NotificationResult } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import type { TsunamiIntent, TsunamiUnitState, TsunamiUnitStep } from "../../contracts/p3-tsunami-unit.types";
import { createNotificationGate } from "../../src/cli/notification-gate";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { recoveryNotices } from "../../src/units/tsunami/tsunami-unit";
import { envelope, harnessedRoot as ownedRoot, manualAdapter, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";
import { at } from "../notification-delivery/delivery-fixture";
import { clock, decodeXml, emptyState, receive, run, vtse41 } from "./tsunami-fixture";

// P4-TSUNAMI-REPLACE-LEVEL-001: 緊急群の続報が未配送の大津波警報を置き換えても、最も重大な情報の段を保つ（台帳 202、外部レポートの B2）。

const EVENT = "20990101000011";
type Areas = readonly (readonly [code: string, kind: string])[];
const NAMES: Readonly<Record<string, string>> = { "311": "千葉県内房", "310": "東京湾内湾" };
const MAJOR: Areas = [["311", "52"]];
const EXPANDED: Areas = [["311", "52"], ["310", "51"]];
const LOWERED: Areas = [["311", "51"], ["310", "51"]];
const xmlOf = (at: string, areas: Areas, options: { infoType?: "発表" | "取消"; operation?: "normal" | "training" } = {}) =>
  vtse41({ eventId: EVENT, at, ...options, areas: areas.map(([code, kind]) => ({ code, kind, name: NAMES[code] ?? `区域${code}` })) });

// ---- unit の試験 ----

const tick = (second: number) => clock(4_070_908_800_000 + second * 1_000, second);
const raw = (second: number) => new Date(4_070_908_800_000 + second * 1_000).toISOString().replace(".000Z", "Z");
const send = (state: TsunamiUnitState, second: number, areas: Areas, options: Parameters<typeof xmlOf>[2] = {}, origin: "live" | "replay" | "recovery" = "replay") =>
  receive(state, decodeXml(xmlOf(raw(second), areas, options), "VTSE41", undefined, origin), tick(second));
const pending = (state: TsunamiUnitState) => state.intents.filter((item) => item.disposition === "pending").map((item) => `${item.channel}:${item.payload.level}`);
const levels = (step: TsunamiUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
const delivered = (state: TsunamiUnitState, channels: readonly ("desktop" | "sound")[], second: number) => run(state, { kind: "intentUpdate", clock: tick(second),
  intentUpdate: state.intents.filter((item) => channels.includes(item.channel)).map((item) => ({ ...item, attempts: 1, disposition: "delivered" as const, lossReason: null })) }).state;
// 段のほかは直す前の木と同じ続報（AC04 (2)）。
const shape = (item: TsunamiIntent) => ({ id: item.id, title: item.payload.title, body: item.payload.body, expiresAt: item.expiresAt, group: item.priorityGroup });
const major = (origin: "live" | "replay" = "replay") => send(emptyState(), 0, MAJOR, {}, origin).state;
// 出し終えた後の続報（P3-C5-NOTICE-LEVELS の式の段だけで決まる続報）。
const formula = () => send(delivered(major(), ["desktop", "sound"], 1), 2, EXPANDED);

describe("P4-TSUNAMI-REPLACE-LEVEL-001 unit", () => {
  // 実不具合（台帳 202、外部レポートの B2）。受入条件 AC01・AC02。
  it("P4-TRL-T01 regression / AC01・AC02: 区域拡大の続報が未配送の大津波警報を置き換えても critical のまま、mute tsunami:critical の門を通る", () => {
    // live の受信（dmdata から届いた報）で確かめる。ほかの unit の試験は replay。
    const step = send(major("live"), 2, EXPANDED, {}, "live");
    const notices = step.state.intents.filter((item) => item.disposition === "pending");
    expect(notices.map((item) => [item.channel, item.payload.level, item.priorityGroup, item.payload.title])).toEqual([
      ["desktop", "critical", "normalTsunamiEmergency", "大津波警報"], ["sound", "critical", "normalTsunamiEmergency", "大津波警報"]]);
    for (const item of notices) expect(item.payload.body).toContain("津波警報 1地域");
    const gate = createNotificationGate({ notify: {}, sound: true, mute: { endsAtMonotonicMs: null, until: null, rules: [{ category: "tsunami", level: "critical" }] },
      version: 1 }, () => tick(2));
    expect(notices.map((item) => gate(item))).toEqual([{ allow: true }, { allow: true }]);
  });

  // 受入条件 AC03 (1)(2)(3)(4): 利用者に見える結果は今と同じ。
  it.each([
    ["(1) 出し終えた後の区域拡大", () => formula().state, ["desktop:warning", "sound:warning"]],
    ["(2) 区分の最大が変わらない部分解除", () => send(send(emptyState(), 0, [["311", "52"], ["310", "52"]]).state, 2, [["311", "52"], ["310", "50"]]).state,
      ["desktop:critical", "sound:critical", "desktop:normal", "sound:normal"]],
    ["(3) 区分の最大が下がる報", () => send(major(), 2, LOWERED).state, ["desktop:warning", "sound:warning"]],
    ["(4) 取消", () => send(major(), 2, [], { infoType: "取消" }).state, ["desktop:cancel", "sound:cancel"]],
  ] as const)("P4-TRL-T04 acceptance / AC03: %s", (_name, make, expected) => {
    expect(pending(make())).toEqual(expected);
  });

  // 契約境界 AC04 (1)(2)(3)(5)(9)。
  it("P4-TRL-T05 contractBoundary / AC04: 群・channel・取り直し・容量の境界", () => {
    // (a) other 群（注意報）の置き換えは今どおり式の段。
    expect(pending(send(send(emptyState(), 0, [["311", "62"]]).state, 2, [["311", "60"]]).state)).toEqual(["desktop:info", "sound:info"]);
    // (b) 訓練の大津波警報（other 群）の未配送を訓練の続報が置き換えると続報の段。
    const training = send(emptyState(), 0, MAJOR, { operation: "training" }).state;
    expect(pending(training)).toEqual(["desktop:critical"]);
    expect(pending(send(training, 2, EXPANDED, { operation: "training" }).state)).toEqual(["desktop:warning"]);
    // (c1)(c2) channel ごと（P4-TRL-D-CHANNEL=A）。
    const base = formula().intents.map(shape);
    const c1 = send(delivered(major(), ["desktop"], 1), 2, EXPANDED);
    const c2 = send(delivered(major(), ["sound"], 1), 2, EXPANDED);
    expect([levels(c1), levels(c2)]).toEqual([["desktop:warning", "sound:critical"], ["desktop:critical", "sound:warning"]]);
    expect([c1.intents.map(shape), c2.intents.map(shape)]).toEqual([base, base]);

    // (d) 取り直し（P4-TRL-D-RECOVERY=A）: 候補の作成で critical は外れ、採用の引上げの音は warning。
    const live = major();
    const candidate = send(live, 2, EXPANDED, {}, "recovery").state;
    expect(pending(candidate)).toEqual([]);
    const recovered = (state: TsunamiUnitState) => pending(recoveryNotices(live, state, "trl-recovery", null, tick(3), live));
    expect(recovered(candidate)).toEqual(["desktop:warning", "sound:warning"]);
    // 候補に同じ系列の緊急群の critical を残したまま採用の音を足しても warning。
    expect(recovered({ ...candidate, intents: [...live.intents, ...candidate.intents] })).toEqual(["desktop:warning", "sound:warning"]);

    // (e1) 件数だけ満杯: 続報が同じ系列の desktop・sound を置き換えるので 128 件のまま入り、critical。
    const seed = live.intents[0];
    const other = "normal/VTSE41/20980101000001";
    const filler = (count: number, body: string) => Array.from({ length: count }, (_, index): TsunamiIntent => ({ ...seed,
      id: `filler-${index}`, subject: other, source: { ...seed.source, subject: other }, payload: { ...seed.payload, body } }));
    const full = send({ ...live, intents: [...live.intents, ...filler(126, "試験")] }, 2, EXPANDED);
    expect([levels(full), full.state.intents.length, full.diagnostics]).toEqual([["desktop:critical", "sound:critical"], 128, []]);
    expect(full.intents.map(shape)).toEqual(base);
    // (e2) byte の上限で断る（容量は引き継いだ段の形で数える、AC04 (5)）: desktop の続報を収める形が、予約込みで warning なら
    // 131,072 byte ちょうど、critical なら 131,073 byte になる入力。続報は入らず、古い critical が残る（先例 P3-IUR-T01）。
    const next = decodeXml(xmlOf(raw(2), EXPANDED), "VTSE41");
    const [warned] = receive(delivered(live, ["desktop", "sound"], 1), next, tick(2)).intents;
    const sized = (items: readonly TsunamiIntent[]) => Buffer.byteLength(JSON.stringify(items)) + items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const form = (pad: number, level: "warning" | "critical") => [live.intents[1], ...filler(1, "x".repeat(pad)), { ...warned, payload: { ...warned.payload, level } }];
    const pad = 131_072 - sized(form(0, "warning"));
    expect([sized(form(pad, "warning")), sized(form(pad, "critical"))]).toEqual([131_072, 131_073]);
    const heavy = receive({ ...live, intents: [...live.intents, ...filler(1, "x".repeat(pad))] }, next, tick(2));
    expect(heavy.intents).toEqual([]);
    expect(heavy.state.intents).toEqual([...live.intents, ...filler(1, "x".repeat(pad))]);
    expect(heavy.diagnostics).toMatchObject([{ reason: "notificationCapacityEvicted", count: 2 }]);
  });
});

// ---- 実の A1・A7 と in-process の owner（gate-abort.test.ts の runtime の形） ----

const paths: string[] = [], roots: Harness["root"][] = [];
afterEach(async () => { for (const root of roots.splice(0)) await root.diagnostics.flush(); for (const path of paths.splice(0)) await fs.rm(path, { recursive: true, force: true }); });

let sequence = 0;
const report = (areas: Areas) => (runId: string, time: ClockReading) =>
  envelope(runId, "VTSE41", `trl#${++sequence}`, Buffer.from(xmlOf(new Date(time.wallTimeMs).toISOString(), areas)), time, sequence);

async function runtime(gate: NotificationSettings | null) {
  const path = await fs.mkdtemp(join(tmpdir(), "fleq-trl-"));
  paths.push(path);
  let now = at(-100);
  const notices = manualAdapter(), causes: string[] = [];
  // 中断の理由（P2-A7-AC03 の superseded）を見るために abort の要求を写す。
  const adapter = { run: notices.adapter.run, abort: async (request: Readonly<{ attemptId: string; cause: string }>) => { causes.push(request.cause); return notices.adapter.abort(request); } };
  const h = ownedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "legacy"),
    diagnosticDirectory: join(path, "diagnostics") }, linkedUnitCodecs, { clock: () => now, notificationAdapter: adapter,
    ...(gate == null ? {} : { notificationGate: createNotificationGate(gate, () => now) }) });
  roots.push(h.root);
  await startHarness(h, "trl", now);
  const finish = async (attempt: NotificationAttempt, time: ClockReading, kind: "delivered" | "aborted") => {
    now = time;
    const ids = { attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: time };
    const result: NotificationResult = kind === "delivered" ? { kind, ...ids } : { kind, reason: "superseded", stopped: true, ...ids };
    notices.finish(result);
    await h.settle();
  };
  const started = () => notices.runs.map((item) => item.attempt).filter((attempt) => attempt.unit === "U-T");
  // 大津波警報の 2 つの試行を adapter まで進め、desktop を出し終えた後、sound を鳴らしている間に続報を送り、中断された sound を終える。
  const scene = async (areas: Areas) => {
    now = at(0);
    await submit(h, report(MAJOR)(h.root.state.runId, now));
    const first = started();
    expect(first.map((attempt) => [attempt.channel, attempt.payload.level])).toEqual([["desktop", "critical"], ["sound", "critical"]]);
    const [desktop, sound] = first;
    await finish(desktop, at(300), "delivered");
    now = at(1_000);
    await submit(h, report(areas)(h.root.state.runId, now));
    expect([notices.aborts, causes]).toEqual([[sound.attemptId], ["superseded"]]);
    // 中断の結果が届く前に続報の音を始めない（P4-SH-T01・P4-TRL-T02・P2-A7-RES-03。無いと、音が重なっても下の照合は通る）。
    expect(started().filter((attempt) => attempt.channel === "sound").map((attempt) => attempt.attemptId)).toEqual([sound.attemptId]);
    await finish(sound, at(1_050), "aborted");
    return { desktop, next: started().slice(2) };
  };
  const suppressed = async () => { await h.root.diagnostics.flush(); return (await h.root.readDiagnostics({ limit: 100 })).records.filter((item) => item.reason === "notificationSuppressed"); };
  // owner へ送った delivered の intent の更新（門で終えた通知を含む）。
  const ended = () => h.sent.flatMap((item) => item.request.kind === "intentUpdate" && item.request.unit === "U-T" ? item.request.updates : [])
    .filter((update) => update.disposition === "delivered").map((update) => update.id);
  return { scene, suppressed, ended };
}
const soundOf = (attempts: readonly NotificationAttempt[]) => attempts.filter((attempt) => attempt.channel === "sound")
  .map((attempt) => [attempt.soundAsset, attempt.payload.level]);

describe("P4-TSUNAMI-REPLACE-LEVEL-001 runtime", () => {
  // 受入条件 AC01 の場面 1 と AC03 (3)。
  it.each([
    ["(a) 区域拡大の続報", EXPANDED, "reconstruction/assets/sounds/tsunami-critical.wav", "critical", "大津波警報"],
    ["(b) 区分の最大が下がる続報", LOWERED, "reconstruction/assets/sounds/tsunami-warning.wav", "warning", "津波警報"],
  ] as const)("P4-TRL-T02 acceptance / AC01: %s", async (_name, areas, asset, level, title) => {
    const { next } = await (await runtime(null)).scene(areas);
    expect(soundOf(next)).toEqual([[asset, level]]);
    expect(next.filter((attempt) => attempt.channel === "desktop").map((attempt) => attempt.payload.title)).toEqual([title]);
  });

  // 受入条件 AC02 の場面 1（P4-TRL-D-CHANNEL=A）。
  it("P4-TRL-T03 acceptance / AC02: mute tsunami:critical では続報の音だけが最も重大な情報の音で鳴り直し、desktop は門で終わる", async () => {
    const r = await runtime({ notify: {}, sound: true, mute: { endsAtMonotonicMs: null, until: null, rules: [{ category: "tsunami", level: "critical" }] }, version: 1 });
    const { desktop, next } = await r.scene(EXPANDED);
    expect(soundOf(next)).toEqual([["reconstruction/assets/sounds/tsunami-critical.wav", "critical"]]);
    expect(next.filter((attempt) => attempt.channel === "desktop")).toEqual([]);
    // 出し終えた大津波警報の desktop と、門で止めた続報の desktop の 2 件が delivered。
    expect(r.ended().filter((id) => id !== desktop.intentId)).toHaveLength(1);
    expect(await r.suppressed()).toHaveLength(1);
  });
});
