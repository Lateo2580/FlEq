import { beforeAll, describe, expect, it } from "vitest";

import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { DisplaySeverity, DisplaySummaryItem } from "../../contracts/p2-snapshot-sse.types";
import type { ExecutionPlace } from "../../contracts/p3-execution-split.types";
import type { ShellCard, ShellClientState, ShellFrame, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, VocabItemOf } from "../../contracts/p4-display-wire.types";
import { warningArrivals } from "../../src/display/screen/arrivals";
import { acceptSnapshot } from "../../src/display/screen/client";
import { screenFrame, shellSync } from "../../src/display/screen/frame";
import { paginateColumn } from "../../src/display/screen/layout";
import { addsWarning, warningCards } from "../../src/display/screen/warning-cards";
import { warningsOf } from "../../src/display/screen/warnings";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import type { OwnerState } from "../../src/runtime/owner-runtime";
import { executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import type { DisplayWireInput, DisplayWireState } from "../../src/view-projector/display-wire";
import { baseInput, fixture, material, projected, quietLosses } from "../display-wire/display-wire-fixture";

// ---- 電文を受信の順に、製品の気象と土砂の分野と射影へ通す ----
type Report = readonly [headType: string, xml: string];
const AT = Date.parse("2099-01-01T00:00:00+09:00");
const emptyOwner = (place: ExecutionPlace): OwnerState => restoreOwner({ runId: "run", place, clock: { wallTimeMs: AT, monotonicMs: 1 },
  restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
async function play(...reports: readonly Report[]): Promise<DisplayWireSnapshot> {
  const { input } = await baseInput(), owners = new Map<ExecutionPlace, OwnerState>();
  let views: DisplayWireInput["views"] = input, previous: DisplayWireState | null = null, snapshot: DisplayWireSnapshot | null = null;
  for (const [i, [headType, xml]] of reports.entries()) {
    const decoded = material(xml, headType), place = placeOfHeadType(headType);
    const step = receiveOwner(owners.get(place) ?? emptyOwner(place), { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } },
      { wallTimeMs: Date.parse(decoded.reportDateTimeRaw) + 1000, monotonicMs: i + 1 }, linkedUnitTable);
    owners.set(place, step.state);
    for (const view of step.views) { if (view.unit === "U-W") views = { ...views, weatherCurrent: view }; if (view.unit === "U-L") views = { ...views, landslide: view }; }
    const result = projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, previous));
    previous = result.state; snapshot = result.snapshot;
  }
  if (snapshot == null) throw new Error("no report");
  return snapshot;
}

// ---- カードを読む ----
const cardsOf = (snapshot: DisplayWireSnapshot): ShellCard[] => warningCards(snapshot, 0).map((make) => make()).sort((a, b) => a.place - b.place); // 上からの順
// 描く字の 1 行ずつ。種別の字は [ ] で囲む
const linesOf = (row: ShellRow): string[] => row.texts.map((part) => (part.kind === "text" ? part.text : part.texts.map((item) => (item.token?.startsWith("warn-tag") ? `[${item.text}]` : item.text)).join("")));
const headOf = (card: ShellCard): string[] => card.forms[0].head.flatMap(linesOf);
const bodyOf = (card: ShellCard): string[] => card.forms[0].body.flatMap(linesOf);
const seen = (snapshot: DisplayWireSnapshot): string[][] => cardsOf(snapshot).map((card) => [...headOf(card), ...bodyOf(card)]);
const tokensOf = (card: ShellCard): string[] => [...new Set([...card.forms[0].head, ...card.forms[0].body].flatMap((row) => row.texts).flatMap((part) => (part.kind === "group" ? part.texts : [])).flatMap((item) => (item.token?.startsWith("warn-tag") ? [item.token] : [])))];
const heightOf = (card: ShellCard, form = 0): number => [...card.forms[form].head, ...card.forms[form].body].reduce((sum, row) => sum + row.height, 0);

const NAMES: Readonly<Record<string, string>> = { "02": "暴風雪警報", "03": "レベル３大雨警報", "05": "暴風警報", "07": "波浪警報", "08": "レベル３高潮警報", "09": "レベル３土砂災害警報", "16": "波浪注意報", "29": "レベル２土砂災害注意報",
  "32": "暴風雪特別警報", "33": "レベル５大雨特別警報", "35": "暴風特別警報", "38": "レベル５高潮特別警報", "39": "レベル５土砂災害特別警報", "43": "レベル４大雨危険警報", "49": "レベル４土砂災害危険警報" };

