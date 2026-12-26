import type { Operation, XmlElement } from "../../../contracts/p1-parser-boundary.types";
import type {
  ClockReading, DiagnosticDetails, NoticeKind, NoticeMark, NotificationIntent, ReportRef,
} from "../../../contracts/p2-shared-runtime.types";
import type {
  WeatherCurrentInput, WeatherCurrentSnapshot, WeatherCurrentUnitState, WeatherCurrentUnitStep,
} from "../../../contracts/p2-weather-current-unit.types";
import type { WeatherCurrentNotice, WeatherCurrentNoticeTarget, WeatherCurrentNotificationPayload } from "../../../contracts/p3-weather-notice.types";
import type { AreaCodeTable } from "../../../contracts/p4-gis-assets.types";
import areaCodes from "../../../assets/gis/area-codes.v1.json";
import { children, first, scalar, text } from "../../decode-material/xml-read";
import { cut } from "../../domains/landslide/landslide";
import { WARNING_TYPES, dirty, nextWeatherCurrentDeadline, seriesExists } from "../../domains/weather-current/weather-current";
import {
  cancelText, freshState, heard, markNotice, noticeId, noticed, readNoticeMark, recoveredCancels, recoveredPayload, rememberCancel, versionDigest,
} from "../notice-mark";
import { dropUntold, fitPending, joins, renewed } from "../pending";
import { areaEntry, weatherCurrentAreas } from "./weather-current-public";

// P3-WEATHER-NOTICE-001（C20、H11・H16・H19・H27）: U-W の通知 intent・系列ごとの通知の印・pending の上限と外す規則。
// 無いと U-W は通知を作れず、H19 の取消と再起動の後の照合も効かない（P3-WN-AC14 (1)）。

type State = WeatherCurrentUnitState;
type Step = Omit<WeatherCurrentUnitStep, "displayChanges" | "confirmationEvidence">;
type Entry = NonNullable<ReturnType<typeof areaEntry>>;
type Cell = Entry["cells"][number];
type Level = 4 | 5;
type Raised = Readonly<{ prefecture: string; layer: number; areaCode: string; phenomenon: string; level: Level; cell: Cell }>;

const TTL = { desktop: 180_000, sound: 60_000 } as const;
const NOTICE_BOUNDS = { title: 160, body: 512 } as const;
const PREFIX: Readonly<Record<Operation, string>> = { normal: "", training: "【訓練】", test: "【試験】" };
const NOT_CURRENT = new Set(["解除", "発表警報・注意報はなし"]);
const PAYLOAD_LEVELS = ["info", "warning", "critical", "cancel"] as const;
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(["domain", "level", "title", "body", "targets", "reportDateTime", "recovered"]);
const encoder = new TextEncoder();
const EMPTY: ReadonlyMap<string, Readonly<{ level: Level; cell: Cell }>> = new Map();

const seriesKey = (item: Readonly<{ subject: string; operation: Operation }>) => `${item.operation}\u0000${item.subject}`;
const cellKey = (layer: number, areaCode: string, phenomenon: string) => `${layer}\u0000${areaCode}\u0000${phenomenon}`;
const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

// P3-WN-AC01 (1)(2): 段は Kind/Code の十の位（3 は L5、4 は L4。土砂の 39・49 は U-L が出すので外す、P3-WN-D-LANDSLIDE=A）。
// 現象は一の位（33 と 43 は同じ大雨）。解除・なし・Code 00 は段を持たない。復元して未確認の行も数える（Q-NOTICE.restart）。
function levelOf(code: string | null, status: unknown): Level | null {
  if (code == null || typeof status !== "string" || NOT_CURRENT.has(status) || !/^[34]\d$/.test(code) || code === "39" || code === "49") return null;
  return code[0] === "3" ? 5 : 4;
}

// 合わせの府県 1 つの区域×現象の段の最大と、その段の行。合わせの Entry は変わらない府県で使い回されるので、Entry ごとに 1 回だけ数える。
const levelCache = new WeakMap<Entry, ReadonlyMap<string, Readonly<{ level: Level; cell: Cell }>>>();
function levels(entry: Entry | null): ReadonlyMap<string, Readonly<{ level: Level; cell: Cell }>> {
  if (entry == null) return EMPTY;
  let found = levelCache.get(entry);
  if (found == null) {
    const map = new Map<string, Readonly<{ level: Level; cell: Cell }>>();
    for (const cell of entry.cells) {
      const level = levelOf(cell.code, cell.status);
      if (level == null) continue;
      const key = cellKey(cell.type, cell.areaCode, cell.code![1]);
      if ((map.get(key)?.level ?? 0) < level) map.set(key, { level, cell });
    }
    found = map;
    levelCache.set(entry, found);
  }
  return found;
}
const entryOf = (state: State, operation: Operation, prefecture: string) => areaEntry(state, `${operation}\u0000${prefecture}`);

