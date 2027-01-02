import { beforeAll, describe, expect, it } from "vitest";

import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { DisplaySeverity } from "../../contracts/p2-snapshot-sse.types";
import type { ShellCard, ShellClientState, ShellFrame, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, VocabItemOf } from "../../contracts/p4-display-wire.types";
import { riverArrivals } from "../../src/display/screen/arrivals";
import { CARD_SOURCES } from "../../src/display/screen/cards";
import { screenFrame } from "../../src/display/screen/frame";
import { columnBox, paginateColumn } from "../../src/display/screen/layout";
import { arrivePages, nextPages, settlePages, type PageState } from "../../src/display/screen/pages";
import { riverCards } from "../../src/display/screen/river-cards";
import { riverGroups, riversOf } from "../../src/display/screen/rivers";
import { addsWarning, warningCards } from "../../src/display/screen/warning-cards";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import type { DisplayWireInput, DisplayWireState } from "../../src/view-projector/display-wire";
import { baseInput, fixture, material, projected, quietLosses } from "../display-wire/display-wire-fixture";
import { card, form, row } from "./screen-fixture";

// ---- 電文を受信の順に、製品の洪水の分野と射影へ通す ----
async function play(...names: readonly string[]): Promise<DisplayWireSnapshot> {
  const { input } = await baseInput(), reports = names.map((name) => material(fixture(name), name.includes("VXKO70") ? "VXKO70" : "VXKO50")), place = placeOfHeadType("VXKO50");
  let owner = restoreOwner({ runId: "run", place, clock: { wallTimeMs: Date.parse("2026-01-01T00:00:00+09:00"), monotonicMs: 1 }, restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  let views: DisplayWireInput["views"] = input, previous: DisplayWireState | null = null, snapshot: DisplayWireSnapshot | null = null;
  for (const [i, decoded] of reports.entries()) {
    const step = receiveOwner(owner, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: Date.parse(decoded.reportDateTimeRaw) + 1000, monotonicMs: i + 1 }, linkedUnitTable);
    owner = step.state;
    for (const view of step.views) if (view.unit === "U-R") views = { ...views, flood: view };
    const result = projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, previous));
    previous = result.state; snapshot = result.snapshot;
  }
  if (snapshot == null) throw new Error("no report");
  return snapshot;
}

// ---- 手製の画面への値 ----
type Item = VocabItemOf<"flood.event">;
type Cell = string | null | Readonly<{ text: string; cut: boolean }>;
type River = Readonly<{ op?: Operation; title?: string | null; time?: string | null; areas?: readonly (readonly [pref: Cell, city: Cell])[] | null; omitted?: number; overflow?: boolean; labels?: readonly (string | null)[] }>;
const T = (hhmm: string): string => `2026-06-03T${hhmm}:00+09:00`, cellOf = (value: Cell) => (typeof value === "string" ? { text: value, cut: false } : value);
const CODES = new Map<number | null, string>([[5, "51"], [4, "41"], [3, "31"], [2, "21"], [0, "10"], [null, "99"]]);
// levels は種別の組ごとの段。null は段の分からない組。areas が null なら、地区の並びを持たない
function river(name: string | null, levels: readonly (number | null)[], { op = "normal", title = null, time = T("08:00"), areas = [["東京都", "目黒区"]], omitted = 0, overflow = false, labels = [] }: River = {}): Item {
  return { id: `${op}-${name ?? "?"}`, rev: "1", op, title, time, serial: null, marks: [], unread: false, ref: null, k: "flood.event", facts: [["eventId", "1"], ["areaName", name]], texts: [],
    lists: [...levels.map((level, i): Item["lists"][number] => ({ role: "kinds", label: labels[i] ?? null, sys: null, cols: [], facts: [["code", CODES.get(level) ?? ""], ["level", level]], rows: [["1", "川"]], omitted: 0 })),
      ...(areas == null ? [] : [{ role: "inundation" as const, label: null, sys: null, cols: ["stationCode" as const, "prefecture" as const, "city" as const, "subCities" as const], facts: [], rows: areas.map(([pref, city]) => ["1", "地区の名前", null, cellOf(pref), cellOf(city), "町の名前"]), omitted }])],
    special: { kind: "floodSeries", times: [], stations: [], ...(overflow ? { overflow: true as const } : {}) } } as Item;
}
type Domain = "weatherCurrent" | "landslide" | "flood";
type Summary = Readonly<{ severity: DisplaySeverity | null; unknown?: number }>;
type Scene = Readonly<{ flood?: readonly Item[] | Summary; weather?: readonly (readonly [pref: string, city: string, kinds: string])[] | DisplaySeverity; land?: DisplaySeverity; weatherTime?: string;
  running?: readonly Domain[]; progress?: "running" | "notRecovered" | "unsatisfied"; connection?: "connected" | "reconnecting" | "stopped" }>;
