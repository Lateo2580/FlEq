import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimePublishedOutcome, RuntimeUnitId } from "../../contracts/p2-shared-runtime.types";
import type { LegacyNotifyCategory, OwnerNotice } from "../../contracts/p3-cli-repl.types";
import type { FailedReport, OwnerReply } from "../../contracts/p3-execution-split.types";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { linkedUnitTable } from "../../src/runtime/composition-root";
import { initialUnits } from "../../src/runtime/owner-runtime";
import { width } from "../../src/terminal/format";
import { terminalReport } from "../../src/terminal/material";
import type { TerminalOptions } from "../../src/terminal/output";
import { at, decodeFixture, harness, inputDoneOf, reportOf } from "./terminal-fixture";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(21, 13, 30)); });
afterEach(() => { vi.useRealTimers(); });

type Place = Exclude<OwnerNotice, { kind: "viewStopped" }>["place"];
const WAV = "reconstruction/assets/sounds/weather-warning.wav";
const PLACES: readonly Place[] = ["urgent", "seismic", "weatherCurrent", "deferred"];
const stopped = (place: Place): OwnerNotice => ({ place, kind: "stopped", fromWallMs: at(21, 12, 0) });
const hung = (place: Place): OwnerNotice => ({ place, kind: "unresponsive", fromWallMs: at(21, 12, 0) });
const back = (place: Place): OwnerNotice => ({ place, kind: "responded", fromWallMs: at(21, 12, 0), toWallMs: at(21, 13, 30) });
// 知らせ 1 つの端末の行・通知の本文・音。残りの場所の 2 行目は一番広い 100 桁でも折れるので、折り返し（次の行の頭の 2 桁）を戻して見る。
async function shown(item: OwnerNotice, settings: Partial<NotificationSettings> = {}, options: TerminalOptions = {}) {
  const sounds: string[] = [];
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 200, configurable: true, writable: true });
  try {
    const h = harness({ notification: { notify: {}, sound: true, mute: null, version: 0, ...settings }, sound: async (asset) => { sounds.push(asset); }, ...options });
    h.output.sink.ownerNotice(item);
    await h.output.close();
    return { lines: h.lines.join("\n").replaceAll("\n  ", "").split("\n"), notices: h.notices, sounds };
  } finally {
    if (columns == null) Reflect.deleteProperty(process.stdout, "columns"); else Object.defineProperty(process.stdout, "columns", columns);
  }
}
const only = (category: LegacyNotifyCategory): Partial<NotificationSettings> => ({ mute: { endsAtMonotonicMs: null, until: null, rules: [{ category, level: "critical" }] } });
const framed = (title: string, ...body: string[]) => [`━ ${title} ${"━".repeat(100 - width(title) - 3)}`, ...body, "━".repeat(100)];

