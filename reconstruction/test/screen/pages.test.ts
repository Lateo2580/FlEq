import { describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellColumn, ShellDrawCard, ShellFrame, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayLevel, DisplayWireSnapshot, TsunamiForecastRow, TsunamiObservationWire } from "../../contracts/p4-display-wire.types";
import { acceptSnapshot } from "../../src/display/screen/client";
import { riverArrivals, tsunamiArrivals, warningArrivals } from "../../src/display/screen/arrivals";
import { eewLevels } from "../../src/display/screen/eew-cards";
import { arrangeFrame, receiveShell, screenFrame, type ShellArranged } from "../../src/display/screen/frame";
import { reduceShell } from "../../src/display/screen/layout";
import { arrivePages, firstTsunami, jumps, nextPages, onStations, pressPages, returned, settlePages, stationsMoved, unseen, unseenWarnings, type PagePress, type PageState } from "../../src/display/screen/pages";
import { tsunamiLevels } from "../../src/display/screen/tsunami-cards";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { eewStep, emptyEew, fixture, wire } from "../display-wire/display-wire-fixture";
import { frameOf } from "./screen-fixture";

const NONE: PageState = { left: null, right: null, eew: null, tsunami: null };
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };

// 見本の報を順に受けた、報ごとの画面への値
async function receive(...files: readonly string[]): Promise<DisplayWireSnapshot[]> {
  let eew = emptyEew(), previous: DisplayWireState | null = null;
  const snapshots: DisplayWireSnapshot[] = [];
  for (const file of files) {
    const step = eewStep(eew, fixture(file), "VXSE45"), changes: readonly RuntimeDisplayChange[] = step.displayChanges;
    eew = step.state;
    const result = await wire({ eew }, changes, previous);
    if (result.kind !== "projected") throw new Error(result.kind);
    previous = result.state;
    snapshots.push(result.snapshot);
  }
  return snapshots;
}
// 製品のカードで組んだ画面と、その画面を描いてある時の 1 秒ごとの処理
const draw = (snapshot: DisplayWireSnapshot, pages: PageState): ShellFrame => screenFrame({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: 0,
  page: { left: pages.left?.page ?? 0, right: pages.right?.page ?? 0 }, stopped: { left: pages.left?.stopped != null, right: pages.right?.stopped != null }, innerPage: Object.fromEntries([pages.eew, pages.tsunami].flatMap((turn) => (turn == null ? [] : [[turn.id, turn.page]]))), shell: IDLE, silent: false, map: null, tsunamiLines: null });
function ticks(snapshot: DisplayWireSnapshot, pages: PageState, count: number): PageState {
  for (let i = 0; i < count; i++) pages = nextPages(pages, draw(snapshot, pages), new Map([...eewLevels(snapshot), ...tsunamiLevels(snapshot)]));
  return pages;
}

// P4-SCN-T01 受入条件（AC01・AC03）
describe("P4-SCN-T01 緊急地震速報の大きいカードの全部のページが時間で出る", () => {
  it("77_01_26: どのページも 12 回ずつ番号の順に出て、1 周で予測地域の全部の行が 1 回ずつ出て、1 ページ目へ戻る", async () => {
    const file = "77_01_26_240613_VXSE45", [snapshot] = await receive(file);
    const codes = [...fixture(file).matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>\s*<Category>/g)].map(([, code]) => code);
    let pages = ticks(snapshot, NONE, 1);
    const id = pages.eew?.id ?? "", count = draw(snapshot, pages).innerPageCount[id] ?? 0;
    expect(count).toBeGreaterThanOrEqual(2);
    const shown: (number | undefined)[] = [], rows: (string | null)[] = [];
    for (let i = 0; i < 12 * count; i++) {
      if (pages.eew?.page !== shown.at(-1)) rows.push(...draw(snapshot, pages).cards.flatMap((card) => card.rows.map((row) => row.id)));
      shown.push(pages.eew?.page);
      pages = ticks(snapshot, pages, 1);
    }
    expect(shown).toEqual(Array.from({ length: count }, (_, page) => Array.from({ length: 12 }, () => page)).flat());
    expect(rows.filter((row) => row != null).sort()).toEqual(codes.map((code) => `${id}:${code}`).sort());
    expect(pages.eew?.page).toBe(0);
  });
});

// P4-SCN-T02 受入条件（AC01・AC02・AC03）・corpus 履歴（O11:7 の滞在の分）
describe("P4-SCN-T02 番号と秒は相手ごとで、画面の値が毎秒新しくなっても続く", () => {
  it("(a) ずれて始まる左右 (b) 受信でページの数が変わる列 (c) 替わったカード (d) 開いたカード", () => {
    type Counts = Readonly<{ left?: number; right?: number; eew?: readonly string[]; inner?: Readonly<Record<string, number>> }>;
    // t は 14:00:00 からの秒。at(t) はその秒の処理の時に描いてある画面のページの数で、画面の値は毎秒新しい object
    const run = (seconds: number, at: (t: number) => Counts): PageState[] => {
      const states: PageState[] = [];
      for (let t = 0; t <= seconds; t++) {
        const { left = 1, right = 1, eew = [], inner = {} } = at(t);
        states.push(nextPages(states.at(-1) ?? NONE, { ...frameOf(IDLE, { top: [], middle: [], cover: [] }), pageCount: { left, right }, eew, innerPageCount: inner }, new Map()));
      }
      return states;
    };
    const numbers = (states: readonly PageState[], key: "left" | "right" | "eew", seconds: readonly number[]) => seconds.map((t) => (states[t][key]?.page ?? 0) + 1);

    const a = run(144, (t) => ({ right: 12, left: t < 5 ? 1 : 5 }));
    expect(numbers(a, "right", [11, 12, 59, 60, 143, 144])).toEqual([1, 2, 5, 6, 12, 1]);
    expect(numbers(a, "left", [16, 17, 64, 65])).toEqual([1, 2, 5, 1]);

    const b = run(132, (t) => ({ right: t < 65 ? 12 : t < 80 ? 13 : t < 90 ? 5 : t < 120 ? 1 : 3 }));
    expect(numbers(b, "right", [60, 65, 71, 72, 80, 83, 84, 90, 120, 131, 132])).toEqual([6, 6, 6, 7, 5, 5, 1, 1, 1, 1, 2]);

    // 20 秒に 1 ページになって戻り、40 秒に区分、60 秒に EventID が替わる
    const id = (t: number) => (t < 40 ? "eew:normal:1" : t < 60 ? "eew:training:1" : "eew:training:2");
    const c = run(72, (t) => ({ eew: [id(t)], inner: { [id(t)]: t === 20 ? 1 : 3 } }));
    expect(numbers(c, "eew", [19, 21, 32, 33, 39, 40, 51, 52, 59, 60, 71, 72])).toEqual([2, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2]);

    expect(run(24, () => ({ inner: { quake: 4 } })).at(-1)).toEqual(NONE);
    expect(run(12, () => ({ eew: ["eew:normal:1"], inner: { quake: 4, "eew:normal:1": 3 } })).at(-1)?.eew).toMatchObject({ id: "eew:normal:1", page: 1 });
  });
});

// P4-SCN-T04 受入条件（AC03）
describe("P4-SCN-T04 最大予測震度が上がった続報でだけ 1 ページ目へ戻る", () => {
  it("5弱 → 5弱 は番号と残りの秒が続き、6弱 で戻って 12 秒を数え直す。「5弱以上」と 5弱の間は戻らず、不明から 5弱は戻る", async () => {
    const [first, same, higher] = await receive("77_01_04_240613_VXSE45", "77_01_05_240613_VXSE45", "77_01_26_240613_VXSE45");
    let pages = ticks(first, NONE, 13 + 5);
    expect(pages.eew?.page).toBe(1);
    pages = ticks(same, pages, 6);
    expect(pages.eew?.page).toBe(1);
    pages = ticks(same, pages, 1); // 続報の前の 5 回と合わせて 12 回目。2 ページなので次は 1 ページ目
    expect(pages.eew?.page).toBe(0);
    pages = ticks(same, pages, 12 + 3);
    expect(pages.eew?.page).toBe(1);
    pages = ticks(higher, pages, 1);
    expect(pages.eew?.page).toBe(0);
    pages = ticks(higher, pages, 11);
    expect(pages.eew?.page).toBe(0);
    pages = ticks(higher, pages, 1);
    expect(pages.eew?.page).toBe(1);

    const withMax = (f: DisplayLevel, t: DisplayLevel): DisplayWireSnapshot => { const { current } = higher, { eew } = current;
      return { ...higher, current: { ...current, eew: { ...eew, wire: { ...eew.wire, cards: eew.wire.cards.map((card) => ({ ...card, max: { f, t } })) } } } }; };
    pages = ticks(withMax(5, 10), NONE, 13);
    const seen = [withMax(5, 5), withMax(5, 10), withMax(null, null), withMax(5, 5)].map((snapshot) => (pages = ticks(snapshot, pages, 1)).eew?.page);
    expect(seen).toEqual([1, 1, 1, 0]);
  });

  // 契約境界（publicFunctions の eew-cards.ts の関数）: client が確かめるのは外形だけなので、欄の欠けたカードが届く
  it("最大予測震度の欄が無いカードでも、段の関数は例外を出さない", async () => {
    const [snapshot] = await receive("77_01_04_240613_VXSE45");
    const broken = acceptSnapshot({ snapshot: null, unsupported: false, changed: [], detail: null }, JSON.stringify(snapshot, (key, value: unknown) => (key === "max" ? undefined : value))).snapshot;
    expect(broken?.current.eew.wire.cards).toHaveLength(1);
    expect(eewLevels(broken).size).toBe(0);
  });
});

// P4-SC2-T01 受入条件（P4-SC2-AC01・AC02）
describe("P4-SC2-T01 押した列は次のページで止まり、再開か 600 回の処理で自動に戻る", () => {
  it("(a)〜(f) 止める・数え直す・再開・ほかの列・最後の次・描いてある番号・ページの数の変化", () => {
    // 描いてある画面。shown は 0 からの番号で、省けば状態の番号（越えた番号は、描く側と同じに最後のページ）
    const drawnFrame = (pages: PageState, count: Readonly<Record<ShellColumn, number>>, shown: Partial<Record<ShellColumn, number>> = {}): ShellFrame => {
      const base = frameOf(IDLE, { top: [], middle: [], cover: [] });
      const card = (column: ShellColumn): ShellDrawCard[] => { const total = count[column], page = Math.min(shown[column] ?? pages[column]?.page ?? 0, total - 1);
        return total < 2 ? [] : [{ id: column, layer: "middle", rect: { x: 0, y: 0, w: 1, h: 1 }, dimmed: false, shifted: false, openable: false, under: [], rows: [], token: null, column,
          mark: { text: `${page + 1}/${total}`, page, pages: total, at: "last", stopped: null, resume: null } }]; };
      return { ...base, cards: [...card("left"), ...card("right")], pageCount: count };
    };
    const TWELVE = { left: 5, right: 12 };
    const run = (pages: PageState, times: number, count = TWELVE): PageState => { for (let i = 0; i < times; i++) pages = nextPages(pages, drawnFrame(pages, count), new Map()); return pages; };
    const press = (pages: PageState, kind: "next" | "resume", column: ShellColumn, count = TWELVE, shown = {}): PageState => pressPages(pages, drawnFrame(pages, count, shown), new Map(), { kind, column });
    const at = (pages: PageState, column: ShellColumn = "right") => [(pages[column]?.page ?? 0) + 1, pages[column]?.stopped != null];

    // (a) 2/12 を押す。数え始めの 1 回と 599 回は止まったまま、600 回目に戻り、その 12 回目に次へ
    const second = run(NONE, 13), held = press(second, "next", "right");
    expect(at(second)).toEqual([2, false]);
    expect([held, run(held, 1), run(held, 600), run(held, 601), run(held, 612), run(held, 613)].map((pages) => at(pages))).toEqual([[3, true], [3, true], [3, true], [3, false], [3, false], [4, false]]);
    const again = press(run(held, 595), "next", "right");
    expect([again, run(again, 600), run(again, 601)].map((pages) => at(pages))).toEqual([[4, true], [4, true], [4, false]]);
    // (b) 5 分の後に再開
    const resumed = press(run(held, 301), "resume", "right");
    expect([resumed, run(resumed, 12), run(resumed, 13), run(resumed, 25)].map((pages) => at(pages))).toEqual([[3, false], [3, false], [4, false], [5, false]]);
    // (c) 右を止めても左は進む
    expect([run(held, 11), run(held, 12)].map((pages) => at(pages, "left"))).toEqual([[2, false], [3, false]]);
    // (d) 最後の次は 1 ページ目 (e) 状態は 3 ページ目、描いてあるのは 2 ページ目の時に押すと 3 ページ目
    expect(at(press(run(NONE, 133), "next", "right"))).toEqual([1, true]);
    const third = run(NONE, 25);
    expect(at(third)).toEqual([3, false]);
    expect(at(press(third, "next", "right", TWELVE, { right: 1 }))).toEqual([3, true]);
    // (f) 止めた 5/5 が 4 ページ → 1 ページ → 3 ページ
    const five = { left: 1, right: 5 }, last = run(press(run(NONE, 37, five), "next", "right", five), 1, five), four = run(last, 20, { left: 1, right: 4 });
    expect([last, four].map((pages) => at(pages))).toEqual([[5, true], [4, true]]);
    const single = run(four, 1, { left: 1, right: 1 });
    expect(single.right).toBeNull();
    expect([run(single, 12, { left: 1, right: 3 }), run(single, 13, { left: 1, right: 3 })].map((pages) => at(pages))).toEqual([[1, false], [2, false]]);
  });
});

