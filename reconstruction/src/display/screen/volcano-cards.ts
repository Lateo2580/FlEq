// P4-VOLCANO-CARD-001 右の列の、噴火警報（居住地域）と火口周辺警報のカード。字の行の部品と高さは気象の警報のカード（warning-cards.ts）の物を使う。
// warning-cards.ts と互いに読み合うので、あちらの値は関数の中でだけ使う
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { ShellCard, ShellCardSource, ShellRow, ShellText } from "../../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, VocabItemOf } from "../../../contracts/p4-display-wire.types";
import type { ShellGroup } from "../../../contracts/p4-shell-types.types";
import { areaName } from "./area-names.js"; import { lines } from "./eew-cards.js";
import { formatJst, formatJstTime } from "./time.js"; import { LAYOUT } from "./tokens.js"; import { half } from "./tsunami-cards.js";
import { cityName, fetching, group, INNER, isOneLine, OPERATIONS, PLACES, row, shrink, text, UNKNOWN, WIDE } from "./warning-cards.js";

const { card: C, quakeCard: Q, space, warningCard: W } = LAYOUT, BOLD = "warn-bold", DAY_MS = 86_400_000;
// 重い順の区分（P4-VCC-AC02 (2)・AC04 (2)）。前の 4 つが居住地域で、表に無い番号は最後。字も番号で決める: 名前の空いた電文が、同じ小見出しのほかの火山の「避難」を消さない
const KINDS: readonly (readonly [code: string, name: string, level: number | null])[] = [["15", "避難", 5], ["25", "居住地域厳重警戒", null], ["14", "高齢者等避難", 4], ["24", "山麓厳重警戒", null], ["13", "入山規制", 3], ["23", "入山危険", null], ["12", "火口周辺規制", 2], ["22", "火口周辺危険", null], ["36", "周辺海域警戒", null]];
const RESIDENTIAL = 4, LEVEL_BOX = C.text * 4 + space.s2 * 2 + space.s3, RELEASED = "噴火予報：警報解除"; // RELEASED は、対象市町村の一覧の区分の字（気象庁のコード表 81 の 04）
const ENDED: readonly string[] = ["11", "21", "35"]; // 警報でない区分（受信側の activeKind と同じ）

type Stamp = readonly [reportMs: number, controlMs: number | null];
type Kind = Readonly<{ code: string; name: string; level: number | null; weight: number }>;
type VolcanoPref = Readonly<{ name: string | null; cities: readonly string[]; lost: number }>; // name が null は、府県の引けない番号
// kind は陸と海上の重い方で、other はもう一方。at は 2 つの発表の新しい方（P4-VCC-D-SEA）。sentence と prefs は陸の警報の物
type Volcano = Readonly<{ id: string; operation: Operation; code: string; name: string; kind: Kind; other: Kind | null; land: Stamp | null; sea: Stamp | null; at: number | null;
  sentence: string; prefs: readonly VolcanoPref[]; unread: boolean; unconfirmed: boolean }>;
// summary は要約で届いた時だけ。faulty は、使う欄が欠けるか型の違う火山が在るか、値の全体を読めない事。read は、火山ごとの値を読めた事（P4-VCC-AC05・AC06 (3)）
type Volcanoes = Readonly<{ volcanoes: readonly Volcano[]; summary: Readonly<{ updatedAt: number | null }> | null; faulty: boolean; read: boolean }>;

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを、読む前に確かめる（rivers.ts と同じ）
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("volcano value"); return value; }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("volcano list"); return value; }
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("volcano word"); return value; }
function stamp(value: unknown): Stamp | null {
  if (value == null) return null;
  const [report, control]: readonly unknown[] = Array.isArray(value) ? value : [];
  if (!Array.isArray(value) || value.length !== 2 || typeof report !== "number" || (control !== null && typeof control !== "number")) throw new TypeError("volcano time");
  return [report, control];
}

