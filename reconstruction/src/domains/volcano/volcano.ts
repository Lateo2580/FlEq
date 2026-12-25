import type { DecodedMaterial, MaterialValue, Operation, XmlElement } from "../../../contracts/p1-parser-boundary.types";
import type { DiagnosticDetails, RejectionReason, ReportRef, UnreadableMark } from "../../../contracts/p2-shared-runtime.types";
import type {
  VolcanoAreaGroup, VolcanoAshfallGroup, VolcanoKind, VolcanoReportFamily, VolcanoUnreadableSite,
} from "../../../contracts/p3-volcano-unit.types";
import { attribute, blank, children, first, leafValues, localName, scalar, text } from "../../decode-material/xml-read";
import { validateSemanticEnvelope } from "../../runtime/shared-runtime"; import { controlDateTimeOf } from "../../contracts-revision/version";
import { unreadableNotes } from "../../units/unreadable";

// P3-UNIT-V-001 の adapter: VFVO50〜56・VFVO60・VFSV50〜61・VZVO40 の本文を Q-ENUM の順で確かめ、候補を項目ごとに組み立てる。

// Q-ENUM.revisionOrder の InfoType の優先（取消 > 訂正 > 発表）。
const INFO_RANK: ReadonlyMap<string, number> = new Map([["発表", 1], ["訂正", 2], ["取消", 3]]);
const MARINE = ["VFSV50", "VFSV51", "VFSV52", "VFSV53", "VFSV54", "VFSV55", "VFSV56", "VFSV57", "VFSV58", "VFSV59", "VFSV60",
  "VFSV61"] as const;
const FAMILIES: readonly VolcanoReportFamily[] = ["VFVO50", "VFVO51", ...MARINE, "VFVO52", "VFVO53", "VFVO54", "VFVO55", "VFVO56",
  "VFVO60", "VZVO40"];
const isMarine = (family: string): boolean => family.startsWith("VFSV");

// I-U-V.bounds（UTF-16 の長さ）。
const BOUNDS = { volcanoName: 32, kindName: 32, condition: 8, headline: 256, areaKind: 32, phenomenon: 16, crater: 32,
  direction: 16, value: 32, ashName: 32, areaName: 32, title: 128, text: 4_096, nextAdvisory: 512, activity: 4_096,
  prevention: 1_024, plumeCondition: 16, dubious: 8 } as const;
// I-U-V.bounds の件数と ASCII の上限、Q-ENUM.identity の ReportRef の長さ。
const LIMITS = { reportDateTime: 40, controlDateTime: 40, infoType: 8, volcanoCode: 16, areaCode: 16, code: 8, coordinate: 40,
  eventDateTime: 40, municipalityGroups: 8, municipalityCodes: 128, marineGroups: 4, marineCodes: 32, eruptionAreas: 128,
  bulletinVolcanoes: 128, entries: 128 } as const;
// P3-C9-ASHFALL-PROJECTION=A（旧築 volcano-ashfall-projector.ts と同じ値）。
const ASH = { periods: 24, areasPerPeriod: 256, areas: 2_048, groups: 8, topAreas: 3, spanMs: 48 * 3_600_000,
  beforeReportMs: 6 * 3_600_000 } as const;
// 既知の降灰の区分（重い順）。表に無い code は unknown で名前が要る。
const ASH_ORDER: ReadonlyMap<string, Readonly<{ hazardClass: "ballistic" | "ash"; order: number }>> = new Map([
  ["75", { hazardClass: "ballistic", order: 0 }], ["73", { hazardClass: "ash", order: 1 }], ["72", { hazardClass: "ash", order: 2 }],
  ["71", { hazardClass: "ash", order: 3 }], ["70", { hazardClass: "ash", order: 4 }]]);

// ---- Q-ENUM.identity ----

// 印字可能な ASCII（0x21〜0x7E）で「/」「"」「\」を含まない（subject の区切りを壊さず、JSON のエスケープで byte が増えない）。
function identityText(value: string, limit: number): boolean {
  return value.length <= limit && /^[\x21\x23-\x2e\x30-\x5b\x5d-\x7e]+$/.test(value);
}
const validEventId = (value: string): boolean => identityText(value, 64);
const validVolcanoCode = (value: string): boolean => identityText(value, LIMITS.volcanoCode);
// Serial は空を合法とし、あれば 10 桁以下の数字列（先頭の 0 を許す、corpus の 001）。
const validSerial = (value: string): boolean => value === "" || /^\d{1,10}$/.test(value);
const asciiCode = (value: string, limit: number): boolean => value.length <= limit && /^[\x21-\x7e]+$/.test(value);

// ---- XML の読み取り（decode-material/xml-read.ts に集約、P3-XML-READERS-001） ----