// P4-SC2-T02 受入条件（P4-SC2-AC04）
describe("P4-SC2-T02 大きいカードの点を押すと、そのページから 12 秒を数え直して送り続ける", () => {
  it("77_01_26: 3 つ目の点・今のページの点・最初の処理の前。押した後に最大予測震度が上がると 1 ページ目", async () => {
    const [snapshot] = await receive("77_01_26_240613_VXSE45");
    const dot = (page: number): PagePress => ({ kind: "dot", page });
    const press = (shown: DisplayWireSnapshot, pages: PageState, page: number) => pressPages(pages, draw(shown, pages), eewLevels(shown), dot(page));
    const numbers = (pages: PageState, counts: readonly number[]) => counts.map((count) => (ticks(snapshot, pages, count).eew?.page ?? 0) + 1);
    const second = ticks(snapshot, NONE, 13 + 8);
    expect(numbers(second, [0])).toEqual([2]);
    expect(numbers(press(snapshot, second, 2), [0, 1, 12, 13])).toEqual([3, 3, 3, 4]);
    expect(numbers(press(snapshot, second, 1), [0, 12, 13])).toEqual([2, 2, 3]);
    expect(numbers(press(snapshot, NONE, 2), [0, 12, 13])).toEqual([3, 3, 4]);

    const withMax = (level: DisplayLevel): DisplayWireSnapshot => { const { current } = snapshot, { eew } = current;
      return { ...snapshot, current: { ...current, eew: { ...eew, wire: { ...eew.wire, cards: eew.wire.cards.map((card) => ({ ...card, max: { f: level, t: level } })) } } } }; };
    // 6弱 で処理 → 5弱 を描く → 押す → 6弱 を描く → 次の処理
    const pressed = press(withMax(5), ticks(withMax(7), NONE, 1), 2);
    expect(pressed.eew?.page).toBe(2);
    expect(ticks(withMax(7), pressed, 1).eew?.page).toBe(0);
    // 逆の順: 5弱 で処理 → 6弱 を描く → 押す（すぐ移る） → 次の処理で 1 ページ目
    const raised = press(withMax(7), ticks(withMax(5), NONE, 1), 2);
    expect(raised.eew?.page).toBe(2);
    expect(ticks(withMax(7), raised, 1).eew?.page).toBe(0);
  });
});

// P4-TCD-T04 契約境界（P4-TCD-AC05）
describe("P4-TCD-T04 津波のカードは、区分が重くなった時と最初の海岸の観測でだけ 1 ページ目へ戻る", () => {
  it("戻る 2 つの時・続く時・消えて戻った時", async () => {
    const [empty] = await receive("77_01_04_240613_VXSE45");
    type Sea = Readonly<{ k: TsunamiForecastRow["k"]; h?: string; count?: number; seen?: string }>;
    const sea = ({ k, h = "３ｍ", count = 120, seen }: Sea): DisplayWireSnapshot => {
      const { tsunami } = empty.current, common = { eventId: "A", operation: "normal", reportTime: "2024-01-01T16:22:00+09:00", unread: false, marks: [], unknownAreas: 0, ref: { id: "t", rev: "r" } } as const;
      const observations: TsunamiObservationWire[] = seen == null ? [] : [{ ...common, family: "VTSE51", stations: 1, estimations: [], top: { name: { text: "輪島港", cut: false }, h: { v: seen, desc: null, cut: false }, hCond: null, cond: null, at: null } }];
      const rows = Array.from({ length: count }, (): TsunamiForecastRow => ({ c: "340", k, first: { raw: "2024-01-01T16:40:00+09:00", cond: null }, h: { v: "3", desc: h, cut: false } }));
      return { ...empty, current: { ...empty.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, forecasts: [{ ...common, serial: 0, comment: null, omittedUnkeyed: 0, dupAreas: 0, rows, unkeyed: [] }], observations } } } };
    };
    const at = ({ tsunami }: PageState) => [tsunami?.page, tsunami?.seconds];
    const advisory = sea({ k: "advisory" }), warning = sea({ k: "warning" });
    // 数え始めの 1 回と 47 回で、4 ページ目の残り 1 秒
    const levels = (snapshot: DisplayWireSnapshot) => new Map([...eewLevels(snapshot), ...tsunamiLevels(snapshot)]);
    const back = (from: DisplayWireSnapshot, to: DisplayWireSnapshot) => { const fourth = ticks(from, NONE, 1 + 47), { coast } = tsunamiArrivals(tsunamiArrivals(null, from, true).seen, to, true), first = nextPages(fourth, draw(to, fourth), levels(to), coast); return [fourth, first, ticks(to, first, 11), ticks(to, first, 12)].map(at); };
    const returned = [[3, 11], [0, 0], [0, 11], [1, 0]], kept = [[3, 11], [4, 0], [4, 11], [5, 0]];
    expect([back(advisory, warning), back(warning, sea({ k: "warning", seen: "0.5" })), back(warning, sea({ k: "advisory", seen: "0.5" }))]).toEqual([returned, returned, returned]);
    const continued: readonly (readonly [string, DisplayWireSnapshot, DisplayWireSnapshot])[] = [["警報 → 注意報", warning, advisory], ["3m → 高い", warning, sea({ k: "warning", h: "高い" })],
      ["区域が増えた", warning, sea({ k: "warning", count: 130 })], ["2 通目の観測", sea({ k: "warning", seen: "0.5" }), sea({ k: "warning", seen: "1.2" })]];
    for (const [name, from, to] of continued) expect([name, back(from, to)]).toEqual([name, kept]);
    // 訓練のカードは、段だけで、最初の観測でも戻る
    const drill = (snapshot: DisplayWireSnapshot): DisplayWireSnapshot => JSON.parse(JSON.stringify(snapshot).replaceAll('"operation":"normal"', '"operation":"training"'));
    expect([back(drill(warning), drill(sea({ k: "warning", seen: "0.5" }))), back(drill(sea({ k: "warning", seen: "0.5" })), drill(sea({ k: "warning", seen: "1.2" })))]).toEqual([returned, kept]);
    // 観測の欄だけが読めない値を 1 秒の処理が見て、元に戻っても続く（P4-TSA-D-COAST-FIRST）
    const seen = sea({ k: "warning", seen: "0.5" }), { tsunami } = seen.current, torn = { ...seen, current: { ...seen.current, tsunami: { ...tsunami, wire: { ...tsunami.wire, observations: [{ ...tsunami.wire.observations[0], top: "" }] } } } } as unknown as DisplayWireSnapshot;
    expect(at(ticks(seen, ticks(torn, ticks(seen, NONE, 48), 1), 1))).toEqual([4, 1]);
    // 列の番号が替わっても続く
    const fourth = ticks(warning, NONE, 48);
    expect(at(ticks(warning, { ...fourth, left: { page: 1, seconds: 3, stopped: 5 } }, 1))).toEqual([4, 0]);
    // 無い事を 1 秒の処理が見ると忘れる
    expect(at(ticks(warning, ticks(empty, fourth, 1), 1))).toEqual([0, 0]);
  });
});

// P4-TSS-T03 契約境界（P4-TSS-AC03 (4)）
describe("P4-TSS-T03 観測点のページが出ている時に見出しの組が替わると、次の処理で 1 ページ目へ戻る", () => {
  it("(a)〜(g) 戻る時・続く時・印の残り方", () => {
    const ID = "tsunami:normal", CARD = 11, FULL = 24;
    // 津波のカードのページの数。0 はカードが無い画面
    const frame = (count: number): ShellFrame => ({ ...frameOf(IDLE, { top: [], middle: [], cover: [] }), innerPageCount: count === 0 ? {} : { [ID]: count } });
    const run = (pages: PageState, counts: readonly number[], back = false): PageState => counts.reduce((last, count, i) => nextPages(last, frame(count), new Map([[ID, 4]]), back && i === 0), pages);
    const times = (count: number, length: number) => Array.from({ length }, () => count), at = ({ tsunami }: PageState) => [tsunami?.page, tsunami?.seconds];
    const on = (page: number, seconds: number): PageState => run(NONE, times(FULL, 1 + (page - 1) * 12 + seconds));
    const coast = { id: "coast", rev: "1" }, sea = { id: "sea", rev: "1" }, both = [coast, sea], next = [{ id: "coast", rev: "2" }, sea];
    const moved = (pages: PageState, before: readonly { id: string; rev: string }[], after: readonly { id: string; rev: string }[], count = FULL) => stationsMoved(onStations(pages, frame(count), count === CARD ? null : CARD), before, after);
    const sixteenth = on(16, 7), returned = [[0, 0], [0, 11], [1, 0]];
    expect(at(sixteenth)).toEqual([15, 7]);
    const back = moved(sixteenth, both, next);
    // (a) 一覧が無くなった。途中で一覧がそろっても同じ (b) 次の処理の前に、もうそろっていた
    for (const counts of [times(CARD, 13), [...times(CARD, 4), ...times(FULL, 9)], times(FULL, 13)]) expect([1, 12, 13].map((n) => at(run(sixteenth, counts.slice(0, n), back)))).toEqual(returned);
    // (c) 沖合の一覧のページの時に、海岸の見出しだけが替わる
    expect(at(run(on(23, 3), times(FULL, 1), moved(on(23, 3), both, next)))).toEqual([0, 0]);
    // (d) 前のページの時は、番号と残りの秒が続く。一覧の前の最後の残り 1 秒で一覧が無くなれば、12 秒の後の 1 ページ目
    for (const page of [5, 11]) { const shown = on(page, 7); expect([page, at(run(shown, times(CARD, 1), moved(shown, both, next)))]).toEqual([page, [page - 1, 8]]); }
    const last = on(11, 11);
    expect(at(run(last, times(CARD, 1), moved(last, both, next)))).toEqual([0, 0]);
    // (e) 組が替わらなければ、「取れない」のページの時に一覧がそろっても続く。並びだけが替わった時も同じ
    const twelfth = run(NONE, times(12, 1 + 11 * 12 + 7));
    expect(at(run(twelfth, times(FULL, 1), moved(twelfth, both, [sea, coast], 12)))).toEqual([11, 8]);
    // (f) 同じ 1 秒の内に沖合の見出しが増えて消え、組も数も元のまま (g) 印が付いた後で、カードが消えて戻る
    const extra = [...both, { id: "sea-2", rev: "1" }], added = moved(sixteenth, both, extra);
    expect([added, at(run(sixteenth, times(FULL, 1), added || moved(sixteenth, extra, both, CARD)))]).toEqual([true, [0, 0]]);
    expect(at(run(sixteenth, times(FULL, 1), moved(sixteenth, both, []) || moved(sixteenth, [], both, CARD)))).toEqual([0, 0]);
    // 1 秒の処理がカードの無い事を見ると、番号と同じに忘れる
    expect(run(sixteenth, [0], back).tsunami).toBeNull();
  });
});