let empty: DisplayWireSnapshot;
beforeAll(async () => { empty = await play("16_00_01_260603_VXKO70_kozagawa_l5"); });
function scene({ flood = [], weather = [], land, weatherTime = T("08:10"), running = [], progress = "running", connection = "connected" }: Scene): DisplayWireSnapshot {
  const value = (unit: Domain, items: readonly unknown[], summary: Summary | null) => {
    const { unit: name, items: [normal, training, test] } = empty.current[unit];
    const own = { ...normal, highestSeverity: summary?.severity ?? null, updatedAt: Date.parse(T("08:25")), unknownCode: summary?.unknown == null ? {} : { unknown: summary.unknown }, confirmation: { state: running.includes(unit) ? "partial" : "confirmed", confirmedAt: null } };
    return { unit: name, contentRevision: "1", items: [own, training, test], ...(summary == null ? { delivery: "full", wire: { items, facts: [] }, cards: [] } : { delivery: "summary", reason: "snapshotBudget", originalBytes: 2, budgetBytes: 1 }) };
  };
  const areas = typeof weather === "string" ? [] : weather.map(([pref, city, kinds]) => ({ id: `w${pref}`, k: "weatherCurrent.area", op: "normal", time: weatherTime, facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", cols: ["kinds"], facts: [], rows: [[city, null, kinds]], omitted: 0 },
    { role: "phenomena", sys: null, cols: ["areaCount"], facts: [], rows: kinds.split(" ").map((code) => [code, { text: NAMES[code], cut: false }, 1]), omitted: 0 }] }));
  const values: object = { weatherCurrent: value("weatherCurrent", areas, typeof weather === "string" ? { severity: weather } : null), landslide: value("landslide", [], land == null ? null : { severity: land }), flood: "severity" in flood ? value("flood", [], flood) : value("flood", flood, null) };
  const states = (["weatherCurrent", "landslide", "flood"] as const).map((unit) => ({ unit: empty.current[unit].unit, ...(!running.includes(unit) ? { state: "recovered" as const } : progress === "unsatisfied" ? { state: progress, reason: "fetchFailed" as const } : { state: progress }) }));
  return { ...empty, connection: { ...empty.connection, state: connection }, recovery: { ...empty.recovery, progress: states }, current: Object.assign({}, empty.current, values) };
}
const NAMES: Readonly<Record<string, string>> = { "05": "暴風警報", "33": "レベル５大雨特別警報", "32": "暴風雪特別警報", "35": "暴風特別警報", "36": "大雪特別警報", "37": "波浪特別警報", "38": "レベル５高潮特別警報", "39": "レベル５土砂災害特別警報", "43": "レベル４大雨危険警報" };
const WEATHER = [["13", "1336100", "05 33"], ["14", "1410000", "43"]] as const; // 特別警報・危険警報・警報が 1 枚ずつ

// ---- カードを読む ----
const made = (cards: readonly (() => ShellCard)[]): ShellCard[] => cards.map((make) => make());
const byPlace = (cards: readonly ShellCard[]): ShellCard[] => [...cards].sort((a, b) => a.place - b.place);
const cardsOf = (snapshot: DisplayWireSnapshot): ShellCard[] => byPlace([...made(warningCards(snapshot, 0)), ...made(riverCards(snapshot, 0))]);
// 描く字の 1 行ずつ
const linesOf = (target: ShellRow): string[] => target.texts.map((part) => (part.kind === "text" ? part.text : part.texts.map((item) => item.text).join("")));
const headOf = ({ forms: [{ head }] }: ShellCard): string[] => head.flatMap(linesOf);
const bodyOf = ({ forms: [{ body }] }: ShellCard): string[] => body.flatMap(linesOf);
const rivers = (flood: Scene["flood"], more: Scene = {}): string[][] => byPlace(made(riverCards(scene({ flood, ...more }), 0))).map((item) => [...headOf(item), ...bodyOf(item)]);
const lines = (item: Item): string[] => rivers([item])[0].slice(2);
const heightOf = ({ forms }: ShellCard, at = 0): number => [...forms[at].head, ...forms[at].body].reduce((sum, { height }) => sum + height, 0);
const small = (input: Scene): ShellCard | undefined => cardsOf(scene(input)).find(({ id }) => id === "warning:small");
// 太字か、表示・箱の付く字の token
const tokensOf = (value: ShellCard): string[] => value.forms.flatMap(({ head, body }) => [...head, ...body]).flatMap(({ texts }) => texts).flatMap((part) => (part.kind === "group" ? part.texts : [])).flatMap(({ token, text }) => (token == null ? [] : [`${token} ${text}`]));

// P4-RVC-T01 受入条件（P4-RVC-AC01・AC02・AC05）
describe("P4-RVC-T01 the cards from sample telegrams", () => {
  it("shows the Koza river before and after the overflow", async () => {
    const before = cardsOf(await play("16_00_01_260603_VXKO70_kozagawa_l5")), after = cardsOf(await play("16_00_01_260603_VXKO70_kozagawa_l5", "16_00_02_260603_VXKO70_kozagawa_overflow"));
    expect(before.map((item) => [item.id, heightOf(item), ...headOf(item), ...bodyOf(item)])).toEqual([["warning:small", 173, "特別警報", "05:35", "レベル5氾濫", "和歌山県古座川水系古座川"],
      ["river:normal:5", 196, "レベル5氾濫特別警報", "05:35", "和歌山県古座川水系古座川", "和歌山県　古座川町 串本町"]]);
    expect(after.slice(1).map((item) => [heightOf(item), ...headOf(item), ...bodyOf(item)])).toEqual([[241.5, "レベル5氾濫特別警報", "06:10", "和歌山県古座川水系古座川", "氾濫発生", "和歌山県　古座川町"]]);
    expect(tokensOf(after[1])).toEqual(["river-level-lv5 レベル5", "warn-bold 氾濫発生", "warn-bold 和歌山県"]);
  });

  it("puts every municipality of the upper Tone river once, and repeats the names where a page cuts it", async () => {
    const xml = fixture("16_12_01_260312_VXKO50"), issued = [...new Set([...xml.matchAll(/<Prefecture>([^<]*)<\/Prefecture>[\s\S]*?<City>([^<]*)<\/City>/g)].map(([, pref, city]) => `${pref} ${city}`))];
    const [, tone] = cardsOf(await play("16_12_01_260312_VXKO50"));
    const shown = (rows: readonly ShellRow[]): string[] => {
      let pref = "";
      return rows.filter(({ token }) => token !== "warn-head").flatMap(({ texts }) => texts.flatMap((part) => (part.kind === "text" ? [] : part.texts))).flatMap(({ token, text }) => { if (token === "warn-bold") { pref = text; return []; } return text.trim().split(" ").map((city) => `${pref} ${city}`); });
    };
    expect([issued.length, new Set(issued.map((item) => item.split(" ")[0])).size]).toEqual([33, 5]);
    expect(shown(tone.forms[0].body)).toEqual(issued);
    // 列の残りが少ない組（高さの違う作り物のカードを上に置く）で、川のカードが 2 ページ以上に分かれる所を全部通す
    let cuts = 0, heads = 0;
    for (let used = 300; used <= 800; used += 20) {
      const { pages } = paginateColumn("right", [card("上", "right", { forms: [form(used, [])] }), tone]), slices = pages.flatMap((page) => page.cards.filter(({ id }) => id === tone.id));
      expect(slices.flatMap(({ rows }) => rows.flatMap(({ id }) => (id == null ? [] : [id])))).toEqual(tone.forms[0].body.map(({ id }) => id));
      // 県の名前はページごとに読み直す。出し直しが欠けるか違う県なら、電文の組と合わない
      expect(slices.flatMap(({ rows }) => shown(rows))).toEqual(issued);
      for (const [i, { rows }] of slices.entries()) if (i > 0) {
        const own = rows.findIndex(({ id }) => id != null), starts = rows[own].texts.some((part) => part.kind === "group" && part.token === "warn-first");
        expect(rows.slice(1, own).flatMap(linesOf)).toEqual(["利根川上流部（続き）", ...(starts ? [] : [expect.any(String)])]);
        cuts++; if (!starts) heads++;
      }
    }
    expect([cuts > heads, heads > 0]).toEqual([true, true]);
  });
});

