// P4-DISPLAY-SHELL-001（S0）描く値を返す純粋な関数（Q-PWT3-ROWS-FN）。DOM はこの値だけを描く（P4-DS-AC08）。

import type {
  ShellCard, ShellCardForm, ShellCardSource, ShellClientState, ShellColumn, ShellColumnPages, ShellDrawCard, ShellEvent, ShellFrame, ShellFrameInput, ShellLayerResult, ShellMapShapes, ShellMiddle, ShellRect, ShellRow, ShellState, ShellText,
} from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types"; import type { DisplayHostView, DisplayWireSnapshot, TsunamiWire } from "../../../contracts/p4-display-wire.types";
import { CARD_SOURCES } from "./cards.js";
import { clockRect, columnBox, DRILL_PLACE, eewSlots, overlaps, paginateColumn, placeLayers, reduceShell, scaleOf, statusBottom } from "./layout.js";
import { clockText, formatJstTime } from "./time.js"; import { fits } from "./eew-cards.js"; import { eewMap } from "./eew-map.js"; import type { MapDisplayScale, MapForecastLayer } from "../../../contracts/p4-map.types"; import type { ShellMapMark, ShellMapPaint } from "../../../contracts/p4-display-shell.types";
import { lineToken, lineWeight } from "./map.js"; import { LAYOUT } from "./tokens.js"; import { canSet } from "./settings-panel.js"; import { progressOf } from "./client.js"; import { isCompared, warningsOf } from "./warnings.js"; import { quakeKeep } from "./quake-cards.js"; import { stationsFrom } from "./tsunami-cards.js";

const EEW_LIMIT = 6;
const STATUS_UNSUPPORTED = "受け取った情報を表示できません";
const STATUS_SILENT = "画面の更新が止まっています"; // P4-SR-D-WORD
const STATUS_DETAIL_FAILED = "詳細を表示できません", STATUS_MAP_FAILED = "地図を表示できません"; // 後ろは P4-MRT-D-WORD
const STATUS_CARD_FAILED = "表示できない情報があります"; // P4-SCF-D-WORD。後ろに情報の名前を括弧で付ける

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
const isText = fields<ShellText>({ kind: oneOf("text"), text: isString, token: orNull(isString), id: is((value) => value === undefined || typeof value === "string") });
const isGroup = fields<ShellGroup>({ kind: oneOf("group"), token: orNull(isString), texts: list(isText) });
const isPart: Check = (value) => (typeof value === "object" && value !== null && Reflect.get(value, "kind") === "group" ? isGroup : isText)(value);
const isRow: Check = fields<ShellRow>({ id: orNull(isString), height: isHeight, token: orNull(isString), texts: list(isPart), continuation: (value) => isRows(value), arrival: (value) => (value === undefined ? null : isArrival(value)) });
const isArrival = fields<NonNullable<ShellRow["arrival"]>>({ set: isString, groups: list(isString) });
const isRows = list(isRow), isForms = list(fields<ShellCardForm>({ head: isRows, body: isRows, maxPages: orNull(isNumber), minBodyRows: isNumber, firstPage: (value) => (value === undefined ? null : isRows(value)), keepPages: is((value) => value === undefined || (Number.isInteger(value) && Number(value) >= 1)) }));
const isCard = fields<ShellCard>({
  id: is((value) => typeof value === "string" && value !== ""), column: oneOf("left", "right"), place: isNumber, take: isNumber,
  slot: orNull(is((value) => typeof value === "number" && Number.isInteger(value) && value >= 0)), mayHide: oneOf(true, false), token: orNull(isString),
  inner: orNull(list(isRows, 1)), report: oneOf(null, "forecast", "warning", "cancel"), cancelHeight: orNull(isHeight),
  forms: isForms, lastForms: (value) => (value === undefined ? null : isForms(value)),
  opened: orNull(fields<NonNullable<ShellCard["opened"]>>({ rect: fields<ShellRect>({ x: isNumber, y: isNumber, w: isNumber, h: isHeight }), rows: isRows })), coveredName: is((value) => value === undefined || (typeof value === "string" && value !== "")), staysRaised: oneOf(undefined, true, false), homeLevel: is((value) => value === undefined || (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 9)),
});
// 描く形が 1 つも無いカードと、前に採ったカードと同じ id のカードも作れなかったカードにする（AC03 (1)(2)。drawCards は id ごとに要素が 1 つ）
const cardFault = (card: ShellCard, ids: ReadonlySet<string>): string | null =>
  typeof card !== "object" || card === null ? "card" : isCard(card) ?? (card.forms.length === 0 && (card.slot == null || card.inner == null) ? ".forms" : ids.has(card.id) ? ".id (duplicate)" : null);

