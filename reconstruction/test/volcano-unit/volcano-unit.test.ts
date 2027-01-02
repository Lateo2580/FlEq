import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { LONGEST_NOTICE, LONGEST_UNTOLD, expectRestoreStarted } from "../notice-ledger/notice-fixture";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { withLongestMarks } from "../unreadable-mark/longest-mark";

import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { DecodedMaterial } from "../../contracts/p1-parser-boundary.types";
import type { JsonValue, ReportRef } from "../../contracts/p2-shared-runtime.types";
import type {
  VolcanoAlert, VolcanoAreaGroup, VolcanoBulletin, VolcanoEruption, VolcanoInput, VolcanoIntent, VolcanoUnitState, VolcanoUnitStep,
} from "../../contracts/p3-volcano-unit.types";
import { CheckpointCoordinator, INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES } from "../../src/checkpoint/checkpoint";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { linkedUnitCodecs, linkedUnitTable, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";
import { detailOwner, intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { classifyHeadType, placeOfHeadType } from "../../src/runtime/unit-coverage";
import { recoveryNotices, reduceVolcanoUnit, toVolcanoView, volcanoUnitCodec } from "../../src/units/volcano/volcano-unit";
import { vocabItem } from "../../src/view-projector/display-vocab";
import { chain, clock, decodeFixture, decodeXml, emptyState, fixtureXml, followHead, receive, replaceTag, retime, send, sentLater, status } from "./volcano-fixture";

const DAY = 86_400_000;
const F = {
  a306: "45_01_01_200522_VFVO50", a315: "45_02_01_200522_VFVO50", a350: "45_03_01_200731_VFVO50", marine: "46_01_01_170103_VFSVii",
  national: "44_01_01_151008_VFVO51", b350: "44_02_01_200522_VFVO51", b350x: "44_03_01_200731_VFVO51",
  e1: "67_01_01_140927_VFVO56", e2: "67_01_02_140927_VFVO56", e3: "67_01_03_140927_VFVO56", e4: "67_01_04_140927_VFVO56",
  o1: "43_01_01_200522_VFVO52", o2: "43_02_01_200522_VFVO52", o3: "43_03_01_200522_VFVO52", s1: "43_04_01_260807_VFVO52",
  s2: "43_04_02_260807_VFVO52", plume: "synthetic_phase5c_plume_3000m_or_more", scheduled: "66_01_01_210517_VFVO53",
  rapid: "66_01_02_210514_VFVO54", detail: "66_01_03_210514_VFVO55", flow: "79_01_01_210527_VFVO60", notice: "42_02_01_071130_VZVO40",
  continuation: "synthetic_VFVO50_continuation", alertCancel: "synthetic_VFVO50_cancel",
} as const;
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms + 32_400_000).toISOString().replace(".000Z", "+09:00");
const alertOf = (state: VolcanoUnitState, code: string, operation: Operation = "normal") =>
  state.alerts.find((item) => item.subject === `${operation}/volcano:alert/${code}`);
const eruptionOf = (state: VolcanoUnitState, eventId: string) => state.eruptions.find((item) => item.eventId === eventId);
const shape = (step: VolcanoUnitStep) => step.decisions.map((item) => [item.subject, item.decision,
  item.decision === "changed" ? item.change : item.decision === "unchanged" || item.decision === "rejected" ? item.reason : null]);
const levels = (step: VolcanoUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
const pending = (state: VolcanoUnitState) => state.intents.filter((item) => item.disposition === "pending");
const effective = (value: { effective: string } | undefined) => value?.effective ?? null;
const roundTrip = (state: VolcanoUnitState) => volcanoUnitCodec.decode(JSON.parse(JSON.stringify(volcanoUnitCodec.encode(state))) as JsonValue);
const tick = (state: VolcanoUnitState, wallTimeMs: number, monotonicMs = 0) =>
  reduceVolcanoUnit(state, { kind: "deadline", clock: clock(wallTimeMs, monotonicMs) });
// 保存 1 世代の byte（checkpoint envelope の JSON＋generation/capturedAt の 62 byte の予約）と、pending の配送予約を足した値（P3-CODEC-RES-01）。
const generation = (state: VolcanoUnitState) => Buffer.byteLength(JSON.stringify({ schemaVersion: "p3-volcano-unit-v9", unit: "U-V",
  generation: 0, capturedAt: 0, payload: volcanoUnitCodec.encode(state), sha256: "0".repeat(64) })) + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
const reserved = (state: VolcanoUnitState) => generation(state) + pending(state).reduce((sum, item) => sum + deliveryGrowth(item), 0);
const emptyOwner = (now: ReturnType<typeof clock>) => restoreOwner({ runId: "run", place: "urgent", clock: now, restored: { "U-E": { kind: "empty" },
  "U-T": { kind: "empty" }, "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
// 66_01_01 の火山コードと名前を替える（同じ ReportDateTime の定時の報を火山ごとに作る）。
const volcano = (code: string, name: string) => (xml: string) => xml.replaceAll("<Code>506</Code>", `<Code>${code}</Code>`)
  .replaceAll("<Name>桜島</Name>", `<Name>${name}</Name>`);

describe("P3-UNIT-V-001 U-V reducer", () => {
  // contractBoundary: Q-ENUM の順と原子性、合法の縮退、coverage と実行場所（AC01）。
  it("P3-C9-T01 contractBoundary / AC01: first reason only, unchanged state, legal reduced forms and the U-V route", () => {
    const base = emptyState();
    const now = clock(at("2020-05-22T13:03:00+09:00"));
    const xml = fixtureXml(F.a306);
    const reject = (source: string, headType = "VFVO50", inputId?: string) => {
      const step = receive(base, decodeXml(source, headType, inputId), now);
      expect(step.state).toBe(base);
      expect([step.intents, step.outcomes, step.displayChanges]).toEqual([[], [], []]);
      expect(step.diagnostics).toHaveLength(1);
      expect(step.decisions).toHaveLength(1);
      const result = step.decisions[0];
      return result.decision === "rejected" ? `${result.reason} ${result.subject}`.trim() : result.decision;
    };
    const event = (value: string) => replaceTag("EventID", value)(xml);
    const target = /<VolcanoInfo type="噴火警報・予報（対象火山）">[\s\S]*?<\/VolcanoInfo>/;
    const areas = Array.from({ length: 129 }, (_, index) => `<Area><Name>火山${index}</Name><Code>V${index}</Code></Area>`).join("");
    // 拒否の subject は識別できた単一の subject（警報は火山コード、噴火・解説は EventID を読めた後）、識別できなければ空文字。
    const ALERT = "normal/volcano:alert/306";
    const cases: [string, string, string?][] = [
      [event(""), "identityMissing"], [event("   "), "identityMissing"], [event("30 6"), "identityInvalid"],
      [event("30/6"), "identityInvalid"], [event("a".repeat(65)), "identityInvalid"],
      [xml.replaceAll("<Code>306</Code>", `<Code>${"3".repeat(17)}</Code>`), "identityInvalid"],
      // 小数秒で 40 文字を超える ReportDateTime と、8 文字を超える InfoType の raw（保存する ReportRef の上限、Q-ENUM.identity）。
      [retime("2020-05-22T13:03:00.0000000000000000+09:00")(xml), "identityInvalid"],
      [replaceTag("InfoType", "発表        ")(xml), "identityInvalid"], [replaceTag("InfoType", "不明")(xml), "requiredStructureInvalid"],
      [xml.replace(target, ""), "requiredStructureMissing"],
      [xml.replaceAll("<Code>13</Code>", "<Code>13</Code><Code>13</Code>"), `requiredStructureInvalid ${ALERT}`],
      [xml.replaceAll("<Code>13</Code>", "<Code>123456789</Code>"), `requiredStructureInvalid ${ALERT}`],
      // 存在が妥当性より先（Q-ENUM.priorityRule）: Kind の重複より火山コードの欠落。
      [xml.replaceAll("<Code>13</Code>", "<Code>13</Code><Code>13</Code>").replaceAll("<Code>306</Code>", ""), "requiredStructureMissing"],
      [replaceTag("InfoType", "不明")(fixtureXml(F.o1)), "requiredStructureInvalid normal/VFVO52/20200522144900_306", "VFVO52"],
    ];
    expect(cases.map(([source, , headType]) => reject(source, headType))).toEqual(cases.map(([, reason]) => reason));
    // 64 byte の EventID と 8 byte の code は合法。保存する inputId の上限（64 文字）を超える入力は identityInvalid。
    expect(receive(base, decodeXml(event("a".repeat(64)), "VFVO50"), now).decisions[0].decision).toBe("changed");
    expect(receive(base, decodeXml(xml.replaceAll("<Code>13</Code>", "<Code>12345678</Code>"), "VFVO50"), now).decisions[0].decision)
      .toBe("changed");
    expect(reject(xml, "VFVO50", "i".repeat(65))).toBe("identityInvalid");

    // 合法: 取消の Body 縮退（67_01_04）、対象火山の無い VFVO51、火山の無い VZVO40。
    const noEntries = fixtureXml(F.b350).replace(/<Information type="[^"]*対象火山[^"]*">[\s\S]*?<\/Information>/, "");
    for (const step of [send(base, F.e4), receive(base, decodeXml(noEntries, "VFVO51"), now), send(base, F.notice)])
      expect(step.decisions.map((item) => item.decision)).toEqual(["changed"]);
    const headTypes = ["VFVO50", "VFVO51", "VFVO52", "VFVO53", "VFVO54", "VFVO55", "VFVO56", "VFVO60", "VZVO40",
      ...Array.from({ length: 12 }, (_, index) => `VFSV${50 + index}`)];
    for (const headType of headTypes) {
      expect(classifyHeadType(headType)).toEqual({ status: "ready", unit: "U-V" });
      expect(placeOfHeadType(headType)).toBe("urgent");
    }
    // 一入力は U-V だけへ届き、U-E・U-T・U-Q・U-N の state は同じ参照のまま。
    const owner = restoreOwner({ runId: "run", place: "urgent", clock: now, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const material = decodeFixture(F.a306);
    const routed = receiveOwner(owner, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, now, linkedUnitTable);
    expect(routed.changedUnits).toEqual(["U-V"]);
    for (const unit of ["U-E", "U-T", "U-Q", "U-N"] as const) expect(routed.state.units[unit]).toBe(owner.units[unit]);
  });

  // acceptance: 警報（AC02）。
  it("P3-C9-T02 acceptance / AC02: alerts, the national VFVO51, atomic entries, VFVO50 and VFSV fields, unknown codes and operations", () => {
    const [a306, a315] = chain([F.a306, F.a315]);
    expect(alertOf(a306.state, "306")).toMatchObject({ effective: "active", level: 3, kind: { code: "13", condition: "引上げ" },
      lastKind: { code: "11" }, volcanoName: "浅間山", municipalities: [{ kindName: "火口周辺警報", codes: ["1042500", "2020800", "2032100",
        "2032300"] }], marineAreas: [], coordinate: "+3624.38+13831.38+2568/" });
    expect(alertOf(a315.state, "315")).toMatchObject({ effective: "active", level: 5 });
    // VFSV（46_01_01 を VFSV50 として）: 周辺海域警戒 36 は level null の active、海上予報区だけを持つ。
    const marine = send(emptyState(), F.marine);
    expect(alertOf(marine.state, "506")).toMatchObject({ effective: "active", level: null, kind: { code: "36" }, volcanoName: "桜島",
      headline: null, municipalities: [], marineAreas: [{ kindName: "海上警報（噴火警報）", codes: ["5200"] }], source: null,
      marineSource: expect.objectContaining({ family: "VFSV50" }) });
    // 全国の VFVO51: active になるのはレベル 2 以上と 22・23・36 の 14 火山だけで、留意の列挙は記録を作らない。
    const national = send(emptyState(), F.national);
    expect([national.state.alerts.length, national.state.alerts.every((item) => item.effective === "active")]).toEqual([14, true]);
    expect(national.decisions.filter((item) => item.decision === "unchanged").map((item) => item.decision === "unchanged" && item.reason))
      .toEqual(Array(98).fill("noChange"));
    expect(national.intents.map((item) => item.subject)).toEqual(["normal/VFVO51/900", "normal/VFVO51/900"]);
    // 重複の再送は警報の配列の参照も保存世代も変えない。
    const resent = send(national.state, F.national);
    expect([resent.state.alerts, resent.state.persistence]).toEqual([national.state.alerts, national.state.persistence]);
    expect(resent.state.alerts).toBe(national.state.alerts);
    // VFVO51 の同じ区分の継続は VFVO50 の事実（対象市町村・Headline）を保ち、land 側の版（landKind・source）だけを進める（revisionOnly）。
    const raised = send(emptyState(), F.a350, (xml) => retime("2020-05-22T13:00:00+09:00")(xml).replaceAll("<Code>11</Code>", "<Code>12</Code>")
      .replace("<Condition>引下げ</Condition>", "<Condition>引上げ</Condition>")).state;
    const kept = send(raised, F.b350);
    expect(shape(kept)).toEqual([["normal/VFVO51/350", "changed", "semantic"], ["normal/volcano:alert/350", "changed", "revisionOnly"]]);
    expect(alertOf(kept.state, "350")).toEqual({ ...alertOf(raised, "350"), source: expect.objectContaining({ family: "VFVO51" }),
      landKind: { code: "12", name: "レベル２（火口周辺規制）", condition: "継続" }, retainUntil: expect.any(Number),
      bodyDateTime: alertOf(raised, "350")!.source!.controlDateTimeRaw, landWarned: [at("2020-05-22T13:00:00+09:00"), at(alertOf(raised, "350")!.source!.controlDateTimeRaw)] });
    expect(kept.intents.map((item) => item.subject)).toEqual(["normal/VFVO51/350", "normal/VFVO51/350"]);
    // 解除・引下げ（45_03_01 のレベル 1 引下げ）で ended。記録の無い火山へは ended の記録と通知（inactiveAdoption）。
    const lowered = send(raised, F.a350);
    expect([effective(alertOf(lowered.state, "350")), lowered.intents.map((item) => [item.transition, item.payload.level])])
      .toEqual(["ended", [["released", "normal"], ["released", "normal"]]]);
    const lone = send(emptyState(), F.a350);
    expect([shape(lone), effective(alertOf(lone.state, "350")), levels(lone)]).toEqual([[["normal/volcano:alert/350", "changed", "revisionOnly"]],
      "ended", ["desktop:normal", "sound:normal"]]);
    // P4-VREC-T05（P4-VREC-AC03）: 火山ごとに新旧を決める。桜島の警報（合成: 45_01_01 の火山コードと時刻を替えた写し）が全国の解説より新しくても、
    // ほかの 13 火山の区分は当てる。同じ秒で区分の違う時は、その火山だけに印と、count 1 の WARN。
    const sakurajima = (iso: string, control: string) => send(emptyState(), F.a306, (xml) => retime(iso)(xml).replaceAll("306", "506")
      .replace(/<DateTime>[^<]*/, `<DateTime>${control}`)).state;
    const later = sakurajima("2015-10-08T16:01:00+09:00", "2015-10-08T07:01:13Z"), stale = send(later, F.national);
    expect([stale.state.alerts.length, stale.state.alerts[0] === later.alerts[0], stale.diagnostics]).toEqual([14, true, []]);
    expect(stale.decisions.filter((item) => item.decision === "unchanged" && item.reason === "stale").map((item) => item.subject)).toEqual(["normal/volcano:alert/506"]);
    const level4 = (xml: string) => xml.replaceAll("<Code>13</Code>", "<Code>14</Code>");
    const tied = send(emptyState(), F.a306, (xml) => level4(retime("2015-10-08T16:00:00+09:00")(xml).replaceAll("306", "506").replace(/<DateTime>[^<]*/, "<DateTime>2015-10-08T07:00:13Z"))).state;
    const conflict = send(tied, F.national), [marked, ...others] = conflict.state.alerts;
    expect([marked.unconfirmed?.family, marked.source, others.map((item) => item.unconfirmed ?? null), conflict.displayChanges.length]).toEqual(["VFVO51",
      tied.alerts[0].source, Array(13).fill(null), 15]);
    expect(conflict.diagnostics).toMatchObject([{ level: "WARN", reason: "volcanoRevisionConflict", count: 1 }]);
    // 満杯の時、同じ解説に載っている火山の記録は、記録の無い火山のために落とさない。
    const crowd = Array.from({ length: 128 }, (_, index): VolcanoAlert => {
      const code = index === 0 ? "506" : `9${String(index).padStart(3, "0")}`, subject = `normal/volcano:alert/${code}`, time = at("2015-10-09T00:00:00+09:00") + index * 60_000;
      return { ...later.alerts[0], subject, volcanoCode: code, source: { ...later.alerts[0].source!, subject, reportDateTimeRaw: iso(time), controlDateTimeRaw: iso(time) },
        retainUntil: time + 30 * DAY };
    });
    const packed = send({ ...emptyState(), alerts: crowd }, F.national, undefined, at("2015-10-09T03:00:00+09:00")).state.alerts;
    expect([packed.length, packed[0] === crowd[0], crowd.filter((item) => !packed.includes(item)).map((item) => item.volcanoCode)])
      .toEqual([128, true, crowd.slice(1, 14).map((item) => item.volcanoCode)]);
    // 1 火山の区分だけを替えた新しい版の全国の解説: 表示が変わるのはその火山だけで、ほかの 13 火山は land 側の版（source）だけが進む。
    const next = send(national.state, F.national, (xml) => retime("2015-10-08T17:00:00+09:00")(replaceTag("Serial", "14")(xml))
      .replace("<Name>レベル５（避難）</Name>\n<Code>15</Code>", "<Name>レベル４（高齢者等避難）</Name>\n<Code>14</Code>"));
    expect(next.decisions.slice(1).flatMap((item) => item.decision === "changed" ? [[item.subject, item.change]] : [])).toEqual(
      national.state.alerts.map((item) => [item.subject, item.subject === "normal/volcano:alert/509" ? "semantic" : "revisionOnly"]));
    expect(next.state.alerts.every((item) => item.source?.serialRaw === "14")).toBe(true);
    // VFVO50 と VFSV を同じ ReportDateTime で両順に当てると、対象市町村と海上予報区が両方残る（P3-C9-MARINE=A）。kind は到着順によらず
    // Control/DateTime の後の方（VFVO50 の 04:03:25Z、VFSV は 04:03:22Z）の 13 を採り、食い違いを WARN にする（P3-VM-AC03、残存リスク (2)）。
    const asMarine = (xml: string) => retime("2020-05-22T13:03:00+09:00")(xml).replaceAll("<Code>506</Code>", "<Code>306</Code>");
    for (const order of [[F.a306, F.marine], [F.marine, F.a306]]) {
      let state = emptyState();
      const steps = order.map((name) => { const step = send(state, name, name === F.marine ? asMarine : undefined); state = step.state; return step; });
      expect(alertOf(state, "306"), order.join()).toMatchObject({ municipalities: [{ kindName: "火口周辺警報" }],
        marineAreas: [{ kindName: "海上警報（噴火警報）" }], kind: { code: "13" } });
      expect(steps[1].diagnostics).toMatchObject([{ reason: "volcanoRevisionConflict" }]);
    }
    // VFVO50(T) の後に届いた VFSV(T−1) も marineSource より新しければ採用し、新しい版の kind を保つ。
    const early = send(a306.state, F.marine, (xml) => asMarine(xml).replace("13:03:00", "13:02:00"));
    expect(alertOf(early.state, "306")).toMatchObject({ kind: { code: "13" }, marineAreas: [{ codes: ["5200"] }] });
    // P4-TSW-AC05 (4): レベル 4 の警報（実の電文は corpus に無いので手製）と、降灰の市町村の名前。
    expect(alertOf(send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>", "<Code>14</Code>")).state, "306")).toMatchObject({ effective: "active", level: 4 });
    expect(send(emptyState(), F.rapid).state.ashfalls[0]).toMatchObject({ groups: [{ topAreas: [{ code: "4620100", name: "鹿児島県鹿児島市" }] }, { topAreas: [{ code: "4620100", name: "鹿児島県鹿児島市" }] }] });
    // 表に無い code は active（level null）。訓練は別の subject で通常と交差しない。
    expect(alertOf(send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>", "<Code>99</Code>")).state, "306"))
      .toMatchObject({ effective: "active", level: null });
    const training = send(a306.state, F.a306, status("訓練"));
    expect([alertOf(training.state, "306", "training")?.effective, alertOf(training.state, "306")]).toEqual(["active", alertOf(a306.state, "306")]);
    expect(training.intents.map((item) => [item.channel, item.payload.title])).toEqual([["desktop", "【訓練】噴火警報（火口周辺）"]]);
  });

  // acceptance: 噴火と期限（AC03・AC05）。67_01_xx・43_01〜43_03 はサンプル電文を時刻順に並べた試験用の列。
  it("P3-C9-T03 acceptance / AC03,AC05: eruption subjects by EventID, cancel scope and the 1 d / 2 d / 30 d deadlines", () => {
    // 67_01_03 の訂正と 67_01_04 の取消は Control/DateTime が同じ秒で、同じ時刻の取消が勝つ（作者裁定 2026-10-21 昼）。
    const flash = chain([F.e1, F.e2, F.e3, F.e4, F.e4, F.e1]);
    expect(flash.map((step) => shape(step)[0].slice(1))).toEqual([["changed", "semantic"], ["unchanged", "stale"], ["changed", "semantic"],
      ["changed", "semantic"], ["unchanged", "duplicate"], ["unchanged", "stale"]]);
    expect(eruptionOf(flash[3].state, "20140927120000_312")).toMatchObject({ effective: "cancelled", volcanoCode: "312" });
    // 取消の後の同じ秒の訂正は取消が勝ったまま stale。
    expect(shape(send(flash[3].state, F.e3))[0].slice(1)).toEqual(["unchanged", "stale"]);
    // 初報の無い EventID の訂正は新しい subject、取消はその EventID だけ（43_01_01 の噴火は active のまま）。
    const series = chain([F.a306, F.o1, F.o2, F.o3]);
    expect(series[3].state.eruptions.map((item) => [item.eventId, item.effective])).toEqual([["20200522144900_306", "active"],
      ["20200522143900_306", "cancelled"]]);
    expect(series[3].state.alerts).toBe(series[0].state.alerts);
    // VFVO51 の取消は解説 subject だけを取り消し、entry の火山の警報を取り消さない（P3-C9-CANCEL-SCOPE=A の (4)）。
    const commentary = send(emptyState(), F.b350).state;
    const withdrawn = send(commentary, F.b350, (xml) => replaceTag("InfoType", "取消")(retime("2020-05-22T13:57:00+09:00")(xml)));
    expect([withdrawn.state.bulletins.map((item) => item.effective), withdrawn.state.alerts, levels(withdrawn)]).toEqual([["cancelled"],
      commentary.alerts, ["desktop:cancel", "sound:cancel"]]);
    // 同じ Serial・新しい ReportDateTime の訂正を stale にしない（流向 東→西）。
    const sakura = chain([F.s1, F.s2]);
    expect([shape(sakura[1])[0].slice(1), eruptionOf(sakura[1].state, "20260807015800_506")]).toMatchObject([["changed", "semantic"],
      { plumeDirection: "西" }]);
    // 期限: active は +1 日で expired（通知しない）、記録は +2 日で除く。到来していない deadline は同じ state 参照と空の結果。
    const reported = at("2020-05-22T14:49:00+09:00");
    const one = send(emptyState(), F.o1);
    const quiet = tick(one.state, reported + 180_000).state;
    const before = tick(quiet, reported + DAY - 60_000);
    expect([before.state, before.decisions, before.outcomes, before.displayChanges, before.intents]).toEqual([quiet, [], [], [], []]);
    const expired = tick(quiet, reported + DAY);
    expect([effective(expired.state.eruptions[0]), expired.intents, expired.displayChanges.map((item) => item.after)])
      .toEqual(["expired", [], [null]]);
    expect(tick(expired.state, reported + 2 * DAY - 60_000).state.eruptions).toHaveLength(1);
    expect(tick(expired.state, reported + 2 * DAY).state.eruptions).toEqual([]);
    // P4-VREC-T01: 1 件目の期限で、1 時間後に発表された 2 件目（合成: 43_01_01 の EventID と時刻だけを替えた写し）は残る。
    const pair = send(one.state, F.o1, (xml) => replaceTag("EventID", "20200522154900_306")(retime("2020-05-22T15:49:00+09:00")(xml))).state;
    expect(tick(pair, reported + DAY).state.eruptions.map((item) => [item.eventId, item.effective])).toEqual([
      ["20200522144900_306", "expired"], ["20200522154900_306", "active"]]);
    // 警報の inactive の記録は +30 日で除く。active の警報は期限で消えない。
    const ended = send(emptyState(), F.a350).state;
    const endedAt = at("2020-07-31T11:03:00+09:00");
    const quietEnded = tick(ended, endedAt + 180_000).state;
    expect(tick(quietEnded, endedAt + 30 * DAY - 60_000).state.alerts).toHaveLength(1);
    expect(tick(quietEnded, endedAt + 30 * DAY).state.alerts).toEqual([]);
    expect(tick(tick(series[0].state, at("2020-05-22T13:03:00+09:00") + 180_000).state, at("2021-05-22T00:00:00+09:00")).state.alerts)
      .toHaveLength(1);
    // 到着の時点で期限を過ぎた報は採用して watermark を進め、同じ reduce で回収する（view に載らず鳴らない）。
    const overdue = send(emptyState(), F.o1, undefined, reported + DAY + 1);
    expect([shape(overdue)[0].slice(1), effective(overdue.state.eruptions[0]), overdue.intents, overdue.displayChanges])
      .toEqual([["changed", "revisionOnly"], "expired", [], []]);
    expect(shape(send(overdue.state, F.o1, undefined, reported + DAY + 2))[0].slice(1)).toEqual(["unchanged", "duplicate"]);
  });

  // acceptance: 降灰と定時の batch（AC04）。O08:11〜13 の振る舞いは 66_01_01・66_01_02 を書き換えた入力で確かめる。
  it("P3-C9-T04 acceptance / AC04: ashfall projection and variants, the VFVO53 batch on the monotonic clock", () => {
    const [rapid, detail] = chain([F.rapid, F.detail]);
    expect(rapid.state.ashfalls[0]).toMatchObject({ effective: "active", variant: "VFVO54", forecastEndsAt: at("2021-05-14T13:31:00+09:00"),
      groups: [{ hazardClass: "ballistic", ashCode: "75" }, { hazardClass: "ash", ashCode: "72", areaCount: 1 }] });
    // 速報と詳細は別の記録で、それぞれ自分の予報の終わりまで残る（P4-VCS-D-RECORD=A・P4-VCS-D-ASH-PAIR=A）。
    expect(detail.state.ashfalls).toMatchObject([{ variant: "VFVO54", forecastEndsAt: at("2021-05-14T13:31:00+09:00") },
      { variant: "VFVO55", forecastEndsAt: at("2021-05-14T19:00:00+09:00") }]);
    // 違う種類の報は比べない: 詳細と同じ時刻の速報は速報の記録だけを進め、詳細の記録を変えない。
    const same = (xml: string) => retime("2021-05-14T12:51:00+09:00")(xml);
    const sameTime = send(detail.state, F.rapid, same);
    expect([shape(sameTime).map((item) => item.slice(0, 2)), sameTime.state.ashfalls[1]]).toEqual([[["normal/VFVO54/506", "changed"]], detail.state.ashfalls[1]]);
    // 投影の上限 +1（期間 25・期間あたりの地域 257・延べ 2,049・49 時間の期間）は requiredStructureInvalid で拒否する。
    const report = at("2021-05-14T12:40:00+09:00");
    const ash = (periods: readonly (readonly [startMs: number, endMs: number, areas: number])[]) => (xml: string) => xml.replace(
      /<AshInfos[\s\S]*<\/AshInfos>/, `<AshInfos type="降灰予報（速報）">${periods.map(([start, end, areas], period) =>
        `<AshInfo type="予報"><StartTime>${iso(start)}</StartTime><EndTime>${iso(end)}</EndTime><Item><Kind><Name>少量の降灰</Name><Code>71</Code>`
        + `</Kind><Areas codeType="気象・地震・火山情報／市町村等">${Array.from({ length: areas }, (_, index) =>
          `<Area><Name>地域${period}-${index}</Name><Code>${period}${String(index).padStart(5, "0")}</Code></Area>`).join("")}</Areas></Item></AshInfo>`)
        .join("")}</AshInfos>`);
    const hour = 3_600_000;
    const decision = (periods: Parameters<typeof ash>[0]) => {
      const step = send(emptyState(), F.rapid, ash(periods));
      return step.decisions[0].decision === "rejected" ? step.decisions[0].reason : step.decisions[0].decision;
    };
    const periods = (count: number, areas = 1) => Array.from({ length: count }, () => [report, report + hour, areas] as const);
    expect([decision(periods(24)), decision(periods(25)), decision(periods(1, 256)), decision(periods(1, 257)),
      decision(periods(8, 256)), decision([...periods(8, 256), [report, report + hour, 1]]), decision([[report, report + 48 * hour, 1]]),
      decision([[report, report + 49 * hour, 1]]), decision([[report - 7 * hour, report, 1]]),
      // 各期間は通っても、合成した予報の期間が 54 時間（受理と decode の境界をそろえる、品質レビュー P1）。
      decision([[report - 6 * hour, report, 1], [report, report + 48 * hour, 1]])]).toEqual(["changed", "requiredStructureInvalid",
      "changed", "requiredStructureInvalid", "changed", "requiredStructureInvalid", "changed", "requiredStructureInvalid", "requiredStructureInvalid", "requiredStructureInvalid"]);
    // 到着の時点で予報の終わった報は採用して同じ reduce で回収し、鳴らさない。
    const late = send(emptyState(), F.rapid, undefined, at("2021-05-14T13:31:00+09:00"));
    expect([effective(late.state.ashfalls[0]), late.intents, late.displayChanges]).toEqual(["expired", [], []]);

    // VFVO53: 受信で changed/semantic・intent なし、quiet 8 秒（7,999 ms で flush しない、8,000 ms で 1 回）。
    const t0 = at("2021-05-17T14:00:00+09:00");
    const first = send(emptyState(), F.scheduled, undefined, t0, 0);
    expect([shape(first), first.intents, first.state.batch?.subjects]).toEqual([[["normal/VFVO53/506", "changed", "semantic"]], [],
      ["normal/VFVO53/506"]]);
    expect(first.nextDeadline?.monotonicMs).toBe(8_000);
    expect(tick(first.state, t0 + 7_999, 7_999).state).toBe(first.state);
    const quiet = tick(first.state, t0 + 8_000, 8_000);
    expect([quiet.state.batch, quiet.intents.length, quiet.outcomes]).toMatchObject([null, 2, [{ kind: "batchCompleted", reason: "deadline" }]]);
    // 期限の flush の通知が容量で外れただけなら、intent の配列も保存世代も変えない（訓練の batch は desktop だけ）。
    const seed = send(emptyState(), F.o1).intents[0];
    const seeds = Array.from({ length: 128 }, (_, index): VolcanoIntent => ({ ...seed, id: `seed-${index}`, createdAt: t0, expiresAt: t0 + 100_000 }));
    const crowded = { ...send(emptyState(), F.scheduled, status("訓練"), t0, 0).state, intents: seeds };
    const silent = tick(crowded, t0 + 8_000, 8_000);
    expect([silent.state.batch, silent.intents, silent.state.persistence]).toEqual([null, [], crowded.persistence]);
    expect(silent.state.intents).toBe(seeds);
    // batch の通知は前の batch の未配送の通知を置き換える（P3-C9-REPLACEMENT=A）。置き換えた pending は intents から外れる（P3-NL-AC05 (1)）。
    const again = send(quiet.state, F.scheduled, volcano("507", "霧島山"), t0 + 9_000, 9_000).state;
    const rebatched = tick(again, t0 + 17_000, 17_000);
    expect(rebatched.state.intents.map((item) => [item.subject, item.disposition])).toEqual([
      ["normal/VFVO53/batch", "pending"], ["normal/VFVO53/batch", "pending"]]);
    expect(rebatched.state.intents).toEqual(rebatched.intents);
    // P4-VREC-T12: 同じ時刻の報でも、まとめた火山が違えば番号が違い、前のまとめの配送の成功で後のまとめの待ちが外れない（台帳 235）。
    const delivered = reduceVolcanoUnit(rebatched.state, { kind: "intentUpdate", clock: clock(t0 + 17_001, 17_001), intentUpdate: quiet.intents.map((item) =>
      ({ ...item, attempts: 1, disposition: "delivered" as const, lossReason: null })) });
    expect([quiet.intents.map((item) => item.source.controlDateTimeRaw), delivered.state.intents]).toEqual([
      rebatched.intents.map((item) => item.source.controlDateTimeRaw), rebatched.state.intents]);
    // 7 秒おきの追加でも maxWait 90 秒で 1 回（13 火山、本文は「13火山: 先頭 3 火山 +10」）。
    let state = emptyState();
    for (let index = 0; index < 13; index++) state = send(state, F.scheduled, volcano(`V${index}`, `火山${index}`), t0 + index * 7_000,
      index * 7_000).state;
    expect(tick(state, t0 + 89_999, 89_999).intents).toEqual([]);
    const waited = tick(state, t0 + 90_000, 90_000);
    expect(waited.intents.map((item) => item.payload.body)).toEqual(Array(2).fill("13火山: 火山0、火山1、火山2 +10"));
    // 壁時計を 1 時間戻しても待ちが延びず、通知が重複しない。
    const backwards = tick(state, t0 - 3_600_000, 90_000);
    expect(backwards.intents).toHaveLength(2);
    expect(tick(backwards.state, t0 - 3_600_000, 98_000).intents).toEqual([]);
    // 20 件でただちに flush、鍵（ReportDateTime）の切替で先の batch を通知付きで flush。
    state = emptyState();
    const added: VolcanoUnitStep[] = [];
    for (let index = 0; index < 20; index++) { const step = send(state, F.scheduled, volcano(`W${index}`, `山${index}`), t0, index); added.push(step);
      state = step.state; }
    expect([added[18].intents, added[19].intents.length, added[19].state.batch]).toEqual([[], 2, null]);
    // 新しい報は最も重い区分を替える（旧 batch の通知が新しい報の記録を引かない、品質レビュー P2）。
    const switched = send(first.state, F.scheduled, (xml) => retime("2021-05-17T17:00:00+09:00")(xml).replaceAll("<Code>75</Code>", "<Code>70</Code>")
      .replaceAll("<Name>小さな噴石の落下</Name>", "<Name>降灰</Name>"), t0 + 1_000, 1_000);
    expect(switched.state.scheduledAshfalls[0]).toMatchObject({ topAshName: "降灰" });
    expect([switched.intents.map((item) => item.payload.body)[0], switched.state.batch?.reportDateTimeRaw])
      .toEqual(["桜島 / 降灰予報（定時） / 小さな噴石の落下", "2021-05-17T17:00:00+09:00"]);
    // VFVO54 の受理の前の無音 flush（interrupted）、ほかの火山の報（噴火）では止まらない。取消は batch から外す。shutdown は無音。
    const ashAt = at("2021-05-14T12:40:00+09:00");
    const waiting = send(emptyState(), F.scheduled, retime("2021-05-14T12:39:00+09:00"), ashAt - 60_000, 0).state;
    const interrupted = send(waiting, F.rapid, undefined, ashAt, 1_000);
    // 採用した 54/55 だけが flush する。duplicate の再送では待機中の batch を消さない（Q-C9-IMPL-AMEND(6)）。
    const rewaiting = send(interrupted.state, F.scheduled, retime("2021-05-14T12:39:00+09:00"), ashAt, 2_000).state;
    expect(send(rewaiting, F.rapid, undefined, ashAt, 3_000).state.batch).toBe(rewaiting.batch);
    expect([interrupted.state.batch, interrupted.outcomes[0], levels(interrupted)]).toMatchObject([null,
      { kind: "batchCompleted", reason: "interrupted" }, ["desktop:warning", "sound:warning"]]);
    expect(send(first.state, F.o1, undefined, t0 + 1_000, 1_000).state.batch).toBe(first.state.batch);
    const withdrawn = send(first.state, F.scheduled, (xml) => replaceTag("InfoType", "取消")(retime("2021-05-17T14:01:00+09:00")(xml)),
      t0 + 1_000, 1_000);
    expect([withdrawn.state.batch, levels(withdrawn), withdrawn.intents[0]?.subject]).toEqual([null, ["desktop:cancel", "sound:cancel"],
      "normal/VFVO53/506"]);
    // P4-NSH-AC02 (3): 2 つの火山をまとめて待つ間に片方だけが取り消されても、もう片方の通知と音は待ちの終わりに出る。
    const pair = send(first.state, F.scheduled, volcano("507", "霧島山"), t0 + 500, 500).state;
    const half = send(pair, F.scheduled, (xml) => replaceTag("InfoType", "取消")(retime("2021-05-17T14:01:00+09:00")(xml)), t0 + 1_000, 1_000).state;
    expect(tick(half, t0 + 9_000, 9_000).intents.map((item) => [item.channel, item.payload.body])).toEqual([
      ["desktop", "霧島山 / 降灰予報（定時） / 小さな噴石の落下"], ["sound", "霧島山 / 降灰予報（定時） / 小さな噴石の落下"]]);
    const stopped = reduceVolcanoUnit(first.state, { kind: "shutdown", clock: clock(t0 + 1_000, 1_000) });
    expect([stopped.state.batch, stopped.intents, stopped.outcomes]).toMatchObject([null, [], [{ kind: "batchCompleted", reason: "shutdown",
      subjects: [{ subject: "normal/VFVO53/506" }] }]]);
  });

  // contractBoundary: P3-C9-CAPACITY=A と受信 1 回の費用（AC06）。境界入力は試験内で作る。
  it("P3-C9-T05 contractBoundary / AC06: 127/128/129 records, eviction order, code and value bounds, pending and terminal budgets, no whole encode", () => {
    const now = at("2020-05-22T15:00:00+09:00");
    const seed = send(emptyState(), F.o1).state.eruptions[0];
    if (seed.effective !== "active") throw new Error("inactive seed");
    const eruption = (index: number, patch: Partial<{ operation: Operation; minutes: number; retainUntil: number; cancelled: boolean }> = {}):
      VolcanoEruption => {
      const operation = patch.operation ?? "normal", eventId = `E${String(index).padStart(5, "0")}`, subject = `${operation}/VFVO52/${eventId}`;
      const reported = now - (patch.minutes ?? 200 - index) * 60_000;
      const source = { ...seed.source, operation, subject, reportDateTimeRaw: iso(reported) };
      return patch.cancelled ? { subject, operation, eventId, source, retainUntil: patch.retainUntil ?? reported + 2 * DAY, volcanoCode: "306",
        effective: "cancelled" } : { ...seed, subject, operation, eventId, source, retainUntil: patch.retainUntil ?? reported + 2 * DAY,
        validUntil: reported + DAY };
    };
    const report = (eventId: string, mark = "通常") => decodeFixture(F.o1, (xml) => status(mark)(retime("2020-05-22T15:00:00+09:00")(
      replaceTag("EventID", eventId)(xml))));
    const filled = (values: readonly VolcanoEruption[]): VolcanoUnitState => ({ ...emptyState(), eruptions: values });
    expect(receive(filled(Array.from({ length: 127 }, (_, index) => eruption(index))), report("N1"), clock(now)).diagnostics).toEqual([]);
    const full = Array.from({ length: 128 }, (_, index) => eruption(index));
    const pushed = receive(filled(full), report("N1"), clock(now));
    expect(pushed.diagnostics).toEqual([{ level: "INFO", component: "volcano", reason: "volcanoCapacityEvicted", unit: "U-V", count: 1 }]);
    expect([pushed.state.eruptions.length, pushed.state.eruptions.includes(full[0])]).toEqual([128, false]);
    // 退去の順: (1) retainUntil を過ぎたもの → (2) inactive → (3) training/test → (4) normal の最古。capacityExceeded を返さない。
    let state = filled([eruption(0), eruption(1, { operation: "training" }), eruption(2, { cancelled: true }), eruption(3, { retainUntil: now }),
      ...Array.from({ length: 124 }, (_, index) => eruption(index + 10))]);
    const evicted: string[] = [];
    for (const eventId of ["N2", "N3", "N4", "N5"]) {
      const before = state.eruptions.map((item) => item.subject);
      const step = receive(state, report(eventId), clock(now));
      expect(step.decisions[0].decision).toBe("changed");
      state = step.state;
      evicted.push(...before.filter((subject) => !state.eruptions.some((item) => item.subject === subject)));
    }
    expect(evicted).toEqual([eruption(3).subject, eruption(2).subject, eruption(1, { operation: "training" }).subject, eruption(0).subject]);
    // P4-VREC-T11: 噴火速報は、訓練の速報 → 通常の観測報の古い順の後、最後に古い順で退去する。
    const flash = (item: VolcanoEruption): VolcanoEruption => {
      const subject = `${item.operation}/volcano:eruption/${item.eventId}`;
      return item.effective !== "active" ? item : { ...item, subject, flash: true, source: { ...item.source, family: "VFVO56", subject } };
    };
    const lost = (values: readonly VolcanoEruption[], eventId: string) => {
      const kept = new Set(receive(filled(values), report(eventId), clock(now)).state.eruptions);
      return values.filter((item) => !kept.has(item));
    };
    const oldest = flash(full[0]), drillFlash = flash(eruption(1, { operation: "training" })), flashes = full.map(flash);
    expect([lost([oldest, drillFlash, ...full.slice(2)], "N6"), lost([oldest, ...full.slice(1)], "N7"), lost(flashes, "N8")])
      .toEqual([[drillFlash], [full[1]], [flashes[0]]]);
    // normal の active だけの満杯に training の報を受けたら、その記録自身を退去する（normal を退去させない）。
    const self = receive(filled(full), report("T1", "訓練"), clock(now));
    expect([shape(self), self.state.eruptions, self.intents, self.diagnostics]).toEqual([[["training/VFVO52/T1", "changed", "revisionOnly"]],
      full, [], [{ level: "INFO", component: "volcano", reason: "volcanoCapacityEvicted", unit: "U-V", count: 1 }]]);
    // 自身の退去の結果は最終の状態の時制（P3-OPCAP-AC02）: accepted に載せず currentEstablished は null、保存世代は進めない。
    expect([self.decisions[0], self.outcomes, self.state.persistence]).toEqual([expect.objectContaining({ currentEstablished: null }),
      [{ kind: "accepted", change: "revisionOnly", subjects: [] }], emptyState().persistence]);
    // 監査 F04-V（P3-OPCAP-AC01）: normal の取消の記憶は training の受理で退去しない。training があればそれを退去する。
    const memory = eruption(900, { cancelled: true, minutes: 300 }), drill = eruption(901, { operation: "training", minutes: 250 });
    const withMemory = [memory, ...full.slice(1)];
    expect(receive(filled(withMemory), report("T2", "訓練"), clock(now)).state.eruptions).toBe(withMemory);
    const trainingIn = receive(filled([memory, drill, ...full.slice(2)]), report("T3", "訓練"), clock(now)).state.eruptions;
    expect([trainingIn.includes(memory), trainingIn.includes(drill), trainingIn.length]).toEqual([true, false, 128]);
    // 解説（VFVO51）の警報 entry が自身を退去しても同じ時制（P3-OPCAP-AC02(1)）。解説の subject は今どおり載せる。
    const alertSeed = send(emptyState(), F.a306).state.alerts[0];
    const alerts = Array.from({ length: 128 }, (_, index) => ({ ...alertSeed, subject: `normal/volcano:alert/9${index}`, volcanoCode: `9${index}` }));
    const entry = send({ ...emptyState(), alerts }, F.b350, status("訓練"));
    expect([entry.state.alerts === alerts, entry.decisions.find((item) => item.subject === "training/volcano:alert/350"),
      entry.outcomes.flatMap((item) => item.kind === "accepted" ? item.subjects.map((subject) => subject.subject) : [])]).toEqual([true,
      expect.objectContaining({ decision: "changed", change: "revisionOnly", currentEstablished: null }), ["training/VFVO51/350"]]);
    // 解説は 64/65 件（保存しない系列）。
    const heading = send(emptyState(), F.b350).state.bulletins[0];
    const bulletins = Array.from({ length: 64 }, (_, index): VolcanoBulletin => ({ ...heading, subject: `normal/VFVO51/B${index}`, eventId: `B${index}`,
      source: { ...heading.source, subject: `normal/VFVO51/B${index}` } }));
    const bulletin = send({ ...emptyState(), bulletins }, F.b350);
    expect([bulletin.state.bulletins.length, bulletin.diagnostics]).toMatchObject([64, [{ reason: "volcanoCapacityEvicted", count: 1 }]]);
    // MaterialValue の text は 32 文字で切って truncated。上限 +1 の名前も同じ。
    const long = send(emptyState(), F.plume, (xml) => xml.replace(/>3000<\/jmx_eb:PlumeHeightAboveCrater>/, `>${"あ".repeat(33)}</jmx_eb:PlumeHeightAboveCrater>`)
      .replace(' condition="以上"', ""));
    expect(long.state.eruptions[0]).toMatchObject({ truncated: true, plumeAboveCrater: { kind: "text", value: "あ".repeat(32), raw: "あ".repeat(32) } });
    // P1 は condition「以上」だけでは range にしない（値は P1 のまま、I-U-V.eruptionSemantics）。
    expect(send(emptyState(), F.plume).state.eruptions[0]).toMatchObject({ truncated: false, plumeAboveCrater: { kind: "number", value: 3000 } });
    expect(alertOf(send(emptyState(), F.a306, (xml) => xml.replaceAll("<Name>浅間山</Name>", `<Name>${"山".repeat(33)}</Name>`)).state, "306"))
      .toMatchObject({ volcanoName: "山".repeat(32), truncated: true });

    // pending 128/129 件と 131,072/131,073 byte（予約は delivery-growth.ts の deliveryGrowth と同じ値）。
    const reported = at("2020-05-22T14:49:00+09:00");
    const template = send(emptyState(), F.o1).intents[0];
    const seeded = (count: number, pad = 0): VolcanoIntent[] => Array.from({ length: count }, (_, index) => ({ ...template, id: `seed-${index}`,
      subject: `normal/VFVO52/S${index}`, source: { ...template.source, subject: `normal/VFVO52/S${index}` },
      payload: { ...template.payload, body: index === 0 ? "x".repeat(1 + pad) : "x" }, createdAt: reported - 1000, expiresAt: reported + 179_000 }));
    const fits = send({ ...emptyState(), intents: seeded(126) }, F.o1);
    expect([fits.intents.length, pending(fits.state).length, fits.diagnostics]).toEqual([2, 128, []]);
    const over = send({ ...emptyState(), intents: seeded(127) }, F.o1);
    expect([over.intents.map((item) => item.channel), over.diagnostics]).toMatchObject([["sound"], [{ reason: "notificationCapacityEvicted", count: 1 }]]);
    const bytesOf = (values: readonly VolcanoIntent[]) => Buffer.byteLength(JSON.stringify(values));
    // inputId は intent の byte に入るので固定する（module 共有の連番の桁で境界がずれない、P3-FINAL-AC07）。
    const probe = (state: VolcanoUnitState) => receive(state, decodeFixture(F.o1, undefined, "P3-C9-T05-pad"), clock(reported));
    const fresh = probe(emptyState()).intents;
    const pad = 131_072 - bytesOf([...seeded(10), ...fresh]) - [...seeded(10), ...fresh].reduce((sum, item) => sum + deliveryGrowth(item), 0);
    expect(pending(probe({ ...emptyState(), intents: seeded(10, pad) }).state)).toHaveLength(12);
    expect(probe({ ...emptyState(), intents: seeded(10, pad + 1) }).intents.map((item) => item.channel)).toEqual(["sound"]);
    // 新しい intent が容量で外れただけなら intent の配列も保存世代も変えない（保存しない解説だけの変化、品質レビュー P3）。
    const crowded: VolcanoUnitState = { ...emptyState(), intents: seeded(128) };
    const dropped = send(crowded, F.notice, (xml) => status("訓練")(retime(iso(reported))(xml)), reported);
    expect([dropped.intents, dropped.diagnostics]).toEqual([[], [{ level: "INFO", component: "volcano", reason: "notificationCapacityEvicted",
      unit: "U-V", count: 1 }]]);
    expect([dropped.state.intents, dropped.state.persistence]).toEqual([crowded.intents, crowded.persistence]);
    expect(dropped.state.intents).toBe(crowded.intents);
    // 配送の更新で attempts が 1 桁から 5 桁・nextAttemptAt の桁が増えても、予約の内側で decode が受ける。
    const budget = send({ ...emptyState(), intents: seeded(10, pad) }, F.o1).state;
    const grown = reduceVolcanoUnit(budget, { kind: "intentUpdate", clock: clock(reported), intentUpdate: pending(budget).map((item) => ({ ...item,
      attempts: 12_345, nextAttemptAt: reported + 0.123456, disposition: "pending" as const, lossReason: null })) });
    expect(roundTrip(grown.state).kind).toBe("restored");

    // I-U-V.capacityMeasurement の同時最大状態（実例の最大）と、上限の文字列での上界。どちらも encode でき 4,194,304 byte 以下で decode が受ける。
    // P3-EF-AC10 (2): 上界は噴火・降灰の active に期限切れの保留の印（expiryPending）も持つ。
    const real = budgetState(false), unmarked = budgetState(true);
    const bound: VolcanoUnitState = { ...unmarked,
      eruptions: unmarked.eruptions.map((item) => item.effective === "active" ? { ...item, expiryPending: true as const } : item),
      ashfalls: unmarked.ashfalls.map((item) => item.effective === "active" ? { ...item, expiryPending: true as const } : item) };
    const sizes = [real, bound].map((item) => Buffer.byteLength(JSON.stringify(volcanoUnitCodec.encode(item))));
    const one = (value: object) => Buffer.byteLength(JSON.stringify(value));
    console.info("P3-C9 capacity", JSON.stringify({ realPayload: sizes[0], contractReal: 696_093, boundPayload: sizes[1], contractBound: 3_829_597,
      realAlert: one(alertOf(send(emptyState(), F.a350, (xml) => xml.replaceAll("<Code>11</Code>", "<Code>13</Code>")).state, "350")!),
      realMarine: one(alertOf(send(emptyState(), F.marine).state, "506")!), realEruption: one(send(emptyState(), F.plume).state.eruptions[0]),
      realFlash: one(send(emptyState(), F.e1).state.eruptions[0]), realAshfall: one(send(emptyState(), F.rapid).state.ashfalls[0]),
      realDetail: one(send(emptyState(), F.detail).state.ashfalls[0]), realIntent: one(send(emptyState(), F.a306).intents[0]),
      boundAlert: one(bound.alerts[0]), boundEruption: one(bound.eruptions[0]), boundAshfall: one(bound.ashfalls[0]), unmarkedPayload: Buffer.byteLength(JSON.stringify(volcanoUnitCodec.encode(unmarked))),
      counts: [real.intents.length, bound.intents.length] }));
    for (const item of [real, bound]) expect(roundTrip(item).kind).toBe("restored");
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4_194_304);

    // 保持上限付近と全国の VFVO51 で、受信 1 回は記録単位の加算だけ（state・配列・既存の記録を直列化しない）。
    const near = { ...real, bulletins: [] };
    const national = decodeFixture(F.national, retime("2026-01-01T00:00:00+09:00"));
    // 1 回目で記録ごとの byte を測って保持する（記録単位の加算。2 回目に既存の記録を直列化し直さないことを確かめる）。
    receive(near, national, clock(at("2026-01-01T00:00:00+09:00")));
    receive(near, report("N9"), clock(now));
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      receive(near, national, clock(at("2026-01-01T00:00:00+09:00")));
      receive(near, report("N9"), clock(now));
      const whole = new Set<unknown>([near, near.alerts, near.eruptions, near.ashfalls, near.intents, ...near.alerts, ...near.eruptions,
        ...near.ashfalls, ...near.intents]);
      expect(stringify.mock.calls.filter(([value]) => whole.has(value))).toEqual([]);
    } finally { stringify.mockRestore(); }
    // ponytail の上限（I-U-V.computation）: 満杯の警報に全国の VFVO51 を受ける 1 回の処理（112 entry × 128 件）を測って報告する。
    const fullAlerts = { ...emptyState(), alerts: real.alerts };
    const times: number[] = [];
    for (let run = 0; run < 1_000; run++) {
      const started = performance.now();
      receive(fullAlerts, national, clock(at("2026-01-01T00:00:00+09:00")));
      times.push(performance.now() - started);
    }
    times.sort((left, right) => left - right);
    console.info("P3-C9 national VFVO51 on 128 alerts (ms)", JSON.stringify({ median: times[500], max: times.at(-1), runs: 1_000 }));
  });

  // contractBoundary: I-U-V.persisted・I-U-V.decode、復元で intent を作らない（AC07）。
  it("P3-C9-T06 contractBoundary / AC07: one codec, persisted fields only, every decode check and restore without new intents", () => {
    const at15 = at("2020-05-22T15:00:00+09:00");
    let state = chain([F.a306, F.a315, F.o1]).at(-1)!.state;
    state = send(send(state, F.b350, undefined, at15).state, F.marine, retime("2020-05-22T15:00:00+09:00")).state;
    // 降灰・定時は元の時刻のまま 15:00 に受ける（期限は元報の時刻から数える）。
    state = send(send(state, F.rapid, undefined, at15).state, F.scheduled, undefined, at15).state;
    // P4-VREC-T02: 期限の切れた記録（合成: 噴火速報と降灰予報（詳細）の日付を前の日に替えた写し）があっても、同じ保存のレベル 5 の警報が戻る。
    state = send(state, F.e1, (xml) => xml.replaceAll("2014-09-27", "2020-05-21"), at15).state;
    state = send(state, F.detail, (xml) => xml.replaceAll("2021-05-14", "2020-05-21"), at15).state;
    expect([alertOf(state, "315"), state.eruptions.map(effective), state.ashfalls.map(effective)])
      .toMatchObject([{ effective: "active", level: 5 }, ["active", "expired"], ["active", "expired"]]);
    const payload = JSON.parse(JSON.stringify(volcanoUnitCodec.encode(state))) as JsonValue;
    expect(Object.keys(payload as object).sort()).toEqual(["alerts", "ashfalls", "eruptions", "intents", "schemaVersion", "shortfalls"]);
    expect(volcanoUnitCodec.decode(payload)).toEqual({ kind: "restored", state: { ...state, contentRevision: 0, scheduledAshfalls: [], batch: null,
      bulletins: [], persistence: { kind: "saved", currentGeneration: 0, savedGeneration: 0, savedCapturedAt: null, savedAckAt: null, dirtySince: null } } });
    type Row = Record<string, unknown>;
    const value = payload as { alerts: Row[]; eruptions: Row[]; ashfalls: Row[]; shortfalls: Row[]; intents: Row[] };
    // P4-VREC-T04: 直す前の製品が読むのに要る空の一覧を書き、読む時は中を見ない。上で同じ値で戻った保存は、足した欄の無い直す前の形。
    expect([value.shortfalls, /bodyDateTime|plume\w+Condition|eventDateTimeDubious/.test(JSON.stringify(payload))]).toEqual([[], false]);
    expect(volcanoUnitCodec.decode({ ...value, shortfalls: [{ id: "s1" }] } as JsonValue)).toEqual(volcanoUnitCodec.decode(payload));
    const [alert] = value.alerts, [eruption] = value.eruptions, [ashfall] = value.ashfalls, [intent] = value.intents;
    const source = alert.source as Row;
    const many = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
    const withAlert = (patch: Row) => ({ ...value, alerts: [{ ...alert, ...patch }] });
    const group = (ashfall.groups as Row[])[0];
    const invalid: [string, unknown][] = [
      ["schemaVersion", { ...value, schemaVersion: "p3-volcano-unit-v0" }],
      ["alerts > 128", { ...value, alerts: many(129, (index) => ({ ...alert, volcanoCode: `V${index}`, subject: `normal/volcano:alert/V${index}`,
        source: { ...source, subject: `normal/volcano:alert/V${index}` }, marineSource: null, retainUntil: Number(alert.retainUntil) })) }],
      ["duplicate alert", { ...value, alerts: [alert, alert] }],
      ["subject and code", withAlert({ subject: "normal/volcano:alert/999" })],
      ["subject and operation", withAlert({ subject: "training/volcano:alert/306" })],
      ["EventID not printable ASCII", withAlert({ eventId: "火山" })],
      ["volcano code over 16 bytes", withAlert({ volcanoCode: "3".repeat(17) })],
      ["inputId over 64", withAlert({ source: { ...source, inputId: "i".repeat(65) } })],
      ["ReportDateTime over 40", withAlert({ source: { ...source, reportDateTimeRaw: "2020-05-22T13:03:00.0000000000000000+09:00" } })],
      ["Serial over 10 digits", withAlert({ source: { ...source, serialRaw: "12345678901" } })],
      ["InfoType", withAlert({ source: { ...source, infoTypeRaw: "不明" } })],
      ["source family", withAlert({ source: { ...source, family: "VFSV50" } })],
      ["no watermark", withAlert({ source: null, marineSource: null })],
      ["ended keeps facts", withAlert({ effective: "ended" })],
      ["inactive kind while active", withAlert({ kind: { code: "11", name: "x", condition: null }, level: null })],
      ["level and code", withAlert({ level: 2 })],
      ["retainUntil", withAlert({ retainUntil: Number(alert.retainUntil) + 1 })],
      ["headline over 256", withAlert({ headline: "x".repeat(257) })],
      ["kind code over 8", withAlert({ kind: { code: "123456789", name: "x", condition: null }, level: null })],
      ["municipality groups over 8", withAlert({ municipalities: many(9, () => ({ kindName: "x", codes: [] })) })],
      ["coordinate over 40", withAlert({ coordinate: "+".repeat(41) })],
      ["landKind code over 8", withAlert({ landKind: { code: "123456789", name: "x", condition: null } })],
      ["eruption validUntil", { ...value, eruptions: [{ ...eruption, validUntil: Number(eruption.validUntil) + 1 }] }],
      ["eruption value over 32", { ...value, eruptions: [{ ...eruption, plumeAboveCrater: { kind: "text", value: "x".repeat(33), raw: "x" } }] }],
      ["ashfall retainUntil", { ...value, ashfalls: [{ ...ashfall, retainUntil: Number(ashfall.retainUntil) + 1 }] }],
      ["ashfall span", { ...value, ashfalls: [{ ...ashfall, forecastEndsAt: Number(ashfall.forecastStartsAt) + 49 * 3_600_000 }] }],
      ["ashfall top areas", { ...value, ashfalls: [{ ...ashfall, groups: [{ ...group, areaCount: Number(group.areaCount) + 1 }] }] }],
      ["ashfall groups over 8", { ...value, ashfalls: [{ ...ashfall, groups: many(9, () => group) }] }],
      ["pending > 128", { ...value, intents: many(129, (index) => ({ ...intent, id: `pending-${index}`, disposition: "pending" })) }],
      ["pending + delivery reserve > 131072 bytes", { ...value, intents: reserveOver(intent) }],
      ["attempts negative", { ...value, intents: [{ ...intent, attempts: -1 }] }],
      ["nextAttemptAt not finite", { ...value, intents: [{ ...intent, nextAttemptAt: null }] }],
      ["terminal intent (P3-NL-AC05)", { ...value, intents: [{ ...intent, disposition: "delivered" }] }],
      ["intent of another unit", { ...value, intents: [{ ...intent, unit: "U-N" }] }],
      ["intent subject form", { ...value, intents: [{ ...intent, subject: "normal/VYSE50/1", source: { ...(intent.source as Row), subject: "normal/VYSE50/1" } }] }],
    ];
    for (const [name, candidate] of invalid) expect(volcanoUnitCodec.decode(candidate as JsonValue).kind, name).toBe("invalid");
    // 解説・定時は復元で空なので、その subject の intent が state に無いことは unavailable の理由にしない。
    expect(value.intents.some((item) => String(item.subject).includes("/VFVO51/"))).toBe(true);

    // 復元で intent を作らず、pending の期限を延ばさない。
    const restoredAt = at("2020-05-22T15:00:30+09:00");
    const restored = reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(state), clock: clock(restoredAt) });
    expect(restored.intents).toEqual([]);
    expect(restored.state.intents).toEqual(state.intents.filter((item) => item.expiresAt > restoredAt));
    expect(restored.state.intents.length).toBeGreaterThan(0);
    expect([restored.state.scheduledAshfalls, restored.state.bulletins, restored.state.batch]).toEqual([[], [], null]);
    expect(restored.outcomes).toMatchObject([{ kind: "recoveryApplied", scope: ["U-V"] }]);
  });

  // acceptance: Q-NOTICE の火山分（AC09）。
  it("P3-C9-T07 acceptance / AC09: opportunities, the NOTICE-LEVELS=C table, replacement, title/body, intentUpdate, training and restart", () => {
    // 警報の段階: 引上げのレベル 4 以上 critical・2 以上 warning、非数値の区分（22→2・23→3・24→4・25→5・36→2、P3-TL6-T03）と表に無い code（99）は warning。
    const raise = (code: string, condition = "引上げ") => levels(send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>",
      `<Code>${code}</Code>`).replaceAll("<Condition>引上げ</Condition>", `<Condition>${condition}</Condition>`)))[0];
    expect(["15", "14", "24", "25", "13", "12", "22", "23", "36", "99"].map((code) => raise(code))).toEqual(
      Array(4).fill("desktop:critical").concat(Array(6).fill("desktop:warning")));
    expect([raise("13", "継続"), raise("11", "引下げ"), raise("11", "継続"), raise("21", "発表")]).toEqual(["desktop:normal", "desktop:normal",
      "desktop:info", "desktop:info"]);
    expect(levels(send(emptyState(), F.marine))).toEqual(["desktop:warning", "sound:warning"]);
    // 噴火: 噴火速報 critical、噴火観測報は爆発・噴火多発か火口上 3,000m 以上で normal、ほかは info。
    expect([levels(send(emptyState(), F.e1))[0], levels(send(emptyState(), F.o1))[0], levels(send(emptyState(), F.o2))[0],
      levels(send(emptyState(), F.plume))[0]]).toEqual(["desktop:critical", "desktop:info", "desktop:normal", "desktop:normal"]);
    // 解説: 全国の定例（44_01_01）は 23・22・36 を含んでも info、臨時（44_03_01）は normal。推定噴煙流向報・お知らせは info。降灰の速報 warning・詳細 normal。
    expect([F.national, F.b350x, F.flow, F.notice, F.rapid, F.detail].map((name) => levels(send(emptyState(), name))[0])).toEqual([
      "desktop:info", "desktop:normal", "desktop:info", "desktop:info", "desktop:warning", "desktop:normal"]);
    // title・body の組み方（旧築 notifier.ts の notifyVolcano と volcano-presentation.ts の要約）。
    const payload = (step: VolcanoUnitStep) => [step.intents[0].payload.title, step.intents[0].payload.body];
    expect([payload(send(emptyState(), F.a306)), payload(send(emptyState(), F.e1)), payload(send(emptyState(), F.plume)),
      payload(send(emptyState(), F.rapid)), payload(send(emptyState(), F.flow)), payload(send(emptyState(), F.notice))]).toEqual([
      ["噴火警報（火口周辺）", "浅間山 / Lv3 / レベル３（入山規制）"], ["噴火速報", "御嶽山 / 噴火"], ["噴火に関する火山観測報", "浅間山 / 噴火 / 噴煙3000m（以上）"],
      ["降灰予報（速報）", "桜島 / 降灰予報（速報） / 小さな噴石の落下"], ["桜島　推定噴煙流向報", "桜島 推定噴煙流向報"],
      ["火山に関するお知らせ", "噴火警報及び噴火予報の発表開始のお知らせ"]]);
    // P4-VREC-T03: 噴煙 3,000m 未満の「噴火」（43_04_01、1,500m）は info で知らせる。
    const low = send(emptyState(), F.s1);
    expect([levels(low), payload(low)]).toEqual([["desktop:info", "sound:info"], ["噴火に関する火山観測報", "桜島 / 噴火 / 噴煙1500m"]]);
    expect(payload(send(send(emptyState(), F.o1).state, F.o3, (xml) => replaceTag("EventID", "20200522144900_306")(xml))))
      .toEqual(["[取消] 噴火に関する火山観測報（浅間山 14:49 発表）", "浅間山 14:49 発表の噴火に関する火山観測報を取り消しました"]);
    // revisionOnly・noChange・duplicate・記憶だけの取消では作らない。訂正は事実が同じでも作る。VFVO51 は複数火山が変わっても 1 件。
    const alert = send(emptyState(), F.a306);
    expect(send(alert.state, F.a306, retime("2020-05-22T13:04:00+09:00")).intents).toEqual([]);
    expect(send(emptyState(), F.e4).intents).toEqual([]);
    const corrected = send(alert.state, F.a306, (xml) => sentLater(replaceTag("InfoType", "訂正")(xml)));
    expect([shape(corrected)[0].slice(1), corrected.intents.map((item) => [item.transition, item.payload.title, item.payload.body.startsWith("訂正: ")])])
      .toEqual([["changed", "revisionOnly"], [["updated", "[訂正] 噴火警報（火口周辺）", true], ["updated", "[訂正] 噴火警報（火口周辺）", true]]]);
    // 置換（P3-C9-REPLACEMENT=A）: 同じ subject・channel の新しい intent は古い pending を、取消は対象 subject の全 pending を置き換える。
    const replaced = send(alert.state, F.continuation, retime("2020-05-22T13:03:30+09:00")).state;
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる。
    expect(replaced.intents.map((item) => item.disposition)).toEqual(["pending", "pending"]);
    const cancelled = send(replaced, F.alertCancel, retime("2020-05-22T13:03:40+09:00")).state;
    expect(pending(cancelled).map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    // P4-NSH-AC02 (4): 海上の警報だけの火山の取消は、待っている海上の警報の 2 件を残さない。
    const seaCancelled = send(send(emptyState(), F.marine).state, F.marine, (xml) => replaceTag("InfoType", "取消")(retime("2017-01-03T12:00:30+09:00")(xml))).state;
    expect(pending(seaCancelled).map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    expect(send(alert.state, F.o1, undefined, at("2020-05-22T13:03:10+09:00")).state.intents.slice(0, 2)).toEqual(alert.state.intents);
    // intentUpdate: 既存 id だけを一括で更新し、保存世代を 1 つ進める。未知 id・同値は no-op。
    const [desktop] = alert.intents;
    const updated = reduceVolcanoUnit(alert.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: [{ ...desktop,
      attempts: 1, nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null }, { id: "unknown", attempts: 1, nextAttemptAt: 0,
      disposition: "delivered", lastAttempt: null, replayed: false, expiresAt: 0, lossReason: null }] });
    expect([updated.state.persistence.currentGeneration, updated.decisions]).toMatchObject([alert.state.persistence.currentGeneration + 1,
      [{ decision: "changed", change: "deliveryOnly" }]]);
    expect(reduceVolcanoUnit(updated.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: { ...desktop, attempts: 1,
      nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null } }).state).toBe(updated.state);
    // 復元直後の続報は復元した三 slice との差で決める（同じ報は duplicate で鳴らさない、継続は info）。試験は desktop だけ。
    const restored = reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(alert.state),
      clock: clock(desktop.createdAt + 1) }).state;
    expect(send(restored, F.a306).intents).toEqual([]);
    expect(levels(send(restored, F.continuation))).toEqual(["desktop:info", "sound:info"]);
    expect(send(emptyState(), F.e1, status("試験")).intents.map((item) => [item.channel, item.payload.title])).toEqual([["desktop", "【試験】噴火速報"]]);
    // 保存しない系列（解説）だけの変化では保存世代を進めない。
    const bulletin = send(emptyState(), F.notice).state;
    expect(send(bulletin, F.notice, retime("2007-11-30T06:00:30+09:00")).state.persistence).toBe(bulletin.persistence);
  });

  // contractBoundary: origin=recovery の入口（C16 発注 4a、P3-REC-AC12・P3-C9-N2・UNIT-ENTRANCE=A）。VFVO50 は live と同じ意味を当てて intent を作らず、版が決まらない本文（K14 で印を表示差分に積む hold）は印を置かずに noChange（owner が held にする、P3-REC-AC05 の (a)）。
  it("P3-C9-T11 contractBoundary / AC15: origin=recovery applies the meaning without intents and returns an undecided version untouched", () => {
    const state = send(emptyState(), F.a306).state, now = clock(at("2020-05-22T14:54:00+09:00")), conflict = (xml: string) => xml.replace(/<Headline>\s*<Text>[^<]*/, "<Headline><Text>別の見出し");
    const recovery = receive(state, decodeXml(fixtureXml(F.continuation), "VFVO50", "recovered", "recovery"), now), live = receive(state, decodeXml(fixtureXml(F.continuation), "VFVO50"), now);
    expect([recovery.decisions.map((item) => item.decision), alertOf(recovery.state, "306")?.effective, recovery.intents, recovery.displayChanges.length]).toEqual([live.decisions.map((item) => item.decision), alertOf(live.state, "306")?.effective, [], live.displayChanges.length]);
    const unsure = receive(state, decodeXml(conflict(fixtureXml(F.a306)), "VFVO50", "unsure", "recovery"), now), marked = send(state, F.a306, conflict);
    expect([marked.displayChanges.length !== 0, unsure.state.alerts === state.alerts, unsure.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision), unsure.displayChanges, unsure.diagnostics]).toEqual([true, true, ["noChange"], [], []]);
  });

  // 実不具合の再発防止（K7 発注 2a の品質レビュー P1）: 時刻の無い海上警報（VFSV 36）の後の陸だけの取消でも active のまま（P3-AUTH-D-LAND-CANCEL=B、P3-UNIT-V-002）。
  // 続報で付いた海上の印は次の陸の取消でも保たれ、印付きの記録を decode が拒まず復元できる（P3-VM-AC04）。
  it("P3-VM-T03 regression / AC04: a land-only cancel after an untimed marine alert keeps it active, and the mark set by a later report survives the next land cancel and round-trips", () => {
    const control = (iso: string) => (xml: string) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${iso}</DateTime>`);
    const asMarine = (xml: string) => retime("2020-05-22T13:03:00+09:00")(xml).replaceAll("<Code>506</Code>", "<Code>306</Code>");
    const untimed = send(emptyState(), F.marine, (xml) => control("")(asMarine(xml))).state;
    const cancelled = send(untimed, F.a306, (xml) => control("2020-05-22T04:20:00Z")(replaceTag("InfoType", "取消")(xml))).state;
    const late = send(cancelled, F.marine, (xml) => control("2020-05-22T04:10:00Z")(asMarine(xml))).state;
    const again = send(late, F.a306, (xml) => control("2020-05-22T04:21:00Z")(replaceTag("InfoType", "取消")(xml))).state, alert = alertOf(again, "306")!;
    expect([alert.effective, alert.unconfirmed, alert.marineUnconfirmed?.family, roundTrip(again).kind, alert.marineUnconfirmed]).toEqual(["active", undefined, "VFSV50", "restored", alertOf(late, "306")!.marineUnconfirmed]);
  });

  // 実不具合の再発防止（K7 発注 2a の見直し P2）: 失効の後に時刻の無い報で印の付いた記録も、元の版と同じ秒の取消が勝って印を外す（P3-VM-AC04、
  // 作者裁定 2026-10-21 昼）。expired を同じ内容として早く戻すと取消を記録しない。
  it("P3-VM-T03 regression / AC04: a same-second cancel beats an expired record and drops its untimed mark", () => {
    const reported = at("2020-05-22T14:49:00+09:00"), later = reported + DAY + 60_000;
    const expired = tick(tick(send(emptyState(), F.o1).state, reported + 180_000).state, reported + DAY).state;
    const marked = send(expired, F.o1, (xml) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime></DateTime>"), later).state;
    expect([effective(marked.eruptions[0]), marked.eruptions[0].unconfirmed == null]).toEqual(["expired", false]);
    const cancel = send(marked, F.o1, replaceTag("InfoType", "取消"), later + 1);
    expect([shape(cancel)[0].slice(1), effective(cancel.state.eruptions[0]), cancel.state.eruptions[0].unconfirmed])
      .toEqual([["changed", "revisionOnly"], "cancelled", undefined]);
  });

  // 実不具合の再発防止（K7 発注 2a の品質レビュー P2）: 海上警報と同じ ReportDateTime で Control/DateTime の新しい VFVO51 の entry は、
  // kind が違っても後の kind を採って WARN を残す（全 entry を stale にしない、P3-VM-AC03）。
  it("P3-VM-T03 regression / AC03: a later-sent VFVO51 entry with another kind at the marine alert's time takes its kind and warns", () => {
    const marine = send(emptyState(), F.marine, (xml) => retime("2020-05-22T13:03:00+09:00")(xml).replaceAll("<Code>506</Code>", "<Code>306</Code>"));
    const national = send(marine.state, F.national, (xml) => retime("2020-05-22T13:03:00+09:00")(xml)
      .replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2020-05-22T04:03:30Z</DateTime>"));
    const decision = national.decisions.find((item) => item.subject === "normal/volcano:alert/306")!, alert = alertOf(national.state, "306")!;
    expect([decision.decision, alert.effective === "active" ? alert.kind.code : null, national.diagnostics.map((item) => item.reason)])
      .toEqual(["changed", "12", ["volcanoRevisionConflict"]]);
  });

  // 実不具合の再発防止（品質レビュー P1・統合担当の決定 7）: VFVO50 の source がある記録への VFSV の取消は海上の部分だけを取り消す。
  it("P3-C9-T02 regression / AC02,AC09: a VFSV cancel on a record with a VFVO50 source withdraws only the marine part", () => {
    const marine = (code: string, iso: string, cancel = false) => (xml: string) => {
      const next = retime(iso)(xml).replaceAll("<Code>506</Code>", `<Code>${code}</Code>`);
      return cancel ? replaceTag("InfoType", "取消")(next) : next;
    };
    // VFVO50 のレベル 1（ended）の後に VFSV の 36 で active になった記録は、VFSV の取消で ended に戻り、期限で消える（保存・復元の後も）。
    const lowered = send(emptyState(), F.a350).state;
    const raised = send(lowered, F.marine, marine("350", "2020-07-31T11:10:00+09:00")).state;
    expect(alertOf(raised, "350")).toMatchObject({ effective: "active", kind: { code: "36" } });
    const withdrawn = send(raised, F.marine, marine("350", "2020-07-31T11:20:00+09:00", true));
    expect([effective(alertOf(withdrawn.state, "350")), levels(withdrawn)]).toEqual(["ended", ["desktop:cancel", "sound:cancel"]]);
    const restored = roundTrip(withdrawn.state);
    if (restored.kind !== "restored") throw new Error("withdrawn state does not decode");
    expect(effective(alertOf(restored.state, "350"))).toBe("ended");
    expect(tick(restored.state, at("2020-07-31T11:20:00+09:00") + 30 * DAY).state.alerts).toEqual([]);
    // VFVO50 の区分（13）が新しい記録は active を保ち、海上予報区だけを消す。VFVO50 の pending は残り、通知は海上警報の取消と分かる形。
    const both = send(send(emptyState(), F.marine, marine("306", "2020-05-22T13:02:00+09:00")).state, F.a306).state;
    const partial = send(both, F.marine, marine("306", "2020-05-22T13:03:30+09:00", true));
    expect(alertOf(partial.state, "306")).toMatchObject({ effective: "active", kind: { code: "13" }, marineAreas: [] });
    expect(partial.state.intents.filter((item) => item.source.family === "VFVO50").map((item) => item.disposition)).toEqual(["pending", "pending"]);
    expect(partial.intents.map((item) => [item.payload.level, item.payload.title, item.payload.body])).toEqual(Array(2).fill(["cancel",
      "[取消] 火山現象に関する海上警報（浅間山 13:02 発表）", "浅間山 13:02 発表の火山現象に関する海上警報を取り消しました"]));
    // VFVO50 と VFSV が同じ区分（36）で VFSV が新しくても、VFSV の取消の後は VFVO50 の区分（landKind）が active を支える。
    const sea = send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>", "<Code>36</Code>")).state;
    const seaMarine = send(sea, F.marine, marine("306", "2020-05-22T13:10:00+09:00")).state;
    const seaWithdrawn = send(seaMarine, F.marine, marine("306", "2020-05-22T13:20:00+09:00", true)).state;
    expect(alertOf(seaWithdrawn, "306")).toMatchObject({ effective: "active", kind: { code: "36" }, landKind: { code: "36" }, marineAreas: [] });
    // VFVO50(11) → VFSV(36) → VFVO51 の entry(36、表示と同じ) → VFSV の取消でも、VFVO51 が伝えた 36 が active を支える（保存・復元の後も）。
    const level1 = send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>", "<Code>11</Code>").replaceAll("<Condition>引上げ</Condition>",
      "<Condition>引下げ</Condition>")).state;
    const viaMarine = send(level1, F.marine, marine("306", "2020-05-22T13:10:00+09:00")).state;
    const entry = send(viaMarine, F.b350, (xml) => retime("2020-05-22T13:15:00+09:00")(xml).replaceAll(">350<", ">306<")
      .replaceAll("<Code>12</Code>", "<Code>36</Code>"));
    expect([shape(entry)[1], levels(entry).length, alertOf(entry.state, "306")]).toMatchObject([["normal/volcano:alert/306", "changed", "revisionOnly"],
      2, { kind: { code: "36" }, landKind: { code: "36" } }]);
    const lastCancel = roundTrip(send(entry.state, F.marine, marine("306", "2020-05-22T13:20:00+09:00", true)).state);
    if (lastCancel.kind !== "restored") throw new Error("the cancelled state does not decode");
    expect(alertOf(lastCancel.state, "306")).toMatchObject({ effective: "active", kind: { code: "36" } });
    // VFVO50(36、解除) → VFSV(36) → VFVO51 の entry(36 継続) → VFSV の取消: VFVO51 の新しい版が landKind を「継続」に進めるので active が残る。
    const released = send(emptyState(), F.a306, (xml) => xml.replaceAll("<Code>13</Code>", "<Code>36</Code>").replaceAll("<Condition>引上げ</Condition>",
      "<Condition>解除</Condition>")).state;
    const resumed = send(send(released, F.marine, marine("306", "2020-05-22T13:10:00+09:00")).state, F.b350, (xml) =>
      retime("2020-05-22T13:15:00+09:00")(xml).replaceAll(">350<", ">306<").replaceAll("<Code>12</Code>", "<Code>36</Code>")).state;
    expect(alertOf(resumed, "306")).toMatchObject({ landKind: { code: "36", condition: "継続" } });
    expect(alertOf(send(resumed, F.marine, marine("306", "2020-05-22T13:20:00+09:00", true)).state, "306")).toMatchObject({ effective: "active",
      kind: { code: "36" } });
    // 同じ形を VFVO50 自身の継続報（表示と同じ 36）でも確かめる: landKind と source は進み、VFSV の取消の後も active が残る。
    const continued = send(viaMarine, F.a306, (xml) => retime("2020-05-22T13:15:00+09:00")(xml).replaceAll("<Code>13</Code>", "<Code>36</Code>")
      .replaceAll("<Condition>引上げ</Condition>", "<Condition>継続</Condition>")).state;
    expect(alertOf(continued, "306")).toMatchObject({ kind: { code: "36" }, landKind: { code: "36" } });
    expect(alertOf(send(continued, F.marine, marine("306", "2020-05-22T13:20:00+09:00", true)).state, "306")).toMatchObject({ effective: "active" });
  });

  // 実不具合の再発防止の型（C8 の Q-C8-IMPL-AMEND(1)(2) を U-V で）: owner を通した更新・保存・復元。終端記録の予算は無くなった
  // （P3-NL-AC05 (2)）ので、終端の更新は intent を外して owner が採る。
  it("P3-C9-T05 contractBoundary / AC06: an owner terminal update removes its intent and pending at its budget survives save and restore", () => {
    const reported = at("2020-05-22T14:49:00+09:00");
    const template = send(emptyState(), F.o1).intents[0];
    const old: VolcanoIntent = { ...template, id: "old-pending", createdAt: reported - 100_000, expiresAt: reported + 80_000 };
    const now = clock(reported + 1_000);
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: now, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-V": { ...emptyState(), intents: [old] } } };
    const updated = intentUpdateOwner(owner, "U-V", [{ ...old, attempts: 1, nextAttemptAt: now.wallTimeMs, disposition: "delivered", lossReason: null }], now,
      linkedUnitTable);
    expect(updated.adopted).toBe(true);
    expect(updated.state.units["U-V"]!.intents).toEqual([]);
    expect(roundTrip(updated.state.units["U-V"]!).kind).toBe("restored");
    // 予算いっぱいに受理した pending が、最長の配送の更新（attempts 16 桁・nextAttemptAt 25 文字）の後も保存・復元できる。
    let full = emptyState();
    for (let index = 0; index < 200; index++)
      full = send(full, F.o1, (xml) => retime(iso(reported + index * 1000))(replaceTag("EventID", `G${index}`)(xml))
        .replace(/<Headline>\s*<Text>[\s\S]*?<\/Text>/, `<Headline><Text>${"火".repeat(250)}</Text>`)).state;
    expect(pending(full).length).toBeLessThan(128);
    const first = roundTrip(full);
    if (first.kind !== "restored") throw new Error("the admitted state does not decode");
    const grown = intentUpdateOwner({ ...empty, units: { ...empty.units, "U-V": first.state } }, "U-V", pending(first.state).map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
      disposition: index % 3 === 0 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-V"]!).kind).toBe("restored");
  });

  // 実不具合の再発防止（F08、P3-CODEC-AC01）: 旧 4 MiB の内側で保存した state が移行なしで復元し、VFVO50 1 報で 4 MiB を超えても 5 MiB の内側で保存・復元できる。
  it("P3-CODEC-T01 regression / AC01,AC02: F08 — a state saved under 4 MiB restores, takes one VFVO50 and saves and restores within 5 MiB", () => {
    // 開始の件数は K2 の identity の鍵で 109 から 108 へ、K7 の Control/DateTime で 101 へ、終端記録（98,304 byte）を外し通知の印を足して 107 へ
    // （開始 ≤ 4 MiB・1 報後 > 4 MiB の意味は同じ、P3-AUTH-AC08(5)・P3-VM-AC08・P3-NL-AC05）。警報の marineKind で 99 へ（P3-UV2-RES-01）。
    // 復旧不足 128 件を外し、本文の下限と噴煙の字を足して 97 へ（P4-VREC-RES-01）。未通知の印を足して 96 へ（P4-NMK-RES-01）。
    const start = f08State(96, true);
    const now = clock(at(F08_AT));
    const restored = reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(start), clock: now });
    expect(restored.outcomes).toMatchObject([{ kind: "recoveryApplied", scope: ["U-V"] }]);
    const step = receive(restored.state, f08Report(), now);
    expect(shape(step)).toEqual([[start.alerts[0].subject, "changed", "semantic"]]);
    // 旧 4 MiB・5 MiB の計り方はカードの予約（P3-UM-AC11 (10)）の前なので、予約を除いて比べる。
    const sizes = [generation(restored.state), generation(step.state)].map((size) => size - UNREADABLE_CARDS_MAX_BYTES);
    console.info("P3-CODEC F08 generation bytes", JSON.stringify({ start: sizes[0], afterVfvo50: sizes[1], reserved: reserved(step.state) }));
    // 開始は旧 4 MiB の decode が受ける大きさ、1 報の後は旧 4 MiB を超える（旧実装の自己 decode が invalid になった形）。
    expect(sizes[0] <= 4_194_304 && sizes[1] > 4_194_304 && reserved(step.state) - UNREADABLE_CARDS_MAX_BYTES <= 5_242_880, String(sizes)).toBe(true);
    const decoded = roundTrip(step.state);
    expect(decoded.kind === "restored" ? volcanoUnitCodec.encode(decoded.state) : decoded).toEqual(volcanoUnitCodec.encode(step.state));
  });

  // contractBoundary（P3-CODEC-AC02・AC03）: decoder の形の最大は合法の受信・期限の flush・配送の更新の後も RES-04 の上界の内側で復元できる。
  // 5 MiB の境界は合法の最大からは届かないので、上限ちょうど／超過は codec を通らない合成の state（巨大な headline の警報）で確かめる。
  it("P3-CODEC-T02 contractBoundary / AC02,AC03: the decoder-shaped maximum stays within RES-04; over 5 MiB a step is rejected without effects", () => {
    const now = clock(at(F08_AT));
    const sizes: number[] = [];
    const kept = (state: VolcanoUnitState) => {
      sizes.push(reserved(state));
      expect(roundTrip(state).kind).toBe("restored");
      return state;
    };
    let state = kept(f08State(128, false, true));
    state = kept(receive(state, f08Report(), now).state);
    state = kept(send(state, F.scheduled, retime("2020-05-22T15:00:00+09:00"), now.wallTimeMs, 0).state);
    const flushed = tick(state, now.wallTimeMs, 8_000);
    expect([state.batch?.subjects, flushed.state.batch, flushed.outcomes]).toMatchObject([["normal/VFVO53/506"], null,
      [{ kind: "batchCompleted", reason: "deadline" }]]);
    state = kept(flushed.state);
    const owner = emptyOwner(now);
    const updates = pending(state).map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
      disposition: index % 2 === 0 ? "superseded" as const : "pending" as const, lossReason: null }));
    const updated = intentUpdateOwner({ ...owner, units: { ...owner.units, "U-V": state } }, "U-V", updates, now, linkedUnitTable);
    expect(updated.adopted).toBe(true);
    state = kept(updated.state.units["U-V"]!);
    // pending の更新は残り、終端にした intent は外れる（owner は intents に無く世代が進んだことで照合する、P3-NL-AC05 (1)(3)）。
    expect(updates.every((update) => state.intents.some((item) => item.id === update.id) === (update.disposition === "pending"))).toBe(true);
    console.info("P3-CODEC RES-04 maximum (reserved bytes)", JSON.stringify(sizes));
    // K2 の family ごとの identity（64 字×2）を足した上界（P3-AUTH-RES-02）4,774,476 に、K7 の Control/DateTime と系列ごとの未確認の印
    // （decoder の最大で印 512 件 364,416 byte、印の外の Control/DateTime 41,700 byte）を足した 5,180,592（P3-VM-AC08）に、警報の marineKind 128 件（1 件 306 byte、39,168 byte）を足した 5,219,760（P3-UV2-RES-01、5 MiB まで 23,120）だった。
    // 終端記録と復旧不足が無くなり、足した欄を最大で埋めた形で数え直した最大（P4-VREC-RES-01）に、未通知の印 256 件（1 件 14 byte、P4-NMK-RES-01）を足した。
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4_717_795);
    // P3-UM-AC03 (6)・RES-09: decoder の形の最大の全部の記録に読み戻しの上限いっぱいの印（警報は陸と海の 2 つで一覧の欄 2 つ、噴火は 1 つ、
    // 降灰は 0）と予算いっぱいの原文を足した上界も、広げた器の内で decode が受ける。
    const max = f08State(128, false, true), active = (item: { effective: string }) => item.effective === "active";
    const landMarked = withLongestMarks(max.alerts, "対象海上予報区", ["対象市町村等", "対象海上予報区"], 131_072, (item) => active(item) && item.source != null);
    const marked: VolcanoUnitState = { ...max, alerts: withLongestMarks(landMarked, "対象海上予報区", ["対象市町村等", "対象海上予報区"], 0, (item) => active(item) && item.marineSource != null,
      "marineUnreadable"), eruptions: withLongestMarks(max.eruptions, "対象海上予報区", ["対象市町村等"], 0, active),
    ashfalls: withLongestMarks(max.ashfalls, "対象海上予報区", [], 0, active) };
    expect([roundTrip(marked).kind, reserved(marked) <= volcanoUnitCodec.maxEnvelopeBytes!]).toEqual(["restored", true]);
    // P4-VCC-T01 contractBoundary / P4-VCC-RES-04: 陸の版が解説の 128 件に、警報の時刻を最大の字で足しても、器の内で戻る。
    const warned: VolcanoUnitState = { ...marked, alerts: marked.alerts.map((item) => ({ ...item, landWarned: [-8.64e15, -8.64e15] as const })) };
    expect([warned.alerts.length, generation(warned) - generation(marked), roundTrip(warned).kind, reserved(warned) <= volcanoUnitCodec.maxEnvelopeBytes!]).toEqual([128, 6_528, "restored", true]);

    // 上限ちょうどは採り、1 byte 超えると入力前の state のまま rejected/requiredStructureInvalid と ERROR の診断 1 件だけを返す。
    // 器は codec の値（P3-UM-RES-09 で 5 MiB から印・原文の予算・カードの分を広げた）。
    const LIMIT = volcanoUnitCodec.maxEnvelopeBytes!, DAY_MS = 86_400_000;
    const sample = send(emptyState(), F.a306).state.alerts[0];
    if (sample.effective !== "active") throw new Error("inactive sample");
    const withHeavy = (base: VolcanoUnitState, headline: number): VolcanoUnitState => ({ ...base, alerts: [...base.alerts, { ...sample,
      subject: "test/volcano:alert/999", operation: "test", volcanoCode: "999", headline: "x".repeat(headline) }] });
    const reported = at("2020-05-22T14:49:00+09:00"), t0 = at("2021-05-17T14:00:00+09:00");
    const material = decodeFixture(F.o1);
    const eruption = send(emptyState(), F.o1).state, batch = send(emptyState(), F.scheduled, undefined, t0, 0).state;
    // restore 後の collect も同じ共通の守りを通るが、decode を通る payload からは超過を合成できない（到達不能）ので表に入れない。
    const rows: [string, VolcanoUnitState, VolcanoInput][] = [
      ["receive", emptyState(), { kind: "receive", material, clock: clock(reported) }],
      ["deadline batch flush", batch, { kind: "deadline", clock: clock(t0 + 8_000, 8_000) }],
      ["shutdown", eruption, { kind: "shutdown", clock: clock(reported + DAY_MS) }],
      ["intentUpdate", eruption, { kind: "intentUpdate", clock: clock(reported), intentUpdate: { ...eruption.intents[0], attempts: 1,
        nextAttemptAt: reported + 1_000, disposition: "pending", lossReason: null } }],
    ];
    for (const [name, base, input] of rows) {
      const probe = reserved(reduceVolcanoUnit(withHeavy(base, 1_000), input).state);
      const fit = withHeavy(base, 1_000 + LIMIT - probe), over = withHeavy(base, 1_001 + LIMIT - probe);
      const accepted = reduceVolcanoUnit(fit, input);
      expect([reserved(accepted.state), accepted.decisions.some((item) => item.decision === "rejected"), accepted.state === fit], name)
        .toEqual([LIMIT, false, false]);
      const rejected = reduceVolcanoUnit(over, input);
      expect(rejected.state, name).toBe(over);
      expect(rejected, name).toEqual({ state: over, nextDeadline: reduceVolcanoUnit(over, { kind: "intentUpdate", clock: clock(reported), intentUpdate: [] })
        .nextDeadline, decisions: [{ subject: "", operation: "normal", decision: "rejected", reason: "requiredStructureInvalid" }], intents: [], outcomes: [],
        diagnostics: [{ level: "ERROR", component: "volcanoGenerationLimit", unit: "U-V", reason: "requiredStructureInvalid", count: 1 }], displayChanges: [],
        confirmationEvidence: [] });
    }
  });

  // P3-CODEC-AC07 の Mac 実測（K5_MEASURE=1 のときだけ走る。合否は持たず、値を契約の Q-CODEC-MEASUREMENT へ転記する。Pi の実測は C22）。
  it.runIf(process.env.K5_MEASURE === "1")("P3-CODEC-AC07 measurement: F08 n=128 through the product checkpoint path", async () => {
    const trials = Number(process.env.K5_TRIALS ?? 20), warmup = 3;
    const state = f08State(128, false, true);
    expect(roundTrip(state).kind).toBe("restored");
    const directory = mkdtempSync(join(process.env.K5_MEASURE_DIR ?? tmpdir(), "k5-measure-"));
    const files = () => readdirSync(directory).map((name) => { const info = statSync(join(directory, name)); return { name, bytes: info.size, disk: info.blocks * 512 }; });
    const node = nodeCheckpointFileSystem();
    let beforeRename: ReturnType<typeof files> = [];
    const fileSystem: CheckpointFileSystem = { ...node, rename: async (from, to) => { beforeRename = files(); await node.rename(from, to); } };
    const coordinator = new CheckpointCoordinator(directory, { "U-V": linkedUnitCodecs["U-V"] }, fileSystem,
      () => ({ wallTimeMs: Date.now(), monotonicMs: performance.now() }), () => {});
    const rssBefore = process.memoryUsage().rss;
    const encode: number[] = [], captureTotal: number[] = [], durable: number[] = [];
    let encodedBytes = 0;
    try {
      for (let run = 0; run < warmup + trials; run++) {
        const started = performance.now();
        const captured = coordinator.capture("U-V", state, run + 1, "k5", { inputIds: [], retryReason: "notRetry" });
        const captureMs = performance.now() - started;
        if (captured.request == null) throw new Error("encode failed");
        encodedBytes = captured.request.encodedByteLength;
        const executed = await coordinator.executeCheckpoint(captured.request, "k5", [], "notRetry");
        if (executed.result.kind !== "acknowledged") throw new Error(`save failed: ${JSON.stringify(executed.result)}`);
        const stages = executed.measurements;
        if (run < warmup) continue;
        encode.push(captured.measurements[0].endedMonotonicMs - captured.measurements[0].startedMonotonicMs);
        captureTotal.push(captureMs);
        durable.push(stages.at(-1)!.endedMonotonicMs - stages[0].startedMonotonicMs);
      }
      const afterRename = files();
      // VFVO50 1 報の reduce（AC01 の開始 state を復元した直後の 1 回目と、記録の byte が cache にある 2 回目以降）。
      const restored = reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(f08State(109, true)), clock: clock(at(F08_AT)) }).state;
      const material = f08Report();
      const reduceMs: number[] = [];
      for (let run = 0; run < warmup + trials; run++) {
        const base = run === 0 ? restored : { ...restored };
        const started = performance.now();
        receive(base, material, clock(at(F08_AT)));
        reduceMs.push(performance.now() - started);
      }
      const stats = (values: readonly number[]) => { const sorted = [...values].sort((left, right) => left - right);
        return { median: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)), max: Number(sorted.at(-1)!.toFixed(3)) }; };
      console.info("P3-CODEC AC07", JSON.stringify({ node: process.version, platform: `${process.platform} ${process.arch}`, trials, warmup,
        serializedEnvelope: encodedBytes, generationBytes: generation(state), reserved: reserved(state), staticBound: 4_717_795,
        boundMinusReserved: 4_717_795 - reserved(state), encodeMs: stats(encode), captureMs: stats(captureTotal), writeToDirectorySyncMs: stats(durable),
        reduceVfvo50FirstMs: Number(reduceMs[0].toFixed(3)), reduceVfvo50WarmMs: stats(reduceMs.slice(warmup)),
        beforeRename, afterRename, rssBefore, rssAfter: process.memoryUsage().rss, maxRssKiB: process.resourceUsage().maxRSS }));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  // 版の比較（P3-REVISION-ORDER-001）: 43_01_01 の噴火を t−60 秒の初報にし、同じ時刻 t の Serial と InfoType だけを替えた報を当てる。
  const ORDER_AT = at("2020-05-22T14:49:00+09:00");
  const ordered = () => send(emptyState(), F.o1, retime("2020-05-22T14:48:00+09:00")).state;
  const version = ([serial, infoType]: readonly [string, string]) =>
    decodeFixture(F.o1, (xml) => replaceTag("InfoType", infoType)(replaceTag("Serial", serial)(xml)));
  const verdict = (step: VolcanoUnitStep) => step.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision);
  const orderedOf = (state: VolcanoUnitState) => eruptionOf(state, "20200522144900_306");

  // regression（監査 F02）: 同時刻（同じ Control/DateTime）の Serial 2 の発表・Serial 空の訂正・Serial 1 の取消は、報番号と InfoType の順位を
  // 比べず（P3-VM-D-SAMETIME=A）、同じ時刻の取消が勝つので（作者裁定 2026-10-21 昼）、6 順列とも各手順の前に復元を挟んでも取消で終わる。
  it("P3-ORDER-T01 regression / AC02: the F02 triple ends in the Serial 1 cancel in all 6 orders, with and without a restore before each step", () => {
    const first = ordered();
    const reports = { A: version(["2", "発表"]), B: version(["", "訂正"]), C: version(["1", "取消"]) };
    // owner の復元と同じく、保存物（encode→JSON）を保存世代を引き継いだ state へ restore で戻す。
    const restart = (state: VolcanoUnitState) => {
      const decoded = roundTrip(state);
      if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
      const generation = state.persistence.currentGeneration;
      return reduceVolcanoUnit({ ...emptyState(), persistence: { kind: "saved", currentGeneration: generation, savedGeneration: generation,
        savedCapturedAt: null, savedAckAt: null, dirtySince: null } }, { kind: "restore", persisted: volcanoUnitCodec.encode(decoded.state),
        clock: clock(ORDER_AT) }).state;
    };
    const finals = [false, true].flatMap((restarting) => ["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"].map((order) => [...order].reduce(
      (state, key) => receive(restarting ? restart(state) : state, reports[key as keyof typeof reports], clock(ORDER_AT)).state, first)));
    // 同じ時刻の取消は、どの順でも訂正と発表に勝つ（作者裁定 2026-10-21 昼）。取消の採用で印は外れ、取消の後の取消でない報は stale。
    expect(finals.map((state) => [orderedOf(state)?.source.inputId, orderedOf(state)?.unconfirmed, roundTrip(state).kind]))
      .toEqual(Array(12).fill([reports.C.inputId, undefined, "restored"]));
  });

  // contractBoundary: 同時刻（同じ Control/DateTime）の 2 報は InfoType と Serial を比べず、取消は取消でない報に勝ち（作者裁定 2026-10-21 昼）、
  // ほかは中身（InfoType を含む）が違えば到着順によらず
  // 先着を残して未確認の印、同じなら Serial が違っても duplicate（P3-VM-D-SAMETIME=A。P3-VM-AC09(1) で K1 の表を置き換える）。
  // family の違う VFVO50 と VFVO51 は同じ時刻なら先着を保って食い違い（AC03(f)）。
  it("P3-ORDER-T02 contractBoundary / AC01,AC03: same-time reports keep the first arrival and mark a different one, families apart", () => {
    const first = ordered();
    // [一方, 他方, 中身が違うか]
    const rows: [readonly [string, string], readonly [string, string], boolean][] = [
      [["9", "発表"], ["1", "訂正"], true], [["", "訂正"], ["1", "取消"], true], [["2", "発表"], ["1", "発表"], false], [["", "発表"], ["1", "発表"], false],
      [["01", "発表"], ["1", "発表"], false]];
    for (const [one, other, differs] of rows) for (const [early, late] of [[one, other], [other, one]] as const) {
      const lateMaterial = version(late);
      const step = receive(receive(first, version(early), clock(ORDER_AT)).state, lateMaterial, clock(ORDER_AT));
      // 取消がどちらか一方だけなら取消が勝つ（作者裁定 2026-10-21 昼）。ほかの中身違いは先着を残して後着を印にする。
      const cancelWins = (early[1] === "取消") !== (late[1] === "取消"), lateWins = cancelWins && late[1] === "取消";
      const held = differs && !cancelWins;
      expect([verdict(step), step.diagnostics.map((item) => item.reason), [orderedOf(step.state)?.source.serialRaw,
        orderedOf(step.state)?.source.infoTypeRaw], orderedOf(step.state)?.unconfirmed?.inputId], `${early}→${late}`)
        .toEqual([[lateWins ? "changed" : differs ? "stale" : "duplicate"], held ? ["volcanoRevisionConflict"] : [], lateWins ? late : early,
          held ? lateMaterial.inputId : undefined]);
    }
    // 同じ時刻の VFVO50（Serial 空）と VFVO51（Serial 13）を火山 306 に当てると、両順とも先着を保つ（VFVO51 は 306 の entry だけが stale、P4-VREC-AC03）。
    const alertAt = at("2020-05-22T13:03:00+09:00");
    // 同じ時刻は同じ Control/DateTime（P3-VM-AC03）。
    const pair = [decodeFixture(F.a306), decodeFixture(F.national, (xml) => retime("2020-05-22T13:03:00+09:00")(xml)
      .replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2020-05-22T04:03:25Z</DateTime>"))];
    for (const [early, late] of [pair, [...pair].reverse()]) {
      const step = receive(receive(emptyState(), early, clock(alertAt)).state, late, clock(alertAt));
      expect(alertOf(step.state, "306")?.source?.family, late.headType).toBe(early.headType);
      expect(step.decisions.filter((item) => item.decision === "unchanged" && item.reason === "stale").map((item) => item.subject), late.headType)
        .toEqual(["normal/volcano:alert/306"]);
      expect(step.diagnostics, late.headType).toMatchObject([{ level: "WARN", reason: "volcanoRevisionConflict" }]);
    }
    // 降灰: 同じ時刻・同じ InfoType の VFVO54（Serial 5）と VFVO55（Serial 1）は別の記録で、両順とも両方を採る（P4-VCS-D-ASH-PAIR=A）。
    const ashAt = at("2021-05-14T12:51:00+09:00");
    const ash = [decodeFixture(F.rapid, (xml) => replaceTag("Serial", "5")(retime("2021-05-14T12:51:00+09:00")(xml))), decodeFixture(F.detail)];
    for (const [early, late] of [ash, [...ash].reverse()]) {
      const step = receive(receive(emptyState(), early, clock(ashAt)).state, late, clock(ashAt));
      expect([verdict(step), step.state.ashfalls.map((item) => item.source.family)], late.headType)
        .toEqual([["changed"], [early.headType, late.headType]]);
    }
  });

  // 監査 F07 の三報（land A → marine B → 火山コードの無い land A の取消）。各報の時刻の時計で受ける。
  const landA = (iso: string, eventId = "A") => decodeFixture(F.a306, (xml) => replaceTag("EventID", eventId)(retime(iso)(xml)));
  const marineB = (iso: string, eventId = "B") => decodeFixture(F.marine, (xml) => replaceTag("EventID", eventId)(retime(iso)(xml))
    .replaceAll("<Code>506</Code>", "<Code>306</Code>"));
  const codeless = (iso: string, eventId: string, headType = "VFVO50") =>
    decodeXml(followHead(fixtureXml(F.alertCancel), replaceTag("EventID", eventId)(retime(iso)(fixtureXml(F.alertCancel)))), headType);
  const restarted = (state: VolcanoUnitState, now: number) => {
    const decoded = roundTrip(state);
    if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
    return reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(decoded.state), clock: clock(now) }).state;
  };

  // regression（監査 F07、P3-AUTH-AC03・AC04）: 修正前は取消が rejected/identityMissing で警報が active のまま残った。
  it("P3-AUTH-T03 regression / AC03,AC04: a codeless land cancel after land A and marine B binds to the land identity", () => {
    const t = (seconds: number) => `2026-01-01T10:00:0${seconds}+09:00`;
    const feed = (state: VolcanoUnitState, material: DecodedMaterial) => receive(state, material, clock(at(material.reportDateTimeRaw)));
    const both = feed(feed(emptyState(), landA(t(0))).state, marineB(t(1))).state;
    for (const [label, state] of [["direct", both], ["restored", restarted(both, at(t(1)))]] as const) {
      const cancel = feed(state, codeless(t(2), "A"));
      expect([shape(cancel), levels(cancel)], label).toEqual([[["normal/volcano:alert/306", "changed", "semantic"]], ["desktop:cancel", "sound:cancel"]]);
      expect(alertOf(cancel.state, "306"), label).toMatchObject({ effective: "active", landEventId: "A", marineEventId: "B",
        marineSource: { reportDateTimeRaw: t(1) } });
      // 取消の後に届く marine B より古い VFSV は stale。
      expect(shape(feed(cancel.state, marineB(t(0)))), label).toEqual([["normal/volcano:alert/306", "unchanged", "stale"]]);
    }
    // 逆の順: marine B → land A → 火山コードの無い VFSV の取消（EventID B）も結び付く。
    const reverse = feed(feed(emptyState(), marineB(t(0))).state, landA(t(1))).state;
    expect(shape(feed(reverse, codeless(t(2), "B", "VFSV50")))[0].slice(0, 2)).toEqual(["normal/volcano:alert/306", "changed"]);
  });

  // contractBoundary（P3-AUTH-AC06）: identity の decode の拒否。identity の鍵の無い警報（移行 A1 の旧保存の形）も invalid（旧保存は版で
  // 捨てる、P3-VM-AC08・AC09(6)）。
  it("P3-AUTH-T05 contractBoundary / AC06: alerts without identity keys and malformed identities are invalid", () => {
    const iso13 = (minute: string) => `2020-05-22T13:${minute}:00+09:00`;
    const feed = (state: VolcanoUnitState, material: DecodedMaterial) => receive(state, material, clock(at(material.reportDateTimeRaw)));
    // 315 は land だけ、506 は marine だけ、306 は land L306 の後に marine M306（記録の eventId は M306）。
    let state = feed(emptyState(), decodeFixture(F.a315)).state;
    state = feed(state, decodeFixture(F.marine, retime(iso13("00")))).state;
    state = feed(feed(state, landA(iso13("03"), "L306")).state, marineB(iso13("04"), "M306")).state;
    const payload = JSON.parse(JSON.stringify(volcanoUnitCodec.encode(state))) as { alerts: Record<string, unknown>[] };
    const legacy = { ...payload, alerts: payload.alerts.map(({ landEventId: _land, marineEventId: _marine, ...rest }) => rest) };
    // 分かっている identity どうしの違いは、記録の eventId が反対側の書き手のものでも食い違い。
    const known = feed(feed(emptyState(), landA(iso13("10"), "A")).state, marineB(iso13("11"), "B")).state;
    expect(shape(feed(known, landA(iso13("10"), "B"))).map(([, ...rest]) => rest)).toEqual([["unchanged", "stale"]]);
    const [first, second] = payload.alerts;
    const { marineEventId: _drop, ...oneKey } = first;
    const invalid: [string, unknown][] = [
      ["identity without its source", { ...payload, alerts: [{ ...second, landEventId: "X" }] }],
      ["EventID with a slash", { ...payload, alerts: [{ ...first, landEventId: "a/b" }] }],
      ["EventID over 64", { ...payload, alerts: [{ ...first, landEventId: "a".repeat(65) }] }],
      ["one key only", { ...payload, alerts: [oneKey] }],
      ["keyed and legacy alerts mixed", { ...payload, alerts: [first, legacy.alerts[1]] }],
      ["no identity keys", legacy],
    ];
    for (const [name, candidate] of invalid) expect(volcanoUnitCodec.decode(candidate as JsonValue).kind, name).toBe("invalid");
  });

  // regression（監査 F05・F16）: 満杯の噴火 128 に到着の時点で期限を過ぎた別の EventID を受けても有効な記録を退去しない。記録の期限まで
  // 過ぎた報（3 日）も、active の期限だけを過ぎた報（36 時間）も足さず、空きがあれば後者は expired の記録になる（P3-FINAL-AC01・AC02）。
  it("P3-FINAL-T03 regression / F05・F16: an expired eruption newcomer evicts nothing and is reported by its final record", () => {
    const t = at("2026-01-01T10:00:00+09:00");
    const report = (id: number, time: number) => decodeFixture(F.o1, (xml) => retime(iso(time))(replaceTag("EventID", String(id).padStart(14, "0"))(xml)));
    let state = emptyState();
    for (let id = 1; id <= 128; id++) state = receive(state, report(id, t), clock(t)).state;
    for (const late of [3 * DAY, 36 * 3_600_000]) {
      const step = receive(state, report(129, t - late), clock(t));
      expect([step.state.eruptions, step.state.persistence]).toEqual([state.eruptions, state.persistence]);
      expect(step.decisions).toEqual([expect.objectContaining({ decision: "changed", change: "revisionOnly", currentEstablished: null })]);
      expect([step.outcomes, step.intents, step.displayChanges, step.diagnostics]).toEqual([[{ kind: "accepted", change: "revisionOnly", subjects: [] }], [], [], []]);
    }
    const roomy = receive(emptyState(), report(129, t - 36 * 3_600_000), clock(t));
    expect([effective(roomy.state.eruptions[0]), roomy.outcomes.map((item) => item.subjects.map((subject) => subject.transition))]).toEqual(["expired", [["expired"]]]);
    expect(roomy.decisions).toEqual([expect.objectContaining({ change: "revisionOnly", currentEstablished: expect.objectContaining({ family: "VFVO52" }) })]);
    // 記録の無い火山への期限を過ぎた VFVO51 の解除 entry は足さず、警報の配列も保存世代も変えない（AC01(5)、品質レビュー P2-2）。
    const entries = send(emptyState(), F.b350, (xml) => retime(iso(t - 31 * DAY))(xml).replaceAll("<Code>12</Code>", "<Code>11</Code>")
      .replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>"), t);
    expect([entries.state.alerts, entries.state.persistence]).toEqual([[], emptyState().persistence]);
  });

  // regression（監査 F06）: 報の時刻が 32 日前の有効な警報の後に 31 日前の取消が届くと、記録は同じ reduce で回収され新しい通知は無いが、
  // 前の active を述べる pending は撤回する（P3-FINAL-AC04）。
  it("P3-FINAL-T04 regression / F06: an expired cancel withdraws the pending of the active it ends", () => {
    const now = at("2026-01-01T10:00:00+09:00");
    const first = send(emptyState(), "45_01_01_200522_VFVO50", retime(iso(now - 32 * DAY)), now);
    expect(pending(first.state).map((item) => item.channel)).toEqual(["desktop", "sound"]);
    const second = send(first.state, "synthetic_VFVO50_cancel", retime(iso(now - 31 * DAY)), now + 1_000);
    expect([second.state.alerts, pending(second.state), second.intents]).toEqual([[], [], []]);
    expect(second.outcomes).toEqual([{ kind: "accepted", change: "semantic", subjects: [] }]);
    expect(second.decisions).toEqual([expect.objectContaining({ decision: "changed", change: "semantic", currentEstablished: null })]);
    // VFVO51 の解除 entry が期限を過ぎて前の active を置き換えるときも撤回する（品質レビュー P2-1）。
    const entry = send(first.state, F.b350, (xml) => retime(iso(now - 31 * DAY))(xml).replaceAll(">350<", ">306<")
      .replaceAll("<Code>12</Code>", "<Code>11</Code>").replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>"), now + 1_000);
    expect([entry.state.alerts, pending(entry.state)]).toEqual([[], []]);
    // 期限の有る active（噴火）は境界の窓だけ: validUntil の 60 秒前に受けた噴火の desktop が残るうちに、期限を過ぎた新しい続報が届く。
    const eruption = send(emptyState(), F.o1, retime(iso(now - DAY + 60_000)), now);
    const late = send(eruption.state, F.o1, retime(iso(now - DAY + 90_000)), now + 150_000);
    expect([pending(eruption.state).length, pending(late.state), late.intents]).toEqual([2, [], []]);
  });
});

// I-U-V.capacityMeasurement の同時最大状態: 三 slice 各 128 件に、pending と終端記録を byte の上限まで詰める。
// 実例の最大は 45_03_01 相当の警報・synthetic_phase5c_plume の噴火・66_01_02 の降灰、上界（I-U-V.capacityReserve）は上限の長さの記録。
function budgetState(bounded: boolean): VolcanoUnitState {
  const reported = at("2020-05-22T15:00:00+09:00");
  const wide = (length: number) => "\u0001".repeat(length);
  const ref = (subject: string, family: string, operation: Operation, time = reported) => ({ inputId: bounded ? "i".repeat(64) : "i".repeat(36),
    origin: "live" as const, operation, family, subject, reportDateTimeRaw: bounded ? "2020-05-22T15:00:00.00000000000000+09:00" : iso(time),
    controlDateTimeRaw: bounded ? "2020-05-22T15:00:00.00000000000000+09:00" : iso(time),
    serialRaw: bounded ? "1234567890" : "1", infoTypeRaw: "発表" });
  const alertSeed = alertOf(send(emptyState(), F.a350, (xml) => xml.replaceAll("<Code>11</Code>", "<Code>13</Code>").replace(/<VolcanoPrevention>[\s\S]*?<\/VolcanoPrevention>/, "")).state, "350")!;
  const eruptionSeed = send(emptyState(), F.plume).state.eruptions[0], ashfallSeed = send(emptyState(), F.rapid).state.ashfalls[0];
  if (alertSeed.effective !== "active" || eruptionSeed.effective !== "active" || ashfallSeed.effective !== "active") throw new Error("inactive seed");
  const real = { alert: alertSeed, eruption: eruptionSeed, ashfall: ashfallSeed };
  const operation = (index: number): Operation => bounded ? "training" : (["normal", "training", "test"] as const)[index % 3];
  const code = (index: number) => bounded ? `${"9".repeat(12)}${String(index).padStart(4, "0")}` : `V${index}`;
  const eventId = (index: number) => bounded ? `${"E".repeat(60)}${String(index).padStart(4, "0")}` : `E${index}`;
  const value = (raw: string) => ({ kind: "text" as const, value: wide(32), raw });
  const alerts = Array.from({ length: 128 }, (_, index): VolcanoAlert => {
    const subject = `${operation(index)}/volcano:alert/${code(index)}`;
    const base = { ...real.alert, subject, operation: operation(index), volcanoCode: code(index), eventId: eventId(index),
      source: ref(subject, bounded ? "VFVO51" : "VFVO50", operation(index)), marineSource: bounded ? ref(subject, "VFSV50", operation(index)) : null,
      retainUntil: reported + 30 * DAY };
    if (!bounded) return base;
    const groups = (count: number, codes: number) => Array.from({ length: count }, (_, at) => ({ kindName: wide(32),
      codes: Array.from({ length: at === 0 ? codes : 0 }, (_, item) => `${"8".repeat(12)}${String(item).padStart(4, "0")}`) }));
    // P3-NL-AC15 (2): 上界は陸上・海上の系列の最長の通知の印も持つ。
    return { ...base, bodyDateTime: "2020-05-22T15:00:00.00000000000000+09:00", notice: LONGEST_UNTOLD, marineNotice: LONGEST_NOTICE, volcanoName: wide(32), kind: { code: "12345678", name: wide(32), condition: wide(8) },
      lastKind: { code: "12345678", name: wide(32) },
      landKind: { code: "12345678", name: wide(32), condition: wide(8) }, marineKind: { code: "12345678", name: wide(32), condition: wide(8) },
      level: null, headline: wide(256), municipalities: groups(8, 128), marineAreas: groups(4, 32), coordinate: "+".repeat(40), truncated: false };
  });
  const eruptions = Array.from({ length: 128 }, (_, index): VolcanoEruption => {
    const subject = `${operation(index)}/volcano:eruption/${eventId(index)}`;
    const base = { ...real.eruption, subject, operation: operation(index), eventId: eventId(index), volcanoCode: code(index),
      source: ref(subject, "VFVO56", operation(index)), retainUntil: reported + 2 * DAY, validUntil: reported + DAY, flash: true };
    return bounded ? { ...base, notice: LONGEST_UNTOLD, volcanoName: wide(32), phenomenon: { code: "12345678", name: wide(16) }, eventDateTimeRaw: "+".repeat(40),
      craterName: wide(32), plumeAboveCrater: value(wide(32)), plumeAboveSeaLevel: value(wide(32)), plumeDirection: wide(16), headline: wide(256),
      plumeAboveCraterCondition: wide(16), plumeAboveSeaLevelCondition: wide(16), eventDateTimeDubious: wide(8),
      municipalities: Array.from({ length: 128 }, (_, item) => `${"7".repeat(12)}${String(item).padStart(4, "0")}`) } : base;
  });
  // 実例の降灰は元報の時刻のまま（予報の期間を元報の時刻から確かめる）。上界は表に無い 8 byte の区分で 8 group を満たす。
  const ashAt = bounded ? reported : Date.parse(real.ashfall.source.reportDateTimeRaw);
  const ashfalls = Array.from({ length: 128 }, (_, index) => {
    const subject = `${operation(index)}/volcano:ashfall/${code(index)}`;
    const base = { ...real.ashfall, subject, operation: operation(index), volcanoCode: code(index), eventId: eventId(index),
      source: ref(subject, "VFVO55", operation(index), ashAt), retainUntil: ashAt + 7 * DAY, variant: "VFVO55" as const };
    return bounded ? { ...base, notice: LONGEST_NOTICE, volcanoName: wide(32), headline: wide(256), forecastStartsAt: reported, forecastEndsAt: reported + 3_600_000,
      groups: Array.from({ length: 8 }, (_, group) => ({ hazardClass: "unknown" as const, ashCode: `7${String(group).padStart(7, "0")}`, ashName: wide(32),
        areaCount: 2_048, omittedAreaCount: 2_045, topAreas: Array.from({ length: 3 }, (_, area) => ({ code: `${"6".repeat(12)}${group}${area}00`,
          name: wide(32), firstForecastEndAt: reported + 3_600_000 })) })), omittedGroupCount: 2_040 } : base;
  });
  return { ...emptyState(), alerts, eruptions, ashfalls, intents: fillIntents(send(emptyState(), F.a306).intents[0]) };
}
// pending（実 byte＋配送予約で 131,072 まで、128 件）を seed の複製で詰める（終端記録は P3-NL-AC05 で無くなった）。
// exact は先頭の pending の body を ASCII で伸ばし、予算をちょうど使い切る（AC07 の decoder の最大）。
function fillIntents(seed: VolcanoIntent, exact = false): VolcanoIntent[] {
  const reported = at("2020-05-22T15:00:00+09:00");
  const sized = (index: number, disposition: VolcanoIntent["disposition"]): VolcanoIntent => ({ ...seed, id: `${seed.id}:${index}`,
    disposition, createdAt: reported, expiresAt: reported + 180_000 });
  const bytes = (item: VolcanoIntent) => Buffer.byteLength(JSON.stringify(item));
  const pendingIntents: VolcanoIntent[] = [];
  for (let size = 2, index = 0; pendingIntents.length < 128; index++) {
    const item = sized(index, "pending"), width = bytes(item) + (pendingIntents.length === 0 ? 0 : 1)
      + deliveryGrowth(item);
    if (size + width > 131_072) break;
    pendingIntents.push(item);
    size += width;
  }
  if (exact) {
    const pad = (item: VolcanoIntent, length: number): VolcanoIntent => ({ ...item, payload: { ...item.payload, body: item.payload.body + "x".repeat(length) } });
    const pendingSize = Buffer.byteLength(JSON.stringify(pendingIntents)) + pendingIntents.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    pendingIntents[0] = pad(pendingIntents[0], 131_072 - pendingSize);
  }
  return pendingIntents;
}

// P3-CODEC-AC01 の F08 構成: budgetState(true) の上限の記録で、先頭 escaped 件の記録の地域コードをバックスラッシュ 16 字（JSON で 32 byte）にする。
// intent の seed と報の inputId は fixture 名（実行順で inputId の桁が変わらない）。sparse は先頭の警報を seed の疎な active の記録に戻す。
// 噴火の seed は budgetState の synthetic_phase5c_plume（契約 AC01 は 43_01_01_200522_VFVO52）。上限の値で上書きしないのは flash・truncated
// だけ。seed の family は VFVO56 なので flash は true（P4-VCS-AC03 (2)）で、F08 の観測値より噴火の記録 1 件につき 1 byte 短い。
// max は AC07 の decoder の最大: asciiCode の項目をバックスラッシュ・引用符で、bounded の項目を U+0001 で、ReportRef.inputId を ASCII で
// （読み戻しの上限、P3-VM-AC08）上限まで埋め、pending と終端記録を予算ちょうどまで詰める（origin・数値・ReportDateTime は AC01 のまま）。
const F08_AT = "2020-05-22T15:00:01+09:00";
function f08State(escaped: number, sparse: boolean, max = false): VolcanoUnitState {
  const bound = max ? decoderMax(budgetState(true)) : budgetState(true);
  const slash = "\\".repeat(16);
  const groups = (values: readonly VolcanoAreaGroup[]) => values.map((group) => ({ ...group, codes: group.codes.map(() => slash) }));
  const alerts = bound.alerts.map((item, index): VolcanoAlert => item.effective !== "active" || index >= escaped ? item
    : { ...item, municipalities: groups(item.municipalities), marineAreas: groups(item.marineAreas) });
  const eruptions = bound.eruptions.map((item, index): VolcanoEruption => item.effective !== "active" || index >= escaped ? item
    : { ...item, municipalities: item.municipalities.map(() => slash) });
  const ashfalls = bound.ashfalls.map((item, index) => item.effective !== "active" || index >= escaped ? item
    : { ...item, groups: item.groups.map((group) => ({ ...group, topAreas: group.topAreas.map((area) => ({ ...area, code: slash })) })) });
  if (sparse) {
    const seed = alertOf(send(emptyState(), F.a350, (xml) => xml.replaceAll("<Code>11</Code>", "<Code>13</Code>").replace(/<VolcanoPrevention>[\s\S]*?<\/VolcanoPrevention>/, "")).state, "350")!;
    const [first] = alerts;
    alerts[0] = { ...seed, subject: first.subject, operation: first.operation, volcanoCode: first.volcanoCode, eventId: first.eventId,
      source: first.source, retainUntil: first.retainUntil, marineSource: null };
  }
  const intent = send(emptyState(), F.a306).intents[0];
  return { ...bound, alerts, eruptions, ashfalls,
    intents: fillIntents({ ...intent, source: { ...intent.source, inputId: max ? "i".repeat(64) : F.a306 } }, max) };
}
// P3-VM-AC08: ReportRef の Control/DateTime（40 文字）と、active の記録の系列ごとの未確認の印（decoder の許す最長の ReportRef）を足す。
function decoderMax(state: VolcanoUnitState): VolcanoUnitState {
  const code = "\\".repeat(8), text = "\\".repeat(40), id = "i".repeat(64), time40 = "2020-05-22T15:00:00.00000000000000+09:00";
  const ref = <T extends { inputId: string }>(value: T): T => ({ ...value, inputId: id, controlDateTimeRaw: time40 });
  const mark = (source: ReportRef) => ({ ...ref(source), reportDateTimeRaw: time40, serialRaw: "1234567890", infoTypeRaw: "取消" });
  // family ごとの identity は組の版がある側だけ EventID の上限 64 字（P3-AUTH-AC06(3)）。
  const eventId = "E".repeat(64);
  const alerts = state.alerts.map((value): VolcanoAlert => {
    const item = { ...value, landEventId: value.source && eventId, marineEventId: value.marineSource && eventId };
    return item.effective !== "active" ? item : { ...item, source: item.source && ref(item.source),
      marineSource: item.marineSource && ref(item.marineSource), kind: { ...item.kind, code }, lastKind: item.lastKind && { ...item.lastKind, code },
      landKind: item.landKind && { ...item.landKind, code }, marineKind: item.marineKind && { ...item.marineKind, code }, coordinate: text,
      ...item.source == null ? {} : { unconfirmed: mark(item.source) }, ...item.marineSource == null ? {} : { marineUnconfirmed: mark(item.marineSource) } };
  });
  const eruptions = state.eruptions.map((item): VolcanoEruption => item.effective !== "active" ? item : { ...item, source: ref(item.source),
    phenomenon: { ...item.phenomenon, code }, eventDateTimeRaw: text, unconfirmed: mark(item.source) });
  const ashfalls = state.ashfalls.map((item) => item.effective !== "active" ? item : { ...item, source: ref(item.source),
    groups: item.groups.map((group) => ({ ...group, ashCode: code })), unconfirmed: mark(item.source) });
  return { ...state, alerts, eruptions, ashfalls };
}
// AC01 の VFVO50 1 報: 45_01_01 を先頭の警報（火山コード・EventID）の訓練の報にし、Headline「山」256 字と市町村 128 件で上限まで埋める。
function f08Report(): DecodedMaterial {
  const code = `${"9".repeat(12)}0000`, eventId = `${"E".repeat(60)}0000`;
  const areas = Array.from({ length: 128 }, (_, index) => `<Area><Name>${"山".repeat(32)}</Name><Code>${"\\".repeat(12)}${String(index).padStart(4, "0")}</Code></Area>`).join("");
  return decodeFixture(F.a306, (xml) => status("訓練")(retime(F08_AT)(replaceTag("EventID", eventId)(xml)))
    .replaceAll("<Code>306</Code>", `<Code>${code}</Code>`)
    .replace(/<Headline>\s*<Text>[\s\S]*?<\/Text>/, `<Headline><Text>${"山".repeat(256)}</Text>`)
    .replace(/(<VolcanoInfo type="噴火警報・予報（対象市町村等）">[\s\S]*?<Areas[^>]*>)[\s\S]*?(<\/Areas>)/, `$1${areas}$2`), F.a306);
}

// 実 byte が 131,072 ちょうどで、予約を足すと超える pending（受理と同じ式）。
function reserveOver(intent: Record<string, unknown>): Record<string, unknown>[] {
  const make = (index: number, pad: number) => ({ ...intent, id: `fit-${index}`, disposition: "pending",
    payload: { ...(intent.payload as Record<string, unknown>), body: "x".repeat(1 + pad) } });
  const items = Array.from({ length: 64 }, (_, index) => make(index, 0));
  items[0] = make(0, 131_072 - Buffer.byteLength(JSON.stringify(items)));
  if (Buffer.byteLength(JSON.stringify(items)) !== 131_072) throw new Error("pending is not 131,072 bytes");
  return items;
}
// P3-NL-AC08 (1)(4)・AC15 (4): started の pending は復元で外れ、failed・null の pending は欄ごと戻る。
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-V restores failed and null pending with their fields and drops a started one", () => {
  const issued = send(emptyState(), F.a306);
  expect(issued.intents.length).toBeGreaterThanOrEqual(2);
  expectRestoreStarted({ intents: [issued.intents[0], issued.intents[1]], make: (intents) => ({ ...issued.state, intents }),
    restore: (state, at) => reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(state), clock: at }),
    markOf: (state, subject) => state.alerts.find((item) => item.subject === subject)?.notice });
});

// P3-RECOVERY-001 発注 4a: 取り直しで拾った引上げ（H27、P3-REC-AC10・P3-REC-D-N2-RAISE=A）と、payload の 2 欄の codec（P3-REC-AC12）。
describe("P3-REC-T15 acceptance (U-V): the recovered raise of the alert level", () => {
  it("a level raised over the open state is one info per channel with the pair; the same level or an ashfall gives nothing", () => {
    const now = clock(at("2020-05-22T13:05:00+09:00")), empty = emptyState();
    const raised = receive(empty, decodeXml(fixtureXml(F.a306), "VFVO50", "rec-a306", "recovery"), now).state;
    const noticed = recoveryNotices(empty, raised, now);
    expect(noticed.intents.map((item) => [item.channel, item.payload.level, item.payload.recovered, item.payload.reportDateTime, item.payload.body]))
      .toEqual(["desktop", "sound"].map((channel) => [channel, "info", true, "2020-05-22T13:03:00+09:00", "浅間山 / Lv3 / レベル３（入山規制）"]));
    expect(roundTrip(noticed)).toMatchObject({ kind: "restored", state: { intents: noticed.intents } });
    expect([recoveryNotices(raised, raised, now), recoveryNotices(empty, noticed, now)]).toEqual([raised, noticed]);
    // 降灰（VFVO54・55）はカードだけ（音を作らない）。
    const ashfall = receive(empty, decodeXml(fixtureXml(F.rapid), "VFVO54", "rec-rapid", "recovery"), clock(at("2021-05-14T10:00:00+09:00"))).state;
    expect([ashfall.ashfalls.length, recoveryNotices(empty, ashfall, clock(at("2021-05-14T10:00:00+09:00")))]).toEqual([1, ashfall]);
  });
  // K14（P3-UM-AC19）の交差: 相手が 2 件以上の取消は live なら両方に印を置くが、取り直しでは印を置かずに noChange（owner が held にする、P3-REC-AC12）。
  // 相手が 0 件の取消（EventID が 3 桁の降灰は覚えるので除く、P4-VREC-AC08）は手元に効く記録が無いだけなので stale（noChange にすると owner が held と読み、30 日の窓を出るまで U-V が確認されない。4a の契約適合レビュー r0 の P2）。
  it("a recovered cancel matching two ashfall forecasts leaves both untouched and returns noChange; with no match it is stale; neither warns", () => {
    const ashAt = clock(at("2021-05-14T12:51:00+09:00")), cancelAt = clock(at("2021-05-14T12:52:00+09:00"));
    const one = receive(emptyState(), decodeXml(fixtureXml(F.detail), "VFVO55"), ashAt).state;
    const two = receive(one, decodeXml(fixtureXml(F.detail).replaceAll("<Code>506</Code>", "<Code>999</Code>"), "VFVO55"), ashAt).state;
    const cancel = fixtureXml("synthetic_VFVO55_cancel");
    expect(receive(two, decodeXml(cancel, "VFVO55"), cancelAt).state.ashfalls.every((item) => item.unconfirmed != null)).toBe(true);
    const recovered = receive(two, decodeXml(cancel, "VFVO55", "rec-cancel", "recovery"), cancelAt);
    expect([recovered.state.ashfalls === two.ashfalls, recovered.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision), recovered.displayChanges, recovered.diagnostics]).toEqual([true, ["noChange"], [], []]);
    const unknown = replaceTag("EventID", "506_1")(cancel);
    const none = receive(emptyState(), decodeXml(unknown, "VFVO55", "rec-none", "recovery"), cancelAt);
    expect([none.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision), none.diagnostics]).toEqual([["stale"], []]);
    expect(receive(emptyState(), decodeXml(unknown, "VFVO55"), cancelAt).diagnostics.length).not.toBe(0);
  });
});

// 実不具合の再発防止（C16 発注 4a の品質レビュー r0 の P2 と同じ形）: 取り直しは intent を作らないが、live なら新しい intent が置き換える古い pending は外す。
describe("P3-REC-T19 regression (U-V): a recovered alert withdraws the pending it would replace", () => {
  it("the pending of the same subject and channel goes away and nothing new is made", () => {
    const state = send(emptyState(), F.a306).state, xml = sentLater(replaceTag("InfoType", "訂正")(fixtureXml(F.a306))), now = clock(at("2020-05-22T13:03:30+09:00"));
    const live = receive(state, decodeXml(xml, "VFVO50"), now), recovery = receive(state, decodeXml(xml, "VFVO50", "recovered", "recovery"), now);
    expect([state.intents.length, live.intents.length, recovery.state.intents, recovery.intents]).toEqual([2, 2, [], []]);
  });
});

// P3-VOLCANO-RAISE-001: H27 の段は kind と active な landKind の高い方（台帳 111）。VFSV は取り直しで適用されないので、起点は live で作り、候補だけ origin=recovery で当てる。
describe("P3-VOLCANO-RAISE-001: the H27 level reads kind and the active landKind", () => {
  const now = clock(at("2020-05-22T14:00:00+09:00"));
  const control = (value: string) => (xml: string) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${value}</DateTime>`);
  const coded = (code: string) => (xml: string) => xml.replaceAll("<Code>13</Code>", `<Code>${code}</Code>`);
  const condition = (value: string) => (xml: string) => xml.replaceAll("<Condition>継続</Condition>", `<Condition>${value}</Condition>`);
  const sea = (state: VolcanoUnitState) => send(state, F.marine, (xml) => control("2020-05-22T04:10:00Z")(retime("2020-05-22T13:10:00+09:00")(xml))
    .replaceAll("<Code>506</Code>", "<Code>306</Code>")).state;
  const recovered = (state: VolcanoUnitState, transform: (xml: string) => string) =>
    receive(state, decodeXml(transform(retime("2020-05-22T13:30:00+09:00")(fixtureXml(F.continuation))), "VFVO50", "rec-land", "recovery"), now).state;
  const raised = (open: VolcanoUnitState, candidate: VolcanoUnitState) => recoveryNotices(open, candidate, now).intents
    .filter((item) => item.payload.recovered === true).map((item) => [item.channel, item.payload.level, item.payload.body]);
  const twice = (body: string) => ["desktop", "sound"].map((channel) => [channel, "info", body]);

  it("P3-VR-T01 regression / AC01: a continuation after the sea report over Lv5 or Code 25 is no raise", () => {
    for (const code of ["25", "15"]) {
      const open = sea(send(emptyState(), F.a306, coded(code)).state);
      expect(alertOf(open, "306")).toMatchObject({ kind: { code: "36" }, landKind: { code } });
      const candidate = recovered(open, coded(code));
      expect(alertOf(candidate, "306")).toMatchObject({ kind: { code } });
      expect(recoveryNotices(open, candidate, now)).toBe(candidate);
    }
  });

  it("P3-VR-T02 acceptance / AC02: real raises still sound, with kind 36 on top and over a released landKind", () => {
    const open = sea(send(emptyState(), F.a306).state);
    expect(raised(open, recovered(open, (xml) => condition("引上げ")(coded("15")(xml))))).toEqual(twice("浅間山 / Lv5 / レベル３（入山規制）"));
    // VFSV より Control/DateTime が古い VFVO50 は kind を替えず landKind だけを上げる。本文は段を決めた landKind を読む（P3-VR-D-BODY=A）。
    const under = recovered(open, (xml) => control("2020-05-22T04:05:00Z")(condition("引上げ")(coded("15")(xml))));
    expect(alertOf(under, "306")).toMatchObject({ kind: { code: "36" }, landKind: { code: "15" } });
    expect(raised(open, under)).toEqual(twice("浅間山 / Lv5 / レベル３（入山規制）"));
    // 解除の landKind は読まない（読むと起点が 3 になり、この引上げが消える）。
    const released = sea(send(emptyState(), F.a306, (xml) => xml.replaceAll("<Condition>引上げ</Condition>", "<Condition>解除</Condition>")).state);
    expect(alertOf(released, "306")).toMatchObject({ effective: "active", kind: { code: "36" }, landKind: { code: "13", condition: "解除" } });
    expect(raised(released, recovered(released, condition("引上げ")))).toEqual(twice("浅間山 / Lv3 / レベル３（入山規制）"));
  });
});

// P3-UNIT-V-002: VFVO51 の entry が警報を終えたときの pending の撤回と、VFVO50 の陸の部分だけの取消（F1 の再裁定 B）。
describe("P3-UNIT-V-002: withdrawal on a lowered entry and the land-only cancel", () => {
  const t = (seconds: number) => `2026-01-01T10:00:0${seconds}+09:00`;
  const feed = (state: VolcanoUnitState, material: DecodedMaterial) => receive(state, material, clock(at(material.reportDateTimeRaw)));
  const landA = () => decodeFixture(F.a306, (xml) => replaceTag("EventID", "A")(retime(t(0))(xml)));
  const marineB = () => decodeFixture(F.marine, (xml) => replaceTag("EventID", "B")(retime(t(1))(xml)).replaceAll("<Code>506</Code>", "<Code>306</Code>"));
  const codeless = (iso: string, eventId: string, headType = "VFVO50") =>
    decodeXml(followHead(fixtureXml(F.alertCancel), replaceTag("EventID", eventId)(retime(iso)(fixtureXml(F.alertCancel)))), headType);
  const restarted = (state: VolcanoUnitState, now: number) => {
    const decoded = roundTrip(state);
    if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
    return reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(decoded.state), clock: clock(now) }).state;
  };
  const queued = (state: VolcanoUnitState) => pending(state).map((item) => `${item.source.family}:${item.channel}:${item.payload.level}`);
  const landCancelled = () => feed(feed(feed(emptyState(), landA()).state, marineB()).state, codeless(t(2), "A"));

  // 実不具合の再発防止（K3 の契約適合レビュー P3-2、P3-UV2-AC01）: 引下げの後に前の引上げの warning が配送されない。
  it("P3-UV2-T01 regression / AC01: a VFVO51 entry that ends the active alert withdraws its pending", () => {
    const raised = send(emptyState(), F.a306, undefined, at("2020-05-22T13:55:30+09:00"));
    expect(queued(raised.state)).toEqual(["VFVO50:desktop:warning", "VFVO50:sound:warning"]);
    // P3-FINAL-T04 と同じ変換（Q-UV2-T01-REWRITE）を報の時刻 13:56:00 のまま当てる。
    const lowered = send(raised.state, F.b350, (xml) => xml.replaceAll(">350<", ">306<").replaceAll("<Code>12</Code>", "<Code>11</Code>")
      .replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>"));
    expect([effective(alertOf(lowered.state, "306")), queued(lowered.state)]).toEqual(["ended", ["VFVO51:desktop:info", "VFVO51:sound:info"]]);
  });

  // 受入条件（P3-UV2-AC02、D-LAND-FACTS=A・D-WITHDRAW-SIDE=A）。
  it("P3-UV2-T02 acceptance / AC02: a land cancel keeps the marine-supported alert and only the marine pending", () => {
    const both = feed(feed(emptyState(), landA()).state, marineB()).state;
    expect(queued(both)).toEqual(["VFSV50:desktop:warning", "VFSV50:sound:warning"]);
    for (const [label, state] of [["direct", both], ["restored", restarted(both, at(t(1)))]] as const) {
      const cancel = feed(state, codeless(t(2), "A"));
      expect(alertOf(cancel.state, "306"), label).toMatchObject({ effective: "active", kind: { code: "36" }, level: null, landKind: null,
        marineKind: { code: "36" }, headline: null, municipalities: [], marineAreas: [{ codes: ["5200"] }], lastKind: null,
        source: { infoTypeRaw: "取消" }, landEventId: "A", marineEventId: "B" });
      expect(queued(cancel.state), label).toEqual(["VFSV50:desktop:warning", "VFSV50:sound:warning", "VFVO50:desktop:cancel", "VFVO50:sound:cancel"]);
      // 取消の後に復元を挟んでも、続く EventID B の VFSV の取消は陸の区分が無いので ended。
      for (const after of [cancel.state, restarted(cancel.state, at(t(2)))])
        expect(effective(alertOf(feed(after, codeless(t(3), "B", "VFSV50")).state, "306")), label).toBe("ended");
    }
    // source の無い記録（46_01_01 だけ）への火山コードのある VFVO50 の取消も、海上が支えるので active のまま source が進む。
    const sea = send(emptyState(), F.marine).state;
    const landCancel = send(sea, F.a306, (xml) => replaceTag("InfoType", "取消")(retime("2017-01-03T12:10:00+09:00")(xml)).replaceAll("<Code>306</Code>", "<Code>506</Code>"));
    expect(alertOf(landCancel.state, "506")).toMatchObject({ effective: "active", kind: { code: "36" }, source: { reportDateTimeRaw: "2017-01-03T12:10:00+09:00" } });
    expect(levels(landCancel)).toEqual(["desktop:cancel", "sound:cancel"]);
  });

  // 契約境界（P3-UV2-AC03）: marineKind の decode と保存の往復。
  it("P3-UV2-T03 contractBoundary / AC03: marineKind decodes only with its source and within the kind bounds", () => {
    const state = landCancelled().state;
    const decoded = roundTrip(state);
    expect(decoded.kind === "restored" ? volcanoUnitCodec.encode(decoded.state) : decoded).toEqual(volcanoUnitCodec.encode(state));
    const payload = JSON.parse(JSON.stringify(volcanoUnitCodec.encode(state))) as { alerts: Record<string, unknown>[] };
    // 海上の側を外した記録（印と identity も外す。source の取消の版が新しいので retainUntil は変わらない）。
    const landOnly: Record<string, unknown> = { ...payload.alerts[0], marineSource: null, marineEventId: null };
    for (const key of ["marineNotice", "marineUnconfirmed", "marineUnreadable"]) delete landOnly[key];
    const decode = (alert: Record<string, unknown>) => volcanoUnitCodec.decode({ ...payload, alerts: [alert] } as unknown as JsonValue).kind;
    const kind = (code: string) => ({ code, name: "x", condition: null });
    expect([decode({ ...landOnly, marineKind: null }), decode({ ...landOnly, marineKind: kind("36") }),
      decode({ ...payload.alerts[0], marineKind: kind("12345678") }), decode({ ...payload.alerts[0], marineKind: kind("123456789") })])
      .toEqual(["restored", "invalid", "restored", "invalid"]);
  });
});

// P3-VOLCANO-LIFT-001: 片側だけの解除・引下げでも、もう一方の側の区分が支えるなら警報を active のまま残す（作者裁定 P3-VL-D-KEEP=A）。
describe("P3-VOLCANO-LIFT-001: a one-side release keeps the alert the other side supports", () => {
  // 火山の新旧は Control/DateTime だけで比べるので、ReportDateTime と Control/DateTime の両方を表の時刻にする（Q-VL-TESTS）。
  const timed = (iso: string, edit: (xml: string) => string = (xml) => xml) => (xml: string) =>
    retime(iso)(edit(xml)).replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${new Date(at(iso)).toISOString().replace(".000Z", "Z")}</DateTime>`);
  const coded = (code: string) => (xml: string) => xml.replaceAll("<Code>506</Code>", `<Code>${code}</Code>`);
  // 合成の VFSV の解除（実電文が無い）: 対象火山の Kind を LastKind の 35 と Condition 解除に、海上の Kind を LastKind の 33 に替える。
  const lifted = (code: string) => (xml: string) => coded(code)(xml)
    .replaceAll(/<Name>周辺海域警戒<\/Name>\s*<Code>36<\/Code>\s*<Condition>引上げ<\/Condition>/g,
      "<Name>活火山であることに留意（海底火山）</Name>\n<Code>35</Code>\n<Condition>解除</Condition>")
    .replaceAll("<Name>海上警報（噴火警報）</Name>", "<Name>海上予報（噴火予報）</Name>").replaceAll(/<Code>31<\/Code>/g, "<Code>33</Code>");
  const level2 = (xml: string) => xml.replaceAll("<Code>11</Code>", "<Code>12</Code>").replace("<Condition>引下げ</Condition>", "<Condition>引上げ</Condition>");
  const lowered = (xml: string) => xml.replaceAll(">350<", ">306<").replaceAll("<Code>12</Code>", "<Code>11</Code>")
    .replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>");
  const restarted = (state: VolcanoUnitState, now: number) => {
    const decoded = roundTrip(state);
    if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
    return reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(decoded.state), clock: clock(now) }).state;
  };
  const active = (state: VolcanoUnitState, code: string) => {
    const record = alertOf(state, code);
    if (record?.effective !== "active") throw new Error(`alert ${code} is not active`);
    return record;
  };
  const queued = (state: VolcanoUnitState) => pending(state).map((item) =>
    `${item.source.family}:${item.channel}:${item.payload.level}:${item.source.reportDateTimeRaw.slice(11, 19)}`);
  const notes = (step: VolcanoUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}:${item.transition}`);
  const present = (record: VolcanoAlert, keys: readonly string[]) => keys.filter((key) => key in record);
  // 草津白根山: VFVO50 のレベル 2 → VFSV の周辺海域警戒（T01・T04 の前半）。
  const kusatsu = () => send(send(emptyState(), F.a350, timed("2020-07-31T11:00:00+09:00", level2)).state, F.marine,
    timed("2020-07-31T11:00:01+09:00", coded("350")));

  it("P3-VL-T01 acceptance / AC01,AC04: a land release keeps the marine-supported alert, renotices and ends on the marine release", () => {
    const sea = kusatsu();
    const open = active(sea.state, "350");
    expect(open).toMatchObject({ kind: { code: "36" }, landKind: { code: "12" }, marineKind: { code: "36" } });
    const kept = { effective: "active", kind: { code: "36" }, level: null, landKind: { code: "11", condition: "引下げ" }, marineKind: { code: "36" },
      headline: null, municipalities: [], lastKind: null, marineAreas: open.marineAreas, volcanoName: open.volcanoName, coordinate: open.coordinate };
    for (const [label, state] of [["direct", sea.state], ["restored", restarted(sea.state, at("2020-07-31T11:00:01+09:00"))]] as const) {
      const low = send(state, F.a350, timed("2020-07-31T11:00:30+09:00")), record = active(low.state, "350");
      expect(record, label).toMatchObject({ ...kept, source: { family: "VFVO50", reportDateTimeRaw: "2020-07-31T11:00:30+09:00" } });
      expect(present(record, ["prevention", "unreadable"]), label).toEqual([]);
      expect([notes(low), queued(low.state)], label).toEqual([["desktop:normal:updated", "sound:normal:updated"],
        ["VFSV50:desktop:warning:11:00:01", "VFSV50:sound:warning:11:00:01", "VFVO50:desktop:normal:11:00:30", "VFVO50:sound:normal:11:00:30"]]);
      // 同じ内容の引下げを新しい版で受け直しても今と同じく鳴る（P3-VL-D-RENOTICE=A）。
      const again = send(low.state, F.a350, timed("2020-07-31T11:00:35+09:00"));
      expect([active(again.state, "350"), notes(again), queued(again.state)], label).toMatchObject([kept, ["desktop:normal:updated", "sound:normal:updated"],
        ["VFSV50:desktop:warning:11:00:01", "VFSV50:sound:warning:11:00:01", "VFVO50:desktop:normal:11:00:35", "VFVO50:sound:normal:11:00:35"]]);
      // 両側とも解除されれば ended（AC04 (1)）。
      const end = send(again.state, F.marine, timed("2020-07-31T11:00:40+09:00", lifted("350")));
      expect([effective(alertOf(end.state, "350")), notes(end), queued(end.state)], label).toEqual(["ended",
        ["desktop:normal:released", "sound:normal:released"], ["VFSV50:desktop:normal:11:00:40", "VFSV50:sound:normal:11:00:40"]]);
    }
  });

  it("P3-VL-T02 acceptance / AC02: a marine release keeps the land-supported alert and only the land pending", () => {
    const land = send(send(emptyState(), F.marine, timed("2020-05-22T13:02:00+09:00", coded("306"))).state, F.a306, timed("2020-05-22T13:03:00+09:00"));
    const open = active(land.state, "306");
    expect([open, queued(land.state)]).toMatchObject([{ kind: { code: "13" }, landKind: { code: "13" }, marineKind: { code: "36" } },
      ["VFVO50:desktop:warning:13:03:00", "VFVO50:sound:warning:13:03:00"]]);
    for (const [label, state] of [["direct", land.state], ["restored", restarted(land.state, at("2020-05-22T13:03:00+09:00"))]] as const) {
      const release = send(state, F.marine, timed("2020-05-22T13:03:30+09:00", lifted("306"))), record = active(release.state, "306");
      expect(record, label).toMatchObject({ kind: { code: "13" }, level: 3, landKind: { code: "13" }, marineKind: { code: "35", condition: "解除" },
        marineAreas: [], headline: open.headline, municipalities: open.municipalities });
      expect(present(record, ["marineUnreadable"]), label).toEqual([]);
      expect([notes(release), queued(release.state)], label).toEqual([["desktop:normal:updated", "sound:normal:updated"],
        ["VFVO50:desktop:warning:13:03:00", "VFVO50:sound:warning:13:03:00", "VFSV50:desktop:normal:13:03:30", "VFSV50:sound:normal:13:03:30"]]);
    }
  });

  it("P3-VL-T03 acceptance / AC03: a lowered VFVO51 entry keeps the marine-supported alert, drops the land mark and withdraws only the land pending", () => {
    // 列 1（海上より新しい引下げ）: 13:03 の VFVO50 は火山名が読めず陸の印を持つ。
    const marked = send(send(emptyState(), F.marine, timed("2020-05-22T13:02:00+09:00", coded("306"))).state, F.a306, timed("2020-05-22T13:03:00+09:00",
      (xml) => xml.replace(/(<VolcanoInfo type="噴火警報・予報（対象火山）">[\s\S]*?)<Name>浅間山<\/Name>/, "$1<Name><x/>浅間山</Name>")));
    expect(active(marked.state, "306")).toMatchObject({ kind: { code: "13" }, unreadable: { parts: [{ site: "name" }] } });
    for (const [label, state] of [["direct", marked.state], ["restored", restarted(marked.state, at("2020-05-22T13:03:00+09:00"))]] as const) {
      const low = send(state, F.b350, timed("2020-05-22T13:03:30+09:00", lowered)), record = active(low.state, "306");
      expect(record, label).toMatchObject({ kind: { code: "36" }, level: null, landKind: { code: "11", condition: "引下げ" }, marineKind: { code: "36" },
        headline: null, municipalities: [], lastKind: null });
      expect([present(record, ["unreadable"]), queued(low.state)], label).toEqual([[], ["VFVO51:desktop:info:13:03:30", "VFVO51:sound:info:13:03:30"]]);
    }
    // 列 2（海上より古い引下げ、!takeKind）: 引下げの後に 13:03:00 のレベル 3 の warning を鳴らさない。
    const sea = send(emptyState(), F.marine, timed("2020-05-22T13:03:40+09:00", coded("306"))).state;
    const raised = send(sea, F.a306, timed("2020-05-22T13:03:00+09:00"), at("2020-05-22T13:03:45+09:00"));
    expect(queued(raised.state)).toEqual(["VFVO50:desktop:warning:13:03:00", "VFVO50:sound:warning:13:03:00"]);
    const late = send(raised.state, F.b350, timed("2020-05-22T13:03:30+09:00", lowered), at("2020-05-22T13:03:50+09:00"));
    expect([effective(alertOf(late.state, "306")), queued(late.state)]).toEqual(["active", ["VFVO51:desktop:info:13:03:30", "VFVO51:sound:info:13:03:30"]]);
  });

  it("P3-VL-T04 acceptance / AC06: once both sides are released the alert ends whichever release arrives late", () => {
    const ended = (step: VolcanoUnitStep) => {
      const restored = roundTrip(step.state);
      return [effective(alertOf(step.state, "350")), notes(step), restored.kind === "restored" ? effective(alertOf(restored.state, "350")) : restored.kind];
    };
    const final = ["ended", ["desktop:normal:released", "sound:normal:released"], "ended"];
    // 陸の引下げ（11:00:30）の後に、Control/DateTime が 11:00:20 の海上の解除が 11:00:40 に着く。
    const low = send(kusatsu().state, F.a350, timed("2020-07-31T11:00:30+09:00"));
    expect(alertOf(low.state, "350")).toMatchObject({ effective: "active", kind: { code: "36" }, landKind: { code: "11" }, marineKind: { code: "36" } });
    expect(ended(send(low.state, F.marine, timed("2020-07-31T11:00:20+09:00", lifted("350")), at("2020-07-31T11:00:40+09:00")))).toEqual(final);
    // 逆の順: 海上の解除（11:00:30）の後に、Control/DateTime が 11:00:20 の陸の引下げが 11:00:40 に着く。
    const release = send(kusatsu().state, F.marine, timed("2020-07-31T11:00:30+09:00", lifted("350")));
    expect(alertOf(release.state, "350")).toMatchObject({ effective: "active", kind: { code: "12" }, landKind: { code: "12" }, marineKind: { code: "35" } });
    expect(ended(send(release.state, F.a350, timed("2020-07-31T11:00:20+09:00"), at("2020-07-31T11:00:40+09:00")))).toEqual(final);
  });
});

// 受入条件 P4-RL-T01（表 §1.2 の U-V の行、P4-RL-AC02）: 表示から外れる差分の removal は消える所が付けた語。解説・噴火の期限の回収は表示の期限を dueWallMs に持つ。
it("P4-RL-T01 acceptance / P4-RL-AC02: U-V removals are evicted, expired (also clock-pending), cancelled and ended", () => {
  const removals = (step: VolcanoUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.dueWallMs ?? null]] : []);
  const now = at("2020-05-22T15:00:00+09:00"), seed = send(emptyState(), F.o1).state.eruptions[0];
  if (seed.effective !== "active") throw new Error("inactive seed");
  const full: VolcanoUnitState = { ...emptyState(), eruptions: Array.from({ length: 128 }, (_, index): VolcanoEruption => {
    const eventId = `E${String(index).padStart(5, "0")}`, subject = `normal/VFVO52/${eventId}`, reported = now - (200 - index) * 60_000;
    return { ...seed, subject, eventId, source: { ...seed.source, subject, reportDateTimeRaw: iso(reported) }, retainUntil: reported + 2 * DAY, validUntil: reported + DAY };
  }) };
  const pushed = receive(full, decodeFixture(F.o1, (xml) => retime("2020-05-22T15:00:00+09:00")(replaceTag("EventID", "N1")(xml))), clock(now));
  const reported = at("2020-05-22T14:49:00+09:00"), one = send(emptyState(), F.o1).state, ERUPTION = one.eruptions[0].subject;
  const flash = chain([F.e1, F.e3, F.e4]);
  const raised = send(emptyState(), F.a306, undefined, at("2020-05-22T13:55:30+09:00")).state;
  const lowered = send(raised, F.b350, (xml) => xml.replaceAll(">350<", ">306<").replaceAll("<Code>12</Code>", "<Code>11</Code>").replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>"));
  expect([
    removals(pushed),
    removals(tick(one, reported + DAY)),
    removals(reduceVolcanoUnit(one, { kind: "deadline", clock: clock(reported + DAY), basis: "unverified" })), // P4-RL-D-CLOCK-PENDING
    removals(flash[2]),
    removals(lowered),
  ]).toEqual([
    [[full.eruptions[0].subject, "evicted", null]],
    [[ERUPTION, "expired", reported + DAY]],
    [[ERUPTION, "expired", reported + DAY]],
    [[eruptionOf(flash[2].state, "20140927120000_312")!.subject, "cancelled", null]],
    [["normal/volcano:alert/306", "ended", null]],
  ]);
});

