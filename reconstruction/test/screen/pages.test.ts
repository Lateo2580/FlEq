import { describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellFrame, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayLevel, DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { acceptSnapshot } from "../../src/display/screen/client";
import { eewLevels } from "../../src/display/screen/eew-cards";
import { screenFrame } from "../../src/display/screen/frame";
import { nextPages, type PageState } from "../../src/display/screen/pages";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { eewStep, emptyEew, fixture, wire } from "../display-wire/display-wire-fixture";
import { frameOf } from "./screen-fixture";

const NONE: PageState = { left: null, right: null, eew: null };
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
  page: { left: 0, right: 0 }, innerPage: pages.eew == null ? {} : { [pages.eew.id]: pages.eew.page }, shell: IDLE, silent: false, map: null, tsunamiLines: null });
function ticks(snapshot: DisplayWireSnapshot, pages: PageState, count: number): PageState {
  for (let i = 0; i < count; i++) pages = nextPages(pages, draw(snapshot, pages), eewLevels(snapshot));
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