// P4-WCD-T01 受入条件（P4-WCD-AC01・AC02・AC05）
describe("P4-WCD-T01 the cards from sample telegrams", () => {
  // 期待は電文の見出し部の市町村等の一覧から取る。字は表 §2・契約 AC02 (3)
  const TAGS: Readonly<Record<string, readonly [card: string, tag: string]>> = { "03": ["警報", "レベル3大雨"], "05": ["警報", "暴風"], "07": ["警報", "波浪"], "08": ["警報", "レベル3高潮"], "09": ["警報", "レベル3土砂災害"],
    "43": ["危険警報", "レベル4大雨"], "49": ["危険警報", "レベル4土砂災害"], "33": ["特別警報", "レベル5大雨"] };
  function issued(xml: string): string[] {
    const start = xml.indexOf('<Information type="気象警報・注意報（市町村等）">'), section = xml.slice(start, xml.indexOf("</Information>", start));
    return [...section.matchAll(/<Item>[\s\S]*?<\/Item>/g)].flatMap(([item]) => {
      const kinds = [...item.matchAll(/<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)].flatMap(([, code]) => (code in TAGS ? [TAGS[code]] : []));
      return [...item.matchAll(/<Area>\s*<Name>([^<]*)<\/Name>\s*<Code>(\d+)<\/Code>/g)].flatMap(([, name, code]) => kinds.map(([card, tag]) => `${card} ${code.slice(0, 2)} ${name} ${tag}`));
    }).sort();
  }
  const PREFS = new Map<string, string>();
  function shown(cards: readonly ShellCard[]): string[] {
    return cards.flatMap((card) => {
      let pref = "", tags: string[] = [], named = true;
      return card.forms[0].body.flatMap((row) => row.texts.flatMap((part) => {
        if (part.kind === "text") { pref = PREFS.get(part.text) ?? part.text; return []; }
        const own = part.texts.filter((item) => item.token?.startsWith("warn-tag")).map((item) => item.text);
        if (own.length > 0) { tags = named ? own : [...tags, ...own]; named = false; } // 種別の字は 2 行に折れる
        named ||= part.texts.length > own.length;
        return part.texts.filter((item) => !item.token?.startsWith("warn-tag")).flatMap((item) => item.text.trim().split(" ")).flatMap((name) => tags.map((tag) => `${card.coveredName} ${pref} ${name} ${tag}`));
      }));
    }).sort();
  }
  beforeAll(() => { for (const [i, name] of "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県".split(" ").entries()) PREFS.set(name, String(i + 1).padStart(2, "0")); });

  it("puts every municipality and kind of 15_18_01 once in the card of its class, over 21 pages", async () => {
    const xml = fixture("15_18_01_250630_VPWS50"), cards = cardsOf(await play(["VPWS50", xml]));
    expect(cards.map((card) => [headOf(card), card.coveredName, card.column])).toEqual([[["レベル4危険警報", "09:09"], "危険警報", "right"], [["警報", "09:09"], "警報", "right"]]);
    expect(shown(cards)).toEqual(issued(xml));
    expect(cards.map((card) => heightOf(card))).toEqual([4_993, 11_010]); // 表 §3
    const text = bodyOf(cards[1]), at = text.indexOf("兵庫県"), hyogo = text.slice(at, text.indexOf("奈良県"));
    expect(hyogo.join(" ")).toMatch(/^兵庫県 \[暴風\]\[波浪\]　神戸市 姫路市 尼崎市 .* 新温泉町 \[暴風\]　伊丹市 西脇市 宝塚市 .* 上郡町 \[レベル3高潮\]\[暴風\]\[波浪\]　豊岡市 香美町$/);
    expect(shown(cards).filter((item) => item.endsWith(" 横浜市 暴風"))).toEqual(["警報 14 横浜市 暴風"]); // 洪水の市町村の表に在る名前
    const { pages } = paginateColumn("right", cards);
    expect(pages.length).toBe(21);
    expect(pages[0].cards.map((slice) => slice.id)).toEqual([cards[0].id]);
    // どの行も 1 回ずつ
    const ids = (rows: readonly ShellRow[]) => rows.flatMap((row) => (row.id == null ? [] : [row.id]));
    expect(pages.flatMap((page) => page.cards.flatMap((slice) => ids(slice.rows)))).toEqual(cards.flatMap((card) => ids(card.forms[0].body)));
    // 市町村の途中で切れたページは、見出し・「（続き）」・種別の字の行・続きの市町村
    const cut = pages.flatMap((page) => page.cards).filter((slice) => /（続き）$/.test(linesOf(slice.rows[1])[0]) && /^\[.*\]$/.test(linesOf(slice.rows[2])[0]));
    expect(cut.length).toBeGreaterThan(0);
    for (const slice of cut) expect(linesOf(slice.rows[3])[0]).toMatch(/^[^[]+$/);
  });

  it("adds the special warning card and its small card for the synthetic report of Fukui", async () => {
    const xml = fixture("synthetic_VPWS50_fukui_base"), cards = cardsOf(await play(["VPWS50", xml]));
    expect(cards.map(headOf)).toEqual([["特別警報", "06:50", "[レベル5大雨]　福井県"], ["特別警報", "06:50"], ["レベル4危険警報", "06:50"], ["警報", "06:50"]]);
    expect(cards.map((card) => heightOf(card))).toEqual([135.5, 196, 5_099, 11_153.5]); // 表 §2・§3・§5
    expect(bodyOf(cards[1])).toEqual(["福井県", "[レベル5大雨]　福井市 大野市 勝山市"]);
    expect(bodyOf(cards[2]).join("|")).toContain("|福井県|[レベル4大雨]　坂井市 永平寺町|");
    expect(shown(cards.slice(1))).toEqual(issued(xml));
    expect(paginateColumn("right", cards).pages.length).toBe(27);
    // 改行の入った名前（合成）。行の高さは 1 行なので、改行を渡すと後ろの字が切れる
    const [, broken] = cardsOf(await play(["VPWS50", xml.replaceAll("<Name>レベル５大雨特別警報</Name>", "<Name>レベル５\n大雨特別警報</Name>")]));
    expect(bodyOf(broken)).toEqual(["福井県", "[レベル5 大雨]　福井市 大野市", "勝山市"]);
  });
});

// ---- 手製の画面への値。番号と字は 2026-09-21 の実配信から写す ----
type Rows = readonly (readonly [code: string, kinds: string])[];
const facts = { rev: "1", title: null, serial: null, marks: [], unread: false, texts: [], special: null } as const;
function area(pref: string, time: string | null, cities: Rows, more: Readonly<{ op?: Operation; upper?: Rows; names?: Readonly<Record<string, string | null>> }> = {}): VocabItemOf<"weatherCurrent.area"> {
  const list = (sys: "municipality" | "prefecture", rows: Rows) => (rows.length === 0 ? [] : [{ role: "areas" as const, label: null, sys, cols: ["kinds" as const], facts: [], rows: rows.map(([code, kinds]) => [code, null, kinds]), omitted: 0 }]);
  const codes = [...new Set([...cities, ...more.upper ?? []].flatMap(([, kinds]) => kinds.split(" ")))].sort(), names = { ...NAMES, ...more.names };
  return { ...facts, id: `w${more.op ?? ""}${pref}`, k: "weatherCurrent.area", op: more.op ?? "normal", time, ref: null, facts: [["prefecture", pref]],
    lists: [...list("municipality", cities), ...list("prefecture", more.upper ?? []), { role: "phenomena", label: null, sys: null, cols: ["areaCount"], facts: [], rows: codes.map((code) => [code, names[code] == null ? null : { text: names[code], cut: false }, 1]), omitted: 0 }] };
}
function office(name: string, time: string | null, kinds: readonly (readonly [code: string, cities: readonly string[]])[], op: Operation = "normal"): VocabItemOf<"landslide.office"> {
  return { ...facts, id: `l${op}${name}`, k: "landslide.office", op, time, ref: null, facts: [["office", name]],
    lists: kinds.map(([code, cities]) => ({ role: "kinds", label: NAMES[code] ?? null, sys: "municipality", cols: [], facts: [["code", code], ["level", null]], rows: cities.map((city) => [city, null]), omitted: 0 })) };
}
const T = (hhmm: string): string => `2026-09-21T${hhmm}:00+09:00`;
type Unit = "weatherCurrent" | "landslide";
type Scene = Readonly<{ weather?: readonly VocabItemOf<"weatherCurrent.area">[] | DisplaySeverity; land?: readonly VocabItemOf<"landslide.office">[] | DisplaySeverity; national?: string | null | "absent"; training?: string;
  running?: readonly Unit[]; confirmation?: "confirmed" | "partial" | "unconfirmed"; progress?: "running" | "unsatisfied"; connection?: "reconnecting" | "stopped" }>;
let empty: DisplayWireSnapshot;
beforeAll(async () => { empty = await play(["VPWW56", fixture("synthetic_VPWW56_cancel")]); });
function scene(input: Scene): DisplayWireSnapshot {
  const { weatherCurrent, landslide } = empty.current;
  const items = (unit: Unit, highestSeverity: DisplaySeverity | null = null): readonly [DisplaySummaryItem, DisplaySummaryItem, DisplaySummaryItem] => {
    const [normal, training, test] = empty.current[unit].items;
    return [{ ...normal, highestSeverity, updatedAt: Date.parse(T("12:41")), confirmation: { state: input.running?.includes(unit) ? input.confirmation ?? "partial" : "confirmed", confirmedAt: null } }, training, test];
  };
  const summary = (severity: DisplaySeverity, unit: Unit) => ({ delivery: "summary" as const, reason: "snapshotBudget" as const, originalBytes: 2, budgetBytes: 1, items: items(unit, severity) });
  const weather = input.weather ?? [], land = input.land ?? [], { nationalReportMs: _, ...bare } = { ...weatherCurrent };
  const national = input.national === "absent" ? {} : { nationalReportMs: { normal: input.national == null ? null : Date.parse(input.national), training: input.training == null ? null : Date.parse(input.training), test: null } };
  const progress = (["weatherCurrent", "landslide"] as const).map((unit) => ({ unit: empty.current[unit].unit, state: input.running?.includes(unit) ? input.progress ?? "running" : "recovered" }));
  return { ...empty, connection: { ...empty.connection, state: input.connection ?? "connected" }, recovery: { ...empty.recovery, progress }, current: { ...empty.current,
    weatherCurrent: { unit: bare.unit, contentRevision: "1", ...national, ...(typeof weather === "string" ? summary(weather, "weatherCurrent") : { delivery: "full", items: items("weatherCurrent"), wire: { items: weather, facts: [] }, cards: [] }) },
    landslide: { unit: landslide.unit, contentRevision: "1", ...(typeof land === "string" ? summary(land, "landslide") : { delivery: "full", items: items("landslide"), wire: { items: land, facts: [] }, cards: [] }) } } } as DisplayWireSnapshot;
}
const OSHIMA = "1336100", TOKYO = "気象庁本庁";

// P4-WCD-T02 受入条件（P4-WCD-AC01〜AC03・AC06）
describe("P4-WCD-T02 the cards from hand-made values", () => {
  const show = (input: Scene) => seen(scene(input));
  const special = (time: string, tag = "レベル5土砂災害") => [["特別警報", time, `[${tag}]　東京都`], ["特別警報", time, "東京都", `[${tag}]　大島町`]];
  const danger = (time: string) => [["レベル4危険警報", time, "東京都", "[レベル4土砂災害]　大島町"]];

  it("(a) follows the newer of the two landslide values, and the landslide report within the same minute", () => {
    const at = (weather: string, land: string | null, national: Scene["national"], time = "12:40") => show({ weather: [area("13", T("12:30"), [[OSHIMA, weather]])], land: land == null ? [] : [office(TOKYO, T(time), [[land, [OSHIMA]]])], national });
    expect(at("49", null, T("12:30"))).toEqual(danger("12:30"));
    expect(at("49", "49", T("12:30"))).toEqual(danger("12:40"));
    expect(at("49", "39", T("12:30"))).toEqual(special("12:40"));
    // 全国の報が 1 分新しい・同じ分・1 分古い × 重い方が土砂・気象
    expect([at("49", "39", T("12:41")), at("49", "39", "2026-09-21T12:40:59+09:00"), at("49", "39", T("12:39"))]).toEqual([danger("12:30"), special("12:40"), special("12:40")]);
    expect([at("39", "49", T("12:41")), at("39", "49", "2026-09-21T12:40:59+09:00"), at("39", "49", T("12:39"))]).toEqual([special("12:30"), danger("12:40"), danger("12:40")]);
    // 全国の報の時刻が無い時は土砂の値で、気象のほかの種別は残る。故障のカードも無い
    for (const national of [null, "absent"] as const) expect(at("05 49", "39", national)).toEqual([...special("12:40"), ["警報", "12:40", "東京都", "[暴風]　大島町"]]);
    expect(at("39 49", null, null)).toEqual(special("12:30"));
    expect(at("16", "49", T("12:50"))).toEqual(danger("12:40")); // 気象の値に土砂災害が無い
    expect(at("49", "29", T("12:30"))).toEqual([]);
    const two = (first: string, second: string) => show({ land: [office("甲", T(first), [["49", [OSHIMA]]]), office("乙", T(second), [["39", [OSHIMA]]])] });
    expect([two("12:41", "12:40"), two("12:40", "12:40"), two("12:40", "12:41")]).toEqual([danger("12:41"), special("12:40"), special("12:41")]);
  });

  it("(b)(k) keeps drills apart from the live cards", () => {
    const drill = office(TOKYO, T("12:41"), [["39", [OSHIMA]]], "training"), storm = area("13", T("12:35"), [[OSHIMA, "05 43"]], { op: "training" }), live = area("13", T("12:30"), [[OSHIMA, "49"]]), trial = area("13", T("12:35"), [[OSHIMA, "05"]], { op: "test" });
    // 先頭は、覆われた時の名前に渡す字（P4-RNB-T02、P4-RNB-AC01 (3)(4)）
    const cards = cardsOf(scene({ weather: [live, storm, trial], land: [drill], national: T("12:30") }));
    expect(cards.map((card) => [card.coveredName, ...headOf(card), ...bodyOf(card)])).toEqual([["危険警報", ...danger("12:30")[0]], ["訓練", "訓練　特別警報", "12:41", "東京都", "[レベル5土砂災害]　大島町"],
      ["訓練", "訓練　危険警報", "12:41", "東京都", "[レベル4大雨]　大島町"], ["訓練", "訓練　警報", "12:41", "東京都", "[暴風]　大島町"], ["試験", "試験　警報", "12:35", "東京都", "[暴風]　大島町"]]);
    expect(cards.map(tokensOf)).toEqual([["warn-tag-lv4"], ["warn-tag-train"], ["warn-tag-train"], ["warn-tag-train"], ["warn-tag-train"]]);
    expect(show({ land: [drill] })).toEqual([["訓練　特別警報", "12:41", "東京都", "[レベル5土砂災害]　大島町"]]);
  });

  it("(c)(j) shows what has no name, and what only an upper layer has, as 区域不明", () => {
    expect(show({ weather: [area("13", T("12:30"), [["1399800", "05"], [OSHIMA, "05"], ["1399900", "05"]])] })).toEqual([["警報", "12:30", "東京都", "[暴風]　大島町 区域不明 2"]]);
    const fukui = area("18", T("06:51"), [["1820100", "05"]], { upper: [["180000", "05 33"]] });
    expect(show({ weather: [fukui] })).toEqual([["特別警報", "06:51", "[レベル5大雨]　福井県"], ["特別警報", "06:51", "福井県", "[レベル5大雨]　区域不明"], ["警報", "06:51", "福井県", "[暴風]　福井市"]]);
    expect(show({ land: [office("不明", T("12:40"), [["39", ["9912300"]]])] })).toEqual([["特別警報", "12:40", "[レベル5土砂災害]　区域不明"], ["特別警報", "12:40", "区域不明", "[レベル5土砂災害]　区域不明 1"]]);
    const mixed = cardsOf(scene({ weather: [area("13", T("12:30"), [[OSHIMA, "03 05"]], { names: { "03": "レベル５大雨特別警報", "05": null } })] }));
    expect([mixed.map((card) => [...headOf(card), ...bodyOf(card)]), tokensOf(mixed[0])]).toEqual([[["警報", "12:30", "東京都", "[レベル5大雨][種別不明]　大島町"]], ["warn-tag-lv3", "warn-tag"]]);
    // 引き下げの後に、上の層から作り直さない。市町村等の層に無かった種別は残す
    const lowered = [office(TOKYO, T("12:40"), [["29", [OSHIMA]]])];
    expect(show({ weather: [area("13", T("12:30"), [[OSHIMA, "49"]], { upper: [["130000", "49"]] })], land: lowered, national: T("12:30") })).toEqual([]);
    expect(show({ weather: [area("13", T("12:30"), [[OSHIMA, "16"]], { upper: [["130000", "39"]] })], land: lowered, national: T("12:30") }).map((card) => card.at(-1))).toEqual(["[レベル5土砂災害]　東京都", "[レベル5土砂災害]　区域不明"]);
  });

  it("(d) shows a card for a value that came as a summary, and keeps the rows of the other value", () => {
    const weather = [area("13", T("12:40"), [[OSHIMA, "49"]])], land = [office(TOKYO, T("12:40"), [["39", [OSHIMA]]])], LOST = "市町村の名前を表示できません";
    expect(show({ weather, land: "specialWarning" })).toEqual([["土砂災害", "12:41", "特別警報まで出ています", LOST], ...danger("12:40")]);
    expect(show({ weather: "danger", land })).toEqual([special("12:40")[0], ["気象警報", "12:41", "危険警報まで出ています", LOST], special("12:40")[1]]);
    const both = cardsOf(scene({ weather: "danger", land: "warning" }));
    expect(both.map((card) => [card.coveredName, heightOf(card), headOf(card)])).toEqual([["危険警報", 173, ["気象警報", "12:41", "危険警報まで出ています", LOST]], ["警報", 135.5, ["土砂災害", "12:41", "警報まで出ています"]]]);
    expect(show({ weather: "advisory", land: "warning" })).toEqual([["土砂災害", "12:41", "警報まで出ています", LOST]]);
  });

  it("(i) writes 再取得中 in place of the time only while the value is being fetched again", () => {
    const base = { weather: [area("13", T("12:40"), [[OSHIMA, "33"]]), area("13", T("12:41"), [[OSHIMA, "05"]], { op: "training" })] } as const;
    const times = (more: Scene) => cardsOf(scene({ ...base, ...more })).map((card) => headOf(card)[1]);
    expect(times({ running: ["weatherCurrent"] })).toEqual(["再取得中", "再取得中", "12:41"]);
    expect(times({ running: ["landslide"], confirmation: "unconfirmed" })).toEqual(["再取得中", "再取得中", "12:41"]);
    const plain = ["12:40", "12:40", "12:41"];
    expect([times({ running: ["weatherCurrent"], progress: "unsatisfied" }), times({ running: ["weatherCurrent"], connection: "reconnecting" }), times({ running: ["weatherCurrent"], connection: "stopped" }), times({ running: ["weatherCurrent"], confirmation: "confirmed" })]).toEqual([plain, plain, plain, plain]);
    expect(headOf(cardsOf(scene({ weather: "danger", running: ["weatherCurrent"] }))[0])[1]).toBe("再取得中");
    // 確かめ中の行だけの府県は、区域の無い項目で届く
    expect(show({ weather: [area("13", T("12:00"), []), area("18", T("12:40"), [["1820100", "05"]])], running: ["weatherCurrent"] })).toEqual([["警報", "再取得中", "福井県", "[暴風]　福井市"]]);
    expect(show({ running: ["weatherCurrent", "landslide"] })).toEqual([]);
    expect(headOf(cardsOf(scene({ weather: [area("13", null, [[OSHIMA, "05"]])] }))[0])[1]).toBe("時刻不明");
  });

  it("(e) keeps the cards of the readable value and reports the broken one once", () => {
    const weather = [area("13", T("12:30"), [[OSHIMA, "05"]])], land = [office(TOKYO, T("12:40"), [["39", [OSHIMA]]])];
    const broken = (...units: Unit[]) => { const value = structuredClone(scene({ weather, land })); for (const unit of units) Reflect.set(value.current[unit], "wire", { items: [{ ...(unit === "landslide" ? land : weather)[0], lists: undefined }], facts: [] }); return value; };
    const drawn = (snapshot: DisplayWireSnapshot): [string[], string[]] => {
      const frame = frameOf(snapshot);
      return [frame.cards.filter((card) => card.column === "right").map((card) => card.rows.flatMap(linesOf).join(" ")), frame.status.flatMap(linesOf).filter((line) => line.startsWith("表示できない"))];
    };
    const fault = ["表示できない情報があります（気象警報）"];
    expect(drawn(broken("landslide"))).toEqual([["警報 12:30 東京都 [暴風]　大島町"], fault]);
    expect(drawn(broken("weatherCurrent"))).toEqual([special("12:40").map((card) => card.join(" ")), fault]);
    expect(drawn(broken("weatherCurrent", "landslide"))).toEqual([[], fault]);
    expect(warningCards(broken("weatherCurrent", "landslide"), 0).length).toBe(1);
    // 欄の値が、決めた字でない時。正しく読めた方の特別警報は消えず、壊れた方の値は採らない
    const wrong = (input: Scene, change: (current: DisplayWireSnapshot["current"]) => void): DisplayWireSnapshot => { const value = structuredClone(scene(input)); change(value.current); return value; };
    const lowered = [office(TOKYO, T("12:40"), [["29", [OSHIMA]]])], top = [area("13", T("12:30"), [[OSHIMA, "39"]])], high = special("12:30").map((card) => card.join(" "));
    expect(drawn(wrong({ weather: top, land: lowered, national: T("12:30") }, ({ landslide }) => { if (landslide.delivery === "full") Reflect.set(landslide.wire.items[0], "op", ["normal"]); }))).toEqual([high, fault]);
    expect(drawn(wrong({ weather: top, land: lowered, national: T("12:30") }, ({ weatherCurrent }) => { if (weatherCurrent.delivery === "full") Reflect.deleteProperty(weatherCurrent.wire.items[0].lists[0], "sys"); }))).toEqual([[], fault]);
    expect(drawn(wrong({ weather: "specialWarning", land }, ({ weatherCurrent }) => { Reflect.set(weatherCurrent.items[0], "operation", "training"); }))).toEqual([special("12:40").map((card) => card.join(" ")), fault]);
  });

  it("(f)(g)(l) nothing for advisories only, and no letter lost where the kinds are folded", () => {
    expect([show({ weather: [area("13", T("12:30"), [[OSHIMA, "16 29"]])] }), show({})]).toEqual([[], []]);
    const [folded] = cardsOf(scene({ weather: [area("13", T("12:30"), [[OSHIMA, "02 03 05 07 08 09"]])] }));
    expect(folded.forms[0].body.map((row) => [row.height, linesOf(row)])).toEqual([[60.5 + 45.5 + 2 * 37.5, ["東京都", "[レベル3大雨][レベル3高潮]", "[レベル3土砂災害][暴風雪][暴風]", "[波浪]　大島町"]]]);
    const name = `レベル３${"とても長い種別の名前".repeat(4)}警報`, [long] = cardsOf(scene({ weather: [area("13", T("12:30"), [[OSHIMA, "03"]], { names: { "03": name } })] }));
    expect(long.forms[0].body.length).toBe(1);
    expect(bodyOf(long).slice(1).join("").replace(/[[\]]/g, "")).toBe(`レベル3${"とても長い種別の名前".repeat(4)}　大島町`);
    expect(bodyOf(long).length).toBeGreaterThan(2);
  });

  it("(h) picks the form of the small card that fits the column when 47 prefectures have three special kinds", () => {
    const all = Array.from({ length: 47 }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => area(pref, T("12:40"), [[`${pref}99900`, "33 35 38"]]));
    const cards = cardsOf(scene({ weather: all })), { pages } = paginateColumn("right", cards);
    expect([heightOf(cards[0], 1), cards[0].forms[1].head.slice(1).flatMap(linesOf)]).toEqual([226.5, ["[レベル5大雨]　47 府県", "[レベル5高潮]　47 府県", "[暴風]　47 府県"]]); // 表 §5
    expect(heightOf(cards[0])).toBe(1_351.5);
    expect(new Set(pages.map((page) => [page.cards[0].id, page.cards[0].form].join()))).toEqual(new Set([`${cards[0].id},1`]));
  });
});

const shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: true, eew: [], report: [], base: [] };
const inputOf = (snapshot: DisplayWireSnapshot) => ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: Date.parse(T("12:41")), page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
function frameOf(snapshot: DisplayWireSnapshot): ShellFrame { return screenFrame(inputOf(snapshot)); }

