import { createHash } from "node:crypto"; import { isDeepStrictEqual } from "node:util";

import type { Operation } from "../../contracts/p1-parser-boundary.types";
import type { NotificationChannelState } from "../../contracts/p2-notification-delivery.types";
import type {
  DiagnosticDetails,
  PersistenceStatus,
  ReportRef,
  RuntimeConfirmation,
  RuntimeDisplaySubject,
  RuntimeUnitId,
  RuntimeUnitView,
  UnconfirmedReason,
} from "../../contracts/p2-shared-runtime.types";
import type {
  DisplayAreaSystem,
  DisplayChannelView,
  DisplayDomainProjection,
  DisplayDomainView,
  DisplayNoticeSource,
  DisplaySeverity,
  DisplaySnapshot,
  DisplaySummaryItem,
  SnapshotProjectionInput,
  SnapshotProjectionResult,
  SnapshotProjectionState,
  VisibleNotice,
} from "../../contracts/p2-snapshot-sse.types";
import type { SeismicIntensityItem } from "../../contracts/p3-seismic-unit.types";
import type { TsunamiAreaClass } from "../../contracts/p3-tsunami-unit.types";
import { KIND_CLASS } from "../domains/tsunami/tsunami";
import { VPNO_TYPE, WARNING_TYPES, parseScopeToken } from "../domains/weather-current/weather-current";

// P2-SNAPSHOT-SSE-001 RES-01/03/04/05/06 and P2-A8-NOTICE.
const SNAPSHOT_BYTES = 1_048_576;
const DOMAIN_BUDGET = 65_536;
const COMMON_BUDGET = 65_536;
const STRING_BYTES = 256;
const NOTICE_ITEMS = 64;
const OFFICE_BYTES = 256;
// Same marker as A1 boundedString, so a reason already cut upstream reads the same.
const TRUNCATED_MARKER = "[truncated:fieldLimit]";
const DATE_LIMIT = 8_640_000_000_000_000;
const OPERATIONS = ["normal", "training", "test"] as const;
const TTL: Readonly<Record<RuntimeUnitId, number>> = { "U-E": 15_000, "U-W": 60_000, "U-F": 60_000, "U-T": 60_000, "U-Q": 60_000, "U-N": 60_000,
  "U-V": 60_000, "U-L": 60_000, "U-R": 60_000, "U-B": 60_000, "U-M": 60_000, "U-Y": 60_000 };
const NOTICE_TEXT = { eewNew: "緊急地震速報を確認", eewWarning: "緊急地震速報が警報に変わりました" } as const;
// null: the unit never makes an unavailable notice (U-E has no unavailable state).
const UNAVAILABLE_TEXT: Readonly<Record<RuntimeUnitId, string | null>> = {
  "U-E": null, "U-W": "気象警報の現況を確認できません", "U-F": "気象時系列情報を確認できません", "U-T": null, "U-Q": null, "U-N": null, "U-V": null,
  "U-L": null, "U-R": null, "U-B": null, "U-M": null, "U-Y": null,
};
// true: the unit counts events per warning class (A4); the others count from the view's own rows.
const COUNTS_BY_WARNING_CLASS: Readonly<Record<RuntimeUnitId, boolean>> = { "U-E": true, "U-W": false, "U-F": false, "U-T": false, "U-Q": false, "U-N": false,
  "U-V": false, "U-L": false, "U-R": false, "U-B": false, "U-M": false, "U-Y": false };
const INFORMATION_TYPE = { "U-E": "eew", "U-W": "weather-warning", "U-F": "weather-warning-timeseries", "U-T": "tsunami", "U-Q": "earthquake",
  "U-N": "nankai", "U-V": "volcano", "U-L": "landslide", "U-R": "flood", "U-B": "briefing", "U-M": "local-bulletins", "U-Y": "typhoon" } as const;
const AREA_SYSTEMS: Readonly<Record<RuntimeUnitId, readonly DisplayAreaSystem[]>> = {
  "U-E": ["eewArea"],
  "U-W": ["prefecture", "primary", "municipalityGroup", "municipality", "stormSurge"],
  "U-F": ["forecastArea"],
  "U-T": ["tsunamiForecastArea", "tsunamiStation"],
  // U-Q の view は観測点を載せない（P3-C7-AC12）ので seismicStation を数えない。
  "U-Q": ["prefecture", "seismicArea", "municipality"],
  // P3-C8-SNAPSHOT=A: 南海トラフは区域を持たない。
  "U-N": [],
  // P3-C9-SNAPSHOT=A: 火山は区域の数え方を持たない。
  "U-V": [],
  // P3-C10-SNAPSHOT=A: 土砂は市町村等の区域だけ。
  "U-L": ["municipality"],
  // P3-C11-SNAPSHOT=A: 洪水は区域の数え方を持たない。
  "U-R": [],
  // P3-C12-SNAPSHOT=A: 速報は区域の数え方を持たない。
  "U-B": [],
  // P3-C13-SNAPSHOT=A: 竜巻・熱中症・解説は区域の数え方を持たない。
  "U-M": [],
  // P3-C14-SNAPSHOT=A: 台風は区域の数え方を持たない。
  "U-Y": [],
};
// Fixed key order keeps full and summary items byte-identical whatever order counts arrive in.
const UNAVAILABLE_KEYS = ["capacityExceeded", "historyUnavailable", "coverageIncomplete"] as const;
const UNKNOWN_KEYS = ["unknown", "missing", "empty"] as const;
const FRESHNESS_KEYS = ["headMissing", "reportDateTimeMissing", "reportDateTimeInvalid", "identityMissing",
  "identityInvalid", "requiredStructureMissing", "requiredStructureInvalid", "stale"] as const;
const UNCONFIRMED_KEYS = ["startup", "disconnected", "scopeCapacity", "scopeRetired", "capacityExceeded", "freshnessSuspect", "unreadableReport"] as const satisfies readonly UnconfirmedReason[];
const SEVERITY_RANK: readonly DisplaySeverity[] = ["specialWarning", "danger", "warning", "advisory", "forecast", "below", "none"];
const NOTICE_FAMILIES: readonly DisplayNoticeSource["family"][] = ["VXSE43", "VXSE45", "VPWS50", "VPWW55", "VPWW57",
  "VPWW58", "VPWW59", "VPWW60", "VPWW61", "VPNO50", "VPWP50"];
// R39: the Code is authoritative; Status text or Name never raises the class.
const WEATHER_SEVERITY = severityTable([
  ["none", ["00"]],
  ["advisory", ["10", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "29"]],
  ["warning", ["02", "03", "04", "05", "06", "07", "08", "09"]],
  ["danger", ["43", "48", "49"]],
  ["specialWarning", ["32", "33", "35", "36", "37", "38", "39"]],
]);
// Q-VALUES.knownCodes (evidenceStage unchanged: not claimed as the official current set).
const TIMESERIES_SEVERITY = severityTable([
  ["none", ["00"]], ["below", ["01", "11"]], ["advisory", ["20", "21", "22"]], ["warning", ["30", "31"]],
  ["danger", ["41"]], ["specialWarning", ["50", "51"]],
]);
const NOT_CURRENT = new Set(["解除", "発表警報・注意報はなし"]);

type Counts<Key extends string> = Partial<Record<Key, number>>;
type Row = {
  activeCount: number;
  unavailable: Counts<typeof UNAVAILABLE_KEYS[number]>;
  unknownCode: Counts<typeof UNKNOWN_KEYS[number]>;
  freshness: Counts<typeof FRESHNESS_KEYS[number]>;
  areaCounts: Counts<DisplayAreaSystem>;
  updatedAt: number | null;
};
// One subject's contribution to its domain: view bytes plus summary keys (P2-A8-SUMMARY/COST).
type Tally = {
  operation: Operation;
  bytes: number;
  active: number;
  areas: Map<string, number>;
  severities: Map<string, number>;
  times: Map<string, number>;
  unavailable: Row["unavailable"];
  unknownCode: Row["unknownCode"];
  freshness: Row["freshness"];
  // U-E only: the non-terminal current's event (notice identity).
  event: Readonly<{ key: string; eventId: string; warningClass: "forecast" | "warning"; source: ReportRef }> | null;
};
type EventRef = Readonly<{ forecast: number; warning: number }>;
type EventRefs = ReadonlyMap<string, EventRef>;
type EventTransition = { operation: Operation; eventId: string; before: "forecast" | "warning" | null;
  after: "forecast" | "warning" | null; warningSource: ReportRef | null; anySource: ReportRef | null; accepted: boolean };