// P4-SC3-T02・T03 の画面。地震のカード 1 枚（sea を渡すと、そのページ数の津波のカードも在る）の左の列で、rows は新着の行の id と、その行のページ（0 から）。main.ts と同じ順に、仮に組む → 番号と明るい行を決める → 描く
type Sheet = Readonly<{ rows: Readonly<Record<string, number>>; count?: number; dark?: boolean; sea?: number }>;
function screen(sheet: Sheet = { rows: {} }) {
  let pages = NONE, frame: ShellFrame | null = null;
  const compose = (): ShellFrame => {
    const { rows, count = 5, dark = false, sea } = sheet, page = Math.min(pages.left?.page ?? 0, count - 1), base = frameOf(IDLE, { top: [], middle: [], cover: [] });
    const rowPages = { ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`old-${i}`, i])), ...rows };
    return { ...base, rowPages, pageCount: { left: count, right: 1 }, innerPageCount: sea == null ? {} : { "tsunami:normal": sea }, resumeLeft: count > 1 && pages.left?.stopped != null ? { text: "", x: 0, y: 0 } : null, cards: [{ id: "quake", layer: "middle", rect: { x: 0, y: 0, w: 1, h: 1 }, dimmed: dark, shifted: dark, openable: false, under: [], token: null, column: "left",
      rows: Object.entries(rowPages).filter(([, at]) => at === page).map(([id]) => ({ id, height: 1, token: null, texts: [], continuation: [] })), mark: count < 2 ? null : { text: "", page, pages: count, at: "head", stopped: null, resume: null } }] };
  };
  const self = {
    paint: (next: Sheet = sheet, first: readonly ShellColumn[] = []) => { sheet = next; pages = settlePages(pages, frame, compose(), first); frame = compose(); return self; },
    // 受けるだけ（描かない）。next は受けた値の画面
    receive: (fresh: readonly string[], gone: readonly string[] = [], next: Sheet = sheet) => { sheet = next; pages = arrivePages(pages, { fresh, gone }); return self; },
    // 1 秒の処理だけと、処理のたびに描く形。自動に戻る処理は、その中で描く
    turn: (back = false) => { const last = pages; if (frame != null) pages = nextPages(pages, frame, new Map(), back); const own = returned(last, pages); return own.length > 0 ? self.paint(sheet, own) : self; },
    run: (times: number) => { for (let i = 0; i < times; i++) self.turn().paint(); return self; },
    // 押す。「再開」と「新着あり」は、その中で描く
    press: (kind: "next" | "resume" | "arrived") => { const press: PagePress = kind === "arrived" ? { kind, column: "left" } : { kind, column: "left" }; if (frame != null) pages = pressPages(pages, frame, new Map(), press); return self.paint(sheet, jumps(press)); },
    sea: () => (pages.tsunami?.page ?? 0) + 1,
    // 出ているページ・明るい行・「新着あり」・止まっているか
    at: () => [(pages.left?.page ?? 0) + 1, (pages.news?.lit ?? []).map((item) => item.id).join(), frame != null && unseen(pages, frame), pages.left?.stopped != null],
    page: () => (pages.left?.page ?? 0) + 1,
  };
  return self.paint();
}
// 3/5 の 9 秒目
const third = () => screen().run(1 + 24 + 9);

// P4-SC3-T02 受入条件（P4-SC3-AC01・AC03・AC04）
describe("P4-SC3-T02 止めていない列は、新着のページへすぐ替わり、途中で替わったページの次へ進む", () => {
  it("(a) 3/5 → 1/5 → 12 で 4/5。替わっている間にもう 1 件届いても、進む先は 4/5", () => {
    const shown = third();
    expect(shown.at()).toEqual([3, "", false, false]);
    expect(shown.receive(["a"]).paint({ rows: { a: 0 } }).at()).toEqual([1, "a", false, false]);
    expect([shown.run(12).page(), shown.run(1).page(), shown.run(12).page(), shown.run(12).page()]).toEqual([1, 4, 5, 1]);
    const twice = third().receive(["a"]).paint({ rows: { a: 0 } }).run(5).receive(["b"]).paint({ rows: { a: 0, b: 1 } });
    expect(twice.at()).toEqual([2, "b", false, false]);
    expect([twice.run(12).page(), twice.run(1).page()]).toEqual([2, 4]);
  });

  it("(b) 20 回おきに届き続けても全部のページが描かれ、番号だけ進んで描かれないページは出たと数えない", () => {
    const steady = screen(), seen = new Set<number>(), rows: Record<string, number> = {};
    for (let i = 0; i < 100; i++) { if (i % 20 === 0) { rows[`q${i}`] = 0; steady.receive([`q${i}`]).paint({ rows }); } seen.add(steady.run(1).page()); }
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5]);
    // AC03 (10): 途中で替わったのは 2/5。番号が 3/5 へ進み、描く前に次の新着
    const late = screen().run(13).receive(["a"]).paint({ rows: { a: 0 } }).run(12).turn();
    expect(late.page()).toBe(3);
    late.receive(["b"]).paint({ rows: { a: 0, b: 0 } });
    expect([late.page(), late.run(12).page(), late.run(1).page()]).toEqual([1, 1, 3]);
    // 途中で替わったページが、いま出ているページの前なら、いま出ているページの次
    expect(screen().receive(["a"]).paint({ rows: { a: 1 } }).run(13).page()).toBe(3);
  });

  it("(c) 今のページの新着は秒だけ戻り、1 つの値で 2 つのページなら小さい番号。残りは順番で出て明るい", () => {
    const same = third().receive(["a"]).paint({ rows: { a: 2 } });
    expect([same.at(), same.run(12).page(), same.run(1).page()]).toEqual([[3, "a", false, false], 3, 4]);
    const two = third().receive(["far", "near"]).paint({ rows: { far: 3, near: 1 } });
    expect([two.at(), two.paint().run(12).at(), two.run(1).at()]).toEqual([[2, "near", true, false], [2, "", true, false], [4, "far", false, false]]);
  });

  it("(d) 明るいのは描いた後の処理 6 回まで、最初に出た時だけで、足された行は別に数える", () => {
    const lit = third().receive(["a"]).paint({ rows: { a: 0 } });
    expect([lit.run(6).at()[1], lit.run(1).at()[1], lit.run(6 + 24).at()]).toEqual(["a", "", [1, "", false, false]]);
    const more = third().receive(["a"]).paint({ rows: { a: 0 } }).run(4).receive(["b"]).paint({ rows: { a: 0, b: 0 } });
    expect([more.at()[1], more.run(3).at()[1], more.run(3).at()[1], more.run(1).at()[1]]).toEqual(["a,b", "b", "b", ""]);
    // ページが替わればそこで終わる
    expect(third().receive(["a"]).paint({ rows: { a: 0 } }).run(2).press("next").at()).toEqual([2, "", false, true]);
    // 1 ページの列では、行が明るくなるだけ
    expect(screen({ rows: {}, count: 1 }).receive(["a"]).paint({ rows: { a: 0 }, count: 1 }).at()).toEqual([1, "a", false, false]);
  });

  it("(e) 押した後・「再開」の後・1 ページになった後は、途中で替わったページを使わない", () => {
    const cut = () => third().receive(["a"]).paint({ rows: { a: 0 } });
    expect(cut().press("next").press("resume").run(13).page()).toBe(3);
    expect(cut().press("resume").run(13).page()).toBe(2);
    expect(cut().paint({ rows: { a: 0 }, count: 1 }).paint({ rows: { a: 0 } }).run(13).page()).toBe(2);
  });

  it("(f) まだ出ていない行は、消えて戻っても新着のまま。取消で外れ、描く前の値は合わせる", () => {
    const lost = third().receive(["a"]).paint({ rows: {} });
    expect([lost.at(), lost.paint({ rows: { a: 0 } }).at()]).toEqual([[3, "", false, false], [1, "a", false, false]]);
    expect(third().receive(["a"]).paint({ rows: {} }).receive([], ["a"]).paint({ rows: { a: 0 } }).at()).toEqual([3, "", false, false]);
    expect(third().receive(["a"]).receive(["b"]).receive([], ["b"]).paint({ rows: { a: 0, b: 1 } }).at()).toEqual([1, "a", false, false]);
  });
});

// P4-SC3-T03 受入条件（P4-SC3-AC05〜AC07）
describe("P4-SC3-T03 止めた列と、覆われて暗い列の新着", () => {
  // 2/5 を押して 3/5 で止める
  const held = () => screen().run(13).press("next");
  const both = { rows: { a: 0, c: 2 } };

  it("(a) 止めた列は替えずに「新着あり」を出し、押すと小さい番号のページへ移って止まったまま、そこから 10 分", () => {
    const shown = held().receive(["a", "c"]).paint(both);
    expect([shown.at(), shown.press("arrived").at(), shown.run(13).at()]).toEqual([[3, "c", true, true], [1, "a", false, true], [1, "", false, true]]);
    const late = held().run(594).receive(["a"]).paint({ rows: { a: 0 } }).press("arrived");
    expect([late.run(600).at(), late.run(1).at()]).toEqual([[1, "", false, true], [1, "", false, false]]);
    // 残る間は出たままで、もう 1 度押すと次のページ。番号を押して着いても出た物になる
    const two = held().receive(["e"]).paint({ rows: { e: 4 } }).receive(["b"]).paint({ rows: { e: 4, b: 1 } });
    expect([two.press("arrived").at(), two.press("arrived").at()]).toEqual([[2, "b", true, true], [5, "e", false, true]]);
    expect(held().receive(["d"]).paint({ rows: { d: 3 } }).press("next").at()).toEqual([4, "d", false, true]);
  });

  it("(b) 「再開」と 600 回の後は、いちばん小さい新着のページから番号の順。止めていない列で押しても止まらない", () => {
    const waiting = () => held().receive(["a"]).paint({ rows: { a: 0 } });
    const resumed = waiting().press("resume");
    expect([resumed.at(), resumed.run(12).page(), resumed.run(1).page()]).toEqual([[1, "a", false, false], 1, 2]);
    const timed = waiting().run(600);
    expect([timed.at(), timed.run(1).at(), timed.run(11).page(), timed.run(1).page()]).toEqual([[3, "", true, true], [1, "a", false, false], 1, 2]);
    const free = third().receive(["b", "e"]).paint({ rows: { b: 1, e: 4 } });
    expect([free.at(), free.press("arrived").at(), free.run(13).page()]).toEqual([[2, "b", true, false], [5, "e", false, false], 1]);
  });

  it("(c) 覆われている間は出た物にならず、覆いが取れるか上げると替わる。止めた列は替えない", () => {
    const dark = { rows: { a: 0 }, dark: true }, light = { rows: { a: 0 } };
    // AC07 (5): 暗い 3/5 に新着 → 「再開」 → 12 で 4/5 → 覆いが取れて 1/5 → 12 で 5/5
    const shown = held().receive(["a"]).paint(dark);
    expect(shown.at().slice(0, 2)).toEqual([3, ""]);
    expect([shown.press("resume").at(), shown.run(13).at()]).toEqual([[3, "", true, false], [4, "", true, false]]);
    expect([shown.run(8).paint(light).at(), shown.run(13).at()]).toEqual([[1, "a", false, false], [5, "", false, false]]);
    expect(held().receive(["a"]).paint(dark).paint(light).at()).toEqual([3, "", true, true]);
    // 暗いまま 1 ページ目が出ても、出た物にならない
    const passed = screen({ rows: {}, dark: true }).run(1).receive(["a"]).paint(dark).run(14);
    expect([passed.page(), passed.paint(light).at()]).toEqual([2, [1, "a", false, false]]);
    // 暗いまま 10 分
    const timed = held().receive(["a"]).paint(dark).run(601);
    expect([timed.at(), timed.paint(light).at()]).toEqual([[3, "", true, false], [1, "a", false, false]]);
    // 覆われている間に 2 つの値 → 後の値のページ
    expect(third().receive(["a"]).paint(dark).receive(["e"]).paint({ rows: { a: 0, e: 4 }, dark: true }).paint({ rows: { a: 0, e: 4 } }).at()).toEqual([5, "e", true, false]);
  });

  // 実不具合の再発防止（レビュー 1・2 巡目）: 受けた値・押下・自動に戻る処理・覆いの解除が、続けて起きる
  it("(d) 押した時と自動に戻る時は、その場の画面で行き先を決め、その後に届いた物は普通の決まりで替わる", () => {
    const ae = { rows: { a: 0, e: 4 } }, dark = { ...ae, dark: true }, cb = { rows: { c: 2, b: 0 } };
    // 暗い、止めた 3/5 に a（1 ページ目）、続けて e（5 ページ目）。もう 1 つは、止めた 3/5 で、出ていない新着は無く、明るい行 c だけが残る
    const covered = () => held().receive(["a"]).receive(["e"]).paint(dark), litOnly = (after: number) => held().run(after).receive(["c"]).paint({ rows: { c: 2 } });
    // 画面・その 11 回後の番号・13 回後の番号（自動に戻った処理は 0 回目に数えるので、次へ進むのは 12 回目か 13 回目）
    const table: readonly (readonly [string, ReturnType<typeof screen>, readonly unknown[], number, number])[] = [
      ["受けて行が動く → 自動", held().receive(["a"]).paint({ rows: { a: 0 } }).run(600).receive([], [], { rows: { a: 1 } }).turn(), [2, "a", false, false], 2, 3],
      ["受ける 2 つ → 自動", held().run(600).receive(["a"]).receive(["e"], [], ae).turn(), [1, "a", true, false], 1, 2],
      ["送るページの外から戻る → 自動", held().receive(["x"]).paint().run(600).receive([], [], { rows: { x: 0 } }).turn(), [1, "x", false, false], 1, 2],
      ["暗い → 再開 → 覆いが取れる", covered().press("resume").paint(ae), [5, "e", true, false], 5, 4],
      ["暗い → 自動 → 覆いが取れる", covered().run(600).turn().paint(ae), [5, "e", true, false], 5, 4],
      ["明るい行だけ → 再開 → 届く", litOnly(0).press("resume").receive(["b"], [], cb).paint(), [1, "b", false, false], 1, 4],
      ["明るい行だけ → 自動 → 届く", litOnly(598).run(2).turn().receive(["b"], [], cb).paint(), [1, "b", false, false], 1, 4],
      ["再開 → 届く", held().receive(["a"]).paint({ rows: { a: 0 } }).press("resume").receive(["e"], [], ae).paint(), [5, "e", false, false], 5, 2],
      ["「新着あり」→ 毎秒の処理", held().receive(["a"]).paint({ rows: { a: 0 } }).press("arrived").turn().paint(), [1, "a", false, true], 1, 1],
    ];
    expect(table.map(([name, shown]) => [name, shown.at(), shown.run(11).page(), shown.run(2).page()])).toEqual(table.map(([name, , ...want]) => [name, ...want]));
    // 同じ公開で、津波のカードの 1 ページ目への戻しと新着が両方起きる
    const sea = screen({ rows: {}, sea: 24 }).run(1 + 24 + 9);
    expect([sea.page(), sea.sea()]).toEqual([3, 3]);
    sea.receive(["a"]).turn(true).paint({ rows: { a: 0 }, sea: 24 });
    expect([sea.at(), sea.sea()]).toEqual([[1, "a", false, false], 1]);
  });
});

