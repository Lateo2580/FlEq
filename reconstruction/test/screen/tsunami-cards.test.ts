import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { TsunamiHeight, TsunamiStation } from "../../contracts/p3-tsunami-unit.types";
import type { ShellCard, ShellCardEntry, ShellFrameInput, ShellRow, ShellStations, ShellStationTable, ShellText } from "../../contracts/p4-display-shell.types";
import type { DisplayValueText, DisplayWireSnapshot, EarthquakeRowWire, TsunamiEstimationRow, TsunamiForecastRow, TsunamiForecastWire, TsunamiObservationWire, TsunamiTopStation } from "../../contracts/p4-display-wire.types";
import { areaName } from "../../src/display/screen/area-names";
import { screenFrame } from "../../src/display/screen/frame";
import { answerStations, askStations, followStations, NO_STATIONS } from "../../src/display/screen/stations";
import { stationReports, stationsFrom, tsunamiCards } from "../../src/display/screen/tsunami-cards";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { detailOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, runtimeUnits } from "../../src/runtime/unit-coverage";
import { recoveryChanges } from "../../src/units/tsunami/tsunami-unit";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { emptyTsunami, fixture, projected, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, receive } from "../tsunami-unit/tsunami-fixture";
import { card as shellCard, form, rows as shellRows } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as readonly ShellCardEntry[], product: [] as readonly ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", async (importOriginal) => {
  registry.product = (await importOriginal<typeof import("../../src/display/screen/cards")>()).CARD_SOURCES;
  return { get CARD_SOURCES() { return registry.list; } };
});
beforeEach(() => { registry.list = registry.product; });

// ---- カードの読み方 ----
const textsOf = (row: ShellRow): readonly ShellText[] => row.texts.flatMap((part) => (part.kind === "text" ? [part] : part.texts));
const line = (row: ShellRow): string => textsOf(row).map((item) => item.text).filter((value) => value !== "").join("|");
const sum = (rows: readonly ShellRow[]): number => rows.reduce((total, row) => total + row.height, 0);
type Look = Readonly<{ card: ShellCard; id: string; name: string | null | undefined; height: number; head: string; heads: readonly string[]; fixed: readonly string[]; pages: readonly (readonly string[])[]; foot: string | null }>;
// 見出し・固定の段・中のページに分ける。見出しと固定の段は、ページの字のほかはどのページも同じ
function look(snapshot: DisplayWireSnapshot, nowMs: number, source = tsunamiCards, limit = 402.5): Look | null {
  const made = source(snapshot, nowMs);
  if (made.length === 0) return null;
  expect(made).toHaveLength(1);
  const card = made[0](), height = card.forms[0].head[0].height;
  const pages = (card.inner ?? [card.forms[0].head]).map((rows) => {
    const rule = rows.findIndex((row) => row.token === "tsunami-rule"), low = card.inner == null, last = rows[rows.length - 1].token === "tsunami-foot" ? rows[rows.length - 1] : null;
    return { head: low ? "" : line(rows[0]), fixed: rule < 0 ? [] : rows.slice(1, rule).map(line), body: rows.slice(low ? 0 : rule < 0 ? 1 : rule + 1, last == null ? undefined : -1).map(line).filter((value) => value !== ""), foot: last == null ? null : line(last), sum: sum(rows) + (last == null ? 0 : 4) };
  });
  for (const page of pages) expect([page.fixed, page.foot]).toEqual([pages[0].fixed, pages[0].foot]);
  // カードの高さは、いちばん高いページの中身（訓練の下の行は、上に 4）と、下の余白 20（表 §2）
  if (card.inner != null) expect(height).toBe(Math.max(...pages.map((page) => page.sum)) + 20);
  expect(height).toBeLessThanOrEqual(limit);
  return { card, id: card.id, name: card.coveredName, height, head: pages[0].head, heads: pages.map((page) => page.head), fixed: pages[0].fixed, pages: pages.map((page) => page.body), foot: pages[0].foot };
}
const tokensOf = (card: ShellCard): string => JSON.stringify([card.token, card.inner]);
// 1 周の区域の行。字は [名前, 到達…] で、box は箱の字
type Seen = Readonly<{ box: string; words: string[] }>;
function areasIn(card: ShellCard): Seen[] {
  const seen: Seen[] = [];
  for (const row of (card.inner ?? []).flat()) {
    const [side, areas] = row.texts;
    if (side?.kind !== "group" || side.token === "tsunami-box-open" || areas?.kind !== "group" || areas.token !== "tsunami-areas") continue;
    for (const [i, { text, token }] of areas.texts.entries()) { if (token === (i === 0 ? "tsunami-name" : "tsunami-name-next")) seen.push({ box: side.texts.map((item) => item.text).join(""), words: [text] }); else seen[seen.length - 1].words.push(text); }
  }
  return seen;
}

