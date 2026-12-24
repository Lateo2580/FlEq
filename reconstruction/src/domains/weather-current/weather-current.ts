import { isDeepStrictEqual } from "node:util";

import type { DecodedMaterial, Operation, XmlElement, XmlNode } from "../../../contracts/p1-parser-boundary.types";
import type {
  DiagnosticDetails,
  FreshnessRecord,
  JsonValue,
  NotificationIntent,
  PersistenceStatus,
  ReportRef,
  RejectionReason,
  RuntimeUnitDeadline,
  SubjectOutcome, DisplayRemoval,
} from "../../../contracts/p2-shared-runtime.types";
import type {
  WeatherCurrentHistory,
  WeatherCurrentInput,
  WeatherCurrentSnapshot,
  WeatherCurrentTombstone,
  WeatherCurrentUnitState,
  WeatherCurrentUnitStep,
  WeatherCurrentUnavailableReason,
} from "../../../contracts/p2-weather-current-unit.types";
import { validateSemanticEnvelope } from "../../runtime/shared-runtime"; import { compareInputId, compareVersion, controlDateTimeOf, stepVersion, validInputId } from "../../contracts-revision/version";

const WEATHER_FAMILIES = ["VPWS50", "VPWW55", "VPWW57", "VPWW58", "VPWW59", "VPWW60", "VPWW61", "VPNO50"] as const;
const WARNING_TYPES = [
  "気象警報・注意報（府県予報区等）",
  "気象警報・注意報（一次細分区域等）",
  "気象警報・注意報（市町村等をまとめた地域等）",
  "気象警報・注意報（市町村等）",
  "気象警報・注意報（高潮予報区間）",
] as const;
const VPNO_TYPE = "気象特別警報報知（府県予報区等）";
const STATUSES = new Set([
  "発表", "継続", "解除", "発表警報・注意報はなし", "警報から注意報",
  "危険警報から注意報", "危険警報から警報", "特別警報から警報", "特別警報から注意報", "特別警報から危険警報",
]);

type WeatherFamily = typeof WEATHER_FAMILIES[number];
type Scope = WeatherCurrentSnapshot["scope"];
type ScopeTuple = readonly [WeatherFamily, Scope, string, string, string];

type Candidate = Readonly<{
  operation: Operation;
  family: WeatherFamily;
  subject: string;
  scope: Scope;
  office: string;
  reportDateTimeMs: number | null;
  source: ReportRef;
  cancelled: boolean;
  ignored: boolean;
  affectedScope: readonly string[];
  phenomena: Readonly<Record<string, JsonValue>>;
}>;

type CandidateResult =
  | Readonly<{ kind: "accepted"; candidate: Candidate }>
  | Readonly<{ kind: "rejected"; reason: RejectionReason; diagnostic: DiagnosticDetails; target: Candidate | null }>;

function elements(parent: XmlElement | null, name?: string): readonly XmlElement[] {
  return parent == null ? [] : parent.children.filter((node): node is XmlElement =>
    node.kind === "element" && (name == null || node.name === name));
}

function directText(element: XmlElement): string | null {
  const text = element.children.filter((node): node is Extract<XmlNode, { kind: "text" }> => node.kind === "text");
  return text.length === 0 ? null : text.map((node) => node.value).join("");
}

function scalar(element: XmlElement): string | null {
  return elements(element).length === 0 ? (directText(element) ?? "").trim() : null;
}

function attribute(element: XmlElement, name: string): readonly string[] {
  return element.attributes.filter((item) => item.name.toLowerCase() === name.toLowerCase()).map((item) => item.value.trim());
}

function diagnostic(material: DecodedMaterial, reason: RejectionReason): DiagnosticDetails {
  return { level: "WARN", component: "weather-current", reason, inputId: material.inputId, unit: "U-W" };
}

function family(value: string): WeatherFamily | null {
  return WEATHER_FAMILIES.find((candidate) => candidate === value) ?? null;
}

function scopeFor(value: WeatherFamily): Scope {
  return value === "VPWS50" ? "national" : "partial";
}

function scopeToken(tuple: ScopeTuple): string {
  return JSON.stringify(tuple);
}

function allScope(familyValue: WeatherFamily, scope: Scope, office: string): readonly string[] {
  return [scopeToken([familyValue, scope, office, "all", ""])];
}

function normalizeScopes(tokens: readonly string[]): readonly string[] {
  const tuples = tokens.map(parseScopeToken).filter((tuple): tuple is ScopeTuple => tuple != null);
  const all = tuples.find((tuple) => tuple[3] === "all");
  return [...new Set((all == null ? tuples : [all]).map(scopeToken))].sort();
}

function parseScopeToken(token: string): ScopeTuple | null {
  let parsed: unknown;
  try { parsed = JSON.parse(token); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length !== 5 || !parsed.every((value) => typeof value === "string")) return null;
  const [familyValue, scope, office, areaType, areaCode] = parsed;
  const matched = family(familyValue);
  if (matched == null || (scope !== "national" && scope !== "partial") || scope !== scopeFor(matched)
    || office.trim() === "" || office !== office.trim()) return null;
  const allowedArea = areaType === "all" || matched === "VPNO50"
    ? areaType === "all" || areaType === VPNO_TYPE
    : (WARNING_TYPES as readonly string[]).includes(areaType);
  if (!allowedArea || (areaType === "all" ? areaCode !== "" : !/^\d+$/.test(areaCode))) return null;
  const tuple = [matched, scope, office, areaType, areaCode] as ScopeTuple;
  return scopeToken(tuple) === token ? tuple : null;
}

function validScopeSet(tokens: readonly string[]): boolean {
  if (tokens.length === 0 || tokens.some((token, index) => index > 0 && tokens[index - 1] >= token)) return false;
  const tuples = tokens.map(parseScopeToken);
  if (tuples.some((tuple) => tuple == null)) return false;
  const first = tuples[0]!;
  if (tuples.some((tuple) => tuple![0] !== first[0] || tuple![1] !== first[1] || tuple![2] !== first[2])) return false;
  return true;
}

function scopeContains(confirmed: readonly string[], affected: readonly string[]): boolean {
  const confirmation = confirmed.map(parseScopeToken).filter((value): value is ScopeTuple => value != null);
  return affected.map(parseScopeToken).every((target) => target != null && confirmation.some((value) =>
    value[0] === target[0] && value[1] === target[1] && value[2] === target[2]
    && (value[3] === "all" && value[4] === "" || value[3] === target[3] && value[4] === target[4])));
}