function readVolcano(item: VocabItemOf<"volcano.alert">): Volcano | null {
  const facts = new Map(list(item.facts).map((fact) => list<unknown>(fact)).map(([key, value]) => [key, value]));
  const flag = (name: string): boolean => among(facts.get(name), true, false) === true;
  const kinds = ["landKind", "marineKind"].flatMap((side): Kind[] => {
    const code = facts.get(`${side}.code`), condition = facts.get(`${side}.condition`);
    if (code === null || ENDED.includes(str(code)) || (condition !== null && str(condition).includes("解除"))) return [];
    const at = KINDS.findIndex(([own]) => own === code);
    return [at < 0 ? { code: str(code), name: half(str(facts.get(`${side}.name`))).trim() || "種別不明", level: null, weight: KINDS.length } : { code: str(code), name: KINDS[at][1], level: KINDS[at][2], weight: at }];
  }).sort((a, b) => a.weight - b.weight);
  if (kinds.length === 0) return null;
  const warned = item.warned ?? null;
  if (warned !== null && (typeof warned !== "object" || Array.isArray(warned))) throw new TypeError("volcano warned"); // 「時刻なし」と描くと、範囲の文と市町村が黙って消える
  const land = stamp(warned?.land), sea = stamp(warned?.sea), prefs = new Map<string | null, { cities: Set<string>; lost: Set<string> }>();
  let omitted = 0;
  for (const part of list(item.lists)) if (among(part.role, "municipalities", "marineAreas", "unreadable", "marineUnreadable") === "municipalities") {
    if (part.label != null && str(part.label) === RELEASED) continue; // 警報が解除された市町村は、対象として並べない（P4-VCC-AC03 (2)）
    if (!Number.isSafeInteger(part.omitted) || part.omitted < 0) throw new TypeError("volcano omitted");
    omitted += part.omitted;
    for (const [cell] of list(part.rows).map((cells) => list<unknown>(cells))) {
      const code = str(cell), pref = areaName("pref", code.slice(0, 2)), own = prefs.get(pref) ?? { cities: new Set<string>(), lost: new Set<string>() }, city = pref == null ? null : cityName(code);
      prefs.set(pref, own);
      if (city == null) own.lost.add(code); else own.cities.add(city);
    }
  }
  const prevention = list(item.texts).map((words) => list<unknown>(words)).find(([role]) => role === "prevention")?.[1], words = prevention === undefined ? "" : half(str(prevention)).replace(/[\t-\r\u0085\u2028\u2029]+[ \u3000]*/g, "").trim();
  const name = facts.get("volcanoName"), end = words.indexOf("。") + 1;
  return { id: str(item.id), operation: among(item.op, "normal", "training", "test"), code: str(facts.get("volcanoCode")), name: (name === null ? "" : str(name).trim()) || "火山の名前を表示できません", kind: kinds[0], other: kinds[1] ?? null,
    land, sea, at: land == null ? sea?.[0] ?? null : Math.max(land[0], sea?.[0] ?? land[0]), sentence: land == null ? "" : words.slice(0, end || words.length),
    prefs: land == null ? [] : [...prefs].map(([pref, { cities, lost }]) => ({ name: pref, cities: [...cities], lost: lost.size })).sort((a, b) => Number(a.name == null) - Number(b.name == null)),
    unread: among(item.unread, true, false) || flag("marineUnread") || flag("truncated") || omitted > 0, unconfirmed: list(item.marks).includes("unconfirmed") || flag("marineUnconfirmed") };
}

function build(value: DisplayWireSnapshot["current"]["volcano"]): Volcanoes {
  if (among(value.delivery, "full", "summary") === "summary") {
    const { operation, activeCount, updatedAt } = value.items[0];
    among(operation, "normal");
    if (!Number.isSafeInteger(activeCount) || activeCount < 0 || (updatedAt !== null && typeof updatedAt !== "number")) throw new TypeError("volcano summary");
    return { volcanoes: [], summary: activeCount > 0 ? { updatedAt } : null, faulty: false, read: false };
  }
  if (value.delivery !== "full") throw new TypeError("volcano delivery");
  const volcanoes: Volcano[] = [];
  let faulty = false;
  for (const item of list(value.wire.items)) try { const own = item.k === "volcano.alert" ? readVolcano(item) : null; if (own != null) volcanoes.push(own); } catch { faulty = true; }
  // 重い順、時刻の新しい順、火山の番号の順（P4-VCC-AC02 (4)）。時刻の無い火山は最後で、どちらにも無ければ差は NaN
  return { volcanoes: volcanoes.sort((a, b) => a.kind.weight - b.kind.weight || Number(a.kind.code) - Number(b.kind.code) || (b.at ?? -Infinity) - (a.at ?? -Infinity) || Number(a.code) - Number(b.code) || (a.id < b.id ? -1 : 1)), summary: null, faulty, read: true };
}

// 同じ値は、受けた時も描く時も同じ object で来る
const built = new WeakMap<DisplayWireSnapshot, Volcanoes>();
function volcanoesOf(snapshot: DisplayWireSnapshot): Volcanoes {
  let held = built.get(snapshot);
  if (held == null) { try { held = build(snapshot.current.volcano); } catch { held = { volcanoes: [], summary: null, faulty: true, read: false }; } built.set(snapshot, held); }
  return held;
}
const isResidential = ({ kind }: Volcano): boolean => kind.weight < RESIDENTIAL;

