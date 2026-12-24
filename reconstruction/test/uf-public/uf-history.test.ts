import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { DecodedMaterial } from "../../contracts/p1-parser-boundary.types";
import type { WeatherTimeseriesUnitState, WeatherTimeseriesUnitStep } from "../../contracts/p2-weather-timeseries-unit.types";
import { decodeMaterial } from "../../src/decode-material/decode-material";
import { ingestXmlData } from "../../src/ingress/ingress";
import { reduceWeatherTimeseriesUnit, weatherTimeseriesUnitCodec } from "../../src/units/weather-timeseries/weather-timeseries-unit";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { projectSnapshot } from "../../src/view-projector/view-projector";
import type { SnapshotProjectionState } from "../../contracts/p2-snapshot-sse.types";
import { decode, projectionInput, received, startup, step } from "../snapshot-sse/projection-fixture";
import type { Step } from "../snapshot-sse/projection-fixture";

// P4-TG-AC01（P3-UFP-AC02・AC04 の後）: corpus の列を流したときの判断・結果・通知の件数・次の期限と、画面の要約の行を、読める値で比べる。
// 件数・最高の区分・次の期限は元の XML（期間の終わりと報時刻＋7 日、危険度の Code）から手で出した値、残りは発注 1 の前の製品の値。
const office = (xml: string, name: string) => xml.replace(/<EditorialOffice>[^<]*<\/EditorialOffice>/, `<EditorialOffice>${name}</EditorialOffice>`);
// Head の無い報（head_missing の fixture）は報時刻を持たないので、固定の時刻を当てる。
const reportAt = (xml: string) => Date.parse(/<ReportDateTime>([^<]+)<\/ReportDateTime>/.exec(xml)?.[1] ?? "2026-06-05T17:00:00+09:00");
const shiftReport = (xml: string, hours: number) => xml.replace(/<ReportDateTime>([^<]+)<\/ReportDateTime>/, (_all, raw: string) =>
  `<ReportDateTime>${new Date(Date.parse(raw) + hours * 3_600_000).toISOString().replace(".000Z", "+00:00")}</ReportDateTime>`);
const JUNE = ["81_02_01_260605_VPWP50_high_severity", "81_03_01_260605_VPWP50_unknown_code", "81_04_01_260605_VPWP50_cancel",
  "81_05_01_260605_VPWP50_head_missing", "81_06_01_260605_VPWP50_criteria_period", "81_07_01_260605_VPWP50_local_area",
  "81_08_01_260605_VPWP50_criteria_property_sibling", "81_09_01_260605_VPWP50", "81_09_01_260605_VPWP50_local_identity"];
const JANUARY = ["81_01_01_260129_VPWP50", "81_01_02_260129_VPWP50", "81_01_03_260129_VPWP50", "81_01_04_251222_VPWP50"];
// JUNE[0] と同じ官署への続報: 重複・古い報・新しい報。
const FOLLOW: readonly (readonly [string, number])[] = [["duplicate", 0], ["stale", -1], ["newer", 1]];

function material(file: string, name: string, hours: number, edit: (xml: string) => string = (xml) => xml): Readonly<{ material: DecodedMaterial; at: number }> {
  const xml = edit(shiftReport(office(readFileSync(`test/fixtures/${file}.xml`, "utf8"), name), hours));
  const entered = ingestXmlData({ inputId: `${file}/${name}/${hours}`, inputSequence: 1, receivedAt: reportAt(xml), origin: "replay",
    kind: "replay", body: Buffer.from(xml), headType: "VPWP50" });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  const decoded = decodeMaterial(entered.item);
  if (decoded.kind !== "decoded") throw new Error(decoded.diagnostic.reason);
  return { material: decoded.material, at: reportAt(xml) + 60_000 };
}
const empty = (): WeatherTimeseriesUnitState => ({ schemaVersion: "p2-weather-timeseries-unit-v8", contentRevision: 0, subjects: [],
  gates: [], intents: [], persistence: { kind: "saved", currentGeneration: 0, savedGeneration: 0, savedCapturedAt: null, savedAckAt: null,
    dirtySince: null } });

const jst = (ms: number) => `${new Date(ms + 9 * 3_600_000).toISOString().replace(".000Z", "")}+09:00`;
const decisionText = (item: WeatherTimeseriesUnitStep["decisions"][number]) => item.decision === "changed"
  ? `changed ${item.change} ${item.currentEstablished == null ? "未確立" : "確立"}` : item.decision === "capacityExceeded" ? item.decision : `${item.decision} ${item.reason}`;
const outcomeText = (event: WeatherTimeseriesUnitStep["outcomes"][number]) => event.kind === "recoveryApplied" ? `${event.kind} ${event.coverage.length}官署`
  : [event.kind, ...event.subjects.map((item) => `{${item.transition} ${item.facts.periodCount}期間 最大${item.facts.knownMaxCode} ${
    item.changedFields.join(",")} ← ${item.source?.inputId}}`)].join(" ");

