import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellCardEntry, ShellClientState, ShellFrame, ShellFrameInput, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, TsunamiForecastWire, TsunamiWire } from "../../contracts/p4-display-wire.types";
import { screenFrame } from "../../src/display/screen/frame";
import { emptyTsunami, eewStep, emptyEew, fixture, projected, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, receive } from "../tsunami-unit/tsunami-fixture";
import { card, form, rect, rows, textOf } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as readonly ShellCardEntry[], product: [] as readonly ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", async (importOriginal) => {
  registry.product = (await importOriginal<typeof import("../../src/display/screen/cards")>()).CARD_SOURCES;
  return { get CARD_SOURCES() { return registry.list; } };
});
beforeEach(() => { registry.list = registry.product; });

const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const AT = Date.parse("2024-01-01T16:30:00+09:00");
type Draw = Readonly<{ state?: Partial<ShellClientState>; input?: Partial<ShellFrameInput> }>;
const draw = (snapshot: DisplayWireSnapshot | null, tsunamiLines: boolean | null, { state, input }: Draw = {}): ShellFrame =>
  screenFrame({ state: { snapshot, unsupported: false, changed: [], detail: null, ...state }, nowMs: AT, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell: IDLE, silent: false, map: null, tsunamiLines, ...input });

type Class = TsunamiForecastWire["rows"][number]["k"];
type Areas = readonly (readonly [code: string, cls: Class])[];
const withTsunami = (snapshot: DisplayWireSnapshot, values: object): DisplayWireSnapshot =>
  ({ ...snapshot, current: { ...snapshot.current, tsunami: { ...snapshot.current.tsunami, ...values } } });
const withAreas = (snapshot: DisplayWireSnapshot, forecast: Areas, forecasts: readonly Partial<TsunamiForecastWire>[] = []): DisplayWireSnapshot => {
  const made: Pick<TsunamiWire, "composites"> & { forecasts: readonly Partial<TsunamiForecastWire>[] } = { composites: [{ forecast, observed: [] }],
    forecasts: forecasts.map((item) => ({ eventId: "20240101161010", operation: "normal", reportTime: "2024-01-01T16:22:00+09:00", rows: [], unread: false, marks: [], unkeyed: [], omittedUnkeyed: 0, unknownAreas: 0, ...item })) };
  return withTsunami(snapshot, { wire: { ...snapshot.current.tsunami.wire, ...made } });
};
const linesOf = (frame: ShellFrame): string[] => frame.map.filter((item) => item.layer === "tsunamiArea").map((item) => `${item.code} ${item.token}`).sort();
// 折った行は、段ごとの字を「／」でつなぐ
const words = (frame: ShellFrame): string[] => frame.status.map((item) => item.texts.map((part) => (part.kind === "text" ? part.text : "")).join("／"));

const codes = (text: string): string[] => text.split(" ").filter(Boolean);
const areasOf = (major: string, warning: string, advisory: string, forecast: string): Areas =>
  ([["majorWarning", major], ["warning", warning], ["advisory", advisory], ["forecast", forecast]] as const).flatMap(([cls, text]) => codes(text).map((code) => [code, cls] as const));
const want = (major: string, warning: string, advisory: string): string[] =>
  ([["tsunami-major", major], ["tsunami-warning", warning], ["tsunami-advisory", advisory]] as const).flatMap(([token, text]) => codes(text).map((code) => `${code} ${token}`)).sort();