// 受入条件（P4-VREC-AC07）: 本文の対象の区域の番号の欠けに、印と WARN を付ける。読めた番号はそのまま出す。
it("P4-VREC-T09 acceptance / P4-VREC-AC07: an area without a code leaves a mark and one WARN on its own side", () => {
  // 本文（VolcanoInfo）の対象の区域の節だけを替える（見出しの同じ節は読まない）。
  const areas = (edit: (section: string) => string) => (xml: string) =>
    xml.replace(/<VolcanoInfo type="[^"]*（対象(?:市町村等|海上予報区)）">[\s\S]*?<\/VolcanoInfo>/, edit);
  const codesOf = (state: VolcanoUnitState) => state.alerts.flatMap((item) => item.effective === "active" ? [...item.municipalities, ...item.marineAreas].flatMap((group) => group.codes) : []);
  const unread = (state: VolcanoUnitState) => toVolcanoView(state).alerts.map((value) => {
    const item = vocabItem({ k: "volcano.alert", value }, { id: "id", rev: "rev" }, false);
    return [item.unread, item.facts.find(([label]) => label === "marineUnread")?.[1]];
  });
  const warns = (step: VolcanoUnitStep) => step.diagnostics.map((item) => `${item.level}:${item.reason}`);
  const whole = send(emptyState(), F.a306);
  expect([codesOf(whole.state), unread(whole.state), warns(whole)]).toEqual([["1042500", "2020800", "2032100", "2032300"], [[false, false]], []]);
  for (const code of ["", "<Code></Code>"]) {
    const missing = areas((section) => section.replace("<Code>1042500</Code>", code));
    const broken = send(emptyState(), F.a306, missing);
    expect([codesOf(broken.state), unread(broken.state), warns(broken)], code).toEqual([["2020800", "2032100", "2032300"], [[true, false]], ["WARN:requiredStructureMissing"]]);
    const alert = alertOf(broken.state, "306");
    expect(alert?.effective === "active" && alert.unreadable?.parts, code).toMatchObject([{ site: "対象市町村等", reason: "requiredStructureMissing",
      raw: expect.stringContaining("<Name>群馬県嬬恋村</Name>") }]);
    expect(roundTrip(broken.state), code).toMatchObject({ kind: "restored", state: { alerts: broken.state.alerts } });
    // 番号の欠けで減って見えただけの続報は知らせず、読めた市町村が増えた続報は知らせる。
    const next = send(whole.state, F.a306, (xml) => retime("2020-05-22T13:04:00+09:00")(missing(xml)));
    const added = send(next.state, F.a306, (xml) => retime("2020-05-22T13:05:00+09:00")(areas((section) =>
      section.replace("</Areas>", "<Area><Name>長野県佐久市</Name><Code>2021700</Code></Area></Areas>"))(missing(xml))));
    expect([codesOf(next.state).length, next.intents.length, codesOf(added.state).length, added.intents.length], code).toEqual([3, 0, 4, 2]);
  }
  const sea = send(emptyState(), F.marine, areas((section) => section.replace("<Code>5200</Code>", "")));
  expect([codesOf(sea.state), unread(sea.state), warns(sea)]).toEqual([[], [[false, true]], ["WARN:requiredStructureMissing"]]);
});

