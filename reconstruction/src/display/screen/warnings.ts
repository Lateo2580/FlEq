// P4-WARNING-CARD-001 市町村ごとの警報の値。気象の値と土砂の値から、採った値 1 つにつき 1 回だけ選ぶ（P4-WCD-AC03 (7)）。
// 注意報の番号も、訓練・試験の値も残す。区分に絞るのは読む側
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import { formatJst } from "./time.js";

type WarningKind = Readonly<{ code: string; name: string | null }>;
// city が null の物は、市町村等の層に無い種別（P4-WCD-AC02 (6)）。pref は番号の先頭 2 桁
type WarningArea = Readonly<{ operation: Operation; pref: string; city: string | null; kinds: readonly WarningKind[] }>;
type WarningSummary = Readonly<{ domain: "weather" | "landslide"; severity: DisplayWireSnapshot["current"]["weatherCurrent"]["items"][0]["highestSeverity"]; updatedAt: number | null }>;
// times は府県ごとの、いちばん新しい報の時刻。鍵は timeKey。faulty は、読めない値が在った事
type Warnings = Readonly<{ areas: readonly WarningArea[]; times: ReadonlyMap<string, string>; summaries: readonly WarningSummary[]; faulty: boolean }>;

// 区分（表 §1）。段の在る番号は staged で、面の色は level
type WarningClass = Readonly<{ key: string; title: string; severity: string; codes: readonly string[]; staged: readonly string[]; level: string }>;
const CLASSES: readonly WarningClass[] = [
  { key: "special", title: "特別警報", severity: "specialWarning", codes: ["32", "33", "35", "36", "37", "38", "39"], staged: ["33", "38", "39"], level: "lv5" },
  { key: "danger", title: "危険警報", severity: "danger", codes: ["43", "48", "49"], staged: ["43", "48", "49"], level: "lv4" },
  { key: "warning", title: "警報", severity: "warning", codes: ["02", "03", "04", "05", "06", "07", "08", "09"], staged: ["03", "08", "09"], level: "lv3" },
];
const LANDSLIDE = ["29", "09", "49", "39"]; // 軽い段から
const level = (kind: WarningKind): number => LANDSLIDE.indexOf(kind.code);
const cityKey = (operation: Operation, city: string): string => `${operation}|${city}`;
const timeKey = (operation: Operation, pref: string): string => `${operation}|${pref}`;
const prefOf = (city: string): string => city.slice(0, 2);
// 読めない時刻は null。JST の字は、字の比べが時刻の比べになる
const jst = (value: number | string | null): string | null => { const at = formatJst(value); return /^\d/.test(at) ? at : null; };
const minute = (at: string): string => at.slice(0, 16);

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを、読む前に確かめる。違えば、その分野を読めない扱いにする（P4-WCD-AC06 (5)）
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("warning word"); return value; }
const operationOf = (value: Operation): Operation => among(value, "normal", "training", "test");
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("warning value"); return value; }
function text(value: unknown): string | null { return value === null ? null : str(value); }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("warning list"); return value; }

type WeatherCity = Readonly<{ operation: Operation; city: string; kinds: readonly WarningKind[] }>;
type Note = readonly [key: string, time: string | null];
type Office = Readonly<{ operation: Operation; city: string; kind: WarningKind; time: string | null }>;
type Domain<K extends "weatherCurrent" | "landslide"> = DisplayWireSnapshot["current"][K];

function summaryOf(domain: WarningSummary["domain"], { items: [normal] }: Domain<"weatherCurrent"> | Domain<"landslide">): WarningSummary {
  among(normal.operation, "normal"); among(normal.highestSeverity, null, "none", "below", "forecast", "advisory", "warning", "danger", "specialWarning");
  if (normal.updatedAt !== null && typeof normal.updatedAt !== "number") throw new TypeError("warning summary");
  return { domain, severity: normal.highestSeverity, updatedAt: normal.updatedAt };
}

function readWeather(value: Domain<"weatherCurrent">): { cities: WeatherCity[]; uppers: WarningArea[]; notes: Note[]; summary: WarningSummary | null } {
  const cities: WeatherCity[] = [], uppers: WarningArea[] = [], notes: Note[] = [];
  among(value.delivery, "full", "summary");
  if (value.delivery === "summary") return { cities, uppers, notes, summary: summaryOf("weather", value) };
  for (const item of list(value.wire.items)) {
    if (item.k !== "weatherCurrent.area") throw new TypeError("warning kind");
    const operation = operationOf(item.op), time = jst(text(item.time)), names = new Map<string, string | null>();
    const pref = str(list(item.facts).find(([key]) => key === "prefecture")?.[1]);
    const own: WeatherCity[] = [], upper = new Set<string>();
    for (const part of list(item.lists)) {
      among(part.role, "areas", "phenomena");
      if (part.role === "phenomena") for (const [code, name] of list(part.rows)) names.set(str(code), name !== null && typeof name === "object" ? str(name.text) : text(name));
    }
    const kind = (code: string): WarningKind => ({ code, name: names.get(code) ?? null });
    for (const part of list(item.lists)) {
      if (part.role !== "areas") continue;
      const city = among(part.sys, "prefecture", "primary", "municipalityGroup", "municipality", "stormSurge") === "municipality";
      for (const [code, , kinds] of list(part.rows)) {
        const codes = str(kinds).split(" ");
        if (city) own.push({ operation, city: str(code), kinds: codes.map(kind) }); else for (const one of codes) if (CLASSES.some((cls) => cls.codes.includes(one))) upper.add(one);
      }
    }
    for (const area of own) for (const { code } of area.kinds) upper.delete(code);
    if (upper.size > 0) uppers.push({ operation, pref, city: null, kinds: [...upper].map(kind) });
    for (const key of new Set([pref, ...own.map((area) => prefOf(area.city))])) notes.push([timeKey(operation, key), time]);
    cities.push(...own);
  }
  return { cities, uppers, notes, summary: null };
}

