// P4-RIVER-CARD-001 川ごとの氾濫の警報の値。洪水の値から、採った値 1 つにつき 1 回だけ読む（P4-RVC-AC08 (5)）。出さない川（レベル2 まで）は持たない
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayWireSnapshot, VocabItem } from "../../../contracts/p4-display-wire.types";
import { formatJst } from "./time.js";

// カードの種類。null は「氾濫情報」（段の分からない川、P4-RVC-AC03 (3)）
type RiverLevel = 5 | 4 | 3 | null;
// name が null の府県は、府県の欠けた地区。lost は市町村の欠けた地区の数（P4-RVC-AC02 (5)）
type RiverPref = Readonly<{ name: string | null; cities: readonly string[]; lost: number }>;
// unknown は段の分からない組が在る時の種別の名前（名前が無ければ空）。omitted は送る時に省いた地区の数。at は発表の時刻（epoch ms）で、読めなければ null
type River = Readonly<{ id: string; operation: Operation; level: RiverLevel; name: string; unknown: string | null; overflow: boolean; prefs: readonly RiverPref[]; omitted: number; at: number | null }>;
type RiverSummary = Readonly<{ level: RiverLevel; updatedAt: number | null }>;
// faulty は、使う欄が欠けるか型の違う川が在るか、値の全体を読めない事（P4-RVC-AC06 (4)）。whole は、川の並びの全体を読めた事。要約と、全体を読めない値では偽で、1 つの川だけを読めない時は真（P4-RVA-AC02 (3)(5)）
type Rivers = Readonly<{ rivers: readonly River[]; summary: RiverSummary | null; faulty: boolean; whole: boolean }>;
// 川 1 つの、新着と枠の比べの組（P4-RVA-AC01 (1)）。own は川・「レベル不明」・「氾濫発生」。stage は段の順で、大きいほど上
type RiverGroups = Readonly<{ stage: number; own: readonly string[]; cities: readonly string[] }>;

const NO_RIVER_NAME = "川の名前を表示できません";
const SEVERITIES: ReadonlyMap<unknown, RiverLevel> = new Map([["specialWarning", 5], ["danger", 4], ["warning", 3]]);

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを、読む前に確かめる（warnings.ts と同じ）
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("river value"); return value; }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("river list"); return value; }
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("river word"); return value; }
// 改行は行の高さの宣言に無い行を作るので、空白にする
const clean = (value: string): string => value.replace(/[\t-\r \u0085\u2028\u2029]+/g, " ").trim();
// 切った印の在る字は、後ろに「…」（P4-RVC-AC02 (7)）。null は空
function cell(value: unknown): string {
  if (value === null) return "";
  if (typeof value !== "object") return clean(str(value));
  return clean(str(Reflect.get(Object(value), "text"))) + (among(Reflect.get(Object(value), "cut"), true, false) ? "…" : "");
}
const factOf = (facts: readonly (readonly [string, unknown])[], name: string): unknown => list(facts).map((fact) => list<unknown>(fact)).find(([key]) => key === name)?.[1];

