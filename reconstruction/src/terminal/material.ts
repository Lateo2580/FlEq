import type { DecodedMaterial, ParserMailboxItem, ParserMailboxResult, XmlElement } from "../../contracts/p1-parser-boundary.types";
import type { RuntimePublishedOutcome, RuntimeUnitId, RuntimeUnitStates } from "../../contracts/p2-shared-runtime.types";
import type {
  TerminalBandLevel, TerminalGist, TerminalHead, TerminalHypocenter, TerminalIntensityArea, TerminalReport, TerminalTsunamiArea, TerminalTsunamiStation, TerminalValue,
} from "../../contracts/p3-terminal-output.types"; import type { TsunamiAreaClass } from "../../contracts/p3-tsunami-unit.types"; import type { SeismicIntensityValue } from "../../contracts/p3-seismic-unit.types";
import { attribute, children, first, leafValue, localName, scalar, text } from "../decode-material/xml-read";
import { cut, levelOf as floodLevel, parseFlood, validReportDateTime } from "../domains/flood/flood"; import { AREA_RANK, KIND_CLASS, kindCodeOf, parseTsunami } from "../domains/tsunami/tsunami"; import { WARNING_TYPES } from "../domains/weather-current/weather-current";
import { levelOf as landslideLevel, parseLandslide } from "../domains/landslide/landslide"; import { BOUNDS, LIMITS, halfWidth, parseTyphoon } from "../domains/typhoon/typhoon";
import { parseLocalBulletins } from "../domains/local-bulletins/local-bulletins"; import { parseNankai } from "../domains/nankai/nankai"; import { REPORT_TIME_LIMIT, parseSeismic, safetyRank } from "../domains/seismic/seismic"; import { parseVolcano } from "../domains/volcano/volcano"; import { inspect } from "../domains/weather-timeseries/weather-timeseries";
import { kindOf, parseBriefing } from "../domains/briefing/briefing"; import { classifyHeadType } from "../runtime/unit-coverage"; import { controlDateTimeOf } from "../contracts-revision/version"; import { areaEntry, areaKeys } from "../units/weather-current/weather-current-public"; import { ADDITION_SITE, UNREAD_TEXT } from "../units/unreadable";

// P3-TO-AC01 (3)・RES-02: 端末の材料を owner の worker で 1 報に 1 回だけ作る。XML の生の文字を写すだけで、整形は端末の側。
// 件数の上限は細分区域 188・津波予報区 66・観測点 1,024 の上に置く（RES-02）。無いと 1 報の材料が publisher の列を埋める。VPWP50 の riskRows はこの件数の上限の外で、十の位 4・5 の名前とどの段階の時間帯の帯も数で切らず（P3-TL19-D-CAP=A）、1 報の材料は電文の大きさに比例して ingress の 8 MiB で縛られ、端末の列の 1 単位の限りは QUEUE_BYTES の 1 MiB だけ（P3-TL19-AC04）。
const AREA_LIMIT = 256, STATION_LIMIT = 1024, TEXT_LIMIT = 4096;
// P4-TLT-RES-02: 列の見積もりに数えない値（uncounted）の字の長さと、1 報の地震の数。
const UNCOUNTED_TEXT = 64, QUAKE_LIMIT = 4;

type Budget = { left: number; omitted: number };

// RES-02: 文字列は 4,096 字まで（越えた分は … にし、omitted には数えない）。
function clip(value: string | null, limit = TEXT_LIMIT): string | null {
  return value == null || value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}
const read = (parent: XmlElement | null, name: string, limit = TEXT_LIMIT): string | null => clip(text(parent, name), limit);
const take = (budget: Budget): boolean => {
  if (budget.left > 0) { budget.left -= 1; return true; }
  budget.omitted += 1;
  return false;
};

function value(node: XmlElement | null, limit = TEXT_LIMIT): TerminalValue | null {
  return node == null ? null : { raw: clip(scalar(node), limit) ?? "",
    description: clip(attribute(node, "description"), limit), condition: clip(attribute(node, "condition"), limit) };
}

function head(material: DecodedMaterial): TerminalHead {
  const control = first(material.xml, "Control"), heading = first(material.xml, "Head");
  return {
    headType: material.headType, controlTitle: read(control, "Title"), title: read(heading, "Title"),
    headline: read(first(heading, "Headline"), "Text"), reportDateTimeRaw: read(heading, "ReportDateTime"), controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw),
    // P3-TL5-AC01: 門（tideOnly）と同じ値を読む。x:InfoType を混ぜた電文で、門は発表と読み、表示が取消になって満潮の表が消えた。
    infoType: clip(material.infoTypeRaw.trim()),
    status: read(control, "Status"), operation: material.operation, eventId: read(heading, "EventID"), serial: read(heading, "Serial"),
    publishingOffice: read(control, "PublishingOffice"),
  };
}

// 座標の選び方は U-E の facts.report と同じ（type が「震源位置（度分）」でないものを先に採る）。
function hypocenter(earthquake: XmlElement, limit = TEXT_LIMIT): TerminalHypocenter {
  const area = first(first(earthquake, "Hypocenter"), "Area");
  const coordinates = children(area, "Coordinate");
  return { name: read(area, "Name", limit),
    coordinate: value(coordinates.find((node) => attribute(node, "type") !== "震源位置（度分）") ?? coordinates[0] ?? null, limit),
    magnitude: value(first(earthquake, "Magnitude"), limit) };
}

function seismic(material: DecodedMaterial, body: XmlElement | null, unread: boolean): TerminalReport {
  const observation = first(first(body, "Intensity"), "Observation");
  const budget: Budget = { left: AREA_LIMIT, omitted: 0 };
  const areas: TerminalIntensityArea[] = [];
  for (const pref of children(observation, "Pref")) for (const area of children(pref, "Area")) {
    if (take(budget)) areas.push({ name: read(area, "Name") ?? "", maxInt: read(area, "MaxInt"),
      maxIntCondition: clip(attribute(first(area, "MaxInt"), "condition")), maxLgInt: read(area, "MaxLgInt") });
  }
  const comments = first(body, "Comments");
  const heading = head(material), earthquake = first(body, "Earthquake");
  // P3-TL-AC06 (4): 発生の時刻。震源の情報は OriginTime、震度速報（VXSE51）には震源が無いので Head/TargetDateTime。
  const origin = read(earthquake, "OriginTime") ?? (material.headType === "VXSE51" ? read(first(material.xml, "Head"), "TargetDateTime") : null);
  return { kind: "seismic", head: heading, hypocenter: earthquake == null ? null : hypocenter(earthquake),
    maxInt: read(observation, "MaxInt"), maxIntCondition: clip(attribute(first(observation, "MaxInt"), "condition")),
    maxLgInt: read(observation, "MaxLgInt"), originDateTimeRaw: origin, areas, forecastComment: read(first(comments, "ForecastComment"), "Text"),
    uri: read(comments, "URI"), text: read(body, "Text"), omitted: budget.omitted, ...unread ? { unread: true as const } : {} };
}

// P4-TLT-AC01 (5): 種別の番号から区分の名前を引く表。番号は判定と同じコード表から取り、ここに写さない。71〜73 は同じ名前（P4-TSR-D-KIND-TABLE）。
const KIND_NAME: ReadonlyMap<string | null, string> = new Map(["津波なし", "警報解除", "津波警報", "大津波警報", "大津波警報：発表", "津波注意報解除", "津波注意報", "津波予報（若干の海面変動）"]
  .map((name) => [kindCodeOf(null, name), name]));
const kindNameOf = (kind: XmlElement | null): string | null => {
  const code = text(kind, "Code");
  return KIND_NAME.get(KIND_CLASS.get(code ?? "") === "forecast" ? "71" : code) ?? null;
};

function tsunamiArea(item: XmlElement, stations: Budget): TerminalTsunamiArea {
  const firstHeight = first(item, "FirstHeight"), maxHeight = first(item, "MaxHeight"), category = first(item, "Category");
  const kind = first(category, "Kind"), last = first(category, "LastKind"), kindName = read(kind, "Name");
  const tides: { name: string; highTideDateTimeRaw: string | null }[] = [];
  for (const station of children(item, "Station")) {
    const highTide = read(station, "HighTideDateTime");
    if (highTide != null && take(stations)) tides.push({ name: read(station, "Name") ?? "", highTideDateTimeRaw: highTide });
  }
  return { kindName, name: read(first(item, "Area"), "Name") || UNREAD_TEXT, // P4-TSR-AC01 (5)
    height: value(first(maxHeight, "TsunamiHeight")), arrivalTimeRaw: read(firstHeight, "ArrivalTime"),
    arrivalCondition: read(firstHeight, "Condition"), stations: tides,
    uncounted: { kindName: kindName ? null : kindNameOf(kind), lastKindName: read(last, "Name", UNCOUNTED_TEXT) || kindNameOf(last),
      estimating: text(maxHeight, "Condition")?.includes("推定中") === true } };
}

