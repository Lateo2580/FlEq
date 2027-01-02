// P4-WARNING-CARD-001 右の列の、気象と土砂災害の警報のカード。届いた値だけから作る。
// 高さは表 p4-warning-card-tables.md §2 で宣言し、DOM で測らない。折る所もここで決める
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardForm, ShellCardSource, ShellClientState, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js"; import { progressOf } from "./client.js";
import { lines } from "./eew-cards.js";
import { DRILL_PLACE } from "./layout.js"; import { rainsOf } from "./rains.js"; import type { RainReport, Rains } from "./rains"; import { NO_RIVER_NAME, riverGroups, riversOf } from "./rivers.js"; import type { River, Rivers } from "./rivers"; import { formatJst, formatJstTime } from "./time.js";
import { LAYOUT } from "./tokens.js";
import { dayTime, isNews, isResidential, volcanoesOf } from "./volcano-cards.js"; import type { Volcano } from "./volcano-cards"; import { CLASSES, groupOf, timeKey, warningsOf } from "./warnings.js";
import type { WarningArea, WarningClass, WarningKind, Warnings } from "./warnings";

const { card: C, quakeCard: Q, space, warningCard: W } = LAYOUT;
const INNER = LAYOUT.right.w - 2 * (space.s5 + C.border), BOX = 2 * space.s2 + W.gap; // BOX は種別の字の箱の、字の外の幅
const UNKNOWN = "区域不明", WIDE = "\u3000";
const ATOM = 5, AGAIN = 4; // 切れない固まりの字の行と、続きのページで出し直す種別の字の行の上限（P4-WCD-AC05 (2)(3)）

const SPECIAL = CLASSES[0];
const OPERATIONS: readonly (readonly [Operation, string])[] = [["normal", ""], ["training", `訓練${WIDE}`], ["test", `試験${WIDE}`]];
// 右の列の上下の順。番号の表は P4-HRC-AC08 で、カードの種類ごとに 1 行。同じ番号のカードは、並びの先の物が上
const PLACES = {
  warning: { normal: [3, 5, 6], training: [0, 1, 2].map((at) => DRILL_PLACE + at), test: [3, 4, 5].map((at) => DRILL_PLACE + at) }, // 特別警報・危険警報・警報（P4-WCD-AC01 (3)）
  river: { normal: [3.1, 3.2, 5.1, 5.3], training: Array<number>(4).fill(DRILL_PLACE + 2.1), test: Array<number>(4).fill(DRILL_PLACE + 5.1) }, // レベル5・段の分からない川・レベル4・レベル3（P4-RVC-AC01 (3)）
  rain: { normal: [5.2], training: [DRILL_PLACE + 2.3], test: [DRILL_PLACE + 5.3] }, // 記録的短時間大雨と、気象防災速報の要約
  volcano: { normal: [3.3, 5.4, 6.1], training: [DRILL_PLACE + 2.2, DRILL_PLACE + 2.4, DRILL_PLACE + 2.4], test: [DRILL_PLACE + 5.2, DRILL_PLACE + 5.4, DRILL_PLACE + 5.4] }, // 居住地域・火口周辺の 24 時間の内と後。訓練・試験は境で動かない（P4-VCC-AC02 (6)・AC04 (1)）
} as const satisfies Readonly<Record<string, Readonly<Record<Operation, readonly number[]>>>>;

type Tag = Readonly<{ code: string; text: string; token: string }>;
type Line = { boxes: ShellText[]; names: string; at?: number[] }; // at は、この字の行に在る名前の番目
type KindSet = Readonly<{ key: string; tags: readonly Tag[]; names: readonly string[]; groups: readonly (readonly string[])[] }>; // groups は names と同じ並びの、その名前が表す新着の組（P4-WNA-AC03 (1)）。通常の報だけ
type Pref = Readonly<{ key: string; name: string; sets: readonly KindSet[] }>;

const text = (value: string, token: string | null = null): ShellText => ({ kind: "text", text: value, token });
const group = (token: string, texts: readonly ShellText[]): ShellGroup => ({ kind: "group", token, texts });
const row = (id: string | null, height: number, texts: readonly ShellPart[], continuation: readonly ShellRow[] = [], token = "warn-row"): ShellRow => ({ id, height, token, texts, continuation });