const typed = (parent: XmlElement | null, name: string, part: string): XmlElement[] =>
  children(parent, name).filter((node) => (attribute(node, "type") ?? "").includes(part));

// 切り詰めでサロゲートの対を割らない（割ると JSON で \uXXXX の 6 byte になり、I-U-V.capacityReserve の最悪の byte を超える）。
function cut(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const head = value.slice(0, limit);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
} const ellipsis = (value: string | null, limit: number): string | null => value == null || value.length <= limit ? value : `${cut(value, limit - 1)}…`; // P3-RDT-D-V-LIMIT: truncated は同じ版の比べに残るので、切ったことは字の末尾で見せる

class Rejected extends Error {
  constructor(readonly reason: RejectionReason) { super(reason); }
}
const missing = (): never => { throw new Rejected("requiredStructureMissing"); };
const invalid = (): never => { throw new Rejected("requiredStructureInvalid"); };

// 子要素の無い要素の直下 text だけを読む。2 個以上か子要素があれば文字列として読めない（Q-ENUM.familyTable.invalid）。
function leaf(parent: XmlElement | null, name: string): string | null {
  const found = children(parent, name);
  if (found.length > 1 || found.length === 1 && children(found[0]).length !== 0) invalid();
  return found.length === 0 ? null : scalar(found[0]);
}
// H51 の B（P3-EF-AC13）: 読めない所は報を断らず、所ごとに WARN を 1 件残す。node は読めなかった要素か親（P3-UM-AC02 (1) の欠片）。
type Warn = (site: VolcanoUnreadableSite, reason: "requiredStructureMissing" | "requiredStructureInvalid", node: XmlElement | null, scope?: string) => void;
// leaf の読めない値（2 個以上か子要素あり）を null にして WARN を添える。
// 名前（site name）の scope は欄の名（Q-UM-PRECHECK-2 (8)(b)）: volcano・kind・lastKind、区域の種別名は「area:種別 code」、VFVO51 の火山 entry は
// 「volcano:火山 code」「kind:火山 code」。
function softLeaf(parent: XmlElement | null, name: string, warn: Warn, site: VolcanoUnreadableSite, scope?: string): string | null {
  const found = children(parent, name);
  if (found.length > 1 || found.length === 1 && children(found[0]).length !== 0) {
    warn(site, "requiredStructureInvalid", found.length > 1 ? parent : found[0], scope);
    return null;
  }
  return found.length === 0 ? null : scalar(found[0]);
}

// ---- 候補 ----

type AlertFacts = Readonly<{ volcanoName: string; kind: VolcanoKind; lastKind: Readonly<{ code: string; name: string }> | null;
  headline: string | null; municipalities: readonly VolcanoAreaGroup[]; marineAreas: readonly VolcanoAreaGroup[];
  coordinate: string | null; marineCodes: readonly string[]; activity: string | null; prevention: string | null }>;
type EruptionFacts = Readonly<{ volcanoName: string; phenomenon: Readonly<{ code: string; name: string }>;
  eventDateTimeRaw: string | null; craterName: string | null; plumeAboveCrater: MaterialValue; plumeAboveSeaLevel: MaterialValue;
  plumeDirection: string | null; headline: string | null; municipalities: readonly string[];
  plumeAboveCraterCondition?: string; plumeAboveSeaLevelCondition?: string; eventDateTimeDubious?: string }>;
type AshfallFacts = Readonly<{ volcanoName: string; headline: string | null; forecastStartsAt: number; forecastEndsAt: number;
  groups: readonly VolcanoAshfallGroup[]; omittedGroupCount: number }>;
type BulletinFacts = Readonly<{ title: string; headline: string | null; volcanoCodes: readonly string[]; extraordinary: boolean;
  text: string | null; nextAdvisory: string | null; volcanoName: string | null }>;
// VFVO51 の火山 entry（同じ報の同じ火山は電文順の最後、P3-C9-VFVO51-ATOMIC）。
type VolcanoEntry = Readonly<{ volcanoCode: string; volcanoName: string; kind: VolcanoKind; truncated: boolean }>;

