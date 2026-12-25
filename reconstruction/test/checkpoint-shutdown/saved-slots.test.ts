import { promises as fileSystem } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import type { JsonValue, RuntimeUnitId, RuntimeUnitStates } from "../../contracts/p2-shared-runtime.types";
import { CheckpointCoordinator } from "../../src/checkpoint/checkpoint";
import { linkedUnitCodecs, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";

const samples = "reconstruction/test/checkpoint-shutdown/saved-slots";
const temporary: string[] = [];

type Report = Readonly<{ effective: string; source: Readonly<{ subject: string; family: string; reportDateTimeRaw: string;
  controlDateTimeRaw: string | null; serialRaw: string | null; infoTypeRaw: string | null }> | null }>;
const reports = (records: readonly Report[]) => records.map(({ effective, source }) => [effective, source?.subject, source?.family,
  source?.reportDateTimeRaw, source?.controlDateTimeRaw, source?.serialRaw, source?.infoTypeRaw]);

// 期待は見本の JSON を読んで手で書く（P4-SMG-T01）。
function row<U extends RuntimeUnitId>(unit: U, slot: "A" | "B", facts: (state: RuntimeUnitStates[U]) => unknown, expected: unknown) {
  return { unit, slot, expected, decode: (payload: JsonValue) => {
    const decoded = linkedUnitCodecs[unit]!.decode(payload);
    if (decoded.kind !== "restored") throw new Error(decoded.reason);
    return { state: decoded.state, facts: facts(decoded.state) };
  } };
}
const rows = [
  row("U-E", "A", (state) => state.notices.map((notice) => [notice.eventId, notice.operation, notice.firstReportNotified, notice.warningNotified,
    notice.notifiedMaximumRank, notice.families.map((last) => [last.family, last.reportDateTimeRaw, last.controlDateTimeRaw, last.serialRaw, last.cancelled])]),
  [["20240417231454", "normal", true, false, -1, [["VXSE45", "2024-04-17T23:14:57+09:00", "2024-04-17T14:14:57Z", "1", false]]]]),
  row("U-T", "B", (state) => reports([...state.forecasts, ...state.observations]), [
    ["active", "normal/VTSE41/20110311144640", "VTSE41", "2011-03-11T15:00:00+09:00", "2011-03-11T06:00:00Z", "", "発表"],
    ["active", "normal/tsunamiObservation:VTSE51/20110311144640", "VTSE51", "2011-03-11T15:01:00+09:00", "2011-03-11T06:01:55Z", "3", "発表"]]),
  row("U-Q", "B", (state) => [state.longPeriods.length, state.earthquakes.map((quake) => [quake.eventId, quake.operation, reports(quake.contributions)]),
    state.daily.normal.recent.length, state.daily.training.recent.map((quake) => quake.eventId), state.daily.test.recent.length],
  [0, [["20091001134500", "training", [
    ["active", "training/VXSE53/20091001134500", "VXSE53", "2009-10-01T13:50:00+09:00", "2009-10-01T04:50:01Z", "1", "発表"]]]],
  0, ["20091001134500"], 0]),
  row("U-N", "A", (state) => reports([...state.currents, ...state.information]), [
    ["active", "normal/nankai/current", "VYSE50", "2020-05-12T16:20:00+09:00", "2020-05-12T07:20:33Z", "", "発表"],
    ["active", "normal/VYSE50/20200512162000", "VYSE50", "2020-05-12T16:20:00+09:00", "2020-05-12T07:20:33Z", "", "発表"]]),
  row("U-V", "A", (state) => reports([...state.alerts, ...state.eruptions, ...state.ashfalls]), [
    ["active", "normal/volcano:alert/315", "VFVO50", "2020-05-22T13:26:00+09:00", "2020-05-22T04:26:36Z", "", "発表"],
    ["active", "normal/VFVO52/20200522144900_306", "VFVO52", "2020-05-22T14:49:00+09:00", "2020-05-22T05:49:47Z", "1", "発表"]]),
  row("U-R", "A", (state) => reports(state.currents), [
    ["active", "normal/VXKO50/123456789012", "VXKO50", "2019-05-27T09:00:00+09:00", "2019-05-27T00:00:00Z", "3", "発表"]]),
  row("U-F", "A", (state) => reports(state.subjects), [
    ["active", "normal/VPWP50/稚内地方気象台", "VPWP50", "2023-06-22T05:00:00+09:00", "2023-06-21T20:00:00Z", "", "発表"]]),
  row("U-B", "A", (state) => reports(state.currents), [
    ["active", "normal/VPBS50/HJPNB202608270308", "VPBS50", "2026-08-27T03:08:00+09:00", "2026-08-26T18:08:35Z", "1", "発表"]]),
  row("U-M", "A", (state) => reports([...state.tornado, ...state.heat, ...state.transient]), [
    ["active", "normal/tornado/気象庁本庁/東京都竜巻注意情報", "VPHW51", "2014-02-12T13:19:00+09:00", "2014-02-12T04:19:00Z", "1", "発表"]]),
  row("U-Y", "B", (state) => reports([...state.analysis, ...state.probability]), [
    ["active", "normal/typhoonAnalysis/TC2001", "VPTW60", "2020-09-28T18:50:00+09:00", "2020-09-28T09:47:11Z", "4", "発表"]]),
];

// 持ち主の契約が読み方を変える欄（P4-SMG-AC02 (3)）。津波の観測の 3 つの欄は P4-NOTICE-MARK-001、「復旧不足」は P4-VOLCANO-RECORD-001。
// 津波の元の報の controlDateTimeRaw も同じ名で外れるので、表の期待で見る。
const movedKeys: Partial<Record<RuntimeUnitId, readonly string[]>> = {
  "U-T": ["controlDateTimeRaw", "revision", "fragments"], "U-V": ["shortfalls"],
};
// P4-NOTICE-MARK-001 は possible を unknown と読む。unattempted と読むと、取消を知らせなくなる。
const evidenceKeys = ["evidence", "deliveryEvidence"];

afterEach(async () => {
  for (const path of temporary.splice(0)) await fileSystem.rm(path, { recursive: true, force: true });
});

it.each(rows)("P4-SMG-T01 contractBoundary / P4-SMG-AC02・AC05: $unit still reads the slot main a0156b68 wrote, and saves it again as the same state",
  async ({ unit, slot, expected, decode }) => {
    const directory = await fileSystem.mkdtemp(join(tmpdir(), "fleq-saved-slots-"));
    temporary.push(directory);
    await fileSystem.copyFile(join(samples, `${unit}-${slot}.json`), join(directory, `${unit}-${slot}.json`));
    const open = () => new CheckpointCoordinator(directory, linkedUnitCodecs, nodeCheckpointFileSystem(), () => ({ wallTimeMs: 0, monotonicMs: 0 }), () => {});
    const coordinator = open();
    const restored = coordinator.restoreUnit(unit);
    if (restored.kind !== "restored") throw new Error(`${unit} is ${restored.kind}`);
    const { state, facts } = decode(restored.envelope.payload);
    expect(facts).toEqual(expected);
    // AC02 (1)(2): 電文の字と通知の印を含むほかの欄は file のまま。足された欄は許す。
    const saved: Readonly<{ payload: object }> = JSON.parse(await fileSystem.readFile(join(samples, `${unit}-${slot}.json`), "utf8"),
      (key, value: unknown) => evidenceKeys.includes(key) ? expect.stringMatching(/^(possible|unknown)$/)
        : movedKeys[unit]?.includes(key) ? undefined : value);
    expect(state).toMatchObject(saved.payload);

    const generation = restored.envelope.generation + 1;
    const captured = coordinator.capture(unit, state, generation, "saved-slots", { inputIds: [], retryReason: "notRetry" }, restored.envelope.inputBoundary);
    if (captured.request == null) throw new Error(captured.result.reason);
    const { result } = await coordinator.executeCheckpoint(captured.request, "saved-slots", [], "notRetry");
    expect(result.kind).toBe("acknowledged");
    const again = open().restoreUnit(unit);
    if (again.kind !== "restored") throw new Error(`${unit} is ${again.kind} after the save`);
    expect(again.envelope.generation).toBe(generation);
    expect(decode(again.envelope.payload).state).toEqual(state);
  });