const isOneLine = (value: string, size: number, width = INNER): boolean => lines(value, size, width, 700).length === 1;
// 1 行に入らない字を縮める。終わりの keep 字と tail は残し、その前を「…」にする（P4-RVC-AC02 (1)）
function shrink(value: string, keep: number, tail: string, size: number, width = INNER): string {
  if (isOneLine(value + tail, size, width)) return value + tail;
  const chars = [...value], end = `…${keep === 0 ? "" : chars.slice(-keep).join("")}${tail}`;
  let front = "";
  // 入る分だけを先頭から足す。長い名前でも、量るのは 1 行に入る字の数まで
  for (const char of chars.slice(0, -keep - 1)) { if (!isOneLine(front + char + end, size, width)) break; front += char; }
  return front + end;
}

function tagOf(kind: WarningKind, cls: WarningClass, operation: Operation): Tag {
  const name = (kind.name ?? "").replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)).replace(/(?:特別警報|危険警報|警報)$/, "");
  return { code: kind.code, text: name === "" ? "種別不明" : name, token: operation !== "normal" ? "warn-tag-train" : cls.staged.includes(kind.code) ? `warn-tag-${cls.level}` : "warn-tag" };
}
const cityName = (city: string): string | null => areaName("weatherCity", city) ?? areaName("floodCity", city);
const sortTags = <T extends Readonly<{ code: string }>>(tags: readonly T[], cls: WarningClass): T[] =>
  [...tags].sort((a, b) => Number(cls.staged.includes(b.code)) - Number(cls.staged.includes(a.code)) || (a.code < b.code ? -1 : 1));