// 気象と土砂の報。中身は市町村等の一覧だけ
function report(headType: "VPWS50" | "VPWW55" | "VPWW56", at: string, rows: readonly (readonly [code: string, name: string, kinds: string])[], status = "通常"): Report {
  const label = { VPWS50: "（集約通報）", VPWW55: "（大雨）", VPWW56: "（土砂）" }[headType], items = (warning: boolean) => rows.map(([code, name, kinds]) => `<Item>${kinds.split(" ").map((kind) => `<Kind><Name>${NAMES[kind] ?? `種別${kind}`}</Name><Code>${kind}</Code>${warning ? "<Status>発表</Status>" : ""}</Kind>`).join("")}`
    + `${warning ? "" : '<Areas codeType="気象・地震・火山情報／市町村等">'}<Area><Name>${name}</Name><Code>${code}</Code></Area>${warning ? "" : "</Areas>"}</Item>`).join("");
  return [headType, `<?xml version="1.0" encoding="UTF-8"?><Report xmlns="http://xml.kishou.go.jp/jmaxml1/"><Control><Title>気象警報・注意報（Ｒ０６）${label}</Title><DateTime>${new Date(Date.parse(at)).toISOString()}</DateTime><Status>${status}</Status>`
    + `<EditorialOffice>気象庁本庁</EditorialOffice><PublishingOffice>気象庁</PublishingOffice></Control><Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/"><Title>東京都警報・注意報</Title><ReportDateTime>${at}</ReportDateTime><TargetDateTime>${at}</TargetDateTime>`
    + `<EventID/><InfoType>発表</InfoType><Serial/><InfoKind>気象警報・注意報</InfoKind><InfoKindVersion>1.5_0</InfoKindVersion><Headline><Text>合成</Text><Information type="気象警報・注意報（市町村等）">${items(false)}</Information></Headline></Head>`
    + `<Body xmlns="http://xml.kishou.go.jp/jmaxml1/body/meteorology1/"><Warning type="気象警報・注意報（市町村等）">${items(true)}</Warning></Body></Report>`];
}

