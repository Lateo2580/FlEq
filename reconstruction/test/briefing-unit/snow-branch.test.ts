import { describe, expect, it } from "vitest";

import type { JsonValue, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { BriefingUnitState, BriefingUnitStep } from "../../contracts/p3-briefing-unit.types";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { briefingUnitCodec, reduceBriefingUnit, toBriefingView } from "../../src/units/briefing/briefing-unit";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit } from "../execution-split/owner-harness";
import { MemoryFiles } from "../terminal/prompt-fixture";
import * as B from "./briefing-fixture";

// P4-UB-SNOW-BRANCH-001 の試験（T01〜T05）。報は公式サンプルの fixture を試験の中で書き換えて作る（P4-UBS-D-FIXTURE=B）。

const at = (raw: string) => Date.parse(raw);
const SNOW = "82_01_03_241031_VPBS50", H = "VPBS50_HJPNB202608270308", Y = "VPBS50_YJPNB202608270448";
const PARENT = "normal/VPBS50/JPOD240001";
const pipe = (...steps: readonly ((xml: string) => string)[]) => (xml: string) => steps.reduce((value, step) => step(value), xml);
const station = (name: string, code: string) => (xml: string) => xml.replace("<Name>長浜市余呉町柳ケ瀬</Name>", `<Name>${name}</Name>`)
  .replace(">60026</Code>", `>${code}</Code>`);
// AC01 の 2 報（彦根の短時間大雪の形で、福井の 10:28 と 12:23 の場面を写す）。
const branch = (stamp: string, time: string, serialRaw: string, name: string, code: string) =>
  pipe(B.eventId(`JPOD240001_${stamp}`), B.retime(time), B.serial(serialRaw), station(name, code));
