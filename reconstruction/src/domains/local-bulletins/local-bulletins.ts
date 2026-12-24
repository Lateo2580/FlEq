import type { DecodedMaterial, Operation, XmlElement } from "../../../contracts/p1-parser-boundary.types";
import type { DiagnosticDetails, RejectionReason, ReportRef, UnreadableMark } from "../../../contracts/p2-shared-runtime.types";
import type {
  LocalBulletinsUnreadableSite, TornadoArea, TornadoAreaLayer, TransientArea, TransientFamily,
} from "../../../contracts/p3-local-bulletins-unit.types";
import { validateSemanticEnvelope } from "../../runtime/shared-runtime";
import { unreadableNotes } from "../../units/unreadable"; import { attribute, blank, children, localName, scalar, text } from "../../decode-material/xml-read";
import { validCode, validHeadline } from "../briefing/briefing";
import { cut, infoRankOf, loneSurrogate, validName, validReportDateTime, validSerial } from "../flood/flood"; import { controlDateTimeOf } from "../../contracts-revision/version";

// P3-UNIT-M-001 の adapter: VPHW50/51・VPFT50・短命の解説情報の本文を Q-ENUM の順で確かめ、候補を項目ごとに組み立てる。
// 値の形の検査（cut・validName・validSerial ほか）は U-R と同じ規則なので domains/flood の export を使い、XML の読み取りは decode-material/xml-read を使う（P3-XML-READERS-001）。

const HOUR = 3_600_000, DAY = 24 * HOUR;
// I-U-M.bounds（UTF-16 の長さ）と P3-C13-BOUNDS=A の件数。
const BOUNDS = { title: 64, headline: 384, name: 24, office: 24, eventId: 64, text: 4_096, nextAdvisory: 512, comment: 1_024, countTime: 40, count: 16 } as const;
const LIMITS = { tornadoAreas: 128, transientAreas: 16, tags: 16, countRows: 32 } as const;

type TornadoHeadType = "VPHW50" | "VPHW51";
type TransientHeadType = "VXSE56" | "VXSE60" | "VZSE40" | "VPAW51" | "VPZI50" | "VPCI50" | "VPZJ51" | "VPCJ51" | "VPFJ51" | "VMCJ53" | "VMCJ54" | "VMCJ55";

// P3-C13-TRANSIENT-FAMILIES=A の表と P3-C13-TRANSIENT-TTL=A の記憶の長さ・P3-C13-BOUNDS=A の件数。
const TRANSIENT_TYPES: readonly TransientHeadType[] = ["VXSE56", "VXSE60", "VZSE40", "VPAW51", "VPZI50", "VPCI50", "VPZJ51", "VPCJ51", "VPFJ51",
  "VMCJ53", "VMCJ54", "VMCJ55"];
const FAMILY_OF: Readonly<Record<TransientHeadType, TransientFamily>> = { VXSE56: "seismicText", VXSE60: "seismicText", VZSE40: "seismicText",
  VPAW51: "earlyWeather", VPZI50: "climateInfo", VPCI50: "climateInfo", VPZJ51: "weatherExplanation", VPCJ51: "weatherExplanation",
  VPFJ51: "weatherExplanation", VMCJ53: "weatherExplanation", VMCJ54: "weatherExplanation", VMCJ55: "weatherExplanation" };
const TRANSIENT_RETAIN: Readonly<Record<TransientFamily, number>> = { seismicText: 36 * HOUR, weatherExplanation: 36 * HOUR, earlyWeather: 7 * DAY,
  climateInfo: 30 * DAY };
const TRANSIENT_LIMIT: Readonly<Record<TransientFamily, number>> = { seismicText: 256, earlyWeather: 128, climateInfo: 128, weatherExplanation: 256 };
const TORNADO_RETAIN = 36 * HOUR, HEAT_RETAIN = 3 * DAY, VISIBLE_TRANSIENT = 3 * HOUR, TORNADO_DEFAULT_VALID = HOUR, HEAT_TARGET_WINDOW = 48 * HOUR;
const TORNADO_LIMIT = 128, HEAT_LIMIT = 256;

