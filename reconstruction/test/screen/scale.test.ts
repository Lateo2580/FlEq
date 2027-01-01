import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellCard, ShellCardEntry, ShellFrame, ShellFrameInput, ShellMapShapes, ShellRect, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, EarthquakeRowWire, EewCard, TsunamiWire } from "../../contracts/p4-display-wire.types";
import type { MapDisplayScale } from "../../contracts/p4-map.types";
import { areaName } from "../../src/display/screen/area-names";
import { receiveShell, screenFrame } from "../../src/display/screen/frame";
import { titleTop } from "../../src/display/screen/layout";
import { eewStep, eewXml, emptyEew, fixture, projected, wire } from "../display-wire/display-wire-fixture";
import { card, form, rect, row, rows, textOf } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as readonly ShellCardEntry[], product: [] as readonly ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", async (importOriginal) => {
  registry.product = (await importOriginal<typeof import("../../src/display/screen/cards")>()).CARD_SOURCES;
  return { get CARD_SOURCES() { return registry.list; } };
});
beforeEach(() => { registry.list = registry.product; });
const use = (...cards: readonly ShellCard[]) => { registry.list = [...registry.product, { source: () => cards.map((item) => () => item), max: 4, title: "作り物" }]; };

const SCALES: readonly MapDisplayScale[] = [100, 90, 80, 70, 60, 50];
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const NOW = Date.parse("2024-01-01T23:30:00+09:00");
const inputOf = (snapshot: DisplayWireSnapshot, extra: Partial<ShellFrameInput> = {}): ShellFrameInput =>
  ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: NOW, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell: IDLE, silent: false, map: null, tsunamiLines: null, ...extra });
const draw = (snapshot: DisplayWireSnapshot, extra: Partial<ShellFrameInput> = {}): ShellFrame => screenFrame(inputOf(snapshot, extra));

const HOST = { failure: null, lostFrameAt: null, faults: [] };
// scale は型の外の値も入れる（届いた値は確かめていない）。connection は、作り物の値が切断中の行を出さないように決める
const at = (snapshot: DisplayWireSnapshot, scale: unknown): DisplayWireSnapshot => Object.assign({ ...snapshot }, { host: { ...HOST, scale }, connection: { state: "connected" } });
const withEew = (snapshot: DisplayWireSnapshot, cards: readonly EewCard[], omitted = 0): DisplayWireSnapshot =>
  ({ ...snapshot, current: { ...snapshot.current, eew: { ...snapshot.current.eew, wire: { ...snapshot.current.eew.wire, cards, omitted } } } });
type Slot = EewCard["slot"];
const slot = (index: number): Slot => ({ column: index < 3 ? "right" : "left", row: (index % 3) as Slot["row"] });
const moved = (source: EewCard, index: number, place: Slot = slot(index)): EewCard => ({ ...source, eventId: `2024010100000${index}`, slot: place });

const heightOf = (list: readonly ShellRow[]): number => list.reduce((sum, item) => sum + item.height, 0);
const areasIn = (frame: ShellFrame, index: number): number => frame.cards.find((item) => item.id === frame.eew[index])?.rows.filter((item) => item.token === "eew-area").length ?? 0;
// 最後の区域の行の下端（カードの上端から）
const listEnd = (frame: ShellFrame, index: number): number => { const list = frame.cards.find((item) => item.id === frame.eew[index])?.rows ?? []; return heightOf(list.slice(0, list.map((item) => item.token).lastIndexOf("eew-area") + 1)); };

