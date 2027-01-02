import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionPlace } from "../../contracts/p3-execution-split.types";
import type { ShellCard, ShellCardEntry, ShellFrameInput, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayHomeKinds, DisplayHostView, DisplayValueText, DisplayWireSnapshot, EarthquakeRowWire, TsunamiForecastRow, TsunamiForecastWire, TsunamiObservationWire } from "../../contracts/p4-display-wire.types";
import { receiveShell, screenFrame } from "../../src/display/screen/frame";
import { homeCards } from "../../src/display/screen/home-card";
import { reduceShell } from "../../src/display/screen/layout";
import { warningCards } from "../../src/display/screen/warning-cards";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { baseInput, emptyTsunami, fixture, material, projected, quietLosses, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, receive } from "../tsunami-unit/tsunami-fixture";
import { card as shellCard, form } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as readonly ShellCardEntry[], product: [] as readonly ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", async (importOriginal) => {
  registry.product = (await importOriginal<typeof import("../../src/display/screen/cards")>()).CARD_SOURCES;
  return { get CARD_SOURCES() { return registry.list; } };
});
beforeEach(() => { registry.list = registry.product; });

// ---- 値を作る ----
type Home = Exclude<NonNullable<DisplayHostView["home"]>, "notFound">;
const NUMAZU = "2220300", SHIZUOKA = "380";
const homeOf = (extra: Partial<Home> = {}): Home => ({ pref: "22", city: NUMAZU, weather: NUMAZU, eew: "442", tsunami: [], ...extra });
const withHome = (snapshot: DisplayWireSnapshot, home: DisplayHostView["home"] = homeOf(), scale: 80 | 100 = 100): DisplayWireSnapshot =>
  ({ ...snapshot, connection: { ...snapshot.connection, state: "connected" }, host: { failure: null, lostFrameAt: null, faults: [], scale, ...(home == null ? {} : { home }) } });
type Place = readonly [city: string, codes: string];
const CODE_NAMES: Readonly<Record<string, string>> = { "02": "暴風雪警報", "03": "レベル３大雨警報", "04": "洪水警報", "05": "暴風警報", "07": "波浪警報", "08": "レベル３高潮警報", "09": "レベル３土砂災害警報", "29": "レベル２土砂災害注意報", "33": "レベル５大雨特別警報", "35": "暴風特別警報", "39": "レベル５土砂災害特別警報", "43": "レベル４大雨危険警報", "49": "レベル４土砂災害危険警報",
  "10": "レベル２大雨注意報", "12": "大雪注意報", "13": "風雪注意報", "14": "雷注意報", "15": "強風注意報", "16": "波浪注意報", "17": "融雪注意報", "18": "洪水注意報", "19": "レベル２高潮注意報", "20": "濃霧注意報", "21": "乾燥注意報", "22": "なだれ注意報", "23": "低温注意報", "24": "霜注意報", "25": "着氷注意報", "26": "着雪注意報", "27": "その他の注意報" };
type Scene = Readonly<{ weather?: readonly Place[]; at?: string; op?: "normal" | "training"; land?: readonly (readonly [code: string, at: string])[]; national?: string; running?: boolean; names?: Readonly<Record<string, string>>; state?: "confirmed" | "partial" }>;
const T = (time: string): string => `2024-01-${time.length === 5 ? `01T${time}` : time}:00+09:00`;
let empty: DisplayWireSnapshot;
beforeAll(async () => { empty = projected(await wire({}, [], null)).snapshot; });
// 気象の 1 府県と、沼津市の土砂災害の官署
function scene({ weather = [], at = "16:20", op = "normal", land = [], national, running = false, state = running ? "partial" : "confirmed", names = CODE_NAMES }: Scene, base = empty): DisplayWireSnapshot {
  const { weatherCurrent: w, landslide: l } = base.current, codes = [...new Set(weather.flatMap(([, own]) => own.split(" ")))];
  const confirmed = (items: typeof w.items) => items.map((item, i) => (i === 0 ? { ...item, confirmation: { state, confirmedAt: null } } : item));
  const ref = { part: "areas", id: "x", rev: "r" };
  return { ...base, recovery: { ...base.recovery, progress: running ? [{ unit: w.unit, state: "running" }] : null }, current: { ...base.current,
    weatherCurrent: { ...w, items: confirmed(w.items), nationalReportMs: { normal: national == null ? null : Date.parse(T(national)), training: null, test: null }, delivery: "full", cards: [], wire: { facts: [], items: weather.length === 0 ? [] : [{ k: "weatherCurrent.area", op, time: T(at), ref, facts: [["prefecture", "22"]],
      lists: [{ role: "areas", sys: "municipality", rows: weather.map(([city, own]) => [city, null, own]) }, { role: "phenomena", sys: null, rows: codes.map((code) => [code, names[code] ?? null, 1]) }] }] } },
    landslide: { ...l, items: confirmed(l.items), delivery: "full", cards: [], wire: { facts: [], items: land.map(([code, time]) => ({ k: "landslide.office", op, time: T(time), ref, facts: [], lists: [{ role: "kinds", sys: "municipality", label: CODE_NAMES[code], facts: [["code", code]], rows: [[NUMAZU, null]] }] })) } },
  } } as unknown as DisplayWireSnapshot;
}
// 分野を要約に替える。home は発注 1 が載せる欄（値そのものは display-wire-root.test.ts が確かめる）。undefined なら前の版の FlEq の要約
function summarized(snapshot: DisplayWireSnapshot, homes: Readonly<Partial<Record<"weatherCurrent" | "landslide", DisplayHomeKinds | null | undefined>>>): DisplayWireSnapshot {
  const current = { ...snapshot.current } as Record<string, unknown>;
  for (const [key, home] of Object.entries(homes)) {
    const { wire: _wire, cards: _cards, ...rest } = snapshot.current[key as "landslide"] as unknown as Record<string, unknown>;
    current[key] = { ...rest, delivery: "summary", reason: "snapshotBudget", originalBytes: 2, budgetBytes: 1, ...(home === undefined ? {} : { home }) };
  }
  return { ...snapshot, current: current as unknown as DisplayWireSnapshot["current"] };
}
const ascii = (value: string) => value.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
type Kind = TsunamiForecastRow["k"];
const sea = (k: Kind, desc: string | null, at: string | null, cond: string | null = null, c = SHIZUOKA): TsunamiForecastRow =>
  ({ c, k, first: { raw: at == null ? null : T(at), cond: cond == null ? null : { text: cond, cut: false } }, h: desc == null ? null : { v: ascii(desc).replace(/[^0-9.]/g, "") || "NaN", desc, cut: false } satisfies DisplayValueText });
