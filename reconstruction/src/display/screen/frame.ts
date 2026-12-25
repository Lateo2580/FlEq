// P4-DISPLAY-SHELL-001（S0）描く値を返す純粋な関数（Q-PWT3-ROWS-FN）。DOM はこの値だけを描く（P4-DS-AC08）。

import type {
  ShellCard, ShellCardForm, ShellCardSource, ShellClientState, ShellColumn, ShellColumnPages, ShellDrawCard, ShellEvent, ShellFrame, ShellFrameInput, ShellMiddle, ShellRect, ShellRow, ShellState, ShellText,
} from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { CARD_SOURCES } from "./cards.js";
import { clockRect, eewSlots, paginateColumn, placeLayers, reduceShell } from "./layout.js";
import { clockText } from "./time.js";
import { LAYOUT } from "./tokens.js";

const EEW_LIMIT = 6;
const STATUS_UNSUPPORTED = "受け取った情報を表示できません";
const STATUS_SILENT = "画面の更新が止まっています"; // P4-SR-D-WORD
const STATUS_DETAIL_FAILED = "詳細を表示できません";
const statusCardFailed = (titles: readonly string[]): string => `表示できない情報があります（${titles.join("・")}）`; // P4-SCF-D-WORD

// ---- 返ったカードの形の確かめ（P4-SCF-AC03）。合わない最初の欄の名前を返し、型のとおりなら null。形の誤りを後の比べや描画の例外にしない ----
// 欄の表は型の欄の全部を持つ（型に欄を足して確かめを足し忘れると、コンパイラが止める）。費用はカードの行と字の数に比例
type Check = (value: unknown) => string | null;
const is = (ok: (value: unknown) => boolean): Check => (value) => (ok(value) ? null : "");
const oneOf = (...values: readonly unknown[]): Check => is((value) => values.includes(value));
const orNull = (check: Check): Check => (value) => (value === null ? null : check(value));
function fields<T>(checks: Readonly<Record<keyof T, Check>>): Check {
  const entries = Object.entries<Check>(checks);
  return (value) => {
    if (typeof value !== "object" || value === null) return "";
    for (const [name, check] of entries) { const wrong = check(Reflect.get(value, name)); if (wrong != null) return `.${name}${wrong}`; }
    return null;
  };
}
// 型の絞り込みにしない（登録の返り値の型を any の並びに替えないため）
const isList = (value: unknown): boolean => Array.isArray(value);
const list = (check: Check, min = 0): Check => (value) => {
  if (!Array.isArray(value) || value.length < min) return "";
  for (const [i, item] of value.entries()) { const wrong = check(item); if (wrong != null) return `[${i}]${wrong}`; }
  return null;
};
const isString = is((value) => typeof value === "string"), isNumber = is(Number.isFinite), isHeight = is((value) => typeof value === "number" && Number.isFinite(value) && value >= 0);
const isText = fields<ShellText>({ kind: oneOf("text"), text: isString, token: orNull(isString) });
const isGroup = fields<ShellGroup>({ kind: oneOf("group"), token: orNull(isString), texts: list(isText) });
const isPart: Check = (value) => (typeof value === "object" && value !== null && Reflect.get(value, "kind") === "group" ? isGroup : isText)(value);
const isRow: Check = fields<ShellRow>({ id: orNull(isString), height: isHeight, token: orNull(isString), texts: list(isPart), continuation: (value) => isRows(value) });
const isRows = list(isRow);
const isCard = fields<ShellCard>({
  id: is((value) => typeof value === "string" && value !== ""), column: oneOf("left", "right"), place: isNumber, take: isNumber,
  slot: orNull(is((value) => typeof value === "number" && Number.isInteger(value) && value >= 0)), mayHide: oneOf(true, false), token: orNull(isString),
  inner: orNull(list(isRows, 1)), report: oneOf(null, "forecast", "warning", "cancel"), cancelHeight: orNull(isHeight),
  forms: list(fields<ShellCardForm>({ head: isRows, body: isRows, maxPages: orNull(isNumber), minBodyRows: isNumber })),
  opened: orNull(fields<NonNullable<ShellCard["opened"]>>({ rect: fields<ShellRect>({ x: isNumber, y: isNumber, w: isNumber, h: isHeight }), rows: isRows })),
});
// 描く形が 1 つも無いカードと、前に採ったカードと同じ id のカードも作れなかったカードにする（AC03 (1)(2)。drawCards は id ごとに要素が 1 つ）
const cardFault = (card: ShellCard, ids: ReadonlySet<string>): string | null =>
  typeof card !== "object" || card === null ? "card" : isCard(card) ?? (card.forms.length === 0 && (card.slot == null || card.inner == null) ? ".forms" : ids.has(card.id) ? ".id (duplicate)" : null);