// 報の版の段の最大（取消を知らせるかの条件、P3-WN-D-CANCEL）。0 は L4・L5 の行が無い。
const snapshotCache = new WeakMap<WeatherCurrentSnapshot, number>();
function snapshotLevel(snapshot: WeatherCurrentSnapshot | null): number {
  if (snapshot == null) return 0;
  let found = snapshotCache.get(snapshot);
  if (found == null) {
    found = 0;
    for (const rows of Object.values(snapshot.phenomena)) if (Array.isArray(rows)) for (const row of rows) {
      if (row == null || typeof row !== "object" || Array.isArray(row)) continue;
      const code = row.code;
      found = Math.max(found, levelOf(typeof code === "string" ? code : null, row.status) ?? 0);
    }
    snapshotCache.set(snapshot, found);
  }
  return found;
}

// ---- 文面（P3-WN-AC04、P3-WN-D-TEXT=A） ----

const kindName = (cell: Cell, level: Level) => cell.name?.replace(/^レベル[0-9０-９]+/, "") || (level === 5 ? "特別警報" : "危険警報");

type Kind = { code: string; level: Level; name: string; cells: Raised[] };
// 上がった Kind を重い順（L5 が先、同じ段は Code の昇順）に。
function kindsOf(raised: readonly Raised[]): Kind[] {
  const kinds = new Map<string, Kind>();
  for (const item of raised) {
    const code = item.cell.code!;
    const found = kinds.get(code);
    if (found == null) kinds.set(code, { code, level: item.level, name: kindName(item.cell, item.level), cells: [item] });
    else found.cells.push(item);
  }
  return [...kinds.values()].sort((left, right) => right.level - left.level || compareText(left.code, right.code));
}

// 区域が属す府県予報区等の Code（P4-ARN-AC01）。同じ Code が別の層にもあるので、層ごとに引く。
const table: AreaCodeTable = areaCodes;
const CITY_LAYER = 3;
const PREFECTURE_NAMES: ReadonlyMap<string, string> = new Map(table.weatherPrefecture.map((item) => [item.code, item.name]));
const areaKey = (layer: number, areaCode: string) => `${layer}\u0000${areaCode}`;
const AREA_PREFECTURES = new Map<string, string>();
// 先頭 2 桁の同じ府県予報区等が 2 つ以上なら null（01・46・47）。
const SOLE_PREFECTURES = new Map<string, string | null>();
for (const { code } of table.weatherPrefecture) {
  AREA_PREFECTURES.set(areaKey(0, code), code);
  SOLE_PREFECTURES.set(code.slice(0, 2), SOLE_PREFECTURES.has(code.slice(0, 2)) ? null : code);
}
// 上の層から順に入れる（下の層は 1 つ上の層の答えを引く）。
for (const [layer, rows] of [[1, table.weatherPrimary.map((item) => [item.code, item.prefecture])], [2, table.weatherGroup.map((item) => [item.code, item.primary])],
  [CITY_LAYER, table.weatherCity.map((item) => [item.code, item.group])]] as const)
  for (const [code, parent] of rows) {
    const prefecture = AREA_PREFECTURES.get(areaKey(layer - 1, parent));
    if (prefecture != null) AREA_PREFECTURES.set(areaKey(layer, code), prefecture);
  }
// 表に無い Code と高潮予報区間は、先頭 2 桁の府県予報区等が 1 つだけならそれ。決められなければ null。
const prefectureForecastAreaOf = (layer: number, areaCode: string): string | null =>
  AREA_PREFECTURES.get(areaKey(layer, areaCode)) ?? SOLE_PREFECTURES.get(areaCode.slice(0, 2)) ?? null;

// 並べる物（P4-ARN-AC07 (1)）: 府県予報区等・市町村等の Code の昇順に、上がった市町村等。市町村等が無い府県予報区等は、それ自体を 1 つ（city が null）。
type Place = Readonly<{ prefecture: string; city: string | null }>;
function placesOf(cells: readonly Raised[], prefectureOf: (item: Raised) => string | null): Place[] {
  const cities = new Map<string, string[]>();
  for (const item of cells) {
    const prefecture = prefectureOf(item);
    if (prefecture == null) continue;
    const found = cities.get(prefecture) ?? [];
    if (item.layer === CITY_LAYER) found.push(item.areaCode);
    cities.set(prefecture, found);
  }
  return [...cities].sort(([left], [right]) => compareText(left, right)).flatMap(([prefecture, codes]): Place[] =>
    codes.length === 0 ? [{ prefecture, city: null }] : codes.sort(compareText).map((city) => ({ prefecture, city })));
}