const forecast = (at: string, rows: readonly TsunamiForecastRow[], extra: Partial<TsunamiForecastWire> = {}): TsunamiForecastWire =>
  ({ eventId: at, operation: "normal", serial: 0, reportTime: T(at), comment: null, unread: false, marks: [], omittedUnkeyed: 0, unknownAreas: 0, dupAreas: 0, ref: { id: at, rev: "r" }, rows, unkeyed: [], ...extra });
function withSea(snapshot: DisplayWireSnapshot, forecasts: readonly TsunamiForecastWire[], lines: readonly (readonly [string, Kind])[] = []): DisplayWireSnapshot {
  const { tsunami } = snapshot.current;
  return { ...snapshot, current: { ...snapshot.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, forecasts, composites: [{ forecast: lines, observed: [] }] } } } };
}

// 地震 24時間の行（字は能登の実配信 2024-01-01 から）。at は今日の日
function withQuakes(snapshot: DisplayWireSnapshot, count: number, day = "2024-01-01"): DisplayWireSnapshot {
  const { earthquake } = snapshot.current, rows = Array.from({ length: count }, (_, i): EarthquakeRowWire => { const origin = `${day}T08:${String(59 - i).padStart(2, "0")}:00+09:00`;
    return { eventId: `q${i}`, operation: "normal", origin, reportTime: origin, hypo: { text: "石川県能登地方", cut: false }, mag: { v: "5.7", desc: "Ｍ５．７", cut: false }, depth: { v: "-10000", desc: null, cut: false }, depthBound: null, maxInt: 6, cancelled: false, overseas: false, maxLg: null,
      tsunami: null, strongest: [], omittedStrongest: 0, tsunamiCodes: [], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: "x", rev: null } }; });
  return { ...snapshot, current: { ...snapshot.current, earthquake: { ...earthquake, wire: { ...earthquake.wire, rows, heldRows: count, daily: earthquake.wire.daily.map((item) => (item.operation === "normal" ? { ...item, count } : item)) } } } };
}

// ---- カードを読む ----
const lineOf = (row: ShellRow): string => row.texts.flatMap((part) => (part.kind === "text" ? [part.text] : [part.texts.map((item) => item.text).join("/")])).join("|");
const rowsOf = (card: ShellCard): string[] => card.forms[0].head.map(lineOf).filter((line) => line !== "");
const heightOf = (card: ShellCard): number => card.forms[0].head.reduce((sum, { height }) => sum + height, 0);
const NOW = Date.parse(T("16:36"));
function cardsIn(snapshot: DisplayWireSnapshot, nowMs = NOW): Readonly<{ cards: readonly ShellCard[]; failed: number }> {
  const cards: ShellCard[] = []; let failed = 0;
  for (const make of homeCards(snapshot, nowMs)) try { cards.push(make()); } catch { failed++; }
  return { cards, failed };
}
function only(snapshot: DisplayWireSnapshot, nowMs = NOW): ShellCard { const { cards, failed } = cardsIn(snapshot, nowMs); expect([cards.length, failed]).toEqual([1, 0]); return cards[0]; }
const body = (snapshot: DisplayWireSnapshot, nowMs = NOW): string[] => rowsOf(only(snapshot, nowMs)).slice(2);
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const inputOf = (snapshot: DisplayWireSnapshot, nowMs: number, shell = IDLE, page = 0): ShellFrameInput => ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs, page: { left: page, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
const leftOf = (snapshot: DisplayWireSnapshot, nowMs = NOW, page = 0) => { const frame = screenFrame(inputOf(snapshot, nowMs, IDLE, page)); return { frame, cards: frame.cards.filter((card) => card.column === "left").sort((a, b) => a.rect.y - b.rect.y) }; };
const tall = (snapshot: DisplayWireSnapshot, nowMs = NOW) => leftOf(snapshot, nowMs).cards.map((card) => [card.id, card.rect.h]);

// 見本 15_18_01（気象の全国の報）を、製品の受信と射影へ通した値。day は、ほかの見本と同じ日に揃える時
async function numazu(day = "2019-10-12"): Promise<Readonly<{ snapshot: DisplayWireSnapshot; nowMs: number }>> {
  const { input } = await baseInput(), xml = fixture("15_18_01_250630_VPWS50").replaceAll("2019-10-12", day), decoded = material(xml, "VPWS50"), at = Date.parse(decoded.reportDateTimeRaw), place: ExecutionPlace = executionPlaces["U-W"];
  const owner = restoreOwner({ runId: "run", place, clock: { wallTimeMs: at, monotonicMs: 1 }, restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  const step = receiveOwner(owner, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: at + 1000, monotonicMs: 1 }, linkedUnitTable);
  const view = step.views.find((item) => item.unit === "U-W");
  if (view?.unit !== "U-W") throw new Error("no weather view");
  return { snapshot: projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views: { ...input, weatherCurrent: view }, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, null)).snapshot, nowMs: at + 60_000 };
}
const SIX = ["レベル4|土砂災害危険警報", "レベル3|大雨警報", "レベル3|高潮警報", "レベルなし|暴風警報", "レベルなし|波浪警報", "注意報|雷"];
const SIX_CODES = "03 05 07 08 14 49";