// ---- 電文の字を、製品を通さずに読む ----
const CLASS: Readonly<Record<string, number>> = { "53": 4, "52": 4, "51": 3, "62": 2, "71": 1, "72": 1, "73": 1 };
type Item = Readonly<{ code: string; name: string; order: number; height: string; at: string; cond: string }>;
const ascii = (value: string) => value.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/ｍ/g, "m");
function itemsOf(file: string): Item[] {
  const forecast = /<Forecast>([\s\S]*?)<\/Forecast>/.exec(fixture(file))?.[1] ?? "";
  return [...forecast.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].map(([, item]) => {
    const pickOf = (pattern: RegExp) => pattern.exec(item)?.[1] ?? "", first = pickOf(/<FirstHeight>([\s\S]*?)<\/FirstHeight>/);
    return { code: pickOf(/<Area><Name>[^<]*<\/Name><Code>(\d+)/), name: pickOf(/<Area><Name>([^<]*)/), order: CLASS[pickOf(/<Kind><Name>[^<]*<\/Name><Code>(\d+)/)] ?? 0,
      height: ascii(pickOf(/description="([^"]*)"/)), at: /<ArrivalTime>([^<]*)/.exec(first)?.[1] ?? "", cond: ascii(/<Condition>([^<]*)/.exec(first)?.[1] ?? "") };
  });
}
const metres = (height: string) => (height === "巨大" ? 1000 : height === "高い" ? 500 : height === "" ? -1 : parseFloat(height));
// AC03 (2) の並び: 区分 → 高さ → 字だけ → 時刻 → 届いた順
const inOrder = (items: readonly Item[]) => items.filter((item) => item.order > 1).sort((a, b) => b.order - a.order || metres(b.height) - metres(a.height) || (a.at || "0").localeCompare(b.at || "0"));

let empty: DisplayWireSnapshot;
beforeAll(async () => { empty = projected(await wire({}, [], null)).snapshot; });
type Extra = Readonly<{ state?: "confirmed" | "partial" | "unconfirmed"; progress?: "running" | "unsatisfied" | "recovered"; connection?: "connected" | "reconnecting" | "stopped" }>;
function settled(snapshot: DisplayWireSnapshot, { state = "confirmed", progress, connection = "connected" }: Extra = {}): DisplayWireSnapshot {
  const { tsunami } = snapshot.current, [normal, training, test] = tsunami.items;
  return { ...snapshot, connection: { ...snapshot.connection, state: connection }, current: { ...snapshot.current, tsunami: { ...tsunami, items: [{ ...normal, confirmation: { state, confirmedAt: null } }, training, test] } },
    recovery: { ...snapshot.recovery, progress: progress == null ? null : [progress === "unsatisfied" ? { unit: "U-T", state: progress, reason: "fetchFailed" } : { unit: "U-T", state: progress }] } };
}

// P4-TCD-T01 受入条件（P4-TCD-AC01〜AC04・AC08）: 見本の電文を、津波の分野と画面への射影を通してからカードにする
describe("P4-TCD-T01 the card from sample telegrams", () => {
  async function play(...files: readonly string[]): Promise<(Look | null)[]> {
    let state = emptyTsunami(), previous: DisplayWireState | null = null;
    const looks: (Look | null)[] = [];
    for (const file of files) {
      const at = Date.parse(/<ReportDateTime>([^<]+)/.exec(fixture(file))![1]) + 1000, step = receive(state, decodeFixture(file, file.slice(-6)), clock(at));
      state = step.state;
      const result = projected(await wire({ tsunami: state }, step.displayChanges, previous));
      previous = result.state;
      looks.push(look(settled(result.snapshot), at));
    }
    return looks;
  }

  it("2011 年の見本 5 通の順・訓練・注意報だけ・解除", async () => {
    const files = ["32-39_11_02_250206_VTSE41", "61_11_01_250206_VTSE52", "61_11_02_250206_VTSE52", "32-39_11_09_250206_VTSE41", "32-39_11_10_250206_VTSE51"];
    const looks = await play(...files), sea = ["沖合の観測|14:55 発表", "青森八戸沖　1.0m　重要", "最大 14:52"];
    expect(looks.map((item) => [item?.head.split("|")[0], item?.head.split("|")[1], item?.fixed, item?.name])).toEqual([
      ["大津波警報", "14:49 発表", ["予想|巨大|岩手県／宮城県／福島県"], "大津波警報"], ["大津波警報", "14:49 発表", ["予想|巨大|岩手県／宮城県／福島県"], "大津波警報"], ["大津波警報", "14:49 発表", ["予想|巨大|岩手県／宮城県／福島県"], "大津波警報"],
      ["大津波警報", "15:00 発表", ["予想|10m|宮城県"], "大津波警報"], ["大津波警報", "15:00 発表", ["予想|10m|宮城県", "観測|3.2m|釜石"], "大津波警報"]]);
    expect(looks.map((item) => item?.height)).toEqual([402.5, 402.5, 402.5, 402.5, 402.5]);
    expect(looks.map((item) => item?.heads.every((head, i, all) => head.endsWith(`|${i + 1}/${all.length}`)))).toEqual([true, true, true, true, true]);
    // 予報の区域の全部が、決まりの順に 1 回ずつ。到達は、後から届いた津波情報の報で替わる（P4-TSUNAMI-WIRE-001 の AC04）
    let base: Item[] = [];
    looks.forEach((item, i) => {
      if (item == null) throw new Error(files[i]);
      const later = new Map(itemsOf(files[i]).map((next) => [next.code, next]));
      base = files[i].endsWith("VTSE41") ? [...later.values()] : base.map((old) => { const next = later.get(old.code); return next == null || next.at + next.cond === "" ? old : { ...old, at: next.at, cond: next.cond }; });
      expect([files[i], areasIn(item.card)]).toEqual([files[i], inOrder(base).map((area) => ({ box: area.height, words: [areaName("tsunamiArea", area.code), ...(area.at === "" ? [] : [area.at.slice(11, 16)]), ...(area.cond === "" ? [] : [area.cond])] }))]);
      const page = item.pages.flat(), slight = page.slice(page.findIndex((words) => words.startsWith("若干の海面変動"))).filter((words) => !words.startsWith("若干"));
      expect(slight.join("／").split("／")).toEqual(base.filter((area) => area.order === 1).map((area) => areaName("tsunamiArea", area.code)));
      expect(page.find((words) => words.startsWith("若干"))).toBe("若干の海面変動 20 区域");
    });
    expect([looks[1], looks[2]].map((item) => item?.pages[0])).toEqual([["沿岸の推定　巨大|14:50 発表", "岩手県"], ["沿岸の推定　巨大|14:55 発表", "青森県太平洋沿岸／岩手県", ...sea]]);
    expect(looks[4]?.pages.slice(0, 2)).toEqual([["海岸の観測|15:01 発表", "3.2m|釜石　重要|最大 14:56　上昇中", "沿岸の推定　巨大|14:55 発表", "青森県太平洋沿岸／岩手県"], sea]);

    const [drill] = await play("32-39_12_02_250206_VTSE41");
    expect([drill?.id, drill?.head, drill?.name, drill?.foot, drill?.pages[0][0]]).toEqual(["tsunami:training", "訓練|大津波警報|07:13|訓練", "訓練", "訓練", "大津波警報 29 区域|到達"]);
    expect(drill?.heads.every((head) => head === drill.head)).toBe(true);
    expect(tokensOf(drill!.card)).not.toMatch(/tsunami-(major|warning|advisory)/);
    expect(areasIn(drill!.card).find(({ words }) => words[0] === "香川県")?.words).toEqual(["香川県", "07:20", "ただちに津波来襲と予測"]);
    const [advisory, released] = await play("38-39_02_01_250206_VTSE41", "38-39_02_04_250206_VTSE41");
    expect([advisory?.head, advisory?.fixed, released]).toEqual(["津波注意報|05:56 発表|1/2", [], null]);
  });
});

// ---- 手製の値。字は能登の実配信（2024-01-01〜02）から写す ----
const cut = (text: string, isCut = false) => ({ text, cut: isCut });
const value = (desc: string | null, v = desc == null ? "" : ascii(desc).replace(/[^0-9.]/g, "") || "NaN", isCut = false): DisplayValueText => ({ v, desc, cut: isCut });
type Kind = TsunamiForecastRow["k"];
const area = (c: string, k: Kind, h: string | DisplayValueText | null, at: string | null = null, cond: string | null = null): TsunamiForecastRow =>
  ({ c, k, first: { raw: at == null ? null : `${at.length === 5 ? `2024-01-01T${at}` : at}:00+09:00`, cond: cond == null ? null : cut(cond) }, h: typeof h === "string" ? value(h) : h });
const forecast = (at: string | null, rows: readonly TsunamiForecastRow[], extra: Partial<TsunamiForecastWire> = {}): TsunamiForecastWire =>
  ({ eventId: "A", operation: "normal", serial: 0, reportTime: at == null ? null : `2024-01-${at.length === 5 ? `01T${at}` : at}:00+09:00`, comment: null, unread: false, marks: [], omittedUnkeyed: 0, unknownAreas: 0, dupAreas: 0, ref: { id: "t", rev: "r" }, rows, unkeyed: [], ...extra });
const WAJIMA: TsunamiTopStation = { name: cut("輪島港"), h: value("１．２ｍ以上", "1.2"), hCond: null, cond: null, at: "2024-01-01T16:21:00+09:00" };
const observation = (at: string | null, top: TsunamiTopStation | null, extra: Partial<TsunamiObservationWire> = {}): TsunamiObservationWire =>
  ({ eventId: "A", operation: "normal", family: "VTSE51", reportTime: at == null ? null : `2024-01-${at.length === 5 ? `01T${at}` : at}:00+09:00`, stations: 1, top, unread: false, marks: [], unknownAreas: 0, ref: { id: "o", rev: "r" }, estimations: [], ...extra });
const estimate = (c: string, h: DisplayValueText | null, cond: string | null = null): TsunamiEstimationRow => ({ c, first: { raw: null, cond: null }, h, hCond: null, cond: cond == null ? null : cut(cond) });
type Values = Readonly<{ forecasts?: readonly TsunamiForecastWire[]; observations?: readonly TsunamiObservationWire[]; omittedObservations?: number }>;
const snap = (values: Values, extra: Extra = {}): DisplayWireSnapshot => {
  const { tsunami } = empty.current;
  return settled({ ...empty, current: { ...empty.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, ...values } } } }, extra);
};
const at = (time: string): number => Date.parse(`2024-01-${time.length === 5 ? `01T${time}` : time}:00+09:00`);
const show = (values: Values, extra: Extra = {}, time = "20:31"): Look => { const seen = look(snap(values, extra), at(time)); if (seen == null) throw new Error("no card"); return seen; };
const none = (values: Values): boolean => look(snap(values), at("20:31")) == null;