// 受入条件 P4-NQ-T02（P4-NQ-AC02、U-V）。続報は最初の報の受信から 60 秒より前に受ける（音の期限）。
// P4-VREC-T08（見本と、実配信 2021-05-15 09:09 諏訪之瀬島の condition の字を 43_04_01 に写した合成）。
it("P4-VREC-T08 acceptance / P4-VREC-AC06: the words beside the plume heights and the eruption time stay with the values", () => {
  const cloud = (xml: string) => xml.replace(/(<jmx_eb:PlumeHeightAbove(?:Crater|SeaLevel) )/g, '$1condition="雲に入る" ');
  const words = ({ eruptions: [item] }: VolcanoUnitState) => item.effective !== "active" ? null
    : [item.plumeAboveCraterCondition, item.plumeAboveSeaLevelCondition, item.eventDateTimeDubious];
  const wired = (state: VolcanoUnitState) => vocabItem({ k: "volcano.eruption", value: toVolcanoView(state).eruptions[0] }, { id: "x", rev: "x" }, false).facts
    .filter(([label]) => /condition|Dubious/.test(label));
  const plain = send(emptyState(), F.s1), cloudy = send(emptyState(), F.s1, cloud), flash = send(emptyState(), F.e1);
  expect([words(plain.state), words(cloudy.state), words(flash.state)]).toEqual([[undefined, undefined, undefined], ["雲に入る", "雲に入る", undefined],
    [undefined, undefined, "頃"]]);
  expect([wired(plain.state), wired(cloudy.state), wired(flash.state)]).toEqual([[null, null, null], [null, "雲に入る", "雲に入る"], ["頃", null, null]]
    .map(([time, crater, sea]) => [["eventDateTimeDubious", time], ["plumeAboveCrater.condition", crater], ["plumeAboveSeaLevel.condition", sea]]));
  expect([cloudy.intents[0].payload.body, levels(cloudy)]).toEqual(["桜島 / 噴火 / 噴煙1500m（雲に入る）", ["desktop:info", "sound:info"]]);
  // 43_01_01 の高さは condition「不明」。値の種類が言っているので欄を持たず、本文は今のまま。
  const unknown = send(emptyState(), F.o1);
  expect([words(unknown.state), unknown.intents[0].payload.body]).toEqual([[undefined, undefined, undefined], "浅間山 / 噴火 / 噴煙高度不明"]);
  // 状態の字だけが違う新しい版は値だけを替えて知らせない。同じ報の再送は、欄の無い古い保存の記録にも印を付けない。
  const later = send(plain.state, F.s1, (xml) => sentLater(cloud(xml)));
  expect([words(later.state), later.displayChanges.length, later.intents]).toEqual([["雲に入る", "雲に入る", undefined], 1, []]);
  const again = send(plain.state, F.s1, cloud);
  expect([shape(again)[0].slice(1), again.state.eruptions, again.diagnostics]).toEqual([["unchanged", "duplicate"], plain.state.eruptions, []]);
  // 上限を越える字は末尾を「…」にする。truncated は立てないので、欄の無い古い保存の後の同じ報にも印を付けない。
  const longer = (xml: string) => cloud(xml).replaceAll("雲に入る", "雲".repeat(17)), long = send(emptyState(), F.s1, longer).state, resent = send(plain.state, F.s1, longer);
  expect([words(long), long.eruptions[0], shape(resent)[0].slice(1), resent.diagnostics]).toMatchObject([[`${"雲".repeat(15)}…`, `${"雲".repeat(15)}…`, undefined],
    { truncated: false }, ["unchanged", "duplicate"], []]);
  for (const { state } of [cloudy, flash]) {
    const saved = volcanoUnitCodec.encode(state), [record] = saved.eruptions;
    expect(roundTrip(state)).toMatchObject({ kind: "restored", state: { eruptions: state.eruptions } });
    for (const patch of [{ plumeAboveCraterCondition: "雲".repeat(17) }, { plumeAboveSeaLevelCondition: "" }, { eventDateTimeDubious: 1 }])
      expect(volcanoUnitCodec.decode(JSON.parse(JSON.stringify({ ...saved, eruptions: [{ ...record, ...patch }] })) as JsonValue).kind).toBe("invalid");
  }
});