describe("P4-RF-T06 受入条件 場所の停止・無応答・戻りの知らせ（P4-RF-AC05 (1)(2)(5)(6)）", () => {
  // 期待の字は契約の AC05 の場面と p4-report-fault-tables.md から。
  it.each([
    ["urgent", "緊急地震速報など", "緊急地震速報・津波・南海トラフ・火山"], ["seismic", "地震", "地震"], ["weatherCurrent", "気象警報", "気象警報"],
    ["deferred", "洪水など", "気象の時系列・土砂災害・洪水・気象防災速報・地方の情報・台風"],
  ] as const)("%s: 停止と無応答は名前の付いた帯・通知・音が 1 回、戻りは帯だけ", async (place, name, fields) => {
    expect(await shown(stopped(place))).toEqual({ lines: framed(`${name}の処理が止まりました`, `21:12:00 から、${fields}の情報を処理していません。`, "FlEq を起動し直してください。"),
      notices: [`${name}の処理が止まりました。FlEq を起動し直してください。`], sounds: [WAV] });
    expect(await shown(hung(place))).toEqual({ lines: framed(`${name}の処理が応答していません`, `21:12:00 から、${fields}の情報を処理できていません。`, "続く時は FlEq を起動し直してください。"),
      notices: [`${name}の処理が応答していません。続く時は FlEq を起動し直してください。`], sounds: [WAV] });
    expect(await shown(back(place))).toEqual({ lines: framed(`${name}の処理の応答が戻りました`, "21:12:00 から 21:13:30 まで処理できていませんでした。その間に届いた情報は、出ないことがあります。"),
      notices: [], sounds: [] });
  });

  it("ミュートの間は、条件にその場所の分類が 1 つでもある時だけ鳴り、緊急の場所は緊急地震速報だけを見る。帯はいつも出る", async () => {
    const rings: Record<LegacyNotifyCategory, readonly Place[]> = {
      eew: ["urgent"], tsunami: [], nankaiTrough: [], volcano: [], earthquake: ["seismic"], lgObservation: ["seismic"], weather: ["weatherCurrent", "deferred"],
      weatherWarningTimeseries: ["deferred"], floodForecast: ["deferred"], briefing: ["deferred"], tornado: ["deferred"], earlyWeather: ["deferred"], heatAlert: ["deferred"],
      seismicText: ["deferred"], climateInfo: ["deferred"], weatherExplanation: ["deferred"], typhoonAnalysis: ["deferred"], typhoonProbability: ["deferred"],
    };
    for (const [category, places] of Object.entries(rings) as [LegacyNotifyCategory, readonly Place[]][])
      for (const place of PLACES) for (const item of [stopped(place), hung(place)]) {
        const { lines, notices, sounds } = await shown(item, only(category)), times = places.includes(place) ? 1 : 0;
        expect([category, item.kind, place, lines.length, notices.length, sounds.length]).toEqual([category, item.kind, place, 4, times, times]);
      }
    const quiet = await shown(stopped("seismic"), { mute: { endsAtMonotonicMs: null, until: null, rules: [] } });
    expect([quiet.lines.length, quiet.notices, quiet.sounds]).toEqual([4, [], []]);
  });

  it("sound off は音だけを止め、notify の分野の off は見ない。notify と play が投げても外へ出ない", async () => {
    const soundOff = await shown(hung("deferred"), { sound: false });
    expect([soundOff.notices.length, soundOff.sounds]).toEqual([1, []]);
    const notifyOff = await shown(stopped("seismic"), { notify: { earthquake: false, lgObservation: false } });
    expect([notifyOff.notices.length, notifyOff.sounds.length]).toEqual([1, 1]);
    const tried: string[] = [];
    const broken = await shown(stopped("seismic"), {}, { notify: () => { tried.push("notify"); throw new Error("no notifier"); }, sound: () => { tried.push("sound"); throw new Error("no player"); } });
    expect([broken.lines.length, tried]).toEqual([4, ["notify", "sound"]]);
    const rejected = await shown(stopped("seismic"), {}, { notify: async () => { throw new Error("no notifier"); }, sound: async () => { throw new Error("no player"); } });
    expect(rejected.lines.length).toBe(4);
  });
});

describe("P4-RF-T05・T06 受入条件 画面の表示の停止の知らせ（P4-RF-AC06 (8)・AC05 (5)）", () => {
  const stoppedView = (...units: readonly RuntimeUnitId[]): OwnerNotice => ({ kind: "viewStopped", units, fromWallMs: at(21, 12, 0) });
  // 期待の字は契約の AC06 の場面と (8) から。
  it.each([[["U-R"], "洪水"], [["U-W", "U-T", "U-R"], "気象警報・津波・洪水"], [["U-E", "U-W", "U-T", "U-R"], "緊急地震速報など 4 分野"]] as const)(
    "%j: 帯・通知・音が 1 回で、3 つまでは名前を並べる", async (units, name) => {
      expect(await shown(stoppedView(...units))).toEqual({ lines: framed(`${name}の画面の表示が止まりました`, `21:12:00 から、画面の${name}は新しくなりません。端末と通知は続きます。`, "FlEq を起動し直してください。"),
        notices: [`${name}の画面の表示が止まりました。FlEq を起動し直してください。`], sounds: [WAV] });
    });

  it("ミュートの間は、条件に止まった分野の分類が 1 つでもある時だけ鳴り、帯はいつも出る。sound off は音だけを止める", async () => {
    const rings = async (settings: Partial<NotificationSettings>) => { const { lines, notices, sounds } = await shown(stoppedView("U-T", "U-R"), settings); return [lines.length, notices.length, sounds.length]; };
    expect([await rings(only("floodForecast")), await rings(only("tsunami")), await rings(only("eew")), await rings({ sound: false })]).toEqual([[4, 1, 1], [4, 1, 1], [4, 0, 0], [4, 1, 0]]);
  });
});