let empty: DisplayWireSnapshot, one: EewCard, two: readonly EewCard[], seven: readonly EewCard[];
beforeAll(async () => {
  const cardsOf = async (...inputs: readonly (readonly [xml: string, family: "VXSE43" | "VXSE45"])[]): Promise<readonly EewCard[]> => {
    let eew = emptyEew();
    const changes: RuntimeDisplayChange[] = [];
    for (const [xml, family] of inputs) { const step = eewStep(eew, xml, family); eew = step.state; changes.push(...step.displayChanges); }
    return projected(await wire({ eew }, changes, null)).snapshot.current.eew.wire.cards;
  };
  const synth = (second: number, codes: readonly string[]) => [eewXml({ eventId: `2099010100000${second}`, at: `2099-01-01T00:00:0${second}+09:00`, areas: codes.map((code) => [code, "4", "4"]) }), "VXSE43"] as const;
  const codes = Array.from({ length: 900 }, (_, i) => String(100 + i)).filter((code) => areaName("forecastLocalE", code) != null);
  empty = projected(await wire({}, [], null)).snapshot;
  [one] = await cardsOf([fixture("37_01_02_240613_VXSE43"), "VXSE43"]);
  two = await cardsOf([fixture("37_01_02_240613_VXSE43"), "VXSE43"], synth(1, codes.slice(0, 1)));
  seven = await cardsOf(synth(1, codes.slice(0, 7)), synth(2, codes.slice(0, 1)));
});

