// P4-SCENE-003 新しい地震の判定。画面が値を採るたびに 1 回だけ通す純粋な関数で、時計は読まない（P4-SC3-AC02）。
import type { DisplayCutText, DisplayLevel, DisplayValueText, DisplayWireSnapshot, TsunamiForecastRow, TsunamiForecastWire, TsunamiObservationWire, TsunamiTopStation, TsunamiUnkeyedRow } from "../../../contracts/p4-display-wire.types";
import { formatJst } from "./time.js"; import { fields, is, isString, list, oneOf, orNull } from "./frame.js"; import { lineWeight } from "./map.js"; import { byHeight, counted, NAMES, normalCard, type Height } from "./tsunami-cards.js"; import { isNews, newsId, volcanoesOf } from "./volcano-cards.js"; import type { Volcano } from "./volcano-cards"; import { CLASSES, groupOf, isCompared, warningsOf } from "./warnings.js"; import { riverGroups, riversOf, type RiverGroups } from "./rivers.js"; import { rainsOf } from "./rains.js"; import { rainGroups } from "./warning-cards.js";

const KEEP_MS = 25 * 3_600_000, KEEP_COUNT = 512; // 行が無くなってから覚えておく長さと、覚える番号の数（P4-SC3-RES-01）

// since は画面が最初の値を採った分（「YYYY/MM/DD HH:MM」）。quakes は行の id ごとの、これまでの最大の段と、行が無くなったのを見た時刻（在る間は null）
type SeenQuakes = Readonly<{ since: string; quakes: ReadonlyMap<string, Readonly<{ max: number; goneAt: number | null }>> }>;
// fresh は新しい地震、gone は新着から外す地震（取消・忘れた番号）の行の id
type Arrived = Readonly<{ fresh: readonly string[]; gone: readonly string[] }>;

// 段（AC02 (1)）: 取消 0、読めない値と「まだ」 1、震度 0 が 2、震度 1〜7 が 3〜11
const rankOf = (level: DisplayLevel, cancelled: boolean): number => (cancelled ? 0 : level != null && Number.isInteger(level) && level >= 0 && level <= 9 ? level + 2 : 1);
// どちらも桁のそろった日本時間の字なので、字の順が時刻の順。読めない時刻は「時刻不明」になり、数字で始まらない
function notBefore(reportTime: string | null, since: string): boolean {
  const at = formatJst(reportTime);
  return /^\d/.test(at) && at >= since;
}

function arrivals(last: SeenQuakes | null, snapshot: DisplayWireSnapshot, changed: boolean, nowMs: number): Arrived & Readonly<{ seen: SeenQuakes }> {
  const seen = last ?? { since: formatJst(nowMs).slice(0, 16), quakes: new Map() }, none = { seen, fresh: [], gone: [] };
  if (!changed) return none;
  // 分野の値が無い・型と違う時は 0 件で、覚えた物も変えない。例外のまま出すと、同じ値の緊急地震速報と取消まで描かれない（AC02 (6)、AC08 (6)）
  try {
    const quakes = new Map(seen.quakes), fresh: string[] = [], gone: string[] = [], rows = new Set<string>();
    for (const [id, { goneAt }] of quakes) if (goneAt != null && nowMs - goneAt >= KEEP_MS) { quakes.delete(id); gone.push(id); }
    for (const { eventId, operation, reportTime, maxInt, cancelled } of snapshot.current.earthquake.wire.rows) {
      if (typeof eventId !== "string" || (reportTime != null && typeof reportTime !== "string")) throw new TypeError("quake row");
      const id = `quake:${operation}:${eventId}`, rank = rankOf(maxInt, cancelled), max = quakes.get(id)?.max ?? 0; // id は quake-cards.ts の行の id と同じ字（T04 が照らす）
      rows.add(id);
      if (cancelled) gone.push(id);
      if (operation === "normal" && rank > max && notBefore(reportTime, seen.since)) fresh.push(id);
      quakes.set(id, { max: Math.max(max, rank), goneAt: null });
    }
    for (const [id, { max, goneAt }] of quakes) if (goneAt == null && !rows.has(id)) quakes.set(id, { max, goneAt: nowMs });
    const over = quakes.size - KEEP_COUNT;
    if (over > 0) for (const [id] of [...quakes].filter(([, { goneAt }]) => goneAt != null).sort(([, a], [, b]) => (a.goneAt ?? 0) - (b.goneAt ?? 0)).slice(0, over)) { quakes.delete(id); gone.push(id); }
    return { seen: { since: seen.since, quakes }, fresh, gone };
  } catch { return none; }
}