// 新しい火山か（P4-VCC-AC06 (5)）。設定の枠も同じ比べで閉じる（P4-VCC-AC07）
function isNews(before: Volcano | undefined, now: Volcano): boolean {
  const newer = (old: Stamp | null, own: Stamp | null): boolean => own != null && (old == null || (own[1] != null && old[1] != null ? own[1] > old[1] : own[0] > old[0]));
  return before == null || now.kind.weight < before.kind.weight || newer(before.land, now.land) || newer(before.sea, now.sea);
}

const isRecent = ({ at }: Volcano, nowMs: number): boolean => at != null && nowMs - at < DAY_MS;
// 24 時間に満たない火山の組。替わった時に描き直す（P4-VCC-AC03 (3)）。前に描いた組と比べるので、時計が戻っても合う
const recentVolcanoes = (snapshot: DisplayWireSnapshot, nowMs: number): string => volcanoesOf(snapshot).volcanoes.filter((own) => isRecent(own, nowMs)).map(({ id }) => id).join();
// 今日なら時分、今日以外（先の日も）なら月日（P4-VCC-AC02 (4)）
function dayTime(at: number | null, nowMs: number): string {
  const own = formatJst(at);
  return at == null || !/^\d/.test(own) ? "" : own.slice(0, 10) === formatJst(nowMs).slice(0, 10) ? own.slice(11, 16) : `${Number(own.slice(5, 7))}/${Number(own.slice(8, 10))}`;
}

const line = (...texts: readonly ShellText[]): ShellGroup => group("warn-line", texts);
function prefLines({ name, cities, lost }: VolcanoPref): ShellGroup[] {
  const unknown = lost === 0 ? [] : [`${UNKNOWN} ${lost}`], rows = [name ?? ""];
  for (const [i, city] of [...cities, ...unknown].entries()) {
    const joined = rows[rows.length - 1] + (i > 0 ? " " : name == null ? "" : WIDE) + city;
    if (isOneLine(joined, C.text)) rows[rows.length - 1] = joined; else rows.push(city);
  }
  return rows.map((names) => line(text(names)));
}
// 火山 1 つの字の行（P4-VCC-AC02 (3)〜(5)・AC03 (2)・AC05 (5)）
function linesOf(own: Volcano, nowMs: number): ShellGroup[] {
  const time = dayTime(own.at, nowMs), [first, ...rest] = lines(own.name, C.text, INNER - (time === "" ? 0 : Q.time + space.s4), 700);
  return [group("volcano-name", [text(first, BOLD), ...(time === "" ? [] : [text(time, "text-sub")])]), ...rest.map((name) => line(text(name, BOLD))), ...(own.other == null ? [] : [line(text(shrink(own.other.level == null ? own.other.name : `レベル${own.other.level}（${own.other.name}）`, 0, "", C.text)))]),
    ...(isResidential(own) || isRecent(own, nowMs) ? [...(own.sentence === "" ? [] : lines(own.sentence, C.text, INNER, 400).map((words) => line(text(words)))), ...own.prefs.flatMap(prefLines)] : []),
    ...(own.unread ? [line(text("表示できない情報があります", "text-sub"))] : []), ...(own.unconfirmed ? [line(text("情報が未確認", "text-sub"))] : [])];
}

