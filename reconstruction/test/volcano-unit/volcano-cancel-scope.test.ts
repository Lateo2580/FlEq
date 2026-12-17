import { describe, expect, it } from "vitest";

import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { VolcanoUnitState, VolcanoUnitStep } from "../../contracts/p3-volcano-unit.types";
import { toVolcanoView, volcanoUnitCodec } from "../../src/units/volcano/volcano-unit";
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

  // 契約境界: 同じ報の対（S5）、結び付く相手の無い取消（S6）、取り直し（S3'）、codec の subject と family・版（AC03）。
  it("P4-VCS-T05 contractBoundary / AC01・AC02・AC03: same-report pair, unmatched cancel, recovery and the v9 codec", () => {
    // (i) S5: 速報（合成、ReportDateTime と Control/DateTime を 66_01_03 と同じにした）と詳細を両順で。
    const sameReport = () => decodeFixture(RAPID_XML, (xml) => replaceTag("DateTime", "2021-05-14T03:51:00Z")(retime("2021-05-14T12:51:00+09:00")(xml)));
    for (const order of [[sameReport, () => decodeFixture(DETAIL_XML)], [() => decodeFixture(DETAIL_XML), sameReport]]) {
      const first = step(emptyState(), order[0](), "2021-05-14T12:51:00+09:00"), second = step(first.state, order[1](), "2021-05-14T12:51:00+09:00");
      expect([ashfalls(second.state).sort(), pendingOf(second.state).sort()]).toEqual([
        [`${RAPID}:VFVO54@${rapidEnd}`, `${DETAIL}:VFVO55@${detailEnd}`].sort(),
        [`${DETAIL}:desktop:normal`, `${DETAIL}:sound:normal`, `${RAPID}:desktop:warning`, `${RAPID}:sound:warning`].sort()]);
    }
    // (ii) S6: 詳細だけの state に速報の取消（火山コード無し）を live と取り直しで渡す。
    const detailOnly = step(emptyState(), decodeFixture(DETAIL_XML), "2021-05-14T12:51:00+09:00").state;
    for (const origin of ["replay", "recovery"] as const) {
      const result = step(detailOnly, rapidCancel(undefined, undefined, origin), "2021-05-14T12:55:00+09:00");
      // 結び付く相手が無いので取消の記憶も作らない（P3-C9-CANCEL-SCOPE (3)）。
      expect([result.state.ashfalls, fresh(result)], origin).toEqual([detailOnly.ashfalls, []]);
    }
    // (iii) S3': 空の state に詳細の取消 12:52、その後に速報 66_01_02 の再送（12:52）を取り直しで渡す。
    const cancelFirst = step(emptyState(), decodeXml(fixtureXml(DETAIL_CANCEL_XML), "VFVO55", undefined, "recovery"), "2021-05-14T12:52:00+09:00");
    const resent = step(cancelFirst.state, decodeXml(fixtureXml(RAPID_XML), "VFVO54", undefined, "recovery"), "2021-05-14T12:52:00+09:00");
    expect([ashfalls(resent.state), fresh(cancelFirst), fresh(resent), resent.state.intents]).toEqual([[`${RAPID}:VFVO54@${rapidEnd}`], [], [], []]);
    // (iv) codec: 噴火観測報の記録を持つ v9 の保存は読み、subject を噴火速報の形に替えた行と v8 の保存は読まない。
    const encoded = volcanoUnitCodec.encode(step(emptyState(), observed(), "2014-09-27T12:01:00+09:00").state);
    const decoded = (value: object) => volcanoUnitCodec.decode(JSON.parse(JSON.stringify(value)) as JsonValue).kind;
    expect([volcanoUnitCodec.schemaVersion, encoded.eruptions.map((item) => item.subject), decoded(encoded)])
      .toEqual(["p3-volcano-unit-v9", [OBSERVED], "restored"]);
    expect(decoded({ ...encoded, eruptions: encoded.eruptions.map((item) => ({ ...item, subject: FLASH, source: { ...item.source, subject: FLASH } })) }))
      .toBe("invalid");
    expect(decoded({ ...encoded, schemaVersion: "p3-volcano-unit-v8" })).toBe("invalid");
  });
});