function sourceFor(material: DecodedMaterial, familyValue: WeatherFamily, subject: string): ReportRef {
  return {
    inputId: material.inputId, origin: material.origin, operation: material.operation,
    family: familyValue, subject, reportDateTimeRaw: material.reportDateTimeRaw, controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw),
    serialRaw: material.serialRaw, infoTypeRaw: material.infoTypeRaw,
  };
}

// AC01/06: one identity check serves both rejection priority and monitoring eligibility.
// P3-WL1-AC03: 各 Item の Area と各 Area の Code の scalar は、この呼出しの中で 1 回だけ求めて判定と token 作りで使い回す。
function inspectIdentity(material: DecodedMaterial) {
  const familyValue = family(material.headType);
  const controls = elements(material.xml, "Control");
  const offices = controls.flatMap((node) => elements(node, "EditorialOffice"));
  const officeValues = offices.map(scalar);
  const heads = elements(material.xml, "Head");
  const bodies = elements(material.xml, "Body");
  const warnings = bodies.length === 1 ? elements(bodies[0], "Warning") : [];
  const headlines = heads.length === 1 ? elements(heads[0], "Headline") : [];
  const information = headlines.flatMap((node) => elements(node, "Information"))
    .filter((node) => attribute(node, "type")[0] === VPNO_TYPE);
  const items = (familyValue === "VPNO50" ? information : warnings).flatMap((node) => elements(node, "Item"));
  const itemAreas = items.map((item) => elements(item, "Area"));
  const areas = familyValue === "VPNO50"
    ? items.flatMap((item) => elements(item, "Areas").flatMap((node) => elements(node, "Area")))
    : itemAreas.flatMap((list) => list.length === 1 ? list : []);
  const areaCodes = new Map(areas.map((area) => [area, elements(area, "Code").map(scalar)]));
  const codesOf = (area: XmlElement) => areaCodes.get(area) ?? [];
  let reason: RejectionReason | null = null;
  if (controls.length === 0 || controls.length === 1
    && (offices.length === 0 || officeValues.some((value) => value === "")))
    reason = "identityMissing";
  else if (familyValue !== "VPNO50" && itemAreas.some((list) => list.length === 0)
    || areas.some((area) => codesOf(area).length === 0 || codesOf(area).some((value) => value === "")))
    reason = "identityMissing";
  else if (controls.length !== 1 || offices.length !== 1 || officeValues[0] == null)
    reason = "identityInvalid";
  else if (familyValue !== "VPNO50" && itemAreas.some((list) => list.length !== 1)
    || areas.some((area) => {
      const codes = codesOf(area);
      return codes.length !== 1 || codes[0] == null || !/^\d+$/.test(codes[0]);
    }))
    reason = "identityInvalid";
  return { familyValue, controls, offices, heads, bodies, warnings, headlines, information, items, areas, codesOf,
    office: offices.length === 1 ? officeValues[0] : null, reason };
}

function candidateTarget(material: DecodedMaterial, checked: ReturnType<typeof inspectIdentity> = inspectIdentity(material)): Candidate | null {
  const { familyValue, office, codesOf } = checked;
  // P3-VM-AC08: 封筒の検査で断った inputId の報は対象を持たせない（freshness に読み戻しで通らない ReportRef を残さない）。
  if (checked.reason != null || familyValue == null || office == null || !validInputId(material.inputId)) return null;
  const scope = scopeFor(familyValue);
  const subject = `${material.operation}/${familyValue}/${office}`;
  const common = validateSemanticEnvelope(material);
  const tokens: string[] = [];
  if (familyValue === "VPNO50") {
    for (const area of checked.areas)
      tokens.push(scopeToken([familyValue, scope, office, VPNO_TYPE, codesOf(area)[0]!]));
  } else {
    // reason が null なら VPNO50 以外の各 Item は Area をちょうど 1 つ持つので、areas[i] は items[i] の Area。
    let at = 0;
    for (const warning of checked.warnings) {
      const types = attribute(warning, "type");
      if (types.length !== 1 || !(WARNING_TYPES as readonly string[]).includes(types[0])) return null;
      for (let count = elements(warning, "Item").length; count > 0; count--)
        tokens.push(scopeToken([familyValue, scope, office, types[0], codesOf(checked.areas[at++])[0]!]));
    }
  }
  if (tokens.length === 0) return null;
  return { operation: material.operation, family: familyValue, subject, scope, office,
    reportDateTimeMs: common.kind === "accepted" ? common.envelope.reportDateTimeMs : null,
    source: sourceFor(material, familyValue, subject), cancelled: material.infoTypeRaw === "取消",
    ignored: false, affectedScope: scope === "national" ? allScope(familyValue, scope, office) : normalizeScopes(tokens),
    phenomena: {} };
}

function reject(material: DecodedMaterial, reason: RejectionReason, target = candidateTarget(material)): CandidateResult {
  return { kind: "rejected", reason, diagnostic: diagnostic(material, reason), target };
}

