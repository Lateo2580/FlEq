import { beforeAll, describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellCard, ShellRow } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, EarthquakeRowWire, TsunamiForecastWire } from "../../contracts/p4-display-wire.types";
import { screenFrame } from "../../src/display/screen/frame";
import { quakeCards } from "../../src/display/screen/quake-cards";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { emptyQuake, emptyTsunami, projected, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, receive } from "../seismic-unit/seismic-fixture";
import { decodeFixture as decodeTsunami, receive as receiveTsunami } from "../tsunami-unit/tsunami-fixture";

const cardOf = (snapshot: DisplayWireSnapshot, nowMs: number): ShellCard => { const made = quakeCards(snapshot, nowMs); if (made.length !== 1) throw new Error(`${made.length} cards`); return made[0](); };
// 行の字を描く順に。空の字（線と間）は除く
const wordsOf = (row: ShellRow): string[] => row.texts.flatMap((part) => (part.kind === "text" ? [part.text] : part.texts.map((item) => item.text))).filter((value) => value !== "");
const tokensOf = (row: ShellRow): (string | null)[] => row.texts.flatMap((part) => (part.kind === "text" ? [part.token] : [part.token, ...part.texts.map((item) => item.token)]));
const body = (card: ShellCard, form = 0): (readonly [number, ...string[]])[] => card.forms[form].body.map((row) => [row.height, ...wordsOf(row)] as const);

// P4-QCD-T01 受入条件（P4-QCD-AC01〜AC03）: 見本の電文を、地震の分野と画面への射影を通してからカードにする
describe("P4-QCD-T01 the card from sample telegrams", () => {
  // 公開を 1 回ずつ重ねる。津波の分野には、津波警報の見本を入れておく
  async function play(...files: readonly (readonly [file: string, at: string])[]): Promise<ShellCard[]> {
    const tsunami = receiveTsunami(emptyTsunami(), decodeTsunami("32-39_11_02_250206_VTSE41", "VTSE41"), clock(Date.parse("2009-08-11T05:09:00+09:00")));
    let quake = emptyQuake(), previous: DisplayWireState | null = null, changes: readonly RuntimeDisplayChange[] = tsunami.displayChanges;
    const cards: ShellCard[] = [];
    for (const [file, at] of files) {
      const step = receive(quake, decodeFixture(file), clock(Date.parse(at)));
      quake = step.state;
      const result = projected(await wire({ quake, tsunami: tsunami.state }, [...changes, ...step.displayChanges], previous));
      previous = result.state; changes = [];
      cards.push(cardOf(result.snapshot, Date.parse(at)));
    }
    return cards;
  }

  it("shows the words of the telegrams and keeps the id across reports", async () => {
    const [flash, detail] = await play(["32-35_07_01_100915_VXSE51", "2009-08-11T05:09:01+09:00"], ["32-35_07_06_240613_VXSE53", "2009-08-11T05:13:15+09:00"]);
    expect(body(flash)).toEqual([[197, "6弱", "震源は調査中です", "静岡県中部 静岡県西部", "05:07", "津波　調査中"]]);
    expect(body(detail)).toEqual([[107.5, "6弱", "駿河湾", "M6.6 深さ 20km", "05:07"]]);
    expect([flash, detail].map((card) => card.forms[0].body[0].id)).toEqual(["quake:normal:20090811050711", "quake:normal:20090811050711"]);
    const [far] = await play(["32-35_01_03_100514_VXSE53", "2009-11-09T20:15:05+09:00"]);
    expect([flash.coveredName, flash.staysRaised]).toEqual(["地震 24時間", true]); // P4-CVN-T01（P4-CVN-AC01 (3)）・P4-RAG-T01（P4-RAG-AC02 (1)）
    expect(body(far)).toEqual([[145, "遠地", "南太平洋", "M7.1 深さ 570km", "19:45"]]);
    // M の説明の字と深さは 376px の 1 行に入らないので、間で折る
    const [source] = await play(["33_12_01_240613_VXSE52", "2012-02-14T21:42:05+09:00"]);
    expect(body(source)).toEqual([[182.5, "まだ", "岐阜県美濃中西部", "M8を超える巨大地震\n深さ 10km", "21:40"]]);
    expect(quakeCards(projected(await wire({}, [], null)).snapshot, 0)).toEqual([]);
  });
});