function tsunami(material: DecodedMaterial, body: XmlElement | null, unread: boolean): TerminalReport {
  const root = first(body, "Tsunami");
  // RES-02 の観測点 1,024 は、観測した観測点（Observation）と満潮時刻を持つ観測点（Forecast と Estimation の Item/Station）で分け合う
  // （1 報の観測点の材料の合計を 1 つの上限で縛る）。観測した津波を先に残すので Observation から読む（P4-TOUT-AC08）。区域と推定区域はそれぞれ 256。
  const areaBudget: Budget = { left: AREA_LIMIT, omitted: 0 }, stationBudget: Budget = { left: STATION_LIMIT, omitted: 0 };
  const estimationBudget: Budget = { left: AREA_LIMIT, omitted: 0 };
  const stations: TerminalTsunamiStation[] = [];
  for (const item of children(first(root, "Observation"), "Item")) for (const station of children(item, "Station")) {
    if (!take(stationBudget)) continue;
    const firstHeight = first(station, "FirstHeight"), maxHeight = first(station, "MaxHeight");
    stations.push({ name: read(station, "Name") ?? "", arrivalTimeRaw: read(firstHeight, "ArrivalTime"), initial: read(firstHeight, "Initial"),
      arrivalCondition: read(firstHeight, "Condition"), maxHeight: value(first(maxHeight, "TsunamiHeight")),
      maxHeightDateTimeRaw: read(maxHeight, "DateTime"), maxHeightCondition: read(maxHeight, "Condition") });
  }
  const areas = children(first(root, "Forecast"), "Item").flatMap((item) => take(areaBudget) ? [tsunamiArea(item, stationBudget)] : []);
  const estimations = children(first(root, "Estimation"), "Item").flatMap((item) => take(estimationBudget) ? [tsunamiArea(item, stationBudget)] : []);
  const quakes = children(body, "Earthquake"), originTime = (quake: XmlElement | null): string | null => read(quake, "OriginTime", UNCOUNTED_TEXT);
  return { kind: "tsunami", head: head(material), hypocenter: quakes.length === 0 ? null : hypocenter(quakes[0]), areas, stations, estimations,
    uncounted: { originTimeRaw: originTime(quakes[0] ?? null),
      hypocenters: quakes.slice(1, QUAKE_LIMIT).map((quake) => ({ ...hypocenter(quake, UNCOUNTED_TEXT), originTimeRaw: originTime(quake) })), ...unread ? { unread: true as const } : {} },
    warningComment: read(first(first(body, "Comments"), "WarningComment"), "Text"), text: read(body, "Text"),
    omitted: areaBudget.omitted + stationBudget.omitted + estimationBudget.omitted + Math.max(0, quakes.length - QUAKE_LIMIT) };
}

// ---- 短い形（AC09、spec §5.4）----
type ShortUnit = Exclude<RuntimeUnitId, "U-E" | "U-Q" | "U-T">;
type Kind = Readonly<{ name: string | null; code: string | null; status: string | null }>;
// Body を文書の順に 1 回だけ辿り、最初の Area/Name（対象）と、Kind（LastKind は名前が違うので入らない）と InfoSerial/Name を集める（AC08 (2)）。
// Kind は 256 まで（RES-02 の区域と同じ上限。帯の段は最も重い段だけを使うので、越えた分を数えない）。
// typhoon は文書の順で最初の台風呼称（P3-TL9-AC05。同じ辿りの中で覚え、新しい辿りを足さない）。
// risks は withRisks（取消でない VPWP50）のときだけ作る Significancy の type → 組の表（P3-TL11-AC02 (2)(3)。同じ辿りの中で type ごとに 1 回引く）。
// 読むのは Body から各段の直下だけを辿る正規の道の Significancy だけ（作者の裁定 2026-11-09 夕。U-F の weather-timeseries.ts の inspect が予報の値として読む並びと同じ）。
// place は道の上の段の印で、Body から始まり、道の次の段でない要素（Addition・未知の要素を含む）を通ると null になってその部分木では戻らない（r0〜r3 ヘルツ P2）。辿り自体は止めない。
// shortcut: SignificancyPart 以外の Part の下の Significancy は U-F が読んでも採らない（契約の対象は SignificancyPart だけ。repo の VPWP50 の Significancy は全部この道の下）。
type Risk = NonNullable<Extract<TerminalReport, { kind: "short" }>["risks"]>[number];
const RISK_LIMIT = 32;
// 段 → [次の段の要素名, 次の段]。MeteorologicalInfos は U-F の validContainers と同じく type が量的予想時系列（市町村等）のものだけ。
const PATH = { root: ["Body", "body"], body: ["MeteorologicalInfos", "infos"], infos: ["TimeSeriesInfo", "series"], series: ["Item", "item"], item: ["Kind", "kind"],
  kind: ["Property", "property"], property: ["SignificancyPart", "part"], part: ["Base", "base"], base: ["Local", "local"] } as const;