// 見出しも本文の行に入れる。列の割りは見出しを全部のページで同じ字にするので、続きのページの「（続き）」は continuation で出す。
// 切る所は字の 1 行ごと。同じ列の取消・要約・ほかのカードの残りに入るかは、列の割りだけが知っている（P4-VCC-AC02 (8)）
function bodyOf(volcanoes: readonly Volcano[], id: string, title: string, time: string, nowMs: number): ShellRow[] {
  const right = time === "" ? [] : [text(time, "text-sub")], wide = INNER - (time === "" ? 0 : C.text * (1 + LAYOUT.letterSpacing) * time.length + space.s4);
  // 「訓練　噴火警報（居住地域）（続き）」は 1 行に入らない。入らない時は「（続き）」を付けない
  const more = isOneLine(`${title}（続き）`, C.headText, wide) ? `${title}（続き）` : title;
  const again = row(null, Q.head, [group("warn-title", [text(more)]), ...right], [], "warn-head");
  return volcanoes.flatMap((own, at) => {
    const { code, name, level } = own.kind, fresh = volcanoes[at - 1]?.kind.code !== code;
    const sub = (words: string, keep: number, tail: string): ShellGroup => group("volcano-sub", [...(level == null ? [] : [text(`レベル${level}`, `volcano-level-${level}`)]), text(shrink(words, keep, tail, W.prefText, level == null ? INNER : INNER - LEVEL_BOX))]);
    // 火山の途中からのページは、小見出しの字の所に火山の名前を出す。名前を別の行にすると、取消 2 枚と要約 2 枚の下で列の下の端を越える（P4-WCD-AC04 (5)）
    const named = [again, row(null, W.pref, [sub(level == null ? `${name}${WIDE}${own.name}` : own.name, 6, "（続き）")])], first = at === 0 ? [] : fresh ? [again] : [again, row(null, W.pref, [sub(name, 0, "")])];
    return linesOf(own, nowMs).map((words, n) => ({ ...row(`${id}:${own.id}:${n}`, n > 0 ? Q.line : (at === 0 ? Q.head : 0) + (fresh ? W.pref : 0) + space.s2 + Q.line,
      n > 0 ? [words] : [...(at === 0 ? [group("volcano-head", [text(title, "warn-title"), ...right])] : []), ...(fresh ? [sub(name, 0, "")] : []), words], n > 0 ? named : first),
    ...(own.operation === "normal" ? { arrival: { set: newsId(own), groups: [newsId(own)] } } : {}) }));
  });
}
const newsId = ({ id }: Volcano): string => `volcano:${id}`;

function cardsOf(snapshot: DisplayWireSnapshot, nowMs: number): (() => ShellCard)[] {
  const { volcanoes, summary, faulty } = volcanoesOf(snapshot), again = fetching(snapshot, ["volcano"]), make: (() => ShellCard)[] = [];
  const base = { column: "right", slot: null, mayHide: false, token: "warn-card", inner: null, report: null, cancelHeight: null, opened: null } as const;
  // 読めない火山が在る事は、作れないカード 1 枚で上の中央へ出す（P4-VCC-AC05 (3)）
  if (faulty) make.push(() => { throw new TypeError("P4-VCC-AC05: 火山の値を読めない"); });
  if (summary != null) make.push(() => {
    const [place] = PLACES.volcano.normal, head = row(null, Q.head, [group("warn-title", [text("火山")]), text(again ? "再取得中" : formatJstTime(summary.updatedAt, "minute"), "text-sub")], [], "warn-head");
    return { ...base, id: "volcano:summary", place, take: place, coveredName: "火山", forms: [{ head: [head], body: [row("volcano:summary:0", space.s2 + Q.line, [group("warn-first", [text("内容を表示できません")])])], maxPages: null, minBodyRows: 1 }] };
  });
  for (const [operation, prefix] of OPERATIONS) for (const residential of [true, false]) {
    const own = volcanoes.filter((item) => item.operation === operation && isResidential(item) === residential);
    if (own.length > 0) make.push(() => {
      const title = residential ? "噴火警報（居住地域）" : "火口周辺警報", id = `volcano:${operation}:${residential ? "residential" : "crater"}`, [first, recent, past] = PLACES.volcano[operation];
      const place = residential ? first : own.some((item) => isRecent(item, nowMs)) ? recent : past; // P4-VCC-D-PLACE
      return { ...base, id, place, take: place, coveredName: prefix.trim() || title, forms: [{ head: [], body: bodyOf(own, id, prefix + title, operation === "normal" && again ? "再取得中" : "", nowMs), maxPages: null, minBodyRows: 1 }] };
    });
  }
  return make;
}

// 同じ値・同じ日・同じ 24 時間の組なら、同じカードを返す。作れないカードは覚えず、毎回例外にする（気象の警報のカードと同じ）
const keep = (make: () => ShellCard): (() => ShellCard) => { let card: ShellCard | null = null; return () => (card ??= make()); };
let made: Readonly<{ snapshot: DisplayWireSnapshot; stage: string; cards: ReturnType<typeof cardsOf> }> | null = null;
const volcanoCards: ShellCardSource = (snapshot, nowMs) => {
  const stage = formatJst(nowMs).slice(0, 10) + recentVolcanoes(snapshot, nowMs);
  if (made?.snapshot !== snapshot || made.stage !== stage) made = { snapshot, stage, cards: cardsOf(snapshot, nowMs).map(keep) };
  return made.cards;
};

export { dayTime, isNews, isResidential, newsId, recentVolcanoes, volcanoCards, volcanoesOf };
export type { Volcano, Volcanoes };
