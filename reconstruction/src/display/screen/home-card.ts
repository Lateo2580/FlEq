// P4-HOME-AREA-CARD-001 左の列のいちばん上の「設定した地域」のカードと、値を取り直している間の低い 1 段。
// 高さはここで宣言し、DOM で測らない。入り切らない時の縮め方もここで 1 つに決めてから、列の割りへ渡す（P4-HAC-D-ONE-FORM）
import type { DisplayHostView, DisplayWireSnapshot, TsunamiUnkeyedRow } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardSource, ShellRow, ShellStations, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js";
import { fits, lines } from "./eew-cards.js";
import { lineToken } from "./map.js";
import { LAYOUT } from "./tokens.js";
import { cutWords, dayWord, folded, half, heightOf, lowCard, lowestHeight, NAMES, rank, reported, timeOf, wide } from "./tsunami-cards.js";
import { fetching, sortTags } from "./warning-cards.js";
import { ADVISORIES, CLASSES, warningsOf } from "./warnings.js";
import type { WarningClass, WarningKind } from "./warnings";

const { card: C, homeCard: H, quakeCard: Q, space: { s2, s3, s5 }, tsunamiCard: T, warningCard: { level: TAG } } = LAYOUT;
const INNER = LAYOUT.left.w - 2 * (s5 + C.border), BESIDE = INNER - TAG.w - TAG.gap; // BESIDE は札の右の字の幅
const NAME = "設定した地域", LEAD = "区域で最も早い到達予想";

type Home = Exclude<NonNullable<DisplayHostView["home"]>, "notFound">;
// 津波の 1 組。1 つの予報の行から採る。at は、その報の発表の時刻
type Sea = Readonly<{ name: string; kind: TsunamiUnkeyedRow["k"]; height: string; raw: string | null; condition: string; at: string | null }>;

const text = (value: string, token: string | null): ShellText => ({ kind: "text", text: value, token });
const column = (token: string, values: readonly string[]): ShellGroup => ({ kind: "group", token: "home-lines", texts: values.map((value) => text(value, token)) });
const row = (height: number, token: string | null, ...texts: readonly ShellPart[]): ShellRow => ({ id: null, height, token, texts, continuation: [] });

// 「・」でつなぎ、入らなければ「・」の後で折る。eew-cards.ts の lines は「・」を広めに数え、1 行に入る字まで折るので、1 語が入らない時だけ使う
function joined(words: readonly string[], size: number): string[] {
  const rows = [""];
  for (const [i, word] of words.entries()) {
    const piece = i < words.length - 1 ? `${word}・` : word, last = rows[rows.length - 1];
    if (last === "" || fits(wide(last + piece, size), BESIDE)) rows[rows.length - 1] = last + piece; else rows.push(piece);
  }
  return rows.flatMap((value) => (fits(wide(value, size), BESIDE) ? [value] : lines(value, size, BESIDE, 700)));
}