// P4-TSA-T02・T03 の画面。津波のカード 1 枚と、3/5 の「地震 24時間」。rows は区域と、その区域のページ（1 から）。main.ts と同じ順に、受ける → 仮に組む → 番号と明るい区域を決める → 描く
// level は津波のカードの段（区分×2）、id は訓練のカードの時だけ替える
type Sea = Readonly<{ rows?: Readonly<Record<string, number>>; count: number; level?: number; dark?: boolean; id?: string; quakes?: Readonly<Record<string, number>> }>;
function tsunamiScreen(start: Sea, page = 1, left = NONE.left) {
  let sheet = start, back = false, frame: ShellFrame | null = null, drawn: Sea = start;
  let pages: PageState = { ...NONE, left, tsunami: page === 1 ? null : { id: start.id ?? "tsunami:normal", page: page - 1, seconds: 3, level: start.level ?? 6 } };
  const levels = ({ id = "tsunami:normal", level = 6 }: Sea) => new Map([[id, level]]);
  const compose = (): ShellFrame => {
    const { rows = {}, count, dark = false, id = "tsunami:normal", quakes = {} } = sheet, base = frameOf(IDLE, { top: [], middle: [], cover: [] }), rowPages = { "old-0": 0, ...quakes };
    const box = { layer: "middle", rect: { x: 0, y: 0, w: 1, h: 1 }, shifted: false, openable: false, under: [], token: null, column: "left", mark: null } as const, at = Math.min(pages.left?.page ?? 0, 4);
    return { ...base, rowPages: { ...rowPages, ...Object.fromEntries(Object.entries(rows).map(([name, on]) => [name, on - 1])) }, pageCount: { left: 5, right: 1 }, innerPageCount: count === 0 ? {} : { [id]: count },
      cards: [...(count === 0 ? [] : [{ ...box, id, dimmed: dark, rows: [] }]), { ...box, id: "quake", dimmed: false, rows: Object.keys(rowPages).map((name) => ({ id: name, height: 1, token: null, texts: [], continuation: [] })), mark: { text: "", page: at, pages: 5, at: "head", stopped: null, resume: null } }] };
  };
  const shown = () => (pages.tsunami == null ? 1 : Math.min(pages.tsunami.page, Math.max(sheet.count, 1) - 1) + 1);
  const self = {
    paint: (next: Sea = sheet) => { sheet = next; pages = settlePages(pages, frame, compose(), [], back, levels(sheet).get("tsunami:normal")); frame = compose(); drawn = sheet; return self; },
    // 受けるだけ。moved は、1 ページ目へ戻す印（観測点のページの stationsMoved か、最初の海岸の観測）
    take: (next: Sea, fresh: readonly string[] = [], gone: readonly string[] = [], moved = false) => { sheet = next; back ||= moved; pages = arrivePages(pages, { fresh, gone }, "tsunamiNews"); return self; },
    first: (next: Sea) => { sheet = next; pages = firstTsunami(pages); return self; },
    quake: (id: string) => { pages = arrivePages(pages, { fresh: [id], gone: [] }); return self; },
    turn: () => { if (frame != null) pages = nextPages(pages, frame, back ? levels(sheet) : levels(drawn), back); back = false; return self; },
    run: (times: number) => { for (let i = 0; i < times; i++) self.turn().paint(); return self; },
    at: () => [shown(), (pages.tsunamiNews?.lit ?? []).map(({ id }) => id).join()],
    left: () => [(pages.left?.page ?? 0) + 1, pages.left?.stopped != null],
    waiting: () => (pages.tsunamiNews?.wait ?? []).map(({ id }) => id).join(),
  };
  return self.paint();
}
// 能登 16:22 の新着のページ（P4-TSA-AC04 (7)）
const NOTO_AREAS = { ishikawa: 1, yamagata: 2, fukui: 3, hokkaido: 5, fukuoka: 6, saga: 7 }, AREAS = Object.keys(NOTO_AREAS);
const arrived = () => tsunamiScreen({ count: 7, level: 4 }, 5).take({ rows: NOTO_AREAS, count: 8 }, AREAS).paint();