type Place = keyof typeof PATH | "local";
const TIMESERIES_TYPE = "量的予想時系列（市町村等）";
// released は withReleased（取消でない VPWW55〜61）のときだけ作る解除の行（P3-TL12-AC02）。区域の層は親の Warning の type を引数 layer で直下の Item にだけ渡して見分ける
// （place は risks を作らない報で null に落ちるので使わない、AC02 (4)）。上の層は Status が下の区域の変化を丸めるので、市町村等をまとめた地域等の層だけを読む（D-RELEASED=A）。
const RELEASE_LAYER = "気象警報・注意報（市町村等をまとめた地域等）";
// Q-TL12-LIMIT: Item は AREA_LIMIT まで、区域の延べは 512 まで、名前は 32 字まで。行は鍵が 2 桁の Code なので 100 を越えない。この 3 つで 1 報の released が 64 KiB 以下（AC04 (2)）。
const RELEASE_TOTAL = 512, RELEASE_NAME = 32;
type ReleaseRows = { rows: Map<string, { label: string; areas: string[]; item: XmlElement }>; items: Budget; placed: number; others: number };
const fits = (value: string | null): value is string => value != null && value !== "" && value.length <= RELEASE_NAME;
// others は区域を全部は出せなかった Item の数で、Item ごとに 1 回だけ数える（AC02 (3)）。wanted は行にする Kind を選ぶ。kids は名前で子を選ぶ読み方。
type Kids = (parent: XmlElement | null, name: string) => readonly XmlElement[];
const childText = (kids: Kids, parent: XmlElement | null, name: string): string | null => { const node = kids(parent, name)[0]; return node == null ? null : clip(scalar(node)); };
function collect(item: XmlElement, found: ReleaseRows, kids: Kids, wanted: (kind: XmlElement) => boolean): void {
  if (!take(found.items)) return;
  const area = childText(kids, kids(item, "Area")[0] ?? null, "Name");
  let lost = false;
  for (const kind of kids(item, "Kind")) {
    if (!wanted(kind)) continue;
    const code = childText(kids, kind, "Code"), label = childText(kids, kind, "Name");
    if (!fits(area) || code == null || !/^[0-9]{2}$/.test(code) || !fits(label)) { lost = true; continue; }
    const row = found.rows.get(code);
    // 1 つの Item が同じ Code の Kind を 2 つ持っても区域は 1 回（P3-TL8-AC02 (2) と同じ）。
    if (row?.item === item) continue;
    if (found.placed >= RELEASE_TOTAL) { lost = true; continue; }
    found.placed += 1;
    if (row == null) found.rows.set(code, { label, areas: [area], item });
    else { row.areas.push(area); row.item = item; }
  }
  if (lost) found.others += 1;
}
// P3-TL19-AC01: risks の組に、最悪の段階の時間帯と市町村等を積んだもの（risks と riskRows は辿りの後に同じ値から作る）。
// times は最悪の段階を最初に持った TimeSeriesInfo の timeId → TimeDefine の位置（Q-TL19-DAILY）、slots はその段階の Significancy が指した位置 → Name（Name の無い TimeDefine は null で、隣の判定にだけ使う）。
// seen は数えた Area/Code（Area/Code か名前の無い Item は Item そのもの。Q-TL19-OVERLAP）。
type Times = Readonly<{ ids: Map<string, number>; names: readonly (string | null)[] }>;
type RiskRow = Risk & { times: Times | null; slots: Map<number, string | null>; areas: string[]; others: number; seen: Set<string | XmlElement> };
// Q-TL19-LIMIT (a): 十の位が 2・3 の種類の名前は 64 まで（無いと 1 報の材料が Item の数×種類の数で大きくなる）。十の位 4・5 の名前と時間帯は数で切らない（D-CAP=A）。
const NAME_LIMIT = 64;
// D-SPAN-GAP=A: 位置が隣どうしの時間帯を 1 つの帯にまとめ、電文の順に並べる。from・to は帯の中で Name のある最初と最後で、Name が 1 つも無い帯は出さない。
function spansOf(slots: ReadonlyMap<number, string | null>): { from: string; to: string }[] {
  const spans: { from: string | null; to: string | null; last: number }[] = [];
  for (const [at, name] of [...slots].sort(([left], [right]) => left - right)) {
    const span = spans.at(-1);
    if (span == null || span.last !== at - 1) spans.push({ from: name, to: name, last: at });
    else { span.last = at; if (name != null) { span.from ??= name; span.to = name; } }
  }
  return spans.flatMap(({ from, to }) => from == null || to == null ? [] : [{ from, to }]);
}
function scan(body: XmlElement | null, withRisks = false, withReleased = false): { target: string | null; kinds: Kind[]; serialName: string | null; typhoon: XmlElement | null; risks: Map<string, RiskRow> | null; released: ReleaseRows | null } {
  const found: { target: string | null; kinds: Kind[]; serialName: string | null; typhoon: XmlElement | null; risks: Map<string, RiskRow> | null; released: ReleaseRows | null } = { target: null, kinds: [], serialName: null, typhoon: null, risks: withRisks ? new Map() : null,
    released: withReleased ? { rows: new Map(), items: { left: AREA_LIMIT, omitted: 0 }, placed: 0, others: 0 } : null };
  // 道の上で今いる TimeSeriesInfo の時間帯と Item の市町村等（深さ優先なので、Significancy に着いた時は祖先のもの）。
  let times: Times | null = null, area: Readonly<{ node: XmlElement; name: string | null; code: string | null }> | null = null;
  const visit = (node: XmlElement, place: Place | null, layer: string | null): void => {
    const name = localName(node);
    if (name === "Area" && found.target == null) found.target = read(node, "Name");
    else if (name === "Kind" && found.kinds.length < AREA_LIMIT) found.kinds.push({ name: read(node, "Name"), code: read(node, "Code"), status: read(node, "Status") });
    else if (name === "InfoSerial" && found.serialName == null) found.serialName = read(node, "Name");
    else if (name === "TyphoonNamePart" && found.typhoon == null) found.typhoon = node;
    else if (name === "Item" && found.released != null && layer === RELEASE_LAYER) collect(node, found.released, children, (kind) => read(kind, "Status") === "解除");
    else if (name === "Significancy" && found.risks != null && (place === "base" || place === "local")) {
      // Code は並べるかと並べる順だけに使い、出す字は電文の type と Name（端末が Name を NFKC で半角に読み替える。P3-TL20-D-SERIES-SAME=A）。同じ Code なら電文で先の組を残す。
      const type = attribute(node, "type"), label = read(node, "Name"), code = read(node, "Code");
      if (type != null && type !== "" && type.length <= RISK_LIMIT && label != null && label !== "" && label.length <= RISK_LIMIT && code != null && /^[2-5][0-9]$/.test(code)) {
        const before = found.risks.get(type);
        // より重い Code は、それまでの時間帯・市町村等・others・印を捨ててこの Item から積み直す（AC01 (2)(c)）。
        if (before == null ? found.risks.size < RISK_LIMIT : Number(code) > Number(before.code)) found.risks.set(type, { type, name: label, code, times, slots: new Map(), areas: [], others: 0, seen: new Set() });
        const row = found.risks.get(type);
        if (row != null && row.code === code) {
          // 時間帯は最初の TimeSeriesInfo のものだけ合わせる（Q-TL19-DAILY）。
          const ref = attribute(node, "refID"), at = ref == null || row.times !== times ? undefined : times?.ids.get(ref);
          if (at != null) row.slots.set(at, times?.names[at] ?? null);
          const key = area == null ? null : area.name == null || area.code == null ? area.node : area.code;
          // 名前の無い Item も、同じ Area/Code が先に数えてあれば数えない（印は Item に付け、Code には付けない。Q-TL19-OVERLAP）。
          if (area != null && key != null && !row.seen.has(key) && (area.code == null || !row.seen.has(area.code))) {
            // 印は名前と上限を見る前に付ける（無いと別の TimeSeriesInfo の同じ市町村が others に二重に入る）。
            row.seen.add(key);
            if (area.name == null || (/^[23]/.test(code) && row.areas.length >= NAME_LIMIT)) row.others += 1;
            else row.areas.push(area.name);
          }
        }
      }
    }
    // place は親の段。この要素が親の段の次の要素なら次の段、そうでなければ null（root 以外から道に入る道は無い）。
    const step = found.risks == null || place == null || place === "local" ? null : PATH[place];
    const next = step != null && name === step[0] && (place !== "body" || attribute(node, "type") === TIMESERIES_TYPE) ? step[1] : null;
    // 道の上の TimeSeriesInfo は TimeDefine を電文の順に全部 1 回読み（同じ timeId は最初の 1 つ）、道の上の Item は Area を先に読む（Area は Kind の後ろにある）。
    if (next === "series") {
      const ids = new Map<string, number>(), names: (string | null)[] = [];
      for (const define of children(first(node, "TimeDefines"), "TimeDefine")) {
        const id = attribute(define, "timeId"), label = read(define, "Name");
        if (id != null && !ids.has(id)) ids.set(id, names.length);
        names.push(label == null || label === "" ? null : cut(label, BOUNDS.areaName));
      }
      times = { ids, names };
    } else if (next === "item") {
      const element = first(node, "Area"), label = read(element, "Name"), code = read(element, "Code");
      area = { node, name: label == null || label === "" ? null : cut(label, BOUNDS.areaName), code: code === "" ? null : code };
    }
    const inner = found.released != null && name === "Warning" ? attribute(node, "type") : null;
    for (const child of children(node)) visit(child, next, inner);
  };
  if (body != null) visit(body, "root", null);
  return found;
}
// 気象・土砂で今の段に数えない Kind/Status（weather-current-notice.ts の NOT_CURRENT と同じ 2 つ）。
const NOT_CURRENT = new Set(["解除", "発表警報・注意報はなし"]);
const RANK: Readonly<Record<TerminalBandLevel, number>> = { cancel: 0, plain: 0, caution: 1, warning: 2, purple: 3, top: 4 };
// 段と、その段を決めた Kind の名前（P3-TL2-AC08）。同じ段が複数なら電文で最初の 1 つを残す（reduce は厳密に重いときだけ置き換える）。
type Ranked = Readonly<{ level: TerminalBandLevel; name: string | null }>;
const heaviest = (items: readonly Ranked[]): Ranked =>
  items.reduce<Ranked>((best, item) => RANK[item.level] > RANK[best.level] ? item : best, { level: "plain", name: null });
// Q-TO-S-2 と Q-TO3-LEVEL の表を unit ごとの読み方で段にする。警戒レベル 5・4・3・2 が 最も重い・紫・警報・注意、それより下は plain。
const byLevel = (level: number | null): TerminalBandLevel => level === 5 ? "top" : level === 4 ? "purple" : level === 3 ? "warning" : level === 2 ? "caution" : "plain";
// 気象警報（2026 年の新しい区分）の Kind/Code: 十の位 3 が特別警報（L5）、4 が危険警報（L4）、0 が警報（L3、00 は解除）。1・2 は注意報で、レベルの付かないものも注意の段（Q-TO3-LEVEL）。
// 全国の集約通報の表も同じ読み方で段にする（P3-TL8-AC01 (3)）。
const weatherLevel = (code: string): TerminalBandLevel => /^3\d$/.test(code) ? "top" : /^4\d$/.test(code) ? "purple" : /^0[1-9]$/.test(code) ? "warning" : /^[12]\d$/.test(code) ? "caution" : "plain";
// 気象警報・注意報の判定（weather-current.ts の elements・attribute）は、接頭辞の無い要素だけを読み、属性の名前の大文字と小文字を分けない。同じ読み方にしないと、判定では解除の区域がレベル 4 の行に残る。土砂（VPWW56）の判定は xml-read.ts の children で読む。
const plainChildren: Kids = (parent, name) => children(parent, name).filter((node) => node.name === name);
// P4-TLT-AC04 (1): 市町村等の層で今出ているレベル 4・5 のうち、見出し文にも段の理由にも名前の無い種類の区域。無いと、レベル 5 の陰でレベル 4 になった市町村が端末のどこにも出ない。
// 上限は区域の延べ 512 と名前の 32 字だけ（P4-TLT-RES-01）。told は空白を除いて比べる（見出し文の字は端末で空白を詰める）。
const TOWN_LAYER = "気象警報・注意報（市町村等）", bare = (value: string | null): string => (value ?? "").replace(/\s+/g, "");
function severeRows(root: XmlElement, kids: Kids, headline: string | null, reason: string | null): NonNullable<Extract<TerminalReport, { kind: "short" }>["severe"]> | null {
  const found: ReleaseRows = { rows: new Map(), items: { left: Infinity, omitted: 0 }, placed: 0, others: 0 }, told = `${bare(headline)}\n${bare(reason)}`;
  const layers = kids(kids(root, "Body")[0] ?? null, "Warning").filter((node) => node.attributes.some((item) => (kids === plainChildren ? item.name.toLowerCase() : item.name) === "type" && item.value.trim() === TOWN_LAYER));
  for (const layer of layers) for (const item of kids(layer, "Item")) collect(item, found, kids, (kind) => {
    const code = childText(kids, kind, "Code"), status = childText(kids, kind, "Status"), name = bare(childText(kids, kind, "Name"));
    return code != null && /^[34]\d$/.test(code) && (status == null || !NOT_CURRENT.has(status)) && (name === "" || !told.includes(name));
  });
  return found.rows.size === 0 && found.others === 0 ? null
    : { rows: [...found.rows].sort(([left], [right]) => left < right ? -1 : 1).map(([, { label, areas }]) => ({ label, areas })), others: found.others };
}
// P4-TLT-AC03 (2)(4): Head/Title を題にした報でも題の後ろに残す名前。洪水は、今の対象が見出しの河川の一覧に在り、題にも見出し文にも無い時だけ（観測所の名前は残さない、P4-TLT-D-FLOOD-RIVER）。熱中症は本文の「この情報は、○○を対象とした」の○○（32 字まで）。
function besideOf(material: DecodedMaterial, heading: TerminalHead, target: string | null, body: XmlElement | null): string | null {
  if (material.headType === "VPFT50") return heading.infoType === "取消" ? null : /この情報は、([^。\n]{1,32}?)を対象とした/.exec(text(first(body, "Comment"), "Text") ?? "")?.[1] ?? null;
  if (!material.headType.startsWith("VXKO") || target == null || bare(target) === "" || `${bare(heading.title)}\n${bare(heading.headline)}`.includes(bare(target))) return null;
  const rivers = children(first(first(material.xml, "Head"), "Headline"), "Information").filter((node) => attribute(node, "type")?.endsWith("（河川）") === true)
    .flatMap((node) => children(node, "Item")).flatMap((item) => children(item, "Areas")).flatMap((areas) => children(areas, "Area"));
  return rivers.some((area) => read(area, "Name") === target) ? target : null;
}
// P4-TLT-AC04 (2)・D-UNREAD-SOURCE=A: その報 1 通の本文を判定と同じ関数で読み、読めなかった所の印が付くか。記録の印は前の報から引き継ぐので使わない。時系列の付加事項だけの印は数えない（実配信の時系列の多くに付く）。
// U-W と緊急地震速報の読みは印を持たない。
const PARSERS = { "U-Q": parseSeismic, "U-T": parseTsunami, "U-F": inspect, "U-L": parseLandslide, "U-R": parseFlood, "U-B": parseBriefing, "U-M": parseLocalBulletins,
  "U-Y": parseTyphoon, "U-V": parseVolcano, "U-N": parseNankai, "U-W": () => null } satisfies Record<Exclude<RuntimeUnitId, "U-E">, unknown>;