// P4-WCD-T03 契約境界（P4-WCD-AC01）: server の要約の区分の表と、画面の区分の表
describe("P4-WCD-T03 the classes agree with the summary of the server", () => {
  it("shows the card of the summary's highest severity for each kind number 00 to 99", async () => {
    const TITLES: Readonly<Partial<Record<DisplaySeverity, string>>> = { specialWarning: "特別警報", danger: "危険警報", warning: "警報" }, found = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const code = String(i).padStart(2, "0"), snapshot = await play(report("VPWS50", T("12:30"), [[OSHIMA, "大島町", code]]));
      const title = TITLES[snapshot.current.weatherCurrent.items[0].highestSeverity ?? "none"];
      expect([code, cardsOf(snapshot).filter((card) => card.forms[0].body.length > 0).map((card) => card.coveredName)]).toEqual([code, title == null ? [] : [title]]);
      if (title != null) found.add(title);
    }
    expect(found.size).toBe(3);
  });
});

// P4-WCD-T07 受入条件（P4-WCD-AC03）
describe("P4-WCD-T07 the choice of the landslide kind from telegrams", () => {
  const oshima = (kinds: string) => [[OSHIMA, "大島町", kinds]] as const;
  it("keeps the national report's time after a prefectural report, and a drill does not move it", async () => {
    // 1 つ目は、全国の報の時刻 12:50 が無いと、土砂の報のレベル4 が勝つ。2 つ目は、府県の報の時刻 12:51 で比べると、全国の報のレベル4 が勝つ
    for (const [older, newer] of [[report("VPWW56", T("12:20"), oshima("49")), report("VPWS50", T("12:50"), oshima("39"))], [report("VPWS50", T("12:30"), oshima("49")), report("VPWW56", T("12:40"), oshima("39"))]]) expect(seen(await play(older, newer, report("VPWW55", T("12:51"), oshima("03"))))).toEqual([["特別警報", "12:51", "[レベル5土砂災害]　東京都"], ["特別警報", "12:51", "東京都", "[レベル5土砂災害]　大島町"], ["警報", "12:51", "東京都", "[レベル3大雨]　大島町"]]);
    const second = await play(report("VPWS50", T("12:30"), oshima("49")), report("VPWW56", T("12:40"), oshima("39")), report("VPWS50", T("12:41"), oshima("49"), "訓練"));
    expect(seen(second)).toEqual([["特別警報", "12:40", "[レベル5土砂災害]　東京都"], ["特別警報", "12:40", "東京都", "[レベル5土砂災害]　大島町"], ["訓練　危険警報", "12:41", "東京都", "[レベル4土砂災害]　大島町"]]);
  });
  it("chooses once for one value, however often it is received and drawn", () => {
    const value = scene({ land: [office(TOKYO, T("12:40"), [["39", [OSHIMA]]])] }), landslide = value.current.landslide;
    let reads = 0;
    Object.defineProperty(value.current, "landslide", { get: () => new Proxy(landslide, { get: (target, key) => { if (key === "wire") reads++; return Reflect.get(target, key); } }) });
    shellSync(inputOf(value).state, 0);
    const chosen = warningsOf(value), once = reads;
    expect(once).toBeGreaterThan(0);
    shellSync(inputOf(value).state, 0);
    expect(frameOf(value).cards.length).toBe(2);
    expect([reads, warningsOf(value)]).toEqual([once, chosen]);
    // カードを組むのも、同じ値なら 1 度だけ
    expect(warningCards(value, 0)[0]()).toBe(warningCards(value, 0)[0]());
  });
});