type CandidateBase = Readonly<{
  operation: Operation; family: VolcanoReportFamily; eventId: string; source: ReportRef; reportDateTimeMs: number;
  infoRank: number; cancelled: boolean; volcanoCode: string | null;
  // 通知の題（Head/Title から先頭の「火山名　山名　」を除いた値、旧築 volcano-parser.ts の extractVolcanoBase）。unreadable は読めなかった所の印（P3-UM-AC01）。
  title: string; truncated: boolean; unreadable: UnreadableMark | null;
}>;
type VolcanoCandidate = CandidateBase & (
  | Readonly<{ slice: "alert"; facts: AlertFacts | null }>
  | Readonly<{ slice: "eruption"; facts: EruptionFacts | null }>
  | Readonly<{ slice: "ashfall"; facts: AshfallFacts | null }>
  | Readonly<{ slice: "scheduled"; volcanoName: string | null; topAshName: string | null }>
  | Readonly<{ slice: "bulletin"; facts: BulletinFacts | null; entries: readonly VolcanoEntry[] }>
);
// 印を付ける前の候補（accepted が最後に印を足す）。
type Unmarked<T> = T extends unknown ? Omit<T, "unreadable"> : never;
// diagnostics は受けた報の読めなかった所（P3-EF-AC13、H51 の B）。
type ParseResult = Readonly<{ kind: "accepted"; candidate: VolcanoCandidate; diagnostics: readonly DiagnosticDetails[] }>
  | Readonly<{ kind: "rejected"; subject: string; reason: RejectionReason; diagnostic: DiagnosticDetails }>;

function diagnostic(material: DecodedMaterial, reason: RejectionReason): DiagnosticDetails {
  return { level: "WARN", component: "volcano", reason, inputId: material.inputId, unit: "U-V" };
}

// Body/VolcanoInfo/Item のうち codeType「火山名」の Areas を持つもの（対象火山の Item の先頭）。
function volcanoItems(body: XmlElement | null): XmlElement[] {
  return children(body, "VolcanoInfo").flatMap((info) => children(info, "Item"))
    .filter((item) => children(item, "Areas").some((areas) => attribute(areas, "codeType") === "火山名"));
}
const volcanoAreas = (item: XmlElement): XmlElement[] => children(item, "Areas")
  .filter((areas) => attribute(areas, "codeType") === "火山名").flatMap((areas) => children(areas, "Area"));

// 火山コード（codeType「火山名」の Area/Code）は EventID と同じ文字の集合で 16 byte 以下（Q-ENUM.identity）。
function volcanoCodeOf(area: XmlElement): string {
  const code = blank(leaf(area, "Code"));
  if (code == null) return missing();
  if (!validVolcanoCode(code)) throw new Rejected("identityInvalid");
  return code;
}
// 存在を全部確かめてから妥当性を見る（Q-ENUM.priorityRule）: 対象火山の Item の Kind/Code と火山名の Area/Code。
function present(item: XmlElement, area: XmlElement | undefined): XmlElement {
  const code = (node: XmlElement | null | undefined) => children(node ?? null, "Code").some((value) => blank(scalar(value) ?? "x") != null);
  if (area == null || !code(area) || !children(item, "Kind").some((kind) => code(kind))) missing();
  return area!;
}
function kindOf(item: XmlElement, bound: (value: string | null, limit: number) => string | null, warn: Warn, scope = "kind"): VolcanoKind {
  const kind = children(item, "Kind");
  if (kind.length === 0) missing();
  if (kind.length > 1) invalid();
  const code = blank(leaf(kind[0], "Code"));
  if (code == null) return missing();
  if (!asciiCode(code, LIMITS.code)) invalid();
  return { code, name: bound(softLeaf(kind[0], "Name", warn, "name", scope) ?? "", BOUNDS.kindName)!,
    condition: bound(blank(leaf(kind[0], "Condition")), BOUNDS.condition) };
}
// 対象市町村・対象海上予報区: Kind の名前ごとの Area/Code（I-U-V.bounds の件数で切る）。
function areaGroups(body: XmlElement | null, part: "対象市町村等" | "対象海上予報区", groupLimit: number, codeLimit: number,
  bound: (value: string | null, limit: number) => string | null, mark: () => void, warn: Warn): Readonly<{ groups: VolcanoAreaGroup[]; codes: string[] }> {
  const groups: VolcanoAreaGroup[] = [], kinds: string[] = [];
  let total = 0;
  for (const item of typed(body, "VolcanoInfo", part).flatMap((info) => children(info, "Item"))) {
    const kind = first(item, "Kind");
    // 対象の一覧は所属だけなので、形の外の code は除いて読み続ける（H51 の B）。
    const kindCode = kind == null ? null : blank(softLeaf(kind, "Code", warn, part));
    if (kindCode != null) {
      if (asciiCode(kindCode, LIMITS.code)) kinds.push(kindCode);
      else warn(part, "requiredStructureInvalid", kind);
    }
    const codes: string[] = [];
    // 読めない code の part の scope は区域（Item）の一覧の中の位置。code が全部読めず空になった区域を、正しく空の区域と見分ける（P3-UM-AC04 (2)）。
    const at = String(groups.length);
    for (const area of children(item, "Areas").flatMap((areas) => children(areas, "Area"))) {
      const code = blank(softLeaf(area, "Code", warn, part, at));
      // 番号の欠けも印と WARN を残す（P4-VREC-AC07）。softLeaf が先に付けた印は、同じ所の先着なので替わらない。
      if (code == null) { warn(part, "requiredStructureMissing", area, at); continue; }
      if (!asciiCode(code, LIMITS.areaCode)) { warn(part, "requiredStructureInvalid", area, at); continue; }
      if (total >= codeLimit) { mark(); continue; }
      codes.push(code);
      total++;
    }
    if (groups.length >= groupLimit) { mark(); continue; }
    groups.push({ kindName: bound(kind == null ? "" : softLeaf(kind, "Name", warn, "name", `area:${kindCode ?? ""}`) ?? "", BOUNDS.areaKind)!, codes });
  }
  return { groups, codes: kinds };
}

