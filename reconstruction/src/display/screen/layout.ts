// P4-DISPLAY-SHELL-001（S0）配置と押下の純粋な関数。DOM を読まない（P4-DS-AC04 (4)、D-AC06）。
// 値は tokens.ts の LAYOUT だけから読む。決まりと出どころは表 p4-display-shell-tables.md（§3 層、§4 割り、§5 押下）。

import type {
  ShellBase, ShellCard, ShellCardForm, ShellCardSlice, ShellColumn, ShellColumnPage, ShellColumnPages, ShellDrawCard, ShellEvent, ShellLayerInput, ShellLayerResult,
  ShellMiddle, ShellPlacement, ShellRect, ShellRow, ShellState,
} from "../../../contracts/p4-display-shell.types";
import { LAYOUT } from "./tokens.js"; import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types"; import type { MapDisplayScale } from "../../../contracts/p4-map.types";

const rect = (x: number, y: number, w: number, h: number): ShellRect => ({ x, y, w, h });
const overlaps = (a: ShellRect, b: ShellRect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const contains = (r: ShellRect, x: number, y: number): boolean => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

// r の全体が rects の和に入るか。r の中の辺で区切った小区画の中心がどれかに入ることを全部の区画で見る（rects は 12 枚以下の定数）。
function covered(r: ShellRect, rects: readonly ShellRect[]): boolean {
  const cut = (lo: number, hi: number, edges: number[]) => [...new Set([lo, hi, ...edges.filter((edge) => edge > lo && edge < hi)])].sort((a, b) => a - b);
  const xs = cut(r.x, r.x + r.w, rects.flatMap((q) => [q.x, q.x + q.w]));
  const ys = cut(r.y, r.y + r.h, rects.flatMap((q) => [q.y, q.y + q.h]));
  for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++) {
    const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2;
    if (!rects.some((q) => contains(q, cx, cy))) return false;
  }
  return true;
}

// slot の番号（0〜2 が右の列の段、3〜5 が左の列の段）の場所。省くと 0 から count−1。上端は形（カードの数 count、1・2・3 以上。作れなかったカードも数える、P4-SCF-AC02 (2)）と列と段だけで決まる（P4-EEW2-AC04 (1)(2)）。
// 高さは取消でないカードの形の高さで、取消のカードの中身の高さは frame.ts が当てる。1 件と 2 件は、表示スケールで伸びた高さを使い切る（P4-DSC-AC03 (3)）。
const firstSlots = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
function eewSlots(count: number, slots: readonly number[] = firstSlots(count), scale: MapDisplayScale = 100): readonly ShellRect[] {
  const n = Math.min(Math.max(Math.trunc(count), 0), 6);
  const { right, left, eew } = LAYOUT, extra = extraOf(scale), two = eew.two.h + extra.h / 2;
  return slots.slice(0, n).map((slot) => {
    const x = slot < 3 ? right.x + extra.w : left.x, row = slot % 3;
    if (n === 1) return rect(x, right.top, right.w, eew.one.h + extra.h);
    if (n === 2) return rect(x, row === 0 ? right.top : right.top + two + eew.two.gap, right.w, two);
    return rect(x, eew.small.tops[row], right.w, eew.small.h);
  });
}

// 緊急地震速報のカード（取消は中身の高さ）のどれかが左下の時計と面で重なる間は、下の中央の時刻だけの形（P4-EEW2-AC04 (5)、DS-CLOCK-12、
// 面の重なりで読むのは作者の裁定 2026-12-16 問い 3 A〔2026-12-15 夜 e0-left-clock の問い 1 A の字は左の列のカード〕。3 件以上の左の列の段 2、2 件の段 1、1 件の左の列のカード〔取消から生きた報に戻ったときなど〕が当たる）。3 件以上で重なるのは表示スケール 100% だけ（P4-DSC-AC03 (4)）。6 件の時は、frame.ts が 6 件とも作れた時の場所を渡す（P4-SCF-AC02 (3)）
function clockRect(eew: readonly ShellRect[], scale: MapDisplayScale = 100): ShellRect {
  const { clock } = LAYOUT, extra = extraOf(scale), y = clock.y + extra.h;
  const corner = rect(clock.x, y, clock.w, clock.h);
  return eew.some((item) => overlaps(item, corner)) ? rect(clock.sixX + extra.w / 2, y, clock.sixW, clock.h) : corner;
}

const shiftOf = (column: ShellColumn, r: ShellRect): ShellRect => rect(column === "left" ? r.x + LAYOUT.shift : r.x - LAYOUT.shift, r.y, r.w, r.h);
const unshiftOf = (column: ShellColumn, r: ShellRect): ShellRect => rect(column === "left" ? r.x - LAYOUT.shift : r.x + LAYOUT.shift, r.y, r.w, r.h);