// 1 つの種類の字。names は書ける場所の名前の数、text は先頭の shown 個だけを書いた字。
type Line = Readonly<{ names: number; text: (shown: number) => string }>;
// 種類の名前と数を先に残し、場所の名前は軽い種類の後ろから、入るまで落とす（P4-ARN-AC07）。上限に入る名前は 1 字＋「、」で多くて半分の数。
function fitBody(prefix: string, lines: readonly Line[]): string {
  for (let shown = Math.min(lines.reduce((sum, line) => sum + line.names, 0), NOTICE_BOUNDS.body / 2); ; shown--) {
    let left = shown;
    const body = prefix + lines.map((line) => {
      const own = Math.min(left, line.names);
      left -= own;
      return line.text(own);
    }).join(" / ");
    if (shown === 0 || body.length <= NOTICE_BOUNDS.body) return cut(body, NOTICE_BOUNDS.body);
  }
}

// 受理（weather-current.ts の elements）と同じく、接頭辞の付いた要素は別の要素として読まない（P4-ARN-AC02 (4)）。
const named = (parent: XmlElement, name: string): XmlElement[] => children(parent, name).filter((node) => node.name === name);
type AreaNames = Readonly<{ prefectures: ReadonlyMap<string, string>; firsts: ReadonlyMap<string, string>; cities: ReadonlyMap<string, string> }>;
// 受けた報の Body の区域名を 1 回の走査で引く（上がった区域があるときだけ呼ぶ、P3-WN-AC13 (2)）。firsts は先頭 2 桁 → その最初の府県予報区等の Code。属性名は受理（weather-current.ts の attribute）と同じく大文字と小文字を区別しない。
function areaNames(material: Extract<WeatherCurrentInput, { kind: "receive" }>["material"], wanted: ReadonlySet<string>): AreaNames {
  const prefectures = new Map<string, string>(), firsts = new Map<string, string>(), cities = new Map<string, string>();
  for (const body of named(material.xml, "Body")) for (const warning of named(body, "Warning")) {
    const layer = (WARNING_TYPES as readonly string[]).indexOf(warning.attributes.find((item) => item.name.toLowerCase() === "type")?.value.trim() ?? "");
    if (layer !== 0 && layer !== CITY_LAYER) continue;
    for (const item of named(warning, "Item")) for (const area of named(item, "Area")) {
      const [code] = named(area, "Code").map(scalar), [name] = named(area, "Name").map(scalar);
      if (code == null || name == null || name === "") continue;
      if (layer === CITY_LAYER) {
        if (wanted.has(code)) cities.set(code, name);
        continue;
      }
      if (!prefectures.has(code)) prefectures.set(code, name);
      if (!firsts.has(code.slice(0, 2))) firsts.set(code.slice(0, 2), code);
    }
  }
  return { prefectures, firsts, cities };
}

// 受けた時の 1 種類: 「<種類> <府県予報区等> <市町村>、<市町村>」（P4-ARN-AC02 (2)〜(4)）。名前の無い区域は「ほか n」に数える。
function raisedLine(kind: Kind, prefectureOf: (item: Raised) => string, names: AreaNames): Line {
  const places = placesOf(kind.cells, prefectureOf), written: string[] = [];
  // 市町村等の無い府県予報区等の、最も後ろの位置。書かなかった物に入れば「市町村」と書けない（P4-ARN-AC07 (3)）。
  let regionAt = -1, last: string | null = null;
  for (const { prefecture, city } of places) {
    const place = names.prefectures.get(prefecture) ?? "", name = city == null ? place : names.cities.get(city) ?? "";
    if (city == null) regionAt = name === "" ? Infinity : Math.max(regionAt, written.length);
    if (name === "") continue;
    written.push(city == null || place === "" || prefecture === last ? name : `${place} ${name}`);
    last = prefecture;
  }
  return { names: written.length, text: (shown) => {
    const rest = places.length - shown, count = `${rest} ${regionAt >= shown ? "地域" : "市町村"}`;
    if (shown === 0) return `${kind.name} ${count}`;
    return `${kind.name} ${written.slice(0, shown).join("、")}${rest === 0 ? "" : `、ほか ${count}`}`;
  } };
}
// 取り直しの 1 種類: 「<種類> <数>地域（<府県予報区等>、…）」（P4-ARN-AC03）。報の名前は保存していないので表の名前。決められない区域は数にだけ入れる。
function recoveredLine(kind: Kind): Line {
  const prefectureOf = (item: Raised) => prefectureForecastAreaOf(item.layer, item.areaCode);
  const places = placesOf(kind.cells, prefectureOf), unplaced = kind.cells.filter((item) => prefectureOf(item) == null).length;
  const written = [...new Set(places.map((item) => item.prefecture))].flatMap((code) => PREFECTURE_NAMES.get(code) ?? []);
  return { names: written.length, text: (shown) => {
    const rest = written.length - shown, count = `${kind.name} ${places.length + unplaced}地域`;
    return shown === 0 ? count : `${count}（${written.slice(0, shown).join("、")}${rest === 0 ? "" : `、ほか ${rest} 府県`}）`;
  } };
}

