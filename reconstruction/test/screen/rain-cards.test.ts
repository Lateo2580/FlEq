import { beforeAll, describe, expect, it } from "vitest";

import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { ShellCard, ShellClientState, ShellFrame, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { rainArrivals, warningArrivals } from "../../src/display/screen/arrivals";
import { CARD_SOURCES } from "../../src/display/screen/cards";
import { arrangeFrame, screenFrame } from "../../src/display/screen/frame";
import { columnBox, paginateColumn } from "../../src/display/screen/layout";
import { arrivePages, jumps, nextPages, pressPages, returned, settlePages, unseenWarnings, type PagePress, type PageState } from "../../src/display/screen/pages";
import { rainCards } from "../../src/display/screen/rain-cards";
import { riverCards } from "../../src/display/screen/river-cards";
import { addsWarning, warningCards } from "../../src/display/screen/warning-cards";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { baseInput, eewStep, emptyEew, fixture, material, projected, quietLosses, wire } from "../display-wire/display-wire-fixture";
import { card, form, row } from "./screen-fixture";

const START = Date.parse("2026-01-01T00:00:00+09:00"), place = placeOfHeadType("VPBS50");
// ---- 電文を受信の順に、製品の気象防災速報の分野と射影へ通す ----
async function play(...files: readonly string[]): Promise<DisplayWireSnapshot> {
  const { input } = await baseInput();
  let owner = restoreOwner({ runId: "run", place, clock: { wallTimeMs: START, monotonicMs: 1 }, restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  let views = { ...input }, last: ReturnType<typeof projected> | null = null;
  for (const [i, file] of files.entries()) {
    const decoded = material(fixture(file), "VPBS50"), step = receiveOwner(owner, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: Date.parse(decoded.reportDateTimeRaw) + 1000, monotonicMs: i + 2 }, linkedUnitTable);
    owner = step.state;
    for (const view of step.views) if (view.unit === "U-B") views = { ...views, briefing: view };
    last = projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, last?.state ?? null));
  }
  if (last == null) throw new Error("no report");
  return last.snapshot;
}

// ---- 手製の画面への値。字は実配信（VPOA50）の見出しの文の写し ----
type Report = Readonly<{ pref: string; at: string; text: string; op?: Operation; id?: string; broken?: true }>;
const S = (at: string, text: string): Report => ({ pref: "22", at: `2025-09-05T${at}:00+09:00`, text }), K = (pref: string, at: string, text: string): Report => ({ pref, at: `2025-08-10T${at}:00+09:00`, text });
const SHIZUOKA = [
  S("13:05", "１３時静岡県で記録的短時間大雨\n菊川牧之原で１１４ミリ"), S("13:09", "１３時静岡県で記録的短時間大雨\n掛川市付近で約１２０ミリ\n牧之原市付近で約１２０ミリ\n掛川市粟ヶ岳で１１２ミリ\n島田市付近で約１１０ミリ"),
  S("13:18", "１３時１０分静岡県で記録的短時間大雨\n吉田町付近で約１１０ミリ"), S("13:28", "１３時２０分静岡県で記録的短時間大雨\n島田市付近で１２０ミリ以上\n焼津市付近で約１１０ミリ\n藤枝市付近で約１１０ミリ"),
  S("13:46", "１３時３０分静岡県で記録的短時間大雨\n牧之原市付近で１２０ミリ以上"),
];
const KUMAMOTO = [
  K("41", "20:50", "２０時３０分佐賀県で記録的短時間大雨\n武雄市付近で約１１０ミリ"), K("43", "22:00", "２１時５０分熊本県で記録的短時間大雨\n玉名市付近で約１１０ミリ\n菊池市付近で約１１０ミリ"),
  K("43", "22:11", "２２時熊本県で記録的短時間大雨\n熊本市北区付近で約１１０ミリ\n山鹿市付近で約１１０ミリ\n合志市付近で約１１０ミリ\n玉東町付近で約１１０ミリ"),
  K("43", "22:20", "２２時１０分熊本県で記録的短時間大雨\n大津町付近で約１１０ミリ\n２２時熊本県で記録的短時間大雨\n菊池市付近で１２０ミリ以上\n長洲町付近で約１１０ミリ\n和水町付近で約１１０ミリ"),
];
// 合成。22:11 の熊本県の 1 行だけを書き換えた、読めない報
const UNREAD = K("43", "22:11", "２２時熊本県で記録的短時間大雨\n菊池市付近で１２０ミリ以上\n長洲町から和水町にかけて約１１０ミリ");