// P4-TSA-T02 受入条件（P4-TSA-AC02〜AC06）
describe("P4-TSA-T02 津波のカードは、新着の区域のページへすぐ替わり、そこから番号の順に進む", () => {
  it("(a) 行き先と、その後の番号", () => {
    const shown = arrived();
    expect([shown.at(), shown.run(12).at(), shown.run(1).at(), shown.run(11).at(), shown.run(1).at()]).toEqual([[1, "ishikawa"], [1, ""], [2, "yamagata"], [2, ""], [3, "fukui"]]);
    // 残りは順番待ちで、次の新着の行き先にならない。3 秒で外れた石川県能登は、次に出た時にもう 1 度明るい
    const last = arrived().run(3).take({ rows: { ...NOTO_AREAS, okinawa: 8 }, count: 8 }, ["okinawa"]).paint();
    expect([last.at(), last.run(13).at(), last.run(12).at()]).toEqual([[8, "okinawa"], [1, "ishikawa"], [2, "yamagata"]]);
    // 今のページの新着は、秒だけを戻す
    const same = tsunamiScreen({ count: 7 }, 5).take({ rows: { a: 5 }, count: 7 }, ["a"]).paint();
    expect([same.at(), same.run(12).at(), same.run(1).at()]).toEqual([[5, "a"], [5, ""], [6, ""]]);
    // 同じ描画で両方が替わる。地震は途中で替わった 3/5 の次、津波は番号の順
    const both = tsunamiScreen({ count: 7 }, 5, { page: 2, seconds: 3, stopped: null }).take({ rows: { a: 2 }, count: 7, quakes: { q: 0 } }, ["a"]).quake("q").paint();
    expect([both.at(), both.left(), both.run(13).at(), both.left()]).toEqual([[2, "a"], [1, false], [3, ""], [4, false]]);
  });

  it("(b) 初めて出たカードは 1 ページ目から。訓練のカードの番号は続く", () => {
    const again = arrived().run(20).take({ count: 0 }).first({ rows: NOTO_AREAS, count: 8 }).paint();
    expect([again.at(), again.run(1).at(), again.run(12).at(), again.run(12).at()]).toEqual([[1, ""], [1, ""], [2, ""], [3, ""]]);
    expect(tsunamiScreen({ count: 7, id: "tsunami:training" }, 5).first({ count: 7, id: "tsunami:training" }).paint().at()).toEqual([5, ""]);
  });

  it("(c) 新着と重なっても、最初の海岸の観測では次の処理で 1 ページ目へ戻り、区域は順番で明るい。区分の上がりと 2 回目からの観測では戻らない", () => {
    // 段は、津波警報 4・大津波警報 6。coast は最初の海岸の観測の値（出たかの判定は T01）
    const on = (level: number): Sea => ({ rows: { a: 3 }, count: 7, level }), start = (level = 4) => tsunamiScreen({ count: 7, level }, 5), lit = (level: number, from = 4) => start(from).take(on(level), ["a"]).paint();
    const coast = (shown: ReturnType<typeof tsunamiScreen>, next: Sea, fresh: readonly string[] = [], gone: readonly string[] = []) => shown.take(next, fresh, gone, true);
    const onward: readonly (readonly [string, ReturnType<typeof tsunamiScreen>, number])[] = [["区分の上がりと同じ値", lit(6), 0], ["明るい間に続報", lit(6).run(2).paint(on(6)), 2], ["明るい間に軽くなる", lit(6).run(2).paint(on(4)), 2]];
    for (const [name, shown, ran] of onward) expect([name, shown.run(12 - ran).at()[0], shown.run(1).at()[0]]).toEqual([name, 3, 4]);
    const back: readonly (readonly [string, ReturnType<typeof tsunamiScreen>, number])[] = [
      ["同じ値", coast(start(), on(4), ["a"]).paint(), 5], ["引き上げと同じ値", coast(start(), on(6), ["a"]).paint(), 5], ["軽くなるのと同じ値", coast(start(6), on(4), ["a"]).paint(), 5], ["2 回後", coast(lit(6).run(2), on(6)).paint(), 3],
      ["描く前に、区域の後で観測", coast(start().take(on(4), ["a"]), on(4)).paint(), 5], ["描く前に、観測の後で区域", coast(start(), { count: 7, level: 4 }).take(on(4), ["a"]).paint(), 5], ["同じ 1 秒の内に軽くなる", coast(start(), on(6), ["a"]).paint().paint(on(4)), 5],
    ];
    for (const [name, shown, page] of back) expect([name, shown.at(), shown.run(1).at(), shown.run(11).at(), shown.run(1).at(), shown.run(12).at(), shown.run(7).at(), shown.run(5).at()]).toEqual([name, [page, ""], [1, ""], [1, ""], [2, ""], [3, "a"], [3, ""], [4, ""]]);
    // 暗い間に重なっても、覆いが取れた時は 1 ページ目で、区域は順番
    const covered = coast(start(), on(4), ["a"]).paint({ ...on(4), dark: true }).run(1).paint(on(4));
    expect([covered.at(), covered.run(24).at()]).toEqual([[1, ""], [3, "a"]]);
    // 最後の明るい区域が無くなるのと同時
    const emptied = coast(lit(4).run(1), { count: 7, level: 4 }, [], ["a"]).paint();
    expect([emptied.at(), emptied.run(1).at(), emptied.run(24).at()]).toEqual([[3, ""], [1, ""], [3, ""]]);
    // 戻る前に別の区域が届けば、戻って、どちらも順番。戻った後に届けば、すぐ替わる
    const both: Sea = { rows: { a: 3, b: 5 }, count: 7, level: 6 }, early = coast(start(), on(6), ["a"]).take(both, ["b"]).paint(), later = coast(start(), on(6), ["a"]).paint().run(2).take(both, ["b"]).paint();
    expect([early.run(1).at(), early.run(24).at(), early.run(24).at(), later.at(), later.run(13).at()]).toEqual([[1, ""], [3, "a"], [5, "b"], [5, "b"], [6, ""]]);
    // 新着の無いまま区分だけが上がれば、次の処理で戻る（P4-TCD-AC05 (3)）。明るい途中の区域は順番
    const nameless = lit(4).run(1).paint(on(6)), after = lit(4).run(10).paint(on(6));
    expect([nameless.at(), nameless.run(1).at(), nameless.run(24).at(), after.at(), after.run(1).at()]).toEqual([[3, "a"], [1, ""], [3, "a"], [3, ""], [1, ""]]);
    // 実不具合（2027-01-01 の総合レビュー）: 描画より 1 秒の処理が先でも、明るい途中の区域は順番待ちへ戻る。7 回目の処理をまたいでも同じ
    for (const before of [6, 7]) {
      const order = (painted: boolean) => { const screen = arrived().run(before).take({ rows: NOTO_AREAS, count: 8 }, [], [], true); return (painted ? screen.paint() : screen).run(1); };
      expect(order(false).at(), String(before)).toEqual([1, before === 6 ? "ishikawa" : ""]);
      expect([order(false).at(), order(false).run(12).at()], String(before)).toEqual([order(true).at(), order(true).run(12).at()]);
    }
  });

  it("(d) 観測点のページで続報と新着が重なると、どの順でも 1 ページ目へ戻り、新着は順番で明るい", () => {
    const on = (dark = false) => tsunamiScreen({ count: 24, dark }, 16), rows = { a: 5 };
    type Play = (shown: ReturnType<typeof tsunamiScreen>, dark: boolean) => ReturnType<typeof tsunamiScreen>;
    const orders: readonly (readonly [string, Play])[] = [
      ["続報 → 新着", (shown, dark) => shown.take({ count: 24, dark }, [], [], true).take({ rows, count: 24, dark }, ["a"]).paint()],
      ["続報 → 描く → 新着", (shown, dark) => shown.take({ count: 24, dark }, [], [], true).paint().take({ rows, count: 24, dark }, ["a"]).paint()],
      ["新着 → 続報", (shown, dark) => shown.take({ rows, count: 24, dark }, ["a"]).take({ rows, count: 24, dark }, [], [], true).paint()],
      ["描く前に 1 秒の処理", (shown, dark) => shown.take({ rows, count: 24, dark }, ["a"], [], true)],
    ];
    for (const dark of [false, true]) for (const [name, play] of orders) {
      const shown = play(on(dark), dark);
      expect([name, dark, shown.at(), shown.turn().paint({ rows, count: 24 }).at(), shown.run(47).at(), shown.run(1).at()]).toEqual([name, dark, [16, ""], [1, ""], [4, ""], [5, "a"]]);
    }
    // 戻る前に、新しい区域が出ているページに入っても、まだ明るくしない。戻った後、順番で明るい
    const here = on().take({ rows: { a: 16 }, count: 24 }, ["a"], [], true).paint();
    expect([here.at(), here.run(1).at(), here.run(15 * 12).at()]).toEqual([[16, ""], [1, ""], [16, "a"]]);
    // 新着を先に描いて 5/24 へ替わっていれば、続報では戻らない（印は付かない）
    expect(on().take({ rows, count: 24 }, ["a"]).paint().take({ rows, count: 24 }).paint().run(1).at()).toEqual([5, "a"]);
    // 暗い・戻し・最初の海岸の観測。戻した処理の 12 回後に 2 ページ目
    const three = on(true).take({ rows, count: 24, dark: true }, ["a"], [], true).turn().paint({ rows, count: 24 });
    expect([three.at(), three.run(11).at(), three.run(1).at()]).toEqual([[1, ""], [1, ""], [2, ""]]);
  });

  it("(e) 明るさが終わる前にページから外れた区域は、どの理由でも、次に出た時に初めから明るい", () => {
    const first = () => tsunamiScreen({ count: 8 }, 5).take({ rows: { a: 1 }, count: 8 }, ["a"]).paint(), moved = { rows: { a: 2, b: 5 }, count: 9 };
    // 16:22:33.5 → 33.7。海岸の箱が 1 ページ目に入る
    const pushed = first().take(moved, [], [], true).paint();
    expect([pushed.at(), pushed.run(1).at(), pushed.run(11).at(), pushed.run(1).at(), pushed.run(6).at(), pushed.run(1).at()]).toEqual([[1, ""], [1, ""], [1, ""], [2, "a"], [2, "a"], [2, ""]]);
    const both = first().take(moved, ["b"]).paint();
    expect([both.at(), both.run(13 + 48).at(), both.run(12).at()]).toEqual([[5, "b"], [1, ""], [2, "a"]]);
    const next = first().take({ rows: { a: 1, b: 5 }, count: 8 }, ["b"]).paint();
    expect([next.at(), next.run(13 + 36).at()]).toEqual([[5, "b"], [1, "a"]]);
    const dark = { rows: { a: 1 }, count: 8, dark: true }, covered = () => first().run(2).paint(dark), light = { rows: { a: 1 }, count: 8 };
    expect([covered().at(), covered().run(3).paint(light).run(6).at(), covered().run(12).paint(light).at()]).toEqual([[1, ""], [1, "a"], [2, ""]]);
    // 替わった先のページにその区域も在れば、残りの長さだけ
    const along = first().run(4).take({ rows: { a: 2, b: 2 }, count: 9 }, ["b"]).paint();
    expect([along.at(), along.run(2).at(), along.run(1).at()]).toEqual([[2, "a,b"], [2, "a,b"], [2, "b"]]);
    // 津波注意報より下になれば、もう明るくならない
    expect(first().take({ count: 8 }, [], ["a"]).paint().run(13 + 84).at()).toEqual([1, ""]);
    // 明るい間にやめた区域は待ちに残らない。新着でない行として戻っても明るくならず、次に足された時に 1 度だけ明るい
    const one = (rows: Sea["rows"]): Sea => ({ rows, count: 1 }), undone = tsunamiScreen(one({ b: 1 })).take(one({ a: 1, b: 1 }), ["a"]).paint().run(1).take(one({ b: 1 }), [], ["a"]).paint();
    expect([undone.at(), undone.waiting(), undone.run(1).paint(one({ a: 1, b: 1 })).at(), undone.run(8).take(one({ a: 1, b: 1 }), ["a"]).paint().at(), undone.run(6).at(), undone.run(1).at(), undone.run(30).at()]).toEqual([[1, ""], "", [1, ""], [1, "a"], [1, "a"], [1, ""], [1, ""]]);
    const gone = arrived().run(2).take({ count: 0 }, [], AREAS).paint();
    expect([gone.at(), gone.waiting()]).toEqual([[1, ""], ""]);
    // 明るい間にもう 1 度上がれば、そこから数える
    const single = tsunamiScreen({ rows: { a: 1 }, count: 1 }).take({ rows: { a: 1 }, count: 1 }, ["a"]).paint().run(6).take({ rows: { a: 1 }, count: 1 }, ["a"]).paint();
    expect([single.run(6).at(), single.run(1).at()]).toEqual([[1, "a"], [1, ""]]);
  });

  it("(f) 暗い間に届いた新着", () => {
    const dark = (rows: Sea["rows"]): Sea => ({ rows, count: 8, dark: true }), light = (rows: Sea["rows"]): Sea => ({ rows, count: 8 }), start = () => tsunamiScreen(dark({}), 5);
    // 津波注意報 → 大津波警報 → 津波警報（2 つ目は新着でなく、やめもしない）
    const fell = start().take(dark({ a: 1 }), ["a"]).paint().take(dark({ a: 2 })).paint();
    expect([fell.at(), fell.paint(light({ a: 2 })).at()]).toEqual([[5, ""], [2, "a"]]);
    expect(start().take(dark({ a: 1 }), ["a"]).paint().take(dark({ a: 1, b: 7 }), ["b"]).paint().paint(light({ a: 1, b: 7 })).at()).toEqual([1, "a"]);
    expect(start().take(dark({ a: 1 }), ["a"]).paint().take(dark({}), [], ["a"]).paint().paint(light({})).at()).toEqual([5, ""]);
  });
});

// P4-TSA-T03 受入条件（P4-TSA-AC06・AC07）
describe("P4-TSA-T03 明るい長さ・暗い間・左の列を止めた時・1 ページのカード", () => {
  it("順番で初めて出た時に明るくなり、7 回目の処理で終わって、次の周では明るくない", () => {
    const shown = arrived().run(13);
    expect([shown.run(6).at(), shown.run(1).at(), shown.run(5 + 12 * 7).at()]).toEqual([[2, "yamagata"], [2, ""], [2, ""]]);
    const two = arrived().run(4).take({ rows: { ...NOTO_AREAS, b: 1 }, count: 8 }, ["b"]).paint();
    expect([two.at(), two.run(2).at(), two.run(1).at(), two.run(3).at(), two.run(1).at()]).toEqual([[1, "ishikawa,b"], [1, "ishikawa,b"], [1, "b"], [1, "b"], [1, ""]]);
    const dark = { rows: { a: 5 }, count: 8, dark: true };
    const covered = tsunamiScreen(dark, 5).take(dark, ["a"]).paint();
    expect([covered.at(), covered.run(3).at(), covered.paint({ ...dark, dark: false }).at()]).toEqual([[5, ""], [5, ""], [5, "a"]]);
    const stopped = tsunamiScreen({ count: 7 }, 5, { page: 2, seconds: 0, stopped: 4 }).take({ rows: { a: 2 }, count: 7 }, ["a"]).paint();
    expect([stopped.at(), stopped.left(), stopped.run(13).at(), stopped.left()]).toEqual([[2, "a"], [3, true], [3, ""], [3, true]]);
    expect(tsunamiScreen({ count: 1 }).take({ rows: { a: 1 }, count: 1 }, ["a"]).paint().at()).toEqual([1, "a"]);
  });
});

// P4-WNA-T03・T04 の手製の画面。rows は右の列の、行の在る組と、そのページ（1 から）。無い組は据え置く。quakes は左の列の新着の行、areas は津波の区域（どちらもページは 1 から）。cancels は 1 ページ目だけに出る取消
type Right = Readonly<{ cancels?: readonly string[]; rows?: Readonly<Record<string, number>>; count?: number; hidden?: boolean; quakes?: Readonly<Record<string, number>>; areas?: Readonly<Record<string, number>> }>;
function rightScreen(start: Right = {}, page = 1, seconds = 3) {
  let sheet = start, frame: ShellFrame | null = null, pages: PageState = { ...NONE, left: { page: 2, seconds: 3, stopped: null }, right: (start.count ?? 7) < 2 ? null : { page: page - 1, seconds, stopped: null }, tsunami: start.areas == null ? null : { id: "tsunami:normal", page: 4, seconds: 3, level: 6 } };
  const compose = (): ShellFrame & ShellArranged => {
    const { cancels = [], rows = {}, count = 7, hidden = false, quakes = {}, areas } = sheet, base = frameOf(IDLE, { top: [], middle: [], cover: [] });
    const box = { layer: "middle", rect: { x: 0, y: 0, w: 1, h: 1 }, dimmed: false, shifted: false, openable: false, under: [], token: null, rows: [], mark: null } as const;
    const mark = (column: ShellColumn, pagesOf: number, at: "head" | "last") => (pagesOf < 2 ? null : { text: "", page: Math.min(pages[column]?.page ?? 0, pagesOf - 1), pages: pagesOf, at, stopped: at === "last" && pages[column]?.stopped != null ? "停止中" : null, resume: null });
    return { ...base, lowered: { ids: cancels, once: cancels.length > 0 }, rightHidden: hidden, pageCount: { left: 5, right: count }, rowPages: Object.fromEntries(Object.entries({ "old-0": 1, ...quakes, ...areas, ...rows }).map(([id, at]) => [id, at - 1])), innerPageCount: areas == null ? {} : { "tsunami:normal": 7 },
      resumeLeft: pages.left?.stopped != null ? { text: "", x: 0, y: 0 } : null, cards: [...(areas == null ? [] : [{ ...box, id: "tsunami:normal", column: "left" } as const]), { ...box, id: "quake", column: "left", rows: ["old-0", ...Object.keys(quakes)].map((id) => ({ id, height: 1, token: null, texts: [], continuation: [] })), mark: mark("left", 5, "head") }, { ...box, id: "warning", column: "right", mark: mark("right", count, "last") }] };
  };
  const draw = (first: readonly ShellColumn[]) => { pages = settlePages(pages, frame, compose(), first); frame = compose(); };
  const self = {
    paint: (next: Right = sheet) => { sheet = next; draw([]); return self; },
    take: (next: Right, fresh: readonly string[] = [], gone: readonly string[] = [], key: "news" | "tsunamiNews" | "warningNews" = "warningNews") => { sheet = next; pages = arrivePages(pages, { fresh, gone }, key); return self; },
    // 描画より先に動いた 1 秒の処理
    tick: () => { if (frame != null) pages = nextPages(pages, frame, new Map()); return self; },
    // 1 秒の処理と、その後の描画
    run: (times: number) => { for (let i = 0; i < times; i++) { const last = pages; if (frame != null) pages = nextPages(pages, frame, new Map()); draw(returned(last, pages)); } return self; },
    press: (kind: "next" | "resume" | "arrived", column: ShellColumn = "right") => { const press: PagePress = { kind, column }; if (frame != null) pages = pressPages(pages, frame, new Map(), press); draw(jumps(press)); return self; },
    // 「ページ 明るい組」に、「新着あり」なら +、止まっていれば 停
    at: () => `${Math.min(pages.right?.page ?? 0, (sheet.count ?? 7) - 1) + 1} ${(pages.warningNews?.lit ?? []).map(({ id }) => id).join()}${frame != null && unseenWarnings(pages, frame) ? "+" : ""}${pages.right?.stopped != null ? "停" : ""}`,
    left: () => JSON.stringify([pages.left, pages.news]), right: () => JSON.stringify([pages.right, pages.warningNews]), state: () => pages,
  };
  draw([]);
  return self;
}
// 1 回ずつ進めて、字が替わった回とその字
function changes(shown: ReturnType<typeof rightScreen>, times: number): string[] {
  const out = [`0: ${shown.at()}`];
  for (let i = 1, last = shown.at(); i <= times; i++) { const now = shown.run(1).at(); if (now !== last) out.push(`${i}: ${now}`); last = now; }
  return out;
}