function raiseText(material: Extract<WeatherCurrentInput, { kind: "receive" }>["material"], raised: readonly Raised[]): Readonly<{ title: string; body: string }> {
  const kinds = kindsOf(raised), top = kinds[0];
  const names = areaNames(material, new Set(raised.filter((item) => item.layer === CITY_LAYER).map((item) => item.areaCode)));
  // 決められない区域は、同じ報で先頭 2 桁が同じ最初の府県予報区等に入れる（P4-ARN-D-UNKNOWN=A）。
  const prefectureOf = (item: Raised) => prefectureForecastAreaOf(item.layer, item.areaCode) ?? names.firsts.get(item.prefecture) ?? item.prefecture;
  const prefectures = [...new Set(top.cells.map(prefectureOf))].sort(compareText), place = names.prefectures.get(prefectures[0]);
  const correction = material.infoTypeRaw === "訂正";
  const title = `${PREFIX[material.operation]}${correction ? "[訂正] " : ""}${top.name}${place == null ? "" : `（${place}${prefectures.length > 1 ? "ほか" : ""}）`}`;
  return { title: cut(title, NOTICE_BOUNDS.title), body: fitBody(correction ? "訂正: " : "", kinds.map((kind) => raisedLine(kind, prefectureOf, names))) };
}

// 府県・層・現象・段が同じ区域は 1 件（P4-NQ-AC08）。無いと、全国の特別警報の知らせだけで待ちの上限が埋まり、次の通知が落ちる。
function targetsOf(raised: readonly Raised[]): WeatherCurrentNoticeTarget[] {
  const targets = new Map<string, WeatherCurrentNoticeTarget>();
  for (const { prefecture, layer, areaCode, phenomenon, level } of [...raised]
    .sort((left, right) => left.layer - right.layer || compareText(left.areaCode, right.areaCode) || compareText(left.phenomenon, right.phenomenon))) {
    const key = `${prefecture}\u0000${layer}\u0000${phenomenon}\u0000${level}`, found = targets.get(key);
    targets.set(key, [prefecture, layer, found == null ? areaCode : `${found[2]} ${areaCode}`, phenomenon, level]);
  }
  return [...targets.values()];
}

// ---- intent・admit・印 ----

function intentsOf(state: State, source: ReportRef, transition: NotificationIntent["transition"], payload: WeatherCurrentNotificationPayload,
  now: number): NotificationIntent[] {
  // P3-WN-D-TRAINING=A: training・test は desktop だけ。
  const channels = source.operation === "normal" ? ["desktop", "sound"] as const : ["desktop"] as const;
  return channels.map((channel) => ({ id: noticeId("U-W", source.subject, "", source, transition, channel), unit: "U-W", subject: source.subject,
    operation: source.operation, source, transition, channel, payload, createdAt: now, expiresAt: now + TTL[channel], nextAttemptAt: now,
    attempts: 0, configRevision: state.schemaVersion, disposition: "pending", ...freshState("U-W", source.operation) }));
}

const byteCache = new WeakMap<NotificationIntent, number>();
function intentBytes(item: NotificationIntent): number {
  let size = byteCache.get(item);
  if (size == null) { size = encoder.encode(JSON.stringify(item)).byteLength; byteCache.set(item, size); }
  return size;
}
// Q-NOTICE.capacity（P3-WN-AC06 (1)(2)）。置換はしない。同じ id の pending があれば足さない（無いと encode の id の一意で throw し続ける）。
function admit(current: readonly NotificationIntent[], fresh: readonly NotificationIntent[]):
  Readonly<{ intents: readonly NotificationIntent[]; admitted: readonly NotificationIntent[]; dropped: number }> {
  const ids = new Set(current.map((item) => item.id)), adding = fresh.filter((item) => !ids.has(item.id));
  return fitPending(current, new Set(), adding, intentBytes);
}

// P3-NL-AC02 (3): admit を通った版と種類を系列の印に足す。系列が state に無ければ印を作らない（codec の孤児の印にしない、P3-WN-AC05 (5)）。
function marked(state: State, series: Readonly<{ subject: string; operation: Operation }>, version: string, kind: NoticeKind): readonly WeatherCurrentNotice[] {
  if (!seriesExists(state, series.operation, series.subject)) return state.notices;
  const at = state.notices.findIndex((item) => item.subject === series.subject && item.operation === series.operation);
  const notice = { subject: series.subject, operation: series.operation, notice: markNotice(at < 0 ? undefined : state.notices[at].notice, version, kind) };
  return at < 0 ? [...state.notices, notice] : state.notices.map((item, index) => index === at ? notice : item);
}
// 系列の Map は notices の配列ごとに 1 回作る（取り直しは cell ごとに印を引く、契約適合 r0 の P3-6）。
const markIndex = new WeakMap<readonly WeatherCurrentNotice[], ReadonlyMap<string, NoticeMark>>();
function markOf(state: State, series: Readonly<{ subject: string; operation: Operation }>): NoticeMark | undefined {
  let index = markIndex.get(state.notices);
  if (index == null) { index = new Map(state.notices.map((item) => [seriesKey(item), item.notice])); markIndex.set(state.notices, index); }
  return index.get(seriesKey(series));
}