const TORNADO_LAYERS: ReadonlyMap<string, TornadoAreaLayer> = new Map([["竜巻注意情報（発表細分）", "announcement"],
  ["竜巻注意情報（一次細分区域等）", "primary"], ["竜巻注意情報（市町村等をまとめた地域等）", "municipalityGroup"],
  ["竜巻注意情報（市町村等）", "municipality"], ["竜巻注意情報（目撃情報あり）", "sighting"]]);
const LAYER_SET: readonly TornadoAreaLayer[] = ["announcement", "primary", "municipalityGroup", "municipality", "sighting"];
const SIGHTED_MARK = "【目撃情報あり】"; const tornadoKeyTitle = (title: string): string => title.replace(/（竜巻(?:注意|目撃)）$/, ""); // 竜巻の鍵の題（P3-LTK-AC01 (1)、末尾を 1 回だけ除く）。parser と codec が同じ規則で鍵を作るため 1 つに置く

const validOffice = (value: string): boolean => value.length <= BOUNDS.office && validName(value);
// 系列は weatherExplanation の 6 型が EventID の全体（枝番の報は単独の情報、P4-UM-BRANCH-001）、ほかの transient が EventID の最初の「_」より前（P3-C13-TRANSIENT-FAMILIES=A）。
const validSeries = (value: string): boolean => value.length <= BOUNDS.eventId && !value.includes("_") && validName(value);
const validEventId = (value: string): boolean => value.length <= BOUNDS.eventId && !value.startsWith("_") && validName(value);
const validKeyTitle = (value: string): boolean => value.length <= BOUNDS.title && validName(value);

