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

// 字の幅（em）。書体は字ごとに幅が違い（BIZ UDPGothic）、DOM を測らないので、字の種類ごとの幅で折れる行の数を出す。
// 数字と空白は DS-GAP-09 の実測（30px で数字 22.80px〔「1」の 18.91px より広い方〕、半角の空白 10.02px、全角の空白 20.00px）。ほかの半角は DS-TYPE-16 の上界 0.8em。
// shortcut: 仮名 0.85em・約物 0.5em は字の種類ごとの実測が無く、DS-EEWS-19 の字の組（1 行・2 行）と DS-EEWS-06 の 508px に合う値。smoke の上限の場面で行からはみ出したら実測の表に替える
const glyph = (ch: string): number => (/[0-9]/.test(ch) ? 0.76 : ch === " " ? 0.334 : ch === "\u3000" ? 0.667 : /[\u0021-\u007e\uff61-\uff9f]/.test(ch) ? 0.8
  : /[、。，．・（）「」『』［］〔〕：；]/.test(ch) ? 0.5 : /[\u3041-\u30ff]/.test(ch) ? 0.85 : 1);
// 行の数は描画と同じ折り方で数える: body の keep-all で空白の所で折り、1 行に入らない語は字の途中で折る（overflow-wrap: anywhere）
function lines(text: string, size: number, width: number): number {
  let count = 1, used = 0;
  for (const word of text.split(/(?<= )/)) {
    const widths = [...word].map((ch) => glyph(ch) * size);
    if (used > 0 && used + widths.reduce((total, value) => total + value, 0) > width) { count++; used = 0; }
    for (const value of widths) { if (used > 0 && used + value > width) { count++; used = 0; } used += value; }
  }
  return count;
}

const text = (value: string, token: string | null = null): ShellPart => ({ kind: "text", text: value, token });
const group = (token: string, values: readonly [string, string | null][]): ShellPart => ({ kind: "group", token, texts: values.map(([value, inner]) => ({ kind: "text", text: value, token: inner })) });
const row = (height: number, token: string, texts: readonly ShellPart[], id: string | null = null): ShellRow => ({ id, height, token, texts, continuation: [] });
const pad = (height: number): ShellRow => row(Math.max(height, 0), "eew-pad", []);
const sum = (rows: readonly ShellRow[]): number => rows.reduce((total, item) => total + item.height, 0);

// 時刻の字は電文の字の時分秒（JST のまま）。読めなければ空
const clock = (raw: string | null, seconds = true): string => /T(\d\d:\d\d)(:\d\d)?/.exec(raw ?? "")?.slice(1, seconds ? 3 : 2).join("") ?? "";

// 段の札。to が over（10）なら from の段で 2 段、値が無いか不明・表外は破線の「不明」（DS-EEW-24、Q-EEW2-UNKNOWN-LEVEL-LABEL の仮の形）。
// 0 ちょうどは実線の枠の「0」（DS-EEW-20）。訓練は塗らず枠だけ（DS-EEW-19）
function chip(size: "large" | "mid" | "small" | "xs", from: DisplayLevel, to: DisplayLevel, training: boolean): ShellPart {
  const over = to === 10;
  const level = over ? from : to ?? from;
  if (level == null || level < 0 || level > 9) return group(`chip-${size}-pending`, [["不明", null]]);
  const kind = training && level > 0 ? "train" : SHADES[level];
  return over ? group(`chip-${size}-${kind}`, [[LABELS[level], "chip-top"], ["以上", "chip-over"]]) : group(`chip-${size}-${kind}`, [[LABELS[level], null]]);
}
const pending = (size: "large" | "mid" | "small" | "xs", label: string): ShellPart => group(`chip-${size}-pending`, [[label, null]]);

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

