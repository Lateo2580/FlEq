// P4-QUAKE-CARD-001（C0 の 1 本目）左の列の閉じたカード「地震 24時間」。届いた行と津波の分野の値だけから、毎回作る（前の値を覚えない、AC08 (4)）。
// 行の字は表 p4-quake-card-tables.md §1、高さは §2。高さは宣言し、DOM で測らない（P4-DS D-AC06）。
import type { DisplayWireSnapshot, EarthquakeRowWire, TsunamiForecastRow } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardForm, ShellCardSource, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js";
import { chip, fits, lines } from "./eew-cards.js";
import { formatJst, formatJstTime } from "./time.js";
import { normalMade } from "./tsunami-cards.js"; // 互いに読み込む。どちらも関数の中でだけ使う
import { LAYOUT } from "./tokens.js";

const { letterSpacing, quakeCard: Q, space, card: C, eewCard: { chip: BOX } } = LAYOUT;
const KEEP_PAGES = 5; // P4-QCD-RES-01（作者の答え「案 B5 先頭 5 ページだけ」）
const UNKNOWN_TIME = "時刻不明";
// 右の束に使える幅: カードの幅から、左右の内側と枠、震度の箱、箱との間を除く（ふつうの形で 376、DS-QROW-17）
const inner = (box: number): number => LAYOUT.left.w - 2 * (space.s5 + C.border) - box - space.s4;

const text = (value: string, token: string | null): ShellText => ({ kind: "text", text: value, token });
const group = (token: string, ...texts: readonly ShellText[]): ShellGroup => ({ kind: "group", token, texts });
const row = (id: string | null, height: number, token: string, texts: readonly ShellPart[], continuation: readonly ShellRow[] = []): ShellRow => ({ id, height, token, texts, continuation });

// 語の並びを、語の間だけで折る（AC07 (3)）。lines に全部を渡すと、名前の中の「・」や「深さ」の後ろでも折れる
function packed(words: readonly string[], width: number, joint = " "): string[] {
  const rows: string[] = [];
  for (const word of words) {
    const joined = `${rows[rows.length - 1]}${joint}${word}`;
    if (rows.length > 0 && lines(joined, C.text, width, 400).length === 1) rows[rows.length - 1] = joined; else rows.push(word);
  }
  return rows;
}

// 震源の名前。電文の名前が空の字の時も、無い時と同じ
const nameOf = (quake: EarthquakeRowWire): string | null => (quake.hypo == null || quake.hypo.text.trim() === "" ? null : quake.hypo.text);
const NUMBER = /^[+-]?\d+(?:\.\d+)?$/;
// 2 行目の字の行と、時刻を次の行へ送る値か（AC02 (3)(4)(5)）。送るかは値の種類で決め、幅では決めない（DS-QROW-16）
function subLines(quake: EarthquakeRowWire): Readonly<{ rows: string[]; drop: boolean }> {
  if (nameOf(quake) == null) {
    const names = quake.strongest.map((code) => areaName("forecastLocalE", code) ?? code);
    if (quake.omittedStrongest > 0) names.push(`ほか ${quake.omittedStrongest} 地域`);
    return { rows: packed(names, inner(BOX.mid.w)), drop: names.length > 0 };
  }
  const { mag, depth } = quake, measured = mag != null && NUMBER.test(mag.v);
  const magText = mag == null ? null : measured ? `M${mag.v}` : mag.desc?.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)) ?? null;
  // 深さは座標の字の高さ（m、下向きが負）。字が空の座標は読めない深さで、数に直すと 0（ごく浅い）になる
  const km = depth == null || !NUMBER.test(depth.v) ? null : Math.round(Math.abs(Number(depth.v)) / 1000);
  const depthText = km == null ? null : km === 0 ? "ごく浅い" : `深さ ${km}km${quake.depthBound === "lower" ? " 以上" : ""}`;
  const words = [magText, depthText].filter((word) => word != null);
  // M が数なら、いちばん長い「M9.9 深さ 700km 以上」も 1 行に入る。字の幅の見積もりは「.」を広く数えるので、折りに掛けない
  return { rows: measured || magText == null ? (words.length === 0 ? [] : [words.join(" ")]) : packed(words, inner(BOX.mid.w)), drop: (km ?? 0) >= 100 || (magText != null && !measured) };
}

