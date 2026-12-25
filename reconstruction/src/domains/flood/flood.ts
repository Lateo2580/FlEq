import type { DecodedMaterial, Operation, XmlElement } from "../../../contracts/p1-parser-boundary.types";
import type { DiagnosticDetails, RejectionReason, ReportRef, UnreadableMark } from "../../../contracts/p2-shared-runtime.types";
import type { FloodCriteria, FloodInundationArea, FloodInundationGroup, FloodKindGroup, FloodRiver, FloodStation, FloodUnreadableSite } from "../../../contracts/p3-flood-unit.types";
import { validateSemanticEnvelope } from "../../runtime/shared-runtime"; import { controlDateTimeOf } from "../../contracts-revision/version";
import { unreadableNotes } from "../../units/unreadable"; import { attribute, children, localName, scalar } from "../../decode-material/xml-read";

// P3-UNIT-R-001 の adapter: VXKO50〜89・VXSU50〜59 の本文を Q-ENUM の順で確かめ、候補を項目ごとに組み立てる。

// Q-ENUM.revisionOrder の InfoType の優先（取消 > 訂正 > 発表）。
const INFO_RANK: ReadonlyMap<string, number> = new Map([["発表", 1], ["訂正", 2], ["取消", 3]]);
// Q-ENUM.codeTable。表に無い 2 桁の code は null（解除として数えない、fail-bright）。
const LEVELS: ReadonlyMap<string, 0 | 2 | 3 | 4 | 5> = new Map([["10", 0], ["20", 2], ["21", 2], ["22", 2], ["30", 3], ["31", 3],
  ["40", 4], ["41", 4], ["51", 5], ["53", 5]]);
const SERIES = "水位・流量情報";
// 基準水位の段（P3-C11-STATIONS=A、旧称も引く）。計画高を先に見る（「レベル４計画高水位等」は「レベル４」も含む）。
const CRITERIA: readonly (readonly [keyof FloodCriteria, RegExp])[] = [["level4Plan", /計画高/], ["level4", /レベル４|氾濫危険/],
  ["level3", /レベル３|避難判断/], ["level2", /レベル２|氾濫注意/], ["level1", /レベル１|水防団待機/]];

// I-U-R.bounds（UTF-16 の長さ）と P3-C11-BOUNDS=B の件数、Q-ENUM.identity の ReportRef の長さ。
// 観測所の名前は (code, name) の identity なので切らない。上限を超えた名前の観測所はその観測所だけを捨てる（外部監査 F13、統合担当の決定）。
const BOUNDS = { title: 128, areaName: 64, name: 32, stationName: 48, headline: 256 } as const;
const LIMITS = { reportDateTime: 40, controlDateTime: 40, infoType: 8, eventId: 40, riverCode: 16, stationCode: 20, groups: 16, rivers: 32,
  stations: 20, points: 40, sections: 4, inundationBytes: 32_768, inundationGroups: 2, inundationText: 256 } as const;

const validHeadType = (value: string): boolean => /^(?:VXKO[5-8]\d|VXSU5\d)$/.test(value);
const validEventId = (value: string): boolean => value.length <= LIMITS.eventId && /^[\x21-\x7e]+$/.test(value);
const validSerial = (value: string): boolean => /^\d{1,10}$/.test(value);
// ReportDateTime の raw は A1 の受理と同じ時刻の形（ASCII だけ。保存物の decode も同じ形で確かめる）。
const validReportDateTime = (value: string): boolean => value.length <= LIMITS.reportDateTime
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
// InfoType の raw は trim せずに持ち、比較は trim した値で引く（I-U-R.bounds）。
const infoRankOf = (raw: string): number | undefined => raw.length <= LIMITS.infoType ? INFO_RANK.get(raw.trim()) : undefined;
const validKindCode = (value: string): boolean => /^\d{2}$/.test(value);
const validRiverCode = (value: string): boolean => value.length <= LIMITS.riverCode && /^\d+$/.test(value);
const validStationCode = (value: string): boolean => value.length <= LIMITS.stationCode && /^\d+$/.test(value);
const validTime = (value: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(value);
const validValue = (value: string): boolean => /^-?\d{1,6}(?:\.\d{1,3})?$/.test(value);
const loneSurrogate = (value: string): boolean => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value);
// 名前（areaName・河川名・観測所名・Kind の名前）は制御文字と孤立したサロゲートを拒む（I-U-R.bounds）。
const validName = (value: string): boolean => value !== "" && !/[\u0000-\u001f\u007f]/.test(value) && !loneSurrogate(value);
const levelOf = (code: string): FloodKindGroup["level"] => LEVELS.get(code) ?? null;
// 点のレベルは 0〜5 を数とし、ほかの 1 桁（9 = 未計算）は null（Q-ENUM.codeTable）。
const POINT_LEVELS = [0, 1, 2, 3, 4, 5] as const;
const pointLevel = (raw: string): FloodStation["levels"][number] => POINT_LEVELS.find((level) => String(level) === raw) ?? null;