// P3-NL-AC02 (3)・AC08 (1): 系列の印の evidence を上げる（下げない）。印の無い系列は飛ばす（P3-WN-AC05 (7)）。
function changeNotices<V>(state: State, values: ReadonlyMap<string, V>, change: (mark: NoticeMark, value: V) => NoticeMark): State {
  if (values.size === 0) return state;
  let changed = false;
  const notices = state.notices.map((item) => {
    const value = values.get(seriesKey(item));
    const notice = value === undefined ? item.notice : change(item.notice, value);
    if (notice === item.notice) return item;
    changed = true;
    return { ...item, notice };
  });
  return changed ? { ...state, notices } : state;
}

// ---- 外す規則（P3-WN-AC06 (2)、Q-WN-PENDING-TARGETS の 3） ----

const targetCache = new WeakMap<object, readonly WeatherCurrentNoticeTarget[] | null>();
const targetsIn = (item: NotificationIntent) => {
  let found = targetCache.get(item.payload);
  if (found === undefined) { found = readTargets(item.payload.targets); targetCache.set(item.payload, found); }
  return found;
};
function holds(state: State, operation: Operation, [prefecture, layer, areaCodes, phenomenon, level]: WeatherCurrentNoticeTarget): boolean {
  const current = levels(entryOf(state, operation, prefecture));
  return areaCodes.split(" ").some((areaCode) => (current.get(cellKey(layer, areaCode, phenomenon))?.level ?? 0) >= level);
}
// 引上げの pending（targets を持つ）は、どの target も合わせでその段以上で成り立たないときだけ外す。rebuilt（operation\0府県）が null なら全部を見る
// （取り直しの採用の 1 回）。作り直した府県に target を持たない pending は読まない（費用は作り直した府県の pending の targets の和）。
function prune(intents: readonly NotificationIntent[], state: State, rebuilt: ReadonlySet<string> | null): readonly NotificationIntent[] {
  if (intents.length === 0 || rebuilt?.size === 0) return intents;
  const kept = intents.filter((item) => {
    const targets = targetsIn(item);
    if (targets == null || rebuilt != null && !targets.some((target) => rebuilt.has(`${item.operation}\u0000${target[0]}`))) return true;
    return targets.some((target) => holds(state, item.operation, target));
  });
  return kept.length === intents.length ? intents : kept;
}

// ---- 受信の step（P3-WN-AC02・AC03） ----