// P4-HAC-T02 受入条件（P4-HAC-AC01・AC02・AC05・AC06）
describe("P4-HAC-T02 the kinds of the chosen municipality", () => {
  it("shows Numazu of the sample telegram in six rows of 482.5px, and the same card from summaries", async () => {
    const { snapshot, nowMs } = await numazu(), full = withHome(snapshot), card = only(full, nowMs);
    expect(rowsOf(card)).toEqual(["静岡県 沼津市", "設定した地域|09:09 更新", ...SIX]);
    expect([heightOf(card), card.column, card.place, card.coveredName, card.opened, card.forms.length]).toEqual([482.5, "left", 0, "設定した地域", null, 1]);
    const kinds = [["05", "暴風警報"], ["07", "波浪警報"], ["14", "雷注意報"], ["08", "レベル３高潮警報"], ["03", "レベル３大雨警報"], ["49", "レベル４土砂災害危険警報"]] as const, time = "2025-06-30T09:09:00+09:00";
    expect(only(summarized(full, { weatherCurrent: { time, kinds } }), nowMs)).toEqual(card);
    expect(only(summarized(full, { weatherCurrent: { time, kinds }, landslide: { time: null, kinds: [] } }), nowMs)).toEqual(card);
    // 右の列の警報のカードにも、今のまま出る（AC01 (4)）
    expect(JSON.stringify(warningCards(full, nowMs).map((make) => make()))).toContain("沼津市");
  });

  it("takes the same landslide level as the right column, whichever domain is a summary", () => {
    const weather = (code: string): readonly Place[] => [[NUMAZU, `05 ${code}`]], name = (code: string) => [code, CODE_NAMES[code]] as const;
    // 全国の報が官署の報より新しい日（イ）、官署が新しい日（ロ）、同じ分の日
    for (const [held, national, office, at, shown, time] of [["39", "12:50", "49", "12:20", "レベル5|土砂災害特別警報", "12:50"], ["49", "12:30", "39", "12:40", "レベル5|土砂災害特別警報", "12:40"], ["49", "12:30", "09", "12:30", "レベル3|土砂災害警報", "12:30"]] as const) {
      const full = withHome(scene({ weather: weather(held), at: national, national, land: [[office, at]] })), card = only(full);
      expect(rowsOf(card).slice(1)).toEqual([`設定した地域|${time} 更新`, ...[shown, "レベルなし|暴風警報"]]);
      expect(JSON.stringify(warningCards(full, NOW).map((make) => make()))).toContain(`レベル${shown.slice(3, 4)}土砂災害`);
      const w = { time: T(national), kinds: [name("05"), name(held)] }, l = { time: T(at), kinds: [name(office)] };
      for (const homes of [{ weatherCurrent: w }, { landslide: l }, { weatherCurrent: w, landslide: l }]) expect(only(summarized(full, homes))).toEqual(card);
    }
    // 要約に土砂災害でない番号が届いても、気象の段を消さない
    expect(body(summarized(withHome(scene({ weather: weather("49"), at: "12:30" })), { landslide: { time: T("12:40"), kinds: [["99", null]] } }))).toEqual(["レベル4|土砂災害危険警報", "レベルなし|暴風警報"]);
    // 官署だけが段を持つ日も、気象だけが段を持つ日も同じ
    expect(body(withHome(scene({ land: [["29", "12:30"]] })))).toEqual(["注意報|土砂災害"]);
    expect(body(withHome(scene({ weather: [[NUMAZU, "29"]] })))).toEqual(["注意報|土砂災害"]);
  });

  it("lists the 18 advisories by number, puts kinds with a level first, and leaves out what belongs to no row", () => {
    const all = ["10", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "29"];
    expect(body(withHome(scene({ weather: [[NUMAZU, [...all].reverse().join(" ")]] })))[0].replaceAll("/", "")).toBe(`注意報|${all.map((code) => ascii(CODE_NAMES[code]).replace(/^レベル2/, "").replace(/注意報$/, "")).join("・")}`);
    expect(body(withHome(scene({ weather: [[NUMAZU, "14 05 43 35 33 03"]] })))).toEqual(["レベル5|大雨特別警報", "レベルなし|暴風特別警報", "レベル4|大雨危険警報", "レベル3|大雨警報", "レベルなし|暴風警報", "注意報|雷"]);
    // 折るのは「・」の後（AC02 (3)）
    const advisories = (codes: string) => { const card = only(withHome(scene({ weather: [[NUMAZU, codes]] }))); return [rowsOf(card)[2], card.forms[0].head[3].height]; };
    expect([advisories("14 15 16 29"), advisories("10 14 16 20 29")]).toEqual([["注意報|雷・強風・波浪・土砂災害", 53], ["注意報|大雨・雷・波浪・濃霧・/土砂災害", 83]]);
    // 名前の無い番号、どの表にも無い番号
    const nameless = scene({ weather: [[NUMAZU, "06 34 01"]] });
    expect(body(withHome(nameless))).toEqual(["レベルなし|種別不明"]);
    // 府県までの種別は、設定した市に出たと読まれるので出さない（P4-HAC-D-UPPER）
    const upper = structuredClone(scene({ weather: [["220000", "03"]] })); Reflect.set((upper.current.weatherCurrent as unknown as { wire: { items: { lists: object[] }[] } }).wire.items[0].lists[0], "sys", "prefecture");
    expect([warningCards(withHome(upper), NOW).length, cardsIn(withHome(upper))]).toEqual([1, { cards: [], failed: 0 }]);
    for (const other of [scene({ weather: [[NUMAZU, "34 01"]] }), scene({ weather: [[NUMAZU, "03"]], op: "training" }), scene({ weather: [["2220500", "03"]] }), scene({})]) expect(cardsIn(withHome(other))).toEqual({ cards: [], failed: 0 });
  });

  it("keeps every name of the tables whole, and cuts a longer one to one line here and on the small card (D-LONG-NAME, P4-WCD-AC04 (2))", () => {
    const names: Readonly<Record<string, string>> = { ...CODE_NAMES, "06": "大雪警報", "32": "暴風雪特別警報", "36": "大雪特別警報", "37": "波浪特別警報", "38": "レベル５高潮特別警報", "48": "レベル４高潮危険警報" };
    const warned = ["32", "33", "35", "36", "37", "38", "39", "43", "48", "49", "02", "03", "04", "05", "06", "07", "08", "09"], special = warned.slice(0, 7);
    const plain = (code: string) => ascii(names[code]).replace(/^レベル\d/, ""), smallOf = (snapshot: DisplayWireSnapshot) => warningCards(snapshot, NOW).map((make) => make()).find(({ id }) => id === "warning:small")!;
    const tags = (rows: readonly ShellRow[]) => rows.slice(1).flatMap(({ texts }) => texts.flatMap((part) => (part.kind === "group" ? part.texts : []))).filter(({ token }) => token?.startsWith("warn-tag")).map(({ text }) => text);
    for (const code of warned) expect(body(withHome(scene({ weather: [[NUMAZU, code]], names })))).toEqual([expect.stringMatching(new RegExp(`^レベル(\\d|なし)\\|${plain(code)}$`))]);
    const kinds = (own: readonly string[], made = names) => withHome(scene({ weather: [[NUMAZU, own.join(" ")]], names: made })), whole = ["33", "38", "39", "32", "35", "36", "37"].map((code) => ascii(names[code]).replace("特別警報", ""));
    const real = smallOf(kinds(special)); for (const own of [...real.forms, ...real.lastForms ?? []]) expect(tags(own.head)).toEqual(whole);
    // 80 字の名前（合成）。設定した地域のカードは実の名前の時と同じ高さ、小さいカードは箱で 1 行と府県で 1 行。全文は下の「特別警報」のカードに残る
    const long = Object.fromEntries(Object.entries(names).map(([code, name]) => [code, name.replace(/^(レベル．?[２-５])?/, `$1${"漢".repeat(80)}`)])), cut = kinds(special, long), small = smallOf(cut);
    expect(body(kinds(["33", "35"], long))).toEqual(["レベル5|漢漢…大雨特別警報", "レベルなし|漢漢…暴風特別警報"]);
    expect([...small.forms, ...small.lastForms!].map(({ head }) => head.slice(1).map(({ height }) => height))).toEqual([Array(7).fill(83), Array(7).fill(83), [308]]);
    expect(tags(small.lastForms![0].head).map((tag) => tag.replace(/漢+/, "漢"))).toEqual([...Array<string>(3).fill("レベル5漢…"), ...Array<string>(4).fill("漢…")]);
    expect(warningCards(cut, NOW).map((make) => make()).find(({ id }) => id === "warning:normal:special")!.forms[0].body.flatMap(({ texts }) => texts).map((part) => (part.kind === "group" ? part.texts.map(({ text }) => text).join("") : "")).join("").match(/漢/g)).toHaveLength(7 * 80);
    // 津波のカードを、時計（上の端 960px）まで押し下げない
    const { rect } = leftOf(withHome(withSea(cut, [forecast("16:22", [sea("warning", "３ｍ", "16:50")])]), homeOf({ tsunami: [SHIZUOKA] }))).cards.find(({ id }) => id === "tsunami:normal")!;
    expect(rect.y + rect.h).toBeLessThanOrEqual(960);
  });

  it("writes the names of the area table, and 時刻不明 when no shown report has a time", () => {
    const of = (home: Partial<Home>, city: string) => rowsOf(only(withHome(scene({ weather: [[city, "14"]] }), homeOf({ weather: city, city, ...home }))))[0];
    expect([of({ pref: "13" }, "1311700"), of({ pref: "09", city: "0920600" }, "0920601"), of({ pref: "42" }, "4220201")]).toEqual(["東京都 北区", "栃木県 日光市", "長崎県 佐世保市/（宇久地域を除く）"]);
    const lost = structuredClone(withHome(scene({ weather: [[NUMAZU, "14"]] }))); Reflect.set((lost.current.weatherCurrent as unknown as { wire: { items: object[] } }).wire.items[0], "time", null);
    expect(rowsOf(only(lost))[1]).toBe("設定した地域|時刻不明");
  });

  it("keeps what is not out apart from what is not known (AC05)", () => {
    const warned = scene({ weather: [[NUMAZU, "03"]] }), running = scene({ running: true });
    // (1) 未設定と、一覧に無い設定
    for (const snapshot of [warned, running]) for (const home of [undefined, "notFound"] as const) expect(homeCards({ ...withHome(snapshot), host: { ...withHome(snapshot).host!, home } }, NOW)).toEqual([]);
    // (2) 気象の区域だけが決まらない。津波の行だけのカードは、津波の報の時刻で、取り直しの印を付けない
    const nowhere = homeOf({ weather: null, tsunami: [SHIZUOKA] });
    expect(cardsIn(withHome(running, nowhere)).cards).toEqual([]);
    expect(rowsOf(only(withHome(withSea(running, [forecast("16:22", [sea("advisory", "１ｍ", "17:00")])]), nowhere)))).toEqual(["静岡県 沼津市", "設定した地域|16:22 更新", "津波注意報|静岡県|予想 1m", "区域で最も早い到達予想|17:00"]);
    // (3)(4) 取り直している間の 1 段。警報の無い日の画面と違い、済めば消える。確認が済まずに終わっても消える
    const low = only(withHome(running));
    expect([rowsOf(low), heightOf(low), low.token, low.coveredName, low.place]).toEqual([["設定した地域|再取得中"], 77.5, "tsunami-low", undefined, 0]);
    expect([tall(withHome(running))[0], tall(withHome(scene({}))), cardsIn(withHome(scene({ state: "partial" }))).cards]).toEqual([["home", 77.5], [], []]);
    expect(rowsOf(only(withHome(scene({ weather: [[NUMAZU, "03"]], running: true }))))).toEqual(["静岡県 沼津市", "設定した地域|再取得中", "レベル3|大雨警報"]);
    // (5) 読めない値と、欄の無い要約。残りのカードと、作れなかった印
    const broken = (key: "weatherCurrent" | "landslide" | "tsunami", wireValue: unknown) => { const value = structuredClone(withSea(scene({ weather: [[NUMAZU, "05"]], land: [["49", "16:25"]] }), [forecast("16:22", [sea("advisory", "１ｍ", "17:00")])])); Reflect.set(value.current[key], "wire", wireValue); return withHome(value, homeOf({ tsunami: [SHIZUOKA] })); };
    const SEA = ["津波注意報|静岡県|予想 1m", "区域で最も早い到達予想|17:00"], LAND = "レベル4|土砂災害危険警報", WIND = "レベルなし|暴風警報";
    const drawn = (snapshot: DisplayWireSnapshot) => { const { cards, failed } = cardsIn(snapshot); return [failed, ...cards.flatMap((card) => rowsOf(card).slice(2))]; };
    expect([drawn(broken("weatherCurrent", { items: [{}] })), drawn(broken("landslide", { items: [{}] })), drawn(broken("tsunami", {}))]).toEqual([[1, ...SEA, LAND], [1, ...SEA, WIND], [1, LAND, WIND]]);
    expect(drawn(broken("tsunami", { forecasts: [forecast("16:22", [{ ...sea("advisory", "１ｍ", "17:00"), k: "?" as Kind }])], composites: [], observations: [] }))).toEqual([1, LAND, WIND]);
    expect(drawn(summarized(withHome(scene({ land: [["49", "16:25"]] })), { weatherCurrent: undefined }))).toEqual([1, LAND]);
    expect(screenFrame(inputOf(broken("landslide", { items: [{}] }), NOW)).status.map(lineOf).join()).toContain("表示できない情報があります（設定した地域");
  });
});