// P4-RVC-T02 契約境界（P4-RVC-AC01・AC02・AC03・AC06）
describe("P4-RVC-T02 the cards from hand-made values", () => {
  it("(a) chooses the card from the known levels", () => {
    const card = (...levels: (number | null)[]) => rivers([river("川", levels)]).map(([title, , , ...rest]) => [title, rest.filter((line) => line.startsWith("レベル不明")).length]);
    const FIVE = "レベル5氾濫特別警報", FOUR = "レベル4氾濫危険警報", THREE = "レベル3氾濫警報", OTHER = "氾濫情報";
    expect([card(5), card(4), card(3), card(2, 4), card(0, 2), card(2), card(0)]).toEqual([[[FIVE, 0]], [[FOUR, 0]], [[THREE, 0]], [[FOUR, 0]], [], [], []]);
    expect([card(5, null), card(3, null), card(2, null), card(null), card()]).toEqual([[[FIVE, 1]], [[THREE, 1]], [[OTHER, 1]], [[OTHER, 1]], [[OTHER, 1]]]);
  });

  it("(b) stacks the cards in the order of the contract, with the drills after every live card", () => {
    const ops = ["normal", "training", "test"] as const, flood = ops.flatMap((op) => [[3], [4], [null], [5]].map((levels) => river(`川${levels[0]}`, levels, { op })));
    const snapshot = scene({ flood, weather: WEATHER }), cards = cardsOf(snapshot);
    const titles = ["氾濫特別警報", "氾濫情報", "氾濫危険警報", "氾濫警報"];
    expect(cards.map((item) => [item.coveredName, headOf(item)[0]])).toEqual([["特別警報", "特別警報"], ["特別警報", "特別警報"], ["氾濫特別警報", "レベル5氾濫特別警報"], ["氾濫情報", "氾濫情報"], ["危険警報", "レベル4危険警報"], ["氾濫危険警報", "レベル4氾濫危険警報"], ["氾濫警報", "レベル3氾濫警報"], ["警報", "警報"],
      ...titles.map((title) => ["訓練", `訓練　${title}`]), ...titles.map((title) => ["試験", `試験　${title}`])]);
    expect(cards.map(({ place }) => place)).toEqual([0, 3, 3.1, 3.2, 5, 5.1, 5.3, 6, 9.1, 9.1, 9.1, 9.1, 12.1, 12.1, 12.1, 12.1]);
    // 同じ番号の訓練の 4 枚も、列で同じ順に並ぶ
    const drills = riverCards(scene({ flood: flood.filter(({ op }) => op === "training") }), 0);
    expect([...new Set(paginateColumn("right", made(drills)).pages.flatMap((page) => page.cards.map(({ id }) => id)))]).toEqual(["5", "unknown", "4", "3"].map((kind) => `river:training:${kind}`));
    expect(CARD_SOURCES.filter(({ source }) => source === riverCards).map(({ title, max }) => [title, max])).toEqual([["洪水", 13]]);
  });

  it("(c) puts the newest river first and shows its time", () => {
    const at = (...times: (string | null)[]) => rivers(times.map((time, i) => river(`川${i}`, [5], { time })))[0].filter((_, i) => i < 2 || i % 2 === 0);
    expect(at(T("08:00"), T("08:25"), null, T("08:25"))).toEqual(["レベル5氾濫特別警報", "08:25", "川1", "川3", "川0", "川2"]);
    expect(at(null, "きのう")).toEqual(["レベル5氾濫特別警報", "時刻不明", "川0", "川1"]);
    expect(at(...["100", "300", "200"].map((ms) => `2026-06-03T08:25:00.${ms}+09:00`))).toEqual(["レベル5氾濫特別警報", "08:25", "川1", "川2", "川0"]); // 画面の字は同じ秒
  });

  it("(d) keeps every missing or cut value on the card", () => {
    const cut = (text: string) => ({ text, cut: true });
    expect(lines(river("川", [4], { omitted: 12, areas: [["東京都", ""], ["", "甲市"], ["東京都", "目黒区"], [null, null], ["千葉県", "-"], ["東京都", "目黒区"], ["東京都", "-"], ["-", " "], [cut("神奈"), cut("横")]] })))
      .toEqual(["川", "東京都　目黒区 区域不明 2", "千葉県　区域不明 1", "神奈…　横…", "区域不明　甲市 区域不明 2", "ほか 12 地区"]);
    expect(lines(river("川", [4], { areas: [[null, null], ["", "-"]] }))).toEqual(["川", "区域不明 2"]);
    expect(lines(river("川", [4], { areas: [], omitted: 3 }))).toEqual(["川", "ほか 3 地区"]);
    expect([lines(river("", [4], { title: "川の題" })), lines(river(null, [4]))].map(([name]) => name)).toEqual(["川の題", "川の名前を表示できません"]);
    // 1 行に入らない名前は、終わりの 6 字が残る
    const long = ["上流", "下流"].map((end) => made(riverCards(scene({ flood: [river(`${"長".repeat(36)}水系川の${end}`, [4], { areas: Array.from({ length: 200 }, (_, i) => ["東京都", `第${i}番町`] as const) })] }), 0))[0]);
    const names = long.map((item) => [bodyOf(item)[0], item.forms[0].body[1].continuation.flatMap(linesOf)[0]]);
    expect(names).toEqual(["上流", "下流"].map((end) => [`${"長".repeat(7)}…水系川の${end}`, `${"長".repeat(4)}…水系川の${end}（続き）`]));
    // 段の分からない種別は、最初の 1 組の名前だけ
    const label = "とても長い種別の名前".repeat(3) + "ほか";
    expect(lines(river("川", [3, null, null], { labels: [null, label, "次の名前"] }))).toEqual(["川", `レベル不明（${label.slice(0, 9)}…）`, "東京都　目黒区"]);
    expect(lines(river("川", [null, null], { labels: [null, "次の名前"] }))[1]).toBe("レベル不明（次の名前）");
  });

  it("(e) keeps the river when no area has come", () => {
    const LOST = "市町村の名前を表示できません";
    expect([[], null].map((areas) => lines(river("川", [5], { areas, overflow: true })))).toEqual([["川", "氾濫発生", LOST], ["川", "氾濫発生", LOST]]);
    expect(lines(river("川", [5], { areas: null }))).toEqual(["川", LOST]);
  });

  it("(f) writes 再取得中 only while the value is being fetched again", () => {
    const flood = [river("川", [5]), river("川", [5], { op: "training" })], times = (more: Scene) => rivers(flood, more).map(([title, time]) => `${title} ${time}`), plain = ["レベル5氾濫特別警報 08:00", "訓練　氾濫特別警報 08:00"];
    expect(times({ running: ["flood"] })).toEqual(["レベル5氾濫特別警報 再取得中", plain[1]]);
    for (const more of [{ running: ["flood"], progress: "notRecovered" }, { running: ["flood"], progress: "unsatisfied" }, { running: ["flood"], connection: "reconnecting" }, { running: ["flood"], connection: "stopped" }, { running: ["weatherCurrent", "landslide"] }] as const) expect(times(more)).toEqual(plain);
  });

  it("(g) shows one card for a summary of the warnings or of unknown levels", () => {
    const show = (severity: DisplaySeverity | null, unknown?: number) => made(riverCards(scene({ flood: { severity, unknown } }), 0)).map((item) => [item.place, item.coveredName, heightOf(item), ...headOf(item), ...bodyOf(item)]), rest = "川の名前を表示できません";
    for (const unknown of [0, 1]) expect((["specialWarning", "danger", "warning"] as const).map((severity) => show(severity, unknown))).toEqual([[3.1, "氾濫特別警報"], [5.1, "氾濫危険警報"], [5.3, "氾濫警報"]].map(([place, word]) => [[place, word, 173, "洪水", "08:25", `${word}まで出ています`, rest]]));
    for (const severity of ["advisory", null] as const) expect([show(severity), show(severity, 0), show(severity, 1)]).toEqual([[], [], [[3.2, "氾濫情報", 173, "洪水", "08:25", "レベル不明", rest]]]);
    expect(rivers({ severity: "warning" }, { running: ["flood"] })[0][1]).toBe("再取得中");
    // 段の分からない種別の数が壊れた要約は、分野を読めない。警報以上の要約は、数を使わないので出す
    const wrong = (severity: DisplaySeverity, unknown: unknown) => { const value = structuredClone(scene({ flood: { severity } })); Reflect.set(value.current.flood.items[0].unknownCode, "unknown", unknown); const { rivers: none, summary, faulty } = riversOf(value); return [none.length, summary?.level, faulty]; };
    expect(["1", "不明", -1, 1.5, null].map((unknown) => wrong("advisory", unknown))).toEqual(Array(5).fill([0, undefined, true]));
    expect(wrong("danger", "1")).toEqual([0, 4, false]);
    // ページを送るカードで、全部のページには出ない
    const many = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => [pref, `${pref}99900`, "43"] as const), pages = divide(scene({ flood: { severity: "danger" }, weather: many }));
    expect([pages.length > 1, pages.filter((page) => page.cards.some(({ id }) => id === "river:summary")).length]).toEqual([true, 1]);
  });

  it("(h) keeps two rivers of one EventID apart", () => {
    expect(rivers([river("甲川", [5]), river("乙川", [5])])[0].slice(2)).toEqual(["乙川", "東京都　目黒区", "甲川", "東京都　目黒区"]);
  });
});

const shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: true, eew: [], report: [], base: [] };
const frameOf = (snapshot: DisplayWireSnapshot): ShellFrame => screenFrame({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: Date.parse(T("08:30")), page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
// 右の列へ下ろした取消のカードの、高さだけの写し。188.5 は震源が 2 行の時
const low = (at: number, head: number): ShellCard => card(`取消${at}`, "right", { place: at - 3, report: "cancel", forms: [{ ...form(head, []), firstPage: [row(87, "文")] }] });
const divide = (snapshot: DisplayWireSnapshot, above: readonly ShellCard[] = [], scale: 100 | 80 = 100) => paginateColumn("right", [...above, ...cardsOf(snapshot)], columnBox("right", scale)).pages;
const rowIds = (rows: readonly ShellRow[]): string[] => rows.flatMap(({ id }) => (id == null ? [] : [id]));
const bottomOf = (pages: ReturnType<typeof divide>): number => Math.max(...pages.flatMap((page) => page.cards.map(({ rect }) => rect.y + rect.h)));

// P4-RVC-T03 契約境界（P4-RVC-AC04・AC05・AC06）
describe("P4-RVC-T03 the small card and the column", () => {
  const SHORT = ["神田川", "目黒川", "宮川", "野川"], LONG = ["笹ヶ瀬川水系笹ヶ瀬川・足守川", "和歌山県古座川水系古座川", "和歌山県日高川水系日高川", "雲出川及び雲出古川の下流"];
  const five = (names: readonly string[], more: River = {}) => names.map((name, i) => river(name, [5], { time: T(`08:${20 - i}`), ...more }));
  it("(a) uses at most three lines for the rivers", () => {
    const of = (names: readonly string[]) => [1, 2, 3, 4].map((count) => { const value = small({ flood: five(names.slice(0, count)) }); return value == null ? null : [heightOf(value) - 90, ...headOf(value).slice(2)]; });
    expect(of(SHORT)).toEqual([[45.5, "レベル5氾濫　神田川"], [83, "レベル5氾濫　神田川", "目黒川"], [120.5, "レベル5氾濫　神田川", "目黒川", "宮川"], [120.5, "レベル5氾濫　神田川", "目黒川", "ほか 2"]]);
    expect(of(LONG)).toEqual([[83, "レベル5氾濫", LONG[0]], [120.5, "レベル5氾濫", LONG[0], LONG[1]], [120.5, "レベル5氾濫", LONG[0], "ほか 2"], [120.5, "レベル5氾濫", LONG[0], "ほか 3"]]);
  });

  it("(b) puts the rivers under the weather kinds, and takes the time from what the card holds", () => {
    const weather = [["13", "1336100", "33"]] as const, show = (input: Scene) => { const value = small(input); return value == null ? null : headOf(value); };
    const both = { weather, flood: five(["神田川"]) };
    expect(show(both)).toEqual(["特別警報", "08:20", "レベル5大雨　東京都", "レベル5氾濫　神田川"]);
    expect([show({ ...both, weatherTime: T("08:24") })?.[1], show({ ...both, running: ["flood"] })?.[1], show({ ...both, running: ["landslide"] })?.[1]]).toEqual(["08:24", "再取得中", "再取得中"]);
    expect([show({ flood: five(["神田川"]), running: ["weatherCurrent"] })?.[1], show({ weather, running: ["flood"] })?.[1]]).toEqual(["08:20", "08:10"]);
    expect(show({ flood: { severity: "specialWarning" } })).toEqual(["特別警報", "08:25", "レベル5氾濫", "川の名前を表示できません"]);
    // 段がレベル5 でない川・訓練の川・レベル4 までの要約では、小さいカードは出ない
    for (const flood of [[river("川", [4])], [river("川", [null])], five(["川"], { op: "training" }), { severity: "danger" }] as const) expect(show({ flood })).toBeNull();
  });

  const PREFS = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => [pref, `${pref}99900`, "33"] as const);
  it("(c) keeps the pages of the composed groups inside the column", () => {
    const four = five(LONG), pages = ([{ flood: five(["神田川"]) }, { flood: four, weather: PREFS(14) }, { flood: four, weather: PREFS(47) }, { flood: { severity: "specialWarning" }, weather: "specialWarning", land: "specialWarning" }] as const).map((input) => divide(scene(input)));
    expect(pages.map((value) => value.length)).toEqual([1, 5, 26, 1]);
    expect([14, 47].map((count) => { const value = small({ flood: four, weather: PREFS(count) }); return value == null ? 0 : heightOf(value); })).toEqual([368.5, 631]);
    expect(pages.map(bottomOf).every((bottom) => bottom <= 1_040)).toBe(true);
    expect(bottomOf(pages[3])).toBe(745.5);
  });

  it("(d) follows the yield rules of the column", () => {
    const flood = [river("川5", [5]), river("川4", [4]), river("川3", [3])], above = [low(0, 188.5), low(1, 188.5)];
    const pages = divide(scene({ flood, weather: "danger" }), above), shown = (value: ReturnType<typeof divide>) => value.flatMap((page) => page.cards.flatMap(({ rows }) => rowIds(rows))), all = (value: DisplayWireSnapshot) => cardsOf(value).filter(({ place }) => place < 7).flatMap(({ forms: [{ body }] }) => rowIds(body));
    expect(pages.every((page) => page.cards.some(({ id }) => id === "warning:small"))).toBe(true);
    expect(shown(pages)).toEqual(all(scene({ flood })));
    // 訓練の川が通常のカードを動かす組では、訓練の無い時と同じ
    const drill = river("訓練の川", [5], { op: "training", areas: Array.from({ length: 60 }, (_, i) => ["東京都", `第${i}番町`] as const) });
    expect(divide(scene({ flood: [...flood, drill], weather: "danger" }), above).map((page) => page.cards.map(({ id, rows }) => [id, rowIds(rows)]))).toEqual(pages.map((page) => page.cards.map(({ id, rows }) => [id, rowIds(rows)])));
    // 小さいカードが割りに残らない組（P4-RVC-AC09 (18)）。対象が無い時と、在っても入らない時
    const wide = { areas: Array.from({ length: 20 }, (_, i) => ["東京都", `第${i}番町`] as const) }, crowd = (level: number) => scene({ flood: [river("川", [level], wide), river("川3", [3], wide)], weather: "danger", land: "warning" });
    for (const level of [4, 5]) {
      const lower = crowd(level), crowded = divide(lower, above);
      expect(crowded.flatMap((page) => page.cards).some(({ id }) => id === "warning:small")).toBe(false);
      expect(shown(crowded)).toEqual(all(lower));
      expect(bottomOf(crowded)).toBe(1_072.5); // 画面の下の端 1,080 の内側
    }
    // 名前を並べると入らない組では、消さずに、気象の箱とその府県名（1 行に入らなければ数）、次の行に川の箱を並べる。府県名は、箱の後ろに入らなければ次の行。本文の行は 1 つも落とさない（P4-WCD-AC04 (4)、P4-RVC-AC04 (5)）
    const SEVEN = [["13", "1336100", "32 33 35 36 37 38 39"]] as const, SIX = [["13", "1336100", "33 35 36 38 39"], ["14", "1410000", "37"]] as const, EACH = ["32", "33", "35", "36", "37", "38", "39"].map((kind, i) => [`0${i + 1}`, `0${i + 1}99900`, kind] as const);
    const boxes = (names: string) => ["レベル5大雨レベル5高潮", "レベル5土砂災害暴風雪暴風", `大雪波浪　${names}`, "レベル5氾濫"];
    // 大雨 1 件で、地名が 2 行のカードと同じ高さ
    const rain = card("大雨", "right", { place: 5, take: 5, forms: [form(90, [row(143.5)])] });
    const last = (flood: Scene["flood"], weather: Scene["weather"], others: readonly ShellCard[] = []) => {
      const value = scene({ flood, weather, land: "danger" }), own = divide(value, others), held = own.map((page) => page.cards.find(({ id }) => id === "warning:small")?.rows.slice(1).flatMap(linesOf));
      expect([new Set(held.map((lines) => JSON.stringify(lines))).size, bottomOf(own) <= 1_040, shown(own).filter((id) => id !== "大雨")]).toEqual([1, true, all(value)]);
      return held[0];
    };
    expect([last(five([...SHORT, "善福寺川"]), SEVEN), last(five(SHORT.slice(0, 2)), SIX), last(five(SHORT.slice(0, 3)), SIX), last(five(SHORT.slice(0, 3)), EACH), last(five(SHORT.slice(0, 3)), EACH, [rain]), last({ severity: "specialWarning" }, SEVEN)])
      .toEqual([boxes("東京都"), ["レベル5大雨　東京都", "レベル5高潮　東京都", "レベル5土砂災害　東京都", "暴風　東京都", "大雪　東京都", "波浪　神奈川県", "レベル5氾濫　神田川", "目黒川"], ["レベル5大雨レベル5高潮", "レベル5土砂災害暴風大雪波浪", "東京都 神奈川県", "レベル5氾濫"],
        ["レベル5大雨　青森県", "レベル5高潮　山形県", "レベル5土砂災害　福島県", "暴風雪　北海道", "暴風　岩手県", "大雪　宮城県", "波浪　秋田県", "レベル5氾濫　神田川", "目黒川", "宮川"], boxes("7 府県"), boxes("東京都")]);
  });

  it("(e) keeps the readable cards when a river, or the whole value, is broken", () => {
    const flood = [river("神田川", [5]), river("目黒川", [5])], base = scene({ flood, weather: WEATHER }), none = scene({ weather: WEATHER });
    const broken = (change: (items: unknown[]) => void, whole = false): DisplayWireSnapshot => { const value = structuredClone(base); if (value.current.flood.delivery === "full") { const items: unknown[] = [...value.current.flood.wire.items]; change(items); Reflect.set(value.current.flood.wire, "items", whole ? "字" : items); } return value; };
    const read = (snapshot: DisplayWireSnapshot) => { const { cards, status } = frameOf(snapshot); return [cards.filter(({ column }) => column === "right").map(({ rows }) => rows.flatMap(linesOf)), status.flatMap(linesOf).filter((line) => line.startsWith("表示できない"))]; };
    const fault = ["表示できない情報があります（洪水）"];
    expect(read(broken(() => undefined, true))).toEqual([read(none)[0], fault]);
    // 使う欄を 1 つずつ外すか、型を替える
    const changes: readonly ((item: Record<string, unknown>) => void)[] = [(item) => { item.time = 5; }, (item) => { item.op = "ほか"; }, (item) => { delete item.lists; }, (item) => { delete item.facts; }, (item) => { item.lists = [{ role: "kinds", label: null, facts: [["level", "5"]] }]; }, (item) => { item.lists = [{ role: "inundation", cols: ["city"], rows: [], omitted: 0 }]; },
      (item) => { item.lists = [{ role: "inundation", cols: ["prefecture", "city"], rows: [["1", null, 5, "市"]], omitted: 0 }]; }, (item) => { item.lists = [{ role: "inundation", cols: ["prefecture", "city"], rows: [], omitted: null }]; }, (item) => { item.special = { kind: "floodSeries", overflow: "true" }; }, (item) => { item.special = null; }, (item) => { item.special = { kind: "forecast", overflow: true }; }];
    for (const change of changes) {
      const cards = broken((items) => { change(items[1] as Record<string, unknown>); }), [drawn, faults] = read(cards);
      expect([drawn.flat().filter((line) => /神田川|目黒川/.test(line)), faults]).toEqual([["レベル5氾濫　神田川", "神田川"], fault]);
    }
    // 気象の値が壊れていても、レベル5 の川は小さいカードに出る
    const storm = structuredClone(base); Reflect.set(storm.current.weatherCurrent, "wire", { items: "字" });
    expect(read(storm)).toEqual([read(scene({ flood }))[0], ["表示できない情報があります（気象警報）"]]);
    expect(riversOf(base)).toBe(riversOf(base)); // 採った値 1 つにつき、読むのは 1 回（P4-RVC-AC08 (5)）
  });
});

// P4-RVC-T04 受入条件（P4-RVC-AC10）: 設定の枠を閉じるか
describe("P4-RVC-T04 closing the settings panel when a river gains something", () => {
  const state = (snapshot: DisplayWireSnapshot): ShellClientState => ({ snapshot, unsupported: false, changed: [], detail: null });
  const closes = (before: Scene, after: Scene) => addsWarning(state(scene(before)), state(scene(after)));
  const one = (levels: readonly (number | null)[], more: River = {}): Scene => ({ flood: [river("川", levels, more)] });
  it.each<readonly [string, Scene, Scene]>([
    ["新しい川", {}, one([3])], ["レベル4 → レベル5", one([4]), one([5])], ["レベル4 → レベル3", one([4]), one([3])],
    ["市町村が増えた", one([4]), one([4], { areas: [["東京都", "目黒区"], ["東京都", "品川区"]] })],
    ["地区の無いレベル5 の川に「氾濫発生」", one([5], { areas: null }), one([5], { areas: null, overflow: true })],
    ["[3] → [3,不明]", one([3]), one([3, null])], ["[3,不明] → [4,不明]", one([3, null]), one([4, null])],
    ["区切りの字を含む名前の市町村に替わった", one([4], { areas: [["甲|乙", "丙"]] }), one([4], { areas: [["甲", "乙|丙"]] })],
    ["訓練の川", one([5]), { flood: [river("川", [5]), river("川", [5], { op: "training" })] }], ["要約のカード", {}, { flood: { severity: "warning" } }],
    ["要約の「レベル不明」", { flood: { severity: null } }, { flood: { severity: null, unknown: 1 } }],
  ])("closes: %s", (_, before, after) => { expect(closes(before, after)).toBe(true); });

  it.each<readonly [string, Scene, Scene]>([
    ["レベル3 → レベル2", one([3]), one([2])], ["レベル2 の川が増えた", {}, one([2])], ["時刻だけ", one([5]), one([5], { time: T("08:29") })], ["同じ値", one([5], { overflow: true }), one([5], { overflow: true })],
    ["市町村が全部無くなった", one([5]), one([5], { areas: null })], ["[3,不明] → [3]", one([3, null]), one([3])], ["「再取得中」", one([5]), { ...one([5]), running: ["flood"] }], ["レベル2 までの要約", {}, { flood: { severity: "advisory" } }],
  ])("stays open: %s", (_, before, after) => { expect(closes(before, after)).toBe(false); });

  it("closes on the overflow of the Koza river, and compares the rest when a river is broken", async () => {
    const first = await play("16_00_01_260603_VXKO70_kozagawa_l5"), second = await play("16_00_01_260603_VXKO70_kozagawa_l5", "16_00_02_260603_VXKO70_kozagawa_overflow");
    expect([addsWarning(state(first), state(second)), addsWarning(state(second), state(second))]).toEqual([true, false]);
    const torn = (input: Scene): DisplayWireSnapshot => { const value = structuredClone(scene(input)); if (value.current.flood.delivery === "full") Reflect.deleteProperty(value.current.flood.wire.items[0], "lists"); return value; };
    const flood = [river("壊れた川", [5]), river("川", [5])];
    expect([addsWarning(state(torn({ flood })), state(torn({ flood, weather: WEATHER }))), addsWarning(state(torn({ flood })), state(torn({ flood })))]).toEqual([true, false]);
  });
});

// P4-RVC-T05 受入条件（P4-RVC-AC05 (6)）: 2026-06-03 08:30 に出ていた 9 川。名前・番号・時刻・市町村は実配信から写した
describe("P4-RVC-T05 the rivers of 2026-06-03 08:30", () => {
  const day: readonly (readonly [name: string, level: number, time: string, pref: string, cities: string])[] = [
    ["雲出川及び雲出古川", 3, "07:50", "三重県", "松阪市 津市"], ["鈴鹿川及び鈴鹿川派川", 3, "07:10", "三重県", "亀山市 鈴鹿市 四日市市"], ["和歌山県古座川水系古座川", 5, "06:10", "和歌山県", "古座川町"],
    ["熊野川中流（日足区間）", 4, "03:35", "和歌山県", "新宮市"], ["目黒川", 4, "08:20", "東京都", "品川区 目黒区"], ["神田川", 4, "08:25", "東京都", "豊島区 新宿区 台東区 中央区 文京区 千代田区 中野区 渋谷区 杉並区 三鷹市 武蔵野市"],
    ["宮川", 3, "08:20", "三重県", "伊勢市 玉城町"], ["善福寺川", 4, "07:10", "東京都", "中野区 杉並区"], ["野川・仙川", 4, "07:40", "東京都", "世田谷区 狛江市 調布市 三鷹市 小金井市 府中市"]];
  it("has the heights of the contract, and every river is on a page at both scales", () => {
    const snapshot = scene({ flood: day.map(([name, level, time, pref, cities]) => river(name, [level], { time: T(time), overflow: level === 5, areas: cities.split(" ").map((city) => [pref, city] as const) })) }), cards = made(riverCards(snapshot, 0));
    expect(cards.map((item) => [headOf(item).join(" "), heightOf(item)])).toEqual([["レベル5氾濫特別警報 06:10", 241.5], ["レベル4氾濫危険警報 08:25", 732.5], ["レベル3氾濫警報 08:20", 408]]);
    expect(bodyOf(cards[1]).slice(0, 4)).toEqual(["神田川", "東京都　豊島区 新宿区 台東区 中央区", "文京区 千代田区 中野区 渋谷区", "杉並区 三鷹市 武蔵野市"]);
    for (const scale of [100, 80] as const) {
      const text = divide(snapshot, [], scale).flatMap((page) => page.cards.flatMap(({ rows }) => rows.flatMap(linesOf)));
      expect(day.filter(([name]) => !text.includes(name))).toEqual([]);
    }
  });
});

// P4-RVA-T02 契約境界（P4-RVA-AC03）。判定が返した組をそのまま渡し、描く行を読む
describe("P4-RVA-T02 the lit rows of a river that gains something", () => {
  // 名前は行の中の字（text）で、明るくなるのは字の行（group）だけ（index.html の .is-lit > .fx-warn-line）
  const litOf = ({ cards }: ShellFrame): string[] => cards.flatMap(({ rows }) => rows).filter(({ token }) => token === "warn-row-lit").flatMap(({ texts }) => texts.flatMap((part) => (part.kind === "group" ? [part.texts.map((item) => item.text).join("")] : [])));
  function arrive(before: DisplayWireSnapshot, after: DisplayWireSnapshot) {
    const found = riverArrivals(riverArrivals(null, before).seen, after);
    let pages: PageState = arrivePages({ left: null, right: null, eew: null, tsunami: null }, found, "warningNews");
    const draw = (lit = (pages.warningNews?.lit ?? []).map(({ id }) => id)): ShellFrame => screenFrame({ state: { snapshot: after, unsupported: false, changed: [], detail: null }, nowMs: Date.parse(T("08:30")), page: { left: 0, right: pages.right?.page ?? 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null, lit });
    const paint = (): ShellFrame => { const frame = draw(); pages = settlePages(pages, frame, frame, []); return draw(); }, first = paint(), plain = draw([]);
    // 明るさのほかは、明るい組の無い時と同じ
    expect(JSON.parse(JSON.stringify(first).replaceAll("warn-row-lit", "warn-row"))).toEqual(JSON.parse(JSON.stringify(plain)));
    const turn = (): ShellFrame => { const from = pages.right?.page; for (let i = 0; i < 14 && pages.right?.page === from; i++) pages = nextPages(pages, draw(), new Map()); return paint(); };
    return { found, first, turn };
  }
  const lit = (before: Scene, after: Scene): string[] => litOf(arrive(scene(before), scene(after)).first);
  const TOKYO = ["豊島区", "新宿区", "台東区", "中央区", "文京区", "千代田区"].map((city) => ["東京都", city] as const), WRAPPED = ["東京都　豊島区 新宿区 台東区 中央区", "文京区 千代田区"], CHIBA = ["千葉県", "市川市"] as const;
  const one = (level: number, areas: River["areas"], more: River = {}): Scene => ({ flood: [river("川", [level], { areas, ...more }), river("隣の川", [level])] }), LOST = "市町村の名前を表示できません";

  it("lights the rows that hold the news, and nothing else", async () => {
    const beside: Scene = { flood: [river("隣の川", [4])] };
    expect(lit(beside, one(4, [...TOKYO, CHIBA]))).toEqual([...WRAPPED, "千葉県　市川市"]);
    expect(lit(beside, one(4, [...TOKYO, CHIBA], { omitted: 3, overflow: true }))).toEqual(["氾濫発生", ...WRAPPED, "千葉県　市川市", "ほか 3 地区"]);
    expect(lit(one(4, [...TOKYO.slice(0, 5), CHIBA]), one(4, [...TOKYO, CHIBA]))).toEqual(WRAPPED);
    expect(lit(one(4, TOKYO, { omitted: 3 }), one(4, [...TOKYO, CHIBA], { omitted: 3 }))).toEqual(["千葉県　市川市"]);
    expect([[], null].map((areas) => [lit(beside, one(4, areas)), lit(beside, one(4, areas, { overflow: true }))])).toEqual(Array(2).fill([[LOST], ["氾濫発生", LOST]]));
    expect(lit(beside, one(4, [], { omitted: 12 }))).toEqual(["ほか 12 地区"]);
    expect([lit(one(4, null), one(4, null, { overflow: true })), lit(one(4, TOKYO), one(4, TOKYO))]).toEqual([["氾濫発生"], []]);
    // 段が下がったのと同時に足された市町村
    expect(lit({ flood: [river("川", [4], { areas: TOKYO })] }, { flood: [river("川", [3], { areas: [...TOKYO, CHIBA] })] })).toEqual(["千葉県　市川市"]);
    // 見本: 段も番号も同じまま、氾濫が発生した（P4-RVA-T01 の列）
    const [l5, overflowed] = [await play("16_00_01_260603_VXKO70_kozagawa_l5"), await play("16_00_01_260603_VXKO70_kozagawa_l5", "16_00_02_260603_VXKO70_kozagawa_overflow")], koza = arrive(l5, overflowed);
    const own = (groups: readonly string[]) => groups.map((group) => (JSON.parse(group) as string[]).slice(2)), client = (snapshot: DisplayWireSnapshot): ShellClientState => ({ snapshot, unsupported: false, changed: [], detail: null });
    expect([own(koza.found.fresh), own(koza.found.gone), litOf(koza.first), addsWarning(client(l5), client(overflowed))]).toEqual([[["氾濫発生"]], [["和歌山県", "串本町"]], ["氾濫発生"], true]);
  });

  it("lights each page of a river that is cut, except the rest count on a later page", () => {
    const towns = Array.from({ length: 110 }, (_, i) => `第${i}番町`), areas = towns.map((town) => ["東京都", town] as const), { first, turn } = arrive(scene({}), scene({ flood: [river("川", [4], { areas, omitted: 12 })] })), second = turn();
    const own = ({ cards }: ShellFrame) => cards.filter(({ id }) => id === "river:normal:4").flatMap(({ rows }) => rows.flatMap(linesOf));
    expect([first.pageCount.right, first.cards.find(({ column }) => column === "right")?.mark?.page, second.cards.find(({ column }) => column === "right")?.mark?.page]).toEqual([2, 0, 1]);
    expect(own(second)).toEqual(expect.arrayContaining(["川（続き）", "東京都", "ほか 12 地区"]));
    // 2 ページの明るい字を続けて読むと、届いた市町村の全部が届いた順に 1 度ずつ在り、ほかの字は無い
    const named = [first, second].map((frame) => litOf(frame).flatMap((line) => line.replace("東京都　", "").split(" ")));
    expect([named.every((names) => names.length > 0), named.flat()]).toEqual([true, towns]);
  });

  it("lights the page where a name that is cut by the page begins", () => {
    // 16 字ずつの 3 行に折れる名前の、3 行目だけが次のページに出る
    const long = "長".repeat(40), prefs = Array.from({ length: 15 }, (_, i) => [`${10 + i}県`, `${10 + i}市`] as const);
    const { first, turn } = arrive(scene({}), scene({ flood: [river("川", [4], { areas: [...prefs, ["長県", long]], omitted: 12 })] })), second = turn();
    expect([first.pageCount.right, litOf(first)]).toEqual([2, [...prefs.map(([pref, city]) => `${pref}　${city}`), "長県", long.slice(0, 16), long.slice(16, 32)]]);
    expect([second.cards.flatMap(({ rows }) => rows.flatMap(linesOf)).filter((line) => line.startsWith("長")), litOf(second)]).toEqual([["長県", long.slice(32)], []]);
  });

  it("has a row for every group", () => {
    const cut = (text: string) => ({ text, cut: true }), long = "長".repeat(40);
    const snapshot = scene({ flood: [river("甲川", [4, null], { overflow: true, omitted: 2, areas: [["東京都", ""], ["", "甲市"], ["東京都", "目黒区"], [null, null], ["千葉県", "-"], [cut("神奈"), cut("横")], ["千葉県", long], ["千葉県", "市川市"]] }), river("乙川", [3], { areas: [[null, null]] }), river("丙川", [5], { areas: null })] });
    const body = made(riverCards(snapshot, 0)).flatMap(({ forms: [form] }) => form.body), rows = new Set(body.flatMap(({ arrival }) => arrival?.groups ?? []));
    const groups = riversOf(snapshot).rivers.map(riverGroups).flatMap(({ own, cities }) => [...own, ...cities]);
    expect([groups.length, groups.filter((group) => !rows.has(group)), [...rows].filter((group) => !groups.includes(group))]).toEqual([14, [], []]);
    // 名前の組は、その名前の字が在る行の全部に付く。40 字の名前は 3 行に折れる
    const held = (pref: string, city: string): string[] => body.filter(({ arrival }) => arrival?.groups.some((group) => { const [, , ...own] = JSON.parse(group) as string[]; return own[0] === pref && own[1] === city; })).flatMap((row) => linesOf(row).slice(-1));
    expect([held("千葉県", long), held("千葉県", "市川市")]).toEqual([[long.slice(0, 16), long.slice(16, 32), `${long.slice(32)} 市川市 区域不明 1`], [`${long.slice(32)} 市川市 区域不明 1`]]);
  });
});