const R1028 = branch("202401241028", "2024-01-24T10:28:00+09:00", "11", "美浜町新庄", "1057997");
const R1223 = branch("202401241223", "2024-01-24T12:23:00+09:00", "12", "高浜町山中", "1057996");
const S1028 = "normal/VPBS50/JPOD240001_202401241028", S1223 = "normal/VPBS50/JPOD240001_202401241223";
const notices = (step: BriefingUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}:${item.transition}`);
const records = (state: BriefingUnitState) => state.currents.map((item) => [item.subject, item.effective]);
const shownSubjects = (state: BriefingUnitState) => toBriefingView(state).currents.map((item) => item.subject);
const changes = (step: BriefingUnitStep) => step.displayChanges.map((item) => [item.subject, item.before == null ? null : "before",
  item.after == null ? item.removal : "after"]);
const outcome = (step: BriefingUnitStep) => step.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision);
function twoReports(): BriefingUnitStep {
  const first = B.send(B.emptyState(), SNOW, R1028, at("2024-01-24T10:28:00+09:00"));
  return B.send(first.state, SNOW, R1223, at("2024-01-24T12:23:00+09:00"));
}
const Y_PARENT = "normal/VPBS50/YJPNB202608270448", Y_WHOLE = "normal/VPBS50/YJPNB202608270448_202608270448";
const toSnow = (time: string) => (xml: string) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
  .replace("<DateTime>2026-08-26T19:48:41Z</DateTime>", `<DateTime>${time}</DateTime>`).replace("<Condition>線状降水帯直前</Condition>", "<Condition>短時間大雪</Condition>");
const receiveY = (state: BriefingUnitState, transform: (xml: string) => string, now: number, basis: WallBasis = "verified") =>
  reduceBriefingUnit(state, { kind: "receive", material: B.decodeFixture(Y, transform), clock: B.clock(now), basis });

describe("P4-UB-SNOW-BRANCH-001 short snow reports are one subject per report", () => {
  // acceptance: P4-UBS-T01（AC01・AC05 (2)）。
  it("P4-UBS-T01 acceptance / AC01,AC05: a later branch keeps the earlier report until its own deadline and still warns", () => {
    const step = twoReports();
    const early = step.state.currents.find((item) => item.subject === S1028);
    expect([records(step.state), early?.retainUntil, early?.headType === "VPBS50" && early.effective === "active" ? early.observations[0]?.areaName : null])
      .toEqual([[[S1028, "active"], [S1223, "active"]], at("2024-01-24T12:28:00+09:00"), "美浜町新庄"]);
    expect(notices(step)).toEqual(["desktop:warning:activated", "sound:warning:activated"]);
    expect([shownSubjects(B.tick(step.state, at("2024-01-24T12:27:59.999+09:00")).state), shownSubjects(B.tick(step.state, at("2024-01-24T12:28:00+09:00")).state)])
      .toEqual([[S1028, S1223], [S1223]]);
  });

  // contractBoundary: P4-UBS-T02（AC02 (1)(2)）。
  it("P4-UBS-T02 contractBoundary / AC02: the whole EventID only when every adopted item is record rain or short snow", () => {
    const snow = (code: string): B.Tag => ({ condition: "短時間大雪", areas: [{ code }] });
    const subjects = [undefined, B.tags([snow("250010"), snow("250020"), snow("250030"), snow("250040"), { condition: "大雨", areas: [{ code: "250050" }] }]),
      B.tags([snow("250020"), { condition: "線状降水帯発生", areas: [{ code: "250010" }] }]), B.tags([snow("250020"), { condition: "大雨", areas: [{ code: "250010" }] }])]
      .map((transform) => B.send(B.emptyState(), SNOW, transform).decisions[0].subject);
    expect(subjects).toEqual([`${PARENT}_202401240613`, `${PARENT}_202401240613`, PARENT, PARENT]);
  });

  // contractBoundary: P4-UBS-T03（AC03・AC06、表 §1 の N5・N6・N2、§2 の C1、§3）。
  const H_PARENT = "normal/VPBS50/HJPNB202608270308", H_WHOLE = "normal/VPBS50/HJPNB202608270308_202608270308";
  const condition = (value: string) => (xml: string) => xml.replace("<Condition>線状降水帯発生</Condition>", `<Condition>${value}</Condition>`);
  const correct = (value: string) => pipe(condition(value), (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
    .replace("<DateTime>2026-08-26T18:08:35Z</DateTime>", "<DateTime>2026-08-26T18:09:35Z</DateTime>"));
  const cancel = (xml: string) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>")
    .replace("<DateTime>2026-08-26T18:08:35Z</DateTime>", "<DateTime>2026-08-26T18:10:35Z</DateTime>");
  const following = pipe(B.serial("2"), B.eventId("HJPNB202608270308_202608270318"), B.retime("2026-08-27T03:18:00+09:00"));
  const roundTrip = (state: BriefingUnitState) => briefingUnitCodec.decode(JSON.parse(JSON.stringify(briefingUnitCodec.encode(state))) as JsonValue);
  for (const kind of ["記録雨", "短時間大雪"]) {
    it(`P4-UBS-T03 contractBoundary / AC03,AC06: a series report corrected to ${kind} moves to its whole subject, its cancel hits it and resends stay silent`, () => {
      const s1 = B.send(B.emptyState(), H, undefined, at("2026-08-27T03:08:30+09:00"));
      const s2 = B.send(s1.state, H, correct(kind), at("2026-08-27T03:09:40+09:00"));
      expect([records(s2.state), changes(s2)]).toEqual([[[H_WHOLE, "active"]], [[H_WHOLE, null, "after"], [H_PARENT, "before", "replaced"]]]);
      const restored = roundTrip(s2.state);
      if (restored.kind !== "restored") throw new Error(restored.kind);
      const s3 = B.send(restored.state, H, cancel, at("2026-08-27T03:10:40+09:00"));
      expect([records(s3.state), s3.intents.map((item) => item.transition)]).toEqual([[[H_WHOLE, "cancelled"]], ["cancelled", "cancelled"]]);
      const resent = B.send(s3.state, H, cancel, at("2026-08-27T03:10:50+09:00"));
      expect([outcome(resent), resent.state.currents.length]).toEqual([["duplicate"], 1]);
      const s4 = B.send(s3.state, H, following, at("2026-08-27T03:18:30+09:00"));
      expect([records(s4.state), s4.intents.map((item) => item.transition)])
        .toEqual([[[H_WHOLE, "cancelled"], [H_PARENT, "active"]], ["activated", "activated"]]);
      const s5 = B.send(s4.state, H, correct(kind), at("2026-08-27T03:19:40+09:00"));
      expect([outcome(s5), s5.intents, shownSubjects(s5.state)]).toEqual([["stale"], [], [H_PARENT]]);
      // 取消の無い列（①②④⑤）: ② の再送は全体の記録と同じ版で duplicate、view は 2 件のまま。
      const n4 = B.send(s2.state, H, following, at("2026-08-27T03:18:30+09:00"));
      const n5 = B.send(n4.state, H, correct(kind), at("2026-08-27T03:19:40+09:00"));
      expect([outcome(n5), n5.intents, shownSubjects(n5.state)]).toEqual([["duplicate"], [], [H_WHOLE, H_PARENT]]);
    });
  }

  it("P4-UBS-T03 contractBoundary / AC03 (4): a late move withdraws the parent and its pending, and the moved record follows the clock basis", () => {
    const seen = (["verified", "awaiting", "unverified"] as const).map((basis) => {
      const first = receiveY(B.emptyState(), (xml) => xml, at("2026-08-27T06:58:00+09:00"), basis);
      const moved = receiveY(first.state, toSnow("2026-08-26T21:58:00Z"), at("2026-08-27T06:58:01+09:00"), basis);
      const record = moved.state.currents[0];
      return [records(moved.state), "expiryPending" in record && record.expiryPending === true, moved.state.intents.some((item) => item.subject === Y_PARENT),
        changes(moved), shownSubjects(moved.state)];
    });
    expect(seen).toEqual([
      [[[Y_WHOLE, "expired"]], false, false, [[Y_PARENT, "before", "expired"]], []],
      [[[Y_WHOLE, "active"]], false, false, [[Y_PARENT, "before", "expired"], [Y_WHOLE, null, "after"]], [Y_WHOLE]],
      [[[Y_WHOLE, "active"]], true, false, [[Y_PARENT, "before", "expired"]], []]]);
    // 移す元が期限切れの記憶なら移さない（表 §0 の G6、表 §3 の最後の列）。
    const memory = B.tick(receiveY(B.emptyState(), (xml) => xml, at("2026-08-27T04:48:30+09:00")).state, at("2026-08-27T07:49:00+09:00")).state;
    const late = receiveY(memory, toSnow("2026-08-26T22:50:00Z"), at("2026-08-27T07:50:00+09:00"));
    expect([outcome(late), late.state.currents]).toEqual([["stale"], memory.currents]);
  });

  it("P4-UBS-T03 contractBoundary / AC03 (1): a move at 256 records evicts nothing", () => {
    let full = receiveY(B.emptyState(), (xml) => xml, at("2026-08-27T04:48:30+09:00")).state;
    for (let index = 0; index < 255; index += 1) {
      full = B.send(full, SNOW, pipe(B.eventId(`JPOD${100_000 + index}_202608270448`), B.retime("2026-08-27T04:48:00+09:00")), at("2026-08-27T04:49:00+09:00")).state;
    }
    const moved = receiveY(full, toSnow("2026-08-26T19:50:41Z"), at("2026-08-27T04:51:00+09:00"));
    expect([moved.state.currents.length, moved.diagnostics.some((item) => item.reason === "briefingCapacityEvicted"),
      moved.state.currents.filter((item) => item.subject.startsWith(Y_PARENT)).map((item) => item.subject)]).toEqual([256, false, [Y_WHOLE]]);
  });

  it("P4-UBS-T03 contractBoundary / AC03 (1): a move from an invisible parent only adds the whole subject", () => {
    // 区域の発生（別の親番）の後の同じ区域の予測は replaced で見えず、それを雪へ直すと差分は全体の追加の 1 つだけ（表 §0 の G3）。
    const area = (value: string) => B.tags([{ condition: value, areas: [{ code: "170020" }] }]);
    const observed = receiveY(B.emptyState(), pipe(area("線状降水帯発生"), B.eventId("HJPNA202608270448_202608270448")), at("2026-08-27T04:48:30+09:00"));
    const hidden = receiveY(observed.state, area("線状降水帯直前"), at("2026-08-27T04:48:40+09:00"));
    const fixed = receiveY(hidden.state, pipe(area("線状降水帯直前"), toSnow("2026-08-26T19:50:41Z")), at("2026-08-27T04:51:00+09:00"));
    expect([records(hidden.state)[1], changes(fixed)]).toEqual([[Y_PARENT, "replaced"], [[Y_WHOLE, null, "after"]]]);
  });

  // contractBoundary: P4-UBS-T04（AC04 (a)、P4-UBS-D-CANCEL=A）。
  it("P4-UBS-T04 contractBoundary / AC04: a branch cancel cancels only its own report and sounds the cancel", () => {
    const cancelled = B.send(twoReports().state, SNOW, pipe(R1223, B.serial("13"), (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>"),
      B.control("2024-01-24T03:25:00Z")), at("2024-01-24T12:25:00+09:00"));
    expect([records(cancelled.state), notices(cancelled)]).toEqual([[[S1028, "active"], [S1223, "cancelled"]], ["desktop:cancel:cancelled", "sound:cancel:cancelled"]]);
  });

  // contractBoundary: P4-UBS-T05（ヘルツ thread 01a234e1 の P1）。配送の結果は、試行を始めた報の通知だけを終わらせる。
  it("P4-UBS-T05 contractBoundary / AC03: a later branch with the same version times gets its own notice id, and the old attempt's stop does not end it", async () => {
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
    const start = at("2026-08-27T03:09:40+09:00");
    let ms = 1;
    const now = () => ({ wallTimeMs: start + ms, monotonicMs: ms });
    const manual = manualAdapter();
    // 保存と診断は memory に置く（作者の設定と状態の dir に書かない）。
    const h = harnessedRoot({ appName: "fleq-p3", stateDirectory: "snow-branch-state", legacyAppName: "fleq", legacyStateDirectory: "snow-branch-legacy",
      diagnosticDirectory: "snow-branch-diagnostics" }, linkedUnitCodecs, { clock: now, checkpointFileSystem: new MemoryFiles(),
      diagnosticFileSystem: new MemoryDiagnostics(), notificationAdapter: manual.adapter });
    await startHarness(h, "snow-branch", now());
    let sequence = 0;
    const send = (transform: (xml: string) => string) => {
      ms += 1;
      return submit(h, envelope("snow-branch", "VPBS50", `snow-branch#${++sequence}`, Buffer.from(transform(B.fixtureXml(H))), now(), sequence));
    };
    // ① 線状の P_a（親番 P）で desktop・sound の試行が始まる ② P_a を雪へ訂正して全体へ移し、親番の待ちが外れる
    // ③ 停止の返信の前に、Head・Control の時刻が同じ別枝の P_b が空いた親番で採られる。
    await send(B.eventId("P_a"));
    ms += 100;
    h.root.tick(now());
    await h.settle();
    const started = manual.runs.filter((run) => run.attempt.subject === "normal/VPBS50/P");
    await send(pipe(B.eventId("P_a"), correct("短時間大雪")));
    await send(pipe(B.eventId("P_b"), B.serial("2")));
    const branch = () => h.unit("U-B").intents.filter((item) => item.source.serialRaw === "2");
    const ids = branch().map((item) => item.id);
    expect([started.map((run) => run.attempt.channel).sort(), ids.length, ids.some((id) => started.some((run) => run.attempt.intentId === id))])
      .toEqual([["desktop", "sound"], 2, false]);
    // ④ P_a の停止の返信は P_b の通知を終わらせない。
    for (const run of started) {
      ms += 1;
      run.finish({ kind: "aborted", stopped: true, reason: "superseded", attemptId: run.attempt.attemptId, intentId: run.attempt.intentId,
        channel: run.attempt.channel, completedAt: now() });
      await h.settle();
    }
    expect([branch().map((item) => item.id).sort(), branch().map((item) => item.disposition)]).toEqual([[...ids].sort(), ["pending", "pending"]]);
  });
});

