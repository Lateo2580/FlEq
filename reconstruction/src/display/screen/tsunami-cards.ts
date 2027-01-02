// P4-TSUNAMI-CARD-001（T0 の 3 本目）左の列の津波のカードと、カードが無い時の低い 1 段。届いた津波の値と、main.ts が取った観測点の表（P4-TSUNAMI-STATIONS-001）だけから作る。
// 高さは表 p4-tsunami-card-tables.md §2 の式で宣言し、DOM で測らない。折る所もここで決める
import type { DisplayCutText, DisplayValueText, DisplayWireSnapshot, TsunamiForecastWire, TsunamiObservationWire, TsunamiUnkeyedRow } from "../../../contracts/p4-display-wire.types";
import type { TsunamiHeight, TsunamiStation } from "../../../contracts/p3-tsunami-unit.types";
import type { ShellCard, ShellCardSource, ShellRow, ShellStations, ShellStationTable, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js"; import { progressOf } from "./client.js";
import { fits, lines } from "./eew-cards.js";
import { lineToken, lineWeight } from "./map.js";
import { packed } from "./quake-cards.js";
import type { StationReport } from "./stations.js";
import { formatJst } from "./time.js";
import { LAYOUT } from "./tokens.js";

const { letterSpacing, quakeCard: { line: L, stack: G, padY, time: CLOCK }, space: { s2, s3, s4, s5 }, card: C, tsunamiCard: T } = LAYOUT;
const SIZE = C.text, INNER = LAYOUT.left.w - 2 * s5;
const stack = (count: number): number => count * L + Math.max(count - 1, 0) * G;
const RULE = s3 + C.divider + s3, FRAME = 2 * T.frame + T.band + s3 + s4;
// カードの高さの上限の、下の限り（P4-CHT-D-FLOOR）: 固定の 2 段の下に、小見出し 1 行と 4 行。固定の 2 段が無い日も同じ。
// 設定した地域のカードが高く、地震の分を譲ってもこの高さが残らない日は、残りの高さで割る
const LIMIT = FRAME + stack(2) + RULE + L * 5 + G * 3 + Math.max(G, s2);

type Kind = TsunamiUnkeyedRow["k"];
const NAMES: Readonly<Record<Kind, string>> = { majorWarning: "大津波警報", warning: "津波警報", unknown: "津波 区分不明", advisory: "津波注意報", forecast: "若干の海面変動", released: "", none: "" };
// 並べる順。同じ重さの津波警報と区分不明は、津波警報が先（AC01 (4)）
const rank = (kind: Kind): number => lineWeight(kind) * 2 - (kind === "unknown" ? 1 : 0);
const OPERATIONS = { normal: "", training: "訓練", test: "試験" } as const;
const FAILED = "再取得失敗", RUNNING = "再取得中", UNVERIFIED = "情報が未確認";

// ---- 字の幅 ----
// 太字の書体の file の幅（em、1/1000 で切り上げ）。lines の見積もりは数字のほかの半角を 1em と数えるので、「10m超」が箱に入らず、見出しのページの字が落ちる（表 §2.1）。表に無い字は 1em
const WIDTHS: ReadonlyMap<string, number> = new Map([["1", 0.63], ["m", 0.96], ["k", 0.661], ["A", 0.78], [".", 0.331], ["/", 0.5], [":", 0.34], [" ", 0.334], ["\u3000", 0.667], ["・", 0.5]]);
const wide = (value: string, size: number): number => [...value].reduce((sum, ch) => sum + ((WIDTHS.get(ch) ?? (/[0-9]/.test(ch) ? 0.76 : 1)) + letterSpacing) * size, 0);
const LABEL = wide("予想", SIZE) + T.gap; // 固定の段の頭の「予想」「観測」
// 字の間でだけ折る（箱にも段にも入らない高さの字。1 字も落とさない）
function folded(value: string, first: number, rest: number): string[] {
  const rows = [""];
  for (const ch of value) { if (!fits(wide(rows[rows.length - 1] + ch, SIZE), rows.length === 1 ? first : rest)) rows.push(""); rows[rows.length - 1] += ch; }
  return rows;
}
// 名前は多くて max 行。越える時だけ最後の行の終わりを「…」で切る（AC07 (6)）
function clipped(name: string, width: number, max: number): string[] {
  const chars = [...name].slice(0, 100); // 先に切らないと、長い名前で字の数の 2 乗の計算になる。切った印を付けるのは、続きの空白を除くと 2 行に入る名前のため
  let rows = lines(chars.length < [...name].length ? `${chars.join("")}…` : name, SIZE, width, 700);
  for (let k = chars.length - 1; rows.length > max && k > 0; k--) rows = lines(`${chars.slice(0, k).join("")}…`, SIZE, width, 700);
  return rows;
}

// ---- 電文の字 ----
const half = (value: string): string => value.replace(/[０-９Ａ-Ｚａ-ｚ．]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
const cutWords = (value: DisplayCutText | null): string => (value == null || value.text.trim() === "" ? "" : half(value.text.trim()) + (value.cut ? "…" : ""));
const has = (word: string, ...values: readonly (DisplayCutText | null)[]): boolean => values.some((value) => value?.text.includes(word) === true);
// 途中で切れて届いた高さは、先頭から、固定の段の 1 行に入る所までの 1 語にする（AC03 (5)）。折らないので、続きのページに数の終わりだけが出る事も無い
function cutHeight(value: string): Height {
  const chars = [...value];
  while (!fits(wide(`${chars.join("")}…`, SIZE), INNER - LABEL)) chars.pop();
  return { text: `${chars.join("")}…`, cut: true, value: -1, over: false };
}
// value は大小を比べる数で、over は「超」「以上」の印。切れた字は、どの高さよりも後ろ（AC03 (2)(5)）
type Height = Readonly<{ text: string; cut: boolean; value: number; over: boolean }>;
function heightOf(height: DisplayValueText | null, condition: DisplayCutText | null = null): Height | null {
  if (height == null) return null;
  if (height.desc != null && height.desc.trim() !== "") {
    const text = half(height.desc.trim()), digits = /\d+(?:\.\d+)?/.exec(text);
    if (height.cut) return cutHeight(text);
    return { text, cut: false, value: text.includes("巨大") ? Infinity : text.includes("高い") ? Number.MAX_VALUE : digits == null ? 0 : Number(digits[0]), over: /超|以上/.test(text) };
  }
  // 切れて届いた数は、「3」と 31 個の 0 が 0m に見えるので、数として読まない
  if (height.cut) return cutHeight(height.v);
  if (height.v.trim() === "" || !Number.isFinite(Number(height.v))) return null;
  const over = has("以上", condition);
  return { text: `${height.v.trim()}m${over ? "以上" : ""}`, cut: false, value: Number(height.v), over };
}
// 高い順。「超」「以上」を比べるのは、同じ数の時だけ（同じ字の「巨大」どうしの差は NaN で、0 と同じに読む）
const byHeight = (a: Height | null, b: Height | null): number => (b?.value ?? -1) - (a?.value ?? -1) || Number(b?.over === true) - Number(a?.over === true);
// 入らない時だけ、小数点より下の終わりの 0 を省く（P4-TCD-D-FIT）。切れた字の 0 は、続きが読めなかった字なので残す
const trimmed = (value: string): string => value.endsWith("…") ? value : value.replace(/(\.\d*?)0+(?!\d)/, (_, kept: string) => (kept === "." ? "" : kept));

// 日本時間の「日」と「時分」。読めなければ null
function timeOf(raw: string | number | null): Readonly<{ day: string; clock: string }> | null {
  const value = formatJst(raw);
  return value === "時刻不明" ? null : { day: value.slice(0, 10), clock: value.slice(11, 16) };
}
// base と違う日の時刻には日を付ける
const dayWord = (day: string, base: string | null): string => (base == null || day === base ? "" : `${Number(day.slice(8))}日 `);

// ---- 使う報 ----
// id は新着の区域の番号（P4-TSA-AC01 (5)）。画面に出す名前で作り、通常の予報の津波注意報以上だけが持つ
type Area = Readonly<{ id?: string; name: string; kind: Kind; height: Height | null; raw: string | null; condition: string }>;
type Picked = Readonly<{ operation: keyof typeof OPERATIONS; main: TsunamiForecastWire; others: readonly TsunamiForecastWire[]; kind: Kind }>;
const topKind = (report: TsunamiForecastWire): Kind => [...report.rows, ...report.unkeyed].reduce<Kind>((top, { k }) => (rank(k) > rank(top) ? k : top), "none");
const reported = ({ reportTime }: TsunamiForecastWire): number => Date.parse(reportTime ?? "") || 0;

// カードに出す報。津波注意報以上の区域が 1 つも無ければ空（若干の海面変動だけでは、カードは出ない）。新着の判定の「予報が在る」も同じ物（P4-TSA-AC02 (1)）
function cardReports({ forecasts }: DisplayWireSnapshot["current"]["tsunami"]["wire"], operation: keyof typeof OPERATIONS): TsunamiForecastWire[] {
  const reports = forecasts.filter((report) => report.operation === operation);
  return reports.some((report) => rank(topKind(report)) > 0) ? reports : [];
}
// 運用区分は 1 つ、主の報は見出しの区分の区域を持つ報のうち発表の新しい方（AC08 (1)、AC01 (5)）
function pick({ current: { tsunami: { wire } } }: DisplayWireSnapshot): Picked | null {
  for (const operation of ["normal", "training", "test"] as const) {
    const [main, ...others] = cardReports(wire, operation).sort((a, b) => rank(topKind(b)) - rank(topKind(a)) || reported(b) - reported(a));
    if (main != null) return { operation, main, others, kind: topKind(main) };
  }
  return null;
}
const observationsOf = ({ current: { tsunami: { wire } } }: DisplayWireSnapshot, { operation, main }: Picked, own: boolean): TsunamiObservationWire[] =>
  wire.observations.filter((report) => report.operation === operation && (report.eventId === main.eventId) === own);
const coastTops = (reports: readonly TsunamiObservationWire[]) => reports.flatMap(({ family, top }) => (family === "VTSE51" && top != null && heightOf(top.h, top.hCond) != null ? [top] : []));
const hasCoast = (snapshot: DisplayWireSnapshot, picked: Picked): boolean => coastTops(observationsOf(snapshot, picked, true)).length > 0;

// 到達の早い順の鍵: 時刻が無く字だけ → 時刻 → どちらも無い（AC03 (2)）
const arrival = ({ raw, condition }: Area): number => (timeOf(raw) != null ? Date.parse(raw ?? "") : condition === "" ? Infinity : -Infinity);
// 届いた順のまま
function readAreas(report: TsunamiForecastWire): Area[] {
  const idOf = (name: string, kind: Kind): string | undefined => (report.operation === "normal" && name !== "" && lineWeight(kind) >= lineWeight("advisory") ? `tsunami-area:${name}` : undefined);
  const keyed = report.rows.map((row): Area => ({ id: idOf(areaName("tsunamiArea", row.c) ?? row.c, row.k), name: areaName("tsunamiArea", row.c) ?? "区域不明", kind: row.k, height: heightOf(row.h), raw: row.first.raw, condition: cutWords(row.first.cond) }));
  const unkeyed = report.unkeyed.map((row): Area => ({ id: idOf(cutWords(row.name), row.k), name: cutWords(row.name) || "区域不明", kind: row.k, height: null, raw: null, condition: "" }));
  return [...keyed, ...unkeyed];
}
const areasOf = (report: TsunamiForecastWire): Area[] => readAreas(report).sort((a, b) => rank(b.kind) - rank(a.kind) || byHeight(a.height, b.height) || arrival(a) - arrival(b));

// 区域ごとに、判定・行き先・明るくする行に使う 1 つ。重い区分 → 高い予想の高さ → 先に並ぶ方（P4-TSA-D-ONE-ROW）
function topAreas(areas: readonly Area[]): ReadonlyMap<string, Area> {
  const tops = new Map<string, Area>();
  for (const area of areas) {
    if (area.id == null) continue;
    const top = tops.get(area.id);
    if (top == null || (lineWeight(area.kind) - lineWeight(top.kind) || byHeight(top.height, area.height)) > 0) tops.set(area.id, area);
  }
  return tops;
}
// 新着の判定に渡す、通常のカードの区域と、海岸の観測が在るか。通常の予報が無ければ null
function normalCard(snapshot: DisplayWireSnapshot): Readonly<{ areas: ReadonlyMap<string, Area>; coast: boolean }> | null {
  const picked = cardReports(snapshot.current.tsunami.wire, "normal").length === 0 ? null : pick(snapshot);
  return picked == null ? null : { areas: topAreas([picked.main, ...picked.others].flatMap(readAreas)), coast: hasCoast(snapshot, picked) };
}
// 大小を比べられる、切れずに届いた数か。heightOf は数の無い字を 0 と返す（P4-TSA-D-HEIGHT-ORDER）
const counted = (height: Height | null): boolean => height != null && !height.cut && height.value < Number.MAX_VALUE && /\d/.test(height.text);

// ---- 取り直しと確認の字（AC01 (7)(10)、P4-DR-AC01 と同じ条件） ----
type State = Readonly<{ progress: string | null; word: string | null; mute: boolean }>;
function stateOf(snapshot: DisplayWireSnapshot): State {
  const { connection, current: { tsunami } } = snapshot, progress = progressOf(snapshot, tsunami.unit), confirmation = tsunami.items?.[0]?.confirmation?.state;
  if (connection?.state === "stopped") return { progress, word: null, mute: true };
  if (progress === "unsatisfied") return { progress, word: FAILED, mute: connection?.state === "reconnecting" };
  if (connection?.state === "reconnecting") return { progress, word: null, mute: true };
  return { progress, word: confirmation !== "partial" && confirmation !== "unconfirmed" ? null : progress === "running" ? RUNNING : UNVERIFIED, mute: false };
}
const flagged = ({ unread, marks }: TsunamiForecastWire | TsunamiObservationWire): boolean => unread || marks.includes("unconfirmed") || marks.includes("capacityExceeded");

// ---- 行 ----
const text = (value: string, token: string | null): ShellText => ({ kind: "text", text: value, token });
const group = (token: string, ...texts: readonly ShellText[]): ShellGroup => ({ kind: "group", token, texts });
const row = (height: number, token: string | null, ...texts: readonly ShellPart[]): ShellRow => ({ id: null, height, token, texts, continuation: [] });
// 字の行の並び。最後の行の下には間を置かない
const stacked = (items: readonly (readonly [token: string | null, texts: readonly ShellPart[]])[]): ShellRow[] => items.map(([token, texts], i) => row(i === items.length - 1 ? L : L + G, token, ...texts));

// 1 つの item は 1 区域か 1 地点の行の並びで、ページをまたがない。over は箱に入らない高さの字の行、side は箱か太い線
type Line = readonly ShellText[];
type Block = Readonly<{ over: readonly string[]; side: ShellGroup | null; items: readonly (readonly Line[])[] }>;
type Section = Readonly<{ head: ShellRow | null; blocks: readonly Block[]; fresh?: boolean }>; // fresh はページを替えてから始める
type Page = Readonly<{ rows: readonly ShellRow[]; height: number }>;

// 同じ箱の 2 つ目からの区域は、上に線を引く。折れた到達を、隣の区域の物と読ませない（P4-TCD-AC03 (6)）。区域の行の最初の字は、いつも名前
const ruled = ([[name, ...beside], ...below]: readonly Line[]): Line[] => [[{ ...name, token: "tsunami-name-next" }, ...beside], ...below];

// 中のページの割り。続きのページでも、小見出しと箱と高さの字を出し直す（AC03 (3)(4)）
function paginate(sections: readonly Section[], limit: number): Page[] {
  const pages: Page[] = [];
  let rows: ShellRow[] = [], used = 0;
  const turn = (): void => { if (used > 0) pages.push({ rows, height: used }); rows = []; used = 0; };
  for (const { head, blocks, fresh } of sections) {
    if (fresh === true) turn();
    let shown = head == null;
    const queue = [...blocks];
    for (let block = queue.shift(); block != null; block = queue.shift()) {
      const { over, side, items } = block, gap = used === 0 ? 0 : s2;
      const heads = [...(head == null || shown ? [] : [head]), ...over.map((value) => row(L + G, "tsunami-line", text(value, "tsunami-strong")))], room = limit - used - gap - heads.length * (L + G);
      let taken = 0, count = 0;
      while (taken < items.length && fits(stack(count + items[taken].length), room)) count += items[taken++].length;
      if (taken === 0 && used > 0) { queue.unshift(block); turn(); shown = head == null; continue; }
      if (taken === 0) {
        // 1 区域が 1 ページに入らない（AC03 (6)、表 §2.2）: 高さの字を先に出し、それでも入らなければ行の切れ目で分けて、名前の行を出し直す
        const [first, ...others] = items, later = others.length === 0 ? [] : [{ ...block, items: others }];
        if (over.length > 0) { queue.unshift({ over: [], side: null, items: over.map((value) => [[text(value, "tsunami-strong")]]) }, { over: [], side, items: [first] }, ...later); continue; }
        const fit = Math.max(1, first.findIndex((_, i) => !fits(stack(i + 1), room)));
        if (first.length > fit) { queue.unshift({ ...block, items: [first.slice(0, fit), [...(fit > 1 ? [first[0]] : []), ...first.slice(fit)], ...others] }); continue; }
        queue.unshift(...later);
        taken = 1; count = first.length;
      } else if (taken < items.length) queue.unshift({ ...block, items: items.slice(taken) });
      const taking = items.slice(0, taken).flat();
      if (gap > 0) rows.push(row(gap, null));
      rows.push(...heads, ...(side == null ? stacked(taking.map((texts) => ["tsunami-line", texts])) : [row(stack(count), "tsunami-group", side, group("tsunami-areas", ...items.slice(0, taken).flatMap((item, i) => (i === 0 ? item : ruled(item))).flat()))]));
      used += gap + heads.length * (L + G) + stack(count); shown = true;
    }
  }
  turn();
  return pages;
}

// 高さの箱。入らない高さと、無い高さは、左端の太い線（AC03 (4)(5)）
const boxSize = (value: string): "l" | "s" => ([...value].length > 3 ? "s" : "l");
const BOX_TEXT = { l: T.boxText, s: SIZE } as const;
function heightBlock(height: Height | null, tone: string, lay: (width: number) => readonly (readonly Line[])[]): Block {
  const value = height == null ? undefined : [height.text, trimmed(height.text)].find((item) => fits(wide(item, BOX_TEXT[boxSize(item)]), T.box));
  return value != null ? { over: [], side: group(`tsunami-box-${tone}`, text(value, `tsunami-box-${boxSize(value)}`)), items: lay(INNER - T.box - T.gap) }
    : { over: height == null ? [] : folded(trimmed(height.text), INNER, INNER), side: group(`tsunami-bar-${tone}`), items: lay(INNER - T.bar - T.gap) };
}

// 予報の 1 区域の行（表 §1.2）。到達の日は、その予報の発表の日と比べる
function areaLines({ id, name, raw, condition }: Area, reportDay: string | null, width: number): Line[] {
  const names = clipped(name, width, 2), at = timeOf(raw), day = at == null ? "" : dayWord(at.day, reportDay);
  const time = at == null ? "" : `${day}${at.clock}`, own = condition === "" ? [] : lines(condition, SIZE, width, 400);
  // 時刻に空ける幅は決まった値にし、同じ区域が時刻だけで 1 行と 2 行を行き来しないようにする（P4-TCD-AC07 (5)）
  const first = time || condition, taken = time === "" ? wide(condition, SIZE) : day === "" ? CLOCK + time.length * letterSpacing * SIZE : day.length === 3 ? T.day : T.days;
  const beside = first !== "" && names.length === 1 && fits(wide(name, SIZE) + T.gap + taken, width);
  const below = beside ? (time === "" ? [] : own) : time === "" ? own : [time, ...own];
  const marked = (value: string, token: string): ShellText => (id == null ? text(value, token) : { ...text(value, token), id });
  return [...names.map((value, i): Line => [marked(value, "tsunami-name"), ...(beside && i === 0 ? [marked(first, "tsunami-beside")] : [])]), ...below.map((value): Line => [marked(value, "tsunami-at")])];
}

// ---- 小見出し ----
const headRow = (tone: string, left: string, right: string): ShellRow => row(L + G, `tsunami-sub-${tone}`, text(left, "tsunami-strong"), text(right, "ink-muted"));
// 入らない時は、「発表」→ 長い方の名 → 日、の順に省く（AC04 (5)）。どれも入らなければ null
function fitHead(tone: string, long: string, short: string, rights: readonly string[]): ShellRow | null {
  const last = rights.length - 1;
  const found = ([[long, 0], [long, Math.min(1, last)], [short, Math.min(1, last)], [short, last]] as const).find(([left, k]) => fits(wide(left, SIZE) + T.wide + wide(rights[k], SIZE), INNER));
  return found == null ? null : headRow(tone, found[0], rights[found[1]]);
}

// 画面の時計の今日（today）と、報の印から、小見出しの右の字を作る
type Context = Readonly<{ picked: Picked; state: State; today: string | null }>;
const drill = ({ picked }: Context): string => OPERATIONS[picked.operation];
// other は別の津波の報。見出しと同じ決まりで、分野の字も出す（AC08 (4)）。主の津波の観測は、その報の印だけ（AC04 (2)）
const noticeOf = ({ picked, state }: Context, report: TsunamiForecastWire | TsunamiObservationWire, other: boolean): string | null =>
  (picked.operation !== "normal" ? null : (other ? state.word : null) ?? (!state.mute && flagged(report) ? UNVERIFIED : null));
function whenOf(context: Context, report: TsunamiForecastWire | TsunamiObservationWire, other: boolean): string[] {
  const { today } = context, train = drill(context), at = timeOf(report.reportTime), suffix = train !== "" && other ? `　${train}` : "";
  const notice = noticeOf(context, report, other);
  if (notice != null) return [notice];
  if (at == null) return [suffix.trim()];
  const day = dayWord(at.day, today);
  return [`${day}${at.clock}${train === "" ? " 発表" : ""}${suffix}`, `${day}${at.clock}${suffix}`, `${at.clock}${suffix}`];
}

// ---- 固定の 2 段（AC02） ----
type Size = keyof typeof T.num;
const label = (value: string): ShellText => text(value, "ink-muted");
const strong = (value: string): ShellText => text(value, "tsunami-strong");
const rest = (count: number): string => (count > 0 ? `ほか ${count}` : "");
const movedRest = (count: number): string => (count > 0 ? `ほか${count}区域` : ""); // 観測の左に出るので、観測の数と読ませない（AC02 (3)）
const joinRest = (names: string, count: number): string => (count > 0 ? `${names}　${rest(count)}` : names);

function fixedRows(areas: readonly Area[], observed: ReturnType<typeof coastTops>[number] | null, tone: string, notice = ""): Readonly<{ rows: readonly ShellRow[]; height: number }> {
  const best = areas[0]?.height, top = best == null || best.cut ? null : best, names = (top == null ? areas : areas.filter(({ height }) => height?.text === top.text && !height.cut)).map(({ name }) => name);
  const numbered = (value: string, size: Size, tint: string): ShellText[] => (value === "" ? [] : [text(value, `tsunami-num-${size}-${tint}`)]);
  const taken = (value: string, size: Size): number => LABEL + (value === "" ? 0 : wide(value, T.num[size]) + T.gap);
  // 段に入らない高さだけ、終わりの 0 を省く
  const kept = (value: string): string => (fits(LABEL + wide(value, SIZE), INNER) ? value : trimmed(value)), expected = kept(top?.text ?? "");
  // 2 段に入りえない数の名前は試さない
  let most = 0;
  for (let sum = 0; most < names.length && sum <= 2 * INNER; most++) sum += wide(names[most], SIZE);
  // 観測の前: 数字を左に大きく置き、右に名前を 2 段まで（AC02 (6)）
  if (observed == null) {
    for (let shown = most; shown > 0; shown--) for (const size of ["xl", "l", "m", "s"] as const) {
      const width = INNER - taken(expected, size), rows = packed(names.slice(0, shown), width, "／"), last = joinRest(rows[rows.length - 1], names.length - shown);
      if (shown < names.length) { if (fits(wide(last, SIZE), width)) rows[rows.length - 1] = last; else rows.push(rest(names.length - shown)); }
      if (rows.length <= 2 && rows.every((value) => fits(wide(value, SIZE), width))) return { rows: [row(stack(2), "tsunami-fixed", label("予想"), ...numbered(expected, size, tone), group("tsunami-names", ...rows.map(strong)))], height: stack(2) };
    }
  }
  const all: ShellText[][] = [];
  // 1 段目。入らない「ほか N」は 2 段目の左へ（AC02 (3)）
  let tail = "";
  const options = [...Array.from({ length: most }, (_, i) => ({ shown: most - i, tail: false })), { shown: 1, tail: true }].flatMap((option) => (["m", "s"] as const).map((size) => ({ ...option, size })));
  const line = (option: (typeof options)[number]): string => joinRest(names.slice(0, option.shown).join("／"), option.tail ? 0 : names.length - option.shown);
  const chosen = options.find((option) => fits(taken(expected, option.size) + wide(line(option), SIZE), INNER));
  if (chosen != null) { all.push([label("予想"), ...numbered(expected, chosen.size, tone), strong(line(chosen))]); if (chosen.tail) tail = movedRest(names.length - 1); }
  else {
    // 高さか名前が長い（合成だけ、AC02 (4)）: 高さを折り、名前は同じ行の残りか、次の行へ
    const pieces = folded(expected, INNER - LABEL, INNER), last = pieces[pieces.length - 1], left = INNER - (pieces.length === 1 ? LABEL : 0) - wide(last, SIZE) - T.gap;
    pieces.forEach((piece, i) => all.push([...(i === 0 ? [label("予想")] : []), ...numbered(piece, "s", tone)]));
    const same = [joinRest(names[0], names.length - 1), names[0]].find((value) => fits(wide(value, SIZE), left));
    if (same != null) all[all.length - 1].push(strong(same)); else all.push(...clipped(names[0], INNER, 2).map((value) => [strong(value)]));
    if (same == null || same === names[0]) tail = movedRest(names.length - 1);
  }
  if (observed != null) {
    const value = kept(heightOf(observed.h, observed.hCond)?.text ?? ""), name = cutWords(observed.name) || "観測点不明";
    // 観測の状態の字は、観測点の名前より先に残す（AC02 (8)）
    const named = notice === "" ? name : `${name}　${notice}`, sizes = [[named, "m"], [named, "s"], [notice, "m"], [notice, "s"]] as const, bar = T.gap + T.edge + T.gap;
    const find = (used: number) => sizes.find(([station, size]) => fits(used + taken(value, size) - T.gap + (station === "" ? 0 : T.gap + wide(station, SIZE)), INNER));
    const beside = tail === "" ? undefined : find(wide(tail, SIZE) + bar), found = beside ?? find(0);
    const apart = tail !== "" && beside == null;
    if (apart && notice === "") all.push([strong(tail)]);
    const start = beside == null ? [] : [strong(tail), text("", "tsunami-split")];
    if (found != null) all.push([...start, label("観測"), ...numbered(value, found[1], "ink"), ...(found[0] === "" ? [] : [text(found[0], null)])]);
    else {
      // 高さと状態の字が同じ行に入らない時は、状態の字を先に置く。後に置くと、時計の裏に入って高さだけが見える
      if (notice !== "") all.push([label("観測"), text(notice, null)]);
      folded(value, INNER - LABEL, INNER).forEach((piece, i) => all.push([...(i === 0 && notice === "" ? [label("観測")] : []), ...numbered(piece, "s", "ink")]));
    }
    // 段が 3 行になる時は、時計に近い下の行を「ほか N区域」にする
    if (apart && notice !== "") all.push([strong(tail)]);
  } else if (tail !== "") all.push([strong(tail)]);
  return { rows: stacked(all.map((texts) => ["tsunami-fixed", texts])), height: stack(all.length) };
}

// ---- 観測と推定のページ（AC04） ----
const maxTime = (raw: string | null, today: string | null): string => { const at = timeOf(raw); return at == null ? "" : `最大 ${dayWord(at.day, today)}${at.clock}`; };
function observationHead(context: Context, report: TsunamiObservationWire, other: boolean): ShellRow | null {
  const [long, short] = report.family === "VTSE51" ? (other ? ["別の津波の観測", "別の観測"] : ["海岸の観測", "海岸の観測"]) : other ? ["別の津波の沖合", "別の沖合"] : ["沖合の観測", "沖合の観測"];
  return fitHead("ink-muted", long, short, whenOf(context, report, other));
}
function coastSection(context: Context, report: TsunamiObservationWire, other: boolean, tight: boolean): Section[] {
  const { top } = report, head = observationHead(context, report, other);
  if (top == null) return [];
  const height = heightOf(top.h, top.hCond), value = height?.text ?? "";
  // 「以上」は箱の下の段に折る。枠の内側に入らない高さは、箱に入れない
  const split = (item: string): string[] => (/.以上$/.test(item) ? [item.slice(0, -2), "以上"] : [item]), room = T.box - 2 * T.edge;
  const shown = [value, trimmed(value)].map(split).flatMap((parts) => (["m", "s"] as const).map((size) => ({ parts, size }))).find(({ parts, size }) => value !== "" && fits(wide(parts[0], T.num[size]), room) && (parts.length === 1 || size === "s"));
  // 場所が足りない日は、箱の下の段の「以上」だけが時計の裏に入り、確かな値に読める。数と同じ行に並べる
  if (tight && shown != null && shown.parts.length > 1) return offshoreSection(context, report, other);
  const width = INNER - (shown == null ? T.bar : T.box) - T.gap, names = clipped(cutWords(top.name) || "観測点不明", width, 2), important = has("重要", top.cond) ? ["重要"] : [];
  // 名前は、折れるかを決めた字（続く空白を縮めた物）のまま描く。「重要」は名前の後。並ばなければ次の行の頭へ。その時に日が付くと、もう 1 行増える（表 §2）
  const lead = names.length === 1 ? packed([...names, ...important], width, "　") : [...names, ...important], at = maxTime(top.at, context.today);
  const under = packed([...lead.slice(names.length), ...(at === "" ? [] : [at]), ...(has("上昇中", top.hCond, top.cond) ? ["上昇中"] : [])], width, "　");
  const rows = [...lead.slice(0, names.length).map((item): Line => [text(item, "tsunami-name")]), ...(under.length === 0 ? [""] : under).map((item): Line => [text(item, "tsunami-word")])];
  const side = shown == null ? group("tsunami-bar-ink") : group("tsunami-box-open", ...shown.parts.map((item) => text(item, `tsunami-open-${shown.size}`)));
  return [{ head, blocks: [{ over: shown == null && value !== "" ? folded(trimmed(value), INNER, INNER) : [], side, items: [rows] }] }];
}
function estimationSections(context: Context, report: TsunamiObservationWire, other: boolean): Section[] {
  const rights = whenOf(context, report, other), [long, short] = other ? ["別の津波の推定", "別の推定"] : ["沿岸の推定", "推定"];
  const items = report.estimations.map((item) => ({ name: areaName("tsunamiArea", item.c) ?? "区域不明", height: heightOf(item.h, item.hCond), word: cutWords(item.cond) })).sort((a, b) => byHeight(a.height, b.height));
  const groups: (Omit<(typeof items)[number], "name"> & { names: string[] })[] = [];
  for (const { name, height, word } of items) {
    const last = groups[groups.length - 1];
    if (last != null && height?.cut !== true && last.height?.text === height?.text && (height != null || last.word === word)) last.names.push(name); else groups.push({ height, word, names: [name] });
  }
  return groups.map(({ names, height, word }) => {
    const value = height?.text ?? word, tail = value === "" ? "" : `　${value}`;
    // 印の字でも並ぶ高さだけを小見出しに入れる。時刻と印の替わりで、ページの区切りを替えない（AC01 (7)）
    const head = fitHead("ink-muted", short + tail, short + tail, [UNVERIFIED]) == null ? null : fitHead("ink-muted", long + tail, short + tail, rights);
    return { head: head ?? fitHead("ink-muted", long, short, rights), blocks: [{ over: head == null ? folded(trimmed(value), INNER, INNER) : [], side: null, items: packed(names, INNER, "／").map((names) => [[text(names, null)]]) }] };
  });
}
function offshoreSection(context: Context, report: TsunamiObservationWire, other: boolean): Section[] {
  const { top } = report;
  if (top == null) return [];
  const words = [...clipped(cutWords(top.name) || "観測点不明", INNER, 2), ...folded(heightOf(top.h, top.hCond)?.text ?? "", INNER, INNER), ...(has("重要", top.cond) ? ["重要"] : []), ...(has("上昇中", top.hCond, top.cond) ? ["上昇中"] : [])].filter((word) => word !== "");
  const joined = words.join("　"), at = maxTime(top.at, context.today);
  const rows = [...(fits(wide(joined, SIZE), INNER) ? [joined] : packed(words, INNER, "　")).map((value) => strong(value)), ...(at === "" ? [] : [text(at, null)])];
  return [{ head: observationHead(context, report, other), blocks: [{ over: [], side: null, items: [rows.map((item): Line => [item])] }] }];
}
const observationSections = (context: Context, reports: readonly TsunamiObservationWire[], other: boolean, tight: boolean): Readonly<{ coast: Section[]; sea: Section[] }> => ({
  coast: reports.filter(({ family }) => family === "VTSE51").flatMap((report) => coastSection(context, report, other, tight)),
  sea: [...reports.flatMap((report) => estimationSections(context, report, other)), ...reports.filter(({ family }) => family === "VTSE52").flatMap((report) => offshoreSection(context, report, other))],
});

// ---- 観測点の一覧（P4-TSS-AC01） ----
// カードが使う観測の見出しを、一覧の並び（主の報の津波の海岸 → 沖合 → ほかの津波の海岸 → 沖合）で。版を読めない報は、描く所と取りに行く所の両方で同じに外す。固定の段と海岸の箱は別に読むので、観測の字は消えない
const usedReports = (snapshot: DisplayWireSnapshot, picked: Picked) => [true, false].flatMap((own) => { const reports = observationsOf(snapshot, picked, own);
  return (["VTSE51", "VTSE52"] as const).flatMap((family) => reports.filter((report) => report.family === family && typeof report.ref?.id === "string" && typeof report.ref.rev === "string").map((report) => ({ report, other: !own }))); });
type ReadyTable = Extract<ShellStationTable, { kind: "ready" }>;
const whole = (value: string | null): DisplayCutText | null => (value == null ? null : { text: value, cut: false });
// 高さの字は見出しと同じ heightOf で読む。比べる数だけは、見出しの top の選び方（display-wire.ts の heightValue と openEnded）に合わせて、電文の数で見る（P4-TSO-AC02 (3)）
function stationHeight(height: TsunamiHeight | null): Readonly<{ height: Height | null; value: number; open: boolean }> | null {
  if (height == null || height.value.kind === "missing" || (height.value.raw.trim() === "" && (height.description ?? "") === "")) return null; // 高さの無い地点の分け方も、見出しと同じ（display-wire.ts の blankHeight）
  const { value, condition, description } = height, read = heightOf({ v: value.raw, desc: description, cut: false }, whole(condition));
  return { height: read, value: value.kind === "number" ? value.value : value.kind === "range" ? value.value - (value.bound === "upper" ? 1e-9 : 0) : -Infinity, open: /以上|超/.test(description ?? "") };
}
const spaced = (...words: readonly string[]): string => words.filter((word) => word !== "").join("　"), inRow = (value: string): boolean => fits(wide(value, SIZE), INNER);
function firstWave({ arrivalTimeRaw, initial, condition }: TsunamiStation["firstHeight"], today: string | null): string {
  const at = timeOf(arrivalTimeRaw), word = cutWords(whole(condition));
  if (at == null) return word === "第1波識別不能" ? "第1波 識別不能" : word;
  return ["第1波", `${dayWord(at.day, today)}${at.clock}`, cutWords(whole(initial))].join(" ").trim();
}
function stationRows({ name, firstHeight, maxHeight }: TsunamiStation, height: Height | null, today: string | null): Line[] {
  const { condition } = maxHeight, first = firstWave(firstHeight, today), names = clipped(cutWords(whole(name)) || "観測点不明", INNER, 2), marks = [whole(maxHeight.height?.condition ?? null), whole(condition)];
  const words = [...names, ...(height == null ? lines(marks.map(cutWords).reverse().find((mark) => mark !== "") ?? "", SIZE, INNER, 700) : [...folded(height.text, INNER, INNER), has("重要", marks[1]) ? "重要" : "", has("上昇中", ...marks) ? "上昇中" : ""])].filter((word) => word !== "");
  const lead = inRow(spaced(...words)) ? [spaced(...words)] : packed(words, INNER, "　"), last = lead[lead.length - 1], max = height == null ? "" : maxTime(maxHeight.dateTimeRaw, today);
  // 入る最初の形。高さが在れば 2 行 → 最大の時刻を高さの行へ → 3 行、無ければ 1 行 → 2 行（AC01 (3)(5)）
  const forms = height == null ? [[spaced(last, first)], [last, first]] : [[last, spaced(first, max)], [spaced(last, max), first], [last, max, first]];
  const [head, ...rest] = forms.find((form) => form.every(inRow)) ?? forms[forms.length - 1];
  return [...[...lead.slice(0, -1), head].map(strong), ...rest.filter((value) => value !== "").flatMap((value) => (inRow(value) ? [value] : lines(value, SIZE, INNER, 400))).map((value) => text(value, null))].map((item): Line => [item]);
}
const note = (value: string): Block => ({ over: [], side: null, items: [[[text(value, null)]]] });
// 観測点の行は、表と日付だけで決まる。値を受けるたびに全部の地点を並べて折らないように、表ごとに、いまの日付の 1 組だけを持つ（表が使われなくなれば一緒に消える）
const madeRows = new WeakMap<ReadyTable, Readonly<{ today: string | null; blocks: readonly Block[] }>>();
function stationBlocks(table: ReadyTable, today: string | null): readonly Block[] {
  const held = madeRows.get(table);
  if (held?.today === today) return held.blocks;
  const items = table.stations.map((station) => ({ station, read: stationHeight(station.maxHeight.height) }));
  const high = items.flatMap(({ station, read }) => (read == null ? [] : [{ station, ...read }])).sort((a, b) => (a.value === b.value ? Number(b.open) - Number(a.open) : b.value - a.value)), low = items.filter(({ read }) => read == null);
  const blocks = [...(table.omitted > 0 ? [note(`ほか ${table.omitted} 地点は表示できません`)] : []), ...[...high, ...low.map(({ station }) => ({ station, height: null }))].map(({ station, height }): Block => ({ over: [], side: null, items: [stationRows(station, height, today)] }))];
  madeRows.set(table, { today, blocks });
  return blocks;
}
function stationSection(context: Context, report: TsunamiObservationWire, other: boolean, tables: ShellStations): Section[] {
  const table = tables.get(report.ref.id), section = (blocks: readonly Block[]): Section[] => (blocks.length === 0 ? [] : [{ head: observationHead(context, report, other), blocks }]);
  if (table == null || (table.kind === "ready" && table.rev !== report.ref.rev)) return []; // 前の版の一覧は出さない（P4-TSS-D-SAME-VERSION）
  // 1 つの報の一覧を作れなくても、津波のカードのほかのページは出す（AC03 (3)）
  try {
    if (table.kind === "ready") return section(stationBlocks(table, context.today));
  } catch { /* 下の 1 行へ */ }
  return section([note("観測点の一覧を表示できません")]);
}

// ---- 予報のページ（AC03） ----
const toneOf = (kind: Kind, train: string): string => (train === "" ? lineToken(kind) : null) ?? "ink-muted";
function forecastSections(context: Context, report: TsunamiForecastWire, areas: readonly Area[], other: boolean): Section[] {
  const train = drill(context), reportDay = timeOf(report.reportTime)?.day ?? null, rights = other ? whenOf(context, report, true) : null;
  const kinds = [...new Set(areas.map(({ kind }) => kind))].filter((kind) => rank(kind) > 0);
  const headOf = (kind: Kind, right: string): ShellRow | null => {
    const left = other ? `別の${NAMES[kind]}` : `${NAMES[kind]} ${areas.filter((area) => area.kind === kind).length} 区域`;
    return fitHead(toneOf(kind, train), left, left, rights ?? [right]);
  };
  const sections = kinds.map((kind): Section => {
    const groups: Area[][] = [];
    for (const area of areas.filter((item) => item.kind === kind)) {
      const last = groups[groups.length - 1];
      if (last != null && area.height?.cut !== true && last[0].height?.text === area.height?.text) last.push(area); else groups.push([area]);
    }
    return { head: headOf(kind, "到達"), blocks: groups.map((same) => heightBlock(same[0].height, toneOf(kind, train), (width) => same.map((area) => areaLines(area, reportDay, width)))) };
  });
  const slight = packed(areas.filter(({ kind }) => kind === "forecast").flatMap(({ name }) => clipped(name, INNER, 2)), INNER, "／");
  return [...sections, ...(slight.length === 0 ? [] : [{ head: headOf("forecast", ""), blocks: [{ over: [], side: null, items: slight.map((names) => [[text(names, null)]]) }] }])];
}

function frontSections(context: Context, snapshot: DisplayWireSnapshot, areas: readonly Area[], tight = false): Section[] {
  const { picked: { operation, main, others }, picked } = context, { wire } = snapshot.current.tsunami;
  const own = observationSections(context, observationsOf(snapshot, picked, true), false, tight), far = observationSections(context, observationsOf(snapshot, picked, false), true, tight);
  const rest = others.map((report) => [report, areasOf(report)] as const), tops = new Set(topAreas([...areas, ...rest.flatMap(([, list]) => list)]).values());
  const unique = (list: readonly Area[]): Area[] => list.map((area) => (tops.has(area) ? area : { ...area, id: undefined }));
  const [first, ...later] = forecastSections(context, main, unique(areas), false);
  const [otherFirst, ...otherLater] = [...far.coast, ...far.sea, ...rest.flatMap(([report, list]) => forecastSections(context, report, unique(list), true))];
  const unknown = wire.forecasts.filter((report) => report.operation === operation).reduce((sum, report) => sum + report.unknownAreas, 0);
  const counts = [...(unknown > 0 ? [`区域不明 ${unknown}`] : []), ...(wire.omittedObservations > 0 ? [`ほかの観測の報 ${wire.omittedObservations}`] : [])];
  const observed = [...own.coast, ...own.sea], forecasts = [{ ...first, fresh: !tight && own.sea.length > 0 }, ...later];
  return [...(tight ? [...forecasts, ...observed] : [...observed, ...forecasts]), ...(otherFirst == null ? [] : [{ ...otherFirst, fresh: true }, ...otherLater]),
    ...(counts.length === 0 ? [] : [{ head: null, blocks: [{ over: [], side: null, items: counts.map((value) => [[text(value, null)]]) }] }])];
}

// ---- カード ----
// どのページにも見出しと固定の段を持つ。列の割りに渡すのは、本文の無い、高さだけの形（AC07 (2)）
const shell = (id: string, token: string, height: number, inner: ShellCard["inner"], rows: readonly ShellRow[]): ShellCard =>
  ({ id, column: "left", place: 1, take: 0, slot: null, mayHide: false, token, inner, report: null, cancelHeight: null, forms: [{ head: rows, body: [], maxPages: null, minBodyRows: 0 }], opened: null });

// from は観測点のページの始まりの番号で、無ければ null。most はカードの高さの上限。
// 値を読む所（例外になりうる所）は全部、返す関数の前に置く。作れるかを、上限が決まる前に地震のカードが見る（P4-CHT-AC03 (4)）
type Fitted = Readonly<{ most: number; card: ShellCard; from: number | null }>;
function tsunamiCard(snapshot: DisplayWireSnapshot, picked: Picked, today: string | null, tables: ShellStations): (most: number) => Fitted {
  const context: Context = { picked, state: stateOf(snapshot), today }, { main, kind, operation } = picked, train = drill(context), tone = toneOf(kind, train), areas = areasOf(main);
  const own = observationsOf(snapshot, picked, true), top = coastTops(own).reduce<ReturnType<typeof coastTops>[number] | null>((best, item) => (best == null || byHeight(heightOf(item.h, item.hCond), heightOf(best.h, best.hCond)) < 0 ? item : best), null);
  const held = areas.filter((area) => area.kind === kind), fixed = lineWeight(kind) > 1 || top != null ? fixedRows(held, top, tone) : null;
  // 1 ページ目にだけ出す段には、その観測の状態の字も付ける。観測の小見出しは後ろのページに在る（AC02 (8)）
  const source = own.find((report) => report.top === top), notice = source == null ? null : noticeOf(context, source, false), summary = top == null || fixed == null ? null : notice == null ? fixed : fixedRows(held, top, tone, notice);
  // 固定の段が折れて増えても、残りの高さが足りなくても、小見出しと 2 行（観測点の箱）は残し、その分だけ上限を越える（AC07 (3)）
  // 固定の段を外す日は、いちばん高い予想の在る区域のページを、観測より先に出す
  const sections = frontSections(context, snapshot, areas), early = frontSections(context, snapshot, areas, true), stations = usedReports(snapshot, picked).flatMap(({ report, other }) => stationSection(context, report, other, tables));
  // 見出しの時刻には日を付けない（AC10 (12)）
  const when = train === "" ? context.state.word ?? (!context.state.mute && flagged(main) ? UNVERIFIED : null) : null, at = timeOf(main.reportTime), word = when ?? (at == null ? "" : `${at.clock}${train === "" ? " 発表" : ""}`);
  const leadOf = (value: string): number => (train === "" ? 0 : wide(train, C.headText) + 2 * T.gap + T.train) + wide(NAMES[kind], C.headText) + T.gap + wide(value, SIZE) + T.wide;
  // 右の端の「訓練」「試験」は、左の端が覆われた時に読む字なので落とさない。入らない区分（区分不明）では、時刻の方を省く（P4-SHA-AC03 (3)）
  const right = train !== "" && !fits(leadOf(word) + wide(train, SIZE), INNER) ? "" : word, lead = leadOf(right);
  return (most) => {
    // 一覧は、前のページの数も中身も替えないように、別に割って後ろに足す（P4-TSS-AC01 (2)）
    // 下の限りが残らない日は、固定の段を外し、自分の予報区の行を時計の裏に入れない。同じ値は、区域と観測のページに在る（AC02 (8)）
    const pinned = most >= LIMIT ? fixed : null, chrome = FRAME + (pinned == null ? 0 : pinned.height + RULE) + (train === "" ? 0 : L + G);
    // 外した段は、海岸の観測が在る日だけ、1 ページ目に出す。無い日は、次の区域のページがいちばん高い予想から始まる
    const limit = Math.max(most - chrome, L + G + stack(2)), front = [...(summary != null && pinned == null ? [summary] : []), ...paginate(most < LIMIT ? early : sections, limit)], listed = paginate(stations, limit), pages = [...front, ...listed], height = chrome + Math.max(...pages.map((page) => page.height));
    const [page, ...more] = pages.map((page, i): readonly ShellRow[] => {
      const number = train !== "" ? train : pages.length > 1 ? `${i + 1}/${pages.length}` : "";
      return [row(T.frame + T.band + s3, `tsunami-head-${tone}`, group("tsunami-title", ...(train === "" ? [] : [text(train, "tsunami-train")]), text(NAMES[kind], null)),
        group("tsunami-when", text(right, null), ...(number !== "" && fits(lead + wide(number, SIZE), INNER) ? [text(number, "tsunami-page")] : []))),
      ...(pinned == null ? [] : [...pinned.rows, row(s3 + C.divider, "tsunami-rule"), row(s3, null)]), ...page.rows, ...(train === "" ? [] : [row(L, "tsunami-foot", text(train, "tsunami-strong"))])];
    });
    return { most, card: { ...shell(`tsunami:${operation}`, `tsunami-card-${tone}`, height, [page, ...more], [row(height, null)]), coveredName: train === "" ? NAMES[kind] : train }, from: listed.length === 0 ? null : front.length };
  };
}
// カードが無い時の 1 段（AC01 (10)）。暗い時に「津波」の箱だけが見えると、津波が出ていると読まれるので、名前を渡さない（P4-TCD-D-ROW-COVER）
const lowCard = (word: string, id = "tsunami-state", name = "津波"): ShellCard => { const height = 2 * (C.border + padY) + L; return shell(id, "tsunami-low", height, null, [row(height, null, text(name, "ink"), text(word, "ink-muted"))]); };

// 同じ値で日付も同じ描き直し（ページ送り・分の替わり・押下）では、区域を数え直さない。last は最後に割った物で、上限が替わった時だけ割り直す（P4-CHT-AC06 (3)）
let made: { readonly snapshot: DisplayWireSnapshot; readonly today: string | null; readonly tables: ShellStations; readonly fit: (most: number) => Fitted; last: Fitted | null } | null = null;
const NO_TABLES: ShellStations = new Map();
function contentOf(snapshot: DisplayWireSnapshot, picked: Picked, nowMs: number, tables: ShellStations): NonNullable<typeof made> {
  const today = timeOf(nowMs)?.day ?? null;
  if (made?.snapshot !== snapshot || made.today !== today || made.tables !== tables) made = { snapshot, today, tables, fit: tsunamiCard(snapshot, picked, today, tables), last: null };
  return made;
}
const tsunamiCards: ShellCardSource = (snapshot, nowMs, tables = NO_TABLES, room) => {
  const picked = pick(snapshot);
  if (picked != null) return [() => {
    const content = contentOf(snapshot, picked, nowMs, tables), most = room?.(LIMIT) ?? LIMIT;
    if (content.last?.most !== most) content.last = content.fit(most);
    return content.last.card;
  }];
  made = null; const { progress, word } = stateOf(snapshot); // カードが無くなれば、表も持たない（P4-TSS-AC02 (6)）
  return progress == null || word == null ? [] : [() => lowCard(word)];
};

// 通常の津波のカードを作れたか（P4-CHT-D-BADGE-MADE）。作った中身は、すぐ後の tsunamiCards が使う。ここで例外にすると、地震のカードまで消える
function normalMade(snapshot: DisplayWireSnapshot, nowMs: number, tables: ShellStations = NO_TABLES): boolean {
  try {
    const picked = pick(snapshot);
    return picked?.operation === "normal" && contentOf(snapshot, picked, nowMs, tables) != null;
  } catch { return false; }
}

// 通常の津波のカードを、下の限りだけを渡して割った時の高さ（P4-HAC-AC04 (1)）。カードが無いか、作れなければ null。割った物は、すぐ後の tsunamiCards が同じ上限なら使う
function lowestHeight(snapshot: DisplayWireSnapshot, nowMs: number, tables: ShellStations = NO_TABLES): number | null {
  try {
    const picked = pick(snapshot);
    if (picked?.operation !== "normal") return null;
    const content = contentOf(snapshot, picked, nowMs, tables), lowest = content.last?.most === LIMIT ? content.last : content.fit(LIMIT);
    content.last ??= lowest;
    return lowest.card.forms[0].head[0].height;
  } catch { return null; }
}

// 1 ページ目へ戻すかを決める順位。区分が重くなった時に上がる（AC05 (3)）。最初の海岸の観測は、通常のカードでは tsunamiArrivals が見るので（P4-TSA-D-COAST-FIRST）、訓練・試験のカードだけ数に入れる。eewLevels と同じ理由で例外にしない
function tsunamiLevels(snapshot: DisplayWireSnapshot | null): ReadonlyMap<string, number> {
  try {
    const picked = snapshot == null ? null : pick(snapshot);
    return new Map(snapshot == null || picked == null ? [] : [[`tsunami:${picked.operation}`, lineWeight(picked.kind) * 2 + (picked.operation !== "normal" && hasCoast(snapshot, picked) ? 1 : 0)]]);
  } catch { return new Map(); }
}

// main.ts が表を取る相手（P4-TSS-AC02 (1)）。カードが無い間は空。受信の処理から呼ぶので例外にしない
function stationReports(snapshot: DisplayWireSnapshot | null): StationReport[] {
  try {
    const picked = snapshot == null ? null : pick(snapshot);
    return snapshot == null || picked == null ? [] : usedReports(snapshot, picked).map(({ report: { ref, stations } }) => ({ id: ref.id, rev: ref.rev, stations }));
  } catch { return []; }
}
// 集めたカードの中の津波のカードの、観測点のページの始まりの番号。描く割りの物で、計算し直さない（P4-CHT-D-STATIONS-FROM）。カードか一覧が無ければ null
const stationsFrom = (cards: readonly ShellCard[]): number | null => (made?.last != null && cards.includes(made.last.card) ? made.last.from : null);

export { NAMES, byHeight, counted, cutWords, dayWord, folded, half, heightOf, lowCard, lowestHeight, normalCard, normalMade, rank, reported, stationReports, stationsFrom, timeOf, tsunamiCards, tsunamiLevels, wide };
export type { Height };