function validateMaterial(material: DecodedMaterial): CandidateResult {
  const common = validateSemanticEnvelope(material);
  if (common.kind === "rejected") return { ...common, target: candidateTarget(material) };
  const checked = inspectIdentity(material);
  const { familyValue, office, heads, bodies, warnings, headlines, information, items, codesOf } = checked;
  if (checked.reason != null) return reject(material, checked.reason, null);
  if (familyValue == null || office == null) return reject(material, "requiredStructureInvalid", null);
  const refuse = (reason: RejectionReason) => reject(material, reason, candidateTarget(material, checked));
  const infoTypes = heads.length === 1 ? elements(heads[0], "InfoType") : [];
  if (heads.length === 1 && (infoTypes.length === 0 || infoTypes.some((node) => scalar(node) === "")))
    return refuse("requiredStructureMissing");
  if (heads.length !== 1 || infoTypes.length !== 1 || scalar(infoTypes[0]) == null
    || !["発表", "訂正", "取消"].includes(scalar(infoTypes[0])!))
    return refuse("requiredStructureInvalid");
  const cancelling = scalar(infoTypes[0]) === "取消";
  const scope = scopeFor(familyValue);
  const subject = `${material.operation}/${familyValue}/${office}`;
  const base = { operation: material.operation, family: familyValue, subject, scope, office,
    reportDateTimeMs: common.envelope.reportDateTimeMs, source: sourceFor(material, familyValue, subject),
    cancelled: cancelling, ignored: false, affectedScope: allScope(familyValue, scope, office), phenomena: {} };
  if (bodies.length === 0) return refuse("requiredStructureMissing");
  if (bodies.length !== 1) return refuse("requiredStructureInvalid");
  // P3-WL1-AC03: 同じ Kind の Status・Code の値と Name の一覧は 1 回だけ求め、欠落・不正の判定と rows で使い回す。
  const itemKinds = items.map((item) => elements(item, "Kind").map((kind) => ({
    status: elements(kind, "Status").map(scalar), code: elements(kind, "Code").map(scalar), names: elements(kind, "Name"),
  })));

  if (familyValue === "VPNO50") {
    if (cancelling) return { kind: "accepted", candidate: { ...base, ignored: true } };
    const itemAreaLists = items.map((item) => elements(item, "Areas"));
    if (headlines.length === 0 || information.length === 0
      || information.some((node) => elements(node, "Item").length === 0)
      || items.some((_, index) => itemKinds[index].length === 0
        || itemKinds[index].some(({ code }) => code.length === 0 || code.some((value) => value === ""))
        || itemAreaLists[index].length === 0
        || itemAreaLists[index].some((areas) => elements(areas, "Area").length === 0)))
      return refuse("requiredStructureMissing");
    if (headlines.length !== 1 || information.some((node) => attribute(node, "type").length !== 1)
      || items.some((_, index) => new Set(itemKinds[index].map(({ code }) => code[0])).size !== itemKinds[index].length || itemAreaLists[index].length !== 1 // P3-VK-D-COUNT・D-DUP・D-MIX: Kind は種類数だけ出るので数では断らず、同じ Code の重なりと 00（単独で出る）と他の並び（次の行）を断る
        || itemKinds[index].some(({ code: [value, ...rest] }) => rest.length !== 0 || value == null || !/^\d{2}$/.test(value) || value === "00" && itemKinds[index].length > 1)))
      return refuse("requiredStructureInvalid");
    const terminating = items.filter((_, index) => itemKinds[index][0].code[0] === "00");
    if (terminating.length === 0) return { kind: "accepted", candidate: { ...base, ignored: true } };
    const affectedScope = normalizeScopes(terminating.flatMap((item) => elements(item, "Areas")
      .flatMap((areas) => elements(areas, "Area")).map((area) =>
        scopeToken([familyValue, scope, office, VPNO_TYPE, codesOf(area)[0]!]))));
    return { kind: "accepted", candidate: { ...base, affectedScope,
      phenomena: Object.fromEntries(affectedScope.map((token) => [token, { ended: true }])) } };
  }

  const kinds = itemKinds.flat();
  if (!cancelling && (warnings.length === 0 || warnings.some((warning) => elements(warning, "Item").length === 0))
    || warnings.some((warning) => elements(warning, "Item").length !== 0
      && (attribute(warning, "type").length === 0 || attribute(warning, "type")[0] === ""))
    || itemKinds.some((list) => list.length === 0)
    || kinds.some(({ status, code }) => status.length === 0
      || status.some((value) => value === "")
      || status.length === 1 && status[0] != null && status[0] !== "発表警報・注意報はなし"
        && (code.length === 0 || code.some((value) => value === ""))))
    return refuse("requiredStructureMissing");
  if (warnings.some((warning) => !(cancelling && elements(warning, "Item").length === 0
      && attribute(warning, "type").length === 0)
      && (attribute(warning, "type").length !== 1 || !(WARNING_TYPES as readonly string[]).includes(attribute(warning, "type")[0])))
    || kinds.some(({ status: [value, ...restStatus], code }) => restStatus.length !== 0 || value == null
      || !STATUSES.has(value)
      || value === "発表警報・注意報はなし" && code.length !== 0
      || value !== "発表警報・注意報はなし" && (code.length !== 1 || code[0] == null || !/^\d{2}$/.test(code[0]))))
    return refuse("requiredStructureInvalid");

  // ここまで来た VPNO50 以外では、各 Item は Area をちょうど 1 つ持つので、areas[i] と itemKinds[i] は items[i] のもの。
  const rows: Record<string, readonly WarningRow[]> = {};
  let at = 0;
  for (const warning of warnings) for (let count = elements(warning, "Item").length; count > 0; count--, at++) {
    const token = scopeToken([familyValue, scope, office, attribute(warning, "type")[0], codesOf(checked.areas[at])[0]!]), earlier = rows[token] ?? [];
    rows[token] = itemKinds[at].map(({ status, code, names }) => ({ status: status[0]!,
      code: code.length === 0 ? null : code[0],
      name: names.length === 1 ? scalar(names[0]) : null }));
    rows[token] = oneRowPerCode([...rows[token], ...earlier]);
  }
  return { kind: "accepted", candidate: { ...base, phenomena: rows,
    affectedScope: cancelling || scope === "national" ? base.affectedScope : normalizeScopes(Object.keys(rows)) } };
}

type WarningRow = Readonly<{ status: string; code: string | null; name: string | null }>;
// P4-WH-AC01 (2): 同じ番号の行は 1 つにし、発表中の行を残す。どちらとも決まらなければ rows の先の行（P4-WH-D-DUP-TIE）なので、呼ぶ側は後の Item の行を先に並べる。
// 番号は 2 桁か null なので、kept は 101 行を越えない。
function oneRowPerCode(rows: readonly WarningRow[]): readonly WarningRow[] {
  const active = (row: WarningRow) => row.code !== "00" && row.status !== "解除" && row.status !== "発表警報・注意報はなし";
  const kept: WarningRow[] = [];
  for (const row of rows) {
    const at = kept.findIndex((item) => item.code === row.code);
    if (at < 0) kept.push(row);
    else if (active(row) && !active(kept[at])) kept[at] = row;
  }
  return kept;
}

function nextWeatherCurrentDeadline(state: WeatherCurrentUnitState): RuntimeUnitDeadline | null {
  const pending = state.intents;
  return pending.length === 0 ? null
    : { wallTimeMs: Math.min(...pending.map((item) => item.expiresAt)), monotonicMs: null };
}

function dirty(persistence: PersistenceStatus, nowMs: number): PersistenceStatus {
  const progress = { ...persistence, currentGeneration: persistence.currentGeneration + 1,
    dirtySince: persistence.dirtySince ?? nowMs };
  return persistence.kind === "saved" ? { ...progress, kind: "pending" } : progress;
}

function snapshot(candidate: Candidate): WeatherCurrentSnapshot {
  return { subject: candidate.subject, operation: candidate.operation, scope: candidate.scope,
    office: candidate.office, source: candidate.source, phenomena: candidate.phenomena };
}

function currentFor(state: WeatherCurrentUnitState, candidate: Candidate): WeatherCurrentSnapshot | null {
  const current = candidate.scope === "national" ? state.national[candidate.operation]
    : state.partials.find((item) => item.subject === candidate.subject);
  return current?.subject === candidate.subject && current.office === candidate.office
    && current.source.family === candidate.family ? current : null;
}

