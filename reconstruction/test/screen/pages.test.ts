import { describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellColumn, ShellDrawCard, ShellFrame, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayLevel, DisplayWireSnapshot, TsunamiForecastRow, TsunamiObservationWire } from "../../contracts/p4-display-wire.types";
import { acceptSnapshot } from "../../src/display/screen/client";
import { tsunamiArrivals } from "../../src/display/screen/arrivals";
import { eewLevels } from "../../src/display/screen/eew-cards";
import { screenFrame } from "../../src/display/screen/frame";
import { arrivePages, firstTsunami, jumps, nextPages, onStations, pressPages, returned, settlePages, stationsMoved, unseen, type PagePress, type PageState } from "../../src/display/screen/pages";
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
    const sea = ({ k, h = "３ｍ", count = 34, seen }: Sea): DisplayWireSnapshot => {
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
      ["区域が増えた", warning, sea({ k: "warning", count: 40 })], ["2 通目の観測", sea({ k: "warning", seen: "0.5" }), sea({ k: "warning", seen: "1.2" })]];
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
    paint: (next: Sheet = sheet, first = false) => { sheet = next; pages = settlePages(pages, frame, compose(), first); frame = compose(); return self; },
    // 受けるだけ（描かない）。next は受けた値の画面
    receive: (fresh: readonly string[], gone: readonly string[] = [], next: Sheet = sheet) => { sheet = next; pages = arrivePages(pages, { fresh, gone }); return self; },
    // 1 秒の処理だけと、処理のたびに描く形。自動に戻る処理は、その中で描く
    turn: (back = false) => { const last = pages; if (frame != null) pages = nextPages(pages, frame, new Map(), back); return returned(last, pages) ? self.paint(sheet, true) : self; },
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
    paint: (next: Sea = sheet) => { sheet = next; pages = settlePages(pages, frame, compose(), false, back, levels(sheet).get("tsunami:normal")); frame = compose(); drawn = sheet; return self; },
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