type Trace = { label: string; decision: string; line: string };
function trace(): Trace[] {
  const rows: Trace[] = [];
  const note = (label: string, result: WeatherTimeseriesUnitStep) => rows.push({ label,
    decision: result.decisions.map((item) => item.decision === "changed" ? item.decision : item.decision === "unchanged" ? item.reason
      : item.decision === "rejected" ? item.reason : item.decision).join(","),
    line: [label, result.decisions.map(decisionText).join("・"), result.outcomes.map(outcomeText).join("・"), `通知${result.intents.length}件`,
      `次の期限 ${result.nextDeadline?.wallTimeMs == null ? "なし" : jst(result.nextDeadline.wallTimeMs)}`].join(" | ") });
  const receive = (label: string, state: WeatherTimeseriesUnitState, file: string, name: string, hours = 0) => {
    const { material: input, at } = material(file, name, hours);
    const result = reduceWeatherTimeseriesUnit(state, { kind: "receive", material: input, clock: { wallTimeMs: at, monotonicMs: rows.length + 1 } });
    note(label, result);
    return result.state;
  };
  let january = empty();
  JANUARY.forEach((file, index) => { january = receive(`jan:${file}`, january, file, `jan${index}`); });
  let june = empty();
  JUNE.forEach((file, index) => { june = receive(`jun:${file}`, june, file, `jun${index}`); });
  for (const [kind, hours] of FOLLOW) june = receive(`jun:${kind}`, june, JUNE[0], "jun0", hours);
  // 全ての validUntil より後の期限、保存形を空の owner へ復元し、その上へもう 1 通。
  const last = Math.max(...june.subjects.map((item) => item.validUntil ?? 0));
  const expired = reduceWeatherTimeseriesUnit(june, { kind: "deadline", clock: { wallTimeMs: last + 1, monotonicMs: 90 } });
  note("jun:deadline", expired);
  const restored = reduceWeatherTimeseriesUnit(empty(), { kind: "restore", persisted: weatherTimeseriesUnitCodec.encode(expired.state),
    clock: { wallTimeMs: last + 2, monotonicMs: 91 } });
  note("jun:restore", restored);
  receive("jun:afterRestore", restored.state, JUNE[1], "jun1", 2);
  return rows;
}

// T01 の 6 月の列を runtime（owner と publisher）に通し、続報・期限切れ・再起動・その後の 1 通の 4 段で、U-F の要約の通常の行を読む。
async function summaryRows(): Promise<string[]> {
  const rows: string[] = [];
  type Line = { current: Step; previous: SnapshotProjectionState | null };
  const project = (line: Line, nowMs: number, label?: string) => {
    // 拒否された報や重複した報では snapshot は変わらない。
    const result = projectSnapshot(projectionInput(line.current, nowMs), line.previous);
    if (result.kind === "projected") line.previous = result.state;
    if (label == null) return;
    if (result.kind !== "projected") { rows.push(`${label}: ${result.kind}`); return; }
    const [normal] = result.snapshot.current.weatherTimeseries.items;
    rows.push(`${label}: ${normal.activeCount}件 最高 ${normal.highestSeverity} 危険度不明 ${JSON.stringify(normal.unknownCode)} 未確認 ${JSON.stringify(normal.unconfirmed)}`);
  };
  let monotonicMs = 2;
  const feed = async (line: Line, file: string, name: string, hours: number, label?: string) => {
    const { at } = material(file, name, hours);
    line.current = await step(line.current.state, received("run", decode(file, "VPWP50", (xml) => shiftReport(office(xml, name), hours), `${file}/${name}/${hours}`),
      { wallTimeMs: at, monotonicMs: monotonicMs++ }));
    project(line, at, label);
  };
  const open = async (clock: { wallTimeMs: number; monotonicMs: number }, restored?: Parameters<typeof startup>[1]): Promise<Line> =>
    ({ current: await startup(clock, restored), previous: null });
  const june = await open({ wallTimeMs: 1780650000000, monotonicMs: 1 });
  for (const [index, file] of JUNE.entries()) await feed(june, file, `jun${index}`, 0);
  for (const [kind, hours] of FOLLOW) await feed(june, JUNE[0], "jun0", hours, kind === "newer" ? "続報の後" : undefined);
  const unit = june.current.state.units["U-F"];
  const last = Math.max(...unit.subjects.map((item) => item.validUntil ?? 0));
  const expiredClock = { wallTimeMs: last + 1, monotonicMs: 90 };
  june.current = await step(june.current.state, { kind: "tick", clock: expiredClock });
  project(june, last + 1, "期限切れの後");
  const saved = june.current.state.units["U-F"];
  const none = { kind: "empty" } as const;
  const restoredLine = await open({ wallTimeMs: last + 2, monotonicMs: 91 }, { "U-E": none, "U-W": none, "U-F": { kind: "restored", slot: "A",
    envelope: { schemaVersion: saved.schemaVersion, unit: "U-F", generation: 1, capturedAt: last, payload: linkedUnitCodecs["U-F"]!.encode(saved), sha256: "0".repeat(64) } },
  "U-T": none, "U-Q": none, "U-N": none, "U-V": none, "U-L": none, "U-R": none, "U-B": none, "U-M": none, "U-Y": none });
  project(restoredLine, last + 2, "再起動の後");
  await feed(restoredLine, JUNE[1], "jun1", 2, "その後の 1 通の後");
  return rows;
}

