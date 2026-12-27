import { describe, expect, it, vi } from "vitest";

import { LONGEST_UNTOLD, expectRestoreStarted } from "../notice-ledger/notice-fixture";
import { withLongestMarks } from "../unreadable-mark/longest-mark";
import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { LandslideCurrent, LandslideIntent, LandslideUnitState, LandslideUnitStep } from "../../contracts/p3-landslide-unit.types";
import { areaName } from "../../src/display/screen/area-names";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { classifyHeadType, placeOfHeadType } from "../../src/runtime/unit-coverage";
import { landslideUnitCodec, recoveryNotices, reduceLandslideUnit, toLandslideView } from "../../src/units/landslide/landslide-unit";
import {
  SOYA, areas, clock, decodeFixture, decodeXml, emptyState, fixtureXml, office, receive, replaceTag, retime, send, status,
} from "./landslide-fixture";
import type { Area } from "./landslide-fixture";

const HOUR = 3_600_000;
const F = { soya: "15_16_01_241031_VPWW56", correction: "synthetic_VPWW56_correction", cancel: "synthetic_VPWW56_cancel",
  kagawa: "18_00_01_260603_VPWW56_kagawa_release" } as const;
const SUBJECT = "normal/VPWW56/稚内地方気象台";
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms + 32_400_000).toISOString().replace(".000Z", "+09:00");
const T0 = at("2020-06-22T23:00:00+09:00");
const shape = (step: LandslideUnitStep) => step.decisions.map((item) => [item.subject, item.decision,
  item.decision === "changed" ? item.change : item.decision === "unchanged" || item.decision === "rejected" ? item.reason : null]);