// 区分 1 つの府県と、種別の組。どこの市町村か分からない物は、その府県の最後に「区域不明」（P4-WCD-AC02 (5)〜(7)）
function prefsOf(areas: readonly WarningArea[], operation: Operation, cls: WarningClass): Pref[] {
  const prefs = new Map<string, Readonly<{ name: string; cities: { city: string; tags: readonly Tag[] }[]; upper: Map<string, Tag & Readonly<{ groups: string[] }>> }>>();
  const groupsOf = (place: string, tags: readonly Tag[]) => (operation === "normal" ? tags.map((tag) => groupOf(place, tag.code)) : []);
  for (const area of areas) {
    if (area.operation !== operation) continue;
    const tags = sortTags(area.kinds.filter((kind) => cls.codes.includes(kind.code)).map((kind) => tagOf(kind, cls, operation)), cls);
    if (tags.length === 0) continue;
    const known = areaName("pref", area.pref), key = known == null ? UNKNOWN : area.pref;
    if (!prefs.has(key)) prefs.set(key, { name: known ?? UNKNOWN, cities: [], upper: new Map() });
    if (area.city != null) prefs.get(key)?.cities.push({ city: area.city, tags }); else for (const tag of tags) { const upper = prefs.get(key)?.upper; upper?.set(tag.code, { ...tag, groups: [...upper.get(tag.code)?.groups ?? [], ...groupsOf(area.pref, [tag])] }); }
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // 「区域不明」は数字より後ろに並ぶ
  return [...prefs].sort(([a], [b]) => order(a, b)).map(([key, { name, cities, upper }]) => {
    const sets = new Map<string, { tags: readonly Tag[]; names: string[]; groups: string[][]; lost: number; lostGroups: string[] }>();
    for (const { city, tags } of cities.sort((a, b) => order(a.city, b.city))) {
      const id = tags.map((tag) => tag.code + tag.text).join(","), set = sets.get(id) ?? { tags, names: [], groups: [], lost: 0, lostGroups: [] }, own = cityName(city);
      sets.set(id, set);
      if (own == null) { set.lost++; set.lostGroups.push(...groupsOf(city, tags)); } else { set.names.push(own); set.groups.push(groupsOf(city, tags)); }
    }
    return { key, name, sets: [...[...sets].map(([id, { tags, names, groups, lost, lostGroups }]) => ({ key: id, tags, names: lost === 0 ? names : [...names, `${UNKNOWN} ${lost}`], groups: [...groups, lostGroups] })),
      ...sortTags([...upper.values()], cls).map((tag) => ({ key: `upper:${tag.code}`, tags: [tag], names: [UNKNOWN], groups: [upper.get(tag.code)?.groups ?? []] }))] };
  });
}

// 字の行へ折る。種別の字は箱の間、名前は名前の間だけ。1 行を越える種別の字だけ、字の間で折る（P4-WCD-AC07 (2)）
const inLine = (boxes: readonly ShellText[], names: string): boolean => lines(boxes.map((box) => box.text).join("") + names, C.text, INNER - BOX * boxes.length, 400).length === 1;
function fold(tags: readonly Tag[], names: readonly string[]): Line[] {
  const out: Line[] = [{ boxes: [], names: "" }];
  for (const tag of tags) for (const piece of lines(tag.text, C.text, INNER - BOX, 700)) {
    const box = tagText(tag, piece), last = out[out.length - 1];
    if (last.boxes.length === 0 || inLine([...last.boxes, box], "")) last.boxes.push(box); else out.push({ boxes: [box], names: "" });
  }
  for (const [i, name] of names.entries()) {
    const last = out[out.length - 1], joined = `${last.names}${i === 0 ? WIDE : " "}${name}`;
    if (inLine(last.boxes, joined)) { last.names = joined; last.at = [...last.at ?? [], i]; } else out.push({ boxes: [], names: name, at: [i] });
  }
  return out;
}
const tagText = (tag: Tag, piece: string): ShellText => text(piece, tag.token);
const lineOf = (line: Line, first: boolean): ShellGroup => group(first ? "warn-first" : "warn-line", [...line.boxes, ...(line.names === "" ? [] : [text(line.names)])]);
// 種別の組の始まりの行（間 8px から）
const block = (folded: readonly Line[]): readonly [height: number, texts: ShellGroup[]] => [space.s2 + Q.line * folded.length, folded.map((line, i) => lineOf(line, i === 0))];

function bodyOf(prefs: readonly Pref[], prefix: string): ShellRow[] {
  return prefs.flatMap((pref) => pref.sets.flatMap((set, at) => {
    const folded = fold(set.tags, set.names), tagged = folded.filter((line) => line.boxes.length > 0).length, whole = folded.findIndex((line) => line.names !== "") + 1;
    const again = row(null, W.pref, [text(`${pref.name}（続き）`, "warn-pref")]), [height, texts] = block(folded.slice(0, Math.min(tagged, AGAIN)).map((line) => ({ ...line, names: "" })));
    const tags = row(null, height, texts), atom = whole > ATOM ? 1 : whole;
    const cuts = [folded.slice(0, atom), ...folded.slice(atom).map((line) => [line])];
    let from = 0;
    return cuts.map((part, n) => {
      const start = from, [first, own] = start === 0 ? block(part) : [Q.line * part.length, part.map((line) => lineOf(line, false))], head = start === 0 && at === 0;
      from += part.length;
      // 印は、この行に名前の在る組と、同じ種別の並びの行どうしを結ぶ字（P4-WNA-AC05 (1)）
      return { ...row(`${prefix}:${pref.key}:${set.key}:${n}`, first + (head ? W.pref : 0), [...(head ? [text(pref.name, "warn-pref")] : []), ...own], head ? [] : start < tagged ? [again] : [again, tags]),
        arrival: { set: `${prefix}:${pref.key}:${set.key}`, groups: part.flatMap(({ at = [] }) => at.flatMap((i) => set.groups[i])) } };
    });
  }));
}

// 値を取り直している間（P4-WCD-AC06 (1)）。上の中央の「再取得中」の行（frame.ts の domainRows）と同じ条件
function fetching(snapshot: DisplayWireSnapshot, domains: readonly ("weatherCurrent" | "landslide" | "flood" | "briefing" | "volcano")[]): boolean {
  const { current, connection } = snapshot; return connection?.state !== "reconnecting" && connection?.state !== "stopped" && domains.some((key) => {
    const state = current[key]?.items?.[0]?.confirmation?.state;
    return progressOf(snapshot, current[key]?.unit) === "running" && (state === "partial" || state === "unconfirmed");
  });
}

// 小さい「特別警報」のカードの、川と火山の行（P4-RVC-AC04 (2)(3)、P4-VCC-AC04 (3)）。字の行は合わせて 3 行まで。入らなければ「ほか N」で、落ちるのは発表の古い物から
type Small = Readonly<{ tag: Tag; names: readonly string[]; at: number | null; fixed: boolean }>; // fixed は、名前を出せない事を書く行（川の要約）
const RIVER_TAG: Tag = { code: "", text: "レベル5氾濫", token: "warn-tag-lv5" }, VOLCANO_TAG: Tag = { code: "", text: "噴火警報", token: "warn-tag-lv5" }, RIVER_LINES = 3;
const joins = ({ tag, names }: Small): boolean => isOneLine(tag.text + WIDE + names[0], C.text, INNER - BOX);
function smallRow(own: Small, count: number): ShellRow {
  const { tag, names } = own, joined = joins(own) ? 1 : 0, room = count - 1 + joined, tagged = (word: string): Line => ({ boxes: [tagText(tag, tag.text)], names: word === "" ? "" : WIDE + word });
  const kept = names.length <= room ? names : [...names.slice(0, room - 1), `ほか ${names.length - room + 1}`];
  // 名前が 1 つも残らない時は、名前の代わりに数
  const [height, texts] = block(names.length > room && room < 2 ? [tagged(`${names.length} 件`)] : [tagged(joined === 1 ? kept[0] : ""), ...kept.slice(joined).map((name) => ({ boxes: [], names: name }))]);
  return row(null, height, texts);
}
function smallsOf(five: readonly River[], summary: Rivers["summary"], volcanoes: readonly Volcano[]): Small[] {
  const river: Small[] = summary?.level === 5 ? [{ tag: RIVER_TAG, names: [NO_RIVER_NAME], at: summary.updatedAt, fixed: true }] : five.length === 0 ? [] : [{ tag: RIVER_TAG, names: five.map(({ name }) => shrink(name, 6, "", C.text)), at: five[0].at, fixed: false }];
  const volcano: Small[] = volcanoes.length === 0 ? [] : [{ tag: VOLCANO_TAG, names: volcanoes.map(({ name }) => shrink(name, 6, "", C.text)), at: volcanoes[0].at, fixed: false }];
  return [...river, ...volcano].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || 0);
}
function smallRows(all: readonly Small[]): ShellRow[] {
  const wide = all.find(({ fixed }) => fixed) ?? all.find((own) => own.names.length > 1 || !joins(own));
  return all.map((own) => smallRow(own, all.length === 1 ? RIVER_LINES : own === wide ? 2 : 1));
}