// 集め方（screenFrame と shellSync が同じく使う、AC08 (3)）。snapshot が無いか unsupported ならカード無し。
// source が max を越えて返したら前から max 枚だけを使い、診断を残す（黙って落とさない）。
// 作れなかったカードは出さず、診断を残す（P4-SCF-AC01・AC02）。lostEew は、場所つきのカードを出した登録の作れなかった枚数（場所つきのカードを返す登録は緊急地震速報の 1 つだけ）
function collect(state: ShellClientState, nowMs: number): { cards: ShellCard[]; lostEew: number; diagnostics: ShellFrame["diagnostics"] } {
  const cards: ShellCard[] = [];
  const ids = new Set<string>();
  let lostEew = 0;
  const diagnostics: ShellFrame["diagnostics"][number][] = [];
  const snapshot = state.snapshot;
  if (snapshot == null || state.unsupported) return { cards, lostEew, diagnostics };
  CARD_SOURCES.forEach((entry, index) => {
    let returned: ReturnType<ShellCardSource>;
    try { returned = entry.source(snapshot, nowMs); } catch (error) { diagnostics.push({ reason: "cardThrew", entry: index, index: null, error }); return; }
    if (!isList(returned)) { diagnostics.push({ reason: "cardInvalid", entry: index, index: null, field: "source" }); return; }
    if (returned.length > entry.max) diagnostics.push({ reason: "cardSourceOverMax", entry: index, returned: returned.length, max: entry.max });
    let lost = 0, slotted = false;
    for (const [at, make] of returned.slice(0, entry.max).entries()) {
      try {
        const card = make(), field = cardFault(card, ids);
        if (field == null) { cards.push(card); ids.add(card.id); slotted ||= card.slot != null; continue; }
        diagnostics.push({ reason: "cardInvalid", entry: index, index: at, field });
      } catch (error) { diagnostics.push({ reason: "cardThrew", entry: index, index: at, error }); }
      lost++;
    }
    if (slotted) lostEew += lost;
  });
  return { cards, lostEew, diagnostics };
}

const slotCards = (cards: readonly ShellCard[]): ShellCard[] =>
  cards.filter((card) => card.slot != null).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).slice(0, EEW_LIMIT);

// frame は組まない（P4-EEW2-AC12）。覆いを読む frame を当てるのは receiveShell が { ...sync, frame } で渡す
function shellSync(state: ShellClientState, nowMs: number): Extract<ShellEvent, { kind: "sync" }> {
  const { cards } = collect(state, nowMs);
  const slotted = slotCards(cards);
  return { kind: "sync", eew: slotted.map((card) => card.id), report: slotted.map((card) => card.report),
    left: cards.filter((card) => card.slot == null && card.column === "left").map((card) => card.id), openable: cards.some((card) => card.opened != null),
    rightCards: cards.some((card) => card.slot == null && card.column === "right"), frame: null };
}

// snapshot を採った時の 1 回（合流しない、D3）。状態を変えるのは受けた時と押した時だけで、描く 1 回（screenFrame）は状態を変えない。
// 覆う物（基準・開いた状態・上げた状態）があれば、受けた時の frame の覆いで、受信で新しく下がったカードの基準の採り・戻す判定・基準の外しを当てる
// （P4-EEW2-AC07 (3)(6)(7)、P4-EFR-AC01）。描く時に当てると、描く時機で結果が変わる（ヘルツの 5 巡目の P1）。
// 受ける前の報は 1 回目の reduce で上書きされるので before で渡す（P4-EFR-D-BEFORE-REPORT）。組が変わった受信は 1 回目で全部空になり、ここで frame を組まない
function receiveShell(input: ShellFrameInput): ShellState {
  const sync = shellSync(input.state, input.nowMs);
  const shell = reduceShell(input.shell, sync);
  const covering = shell.base.length > 0 || shell.open || shell.rightRaised || shell.raised.length > 0;
  return shell.eew.length === 0 || !covering ? shell : reduceShell(shell, { ...sync, before: input.shell.report, frame: screenFrame({ ...input, shell }) });
}

// 件数の箱の幅（DS-LAYOUT-31 の実測 2 点を 1 桁ごとの差で結んだ仮の式。Pi の段で決め直す、表 §7）。上端は時計の上端から gap 空けた上、左右の中央は時計の中央
function moreBox(clock: ShellRect, omitted: number): ShellFrame["more"] {
  const { more } = LAYOUT;
  const w = more.w + more.digit * (String(omitted).length - 1);
  return { text: `緊急地震速報 ほか ${omitted} 件`, rect: { x: clock.x + clock.w / 2 - w / 2, y: clock.y - more.gap - more.h, w, h: more.h } };
}