// P4-DSC-T03 受入条件（P4-DSC-AC02〜AC04）。数は p4-display-scale-tables.md の §1（縮める前の px）と §2（画面の px）
describe("P4-DSC-T03 the places and the heights at each display scale", () => {
  type Box = readonly [x: number, y: number, w: number, h: number];
  const TABLE: Readonly<Record<MapDisplayScale, Readonly<{ rightX: number; one: number; two: number; lower: number; corner: Box; middle: Box; six: "corner" | "middle"; more1: Box; more10: Box }>>> = {
    100: { rightX: 1340, one: 1000, two: 492, lower: 548, corner: [40, 960, 540, 80], middle: [824, 960, 272, 80], six: "middle", more1: [784.8, 863, 350.4, 80], more10: [773.4, 863, 373.2, 80] },
    90: { rightX: 1553.3, one: 1120, two: 552, lower: 608, corner: [36, 972, 486, 72], middle: [837.6, 972, 244.8, 72], six: "corner", more1: [537.3, 972, 315.4, 72], more10: [537.3, 972, 335.9, 72] },
    80: { rightX: 1820, one: 1270, two: 627, lower: 683, corner: [32, 984, 432, 64], middle: [851.2, 984, 217.6, 64], six: "corner", more1: [107.8, 906.4, 280.3, 64], more10: [98.7, 906.4, 298.6, 64] },
    70: { rightX: 2162.9, one: 1462.9, two: 723.4, lower: 779.4, corner: [28, 996, 378, 56], middle: [864.8, 996, 190.4, 56], six: "corner", more1: [94.4, 928.1, 245.3, 56], more10: [86.4, 928.1, 261.2, 56] },
    60: { rightX: 2620, one: 1720, two: 852, lower: 908, corner: [24, 1008, 324, 48], middle: [878.4, 1008, 163.2, 48], six: "corner", more1: [80.9, 949.8, 210.2, 48], more10: [74, 949.8, 223.9, 48] },
    50: { rightX: 3260, one: 2080, two: 1032, lower: 1088, corner: [20, 1020, 270, 40], middle: [892, 1020, 136, 40], six: "corner", more1: [67.4, 971.5, 175.2, 40], more10: [61.7, 971.5, 186.6, 40] },
  };
  const box = (r: ShellRect | undefined, k = 1): number[] => (r == null ? [] : [r.x * k, r.y * k, r.w * k, r.h * k]);
  // 表は小数 1 桁に丸めてあるので、その分だけの差を許す
  const near = (name: string, got: readonly (readonly number[])[], want: readonly Box[]) => {
    const same = got.length === want.length && got.every((item, i) => item.length === 4 && item.every((value, j) => Math.abs(value - want[i][j]) <= 0.0501));
    expect(same ? want : got, name).toEqual(want);
  };

  it("puts the cards, the clock and the count box where the tables say, and gives the longer cards more rows", () => {
    for (const scale of SCALES) {
      const { rightX, one: oneH, two: twoH, lower, corner, middle, six, more1, more10 } = TABLE[scale], k = scale / 100;
      const see = (cards: readonly EewCard[], omitted = 0) => { const frame = draw(at(withEew(empty, cards, omitted), scale)); return { frame, cards: frame.eew.map((id) => box(frame.cards.find((item) => item.id === id)?.rect)) }; };
      const full = (frame: ShellFrame) => { for (const item of frame.cards) expect(Math.abs(heightOf(item.rows) - item.rect.h), `${scale} 行の高さの和`).toBeLessThan(0.001); };
      const single = see([one]), pair = see(two), apart = see([two[0], moved(two[1], 3)]), left = see([moved(one, 3)]);
      expect(single.frame.scale).toBe(scale);
      near(`${scale} 1 件`, [...single.cards, box(single.frame.clock.rect, k)], [[rightX, 40, 540, oneH], corner]);
      near(`${scale} 2 件`, [...pair.cards, box(pair.frame.clock.rect, k)], [[rightX, 40, 540, twoH], [rightX, lower, 540, twoH], corner]);
      near(`${scale} 分かれた 2 件`, [...apart.cards, box(apart.frame.clock.rect, k)], [[rightX, 40, 540, twoH], [40, 40, 540, twoH], corner]);
      near(`${scale} 左の列だけ`, [box(left.frame.clock.rect, k)], [middle]);
      for (const { frame } of [single, pair, apart, left]) full(frame);
      // 上の段の 1 枚の列が読めない時も、残る 1 枚は 2 件とも作れた時の場所
      near(`${scale} 上の段が読めない`, see([{ ...two[0], slot: null } as unknown as EewCard, two[1]]).cards, [[rightX, lower, 540, twoH]]);
      const many = Array.from({ length: 6 }, (_, i) => moved(one, i)), places: readonly Box[] = [rightX, 40].flatMap((x) => [40, 379, 718].map((y): Box => [x, y, 540, 322]));
      for (const [omitted, more] of [[1, more1], [10, more10]] as const) {
        const { frame, cards } = see(many, omitted);
        near(`${scale} 6 件とほか ${omitted} 件`, [...cards, box(frame.clock.rect, k), box(frame.more?.rect, k)], [...places, TABLE[scale][six], more]);
        full(frame);
      }
      // 左の列の一番下の 1 枚が作れない時も、時計と箱は 6 件とも作れた時の場所
      const lost = see([...many.slice(0, 5), { ...many[5], slot: null } as unknown as EewCard], 1);
      near(`${scale} 5 枚と作れない 1 枚`, [...lost.cards, box(lost.frame.clock.rect, k), box(lost.frame.more?.rect, k)], [...places.slice(0, 5), TABLE[scale][six], more1]);
    }

    // 6 つの数のほかは 100% と同じ
    const base = draw(at(withEew(empty, two), 100));
    for (const scale of [undefined, 75, "80", null]) expect(draw(at(withEew(empty, two), scale))).toEqual(base);
    expect(draw(Object.assign(at(withEew(empty, two), 100), { host: undefined }))).toEqual(base);

    const count = (cards: readonly EewCard[], scale: MapDisplayScale) => areasIn(draw(at(withEew(empty, cards), scale)), 0);
    expect(count(two, 80)).toBeGreaterThan(count(two, 100));
    // 7 区域の報: 100% で 3 行、80% でちょうど 6 行。分かれた時も同じ
    for (const cards of [seven, [seven[0], moved(seven[1], 3)]]) for (const [scale, want] of [[100, 3], [80, 6]] as const) {
      const frame = draw(at(withEew(empty, cards), scale));
      expect([scale, areasIn(frame, 0)]).toEqual([scale, want]);
      expect(listEnd(frame, 0)).toBeLessThanOrEqual((scale === 100 ? 492 : 627) - 14);
    }
  });
});