// ---- 津波の組（AC03） ----
// 区分の字が表に無ければ、出ていない事と同じに見せず、読めない値にする（AC05 (5)）
const isWarned = (kind: Sea["kind"]): boolean => { if (!Object.hasOwn(NAMES, kind)) throw new TypeError("P4-HAC-AC05: 津波の区分を読めない"); return rank(kind) > 0; };
function seasOf({ current: { tsunami: { wire } } }: DisplayWireSnapshot, zones: readonly string[]): Sea[] {
  // 新しい報が先。区分だけで並べ直した後も、同じ区分の中にこの順が残る
  const reports = wire.forecasts.filter((report) => report.operation === "normal").sort((a, b) => reported(b) - reported(a)), classes = new Map(wire.composites[0]?.forecast);
  return zones.flatMap((code) => {
    const rows = reports.flatMap(({ rows, reportTime }) => rows.filter((item) => item.c === code && isWarned(item.k)).map((item): Sea => {
      const at = timeOf(reportTime);
      return { name: "別の津波", kind: item.k, height: heightOf(item.h)?.text ?? "", raw: item.first.raw, condition: cutWords(item.first.cond), at: at == null ? null : `${at.day} ${at.clock}` };
    })).sort((a, b) => rank(b.kind) - rank(a.kind));
    // 届かない報にだけ在る重い区分。線と同じ値から、区分と名前だけを出す（AC03 (3)）
    const top = classes.get(code), lost = top != null && isWarned(top) && rank(top) > rank(rows[0]?.kind ?? "none") ? [{ name: "", kind: top, height: "", raw: null, condition: "", at: null }] : [];
    return [...lost, ...rows].map((sea, i) => (i === 0 ? { ...sea, name: areaName("tsunamiArea", code) ?? "区域不明" } : sea));
  });
}
function seaRows({ name, kind, height, raw, condition }: Sea, today: string | null, withArrival: boolean): ShellRow[] {
  const first: ShellPart[] = [text(NAMES[kind], `home-sea-${lineToken(kind) ?? ""}`)], more: string[][] = [];
  let used = wide(NAMES[kind], C.text) + 2 * T.gap;
  for (const word of [name, ...(height === "" ? [] : [`予想 ${height}`])].flatMap((value) => folded(value, INNER, INNER))) {
    const next = used + TAG.gap + wide(word, C.text), beside = fits(next, INNER);
    if (!beside) more.push([word]); else if (more.length === 0) first.push(text(word, "home-strong")); else more[more.length - 1].push(word);
    used = beside ? next : wide(word, C.text);
  }
  const rows = [row(s2 + H.sea, "home-row", ...first), ...more.map((words) => row(Q.subhead, "home-row", ...words.map((word) => text(word, "home-strong"))))];
  const at = timeOf(raw), time = at == null ? "" : `${dayWord(at.day, today)}${at.clock}`, values = [time, condition].filter((value) => value !== "");
  if (!withArrival || values.length === 0) return rows;
  // 時刻（無ければ電文の字）が右に入らなければ、次の字の行から。電文の字は、時刻と同じ行に並べない
  const beside = fits(wide(LEAD, C.text) + T.gap + wide(values[0], T.num.m), INNER), below = (beside ? values.slice(1) : values).flatMap((value) => (fits(wide(value, T.num.m), INNER) ? [value] : lines(value, T.num.m, INNER, 700)));
  return [...rows, row(s2 + H.eta, "home-eta", text(LEAD, "ink-muted"), ...(beside ? [text(values[0], "home-time")] : [])), ...below.map((value) => row(Q.subhead, "home-eta", text(value, "home-time")))];
}

// ---- 気象と土砂災害の行（AC02） ----
// 「レベルN」は札に出す。長い名前は、下の行が画面の外へ出ないように間を省き、区分の字が在る終わりを残す（P4-HAC-D-LONG-NAME）
function nameOf({ name }: WarningKind): string {
  const own = name == null ? "" : half(name).replace(/^レベル\d/, ""), chars = [...own];
  return chars.length > 24 ? `${chars.slice(0, 17).join("")}…${chars.slice(-6).join("")}` : own || "種別不明";
}
function classRows(kinds: readonly WarningKind[], cls: WarningClass, merged: boolean): ShellRow[] {
  const own = sortTags(kinds.filter(({ code }) => cls.codes.includes(code)), cls), isStaged = ({ code }: WarningKind): boolean => cls.staged.includes(code);
  const sets = merged && cls !== CLASSES[0] ? [own.filter(isStaged), own.filter((kind) => !isStaged(kind))].filter((set) => set.length > 0) : own.map((kind) => [kind]);
  return sets.map((set) => {
    // まとめた行は、区分の名前を最後に 1 回だけ書く（「大雨・高潮警報」）。「種別不明」が後ろに在れば、その前の名前に書く（「高潮警報・種別不明」）
    const names = set.map(nameOf), last = names.map((name) => name.endsWith(cls.title)).lastIndexOf(true);
    const words = names.map((name, i) => (i < last && name.endsWith(cls.title) ? name.slice(0, -cls.title.length) : name)), rows = joined(words, H.kind), staged = isStaged(set[0]);
    return row(s2 + Math.max(TAG.h, H.kindLine * rows.length), "home-row", text(staged ? `レベル${cls.level.slice(2)}` : "レベルなし", staged ? `home-tag-${cls.level}` : "home-tag"), column("home-kind", rows));
  });
}
function advisoryRows(kinds: readonly WarningKind[], counted: boolean): ShellRow[] {
  const own = kinds.filter(({ code }) => ADVISORIES.includes(code)).sort((a, b) => (a.code < b.code ? -1 : 1));
  if (own.length === 0) return [];
  const rows = joined(own.map((kind) => nameOf(kind).replace(/注意報$/, "")), C.text), badge = text("注意報", "home-tag-lv2");
  return [counted && rows.length > 1 ? row(s2 + H.kindLine, "home-row", badge, column("home-kind", [`${own.length} 種`])) : row(s2 + Math.max(H.kindLine, Q.line * rows.length), "home-row", badge, column("home-set", rows))];
}