// P4-VREC-T06・T07（合成: 45_02_01・44_03_01・46_01_01・synthetic_VFVO50_cancel の時刻・火山・区分・EventID を替えた列）。
describe("P4-VREC-AC04・AC05: the body of a land alert when commentaries, alerts and cancels arrive out of order", () => {
  type Sent = Readonly<{ headType: string; xml: string }>;
  const RECEIVED = at("2026-01-01T11:30:00+09:00");
  const timed = (xml: string, minute: number) => { const ms = at("2026-01-01T10:00:00+09:00") + minute * 60_000;
    return xml.replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${iso(ms)}`).replace(/<DateTime>[^<]*/, `<DateTime>${iso(ms)}`); };
  const land = (minute: number, code: string, condition = "引上げ"): Sent => ({ headType: "VFVO50", xml: timed(fixtureXml(F.a315), minute)
    .replaceAll("<Code>15</Code>", `<Code>${code}</Code>`).replaceAll("<Condition>引上げ</Condition>", `<Condition>${condition}</Condition>`) });
  // 解説の EventID の既定は、全国の解説の 900。
  const word = (minute: number, code: string, eventId = "900"): Sent => ({ headType: "VFVO51", xml: replaceTag("EventID", eventId)(timed(fixtureXml(F.b350x), minute)
    .replaceAll(">350<", ">315<").replaceAll("<Code>12</Code>", `<Code>${code}</Code>`)) });
  const sea = (minute: number, code = "36", condition = "引上げ", infoType = "発表"): Sent => ({ headType: "VFSV50", xml: replaceTag("InfoType", infoType)(timed(fixtureXml(F.marine), minute)
    .replaceAll("506", "315").replaceAll("<Code>36</Code>", `<Code>${code}</Code>`).replaceAll("<Condition>引上げ</Condition>", `<Condition>${condition}</Condition>`)) });
  const cancel = (minute: number): Sent => ({ headType: "VFVO50", xml: replaceTag("EventID", "315")(timed(fixtureXml(F.alertCancel), minute)) });
  const alerting = (values: readonly VolcanoIntent[]) => values.filter((item) => item.channel === "sound" && item.subject === "normal/volcano:alert/315");
  // 最後の記録（区分・見出しの有無・市町村の数・防災事項の有無・海上の区域の数）、報ごとの警報の新しい通知の段、残った待ちの種類と段。
  const shapeOf = (state: VolcanoUnitState): string => {
    const alert = alertOf(state, "315");
    return alert == null ? "none" : alert.effective !== "active" ? alert.effective
      : [alert.kind.code, alert.headline == null ? "-" : "見", alert.municipalities.length, alert.prevention == null ? "-" : "避", alert.marineAreas.length].join(" ");
  };
  function play(reports: readonly Sent[], origin: "replay" | "recovery" = "replay", saving = false) {
    let state = emptyState();
    const sounds: string[] = [], steps: VolcanoUnitStep[] = [];
    reports.forEach(({ headType, xml }, index) => {
      if (saving) state = restarted(state, RECEIVED + index);
      const step = receive(state, decodeXml(xml, headType, undefined, headType === "VFVO50" ? origin : "replay"), clock(RECEIVED + index));
      sounds.push(alerting(step.intents).map((item) => item.payload.level).join() || "-");
      state = step.state;
      steps.push(step);
    });
    return { state, steps, last: shapeOf(state),
      sounds: sounds.join(" "), waiting: alerting(state.intents).map((item) => `${item.source.family}:${item.payload.level}`).join() };
  }
  const restarted = (state: VolcanoUnitState, now: number) => {
    const decoded = roundTrip(state);
    if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
    return reduceVolcanoUnit(emptyState(), { kind: "restore", persisted: volcanoUnitCodec.encode(decoded.state), clock: clock(now) }).state;
  };
  const FULL = "15 見 1 避 0", BARE = "15 - 0 - 0";
  const rows: readonly (readonly [name: string, reports: readonly Sent[], last: string, sounds: string, waiting: string])[] = [
    // AC04 (8)
    ["レベル5 → レベル3 → 解説 → 1 回目の再送", [land(0, "15"), land(10, "13", "引下げ"), word(20, "15"), land(0, "15")], BARE, "critical normal - -", "VFVO50:normal"],
    ["続けてレベル3 の再送", [land(0, "15"), land(10, "13", "引下げ"), word(20, "15"), land(0, "15"), land(10, "13", "引下げ")], BARE, "critical normal - - -", "VFVO50:normal"],
    ["その後に 2 回目のレベル5", [land(0, "15"), land(10, "13", "引下げ"), word(20, "15"), land(0, "15"), land(10, "13", "引下げ"), land(15, "15")], FULL,
      "critical normal - - - critical", "VFVO50:critical"],
    ["レベル5 → 解説 → 間のレベル3", [land(0, "15"), word(30, "15"), land(10, "13", "引下げ")], FULL, "critical - -", "VFVO50:critical"],
    ["36 の解除 → 海上の 36 → 解説の 36 → 海上の取消", [land(0, "36", "解除"), sea(1), word(2, "36"), sea(3, "36", "引上げ", "取消")], "36 - 0 - 0", "normal warning - cancel",
      "VFSV50:cancel"],
    ["同じ列の最後が海上の 35 の解除", [land(0, "36", "解除"), sea(1), word(2, "36"), sea(3, "35", "解除")], "36 - 0 - 0", "normal warning - warning", "VFSV50:warning"],
    ["解説（EventID が火山の番号）→ 新しい取消 → 取り消された警報", [word(20, "15", "315"), cancel(30), land(0, "15")], "cancelled", "- cancel -", "VFVO50:cancel"],
    ["全国の解説 → 新しい取消 → 取り消された警報", [word(20, "15"), cancel(30), land(0, "15")], BARE, "- - -", ""],
    ["問い 21: 取消 → 解説 → 取り消された警報", [cancel(10), word(20, "15"), land(0, "15")], BARE, "- - -", ""],
    ["取消 → 取消より古い解説", [cancel(10), word(5, "15")], BARE, "- -", ""],
    ["取消 → 取消より古い海上の警報", [cancel(10), sea(5)], "36 - 0 - 1", "- warning", "VFSV50:warning"],
    ["海上の警報 → 取消 → 取り消された警報", [sea(0), cancel(10), land(5, "15")], "36 - 0 - 1", "warning - -", "VFSV50:warning"],
    ["取消 → 古い海上の警報 → 取り消された警報", [cancel(10), sea(5), land(0, "15")], "36 - 0 - 1", "- warning -", "VFSV50:warning"],
    ["海上の警報 → 取消 → 海上の取消（番号が本文に無い）→ 取り消された警報", [sea(0), cancel(10), { ...cancel(12), headType: "VFSV50" }, land(5, "15")], "cancelled",
      "warning - cancel -", "VFSV50:cancel"],
    ["海上の警報 → 取消 → 取消より古い解説 → 取り消された警報", [sea(0), cancel(10), word(5, "15"), land(3, "15")], "15 - 0 - 1", "warning - - -", "VFSV50:warning"],
    ["解説 → 海上の警報 → 解説と同じ秒の別の解説（海上と同じ区分）→ 前の回の警報", [word(20, "15"), sea(25), word(20, "36", "315"), land(0, "15")], "36 - 0 - 1", "- warning - -", "VFSV50:warning"],
    ["解説 → 警報 → 間の取消", [word(20, "15"), land(0, "15"), cancel(10)], BARE, "- critical -", ""],
    ["解説 → 警報 → 警報と同じ秒の取消", [word(20, "15"), land(0, "15"), cancel(0)], BARE, "- critical -", ""],
    ["警報 → 解説 → 間の取消", [land(0, "15"), word(20, "15"), cancel(10)], BARE, "critical - -", ""],
    ["レベル3 の解説 → レベル5 の解説 → 前の回の警報", [word(10, "13"), word(20, "15"), land(0, "15")], BARE, "- - -", ""],
    ["レベル5 の解説 → レベル3 の解説 → 前の回の警報", [word(20, "15"), word(10, "13"), land(0, "15")], BARE, "- - -", ""],
    // AC04 (3)(4)(6)(7)
    ["解説 → 警報", [word(20, "15"), land(0, "15")], FULL, "- critical", "VFVO50:critical"],
    ["解説 → 同じ秒の警報", [word(20, "15"), land(20, "15")], FULL, "- critical", "VFVO50:critical"],
    ["解説 → 海上の警報 → 古い陸の警報（継続）", [word(20, "15"), sea(25), land(0, "15", "継続")], "36 見 1 避 1", "- warning info", "VFSV50:warning,VFVO50:info"],
    ["2 通の取消 → 間の警報", [cancel(10), cancel(20), land(15, "15")], "cancelled", "- - -", ""],
    ["逆の順の 2 通の取消 → 間の警報", [cancel(20), cancel(10), land(15, "15")], "cancelled", "- - -", ""],
    ["取消 → それより新しい警報", [cancel(10), land(20, "15")], FULL, "- critical", "VFVO50:critical"],
    ["取消 → 全国の解説 → 新しい取消", [cancel(0), word(10, "15"), cancel(20)], BARE, "- - -", ""],
    ["取消 → 古い解説（EventID が火山の番号）→ 間の取消 → 初めの取消より古い警報", [cancel(30), word(10, "15", "315"), cancel(15), land(20, "15")], BARE, "- - - -", ""],
    ["同じ列の間の取消が解説と同じ秒", [cancel(30), word(10, "15", "315"), cancel(10), land(20, "15")], BARE, "- - - -", ""],
    // T07（AC05）
    ["レベル5 → 海上の警報 → 解説（レベル5）", [land(0, "15"), sea(10), word(20, "15")], "15 見 1 避 1", "critical warning -", "VFVO50:critical,VFSV50:warning"],
    ["同じ列の解説がレベル4", [land(0, "15"), sea(10), word(20, "14")], "14 - 0 - 1", "critical warning -", "VFSV50:warning"],
    ["レベル5 → 海上の警報 → 間の解説（レベル3）", [land(0, "15"), sea(20), word(10, "13")], "36 - 0 - 1", "critical warning -", "VFSV50:warning"],
    ["続けて新しい解説（レベル3）", [land(0, "15"), sea(20), word(10, "13"), word(40, "13")], "13 - 0 - 1", "critical warning - -", "VFSV50:warning"],
  ];
  it.each(rows)("P4-VREC-T06・T07 acceptance: %s", (_name, reports, last, sounds, waiting) => {
    for (const saving of [false, true]) expect(play(reports, "replay", saving), `saving=${saving}`).toMatchObject({ last, sounds, waiting });
  });

  it("P4-VREC-T06 acceptance / P4-VREC-AC04 (3)(4): only the body, the names and the identity come from the late alert, and recovery stays silent", () => {
    const reports = [word(20, "15"), land(0, "15")], live = play(reports), before = alertOf(live.steps[0].state, "315")!, after = alertOf(live.state, "315")!;
    expect([after.source, after.landKind, after.retainUntil, after.eventId, after.landEventId, after.bodyDateTime]).toEqual([before.source, before.landKind, before.retainUntil,
      "315", "315", "2026-01-01T10:00:00+09:00"]);
    const recovered = play(reports, "recovery");
    expect([recovered.last, recovered.sounds, recovered.state.intents.filter((item) => item.subject === after.subject)]).toEqual([FULL, "- -", []]);
    // 読めない所の印は、本文と一緒に入り、遅れた取消で一緒に消える。
    const unread = { ...reports[1], xml: reports[1].xml.replaceAll("<Code>1438200</Code>", "") }, marked = play([reports[0], unread, cancel(10)]);
    expect([1, 2].map((index) => { const item = alertOf(marked.steps[index].state, "315")!; return item.effective === "active" && item.unreadable?.parts.map((part) => part.site); }))
      .toEqual([["対象市町村等"], undefined]);
    // 同じ秒で区分の違う警報は、今のまま先着を残して印と WARN。
    const tied = play([word(20, "15"), land(20, "13")]), held = tied.steps[1];
    expect([tied.last, alertOf(tied.state, "315")!.unconfirmed?.family, held.diagnostics.map((item) => item.reason), tied.sounds]).toEqual([BARE, "VFVO50", ["volcanoRevisionConflict"], "- -"]);
    // 2 回目も同じ。取り直しでは noChange（確認済みにしない）で印を置かないが、下限は live と同じに進み、その後の古いレベル5 の本文は出ない。
    const resent = (origin: "replay" | "recovery") => receive(tied.state, decodeXml(land(20, "13").xml, "VFVO50", undefined, origin), clock(RECEIVED + 9));
    expect([resent("replay"), resent("recovery")].map((step) => [shape(step)[0].slice(1), step.diagnostics.map((item) => item.reason), alertOf(step.state, "315")!.unconfirmed?.family]))
      .toEqual([[["unchanged", "stale"], ["volcanoRevisionConflict"], "VFVO50"], [["unchanged", "noChange"], [], "VFVO50"]]);
    const quiet = play([word(20, "15"), land(20, "13")], "recovery"), late = receive(quiet.state, decodeXml(land(0, "15").xml, "VFVO50"), clock(RECEIVED + 9));
    expect([shape(quiet.steps[1])[0].slice(1), alertOf(quiet.state, "315")!.unconfirmed, alertOf(late.state, "315"), late.intents])
      .toEqual([["unchanged", "noChange"], undefined, alertOf(quiet.state, "315"), []]);
    // 海上の警報が表示の区分でも、同じ秒の解説は陸の区分で比べる（P4-VREC-AC03 (3)）。
    const rival = play([word(20, "15"), sea(25), word(20, "36", "315")]);
    expect([alertOf(rival.state, "315")!.unconfirmed?.family, rival.steps[2].diagnostics.map((item) => [item.reason, item.count])]).toEqual(["VFVO51", [["volcanoRevisionConflict", 1]]]);
  });

  it("P4-VREC-T07 acceptance / P4-VREC-AC05 (1): a commentary of another kind drops the marks of the body and keeps the mark of the volcano name", () => {
    const twice = (xml: string, part: string) => xml.replace(new RegExp(`<VolcanoInfo type="[^"]*（${part}）">[\\s\\S]*?</VolcanoInfo>`), (section) =>
      section.replace(part === "対象火山" ? /(<Area>\s*)(<Name>[^<]*<\/Name>)/ : /(<Kind>\s*)(<Name>[^<]*<\/Name>)/, "$1$2$2"));
    const alert = land(0, "15"), broken = { ...alert, xml: twice(twice(alert.xml, "対象火山"), "対象市町村等") };
    const marks = (reports: readonly Sent[]) => { const item = alertOf(play(reports).state, "315")!;
      return item.effective === "active" && [item.unreadable?.parts.map((part) => `${part.site} ${part.scope?.split(":")[0]}`), item.unreadable?.headline != null]; };
    expect([marks([broken]), marks([broken, word(20, "15")]), marks([broken, word(20, "13")]), marks([broken, sea(30), word(20, "13")])])
      .toEqual([[["name area", "name volcano"], true], [["name area", "name volcano"], true], [["name volcano"], false], [["name volcano"], false]]);
  });

  it("P4-VREC-T06 acceptance / P4-VREC-AC04 (2)(5)(6): the view and the detail index are the same before and after a remembered cancel or a floor", () => {
    const sent = (state: VolcanoUnitState) => { const owner = emptyOwner(clock(RECEIVED)), { contentRevision } = state;
      return JSON.stringify([toVolcanoView(state), detailOwner({ ...owner, units: { ...owner.units, "U-V": state } }, { unit: "U-V", part: "index", revision: String(contentRevision), page: 0 })]); };
    for (const [first, second] of [[sea(0), cancel(10)], [word(20, "15"), land(10, "13", "引下げ")]]) {
      const { steps: [before, after] } = play([first, second]);
      expect(sent(before.state)).toContain('"kind":"ok"');
      expect([alertOf(after.state, "315")!.bodyDateTime, sent(after.state), after.displayChanges, after.intents, after.diagnostics])
        .toEqual(["2026-01-01T10:10:00+09:00", sent(before.state), [], [], []]);
    }
    // 覚えの上に海上の警報を当てた記録も、覚えが無い時と同じ値になる。
    const bare = (state: VolcanoUnitState) => JSON.stringify({ ...toVolcanoView(state), contentRevision: "" }).replaceAll(/input-\d+/g, "");
    expect(bare(play([cancel(10), sea(5)]).state)).toBe(bare(play([sea(5)]).state));
  });

  it("P4-VREC-T06 acceptance / P4-VREC-AC04 (6)(ハ): a cancel remembered beside an active marine alert is forgotten thirty days after the cancel, silently", () => {
    const held = play([sea(0), cancel(10)]), due = at("2026-01-01T10:10:00+09:00") + 30 * 86_400_000;
    const { xml } = land(5, "15"), again = (state: VolcanoUnitState, now: number) => receive(state, decodeXml(xml, "VFVO50"), clock(now));
    const pass = (state: VolcanoUnitState, now: number) => reduceVolcanoUnit(state, { kind: "deadline", clock: clock(now) });
    expect(shape(again(pass(held.state, due - 1).state, due - 1))[0].slice(1)).toEqual(["unchanged", "stale"]);
    // 待っている通知の期限（受信から 30 日より前）を先に過ぎさせる。残るのは覚えの期限だけ。
    const quiet = pass(held.state, due - 1), gone = pass(quiet.state, due);
    expect([quiet.nextDeadline?.wallTimeMs, gone.nextDeadline]).toEqual([due, null]);
    expect([gone.displayChanges, gone.outcomes, gone.intents, gone.diagnostics]).toEqual([[], [], [], []]);
    expect(alertOf(gone.state, "315")).toEqual(alertOf(held.steps[0].state, "315"));
    expect(gone.state.persistence.currentGeneration).toBe(quiet.state.persistence.currentGeneration + 1);
    for (const state of [gone.state, restarted(quiet.state, due)]) {
      const step = again(state, due);
      expect([alertOf(step.state, "315")!.source?.family, alerting(step.intents).map((item) => item.payload.level)]).toEqual(["VFVO50", ["critical"]]);
    }
  });

  // P4-VCC-T01 contractBoundary / P4-VCC-AC01: 採った噴火警報の時刻。分は 10:00 から。時刻は [発表, 版]。
  const ms = (minute: number) => at("2026-01-01T10:00:00+09:00") + minute * 60_000;
  const seaCancel = (minute: number): Sent => ({ ...cancel(minute), headType: "VFSV50" });
  const correct = (sent: Sent): Sent => ({ ...sent, xml: replaceTag("InfoType", "訂正")(sent.xml) });
  const unsent = (sent: Sent): Sent => ({ ...sent, xml: sent.xml.replace(/<DateTime>[^<]*/, "<DateTime>") });
  const reported = (minute: number, sent: Sent): Sent => ({ ...sent, xml: retime(iso(ms(minute)))(sent.xml) });
  const both = (minute: number) => [ms(minute), ms(minute)] as const;
  type Warned = Readonly<{ land?: readonly [number, number | null]; sea?: readonly [number, number | null] }>;
  // "gone" は火山ごと消える。null は火山は残り時刻が無い。
  const warnedRows: readonly (readonly [name: string, reports: readonly Sent[], warned: Warned | null | "gone", last?: string])[] = [
    ["警報", [land(0, "15")], { land: both(0) }],
    ["警報 → 同じレベルの解説", [land(0, "15"), word(360, "15")], { land: both(0) }],
    ["警報 → 同じレベルの警報", [land(0, "15"), land(180, "15", "継続")], { land: both(180) }],
    ["警報 → 解説 → 同じレベルの警報", [land(0, "15"), word(60, "15"), land(180, "15", "継続")], { land: both(180) }],
    ["警報 → 訂正", [land(0, "15"), correct(land(20, "15"))], { land: both(20) }],
    ["警報 → 引き下げの警報", [land(0, "13"), land(300, "12", "引下げ")], { land: both(300) }],
    ["解説だけ", [word(120, "15")], null],
    ["解説 → 遅れた同じレベルの警報", [word(120, "15"), land(0, "15")], { land: both(0) }],
    ["レベル5 の警報 → 解説 → 遅れたレベル3 の警報", [land(0, "15"), word(30, "15"), land(10, "13", "引下げ")], { land: both(0) }],
    ["レベル5 の警報 → 解説 → 遅れたレベル3 の解説", [land(0, "15"), word(30, "15"), word(10, "13")], { land: both(0) }],
    ["レベル2 の警報 → レベル3 の解説", [land(0, "12"), word(120, "13")], null],
    ["警報 → 解説 → 間の取消", [land(0, "15"), word(120, "15"), cancel(60)], null],
    ["取消 → 解説", [cancel(0), word(10, "15")], null],
    ["警報 → 取消", [land(0, "15"), cancel(10)], "gone"],
    ["警報 → レベル1", [land(0, "13"), land(10, "11", "引下げ")], "gone"],
    ["陸と海上", [land(60, "15"), sea(62)], { land: both(60), sea: both(62) }],
    ["陸と海上 → 解説", [land(60, "15"), sea(62), word(70, "15")], { land: both(60), sea: both(62) }],
    ["陸 → 解説 → 海上", [land(60, "15"), word(61, "15"), sea(62)], { land: both(60), sea: both(62) }],
    ["陸 → 解説 → 海上 → 解説より後で海上より前の陸の警報", [land(0, "15"), word(5, "15"), sea(60), land(30, "15")], { land: both(30), sea: both(60) }],
    ["陸と海上 → 陸だけ解除", [land(60, "15"), sea(62), land(70, "15", "解除")], { sea: both(62) }],
    ["陸と海上 → 陸だけ取消", [land(60, "15"), sea(62), cancel(70)], { sea: both(62) }],
    ["陸と海上 → 海上だけ取消", [land(60, "15"), sea(62), seaCancel(70)], { land: both(60) }],
    ["陸と海上 → レベル1 の解説 → 遅れたレベル1 の警報", [land(0, "13"), sea(5), word(20, "11"), land(10, "11", "引下げ")], { sea: both(5) }],
    ["海上の解除 → 遅れた陸の警報 → 海上の警報 → 海上の取消（時刻だけ在り、本文は無い）", [sea(10, "35", "解除"), land(0, "15"), sea(20), seaCancel(30)], { land: both(0) }, BARE],
    ["版の時刻が空の警報 → 解説 → 間の取消の 1 通目（本文と時刻が残る）", [unsent(land(0, "15")), word(120, "15"), cancel(60)], { land: [ms(0), null] }, FULL],
    ["同じ取消の再送（本文と時刻が消える）", [unsent(land(0, "15")), word(120, "15"), cancel(60), cancel(60)], null, BARE],
    ["発表 23:59・送信 翌日 00:00", [reported(839, land(840, "15"))], { land: [ms(839), ms(840)] }],
    ["版の時刻が空の陸の警報", [unsent(land(0, "15"))], { land: [ms(0), null] }],
    ["版の時刻が空の海上の警報", [unsent(sea(0))], { sea: [ms(0), null] }],
    ["発表は前で送信は後の警報が後に着く", [reported(30, land(0, "15")), reported(10, land(20, "15"))], { land: [ms(10), ms(20)] }],
    ["発表は後で送信は前の警報が後に着く", [reported(10, land(20, "15")), reported(30, land(0, "15"))], { land: [ms(10), ms(20)] }],
  ];
  for (const [name, reports, warned, last] of warnedRows) it(`P4-VCC-T01 contractBoundary / P4-VCC-AC01: the times of the adopted alert: ${name}`, () => {
    for (const saving of [false, true]) {
      const { state: played } = play(reports, "replay", saving), state = saving ? restarted(played, RECEIVED) : played;
      const [alert] = toVolcanoView(state).alerts, owner = emptyOwner(clock(RECEIVED));
      expect(alert == null ? "gone" : alert.warned ?? null, `saving=${saving}`).toEqual(warned);
      if (last != null) expect(shapeOf(state)).toBe(last);
      const index = detailOwner({ ...owner, units: { ...owner.units, "U-V": state } }, { unit: "U-V", part: "index", revision: String(state.contentRevision), page: 0 });
      if (!("entries" in index)) throw new Error(index.kind);
      const entries = JSON.parse(JSON.stringify(index.entries)) as readonly { revision: string; item: { k: string; warned?: unknown } }[];
      expect(entries.filter((entry) => entry.item.k === "volcano.alert").map((entry) => [entry.revision, entry.item.warned ?? null]))
        .toEqual(alert == null ? [] : [[createHash("sha256").update(JSON.stringify(alert)).digest("hex"), warned]]);
    }
  });
  type Row = Record<string, unknown>;
  const edited = (state: VolcanoUnitState, edit: (row: Row) => void) => {
    const json = JSON.parse(JSON.stringify(volcanoUnitCodec.encode(state))) as { alerts: Row[] };
    json.alerts.forEach(edit);
    return volcanoUnitCodec.decode(json as unknown as JsonValue);
  };
  it("P4-VCC-T01 contractBoundary / P4-VCC-AC01 (5): a save without the times is read, and the same report again sets no unconfirmed mark", () => {
    const marks = (state: VolcanoUnitState) => { const alert = alertOf(state, "315")!; return [alert.unconfirmed, alert.marineUnconfirmed]; };
    const cases: readonly (readonly [reports: readonly Sent[], again: Sent, warned: Warned | undefined])[] = [
      [[land(0, "15")], land(0, "15"), { land: both(0) }], [[land(0, "15"), word(20, "15")], word(20, "15"), undefined],
      [[land(0, "15"), sea(10), word(20, "15")], sea(10), { sea: both(10) }], [[land(0, "15"), word(5, "15"), sea(10)], sea(10), { sea: both(10) }]];
    for (const [reports, again, warned] of cases) {
      const { state, steps } = play(reports), old = edited(state, (row) => { delete row.landWarned; });
      if (old.kind !== "restored") throw new Error(old.kind);
      expect(toVolcanoView(old.state).alerts[0].warned).toEqual(warned);
      expect(JSON.stringify(steps.map((step) => [step.outcomes, step.intents, step.displayChanges]))).not.toContain("landWarned");
      for (const from of [old.state, state]) expect(marks(receive(from, decodeXml(again.xml, again.headType), clock(RECEIVED + 9)).state)).toEqual([undefined, undefined]);
    }
  });
  it("P4-VCC-T01 contractBoundary / P4-VCC-AC01 (5): a save whose times are out of shape or beside another record is not read", () => {
    const { state } = play([land(0, "15"), word(20, "15")]), put = (to: VolcanoUnitState, value: unknown) => edited(to, (row) => { row.landWarned = value; }).kind;
    expect([[1, 2], [1, null]].map((value) => put(state, value))).toEqual(["restored", "restored"]);
    expect([null, "1", {}, [], [1], [1, 2, 3], [null, 1], ["1", null], [1.5, null], [8_640_000_000_000_001, null], [1, "2"], [1, -8_640_000_000_000_001]].filter((value) => put(state, value) !== "invalid")).toEqual([]);
    const others = [[land(0, "15")], [sea(0)], [cancel(0)], [word(0, "15"), cancel(5)], [land(0, "15"), sea(5), word(20, "11")]];
    expect(others.map((reports) => put(play(reports).state, [1, 2]))).toEqual(["invalid", "invalid", "invalid", "restored", "invalid"]);
  });

  // 送信の順（Control/DateTime）と発表の順（ReportDateTime）が食い違う列。どの報の後も、30 日の期限の後も、保存から同じ記録と待ちが戻る。
  const issued = (minute: number, sent: Sent): Sent => ({ ...sent, xml: retime(iso(at("2026-01-01T10:00:00+09:00") + minute * 60_000))(sent.xml) });
  const saved = (state: VolcanoUnitState) => {
    const decoded = roundTrip(state);
    expect(decoded.kind === "restored" ? [decoded.state.alerts, decoded.state.intents] : decoded).toEqual([state.alerts, state.intents]);
  };
  const crossed: readonly (readonly [name: string, reports: readonly Sent[]])[] = [
    ["取消 → 海上の警報 → 発表の古い海上の警報", [cancel(0), sea(20), issued(15, sea(21))]],
    ["海上の警報 → 取消 → 発表の古い海上の警報", [sea(20), cancel(0), issued(15, sea(21))]],
    ["海上の警報 → 発表の古い取消 → 発表のさらに古い海上の警報", [issued(40, sea(10)), issued(5, cancel(20)), issued(2, sea(30))]],
    ["取消 → 発表の古い取消 → 発表の古い海上の警報", [issued(30, cancel(10)), issued(5, cancel(20)), issued(1, sea(25))]],
    ["取消 → 海上の警報 → 発表の古い解説 → 発表の古い海上の警報", [issued(30, cancel(0)), issued(40, sea(20)), issued(2, word(30, "15")), issued(1, sea(35))]],
    ["取消 → 海上の警報 → 発表の古い海上の取消", [issued(5, cancel(0)), issued(40, sea(20)), issued(2, seaCancel(30))]],
    ["取消 → 海上の警報 → 発表の古い海上の解除", [issued(30, cancel(0)), issued(40, sea(20)), issued(2, sea(30, "35", "解除"))]],
    ["取消 → 海上の警報 → 発表の古い陸の警報 → 発表の古い海上の警報", [issued(30, cancel(0)), issued(40, sea(20)), issued(3, land(30, "15")), issued(2, sea(40))]],
    ["解説 → 海上の警報 → 発表の新しい、遅れた陸の警報 → 発表の古い海上の警報", [issued(30, word(20, "15")), issued(40, sea(25)), issued(50, land(0, "15")), issued(5, sea(41))]],
    ["陸の警報 → 発表の古い解説 → 発表の古い取消 → 発表の古い海上の警報", [issued(30, land(0, "15")), issued(5, word(10, "15")), issued(2, cancel(20)), issued(1, sea(30))]],
  ];
  it.each(crossed)("P4-VREC-T06 regression / P4-VREC-AC04 (6)(9): every saved step comes back the same: %s", (_name, reports) => {
    const { steps, state } = play(reports);
    for (const step of steps) saved(step.state);
    for (const minute of [10, 60]) saved(tick(state, at("2026-01-31T10:00:00+09:00") + minute * 60_000).state);
  });
  // 書く側と読む側が同じ誤った式でも上の表は通るので、期限の値そのものを 1 列だけ見る（契約境界）。
  it("P4-VREC-T06 contractBoundary / P4-VREC-AC04 (6): the retention is thirty days after the newest report the record holds", () => {
    expect(alertOf(play(crossed[0][1]).state, "315")!.retainUntil).toBe(at("2026-01-31T10:15:00+09:00"));
  });
  // 保存の境界（合成。受信では作れない形）: 陸の通知の印がある記録の取消に、覚えの下限を足した保存。
  it("P4-VREC-T06 contractBoundary / P4-VREC-AC04 (6): forgetting a cancel leaves no land mark behind", () => {
    const { state } = play([land(0, "15"), sea(10), cancel(20)]), alerts = state.alerts.map((item) => ({ ...item, bodyDateTime: "2026-01-01T10:20:00+09:00" }));
    expect(alerts[0].notice).toBeDefined();
    saved({ ...state, alerts });
    const { state: gone } = tick({ ...state, alerts }, at("2026-01-31T11:00:00+09:00"));
    expect(gone.alerts[0].source).toBeNull();
    saved(gone);
  });

  it("P4-VREC-T06 acceptance / P4-VREC-AC04 (5)(6)(9): a remembered cancel adds one silent record, and the floor decodes only beside a commentary or a cancel", () => {
    const { state, steps: [first, second] } = play([cancel(10), cancel(20)]);
    expect([state.alerts.length, first.state.alerts.length, toVolcanoView(state).alerts, state.intents, [...first.diagnostics, ...second.diagnostics], first.displayChanges])
      .toEqual([1, 1, [], [], [], []]);
    // 番号が 3 桁でない取消と、時刻の読めない取消は、今のまま WARN だけで記録を作らない。
    for (const xml of [replaceTag("EventID", "315_1")(cancel(10).xml), cancel(10).xml.replace(/<DateTime>[^<]*/, "<DateTime>")])
      expect(play([{ headType: "VFVO50", xml }]).steps.map((step) => [step.state.alerts, step.diagnostics.map((item) => item.reason)])).toEqual([[[], ["requiredStructureMissing"]]]);
    const { state: known } = play([word(20, "15"), land(0, "15")]), { state: plain } = play([land(0, "15")]);
    const decodes = (value: VolcanoUnitState, bodyDateTime: string) => volcanoUnitCodec.decode(JSON.parse(JSON.stringify(volcanoUnitCodec.encode({ ...value,
      alerts: value.alerts.map((item) => ({ ...item, bodyDateTime })) }))) as JsonValue).kind;
    const time = "2026-01-01T10:00:00+09:00";
    expect([decodes(known, time), decodes(state, time), decodes(plain, time), decodes(known, "昼"), decodes(known, `${time}${" ".repeat(20)}`)])
      .toEqual(["restored", "restored", "invalid", "invalid", "invalid"]);
  });
});