// P4-URS-AC04: 探す節が 1 つも無く、見出しの字を知らない節がある報だけ、その節を読めない所にする（節そのものが無い報は正しい報）。
const KNOWN_SECTION = /（(?:対象火山|対象市町村等|対象市町村の防災対応等|対象海上予報区)）$|^噴火速報$|^噴火に関する火山観測報$/;
function unknownSections(body: XmlElement | null, part: "対象市町村等" | "対象海上予報区", warn: Warn): void {
  if (typed(body, "VolcanoInfo", part).length !== 0) return;
  for (const node of children(body, "VolcanoInfo")) if (!KNOWN_SECTION.test(attribute(node, "type") ?? "")) warn(part, "requiredStructureInvalid", node);
}

function boundValue(value: MaterialValue, bound: (value: string | null, limit: number) => string | null): MaterialValue {
  if (value.kind === "missing") return value;
  const raw = bound(value.raw, BOUNDS.value)!;
  return value.kind === "text" ? { ...value, value: bound(value.value, BOUNDS.value)!, raw } : { ...value, raw };
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
function timeOf(value: string | null): number {
  const at = value != null && TIME.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : invalid();
}

// P3-C9-ASHFALL-PROJECTION=A: 旧築の投影と同じ規則で有界な形にする。区分は code だけで引き、名前は確かめない。
function projectAshfall(body: XmlElement | null, reportMs: number, bound: (value: string | null, limit: number) => string | null):
  Readonly<{ forecastStartsAt: number; forecastEndsAt: number; groups: VolcanoAshfallGroup[]; omittedGroupCount: number }> {
  const periods = children(first(body, "AshInfos"), "AshInfo");
  if (periods.length === 0) missing();
  if (periods.length > ASH.periods) invalid();
  type Group = { hazardClass: VolcanoAshfallGroup["hazardClass"]; order: number; ashCode: string; ashName: string;
    areas: Map<string, Readonly<{ code: string | null; name: string; firstForecastEndAt: number }>> };
  const groups = new Map<string, Group>();
  let occurrences = 0, startsAt = Infinity, endsAt = -Infinity;
  for (const period of periods) {
    const start = timeOf(text(period, "StartTime")), end = timeOf(text(period, "EndTime"));
    if (start >= end || end - start > ASH.spanMs || start < reportMs - ASH.beforeReportMs || end > reportMs + ASH.spanMs) invalid();
    startsAt = Math.min(startsAt, start);
    endsAt = Math.max(endsAt, end);
    let count = 0;
    for (const item of children(period, "Item")) {
      const kind = first(item, "Kind");
      const ashCode = blank(kind == null ? null : leaf(kind, "Code"));
      if (ashCode == null || !asciiCode(ashCode, LIMITS.code)) invalid();
      const known = ASH_ORDER.get(ashCode!);
      const name = blank(leaf(kind, "Name"));
      if (known == null && name == null) invalid();
      const key = ashCode!;
      const group = groups.get(key) ?? { hazardClass: known?.hazardClass ?? "unknown", order: known?.order ?? 5, ashCode: key,
        ashName: bound(name ?? "", BOUNDS.ashName)!, areas: new Map() };
      groups.set(key, group);
      for (const area of children(item, "Areas").flatMap((areas) => children(areas, "Area"))) {
        count++;
        const code = blank(leaf(area, "Code")), areaName = leaf(area, "Name") ?? "";
        if (code != null && !asciiCode(code, LIMITS.areaCode) || code == null && areaName === "") invalid();
        const identity = code == null ? `name:${areaName}` : `code:${code}`;
        const found = group.areas.get(identity);
        if (found == null || end < found.firstForecastEndAt)
          group.areas.set(identity, { code, name: bound(areaName, BOUNDS.areaName)!, firstForecastEndAt: end });
      }
    }
    if (count === 0 || count > ASH.areasPerPeriod || (occurrences += count) > ASH.areas) invalid();
  }
  // 合成した予報の期間も 48 時間以内（decode と同じ境界。各期間が通っても [T−6h, T]・[T, T+48h] で 54 時間になる）。
  if (endsAt - startsAt > ASH.spanMs) invalid();
  // 既知の降灰の区分では、地域を最も重い区分にだけ数える（小さな噴石の落下は別に数える）。
  const worst = new Map<string, number>();
  for (const group of groups.values()) if (group.hazardClass === "ash")
    for (const identity of group.areas.keys()) worst.set(identity, Math.min(worst.get(identity) ?? Infinity, group.order));
  const ordered = [...groups.values()].map((group) => ({ group, areas: [...group.areas.entries()]
    .filter(([identity]) => group.hazardClass !== "ash" || worst.get(identity) === group.order)
    .sort(([leftKey, left], [rightKey, right]) => left.firstForecastEndAt - right.firstForecastEndAt
      || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0)).map(([, area]) => area) }))
    .filter((item) => item.areas.length !== 0)
    .sort((left, right) => left.group.order - right.group.order || (left.group.ashCode < right.group.ashCode ? -1 : 1));
  const kept = ordered.slice(0, ASH.groups).map(({ group, areas }) => ({ hazardClass: group.hazardClass, ashCode: group.ashCode,
    ashName: group.ashName, areaCount: areas.length, topAreas: areas.slice(0, ASH.topAreas),
    omittedAreaCount: Math.max(areas.length - ASH.topAreas, 0) }));
  return { forecastStartsAt: startsAt, forecastEndsAt: endsAt, groups: kept, omittedGroupCount: ordered.length - kept.length };
}