// 区域の行（DS-EEW-03・06〜08・20〜22・25・26）。札・区域名・時刻の列、cd があれば 2 行目。高さは行の間（gap）を含む
function areaRow(card: EewCard, item: EewAreaRow, id: string, gap: number, size: "small" | "xs"): ShellRow {
  const training = operationLabel(card) != null;
  const label = card.assumed && (item.ks === 0 || item.ks === 1) ? pending(size, "−") : chip(size, item.f, item.t, training);
  // 仮定震源要素の報は時刻の列を出さない。震源のある報で ks 9 の区域は列を空ける（P4-EEW2-D-PLUM-TIME-AT）
  const time = card.assumed ? null : item.ks === 9 ? "" : clock(item.at);
  // 区域名と cd は同じ列（札と時刻の列と行の中の間を除いた幅。震源のある報の大カードで 488−72−10−10−140 = 256、DS-EEW-26・DS-CSS-08）
  const width = INNER - E.chip[size].w - E.row - (time == null ? 0 : E.row + E.area.time);
  const name = nameOf(item.c);
  const cd = item.cd == null ? 0 : lines(item.cd.text, E.font.body, width);
  // 「以上」の 2 段の札は高さ 60（DS-INT-10。is-xs の 2 段は DS に無く、同じ高さを当てる）
  const chipHeight = label.kind === "group" && label.texts.length === 2 ? E.chip.small.tall : E.chip[size].h;
  const height = Math.max(chipHeight, (lines(name, E.font.body, width) + cd) * E.area.text);
  const texts: ShellPart[] = [label, group("eew-col", [[name, "eew-name"], ...(item.cd == null ? [] : [[item.cd.text, "eew-cd"] as [string, string]])])];
  if (time != null) texts.push(text(time, "eew-time"));
  return row(gap + height, "eew-area", texts, id);
}
// 区切り線の行（線と線の下の内側）
const rule = (big: boolean): ShellRow => row(E.rule.line + (big ? E.rule.big : E.rule.small), "eew-rule", []);