// 市町村ごとの土砂の値。2 つの官署に在れば、発表の新しい方、同じ分か時刻が読めなければ重い方（P4-WCD-AC03 (4)）
function readLandslide(value: Domain<"landslide">): { offices: Map<string, Office>; summary: WarningSummary | null } {
  const offices = new Map<string, Office>();
  among(value.delivery, "full", "summary");
  if (value.delivery === "summary") return { offices, summary: summaryOf("landslide", value) };
  for (const item of list(value.wire.items)) {
    if (item.k !== "landslide.office") throw new TypeError("warning kind");
    const operation = operationOf(item.op), time = jst(text(item.time));
    for (const part of list(item.lists)) {
      among(part.role, "kinds", "unreadable");
      if (part.role !== "kinds") continue;
      among(part.sys, "municipality");
      const kind = { code: str(list(part.facts).find(([key]) => key === "code")?.[1]), name: text(part.label) };
      if (level(kind) < 0) continue;
      for (const [code] of list(part.rows)) {
        const city = str(code), key = cityKey(operation, city), other = offices.get(key);
        const newer = other?.time == null || time == null || minute(time) === minute(other.time) ? other == null || level(kind) > level(other.kind) : time > other.time;
        if (newer) offices.set(key, { operation, city, kind, time });
      }
    }
  }
  return { offices, summary: null };
}

function build({ current }: DisplayWireSnapshot): Warnings {
  let faulty = false;
  // 片方が読めなければ、もう片方だけで決める（P4-WCD-AC06 (5)）
  const attempt = <T>(read: () => T): T | null => { try { return read(); } catch { faulty = true; return null; } };
  const weather = attempt(() => readWeather(current.weatherCurrent)), landslide = attempt(() => readLandslide(current.landslide));
  const times = new Map<string, string>(), areas: WarningArea[] = [...weather?.uppers ?? []], offices = new Map(landslide?.offices);
  const note = (key: string, time: string | null) => { if (time != null && time > (times.get(key) ?? "")) times.set(key, time); };
  for (const [key, time] of weather?.notes ?? []) note(key, time);
  // 無い欄は故障でなく、前の版の値（P4-WCD-AC03 (4)）
  const national = (operation: Operation): string | null => { const at: unknown = current.weatherCurrent?.nationalReportMs?.[operation]; return typeof at === "number" ? jst(at) : null; };
  const nationals = { normal: national("normal"), training: national("training"), test: national("test") };
  for (const { operation, city, kinds } of weather?.cities ?? []) {
    const key = cityKey(operation, city), office = offices.get(key), at = nationals[operation], pref = prefOf(city);
    offices.delete(key);
    const held = kinds.filter((kind) => level(kind) >= 0).reduce<WarningKind | null>((top, kind) => (top == null || level(kind) > level(top) ? kind : top), null);
    const newer = held != null && (office == null || (at != null && office.time != null && minute(at) > minute(office.time)));
    const chosen = newer ? held : office?.kind ?? null;
    if (office != null && chosen?.code === office.kind.code) note(timeKey(operation, pref), office.time);
    areas.push({ operation, pref, city, kinds: [...kinds.filter((kind) => level(kind) < 0), ...(chosen == null ? [] : [chosen])] });
  }
  for (const { operation, city, kind, time } of offices.values()) {
    const pref = prefOf(city);
    note(timeKey(operation, pref), time);
    areas.push({ operation, pref, city, kinds: [kind] });
  }
  return { areas, times, faulty, summaries: [weather?.summary, landslide?.summary].flatMap((summary) => (summary == null ? [] : [summary])) };
}

// 同じ値は、受けた時も描く時も同じ object で来る
const built = new WeakMap<DisplayWireSnapshot, Warnings>();
function warningsOf(snapshot: DisplayWireSnapshot): Warnings {
  const held = built.get(snapshot) ?? build(snapshot);
  built.set(snapshot, held);
  return held;
}

export { CLASSES, timeKey, warningsOf };
export type { WarningArea, WarningClass, WarningKind, Warnings };
