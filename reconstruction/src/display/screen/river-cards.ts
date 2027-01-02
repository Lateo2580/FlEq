// P4-RIVER-CARD-001 右の列の、川の氾濫の警報のカード。段ごとに 1 枚で、字の行の部品と高さは気象の警報のカード（warning-cards.ts）の物を使う
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardSource, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import { lines } from "./eew-cards.js"; import { NO_RIVER_NAME, riverGroup, riversOf } from "./rivers.js"; import type { River, RiverLevel, Rivers } from "./rivers";
import { formatJstTime } from "./time.js"; import { LAYOUT } from "./tokens.js";
import { fetching, group, INNER, isOneLine, OPERATIONS, PLACES, row, shrink, text, UNKNOWN, WIDE } from "./warning-cards.js";

const { card: C, quakeCard: Q, space, warningCard: W } = LAYOUT, BOLD = "warn-bold", START = space.s2 + Q.line;
// 上からの順と、見出しの字（P4-RVC-AC01、P4-RVC-D-WORDS）
const KINDS: readonly (readonly [level: RiverLevel, title: string])[] = [[5, "氾濫特別警報"], [null, "氾濫情報"], [4, "氾濫危険警報"], [3, "氾濫警報"]];

const unknownWord = (name: string): string => (name === "" ? "レベル不明" : shrink(`レベル不明（${name}`, 0, "）", C.text));
// 字の行の始まり。head は、続きのページで川の名前の下に出し直す字。groups は、この行に在る新着の組
type Line = Readonly<{ first: boolean; texts: readonly ShellText[]; head?: ShellText; groups: readonly string[] }>;
function linesOf(river: River): Line[] {
  const { unknown, overflow, prefs, omitted } = river, line = (groups: readonly string[], ...texts: readonly ShellText[]): Line => ({ first: true, texts, groups }), lost = (count: number) => (count === 0 ? [] : [`${UNKNOWN} ${count}`]);
  const out = [...(overflow ? [line([riverGroup(river, "氾濫発生")], text("氾濫発生", BOLD))] : []), ...(unknown == null ? [] : [line([riverGroup(river, "レベル不明")], text(unknownWord(unknown)))])];
  for (const { name, cities, lost: count } of prefs) {
    if (name == null && cities.length === 0) { out.push(...lost(count).map((word) => line([riverGroup(river, null, null)], text(word)))); continue; }
    const head = text(shrink(name ?? UNKNOWN, 0, "", C.text), BOLD), rows = [""], groups: string[][] = [[]];
    for (const [i, city] of [...cities, ...lost(count)].entries()) {
      const joined = rows[rows.length - 1] + (i === 0 ? WIDE : " ") + city;
      const news = riverGroup(river, name, cities[i] ?? null);
      // 1 つの名前は分けない。1 つで 1 行を越える時だけ、字の間で折り、折れた行の全部に組を付ける（P4-RVC-AC07 (2)、P4-RVA-AC03 (2)）
      if (isOneLine((rows.length === 1 ? head.text : "") + joined, C.text)) { rows[rows.length - 1] = joined; groups[rows.length - 1].push(news); } else { const own = lines(city, C.text, INNER, 400); groups.push(...own.map(() => [news])); rows.push(...own); }
    }
    out.push(...rows.map((names, i) => (i === 0 ? line(groups[i], head, ...(names === "" ? [] : [text(names)])) : { first: false, texts: [text(names)], head, groups: groups[i] })));
  }
  if (omitted > 0) out.push(line([riverGroup(river)], text(`ほか ${omitted} 地区`)));
  return prefs.length === 0 && omitted === 0 ? [...out, line([riverGroup(river)], text("市町村の名前を表示できません"))] : out;
}
// 切る所は字の 1 行ごと。川の名前と、その下の 1 行目は切り離さない（P4-RVC-AC05 (2)）
function bodyOf(rivers: readonly River[], prefix: string): ShellRow[] {
  return rivers.flatMap((river) => {
    const name = (tail: string) => text(shrink(river.name, 6, tail, W.prefText), "warn-pref"), again = row(null, W.pref, [name("（続き）")]);
    let start = 0;
    return linesOf(river).map(({ first, texts, head, groups }, n) => {
      if (first) start = n; // 同じ府県の折り返した行は、始まりの行と同じ印で一緒に明るくする（P4-RVA-AC03 (2)）
      return { ...row(`${prefix}:${river.id}:${n}`, (n === 0 ? W.pref : 0) + (first ? START : Q.line), [...(n === 0 ? [name("")] : []), group(first ? "warn-first" : "warn-line", texts)],
        n === 0 ? [] : head == null ? [again] : [again, row(null, START, [group("warn-first", [head])])]),
        arrival: { set: `${prefix}:${river.id}:${start}`, groups: n === 0 ? [riverGroup(river), ...groups] : groups } };
    });
  });
}

