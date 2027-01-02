import { describe, expect, it } from "vitest";

import type { ExecutionPlace } from "../../contracts/p3-execution-split.types";
import type { DisplayWireSnapshot, VocabItem } from "../../contracts/p4-display-wire.types";
import { rainsOf, readRain } from "../../src/display/screen/rains";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import { baseInput, fixture, material, projected, quietLosses } from "../display-wire/display-wire-fixture";

const headlineOf = (file: string): string => /<Headline>\s*<Text>([^<]*)</.exec(fixture(file))![1].trim();
// 期待は「時刻 雨量 場所」。電文の字を目で読んで書いた
const shown = (headline: string): readonly string[] | string => { const read = readRain(headline); return read.kind === "unread" ? read.text : read.rows.map((row) => `${row.time} ${row.amount} ${row.place}`); };

// P4-HRC-T01 受入条件（P4-HRC-AC02 (1)(4)・AC03）と corpus 履歴
describe("P4-HRC-T01 the headline of a record rain report", () => {
  // 見本と実配信の fixture。KJPTK と JPTK は同じ報の新しい形と古い形
  it.each<readonly [files: readonly string[], rows: readonly string[]]>([
    [["82_01_02_250630_VPBS50"], ["13:10 約100ミリ 美幌町付近", "13:10 93ミリ 美幌"]],
    [["phase6b_VPBS50_KJPDE202608201757_202608201757", "phase6b_VPOA50_JPDE202608201757_202608201757"], ["17:50 約100ミリ 北塩原村付近"]],
    [["phase6b_VPBS50_KJPTC202608211633_202608211633", "phase6b_VPOA50_JPTC202608211633_202608211633"], ["16:20 約110ミリ さいたま市付近"]],
    [["phase6b_VPBS50_KJPTC202608221709_202608221709", "phase6b_VPOA50_JPTC202608221709_202608221709"], ["17:00 約100ミリ 戸田市付近"]],
    [["phase6b_VPBS50_KJPTK202608221709_202608221709", "phase6b_VPOA50_JPTK202608221709_202608221709"], ["17:00 約100ミリ 北区付近", "17:00 約100ミリ 板橋区付近"]],
    [["phase6b_VPBS50_KJPTK202608221709_202608221717", "phase6b_VPOA50_JPTK202608221709_202608221717"], ["17:00 120ミリ以上 板橋区付近"]],
    [["phase6b_VPBS50_KJPTK202608221709_202608221727", "phase6b_VPOA50_JPTK202608221709_202608221727", "synthetic_VPBS50_KJPTK_correction"], ["17:20 約100ミリ 豊島区付近"]],
  ])("reads %j", (files, rows) => {
    for (const file of files) expect(shown(headlineOf(file)), file).toEqual(rows);
  });

  // repo に無い実配信（VPOA50）の字の写し
  it.each<readonly [at: string, headline: string, rows: readonly string[]]>([
    ["2025-09-05 13:05", "１３時静岡県で記録的短時間大雨\n菊川牧之原で１１４ミリ", ["13:00 114ミリ 菊川牧之原"]],
    ["2025-09-05 13:09", "１３時静岡県で記録的短時間大雨\n掛川市付近で約１２０ミリ\n牧之原市付近で約１２０ミリ\n掛川市粟ヶ岳で１１２ミリ\n島田市付近で約１１０ミリ",
      ["13:00 約120ミリ 掛川市付近", "13:00 約120ミリ 牧之原市付近", "13:00 112ミリ 掛川市粟ヶ岳", "13:00 約110ミリ 島田市付近"]],
    ["2025-09-05 13:18", "１３時１０分静岡県で記録的短時間大雨\n吉田町付近で約１１０ミリ", ["13:10 約110ミリ 吉田町付近"]],
    ["2025-09-05 13:28", "１３時２０分静岡県で記録的短時間大雨\n島田市付近で１２０ミリ以上\n焼津市付近で約１１０ミリ\n藤枝市付近で約１１０ミリ",
      ["13:20 120ミリ以上 島田市付近", "13:20 約110ミリ 焼津市付近", "13:20 約110ミリ 藤枝市付近"]],
    ["2025-09-05 13:46", "１３時３０分静岡県で記録的短時間大雨\n牧之原市付近で１２０ミリ以上", ["13:30 120ミリ以上 牧之原市付近"]],
    ["2025-08-10 22:20", "２２時１０分熊本県で記録的短時間大雨\n大津町付近で約１１０ミリ\n２２時熊本県で記録的短時間大雨\n菊池市付近で１２０ミリ以上\n長洲町付近で約１１０ミリ\n和水町付近で約１１０ミリ",
      ["22:10 約110ミリ 大津町付近", "22:00 120ミリ以上 菊池市付近", "22:00 約110ミリ 長洲町付近", "22:00 約110ミリ 和水町付近"]],
  ])("reads the report of %s", (_at, headline, rows) => { expect(shown(headline)).toEqual(rows); });

  it("reads 北海道, which has no 都・府・県", () => {
    expect(shown("１９時４０分北海道で記録的短時間大雨\n美幌町付近で約１１００ミリ")).toEqual(["19:40 約1100ミリ 美幌町付近"]);
    expect(shown("１９時４０分北海道で記録的短時間大雨\n美幌町付近で約１１０ミリ")).toEqual(["19:40 約110ミリ 美幌町付近"]);
  });

  it("reads a one digit hour and the closing sentence without its full stop", () => {
    expect(shown("１時、熊本県大津町で記録的短時間大雨。\n大津町付近で１時間に約１１０ミリ。\n猛烈な雨が降っており、災害発生の危険度が急激に高まっています")).toEqual(["01:00 約110ミリ 大津町付近"]);
  });

  // 1 行でも読めなければ、文の全部（数字だけ半角）
  const HEAD = "２２時熊本県で記録的短時間大雨\n", ROW = "菊池市付近で１２０ミリ以上\n";
  it.each<readonly [why: string, headline: string, text: string]>([
    ["an amount of five digits", `${HEAD}菊池市付近で約０１２００ミリ`, "22時熊本県で記録的短時間大雨\n菊池市付近で約01200ミリ"],
    ["a line of another form", `${HEAD}${ROW}長洲町から和水町にかけて約１１０ミリ`, "22時熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n長洲町から和水町にかけて約110ミリ"],
    ["no amount", "２２時熊本県で記録的短時間大雨", "22時熊本県で記録的短時間大雨"],
    ["a time line without its amount at the end", `${HEAD}${ROW}２２時１０分熊本県大津町で記録的短時間大雨`, "22時熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n22時10分熊本県大津町で記録的短時間大雨"],
    ["a time line without its amount at the top", `２２時１０分熊本県大津町で記録的短時間大雨\n${HEAD}${ROW}`, "22時10分熊本県大津町で記録的短時間大雨\n22時熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["a town of the time line without its own amount", `２２時熊本県菊池市、大津町で記録的短時間大雨\n${ROW}`, "22時熊本県菊池市、大津町で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["a town whose name ends another town's name", "１３時３０分大阪府大阪市、東大阪市で記録的短時間大雨\n東大阪市付近で１２０ミリ以上", "13時30分大阪府大阪市、東大阪市で記録的短時間大雨\n東大阪市付近で120ミリ以上"],
    ["a town of the first of two time lines without its own amount", `２２時１０分熊本県大津町で記録的短時間大雨\n${ROW}${HEAD}${ROW}`, "22時10分熊本県大津町で記録的短時間大雨\n菊池市付近で120ミリ以上\n22時熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["an amount before the time", `${ROW}${HEAD}${ROW}`, "菊池市付近で120ミリ以上\n22時熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["a comma in the place", `${HEAD}菊池市付近、長洲町付近で約１１０ミリ`, "22時熊本県で記録的短時間大雨\n菊池市付近、長洲町付近で約110ミリ"],
    ["a full stop in the place", `${HEAD}菊池市付近。長洲町付近で約１１０ミリ`, "22時熊本県で記録的短時間大雨\n菊池市付近。長洲町付近で約110ミリ"],
    ["an amount in the place", `${HEAD}菊池市付近で約１００ミリ長洲町付近で約１１０ミリ`, "22時熊本県で記録的短時間大雨\n菊池市付近で約100ミリ長洲町付近で約110ミリ"],
    ["a second time in the time line", `２２時１０分熊本県大津町、２２時菊池市で記録的短時間大雨\n${ROW}`, "22時10分熊本県大津町、22時菊池市で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["an approximate time", `２２時１０分ごろ熊本県で記録的短時間大雨\n${ROW}`, "22時10分ごろ熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["a word between the time and the prefecture", `２２時１０分　頃、熊本県で記録的短時間大雨\n${ROW}`, "22時10分　頃、熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["half past", `２２時半熊本県で記録的短時間大雨\n${ROW}`, "22時半熊本県で記録的短時間大雨\n菊池市付近で120ミリ以上\n"],
    ["an empty headline", "", ""],
  ])("does not read %s", (_why, headline, text) => { expect(readRain(headline)).toEqual({ kind: "unread", text }); });

  // 上限の 192 字と、2 単位の漢字の前で切れた 191 字。upTo(n) は、雨量の行の改行までで n 字になる文
  const TAIL = "で約１１０ミリ\n", CUT = "大津町付近で１１０ミリ";
  const upTo = (length: number): string => `${HEAD}${"あ".repeat(length - HEAD.length - TAIL.length)}${TAIL}`;
  it.each<readonly [why: string, headline: string, length: number, kind: "rows" | "unread"]>([
    ["the first character of the closing sentence", `${upTo(191)}猛`, 192, "rows"],
    ["an amount", `${upTo(192 - CUT.length)}${CUT}`, 192, "unread"],
    ["a line break", upTo(192), 192, "unread"],
    ["an amount one character before the limit", `${upTo(191 - CUT.length)}${CUT}`, 191, "unread"],
    ["an amount two characters before the limit", `${upTo(190 - CUT.length)}${CUT}`, 190, "rows"],
  ])("ends with %s", (_why, headline, length, kind) => {
    expect(headline).toHaveLength(length);
    const read = readRain(headline);
    expect(read.kind).toBe(kind);
    if (read.kind === "unread") expect(read.text.endsWith("…")).toBe(true);
  });
});

// 電文を、製品の気象防災速報の分野と射影へ通す
async function play(...files: readonly (readonly [headType: string, file: string])[]): Promise<DisplayWireSnapshot> {
  const { input } = await baseInput(), place: ExecutionPlace = placeOfHeadType("VPBS50"), at = Date.parse("2026-08-22T17:30:00+09:00");
  let state = restoreOwner({ runId: "run", place, clock: { wallTimeMs: at, monotonicMs: 1 },
    restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  let views = { ...input }, last: ReturnType<typeof projected> | null = null;
  for (const [i, [headType, file]] of files.entries()) {
    const decoded = material(fixture(file), headType);
    const step = receiveOwner(state, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: Date.parse(decoded.reportDateTimeRaw) + 1000, monotonicMs: i + 2 }, linkedUnitTable);
    state = step.state;
    for (const view of step.views) if (view.unit === "U-B") views = { ...views, briefing: view };
    last = projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, last?.state ?? null));
  }
  return last!.snapshot;
}

// 受入条件（P4-HRC-AC02 (2)・AC03 (5)(6)・AC04 (3)）
describe("P4-HRC-T01 the reports in a snapshot", () => {
  const seen = (snapshot: DisplayWireSnapshot) => rainsOf(snapshot).reports.map(({ pref, time, text }) => `${pref} ${time.slice(11)} ${text.kind === "rows" ? text.rows.map((row) => row.amount).join(" ") : text.text}`);
  const TC = ["VPBS50", "phase6b_VPBS50_KJPTC202608221709_202608221709"] as const, TK09 = ["VPBS50", "phase6b_VPBS50_KJPTK202608221709_202608221709"] as const, TK17 = ["VPBS50", "phase6b_VPBS50_KJPTK202608221709_202608221717"] as const;

  // 並べる前の順は、埼玉県・東京都（約100ミリ 2 件）・東京都（120ミリ以上）
  type Put = readonly [time: string, id: string, operation?: "training"];
  it.each<readonly [why: string, saitama: Put, tokyo: Put, strong: Put, order: readonly string[]]>([
    ["the prefecture of the newest report first", ["17:10:00", "a"], ["17:09:00", "b"], ["17:17:00", "c"], ["東京都 17:17:00 120ミリ以上", "東京都 17:09:00 約100ミリ 約100ミリ", "埼玉県 17:10:00 約100ミリ"]],
    ["by the second in the same minute", ["17:09:50", "c"], ["17:09:10", "a"], ["17:09:20", "b"], ["埼玉県 17:09:50 約100ミリ", "東京都 17:09:20 120ミリ以上", "東京都 17:09:10 約100ミリ 約100ミリ"]],
    ["by the id in the same second", ["17:09:00", "c"], ["17:09:00", "b"], ["17:09:00", "a"], ["東京都 17:09:00 120ミリ以上", "東京都 17:09:00 約100ミリ 約100ミリ", "埼玉県 17:09:00 約100ミリ"]],
    ["without moving the normal prefectures by a training report", ["17:10:00", "a"], ["17:09:00", "b"], ["17:20:00", "c", "training"], ["東京都 17:20:00 120ミリ以上", "埼玉県 17:10:00 約100ミリ", "東京都 17:09:00 約100ミリ 約100ミリ"]],
  ])("orders %s", async (_why, saitama, tokyo, strong, order) => {
    const snapshot = structuredClone(await play(TC, TK09, TK17)), { briefing } = snapshot.current;
    if (briefing.delivery !== "full") throw new Error("expected full");
    const items = [["埼玉県", "17:09", saitama], ["東京都", "17:09", tokyo], ["東京都", "17:17", strong]] as const;
    Reflect.set(briefing.wire, "items", items.map(([pref, at, [time, id, operation]]) => ({ ...briefing.wire.items.find((item) => item.title?.startsWith(pref) && item.time?.includes(`T${at}`))!,
      id, time: `2026-08-22T${time}+09:00`, op: operation ?? "normal" })));
    expect(seen(snapshot)).toEqual(order);
    expect(rainsOf(snapshot).faulty).toBe(false);
  });

  it("leaves other kinds out", async () => {
    const snapshot = await play(["VPBS50", "VPBS50_HJPNA202608270258"]), { briefing } = snapshot.current;
    expect(briefing.delivery === "full" && briefing.wire.items.length).toBe(1);
    expect(rainsOf(snapshot)).toEqual({ reports: [], summary: null, faulty: false, whole: true });
  });

  const WHOLE = "17時、埼玉県戸田市で記録的短時間大雨。\n戸田市付近で1時間に約100ミリ。\n猛烈な雨が降っており、災害発生の危険度が急激に高まっています。";
  // 情報タグが無いか表に無い報（P4-HRC-AC01 (1)）。title と headline は null なら届いた字のまま
  const SNOW = "長浜市で顕著な降雪を観測しました。", ROW = "埼玉県 17:09:00 約100ミリ", TITLE = "埼玉県気象防災速報";
  it.each<readonly [why: string, kinds: readonly string[], title: string | null, headline: string | null, shown: readonly string[], faulty: boolean]>([
    ["an unknown tag", ["unknown"], null, null, [ROW], false],
    ["an unknown tag, named only in the headline", ["unknown"], TITLE, null, [ROW], false],
    ["an unknown tag, named only in the title", ["unknown"], null, "猛烈な雨が降っています。", ["埼玉県 17:09:00 猛烈な雨が降っています。"], false],
    ["no tag", [], null, null, [`区域不明 17:09:00 ${WHOLE}`], false],
    ["a known tag beside an unknown one", ["shortSnow", "unknown"], null, null, [ROW], false],
    ["a known tag of another kind", ["linearRainObserved"], null, null, [], false],
    ["an unknown tag, named nowhere", ["unknown"], TITLE, SNOW, [], false],
    ["no tag, named nowhere", [], TITLE, SNOW, [], false],
    ["a kind that the wire does not have", ["rain"], null, null, [], true],
  ])("tells a report with %s", async (_why, kinds, title, headline, shown, faulty) => {
    const snapshot = structuredClone(await play(TC)), { briefing } = snapshot.current;
    if (briefing.delivery !== "full") throw new Error("expected full");
    const [item] = briefing.wire.items, [tag, ...others] = item.lists;
    Reflect.set(item, "lists", [...kinds.map((kind) => ({ ...tag, facts: [["kind", kind], ["condition", "謎の現象"]] })), ...others]);
    if (title != null) Reflect.set(item, "title", title);
    if (headline != null) Reflect.set(item, "texts", [["headline", headline]]);
    expect([seen(snapshot), rainsOf(snapshot).faulty]).toEqual([shown, faulty]);
  });

  it("includes the older form that arrived without its counterpart", async () => {
    expect(seen(await play(["VPOA50", "phase6b_VPOA50_JPTC202608221709_202608221709"], TK17))).toEqual(["東京都 17:17:00 120ミリ以上", "埼玉県 17:09:00 約100ミリ"]);
  });

  it("shows the whole headline of a report that mixes rain and snow", async () => {
    expect(seen(await play(["VPBS50", "synthetic_VPBS50_multi"]))).toEqual(["滋賀県 06:13:13 長浜市余呉町柳ヶ瀬で24日6時までの6時間で37センチの顕著な降雪を観測しました。この強い雪は24日夜遅くにかけて続く見込みです。湖北では、深刻な交通障害の発生するおそれが高まっています。"]);
  });

  it("reads a report of 90 characters that has the truncated mark", async () => {
    const snapshot = structuredClone(await play(TK09)), { briefing } = snapshot.current;
    if (briefing.delivery !== "full") throw new Error("expected full");
    const [item] = briefing.wire.items;
    Reflect.set(item, "facts", item.facts.map(([key, value]) => [key, key === "truncated" ? true : value]));
    expect(item.texts[0][1]).toHaveLength(90);
    expect(seen(snapshot)).toEqual(["東京都 17:09:00 約100ミリ 約100ミリ"]);
  });

  it.each<readonly [why: string, codes: readonly string[], shown: string]>([
    ["two areas of one prefecture", ["110010", "110020"], "埼玉県 17:09:00 約100ミリ"],
    ["an unknown code", ["990000"], `区域不明 17:09:00 ${WHOLE}`],
    ["two prefectures", ["130010", "110010"], `区域不明 17:09:00 ${WHOLE}`],
  ])("names the prefecture from %s", async (_why, codes, shown) => {
    const snapshot = structuredClone(await play(TC)), { briefing } = snapshot.current;
    if (briefing.delivery !== "full") throw new Error("expected full");
    Reflect.set(briefing.wire.items[0].lists[0], "rows", codes.map((code) => [code, "どこか"]));
    expect(seen(snapshot)).toEqual([shown]);
  });

  it.each<readonly [why: string, spoil: (item: VocabItem) => void]>([
    ["no time", (item) => Reflect.set(item, "time", null)],
    ["an unknown tag and no headline", (item) => { Reflect.set(item.lists[0], "facts", [["kind", "unknown"]]); Reflect.set(item, "title", null); Reflect.set(item, "texts", []); }],
    ["an unknown tag and a title that is a list", (item) => { Reflect.set(item.lists[0], "facts", [["kind", "unknown"]]); Reflect.set(item, "title", ["記録的短時間大雨"]); }],
    ["a list without its role", (item) => Reflect.deleteProperty(item.lists[0], "role")],
  ])("drops only the report with %s", async (_why, spoil) => {
    const snapshot = structuredClone(await play(TC, TK17)), { briefing } = snapshot.current;
    if (briefing.delivery !== "full") throw new Error("expected full");
    spoil(briefing.wire.items[0]); // 並びの先の報（東京都）を壊す
    expect(seen(snapshot)).toEqual(["埼玉県 17:09:00 約100ミリ"]);
    expect(rainsOf(snapshot).faulty).toBe(true);
  });
});
