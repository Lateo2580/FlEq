// P4-WARNING-CARD-001 市町村ごとの警報の値。気象の値と土砂の値から、採った値 1 つにつき 1 回だけ選ぶ（P4-WCD-AC03 (7)）。
// 注意報の番号も、訓練・試験の値も残す。区分に絞るのは読む側
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayHomeKinds, DisplayWireSnapshot, VocabItem, VocabItemOf } from "../../../contracts/p4-display-wire.types";
import { formatJst } from "./time.js";

type WarningKind = Readonly<{ code: string; name: string | null }>;
// city が null の物は、市町村等の層に無い種別（P4-WCD-AC02 (6)）。pref は番号の先頭 2 桁
type WarningArea = Readonly<{ operation: Operation; pref: string; city: string | null; kinds: readonly WarningKind[] }>;
type WarningSummary = Readonly<{ domain: "weather" | "landslide"; severity: DisplayWireSnapshot["current"]["weatherCurrent"]["items"][0]["highestSeverity"]; updatedAt: number | null }>;
// times は府県ごとの、いちばん新しい報の時刻。鍵は timeKey。faulty は、カードに使う値に読めない物が在った事。read は、新着の判定に使ってよい分野（P4-WNA-AC11 (4)）で、カードが読まない欄も見るので faulty より狭い
type Warnings = Readonly<{ areas: readonly WarningArea[]; times: ReadonlyMap<string, string>; summaries: readonly WarningSummary[]; faulty: boolean; read: Readonly<{ weather: boolean; landslide: boolean }>; home: HomeWarnings | null }>;
// 設定した市の、通常の報の種別（P4-HAC-AC02・AC06 (2)）。要約の間も、要約に付く欄から同じ物を採る。times は kinds を出した報の時刻。気象の区域が決まらなければ null
type HomeWarnings = Readonly<{ kinds: readonly WarningKind[]; times: readonly string[]; faulty: boolean }>;

// 区分（表 §1）。段の在る番号は staged で、面の色は level
type WarningClass = Readonly<{ key: string; title: string; severity: string; codes: readonly string[]; staged: readonly string[]; level: string }>;
const CLASSES: readonly WarningClass[] = [
  { key: "special", title: "特別警報", severity: "specialWarning", codes: ["32", "33", "35", "36", "37", "38", "39"], staged: ["33", "38", "39"], level: "lv5" },
  { key: "danger", title: "危険警報", severity: "danger", codes: ["43", "48", "49"], staged: ["43", "48", "49"], level: "lv4" },
  { key: "warning", title: "警報", severity: "warning", codes: ["02", "03", "04", "05", "06", "07", "08", "09"], staged: ["03", "08", "09"], level: "lv3" },
];
// view-projector.ts の WEATHER_SEVERITY の advisory と同じ番号
const ADVISORIES: readonly string[] = ["10", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "29"];
const isShown = ({ code }: WarningKind): boolean => ADVISORIES.includes(code) || CLASSES.some((cls) => cls.codes.includes(code));
const LANDSLIDE = ["29", "09", "49", "39"]; // 軽い段から
const level = (kind: WarningKind): number => LANDSLIDE.indexOf(kind.code);
const cityKey = (operation: Operation, city: string): string => `${operation}|${city}`;
const timeKey = (operation: Operation, pref: string): string => `${operation}|${pref}`;
const prefOf = (city: string): string => city.slice(0, 2);
// 読めない時刻は null。JST の字は、字の比べが時刻の比べになる
const jst = (value: number | string | null): string | null => { const at = formatJst(value); return /^\d/.test(at) ? at : null; };
const minute = (at: string): string => at.slice(0, 16);
// 新着を比べる組（P4-WNA-D-GROUP）: 市町村（市町村の分からない物は府県）と、種別の番号の 2 桁目
const groupOf = (place: string, code: string): string => `warn:${place}:${code.slice(1)}`;
// 土砂災害の組は、両方の分野から選んだ段なので、両方が読めた時だけ比べる（P4-WNA-AC01 (1)）
const isCompared = ({ read }: Warnings, group: string): boolean => read.weather && (read.landslide || !group.endsWith(":9"));

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを、読む前に確かめる。違えば、その分野を読めない扱いにする（P4-WCD-AC06 (5)）
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("warning word"); return value; }
const operationOf = (value: Operation): Operation => among(value, "normal", "training", "test");
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("warning value"); return value; }
function text(value: unknown): string | null { return value === null ? null : str(value); }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("warning list"); return value; }

