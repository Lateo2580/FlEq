import { describe, expect, it, vi } from "vitest";

import type { ShellCard, ShellCardEntry, ShellColumn, ShellColumnPages, ShellFrameInput } from "../../contracts/p4-display-shell.types";
import { screenFrame } from "../../src/display/screen/frame";
import { paginateColumn } from "../../src/display/screen/layout";
import { card, form, rect, row, rows, textOf } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", () => ({ get CARD_SOURCES() { return registry.list; } }));

// 全部の組に共通の性質（AC05 (7)）: 本文の行はちょうど 1 つのページに出る、各ページの高さの和は列の高さ以下、同じ入力から同じ結果。
function check(column: ShellColumn, cards: readonly ShellCard[]): ShellColumnPages {
  const result = paginateColumn(column, cards);
  const limit = column === "left" ? 903 : 1000;
  for (const page of result.pages) expect(page.cards.reduce((sum, slice, i) => sum + slice.rect.h + (i > 0 ? 17 : 0), 0)).toBeLessThanOrEqual(limit);
  for (const source of cards) {
    const shown = result.pages.flatMap((page) => page.cards.filter((slice) => slice.id === source.id));
    if (shown.length === 0) continue;
    const used = source.forms[shown[0].form];
    if (used.body.length === 0) continue;
    const bodyTexts = shown.flatMap((slice) => slice.rows.filter((r) => used.body.includes(r)).map((r) => textOf(r)));
    expect(bodyTexts).toEqual(used.body.map((r) => textOf(r)));
  }
  // 形の条件を満たして採られたカード（mayHide のカードは、満たすときだけ出る）は、返した割りで maxPages と minBodyRows を満たす
  for (const source of cards.filter((item) => item.mayHide)) {
    const shown = result.pages.flatMap((page) => page.cards.filter((slice) => slice.id === source.id));
    if (shown.length === 0) continue;
    const used = source.forms[shown[0].form];
    if (used.maxPages != null) expect(shown.length, `${source.id} maxPages`).toBeLessThanOrEqual(used.maxPages);
    for (const slice of shown.slice(0, -1)) expect(slice.rows.filter((r) => used.body.includes(r)).length, `${source.id} minBodyRows`).toBeGreaterThanOrEqual(used.minBodyRows);
  }
  expect(paginateColumn(column, cards)).toEqual(result);
  return result;
}
const counts = (result: ShellColumnPages, id: string) => result.pages.map((page) => page.cards.find((slice) => slice.id === id)?.rows.filter((r) => textOf(r)?.startsWith("r")).length ?? 0);
const mayHideQ = (...forms: ReturnType<typeof form>[]) => card("Q", "left", { place: 1, take: 1, mayHide: true, forms });