// P4-WNA-T03 受入条件（P4-WNA-AC03・AC04・AC06）
describe("P4-WNA-T03 右の列は、新着の警報のページへすぐ替わり、止めた列は押すまで替わらない", () => {
  const two: Right = { rows: { a: 3, b: 5 } };
  it("止まっていない列の行き先と、その後の番号", () => {
    expect(changes(rightScreen({}, 6).take(two, ["a", "b"]).paint(), 73)).toEqual(["0: 3 a+", "7: 3 +", "13: 4 +", "25: 5 b", "32: 5 ", "37: 6 ", "49: 7 ", "61: 1 ", "73: 2 "]);
    // 今のページの新着は、秒だけが戻る
    expect(changes(rightScreen({}, 3, 9).take({ rows: { a: 3 } }, ["a"]).paint(), 13)).toEqual(["0: 3 a", "7: 3 ", "13: 4 "]);
    // 3 秒で次の新着に替わった行は、次に出た時に初めから明るい（AC05 (5) と同じ形）
    const pushed = rightScreen({}, 6).take({ rows: { a: 3 } }, ["a"]).paint().run(3).take({ rows: { a: 3, c: 6 } }, ["c"]).paint();
    expect(changes(pushed, 56)).toEqual(["0: 6 c+", "7: 6 +", "13: 7 +", "25: 1 +", "37: 2 +", "49: 3 a", "56: 3 "]);
    // 明るい組がもう 1 度新着になれば、そこで初めから数える。やめた組は、明るい行からも外れる
    expect(changes(rightScreen({}, 6).take({ rows: { a: 3 } }, ["a"]).paint().run(5).take({ rows: { a: 3 } }, ["a"]).paint(), 13)).toEqual(["0: 3 a", "7: 3 ", "13: 4 "]);
    expect(rightScreen({}, 6).take(two, ["a", "b"]).paint().take({}, [], ["a", "b"]).paint().at()).toBe("3 ");
    expect(changes(rightScreen({ count: 1 }).take({ rows: { a: 1 }, count: 1 }, ["a"]).paint(), 7)).toEqual(["0: 1 a", "7: 1 "]);
    // 途切れない新着の間は 3 ページ目が出ず、途切れると出る（AC09 (1)）
    const three: Right = { count: 3, rows: { x: 1, y: 3 } }, busy = rightScreen({ count: 3 }).take(three, ["x", "y"]).paint(), seen: string[] = [];
    for (let i = 0; i < 6; i++) { for (let t = 0; t < 20; t++) seen.push(busy.run(1).at()[0]); busy.take(three, ["x"]).paint(); }
    expect([[...new Set(seen)], changes(busy, 25)]).toEqual([["1", "2"], ["0: 1 x+", "7: 1 +", "13: 2 +", "25: 3 y"]]);
  });

  it("止めた列の「新着あり」・「再開」・自動の戻り・「3/12」", () => {
    const stopped = (rows: Readonly<Record<string, number>>, count = 12) => rightScreen({ count }, 2).press("next").take({ count, rows }, Object.keys(rows)).paint();
    // AC06 (8)。押して外れた行は順番待ちへ戻らず、そこから 10 分
    const scene = stopped({ shiga: 12, toyama: 9 });
    expect([scene.at(), scene.press("arrived").at(), scene.run(2).press("arrived").at(), scene.run(7).at(), scene.run(593).at(), scene.run(1).at()]).toEqual(["3 +停", "9 toyama+停", "12 shiga停", "12 停", "12 停", "12 "]);
    const each = stopped({ a: 4, b: 6, c: 8 });
    expect([each.press("arrived").at(), each.run(2).press("arrived").at(), each.run(2).press("arrived").at()]).toEqual(["4 a+停", "6 b+停", "8 c停"]);
    expect(changes(stopped({ a: 4, b: 2 }).press("resume"), 25)).toEqual(["0: 2 b+", "7: 2 +", "13: 3 +", "25: 4 a"]);
    const returns = stopped({ a: 4, b: 2 });
    expect([returns.run(600).at(), returns.run(1).at()]).toEqual(["3 +停", "2 b+"]);
    expect(changes(stopped({}).press("resume"), 13)).toEqual(["0: 3 ", "13: 4 "]);
    expect([stopped({ a: 4 }).press("next").at(), stopped({ a: 3, b: 5 }).at()]).toEqual(["4 a停", "3 a+停"]);
    // 止めていない列で押しても止まらない
    expect(changes(rightScreen({}, 6).take(two, ["a", "b"]).paint().run(2).press("arrived"), 13)).toEqual(["0: 5 b", "7: 5 ", "13: 6 "]);
  });

  it("押した事と自動の戻りは、その列だけに効く", () => {
    const both: Right = { rows: { a: 4 }, quakes: { q: 1 } };
    const fill = (shown: ReturnType<typeof rightScreen>) => shown.take(both, ["q"], [], "news").take(both, ["a"]).paint();
    // 右を押した時の左と、左を押した時の右
    for (const held of [[], ["left"], ["right"], ["left", "right"]] as const) for (const column of ["left", "right"] as const) for (const kind of ["arrived", "resume", "next"] as const) {
      const start = rightScreen({}, 2);
      for (const side of held) start.press("next", side);
      fill(start);
      const other = column === "right" ? "left" : "right", before = start[other](), was = start.state()[column]?.stopped != null;
      start.press(kind, column);
      expect([held, column, kind, start[other](), start.state()[column]?.stopped != null]).toEqual([held, column, kind, before, kind === "next" || (kind === "arrived" && was)]);
    }
    const auto = fill(rightScreen({}, 2).press("next").run(5).press("next", "left")).run(595), leftBefore = auto.state().left;
    expect([auto.run(1).at(), auto.state().left]).toEqual(["4 a", { ...leftBefore, stopped: 595 }]);
    // 同じ値の、地震・津波・警報の新着
    const all: Right = { rows: { a: 4 }, quakes: { q: 1 }, areas: { s: 2 } }, three = rightScreen({ areas: {} }, 2).take(all, ["q"], [], "news").take(all, ["s"], [], "tsunamiNews").take(all, ["a"]).paint();
    expect([three.at(), three.state().left?.page, three.state().news?.lit.length, three.state().tsunami?.page, three.state().tsunamiNews?.lit.length]).toEqual(["4 a", 0, 1, 1, 1]);
  });
});