function cardsOf(snapshot: DisplayWireSnapshot, { areas, times, summaries, faulty }: Warnings, { rivers, summary: flood }: Rivers, nowMs: number): (() => ShellCard)[] {
  const again = fetching(snapshot, ["weatherCurrent", "landslide"]), five = rivers.filter((river) => river.operation === "normal" && river.level === 5), hasFlood = five.length > 0 || flood?.level === 5;
  const volcanoes = volcanoesOf(snapshot).volcanoes.filter((own) => own.operation === "normal" && isResidential(own)).sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || 0), smalls = smallsOf(five, flood, volcanoes);
  const base = { column: "right", slot: null, mayHide: false, token: "warn-card", inner: null, report: null, cancelHeight: null, opened: null } as const;
  const headOf = (title: string, level: boolean, time: string): ShellRow =>
    row(null, Q.head, [group("warn-title", [...(level ? [text("レベル4", "warn-level")] : []), text(title)]), text(time, "text-sub")], [], "warn-head");
  const fixed = (head: readonly ShellRow[]): ShellCardForm => ({ head, body: [], maxPages: null, minBodyRows: 0 });
  const make: (() => ShellCard)[] = [];
  // 読めない値が在る事は、作れないカード 1 枚で上の中央へ出す（P4-WCD-AC06 (5)）
  if (faulty) make.push(() => { throw new TypeError("P4-WCD-AC06: 気象か土砂の値を読めない"); });
  const severe = summaries.flatMap((item) => { const cls = CLASSES.find((entry) => entry.severity === item.severity); return cls == null ? [] : [{ ...item, reach: cls.title }]; });
  for (const [i, { domain, reach, updatedAt }] of severe.entries()) make.push(() => {
    const title = domain === "weather" ? "気象警報" : "土砂災害", place = domain === "weather" ? 1 : 2;
    const [height, texts] = block([{ boxes: [], names: `${reach}まで出ています` }]);
    return { ...base, id: `warning:summary:${domain}`, place, take: place, coveredName: reach, forms: [fixed([headOf(title, false, again ? "再取得中" : formatJstTime(updatedAt, "minute")),
      row(null, height, texts), ...(i === 0 ? [row(null, Q.line, [lineOf({ boxes: [], names: "市町村の名前を表示できません" }, false)])] : [])])] };
  });
  for (const [operation, prefix] of OPERATIONS) for (const [i, cls] of CLASSES.entries()) {
    const prefs = prefsOf(areas, operation, cls);
    const small = operation === "normal" && cls === SPECIAL && (prefs.length > 0 || smalls.length > 0);
    if (prefs.length === 0 && !small) continue;
    const keys = new Set(areas.flatMap((area) => (area.operation === operation && area.kinds.some((kind) => cls.codes.includes(kind.code)) ? [timeKey(operation, area.pref)] : [])));
    const latest = [...keys].reduce((top, key) => { const at = times.get(key) ?? ""; return at > top ? at : top; }, "");
    const time = operation === "normal" && again ? "再取得中" : latest === "" ? "時刻不明" : latest.slice(11, 16), coveredName = prefix.trim() || cls.title, id = `warning:${operation}:${cls.key}`;
    const head = headOf(prefix + cls.title, operation === "normal" && cls.level === "lv4", time), place = PLACES.warning[operation][i];
    if (small) make.push(() => {
      // 時刻と「再取得中」は、このカードに載っている物の分だけで決める（P4-RVC-AC04 (4)）
      const top = [latest, ...(hasFlood ? [formatJst(five[0]?.at ?? flood?.updatedAt ?? null)] : [])].reduce((a, b) => (/^\d/.test(b) && b > a ? b : a), ""), erupted = volcanoes[0]?.at ?? null, volcanic = dayTime(erupted, nowMs);
      const time = volcanic !== "" && formatJst(erupted) >= top ? volcanic : top === "" ? "時刻不明" : top.slice(11, 16); // 噴火警報の時刻なら、今日以外は日付（P4-VCC-AC04 (4)）
      const busy = (prefs.length > 0 && again) || (hasFlood && fetching(snapshot, ["flood"])) || (volcanoes.length > 0 && fetching(snapshot, ["volcano"])), own = headOf(cls.title, false, busy ? "再取得中" : time);
      const kinds = new Map<string, { tag: Tag; names: string[] }>();
      for (const pref of prefs) for (const tag of new Map(pref.sets.flatMap((set) => set.tags).map((item) => ({ ...item, text: shrink(item.text, 0, "", C.text, INNER - BOX) })).map((item) => [item.code + item.text, item])).values()) { // 長い種別の字は 1 行に縮める。全文は下のカードに出る（P4-WCD-AC04 (2)）
        const key = tag.code + tag.text, held = kinds.get(key) ?? { tag, names: [] };
        kinds.set(key, held); held.names.push(pref.name);
      }
      const rows = sortTags([...kinds.values()].map((item) => item.tag), cls).map((tag) => kinds.get(tag.code + tag.text) ?? { tag, names: [] });
      const form = (names: (own: readonly string[]) => readonly string[]) => fixed([own, ...rows.map((item) => { const [height, texts] = block(fold([item.tag], names(item.names))); return row(null, height, texts); }), ...smallRows(smalls)]);
      // 短い形: 気象の箱とその府県名、次の行から川と噴火の箱。川・噴火の箱は、気象の府県の物と読まれないよう行を分ける。どちらかが無い日は、その行を作らない
      const all = prefs.map(({ name }) => name).join(" "), where = isOneLine(all, C.text) ? all : `${prefs.length} 府県`, [height, texts] = block([...fold(rows.map(({ tag }) => tag), where === "" ? [] : [where]), ...fold(smalls.map(({ tag }) => tag), [])].filter(({ boxes, names }) => boxes.length > 0 || names !== ""));
      // 高さはいちばん後に取り、短い形も入らなければ出さない（P4-WCD-AC04 (4)(6)）
      return { ...base, id: "warning:small", place: 0, take: 100, mayHide: true, coveredName, forms: [form((own) => own), form((own) => [`${own.length} 府県`])], lastForms: [fixed([own, row(null, height, texts)])] };
    });
    if (prefs.length > 0) make.push(() => ({ ...base, id, place, take: place, coveredName, forms: [{ head: [head], body: bodyOf(prefs, id), maxPages: null, minBodyRows: 1 }] }));
  }
  return make;
}