// 集め方（screenFrame と shellSync が同じく使う、AC08 (3)）。snapshot が無いか unsupported ならカード無し。
// source が max を越えて返したら前から max 枚だけを使い、診断を残す（黙って落とさない）。
// 作れなかったカードは出さず、診断を残す（P4-SCF-AC01・AC02）。lostEew は、場所つきのカードを出した登録の作れなかった枚数（場所つきのカードを返す登録は緊急地震速報の 1 つだけ）
function collect(state: ShellClientState, nowMs: number, stations: ShellFrameInput["stations"]): { cards: ShellCard[]; lostEew: number; diagnostics: ShellFrame["diagnostics"] } {
  const cards: ShellCard[] = [];
  const ids = new Set<string>();
  let lostEew = 0;
  const diagnostics: ShellFrame["diagnostics"][number][] = [];
  const snapshot = state.snapshot;
  if (snapshot == null || state.unsupported) return { cards, lostEew, diagnostics };
  CARD_SOURCES.forEach((entry, index) => {
    let returned: ReturnType<ShellCardSource>;
    try { returned = entry.source(snapshot, nowMs, stations, (floor) => leftRoom(state, cards, lostEew, floor)); } catch (error) { diagnostics.push({ reason: "cardThrew", entry: index, index: null, error }); return; }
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

// 左の列の津波のカードに残る高さ（P4-CHT-AC02 (2)）: 使える高さから、先に集めた左の列のカードの分と間を引く。津波の登録は、左の列のほかのカードと緊急地震速報の登録より後に置く。
// 残りが floor に足りない時は、地震に残す分を floor まで譲る（P4-CHT-D-FLOOR）
function leftRoom(state: ShellClientState, cards: readonly ShellCard[], lostEew: number, floor = 0): number {
  const own = cards.filter((card) => card.slot == null && card.column === "left"), usable = placeEew(state, cards, lostEew).boxes.left.h;
  const after = (list: readonly ShellCard[]): number => list.reduce((rest, card) => rest - LAYOUT.gap - (card.mayHide ? quakeKeep(card) : card.forms[0].head.reduce((sum, { height }) => sum + height, 0)), usable);
  return Math.max(after(own), Math.min(floor, after(own.filter((card) => !card.mayHide))));
}

// frame は組まない（P4-EEW2-AC12）。覆いを読む frame を当てるのは receiveShell が { ...sync, frame } で渡す。取消のカードを列へ下ろしている間は、rightCards を偽にして右の列の上げた状態を終える（P4-CCD-D-RAISED）
function shellSync(state: ShellClientState, nowMs: number, stations?: ShellFrameInput["stations"]): Extract<ShellEvent, { kind: "sync" }> {
  const { cards } = collect(state, nowMs, stations);
  const lowered = loweredCards(cards), eew = [...lowered, ...slotCards(cards)];
  return { kind: "sync", eew: eew.map((card) => card.id), report: eew.map((card) => card.report), ...(eew.some((card) => card.homeLevel != null) ? { homeLevels: eew.map((card) => card.homeLevel ?? null) } : {}),
    left: cards.filter((card) => card.slot == null && card.column === "left").map((card) => card.id), openable: cards.some((card) => card.opened != null),
    rightCards: lowered.length === 0 && cards.some((card) => card.slot == null && card.column === "right"), frame: null };
}

// snapshot を採った時の 1 回（合流しない、D3）。状態を変えるのは受けた時と押した時だけで、描く 1 回（screenFrame）は状態を変えない。
// 覆う物（基準・開いた状態・上げた状態）があれば、受けた時の frame の覆いで、受信で新しく下がったカードの基準の採り・戻す判定・基準の外しを当てる
// （P4-EEW2-AC07 (3)(6)(7)、P4-EFR-AC01）。描く時に当てると、描く時機で結果が変わる（ヘルツの 5 巡目の P1）。
// 受ける前の報は 1 回目の reduce で上書きされるので before で渡す（P4-EFR-D-BEFORE-REPORT）。組が変わった受信は 1 回目で全部空になり、ここで frame を組まない
function receiveShell(input: ShellFrameInput): ShellState {
  const sync = shellSync(input.state, input.nowMs, input.stations);
  const shell = reduceShell(input.shell, sync);
  const covering = shell.base.length > 0 || shell.open || shell.rightRaised || shell.raised.length > 0;
  return shell.eew.length === 0 || !covering ? shell : reduceShell(shell, { ...sync, before: input.shell.report, ...(input.shell.homeLevels == null ? {} : { homeLevelsBefore: input.shell.homeLevels }), frame: screenFrame({ ...input, shell, map: null }) }); // 覆いは地図に依らないので、受信の処理では地図を作らない（P4-EMAP-AC06 (2)）
}

// 件数の箱の幅（DS-LAYOUT-31 の実測 2 点を 1 桁ごとの差で結んだ仮の式。Pi の段で決め直す、表 §7）。上端は時計の上端から gap 空けた上、左右の中央は時計の中央。そこが緊急地震速報の 6 枚の場所と重なる時（90%）は、時計の右隣で上端をそろえる（P4-DSC-AC03 (5)）
function moreBox(clock: ShellRect, omitted: number, scale: MapDisplayScale): ShellFrame["more"] {
  const { more } = LAYOUT;
  const w = more.w + more.digit * (String(omitted).length - 1);
  const above = { x: clock.x + clock.w / 2 - w / 2, y: clock.y - more.gap - more.h, w, h: more.h }, taken = eewSlots(EEW_LIMIT, undefined, scale).some((slot) => overlaps(slot, above));
  return { text: `緊急地震速報 ほか ${omitted} 件`, rect: taken ? { ...above, x: clock.x + clock.w + more.gap, y: clock.y } : above };
}

// 止めている間と新着が在る間、左の列の見出しの件数（行の最後の字）を替える（P4-SC2-AC03 (2)(7)、P4-SC3-AC05 (3)）
const STOPPED = "停止中", ARRIVED = { text: "新着あり", token: "quake-arrived" };
function headWord(rows: readonly ShellRow[], word: Readonly<{ text: string; token?: string }>): readonly ShellRow[] {
  const [head, ...body] = rows, count = head?.texts.at(-1);
  return count?.kind !== "text" ? rows : [{ ...head, texts: [...head.texts.slice(0, -1), { ...count, ...word }] }, ...body];
}

// ---- 割りの使い回し（AC08 (12)）: 列ごとに最後の 1 組。入力の全部（カードと、割る範囲）が同じなら前の結果を返す。比べは行と字と束の数に比例 ----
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
  && sameRows(row.continuation, b[i].continuation) && row.arrival?.set === b[i].arrival?.set && row.arrival?.groups.join() === b[i].arrival?.groups.join());
const sameForms = (a: readonly ShellCardForm[], b: readonly ShellCardForm[]): boolean => a.length === b.length
  && a.every((form, i) => form.maxPages === b[i].maxPages && form.minBodyRows === b[i].minBodyRows && form.keepPages === b[i].keepPages && sameRows(form.firstPage ?? [], b[i].firstPage ?? []) && sameRows(form.head, b[i].head) && sameRows(form.body, b[i].body));
const sameCard = (a: ShellCard, b: ShellCard): boolean => a.id === b.id && a.column === b.column && a.place === b.place && a.take === b.take
  && a.slot === b.slot && a.mayHide === b.mayHide && sameForms(a.forms, b.forms) && sameForms(a.lastForms ?? [], b.lastForms ?? [])
  && (a.opened == null ? b.opened == null : b.opened != null && sameRows(a.opened.rows, b.opened.rows)
    && a.opened.rect.x === b.opened.rect.x && a.opened.rect.y === b.opened.rect.y && a.opened.rect.w === b.opened.rect.w && a.opened.rect.h === b.opened.rect.h);
const memo: Record<ShellColumn, { cards: readonly ShellCard[]; box: ShellRect; pages: ShellColumnPages } | null> = { left: null, right: null };

function paginateMemo(column: ShellColumn, cards: readonly ShellCard[], box: ShellRect): ShellColumnPages {
  const last = memo[column];
  if (last != null && last.box.x === box.x && last.box.h === box.h && last.cards.length === cards.length && cards.every((card, i) => sameCard(card, last.cards[i]))) return last.pages;
  const pages = paginateColumn(column, cards, box);
  memo[column] = { cards, box, pages };
  return pages;
}

// ---- screenFrame ----

// 緊急地震速報のカード・時計・件数の箱の場所と、列を割る範囲
function placeEew(state: ShellClientState, cards: readonly ShellCard[], lostEew: number) {
  const scale = scaleOf(state.snapshot), slotted = slotCards(cards), lowered = loweredCards(cards);
  const slotNumbers = slotted.map((card) => card.slot ?? 0);
  // 形は作れなかったカードと、列へ下ろした取消のカード（P4-CCD-AC04 (2)）も数えて決める。行は届いた件数の形の高さで作られている（P4-SCF-D-KEEP-SHAPE）
  const eewCount = slotted.length === 0 ? 0 : slotted.length + lowered.length + lostEew;
  const slots = eewSlots(eewCount, slotNumbers, scale);
  // 場所の列は slot だけで決まり、取消のカードの高さは中身の高さ（P4-EEW2-AC04 (1)）
  const eew: ShellMiddle[] = slotted.map((card, i) => ({ id: card.id, column: slotNumbers[i] < 3 ? "right" : "left", rect: { ...slots[i], h: card.cancelHeight ?? slots[i].h } }));
  // 6 件の時は、どのカードが作れなくても、6 件とも作れた時の時計と箱の場所にする（P4-SCF-AC02 (3)）
  const clock = clockRect(eewCount >= EEW_LIMIT ? eewSlots(EEW_LIMIT, undefined, scale) : eew.map((slot) => slot.rect), scale);
  // N は wire の omitted（カードに出ていない EventID の数、P4-EEW2-AC08 (2)）と作れなかった枚数の和。slot のカードがあるなら snapshot はある
  const omitted = eewCount >= EEW_LIMIT && state.snapshot != null ? state.snapshot.current.eew.wire.omitted : 0, more = omitted >= 1 ? moreBox(clock, omitted + lostEew, scale) : null;
  const boxes: Record<ShellColumn, ShellRect> = { left: columnBox("left", scale), right: columnBox("right", scale) };
  // 件数の箱が左の列の下に出ている間は、列を箱の上までにする。縮めないと、箱がカードの下端の行を隠す（P4-DSC-AC03 (12)）
  if (more != null && more.rect.x < boxes.left.x + boxes.left.w) boxes.left = { ...boxes.left, h: more.rect.y - LAYOUT.gap - boxes.left.y };
  return { slotted, lowered, eew, clock, more, boxes };
}

function arrangeFrame(input: ShellFrameInput): ShellArranged {
  const { state, nowMs, shell } = input, scale = scaleOf(state.snapshot);
  const { cards, lostEew, diagnostics } = collect(state, nowMs, input.stations);
  const { slotted, lowered, eew, clock, more, boxes } = placeEew(state, cards, lostEew), opener = shell.open ? cards.find((card) => card.opened != null) ?? null : null;
  const pages: Record<ShellColumn, ShellColumnPages> = { left: { pages: [] }, right: { pages: [] } };
  const middle: ShellMiddle[] = [];
  const slices = new Map<string, { rows: readonly ShellRow[]; mark: ShellDrawCard["mark"] }>();
  for (const column of ["left", "right"] as const) {
    // 開いている間は、中間の層に開いたカードを渡さない（DS-LAYER-16）
    const own = cards.filter((card) => card.slot == null && card.column === column && !(opener != null && card.opened != null));
    pages[column] = paginateMemo(column, own, boxes[column]);
    const list = pages[column].pages;
    const page = list[Math.min(Math.max(input.page[column], 0), list.length - 1)];
    const hideable = new Set(own.filter((card) => card.mayHide).map((card) => card.id));
    const mayHide = page.cards.find((slice) => hideable.has(slice.id));
    for (const slice of page.cards) {
      middle.push({ id: slice.id, column, rect: slice.rect });
      const mark = page.mark, stopped = input.stopped[column];
      // 右の列は一番下のカードの最後の行、左の列は今日の地震の見出しの行に、字だけで置く（AC08 (11)）
      const owns = mark != null && (column === "right" ? slice.id === mark.cardId : slice.id === mayHide?.id);
      slices.set(slice.id, { rows: slice.rows, mark: owns && mark != null
        ? { text: `${mark.page + 1}/${mark.pages}`, page: mark.page, pages: mark.pages, at: column === "right" ? "last" : "head",
          stopped: column === "right" && stopped ? STOPPED : null, resume: column === "right" && stopped ? "再開" : null } : null });
    }
  }

  const leftIds = new Set(middle.filter((card) => card.column === "left").map((card) => card.id)); // 左の列は今のページにある raised の id だけ（S4）、右の列は rightRaised なら今のページの全部（DS-LAYER-42）
  const layers = placeLayers({
    eew, open: opener?.opened == null ? null : { id: opener.id, rect: opener.opened.rect },
    raised: [...shell.raised.filter((id) => leftIds.has(id)), ...(shell.rightRaised ? middle.filter((card) => card.column === "right").map((card) => card.id) : [])], middle,
  });
  // 下がった緊急地震速報のカードは、手前に無いので数えない（P4-WNA-D-HIDDEN）
  const slotIds = new Set(eew.map((slot) => slot.id)), rightHidden = input.panel === true || opener != null || [...layers.top, ...layers.middle].some((item) => item.column === "right" && (slotIds.has(item.id) ? item.layer === "top" : item.dimmed));
  const byId = new Map(cards.map((card) => [card.id, card] as const));
  const innerPageCount: [string, number][] = [], areaPages = new Map<string, number>(), names = nameBoxes(middle, layers, [...eew.map((slot) => slot.rect), ...(opener?.opened == null ? [] : [opener.opened.rect])], byId, scale);
  // 列の外に描くカード（緊急地震速報の場所・開いたカード）と、列に入る、押して開かないカード（P4-TCD-AC07 (4)）の inner は、番号のページだけを描く。番号は own key の有限の整数だけ読み、ほかは 0、ページの数で丸める（P4-ST-AC04 (2)）
  const innerRows = (id: string, inner: NonNullable<ShellCard["inner"]>): readonly ShellRow[] => {
    const asked = Object.hasOwn(input.innerPage, id) ? input.innerPage[id] : undefined;
    const k = typeof asked === "number" && Number.isInteger(asked) ? asked : 0;
    innerPageCount.push([id, inner.length]);
    // 2 ページに分かれた区域は、始まりのページ（P4-TSA-AC06 (5)）
    for (const [page, rows] of inner.entries()) for (const area of textIds(rows)) if (!areaPages.has(area)) areaPages.set(area, page);
    return inner[Math.min(Math.max(k, 0), inner.length - 1)];
  };
  const lit = new Set(input.lit), draw = (placement: (typeof layers.top)[number]): ShellDrawCard => {
    const card = byId.get(placement.id);
    // 暗いカードと、カードを開いている間は「再開」を出さない（P4-SC2-D-DIM）
    const slice = slices.get(placement.id), held = slice?.mark ?? null, mark = held?.at === "last" && input.arrivedRight === true && !rightHidden ? { ...held, arrived: ARRIVED.text } : held, word = mark?.at !== "head" ? null : input.arrived === true && !placement.dimmed ? ARRIVED : input.stopped.left ? { text: STOPPED } : null; // 「新着あり」は暗いカードに出さない（P4-SC3-AC05 (5)）
    const rows = card?.inner != null && (slice == null || card.opened == null) ? litRows(innerRows(card.id, card.inner), lit)
      : slice != null ? litRows(word == null ? slice.rows : headWord(slice.rows, word), lit)
        : placement.id === opener?.id && opener?.opened != null ? opener.opened.rows
          : card?.forms[0] == null ? [] : [...card.forms[0].head, ...card.forms[0].body];
    return { id: placement.id, layer: placement.layer, rect: placement.rect, dimmed: placement.dimmed, shifted: placement.shifted,
      openable: card?.opened != null, under: placement.under, rows,
      mark: mark != null && (placement.dimmed || shell.open) ? { ...mark, resume: null } : mark, token: card?.token ?? null, column: placement.column, nameBox: names.get(placement.id) ?? null, staysRaised: card?.staysRaised };
  };
  const drawn = [...layers.top, ...layers.middle].map(draw), cancels = lowered.filter((card) => card.place < DRILL_PLACE);
  return {
    shell, scale, clock: { rect: clock, ...clockText(nowMs, clock.w === LAYOUT.clock.sixW) }, more,
    resumeLeft: input.stopped.left && pages.left.pages.length > 1 && !shell.open ? { text: "地震の送りを再開", ...LAYOUT.resume } : null, gear: canSet(state) ? { x: LAYOUT.gear.x + boxes.right.x - LAYOUT.right.x, y: LAYOUT.gear.y, w: LAYOUT.gear.size, h: LAYOUT.gear.size } : null, opened: cards.find((card) => card.opened != null)?.opened?.rect ?? null,
    cards: drawn, cover: layers.cover,
    // Object.fromEntries はキーを own の data として置く（カードの id が "__proto__" でも prototype を替えない）
    pageCount: { left: pages.left.pages.length, right: pages.right.pages.length }, rowPages: { ...Object.fromEntries(areaPages), ...rowPages(pages.left), ...groupPages(pages.right, state.snapshot) }, innerPageCount: Object.fromEntries(innerPageCount), stationsFrom: stationsFrom(cards), eew: [...lowered, ...slotted].map((card) => card.id), rightHidden, diagnostics,
    lowered: { ids: cancels.map((card) => card.id), once: cancels.length > 0 && pages.right.pages.at(-1)?.cards.some((slice) => slice.id === cancels[0].id) === false },
  };
}

// 地図と上の中央の行のほか。左のページと明るい行は、これだけで決まる（main.ts の composeFrame）
// lowered は右の列へ下ろした通常の取消のカードの id（訓練・試験は 1 ページ目だけの形にならず、出ない事も在る）と、それが 1 ページ目だけに在るか（P4-RYD-AC02 (5)）
type ShellArranged = Omit<ShellFrame, "status" | "statusLeft" | "map" | "marks" | "mapTitle"> & Readonly<{ lowered?: Readonly<{ ids: readonly string[]; once: boolean }> }>;
// arranged は、同じ input で組んである時に渡す（省けばここで組む）。地図を作るのはここだけ（P4-EMAP-AC06 (2)）
function screenFrame(input: ShellFrameInput, arranged?: ShellArranged): ShellFrame {
  const { state, nowMs } = input, base = arranged ?? arrangeFrame(input), { scale, cards: drawn, more, clock: { rect: clock } } = base, tsunami = tsunamiLines(input);
  const forecast = forecastOf(input, scale, Math.min(...drawn.flatMap((card) => (card.column === "right" && card.shifted ? [card.rect.x * scale / 100] : [])))), diagnostics = [...base.diagnostics, ...forecast.faults]; // 名札は、左へずれた右のカードの手前まで（P4-WCD-AC08 (2)）。ずれたカードが無ければ Infinity
  const failedTitles = [...new Set(diagnostics.flatMap((item) => (item.reason === "cardSourceOverMax" ? [] : [item.reason === "mapThrew" ? "緊急地震速報" : CARD_SOURCES[item.entry].title])))];
  const statusRows = (foldAt: number): ShellRow[] => { const added = hostRows(state, nowMs, input.silent, foldAt); return [...(state.unsupported ? [strong(STATUS_UNSUPPORTED)] : []), ...(input.silent ? [strong(STATUS_SILENT)] : []), ...added.strong, ...(added.failed ? [strong(STATUS_CARD_FAILED)] : []), ...(failedTitles.length > 0 ? [foldable(foldAt, STATUS_CARD_FAILED, `（${failedTitles.join("・")}）`)] : []), ...tsunami.rowsAt(foldAt), ...added.quiet, ...(state.detail?.status === "failed" ? [quiet(STATUS_DETAIL_FAILED)] : []), ...added.alerts, ...mapRows(input.map)]; }; // 無受信の間は、15 秒で外す host の知らせが届かないので赤い 1 行を出さない（P4-SN-D-RED-SILENT）。地図の行は、赤い 1 行の位置を下げないように一番下（P4-MRT-D-PLACE）
  return {
    ...base, diagnostics, ...placeStatus(statusRows, { lines: tsunami.map.length > 0, shifted: drawn.some((card) => card.column === "left" && card.shifted), title: forecast.title != null, scale, lower: more == null ? [clock] : [clock, more.rect], names: drawn.flatMap(({ nameBox }) => (nameBox == null ? [] : [nameBox.rect])) }),
    mapTitle: forecast.title, map: [...forecast.map, ...tsunami.map], marks: forecast.marks,
  };
}

// ---- 上の中央の状態の行（P4-STATUS-NOTICES-001）。lines は折った行ごとに 1 つ ----
const statusRow = (token: "status-strong" | "status-quiet", ...lines: readonly string[]): ShellRow => ({ id: null, height: lines.length === 1 ? LAYOUT.status.one : LAYOUT.status.two, token,
  texts: lines.map((text) => ({ kind: "text", text, token: null })), continuation: [] });
const strong = (...lines: readonly string[]): ShellRow => statusRow("status-strong", ...lines);
const quiet = (text: string): ShellRow => statusRow("status-quiet", text);
type HostFault = DisplayHostView["faults"][number];
const PLACE_NAMES: Readonly<Record<HostFault["place"], string>> = { urgent: "緊急地震速報など", seismic: "地震", weatherCurrent: "気象警報", deferred: "洪水など" }; // 端末・通知と同じ名前（terminal/format.ts）
// 1 度も繋がっていない時の、理由と次にする事（P4-SN-D-GUIDE）
const NEVER_CONNECTED: Readonly<Record<Exclude<NonNullable<DisplayHostView["failure"]>, "authRejected">, readonly [string, string]>> = {
  network: ["dmdata.jp に繋がりません・接続を試行中", "ネットワークの接続を確かめてください"],
  noContract: ["dmdata.jp に有効な契約がありません", "区分を契約すると、自動で繋ぎ直して受信を始めます"],
  capacity: ["この API キーで開ける接続の数が上限に達しています", "ほかの FlEq を止めるか、契約を確かめてください"],
  dmdata: ["dmdata.jp が接続を受け付けませんでした", "しばらくしてから自動で繋ぎ直します"],
  startUncertain: ["dmdata.jp に接続できたか確かめられませんでした", "自動で繋ぎ直します"],
};

// 起動し直す案内は、止まった処理のうち最後の行だけに付ける（P4-SN-D-TAIL）
function faultRows(faults: readonly HostFault[]): ShellRow[] {
  const lastStopped = faults.map((fault) => fault.kind).lastIndexOf("stopped");
  return faults.map(({ place, kind }, i) => kind === "unresponsive" ? strong(`${PLACE_NAMES[place]}の処理が応答していません`)
    : i === lastStopped ? strong(`${PLACE_NAMES[place]}の処理が止まっています。`, "FlEq を起動し直してください") : strong(`${PLACE_NAMES[place]}の処理が止まっています`));
}

function receivingRow({ failure, lostFrameAt }: DisplayHostView, nowMs: number, foldAt: number): ShellRow {
  if (failure === "authRejected") return strong("受信を止めています", "API キーを確かめて、FlEq を起動し直してください");
  // 表に無い理由（後の版の FlEq から届いた時）で描画全体を例外にしない
  if (lostFrameAt == null) return strong(...(NEVER_CONNECTED[failure ?? "network"] ?? NEVER_CONNECTED.network));
  const lost = clockText(lostFrameAt, false), [, month, day] = lost.date.split("/");
  return foldable(foldAt, "切断中・再接続を試行中", `最終受信 ${lost.date === clockText(nowMs, false).date ? "" : `${Number(month)}月${Number(day)}日 `}${lost.time}`, "／");
}

// 緊急地震速報が警報に変わった時の 1 行（P4-SN-AC05）。時刻は発表の時刻で、無ければ字だけ（P4-SN-D-RED-NO-TIME）。訓練・試験は、頭の表示と灰色で通常の報と見分ける
function alertRow({ operation, text, source }: DisplayWireSnapshot["notices"][number], foldAt: number): ShellRow {
  const normal = operation === "normal"; if (typeof text !== "string") throw new TypeError("notice.text"); // 字でない物を画面へ渡すと、カードの後の地図の描き直しが止まり、解除された津波の線が残る
  const texts: ShellText[] = [...(normal ? [] : [{ kind: "text", text: operation === "training" ? "訓練" : "試験", token: "eew-train" } as const]), { kind: "text", text, token: "eew-bold" }];
  const time = source?.reportTime == null ? null : formatJstTime(source.reportTime, "second"), timeText = (value: string): ShellText => ({ kind: "text", text: value, token: normal ? "ink" : null });
  // 訓練・試験の札の右の空きも幅に数える（P4-DSC-AC03 (11)）
  const folded = time != null && !fits(statusWidth(`${texts.map((part) => part.text).join("")}　${time}`) + (normal ? 0 : LAYOUT.space.s3), foldAt);
  if (time != null && !folded) texts.push(timeText(`　${time}`));
  return { id: null, height: folded ? LAYOUT.status.two : LAYOUT.status.alert, token: normal ? "status-alert" : "status-drill", texts: [{ kind: "group", token: null, texts }, ...(folded ? [timeText(time)] : [])], continuation: [] };
}

// host の値と wire の共通部から作る行。まだ 1 通も届いていない間・版が合わない間・終了の後は出さない（P4-SN-D-STOPPED）。
// client.ts の外形の確かめは host・connection・channels・recovery・notices を見ないので、欄が無ければその行だけを出さない（P4-SN-AC02 (7)）。型の違う値で行を作れない時は、failed で「表示できない情報があります」を 1 行出す。ここで受け止めないと、カードを描く前に描画が止まる
function hostRows({ snapshot, unsupported }: ShellClientState, nowMs: number, silent: boolean, foldAt: number): { strong: ShellRow[]; quiet: ShellRow[]; alerts: ShellRow[]; failed: boolean } {
  if (snapshot == null || unsupported || snapshot.connection?.state === "stopped") return { strong: [], quiet: [], alerts: [], failed: false };
  const { host, connection, channels, recovery, notices } = snapshot;
  const failing = (channel: "desktop" | "sound"): boolean => channels?.[channel] === "isolated" || channels?.[channel] === "failing";
  const unverified = recovery?.eewUnverified; let failed = false; const read = (make: () => ShellRow[]): ShellRow[] => { try { return make(); } catch { failed = true; return []; } };
  const rows = {
    strong: [...(host == null ? [] : read(() => faultRows(host.faults))), ...(host != null && connection?.state === "reconnecting" ? read(() => [receivingRow(host, nowMs, foldAt)]) : []),
      ...(host?.clock === "unverified" ? [strong("時計未確認")] : []), // 受信の行のすぐ下（P4-ECM-D-ORDER）
      // 音は道具が無い時も出し、通知は出さない（P4-SN-D-NO-NOTIFIER）
      ...(failing("sound") || channels?.sound === "unavailable" ? [strong("サウンドの問題が発生しています")] : []), ...(failing("desktop") ? [strong("通知の問題が発生しています")] : [])],
    quiet: [...(unverified == null ? [] : [quiet(`緊急地震速報 ${formatJstTime(unverified.fromWallMs, "minute")}–${formatJstTime(unverified.toWallMs, "minute")} は未確認`)]), ...read(() => domainRows(snapshot, silent))],
    alerts: silent ? [] : read(() => (notices ?? []).filter((notice) => notice.kind === "eewWarning").map((notice) => alertRow(notice, foldAt))),
  }; return { ...rows, failed };
}

// ---- 確認できていない分野の行（P4-DOMAIN-STATUS-001）----
// 並びが行の中の名前の順（P4-DR-AC02 (3)）。気象の時系列は画面に描いていないので入れない（P4-DR-D-TIMESERIES）
const DOMAIN_NAMES: readonly (readonly [key: keyof DisplayWireSnapshot["current"], name: string])[] = [["tsunami", "津波"], ["volcano", "火山"], ["earthquake", "地震"], ["nankai", "南海トラフ"],
  ["weatherCurrent", "気象警報"], ["landslide", "土砂災害"], ["flood", "洪水"], ["briefing", "気象防災速報"], ["localBulletins", "地方の情報"], ["typhoon", "台風"]];
// 緊急地震速報を受け損ねたか、画面の値が止まった事を表す理由。起動・切断・記録の片づけは表さない（P4-DR-D-EEW）
const EEW_LOST = ["freshnessSuspect", "unreadableReport", "capacityExceeded"] as const;

// DOM では測らず、宣言した字の幅に字の間を足して「・」の後ろを折る（P4-DR-AC02 (4)・AC03 (4)、P4-LS-AC12）
function domainRow(label: string, names: readonly string[]): ShellRow[] {
  if (names.length === 0) return [];
  const { status, letterSpacing } = LAYOUT, lines = [""];
  let width = 0;
  for (const [i, name] of names.entries()) {
    const last = i === names.length - 1;
    const w = name.length * status.char + (last ? 0 : status.dot) + (name.length + (last ? 0 : 1)) * letterSpacing * status.char;
    if (!fits(width + w, status.names)) { lines.push(""); width = 0; }
    lines[lines.length - 1] += last ? name : `${name}・`;
    width += w;
  }
  return [{ id: null, height: lines.length * status.line + status.pad, token: "status-domains", continuation: [],
    texts: [{ kind: "text", text: label, token: "eew-bold" }, { kind: "group", token: "status-names", texts: lines.map((text) => ({ kind: "text", text, token: null })) }] }];
}

// 確認は通常の報（items の先頭）の状態の欄で見る。理由の件数が 0 の partial がある（P4-DR-AC01 (3)(5)）。items か確認の欄が無い分野は、失敗のほかを出さない（同 (7)）
function domainRows(snapshot: DisplayWireSnapshot, silent: boolean): ShellRow[] {
  const { current, connection, recovery } = snapshot, failed: string[] = [], unverified: string[] = [], running: string[] = []; if (recovery?.progress != null && !isList(recovery.progress)) throw new TypeError("recovery.progress"); // progressOf はカードを残すために無い物と読むので、知らせる側はここで分ける
  if (EEW_LOST.some((reason) => (current.eew.items?.[0]?.unconfirmed?.[reason] ?? 0) > 0)) unverified.push("緊急地震速報");
  for (const [key, name] of DOMAIN_NAMES) {
    const progress = progressOf(snapshot, current[key]?.unit);
    if (progress == null) continue;
    const confirmation = current[key].items?.[0]?.confirmation?.state;
    if (progress === "unsatisfied") failed.push(name);
    else if (confirmation === "partial" || confirmation === "unconfirmed") (progress === "running" ? running : unverified).push(name);
  }
  // 届いた値がいつの物か分からない間は、失敗だけを残す（P4-DR-D-STALE）
  const stale = silent || connection?.state === "reconnecting";
  return [...domainRow("再取得失敗", failed), ...(stale ? [] : [...domainRow("情報が未確認", unverified), ...domainRow("再取得中", running)])];
}

// ---- 緊急地震速報の地図（P4-EEW-MAP-001）----
// 画面が読む欄の全部。型に合わない字は、描く途中で初めて例外になり、取り消された地震の × 印が残る（P4-EMAP-AC04 (3)(4)）
const isForecast = fields<MapForecastLayer>({
  map: list(fields<ShellMapPaint>({ layer: isString, code: isString, token: isString, hatch: oneOf(true, false), int7Edge: oneOf(null, "inside", "outside"),
    label: orNull(fields<NonNullable<ShellMapPaint["label"]>>({ text: isString, x: isNumber, y: isNumber, token: isString })) })),
  marks: list(fields<ShellMapMark>({ id: isString, lat: isNumber, lon: isNumber, token: isString, kind: oneOf("eewEpicenter"), letter: orNull(isString),
    label: orNull(fields<NonNullable<ShellMapMark["label"]>>({ text: isString, x: isNumber, y: isNumber, training: oneOf(true, false) })) })),
  title: orNull(isString),
});
// 作れない時は地図だけを空にする。ここで受け止めないと、値の 1 か所の不具合でカードの続報と取消まで描かれない（P4-EMAP-D-FAULT）
function forecastOf({ state: { snapshot, unsupported }, map }: ShellFrameInput, scale: MapDisplayScale, cardEdge: number): MapForecastLayer & Readonly<{ faults: ShellFrame["diagnostics"] }> {
  const none = { map: [], marks: [], title: null, faults: [] };
  if (map == null || noShapes(map) || snapshot == null || unsupported) return none;
  try {
    const layer = eewMap(snapshot, map, scale, cardEdge), wrong = isForecast(layer);
    if (wrong != null) throw new TypeError(`map${wrong}`);
    return { ...layer, faults: [] };
  } catch (error) { return { ...none, faults: [{ reason: "mapThrew", error }] }; }
}

// ---- 地図の file を読めない事を知らせる行（P4-MAP-RETRY-001）----
const noShapes = ({ areas, pref, anchors }: ShellMapShapes): boolean => areas == null && pref == null && anchors == null;
// 1 file に 1 行。上の行ほど画面の外へ出にくいので、予測震度の色を先に置く（P4-MRT-D-TWO）
function mapRows(map: ShellMapShapes | null): ShellRow[] {
  if (map == null) return [];
  if (noShapes(map)) return [strong(STATUS_MAP_FAILED)];
  return [...(map.areas == null ? [strong("予測震度の色を表示できません")] : []), ...(map.pref == null ? [strong("地図の陸を表示できません")] : []), ...(map.anchors == null ? [strong("予測震度の数字を表示できません")] : [])];
}

// 右の列へ下ろした取消のカード（slot は無く、報の区分が在る）を上から順に。下ろすのは右の列の全部なので、slot のあるカードはどれも左の列で、この後に並ぶ（P4-CCD-AC01 (1)）
function loweredCards(cards: readonly ShellCard[]): ShellCard[] {
  return cards.filter((card) => card.slot == null && card.report != null).sort((a, b) => a.place - b.place);
}

// ---- 津波の線（P4-TSUNAMI-LINE-001）----
const LINES_FAILED = "津波の線を表示できません"; // P4-TSL-D-ROW-WORD

// 分野・wire・composites の無い値が届きうる（P4-TSL-AC03 (6)）
function tsunamiWire({ snapshot, unsupported }: ShellClientState): TsunamiWire | null {
  const wire = unsupported ? null : snapshot?.current.tsunami?.wire;
  return wire?.composites == null ? null : wire;
}
// 届いている津波の、予報区の番号と区分。通常の報の分だけが届く。型の違う値は null で、線を 0 本にして行で知らせる
type Areas = TsunamiWire["composites"][number]["forecast"]; const isAreas = list(fields<Readonly<{ forecast: Areas }>>({ forecast: list((area) => (Array.isArray(area) ? isString(area[0]) ?? isString(area[1]) : "")) }));
const readAreas = (state: ShellClientState): Areas | null => { const composites = tsunamiWire(state)?.composites ?? []; return isAreas(composites) == null ? composites[0]?.forecast ?? [] : null; }; const tsunamiAreas = (state: ShellClientState): Areas => readAreas(state) ?? [];
function tsunamiLines({ state, tsunamiLines: read }: ShellFrameInput): Readonly<{ map: readonly ShellMapPaint[]; rowsAt: (foldAt: number) => readonly ShellRow[] }> {
  const areas = readAreas(state), lines = (areas ?? []).flatMap(([code, cls]): ShellMapPaint[] => {
    const token = lineToken(cls);
    return token == null ? [] : [{ layer: "tsunamiArea", code, token, label: null, hatch: false, int7Edge: null }];
  });
  // 行の材料の不具合を例外のまま出すと、解除が届いても古い線が残る。材料が読めない時は、区域を言わずに行を出す（P4-TSL-AC03 (6)）
  const rowsAt = (foldAt: number): readonly ShellRow[] => { try { if (areas != null) return lineRows(state, read, lines.length, foldAt); } catch { /* 次の 1 行へ */ } return [strong(LINES_FAILED)]; };
  return { map: read === true ? lines : [], rowsAt };
}

function lineRows(state: ShellClientState, read: boolean | null, lineCount: number, foldAt: number): readonly ShellRow[] {
  // 線を引けない区域（P4-TSL-AC04 (2)(3)）。省いた区域は重い順の後ろなので、届いた名前が全部、線の出る区分の時だけ数える
  const reports = (tsunamiWire(state)?.forecasts ?? []).filter((report) => report.operation === "normal");
  const named = reports.flatMap((report) => report.unkeyed).filter((area) => lineToken(area.k) != null).sort((a, b) => lineWeight(b.k) - lineWeight(a.k));
  const count = reports.reduce((sum, report) => sum + report.unknownAreas + (report.unkeyed.every((area) => lineToken(area.k) != null) ? report.omittedUnkeyed : 0), named.length);
  if (!Number.isFinite(count)) throw new TypeError("津波の区域の件数が無い"); // 「NaN 区域」と出さない
  if (count === 0 && (read !== false || lineCount === 0)) return [];
  if (read === false || lineCount === 0) return [strong(LINES_FAILED)];
  const name = named.find((area) => area.name.text.trim() !== "")?.name.text; // 名前の無い区域も空の字で届く。数にだけ入れる
  const where = name == null ? `${count} 区域の` : count === 1 ? `${name}の` : `${name} ほか ${count - 1} 区域の`;
  return [foldable(Math.min(foldAt, LAYOUT.status.fold), where, LINES_FAILED)];
}

// ---- 上の中央の行を折る・左へ寄せる（P4-DSC-AC03 (9)〜(11)、P4-RNB-AC05）。foldAt は 1 行のまま置ける幅の上限（縮める前の px）で、上限が無ければ Infinity ----
// 字の幅は DOM で測らない（P4-TSL-AC04 (6)）。半角は全角の半分で、どちらにも字の間を足す（P4-LS-AC13）
const statusWidth = (text: string): number => [...text].reduce((sum, char) => sum + ((/[ -~｡-ﾟ]/.test(char) ? 0.5 : 1) + LAYOUT.letterSpacing) * LAYOUT.status.char, 2 * LAYOUT.space.s3);
// joint は 1 行の時だけ間に置く字
const foldable = (foldAt: number, first: string, second: string, joint = ""): ShellRow => (fits(statusWidth(first + joint + second), foldAt) ? strong(first + joint + second) : strong(first, second));

// 津波の線が在る間は、行が北海道などの線を隠さないように左の列のすぐ右へ寄せ、長い行を折る。中央の行が縦書きの名前の箱を隠すと「特別警報」が「警報」と読めるので、箱に届く行も折る。lines は線を引く予報区が在るか、shifted は左の列に右へずれたカードが在るか、names は出ている箱
function placeStatus(rowsAt: (foldAt: number) => readonly ShellRow[], { lines, shifted, title, scale, lower, names }: Readonly<{ lines: boolean; shifted: boolean; title: boolean; scale: MapDisplayScale; lower: readonly ShellRect[]; names: readonly ShellRect[] }>): Pick<ShellFrame, "status" | "statusLeft"> {
  const plain = rowsAt(Infinity), { screen, left, shift, space, map } = LAYOUT, centre = screen.w / 2 * 100 / scale;
  // 折ったために、画面の下の端か、下の時計・件数の箱（lower のうち、右の端が from より右の物）の上端を越えるか。below は一番下の行の下端から、見る物の下端まで。「予測震度」は画面の中央に在る
  const past = (folded: readonly ShellRow[], below: number, from: number): boolean => statusBottom(folded, scale) + below > Math.max(Math.min(screen.h, ...lower.filter((box) => (box.x + box.w) * scale / 100 > from).map((box) => box.y * scale / 100)), statusBottom(plain, scale) + below);
  const fitsBelow = (folded: readonly ShellRow[], from: number): boolean => !past(folded, 0, from) && !(title && past(folded, map.title.below + map.name.line + 2 * map.name.border, screen.w / 2));
  // 100% では、ずれたカードの右に置くと、中央より多くの線を隠す（P4-DSC-D-STATUS-LEFT-FULL）。寄せた行は箱に届かない: 折る幅の在る 100〜80% は箱の手前で折れ、70% から下は箱まで 1384px 以上空く
  if (lines && !(shifted && scale === 100)) {
    const folded = rowsAt(LAYOUT.status.foldLeft[scale] ?? Infinity), statusLeft = (left.x + left.w + (shifted ? shift : 0)) * scale / 100 + space.s4;
    if (fitsBelow(folded, statusLeft)) return { status: folded, statusLeft };
  }
  if (names.length === 0) return { status: plain, statusLeft: null };
  // 中央の行が、いちばん近い箱に届かない幅の上限
  const reach = 2 * Math.min(...names.map(({ x, w }) => Math.max(x - centre, centre - x - w))), folded = rowsAt(reach);
  return { status: fitsBelow(folded, (centre - reach / 2) * scale / 100) ? folded : plain, statusLeft: null }; // 入らなければ折らない（P4-DSC-D-STATUS-OVERFLOW、P4-RNB-AC05 (3)）
}

// ---- 覆われて暗いカードの、縦書きの名前の箱（P4-COVERED-NAME-001・P4-RIGHT-NAME-BOX-001）----
// 続く 2 桁の数字は 1 字分に横に並べる。高さの計算と描く所が同じ区切りを使う（描く側は token で見分ける）
const nameTexts = (name: string): ShellText[] => name.split(/(\d{2})/).filter((text) => text !== "").map((text) => ({ kind: "text", text, token: /^\d{2}$/.test(text) ? "name-digits" : null }));
// DOM では測らない。字の間は、2 桁の数字を 1 字と数えて、最後の字にも足す（P4-CVN-AC02 (3)）
const nameHeight = (texts: readonly ShellText[]): number => texts.flatMap(({ text, token }) => (token != null ? [LAYOUT.card.text] : [...text].map((char) => (char === " " ? LAYOUT.nameBox.blank : LAYOUT.card.text))))
  .reduce((sum, size) => sum + size + LAYOUT.letterSpacing * LAYOUT.card.text, 2 * (LAYOUT.space.s3 + LAYOUT.card.border));
// middle はカードのずらす前の場所（左の列、右の列の順で、列の中は上から）。covers は緊急地震速報のカードの全部と開いたカードで、手前に在るかを見ない（P4-CVN-D-COVER）
function nameBoxes(middle: readonly ShellMiddle[], layers: ShellLayerResult, covers: readonly ShellRect[], byId: ReadonlyMap<string, ShellCard>, scale: MapDisplayScale): ReadonlyMap<string, NonNullable<ShellDrawCard["nameBox"]>> {
  const boxes = new Map<string, NonNullable<ShellDrawCard["nameBox"]>>(), dark = new Set(layers.middle.filter((item) => item.dimmed).map((item) => item.id)), { shift, nameBox, space } = LAYOUT;
  let last = { column: "", name: "", free: 0 }; // 同じ列の前の箱。free は、その下端から空けた所
  for (const { id, column, rect } of middle) {
    const name = byId.get(id)?.coveredName;
    if (name == null || !dark.has(id)) continue;
    if (last.column !== column) last = { column, name: "", free: 0 }; else if (last.name === name) continue;
    const texts = nameTexts(name), h = nameHeight(texts), top = Math.min(...covers.filter((cover) => overlaps(cover, rect)).map((cover) => cover.y));
    const y = Math.max(last.free, Math.max(rect.y, top) + space.s4);
    boxes.set(id, { texts, rect: { x: column === "left" ? rect.x + rect.w + space.s4 : rect.x - shift + space.s4, y, w: nameBox.w, h } });
    last = { column, name, free: y + h + space.s4 };
  }
  // 画面の下の余白に掛かる箱は、掛からない所まで上げる。上の箱に当たれば、その箱も上げる（P4-CVN-AC02 (4)(5)）
  const area = columnBox("right", scale), bottom = area.y + area.h;
  let below = { column: "", limit: bottom };
  for (const { id, column } of [...middle].reverse()) {
    const box = boxes.get(id);
    if (box == null) continue;
    const y = Math.min(box.rect.y, (below.column === column ? below.limit : bottom) - box.rect.h);
    boxes.set(id, { ...box, rect: { ...box.rect, y } });
    below = { column, limit: y - space.s4 };
  }
  return boxes;
}

// ---- 新着（P4-SCENE-003）----
const rowPages = ({ pages }: ShellColumnPages): ShellFrame["rowPages"] => Object.fromEntries(pages.flatMap(({ cards }, page) => cards.flatMap(({ rows }) => rows.flatMap(({ id }) => (id == null ? [] : [[id, page] as const])))));
// 比べない組は入れない。ページの無い組は、行が在っても据え置く（P4-WNA-D-FREEZE）。同じ組の行が 2 つ在れば前の行で、重い段のカードが先に並ぶ
function groupPages({ pages }: ShellColumnPages, snapshot: DisplayWireSnapshot | null): ShellFrame["rowPages"] {
  const found = new Map<string, number>();
  for (const [page, { cards }] of pages.entries()) for (const { rows } of cards) for (const { arrival } of rows) for (const group of arrival?.groups ?? []) if (!found.has(group)) found.set(group, page);
  if (found.size === 0 || snapshot == null) return {};
  const warnings = warningsOf(snapshot);
  return Object.fromEntries([...found].filter(([group]) => !group.startsWith("warn:") || isCompared(warnings, group))); // 気象の可否は、気象と土砂災害の組だけに掛ける（P4-RVA-AC03 (3)・P4-HRC-AC05 (3)・P4-VCC-AC06 (3)）
}
const textIds = (rows: readonly ShellRow[]): string[] => rows.flatMap(({ texts }) => texts.flatMap((part) => (part.kind === "group" ? part.texts.flatMap(({ id }) => id ?? []) : [])));
// 津波の区域は、1 つの行の中の、その区域の字だけを明るくする（P4-TSA-AC06 (1)）
const litTexts = (row: ShellRow, lit: ReadonlySet<string>): ShellRow => (textIds([row]).some((id) => lit.has(id)) ? { ...row, texts: row.texts.map((part) => (part.kind === "group" ? { ...part, texts: part.texts.map((text) => (text.id != null && lit.has(text.id) ? { ...text, token: `${text.token}-lit` } : text)) } : part)) } : row);
// 明るい行は、行の class の鍵だけを替える。日付の区切りと小見出しも同じ行の中に在るので、明るくする範囲は index.html が地震 1 件分に絞る（P4-SC3-AC04 (1)）
function litRows(rows: readonly ShellRow[], lit: ReadonlySet<string>): readonly ShellRow[] {
  if (lit.size === 0) return rows;
  // 警報は、名前の在る行と同じ種別の並びの、このページの行の全部（P4-WNA-AC05 (1)）
  const sets = new Set(rows.flatMap(({ arrival }) => (arrival?.groups.some((group) => lit.has(group)) ? [arrival.set] : [])));
  return rows.map((row) => (row.id != null && lit.has(row.id) ? { ...row, token: "quake-row-lit" } : row.arrival != null && sets.has(row.arrival.set) ? { ...row, token: "warn-row-lit" } : litTexts(row, lit)));
}

export { arrangeFrame, fields, is, isString, list, oneOf, orNull, receiveShell, screenFrame, shellSync, tsunamiAreas };
export type { ShellArranged };
