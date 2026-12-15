import { describe, expect, it, vi } from "vitest";

import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardEntry, ShellClientState, ShellDetail, ShellFrameInput, ShellState } from "../../contracts/p4-display-shell.types";
import { screenFrame, shellSync } from "../../src/display/screen/frame";
import { clockText, formatJst } from "../../src/display/screen/time";
import { card, form, rect, row, rows, textOf } from "./screen-fixture";
import { reduceShell } from "../../src/display/screen/layout";
const registry = vi.hoisted(() => ({ list: [] as ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", () => ({ get CARD_SOURCES() { return registry.list; } }));

// 要約の形（delivery summary）の分野の包みを持つ snapshot
const snapshot = { schemaVersion: "p4-display-wire-v3", streamId: "a", sequence: 1, current: { weatherCurrent: { unit: "U-W", contentRevision: "r", delivery: "summary", items: [] } } } as unknown as DisplayWireSnapshot;
const live: ShellClientState = { snapshot, unsupported: false, changed: [], detail: null };
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [] };
const NOW = Date.UTC(2026, 10, 25, 12, 34);
const input = (state: ShellClientState, extra: Partial<ShellFrameInput> = {}): ShellFrameInput => ({ state, nowMs: NOW, page: { left: 0, right: 0 }, innerPage: {}, shell: IDLE, ...extra });
const use = (...sources: ShellCardEntry[]) => { registry.list = sources; };
const cards = (list: readonly ShellCard[], max = list.length): ShellCardEntry => ({ source: () => list, max });
const find = (frame: ReturnType<typeof screenFrame>, id: string) => frame.cards.find((item) => item.id === id);

// T06 受入条件（P4-DS-AC03・AC04・AC05・AC08・AC10・AC16）: CARD_SOURCES を作り物に差し替えた screenFrame と shellSync。
describe("P4-DS-T06 screenFrame・shellSync", () => {
  it("(a)(b) snapshot が無い・unsupported ならカード 0 で時計だけ、札は版が合わないときだけ。平常は札なし", () => {
    use(cards([card("c", "right", { forms: [form(90, rows(1))] })]));
    const none = screenFrame(input({ ...live, snapshot: null }));
    expect(none).toMatchObject({ cards: [], status: [], map: [], marks: [], mapTitle: null, clock: { rect: rect(40, 960, 540, 80), date: "2026/11/25", time: "21:34", sec: "00" } });
    expect(screenFrame(input({ ...live, unsupported: true })).status).toEqual(["受け取った情報を表示できません"]);
    expect(screenFrame(input({ ...live, unsupported: true })).cards).toEqual([]);
    expect(screenFrame(input(live))).toMatchObject({ status: [], cards: [{ id: "c" }] });
  });

  it("(c)(f) ページの番号が多ければ最後のページ、要約の形の分野の包みはそのまま（無発令に替えず）関数へ渡り、カードは関数が返したものだけ", () => {
    const long = card("long", "right", { forms: [form(90, rows(30))] });
    const seen: unknown[] = [];
    use({ source: (snap) => { seen.push(snap.current.weatherCurrent); return [long]; }, max: 1 });
    const last = screenFrame(input(live, { page: { left: 0, right: 99 } }));
    expect(last.pageCount.right).toBe(4);
    expect(textOf(find(last, "long")?.rows.at(-1))).toBe("r30");
    expect(seen[0]).toBe(snapshot.current.weatherCurrent);
    expect(seen[0]).toMatchObject({ delivery: "summary" });
    use({ source: () => [], max: 1 });
    expect(screenFrame(input(live)).cards).toEqual([]);
  });

  it("(d) 取消でカードが消えた snapshot の後は、今のページの外にあったカードも消える", () => {
    const long = card("long", "right", { place: 0, take: 0, forms: [form(90, rows(30))] });
    const side = card("side", "left", { forms: [form(90, [])] });
    const second = { ...snapshot, sequence: 2 } as DisplayWireSnapshot;
    use({ source: (snap) => (snap === snapshot ? [long, side] : [side]), max: 2 });
    const before = screenFrame(input(live, { page: { left: 0, right: 2 } }));
    expect(before.cards.map((item) => item.id).sort()).toEqual(["long", "side"]);
    const after = screenFrame(input({ ...live, snapshot: second }, { page: { left: 0, right: 2 } }));
    expect(after.cards.map((item) => item.id)).toEqual(["side"]);
    expect(after.pageCount.right).toBe(1);

    // 1 ページ目だけに出るカード（本文の行を持つ形）は、2 ページ目を見ている間に消えても、1 ページ目からも消える
    const first = card("first", "right", { place: 0, take: 0, forms: [form(90, rows(2, 100, "f"))] });
    const flowing = card("flowing", "right", { place: 1, take: 1, forms: [form(90, rows(30))] });
    use({ source: (snap) => (snap === snapshot ? [first, flowing] : [flowing]), max: 2 });
    const viewing = screenFrame(input(live, { page: { left: 0, right: 1 } }));
    expect(viewing.cards.map((item) => item.id)).toEqual(["flowing"]);
    expect(screenFrame(input(live, { page: { left: 0, right: 0 } })).cards.map((item) => item.id).sort()).toEqual(["first", "flowing"]);
    for (const right of [1, 0]) expect(screenFrame(input({ ...live, snapshot: second }, { page: { left: 0, right } })).cards.map((item) => item.id)).toEqual(["flowing"]);
  });

  it("(e)(k)(l) slot のカードは eewSlots の場所で最上層、開いたカードは先頭で中間の層に無く、同じ集め方で shellSync が組を返し、7 枚目は置かない", () => {
    const slots = Array.from({ length: 7 }, (_, i) => card(`e${i}`, "right", { slot: i, forms: [form(100, [])] }));
    const quake = card("quake", "left", { mayHide: true, forms: [form(90, rows(2))], opened: { rect: rect(40, 145, 540, 717), rows: [row(50, "open")] } });
    use(cards(slots.slice(0, 2), 2), cards([quake]));
    const frame = screenFrame(input(live, { shell: { open: true, raised: [], rightRaised: false, rightCards: false, eew: ["e0", "e1"] } }));
    expect(frame.cards.map((item) => item.id)).toEqual(["quake", "e0", "e1"]);
    expect(frame.cards[0]).toMatchObject({ layer: "top", rect: rect(40, 145, 540, 717), openable: true });
    expect(find(frame, "e1")).toMatchObject({ layer: "top", rect: rect(1340, 548, 540, 492) });
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["e0", "e1"], openable: true, rightCards: false });
    expect(shellSync({ ...live, unsupported: true }, NOW)).toEqual({ kind: "sync", eew: [], openable: false, rightCards: false });

    // 集める順が slot の逆でも slot の順に並べ、6 までしか数えない
    use(cards([...slots].reverse(), 7));
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["e0", "e1", "e2", "e3", "e4", "e5"], openable: false, rightCards: false });
    // max を越えた分は、slot のカードも opened のあるカードも使わない
    const extra = [card("a", "right", { slot: 0, forms: [form(100, [])] }), card("b", "right", { slot: 1, forms: [form(100, [])] }),
      card("c", "left", { slot: 2, forms: [form(100, [])], opened: { rect: rect(40, 145, 540, 717), rows: [] } })];
    use(cards(extra, 2));
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["a", "b"], openable: false, rightCards: false });
    use(cards(slots.slice(0, 2), 2), cards([quake]));

    use(cards(slots, 7));
    const seven = screenFrame(input(live));
    expect(seven.eew).toHaveLength(6);
    expect(seven.clock).toEqual({ rect: rect(824, 960, 272, 80), date: "", time: "21:34", sec: "00" });
  });

  it("(g) 2 ページ以上の右の列は一番下のカードの mark（last）、左の列は今日の地震の mark（head、点なし）に入る", () => {
    const right = card("right", "right", { forms: [form(90, rows(30))] });
    const home = card("home", "left", { place: 0, take: 0, forms: [form(200, [])] });
    const quake = card("quake", "left", { place: 1, take: 1, mayHide: true, forms: [form(90, rows(10))] });
    use(cards([right, home, quake]));
    const frame = screenFrame(input(live));
    expect(find(frame, "right")?.mark).toMatchObject({ text: "1/4", at: "last", dots: true });
    expect(find(frame, "quake")?.mark).toMatchObject({ text: "1/2", at: "head", dots: false });
    expect(find(frame, "home")?.mark).toBeNull();
  });

  it("(h) 同じ入力は割りを組み直さず、place と take だけ入れ替えると順が変わる", () => {
    const make = (placeA: number, placeB: number) => [
      card("A", "right", { place: placeA, take: placeA, forms: [form(100, rows(2))] }),
      card("B", "right", { place: placeB, take: placeB, forms: [form(100, rows(2))] })];
    let list = make(0, 1);
    use({ source: () => list, max: 2 });
    const first = screenFrame(input(live)), second = screenFrame(input(live));
    expect(find(second, "A")?.rows).toBe(find(first, "A")?.rows);
    expect(find(first, "A")?.rect.y).toBeLessThan(find(first, "B")?.rect.y ?? 0);
    list = make(1, 0);
    const swapped = screenFrame(input(live));
    expect(find(swapped, "B")?.rect.y).toBeLessThan(find(swapped, "A")?.rect.y ?? 0);
  });

  it("(i) max を越えて返す source は前から max 枚だけが描かれ、診断が 1 件残る", () => {
    const three = ["a", "b", "c"].map((id, i) => card(id, "right", { place: i, take: i, forms: [form(100, [])] }));
    use({ source: () => three, max: 2 });
    const frame = screenFrame(input(live));
    expect(frame.cards.map((item) => item.id)).toEqual(["a", "b"]);
    expect(frame.diagnostics).toEqual([{ reason: "cardSourceOverMax", entry: 0, returned: 3, max: 2 }]);
    expect(shellSync(live, NOW)).toMatchObject({ openable: false });
  });

  it("(j) 詳細が failed の札は 1 つ、版が合わない札が先、loading と refetch では出ない", () => {
    use();
    const detail = (status: ShellDetail["status"]): ShellDetail => ({ request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status, response: null });
    expect(screenFrame(input({ ...live, detail: detail("failed") })).status).toEqual(["詳細を表示できません"]);
    expect(screenFrame(input({ ...live, unsupported: true, detail: detail("failed") })).status).toEqual(["受け取った情報を表示できません", "詳細を表示できません"]);
    for (const status of ["loading", "refetch"] as const) expect(screenFrame(input({ ...live, detail: detail(status) })).status).toEqual([]);
  });
});