type InputDone = Extract<OwnerReply, { kind: "inputDone" }>;
type RecoveryDone = Extract<OwnerReply, { kind: "recoveryDone" }>;
const LOST = "（表示できなかった情報が 1 件あります）";
// 材料を作れなかった返信（材料は無く、返信の診断に ERROR が 1 件）。
const lost = (unit: RuntimeUnitId, outcomes: readonly RuntimePublishedOutcome[] = []): InputDone => {
  const reply = inputDoneOf("lost", null, outcomes);
  return { ...reply, output: { ...reply.output, diagnostics: [{ timestamp: 0, level: "ERROR", component: "terminal", reason: "terminalTextFailed", runId: "r", unit }] } };
};
const adopted = (unit: RuntimeUnitId, output: RecoveryDone["output"], failedReports?: readonly FailedReport[]): RecoveryDone => ({ kind: "recoveryDone", recoveryId: "x", unit,
  result: { kind: "adopted", generation: 1, inputs: [], cancelled: [], reports: [] }, output, ...failedReports == null ? {} : { failedReports } });
const heads = (lines: readonly string[]) => lines.filter((text) => text.startsWith("━ "));

describe("P4-RF-T04 受入条件 端末の材料を作れなかった返信（P4-RF-AC03）", () => {
  it("受けた報でも取り直しの採用でも 1 行だけが出て、定期の要約の件数と入力の行の経過の時刻に入らない", async () => {
    const h = harness({ debug: true });
    h.attach();
    vi.advanceTimersByTime(60_000);
    h.output.sink.inputDone(lost("U-V"));
    expect(h.lines).toEqual([LOST, "debug: lost（出さない・採らなかった）"]);
    h.output.sink.recoveryDone(adopted("U-T", lost("U-T").output));
    expect(h.lines.slice(2)).toEqual([LOST]);
    expect(h.output.control.promptLabel("elapsed")).toContain("00:01:00");
    h.output.control.summaryNow();
    expect(h.lines.at(-1)).toContain("受信なし");
    await h.output.close();
  });

  // 取消の outcome は、分野に実の報と取消を順に通した物。
  const cancelled = (xml: string) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>");
  it.each([["VPWP50", "U-F", "81_02_01_260605_VPWP50_high_severity.xml", "81_04_01_260605_VPWP50_cancel.xml", "2026-06-05T17:00:10+09:00"],
    ["VFVO53", "U-V", "66_01_01_210517_VFVO53.xml", "66_01_01_210517_VFVO53.xml", "2021-05-17T14:00:10+09:00"]] as const)(
    "まとめ待ちの %s は、同じ対象の取消が材料なしで来ると、待ちの後も出ない", async (_name, unit, path, cancelPath, time) => {
      const clock = { wallTimeMs: Date.parse(time), monotonicMs: 0 }, material = decodeFixture(path), cancel = decodeFixture(cancelPath, "replay", cancelled);
      const reduce = (): readonly (readonly RuntimePublishedOutcome[])[] => {
        if (unit === "U-F") {
          const first = linkedUnitTable["U-F"].reduce(initialUnits["U-F"], { kind: "receive", material, clock });
          return [first, linkedUnitTable["U-F"].reduce(first.state, { kind: "receive", material: cancel, clock })].map((step) => step.outcomes.map((outcome) => ({ unit, outcome })));
        }
        const first = linkedUnitTable["U-V"].reduce(initialUnits["U-V"], { kind: "receive", material, clock });
        return [first, linkedUnitTable["U-V"].reduce(first.state, { kind: "receive", material: cancel, clock })].map((step) => step.outcomes.map((outcome) => ({ unit, outcome })));
      };
      const [received, ended] = reduce(), h = harness();
      h.attach();
      h.output.sink.inputDone(inputDoneOf(material.inputId, terminalReport(material, unit), received));
      expect(h.lines).toEqual([]);
      h.output.sink.inputDone(lost(unit, ended));
      vi.advanceTimersByTime(10_000);
      await h.output.close();
      expect(h.lines).toEqual([LOST]);
    });

  // 分野は火山コードで取消を当てるので、EventID が違っても同じ火山なら待ちを外す（総合レビューの P2）。
  it("まとめ待ちの VFVO53 は、同じ火山で EventID の違う取消が材料なしで来ても、待ちの後に出ない。別の火山の取消では出る", async () => {
    const path = "66_01_01_210517_VFVO53.xml", clock = { wallTimeMs: Date.parse("2021-05-17T14:00:10+09:00"), monotonicMs: 0 }, { reduce } = linkedUnitTable["U-V"];
    const material = decodeFixture(path), first = reduce(initialUnits["U-V"], { kind: "receive", material, clock });
    const outcomes = (step: typeof first) => step.outcomes.map((outcome): RuntimePublishedOutcome => ({ unit: "U-V", outcome }));
    const run = async (edit: (xml: string) => string, held = outcomes(first), eventId = "507", family = "VFVO53") => {
      const ended = reduce(first.state, { kind: "receive", material: decodeFixture(path, "replay", (xml) => edit(cancelled(xml)).replace("<EventID>506", `<EventID>${eventId}`)), clock }), h = harness();
      h.attach();
      h.output.sink.inputDone(inputDoneOf(material.inputId, terminalReport(material, "U-V"), held));
      const ends = outcomes(ended).map((item): RuntimePublishedOutcome => item.outcome.kind !== "accepted" ? item
        : { unit: "U-V", outcome: { ...item.outcome, subjects: item.outcome.subjects.map((subject) => subject.source == null ? subject : { ...subject, source: { ...subject.source, family } }) } });
      h.output.sink.inputDone(lost("U-V", ends));
      vi.advanceTimersByTime(10_000);
      await h.output.close();
      return [outcomes(ended).flatMap(({ outcome }) => outcome.kind === "accepted" ? outcome.subjects.map(({ subject, transition }) => [subject, transition]) : []), h.lines[0], heads(h.lines).length];
    };
    expect(await run((xml) => xml)).toEqual([[["normal/VFVO53/506", "cancelled"]], LOST, 0]);
    expect(await run((xml) => xml.replaceAll("<Code>506</Code>", "<Code>507</Code>"))).toEqual([[["normal/VFVO53/507", "cancelled"]], LOST, 1]);
    // 受けた時に保持の期限を過ぎていた報（採った結果に subject が無い）は、同じ EventID の取消で外れる。
    const late: RuntimePublishedOutcome[] = [{ unit: "U-V", outcome: { kind: "accepted", change: "deliveryOnly", subjects: [] } }];
    expect(await run((xml) => xml, late, "506")).toEqual([[["normal/VFVO53/506", "cancelled"]], LOST, 0]);
    // 同じ EventID でも、降灰予報（詳細）などほかの種類の取消では外れない。
    expect((await run((xml) => xml, late, "506", "VFVO55")).at(-1)).toBe(1);
  });

  it.each([["採った返信", true, [LOST]], ["採らなかった返信（失敗の 1 行は出さない）", false, []]] as const)("対応報の材料を作れなかった時は、待っていた記録的短時間大雨の報が 60 秒の待ちの後に出る: %s", async (_name, adopted, told) => {
    const material = decodeFixture("phase6b_VPOA50_JPTC202608211633_202608211633.xml"), answer = decodeFixture("phase6b_VPBS50_KJPTC202608211633_202608211633.xml");
    const clock = { wallTimeMs: Date.parse(material.reportDateTimeRaw) + 10_000, monotonicMs: 0 }, { reduce } = linkedUnitTable["U-B"];
    const waiting = reduce(initialUnits["U-B"], { kind: "receive", material, clock }), bound = reduce(waiting.state, { kind: "receive", material: answer, clock });
    const [received, answered] = [waiting, bound].map((step) => step.outcomes.map((outcome): RuntimePublishedOutcome => ({ unit: "U-B", outcome })));
    const report = terminalReport(material, "U-B"), h = harness();
    h.attach();
    h.output.sink.inputDone(inputDoneOf(material.inputId, report, received));
    expect(h.lines).toEqual([]);
    h.output.sink.inputDone(lost("U-B", answered), adopted);
    expect(h.lines).toEqual(told);
    vi.advanceTimersByTime(61_000);
    expect(heads(h.lines)).toHaveLength(1);
    expect(h.lines.at(-1)).toContain("VPOA50");
    await h.output.close();
  });

  it("注意報だけの全国の集約通報は、取消の材料かほかの分野の材料を作れなかった後、同じ中身でももう 1 度出る", async () => {
    const h = harness(), national = reportOf("15_18_01_250630_VPWS50.xml", "U-W", (xml) => xml.replace(/<Warning type="気象警報・注意報（府県予報区等）">[\s\S]*?<\/Warning>/,
      '<Warning type="気象警報・注意報（府県予報区等）"><Item><Kind><Name>強風注意報</Name><Code>15</Code><Status>発表</Status></Kind><Area><Name>宗谷地方</Name><Code>0</Code></Area></Item></Warning>'));
    const send = (): number => { h.output.sink.inputDone(inputDoneOf("n", national)); return heads(h.lines).length; };
    expect([send(), send()]).toEqual([1, 1]);
    h.output.sink.inputDone(lost("U-W"));
    expect([send(), send()]).toEqual([2, 2]);
    h.output.sink.recoveryDone(adopted("U-T", lost("U-T").output));
    expect(send()).toBe(3);
    await h.output.close();
  });
});