// 熱中症の対象日（P3-C13-HEAT-EXPIRY=A）: JST の日付と、その日の終わり（翌日 0 時）。
const JST = 9 * HOUR;
const jstDate = (ms: number): string => new Date(ms + JST).toISOString().slice(0, 10);
const jstDayEnd = (ms: number): number => (Math.floor((ms + JST) / DAY) + 1) * DAY - JST;
const dateEnd = (date: string): number | null => {
  const start = Date.parse(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(start) && new Date(start).toISOString().startsWith(date) ? start + DAY - JST : null;
};

// ---- XML の読み取り（decode-material/xml-read.ts に集約、P3-XML-READERS-001） ----

// ---- 候補 ----

type Base = Readonly<{
  operation: Operation; subject: string; source: ReportRef; reportDateTimeMs: number; infoRank: number; cancelled: boolean;
  title: string; headline: string; editorialOffice: string; truncated: boolean; unreadable: UnreadableMark | null;
}>;
type TornadoCandidate = Base & Readonly<{
  slice: "tornado"; headType: TornadoHeadType;
  // 区域が全部「なし」の通常の解除（P3-C13-TORNADO-FACTS）。
  release: boolean; sighted: boolean; areas: readonly TornadoArea[];
  // ValidDateTime の値（通知の「有効期限」に電文の値を出す）と、通知の「発表中 N地域」の数（切る前の最も細かい層）。
  // noticeUnread はその層の区域のうち読めなかった数（P3-UM-AC06、作者裁定 2026-10-26 夜の B）。
  validMs: number | null; noticeAreas: number; noticeUnread: number;
}>;
type HeatCandidate = Base & Readonly<{ slice: "heat"; headType: "VPFT50"; targetDate: string; areaName: string | null; activeUntil: number }>;
type TransientCandidate = Base & Readonly<{
  slice: "transient"; headType: TransientHeadType; family: TransientFamily; areas: readonly TransientArea[]; tags: readonly string[]; body: Extract<import("../../../contracts/p3-local-bulletins-unit.types").TransientCurrent, Readonly<{ effective: "active" }>>["body"];
}>;
type LocalBulletinsCandidate = TornadoCandidate | HeatCandidate | TransientCandidate;
// diagnostics は受けた報の読めなかった所（P3-EF-AC13、H51 の B）。
type ParseResult = Readonly<{ kind: "accepted"; candidate: LocalBulletinsCandidate; diagnostics: readonly DiagnosticDetails[] }>
  | Readonly<{ kind: "rejected"; subject: string; reason: RejectionReason; diagnostic: DiagnosticDetails }>;

type Named = Readonly<{ state: "ok" | "missing" | "invalid"; value: string }>;
// 1 個の非空 scalar。無いか空は missing、重複・子要素は invalid。
function one(parent: XmlElement | null, tag: string): Named {
  const nodes = children(parent, tag);
  const text = nodes.length === 0 ? null : scalar(nodes[0]);
  if (nodes.length === 0 || text === "") return { state: "missing", value: "" };
  return nodes.length > 1 || text == null ? { state: "invalid", value: "" } : { state: "ok", value: text };
}
const AREA_LAYER_ORDER = ["municipality", "municipalityGroup", "primary", "announcement"] as const;

// Q-ENUM.priorityRule の順に最初の一 RejectionReason を返す。拒否の subject は identity を読めた後だけ subject。
function parseLocalBulletins(material: DecodedMaterial): ParseResult {
  const common = validateSemanticEnvelope(material);
  if (common.kind === "rejected") return { kind: "rejected", subject: "", reason: common.reason, diagnostic: common.diagnostic };
  const diagnostic = (reason: RejectionReason): DiagnosticDetails => ({ level: "WARN", component: "localBulletins", reason, inputId: material.inputId, unit: "U-M" });
  const reject = (reason: RejectionReason, subject = ""): ParseResult => ({ kind: "rejected", subject, reason, diagnostic: diagnostic(reason) });
  // H51 の B（P3-EF-AC13）: 読めない所は報を断らず、所ごとに WARN を 1 件残す。
  // P3-UM-AC01 (2): 同じ所を印の part にもする（WARN は所ごとに 1 件のまま、part は (site, scope) ごと）。node は読めなかった要素か親。
  const warnings = new Map<string, "requiredStructureMissing" | "requiredStructureInvalid">();
  const notes = unreadableNotes();
  const warn = (site: LocalBulletinsUnreadableSite, reason: "requiredStructureMissing" | "requiredStructureInvalid", node: XmlElement | null, scope?: string) => {
    if (!warnings.has(site)) warnings.set(site, reason);
    notes.note(site, reason, node, scope);
  };

  const headType = material.headType;
  const tornadoType: TornadoHeadType | null = headType === "VPHW50" || headType === "VPHW51" ? headType : null;
  const transientType = TRANSIENT_TYPES.find((item) => item === headType) ?? null;
  if (tornadoType == null && headType !== "VPFT50" && transientType == null) return reject("identityInvalid");
  const head = children(material.xml, "Head")[0] ?? null;
  const control = children(material.xml, "Control")[0] ?? null;
  const operation = material.operation;

  // ---- identity（存在 → 妥当性）。竜巻は官署＋Head/Title、VPAW51 は TargetArea の code＋Head/Title、熱中症とほかは EventID ----
  const keyTitle = one(head, "Title");
  const eventId = one(head, "EventID");
  const office = one(control, "EditorialOffice");
  const targetArea = children(children(material.xml, "Body")[0] ?? null, "TargetArea");
  const targetCode = one(targetArea[0] ?? null, "Code");
  let subject = "", series = "";
  if (tornadoType != null || transientType === "VPAW51") {
    if (tornadoType != null && office.state === "missing" || keyTitle.state === "missing" || transientType === "VPAW51" && targetCode.state === "missing")
      return reject("identityMissing");
    if (tornadoType != null && (office.state === "invalid" || office.state === "ok" && (!validOffice(office.value) || office.value.includes("/")))
      || keyTitle.state === "invalid" || keyTitle.state === "ok" && !validKeyTitle(keyTitle.value)
      || transientType === "VPAW51" && (targetArea.length !== 1 || targetCode.state === "invalid" || targetCode.state === "ok" && !validCode(targetCode.value)))
      return reject("identityInvalid");
    if (tornadoType != null && office.state === "ok" && keyTitle.state === "ok") { const key = tornadoKeyTitle(keyTitle.value); if (key === "") return reject("identityInvalid"); subject = `${operation}/tornado/${office.value}/${key}`; }
    else if (targetCode.state === "ok" && keyTitle.state === "ok") subject = `${operation}/VPAW51/${targetCode.value}/${keyTitle.value}`;
  } else {
    if (eventId.state === "missing") return reject("identityMissing");
    if (eventId.state === "invalid" || eventId.state === "ok" && !validEventId(eventId.value)) return reject("identityInvalid");
    if (eventId.state === "ok") {
      series = transientType == null || FAMILY_OF[transientType] === "weatherExplanation" ? eventId.value : eventId.value.split("_")[0];
      subject = `${operation}/${headType}/${series}`;
    }
  }
  if (subject === "") return reject("identityInvalid");
  // Serial は任意で、あれば 10 桁以下の数字列。形の外は空にして受ける（P3-EF-AC13 (5)、新旧に Serial を使わない K7）。
  let serialRaw = material.serialRaw.trim();
  if (serialRaw !== "" && !validSerial(serialRaw)) { warn("serial", "requiredStructureInvalid", children(head, "Serial")[0] ?? head); serialRaw = ""; }
  // 保存する ReportRef の byte の上限（Q-ENUM.identity）。
  if (!validReportDateTime(material.reportDateTimeRaw) || material.infoTypeRaw.length > 8) return reject("identityInvalid", subject);

  // ---- 必須構造（存在を全部確かめてから妥当性を見る） ----
  let missing = false, invalid = false, truncated = false;
  const bound = (value: string, limit: number): string => {
    if (value.length > limit) truncated = true;
    return cut(value, limit);
  };
  const name = (found: Named): string | null => {
    if (found.state === "missing") missing = true;
    else if (found.state === "invalid") invalid = true;
    else if (!validName(found.value)) invalid = true;
    else return found.value;
    return null;
  };
  const title = name(keyTitle);
  const infoTypes = children(head, "InfoType");
  const infoTypeText = infoTypes.length === 0 ? null : scalar(infoTypes[0]);
  const infoRank = infoTypes.length === 1 && infoTypeText === material.infoTypeRaw.trim() ? infoRankOf(material.infoTypeRaw) : undefined;
  if (infoTypes.length === 0 || infoTypeText === "") missing = true;
  else if (infoRank == null) invalid = true;
  const cancelled = infoRank === 3;
  // Control/EditorialOffice は取消でも有無と形を確かめる。竜巻は identity で確かめ済み。ほかは表示だけなので読めなければ空（H51 の B）。
  let editorialOffice = "";
  if (tornadoType == null) {
    const officeNode = children(control, "EditorialOffice")[0] ?? control;
    if (office.state === "missing") warn("editorialOffice", "requiredStructureMissing", officeNode);
    else if (office.state === "invalid" || !validOffice(office.value)) warn("editorialOffice", "requiredStructureInvalid", officeNode);
    else editorialOffice = office.value;
  } else if (office.state === "ok") editorialOffice = office.value;

  const base = { operation, subject, source: { inputId: material.inputId, origin: material.origin, operation, family: material.headType, subject,
    reportDateTimeRaw: material.reportDateTimeRaw, controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw), serialRaw, infoTypeRaw: material.infoTypeRaw }, reportDateTimeMs: common.envelope.reportDateTimeMs,
    infoRank: infoRank ?? 0, cancelled };
  const reportMs = common.envelope.reportDateTimeMs;
  // 取消は Headline・Body を読まない。
  let headline = "", headlineRaw = "";
  const headlines = children(head, "Headline");
  // 竜巻の非取消は Head/Headline を持つ（Q-ENUM.familyTable）。見出しは表示だけで、区域は Body/Warning からも読めるので、読めなければ空（H51 の B）。
  if (!cancelled && tornadoType != null && headlines.length === 0) warn("headline", "requiredStructureMissing", head);
  if (!cancelled) {
    const texts = children(headlines[0] ?? null, "Text");
    const text = texts.length === 0 ? "" : scalar(texts[0]);
    if (headlines.length > 1 || texts.length > 1 || text == null || !validHeadline(text))
      warn("headline", "requiredStructureInvalid", headlines.length === 1 ? headlines[0] : head);
    else {
      headlineRaw = text; headline = bound(text, BOUNDS.headline);
      // P4-URS-AC06: 目撃の有無は見出し文でも決めるので、見出し文だけが無い・空の竜巻の報は読めない所にする。
      if (tornadoType != null && headlines.length === 1 && text === "") warn("headline", "requiredStructureMissing", headlines[0]);
    }
  }
  const finish = (candidate: LocalBulletinsCandidate): ParseResult => missing ? reject("requiredStructureMissing", subject)
    : invalid || title == null || infoRank == null ? reject("requiredStructureInvalid", subject)
    : { kind: "accepted", candidate, diagnostics: [...warnings.values()].map(diagnostic) };
  const titleText = title ?? "";
  // truncated は最後の finish の時点の値（Title の切り詰めを先に評価する）。
  const shared = () => { const cutTitle = bound(titleText, BOUNDS.title);
    return { ...base, title: cutTitle, headline, editorialOffice, truncated, unreadable: notes.mark(material.xml) }; };

  // 区域の Code は数字だけ 8 byte 以下（切らない）、Name は 24 単位に切る。
  // 欠落は竜巻なら必須の欠落、transient なら区域の欠落（合法、Q-ENUM.familyTable）。形の外は invalid。
  const areaOf = (parent: XmlElement | null, optional = false): TransientArea | null => {
    const code = one(parent, "Code"), label = one(parent, "Name");
    if (code.state === "missing" || label.state === "missing") { missing ||= !optional; return null; }
    // 区域は所属だけの一覧で、形の外の区域は除いて truncated にする（H51 の B）。
    if (code.state === "invalid" || !validCode(code.value) || label.state === "invalid" || !validName(label.value)) {
      // part の scope は読めた区域の Code（AC01 (4)）。
      warn("area", "requiredStructureInvalid", parent, code.state === "ok" && validCode(code.value) ? code.value : undefined);
      truncated = true;
      return null;
    }
    return { code: code.value, name: label.value };
  };

  if (tornadoType != null) {
    let release = false, sighted = false, validMs: number | null = null, noticeAreas = 0, noticeUnread = 0;
    let areas: TornadoArea[] = [];
    if (!cancelled) {
      const valids = children(head, "ValidDateTime");
      const validText = valids.length === 0 ? "" : scalar(valids[0]);
      // P3-EF-AC13 (7): 読めない ValidDateTime は WARN を出し、ValidDateTime の無い報と同じに受ける（H51）。
      if (valids.length > 1 || validText == null || validText !== "" && !validReportDateTime(validText))
        warn("validDateTime", "requiredStructureInvalid", valids.length === 1 ? valids[0] : head);
      else if (validText !== "") validMs = Date.parse(validText);
      // Item の読み取り。Kind は 1 個以上（各 Kind の Name・Code は 0 か 1 個の scalar）。Kind/Code が「0」か Kind/Name が「なし」ならなし。
      const itemActive = (item: XmlElement): boolean => {
        const kinds = children(item, "Kind");
        if (kinds.length === 0) invalid = true;
        let active = false;
        for (const kind of kinds) {
          const names = children(kind, "Name"), codes = children(kind, "Code");
          const nameText = names.length === 0 ? null : scalar(names[0]), codeText = codes.length === 0 ? null : scalar(codes[0]);
          if (names.length > 1 || codes.length > 1 || names.length === 1 && nameText == null || codes.length === 1 && codeText == null) invalid = true;
          if (codeText !== "0" && nameText !== "なし") active = true;
        }
        return active;
      };
      // total は読めない区域も含めた区域の数（通知の地域数は切る前の最も細かい層。読めない区域を除いて層が替わらないように、H51 の B）。
      type Entry = Readonly<{ layer: TornadoAreaLayer | null; active: boolean; places: readonly TransientArea[]; total: number }>;
      const entries: Entry[] = [];
      const typed = (nodes: readonly XmlElement[]) => nodes.filter((node) => (attribute(node, "type") ?? "").startsWith("竜巻注意情報（"));
      const sections = children(headlines[0] ?? null, "Information"), informations = typed(sections);
      // P4-URS-AC04: 層ごとの節なので、ほかの層が読めていても、見出しの字を知らない節に印を付ける。
      for (const node of sections) if (!TORNADO_LAYERS.has(attribute(node, "type") ?? "")) warn("area", "requiredStructureInvalid", node);
      for (const information of informations) {
        const layer = TORNADO_LAYERS.get(attribute(information, "type") ?? "") ?? null;
        for (const item of children(information, "Item")) {
          const areaNodes = children(item, "Areas");
          if (areaNodes.length > 1) invalid = true;
          const nodes = children(areaNodes[0] ?? null, "Area");
          const places = nodes.flatMap((node) => { const place = areaOf(node); return place == null ? [] : [place]; });
          entries.push({ layer, active: itemActive(item), places, total: nodes.length });
        }
      }
      // Headline に竜巻の Information が無い報だけ Body/Warning を読む。
      if (informations.length === 0) {
        const bodies = children(material.xml, "Body");
        if (bodies.length > 1) invalid = true;
        for (const warning of typed(children(bodies[0] ?? null, "Warning"))) {
          const layer = TORNADO_LAYERS.get(attribute(warning, "type") ?? "") ?? null;
          for (const item of children(warning, "Item")) {
            const nodes = children(item, "Area");
            // Area が無い Item は区域を出さない（拒否しない、P3-C13-TORNADO-FACTS の fail-bright）。Area の形の外は invalid。
            if (nodes.length > 1) invalid = true;
            const place = nodes.length === 1 ? areaOf(nodes[0]) : null;
            entries.push({ layer, active: itemActive(item), places: place == null ? [] : [place], total: nodes.length === 1 ? 1 : 0 });
          }
        }
      }
      if (entries.length === 0) missing = true;
      const active = entries.some((entry) => entry.active);
      release = !active;
      if (active && validMs != null && validMs <= reportMs) { warn("validDateTime", "requiredStructureInvalid", children(head, "ValidDateTime")[0] ?? head); validMs = null; }
      if (active) {
        const counts = new Map<TornadoAreaLayer, number>(), unread = new Map<TornadoAreaLayer, number>();
        for (const entry of entries) {
          if (!entry.active) continue;
          if (entry.layer == null) { if (entry.places.length !== 0) truncated = true; continue; }
          counts.set(entry.layer, (counts.get(entry.layer) ?? 0) + entry.total);
          unread.set(entry.layer, (unread.get(entry.layer) ?? 0) + entry.total - entry.places.length);
          for (const place of entry.places) areas.push({ layer: entry.layer, code: place.code, name: bound(place.name, BOUNDS.name) });
          if (entry.layer === "sighting" && entry.places.length !== 0) sighted = true;
        }
        if (areas.length === 0) truncated = true;
        const layer = AREA_LAYER_ORDER.find((item) => (counts.get(item) ?? 0) > 0);
        noticeAreas = layer == null ? 0 : counts.get(layer)!;
        noticeUnread = layer == null ? 0 : unread.get(layer) ?? 0;
        if (areas.length > LIMITS.tornadoAreas) { truncated = true; areas = areas.slice(0, LIMITS.tornadoAreas); }
        sighted = sighted || headlineRaw.startsWith(SIGHTED_MARK) || titleText.endsWith("（竜巻目撃）"); // 題の末尾は P4-URS-AC06 (2)
      }
    }
    return finish({ ...shared(), slice: "tornado", headType: tornadoType, release, sighted, areas: release || cancelled ? [] : areas, validMs, noticeAreas,
      noticeUnread });
  }

  if (headType === "VPFT50") {
    let targetDate = "", activeUntil = 0;
    if (!cancelled) {
      // 対象日は Head/TargetDateTime の JST の日付（P3-C13-HEAT-EXPIRY=A）。受信時刻で補わない。Body は読まず、形も確かめない。
      const targets = children(head, "TargetDateTime");
      const text = targets.length === 0 ? "" : scalar(targets[0]);
      if (targets.length === 0 || text === "") missing = true;
      else if (targets.length > 1 || text == null || !validReportDateTime(text)) invalid = true;
      else {
        const target = Date.parse(text);
        activeUntil = jstDayEnd(target);
        targetDate = jstDate(target);
        if (activeUntil <= reportMs || activeUntil > reportMs + HEAT_TARGET_WINDOW) invalid = true;
      }
    }
    // 地域名は切り詰める前の Title の「熱中症警戒アラート」の前の部分（引けなければ null。特別警戒は持たない、P3-C13-HEAT-SPECIAL=A）。
    const at = titleText.indexOf("熱中症警戒アラート");
    const area = at < 0 ? "" : titleText.slice(0, at).trim();
    // 切り詰め（truncated を立てる）を shared() の評価より先に済ませる。
    const areaName = area === "" ? null : bound(area, BOUNDS.name);
    return finish({ ...shared(), slice: "heat", headType: "VPFT50", targetDate, areaName, activeUntil });
  }

  // transient
  if (transientType == null) return reject("identityInvalid", subject);
  const family = FAMILY_OF[transientType];
  let areas: TransientArea[] = [];
  const tags: string[] = [];
  if (!cancelled) {
    // 区域は Head/Headline の Information の Item の Areas/Area、無ければ Body/TargetArea。tag は weatherExplanation の「情報タグ」の Condition。
    const fromHeadline: TransientArea[] = [];
    let unreadable = 0;
    for (const information of children(headlines[0] ?? null, "Information"))
      for (const item of children(information, "Item")) {
        const areaNodes = children(item, "Areas");
        if (areaNodes.length > 1) warn("area", "requiredStructureInvalid", item);
        for (const node of children(areaNodes[0] ?? null, "Area")) {
          const place = areaOf(node, true);
          if (place != null) fromHeadline.push(place);
          else if (one(node, "Code").state !== "missing" && one(node, "Name").state !== "missing") unreadable++;
        }
        if (family !== "weatherExplanation") continue;
        for (const kind of children(item, "Kind")) {
          const names = children(kind, "Name");
          if (names.length !== 1 || scalar(names[0]) !== "情報タグ") continue;
          for (const condition of children(kind, "Condition")) {
            const text = scalar(condition);
            // 読めない tag は除く（H51 の B）。
            if (text == null || /[\u0000-\u0008\u000e-\u001f\u007f]/.test(text) || loneSurrogate(text)) { warn("tag", "requiredStructureInvalid", condition); continue; }
            for (const word of text.split(/\s+/)) if (word !== "") tags.push(word);
          }
        }
      }
    // Body/TargetArea は Headline に読める区域が無い報だけ。Code と Name のそろった形の外の区域で除いた報は替えない（H51 の B）。
    const fallback = fromHeadline.length === 0 && unreadable === 0 && targetArea.length === 1 ? areaOf(targetArea[0], true) : null;
    const found = fromHeadline.length !== 0 ? fromHeadline : fallback == null ? [] : [fallback];
    if (found.length > LIMITS.transientAreas) truncated = true;
    areas = found.slice(0, LIMITS.transientAreas).map((place) => ({ code: place.code, name: bound(place.name, BOUNDS.name) }));
  }
  if (tags.length > LIMITS.tags) truncated = true;
  const kept = tags.slice(0, LIMITS.tags).map((word) => bound(word, BOUNDS.name));
  // P4-QCT-AC01（作者裁定 P4-QCT-D-BODY-FIELDS=B）: 地震の解説の取消でない報だけ本文を読み、回数の表は VXSE60 だけ読む。読めない所で報を断らず、
  // 印も WARN も足さない。切り詰めは shared() の評価より先に済ませる（shared() がその時点の truncated を読む）。
  let body: TransientCandidate["body"] = null;
  if (family === "seismicText" && !cancelled) {
    const content = children(material.xml, "Body")[0] ?? null;
    const words = (value: string | null, limit: number): string | null => { const found = blank(value); return found == null ? null : bound(found, limit); };
    // 回数の表の欄は切らずに null にする（途中で切ると別の区分・時刻・回数・注記に読める、P4-QCT-AC01 (6) (c)）。無い・空・子要素は truncated を立てない。
    const field = (value: string | null, limit: number): string | null => {
      const found = blank(value);
      if (found == null) return null;
      if (validName(found) && found.length <= limit) return found;
      truncated = true;
      return null;
    };
    const HOURLY = "１時間地震回数";
    // P4-QCT-D-COUNT-ROWS=A: 溢れたら 1 時間の行でない行を文書の前から先に取り、残りの枠に 1 時間の行を文書の後ろの側から取る（文書の順のまま）。
    // Item を 1 回だけ走査し、1 時間でない行は先頭の 32 行、1 時間の行は末尾の 32 行だけを位置つきで持つ（追加の memory は Item の数に依らない）。
    type Placed = Readonly<{ at: number; row: NonNullable<TransientCandidate["body"]>["counts"][number] }>;
    const leading: Placed[] = [], trailing: Placed[] = [];
    let total = 0;
    const table = transientType === "VXSE60" ? children(content, "EarthquakeCount")[0] ?? null : null;
    for (const item of table?.children ?? []) {
      if (item.kind !== "element" || localName(item) !== "Item") continue;
      const type = field(attribute(item, "type"), BOUNDS.name);
      const row = { type, startTime: field(text(item, "StartTime"), BOUNDS.countTime), endTime: field(text(item, "EndTime"), BOUNDS.countTime),
        number: field(text(item, "Number"), BOUNDS.count), feltNumber: field(text(item, "FeltNumber"), BOUNDS.count), condition: field(text(item, "Condition"), BOUNDS.name) };
      if (type !== HOURLY) { if (leading.length < LIMITS.countRows) leading.push({ at: total, row }); }
      else if (trailing.push({ at: total, row }) > LIMITS.countRows) trailing.shift();
      total++;
    }
    if (total > LIMITS.countRows) truncated = true;
    const hourly = trailing.slice(trailing.length - Math.min(trailing.length, LIMITS.countRows - leading.length));
    const counts = [...leading, ...hourly].sort((left, right) => left.at - right.at).map((placed) => placed.row);
    body = { text: words(text(content, "Text"), BOUNDS.text), nextAdvisory: words(text(content, "NextAdvisory"), BOUNDS.nextAdvisory),
      comment: words(text(children(content, "Comments")[0] ?? null, "FreeFormComment"), BOUNDS.comment), counts };
  }
  return finish({ ...shared(), slice: "transient", headType: transientType, family, areas, tags: kept, body });
}

export {
  BOUNDS, FAMILY_OF, HEAT_LIMIT, HEAT_RETAIN, HEAT_TARGET_WINDOW, HOUR, JST, LAYER_SET, LIMITS, TORNADO_DEFAULT_VALID, TORNADO_LIMIT, TORNADO_RETAIN,
  TRANSIENT_LIMIT, TRANSIENT_RETAIN, TRANSIENT_TYPES, VISIBLE_TRANSIENT, dateEnd, parseLocalBulletins, tornadoKeyTitle, validEventId, validKeyTitle,
  validOffice, validSeries,
};
export type { HeatCandidate, LocalBulletinsCandidate, TornadoCandidate, TransientCandidate, TransientHeadType };