function unreadIn(material: DecodedMaterial, unit: Exclude<RuntimeUnitId, "U-E">): boolean {
  const parsed = PARSERS[unit](material);
  return parsed?.kind === "accepted" && parsed.candidate.unreadable?.parts.some((part) => part.site !== ADDITION_SITE) === true;
}
// P4-TLT-AC05 (1)(2): 気象防災速報の段は情報タグで決める（在りかと表は briefing.ts の判定と同じ）。表に当たるタグが 1 つも無い報だけ EventID の頭の K も見る。無いとタグの欠けた記録的短時間大雨が色なしになる。
function briefingLevel(material: DecodedMaterial, eventId: string | null): TerminalBandLevel {
  if (material.headType === "VPOA50") return "purple";
  const kinds = children(first(first(material.xml, "Head"), "Headline"), "Information").filter((node) => attribute(node, "type") === "情報タグ")
    .flatMap((node) => children(node, "Item")).map((item) => kindOf(text(first(item, "Kind"), "Condition")));
  if (kinds.includes("recordRain") || (kinds.every((kind) => kind === "unknown") && eventId?.startsWith("K") === true)) return "purple";
  return kinds.includes("linearRainObserved") ? "warning" : "plain";
}
function shortLevel(unit: ShortUnit, material: DecodedMaterial, eventId: string | null, found: ReturnType<typeof scan>): Ranked {
  const { headType } = material;
  // 洪水予報の段は Head/Headline の「（河川）」の Information の Kind にある（flood.ts と同じ在りか。Body の Kind は文の種類）。
  const kinds = unit === "U-R" ? scan(first(first(material.xml, "Head"), "Headline")).kinds : found.kinds;
  const current = kinds.flatMap(({ name, code, status }) => code != null && (status == null || !NOT_CURRENT.has(status)) ? [{ name, code }] : []);
  const ranked = (level: (code: string) => TerminalBandLevel): Ranked => heaviest(current.map(({ name, code }) => ({ level: level(code), name })));
  switch (unit) {
    case "U-W": return ranked(weatherLevel);
    // 土砂災害（landslide.ts の LEVELS: 39 L5・49 L4・09 L3・29 L2）。
    case "U-L": return ranked((code) => byLevel(landslideLevel(code)));
    // 指定河川洪水予報（flood.ts の LEVELS: 51・53 L5、40・41 L4、30・31 L3、20〜22 L2）。
    case "U-R": return ranked((code) => byLevel(floodLevel(code)));
    // 噴火警戒レベルの Kind/Code（11〜15 がレベル 1〜5）。噴火速報（VFVO56）は最も重い段で、段を電文の種類で決めるので理由の名前は無い。
    // レベルの無い火山は P3-TL6-D-CRATER=A・D-SOUND=A で 24・25 が top、23 が warning、22・36 が caution（P3-C9-NOTICE-LEVELS=C と同じ重さ）。
    // 降灰予報（速報）は種類で注意の段（P4-TLT-AC05 (3)）。
    case "U-V": return headType === "VFVO56" ? { level: "top", name: null } : headType === "VFVO54" ? { level: "caution", name: null }
      : ranked((code) => code === "15" || code === "14" || code === "24" || code === "25" ? "top" : code === "13" || code === "23" ? "warning" : code === "12" || code === "22" || code === "36" ? "caution" : "plain");
    // 南海トラフ地震臨時情報の InfoSerial/Name。解説情報（VYSE51・52）と調査終了は plain。
    // VYSE60 は InfoSerial の有無によらず警報の段で、段を電文の種類で決めるので理由の名前は無い（P3-TL6-D-VYSE60=A）。
    case "U-N": return headType === "VYSE60" ? { level: "warning", name: null } : { level: found.serialName === "巨大地震警戒" ? "top" : found.serialName === "巨大地震注意" || found.serialName === "調査中" ? "warning" : "plain", name: found.serialName };
    // 気象防災速報（竜巻注意・竜巻目撃、VPHW50・51）は警報。Body の Kind が 1〜255 個で全部が Code「0」か Name「なし」の解除の報は普通（P3-TL9-AC04、
    // U-M の P3-C13-TORNADO-FACTS と同じ規則）。256 に届いた報は読まなかった Kind に発表がありうるので警報のまま。
    case "U-M": return { level: headType !== "VPHW50" && headType !== "VPHW51" ? "plain"
      : kinds.length > 0 && kinds.length < AREA_LIMIT && kinds.every(({ name, code }) => code === "0" || name === "なし") ? "plain" : "warning", name: null };
    case "U-B": return { level: briefingLevel(material, eventId), name: null };
    case "U-F": case "U-Y": return { level: "plain", name: null };
    default: { const unknown: never = unit; throw new Error(`unknown short unit ${String(unknown)}`); }
  }
}
// 全国の月間火山概況（Q-TO4-MONTHLY）の表。Body の全 VolcanoInfo の Item を電文の順に行にし、「活火山であることに留意」の Item と AREA_LIMIT を越えた火山は others に数える。
// 火山名の Areas だけを読む（volcano.ts の volcanoItems・volcanoAreas と同じ絞り方。対象市町村等の Areas が混ざる報がある）。
// AREA_LIMIT は読む前に全 Area で数える（AC03 (4)）。無いと留意の Area が多い報で、後ろの火山が表に出てしまう。
function monthlyTable(body: XmlElement | null): NonNullable<Extract<TerminalReport, { kind: "short" }>["monthly"]> {
  const rows: { label: string; areas: string[] }[] = [];
  const budget: Budget = { left: AREA_LIMIT, omitted: 0 };
  let others = 0;
  for (const info of children(body, "VolcanoInfo")) for (const item of children(info, "Item")) {
    const kind = read(first(item, "Kind"), "Name") ?? "", areas: string[] = [];
    const lists = children(item, "Areas").filter((node) => attribute(node, "codeType") === "火山名");
    for (const area of lists.flatMap((node) => children(node, "Area"))) {
      if (!take(budget)) continue;
      const name = read(area, "Name");
      if (name == null || kind.includes("活火山であることに留意")) others += 1;
      else areas.push(name);
    }
    if (areas.length > 0) rows.push({ label: kind, areas });
  }
  return { rows, others: others + budget.omitted };
}
// 噴火速報（Q-TO5-FLASH）の活動の文と対象の市町村。Areas は codeType が市町村等のものだけを全 VolcanoInfo から電文の順に読み、AREA_LIMIT は読む前に全 Area で数える。
// 無いと市町村等でない Areas が数に混ざり、上限の境界（256 件は「ほか」なし、257 件は 1）がずれる。
function flashBody(body: XmlElement | null): NonNullable<Extract<TerminalReport, { kind: "short" }>["flash"]> {
  const budget: Budget = { left: AREA_LIMIT, omitted: 0 }, towns: string[] = [];
  for (const info of children(body, "VolcanoInfo")) for (const item of children(info, "Item")) {
    const lists = children(item, "Areas").filter((node) => attribute(node, "codeType") === "気象・地震・火山情報／市町村等");
    for (const area of lists.flatMap((node) => children(node, "Area"))) {
      if (!take(budget)) continue;
      const name = read(area, "Name");
      if (name == null || name === "") budget.omitted += 1;
      else towns.push(name);
    }
  }
  return { activity: read(first(body, "VolcanoInfoContent"), "VolcanoActivity"), towns, others: budget.omitted };
}
// 全国の集約通報（VPWS50）の区域の層（P3-TL8-D-LAYER）。全国 64 の予報区で、細かい層は段ごとの Kind が同じで名前が増えるだけなので読まない。
const PREFECTURE_LAYER = "気象警報・注意報（府県予報区等）";
// P3-TL8-AC01 (3)・AC02・AC03・AC05 (1): 層の Item を AREA_LIMIT まで 1 回辿り、今の Kind の最も重い段と、その段の Kind の Code ごとの行を作る。
// 行は Code の昇順（電文の順だと予報区の出入りで並びが入れ替わり、端末の比べ〔AC04〕で出し直しになる）。注意報だけの段は予報区を持たない（AC03 (1)）。
function nationalTable(layer: XmlElement): { level: TerminalBandLevel; national: NonNullable<Extract<TerminalReport, { kind: "short" }>["national"]> } {
  const budget: Budget = { left: AREA_LIMIT, omitted: 0 };
  const byCode = new Map<string, { label: string; level: TerminalBandLevel; areas: string[]; item: XmlElement | null }>();
  let level: TerminalBandLevel = "plain";
  for (const item of children(layer, "Item")) {
    if (!take(budget)) continue;
    const area = read(first(item, "Area"), "Name");
    for (const kind of children(item, "Kind")) {
      const code = read(kind, "Code"), status = read(kind, "Status");
      const rank = code == null || (status != null && NOT_CURRENT.has(status)) ? "plain" : weatherLevel(code);
      if (code == null || rank === "plain") continue;
      let row = byCode.get(code);
      if (row == null) { row = { label: read(kind, "Name") ?? "", level: rank, areas: [], item: null }; byCode.set(code, row); }
      // 1 つの Item が同じ Code の Kind を 2 つ持っても予報区は 1 回（AC02 (2)）。
      if (area != null && row.item !== item) { row.item = item; row.areas.push(area); }
      if (RANK[rank] > RANK[level]) level = rank;
    }
  }
  const rows = [...byCode].filter(([, row]) => row.level === level).sort(([left], [right]) => left < right ? -1 : 1)
    .map(([, row]) => ({ label: row.label, areas: level === "caution" ? [] : row.areas }));
  return { level, national: { rows, others: budget.omitted } };
}
// P3-TL9-AC05・D-TYPHOON-LABEL: 台風の帯の対象。番号（半角 4 桁）があれば通知の題（typhoon-unit.ts の labelOf）と同じ形、無ければ Remark、どちらも無ければ null（最初の Area）。
function typhoonLabel(part: XmlElement | null): string | null {
  const number = read(part, "Number"), name = read(part, "Name"), remark = read(part, "Remark");
  if (number != null && /^[0-9]{4}$/.test(number)) return `台風第${Number(number.slice(-2))}号${name == null || name === "" ? "" : `（${name}）`}`;
  return remark == null || remark === "" ? null : remark;
}
// 竜巻の解除は、記録（local-bulletins.ts）と同じく見出しの区域、無ければ本文の区域の Kind が全部なしかで決める。帯の段は本文だけを見て 256 件で警報のままなので、段で決めると解除の報に有効期限が出る（P4-TLT-AC06 (2)）。
function tornadoReleased(heading: XmlElement | null, body: XmlElement | null): boolean {
  const typed = (parent: XmlElement | null, name: string): XmlElement[] =>
    children(parent, name).filter((node) => attribute(node, "type")?.startsWith("竜巻注意情報（") === true);
  const informations = typed(first(heading, "Headline"), "Information");
  return (informations.length > 0 ? informations : typed(body, "Warning")).flatMap((node) => children(node, "Item")).flatMap((item) => children(item, "Kind"))
    .every((kind) => read(kind, "Code") === "0" || read(kind, "Name") === "なし");
}
// P4-TLT-AC06: 見出し文に要点の無い報の 1 行の材料。取り直しの報も同じ字になるように、受信の結果でなく電文から作る（P4-TLT-D-LINE-SOURCE=A）。
function gistOf(material: DecodedMaterial, body: XmlElement | null): TerminalGist | null {
  const { headType } = material, heading = first(material.xml, "Head");
  if (headType === "VPFT50") {
    const targetRaw = read(heading, "TargetDateTime");
    return targetRaw == null || !validReportDateTime(targetRaw) ? null : { kind: "heat", targetRaw };
  }
  if (headType === "VPHW50" || headType === "VPHW51") {
    if (tornadoReleased(heading, body)) return null;
    const nodes = children(heading, "ValidDateTime"), raw = nodes.length === 1 ? scalar(nodes[0]) : null;
    // 発表時刻より後でない期限は、記録（local-bulletins.ts）と同じく読めない期限にする。
    // 日をまたぐかは、確かめ済みの発表時刻と比べる。head の字は読めない事があり、端末の組み立てが止まる。
    return { kind: "tornado", reportRaw: material.reportDateTimeRaw, validRaw: raw != null && validReportDateTime(raw) && Date.parse(raw) > Date.parse(material.reportDateTimeRaw) ? raw : null };
  }
  if (headType === "VFVO52") {
    const plume = first(first(body, "VolcanoObservation"), "ColorPlume"), height = value(first(plume, "PlumeHeightAboveCrater")), direction = read(plume, "PlumeDirection") || null;
    return height == null && direction == null ? null : { kind: "plume", height, direction };
  }
  if (/^VPTW6[0-5]$/.test(headType)) {
    const now = children(first(body, "MeteorologicalInfos"), "MeteorologicalInfo").find((info) => halfWidth(attribute(first(info, "DateTime"), "type") ?? "") === "実況") ?? null;
    const properties = children(first(now, "Item"), "Kind").flatMap((kind) => children(kind, "Property"));
    // 同じ種別の Property か同じ要素が 2 つ以上ある欄は、記録（typhoon.ts）と同じく無いものとする。食い違う値の片方を実況として出さない。
    const sole = (nodes: readonly XmlElement[]): XmlElement | null => nodes.length === 1 ? nodes[0] : null;
    const part = (type: string, name: string): XmlElement | null => first(sole(properties.filter((property) => read(property, "Type") === type)), name);
    const grade = part("階級", "ClassPart"), leaf = (parent: XmlElement | null, name: string): string | null => sole(children(parent, name)) == null ? null : read(parent, name);
    const parts = [leaf(grade, "TyphoonClass"), leaf(grade, "AreaClass"), leaf(grade, "IntensityClass"), leaf(part("中心", "CenterPart"), "Location")]
      .filter((item): item is string => item != null && item !== "");
    return parts.length === 0 ? null : { kind: "typhoon", parts };
  }
  return null;
}
function short(material: DecodedMaterial, unit: ShortUnit, body: XmlElement | null, unread: boolean): TerminalReport {
  const heading = head(material);
  const cancel = heading.infoType === "取消";
  // P3-TL8-AC01: 全国の集約通報は対象を「全国」にする（Body の最初の Area/Name は使わない）。府県予報区等の層がある取消でない報は、段と表を層だけから決めて scan を省く（AC05 (1)）。
  const nationwide = unit === "U-W" && material.headType === "VPWS50";
  const layer = nationwide && !cancel ? children(body, "Warning").find((node) => attribute(node, "type") === PREFECTURE_LAYER) ?? null : null;
  if (layer != null) {
    const table = nationalTable(layer);
    return { kind: "short", unit, head: heading, target: "全国", level: table.level, reason: null, cancelText: null, monthly: null, flash: null, national: table.national, risks: null, riskRows: null, released: null, probability: null };
  }
  const alerts = /^VPWW(5[5-9]|6[01])$/.test(material.headType) && !cancel, found = scan(body, unit === "U-F" && material.headType === "VPWP50" && !cancel, alerts);
  // Head の Title に全国の活火山を含む VFVO51。EventID 900 は「その他の火山」の番号でもあるので使わない（P3-TL3-D-DETECT）。
  const monthly = material.headType === "VFVO51" && heading.title?.includes("全国の活火山") === true;
  const { level, name } = cancel ? { level: "cancel" as const, name: null } : monthly ? { level: "plain" as const, name: null } : shortLevel(unit, material, heading.eventId, found);
  const gist = cancel ? null : gistOf(material, body), reason = RANK[level] >= RANK.warning ? name : null;
  const beside = besideOf(material, heading, found.target, body), severe = alerts ? severeRows(material.xml, unit === "U-W" ? plainChildren : children, heading.headline, reason) : null;
  return { kind: "short", unit, head: heading, target: monthly ? "全国の活火山" : nationwide ? "全国" : unit === "U-N" ? null : (unit === "U-Y" ? typhoonLabel(found.typhoon) : null) ?? found.target, level, reason, ...gist == null ? {} : { gist }, ...beside == null ? {} : { beside }, ...severe == null ? {} : { severe }, ...unread ? { unread: true as const } : {},
    // 取消の文は取消の報だけ読む（P3-TL3-AC05 (4)）。read は Body の直下の子だけを見るので VolcanoInfo の中の Text は読まない。
    cancelText: cancel ? read(body, "Text") : null, monthly: monthly && !cancel ? monthlyTable(body) : null,
    flash: material.headType === "VFVO56" && !cancel ? flashBody(body) : null, national: null, risks: found.risks == null ? null : [...found.risks.values()].map(({ type, name, code }) => ({ type, name, code })),
    riskRows: found.risks == null ? null : [...found.risks.values()].map((row) => ({ type: row.type, name: row.name, code: row.code, spans: spansOf(row.slots), areas: row.areas, others: row.others })),
    released: found.released == null ? null : { rows: [...found.released.rows.values()].map(({ label, areas }) => ({ label, areas })), others: found.released.others + found.released.items.omitted }, probability: unit === "U-Y" && /^VPTA5[0-5]$/.test(material.headType) && !cancel ? typhoonRows(body) : null };
}