// T03 受入条件（P4-DS-AC05）: 表 §4.2 の P1〜P11。
describe("P4-DS-T03 paginateColumn P1〜P11", () => {
  it("P1・P2・P3: 1 ページは中身の高さ、2 ページは同じ組なので高さが揃い、continuation は次のページの頭に出る", () => {
    const p1 = check("left", [mayHideQ(form(90, rows(3)))]);
    expect(p1.pages).toHaveLength(1);
    expect(p1.pages[0].cards[0].rect).toEqual(rect(40, 40, 540, 390));
    expect(p1.pages[0].mark).toBeNull();

    const p2 = check("left", [mayHideQ(form(90, rows(10)))]);
    expect(counts(p2, "Q")).toEqual([8, 2]);
    expect(p2.pages.map((page) => page.cards[0].rect.h)).toEqual([890, 890]);
    expect(p2.pages.map((page) => page.mark?.pages)).toEqual([2, 2]);

    const body = rows(10);
    body[8] = row(100, "r9", [row(50, "cont")]);
    const p3 = check("left", [mayHideQ(form(90, body))]);
    expect(p3.pages[1].cards[0].rows.map((r) => r.height)).toEqual([90, 50, 100, 100]);
    expect(p3.pages.map((page) => page.cards[0].rect.h)).toEqual([890, 890]);
  });

  const a = (head: number) => card("A", "left", { place: 1, take: 0, forms: [form(head, [])] });
  const b = card("B", "left", { place: 2, take: 1, mayHide: true, forms: [
    form(90, rows(2), 1, 1), form(90, rows(2), null, 2), form(90, [row(50, "r1")], null, 1), form(90, [], 1, 0)] });

  it("P4・P5・P6: 残りの高さに入る最初の形を使い、どの形も入らない mayHide のカードは出さない", () => {
    const p4 = check("left", [a(700), b]);
    expect(p4.pages).toHaveLength(1);
    expect(p4.pages[0].cards.map((slice) => slice.rect)).toEqual([rect(40, 40, 540, 700), rect(40, 757, 540, 140)]);
    const p5 = check("left", [a(786), b]);
    expect(p5.pages[0].cards[1].rect).toEqual(rect(40, 843, 540, 90));
    const p6 = check("left", [a(806), b]);
    expect(p6.pages[0].cards.map((slice) => slice.id)).toEqual(["A"]);
  });

  it("P7・P8・P9: 右の列は 1 ページなら伸ばさず、2 ページ以上は表示の行を数え、1 枚だけのページは列いっぱい。8 ページ以上は点なし", () => {
    const p7 = check("right", [card("Y", "right", { forms: [form(90, rows(3))] })]);
    expect(p7.pages[0].cards[0].rect).toEqual(rect(1340, 40, 540, 390));
    expect(p7.pages[0].mark).toBeNull();

    const x = card("X", "right", { place: 0, take: 0, forms: [form(90, rows(2, 100, "x"))] });
    const y = card("Y", "right", { place: 1, take: 1, forms: [form(90, rows(20))] });
    const p8 = check("right", [x, y]);
    expect(counts(p8, "Y")).toEqual([5, 8, 7]);
    expect(p8.pages.map((page) => page.cards.map((slice) => slice.id))).toEqual([["X", "Y"], ["Y"], ["Y"]]);
    expect(p8.pages[0].cards.map((slice) => slice.rect)).toEqual([rect(1340, 40, 540, 290), rect(1340, 347, 540, 635.5)]);
    expect(p8.pages[1].cards[0].rect).toEqual(rect(1340, 40, 540, 1000));
    expect(p8.pages.map((page) => page.mark)).toEqual([0, 1, 2].map((page) => ({ cardId: "Y", page, pages: 3 })));

    const p9 = check("right", [card("Y", "right", { forms: [form(90, rows(70))] })]);
    expect(counts(p9, "Y")).toEqual([8, 8, 8, 8, 8, 8, 8, 8, 6]);
    expect(p9.pages.every((page) => page.mark?.pages === 9)).toBe(true);
  });

  it("P10・P11: 本文の無い形は全ページに出て、後ろの行が入らない形は使わずカードを出さない", () => {
    const p10 = check("left", [card("A", "left", { place: 0, take: 0, forms: [form(200, [])] }), mayHideQ(form(90, rows(10)))]);
    expect(counts(p10, "Q")).toEqual([5, 5]);
    expect(p10.pages.map((page) => page.cards.map((slice) => slice.rect))).toEqual(
      [[rect(40, 40, 540, 200), rect(40, 257, 540, 590)], [rect(40, 40, 540, 200), rect(40, 257, 540, 590)]]);
    const p11 = check("left", [a(700), mayHideQ(form(90, [row(50, "r1"), row(800, "r2")]))]);
    expect(p11.pages).toHaveLength(1);
    expect(p11.pages[0].cards.map((slice) => [slice.id, slice.rect])).toEqual([["A", rect(40, 40, 540, 700)]]);
  });

  // P4-CCD-T02 契約境界（P4-CCD-AC03）: 列の 1 ページ目だけの行
  it("P4-CCD-T02: firstPage の行は 1 ページ目に 1 回だけ出て、その分の行は次のページへ送られ、2 ページ目から後に空きを残さない", () => {
    const low = (id: string, place: number, head: number, first: number) => card(id, "right", { place, forms: [{ ...form(head, []), firstPage: [row(first, `${id} の文`)] }] });
    const long = card("W", "right", { place: 1, take: 1, forms: [form(90, rows(85, 37.5))] });
    const one = check("right", [low("A", -3, 151, 49.5), long]);
    expect(counts(one, "W")).toEqual([17, 18, 18, 18, 14]);
    expect(one.pages.map((page) => [page.cards[0].id, page.cards[0].rect.h, page.cards[0].rows.map(textOf)])).toEqual(
      [["A", 200.5, ["head", "A の文"]], ...[1, 2, 3, 4].map(() => ["A", 151, ["head"]])]);
    // いちばん高い 2 枚と本文の無い 264px の 1 枚: 1 ページ目に本文の行は入らず、2 ページ目から全部出る（P4-CCD-RES-01）
    const full = check("right", [low("A", -3, 188.5, 124.5), low("B", -2, 188.5, 124.5), card("S", "right", { forms: [form(264, [])] }), long]);
    expect(full.pages[0].cards.map((slice) => [slice.id, slice.rect.y, slice.rect.h])).toEqual([["A", 40, 313], ["B", 370, 313], ["S", 700, 309.5]]);
    expect(full.pages[1].cards.map((slice) => slice.id)).toEqual(["A", "B", "S", "W"]);
  });

  // P4-QCD-T03 契約境界（P4-QCD-AC05・AC06）: 本文を、カードの出る先頭の N ページで切る
  it("P4-QCD-T03: keepPages は後ろの行をどのページにも出さず、形の選びにも数えない", () => {
    const keep = (body: ReturnType<typeof rows>, minBodyRows = 1, keepPages: number | undefined = 5) => ({ ...form(90, body, null, minBodyRows), keepPages });
    const shownBy = (...forms: ReturnType<typeof form>[]) => paginateColumn("left", [mayHideQ(...forms)]).pages.map(({ cards: [slice], mark }) => ({ form: slice.form, height: slice.rect.h, texts: slice.rows.slice(1).map(textOf), pages: mark?.pages }));
    // 40 行で 8 行ずつ 5 ページ（890px）、後ろに 1 行で 1 ページ（903px）を取る 7 行
    const long = [...rows(40), ...rows(7, 813, "s")];
    const cut = shownBy(keep(long)), all = shownBy(form(90, long));
    expect([cut.map((page) => [page.height, page.texts.length, page.pages]), cut.flatMap((page) => page.texts)]).toEqual([Array(5).fill([890, 8, 5]), rows(40).map(textOf)]);
    expect([all.map((page) => [page.height, page.pages]), all.flatMap((page) => page.texts).length]).toEqual([Array(12).fill([903, 12]), 47]);
    // 後ろの行が、入らない高さか、1 ページに 1 行だけでも、形は替わらない。5 ページ目が 1 行だけなら、後ろに行が在る時だけ次の形へ移る
    const formOf = (body: ReturnType<typeof rows>, minBodyRows: number) => [...new Set(shownBy(keep(body, minBodyRows), keep(rows(41, 40)), form(90, [], 1, 0)).map((page) => page.form))];
    expect([formOf([...rows(40), row(2000, "over")], 1), formOf([...rows(40), row(750), ...rows(8)], 2), formOf([...rows(32), row(750), ...rows(8)], 2), formOf([...rows(32), row(750)], 2)]).toEqual([[0], [0], [1], [0]]);
    // frame を通す。値だけが違う 2 つの入力で前の割りを返さず、1 以上の整数でない値のカードは出さない
    const framed = (keepPages: number) => {
      registry.list = [{ source: () => [() => mayHideQ(keep(long, 1, keepPages))], max: 1, title: "試験" }];
      const input = { state: { snapshot: { current: { eew: { wire: { omitted: 0 } } } }, unsupported: false, changed: [], detail: null }, nowMs: 0, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {},
        shell: { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] }, silent: true, map: null } as unknown as ShellFrameInput;
      const frame = screenFrame(input);
      return [frame.cards.length, frame.pageCount.left, frame.diagnostics];
    };
    const invalid = [{ reason: "cardInvalid", entry: 0, index: 0, field: ".forms[0].keepPages" }];
    expect([5, 3, 0, 1.5].map(framed)).toEqual([[1, 5, []], [1, 3, []], [0, 1, invalid], [0, 1, invalid]]);
  });
});