// T07 受入条件（P4-DS-AC09）: 日本時間の整形。端末の時差に依らない。
describe("P4-DS-T07 formatJst・clockText", () => {
  it("epoch・Z・±hh:mm は同じ日本時間になり、時差の無い字・null・読めない字は「時刻不明」", () => {
    const want = "2026/11/25 21:34:56";
    for (const value of [Date.UTC(2026, 10, 25, 12, 34, 56), "2026-11-25T12:34:56Z", "2026-11-25T21:34:56+09:00", "2026-11-25T07:34:56-05:00"]) expect(formatJst(value)).toBe(want);
    // 暦に無い日付と 24 時は、繰り上げて読まず「時刻不明」
    for (const value of ["2026-11-25T21:34:56", null, "garbage", Number.NaN, "2026-02-30T00:00:00+09:00", "2026-11-25T24:00:00+09:00"]) expect(formatJst(value)).toBe("時刻不明");
  });

  it("process.env.TZ を替えても結果は変わらず、時計の年月日・時分・秒の 0 埋めが出る", () => {
    const original = process.env.TZ;
    try {
      for (const zone of ["America/New_York", "Asia/Tokyo", "UTC"]) {
        process.env.TZ = zone;
        expect(formatJst("2026-11-25T12:34:56Z")).toBe("2026/11/25 21:34:56");
        expect(clockText(Date.UTC(2026, 0, 4, 15, 5, 7), false)).toEqual({ date: "2026/01/05", time: "00:05", sec: "07" });
        expect(clockText(-8_640_000_000_000_001, false)).toEqual({ date: "", time: "時刻不明", sec: "" });
        expect([-62_167_251_600_000, -62_167_251_600_001, 253_402_268_399_999, 253_402_268_400_000].map((ms) => clockText(ms, false))).toEqual([{ date: "0000/01/01", time: "00:00", sec: "00" }, { date: "", time: "時刻不明", sec: "" }, { date: "9999/12/31", time: "23:59", sec: "59" }, { date: "", time: "時刻不明", sec: "" }]);
      }
    } finally { if (original == null) delete process.env.TZ; else process.env.TZ = original; }
  });
});