// P4-QCD-T02 受入条件（P4-QCD-AC01〜AC04、P4-QCD-D-LIFTED）: 手製の画面への値。字と時刻は能登の実配信（2024-01-01〜02）から写す
describe("P4-QCD-T02 the rows of the card", () => {
  let empty: DisplayWireSnapshot;
  beforeAll(async () => { empty = projected(await wire({}, [], null)).snapshot; });
  const text = (value: string) => ({ text: value, cut: false });
  const quake = (origin: string | null, extra: Partial<EarthquakeRowWire> = {}): EarthquakeRowWire => ({
    eventId: (origin ?? "none").replace(/\D/g, "").slice(0, 14), operation: "normal", origin, reportTime: origin, hypo: text("石川県能登地方"), mag: { v: "5.7", desc: "Ｍ５．７", cut: false }, depth: { v: "-10000", desc: null, cut: false },
    depthBound: null, maxInt: 6, cancelled: false, overseas: false, maxLg: null, tsunami: null, strongest: [], omittedStrongest: 0, tsunamiCodes: [], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: "x", rev: null }, ...extra });
  const AT = Date.parse("2024-01-01T23:30:00+09:00");
  type Tsunami = DisplayWireSnapshot["current"]["tsunami"];
  type Sea = Readonly<{ classes?: readonly TsunamiForecastWire["rows"][number]["k"][]; unknownAreas?: number; state?: "confirmed" | "partial"; progress?: "running" | "unsatisfied" | "recovered";
    unkeyed?: TsunamiForecastWire["unkeyed"]; operation?: TsunamiForecastWire["operation"]; omittedEvents?: number }>;
  const show = (rows: readonly EarthquakeRowWire[], sea: Sea = {}, count = rows.length, nowMs = AT): ShellCard => cardOf(snapshotOf(rows, sea, count), nowMs);
  function snapshotOf(rows: readonly EarthquakeRowWire[], sea: Sea = {}, count = rows.length): DisplayWireSnapshot {
    const forecast: TsunamiForecastWire = { eventId: "20240101161010", operation: sea.operation ?? "normal", serial: 1, reportTime: null, comment: null, unread: false, marks: [], omittedUnkeyed: 0, unknownAreas: sea.unknownAreas ?? 0, dupAreas: 0,
      ref: { id: "t", rev: "r" }, rows: (sea.classes ?? []).map((k, i) => ({ c: `${360 + i}`, k, first: { raw: null, cond: null }, h: null })), unkeyed: sea.unkeyed ?? [] };
    const { tsunami, earthquake } = empty.current, [normal, ...others] = tsunami.items;
    const progress = sea.progress == null ? null : [sea.progress === "unsatisfied" ? { unit: "U-T" as const, state: sea.progress, reason: "fetchFailed" as const } : { unit: "U-T" as const, state: sea.progress }];
    const seen: Tsunami = { ...tsunami, items: [{ ...normal, confirmation: { state: sea.state ?? "confirmed", confirmedAt: null } }, others[0], others[1]],
      wire: { ...tsunami.wire, omittedEvents: sea.omittedEvents ?? 0, forecasts: sea.classes == null && sea.unknownAreas == null ? [] : [forecast] } };
    return { ...empty, recovery: { ...empty.recovery, progress }, current: { ...empty.current,
      tsunami: seen,
      earthquake: { ...earthquake, wire: { ...earthquake.wire, rows, heldRows: rows.length, daily: earthquake.wire.daily.map((item) => (item.operation === "normal" ? { ...item, count } : item)) } } } };
  }
  const INFO = "津波情報あり", PENDING = "津波　調査中", SAFE = "津波の心配はありません";

  it("(a) a mistaken flash report, its cancellation and the corrected report under one number", () => {
    const flash = { maxInt: 9, hypo: null, mag: null, depth: null, strongest: ["390"] };
    const seen = ([[flash, 88], [{ ...flash, cancelled: true }, 87], [{ maxInt: 3, hypo: text("佐渡付近"), mag: { v: "4.6", desc: null, cut: false }, tsunamiCodes: ["0211", "0241"] }, 88]] as const)
      .map(([extra, count]) => show([quake("2024-01-01T23:03:00+09:00", extra)], { classes: ["warning"] }, count));
    expect(seen.map((card) => [wordsOf(card.forms[0].head[0]), body(card)[0], body(card, 1)[0]])).toEqual([
      [["地震 24時間", "88 件"], [197, "7", "震源は調査中です", "石川県能登", "23:03", PENDING], [115.5, "7", "震源は調査中です", "23:03", PENDING]],
      [["地震 24時間", "87 件"], [145, "取消", "震源は調査中です", "石川県能登", "23:03"], [66, "取消", "震源は調査中です", "23:03"]],
      [["地震 24時間", "88 件"], [107.5, "3", "佐渡付近", "M4.6 深さ 10km", "23:03"], [66, "3", "佐渡付近", "23:03"]]]);
    // 取消の箱は、通常の行だけ塗る（DS-QROW-35）
    expect((["normal", "training", "test"] as const).map((operation) => /"(chip-mid-[a-z]+)"/.exec(JSON.stringify(show([quake("2024-01-01T23:03:00+09:00", { ...flash, cancelled: true, operation })]).forms[0]))?.[1])).toEqual(["chip-mid-cancel", "chip-mid-train", "chip-mid-train"]);
  });

  it("(b) the tsunami words follow the tsunami domain, not the earthquake reports", () => {
    const rows = [quake("2024-01-01T16:06:00+09:00", { tsunamiCodes: ["0215", "0241"] }), quake("2024-01-01T16:05:00+09:00", { tsunamiCodes: ["0211"] }), quake("2024-01-01T16:04:00+09:00", { hypo: null, tsunamiCodes: ["0211"] }),
      quake("2024-01-01T16:03:00+09:00", { operation: "training", tsunamiCodes: ["0211"] }), quake("2024-01-01T16:02:00+09:00", { tsunamiCodes: ["0212"] }), quake("2024-01-01T16:01:00+09:00", { hypo: null })];
    const words = (sea: Sea) => body(show(rows, sea)).map((row) => [INFO, PENDING, SAFE].find((word) => row.includes(word)) ?? null);
    const clear = [SAFE, null, null, INFO, INFO, PENDING], held = [null, INFO, INFO, INFO, INFO, PENDING], covered = [null, null, null, INFO, INFO, PENDING]; // covered は通常の津波のカードが在る間（P4-CHT-AC03）
    expect([{}, { classes: ["warning"] }, { classes: ["forecast"] }, { state: "partial" }, { progress: "unsatisfied" }, { progress: "running" }, { classes: ["forecast"], unknownAreas: 1 }].map((sea) => words(sea as Sea)))
      .toEqual([clear, covered, clear, held, held, held, held]);
    // 番号の無い予報区の警報、画面へ届かない件数、訓練だけの警報
    const more: Sea[] = [{ classes: ["forecast"], unkeyed: [{ name: text("石川県能登"), k: "warning" }] }, { omittedEvents: 1 }, { classes: ["warning"], operation: "training" }];
    expect(more.map(words)).toEqual([covered, held, clear]);
    // 使う欄を 1 つずつ、消すか、型を替えるか、知らない値にする。「津波の心配はありません」は出ず、0211 の行の「津波情報あり」は残る（カードが作れない時は null）
    const pair = rows.slice(0, 2), good = snapshotOf(pair, { classes: ["forecast"], unkeyed: [{ name: text("石川県能登"), k: "forecast" }], progress: "recovered" });
    const spoiled = (base: DisplayWireSnapshot, path: string, value?: unknown): (string | null)[] | null => {
      const copy = JSON.parse(JSON.stringify(base)), keys = path.split("."), last = keys.pop() ?? "", parent = keys.reduce((at, key) => at[key], copy);
      expect(parent, path).toHaveProperty(last);
      parent[last] = value;
      try { return body(cardOf(JSON.parse(JSON.stringify(copy)), AT)).map((row) => [INFO, SAFE].find((word) => row.includes(word)) ?? null); } catch { return null; }
    };
    expect(spoiled(good, "sequence", 2)).toEqual([SAFE, null]);
    const SEA = "current.tsunami", FORECAST = `${SEA}.wire.forecasts.0`, ROW = "current.earthquake.wire.rows";
    // null の progress（項が 1 つも無い）は良い値
    const broken = (base: DisplayWireSnapshot, paths: readonly string[], values: readonly unknown[] = [undefined, null, "", "6", 1, {}]) => paths.flatMap((path) => values.filter((value) => !(path === "recovery.progress" && value === null))
      .map((value) => [path, value, spoiled(base, path, value)] as const)).filter(([, , seen]) => seen != null);
    const sea = broken(good, ["recovery", "recovery.progress", "recovery.progress.0", "recovery.progress.0.unit", "recovery.progress.0.state", ...["unit", "items", "items.0", "items.0.confirmation", "items.0.confirmation.state", "wire", "wire.omittedEvents", "wire.forecasts"].map((key) => `${SEA}.${key}`),
      FORECAST, ...["operation", "unknownAreas", "rows", "rows.0", "rows.0.k", "unkeyed", "unkeyed.0", "unkeyed.0.k"].map((key) => `${FORECAST}.${key}`)]);
    expect(sea.filter(([, , seen]) => seen?.[0] !== null || seen[1] !== INFO)).toEqual([]);
    const safe = [...broken(good, ["operation", "overseas", "cancelled", "maxInt", "tsunamiCodes", "omittedTsunamiCodes"].map((key) => `${ROW}.0.${key}`)), ...broken(good, [`${ROW}.0.tsunamiCodes.1`], [undefined, 211, {}])];
    expect(safe.filter(([, , seen]) => seen?.[0] === SAFE)).toEqual([]);
    const unsure = snapshotOf(pair, { state: "partial" }), info = [...broken(unsure, ["operation", "cancelled", "tsunamiCodes"].map((key) => `${ROW}.1.${key}`)), ...broken(unsure, [`${ROW}.1.tsunamiCodes.0`], [undefined, 211, {}])];
    expect(info.filter(([, , seen]) => seen?.[1] !== INFO)).toEqual([]);
    expect([sea, safe, info].map((list) => list.length > 0)).toEqual([true, true, true]);

    // P4-CHT-T03 受入条件（P4-CHT-AC03）: 0211 の分が外れるのは通常の津波のカードを作れた時か全部解除の時、「津波の心配はありません」は全部解除の時だけ
    const lines = [["0211"], ["0211", "0212"], ["0211", "0212", "0217"], ["0217"], ["0211"], ["0211"], ["0211"], ["0215"]].map((tsunamiCodes, i) => quake(`2024-01-01T15:0${9 - i}:00+09:00`, { tsunamiCodes, ...(i === 4 ? { maxLg: 3 } : i === 5 ? { hypo: null } : i === 6 ? { operation: "training" } : {}) }));
    const LG = "長周期 階級3", made = [[], [INFO], [PENDING], [PENDING], [LG], [], [INFO], []], lifted = [...made.slice(0, 7), [SAFE]], kept = [[INFO], [INFO], [INFO], [PENDING], [INFO, LG], [INFO], [INFO], []];
    const tags = (value: DisplayWireSnapshot) => [0, 1].map((form) => body(cardOf(value, AT), form).map((row) => row.slice(1).filter((word) => [INFO, PENDING, SAFE, LG].includes(word as string))));
    const frameIn = (value: DisplayWireSnapshot) => screenFrame({ state: { snapshot: value, unsupported: false, changed: [], detail: null }, nowMs: AT, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {},
      shell: { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] }, silent: false, map: null, tsunamiLines: null }), cardsIn = (value: DisplayWireSnapshot) => frameIn(value).cards.map(({ id }) => id);
    const warned = snapshotOf(lines, { classes: ["warning"] }), swapped = (change: (report: TsunamiForecastWire) => unknown) => { const { tsunami } = warned.current; return { ...warned, current: { ...warned.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, forecasts: tsunami.wire.forecasts.map(change) } } } } as DisplayWireSnapshot; };
    const WARN = "tsunami:normal", table: readonly (readonly [name: string, value: DisplayWireSnapshot, want: readonly (readonly string[])[], card: string | null])[] = [
      ["確認済み", warned, made, WARN], ["未確認", snapshotOf(lines, { classes: ["warning"], state: "partial" }), made, WARN], ["取り直し中", snapshotOf(lines, { classes: ["warning"], state: "partial", progress: "running" }), made, WARN], ["失敗", snapshotOf(lines, { classes: ["warning"], progress: "unsatisfied" }), made, WARN],
      ["区分不明", snapshotOf(lines, { classes: ["unknown"] }), made, WARN], ["海面変動だけ", snapshotOf(lines, { classes: ["forecast"] }), lifted, null], ["訓練だけ", snapshotOf(lines, { classes: ["warning"], operation: "training" }), lifted, "tsunami:training"], ["訓練だけで、未確認", snapshotOf(lines, { classes: ["warning"], operation: "training", state: "partial" }), kept, "tsunami:training"],
      ["番号の読めない区域だけ", snapshotOf(lines, { unknownAreas: 1 }), kept, null], ["津波　再取得中の 1 段だけ", snapshotOf(lines, { state: "partial", progress: "running" }), kept, "tsunami-state"],
      ["区域の first が欠ける", swapped(({ rows: [{ first, ...rest }], ...report }) => ({ ...report, rows: [rest] })), kept, null], ["予報の marks が欠ける", swapped(({ marks, ...report }) => report), kept, null],
      ["津波の値が読めない", { ...warned, current: { ...warned.current, tsunami: { ...warned.current.tsunami, wire: null } } } as unknown as DisplayWireSnapshot, kept, null]];
    for (const [name, value, want, card] of table) expect([name, tags(value), cardsIn(value)]).toEqual([name, [want, want], [...(card == null ? [] : [card]), "quake"]]);
    // 津波の値が読めない時の地震の行の並びとページは、津波のカードが無く、解除も確かめられない時と同じ
    const [unreadable, usual] = [table[table.length - 1][1], snapshotOf(lines, { state: "partial" })].map(frameIn).map(({ cards, pageCount, rowPages }) => ({ cards: cards.map(({ id, rect, rows }) => [id, rect, rows]), left: pageCount.left, rowPages }));
    expect(usual.left).toBeGreaterThan(1);
    expect(unreadable).toEqual(usual);
    // どの欄が壊れても、カードが無いのに外れる事も、カードが在るのに残る事も無い
    const shape = snapshotOf(pair, { classes: ["warning"], unkeyed: [{ name: text("石川県能登"), k: "warning" }] }), torn = ["operation", "reportTime", "unread", "marks", "unknownAreas", "ref", "rows", "rows.0", "rows.0.c", "rows.0.k", "rows.0.first", "rows.0.first.raw", "rows.0.first.cond", "rows.0.h", "unkeyed", "unkeyed.0", "unkeyed.0.k", "unkeyed.0.name", "unkeyed.0.name.text"].map((key) => `${FORECAST}.${key}`);
    const both = [...torn, `${SEA}.wire.omittedEvents`, `${SEA}.wire.omittedObservations`, `${SEA}.items`].flatMap((path) => [undefined, null, "", "6", 1, {}, []].map((value) => {
      const copy = JSON.parse(JSON.stringify(shape)), keys = path.split("."), last = keys.pop() ?? "";
      keys.reduce((at, key) => at[key], copy)[last] = value;
      const broke: DisplayWireSnapshot = JSON.parse(JSON.stringify(copy));
      return [path, value, body(cardOf(broke, AT))[1].includes(INFO), cardsIn(broke).includes(WARN)] as const;
    }));
    expect([both.filter(([, , info, card]) => info === card), both.some(([, , info]) => info), both.some(([, , , card]) => card)]).toEqual([[], true, true]);
  });

  it("(c) the numbers of the tsunami comment, and the rows without the words that nothing is to be feared", () => {
    const word = (codes: readonly string[], extra: Partial<EarthquakeRowWire> = {}) => { const [row] = body(show([quake("2024-01-01T16:06:00+09:00", { tsunamiCodes: codes, ...extra })])); return row.slice(row.indexOf("16:06") + 1); };
    expect([["0215", "0241"], ["0203"], ["0212"], ["0229", "0228"], ["0230"], ["0999"]].map((codes) => word(codes))).toEqual([[SAFE], [SAFE], [INFO], [PENDING], [], []]);
    // 震源の名前が無い行は、津波の事を書いた番号が無ければ「調査中」
    expect([["0241"], ["0999"], ["0230"], ["0215"]].map((codes) => word(codes, { hypo: null }))).toEqual([[PENDING], [PENDING], [], [SAFE]]);
    expect([3, 9, 10, -1, -2].map((maxInt) => word(["0215"], { maxInt }))).toEqual([[SAFE], [SAFE], [], [], []]);
    expect([{ maxInt: 2 }, { maxInt: null }, { overseas: true }, { operation: "training" as const }, { cancelled: true }].map((extra) => word(["0215"], extra))).toEqual([[], [], [], [], []]);
  });

  it("(d)(e) the day breaks and the drill headings sit in the row below them, and come back at the top of a page", () => {
    const drill = { operation: "training" as const }, rows = [quake("2024-01-02T10:17:00+09:00"), quake("2024-01-02T09:00:00+09:00", drill), quake("2024-01-02T08:00:00+09:00", drill), quake("2024-01-01T23:00:00+09:00", drill), quake("2024-01-01T22:00:00+09:00")];
    const heads = (nowMs: number, list = rows) => show(list, {}, 2, nowMs).forms[0].body.map((row) => [row.height, wordsOf(row).slice(0, -4), row.continuation.map((item) => [item.height, ...wordsOf(item)])]);
    expect(heads(Date.parse("2024-01-02T10:24:00+09:00"))).toEqual([[107.5, [], []], [151, ["訓練"], []], [107.5, [], [[57.5, "訓練"]]], [200.5, ["1月1日", "訓練"], []], [107.5, [], [[49.5, "1月1日"]]]]);
    const late = [quake("2024-01-01T23:59:00+09:00"), quake("2024-01-01T23:58:00+09:00")];
    expect([heads(Date.parse("2024-01-01T23:59:59+09:00"), late), heads(Date.parse("2024-01-02T00:00:00+09:00"), late)]).toEqual([
      [[107.5, [], []], [107.5, [], []]], [[157, ["1月1日"], []], [107.5, [], [[49.5, "1月1日"]]]]]);
  });

  it("(f)(g) long-period classes, drills without fills, nine areas, missing values, and no heading-only form for zero", () => {
    const AREAS = ["390", "391", "381", "380", "371", "370", "350", "351"];
    const card = show([quake("2024-01-01T22:00:00+09:00", { maxLg: 1, tsunamiCodes: ["0212"] }), quake("2024-01-01T21:00:00+09:00", { hypo: null, strongest: AREAS, omittedStrongest: 1, tsunamiCodes: ["0230"], maxInt: 3 }),
      quake("2024-01-01T20:00:00+09:00", { maxInt: null }), quake("2024-01-01T19:00:00+09:00", { maxInt: -1, depth: { v: "", desc: null, cut: false } }), quake(null, { reportTime: "2024-01-01T18:00:00+09:00" }),
      quake("2024-01-01T17:00:00+09:00", { depth: { v: "-700000", desc: null, cut: false }, depthBound: "lower" }), quake("2024-01-01T16:00:00+09:00", { mag: null, depth: { v: "+0", desc: null, cut: false } }),
      quake("2024-01-01T15:00:00+09:00", { operation: "training", maxLg: 4, tsunamiCodes: ["0211"] })]);
    expect(body(card)).toEqual([[215.5, "5強", "石川県能登地方", "M5.7 深さ 10km", "22:00", INFO, "長周期 階級1"],
      [295, "3", "震源は調査中です", "石川県能登 石川県加賀\n富山県西部 富山県東部\n新潟県中越 新潟県上越\n東京都２３区\n東京都多摩東部 ほか 1 地域", "21:00"], [107.5, "まだ", "石川県能登地方", "M5.7 深さ 10km", "20:00"], [107.5, "不明", "石川県能登地方", "M5.7", "19:00"], [145, "5強", "石川県能登地方", "M5.7 深さ 10km", "時刻不明"],
      [145, "5強", "石川県能登地方", "M5.7 深さ 700km 以上", "17:00"], [107.5, "5強", "石川県能登地方", "ごく浅い", "16:00"], [259, "訓練", "5強", "石川県能登地方", "M5.7 深さ 10km", "15:00", INFO, "長周期 階級4"]]);
    expect(tokensOf(card.forms[0].body[7])).toEqual(["quake-subhead", "quake-gap", "chip-mid-train", null, "quake-body", "quake-name", "quake-sub", "quake-time", "quake-badge-train", "quake-badge-train"]);
    expect(card.forms.map((form) => form.body.length)).toEqual([8, 8, 0]);
    // 空の字の震源の名前と、圧縮の形の長い名前。コード表の名前は、時刻不明の行でも 1 行に入る（字の間を名前か時刻のどちらかに足さないと折れる、P4-LS-T06）。表に無い長い名前は折る
    const names = show([quake("2024-01-01T14:00:00+09:00", { hypo: text(""), strongest: ["390"] }), quake("2024-01-01T13:00:00+09:00", { hypo: text("カムチャツカ半島付近") }), quake("2024-01-01T12:00:00+09:00", { hypo: text("ニュージーランド付近") }),
      quake(null, { reportTime: "2024-01-01T11:00:00+09:00", hypo: text("カムチャツカ半島付近") }), quake("2024-01-01T10:00:00+09:00", { hypo: text("山梨県東部・富士五湖東方沖") })]);
    expect([body(names)[0], ...body(names, 1)]).toEqual([[197, "5強", "震源は調査中です", "石川県能登", "14:00", PENDING], [115.5, "5強", "震源は調査中です", "14:00", PENDING],
      [66, "5強", "カムチャツカ半島付近", "13:00"], [66, "5強", "ニュージーランド付近", "12:00"], [66, "5強", "カムチャツカ半島付近", "時刻不明"], [103.5, "5強", "山梨県東部・\n富士五湖東方沖", "10:00"]]);
    const drills = show([quake("2024-01-01T15:00:00+09:00", { operation: "training" })], {}, 0);
    expect([wordsOf(drills.forms[0].head[0]), drills.forms.map((form) => form.body.length)]).toEqual([["地震 24時間", "0 件"], [1, 1]]);
  });
});