const levels = (step: LandslideUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
const pending = (state: LandslideUnitState) => state.intents.filter((item) => item.disposition === "pending");
const groups = (value: LandslideCurrent | undefined) => value?.effective === "active"
  ? value.kinds.map((group) => [group.code, group.level, group.areas.length]) : value?.effective ?? null;
const recordOf = (state: LandslideUnitState, subject = SUBJECT) => state.currents.find((item) => item.subject === subject);
const roundTrip = (state: LandslideUnitState) =>
  landslideUnitCodec.decode(JSON.parse(JSON.stringify(landslideUnitCodec.encode(state))) as JsonValue);
const tick = (state: LandslideUnitState, wallTimeMs: number) => reduceLandslideUnit(state, { kind: "deadline", clock: clock(wallTimeMs) });
// 15_16_01 の 10 区域の Kind/Code（Status は区域ごとに替えられる）と、それを載せた続報。
const soya = (kinds: readonly string[], statuses: readonly string[] = []): Area[] =>
  SOYA.map((code, index) => ({ code, kind: kinds[index], status: statuses[index] ?? "発表" }));
const ORIGINAL = ["49", "09", "29", "29", "29", "29", "29", "29", "29", "29"] as const;
const follow = (state: LandslideUnitState, items: readonly Area[], time = "2020-06-22T23:30:00+09:00", extra: (xml: string) => string = (xml) => xml) =>
  send(state, F.soya, (xml) => extra(retime(time)(areas(items)(xml))));
const released = (kinds: readonly string[] = ORIGINAL) => soya(kinds, kinds.map(() => "解除"));
// 市町村等の Warning の中だけを書き換える（Head/Headline にも Kind があるため）。
const municipality = (edit: (warning: string) => string) => (xml: string) =>
  xml.replace(/<Warning type="気象警報・注意報（市町村等）">[\s\S]*?<\/Warning>/, edit);

describe("P3-UNIT-L-001 U-L reducer", () => {
  // contractBoundary: Q-ENUM の順と原子性、合法の縮退、coverage と実行場所（AC01）。
  it("P3-C10-T01 contractBoundary / AC01: first reason only, unchanged state, a legal empty cancel and the U-L route", () => {
    const base = emptyState();
    const now = clock(T0);
    const xml = fixtureXml(F.soya);
    const reject = (source: string, inputId?: string) => {
      const step = receive(base, decodeXml(source, inputId), now);
      expect(step.state).toBe(base);
      expect([step.intents, step.outcomes, step.displayChanges, step.diagnostics.length, step.decisions.length]).toEqual([[], [], [], 1, 1]);
      const result = step.decisions[0];
      return result.decision === "rejected" ? `${result.reason} ${result.subject}`.trim() : result.decision;
    };
    const editorial = (value: string) => xml.replace(/<EditorialOffice>[^<]*<\/EditorialOffice>/, value);
    const many = (count: number, kind: (index: number) => string) =>
      areas(Array.from({ length: count }, (_, index) => ({ code: String(1_000_000 + index), kind: kind(index) })))(xml);
    const noBody = xml.replace(/<Body[\s\S]*<\/Body>/, "");
    const cases: [string, string][] = [
      [editorial(""), "identityMissing"], [editorial("<EditorialOffice> </EditorialOffice>"), "identityMissing"],
      [editorial("<EditorialOffice>稚内地方気象台</EditorialOffice><EditorialOffice>旭川地方気象台</EditorialOffice>"), "identityInvalid"],
      [office("局".repeat(65))(xml), "identityInvalid"], [office("稚内\t気象台")(xml), "identityInvalid"],
      // 小数秒で 40 文字を超える ReportDateTime と、8 文字を超える InfoType の raw（保存する ReportRef の上限、Q-ENUM.identity）。
      [retime("2020-06-22T23:00:00.0000000000000000+09:00")(xml), `identityInvalid ${SUBJECT}`],
      [replaceTag("InfoType", "発表        ")(xml), `identityInvalid ${SUBJECT}`],
      [xml.replace("<Title>宗谷地方土砂災害警報・注意報</Title>", ""), `requiredStructureMissing ${SUBJECT}`],
      [replaceTag("InfoType", "不明")(xml), `requiredStructureInvalid ${SUBJECT}`],
      [xml.replace('<Warning type="気象警報・注意報（市町村等）">', '<Warning type="その他">'), `requiredStructureMissing ${SUBJECT}`],
      [noBody, `requiredStructureMissing ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Code>0121400</Code>", ""))(xml), `requiredStructureMissing ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Code>0121400</Code>", "<Code>01214A0</Code>"))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Code>0121400</Code>", `<Code>${"1".repeat(17)}</Code>`))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Code>0151100</Code>", "<Code>0121400</Code>"))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace(/<Kind>[\s\S]*?<\/Kind>/, ""))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace(/<Kind>[\s\S]*?<\/Kind>/, (kind) => kind + kind))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Status>発表</Status>", "<Status>不明</Status>"))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [municipality((warning) => warning.replace("<Code>49</Code>", "<Code>4</Code>"))(xml), `requiredStructureInvalid ${SUBJECT}`],
      [many(257, () => "29"), `requiredStructureInvalid ${SUBJECT}`],
      [many(9, (index) => String(50 + index)), `requiredStructureInvalid ${SUBJECT}`],
      // Head/InfoType は 1 個の scalar（品質レビュー P2: 子要素や重複を取消と読まない）。
      [xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消<X/></InfoType>"), `requiredStructureInvalid ${SUBJECT}`],
      [xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType><InfoType>取消</InfoType>"), `requiredStructureInvalid ${SUBJECT}`],
      // 存在が妥当性より先（Q-ENUM.priorityRule）: Kind の 2 個より区域の code の欠落。
      [municipality((warning) => warning.replace(/<Kind>[\s\S]*?<\/Kind>/, (kind) => kind + kind).replace("<Code>0151100</Code>", ""))(xml),
        `requiredStructureMissing ${SUBJECT}`],
    ];
    expect(cases.map(([source]) => reject(source))).toEqual(cases.map(([, reason]) => reason));
    // P4-L48-AC05 (1): 本文の無い「発表」は、出ているレベル 4 を消さない。
    const shown = send(base, F.soya).state, bodiless = receive(shown, decodeXml(retime("2020-06-22T23:30:00+09:00")(noBody)), clock(T0 + HOUR / 2));
    expect(bodiless.state).toBe(shown);
    expect([bodiless.displayChanges, bodiless.intents]).toEqual([[], []]);
    // 保存する inputId の上限（64 文字）を超える入力は identityInvalid（共通の封筒の検査で断るので subject は空、P3-VM-AC08）。64 単位の官署と 64 文字の inputId は合法。
    expect(reject(xml, "i".repeat(65))).toBe("identityInvalid");
    expect(receive(base, decodeXml(office("局".repeat(64))(xml), "i".repeat(64)), now).decisions[0].decision).toBe("changed");
    // 合法: Body/Warning の無い取消（synthetic_VPWW56_cancel）。
    expect(shape(send(base, F.cancel))).toEqual([[SUBJECT, "changed", "revisionOnly"]]);

    expect([classifyHeadType("VPWW56"), placeOfHeadType("VPWW56")]).toEqual([{ status: "ready", unit: "U-L" }, "deferred"]);
    // 一入力は U-L だけへ届き、同じ deferred の U-F の state は同じ参照のまま。
    const owner = restoreOwner({ runId: "run", place: "deferred", clock: now, restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } },
      linkedUnitTable, linkedUnitCodecs).state;
    const material = decodeFixture(F.soya);
    const routed = receiveOwner(owner, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, now, linkedUnitTable);
    expect(routed.changedUnits).toEqual(["U-L"]);
    expect(routed.state.units["U-F"]).toBe(owner.units["U-F"]);
  });

  // acceptance: 官署の current（AC02）。続報は試験内で 15_16_01 の市町村等を書き換えて作る。
  it("P3-C10-T02 acceptance / AC02: office current from the municipality warning, replacement, release, unknown codes and operations", () => {
    const first = send(emptyState(), F.soya);
    const record = recordOf(first.state)!;
    expect(shape(first)).toEqual([[SUBJECT, "changed", "semantic"]]);
    expect(record).toMatchObject({ office: "稚内地方気象台", effective: "active", title: "宗谷地方土砂災害警報・注意報", truncated: false,
      retainUntil: T0 + 48 * HOUR });
    expect(groups(record)).toEqual([["49", 4, 1], ["09", 3, 1], ["29", 2, 8]]);
    expect(record.effective === "active" && record.kinds.flatMap((group) => group.areas)).toEqual([SOYA[0], SOYA[1], ...SOYA.slice(2)]);
    // P4-TLT-AC07: 区域の名前は受信の結果にも載せない。画面の値は code だけで、名前は画面の表がその code から引く。
    expect(toLandslideView(first.state).currents[0].kinds.slice(0, 2).map((group) => group.areas.map((code) => areaName("weatherCity", code)))).toEqual([["稚内市"], ["猿払村"]]);
    expect(first.outcomes).toMatchObject([{ kind: "accepted", subjects: [{ subject: SUBJECT }] }]);
    expect(first.outcomes[0].subjects[0].facts).toEqual({ office: "稚内地方気象台", effective: "active" });
    expect("areaNames" in JSON.parse(JSON.stringify(landslideUnitCodec.encode(first.state))).currents[0]).toBe(false);

    // 猿払村の引下げ（semantic）、事実の同じ新しい報（revisionOnly）。新しい報は官署の事実を全部置き換える。
    const lowered = follow(first.state, soya(["49", ...Array(9).fill("29")]));
    expect([shape(lowered), groups(recordOf(lowered.state))]).toEqual([[[SUBJECT, "changed", "semantic"]], [["49", 4, 1], ["29", 2, 9]]]);
    const same = follow(first.state, soya(ORIGINAL));
    expect([shape(same), recordOf(same.state)!.source.reportDateTimeRaw]).toEqual([[[SUBJECT, "changed", "revisionOnly"]],
      "2020-06-22T23:30:00+09:00"]);
    const fewer = follow(first.state, soya(["49", "09"]).slice(0, 2));
    expect(groups(recordOf(fewer.state))).toEqual([["49", 4, 1], ["09", 3, 1]]);
    // 全区域の解除（Status を解除にし Kind/Code を残す）は ended、記録の無い官署への解除は watermark だけの ended。
    const ended = follow(first.state, released());
    expect([shape(ended), recordOf(ended.state)!.effective, toLandslideView(ended.state).currents]).toEqual([[[SUBJECT, "changed", "semantic"]],
      "ended", []]);
    expect("kinds" in recordOf(ended.state)!).toBe(false);
    const other = "normal/VPWW56/旭川地方気象台";
    const watermark = follow(first.state, released(), undefined, office("旭川地方気象台"));
    expect([shape(watermark), recordOf(watermark.state, other)?.effective, recordOf(watermark.state)]).toEqual([[[other, "changed", "revisionOnly"]],
      "ended", record]);
    expect(watermark.displayChanges).toEqual([]);
    // 表に無い 2 桁の code は level null の active（fail-bright）で、group の順は 3 の直後。
    const unknown = follow(first.state, soya(["49", "09", "59", ...Array(7).fill("29")]));
    expect(groups(recordOf(unknown.state))).toEqual([["49", 4, 1], ["09", 3, 1], ["59", null, 1], ["29", 2, 7]]);
    // 別の官署の報は稚内地方気象台の記録を変えない。訓練の報は区分を交差しない。
    const asahikawa = send(first.state, F.soya, office("旭川地方気象台"));
    expect([asahikawa.state.currents.length, recordOf(asahikawa.state)]).toEqual([2, record]);
    const training = send(first.state, F.soya, status("訓練"));
    expect([shape(training), recordOf(training.state)]).toEqual([[["training/VPWW56/稚内地方気象台", "changed", "semantic"]], record]);
    expect(recordOf(training.state, "training/VPWW56/稚内地方気象台")).toMatchObject({ operation: "training", effective: "active" });
  });

  // acceptance: 版・取消・期限（AC03）。
  it("P3-C10-T03 acceptance / AC03: revisions, office-scoped cancel, the 48 h retention and late reports", () => {
    const first = send(emptyState(), F.soya);
    // 同じ版の重複と食い違い（先着を保ち WARN、官署に後着の報の未確認の印、P3-VM-AC03・AC04）。新しい版の採用で印は外れる。
    const duplicate = send(first.state, F.soya);
    expect([shape(duplicate), duplicate.state, duplicate.diagnostics]).toEqual([[[SUBJECT, "unchanged", "duplicate"]], first.state, []]);
    const conflict = send(first.state, F.soya, areas(soya(["49", ...Array(9).fill("29")])));
    const { unconfirmed: mark, ...held } = recordOf(conflict.state)!;
    expect([shape(conflict), held, mark?.inputId, conflict.diagnostics]).toEqual([[[SUBJECT, "unchanged", "stale"]], recordOf(first.state),
      conflict.diagnostics[0]?.inputId, [{ level: "WARN", component: "landslide", reason: "landslideRevisionConflict", inputId: expect.any(String), unit: "U-L" }]]);
    expect([roundTrip(conflict.state), recordOf(send(conflict.state, F.correction).state)?.unconfirmed]).toEqual([expect.objectContaining({
      kind: "restored", state: expect.objectContaining({ currents: conflict.state.currents }) }), undefined]);
    // 同じ版の訂正は InfoType の優先で採用する。取消は官署だけを cancelled にし、前の事実を戻さない。
    const corrected = send(first.state, F.correction);
    expect(shape(corrected)).toEqual([[SUBJECT, "changed", "revisionOnly"]]);
    const cancelled = send(corrected.state, F.cancel);
    expect([shape(cancelled), recordOf(cancelled.state)]).toEqual([[[SUBJECT, "changed", "semantic"]], { subject: SUBJECT, operation: "normal",
      office: "稚内地方気象台", source: expect.objectContaining({ infoTypeRaw: "取消" }), retainUntil: T0 + 48 * HOUR, effective: "cancelled",
      notice: expect.objectContaining({ kinds: ["cancel"] }) }]); // P3-NL-AC02 (2): 系列の記録に通知の印
    // 取消以前の版は stale で復活しない。取消より新しい発表は新しい報として採用し active に戻す（activated）。
    for (const name of [F.soya, F.correction]) expect(shape(send(cancelled.state, name))).toEqual([[SUBJECT, "unchanged", "stale"]]);
    const again = follow(cancelled.state, soya(ORIGINAL));
    expect([shape(again), recordOf(again.state)?.effective, again.intents.map((item) => item.transition)]).toEqual([
      [[SUBJECT, "changed", "semantic"]], "active", ["activated", "activated"]]);
    // 記録の無い官署への取消は記憶だけで鳴らない。
    const memory = send(emptyState(), F.cancel);
    expect([recordOf(memory.state)?.effective, memory.intents]).toEqual(["cancelled", []]);

    // 期限の来ていない deadline 入力は同じ state 参照と空の結果。
    const idle = tick(first.state, T0 + 30_000);
    expect([idle.state, idle.decisions, idle.outcomes, idle.displayChanges, idle.diagnostics]).toEqual([first.state, [], [], [], []]);
    expect(idle.state).toBe(first.state);
    // inactive は元報 +48 時間で黙って除き（P4-L48-AC02）、active は +48 時間で事実を持たない expired の記憶（元報 +54 時間）に移す（通知しない、P3-EF-AC05）。
    const ending = follow(first.state, released(), "2020-06-22T23:00:01+09:00").state;
    const end = T0 + 1_000 + 48 * HOUR;
    expect(recordOf(tick(ending, end - 60_000).state)?.effective).toBe("ended");
    expect(tick(ending, end).state.currents).toEqual([]);
    const kept = tick(first.state, T0 + 48 * HOUR - 60_000);
    expect(recordOf(kept.state)?.effective).toBe("active");
    const expired = tick(kept.state, T0 + 48 * HOUR);
    expect([expired.state.currents.map((item) => [item.subject, item.effective, item.retainUntil]), expired.intents, expired.outcomes,
      expired.displayChanges.map((item) => [item.subject, item.after])]).toEqual([[[SUBJECT, "expired", T0 + 54 * HOUR]], [], [], [[SUBJECT, null]]]);
    // P4-L48-AC05 (2): 1 つの官署の期限は、発表が 1 時間遅い隣の官署の警報も解除の記憶も消さない。
    const neighbour = "normal/VPWW56/旭川地方気象台", later = office("旭川地方気象台");
    const both = follow(first.state, soya(ORIGINAL), "2020-06-23T00:00:00+09:00", later).state;
    const memories = follow(ending, released(), "2020-06-23T00:00:01+09:00", later).state;
    expect([both, memories].map((state) => tick(state, recordOf(state)!.retainUntil).state.currents.map((item) => [item.subject, item.effective])))
      .toEqual([[[SUBJECT, "expired"], [neighbour, "active"]], [[neighbour, "ended"]]]);
    // 取消の記憶がある間は、7 時間後に届いた古い発表を断る。記憶は 48 時間ちょうどで消える（P4-L48-AC02）。
    expect(shape(send(tick(cancelled.state, T0 + 7 * HOUR).state, F.soya, undefined, T0 + 7 * HOUR))).toEqual([[SUBJECT, "unchanged", "stale"]]);
    expect(recordOf(tick(cancelled.state, T0 + 48 * HOUR - 60_000).state)?.effective).toBe("cancelled");
    const forgotten = tick(cancelled.state, T0 + 48 * HOUR).state;
    expect(forgotten.currents).toEqual([]);
    // 記録の無い官署の境（P4-L48-AC01）: 発表から 48 時間の 1 ミリ秒前は警報になり、ちょうどと 1 分後は active にならず鳴らない。
    expect(recordOf(send(forgotten, F.soya, undefined, T0 + 48 * HOUR - 1).state)).toMatchObject({ effective: "active", retainUntil: T0 + 48 * HOUR });
    for (const after of [0, 60_000]) {
      const late = send(forgotten, F.soya, undefined, T0 + 48 * HOUR + after);
      expect([shape(late), late.intents, late.displayChanges]).toEqual([[[SUBJECT, "changed", "revisionOnly"]], [], []]);
      expect(late.state).toBe(forgotten);
    }
    // 到着の時点で期限を過ぎた解除の報は採用して同じ reduce で回収する（記録を消し、鳴らさない）。
    const overdue = follow(first.state, released(), "2020-06-23T00:00:00+09:00");
    const due = send(first.state, F.soya, (xml) => retime("2020-06-23T00:00:00+09:00")(areas(released())(xml)), T0 + 49 * HOUR + 60_000);
    expect(overdue.intents.length).toBe(0); // P3-WN-AC08 (2): 解除は作らない（Q-WN-EXISTING-TESTS (2)）
    expect([due.state.currents, due.intents, due.displayChanges.map((item) => [item.subject, item.after])]).toEqual([[], [], [[SUBJECT, null]]]);
    // 監査 F12（P3-FINAL-AC05）: 新しいが失効済みの解除で、まだ有効な旧 active を消す今の意味を保ち、保存の対象として世代を進める（+1 に限らない）。
    expect(due.state.persistence.currentGeneration).toBeGreaterThan(first.state.persistence.currentGeneration);
    // 最終の状態に記録が無いので accepted に載せず currentEstablished は null（D-VANISHED=A、P3-OPCAP-AC02）。
    expect([due.outcomes.flatMap((item) => item.subjects), due.decisions[0]]).toEqual([[],
      expect.objectContaining({ decision: "changed", change: "semantic", currentEstablished: null })]);
    // K3 の残存リスク (3)（P3-OPCAP-AC03）: 続報の pending が生きている間に届いた期限切れの新しい解除は、その pending を全部撤回する。
    // 製品の受け口は受ける前に手元の期限を当てるので、続報は期限切れの記憶に替わっている（P4-L48-AC09）。
    const lateAt = T0 + 49 * HOUR;
    let owner = restoreOwner({ runId: "run", place: "deferred", clock: clock(T0), restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const deliver = (reportMs: number, items: readonly Area[], now: number) => {
      const material = decodeFixture(F.soya, (xml) => retime(iso(reportMs))(areas(items)(xml)));
      owner = receiveOwner(owner, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, clock(now), linkedUnitTable).state;
      return owner.units["U-L"]!;
    };
    deliver(T0, soya(ORIGINAL), T0);
    const update = deliver(lateAt - 48 * HOUR - 20_000, soya(["39", ...Array(9).fill("29")]), lateAt - 30_000); // P3-WN-AC08: pending を作る続報はレベル 5（39）
    expect(pending(update).map((item) => item.channel)).toEqual(["desktop", "sound"]);
    const withdrawn = deliver(lateAt - 48 * HOUR - 10_000, released(), lateAt);
    expect([withdrawn.currents, withdrawn.intents]).toEqual([[], []]);
  });

  // contractBoundary: 容量と受信 1 回の費用（AC04）。境界入力は試験内で作る。
  it("P3-C10-T04 contractBoundary / AC04: 128/129 offices, eviction order, report bounds, pending and terminal budgets, no whole encode", () => {
    const now = T0 + HOUR;
    const seed = recordOf(send(emptyState(), F.soya).state)!;
    const officeOf = (index: number) => `官署${String(index).padStart(3, "0")}`;
    const officeRecord = (index: number, patch: Partial<{ operation: Operation; retainUntil: number; inactive: boolean }> = {}): LandslideCurrent => {
      const operation = patch.operation ?? "normal", name = officeOf(index), subject = `${operation}/VPWW56/${name}`;
      const reported = now - (200 - index) * 60_000;
      const source = { ...seed.source, operation, subject, reportDateTimeRaw: iso(reported) };
      return patch.inactive ? { subject, operation, office: name, source, retainUntil: patch.retainUntil ?? reported + 48 * HOUR, effective: "ended" }
        : { ...seed, subject, operation, office: name, source, retainUntil: patch.retainUntil ?? reported + 48 * HOUR };
    };
    const report = (name: string, mark = "通常") => decodeFixture(F.soya, (xml) => status(mark)(office(name)(retime(iso(now))(xml))));
    const filled = (values: readonly LandslideCurrent[]): LandslideUnitState => ({ ...emptyState(), currents: values });
    expect(receive(filled(Array.from({ length: 127 }, (_, index) => officeRecord(index))), report("N1"), clock(now)).diagnostics).toEqual([]);
    const full = Array.from({ length: 128 }, (_, index) => officeRecord(index));
    const pushed = receive(filled(full), report("N1"), clock(now));
    expect(pushed.diagnostics).toEqual([{ level: "INFO", component: "landslide", reason: "landslideCapacityEvicted", unit: "U-L", count: 1 }]);
    expect([pushed.state.currents.length, pushed.state.currents.includes(full[0])]).toEqual([128, false]);
    // 退去の順: (1) retainUntil を過ぎたもの → (2) inactive → (3) training/test → (4) normal の最古。capacityExceeded を返さない。
    let state = filled([officeRecord(0), officeRecord(1, { operation: "training" }), officeRecord(2, { inactive: true }),
      officeRecord(3, { retainUntil: now }), ...Array.from({ length: 124 }, (_, index) => officeRecord(index + 10))]);
    const evicted: string[] = [];
    for (const name of ["N2", "N3", "N4", "N5"]) {
      const before = state.currents.map((item) => item.subject);
      const step = receive(state, report(name), clock(now));
      expect(step.decisions[0].decision).toBe("changed");
      state = step.state;
      evicted.push(...before.filter((subject) => !state.currents.some((item) => item.subject === subject)));
    }
    expect(evicted).toEqual([officeRecord(3).subject, officeRecord(2).subject, officeRecord(1, { operation: "training" }).subject,
      officeRecord(0).subject]);
    // normal の active だけの満杯に training の報を受けたら、その記録自身を退去する（currents の参照と保存世代を変えない、通知しない）。
    const crowded = filled(full);
    const self = receive(crowded, report("T1", "訓練"), clock(now));
    expect([shape(self), self.intents, self.diagnostics]).toEqual([[["training/VPWW56/T1", "changed", "revisionOnly"]], [],
      [{ level: "INFO", component: "landslide", reason: "landslideCapacityEvicted", unit: "U-L", count: 1 }]]);
    // 自身の退去の結果は最終の状態の時制（P3-OPCAP-AC02）。
    expect([self.decisions[0], self.outcomes]).toEqual([expect.objectContaining({ currentEstablished: null }),
      [{ kind: "accepted", change: "revisionOnly", subjects: [] }]]);
    // 監査 F04-L（P3-OPCAP-AC01）: normal の ended の記録は training の受理で退去しない。training があればそれを退去する。
    const ended = officeRecord(900, { inactive: true }), drill = officeRecord(901, { operation: "training" });
    const withMemory = [ended, ...full.slice(1)];
    expect(receive(filled(withMemory), report("T3", "訓練"), clock(now)).state.currents).toBe(withMemory);
    const trainingIn = receive(filled([ended, drill, ...full.slice(2)]), report("T4", "訓練"), clock(now)).state.currents;
    expect([trainingIn.includes(ended), trainingIn.includes(drill), trainingIn.length]).toEqual([true, false, 128]);
    expect([self.state.currents, self.state.persistence]).toEqual([crowded.currents, crowded.persistence]);
    expect(self.state.currents).toBe(crowded.currents);
    // 退去を伴う受理は、記録の無い官署への解除（revisionOnly の形）でも decision と outcome が semantic。
    const release = receive(crowded, decodeFixture(F.soya, (xml) => office("N6")(retime(iso(now))(areas(released())(xml)))), clock(now));
    expect([shape(release), release.outcomes.map((item) => item.kind === "accepted" && item.change)]).toEqual([
      [["normal/VPWW56/N6", "changed", "semantic"]], ["semantic"]]);
    // 実不具合（品質レビュー P2）: current を残さない取消（自身の退去）も、その subject の pending を置き換える。
    const mixed = receive(filled(full.slice(0, 127)), report("T2", "訓練"), clock(now)).state;
    const evictedTraining = receive(mixed, report("N7"), clock(now)).state;
    expect([evictedTraining.currents.some((item) => item.operation === "training"), pending(evictedTraining).map((item) => item.subject)])
      .toEqual([false, expect.arrayContaining(["training/VPWW56/T2"])]);
    const withdrawn = receive(evictedTraining, decodeFixture(F.cancel, (xml) => status("訓練")(office("T2")(retime(iso(now))(xml)))), clock(now));
    expect(withdrawn.state.currents).toBe(evictedTraining.currents);
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる。
    expect(withdrawn.state.intents.filter((item) => item.subject === "training/VPWW56/T2")).toEqual([]);
    expect(withdrawn.state.persistence.currentGeneration).toBe(evictedTraining.persistence.currentGeneration + 1);

    // 一報の Item 256・Kind/Code の種類 8 は受ける（257・9 は T01）。title 128/129 文字と Kind の名前 32/33 文字の切り詰め。
    const wide = areas(Array.from({ length: 256 }, (_, index) => ({ code: String(1_000_000 + index), kind: String(50 + index % 8),
      name: index === 0 ? "名".repeat(33) : "名".repeat(32) })));
    const widest = recordOf(send(emptyState(), F.soya, wide).state);
    expect(groups(widest)).toEqual(Array.from({ length: 8 }, (_, index) => [String(50 + index), null, 32]));
    expect(widest).toMatchObject({ title: "宗谷地方土砂災害警報・注意報", truncated: true });
    expect(widest?.effective === "active" && widest.kinds[0].name).toBe("名".repeat(32));
    const titled = (length: number) => recordOf(send(emptyState(), F.soya, (xml) => xml.replace("<Title>宗谷地方土砂災害警報・注意報</Title>",
      `<Title>${"題".repeat(length)}</Title>`)).state);
    expect([titled(129), titled(128)]).toMatchObject([{ title: "題".repeat(128), truncated: true }, { title: "題".repeat(128), truncated: false }]);

    // pending 128/129 件と 131,072/131,073 byte（予約は delivery-growth.ts の deliveryGrowth、式を写さない）。
    const template = send(emptyState(), F.soya).intents[0];
    // P3-WN-AC08: レベル 4 は desktop だけなので、2 件（desktop＋sound）を作る境界はレベル 5（39）の報で見る。
    const loud = areas(soya(["39", ...ORIGINAL.slice(1)]));
    const seeded = (count: number, pad = 0): LandslideIntent[] => Array.from({ length: count }, (_, index) => ({ ...template, id: `seed-${index}`,
      subject: `normal/VPWW56/S${index}`, source: { ...template.source, subject: `normal/VPWW56/S${index}` },
      payload: { ...template.payload, body: index === 0 ? "x".repeat(1 + pad) : "x" }, createdAt: T0 - 1000, expiresAt: T0 + 179_000 }));
    const fits = send({ ...emptyState(), intents: seeded(126) }, F.soya, loud);
    expect([fits.intents.length, pending(fits.state).length, fits.diagnostics]).toEqual([2, 128, []]);
    const over = send({ ...emptyState(), intents: seeded(127) }, F.soya, loud);
    expect([over.intents.map((item) => item.channel), over.diagnostics]).toMatchObject([["desktop", "sound"], [{ reason: "notificationCapacityEvicted", count: 1 }]]);
    const bytesOf = (values: readonly LandslideIntent[]) => Buffer.byteLength(JSON.stringify(values));
    const fresh = send(emptyState(), F.soya, loud).intents;
    const pad = 131_072 - bytesOf([...seeded(10), ...fresh]) - [...seeded(10), ...fresh].reduce((sum, item) => sum + deliveryGrowth(item), 0);
    expect(pending(send({ ...emptyState(), intents: seeded(10, pad) }, F.soya, loud).state)).toHaveLength(12);
    const heavier = send({ ...emptyState(), intents: seeded(10, pad + 1) }, F.soya, loud);
    expect([heavier.intents.map((item) => item.channel), pending(heavier.state).length]).toEqual([["desktop", "sound"], 11]);
    // 新しい intent が容量で外れただけなら intent の配列を変えない（C9 の Q-C9-IMPL-AMEND(9)(e)）。
    const busy: LandslideUnitState = { ...emptyState(), intents: seeded(128) };
    const dropped = send(busy, F.soya, status("訓練"));
    expect([dropped.intents, dropped.diagnostics]).toEqual([[], [{ level: "INFO", component: "landslide", reason: "notificationCapacityEvicted",
      unit: "U-L", count: 1 }]]);
    expect(dropped.state.intents).toBe(busy.intents);
    // 配送の更新で attempts が 1 桁から 5 桁・nextAttemptAt の桁が増えても、予約の内側で decode が受ける。
    const budget = send({ ...emptyState(), intents: seeded(10, pad) }, F.soya, loud).state;
    const grown = reduceLandslideUnit(budget, { kind: "intentUpdate", clock: clock(T0), intentUpdate: pending(budget).map((item) => ({ ...item,
      attempts: 12_345, nextAttemptAt: T0 + 0.123456, disposition: "pending" as const, lossReason: null })) });
    expect(roundTrip(grown.state).kind).toBe("restored");

    // I-U-L.capacityMeasurement の同時最大状態（実例の最大）と、上限の文字列での上界。どちらも encode でき 2,097,152 byte 以下で decode が受ける。
    const real = budgetState(false), bound = budgetState(true);
    const sizes = [real, bound].map((item) => Buffer.byteLength(JSON.stringify(landslideUnitCodec.encode(item))));
    const one = (value: object) => Buffer.byteLength(JSON.stringify(value));
    console.info("P3-C10 capacity", JSON.stringify({ realPayload: sizes[0], contractReal: 293_040, boundPayload: sizes[1], contractBound: 1_400_044,
      realActive: one(seed), contractActive: 815, realEnded: one(recordOf(follow(emptyState(), released()).state)!), contractEnded: 402,
      realIntent: one(template), contractIntent: 882, boundRecord: one(bound.currents[0]), contractBoundRecord: 9_178,
      counts: [real.currents.length, real.currents.reduce((sum, item) => sum + (item.effective === "active" ? item.kinds.reduce((total, group) =>
        total + group.areas.length, 0) : 0), 0), real.intents.length, bound.intents.length] }));
    for (const item of [real, bound]) expect(roundTrip(item).kind).toBe("restored");
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2_097_152);
    // P3-UM-AC03 (6)・RES-09: 全部の記録に読み戻しの上限いっぱいの印と予算いっぱいの原文を足した上界も、広げた器の内で decode が受ける。
    expect(roundTrip({ ...bound, currents: withLongestMarks(bound.currents, "kindName", [], 131_072) }).kind).toBe("restored");

    // 保持上限付近で、受信 1 回は記録単位の加算だけ（state・配列・既存の記録を直列化しない）。
    const near = { ...real };
    receive(near, report("N9"), clock(now));
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      receive(near, report("N9"), clock(now));
      const whole = new Set<unknown>([near, near.currents, near.intents, ...near.currents, ...near.intents]);
      expect(stringify.mock.calls.filter(([value]) => whole.has(value))).toEqual([]);
    } finally { stringify.mockRestore(); }
  });

  // contractBoundary: I-U-L.persisted・I-U-L.decode、復元で intent を作らない（AC05）。
  it("P3-C10-T05 contractBoundary / AC05: one codec, persisted fields only, every decode check and restore without new intents", () => {
    let state = send(emptyState(), F.soya).state;
    state = send(state, F.kagawa, undefined, T0 + 1_000).state;
    state = send(state, F.cancel, office("旭川地方気象台"), T0 + 2_000).state;
    const payload = JSON.parse(JSON.stringify(landslideUnitCodec.encode(state))) as JsonValue;
    expect(Object.keys(payload as object).sort()).toEqual(["currents", "intents", "schemaVersion"]);
    expect(landslideUnitCodec.decode(payload)).toEqual({ kind: "restored", state: { ...state, contentRevision: 0,
      persistence: { kind: "saved", currentGeneration: 0, savedGeneration: 0, savedCapturedAt: null, savedAckAt: null, dirtySince: null } } });
    type Row = Record<string, unknown>;
    const value = payload as { currents: Row[]; intents: Row[] };
    const [active] = value.currents, [intent] = value.intents;
    const ended = value.currents.find((item) => item.effective === "ended")!;
    const source = active.source as Row;
    const kinds = active.kinds as Row[];
    const withActive = (patch: Row) => ({ ...value, currents: [{ ...active, ...patch }] });
    const group = (code: string, count: number, level: number | null = null) => ({ code, name: "x", level,
      areas: Array.from({ length: count }, (_, index) => String(1_000_000 + index)) });
    const many = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
    const invalid: [string, unknown][] = [
      ["schemaVersion", { ...value, schemaVersion: "p3-landslide-unit-v0" }],
      ["currents > 128", { ...value, currents: many(129, (index) => ({ ...active, office: `O${index}`, subject: `normal/VPWW56/O${index}`,
        source: { ...source, subject: `normal/VPWW56/O${index}` } })) }],
      ["duplicate subject", { ...value, currents: [active, active] }],
      ["subject and office", withActive({ office: "旭川地方気象台" })],
      ["subject and operation", withActive({ subject: "training/VPWW56/稚内地方気象台" })],
      ["office control character", withActive({ office: "稚内\t", subject: "normal/VPWW56/稚内\t", source: { ...source, subject: "normal/VPWW56/稚内\t" } })],
      ["office over 64", withActive({ office: "局".repeat(65), subject: `normal/VPWW56/${"局".repeat(65)}`,
        source: { ...source, subject: `normal/VPWW56/${"局".repeat(65)}` } })],
      ["inputId over 64", withActive({ source: { ...source, inputId: "i".repeat(65) } })],
      ["ReportDateTime over 40", withActive({ source: { ...source, reportDateTimeRaw: "2020-06-22T23:00:00.0000000000000000+09:00" } })],
      // P3-VM-AC08: Date.parse が読む形でも、受理（A1）の形でない ReportDateTime は読み戻さない（括弧の中を読み飛ばす）。
      ["ReportDateTime not the A1 form", withActive({ source: { ...source, reportDateTimeRaw: "Jun 22 2020 (\u0001)" },
        retainUntil: Date.parse("Jun 22 2020 (\u0001)") + 48 * 3_600_000 })],
      ["mark of another office", withActive({ unconfirmed: { ...source, subject: "normal/VPWW56/旭川地方気象台" } })],
      ["Serial over 10 digits", withActive({ source: { ...source, serialRaw: "12345678901" } })],
      ["InfoType", withActive({ source: { ...source, infoTypeRaw: "不明" } })],
      ["source family", withActive({ source: { ...source, family: "VPWW55" } })],
      ["source subject", withActive({ source: { ...source, subject: "normal/VPWW56/旭川地方気象台" } })],
      ["ended keeps facts", { ...value, currents: [{ ...ended, title: "x" }] }],
      ["ended retainUntil (the former 6 hours)", { ...value, currents: [{ ...ended, retainUntil: Date.parse(String((ended.source as Row).reportDateTimeRaw)) + 6 * HOUR }] }],
      ["active retainUntil", withActive({ retainUntil: Number(active.retainUntil) + 1 })],
      ["level and code", withActive({ kinds: [{ ...kinds[0], level: 3 }, ...kinds.slice(1)] })],
      ["group order", withActive({ kinds: [...kinds].reverse() })],
      ["duplicate group code", withActive({ kinds: [kinds[0], kinds[0]] })],
      ["inactive code group", withActive({ kinds: [group("00", 1)] })],
      ["no group", withActive({ kinds: [] })],
      ["empty group", withActive({ kinds: [group("59", 0)] })],
      ["groups over 8", withActive({ kinds: many(9, (index) => group(String(50 + index), 1)) })],
      ["areas over 256", withActive({ kinds: [group("59", 257)] })],
      ["area code over 16 bytes", withActive({ kinds: [{ ...group("59", 1), areas: ["1".repeat(17)] }] })],
      ["area code not digits", withActive({ kinds: [{ ...group("59", 1), areas: ["01214A0"] }] })],
      ["title over 128", withActive({ title: "x".repeat(129) })],
      ["kind name over 32", withActive({ kinds: [{ ...kinds[0], name: "x".repeat(33) }, ...kinds.slice(1)] })],
      ["pending > 128", { ...value, intents: many(129, (index) => ({ ...intent, id: `pending-${index}`, disposition: "pending" })) }],
      ["pending + delivery reserve > 131072 bytes", { ...value, intents: reserveOver(intent) }],
      ["attempts negative", { ...value, intents: [{ ...intent, attempts: -1 }] }],
      ["nextAttemptAt not finite", { ...value, intents: [{ ...intent, nextAttemptAt: null }] }],
      ["terminal intent (P3-NL-AC05)", { ...value, intents: [{ ...intent, disposition: "delivered" }] }],
      ["intent of another unit", { ...value, intents: [{ ...intent, unit: "U-N" }] }],
      ["intent domain", { ...value, intents: [{ ...intent, payload: { ...(intent.payload as Row), domain: "volcano" } }] }],
      ["intent subject form", { ...value, intents: [{ ...intent, subject: "normal/VYSE50/1", source: { ...(intent.source as Row), subject: "normal/VYSE50/1" } }] }],
    ];
    for (const [name, candidate] of invalid) expect(landslideUnitCodec.decode(candidate as JsonValue).kind, name).toBe("invalid");
    // 回収された記録の intent は期限まで残るので、state に残る subject との一致は求めない。
    expect(landslideUnitCodec.decode({ ...value, currents: [] } as JsonValue).kind).toBe("restored");
    // 受理が通す上限ちょうど（Item 256・Kind/Code 8 種類・title 128 文字・Kind の名前 32 文字）の記録は decode も通す。
    const widest = send(emptyState(), F.soya, (xml) => areas(Array.from({ length: 256 }, (_, index) => ({ code: String(10 ** 15 + index),
      kind: String(50 + index % 8), name: "名".repeat(33) })))(xml).replace("<Title>宗谷地方土砂災害警報・注意報</Title>", `<Title>${"題".repeat(129)}</Title>`));
    expect(roundTrip(widest.state).kind).toBe("restored");

    // 復元で intent を作らず、pending の期限を延ばさない。
    const restoredAt = T0 + 61_000;
    const restored = reduceLandslideUnit(emptyState(), { kind: "restore", persisted: landslideUnitCodec.encode(state), clock: clock(restoredAt) });
    expect(restored.intents).toEqual([]);
    expect(restored.state.intents).toEqual(state.intents.filter((item) => item.expiresAt > restoredAt));
    expect(restored.state.intents.length).toBeGreaterThan(0);
    // 鳴る前の待ちが残る系列には未通知の印が立つ（P4-NMK-AC04 (2)）。
    expect(restored.state.currents).toEqual(state.currents.map((item) => item.subject !== SUBJECT ? item : { ...item, notice: { ...item.notice, untold: true } }));
    expect(restored.outcomes).toMatchObject([{ kind: "recoveryApplied", scope: ["U-L"], coverage: [SUBJECT] }]);
  });

  // acceptance: Q-NOTICE の土砂分（AC07）。
  it("P3-C10-T06 acceptance / AC07: opportunities, the NOTICE-LEVELS=B table, replacement, title/body, intentUpdate, training and restart", () => {
    const first = send(emptyState(), F.soya);
    expect([levels(first), first.intents.map((item) => item.transition)]).toEqual([["desktop:warning", "sound:warning"], ["activated", "activated"]]);
    expect([first.intents[0].payload.title, first.intents[0].payload.body]).toEqual(["宗谷地方土砂災害警報・注意報",
      "レベル４土砂災害危険警報 1地域（新たに 稚内市） / レベル３土砂災害警報 1地域 / レベル２土砂災害注意報 8地域 / 宗谷地方にレベル４土砂災害危険警報を発表しています。土砂災害に厳重に警戒をしてください。"]);
    expect(first.intents.map((item) => [item.payload.domain, item.expiresAt - item.createdAt])).toEqual([["weather", 180_000], ["weather", 60_000]]);
    // 上がった区域の最大（P3-WN-AC08）: レベル5 critical・4 warning・表に無い code（十の位 5）は warning、レベル 3・2 と上がった区域の無い報（引下げ）は作らない。
    const raised = (kinds: readonly string[]) => levels(follow(first.state, soya(kinds)))[0];
    expect([raised(["49", "09", "39", ...Array(7).fill("29")]), raised(["49", "09", "49", ...Array(7).fill("29")]),
      raised(["49", "09", "09", ...Array(7).fill("29")]), raised(["49", "09", "59", ...Array(7).fill("29")]),
      raised(["49", "29", ...Array(8).fill("29")]), raised(["49", "59", ...Array(8).fill("29")])]).toEqual(["desktop:critical", "desktop:warning",
      undefined, "desktop:warning", undefined, undefined]);
    // 新しい区域だけの報（レベル2 の区域が増える）は作らない（P3-WN-AC08 (2)）。同じ事実の新しい報（revisionOnly）・重複でも作らない。
    const smaller = follow(first.state, soya(ORIGINAL).slice(0, 9)).state;
    expect(levels(follow(smaller, soya(ORIGINAL), "2020-06-22T23:40:00+09:00"))).toEqual([]);
    expect([follow(first.state, soya(ORIGINAL)).intents, send(first.state, F.soya).intents]).toEqual([[], []]);
    // 全解除・記録の無い官署や取消の記録への解除の報（inactiveAdoption）・ended への解除は作らない（P3-WN-AC08 (2)）。
    const ended = follow(first.state, released());
    expect([levels(ended), ended.intents]).toEqual([[], []]);
    const kagawa = send(emptyState(), F.kagawa);
    expect([levels(kagawa), kagawa.intents]).toEqual([[], []]);
    expect(levels(follow(send(emptyState(), F.cancel).state, released()))).toEqual([]);
    expect(follow(ended.state, released(), "2020-06-22T23:50:00+09:00").intents).toEqual([]);
    // 事実の同じ訂正は作らない（P3-WN-AC08 (2)、作者裁定 2026-11-01 の問い 2=A）。記憶だけの取消では作らない。取消は cancel。
    const corrected = send(first.state, F.correction);
    expect(corrected.intents).toEqual([]);
    expect(send(emptyState(), F.cancel).intents).toEqual([]);
    const cancel = send(first.state, F.cancel);
    expect(cancel.intents.map((item) => [item.transition, item.payload.level, item.payload.title, item.payload.body])).toEqual([
      ["cancelled", "cancel", "[取消] 宗谷地方土砂災害警報・注意報（23:00 発表）", "23:00 発表の宗谷地方土砂災害警報・注意報を取り消しました"],
      ["cancelled", "cancel", "[取消] 宗谷地方土砂災害警報・注意報（23:00 発表）", "23:00 発表の宗谷地方土砂災害警報・注意報を取り消しました"]]);
    // 置換（P3-C10-REPLACEMENT=A）: 同じ subject・channel の新しい intent は古い pending を、取消は対象 subject の全 pending を置き換える。
    // 39 への引上げ（P3-WN-AC08: critical の desktop＋sound、sound は 60,000 ms、spec:973）が :first の 2 件を置き換える。
    const raisedStep = follow(first.state, soya(["39", ...Array(9).fill("29")]), "2020-06-22T23:00:30+09:00"), replaced = raisedStep.state;
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる。
    expect([replaced.intents.map((item) => [item.channel, item.disposition, item.id === first.intents[0].id]), raisedStep.intents.map((item) => item.expiresAt - item.createdAt)])
      .toEqual([[["desktop", "pending", false], ["sound", "pending", false]], [180_000, 60_000]]);
    expect(pending(send(replaced, F.cancel, retime("2020-06-22T23:00:40+09:00")).state).map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    expect(send(first.state, F.soya, office("旭川地方気象台")).state.intents.slice(0, 2)).toEqual(first.state.intents);
    // intentUpdate: 既存 id だけを一括で更新し、保存世代を 1 つ進める。未知 id・同値は no-op。
    const [desktop] = first.intents;
    const updated = reduceLandslideUnit(first.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: [{ ...desktop,
      attempts: 1, nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null }, { id: "unknown", attempts: 1, nextAttemptAt: 0,
      disposition: "delivered", lastAttempt: null, replayed: false, expiresAt: 0, lossReason: null }] });
    expect([updated.state.persistence.currentGeneration, updated.decisions]).toMatchObject([first.state.persistence.currentGeneration + 1,
      [{ decision: "changed", change: "deliveryOnly" }]]);
    expect(reduceLandslideUnit(updated.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: { ...desktop, attempts: 1,
      nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null } }).state).toBe(updated.state);
    // 復元直後の続報は復元した記録との差で決める（同じ報は duplicate で鳴らさない、引下げは作らない）。訓練は desktop だけ。
    const restored = reduceLandslideUnit(emptyState(), { kind: "restore", persisted: landslideUnitCodec.encode(first.state),
      clock: clock(desktop.createdAt + 1) }).state;
    expect(send(restored, F.soya).intents).toEqual([]);
    expect(levels(follow(restored, soya(["49", ...Array(9).fill("29")])))).toEqual([]);
    expect(send(emptyState(), F.soya, status("訓練")).intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([
      ["desktop", "warning", "【訓練】宗谷地方土砂災害警報・注意報"]]);
  });

  // acceptance: P4-NTX-AC06（受入条件と P5-47）。
  it("P4-NTX-T07 acceptance / P4-NTX-AC06: the body names the municipalities the telegram says rose to level 4 or 5, and the record keeps neither name nor LastKind", () => {
    const NAMED: Readonly<Record<string, string>> = { "0121400": "稚内市", "0151100": "猿払村", "0151200": "浜頓別町" };
    // "49<09" は電文が前の区分 09 から「発表」と書く形、"49<" は前の区分の無い「発表」、"49" は「継続」。
    const said = (text: string) => { const [kind, last] = text.split("<"); return { kind, status: last == null ? "継続" : "発表", last: last === "" ? undefined : last ?? kind }; };
    const named = (...kinds: readonly string[]) => [...kinds, ...ORIGINAL.slice(kinds.length)].map((text, index): Area => ({ code: SOYA[index], area: NAMED[SOYA[index]] ?? "ほかの町", ...said(text) }));
    const body = (step: LandslideUnitStep) => step.intents[0]?.payload.body.split(" / 宗谷地方に")[0];
    const L5 = "レベル５土砂災害特別警報", L4 = "レベル４土砂災害危険警報", L3 = "レベル３土砂災害警報 1地域", first = send(emptyState(), F.soya);
    // 見本の電文そのまま。
    expect(body(first)).toBe(`${L4} 1地域（新たに 稚内市） / ${L3} / レベル２土砂災害注意報 8地域`);
    expect(body(follow(first.state, named("49", "49<09")))).toBe(`${L4} 2地域（新たに 猿払村） / レベル２土砂災害注意報 8地域`);
    // レベル 5 が続く間に、新しくレベル 4 になった所（前の区分が無い「発表」も）。レベル 4 から 5 に上がった所は、レベル 5 の後ろに付く。
    const top = follow(first.state, named("39<49", "09"));
    expect(body(top)).toBe(`${L5} 1地域（新たに 稚内市） / ${L3} / レベル２土砂災害注意報 8地域`);
    expect(body(follow(top.state, named("39", "49<09", "49<"), "2020-06-22T23:40:00+09:00")))
      .toBe(`${L5} 1地域 / ${L4} 2地域（新たに 猿払村、浜頓別町） / レベル２土砂災害注意報 7地域`);
    // P4-NTX-D-LASTKIND: 2026-09-21 13:53 の東京都の報（レベル 4・5 の所だけ）を空の状態で受ける。鳴るが、電文が「継続」と書く所は入らない。
    const tokyo = [["大島町", "39"], ["港区", "49<09"], ...["品川区", "大田区", "利島村", "新島村", "神津島村"].map((area) => [area, "49"])]
      .map(([area, text], index): Area => ({ code: SOYA[index], area, ...said(text) }));
    expect(body(follow(emptyState(), tokyo))).toBe(`${L5} 1地域 / ${L4} 6地域（新たに 港区）`);
    expect(body(follow(emptyState(), named("49<00")))).toBe(body(first));
    // 鳴るが名前の無い形: 全部「継続」、前の区分が同じか重い、前の区分が表に無い番号。
    for (const text of ["49", "49<49", "49<39", "49<99"]) {
      const silent = follow(emptyState(), named(text));
      expect([text, levels(silent), body(silent)]).toEqual([text, ["desktop:warning", "sound:warning"], `${L4} 1地域 / ${L3} / レベル２土砂災害注意報 8地域`]);
    }
    // 「継続」なら、前の区分が無くても、今より軽くても入らない。
    for (const last of [undefined, "09"])
      expect(body(follow(emptyState(), named("49").map((area) => area.area === "稚内市" ? { ...area, last } : area)))).toBe(`${L4} 1地域 / ${L3} / レベル２土砂災害注意報 8地域`);
    // 別表に無い番号 45 はレベル 4 と同じ段で鳴る。
    const unlisted = follow(first.state, named("49", "45<09").map((area) => area.kind === "45" ? { ...area, name: L4 } : area));
    expect([levels(unlisted), body(unlisted)]).toEqual([["desktop:warning", "sound:warning"],
      `${L4} 1地域 / ${L4} 1地域（新たに 猿払村） / レベル２土砂災害注意報 8地域`]);
    // 名前と前の区分は通知の本文だけが使う。
    const [full, bare] = [{ area: "猿払村" }, { area: "", last: undefined }].map((change) => receive(first.state, decodeXml(retime("2020-06-22T23:30:00+09:00")(
      areas(named("49", "49<09").map((entry) => entry.area === "猿払村" ? { ...entry, ...change } : entry))(fixtureXml(F.soya))), "same-input"), clock(T0)));
    expect(body(bare)).toBe(`${L4} 2地域（新たに （読めず）） / レベル２土砂災害注意報 8地域`);
    expect([bare.state.currents, toLandslideView(bare.state), bare.diagnostics]).toEqual([full.state.currents, toLandslideView(full.state), full.diagnostics]);
  });

  // contractBoundary: origin=recovery の入口（C16 発注 4b-1、P3-REC-AC12・P3-C10-N2・UNIT-ENTRANCE=A）。live と同じ意味を当てて intent を作らず、live なら
  // 新しい intent が置き換える古い pending は外す（4a の品質レビュー r0 の P2 と同じ形）。版が決まらない本文は印も WARN も置かずに noChange（owner が held にする、P3-REC-AC05 の (a)）。
  it("P3-C10-T10 contractBoundary / AC13: origin=recovery applies the meaning without intents and returns an undecided version untouched", () => {
    const state = send(emptyState(), F.soya).state, raise = (xml: string) => retime("2020-06-22T23:30:00+09:00")(areas(soya(["39", ...ORIGINAL.slice(1)]))(xml));
    const live = receive(state, decodeXml(raise(fixtureXml(F.soya))), clock(T0 + 30 * 60_000));
    const recovery = receive(state, decodeXml(raise(fixtureXml(F.soya)), "recovered", "recovery"), clock(T0 + 30 * 60_000));
    expect([shape(recovery), groups(recordOf(recovery.state)), state.intents.length, live.intents.length, recovery.intents, recovery.state.intents])
      .toEqual([shape(live), groups(recordOf(live.state)), 2, 2, [], []]);
    const unsure = receive(state, decodeXml(areas(soya(["49", ...Array(9).fill("29")]))(fixtureXml(F.soya)), "unsure", "recovery"), clock(T0));
    expect([unsure.state === state, shape(unsure), unsure.diagnostics, unsure.displayChanges]).toEqual([true, [[SUBJECT, "unchanged", "noChange"]], [], []]);
  });

  // acceptance: 取り直しで拾った引上げ（H27、P3-REC-AC10・P3-REC-D-N2-RAISE-4B=A）と payload の 2 欄の codec（P3-REC-AC12）。
  it("P3-REC-T15 acceptance (U-L): a raised office is one info per channel with the pair; the same rank or a noticed version gives nothing", () => {
    const now = clock(T0), raised = receive(emptyState(), decodeXml(fixtureXml(F.soya), "rec-soya", "recovery"), now).state;
    const noticed = recoveryNotices(emptyState(), raised, now);
    expect(noticed.intents.map((item) => [item.channel, item.payload.level, item.payload.title, "recovered" in item.payload && item.payload.reportDateTime]))
      .toEqual(["desktop", "sound"].map((channel) => [channel, "info", "宗谷地方土砂災害警報・注意報（23:00 発表）", recordOf(raised)?.source.reportDateTimeRaw]));
    expect(roundTrip(noticed)).toMatchObject({ kind: "restored", state: { intents: noticed.intents } });
    expect([recoveryNotices(raised, raised, now), recoveryNotices(emptyState(), noticed, now)]).toEqual([raised, noticed]);
  });

  // 実不具合の再発防止の型（C8 の Q-C8-IMPL-AMEND(1)(2) を U-L で）: owner を通した更新・保存・復元。
  // 終端記録の予算は無くなった（P3-NL-AC05 (2)）ので、終端の更新は intent を外して owner が採る。
  it("P3-C10-T04 contractBoundary / AC04: an owner terminal update removes its intent and pending at its budget survives save and restore", () => {
    const template = send(emptyState(), F.soya).intents[0];
    const old: LandslideIntent = { ...template, id: "old-pending", createdAt: T0 - 100_000, expiresAt: T0 + 80_000 };
    const now = clock(T0 + 1_000);
    const empty = restoreOwner({ runId: "run", place: "deferred", clock: now, restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } },
      linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-L": { ...emptyState(), intents: [old] } } };
    const updated = intentUpdateOwner(owner, "U-L", [{ ...old, attempts: 1, nextAttemptAt: now.wallTimeMs, disposition: "delivered", lossReason: null }], now,
      linkedUnitTable);
    expect(updated.adopted).toBe(true);
    expect(updated.state.units["U-L"]!.intents).toEqual([]);
    expect(roundTrip(updated.state.units["U-L"]!).kind).toBe("restored");
    // 予算いっぱいに受理した pending が、最長の配送の更新（attempts 16 桁・nextAttemptAt 25 文字）の後も保存・復元できる。
    let full = emptyState();
    for (let index = 0; index < 200; index++)
      full = send(full, F.soya, (xml) => office(`官署${index}`)(xml).replace(/<Headline>\s*<Text>[\s\S]*?<\/Text>/,
        `<Headline><Text>${"土".repeat(250)}</Text>`), T0 + index).state;
    expect(pending(full).length).toBeLessThan(128);
    const first = roundTrip(full);
    if (first.kind !== "restored") throw new Error("the admitted state does not decode");
    const grown = intentUpdateOwner({ ...empty, units: { ...empty.units, "U-L": first.state } }, "U-L", pending(first.state).map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
      disposition: index % 3 === 0 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-L"]!).kind).toBe("restored");
  });

  // contractBoundary（P3-VM-D-MISSING=A・AC04 の (b)）: Control/DateTime の無い報は手元の版を残して WARN（requiredStructureMissing）と時刻の無い印を付け、
  // その後の新しい版の採用でも印を外さず、取消の採用で外す。
  it("P3-VM-T02 contractBoundary / AC03,AC04: a report without Control/DateTime is held with a timeless mark that a newer adoption keeps and a cancel clears", () => {
    const first = send(emptyState(), F.soya);
    const timeless = send(first.state, F.soya, (xml) => xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*(<\/DateTime>)/, "$1$2"));
    expect([shape(timeless), timeless.diagnostics.map((item) => item.reason), recordOf(timeless.state)?.unconfirmed?.controlDateTimeRaw]).toEqual([
      [[SUBJECT, "unchanged", "stale"]], ["requiredStructureMissing"], ""]);
    const newer = send(timeless.state, F.correction);
    expect([shape(newer), recordOf(newer.state)?.unconfirmed?.controlDateTimeRaw]).toEqual([[[SUBJECT, "changed", "revisionOnly"]], ""]);
    expect(recordOf(send(newer.state, F.cancel).state)?.unconfirmed).toBeUndefined();
  });

  // 版の比較（P3-REVISION-ORDER-001）: 15_16_01 を t−60 秒の初報にし、同じ時刻 t（=T0）の Serial と InfoType だけを替えた報を当てる。
  const ordered = () => send(emptyState(), F.soya, (xml) => replaceTag("TargetDateTime", iso(T0 - 60_000))(retime(iso(T0 - 60_000))(xml))).state;
  const version = ([serial, infoType]: readonly [string, string]) =>
    decodeFixture(F.soya, (xml) => replaceTag("InfoType", infoType)(replaceTag("Serial", serial)(xml)));
  const verdict = (step: LandslideUnitStep) => step.decisions.map((item) => item.decision === "unchanged" ? item.reason : item.decision);

  // regression（監査 F02）: 同時刻の Serial 2 の発表・Serial 空の訂正・Serial 1 の取消は、6 順列とも、各手順の前に復元を挟んでも取消で終わる。
  it("P3-ORDER-T01 regression / AC02: the F02 triple ends in the Serial 1 cancel in all 6 orders, with and without a restore before each step", () => {
    const first = ordered();
    const reports = { A: version(["2", "発表"]), B: version(["", "訂正"]), C: version(["1", "取消"]) };
    // owner の復元と同じく、保存物（encode→JSON）を保存世代を引き継いだ state へ restore で戻す。
    const restart = (state: LandslideUnitState) => {
      const decoded = roundTrip(state);
      if (decoded.kind !== "restored") throw new Error("the saved state does not decode");
      const generation = state.persistence.currentGeneration;
      return reduceLandslideUnit({ ...emptyState(), persistence: { kind: "saved", currentGeneration: generation, savedGeneration: generation,
        savedCapturedAt: null, savedAckAt: null, dirtySince: null } }, { kind: "restore", persisted: landslideUnitCodec.encode(decoded.state),
        clock: clock(T0) }).state;
    };
    const finals = [false, true].flatMap((restarting) => ["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"].map((order) => [...order].reduce(
      (state, key) => receive(restarting ? restart(state) : state, reports[key as keyof typeof reports], clock(T0)).state, first)));
    expect(finals.map((state) => [recordOf(state)?.effective, recordOf(state)?.source.serialRaw, recordOf(state)?.source.infoTypeRaw,
      pending(state).map((item) => [item.channel, item.transition]), roundTrip(state).kind]))
      .toEqual(Array(12).fill(["cancelled", "1", "取消", [["desktop", "cancelled"], ["sound", "cancelled"]], "restored"]));
  });

  // contractBoundary（P3-VM-AC03 が P3-ORDER-AC01・AC03 を置き換えた）: 同じ時刻（Head と Control/DateTime が同じ）の 2 報は Serial と InfoType の
  // 順位で決めず、到着順によらない。取消は取消でない報に勝ち、中身（InfoType と事実）が同じなら duplicate、違えば先着を保って未確認の印を付ける。
  // acceptance: P3-WEATHER-NOTICE-001 の P3-WN-T08（AC08、H11 を U-L に当てる。H27-L4=A）と P4-NTS-T06（P4-NTS-AC08: レベル 4 の引上げと取消の音）。
  it("P3-WN-T08・P4-NTS-T06 acceptance / P3-WN-AC08・P4-NTS-AC08: levels 4 and 5 and every told cancel ring, levels 2-3, same-fact corrections and releases are silent", () => {
    const level = (kinds: readonly string[]) => areas(soya(kinds));
    const sent = (step: LandslideUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
    const first = send(emptyState(), F.soya);
    expect(sent(first)).toEqual(["desktop:warning", "sound:warning"]);
    expect(sent(send(emptyState(), F.soya, level(["39", ...ORIGINAL.slice(1)])))).toEqual(["desktop:critical", "sound:critical"]);
    // レベル 3・2 だけの引上げ・事実の同じ訂正・全区域の解除・記録の無い官署への解除は作らない。
    expect([follow(first.state, soya(["49", "09", "09", ...Array(7).fill("29")])), send(first.state, F.correction), follow(first.state, released()),
      send(emptyState(), F.kagawa)].map(sent)).toEqual([[], [], [], []]);
    // 取消は知らせる時はいつも desktop＋sound（レベル 3 だけで印が unattempted なら作らない）。
    expect([send(first.state, F.cancel), send(send(emptyState(), F.soya, level(["39", ...ORIGINAL.slice(1)])).state, F.cancel),
      send(send(emptyState(), F.soya, level(["09", ...Array(9).fill("29")])).state, F.cancel)].map(sent)).toEqual([["desktop:cancel", "sound:cancel"],
      ["desktop:cancel", "sound:cancel"], []]);
    // レベル 4 の音を届けた後にレベル 3 へ下がり、それから取り消された時も同じ。
    const heard = reduceLandslideUnit(first.state, { kind: "intentUpdate", clock: clock(T0 + 1_000), intentUpdate: first.intents.map((item) => ({ ...item,
      attempts: 1, disposition: "delivered", lossReason: null })) }).state;
    const lowered = follow(heard, soya(["09", ...Array(9).fill("29")]));
    expect([lowered, send(lowered.state, F.cancel, retime("2020-06-22T23:50:00+09:00"))].map(sent)).toEqual([[], ["desktop:cancel", "sound:cancel"]]);
    // 取り直しの H27 はレベル 4 も 5 も info の desktop＋sound、レベル 3 は作らない。
    const now = clock(T0), recovered = (kinds: readonly string[], id: string) => receive(emptyState(), decodeXml(level(kinds)(fixtureXml(F.soya)), id, "recovery"), now).state;
    const infos = (state: LandslideUnitState) => recoveryNotices(emptyState(), state, now).intents.map((item) => `${item.channel}:${item.payload.level}`);
    expect([infos(recovered(ORIGINAL, "r4")), infos(recovered(["39", ...ORIGINAL.slice(1)], "r5")), infos(recovered(["09", ...Array(9).fill("29")], "r3"))])
      .toEqual([["desktop:info", "sound:info"], ["desktop:info", "sound:info"], []]);
    // ヘルツ r0 の P2（P3-WN-AC08 (5) の置換は今のまま）: 通知を作らない全解除・引下げも、同じ subject の未配送の L5 の pending を外す。
    const loud = send(emptyState(), F.soya, level(["39", ...ORIGINAL.slice(1)])).state;
    // 続報は音の 60 秒より前に届ける（P4-L48-AC05 (3)。遅いと期限の回収が先に外し、何も確かめない）。
    const soon = (state: LandslideUnitState, items: readonly Area[]) => follow(state, items, "2020-06-22T23:00:30+09:00").state;
    expect([pending(loud).length, pending(soon(loud, released())), pending(soon(loud, soya(ORIGINAL)))]).toEqual([2, [], []]);
    expect([pending(first.state).length, pending(soon(first.state, released()))]).toEqual([2, []]);
    // 取り直しの知らせは、レベル 4 のままの続報の後も 2 件残り、60 秒ちょうどでは音だけが外れる。
    const told = soon(recoveryNotices(emptyState(), recovered(ORIGINAL, "r4-kept"), now), soya(ORIGINAL));
    expect([told, tick(told, T0 + 60_000).state].map((state) => pending(state).map((item) => `${item.channel}:${item.payload.level}`)))
      .toEqual([["desktop:info", "sound:info"], ["desktop:info"]]);
  });

  // ヘルツ・Opus r1 の P2: L5 が続く間、別の区域だけが変わる続報（猿払村の L3→L2 以外の区域が L2→L3）は、未配送の L5 の pending を外さない。
  it("P3-WN-T08 regression / P3-WN-AC08 (5): a follow-up that keeps the level-5 area keeps its pending, live and in a recovery shadow", () => {
    const loud = areas(soya(["39", ...ORIGINAL.slice(1)])), first = send(emptyState(), F.soya, loud).state;
    const other = soya(["39", "09", "09", ...Array(7).fill("29")]);
    const live = follow(first, other, "2020-06-22T23:00:30+09:00");
    expect([live.intents, pending(live.state).map((item) => [item.channel, item.payload.level])]).toEqual([[], [["desktop", "critical"], ["sound", "critical"]]]);
    const shadow = receive(first, decodeXml(retime("2020-06-22T23:00:30+09:00")(areas(other)(fixtureXml(F.soya))), "shadow", "recovery"), clock(T0 + 100));
    expect([shadow.intents, shadow.state.intents]).toEqual([[], first.intents]);
  });

  // 統合担当の決め（2026-11-01、P3-WEATHER-NOTICE-001 の r1）: 取り直しの H27 は operation ごとに 1 組。
  it("P3-WN-T08 acceptance / P3-WN-AC08 (6): the recovery raise is one info per operation", () => {
    const now = clock(T0), level = (kinds: readonly string[]) => areas(soya(kinds));
    const normal = receive(emptyState(), decodeXml(level(["39", ...ORIGINAL.slice(1)])(fixtureXml(F.soya)), "rn", "recovery"), now).state;
    const both = receive(normal, decodeXml(status("訓練")(level(ORIGINAL)(fixtureXml(F.soya))), "rt", "recovery"), now).state;
    expect(recoveryNotices(emptyState(), both, now).intents.map((item) => [item.operation, item.channel, item.payload.level, item.payload.title.startsWith("【訓練】")]))
      .toEqual([["normal", "desktop", "info", false], ["normal", "sound", "info", false], ["training", "desktop", "info", true]]);
    // P4-L48-AC05 (4): 受けた順によらず、レベル 5 の官署の題と本文で 1 組だけ。もう 1 つの官署は「ほか 1 府県」に数える（P4-ARN-AC04）。
    const five = level(["39", ...ORIGINAL.slice(1)])(fixtureXml(F.soya));
    const four = office("旭川地方気象台")(areas(soya(["49", "29"]).slice(0, 2))(fixtureXml(F.soya).replace("宗谷地方土砂", "上川・留萌地方土砂")));
    const title = "宗谷地方土砂災害警報・注意報（23:00 発表）", body = "レベル５土砂災害特別警報 1地域 / レベル３土砂災害警報 1地域 / レベル２土砂災害注意報 8地域 / ほか 1 府県";
    for (const order of [[five, four], [four, five]]) {
      const state = order.reduce((held, xml, index) => receive(held, decodeXml(xml, `order-${index}`, "recovery"), now).state, emptyState());
      expect([state.currents.length, recoveryNotices(emptyState(), state, now).intents.map((item) => [item.channel, item.subject, item.payload.title, item.payload.body])])
        .toEqual([2, [["desktop", SUBJECT, title, body], ["sound", SUBJECT, title, body]]]);
    }
  });

  // acceptance: P4-ARN-AC04。宗谷と石狩は番号の先頭 2 桁が同じ 01 なので、2 桁でまとめると 0 になる。
  it("P4-ARN-T03 acceptance / P4-ARN-AC04: the recovery info counts the other raised offices", () => {
    const now = clock(T0), one = "レベル４土砂災害危険警報 1地域 / レベル３土砂災害警報 1地域 / レベル２土砂災害注意報 8地域";
    // 石狩地方の市町村（札幌市・江別市ほか）に替えた写し。
    const ishikari = (xml: string) => office("札幌管区気象台")(areas(["0110000", "0121700", "0122400", "0123100", "0123400", "0123500", "0130300", "0130400"].map((code, index) =>
      ({ code, kind: ORIGINAL[index] })))(xml));
    const take = (state: LandslideUnitState, change: (xml: string) => string, id: string) => receive(state, decodeXml(change(fixtureXml(F.soya)), id, "recovery"), now).state;
    const infos = (state: LandslideUnitState) => recoveryNotices(emptyState(), state, now).intents.map((item) => [item.operation, item.channel, item.payload.body]);
    const pair = (body: string) => ["desktop", "sound"].map((channel) => ["normal", channel, body]);
    const soyaOnly = take(emptyState(), (xml) => xml, "soya");
    expect(infos(soyaOnly)).toEqual(pair(one));
    expect(infos(take(soyaOnly, ishikari, "ishikari"))).toEqual(pair(`${one} / ほか 1 府県`));
    // 知らせ済みの版と、運用区分の違う報は数えない。
    const noticed = take(recoveryNotices(emptyState(), soyaOnly, now), ishikari, "ishikari-2"), fresh = one.replace("8地域", "6地域");
    expect(recoveryNotices(emptyState(), noticed, now).intents.slice(2).map((item) => item.payload.body)).toEqual([fresh, fresh]);
    expect(infos(take(soyaOnly, (xml) => status("訓練")(ishikari(xml)), "ishikari-training"))).toEqual([...pair(one), ["training", "desktop", fresh]]);
  });

  it("P3-ORDER-T02 contractBoundary / P3-VM-AC03: at the same time a cancel wins, Serial is not compared and a differing InfoType is held with a mark", () => {
    const first = ordered();
    const rows: [readonly [string, string], readonly [string, string], "cancel" | "duplicate" | "held"][] = [
      [["9", "発表"], ["1", "訂正"], "held"], [["", "訂正"], ["1", "取消"], "cancel"], [["2", "発表"], ["1", "発表"], "duplicate"],
      [["", "発表"], ["1", "発表"], "duplicate"], [["01", "発表"], ["1", "発表"], "duplicate"]];
    for (const [one, other, result] of rows) for (const [early, late] of [[one, other], [other, one]] as const) {
      const step = receive(receive(first, version(early), clock(T0)).state, version(late), clock(T0));
      const record = recordOf(step.state), lateWins = result === "cancel" && late[1] === "取消";
      expect([verdict(step), step.diagnostics.map((item) => item.reason), [record?.source.serialRaw, record?.source.infoTypeRaw],
        record?.unconfirmed?.infoTypeRaw], `${early}→${late}`).toEqual([[result === "duplicate" ? "duplicate" : lateWins ? "changed" : "stale"],
        result === "held" ? ["landslideRevisionConflict"] : [], lateWins ? late : early, result === "held" ? late[1] : undefined]);
    }
  });
});