type WeatherCity = Readonly<{ operation: Operation; city: string; kinds: readonly WarningKind[]; time: string | null }>;
type Note = readonly [key: string, time: string | null];
type Office = Readonly<{ operation: Operation; city: string; kind: WarningKind; time: string | null }>;
type Domain<K extends "weatherCurrent" | "landslide"> = DisplayWireSnapshot["current"][K];
// 読む欄だけの型。読む側も確かめの表もこの型を使うので、欄を足して読むと、確かめを足すまでコンパイラが止める（P4-WNA-AC11 (1)）
type Read<K extends "weatherCurrent.area" | "landslide.office", Field extends "role" | "sys" | "rows" | "label" | "facts"> = Pick<VocabItemOf<K>, "op" | "time" | "facts"> & Readonly<{ lists: readonly Pick<VocabItemOf<K>["lists"][number], Field>[] }>;
type WeatherItem = Read<"weatherCurrent.area", "role" | "sys" | "rows">;
type LandslideItem = Read<"landslide.office", "role" | "sys" | "rows" | "label" | "facts">;
function weatherItem(item: VocabItem): WeatherItem { if (item.k !== "weatherCurrent.area") throw new TypeError("warning kind"); return item; }
function landslideItem(item: VocabItem): LandslideItem { if (item.k !== "landslide.office") throw new TypeError("warning kind"); return item; }
const layerOf = (sys: WeatherItem["lists"][number]["sys"]) => among(sys, "prefecture", "primary", "municipalityGroup", "municipality", "stormSurge");

function summaryOf(domain: WarningSummary["domain"], { items: [normal] }: Domain<"weatherCurrent"> | Domain<"landslide">): WarningSummary {
  among(normal.operation, "normal"); among(normal.highestSeverity, null, "none", "below", "forecast", "advisory", "warning", "danger", "specialWarning");
  if (normal.updatedAt !== null && typeof normal.updatedAt !== "number") throw new TypeError("warning summary");
  return { domain, severity: normal.highestSeverity, updatedAt: normal.updatedAt };
}