// P4-HAC-T03 受入条件（P4-HAC-AC03）
describe("P4-HAC-T03 the tsunami rows", () => {
  const LEAD = "区域で最も早い到達予想";
  const seen = (forecasts: readonly TsunamiForecastWire[], lines: readonly (readonly [string, Kind])[] = [], { now = "16:36", zones = [SHIZUOKA] }: Readonly<{ now?: string; zones?: readonly string[] }> = {}) => {
    const { cards, failed } = cardsIn(withHome(withSea(scene({}), forecasts, lines), homeOf({ tsunami: zones })), Date.parse(T(now)));
    expect(failed).toBe(0);
    return cards.flatMap((card) => rowsOf(card).slice(2));
  };
  const one = (...rows: Parameters<typeof sea>) => seen([forecast("16:22", [sea(...rows)])]);

  it("writes the class, the zone, the height and the earliest arrival of one report", () => {
    expect(one("warning", "３ｍ", "16:50")).toEqual(["津波警報|静岡県|予想 3m", `${LEAD}|16:50`]);
    expect(one("warning", "３ｍ", null, "ただちに津波来襲と予測")).toEqual(["津波警報|静岡県|予想 3m", LEAD, "ただちに津波来襲と予測"]);
    expect(one("warning", "３ｍ", "16:50", "津波到達中と推測")).toEqual(["津波警報|静岡県|予想 3m", `${LEAD}|16:50`, "津波到達中と推測"]);
    expect(one("unknown", null, null)).toEqual(["津波 区分不明|静岡県"]);
    expect([one("majorWarning", "巨大", null)[0], one("majorWarning", "１０ｍ超", null)[0]]).toEqual(["大津波警報|静岡県|予想 巨大", "大津波警報|静岡県|予想 10m超"]);
    for (const kind of ["forecast", "released", "none"] as const) expect(one(kind, "０．２ｍ未満", null)).toEqual([]);
    // 津波情報で替わった到達の字（値は P4-TSW-AC04 が替えた物が届く）。更新時刻は予報の発表のまま
    expect(one("warning", "３ｍ", null, "第１波の到達を確認")).toEqual(["津波警報|静岡県|予想 3m", LEAD, "第1波の到達を確認"]);
    // 実配信 2024-01-01 16:22 の石川県輪島市: 3 行で 147px
    const wajima = only(withHome(withSea(scene({}), [forecast("16:22", [sea("majorWarning", "５ｍ", null, "津波到達中と推測", "360")])]), homeOf({ pref: "17", city: "1720400", weather: "1720400", tsunami: ["360"] })));
    expect(rowsOf(wajima)).toEqual(["石川県 輪島市", "設定した地域|16:22 更新", "大津波警報|石川県能登|予想 5m", LEAD, "津波到達中と推測"]);
    expect(heightOf(wajima)).toBe(149.5 + 147);
  });

  it("puts a height that does not fit on the next line, and shows each zone of a municipality with two", () => {
    expect(seen([forecast("16:22", [sea("advisory", "１ｍ", "17:00", null, "310"), sea("warning", "３ｍ", "16:55", null, "312")])], [], { zones: ["310", "312"] })).toEqual(["津波注意報|千葉県九十九里・外房", "予想 1m", `${LEAD}|17:00`, "津波警報|東京湾内湾|予想 3m", `${LEAD}|16:55`]);
    expect(seen([forecast("16:22", [sea("warning", "３ｍ", "16:50")])], [], { zones: [] })).toEqual([]);
  });

  it("keeps two tsunamis of one zone apart, and puts first a class that no delivered report has", () => {
    const older = forecast("16:22", [sea("majorWarning", "１０ｍ", "17:00")]), newer = forecast("16:35", [sea("majorWarning", "５ｍ", "16:40")]);
    for (const order of [[older, newer], [newer, older]]) expect(seen(order)).toEqual(["大津波警報|静岡県|予想 5m", `${LEAD}|16:40`, "大津波警報|別の津波|予想 10m", `${LEAD}|17:00`]);
    // 同じ分の報は秒で比べ、秒も同じなら届いた順
    const second = (eventId: string, at: string, desc: string) => forecast("16:22", [sea("warning", desc, "17:00")], { eventId, reportTime: `2024-01-01T16:22:${at}+09:00` });
    const heights = (...reports: readonly TsunamiForecastWire[]) => seen(reports).filter((line) => line.startsWith("津波警報")).map((line) => line.split("|")[2]);
    expect([heights(second("A", "10", "３ｍ"), second("B", "50", "２ｍ")), heights(second("A", "50", "３ｍ"), second("B", "10", "２ｍ")), heights(second("A", "10", "３ｍ"), second("B", "10", "２ｍ")), heights(second("B", "10", "２ｍ"), second("A", "10", "３ｍ"))])
      .toEqual([["予想 2m", "予想 3m"], ["予想 3m", "予想 2m"], ["予想 3m", "予想 2m"], ["予想 2m", "予想 3m"]]);
    const light = forecast("16:35", [sea("advisory", "１ｍ", "16:40")]);
    expect(seen([light, older])).toEqual(["大津波警報|静岡県|予想 10m", `${LEAD}|17:00`, "津波注意報|別の津波|予想 1m", `${LEAD}|16:40`]);
    expect(seen([light], [[SHIZUOKA, "majorWarning"]])).toEqual(["大津波警報|静岡県", "津波注意報|別の津波|予想 1m", `${LEAD}|16:40`]);
    expect(seen([light], [[SHIZUOKA, "advisory"]])).toEqual(["津波注意報|静岡県|予想 1m", `${LEAD}|16:40`]);
  });

  it("dates an arrival by the clock of the screen, without a new report", () => {
    const same = withHome(withSea(scene({}), [forecast("23:50", [sea("warning", "３ｍ", "23:55")])]), homeOf({ tsunami: [SHIZUOKA] }));
    expect(["23:59", "02T00:00"].map((now) => body(same, Date.parse(T(now))).slice(1))).toEqual([[`${LEAD}|23:55`], [LEAD, "1日 23:55"]]);
  });
});

