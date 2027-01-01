import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellFrame, ShellFrameInput, ShellMapShapes, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { screenFrame } from "../../src/display/screen/frame";
import { readAnchors, readShapes } from "../../src/display/screen/map";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { eewStep, eewXml, emptyEew, fixture, wire } from "../display-wire/display-wire-fixture";
import { textOf } from "./screen-fixture";

type Input = readonly [xml: string, family: "VXSE43" | "VXSE45"];
// 公開を 1 回ずつ順に重ね、最後の公開の値を返す
async function play(...publishes: readonly (readonly Input[])[]): Promise<DisplayWireSnapshot> {
  let eew = emptyEew(), previous: DisplayWireState | null = null, snapshot: DisplayWireSnapshot | null = null;
  for (const inputs of publishes) {
    const changes: RuntimeDisplayChange[] = [];
    for (const [xml, family] of inputs) { const step = eewStep(eew, xml, family); eew = step.state; changes.push(...step.displayChanges); }
    const result = await wire({ eew }, changes, previous);
    if (result.kind !== "projected") throw new Error(result.kind);
    previous = result.state;
    snapshot = result.snapshot;
  }
  if (snapshot == null) throw new Error("no snapshot");
  return snapshot;
}

const required = <T>(value: T | null): T => { if (value == null) throw new Error("G0 の形でない"); return value; };
const shapeFile = (name: string): unknown => JSON.parse(readFileSync(join(__dirname, "../../assets/gis/shapes", `${name}.v1.json`), "utf8"));
const SHAPES: ShellMapShapes = { areas: required(readShapes(shapeFile("forecastLocalE.overview"))), anchors: required(readAnchors(shapeFile("forecastLocalE.anchors"))), pref: required(readShapes(shapeFile("pref.overview"))) };
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const draw = (snapshot: DisplayWireSnapshot | null, extra: Partial<ShellFrameInput> = {}, unsupported = false): ShellFrame => screenFrame({ state: { snapshot, unsupported, changed: [], detail: null },
  nowMs: Date.UTC(2026, 10, 25, 12, 34), page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell: IDLE, silent: false, map: SHAPES, tsunamiLines: null, ...extra });

// 期待の塗りは電文から作る: 区域の番号と、震度の上の値の色
const TOKENS: Readonly<Record<string, string>> = { "1": "int-1", "2": "int-2", "3": "int-3", "4": "int-4", "5-": "int-5m", "5+": "int-5p", "6-": "int-6m", "6+": "int-6p", "7": "int-7" };
const paintsOf = (...inputs: readonly Input[]): string[] => inputs.flatMap(([xml]) => [...xml.slice(xml.indexOf("<Body"))
  .matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>[\s\S]*?<ForecastInt>\s*<From>[^<]*<\/From>\s*<To>([^<]*)<\/To>/g)].map(([, code, to]) => `${code} ${TOKENS[to]}`)).sort();
const paintedOf = (frame: ShellFrame): string[] => frame.map.map((item) => `${item.code} ${item.token}`).sort();
type Mark = readonly [lat: number, lon: number, token: string, name: string | null, training: boolean];
const marksOf = (frame: ShellFrame): Mark[] => frame.marks.map((mark) => [mark.lat, mark.lon, mark.token, mark.label?.text ?? null, mark.label?.training ?? false]);

const BUNGO_WARNING: Input = [fixture("37_01_02_240613_VXSE43"), "VXSE43"];
const BUNGO_CANCEL: Input = [fixture("37_01_03_240613_VXSE43"), "VXSE43"];
const BUNGO_FIRST: Input = [fixture("77_01_01_240613_VXSE45"), "VXSE45"];
const BUNGO_WIDE: Input = [fixture("77_01_26_240613_VXSE45"), "VXSE45"];
const NOTO_PLUM: Input = [fixture("77_02_01_260101_VXSE45_PLUM"), "VXSE45"];
const NOTO: Input = [fixture("77_02_02_260101_VXSE45_MIXED"), "VXSE45"];
const synth = (n: number, options: Partial<Parameters<typeof eewXml>[0]>): Input => [eewXml({ eventId: `2099010100000${n}`, at: `2099-01-01T00:00:0${n}+09:00`, ...options }), "VXSE43"];
const SEVEN = synth(1, { areas: [["390", "7", "7"], ["370", "6+", "6+"]] });
const CROWD = ["622", "632", "752", "621", "751", "760", "750"].map((code, i) => synth(i + 1, { areas: [[code, "4", "4"]], hypocenter: `震源${i + 1}` }));
const DETECT_ONLY: Input = [BUNGO_FIRST[0].replace(/<OriginTime>[^<]*<\/OriginTime>/, "").replace("</Intensity>", "</Intensity><Text>最大予測震度のみ\n石川県能登地方　　震度５弱程度以上</Text>"), "VXSE45"];