// 表 §3.1 の 1〜9。緊急地震速報の場所・開いたカード・上がったカード・列のカードから、層・暗さ・ずらし・cover を決める。
function placeLayers(input: ShellLayerInput): ShellLayerResult {
  const { eew, open, middle } = input;
  const eewRects = eew.map((slot) => slot.rect);
  // 覆い E: 緊急地震速報のカード全部（最上層も下がったものも）の場所、開いたカード（D1、DS-LAYER-20）
  const cover = [...eewRects, ...(open == null ? [] : [open.rect])];
  // 一部でも覆い E と面で重なればずらす（DS-LAYER-31・30）。位置は上がっているかに依らず、暗くするのは上がっていないものだけ（P4-DS2-AC06 (1)）
  const placedOf = (card: ShellMiddle) => {
    const shifted = cover.some((q) => overlaps(card.rect, q));
    return { shifted, rect: shifted ? shiftOf(card.column, card.rect) : card.rect };
  };
  const placed = middle.map((card) => ({ card, ...placedOf(card) }));
  // 上がったカード: raised の id。左の列は緊急地震速報の場所に面で重なるものだけで、重ならない id は上がっていない扱い（D2、spec の DS-LAYER-20 の統合担当の読み）。
  // 右の列はそのページのカードが全部上がる（DS-LAYER-41）。取消のカードが短いと重ならない右の列のカードができる
  const raisedIds = new Set(input.raised);
  const raised = placed.filter((item) => raisedIds.has(item.card.id) && (item.card.column === "right" || eewRects.some((q) => overlaps(item.rect, q))));
  // 下がった緊急地震速報のカード: 上がったカードの矩形と面で重なるものは何枚でも全部（DS-LAYER-15）。
  // 右の列のカードが上がっている間は、右の列の場所を重なるかに依らず全部下げ、under は右の列の上がったカード全部（P4-DS2-D-FALL-ON-PAGE=B、P4-DS2-D-RIGHT-FALL）
  const raisedRight = raised.filter((item) => item.card.column === "right");
  const fallen = eew.flatMap((slot) => {
    // 開いたカードに一部でも覆われた緊急地震速報のカードは、下がって暗く 96px ずれる（P4-EEW2-AC06 (2)、D18A）
    if (open != null && overlaps(slot.rect, open.rect)) return [{ id: slot.id, layer: "middle" as const, rect: shiftOf(slot.column, slot.rect), dimmed: true, shifted: true, under: [open.id], column: slot.column }];
    const under = slot.column === "right" && raisedRight.length > 0 ? raisedRight : raised.filter((item) => overlaps(slot.rect, item.rect));
    if (under.length === 0) return [];
    const shifted = covered(slot.rect, under.map((item) => item.rect));
    const out: ShellPlacement = { id: slot.id, layer: "middle", rect: shifted ? shiftOf(slot.column, slot.rect) : slot.rect, dimmed: true, shifted, under: under.map((item) => item.card.id), column: slot.column };
    return [out];
  });
  const fallenIds = new Set(fallen.map((item) => item.id));
  const topEew = eew.filter((slot) => !fallenIds.has(slot.id));
  const top: ShellPlacement[] = [
    ...(open == null ? [] : [{ id: open.id, layer: "top" as const, rect: open.rect, dimmed: false, shifted: false, under: [], column: "left" as const }]),
    ...topEew.map((slot) => ({ id: slot.id, layer: "top" as const, rect: slot.rect, dimmed: false, shifted: false, under: [], column: slot.column })),
    ...raised.map((item) => ({ id: item.card.id, layer: "top" as const, rect: item.rect, dimmed: false, shifted: item.shifted, under: [], column: item.card.column })),
  ];
  const raisedSet = new Set(raised.map((item) => item.card.id));
  const columnCards: ShellPlacement[] = placed.filter((item) => !raisedSet.has(item.card.id))
    .map((item) => ({ id: item.card.id, layer: "middle" as const, rect: item.rect, dimmed: item.shifted, shifted: item.shifted, under: [], column: item.card.column }));
  return { top, middle: [...columnCards, ...fallen], cover: top.map((item) => item.rect) };
}

// ---- 列の割り（表 §4）----

type Plan = Readonly<{ card: ShellCard; index: number; form: ShellCardForm; headH: number; firstH: number; bodyless: boolean }>; // firstH は列の 1 ページ目にだけ足す行の高さ（P4-CCD-AC03）
type Placed = { plan: number; from: number; to: number; cont: boolean; natural: number; height: number; y: number };
type Division = Readonly<{ pages: Placed[][]; overflow: boolean; reached: number[]; started: number[] }>;
type Solved = Readonly<{ plans: readonly Plan[]; division: Division }>;

const sumHeights = (rows: readonly ShellRow[]): number => rows.reduce((total, row) => total + row.height, 0);
const SEP = "\u0001";
const DRILL_EEW = /^eew:(?:training|test):/; // 訓練・試験の緊急地震速報のカードの id（eew-cards.ts の cardId）
const DRILL_PLACE = 7; // 右の列で、通常のカードの place はこれより小さく、訓練・試験のカードはこれ以上（P4-RYD-AC01 (1)）