// P4-DSC-T04 受入条件（P4-DSC-AC04・AC05）
describe("P4-DSC-T04 the pages when the display scale or the count box changes", () => {
  const long = () => card("long", "right", { forms: [form(90, rows(22))] });
  const right = (scale: MapDisplayScale, page = 0) => draw(at(empty, scale), { page: { left: 0, right: page } });
  const longText = (frame: ShellFrame) => { const item = frame.cards.find(({ id }) => id === "long"); return [item?.mark?.text, textOf(item?.rows.at(-1))]; };

  it("(a)(b) divides again when only the scale changes, and shows the last page when the number is over", () => {
    use(long());
    expect(([100, 80, 100] as const).map((scale) => right(scale).pageCount.right)).toEqual([3, 2, 3]);
    expect([longText(right(100, 2)), longText(right(80, 2))]).toEqual([["3/3", "r22"], ["2/2", "r22"]]);
  });

  it("(c) keeps the opened card, the raised card and the raised right column", () => {
    use(long(), card("L", "left", { forms: [form(90, rows(3))], opened: { rect: rect(40, 145, 540, 700), rows: [row(50, "open")] } }));
    const cards = [moved(two[0], 0), moved(two[1], 3)], input = (scale: MapDisplayScale, shell: ShellState) => inputOf(at(withEew(empty, cards), scale), { shell });
    const idle = receiveShell(input(100, IDLE));
    expect(idle.eew).toHaveLength(2);
    for (const state of [{ open: true }, { raised: ["L"], rightRaised: true }]) for (const [from, to] of [[100, 80], [80, 100]] as const)
      expect(receiveShell(input(to, receiveShell(input(from, { ...idle, ...state }))))).toMatchObject({ open: false, raised: [], rightRaised: false, ...state });
  });

  // 能登 2024-01-01 の形の 55 件。同じ日の、字の折れない行（107.5px）。high の番目だけ、津波と長周期の表示が両方付く（215.5px）
  const quakes = (high = -1): EarthquakeRowWire[] => Array.from({ length: 55 }, (_, i) => {
    const origin = new Date(NOW - (i + 1) * 60_000).toISOString();
    return { eventId: String(20240101230000 + i), operation: "normal", origin, reportTime: origin, hypo: { text: "佐渡付近", cut: false }, mag: { v: "4.1", desc: "Ｍ４．１", cut: false }, depth: { v: "-10000", desc: null, cut: false },
      depthBound: null, maxInt: 3, cancelled: false, overseas: false, maxLg: i === high ? 1 : null, tsunami: null, strongest: [], omittedStrongest: 0, tsunamiCodes: i === high ? ["0211"] : [], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: "x", rev: null } };
  });
  const night = (list: readonly EarthquakeRowWire[], cards: readonly EewCard[], omitted: number, scale: MapDisplayScale): DisplayWireSnapshot => {
    const { earthquake } = empty.current;
    return at(withEew({ ...empty, current: { ...empty.current, earthquake: { ...earthquake, wire: { ...earthquake.wire, rows: list, heldRows: list.length, daily: earthquake.wire.daily.map((item) => ({ ...item, count: list.length })) } } } }, cards, omitted), scale);
  };
  const six = () => Array.from({ length: 6 }, (_, i) => moved(one, i));

  it("(d) ends the left column 17px above the count box at 80%, and puts the rows back when the box is gone", () => {
    const split = (list: readonly EarthquakeRowWire[], omitted: number, scale: MapDisplayScale) => Array.from({ length: 5 }, (_, left) => {
      const frame = draw(night(list, six(), omitted, scale), { page: { left, right: 0 } }), quake = frame.cards.find((item) => item.id === "quake");
      if (quake == null) throw new Error("no quake card");
      expect(frame.more == null).toBe(omitted === 0);
      if (frame.more != null && scale === 80) expect(frame.more.rect.y - (quake.rect.y + quake.rect.h)).toBeGreaterThanOrEqual(17);
      return [quake.mark?.text, quake.rows.filter((item) => item.token === "quake-row").length] as const;
    });
    const pages = (...counts: readonly number[]) => counts.map((count, i) => [`${i + 1}/5`, count]);
    const level = quakes(), high = quakes(8);
    expect([0, 1, 0].map((omitted) => split(level, omitted, 80))).toEqual([pages(10, 10, 10, 10, 10), pages(9, 9, 9, 9, 9), pages(10, 10, 10, 10, 10)]);
    expect([0, 1].map((omitted) => split(high, omitted, 80).slice(0, 2))).toEqual([pages(9, 10), pages(8, 8)].map((list) => list.slice(0, 2)));
    for (const scale of [100, 90] as const) expect(split(high, 1, scale)).toEqual(split(high, 0, scale));
  });

  it("(e) keeps the raised card when only the box appears, and lowers it when one of the six is replaced", () => {
    const receive = (cards: readonly EewCard[], omitted: number, shell: ShellState) => receiveShell(inputOf(night(quakes(), cards, omitted, 80), { shell }));
    const raised = receive(six(), 0, { ...receive(six(), 0, IDLE), raised: ["quake"] });
    expect(raised.raised).toEqual(["quake"]);
    expect(receive(six(), 1, raised).raised).toEqual(["quake"]);
    const replaced = [...six().slice(0, 5), { ...moved(one, 5), eventId: "20240101000009" }];
    expect(receive(replaced, 1, raised)).toEqual(receive(replaced, 0, raised));
    expect(receive(replaced, 1, raised).raised).toEqual([]);
  });
});