// P4-EMAP-T01 受入条件（P4-EMAP-AC01・AC02）: 表 p4-eew-map-tables.md §1 の場面ごとに、地図に出る物
describe("P4-EMAP-T01 the EEW map scenes", () => {
  const table: readonly (readonly [name: string, publishes: readonly (readonly Input[])[], count: number, painted: readonly Input[], marks: readonly Mark[], title: string | null])[] = [
    ["M1 区域の多い報", [[BUNGO_WIDE]], 44, [BUNGO_WIDE], [[33.2, 132.4, "epicenter", "豊後水道", false]], "予測震度"],
    ["M2 震度 7", [[SEVEN]], 2, [SEVEN], [[33.2, 132.4, "epicenter", "豊後水道", false]], "予測震度"],
    ["M3 2 件が並ぶ", [[BUNGO_WARNING], [NOTO]], 39, [BUNGO_WARNING, NOTO], [[33.2, 132.4, "eq-a", "豊後水道", false], [37.5, 137.3, "eq-b", "石川県能登地方", false]], "予測震度"],
    ["M4 取消", [[BUNGO_WARNING], [BUNGO_CANCEL]], 0, [], [], null],
    ["M5 2 件のうち 1 件が取消", [[BUNGO_WARNING], [NOTO], [BUNGO_CANCEL]], 4, [NOTO], [[37.5, 137.3, "eq-b", "石川県能登地方", false]], "予測震度"],
    ["M6 訓練", [[synth(1, { status: "訓練", areas: [["622", "4", "4"]] })]], 0, [], [[33.2, 132.4, "ink-muted", "豊後水道", true]], null],
    ["M7 試験", [[synth(1, { status: "試験", areas: [["622", "4", "4"]] })]], 0, [], [], null],
    ["M8 カードに出ていない地震", [CROWD], 7, CROWD, ["a", "b", "c", "d", "e", "f"].map((letter, i): Mark => [33.2, 132.4, `eq-${letter}`, `震源${i + 1}`, false]), "予測震度"],
    ["M9 予測の区域が 0", [[BUNGO_FIRST]], 0, [], [[33.1, 132.4, "epicenter", "豊後水道", false]], "予測震度"],
    ["M10 最大予測震度のみ", [[DETECT_ONLY]], 0, [], [], null],
    ["M11 仮定震源要素", [[NOTO_PLUM]], 2, [NOTO_PLUM], [], "予測震度"],
  ];

  it("表 §1 の M1〜M11: 塗る区域と段、× 印の緯度と経度・色・名札、「予測震度」", async () => {
    for (const [name, publishes, count, painted, marks, title] of table) {
      const snapshot = await play(...publishes), frame = draw(snapshot);
      expect(snapshot.current.eew.wire.cards.length, name).toBeGreaterThan(0); // 値が届いていないための 0 件ではない
      expect([name, frame.map.length, paintedOf(frame)]).toEqual([name, count, paintsOf(...painted)]);
      expect([name, marksOf(frame), frame.mapTitle, frame.diagnostics]).toEqual([name, marks, title, []]);
    }
  });
});