function readRiver(item: VocabItem): River | null {
  if (item.k !== "flood.event") throw new TypeError("river kind");
  const levels: number[] = [], lost: string[] = [], prefs = new Map<string, { cities: Set<string>; lost: number }>();
  let omitted = 0;
  for (const part of list(item.lists)) {
    if (among(part.role, "kinds", "inundation", "unreadable") === "kinds") {
      const level = factOf(part.facts, "level");
      if (level === null) lost.push(cell(part.label)); else if (typeof level === "number") levels.push(among(level, 0, 2, 3, 4, 5)); else throw new TypeError("river level");
    }
    if (part.role !== "inundation") continue;
    if (!Number.isSafeInteger(part.omitted) || part.omitted < 0) throw new TypeError("river omitted");
    omitted += part.omitted;
    const at = list<string>(part.cols), [prefAt, cityAt] = [at.indexOf("prefecture") + 2, at.indexOf("city") + 2];
    if (prefAt < 2 || cityAt < 2) throw new TypeError("river columns");
    for (const row of list(part.rows)) {
      const [pref, city] = [list(row)[prefAt], row[cityAt]].map(cell).map((name) => (name === "-" ? "" : name));
      const own = prefs.get(pref) ?? { cities: new Set<string>(), lost: 0 };
      prefs.set(pref, own);
      if (city === "") own.lost++; else own.cities.add(city);
    }
  }
  const top = Math.max(0, ...levels), unknown = lost.length === 0 && levels.length > 0 ? null : lost.find((name) => name !== "") ?? "";
  const level = top === 5 || top === 4 || top === 3 ? top : null;
  if (level == null && unknown == null) return null;
  const time = item.time === null ? "" : str(item.time), special = Object(item.special);
  among(Reflect.get(special, "kind"), "floodSeries");
  const overflow: unknown = Reflect.get(special, "overflow"); // 欄が無いのは、印の無い川か前の版の値
  return { id: str(item.id), operation: among(item.op, "normal", "training", "test"), level, unknown, overflow: among(overflow, undefined, true) === true, omitted, at: /^\d/.test(formatJst(time)) ? Date.parse(time) : null,
    name: cell(factOf(item.facts, "areaName")) || cell(item.title) || NO_RIVER_NAME,
    prefs: [...prefs].map(([name, { cities, lost: count }]) => ({ name: name === "" ? null : name, cities: [...cities], lost: count })).sort((a, b) => Number(a.name == null) - Number(b.name == null)) };
}

function build(value: DisplayWireSnapshot["current"]["flood"]): Rivers {
  if (among(value.delivery, "full", "summary") === "summary") {
    const { operation, highestSeverity, updatedAt, unknownCode } = value.items[0];
    among(operation, "normal"); among(highestSeverity, null, "none", "below", "forecast", "advisory", "warning", "danger", "specialWarning");
    if (updatedAt !== null && typeof updatedAt !== "number") throw new TypeError("river summary");
    const level = SEVERITIES.get(highestSeverity) ?? null;
    if (level != null) return { rivers: [], faulty: false, whole: false, summary: { level, updatedAt } }; // 数は使わない。壊れていても、警報以上の要約は出す
    const unknown = unknownCode.unknown === undefined ? 0 : unknownCode.unknown;
    if (!Number.isSafeInteger(unknown) || unknown < 0) throw new TypeError("river unknown count");
    return { rivers: [], faulty: false, whole: false, summary: unknown >= 1 ? { level, updatedAt } : null };
  }
  if (value.delivery !== "full") throw new TypeError("river delivery");
  const rivers: River[] = [];
  let faulty = false;
  for (const item of list(value.wire.items)) try { const river = readRiver(item); if (river != null) rivers.push(river); } catch { faulty = true; }
  // 発表の新しい順。時刻の読めない川は最後（P4-RVC-D-ORDER）。どちらも読めなければ差は NaN で、id の順になる
  return { rivers: rivers.sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || (a.id < b.id ? -1 : 1)), summary: null, faulty, whole: true };
}

// 同じ値は、受けた時も描く時も同じ object で来る
const built = new WeakMap<DisplayWireSnapshot, Rivers>();
function riversOf(snapshot: DisplayWireSnapshot): Rivers {
  let held = built.get(snapshot);
  if (held == null) { try { held = build(snapshot.current.flood); } catch { held = { rivers: [], summary: null, faulty: true, whole: false }; } built.set(snapshot, held); }
  return held;
}

// 組の字。川だけなら at は無く、市町村は府県と市町村（欠けた字は null）。電文の名前は区切りの字を含みうるので JSON にする。カードの行の id とは重ならない
const riverGroup = ({ id }: River, ...at: readonly (string | null)[]): string => JSON.stringify(["river", id, ...at]);
const STAGES: readonly RiverLevel[] = [3, 4, null, 5]; // P4-RVA-AC01 (3)
function riverGroups(river: River): RiverGroups {
  return { stage: STAGES.indexOf(river.level), own: [riverGroup(river), ...(river.unknown == null ? [] : [riverGroup(river, "レベル不明")]), ...(river.overflow ? [riverGroup(river, "氾濫発生")] : [])],
    cities: river.prefs.flatMap(({ name, cities, lost }) => [...cities, ...(lost > 0 ? [null] : [])].map((city) => riverGroup(river, name, city))) };
}

export { NO_RIVER_NAME, riverGroup, riverGroups, riversOf };
export type { River, RiverGroups, RiverLevel, Rivers };