// ---- カード ----
// room は、このカードが使ってよい高さ（AC04 (1)）
function cardsOf(snapshot: DisplayWireSnapshot, home: Home, today: string | null, room: () => number): readonly (() => ShellCard)[] {
  const warnings = warningsOf(snapshot).home, kinds = warnings?.kinds ?? [], again = warnings != null && fetching(snapshot, ["weatherCurrent", "landslide"]);
  let faulty = warnings?.faulty === true, seas: readonly Sea[] = [];
  try { if (home.tsunami.length > 0) seas = seasOf(snapshot, home.tsunami); } catch { faulty = true; }
  // 読めない値が在る事は、作れないカード 1 枚で上の中央へ出す（AC05 (5)）。読める残りは、その隣で出す
  const fault = faulty ? [() => { throw new TypeError("P4-HAC-AC05: 設定した地域の値を読めない"); }] : [];
  if (kinds.length === 0 && seas.length === 0) { const low = again ? { ...lowCard("再取得中", "home", NAME), place: 0 } : null; return [...fault, ...(low == null ? [] : [() => low])]; }
  const latest = [...warnings?.times.map((time) => time.slice(0, 16)) ?? [], ...seas.flatMap(({ at }) => at ?? [])].reduce((top, time) => (time > top ? time : top), "");
  const titles = lines(`${areaName("pref", home.pref) ?? ""} ${areaName("weatherCity", home.city) ?? areaName("city", home.city) ?? ""}`, C.headText, INNER, 700);
  const head = [row(H.top + H.title * titles.length, "home-head", column("text-head", titles)), row(Q.subhead, "home-meta", text(NAME, "ink-muted"), text(again ? "再取得中" : latest === "" ? "時刻不明" : `${latest.slice(11)} 更新`, "ink-muted")), row(H.rule, "home-rule")];
  // 縮める順（AC04 (2)）: 注意報を数に、警報をまとめる、到達予想を外す
  const rowsAt = (step: number): ShellRow[] => [...head, ...seas.flatMap((sea) => seaRows(sea, today, step < 3)), ...CLASSES.flatMap((cls) => classRows(kinds, cls, step >= 2)), ...advisoryRows(kinds, step >= 1), row(s3, null)];
  const most = room(), sizeOf = (rows: readonly ShellRow[]): number => rows.reduce((sum, { height }) => sum + height, 0);
  let rows = rowsAt(0);
  for (let step = 1; step <= 3 && !fits(sizeOf(rows), most); step++) rows = rowsAt(step);
  const card: ShellCard = { id: "home", column: "left", place: 0, take: 0, slot: null, mayHide: false, token: "home-card", inner: null, report: null, cancelHeight: null, opened: null, coveredName: NAME, forms: [{ head: rows, body: [], maxPages: null, minBodyRows: 0 }] };
  return [...fault, () => card];
}

// 同じ値・同じ日付・同じ残りの描き直しでは、作り直さない。津波のカードの割りも、その間は 1 回で済む（P4-CHT-AC06 (3)）
let made: Readonly<{ snapshot: DisplayWireSnapshot; today: string | null; tables: ShellStations | undefined; left: number; cards: ReturnType<typeof cardsOf> }> | null = null;
const homeCards: ShellCardSource = (snapshot, nowMs, tables, room) => {
  const home = snapshot.host?.home;
  if (home == null || home === "notFound") return [];
  const today = timeOf(nowMs)?.day ?? null, left = room?.() ?? Infinity;
  if (made?.snapshot !== snapshot || made.today !== today || made.tables !== tables || made.left !== left) {
    made = { snapshot, today, tables, left, cards: cardsOf(snapshot, home, today, () => { const lowest = lowestHeight(snapshot, nowMs, tables); return lowest == null ? left : left - lowest - LAYOUT.gap; }) };
  }
  return made.cards;
};

export { homeCards };