const headTitle = (material: Extract<WeatherCurrentInput, { kind: "receive" }>["material"]): string => text(first(material.xml, "Head"), "Title") ?? "";
// 受理の step（作り直した府県 rebuilt）に通知を当てる。origin=recovery の候補の作成では作らず外さない（P3-REC-D-UNIT-ENTRANCE=A、AC12 で 1 回）。
function receiveNotices(before: State, step: Step, input: Extract<WeatherCurrentInput, { kind: "receive" }>, rebuilt: ReadonlySet<string>): Step {
  const { material, clock } = input;
  if (material.origin === "recovery" && material.infoTypeRaw === "取消") for (const item of step.state.tombstones)
    if (item.source.inputId === material.inputId) rememberCancel(item.source, headTitle(material));
  if (material.origin === "recovery" || step.state === before) return step;
  const pending = prune(step.state.intents, step.state, rebuilt);
  const accepted = step.outcomes.find((item) => item.kind === "accepted");
  const outcome = accepted?.kind === "accepted" ? accepted.subjects[0] : undefined;
  let fresh: NotificationIntent[] = [], version = "", kind: NoticeKind = "report";
  if (outcome?.source != null && (outcome.transition === "activated" || outcome.transition === "updated")) {
    const source = outcome.source;
    const raised: Raised[] = [];
    for (const key of rebuilt) {
      const [operation, prefecture] = key.split("\u0000");
      if (operation !== source.operation) continue;
      const old = levels(entryOf(before, source.operation, prefecture));
      for (const [at, { level, cell }] of levels(entryOf(step.state, source.operation, prefecture)))
        // P3-WN-AC02 (2): 後の段が前の段より高く、その段の行が受けた報のものである区域×現象だけ（P3-WN-D-MERGED=A）。L4 の行で採った行が「特別警報から危険警報」（前回電文は特別警報）なら引下げで数えない（P3-USD-AC01）。
        if (cell.source.subject === source.subject && cell.source.inputId === source.inputId && (old.get(at)?.level ?? 0) < level && (level !== 4 || cell.status !== "特別警報から危険警報"))
          raised.push({ prefecture, layer: cell.type, areaCode: cell.areaCode, phenomenon: cell.code![1], level, cell });
    }
    if (raised.length !== 0) {
      version = versionDigest(source);
      if (!noticed(markOf(step.state, source), version, "report")) {
        const payload: WeatherCurrentNotificationPayload = { domain: "weather", level: raised.some((item) => item.level === 5) ? "critical" : "warning", ...raiseText(material, raised),
          targets: targetsOf(raised) };
        fresh = intentsOf(step.state, source, outcome.transition, payload, clock.wallTimeMs);
      }
    }
  } else if (outcome != null && material.infoTypeRaw === "取消" && outcome.transition === "unavailable"
    && step.state.unavailable.some((item) => item.subject === outcome.subject && item.operation === outcome.operation
      && item.reason === "historyUnavailable" && item.source.inputId === material.inputId)) {
    const series = { subject: outcome.subject, operation: outcome.operation };
    const previous = before.national[series.operation]?.subject === series.subject ? before.national[series.operation]!
      : before.partials.find((item) => item.subject === series.subject && item.operation === series.operation) ?? null;
    const source = step.state.tombstones.find((item) => item.subject === series.subject && item.operation === series.operation
      && item.source.inputId === material.inputId)?.source;
    // P3-WN-D-CANCEL・CANCEL-HEARD=A: 取消の直前の版の段で読む（P4-WH-AC03 (5)）。
    const mark = markOf(step.state, series);
    if (source != null && (snapshotLevel(previous) >= 4 || heard(mark))) {
      version = versionDigest(source);
      kind = "cancel";
      if (!noticed(mark, version, kind)) {
        const textValue = cancelText(headTitle(material), previous?.source.reportDateTimeRaw ?? null);
        fresh = intentsOf(step.state, source, "cancelled", { domain: "weather", level: "cancel",
          title: cut(PREFIX[series.operation] + textValue.title, NOTICE_BOUNDS.title), body: cut(textValue.body, NOTICE_BOUNDS.body) }, clock.wallTimeMs);
      }
    }
  }
  const notices = admit(pending, fresh);
  // 新しい intent が容量で外れただけでも欠けは数える（H39）。
  const diagnostics: DiagnosticDetails[] = notices.dropped === 0 ? [...step.diagnostics] : [...step.diagnostics,
    { level: "INFO", component: "weather-current", reason: "notificationCapacityEvicted", unit: "U-W", count: notices.dropped }];
  if (notices.intents === step.state.intents) return notices.dropped === 0 ? step : { ...step, diagnostics };
  const notice = notices.admitted.length === 0 ? step.state.notices : marked(step.state, fresh[0], version, kind);
  const persistence = step.state.persistence === before.persistence ? dirty(before.persistence, clock.monotonicMs) : step.state.persistence;
  const state = { ...step.state, intents: notices.intents, notices: notice, persistence };
  // P3-WN-AC06 (4): domain の期限は intent の無い state で計算したので取り直す。
  return { ...step, state, nextDeadline: nextWeatherCurrentDeadline(state), intents: [...step.intents, ...notices.admitted], diagnostics };
}

// P4-NMK-AC04 (4): その待ちが、今のレベル 4・5 を全部知らせる物か。系列に何県も入るので、別の県の音の途中で落ちた時に、鳴らなかった県の未通知を外さないために見る（起動の読み戻しの時だけ）。
function tellsAll(state: State, item: NotificationIntent): boolean {
  const told = new Map(targetsIn(item)?.flatMap(([prefecture, layer, areaCodes, phenomenon, level]) =>
    areaCodes.split(" ").map((areaCode) => [`${prefecture}\u0000${cellKey(layer, areaCode, phenomenon)}`, level] as const)));
  return weatherCurrentAreas(state).every((area) => area.operation !== item.operation || [...levels(entryOf(state, area.operation, area.prefecture))]
    .every(([at, { level }]) => (told.get(`${area.prefecture}\u0000${at}`) ?? 0) >= level));
}

// ---- 取り直しの採用（P3-WN-AC12、H27） ----