describe("P4-RF-T05 受入条件 1 通の失敗の通知と音（P4-RF-AC04・AC05 (5)(6)）", () => {
  let count = 0;
  const failed = (headType: string, extra: Partial<FailedReport> = {}): FailedReport => ({ unit: headType.startsWith("VYSE") ? "U-N" : headType.startsWith("VT") ? "U-T" : "U-V",
    headType, operation: "normal", receivedAt: Date.parse("2026-12-27T21:12:00+09:00"), report: `report-${count += 1}`, ...extra });
  function rings(settings: Partial<NotificationSettings> = {}, options: TerminalOptions = {}) {
    const told: string[][] = [], h = harness({ notification: { notify: {}, sound: true, mute: null, version: 0, ...settings },
      notify: async (title, body) => { told.push([title, body]); }, sound: async (asset) => { told.push([asset]); }, ...options });
    // 前の呼び出しの後に出た通知と音。
    const added = () => told.splice(0);
    return { h, live: (...items: FailedReport[]) => { h.output.sink.inputDone({ ...inputDoneOf("i", null), ...items.length === 0 ? {} : { failedReports: items } }); return added(); },
      recovered: (...items: FailedReport[]) => { h.output.sink.recoveryDone(adopted(items[0].unit, inputDoneOf("i", null).output, items)); return added(); } };
  }
  const BODY = "受信 21:12。FlEq の失敗で処理できませんでした";
  const TITLES = { volcano: "火山の情報（処理できなかった情報）を受信", nankai: "南海トラフの情報（処理できなかった情報）を受信", north: "北海道・三陸沖後発地震注意情報（処理できなかった情報）を受信" };

  it("種類の表: 噴火警報・噴火速報・海上警報・南海トラフ・後発地震は 1 回、ほかの種類と、電文の側が壊れた報は 0 回", () => {
    const { live } = rings();
    for (const headType of ["VFVO50", "VFVO56", "VFSV50", "VFSV61"]) expect([headType, live(failed(headType))]).toEqual([headType, [[TITLES.volcano, BODY], [WAV]]]);
    for (const headType of ["VYSE50", "VYSE51", "VYSE52"]) expect([headType, live(failed(headType))]).toEqual([headType, [[TITLES.nankai, BODY], [WAV]]]);
    expect(live(failed("VYSE60"))).toEqual([[TITLES.north, BODY], [WAV]]);
    for (const headType of ["VFVO51", "VFVO52", "VFVO53", "VFVO54", "VFVO55", "VTSE41"]) expect([headType, live(failed(headType))]).toEqual([headType, []]);
    expect(live()).toEqual([]);
  });

  it("同じ報は取り直しで来ても 1 回だけ。覚えるのは新しい 64 件まで", () => {
    const { live, recovered } = rings(), first = failed("VFVO56");
    expect([live(first).length, live(first).length, recovered(first).length, live(failed("VFVO56")).length]).toEqual([2, 0, 0, 2]);
    for (let index = 0; index < 62; index += 1) live(failed("VFVO50"));
    expect(live(first)).toEqual([]);
    live(failed("VFVO50"));
    expect(live(first)).toHaveLength(2);
  });

  it("1 回の採用の 2 通以上は 1 回にまとめ、通常の報で最後に受けた 1 通の題と時刻で出し、残りも知らせ終える", () => {
    const { recovered } = rings(), at2110 = failed("VYSE60", { receivedAt: Date.parse("2026-12-27T21:10:00+09:00") }), last = failed("VYSE50");
    const drill = failed("VYSE51", { operation: "training", receivedAt: Date.parse("2026-12-27T21:13:00+09:00") });
    expect(recovered(last, at2110, drill)).toEqual([[TITLES.nankai, BODY], [WAV]]);
    expect([recovered(at2110), recovered(drill)]).toEqual([[], []]);
  });

  it("訓練・試験は題の頭に印を付けて通知だけ", () => {
    const { live } = rings();
    expect(live(failed("VFVO50", { operation: "training" }))).toEqual([[`【訓練】${TITLES.volcano}`, BODY]]);
    expect(live(failed("VYSE60", { operation: "test" }))).toEqual([[`【試験】${TITLES.north}`, BODY]]);
  });

  it("分野の off と、条件に火山の無いミュートでは出ず、sound off は音だけを止める。notify と play が投げても外へ出ない", () => {
    expect(rings({ notify: { volcano: false } }).live(failed("VFVO50"))).toEqual([]);
    expect(rings({ notify: { volcano: false } }).live(failed("VYSE50"))).toHaveLength(2);
    expect(rings(only("tsunami")).live(failed("VFVO50"))).toEqual([]);
    expect(rings(only("volcano")).live(failed("VFVO50"))).toHaveLength(2);
    expect(rings({ sound: false }).live(failed("VFVO50"))).toEqual([[TITLES.volcano, BODY]]);
    const tried: string[] = [], broken = rings({}, { notify: () => { tried.push("notify"); throw new Error("no notifier"); }, sound: () => { tried.push("sound"); throw new Error("no player"); } });
    expect(() => broken.live(failed("VFVO50"))).not.toThrow();
    expect(tried).toEqual(["notify", "sound"]);
    // 日時に直せない受信時刻（Date の上限）は、時刻を省いて知らせる。
    expect(rings().recovered(failed("VFVO50", { receivedAt: 8_640_000_000_000_000 }))).toEqual([[TITLES.volcano, "FlEq の失敗で処理できませんでした"], [WAV]]);
  });
});