type Change = Readonly<{ unit: RuntimeUnitId; operation: Operation; subject: string;
  before: RuntimeDisplaySubject | null; after: RuntimeDisplaySubject | null }>;
type AnyView = RuntimeUnitView | LegacyWeather;
type Meta = Readonly<{ confirmation: RuntimeConfirmation["units"][RuntimeUnitId] }>;
// Keys JSON.stringify([unit, operation, subject]) of this step's accepted semantic A1 outcomes.
type Gates = ReadonlySet<string>;

function severityTable(table: readonly (readonly [DisplaySeverity, readonly string[]])[]): ReadonlyMap<string, DisplaySeverity> {
  return new Map(table.flatMap(([severity, codes]) => codes.map((code) => [code, severity] as const)));
}

function count<Key extends string>(target: Counts<Key>, key: Key, delta: number): void {
  const next = (target[key] ?? 0) + delta;
  if (next < 0) throw new RangeError("display change before does not match the projection");
  target[key] = next;
}

function utf8(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function dateValue(value: number): boolean {
  return Number.isInteger(value) && value >= -DATE_LIMIT && value <= DATE_LIMIT;
}

// Upstream sources are validated by A1 (validateSemanticEnvelope); Date.parse yields the same epoch.
function reportTime(source: ReportRef | null): number | null {
  if (source == null) return null;
  const value = Date.parse(source.reportDateTimeRaw);
  return dateValue(value) ? value : null;
}

function emptyTally(operation: Operation): Tally {
  return { operation, bytes: 0, active: 0, areas: new Map(), severities: new Map(), times: new Map(),
    unavailable: {}, unknownCode: {}, freshness: {}, event: null };
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function addTime(tally: Tally, source: ReportRef | null): void {
  const at = reportTime(source);
  if (at != null) bump(tally.times, `${tally.operation}|${at}`);
}

function eewTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-E" || value.current == null) return null;
  const current = value.current;
  const tally = emptyTally(value.operation);
  if (current.terminal) return tally;
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.event = { key: `${value.operation}|${current.eventId}`, eventId: current.eventId,
    warningClass: current.warningClass, source: current.source };
  for (const area of current.prediction.areas)
    if (area.code !== "") bump(tally.areas, `${value.operation}|eewArea|${area.code}`);
  addTime(tally, current.source);
  return tally;
}

// Q-ENUM.warningTypes → P2-A8-SUMMARY.areas (VPNO50 府県予報区等 is prefecture too).
const WEATHER_AREA_SYSTEM: ReadonlyMap<string, DisplayAreaSystem> = new Map([
  [WARNING_TYPES[0], "prefecture"], [WARNING_TYPES[1], "primary"], [WARNING_TYPES[2], "municipalityGroup"],
  [WARNING_TYPES[3], "municipality"], [WARNING_TYPES[4], "stormSurge"], [VPNO_TYPE, "prefecture"],
]);

// P4-RCF-AC02 (3): 記録のある区域が全部、復元して未確認で隠れている府県の数の鍵。階級の表に無い語なので highest() は読まない。
// 階級と一緒に変わった府県だけを足し引きする（更新のたびに全府県を走査しない、P2-A8-COST）。
const HIDDEN = "hidden";

function weatherTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-W") return null;
  const operation = value.operation;
  const tally = emptyTally(operation);
  const current = value.current;
  // P3-UWC-AC05 (4): 府県の行は owner の公開形（WeatherCurrentPublicArea）の件数を読み、区域の行を走査し直さない。
  // 報の subject の監視の行は current を持たず、unavailable と freshness だけを数える。
  for (const item of value.subjects) tally.bytes += utf8(item);
  if (current != null) tally.bytes += utf8(current);

  if (current != null) {
    // codes は active な行の Code ごとの区域の数（復元して未確認・解除・なし・Code 00 を除く、owner が数える）。
    // severities の参照は行でなく区域の数で足す（highest() は有無だけを見るので、公開の値は変わらない）。
    for (const [code, areas] of Object.entries(current.codes)) {
      const severity = WEATHER_SEVERITY.get(code);
      if (severity == null) {
        // 表に無い Code の区域は unknown（P2-A8-SUMMARY.unknown）。
        count(tally.unknownCode, "unknown", areas);
        continue;
      }
      const key = `${operation}|${severity}`;
      tally.severities.set(key,
        (tally.severities.get(key) ?? 0) + areas);
    }
    // 一部の区域だけが隠れた府県は数えない（P4-WRC-D-HIDDEN=A）。
    if (current.cellCount === current.restoredCellCount) bump(tally.severities, `${operation}|${HIDDEN}`);
    for (const [system, code] of current.areas) {
      bump(tally.areas, `${operation}|${system}|${code}`);
    }
    // 件数は active な府県の数（P3-UWC-D-GROUP=A）。解除・なしだけの府県と、復元して未確認の行だけの府県は
    // areas が空なので数えない。
    if (current.areas.length !== 0) {
      tally.active = 1;
      addTime(tally, current.source);
    }
  }

  // 監視の行: unavailable は理由ごとの件数と時刻（今どおり）。
  for (const record of value.unavailable) {
    count(tally.unavailable, record.reason, 1);
    addTime(tally, record.source);
  }
  // 表示する（疑義のある）freshness だけを数える（A8 SUMMARY）。
  for (const record of value.freshness) {
    if (!record.freshnessSuspect) continue;
    const reason = FRESHNESS_KEYS.find((key) => key === record.reason);
    if (reason != null) count(tally.freshness, reason, 1);
    addTime(tally, record.suspectedSource ?? record.candidateSource);
  }
  return tally;
}

function timeseriesTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-F" || value.current == null) return null;
  const subject = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(subject) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  if (subject.effective === "unavailable") {
    if (subject.unavailableReason != null) count(tally.unavailable, subject.unavailableReason, 1);
    addTime(tally, subject.source);
    return tally;
  }
  if (subject.effective !== "active") return tally;
  // P3-UFP-AC04: 件数は owner の公開形式が持つ。ここで period を走査し直さない。
  // unknownCode は Significancy の period ごとの件数（表に無い Code は unknown、P2-A8-SUMMARY.unknown）。
  for (const key of ["unknown", "missing", "empty"] as const) {
    if (subject.unknownCode[key] !== 0) count(tally.unknownCode, key, subject.unknownCode[key]);
  }
  // knownCodes は重複を除いた Code なので、severityRefs の件数は period でなく Code の数になる。
  // highest() は有無だけを見るので、公開の値は変わらない。
  for (const code of subject.knownCodes) {
    const severity = TIMESERIES_SEVERITY.get(code);
    if (severity != null) bump(tally.severities, `${operation}|${severity}`);
  }
  tally.active = 1;
  for (const area of subject.areaCodes) bump(tally.areas, `${operation}|forecastArea|${area}`);
  addTime(tally, subject.source);
  return tally;
}

// P3-C5-SNAPSHOT=A: 意味の対応だけを置く（色・点滅・意匠は C6 と P4）。released と none の区域は載せない。
const TSUNAMI_SEVERITY: Readonly<Partial<Record<TsunamiAreaClass, DisplaySeverity>>> = {
  majorWarning: "specialWarning", warning: "warning", unknown: "warning", advisory: "advisory", forecast: "forecast",
};

function tsunamiTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-T" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  if ("areas" in current) {
    // 発令中の件数は VTSE41 の subject で数え、観測は観測点の数だけを載せる。印のある予報も最終確認として数える（P3-CC-D-SHOW=A）。
    tally.active = 1;
    if (current.unavailable != null) count(tally.unavailable, "capacityExceeded", 1);
    for (const area of current.areas) {
      const severity = TSUNAMI_SEVERITY[area.areaClass];
      if (severity == null) continue;
      bump(tally.areas, `${operation}|tsunamiForecastArea|${area.code}`);
      bump(tally.severities, `${operation}|${severity}`);
    }
    // P3-C5-KIND-ENUM=B: 名前だけの区域（unkeyedAreas）は重大度にだけ数える（区域の数は code のある区域だけ）。
    for (const area of current.unkeyedAreas) {
      const severity = TSUNAMI_SEVERITY[KIND_CLASS.get(area.kindCode) ?? "unknown"];
      if (severity != null) bump(tally.severities, `${operation}|${severity}`);
    }
  } else for (const station of current.stations) bump(tally.areas, `${operation}|tsunamiStation|${station.code}`);
  addTime(tally, current.source);
  return tally;
}