// 津波の警報・注意報が出ていないと、津波の分野の値だけで言えるか（AC03 (3) の (イ)〜(ニ)）。
// 受け取りの確かめは分野の外形しか見ない。使う欄の全部が良い値と一致した時だけ言う。欄が欠けた値や型の違う値は言えない側で、例外にもしない（地震の行まで全部消える）。
// 進み具合に、画面の分野のどれでもない名の項が在れば、名の壊れた津波の項かもしれない
function noTsunami({ current, recovery }: DisplayWireSnapshot): boolean {
  try {
    const { unit, items: [normal], wire } = current.tsunami, known = Object.values(current).map((domain) => domain.unit), calm = ({ k }: Pick<TsunamiForecastRow, "k">): boolean => k === "forecast" || k === "released" || k === "none";
    return typeof unit === "string" && normal.confirmation.state === "confirmed" && wire.omittedEvents === 0
      && (recovery.progress === null || recovery.progress.every((entry) => known.includes(entry.unit) && (entry.unit !== unit || entry.state === "recovered" || entry.state === "notRecovered")))
      && wire.forecasts.every(({ operation, unknownAreas, rows, unkeyed }) => operation === "training" || operation === "test" || (operation === "normal" && unknownAreas === 0 && rows.every(calm) && unkeyed.every(calm)));
  } catch { return false; }
}

const INVESTIGATING = ["0216", "0217", "0229"], SEA_CHANGE = ["0212", "0213", "0214", "0221", "0222", "0223", "0224", "0225", "0226", "0227", "0228"], NO_WORRY = ["0215", "0203"];
const ABOUT_TSUNAMI = ["0211", ...INVESTIGATING, ...SEA_CHANGE, ...NO_WORRY, "0230"]; // 津波の事を書いた番号。0230 は「日本への津波の影響はありません」で、調査中ではない
// clear は津波の警報・注意報が出ていないと言えるか、card は通常の津波のカードが左の列に在るか
type Sea = Readonly<{ clear: boolean; card: boolean }>;
// 津波と長周期の表示（AC03）。取消の行には出さない。届かなかった番号（omittedTsunamiCodes）に 0211 が在るかは分からないので、在れば「津波の心配はありません」を出さない
function badges(quake: EarthquakeRowWire, { clear, card }: Sea): ShellText[] {
  if (quake.cancelled === true) return [];
  if (!quake.tsunamiCodes.every((code) => typeof code === "string")) throw new TypeError("tsunamiCodes"); // 字でない番号を読み飛ばすと、0211 が在っても「津波の心配はありません」が出る
  const normal = quake.operation === "normal", has = (codes: readonly string[]): boolean => quake.tsunamiCodes.some((code) => codes.includes(code));
  // 津波のカードが在る間は、0211 の分を外す（P4-CHT-AC03 (1)）。「津波の心配はありません」の条件には混ぜない
  const issued = has(["0211"]), lifted = normal && (clear || card), train = normal ? "" : "-train", felt = quake.maxInt; // felt は 3〜9 が震度 3〜7。10 は段の無い「over」で、箱は「不明」
  const tsunami = issued && !lifted ? text("津波情報あり", `quake-badge${train}`)
    : has(INVESTIGATING) || (nameOf(quake) == null && !has(ABOUT_TSUNAMI)) ? text("津波　調査中", `quake-badge-pending${train}`)
      : has(SEA_CHANGE) ? text("津波情報あり", `quake-badge${train}`)
        : has(NO_WORRY) && normal && clear && !issued && quake.omittedTsunamiCodes === 0 && quake.overseas === false && quake.cancelled === false && felt != null && Number.isInteger(felt) && felt >= 3 && felt <= 9 ? text("津波の心配はありません", "quake-badge-plain") : null;
  const level = quake.maxLg ?? 0;
  return [...(tsunami == null ? [] : [tsunami]), ...(level >= 1 && level <= 4 ? [text(`長周期 階級${level}`, normal ? `quake-badge-lg${level}` : "quake-badge-train")] : [])];
}