const REACHED = "第１波の到達を確認", WARNED = ["240", "340", "341", "350", "360", "361", "370", "520"], ADVISED = ["102", "110", "111", "200", "230", "500", "540", "550", "551", "700", "711", "720", "731"], SLIGHT = ["101", "120", "201", "202", "730"];
const slight = SLIGHT.map((c) => area(c, "forecast", "０．２ｍ未満"));
const NIGHT = forecast("20:30", [...WARNED.map((c) => area(c, "warning", "３ｍ", null, REACHED)), ...ADVISED.map((c) => area(c, "advisory", "１ｍ", null, REACHED)), ...slight]);
const NIGHT_SEA = observation("20:30", WAJIMA);

// P4-TCD-T02 受入条件（P4-TCD-AC01〜AC03）: 表 §1.1 の F1〜F4
describe("P4-TCD-T02 the words of Noto", () => {
  it("16:22・16:35・20:30・01-02 01:15 の見出しと固定の 2 段と、全部解除の後", () => {
    const first = forecast("16:22", [area("360", "majorWarning", "５ｍ", null, "津波到達中と推測"), ...WARNED.filter((c) => c !== "360").map((c) => area(c, "warning", "３ｍ", "16:50")), ...ADVISED.map((c) => area(c, "advisory", "１ｍ", "17:10")), ...slight]);
    const last = forecast("02T01:15", [...["102", "110", "111", "200", "230", ...WARNED, "500", "540", "550", "551", "700", "711", "720", "731"].map((c) => area(c, "advisory", "１ｍ", null, REACHED)), ...slight]);
    const seen = [show({ forecasts: [first] }, {}, "16:23"), show({ forecasts: [first], observations: [observation("16:35", WAJIMA)] }, {}, "16:36"), show({ forecasts: [NIGHT], observations: [NIGHT_SEA] }), show({ forecasts: [last], observations: [observation("02T01:15", WAJIMA)] }, {}, "02T01:16"), show({ forecasts: [last] }, {}, "02T01:16")];
    expect(seen.map((item) => [item.head.split("|").slice(0, 2).join("　"), ...item.fixed])).toEqual([
      ["大津波警報　16:22 発表", "予想|5m|石川県能登"], ["大津波警報　16:22 発表", "予想|5m|石川県能登", "観測|1.2m以上|輪島港"], ["津波警報　20:30 発表", "予想|3m|山形県　ほか 7", "観測|1.2m以上|輪島港"],
      ["津波注意報　01:15 発表", "予想|1m|北海道太平洋沿岸西部", "ほか20区域|観測|1.2m以上|輪島港"], ["津波注意報　01:15 発表"]]);
    expect(areasIn(seen[2].card).slice(0, 8).map(({ box, words }) => [box, ...words])).toEqual(["山形県", "新潟県上中下越", "佐渡", "富山県", "石川県能登", "石川県加賀", "福井県", "兵庫県北部"].map((name) => ["3m", name, "第1波の到達を確認"]));
    expect([seen[2].height, seen[2].pages[0], seen[3].pages[0]]).toEqual([402.5, ["海岸の観測|20:30 発表", "1.2m|以上|輪島港|最大 16:21", "津波警報 8 区域|到達", "3m|山形県|第1波の到達を確認"], ["海岸の観測|01:15 発表", "1.2m|以上|輪島港|最大 1日 16:21"]]);
    expect(none({})).toBe(true);
  });
});