// 1 回の流し込み。本文のあるカードは place の順に、前のカードの本文が全部置き終わってから次を始める（統合担当の決め 2026-11-25 21:04）。
// 本文の無い形のカードは全ページに出る。markH は右の列で数える表示の行（そのページの一番下のカードの高さに足す）。
// fixed は前の回の組ごとの最大の高さ（同じカードの組が並ぶページのそのカードにだけ、足りない分を空けて当てる）。
function flow(plans: readonly Plan[], limit: number, markH: number, fixed: ReadonlyMap<string, number> | null): Division {
  const gap = LAYOUT.gap;
  const next = plans.map(() => 0);
  // 後ろの本文の無いカードの高さの和（末尾からの累積）
  const reserve = Array.from({ length: plans.length }, () => ({ size: 0, any: false }));
  for (let i = plans.length - 2; i >= 0; i--) {
    const after = plans[i + 1], rest = reserve[i + 1];
    reserve[i] = after.bodyless ? { size: rest.size + after.headH + gap, any: true } : rest;
  }
  const totalRows = plans.reduce((total, plan) => total + plan.form.body.length, 0);
  const pages: Placed[][] = [];
  const reached = plans.map(() => -1), started = plans.map(() => -1), shown = plans.map(() => 0);
  let overflow = false, stall = 0;
  const rowsLeft = () => plans.some((plan, i) => !plan.bodyless && next[i] < plan.form.body.length);
  // 新しいページに 1 行も置けない入力でも、2 ページ続けて何も置けなければ 1 行を置いて進む（止まらないため。答えは定めない）
  for (let guard = 0; (pages.length === 0 || rowsLeft()) && guard < 2 * totalRows + plans.length + 4; guard++) {
    const page: Placed[] = [];
    let used = 0, blocked = false, placedBody = false;
    plans.forEach((plan, i) => {
      const before = page.length > 0 ? gap : 0;
      if (plan.bodyless) { const h = plan.headH + (pages.length === 0 ? plan.firstH : 0); if (h === 0) return; page.push({ plan: i, from: 0, to: 0, cont: false, natural: h, height: 0, y: 0 }); used += before + h; return; }
      const body = plan.form.body;
      if (blocked || next[i] >= body.length) return;
      if (reached[i] < 0) reached[i] = pages.length;
      const later = reserve[i];
      const mark = later.any ? 0 : markH;
      const avail = limit - used - before - later.size - (later.any ? markH : 0);
      const contH = next[i] > 0 ? sumHeights(body[next[i]].continuation) : 0;
      let h = plan.headH + contH, n = 0;
      while (next[i] + n < body.length && h + body[next[i] + n].height + mark <= avail) { h += body[next[i] + n].height; n++; }
      if (n === 0) {
        if (placedBody || stall < 1) { blocked = true; return; }
        h += body[next[i]].height; n = 1; overflow = true;
      }
      if (started[i] < 0) started[i] = pages.length;
      page.push({ plan: i, from: next[i], to: next[i] + n, cont: contH > 0, natural: h, height: 0, y: 0 });
      used += before + h;
      next[i] = ++shown[i] === plan.form.keepPages ? body.length : next[i] + n; placedBody = true; // 残すページの後の行は置かない（P4-QCD-AC06 (2)）
      if (next[i] < body.length) blocked = true;
    });
    stall = placedBody ? 0 : stall + 1;
    const last = page[page.length - 1];
    if (last != null) last.natural += markH;
    // 組ごとの固定した高さ。足りない分は、ページに残る高さの範囲で空ける
    const sig = groupOf(plans, page, pages.length);
    let free = limit - page.reduce((total, item, k) => total + item.natural + (k > 0 ? gap : 0), 0);
    if (free < 0) overflow = true;
    let y = LAYOUT.left.top;
    page.forEach((item) => {
      const want = fixed?.get(plans[item.plan].card.id + SEP + sig) ?? 0;
      const pad = Math.max(0, Math.min(want - item.natural, free));
      free -= pad;
      item.height = item.natural + pad; item.y = y; y += item.height + gap;
    });
    pages.push(page);
  }
  return { pages, overflow, reached, started };
}

function byPlace(plans: readonly Plan[]): Plan[] {
  return [...plans].sort((a, b) => a.card.place - b.card.place || a.card.take - b.card.take || a.index - b.index);
}

function makePlan(card: ShellCard, index: number, formIndex: number): Plan {
  const form = card.forms[formIndex];
  return { card, index, form, headH: sumHeights(form.head), firstH: sumHeights(form.firstPage ?? []), bodyless: form.body.length === 0 };
}