// 同じ値は、受けた時も描く時も同じカードを返す（津波のカードと同じ）。カードは届いた値と、小さいカードの日付を決める今日の日付で決まる。作れないカードは覚えず、毎回例外にする
const keep = (make: () => ShellCard): (() => ShellCard) => { let card: ShellCard | null = null; return () => (card ??= make()); };
let made: Readonly<{ snapshot: DisplayWireSnapshot; today: string; cards: ReturnType<typeof cardsOf> }> | null = null;
const warningCards: ShellCardSource = (snapshot, nowMs) => {
  const today = formatJst(nowMs).slice(0, 10);
  if (made?.snapshot !== snapshot || made.today !== today) made = { snapshot, today, cards: cardsOf(snapshot, warningsOf(snapshot), riversOf(snapshot), nowMs).map(keep) };
  return made.cards;
};

// 右の列に描く中身の組（P4-WCD-AC11 (1)）。名前の無い市町村と、市町村の分からない種別は、カードの「区域不明」と同じく府県までで数える
function* shownIn({ areas, summaries }: Warnings): Generator<string> {
  for (const { operation, pref, city, kinds } of areas) {
    const place = city != null && cityName(city) != null ? city : areaName("pref", pref) == null ? UNKNOWN : `${UNKNOWN}${pref}`;
    for (const { code } of kinds) { const cls = CLASSES.find(({ codes }) => codes.includes(code)); if (cls != null) yield [operation, cls.key, place, code].join("|"); }
  }
  for (const { domain, severity } of summaries) if (CLASSES.some((cls) => cls.severity === severity)) yield [domain, severity].join("|");
}

