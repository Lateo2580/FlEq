import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DecodedMaterial } from "../../contracts/p1-parser-boundary.types";
import type { EewUnitState } from "../../contracts/p2-eew-unit.types";
import type { JsonValue, RuntimeDisplayChange, RuntimePublishedOutcome } from "../../contracts/p2-shared-runtime.types";
import type { ListHead } from "../../contracts/p3-recovery.types";
import type { ExecutionPlace } from "../../contracts/p3-execution-split.types";
import type { TsunamiAreaClass, TsunamiUnitState } from "../../contracts/p3-tsunami-unit.types";
import type { KnownCodeTable } from "../../contracts/p4-gis-assets.types";
import type { DisplayWireSnapshot, WireDetailRequest } from "../../contracts/p4-display-wire.types";
import known from "../../assets/gis/known-codes.v1.json";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { WALK_ORDER, buildDigest } from "../../src/recovery/recovery";
import { deadlineOwner, detailOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import type { OwnerState } from "../../src/runtime/owner-runtime";
import { classifyHeadType, executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import { projectDisplayWire } from "../../src/view-projector/display-wire";
import type { DisplayWireInput, DisplayWireResult, DisplayWireState } from "../../src/view-projector/display-wire";
import { projectSnapshot } from "../../src/view-projector/view-projector";
import { runStage1 } from "../disaster/runner";
import { shiftTimestamps } from "../eew-e01/frames.mjs";
import { readScenario } from "../disaster/scenario";
import type { Scenario } from "../disaster/scenario";
import { synthesize } from "../disaster/synth";
import type { Frame } from "../disaster/synth";
import { vxse53 } from "../seismic-unit/seismic-fixture";
import { clock, decodeXml, receive as receiveTsunami } from "../tsunami-unit/tsunami-fixture";
import { baseInput, eewStep, eewXml, emptyEew, emptyTsunami, material, projected, quietLosses, reportTime, wire } from "./display-wire-fixture";
import type { EewArea } from "./display-wire-fixture";

// P4-DISPLAY-CAPACITY-001 の T06（通常合法最大の manifest、E13a、表 §8）。

// composition root が import する新しい経路の射影を包み、公開した snapshot の全体の byte と要約の数を数える（runner.ts は変えない）。
const seen = vi.hoisted(() => ({ publications: [] as { bytes: number; protectedSummaries: number; summaries: number }[] }));
vi.mock("../../src/view-projector/display-wire", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/view-projector/display-wire")>();
  return { ...actual, projectDisplayWire: (...args: Parameters<typeof actual.projectDisplayWire>) => {
    const result = actual.projectDisplayWire(...args);
    if (result.kind === "projected") {
      const current = result.snapshot.current;
      seen.publications.push({ bytes: Buffer.byteLength(JSON.stringify(result.snapshot)),
        protectedSummaries: [current.eew, current.tsunami, current.earthquake].filter((domain) => "delivery" in domain).length,
        summaries: Object.values(current).filter((domain) => "delivery" in domain && domain.delivery === "summary").length });
    }
    return result;
  } };
});
beforeEach(() => { seen.publications = []; });

const MIB = 1_048_576;
const table: KnownCodeTable = known;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const fixture = (name: string) => readFileSync(`test/fixtures/${name}.xml`, "utf8");
type Views = DisplayWireInput["views"];
async function baseViews(): Promise<Views> {
  const { input } = await baseInput();
  return { eew: input.eew, tsunami: input.tsunami, earthquake: input.earthquake, weatherCurrent: input.weatherCurrent, weatherTimeseries: input.weatherTimeseries,
    nankai: input.nankai, volcano: input.volcano, landslide: input.landslide, flood: input.flood, briefing: input.briefing, localBulletins: input.localBulletins,
    typhoon: input.typhoon };
}
async function project(views: Views, changes: readonly RuntimeDisplayChange[], previous: DisplayWireState | null): Promise<DisplayWireResult> {
  const { input } = await baseInput();
  return projectDisplayWire({ projection: { ...input, displayChanges: changes }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses }, previous);
}

// owner に 1 通ずつ通す（display-vocab.test.ts の receive と同じ）。
const AT_MS = Date.parse("2099-01-01T09:00:00+09:00");
const empty = (place: ExecutionPlace, wallTimeMs = AT_MS): OwnerState => restoreOwner({ runId: "run", place, clock: { wallTimeMs, monotonicMs: 1 },
  restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
let sequence = 0;
function receive(xml: string, headType: string, owner: OwnerState | null = null, wallTimeMs?: number) {
  const decoded: DecodedMaterial = material(xml, headType);
  const at = Date.parse(decoded.reportDateTimeRaw);
  return receiveOwner(owner ?? empty(placeOfHeadType(headType)), { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } },
    { wallTimeMs: wallTimeMs ?? (Number.isFinite(at) ? at + 1000 : AT_MS), monotonicMs: ++sequence }, linkedUnitTable);
}
function withViews(views: Views, step: ReturnType<typeof receive>): Views {
  let next = views;
  for (const view of step.views) {
    if (view.unit === "U-E") next = { ...next, eew: view };
    if (view.unit === "U-T") next = { ...next, tsunami: view };
    if (view.unit === "U-Q") next = { ...next, earthquake: view };
    if (view.unit === "U-W") next = { ...next, weatherCurrent: view };
    if (view.unit === "U-R") next = { ...next, flood: view };
    if (view.unit === "U-B") next = { ...next, briefing: view };
    if (view.unit === "U-Y") next = { ...next, typhoon: view };
  }
  return next;
}
// 詳細の part=item の 1 応答（http-sse が直列化する {streamId, ...答え}、streamId は composition root の randomUUID の 36 字）。量る項目は、unit の記録から
// 先に組んだ id（unit・operation・subject の sha256、P4-DV の項目の id）で選ぶ。記録が 0 件か、snapshot にその id が無ければ落ちる。
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
async function itemAnswers(xml: string, headType: string, unit: "U-Y" | "U-R"): Promise<readonly number[]> {
  const step = receive(xml, headType);
  const typhoon = step.state.units["U-Y"], flood = step.state.units["U-R"];
  const records = unit === "U-Y" ? typhoon?.probability ?? [] : flood?.currents ?? [];
  expect(records.length).toBeGreaterThan(0);
  const snapshot = projected(await project(withViews(await baseViews(), step), step.displayChanges, null)).snapshot;
  const domain = unit === "U-Y" ? snapshot.current.typhoon : snapshot.current.flood;
  return records.map((record) => {
    const id = sha([unit, record.operation, record.subject]);
    const item = domain.delivery === "full" ? domain.wire.items.find((entry) => entry.id === id) : undefined;
    if (item == null) throw new Error(`${unit} item ${record.subject} is not in the snapshot`);
    const response = detailOwner(step.state, { unit, part: "item", id, revision: item.rev } satisfies WireDetailRequest);
    expect(response.kind).toBe("ok");
    return bytes({ streamId: "0".repeat(36), ...response });
  });
}

// E4: VXSE45 の写しの EventID と区域を替え、既知の細分区域 188 を全部持たせる（段は EventID ごとにずらす）。
const LEVELS = ["1", "2", "3", "4", "5-", "5+", "6-", "6+"] as const;
const STAGE: Readonly<Record<string, number>> = { "1": 1, "2": 2, "3": 3, "4": 4, "5-": 5, "5+": 6, "6-": 7, "6+": 8 };
const levelOf = (event: number, area: number) => LEVELS[(event + area) % LEVELS.length];
function e4Xml(event: number): string {
  const areas = table.forecastLocalE.map(({ code }, index) => `<Pref><Name>県</Name><Code>9380</Code><Area><Name>区域${code}</Name><Code>${code}</Code>`
    + `<Category><Kind><Name>緊急地震速報（予報）</Name><Code>10</Code></Kind></Category><ForecastInt><From>${levelOf(event, index)}</From><To>${levelOf(event, index)}</To></ForecastInt></Area></Pref>`).join("");
  return fixture("77_01_01_240613_VXSE45").replace("<EventID>20240417231454</EventID>", `<EventID>2024041723${String(event).padStart(4, "0")}</EventID>`)
    .replace("</ForecastLgInt></Forecast>", `</ForecastLgInt>${areas}</Forecast>`);
}
function e4State(): Readonly<{ state: EewUnitState; changes: RuntimeDisplayChange[] }> {
  let state = emptyEew();
  const changes: RuntimeDisplayChange[] = [];
  for (let event = 0; event < 6; event++) {
    const step = eewStep(state, e4Xml(event), "VXSE45");
    state = step.state;
    changes.push(...step.displayChanges);
  }
  return { state, changes };
}
// E5: VTSE41 の写しの予報区を既知の 66 区域（区分を混ぜる）とコードの無い 8 行にし、付加文を 2,048 byte に収める。EventID ごとに区分をずらす。
const KINDS = [["52", "大津波警報", "majorWarning"], ["51", "津波警報", "warning"], ["62", "津波注意報", "advisory"], ["71", "津波予報（若干の海面変動）", "forecast"]] as const;
const RANK: Readonly<Record<TsunamiAreaClass, number>> = { none: 0, released: 0, forecast: 1, advisory: 2, warning: 3, unknown: 3, majorWarning: 4 };
const kindOf = (event: number, area: number) => KINDS[(event + area) % KINDS.length];
const tsunamiId = (event: number) => `2016090107${String(event).padStart(2, "0")}00`;
function e5Forecast(event: number): string {
  const item = (area: string, kind: readonly [string, string, string]) => `<Item><Area>${area}</Area><Category><Kind><Name>${kind[1]}</Name><Code>${kind[0]}</Code></Kind></Category></Item>`;
  const items = [...table.tsunamiArea.map(({ code, name }, index) => item(`<Name>${name}</Name><Code>${code}</Code>`, kindOf(event, index))),
    ...Array.from({ length: 8 }, (_, index) => item(`<Name>コードの無い予報区${index}</Name>`, kindOf(event, index)))].join("");
  // 写しの元は訓練の報なので、運用を通常にする（塗りの合成は通常の報だけ）。
  return fixture("32-39_12_02_250206_VTSE41").replace("<Status>訓練</Status>", "<Status>通常</Status>").replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${tsunamiId(event)}</EventID>`)
    .replace(/(<\/CodeDefine>)[\s\S]*?(<\/Forecast>)/, `$1${items}$2`).replace(/(<WarningComment codeType="固定付加文">\s*<Text>)[^<]*(<\/Text>)/, `$1${"あ".repeat(682)}$2`);
}
// 観測: VTSE51 の写しに観測の節（Observation）を足し、既知の 66 区域に写しの観測点を 1 つずつ置く（72 点から順に、高さは観測の形）。
function e5Observation(): string {
  const xml = fixture("32-39_11_03_250206_VTSE51");
  const stations = [...xml.matchAll(/<Station><Name>([^<]*)<\/Name><Code>(\d+)<\/Code>/g)].map((match) => [match[1], match[2]] as const);
  const items = table.tsunamiArea.map(({ code, name }, index) => `<Item><Area><Name>${name}</Name><Code>${code}</Code></Area><Station><Name>${stations[index][0]}</Name>`
    + `<Code>${stations[index][1]}</Code><MaxHeight><Condition>観測中</Condition><jmx_eb:TsunamiHeight type="これまでの最大波の高さ" unit="m">0.${index % 9 + 1}</jmx_eb:TsunamiHeight>`
    + "</MaxHeight></Station></Item>").join("");
  return xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${tsunamiId(0)}</EventID>`).replace("</Forecast>", `</Forecast><Observation>${items}</Observation>`);
}
function e5State(): Readonly<{ state: TsunamiUnitState; changes: RuntimeDisplayChange[] }> {
  let state = emptyTsunami();
  const changes: RuntimeDisplayChange[] = [];
  const step = (xml: string, headType: "VTSE41" | "VTSE51") => {
    const done = receiveTsunami(state, decodeXml(xml, headType), clock(Date.parse(/<ReportDateTime>([^<]+)/.exec(xml)![1]) + 1000));
    state = done.state;
    changes.push(...done.displayChanges);
  };
  for (let event = 0; event < 3; event++) step(e5Forecast(event), "VTSE41");
  step(e5Observation(), "VTSE51");
  return { state, changes };
}
// E4・E5 の期待集合（入力から組む）。
function expectE4(snapshot: DisplayWireSnapshot) {
  const eew = snapshot.current.eew.wire;
  expect([eew.cards.length, eew.omitted]).toEqual([6, 0]);
  for (const card of eew.cards) {
    const event = Number(card.eventId.slice(-4));
    expect("mini" in card ? card.mini : null).toEqual(table.forecastLocalE.map(({ code }, index) => [code, STAGE[levelOf(event, index)]]));
  }
  const composite = table.forecastLocalE.map(({ code }, index) => [code, Math.max(...[0, 1, 2, 3, 4, 5].map((event) => STAGE[levelOf(event, index)]))]);
  expect([...eew.composites[0]].sort()).toEqual(composite.sort());
}
function expectE5(snapshot: DisplayWireSnapshot) {
  const tsunami = snapshot.current.tsunami.wire;
  expect([tsunami.forecasts.length, tsunami.omittedEvents]).toEqual([3, 0]);
  for (const forecast of tsunami.forecasts) {
    const event = Number(forecast.eventId.slice(-4, -2));
    expect([forecast.omittedUnkeyed, forecast.unknownAreas, forecast.comment?.cut]).toEqual([0, 0, false]);
    expect(forecast.rows.map((row) => [row.c, row.k]).sort()).toEqual(table.tsunamiArea.map(({ code }, index) => [code, kindOf(event, index)[2]]).sort());
    expect(forecast.unkeyed.map((row) => [row.name.text, row.k])).toEqual(Array.from({ length: 8 }, (_, index) => [`コードの無い予報区${index}`, kindOf(event, index)[2]])
      .sort((left, right) => RANK[right[1] as TsunamiAreaClass] - RANK[left[1] as TsunamiAreaClass]));
  }
  const composite = table.tsunamiArea.map(({ code }, index) => [code, [0, 1, 2].map((event) => kindOf(event, index)[2]).reduce((top, kind) => RANK[kind] > RANK[top] ? kind : top)]);
  expect([...tsunami.composites[0].forecast].sort()).toEqual(composite.sort());
}

// E6 の部品。U-Q は B0 の最大の形の数（区分ごとに 9 行の 27 行、通常の報が既知の市町村 1,894 を全部持つ合成の段、長周期の見出し 2 件〔B0 の表の上限〕）。
// 長周期は synthetic_phase4a_VXSE62_special の写しの EventID と時刻を替えた 2 件。29 通とも報時刻は atMs。
type Inputs = readonly (readonly [xml: string, headType: string])[];
function quakeInputs(atMs: number): Inputs {
  const cities = table.city.map(({ code }, index) => `<City><Name>市${code}</Name><Code>${code}</Code><MaxInt>${["1", "2", "3", "4", "5-"][index % 5]}</MaxInt></City>`).join("");
  const at = new Date(atMs).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const lg = fixture("synthetic_phase4a_VXSE62_special"), lgAt = Date.parse("2026-08-01T21:02:00+09:00");
  return [...(["通常", "訓練", "試験"] as const).flatMap((operation, kind) => Array.from({ length: 9 }, (_, index) => [vxse53({
    eventId: `2099010109${String(kind * 9 + index).padStart(4, "0")}`, at, maxInt: "5-", operation, city: operation === "通常" ? cities : "" }), "VXSE53"] as const)),
  ...[0, 1].map((index) => [shiftTimestamps(lg, atMs - lgAt).replace(/<EventID>[^<]*<\/EventID>/, `<EventID>2099010109${String(20 + index).padStart(4, "0")}</EventID>`), "VXSE62"] as const)];
}
// E6 の 9 分野（P4-DC2-D-COUNT=A）: repo の fixture の写しの subject の鍵だけを替え、件数は unit の受理と保持の上限の内で取る。U-B は VPBS50 の EventID の
// 系列の部（「_」より前）を替えた 256 通（briefing-unit.ts の CURRENT_LIMIT）、U-R は VXKO50 の EventID を替えた 120 河川（上限 512 の内）、U-W は E3 の 3 通。
// 通知は P2-A8-RES-03 の上限の 64 件で、同じ受信の列を射影ごとに旧の射影（projectSnapshot）へ通した state.notices（composition root が新しい経路に渡す欄）。
// U-W の subject は運用区分・family・官署で 1 つ（weather-current.ts の candidateTarget）なので、15_16_02_251222_VPWW57 の写しの Status と EditorialOffice を
// repo の fixture の EditorialOffice の実の官署 22 × 運用区分 3 の先頭 64 に替えた初報を E3 と同じ U-W の owner で受け、その後に取消
// （weather-current-unit.test.ts の cancellation と同じ形）を受ける。履歴の無い取消は historyUnavailable の unavailable になる。
// 群ごとに、群の先頭の報時刻を startMs へ動かす（P4-DC2-AC05。E3 の 3 通は同じ subject の版の順なので、群の中の 0・60・120 秒の差を保つ）。
const moved = (xml: string, startMs: number, originMs = reportTime(xml)) => shiftTimestamps(xml, startMs - originMs);
const E3_DAY = ["synthetic_VPWS50_national_0907_1300", "synthetic_VPWS50_national_training_0907_1301", "synthetic_VPWS50_national_0907_1302"];
const E6_GROUPS: readonly ((startMs: number) => Inputs)[] = [
  (start) => [0, 1, 2, 3, 4, 5].map((event) => [moved(e4Xml(event), start), "VXSE45"] as const),
  (start) => [...[0, 1, 2].map((event) => [moved(e5Forecast(event), start), "VTSE41"] as const), [moved(e5Observation(), start), "VTSE51"] as const],
  quakeInputs,
  (start) => { const vpbs = fixture("82_01_01_260324_VPBS50");
    return Array.from({ length: 256 }, (_, index) => [moved(vpbs.replace("<EventID>JPTE202309081000_", `<EventID>JPTE${String(index).padStart(12, "0")}_`), start), "VPBS50"] as const); },
  (start) => { const vxko = fixture("16_12_01_260312_VXKO50");
    return Array.from({ length: 120 }, (_, index) => [moved(vxko.replace("<EventID>830303000101</EventID>", `<EventID>${830303000101 + index}</EventID>`), start), "VXKO50"] as const); },
  (start) => E3_DAY.map((name) => [moved(fixture(name), start, reportTime(fixture(E3_DAY[0]))), "VPWS50"] as const),
  (start) => officeWarnings(false, start),
  (start) => officeWarnings(true, start),
];
const OFFICES = ["和歌山地方気象台", "大阪管区気象台", "仙台管区気象台", "福岡管区気象台", "福井地方気象台", "銚子地方気象台", "稚内地方気象台", "彦根地方気象台", "熊谷地方気象台",
  "富山地方気象台", "網走地方気象台", "室蘭地方気象台", "佐賀地方気象台", "金沢地方気象台", "福島地方気象台", "京都地方気象台", "松江地方気象台", "長野地方気象台", "熊本地方気象台",
  "長崎地方気象台", "山形地方気象台", "高松地方気象台"];
function officeWarnings(cancel: boolean, startMs: number): Inputs {
  const shifted = moved(fixture("15_16_02_251222_VPWW57"), startMs);
  const body = cancel ? shifted.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>").replace(/<Body[\s\S]*<\/Body>/, "<Body/>") : shifted;
  return ["通常", "訓練", "試験"].flatMap((status) => OFFICES.map((office) => [body.replace(/<Status>[^<]*</, `<Status>${status}<`)
    .replace(/<EditorialOffice>[^<]*</, `<EditorialOffice>${office}<`), "VPWW57"] as const)).slice(0, 64);
}
// 共通部の digest は製品と同じく WALK_ORDER の 11 unit（U-E は一覧に出ない）を buildDigest に渡して作る。各 unit の見出しは、その unit に属する repo の
// fixture のうち digest の 1 件（256 byte に切った後）が最も大きい報の Head の字で、unit ごとに 4 件（U-N は実の報の fixture が無く合成）。
const DIGEST_FIXTURES = ["32-39_11_11_250206_VTSE41", "44_03_01_200731_VFVO51", "32-35_03_02_240613_VXSE61", "synthetic_VYSE50_unknown_code", "15_16_02_251222_VPWW57",
  "15_16_01_241031_VPWW56", "16_11_01_260312_VXKO50", "81_07_01_260605_VPWP50_local_area", "82_01_02_250630_VPBS50", "88_01_01_250630_VMCJ54", "76_01_01_200630_VPTA50"];
function digestOfHeads(receivedAtMs: number) {
  const heads = new Map(DIGEST_FIXTURES.map((name) => {
    const xml = fixture(name), headType = /_([A-Z]{4}\d{2})(?:_|$)/.exec(name)![1], row = classifyHeadType(headType);
    const head = /<Head[^>]*>([\s\S]*?)<\/Head>/.exec(xml)![1];
    const text = (pattern: RegExp) => pattern.exec(head)?.[1] ?? null;
    return [row.status === "ready" ? row.unit : null, { headType, title: text(/<Title>([^<]*)<\/Title>/) ?? "", headline: text(/<Headline>\s*<Text>([^<]*)<\/Text>/),
      reportDateTime: text(/<ReportDateTime>([^<]+)/) }] as const;
  }));
  return buildDigest(WALK_ORDER.map((unit) => ({ unit, kind: "listed" as const, heads: [0, 1, 2, 3].map((index): ListHead => ({ ...heads.get(unit)!, id: `${unit}-${index}`, unit,
    receivedAtMs: receivedAtMs + index, operation: "normal", infoType: "発表", serial: "1", eventId: null, controlDateTime: null, controlStatus: "通常", test: false,
    editorialOffice: null })) })), {}).digest;
}
const VOCAB_KEYS = ["weatherCurrent", "weatherTimeseries", "nankai", "volcano", "landslide", "flood", "briefing", "localBulletins", "typhoon"] as const;
const B_ORDER = ["weatherTimeseries", "localBulletins", "typhoon", "briefing", "landslide", "flood", "weatherCurrent", "volcano", "nankai"] as const;
const fullTotalOf = (snapshot: DisplayWireSnapshot) => VOCAB_KEYS.reduce((sum, key) => {
  const domain = snapshot.current[key];
  return domain.delivery === "summary" ? sum - bytes(domain) + domain.originalBytes : sum;
}, bytes(snapshot));
// runner が全部の入力を流した結果か（blocked は 0 フレームで返る、runner の blocked の枝）。
const isRecord = (value: JsonValue | undefined): value is Readonly<{ [key: string]: JsonValue }> => typeof value === "object" && value != null && !Array.isArray(value);
function expectRan(result: Readonly<Record<string, JsonValue>>, scenario: Scenario) {
  const timing = result["timing"];
  expect(result["status"]).not.toBe("blocked");
  expect([isRecord(timing) ? timing["frames"] : null, seen.publications.length > 0]).toEqual([scenario.kind === "ready" ? scenario.frames.length : -1, true]);
}

// 受入条件 P4-DC-AC06（E13a、統合担当の決め 1）。
describe("P4-DC-T06 acceptance: the normal legal maximum (E13a)", () => {
  it("E1: one U-Y probability item over every code-table area answers part=item within 65,536 bytes", async () => {
    // 確率を全部 100 にすると、1% 以上の区域だけを持つ unit がコード表の全区域を残す（そのままの電文より大きい）。
    const original = fixture("76_01_01_200630_VPTA50"), vpta = original.replace(/>(\d+)<\/FiftyKtWindProbability>/g, ">100</FiftyKtWindProbability>");
    const [all, untouched] = [await itemAnswers(vpta, "VPTA50", "U-Y"), await itemAnswers(original, "VPTA50", "U-Y")];
    expect(Math.max(...all)).toBeGreaterThan(Math.max(...untouched));
    expect(all.every((size) => size <= 65_536)).toBe(true);
  });

  it("E2: every U-R item of the largest real flood telegram answers part=item within 65,536 bytes", async () => {
    const sizes = await itemAnswers(fixture("16_12_01_260312_VXKO50"), "VXKO50", "U-R");
    expect(sizes.every((size) => size <= 65_536)).toBe(true);
  });

  it("E3: U-W stays full within 1 MiB for one national VPWS50 and for a day of normal and training national VPWS50", async () => {
    const one = receive(fixture("15_18_01_250630_VPWS50"), "VPWS50");
    const single = projected(await project(withViews(await baseViews(), one), one.displayChanges, null)).snapshot;
    expect([single.current.weatherCurrent.delivery, bytes(single) <= MIB]).toEqual(["full", true]);
    let owner: OwnerState | null = null, views = await baseViews(), previous: DisplayWireState | null = null, last: DisplayWireSnapshot | null = null;
    for (const name of ["synthetic_VPWS50_national_0907_1300", "synthetic_VPWS50_national_training_0907_1301", "synthetic_VPWS50_national_0907_1302"]) {
      const step = receive(fixture(name), "VPWS50", owner);
      owner = step.state;
      views = withViews(views, step);
      const result = await project(views, step.displayChanges, previous);
      previous = result.state;
      if (result.kind === "projected") last = result.snapshot;
    }
    expect(last == null ? null : [last.current.weatherCurrent.delivery, bytes(last.current.weatherCurrent) > 65_536, bytes(last) <= MIB]).toEqual(["full", true, true]);
  }, 120_000);

  it("E4・E5: the card limit of EEW and the tsunami event limit carry every known area, the composites match and nothing is omitted", async () => {
    const tsunami = e5State(), eew = e4State();
    // 射影の最初の step は view を覆う差分を要る（wire の covering。EEW の 6 件と津波の 3 件・観測 1 件の差分を全部渡す）。
    const snapshot = projected(await wire({ eew: eew.state, tsunami: tsunami.state }, [...eew.changes, ...tsunami.changes], null)).snapshot;
    expectE4(snapshot);
    expectE5(snapshot);
    // 観測点は詳細の stations のページで全部読める（66 区域に 1 点ずつ）。
    const base = empty("urgent"), unit = base.units["U-T"]!;
    const owner: OwnerState = { ...base, units: { ...base.units, "U-T": { ...unit, ...tsunami.state } } };
    const index = detailOwner(owner, { unit: "U-T", part: "index", revision: String(tsunami.state.contentRevision), page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
    const entry = index.entries.find((item) => item.part === "stations");
    if (entry == null || entry.part !== "stations") throw new Error("stations");
    const stations: number[] = [];
    for (let page = 0; ; page++) {
      const response = detailOwner(owner, { unit: "U-T", part: "stations", id: entry.id, revision: entry.revision, page });
      if (response.kind !== "ok" || response.part !== "stations") throw new Error("page");
      stations.push(...response.items.map((item) => item.index));
      if (page + 1 >= response.pageCount) break;
    }
    expect(stations).toEqual(Array.from({ length: 66 }, (_, index) => index));
  });

  it("E4b: one normal EEW over the card limit enters the composite at each area's maximum and counts as omitted", async () => {
    const AT = "2099-01-01T09:00:00+09:00";
    const at = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString().replace("Z", "+00:00");
    // 7 件目は 100 でほかより低く、101 でほかより高く、102 は 7 件目だけ（~/dev/p4-b1-many-eew-r1.md の F1 の組み方）。
    const reports: readonly (readonly EewArea[])[] = [[["100", "5+", "5+"]], [["101", "3", "3"]], [["105", "4", "4"]], [["106", "4", "4"]], [["107", "4", "4"]],
      [["110", "4", "4"]], [["100", "4", "4"], ["101", "6-", "6-"], ["102", "5-", "6-"]]];
    let state = emptyEew();
    const changes: RuntimeDisplayChange[] = [];
    reports.forEach((areas, index) => {
      const step = eewStep(state, eewXml({ eventId: `2099010100${String(index + 1).padStart(4, "0")}`, at: at(index + 1), areas }));
      state = step.state;
      changes.push(...step.displayChanges);
    });
    const { input } = await baseInput();
    const snapshot = projected(await project({ ...await baseViews(), eew: { ...input.eew, current: state.current, subjects: changes.flatMap((change) => change.after?.subjects ?? []) } },
      changes, null)).snapshot;
    const top = new Map<string, number>();
    for (const areas of reports) for (const [code, , to] of areas) top.set(code, Math.max(top.get(code) ?? 0, STAGE[to]));
    const eew = snapshot.current.eew.wire;
    expect([eew.cards.length, eew.omitted]).toEqual([6, 1]);
    expect([...eew.composites[0]].sort()).toEqual([...top].sort());
  });

  it("E6: with the protected three and the nine domains, notices and common part built from accepted inputs, the whole over 1 MiB stops in the B order and the E4・E5 sets stay whole", async () => {
    // 全部の報を 2026-09-07 13:00 から 1 本の単調な時計で、実行の場所ごとの owner（製品と同じ。U-B と U-R は同じ deferred の owner）で受け、owner の出力ごとに
    // 旧の射影と新しい経路へ同じ差分を渡す（composition-root.ts の project）。最後の受信の時計で、製品の 1 秒の tick と同じ期限の要求（deadlineOwner）を全部の owner に
    // 当ててから確かめる（P4-DC2-AC05。報の時刻が古いと U-B・U-R はここで期限が切れる）。並ぶのは、EEW の受信から最後まで 10 分未満（eew.ts の CURRENT_MS）で、
    // 取消 64 通が 60 秒の内（view-projector.ts の TTL）に届くときだけ。受信の時計は前の受信の 100 ms 後か報時刻の 1 秒後の遅い方、群の先頭は前の受信の次の整数秒。
    const START = Date.parse("2026-09-07T13:00:00+09:00"), STEP = 100, restoreMs = START - 1000;
    const { input } = await baseInput();
    const digest = digestOfHeads(restoreMs), owners = new Map<ExecutionPlace, OwnerState>(), pending: RuntimeDisplayChange[] = [];
    let views = await baseViews(), old = projectSnapshot({ ...input, nowMs: restoreMs, generatedAt: new Date(restoreMs).toISOString() }, null).state;
    let state: DisplayWireState | null = null;
    // 新しい経路の最初の射影は view を覆う差分を要るので、最初の群（EEW）を受け終わるまで新しい経路の差分を溜める。
    const publish = (nowMs: number, changes: readonly RuntimeDisplayChange[], outcomes: readonly RuntimePublishedOutcome[], wire: boolean): DisplayWireSnapshot | null => {
      // 保存の状態は受けた owner の unit の値（publisher の mirror と同じ出どころ）。
      const at = { nowMs, generatedAt: new Date(nowMs).toISOString(), persistence: { ...input.persistence,
        ...Object.fromEntries([...owners.values()].flatMap((owner) => Object.entries(owner.units).map(([unit, value]) => [unit, value.persistence]))) } };
      old = projectSnapshot({ ...input, ...at, ...views, displayChanges: changes, outcomes }, old).state;
      pending.push(...changes);
      if (!wire) return null;
      const result = projected(projectDisplayWire({ projection: { ...input, ...at, displayChanges: [...pending], recovery: { ...input.recovery, digest } },
        views, confirmation: input.confirmation, notices: old.notices, removalLoss: { ...quietLosses, at: nowMs } }, state));
      pending.length = 0;
      state = result.state;
      return result.snapshot;
    };
    let wall = START - STEP, groupStart = START;
    for (const [index, group] of E6_GROUPS.entries()) {
      for (const [xml, headType] of group(groupStart)) {
        wall = Math.max(wall + STEP, reportTime(xml) + 1000);
        const place = placeOfHeadType(headType), step = receive(xml, headType, owners.get(place) ?? empty(place, restoreMs), wall);
        owners.set(place, step.state);
        views = withViews(views, step);
        publish(wall, step.displayChanges, step.outcomes, index > 0);
      }
      if (index === 0) publish(wall, [], [], true);
      groupStart = Math.ceil((wall + 1) / 1000) * 1000;
    }
    const changes: RuntimeDisplayChange[] = [], outcomes: RuntimePublishedOutcome[] = [];
    for (const [place, owner] of owners) {
      const step = deadlineOwner(owner, { wallTimeMs: wall, monotonicMs: ++sequence }, linkedUnitTable);
      owners.set(place, step.state);
      views = withViews(views, step);
      changes.push(...step.displayChanges);
      outcomes.push(...step.outcomes);
    }
    const snapshot = publish(wall, changes, outcomes, true);
    if (snapshot == null) throw new Error("E6");
    const weather = owners.get("weatherCurrent")?.units["U-W"];
    expect([owners.get("deferred")?.units["U-B"]?.currents.length, owners.get("deferred")?.units["U-R"]?.currents.length,
      weather?.unavailable.filter((item) => item.reason === "historyUnavailable").length, snapshot.notices.length,
      snapshot.notices.filter((notice) => notice.unit === "U-W" && notice.source?.family === "VPWW57").length]).toEqual([256, 120, 64, 64, 64]);
    // digest は全部の unit が 3 件の上限で止まる（unit に属する報の見出しでは byte の上限 16,384 に届かない）。
    expect(digest.units.map((unit) => unit.kind === "listed" ? [unit.unit, unit.heads.length, Object.values(unit.omitted)] : null)).toEqual(WALK_ORDER.map((unit) => [unit, 3, [1]]));
    const commonOf = (snapshot: DisplayWireSnapshot) => bytes({ ...snapshot, current: {}, notices: [] });
    const parts = { common: commonOf(snapshot), digest: bytes(digest), notices: bytes(snapshot.notices), eew: bytes(snapshot.current.eew), tsunami: bytes(snapshot.current.tsunami),
      earthquake: bytes(snapshot.current.earthquake), total: bytes(snapshot), full: fullTotalOf(snapshot),
      fixed: bytes({ ...snapshot, current: { eew: snapshot.current.eew, tsunami: snapshot.current.tsunami, earthquake: snapshot.current.earthquake } }) };
    console.info(`[P4-DC-T06 E6] ${JSON.stringify(parts)}`);
    expect(parts.full).toBeGreaterThan(MIB);
    // B の順に 65,536 を越えた分野を要約にし、1,048,576 以下になった所で止まる: briefing・flood で止まり、65,536 を越えた U-W は full に残る。
    expect([B_ORDER.filter((key) => snapshot.current[key].delivery === "summary"), snapshot.current.weatherCurrent.delivery, bytes(snapshot.current.weatherCurrent) > 65_536])
      .toEqual([["briefing", "flood"], "full", true]);
    expect(bytes(snapshot)).toBeLessThanOrEqual(MIB);
    expect([snapshot.current.earthquake.wire.longPeriods.length, snapshot.current.earthquake.wire.omittedLongPeriods]).toEqual([2, 0]);
    expectE4(snapshot);
    expectE5(snapshot);
  });

  it("(2) keeps the protected three out of the summary on the new path for the input the old path summarizes (P3-DC-T09)", async () => {
    const MINUTE = 60_000, t0 = Date.parse("2026-06-26T00:00:00+09:00");
    const frames = synthesize("N1", 1, { t0Ms: t0 });
    const quake = Buffer.from(frames.filter((item) => item.headType === "VXSE53").reduce((a, b) => b.body.byteLength > a.body.byteLength ? b : a).body).toString("utf8");
    const forecast = Buffer.from(frames.find((item) => item.headType === "VTSE41")!.body).toString("utf8").replace(/<Comments>[\s\S]*?<\/Comments>/, "");
    const swap = (xml: string, index: number) => xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${20260626000100 + index}</EventID>`);
    const frame = (atMs: number, headType: string, xml: string): Frame => ({ atMs, headType, body: Buffer.from(xml), origin: "synthetic", source: "test" });
    const inputs = [0, 1, 2, 3].flatMap((index) => [...index < 3 ? [frame(t0 + index * MINUTE, "VXSE53", swap(quake, index))] : [],
      frame(t0 + index * MINUTE + 1_000, "VTSE41", swap(forecast, index))]);
    const scenario: Scenario = { kind: "ready", id: "P4-DC-T06", frames: inputs, digest: "P4-DC-T06", startMs: inputs[0].atMs, endMs: t0 + 10 * MINUTE, checkpoints: [],
      expectations: [], synth: null, t0: null };
    const { result } = await runStage1(scenario);
    expectRan(result, scenario);
    // 旧の経路はこの入力で U-T・U-Q を要約にする（P3-DC-T09）。新しい経路は保護 3 分野を要約にせず、全体は 1 MiB 以下。
    expect(result["status"]).toBe("Fail");
    expect(seen.publications.length).toBeGreaterThan(0);
    expect([Math.max(...seen.publications.map((item) => item.protectedSummaries)), Math.max(...seen.publications.map((item) => item.bytes)) <= MIB]).toEqual([0, true]);
  }, 120_000);
});

// E7（AC06 (3)）: 災害の日と実の採取物の日。採取物（repo の外）の dir を FLEQ_B1_E7_DATA で渡したときだけ流す。無ければ skip で、統合担当の配送の記録では blocked と数える。
const E7_DATA = process.env["FLEQ_B1_E7_DATA"];
describe.runIf(E7_DATA != null)("P4-DC-T06 E7: the disaster and archive days on the new path", () => {
  for (const id of ["N1", "N2", "N3", "W1:2026-06-03", "W1:2026-06-26", "W1:2026-09-21", "W2"]) {
    it(`${id}: no summary and every snapshot within 1 MiB`, async () => {
      const scenario = readScenario({ id, dataDir: E7_DATA ?? null, expectedDigest: null });
      expect(scenario.kind).toBe("ready");
      const { result } = await runStage1(scenario);
      expectRan(result, scenario);
      const most = Math.max(...seen.publications.map((item) => item.bytes));
      console.info(`[P4-DC-T06 E7] ${id} publications=${seen.publications.length} maxBytes=${most} summaries=${seen.publications.filter((item) => item.summaries > 0).length}`);
      expect([seen.publications.filter((item) => item.summaries > 0).length, most <= MIB]).toEqual([0, true]);
    }, 3_600_000);
  }
});