function cardsOf(snapshot: DisplayWireSnapshot, { rivers, summary, faulty }: Rivers): (() => ShellCard)[] {
  const again = fetching(snapshot, ["flood"]), base = { column: "right", slot: null, mayHide: false, token: "warn-card", inner: null, report: null, cancelHeight: null, opened: null } as const;
  const headOf = (title: string, level: RiverLevel, time: string): ShellRow =>
    row(null, Q.head, [group(level == null ? "warn-title" : "river-title", [...(level == null ? [] : [text(`レベル${level}`, `river-level-lv${level}`)]), text(title)]), text(time, "text-sub")], [], "warn-head");
  const make: (() => ShellCard)[] = [];
  // 読めない川が在る事は、作れないカード 1 枚で上の中央へ出す（P4-RVC-AC06 (4)）
  if (faulty) make.push(() => { throw new TypeError("P4-RVC-AC06: 洪水の値を読めない"); });
  for (const [kind, [level, title]] of KINDS.entries()) {
    if (summary != null && summary.level === level) make.push(() => {
      // 2 行は 1 つの本文の行。head に置くと、ページを送らず全部のページに出る（P4-RVC-AC06 (3)）
      const place = PLACES.river.normal[kind], lost = row("river:summary:0", START + Q.line, [group("warn-first", [text(summaryWord(level))]), group("warn-line", [text(NO_RIVER_NAME)])]);
      return { ...base, id: "river:summary", place, take: place, coveredName: title, forms: [{ head: [headOf("洪水", null, again ? "再取得中" : formatJstTime(summary.updatedAt, "minute"))], body: [lost], maxPages: null, minBodyRows: 1 }] };
    });
    for (const [operation, prefix] of OPERATIONS) {
      const own = rivers.filter((river) => river.operation === operation && river.level === level), live = operation === "normal";
      if (own.length > 0) make.push(() => {
        const id = `river:${operation}:${level ?? "unknown"}`, place = PLACES.river[operation][kind], time = live && again ? "再取得中" : formatJstTime(own[0].at, "minute");
        return { ...base, id, place, take: place, coveredName: prefix.trim() || title, forms: [{ head: [headOf(prefix + title, live ? level : null, time)], body: bodyOf(own, id), maxPages: null, minBodyRows: 1 }] };
      });
    }
  }
  return make;
}
const summaryWord = (level: RiverLevel): string => (level == null ? "レベル不明" : `${KINDS.find(([of]) => of === level)?.[1]}まで出ています`);

// 同じ値は、受けた時も描く時も同じカードを返す。作れないカードは覚えず、毎回例外にする（気象の警報のカードと同じ）
const keep = (make: () => ShellCard): (() => ShellCard) => { let card: ShellCard | null = null; return () => (card ??= make()); };
let made: Readonly<{ snapshot: DisplayWireSnapshot; cards: ReturnType<typeof cardsOf> }> | null = null;
const riverCards: ShellCardSource = (snapshot) => {
  if (made?.snapshot !== snapshot) made = { snapshot, cards: cardsOf(snapshot, riversOf(snapshot)).map(keep) };
  return made.cards;
};

export { riverCards };