// AC07/08: restored subjects are opaque; the stream fields own their identity.
function validateCandidate(material: DecodedMaterial, state: WeatherCurrentUnitState): CandidateResult {
  const result = validateMaterial(material);
  const candidate = result.kind === "accepted" ? result.candidate : result.target;
  if (candidate == null) return result;
  const snapshot = [...Object.values(state.national), ...state.partials,
    ...state.histories.flatMap((item) => item.reports)].find((item) =>
    item?.operation === candidate.operation && item.source.family === candidate.family
    && item.scope === candidate.scope && item.office === candidate.office);
  const record = [...state.unavailable, ...state.tombstones].find((item) => {
    const tuple = parseScopeToken(item.affectedScope[0]);
    return item.operation === candidate.operation && tuple?.[0] === candidate.family
      && tuple[1] === candidate.scope && tuple[2] === candidate.office;
  });
  const subject = snapshot?.subject ?? record?.subject ?? candidate.subject;
  if (subject === candidate.subject) return result;
  const bound = { ...candidate, subject, source: { ...candidate.source, subject } };
  return result.kind === "accepted" ? { ...result, candidate: bound } : { ...result, target: bound };
}

function historyFor(state: WeatherCurrentUnitState, subject: string, operation: Operation): WeatherCurrentHistory | null {
  return state.histories.find((item) => item.subject === subject && item.operation === operation) ?? null;
}

// P3-VM-AC03: 系列の版は current・墓標・unavailable の source のうち compareVersion で最も新しいもの。
function latestSource(state: WeatherCurrentUnitState, candidate: Candidate): ReportRef | null {
  const sources = [currentFor(state, candidate)?.source,
    ...state.tombstones.filter((item) => item.subject === candidate.subject && item.operation === candidate.operation).map((item) => item.source),
    ...state.unavailable.filter((item) => item.subject === candidate.subject && item.operation === candidate.operation && item.source != null)
      .map((item) => item.source!)].filter((value): value is ReportRef => value != null);
  return sources.reduce<ReportRef | null>((latest, item) => latest == null || compareVersion(latest, item) === "newer" ? item : latest, null);
}
// 同じ版の同じ報か（P3-VM-AC03 の duplicate）。版が current の報なら現象、墓標・unavailable の報なら範囲まで同じもの（再送を印にしない）。
function sameReport(state: WeatherCurrentUnitState, candidate: Candidate, latest: ReportRef, previous: WeatherCurrentSnapshot | null): boolean {
  if (latest.infoTypeRaw !== candidate.source.infoTypeRaw || latest.serialRaw !== candidate.source.serialRaw) return false;
  if (previous?.source === latest) return isDeepStrictEqual(previous.phenomena, (candidate.source.origin === "recovery" ? maskSnapshotWithTombstones(state, snapshot(candidate)) : candidate).phenomena); // P4-WRC-AC02: 現況は区域の終了を当てた後の中身なので、取り直した報にも当ててから比べる
  const record = [...state.tombstones, ...state.unavailable].find((item) => item.source === latest);
  return record != null && isDeepStrictEqual(record.affectedScope, candidate.affectedScope);
}
// P3-VM-AC04: 系列（subject・operation）ごとの未確認の印。印を置き換えるか外す（null）。
function markOf(state: WeatherCurrentUnitState, candidate: Readonly<{ subject: string; operation: Operation }>): ReportRef | null {
  return state.unconfirmed.find((item) => item.subject === candidate.subject && item.operation === candidate.operation) ?? null;
}
// 系列が current・履歴・墓標・unavailable のどれかに残っているか（codec の印の確かめと同じ集合）。
function seriesExists(state: Pick<WeatherCurrentUnitState, "national" | "partials" | "histories" | "tombstones" | "unavailable">,
  operation: Operation, subject: string): boolean {
  const same = (item: Readonly<{ subject: string; operation: Operation }>) => item.subject === subject && item.operation === operation;
  return state.national[operation]?.subject === subject || [...state.partials, ...state.histories, ...state.tombstones, ...state.unavailable].some(same);
}
// 系列が state から消えたら印も消す。受信で消えうる系列（全国の入れ替え・履歴の退去）の印のある subject だけを確かめる。
function dropOrphanMark(state: WeatherCurrentUnitState, series: Readonly<{ subject: string; operation: Operation }> | null | undefined): WeatherCurrentUnitState {
  const mark = series == null ? null : markOf(state, series), notice = series == null ? undefined : state.notices.find((item) => item.subject === series.subject && item.operation === series.operation);
  return series == null || mark == null && notice == null || seriesExists(state, series.operation, series.subject) ? state : { ...state, unconfirmed: mark == null ? state.unconfirmed : state.unconfirmed.filter((item) => item !== mark), notices: notice == null ? state.notices : state.notices.filter((item) => item !== notice) }; // P3-WN-AC05 (5): 通知の印も同じ系列で消える
}
function withMark(state: WeatherCurrentUnitState, candidate: Candidate, mark: ReportRef | null): WeatherCurrentUnitState {
  const current = markOf(state, candidate);
  if (current === mark) return state;
  const rest = state.unconfirmed.filter((item) => item !== current);
  return { ...state, unconfirmed: mark == null ? rest : [...rest, mark] };
}

function outcome(candidate: Candidate, transition: string, source: ReportRef | null = candidate.source): SubjectOutcome {
  return { subject: candidate.subject, operation: candidate.operation,
    informationType: candidate.source.infoTypeRaw, transition, severity: null, source,
    facts: { family: candidate.family, scope: candidate.scope, office: candidate.office,
      affectedScope: candidate.affectedScope, phenomena: candidate.phenomena },
    changedFields: ["current", "histories", "ownership", "tombstones", "freshness", "unavailable"],
  };
}

function compareEntry(left: WeatherCurrentSnapshot, right: WeatherCurrentSnapshot): number {
  const time = Date.parse(left.source.reportDateTimeRaw) - Date.parse(right.source.reportDateTimeRaw);
  if (time !== 0) return time;
  const a = [left.operation, left.subject];
  const b = [right.operation, right.subject];
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  return compareInputId(left.source.inputId, right.source.inputId); // O1: 番号を数で比べる（P3-FINAL-REVIEW-FIX-001）
}

function freshnessKey(record: FreshnessRecord): string {
  return `${record.target.operation}\u0000${record.target.family}\u0000${record.target.subject}\u0000${record.target.affectedScope.join("\u0000")}`;
}