// P4-EMAP-T02 契約境界（P4-EMAP-AC02〜AC04）
describe("P4-EMAP-T02 unreadable epicenters and missing or broken values", () => {
  const LINE = "表示できない情報があります（緊急地震速報）";
  const NOTHING = { map: [], marks: [], mapTitle: null };
  // 緊急地震速報の分野か、その中身の欄を替える（合成。undefined は欄が無い時と同じに読まれる）
  const withDomain = (snapshot: DisplayWireSnapshot, values: Readonly<Record<string, unknown>>): DisplayWireSnapshot =>
    ({ ...snapshot, current: { ...snapshot.current, eew: Object.assign({ ...snapshot.current.eew }, values) } });
  const withWire = (snapshot: DisplayWireSnapshot, values: Readonly<Record<string, unknown>>): DisplayWireSnapshot =>
    withDomain(snapshot, { wire: { ...snapshot.current.eew.wire, ...values } });

  it("震央の字: 読める字は × 印 1 つ、読めない字と範囲の外は × 印なし。塗りはどちらも 35 区域", async () => {
    const snapshot = await play([BUNGO_WARNING]);
    const table: readonly (readonly [text: string, want: readonly [number, number] | null, cut?: boolean])[] = [
      ["+33.2+132.4-50000/", [33.2, 132.4]], ["+35.0+135.0/", [35, 135]], ["-33.2-132.4/", [-33.2, -132.4]], ["+33.2+180/", [33.2, 180]],
      ["+33.2+180.1/", null], ["+90+132.4/", null], ["-90+132.4/", null],
      ["", null], ["/", null], ["+33.2/", null], ["+33.2+132.4-50000", null], ["+33.2+132.4-50000/", null, true], ["北緯３３．２度", null],
    ];
    for (const [text, want, cut = false] of table) {
      const frame = draw(withWire(snapshot, { cards: snapshot.current.eew.wire.cards.map((card) => ({ ...card, epi: { text, cut } })) }));
      expect([text, frame.marks.map((mark) => [mark.lat, mark.lon]), frame.map.length, frame.diagnostics]).toEqual([text, want == null ? [] : [want], 35, []]);
    }
  });

  it("形や値が無い時は何も出さず行も足さない。値が並びでない時は 1 行だけ出す。カードと時計は変わらない", async () => {
    const snapshot = await play([BUNGO_WARNING]);
    const shown = draw(snapshot), noShapes = draw(snapshot, { map: null });
    expect(shown.map).toHaveLength(35);
    // (a) 形が無い
    expect(noShapes).toEqual({ ...shown, ...NOTHING });
    // P4-MRT-T01 契約境界（P4-MRT-AC07 (2)(4)）: 読めない file の分だけが出ず、カードと時計は、まだの時と同じ
    const COLOR = "予測震度の色を表示できません", unlabelled = shown.map.map((item) => ({ ...item, label: null }));
    expect([shown.map.filter((item) => item.label != null).length, marksOf(shown), shown.mapTitle]).toEqual([2, [[33.2, 132.4, "epicenter", "豊後水道", false]], "予測震度"]);
    for (const [missing, line, seen] of [
      [{ pref: null }, "地図の陸を表示できません", {}], [{ areas: null }, COLOR, { map: [] }], [{ anchors: null }, "予測震度の数字を表示できません", { map: unlabelled }],
      [{ pref: null, areas: null, anchors: null }, "地図を表示できません", NOTHING],
    ] as const) {
      const frame = draw(snapshot, { map: { ...SHAPES, ...missing } });
      expect([line, frame.status.map(textOf)]).toEqual([line, [line]]);
      expect([line, frame]).toEqual([line, { ...shown, ...seen, status: frame.status }]);
    }
    // 仮定震源要素の報は × 印を出さないので、区域の形が読めないと地図に何も出ない（P4-MRT-AC05 (15)）
    const plum = draw(await play([NOTO_PLUM]), { map: { ...SHAPES, areas: null } });
    expect([plum.status.map(textOf), plum]).toEqual([[COLOR], expect.objectContaining({ ...NOTHING, diagnostics: [] })]);
    // (b) 1 通も届いていない・版が合わない
    for (const frame of [draw(null), draw(snapshot, {}, true)]) expect(frame).toMatchObject({ ...NOTHING, diagnostics: [] });
    // (c) 無い・空
    for (const value of [withDomain(snapshot, { wire: undefined }), withWire(snapshot, { composites: undefined }), withWire(snapshot, { cards: undefined }), withWire(snapshot, { cards: null, composites: null }),
      withWire(snapshot, { cards: [], composites: [] })]) {
      const frame = draw(value);
      expect(frame).toMatchObject(NOTHING);
      expect(frame).toEqual(draw(value, { map: null }));
    }
    // (d) 並びでない時と、字でない時（訓練の札・震源名。値を作る間は例外にならず、確かめないと名札を描く途中で止まる）。3 つ目はカードも作れない時で、それでも 1 行
    const [card] = snapshot.current.eew.wire.cards;
    for (const value of [withWire(snapshot, { composites: {} }), withWire(snapshot, { composites: [{}] }), withWire(snapshot, { cards: {} }),
      withWire(snapshot, { cards: [card, { ...card, operation: "training", eventId: "20260101000000", letter: 7 }] }), withWire(snapshot, { cards: [{ ...card, hypo: { text: [{ toString: null }], cut: false } }] })]) {
      const frame = draw(value), before = draw(value, { map: null });
      expect(frame).toMatchObject(NOTHING);
      expect([frame.cards, frame.clock]).toEqual([before.cards, before.clock]);
      expect(frame.status.map(textOf)).toEqual([LINE]);
      expect(frame.diagnostics).toHaveLength(before.diagnostics.length + 1);
    }
    // (e) 開いたカード・手前に出したカード・ページ・無受信だけを替えても、地図は同じ
    const { map, marks, mapTitle } = shown;
    for (const extra of [{ shell: { ...IDLE, open: true } }, { shell: { ...IDLE, raised: ["x"], rightRaised: true } }, { page: { left: 1, right: 1 } }, { silent: true }])
      expect(draw(snapshot, extra)).toMatchObject({ map, marks, mapTitle });
  });
});