// P3-C7-SNAPSHOT=A: 地震は警報区分を持たないので重大度を数えない（highestSeverity は null）。件数は event で数え、
// 同じ EventID の長周期 subject は区域だけを載せる。
const SEISMIC_AREA: Readonly<Record<SeismicIntensityItem["level"], DisplayAreaSystem>> = {
  pref: "prefecture", area: "seismicArea", city: "municipality", station: "seismicStation" };

function seismicTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-Q" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  const event = "sources" in current;
  // P3-QC-AC07 (4): 取り消した地震の一覧の印（cancelledSummary）は active に数えない。
  if (event && current.cancelledSummary == null) tally.active = 1;
  // event は印の family の数によらず記録 1 つで 1（P3-CC-AC03(5)）。
  if (current.unavailable != null) count(tally.unavailable, "capacityExceeded", 1);
  for (const item of current.intensity?.items ?? [])
    if (item.code != null) bump(tally.areas, `${operation}|${SEISMIC_AREA[item.level]}|${item.code}`);
  for (const source of event ? current.sources : [current.source]) addTime(tally, source);
  return tally;
}

// P3-C8-SNAPSHOT=A: 重大度は気象の警報区分の語彙なので写さない（highestSeverity は null）。件数は active の現況で数え、情報は数えない。
function nankaiTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-N" || value.current == null) return null;
  const current = value.current;
  const tally = emptyTally(value.operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  if ("line" in current) tally.active = 1;
  addTime(tally, current.source);
  return tally;
}

// P3-C9-SNAPSHOT=A: highestSeverity は null。件数は active の警報・噴火・降灰の記録で数え、解説は数えない。
function volcanoTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-V" || value.current == null) return null;
  const current = value.current;
  const tally = emptyTally(value.operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  if (!("family" in current)) tally.active = 1;
  // 警報は source と marineSource の新しい方（P3-C9-MARINE=A、unit の latestSource と同じ）。
  const sources = "marineSource" in current ? [current.source, current.marineSource] : [current.source];
  addTime(tally, sources.reduce((latest, item) => item != null && (latest == null
    || Date.parse(item.reportDateTimeRaw) > Date.parse(latest.reportDateTimeRaw)) ? item : latest, null));
  return tally;
}

// P3-C10-SNAPSHOT=A: 重大度は U-W と同じ WEATHER_SEVERITY で Kind/Code から引き、表に無い code は unknownCode の unknown に数える。
function landslideTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-L" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.active = 1;
  for (const group of current.kinds) {
    const severity = WEATHER_SEVERITY.get(group.code);
    for (const area of group.areas) {
      bump(tally.areas, `${operation}|municipality|${area}`);
      if (severity == null) count(tally.unknownCode, "unknown", 1);
      else bump(tally.severities, `${operation}|${severity}`);
    }
  }
  addTime(tally, current.source);
  return tally;
}

// P3-C11-SNAPSHOT=A: 重大度は河川の group の level（2 advisory・3 warning・4 danger・5 specialWarning）。level が null の group と
// kinds 空の記録は unknownCode の unknown に数える（fail-bright）。
const FLOOD_SEVERITY: ReadonlyMap<number, DisplaySeverity> = new Map([[2, "advisory"], [3, "warning"], [4, "danger"], [5, "specialWarning"]]);
function floodTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-R" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.active = 1;
  if (current.kinds.length === 0) count(tally.unknownCode, "unknown", 1);
  for (const group of current.kinds) {
    const severity = group.level == null ? null : FLOOD_SEVERITY.get(group.level);
    if (group.level == null) count(tally.unknownCode, "unknown", 1);
    else if (severity != null) bump(tally.severities, `${operation}|${severity}`);
  }
  addTime(tally, current.source);
  return tally;
}

// P3-C12-SNAPSHOT=A: 重大度は item の種別（発生・記録雨と VPOA50 の released は specialWarning、予測・短時間大雪は warning）。unknown の
// item は unknownCode の unknown、items が空の記録は unknownCode の empty に数える（旧築の表示の重さの写し、weather-warning-level.ts）。
const BRIEFING_SEVERITY: ReadonlyMap<string, DisplaySeverity> = new Map([["linearRainObserved", "specialWarning"], ["recordRain", "specialWarning"],
  ["linearRainPredicted", "warning"], ["shortSnow", "warning"]]);
function briefingTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-B" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.active = 1;
  if (current.headType === "VPOA50") bump(tally.severities, `${operation}|specialWarning`);
  else if (current.items.length === 0) count(tally.unknownCode, "empty", 1);
  else for (const item of current.items) {
    const severity = BRIEFING_SEVERITY.get(item.kind);
    if (severity == null) count(tally.unknownCode, "unknown", 1);
    else bump(tally.severities, `${operation}|${severity}`);
  }
  addTime(tally, current.source);
  return tally;
}

// P3-C13-SNAPSHOT=A: 重大度は竜巻の sighted が specialWarning、ほかの竜巻と熱中症が warning、transient は数えない（none、旧築の表示の重さの写し）。
function localBulletinsTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-M" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.active = 1;
  if ("sighted" in current) bump(tally.severities, `${operation}|${current.sighted ? "specialWarning" : "warning"}`);
  else if ("targetDate" in current) bump(tally.severities, `${operation}|warning`);
  addTime(tally, current.source);
  return tally;
}

// P3-C14-SNAPSHOT=A: 重大度は見える解析の実況の強さ「猛烈な」が danger、「非常に強い」か大きさ「超大型」が warning、ほかと確率は数えない（none、旧築のカードの重さの写し）。
function typhoonTally(value: RuntimeDisplaySubject | null): Tally | null {
  if (value == null || value.unit !== "U-Y" || value.current == null) return null;
  const current = value.current;
  const operation = value.operation;
  const tally = emptyTally(operation);
  tally.bytes = utf8(current) + value.subjects.reduce((sum, item) => sum + utf8(item), 0);
  tally.active = 1;
  if ("frames" in current) {
    const now = current.frames.find((frame) => frame.kind === "analysis");
    if (now?.intensity === "猛烈な") bump(tally.severities, `${operation}|danger`);
    else if (now?.intensity === "非常に強い" || now?.size === "超大型") bump(tally.severities, `${operation}|warning`);
  }
  addTime(tally, current.source);
  return tally;
}