// I-U-L.capacityMeasurement の同時最大状態: 実例は全国の市町村等 1,772 区域を 64 官署に 15_16_01 の形（3 group）で配り、
// 上界（I-U-L.capacityReserve）は 128 官署を上限の長さの記録で満たす。どちらも pending と終端記録を byte の上限まで詰める。
function budgetState(bounded: boolean): LandslideUnitState {
  const seed = recordOf(send(emptyState(), F.soya).state)!;
  if (seed.effective !== "active") throw new Error("inactive seed");
  const wide = (length: number) => "\u0001".repeat(length);
  const digits = (index: number) => String(index).padStart(4, "0").replace(/\d/g, (digit) => "〇一二三四五六七八九"[Number(digit)]);
  const count = bounded ? 128 : 64;
  let code = 0;
  const currents = Array.from({ length: count }, (_, index): LandslideCurrent => {
    const operation: Operation = bounded ? "training" : "normal";
    const name = bounded ? `${"局".repeat(60)}${digits(index)}` : `官署${String(index).padStart(2, "0")}地方気象台`;
    const subject = `${operation}/VPWW56/${name}`;
    // 上界は読み戻しが受ける上限いっぱい（A1 の形の 40 文字、15 桁の retainUntil）の source と未確認の印（P3-VM-AC08）。
    const reportDateTimeRaw = bounded ? "0000-01-01T00:00:00.0000000000000000000Z" : seed.source.reportDateTimeRaw;
    const source = { inputId: "i".repeat(bounded ? 64 : 36), origin: bounded ? "recovery" as const : "live" as const, operation, family: "VPWW56", subject, reportDateTimeRaw,
      controlDateTimeRaw: reportDateTimeRaw,
      serialRaw: bounded ? "1234567890" : "", infoTypeRaw: bounded ? "訂正" : "発表" };
    const area = () => bounded ? String(10 ** 15 + code++) : String(1_000_000 + code++);
    // 実例: 1,772 = 44 官署×28 区域 + 20 官署×27 区域、49×1・09×1・29×残り。上界: level null の 8 group に 32 区域ずつ。
    const kinds = bounded ? Array.from({ length: 8 }, (_, group) => ({ code: String(50 + group), name: wide(32), level: null,
      areas: Array.from({ length: 32 }, area) }))
      : seed.kinds.map((group, at) => ({ ...group, areas: Array.from({ length: at < 2 ? 1 : (index < 44 ? 28 : 27) - 2 }, area) }));
    // P3-NL-AC15 (2): 上界は最長の通知の印も持つ。
    // P3-EF-AC10 (2): 上界は期限切れの保留の印（expiryPending）も持つ。
    return { ...seed, subject, operation, office: name, source, ...bounded ? { unconfirmed: { ...source }, notice: LONGEST_UNTOLD, expiryPending: true } : {},
      retainUntil: Date.parse(reportDateTimeRaw) + 48 * HOUR,
      title: bounded ? wide(128) : seed.title, kinds };
  });
  const intentBase = send(emptyState(), F.soya).intents[0];
  const sized = (index: number, disposition: LandslideIntent["disposition"]): LandslideIntent => ({ ...intentBase, id: `${intentBase.id}:${index}`,
    disposition, createdAt: T0, expiresAt: T0 + 180_000 });
  const bytes = (item: LandslideIntent) => Buffer.byteLength(JSON.stringify(item));
  const pendingIntents: LandslideIntent[] = [];
  let size = 2;
  for (let index = 0; pendingIntents.length < 128; index++) {
    const item = sized(index, "pending"), width = bytes(item) + (pendingIntents.length === 0 ? 0 : 1) + deliveryGrowth(item);
    if (size + width > 131_072) break;
    pendingIntents.push(item);
    size += width;
  }
  return { ...emptyState(), currents, intents: pendingIntents };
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
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-L restores failed and null pending with their fields and drops a started one", () => {
  // P3-WN-AC08: 2 件（desktop＋sound）を作るのはレベル 5 の報（レベル 4 は desktop だけ）。
  const issued = send(emptyState(), F.soya, areas(soya(["39", ...ORIGINAL.slice(1)])));
  expect(issued.intents.length).toBeGreaterThanOrEqual(2);
  expectRestoreStarted({ intents: [issued.intents[0], issued.intents[1]], make: (intents) => ({ ...issued.state, intents }),
    restore: (state, at) => reduceLandslideUnit(emptyState(), { kind: "restore", persisted: landslideUnitCodec.encode(state), clock: at }),
    markOf: (state, subject) => state.currents.find((item) => item.subject === subject)?.notice });
});