// ---- XML の読み取り（decode-material/xml-read.ts に集約、P3-XML-READERS-001） ----

// 切り詰めでサロゲートの対を割らない（割ると孤立したサロゲートを decode が拒み、U-R 全体の復元が落ちる）。
function cut(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const head = value.slice(0, limit);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
}

// ---- 候補 ----

type FloodCandidate = Readonly<{
  operation: Operation; headType: string; eventId: string; subject: string; source: ReportRef; reportDateTimeMs: number;
  infoRank: number; cancelled: boolean; title: string; areaName: string; headline: string | null; kinds: readonly FloodKindGroup[];
  times: readonly string[]; stations: readonly FloodStation[]; inundation: readonly FloodInundationGroup[]; truncated: boolean; unreadable: UnreadableMark | null;
  // P3-UM-AC05 (1)（保存しない）: 現況の観測レベルの最大を確定できない版（観測所を丸ごと除いたか、現況のレベル・時刻が読めない）。
  observedUnknown: boolean;
  // P4-NTS-AC15（保存しない）: 「浸水想定地区（氾濫発生情報）」があれば true、「浸水想定地区」だけなら false、どちらも無ければ null。
  overflow: boolean | null;
}>;
// diagnostics は受けた報の読めなかった所（P3-EF-AC13、H51 の B）。
type ParseResult = Readonly<{ kind: "accepted"; candidate: FloodCandidate; diagnostics: readonly DiagnosticDetails[] }>
  | Readonly<{ kind: "rejected"; subject: string; reason: RejectionReason; diagnostic: DiagnosticDetails }>;