// ---- 津波の区域（P4-TSUNAMI-ARRIVE-001）----
// 1 つ前に読めた値の、区域ごとの重さと最後に数で届いた高さ、通常のカードに海岸の観測が在ったか。null は、その値に通常の予報が無い（P4-TSA-AC02）
type SeenTsunami = Readonly<{ areas: ReadonlyMap<string, Readonly<{ weight: number; height: Height | null }>>; coast: boolean }> | null;

// normalCard が読む欄の全部。読む前に見て、型と違う欄を「予報が無い」「区域が無い」と読まない（P4-TSA-AC02 (3)）。通常のほかの報は、運用区分だけを読む
const isFlag = oneOf(true, false), isCut = fields<DisplayCutText>({ text: isString, cut: isFlag }), isKind = is((value) => typeof value === "string" && Object.hasOwn(NAMES, value));
const isValue = fields<DisplayValueText>({ v: isString, desc: orNull(isString), cut: isFlag });
const isForecast = fields<Pick<TsunamiForecastWire, "eventId" | "reportTime" | "rows" | "unkeyed">>({
  eventId: isString, reportTime: orNull(isString),
  rows: list(fields<TsunamiForecastRow>({ c: isString, k: isKind, first: fields<TsunamiForecastRow["first"]>({ raw: orNull(isString), cond: orNull(isCut) }), h: orNull(isValue) })),
  unkeyed: list(fields<TsunamiUnkeyedRow>({ name: isCut, k: isKind })),
});
const isOperation = fields<Pick<TsunamiForecastWire, "operation">>({ operation: oneOf("normal", "training", "test") });
const isObservation = fields<Pick<TsunamiObservationWire, "eventId" | "family" | "top">>({
  eventId: isString, family: oneOf("VTSE51", "VTSE52"), top: orNull(fields<Pick<TsunamiTopStation, "h" | "hCond">>({ h: isValue, hCond: orNull(isCut) })),
});
const normals = (check: typeof isFlag) => list((report) => isOperation(report) ?? (Object(report).operation === "normal" ? check(report) : null));
const isWire = fields<Pick<DisplayWireSnapshot["current"]["tsunami"]["wire"], "forecasts" | "observations">>({ forecasts: normals(isForecast), observations: normals(isObservation) });

// first は、通常の予報が初めて出た値。まだ出ていない新着も、ページの番号も忘れる（P4-TSA-D-BEFORE）。coast は、出ていた通常のカードに最初の海岸の観測が出た値（P4-TSA-D-COAST-FIRST）
function tsunamiArrivals(last: SeenTsunami, snapshot: DisplayWireSnapshot, changed: boolean): Arrived & Readonly<{ seen: SeenTsunami; first: boolean; coast: boolean }> {
  const none = { seen: last, fresh: [], gone: [], first: false, coast: false };
  if (!changed) return none;
  try {
    if (isWire(snapshot.current.tsunami.wire) != null) return none;
    const card = normalCard(snapshot);
    if (card == null) return { ...none, seen: null, gone: [...(last?.areas.keys() ?? [])] };
    const now = new Map<string, Readonly<{ weight: number; height: Height | null }>>(), fresh: string[] = [];
    for (const [id, { kind, height }] of card.areas) {
      const before = last?.areas.get(id), weight = lineWeight(kind), number = counted(height) ? height : null;
      if (before == null || weight > before.weight || (weight === before.weight && number != null && before.height != null && byHeight(number, before.height) < 0)) fresh.push(id);
      // 「巨大」「高い」は前の数を忘れ、高さ無し・読めない字の間は覚えておく（P4-TSA-D-HEIGHT-ORDER）
      now.set(id, { weight, height: number ?? (height != null && !height.cut && height.value >= Number.MAX_VALUE ? null : before?.height ?? null) });
    }
    const seen = { areas: now, coast: card.coast };
    if (last == null) return { ...none, seen, first: true };
    return { seen, fresh, gone: [...last.areas.keys()].filter((id) => !now.has(id)), first: false, coast: card.coast && !last.coast };
  } catch { return none; }
}

// ---- 気象と土砂災害の警報の組（P4-WARNING-ARRIVE-001）----
type SeenWarnings = ReadonlyMap<string, number>; // 組ごとの、最後に比べた値の段（警報 1・危険警報 2・特別警報 3）
const stageOf = (code: string): number => { const at = CLASSES.findIndex(({ codes }) => codes.includes(code)); return at < 0 ? 0 : CLASSES.length - at; };