// P4-HAC-T04 受入条件（P4-HAC-AC04・AC07・AC08）: 画面の列まで通す
describe("P4-HAC-T04 the height in the left column", () => {
  const coast = homeOf({ tsunami: [SHIZUOKA] });
  // 区域の多い通常の予報。高さごとに 2 行ずつの組なら、津波のカードは下の限りの 402.5px に割れ、全部同じ高さの字なら 398.5px に割れる
  const many = (own: TsunamiForecastRow, extra: Partial<TsunamiForecastWire> = {}, heights = ["９ｍ", "８ｍ", "７ｍ", "６ｍ"]) =>
    forecast("16:22", [own, ...[["210", "220"], ["250", "300"], ["311", "312"], ["320", "330"]].flatMap((pair, i) => pair.map((c) => sea("warning", heights[i], "17:10", null, c)))], extra);
  const ONE = many(sea("warning", "３ｍ", "16:50")), HIT = many(sea("warning", "３ｍ", null, "津波到達中と推測"));
  const shown = (snapshot: DisplayWireSnapshot) => leftOf(snapshot).cards.find((card) => card.id === "home")!.rows.map(lineOf).filter((line) => line !== "").slice(2);

  it("merges only the warnings at 100%, and nothing at 80% (two sample telegrams on one day)", async () => {
    const { snapshot } = await numazu("2011-03-11"), file = "32-39_11_11_250206_VTSE41", at = Date.parse(/<ReportDateTime>([^<]+)/.exec(fixture(file))![1]) + 1000, step = receive(emptyTsunami(), decodeFixture(file, "VTSE41"), clock(at));
    const both = withQuakes({ ...snapshot, current: { ...snapshot.current, tsunami: projected(await wire({ tsunami: step.state }, step.displayChanges, null)).snapshot.current.tsunami } }, 3, "2011-03-11");
    const SEA = ["津波注意報|静岡県|予想 1m", "区域で最も早い到達予想|15:30"];
    const wide = withHome(both, coast, 80), full = withHome(both, coast, 100);
    expect(leftOf(wide, at).cards[0].rows.map(lineOf).filter((line) => line !== "").slice(2)).toEqual([...SEA, ...SIX]);
    expect(tall(wide, at)[0]).toEqual(["home", 584]);
    expect([wide, full].map((value) => rowsOf(only(value, at))[1])).toEqual(["設定した地域|15:12 更新", "設定した地域|15:12 更新"]);
    expect(leftOf(full, at).cards[0].rows.map(lineOf).filter((line) => line !== "").slice(2)).toEqual([...SEA, "レベル4|土砂災害危険警報", "レベル3|大雨・高潮警報", "レベルなし|暴風・波浪警報", "注意報|雷"]);
    // 地震 24時間が在っても、そのために更に縮めない（AC04 (3)）
    expect(tall(full, at)).toEqual([["home", 472], ["tsunami:normal", 402.5]]);
  });

  it("does not shrink on a day without a tsunami card, with one advisory zone, or with a drill", () => {
    const base = scene({ weather: [[NUMAZU, `${SIX_CODES} 15 16 20`]] }), FULL = [...SIX.slice(0, 5), "注意報|雷・強風・波浪・濃霧"];
    for (const snapshot of [base, withSea(base, [forecast("16:22", [sea("advisory", "１ｍ", "17:00", null, "210")])]), withSea(base, [many(sea("warning", "３ｍ", "16:50"), { operation: "training" })])]) expect(shown(withHome(snapshot, coast))).toEqual(FULL);
  });

  it("shrinks in order: the count of folded advisories, the merged warnings, the arrival, and then nothing more", () => {
    const at = (codes: string, forecasts = [ONE], zones = [SHIZUOKA]) => shown(withHome(withSea(scene({ weather: [[NUMAZU, codes]] }), forecasts), homeOf({ tsunami: zones }))), SEA = ["津波警報|静岡県|予想 3m", "区域で最も早い到達予想|16:50"];
    // 903 − 402.5 − 17 = 483.5px まで
    expect(at("05 07 10 14 15 16 20 29", [HIT])).toEqual(["津波警報|静岡県|予想 3m", "区域で最も早い到達予想", "津波到達中と推測", "レベルなし|暴風警報", "レベルなし|波浪警報", "注意報|6 種"]);
    expect(at("05 07 08 14 49")).toEqual([...SEA, "レベル4|土砂災害危険警報", "レベル3|高潮警報", "レベルなし|暴風・波浪警報", "注意報|雷"]);
    expect(at(SIX_CODES, [HIT])).toEqual([SEA[0], "レベル4|土砂災害危険警報", "レベル3|大雨・高潮警報", "レベルなし|暴風・波浪警報", "注意報|雷"]);
    // 特別警報も同じ段でまとめ、名前は 1 つも落とさない。到達予想を外すより先（AC04 (2)(ロ)(ハ)）
const special = scene({ weather: [[NUMAZU, "32 35 36 39 14"]], names: { ...CODE_NAMES, "32": "暴風雪特別警報", "36": "大雪特別警報" } });
    expect(shown(withHome(withSea(special, [ONE]), coast))).toEqual([...SEA, "レベル5|土砂災害特別警報", "レベルなし|暴風雪・暴風・/大雪特別警報", "注意報|雷"]);
    // まとめた行の最後に区分の字が無ければ、区分の字の在る最後の名前にだけ残す（AC04 (2)(ロ)）
    expect(at("05 06 08 14 49").at(-2)).toBe("レベルなし|暴風警報・種別不明");
    expect(at("02 05 06 08 14 49").at(-2)).toBe("レベルなし|暴風雪・暴風警報・/種別不明");
    // まとめた行が 2 つ折れる日（作者の答え 2027-01-02「A 今のまま 2 行に分ける」）は、津波のカードを残りの高さで割る（P4-CHT-D-FLOOR）
    expect(tall(withHome(withSea(scene({ weather: [[NUMAZU, "33 35 03 08 09 02 04 05 14"]] }), [HIT]), coast))).toEqual([["home", 566], ["tsunami:normal", 297.5]]);
    const over = withHome(withSea(scene({ weather: [[NUMAZU, SIX_CODES]] }), [HIT, forecast("16:30", [sea("warning", "５ｍ", "16:55")]), forecast("16:31", [sea("warning", "４ｍ", "16:56")])]), coast);
    expect(shown(over)).toEqual(["津波警報|静岡県|予想 4m", "津波警報|別の津波|予想 5m", "津波警報|別の津波|予想 3m", "レベル4|土砂災害危険警報", "レベル3|大雨・高潮警報", "レベルなし|暴風・波浪警報", "注意報|雷"]);
    expect(screenFrame(inputOf(over, NOW)).diagnostics).toEqual([]);
  });

  // 津波のカードの全部のページの行を、時計の箱と画面の下に掛かる行と、読める行に分ける
  const readSea = (input: ShellFrameInput) => {
    const first = screenFrame(input), clock = first.clock.rect, ID = "tsunami:normal", pages = first.innerPageCount[ID] ?? 0, seen: string[] = [], hidden: string[] = [], sheets: string[][] = [];
    for (let page = 0; page < pages; page++) {
      const { rect, rows } = screenFrame({ ...input, innerPage: { [ID]: page } }).cards.find(({ id }) => id === ID)!;
      sheets.push(rows.map(lineOf).filter((line) => line !== "").slice(1));
      let y = rect.y;
      for (const row of rows) { const line = lineOf(row), bottom = y + row.height; if (line !== "") (bottom > clock.y && y < clock.y + clock.h || bottom > 1080 ? hidden : seen).push(line); y = bottom; }
    }
    return { pages, hidden, seen, sheets };
  };

  // 契約境界 P4-CHT-D-FLOOR（レビューで見つかった函館市の組）: 下の限りの 402.5px のままだと、自分の予報区の到達の字が時計の裏（960〜1040px）に入る
  it("keeps every line of the tsunami card off the clock under a tall card (Hakodate)", () => {
    const REACHED = "津波到達中と推測", names = { ...CODE_NAMES, "32": "暴風雪特別警報", "36": "大雪特別警報" }, heights = [["210", "３ｍ"], ["220", "３ｍ"], ["102", "２ｍ"], ["100", "１．５ｍ"], ["101", "１．５ｍ"], ["201", "１．４ｍ"], ["250", "１．３ｍ"], ["300", "１．２ｍ"], ["311", "１．２ｍ"]];
    const input = inputOf(withHome(withSea(scene({ weather: [["0120200", "32 33 35 36 49 04 14"]], names }), [forecast("16:22", heights.map(([code, height]) => sea("warning", height, null, REACHED, code)))]), homeOf({ pref: "01", city: "0120200", weather: "0120200", tsunami: ["102"] })), NOW);
    const { hidden, seen } = readSea(input);
    expect([hidden, seen.filter((line) => line === `2m|北海道太平洋沿岸西部/${REACHED}`).length]).toEqual([[], 1]);
  });

  // 横須賀市（予報区 2 つ）と津波警報 9m・8 区域。top は海岸の観測のいちばん高い高さ
  const yokosuka = (codes: string, top?: string, unread = false) => {
    const names = { ...CODE_NAMES, "06": "大雪警報", "37": "波浪特別警報", "48": "レベル４高潮危険警報" };
    const rows = [sea("warning", "３ｍ", null, "津波到達中と推測", "312"), sea("warning", "３ｍ", null, "津波到達中と推測", "330"), ...([["210", "９ｍ"], ["220", "９ｍ"], ["250", "８ｍ"], ["300", "８ｍ"], ["311", "７ｍ"], ["320", "６ｍ"]] as const).map(([code, height]) => sea("warning", height, "17:10", null, code))];
    const snapshot = withSea(scene({ weather: [["1420100", codes]], names }), [forecast("16:22", rows)]), { tsunami } = snapshot.current;
    const observations: TsunamiObservationWire[] = top == null ? [] : [{ eventId: "16:22", operation: "normal", family: "VTSE51", reportTime: T("16:30"), stations: 1, unread, marks: [], unknownAreas: 0, ref: { id: "o", rev: "r" }, estimations: [],
      top: { name: { text: "輪島港", cut: false }, h: { v: ascii(top).replace(/[^0-9.]/g, ""), desc: top, cut: false }, hCond: null, cond: null, at: T("16:21") } }];
    return readSea(inputOf(withHome({ ...snapshot, current: { ...snapshot.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, observations } } } }, homeOf({ pref: "14", city: "1420100", weather: "1420100", tsunami: ["312", "330"] })), NOW));
  };
  const SHORT = "03 06 37 48 49 14", OWN = "3m|東京湾内湾/津波到達中と推測/相模湾・三浦半島/津波到達中と推測", FIXED = "予想|9m|岩手県／宮城県";

  // 受入条件 P4-TCD-AC02 (8)（作者の答え 2027-01-02「B 足りない日だけ外す」）: 予報区 2 つの市で、2 段を残すと、自分の予報区の到達の字が時計の裏に入る
  it("takes the two fixed rows off only on a day without room for them (Yokosuka)", () => {
    const short = yokosuka(SHORT), roomy = yokosuka("14");
    expect([short.hidden, short.seen.filter((line) => line === OWN).length, short.seen.includes(FIXED)]).toEqual([[], 1, false]);
    expect(roomy.seen.filter((line) => line === FIXED).length).toBe(roomy.pages);
  });

  // 受入条件 P4-TCD-AC02 (8)（作者の答え 2027-01-02「E まとめを 1 ページ目に」）
  it("shows the two rows on the first page only, then the forecast areas, once a coast height has arrived (Yokosuka)", () => {
    const { hidden, seen, sheets } = yokosuka(SHORT, "３．２ｍ");
    expect([sheets[0], sheets[1], sheets.at(-1)]).toEqual([[FIXED, "観測|3.2m|輪島港"], ["津波警報 8 区域|到達", "9m|岩手県/17:10/宮城県/17:10", "8m|福島県/17:10"], ["海岸の観測|16:30 発表", "3.2m|輪島港/最大 16:21"]]);
    expect([hidden, seen.filter((line) => line === OWN).length, seen.filter((line) => line === FIXED).length]).toEqual([[], 1, 1]);
  });

  // 実不具合（レビュー ⑨）P4-TCD-AC02 (8): 未確認の観測の高さだけが先に出て、確かな値に読めた
  it("tells on the first page that the coast height is unverified (Yokosuka)", () => {
    const { hidden, sheets } = yokosuka(SHORT, "３．２ｍ", true);
    expect([hidden, sheets[0], sheets.at(-1)?.[0]]).toEqual([[], [FIXED, "観測|3.2m|輪島港　情報が未確認"], "海岸の観測|情報が未確認"]);
    expect(yokosuka("14", "３．２ｍ", true).sheets[0].slice(0, 2)).toEqual([FIXED, "観測|3.2m|輪島港"]);
    // 高さが長く、同じ行に入らない時（合成だけ）は、高さより先
    expect(yokosuka(SHORT, "３．２２２２２２２２２ｍ以上", true).sheets[0].slice(0, 3)).toEqual([FIXED, "観測|情報が未確認", "3.222222222m以上"]);
  });

  // 受入条件 P4-TCD-AC04 (3): 箱の下の段の「以上」だけが時計の裏に入ると、確かな値に読める
  it("keeps the two characters of an open height on the line of its number on a day without room (Yokosuka)", () => {
    expect(yokosuka(SHORT, "１．２ｍ以上").sheets.at(-1)).toEqual(["海岸の観測|16:30 発表", "輪島港　1.2m以上", "最大 16:21"]);
    expect(yokosuka("14", "１．２ｍ以上").sheets[0]).toContain("1.2m/以上|輪島港/最大 16:21");
  });

  it("counts the tsunami card by the height it is divided into, not by the limit", () => {
    // 見出しが 2 行で、147px の津波の行・警報 1 種・2 行の注意報: 485.5px。402.5px を引くと入らず、398.5px なら入る。残りは 400.5px なので、予想の段は外れる（P4-TCD-D-FIXED）
    const sasebo = (heights?: string[]) => withHome(withSea(scene({ weather: [["4220201", "05 10 14 16 20 29"]] }), [many(sea("warning", "３ｍ", null, "津波到達中と推測"), {}, heights)]), homeOf({ pref: "42", city: "4220201", weather: "4220201", tsunami: [SHIZUOKA] }));
    expect([tall(sasebo(["３ｍ", "３ｍ", "３ｍ", "３ｍ"])), shown(sasebo()).at(-1)]).toEqual([[["home", 485.5], ["tsunami:normal", 376.5]], "注意報|5 種"]);
  });

  it("stays at the same place on every page of the left column, and the tsunami card grows only in the rest", () => {
    const snapshot = withHome(withSea(scene({ weather: [[NUMAZU, "14"]] }), [ONE]), coast), { cards } = leftOf(snapshot);
    expect(cards.map((card) => [card.id, card.rect.y])).toEqual([["home", 40], ["tsunami:normal", 40 + cards[0].rect.h + 17]]);
    expect(cards[0].rect.h + 17 + cards[1].rect.h).toBeLessThanOrEqual(903);
    // 地震 24時間が 2 ページ以上に割れる日。縮めない形（100%）と、到達予想まで外した形（80%、津波 3 つの合成）
    const calm = forecast("16:22", [sea("warning", "３ｍ", "16:50")]), worst = [HIT, ...["16:30", "16:31"].map((at) => forecast(at, [sea("warning", "５ｍ", null, "津波到達中と推測")]))];
    for (const [codes, reports, scale, arrivals] of [["14", [calm], 100, 1], [SIX_CODES, worst, 80, 0]] as const) {
      const long = withHome(withSea(withQuakes(scene({ weather: [[NUMAZU, codes]] }), 20), reports), coast, scale), { frame, cards: [first] } = leftOf(long);
      expect([frame.pageCount.left >= 2, shown(long).filter((line) => line.startsWith("区域で")).length]).toEqual([true, arrivals]);
      for (let page = 0; page < frame.pageCount.left; page++) expect(leftOf(long, NOW, page).cards[0]).toMatchObject({ id: "home", rect: first.rect });
    }
    // 同じ値の描き直しでは作り直さない（P4-CHT-AC06 (3)）
    expect(homeCards(snapshot, NOW, undefined, () => 903)).toBe(homeCards(snapshot, NOW + 60_000, undefined, () => 903));
  });

  it("comes forward over the fourth and fifth earthquake warnings, and steps back when one of them becomes a warning", () => {
    let fourth: ShellCard["report"] = "forecast";
    const five = (): ShellCard[] => ["A", "B", "C", "D", "E"].map((id, slot) => shellCard(id, slot < 3 ? "right" : "left", { slot, report: id === "D" ? fourth : "forecast", forms: [form(322, [])] }));
    registry.list = [{ source: () => five().map((card) => () => card), max: 6, title: "緊急地震速報" }, ...registry.product.slice(1)];
    const snapshot = withHome(scene({ weather: [[NUMAZU, SIX_CODES]] }));
    let shell = receiveShell(inputOf(snapshot, NOW));
    const draw = () => screenFrame(inputOf(snapshot, NOW, shell)), layers = () => draw().cards.filter((card) => ["home", "D", "E"].includes(card.id)).map((card) => [card.id, card.layer]).sort();
    expect(layers()).toEqual([["D", "top"], ["E", "top"], ["home", "middle"]]);
    shell = reduceShell(shell, { kind: "press", frame: draw(), x: 600, y: 100 });
    expect([shell.raised, layers()]).toEqual([["home"], [["D", "middle"], ["E", "middle"], ["home", "top"]]]);
    shell = receiveShell(inputOf(snapshot, NOW, shell)); expect(shell.raised).toEqual(["home"]);
    fourth = "warning"; shell = receiveShell(inputOf(snapshot, NOW, shell));
    expect([shell.raised, layers()]).toEqual([[], [["D", "top"], ["E", "top"], ["home", "middle"]]]);
  });
});
