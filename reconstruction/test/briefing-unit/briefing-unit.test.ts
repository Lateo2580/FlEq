import { describe, expect, it, vi } from "vitest";

import { LONGEST_NOTICE, expectRestoreStarted } from "../notice-ledger/notice-fixture";
import { withLongestMarks } from "../unreadable-mark/longest-mark";
import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type { BriefingCurrent, BriefingIntent, BriefingUnitState, BriefingUnitStep } from "../../contracts/p3-briefing-unit.types";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { classifyHeadType, placeOfHeadType } from "../../src/runtime/unit-coverage";
import { briefingUnitCodec, recoveryChanges, reduceBriefingUnit, toBriefingView } from "../../src/units/briefing/briefing-unit";
import {
  clock, control, decodeFixture as decodeFixtureRaw, decodeXml, emptyState, eventId, fixtureXml as fixtureXmlRaw, iso, observations, rainItem, receive,
  replaceTag, retime, send as sendRaw, serial, status, tags, tick, withoutHeadline,
} from "./briefing-fixture";

// P3-EF-AC09 (1) で記録雨（VPOA50 と情報タグが記録雨の VPBS50）は報ごと（EventID の全体）の subject になった。この file は系列の状態機械
// （版・取消・alias・相関・期限・容量）を見るので、fixture の EventID を「_」より前に揃え、同じ EventID の続報として送る（報ごとの subject と
// その対応は briefing-corpus と P3-EF-T06 が見る）。
const asSeries = (xml: string) => xml.replace(/<EventID>([^<_]+)_[^<]*<\/EventID>/, "<EventID>$1</EventID>");
const fixtureXml = (name: string) => asSeries(fixtureXmlRaw(name));
const decodeFixture = (name: string, transform: (xml: string) => string = (xml) => xml, inputId?: string) =>
  decodeFixtureRaw(name, (xml) => transform(asSeries(xml)), inputId);
const send = (state: BriefingUnitState, name: string, transform: (xml: string) => string = (xml) => xml, now?: number, monotonicMs?: number) =>
  sendRaw(state, name, (xml) => transform(asSeries(xml)), now, monotonicMs);

const HOUR = 3_600_000, SHORT = 2 * HOUR, LONG = 3 * HOUR;
const F = { k1: "phase6b_VPBS50_KJPTK202608221709_202608221709", k2: "phase6b_VPBS50_KJPTK202608221709_202608221717",
  k3: "phase6b_VPBS50_KJPTK202608221709_202608221727", correction: "synthetic_VPBS50_KJPTK_correction", kcancel: "synthetic_VPBS50_KJPTK_cancel",
  oa1: "phase6b_VPOA50_JPTK202608221709_202608221709", oa2: "phase6b_VPOA50_JPTK202608221709_202608221717", oacancel: "synthetic_VPOA50_JPTK_cancel",
  tc: "phase6b_VPOA50_JPTC202608221709_202608221709", sample: "82_01_01_260324_VPBS50", multi: "synthetic_VPBS50_multi",
  unknown: "synthetic_VPBS50_unknown-tag", empty: "synthetic_VPBS50_empty", fallback: "synthetic_VPBS50_fallback-tag", cancel: "synthetic_VPBS50_cancel",
  hjpna: "VPBS50_HJPNA202608270258", yjpna: "VPBS50_YJPNA202608270448", hjpnb: "VPBS50_HJPNB202608270308", yjpnb: "VPBS50_YJPNB202608270448",
  replayH: "test/fixtures/replay/VPBS50_HJPNB202608270458.xml" } as const;
const K = "normal/VPBS50/KJPTK202608221709", P = "normal/VPOA50/JPTK202608221709";
const KANAZAWA_H = "normal/VPBS50/HJPNB202608270308", KANAZAWA_Y = "normal/VPBS50/YJPNB202608270448";
const at = (value: string) => Date.parse(value);
const T0 = at("2026-08-22T17:09:00+09:00");
const shape = (step: BriefingUnitStep) => step.decisions.map((item) => [item.subject, item.decision,
  item.decision === "changed" ? item.change : item.decision === "unchanged" || item.decision === "rejected" ? item.reason : null]);