// Q-ENUM.priorityRule の順に最初の一 RejectionReason を返す。拒否の subject は識別できた単一の subject、識別できなければ空文字
// （Q-C9-IMPL-AMEND(7)）。噴火・解説は EventID で、警報・降灰・定時は火山コードを読めた時点で決まる。
function parseVolcano(material: DecodedMaterial): ParseResult {
  const common = validateSemanticEnvelope(material);
  if (common.kind === "rejected") return { kind: "rejected", subject: "", reason: common.reason, diagnostic: common.diagnostic };
  let subject = "";
  const reject = (reason: RejectionReason): ParseResult => ({ kind: "rejected", subject, reason, diagnostic: diagnostic(material, reason) });
  const family = FAMILIES.find((item) => item === material.headType);
  if (family == null) return reject("requiredStructureInvalid");
  const eventId = material.eventIdRaw.trim();
  if (eventId === "") return reject("identityMissing");
  let serialRaw = material.serialRaw.trim();
  if (!validEventId(eventId)) return reject("identityInvalid");
  const op = material.operation;
  if (family === "VFVO52" || family === "VFVO56") subject = `${op}/${family === "VFVO52" ? "VFVO52" : "volcano:eruption"}/${eventId}`;
  if (family === "VFVO51" || family === "VFVO60" || family === "VZVO40") subject = `${op}/${family}/${eventId}`;
  // P3-UM-AC01 (2): 同じ所を印の part にもする（WARN は所ごとに 1 件のまま、part は (site, scope) ごと）。
  const warnings = new Map<string, "requiredStructureMissing" | "requiredStructureInvalid">();
  const notes = unreadableNotes();
  const warn: Warn = (site, reason, node, scope) => {
    if (!warnings.has(site)) warnings.set(site, reason);
    notes.note(site, reason, node, scope);
  };
  const accepted = (candidate: Unmarked<VolcanoCandidate>): ParseResult => ({ kind: "accepted",
    candidate: { ...candidate, unreadable: notes.mark(material.xml) }, diagnostics: [...warnings.values()].map((reason) => diagnostic(material, reason)) });
  // P3-EF-AC13 (5): 形の外の Serial は空にして受ける（新旧に Serial を使わない、K7）。
  if (!validSerial(serialRaw)) { warn("serial", "requiredStructureInvalid", first(first(material.xml, "Head"), "Serial") ?? first(material.xml, "Head")); serialRaw = ""; }
  const identified = (code: string): string => {
    subject = family === "VFVO53" ? `${op}/VFVO53/${code}` : family === "VFVO54" ? `${op}/VFVO54/${code}` : family === "VFVO55" ? `${op}/volcano:ashfall/${code}`
      : family === "VFVO50" || isMarine(family) ? `${op}/volcano:alert/${code}` : subject;
    return code;
  };
  // 保存する ReportRef の byte の上限（Q-ENUM.identity）。inputId は host が作る値だが、上限を受理と decode で揃える。
  if (material.reportDateTimeRaw.length > LIMITS.reportDateTime || material.infoTypeRaw.length > LIMITS.infoType) return reject("identityInvalid");
  const infoTypeRaw = material.infoTypeRaw.trim();
  const infoRank = INFO_RANK.get(infoTypeRaw);
  if (infoRank == null) return reject("requiredStructureInvalid");
  const reportDateTimeMs = common.envelope.reportDateTimeMs;
  const source: ReportRef = { inputId: material.inputId, origin: material.origin, operation: material.operation, family,
    subject: "", reportDateTimeRaw: material.reportDateTimeRaw, controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw, LIMITS.controlDateTime), serialRaw, infoTypeRaw };
  const cancelled = infoRank === 3;
  let truncated = false;
  const bound = (value: string | null, limit: number): string | null => {
    if (value == null || value.length <= limit) return value;
    truncated = true;
    return cut(value, limit);
  };
  const mark = () => { truncated = true; };
  const head = first(material.xml, "Head"), body = first(material.xml, "Body");
  const rawTitle = text(head, "Title") || text(first(material.xml, "Control"), "Title") || family;
  const title = cut(rawTitle.replace(/^火山名\s+\S+\s+/, "") || rawTitle, BOUNDS.title);
  const headline = () => bound(blank(text(first(head, "Headline"), "Text")), BOUNDS.headline);
  const content = first(body, "VolcanoInfoContent");
  try {
    const items = volcanoItems(body);
    // 取消は Body が Text だけでよい。火山コードがあれば使い、無ければ記録の eventId で結び付ける（P3-C9-CANCEL-SCOPE）。
    const base = (volcanoCode: string | null) => ({ operation: material.operation, family, eventId, source, reportDateTimeMs, infoRank,
      cancelled, volcanoCode, title });
    if (cancelled) {
      // 読めない火山コードは null にして記録の eventId で結び付ける（P3-C9-CANCEL-SCOPE、H51 の B）。
      const area = items.flatMap(volcanoAreas)[0];
      const raw = area == null ? null : blank(softLeaf(area, "Code", warn, "cancelVolcano"));
      if (area != null && raw == null) warn("cancelVolcano", "requiredStructureMissing", area);
      if (raw != null && !validVolcanoCode(raw)) warn("cancelVolcano", "requiredStructureInvalid", first(area ?? null, "Code"));
      const volcanoCode = raw != null && validVolcanoCode(raw) ? identified(raw) : null;
      const reduced = { ...base(volcanoCode), truncated };
      if (family === "VFVO50" || isMarine(family)) return accepted({ ...reduced, slice: "alert", facts: null });
      if (family === "VFVO52" || family === "VFVO56") return accepted({ ...reduced, slice: "eruption", facts: null });
      if (family === "VFVO54" || family === "VFVO55") return accepted({ ...reduced, slice: "ashfall", facts: null });
      if (family === "VFVO53") return accepted({ ...reduced, slice: "scheduled", volcanoName: null, topAshName: null });
      return accepted({ ...reduced, slice: "bulletin", facts: null, entries: [] });
    }
    if (family === "VFVO50" || isMarine(family)) {
      const item = typed(body, "VolcanoInfo", "対象火山").flatMap((info) => children(info, "Item"))[0] ?? missing();
      const area = present(item, volcanoAreas(item)[0]);
      const volcanoCode = identified(volcanoCodeOf(area));
      const kind = kindOf(item, bound, warn);
      // 前の警戒レベル・座標は付随の値で、読めなければ null（H51 の B）。
      const last = children(item, "LastKind");
      if (last.length > 1) warn("lastKind", "requiredStructureInvalid", item);
      const readCode = last.length === 1 ? blank(softLeaf(last[0], "Code", warn, "lastKind")) : null;
      if (readCode != null && !asciiCode(readCode, LIMITS.code)) warn("lastKind", "requiredStructureInvalid", last[0]);
      const lastCode = readCode != null && asciiCode(readCode, LIMITS.code) ? readCode : null;
      const coordinate = blank(softLeaf(area, "Coordinate", warn, "coordinate"));
      const municipalities = areaGroups(body, "対象市町村等", LIMITS.municipalityGroups, LIMITS.municipalityCodes, bound, mark, warn);
      const marine = areaGroups(body, "対象海上予報区", LIMITS.marineGroups, LIMITS.marineCodes, bound, mark, warn);
      unknownSections(body, isMarine(family) ? "対象海上予報区" : "対象市町村等", warn);
      const facts: AlertFacts = { volcanoName: bound(softLeaf(area, "Name", warn, "name", "volcano") ?? "", BOUNDS.volcanoName)!, kind,
        lastKind: lastCode == null ? null : { code: lastCode, name: bound(softLeaf(last[0], "Name", warn, "name", "lastKind") ?? "", BOUNDS.kindName)! },
        headline: headline(), municipalities: municipalities.groups, marineAreas: marine.groups,
        coordinate: coordinate != null && asciiCode(coordinate, LIMITS.coordinate) ? coordinate : null, marineCodes: marine.codes,
        activity: cut(blank(text(content, "VolcanoActivity")) ?? "", BOUNDS.activity) || null,
        prevention: ellipsis(blank(text(content, "VolcanoPrevention")), BOUNDS.prevention) };
      return accepted({ ...base(volcanoCode), truncated, slice: "alert", facts });
    }
    if (family === "VFVO52" || family === "VFVO56") {
      const item = items[0] ?? missing();
      const area = present(item, volcanoAreas(item)[0]);
      const volcanoCode = identified(volcanoCodeOf(area));
      const kind = kindOf(item, bound, warn);
      const readTime = blank(text(first(item, "EventTime"), "EventDateTime"));
      if (readTime != null && !asciiCode(readTime, LIMITS.eventDateTime)) warn("eventTime", "requiredStructureInvalid", first(item, "EventTime"));
      const eventTime = readTime != null && asciiCode(readTime, LIMITS.eventDateTime) ? readTime : null;
      const plume = first(first(body, "VolcanoObservation"), "ColorPlume");
      const values = plume == null ? null : leafValues(material);
      const valueOf = (name: string): MaterialValue => {
        const node = first(plume, name);
        return node == null || values == null ? { kind: "missing" } : boundValue(values.get(node) ?? { kind: "unknown", raw: "" }, bound);
      };
      // P4-VREC-AC06: 電文の状態の字。範囲・不明と読めた高さは値の種類がもう言っているので持たない。切った字で truncated を立てると、欄の無い
      // 古い保存との比べで同じ報が食い違いになるので、字の末尾で見せる（防災事項と同じ、AC06 (7)）。
      const conditionOf = (name: string, value: MaterialValue) => value.kind === "range" || value.kind === "unknown" ? null
        : ellipsis(blank(attribute(first(plume, name), "condition")), BOUNDS.plumeCondition);
      const plumeAboveCrater = valueOf("PlumeHeightAboveCrater"), plumeAboveSeaLevel = valueOf("PlumeHeightAboveSeaLevel");
      const crater = conditionOf("PlumeHeightAboveCrater", plumeAboveCrater), seaLevel = conditionOf("PlumeHeightAboveSeaLevel", plumeAboveSeaLevel);
      const dubious = ellipsis(blank(attribute(first(first(item, "EventTime"), "EventDateTime"), "dubious")), BOUNDS.dubious);
      const municipalities = typed(body, "VolcanoInfo", "対象市町村等").flatMap((info) => children(info, "Item"))
        .flatMap((entry) => children(entry, "Areas")).flatMap((areas) => children(areas, "Area"))
        .flatMap((entry) => {
          const code = blank(softLeaf(entry, "Code", warn, "対象市町村等"));
          if (code != null && !asciiCode(code, LIMITS.areaCode)) warn("対象市町村等", "requiredStructureInvalid", entry);
          return code == null || !asciiCode(code, LIMITS.areaCode) ? [] : [code];
        });
      unknownSections(body, "対象市町村等", warn);
      if (municipalities.length > LIMITS.eruptionAreas) mark();
      const direction = blank(text(plume, "PlumeDirection"));
      const facts: EruptionFacts = { volcanoName: bound(softLeaf(area, "Name", warn, "name", "volcano") ?? "", BOUNDS.volcanoName)!,
        phenomenon: { code: kind.code, name: bound(kind.name, BOUNDS.phenomenon)! }, eventDateTimeRaw: eventTime,
        craterName: bound(blank(text(area, "CraterName")), BOUNDS.crater), plumeAboveCrater, plumeAboveSeaLevel,
        ...crater == null ? {} : { plumeAboveCraterCondition: crater }, ...seaLevel == null ? {} : { plumeAboveSeaLevelCondition: seaLevel },
        ...dubious == null ? {} : { eventDateTimeDubious: dubious }, plumeDirection: bound(direction, BOUNDS.direction),
        headline: headline(), municipalities: municipalities.slice(0, LIMITS.eruptionAreas) };
      return accepted({ ...base(volcanoCode), truncated, slice: "eruption", facts });
    }
    if (family === "VFVO54" || family === "VFVO55" || family === "VFVO53") {
      const areas = items.flatMap(volcanoAreas);
      if (areas.length === 0 || family !== "VFVO53" && children(first(body, "AshInfos"), "AshInfo").length === 0) missing();
      const volcanoCode = identified(volcanoCodeOf(areas[0]));
      if (areas.some((area) => volcanoCodeOf(area) !== volcanoCode)) invalid();
      const volcanoName = bound(softLeaf(areas[0], "Name", warn, "name", "volcano") ?? "", BOUNDS.volcanoName)!;
      if (family === "VFVO53") {
        // 最も重い降灰の区分名（通知の body、旧築 buildAshfallSummary）。AshInfos は欠落してよい。
        const kinds = children(first(body, "AshInfos"), "AshInfo").flatMap((info) => children(info, "Item"))
          .flatMap((item) => children(item, "Kind")).map((kind) => ({ code: text(kind, "Code") ?? "", name: text(kind, "Name") ?? "" }));
        const top = kinds.sort((left, right) => (ASH_ORDER.get(left.code)?.order ?? 5) - (ASH_ORDER.get(right.code)?.order ?? 5))[0];
        return accepted({ ...base(volcanoCode), truncated, slice: "scheduled", volcanoName,
          topAshName: top == null || top.name === "" ? null : bound(top.name, BOUNDS.ashName) });
      }
      const projection = projectAshfall(body, reportDateTimeMs, bound);
      return accepted({ ...base(volcanoCode), truncated, slice: "ashfall", facts: { volcanoName, headline: headline(), ...projection } });
    }
    // VFVO51・VFVO60・VZVO40（解説、P3-C9-BULLETIN=A）。
    const titleNode = first(head, "Title");
    if (titleNode == null) missing();
    if (children(titleNode).length !== 0) invalid();
    const entries = new Map<string, VolcanoEntry>();
    let count = 0;
    const listed = typed(first(head, "Headline"), "Information", "対象火山");
    // P4-URS-D-BULLETIN-LIST: 印の site は、通知の比べが火山の一覧と結び付けている bulletinVolcano。
    if (family === "VFVO51" && listed.length === 0)
      for (const node of children(first(head, "Headline"), "Information")) warn("bulletinVolcano", "requiredStructureInvalid", node);
    if (family === "VFVO51") for (const item of listed.flatMap((info) => children(info, "Item"))) {
      for (const area of volcanoAreas(item)) {
        // 上限を超えた火山は読まない（解説の対象の一覧は所属だけ、H51 の B）。
        if (++count > LIMITS.entries) { warn("entries", "requiredStructureInvalid", area); mark(); continue; }
        const before: boolean = truncated;
        truncated = false;
        const kind = kindOf(item, bound, warn, `kind:${text(area, "Code") ?? ""}`);
        const volcanoCode = volcanoCodeOf(area);
        const volcanoName = bound(softLeaf(area, "Name", warn, "name", `volcano:${volcanoCode}`) ?? "", BOUNDS.volcanoName)!;
        // 同じ報の中で同じ火山が二度出たら電文順の最後を採る（旧築 volcano-route-handler.ts の同一 subject）。
        entries.delete(volcanoCode);
        entries.set(volcanoCode, { volcanoCode, volcanoName, kind, truncated });
        truncated = before;
      }
    }
    // 解説の対象の火山コードの読めない火山は除く（H51 の B）。火山名は先頭の火山コードと同じ火山から引いて組を崩さない。
    const read = family === "VFVO51" ? [] : items.flatMap(volcanoAreas).flatMap((area) => {
      const code = blank(softLeaf(area, "Code", warn, "bulletinVolcano"));
      if (code == null || !validVolcanoCode(code)) warn("bulletinVolcano", code == null ? "requiredStructureMissing" : "requiredStructureInvalid", area);
      return code != null && validVolcanoCode(code) ? [{ area, code }] : [];
    });
    const codes = family === "VFVO51" ? [...entries.keys()] : read.map((item) => item.code);
    const named = family === "VFVO51" ? items.flatMap(volcanoAreas) : read.map((item) => item.area);
    if (codes.length > LIMITS.bulletinVolcanoes) mark();
    const infoKind = text(head, "InfoKind") ?? "";
    const facts: BulletinFacts = { title: bound(rawTitle, BOUNDS.title)!, headline: headline(),
      volcanoCodes: codes.slice(0, LIMITS.bulletinVolcanoes), extraordinary: rawTitle.includes("臨時") || infoKind.includes("臨時"),
      text: bound(blank(text(content, "VolcanoActivity")) ?? blank(text(body, "Text")), BOUNDS.text),
      nextAdvisory: bound(blank(text(content, "NextAdvisory")), BOUNDS.nextAdvisory),
      volcanoName: named.map((area) => cut(softLeaf(area, "Name", warn, "name", "volcano") ?? "", BOUNDS.volcanoName))[0] ?? null };
    return accepted({ ...base(codes[0] ?? null), truncated, slice: "bulletin", facts, entries: [...entries.values()] });
  } catch (error) {
    if (error instanceof Rejected) return reject(error.reason);
    throw error;
  }
}

export { ASH, ASH_ORDER, BOUNDS, FAMILIES, INFO_RANK, LIMITS, asciiCode, isMarine, parseVolcano, validEventId, validSerial,
  validVolcanoCode };
export type { AlertFacts, VolcanoCandidate, VolcanoEntry };