// ---- 割りの使い回し（AC08 (12)）: 列ごとに最後の 1 組。入力の全部が同じなら前の結果を返す。比べは行と字と束の数に比例 ----
// カードの token と inner は割りに効かないので sameCard で比べず、描く時に最新のカードから読む（P4-ST-AC02 (2)）

function samePart(a: ShellPart, b: ShellPart): boolean {
  switch (a.kind) {
    case "text": return b.kind === "text" && a.text === b.text && a.token === b.token;
    case "group": return b.kind === "group" && a.token === b.token && a.texts.length === b.texts.length
      && a.texts.every((text, k) => text.text === b.texts[k].text && text.token === b.texts[k].token);
  }
}
const sameRows = (a: readonly ShellRow[], b: readonly ShellRow[]): boolean => a.length === b.length && a.every((row, i) =>
  row.id === b[i].id && row.height === b[i].height && row.token === b[i].token && row.texts.length === b[i].texts.length && row.texts.every((part, k) => samePart(part, b[i].texts[k]))
  && sameRows(row.continuation, b[i].continuation));
const sameCard = (a: ShellCard, b: ShellCard): boolean => a.id === b.id && a.column === b.column && a.place === b.place && a.take === b.take
  && a.slot === b.slot && a.mayHide === b.mayHide && a.forms.length === b.forms.length
  && a.forms.every((form, i) => form.maxPages === b.forms[i].maxPages && form.minBodyRows === b.forms[i].minBodyRows
    && sameRows(form.head, b.forms[i].head) && sameRows(form.body, b.forms[i].body))
  && (a.opened == null ? b.opened == null : b.opened != null && sameRows(a.opened.rows, b.opened.rows)
    && a.opened.rect.x === b.opened.rect.x && a.opened.rect.y === b.opened.rect.y && a.opened.rect.w === b.opened.rect.w && a.opened.rect.h === b.opened.rect.h);
const memo: Record<ShellColumn, { cards: readonly ShellCard[]; pages: ShellColumnPages } | null> = { left: null, right: null };

function paginateMemo(column: ShellColumn, cards: readonly ShellCard[]): ShellColumnPages {
  const last = memo[column];
  if (last != null && last.cards.length === cards.length && cards.every((card, i) => sameCard(card, last.cards[i]))) return last.pages;
  const pages = paginateColumn(column, cards);
  memo[column] = { cards, pages };
  return pages;
}

// ---- screenFrame ----