// P3-TO-AC01 (2)・D-ORIGIN: 端末に出すのは live か replay の報と、採用の時に選んだ取り直しの報だけ（P4-TR-AC01）。U-E は facts.report を使うので作らない。
function terminalReport(material: DecodedMaterial, unit: RuntimeUnitId, adopted = false): TerminalReport | null { // adopted: 採用の時に出すと決めた取り直しの報（P4-TR-D-PATH=A）
  if (material.origin === "recovery" && !adopted) return null;
  if (unit === "U-E") return null;
  const body = first(material.xml, "Body"), unread = unreadIn(material, unit);
  switch (unit) {
    case "U-Q": return seismic(material, body, unread);
    case "U-T": return tsunami(material, body, unread);
    default: return short(material, unit, body, unread);
  }
}

// P3-TL5-AC01 (1): 満潮時刻だけの VTSE51（取消でなく、Body/Tsunami の直下に Observation の要素が 1 つも無い）。空の Observation の要素がある報は対象でない。
function tideOnly(material: DecodedMaterial): boolean {
  const root = first(first(material.xml, "Body"), "Tsunami");
  return material.headType === "VTSE51" && root != null && children(root, "Observation").length === 0 && material.infoTypeRaw.trim() !== "取消";
}

// P3-TO-AC01 (2)・D-EXTRACT-PATH: その入力の unit が採った報（accepted で semantic か revisionOnly）だけに 1 回呼ぶ。
// 無いと deliveryOnly・duplicate・stale の入力でも端末に同じ報が出る。
// P3-TL5-AC01 (2): 観測の無い VTSE51 は U-T が outcome を出さない（state を変えず鳴らさない）ので、unit が拒否しなかった（rejected=false）入力だけ例外で通す。
// 無いと満潮時刻の報が端末に 0 行になる。rejected は owner の confirmationEvidence の unreadableReport（拒否された報は読めなかった報のカードの側）。
function inputTerminal(result: ParserMailboxResult, outcomes: readonly RuntimePublishedOutcome[], rejected: boolean): TerminalReport | null {
  if (result.kind !== "decoded") return null;
  const route = classifyHeadType(result.material.headType);
  if (route.status !== "ready") return null;
  // Q-TO5-VPNO50: 報知は発表も切替も出さない（本文は VPWW の報で出る）。U-W の state の処理は reducer の側で変えない。
  if (result.material.headType === "VPNO50") return null;
  const taken = outcomes.some(({ unit, outcome }) => unit === route.unit && outcome.kind === "accepted" && outcome.change !== "deliveryOnly");
  return taken || (!rejected && tideOnly(result.material)) ? terminalReport(result.material, route.unit) : null;
}

