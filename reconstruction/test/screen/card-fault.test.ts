import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellCard, ShellCardEntry, ShellClientState, ShellDetail, ShellFrame, ShellFrameInput, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { receiveShell, screenFrame } from "../../src/display/screen/frame";
import type { DisplayWireState } from "../../src/view-projector/display-wire";
import { eewStep, eewXml, emptyEew, fixture, wire } from "../display-wire/display-wire-fixture";
import { card, form, rect, row, rows, textOf } from "./screen-fixture";

const registry = vi.hoisted(() => ({ list: [] as readonly ShellCardEntry[], product: [] as readonly ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", async (importOriginal) => {
  registry.product = (await importOriginal<typeof import("../../src/display/screen/cards")>()).CARD_SOURCES;
  return { get CARD_SOURCES() { return registry.list; } };
});
beforeEach(() => { registry.list = registry.product; });

type Input = readonly [xml: string, family: "VXSE43" | "VXSE45"];
// 公開を 1 回ずつ順に重ね、公開ごとの snapshot を返す
async function play(...publishes: readonly (readonly Input[])[]): Promise<DisplayWireSnapshot[]> {
  let eew = emptyEew(), previous: DisplayWireState | null = null;
  const snapshots: DisplayWireSnapshot[] = [];
  for (const inputs of publishes) {
    const changes: RuntimeDisplayChange[] = [];
    for (const [xml, family] of inputs) { const step = eewStep(eew, xml, family); eew = step.state; changes.push(...step.displayChanges); }
    const result = await wire({ eew }, changes, previous);
    if (result.kind !== "projected") throw new Error(result.kind);
    previous = result.state;
    snapshots.push(result.snapshot);
  }
  return snapshots;
}
const WARNING: Input = [fixture("37_01_02_240613_VXSE43"), "VXSE43"];
const CANCEL: Input = [fixture("37_01_03_240613_VXSE43"), "VXSE43"];
const OTHER: Input = [fixture("77_01_01_240613_VXSE45").replace(/<EventID>[^<]*<\/EventID>/, "<EventID>20240417999999</EventID>"), "VXSE45"];

const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const input = (snapshot: DisplayWireSnapshot, extra: Partial<ShellClientState> = {}, shell: ShellState = IDLE): ShellFrameInput =>
  ({ state: { snapshot, unsupported: false, changed: [], detail: null, ...extra }, nowMs: Date.UTC(2026, 10, 25, 12, 34), page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
const LINE = "表示できない情報があります（緊急地震速報）";

// P4-SCF-T01 実不具合の再発防止（P4-SCF-AC01・AC04）: カードを作る時の例外の後に、取消が画面に届かなかった
describe("P4-SCF-T01 a fault in another entry does not stop the cancel", () => {
  it("警報 → 作り物の登録の例外 → 取消の順で、受けた時も描く時も例外が出ず、最後は取消のカード 1 枚と 1 行", async () => {
    const [warning, cancel] = await play([WARNING], [CANCEL]);
    registry.list = [...registry.product, { source: (snapshot) => { if (snapshot !== warning) throw new Error("fault"); return []; }, max: 1, title: "作り物" }];
    let shell = IDLE;
    const receive = (snapshot: DisplayWireSnapshot): ShellFrame => { shell = receiveShell(input(snapshot, {}, shell)); return screenFrame(input(snapshot, {}, shell)); };
    const seen = [warning, { ...warning, sequence: warning.sequence + 1 }, { ...cancel, sequence: cancel.sequence + 1 }].map(receive);
    expect(seen.map((frame) => [frame.cards.map((card) => card.token), frame.status.map(textOf)])).toEqual([
      [["eew-big"], []], [["eew-big"], ["表示できない情報があります（作り物）"]], [["eew-small-cancel"], ["表示できない情報があります（作り物）"]]]);
  });
});

// P4-SCF-T02 受入条件（P4-SCF-AC02）: 1 枚が作れない時の、残りのカード・時計・件数の箱
describe("P4-SCF-T02 the remaining EEW cards keep the places of the full set", () => {
  // wire の n 枚目のカードの slot を null に替える（合成。カードを作る時に例外になる）
  const broken = (snapshot: DisplayWireSnapshot, n: number): DisplayWireSnapshot => {
    const { eew } = snapshot.current;
    const cards = eew.wire.cards.map((card, i) => (i === n ? Object.assign({ ...card }, JSON.parse("{\"slot\":null}")) : card));
    return { ...snapshot, current: { ...snapshot.current, eew: { ...eew, wire: { ...eew.wire, cards } } } };
  };

  it("2 件の片方が作れない時、残りの 1 枚の行・場所・大きさは 2 件とも作れた時と同じ", async () => {
    const [two] = await play([WARNING, OTHER]);
    const full = screenFrame(input(two));
    expect(full.cards.map((card) => card.rect)).toEqual([rect(1340, 40, 540, 492), rect(1340, 548, 540, 492)]);
    for (const [lost, kept] of [[0, 1], [1, 0]]) {
      const frame = screenFrame(input(broken(two, lost)));
      expect(frame.cards).toEqual([full.cards[kept]]);
      expect([frame.clock, frame.more, frame.status.map(textOf)]).toEqual([full.clock, null, [LINE]]);
    }
  });

  // P4-CCD-AC01 (1)(2): 列の読めない 1 枚が在る間は、右の列が全部取消かを決められない
  it("生きている速報か別の取消の列が読めない時、残った取消は列へ下りず、手前の場所・大きさ・札のまま", async () => {
    const otherCancel: Input = [fixture("77_01_33_240613_VXSE45").replace(/<EventID>[^<]*<\/EventID>/, "<EventID>20240417999999</EventID>"), "VXSE45"];
    const [, one, both] = await play([OTHER, WARNING], [CANCEL], [otherCancel]);
    const full = screenFrame(input(one));
    expect(full.cards[1]).toMatchObject({ layer: "top", rect: rect(1340, 548, 540, 259.5), token: "eew-small-cancel" });
    for (const snapshot of [one, both]) expect(screenFrame(input(broken(snapshot, 0))).cards).toEqual([full.cards[1]]);
  });

  it("6 件と omitted 2 で 1 枚が作れない時、5 枚と時計は 6 件とも作れた時と同じ場所、箱は同じ場所に「ほか 3 件」", async () => {
    const [eight] = await play(Array.from({ length: 8 }, (_, i): Input => [eewXml({ eventId: `2099010100000${i}`, at: `2099-01-01T00:00:0${i}+09:00`, areas: [["622", "3", "3"]] }), "VXSE43"]));
    const full = screenFrame(input(eight));
    expect([full.cards.length, full.clock.rect, full.more]).toEqual([6, rect(824, 960, 272, 80), { text: "緊急地震速報 ほか 2 件", rect: rect(784.8, 863, 350.4, 80) }]);
    // 左の列の一番下（時計に重なる 1 枚）と、右の列の一番上
    for (const at of [rect(40, 718, 540, 322), rect(1340, 40, 540, 322)]) {
      const slot = { column: at.x === 40 ? "left" : "right", row: at.y === 40 ? 0 : 2 };
      const frame = screenFrame(input(broken(eight, eight.current.eew.wire.cards.findIndex((card) => card.slot.column === slot.column && card.slot.row === slot.row))));
      const kept = full.cards.filter((card) => card.rect.x !== at.x || card.rect.y !== at.y);
      expect(kept).toHaveLength(5);
      expect(frame.cards).toEqual(kept);
      expect([frame.clock, frame.more, frame.status.map(textOf)]).toEqual([full.clock, { text: "緊急地震速報 ほか 3 件", rect: rect(784.8, 863, 350.4, 80) }, [LINE]]);
    }
  });
});

// P4-SCF-T03 契約境界（P4-SCF-AC02・AC03・AC05）: 形の誤りと登録の失敗。同じ入力で 2 回組み、2 回とも同じ
describe("P4-SCF-T03 the shape of the returned cards", () => {
  const good = card("good", "right", { forms: [form(90, rows(1))] });
  // 型に合わない値を持つカード（わざと型の外へ出す）
  const bad = (patch: Readonly<Record<string, unknown>>): ShellCard => Object.assign(card("bad", "right", { place: 1, take: 1, forms: [form(90, rows(1))] }), patch);
  const withRow = (patch: Readonly<Record<string, unknown>>): ShellCard => bad({ forms: [form(90, [Object.assign(row(100, "x"), patch)])] });
  const nothing = (value: null | undefined): ShellCard => value as unknown as ShellCard;
  const entry = (...list: readonly ShellCard[]): ShellCardEntry => ({ source: () => list.map((item) => () => item), max: 2, title: "試験" });
  const OPENED = { rect: rect(40, 145, 540, 717), rows: [row(50, "open")] };
  const invalid = (field: string, index: number | null = 1) => [{ reason: "cardInvalid", entry: 0, index, field }];
  const LOST = ["表示できない情報があります（試験）"];

  it("正しいカードは出て、誤りのあるカードと失敗した登録は出ず、診断 1 件と 1 行が残る。表に無い token は誤りにしない", async () => {
    const [snapshot] = await play([WARNING]);
    const table: readonly (readonly [name: string, entry: ShellCardEntry, cards: readonly string[], diagnostics: readonly unknown[]])[] = [
      // (a) 正しい 1 枚と、誤りを 1 つ持つ 1 枚
      ...([
        ["カードが undefined", nothing(undefined), "card"], ["カードが null", nothing(null), "card"], ["行が undefined", bad({ forms: [form(90, rows(1)), { ...form(90, []), body: [undefined] }] }), ".forms[1].body[0]"],
        ["字が null", withRow({ texts: [null] }), ".forms[0].body[0].texts[0]"], ["字の値が無い", withRow({ texts: [{ kind: "text", token: null }] }), ".forms[0].body[0].texts[0].text"],
        ["束の中の字が無い", withRow({ texts: [{ kind: "group", token: null, texts: [undefined] }] }), ".forms[0].body[0].texts[0].texts[0]"],
        ["字の並びが無い", withRow({ texts: undefined }), ".forms[0].body[0].texts"], ["行の種類が型に無い", withRow({ texts: [{ kind: "chip", text: "x", token: null }] }), ".forms[0].body[0].texts[0].kind"],
        ["出し直す行の字の並びが無い", withRow({ continuation: [{ ...row(50), texts: null }] }), ".forms[0].body[0].continuation[0].texts"],
        ["行の高さが NaN", withRow({ height: Number.NaN }), ".forms[0].body[0].height"], ["行の高さが無限大", withRow({ height: Number.POSITIVE_INFINITY }), ".forms[0].body[0].height"], ["行の高さが負", withRow({ height: -1 }), ".forms[0].body[0].height"],
        ["場所の順が NaN", bad({ place: Number.NaN }), ".place"], ["高さを取る順が無限大", bad({ take: Number.POSITIVE_INFINITY }), ".take"], ["取消の高さが負", bad({ cancelHeight: -1 }), ".cancelHeight"],
        ["slot が負", bad({ slot: -1 }), ".slot"], ["slot が整数でない", bad({ slot: 0.5 }), ".slot"], ["列が型に無い", bad({ column: "middle" }), ".column"], ["id が空", bad({ id: "" }), ".id"], ["欄が無い", bad({ report: undefined }), ".report"],
        ["開いた時の行が無い", bad({ opened: { rect: OPENED.rect } }), ".opened.rows"], ["開いた時の矩形が NaN", bad({ opened: { ...OPENED, rect: rect(40, Number.NaN, 540, 717) } }), ".opened.rect.y"],
        ["ページの並びが空", bad({ inner: [] }), ".inner"], ["ページが並びでない", bad({ inner: [null] }), ".inner[0]"],
        ["列のカードに形が無い", bad({ forms: [], inner: [[row(50, "p")]] }), ".forms"], ["場所のカードに形も中のページも無い", bad({ slot: 0, forms: [] }), ".forms"],
        ["1 ページ目だけの行が並びでない", bad({ forms: [{ ...form(90, []), firstPage: null }] }), ".forms[0].firstPage"], // P4-CCD-AC03 (6)
        ["同じ id の 2 枚目", bad({ id: "good" }), ".id (duplicate)"],
      ] as const).map(([name, wrong, field]) => [name, entry(good, wrong), ["good"], invalid(field)] as const),
      // (b) 登録そのものの失敗
      ["登録が並びでない物を返す", { source: () => JSON.parse("{}"), max: 1, title: "試験" }, [], invalid("source", null)],
      ["登録の関数が例外を出す", { source: () => { throw new Error("fault"); }, max: 1, title: "試験" }, [], [{ reason: "cardThrew", entry: 0, index: null, error: new Error("fault") }]],
      // (c) 表に無い token
      ["表に無い token", entry(good, card("other", "right", { place: 1, take: 1, token: "bogus", forms: [form(90, [{ ...row(100), token: "bogus", texts: [{ kind: "text", text: "x", token: "bogus" }] }])] })), ["good", "other"], []],
    ];
    for (const [name, item, ids, diagnostics] of table) {
      registry.list = [item];
      for (const time of [1, 2]) {
        const frame = screenFrame(input(snapshot));
        expect([name, time, frame.cards.map((shown) => shown.id), frame.diagnostics, frame.status.map(textOf)]).toEqual([name, time, ids, diagnostics, diagnostics.length === 0 ? [] : LOST]);
      }
    }
  });
});

// P4-SCF-T04 受入条件（P4-SCF-AC04）: 上の中央の 1 行の字と並び
describe("P4-SCF-T04 the status line", () => {
  it("2 つの登録で 3 枚が作れない時も 1 行で、名前は登録の順に 1 回ずつ、詳細を読めなかった字より先。全部作れた次の frame で消える", async () => {
    const [snapshot] = await play([WARNING]);
    let faulty = true;
    const entry = (title: string, count: number): ShellCardEntry => ({ title, max: count,
      source: () => Array.from({ length: count }, (_, i) => () => { if (faulty) throw new Error("fault"); return card(`${title}${i}`, "right", { forms: [form(90, [])] }); }) });
    registry.list = [entry("津波", 2), ...registry.product, entry("気象", 1)];
    const detail: ShellDetail = { request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status: "failed", response: null };
    expect(screenFrame(input(snapshot, { detail })).status.map(textOf)).toEqual(["表示できない情報があります（津波・気象）", "詳細を表示できません"]);
    faulty = false;
    expect(screenFrame(input(snapshot)).status).toEqual([]);
  });
});