// 値の中を直接読まず、カードと同じ選びの結果だけを見る（P4-WNA-AC11 (4)）。比べない組は、覚えた段も新着も変えない（P4-WNA-D-FREEZE）。
// 内容版が替わらない値でも通す。要約との行き来では版が替わらない（P4-WNA-D-EVERY）
function warningArrivals(last: SeenWarnings | null, snapshot: DisplayWireSnapshot): Arrived & Readonly<{ seen: SeenWarnings }> {
  const held: SeenWarnings = last ?? new Map();
  try {
    const warnings = warningsOf(snapshot), now = new Map<string, number>();
    for (const { operation, pref, city, kinds } of warnings.areas) if (operation === "normal") for (const { code } of kinds) {
      const group = groupOf(city ?? pref, code), stage = stageOf(code);
      if (stage > 0 && isCompared(warnings, group)) now.set(group, Math.max(stage, now.get(group) ?? 0));
    }
    return { seen: new Map([...[...held].filter(([group]) => !isCompared(warnings, group)), ...now]),
      fresh: last == null ? [] : [...now].filter(([group, stage]) => stage > (held.get(group) ?? 0)).map(([group]) => group), gone: [...held.keys()].filter((group) => isCompared(warnings, group) && !now.has(group)) };
  } catch { return { seen: held, fresh: [], gone: [] }; }
}

// ---- 川の氾濫の警報の組（P4-RIVER-ARRIVE-001）----
type SeenRivers = ReadonlyMap<string, RiverGroups>; // 通常の川の id ごとの、最後に比べた値の組と段

// 要約と全体を読めない値は比べず、覚えた組も新着も変えない（P4-RVA-AC02 (3)(7)）
function riverArrivals(last: SeenRivers | null, snapshot: DisplayWireSnapshot): Arrived & Readonly<{ seen: SeenRivers }> {
  const held: SeenRivers = last ?? new Map(), none = { seen: held, fresh: [], gone: [] };
  try {
    const { rivers, whole } = riversOf(snapshot);
    if (!whole) return none;
    const seen = new Map<string, RiverGroups>(), now = new Set<string>(), fresh: string[] = [];
    for (const river of rivers) if (river.operation === "normal") {
      const groups = riverGroups(river), before = held.get(river.id), known = new Set(before == null || groups.stage > before.stage ? [] : [...before.own, ...before.cities]);
      fresh.push(...[...groups.own, ...groups.cities].filter((group) => !known.has(group)));
      // 市町村が 1 つも無い値では、覚えた市町村を川の段で残す（P4-RVA-D-NO-CITY）
      const kept = groups.cities.length === 0 && before != null ? { ...groups, cities: before.cities } : groups;
      seen.set(river.id, kept);
      for (const group of [...kept.own, ...kept.cities]) now.add(group);
    }
    return { seen, fresh: last == null ? [] : fresh, gone: [...held.values()].flatMap(({ own, cities }) => [...own, ...cities]).filter((group) => !now.has(group)) };
  } catch { return none; }
}

// ---- 記録的短時間大雨の組（P4-HRC-AC05）----
// 要約と全体を読めない値は比べず、覚えた組も新着も変えない。読めない報は無くなった物と見る（P4-HRC-D-BROKEN。川の P4-RVA-AC02 (5) と同じ）
function rainArrivals(last: ReadonlySet<string> | null, snapshot: DisplayWireSnapshot): Arrived & Readonly<{ seen: ReadonlySet<string> }> {
  const held: ReadonlySet<string> = last ?? new Set(), { reports, whole } = rainsOf(snapshot);
  if (!whole) return { seen: held, fresh: [], gone: [] };
  const seen = new Set(reports.filter(({ operation }) => operation === "normal").flatMap(rainGroups));
  return { seen, fresh: last == null ? [] : [...seen].filter((group) => !held.has(group)), gone: [...held].filter((group) => !seen.has(group)) };
}

// ---- 火山（P4-VCC-AC06）----
type SeenVolcanoes = ReadonlyMap<string, Volcano>; // 組の字ごとの、最後に比べた火山
// 値の全体を読めない間と要約の間は、覚えた物を変えない。1 つだけ読めない火山は、無くなったと見る（川と同じ。P4-VCC-AC06 (3)）
function volcanoArrivals(last: SeenVolcanoes | null, snapshot: DisplayWireSnapshot): Arrived & Readonly<{ seen: SeenVolcanoes }> {
  const { volcanoes, read } = volcanoesOf(snapshot);
  if (!read) return { seen: last ?? new Map(), fresh: [], gone: [] };
  const now = new Map(volcanoes.filter(({ operation }) => operation === "normal").map((own) => [newsId(own), own]));
  return { seen: now, fresh: last == null ? [] : [...now].filter(([id, own]) => isNews(last.get(id), own)).map(([id]) => id), gone: [...last?.keys() ?? []].filter((id) => !now.has(id)) };
}

export { arrivals, rainArrivals, riverArrivals, tsunamiArrivals, volcanoArrivals, warningArrivals };
export type { Arrived, SeenQuakes, SeenRivers, SeenTsunami, SeenVolcanoes, SeenWarnings };
