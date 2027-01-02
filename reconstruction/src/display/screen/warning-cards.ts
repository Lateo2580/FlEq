// P4-WARNING-CARD-001 右の列の、気象と土砂災害の警報のカード。届いた値だけから作る。
// 高さは表 p4-warning-card-tables.md §2 で宣言し、DOM で測らない。折る所もここで決める
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardForm, ShellCardSource, ShellClientState, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellGroup, ShellPart } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js"; import { progressOf } from "./client.js";
import { lines } from "./eew-cards.js";
import { DRILL_PLACE } from "./layout.js"; import { formatJstTime } from "./time.js";
import { LAYOUT } from "./tokens.js";
import { CLASSES, groupOf, timeKey, warningsOf } from "./warnings.js";
import type { WarningArea, WarningClass, WarningKind, Warnings } from "./warnings";

const { card: C, quakeCard: Q, space, warningCard: W } = LAYOUT;
const INNER = LAYOUT.right.w - 2 * (space.s5 + C.border), BOX = 2 * space.s2 + W.gap; // BOX は種別の字の箱の、字の外の幅
const UNKNOWN = "区域不明", WIDE = "\u3000";
const ATOM = 5, AGAIN = 4; // 切れない固まりの字の行と、続きのページで出し直す種別の字の行の上限（P4-WCD-AC05 (2)(3)）

const SPECIAL = CLASSES[0];
const OPERATIONS: readonly (readonly [Operation, string])[] = [["normal", ""], ["training", `訓練${WIDE}`], ["test", `試験${WIDE}`]];
// 上下の順（P4-WCD-AC01 (3)）。特別警報と危険警報の間の 4 は、川と火山のカードの場所
const PLACES: Readonly<Record<Operation, readonly number[]>> = { normal: [3, 5, 6], training: [0, 1, 2].map((at) => DRILL_PLACE + at), test: [3, 4, 5].map((at) => DRILL_PLACE + at) };

type Tag = Readonly<{ code: string; text: string; token: string }>;
type Line = { boxes: ShellText[]; names: string; at?: number[] }; // at は、この字の行に在る名前の番目
type KindSet = Readonly<{ key: string; tags: readonly Tag[]; names: readonly string[]; groups: readonly (readonly string[])[] }>; // groups は names と同じ並びの、その名前が表す新着の組（P4-WNA-AC03 (1)）。通常の報だけ
type Pref = Readonly<{ key: string; name: string; sets: readonly KindSet[] }>;

const text = (value: string, token: string | null = null): ShellText => ({ kind: "text", text: value, token });
const group = (token: string, texts: readonly ShellText[]): ShellGroup => ({ kind: "group", token, texts });
const row = (id: string | null, height: number, texts: readonly ShellPart[], continuation: readonly ShellRow[] = [], token = "warn-row"): ShellRow => ({ id, height, token, texts, continuation });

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
function fetching(snapshot: DisplayWireSnapshot): boolean {
  const { current, connection } = snapshot; return connection?.state !== "reconnecting" && connection?.state !== "stopped" && (["weatherCurrent", "landslide"] as const).some((key) => {
    const state = current[key]?.items?.[0]?.confirmation?.state;
    return progressOf(snapshot, current[key]?.unit) === "running" && (state === "partial" || state === "unconfirmed");
  });
}

function cardsOf(snapshot: DisplayWireSnapshot, { areas, times, summaries, faulty }: Warnings): (() => ShellCard)[] {
  const again = fetching(snapshot);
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
    if (prefs.length === 0) continue;
    const keys = new Set(areas.flatMap((area) => (area.operation === operation && area.kinds.some((kind) => cls.codes.includes(kind.code)) ? [timeKey(operation, area.pref)] : [])));
    const latest = [...keys].reduce((top, key) => { const at = times.get(key) ?? ""; return at > top ? at : top; }, "");
    const time = operation === "normal" && again ? "再取得中" : latest === "" ? "時刻不明" : latest.slice(11, 16), coveredName = prefix.trim() || cls.title, id = `warning:${operation}:${cls.key}`;
    const head = headOf(prefix + cls.title, operation === "normal" && cls.level === "lv4", time), place = PLACES[operation][i];
    if (operation === "normal" && cls === SPECIAL) make.push(() => {
      const kinds = new Map<string, { tag: Tag; names: string[] }>();
      for (const pref of prefs) for (const tag of new Map(pref.sets.flatMap((set) => set.tags).map((item) => [item.code + item.text, item])).values()) {
        const key = tag.code + tag.text, held = kinds.get(key) ?? { tag, names: [] };
        kinds.set(key, held); held.names.push(pref.name);
      }
      const rows = sortTags([...kinds.values()].map((item) => item.tag), cls).map((tag) => kinds.get(tag.code + tag.text) ?? { tag, names: [] });
      const form = (names: (own: readonly string[]) => readonly string[]) => fixed([head, ...rows.map((item) => { const [height, texts] = block(fold([item.tag], names(item.names))); return row(null, height, texts); })]);
      // 高さはいちばん後に取り、入らなければ出さない（P4-WCD-AC04 (4)(6)）
      return { ...base, id: "warning:small", place: 0, take: 100, mayHide: true, coveredName, forms: [form((own) => own), form((own) => [`${own.length} 府県`])] };
    });
    make.push(() => ({ ...base, id, place, take: place, coveredName, forms: [{ head: [head], body: bodyOf(prefs, id), maxPages: null, minBodyRows: 1 }] }));
  }
  return make;
}

// 同じ値は、受けた時も描く時も同じカードを返す（津波のカードと同じ）。カードは届いた値だけで決まり、時計を読まない。作れないカードは覚えず、毎回例外にする
const keep = (make: () => ShellCard): (() => ShellCard) => { let card: ShellCard | null = null; return () => (card ??= make()); };
let made: Readonly<{ snapshot: DisplayWireSnapshot; cards: ReturnType<typeof cardsOf> }> | null = null;
const warningCards: ShellCardSource = (snapshot) => {
  if (made?.snapshot !== snapshot) made = { snapshot, cards: cardsOf(snapshot, warningsOf(snapshot)).map(keep) };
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

// 1 つ前に採った値に無かった組が在るか（P4-WCD-AC11）。比べられない時は在るに倒す: 警報が設定の枠に隠れるより、枠が閉じるほうがよい
function addsWarning(last: ShellClientState, next: ShellClientState): boolean {
  try {
    const before = last.snapshot, after = next.snapshot;
    if (before == null || after == null) return true;
    const held = new Set(shownIn(warningsOf(before)));
    for (const item of shownIn(warningsOf(after))) if (!held.has(item)) return true;
    return false;
  } catch { return true; }
}

export { addsWarning, fetching, sortTags, warningCards };