// P4-TSL-T01 受入条件（P4-TSL-AC01・AC03）
describe("P4-TSL-T01 the lines of each forecast area", () => {
  // 能登（EventID 20240101161010）の VTSE41 の区分。大津波警報・津波警報・津波注意報・若干の海面変動の順
  const NOTO: readonly (readonly [at: string, counts: readonly [number, number, number, number], major: string, warning: string, advisory: string, forecast: string])[] = [
    ["16:12", [0, 5, 11, 10], "", "340 341 350 360 361", "111 200 230 240 370 500 520 540 550 551 700", "101 102 110 120 201 202 711 720 730 731"],
    ["16:22", [1, 7, 13, 5], "360", "240 340 341 350 361 370 520", "102 110 111 200 230 500 540 550 551 700 711 720 731", "101 120 201 202 730"],
    ["20:30", [0, 8, 13, 5], "", "240 340 341 350 360 361 370 520", "102 110 111 200 230 500 540 550 551 700 711 720 731", "101 120 201 202 730"],
    ["01-02 01:15", [0, 0, 21, 5], "", "", "102 110 111 200 230 240 340 341 350 360 361 370 500 520 540 550 551 700 711 720 731", "101 120 201 202 730"],
    ["01-02 02:30", [0, 0, 19, 7], "", "", "102 110 111 200 230 240 340 341 350 360 361 370 500 520 540 550 551 700 731", "101 120 201 202 711 720 730"],
    ["01-02 07:30", [0, 0, 17, 9], "", "", "102 110 111 200 230 240 340 341 350 360 361 370 500 520 540 550 731", "101 120 201 202 551 700 711 720 730"],
    ["01-02 10:00", [0, 0, 0, 0], "", "", "", ""],
  ];
  const real = async (file: string): Promise<DisplayWireSnapshot> => {
    const step = receive(emptyTsunami(), decodeFixture(file, "VTSE41"), clock(Date.parse(/<ReportDateTime>([^<]+)/.exec(fixture(file))![1]) + 1000));
    return projected(await wire({ tsunami: step.state }, step.displayChanges, null)).snapshot;
  };

  it("能登の 7 通・見本の本物の値・訓練の見本・区分の分からない予報区で、線の出る予報区と色が決まりのとおりで、行は無い", async () => {
    const empty = projected(await wire({}, [], null)).snapshot;
    for (const [at, counts, major, warning, advisory, forecast] of NOTO) {
      expect([at, [major, warning, advisory, forecast].map((text) => codes(text).length)]).toEqual([at, counts]);
      const frame = draw(withAreas(empty, areasOf(major, warning, advisory, forecast)), true);
      expect([at, linesOf(frame), words(frame)]).toEqual([at, want(major, warning, advisory), []]);
    }
    const sample = await real("32-39_11_02_250206_VTSE41"), shown = draw(sample, true);
    expect(sample.current.tsunami.wire.composites[0].forecast).toHaveLength(43); // 若干の海面変動の 20 予報区を含む
    expect([linesOf(shown), words(shown)]).toEqual([want("210 220 250", "101 201 300 310 320", "100 102 200 311 321 330 380 390 400 530 580 610 760 771 772"), []]);
    const drill = await real("32-39_12_02_250206_VTSE41");
    expect(drill.current.tsunami.wire.forecasts.map((item) => [item.operation, item.rows.length])).toEqual([["training", 66]]);
    for (const read of [true, false]) expect([linesOf(draw(drill, read)), words(draw(drill, read))]).toEqual([[], []]);
    const unknown = draw(withAreas(empty, [["360", "unknown"]]), true);
    expect([linesOf(unknown), words(unknown)]).toEqual([["360 tsunami-warning"], []]);
  });
});