// P4-WNA-T04 受入条件（P4-WNA-AC03・AC07）
describe("P4-WNA-T04 右の列が見えていない間と、据え置く組", () => {
  const B: Right = { rows: { b: 2 } }, hide = (sheet: Right): Right => ({ ...sheet, hidden: true });
  it("見えていない間は番号・12 秒・明るさが止まり、見えた時に新着のページへ替わる", () => {
    const shown = rightScreen({}, 4).paint(hide({})).take(hide(B), ["b"]).paint();
    expect([shown.at(), shown.run(30).at(), shown.paint(B).at()]).toEqual(["4 ", "4 ", "2 b"]);
    // 左の列は、右が見えていない間も同じに進む
    expect(rightScreen({}, 4).paint(hide({})).run(30).left()).toBe(rightScreen({}, 4).run(30).left());
    // 何通に分かれても 1 つの値と見る
    const many = rightScreen({}, 4).paint(hide({})).take(hide({ rows: { a: 5 } }), ["a"]).paint().run(1).take(hide({ rows: { a: 5, b: 2 } }), ["b"]).paint();
    expect([many.paint({ rows: { a: 5, b: 2 } }).at(), many.run(37).at()]).toEqual(["2 b+", "5 a"]);
    // 覆いの間にやめた組は替わらない
    expect(rightScreen({}, 4).paint(hide({})).take(hide(B), ["b"]).paint().take({}, [], ["b"]).paint().at()).toBe("4 ");
    // AC07 (6)
    const six = rightScreen({}, 4).take(B, ["b"]).paint().run(2).paint(hide(B)).run(123).paint(B);
    expect(changes(six, 11)).toEqual(["0: 2 b", "5: 2 ", "11: 3 "]);
    // AC07 (7)。14 秒ごとに 2 秒だけ見える
    const three: Right = { count: 3, rows: { x: 1, y: 3 } }, seven = rightScreen({ count: 3 }, 2).take(three, ["x", "y"]).paint(), turns: string[] = [];
    for (let t = 1, last = "1"; t <= 169; t++) { if (t % 14 === 3) seven.paint(hide(three)); if (t % 14 === 1) seven.paint(three); const now = seven.run(1).at(); if (now[0] !== last) turns.push(`${t}: ${now}`); last = now[0]; }
    expect(turns).toEqual(["85: 2 +", "169: 3 y"]);
    // AC09 (6)
    const nine = rightScreen({}, 4).take(B, ["b"]).paint().run(2).paint(hide(B)).run(58).take(hide({ rows: { b: 2, c: 6 } }), ["c"]).paint().run(65).paint({ rows: { b: 2, c: 6 } });
    expect(changes(nine, 37)).toEqual(["0: 6 c+", "7: 6 +", "13: 7 +", "25: 1 +", "37: 2 b"]);
    // 止めた列の明るい途中と、600 回目。その間の「3/12」は次の番号で止まる
    const held = rightScreen({}, 1).press("next").take(B, ["b"]).paint().run(2).paint(hide(B)).run(5);
    expect([held.at(), held.paint(B).at(), held.paint(hide(B)).run(593).at(), held.run(1).at(), held.press("next").at(), held.press("resume").at()]).toEqual(["2 b停", "2 b停", "2 b停", "2 b", "3 停", "3 "]);
    expect(held.paint(B).at()).toBe("3 ");
    // 1 ページに縮めば、番号も止まっている事も忘れる
    for (const start of [rightScreen({}, 4), rightScreen({}, 3).press("next")]) expect([start.paint({ count: 1, hidden: true }).run(1).state().right, start.paint({}).at()]).toEqual([null, "1 "]);
    // 越えた番号は、見えていない間は直さない
    expect(rightScreen({}, 6).paint({ count: 3, hidden: true }).run(3).paint({}).at()).toBe("6 ");
  });

  it("据え置く組は、候補か順番待ちか・明るさの残りが変わらない", () => {
    const rows = { b: 2 };
    // 明るい途中で速報、無くなる時だけ行が無い → 戻ると残りだけ明るい
    const lit = rightScreen({}, 4).take({ rows }, ["b"]).paint().run(2).paint({ hidden: true }).run(9).paint({}).run(3);
    expect([lit.at(), changes(lit.paint({ rows }), 8)]).toEqual(["2 b", ["0: 2 b", "5: 2 ", "8: 3 "]]);
    // その間に時間でページが替われば、戻った描画で順番待ち
    const gone = rightScreen({}, 4).take({ rows }, ["b"]).paint().run(2).paint({}).run(11);
    expect([gone.at(), gone.paint({ rows }).at()]).toEqual(["3 b", "3 +"]);
    // 止めた列の「新着あり」は出たままで、押しても番号は同じ。戻って解除なら消える
    const held = rightScreen({}, 3).press("next").take({ rows }, ["b"]).paint().paint({});
    expect([held.at(), held.press("arrived").at(), held.take({}, [], ["b"]).paint().at()]).toEqual(["4 +停", "4 +停", "4 停"]);
    // 押した後に据え置きから戻った行は、ほかのページなら順番待ちへ戻らない
    expect(rightScreen({}, 4).take({ rows }, ["b"]).paint().paint({}).press("next").paint({ rows }).at()).toBe("3 停");
    // 「再開」を押しても番号が替わらなければ、後で時間か新着で替わった時に順番待ちへ戻る（据え置きの間・見えない間）
    expect(rightScreen({}, 4).press("next").take({ rows: { b: 5 } }, ["b"]).paint().paint({}).press("resume").run(13).paint({ rows: { b: 5 } }).at()).toBe("6 +");
    expect(rightScreen({}, 4).press("next").take({ rows: { b: 5 } }, ["b"]).paint().paint({ rows: { b: 5 }, hidden: true }).press("resume").take({ rows: { b: 5, c: 6 } }, ["c"]).paint().at()).toBe("6 c+");
    // 番号を押して離れた行は、その後に「再開」を押しても順番待ちへ戻らない
    expect(rightScreen({}, 4).take({ rows }, ["b"]).paint().paint({}).press("next").press("resume").paint({ rows }).at()).toBe("3 ");
    // 10 分で自動に戻って替わっても、据え置く間の行は残り、戻ったら順番待ち
    const auto = rightScreen({}, 1).press("next").run(598).take({ rows: { b: 2, c: 1 } }, ["b", "c"]).paint().paint({ rows: { c: 1 } }).run(3);
    expect([auto.at(), auto.paint({ rows: { b: 2, c: 1 } }).at()]).toEqual(["1 b,c", "1 c+"]);
    // 据え置く組が在っても、ほかの組の新着は替わって明るい
    expect(rightScreen({}, 4).take({ rows: { c: 6 } }, ["b", "c"]).paint().at()).toBe("6 c+");
  });

  // ---- 製品の画面。値を受けるたびに main.ts と同じ順（受ける → 組 → 層 → 仮の画面 → 決める → 描く）に通す ----
  const OSHIMA = "1336100", SLIDE = `warn:${OSHIMA}:9`;
  // weather は大島町の種別の番号、eew は緊急地震速報の枚数（後ろの drill 枚は訓練。left は 3 枚目を左の列に置く）と取消か、special は大雨特別警報の都道府県の数。47 都道府県の暴風警報で、いつも 2 ページ以上になる
  type Scene = Readonly<{ weather?: string; land?: string | "summary"; eew?: number; drill?: number; cancel?: boolean; left?: boolean; warning?: boolean; special?: number; wide?: boolean; storm?: "summary" | "broken"; rivers?: Readonly<Record<string, number>> | "summary" }>; // storm は気象の要約か読めない値、rivers は川の番号と段（どの川も 20 の市町村。「訓」で始まる番号は訓練）。 wide は、震源の名前が 2 行の取消と、大雨・高潮・土砂災害の特別警報（取消を 1 ページ目だけにしないと小さいカードが入らない）
  async function product(opening: Scene = {}) { // opening の警報は、新着に数えない
    const [base] = await receive("77_01_26_240613_VXSE45"), { eew, weatherCurrent, landslide, flood } = base.current, [model] = eew.wire.cards, blank = { time: "2026-09-21T12:00:00+09:00", op: "normal" };
    const valueOf = ({ weather = "", land = "", eew: count = 0, drill = 0, cancel = false, left = false, warning = false, special = 0, wide = false, storm, rivers = {} }: Scene): DisplayWireSnapshot => {
      const areas = Array.from({ length: 47 }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => ({ ...blank, k: "weatherCurrent.area", facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", rows: [[`${pref}99900`, null, Number(pref) <= special ? (wide ? "33 38 39" : "33") : "05"], ...(pref === "13" && weather !== "" ? [[OSHIMA, null, weather]] : [])] }] }));
      const offices = land === "" || land === "summary" ? [] : [{ ...blank, time: "2026-09-21T12:10:00+09:00", k: "landslide.office", facts: [], lists: [{ role: "kinds", sys: "municipality", label: null, facts: [["code", land]], rows: [[OSHIMA, null]] }] }];
      const cards = Array.from({ length: count }, (_, row) => ({ ...model, ...(wide ? { hypo: { text: "アリューシャン列島ラット諸島付近", cut: false } } : {}), eventId: `e${row}`, operation: row < count - drill ? model.operation : "training" as const, warning, slot: left && row === 2 ? { column: "left", row: 0 } : { column: "right", row }, cancel: cancel ? { at: null, text: null, form: count === 1 ? "one" : "small" } : null }));
      const summary = { delivery: "summary", items: [{ operation: "normal", highestSeverity: "danger", updatedAt: 0, unknownCode: {} }] };
      const streams = rivers === "summary" ? [] : Object.entries(rivers).map(([id, level]) => ({ ...blank, ...(id.startsWith("訓") ? { op: "training" } : {}), id, k: "flood.event", title: null, facts: [["areaName", `${id}川`]], special: { kind: "floodSeries" }, lists: [{ role: "kinds", label: null, cols: [], facts: [["level", level]], rows: [], omitted: 0 }, { role: "inundation", cols: ["prefecture", "city"], facts: [], rows: Array.from({ length: 20 }, (_, i) => ["1", null, "東京都", `第${i}番町`]), omitted: 0 }] }));
      return { ...base, current: { ...base.current, flood: rivers === "summary" ? { ...flood, ...summary } : { ...flood, delivery: "full", wire: { items: streams } }, eew: { ...eew, wire: { ...eew.wire, cards } }, weatherCurrent: storm === "summary" ? { ...weatherCurrent, ...summary } : storm === "broken" ? { ...weatherCurrent, delivery: "full", wire: { items: "字" } } : { ...weatherCurrent, delivery: "full", nationalReportMs: { normal: Date.parse(blank.time) }, wire: { items: areas } },
        landslide: land === "summary" ? { ...landslide, delivery: "summary", items: [{ operation: "normal", highestSeverity: "danger", updatedAt: 0 }] } : { ...landslide, delivery: "full", wire: { items: offices } } } } as unknown as DisplayWireSnapshot;
    };
    let pages = NONE, seen: Parameters<typeof warningArrivals>[0] = null, seenRivers: Parameters<typeof riverArrivals>[0] = null, snapshot = valueOf({}), shell = IDLE, panel = false, frame: ShellFrame | null = null;
    const input = () => ({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: 0, page: { left: pages.left?.page ?? 0, right: pages.right?.page ?? 0 }, stopped: { left: pages.left?.stopped != null, right: pages.right?.stopped != null }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null, panel,
      lit: (pages.warningNews?.lit ?? []).map(({ id }) => id) });
    const draw = (first: readonly ShellColumn[] = []): ShellFrame => { const trial = arrangeFrame(input()); pages = settlePages(pages, frame, trial, first); frame = screenFrame({ ...input(), arrivedRight: unseenWarnings(pages, trial) }); return frame; };
    const drawn = (): ShellFrame => frame ?? draw(); // 読むのは、最後に描いた結果。読む時に描き直すと、1 回目の描画の誤りが直ってから見える
    const markOf = () => drawn().cards.find((card) => card.column === "right" && card.mark != null)?.mark;
    const self = {
      take: (scene: Scene) => { snapshot = valueOf(scene); shell = receiveShell(input()); const found = warningArrivals(seen, snapshot); seen = found.seen; pages = arrivePages(pages, found, "warningNews"); const flooded = riverArrivals(seenRivers, snapshot); seenRivers = flooded.seen; pages = arrivePages(pages, flooded, "warningNews"); draw(); return self; },
      run: (times: number) => { for (let i = 0; i < times; i++) { const last = pages; pages = nextPages(pages, draw(), eewLevels(snapshot)); draw(returned(last, pages)); } return self; },
      press: (kind: "next" | "resume" | "arrived") => { const press: PagePress = { kind, column: "right" }; pages = pressPages(pages, draw(), new Map(), press); draw(jumps(press)); return self; },
      // 右の列を押して手前へ上げる
      raise: () => { const last = drawn(), card = last.cards.find((item) => item.column === "right" && item.layer === "middle" && item.dimmed); if (card == null) throw new Error("no dimmed card"); shell = reduceShell(shell, { kind: "press", frame: last, x: card.rect.x + 2, y: card.rect.y + card.rect.h - 2 }); draw(); return self; },
      panel: (open: boolean) => { panel = open; draw(); return self; },
      at: () => { const mark = markOf(), last = drawn(); return [last.rightHidden === true, (mark?.page ?? 0) + 1, last.cards.some((card) => card.rows.some((row) => row.token === "warn-row-lit")), mark?.arrived != null]; },
      page: (id: string) => (drawn().rowPages[id] ?? -1) + 1, state: () => pages, shell: () => shell, frame: drawn,
    };
    return self.take(opening);
  }

  it("製品の画面で、見えていない間を決める 4 つと、上げた列", async () => {
    const plain = await product(), on = (await product()).take({ weather: "33" }), page = on.page(`warn:${OSHIMA}:3`);
    expect([plain.at(), on.at()]).toEqual([[false, 1, false, false], [false, page, true, false]]);
    // 速報・下のカードが 1 枚だけ暗い速報・取消 3 枚・設定の枠。新着が無くても、右だけが止まる
    const covers: readonly (readonly [string, (shown: Awaited<ReturnType<typeof product>>) => unknown])[] = [["速報 1 枚", (shown) => shown.take({ eew: 1 })], ["速報 2 枚", (shown) => shown.take({ eew: 2 })], ["取消 3 枚", (shown) => shown.take({ eew: 3, cancel: true })], ["設定の枠", (shown) => shown.panel(true)]];
    for (const [name, cover] of covers) { const shown = (await product()).run(5), before = shown.state().right; cover(shown); expect([name, shown.at(), shown.run(30).state().right]).toEqual([name, [true, 1, false, false], before]); }
    // 3 枚目の速報が左の列に在ると、番号の在る下のカードは暗くないまま止まる
    const lower = (await product()).take({ special: 4, eew: 3, left: true }), dims = lower.frame().cards.filter((card) => card.column === "right" && !card.id.startsWith("eew")).map((card) => [card.mark != null, card.dimmed]);
    expect([dims, lower.at()[0]]).toEqual([[[false, true], [false, true], [true, false]], true]);
    // 取消 3 枚の間の新着は待ち、2 枚に減って列へ下りると出る
    const cancels = (await product()).run(13).take({ eew: 3, cancel: true }).take({ eew: 3, cancel: true, weather: "33" });
    expect([cancels.at(), cancels.take({ eew: 2, cancel: true, weather: "33" }).at().slice(0, 3)]).toEqual([[true, 2, false, false], [false, cancels.page(`warn:${OSHIMA}:3`), true]]);
    // 枠の間の「3/12」は次の番号で止まる
    expect([plain.panel(true).press("next").state().right, plain.panel(false).at()]).toEqual([{ page: 1, seconds: -1, stopped: -1 }, [false, 2, false, false]]);
    // 上げた列は見えている。「新着あり」を押しても手前のままで、同じ値で速報が警報に変わって下がれば待つ
    const raised = (await product()).take({ eew: 1 }).raise();
    expect([raised.at()[0], raised.shell().rightRaised]).toEqual([false, true]);
    raised.press("next").press("next").take({ eew: 1, weather: "33" });
    expect([raised.at(), raised.press("arrived").at(), raised.shell().rightRaised]).toEqual([[false, 3, false, true], [false, page, true, false], true]);
    const lowered = (await product()).run(13).take({ eew: 1 }).raise().take({ eew: 1, warning: true, weather: "33" });
    expect([lowered.shell().rightRaised, lowered.at()]).toEqual([false, [true, 2, false, false]]);
  });

  // P4-RYD-T04 受入条件（P4-RYD-AC02 (5)）
  it("P4-RYD-T04: 1 ページ目だけの取消が下りると、止めていない列だけが 1 ページ目へ替わる", async () => {
    const base: Scene = { special: 14, land: "summary", wide: true }, live: Scene = { ...base, eew: 2 }, ended: Scene = { ...live, cancel: true };
    const cancels = (shown: Awaited<ReturnType<typeof product>>) => shown.frame().cards.filter((card) => card.id.startsWith("eew:")).length;
    const start = async () => { const shown = (await product(base)).run(40); expect(shown.at()[1]).toBeGreaterThan(2); return shown; };
    const shown = (await start()).take(live).take(ended);
    expect([shown.at().slice(0, 2), cancels(shown), shown.state().right]).toEqual([[false, 1], 2, { page: 0, seconds: -1, stopped: null, toWait: true }]);
    // 待っている警報が無ければ、13 回目の処理で 2 ページ目へ進み、同じ取消の受け直し・1 枚が消えた時では戻らない
    expect([shown.run(12).at()[1], shown.run(1).at()[1], cancels(shown)]).toEqual([1, 2, 0]);
    expect([shown.take(ended).at()[1], shown.take({ ...ended, eew: 1 }).at()[1]]).toEqual([2, 2]);
    // 3 枚目の取消で手前へ戻り、2 枚に減ってもう 1 度下りた時は替わる
    const again = (await start()).take(live).take(ended).run(13);
    expect([again.at()[1], again.take({ ...ended, eew: 3 }).at()[0], again.take(ended).at()[1]]).toEqual([2, true, 1]);
    // settlePages の境界（仮の覆い）: 列が見えない間に下りた取消は、見えた時に替わる。製品では、速報か取消の在る間は設定の枠を開けない
    const behind = (await start()).take(live).panel(true).take(ended), held = behind.at()[1];
    expect([Number(held) > 2, behind.panel(false).at()[1]]).toEqual([true, 1]);
    // 止めた列は替わらず、押して再開しても、10 分で自動に戻っても、その取消では替わらない
    const stopped = (await start()).press("next"), page = stopped.at()[1];
    expect([stopped.take(live).take(ended).at()[1], cancels(stopped)]).toEqual([page, 0]);
    expect([stopped.press("resume").at()[1], stopped.state().right?.stopped]).toEqual([page, null]);
    const auto = (await start()).press("next").take(live).take(ended).run(599);
    expect([auto.state().right?.stopped == null, auto.run(2).state().right?.stopped, auto.at()[1]]).toEqual([false, null, page]);
    // 止めた列に、まだ出ていない新着も在れば、再開と自動の戻りで、その新着のページへ移る
    const late = async () => (await start()).press("next").take(live).take({ ...live, weather: "43" }).take({ ...ended, weather: "43" }), pressed = await late(), timed = (await late()).run(599), at = pressed.page(`warn:${OSHIMA}:3`);
    expect([at !== page, pressed.at(), timed.at()]).toEqual([true, [false, page, false, true], [false, page, false, true]]);
    expect([pressed.press("resume").at(), timed.run(2).at().slice(0, 2), cancels(pressed), cancels(timed)]).toEqual([[false, at, true, false], [false, at], 0, 0]);
    // 訓練の取消は、通常のカードの後ろに 1 回だけ出て、その後ろに訓練の川のページが続いても、列を 1 ページ目へ替えない（P4-RYD-D-DRILL-CANCEL）
    const drilled: Scene = { ...live, eew: 1, drill: 1, rivers: { 訓1: 3, 訓2: 3, 訓3: 3 } }, quiet = (await start()).take(drilled), from = quiet.at()[1];
    expect(quiet.take({ ...drilled, cancel: true }).at()[1]).toBe(from);
    const lap = Array.from({ length: quiet.frame().pageCount.right }, () => { const on = cancels(quiet); quiet.run(12); return on; });
    expect(lap.reduce((sum, on) => sum + on, 0)).toBe(1);
    // 取消が全部のページに出る時は替わらない
    const narrow = (await product({ special: 1 })).run(40), kept = narrow.at()[1];
    expect([narrow.take({ special: 1, eew: 2 }).take({ special: 1, eew: 2, cancel: true }).at()[1], cancels(narrow), Number(kept) > 1]).toEqual([kept, 2, true]);
    // 全部のページに出ていた取消が、要約が増えて 1 ページ目だけになった時は替わらない
    const grown = (await product({ ...base, land: "" })).take({ ...live, land: "" }).take({ ...ended, land: "" }).run(40), stay = grown.at()[1], all = cancels(grown);
    expect([Number(stay) > 1, all, grown.take(ended).at()[1], cancels(grown)]).toEqual([true, 2, stay, 0]);
    // 速報に隠れていた間の新着が在れば、そのページが先。取消は、受け直しでも割り込まず、1 ページ目の番で出る（作者の答え P4-RYD-D-NEWS-FIRST）
    const hit: Scene = { ...ended, weather: "43" }, news = (await start()).take(live).take({ ...live, weather: "43" }).take(hit), to = news.page(`warn:${OSHIMA}:3`), count = news.frame().pageCount.right;
    expect([to > 1, news.at(), cancels(news)]).toEqual([true, [false, to, true, false], 0]);
    expect(news.take(hit).run(12).take(hit).at()[1]).toBe(to);
    expect([news.run(1 + 12 * (count - to)).at()[1], cancels(news)]).toEqual([1, 2]);
    // 順番待ちの新着だけが残る時は、取消を 1 ページ分出した後、間のページを飛ばして、そのページへ進む（作者の答え P4-RYD-D-CANCEL-THEN-NEWS）
    const wait: Scene = { ...base, special: 15, weather: "43" }, over: Scene = { ...wait, eew: 2 }, down: Scene = { ...over, cancel: true };
    const queued = async () => { const on = (await product(base)).run(40).take(wait).run(7); expect([on.at()[3], on.at()[1] !== on.page(`warn:${OSHIMA}:3`)]).toEqual([true, true]); return on.take(over).take(down); };
    const queue = await queued(), next = queue.page(`warn:${OSHIMA}:3`);
    expect([next > 2, queue.at(), cancels(queue)]).toEqual([true, [false, 1, false, true], 2]);
    expect([queue.run(12).at()[1], queue.run(1).at(), cancels(queue)]).toEqual([1, [false, next, true, false], 0]);
    // 出している間にもう 1 度下りると秒だけを数え直し、待つ警報へは同じに進む
    const twice = (await queued()).run(10).take({ ...down, eew: 3 }).run(5).take(down);
    expect([twice.run(12).at()[1], twice.run(1).at()[1]]).toEqual([1, next]);
    // 明るい途中で取消に替わられた行も待つ。2 つのページに待つ時は、小さい番号へ進む
    const both = (await product(base)).run(40).take(wait).take(over).take(down), lower = both.page("warn:1599900:3");
    expect([lower > 2, lower < next, both.at()[1], both.run(13).at()[1]]).toEqual([true, true, 1, lower]);
    // 出している間に、待つ警報が解除されるか、手で送ると、ふつうの順
    const cleared = (await queued()).take({ ...down, weather: "" }).run(13), pushed = (await queued()).press("next").press("resume");
    expect([cleared.at()[1], pushed.state().right?.toWait]).toEqual([2, undefined]);
    // 土砂災害が要約になって、ページに行の無い新着は、取消を待たせない（P4-RYD-D-CANCEL-TURN）。「新着あり」は残る
    const frozen = (await start()).take(live).take({ ...live, land: "39" }).take(ended);
    expect([frozen.page(SLIDE), frozen.at(), cancels(frozen), frozen.run(13).at()[1]]).toEqual([0, [false, 1, false, true], 2, 2]);
  });

  // P4-RVA-T03 契約境界（P4-RVA-AC03 (1)(3)(4)）
  it("P4-RVA-T03: 川の新着も、気象の可否に依らず、同じ並びで替わる", async () => {
    const Z = JSON.stringify(["river", "z"]), A = { a: 4, b: 4, c: 4, d: 4 }, lit = (shown: Awaited<ReturnType<typeof product>>) => (shown.state().warningNews?.lit ?? []).map(({ id }) => id);
    // 気象が要約か読めない間に、後ろのページへ川が届く。どの場面も、受けた後の 1 回目の描画で見る。ページの番号は、入力の件数と行の高さから数えた物（1 つの川は見出しの下に 293.5px で、1 ページに 2〜3 つ）
    for (const [storm, page] of [["summary", 3], ["broken", 2]] as const) {
      const shown = (await product({ storm, rivers: A })).take({ storm, rivers: { ...A, z: 3 } });
      expect([storm, shown.at(), shown.page(Z), lit(shown).includes(Z)]).toEqual([storm, [false, page, true, false], page, true]);
    }
    // 洪水が要約の間に、気象の新着が届く
    const weather = (await product({ rivers: A })).take({ rivers: "summary" }).run(20).take({ rivers: "summary", weather: "33" });
    expect([weather.at(), lit(weather)]).toEqual([[false, 1, true, false], [`warn:${OSHIMA}:3`]]);
    // 同じ値に、川と気象の新着。小さい番号が先で、気象は 12 秒ごとの順番で出る
    const both = (await product({ special: 9, rivers: { a: 4, b: 4 } })).take({ special: 9, rivers: { a: 4, b: 4, z: 4 }, weather: "03" }), at = [Z, `warn:${OSHIMA}:3`].map((id) => both.page(id));
    expect([at, both.at(), lit(both).includes(Z)]).toEqual([[3, 5], [false, 3, true, true], true]);
    expect([both.run(24).at()[1], both.run(1).at(), lit(both)]).toEqual([4, [false, 5, true, false], [`warn:${OSHIMA}:3`]]);
    // 止めた列
    const held = (await product()).press("next").take({ rivers: { z: 5 } });
    expect([held.at(), held.press("arrived").at(), held.state().right?.stopped != null]).toEqual([[false, 2, false, true], [false, 1, true, false], true]);
    // 緊急地震速報の取消が下りた描画（P4-RYD-T04 と同じ場面）: 隠れていた間に届いた川・順番待ちの川だけ・行の無い川だけ
    const base: Scene = { special: 14, land: "summary", wide: true }, rivers = { z: 3 }, start = async () => (await product(base)).run(40), eews = (shown: Awaited<ReturnType<typeof product>>) => shown.frame().cards.filter((card) => card.id.startsWith("eew:")).length;
    const hidden = (await start()).take({ ...base, eew: 2 }).take({ ...base, eew: 2, rivers }).take({ ...base, eew: 2, cancel: true, rivers });
    expect([hidden.at().slice(0, 3), lit(hidden).includes(Z), eews(hidden)]).toEqual([[false, 7, true], true, 0]); // 特別警報は 1 ページに 3 都道府県で、取消の在る 1 ページ目には入らない。14 が 2〜6 ページ目、川は 7 ページ目
    const queue = (await start()).take({ ...base, special: 15, rivers }).run(7), now = queue.at();
    expect([Number(now[1]) > 1, now[3], queue.take({ ...base, special: 15, rivers, eew: 2 }).take({ ...base, special: 15, rivers, eew: 2, cancel: true }).at()[1], eews(queue), queue.run(13).at()[1] === queue.page(Z), lit(queue).includes(Z)]).toEqual([true, true, 1, 2, true, true]);
    const frozen = (await start()).take({ ...base, eew: 2 }).take({ ...base, eew: 2, rivers }).take({ ...base, eew: 2, rivers: "summary" }).take({ ...base, eew: 2, cancel: true, rivers: "summary" });
    expect([frozen.at(), eews(frozen)]).toEqual([[false, 1, false, true], 2]);
  });

  // P4-RYD-T04 の続き（手製の画面）。実不具合: 印が新着の後まで残り、送りの後に消えた行の番号へ飛んだ
  it("P4-RYD-T04: 取消の後の行き先は描く画面から決め、印は 1 回で消える", () => {
    const rows = { b: 4, d: 6 }, queued = () => rightScreen().take({ rows: { ...rows, a: 2 } }, ["a", "b", "d"]).paint().run(7).paint({ rows, cancels: ["x"] });
    // 1 つ目の次はふつうの番号（5）。6 へは飛ばない
    expect(changes(queued(), 38)).toEqual(["0: 1 +", "13: 4 b+", "20: 4 +", "26: 5 +", "38: 6 d"]);
    // 出している間の新着。1 ページ目なら次は 2、ほかのページへ替わっても次の番号
    const fresh = (page: number) => changes(queued().run(2).take({ rows: { ...rows, e: page }, cancels: ["x"] }, ["e"]).paint(), 13);
    expect([fresh(1), fresh(2)]).toEqual([["0: 1 e+", "7: 1 +", "13: 2 +"], ["0: 2 e+", "7: 2 +", "13: 3 +"]]);
    // 送った後、描く前に、待っていた行が解除・要約になれば 2 ページ目
    const late = () => queued().run(12).tick();
    expect([late().take({ cancels: ["x"] }, [], ["b", "d"]).paint().at(), late().take({ cancels: ["x"] }).paint().at(), late().paint().at()]).toEqual(["2 ", "2 +", "4 b+"]);
  });

  it("製品の画面で、土砂災害だけが読めない間の大島町", async () => {
    // AC03 (5): 速報が無くなるのと同時に要約になる
    const scene = (await product()).take({ weather: "49" }).run(20).take({ weather: "49", land: "39", eew: 1 }).take({ weather: "49", land: "summary" }), before = scene.at();
    expect([before[0], before[2], before[3], scene.page(SLIDE)]).toEqual([false, false, true, 0]);
    const back = scene.take({ weather: "49", land: "39" });
    expect(back.at()).toEqual([false, back.page(SLIDE), true, false]);
    // AC03 (6): 速報の間に上がって下がった組と、解除された組
    const fell = (await product()).run(20).take({ eew: 1 }).take({ eew: 1, land: "39" }).take({ eew: 1, land: "49" }).take({ land: "49" });
    expect(fell.at()).toEqual([false, fell.page(SLIDE), true, false]);
    for (const land of ["", "09", "29"]) { const shown = (await product()).run(20).take({ eew: 1 }).take({ eew: 1, land: "39" }).take({ eew: 1, land }).take({ land }); expect([land, shown.at()[2]]).toEqual([land, land === "09"]); }
    // 土砂災害だけが要約の間も、気象の新着は替わって明るい
    const weather = (await product()).run(20).take({ weather: "49", land: "summary" }).take({ weather: "33 49", land: "summary" });
    expect(weather.at()).toEqual([false, weather.page(`warn:${OSHIMA}:3`), true, false]);
  });
});