// P3-H27L-AC05（P3-H27L-D-UL-GUARD=A）: 取り直しの間に live で取消版の記録が容量で退去した官署は、unit の行が渡す open の記録と比べる。
it("P3-H27L-T04 regression / AC05: an office whose cancel was evicted during the candidate does not ring when its old L5 comes back at adoption", () => {
  const l5 = areas([{ code: "0121400", kind: "39" }]);
  const first = receive(emptyState(), decodeXml(l5(fixtureXml(F.soya))), clock(T0));
  const seed = recordOf(first.state);
  if (seed?.effective !== "active") throw new Error("稚内の L5 が active でない");
  const fill = (index: number): LandslideCurrent => {
    const name = `官署${String(index).padStart(3, "0")}`, subject = `normal/VPWW56/${name}`, reported = T0 - (200 - index) * 60_000;
    return { ...seed, subject, office: name, notice: undefined, source: { ...seed.source, subject, reportDateTimeRaw: iso(reported) }, retainUntil: reported + 48 * HOUR };
  };
  const open: LandslideUnitState = { ...first.state, currents: [...Array.from({ length: 127 }, (_, index) => fill(index)), seed] };
  const cancelled = receive(open, decodeFixture(F.cancel), clock(T0 + HOUR)).state;
  const live = receive(cancelled, decodeFixture(F.soya, (xml) => office("官署B")(retime(iso(T0 + HOUR))(xml))), clock(T0 + HOUR)).state;
  expect(recordOf(live)).toBeUndefined();
  const candidate = receive(live, decodeXml(l5(fixtureXml(F.soya)), "rec-1", "recovery"), clock(T0 + HOUR)).state;
  const adopted = linkedUnitTable["U-L"].recoveryNotices(open, candidate, { recoveryId: "r1", clock: clock(T0 + HOUR), basis: "verified", live, card: null });
  expect(recordOf(candidate)?.effective).toBe("active");
  expect(adopted.intents.filter((item) => "recovered" in item.payload)).toEqual([]);
});