// 小さいカードは札・見出し・第N報の 1 行。大カードは見出しだけの行と、第N報（34px）と発表時刻（30px）の行（EewCard の preview。見出しと並べると「第N報・最終」が入らない）
function headRows(card: EewCard, height: number, big: boolean): ShellRow[] {
  const serial = card.final ? (big ? `第${card.serial}報・最終` : "最終報") : `第${card.serial}報`;
  if (big) return [row(height, "eew-head", [text(title(card), "eew-title-big")]), pad(E.big.gap),
    row(E.big.serial, "eew-cardhead", [text(serial, "eew-serial-big"), text(`${clock(card.reportTime)} 発表`, "eew-time-big")])];
  return [row(height, "eew-head", [group(`eq-${card.letter.toLowerCase()}`, [[card.letter, null]]), text(title(card), "eew-title"), text(serial, "eew-serial")])];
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
  const maxChip = chip(big ? "large" : "mid", card.max.f, card.max.t, training != null);
  const trainTexts = training == null ? [] : [text(training, "eew-train")];
  const head: ShellRow[] = [pad(size.top), ...headRows(card, size.head, big), pad(gap)];
  if (big) {
    // 大カードは「最大予測震度」の字の行（右端に「訓練」）、その下に札と地域（間 20px）（EewCard の preview:6・7・37、DS-EEW-19）
    const width = INNER - E.chip.large.w - E.big.maxGap;
    head.push(row(E.big.text, "eew-labelrow", [text("最大予測震度", "eew-label"), ...trainTexts]), pad(gap),
      row(Math.max(E.chip.large.h, E.big.place * lines(region, E.font.region, width)), "eew-maxrow", [maxChip, text(region, "eew-region")]));
  } else {
    // 小さいカードは札の横に「最大予測震度」と地域の字（34px）。最大予測震度のみの報は地域の代わりに場所の文で、無ければ詰める（EewCardSmall の preview:14〜19、DS-EEWS-06〜08）。
    // 「訓練」は「最大予測震度」の字の行の右端に入れ、地域の字は列の幅いっぱい（preview:163〜165）
    const place = card.detectOnly ? card.place?.text ?? null : region;
    const stack = group(training == null ? "eew-stack" : "eew-stack-train", [["最大予測震度", "eew-label"], ...(training == null ? [] : [[training, "eew-train"] as [string, string]]),
      ...(place == null ? [] : [[place, "eew-region-small"] as [string, string]])]);
    head.push(row(Math.max(E.chip.mid.h, E.small.text + (place == null ? 0 : E.small.region * lines(place, E.font.smallRegion, INNER - E.chip.mid.w - E.chip.gap))), "eew-maxrow", [maxChip, stack]));
  }
  // 最大予測震度のみの報の場所の文は、大カードでは札の下の行（DS-EEW-10）。無ければ詰める（DS-EEW-18、DS-EEWS-08）
  if (big && card.detectOnly && card.place != null) head.push(row(E.big.place * lines(card.place.text, E.font.region, INNER), "eew-line", [text(card.place.text, "eew-place")]));
  // 震源と M・深さ: 大カードは区切り線の下に 36px と 32px（EewCard の preview）、小さいカードは 30px の 2 行（DS-CSS-09）
  const md = magDepth(card);
  if (big) {
    head.push(pad(gap), rule(true), row(E.big.hypo * lines(hypoText(card), E.font.hypo, INNER), "eew-line", [text(hypoText(card), "eew-hypo-big")]));
    if (md != null) head.push(row(E.big.sub * lines(md, E.font.sub, INNER), "eew-line", [text(md, "eew-sub-big")]));
  } else {
    head.push(pad(gap), row(size.text * lines(hypoText(card), E.font.body, INNER), "eew-line", [text(hypoText(card), "eew-bold")]));
    if (md != null) head.push(pad(gap), row(size.text * lines(md, E.font.body, INNER), "eew-line", [text(md, "eew-bold")]));
  }
  // 一覧は大カードと 2 件のカードだけ（DS-EEWS-06・10）。最大予測震度のみの報は出さない（DS-EEW-11）。区域が無ければ見出しを空ける（DS-EEW-23）
  const listed = !card.detectOnly && shape !== 3;
  if (listed) head.push(pad(gap), rule(big), row(size.text, "eew-listhead", rows.length === 0 ? [] : [text(card.assumed ? "予測震度" : "予測震度と到達予想時刻", "eew-label")]));
  // 行の id は区域コード（同じ報の同じコードは wire が 1 行にまとめている）
  // 一覧の札は大カードが is-small（72×44）、2 件のカードが is-xs（64×40、EewCardSmall の preview:99）
  const areas = listed ? rows.map((item) => areaRow(card, item, `${cardId(card)}:${item.c}`, gap, big ? "small" : "xs")) : [];
  const footHeight = big ? E.big.text + E.big.bottom : E.at.line + E.at.bottom + E.line;
  const room = height - sum(head) - footHeight;
  const bodies = big ? pages(areas, room) : [fill(areas, room)];
  return bodies.map((body, index) => {
    const time = big ? "eew-time-big" : "eew-time";
    const mark: ShellPart[] = bodies.length < 2 ? [] : [text(`${index + 1}/${bodies.length}`, time),
      ...(bodies.length <= 16 ? [group("eew-dots", bodies.map((_, k): [string, string] => ["", k === index ? "eew-dot-on" : "eew-dot"]))] : [])];
    // 大カードの下の行はページの表示だけ（発表時刻は第N報の行）
    return [...head, ...body, pad(room - sum(body)), row(footHeight, "eew-foot", big ? mark : [text(`${clock(card.reportTime)} 発表`, time), ...mark])];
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
  const hypo = `震源 ${card.hypo?.text ?? ""}`;
  // 札「取消」の右の震源と元の報の発表時刻（.fx-quake-body）。大きい形は大カードの字（震源 36px、時刻 30px）、小さい形は 30px と 24px（DS-EEWS-18・23）
  const hypoLines = lines(hypo, one ? E.font.hypo : E.font.body, INNER - E.chip.mid.w - E.chip.gap);
  const atLine = one ? E.at.big : E.at.line;
  const time = one ? "eew-time-big" : "eew-time";
  const cancelHeight = Math.max(E.chip.mid.h, hypoLines * (one ? E.big.hypo : E.small.text) + E.stack + atLine);
  const words = card.cancel?.text?.text ?? "";
  // 見出しの行は札 A〜F（小さい形だけ）と見出しの字。報の番号は出さず、訓練の取消は右に「訓練」（DS-EEWS-18・21）
  const training = operationLabel(card);
  const headTexts: ShellPart[] = [...(one ? [] : [group(`eq-${card.letter.toLowerCase()}`, [[card.letter, null]])]), text(title(card), one ? "eew-title-big" : "eew-title"),
    ...(training == null ? [] : [text(training, "eew-train")])];
  return [pad(size.top), row(size.head, "eew-head", headTexts), pad(size.gap),
    row(cancelHeight, "eew-cancelrow", [group(`chip-mid-cancel`, [["取消", null]]), group("eew-stack", [[hypo, one ? "eew-hypo-big" : "eew-bold"], [`${clock(card.reportTime)} 発表`, time]])]),
    pad(size.gap), rule(one), row(E.small.text * lines(words, E.font.body, INNER), "eew-text", [text(words)]),
    pad(size.gap), row(atLine, "eew-at", [text(`${clock(card.cancel?.at ?? null, false)} 取消`, time)]), pad(size.bottom)];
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
