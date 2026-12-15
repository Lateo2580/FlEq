// P4-EEW-DISPLAY-002（E0 発注 1b）緊急地震速報のカードの source。wire の cards から 1 枚ずつ、場所（slot）つきの ShellCard を返す（P4-EEW2-AC08）。
// 行の字・token・高さは表 p4-eew-display-002-tables.md §4.1〜§4.4。高さは宣言し、DOM で測らない（P4-DS D-AC06）。
import type { DisplayLevel, EewAreaRow, EewCard } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardSource, ShellEewReport, ShellRow } from "../../../contracts/p4-display-shell.types";
import type { ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js";
import { LAYOUT } from "./tokens.js";

const E = LAYOUT.eewCard;
const LABELS = ["0", "1", "2", "3", "4", "5弱", "5強", "6弱", "6強", "7"];
const SHADES = ["zero", "i1", "i2", "i3", "i4", "i5m", "i5p", "i6m", "i6p", "i7"];
const INNER = LAYOUT.right.w - 2 * (E.padX + E.line);

// 字の幅の見積もり（em）。書体は字ごとに幅が違い（BIZ UDPGothic）、DOM を測らないので、字の種類ごとの幅で折れる行の数を出す。
// shortcut: 字の種類ごとの見積もりで、DS-EEWS-19 の 2 つの字の組（1 行・2 行）に合わせた値。Pi の段の実測で外れたら表に替える
const em = (text: string): number => [...text].reduce((sum, ch) => sum
  + (/[\u0020-\u007e]/.test(ch) ? 0.55 : /[、。，．・（）「」『』［］〔〕：；]/.test(ch) ? 0.5 : /[\u3041-\u30ff]/.test(ch) ? 0.85 : 1), 0);
const lines = (text: string, size: number, width: number): number => Math.max(1, Math.ceil((em(text) * size) / width));

const text = (value: string, token: string | null = null): ShellPart => ({ kind: "text", text: value, token });
const group = (token: string, values: readonly [string, string | null][]): ShellPart => ({ kind: "group", token, texts: values.map(([value, inner]) => ({ kind: "text", text: value, token: inner })) });
const row = (height: number, token: string, texts: readonly ShellPart[], id: string | null = null): ShellRow => ({ id, height, token, texts, continuation: [] });
const pad = (height: number): ShellRow => row(Math.max(height, 0), "eew-pad", []);
const sum = (rows: readonly ShellRow[]): number => rows.reduce((total, item) => total + item.height, 0);

// 時刻の字は電文の字の時分秒（JST のまま）。読めなければ空
const clock = (raw: string | null, seconds = true): string => /T(\d\d:\d\d)(:\d\d)?/.exec(raw ?? "")?.slice(1, seconds ? 3 : 2).join("") ?? "";

// 段の札。to が over（10）なら from の段で 2 段、値が無いか不明・表外は破線の「不明」（DS-EEW-24、Q-EEW2-UNKNOWN-LEVEL-LABEL の仮の形）。
// 0 ちょうどは実線の枠の「0」（DS-EEW-20）。訓練は塗らず枠だけ（DS-EEW-19）
function chip(size: "large" | "mid" | "small", from: DisplayLevel, to: DisplayLevel, training: boolean): ShellPart {
  const over = to === 10;
  const level = over ? from : to ?? from;
  if (level == null || level < 0 || level > 9) return group(`chip-${size}-pending`, [["不明", null]]);
  const kind = training && level > 0 ? "train" : SHADES[level];
  return over ? group(`chip-${size}-${kind}`, [[LABELS[level], "chip-top"], ["以上", "chip-over"]]) : group(`chip-${size}-${kind}`, [[LABELS[level], null]]);
}
const pending = (size: "large" | "mid" | "small", label: string): ShellPart => group(`chip-${size}-pending`, [[label, null]]);

// 強い順（「以上」は下の段、DS-EEW-09・13）。同じ段は電文の順
const strength = (item: EewAreaRow): number => (item.t === 10 ? item.f ?? -3 : item.t ?? item.f ?? -3);
const strongFirst = (rows: readonly EewAreaRow[]): EewAreaRow[] => rows.map((item, index) => ({ item, index }))
  .sort((a, b) => strength(b.item) - strength(a.item) || a.index - b.index).map(({ item }) => item);
const nameOf = (code: string): string => areaName("forecastLocalE", code) ?? code;

const title = (card: EewCard): string => (card.warning ? "緊急地震速報（警報）" : "緊急地震速報（予報）");
const operationLabel = (card: EewCard): string | null => (card.operation === "training" ? "訓練" : card.operation === "test" ? "試験" : null);
const hypoText = (card: EewCard): string => (card.assumed || card.detectOnly ? "震源は調査中です" : `震源 ${card.hypo?.text ?? ""}`);
function magDepth(card: EewCard): string | null {
  if (card.assumed || card.detectOnly) return null;
  const mag = card.mag == null ? null : /^\d/.test(card.mag.v) ? `M${card.mag.v}` : card.mag.desc ?? card.mag.v;
  // 深さは座標の字の高さ（m、下向きが負）を km に（例 −40000 → 40km）。数でなければ説明の字
  const meters = card.depth == null ? NaN : Number(card.depth.v);
  const depth = card.depth == null ? null : Number.isFinite(meters) ? `深さ ${Math.round(Math.abs(meters) / 1000)}km` : card.depth.desc ?? card.depth.v;
  return mag == null && depth == null ? null : [mag, depth].filter((item) => item != null).join(" ");
}
const reportOf = (card: EewCard): ShellEewReport => (card.cancel != null ? "cancel" : card.warning ? "warning" : "forecast");
const frameToken = (card: EewCard, size: "big" | "small"): string =>
  `eew-${size}${card.cancel != null ? "-cancel" : operationLabel(card) != null ? "-train" : card.warning ? "" : "-forecast"}`;

// 区域の行（DS-EEW-03・06〜08・20〜22・25・26）。札・区域名・時刻の列、cd があれば 2 行目。高さは行の間を含む
function areaRow(card: EewCard, item: EewAreaRow, id: string): ShellRow {
  const training = operationLabel(card) != null;
  const label = card.assumed && (item.ks === 0 || item.ks === 1) ? pending("small", "−") : chip("small", item.f, item.t, training);
  // 仮定震源要素の報は時刻の列を出さない。震源のある報で ks 9 の区域は列を空ける（P4-EEW2-D-PLUM-TIME-AT）
  const time = card.assumed ? null : item.ks === 9 ? "" : clock(item.at);
  const nameWidth = INNER - E.chip.small.w - E.chip.gap - (time == null ? 0 : E.area.time);
  const name = nameOf(item.c);
  const cd = item.cd == null ? 0 : lines(item.cd.text, E.font.body, INNER - E.chip.small.w - E.chip.gap);
  const height = Math.max(E.area.row, (lines(name, E.font.body, nameWidth) + cd) * E.area.text);
  const texts: ShellPart[] = [label, group("eew-col", [[name, "eew-name"], ...(item.cd == null ? [] : [[item.cd.text, "eew-cd"] as [string, string]])])];
  if (time != null) texts.push(text(time, "eew-time"));
  return row(E.area.gap + height, "eew-area", texts, id);
}

function headRow(card: EewCard, height: number, big: boolean): ShellRow {
  const serial = card.final ? (big ? `第${card.serial}報・最終` : "最終報") : `第${card.serial}報`;
  const texts: ShellPart[] = big ? [] : [group(`eq-${card.letter.toLowerCase()}`, [[card.letter, null]])];
  texts.push(text(title(card), big ? "eew-title-big" : "eew-title"), text(serial, "eew-serial"));
  return row(height, "eew-head", texts);
}

// 生きているカード（大・2 件・3 件以上）。発表時刻の行をカードの下端に置き、一覧との間を詰め物で埋める。
// 大カードは入らない区域の行を次のページへ（DS-EEW-13）、2 件のカードは入るだけ（最後の行の下端が発表時刻の行の上端より上か同じ、DS-EEWS-10）
function liveRows(card: EewCard, height: number, shape: 1 | 2 | 3): ShellRow[][] {
  const big = shape === 1;
  const size = big ? E.big : E.small;
  const gap = shape === 2 ? E.small.twoGap : size.gap;
  const training = operationLabel(card);
  const rows = "rows" in card ? strongFirst(card.rows) : card.top ?? [];
  const minis = "mini" in card ? [...card.mini].sort((a, b) => ((b[1] ?? -3) % 10) - ((a[1] ?? -3) % 10)) : [];
  // 地域は最大予測震度の区域の名前（いちばん強い行）。区域が無ければ空ける（DS-EEW-23）
  const region = card.detectOnly ? "" : rows[0] != null ? nameOf(rows[0].c) : minis[0] != null ? nameOf(minis[0][0]) : "";
  const maxTexts: ShellPart[] = [chip(big ? "large" : "mid", card.max.f, card.max.t, training != null)];
  if (big || card.detectOnly) maxTexts.push(group("eew-stack", [["最大予測震度", "eew-label"], [card.detectOnly && !big ? card.place?.text ?? "" : region, big ? "eew-region" : "eew-region-small"]]));
  else maxTexts.push(text(region, "eew-region-small"));
  if (training != null) maxTexts.push(text(training, "eew-train"));
  const head: ShellRow[] = [pad(size.top), headRow(card, size.head, big), pad(gap), row(size.max, "eew-maxrow", maxTexts)];
  // 最大予測震度のみの報の場所の文は、大カードでは札の下の行（DS-EEW-10）。無ければ詰める（DS-EEW-18、DS-EEWS-08）
  if (big && card.detectOnly && card.place != null) head.push(row(E.big.place * lines(card.place.text, E.font.region, INNER), "eew-line", [text(card.place.text, "eew-place")]));
  head.push(pad(gap), row(size.text * lines(hypoText(card), E.font.body, INNER), "eew-line", [text(hypoText(card), "eew-bold")]));
  const md = magDepth(card);
  if (md != null) head.push(pad(gap), row(size.text, "eew-line", [text(md, "eew-bold")]));
  // 一覧は大カードと 2 件のカードだけ（DS-EEWS-06・10）。最大予測震度のみの報は出さない（DS-EEW-11）。区域が無ければ見出しを空ける（DS-EEW-23）
  const listed = !card.detectOnly && shape !== 3;
  if (listed) head.push(pad(gap), row(size.text, "eew-listhead", rows.length === 0 ? [] : [text(card.assumed ? "予測震度" : "予測震度と到達予想時刻", "eew-label")]));
  // 行の id は区域コード（同じ報の同じコードは wire が 1 行にまとめている）
  const areas = listed ? rows.map((item) => areaRow(card, item, `${cardId(card)}:${item.c}`)) : [];
  const footHeight = big ? E.big.text + E.big.bottom : E.at.line + E.at.bottom + E.line;
  const room = height - sum(head) - footHeight;
  const bodies = big ? pages(areas, room) : [fill(areas, room)];
  return bodies.map((body, index) => {
    const mark: ShellPart[] = bodies.length < 2 ? [] : [text(`${index + 1}/${bodies.length}`, "eew-time"),
      ...(bodies.length <= 16 ? [group("eew-dots", bodies.map((_, k): [string, string] => ["", k === index ? "eew-dot-on" : "eew-dot"]))] : [])];
    return [...head, ...body, pad(room - sum(body)), row(footHeight, "eew-foot", [text(`${clock(card.reportTime)} 発表`, "eew-time"), ...mark])];
  });
}

// 入るだけ載せる（最後の行の下端が上限より上か同じ、DS-EEWS-10）
function fill(rows: readonly ShellRow[], room: number): ShellRow[] {
  const kept: ShellRow[] = [];
  let used = 0;
  for (const item of rows) { if (used + item.height > room) break; kept.push(item); used += item.height; }
  return kept;
}
// 大カードのページ: 入らない行を次のページへ（DS-EEW-13）
function pages(rows: readonly ShellRow[], room: number): ShellRow[][] {
  const result: ShellRow[][] = [[]];
  let used = 0;
  for (const item of rows) {
    if (used + item.height > room && result[result.length - 1].length > 0) { result.push([]); used = 0; }
    result[result.length - 1].push(item);
    used += item.height;
  }
  return result;
}

// 取消のカード（DS-EEWS-18・23）。高さは中身（P4-EEW2-D-CANCEL-ONE-HEIGHT）。one は札 A〜F を出さない（Q-EEW2-CANCEL-FORM-OPEN の仮の形）
function cancelRows(card: EewCard, one: boolean): ShellRow[] {
  const size = one ? E.big : E.small;
  const hypoSize = one ? E.font.hypo : E.font.body;
  const hypo = `震源 ${card.hypo?.text ?? ""}`;
  const right = INNER - E.chip.mid.w - E.chip.gap;
  const cancelHeight = Math.max(E.chip.mid.h, lines(hypo, hypoSize, right) * (one ? E.big.hypo : E.small.text) + E.at.line);
  const words = card.cancel?.text?.text ?? "";
  // 見出しの行は札 A〜F（小さい形だけ）と見出しの字。報の番号は出さず、訓練の取消は右に「訓練」（DS-EEWS-18・21）
  const training = operationLabel(card);
  const headTexts: ShellPart[] = [...(one ? [] : [group(`eq-${card.letter.toLowerCase()}`, [[card.letter, null]])]), text(title(card), one ? "eew-title-big" : "eew-title"),
    ...(training == null ? [] : [text(training, "eew-train")])];
  return [pad(size.top), row(size.head, "eew-head", headTexts), pad(size.gap),
    row(cancelHeight, "eew-cancelrow", [group(`chip-mid-cancel`, [["取消", null]]), group("eew-stack", [[hypo, one ? "eew-hypo-big" : "eew-bold"], [`${clock(card.reportTime)} 発表`, "eew-time"]])]),
    row(E.rule, "eew-rule", []), row(E.small.text * lines(words, E.font.body, INNER), "eew-text", [text(words)]),
    row(E.at.line, "eew-at", [text(`${clock(card.cancel?.at ?? null, false)} 取消`, "eew-time")]), pad(size.bottom)];
}

// カードの id は運用の区分と EventID（続報で変わらず、訓練と通常で重ならない。sync の組が報ごとに変わらないため）
const cardId = (card: EewCard): string => `eew:${card.operation}:${card.eventId}`;

const eewCards: ShellCardSource = (snapshot) => {
  const cards = snapshot.current.eew.wire.cards;
  const shape = cards.length === 1 ? 1 : cards.length === 2 ? 2 : 3;
  return cards.map((card): ShellCard => {
    const slot = card.slot.column === "right" ? card.slot.row : 3 + card.slot.row;
    const base = { id: cardId(card), column: card.slot.column, place: 0, take: 0, slot, mayHide: false, report: reportOf(card), forms: [], opened: null };
    if (card.cancel != null) {
      const rows = cancelRows(card, card.cancel.form === "one");
      return { ...base, token: frameToken(card, card.cancel.form === "one" ? "big" : "small"), inner: [rows], cancelHeight: sum(rows) };
    }
    const [first, ...rest] = liveRows(card, shape === 1 ? LAYOUT.eew.one.h : shape === 2 ? LAYOUT.eew.two.h : LAYOUT.eew.small.h, shape);
    return { ...base, token: frameToken(card, shape === 1 ? "big" : "small"), inner: [first, ...rest], cancelHeight: null };
  });
};

export { eewCards };