type QuakeView = Extract<AnyView, { unit: "U-Q" }>; type QuakeHistory = QuakeView["daily"]["normal"]; type QuakeMemo = Readonly<{ pairs: Map<string, readonly [number, number]>; rows: Map<string, readonly [object, number]> }>; const legacyViews = new WeakMap<QuakeView, QuakeView>(), legacyDailies = new WeakSet<object>(), quakeBytes = new WeakMap<object, number>(), quakeMemos = [new Map<Operation, QuakeMemo>(), new Map<Operation, QuakeMemo>()] as const; function historyBytes(history: QuakeHistory, memos: Map<Operation, QuakeMemo>, operation: Operation): number { const before = memos.get(operation), pairs = new Map<string, readonly [number, number]>(), rows = new Map<string, readonly [object, number]>(); let size = utf8({ ...history, counted: 0, recent: 0 }) + 2 + Math.max(history.counted.length - 1, 0) + Math.max(history.recent.length - 1, 0); for (const pair of history.counted) { const old = before?.pairs.get(pair[0]), known = old != null && old[0] === pair[1] ? old[1] : utf8(pair); pairs.set(pair[0], [pair[1], known]); size += known; } for (const row of history.recent) { const old = before?.rows.get(row.eventId), known = old != null && (old[0] === row || isDeepStrictEqual(old[0], row)) ? old[1] : utf8(row); rows.set(row.eventId, [row, known]); size += known; } memos.set(operation, { pairs, rows }); return size; } function dailyBytes(daily: QuakeView["daily"]): number { let found = quakeBytes.get(daily); if (found == null) { const memos = quakeMemos[legacyDailies.has(daily) ? 1 : 0]; found = utf8({ ...daily, normal: 0, training: 0, test: 0 }) - 3 + OPERATIONS.reduce((sum, operation) => sum + historyBytes(daily[operation], memos, operation), 0); quakeBytes.set(daily, found); } return found; } function legacyQuake(view: QuakeView): QuakeView { let found = legacyViews.get(view); if (found == null) { found = { ...view, daily: { normal: { ...view.daily.normal, recent: view.daily.normal.recent.slice(0, 9) }, training: { ...view.daily.training, recent: view.daily.training.recent.slice(0, 9) }, test: { ...view.daily.test, recent: view.daily.test.recent.slice(0, 9) } } }; legacyDailies.add(found.daily); legacyViews.set(view, found); } return found; } // P4-UQR3-D-FIXED-BYTES=A・AC07 (2): U-Q の daily（最大 274 行・6,144 組）は丸ごと直列化しない。直前に数えた行と組を区分と EventID で引き、組は時刻、行は全欄が同じなら前の byte を使う（比べる走査は O(行＋組)、AC07 (3) に記録）。 worker の structuredClone・配列の作り直し・旧の経路の切り直しで参照が替わっても、変わっていない行と組は直列化し直さない。覚えは新しい経路と旧の経路（切った 9 行）の 2 つで、数えるたびに今の中身で置き換える（件数は今の行と組の数まで）。 P4-UQR3-D-LEGACY=A: 旧の /events の U-Q の view は区分ごとに新しい 9 行に切る（今と同じ最大 27 行。同じ入力の view には同じ切った view を返し、:571 の早い戻りを保つ。組は切らない。9 行以下でも切った view を作り、旧の経路の覚えを行数で替えない〔9→10 行の受信で数え直さない〕）。View bytes excluding subject elements: scalar fields, keys, brackets and element separators.
function fixedBytes(view: AnyView): number {
  const commas = (length: number) => Math.max(length - 1, 0);
  if (view.unit === "U-E")
    return utf8({ ...view, subjects: [], current: [] }) + commas(view.subjects.length) + commas(view.current.length);
  if (view.unit === "U-W")
    return utf8({ ...view, subjects: [], areas: [] }) + commas(view.subjects.length)
      + commas(view.areas.length);
  if (view.unit === "U-T")
    return utf8({ ...view, subjects: [], forecasts: [], observations: [] }) + commas(view.subjects.length)
      + commas(view.forecasts.length) + commas(view.observations.length);
  if (view.unit === "U-Q")
    return utf8({ ...view, subjects: [], earthquakes: [], longPeriods: [], daily: 0 }) - 1 + dailyBytes(view.daily) + commas(view.subjects.length)
      + commas(view.earthquakes.length) + commas(view.longPeriods.length);
  if (view.unit === "U-N")
    return utf8({ ...view, subjects: [], currents: [], information: [] }) + commas(view.subjects.length)
      + commas(view.currents.length) + commas(view.information.length);
  if (view.unit === "U-V")
    return utf8({ ...view, subjects: [], alerts: [], eruptions: [], ashfalls: [], bulletins: [] }) + commas(view.subjects.length)
      + commas(view.alerts.length) + commas(view.eruptions.length) + commas(view.ashfalls.length) + commas(view.bulletins.length);
  if (view.unit === "U-L" || view.unit === "U-R" || view.unit === "U-B")
    return utf8({ ...view, subjects: [], currents: [] }) + commas(view.subjects.length) + commas(view.currents.length);
  if (view.unit === "U-M")
    return utf8({ ...view, subjects: [], tornado: [], heat: [], transient: [] }) + commas(view.subjects.length) + commas(view.tornado.length)
      + commas(view.heat.length) + commas(view.transient.length);
  if (view.unit === "U-Y")
    return utf8({ ...view, subjects: [], analysis: [], probability: [] }) + commas(view.subjects.length) + commas(view.analysis.length)
      + commas(view.probability.length);
  return utf8({ ...view, series: [], subjects: [] }) + commas(view.series.length) + commas(view.subjects.length);
}

function wrapperBytes(full: Omit<Extract<DisplayDomainView<AnyView>, { delivery: "full" }>, "view">, viewBytes: number): number {
  return utf8({ unit: full.unit, contentRevision: full.contentRevision, items: full.items, delivery: "full", view: 0 })
    - 1 + viewBytes;
}

function applyRefs(refs: Map<string, number>, delta: ReadonlyMap<string, number>, sign: 1 | -1,
  changed: (key: string, present: boolean) => void): void {
  for (const [key, count] of delta) {
    const old = refs.get(key) ?? 0;
    const next = old + sign * count;
    if (next < 0) throw new RangeError("display change before does not match the projection");
    if (next === 0) refs.delete(key); else refs.set(key, next);
    if ((old === 0) !== (next === 0)) changed(key, next !== 0);
  }
}

function addCounts<Key extends string>(keys: readonly Key[], target: Counts<Key>, delta: Counts<Key>, sign: 1 | -1): void {
  for (const key of keys) if (delta[key] != null) count(target, key, sign * (delta[key] ?? 0));
}

// Zero counts are omitted, in the fixed key order.
function nonZero<Key extends string>(keys: readonly Key[], source: Counts<Key>): Counts<Key> {
  const result: Counts<Key> = {};
  for (const key of keys) if ((source[key] ?? 0) > 0) result[key] = source[key];
  return result;
}

function rowFromItem(item: DisplaySummaryItem | null): Row {
  return {
    activeCount: item?.activeCount ?? 0,
    unavailable: { ...item?.unavailable }, unknownCode: { ...item?.unknownCode }, freshness: { ...item?.freshness },
    areaCounts: { ...item?.areaCounts },
    updatedAt: item?.updatedAt ?? null,
  };
}

function confirmationState(slot: RuntimeConfirmation["units"][RuntimeUnitId][Operation], hidden: boolean): DisplaySummaryItem["confirmation"] {
  // P2-A1-CONFIRMATION.display: whole marker and unconfirmed scopes are both inside slot.counts.
  const unconfirmed = UNCONFIRMED_KEYS.reduce((sum, key) => sum + (slot.counts[key] ?? 0), 0);
  if (unconfirmed === 0 && hidden) return { state: "partial", confirmedAt: null };
  return { state: unconfirmed === 0 ? "confirmed" : slot.confirmedScopeCount > 0 ? "partial" : "unconfirmed",
    confirmedAt: slot.confirmedAt };
}

function buildItem(unit: RuntimeUnitId, operation: Operation, row: Row, highestSeverity: DisplaySeverity | null,
  meta: Meta, severityRefs: ReadonlyMap<string, number>): DisplaySummaryItem {
  const slot = meta.confirmation[operation];
  return {
    operation, informationType: INFORMATION_TYPE[unit], activeCount: row.activeCount, highestSeverity,
    areaCounts: Object.fromEntries(AREA_SYSTEMS[unit].map((system) => [system, row.areaCounts[system] ?? 0])),
    updatedAt: row.updatedAt,
    unavailable: nonZero(UNAVAILABLE_KEYS, row.unavailable),
    unconfirmed: nonZero(UNCONFIRMED_KEYS, slot.counts),
    unknownCode: nonZero(UNKNOWN_KEYS, row.unknownCode),
    freshness: nonZero(FRESHNESS_KEYS, row.freshness),
    confirmation: confirmationState(slot, severityRefs.has(`${operation}|${HIDDEN}`)),
  };
}

function highest(refs: ReadonlyMap<string, number>, operation: Operation): DisplaySeverity | null {
  return SEVERITY_RANK.find((severity) => refs.has(`${operation}|${severity}`)) ?? null;
}

function latest(refs: ReadonlyMap<string, number>, operation: Operation): number | null {
  // ponytail: scans this domain's time index (<= its subject count), never subject bodies.
  let result: number | null = null;
  const prefix = `${operation}|`;
  for (const key of refs.keys()) if (key.startsWith(prefix)) {
    const at = Number(key.slice(prefix.length));
    if (result == null || at > result) result = at;
  }
  return result;
}

type DomainStep<View extends AnyView> = Readonly<{
  projection: DisplayDomainProjection<View>;
  eventRefs: EventRefs;
  transitions: readonly EventTransition[];
  tallies: readonly Readonly<{ change: Change; before: Tally | null; after: Tally | null }>[];
}>;

function eventClass(value: EventRef | undefined): "forecast" | "warning" | null {
  return value == null ? null : value.warning > 0 ? "warning" : value.forecast > 0 ? "forecast" : null;
}