// P4-TCD-T03 契約境界（P4-TCD-AC01〜AC04・AC08）: 手製の合成の値
describe("P4-TCD-T03 the edges of the card", () => {
  it("(a)〜(n) 出る条件・到達・高さ・日付・運用区分・2 つの津波・印・入らない字・1 段", () => {
    const unkeyed = (name: string, k: Kind = "warning") => ({ name: cut(name), k }), warn = (h: string | DisplayValueText | null, c = "340", time: string | null = "21:00") => area(c, "warning", h, time);
    const boxes = (item: Look) => areasIn(item.card).map(({ box, words }) => `${box}|${words.join("|")}`), bodyOf = (item: Look) => item.pages.flat();

    // (a)
    expect([{ forecasts: [forecast("20:30", slight)] }, { forecasts: [forecast("20:30", [area("340", "released", null)])] }, { observations: [NIGHT_SEA] }, { forecasts: [forecast("20:30", slight, { unknownAreas: 2 })] }].map(none)).toEqual([true, true, true, true]);
    expect([unkeyed("富山県"), unkeyed("")].map((row) => { const item = show({ forecasts: [forecast("20:30", [], { unkeyed: [row] })] }); return [item.head, item.fixed, bodyOf(item)]; })).toEqual(
      ["富山県", "区域不明"].map((name) => ["津波警報|20:30 発表", [`予想|${name}`], ["津波警報 1 区域|到達", name]]));
    const unknown = show({ forecasts: [forecast("20:30", [area("340", "unknown", "３ｍ")])] });
    // P4-SHA-T03 受入条件（P4-SHA-AC03）: 見出し・小見出し・縦書きの箱・別の津波の小見出し
    expect([unknown.head, unknown.name, bodyOf(unknown)[0], /tsunami-warning/.test(tokensOf(unknown.card))]).toEqual(["津波 区分不明|20:30 発表", "津波 区分不明", "津波 区分不明 1 区域|到達", true]);
    expect(bodyOf(show({ forecasts: [forecast("20:30", [warn("３ｍ")]), forecast("20:20", [area("341", "unknown", "３ｍ")], { eventId: "20240101202000" })] }))).toContain("別の津波 区分不明|20:20 発表");
    // 訓練・試験は、名前が長くて入らない時、時刻を省いて、右の端の印を残す（入る区分は時刻も残る）
    expect((["training", "test"] as const).flatMap((operation) => (["unknown", "majorWarning"] as const).map((kind) => show({ forecasts: [forecast("20:30", [area("340", kind, "３ｍ")], { operation })] }).head)))
      .toEqual(["訓練|津波 区分不明|訓練", "訓練|大津波警報|20:30|訓練", "試験|津波 区分不明|試験", "試験|大津波警報|20:30|試験"]);
    expect(bodyOf(show({ forecasts: [forecast("20:30", [warn("３ｍ"), ...slight], { unknownAreas: 2 })] })).at(-1)).toBe("区域不明 2");

    // (b)
    const four = show({ forecasts: [forecast("20:30", [area("350", "warning", "３ｍ"), area("341", "warning", "３ｍ", "20:50", "ただちに津波来襲と予測"), area("340", "warning", "３ｍ", "20:40"), area("361", "warning", "３ｍ", null, "津波到達中と推測")])] });
    expect(boxes(four)).toEqual(["3m|石川県加賀|津波到達中と推測", "3m|新潟県上中下越|20:40", "3m|佐渡|20:50|ただちに津波来襲と予測", "3m|富山県"]);

    // (c) 切れて届いた高さは、同じ字でも別々に並ぶ
    const heights = show({ forecasts: [forecast("20:30", [warn(value(null, "NaN"), "200"), warn(null, "201"), warn(value("１０ｍ", "10", true), "202"), warn(value("１０ｍ", "10", true), "210"), warn(value(null, "4"), "220"), warn("１０ｍ", "230"), warn("１０ｍ超", "240"), warn("高い", "250"), warn("巨大", "300")])] });
    const names = (codes: readonly string[]) => codes.map((code) => areaName("tsunamiArea", code));
    // 数が大きければ「超」の付く方より先（P4-TCD-AC03 (2)）
    expect(areasIn(show({ forecasts: [forecast("20:30", [warn("１０ｍ超", "240"), warn(value("１０．０００００００５ｍ", "10.00000005"), "230")])] }).card).map(({ words }) => words[0])).toEqual(["230", "240"].map((code) => areaName("tsunamiArea", code)));
    // 箱の横の名前は、折れるかを決めた字のまま。続く空白を戻すと「東」が枠の外に出る（P4-TCD-AC04）
    expect(show({ forecasts: [NIGHT], observations: [observation("20:30", { ...WAJIMA, name: cut(`港${" ".repeat(60)}東`) })] }).pages[0][1]).toBe("1.2m|以上|港 東|最大 16:21");
    expect(areasIn(heights.card).map(({ box, words }) => [box, words[0]])).toEqual([["巨大", "300"], ["高い", "250"], ["10m超", "240"], ["10m", "230"], ["4m", "220"], ["", "200"], ["", "201"], ["10m…", "202"], ["10m…", "210"]].map(([box, code]) => [box, areaName("tsunamiArea", code)]));
    expect([heights.fixed, JSON.stringify(heights.pages).match(/NaN|不明/)]).toEqual([[`予想|巨大|${names(["300"])[0]}`], null]);
    // 途中で切れて届いた高さは、どの場所でも、届いた字の先頭と「…」の 1 語で 1 行。「m」を付けず、ページもまたがない
    for (const [sent, desc] of [["0".repeat(32), null], [`1.${"0".repeat(30)}`, null], [`5.${"0".repeat(29)}e`, null], [`3.${"0".repeat(94)}`, `3.${"0".repeat(94)}`]] as const) {
      const torn = value(desc, sent, true), found = { ...WAJIMA, h: torn };
      const item = show({ forecasts: [forecast("16:35", [warn(torn, "200"), warn("１ｍ", "340")])], observations: [observation("16:35", found), observation("16:36", found, { family: "VTSE52", estimations: [estimate("360", torn)] })] });
      const words = (item.card.inner ?? []).flat().flatMap(textsOf).map(({ text }) => text).filter((word) => /\d{4}/.test(word)), whole = words.flatMap((word) => /[\d.]+…(?!\d)/.exec(word) ?? []);
      expect([item.fixed[0], words.length >= 5, whole.length === words.length, whole.every((word) => sent.startsWith(word.slice(0, -1)) && word.length > 15), words.some((word) => word.includes("m"))]).toEqual([`予想|1m|${names(["340"])[0]}`, true, true, true, false]);
      expect(show({ forecasts: [forecast("16:35", [warn(torn, "360")])] }).pages).toHaveLength(1);
    }
    // 高さの字を作れない観測点は、固定の段に数えない（AC02 (2)）
    expect(show({ forecasts: [forecast("20:30", [area("340", "advisory", "１ｍ")])], observations: [observation("20:30", { ...WAJIMA, h: value(null, "NaN") })] }).fixed).toEqual([]);
    // (d)
    expect(boxes(show({ forecasts: [forecast("20:30", [area("340", "warning", "３ｍ", "2024-01-02T00:10"), area("341", "warning", "３ｍ", "23:50")])] }))).toEqual(["3m|佐渡|23:50", "3m|新潟県上中下越|2日 00:10"]);
    // (e)
    const drill = forecast("20:30", [warn("３ｍ")], { operation: "training", eventId: "T" });
    expect([show({ forecasts: [forecast("20:30", slight), drill] }).id, show({ forecasts: [forecast("20:30", [...slight, area("340", "advisory", "１ｍ")]), drill] }).id]).toEqual(["tsunami:training", "tsunami:normal"]);

    // (f) 2 つの津波
    const two = show({ forecasts: [forecast("16:22", [area("360", "advisory", "１ｍ", "17:00")], { eventId: "B" }), forecast("16:20", [warn("３ｍ", "360", "16:50")])] });
    expect([two.head, two.fixed, two.pages]).toEqual(["津波警報|16:20 発表|1/2", ["予想|3m|石川県能登"], [["津波警報 1 区域|到達", "3m|石川県能登|16:50"], ["別の津波注意報|16:22 発表", "1m|石川県能登|17:00"]]]);
    const A = forecast("16:22", [area("360", "majorWarning", "１０ｍ", "17:00")]), B = forecast("16:35", [area("360", "majorWarning", "５ｍ", "16:40")], { eventId: "B" });
    const both = show({ forecasts: [A, B] }), held = show({ forecasts: [{ ...A, marks: ["unconfirmed"] }, B] });
    expect([both.head, both.fixed, both.pages]).toEqual(["大津波警報|16:35 発表|1/2", ["予想|5m|石川県能登"], [["大津波警報 1 区域|到達", "5m|石川県能登|16:40"], ["別の大津波警報|16:22 発表", "10m|石川県能登|17:00"]]]);
    expect([held.head, held.pages[0], held.pages[1]]).toEqual([both.head, both.pages[0], ["別の大津波警報|情報が未確認", "10m|石川県能登|17:00"]]);
    expect(show({ forecasts: [forecast("16:22", [warn("３ｍ", "370")]), forecast("16:35", [area("370", "unknown", "５ｍ")], { eventId: "B" })] })).toMatchObject({ head: "津波警報|16:22 発表|1/2", fixed: ["予想|3m|福井県"] });
    const apart = show({ forecasts: [A, forecast("16:35", [area("370", "advisory", "１ｍ", "17:00")], { eventId: "B" })], observations: [observation("16:36", { ...WAJIMA, h: value("３ｍ") }, { eventId: "B" })] });
    expect([apart.fixed, apart.pages[1]]).toEqual([["予想|10m|石川県能登"], ["別の津波の観測|16:36 発表", "3m|輪島港|最大 16:21", "別の津波注意報|16:35 発表", "1m|福井県|17:00"]]);
    expect(show({ forecasts: [forecast("20:30", [area("370", "unknown", "５ｍ"), warn("３ｍ", "340"), warn("３ｍ", "341")])] })).toMatchObject({ head: "津波警報|20:30 発表", fixed: ["予想|3m|新潟県上中下越／佐渡"] });
    // (g) 主の報と EventID の合わない観測だけ
    const far = observation("20:35", { ...WAJIMA, h: value("３ｍ") }, { eventId: "B" }), guess = observation("20:40", null, { eventId: "B", family: "VTSE52", estimations: [estimate("360", value("巨大"))] });
    const calm = forecast("20:30", [area("340", "advisory", "１ｍ", "21:00")]), stray = { forecasts: [calm], observations: [far, guess], omittedObservations: 2 };
    const others = ["別の津波の観測|20:35 発表", "3m|輪島港|最大 16:21", "別の津波の推定　巨大|20:40 発表", "石川県能登", "ほかの観測の報 2"], own = ["津波注意報 1 区域|到達", "1m|新潟県上中下越|21:00"];
    expect([show(stray).fixed, show(stray).pages]).toEqual([[], [own, others]]);
    const joined = show({ ...stray, observations: [observation("20:30", { ...WAJIMA, h: value("０．５ｍ") }), far, guess] });
    expect([joined.fixed, bodyOf(joined)]).toEqual([["予想|1m|新潟県上中下越", "観測|0.5m|輪島港"], ["海岸の観測|20:30 発表", "0.5m|輪島港|最大 16:21", ...own, ...others]]);
    // (h)
    const over = show({ forecasts: [NIGHT], observations: [observation("20:30", { ...WAJIMA, h: value(null, "1.2"), hCond: cut("１．２ｍ以上") })] });
    expect([over.fixed[1], over.pages[0][1]]).toEqual(["観測|1.2m以上|輪島港", "1.2m|以上|輪島港|最大 16:21"]);
    // (i) 名前と日の付いた到達が 1 行に入らない
    const longName = show({ forecasts: [forecast("22:00", [area("750", "warning", "３ｍ", "2024-01-02T06:30")])] });
    expect([boxes(longName), longName.pages[0].length, longName.height]).toEqual([["3m|大分県瀬戸内海沿岸|2日 06:30"], 2, 54 + 12 + 79 + 26 + 41.5 + 79 + 20 + 4]);
    // (j)
    const good = warn("３ｍ", "341", "20:40"), odd = show({ forecasts: [forecast("20:30", [good, { ...warn("３ｍ", "340"), first: { raw: "読めない", cond: null } }], { unkeyed: [unkeyed(""), unkeyed("と".repeat(60))] })] });
    expect(boxes(odd).slice(0, 2)).toEqual(["3m|佐渡|20:40", "3m|新潟県上中下越"]);
    expect(areasIn(odd.card).slice(2).map(({ words }) => words.join("|"))).toEqual(["区域不明", expect.stringMatching(/^と+\|と+…$/)]);
    expect(show({ forecasts: [forecast(null, [good])] }).head).toBe("津波警報");

    // (k) 見出しの右の字
    const plain = { forecasts: [NIGHT], observations: [NIGHT_SEA] }, base = show(plain), marked = (extra: Partial<TsunamiForecastWire>) => ({ ...plain, forecasts: [{ ...NIGHT, ...extra }] });
    const TIME = "20:30 発表", RUNNING = "再取得中", FAILED = "再取得失敗", UNVERIFIED = "情報が未確認";
    const table: readonly (readonly [want: string, extra: Extra, values?: Values])[] = [
      [TIME, {}], [TIME, { progress: "running" }], [TIME, { progress: "recovered" }], [RUNNING, { progress: "running", state: "partial" }], [RUNNING, { progress: "running", state: "unconfirmed" }], [FAILED, { progress: "unsatisfied" }], [FAILED, { progress: "unsatisfied", state: "partial" }],
      [UNVERIFIED, { state: "partial" }], [UNVERIFIED, { state: "unconfirmed", progress: "recovered" }], [TIME, { state: "partial", progress: "running", connection: "reconnecting" }], [FAILED, { progress: "unsatisfied", connection: "reconnecting" }], [TIME, { progress: "unsatisfied", state: "partial", connection: "stopped" }],
      [UNVERIFIED, {}, marked({ unread: true })], [UNVERIFIED, {}, marked({ marks: ["unconfirmed"] })], [UNVERIFIED, {}, marked({ marks: ["capacityExceeded"] })], [TIME, {}, marked({ marks: ["restored", "expiryPending"] })], [TIME, { connection: "reconnecting" }, marked({ unread: true })], [TIME, { connection: "stopped" }, marked({ unread: true })]];
    for (const [want, extra, values = plain] of table) { const item = show(values, extra); expect([extra, item.head, item.height, item.pages]).toEqual([extra, `津波警報|${want}|1/${base.pages.length}`, base.height, base.pages]); }
    const doubted = show({ ...plain, observations: [{ ...NIGHT_SEA, unread: true }] });
    expect([doubted.head, doubted.height, doubted.pages]).toEqual([base.head, base.height, [["海岸の観測|情報が未確認", ...base.pages[0].slice(1)], ...base.pages.slice(1)]]);
    expect(show({ forecasts: [{ ...drill, unread: true }] }, { progress: "unsatisfied", state: "partial" }).head).toBe("訓練|津波警報|20:30|訓練");

    // (l) 入らない字
    expect(["１０．００ｍ", "１．０ｍ", "１０．５ｍ"].map((h) => show({ forecasts: [forecast("20:30", [warn(h)])] }).pages[0])).toEqual([["津波警報 1 区域|到達", "10m|新潟県上中下越|21:00"], ["津波警報 1 区域|到達", "1.0m|新潟県上中下越|21:00"], ["津波警報 1 区域|到達", "10.5m", "新潟県上中下越|21:00"]]);
    const digits = `１．${"０".repeat(24)}５ｍ`, tall = show({ forecasts: [forecast("20:30", [warn(digits)])] }), all = ascii(digits).replace("．", ".");
    expect([tall.fixed.join("").replace(/予想|\||新潟県上中下越/g, ""), tall.pages[0].slice(1, -1).join(""), tall.fixed.length, tall.pages[0].at(-1)]).toEqual([all, all, 2, "新潟県上中下越|21:00"]);
    // 時刻なら小見出しに入り、「情報が未確認」なら入らない推定の高さでも、印の有無でページの区切りを替えない（AC01 (7)）
    const apartEstimate = (unread: boolean) => show({ forecasts: [forecast("20:30", [warn("３ｍ")])], observations: [observation("20:40", null, { eventId: "B", family: "VTSE52", unread, estimations: ["100", "101", "102", "110"].map((c) => estimate(c, value("２０．５５ｍ以上"))) })] });
    const plainEstimate = apartEstimate(false), markedEstimate = apartEstimate(true);
    expect([markedEstimate.height, markedEstimate.pages.map((page) => page.slice(1))]).toEqual([plainEstimate.height, plainEstimate.pages.map((page) => page.slice(1))]);
    // 固定の段が 4 行に増え、訓練の行が在っても、小見出しと 2 行は同じページに残り、その分だけ上限を越える（AC07 (3)）
    const deep = look(snap({ forecasts: [forecast("20:30", [warn(`２．${"２".repeat(28)}ｍ`, "341")], { operation: "training" })], observations: [observation("20:30", { ...WAJIMA, h: value(`２．${"２".repeat(28)}ｍ`) }, { operation: "training" })] }), at("20:31"), tsunamiCards, 440);
    expect([deep?.fixed.length, deep?.height]).toEqual([4, 402.5 + 37.5]);
    const split = show({ forecasts: [forecast("20:30", [warn(digits)], { operation: "training" }), forecast("20:30", [area("750", "advisory", "１ｍ", "2024-01-02T06:30", "ただちに津波来襲と予測")], { operation: "training", eventId: "B" })], observations: [observation("20:30", WAJIMA, { operation: "training" })] });
    expect([split.fixed.length, split.pages.slice(-2)]).toEqual([3, [["別の津波注意報|20:30　訓練", "1m|大分県瀬戸内海沿岸|2日 06:30"], ["別の津波注意報|20:30　訓練", "1m|大分県瀬戸内海沿岸|ただちに津波来襲と予測"]]]);
    const nameless = show({ ...plain, observations: [observation("20:30", { ...WAJIMA, name: cut("") }), observation("20:30", { ...WAJIMA, name: cut("") }, { family: "VTSE52" })] });
    expect([nameless.fixed[1], nameless.pages[0][1], nameless.pages[1][1]]).toEqual(["観測|1.2m以上|観測点不明", "1.2m|以上|観測点不明|最大 16:21", "観測点不明　1.2m以上"]);
    const many = show({ forecasts: [{ ...NIGHT, rows: [area("360", "majorWarning", "５ｍ"), ...Array.from({ length: 800 }, () => area("340", "warning", "３ｍ", null, "津波到達中と推測"))] }] });
    expect([many.pages.length, many.heads[8], many.heads[99], many.pages[99]]).toEqual([401, "大津波警報|20:30 発表|9/401", "大津波警報|20:30 発表", ["津波警報 800 区域|到達", "3m|新潟県上中下越|津波到達中と推測|新潟県上中下越|津波到達中と推測"]]);
    // (m)
    const major = [area("360", "majorWarning", "５ｍ")];
    expect([show({ forecasts: [forecast("20:30", major)] }), show({ forecasts: [forecast("20:30", major, { operation: "training" })] })].map((item) => item.name)).toEqual(["大津波警報", "訓練"]);

    // (n) カードが無い時の 1 段
    const low: readonly (readonly [want: string | null, extra: Extra])[] = [[RUNNING, { progress: "running", state: "partial" }], [FAILED, { progress: "unsatisfied" }], [FAILED, { progress: "unsatisfied", connection: "reconnecting" }], [UNVERIFIED, { progress: "recovered", state: "partial" }], [null, { state: "partial" }], [null, {}],
      [null, { progress: "running" }], [null, { progress: "recovered" }], [null, { progress: "running", state: "partial", connection: "reconnecting" }], [null, { progress: "unsatisfied", connection: "stopped" }]];
    for (const forecasts of [[], [forecast("20:30", slight)]]) for (const [want, extra] of low) {
      const item = look(snap({ forecasts }, extra), at("20:31"));
      expect([extra, item?.pages, item?.height, item?.name ?? null]).toEqual(want == null ? [extra, undefined, undefined, null] : [extra, [[`津波|${want}`]], 77.5, null]);
      expect(item?.id.startsWith("tsunami:") ?? false).toBe(false);
    }
    for (const [forecasts, id] of [[[drill], "tsunami:training"], [[NIGHT], "tsunami:normal"]] as const) expect(show({ forecasts }, { progress: "running", state: "partial" }).id).toBe(id);
  });

  it("(o) 縦の余白の token だけを 1.25 倍にすると、行の組は替わらず、高さだけが替わる", async () => {
    const values = snap({ forecasts: [NIGHT], observations: [NIGHT_SEA] }), before = look(values, at("20:31"));
    vi.resetModules();
    vi.doMock("../../src/display/screen/tokens", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/display/screen/tokens")>(), { space, quakeCard } = actual.LAYOUT;
      return { ...actual, LAYOUT: { ...actual.LAYOUT, space: { ...space, s2: space.s2 * 1.25, s3: space.s3 * 1.25, s4: space.s4 * 1.25 }, quakeCard: { ...quakeCard, stack: quakeCard.stack * 1.25 } } };
    });
    try {
      const card = (await import("../../src/display/screen/tsunami-cards")).tsunamiCards(values, at("20:31"))[0]();
      const lines = (item: ShellCard) => item.inner?.map((rows) => rows.map(line).filter((words) => words !== ""));
      expect([before?.height, card.forms[0].head[0].height]).toEqual([402.5, 421.5]);
      expect(lines(card)).toEqual(lines(before!.card));
    } finally { vi.doUnmock("../../src/display/screen/tokens"); vi.resetModules(); }
  });
});