// P4-WCD-T08 受入条件（P4-WCD-AC08 (2)、DS-MAP-90）
describe("P4-WCD-T08 the epicenter label beside the shifted warning cards", () => {
  it("収める右の限りは、左へずれた右のカードの左端。ずれたカードが無い時は列の端", async () => {
    const NAME = "根室半島南東沖", snapshot = await play([synth(1, { areas: [["622", "4", "4"]], hypocenter: NAME })]), { current } = snapshot, [eew] = current.eew.wire.cards;
    const nemuro = { ...eew, epi: { text: "+43.0+146.0-30000/", cut: false } };
    // 暴風警報の府県が prefs 個。値は確かめ済みの項目の、カードが読む欄だけ
    const value = (scale: number, prefs: number, cards: readonly unknown[] = [nemuro]) => ({ ...snapshot, host: { ...snapshot.host, scale }, current: { ...current, eew: { ...current.eew, wire: { ...current.eew.wire, cards } },
      weatherCurrent: { ...current.weatherCurrent, delivery: "full", wire: { items: Array.from({ length: prefs }, (_, i) => String(i + 1).padStart(2, "0")).map((pref) => ({ k: "weatherCurrent.area", op: "normal", time: "2099-01-01T00:00:00+09:00",
        facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", rows: [[`${pref}99900`, null, "05"]] }, { role: "phenomena", rows: [["05", "暴風警報"]] }] })) } } } }) as unknown as DisplayWireSnapshot;
    const shifted = (frame: ShellFrame): number[] => frame.cards.filter((card) => card.column === "right" && card.shifted).map((card) => card.rect.x);
    const labelX = (frame: ShellFrame): number => required(frame.marks[0].label).x;
    // 名札の幅の半分。30px の字 7 つ（字の間 -1.2px）と、左右の内側 6px・枠 2px
    const half = (7 * 28.8 + 2 * 6 + 2 * 2) / 2;
    for (const [scale, column, card] of [[100, 1340, 1244], [80, 1456, 1379.2]] as const) {
      const plain = draw(value(scale, 0)), beside = draw(value(scale, 1));
      expect([shifted(plain), shifted(beside).map((x) => x * scale / 100)]).toEqual([[], [card]]);
      expect(labelX(plain) + half).toBeCloseTo(column - 16, 6);
      expect(labelX(beside) + half).toBeCloseTo(card - 16, 6);
      expect(beside.marks[0]).toMatchObject({ lat: 43, lon: 146, label: { text: NAME } });
    }
    // 2 件のうち作れたのが下半分のカードだけの時（合成）、上に在る短い警報のカードはずれない。府県が増えて下半分に掛かると、ずれる
    const [short, long] = [1, 8].map((prefs) => draw(value(100, prefs, [{ ...nemuro, slot: null }, { ...eew, eventId: "20990101000002", letter: "B", epi: null, slot: { column: "right", row: 1 } }])));
    expect([short.cards.filter((card) => card.column === "right").length, shifted(short), shifted(long)]).toEqual([2, [], [1244]]);
    expect(labelX(short) - labelX(long)).toBeCloseTo(96, 6);
  });
});