function projectDomain<View extends AnyView>(unit: RuntimeUnitId, previous: DisplayDomainProjection<View> | null,
  view: View, changes: readonly Change[], meta: Meta, previousEvents: EventRefs, gates: Gates,
  tallyOf: (value: RuntimeDisplaySubject | null) => Tally | null): DomainStep<View> {
  const beforeView = previous?.full.view ?? null;
  if (previous != null && changes.length === 0 && view === beforeView) {
    // Metadata only (confirmation): nine slot reads, no subject or element walk.
    const items = previous.full.items.map((item, index) => buildItem(unit, OPERATIONS[index],
      rowFromItem(item), item.highestSeverity, meta, previous.severityRefs));
    const reuse = JSON.stringify(items) === JSON.stringify(previous.full.items);
    if (reuse) return { projection: previous, eventRefs: previousEvents, transitions: [], tallies: [] };
    const full = { ...previous.full, items: [items[0], items[1], items[2]] as const };
    const viewBytes = previous.utf8Bytes - wrapperBytes(previous.full, 0);
    return { projection: { ...previous, full, utf8Bytes: wrapperBytes(full, viewBytes) },
      eventRefs: previousEvents, transitions: [], tallies: [] };
  }
  const rows = OPERATIONS.map((_, index) => rowFromItem(previous?.full.items[index] ?? null));
  // ponytail: copy-on-write indexes are O(index size) per changed domain; mutate in place if that shows up.
  const areaRefs = new Map(previous?.areaRefs), severityRefs = new Map(previous?.severityRefs);
  const timeRefs = new Map(previous?.timeRefs);
  const eventRefs = new Map(previousEvents);
  const timeOps = new Set<Operation>();
  const transitions = new Map<string, EventTransition>();
  let elementBytes = previous == null ? 0 : previous.utf8Bytes - wrapperBytes(previous.full, 0) - fixedBytes(previous.full.view);
  const rowOf = (operation: Operation) => rows[OPERATIONS.indexOf(operation)];
  const apply = (tally: Tally, sign: 1 | -1, change: Change) => {
    const row = rowOf(tally.operation);
    elementBytes += sign * tally.bytes;
    row.activeCount += sign * tally.active;
    addCounts(UNAVAILABLE_KEYS, row.unavailable, tally.unavailable, sign);
    addCounts(UNKNOWN_KEYS, row.unknownCode, tally.unknownCode, sign);
    addCounts(FRESHNESS_KEYS, row.freshness, tally.freshness, sign);
    applyRefs(areaRefs, tally.areas, sign, (key, present) => {
      const system = AREA_SYSTEMS[unit].find((name) => name === key.split("|")[1]);
      if (system != null) count(row.areaCounts, system, present ? 1 : -1);
    });
    applyRefs(severityRefs, tally.severities, sign, () => {});
    applyRefs(timeRefs, tally.times, sign, () => timeOps.add(tally.operation));
    if (tally.event == null) return;
    const { key, eventId, warningClass, source } = tally.event;
    const old = eventRefs.get(key);
    let transition = transitions.get(key);
    if (transition == null) {
      transition = { operation: tally.operation, eventId, before: eventClass(old), after: null,
        warningSource: null, anySource: null, accepted: false };
      transitions.set(key, transition);
    }
    if (gates.has(JSON.stringify([unit, change.operation, change.subject]))) transition.accepted = true;
    if (sign === 1) {
      transition.anySource ??= source;
      if (warningClass === "warning") transition.warningSource ??= source;
    }
    const next = { forecast: (old?.forecast ?? 0) + (warningClass === "forecast" ? sign : 0),
      warning: (old?.warning ?? 0) + (warningClass === "warning" ? sign : 0) };
    if (next.forecast < 0 || next.warning < 0) throw new RangeError("display change before does not match the projection");
    if (next.forecast === 0 && next.warning === 0) eventRefs.delete(key); else eventRefs.set(key, next);
    const before = eventClass(old), after = eventClass(eventRefs.get(key));
    if (before !== after) {
      // U-E class counts are per event (family-deduplicated), not per current.
      if (before != null) applyRefs(severityRefs, new Map([[`${tally.operation}|${before}`, 1]]), -1, () => {});
      if (after != null) applyRefs(severityRefs, new Map([[`${tally.operation}|${after}`, 1]]), 1, () => {});
    }
  };
  const tallies: { change: Change; before: Tally | null; after: Tally | null }[] = [];
  for (const change of changes) {
    const before = previous == null ? null : tallyOf(change.before);
    const after = tallyOf(change.after);
    if (before != null) apply(before, -1, change);
    if (after != null) apply(after, 1, change);
    tallies.push({ change, before, after });
  }
  for (const transition of transitions.values())
    transition.after = eventClass(eventRefs.get(`${transition.operation}|${transition.eventId}`));
  for (const operation of timeOps) rowOf(operation).updatedAt = latest(timeRefs, operation);
  const items = OPERATIONS.map((operation, index) => {
    // P3-WS-AC03: U-F は未知・空・欠落の危険度があり既知の最大が below 以下なら区分不明（null）。無いと未知が「なし」「基準未満」に隠れる。
    const row = rows[index], top = highest(severityRefs, operation), unclear = unit === "U-F" && (top == null || top === "below" || top === "none") && UNKNOWN_KEYS.some((key) => (row.unknownCode[key] ?? 0) > 0);
    if (!COUNTS_BY_WARNING_CLASS[unit]) return buildItem(unit, operation, row, unclear ? null : top, meta, severityRefs);
    const events = (severityRefs.get(`${operation}|forecast`) ?? 0) + (severityRefs.get(`${operation}|warning`) ?? 0);
    return buildItem(unit, operation, { ...row, activeCount: events }, top, meta, severityRefs);
  });
  const full = { unit, contentRevision: view.contentRevision, items: [items[0], items[1], items[2]] as const,
    delivery: "full" as const, view };
  const utf8Bytes = wrapperBytes(full, fixedBytes(view) + elementBytes);
  // The first projection may measure the whole view once (P2-A8-COST); a mismatch means the startup delta was incomplete.
  if (previous == null && utf8(full) !== utf8Bytes) throw new RangeError(`${unit} startup display changes do not cover its view`);
  return {
    projection: { full, utf8Bytes, areaRefs, severityRefs, timeRefs },
    eventRefs, transitions: [...transitions.values()], tallies,
  };
}

function wellFormedPrefix(value: string, limit = OFFICE_BYTES): Readonly<{ text: string; truncated: boolean }> {
  let text = "", size = 0;
  for (const char of value) {
    const point = char.codePointAt(0)!;
    const scalar = point >= 0xd800 && point <= 0xdfff ? "\ufffd" : char;
    const width = Buffer.byteLength(scalar);
    if (size + width > limit) return { text, truncated: true };
    text += scalar;
    size += width;
  }
  return { text, truncated: false };
}

function noticeSource(unit: RuntimeUnitId, source: ReportRef | null, office: string | null): DisplayNoticeSource | null {
  const family = NOTICE_FAMILIES.find((name) => name === source?.family);
  if (source == null || family == null) return null;
  const bounded = office == null ? null : wellFormedPrefix(office);
  return {
    id: sha256([unit, source.operation, source.family, source.subject, source.inputId]),
    family,
    office: bounded?.text ?? null,
    officeTruncated: bounded?.truncated ?? false,
    reportTime: reportTime(source),
  };
}

function notice(targetId: string, unit: RuntimeUnitId, operation: Operation, kind: VisibleNotice["kind"],
  source: DisplayNoticeSource | null, expiresAt: number): VisibleNotice {
  const text = kind === "unavailable" ? UNAVAILABLE_TEXT[unit] : NOTICE_TEXT[kind];
  if (text == null) throw new Error(`${unit} has no unavailable notice`);
  return {
    id: sha256([targetId, kind, source?.id ?? null]), targetId, unit, kind, operation,
    text,
    source, expiresAt,
  };
}