function monitor(state: WeatherCurrentUnitState, candidate: Candidate, decision: string, reason: string,
  revisionOrder: FreshnessRecord["revisionOrder"], clockMs: number): WeatherCurrentUnitState {
  const previous = state.freshness.find((record) => record.target.operation === candidate.operation
    && record.target.family === candidate.family && record.target.subject === candidate.subject
    && isDeepStrictEqual(record.target.affectedScope, candidate.affectedScope));
  const current = currentFor(state, candidate);
  const record: FreshnessRecord = {
    target: { operation: candidate.operation, family: candidate.family, subject: candidate.subject,
      affectedScope: candidate.affectedScope },
    candidateSource: candidate.source, currentSource: current?.source ?? null,
    currentSemanticRevision: current == null ? null : `${current.source.reportDateTimeRaw}/${current.source.serialRaw}`,
    decision, reason, revisionOrder,
    freshnessSuspect: revisionOrder === "newer" || previous?.freshnessSuspect === true,
    // 疑義の上限は同じ target で後退させない（P3-AUTH-AC05(1)）。上限も版と同じ compareVersion で比べる（P3-VM-AC03）。
    suspectedSource: revisionOrder === "newer" && (previous?.suspectedSource == null
      || compareVersion(previous.suspectedSource, candidate.source) === "newer")
      ? candidate.source : previous?.suspectedSource ?? null,
    confirmedScope: previous?.confirmedScope ?? [],
    clearCondition: "sameTargetScopeAcceptedOrCoverageConfirmed",
  };
  if (previous != null && isDeepStrictEqual(previous, record)) return state;
  const key = freshnessKey(record);
  const freshness = [...state.freshness.filter((item) => freshnessKey(item) !== key), record];
  return { ...state, freshness, persistence: dirty(state.persistence, clockMs) };
}

// 疑義は上限以上の版の採用だけで解く（上限より古いか順の決まらない採用では残す、P3-AUTH-AC05(2)。比べ方は P3-VM-AC03 の compareVersion）。
function clearMonitoring(state: WeatherCurrentUnitState, candidate: Candidate): WeatherCurrentUnitState {
  const reaches = (suspected: ReportRef) => { const order = compareVersion(suspected, candidate.source); return order === "newer" || order === "same"; };
  const freshness = state.freshness.filter((record) => !(record.target.operation === candidate.operation
    && record.target.family === candidate.family && record.target.subject === candidate.subject
    && scopeContains(candidate.affectedScope, record.target.affectedScope)
    && (record.suspectedSource == null || reaches(record.suspectedSource))));
  const unavailable = state.unavailable.filter((record) => !(record.operation === candidate.operation
    && record.subject === candidate.subject && scopeContains(candidate.affectedScope, record.affectedScope)));
  return freshness.length === state.freshness.length && unavailable.length === state.unavailable.length
    ? state : { ...state, freshness, unavailable };
}

function historyWith(state: WeatherCurrentUnitState, history: WeatherCurrentHistory | null,
  reports: readonly WeatherCurrentSnapshot[]): readonly WeatherCurrentHistory[] {
  const rest = state.histories.filter((item) => item !== history);
  return reports.length === 0 ? rest : [...rest, { subject: history?.subject ?? reports[0].subject,
    operation: history?.operation ?? reports[0].operation, reports }];
}

function removeSubjects(state: WeatherCurrentUnitState, subjects: ReadonlySet<string>, operation: Operation): WeatherCurrentUnitState {
  if (subjects.size === 0) return state;
  const national = { ...state.national };
  if (national[operation] != null && subjects.has(national[operation]!.subject)) delete national[operation];
  return { ...state, national, partials: state.partials.filter((item) => item.operation !== operation || !subjects.has(item.subject)),
    histories: state.histories.filter((item) => item.operation !== operation || !subjects.has(item.subject)),
    ownership: Object.fromEntries(Object.entries(state.ownership)
      .filter(([key, subject]) => !key.startsWith(`${operation}\u0000`) || !subjects.has(subject))),
    intents: state.intents, // P3-WN-AC06 (2): pending は系列では外さない（通知の module が targets の規則で外す）
    unconfirmed: state.unconfirmed.filter((item) => item.operation !== operation || !subjects.has(item.subject)), notices: state.notices.filter((item) => item.operation !== operation || !subjects.has(item.subject)) };
}

function addUnavailable(state: WeatherCurrentUnitState, candidate: Candidate, reason: WeatherCurrentUnavailableReason,
  lastKnown: WeatherCurrentSnapshot | null, clockMs: number): Omit<WeatherCurrentUnitStep, "displayChanges" | "confirmationEvidence"> {
  const national = { ...state.national };
  if (candidate.scope === "national" && national[candidate.operation]?.subject === candidate.subject)
    delete national[candidate.operation];
  let next = candidate.scope === "national"
    ? { ...state, national }
    : { ...state, partials: state.partials.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation) };
  const tombstone: WeatherCurrentTombstone = { subject: candidate.subject, operation: candidate.operation,
    source: candidate.source, affectedScope: candidate.affectedScope };
  next = { ...next,
    tombstones: [...next.tombstones.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation), tombstone],
    unavailable: [...next.unavailable.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation),
      { subject: candidate.subject, operation: candidate.operation, reason, source: candidate.source,
        lastKnown, affectedScope: candidate.affectedScope }],
  };
  next = { ...next,
    ownership: Object.fromEntries(Object.entries(next.ownership)
      .filter(([key, subject]) => subject !== candidate.subject || !key.startsWith(`${candidate.operation}\u0000`))),
    intents: next.intents }; // P3-WN-AC06 (2): 取消の履歴なし・容量の unavailable も pending を系列では外さない
  next = { ...next, persistence: dirty(state.persistence, clockMs) };
  return { state: next, nextDeadline: nextWeatherCurrentDeadline(next),
    decisions: [{ subject: candidate.subject, operation: candidate.operation,
      decision: "changed", reason: null, change: "semantic", currentEstablished: null }], intents: [],
    outcomes: [{ kind: "accepted", change: "semantic", subjects: [outcome(candidate, "unavailable")] }],
    // P3-CC-AC07: 容量で current にできなかった入力ごとに 1 行（件数の印と byte の印）。
    diagnostics: reason === "capacityExceeded" ? [{ level: "WARN", component: "weather-current", reason: "capacityRejected", unit: "U-W",
      inputId: candidate.source.inputId }] : [] };
}

function owned(snapshotValue: WeatherCurrentSnapshot): readonly string[] {
  const result: string[] = [];
  for (const [token, value] of Object.entries(snapshotValue.phenomena)) {
    if (!Array.isArray(value)) continue;
    for (const row of value) if (row != null && typeof row === "object" && !Array.isArray(row)) {
      const status = row.status;
      const code = row.code;
      if (typeof code === "string" && code !== "00" && status !== "解除" && status !== "発表警報・注意報はなし")
        result.push(`${snapshotValue.operation}\u0000${token}\u0000${code}`);
    }
  }
  return result;
}