// 震度の箱（AC02 (1)）。取消・遠地・まだは段より先に決まる
function box(quake: EarthquakeRowWire, size: "mid" | "xs"): ShellPart {
  if (quake.cancelled) return group(`chip-${size}-${quake.operation === "normal" ? "cancel" : "train"}`, text("取消", size === "mid" && quake.operation !== "normal" ? "quake-cancel" : null)); // 訓練・試験の箱は塗らない（DS-QROW-35）。字は通常の取消と同じ 32px（DS-CSS-04）で、枠の内側に入らない圧縮の形だけ 30px
  if (quake.overseas) return group(`chip-${size}-far`, text("遠地", null));
  return quake.maxInt == null ? group(`chip-${size}-pending`, text("まだ", null)) : chip(size, quake.maxInt, null, quake.operation !== "normal");
}

const RULE = space.s3 + C.divider + space.s3; // 行の上の間、線、線の下
const badgesHeight = (count: number): number => (count === 0 ? 0 : Q.stack + count * Q.badge + (count - 1) * Q.badgeGap);
type Content = Readonly<{ height: number; parts: readonly ShellPart[] }>;
// 地震 1 件の、線より下の中身と高さ（表 §2）
function normalContent(quake: EarthquakeRowWire, sea: Sea): Content {
  const name = lines(nameOf(quake) ?? "震源は調査中です", Q.name, inner(BOX.mid.w), 700), sub = subLines(quake), time = formatJstTime(quake.origin, "minute"), shown = badges(quake, sea);
  const drop = sub.rows.length > 0 && (sub.drop || time === UNKNOWN_TIME);
  return { height: name.length * Q.nameLine + Q.stack + Math.max(sub.rows.length + (drop ? 1 : 0), 1) * Q.line + badgesHeight(shown.length),
    parts: [box(quake, "mid"), group(drop ? "quake-body-drop" : "quake-body", text(name.join("\n"), "quake-name"), ...(sub.rows.length === 0 ? [] : [text(sub.rows.join("\n"), "quake-sub")]), text(time, "quake-time"), ...shown)] };
}
// 字の幅の見積もりでは圧縮の形に入らず、本物の書体では入る震央地名の幅（30px・太字、2026-12-28 に実 Chrome で量った 287.70・281.11 の切り上げ）。
// eew-cards.ts の FIXED に足すと、緊急地震速報のカードの折り方も変わる（AC08 (2)）。字の間 0 の値で、時刻の幅 Q.time と同じく、比べる所で字の間を字の数だけ足す（P4-LS-D-CALC）
const NAME_WIDTHS: ReadonlyMap<string, number> = new Map([["カムチャツカ半島付近", 288], ["ニュージーランド付近", 282]]);
// 圧縮の形（AC05 (1)(ロ)）。震源の名前と時刻の 1 行と、在れば表示
function compactContent(quake: EarthquakeRowWire, sea: Sea): Content {
  const time = formatJstTime(quake.origin, "minute"), shown = badges(quake, sea);
  const full = nameOf(quake) ?? "震源は調査中です", room = inner(BOX.xs.w) - space.s4 - (time === UNKNOWN_TIME ? UNKNOWN_TIME.length * C.text : Q.time) - time.length * letterSpacing * C.text;
  const name = fits((NAME_WIDTHS.get(full) ?? Infinity) + [...full].length * letterSpacing * Q.cname, room) ? [full] : lines(full, Q.cname, room, 700);
  return { height: (shown.length === 0 ? BOX.xs.h : Q.line) + (name.length - 1) * Q.line + badgesHeight(shown.length),
    parts: [box(quake, "xs"), group("quake-body", text(name.join("\n"), "quake-cname"), text(time, "quake-time"), ...shown)] };
}

// 日本時間の日付（「YYYY/MM/DD」）。発生時刻が無ければ報の時刻（並びの鍵と同じ）、どちらも読めなければ null
function dayOf(...times: readonly (string | number | null)[]): string | null {
  const read = times.map(formatJst).find((value) => value !== UNKNOWN_TIME);
  return read?.slice(0, 10) ?? null;
}
const dayText = (day: string): ShellText => text(`${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`, "quake-day");