it("P4-NQ-T02 acceptance / P4-NQ-AC02: a waiting level-5 notice stays through a continuation and the marine side, and goes when the land level falls", () => {
  const queued = (state: VolcanoUnitState) => pending(state).map((item) => `${item.channel}:${item.payload.level}`);
  const T = at("2020-05-22T13:26:00+09:00"), next = retime("2020-05-22T13:26:20+09:00"), LOUD = ["desktop:critical", "sound:critical"];
  const first = send(emptyState(), F.a315).state;
  expect(queued(first)).toEqual(LOUD);
  const kept = send(first, F.a315, (xml) => next(xml).replaceAll("<Condition>引上げ</Condition>", "<Condition>継続</Condition>"), T + 20_000).state;
  expect(queued(kept)).toEqual([...LOUD, "desktop:info", "sound:info"]);
  expect(roundTrip(kept)).toMatchObject({ kind: "restored", state: { intents: kept.intents } });
  const sea = send(first, F.marine, (xml) => replaceTag("EventID", "315")(next(xml)).replaceAll("<Code>506</Code>", "<Code>315</Code>"), T + 20_000).state;
  expect(queued(sea)).toEqual([...LOUD, "desktop:warning", "sound:warning"]);
  // 引下げは、警報の報でも、警報の通知を作らない解説（VFVO51）の entry でも外す。
  const lowered = send(first, F.a315, (xml) => next(xml).replaceAll("<Code>15</Code>", "<Code>13</Code>").replaceAll("<Condition>引上げ</Condition>", "<Condition>引下げ</Condition>"), T + 20_000).state;
  expect(queued(lowered)).toEqual(["desktop:normal", "sound:normal"]);
  const entry = send(first, F.b350, (xml) => next(xml).replaceAll(">350<", ">315<").replaceAll("<Code>12</Code>", "<Code>13</Code>")
    .replaceAll("<Condition>継続</Condition>", "<Condition>引下げ</Condition>"), T + 20_000).state;
  expect([alertOf(entry, "315"), queued(entry)]).toMatchObject([{ effective: "active", level: 3 }, ["desktop:info", "sound:info"]]);
  const cancelled = send(first, F.alertCancel, (xml) => replaceTag("EventID", "315")(next(xml)), T + 20_000).state;
  expect(queued(cancelled)).toEqual(["desktop:cancel", "sound:cancel"]);
  // 噴火速報: 記録の表示の期限の 10 秒前に届いた重い通知は、記録の期限切れで両方とも外れる。
  const flash = decodeFixture(F.e1), until = Date.parse(flash.reportDateTimeRaw) + DAY, late = receive(emptyState(), flash, clock(until - 10_000)).state;
  expect([queued(late), queued(tick(late, until).state)]).toEqual([LOUD, []]);
  // 退去した記録（alerts から外れ、待ちは残る）の同じ版を取り直しても、待っている重い通知だけが残り、保存を読み戻せる。
  const base = send(emptyState(), F.a315, (xml) => xml.replaceAll("<Code>15</Code>", "<Code>12</Code>")).state;
  const raised = send(base, F.a315, next, T + 20_000).state, evicted: VolcanoUnitState = { ...raised, alerts: [] };
  const taken = receive(evicted, decodeXml(followHead(fixtureXml(F.a315), next(fixtureXml(F.a315))), "VFVO50", "rec-raise", "recovery"), clock(T + 40_000)).state;
  const adopted = recoveryNotices(evicted, taken, clock(T + 40_000));
  expect([adopted.alerts.length, queued(adopted)]).toEqual([1, LOUD]);
  expect(roundTrip(adopted)).toMatchObject({ kind: "restored", state: { intents: raised.intents } });
  // 退去の後に、同じ版で「継続」と書いた報を受けても、同じ ID の普通の通知を足さない（失った件数にも数えない）。
  const gone: VolcanoUnitState = { ...first, alerts: [] };
  const again = send(gone, F.a315, (xml) => xml.replaceAll("<Condition>引上げ</Condition>", "<Condition>継続</Condition>"), T + 40_000);
  expect([again.state.alerts.length, again.intents, again.diagnostics, queued(again.state)]).toEqual([1, [], [], LOUD]);
  expect(roundTrip(again.state)).toMatchObject({ kind: "restored", state: { intents: first.intents } });
});

// 受入条件 P4-NTX-T04（P4-NTX-AC04 (2)）。
it("P4-NTX-T04 acceptance / P4-NTX-AC04 (2): a one-volcano VFVO51 notice starts with the volcano only when the headline does not name it", () => {
  const name = "草津白根山（白根山（湯釜付近））", body = (transform?: (xml: string) => string) => send(emptyState(), F.b350, transform).intents.map((item) => item.payload.body);
  const said = body();
  expect(said).toEqual(Array(2).fill(`${name} / ${/<Headline>\s*<Text>([^<]*)/.exec(fixtureXml(F.b350))![1]}`));
  expect(body((xml) => xml.replace("　白根山（湯釜付近）では", `　${name}では`))).toEqual(said.map((text) => text.slice(`${name} / `.length).replace("　白根山（湯釜付近）では", `　${name}では`)));
});