// 形の選び（表 §4.1）: take の順に、先に選び終えたカードとこの形で 1 回流し、4 つの条件を見る。
// 後のカードで条件を見直さない: 形を選ぶカードは列に 1 枚で take が最後（P4-DS-AC05 (7)(h)）。右の列の 1 枚は本文が無く、1 ページ目に本文が 1 行出る形を先に見る（P4-WCD-AC04 (4)）
function choose(cards: readonly ShellCard[], limit: number, markH: number): Plan[] {
  const chosen: Plan[] = [];
  const order = cards.map((card, index) => ({ card, index })).filter((item) => item.card.forms.length > 0)
    .sort((a, b) => a.card.take - b.card.take || a.index - b.index);
  for (const { card, index } of order) {
    let pick: Plan | null = null;
    for (const strict of card.forms.length > 1 && card.forms.every((form) => form.body.length === 0) ? [true, false] : [false]) for (let f = 0; f < card.forms.length && pick == null; f++) {
      const plan = makePlan(card, index, f);
      if (formFits(plan, byPlace([...chosen, plan]), limit, markH, strict)) pick = plan;
    }
    if (pick == null) {
      if (card.mayHide) continue;
      pick = makePlan(card, index, card.forms.length - 1);
    }
    chosen.push(pick);
  }
  return byPlace(chosen);
}

function formFits(plan: Plan, plans: readonly Plan[], limit: number, markH: number, strict: boolean): boolean {
  const division = flow(plans, limit, markH, null);
  if (division.overflow || (strict && !division.pages[0].some((item) => !plans[item.plan].bodyless))) return false;
  // 本文の無い形は全ページに出るので、出るページの数は列のページの数
  if (plan.bodyless) return plan.form.maxPages == null || division.pages.length <= plan.form.maxPages;
  const at = plans.indexOf(plan);
  const mine = division.pages.flatMap((page) => page.filter((item) => item.plan === at));
  const { maxPages, minBodyRows, body } = plan.form, end = mine[mine.length - 1]?.to ?? 0; // end から後ろは、残すページに入らない行で、形の選びに数えない（P4-QCD-AC06 (3)）
  if (maxPages != null && mine.length > maxPages) return false;
  if ((end < body.length ? mine : mine.slice(0, -1)).some((item) => item.to - item.from < minBodyRows)) return false;
  if (division.started[at] !== division.reached[at]) return false;
  // 本文のどの行も、本文の無い形のカードだけが並ぶ新しいページに、head と continuation と一緒に入る
  const bodyless = plans.reduce((total, other) => total + (other.bodyless ? other.headH + LAYOUT.gap : 0), 0);
  return body.slice(0, end).every((row, j) => plan.headH + (j > 0 ? sumHeights(row.continuation) : 0) + row.height + markH + bodyless <= limit);
}

function groupMax(solved: Solved): Map<string, number> {
  const out = new Map<string, number>();
  for (const [p, page] of solved.division.pages.entries()) {
    const sig = groupOf(solved.plans, page, p);
    for (const item of page) {
      const key = solved.plans[item.plan].card.id + SEP + sig;
      out.set(key, Math.max(out.get(key) ?? 0, item.natural));
    }
  }
  return out;
}

function sameSplit(a: Solved, b: Solved): boolean {
  const same = (x: Placed[][], y: Placed[][], pa: readonly Plan[], pb: readonly Plan[]) => x.length === y.length && x.every((page, p) =>
    page.length === y[p].length && page.every((item, k) => pa[item.plan].card.id === pb[y[p][k].plan].card.id
      && pa[item.plan].form === pb[y[p][k].plan].form && item.from === y[p][k].from && item.to === y[p][k].to));
  return same(a.division.pages, b.division.pages, a.plans, b.plans);
}

// 数えない割り 1 回と、2 ページ以上の列は数える回（右の列は表示の行 45.5px、固定は 2 回目から）を K＋1 回まで。合わせて K＋2 回（P4-DS-RES-02）。
// K は cards.length（登録の max で切った後の枚数で、K 以下。統合担当の決め 2026-11-25 21:04）。
function divide(column: ShellColumn, cards: readonly ShellCard[], box: ShellRect): ShellColumnPages {
  const limit = box.h;
  const markH = column === "right" ? LAYOUT.pageMarkRow + LAYOUT.pageMarkGap : 0;
  // 形の選びは固定に依らないので、数えない割りと数える割りの 2 回だけ選ぶ。固定の組み直しは選んだ形で flow だけ回す
  let plans = choose(cards, limit, 0);
  let current: Solved = { plans, division: flow(plans, limit, 0, null) };
  if (current.division.pages.length < 2) return build(column, current, box, false);
  let counted = 1;
  if (markH > 0) {
    plans = choose(cards, limit, markH);
    current = { plans, division: flow(plans, limit, markH, null) };
    if (current.division.pages.length < 2) return build(column, current, box, false);
  }
  while (counted < cards.length + 1) {
    const next: Solved = { plans, division: flow(plans, limit, markH, groupMax(current)) };
    counted++;
    const same = sameSplit(next, current);
    current = next;
    if (same) break;
  }
  return build(column, current, box, true);
}