describe("P4-UB-SNOW-BRANCH-002 a cancel of the report itself reaches its record in the parent subject", () => {
  const K1 = "phase6b_VPBS50_KJPTK202608221709_202608221709", OA = "phase6b_VPOA50_JPTK202608221709_202608221709";
  const cancelY = (control: string) => pipe((xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>"), B.control(control));
  const first = () => receiveY(B.emptyState(), (xml) => xml, at("2026-08-27T04:48:30+09:00"));
  // regression: P4-UBS2-T01（dot の I1、cancelSplit）。
  it("P4-UBS2-T01 regression / AC01: the cancel moves the parent record to the whole subject, and a newer correction keeps one card", () => {
    const cancelled = receiveY(first().state, cancelY("2026-08-26T19:58:00Z"), at("2026-08-27T05:00:00+09:00"));
    const fixed = receiveY(cancelled.state, toSnow("2026-08-26T20:00:00Z"), at("2026-08-27T05:01:00+09:00"));
    const pending = cancelled.state.intents.map((item) => [item.subject, item.transition, item.channel, (JSON.parse(item.id) as string[])[2]]);
    expect([records(cancelled.state), changes(cancelled), notices(cancelled), pending, records(fixed.state), shownSubjects(fixed.state)]).toEqual([
      [[Y_WHOLE, "cancelled"]], [[Y_PARENT, "before", "cancelled"]], ["desktop:cancel:cancelled", "sound:cancel:cancelled"],
      [[Y_WHOLE, "cancelled", "desktop", "YJPNB202608270448_202608270448"], [Y_WHOLE, "cancelled", "sound", "YJPNB202608270448_202608270448"]],
      [[Y_WHOLE, "active"]], [Y_WHOLE]]);
  });
  // contractBoundary: P4-UBS2-T02（P4-UBS2-D-PLACE=A）。
  it("P4-UBS2-T02 contractBoundary / AC02: after another branch fills the parent, a correction older than the cancel stays stale", () => {
    const cancelled = receiveY(first().state, cancelY("2026-08-26T19:58:00Z"), at("2026-08-27T05:00:00+09:00"));
    const other = receiveY(cancelled.state, pipe(B.eventId("YJPNB202608270448_202608270500"), B.retime("2026-08-27T05:00:00+09:00")), at("2026-08-27T05:00:30+09:00"));
    const late = receiveY(other.state, toSnow("2026-08-26T19:50:00Z"), at("2026-08-27T05:01:00+09:00"));
    expect([outcome(late), late.intents, shownSubjects(late.state), late.state.currents.flatMap((item) => item.subject === Y_PARENT && "eventId" in item ? [item.eventId] : [])])
      .toEqual([["stale"], [], [Y_PARENT], ["YJPNB202608270448_202608270500"]]);
  });
  // regression: P4-UBS2-T03（dot の I9、capacityC2）。
  it("P4-UBS2-T03 regression / AC03: at 256 records the cancel evicts nothing", () => {
    let full = first().state;
    for (let index = 0; index < 255; index += 1) {
      full = B.send(full, SNOW, pipe(B.eventId(`JPOD${100_000 + index}_202608270448`), B.retime("2026-08-27T04:48:00+09:00")), at("2026-08-27T04:49:00+09:00")).state;
    }
    const cancelled = receiveY(full, cancelY("2026-08-26T19:58:00Z"), at("2026-08-27T05:00:00+09:00"));
    expect([cancelled.state.currents.length, cancelled.diagnostics.some((item) => item.reason === "briefingCapacityEvicted"),
      records(cancelled.state).filter(([subject]) => subject.startsWith(Y_PARENT))]).toEqual([256, false, [[Y_WHOLE, "cancelled"]]]);
  });
  // regression: P4-UBS2-T04（ヘルツ 01a234e1 の P2-b）。
  it("P4-UBS2-T04 regression / AC04: the cancel of a linear K report cancels it before the aliased VPOA50 is released", () => {
    const linear = B.send(B.emptyState(), K1, (xml) => xml.replace("<Condition>記録雨</Condition>", "<Condition>線状降水帯直前</Condition>"), at("2026-08-22T17:09:01+09:00"));
    const aliased = B.send(linear.state, OA, undefined, at("2026-08-22T17:09:02+09:00"));
    const cancelled = B.send(aliased.state, K1, cancelY("2026-08-22T08:20:00Z"), at("2026-08-22T17:29:00+09:00"));
    expect([records(aliased.state), shownSubjects(aliased.state), records(cancelled.state), shownSubjects(cancelled.state), changes(cancelled), notices(cancelled)]).toEqual([
      [["normal/VPBS50/KJPTK202608221709", "active"], ["normal/VPOA50/JPTK202608221709_202608221709", "aliased"]], ["normal/VPBS50/KJPTK202608221709"],
      [["normal/VPOA50/JPTK202608221709_202608221709", "released"], ["normal/VPBS50/KJPTK202608221709_202608221709", "cancelled"]],
      ["normal/VPOA50/JPTK202608221709_202608221709"],
      [["normal/VPBS50/KJPTK202608221709", "before", "cancelled"], ["normal/VPOA50/JPTK202608221709_202608221709", null, "after"]],
      ["desktop:cancel:cancelled", "sound:cancel:cancelled"]]);
  });
});

describe("P4-UB-VPOA50-CANCEL-001 a VPOA50 stays hidden while any linked VPBS50 is visible", () => {
  const K1 = "phase6b_VPBS50_KJPTK202608221709_202608221709", OA = "phase6b_VPOA50_JPTK202608221709_202608221709";
  const J = "JPTK202608221709_202608221709", KJ = `K${J}`;
  const K_WHOLE = `normal/VPBS50/${KJ}`, J_WHOLE = `normal/VPBS50/${J}`, OA_WHOLE = `normal/VPOA50/${J}`, KOA_WHOLE = `normal/VPOA50/${KJ}`;
  const K_PARENT = "normal/VPBS50/KJPTK202608221709";
  const info = (kind: string, control: string) => pipe((xml) => xml.replace("<InfoType>発表</InfoType>", `<InfoType>${kind}</InfoType>`), B.control(control));
  const linear = (xml: string) => xml.replace("<Condition>記録雨</Condition>", "<Condition>線状降水帯直前</Condition>");
  const effectiveOf = (state: BriefingUnitState, subject: string) => state.currents.find((item) => item.subject === subject)?.effective;
  const t = (time: string) => at(`2026-08-22T${time}+09:00`);
  // KJ_a（記録雨）→ VPOA50（aliased）→ J_a（KJ_a の EventID を K 無しに替えた報）。
  const both = () => {
    const kja = B.send(B.emptyState(), K1, undefined, t("17:09:01"));
    const oa = B.send(kja.state, OA, undefined, t("17:09:02"));
    return B.send(oa.state, K1, B.eventId(J), t("17:09:03")).state;
  };

  // regression: P4-UBV-T01（AC01 ①・AC02 ①、残存 (9)、表 §2 の列 14）。
  it("P4-UBV-T01 regression / AC01,AC02: the cancel of KJ_a keeps the VPOA50 aliased behind J_a, and its correction stays silent", () => {
    const cancelled = B.send(both(), K1, info("取消", "2026-08-22T08:29:00Z"), t("17:29:00"));
    const corrected = B.send(cancelled.state, OA, info("訂正", "2026-08-22T08:30:00Z"), t("17:30:00"));
    expect([shownSubjects(cancelled.state), effectiveOf(cancelled.state, OA_WHOLE), notices(cancelled),
      shownSubjects(corrected.state), effectiveOf(corrected.state, OA_WHOLE), notices(corrected)]).toEqual([
      [J_WHOLE], "aliased", ["desktop:cancel:cancelled", "sound:cancel:cancelled"], [J_WHOLE], "aliased", []]);
  });

  // contractBoundary: P4-UBV-T02（AC01 ② と最後の 1 つの取消、P4-UBV-D-CANCEL=B）。
  it("P4-UBV-T02 contractBoundary / AC01: the VPOA50 is released silently only by the cancel of the last linked report", () => {
    const first = B.send(both(), K1, pipe(B.eventId(J), info("取消", "2026-08-22T08:29:00Z")), t("17:29:00"));
    const last = B.send(first.state, K1, info("取消", "2026-08-22T08:32:00Z"), t("17:32:00"));
    expect([shownSubjects(first.state), effectiveOf(first.state, OA_WHOLE), shownSubjects(last.state), effectiveOf(last.state, OA_WHOLE), notices(last)])
      .toEqual([[K_WHOLE], "aliased", [OA_WHOLE], "released", ["desktop:cancel:cancelled", "sound:cancel:cancelled"]]);
  });

  // regression: P4-UBV-T03（AC02 ③、dot のモデル検査 #17 の補助確認）。
  it("P4-UBV-T03 regression / AC02: a VPOA50 after a recordless K cancel links to the visible J_a and never sounds", () => {
    const ja = B.send(B.emptyState(), K1, B.eventId(J), t("17:09:01"));
    const cancelled = B.send(ja.state, K1, info("取消", "2026-08-22T08:20:00Z"), t("17:20:00"));
    const oa = B.send(cancelled.state, OA, undefined, t("17:21:00"));
    const later = B.tick(oa.state, t("17:22:30"));
    expect([effectiveOf(oa.state, OA_WHOLE), notices(oa), shownSubjects(later.state), notices(later)]).toEqual(["aliased", [], [J_WHOLE], []]);
  });

  // contractBoundary: P4-UBV-T04（AC03 の取消の側、残存 (10)、P4-UBV-D-ALIASES=A）。
  it("P4-UBV-T04 contractBoundary / AC03: the cancel of K1 releases the aliased VPOA50 whose EventID starts with K", () => {
    const k1 = B.send(B.emptyState(), K1, linear, t("17:09:01"));
    const oa = B.send(k1.state, OA, undefined, t("17:09:02"));
    const oaCancelled = B.send(oa.state, OA, info("取消", "2026-08-22T08:09:40Z"), t("17:09:03"));
    const koa = B.send(oaCancelled.state, OA, B.eventId(KJ), t("17:09:04"));
    const cancelled = B.send(koa.state, K1, info("取消", "2026-08-22T08:20:00Z"), t("17:29:00"));
    expect([effectiveOf(koa.state, KOA_WHOLE), effectiveOf(cancelled.state, KOA_WHOLE), shownSubjects(cancelled.state), notices(cancelled)])
      .toEqual(["aliased", "released", [KOA_WHOLE], ["desktop:cancel:cancelled", "sound:cancel:cancelled"]]);
  });

  // contractBoundary: P4-UBV-T04 の後段（AC03 の対応報が active になる側、P4-UBV-D-ALIASES=A の 2 候補）。
  it("P4-UBV-T04 contractBoundary / AC03: a report that becomes active aliases both held VPOA50 candidates", () => {
    const oa = B.send(B.emptyState(), OA, undefined, t("17:09:01"));
    const koa = B.send(oa.state, OA, B.eventId(KJ), t("17:09:02"));
    const k1 = B.send(koa.state, K1, linear, t("17:09:03"));
    expect([[effectiveOf(koa.state, OA_WHOLE), effectiveOf(koa.state, KOA_WHOLE)], [effectiveOf(k1.state, OA_WHOLE), effectiveOf(k1.state, KOA_WHOLE)],
      shownSubjects(k1.state)]).toEqual([["held", "held"], ["aliased", "aliased"], [K_PARENT]]);
  });

  // contractBoundary: P4-UBV-T05（AC01 ③'、記録の無い報の取消で、結びうる記録が別に 1 つ見えている）。
  it("P4-UBV-T05 contractBoundary / AC01: a recordless K cancel keeps the VPOA50 aliased behind the visible J_a", () => {
    const ja = B.send(B.emptyState(), K1, B.eventId(J), t("17:09:01"));
    const oa = B.send(ja.state, OA, undefined, t("17:09:02"));
    const cancelled = B.send(oa.state, K1, info("取消", "2026-08-22T08:20:00Z"), t("17:20:00"));
    expect([effectiveOf(oa.state, OA_WHOLE), shownSubjects(cancelled.state), effectiveOf(cancelled.state, OA_WHOLE), notices(cancelled)])
      .toEqual(["aliased", [J_WHOLE], "aliased", []]);
  });
});

describe("P4-UB-VPOA50-NONCANCEL-001 a VPOA50 is released when its linked VPBS50 leave the view without a cancel", () => {
  const K1 = "phase6b_VPBS50_KJPTK202608221709_202608221709", OA = "phase6b_VPOA50_JPTK202608221709_202608221709";
  const J = "JPTK202608221709_202608221709";
  const J_WHOLE = `normal/VPBS50/${J}`, K_WHOLE = `normal/VPBS50/K${J}`, OA_WHOLE = `normal/VPOA50/${J}`;
  const J_PARENT = "normal/VPBS50/JPTK202608221709", K_PARENT = "normal/VPBS50/KJPTK202608221709";
  const t = (time: string) => at(`2026-08-22T${time}+09:00`);
  const time = (value: string) => B.retime(`2026-08-22T${value}+09:00`);
  const condition = (value: string) => (xml: string) => xml.replace("<Condition>記録雨</Condition>", `<Condition>${value}</Condition>`);
  const linear = pipe(condition("線状降水帯直前"), B.eventId(J));
  const withoutTags = (xml: string) => xml.replace(/<Information type="情報タグ">[\s\S]*?<\/Information>/, "");
  const recordOf = (state: BriefingUnitState, subject: string) => state.currents.find((item) => item.subject === subject);
  const effectiveOf = (state: BriefingUnitState, subject: string) => recordOf(state, subject)?.effective;
  const deadline = (state: BriefingUnitState, now: number, basis: WallBasis) => reduceBriefingUnit(state, { kind: "deadline", clock: B.clock(now), basis });
  const ownIntents = (step: BriefingUnitStep, subject: string) => step.intents.filter((item) => item.subject === subject);
  // J_a（記録雨の K1 の EventID を J に替えた報）→ VPOA50（ReportDateTime を替えた OA）。
  const recordRain = (transform: ((xml: string) => string) | undefined, now: number) =>
    B.send(B.send(B.emptyState(), K1, B.eventId(J), t("17:09:01")).state, OA, transform, now).state;

  // acceptance: P4-UBN-T01（AC01・AC02 (a)(b)）。
  it("P4-UBN-T01 acceptance / AC01,AC02: the display deadline of the only linked VPBS50 releases the VPOA50 within its own deadline", () => {
    const oa = recordRain(time("17:40:00"), t("17:40:01"));
    const lapsed = B.tick(oa, t("19:09:01"));
    expect([effectiveOf(oa, OA_WHOLE), effectiveOf(lapsed.state, J_WHOLE), effectiveOf(lapsed.state, OA_WHOLE), recordOf(lapsed.state, OA_WHOLE)?.retainUntil,
      shownSubjects(lapsed.state), lapsed.intents]).toEqual(["aliased", "expired", "released", t("19:40:00"), [OA_WHOLE], []]);
    // 実配信の組の形（VPOA50 の ReportDateTime も 17:09）: 自分の期限も来ているので aliased のまま（P4-UBN-D-PAST=A）。
    const same = B.tick(recordRain(undefined, t("17:09:02")), t("19:09:01"));
    expect([effectiveOf(same.state, OA_WHOLE), shownSubjects(same.state)]).toEqual(["aliased", []]);
  });

  // acceptance: P4-UBN-T02（AC01・AC02 (c)(d)）。
  it("P4-UBN-T02 acceptance / AC01,AC02: with two linked VPBS50 the VPOA50 waits for the last one, also when both lapse together", () => {
    const kja = B.send(B.emptyState(), K1, undefined, t("17:09:01"));
    const ja = B.send(kja.state, K1, B.eventId(J), t("17:09:03"));
    const oa = B.send(ja.state, OA, time("17:40:00"), t("17:40:01")).state;
    const cancelled = B.send(oa, K1, pipe((xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>"), B.control("2026-08-22T08:45:00Z")), t("17:45:00"));
    const after = B.tick(cancelled.state, t("19:09:01"));
    expect([shownSubjects(cancelled.state), effectiveOf(cancelled.state, OA_WHOLE), shownSubjects(after.state), after.intents])
      .toEqual([[J_WHOLE], "aliased", [OA_WHOLE], []]);
    const both = B.tick(oa, t("19:09:01"));
    expect([effectiveOf(both.state, K_WHOLE), effectiveOf(both.state, J_WHOLE), shownSubjects(both.state)]).toEqual(["expired", "expired", [OA_WHOLE]]);
  });

  // contractBoundary: P4-UBN-T03（AC02 (e)(f)、P4-UBN-D-PENDING=A と awaiting、D-PAST=A の後の判定し直し）。
  it("P4-UBN-T03 contractBoundary / AC02: an unverified lapse releases, awaiting does nothing, and a later verified lapse judges again", () => {
    const oa = recordRain(time("17:40:00"), t("17:40:01"));
    const unverified = deadline(oa, t("19:09:01"), "unverified");
    const pendingJ = recordOf(unverified.state, J_WHOLE);
    expect([pendingJ?.effective, pendingJ != null && "expiryPending" in pendingJ && pendingJ.expiryPending === true, effectiveOf(unverified.state, OA_WHOLE),
      shownSubjects(unverified.state)]).toEqual(["active", true, "released", [OA_WHOLE]]);
    const awaiting = deadline(oa, t("19:09:01"), "awaiting");
    expect([awaiting.state === oa, effectiveOf(awaiting.state, OA_WHOLE), shownSubjects(awaiting.state)]).toEqual([true, "aliased", [J_WHOLE]]);
    const verified = B.tick(unverified.state, t("19:10:00"));
    expect([effectiveOf(verified.state, J_WHOLE), effectiveOf(verified.state, OA_WHOLE), verified.intents]).toEqual(["expired", "released", []]);
    // 時計が進んだ unverified の期限処理では VPOA50 の期限も過ぎているので見送り、時計が戻った verified の期限処理で判定し直す。
    const ahead = deadline(oa, t("19:41:00"), "unverified");
    const aheadJ = recordOf(ahead.state, J_WHOLE);
    expect([aheadJ != null && "expiryPending" in aheadJ && aheadJ.expiryPending === true, effectiveOf(ahead.state, OA_WHOLE), shownSubjects(ahead.state), ahead.intents])
      .toEqual([true, "aliased", [], []]);
    const back = deadline(ahead.state, t("19:20:00"), "verified");
    expect([effectiveOf(back.state, J_WHOLE), effectiveOf(back.state, OA_WHOLE), recordOf(back.state, OA_WHOLE)?.retainUntil, shownSubjects(back.state), back.intents])
      .toEqual(["expired", "released", t("19:40:00"), [OA_WHOLE], []]);
  });

  // acceptance: P4-UBN-T04（AC01・AC03 (a)(b)(c)）。
  it("P4-UBN-T04 acceptance / AC01,AC03: a replaced linear report releases the VPOA50 unless the new report is itself its counterpart", () => {
    const linked = () => B.send(B.send(B.emptyState(), K1, linear, t("17:09:01")).state, OA, undefined, t("17:09:02")).state;
    const H_PARENT = "normal/VPBS50/HJPTK202608221735", H2_PARENT = "normal/VPBS50/HJPTK202608221720";
    const occurred = pipe(condition("線状降水帯発生"), time("17:35:00"));
    const replaced = B.send(linked(), K1, pipe(occurred, B.eventId("HJPTK202608221735")), t("17:35:00"));
    expect([effectiveOf(replaced.state, J_PARENT), effectiveOf(replaced.state, OA_WHOLE), new Set(shownSubjects(replaced.state)), ownIntents(replaced, OA_WHOLE)])
      .toEqual(["replaced", "released", new Set([H_PARENT, OA_WHOLE]), []]);
    const itself = B.send(linked(), K1, occurred, t("17:35:00"));
    expect([effectiveOf(itself.state, OA_WHOLE), shownSubjects(itself.state)]).toEqual(["aliased", [K_PARENT]]);
    const h2 = B.send(linked(), K1, pipe(B.tags([{ condition: "線状降水帯発生", areas: [{ code: "130020" }] }]), B.eventId("HJPTK202608221720"), time("17:20:00")), t("17:20:00"));
    const follow = B.send(h2.state, K1, pipe(B.tags([{ condition: "線状降水帯直前", areas: [{ code: "130020" }] }]), B.eventId(J), time("17:35:00")), t("17:35:00"));
    expect([effectiveOf(h2.state, OA_WHOLE), effectiveOf(follow.state, J_PARENT), effectiveOf(follow.state, OA_WHOLE), new Set(shownSubjects(follow.state))])
      .toEqual(["aliased", "active", "released", new Set([H2_PARENT, OA_WHOLE])]);
  });

  // contractBoundary: P4-BF-T07（P4-BF-AC04 (2)(5)）。発生が消えて予測がまた見えても、出ている VPOA50 は自分の期限まで出る。
  it("P4-BF-T07 contractBoundary / AC04: a forecast that comes back leaves the released VPOA50 alone", () => {
    const linked = B.send(B.send(B.emptyState(), K1, linear, t("17:09:01")).state, OA, time("17:40:00"), t("17:09:02")).state;
    const occurred = B.send(linked, K1, pipe(B.tags([{ condition: "線状降水帯発生", areas: [{ code: "130020" }] }]), B.eventId("HJPTK202608221720"), time("17:20:00")), t("17:20:00")).state;
    const hidden = B.send(occurred, K1, pipe(B.tags([{ condition: "線状降水帯直前", areas: [{ code: "130020" }] }]), B.eventId(J), time("17:35:00")), t("17:35:00"));
    expect([effectiveOf(hidden.state, OA_WHOLE), new Set(shownSubjects(hidden.state))]).toEqual(["released", new Set(["normal/VPBS50/HJPTK202608221720", OA_WHOLE])]);
    const back = B.tick(hidden.state, t("19:20:00"));
    expect([effectiveOf(back.state, OA_WHOLE), new Set(shownSubjects(back.state)), back.intents]).toEqual(["released", new Set([J_PARENT, OA_WHOLE]), []]);
    expect([shownSubjects(B.tick(back.state, t("19:40:00") - 1).state).length, shownSubjects(B.tick(back.state, t("19:40:00")).state)]).toEqual([2, [J_PARENT]]);
    // 時計を待っている間に、期限を過ぎた発生の続報が対応報の予測を隠した時も出す（ヘルツの 2 巡目の P2-2）。予測の記録と待っている通知は変えない（P4-UBN-AC03 (4)）。
    const occurrence = (areas: readonly string[], reported: string) => pipe(B.tags([{ condition: "線状降水帯発生", areas: areas.map((code) => ({ code })) }]), B.eventId("HJPTK202608221720"), time(reported));
    const apart = B.send(linked, K1, occurrence(["130020"], "17:20:00"), t("17:20:00")).state;
    const aliased = B.send(apart, OA, pipe(B.serial("2"), time("18:30:00")), t("18:30:01")).state;
    const late = reduceBriefingUnit(aliased, { kind: "receive", material: B.decodeFixture(K1, pipe(occurrence(["130010", "130020"], "17:35:00"), B.serial("2"))), clock: B.clock(t("20:10:00")), basis: "awaiting" });
    expect([effectiveOf(aliased, OA_WHOLE), new Set(shownSubjects(late.state)), late.intents, recordOf(late.state, J_PARENT) === recordOf(aliased, J_PARENT),
      late.state.intents.filter((item) => item.subject === J_PARENT)]).toEqual(["aliased", new Set(["normal/VPBS50/HJPTK202608221720", OA_WHOLE]), [], true,
      aliased.intents.filter((item) => item.subject === J_PARENT)]);
    const checked = B.tick(late.state, t("20:10:30"));
    expect([shownSubjects(checked.state), checked.intents, shownSubjects(B.tick(checked.state, t("20:30:00")).state)]).toEqual([[OA_WHOLE], [], []]);
    // 予測自身の続報が、期限を過ぎて届いて発生に全部隠れた時も出す（ヘルツの 3 巡目の P2-1）。
    const awaited = (state: BriefingUnitState, transform: (xml: string) => string, now: string) =>
      reduceBriefingUnit(state, { kind: "receive", material: B.decodeFixture(K1, transform), clock: B.clock(t(now)), basis: "awaiting" });
    const forecast = (id: string, reported: string) => pipe(B.tags([{ condition: "線状降水帯直前", areas: [{ code: "130020" }] }]), B.eventId(id), time(reported));
    const own = awaited(aliased, pipe(forecast(J, "17:25:00"), B.serial("2")), "20:26:00");
    expect([effectiveOf(own.state, J_PARENT), new Set(shownSubjects(own.state)), own.intents, shownSubjects(B.tick(own.state, t("20:26:30")).state)])
      .toEqual(["active", new Set(["normal/VPBS50/HJPTK202608221720", OA_WHOLE]), [], [OA_WHOLE]]);
    // 隠れた予測は、期限を過ぎた続報を受ける足場にしない（同 P2-2）。予測は時計を確かめた後に、自分の期限まで出る。
    const Y = "YJPTK202608221725", Y_PARENT = `normal/VPBS50/${Y}`;
    const behind = B.send(aliased, K1, forecast(Y, "17:25:00"), t("18:31:00")).state;
    const turned = awaited(behind, pipe(occurrence(["130010"], "17:35:00"), B.eventId(Y), B.serial("2")), "19:40:00");
    const later = B.tick(turned.state, t("19:40:30")).state;
    expect([outcome(turned), turned.state === behind, new Set(shownSubjects(later)), new Set(shownSubjects(B.tick(later, t("20:25:00") - 1).state))])
      .toEqual([["stale"], true, new Set([J_PARENT, Y_PARENT]), new Set([Y_PARENT, OA_WHOLE])]);
  });

  // contractBoundary: P4-UBN-T05（AC03 (d)、P4-UBN-D-OVERWRITE=A）。
  it("P4-UBN-T05 contractBoundary / AC03: another branch overwriting the parent record releases the VPOA50", () => {
    const linked = B.send(B.send(B.emptyState(), K1, linear, t("17:09:01")).state, OA, undefined, t("17:09:02")).state;
    const overwritten = B.send(linked, K1, pipe(linear, B.eventId("JPTK202608221709_202608221740"), time("17:40:00")), t("17:40:00"));
    const parent = recordOf(overwritten.state, J_PARENT);
    expect([parent != null && "eventId" in parent ? parent.eventId : null, effectiveOf(overwritten.state, OA_WHOLE), new Set(shownSubjects(overwritten.state)),
      ownIntents(overwritten, OA_WHOLE)]).toEqual(["JPTK202608221709_202608221740", "released", new Set([J_PARENT, OA_WHOLE]), []]);
  });

  // acceptance: P4-UBN-T06（AC01 (5)・AC03 (4) (e)、P4-UBN-D-LATE=B）。
  it("P4-UBN-T06 acceptance / AC01,AC03: a late newer version that hides the last linked report releases the VPOA50 and keeps the late outcome", () => {
    const lateVersion = pipe(B.eventId(J), withoutTags, B.serial("2"), time("17:39:00"));
    const linked = (oaTime: string) => B.send(B.send(B.emptyState(), K1, linear, t("17:09:01")).state, OA, time(oaTime), at(`2026-08-22T${oaTime}+09:00`) + 1_000).state;
    const oa = linked("18:30:00");
    const late = B.send(oa, K1, lateVersion, t("19:54:00"));
    expect([effectiveOf(oa, OA_WHOLE), effectiveOf(late.state, J_PARENT), effectiveOf(late.state, OA_WHOLE), recordOf(late.state, OA_WHOLE)?.retainUntil,
      shownSubjects(late.state), late.intents, late.decisions[0], late.outcomes,
      late.displayChanges.map((item) => [item.subject, item.after?.unit === "U-B" ? item.after.current?.effective ?? null : item.removal])]).toEqual([
      "aliased", "expired", "released", t("20:30:00"), [OA_WHOLE], [],
      expect.objectContaining({ decision: "changed", change: "semantic", currentEstablished: null }), [{ kind: "accepted", change: "semantic", subjects: [] }],
      [[J_PARENT, "expired"], [OA_WHOLE, "released"]]]);
    // VPOA50 の ReportDateTime が 17:40 なら自分の期限 19:40:00 も過ぎているので aliased のまま（P4-UBN-D-PAST=A）。
    const past = B.send(linked("17:40:00"), K1, lateVersion, t("19:54:00"));
    expect([effectiveOf(past.state, OA_WHOLE), shownSubjects(past.state)]).toEqual(["aliased", []]);
  });

  // regression: P4-UBN-T07（AC03 (4)・P4-UBN-RES-01、2 巡目の総合レビューの P2）。時計が awaiting の遅着では新しい版が見えたまま残るので、
  // 同じ EventID なら外れた対応報は無く、解放の判定（VPOA50 の subject の索引の引き）をしない。別の EventID の遅着は判定して解放する。
  it("P4-UBN-T07 regression / AC03,RES-01: an awaiting late version of the same EventID stays visible, frees nothing and skips the release lookups", async () => {
    const linked = B.send(B.send(B.emptyState(), K1, linear, t("17:09:01")).state, OA, time("18:30:00"), t("18:30:01")).state;
    const late = (eventId: string) => B.decodeFixture(K1, pipe(B.eventId(eventId), withoutTags, B.serial("2"), time("17:39:00")));
    const receive = (material: ReturnType<typeof late>) => reduceBriefingUnit(linked, { kind: "receive", material, clock: B.clock(t("19:54:00")), basis: "awaiting" });
    const sameMaterial = late(J), otherMaterial = late("JPTK202608221709_202608221740");
    const { vi } = await import("vitest");
    const get = vi.spyOn(Map.prototype, "get");
    const lookups = () => get.mock.calls.filter(([key]) => key === OA_WHOLE).length;
    try {
      const same = receive(sameMaterial);
      const sameLookups = lookups();
      get.mockClear();
      const other = receive(otherMaterial);
      const parentOf = (state: BriefingUnitState) => { const parent = recordOf(state, J_PARENT); return [parent?.effective, parent != null && "eventId" in parent ? parent.eventId : null]; };
      expect([parentOf(same.state), recordOf(same.state, OA_WHOLE) === recordOf(linked, OA_WHOLE), same.displayChanges.filter((item) => item.subject === OA_WHOLE), sameLookups,
        parentOf(other.state), effectiveOf(other.state, OA_WHOLE), other.displayChanges.some((item) => item.subject === OA_WHOLE)]).toEqual([
        ["active", J], true, [], 0,
        ["active", "JPTK202608221709_202608221740"], "released", true]);
    } finally { get.mockRestore(); }
  });
});