// open は取り直しを始めた時の state、candidate は採用する state、live は採用の直前の live。外す規則を最終の candidate に 1 回当て、
// open より上がった cell のうち、印の同じ版と live の同じ段以上を除いたものの全部を targets に info を 1 組作る（P3-WN-D-H27-L4=A）。
// raise が false なら外す規則だけを当てる（器を越える H27 を足さないとき、unit の行が使う）。
// 未通知の系列のある運用区分（P4-NMK-AC04 (5)）は、比べも除きもせず、合わせの L4・L5 の全部を 1 組で知らせ、その運用区分の未通知を全部外す（印の系列と、値になっている系列は替わりうる）。
// 先に在る待ちを外さずに入らなければ、上がった cell だけの組にして、未通知を残す。cancel が false なら取消を足さない。
function recoveryNotices(open: State, candidate: State, live: State, clock: ClockReading, raise = true, recoveryId = "", cancel = true): State {
  const pending = prune(candidate.intents, candidate, null);
  if (!raise) return pending === candidate.intents ? candidate : { ...candidate, intents: pending };
  const raised: (Raised & Readonly<{ risen: boolean }>)[] = [], versions = new Map<ReportRef, string>();
  const lost = new Set(candidate.notices.flatMap((item) => item.notice.untold === true ? [item.operation] : [])), told = new Set<Operation>();
  for (const area of weatherCurrentAreas(candidate)) {
    const old = levels(entryOf(open, area.operation, area.prefecture)), shown = levels(entryOf(live, area.operation, area.prefecture));
    for (const [at, { level, cell }] of levels(entryOf(candidate, area.operation, area.prefecture))) {
      const higher = (old.get(at)?.level ?? 0) < level && (shown.get(at)?.level ?? 0) < level;
      if (!lost.has(area.operation) && !higher) continue;
      let version = versions.get(cell.source);
      if (version == null) { version = versionDigest(cell.source); versions.set(cell.source, version); }
      const risen = higher && !noticed(markOf(candidate, cell.source), version, "report");
      if (lost.has(area.operation) || risen) raised.push({ prefecture: area.prefecture, layer: cell.type, areaCode: cell.areaCode, phenomenon: cell.code![1], level, cell, risen });
    }
  }
  // operation ごとに 1 組（統合担当の決め 2026-11-01、r1）。代表は最も重い段、同じ段は府県の Code の昇順（区域は層・Code・現象の順）。
  // 題は代表の Kind、本文は上がった Kind の全部（P4-ARN-AC03）。targets はその operation の上がった cell 全部。
  let intents = pending;
  const made = new Map<Operation, Readonly<{ source: ReportRef; fresh: readonly NotificationIntent[] }>>();
  const put = (operation: Operation, own: readonly Raised[], untold: boolean): void => {
    if (own.length === 0) return;
    const best = [...own].sort((left, right) => right.level - left.level || compareText(left.prefecture, right.prefecture)
      || left.layer - right.layer || compareText(left.areaCode, right.areaCode) || compareText(left.phenomenon, right.phenomenon))[0];
    const { source } = best.cell, kinds = kindsOf(own), kind = kinds.find((item) => item.code === best.cell.code)!;
    const at = new Date(Date.parse(source.reportDateTimeRaw) + 32_400_000).toISOString().slice(11, 16);
    const payload: WeatherCurrentNotificationPayload = { domain: "weather", level: "info", title: cut(`${PREFIX[operation]}${kind.name}（${at} 発表）`, NOTICE_BOUNDS.title),
      body: fitBody("", kinds.map(recoveredLine)), reportDateTime: source.reportDateTimeRaw, recovered: true, targets: targetsOf(own) };
    const notice = intentsOf(candidate, source, "updated", payload, clock.wallTimeMs), fresh = untold ? renewed(notice, intents, recoveryId, clock.wallTimeMs) : notice;
    const prior = made.get(operation)?.fresh ?? [], admitted = admit(prior.length === 0 ? intents : intents.filter((item) => !prior.includes(item)), fresh);
    if (admitted.admitted.length === 0 || untold && admitted.dropped !== 0) return;
    if (untold) told.add(operation);
    intents = admitted.intents;
    made.set(operation, { source, fresh });
  };
  // 上がった cell の組を先に全部足し、その後で、入る時だけ未通知の運用区分の組（合わせの全部）に替える（大きい組を先に足すと、後の運用区分の上がった cell が入らなくなる）。
  const operations = ["normal", "training", "test"] as const, cellsOf = (operation: Operation) => raised.filter((item) => item.cell.source.operation === operation);
  for (const operation of operations) put(operation, cellsOf(operation).filter((item) => item.risen), false);
  for (const operation of operations) if (lost.has(operation)) {
    const all = cellsOf(operation);
    if (all.length === 0) told.add(operation); else put(operation, all, true);
  }
  let notices = [...made.values()].reduce((marks, { source }) => marked({ ...candidate, notices: marks }, source, versions.get(source)!, "report"), candidate.notices);
  // P4-NMK-AC01: 新しく取消になった系列の知らせ。取消の後に値の行が無い系列だけ（出し直しまで採れていれば、最後の報は取消でない）。
  const rows = (state: State) => [...state.tombstones, ...Object.values(state.national).filter((item) => item != null), ...state.partials]
    .map((item) => ({ subject: seriesKey(item), source: item.source, notice: markOf(state, item) }));
  const shown = new Set([...Object.values(candidate.national).filter((item) => item != null), ...candidate.partials].map(seriesKey));
  const cancels = !cancel ? [] : recoveredCancels(rows(live), rows({ ...candidate, national: {}, partials: [] })).filter(({ record }) => !shown.has(record.subject));
  for (const { source, title, body } of cancels) {
    const admitted = admit(intents, intentsOf(candidate, source, "cancelled", { domain: "weather", level: "cancel",
      title: cut(PREFIX[source.operation] + title, NOTICE_BOUNDS.title), body: cut(body, NOTICE_BOUNDS.body) }, clock.wallTimeMs));
    if (!joins(intents, admitted)) continue;
    intents = admitted.intents;
    notices = marked({ ...candidate, notices }, source, versionDigest(source), "cancel");
  }
  // 作れたか、知らせる物が 1 つも出ていない運用区分の未通知を外す。
  const settled = dropUntold({ ...candidate, notices, intents }, UNTOLD, (series) => told.has(operationIn(series)));
  return settled.intents === candidate.intents && settled.notices === candidate.notices ? candidate : settled;
}
const operationIn = (series: string): Operation => series.startsWith("training\u0000") ? "training" : series.startsWith("test\u0000") ? "test" : "normal";
// 保存の上限（fits）は unit の側が受理と同じ計量で見る。active は運用区分で見るので使わない（recoveryNotices）。
const UNTOLD = { series: seriesKey, marks: (state: State) => state.notices.map((item) => [seriesKey(item), item.notice] as const), change: changeNotices, active: () => new Set<string>(), fits: () => true };