// ---- 台風の暴風域に入る確率の府県の行（P3-TL16-AC01、D-VPTA-ROWS=A'・D-TIE=A） ----
// 無いと府県ごとの確率が端末へ届かない（U-Y の候補は inputDone の返信に載らず、時刻の生の字も持たないので parser は呼ばない、AC01 (6)）。
type Probability = NonNullable<Extract<TerminalReport, { kind: "short" }>["probability"]>;
const FIVE_DAY = "台風の暴風域に入る確率（5日積算）", ALL_FROM = 70, ROWS_MIN = 5;
const windValues = (item: XmlElement): XmlElement[] => children(first(first(first(item, "Kind"), "Property"), "FiftyKtWindProbabilityPart"), "FiftyKtWindProbability");
const percentOf = (raw: string | null): number | null => raw != null && /^[0-9]{1,3}$/.test(raw) ? Number(raw) : null;
// 5日積算の Item は件数の上限なしに全部見る（AREA_LIMIT で切ると 257 番目からの西の地域が読まれず、台風の近い府県が消える。Q-TL16-RECHECK (3)）。
// 縛るのは府県の数だけ（96、U-Y の LIMITS と同じ）。1% 未満の地域は府県の最大にならないので、府県の数にも数えない。
function typhoonRows(body: XmlElement | null): Probability {
  const infos = first(body, "MeteorologicalInfos");
  const section = children(infos, "MeteorologicalInfo").find((node) => halfWidth(attribute(node, "type") ?? "") === FIVE_DAY) ?? null;
  const byPrefecture = new Map<string, { prefecture: string; area: string; code: string; percent: string; value: number }>();
  for (const item of children(section, "Item")) {
    const area = first(item, "Area"), code = read(area, "Code"), prefectureCode = read(area, "PrefectureCode"), prefecture = read(area, "Prefecture"), name = read(area, "Name");
    const node = windValues(item)[0], percent = node == null ? null : clip(scalar(node)), value = percentOf(percent);
    if (code == null || prefectureCode == null || prefecture == null || name == null || percent == null || value == null || value < 1) continue;
    const row = { prefecture: cut(prefecture, BOUNDS.areaName), area: cut(name, BOUNDS.areaName), code, percent, value }, known = byPrefecture.get(prefectureCode);
    // 同じ値の地域は電文で先の Item を残す（旧築の aggregateByPrefecture の「>」と同じ）。
    if (known == null ? byPrefecture.size < LIMITS.prefectures : value > known.value) byPrefecture.set(prefectureCode, row);
  }
  const order = [...byPrefecture].sort(([left, a], [right, b]) => b.value - a.value || (left < right ? -1 : left > right ? 1 : 0));
  const shown = order.slice(0, Math.max(ROWS_MIN, order.filter(([, row]) => row.value >= ALL_FROM).length)).map(([, row]) => row);
  // ピークは最悪の地域の 3 時間ごとの値で最初に最大になる時間帯の DateTime（AC01 (4)）。TimeDefine と値は 64 まで、Item は全部 1 回見て rows の地域だけ値を読む。
  const series = first(infos, "TimeSeriesInfo"), times = new Map<string, string | null>();
  for (const define of children(first(series, "TimeDefines"), "TimeDefine").slice(0, LIMITS.slots)) {
    const id = attribute(define, "timeId");
    if (id != null && !times.has(id)) times.set(id, read(define, "DateTime"));
  }
  const wanted = new Set(shown.map((row) => row.code)), peaks = new Map<string, string | null>();
  for (const item of children(series, "Item")) {
    const code = read(first(item, "Area"), "Code");
    // 同じ Code の Item は最初の 1 つだけ。
    if (code == null || !wanted.has(code) || peaks.has(code)) continue;
    let peak = 0, ref: string | null = null;
    for (const node of windValues(item).slice(0, LIMITS.slots)) {
      const value = percentOf(scalar(node));
      if (value != null && value > peak) { peak = value; ref = attribute(node, "refID"); }
    }
    const raw = ref == null ? null : times.get(ref) ?? null;
    peaks.set(code, raw != null && validReportDateTime(raw) ? raw : null);
  }
  return { rows: shown.map((row) => ({ prefecture: row.prefecture, area: row.area, percent: row.percent, peakRaw: peaks.get(row.code) ?? null })), others: order.length - shown.length };
}

// ---- 取り直しの採用で端末に出す報（P4-TR-AC01〜AC03・AC05） ----
// 無いと、切断中に出た警報の区域・高さ・到達予想が次の報まで端末に出ない。本文を 1 通当てるたびに noteRecovered が控え、採用の時に recoveredReports が 1 度だけ決める。
// 気象のほかは subject ごとに最後に採った 1 報だけを出す（途中の報を出すと、その後の解除・取消が出ずに古い警報が残る）。気象は全国と府県の報が同じ区域を重ねて語るので、行ごとに追う。
type Units = Readonly<Partial<RuntimeUnitStates>>;
type AcceptedOutcomes = readonly RuntimePublishedOutcome[];
// 気象の今の値の 1 行。region は区域、key は数える物（区域×Code）、source は元の報の入力 ID。
type Row = Readonly<{ region: string; key: string; top: boolean; source: string }>;
// 材料は本文を当てた時に作り、本文は持たない（P4-RDG-AC05）。
// last: 気象と地震のほかの subject ごとの、今の記録の元になった最後の報の材料。said は報の字で前の段が対象だったか、ended はその報が警報を終わらせたか（解除・取消。土砂は記録ごと消えることがある）。当てた順。
// 気象だけ — moved: 特別警報の行を最後に消した（取消では替えた）入力。said: 報の字で前の段が特別警報だった行。held: 府県ごとの、材料を持ち続ける元の報。reports は当てた順の材料で、null は出さない報（VPNO50）。
// 地震だけ — quakes: 地震と種類ごとの、最後に採った 1 通。当てた順。
type RecoveryTrack = Readonly<{ last: Map<string, Readonly<{ report: TerminalReport; said: boolean; ended: boolean }>>;
  moved: Map<string, string>; said: Map<string, ReadonlySet<string>>; held: Map<string, ReadonlySet<string>>; reports: Map<string, TerminalReport | null>; quakes: Map<string, Quake> }>;
// rank は最大震度の段で、無い・読めない・取消は null（その種類は無い物とする、P4-RDG-AC01）。report は 6 弱以上の報だけが持つ（P4-RDG-RES-02）。
type Quake = Readonly<{ eventId: string; rank: number | null; sentMs: number; report: TerminalReport | null }>;
const recoveryTrack = (): RecoveryTrack => ({ last: new Map(), moved: new Map(), said: new Map(), held: new Map(), reports: new Map(), quakes: new Map() });
const keyOf = (...parts: readonly (string | number)[]): string => parts.join("\u0000");
const volcanoTop = (code: string): boolean => /^[12][45]$/.test(code);
const lastKind = (parent: XmlElement | null): string | null => text(first(parent, "LastKind"), "Code");