type CurrentChange = (before: WeatherCurrentSnapshot | null, after: WeatherCurrentSnapshot | null, operation: Operation, subject: string, cause?: DisplayRemoval) => void; // cause: 報の変化の原因（府県の行の消えた理由、P4-RL-AC02 (2)）

function applyEnding(state: WeatherCurrentUnitState, candidate: Candidate,
  touched: CurrentChange = () => {}): WeatherCurrentUnitState {
  const codes = endingCodes([candidate.affectedScope]);
  const ended = (snapshotValue: WeatherCurrentSnapshot) => endSnapshot(snapshotValue, candidate.operation, candidate.reportDateTimeMs!, codes);
  const currentEnded = (value: WeatherCurrentSnapshot) => {
    const next = ended(value);
    if (next !== value) touched(value, next, value.operation, value.subject, "ended");
    return next;
  };
  const national = Object.fromEntries(Object.entries(state.national).map(([operation, value]) => [operation, currentEnded(value!)]));
  const partials = state.partials.map(currentEnded);
  // P3-WN-AC06 (2)（P3-WEATHER-NOTICE-001）: 終了で行の変わった報の pending を系列ごとに外す filter は置かない。
  // 引上げの pending は、知らせる cell（targets）のどれも終了の後の合わせでその段以上で成り立たないときだけ、
  // 通知の module（weather-current-notice.ts）が step の後に外す。片方の府県だけの終了で、
  // 別の府県の L5 を知らせる pending を消さない（Q-WN-PENDING-TARGETS の 3）。
  // 取消・容量の unavailable・training/test の退去・採用の filter も同じ規則に代えた。
  return { ...state, national, partials,
    intents: state.intents,
    histories: state.histories.map((history) => ({ ...history, reports: history.reports.map(ended) })),
    ownership: Object.fromEntries([
      ...Object.values(national).filter((value): value is WeatherCurrentSnapshot => value != null), ...partials,
    ].flatMap((value) => owned(value).map((key) => [key, value.subject]))),
  };
}

// P3-UWC-AC09 (5): 終了の範囲の Code は完全一致の Set と末尾 0000 の Code の先頭 2 桁の Set に 1 回だけ集め、区域ごとに Set で引く（1 件ずつ当てても一度でも外す行は同じ）。
type EndingCodes = Readonly<{ exact: ReadonlySet<string>; prefixes: ReadonlySet<string> }>;
function endingCodes(scopes: readonly (readonly string[])[]): EndingCodes {
  const exact = new Set<string>(), prefixes = new Set<string>();
  for (const tokens of scopes) for (const token of tokens) {
    const code = parseScopeToken(token)?.[4]; if (code == null) continue;
    exact.add(code); if (code.endsWith("0000")) prefixes.add(code.slice(0, 2));
  }
  return { exact, prefixes };
}
// 報時刻が終了以前の、同じ operation の報の、範囲に当たる区域の 3x の行を外す。外す行が無ければ同じ object を返す。
function endSnapshot(snapshotValue: WeatherCurrentSnapshot, operation: Operation, endedAtMs: number, codes: EndingCodes): WeatherCurrentSnapshot {
  if (snapshotValue.operation !== operation || Date.parse(snapshotValue.source.reportDateTimeRaw) > endedAtMs) return snapshotValue;
  let phenomena: Record<string, JsonValue> | null = null;
  for (const [token, value] of Object.entries(snapshotValue.phenomena)) {
    const code = parseScopeToken(token)?.[4];
    if (code == null || !Array.isArray(value) || !codes.exact.has(code) && !codes.prefixes.has(code.slice(0, 2))) continue;
    const kept = value.filter((row) => !(row != null && typeof row === "object" && !Array.isArray(row) && typeof row.code === "string" && /^3\d$/.test(row.code)));
    if (kept.length !== value.length) (phenomena ??= { ...snapshotValue.phenomena })[token] = kept;
  }
  return phenomena == null ? snapshotValue : { ...snapshotValue, phenomena };
}

// 当てる墓標（同じ operation の VPNO50 で、報時刻がその報以後）の範囲を 1 回の走査で集め、その報の行だけを 1 回で外す（履歴・intents・ownership を読まない）。
function maskSnapshotWithTombstones(state: WeatherCurrentUnitState,
  snapshotValue: WeatherCurrentSnapshot): WeatherCurrentSnapshot {
  const at = Date.parse(snapshotValue.source.reportDateTimeRaw);
  const scopes = state.tombstones.filter((tombstone) => tombstone.operation === snapshotValue.operation && tombstone.source.family === "VPNO50"
    && !(Date.parse(tombstone.source.reportDateTimeRaw) < at)).map((tombstone) => tombstone.affectedScope);
  return scopes.length === 0 ? snapshotValue : endSnapshot(snapshotValue, snapshotValue.operation, Infinity, endingCodes(scopes));
}