const BASE_DECISIONS: readonly string[] = [
  "jan:81_01_01_260129_VPWP50=changed",
  "jan:81_01_02_260129_VPWP50=changed",
  "jan:81_01_03_260129_VPWP50=changed",
  "jan:81_01_04_251222_VPWP50=changed",
  "jun:81_02_01_260605_VPWP50_high_severity=changed",
  "jun:81_03_01_260605_VPWP50_unknown_code=changed",
  "jun:81_04_01_260605_VPWP50_cancel=changed",
  "jun:81_05_01_260605_VPWP50_head_missing=headMissing",
  "jun:81_06_01_260605_VPWP50_criteria_period=changed",
  "jun:81_07_01_260605_VPWP50_local_area=changed",
  "jun:81_08_01_260605_VPWP50_criteria_property_sibling=changed",
  "jun:81_09_01_260605_VPWP50=changed",
  "jun:81_09_01_260605_VPWP50_local_identity=identityMissing",
  "jun:duplicate=duplicate",
  "jun:stale=stale",
  "jun:newer=changed",
  "jun:deadline=changed,changed,changed",
  "jun:restore=",
  "jun:afterRestore=changed",
];
const TRACE: readonly string[] = [
  "jan:81_01_01_260129_VPWP50 | changed semantic 確立 | accepted {active 3076期間 最大11 source,effective,periods,validUntil,retainUntil ← 81_01_01_260129_VPWP50/jan0/0} | 通知0件 | 次の期限 2023-06-25T00:00:00+09:00",
  "jan:81_01_02_260129_VPWP50 | changed semantic 確立 | accepted {active 2668期間 最大11 source,effective,periods,validUntil,retainUntil ← 81_01_02_260129_VPWP50/jan1/0} | 通知0件 | 次の期限 2023-06-25T00:00:00+09:00",
  "jan:81_01_03_260129_VPWP50 | changed semantic 確立 | accepted {active 2260期間 最大11 source,effective,periods,validUntil,retainUntil ← 81_01_03_260129_VPWP50/jan2/0} | 通知0件 | 次の期限 2023-06-25T00:00:00+09:00",
  "jan:81_01_04_251222_VPWP50 | changed semantic 確立 | accepted {active 1792期間 最大11 source,effective,periods,validUntil,retainUntil ← 81_01_04_251222_VPWP50/jan3/0} | 通知0件 | 次の期限 2023-06-25T00:00:00+09:00",
  "jun:81_02_01_260605_VPWP50_high_severity | changed semantic 確立 | accepted {active 11期間 最大50 source,effective,periods,validUntil,retainUntil ← 81_02_01_260605_VPWP50_high_severity/jun0/0} | 通知0件 | 次の期限 2026-06-06T03:00:00+09:00",
  "jun:81_03_01_260605_VPWP50_unknown_code | changed semantic 確立 | accepted {active 4期間 最大31 source,effective,periods,validUntil,retainUntil ← 81_03_01_260605_VPWP50_unknown_code/jun1/0} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_04_01_260605_VPWP50_cancel | changed semantic 確立 | accepted {cancelled 0期間 最大null source,effective,periods,validUntil,retainUntil ← 81_04_01_260605_VPWP50_cancel/jun2/0} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_05_01_260605_VPWP50_head_missing | rejected headMissing |  | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_06_01_260605_VPWP50_criteria_period | changed semantic 確立 | accepted {active 12期間 最大41 source,effective,periods,validUntil,retainUntil ← 81_06_01_260605_VPWP50_criteria_period/jun4/0} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_07_01_260605_VPWP50_local_area | changed semantic 確立 | accepted {active 14期間 最大null source,effective,periods,validUntil,retainUntil ← 81_07_01_260605_VPWP50_local_area/jun5/0} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_08_01_260605_VPWP50_criteria_property_sibling | changed semantic 確立 | accepted {active 3期間 最大41 source,effective,periods,validUntil,retainUntil ← 81_08_01_260605_VPWP50_criteria_property_sibling/jun6/0} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
  "jun:81_09_01_260605_VPWP50 | changed semantic 確立 | deadlineApplied {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_02_01_260605_VPWP50_high_severity/jun0/0} {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_03_01_260605_VPWP50_unknown_code/jun1/0} {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_07_01_260605_VPWP50_local_area/jun5/0} {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_08_01_260605_VPWP50_criteria_property_sibling/jun6/0}・accepted {active 16704期間 最大20 source,effective,periods,validUntil,retainUntil ← 81_09_01_260605_VPWP50/jun7/0} | 通知0件 | 次の期限 2026-06-06T06:00:00+09:00",
  "jun:81_09_01_260605_VPWP50_local_identity | rejected identityMissing |  | 通知0件 | 次の期限 2026-06-06T06:00:00+09:00",
  "jun:duplicate | unchanged duplicate |  | 通知0件 | 次の期限 2026-06-06T06:00:00+09:00",
  "jun:stale | unchanged stale |  | 通知0件 | 次の期限 2026-06-06T06:00:00+09:00",
  "jun:newer | changed semantic 確立 | accepted {active 11期間 最大50 source,effective,periods,validUntil,retainUntil ← 81_02_01_260605_VPWP50_high_severity/jun0/1} | 通知0件 | 次の期限 2026-06-06T03:00:00+09:00",
  "jun:deadline | changed semantic 未確立・changed semantic 未確立・changed semantic 未確立 | deadlineApplied {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_06_01_260605_VPWP50_criteria_period/jun4/0} {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_09_01_260605_VPWP50/jun7/0} {noActiveItems 0期間 最大null effective,periods,validUntil ← 81_02_01_260605_VPWP50_high_severity/jun0/1} | 通知0件 | 次の期限 2026-06-12T17:00:00+09:00",
  "jun:restore |  | recoveryApplied 7官署 | 通知0件 | 次の期限 2026-06-12T17:00:00+09:00",
  "jun:afterRestore | changed semantic 確立 | accepted {active 4期間 最大31 source,effective,periods,validUntil,retainUntil ← 81_03_01_260605_VPWP50_unknown_code/jun1/2} | 通知0件 | 次の期限 2026-06-06T00:00:00+09:00",
];
const SUMMARY: readonly string[] = [
  '続報の後: 3件 最高 specialWarning 危険度不明 {} 未確認 {"unreadableReport":1}',
  '期限切れの後: 0件 最高 null 危険度不明 {} 未確認 {"unreadableReport":1}',
  '再起動の後: 0件 最高 null 危険度不明 {} 未確認 {"startup":8}',
  'その後の 1 通の後: 1件 最高 warning 危険度不明 {"unknown":2} 未確認 {"startup":7}',
];

