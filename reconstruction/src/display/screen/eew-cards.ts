// P4-EEW-DISPLAY-002（E0 発注 1b）緊急地震速報のカードの source。wire の cards から 1 枚ずつ、場所（slot）つきの ShellCard を返す（P4-EEW2-AC08）。
// 行の字・token・高さは表 p4-eew-display-002-tables.md §4.1〜§4.4。高さは宣言し、DOM で測らない（P4-DS D-AC06）。
import type { DisplayLevel, DisplayWireSnapshot, EewAreaRow, EewCard, EewMini } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardForm, ShellCardSource, ShellEewReport, ShellRow } from "../../../contracts/p4-display-shell.types";
import type { ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js";
import { formatJstTime } from "./time.js"; import { DRILL_PLACE, eewSlots, scaleOf } from "./layout.js"; import { LAYOUT } from "./tokens.js";

const E = LAYOUT.eewCard;
const LABELS = ["0", "1", "2", "3", "4", "5弱", "5強", "6弱", "6強", "7"];
const SHADES = ["zero", "i1", "i2", "i3", "i4", "i5m", "i5p", "i6m", "i6p", "i7"];
const INNER = LAYOUT.right.w - 2 * (E.padX + E.line);

// 字の幅（em）。書体は字ごとに幅が違い（BIZ UDPGothic）、DOM を測らないので、字の幅から行を決める。
// 量り方: 本物の書体（OFL の file）を Mac mini の Chrome に FontFace で入れ、2D の measureText（100px）で 1 字・1 文ずつ量った（2026-12-15）。
// 字の決まった文はその幅（[400, 700]、小数 4 桁で切り上げ）。smoke が同じ書体で量り直し、表の値が実の幅以上かを確かめる
type Weight = 400 | 700; const fits = (width: number, limit: number): boolean => Math.round(width * 1000) <= Math.round(limit * 1000); // 字の幅の和は、丸め誤差でちょうどの幅を越える（8×28.8＋27.6 が 258.00000000000006）。1/1000px に丸めて比べる（P4-EEWC-AC07）
const FIXED: ReadonlyMap<string, readonly [number, number]> = new Map<string, readonly [number, number]>([
  ["緊急地震速報（警報）", [9, 9]], ["緊急地震速報（予報）", [9, 9]], ["訓練", [2, 2]], ["試験", [2, 2]], ["最大予測震度", [6, 6]],
  ["予測震度と到達予想時刻", [10.94, 10.96]], ["予測震度", [4, 4]], ["震源は調査中です", [7.9205, 7.9703]], ["最終報", [3, 3]],
  ["取消", [2, 2]], ["以上", [2, 2]], ["不明", [2, 2]], ["−", [0.8399, 0.8399]],
  // 取消の電文の字（見出し、空なら本文。気象庁のサンプル 37_01_03・77_01_33 の字）
  ["緊急地震速報（警報）を取り消します。", [16.2002, 16.3003]], ["先ほどの、緊急地震速報（警報）を取り消します。", [20.7706, 20.9004]],
  ["先ほどの、緊急地震速報（地震動予報）を取り消します。", [23.7706, 23.9004]],
]);
// 字の変わる文は、字の種類ごとの最大（400 と 700 の大きい方）で見積もる。同じ量り方で U+0021〜007E・U+3041〜30FF・U+FF01〜FF9F・U+4E00〜9FFF を全部量った最大:
// 数字 0.7598、半角の空白 0.3335、全角の空白 0.6665、英小文字 0.96（700 の m）、下の約物 0.6001、ほか（英大文字・記号・仮名・全角・漢字）1.0。
// shortcut: U+302E・U+302F（1.6em）は電文に出ない字として 1.0 で数える。出る字の組が変われば量り直す
const glyph = (ch: string): number => (/[0-9]/.test(ch) ? 0.76 : ch === " " ? 0.334 : ch === "\u3000" ? 0.667 : /[a-z]/.test(ch) ? 0.96
  : /[、。，．・（）「」『』［］〔〕：；]/.test(ch) ? 0.601 : 1);
// 行はここで決め、改行でつないで渡す。画面は折らない（P4-EEWL-AC01）: 折り方が 2 つあると、画面だけが折る字で最後の行が切れる。空白か閉じる約物の後と、始めの括弧の前で折る（P4-EEWL-AC03）。
// どちらの式も空白を次の字の頭に付けて切り出す（行の頭の空白だけを落とせば済む）。PIECES は 1 行に入らない語を分ける形で、約物 3 字までを前の字から離さない。幅には字の間を全部の字に足す。CSS は行の最後の字の後ろにも入れる（P4-LS-D-LAST-CHAR）
const BREAKS = /(?<![ \u3000])(?=[ \u3000]+[^ \u3000、。，．・）」』］〕！？])|(?<=[、。，．・）」』］〕！？])(?![ \u3000、。，．・）」』］〕！？])|(?<![ \u3000（「『［〔])(?=[（「『［〔])/;
const PIECES = /[ \u3000]*[^ \u3000](?:[ \u3000]*[、。，．・）」』］〕！？]){0,3}/gu;
function lines(text: string, size: number, width: number, weight: Weight): string[] {
  const clean = text.replace(/[\t-\r \u0085\u2028\u2029]+/g, " ").replace(/^[ \u3000]+|(?<![ \u3000])[ \u3000]+$/g, ""); // 改行をそのまま渡すと計算に無い行が増える（P4-EEWL-AC02）
  if (fits(((FIXED.get(clean)?.[weight === 400 ? 0 : 1] ?? Infinity) + LAYOUT.letterSpacing * [...clean].length) * size, width)) return [clean];
  const end = (from: number, part: string): number => [...(from > 0 ? part : part.replace(/^[ \u3000]+/, ""))].reduce((total, ch) => total + (glyph(ch) + LAYOUT.letterSpacing) * size, from);
  const split = (part: string, finer: RegExp): string[] => (fits(end(0, part), width) ? [part] : part.match(finer) ?? []);
  const rows = [""]; let used = 0;
  for (const word of clean.split(BREAKS)) for (const [index, piece] of split(word, PIECES).flatMap((part) => split(part, /[ \u3000]*[^ \u3000]/gu)).entries()) {
    if (used > 0 && !fits(end(used, index === 0 ? word : piece), width)) { rows.push(""); used = 0; } // 語の全体が行の残りに入らなければ、新しい行から始める
    rows[rows.length - 1] += piece; used = end(used, piece);
  }
  return rows.map((line) => line.replace(/^[ \u3000]+/, ""));
}

// 置き場に入らない字は、行の数に上限を置き、超えた分を「…」で切る（作者の裁定 2026-12-15 夜、e0-left-clock の問い 2 A）。
// 字の行は字・大きさ・幅・太さと、行の数から行の高さを出す関数。count は上限で減らす
type Words = { text: string; size: number; width: number; weight: Weight; count: number; height: (count: number) => number };
const words = (text: string, size: number, width: number, weight: Weight, height: (count: number) => number): Words =>
  ({ text, size, width, weight, height, count: lines(text, size, width, weight).length });
// shortcut: 字の数の 2 乗（cutText の上限 192 byte で漢字 64 字・英字 192 字まで）。字が長くなれば二分探しにする
function shown(item: Words): string {
  const chars = [...item.text];
  let rows = lines(item.text, item.size, item.width, item.weight);
  for (let k = chars.length - 1; rows.length > item.count && k >= 0; k--) rows = lines(`${chars.slice(0, k).join("")}…`, item.size, item.width, item.weight);
  return rows.join("\n");
}
// 組んだ行の高さの和が limit を越えたら、字の行の数を多い物から 1 行ずつ減らして（同じ数なら後の字から）組み直す。1 行より減らさない。
// 発表時刻と取消の時刻の行は字の行に入れないので、必ず残る（作者の裁定 2026-12-15 夜「発表時刻は必ず残す」）
function fitted(build: () => ShellRow[], items: readonly (Words | null)[], limit: number): ShellRow[] {
  const rows = build();
  const list = items.filter((item): item is Words => item != null);
  let excess = sum(rows) - limit;
  if (excess <= 0 || list.length === 0) return rows;
  while (excess > 0) {
    const most = list.reduce((a, b) => (b.count >= a.count ? b : a));
    if (most.count <= 1) break;
    excess -= most.height(most.count) - most.height(most.count - 1);
    most.count--;
  }
  return build();
}

const text = (value: string, token: string | null = null): ShellPart => ({ kind: "text", text: value, token });
const group = (token: string, values: readonly [string, string | null][]): ShellPart => ({ kind: "group", token, texts: values.map(([value, inner]) => ({ kind: "text", text: value, token: inner })) });
const row = (height: number, token: string, texts: readonly ShellPart[], id: string | null = null): ShellRow => ({ id, height, token, texts, continuation: [] });
const pad = (height: number): ShellRow => row(Math.max(height, 0), "eew-pad", []);
const sum = (rows: readonly ShellRow[]): number => rows.reduce((total, item) => total + item.height, 0);

// 時刻の字は日本時間の時分秒。時刻が無いか、範囲の外（99:99:99）で読めなければ空
const clock = (raw: string | null, seconds = true): string => formatJstTime(raw, seconds ? "second" : "minute").replace("時刻不明", "");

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

// 仮定震源要素の報で、予測震度の札を「−」にする区域
const isDashed = (card: EewCard, item: EewAreaRow): boolean => card.assumed && (item.ks === 0 || item.ks === 1);
// 設定した地域の行。全部の区域の行があればそこから、無ければ届いた欄から引く。枚数では決めない（P4-EHR-AC02 (0)）
const homeItemOf = (card: EewCard, homeCode: string | null): EewAreaRow | undefined => ("rows" in card ? card.rows.find((item) => item.c === homeCode) : card.home);
// 区域の札とその高さ、到達予想時刻の字。一覧の行と「設定した地域」の欄が同じ決まりで出す
function areaParts(card: EewCard, item: EewAreaRow, size: "small" | "xs"): Readonly<{ label: ShellPart; chipHeight: number; time: string | null }> {
  const label = isDashed(card, item) ? pending(size, "−") : chip(size, item.f, item.t, operationLabel(card) != null);
  // 「以上」の 2 段の札は高さ 60（DS-INT-10。is-xs の 2 段は DS に無く、同じ高さを当てる）
  const chipHeight = label.kind === "group" && label.texts.length === 2 ? E.chip.small.tall : E.chip[size].h;
  // 仮定震源要素の報は時刻の列を出さない。震源のある報でも、ks 9 の区域と、時刻が無いか読めない区域は出さない（P4-EEW2-D-PLUM-TIME-AT）
  return { label, chipHeight, time: card.assumed || item.ks === 9 ? null : clock(item.at) || null };
}
// 「設定した地域」の欄の行（P4-EHR-AC02、P4-EHR-D-GAP・D-NOT-FIT）。前後の間を含む。1 件は区切り線つきの 2 行、2 件は 2 行（時刻も Condition も無ければ 1 行）、3 件以上は 1 行で時刻も Condition も出さない
function homeRows(card: EewCard, item: EewAreaRow, shape: 1 | 2 | 3): ShellRow[] {
  const mark = "設定した地域", big = shape === 1, { label, chipHeight, time } = areaParts(card, item, big ? "small" : "xs");
  const over = chipHeight === E.chip.small.tall, markWidth = mark.length * (1 + LAYOUT.letterSpacing) * E.font.body;
  const oneLine = (value: string, size: number, width: number, weight: Weight): string => shown({ ...words(value, size, width, weight, () => 0), count: 1 });
  const around = pad(over ? E.home.over : shape === 2 ? E.home.two : E.home.small), name = nameOf(item.c);
  if (shape === 3 || !big && time == null && item.cd == null)
    return [around, row(chipHeight, "eew-home-main", [text(mark, "eew-label"), label, text(oneLine(name, E.font.body, INNER - markWidth - E.chip.xs.w - 2 * E.row, 700), "eew-name")]), around];
  const gap = big ? E.home.gap : E.row, nameSize = big ? E.font.smallRegion : E.font.body, width = INNER - E.chip[big ? "small" : "xs"].w - gap;
  const beside = time != null && lines(name, nameSize, width - gap - E.area.time, 700).length === 1; // 時刻は名前と 1 行に並ばなければ 1 行目の右端。Condition はそこが空いている時だけ（P4-SHA-AC02）
  const right = time != null && !beside ? [text(time, "eew-time")] : item.cd == null ? [] : [text(oneLine(item.cd.text, E.font.body, INNER - markWidth - E.row, 400), "eew-cd")];
  const main = row(chipHeight, "eew-home-main", [label, text(oneLine(name, nameSize, width, 700), "eew-name"), ...(beside ? [text(time, "eew-time")] : [])]);
  const top = row(E.small.text, "eew-home", [text(mark, "eew-label"), ...right]);
  return big ? [pad(E.big.gap), rule(true), top, pad(E.home.line), main] : [around, top, main, around];
}
// 区域の行（DS-EEW-03・06〜08・20〜22・25・26）。札・区域名・時刻の列、cd があれば 2 行目。高さは行の間（gap）を含む。
// 一覧の置き場（room）に入らない cd は行の数を減らして「…」で切る（問い 2 A。区域名は切らない。切らないと 2 件のカードは一覧が 1 行も出ない）。room が null なら、見出しの下に残す高さを数えるための行
function areaRow(card: EewCard, item: EewAreaRow, id: string, gap: number, size: "small" | "xs", room: number | null): ShellRow {
  const { label, chipHeight, time } = areaParts(card, item, size);
  // 区域名と cd は同じ列（札と時刻の列と行の中の間を除いた幅。震源のある報の大カードで 488−72−10−10−146 = 250、DS-EEW-26・DS-CSS-08）。時刻の無い行は空いた列まで使う（P4-EEWC-AC01）。残す高さは列のある幅で数える。広い幅で数えると見出しの行が増え、区域が次のページへ押し出される（P4-EEWC-D-RESERVE）
  const width = INNER - E.chip[size].w - E.row - (card.assumed || (time == null && room != null) ? 0 : E.row + E.area.time);
  const name = nameOf(item.c);
  const nameLines = lines(name, E.font.body, width, 700); // 区域名は切らないので shown を通さない
  const height = (count: number) => gap + Math.max(chipHeight, (nameLines.length + count) * E.area.text);
  const cd = item.cd == null ? null : words(item.cd.text, E.font.body, width, 400, height);
  if (cd != null) while (cd.count > 1 && cd.height(cd.count) > (room ?? 0)) cd.count--;
  const texts: ShellPart[] = [label, group("eew-col", [[nameLines.join("\n"), "eew-name"], ...(cd == null ? [] : [[shown(cd), "eew-cd"] as [string, string]])])];
  if (time != null) texts.push(text(time, "eew-time"));
  return row(height(cd?.count ?? 0), "eew-area", texts, id);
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

// 段の表示の字を数で持つ（「以上」は ＋10、最小の欄 EewMini と同じ形）。不明・表外は null
function stage(from: DisplayLevel, to: DisplayLevel): number | null {
  const level = to === 10 ? from : to ?? from;
  return level == null || level < 0 || level > 9 ? null : to === 10 ? level + 10 : level;
}
// 下げたカードを戻す比べに使う、「設定した地域」の欄の札の段（「以上」は下の段）。欄が無い・札が「−」か「不明」・取消は段なしで、欄を付けない（P4-EHR-D-LEVEL）
function homeLevelOf(card: EewCard, homeCode: string | null): Pick<ShellCard, "homeLevel"> {
  const item = card.cancel != null || homeCode == null ? undefined : homeItemOf(card, homeCode), level = item == null || isDashed(card, item) ? null : stage(item.f, item.t);
  return level == null ? {} : { homeLevel: level % 10 };
}
// 区域の表に無い区域がある報の印の [字, token]（P4-EUA-AC03）。2 枚以上のカードは行が狭く、訓練・試験の報と 100 以上では件数が入らない
function unknownMark(card: EewCard, big: boolean): [string, string] | null {
  const count = card.unknownAreas;
  if (count === 0) return null;
  if (!big && operationLabel(card) != null) return ["不明", "eew-unknown-bare"];
  if (!big && count > 99) return ["区域不明", "eew-unknown"];
  return count < 10 ? [`区域不明 ${count}`, "eew-unknown"] : [`区域不明${count}`, "eew-unknown-tight"];
}

// 生きているカード（大・2 件・3 件以上）。小さいカードの発表時刻は右下の行。2 件の形で一覧のある報は、字が 1 行に並べば M と深さの行（無ければ震源の行）の右に置き、一覧を下の空きの上まで使う（P4-ETL-AC01）。
// 大カードは入らない区域の行を次のページへ（DS-EEW-13）、2 件のカードは入るだけ（DS-EEWS-10・48）
function liveRows(card: EewCard, height: number, shape: 1 | 2 | 3, homeCode: string | null): ShellRow[][] {
  const big = shape === 1;
  const size = big ? E.big : E.small;
  const gap = shape === 2 ? E.small.twoGap : size.gap;
  const training = operationLabel(card);
  const homeItem = homeItemOf(card, homeCode), home = homeItem == null ? null : homeRows(card, homeItem, shape);
  const rows = "rows" in card ? strongFirst(card.rows) : card.top ?? [];
  const minis = "mini" in card ? [...card.mini].sort((a, b) => ((b[1] ?? -3) % 10) - ((a[1] ?? -3) % 10)) : [];
  // 地域は、最大予測震度と同じ字になる区域のうち電文で先の物の名前（P4-EUA-AC02）。top は 23 行で切れているので、全部の区域から探す。
  // 無いとき、表に無い区域がある報は別の区域の名前を出さずに空け、ほかはいちばん強い行の名前。区域が無ければ空ける（DS-EEW-23）
  const areaStages: readonly EewMini[] = "rows" in card ? card.rows.map((item) => [item.c, stage(item.f, item.t)]) : card.mini;
  const maxStage = stage(card.max.f, card.max.t);
  const maxCode = (maxStage == null ? null : areaStages.find(([, level]) => level === maxStage)?.[0])
    ?? (card.unknownAreas > 0 ? null : rows[0]?.c ?? minis[0]?.[0]);
  const region = card.detectOnly || maxCode == null ? "" : nameOf(maxCode);
  const maxChip = chip(big ? "large" : "mid", card.max.f, card.max.t, training != null);
  // 「最大予測震度」の字の行。印は「訓練」の左（DS-EEW-19・29）
  const unknown = unknownMark(card, big);
  const labels: [string, string][] = [["最大予測震度", "eew-label"]];
  if (unknown != null) labels.push(unknown);
  if (training != null) labels.push([training, "eew-train"]);
  // 字の行（置き場に入らなければ上限で減らす物）: 地域か場所の文、大カードの場所の文、震源、M・深さ
  // 小さいカードの地域の字は札の横の列の幅いっぱい（preview:163〜165）。最大予測震度のみの報は地域の代わりに場所の文で、無ければ詰める（EewCardSmall の preview:14〜19、DS-EEWS-06〜08）
  const place = big ? region : card.detectOnly ? card.place?.text ?? null : region;
  const maxWords = place == null ? null : big
    ? words(place, E.font.region, INNER - E.chip.large.w - E.big.maxGap, 700, (count) => Math.max(E.chip.large.h, E.big.place * count))
    : words(place, E.font.smallRegion, INNER - E.chip.mid.w - E.chip.gap, 700, (count) => Math.max(E.chip.mid.h, E.small.text + E.small.region * count));
  // 最大予測震度のみの報の場所の文は、大カードでは札の下の行（DS-EEW-10）。無ければ詰める（DS-EEW-18、DS-EEWS-08）
  const placeWords = big && card.detectOnly && card.place != null ? words(card.place.text, E.font.region, INNER, 700, (count) => E.big.place * count) : null;
  // 震源と M・深さ: 大カードは区切り線の下に 36px と 32px（EewCard の preview）、小さいカードは 30px の 2 行（DS-CSS-09）
  const md = magDepth(card);
  const hypoWords = big ? words(hypoText(card), E.font.hypo, INNER, 700, (count) => E.big.hypo * count) : words(hypoText(card), E.font.body, INNER, 700, (count) => size.text * count);
  const timed = home != null && !big, besideWidth = INNER - E.at.w - E.row; // 欄のある小さいカードは、発表時刻をいつもその行の右に置く（P4-EHR-D-SMALL-TIME）
  const mdWords = md == null ? null : big ? words(md, E.font.sub, INNER, 400, (count) => E.big.sub * count) : words(md, E.font.body, INNER, 700, (count) => size.text * count);
  const listed = !card.detectOnly && shape !== 3;
  const issued = clock(card.reportTime), issuedText = issued === "" ? [] : [text(`${issued} 発表`, "eew-time")], beside = mdWords ?? hypoWords;
  if (timed) { beside.width = besideWidth; beside.count = 1; }
  let moved = timed; // 発表時刻を beside の行の右へ移したか。欄の無いカードは、見出しの行の数を先に決めてから決める（P4-ETL-D-LONG-TEXT）
  const buildHead = (): ShellRow[] => {
    const head: ShellRow[] = [pad(size.top), ...headRows(card, size.head, big), pad(gap)];
    if (big && maxWords != null) {
      // 大カードは「最大予測震度」の字の行（右端に印と「訓練」）、その下に札と地域（間 20px）（EewCard の preview:6・7・37、DS-EEW-19）
      head.push(row(E.big.text, "eew-labelrow", labels.map(([value, token]) => text(value, token))), pad(gap),
        row(maxWords.height(maxWords.count), "eew-maxrow", [maxChip, text(shown(maxWords), "eew-region")]));
    } else {
      // 小さいカードは札の横に「最大予測震度」と地域の字（34px）。印と「訓練」は「最大予測震度」の字の行の右端
      const beside = [...labels];
      if (maxWords != null) beside.push([shown(maxWords), "eew-region-small"]);
      const stack = group(labels.length === 1 ? "eew-stack" : "eew-stack-train", beside);
      head.push(row(maxWords == null ? Math.max(E.chip.mid.h, E.small.text) : maxWords.height(maxWords.count), "eew-maxrow", [maxChip, stack]));
    }
    if (placeWords != null) head.push(row(placeWords.height(placeWords.count), "eew-line", [text(shown(placeWords), "eew-place")]));
    if (big) head.push(pad(gap), rule(true), row(hypoWords.height(hypoWords.count), "eew-line", [text(shown(hypoWords), "eew-hypo-big")]));
    else head.push(...(home ?? [pad(gap)]), row(hypoWords.height(hypoWords.count), "eew-line", [text(shown(hypoWords), "eew-bold"), ...(moved && beside === hypoWords ? issuedText : [])]));
    if (mdWords != null) head.push(...(big ? [] : [pad(gap)]), row(mdWords.height(mdWords.count), "eew-line", [text(shown(mdWords), big ? "eew-sub-big" : "eew-bold"), ...(moved ? issuedText : [])]));
    if (big && home != null) head.push(...home);
    // 一覧は大カードと 2 件のカードだけ（DS-EEWS-06・10）。最大予測震度のみの報は出さない（DS-EEW-11）。区域が無ければ見出しを空ける（DS-EEW-23）
    if (listed) head.push(pad(gap), rule(big), row(size.text, "eew-listhead", rows.length === 0 ? [] : [text(card.assumed ? "予測震度" : "予測震度と到達予想時刻", "eew-label")]));
    return head;
  };
  let footHeight = big ? E.big.text + E.big.bottom : timed ? (listed ? E.small.list : E.small.bottom) : E.at.line + E.at.bottom + E.line;
  // 行の id は区域コード（同じ報の同じコードは wire が 1 行にまとめている）
  // 一覧の札は大カードが is-small（72×44）、2 件のカードが is-xs（64×40、EewCardSmall の preview:99）
  const area = (item: EewAreaRow, room: number | null) => areaRow(card, item, `${cardId(card)}:${item.c}`, gap, big ? "small" : "xs", room);
  // 一覧の 1 行（Condition は 1 行）の分を残して見出しの字の行を減らす（大カードは作者の裁定 2026-12-16 問い 2 A、2 件の形は 12:1x「2 件の形も 1 行は残す」）。残さないと一覧が出ない。
  // 大カードのページ割りは 1 ページに 1 行は置くので全部の行の最小の高さの最大（ヘルツの 5 巡目の P1）、2 件の形は先頭から入るだけ載せるので先頭の行の分
  const reserve = listed ? Math.max(0, ...(big ? rows : rows.slice(0, 1)).map((item) => area(item, null).height)) : 0;
  let head = fitted(buildHead, [maxWords, placeWords, hypoWords, mdWords], height - footHeight - reserve);
  moved ||= shape === 2 && listed && lines(beside.text, beside.size, besideWidth, beside.weight).length === 1;
  if (moved && !timed) { head = buildHead(); footHeight = E.small.list; }
  const room = height - sum(head) - footHeight;
  const areas = listed ? rows.map((item) => area(item, room)) : [];
  if (timed && areas.length > 0 && areas[0].height > room) areas[0] = area({ ...rows[0], cd: null }, room); // 1 行も出なくなる組は、先頭の行の Condition だけを省く（P4-EHR-D-FIRST-ROW）
  const bodies = big ? pages(areas, room) : [fill(areas, room)];
  return bodies.map((body, index) => {
    // 2 件の一覧に載らない区域の数（P4-SHA-AC01）。表に無い区域も一覧に載らないので足す
    const others = shape === 2 && rows.length > 0 ? areaStages.length + card.unknownAreas - body.length : 0;
    const top = others === 0 ? head : head.map((item) => (item.token === "eew-listhead" ? { ...item, texts: [...item.texts, text(`ほか ${others} 区域`, "eew-time")] } : item));
    const mark: ShellPart[] = bodies.length < 2 ? [] : [text(`${index + 1}/${bodies.length}`, "eew-time-big"),
      ...(bodies.length <= 16 ? [group("eew-dots", bodies.map((_, k): [string, string] => ["", k === index ? "eew-dot-on" : "eew-dot"]))] : [])];
    // 大カードの下の行はページの表示だけ（発表時刻は第N報の行）
    return [...top, ...body, pad(room - sum(body)), row(footHeight, "eew-foot", big ? mark : moved ? [] : issuedText)];
  });
}

// 入るだけ載せる（最後の行の下端が上限より上か同じ、DS-EEWS-10・48）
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
function cancelRows(card: EewCard, one: boolean, height: number): ShellRow[] {
  const size = one ? E.big : E.small;
  const atLine = one ? E.at.big : E.at.line;
  const time = one ? "eew-time-big" : "eew-time";
  // 札「取消」の右の震源と元の報の発表時刻（.fx-quake-body）。大きい形は大カードの字（震源 36px、時刻 30px）、小さい形は 30px と 24px（DS-EEWS-18・23）
  const hypo = words(`震源 ${card.hypo?.text ?? ""}`, one ? E.font.hypo : E.font.body, INNER - E.chip.mid.w - E.chip.gap, 700,
    (count) => Math.max(E.chip.mid.h, count * (one ? E.big.hypo : E.small.text) + E.stack + atLine));
  const body = words(card.cancel?.text?.text ?? "", E.font.body, INNER, 400, (count) => E.small.text * count);
  // 見出しの行は札 A〜F（小さい形だけ）と見出しの字。報の番号は出さず、訓練の取消は右に「訓練」（DS-EEWS-18・21）
  const training = operationLabel(card);
  const headTexts: ShellPart[] = [...(one ? [] : [group(`eq-${card.letter.toLowerCase()}`, [[card.letter, null]])]), text(title(card), one ? "eew-title-big" : "eew-title"),
    ...(training == null ? [] : [text(training, "eew-train")])];
  // 高さは中身で、置き場（形の高さ）を越えるなら震源と本文の行の数を減らす（問い 2 A）
  return fitted(() => [pad(size.top), row(size.head, "eew-head", headTexts), pad(size.gap),
    row(hypo.height(hypo.count), "eew-cancelrow", [group(`chip-mid-cancel`, [["取消", null]]), group("eew-stack", [[shown(hypo), one ? "eew-hypo-big" : "eew-bold"], [`${clock(card.reportTime)} 発表`, time]])]),
    pad(size.gap), rule(one), row(body.height(body.count), "eew-text", [text(shown(body))]),
    pad(size.gap), row(atLine, "eew-at", [text(`${clock(card.cancel?.at ?? null, false)} 取消`, time)]), pad(size.bottom)], [hypo, body], height);
}

// 右の列へ下ろした取消のカードの低い形（P4-CCD-AC02）。電文の文は列の 1 ページ目にだけ出す。震源は 2 行、文は 3 行までで「…」にする（P4-CCD-D-CUT）
function lowForm(card: EewCard): ShellCardForm {
  const height = (count: number) => E.small.text * count;
  const hypo = words(`震源 ${card.hypo?.text ?? ""}`, E.font.body, INNER, 700, height), body = words(card.cancel?.text?.text ?? "", E.font.body, INNER, 400, height);
  hypo.count = Math.min(hypo.count, 2);
  body.count = Math.min(body.count, 3);
  const training = operationLabel(card), sentence = shown(body);
  const times = [`${clock(card.reportTime)} 発表`, `\u3000${clock(card.cancel?.at ?? null, false)} 取消`];
  return { body: [], maxPages: null, minBodyRows: 0, head: [pad(E.small.top),
    row(E.small.head, "eew-head", [group("chip-low-cancel", [["取消", null]]), text(title(card), "eew-title"), ...(training == null ? [] : [text(training, "eew-train")])]),
    row(height(hypo.count), "eew-line", [text(shown(hypo), "eew-bold")]), row(E.small.text, "eew-times", [group("eew-time", times.map((time) => [time, "eew-time"]))]), pad(E.low.bottom)],
    ...(sentence === "" ? {} : { firstPage: [row(height(body.count), "eew-text", [text(sentence)]), pad(E.low.bottom)] }) };
}

// カードの id は運用の区分と EventID（続報で変わらず、訓練と通常で重ならない。sync の組が報ごとに変わらないため）
const cardId = (card: EewCard): string => `eew:${card.operation}:${card.eventId}`;

const eewCards: ShellCardSource = (snapshot) => {
  const cards = snapshot.current.eew.wire.cards;
  const shape = cards.length === 1 ? 1 : cards.length === 2 ? 2 : 3, height = eewSlots(shape, [0], scaleOf(snapshot))[0].h; // 行は置き場の高さに合わせて作る（P4-DSC-AC04 (2)）
  // 右の列が全部取消で 2 枚までの間、手前に置かず列へ下ろす（P4-CCD-AC01）。列の読めない 1 枚は、右の列で続いている速報かもしれないので、その間は下ろさない。
  // 欄の欠けた 1 枚がここで例外になると、ほかのカードも出ない（P4-SCF-AC02）
  const columns = cards.map((card) => card?.slot?.column), right = cards.filter((_, i) => columns[i] === "right");
  const lowering = columns.every((column) => column === "left" || column === "right") && right.length <= 2 && right.every((card) => card.cancel != null);
  const host = snapshot.host?.home, homeCode = typeof host === "object" ? host?.eew ?? null : null; // host の中身は client.ts が確かめていない。番号が無ければ欄を出さない
  return cards.map((card) => (): ShellCard => {
    const slot = card.slot.column === "right" ? card.slot.row : 3 + card.slot.row;
    const base = { id: cardId(card), column: card.slot.column, place: 0, take: 0, slot, mayHide: false, report: reportOf(card), forms: [], opened: null, ...homeLevelOf(card, homeCode) };
    if (card.cancel != null) {
      // 通常の place はほかの右の列のカード（0 から）より上で、段の順。訓練・試験は通常のカードの後ろで、ほかの訓練・試験より上（take が段の順。P4-RYD-D-DRILL-CANCEL）
      if (lowering && base.column === "right") return { ...base, slot: null, place: card.operation === "normal" ? card.slot.row - 3 : DRILL_PLACE, take: card.slot.row - 3, token: frameToken(card, "small"), inner: null, forms: [lowForm(card)], cancelHeight: null };
      const rows = cancelRows(card, card.cancel.form === "one", height);
      return { ...base, token: frameToken(card, card.cancel.form === "one" ? "big" : "small"), inner: [rows], cancelHeight: sum(rows) };
    }
    const [first, ...rest] = liveRows(card, height, shape, homeCode);
    return { ...base, token: frameToken(card, shape === 1 ? "big" : "small"), inner: [first, ...rest], cancelHeight: null };
  });
};

// カードの id ごとの最大予測震度の段（「以上」は下の段、P4-SCN-D-EEW-KEEP）。不明は入れない。
// 外形しか確かめていない値を 1 秒ごとの処理が読む。例外にすると、その秒の時計の後の処理が止まる
function eewLevels(snapshot: DisplayWireSnapshot | null): ReadonlyMap<string, number> {
  const levels = new Map<string, number>();
  try {
    for (const card of snapshot?.current.eew.wire.cards ?? []) {
      const level = stage(card.max.f, card.max.t);
      if (level != null) levels.set(cardId(card), level % 10);
    }
  } catch { /* 欄が欠けたカードは作れず、ページも無い（P4-SCF-AC02） */ }
  return levels;
}

export { chip, eewCards, eewLevels, fits, FIXED, lines };