// 行の並び（AC04）。割りは行の数で件数を数え、直下の行と同じページに置く決まりも持たないので、日付の区切りと小見出しは直下の地震の行の中に入れる。
// 続きのページの先頭で出し直す分だけを continuation に持つ
function quakeRows(quakes: readonly EarthquakeRowWire[], today: string | null, content: (quake: EarthquakeRowWire) => Content): ShellRow[] {
  let above = today, label: string | null = null;
  return quakes.map((quake) => {
    const day = dayOf(quake.origin, quake.reportTime) ?? above, dayHead = day != null && day !== above ? dayText(day) : null;
    const own = quake.operation === "normal" ? null : quake.operation === "training" ? "訓練" : "試験", subhead = own != null && (dayHead != null || own !== label) ? text(own, "quake-subhead") : null;
    above = day; label = own;
    const dayHeight = space.s3 + Q.line, subheadHeight = space.s3 + Q.subhead, { height, parts } = content(quake);
    return row(`quake:${quake.operation}:${quake.eventId}`, (dayHead == null ? 0 : dayHeight) + (subhead == null ? RULE : subheadHeight + space.s3) + height, "quake-row",
      [...(dayHead == null ? [] : [dayHead]), ...(subhead == null ? [text("", "quake-line")] : [subhead, text("", "quake-gap")]), ...parts],
      [...(dayHead == null && day != null && day !== today ? [row(null, dayHeight, "quake-row", [dayText(day)])] : []), ...(own != null && subhead == null ? [row(null, subheadHeight, "quake-row", [text(own, "quake-subhead")])] : [])]);
  });
}

const quakeCards: ShellCardSource = (snapshot, nowMs, stations) => {
  const { rows, daily } = snapshot.current.earthquake.wire;
  if (rows.length === 0) return [];
  return [(): ShellCard => {
    const count = daily.find((item) => item.operation === "normal")?.count ?? 0, sea: Sea = { clear: noTsunami(snapshot), card: normalMade(snapshot, nowMs, stations) }, today = dayOf(nowMs);
    const head = [row(null, Q.head, "quake-head", [text("地震 24時間", "text-head"), text(`${count} 件`, "text-sub")])];
    const paged = (content: (quake: EarthquakeRowWire, sea: Sea) => Content, minBodyRows: number): ShellCardForm =>
      ({ head, body: quakeRows(rows, today, (quake) => content(quake, sea)), maxPages: null, minBodyRows, keepPages: KEEP_PAGES });
    // 見出しだけの形は、「0 件」だけのカードになる時は使わない（AC01 (6)）
    const forms = [paged(normalContent, 2), paged(compactContent, 1), ...(count === 0 ? [] : [{ head, body: [], maxPages: 1, minBodyRows: 0 }])];
    return { id: "quake", column: "left", place: 2, take: 2, slot: null, mayHide: true, token: "quake-card", inner: null, report: null, cancelHeight: null, forms, opened: null, coveredName: "地震 24時間", staysRaised: true };
  }];
};

// 津波のカードが伸びる時に、このカードへ残す高さ（P4-CHT-D-KEEP・D-KEEP-DAY）: 見出しと、下の表示の無い 2 件（日付の行が在れば足す）か、いちばん高い 1 件の、高い方。
// 読むのは、送るページへ出る先頭 10 行まで。出し直す行を足さないと、ページの先頭に来た高い 1 件が入らず、見出しだけになる
function quakeKeep({ forms: [, compact] }: ShellCard): number {
  const sum = (rows: readonly ShellRow[]): number => rows.reduce((total, { height }) => total + height, 0), first = compact.body.slice(0, 2 * KEEP_PAGES);
  const plain = 2 * (RULE + BOX.xs.h) + (first.some(({ texts: [head] }) => head.token === "quake-day") ? space.s3 + Q.line : 0);
  return sum(compact.head) + Math.max(plain, ...first.map((item) => sum(item.continuation) + item.height));
}

export { packed, quakeCards, quakeKeep };
