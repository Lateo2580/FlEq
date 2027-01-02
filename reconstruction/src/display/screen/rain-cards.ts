// P4-HEAVY-RAIN-CARD-001 右の列の、記録的短時間大雨のカード。字の行の部品と高さは気象の警報のカード（warning-cards.ts）の物を使う
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardSource, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import { lines } from "./eew-cards.js"; import { rainsOf } from "./rains.js"; import type { RainReport } from "./rains";
import { formatJstTime } from "./time.js"; import { LAYOUT } from "./tokens.js";
import { fetching, group, INNER, OPERATIONS, PLACES, rainGroups, rainSummary, row, text } from "./warning-cards.js";

const { card: C, quakeCard: Q, rainCard: R, space, warningCard: W } = LAYOUT, TITLE = "記録的短時間大雨";

// 字の行の並び 1 つが、ページの境で離れない 1 かたまり
type Piece = Readonly<{ token: "rain" | "warn"; lines: readonly (readonly ShellText[])[] }>;
// 雨量の欄も折る。「約120ミリ以上」は 1 行に入らず、折らないと場所の字に重なる
function placeOf(amount: string, place: string, time: string): Piece {
  const amounts = lines(amount, C.text, R.amount, 700), places = lines(place, C.text, INNER - R.amount - R.time - R.gap, 400);
  return { token: "rain", lines: Array.from({ length: Math.max(amounts.length, places.length) }, (_, i) => [text(amounts[i] ?? "", "rain-amount"), text(places[i] ?? "", "rain-place"), text(i === 0 ? time : "", "rain-time")]) };
}
// 読めない報は字の 1 行ごとに切れる。1 かたまりにすると、改行の多い文が列の高さを越えうる。「発表」の行だけが前のページに残らないよう、文の 1 行目と離さない
function unreadOf(time: string, value: string): Piece[] {
  const words = value.trimEnd() === "" ? [] : value.trimEnd().split("\n").flatMap((line) => lines(line, C.text, INNER, 400)).map((line) => [text(line)]);
  return [[[text(`${time.slice(11, 16)} 発表`, "rain-time")], ...words.slice(0, 1)], ...words.slice(1).map((line) => [line])].map((own) => ({ token: "warn", lines: own }));
}

function bodyOf(reports: readonly RainReport[], prefix: string, live: boolean): ShellRow[] {
  let pref: string | null = null, loose = false; // loose は、前の報が読めない報だった事
  return reports.flatMap((report) => {
    const head = report.pref !== pref, unread = report.text.kind === "unread", gap = head || unread || loose, groups = rainGroups(report), again = row(null, W.pref, [text(`${report.pref}（続き）`, "warn-pref")]);
    pref = report.pref; loose = unread;
    const pieces = report.text.kind === "unread" ? unreadOf(report.time, report.text.text) : report.text.rows.map(({ amount, place, time }) => placeOf(amount, place, time));
    return pieces.map(({ token, lines: own }, n): ShellRow => {
      const first = n === 0 && gap, top = n === 0 && head, id = `${prefix}:${report.id}:${n}`;
      const made = row(id, (top ? W.pref : 0) + (first ? space.s2 : 0) + Q.line * own.length, [...(top ? [text(report.pref, "warn-pref")] : []), ...own.map((texts, i) => group(`${token}-${i === 0 && first ? "first" : "line"}`, texts))], top ? [] : [again]);
      // 明るくするのは、雨量の 1 行だけか、読めない報の全部の行（P4-HRC-AC05 (1)(2)）
      return live ? { ...made, arrival: { set: unread ? `${prefix}:${report.id}` : id, groups: unread ? groups : [groups[n]] } } : made;
    });
  });
}

function cardsOf(snapshot: DisplayWireSnapshot): (() => ShellCard)[] {
  const { reports, faulty } = rainsOf(snapshot), again = fetching(snapshot, ["briefing"]), base = { column: "right", slot: null, mayHide: false, token: "warn-card", inner: null, report: null, cancelHeight: null, opened: null } as const;
  const headOf = (title: string, time: string, live = true): ShellRow => row(null, Q.head, [group(live ? "warn-title" : "rain-drill", [text(title)]), text(time, "text-sub")], [], "warn-head");
  const make: (() => ShellCard)[] = [];
  // 外した報が在る事は、作れないカード 1 枚で上の中央へ出す（P4-HRC-AC04 (3)）
  if (faulty) make.push(() => { throw new TypeError("P4-HRC-AC04: 大雨の値を読めない"); });
  make.push(...[rainSummary(snapshot)].flatMap((summary) => (summary == null ? [] : [() => {
    const title = "気象防災速報", [place] = PLACES.rain.normal;
    return { ...base, id: "rain:summary", place, take: place, coveredName: title, forms: [{ head: [headOf(title, again ? "再取得中" : formatJstTime(summary.updatedAt, "minute"))], body: [row("rain:summary:0", space.s2 + Q.line, [group("warn-first", [text("内容を表示できません")])])], maxPages: null, minBodyRows: 1 }] };
  }])));
  for (const [operation, prefix] of OPERATIONS) {
    const own = reports.filter((report) => report.operation === operation), live = operation === "normal";
    // 先頭の報が、いちばん新しい（P4-HRC-D-ORDER）
    if (own.length > 0) make.push(() => {
      const id = `rain:${operation}`, [place] = PLACES.rain[operation];
      return { ...base, id, place, take: place, coveredName: prefix.trim() || TITLE, forms: [{ head: [headOf(prefix + TITLE, live && again ? "再取得中" : own[0].time.slice(11, 16), live)], body: bodyOf(own, id, live), maxPages: null, minBodyRows: 1 }] };
    });
  }
  return make;
}

// 同じ値は、受けた時も描く時も同じカードを返す。作れないカードは覚えず、毎回例外にする（気象の警報のカードと同じ）
const keep = (make: () => ShellCard): (() => ShellCard) => { let card: ShellCard | null = null; return () => (card ??= make()); };
let made: Readonly<{ snapshot: DisplayWireSnapshot; cards: ReturnType<typeof cardsOf> }> | null = null;
const rainCards: ShellCardSource = (snapshot) => {
  if (made?.snapshot !== snapshot) made = { snapshot, cards: cardsOf(snapshot).map(keep) };
  return made.cards;
};

export { rainCards };