function reduceWeatherCurrentMeaning(state: WeatherCurrentUnitState,
  input: Extract<WeatherCurrentInput, { kind: "receive" }>,
  touched: CurrentChange = () => {}): Omit<WeatherCurrentUnitStep, "displayChanges" | "confirmationEvidence"> {
  const validated = validateCandidate(input.material, state);
  if (validated.kind === "rejected") {
    let next = state;
    if (validated.target != null) {
      // 受理（A1）が読めない報時刻は順を作らない（Date.parse は 2 月 30 日も読む）。
      const latest = latestSource(state, validated.target);
      const compared = latest == null || validated.target.reportDateTimeMs == null ? "undecidable" : compareVersion(latest, validated.target.source);
      const order = compared === "undecidable" ? "unknown" : compared;
      next = monitor(state, validated.target, "rejected", validated.reason, order, input.clock.monotonicMs);
    }
    return { state: next, nextDeadline: nextWeatherCurrentDeadline(next),
      decisions: [{ subject: validated.target?.subject ?? "", operation: input.material.operation,
        decision: "rejected", reason: validated.reason }], intents: [], outcomes: [], diagnostics: [validated.diagnostic] };
  }
  const candidate = validated.candidate;
  if (candidate.ignored) return { state, nextDeadline: nextWeatherCurrentDeadline(state),
    decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged", reason: input.material.origin === "recovery" ? "stale" : "noChange" }], // Q-REC-PRECHECK-8 N4: 取り直しでは確認を止めない（owner は noChange を held と読む）
    intents: [], outcomes: [], diagnostics: [] };
  const previous = currentFor(state, candidate);
  const latest = latestSource(state, candidate);
  // P3-VM-AC03・AC04: 系列の版と compareVersion で比べる。older は今どおり monitor の older、同じ版の同じ報は duplicate。同じ時刻の取消は勝ち
  // （作者裁定 2026-10-21 昼）、ほかの同じ時刻の食い違いと比べる時刻の欠けは版を残して monitor の unknown（今の食い違いの扱い）と系列の印。
  const version = stepVersion(latest == null ? null : { version: latest, source: latest, cancelled: latest.infoTypeRaw === "取消" }, markOf(state, candidate),
    candidate.source, () => latest != null && sameReport(state, candidate, latest, previous), candidate.cancelled);
  const missing: DiagnosticDetails[] = version.kind !== "older" && version.kind !== "duplicate" && version.missing ? [{ level: "WARN",
    component: "weather-current", reason: "requiredStructureMissing", unit: "U-W", inputId: candidate.source.inputId }] : [];
  if (version.kind === "duplicate") return { state, nextDeadline: nextWeatherCurrentDeadline(state),
    decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged", reason: "duplicate" }],
    intents: [], outcomes: [], diagnostics: [] };
  if (version.kind !== "adopt" || olderNational(state, candidate, input.material.origin)) { // Q-REC-PRECHECK-8 N3: 取り直しの held は monitor・系列の印・WARN を置かずに noChange（owner の seen.held、4b-1 の unit と同じ）
    const quiet = version.kind === "held" && input.material.origin === "recovery", monitored = quiet ? state : monitor(state, candidate, "unchanged", "stale", version.kind === "held" ? "unknown" : "older", input.clock.monotonicMs);
    const next = version.kind === "held" && !quiet ? withMark(monitored, candidate, version.mark) : monitored;
    return { state: next === state ? state : { ...next, persistence: dirty(state.persistence, input.clock.monotonicMs) },
      nextDeadline: nextWeatherCurrentDeadline(next),
      decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "unchanged", reason: quiet ? "noChange" : "stale" }],
      intents: [], outcomes: [], diagnostics: quiet ? [] : missing };
  }
  const adopted = adoptCandidate(withMark(state, candidate, version.mark), candidate, previous, input, touched);
  return missing.length === 0 ? adopted : { ...adopted, diagnostics: [...adopted.diagnostics, ...missing] };
}

