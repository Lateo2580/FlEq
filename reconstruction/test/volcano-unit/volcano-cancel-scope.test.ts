import { describe, expect, it } from "vitest";

import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { VolcanoUnitState, VolcanoUnitStep } from "../../contracts/p3-volcano-unit.types";
import { reduceVolcanoUnit, toVolcanoView, volcanoUnitCodec } from "../../src/units/volcano/volcano-unit";
import { clock, decodeFixture, decodeXml, emptyState, fixtureXml, receive, replaceTag, retime } from "./volcano-fixture";

// P4-VOLCANO-CANCEL-SCOPE-001: 報の種類（VFVO56・VFVO52・VFVO54・VFVO55）ごとに記録を分け、取消は自分の種類の記録だけに効く。
// 列は契約の表 §2（S1〜S6・S3'・S6'）。合成の入力は既存の fixture の字を替えて作る（fixture の file は足さない）。

const at = (iso: string) => Date.parse(iso);
const step = (state: VolcanoUnitState, material: ReturnType<typeof decodeXml>, iso: string): VolcanoUnitStep =>
  receive(state, material, clock(at(iso)));
const eruptions = (state: VolcanoUnitState) => toVolcanoView(state).eruptions.map((item) => `${item.subject}:${item.flash ? "VFVO56" : "VFVO52"}`);
const ashfalls = (state: VolcanoUnitState) => toVolcanoView(state).ashfalls.map((item) => `${item.subject}:${item.variant}@${item.forecastEndsAt}`);
const fresh = (result: VolcanoUnitStep) => result.intents.map((item) => `${item.subject}:${item.channel}:${item.payload.level}`);
const pendingOf = (state: VolcanoUnitState) => state.intents.filter((item) => item.disposition === "pending")
  .map((item) => `${item.subject}:${item.channel}:${item.payload.level}`);

const FLASH = "normal/volcano:eruption/20140927120000_312", OBSERVED = "normal/VFVO52/20140927120000_312";
const RAPID = "normal/VFVO54/506", DETAIL = "normal/volcano:ashfall/506";
const rapidEnd = at("2021-05-14T13:31:00+09:00"), detailEnd = at("2021-05-14T19:00:00+09:00");
const RAPID_XML = "66_01_02_210514_VFVO54", DETAIL_XML = "66_01_03_210514_VFVO55", DETAIL_CANCEL_XML = "synthetic_VFVO55_cancel";

// 噴火観測報（合成）: 43_01_01 の EventID・ReportDateTime・Control/DateTime・火山コードを S1 の噴火速報（67_01_01）に合わせた。
const observed = () => decodeFixture("43_01_01_200522_VFVO52", (xml) => replaceTag("DateTime", "2014-09-27T03:01:00Z")(
  retime("2014-09-27T12:00:00+09:00")(replaceTag("EventID", "20140927120000_312")(xml.replaceAll("<Code>306</Code>", "<Code>312</Code>")))));
// 噴火速報の取消（合成）: 67_01_04 の Control/DateTime と ReportDateTime を S1 の時刻へ替えた。
const flashCancel = () => decodeFixture("67_01_04_140927_VFVO56", (xml) => replaceTag("DateTime", "2014-09-27T03:01:30Z")(
  retime("2014-09-27T12:01:00+09:00")(xml)));
// 降灰予報（速報）の取消（合成）: synthetic_VFVO55_cancel の題を速報に、時刻を替え、headType VFVO54 で渡す（火山コードは持たない）。
const rapidCancel = (control = "2021-05-14T03:55:00Z", report = "2021-05-14T12:55:00+09:00", origin: "replay" | "recovery" = "replay") =>
  decodeXml(replaceTag("DateTime", control)(retime(report)(fixtureXml(DETAIL_CANCEL_XML).replaceAll("降灰予報（詳細）", "降灰予報（速報）"))),
    "VFVO54", undefined, origin);

// 同じ報の速報（合成）: 66_01_02 の ReportDateTime と Control/DateTime を 66_01_03 と同じにした（表 §2 の S5）。
const sameReport = () => decodeFixture(RAPID_XML, (xml) => replaceTag("DateTime", "2021-05-14T03:51:00Z")(retime("2021-05-14T12:51:00+09:00")(xml)));