const lapsedIn = (value: Readonly<{ effective: string; expiryPending?: boolean }>): boolean => value.effective === "expired" || value.expiryPending === true;
const endedIn = ({ effective }: Readonly<{ effective: string }>): boolean => effective !== "active" && effective !== "expired";
// 気象のほかの、対象の段（P4-TR-AC01）と元の報を unit ごとに読む。lapsed は期限切れ（時計を確かめる前の expiryPending も）で、現況に出ないので対象の段に数えない。ended は解除・終了・取消。
// shortcut: 記録は subject で線形に探す（採用 1 回で報 300 × 記録 512 まで、P4-TR-RES-02 の測りで 13 ms）。上限を増やす時は索引にする
function recordAt(unit: RuntimeUnitId, units: Units, subject: string): Readonly<{ top: boolean; lapsed: boolean; ended: boolean; source: string | undefined }> | null {
  const at = <T extends Readonly<{ subject: string }>>(records: readonly T[] | undefined): T | undefined => records?.find((item) => item.subject === subject);
  switch (unit) {
    case "U-T": {
      const found = at(units["U-T"]?.forecasts);
      return found == null ? null : { source: found.source.inputId, lapsed: false, ended: endedIn(found), top: found.areas.some((area) => AREA_RANK[area.areaClass] >= AREA_RANK.warning)
        || found.unkeyedAreas.some((area) => AREA_RANK[KIND_CLASS.get(area.kindCode) ?? "unknown"] >= AREA_RANK.warning) };
    }
    // source は陸上の報（VFVO50）の側だけ。海上の報（VFSV）が新しくても、陸上の区分の元は変わらない。
    case "U-V": {
      const found = at(units["U-V"]?.alerts);
      return found == null ? null : { source: found.source?.inputId, lapsed: false, ended: endedIn(found), top: found.effective === "active" && [found.kind, found.landKind].some((kind) => kind != null && volcanoTop(kind.code)) };
    }
    case "U-N": { const found = at(units["U-N"]?.currents); return found == null ? null : { source: found.source.inputId, lapsed: lapsedIn(found), ended: endedIn(found), top: found.effective === "active" && !lapsedIn(found) }; }
    case "U-L": {
      const found = at(units["U-L"]?.currents);
      return found == null ? null : { source: found.source.inputId, lapsed: lapsedIn(found), ended: endedIn(found), top: found.effective === "active" && !lapsedIn(found) && found.kinds.some((group) => group.level === 5) };
    }
    case "U-R": {
      const found = at(units["U-R"]?.currents);
      // 段の読めない続報は前の値を引き継ぐだけで source が新しくなる（basisReportDateTimeRaw）。値の元の報ではない。
      return found == null ? null : { source: found.effective === "active" && found.basisReportDateTimeRaw != null ? undefined : found.source.inputId, lapsed: lapsedIn(found), ended: endedIn(found),
        top: found.effective === "active" && !lapsedIn(found) && found.kinds.some((group) => group.level === 5) };
    }
    default: return null;
  }
}

// この本文が今の記録の元になった subject。容量で入らなかった報と、一緒に期限や容量で消えた別の subject は入らない。
function takenSubjects(unit: RuntimeUnitId, after: Units, outcomes: AcceptedOutcomes, material: DecodedMaterial): readonly string[] {
  const accepted = outcomes.flatMap(({ unit: owner, outcome }) => owner === unit && outcome.kind === "accepted" ? [outcome] : []);
  // 発表から 48 時間を過ぎた土砂の解除は、記録が残らず subjects が空になる（P4-L48-AC04 (5)）。
  if (unit === "U-L") return accepted.length === 0 ? [] : [`${material.operation}/${material.headType}/${text(first(material.xml, "Control"), "EditorialOffice") ?? ""}`];
  return [...new Set(accepted.flatMap((outcome) => outcome.subjects.map((item) => item.subject)))].filter((subject) => recordAt(unit, after, subject)?.source === material.inputId);
}

// 報の字で、前の段が対象だったと分かるか（前の区分 LastKind と、津波の「警報解除」）。洪水と南海トラフの電文は前の区分を持たない。
function saidTop(unit: RuntimeUnitId, material: DecodedMaterial): boolean {
  if (material.infoTypeRaw.trim() === "取消") return false; // 取消の本文に残った区分は、取り消した報の物
  const body = first(material.xml, "Body");
  switch (unit) {
    case "U-T": return children(first(first(body, "Tsunami"), "Forecast"), "Item").some((item) => {
      const category = first(item, "Category"), kind = first(category, "Kind"), before = lastKind(category);
      return kindCodeOf(text(kind, "Code"), text(kind, "Name")) === "50" || before != null && AREA_RANK[KIND_CLASS.get(before) ?? "unknown"] >= AREA_RANK.warning;
    });
    case "U-V": return children(body, "VolcanoInfo").flatMap((info) => children(info, "Item")).some((item) => volcanoTop(lastKind(item) ?? "")
      && children(item, "Areas").some((areas) => attribute(areas, "codeType") === "火山名"));
    case "U-L": return children(body, "Warning").flatMap((warning) => children(warning, "Item")).flatMap((item) => children(item, "Kind")).some((kind) => landslideLevel(lastKind(kind) ?? "") === 5);
    default: return false;
  }
}

function weatherRows(units: Units, place: string): readonly Row[] {
  return (units["U-W"] == null ? [] : areaEntry(units["U-W"], place)?.cells ?? []).map((cell) => {
    const region = keyOf(place, cell.type, cell.areaCode);
    return { region, key: keyOf(region, cell.code ?? ""), top: cell.code != null && weatherLevel(cell.code) === "top" && !NOT_CURRENT.has(cell.status), source: cell.source.inputId };
  });
}
const topsOf = (rows: readonly Row[]): ReadonlyMap<string, string> => new Map(rows.filter((row) => row.top).map((row) => [row.key, row.source]));
// この本文で替わった「運用区分と府県」。替わった報の object が載せる府県だけ。
function weatherPlaces(before: Units, after: Units): ReadonlySet<string> {
  const snapshots = (units: Units) => units["U-W"] == null ? [] : [...Object.values(units["U-W"].national), ...units["U-W"].partials];
  const old = new Set(snapshots(before)), now = new Set(snapshots(after));
  return new Set([...[...old].filter((item) => !now.has(item)), ...[...now].filter((item) => !old.has(item))]
    .flatMap((item) => areaKeys(item).flatMap(({ key, operation }) => operation === "normal" ? [key] : [])));
}
// 報の字で前の区分が特別警報だった行。区域だけで覚えると、負けた報が、同じ区域の別の現象の行だけで当たる。
function weatherSaid(material: DecodedMaterial): ReadonlySet<string> {
  return new Set(children(first(material.xml, "Body"), "Warning").flatMap((warning) => {
    const type = WARNING_TYPES.findIndex((item) => item === attribute(warning, "type"));
    return children(warning, "Item").flatMap((item) => {
      const code = text(first(item, "Area"), "Code");
      return code == null ? [] : children(item, "Kind").flatMap((kind) => weatherLevel(lastKind(kind) ?? "") === "top" ? [keyOf(material.operation, code.slice(0, 2), type, code, text(kind, "Code") ?? "")] : []);
    });
  }));
}