type Summary = Readonly<{ count: unknown; at?: string | null }>;
type Scene = Readonly<{ rain?: readonly Report[] | Summary | "broken"; running?: boolean; connection?: "connected" | "reconnecting" | "stopped"; prefs?: number; kinds?: string; weather?: "summary" | "broken" }>;
let empty: DisplayWireSnapshot, eew: DisplayWireSnapshot["current"]["eew"];
beforeAll(async () => {
  empty = await play("phase6b_VPBS50_KJPTC202608221709_202608221709");
  const { state, displayChanges } = eewStep(emptyEew(), fixture("77_01_26_240613_VXSE45"), "VXSE45");
  ({ eew } = projected(await wire({ eew: state }, displayChanges, null)).snapshot.current);
});
// prefs は、kinds（警報の種別の番号）を 1 つの市町村に持つ都道府県の数
function scene({ rain = [], running = false, connection = "connected", prefs = 0, kinds = "05", weather }: Scene): DisplayWireSnapshot {
  const { briefing, weatherCurrent, landslide, flood } = empty.current, summary = typeof rain === "object" && "count" in rain ? rain : null, reports = Array.isArray(rain) ? rain as readonly Report[] : [];
  const items = reports.map(({ pref, at, text, op = "normal", id, broken }, i) => ({ id: id ?? `${op}-${pref}-${at}-${i}`, k: "briefing.current", op, time: broken ? null : at, facts: [["headType", "VPOA50"]], lists: [{ role: "areas", facts: [], rows: [[`${pref}0000`, null]] }], texts: [["headline", text]] }));
  const [normal, ...drills] = briefing.items, own = { ...normal, activeCount: summary?.count ?? reports.length, updatedAt: summary?.at == null ? null : Date.parse(summary.at), confirmation: { state: running ? "partial" : "confirmed", confirmedAt: null } };
  const areas = Array.from({ length: prefs }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => ({ id: `w${pref}`, k: "weatherCurrent.area", op: "normal", time: "2025-09-05T13:00:00+09:00", facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", cols: ["kinds"], facts: [], rows: [[`${pref}99900`, null, kinds]], omitted: 0 }] }));
  const full = (list: unknown) => ({ delivery: "full", wire: { items: list, facts: [] } }), short = { delivery: "summary", reason: "snapshotBudget", originalBytes: 2, budgetBytes: 1 };
  return { ...empty, connection: { ...empty.connection, state: connection }, recovery: { ...empty.recovery, progress: [{ unit: briefing.unit, state: running ? "running" : "recovered" }] }, current: { ...empty.current,
    briefing: { unit: briefing.unit, contentRevision: "1", items: [own, ...drills], ...(summary != null ? short : full(rain === "broken" ? "字" : items)) },
    weatherCurrent: { ...weatherCurrent, ...(weather === "summary" ? { ...short, items: [{ ...weatherCurrent.items[0], highestSeverity: "warning" }, ...drills] } : full(weather === "broken" ? "字" : areas)) }, landslide: { ...landslide, ...full([]) }, flood: { ...flood, ...full([]) } } } as unknown as DisplayWireSnapshot;
}

// ---- カードを読む ----
const cardsOf = (snapshot: DisplayWireSnapshot): ShellCard[] => rainCards(snapshot, 0).map((make) => make());
// 描く字の 1 行ずつ。欄の間は「|」
const linesOf = (target: ShellRow): string[] => target.texts.map((part) => (part.kind === "text" ? part.text : part.texts.map((item) => item.text).join("|")));
const readOf = ({ forms: [{ head, body }] }: ShellCard): string[] => [...head, ...body].flatMap(linesOf);
const heightOf = ({ forms: [{ head, body }] }: ShellCard): number => [...head, ...body].reduce((sum, { height }) => sum + height, 0);
const only = (input: Scene): ShellCard => { const cards = cardsOf(scene(input)); expect(cards).toHaveLength(1); return cards[0]; };
const shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: true, eew: [], report: [], base: [] };
const inputOf = (snapshot: DisplayWireSnapshot) => ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: Date.parse("2025-09-05T13:48:00+09:00"), page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
const faults = (frame: ShellFrame): string[] => frame.status.flatMap(linesOf).filter((line) => line.startsWith("表示できない"));

const SHIZUOKA_ROWS = ["120ミリ以上|牧之原市付近|13:30", "120ミリ以上|島田市付近|13:20", "約110ミリ|焼津市付近|13:20", "約110ミリ|藤枝市付近|13:20", "約110ミリ|吉田町付近|13:10", "約120ミリ|掛川市付近|13:00", "約120ミリ|牧之原市付近|13:00", "112ミリ|掛川市粟ヶ岳|13:00", "約110ミリ|島田市付近|13:00", "114ミリ|菊川牧之原|13:00"];

// P4-HRC-T02 契約境界（P4-HRC-AC01〜AC04・AC06・AC08）
describe("P4-HRC-T02 the heavy rain card", () => {
  it("puts the five reports of Shizuoka on one card, and the two prefectures of 2025-08-10 in the order of the newest report", () => {
    const shizuoka = only({ rain: SHIZUOKA }), kumamoto = only({ rain: KUMAMOTO });
    expect([shizuoka.coveredName, heightOf(shizuoka), ...readOf(shizuoka)]).toEqual(["記録的短時間大雨", 533.5, "記録的短時間大雨", "13:46", "静岡県", ...SHIZUOKA_ROWS]);
    expect([heightOf(kumamoto), ...readOf(kumamoto)]).toEqual([677, "記録的短時間大雨", "22:20", "熊本県", "約110ミリ|大津町付近|22:10", "120ミリ以上|菊池市付近|22:00", "約110ミリ|長洲町付近|22:00", "約110ミリ|和水町付近|22:00",
      "約110ミリ|熊本市北区付|22:00", "|近|", "約110ミリ|山鹿市付近|22:00", "約110ミリ|合志市付近|22:00", "約110ミリ|玉東町付近|22:00", "約110ミリ|玉名市付近|21:50", "約110ミリ|菊池市付近|21:50", "佐賀県", "約110ミリ|武雄市付近|20:30"]);
    const tokens = shizuoka.forms[0].body[0].texts.flatMap((part) => (part.kind === "group" ? [part.token, ...part.texts.map(({ token }) => token)] : [part.token]));
    expect(tokens).toEqual(["warn-pref", "rain-first", "rain-amount", "rain-place", "rain-time"]);
    expect(cardsOf(scene({}))).toEqual([]);
  });

  it("keeps both amounts of Itabashi, the newer report first, from the real telegrams", async () => {
    const [card] = cardsOf(await play("phase6b_VPBS50_KJPTK202608221709_202608221709", "phase6b_VPBS50_KJPTK202608221709_202608221717"));
    expect(readOf(card)).toEqual(["記録的短時間大雨", "17:17", "東京都", "120ミリ以上|板橋区付近|17:00", "約100ミリ|北区付近|17:00", "約100ミリ|板橋区付近|17:00"]);
  });

  it("drops the rows of a cancelled report", async () => {
    const REPORT = "phase6b_VPBS50_KJPTK202608221709_202608221727";
    expect([(await play(REPORT)).current.briefing, (await play(REPORT, "synthetic_VPBS50_KJPTK_cancel")).current.briefing].map((briefing) => cardsOf({ ...empty, current: { ...empty.current, briefing } }).length)).toEqual([1, 0]);
  });

  it("cuts the pages between the rows, and repeats the prefecture", () => {
    const thirty = only({ rain: [1, 2, 3].flatMap((n) => SHIZUOKA.map((report) => ({ ...report, id: `${n}${report.at}` }))) });
    for (const [scale, count] of [[100, 21], [80, 28]] as const) {
      const box = columnBox("right", scale), pages = paginateColumn("right", [thirty], box).pages.map(({ cards: [card] }) => card), own = pages.map(({ rows }) => rows.filter(({ id }) => id != null).length);
      expect([own[0], own[0] + own[1], pages[1].rows.flatMap(linesOf)[2]]).toEqual([count, 30, "静岡県（続き）"]);
      expect(Math.max(...pages.map(({ rect }) => rect.y + rect.h))).toBeLessThanOrEqual(box.y + box.h);
    }
  });

  it("folds a long place inside its own column, and an amount that does not fit", () => {
    expect(readOf(only({ rain: [S("13:46", "１３時静岡県で記録的短時間大雨\nいちき串木野市付近で約１２０ミリ以上\n静岡市葵区梅ヶ島付近で１２０ミリ以上")] })).slice(3)).toEqual(["約120ミリ|いちき串木野|13:00", "以上|市付近|", "120ミリ以上|静岡市葵区梅|13:00", "|ヶ島付近|"]);
  });

  // rains.test.ts の、終わりの文の 1 字目で切れた 192 字の報。場所は「あ」167 字（28 行）
  it("splits a very long place, and keeps the small special warning", () => {
    const name = "あ".repeat(167), rain = [K("43", "22:20", `２２時熊本県で記録的短時間大雨\n${name}で約１１０ミリ\n猛`)], snapshot = scene({ rain, prefs: 1, kinds: "33" }), box = columnBox("right", 100);
    expect(rain[0].text).toHaveLength(192);
    for (const cards of [cardsOf(snapshot), [warningCards, rainCards].flatMap((source) => source(snapshot, 0).map((make) => make()))]) {
      const { pages } = paginateColumn("right", cards, box), own = pages.flatMap((page) => page.cards.filter(({ id }) => id === "rain:normal"));
      expect([pages[0].cards.length > 0, Math.max(...pages.flatMap((page) => page.cards.map(({ rect }) => rect.y + rect.h))) <= box.y + box.h]).toEqual([true, true]);
      expect(own.flatMap(({ rows }) => rows.flatMap(linesOf)).filter((line) => line.includes("|")).map((line) => line.split("|")[1]).join("")).toBe(name);
      expect(own[1].rows.slice(1).flatMap(linesOf)[0]).toBe("熊本県（続き）");
      if (cards.length > 1) expect(pages.every((page) => page.cards.some(({ id }) => id === "warning:small"))).toBe(true);
    }
  });

  it("keeps the vertical name on the screen and off the one above, whatever card is above", () => {
    const eews = (snapshot: DisplayWireSnapshot) => ({ ...snapshot, current: { ...snapshot.current, eew } }) as DisplayWireSnapshot, drawn = (snapshot: DisplayWireSnapshot, scale: 80 | 100) => screenFrame(inputOf({ ...eews(snapshot), host: { ...snapshot.host, scale } } as DisplayWireSnapshot)).cards, boxes = (cards: ShellFrame["cards"]) => cards.flatMap(({ nameBox }) => (nameBox == null ? [] : [[nameBox.texts.map(({ text }) => text).join(""), nameBox.rect.y, nameBox.rect.y + nameBox.rect.h] as const]));
    const areas = Array.from({ length: 200 }, (_, i) => ["1", "", "東京都", { text: `第${i}番町`, cut: false }]), river = (count: number) => ({ id: "r4", op: "normal", title: null, time: "2025-09-05T13:40:00+09:00", k: "flood.event", facts: [["areaName", "川"]], special: { kind: "floodSeries" }, lists: [{ role: "kinds", label: null, facts: [["level", 4]], rows: [] }, { role: "inundation", cols: ["prefecture", "city"], rows: areas.slice(0, count), omitted: 0 }] });
    let pushed = 0, cascaded = 0;
    for (const scale of [100, 80] as const) for (let prefs = 0; prefs <= 8; prefs++) for (const count of [0, 1, 20, 40, 60, 70, 80]) {
      const base = scene({ rain: [SHIZUOKA[4]], prefs, kinds: "43" }), snapshot = { ...base, current: { ...base.current, flood: { ...base.current.flood, wire: { items: count === 0 ? [] : [river(count)] } } } } as unknown as DisplayWireSnapshot, all = drawn(snapshot, scale), got = boxes(all), area = columnBox("right", scale);
      const at = got.findIndex(([name]) => name === "記録的短時間大雨"), cards = all.filter(({ column, nameBox }) => column === "right" && nameBox != null);
      expect(got.every(([, top, bottom], i) => top >= 40 && bottom <= area.y + area.h + 1e-6 && (i === 0 || top >= got[i - 1][2] + 16 - 1e-6))).toBe(true);
      if (at >= 0 && got[at][1] < cards[at].rect.y + 16) { pushed++; if (at > 0 && got[at - 1][1] < cards[at - 1].rect.y + 16) cascaded++; }
    }
    expect([pushed > 0, cascaded > 0]).toEqual([true, true]);
  });

  it("shows the whole headline of an unread report between the others", () => {
    const value = only({ rain: [KUMAMOTO[1], UNREAD, KUMAMOTO[3]] }), at = readOf(value).indexOf("22:11 発表");
    expect(readOf(value).slice(at - 1, at + 7)).toEqual(["約110ミリ|和水町付近|22:00", "22:11 発表", "22時熊本県で記録的短時間大雨", "菊池市付近で120ミリ以上", "長洲町から和水町にかけて約110ミ", "リ", "約110ミリ|玉名市付近|21:50", "約110ミリ|菊池市付近|21:50"]);
    expect(heightOf(value)).toBe(90 + 60.5 + 8 + 4 * 37.5 + 8 + 5 * 37.5 + 8 + 2 * 37.5);
    // 府県の先頭の読めない報は、間を重ねない。雨量の行が無い時刻の行の市町村も、文の中に残る
    const first = only({ rain: [S("13:46", "１３時３０分静岡県牧之原市で記録的短時間大雨")] });
    expect([heightOf(first), ...readOf(first)]).toEqual([90 + 60.5 + 8 + 3 * 37.5, "記録的短時間大雨", "13:46", "静岡県", "13:46 発表", "13時30分静岡県牧之原市で記録的", "短時間大雨"]);
    // 雨量の行がほかの場所だけの時も、時刻の行の市町村が文の中に残る（P4-HRC-AC07 (13)）
    expect(readOf(only({ rain: [S("13:46", "１３時３０分静岡県牧之原市で記録的短時間大雨\n島田市付近で１２０ミリ以上")] })).slice(2)).toEqual(["静岡県", "13:46 発表", "13時30分静岡県牧之原市で記録的", "短時間大雨", "島田市付近で120ミリ以上"]);
    expect(readOf(only({ rain: [S("13:46", "")] })).slice(2)).toEqual(["静岡県", "13:46 発表"]);
    // 改行の多い 192 字の文でも、どのページも列に入り、字が全部出る
    const long = only({ rain: [S("13:46", "あ\n".repeat(96))] }), box = columnBox("right", 100), { pages } = paginateColumn("right", [long], box);
    expect([pages.length > 1, Math.max(...pages.flatMap(({ cards }) => cards.map(({ rect }) => rect.y + rect.h))) <= box.y + box.h, pages.flatMap(({ cards }) => cards.flatMap(({ rows }) => rows.flatMap(linesOf))).filter((line) => line.startsWith("あ")).length]).toEqual([true, true, 96]);
  });

  it("shows the whole headline of a report without a known prefecture under 区域不明", () => {
    expect(readOf(only({ rain: [{ ...SHIZUOKA[4], pref: "99" }] })).slice(2)).toEqual(["区域不明", "13:46 発表", "13時30分静岡県で記録的短時間大", "雨", "牧之原市付近で120ミリ以上"]);
  });

  it("keeps the drills on their own cards, in the places of the contract", () => {
    const cards = cardsOf(scene({ rain: [SHIZUOKA[4], { ...SHIZUOKA[3], op: "training" }, { ...SHIZUOKA[0], op: "test" }], running: true }));
    expect(cards.map(({ place, take, coveredName, ...card }) => [place, take, coveredName, ...readOf({ place, take, ...card }).slice(0, 2)])).toEqual([[5.2, 5.2, "記録的短時間大雨", "記録的短時間大雨", "再取得中"], [9.3, 9.3, "訓練", "訓練　記録的短時間大雨", "13:28"], [12.3, 12.3, "試験", "試験　記録的短時間大雨", "13:05"]]);
    expect(CARD_SOURCES.filter(({ source }) => source === rainCards).map(({ title, max }) => [title, max])).toEqual([["記録的短時間大雨", 4]]);
    expect((["reconnecting", "stopped"] as const).map((connection) => readOf(only({ rain: SHIZUOKA, running: true, connection }))[1])).toEqual(["13:46", "13:46"]);
  });

  it("shows one card for a summary with a normal report", () => {
    const at = "2025-09-05T13:47:00+09:00", show = (rain: Summary, running = false) => cardsOf(scene({ rain, running })).map((card) => [card.place, card.coveredName, heightOf(card), ...readOf(card)]), card = (time: string) => [[5.2, "気象防災速報", 135.5, "気象防災速報", time, "内容を表示できません"]];
    expect([show({ count: 0, at }), show({ count: 1, at }), show({ count: 1 }), show({ count: 1, at }, true)]).toEqual([[], card("13:47"), card("時刻不明"), card("再取得中")]);
    // 件数か区分が壊れた要約は、分野を読めない
    const broken = ["0", "1", -1, 1.5].map((count) => scene({ rain: { count, at } })), drill = structuredClone(scene({ rain: { count: 1, at } }));
    const empty = structuredClone(scene({ rain: { count: 1, at } }));
    Reflect.set(drill.current.briefing.items[0], "operation", "training"); Reflect.set(empty.current.briefing.items[0], "activeCount", null);
    for (const snapshot of [...broken, drill, empty]) expect([rainCards(snapshot, 0).length, faults(screenFrame(inputOf(snapshot))), addsWarning(...([scene({}), snapshot].map((value) => ({ snapshot: value })) as unknown as [ShellClientState, ShellClientState]))]).toEqual([1, ["表示できない情報があります（記録的短時間大雨）"], false]);
  });

  it("shows three cards and one line in the middle when a report is broken", () => {
    const rain = [SHIZUOKA[4], { ...SHIZUOKA[3], op: "training" as const }, { ...SHIZUOKA[0], op: "test" as const }], shown = (value: Scene) => { const frame = screenFrame(inputOf(scene({ prefs: 1, ...value }))); return [frame.cards.filter(({ column }) => column === "right").map(({ id }) => id), faults(frame)]; };
    const cards = ["rain:normal", "warning:normal:warning", "rain:training", "rain:test"], fault = ["表示できない情報があります（記録的短時間大雨）"];
    expect(shown({ rain })).toEqual([cards, []]);
    expect(shown({ rain: [...rain, { ...SHIZUOKA[1], broken: true }] })).toEqual([cards, fault]);
    expect(shown({ rain: "broken" })).toEqual([["warning:normal:warning"], fault]);
  });

  it("closes the settings only for what the last value did not hold", () => {
    const closes = (before: Scene, after: Scene) => addsWarning(...([before, after].map((value) => ({ snapshot: scene(value) })) as unknown as [ShellClientState, ShellClientState]));
    const four = SHIZUOKA.slice(0, 4), drill = { ...SHIZUOKA[4], op: "training" as const }, summary = { count: 1 };
    expect([closes({ rain: four }, { rain: SHIZUOKA }), closes({ rain: four }, { rain: [...four, drill] }), closes({ rain: [drill] }, { rain: [SHIZUOKA[4]] }), closes({}, { rain: summary }), closes({ rain: [KUMAMOTO[2]] }, { rain: [UNREAD] })]).toEqual([true, true, true, true, true]);
    expect([closes({ rain: SHIZUOKA }, { rain: four }), closes({ rain: four }, { rain: four.map((report) => ({ ...report, id: `n${report.at}`, at: "2025-09-05T13:47:00+09:00" })) }), closes({ rain: summary }, { rain: { count: 2 } }), closes({}, { rain: { count: 0 } })]).toEqual([false, false, false, false]);
  });

  it("stays inside the column with every other card, and keeps the small special warning", () => {
    const river = (level: number) => ({ id: `r${level}`, op: "normal", title: null, time: "2025-09-05T13:40:00+09:00", k: "flood.event", facts: [["areaName", "笹ヶ瀬川水系笹ヶ瀬川・足守川"]], special: { kind: "floodSeries" }, lists: [{ role: "kinds", label: null, facts: [["level", level]], rows: [] }] });
    const drills = (["training", "test"] as const).flatMap((op) => SHIZUOKA.map((report) => ({ ...report, op }))), base = scene({ rain: [...SHIZUOKA, ...KUMAMOTO, UNREAD, ...drills], prefs: 12, kinds: "33 43 05" }), snapshot = { ...base, current: { ...base.current, flood: { ...base.current.flood, wire: { items: [5, 4, 3].map(river) } } } } as unknown as DisplayWireSnapshot;
    const cards = [warningCards, riverCards, rainCards].flatMap((source) => source(snapshot, 0).map((make) => make())), own = cards.filter(({ id }) => id.startsWith("rain:normal")).flatMap(({ forms: [{ body }] }) => body.flatMap(({ id }) => id ?? []));
    for (const scale of [100, 80] as const) {
      const box = columnBox("right", scale), { pages } = paginateColumn("right", cards, box), shown = pages.flatMap((page) => page.cards);
      expect([scale, Math.max(...shown.map(({ rect }) => rect.y + rect.h)) <= box.y + box.h, pages.every((page) => page.cards.some(({ id }) => id === "warning:small"))]).toEqual([scale, true, true]);
      expect(shown.filter(({ id }) => id === "rain:normal").flatMap(({ rows }) => rows.flatMap(({ id }) => id ?? []))).toEqual(own);
      // 危険警報・レベル4 の川の後ろで、レベル3 の川・警報の前（P4-HRC-D-PLACE）
      expect([...new Set(shown.map(({ id }) => id))].filter((id) => id.includes(":normal")).slice(2)).toEqual(["warning:normal:danger", "river:normal:4", "rain:normal", "river:normal:3", "warning:normal:warning"]);
    }
  });

  it("does not drop the small special warning under two cancelled reports, and stays on the screen", () => {
    const river = (level: number) => ({ id: `r${level}`, op: "normal", title: null, time: "2025-09-05T13:40:00+09:00", k: "flood.event", facts: [["areaName", `川${level}`]], special: { kind: "floodSeries" }, lists: [{ role: "kinds", label: null, facts: [["level", level]], rows: [] }] });
    // 右の列へ下ろした取消 2 枚（188.5 は震源が 2 行の時）と、気象か土砂災害の要約を上に置く
    const cancels = [0, 1].map((at): ShellCard => card(`取消${at}`, "right", { place: at - 3, report: "cancel", forms: [{ ...form(188.5, []), firstPage: [row(87, "文")] }] }));
    const small = (rain: Scene["rain"], weather: Scene["weather"], land: boolean) => {
      const { current, ...rest } = scene({ rain, ...(weather == null ? { prefs: 3, kinds: "33 43 05" } : { weather }) }), landslide = { ...current.landslide, delivery: "summary", items: [{ ...current.landslide.items[0], highestSeverity: "danger" }] };
      const snapshot = { ...rest, current: { ...current, flood: { ...current.flood, wire: { items: [5, 4, 3].map(river) } }, ...(land ? { landslide } : {}) } } as unknown as DisplayWireSnapshot, { pages } = paginateColumn("right", [...cancels, ...[warningCards, riverCards, rainCards].flatMap((source) => source(snapshot, 0).map((make) => make()))], columnBox("right", 100));
      expect(Math.max(...pages.flatMap((page) => page.cards.map(({ rect }) => rect.y + rect.h)))).toBeLessThanOrEqual(1_080);
      return pages.every((page) => page.cards.some(({ id }) => id === "warning:small"));
    };
    // 両方の要約が在る組では、大雨が無くても入らない（P4-RVC-AC09 (18)）
    for (const [weather, land, want] of [[undefined, false, true], ["summary", false, true], ["summary", true, false]] as const) expect([[], SHIZUOKA, [UNREAD], { count: 1 }].map((rain) => small(rain, weather, land))).toEqual(Array(4).fill(want));
  });
});

// P4-HRC-T03 契約境界（P4-HRC-AC05）
describe("P4-HRC-T03 the arrival of a heavy rain row", () => {
  const NEW = 'rain:["静岡県","120ミリ以上","牧之原市付近","13:30"]', FOUR = SHIZUOKA.slice(0, 4), fixed = S("13:28", SHIZUOKA[3].text.replace("藤枝市付近で約１１０ミリ", "藤枝市付近で１２０ミリ以上"));
  const LESS = S("13:47", "１３時３０分静岡県で記録的短時間大雨\n牧之原市付近で約１１０ミリ"), BROKEN: Report = { ...SHIZUOKA[0], op: "training", broken: true };
  it.each<readonly [why: string, values: readonly Scene[], fresh: readonly (readonly string[])[]]>([
    ["the same town name of another prefecture, without area codes", [{}, { rain: [K("99", "17:09", "１７時東京都府中市で記録的短時間大雨\n府中市付近で約１００ミリ")] }, { rain: [K("99", "17:09", "１７時東京都府中市で記録的短時間大雨\n府中市付近で約１００ミリ"), K("99", "17:10", "１７時広島県府中市で記録的短時間大雨\n府中市付近で約１００ミリ")] }],
      [[], ['rain:["区域不明","17時東京都府中市で記録的短時間大雨\\n府中市付近で約100ミリ"]'], ['rain:["区域不明","17時広島県府中市で記録的短時間大雨\\n府中市付近で約100ミリ"]']]],
    ["nothing in the first value, then only the row of the new report", [{ rain: FOUR }, { rain: SHIZUOKA }, { rain: SHIZUOKA }], [[], [NEW], []]],
    ["only the row a correction changed", [{ rain: FOUR }, { rain: [...SHIZUOKA.slice(0, 3), fixed] }], [[], ['rain:["静岡県","120ミリ以上","藤枝市付近","13:20"]']]],
    ["nothing for the same words in another report, and back", [{ rain: SHIZUOKA }, { rain: [...FOUR, { ...SHIZUOKA[4], id: "new", at: "2025-09-05T13:47:00+09:00" }] }, { rain: SHIZUOKA }], [[], [], []]],
    ["nothing when a report goes", [{ rain: SHIZUOKA }, { rain: FOUR }], [[], []]],
    ["nothing around an unreadable value", [{ rain: SHIZUOKA }, { rain: "broken" }, { rain: SHIZUOKA }], [[], [], []]],
    ["the new row beside a broken report, and its own row when that is read again", [{ rain: FOUR }, { rain: [...SHIZUOKA.slice(1), { ...SHIZUOKA[0], broken: true }] }, { rain: SHIZUOKA }], [[], [NEW], ['rain:["静岡県","114ミリ","菊川牧之原","13:00"]']]],
    ["a second correction back to the first amount, beside a broken drill", [{ rain: [SHIZUOKA[4]] }, { rain: [LESS, BROKEN] }, { rain: [SHIZUOKA[4], BROKEN] }], [[], ['rain:["静岡県","約110ミリ","牧之原市付近","13:30"]'], [NEW]]],
    ["the added row after a summary", [{ rain: FOUR }, { rain: { count: 5 } }, { rain: SHIZUOKA }], [[], [], [NEW]]],
    ["an unread report as one", [{ rain: [] }, { rain: [UNREAD] }], [[], ['rain:["熊本県","22時熊本県で記録的短時間大雨\\n菊池市付近で120ミリ以上\\n長洲町から和水町にかけて約110ミリ"]']]],
    ["no drill", [{ rain: [] }, { rain: [{ ...SHIZUOKA[4], op: "training" }, { ...SHIZUOKA[4], op: "test" }] }], [[], []]],
    ["nothing while fetching again", [{ rain: SHIZUOKA }, { rain: SHIZUOKA, running: true }, { rain: SHIZUOKA, connection: "reconnecting" }], [[], [], []]],
  ])("finds %s", (_why, values, want) => {
    let seen: Parameters<typeof rainArrivals>[0] = null;
    expect(values.map((value) => { const found = rainArrivals(seen, scene(value)); seen = found.seen; return found.fresh; })).toEqual(want);
  });

  // 製品の画面と同じ順に通す
  function screen(opening: Scene) {
    let snapshot = scene(opening), pages: PageState = { left: null, right: null, eew: null, tsunami: null }, warned: Parameters<typeof warningArrivals>[0] = null, rained: Parameters<typeof rainArrivals>[0] = null, frame: ShellFrame | null = null;
    const input = () => ({ ...inputOf(snapshot), page: { left: 0, right: pages.right?.page ?? 0 }, stopped: { left: false, right: pages.right?.stopped != null }, lit: (pages.warningNews?.lit ?? []).map(({ id }) => id) });
    const draw = (first: readonly ("left" | "right")[] = []): ShellFrame => { const trial = arrangeFrame(input()); pages = settlePages(pages, frame, trial, first); frame = screenFrame({ ...input(), arrivedRight: unseenWarnings(pages, trial) }); return frame; };
    const self = {
      take: (next: Scene) => { snapshot = scene(next); const weather = warningArrivals(warned, snapshot), rain = rainArrivals(rained, snapshot); warned = weather.seen; rained = rain.seen; pages = arrivePages(pages, { fresh: [...weather.fresh, ...rain.fresh], gone: [...weather.gone, ...rain.gone] }, "warningNews"); draw(); return self; },
      run: (times: number) => { for (let i = 0; i < times; i++) { const last = pages; pages = nextPages(pages, draw(), new Map()); draw(returned(last, pages)); } return self; },
      stop: () => { const press: PagePress = { kind: "next", column: "right" }; pages = pressPages(pages, draw(), new Map(), press); draw(jumps(press)); return self; },
      // 「ページ 明るい行の字」と、「新着あり」なら +
      at: () => { const { cards } = draw(); return [(pages.right?.page ?? 0) + 1, cards.flatMap(({ rows }) => rows.filter(({ token }) => token === "warn-row-lit").map((row) => linesOf(row).join(" "))), cards.some(({ column, mark }) => column === "right" && mark?.arrived != null)]; },
      page: (id: string) => (draw().rowPages[id] ?? -1) + 1,
    };
    return self.take(opening);
  }
  const LIT = "静岡県 120ミリ以上|牧之原市付近|13:30";

  it("turns to the first page of a very long new place, and lights its rows there", () => {
    const long = K("43", "22:20", `２２時熊本県で記録的短時間大雨\n${"あ".repeat(167)}で約１１０ミリ\n猛`), view = screen({}).take({ rain: [long] }), [page, lit, mark] = view.at();
    // 続きのページへは 12 秒の後に進むので、明るさは終わっている（P4-HRC-AC07 (4)）
    expect([page, (lit as string[]).length, mark, view.run(13).at()]).toEqual([1, 20, false, [2, [], false]]);
  });

  it("turns to the page of the new row and lights that row only", () => {
    const base: Scene = { prefs: 30, kinds: "43" }, shown = screen({ ...base, rain: FOUR });
    expect(shown.at()).toEqual([1, [], false]);
    const page = shown.take({ ...base, rain: SHIZUOKA }).page(NEW);
    expect([page > 1, shown.at()]).toEqual([true, [page, [LIT], false]]);
    // 明るさの長さは、気象の新着と同じ（P4-WNA-AC05）
    expect(shown.run(7).at()).toEqual([page, [], false]);
    // 何件も在る報の訂正でも、変わった 1 行だけ
    expect(screen({ rain: FOUR }).take({ rain: [...SHIZUOKA.slice(0, 3), fixed] }).at()).toEqual([1, ["120ミリ以上|藤枝市付近|13:20"], false]);
    // 読めない報は、その報の行の全部
    expect(screen({ rain: [KUMAMOTO[3]] }).take({ rain: [KUMAMOTO[3], UNREAD] }).at()[1]).toEqual(["22:11 発表 22時熊本県で記録的短時間大雨", "菊池市付近で120ミリ以上", "長洲町から和水町にかけて約110ミ", "リ"]);
  });

  it("turns even while the weather is a summary or unreadable", () => {
    const many = Array.from({ length: 4 }, (_, n) => SHIZUOKA.slice(0, 4).map((report) => ({ ...report, id: `${n}${report.at}` }))).flat();
    for (const weather of ["summary", "broken"] as const) expect([weather, screen({ weather, rain: many }).run(13).take({ weather, rain: [...many, SHIZUOKA[4]] }).at()]).toEqual([weather, [1, [LIT], false]]);
  });

  it("queues the rain and the warning of one value, and does not turn a stopped column", () => {
    const before: Scene = { prefs: 30, kinds: "05", rain: FOUR }, after: Scene = { prefs: 31, kinds: "05", rain: SHIZUOKA }, WARNING = "warn:3199900:5";
    const shown = screen(before).run(13).take(after), far = shown.page(WARNING);
    expect([far > 2, shown.at()]).toEqual([true, [1, [LIT], true]]);
    // 待つ間も列はいつもの順に進み、着いたページで明るくなる（P4-WNA-AC04 と同じ）
    const seen: unknown[] = [1]; let lit: unknown = null;
    for (let i = 0; i < 12 * far && seen.at(-1) !== far; i++) { const at = shown.run(1).at(); if (at[0] !== seen.at(-1)) seen.push(at[0]); lit = at[1]; }
    expect([seen, lit]).toEqual([Array.from({ length: far }, (_, i) => i + 1), [expect.stringContaining("鳥取県")]]);
    const stopped = screen(before).stop();
    expect(stopped.take(after).at()).toEqual([2, [], true]);
    // 壊れた報が在る間でも、届いた行が取消で消えれば「新着あり」も消える
    const bad: Report = { ...SHIZUOKA[0], id: "bad", broken: true }, held = screen({ ...before, rain: [...FOUR, bad] }).stop();
    expect([held.take({ ...before, rain: [...SHIZUOKA, bad] }).at(), held.take({ ...before, rain: [...FOUR, bad] }).at()]).toEqual([[2, [], true], [2, [], false]]);
  });
});