describe("P4-VOLCANO-CANCEL-SCOPE-001", () => {
  // 実不具合: 構造的欠陥台帳 191 の (1)。噴火速報の取消で、同じ EventID の噴火観測報のカードが消えていた。
  it("P4-VCS-T02 regression / AC01: a flash cancel leaves the observation report of the same EventID", () => {
    const s0 = step(emptyState(), decodeFixture("67_01_01_140927_VFVO56"), "2014-09-27T12:00:12+09:00");
    const s1 = step(s0.state, observed(), "2014-09-27T12:01:00+09:00");
    const s2 = step(s1.state, flashCancel(), "2014-09-27T12:01:30+09:00");
    expect({ after0: eruptions(s0.state), after1: eruptions(s1.state), after2: eruptions(s2.state) }).toEqual({
      after0: [`${FLASH}:VFVO56`], after1: [`${FLASH}:VFVO56`, `${OBSERVED}:VFVO52`], after2: [`${OBSERVED}:VFVO52`] });
    expect(fresh(s2)).toEqual([`${FLASH}:desktop:cancel`, `${FLASH}:sound:cancel`]);
    expect(pendingOf(s2.state).filter((item) => item.startsWith(OBSERVED))).toEqual(pendingOf(s1.state).filter((item) => item.startsWith(OBSERVED)));
    expect(pendingOf(s1.state).filter((item) => item.startsWith(OBSERVED))).not.toEqual([]);
  });

  // 実不具合: 構造的欠陥台帳 191 の (2)。降灰予報の速報の取消で、詳細の予報（19:00 まで）のカードが消えていた。
  it("P4-VCS-T03 regression / AC01・AC02: a rapid ashfall cancel leaves the detailed forecast", () => {
    const s0 = step(emptyState(), decodeFixture("66_01_02_210514_VFVO54"), "2021-05-14T12:40:00+09:00");
    const s1 = step(s0.state, decodeFixture("66_01_03_210514_VFVO55"), "2021-05-14T12:51:00+09:00");
    const s2 = step(s1.state, rapidCancel(), "2021-05-14T12:55:00+09:00");
    expect({ after1: ashfalls(s1.state), after2: ashfalls(s2.state) }).toEqual({
      after1: [`${RAPID}:VFVO54@${rapidEnd}`, `${DETAIL}:VFVO55@${detailEnd}`], after2: [`${DETAIL}:VFVO55@${detailEnd}`] });
    expect(s2.state.ashfalls.find((item) => item.subject === RAPID)?.effective).toBe("cancelled");
    expect(fresh(s2)).toEqual([`${RAPID}:desktop:cancel`, `${RAPID}:sound:cancel`]);
  });

  // 受入条件: 表 §2 の S4。詳細 A の後に次の噴火の速報 B が来て、B が取り消されても A は残る。
  it("P4-VCS-T04 acceptance / AC01・AC02: a newer rapid report and its cancel leave the earlier detailed forecast", () => {
    // 速報 B（合成）: 66_01_02 の時刻（ReportDateTime・Control/DateTime・予報の期間）を全部 55 分後へずらした。
    const later = (xml: string) => xml.replace(/2021-05-14T\d\d:\d\d:\d\d(?:Z|\+09:00)/g, (text) => {
      const moved = new Date(Date.parse(text) + 55 * 60_000);
      return text.endsWith("Z") ? moved.toISOString().replace(".000Z", "Z")
        : new Date(moved.getTime() + 32_400_000).toISOString().replace(".000Z", "+09:00");
    });
    const s0 = step(emptyState(), decodeFixture(DETAIL_XML), "2021-05-14T12:51:00+09:00");
    const s1 = step(s0.state, decodeFixture(RAPID_XML, later), "2021-05-14T13:35:00+09:00");
    const s2 = step(s1.state, rapidCancel("2021-05-14T04:40:00Z", "2021-05-14T13:40:00+09:00"), "2021-05-14T13:40:00+09:00");
    expect({ after1: ashfalls(s1.state), after2: ashfalls(s2.state) }).toEqual({
      after1: [`${DETAIL}:VFVO55@${detailEnd}`, `${RAPID}:VFVO54@${rapidEnd + 55 * 60_000}`], after2: [`${DETAIL}:VFVO55@${detailEnd}`] });
  });

  // 今の決まりを守る（P4-VREC-AC01 (1)）: 13:31 に速報だけ、19:00 に詳細も消える。期限切れの速報が残る state から進めるため、2 回続けて進める。
  it("P4-VREC-T01 regression / P4-VREC-AC01: the rapid and detailed forecasts expire one by one at their own ends", () => {
    const rapid = step(emptyState(), decodeFixture(RAPID_XML), "2021-05-14T12:40:00+09:00");
    const both = step(rapid.state, decodeFixture(DETAIL_XML), "2021-05-14T12:51:00+09:00");
    const first = reduceVolcanoUnit(both.state, { kind: "deadline", clock: clock(rapidEnd) });
    const second = reduceVolcanoUnit(first.state, { kind: "deadline", clock: clock(detailEnd) });
    expect([ashfalls(first.state), ashfalls(second.state)]).toEqual([[`${DETAIL}:VFVO55@${detailEnd}`], []]);
  });

  // 契約境界: 表 §2 の S5（同じ報の速報と詳細）。両順とも両方のカードと両方の未配送の通知が残る。
  it("P4-VCS-T05 (i) contractBoundary / AC01・AC02: a same-report rapid and detail pair keeps both cards and both notices", () => {
    for (const order of [[sameReport, () => decodeFixture(DETAIL_XML)], [() => decodeFixture(DETAIL_XML), sameReport]]) {
      const first = step(emptyState(), order[0](), "2021-05-14T12:51:00+09:00"), second = step(first.state, order[1](), "2021-05-14T12:51:00+09:00");
      expect([ashfalls(second.state).sort(), pendingOf(second.state).sort()]).toEqual([
        [`${RAPID}:VFVO54@${rapidEnd}`, `${DETAIL}:VFVO55@${detailEnd}`].sort(),
        [`${DETAIL}:desktop:normal`, `${DETAIL}:sound:normal`, `${RAPID}:desktop:warning`, `${RAPID}:sound:warning`].sort()]);
    }
  });

  // 契約境界: 表 §2 の S6。詳細だけの state に速報の取消（火山コード無し）を live と取り直しで渡す。速報の取消だけを覚え、詳細は変えない（P4-VREC-AC08）。
  it("P4-VCS-T05 (ii) contractBoundary / AC01: a rapid cancel without a rapid record leaves the detail, live and in recovery", () => {
    const detailOnly = step(emptyState(), decodeFixture(DETAIL_XML), "2021-05-14T12:51:00+09:00").state;
    for (const origin of ["replay", "recovery"] as const) {
      const result = step(detailOnly, rapidCancel(undefined, undefined, origin), "2021-05-14T12:55:00+09:00");
      expect([result.state.ashfalls[0], result.state.ashfalls.slice(1).map((item) => [item.subject, item.effective]), fresh(result),
        result.decisions.map((item) => [item.subject, item.decision, "reason" in item ? item.reason : null]), result.diagnostics], origin)
        .toEqual([detailOnly.ashfalls[0], [[RAPID, "cancelled"]], [], [[RAPID, "changed", null]], []]);
    }
  });

  // 契約境界: 表 §2 の S3'。空の state に詳細の取消 12:52、その後に速報 66_01_02 の再送（12:52）を取り直しで渡す。
  it("P4-VCS-T05 (iii) contractBoundary / AC02: recovery of a detail cancel then the rapid report shows the rapid card silently", () => {
    const cancelFirst = step(emptyState(), decodeXml(fixtureXml(DETAIL_CANCEL_XML), "VFVO55", undefined, "recovery"), "2021-05-14T12:52:00+09:00");
    const resent = step(cancelFirst.state, decodeXml(fixtureXml(RAPID_XML), "VFVO54", undefined, "recovery"), "2021-05-14T12:52:00+09:00");
    expect([ashfalls(resent.state), fresh(cancelFirst), fresh(resent), resent.state.intents]).toEqual([[`${RAPID}:VFVO54@${rapidEnd}`], [], [], []]);
  });

  // 受入条件（P4-VREC-AC08）: 先に届いた降灰の取消を覚え、後から届く取り消された予報を画面に出さず鳴らさない。
  it("P4-VREC-T10 acceptance / P4-VREC-AC08: an ashfall cancel that arrives first keeps its cancelled forecast off the screen and silent", () => {
    const saved = (state: VolcanoUnitState) => reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(state),
      clock: clock(at("2021-05-14T12:55:00+09:00")) }).state;
    const quiet = (result: VolcanoUnitStep) => [ashfalls(result.state), result.displayChanges, result.intents, result.diagnostics];
    const detailCancel = (origin: "replay" | "recovery") => decodeXml(fixtureXml(DETAIL_CANCEL_XML), "VFVO55", undefined, origin);
    for (const [name, family, subject, cancel, later] of [
      [DETAIL_XML, "VFVO55", DETAIL, detailCancel, "2021-05-14T12:56:00+09:00"],
      [RAPID_XML, "VFVO54", RAPID, (origin: "replay" | "recovery") => rapidCancel(undefined, undefined, origin), "2021-05-14T12:56:00+09:00"]] as const)
      for (const origin of ["replay", "recovery"] as const) for (const restart of [false, true]) {
        const label = `${family} ${origin} ${restart}`;
        const first = step(emptyState(), cancel(origin), "2021-05-14T12:55:00+09:00");
        expect([quiet(first), first.state.ashfalls.map((item) => [item.subject, item.effective])], label).toEqual([[[], [], [], []], [[subject, "cancelled"]]]);
        const state = restart ? saved(first.state) : first.state;
        const old = step(state, decodeXml(fixtureXml(name), family, undefined, origin), "2021-05-14T12:55:10+09:00");
        expect([quiet(old), old.state.ashfalls], label).toEqual([[[], [], [], []], state.ashfalls]);
        // 取消より新しい予報は今のとおり出る。
        const next = step(old.state, decodeFixture(name, retime(later)), later);
        expect([ashfalls(next.state).length, fresh(next).length], label).toEqual([1, 2]);
      }

    // 定時（live だけ）: 取り消された予報は待ちに入らず、別の火山の待ちと、取消より新しい予報の通知は出る。
    const scheduledCancel = decodeXml(replaceTag("DateTime", "2021-05-17T05:01:00Z")(retime("2021-05-17T14:01:00+09:00")(
      fixtureXml(DETAIL_CANCEL_XML).replaceAll("降灰予報（詳細）", "降灰予報（定時）"))), "VFVO53");
    const t0 = at("2021-05-17T14:01:00+09:00"), tick = (state: VolcanoUnitState, ms: number) =>
      reduceVolcanoUnit(state, { kind: "deadline", clock: clock(t0 + ms, ms) }).intents.map((item) => item.payload.body);
    const held = receive(emptyState(), scheduledCancel, clock(t0, 0));
    const late = receive(held.state, decodeFixture("66_01_01_210517_VFVO53"), clock(t0 + 1_000, 1_000));
    expect([quiet(held), quiet(late), late.state.batch, tick(late.state, 9_000)]).toEqual([[[], [], [], []], [[], [], [], []], null, []]);
    const newer = receive(late.state, decodeFixture("66_01_01_210517_VFVO53", retime("2021-05-17T14:02:00+09:00")), clock(t0 + 60_000, 60_000));
    expect(tick(newer.state, 68_000)).toEqual(Array(2).fill("桜島 / 降灰予報（定時） / 小さな噴石の落下"));

    // 相手の無い速報の取消は、続けて 2 通来ても、待っている別の火山の定時の通知を消さない。
    const other = decodeFixture("66_01_01_210517_VFVO53", (xml) => xml.replaceAll("<Code>506</Code>", "<Code>507</Code>").replaceAll("<Name>桜島</Name>", "<Name>霧島山</Name>"));
    let waiting = receive(emptyState(), other, clock(t0, 0)).state;
    for (const second of ["10", "20"]) waiting = receive(waiting, rapidCancel(`2021-05-17T05:01:${second}Z`, `2021-05-17T14:01:${second}+09:00`),
      clock(t0 + Number(second) * 100, Number(second) * 100)).state;
    expect([waiting.ashfalls.map((item) => item.effective), tick(waiting, 8_000)]).toEqual([["cancelled"], Array(2).fill("霧島山 / 降灰予報（定時） / 小さな噴石の落下")]);

    // 3 桁でない EventID の取消は今のまま（(6)）: 1 件に結び付けば、取り消し済みの予報への次の取消でも、待っている定時の通知を消す。
    const named = replaceTag("EventID", "506_1");
    const namedCancel = (control: string, report: string) => decodeXml(named(replaceTag("DateTime", control)(retime(report)(fixtureXml(DETAIL_CANCEL_XML)))), "VFVO54");
    let bound = step(emptyState(), decodeFixture(RAPID_XML, (xml) => named(xml.replaceAll("2021-05-14", "2021-05-17"))), "2021-05-17T12:40:00+09:00").state;
    bound = step(bound, namedCancel("2021-05-17T03:50:00Z", "2021-05-17T12:50:00+09:00"), "2021-05-17T12:50:00+09:00").state;
    bound = receive(bound, other, clock(t0, 0)).state;
    expect([bound.ashfalls.map((item) => item.effective), bound.batch?.subjects]).toEqual([["cancelled"], ["normal/VFVO53/507"]]);
    bound = receive(bound, namedCancel("2021-05-17T05:01:10Z", "2021-05-17T14:01:10+09:00"), clock(t0 + 1_000, 1_000)).state;
    expect([bound.ashfalls.map((item) => item.effective), bound.batch]).toEqual([["cancelled"], null]);

    // 同じ火山の予報が別の EventID で在る時は覚えず、その予報を消さない。
    const shown = step(emptyState(), decodeFixture(DETAIL_XML, named), "2021-05-14T12:51:00+09:00").state;
    const apart = step(shown, detailCancel("replay"), "2021-05-14T12:52:00+09:00");
    expect([apart.state.ashfalls, apart.intents, apart.diagnostics.map((item) => `${item.level}:${item.reason}`)]).toEqual([
      shown.ashfalls, [], ["WARN:requiredStructureMissing"]]);

    // 3 桁でない EventID の取消は覚えない。
    const unknown = step(emptyState(), decodeXml(replaceTag("EventID", "506_1")(fixtureXml(DETAIL_CANCEL_XML)), "VFVO55"), "2021-05-14T12:52:00+09:00");
    expect([unknown.state.ashfalls, unknown.diagnostics.map((item) => `${item.level}:${item.reason}`)]).toEqual([[], ["WARN:requiredStructureMissing"]]);
  });

  // 契約境界: AC03 (1)(2)。v9 の保存は読み、記録・通知の subject の形と family、flash・variant と family の合わない行と v8 の保存は読まない。
  it("P4-VCS-T05 (iv) contractBoundary / AC03: the v9 codec rejects rows whose subject, flash or variant disagree with the family", () => {
    const decoded = (value: object) => volcanoUnitCodec.decode(JSON.parse(JSON.stringify(value)) as JsonValue).kind;
    const eruption = volcanoUnitCodec.encode(step(emptyState(), observed(), "2014-09-27T12:01:00+09:00").state);
    const pair = volcanoUnitCodec.encode(step(step(emptyState(), sameReport(), "2021-05-14T12:51:00+09:00").state,
      decodeFixture(DETAIL_XML), "2021-05-14T12:51:00+09:00").state);
    expect([volcanoUnitCodec.schemaVersion, eruption.eruptions.map((item) => item.subject), decoded(eruption), pair.ashfalls.map((item) => item.subject),
      pair.intents.map((item) => item.subject).sort(), decoded(pair)])
      .toEqual(["p3-volcano-unit-v9", [OBSERVED], "restored", [RAPID, DETAIL], [RAPID, RAPID, DETAIL, DETAIL], "restored"]);
    expect(decoded({ ...eruption, eruptions: eruption.eruptions.map((item) => ({ ...item, subject: FLASH, source: { ...item.source, subject: FLASH } })) }))
      .toBe("invalid");
    expect(decoded({ ...eruption, eruptions: eruption.eruptions.map((item) => ({ ...item, flash: true })) })).toBe("invalid");
    expect(decoded({ ...pair, ashfalls: pair.ashfalls.map((item) => item.subject === RAPID ? { ...item, variant: "VFVO55" } : item) })).toBe("invalid");
    // 詳細の通知に速報の subject を持たせた行（読むと速報の取消で詳細の pending も消える）。
    expect(decoded({ ...pair, intents: pair.intents.map((item) => item.subject === DETAIL ? { ...item, subject: RAPID, source: { ...item.source, subject: RAPID } } : item) }))
      .toBe("invalid");
    expect(decoded({ ...eruption, schemaVersion: "p3-volcano-unit-v8" })).toBe("invalid");
  });
});