// ---- 観測点の一覧（P4-TSUNAMI-STATIONS-001） ----
// 並びを確かめる 26 地点。高さ・名前・状態の字は能登の 20:30（表 §1）、並びは同じ高さの間だけ表と同じ。時刻は富山・金沢・輪島港・七尾港のほかは作り物
type Sent = Readonly<{ name: string; h?: string; cond?: string; at?: string; first?: string | null; initial?: string | null; firstCond?: string }>;
const sent = ({ name, h, cond, at: max = "16:40", first = "16:20", initial = "押し", firstCond }: Sent): TsunamiStation => ({ code: name, name, areaCode: null, areaName: null, sensor: null,
  firstHeight: { arrivalTimeRaw: first == null ? null : `2024-01-01T${first}:00+09:00`, initial: first == null ? null : initial, condition: firstCond ?? null },
  maxHeight: { dateTimeRaw: `2024-01-01T${max}:00+09:00`, condition: cond ?? null, height: h == null ? null : { value: { kind: "number", value: parseFloat(ascii(h).replace("．", ".")), raw: ascii(h).replace("．", ".").replace(/[^0-9.]/g, "") }, condition: null, description: h } } });
const COAST: readonly Sent[] = [{ name: "小樽市忍路", cond: "微弱" }, { name: "利尻島沓形港", h: "０．２ｍ" }, { name: "岩内港", h: "０．２ｍ" }, { name: "奥尻島松江", cond: "微弱" }, { name: "奥尻島奥尻港", h: "０．５ｍ" }, { name: "瀬棚港", h: "０．６ｍ" }, { name: "江差", h: "０．３ｍ" }, { name: "深浦", h: "０．３ｍ" },
  { name: "酒田", h: "０．８ｍ" }, { name: "飛島", h: "０．４ｍ" }, { name: "新潟", h: "０．３ｍ" }, { name: "柏崎市鯨波", h: "０．４ｍ" }, { name: "佐渡市鷲崎", h: "０．３ｍ" }, { name: "富山", h: "０．８ｍ", first: "16:13", initial: "引き", at: "16:35" }, { name: "七尾港", cond: "観測中", first: "16:37" },
  { name: "輪島港", h: "１．２ｍ以上", first: "16:10", at: "16:21" }, { name: "金沢", h: "０．９ｍ", first: null, firstCond: "第１波識別不能", at: "19:09" }, { name: "敦賀港", h: "０．４ｍ" }, { name: "舞鶴", h: "０．３ｍ" }, { name: "豊岡市津居山", h: "０．４ｍ" }, { name: "隠岐西郷", h: "０．３ｍ" },
  { name: "秋田", h: "０．２ｍ" }, { name: "岩美町田後", h: "０．２ｍ" }, { name: "境港市境", h: "０．２ｍ" }, { name: "対馬比田勝", h: "０．１ｍ" }, { name: "浜田", h: "０．２ｍ" }];