// Q-ENUM.priorityRule の順に最初の一 RejectionReason を返す。拒否の subject は EventID を読めた後だけ subject。
function parseFlood(material: DecodedMaterial): ParseResult {
  const common = validateSemanticEnvelope(material);
  if (common.kind === "rejected") return { kind: "rejected", subject: "", reason: common.reason, diagnostic: common.diagnostic };
  const diagnostic = (reason: RejectionReason): DiagnosticDetails => ({ level: "WARN", component: "flood", reason, inputId: material.inputId, unit: "U-R" });
  const reject = (reason: RejectionReason, subject = ""): ParseResult => ({ kind: "rejected", subject, reason, diagnostic: diagnostic(reason) });
  // H51 の B（P3-EF-AC13）: 読めない所は報を断らず、所ごとに WARN を 1 件残す。
  // P3-UM-AC01 (2): 同じ所を印の part にもする（WARN は所ごとに 1 件のまま、part は (site, scope) ごと）。node は読めなかった要素か親。
  type Unreadable = "requiredStructureMissing" | "requiredStructureInvalid";
  const warnings = new Map<string, Unreadable>();
  const notes = unreadableNotes();
  const warn = (site: FloodUnreadableSite, reason: Unreadable, node: XmlElement | null, scope?: string) => {
    if (!warnings.has(site)) warnings.set(site, reason);
    notes.note(site, reason, node, scope);
  };

  // Q-ENUM.identity: Head/EventID（P3-C11-SUBJECTS=A）と Serial（必須）。
  const head = children(material.xml, "Head")[0] ?? null;
  const eventIds = children(head, "EventID");
  const eventId = eventIds.length === 0 ? null : scalar(eventIds[0]);
  if (eventIds.length === 0 || eventIds.length === 1 && eventId === "") return reject("identityMissing");
  if (eventIds.length !== 1 || eventId == null || !validEventId(eventId) || !validHeadType(material.headType)) return reject("identityInvalid");
  const { headType } = material;
  const subject = `${material.operation}/${headType}/${eventId}`;
  // P3-EF-AC13 (5): Serial の欠け・形の外は空にして受ける（新旧に Serial を使わない、K7）。
  let serialRaw = material.serialRaw.trim();
  const serialNode = children(head, "Serial")[0] ?? head;
  if (serialRaw === "") warn("serial", "requiredStructureMissing", serialNode);
  else if (!validSerial(serialRaw)) { warn("serial", "requiredStructureInvalid", serialNode); serialRaw = ""; }
  // 保存する ReportRef の byte の上限（Q-ENUM.identity、C8 の Q-C8-IMPL-AMEND(a)）。
  if (material.reportDateTimeRaw.length > LIMITS.reportDateTime || material.infoTypeRaw.length > LIMITS.infoType) return reject("identityInvalid", subject);

  // 存在を全部確かめてから妥当性を見る（Q-ENUM.priorityRule）。
  let missing = false, invalid = false, truncated = false, observedUnknown = false;
  const bound = (value: string, limit: number): string => {
    if (value.length > limit) truncated = true;
    return cut(value, limit);
  };
  // 1 個の非空 scalar の名前を読む。読めなければ null で、無いか空は欠け、重複・子要素・制御文字は形の外の WARN（H51 の B）。
  const name = (parent: XmlElement | null, tag: string, site: FloodUnreadableSite, scope?: string): string | null => {
    const nodes = children(parent, tag);
    const text = nodes.length === 0 ? null : scalar(nodes[0]);
    if (nodes.length === 0 || text === "") { warn(site, "requiredStructureMissing", parent, scope); return null; }
    if (nodes.length > 1 || text == null || !validName(text)) { warn(site, "requiredStructureInvalid", nodes.length > 1 ? parent : nodes[0], scope); return null; }
    return text;
  };
  const titles = children(head, "Title");
  const titleText = titles.length === 0 ? null : scalar(titles[0]);
  if (titles.length === 0 || titleText === "") missing = true;
  if (titles.length > 1 || titles.length === 1 && titleText == null) invalid = true;
  // Head/InfoType も 1 個の scalar を確かめる（P1 は最初の要素の直下 text だけを読む、C10 の Q-C10-IMPL-AMEND(15)）。
  const infoTypes = children(head, "InfoType");
  const infoTypeText = infoTypes.length === 0 ? null : scalar(infoTypes[0]);
  const infoTypeRaw = material.infoTypeRaw;
  const infoRank = infoTypes.length === 1 && infoTypeText === infoTypeRaw.trim() ? infoRankOf(infoTypeRaw) : undefined;
  if (infoTypes.length === 0 || infoTypeText === "") missing = true;
  else if (infoRank == null) invalid = true;
  const cancelled = infoRank === 3;

  let areaName = "", headline: string | null = null;
  let kinds: FloodKindGroup[] = [], times: string[] = [], stations: FloodStation[] = [], inundation: FloodInundationGroup[] = [], overflow: boolean | null = null;
  // 取消は Body と Headline を読まない（Q-ENUM.familyTable.legalMissing）。
  if (!cancelled) {
    const headlineNode = children(head, "Headline")[0] ?? null;
    const text = children(headlineNode, "Text")[0];
    const textValue = text == null ? null : scalar(text);
    headline = textValue == null || textValue === "" ? null : cut(textValue, BOUNDS.headline);
    const informations = children(headlineNode, "Information");
    const typed = (suffix: string) => informations.filter((node) => attribute(node, "type")?.endsWith(suffix) === true);

    // P3-C11-FACTS=A: 「（予報区域）」か「（発表区間）」の最初の Information の最初の Area/Name。
    const isZone = (node: XmlElement) => /（(?:予報区域|発表区間)）$/.test(attribute(node, "type") ?? "");
    const zone = informations.find(isZone);
    const zoneArea = children(children(children(zone ?? null, "Item")[0] ?? null, "Areas")[0] ?? null, "Area")[0] ?? null;
    const zoneName = children(zoneArea, "Name")[0];
    if (zoneName != null) {
      const value = scalar(zoneName);
      if (value == null || !validName(value)) warn("areaName", "requiredStructureInvalid", zoneName);
      else areaName = bound(value, BOUNDS.areaName);
    }

    // 「（河川）」の Information の Item ごとの group。
    const riverInfos = typed("（河川）");
    if (riverInfos.length > 1) invalid = true;
    // P4-URS-AC04: 見出しの字を知らない節は、節の無い報と分けて印を付ける（河川の節が 1 つでも読めれば付けない）。
    if (riverInfos.length === 0) for (const node of informations)
      if (!/（(?:予報区域|発表区間|府県予報区等)）$/.test(attribute(node, "type") ?? "")) warn("kindName", "requiredStructureInvalid", node);
    const items = children(riverInfos[0] ?? null, "Item");
    if (riverInfos.length === 1 && items.length === 0) missing = true;
    const kindCodes = new Set<string>(), riverCodes = new Set<string>();
    const groups: { group: FloodKindGroup; order: number }[] = [];
    for (const item of items) {
      // Kind・Areas の個数の外も河川は読み続ける（存在の欠落を妥当性より先に返す、Q-ENUM.priorityRule）。
      const kindNodes = children(item, "Kind"), areasNodes = children(item, "Areas");
      if (kindNodes.length !== 1 || areasNodes.length !== 1) invalid = true;
      const codes = children(kindNodes[0] ?? null, "Code");
      const code = codes.length === 0 ? null : scalar(codes[0]);
      const kindName = kindNodes.length === 1 ? name(kindNodes[0], "Name", "kindName", code ?? undefined) : null;
      if (kindNodes.length === 1 && (codes.length === 0 || code === "")) missing = true;
      // 子要素を持つ Code（scalar が null）も報ごと拒む。その group だけを落とすと残りの解除の group で現況を消す（品質レビュー P2）。
      else if (codes.length > 1 || codes.length === 1 && (code == null || !validKindCode(code) || kindCodes.has(code))) invalid = true;
      if (code != null) kindCodes.add(code);
      const rivers: FloodRiver[] = [];
      const areas = children(areasNodes[0] ?? null, "Area");
      if (areasNodes.length === 1 && areas.length === 0) missing = true;
      for (const area of areas) {
        const riverCodeNodes = children(area, "Code");
        const riverCode = riverCodeNodes.length === 0 ? null : scalar(riverCodeNodes[0]);
        const riverName = name(area, "Name", "riverName", riverCode ?? undefined);
        if (riverCodeNodes.length === 0 || riverCode === "") { missing = true; continue; }
        if (riverCodeNodes.length > 1 || riverCode == null || !validRiverCode(riverCode) || riverCodes.has(riverCode)) { invalid = true; continue; }
        riverCodes.add(riverCode);
        // 名前の読めない河川も code で残す（除くと通知の比べの鍵が河川の code から group の code へ替わり、上昇と読んで鳴らす）。
        rivers.push({ code: riverCode, name: riverName == null ? "" : bound(riverName, BOUNDS.name) });
      }
      if (kindNodes.length === 1 && code != null) groups.push({ group: { code, name: bound(kindName ?? "", BOUNDS.name), level: levelOf(code), rivers }, order: groups.length });
    }
    // P4-URS-AC01: 「（河川）」の節が無い報は、予報区域の節の段だけを河川の無い group 1 つで持つ。段を 1 つに決められない報（Head から Code までの
    // どれかが 1 つでないか、表に無い code）は使わない（先頭だけを読むと、後ろにあるレベル 5 を見ずに解除 10 で前の記録の段を消す）。
    const only = (nodes: readonly XmlElement[], tag: string): XmlElement[] => nodes.length === 1 ? children(nodes[0], tag) : [];
    const zones = riverInfos.length === 0 ? only(only(children(material.xml, "Head"), "Headline"), "Information").filter(isZone) : [];
    const zoneKinds = only(only(zones, "Item"), "Kind"), zoneCodes = only(zoneKinds, "Code");
    const zoneCode = zoneCodes.length === 1 ? scalar(zoneCodes[0]) : null, zoneLevel = zoneCode == null ? null : levelOf(zoneCode);
    if (zoneCode != null && zoneLevel != null) {
      groups.push({ group: { code: zoneCode, name: bound(name(zoneKinds[0], "Name", "kindName") ?? "", BOUNDS.name), level: zoneLevel, rivers: [] }, order: 0 });
      truncated = true; // 保存の読み戻しは河川の無い group を truncated の時だけ通す（I-U-R.decode）
    }
    // P3-C11-BOUNDS=B: group は段階の低い方（0、2、…、null は 3 の順位）から、同じ段は電文順の後ろから捨てる。河川は電文順の後ろから。
    const groupRank = (level: FloodKindGroup["level"]) => level ?? 3;
    if (groups.length > LIMITS.groups) truncated = true;
    const keptGroups = groups.length <= LIMITS.groups ? groups : [...groups]
      .sort((left, right) => groupRank(right.group.level) - groupRank(left.group.level) || left.order - right.order)
      .slice(0, LIMITS.groups).sort((left, right) => left.order - right.order);
    let riverBudget: number = LIMITS.rivers;
    kinds = keptGroups.map(({ group }) => {
      const rivers = group.rivers.slice(0, Math.max(riverBudget, 0));
      if (rivers.length < group.rivers.length) truncated = true;
      riverBudget -= rivers.length;
      return rivers.length === group.rivers.length ? group : { ...group, rivers };
    });

    // P3-C11-STATIONS=A: 水位・流量情報の series（times は電文順で i=0 が現況）。
    const body = children(material.xml, "Body")[0] ?? null;
    const seriesInfos = children(body, "MeteorologicalInfos").filter((node) => attribute(node, "type") === SERIES);
    // 観測所の値（series と観測所）は所属だけの一覧で、読めない所は除いて読み続ける（H51 の B、設計メモ §13 の統合担当の読み）。
    // series の part の scope は観測所の Code（読めた所だけ、AC01 (4)）。
    const seriesWarn = (reason: Unreadable, node: XmlElement | null, scope?: string) => warn("series", reason, node, scope);
    // P4-URS-AC04 (5): 水位の節の見出しを知らない報は、観測所の段の比べの相手に前の記録の値を保つ（次の正しい報を上昇と読まない）。
    if (seriesInfos.length === 0) for (const node of children(body, "MeteorologicalInfos"))
      if (!["雨量情報", "氾濫水の予報"].includes(attribute(node, "type") ?? "")) { seriesWarn("requiredStructureInvalid", node); observedUnknown = true; }
    if (seriesInfos.length > 1) seriesWarn("requiredStructureInvalid", body);
    const timeSeries = children(seriesInfos[0] ?? null, "TimeSeriesInfo");
    if (seriesInfos.length === 1 && timeSeries.length === 0) { seriesWarn("requiredStructureMissing", seriesInfos[0]); observedUnknown = true; }
    if (timeSeries.length > 1) seriesWarn("requiredStructureInvalid", seriesInfos[0]);
    const timeIndex = new Map<string, number>();
    const timeDefines = children(timeSeries[0] ?? null, "TimeDefines")[0] ?? null;
    const defines = children(timeDefines, "TimeDefine");
    if (timeSeries.length === 1 && defines.length === 0) { seriesWarn("requiredStructureMissing", timeDefines ?? timeSeries[0]); observedUnknown = true; }
    // 読めない時刻から後は読まない。飛ばして詰めると予測の値が現況（i=0）の位置へ繰り上がり、上昇の通知を作る（H51 の B の位置の意味）。
    // P3-UM-AC08: TimeDefine の part の scope は読めなかった最初の時刻の位置（0 始まり）。
    const timeWarn = (reason: Unreadable, define: XmlElement) => {
      seriesWarn(reason, define, String(times.length));
      if (times.length === 0) observedUnknown = true;
    };
    for (const define of defines) {
      const timeId = attribute(define, "timeId");
      const dateTimes = children(define, "DateTime");
      const dateTime = dateTimes.length === 0 ? null : scalar(dateTimes[0]);
      if (timeId == null || timeId === "" || dateTimes.length === 0 || dateTime === "") { timeWarn("requiredStructureMissing", define); break; }
      if (timeIndex.has(timeId) || dateTimes.length > 1 || dateTime == null || !validTime(dateTime)) { timeWarn("requiredStructureInvalid", define); break; }
      timeIndex.set(timeId, times.length);
      times.push(dateTime);
    }
    if (times.length > LIMITS.points) { truncated = true; times = times.slice(0, LIMITS.points); }

    // seriesの Item は（Station/Code, Station/Name）で引く。Map で 1 回結び付ける（I-U-R.computation）。
    type Series = { discharge: boolean; values: (number | null)[]; levels: FloodStation["levels"][number][] };
    const series = new Map<string, Series>();
    // 観測所の series を丸ごと読めない Item は、その観測所の現況のレベルも読めない（AC05 (1)）。
    const lost = (reason: Unreadable, node: XmlElement, scope?: string) => { seriesWarn(reason, node, scope); observedUnknown = true; };
    for (const item of children(timeSeries[0] ?? null, "Item")) {
      const stationNodes = children(item, "Station");
      if (stationNodes.length !== 1) { lost(stationNodes.length === 0 ? "requiredStructureMissing" : "requiredStructureInvalid", item); continue; }
      const codeNodes = children(stationNodes[0], "Code");
      const code = codeNodes.length === 0 ? null : scalar(codeNodes[0]);
      const scope = code == null || code === "" ? undefined : code;
      const stationName = name(stationNodes[0], "Name", "series", scope);
      if (stationName == null) observedUnknown = true;
      if (codeNodes.length === 0 || code === "") { lost("requiredStructureMissing", stationNodes[0]); continue; }
      if (codeNodes.length > 1 || code == null) { lost("requiredStructureInvalid", stationNodes[0]); continue; }
      const key = `${code}\n${stationName}`;
      if (series.has(key)) seriesWarn("requiredStructureInvalid", item, scope);
      const parts = children(item, "Kind").flatMap((kind) => children(kind, "Property"))
        .flatMap((property) => [...children(property, "WaterLevelPart"), ...children(property, "DischargePart")]);
      if (parts.length !== 1) { lost(parts.length === 0 ? "requiredStructureMissing" : "requiredStructureInvalid", item, scope); continue; }
      const read: Series = { discharge: localName(parts[0]) === "DischargePart", values: times.map(() => null), levels: times.map(() => null) };
      const seen = new Set<string>();
      // AC05 (1): 現況のレベルを確定できないのは、レベルの要素が読めず（時刻の参照が解決できないものを含む）、現況の位置のレベルを
      // 読めなかったときだけ。水位・流量・知らない type の要素だけの不正と、正規の空・9 は含めない（r1 ヘルツ P2-1・P2-3）。
      let levelLost = false, levelRead = false;
      for (const element of children(parts[0])) {
        const type = attribute(element, "type"), refId = attribute(element, "refID");
        const value = scalar(element);
        const at = refId == null ? undefined : timeIndex.get(refId);
        if (type == null || refId == null || value == null || at == null || seen.has(`${refId}\n${type}`)) {
          if (type === "レベル" && (at === 0 || at == null) && !seen.has(`${refId}\n${type}`)) levelLost = true;
          seriesWarn("requiredStructureInvalid", element, scope);
          continue;
        }
        seen.add(`${refId}\n${type}`);
        if (type === "レベル") {
          if (value !== "" && !/^\d$/.test(value)) { seriesWarn("requiredStructureInvalid", element, scope); if (at === 0) levelLost = true; }
          else if (at < read.levels.length) { read.levels[at] = pointLevel(value); if (at === 0) levelRead = true; }
        } else if (type === "水位" || type === "流量") {
          if (value !== "" && !validValue(value)) seriesWarn("requiredStructureInvalid", element, scope);
          else if (at < read.values.length) read.values[at] = value === "" ? null : Number(value);
        } else seriesWarn("requiredStructureInvalid", element, scope);
      }
      if (levelLost && !levelRead) observedUnknown = true;
      if (stationName != null) series.set(key, read);
    }

    // 観測所は HydrometricStationPart から（code, name）で一意に作る。
    const parts = children(body, "AdditionalInfo").flatMap((node) => children(node, "FloodForecastAddition"))
      .flatMap((node) => children(node, "HydrometricStationPart"));
    const riverByName = new Map<string, string>();
    for (const group of kinds) for (const river of group.rivers) if (river.name !== "" && !riverByName.has(river.name)) riverByName.set(river.name, river.code);
    const seenStations = new Set<string>();
    const built: { station: FloodStation; order: number }[] = [];
    for (const part of parts) {
      // 読めない観測所は除き、truncated で一部を出していないことを残す。
      // station の part の scope は観測所の Code（読めた所だけ、AC01 (4)）。
      const drop = (reason: Unreadable, node: XmlElement, scope?: string) => { warn("station", reason, node, scope); truncated = true; observedUnknown = true; };
      const areas = children(part, "Area");
      if (areas.length !== 1) { drop(areas.length === 0 ? "requiredStructureMissing" : "requiredStructureInvalid", part); continue; }
      const codeNodes = children(areas[0], "Code");
      const code = codeNodes.length === 0 ? null : scalar(codeNodes[0]);
      const scope = code == null || code === "" ? undefined : code;
      const stationName = name(areas[0], "Name", "station", scope);
      if (codeNodes.length === 0 || code === "") { drop("requiredStructureMissing", areas[0]); continue; }
      if (codeNodes.length > 1 || code == null || !validStationCode(code) || seenStations.has(`${code}\n${stationName}`)) { drop("requiredStructureInvalid", part, scope); continue; }
      seenStations.add(`${code}\n${stationName}`);
      const criteriaNodes = children(part, "Criteria");
      if (criteriaNodes.length > 1) warn("station", "requiredStructureInvalid", part, scope);
      const criteria: { -readonly [K in keyof FloodCriteria]: number | null } = { level1: null, level2: null, level3: null, level4: null, level4Plan: null };
      let dischargeCriteria = false;
      for (const element of children(criteriaNodes[0] ?? null)) {
        if (localName(element) === "Discharge") dischargeCriteria = true;
        const value = scalar(element);
        if (value == null || value !== "" && !validValue(value)) { warn("station", "requiredStructureInvalid", element, scope); continue; }
        const slot = CRITERIA.find(([, pattern]) => pattern.test(attribute(element, "type") ?? ""))?.[0];
        if (slot != null && criteria[slot] == null && value !== "" && attribute(element, "condition") !== "無効") criteria[slot] = Number(value);
      }
      // riverCodes は ChargeSection（電文順に 4 個まで）の最初の行と同じ名前の、切り捨ての後の河川の code（重複なし）。
      const sections = children(part, "ChargeSection");
      if (sections.length > LIMITS.sections) truncated = true;
      const linked = new Set<string>();
      for (const section of sections.slice(0, LIMITS.sections)) {
        const text = scalar(section);
        const river = text == null ? undefined : riverByName.get(cut(text.split("\n")[0].trim(), BOUNDS.name));
        if (river != null) linked.add(river);
      }
      if (stationName == null) { truncated = true; observedUnknown = true; continue; }
      if (stationName.length > BOUNDS.stationName) { truncated = true; continue; }
      const found = series.get(`${code}\n${stationName}`);
      built.push({ order: built.length, station: { code, name: stationName, riverCodes: [...linked],
        measurement: found?.discharge === true || found == null && dischargeCriteria ? "discharge" : "waterLevel", criteria,
        values: found?.values ?? times.map(() => null), levels: found?.levels ?? times.map(() => null) } });
    }
    // P3-C11-BOUNDS=B: 観測所は現況の観測レベルの低い方（null が最も低い）から、同じ段は電文順の後ろから捨てる。
    const observed = (station: FloodStation) => station.levels[0] ?? -1;
    if (built.length > LIMITS.stations) truncated = true;
    stations = (built.length <= LIMITS.stations ? built : [...built]
      .sort((left, right) => observed(right.station) - observed(left.station) || left.order - right.order)
      .slice(0, LIMITS.stations).sort((left, right) => left.order - right.order)).map((item) => item.station); ({ groups: inundation, overflow } = inundationOf(body));
  }
  if (missing) return reject("requiredStructureMissing", subject);
  if (invalid || infoRank == null || titleText == null) return reject("requiredStructureInvalid", subject);
  return { kind: "accepted", diagnostics: [...warnings.values()].map(diagnostic), candidate: { operation: material.operation, headType, eventId, subject,
    source: { inputId: material.inputId, origin: material.origin, operation: material.operation, family: headType, subject,
      reportDateTimeRaw: material.reportDateTimeRaw, controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw, LIMITS.controlDateTime), serialRaw, infoTypeRaw },
    reportDateTimeMs: common.envelope.reportDateTimeMs, infoRank, cancelled, title: bound(titleText, BOUNDS.title), areaName, headline,
    kinds, times, stations, inundation, truncated, unreadable: notes.mark(material.xml), observedUnknown, overflow } };
}