function byExpiry(left: VisibleNotice, right: VisibleNotice): number {
  return right.expiresAt - left.expiresAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function priority(item: VisibleNotice): number {
  return item.operation !== "normal" ? 2 : item.unit === "U-E" ? 0 : 1;
}

function selectNotices(values: readonly VisibleNotice[]): Readonly<{ notices: readonly VisibleNotice[]; excluded: number }> {
  // 件数だけで選ぶ。64 件の最大でも 128,065 byte ≤ 131,072 で byte の上限には届かない（P2-A8-NOTICE.bound）。
  if (values.length <= NOTICE_ITEMS) return { notices: [...values].sort(byExpiry), excluded: 0 };
  const kept = [...values].sort((left, right) => priority(left) - priority(right) || byExpiry(left, right)).slice(0, NOTICE_ITEMS);
  return { notices: kept.sort(byExpiry), excluded: values.length - kept.length };
}

type WeatherRecordState = Readonly<{ active: boolean; unavailable: string | null }>;

function weatherState(value: RuntimeDisplaySubject | null, tally: Tally | null): WeatherRecordState {
  if (value == null) return { active: false, unavailable: null };
  if (value.unit === "U-W")
    return { active: value.current == null ? value.currentActive : (tally?.active ?? 0) > 0, // Q-UWC-NOTICE: 監視の行は報の subject の active
      unavailable: value.unavailable.length === 0 ? null : JSON.stringify(value.unavailable.map((item) => item.reason).sort()) };
  if (value.unit === "U-F" && value.current != null)
    return { active: (tally?.active ?? 0) > 0,
      unavailable: value.current.effective === "unavailable" ? value.current.unavailableReason ?? "unavailable" : null };
  return { active: false, unavailable: null };
}

function weatherSource(value: RuntimeDisplaySubject): ReportRef | null {
  if (value.unit === "U-W") return value.unavailable.find((item) => item.source != null)?.source ?? null;
  return value.unit === "U-F" ? value.current?.source ?? null : null;
}

function stringLimited(input: SnapshotProjectionInput): boolean {
  const over = (value: string) => Buffer.byteLength(value) > STRING_BYTES;
  return over(input.streamId) || over(input.generatedAt);
}

// RES-05 (2026-09-24 ruling, ledger 50): a failed save reason is shortened, never a reason to freeze the screen.
function boundedPersistence(persistence: SnapshotProjectionInput["persistence"]): SnapshotProjectionInput["persistence"] {
  let result = persistence;
  for (const [unit, item] of Object.entries(persistence) as [RuntimeUnitId, PersistenceStatus][]) {
    if (item.kind !== "failed" || Buffer.byteLength(item.reason) <= STRING_BYTES) continue;
    const reason = wellFormedPrefix(item.reason, STRING_BYTES - TRUNCATED_MARKER.length).text + TRUNCATED_MARKER;
    result = { ...result, [unit]: { ...item, reason } };
  }
  return result;
}

function channel(state: NotificationChannelState, probeComplete: boolean, failing: boolean): DisplayChannelView {
  if (!probeComplete) return "checking";
  return state.kind === "unavailable" || state.kind === "isolated" ? state.kind : failing ? "failing" : "available"; // P3-NFR-AC03 (3): checking ＞ unavailable ＞ isolated ＞ failing ＞ available
}

// Everything except sequence/generatedAt and the full view bodies (identified by contentRevision).
function comparable(snapshot: DisplaySnapshot): string {
  const domain = (value: DisplayDomainView<AnyView>) => value.delivery === "full"
    ? [value.contentRevision, "full", value.items] : value;
  return JSON.stringify([snapshot.streamId, snapshot.semanticRevision, snapshot.connection, snapshot.worker,
    snapshot.persistence, snapshot.recovery.restoration, snapshot.recovery.eewUnverified, snapshot.recovery.progress, snapshot.channels, domain(snapshot.current.eew), // digest は参照で比べる（P3-REC-AC16）。札と進み具合は定数の上界なので直列化してよい（P3-REC-AC14 (6)・AC11）
    domain(snapshot.current.weatherCurrent), domain(snapshot.current.weatherTimeseries), domain(snapshot.current.tsunami),
    domain(snapshot.current.earthquake), domain(snapshot.current.nankai),
    domain(snapshot.current.volcano), domain(snapshot.current.landslide), domain(snapshot.current.flood),
    domain(snapshot.current.briefing), domain(snapshot.current.localBulletins), domain(snapshot.current.typhoon), snapshot.notices]);
}

function summary<View>(projection: DisplayDomainProjection<View>): DisplayDomainView<View> {
  const { unit, contentRevision, items } = projection.full;
  return { unit, contentRevision, items, delivery: "summary", reason: "snapshotBudget",
    originalBytes: projection.utf8Bytes, budgetBytes: DOMAIN_BUDGET };
}

// P4-RF-AC06: 画面の値の計算の失敗を受ける口（画面の経路ごとに 1 つ）。at は止めた分野か、分野に分けられない部分の名前。渡さない呼び手では、失敗はそのまま外へ出る。
type ViewFailed = (at: RuntimeUnitId | "urgent" | "removals" | "losses" | "notices" | "summaries", error: unknown) => void;
function attempt<T>(failed: ViewFailed | undefined, at: Parameters<ViewFailed>[0], run: () => T, fallback: () => T): T {
  if (failed == null) return run();
  try { return run(); } catch (error) { failed(at, error); return fallback(); }
}
type Items = DisplayDomainView<AnyView>["items"];
// P4-RF-AC06 (1): 表示を止めた分野の見出し。中身の数は最後に送った物のまま、3 つの運用の区分とも未確認にする。
function stoppedItems(items: Items): Items {
  const stop = (item: DisplaySummaryItem): DisplaySummaryItem => ({ ...item, confirmation: { state: "unconfirmed", confirmedAt: null },
    unconfirmed: nonZero(UNCONFIRMED_KEYS, { ...item.unconfirmed, freshnessSuspect: (item.unconfirmed.freshnessSuspect ?? 0) + 1 }) });
  return [stop(items[0]), stop(items[1]), stop(items[2])];
}
// 同 (2): まだ 1 度も送っていない分野の 0 件の見出し。
function emptyItems(unit: RuntimeUnitId): Items {
  const slot = { whole: null, counts: {}, confirmedScopeCount: 0, scopeBytes: 0, scopes: [], confirmedAt: null };
  const empty = (operation: Operation) => buildItem(unit, operation, rowFromItem(null), null, { confirmation: { normal: slot, training: slot, test: slot } }, new Map());
  return [empty("normal"), empty("training"), empty("test")];
}
// P4-NTM-AC03 (4): 古い画面（/）へ送る値に全国の報の時刻を載せない。同じ view には同じ object を返す（毎回作ると、変わらない公開でも projectDomain が索引を写し直す）。
type LegacyWeather = Omit<Extract<RuntimeUnitView, { unit: "U-W" }>, "nationalReportMs">;
const legacyWeathers = new WeakMap<LegacyWeather, LegacyWeather>();
function legacyWeather(view: SnapshotProjectionInput["weatherCurrent"]): LegacyWeather {
  let found = legacyWeathers.get(view);
  if (found == null) { const { nationalReportMs: _, ...rest } = view; legacyWeathers.set(view, found = rest); }
  return found;
}
type CurrentViews = Pick<SnapshotProjectionInput, keyof DisplaySnapshot["current"]>;
type SnapshotFaults = Readonly<{ failed: ViewFailed; empty: () => CurrentViews }>; // empty: 12 分野の空の view（まだ送っていない分野を止める時だけ読む）
// stopped: 表示を止めた分野と、止めた時に送っていた形（要約で止まった分野は要約のまま、P4-RF-AC06 (4)）。1 つも無ければ欄が無い。
type StoppableState = SnapshotProjectionState & Readonly<{ stopped?: ReadonlyMap<RuntimeUnitId, DisplayDomainView<AnyView>["delivery"]> }>;
type StoppableResult = SnapshotProjectionResult & Readonly<{ state: StoppableState }>;
// 止めた分野の、次の公開から送る物。最後に送った中身から作る（previous.domains は、公開を断った回の、送っていない中身も持つ）。
function stoppedDomain<View extends AnyView>(unit: RuntimeUnitId, last: DisplayDomainProjection<View> | null, sent: DisplayDomainView<View> | undefined,
  empty: () => View): DisplayDomainProjection<View> {
  const kept = (view: View, contentRevision: string, items: Items) => ({ unit, contentRevision, items: stoppedItems(items), delivery: "full" as const, view });
  const refs = { areaRefs: new Map<string, number>(), severityRefs: new Map<string, number>(), timeRefs: new Map<string, number>() };
  // 要約で送っていた分野の全文はもう送らないので、要約に載せる全文の byte（originalBytes）は送った値のまま。
  if (last != null && sent?.delivery === "summary") return { full: kept(last.full.view, sent.contentRevision, sent.items), utf8Bytes: sent.originalBytes, ...refs };
  const view = sent?.delivery === "full" ? sent.view : empty();
  const full = kept(view, sent?.contentRevision ?? view.contentRevision, sent?.items ?? emptyItems(unit));
  return { full, utf8Bytes: utf8(full), ...refs };
}

// previous == null relies on A1's startup step listing every public subject as an addition (P2-A1-DISPLAY-CHANGES).
function projectSnapshot(input: SnapshotProjectionInput, previous: StoppableState | null, faults?: SnapshotFaults): StoppableResult {
  if (previous != null && previous.streamId !== input.streamId)
    throw new RangeError("a new display stream starts from previous = null");
  const changes = new Map<string, Change>();
  for (const change of input.displayChanges) {
    // Same (unit, operation, subject) twice in one step: first before, last after.
    const key = JSON.stringify([change.unit, change.operation, change.subject]);
    const found = changes.get(key);
    changes.set(key, { ...change, before: found == null ? change.before : found.before });
  }
  const gates = new Set<string>();
  const invalidated = new Set<string>();
  for (const item of input.outcomes) if (item.outcome.kind === "accepted") for (const subject of item.outcome.subjects) {
    if (item.outcome.change === "semantic") gates.add(JSON.stringify([item.unit, subject.operation, subject.subject]));
    // A4 cancel/terminal retires the whole event across families, even when this family had no current
    // (then there is no display change at all), so the target comes straight from the outcome's EventID.
    const eventId = subject.facts.eventId;
    if (item.unit === "U-E" && (subject.transition === "cancelled" || subject.transition === "released")
      && typeof eventId === "string") invalidated.add(sha256(["U-E", subject.operation, eventId]));
  }
  const byUnit = (unit: RuntimeUnitId) => [...changes.values()].filter((change) => change.unit === unit);
  const meta = (unit: RuntimeUnitId): Meta => ({ confirmation: input.confirmation.units[unit] });
  const noEvents: EventRefs = new Map();
  // P4-RF-AC06: 1 つの分野の計算の失敗は、その分野だけを最後に送った中身で止める。止めた分野は起動し直すまで計算し直さない。
  const stopped = new Map(previous?.stopped), sent = previous?.snapshot?.current;
  const domain = <View extends AnyView>(unit: RuntimeUnitId, last: DisplayDomainProjection<View> | undefined, shown: DisplayDomainView<View> | undefined,
    empty: (views: CurrentViews) => View, run: (last: DisplayDomainProjection<View> | null) => DomainStep<View>): DomainStep<View> => {
    const still = (projection: DisplayDomainProjection<View>): DomainStep<View> => ({ projection, eventRefs: noEvents, transitions: [], tallies: [] });
    if (last != null && stopped.has(unit)) return still(last);
    return attempt(faults?.failed, unit, () => run(last ?? null), () => {
      stopped.set(unit, shown?.delivery ?? "full");
      return still(stoppedDomain(unit, last ?? null, shown, () => empty(faults!.empty())));
    });
  };
  const eew = domain("U-E", previous?.domains.eew, sent?.eew, (views) => views.eew, (last) =>
    projectDomain("U-E", last, input.eew, byUnit("U-E"), meta("U-E"), previous?.domains.eew.eventRefs ?? noEvents, gates, eewTally));
  const weatherCurrent = domain("U-W", previous?.domains.weatherCurrent, sent?.weatherCurrent, (views) => legacyWeather(views.weatherCurrent), (last) =>
    projectDomain("U-W", last, legacyWeather(input.weatherCurrent), byUnit("U-W"), meta("U-W"), noEvents, gates, weatherTally));
  const weatherTimeseries = domain("U-F", previous?.domains.weatherTimeseries, sent?.weatherTimeseries, (views) => views.weatherTimeseries, (last) =>
    projectDomain("U-F", last, input.weatherTimeseries, byUnit("U-F"), meta("U-F"), noEvents, gates, timeseriesTally));
  const tsunami = domain("U-T", previous?.domains.tsunami, sent?.tsunami, (views) => views.tsunami, (last) =>
    projectDomain("U-T", last, input.tsunami, byUnit("U-T"), meta("U-T"), noEvents, gates, tsunamiTally));
  const earthquake = domain("U-Q", previous?.domains.earthquake, sent?.earthquake, (views) => views.earthquake, (last) =>
    projectDomain("U-Q", last, legacyQuake(input.earthquake), byUnit("U-Q"), meta("U-Q"), noEvents, gates, seismicTally));
  const nankai = domain("U-N", previous?.domains.nankai, sent?.nankai, (views) => views.nankai, (last) =>
    projectDomain("U-N", last, input.nankai, byUnit("U-N"), meta("U-N"), noEvents, gates, nankaiTally));
  const volcano = domain("U-V", previous?.domains.volcano, sent?.volcano, (views) => views.volcano, (last) =>
    projectDomain("U-V", last, input.volcano, byUnit("U-V"), meta("U-V"), noEvents, gates, volcanoTally));
  const landslide = domain("U-L", previous?.domains.landslide, sent?.landslide, (views) => views.landslide, (last) =>
    projectDomain("U-L", last, input.landslide, byUnit("U-L"), meta("U-L"), noEvents, gates, landslideTally));
  const flood = domain("U-R", previous?.domains.flood, sent?.flood, (views) => views.flood, (last) =>
    projectDomain("U-R", last, input.flood, byUnit("U-R"), meta("U-R"), noEvents, gates, floodTally));
  const briefing = domain("U-B", previous?.domains.briefing, sent?.briefing, (views) => views.briefing, (last) =>
    projectDomain("U-B", last, input.briefing, byUnit("U-B"), meta("U-B"), noEvents, gates, briefingTally));
  const localBulletins = domain("U-M", previous?.domains.localBulletins, sent?.localBulletins, (views) => views.localBulletins, (last) =>
    projectDomain("U-M", last, input.localBulletins, byUnit("U-M"), meta("U-M"), noEvents, gates, localBulletinsTally));
  const typhoon = domain("U-Y", previous?.domains.typhoon, sent?.typhoon, (views) => views.typhoon, (last) =>
    projectDomain("U-Y", last, input.typhoon, byUnit("U-Y"), meta("U-Y"), noEvents, gates, typhoonTally));

  // P2-A8-NOTICE: semantic invalidation, then TTL, then generation, then capacity.
  const clockValid = dateValue(input.nowMs);
  // P4-RF-AC06 (5): お知らせを作る計算の失敗は、この公開のお知らせを 0 件にする。
  const { selected, expiryInvalid } = attempt(faults?.failed, "notices", () => {
    let expiryInvalid = false;
    const created: VisibleNotice[] = [];
    const replaced = new Map<string, DisplayNoticeSource | null>();
    const create = (unit: RuntimeUnitId, operation: Operation, key: string, kind: VisibleNotice["kind"],
      source: DisplayNoticeSource | null) => {
      if (!clockValid) return;
      const expiresAt = input.nowMs + TTL[unit];
      if (!dateValue(expiresAt)) { expiryInvalid = true; return; }
      created.push(notice(sha256([unit, operation, key]), unit, operation, kind, source, expiresAt));
    };
    for (const transition of eew.transitions) {
      const targetId = sha256(["U-E", transition.operation, transition.eventId]);
      // Invalidation wins over generation in the same step.
      if (transition.after == null) invalidated.add(targetId);
      if (invalidated.has(targetId)) continue;
      if (previous == null || !transition.accepted) continue;
      if (transition.before == null)
        create("U-E", transition.operation, transition.eventId, "eewNew",
          noticeSource("U-E", transition.warningSource ?? transition.anySource, null));
      else if (transition.before === "forecast" && transition.after === "warning")
        create("U-E", transition.operation, transition.eventId, "eewWarning",
          noticeSource("U-E", transition.warningSource, null));
    }
    for (const [unit, step] of [["U-W", weatherCurrent], ["U-F", weatherTimeseries]] as const)
      for (const { change, before, after } of step.tallies) {
        const targetId = sha256([unit, change.operation, change.subject]);
        const old = weatherState(change.before, before), next = weatherState(change.after, after);
        if (change.after == null || next.unavailable == null) {
          if (old.unavailable != null || change.after == null) invalidated.add(targetId);
          continue;
        }
        const target = change.after;
        const source = () => noticeSource(unit, weatherSource(target), target.office);
        if (old.unavailable == null) {
          if (previous != null && old.active && gates.has(JSON.stringify([unit, change.operation, change.subject])))
            create(unit, change.operation, change.subject, "unavailable", source());
        } else if (old.unavailable !== next.unavailable) replaced.set(targetId, source());
      }
    // A reason-only change replaces the notice but keeps its original expiresAt.
    let notices = (previous?.notices ?? []).filter((item) => !invalidated.has(item.targetId)).map((item) =>
      replaced.has(item.targetId)
        ? notice(item.targetId, item.unit, item.operation, item.kind, replaced.get(item.targetId) ?? null, item.expiresAt)
        : item);
    if (clockValid) notices = notices.filter((item) => input.nowMs < item.expiresAt);
    const fresh = new Set(created.map((item) => item.targetId));
    notices = [...notices.filter((item) => !fresh.has(item.targetId)), ...created];
    return { selected: selectNotices(notices), expiryInvalid };
  }, () => ({ selected: selectNotices([]), expiryInvalid: false }));
  const diagnostics: DiagnosticDetails[] = selected.excluded === 0 ? [] : [{ level: "WARN", component: "view-projector",
    reason: "snapshotNoticeCapacityExceeded", count: selected.excluded }];
  const state = (snapshot: DisplaySnapshot | null): StoppableState => ({
    streamId: input.streamId, snapshot, notices: selected.notices, ...stopped.size === 0 ? {} : { stopped },
    domains: { eew: { ...eew.projection, eventRefs: eew.eventRefs },
      weatherCurrent: weatherCurrent.projection, weatherTimeseries: weatherTimeseries.projection, tsunami: tsunami.projection,
      earthquake: earthquake.projection, nankai: nankai.projection, volcano: volcano.projection,
      landslide: landslide.projection, flood: flood.projection, briefing: briefing.projection,
      localBulletins: localBulletins.projection, typhoon: typhoon.projection },
  });
  const published = previous?.snapshot ?? null;
  if (!clockValid || expiryInvalid)
    return { kind: "rejected", state: state(published), reason: "snapshotClockInvalid", diagnostics };
  if (stringLimited(input)) return { kind: "rejected", state: state(published), reason: "snapshotStringLimitExceeded",
    diagnostics: [...diagnostics, { level: "WARN", component: "view-projector", reason: "snapshotStringLimitExceeded" }] };

  const domains = [eew.projection, weatherCurrent.projection, weatherTimeseries.projection, tsunami.projection,
    earthquake.projection, nankai.projection, volcano.projection, landslide.projection, flood.projection,
    briefing.projection, localBulletins.projection, typhoon.projection] as const;
  const shell: DisplaySnapshot = {
    schemaVersion: 1, streamId: input.streamId, sequence: (published?.sequence ?? 0) + 1,
    generatedAt: input.generatedAt,
    semanticRevision: JSON.stringify(domains.map((item) => item.full.contentRevision)),
    connection: input.connection, worker: input.worker, persistence: boundedPersistence(input.persistence), recovery: input.recovery,
    channels: { desktop: channel(input.notificationChannels.desktop, input.channelProbeComplete, input.channelFailing.desktop),
      sound: channel(input.notificationChannels.sound, input.channelProbeComplete, input.channelFailing.sound) },
    current: { eew: eew.projection.full, weatherCurrent: weatherCurrent.projection.full,
      weatherTimeseries: weatherTimeseries.projection.full, tsunami: tsunami.projection.full, earthquake: earthquake.projection.full,
      nankai: nankai.projection.full, volcano: volcano.projection.full, landslide: landslide.projection.full,
      flood: flood.projection.full, briefing: briefing.projection.full,
      localBulletins: localBulletins.projection.full, typhoon: typhoon.projection.full },
    notices: selected.notices,
  };
  const shellBytes = utf8({ ...shell, recovery: { ...shell.recovery, digest: null }, current: { eew: 0, weatherCurrent: 0, weatherTimeseries: 0, tsunami: 0, earthquake: 0, nankai: 0,
    volcano: 0, landslide: 0, flood: 0, briefing: 0, localBulletins: 0, typhoon: 0 } }) - 12 + (shell.recovery.digest == null ? 0 : input.recoveryDigestBytes - 4); // P3-REC-AC16: "null" の 4 byte を数えた digest の byte に替える
  const commonBytes = shellBytes - utf8(selected.notices);
  if (commonBytes > COMMON_BUDGET) return { kind: "rejected", state: state(published), reason: "snapshotCommonBudgetExceeded",
    diagnostics: [...diagnostics, { level: "WARN", component: "view-projector", reason: "snapshotCommonBudgetExceeded", count: commonBytes }] };
  // RES-06: only when the complete total exceeds 1 MiB do over-budget domains become summaries.
  // P4-RF-AC06 (5): この計算の失敗は、越えた時と同じ形で送る（全文で送ると上限を越えうる）。
  // 要約のまま止まった分野は、もう送らない全文でなく、送る要約の byte で足す（同 (4)。全文で足すと、止まっていない分野まで要約になる）。
  const sentBytes = (item: DisplayDomainProjection<AnyView>) => stopped.get(item.full.unit) === "summary" ? utf8(summary(item)) : item.utf8Bytes;
  const overflow = attempt(faults?.failed, "summaries", () => shellBytes + domains.reduce((sum, item) => sum + sentBytes(item), 0) > SNAPSHOT_BYTES, () => true);
  const deliver = <View>(projection: DisplayDomainProjection<View>): DisplayDomainView<View> =>
    stopped.get(projection.full.unit) === "summary" || overflow && projection.utf8Bytes > DOMAIN_BUDGET ? summary(projection) : projection.full;
  const snapshot: DisplaySnapshot = { ...shell, current: { eew: deliver(eew.projection),
    weatherCurrent: deliver(weatherCurrent.projection), weatherTimeseries: deliver(weatherTimeseries.projection),
    tsunami: deliver(tsunami.projection), earthquake: deliver(earthquake.projection), nankai: deliver(nankai.projection),
    volcano: deliver(volcano.projection), landslide: deliver(landslide.projection),
    flood: deliver(flood.projection), briefing: deliver(briefing.projection),
    localBulletins: deliver(localBulletins.projection), typhoon: deliver(typhoon.projection) } };
  const domainBytes = (value: DisplayDomainView<AnyView>, projection: DisplayDomainProjection<AnyView>) =>
    value.delivery === "full" ? projection.utf8Bytes : utf8(value);
  const utf8Bytes = shellBytes + domainBytes(snapshot.current.eew, eew.projection)
    + domainBytes(snapshot.current.weatherCurrent, weatherCurrent.projection)
    + domainBytes(snapshot.current.weatherTimeseries, weatherTimeseries.projection)
    + domainBytes(snapshot.current.tsunami, tsunami.projection)
    + domainBytes(snapshot.current.earthquake, earthquake.projection)
    + domainBytes(snapshot.current.nankai, nankai.projection)
    + domainBytes(snapshot.current.volcano, volcano.projection)
    + domainBytes(snapshot.current.landslide, landslide.projection)
    + domainBytes(snapshot.current.flood, flood.projection)
    + domainBytes(snapshot.current.briefing, briefing.projection)
    + domainBytes(snapshot.current.localBulletins, localBulletins.projection)
    + domainBytes(snapshot.current.typhoon, typhoon.projection);
  if (published != null && published.recovery.digest === snapshot.recovery.digest && comparable(published) === comparable(snapshot))
    return { kind: "unchanged", state: state(published), diagnostics };
  return { kind: "projected", state: state(snapshot), snapshot, utf8Bytes, diagnostics };
}

export { attempt, dateValue, emptyItems, projectSnapshot, stoppedItems };
export type { SnapshotFaults, StoppableState, ViewFailed };

// P3-REC-AC13 (3): UnconfirmedReason に語を足して UNCONFIRMED_KEYS に足し忘れると、ここで型が落ちる（落とすと集計と確認の状態から漏れる）。
const unconfirmedKeysComplete: [Exclude<UnconfirmedReason, (typeof UNCONFIRMED_KEYS)[number]>] extends [never] ? true : never = true;
export { SNAPSHOT_BYTES };
export { briefingTally, eewTally, floodTally, landslideTally, localBulletinsTally, nankaiTally, projectDomain, seismicTally, timeseriesTally, tsunamiTally, typhoonTally, volcanoTally, weatherTally }; // P4-DV-AC11: 新しい経路が自分の差分から包みの items を数える（数え方を写さない、P4-DV-AC10）