const ORDER = ["輪島港　1.2m以上", "金沢　0.9m", "酒田　0.8m", "富山　0.8m", "瀬棚港　0.6m", "奥尻島奥尻港　0.5m", "飛島　0.4m", "柏崎市鯨波　0.4m", "敦賀港　0.4m", "豊岡市津居山　0.4m", "江差　0.3m", "深浦　0.3m", "新潟　0.3m", "佐渡市鷲崎　0.3m", "舞鶴　0.3m", "隠岐西郷　0.3m",
  "利尻島沓形港　0.2m", "岩内港　0.2m", "秋田　0.2m", "岩美町田後　0.2m", "境港市境　0.2m", "浜田　0.2m", "対馬比田勝　0.1m"];
const TIMES: Readonly<Record<string, string>> = { 輪島港: "第1波 16:10 押し　最大 16:21", 金沢: "第1波 識別不能　最大 19:09", 富山: "第1波 16:13 引き　最大 16:35" };

// P4-TSS-T01 受入条件（P4-TSS-AC01・AC03・AC04）
describe("P4-TSS-T01 観測点の一覧は、カードのページの全部の後ろに、観測点を 1 回ずつ出す", () => {
  const ready = (stations: readonly TsunamiStation[], omitted = 0, rev = "r"): ShellStationTable => ({ kind: "ready", rev, stations, omitted });
  const listed = (snapshot: DisplayWireSnapshot, tables: ShellStations, nowMs: number) => {
    const base = look(snapshot, nowMs), full = look(snapshot, nowMs, (value, now) => tsunamiCards(value, now, tables));
    if (base == null || full == null) throw new Error("no card");
    // 前のページは、ページの字のほかは表を渡さない時と同じ
    expect([full.pages.slice(0, base.pages.length), full.fixed, full.name]).toEqual([base.pages, base.fixed, base.name]);
    expect(stationsFrom([full.card])).toBe(full.pages.length === base.pages.length ? null : base.pages.length);
    return { base, full, pages: full.pages.slice(base.pages.length) };
  };
  it("(a)〜(f) 能登の 26 地点・日付・見本の 2 報・版の違う表・取れない時と落ちた数・字と並びの境界", async () => {
    const noto = snap({ forecasts: [NIGHT], observations: [NIGHT_SEA] }), stations = COAST.map(sent), table: ShellStations = new Map([["o", ready(stations)]]);
    // (a)
    const night = listed(noto, table, at("20:31")), HEAD = "海岸の観測|20:30 発表";
    expect(night.pages.every((page) => page[0] === HEAD)).toBe(true);
    expect(night.pages.flat().filter((words) => words !== HEAD)).toEqual([...ORDER.flatMap((words) => [words, TIMES[words.split("　")[0]] ?? "第1波 16:20 押し　最大 16:40"]), "小樽市忍路　微弱　第1波 16:20 押し", "奥尻島松江　微弱　第1波 16:20 押し", "七尾港　観測中　第1波 16:37 押し"]);
    // 1 地点の行はページをまたがない
    for (const page of night.pages) expect(page[1]).toMatch(/[\d.]+m|微弱|観測中/);
    // ほかの分野の受信（津波の値と表は同じで、値だけが新しい）では、観測点の行を組み直さない
    let reads = 0;
    const watched: ShellStations = new Map([["o", ready([new Proxy(stations[0], { get: (target, key) => { reads++; return Reflect.get(target, key); } })])]]), drawAt = (time: string) => tsunamiCards({ ...noto }, at(time), watched)[0]();
    const first = [drawAt("20:31"), reads] as const;
    expect([first[1] > 0, drawAt("20:32"), reads]).toEqual([true, ...first]);
    // (b) 日が替わった後。2 行に入らない名前は 3 行
    const later = listed(noto, table, at("02T00:01")).pages.flat();
    const after = (words: string, count: number) => later.slice(later.indexOf(words), later.indexOf(words) + count);
    expect([after("富山　0.8m　最大 1日 16:35", 2), after("奥尻島奥尻港　0.5m", 3)]).toEqual([["富山　0.8m　最大 1日 16:35", "第1波 1日 16:13 引き"], ["奥尻島奥尻港　0.5m", "最大 1日 16:40", "第1波 1日 16:20 押し"]]);

    // (c) 見本の報を津波の分野と画面への射影へ通し、製品の詳細の応答から表を作る
    const seenAt = Date.parse("2011-03-11T15:02:00+09:00"); let state = emptyTsunami(), previous: DisplayWireState | null = null, sample = noto;
    for (const file of ["32-39_11_09_250206_VTSE41", "61_11_02_250206_VTSE52", "32-39_11_10_250206_VTSE51"]) {
      const step = receive(state, decodeFixture(file, file.slice(-6)), clock(seenAt)), result = projected(await wire({ tsunami: step.state }, step.displayChanges, previous));
      state = step.state; previous = result.state; sample = settled(result.snapshot);
    }
    const base = restoreOwner({ runId: "run", place: "urgent", clock: clock(seenAt), restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === "urgent").map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
    const taking = (snapshot: DisplayWireSnapshot, owner: Parameters<typeof detailOwner>[0]): ShellStations => {
      let taken = askStations(followStations(NO_STATIONS, snapshot.streamId, stationReports(snapshot)), 0);
      for (let ask = taken.asking; ask != null; ask = taken.asking) taken = askStations(answerStations(taken, ask, JSON.parse(JSON.stringify(detailOwner(owner, { unit: "U-T", part: "stations", id: ask.id, revision: ask.revision, page: ask.page })))), 0);
      return taken.tables;
    };
    // 「観測中」の行は、5 字の名前から 1 行（492px）に入らない
    const two = listed(sample, taking(sample, { ...base, units: { ...base.units, "U-T": state } }), seenAt);
    expect(two.pages.flat().filter((words) => !/^(海岸|沖合)の観測/.test(words))).toEqual(["釜石　3.2m　重要　上昇中", "第1波 14:46 押し　最大 14:56", "むつ市関根浜　観測中", "第1波 14:48 押し", "宮古　観測中　第1波 14:48", "大船渡　観測中　第1波 14:46 引き", "石巻市鮎川　観測中", "第1波 14:46 押し",
      "青森八戸沖　1.0m　重要", "第1波 14:51 押し　最大 14:52", "岩手沖90kmA　0.5m　重要　上昇中", "第1波 14:48 押し　最大 14:52", "岩手釜石沖　観測中", "第1波 14:50 引き", "岩手宮古沖　観測中", "第1波 14:50 引き"]);
    expect(two.pages.flat().filter((words) => words.startsWith("沖合の観測")).every((words) => words === "沖合の観測|14:55 発表")).toBe(true);
    expect(two.base.pages.flat().filter((words) => words.startsWith("青森八戸沖"))).toHaveLength(1);
    // 250 地点で、応答の大きさの上限で落ちる地点が在る時も、製品の応答の番号は見出しの数まで続く
    const many = { ...state, observations: state.observations.map((item) => ({ ...item, stations: Array.from({ length: 250 }, (_, i) => ({ ...item.stations[0], code: String(i), name: i % 3 === 0 ? "長".repeat(700) : "短" })) })) };
    const full = settled(projected(await wire({ tsunami: many }, recoveryChanges(emptyTsunami(), many), null)).snapshot), tables = taking(full, { ...base, units: { ...base.units, "U-T": many } });
    expect(stationReports(full).map(({ id, stations: count }) => { const got = tables.get(id); return got?.kind === "ready" && got.omitted > 0 && [count, got.stations.length + got.omitted]; })).toEqual([[250, 250], [250, 250]]);

    // (d) 版の違う表・空の表
    for (const other of [ready(stations, 0, "old"), ready([])]) expect(listed(noto, new Map([["o", other]]), at("20:31")).full.card).toEqual(night.base.card);
    // (e) 取れない印と、行を作れない表と、応答の上限で落ちた地点
    const wrong = "観測点の一覧を表示できません", broken = new Proxy(stations[0], { get: () => { throw new Error("作り物"); } });
    for (const other of [{ kind: "failed" } as const, ready([broken])]) expect(listed(noto, new Map([["o", other]]), at("20:31")).pages).toEqual([[HEAD, wrong]]);
    expect(listed(noto, new Map([["o", ready(stations, 2)]]), at("20:31")).pages[0].slice(0, 3)).toEqual([HEAD, "ほか 2 地点は表示できません", "輪島港　1.2m以上"]);
    // (f) 数の前後の空白・見出しの箱と同じ順（数にならない高さは、高さの無い地点より前）・改行の無い長い名前（全部の字から 1 字ずつ削ると約 29 秒で、この試験の時間の上限 5 秒を越える）
    const bare = (name: string, height: TsunamiHeight): TsunamiStation => ({ ...sent({ name, first: null }), maxHeight: { dateTimeRaw: null, condition: null, height } });
    const rows = listed(noto, new Map([["o", ready([sent({ name: "甲", cond: "観測中", first: null }), bare("乙", { value: { kind: "unknown", raw: "NaN" }, condition: null, description: null }), bare("丙", { value: { kind: "range", bound: "lower", value: 1.2, raw: "1.2\n" }, condition: "1.2m以上", description: null }), sent({ name: "丁".repeat(16_384), h: "３ｍ", first: null }), sent({ name: `港${" ".repeat(99)}東`, h: "２ｍ", first: null })])]]), at("20:31")).pages.flat().filter((words) => words !== HEAD);
    expect(rows.map((words) => words.replace(/丁+/, "丁"))).toEqual(["丁", "丁…", "3m", "最大 16:40", "港 …　2m", "最大 16:40", "丙　1.2m以上", "乙", "甲　観測中"]);
  }, 5_000);

  // 契約の境界（P4-TSS-AC03 (3)、P4-SET の残る差 (13b)）
  it("(g) ref が無い・id が数・版が物の報は、1 ページ目の観測の字を残し、一覧も失敗の 1 行も出さず、取りに行かない。正しい別の報の一覧と取得は残る", () => {
    const sea = observation("20:30", null, { family: "VTSE52", ref: { id: "s", rev: "r" } });
    for (const ref of [undefined, { id: 1, rev: "r" }, { id: "o", rev: {} }]) {
      const broken = { ...NIGHT_SEA, ref } as unknown as TsunamiObservationWire, snapshot = snap({ forecasts: [NIGHT], observations: [broken, sea] });
      const { full, pages } = listed(snapshot, new Map<string, ShellStationTable>([["s", ready([sent({ name: "沖" })])], ["o", { kind: "failed" }], [1 as unknown as string, { kind: "failed" }]]), at("20:31"));
      expect([pages.map((page) => page.slice(0, 2)), full.fixed, stationReports(snapshot)]).toEqual([[["沖合の観測|20:30 発表", "沖　第1波 16:20 押し"]], ["予想|3m|山形県　ほか 7", "観測|1.2m以上|輪島港"], [{ id: "s", rev: "r", stations: 1 }]]);
      expect(full.pages.flat().join()).toContain("海岸の観測|20:30 発表");
    }
  });
});

// P4-CHT-T02 受入条件と契約境界（P4-CHT-AC02）、P4-CHT-T04（観測点のページの始まりの番号、AC05 (6)）: 製品の津波と地震のカードを、画面の割りに通す
describe("P4-CHT-T02 津波のカードは、地震 24時間に 1 件を残す所まで伸びる", () => {
  const quake = (origin: string, extra: Partial<EarthquakeRowWire> = {}): EarthquakeRowWire => ({ eventId: `${origin}${extra.operation ?? ""}`, operation: "normal", origin: `2024-01-${origin}:00+09:00`, reportTime: null, hypo: cut("石川県能登地方"), mag: null, depth: null, depthBound: null, maxInt: 4,
    cancelled: false, overseas: false, maxLg: null, tsunami: null, strongest: [], omittedStrongest: 0, tsunamiCodes: [], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: "x", rev: null }, ...extra });
  const BOTH = { tsunamiCodes: ["0217"], maxLg: 3 }, DRILL = { operation: "training" } as const;
  // 01-01 の 20 時から前へ 1 分おき。extra は [番目, 中身]
  const plain = (count: number, ...extra: readonly (readonly [number, Partial<EarthquakeRowWire>])[]) => Array.from({ length: count }, (_, i) => quake(`01T20:${59 - i}`, extra.find(([at]) => at === i + 1)?.[1]));
  type Scene = Readonly<{ sea?: Values; quakes?: readonly EarthquakeRowWire[] | null; now?: string; home?: number; before?: number; scale?: 80; boxed?: boolean; stations?: ShellStations }>;
  // [津波のカードの高さ, 中のページの数, 左の列のページごとの、地震の行の数（見出しだけは 0、地震のカードが無ければ null）]
  function see({ sea = { forecasts: [NIGHT], observations: [NIGHT_SEA] }, quakes = plain(12), now = "01T21:00", home, before, scale, boxed = false, stations }: Scene) {
    const base = snap(sea), { earthquake, eew } = base.current, rows = quakes ?? [{}];
    const snapshot = { ...base, host: { failure: null, lostFrameAt: null, faults: [], scale: scale ?? 100 }, current: { ...base.current, eew: { ...eew, wire: { ...eew.wire, omitted: boxed ? 1 : 0 } },
      earthquake: { ...earthquake, wire: { ...earthquake.wire, rows, daily: earthquake.wire.daily.map((item) => ({ ...item, count: rows.length })) } } } } as unknown as DisplayWireSnapshot;
    // boxed は、届かない 1 件の在る緊急地震速報 6 枚で、うち 1 枚を作れない。作れない分を数えないと 5 枚の形になり、件数の箱が出ない
    const stand = (above = home) => [...(above == null ? [] : [shellCard("home", "left", { forms: [form(above, [])] })]), ...(boxed ? [0, 1, 2, 3, 4].map((slot) => shellCard(`e${slot}`, slot < 3 ? "right" : "left", { slot, report: "forecast", forms: [form(100, [])] })) : [])];
    const put = (above?: number) => { registry.list = [{ source: () => [...stand(above).map((item) => () => item), ...(boxed ? [() => { throw new Error("作れない"); }] : [])], max: 7, title: "作り物" }, ...registry.product]; };
    const draw = (left: number, inner: number) => { const input: ShellFrameInput = { state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: at(now), page: { left, right: 0 }, stopped: { left: false, right: false }, innerPage: { "tsunami:normal": inner, "tsunami:training": inner },
      shell: { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] }, silent: false, map: null, tsunamiLines: null, stations }; return screenFrame(input); };
    // before は、同じ snapshot を、上のカードの高さだけが違う画面で先に描く
    if (before != null) { put(before); draw(0, 0); }
    put();
    const first = draw(0, 0), [inner] = Object.values(first.innerPageCount), heightIn = (frame: typeof first) => frame.cards.find((item) => item.id.startsWith("tsunami:"))?.rect.h;
    const lefts = Array.from({ length: first.pageCount.left }, (_, left) => draw(left, 0)), heights = [...lefts, ...Array.from({ length: inner ?? 0 }, (_, page) => draw(0, page))].map(heightIn);
    expect(new Set(heights).size).toBe(1);
    return { seen: [heights[0], inner, lefts.map((frame) => frame.cards.find((item) => item.id === "quake")?.rows.filter((row) => row.id != null).length ?? null)], from: first.stationsFrom };
  }
  const calm = { forecasts: [forecast("20:30", [area("340", "warning", "３ｍ", "21:00")])] }, drill = { forecasts: [{ ...NIGHT, operation: "training" as const }], observations: [{ ...NIGHT_SEA, operation: "training" as const }] };
  const long = `２．${"２".repeat(28)}ｍ`, deep = { forecasts: [forecast("20:30", [area("341", "warning", long, "21:00")], DRILL)], observations: [observation("20:30", { ...WAJIMA, h: value(long) }, DRILL)] };
  const yesterday = [quake("02T00:05"), quake("01T23:50"), quake("01T23:40", BOTH), quake("01T23:30"), quake("01T23:20")], now = "02T00:20";
  it("残す高さと上限の表", () => {
    const table: readonly (readonly [name: string, scene: Scene, want: unknown])[] = [
      ["中身が上限に届かない", { sea: calm }, [274, 1, [4, 4, 4]]], ["下の表示の無い地震だけ", {}, [651.5, 5, [2, 2, 2, 2, 2]]], ["10 行目に下の表示 2 つ", { quakes: plain(12, [10, BOTH]) }, [606, 5, [2, 2, 2, 2, 1]]], ["11 行目に下の表示 2 つ", { quakes: plain(12, [11, BOTH]) }, [651.5, 5, [2, 2, 2, 2, 2]]],
      ["6 行目に日付の行と長周期", { quakes: [..."54321"].map((m) => quake(`02T00:0${m}`)).concat(quake("01T23:50", { maxLg: 3 })), now }, [606, 5, [2, 2, 1, 1]]], ["日付の行", { quakes: [quake("02T00:05"), quake("01T23:50"), quake("01T23:40")], now }, [606, 5, [2, 1]]],
      ["前の日の 2 件目に下の表示 2 つ", { quakes: yesterday, now }, [568.5, 6, [2, 1, 2]]], ["訓練の 2 件目に下の表示 2 つ", { quakes: [quake("02T00:15"), quake("02T00:10", DRILL), quake("02T00:05", { ...DRILL, tsunamiCodes: ["0217"], maxLg: 3 })], now }, [564.5, 6, [2, 1]]],
      ["行が 1 本", { quakes: plain(1) }, [651.5, 5, [1]]], ["行が 0 本", { quakes: [] }, [896.5, 3, [null]]], ["地震の値が読めない", { quakes: null }, [896.5, 3, [null]]],
      ["202.5px", { home: 202.5 }, [444, 9, [2, 2, 2, 2, 2]]], ["376px", { home: 376 }, [402.5, 11, [0]]], ["同じ値のまま、202.5px が 376px に替わる", { before: 202.5, home: 376 }, [402.5, 11, [0]]], ["376px と、固定の段が 4 行の訓練", { home: 376, sea: deep }, [440, 4, [null]]],
      ["80%", { scale: 80 }, [896.5, 3, [2, 2, 2, 2, 2]]], ["80% で、件数の箱と、作れない速報 1 枚", { scale: 80, boxed: true }, [817.5, 3, [2, 2, 2, 2, 2]]], ["訓練の津波", { sea: drill }, [647.5, 5, [2, 2, 2, 2, 2]]]];
    expect(table.map(([name, scene]) => [name, see(scene).seen])).toEqual(table.map(([name, , want]) => [name, want]));
  });
  it("P4-CHT-T04: 観測点のページの始まりの番号は、いま描いた割りの番号", () => {
    const stations: ShellStations = new Map([["o", { kind: "ready", rev: "r", stations: COAST.map(sent), omitted: 0 }]]);
    const shown = see({ stations });
    expect([shown.seen, shown.from, see({}).from]).toEqual([[663.5, 10, [2, 2, 2, 2, 2]], 5, null]);
  });
});