// P4-DS2-T03 受入条件（P4-DS2-AC05・AC02・AC01）: 右の列の上がった状態はページが送られても保ち、上がっている間は右の列の緊急地震速報のカードを全部下げる。左の列は raised の id。
describe("P4-DS2-T03 screenFrame の右の列の上がった状態とページ", () => {
  const slot = (id: string, i: number) => card(id, "right", { slot: i, forms: [form(100, [])] });
  const S = card("S", "right", { place: 0, take: 0, forms: [form(90, [])] });
  const W1 = card("W1", "right", { place: 1, take: 1, forms: [form(90, [row(200)])] });
  const W2 = card("W2", "right", { place: 2, take: 2, forms: [form(90, [row(650)])] });
  const at = (frame: ReturnType<typeof screenFrame>, layer: "top" | "middle") => frame.cards.filter((item) => item.layer === layer).map((item) => item.id);

  it("(a)〜(d) 右の列のずれて出た所を押すと今のページの右の列が全部上がり A〜C が全部下がり、ページを送っても上がったまま、左の列は raised の id だけ", () => {
    use(cards([slot("A", 0), slot("B", 1), slot("C", 2), S, W1, W2]));
    const idle = reduceShell(IDLE, shellSync(live, NOW));
    expect(idle).toEqual({ ...IDLE, rightCards: true, eew: ["A", "B", "C"] });
    const first = screenFrame(input(live, { shell: idle }));
    expect([find(first, "S")?.rect, find(first, "W1")?.rect]).toEqual([rect(1244, 40, 540, 90), rect(1244, 147, 540, 335.5)]);
    const up = reduceShell(idle, { kind: "press", frame: first, x: 1260, y: 300 });
    expect(up).toEqual({ ...idle, rightRaised: true });

    const page1 = screenFrame(input(live, { shell: up }));
    expect(at(page1, "top")).toEqual(["S", "W1"]);
    for (const id of ["S", "W1"]) expect(find(page1, id)).toMatchObject({ dimmed: false, column: "right" });
    for (const id of ["A", "B", "C"]) expect(find(page1, id)).toMatchObject({ layer: "middle", under: ["S", "W1"] });

    const page2 = screenFrame(input(live, { shell: up, page: { left: 0, right: 1 } }));
    expect(find(page2, "W2")?.rect).toEqual(rect(1244, 147, 540, 785.5));
    expect(at(page2, "top")).toEqual(["S", "W2"]);
    for (const id of ["A", "B", "C"]) expect(find(page2, id)).toMatchObject({ layer: "middle", under: ["S", "W2"] });

    expect(at(screenFrame(input(live, { shell: { ...idle, raised: ["S", "W1"] } })), "top")).toEqual(["A", "B", "C"]);

    const H = card("H", "left", { forms: [form(90, [])] });
    use(cards([slot("A", 0), slot("B", 1), slot("C", 2), slot("D", 3), S, H]));
    const left = screenFrame(input(live, { shell: { ...idle, raised: ["H"], eew: ["A", "B", "C", "D"] } }));
    expect(find(left, "H")).toMatchObject({ layer: "top", rect: rect(136, 40, 540, 90), dimmed: false, column: "left" });
    expect(find(left, "D")).toMatchObject({ layer: "middle", under: ["H"] });
    expect(find(left, "S")).toMatchObject({ layer: "middle", dimmed: true });
  });
});