// 列へ下ろした通常の取消のカードを 1 ページ目だけにした形（P4-RYD-AC02）
const firstPageOnly = (card: ShellCard): ShellCard => (card.report == null || card.slot != null ? card : { ...card, forms: card.forms.map((form) => ({ ...form, head: [], firstPage: [...form.head, ...form.firstPage ?? []] })) });
// 通常のカードの後ろに足す、訓練・試験の取消のカード。全部のページに出すと、どのページにも空きが要り、ほかの訓練・試験のカードまで出せなくなるので、1 回だけ置く。最後の行だけを本文にして、途中で分けない（P4-RYD-D-DRILL-CANCEL）
const drillOnce = (card: ShellCard): ShellCard => (card.report == null ? card : { ...card, forms: card.forms.map(({ firstPage = [], ...form }) => { const rows = [...form.head, ...firstPage]; return { ...form, head: rows.slice(0, -1), body: rows.slice(-1), minBodyRows: 1 }; }) });
const lastly = (card: ShellCard): ShellCard => (card.lastForms == null ? card : { ...card, forms: card.lastForms }); // どの形も入らない時に、最後に見る形（P4-WCD-AC04 (4)）
// own の全部のカードが、all でも同じページの同じ上端に、同じ行で在るか（P4-RYD-AC01 (3)）。行は、2 つの割りが同じ object を運ぶので、中身は比べない
function unmoved(own: ShellColumnPages, all: ShellColumnPages): boolean {
  return own.pages.every(({ cards }, p) => cards.every((card, k) => {
    const other = all.pages[p]?.cards[k];
    return other?.id === card.id && other.rect.y === card.rect.y && other.rows.length === card.rows.length && other.rows.every((row, i) => row === card.rows[i]);
  }));
}
// 列の割り。右の列は、通常のカードだけの割りを先に決め、訓練・試験のカードは、それを動かさず、1 ページに収まっている所をページに分けない時だけ足す（P4-RIGHT-YIELD-001）。割りは 5 回まで
function paginateColumn(column: ShellColumn, cards: readonly ShellCard[], box: ShellRect = columnBox(column)): ShellColumnPages {
  if (column === "left") return divide(column, cards, box);
  const normal = cards.filter((card) => card.place < DRILL_PLACE);
  const fits = ({ pages }: ShellColumnPages): boolean => normal.every(({ id, mayHide }) => !mayHide || pages[0].cards.some((card) => card.id === id));
  let own = divide(column, normal, box), shape = (card: ShellCard): ShellCard => card;
  // 減らす取消か、最後に見る形が無ければ、答えが同じになる割りを省く（P4-RYD-AC05）
  const cancels = normal.some((card) => card.report != null), last = normal.some((card) => card.lastForms != null);
  if (!fits(own)) for (const next of [...(cancels ? [firstPageOnly] : []), ...(last ? [lastly] : []), ...(cancels && last ? [(card: ShellCard) => firstPageOnly(lastly(card))] : [])]) {
    const tried = divide(column, normal.map(next), box); if (fits(tried)) { own = tried; shape = next; break; }
  }
  if (normal.length === cards.length) return own;
  const all = divide(column, cards.map((card) => (card.place < DRILL_PLACE ? shape(card) : normal.length === 0 ? card : drillOnce(card))), box);
  return normal.length === 0 || unmoved(own, all) && (own.pages.length > 1 || all.pages.length === 1) ? all : own; // 通常のカードが無ければ全部出る
}

function build(column: ShellColumn, solved: Solved, box: ShellRect, multi: boolean): ShellColumnPages {
  const { plans, division } = solved;
  const count = division.pages.length;
  // 右の列の 2 ページ以上は、どのページも下の端を、いちばん下まで届くページに揃える。ページが替わるたびに下の端が動かない（P4-CHT-AC01 (1)）
  const bottomY = multi && column === "right" ? Math.max(...division.pages.flatMap((page) => page.slice(-1).map((item) => item.y + item.height))) : null;
  const pages: ShellColumnPage[] = division.pages.map((page, p) => {
    const cardsOut: ShellCardSlice[] = page.map((item, k) => {
      const { card, form } = plans[item.plan];
      const body = form.body.slice(item.from, item.to);
      const rows = [...form.head, ...(p === 0 ? form.firstPage ?? [] : []), ...(item.cont ? form.body[item.from].continuation : []), ...body];
      return { id: card.id, rect: rect(box.x, item.y, box.w, bottomY != null && k === page.length - 1 ? bottomY - item.y : item.height), form: card.forms.indexOf(form), rows };
    });
    const bottom = cardsOut[cardsOut.length - 1];
    return { cards: cardsOut, mark: multi && bottom != null ? { cardId: bottom.id, page: p, pages: count } : null };
  });
  return { pages };
}

// ---- 押したときと sync（表 §5）----

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));
const reportOf = (state: ShellState, id: string): ShellState["report"][number] => state.report[state.eew.indexOf(id)] ?? null;
// 報の区分と同じ所で採る、設定した地域の段。段なしなら欄を付けない（P4-EHR-AC05）
const levelAt = (levels: ShellState["homeLevels"], i: number): Pick<ShellBase, "homeLevel"> => { const homeLevel = levels?.[i]; return homeLevel == null ? {} : { homeLevel }; };