// 受入条件 P4-RL-T01（表 §1.2 の U-L の行、P4-RL-AC02）: 表示から外れる差分の removal は消える所が付けた語。期限を過ぎて届いた解除を同じ reduce で回収したときは expired（P4-RL-D-LATE=B）。
it("P4-RL-T01 acceptance / P4-RL-AC02: U-L removals are evicted, expired (also clock-pending and late), cancelled and ended", () => {
  const removals = (step: LandslideUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.dueWallMs ?? null]] : []);
  const first = send(emptyState(), F.soya), now = T0 + HOUR, seed = recordOf(first.state)!;
  const full: LandslideUnitState = { ...emptyState(), currents: Array.from({ length: 128 }, (_, index): LandslideCurrent => {
    const name = `官署${String(index).padStart(3, "0")}`, subject = `normal/VPWW56/${name}`, reported = now - (200 - index) * 60_000;
    return { ...seed, subject, office: name, source: { ...seed.source, subject, reportDateTimeRaw: iso(reported) }, retainUntil: reported + 48 * HOUR };
  }) };
  const pushed = receive(full, decodeFixture(F.soya, (xml) => office("N1")(retime(iso(now))(xml))), clock(now));
  const late = send(first.state, F.soya, (xml) => retime("2020-06-23T00:00:00+09:00")(areas(released())(xml)), T0 + 49 * HOUR + 60_000);
  expect([
    removals(pushed),
    removals(tick(first.state, T0 + 48 * HOUR)),
    removals(reduceLandslideUnit(first.state, { kind: "deadline", clock: clock(T0 + 48 * HOUR), basis: "unverified" })), // P4-RL-D-CLOCK-PENDING
    removals(late),
    removals(send(first.state, F.cancel)),
    removals(follow(first.state, released())),
  ]).toEqual([
    [["normal/VPWW56/官署000", "evicted", null]],
    [[SUBJECT, "expired", T0 + 48 * HOUR]],
    [[SUBJECT, "expired", T0 + 48 * HOUR]],
    [[SUBJECT, "expired", null]],
    [[SUBJECT, "cancelled", null]],
    [[SUBJECT, "ended", null]],
  ]);
});