// P4-TSL-T02 契約境界（P4-TSL-AC01・AC03・AC04）
describe("P4-TSL-T02 what keeps the lines, and the row for the areas without a line", () => {
  const ALL = "津波の線を表示できません", TOYAMA = { name: { text: "富山県", cut: false }, k: "warning" as const };
  const area = (text: string, k: Class) => ({ name: { text, cut: false }, k });

  it("線を替えない物・行が出る組と字と並び・行が出ない組・値の無い時", async () => {
    let eew = emptyEew();
    const changes = [["37_01_02_240613_VXSE43", "VXSE43"] as const, ["77_02_02_260101_VXSE45_MIXED", "VXSE45"] as const].flatMap(([file, family]) => { const step = eewStep(eew, fixture(file), family); eew = step.state; return step.displayChanges; });
    const empty = projected(await wire({}, [], null)).snapshot, quakes = projected(await wire({ eew }, changes, null)).snapshot;
    const openable: ShellCardEntry = { max: 3, title: "作り物", source: () => [() => card("L", "left", { forms: [form(90, rows(1))], opened: { rect: rect(40, 40, 1240, 903), rows: rows(1) } }),
      ...["R1", "R2"].map((id, i) => () => card(id, "right", { place: i, forms: [form(90, rows(8))] }))] };

    // (a) 津波の値のほかの事では、線も行も替わらない
    const noto = areasOf("360", "350", "102", "101"), expected = want("360", "350", "102");
    registry.list = [...registry.product, openable];
    const others: readonly (readonly [name: string, values: object, options?: Draw])[] = [
      ["平常", {}], ["開いたカード", {}, { input: { shell: { ...IDLE, open: true } } }], ["前に出したカード", {}, { input: { shell: { ...IDLE, raised: ["L"], rightRaised: true, rightCards: true } } }],
      ["次のページ", {}, { input: { page: { left: 0, right: 1 } } }], ["無受信", {}, { input: { silent: true } }],
      ["切断中", { host: { failure: "network", lostFrameAt: AT, faults: [] }, connection: { state: "reconnecting" } }], ["終了の後", { connection: { state: "stopped" } }],
    ];
    for (const base of [empty, quakes]) for (const [name, values, options] of others) {
      const snapshot = Object.assign(withAreas(base, noto), values);
      expect([name, linesOf(draw(snapshot, true, options)), words(draw(snapshot, true, options)).includes(ALL)]).toEqual([name, expected, false]);
      expect([name, linesOf(draw(snapshot, false, options)), words(draw(snapshot, false, options)).filter((text) => text === ALL)]).toEqual([name, [], [ALL]]);
    }
    expect(draw(quakes, true).cards.length).toBeGreaterThan(draw(empty, true).cards.length); // 緊急地震速報のカードが無いための一致ではない
    registry.list = registry.product;

    // (b) 行が出る組と字
    const keyed: Areas = [["360", "warning"]], some = (item: Partial<TsunamiForecastWire>, areas: Areas = keyed) => withAreas(empty, areas, [item]);
    const appears: readonly (readonly [text: string, snapshot: DisplayWireSnapshot, height?: number])[] = [
      ["富山県の津波の線を表示できません", some({ unkeyed: [TOYAMA] })],
      ["富山県 ほか 2 区域の津波の線を表示できません", some({ unkeyed: [area("石川県加賀", "advisory"), TOYAMA], unknownAreas: 1 })],
      ["1 区域の津波の線を表示できません", some({ unknownAreas: 1 })],
      // 名前の無い区域は空の字で届く。重くても名前には選ばず、数にだけ入れる
      ["富山県 ほか 1 区域の津波の線を表示できません", some({ unkeyed: [area("", "majorWarning"), TOYAMA] })],
      ["1 区域の津波の線を表示できません", some({ unkeyed: [area("", "warning")] })],
      [ALL, some({ unkeyed: [TOYAMA] }, [])],
      ["北海道太平洋沿岸東部 ほか 12 区域の／津波の線を表示できません", some({ unkeyed: [area("北海道太平洋沿岸東部", "advisory")], unknownAreas: 12 }), 88],
      // 字の間 0 の幅は 744px、−0.04em で 712.8px（P4-LS-AC13）
      ["石川県能登 ほか 2 区域の津波の線を表示できません", some({ unkeyed: [area("石川県能登", "advisory")], unknownAreas: 2 })],
      // 省いた区域は、届いた名前が全部、線の出る区分の時だけ数える（P4-TSL-AC04 (3)）
      ["富山県 ほか 3 区域の津波の線を表示できません", some({ unkeyed: [TOYAMA], omittedUnkeyed: 3 })],
      ["富山県の津波の線を表示できません", some({ unkeyed: [TOYAMA, area("福井県", "forecast")], omittedUnkeyed: 3 })],
    ];
    for (const [text, snapshot, height = 48] of appears) for (const read of [true, null]) {
      const frame = draw(snapshot, read);
      // 線の file が読めた後は、行を左へ寄せ、560px を越える行を折る（P4-DSC-AC03 (10)(11)）
      const want = read === true && /^(富山県|石川県能登) ほか /.test(text) ? [text.replace("区域の", "区域の／"), 88] : [text, height];
      expect([words(frame), frame.status.map((item) => [item.height, item.token])]).toEqual([[want[0]], [[want[1], "status-strong"]]]);
    }
    for (const snapshot of [withAreas(empty, [["102", "advisory"]]), ...appears.map(([, item]) => item)]) expect(words(draw(snapshot, false))).toEqual([ALL]);
    // 並び: 作れなかったカードの行のすぐ下、灰色の行と赤い 1 行の上。地図の行は一番下
    registry.list = [{ source: () => { throw new Error("fault"); }, max: 1, title: "試験" }];
    const notice = { kind: "eewWarning", operation: "normal", text: "緊急地震速報が警報に変わりました", source: { reportTime: AT } };
    const crowded = Object.assign(some({ unkeyed: [TOYAMA] }), { recovery: { eewUnverified: { fromWallMs: AT, toWallMs: AT } }, notices: [notice] });
    for (const [read, text] of [[true, "富山県の津波の線を表示できません"], [false, ALL]] as const)
      expect(draw(crowded, read, { input: { map: { areas: null, anchors: null, pref: null } } }).status.map((item) => textOf(item) ?? item.token)).toEqual(["表示できない情報があります（試験）", text, "緊急地震速報 16:30–16:30 は未確認", "status-alert", "地図を表示できません"]);
    registry.list = registry.product;

    // (c) 行が出ない組
    const hidden: readonly (readonly [name: string, snapshot: DisplayWireSnapshot, read: boolean | null])[] = [
      ["要求中で、全部に番号がある", withAreas(empty, noto), null], ["読めないが、津波が無い", withAreas(empty, []), false], ["読めないが、線なしの区分だけ", withAreas(empty, [["101", "forecast"], ["102", "released"], ["110", "none"]]), false],
      ["番号の無い予報区が、若干の海面変動だけ", some({ unkeyed: [area("富山県", "forecast")], omittedUnkeyed: 2 }), true], ["訓練の報だけに、番号の無い予報区がある", some({ operation: "training", unkeyed: [TOYAMA], unknownAreas: 1 }), true],
    ];
    for (const [name, snapshot, read] of hidden) expect([name, words(draw(snapshot, read))]).toEqual([name, []]);

    // (d) 1 通も届いていない・版が合わない・欄の無い値
    // 取り直しの進み具合の欄が一緒に在る時の動きは、この契約の前のまま（P4-TSL-AC03 (6)）なので、空にして見る
    const settled = { ...quakes, recovery: { ...quakes.recovery, progress: [] } }, shown = withAreas(settled, noto, [{ unkeyed: [TOYAMA] }]);
    for (const read of [true, false, null]) {
      expect([linesOf(draw(null, read)), words(draw(null, read))]).toEqual([[], []]);
      expect([linesOf(draw(shown, read, { state: { unsupported: true } })), words(draw(shown, read, { state: { unsupported: true } }))]).toEqual([[], ["受け取った情報を表示できません"]]);
      const calm = draw(withAreas(settled, []), read);
      registry.list = registry.product.filter((entry) => entry.title !== "津波"); // 津波のカードは、この 3 つの値を作れず、作れない事の行を出す（P4-TCD-AC06 (2)）
      for (const snapshot of [{ ...shown, current: { ...shown.current, tsunami: undefined } } as unknown as DisplayWireSnapshot, withTsunami(shown, { wire: undefined }),
        withTsunami(shown, { wire: { ...shown.current.tsunami.wire, composites: undefined } })]) expect(draw(snapshot, read)).toEqual(calm);
      registry.list = registry.product;
      // 行の材料が欠けていても、線は届いた区分のとおりに替わり、区域を言わない行が 1 つ出る
      for (const forecasts of [[{ operation: "normal" }], [{ operation: "normal", unkeyed: [{ k: "warning" }], omittedUnkeyed: 0, unknownAreas: 0 }], [{ operation: "normal", unkeyed: [], unknownAreas: 0 }]]) for (const areas of [noto, []]) {
        const whole = withAreas(settled, areas), cut = withTsunami(whole, { wire: { ...whole.current.tsunami.wire, forecasts } });
        expect(words(draw(cut, read)).filter((text) => text.includes(ALL))).toEqual([ALL]);
        expect(draw(cut, read).cards).toEqual(draw(whole, read).cards);
        expect(linesOf(draw(cut, read))).toEqual(read === true && areas.length > 0 ? expected : []);
      }
    }
  });
});