// 緊急地震速報のカードを今覆っている物: 右の列の上げた状態、開いたカード、左の列の上げたカードの id（下がっていなければ空）
type ShellCover = "right" | "open" | readonly string[];
// frame の緊急地震速報のカードごとの今の覆い（eew の順）。中間の層に下がったカードだけ、右の列は右の列の上げた状態、開いている間の左の列は開いたカード（under は開いたカードの id）、ほかは under（P4-EEW2-AC07 (3)(6)）。暗くない物は列へ下ろした取消のカードで、覆われていない（P4-CCD-AC04 (1)。数えると、同じ値の sync でも基準を採って捨て、状態が新しい object になる）
function coversOf(cards: readonly ShellDrawCard[], eew: readonly string[], open: boolean): ShellCover[] {
  const byId = new Map(cards.map((card) => [card.id, card] as const));
  return eew.map((id): ShellCover => {
    const card = byId.get(id);
    return card == null || card.layer !== "middle" || !card.dimmed ? [] : card.column === "right" ? "right" : open ? "open" : card.under;
  });
}
// 基準の寿命（P4-EEW2-AC07 (7)）: 外すのは出来事だけで、そのカードの列の上げた・開いた状態が終わったとき（左の列は上げたカードが 0 枚で開いていない）、戻したとき、カードが消えたとき。
// 重なりが解けたことでは外さない。重なりで外すと、解けた間に受けたかどうかで戻すかが変わる（ヘルツの 4・5 巡目の P1）
function liveBase(base: readonly ShellBase[], cards: readonly ShellDrawCard[], open: boolean, rightRaised: boolean, raised: readonly string[]): readonly ShellBase[] {
  const column = new Map(cards.map((card) => [card.id, card.column] as const));
  // frame に無いカードは外さない（消えたカードは sync の組の変化で基準ごと空になる）
  const kept = base.filter((item) => { const col = column.get(item.id); return col === "right" ? rightRaised : col === "left" ? open || raised.length > 0 : true; });
  return kept.length === base.length ? base : kept;
}

// press の frame の緊急地震速報のカード（id が state.eew にある物）。rect はずらす前の場所、fallen は下がっているか
const eewOfFrame = (state: ShellState, cards: readonly ShellDrawCard[]) => cards.filter((card) => state.eew.includes(card.id))
  .map((card) => ({ id: card.id, column: card.column, rect: card.shifted ? unshiftOf(card.column, card.rect) : card.rect, fallen: card.layer === "middle" }));

