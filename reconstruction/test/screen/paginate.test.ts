import { describe, expect, it, vi } from "vitest";

import type { ShellCard, ShellCardEntry, ShellColumn, ShellColumnPages, ShellFrameInput, ShellRow } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { screenFrame } from "../../src/display/screen/frame";
import { columnBox, paginateColumn } from "../../src/display/screen/layout";
import { warningCards } from "../../src/display/screen/warning-cards";
import { fixture } from "../display-wire/display-wire-fixture";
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

  it("P7・P8・P9: 右の列は 1 ページなら伸ばさず、2 ページ以上は表示の行を数え、どのページも下の端を揃える。8 ページ以上は点なし", () => {
    const p7 = check("right", [card("Y", "right", { forms: [form(90, rows(3))] })]);
    expect(p7.pages[0].cards[0].rect).toEqual(rect(1340, 40, 540, 390));
    expect(p7.pages[0].mark).toBeNull();

    const x = card("X", "right", { place: 0, take: 0, forms: [form(90, rows(2, 100, "x"))] });
    const y = card("Y", "right", { place: 1, take: 1, forms: [form(90, rows(20))] });
    const p8 = check("right", [x, y]);
    expect(counts(p8, "Y")).toEqual([5, 8, 7]);
    expect(p8.pages.map((page) => page.cards.map((slice) => slice.id))).toEqual([["X", "Y"], ["Y"], ["Y"]]);
    expect(p8.pages[0].cards.map((slice) => slice.rect)).toEqual([rect(1340, 40, 540, 290), rect(1340, 347, 540, 635.5)]);
    expect(p8.pages[1].cards[0].rect).toEqual(rect(1340, 40, 540, 942.5));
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

  // P4-CHT-T01 受入条件（P4-CHT-AC01）: 製品の気象の警報のカード。区域は福井県の電文の、市町村等の並びから
  it("P4-CHT-T01: 2 ページ以上の右の列は、いちばん下のカードだけが伸びて下の端が揃い、1 ページなら中身の高さ", () => {
    const xml = fixture("synthetic_VPWS50_fukui_base"), start = xml.indexOf('<Information type="気象警報・注意報（市町村等）">'), NAMES = { "03": "レベル３大雨警報", "05": "暴風警報", "07": "波浪警報", "08": "レベル３高潮警報", "33": "大雨特別警報", "43": "大雨危険警報" };
    const cities = [...xml.slice(start, xml.indexOf("</Information>", start)).matchAll(/<Item>[\s\S]*?<\/Item>/g)].flatMap(([item]) => {
      const kinds = [...item.matchAll(/<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)].map(([, code]) => code).filter((code) => ["03", "05", "07", "08"].includes(code));
      return kinds.length === 0 ? [] : [...item.matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)].map(([, code]) => [code, kinds] as const);
    });
    // extra は、前の n 件に足す種別
    const look = (count: number, extra = "", n = 0) => {
      const prefs = new Map<string, string[][]>();
      for (const [i, [code, kinds]] of cities.slice(0, count).entries()) prefs.set(code.slice(0, 2), [...(prefs.get(code.slice(0, 2)) ?? []), [code, "", [...kinds, ...(i < n ? [extra] : [])].join(" ")]]);
      const items = [...prefs].map(([pref, areas]) => ({ k: "weatherCurrent.area", op: "normal", time: "2026-09-21T12:40:00+09:00", facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", rows: areas }, { role: "phenomena", rows: Object.entries(NAMES) }] }));
      const full = (list: readonly unknown[]) => ({ delivery: "full", wire: { items: list } }), made = warningCards({ current: { weatherCurrent: full(items), landslide: full([]) } } as unknown as DisplayWireSnapshot, 0).map((make) => make());
      // [上の端, 高さ, 本文の行の数]
      return check("right", made).pages.map((page) => page.cards.map((slice) => [slice.rect.y, slice.rect.h, slice.rows.filter((item) => item.id != null).length]));
    };
    expect(cities.length).toBeGreaterThanOrEqual(195);
    const seen = [look(1), look(51), look(51, "43", 3), look(51, "33", 3)];
    expect(seen).toEqual([[[[40, 196, 1]]], [[[40, 965.5, 13]], [[40, 965.5, 3]]], [[[40, 196, 1], [253, 716, 10]], [[40, 929, 6]]],
      [[[40, 135.5, 0], [192.5, 196, 1], [405.5, 535, 7]], [[40, 135.5, 0], [192.5, 748, 9]]]]);
    for (const pages of seen.slice(1)) expect(new Set(pages.map((page) => page[page.length - 1]).map(([y, h]) => y + h)).size).toBe(1);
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
    expect(full.pages[0].cards.map((slice) => [slice.id, slice.rect.y, slice.rect.h])).toEqual([["A", 40, 313], ["B", 370, 313], ["S", 700, 317.5]]);
    expect(full.pages[1].cards.map((slice) => slice.id)).toEqual(["A", "B", "S", "W"]);
  });

  const input = { state: { snapshot: { current: { eew: { wire: { omitted: 0 } } } }, unsupported: false, changed: [], detail: null }, nowMs: 0, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {},
    shell: { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] }, silent: true, map: null } as unknown as ShellFrameInput;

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
      const frame = screenFrame(input);
      return [frame.cards.length, frame.pageCount.left, frame.diagnostics];
    };
    const invalid = [{ reason: "cardInvalid", entry: 0, index: 0, field: ".forms[0].keepPages" }];
    expect([5, 3, 0, 1.5].map(framed)).toEqual([[1, 5, []], [1, 3, []], [0, 1, invalid], [0, 1, invalid]]);
  });

  // P4-WCD-T04 契約境界（P4-WCD-AC04・AC05）: 右の列の、本文の無い形を選ぶカード。取消の高さと期待は p4-warning-card-tables.md §5
  it("P4-WCD-T04: 小さい特別警報のカードは、1 ページ目に本文の行が出る形、どのページも収まる形の順に選び、無ければ出さない", () => {
    const SPECIAL = [["33", "レベル５大雨特別警報"], ["38", "レベル５高潮特別警報"], ["39", "レベル５土砂災害特別警報"], ["32", "暴風雪特別警報"], ["35", "暴風特別警報"]] as const;
    const FUKUOKA = ["02", "03", "10", "11", "12", "13", "14", "15"].map((city) => `402${city}00`), prefs = Array.from({ length: 47 }, (_, i) => String(i + 1).padStart(2, "0"));
    const item = (pref: string, special: readonly string[], cities: readonly string[], names: readonly (readonly [string, string])[]) => ({ k: "weatherCurrent.area", op: "normal", time: "2026-09-21T12:40:00+09:00", facts: [["prefecture", pref]], lists: [
      { role: "areas", sys: "municipality", rows: cities.map((city) => [city, null, ["05", "43", ...special].join(" ")]) }, { role: "phenomena", rows: [["05", "暴風警報"], ["43", "レベル４大雨危険警報"], ...names].map(([code, text]) => [code, { text, cut: false }, 1]) }] });
    const summary = { delivery: "summary", items: [{ operation: "normal", highestSeverity: "danger", updatedAt: 0 }] }, full = (items: readonly unknown[]) => ({ delivery: "full", wire: { items } });
    // 取消は [全部のページの高さ, 1 ページ目だけの文の高さ]
    const column = (cancels: readonly (readonly [number, number])[], weather: unknown, landslide: unknown) => {
      const cards = [...cancels.map(([head, first], i) => card(`cancel${i}`, "right", { place: i - 3, report: "cancel", forms: [{ ...form(head, []), ...(first === 0 ? {} : { firstPage: [row(first, "文")] }) }] })),
        ...warningCards({ current: { weatherCurrent: weather, landslide } } as unknown as DisplayWireSnapshot, 0).map((make) => make())];
      const result = check("right", cards);
      // カードは上から 17px おきに並び、下端は列の下端 1040 を越えない
      for (const { cards: slices } of result.pages) for (const [at, { rect: { y, h } }] of slices.entries()) {
        expect(y).toBe(at === 0 ? 40 : slices[at - 1].rect.y + slices[at - 1].rect.h + 17);
        expect(y + h).toBeLessThanOrEqual(1040);
      }
      // 本文の行は、順に 1 回ずつ
      for (const { id, forms: [{ body }] } of cards.filter((one) => one.forms[0].body.length > 0)) expect(result.pages.flatMap((page) => page.cards.filter((slice) => slice.id === id).flatMap((slice) => slice.rows.filter((one) => one.id != null)))).toEqual(body);
      return { cards, pages: result.pages };
    };
    const many = (kinds: number) => full(prefs.map((pref, i) => item(pref, i < 14 ? SPECIAL.slice(0, kinds).map(([code]) => code) : [], ["01", "02", "03", "04", "05", "06", "07", "08"].map((city) => `${pref}2${city}00`), SPECIAL)));
    const A = [151, 0] as const, B = [188.5, 0] as const, L = [188.5, 124.5] as const;
    const picked = (cancels: readonly (readonly [number, number])[], kinds: number, landslide: unknown = full([])) => {
      const { cards, pages } = column(cancels, many(kinds), landslide), forms = [...new Set(pages.map((page) => page.cards.find((slice) => slice.id === "warning:small")?.form ?? null))];
      expect(forms).toHaveLength(1);
      return [forms[0], cards.find((one) => one.id === "warning:small")?.forms.map(({ head }) => head.reduce((sum, one) => sum + one.height, 0))];
    };
    expect([picked([], 2), picked([A], 2), picked([A, A], 2)]).toEqual([[0, [406, 181]], [0, [406, 181]], [1, [406, 181]]]);
    expect([picked([B, B], 5)[0], picked([B, B], 1, summary)[0]]).toEqual([1, 1]); // 取消を 1 ページ目だけにすると入る（P4-RYD-AC02。前は、取消に report が無い作り物で、どちらも出なかった）
    expect([picked([L, [151, 49.5]], 1), picked([L, L], 1)]).toEqual([[1, [248, 135.5]], [0, [248, 135.5]]]);
    expect(column([L, L], summary, summary).pages.map((page) => page.cards.map((slice) => slice.rect.h))).toEqual([[313, 313, 173, 135.5]]);
    // 種別の字が 4・5・6 行の特別警報（字 1 つで 1 行に 16 字）。字は 1 つずつ違えて、続きのページで出し直した分を除いて並べると、元の名前に戻る
    const kindName = (length: number) => Array.from({ length }, (_, i) => String.fromCodePoint(0x4e00 + i)).join("");
    const tagLines = (row: ShellRow) => row.texts.flatMap((part) => (part.kind === "group" ? [part.texts.filter((one) => one.token?.startsWith("warn-tag")).map((one) => one.text).join("")] : []));
    // 取消は、1 ページ目だけにしても小さいカードが入らず、全部のページに残る高さ
    const long = (length: number) => {
      const { pages } = column([L, L], full([item("40", ["33"], FUKUOKA, [["33", kindName(length)]])]), summary);
      for (const [i, page] of pages.entries()) {
        expect([page.mark?.page, page.mark?.pages, page.mark?.cardId]).toEqual([i, pages.length, page.cards.at(-1)?.id]);
      }
      const found = pages.map((page) => page.cards.find((slice) => slice.id === "warning:normal:special")?.rows ?? []).filter((shown) => shown.length > 0);
      expect(found.flat().filter((one) => one.id != null).flatMap(tagLines).join("")).toBe(kindName(length));
      return found;
    };
    const [four, five, six] = [58, 74, 90].map(long);
    expect(four[0][1].texts).toHaveLength(1 + 4);
    expect(five[0][1].texts).toHaveLength(1 + 5);
    expect(five[1].slice(1).map((one) => [textOf(one), one.texts.length, one.height])).toEqual([["福岡県（続き）", 1, 60.5], [undefined, 4, 158], [undefined, 1, 37.5]]);
    expect([six[0].length, six[0].slice(1).map((one) => one.height)]).toEqual([1 + 5, [106, 37.5, 37.5, 37.5, 37.5]]);
    expect(six[1].slice(1, 3).map((one) => [textOf(one), one.id != null])).toEqual([["福岡県（続き）", false], [undefined, true]]);
    expect(tagLines(six[1][2])[0]).toBe(kindName(90).slice(80));
  });

  // 取消 2 枚・要約・小さい「特別警報」・特別警報・危険警報・訓練。高さは製品のカードの値
  const low = (at: number, head = 188.5) => card(`取消${at}`, "right", { place: at - 3, report: "cancel", forms: [{ ...form(head, []), firstPage: [row(87, "文")] }] });
  const flat = (id: string, place: number, height: number) => card(id, "right", { place, take: place, forms: [form(height, [])] });
  const small = (...heights: number[]) => card("小", "right", { take: 100, mayHide: true, forms: heights.map((height) => form(height, [], null, 0)) });
  const bodied = (id: string, place: number, ...body: number[]) => card(id, "right", { place, take: place, forms: [form(90, body.map((height, i) => row(height, `${id}${i}`, i === 0 ? [] : [row(106, "続き")])))] });
  const special = bodied("特別", 3, 106), danger = bodied("危険", 5, 106, 37.5, 37.5), drill = bodied("訓練", 8, 143.5, 37.5, 37.5), full = [low(0), low(1), flat("要約", 1, 173), small(135.5), special];
  const idsOf = ({ pages }: ShellColumnPages) => pages.map(({ cards }) => cards.map(({ id }) => id));

  // P4-RYD-T01 受入条件（P4-RYD-AC01）
  it("P4-RYD-T01: 訓練のカードは、通常のカードのページ・上端・形・行が訓練の無い時と同じ時だけ出る", () => {
    const at = (list: readonly ShellCard[], scale: 100 | 80 = 100) => paginateColumn("right", list, columnBox("right", scale));
    const one = [small(135.5), special, bodied("危険", 5, 106, 106, 106), bodied("警報", 6, 106)];
    // 小さいカードが消える組・通常のカードが次のページへ移る組・小さいカードの形が替わる組では、訓練を抜いた割りと同じ
    for (const normal of [full, one, [small(750, 135.5), special]]) {
      expect(idsOf(at(normal)).every((ids) => ids.includes("小"))).toBe(true);
      const tight = bodied("訓練", 7, 106, 143.5);
      expect(at([...normal, drill])).toEqual(at(normal));
      expect(at([...normal, tight])).toEqual(at(normal));
    }
    // 訓練が入るとページの字の分だけ足りなくなり、最後の行が次のページへ移る組（90＋106×8＋37.5＝975.5）
    const nine = bodied("警報", 6, ...Array.from({ length: 8 }, () => 106), 37.5), slices = (pages: ShellColumnPages) => pages.pages.map(({ cards }) => cards.map(({ id, rows: { length } }) => [id, length]));
    expect(slices(at([nine, drill]))).toEqual([[["警報", 10]]]);
    // 訓練だけなら入るが、試験も足すと動く組では、どちらも出ない
    const pair = [small(600, 135.5), special, bodied("危険", 5, 106)], fit = bodied("訓練", 7, 106), test = bodied("試験", 12, 300);
    expect([idsOf(at([...pair, fit])), idsOf(at([...pair, fit, test]))]).toEqual([[["小", "特別"], ["小", "危険"], ["小", "訓練"]], [["小", "特別"], ["小", "危険"]]]);
    // 通常が 1 ページに収まっている時は、動かなくても、訓練のページを足さない（作者の答え「本物が 2 ページ以上の時だけ足す」）
    expect(at([...pair.slice(0, 2), fit])).toEqual(at(pair.slice(0, 2)));
    // 空きに入る時と、後ろに足したページに出る時
    expect(idsOf(at([...one, bodied("訓練", 7, 106)], 80))).toEqual([["小", "特別", "危険", "警報", "訓練"]]);
    const more = [...full, bodied("危険", 5, 300)], added = at([...more, drill], 80), alone = at(more, 80);
    expect(idsOf(added)).toEqual([["取消0", "取消1", "小", "要約", "特別"], ["取消0", "取消1", "小", "要約", "危険"], ["取消0", "取消1", "小", "要約", "訓練"]]);
    expect(added.pages[0].cards.map(({ rect: { y }, rows: shown }) => [y, shown])).toEqual(alone.pages[0].cards.map(({ rect: { y }, rows: shown }) => [y, shown]));
    // 訓練・試験だけの日は、何ページでも全部出る
    const drills = [bodied("訓練", 7, ...Array.from({ length: 12 }, () => 106)), bodied("試験", 12, 106)];
    expect(idsOf(check("right", drills))).toEqual([["訓練"], ["訓練", "試験"]]);
  });

  // P4-RYD-T02 受入条件（P4-RYD-AC02）
  it("P4-RYD-T02: 取消のカードは、小さいカードが入らず、外せば入る時だけ、1 ページ目だけに出る", () => {
    const yielded = check("right", [...full, danger]);
    expect(idsOf(yielded)).toEqual([["取消0", "取消1", "小", "要約"], ["小", "要約", "特別", "危険"]]);
    expect(yielded.pages[0].cards.slice(0, 2).map(({ rect: { h }, rows: shown }) => [h, shown.map(textOf)])).toEqual([[275.5, ["head", "文"]], [275.5, ["head", "文"]]]);
    // 訓練は、その後ろのページへ足される
    expect(idsOf(check("right", [...full, danger, drill]))).toEqual([...idsOf(yielded), ["小", "要約", "訓練"]]);
    // 1 ページ目に 2 枚と小さいカードが入らない組と、小さいカードが無い組と、初めから入る組は、どのページにも取消が在る
    const tall = [low(0), low(1), flat("要約", 1, 173), small(210.5), special, danger];
    expect(idsOf(check("right", tall)).every((ids) => ids.includes("取消0") && ids.includes("取消1") && !ids.includes("小"))).toBe(true);
    // 訓練の速報の取消は、訓練のカードに数える（作者の答え「出さない」）。1 ページに収まる通常のカードが動くか、ページが増えるなら出ず、通常が 2 ページ以上なら、足したページに 1 回だけ、分けずに出る
    const ended = { ...low(0, 60), id: "訓練の取消", place: 7 }, single = [small(135.5), special, bodied("危険", 5, 106, 106, 106)], filled = [...single, bodied("警報", 6, 106)];
    expect(check("right", [...filled, ended])).toEqual(check("right", filled));
    expect(idsOf(check("right", [single[0], special, ended]))).toEqual([["小", "特別", "訓練の取消"]]);
    // 通常の取消 1 枚と訓練の取消 1 枚が下り、小さいカードが、取消を 1 ページ目だけにした上で最後に見る形（390px）でだけ入る組（P4-WCD-AC04 (4) と同時）
    const both = [low(0), flat("要約", 1, 173), { ...small(700), lastForms: [form(390, [], null, 0)] }, special, danger], third = check("right", [...both, ended, drill]);
    expect(idsOf(third)).toEqual([["取消0", "小", "要約"], ["小", "要約", "特別"], ["小", "要約", "危険"], ["小", "要約", "訓練の取消"], ["小", "要約", "訓練"]]);
    expect([third.pages[3].cards[2].rows.map(textOf), third.pages.slice(0, 3).map(({ cards }) => cards.map(({ rows: shown }) => shown))]).toEqual([["head", "文"], check("right", both).pages.map(({ cards }) => cards.map(({ rows: shown }) => shown))]);
    // 訓練だけの日は、今のとおり、どのページにも上に出る
    const alone = idsOf(check("right", [drill, bodied("試験", 12, ...Array.from({ length: 9 }, () => 106)), ended]));
    expect([alone.length > 1, alone.every(([first]) => first === "訓練の取消")]).toEqual([true, true]);
    for (const list of [full.filter(({ id }) => id !== "小"), full, [low(0), ...full.slice(2), danger]]) expect(idsOf(check("right", list)).every((ids) => ids.includes("取消0"))).toBe(true);
  });

  // P4-WCD-T04 契約境界（P4-WCD-AC04 (4)）: 短い形は、取消を 1 ページ目だけにしても入らない時だけ。その時も取消は 1 ページ目だけ
  it("P4-WCD-T04: lastForms は、取消を 1 ページ目だけにする事より後に見て、取消は 1 ページ目だけのまま", () => {
    const last = (height: number, end: number) => [low(0), low(1), flat("要約", 1, 173), { ...small(height), lastForms: [form(end, [], null, 0)] }, special];
    expect(check("right", [...last(135.5, 90), danger])).toEqual(check("right", [...full, danger]));
    const short = check("right", last(210.5, 135.5));
    expect([idsOf(short), short.pages.map(({ cards }) => cards.find(({ id }) => id === "小")?.rect.h)]).toEqual([[["取消0", "取消1", "小", "要約"], ["小", "要約", "特別"]], [135.5, 135.5]]);
    // 短い形も入らなければ、取消は減らさない
    expect(check("right", last(210.5, 200))).toEqual(check("right", last(210.5, 210.5)));
    expect(idsOf(check("right", last(210.5, 200))).every((ids) => ids.includes("取消0") && !ids.includes("小"))).toBe(true);
    // frame は、lastForms だけが違う値で前の割りを返さず、形でない値のカードは出さない
    const heights = (own: unknown) => { registry.list = [{ source: () => [() => ({ ...small(1100), lastForms: own }) as ShellCard], max: 1, title: "試験" }]; const { cards, diagnostics } = screenFrame(input); return [cards.map(({ rect: { h } }) => h), diagnostics.length]; };
    expect([heights([form(200, [], null, 0)]), heights([form(300, [], null, 0)]), heights("字")]).toEqual([[[200], 0], [[300], 0], [[], 1]]);
  });
});