// 川の分（P4-RVC-AC10 (1)）。川の id は運用区分を含む。組は新着と同じ物で、段が替われば別の組と見る（P4-RVA-AC05 (1)）
function* riversIn({ rivers, summary }: Rivers): Generator<string> {
  for (const { stage, own, cities } of rivers.map(riverGroups)) for (const group of [...own, ...cities]) yield `${stage}${group}`;
  if (summary != null) yield JSON.stringify(["flood", summary.level]);
}

// 記録的短時間大雨の組（P4-HRC-AC05 (1)）。報の番号と発表の時刻は入れない。雨量の行と同じ並びで、読めない報は 1 つ
const rainGroups = ({ pref, text: read }: RainReport): string[] => (read.kind === "unread" ? [[pref, read.text]] : read.rows.map(({ amount, place, time }) => [pref, amount, place, time])).map((item) => `rain:${JSON.stringify(item)}`);
function* rainsIn({ reports, summary }: Rains): Generator<string> {
  for (const report of reports) for (const item of rainGroups(report)) yield `${report.operation}|${item}`;
  if (summary != null) yield "rain|summary";
}

// 1 つ前に採った値に無かった組が在るか（P4-WCD-AC11）。比べられない時は在るに倒す: 警報が設定の枠に隠れるより、枠が閉じるほうがよい
function addsWarning(last: ShellClientState, next: ShellClientState): boolean {
  try {
    const before = last.snapshot, after = next.snapshot;
    if (before == null || after == null) return true;
    const held = new Set([...shownIn(warningsOf(before)), ...riversIn(riversOf(before)), ...rainsIn(rainsOf(before))]);
    for (const item of [...shownIn(warningsOf(after)), ...riversIn(riversOf(after)), ...rainsIn(rainsOf(after))]) if (!held.has(item)) return true;
    // 火山は、新着と同じ比べ（P4-VCC-AC07）
    const was = volcanoesOf(before), now = volcanoesOf(after), known = new Map(was.volcanoes.map((own) => [own.id, own]));
    return (now.summary != null && was.summary == null) || now.volcanoes.some((own) => isNews(known.get(own.id), own));
  } catch { return true; }
}

export { addsWarning, cityName, fetching, group, INNER, isOneLine, OPERATIONS, PLACES, rainGroups, row, shrink, sortTags, text, UNKNOWN, warningCards, WIDE };