// 当て直しでは最初に当てた時の材料を使い回す（P4-RDG-RES-01。無いと、津波の 28 通の当て直しで緊急地震速報が 50 ms より長く待つ）。本文を放すと一緒に消える。
const made = new WeakMap<ParserMailboxItem, TerminalReport>();
function materialOf(item: ParserMailboxItem, material: DecodedMaterial, unit: RuntimeUnitId): TerminalReport | null {
  let report = made.get(item) ?? null;
  if (report == null) {
    report = terminalReport(material, unit, true);
    if (report == null) return null;
    // 材料の字は本文の字の一部を指すので、写さないと採用まで本文の全体が残る（P4-RDG-RES-02）。
    report = structuredClone(report);
    made.set(item, report);
  }
  return report;
}
// P4-RDG-AC01: 採った震度速報と震源・震度の報を、報そのものの震度で控える。発表から 24 時間を過ぎた報は記録に残らず subjects が空になり、容量で断った報は印（unavailable）だけになる。
const STRONG = 7; // safetyRank の 6 弱
// 「6未満」のように上の端しか分からない値は、6 弱以上と言えないので読めない物とする（P4-RDG-AC01 (b)）。範囲で書いた値も、取り直した報の側（1 つの字だけを読む）にそろえる。通知の段階（safetyRank）は、危ない側に読む。
const quakeRank = (value: SeismicIntensityValue): number | null => value.kind === "fromTo" || value.kind === "range" && value.bound === "upper" ? null : safetyRank(value);
// 前後の比べは U-Q の通知の判定（P4-NQ-AC05 (1)）と同じ。
const sentMs = (source: Readonly<{ controlDateTimeRaw: string; reportDateTimeRaw: string }>): number => { const at = Date.parse(source.controlDateTimeRaw); return Number.isFinite(at) ? at : Date.parse(source.reportDateTimeRaw); };
function noteQuake(quakes: RecoveryTrack["quakes"], outcomes: AcceptedOutcomes, material: DecodedMaterial): void {
  if (material.headType !== "VXSE51" && material.headType !== "VXSE53") return;
  if (!outcomes.some(({ unit, outcome }) => unit === "U-Q" && outcome.kind === "accepted" && outcome.subjects.every((subject) => subject.transition !== "unavailable"))) return;
  const node = first(first(first(first(material.xml, "Body"), "Intensity"), "Observation"), "MaxInt"), value = node == null ? undefined : leafValue(node);
  const eventId = material.eventIdRaw.trim(), key = keyOf(eventId, material.headType), rank = value == null || material.infoTypeRaw.trim() === "取消" ? null : quakeRank(value);
  const report = rank != null && rank >= STRONG ? terminalReport(material, "U-Q", true) : null;
  quakes.delete(key); // 消してから入れて、当てた順に並べる
  // 使い回しの表（made）には入れない。入れると、置き換えた報の材料が当て直し用の本文と一緒に採用まで残る（P4-RDG-RES-02）。写すのは materialOf と同じ理由。
  quakes.set(key, structuredClone({ eventId, rank,
    // 送信の時刻は U-Q の記録と同じ上限で読む。違うと、手元の報と比べる時と、一緒に取った報と比べる時で、前後が変わる。
    sentMs: sentMs({ reportDateTimeRaw: material.reportDateTimeRaw, controlDateTimeRaw: controlDateTimeOf(material.controlDateTimeRaw, REPORT_TIME_LIMIT) }),
    // 端末は head の番号と時刻で同じ報を見分ける（P4-RDG-AC02 (1)）ので、U-Q が地震を分けたのと同じ値にする。
    report: report == null ? null : { ...report, head: { ...report.head, eventId, reportDateTimeRaw: material.reportDateTimeRaw } } }));
}
// 1 つの地震で行にする 1 報。震度速報は、震度の読める震源・震度の報（この採用で採った物、無ければ採用の後の記録）より後に送信された時だけ見る。同じ強さなら震源・震度の報。
// kept は、採用の後の記録（通常の報の地震を EventID で引く）。
function quakePick(quakes: RecoveryTrack["quakes"], kept: ReadonlyMap<string, NonNullable<Units["U-Q"]>["earthquakes"][number]>, eventId: string): Quake | undefined {
  const quick = quakes.get(keyOf(eventId, "VXSE51")), detail = quakes.get(keyOf(eventId, "VXSE53"));
  if (quick?.rank == null) return detail;
  const known = detail == null ? kept.get(eventId)?.contributions.find((entry) => entry.family === "VXSE53" && entry.intensity != null && quakeRank(entry.intensity.maxInt) != null) : undefined;
  const after = detail == null ? known == null ? null : sentMs(known.source) : detail.rank == null ? null : detail.sentMs;
  return (after == null || quick.sentMs > after) && (detail?.rank == null || quick.rank > detail.rank) ? quick : detail;
}

// 候補へ本文を 1 通当てた前後を控える。比べるのは替わった所だけで、気象の負けた報の材料はここで放す。
function noteRecovered(track: RecoveryTrack, unit: RuntimeUnitId, before: Units, step: Readonly<{ state: Readonly<{ units: Units }>; outcomes: AcceptedOutcomes }>,
  item: ParserMailboxItem, result: ParserMailboxResult): void {
  const after = step.state.units;
  if (result.kind !== "decoded" || result.material.operation !== "normal") return;
  const { material } = result, { inputId } = item, { last, moved, said, held, reports } = track;
  if (unit === "U-Q") { noteQuake(track.quakes, step.outcomes, material); return; }
  if (before[unit] === after[unit]) return;
  if (unit !== "U-W") {
    const subjects = takenSubjects(unit, after, step.outcomes, material), report = subjects.length === 0 ? null : materialOf(item, material, unit);
    if (report != null) for (const subject of subjects) { last.delete(subject); last.set(subject, { report, said: saidTop(unit, material), ended: recordAt(unit, after, subject)?.ended ?? true }); } // 消してから入れて、当てた順に並べる
    return;
  }
  const places = weatherPlaces(before, after), restoring = material.infoTypeRaw.trim() === "取消";
  const rowsSaid = weatherSaid(material), suspects = new Set<string>([inputId]);
  if (rowsSaid.size > 0) said.set(inputId, rowsSaid);
  reports.set(inputId, item.headType === "VPNO50" ? null : materialOf(item, material, unit)); // 「特別警報の終了」の報知は取り直しでも出さない（P4-TR-D-VPNO50=A）
  for (const place of places) {
    const rows = weatherRows(after, place), old = topsOf(weatherRows(before, place)), now = topsOf(rows);
    for (const key of new Set([...old.keys(), ...now.keys()])) {
      if (old.get(key) === now.get(key)) continue;
      const known = moved.get(key);
      if (known != null) suspects.add(known);
      // 取消で戻った行は、元の報でなく取消の報が替えた（P4-TR-AC01）。
      if (!now.has(key) || restoring) moved.set(key, inputId); else moved.delete(key);
    }
    for (const id of held.get(place) ?? []) suspects.add(id);
    held.set(place, new Set(rows.filter((row) => row.top || said.get(row.source)?.has(row.key)).map((row) => row.source)));
  }
  const kept = (id: string): boolean => [...moved.values()].includes(id) || [...held.values()].some((ids) => ids.has(id));
  for (const id of suspects) if (!kept(id)) { reports.delete(id); said.delete(id); }
}

// 気象で出す報と、特別警報を下げた・終わらせた・取り消した報か（AC01 の (b)）。winners は採用の後の特別警報の行の元の報。
function weatherPicks(track: RecoveryTrack, live: Units, adopted: Units): Readonly<{ picked: ReadonlyMap<string, boolean>; winners: ReadonlySet<string> }> {
  const picked = new Map<string, boolean>(), winners = new Set<string>();
  const pick = (id: string | undefined, lowered: boolean): void => { if (id != null) picked.set(id, lowered || picked.get(id) === true); };
  for (const place of track.held.keys()) {
    const before = weatherRows(live, place), after = weatherRows(adopted, place), old = topsOf(before), now = topsOf(after);
    for (const [key, source] of now) { winners.add(source); if (old.get(key) !== source) pick(track.moved.get(key) ?? source, track.moved.has(key)); }
    for (const key of old.keys()) if (!now.has(key)) pick(track.moved.get(key), true);
    // 特別警報の行が手元に無い区域は、今の行の元の報の字（前の区分）で決める。行があった区域では、消した報を出すので重ねない（消したのが出さない VPNO50 の時は字で決める。AC01）。
    const told = new Set(before.flatMap((row) => row.top && track.reports.get(track.moved.get(row.key) ?? "") !== null ? [row.region] : []));
    for (const row of after) if (!row.top && !told.has(row.region) && track.said.get(row.source)?.has(row.key) === true) pick(row.source, true);
  }
  return { picked, winners };
}

// 採用の直前の live と、期限も当て終えた採用の後を 1 度だけ比べて、出す報の材料を受けた順に選ぶ（P4-TR-D-RULE=A・D-MATERIAL=B）。
function recoveredReports(track: RecoveryTrack, unit: RuntimeUnitId, live: Units, adopted: Units): readonly Readonly<{ report: TerminalReport; always: boolean }>[] {
  if (unit === "U-Q") {
    const kept = new Map((adopted["U-Q"]?.earthquakes ?? []).flatMap((event) => event.operation === "normal" ? [[event.eventId, event] as const] : []));
    return [...track.quakes.values()].flatMap((quake) => quake.report != null && quakePick(track.quakes, kept, quake.eventId) === quake ? [{ report: quake.report, always: false }] : []);
  }
  if (unit !== "U-W") {
    const chosen = new Set([...track.last].flatMap(([subject, { report, said, ended }]) => {
      const now = recordAt(unit, adopted, subject);
      // 採用の後に期限が切れている報と、後の別の報に容量で押し出された報は、もう今の値でないので出さない（P4-TR-AC01）。
      // 終わらせた報は、その記録が保持の期限（土砂は 48 時間）や押し出しで消えても出す。出さないと端末に古い警報が残る。
      if (now == null ? !ended : now.lapsed) return [];
      return recordAt(unit, live, subject)?.top === true || now?.top === true || said && now != null ? [report] : [];
    }));
    return [...chosen].map((report) => ({ report, always: false }));
  }
  const { picked, winners } = weatherPicks(track, live, adopted);
  // その採用で気象の通知が新しく作られたら、同じ全国の表でも出す（AC03 (5)）。
  const rung = new Set(live["U-W"]?.intents.map((intent) => intent.id));
  const rang = adopted["U-W"]?.intents.some((intent) => intent.operation === "normal" && !rung.has(intent.id)) === true;
  return [...track.reports].flatMap(([id, report]) => {
    const lowered = picked.get(id);
    // 特別警報の区域が全部、別の新しい報に負けた全国の表は、段を下げた報でも出さない（P4-TR-D-MIXED=A・AC02 の (iv)）。
    if (lowered == null || report == null || report.kind === "short" && report.national != null && report.level === "top" && !winners.has(id)) return [];
    return [{ report, always: lowered || rang }];
  });
}

export { inputTerminal, noteRecovered, recoveredReports, recoveryTrack, terminalReport };
export type { RecoveryTrack };