// ---- codec（P3-WN-AC05 (6)・AC07 (3)） ----

// 系列ごとに 1 件、項目ごとに確かめて組み立てる。系列が state にあるかは unit の codec が系列の集合で見る。形の外は null。
function readNotices(value: unknown): readonly WeatherCurrentNotice[] | null {
  if (!Array.isArray(value)) return null;
  const notices: WeatherCurrentNotice[] = [], seen = new Set<string>();
  for (const item of value) {
    if (item == null || typeof item !== "object" || Array.isArray(item)) return null;
    const row: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(item));
    const operation = row.operation === "normal" || row.operation === "training" || row.operation === "test" ? row.operation : null;
    const notice = readNoticeMark(row.notice, "untold");
    if (operation == null || typeof row.subject !== "string" || row.subject === "" || notice == null || Object.keys(row).length !== 3) return null;
    const key = seriesKey({ subject: row.subject, operation });
    if (seen.has(key)) return null;
    seen.add(key);
    notices.push({ subject: row.subject, operation, notice });
  }
  return notices;
}

// targets: 府県は 2 桁の数字、層は 0〜4、区域の Code は数字（2 つ以上は空白 1 つで区切る、P4-NQ-AC08）、現象は 1 桁の数字、段は 4 か 5、重なり無し、1 件以上。
function readTargets(value: unknown): readonly WeatherCurrentNoticeTarget[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const targets: WeatherCurrentNoticeTarget[] = [], seen = new Set<string>();
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 5) return null;
    const [prefecture, layer, areaCodes, phenomenon, level] = item;
    if (typeof prefecture !== "string" || !/^\d{2}$/.test(prefecture) || typeof layer !== "number" || !Number.isInteger(layer) || layer < 0
      || layer >= WARNING_TYPES.length || typeof areaCodes !== "string" || !/^\d+(?: \d+)*$/.test(areaCodes) || typeof phenomenon !== "string"
      || !/^\d$/.test(phenomenon) || level !== 4 && level !== 5) return null;
    for (const areaCode of areaCodes.split(" ")) {
      const key = `${prefecture}\u0000${cellKey(layer, areaCode, phenomenon)}`;
      if (seen.has(key)) return null;
      seen.add(key);
    }
    targets.push([prefecture, layer, areaCodes, phenomenon, level]);
  }
  return targets;
}

// intent の payload を項目ごとに確かめて組み立てる。targets は取消でない intent だけが持ち（持つなら各項目を確かめる）、発表時刻と
// 取り直しの印は対（recoveredPayload）で targets を持つ intent だけ。形の外は null。
function readPayload(payload: unknown, transition: unknown): WeatherCurrentNotificationPayload | null {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(payload));
  const recovered = recoveredPayload(value), level = PAYLOAD_LEVELS.find((item) => item === value.level);
  if (Object.keys(value).some((key) => !PAYLOAD_KEYS.has(key)) || value.domain !== "weather" || level == null
    || typeof value.title !== "string" || value.title === "" || typeof value.body !== "string" || value.body === "" || recovered == null) return null;
  const base = { domain: "weather" as const, level, title: value.title, body: value.body };
  if (value.targets === undefined) return "recovered" in recovered ? null : base;
  const targets = transition === "cancelled" ? null : readTargets(value.targets);
  return targets == null ? null : { ...base, ...recovered, targets };
}

// 系列の印 1 件の上界（区切りを含む JSON UTF-8）。受理の器の判定に足す（P3-WN-AC06 (3)）。
function noticeReserve(series: Readonly<{ subject: string; operation: Operation }> | undefined): number {
  if (series == null || series.subject === "") return 0;
  const notice: WeatherCurrentNotice = { subject: series.subject, operation: series.operation,
    notice: { version: "0".repeat(16), kinds: ["report", "cancel", "expiry"], evidence: "unattempted", untold: true } };
  return encoder.encode(JSON.stringify(notice)).byteLength + 1;
}

export { UNTOLD, changeNotices, noticeReserve, readNotices, readPayload, receiveNotices, recoveryNotices, seriesKey, tellsAll };