// 採用（P3-VM-AC03 の newer）。終了・取消・容量・current の置き換え。
function adoptCandidate(state: WeatherCurrentUnitState, candidate: Candidate, previous: WeatherCurrentSnapshot | null,
  input: Extract<WeatherCurrentInput, { kind: "receive" }>, touched: CurrentChange): Omit<WeatherCurrentUnitStep, "displayChanges" | "confirmationEvidence"> {
  if (candidate.family === "VPNO50") {
    let next = applyEnding(state, candidate, touched);
    const tombstone: WeatherCurrentTombstone = { subject: candidate.subject, operation: candidate.operation,
      source: candidate.source, affectedScope: candidate.affectedScope };
    next = { ...next,
      tombstones: [...next.tombstones.filter((item) => !(item.subject === candidate.subject
        && item.operation === candidate.operation && scopeContains(candidate.affectedScope, item.affectedScope))), tombstone],
    };
    next = clearMonitoring(next, candidate);
    next = { ...next, persistence: dirty(state.persistence, input.clock.monotonicMs) };
    return { state: next, nextDeadline: nextWeatherCurrentDeadline(next),
      decisions: [{ subject: candidate.subject, operation: candidate.operation,
        decision: "changed", reason: null, change: "semantic", currentEstablished: {
          family: candidate.family, reportDateTimeMs: candidate.reportDateTimeMs!, affectedScope: candidate.affectedScope,
        } }], intents: [],
      outcomes: [{ kind: "accepted", change: "semantic", subjects: [outcome(candidate, "released")] }], diagnostics: [] };
  }

  const history = historyFor(state, candidate.subject, candidate.operation);
  if (candidate.cancelled) {
    const reports = history?.reports ?? [];
    if (previous == null || reports.length === 0)
      return addUnavailable(state, candidate, "historyUnavailable", previous, input.clock.monotonicMs);
    const restored = reports[reports.length - 1];
    let next: WeatherCurrentUnitState = candidate.scope === "national"
      ? { ...state, national: { ...state.national, [candidate.operation]: restored } }
      : { ...state, partials: [...state.partials.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation), restored] };
    next = { ...next, histories: historyWith(next, history, reports.slice(0, -1)),
      tombstones: [...next.tombstones.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation),
        { subject: candidate.subject, operation: candidate.operation, source: candidate.source, affectedScope: candidate.affectedScope }] };
    const masked = maskSnapshotWithTombstones(next, restored);
    touched(previous, masked, candidate.operation, candidate.subject, "cancelled");
    next = candidate.scope === "national"
      ? { ...next, national: { ...next.national, [candidate.operation]: masked } }
      : { ...next, partials: [...next.partials.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation), masked] };
    const ownership = Object.fromEntries(Object.entries(next.ownership)
      .filter(([key, subject]) => subject !== candidate.subject || !key.startsWith(`${candidate.operation}\u0000`)));
    for (const key of owned(masked)) ownership[key] = candidate.subject;
    next = { ...next, ownership, // P3-WN-AC06 (2): 取消は pending を系列では外さない
      persistence: dirty(state.persistence, input.clock.monotonicMs) };
    return { state: next, nextDeadline: nextWeatherCurrentDeadline(next),
      decisions: [{ subject: candidate.subject, operation: candidate.operation,
        decision: "changed", reason: null, change: "semantic", currentEstablished: null }], intents: [],
      outcomes: [{ kind: "accepted", change: "semantic",
        subjects: [outcome({ ...candidate, phenomena: masked.phenomena }, "cancelled", masked.source)] }], diagnostics: [] };
  }

  let working = state;
  let diagnostics: DiagnosticDetails[] = [];
  if (candidate.scope === "partial" && previous == null && state.partials.reduce((sum, item) => sum + ((item.operation === "normal") === (candidate.operation === "normal") ? 1 : 0), 0) >= (candidate.operation === "normal" ? 384 : 64)) {
    const eligible = candidate.operation === "normal" ? [] : [...state.partials].filter((item) => item.operation !== "normal").sort(compareEntry); // P3-UWC-AC01: normal は退去させず容量の unavailable、training・test は合算 64 件の中で最古を退去
    if (eligible.length === 0) return addUnavailable(state, candidate, "capacityExceeded", null, input.clock.monotonicMs);
    touched(eligible[0], null, eligible[0].operation, eligible[0].subject, "evicted");
    working = removeSubjects(state, new Set([eligible[0].subject]), eligible[0].operation);
    diagnostics.push({ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
  }

  // History limits are depths: a full scope pushes out its oldest report (non-normal first) instead of refusing.
  let retained = currentFor(working, candidate), evictedReport: WeatherCurrentSnapshot | null = null;
  if (retained != null) {
    const scoped = working.histories.flatMap((item) => item.reports)
      .filter((item) => item.scope === candidate.scope
        && (candidate.scope === "national" || item.office === candidate.office && item.source.family === candidate.family))
      .sort(compareEntry);
    if (scoped.length >= 2) { // P3-UWC-AC02: 取消で戻せる深さは全国も partial（官署×family）も 2
      const evicted = scoped.find((item) => item.operation !== "normal")
        ?? (candidate.operation === "normal" ? scoped[0] : undefined);
      // Normal protection: training/test over a normal-only history is adopted without keeping its previous version.
      if (evicted == null) retained = null;
      else {
        evictedReport = evicted;
        // Only the entry holding the evicted report is rebuilt; the others keep their references (and byte cache).
        working = { ...working, histories: working.histories.flatMap((item) => {
          if (!item.reports.includes(evicted)) return [item];
          const reports = item.reports.filter((report) => report !== evicted);
          return reports.length === 0 ? [] : [{ ...item, reports }];
        }) };
        // Rotating normal depth is silent like the old ring buffer; only a non-normal eviction is a capacity eviction.
        if (evicted.operation !== "normal")
          diagnostics.push({ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
      }
    }
  }

  const projected = maskSnapshotWithTombstones(working, snapshot(candidate));
  const displaced = candidate.scope === "national" ? working.national[candidate.operation] : null;
  if (displaced != null && displaced.subject !== candidate.subject)
    touched(displaced, null, displaced.operation, displaced.subject, "replaced");
  touched(previous, projected, candidate.operation, candidate.subject, "replaced");
  let next: WeatherCurrentUnitState = candidate.scope === "national"
    ? { ...working, national: { ...working.national, [candidate.operation]: projected } }
    : { ...working, partials: [...working.partials.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation), projected] };
  if (retained != null) {
    const activeHistory = historyFor(next, candidate.subject, candidate.operation);
    next = { ...next, histories: historyWith(next, activeHistory, [...(activeHistory?.reports ?? []), retained]) };
  }
  const ownership = Object.fromEntries(Object.entries(next.ownership)
    .filter(([key, subject]) => subject !== candidate.subject || !key.startsWith(`${candidate.operation}\u0000`)));
  for (const key of owned(projected)) ownership[key] = candidate.subject;
  next = { ...next, ownership, // P3-WN-AC06 (2): 採用は pending を系列では外さない（P3-WN-D-REPLACE を読み替え）
    tombstones: next.tombstones.filter((item) => item.subject !== candidate.subject || item.operation !== candidate.operation),
  };
  next = dropOrphanMark(dropOrphanMark(clearMonitoring(next, candidate), displaced), evictedReport);
  next = { ...next, persistence: dirty(state.persistence, input.clock.monotonicMs) };
  const semantic = previous == null || !isDeepStrictEqual(previous.phenomena, projected.phenomena);
  const change = semantic ? "semantic" as const : "revisionOnly" as const;
  return { state: next, nextDeadline: nextWeatherCurrentDeadline(next),
    decisions: [{ subject: candidate.subject, operation: candidate.operation, decision: "changed", reason: null, change,
      currentEstablished: { family: candidate.family, reportDateTimeMs: candidate.reportDateTimeMs!, affectedScope: candidate.affectedScope } }],
    intents: [], outcomes: [{ kind: "accepted", change,
      subjects: [outcome({ ...candidate, phenomena: projected.phenomena }, previous == null ? "activated" : "updated")] }], diagnostics };
}

// 4b-2 r1（ヘルツ P2）: 取り直しの全国の報は、官署の違う今の全国の現況（版の比べの相手にならない）とも版を比べ、古い本文で置き換えない。無いと、
// 候補の当て直しで基点に入った live の新しい全国の現況（別の官署）を、取り直しの古い VPWS50 が巻き戻す。live は今どおり別の官署の報で置き換える。
// Q-REC-PRECHECK-10 N1（AC07・AC17）: 比べる相手は同じ運用区分の全国の記録（現況・墓標・source のある unavailable、官署を問わない）の最も新しい版。
// 無いと、別の官署の live の全国報が取り消されて現況が空になった後、取り直しの古い全国報が初報として戻る。走査は latestSource と同じ 1 回の O(n)。
function olderNational(state: WeatherCurrentUnitState, candidate: Candidate, origin: Candidate["source"]["origin"]): boolean {
  if (origin !== "recovery" || candidate.scope !== "national" || currentFor(state, candidate) != null) return false;
  const national = (source: ReportRef | null | undefined): source is ReportRef => source?.family === candidate.family;
  const sources = [state.national[candidate.operation]?.source,
    ...state.tombstones.filter((item) => item.operation === candidate.operation).map((item) => item.source),
    ...state.unavailable.filter((item) => item.operation === candidate.operation).map((item) => item.source)].filter(national);
  const latest = sources.reduce<ReportRef | null>((found, item) => found == null || compareVersion(found, item) === "newer" ? item : found, null);
  return latest != null && compareVersion(latest, candidate.source) === "older";
}

function expireIntents(state: WeatherCurrentUnitState, wallTimeMs: number, monotonicMs: number): Readonly<{
  state: WeatherCurrentUnitState;
  expired: readonly NotificationIntent[];
}> {
  const expired = state.intents.filter((item) => item.expiresAt <= wallTimeMs);
  if (expired.length === 0) return { state, expired };
  const ids = new Set(expired.map((item) => item.id));
  return { expired, state: { ...state, intents: state.intents.filter((item) => !ids.has(item.id)),
    persistence: dirty(state.persistence, monotonicMs) } };
}

export {
  WEATHER_FAMILIES,
  WARNING_TYPES,
  dropOrphanMark,
  markOf,
  seriesExists,
  withMark,
  VPNO_TYPE,
  dirty,
  expireIntents,
  nextWeatherCurrentDeadline,
  normalizeScopes,
  parseScopeToken,
  addUnavailable as capacityUnavailable,
  reduceWeatherCurrentMeaning,
  scopeContains,
  validateCandidate as validateWeatherCandidate,
  validScopeSet,
};
export type { Candidate, ScopeTuple, WeatherFamily, CurrentChange };