// P3-RDT-AC04・AC05: 浸水想定地区。種別の字は Kind/Name か Kind/Property/Type（VXSU の地区の Kind には Name が無い、P4-URS-AC05）。
const OVERFLOW_KIND = "浸水想定地区（氾濫発生情報）";
const INUNDATION_KINDS: ReadonlySet<string> = new Set(["浸水想定地区", OVERFLOW_KIND]);
const leafText = (parent: XmlElement | null, name: string): string => {
  const node = children(parent, name)[0];
  return node == null ? "" : scalar(node) ?? "";
};
const encoder = new TextEncoder();
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength;
// 区域は電文順の頭から入れ、入らなくなったら後ろは丸ごと数えるだけにする（字を途中で切ると地区の一覧が欠けても区域が残る）。
// byte は要素ごとの加算（配列の括弧 2、group ごとに区切り 1 と omittedAreaCount の 10 桁の分 9、区域ごとに区切り 1）。
// overflow は上限で落とす前の Kind の字で、Property を全部見て決める（P4-NTS-AC15 (1)(4)）。
function inundationOf(body: XmlElement | null): Readonly<{ groups: FloodInundationGroup[]; overflow: boolean | null }> {
  const groups: (FloodInundationGroup & { areas: FloodInundationArea[]; omittedAreaCount: number })[] = [];
  let used = 2, full = false, overflow: boolean | null = null;
  for (const item of children(body, "Warning").flatMap((warning) => children(warning, "Item"))) {
    const kind = children(item, "Kind")[0] ?? null, properties = children(kind, "Property");
    const property = properties.find((node) => INUNDATION_KINDS.has(leafText(node, "Type"))) ?? properties[0] ?? null;
    const label = leafText(kind, "Name"), kindName = [label, leafText(property, "Type")].find((text) => INUNDATION_KINDS.has(text));
    if (kindName == null) continue;
    overflow = overflow === true || label === OVERFLOW_KIND || properties.some((node) => leafText(node, "Type") === OVERFLOW_KIND);
    const text = leafText(property, "Text");
    const opened = { kindName, text: text.length <= LIMITS.inundationText ? text : `${cut(text, LIMITS.inundationText - 1)}…`,
      areas: [] as FloodInundationArea[], omittedAreaCount: 0 };
    const header = jsonBytes(opened) + 10;
    if (groups.length < LIMITS.inundationGroups && used + header <= LIMITS.inundationBytes) {
      groups.push(opened);
      used += header;
    } else full = true;
    const group = groups.at(-1);
    if (group == null) continue;
    for (const list of children(item, "Areas")) for (const area of children(list, "Area")) {
      const read: FloodInundationArea = { name: leafText(area, "Name"),
        stationCode: (attribute(area, "codeType") ?? attribute(list, "codeType")) === "水位観測所" ? leafText(area, "Code") || null : null,
        prefecture: leafText(area, "Prefecture"), city: leafText(area, "City"), cityCode: leafText(area, "CityCode") || null,
        subCities: leafText(area, "SubCityList") };
      const size = jsonBytes(read) + 1;
      if (full || used + size > LIMITS.inundationBytes) {
        full = true;
        group.omittedAreaCount++;
      } else {
        used += size;
        group.areas.push(read);
      }
    }
  }
  return { groups, overflow };
}

export { BOUNDS, INFO_RANK, LIMITS, cut, infoRankOf, levelOf, loneSurrogate, parseFlood, validEventId, validHeadType, validKindCode, validName,
  validReportDateTime, validRiverCode, validSerial, validStationCode, validTime, validValue };
export type { FloodCandidate };