// P4-WCD-T06 受入条件（P4-WCD-AC11）: 設定の枠を閉じるか。値は client が採る形で 1 つずつ渡す
describe("P4-WCD-T06 closing the settings panel when the right column gains something", () => {
  const NONE: ShellClientState = { snapshot: null, unsupported: false, changed: [], detail: null };
  // 内容版は、中身の替わった分野だけ進む。revised が偽なら、替わっても前の値のまま（送信の上限で要約に替わる時と、壊れて届いた値が戻る時）
  function receive(last: ShellClientState, input: Scene, { revised = true, streamId = "a" } = {}): ShellClientState {
    const sequence = (last.snapshot?.sequence ?? 0) + 1, value = scene(input);
    const domain = (unit: Unit) => {
      const held = last.snapshot?.current[unit], same = JSON.stringify({ ...held, contentRevision: "" }) === JSON.stringify({ ...value.current[unit], contentRevision: "" });
      return { ...value.current[unit], contentRevision: held == null || (revised && !same) ? String(sequence) : held.contentRevision };
    };
    const next = acceptSnapshot(last, JSON.stringify({ ...value, streamId, sequence, current: { ...value.current, weatherCurrent: domain("weatherCurrent"), landslide: domain("landslide") } }));
    expect(next.snapshot?.sequence).toBe(sequence);
    return next;
  }
  // 1 つ目の値の後に枠を開いたとして、2 つ目から後の値を受けた時に閉じるか
  function closes(...values: readonly Scene[]): boolean[] {
    let last = receive(NONE, values[0]);
    return values.slice(1).map((input) => { const before = last; last = receive(before, input); return addsWarning(before, last); });
  }
  const tokyo = (kinds: string, time = "12:30", more: Parameters<typeof area>[3] = {}) => area("13", T(time), [[OSHIMA, kinds]], more);
  const land = (kind: string, time = "12:40", op: Operation = "normal") => office(TOKYO, T(time), [[kind, [OSHIMA]]], op);
  const fukui = (kinds: string, ...upper: string[]) => area("18", T("12:30"), [["1820100", kinds]], { upper: upper.map((kind) => ["180000", kind] as const) });

  it.each<readonly [string, Scene, Scene]>([
    ["新しい警報", {}, { weather: [tokyo("05")] }],
    ["04 だけ。特別警報はもう出ている", { weather: [tokyo("39")] }, { weather: [tokyo("39"), fukui("04")] }],
    ["府県の層だけの特別警報（区域不明）", { weather: [fukui("05")] }, { weather: [fukui("05", "33")] }],
    ["土砂災害のレベル5", { weather: [tokyo("49")] }, { weather: [tokyo("49")], land: [land("39")], national: T("12:30") }],
    ["訓練の警報。通常の特別警報はもう出ている", { weather: [tokyo("39")] }, { weather: [tokyo("39"), tokyo("05", "12:30", { op: "training" })] }],
    ["通常の警報が出ている市町村の、同じ種別の訓練の警報", { weather: [tokyo("05")] }, { weather: [tokyo("05"), tokyo("05", "12:30", { op: "training" })] }],
    ["要約で初めて届いた特別警報", {}, { weather: "specialWarning" }],
    ["気象の要約の危険警報 → 特別警報", { weather: "danger" }, { weather: "specialWarning" }],
    ["気象の要約に加わった、同じ区分の土砂災害の要約", { weather: "specialWarning" }, { weather: "specialWarning", land: "specialWarning" }],
    ["段が下がって別のカードへ移った市町村", { weather: [tokyo("39")] }, { weather: [tokyo("49")] }],
    ["同じ種別に足された市町村", { weather: [tokyo("05")] }, { weather: [tokyo("05"), fukui("05")] }],
  ])("closes: %s", (_, before, after) => { expect(closes(before, after)).toEqual([true]); });

  it.each<readonly [string, Scene, Scene]>([
    ["同じ組の続報（時刻だけの変化）", { weather: [tokyo("05 49")] }, { weather: [tokyo("05 49", "12:41")] }],
    ["中身の替わっていない受信", { weather: [tokyo("05")], land: [land("39")] }, { weather: [tokyo("05")], land: [land("39")] }],
    ["解除だけ", { weather: [tokyo("05 39"), fukui("05")] }, { weather: [tokyo("05")] }],
    ["「再取得中」が消えただけ", { weather: [tokyo("05")], running: ["weatherCurrent"] }, { weather: [tokyo("05")] }],
    ["注意報だけが増えた", { weather: [tokyo("05")] }, { weather: [tokyo("05 16"), fukui("16 29")] }],
    ["同じ府県の「区域不明 1」→「区域不明 2」", { weather: [area("13", T("12:30"), [["1399800", "05"]])] }, { weather: [area("13", T("12:30"), [["1399800", "05"], ["1399900", "05"]])] }],
  ])("stays open: %s", (_, before, after) => { expect(closes(before, after)).toEqual([false]); });

  it("closes on a recurrence after the release, and only once for the scene of 2026-09-21", () => {
    expect(closes({ weather: [tokyo("05")] }, {}, { weather: [tokyo("05")] })).toEqual([false, true]); // 1 つ前の値だけと比べる
    // 12:39 → 12:40:12 土砂災害の報 → 12:51:07 全国の報（番号と時刻は実配信、値は手製）
    const weather = [tokyo("49")], raised = [land("39")];
    expect(closes({ weather, national: T("12:30") }, { weather, land: raised, national: T("12:30") }, { weather: [tokyo("39", "12:50")], land: raised, national: T("12:50") })).toEqual([true, false]);
  });

  it("compares by what is delivered, not by the revision or the stream", () => {
    const first = receive(NONE, { weather: [tokyo("39")] }), restarted = receive(first, { weather: [tokyo("39")] }, { streamId: "b" });
    expect([restarted.snapshot?.current.weatherCurrent.contentRevision, addsWarning(first, restarted)]).toEqual(["1", false]); // streamId だけが替わった同じ中身
    expect(addsWarning(first, receive(first, { weather: "specialWarning" }, { revised: false }))).toBe(true); // 内容版が同じまま要約に替わり、要約のカードが出る
    // 壊れて届いた土砂の値が、同じ内容版のまま正常に戻って、レベル5 が出る
    const input = { weather: [tokyo("49")], land: [land("39")], national: T("12:30") }, broken = receive(NONE, input), landslide = broken.snapshot?.current.landslide;
    if (landslide?.delivery === "full") Reflect.deleteProperty(landslide.wire.items[0], "lists");
    const back = receive(broken, input, { revised: false });
    expect([back.changed, broken.snapshot != null && warningsOf(broken.snapshot).faulty, addsWarning(broken, back)]).toEqual([[], true, true]);
  });

  it("closes when the values cannot be compared", () => {
    const first = receive(NONE, { weather: [tokyo("05")] }), broken = receive(first, {});
    if (broken.snapshot != null) Object.defineProperty(broken.snapshot, "current", { get: () => { throw new Error("test"); } });
    expect(addsWarning(first, broken)).toBe(true);
  });
});