function readWeather(value: Domain<"weatherCurrent">): { cities: WeatherCity[]; uppers: WarningArea[]; notes: Note[]; summary: WarningSummary | null } {
  const cities: WeatherCity[] = [], uppers: WarningArea[] = [], notes: Note[] = [];
  among(value.delivery, "full", "summary");
  if (value.delivery === "summary") return { cities, uppers, notes, summary: summaryOf("weather", value) };
  for (const item of list(value.wire.items).map(weatherItem)) {
    const operation = operationOf(item.op), time = jst(text(item.time)), names = new Map<string, string | null>();
    const pref = str(list(item.facts).find(([key]) => key === "prefecture")?.[1]);
    const own: WeatherCity[] = [], upper = new Set<string>();
    for (const part of list(item.lists)) {
      among(part.role, "areas", "phenomena");
      if (part.role === "phenomena") for (const [code, name] of list(part.rows).map((row) => list(row))) names.set(str(code), name !== null && typeof name === "object" ? str(name.text) : text(name));
    }
    const kind = (code: string): WarningKind => ({ code, name: names.get(code) ?? null });
    for (const part of list(item.lists)) {
      if (part.role !== "areas") continue;
      const city = layerOf(part.sys) === "municipality";
      for (const [code, , kinds] of list(part.rows).map((row) => list(row))) {
        const codes = str(kinds).split(" ");
        if (city) own.push({ operation, city: str(code), kinds: codes.map(kind), time }); else for (const one of codes) if (CLASSES.some((cls) => cls.codes.includes(one))) upper.add(one);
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
  for (const item of list(value.wire.items).map(landslideItem)) {
    const operation = operationOf(item.op), time = jst(text(item.time));
    for (const part of list(item.lists)) {
      among(part.role, "kinds", "unreadable");
      if (part.role !== "kinds") continue;
      among(part.sys, "municipality");
      const kind = { code: str(list<readonly [string, unknown]>(part.facts).find(([key]) => key === "code")?.[1]), name: text(part.label) };
      if (level(kind) < 0) continue;
      for (const [code] of list(part.rows).map((row) => list(row))) {
        const city = str(code), key = cityKey(operation, city), other = offices.get(key);
        const newer = other?.time == null || time == null || minute(time) === minute(other.time) ? other == null || level(kind) > level(other.kind) : time > other.time;
        if (newer) offices.set(key, { operation, city, kind, time });
      }
    }
  }
  return { offices, summary: null };
}

// ---- 新着の判定に使ってよい値か（P4-WNA-AC11 (1)〜(3)）。カードが読まない所の違いも「読めない」にする ----
// frame.ts の fields は使えない（frame.ts → cards.ts → warning-cards.ts → この file の輪になる）
type Checks<T> = { readonly [K in keyof T]-?: (value: T[K], whole: T) => unknown };
function checkAll<T>(value: T, checks: Checks<T>): void { for (const key in checks) checks[key](value[key], value); }
function checkFact(facts: readonly (readonly [string, unknown])[], name: string): void { str(list(facts).map((fact) => list<unknown>(fact)).find(([key]) => key === name)?.[1]); }
function checkName(name: unknown): void {
  if (typeof name !== "object" || name === null) { text(name); return; }
  str(Reflect.get(name, "text")); among(Reflect.get(name, "cut"), true, false);
}
const WEATHER_LIST: Checks<WeatherItem["lists"][number]> = {
  role: (role) => among(role, "areas", "phenomena"), sys: (sys, { role }) => role === "phenomena" || layerOf(sys),
  rows: (rows, { role, sys }) => { for (const [code, name, kinds] of list(rows).map((row) => list(row))) if (role === "phenomena") { str(code); checkName(name); } else { str(kinds); if (sys === "municipality") str(code); } },
};
const LANDSLIDE_LIST: Checks<LandslideItem["lists"][number]> = {
  role: (role) => among(role, "kinds", "unreadable"), sys: (sys, { role }) => role === "unreadable" || among(sys, "municipality"), label: (label, { role }) => role === "unreadable" || text(label),
  facts: (facts, { role }) => role === "unreadable" || checkFact(facts, "code"),
  rows: (rows, { role }) => { for (const [code] of list(rows).map((row) => list(row))) if (role === "kinds") str(code); },
};
const common = { op: operationOf, time: text };
const WEATHER_ITEM: Checks<WeatherItem> = { ...common, facts: (facts) => checkFact(facts, "prefecture"), lists: (lists) => { for (const part of list(lists)) checkAll(part, WEATHER_LIST); } };
const LANDSLIDE_ITEM: Checks<LandslideItem> = { ...common, facts: (facts) => { for (const fact of list(facts)) list(fact); }, lists: (lists) => { for (const part of list(lists)) checkAll(part, LANDSLIDE_LIST); } };
function wholeWeather(value: Domain<"weatherCurrent">): void {
  if (value.delivery !== "full") throw new TypeError("warning summary");
  for (const item of list(value.wire.items)) checkAll(weatherItem(item), WEATHER_ITEM);
  const at: unknown = value.nationalReportMs, normal: unknown = at == null ? null : Reflect.get(Object(at), "normal"); // 欄が無いのは前の版の FlEq（P4-WNA-AC11 (3)）
  if (normal !== null && (typeof normal !== "number" || jst(normal) == null)) throw new TypeError("warning national time");
}
function wholeLandslide(value: Domain<"landslide">): void {
  if (value.delivery !== "full") throw new TypeError("warning summary");
  for (const item of list(value.wire.items)) checkAll(landslideItem(item), LANDSLIDE_ITEM);
}
const passes = (check: () => void): boolean => { try { check(); return true; } catch { return false; } };

// 土砂災害の段を、気象の値の中の段と官署の段から 1 つ選ぶ（P4-WCD-AC03 (3)）。at は全国の報の時刻。from は、選んだ段を持つ官署の報
function pickKinds(kinds: readonly WarningKind[], office: Office | undefined, at: string | null): Readonly<{ kinds: readonly WarningKind[]; held: WarningKind | null; from: Office | null }> {
  const held = kinds.filter((kind) => level(kind) >= 0).reduce<WarningKind | null>((top, kind) => (top == null || level(kind) > level(top) ? kind : top), null);
  const newer = held != null && (office == null || (at != null && office.time != null && minute(at) > minute(office.time)));
  const chosen = newer ? held : office?.kind ?? null;
  return { kinds: [...kinds.filter((kind) => level(kind) < 0), ...(chosen == null ? [] : [chosen])], held, from: office != null && chosen?.code === office.kind.code ? office : null };
}

// 要約に付く欄。無いのは、画面を開いたまま FlEq を前の版に戻した時（P4-HAC-AC05 (5)）
function sentHome(value: Domain<"weatherCurrent"> | Domain<"landslide">): Readonly<{ time: string | null; kinds: readonly WarningKind[] }> {
  const home: DisplayHomeKinds | null | undefined = value.delivery === "summary" ? value.home : null;
  if (home == null) throw new TypeError("warning home");
  return { time: jst(text(home.time)), kinds: list(home.kinds).map((kind) => list<unknown>(kind)).map(([code, name]) => ({ code: str(code), name: text(name) })) };
}
function homeOf({ current, host }: DisplayWireSnapshot, weather: ReturnType<typeof readWeather> | null, landslide: ReturnType<typeof readLandslide> | null, at: string | null): HomeWarnings | null {
  const home = host?.home, city = home == null || home === "notFound" ? null : home.weather;
  if (city == null) return null;
  let faulty = weather == null || landslide == null;
  const sent = (value: Parameters<typeof sentHome>[0]) => { try { return sentHome(value); } catch { faulty = true; return { time: null, kinds: [] }; } };
  const own = weather?.summary == null ? weather?.cities.filter((item) => item.operation === "normal" && item.city === city) ?? [] : [sent(current.weatherCurrent)];
  let office = landslide?.offices.get(cityKey("normal", city));
  if (landslide?.summary != null) { const { time, kinds } = sent(current.landslide), kind = kinds.find((item) => level(item) >= 0); if (kind != null) office = { operation: "normal", city, kind, time }; }
  const { kinds, held, from } = pickKinds(own.flatMap((item) => item.kinds), office, at), shown = kinds.filter(isShown);
  const times = [...own.filter((item) => item.kinds.some((kind) => (level(kind) < 0 ? isShown(kind) : kind.code === held?.code && shown.some(({ code }) => code === kind.code)))), ...(from == null ? [] : [from])];
  return { kinds: shown, times: times.flatMap(({ time }) => time ?? []), faulty };
}

function build(snapshot: DisplayWireSnapshot): Warnings {
  const { current } = snapshot;
  let faulty = false;
  // 片方が読めなければ、もう片方だけで決める（P4-WCD-AC06 (5)）
  const attempt = <T>(read: () => T): T | null => { try { return read(); } catch { faulty = true; return null; } };
  const weather = attempt(() => readWeather(current.weatherCurrent)), landslide = attempt(() => readLandslide(current.landslide));
  const read = { weather: weather != null && passes(() => wholeWeather(current.weatherCurrent)), landslide: landslide != null && passes(() => wholeLandslide(current.landslide)) };
  const times = new Map<string, string>(), areas: WarningArea[] = [...weather?.uppers ?? []], offices = new Map(landslide?.offices);
  const note = (key: string, time: string | null) => { if (time != null && time > (times.get(key) ?? "")) times.set(key, time); };
  for (const [key, time] of weather?.notes ?? []) note(key, time);
  // 無い欄は故障でなく、前の版の値（P4-WCD-AC03 (4)）
  const national = (operation: Operation): string | null => { const at: unknown = current.weatherCurrent?.nationalReportMs?.[operation]; return typeof at === "number" ? jst(at) : null; };
  const nationals = { normal: national("normal"), training: national("training"), test: national("test") };
  for (const { operation, city, kinds } of weather?.cities ?? []) {
    const key = cityKey(operation, city), office = offices.get(key), at = nationals[operation], pref = prefOf(city);
    offices.delete(key);
    const picked = pickKinds(kinds, office, at);
    if (picked.from != null) note(timeKey(operation, pref), picked.from.time);
    areas.push({ operation, pref, city, kinds: picked.kinds });
  }
  for (const { operation, city, kind, time } of offices.values()) {
    const pref = prefOf(city);
    note(timeKey(operation, pref), time);
    areas.push({ operation, pref, city, kinds: [kind] });
  }
  return { areas, times, faulty, read, home: homeOf(snapshot, weather, landslide, nationals.normal), summaries: [weather?.summary, landslide?.summary].flatMap((summary) => (summary == null ? [] : [summary])) };
}

// 同じ値は、受けた時も描く時も同じ object で来る
const built = new WeakMap<DisplayWireSnapshot, Warnings>();
function warningsOf(snapshot: DisplayWireSnapshot): Warnings {
  const held = built.get(snapshot) ?? build(snapshot);
  built.set(snapshot, held);
  return held;
}

export { ADVISORIES, CLASSES, groupOf, isCompared, timeKey, warningsOf };
export type { WarningArea, WarningClass, WarningKind, Warnings };