describe("P4-TG-T01 / T02 / T03 corpus history: decisions, deadlines, the summary row and the saved field names", () => {
  it("P4-TG-T01 (P3-UFP-T01): decisions, outcomes, intents and nextDeadline are the readable values at every step", () => {
    const rows = trace();
    // 入力が狙った採否になっていること（同じ鍵の重複だと比較が空振りする）。
    expect(rows.map((row) => `${row.label}=${row.decision}`)).toEqual(BASE_DECISIONS);
    expect(rows.map((row) => row.line)).toEqual(TRACE);
  });

  it("P4-TG-T02 (P3-UFP-T02): the normal U-F summary row after the follow-up, the expiry, the restart and one more report", async () => {
    expect(await summaryRows()).toEqual(SUMMARY);
  });

  // 契約境界（保存の形）: 欄を足すか外すときは schemaVersion も変える。
  it("P4-TG-T03: the saved field names of a record with an unreadable mark and an unconfirmed mark", () => {
    const remark = (xml: string) => xml.replace("<Kind>", "<Kind><Remark>x</Remark>");
    const receive = (state: WeatherTimeseriesUnitState, edit: (xml: string) => string) => {
      const { material: input, at } = material(JUNE[0], "mark", 0, edit);
      return reduceWeatherTimeseriesUnit(state, { kind: "receive", material: input, clock: { wallTimeMs: at, monotonicMs: 1 } }).state;
    };
    const held = receive(receive(empty(), remark), (xml) => remark(xml).replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"));
    const saved = weatherTimeseriesUnitCodec.encode(held);
    expect(Object.keys(saved).sort()).toEqual(["gates", "intents", "schemaVersion", "subjects"]);
    expect(Object.keys(saved.subjects[0]).sort()).toEqual(["affectedScope", "areas", "attributes", "effective", "kinds", "lastKnown", "locals", "operation",
      "periods", "retainUntil", "series", "source", "strings", "subject", "unavailableReason", "unreadable", "validUntil", "values"]);
    expect(Object.keys(saved.gates[0]).sort()).toEqual(["operation", "source", "subject", "unconfirmed"]);
  });
});