// P4-WNA-T02 契約境界（P4-WNA-AC11）
describe("P4-WNA-T02 the fields that the arrivals of warnings read", () => {
  // 手で書き換える値。どの欄も外せる
  type Raw = { [key: string | number]: Raw } & Raw[];
  type Change = (snapshot: Raw) => void;
  const land = (op: Operation, kind = "49") => { const item = office(TOKYO, T("12:40"), [[kind, [OSHIMA]], ["77", [OSHIMA]]], op); return { ...item, lists: [...item.lists, { ...item.lists[0], role: "unreadable" as const, sys: null, facts: [] }] }; }, weather = (op: Operation, kind = "43") => area("13", T("12:40"), [[OSHIMA, kind]], { op, upper: [["130000", kind]] });
  const good = (kind = "43", slide = "49") => scene({ weather: [weather("training"), weather("normal", kind)], land: [land("training"), land("normal", slide)], national: T("12:40") });
  const changed = (change: Change, base = good()): DisplayWireSnapshot => { const copy = structuredClone(base); change(copy as unknown as Raw); return copy; };
  const readOf = (snapshot: DisplayWireSnapshot) => { const { read } = warningsOf(snapshot); return [read.weather, read.landslide]; };
  // [欄, 欄の在る所, 欄の名前, 型の違う値]
  type Field = readonly [name: string, at: (item: Raw) => Raw, key: string | number, wrong: unknown];
  const COMMON: readonly Field[] = [["op", (item) => item, "op", "ほか"], ["time", (item) => item, "time", 5], ["facts", (item) => item, "facts", "字"], ["facts の 1 件", (item) => item.facts, 0, null], ["lists", (item) => item, "lists", "字"], ["rows", (item) => item.lists[0], "rows", "字"], ["行", (item) => item.lists[0].rows, 0, OSHIMA], ["role", (item) => item.lists[0], "role", "ほか"], ["sys", (item) => item.lists[0], "sys", "ほか"], ["k", (item) => item, "k", "flood.river"]];
  const WEATHER: readonly Field[] = [...COMMON, ["prefecture", (item) => item.facts[0], 1, 13], ["市町村の番号", (item) => item.lists[0].rows[0], 0, 13], ["種別の番号の並び", (item) => item.lists[0].rows[0], 2, ["43"]], ["上の層の種別の番号の並び", (item) => item.lists[1].rows[0], 2, 43], ["上の層の行", (item) => item.lists[1].rows, 0, "字"],
    ["種別の行", (item) => item.lists[2].rows, 0, "字"], ["種別の番号", (item) => item.lists[2].rows[0], 0, 43], ["種別の名前", (item) => item.lists[2].rows[0], 1, 5], ["切れた字の text", (item) => item.lists[2].rows[0][1], "text", null], ["切れた字の cut", (item) => item.lists[2].rows[0][1], "cut", "false"]];
  const LANDSLIDE: readonly Field[] = [...COMMON, ["label", (item) => item.lists[0], "label", 5], ["一覧の facts", (item) => item.lists[0], "facts", "字"], ["一覧の facts の 1 件", (item) => item.lists[0].facts, 1, null], ["code", (item) => item.lists[0].facts[0], 1, 49], ["市町村の番号", (item) => item.lists[0].rows[0], 0, 13],
    ["知らない種別の rows", (item) => item.lists[1], "rows", "字"], ["知らない種別の行", (item) => item.lists[1].rows, 0, OSHIMA], ["知らない種別の市町村の番号", (item) => item.lists[1].rows[0], 0, 13], ["読めない所の rows", (item) => item.lists[2], "rows", "字"], ["読めない所の行", (item) => item.lists[2].rows, 0, OSHIMA]];
  const columns = (unit: Unit, fields: readonly Field[]) => [
    ...[["delivery", "ほか"], ["wire", null]].map(([key, wrong]): readonly [string, Change] => [`${unit} ${key}`, (raw) => { raw.current[unit][key as string] = wrong as unknown as Raw; }]), [`${unit} items`, (raw: Raw) => { raw.current[unit].wire.items = "字" as unknown as Raw; }] as const, [`${unit} 項目`, (raw: Raw) => { raw.current[unit].wire.items[0] = null as unknown as Raw; }] as const,
    ...[0, 1].flatMap((item) => fields.flatMap(([name, at, key, wrong]) => [undefined, wrong].map((value): readonly [string, Change] => [`${unit} ${item === 0 ? "訓練" : "通常"} ${name} ${value === undefined ? "無い" : "型が違う"}`, (raw) => { const place = at(raw.current[unit].wire.items[item]); if (value === undefined && !Array.isArray(place)) Reflect.deleteProperty(place, key); else place[key] = value as Raw; }]))),
  ];
  const time = (value: unknown): Change => (raw) => { raw.current.weatherCurrent.nationalReportMs = value as Raw; };
  const TIMES = ([["字", { normal: "12:40" }], ["日時に直せない数", { normal: 1e20 }], ["中身が無い", {}], ["並び", []], ["欄が字", "12:40"]] as const).map(([name, value]): readonly [string, Change] => [`nationalReportMs ${name}`, time(value)]);

  it("reads a domain only when every field has its type, and keeps the last stages over the values between", async () => {
    const bad = [...columns("weatherCurrent", WEATHER), ...TIMES].map((column) => [...column, [false, true]] as const), slides = columns("landslide", LANDSLIDE).map((column) => [...column, [true, false]] as const);
    expect([readOf(good()), readOf(await play(["VPWS50", fixture("15_18_01_250630_VPWS50")]))]).toEqual([[true, true], [true, true]]);
    for (const [name, change, want] of [...bad, ...slides]) {
      expect([name, readOf(changed(change))]).toEqual([name, want]);
      // 読めない値も、次の同じ値も 0 件。その次に段が上がれば 1 件
      let seen: Parameters<typeof warningArrivals>[0] = null;
      const counts = [good(), changed(change), good(), want[0] ? good("43", "39") : good("33")].map((value) => { const found = warningArrivals(seen, value); seen = found.seen; return found.fresh.length; });
      expect([name, counts]).toEqual([name, [0, 0, 0, 1]]);
    }
    expect(readOf(changed((raw) => { bad[0][1](raw); slides[0][1](raw); }))).toEqual([false, false]);
    // 読めた物: 前の FlEq の値・知らない番号・読めない時刻の字・無い名前
    const fine: readonly Change[] = [time(null), (raw) => { Reflect.deleteProperty(raw.current.weatherCurrent, "nationalReportMs"); }, time({ normal: null }), ...([["time", "きのう"], ["time", null]] as const).map(([key, value]): Change => (raw) => { for (const unit of ["weatherCurrent", "landslide"]) raw.current[unit].wire.items[1][key] = value as unknown as Raw; }),
      (raw) => { raw.current.weatherCurrent.wire.items[1].lists[0].rows[0][2] = "43 99" as unknown as Raw; }, (raw) => { raw.current.weatherCurrent.wire.items[1].lists[2].rows[0][1] = null as unknown as Raw; raw.current.landslide.wire.items[1].lists[0].label = null as unknown as Raw; }];
    for (const [i, change] of fine.entries()) expect([i, readOf(changed(change))]).toEqual([i, [true, true]]);
  });

  it("keeps the cards when only a field that the cards do not read is wrong, and drops the domain when a row they read is not a list", () => {
    const quiet: readonly Change[] = [(raw) => { raw.current.landslide.wire.items[1].lists[1].rows[0] = OSHIMA as unknown as Raw; }, (raw) => { raw.current.landslide.wire.items[1].lists[0].facts.push(null as unknown as Raw); }, (raw) => { raw.current.weatherCurrent.wire.items[1].lists[2].rows[0][1].cut = 0 as unknown as Raw; }, time({})];
    for (const [i, change] of quiet.entries()) expect([i, seen(changed(change)), readOf(changed(change))]).toEqual([i, seen(good()), i < 2 ? [true, false] : [false, true]]);
    const torn = changed((raw) => { raw.current.landslide.wire.items[1].lists[0].rows[0] = OSHIMA as unknown as Raw; });
    expect([warningsOf(torn).faulty, warningsOf(torn).areas.filter((item) => item.operation === "normal").flatMap((item) => item.kinds.map((kind) => kind.code))]).toEqual([true, ["43"]]);
  });
});