function screenFrame(input: ShellFrameInput): ShellFrame {
  const { state, nowMs, shell } = input;
  const { cards, lostEew, diagnostics } = collect(state, nowMs);
  const slotted = slotCards(cards);
  const slotNumbers = slotted.map((card) => card.slot ?? 0);
  // 形は作れなかったカードも数えて決める。行は届いた件数の形の高さで作られている（P4-SCF-D-KEEP-SHAPE）
  const eewCount = slotted.length === 0 ? 0 : slotted.length + lostEew;
  const slots = eewSlots(eewCount, slotNumbers);
  // 場所の列は slot だけで決まり、取消のカードの高さは中身の高さ（P4-EEW2-AC04 (1)）
  const eew: ShellMiddle[] = slotted.map((card, i) => ({ id: card.id, column: slotNumbers[i] < 3 ? "right" : "left", rect: { ...slots[i], h: card.cancelHeight ?? slots[i].h } }));
  const opener = shell.open ? cards.find((card) => card.opened != null) ?? null : null;

  const pages: Record<ShellColumn, ShellColumnPages> = { left: { pages: [] }, right: { pages: [] } };
  const middle: ShellMiddle[] = [];
  const slices = new Map<string, { rows: readonly ShellRow[]; mark: ShellDrawCard["mark"] }>();
  for (const column of ["left", "right"] as const) {
    // 開いている間は、中間の層に開いたカードを渡さない（DS-LAYER-16）
    const own = cards.filter((card) => card.slot == null && card.column === column && !(opener != null && card.opened != null));
    pages[column] = paginateMemo(column, own);
    const list = pages[column].pages;
    const page = list[Math.min(Math.max(input.page[column], 0), list.length - 1)];
    const hideable = new Set(own.filter((card) => card.mayHide).map((card) => card.id));
    const mayHide = page.cards.find((slice) => hideable.has(slice.id));
    for (const slice of page.cards) {
      middle.push({ id: slice.id, column, rect: slice.rect });
      const mark = page.mark;
      // 右の列は一番下のカードの最後の行、左の列は今日の地震の見出しの行に、字だけで置く（AC08 (11)）
      const owns = mark != null && (column === "right" ? slice.id === mark.cardId : slice.id === mayHide?.id);
      slices.set(slice.id, { rows: slice.rows, mark: owns && mark != null
        ? { text: `${mark.page + 1}/${mark.pages}`, page: mark.page, pages: mark.pages, dots: column === "right" && mark.dots, at: column === "right" ? "last" : "head" } : null });
    }
  }

  const leftIds = new Set(middle.filter((card) => card.column === "left").map((card) => card.id)); // 左の列は今のページにある raised の id だけ（S4）、右の列は rightRaised なら今のページの全部（DS-LAYER-42）
  const layers = placeLayers({
    eew, open: opener?.opened == null ? null : { id: opener.id, rect: opener.opened.rect },
    raised: [...shell.raised.filter((id) => leftIds.has(id)), ...(shell.rightRaised ? middle.filter((card) => card.column === "right").map((card) => card.id) : [])], middle,
  });
  const byId = new Map(cards.map((card) => [card.id, card] as const));
  const innerPageCount: [string, number][] = [];
  // 列の外に描くカード（緊急地震速報の場所・開いたカード）の inner は、番号のページだけを描く。番号は own key の有限の整数だけ読み、ほかは 0、ページの数で丸める（P4-ST-AC04 (2)）
  const innerRows = (id: string, inner: NonNullable<ShellCard["inner"]>): readonly ShellRow[] => {
    const asked = Object.hasOwn(input.innerPage, id) ? input.innerPage[id] : undefined;
    const k = typeof asked === "number" && Number.isInteger(asked) ? asked : 0;
    innerPageCount.push([id, inner.length]);
    return inner[Math.min(Math.max(k, 0), inner.length - 1)];
  };
  const draw = (placement: (typeof layers.top)[number]): ShellDrawCard => {
    const card = byId.get(placement.id);
    const slice = slices.get(placement.id);
    const rows = slice != null ? slice.rows
      : card?.inner != null ? innerRows(card.id, card.inner)
        : placement.id === opener?.id && opener?.opened != null ? opener.opened.rows
          : card?.forms[0] == null ? [] : [...card.forms[0].head, ...card.forms[0].body];
    return { id: placement.id, layer: placement.layer, rect: placement.rect, dimmed: placement.dimmed, shifted: placement.shifted,
      openable: card?.opened != null, under: placement.under, rows, mark: slice?.mark ?? null, token: card?.token ?? null, column: placement.column };
  };
  const drawn = [...layers.top, ...layers.middle].map(draw);
  const failedTitles = [...new Set(diagnostics.flatMap((item) => (item.reason === "cardSourceOverMax" ? [] : [CARD_SOURCES[item.entry].title])))];
  const status = [...(state.unsupported ? [STATUS_UNSUPPORTED] : []), ...(input.silent ? [STATUS_SILENT] : []), ...(failedTitles.length > 0 ? [statusCardFailed(failedTitles)] : []), ...(state.detail?.status === "failed" ? [STATUS_DETAIL_FAILED] : [])];
  // 6 件の時は、どのカードが作れなくても、6 件とも作れた時の時計と箱の場所にする（P4-SCF-AC02 (3)）
  const clock = clockRect(eewCount >= EEW_LIMIT ? eewSlots(EEW_LIMIT) : eew.map((slot) => slot.rect));
  // N は wire の omitted（カードに出ていない EventID の数、P4-EEW2-AC08 (2)）と作れなかった枚数の和。slot のカードがあるなら snapshot はある
  const omitted = eewCount >= EEW_LIMIT && state.snapshot != null ? state.snapshot.current.eew.wire.omitted : 0;
  return {
    shell, clock: { rect: clock, ...clockText(nowMs, clock.w === LAYOUT.clock.sixW) }, status, more: omitted >= 1 ? moreBox(clock, omitted + lostEew) : null, opened: cards.find((card) => card.opened != null)?.opened?.rect ?? null,
    cards: drawn, cover: layers.cover,
    // Object.fromEntries はキーを own の data として置く（カードの id が "__proto__" でも prototype を替えない）
    pageCount: { left: pages.left.pages.length, right: pages.right.pages.length }, innerPageCount: Object.fromEntries(innerPageCount), eew: eew.map((slot) => slot.id), mapTitle: null,
    map: [], marks: [], diagnostics,
  };
}

export { receiveShell, screenFrame, shellSync };
