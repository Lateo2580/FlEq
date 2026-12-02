import { describe, expect, it } from "vitest";

import type { JsonValue, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { BriefingUnitState, BriefingUnitStep } from "../../contracts/p3-briefing-unit.types";
import { briefingUnitCodec, reduceBriefingUnit, toBriefingView } from "../../src/units/briefing/briefing-unit";
import * as B from "./briefing-fixture";

// P4-UB-SNOW-BRANCH-001 の試験（T01〜T04）。報は公式サンプルの fixture を試験の中で書き換えて作る（P4-UBS-D-FIXTURE=B）。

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

  const Y_PARENT = "normal/VPBS50/YJPNB202608270448", Y_WHOLE = "normal/VPBS50/YJPNB202608270448_202608270448";
  const toSnow = (time: string) => (xml: string) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
    .replace("<DateTime>2026-08-26T19:48:41Z</DateTime>", `<DateTime>${time}</DateTime>`).replace("<Condition>線状降水帯直前</Condition>", "<Condition>短時間大雪</Condition>");
  const receiveY = (state: BriefingUnitState, transform: (xml: string) => string, now: number, basis: WallBasis = "verified") =>
    reduceBriefingUnit(state, { kind: "receive", material: B.decodeFixture(Y, transform), clock: B.clock(now), basis });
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

  it("P4-UBS-T03 contractBoundary / AC03 (1): a move at 256 records evicts nothing, and an invisible parent only adds the whole subject", () => {
    let full = receiveY(B.emptyState(), (xml) => xml, at("2026-08-27T04:48:30+09:00")).state;
    for (let index = 0; index < 255; index += 1) {
      full = B.send(full, SNOW, pipe(B.eventId(`JPOD${100_000 + index}_202608270448`), B.retime("2026-08-27T04:48:00+09:00")), at("2026-08-27T04:49:00+09:00")).state;
    }
    const moved = receiveY(full, toSnow("2026-08-26T19:50:41Z"), at("2026-08-27T04:51:00+09:00"));
    expect([moved.state.currents.length, moved.diagnostics.some((item) => item.reason === "briefingCapacityEvicted"),
      moved.state.currents.filter((item) => item.subject.startsWith(Y_PARENT)).map((item) => item.subject)]).toEqual([256, false, [Y_WHOLE]]);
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
});
