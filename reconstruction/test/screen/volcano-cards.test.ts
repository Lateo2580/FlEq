import { beforeAll, describe, expect, it } from "vitest";

import type { ShellCard, ShellClientState, ShellFrameInput, ShellRow } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, EewCard } from "../../contracts/p4-display-wire.types";
import { volcanoArrivals, warningArrivals } from "../../src/display/screen/arrivals";
import { CARD_SOURCES } from "../../src/display/screen/cards";
import { arrangeFrame, screenFrame } from "../../src/display/screen/frame";
import { columnBox, paginateColumn } from "../../src/display/screen/layout";
import { arrivePages, pressPages, settlePages } from "../../src/display/screen/pages";
import type { PageState } from "../../src/display/screen/pages";
import { recentVolcanoes, volcanoCards } from "../../src/display/screen/volcano-cards";
import { addsWarning } from "../../src/display/screen/warning-cards";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import type { DisplayWireInput, DisplayWireState } from "../../src/view-projector/display-wire";
import { baseInput, fixture, material, projected, quietLosses } from "../display-wire/display-wire-fixture";

const DAY = 86_400_000, at = (time: string): number => Date.parse(`2026-${time}+09:00`);

// ---- 電文を受信の順に、製品の火山の分野と射影へ通す。受けた報ごとの、画面への値を返す ----
async function play(...xmls: readonly string[]): Promise<DisplayWireSnapshot[]> {
  const { input } = await baseInput(), place = placeOfHeadType("VFVO50"), out: DisplayWireSnapshot[] = [];
  let owner = restoreOwner({ runId: "run", place, clock: { wallTimeMs: Date.parse("2020-05-01T00:00:00+09:00"), monotonicMs: 1 }, restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
  let views: DisplayWireInput["views"] = input, previous: DisplayWireState | null = null;
  for (const [i, decoded] of xmls.map((xml) => material(xml, "VFVO50")).entries()) {
    const step = receiveOwner(owner, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, { wallTimeMs: Date.parse(decoded.reportDateTimeRaw) + 1000, monotonicMs: i + 1 }, linkedUnitTable);
    owner = step.state;
    for (const view of step.views) if (view.unit === "U-V") views = { ...views, volcano: view };
    const result = projected(projectDisplayWire({ projection: { ...input, displayChanges: step.displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, previous));
    previous = result.state; out.push(result.snapshot);
  }
  return out;
}

// ---- 手製の、画面への値。時刻の字は「06-03T08:00:00」の形で、[発表, 版] を別に書ける ----
type Time = string | readonly [report: string, control: string | null] | null;
type Own = Readonly<{ op?: string; land?: string | null; sea?: string | null; landAt?: Time; seaAt?: Time; gone?: "land" | "sea"; words?: string | null; cities?: readonly string[]; released?: readonly string[]; unread?: boolean; facts?: Readonly<Record<string, unknown>>; marks?: readonly string[] }>;
const NAMES: Readonly<Record<string, string>> = { 12: "レベル２（火口周辺規制）", 13: "レベル３（入山規制）", 14: "レベル４（高齢者等避難）", 15: "レベル５（避難）", 22: "火口周辺危険", 23: "入山危険", 24: "山麓厳重警戒", 25: "居住地域厳重警戒", 36: "周辺海域警戒", 99: "新しい区分" };
const ENDED: Readonly<Record<string, string>> = { 11: "レベル１（活火山であることに留意）", 21: "活火山であることに留意", 35: "活火山であることに留意（海底火山）" };
const WORDS = "火口から概ね１．５ｋｍ\n　の範囲。次の文。";
function volcano(name: string | null, { op = "normal", land = "13", sea = null, landAt = "06-03T08:00:00", seaAt = null, gone, words = WORDS, cities = ["1042500"], released = [], unread = false, facts = {}, marks = [] }: Own = {}, code = "306"): object {
  const stamp = (time: Time) => { if (time == null) return undefined; const [report, control] = typeof time === "string" ? [time, time] : time; return [at(report), control == null ? null : at(control)]; };
  const kind = (side: string, own: string | null, ended: boolean) => [[`${side}.code`, own], [`${side}.name`, own == null ? null : NAMES[own] ?? ENDED[own]], [`${side}.condition`, own == null ? null : ended ? "解除" : "発表"]];
  const warned = { land: land == null || gone === "land" ? undefined : stamp(landAt), sea: sea == null || gone === "sea" ? undefined : stamp(seaAt) };
  return { id: `${op}-${name ?? "?"}`, rev: "1", op, title: null, time: null, serial: null, marks, unread, ref: null, k: "volcano.alert", special: null, texts: words == null ? [] : [["headline", "見出し"], ["prevention", words]],
    facts: Object.entries({ volcanoCode: code, volcanoName: name, ...Object.fromEntries([...kind("landKind", land, gone === "land"), ...kind("marineKind", sea, gone === "sea")]), marineUnconfirmed: false, marineUnread: false, truncated: false, ...facts }),
    lists: [["火口周辺警報", cities] as const, ["噴火予報：警報解除", released] as const].map(([label, codes]) => ({ role: "municipalities", label, sys: "municipality", cols: [], facts: [], rows: codes.map((city) => [city, null]), omitted: 0 })), ...(warned.land == null && warned.sea == null ? {} : { warned }) };
}
type Scene = Readonly<{ volcanoes?: readonly object[] | number | "broken"; flood?: readonly (readonly [name: string, time: string])[] | "summary"; warnings?: number; special?: string; weather?: "summary" | "broken"; landslide?: "summary"; cancels?: readonly string[]; running?: boolean; scale?: 100 | 80 }>;
// 右の列へ下りた取消。震源の字の長さで、震源が 1 行か 2 行になる
const cancelOf = (hypo: string, i: number): EewCard => ({ eventId: `e${i}`, operation: "normal", letter: i === 0 ? "A" : "B", warning: true, serial: 1, final: false, reportTime: "2026-06-03T08:29:00+09:00", max: { f: null, t: null }, hypo: { text: hypo, cut: false }, mag: null, depth: null, epi: null, assumed: false, detectOnly: false, place: null, lg: { f: null, t: null },
  unread: false, marks: [], unknownAreas: 0, dupAreas: 0, ref: { id: `e${i}`, rev: "1" }, cancel: { at: "2026-06-03T08:29:30+09:00", text: { text: "先ほどの、緊急地震速報（警報）を取り消します。", cut: false }, form: "small" }, slot: { column: "right", row: i === 0 ? 0 : 1 }, mini: [] });
let empty: DisplayWireSnapshot;
beforeAll(async () => { [empty] = await play(fixture("45_01_01_200522_VFVO50")); });
// warnings は暴風警報の都道府県の数、special は北海道の特別警報の番号。volcanoes の数は、要約で届いた通常の件数
function scene({ volcanoes = [], flood = [], warnings = 0, special = "", weather, landslide, cancels = [], running = false, scale = 100 }: Scene): DisplayWireSnapshot {
  const { current } = empty, items = (unit: "volcano" | "flood" | "weatherCurrent" | "landslide", more: object = {}) => { const [own, ...rest] = current[unit].items; return [{ ...own, updatedAt: at("06-03T08:25:00"), activeCount: 0, highestSeverity: null, unknownCode: {}, confirmation: { state: "confirmed", confirmedAt: null }, ...more }, ...rest]; };
  const full = (own: readonly unknown[]) => ({ delivery: "full", wire: { items: own, facts: [] }, cards: [] }), summary = { delivery: "summary", reason: "snapshotBudget", originalBytes: 2, budgetBytes: 1 }, broken = { ...full([]), wire: null };
  const areas = Array.from({ length: Math.max(warnings, special === "" ? 0 : 1) }, (_, i) => String(i + 1).padStart(2, "0")).map((pref, i) => ({ id: `w${pref}`, k: "weatherCurrent.area", op: "normal", time: "2026-06-03T07:00:00+09:00", facts: [["prefecture", pref]],
    lists: [{ role: "areas", sys: "municipality", cols: ["kinds"], facts: [], rows: [[`${pref}99900`, null, `${warnings > 0 ? "05" : ""} ${i === 0 ? special : ""}`.trim()]], omitted: 0 }] }));
  const rivers = flood === "summary" ? [] : flood.map(([name, time]) => ({ id: name, op: "normal", title: null, time: `2026-${time}+09:00`, k: "flood.event", facts: [["areaName", name]], texts: [], lists: [{ role: "kinds", label: null, facts: [["level", 5]], rows: [], omitted: 0 }], special: { kind: "floodSeries" } }));
  const values: object = { volcano: { ...current.volcano, items: items("volcano", { activeCount: typeof volcanoes === "number" ? volcanoes : 0, ...(running ? { confirmation: { state: "partial", confirmedAt: null } } : {}) }), ...(typeof volcanoes === "number" ? summary : volcanoes === "broken" ? broken : full(volcanoes)) },
    flood: { ...current.flood, items: items("flood", flood === "summary" ? { highestSeverity: "specialWarning" } : {}), ...(flood === "summary" ? summary : full(rivers)) }, landslide: { ...current.landslide, items: items("landslide", landslide == null ? {} : { highestSeverity: "warning" }), ...(landslide == null ? full([]) : summary) }, eew: { ...current.eew, wire: { ...current.eew.wire, cards: cancels.map(cancelOf) } },
    weatherCurrent: { ...current.weatherCurrent, items: items("weatherCurrent", weather === "summary" ? { highestSeverity: "warning" } : {}), ...(weather === "summary" ? summary : weather === "broken" ? broken : full(areas)) } };
  return { ...empty, connection: { ...empty.connection, state: "connected" }, recovery: { ...empty.recovery, progress: running ? [{ unit: "U-V", state: "running" }] : [] }, current: Object.assign({}, empty.current, values), ...Object({ host: { failure: null, lostFrameAt: null, faults: [], scale } }) };
}

// ---- カードを読む ----
const SOURCES = CARD_SOURCES.filter(({ title }) => ["緊急地震速報", "気象警報", "洪水", "噴火警報"].includes(title));
const cardsOf = (snapshot: DisplayWireSnapshot, nowMs: number): ShellCard[] => SOURCES.flatMap(({ source }) => source(snapshot, nowMs).map((make) => make())).sort((a, b) => a.place - b.place);
const linesOf = ({ texts }: ShellRow): string[] => texts.map((part) => (part.kind === "text" ? part.text : part.texts.map(({ text }) => text.trim()).join(" ")));
// 見出しだけは、行の中の字が別々の時も 1 つにつなぐ
const wordsOf = (rows: readonly ShellRow[]): string[] => rows.flatMap((row) => (row.token === "warn-head" ? [linesOf(row).join(" ")] : linesOf(row)));
const cardWords = ({ forms: [{ head, body }] }: ShellCard): string[] => wordsOf([...head, ...body]);
const heightOf = ({ forms: [{ head, body }] }: ShellCard): number => [...head, ...body].reduce((sum, { height }) => sum + height, 0);
const NOW = at("06-03T08:30:00");
const show = (input: Scene) => cardsOf(scene(input), NOW).filter(({ id }) => id.startsWith("volcano:")).map((card) => [card.place, card.coveredName, ...cardWords(card)]);
const small = (input: Scene) => cardsOf(scene(input), NOW).filter(({ id }) => id === "warning:small").flatMap(cardWords);
const divide = (input: Scene) => paginateColumn("right", cardsOf(scene(input), NOW), columnBox("right", input.scale)).pages;
const frameInput = (snapshot: DisplayWireSnapshot, pages?: PageState): ShellFrameInput => ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: NOW, page: { left: 0, right: pages?.right?.page ?? 0 }, stopped: { left: false, right: pages?.right?.stopped != null }, innerPage: {},
  shell: { open: false, raised: [], rightRaised: false, rightCards: true, eew: [], report: [], base: [] }, silent: false, map: null, tsunamiLines: null, lit: (pages?.warningNews?.lit ?? []).map(({ id }) => id) });

// P4-VCC-T02 受入条件（P4-VCC-AC02・AC03・AC04）
describe("P4-VCC-T02 the cards from sample telegrams", () => {
  const asama = fixture("45_01_01_200522_VFVO50"), issued = Date.parse(/<ReportDateTime>([^<]*)</.exec(asama)?.[1] ?? "");
  it("shows the range and the municipalities of Mt. Asama for 24 hours", async () => {
    const [snapshot] = await play(asama), day = new Date(issued + 9 * 3_600_000).getUTCDate(), times = [issued + DAY - 1, issued + DAY];
    expect(times.map((now) => cardsOf(snapshot, now).map((card) => [card.place, heightOf(card), ...cardWords(card)]))).toEqual([
      [[5.4, 383.5, "火口周辺警報", "レベル3 入山規制", `浅間山 5/${day}`, "山頂火口から概ね4kmの範囲では、", "弾道を描いて飛散する大きな噴石や", "火砕流に警戒してください。", "群馬県　嬬恋村", "長野県　小諸市 軽井沢町 御代田町"]],
      [[6.1, 196, "火口周辺警報", "レベル3 入山規制", `浅間山 5/${day}`]]]);
    expect(times.map((now) => recentVolcanoes(snapshot, now) !== "")).toEqual([true, false]);
  });

  it("keeps the sentence of Mt. Hakone, and puts it on the small card", async () => {
    const [snapshot] = await play(fixture("45_02_01_200522_VFVO50"));
    expect(cardsOf(snapshot, Date.parse("2020-05-30T00:00:00+09:00")).map((card) => [card.place, ...cardWords(card)])).toEqual([[0, "特別警報 5/22", "噴火警報 箱根山"],
      [3.3, "噴火警報（居住地域）", "レベル5 避難", "箱根山 5/22", "危険な居住地域では、", "市町村の指示に従い、", "避難してください。", "神奈川県　箱根町"]]);
  });

  it("has Mt. Asama on exactly one card while the level goes 3, 4, 3", async () => {
    const report = (code: string, name: string, hours: number) => asama.replace(/レベル３（入山規制）(<\/Name>\s*<Code>)13/g, `${name}$1${code}`).replace(/<((?:Report|Target)?DateTime)>([^<]*)</g, (_, tag: string, time: string) => `<${tag}>${new Date(Date.parse(time) + hours * 3_600_000).toISOString().replace(".000", "")}<`);
    const steps = await play(report("13", "レベル３（入山規制）", 0), report("14", "レベル４（高齢者等避難）", 1), report("13", "レベル３（入山規制）", 2));
    expect(steps.map((snapshot) => cardsOf(snapshot, issued + 3 * 3_600_000).filter((card) => cardWords(card).some((word) => word.includes("浅間山"))).map(({ id }) => id)))
      .toEqual([["volcano:normal:crater"], ["warning:small", "volcano:normal:residential"], ["volcano:normal:crater"]]);
  });
});

// P4-VCC-T03 契約境界（P4-VCC-AC02・AC03・AC04・AC05・AC07）
describe("P4-VCC-T03 the cards from hand-made values", () => {
  const LAND = ["火口から概ね1.5kmの範囲。", "群馬県　嬬恋村"], CRATER = "火口周辺警報", HOME = "噴火警報（居住地域）", THREE = "レベル3 入山規制", quiet = { words: null, cities: [] };
  const hakone = (time: Time, name = "箱根山") => volcano(name, { land: "15", landAt: time }), FLOOD = [["川", "06-03T08:10:00"]] as const;
  const rows: readonly (readonly [string, () => unknown, unknown])[] = [
    ["every kind in the order of the contract", () => show({ volcanoes: Object.keys({ ...NAMES, ...ENDED }).map((code) => volcano(`山${code}`, { land: code, ...quiet })) }), [
      [3.3, HOME, HOME, "レベル5 避難", "山15 08:00", "居住地域厳重警戒", "山25 08:00", "レベル4 高齢者等避難", "山14 08:00", "山麓厳重警戒", "山24 08:00"],
      [5.4, CRATER, CRATER, THREE, "山13 08:00", "入山危険", "山23 08:00", "レベル2 火口周辺規制", "山12 08:00", "火口周辺危険", "山22 08:00", "周辺海域警戒", "山36 08:00", "新しい区分", "山99 08:00"]]],
    ["the newest first, then those without a time by number", () => show({ volcanoes: [volcano("乙", { landAt: null }, "20"), volcano("甲", { landAt: null }, "3"), volcano("丙", { ...quiet, landAt: "06-02T08:00:00" }, "1"), volcano("丁", { ...quiet, landAt: "06-04T09:00:00" }, "2")] }), [[5.4, CRATER, CRATER, THREE, "丁 6/4", "丙 6/2", "甲", "乙"]]],
    ["land and sea, each way", () => [volcano("島", { sea: "36", seaAt: "06-03T08:10:00" }), volcano("島", { land: "22", sea: "13", ...quiet })].map((own) => show({ volcanoes: [own] })[0]), [[5.4, CRATER, CRATER, THREE, "島 08:10", "周辺海域警戒", ...LAND], [5.4, CRATER, CRATER, THREE, "島 08:00", "火口周辺危険"]]],
    ["land ended, sea ended, and both", () => [volcano("島", { sea: "36", seaAt: "06-03T08:10:00", gone: "land" }), volcano("島", { sea: "36", gone: "sea" }), volcano("島", { gone: "land" })].map((own) => show({ volcanoes: [own] })), [[[5.4, CRATER, CRATER, "周辺海域警戒", "島 08:10"]], [[5.4, CRATER, CRATER, THREE, "島 08:00", ...LAND]], []]],
    ["a day without any time", () => show({ volcanoes: [volcano("山", { landAt: null })] }), [[6.1, CRATER, CRATER, THREE, "山"]]],
    ["a long name leaves the room of the date", () => show({ volcanoes: [volcano("草津白根山（白根山（湯釜付近））", quiet)] }), [[5.4, CRATER, CRATER, THREE, "草津白根山（白根山 08:00", "（湯釜付近））"]]],
    ["municipalities without a name", () => show({ volcanoes: [volcano("山", { words: "字だけ", cities: ["1042500", "1099999", "9900000", "9900001"] })] })[0].slice(5), ["字だけ", "群馬県　嬬恋村 区域不明 1", "区域不明 2"]],
    // 実不具合（レビュー）: 名前の空いた電文が、同じ小見出しのほかの火山の「避難」を消した
    ["an empty name of the kind", () => show({ volcanoes: [volcano("新", { land: "15", ...quiet, facts: { "landKind.name": "" } }), volcano("古", { land: "15", ...quiet, landAt: "06-03T07:00:00" })] })[0].slice(2), [HOME, "レベル5 避難", "新 08:00", "古 07:00"]],
    ["municipalities whose warning was released", () => show({ volcanoes: [volcano("山", { words: null, released: ["1042600"] }), volcano("島", { words: null, cities: [], released: ["1042600"], landAt: "06-03T07:00:00" })] })[0].slice(4), ["山 08:00", "群馬県　嬬恋村", "島 07:00"]],
    ["training and test", () => show({ volcanoes: ["training", "test"].flatMap((op) => ["15", "13"].map((land) => volcano("山", { op, land, ...quiet, landAt: "05-01T08:00:00" }))) }), [[9.2, "訓練", `訓練　${HOME}`, "レベル5 避難", "山 5/1"], [9.4, "訓練", `訓練　${CRATER}`, THREE, "山 5/1"],
      [12.2, "試験", `試験　${HOME}`, "レベル5 避難", "山 5/1"], [12.4, "試験", `試験　${CRATER}`, THREE, "山 5/1"]]],
    ["再取得中 on the normal cards only", () => [...show({ running: true, volcanoes: [volcano("山", quiet), volcano("山", { ...quiet, op: "training" })] }).map(([, , head]) => head), small({ running: true, volcanoes: [hakone("06-03T08:00:00")] })[0]], [`${CRATER} 再取得中`, `訓練　${CRATER}`, "特別警報 再取得中"]],
    ["the summary", () => [show({ volcanoes: 0 }), show({ volcanoes: 1 }), small({ volcanoes: 1 })], [[], [[3.3, "火山", "火山 08:25", "内容を表示できません"]], []]],
    ["the marks", () => [{ unread: true }, { facts: { marineUnread: true } }, { facts: { truncated: true } }, { marks: ["unconfirmed"] }, { facts: { marineUnconfirmed: true }, unread: true }].map((more) => show({ volcanoes: [volcano("山", { cities: [], words: "字。", ...more })] })[0].slice(4)),
      [...Array<string[]>(3).fill(["山 08:00", "字。", "表示できない情報があります"]), ["山 08:00", "字。", "情報が未確認"], ["山 08:00", "字。", "表示できない情報があります", "情報が未確認"]]],
    ["the small card with one river and one volcano", () => [small({ flood: FLOOD, volcanoes: [hakone("06-03T08:20:00")] }), small({ flood: FLOOD, volcanoes: [hakone(null)] })], [["特別警報 08:20", "噴火警報 箱根山", "レベル5氾濫 川"], ["特別警報 08:10", "レベル5氾濫 川", "噴火警報 箱根山"]]],
    ["the small card with two rivers and two volcanoes", () => small({ flood: [["川", "06-03T08:20:00"], ["沢", "06-03T08:00:00"]], volcanoes: [hakone("06-03T08:10:00"), hakone("06-03T08:05:00", "浅間山")] }), ["特別警報 08:20", "レベル5氾濫 川", "沢", "噴火警報 2 件"]],
    ["the small card with the summary of the rivers", () => [small({ flood: "summary", volcanoes: [hakone("06-03T08:20:00")] }), small({ flood: "summary", volcanoes: [hakone("06-03T08:28:00"), hakone("06-03T08:10:00", "浅間山")] })], [["特別警報 08:25", "レベル5氾濫", "川の名前を表示できません", "噴火警報 箱根山"], ["特別警報 08:28", "噴火警報 2 件", "レベル5氾濫", "川の名前を表示できません"]]],
    ["the small card of yesterday, and without a time", () => [small({ volcanoes: [hakone("06-02T08:20:00")] }), small({ volcanoes: [hakone(null)] })], [["特別警報 6/2", "噴火警報 箱根山"], ["特別警報 時刻不明", "噴火警報 箱根山"]]],
    ["the small card with a long name, and with four volcanoes", () => [small({ flood: FLOOD, volcanoes: [hakone("06-03T08:20:00", "霧島山（えびの高原（硫黄山）周辺）")] }), small({ volcanoes: [1, 2, 3, 4].map((n) => hakone(`06-03T08:2${9 - n}:00`, `山${n}`)) })], [["特別警報 08:20", "噴火警報", expect.stringMatching(/^霧島山.*山）周辺）$/), "レベル5氾濫 川"], ["特別警報 08:28", "噴火警報 山1", "山2", "ほか 2"]]],
  ];
  for (const [name, read, want] of rows) it(name, () => { expect(read()).toEqual(want); });

  it("has the height of the contract, and repeats the headings on the next page", () => {
    const five = [volcano("口永良部島", { ...quiet, landAt: "06-01T08:00:00" }), volcano("桜島", { ...quiet, landAt: null }), volcano("浅間山", { ...quiet, landAt: "06-02T08:00:00" }), volcano("諏訪之瀬島", { land: "12", ...quiet, landAt: "06-01T08:00:00" }), volcano("阿蘇山", { land: "12", ...quiet, landAt: null })];
    expect(cardsOf(scene({ volcanoes: five }), NOW).map(heightOf)).toEqual([438.5]);
    const many = Array.from({ length: 40 }, (_, i) => volcano(`山${i}`, quiet, String(i)));
    for (const scale of [100, 80] as const) {
      const slices = divide({ volcanoes: many, scale }).flatMap(({ cards }) => cards);
      expect(slices.length).toBeGreaterThan(1);
      expect(slices.map(({ rows: own }) => wordsOf(own).slice(0, 2))).toEqual(slices.map((_, i) => [i === 0 ? CRATER : `${CRATER}（続き）`, THREE]));
      expect(slices.flatMap(({ rows: own }) => own.flatMap(({ id }) => id ?? [])).length).toBe(40);
    }
    // 火山の途中からのページは、小見出しの所に火山の名前。「再取得中」と一緒でも「（続き）」が残る
    const split = (land: string, running: boolean) => divide({ running, volcanoes: [volcano("長い山", { land, words: "長い文です、".repeat(90) })] }).map(({ cards: [{ rows: own }] }) => wordsOf(own).slice(0, 2));
    expect([split("13", false), split("13", true), split("23", false)]).toEqual([[[CRATER, THREE], [`${CRATER}（続き）`, "レベル3 長い山（続き）"]], [[`${CRATER} 再取得中`, THREE], [`${CRATER}（続き） 再取得中`, "レベル3 長い山（続き）"]], [[CRATER, "入山危険"], [`${CRATER}（続き）`, "入山危険　長い山（続き）"]]]);
  });

  // 実不具合（レビューの P1）: 取消の高さを数えず、市町村の行が画面の下へ出た。取消も製品の登録のカードで、どの行も 1 回ずつ列の中に在る
  it("keeps every row on the screen under cancelled early warnings, summaries, rivers and the small card", () => {
    const cities = ["1042500", "2020800", "2032100", "2032300"], volcanoes = [volcano("浅間山", { cities }), volcano("霧島山（えびの高原（硫黄山）周辺）", { land: "12", cities, unread: true, marks: ["unconfirmed"] }), volcano("長い山", { land: "23", words: "長い文です、".repeat(60), cities })];
    const home = volcano("箱根山", { land: "15", cities }), flood = [["川", "06-03T08:10:00"], ["沢", "06-03T08:00:00"]] as const, one = "能登半島沖", two = "石川県能登地方の北の沖合の、とても長い名前の場所";
    let seen = 0;
    for (const scale of [100, 80] as const) for (const cancels of [[one], [one, one], [two, two]]) for (const more of [{}, { weather: "summary" }, { weather: "summary", landslide: "summary" }, { flood }, { flood, weather: "summary", landslide: "summary" }, { special: "33 35 36", warnings: 47, flood }] as const) for (const own of [volcanoes, [...volcanoes, home]]) {
      const input: Scene = { scale, cancels, volcanoes: own, ...more }, made = cardsOf(scene(input), NOW), pages = divide(input), box = columnBox("right", scale), where = JSON.stringify([scale, cancels.length, cancels[0], more, own.length]);
      expect([where, made.filter(({ id, slot }) => id.startsWith("eew:") && slot == null).length]).toEqual([where, cancels.length]);
      const bottom = Math.max(...pages.flatMap(({ cards }) => cards.map(({ rect }) => rect.y + rect.h)));
      expect([where, bottom > box.y + box.h ? bottom : "列の中"]).toEqual([where, "列の中"]);
      const ids = (rows: readonly ShellRow[]) => rows.flatMap(({ id }) => (id?.startsWith("volcano:") === true ? [id] : []));
      expect([where, pages.flatMap(({ cards }) => cards.flatMap(({ rows: drawn }) => ids(drawn)))]).toEqual([where, made.flatMap(({ forms: [{ body }] }) => ids(body))]);
      seen += 1;
    }
    expect(seen).toBe(72);
  });

  it("keeps the small card and the bottom of the column with every other card, at both scales", () => {
    const cities = ["1042500", "2020800", "2032100", "2032300"];
    for (const scale of [100, 80] as const) for (const special of ["33", "33 35 36"]) {
      const pages = divide({ scale, special, warnings: 47, flood: [["川", "06-03T08:10:00"], ["沢", "06-03T08:00:00"]], volcanoes: [...["15", "14", "13", "12"].map((land) => volcano(`山${land}`, { land, cities })), volcano("長い山", { land: "15", words: "長い文です、".repeat(60) }), volcano("訓練の山", { op: "training" })] });
      expect(pages.every(({ cards }) => cards.some(({ id }) => id === "warning:small"))).toBe(true);
      const box = columnBox("right", scale), words = pages.flatMap(({ cards }) => cards.flatMap(({ rows: own }) => wordsOf(own)));
      expect(Math.max(...pages.flatMap(({ cards }) => cards.map(({ rect }) => rect.y + rect.h)))).toBeLessThanOrEqual(box.y + box.h);
      for (const name of ["山15", "山14", "山13", "山12", "長い山"]) expect(words).toContain(`${name} 08:00`);
    }
  });

  it("puts the boxes of the river and the volcano under the boxes and the prefectures of the weather before the small card is lost", () => {
    const input: Scene = { special: "32 33 35 36 37 38", landslide: "summary", flood: [["川", "06-03T08:20:00"], ["沢", "06-03T08:00:00"]], volcanoes: [hakone("06-03T08:10:00"), hakone("06-03T08:05:00", "浅間山")] }, pages = divide(input);
    for (const { cards } of pages) expect(cards.filter(({ id }) => id === "warning:small").map(({ rows: own }) => wordsOf(own).slice(1))).toEqual([["種別不明 種別不明 種別不明", "種別不明 種別不明 種別不明", "北海道", "レベル5氾濫 噴火警報"]]);
    // 短い形にしても、下のカードの本文の行は 1 つも落とさない
    const ids = (rows: readonly ShellRow[]) => rows.flatMap(({ id }) => (id == null ? [] : [id]));
    expect(pages.flatMap(({ cards }) => cards.flatMap(({ rows: own }) => ids(own)))).toEqual(cardsOf(scene(input), NOW).flatMap(({ forms: [{ body }] }) => ids(body)));
    // 川と火山だけの日は、府県が届いていない。空の行を作らない。気象だけの日も同じ
    const alone = cardsOf(scene({ ...input, special: undefined, landslide: undefined }), NOW).find(({ id }) => id === "warning:small")!;
    expect(alone.lastForms!.map(({ head }) => [wordsOf(head).slice(1), head.at(-1)!.height])).toEqual([[["レベル5氾濫 噴火警報"], 45.5]]);
    const dry = cardsOf(scene({ special: "33", landslide: undefined }), NOW).find(({ id }) => id === "warning:small")!;
    expect(wordsOf(dry.lastForms![0].head).slice(1)).toEqual(["種別不明 北海道"]);
  });

  it("drops only the broken volcano, and says so", () => {
    const bad = (key: string, value: unknown) => ({ ...volcano("壊れた山", quiet), [key]: value }), facts = (more: object) => volcano("壊れた山", { ...quiet, facts: { ...more } });
    for (const broken of [bad("facts", null), bad("lists", null), bad("texts", 1), bad("warned", { land: ["x", null] }), bad("warned", "2026"), bad("warned", []), bad("warned", { land: [1] }), bad("warned", { land: [1, null, 2] }), bad("warned", { sea: "x" }), bad("op", "ほか"), bad("unread", undefined), bad("marks", null), facts({ "landKind.code": 13 }), facts({ volcanoName: 1 }), facts({ truncated: null })]) {
      const { cards, status } = screenFrame(frameInput(scene({ volcanoes: [broken, volcano("良い山", quiet)] })));
      expect([cards.filter(({ column }) => column === "right").map(({ rows: own }) => wordsOf(own)), status.flatMap(linesOf).filter((word) => word.startsWith("表示"))]).toEqual([[[CRATER, THREE, "良い山 08:00"]], ["表示できない情報があります（噴火警報）"]]);
    }
    for (const warned of [undefined, null, {}, { land: null, sea: null }]) expect(volcanoCards(scene({ volcanoes: [{ ...volcano("山"), warned }] }), NOW).length).toBe(1);
  });

  const state = (input: Scene): ShellClientState => ({ snapshot: scene(input), unsupported: false, changed: [], detail: null });
  const isle = (more: Own = {}) => volcano("島", { sea: "36", seaAt: "06-03T08:10:00", ...more }), one = (more: Own = {}): Scene => ({ volcanoes: [isle(more)] });
  const panel: readonly (readonly [string, Scene, Scene, boolean])[] = [["a new volcano", {}, one(), true], ["a drill", one(), { volcanoes: [isle(), isle({ op: "training" })] }, true], ["only the sea ended", one(), one({ gone: "sea" }), false], ["only the land ended", one(), one({ gone: "land" }), false],
    ["the same level again", one(), one({ landAt: "06-03T08:20:00" }), true], ["a commentary raised the level", one(), one({ land: "14", landAt: null }), true], ["the sea ended and the level went up", one(), one({ land: "14", gone: "sea" }), true], ["a lower level", one(), one({ land: "12" }), false], ["the summary", one(), { volcanoes: 1 }, true], ["the summary again", { volcanoes: 1 }, { volcanoes: 2 }, false]];
  for (const [name, before, after, closes] of panel) it(`${closes ? "closes" : "keeps"} the settings panel: ${name}`, () => { expect(addsWarning(state(before), state(after))).toBe(closes); });
});

// P4-VCC-T04 契約境界（P4-VCC-AC06）
describe("P4-VCC-T04 the arrivals", () => {
  const both: Own = { sea: "36", seaAt: "06-03T08:10:00" }, mount = (own: Own) => scene({ volcanoes: [volcano("山", own)] });
  const steps: readonly (readonly [string, Own | null, Own, number])[] = [["the first value", null, {}, 0], ["the same level again", {}, { landAt: "06-03T08:20:00" }, 1], ["a correction of the land under the sea", both, { ...both, landAt: ["06-03T08:00:00", "06-03T08:12:00"] }, 1], ["a commentary only", {}, {}, 0], ["a commentary raised the level", {}, { land: "14", landAt: null }, 1],
    ["the time went away", {}, { landAt: null }, 0], ["a time came", { landAt: null }, {}, 1], ["a lower level", {}, { land: "12" }, 0], ["no version time", { landAt: ["06-03T08:00:00", null] }, { landAt: ["06-03T08:20:00", "06-03T08:20:00"] }, 1], ["an older version", {}, { landAt: ["06-03T08:20:00", "06-03T07:00:00"] }, 0], ["a drill", {}, { op: "training", land: "15" }, 0]];
  for (const [name, before, after, count] of steps) it(name, () => { expect(volcanoArrivals(before == null ? null : volcanoArrivals(null, mount(before)).seen, mount(after)).fresh.length).toBe(count); });

  it("keeps what it has seen while the value is a summary or broken, and counts all volcanoes after a first value it could not read", () => {
    const held = volcanoArrivals(null, mount({})).seen;
    for (const volcanoes of [1, "broken"] as const) {
      const found = volcanoArrivals(held, scene({ volcanoes }));
      expect([found.fresh, found.gone, volcanoArrivals(found.seen, mount({})).fresh, volcanoArrivals(volcanoArrivals(null, scene({ volcanoes })).seen, mount({})).fresh]).toEqual([[], [], [], ["volcano:normal-山"]]);
    }
    expect(volcanoArrivals(held, scene({})).gone).toEqual(["volcano:normal-山"]);
  });

  // 実不具合（レビュー）: 別の火山が読めない間、解除された火山の「新着あり」が残った。読めない火山は無くなった物と見て、読めたらもう 1 度新しい
  it("takes one broken volcano as gone, and new again when it can be read", () => {
    const two = scene({ volcanoes: [volcano("山"), volcano("島"), volcano("岳")] }), found = volcanoArrivals(volcanoArrivals(null, two).seen, scene({ volcanoes: [volcano("山"), { ...volcano("島"), facts: null }] }));
    expect([found.fresh, found.gone, volcanoArrivals(found.seen, scene({ volcanoes: [volcano("山"), volcano("島")] })).fresh]).toEqual([[], ["volcano:normal-岳", "volcano:normal-島"], ["volcano:normal-島"]]);
  });

  it("turns to the page of the volcano without the weather, and not when the column is stopped", () => {
    const turn = (weather: Scene["weather"], stop: boolean) => {
      const [first, next] = ["06-03T07:00:00", "06-03T08:20:00"].map((time) => scene({ weather, volcanoes: Array.from({ length: 40 }, (_, i) => volcano(`山${i}`, { words: null, cities: [], ...(i === 39 ? { land: "12", landAt: time } : {}) }, String(i))) }));
      let pages: PageState = { left: null, right: null, eew: null, tsunami: null };
      const drawn = screenFrame(frameInput(first));
      if (stop) pages = pressPages(pages, drawn, new Map(), { kind: "next", column: "right" });
      const from = pages.right?.page ?? 0;
      pages = arrivePages(arrivePages(pages, warningArrivals(warningArrivals(null, first).seen, next), "warningNews"), volcanoArrivals(volcanoArrivals(null, first).seen, next), "warningNews");
      pages = settlePages(pages, drawn, arrangeFrame(frameInput(next, pages)), []);
      const lit = screenFrame(frameInput(next, pages)).cards.flatMap(({ rows }) => rows).filter(({ token }) => token === "warn-row-lit").flatMap(linesOf);
      return [(pages.right?.page ?? 0) !== from, lit, pages.warningNews?.wait.length ?? 0];
    };
    for (const weather of [undefined, "summary", "broken"] as const) expect([weather, turn(weather, false)]).toEqual([weather, [true, ["レベル2 火口周辺規制", "山39 08:20"], 0]]);
    expect(turn(undefined, true)).toEqual([false, [], 1]);
  });
});