const channels = (step: BriefingUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}:${item.transition}`);
const pending = (state: BriefingUnitState, subject?: string) => state.intents.filter((item) => item.disposition === "pending"
  && (subject == null || item.subject === subject));
const recordOf = (state: BriefingUnitState, subject = K) => state.currents.find((item) => item.subject === subject);
const effective = (state: BriefingUnitState, subject = K) => recordOf(state, subject)?.effective ?? null;
const areasOf = (value: BriefingCurrent | undefined) => value?.effective === "active" ? value.items.map((item) => [item.kind,
  item.areas.map((area) => area.code)]) : value?.effective ?? null;
// 見える形の区域（無ければ null）。発生に隠れた区域は記録に残る（P4-BRIEFING-FORECAST-001）。
const shownAreas = (state: BriefingUnitState, subject: string) => {
  const value = toBriefingView(state).currents.find((item) => item.subject === subject);
  return value?.effective === "active" ? value.items.map((item) => [item.kind, item.areas.map((area) => area.code)]) : value?.effective ?? null;
};
const roundTrip = (state: BriefingUnitState) => briefingUnitCodec.decode(JSON.parse(JSON.stringify(briefingUnitCodec.encode(state))) as JsonValue);
const body = (edit: (part: string) => string) => (xml: string) => xml.replace(/<Body[\s\S]*<\/Body>/, edit);
const head = (edit: (part: string) => string) => (xml: string) => xml.replace(/<Head [\s\S]*<\/Head>/, edit);
// 合成の取消（InfoType 取消・Serial を進める）。
const cancelOf = (serialRaw: string) => (xml: string) => serial(serialRaw)(replaceTag("InfoType", "取消")(xml));

describe("P3-UNIT-B-001 U-B reducer", () => {
  // contractBoundary: Q-ENUM の順と原子性、合法の縮退、coverage と実行場所（AC01）。
  it("P3-C12-T01 contractBoundary / AC01: first reason only, unchanged state, a legal empty cancel and the U-B route", () => {
    const base = emptyState();
    const now = clock(T0);
    const reject = (source: string, headType = "VPBS50", inputId?: string) => {
      const step = receive(base, decodeXml(source, headType, inputId), now);
      expect(step.state).toBe(base);
      expect([step.intents, step.outcomes, step.displayChanges, step.diagnostics.length, step.decisions.length]).toEqual([[], [], [], 1, 1]);
      const result = step.decisions[0];
      return result.decision === "rejected" ? `${result.reason} ${result.subject}`.trim() : result.decision;
    };
    const xml = fixtureXml(F.k1), record = fixtureXml(F.oa1);
    const ids = (value: string) => xml.replace("<EventID>KJPTK202608221709</EventID>", value);
    const tag = (edit: (part: string) => string) => (source: string) => source.replace(/<Information type="情報タグ">[\s\S]*?<\/Information>/, edit);
    const kind = /<Kind>\s*<Name>情報タグ<\/Name>[\s\S]*?<\/Kind>/;
    const cases: [string, string, string?][] = [
      [ids(""), "identityMissing"], [ids("<EventID> </EventID>"), "identityMissing"],
      [ids("<EventID>KJPTK202608221709_1</EventID><EventID>KJPTK202608221709_2</EventID>"), "identityInvalid"],
      [eventId("K".repeat(41))(xml), "identityInvalid"], [eventId("ＫＪＰ")(xml), "identityInvalid"], [eventId("_202608221709")(xml), "identityInvalid"],
      [retime("2026-08-22T17:09:00.0000000000000000+09:00")(xml), `identityInvalid ${K}`],
      [replaceTag("InfoType", "発表        ")(xml), `identityInvalid ${K}`],
      [xml.replace("<Title>東京都気象防災速報（記録的短時間大雨）</Title>", ""), `requiredStructureMissing ${K}`],
      [replaceTag("InfoType", "不明")(xml), `requiredStructureInvalid ${K}`],
      [tag((part) => part.replace(kind, ""))(xml), `requiredStructureInvalid ${K}`],
      [tag((part) => part.replace(kind, (value) => value + value))(xml), `requiredStructureInvalid ${K}`],
      [tag((part) => part.replace("<Code>130010</Code>", "<Code>13001A</Code>"))(xml), `requiredStructureInvalid ${K}`],
      [tag((part) => part.replace("<Code>130010</Code>", "<Code>130010000</Code>"))(xml), `requiredStructureInvalid ${K}`],
      [tag((part) => part.replace("<Name>東京地方</Name>", "<Name>東京\u007f地方</Name>"))(xml), `requiredStructureInvalid ${K}`],
      [xml.replace("１７時、東京都北区", "１７時、\t東京都北区"), `requiredStructureInvalid ${K}`],
      // 存在が妥当性より先（Q-ENUM.priorityRule）: Kind の 2 個より区域の code の欠落。
      [tag((part) => part.replace(kind, (value) => value + value).replace("<Code>130010</Code>", ""))(xml), `requiredStructureMissing ${K}`],
      [record.replace(/<Information type="記録的短時間大雨情報（発表細分）">[\s\S]*?<\/Information>/, ""), `requiredStructureInvalid ${P}`, "VPOA50"],
      [record.replace("<Code>1</Code>", "<Code>2</Code>"), `requiredStructureInvalid ${P}`, "VPOA50"],
      [record.replace("<Condition>発表</Condition>", "<Condition>解除</Condition>"), `requiredStructureInvalid ${P}`, "VPOA50"],
    ];
    expect(cases.map(([source, , headType]) => reject(source, headType))).toEqual(cases.map(([, reason]) => reason));
    // 保存する inputId の上限（64 文字、「"」「\」を除く印字可能な ASCII）（共通の封筒の検査で断るので subject は空、P3-VM-AC08）。40 文字の EventID と 64 文字の inputId は合法。
    expect(reject(xml, "VPBS50", "i".repeat(65))).toBe("identityInvalid");
    expect(reject(xml, "VPBS50", 'in"put')).toBe("identityInvalid");
    expect(receive(base, decodeXml(eventId("~".repeat(40))(xml), "VPBS50", "i".repeat(64)), now).decisions[0].decision).toBe("changed");
    // 合法: Body・Headline の無い取消（記憶だけ、revisionOnly）。
    const bare = cancelOf("2")(xml).replace(/<Headline>[\s\S]*<\/Headline>/, "").replace(/<Body[\s\S]*<\/Body>/, "");
    expect(shape(receive(base, decodeXml(bare), now))).toEqual([[K, "changed", "revisionOnly"]]);

    expect([classifyHeadType("VPBS50"), classifyHeadType("VPOA50"), classifyHeadType("VPBS51"), placeOfHeadType("VPBS50"),
      placeOfHeadType("VPOA50")]).toEqual([{ status: "ready", unit: "U-B" }, { status: "ready", unit: "U-B" },
      { status: "notPorted", candidate: "U-B", reason: "S3: 配信開始時期未定" }, "deferred", "deferred"]);
    // 一入力は U-B だけへ届き、同じ deferred の U-F・U-L・U-R の state は同じ参照のまま。
    const owner = restoreOwner({ runId: "run", place: "deferred", clock: now, restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const material = decodeFixture(F.k1);
    const routed = receiveOwner(owner, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, now, linkedUnitTable);
    expect(routed.changedUnits).toEqual(["U-B"]);
    for (const unit of ["U-F", "U-L", "U-R"] as const) expect(routed.state.units[unit]).toBe(owner.units[unit]);
    // alias と予測の置換を伴う一入力も、入力の前の state を変えず一回の参照交換で適用する。
    const held = send(emptyState(), F.oa1).state;
    const frozen = structuredClone(held);
    const aliased = send(held, F.k1, undefined, T0 + 7);
    expect([held, effective(aliased.state, P), effective(aliased.state)]).toEqual([frozen, "aliased", "active"]);
  });

  // acceptance: 系列の current（AC02）。続報は試験内で書き換えて作る。
  it("P3-C12-T02 acceptance / AC02: facts of the series current, kinds, observations, replacement by the series and operations", () => {
    const sample = send(emptyState(), F.sample);
    const chiba = "normal/VPBS50/JPTE202309081000";
    expect(shape(sample)).toEqual([[chiba, "changed", "semantic"]]);
    expect(recordOf(sample.state, chiba)).toMatchObject({ headType: "VPBS50", series: "JPTE202309081000", effective: "active",
      title: "千葉県気象防災速報（線状降水帯発生）", editorialOffice: "銚子地方気象台", truncated: false,
      retainUntil: at("2023-09-08T10:19:00+09:00") + SHORT,
      items: [{ kind: "linearRainObserved", condition: "線状降水帯発生", areas: [{ code: "120010", name: "北西部" }, { code: "120020", name: "北東部" },
        { code: "120030", name: "南部" }] }] });
    const sampleRecord = recordOf(sample.state, chiba);
    expect(sampleRecord?.effective === "active" && sampleRecord.observations.map((item) => [item.part, item.areaName, item.label, item.value,
      item.unit, item.approximation, item.time])).toEqual(["北西部", "北東部", "南部"].map((name) => ["event", name, "線状降水帯発生", null, null,
      "unknown", "2023-09-08T10:10:00+09:00"]));
    // 記録雨の観測（値 120・以上・前１時間解析雨量）。系列の続報（Serial 1→2→3）は同じ記録を置き換える。
    const about = send(emptyState(), "82_01_02_250630_VPBS50").state.currents[0]; // P4-TSW-AC05 (4): 「約１００ミリ」
    expect(about.effective === "active" && about.observations.find((item) => item.areaName === "美幌町")).toEqual({ part: "precipitation", areaCode: "0154300", areaName: "美幌町",
      label: "前１時間解析雨量", value: 100, unit: "mm", approximation: "approx", time: "2023-07-13T13:10:00+09:00" });
    let state = send(emptyState(), F.k1).state;
    state = send(state, F.k2).state;
    const second = recordOf(state);
    expect(second?.effective === "active" && second.observations).toEqual([{ part: "precipitation", areaCode: "1311900", areaName: "板橋区",
      label: "前１時間解析雨量", value: 120, unit: "mm", approximation: "atLeast", time: "2026-08-22T17:00:00+09:00" }]);
    state = send(state, F.k3).state;
    expect([state.currents.length, recordOf(state)?.source.serialRaw]).toEqual([1, "3"]);
    // 複数の item（短時間大雪と記録的短時間大雨）、表に無い Condition と Condition の無い Kind は unknown、情報タグの無い報は items 空。
    const kinds = (name: string) => {
      const value = send(emptyState(), name).state.currents[0];
      return value.effective === "active" ? value.items.map((item) => [item.kind, item.condition]) : value.effective;
    };
    expect([kinds(F.multi), kinds(F.unknown), kinds(F.empty), kinds(F.fallback)]).toEqual([[["shortSnow", "短時間大雪"], ["recordRain", "記録的短時間大雨"]],
      [["unknown", "謎の現象"]], [["unknown", null]], []]);
    const snow = send(emptyState(), F.multi).state.currents[0];
    expect(snow.effective === "active" && snow.observations).toEqual([{ part: "snowfall", areaCode: "60026", areaName: "長浜市余呉町柳ケ瀬",
      label: "６時間の降雪深さ", value: 37, unit: "cm", approximation: "exact", time: "2024-01-24T06:00:00+09:00" }]);
    // 別の系列の報は記録を変えない。試験の報は区分を交差しない。
    const other = send(state, F.k1, eventId("KJPTK202608221800_202608221800"));
    expect([other.state.currents.length, recordOf(other.state)]).toEqual([2, recordOf(state)]);
    const test = send(state, F.k3, (xml) => serial("4")(status("試験")(xml)));
    expect([shape(test), recordOf(test.state), recordOf(test.state, "test/VPBS50/KJPTK202608221709")?.operation]).toEqual([
      [["test/VPBS50/KJPTK202608221709", "changed", "semantic"]], recordOf(state), "test"]);
    // label の元（EventName・type 属性・Property/Type）がどれも無い観測は、その観測だけを捨てて truncated にする（統合担当の決定、fail-bright）。
    const unlabeled = send(emptyState(), F.k1, body((part) => part.replace(/<Type>雨の実況<\/Type>/, "")
      .replace('type="前１時間解析雨量" unit="mm">100<', 'unit="mm">100<')));
    const unlabeledRecord = recordOf(unlabeled.state);
    expect([shape(unlabeled), unlabeledRecord?.effective === "active" && [unlabeledRecord.observations.map((item) => item.areaName),
      unlabeledRecord.truncated]]).toEqual([[[K, "changed", "semantic"]], [["板橋区"], true]]);
    // 非 BMP の文字で切る位置がサロゲートの組にかかる名前は、孤立したサロゲートを作らず切る（decode も通す）。
    const wide = send(emptyState(), F.k1, tags([{ condition: "記録雨", areas: [{ code: "130010", name: `あ${"𠮷".repeat(16)}` }] }])).state;
    const named = recordOf(wide);
    expect([named?.effective === "active" && named.items[0].areas[0].name, named?.effective === "active" && named.truncated, roundTrip(wide).kind])
      .toEqual([`あ${"𠮷".repeat(7)}`, true, "restored"]);
  });

  // acceptance: 版・取消・期限（AC03）。
  it("P3-C12-T03 acceptance / AC03: revisions, subject-scoped cancel, the TTL=B lifetimes, late reports and the final-state outcome", () => {
    const first = send(emptyState(), F.k1);
    // 同じ版の重複と食い違い（先着を保ち WARN、系列に後着の報の未確認の印、P3-VM-AC03・AC04）。
    const duplicate = send(first.state, F.k1);
    expect([shape(duplicate), duplicate.diagnostics, duplicate.state === first.state]).toEqual([[[K, "unchanged", "duplicate"]], [], true]);
    const conflict = send(first.state, F.k1, (xml) => xml.replace("猛烈な雨が降っており", "非常に激しい雨が降っており"));
    const { unconfirmed: mark, ...firstRecord } = recordOf(conflict.state)!;
    expect([shape(conflict), conflict.diagnostics, firstRecord, mark?.inputId]).toEqual([[[K, "unchanged", "stale"]],
      [{ level: "WARN", component: "briefing", reason: "briefingRevisionConflict", inputId: expect.any(String), unit: "U-B" }], recordOf(first.state),
      conflict.diagnostics[0]?.inputId]);
    // 同じ版の訂正は採用（事実が同じなので revisionOnly）。取消はその subject だけを cancelled にし、前の事実を戻さない。
    const third = send(send(first.state, F.k2).state, F.k3).state;
    expect(shape(send(third, F.correction))).toEqual([[K, "changed", "revisionOnly"]]);
    const withOther = send(third, F.tc, undefined, T0 + HOUR).state;
    const cancelled = send(withOther, F.kcancel, undefined, T0 + HOUR);
    expect([shape(cancelled), recordOf(cancelled.state)]).toEqual([[[K, "changed", "semantic"]], { subject: K, operation: "normal",
      headType: "VPBS50", series: "KJPTK202608221709", eventId: "KJPTK202608221709", source: expect.objectContaining({ infoTypeRaw: "取消" }),
      retainUntil: at("2026-08-22T17:27:00+09:00") + LONG, effective: "cancelled", notice: expect.objectContaining({ kinds: ["cancel"] }) }]); // P3-NL-AC02 (2)
    expect(recordOf(cancelled.state, "normal/VPOA50/JPTC202608221709")).toBe(recordOf(withOther, "normal/VPOA50/JPTC202608221709"));
    // 取消以前の版は stale で復活しない。取消より新しい発表は active に戻す（activated）。
    for (const name of [F.k1, F.k3]) expect(shape(send(cancelled.state, name, undefined, T0 + HOUR))).toEqual([[K, "unchanged", "stale"]]);
    const again = send(cancelled.state, F.k3, (xml) => serial("5")(retime("2026-08-22T17:40:00+09:00")(xml)));
    expect([shape(again), effective(again.state), again.intents.map((item) => item.transition)]).toEqual([[[K, "changed", "semantic"]],
      "active", ["activated", "activated"]]);
    // 記録の無い subject への取消は記憶だけで鳴らない（revisionOnly）。残っていた pending は置き換える（改訂1）。
    const memory = send(emptyState(), F.kcancel);
    expect([shape(memory), effective(memory.state), memory.intents]).toEqual([[[K, "changed", "revisionOnly"]], "cancelled", []]);
    const orphan = send({ ...emptyState(), intents: first.state.intents }, F.kcancel);
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる。
    expect([shape(orphan), orphan.intents, orphan.state.intents]).toEqual([[[K, "changed", "revisionOnly"]], [], []]);
    // held への採用は revisionOnly で currentEstablished は今回の報。
    const held = send(emptyState(), F.oa1);
    expect([shape(held), held.decisions[0].decision === "changed" && held.decisions[0].currentEstablished?.family]).toEqual([
      [[P, "changed", "revisionOnly"]], "VPOA50"]);

    // 期限（P3-C12-TTL=B）: 予測だけの記録は 3 時間、ほかは 2 時間、記憶は 3 時間。1 ms 前は残る。到来で見える記録は事実を持たない expired の記憶
    // （元報＋9 時間、P3-EF-AC05 (2)(3)）に移り、取消の記憶は黙って除く。
    const lifetimes = [send(emptyState(), F.yjpna).state, send(emptyState(), F.hjpna).state, memory.state];
    const ends = [at("2026-08-27T04:48:00+09:00") + LONG, at("2026-08-27T02:58:00+09:00") + SHORT, at("2026-08-22T17:27:00+09:00") + LONG];
    const memoryUntil = [at("2026-08-27T04:48:00+09:00") + 9 * HOUR, at("2026-08-27T02:58:00+09:00") + 9 * HOUR];
    expect(lifetimes.map((state, index) => [tick(state, ends[index] - 1).state.currents.length, tick(state, ends[index]).state.currents.map((item) =>
      [item.effective, item.retainUntil]), tick(state, ends[index]).intents.length])).toEqual([[1, [["expired", memoryUntil[0]]], 0],
      [1, [["expired", memoryUntil[1]]], 0], [1, [], 0]]);
    // regression: P4-BF-T06（P4-BF-AC06 (1)、見直しの候補 P5-31）。期限はその記録だけを終わらせ、10 分後に発表した発生は同じ値で残る。
    const twoRains = send(send(emptyState(), F.hjpna).state, F.hjpnb).state;
    const firstGone = tick(twoRains, ends[1]).state, bothGone = tick(firstGone, ends[1] + 600_000).state;
    expect([effective(firstGone, "normal/VPBS50/HJPNA202608270258"), recordOf(firstGone, KANAZAWA_H) === recordOf(twoRains, KANAZAWA_H),
      toBriefingView(firstGone).currents.map((item) => item.subject), bothGone.currents.map((item) => item.effective)]).toEqual(["expired", true,
      [KANAZAWA_H], ["expired", "expired"]]);
    // 期限の来ていない deadline 入力は同じ state 参照と空の結果。
    const idle = tick(first.state, T0 + 30_000);
    expect([idle.decisions, idle.intents, idle.outcomes, idle.displayChanges, idle.diagnostics, idle.state === first.state]).toEqual([[], [], [], [],
      [], true]);
    // 記憶が消えた後に遅れて届いた古い報（受理の時点で retainUntil+1 分）は stale で鳴らない。記録が無いか記憶だけの subject への
    // 遅着も参照と保存世代を変えない。
    const forgotten = tick(memory.state, ends[2]).state;
    const late = send(forgotten, F.k1, undefined, T0 + SHORT + 60_000);
    expect([shape(late), late.intents, late.displayChanges, late.state === forgotten]).toEqual([[[K, "unchanged", "stale"]], [], [], true]);
    const kept = send(memory.state, F.k3, (xml) => serial("4")(retime("2026-08-22T17:30:00+09:00")(xml)), at("2026-08-22T19:30:00+09:00"));
    expect([shape(kept), kept.state === memory.state]).toEqual([[[K, "unchanged", "stale"]], true]);
  });

  // acceptance: 予測の置換と alias（AC04、作者裁定 REPLACE=B・VPOA=A・COUNTERPART-CANCEL=B）。
  it("P3-C12-T04 acceptance / AC04: forecast replacement by observation and the VPOA50 alias, hold, release and counterpart cancel", () => {
    // 富山の実際の組: 発生 {西部} の後の予測 {東部,西部} は東部だけが見える。
    const toyama = send(send(emptyState(), F.hjpna).state, F.yjpna);
    expect(shownAreas(toyama.state, "normal/VPBS50/YJPNA202608270448")).toEqual([["linearRainPredicted", ["160010"]]]);
    // 金沢の実際の組: 発生 {加賀,能登} の後の予測 {能登} は見えず、通知しない。
    const kanazawa = send(send(emptyState(), F.hjpnb).state, F.yjpnb);
    expect([shape(kanazawa), shownAreas(kanazawa.state, KANAZAWA_Y), kanazawa.intents]).toEqual([[[KANAZAWA_Y, "changed", "revisionOnly"]], null, []]);
    // replay の金沢の組（予測→時刻をずらした発生）: 予測は replaced で、通知は発生の 1 件だけ。予測の pending は撤回する。
    const forecast = send(emptyState(), F.yjpnb);
    const replay = send(forecast.state, F.replayH);
    expect([effective(replay.state, KANAZAWA_Y), replay.intents.map((item) => item.subject), pending(replay.state, KANAZAWA_Y)]).toEqual([
      "replaced", [KANAZAWA_H, KANAZAWA_H], []]);
    // 発生の記録の期限の後に出た予測は残る。発生の取消・期限の後は、隠れていた予測が見える（P4-BF-T01・T03）。運用区分をまたいで置換しない。
    const expired = tick(send(emptyState(), F.hjpnb).state, at("2026-08-27T05:08:00+09:00")).state;
    expect(areasOf(recordOf(send(expired, F.yjpnb, undefined, at("2026-08-27T05:08:00+09:00")).state, KANAZAWA_Y))).toEqual([["linearRainPredicted", ["170020"]]]);
    const withdrawn = send(kanazawa.state, F.hjpnb, cancelOf("2"));
    expect([effective(withdrawn.state, KANAZAWA_H), shownAreas(withdrawn.state, KANAZAWA_Y)]).toEqual(["cancelled", [["linearRainPredicted", ["170020"]]]]);
    expect(shownAreas(tick(toyama.state, at("2026-08-27T04:58:00+09:00")).state, "normal/VPBS50/YJPNA202608270448"))
      .toEqual([["linearRainPredicted", ["160010", "160020"]]]);
    const crossed = send(send(emptyState(), F.hjpnb, status("訓練")).state, F.yjpnb);
    expect(areasOf(recordOf(crossed.state, KANAZAWA_Y))).toEqual([["linearRainPredicted", ["170020"]]]);

    // alias: VPOA50 → 7 ms 後に対応する VPBS50。VPOA50 は held→aliased、通知は VPBS50 の 1 件だけ。
    const held = send(emptyState(), F.oa1);
    expect([effective(held.state, P), held.intents, toBriefingView(held.state).currents]).toEqual(["held", [], []]);
    const paired = send(held.state, F.k1, undefined, T0 + 7);
    expect([effective(paired.state, P), paired.intents.map((item) => item.subject)]).toEqual(["aliased", [K, K]]);
    // VPBS50 が先なら VPOA50 は aliased で採られ通知 0。運用区分をまたいで alias しない。
    const counterpartFirst = send(send(emptyState(), F.k1).state, F.oa1, undefined, T0 + 7);
    expect([effective(counterpartFirst.state, P), counterpartFirst.intents]).toEqual(["aliased", []]);
    expect(effective(send(send(emptyState(), F.k1, status("訓練")).state, F.oa1).state, P)).toBe("held");
    // 対応報の無い VPOA50 は 59,999 ms では held、60 秒で released（「新しい形式の電文とは照合していません」の 1 件）。
    expect(effective(tick(held.state, T0 + 59_999).state, P)).toBe("held");
    const released = tick(held.state, T0 + 60_000);
    expect([effective(released.state, P), channels(released), released.intents[0].payload.title]).toEqual(["released",
      ["desktop:normal:activated", "sound:normal:activated"], "東京都記録的短時間大雨情報（新しい形式の電文とは照合していません）"]);
    // released の後の対応報で aliased（release の pending は撤回）。released の系列の続報は通知する。
    const late = send(released.state, F.k1, undefined, T0 + 61_000);
    expect([effective(late.state, P), pending(late.state, P)]).toEqual(["aliased", []]);
    const follow = send(released.state, F.oa2, undefined, at("2026-08-22T17:17:00+09:00"));
    expect([effective(follow.state, P), channels(follow)]).toEqual(["released", ["desktop:normal:updated", "sound:normal:updated"]]);
    // held の間の続報は holdUntil を延ばさない。窓から 60 秒以後の移行・終了入力・restore 入力では無音で released。
    const heldFollow = send(held.state, F.oa2, undefined, T0 + 10_000).state;
    expect(recordOf(heldFollow, P)).toMatchObject({ effective: "held", holdUntil: T0 + 60_000, source: { serialRaw: "2" } });
    const silent = tick(held.state, T0 + 120_000);
    expect([effective(silent.state, P), silent.intents]).toEqual(["released", []]);
    const shutdown = reduceBriefingUnit(held.state, { kind: "shutdown", clock: clock(T0 + 1_000) });
    expect([effective(shutdown.state, P), shutdown.intents]).toEqual(["released", []]);
    const restored = reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(held.state), clock: clock(T0 + 1_000) });
    expect([effective(restored.state, P), restored.intents]).toEqual(["released", []]);
    // aliased の続報: 対応報が active なら aliased のまま revisionOnly、対応報が期限で見えなくなっていれば held に戻る（新しい holdUntil）。
    const aliasedFollow = send(paired.state, F.oa2, undefined, at("2026-08-22T17:17:00+09:00"));
    expect([shape(aliasedFollow), effective(aliasedFollow.state, P)]).toEqual([[[P, "changed", "revisionOnly"]], "aliased"]);
    const lapsed = tick(paired.state, T0 + SHORT).state;
    expect([effective(lapsed), effective(lapsed, P)]).toEqual(["expired", "aliased"]);
    const reheld = send(lapsed, F.oa2, (xml) => retime("2026-08-22T19:10:00+09:00")(xml), T0 + SHORT + 60_000);
    expect(recordOf(reheld.state, P)).toMatchObject({ effective: "held", holdUntil: T0 + SHORT + 120_000 });
    // 対応する VPBS50 の取消で aliased の VPOA50 を無音で released（P3-C12-COUNTERPART-CANCEL=B）。取消は他の subject へ波及しない。
    const counterCancel = send(paired.state, F.k1, cancelOf("2"), T0 + 1_000);
    expect([effective(counterCancel.state), effective(counterCancel.state, P), counterCancel.intents.map((item) => item.subject)]).toEqual([
      "cancelled", "released", [K, K]]);
    expect(recordOf(counterCancel.state, P)?.retainUntil).toBe(T0 + SHORT);
    // 合成の取消の Control/DateTime は :16 の発表より古いので、後の時刻に替えて採らせる（P3-VM-AC03）。
    const ownCancel = send(paired.state, F.oacancel, control("2026-08-22T17:10:00+09:00"), T0 + 1_000);
    expect([effective(ownCancel.state), effective(ownCancel.state, P), ownCancel.intents]).toEqual(["active", "cancelled", []]);
    // cancelled の VPOA50 に対応報が来ても取消の記憶が残る（expected:O03:18）。
    const kept = send(send(held.state, F.oacancel, control("2026-08-22T17:10:00+09:00"), T0 + 1).state, F.k1, undefined, T0 + 2);
    expect(effective(kept.state, P)).toBe("cancelled");
  });

  // contractBoundary: 容量と受信 1 回の費用（AC05）。境界入力は試験内で作る。
  it("P3-C12-T05 contractBoundary / AC05: 256/257 subjects, eviction order, report bounds, pending and terminal budgets, no whole encode", () => {
    const now = T0 + HOUR;
    const seed = recordOf(send(emptyState(), F.k1).state)!;
    const evictedDiagnostic = { level: "INFO", component: "briefing", reason: "briefingCapacityEvicted", unit: "U-B", count: 1 };
    const report = (id: string, mark = "通常") => decodeFixture(F.k1, (xml) => status(mark)(eventId(id)(retime(iso(now))(xml))));
    const full = Array.from({ length: 256 }, (_, index) => subjectRecord(seed, now, index));
    expect(receive(filled(full.slice(1)), report("N1"), clock(now)).diagnostics).toEqual([]);
    const pushed = receive(filled(full), report("N1"), clock(now));
    expect([pushed.diagnostics, pushed.state.currents.length, pushed.state.currents.includes(full[0]), shape(pushed)]).toEqual([[evictedDiagnostic],
      256, false, [["normal/VPBS50/N1", "changed", "semantic"]]]);
    // 退去の順（normal の受理）: (1) retainUntil を過ぎた記録 → (2) 記憶 → (3) training/test の生きた記録 → (4) normal の最古。
    let state = filled([subjectRecord(seed, now, 0), subjectRecord(seed, now, 1, { operation: "training" }), subjectRecord(seed, now, 2, { memory: true }),
      subjectRecord(seed, now, 3, { retainUntil: now }), ...Array.from({ length: 252 }, (_, index) => subjectRecord(seed, now, index + 10))]);
    const evicted: string[] = [];
    for (const id of ["N2", "N3", "N4", "N5"]) {
      const before = state.currents.map((item) => item.subject);
      const step = receive(state, report(id), clock(now));
      expect(step.decisions[0].decision).toBe("changed");
      state = step.state;
      evicted.push(...before.filter((subject) => !state.currents.some((item) => item.subject === subject)));
    }
    expect(evicted).toEqual([3, 2, 1, 0].map((index) => subjectRecord(seed, now, index, { operation: index === 1 ? "training" : "normal" }).subject));

    // P3-C12-BOUNDS=A: item 4/5・区域の延べ 16/17・観測 8/9（電文順の後ろから捨てて truncated）。
    const bounded = (edit: (xml: string) => string, name: string = F.k1) => send(emptyState(), name, edit).state.currents[0];
    const items = (count: number) => bounded(tags(Array.from({ length: count }, (_, index) => ({ condition: `種別${index}`, areas: [{ code: String(100 + index) }] }))));
    expect([items(5), items(4)]).toMatchObject([{ items: { length: 4 }, truncated: true }, { items: { length: 4 }, truncated: false }]);
    const areas = (count: number) => bounded(tags([{ condition: "記録雨", areas: Array.from({ length: count }, (_, index) => ({ code: String(100 + index) })) }]));
    expect([areas(17), areas(16)]).toMatchObject([{ items: [{ areas: { length: 16 } }], truncated: true }, { items: [{ areas: { length: 16 } }], truncated: false }]);
    const observed = (count: number) => bounded(observations(Array.from({ length: count }, (_, index) => rainItem(String(1_000 + index), `地点${index}`, "100"))));
    expect([observed(9), observed(8)]).toMatchObject([{ observations: { length: 8 }, truncated: true }, { observations: { length: 8 }, truncated: false }]);
    const vpoa = (count: number) => bounded((xml) => xml.replace(/<Areas codeType="気象情報／府県予報区・細分区域等">[\s\S]*?<\/Areas>/,
      `<Areas>${Array.from({ length: count }, (_, index) => `<Area><Name>区域${index}</Name><Code>${100 + index}</Code></Area>`).join("")}</Areas>`), F.oa1);
    expect([vpoa(17), vpoa(16)]).toMatchObject([{ areas: { length: 16 }, truncated: true }, { areas: { length: 16 }, truncated: false }]);
    // P3-C12-TRUNCATED-EVIDENCE: 発生の報の区域の延べ 17 件目にだけある区域の予測は除かれない。
    const forecast = send(emptyState(), F.yjpnb, tags([{ condition: "線状降水帯直前", areas: [{ code: "170099" }, { code: "170020" }] }])).state;
    const cut17 = send(forecast, F.hjpnb, tags([{ condition: "線状降水帯発生", areas: [...Array.from({ length: 15 }, (_, index) => ({ code: String(100 + index) })),
      { code: "170020" }, { code: "170099" }] }]));
    expect(shownAreas(cut17.state, KANAZAWA_Y)).toEqual([["linearRainPredicted", ["170099"]]]);
    // title 64/65・headline 192/193・名前 16/17 単位の切り詰め。
    const titled = (length: number) => bounded((xml) => xml.replace("<Title>東京都気象防災速報（記録的短時間大雨）</Title>", `<Title>${"題".repeat(length)}</Title>`));
    expect([titled(65), titled(64)]).toMatchObject([{ title: "題".repeat(64), truncated: true }, { title: "題".repeat(64), truncated: false }]);
    const headlined = (length: number) => bounded((xml) => xml.replace(/<Text>[\s\S]*?<\/Text>/, `<Text>${"見".repeat(length)}</Text>`));
    expect([headlined(193), headlined(192)]).toMatchObject([{ headline: "見".repeat(192), truncated: true }, { headline: "見".repeat(192), truncated: false }]);
    const named = (length: number) => bounded(tags([{ condition: "記録雨", areas: [{ code: "130010", name: "名".repeat(length) }] }]));
    expect([named(17), named(16)]).toMatchObject([{ items: [{ areas: [{ name: "名".repeat(16) }] }], truncated: true },
      { items: [{ areas: [{ name: "名".repeat(16) }] }], truncated: false }]);

    // pending 128/129 件と「実 byte＋予約」131,072/131,073（予約は delivery-growth.ts の deliveryGrowth、式を写さない）。
    const template = send(emptyState(), F.k1).intents[0];
    const seeded = (count: number, pad = 0): BriefingIntent[] => Array.from({ length: count }, (_, index) => ({ ...template, id: `seed-${index}`,
      subject: `normal/VPBS50/S${index}`, source: { ...template.source, subject: `normal/VPBS50/S${index}` },
      payload: { ...template.payload, body: index === 0 ? "x".repeat(1 + pad) : "x" }, createdAt: T0 - 1000, expiresAt: T0 + 179_000 }));
    const fits = send({ ...emptyState(), intents: seeded(126) }, F.k1);
    expect([fits.intents.length, pending(fits.state).length, fits.diagnostics]).toEqual([2, 128, []]);
    const over = send({ ...emptyState(), intents: seeded(127) }, F.k1);
    expect([over.intents.map((item) => item.channel), over.diagnostics]).toMatchObject([["sound"], [{ reason: "notificationCapacityEvicted", count: 1 }]]);
    const bytesOf = (values: readonly BriefingIntent[]) => Buffer.byteLength(JSON.stringify(values));
    const fresh = send(emptyState(), F.k1).intents;
    const pad = 131_072 - bytesOf([...seeded(10), ...fresh]) - [...seeded(10), ...fresh].reduce((sum, item) => sum + deliveryGrowth(item), 0);
    expect(pending(send({ ...emptyState(), intents: seeded(10, pad) }, F.k1).state)).toHaveLength(12);
    expect(send({ ...emptyState(), intents: seeded(10, pad + 1) }, F.k1).intents.map((item) => item.channel)).toEqual(["sound"]);
    // 新しい intent が容量で外れただけなら intent の配列を変えない（C9 の Q-C9-IMPL-AMEND(9)(e)）。currents は変わるので保存世代は進む。
    const busy: BriefingUnitState = { ...emptyState(), intents: seeded(128) };
    const dropped = send(busy, F.k1, status("訓練"));
    expect([dropped.intents, dropped.diagnostics, dropped.state.intents === busy.intents]).toEqual([[], [{ level: "INFO", component: "briefing",
      reason: "notificationCapacityEvicted", unit: "U-B", count: 1 }], true]);
    // 配送の更新で attempts が 1 桁から 5 桁・nextAttemptAt の桁が増えても、予約の内側で decode が受ける。
    const budget = send({ ...emptyState(), intents: seeded(10, pad) }, F.k1).state;
    const grown = reduceBriefingUnit(budget, { kind: "intentUpdate", clock: clock(T0), intentUpdate: pending(budget).map((item) => ({ ...item,
      attempts: 12_345, nextAttemptAt: T0 + 0.123456, disposition: "pending" as const, lossReason: null })) });
    expect(roundTrip(grown.state).kind).toBe("restored");

    // I-U-B.capacityMeasurement の同時最大状態（実配信の最大の記録の形 82_01_01）と、上限の文字列での上界（I-U-B.capacityReserve）。
    const real = budgetState(false), bound = budgetState(true);
    const sizes = [real, bound].map((item) => Buffer.byteLength(JSON.stringify(briefingUnitCodec.encode(item))));
    const one = (value: object) => Buffer.byteLength(JSON.stringify(value));
    const heldBound = boundRecord("VPOA50", 0);
    console.info("P3-C12 capacity", JSON.stringify({ realPayload: sizes[0], contractReal: 616_800 - 293, boundPayload: sizes[1],
      contractBound: 1_785_440 - 293, realActive: one(real.currents[0]), contractActive: 1_507, boundActive: one(bound.currents[0]), contractBoundActive: 6_009,
      boundHeld: one(heldBound), contractBoundHeld: 3_395, realReleased: one(recordOf(tick(send(emptyState(), F.oa1).state, T0 + 60_000).state, P)!),
      contractReleased: 823, realCancelled: one(recordOf(send(emptyState(), F.kcancel).state)!), contractCancelled: 416,
      realIntent: one(template), counts: [real.currents.length, real.intents.length, bound.intents.length] }));
    for (const item of [real, bound]) expect(roundTrip(item).kind).toBe("restored");
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2_097_152);
    // P3-UM-AC03 (6)・RES-09: 事実を持つ全部の記録に読み戻しの上限いっぱいの印（一覧の欄 observations の 1 つ）と予算いっぱいの原文を足した
    // 上界も、広げた器の内で decode が受ける。
    expect(roundTrip({ ...bound, currents: withLongestMarks(bound.currents, "editorialOffice", ["observation"], 131_072, (item) => "title" in item) }).kind)
      .toBe("restored");
    // 引き継いだ印（,"inherited":true）は 40 文字の系列とは同時に持てないので、記録ごとに足して上界にする（P3-EF-AC09・AC10）。
    expect(sizes[1] + 256 * INHERITED_MARK_BYTES + 293).toBeLessThanOrEqual(1_785_440);

    // 保持上限付近で、受信 1 回は記録単位の加算だけ（state・配列・既存の記録を直列化しない）。
    receive(real, report("N9"), clock(now));
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      receive(real, report("N9"), clock(now));
      const whole = new Set<unknown>([real, real.currents, real.intents, ...real.currents, ...real.intents]);
      expect(stringify.mock.calls.filter(([value]) => whole.has(value))).toEqual([]);
    } finally { stringify.mockRestore(); }
    // 区域の索引は構築中の配列に足す（品質レビュー P2、RES-03）: 同じ区域に集中させた予測 64 件・256 件に既存の系列の続報を受けたとき、
    // 索引の位置の配列（数の配列）を反復した要素の数が記録の数を超えない（要素ごとに複写すると 2,016・32,640）。反復の計数は試験の中だけの差し替え。
    const forecastSeed = recordOf(send(emptyState(), F.yjpnb).state, KANAZAWA_Y)!;
    const crowdOn = (count: number) => filled(Array.from({ length: count }, (_, index) => {
      const subject = `normal/VPBS50/Y${index}`;
      return { ...forecastSeed, subject, series: `Y${index}`, source: { ...forecastSeed.source, subject } };
    }));
    const followUp = decodeFixture(F.yjpnb, (xml) => serial("2")(retime("2026-08-27T04:50:00+09:00")(eventId("Y0_202608270450")(xml))));
    const iterated = (count: number): number => {
      const crowd = crowdOn(count);
      const original = Array.prototype[Symbol.iterator];
      let elements = 0;
      Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        if (this.length !== 0 && typeof this[0] === "number") elements += this.length;
        return original.call(this);
      };
      try {
        expect(shape(receive(crowd, followUp, clock(Date.parse(followUp.reportDateTimeRaw))))).toEqual([["normal/VPBS50/Y0", "changed", "revisionOnly"]]);
      } finally { Array.prototype[Symbol.iterator] = original; }
      return elements;
    };
    for (const count of [64, 256]) expect(iterated(count), String(count)).toBeLessThanOrEqual(count);
  });

  // 実不具合の再発防止の型（C8 の Q-C8-IMPL-AMEND(1)(2) を U-B で）: owner を通した更新・保存・復元。
  // 終端記録の予算は無くなった（P3-NL-AC05 (2)）ので、終端の更新は intent を外して owner が採る。
  it("P3-C12-T05 contractBoundary / AC05: an owner terminal update removes its intent and pending at its budget survives save and restore", () => {
    const template = send(emptyState(), F.k1).intents[0];
    const old: BriefingIntent = { ...template, id: "old-pending", createdAt: T0 - 100_000, expiresAt: T0 + 80_000 };
    const now = clock(T0 + 1_000);
    const empty = restoreOwner({ runId: "run", place: "deferred", clock: now, restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-B": { ...emptyState(), intents: [old] } } };
    const updated = intentUpdateOwner(owner, "U-B", [{ ...old, attempts: 1, nextAttemptAt: now.wallTimeMs, disposition: "delivered", lossReason: null }], now,
      linkedUnitTable);
    expect(updated.adopted).toBe(true);
    expect(updated.state.units["U-B"]!.intents).toEqual([]);
    expect(roundTrip(updated.state.units["U-B"]!).kind).toBe("restored");
    // 予算いっぱいに受理した pending が、最長の配送の更新（attempts 16 桁・nextAttemptAt 25 文字）の後も保存・復元できる。
    let full = emptyState();
    for (let index = 0; index < 200; index++)
      full = send(full, F.k1, (xml) => eventId(`E${index}`)(xml).replace(/<Text>[\s\S]*?<\/Text>/, `<Text>${"雨".repeat(192)}</Text>`), T0 + index).state;
    expect(pending(full).length).toBeLessThan(128);
    const first = roundTrip(full);
    if (first.kind !== "restored") throw new Error("the admitted state does not decode");
    const grown = intentUpdateOwner({ ...empty, units: { ...empty.units, "U-B": first.state } }, "U-B", pending(first.state).map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
      disposition: index % 3 === 0 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-B"]!).kind).toBe("restored");
  });

  // contractBoundary: I-U-B.persisted・I-U-B.decode、復元で intent を作らない、view（AC06）。
  it("P3-C12-T06 contractBoundary / AC06: one codec, persisted fields only, every decode check, restore without new intents and the view", () => {
    let state = send(emptyState(), F.k1).state;
    state = send(state, F.oa1, eventId("JPTC202608221709_202608221709"), T0 + 1_000).state;
    state = send(state, F.yjpnb, undefined, T0 + 2_000).state;
    state = send(state, F.cancel).state;
    const payload = JSON.parse(JSON.stringify(briefingUnitCodec.encode(state))) as JsonValue;
    expect(Object.keys(payload as object).sort()).toEqual(["currents", "intents", "schemaVersion"]);
    expect(briefingUnitCodec.decode(payload)).toEqual({ kind: "restored", state: { ...state, contentRevision: 0,
      persistence: { kind: "saved", currentGeneration: 0, savedGeneration: 0, savedCapturedAt: null, savedAckAt: null, dirtySince: null } } });
    type Row = Record<string, unknown>;
    const value = payload as { currents: Row[]; intents: Row[] };
    const [record] = value.currents, [intent] = value.intents;
    const held = value.currents.find((item) => item.effective === "held")!;
    const forecast = value.currents.find((item) => item.subject === KANAZAWA_Y)!;
    const memory = value.currents.find((item) => item.effective === "cancelled")!;
    const source = record.source as Row;
    const items = record.items as Row[];
    const observations0 = record.observations as Row[];
    const withActive = (patch: Row) => ({ ...value, currents: [{ ...record, ...patch }] });
    const withHeld = (patch: Row) => ({ ...value, currents: [{ ...held, ...patch }] });
    const withObservation = (patch: Row) => withActive({ observations: [{ ...observations0[0], ...patch }] });
    const many = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
    const renamed = (subject: string) => withActive({ subject, source: { ...source, subject } });
    const invalid: [string, unknown][] = [
      ["schemaVersion", { ...value, schemaVersion: "p3-briefing-unit-v0" }],
      ["currents > 256", { ...value, currents: many(257, (index) => ({ ...record, series: `E${index}`, subject: `normal/VPBS50/E${index}`,
        source: { ...source, subject: `normal/VPBS50/E${index}` } })) }],
      ["duplicate subject", { ...value, currents: [record, record] }],
      ["subject and series", withActive({ series: "KJPTK202608221710" })],
      ["subject and headType", withActive({ headType: "VPOA50" })],
      ["series with underscore", renamed("normal/VPBS50/KJPTK_1")],
      ["subject and operation", renamed("training/VPBS50/KJPTK202608221709")],
      ["headType and effective", withActive({ effective: "held", holdUntil: T0 })],
      ["VPOA50 replaced", { ...value, currents: [{ ...memory, headType: "VPOA50", subject: "normal/VPOA50/JPOD240001",
        source: { ...(memory.source as Row), subject: "normal/VPOA50/JPOD240001", family: "VPOA50" }, effective: "replaced" }] }],
      ["kind and condition", withActive({ items: [{ ...items[0], kind: "linearRainPredicted" }] })],
      ["unknown with a table condition", withActive({ items: [{ ...items[0], kind: "unknown" }] })],
      ["forecast without areas", { ...value, currents: [{ ...forecast, items: [{ ...(forecast.items as Row[])[0], areas: [] }] }] }],
      ["items over 4", withActive({ items: many(5, (index) => ({ kind: "unknown", condition: `種${index}`, areas: [] })) })],
      ["areas over 16", withActive({ items: [{ ...items[0], areas: many(17, (index) => ({ code: String(index), name: "x" })) }] })],
      ["area code over 8 bytes", withActive({ items: [{ ...items[0], areas: [{ code: "123456789", name: "x" }] }] })],
      ["name lone surrogate", withActive({ items: [{ ...items[0], areas: [{ code: "130010", name: "東京\ud842" }] }] })],
      ["title over 64", withActive({ title: "x".repeat(65) })],
      ["headline control character", withActive({ headline: "雨\t雨" })],
      ["observations over 8", withActive({ observations: many(9, () => observations0[0]) })],
      ["observation value over 11 characters", withObservation({ value: 1234567.1 })],
      ["observation unit over 8", withObservation({ unit: "m".repeat(9) })],
      ["observation time form", withObservation({ time: "2026-08-22T17:00:00Z" })],
      ["observation part", withObservation({ part: "wind" })],
      ["retainUntil", withActive({ retainUntil: Number(record.retainUntil) + 1 })],
      ["factless keeps facts", { ...value, currents: [{ ...memory, title: "x" }] }],
      ["released keeps holdUntil", withHeld({ effective: "released" })],
      ["holdUntil not finite", withHeld({ holdUntil: null })],
      ["aliased without facts", { ...value, currents: [{ subject: held.subject, operation: "normal", headType: "VPOA50", series: held.series,
        source: held.source, retainUntil: Number(held.retainUntil) + HOUR, effective: "aliased" }] }],
      ["inputId escaped character", withActive({ source: { ...source, inputId: 'in"put' } })],
      ["ReportDateTime form", withActive({ source: { ...source, reportDateTimeRaw: "\n2026-08-22T17:09:00+09:00" } })],
      ["InfoType", withActive({ source: { ...source, infoTypeRaw: "\t不明" } })],
      ["source family", withActive({ source: { ...source, family: "VPOA50" } })],
      ["mark of another series", withActive({ unconfirmed: { ...source, subject: "normal/VPBS50/KJPTK202608221710" } })],
      ["pending + delivery reserve > 131072 bytes", { ...value, intents: reserveOver(intent) }],
      ["terminal intent (P3-NL-AC05)", { ...value, intents: [{ ...intent, disposition: "delivered" }] }],
      ["attempts negative", { ...value, intents: [{ ...intent, attempts: -1 }] }],
      ["nextAttemptAt not finite", { ...value, intents: [{ ...intent, nextAttemptAt: null }] }],
      ["intent of another unit", { ...value, intents: [{ ...intent, unit: "U-R" }] }],
      ["intent subject form", { ...value, intents: [{ ...intent, subject: "normal/VXKO50/1", source: { ...(intent.source as Row), subject: "normal/VXKO50/1" } }] }],
    ];
    for (const [name, candidate] of invalid) expect(briefingUnitCodec.decode(candidate as JsonValue).kind, name).toBe("invalid");
    // 回収された記録の intent は期限まで残るので、state に残る subject との一致は求めない。
    expect(briefingUnitCodec.decode({ ...value, currents: [] } as JsonValue).kind).toBe("restored");
    // 受理が通す上限ちょうどの記録（truncated・headline の改行・非 BMP の文字で切った名前・表に無い 16 単位の condition）は decode も通す。
    const widest = send(emptyState(), F.k1, tags([{ condition: "謎".repeat(20), areas: Array.from({ length: 17 }, (_, index) => ({ code: String(10_000_000 + index),
      name: `あ${"𠮷".repeat(16)}` })) }]));
    const widestRecord = recordOf(widest.state);
    expect([widestRecord?.effective === "active" && [widestRecord.truncated, widestRecord.headline.includes("\n"), widestRecord.items[0].condition],
      roundTrip(widest.state).kind]).toEqual([[true, true, "謎".repeat(16)], "restored"]);

    // 復元で intent を作らず、pending の期限を延ばさない。view には held・aliased・replaced・cancelled が載らない。
    const restoredAt = T0 + 61_000;
    const restored = reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(state), clock: clock(restoredAt) });
    expect([restored.intents, restored.state.intents.map((item) => [item.id, item.createdAt, item.expiresAt])]).toEqual([[],
      state.intents.filter((item) => item.expiresAt > restoredAt).map((item) => [item.id, item.createdAt, item.expiresAt])]);
    const replaced = send(state, F.hjpnb, undefined, T0 + 4_000).state;
    const aliased = send(send(emptyState(), F.oa1).state, F.k1, undefined, T0 + 7).state;
    const visibleSubjects = (value: BriefingUnitState) => toBriefingView(value).currents.map((item) => [item.subject, item.effective]);
    expect([visibleSubjects(state), visibleSubjects(replaced), visibleSubjects(aliased)]).toEqual([[[K, "active"], [KANAZAWA_Y, "active"]],
      [[K, "active"], [KANAZAWA_H, "active"]], [[K, "active"]]]);
  });

  // acceptance: Q-NOTICE の速報分（AC07、作者裁定 NOTICE-LEVELS=A・TRAINING=A）。
  it("P3-C12-T07 acceptance / AC07: opportunities, levels, replacement, the largest body within the bounds is not cut and keeps its prefixes and suffixes, training and restart", () => {
    const first = send(emptyState(), F.k1);
    const record = recordOf(first.state);
    const headline = record?.effective === "active" ? record.headline : "";
    const title = "東京都気象防災速報（記録的短時間大雨）";
    expect(first.intents.map((item) => [item.channel, item.transition, item.payload.domain, item.payload.level, item.payload.title,
      item.payload.body, item.expiresAt - item.createdAt])).toEqual([["desktop", "activated", "weather", "normal", title, headline, 180_000],
      ["sound", "activated", "weather", "normal", title, headline, 60_000]]);
    // 公開事実の変わった続報は updated、同じ事実の新しい版は revisionOnly で作らない。訂正は事実が同じでも作る（[訂正]・「訂正: 」）。
    expect(channels(send(first.state, F.k2))).toEqual(["desktop:normal:updated", "sound:normal:updated"]);
    const same = send(first.state, F.k1, (xml) => serial("5")(retime("2026-08-22T17:10:00+09:00")(xml)));
    expect([shape(same), same.intents]).toEqual([[[K, "changed", "revisionOnly"]], []]);
    const corrected = send(first.state, F.k1, (xml) => replaceTag("InfoType", "訂正")(control("2026-08-22T17:09:45+09:00")(xml)));
    expect(corrected.intents.map((item) => [item.transition, item.payload.title, item.payload.body])).toEqual(Array(2).fill(["updated",
      `[訂正] ${title}`, `訂正: ${headline}`]));
    // active の取消は cancel。記憶だけ・held・aliased の取消では作らない。
    expect(channels(send(first.state, F.k1, cancelOf("2")))).toEqual(["desktop:cancel:cancelled", "sound:cancel:cancelled"]);
    expect(send(send(emptyState(), F.oa1).state, F.oacancel).intents).toEqual([]);
    // 置換（P3-C12-REPLACEMENT=A）: 同じ subject・channel の新しい intent は古い pending を、取消は対象 subject の全 pending を置き換える。
    const replaced = send(first.state, F.k2, undefined, T0 + 30_000).state;
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる。
    expect(replaced.intents.map((item) => item.disposition)).toEqual(["pending", "pending"]);
    expect(pending(send(replaced, F.k3, cancelOf("4"), T0 + 40_000).state).map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    expect(send(first.state, F.k1, eventId("KJPTK202608221800_202608221800")).state.intents.slice(0, 2)).toEqual(first.state.intents);
    // 本文: Headline の無い報は item ごとの「種別 区域」、それも無ければ題。VPOA50 は題と本文の末尾に「（新しい形式の電文とは照合していません）」。
    expect(send(emptyState(), F.k1, withoutHeadline).intents[0].payload.body).toBe("記録雨 東京地方");
    expect(send(emptyState(), F.fallback, withoutHeadline).intents[0].payload.body).toBe("滋賀県気象防災速報");
    const release = tick(send(emptyState(), F.oa1).state, T0 + 60_000);
    expect(release.intents[0].payload.body.endsWith("（新しい形式の電文とは照合していません）")).toBe(true);
    // 上限の内側の最大（items 4・区域 16・上限の長さの名前の要約、345 単位）でも本文は 512 に届かず切られず、【訓練】・[訂正]・「訂正: 」と
    // VPOA50 の「（新しい形式の電文とは照合していません）」が残る（K5 の F15 の型）。
    const crowded = send(emptyState(), F.k1, (xml) => replaceTag("InfoType", "訂正")(status("訓練")(withoutHeadline(tags(Array.from({ length: 4 },
      (_, item) => ({ condition: "記".repeat(16), areas: Array.from({ length: 4 }, (_, at) => ({ code: String(100 + item * 4 + at), name: "区".repeat(16) })) })))(xml)))));
    const notice = crowded.intents[0].payload;
    expect([crowded.intents.map((item) => item.channel), notice.title, notice.body.length, notice.body.startsWith("訂正: 記")]).toEqual([["desktop"],
      `【訓練】[訂正] ${title}`, 4 + 4 * (16 + 1 + 4 * 16 + 3) + 3 * 3, true]);
    const drill = tick(send(emptyState(), F.oa1, status("訓練")).state, T0 + 60_000).state;
    const drillCorrected = send(drill, F.oa1, (xml) => replaceTag("InfoType", "訂正")(status("訓練")(control("2026-08-22T17:09:45+09:00")(xml))),
      T0 + 61_000).intents[0].payload;
    expect([drillCorrected.title, drillCorrected.body.startsWith("訂正: "), drillCorrected.body.endsWith("（新しい形式の電文とは照合していません）")]).toEqual([
      "【訓練】[訂正] 東京都記録的短時間大雨情報（新しい形式の電文とは照合していません）", true, true]);
    // training/test は desktop だけ（P3-C12-TRAINING=A）。
    expect(["訓練", "試験"].map((mark) => send(emptyState(), F.k1, status(mark)).intents.map((item) => [item.channel, item.payload.title]))).toEqual([
      [["desktop", `【訓練】${title}`]], [["desktop", `【試験】${title}`]]]);
    // intentUpdate: 既存 id だけを一括で更新し、保存世代を 1 つ進める。未知 id・同値は no-op。
    const [desktop] = first.intents;
    const updated = reduceBriefingUnit(first.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: [{ ...desktop,
      attempts: 1, nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null }, { id: "unknown", attempts: 1, nextAttemptAt: 0, disposition: "delivered", lastAttempt: null, replayed: false, expiresAt: 0, lossReason: null }] });
    expect([updated.state.persistence.currentGeneration, updated.decisions]).toMatchObject([first.state.persistence.currentGeneration + 1,
      [{ decision: "changed", change: "deliveryOnly" }]]);
    expect(reduceBriefingUnit(updated.state, { kind: "intentUpdate", clock: clock(desktop.createdAt), intentUpdate: { ...desktop, attempts: 1,
      nextAttemptAt: desktop.createdAt + 1_000, disposition: "pending", lossReason: null } }).state).toBe(updated.state);
    // 復元直後の続報は復元した記録との差で決める（同じ報は duplicate で鳴らさない、事実の変わった続報は鳴る）。
    const restored = reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(first.state), clock: clock(T0 + 1) }).state;
    expect([send(restored, F.k1).intents, channels(send(restored, F.k2))]).toEqual([[], ["desktop:normal:updated", "sound:normal:updated"]]);
  });

  // contractBoundary: origin=recovery の入口（C16 発注 4b-1、P3-REC-AC12・P3-C12-N2・UNIT-ENTRANCE=A）。live と同じ意味を当てて intent を作らず、live なら
  // 新しい intent が置き換える古い pending は外す。版が決まらない本文は印も WARN も置かずに noChange（owner が held にする、P3-REC-AC05 の (a)）。
  // acceptance: P3-WEATHER-NOTICE-001 の P3-WN-T09（AC09、作者の足しと P3-WN-D-VPBS50=A）。
  it("P3-WN-T09 acceptance / P3-WN-AC09: the released VPOA50 and a record-rain-only VPBS50 are normal, a linear rain band stays warning", () => {
    const held = send(emptyState(), F.oa1);
    expect([channels(tick(held.state, T0 + 60_000)), channels(send(emptyState(), F.k1)), channels(send(emptyState(), F.yjpnb))]).toEqual([
      ["desktop:normal:activated", "sound:normal:activated"], ["desktop:normal:activated", "sound:normal:activated"],
      ["desktop:warning:activated", "sound:warning:activated"]]);
  });

  it("P3-C12-T11 contractBoundary / AC13: origin=recovery applies the meaning without intents and returns an undecided version untouched", () => {
    const state = send(emptyState(), F.k1).state, now = clock(T0 + 8 * 60_000);
    const live = receive(state, decodeXml(fixtureXml(F.k2)), now), recovery = receive(state, decodeXml(fixtureXml(F.k2), "VPBS50", "recovered", "recovery"), now);
    expect([shape(recovery), areasOf(recordOf(recovery.state)), state.intents.length, live.intents.length, recovery.intents, recovery.state.intents])
      .toEqual([shape(live), areasOf(recordOf(live.state)), 2, 2, [], []]);
    const unsure = receive(state, decodeXml(fixtureXml(F.k1).replace("猛烈な雨が降っており", "非常に激しい雨が降っており"), "VPBS50", "unsure", "recovery"), clock(T0));
    expect([unsure.state === state, shape(unsure), unsure.diagnostics, unsure.displayChanges]).toEqual([true, [[K, "unchanged", "noChange"]], [], []]);
  });

  // 受入で確かめる境界（C16 発注 4b-1 の点検のレビューの注）: 取り直しで拾った VPOA50 の held は、対応報の無いまま 60 秒で released になっても鳴らさない
  // （本文の間が 7.5 秒でも 60 秒の内に対応報が当たる保証は無く、候補の shadow で鳴ると採用の部分集合の検査に外れる）。live は 2 件。
  it("P3-REC-AC12 contractBoundary (U-B hold): a recovered VPOA50 released from its hold makes no intent", () => {
    const recovered = receive(emptyState(), decodeXml(fixtureXml(F.oa1), "VPOA50", "rec-oa1", "recovery"), clock(T0)).state;
    const released = tick(recovered, T0 + 60_000), live = tick(send(emptyState(), F.oa1).state, T0 + 60_000);
    expect([effective(recovered, P), effective(released.state, P), released.intents, released.state.intents, live.intents.length]).toEqual(["held", "released", [], [], 2]);
  });

  // contractBoundary: 退去の operation の適格性と自身の退去（AC14、監査 F04 の型を未配送の U-B で先に止める）。
  it("P3-C12-T12 contractBoundary / AC14: training never evicts normal records, self-eviction, its cancel and the normal order", () => {
    const now = T0 + HOUR;
    const seed = recordOf(send(emptyState(), F.k1).state)!;
    const evictedDiagnostic = { level: "INFO", component: "briefing", reason: "briefingCapacityEvicted", unit: "U-B", count: 1 };
    const report = (id: string, mark = "通常", edit: (xml: string) => string = (xml) => xml, time = now) =>
      decodeFixture(F.k1, (xml) => edit(status(mark)(eventId(id)(retime(iso(time))(xml)))));
    const normals = Array.from({ length: 255 }, (_, index) => subjectRecord(seed, now, index));
    const memory = subjectRecord(seed, now, 300, { memory: true });
    const crowded = filled([...normals, memory]);
    // (a) normal の生きた記録 255＋取消の記憶 1 に training の新しい系列 → 記憶は残り、受けた記録が自身を退去する。
    const self = receive(crowded, report("T1", "訓練"), clock(now));
    expect([shape(self), self.decisions[0], self.outcomes, self.diagnostics, self.intents, self.state.currents === crowded.currents,
      self.state.persistence]).toEqual([[["training/VPBS50/T1", "changed", "revisionOnly"]], expect.objectContaining({ currentEstablished: null }),
      [{ kind: "accepted", change: "revisionOnly", subjects: [] }], [evictedDiagnostic], [], true, crowded.persistence]);
    // 続く取消より古い normal の報は unchanged/stale（取消の記憶が残る）。
    expect(shape(receive(self.state, report("S300", "通常", (xml) => xml, now - 400_000), clock(now)))).toEqual([["normal/VPBS50/S300", "unchanged", "stale"]]);
    // (b) training 1 件を含む満杯では training の記録だけが退去し、normal の記憶は残る。
    const drill = subjectRecord(seed, now, 400, { operation: "training" });
    const withDrill = receive(filled([...normals.slice(1), drill, memory]), report("T2", "訓練"), clock(now)).state.currents;
    expect([withDrill.includes(drill), withDrill.includes(memory), withDrill.length]).toEqual([false, true, 256]);
    // (c) reducer を直に呼んだ retainUntil を過ぎた normal の記録も、training の受理で退去しない（D-PAST-RETENTION=A）。
    const past = filled([subjectRecord(seed, now, 0, { retainUntil: now }), ...normals.slice(1), memory]);
    expect(receive(past, report("T3", "訓練"), clock(now)).state.currents).toBe(past.currents);
    // (d) 自身を退去した training の取消は、その subject の pending を superseded にし、intents が変わったときだけ保存世代を進める。
    const drilled = receive(filled(normals), report("T4", "訓練"), clock(now)).state;
    const evictedDrill = receive(drilled, report("N1"), clock(now)).state;
    expect(evictedDrill.currents.some((item) => item.operation === "training")).toBe(false);
    const withdrawn = receive(evictedDrill, report("T4", "訓練", cancelOf("2")), clock(now));
    expect([withdrawn.state.currents === evictedDrill.currents, pending(withdrawn.state, "training/VPBS50/T4"),
      withdrawn.state.persistence.currentGeneration - evictedDrill.persistence.currentGeneration]).toEqual([true, [], 1]);
    const again = receive(withdrawn.state, report("T4", "訓練", cancelOf("3")), clock(now));
    expect(again.state).toBe(withdrawn.state);
    // (e) normal の受理は期限切れ → 記憶 → training/test → normal の順（ここでは記憶）。
    expect(receive(crowded, report("N2"), clock(now)).state.currents.includes(memory)).toBe(false);
    // 遅着の報は満杯でも退去を起こさない（P3-C12-EVICT-OPERATION(5)・AC03）: 記録の無い subject への遅着は state が同じ参照。
    const lateFull = receive(crowded, report("N3", "通常", (xml) => xml, now - SHORT), clock(now));
    expect([shape(lateFull), lateFull.state === crowded]).toEqual([[["normal/VPBS50/N3", "unchanged", "stale"]], true]);
  });

  // 実不具合の再発防止（品質レビュー P2）: 退去の前は対応報があるので aliased（3 時間）で遅着でない VPOA50 も、対応報を退去すると held
  // （2 時間）になる。退去の後の候補で遅着を判定し直し、遅着なら退去も確定せず unchanged/stale で同じ state 参照を返す。
  it("P3-C12-T12 contractBoundary / AC14: a VPOA50 that is late once its counterpart would be evicted evicts nothing and is stale", () => {
    const now = T0 + SHORT + 1_000;
    const counterpart = recordOf(send(emptyState(), F.k1).state)!;
    const full = filled([counterpart, ...Array.from({ length: 255 }, (_, index) => subjectRecord(counterpart, now, index))]);
    const late = send(full, F.oa1, undefined, now);
    expect([shape(late), late.state === full, late.intents, late.outcomes, late.diagnostics]).toEqual([[[P, "unchanged", "stale"]], true, [], [], []]);
  });

  // contractBoundary: 最大の保存状態からの閉包（AC15、台帳 74 の (c)、P3-X-C4）。
  it("P3-C12-T13 contractBoundary / AC15: every transition from the largest decodable state encodes, decodes and stays within the bound", () => {
    const k = recordOf(send(emptyState(), F.k1).state)!, held = recordOf(send(emptyState(), F.oa1).state, P)!;
    const fill = budgetState(true).intents.map((item, index) => index === 0 ? { ...item, subject: P,
      source: { ...item.source, subject: P, family: "VPOA50" } } : item);
    const start: BriefingUnitState = { ...emptyState(), currents: [...Array.from({ length: 254 }, (_, index) => boundRecord("VPBS50", index)), k, held],
      intents: fill };
    const steps: [string, BriefingUnitStep][] = [];
    const aliased = send(start, F.k2, undefined, at("2026-08-22T17:17:00+09:00"));
    steps.push(["(i) alias", aliased]);
    expect([effective(aliased.state, P), pending(aliased.state, P)]).toEqual(["aliased", []]);
    const unaliased = send(aliased.state, F.kcancel, undefined, at("2026-08-22T17:28:00+09:00"));
    steps.push(["(ii) counterpart cancel", unaliased]);
    expect([effective(unaliased.state, P), unaliased.intents.map((item) => item.subject)]).toEqual(["released", [K, K]]);
    steps.push(["(iii) intentUpdate", reduceBriefingUnit(aliased.state, { kind: "intentUpdate", clock: clock(T0), intentUpdate: pending(aliased.state)
      .map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
        disposition: index % 3 === 0 ? "superseded" as const : "pending" as const, lossReason: null })) })]);
    const windowed = tick(start, T0 + 60_000);
    steps.push(["(iv) hold window", windowed], ["(iv) retention", tick(windowed.state, T0 + SHORT)]);
    expect(effective(windowed.state, P)).toBe("released");
    steps.push(["(v) restore", reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(start), clock: clock(T0 + 1_000) })]);
    const evicting = send(start, F.k1, eventId("KJPXX202608221709_202608221709"), T0 + 1_000);
    steps.push(["(vi) eviction", evicting]);
    expect(evicting.diagnostics).toContainEqual(expect.objectContaining({ reason: "briefingCapacityEvicted" }));
    const sizes = [["start", start] as const, ...steps.map(([name, step]) => [name, step.state] as const)].map(([name, state]) => {
      expect(roundTrip(state).kind, name).toBe("restored");
      return [name, Buffer.byteLength(JSON.stringify(briefingUnitCodec.encode(state))) + 293] as const;
    });
    console.info("P3-C12-T13 generation bytes", JSON.stringify(Object.fromEntries(sizes)));
    for (const [name, size] of sizes) expect(size, name).toBeLessThanOrEqual(1_785_440);
  });

  // contractBoundary: held の復元・alias の解除の後の期限と dirty（AC16、台帳 74 の (b)、P3-X-C2・C3）。
  it("P3-C12-T14 contractBoundary / AC16: restore, shutdown, counterpart cancel and aliased follow-ups move deadlines and generations", () => {
    const generation = (state: BriefingUnitState) => state.persistence.currentGeneration;
    const held = send(emptyState(), F.oa1).state;
    const paired = send(held, F.k1, undefined, T0 + 7).state;
    const restoreAt = (state: BriefingUnitState, now: number) => reduceBriefingUnit({ ...emptyState(), persistence: state.persistence },
      { kind: "restore", persisted: briefingUnitCodec.encode(state), clock: clock(now) });
    const lapsed = tick(paired, T0 + SHORT).state;
    // intent の期限を過ぎた後の alias の組（nextDeadline を記録と新しい intent だけで決める）。
    const quiet = tick(paired, T0 + 200_000).state;
    const rows: [string, BriefingUnitState, BriefingUnitStep, Readonly<{ p: string | null; deadline: number | null; advanced: boolean }>][] = [
      ["restore before holdUntil", held, restoreAt(held, T0 + 1_000), { p: "released", deadline: T0 + SHORT, advanced: true }],
      ["restore after holdUntil", held, restoreAt(held, T0 + 120_000), { p: "released", deadline: T0 + SHORT, advanced: true }],
      ["restore after retainUntil", held, restoreAt(held, T0 + SHORT), { p: null, deadline: null, advanced: true }],
      ["restore without held", tick(paired, T0 + 200_000).state, restoreAt(tick(paired, T0 + 200_000).state, T0 + 201_000),
        { p: "aliased", deadline: T0 + SHORT, advanced: false }],
      ["shutdown", held, reduceBriefingUnit(held, { kind: "shutdown", clock: clock(T0 + 1_000) }), { p: "released", deadline: T0 + SHORT, advanced: true }],
      ["counterpart cancel", quiet, send(quiet, F.k1, cancelOf("2"), T0 + 201_000), { p: "released", deadline: T0 + 261_000, advanced: true }],
      // released の期限を過ぎていれば除かず expired の記憶（元報＋9 時間）にする（P3-EF-AC09 (2) の例外）。
      ["counterpart cancel after the released lifetime", quiet, send(quiet, F.k1, cancelOf("2"), T0 + SHORT),
        { p: "expired", deadline: T0 + SHORT + 60_000, advanced: true }],
      ["aliased follow-up without the counterpart", lapsed, send(lapsed, F.oa2, undefined, T0 + SHORT + 60_000),
        { p: "held", deadline: T0 + SHORT + 120_000, advanced: true }],
    ];
    for (const [name, before, step, expected] of rows) {
      const deadlines = [...step.state.currents.map((item) => item.effective === "held" ? Math.min(item.retainUntil, item.holdUntil) : item.retainUntil),
        ...step.state.intents.map((item) => item.expiresAt)];
      expect([effective(step.state, P), step.nextDeadline?.wallTimeMs ?? null, generation(step.state) > generation(before),
        roundTrip(step.state).kind, step.intents.filter((item) => item.subject === P)], name).toEqual([expected.p, expected.deadline, expected.advanced,
        "restored", []]);
      expect(step.nextDeadline?.wallTimeMs ?? null, name).toBe(deadlines.length === 0 ? null : Math.min(...deadlines));
    }
    // released にした記録は restore の displayChanges に出る。
    expect(restoreAt(held, T0 + 1_000).displayChanges.map((item) => [item.subject, item.after?.unit === "U-B" ? item.after.current?.effective : null])).toEqual([[P, "released"]]);
  });

  // acceptance: 作者裁定 LATE-INVERSION=A・REPLACE-PENDING=A・EVICT-PROTECT=A の受入（AC17、各 1 行）。
  it("P3-C12-T15 acceptance / AC17: late inversion, pending withdrawal on replacement and eviction that changes no other subject", () => {
    const t = at("2026-08-27T04:48:00+09:00");
    const late = (xml: string) => serial("2")(retime("2026-08-27T05:18:00+09:00")(xml));
    const withoutTags = (xml: string) => xml.replace(/<Information type="情報タグ">[\s\S]*?<\/Information>/, "");
    // LATE-INVERSION: 予測だけの報（3 時間）を t+2h44m で受け、60 秒後に items の空の新しい版（t+30 分、2 時間）を受けると、採った報の記録は
    // expired の記憶になる（P3-EF-AC05 (5)）。
    const forecast = send(send(emptyState(), F.yjpna, undefined, t + 164 * 60_000).state, F.yjpnb, undefined, t + 164 * 60_000);
    expect(pending(forecast.state, KANAZAWA_Y)).toHaveLength(2);
    const inverted = send(forecast.state, F.yjpnb, (xml) => late(withoutTags(xml)), t + 165 * 60_000);
    expect([effective(inverted.state, KANAZAWA_Y), inverted.intents, pending(inverted.state, KANAZAWA_Y), shape(inverted), inverted.decisions[0],
      inverted.outcomes, inverted.state.persistence.currentGeneration - forecast.state.persistence.currentGeneration]).toEqual(["expired", [], [],
      [[KANAZAWA_Y, "changed", "semantic"]], expect.objectContaining({ currentEstablished: null }), [{ kind: "accepted", change: "semantic", subjects: [] }], 1]);
    // 前の記録が取消の記憶なら unchanged/stale で記憶は残る。新しい版が発生を含んでも、他の subject の予測は区域を除かれない。
    const memory = send(emptyState(), F.yjpnb, cancelOf("1"), t + 164 * 60_000);
    const kept = send(memory.state, F.yjpnb, (xml) => late(withoutTags(xml)), t + 165 * 60_000);
    expect([shape(kept), effective(kept.state, KANAZAWA_Y)]).toEqual([[[KANAZAWA_Y, "unchanged", "stale"]], "cancelled"]);
    const observed = send(forecast.state, F.yjpnb, (xml) => late(tags([{ condition: "線状降水帯発生", areas: [{ code: "160010" }] }])(xml)), t + 165 * 60_000);
    expect([effective(observed.state, KANAZAWA_Y), areasOf(recordOf(observed.state, "normal/VPBS50/YJPNA202608270448"))]).toEqual(["expired",
      [["linearRainPredicted", ["160010", "160020"]]]]);
    // REPLACE-PENDING: 予測（pending）の 30 秒後に同じ区域を全部覆う発生 → 見えなくなり pending 0。一部の区域だけなら見えたまま pending も残る。
    const predicted = send(emptyState(), F.yjpnb, undefined, t);
    const covered = send(predicted.state, F.hjpnb, undefined, t + 30_000);
    expect([shownAreas(covered.state, KANAZAWA_Y), pending(covered.state, KANAZAWA_Y)]).toEqual([null, []]);
    const two = send(emptyState(), F.yjpnb, tags([{ condition: "線状降水帯直前", areas: [{ code: "170010" }, { code: "170020" }] }]), t);
    const partial = send(two.state, F.hjpnb, tags([{ condition: "線状降水帯発生", areas: [{ code: "170020" }] }]), t + 30_000);
    expect([shownAreas(partial.state, KANAZAWA_Y), pending(partial.state, KANAZAWA_Y)]).toEqual([[["linearRainPredicted", ["170010"]]],
      pending(two.state, KANAZAWA_Y)]);
    // 自分の系列の予測の続報が全区域を隠されて採られ前の版が見えていたなら、changed/semantic でその subject の pending は 0（D-WITHDRAW=A）。
    const first = send(partial.state, F.yjpnb, (xml) => serial("2")(retime("2026-08-27T04:50:00+09:00")(tags([{ condition: "線状降水帯直前",
      areas: [{ code: "170010" }] }])(xml))), t + 60_000);
    const own = send(first.state, F.yjpnb, (xml) => serial("3")(retime("2026-08-27T04:58:00+09:00")(xml)), t + 90_000);
    expect([shownAreas(own.state, KANAZAWA_Y), shape(own), own.intents, pending(own.state, KANAZAWA_Y)]).toEqual([null,
      [[KANAZAWA_Y, "changed", "semantic"]], [], []]);
    // EVICT-PROTECT: normal で満杯の state で対応報（期限を過ぎた K 系列）を退去しても、aliased の VPOA50 は aliased のまま。
    const now = T0 + SHORT + 1_000;
    const paired = send(send(emptyState(), F.oa1).state, F.k1, undefined, T0 + 7).state;
    const seed = recordOf(paired)!;
    const full = filled([...paired.currents, ...Array.from({ length: 254 }, (_, index) => subjectRecord(seed, now, index))]);
    const evicting = receive(full, decodeFixture(F.k1, (xml) => eventId("N1")(retime(iso(now))(xml))), clock(now));
    expect([effective(evicting.state), effective(evicting.state, P), evicting.state.currents.length]).toEqual([null, "aliased", 256]);
  });
});

// P4-BRIEFING-FORECAST-001: 発生に隠れていた、発生より後に発表された予測を、発生が見えなくなったら音なしで出す。
describe("P4-BRIEFING-FORECAST-001 a forecast hidden by an observation comes back silently", () => {
  const TOYAMA_H = "normal/VPBS50/HJPNA202608270258", TOYAMA_Y = "normal/VPBS50/YJPNA202608270448", ISSUED = "2026-08-27T04:48:00+09:00";
  const t = (time: string) => at(`2026-08-27T${time}:00+09:00`);
  const retimed = (time: string) => retime(`2026-08-27T${time}:00+09:00`);
  const cards = (state: BriefingUnitState) => toBriefingView(state).currents.map((item) => [item.subject, item.source.reportDateTimeRaw, shownAreas(state, item.subject)]);
  // 差分: 前と後の区域。外れたときは後の代わりに理由。
  const moved = (changes: BriefingUnitStep["displayChanges"]) => changes.map((item) => {
    const codes = (side: typeof item.before) => side?.unit === "U-B" && side.current?.effective === "active" ? side.current.items.flatMap((entry) => entry.areas.map((area) => area.code)) : null;
    return [item.subject, codes(item.before), item.after == null ? item.removal : codes(item.after)];
  });
  const forecastOf = (...codes: string[]) => [["linearRainPredicted", codes]];
  const ishikawa = () => send(send(emptyState(), F.hjpnb).state, F.yjpnb).state;
  const cancelAt = (time: string) => (xml: string) => cancelOf("2")(retimed(time)(xml));

  // acceptance: P4-BF-T01（AC01・AC04・AC05）。
  it("P4-BF-T01 acceptance / AC01,AC04,AC05: the deadline of the observation shows the forecast with its own time and no notice", () => {
    const hidden = ishikawa();
    expect(cards(hidden).map(([subject]) => subject)).toEqual([KANAZAWA_H]);
    const gone = tick(hidden, t("05:08")), card = [KANAZAWA_Y, ISSUED, forecastOf("170020")];
    expect([tick(hidden, t("05:08") - 1).displayChanges, cards(gone.state), moved(gone.displayChanges), gone.intents]).toEqual([[], [card],
      [[KANAZAWA_H, ["170010", "170020"], "expired"], [KANAZAWA_Y, null, ["170020"]]], []]);
    // 保存して読み戻しても値は同じで、05:20 に起こしても同じ予測が出る。
    const decoded = roundTrip(hidden);
    if (decoded.kind !== "restored") throw new Error(decoded.reason);
    expect(decoded.state.currents).toEqual(hidden.currents);
    const woken = reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(hidden), clock: clock(t("05:20")) });
    expect([cards(woken.state), moved(woken.displayChanges), woken.intents]).toEqual([[card], [[KANAZAWA_Y, null, ["170020"]]], []]);
    const again = send(gone.state, F.yjpnb, undefined, t("05:10"));
    expect([shape(again), again.diagnostics, again.state === gone.state]).toEqual([[[KANAZAWA_Y, "unchanged", "duplicate"]], [], true]);
    // 観測の時刻だけが新しい続報は、見える形が変わるので鳴る。
    const observedLater = send(gone.state, F.yjpnb, (xml) => serial("2")(retimed("05:30")(xml)).replace("<Time>2026-08-27T04:40:00", "<Time>2026-08-27T05:20:00"));
    expect(channels(observedLater)).toEqual(["desktop:warning:updated", "sound:warning:updated"]);
    const end = tick(gone.state, t("07:48"));
    expect([cards(tick(gone.state, t("07:48") - 1).state), cards(end.state), moved(end.displayChanges), end.intents]).toEqual([[card], [],
      [[KANAZAWA_Y, ["170020"], "expired"]], []]);

    // 富山: 東部だけが見えている予測に、西部が音なしで加わる。
    const partial = send(send(emptyState(), F.hjpna).state, F.yjpna).state;
    expect(cards(partial)).toEqual([[TOYAMA_H, "2026-08-27T02:58:00+09:00", [["linearRainObserved", ["160020"]]]], [TOYAMA_Y, ISSUED, forecastOf("160010")]]);
    const whole = tick(partial, t("04:58"));
    expect([cards(whole.state), moved(whole.displayChanges), whole.intents]).toEqual([[[TOYAMA_Y, ISSUED, forecastOf("160010", "160020")]],
      [[TOYAMA_H, ["160020"], "expired"], [TOYAMA_Y, ["160010"], ["160010", "160020"]]], []]);
    expect(shape(send(whole.state, F.yjpna, undefined, t("05:00")))).toEqual([[TOYAMA_Y, "unchanged", "duplicate"]]);
    // 観測の時刻まで同じ続報は鳴らない。
    const same = send(whole.state, F.yjpna, (xml) => serial("2")(retimed("05:30")(xml)));
    expect([shape(same)[0][1], same.intents]).toEqual(["changed", []]);
    expect(cards(tick(whole.state, t("07:48")).state)).toEqual([]);
    // 全部隠れていた版の観測は、後の版の比べに使わない: 次の版で読めなかった観測が読めたら鳴る。
    const version = (state: BriefingUnitState, number: string, code: string, second: string) => send(state, F.yjpnb, (xml) => serial(number)(retimed(`04:5${number}`)(
      observations([rainItem("1", "甲", "100"), rainItem("2", "乙", second)])(tags([{ condition: "線状降水帯直前", areas: [{ code }] }])(xml)))));
    const unread = version(version(send(emptyState(), F.hjpnb).state, "1", "170020", "90").state, "2", "160010", "読めない");
    expect([unread, version(unread.state, "3", "160010", "90")].map(channels)).toEqual([["desktop:warning:activated", "sound:warning:activated"],
      ["desktop:warning:updated", "sound:warning:updated"]]);
  });

  // contractBoundary: P4-BF-T02（AC02、発表の時刻の比べ）。
  it("P4-BF-T02 contractBoundary / AC02: the report times decide which forecast comes back, not the order of arrival", () => {
    const swapped = send(send(emptyState(), F.yjpnb).state, F.hjpnb, undefined, t("04:50"));
    expect([moved(swapped.displayChanges), pending(swapped.state, KANAZAWA_Y)]).toEqual([[[KANAZAWA_H, null, ["170010", "170020"]], [KANAZAWA_Y, ["170020"], "replaced"]], []]);
    expect(cards(tick(swapped.state, t("05:08")).state)).toEqual([[KANAZAWA_Y, ISSUED, forecastOf("170020")]]);
    // 同じ時刻と、後に発表された発生に隠れた予測は、発生の期限の後も出ない（予測の期限は 07:48）。
    const equal = send(send(emptyState(), F.hjpnb, retimed("04:48")).state, F.yjpnb).state;
    const later = send(send(emptyState(), F.yjpnb).state, F.replayH).state;
    expect([[equal, "06:48"] as const, [later, "06:58"] as const].map(([state, end]) => [cards(state).length, cards(tick(state, t(end)).state)])).toEqual([[1, []], [1, []]]);
    // 発生の続報から能登が外れると、その場で音なしで出る。
    const narrowed = send(ishikawa(), F.hjpnb, (xml) => serial("2")(retimed("05:00")(tags([{ condition: "線状降水帯発生", areas: [{ code: "170010" }] }])(xml))));
    expect([shownAreas(narrowed.state, KANAZAWA_Y), narrowed.intents.filter((item) => item.subject === KANAZAWA_Y)]).toEqual([forecastOf("170020"), []]);
  });

  // acceptance: P4-BF-T03（AC02・AC03）。
  it("P4-BF-T03 acceptance / AC02,AC03: a cancelled observation shows the later forecast and notifies only the cancel", () => {
    const cancelled = send(ishikawa(), F.hjpnb, cancelAt("04:55"));
    expect([cards(cancelled.state), moved(cancelled.displayChanges), cancelled.intents.map((item) => [item.subject, item.channel, item.transition])]).toEqual([
      [[KANAZAWA_Y, ISSUED, forecastOf("170020")]], [[KANAZAWA_H, ["170010", "170020"], "cancelled"], [KANAZAWA_Y, null, ["170020"]]],
      [[KANAZAWA_H, "desktop", "cancelled"], [KANAZAWA_H, "sound", "cancelled"]]]);
    expect(cards(tick(cancelled.state, t("07:48")).state)).toEqual([]);
    // 能登を覆う発生がもう 1 つある間は隠れたまま。
    const second = send(ishikawa(), F.hjpnb, (xml) => eventId("HJPNC202608270320")(retimed("03:20")(xml)), t("04:50")).state;
    const one = send(second, F.hjpnb, cancelAt("04:55")).state;
    expect([shownAreas(one, KANAZAWA_Y), cards(tick(one, t("05:20")).state)]).toEqual([null, [[KANAZAWA_Y, ISSUED, forecastOf("170020")]]]);
    // 予測の後に発表された発生は、取り消しても予測を戻さない。
    const later = send(send(emptyState(), F.yjpnb).state, F.replayH).state;
    expect(cards(send(later, F.hjpnb, cancelAt("05:10")).state)).toEqual([]);
  });

  // contractBoundary: P4-BF-T05（AC04・AC05、取り直しと前の版の保存）。
  it("P4-BF-T05 contractBoundary / AC04,AC05: recovery changes follow the shown form and an older save still reads as the same report", () => {
    const hidden = ishikawa(), only = send(emptyState(), F.hjpnb).state;
    expect(moved(recoveryChanges(hidden, tick(hidden, t("05:08")).state))).toEqual([[KANAZAWA_H, ["170010", "170020"], "unknown"], [KANAZAWA_Y, null, ["170020"]]]);
    expect(recoveryChanges(only, send(only, F.yjpnb).state)).toEqual([]);
    // 前の版は、隠れた区域を捨てた東部だけの記録を保存していた。
    const toyama = send(send(emptyState(), F.hjpna).state, F.yjpna).state;
    const older = roundTrip({ ...toyama, currents: toyama.currents.map((item) => item.subject === TOYAMA_Y && item.effective === "active"
      ? { ...item, items: item.items.map((entry) => ({ ...entry, areas: entry.areas.slice(0, 1) })) } : item) });
    if (older.kind !== "restored") throw new Error(older.reason);
    expect(areasOf(recordOf(older.state, TOYAMA_Y))).toEqual(forecastOf("160010"));
    const refetched = receive(older.state, decodeXml(fixtureXml(F.yjpna), "VPBS50", undefined, "recovery"), clock(t("04:50")));
    expect([shape(refetched), refetched.diagnostics, refetched.state === older.state]).toEqual([[[TOYAMA_Y, "unchanged", "duplicate"]], [], true]);
  });
});

function filled(values: readonly BriefingCurrent[]): BriefingUnitState {
  return { ...emptyState(), currents: values };
}
// 満杯の試験の記録（KJPTK の Serial 1 の事実を持つ VPBS50 の active か、取消の記憶）。報の時刻は now の数分前で retainUntil の内側。
function subjectRecord(seed: BriefingCurrent, now: number, index: number,
  patch: Partial<{ operation: Operation; retainUntil: number; memory: boolean }> = {}): BriefingCurrent {
  const operation = patch.operation ?? "normal", series = `S${String(index).padStart(3, "0")}`, subject = `${operation}/VPBS50/${series}`;
  const reported = now - (600 - index) * 1_000;
  const source = { ...seed.source, operation, subject, reportDateTimeRaw: iso(reported) };
  const base = { subject, operation, headType: "VPBS50" as const, series, eventId: series, source };
  return patch.memory ? { ...base, retainUntil: reported + LONG, effective: "cancelled" }
    : seed.effective === "active" ? { ...seed, ...base, retainUntil: patch.retainUntil ?? reported + SHORT } : seed;
}
// I-U-B.capacityReserve の上界の形の記録: 制御文字と孤立したサロゲートを拒むので文字列は 1 単位 3 byte、系列は JSON で全部 2 byte になる
// 40 文字（「\」32 個と、index を 2 進で書いた「"」「\」8 個。256 件で一意）、
// ReportDateTime は A1 の形の 40 文字、InfoType は trim で消える U+000B 6 個＋2 文字、inputId 64 文字、operation は training。
const INHERITED_MARK_BYTES = Buffer.byteLength(',"inherited":true');
function boundRecord(headType: "VPBS50" | "VPOA50", index: number): BriefingCurrent {
  const kanji = (length: number) => "雨".repeat(length);
  const bits = Array.from({ length: 8 }, (_, at) => (index >> at) & 1 ? "\"" : "\\").join("");
  const series = `${"\\".repeat(32)}${bits}`, subject = `training/${headType}/${series}`;
  const reportDateTimeRaw = "9999-12-31T23:59:59.99999999999999-23:59";
  // 読み戻しが受ける上限いっぱいの source と未確認の印（P3-VM-AC08）。
  const source = { inputId: "i".repeat(64), origin: "recovery" as const, operation: "training" as const, family: headType, subject, reportDateTimeRaw,
    controlDateTimeRaw: reportDateTimeRaw,
    serialRaw: "1234567890", infoTypeRaw: `${"\u000b".repeat(6)}訂正` }, unconfirmed = { ...source };
  const text = { title: kanji(64), headline: kanji(192), editorialOffice: kanji(16), truncated: true };
  const areas = (count: number, from: number) => Array.from({ length: count }, (_, at) => ({ code: String(10_000_000 + from + at), name: kanji(16) }));
  // P3-NL-AC15 (2): 最長の通知の印も持つ。
  if (headType === "VPOA50") return { subject, operation: "training", headType, series, source, unconfirmed, notice: LONGEST_NOTICE,
    retainUntil: Date.parse(reportDateTimeRaw) + SHORT, effective: "held", holdUntil: -1.2345678901234567e-300, ...text, areas: areas(16, 0) };
  // P3-EF-AC10 (2): 見える記録の上界は期限切れの保留の印も持つ。
  // P3-EF-AC09: EventID の全体は系列と同じ 40 文字（JSON で 80 byte）。引き継いだ印は系列と違う EventID を要るので、上界には印の分を
  // 足し算で入れる（INHERITED_MARK_BYTES）。
  return { subject, operation: "training", headType, series, eventId: series, source, unconfirmed, notice: LONGEST_NOTICE,
    retainUntil: Date.parse(reportDateTimeRaw) + SHORT, effective: "active", expiryPending: true, ...text,
    items: Array.from({ length: 4 }, (_, at) => ({ kind: "unknown" as const, condition: kanji(16), areas: areas(4, at * 4) })),
    observations: Array.from({ length: 8 }, (_, at) => ({ part: "precipitation" as const, areaCode: String(10_000_000 + at), areaName: kanji(16),
      label: kanji(16), value: -123456.789, unit: kanji(8), approximation: "atLeast" as const, time: "2026-08-22T17:00:00+09:00" })) };
}
// I-U-B.capacityMeasurement の同時最大状態: 実配信の最大の記録の形（82_01_01、区域 3・観測 3）を 256 subject に置き、上界は 256 subject を
// 上限の長さの記録で満たす。どちらも pending と終端記録を byte の上限まで詰める。
function budgetState(bounded: boolean): BriefingUnitState {
  const sample = send(emptyState(), F.sample).state.currents[0];
  if (sample.headType !== "VPBS50") throw new Error("VPBS50 sample");
  const currents = Array.from({ length: 256 }, (_, index): BriefingCurrent => {
    if (bounded) return boundRecord("VPBS50", index);
    const series = `JPTE${String(index).padStart(12, "0")}`, subject = `normal/VPBS50/${series}`;
    return { ...sample, subject, series, eventId: series, source: { ...sample.source, subject, inputId: "i".repeat(36) } };
  });
  const intentBase = send(emptyState(), F.k1).intents[0];
  const sized = (index: number, disposition: BriefingIntent["disposition"]): BriefingIntent => ({ ...intentBase, id: `${intentBase.id}:${index}`,
    disposition, createdAt: T0, expiresAt: T0 + 180_000 });
  const bytes = (item: BriefingIntent) => Buffer.byteLength(JSON.stringify(item));
  const pendingIntents: BriefingIntent[] = [];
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
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-B restores failed and null pending with their fields and drops a started one", () => {
  const issued = send(emptyState(), F.k1);
  expect(issued.intents.length).toBeGreaterThanOrEqual(2);
  expectRestoreStarted({ intents: [issued.intents[0], issued.intents[1]], make: (intents) => ({ ...issued.state, intents }),
    restore: (state, at) => reduceBriefingUnit(emptyState(), { kind: "restore", persisted: briefingUnitCodec.encode(state), clock: at }),
    markOf: (state, subject) => state.currents.find((item) => item.subject === subject)?.notice });
});

// 受入条件 P4-RL-T01（表 §1.2 の U-B の行、P4-RL-AC02）: 表示から外れる差分の removal は消える所が付けた語。解除（released）は表示に残るので行が無い。
it("P4-RL-T01 acceptance / P4-RL-AC02: U-B removals are evicted, expired (also clock-pending and late), cancelled and replaced", () => {
  const removals = (step: BriefingUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.dueWallMs ?? null]] : []);
  const now = T0 + HOUR, seed = recordOf(send(emptyState(), F.k1).state)!;
  const full = Array.from({ length: 256 }, (_, index) => subjectRecord(seed, now, index));
  const pushed = receive(filled(full), decodeFixture(F.k1, (xml) => eventId("N1")(retime(iso(now))(xml))), clock(now));
  const short = send(emptyState(), F.hjpna).state, shortEnd = at("2026-08-27T02:58:00+09:00") + SHORT, H = short.currents[0].subject;
  const t = at("2026-08-27T04:48:00+09:00");
  const forecast = send(send(emptyState(), F.yjpna, undefined, t + 164 * 60_000).state, F.yjpnb, undefined, t + 164 * 60_000);
  const inverted = send(forecast.state, F.yjpnb, (xml) => serial("2")(retime("2026-08-27T05:18:00+09:00")(xml.replace(/<Information type="情報タグ">[\s\S]*?<\/Information>/, ""))),
    t + 165 * 60_000);
  expect([
    removals(pushed),
    removals(tick(short, shortEnd)),
    removals(reduceBriefingUnit(short, { kind: "deadline", clock: clock(shortEnd), basis: "unverified" })), // P4-RL-D-CLOCK-PENDING
    removals(inverted), // P4-RL-D-LATE=B: 遅着の採用で自分の系列の見える記録が消える
    removals(send(send(emptyState(), F.k1).state, F.kcancel)),
    removals(send(send(emptyState(), F.yjpnb, undefined, t).state, F.hjpnb, undefined, t + 30_000)),
  ]).toEqual([
    [[full[0].subject, "evicted", null]],
    [[H, "expired", shortEnd]],
    [[H, "expired", shortEnd]],
    [[KANAZAWA_Y, "expired", null]],
    [[K, "cancelled", null]],
    [[KANAZAWA_Y, "replaced", null]],
  ]);
});

// P4-UB-EVICT-ORDER-001: 見えている対応報のある aliased の VPOA50 は、容量の押し出しでその対応報の直前に回る（P4-UBE-D-ORDER=A・D-PLACE=A）。
describe("P4-UB-EVICT-ORDER-001 capacity eviction keeps a hidden VPOA50 until its counterpart's turn", () => {
  const J = "normal/VPBS50/JPTK202608221709", KOA = "normal/VPOA50/KJPTK202608221709";
  const hm = (value: string) => at(`2026-08-22T${value}+09:00`);
  const removals = (step: BriefingUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal]] : []);
  const notices = (step: BriefingUnitStep) => step.intents.map((item) => [item.subject, item.channel]);
  const shown = (state: BriefingUnitState) => toBriefingView(state).currents.map((item) => item.subject);
  const intentsOf = (state: BriefingUnitState, subject: string) => state.intents.filter((item) => item.subject === subject);
  const jOf = (xml: string) => eventId("JPTK202608221709")(xml);
  const newReport = (state: BriefingUnitState, id: string, now: string) =>
    receive(state, decodeFixture(F.k1, (xml) => eventId(id)(retime("2026-08-22T17:30:00+09:00")(xml))), clock(hm(now)));
  // 記録の後に subjectRecord を count 件足して 256 件の満杯にする（受理で積むと pending の byte の上限で取消の通知が外れる）。
  const fill = (state: BriefingUnitState, base: number, count: number) => {
    const seed = recordOf(state)!;
    return filled([...state.currents, ...Array.from({ length: count }, (_, index) => subjectRecord(seed, base, index))]);
  };
  const paired = () => send(send(emptyState(), F.k1, undefined, hm("17:09:01")).state, F.oa1, undefined, hm("17:09:02")).state;

  // regression: P4-UBE-T01（AC01 の (a)、VPBS50 が 1 つ）。
  it("P4-UBE-T01 regression / AC01: with one visible VPBS50 an older card is evicted and the K cancel releases the VPOA50", () => {
    const full = fill(paired(), T0, 254);
    const oldest = full.currents[2].subject;
    const pushed = newReport(full, "N1", "17:30:01");
    expect([effective(pushed.state, P), pushed.state.currents.length, recordOf(pushed.state, oldest), removals(pushed)])
      .toEqual(["aliased", 256, undefined, [[oldest, "evicted"]]]);
    const cancelled = send(pushed.state, F.k1, cancelOf("2"), hm("17:32:00"));
    expect([effective(cancelled.state, P), shown(cancelled.state).includes(P), intentsOf(cancelled.state, P), notices(cancelled)])
      .toEqual(["released", true, [], [[K, "desktop"], [K, "sound"]]]);
  });

  // regression: P4-UBE-T02 (ア)（AC01 の (b)、VPBS50 が 2 つ。p4-ub-vpoa50-cancel.json の残存 (1) の (c)）。
  it("P4-UBE-T02 regression / AC01 (b): with two VPBS50 the VPOA50 survives the K cancel and two evictions, then the J cancel releases it", () => {
    const three = send(paired(), F.k1, jOf, hm("17:09:03")).state;
    const full = fill(three, T0, 253);
    const oldest = full.currents[3].subject;
    const kCancelled = send(full, F.k1, cancelOf("2"), hm("17:29:00"));
    expect(effective(kCancelled.state, P)).toBe("aliased");
    const first = newReport(kCancelled.state, "N1", "17:30:01");
    expect(recordOf(first.state)).toBeUndefined();
    const second = newReport(first.state, "N2", "17:30:02");
    expect([effective(second.state, P), recordOf(second.state, oldest)]).toEqual(["aliased", undefined]);
    const cancelled = send(second.state, F.k1, (xml) => cancelOf("2")(jOf(xml)), hm("17:32:00"));
    expect([effective(cancelled.state, P), shown(cancelled.state).includes(P), intentsOf(cancelled.state, P)]).toEqual(["released", true, []]);
  });

  // regression: P4-UBE-T02 (イ)（AC01 の (c)、2 つの対応報が両方見えている間は順の後の方の鍵を採る）。
  it("P4-UBE-T02 regression / AC01 (c): while both counterparts are visible the VPOA50 waits for the later one", () => {
    const later = (xml: string) => retime("2026-08-22T17:15:00+09:00")(jOf(xml));
    const three = send(paired(), F.k1, later, hm("17:15:01")).state;
    const full = fill(three, hm("17:20:00"), 253);
    const pushed = newReport(full, "N1", "17:30:01");
    expect([effective(pushed.state, P), recordOf(pushed.state), removals(pushed)]).toEqual(["aliased", undefined, [[K, "evicted"]]]);
    const cancelled = send(pushed.state, F.k1, (xml) => cancelOf("2")(later(xml)), hm("17:32:00"));
    expect([effective(cancelled.state, P), shown(cancelled.state).includes(P), intentsOf(cancelled.state, P), notices(cancelled)])
      .toEqual(["released", true, [], [[J, "desktop"], [J, "sound"]]]);
  });

  // regression: P4-UBE-T02 (ウ)（P4-UBE-D-TIE=A、同じ対応報に 2 件が隠れる組は元の ReportDateTime → subject の順）。
  it("P4-UBE-T02 regression / D-TIE: two VPOA50 hidden behind one K keep their own order", () => {
    const k1 = send(emptyState(), F.k1, undefined, hm("17:09:01")).state;
    const koa = send(k1, F.oa1, eventId("KJPTK202608221709"), hm("17:09:02")).state;
    const both = send(koa, F.oa1, undefined, hm("17:09:03")).state;
    expect(both.currents.map((item) => item.subject)).toEqual([K, KOA, P]);
    const pushed = newReport(fill(both, hm("17:30:00"), 253), "N1", "17:30:01");
    expect([recordOf(pushed.state, P), effective(pushed.state, KOA), effective(pushed.state), removals(pushed)]).toEqual([undefined, "aliased", "active", []]);
    const cancelled = send(pushed.state, F.k1, cancelOf("2"), hm("17:32:00"));
    expect([effective(cancelled.state, KOA), shown(cancelled.state).includes(KOA), intentsOf(cancelled.state, KOA), notices(cancelled)])
      .toEqual(["released", true, [], [[K, "desktop"], [K, "sound"]]]);
  });

  // contractBoundary: P4-UBE-T03（AC02、対応報の番が来たときは隠れた VPOA50 が先で、対応報は次）。
  it("P4-UBE-T03 contractBoundary / AC02: when the counterpart is the oldest the hidden VPOA50 goes first and the K card next", () => {
    const first = newReport(fill(paired(), hm("17:30:00"), 254), "N1", "17:30:01");
    expect([recordOf(first.state, P), effective(first.state), shown(first.state).includes(K), removals(first)]).toEqual([undefined, "active", true, []]);
    const second = newReport(first.state, "N2", "17:30:02");
    expect([recordOf(second.state), removals(second)]).toEqual([undefined, [[K, "evicted"]]]);
  });
});