// 契約境界 P4-RL-T02 (c)（P4-RL-AC02 (3)、P4-RL-D-LATE=B）: 表示の期限を過ぎた記録への取消を receiveOwner から通すと、前置きの回収（reclaimDeadlineBeforeReceive）が
// 先に表示から外すので、取消の相手の subject の removal は expired のまま（取消の原因に置き換えない）。
it("P4-RL-T02 (c) contractBoundary / P4-RL-AC02 (3): a cancel after the display deadline leaves the reclaimed subject expired", () => {
  const restored = restoreOwner({ runId: "run", place: "deferred", clock: clock(T0), restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
    "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
  const material = decodeFixture(F.soya), cancel = decodeFixture(F.cancel);
  const live = receiveOwner(restored, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, clock(T0), linkedUnitTable).state;
  const late = receiveOwner(live, { runId: "run", inputId: cancel.inputId, result: { kind: "decoded", material: cancel } }, clock(T0 + 48 * HOUR), linkedUnitTable);
  expect(late.state.units["U-L"]?.currents.find((item) => item.subject === SUBJECT)?.effective ?? null).not.toBe("active");
  expect(late.displayChanges.filter((change) => change.subject === SUBJECT).map((change) => [change.before != null, change.after == null ? change.removal : "shown"]))
    .toEqual([[true, "expired"]]);
});

// 契約境界 P4-RL-AC02 (3)（品質レビューの P2 の 2、統合担当の決め 2026-11-22）: 期限を過ぎて届いた取消でも、時計が unverified で同じ reduce の回収が記録を消さないなら、
// 記録は cancelled のまま残り、removal は取消の cancelled（expired で上書きするのは実際に記録を消した回収だけ）。
it("P4-RL-AC02 (3) contractBoundary: a late same-time cancel under an unverified clock is cancelled while the record stays", () => {
  const first = send(emptyState(), F.soya).state;
  const late = reduceLandslideUnit(first, { kind: "receive", material: decodeFixture(F.cancel, retime("2020-06-22T23:00:00+09:00")), clock: clock(T0 + 49 * HOUR), basis: "unverified" });
  expect([recordOf(late.state)?.effective, late.displayChanges.map((change) => [change.subject, change.after == null ? change.removal : "shown"])])
    .toEqual(["cancelled", [[SUBJECT, "cancelled"]]]);
});

// 受入条件 P4-NQ-T02（P4-NQ-AC02、U-L）。続報は最初の報の受信から 60 秒より前に受ける（音の期限）。
it("P4-NQ-T02 acceptance / P4-NQ-AC02: a waiting level-5 notice stays when another area rises to level 4 and goes when level 5 ends", () => {
  const queued = (state: LandslideUnitState) => pending(state).map((item) => `${item.channel}:${item.payload.level}`);
  const first = send(emptyState(), F.soya, areas(soya(["39", ...ORIGINAL.slice(1)]))).state;
  const other = follow(first, soya(["39", "49", ...ORIGINAL.slice(2)]), "2020-06-22T23:00:20+09:00").state;
  expect(queued(other)).toEqual(["desktop:critical", "sound:critical", "desktop:warning", "sound:warning"]);
  expect(roundTrip(other)).toMatchObject({ kind: "restored", state: { intents: other.intents } });
  expect(queued(follow(other, soya(["49", "49", ...ORIGINAL.slice(2)]), "2020-06-22T23:00:40+09:00").state)).toEqual(["desktop:warning", "sound:warning"]);
  // 記録の期限の 10 秒前に届いたレベル 5 は、記録の期限切れで両方とも外れる。
  const late = send(emptyState(), F.soya, areas(soya(["39", ...ORIGINAL.slice(1)])), T0 + 48 * HOUR - 10_000).state;
  expect([queued(late), queued(tick(late, T0 + 48 * HOUR).state)]).toEqual([["desktop:critical", "sound:critical"], []]);
  // 満杯で退去した官署の同じ版を取り直しても、待っている重い通知だけが残り、保存を読み戻せる。
  const raise = (xml: string) => retime("2020-06-22T23:00:20+09:00")(areas(soya(["39", ...ORIGINAL.slice(1)]))(xml));
  const raised = send(send(emptyState(), F.soya).state, F.soya, raise).state, seed = recordOf(raised)!;
  const others = Array.from({ length: 127 }, (_, index): LandslideCurrent => {
    const name = `官署${String(index).padStart(3, "0")}`, subject = `normal/VPWW56/${name}`, reported = T0 + 30_000;
    return { ...seed, subject, office: name, source: { ...seed.source, subject, reportDateTimeRaw: iso(reported) }, retainUntil: reported + 48 * HOUR };
  });
  const live = receive({ ...raised, currents: [seed, ...others] }, decodeFixture(F.cancel, (xml) => office("N1")(retime(iso(T0 + 30_000))(xml))), clock(T0 + 30_000)).state;
  const taken = receive(live, decodeXml(raise(fixtureXml(F.soya)), "rec-raise", "recovery"), clock(T0 + 40_000)).state;
  const adopted = recoveryNotices(live, taken, clock(T0 + 40_000));
  expect([recordOf(live), recordOf(adopted)?.effective, queued(adopted)]).toEqual([undefined, "active", ["desktop:critical", "sound:critical"]]);
  expect(roundTrip(adopted)).toMatchObject({ kind: "restored", state: { intents: raised.intents } });
  // 1 つ前の版を取り直した後に、待っている重い通知を作った報をもう一度受けると、上がった区域がレベル 4 だけでも同じ ID の通知を足さない。
  const older = (xml: string) => retime("2020-06-22T23:00:10+09:00")(areas(soya(["39", ...ORIGINAL.slice(1)]))(xml));
  const newer = (xml: string) => retime("2020-06-22T23:00:20+09:00")(areas(soya(["39", "49", ...ORIGINAL.slice(2)]))(xml));
  const loud = send(send(emptyState(), F.soya).state, F.soya, newer).state, gone: LandslideUnitState = { ...loud, currents: others };
  const back = recoveryNotices(gone, receive(gone, decodeXml(older(fixtureXml(F.soya)), "rec-older", "recovery"), clock(T0 + 40_000)).state, clock(T0 + 40_000));
  const again = send(back, F.soya, newer, T0 + 50_000);
  expect([queued(back), again.intents, queued(again.state)]).toEqual([["desktop:critical", "sound:critical", "desktop:info", "sound:info"], [],
    ["desktop:critical", "sound:critical"]]);
  expect(roundTrip(again.state)).toMatchObject({ kind: "restored", state: { intents: again.state.intents } });
});

// contractBoundary: P4-NMK-T05（P4-NMK-AC04 (5)、2 巡目の指摘）。待ちの byte の際で、通常の官署を未通知の形で知らせるために、訓練の上がった官署が落ちない（5 つの分野の共通の足し方）。
it("P4-NMK-T05 contractBoundary / P4-NMK-AC04 (5): telling an untold office of one operation never costs another operation its raised office", () => {
  const now = clock(T0 + 200_000), told = send(emptyState(), F.soya).state, restored = reduceLandslideUnit(emptyState(), { kind: "restore", persisted: landslideUnitCodec.encode(told), clock: now }).state;
  const raise = (xml: string) => retime(iso(T0 + 60_000))(areas(soya(["39", ...ORIGINAL.slice(1)]))(xml)), take = (state: LandslideUnitState, xml: string, id: string) => receive(state, decodeXml(xml, id, "recovery"), now).state;
  const adopt = (length: number) => {
    const live: LandslideUnitState = { ...restored, intents: [{ ...told.intents[0], id: "~", subject: "normal/VPWW56/ほか", payload: { ...told.intents[0].payload, body: "x".repeat(length) }, createdAt: now.wallTimeMs, expiresAt: now.wallTimeMs + 180_000 }] };
    const next = recoveryNotices(live, take(take(live, raise(fixtureXml(F.soya)), "rec-normal"), status("訓練")(raise(fixtureXml(F.soya))), "rec-training"), now, live, "r");
    return JSON.stringify([...next.intents.slice(1).map((item) => `${item.operation} ${item.channel}`).sort(), recordOf(next)?.notice?.untold === true]);
  };
  const all = ["normal desktop", "normal sound", "training desktop"];
  expect([...new Set(Array.from({ length: 300 }, (_, index) => adopt(125_500 + index * 10)))].slice(0, 2)).toEqual([JSON.stringify([...all, false]), JSON.stringify([...all, true])]);
});