function reduceShell(state: ShellState, event: ShellEvent): ShellState {
  if (event.kind === "sync") {
    if (!sameIds(event.eew, state.eew)) return { open: false, raised: [], rightRaised: false, rightCards: event.rightCards, eew: event.eew, report: event.report, base: [], ...(event.homeLevels == null ? {} : { homeLevels: event.homeLevels }) };
    const report = state.eew.map((id) => event.report[event.eew.indexOf(id)] ?? null);
    const { homeLevels: held, ...rest } = state, levels = event.homeLevels == null ? undefined : state.eew.map((id) => event.homeLevels?.[event.eew.indexOf(id)] ?? null);
    const reportChanged = report.some((value, i) => value !== (state.report[i] ?? null)) || state.eew.some((_, i) => (levels?.[i] ?? null) !== (held?.[i] ?? null));
    // 右の列のカードが 0 枚になれば右の列を戻す（P4-DS2-D-EMPTY-SYNC=A）
    let open = state.open && event.openable, rightRaised = event.rightCards && state.rightRaised;
    // 消えたカードの id は raised から外す（S4 の「状態から消すのは S1・E0」。今のページに無いだけの id は残す、P4-DS2-D-LEFT-PAGE=A）
    const left = new Set(event.left);
    const lowered = new Set(state.raised.filter((id) => !left.has(id)));
    // 戻す判定と基準の外しは、この state で組んだ frame の覆いから読む（受けた時だけ。描く時は状態を変えない）。frame が無い sync は覆いが分からないので触らない
    const frame = event.frame != null && event.frame.shell === state ? event.frame : null;
    const covers = frame == null ? [] : coversOf(frame.cards, state.eew, state.open);
    const isCovered = (cover: ShellCover) => cover === "right" || cover === "open" || cover.length > 0;
    // 受信で新しく下がったカード（今覆われていて基準が無い）は、受ける前の報で基準を採る。取消は予報と同じに扱う（P4-EFR-AC01 (1)、D-BEFORE-REPORT・D-CANCEL）。
    // before は state.eew の順（組が同じ受信だけが frame と一緒に渡す）。報の区分が分からないカードは採らない
    const before = event.before ?? [];
    // 照合は受信 1 回に 1 つずつ作る id→添字と基準の id で行う（全件×全件にしない、AGENTS.md §受信経路の計算量）
    const at = new Map(frame == null ? [] : state.eew.map((id, i) => [id, i] as const));
    const hasBase = new Set(frame == null ? [] : state.base.map((item) => item.id));
    const taken = frame == null ? [] : state.eew.flatMap((id, i): ShellBase[] => {
      const was = before[i] ?? null;
      return was == null || !isCovered(covers[i]) || hasBase.has(id) ? [] : [{ id, report: was === "cancel" ? "forecast" : was, ...levelAt(event.homeLevelsBefore, i) }];
    });
    const all = taken.length === 0 ? state.base : [...state.base, ...taken];
    // 設定した地域の段が基準より上がるか、新しく出た時も戻す（P4-EHR-AC05、左の列は通常の報だけ、P4-RYD-AC03。押して下げた取消のカードは除く）。基準が予報で今の報が警報のカード X は、X を今覆っている物を全部下ろして戻す（P4-EEW2-AC07 (3)(6)。取消と、基準が警報のカードは戻さない (3)(4)）
    const fired = new Set<string>();
    if (frame != null) for (const item of all) {
      const i = at.get(item.id) ?? -1;
      const cover = covers[i] ?? [], level = levels?.[i], rose = item.report !== "cancel" && level != null && level > (item.homeLevel ?? -1) && (cover === "right" || !DRILL_EEW.test(item.id));
      if (!rose && (item.report !== "forecast" || report[i] !== "warning")) continue;
      // 今覆う物が無ければ下ろす物も無いので、基準は残す（また覆われた時に戻す、S31）
      if (!isCovered(cover)) continue;
      fired.add(item.id);
      if (cover === "right") rightRaised = false;
      else if (cover === "open") open = false;
      else for (const id of cover) lowered.add(id);
    }
    // この受信で採った基準は、覆う物が同じ受信で全部下りたら残さない（画面では一度も覆われていない、P4-EFR-D-NO-BASE-WHEN-LOWERED）
    const stillCovered = (cover: ShellCover) => cover === "right" ? rightRaised : cover === "open" ? open : cover.some((id) => !lowered.has(id));
    const dropped = new Set([...fired, ...taken.filter((item) => !stillCovered(covers[at.get(item.id) ?? -1] ?? [])).map((item) => item.id)]);
    const raised = lowered.size === 0 ? state.raised : state.raised.filter((id) => !lowered.has(id));
    const base = frame == null ? state.base : liveBase(dropped.size === 0 ? all : all.filter((item) => !dropped.has(item.id)), frame.cards, open, rightRaised, raised);
    // 組・右の列のカードの有無・報の区分・設定した地域の段のどれかが変われば新しい object にして、旧い frame への押下を止める（P4-DS2-D-NEW-RIGHT=C、P4-EEW2-AC07 (1)）
    if (!reportChanged && event.rightCards === state.rightCards && open === state.open && rightRaised === state.rightRaised && raised === state.raised && base === state.base) return state;
    return { ...rest, open, rightRaised, raised, rightCards: event.rightCards, report: reportChanged ? report : state.report, base, ...(levels == null ? {} : { homeLevels: levels }) };
  }
  // 描いた frame を組んだ時の状態と違えば効かない（R2、表 §5.2 の 1 行目）
  if (event.frame.shell !== state) return state;
  const { cards, cover } = event.frame;
  const hit = (card: { rect: ShellRect }) => contains(card.rect, event.x, event.y);
  // 開いている間は、開いたカードの外を押すと閉じる（暗いカードやずれた緊急地震速報のカードの上でも、DS-LAYER-09、P4-EEW2-AC06 (5)）
  if (state.open) return cards.length > 0 && hit(cards[0]) ? state : { ...state, open: false, base: liveBase(state.base, cards, false, state.rightRaised, state.raised) };
  // 一番手前の面: 最上層は前から奥、中間の層は手前から奥。中間の層は cover の中なら当たらない。手前が縦書きの名前の箱なら、その箱のカード（P4-RNB-D-PRESS）
  const target = event.name != null ? cards.find((card) => card.id === event.name) : cards.find((card) => card.layer === "top" && hit(card))
    ?? [...cards].reverse().find((card) => card.layer === "middle" && hit(card) && !cover.some((q) => contains(q, event.x, event.y)));
  if (target == null) return state; // 上げたカードをもう 1 回押した時は、そのカードのために下がっているカードの全部を押したのと同じにする（P4-RAG-D-SAME）。同じカードに重なるほかの上げたカードも下がる
  // 右の列は列ごと上げ下げし、左の列は押した 1 枚（DS-LAYER-41）。下がったカードは押した場所の列だけを戻す（P4-DS2-D-FALLEN-COLUMN=A）
  const under = new Set((target.layer === "middle" ? [target] : target.staysRaised ? [] : cards.filter((card) => card.under.includes(target.id))).flatMap((card) => card.under));
  if (under.size > 0) {
    if (target.column === "right") return state.rightRaised ? { ...state, rightRaised: false, base: liveBase(state.base, cards, state.open, false, state.raised) } : state;
    const raised = state.raised.filter((id) => !under.has(id));
    return raised.length === state.raised.length ? state : { ...state, raised, base: liveBase(state.base, cards, state.open, state.rightRaised, raised) };
  } if (target.layer === "top") return state;
  const eew = eewOfFrame(state, cards);
  // 押下で新しく下がるカード（押す前に最上層）は、その時の報で基準を上書きする。下がり続けているカードの基準は替えない（P4-EEW2-AC07 (2)(7)）。報の区分が分からないカードは採らない
  const fresh = (items: readonly (typeof eew)[number][], base: readonly ShellBase[] = state.base): ShellBase[] => {
    const taken = items.flatMap((item): ShellBase[] => { const report = reportOf(state, item.id); return item.fallen || report == null ? [] : [{ id: item.id, report, ...levelAt(state.homeLevels, state.eew.indexOf(item.id)) }]; });
    return [...base.filter((entry) => !taken.some((item) => item.id === entry.id)), ...taken];
  };
  if (target.dimmed && target.column === "right") {
    if (state.rightRaised) return state;
    return { ...state, rightRaised: true, base: fresh(eew.filter((item) => item.column === "right")) };
  }
  const leftEew = eew.filter((item) => item.column === "left");
  // 緊急地震速報のカードに覆われて暗い今日の地震は開き、左の列の上げた状態を空にする（P4-EEW2-AC06 (1)、DS-LAYER-57）。
  // 開いたカードに面で重なる左の列のカードが下がる（AC06 (2)）。ほかの左の列のカードの基準は、開いている間は残す（AC07 (7) の (c)、ヘルツの 6 巡目の P1）
  if (target.dimmed && target.openable) {
    const opened = event.frame.opened;
    return { ...state, open: true, raised: [], base: fresh(leftEew.filter((item) => opened != null && overlaps(item.rect, opened))) };
  }
  if (target.dimmed) {
    if (state.raised.includes(target.id)) return state;
    // 上げたカードに面で重なる左の列のカードのうち、新しく下がるものの基準を採る（P4-EEW2-AC07 (2)）
    return { ...state, raised: [...state.raised, target.id], base: fresh(leftEew.filter((item) => overlaps(item.rect, target.rect))) };
  }
  // 左の列に緊急地震速報のカードがある間は、暗くない今日の地震を押しても変えない（DS-LAYER-23、P4-EEW2-AC06 (3)）
  if (target.openable && leftEew.length === 0) return { ...state, open: true };
  return state;
}