// P4-DSC-T07 受入条件（P4-DSC-AC03 (9)〜(11)）。左の端の数は p4-display-scale-tables.md の §5
describe("P4-DSC-T07 the rows at the top centre while a tsunami line is drawn", () => {
  type Forecast = TsunamiWire["composites"][number]["forecast"];
  const LINES: Forecast = [["360", "warning"]], RED = "緊急地震速報が警報に変わりました", LOST_AT = Date.parse("2024-01-01T16:20:00+09:00"), REPORT = Date.parse("2024-01-01T16:11:01+09:00");
  const notice = (operation = "normal") => ({ kind: "eewWarning", operation, text: RED, source: { reportTime: REPORT } });
  const sea = (snapshot: DisplayWireSnapshot, scale: MapDisplayScale, values: object = {}, forecast: Forecast = LINES): DisplayWireSnapshot => {
    const { tsunami } = snapshot.current, made = at(snapshot, scale);
    return Object.assign({ ...made, current: { ...made.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, composites: [{ forecast, observed: [] }], forecasts: [] } } } }, values);
  };
  const lost = { host: { failure: "network", lostFrameAt: LOST_AT, faults: [] }, connection: { state: "reconnecting" } };
  const cut = (scale: MapDisplayScale, ...notices: readonly object[]) => ({ ...lost, host: { ...lost.host, scale }, notices });
  // 行ごとの高さと、段ごとの字
  const read = (frame: ShellFrame) => frame.status.map((item) => [item.height, ...item.texts.map((part) => (part.kind === "text" ? part.text : part.texts.map((text) => text.text).join("")))]);
  const drawn = (snapshot: DisplayWireSnapshot, extra: Partial<ShellFrameInput> = {}) => draw(snapshot, { nowMs: LOST_AT + 60_000, tsunamiLines: true, ...extra });
  const LOST1 = [48, "切断中・再接続を試行中／最終受信 16:20"], LOST2 = [88, "切断中・再接続を試行中", "最終受信 16:20"], RED1 = [80, `${RED}　16:11:01`], RED2 = [88, RED, "16:11:01"];

  it("moves the rows beside the left column, folds the long ones, and stays at the centre when folding would push them off the screen", () => {
    // (a) 左の端。右へずれた左の列のカードが在れば、その右。押して開いたカードは数えない
    const left = card("L", "left", { forms: [form(90, rows(3))] }), wide = card("W", "left", { forms: [form(90, rows(3))], opened: { rect: rect(40, 40, 1240, 903), rows: rows(1) } });
    const edges = (cards: readonly EewCard[], extra: Partial<ShellFrameInput> = {}) => SCALES.map((scale) => { const { statusLeft } = drawn(sea(withEew(empty, cards), scale), extra); return statusLeft == null ? null : Math.round(statusLeft * 10) / 10; });
    use(left);
    expect(edges([])).toEqual([596, 538, 480, 422, 364, 306]);
    expect(edges([moved(one, 3)])).toEqual([null, 624.4, 556.8, 489.2, 421.6, 354]);
    use(wide);
    expect(edges([], { shell: { ...IDLE, open: true } })).toEqual([596, 538, 480, 422, 364, 306]);
    registry.list = registry.product;

    // (b) 線を引かない間は中央のままで、折り方も今のまま
    for (const scale of SCALES) for (const [forecast, lines] of [[[["101", "forecast"]], true], [LINES, null], [LINES, false], [[], true]] satisfies [Forecast, boolean | null][]) {
      const frame = drawn(sea(empty, scale, cut(scale, notice()), forecast), { tsunamiLines: lines });
      expect([frame.scale, frame.statusLeft, read(frame).filter(([, text]) => text !== "津波の線を表示できません")]).toEqual([scale, null, [LOST1, RED1]]);
    }

    // (c) 折る行
    const folds = (["normal", "training"] as const).map((operation) => SCALES.map((scale) => read(drawn(sea(empty, scale, cut(scale, notice(operation)))))));
    expect(folds[0]).toEqual([[LOST2, RED2], [LOST2, RED2], [LOST1, RED2], [LOST1, RED1], [LOST1, RED1], [LOST1, RED1]]);
    const DRILL1 = [80, `訓練${RED}　16:11:01`], DRILL2 = [88, `訓練${RED}`, "16:11:01"];
    expect(folds[1].map((list) => list[1])).toEqual([DRILL2, DRILL2, DRILL2, DRILL1, DRILL1, DRILL1]);
    const title = "名前の長い試験の情報", fault: ShellCardEntry = { source: () => [() => { throw new Error("fault"); }], max: 1, title };
    registry.list = [fault];
    expect([true, null].map((lines) => read(drawn(sea(empty, 100), { tsunamiLines: lines })))).toEqual([[[88, "表示できない情報があります", `（${title}）`]], [[48, `表示できない情報があります（${title}）`]]]);
    registry.list = registry.product;
    // 初めから 2 行の行と、時刻の無い赤い 1 行は、幅が越えても形が替わらない
    const plain = sea(empty, 100, { host: { ...HOST, faults: [{ place: "urgent", kind: "stopped" }] }, notices: [{ ...notice("training"), text: `${RED}${RED}`, source: null }] });
    expect(drawn(plain).status).toEqual(drawn(plain, { tsunamiLines: null }).status);
    expect(drawn(plain).status.map((item) => item.height)).toEqual([88, 80]);

    // (d) 折ると画面の下へ出る数では、折らずに中央
    const none = { type: "FeatureCollection", features: [] } as const, shapes: ShellMapShapes = { areas: none, pref: none, anchors: { schemaVersion: 1, layer: "forecastLocalE", anchors: [] } };
    const stack = (count: number, map: ShellMapShapes | null) => {
      const frame = drawn(sea(withEew(empty, [one]), 100, cut(100, ...Array.from({ length: count }, () => notice()))), { map });
      return [frame.mapTitle, frame.statusLeft, new Set(frame.status.slice(1).map((item) => item.height)).size === 1 && frame.status[1].height, titleTop(frame.status, 100) + 41.5];
    };
    expect([stack(8, shapes), stack(9, shapes)]).toEqual([["予測震度", 596, 88, 1017.5], ["予測震度", null, 80, 1009.5]]);
    expect([stack(9, null), stack(10, null)].map((item) => item.slice(0, 3))).toEqual([[null, 596, 88], [null, null, 80]]);
    // 件数の箱（100% では上端 863）が下の中央に在る時は、その上端まで
    const boxed = (count: number, scale: MapDisplayScale = 100) => { const frame = drawn(sea(withEew(empty, Array.from({ length: 6 }, (_, i) => moved(one, i)), 2), scale, { notices: Array.from({ length: count }, () => notice()) }), { map: shapes }); return [frame.more?.rect.y, frame.mapTitle, frame.statusLeft == null, titleTop(frame.status, scale) + 41.5]; };
    expect([boxed(7), boxed(8)]).toEqual([[863, "予測震度", false, 809.5], [863, "予測震度", true, 849.5]]);
    // 90% の箱（右の端 852.7）は、行の下には在り、「予測震度」の下には無い
    expect([10, 11].map((count) => boxed(count, 90)[2])).toEqual([false, true]);
  });

  // P4-RNB-T03 受入条件（P4-RNB-AC05）: 出ている縦書きの名前の箱に届く行だけを、最後に決まった場所で折る
  it("P4-RNB-T03 folds only the rows that reach a name box, unless that pushes them off the free space", () => {
    const LONG = `${RED}${RED}`, same = LOST_AT + 60_000, next = LOST_AT + 86_400_000;
    const named = (column: "left" | "right", height = 135.5, coveredName = true) => card("named", column, { forms: [form(height, [])], ...(coveredName ? { coveredName: "特別警報" } : {}) });
    const scene = (item: ShellCard, slots: readonly number[], values: object, scale: MapDisplayScale = 100, omitted = 0) => {
      registry.list = [registry.product[0], { source: () => [() => item], max: 1, title: "作り物" }];
      return sea(withEew(empty, slots.map((index) => moved(one, index)), omitted), scale, values, []);
    };
    const four = [notice(), notice("training"), { ...notice(), text: LONG, source: null }], values = (scale: MapDisplayScale = 100) => cut(scale, ...four);
    const heights = (snapshot: DisplayWireSnapshot, extra: Partial<ShellFrameInput> = {}) => { const frame = drawn(snapshot, { nowMs: next, tsunamiLines: null, ...extra }); return [frame.statusLeft, ...frame.status.map((item) => item.height)]; };
    const OPEN = [null, 48, 80, 80, 80], FOLDED = [null, 88, 88, 88, 80]; // 日をまたいだ「切断中」、赤い 1 行、訓練の同じ行、切れ目の無い行
    expect(heights(scene(named("right"), [0], values()))).toEqual(FOLDED);
    expect(heights(scene(named("right"), [0], values()), { nowMs: same })).toEqual([null, 48, 88, 88, 80]); // 同じ日の「切断中」は届かない
    expect(heights(scene(named("right", 600), [1, 3, 4], values()))).toEqual(FOLDED); // 箱は 395 から
    const onLeft = scene(named("left"), [3], values());
    expect(heights(Object.assign({ ...onLeft }, sea(onLeft, 100, values())), { tsunamiLines: true })).toEqual(FOLDED);
    expect(heights(scene(named("right", 135.5, false), [0], values()))).toEqual(OPEN);
    expect(heights(scene(named("right"), [0], values()), { shell: { ...IDLE, rightRaised: true } })).toEqual(OPEN);

    // 90% の境は 813。4 つの名前の並ぶ行（946）だけが届く
    expect(heights(scene(named("right"), [0], values(90), 90))).toEqual(OPEN);
    const wide = scene(named("right"), [0], {}, 90);
    registry.list = [...registry.list, ...registry.product.map(({ title }) => ({ source: () => [() => { throw new Error("fault"); }], max: 1, title }))];
    expect(heights(wide)).toEqual([null, 88]);

    // 左へ寄せて折ると「予測震度」が入らないので中央へ戻り、赤い行だけを折ると入る（P4-RNB-AC05 (4)）
    const none = { type: "FeatureCollection", features: [] } as const, map: ShellMapShapes = { areas: none, pref: none, anchors: { schemaVersion: 1, layer: "forecastLocalE", anchors: [] } };
    const reds = (count: number) => cut(100, ...Array.from({ length: count }, () => notice()));
    const back = drawn(sea(scene(named("right"), [0], {}), 100, { ...reds(8), channels: { sound: "failing" } }), { map });
    expect([back.mapTitle, back.statusLeft, back.status.map((item) => item.height), titleTop(back.status, 100) + 41.5]).toEqual(["予測震度", null, [48, 48, ...Array<number>(8).fill(88)], 1041.5]);

    // 6 件の、折ると件数の箱（上端 863）を越える組は折らない。左下の時計（上端 960）は数えない
    expect(heights(scene(named("right"), [0, 1, 2, 3, 4, 5], reds(8), 100, 2))).toEqual([null, 48, ...Array<number>(8).fill(80)]);
    expect(heights(scene(named("right"), [0], reds(9)), { nowMs: same })).toEqual([null, 48, ...Array<number>(9).fill(88)]);
  });
});