// 高さをそろえるカードの組の名前。firstPage のあるカードが並ぶ 1 ページ目は別の組にする。同じにすると、2 ページ目から後に文の分の空きが残る（P4-CCD-AC03 (4)）
function groupOf(plans: readonly Plan[], page: readonly Placed[], at: number): string {
  const ids = page.map((item) => plans[item.plan].card.id).join(SEP);
  return at === 0 && page.some((item) => plans[item.plan].firstH > 0) ? ids + SEP : ids;
}

// ---- 表示スケール（P4-DISPLAY-SCALE-001）。カードの層は縮める前の px で組み、main.ts が k 倍（表示スケール÷100）に縮めて描く ----
const SCALES: readonly MapDisplayScale[] = [100, 90, 80, 70, 60, 50];
// 届いた値から表示スケールを読むのはここだけ。host の中身は client.ts が確かめていないので、6 つの数のほかは 100% にする（P4-DSC-AC02 (3)）
const scaleOf = (snapshot: DisplayWireSnapshot | null): MapDisplayScale => SCALES.find((item) => item === snapshot?.host?.scale) ?? 100;
// 縮めた後にちょうど 1920×1080 になる、縮める前の層の大きさ。先に 100 を掛けて、90% の 1200 などを端数なしで出す
const layerSize = (scale: MapDisplayScale): Readonly<{ w: number; h: number }> => ({ w: LAYOUT.screen.w * 100 / scale, h: LAYOUT.screen.h * 100 / scale });
// tokens.ts の場所と高さは 100% の値。それに足す分（100% では 0）
function extraOf(scale: MapDisplayScale): Readonly<{ w: number; h: number }> {
  const { w, h } = layerSize(scale);
  return { w: w - LAYOUT.screen.w, h: h - LAYOUT.screen.h };
}
// 列のカードを割る範囲
function columnBox(column: ShellColumn, scale: MapDisplayScale = 100): ShellRect {
  const { left, right } = LAYOUT, extra = extraOf(scale);
  return column === "left" ? rect(left.x, left.top, left.w, left.usable + extra.h) : rect(right.x + extra.w, right.top, right.w, right.h + extra.h);
}
// 上の中央の行の、一番下の行の下端と、札「予測震度」の上端（画面の px）。行は縮み、札と、札の上の間は縮まない（P4-DSC-D-STATUS-TOP）
const statusBottom = (rows: readonly ShellRow[], scale: MapDisplayScale): number => (LAYOUT.status.top - LAYOUT.status.gap + sumHeights(rows) + rows.length * LAYOUT.status.gap) * scale / 100;
const titleTop = (rows: readonly ShellRow[], scale: MapDisplayScale): number => (rows.length === 0 ? LAYOUT.status.top : statusBottom(rows, scale) + LAYOUT.map.title.below);

export { clockRect, columnBox, DRILL_PLACE, eewSlots, layerSize, overlaps, paginateColumn, placeLayers, reduceShell, scaleOf, statusBottom, titleTop };
