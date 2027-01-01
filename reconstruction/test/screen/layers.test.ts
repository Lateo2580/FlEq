import { describe, expect, it } from "vitest";

import type { ShellFrame, ShellLayerInput, ShellMiddle, ShellRect, ShellState } from "../../contracts/p4-display-shell.types";
import { clockRect, eewSlots, placeLayers, reduceShell } from "../../src/display/screen/layout";
import { frameOf, middle, rect } from "./screen-fixture";

const eewOf = (ids: readonly string[]): ShellMiddle[] => {
  const slots = eewSlots(ids.length);
  return ids.map((id, i) => middle(id, slots[i].x < 1000 ? "left" : "right", slots[i]));
};
const NONE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const home = middle("home", "left", rect(40, 40, 540, 258.5));
const warn = middle("warn", "right", rect(1340, 40, 540, 543));
const find = (result: ReturnType<typeof placeLayers>, id: string) => [...result.top, ...result.middle].find((item) => item.id === id);
const place = (input: Partial<ShellLayerInput>) => placeLayers({ eew: [], open: null, raised: [], middle: [], ...input });

// T02 受入条件（P4-DS-AC06・AC13・AC04）: 場所の矩形と、表 §3.2 の L1〜L9。割りの矩形のまま動かないこと（AC13 (1)）。
describe("P4-DS-T02 eewSlots・clockRect・placeLayers L1〜L9", () => {
  it("eewSlots は 1〜6 件の矩形を表 §1.2 のとおり返す", () => {
    expect(eewSlots(1)).toEqual([rect(1340, 40, 540, 1000)]);
    expect(eewSlots(2)).toEqual([rect(1340, 40, 540, 492), rect(1340, 548, 540, 492)]);
    expect(eewSlots(3)).toEqual([rect(1340, 40, 540, 322), rect(1340, 379, 540, 322), rect(1340, 718, 540, 322)]);
    expect(eewSlots(6).slice(3)).toEqual([rect(40, 40, 540, 322), rect(40, 379, 540, 322), rect(40, 718, 540, 322)]);
  });

  it("clockRect は 0〜5 件の決まった位置で左 40、6 件で下の中央（824、幅 272）", () => {
    for (const count of [0, 1, 2, 3, 4, 5]) expect(clockRect(eewSlots(count))).toEqual(rect(40, 960, 540, 80));
    expect(clockRect(eewSlots(6))).toEqual(rect(824, 960, 272, 80));
  });

  it("eewSlots の 4・5 件は、4 件目から左の列の上端 40・379 に置く", () => {
    expect(eewSlots(4)).toEqual([...eewSlots(3), rect(40, 40, 540, 322)]);
    expect(eewSlots(5)).toEqual([...eewSlots(3), rect(40, 40, 540, 322), rect(40, 379, 540, 322)]);
  });

  // 全カードの層・暗さ・ずらし・矩形をそのまま見る（表 §3.2 の期待）
  const shape = (result: ReturnType<typeof placeLayers>) => Object.fromEntries([...result.top, ...result.middle].map((item) => [item.id, [item.layer, item.dimmed, item.shifted, item.rect]]));
  const topSlots = (ids: readonly string[]) => Object.fromEntries(eewOf(ids).map((slot) => [slot.id, ["top", false, false, slot.rect]]));
  const A = rect(1340, 40, 540, 322), B = rect(1340, 379, 540, 322), C = rect(1340, 718, 540, 322), D = rect(40, 40, 540, 322), E = rect(40, 379, 540, 322);
  const tsunami = middle("tsunami", "left", rect(40, 315.5, 540, 322));
  const quake5 = middle("quake", "left", rect(40, 315.5, 540, 300));

  it("L1: 最上層が無ければ暗くもずらしもせず、cover は空で、矩形は割りのまま", () => {
    const l1 = place({ middle: [home, warn] });
    expect(l1.cover).toEqual([]);
    expect(shape(l1)).toEqual({ home: ["middle", false, false, home.rect], warn: ["middle", false, false, warn.rect] });
  });

  it("L2・L3: 右の列の警報は覆われて暗く (1244, 40) へずれ、2 件のとき cover は場所 2 つだけ", () => {
    const l2 = place({ eew: eewOf(["A"]), middle: [warn] });
    expect(l2.cover).toEqual([rect(1340, 40, 540, 1000)]);
    expect(shape(l2).warn).toEqual(["middle", true, true, rect(1244, 40, 540, 543)]);
    const l3 = place({ eew: eewOf(["A", "B"]), middle: [warn] });
    expect(l3.cover).toEqual(eewSlots(2));
    expect(shape(l3).warn).toEqual(["middle", true, true, rect(1244, 40, 540, 543)]);
  });

  it("L4: 3 件で cover は場所 3 つだけ、警報はずれる。A〜C は最上層で動かない", () => {
    const l4 = place({ eew: eewOf(["A", "B", "C"]), middle: [warn] });
    expect(l4.cover).toEqual([A, B, C]);
    expect(shape(l4)).toEqual({ ...topSlots(["A", "B", "C"]), warn: ["middle", true, true, rect(1244, 40, 540, 543)] });
  });

  it("L5・L6: 4 件で設定した地域はずれ、一部だけ覆われた今日の地震・津波も暗くずれる", () => {
    const four = eewOf(["A", "B", "C", "D"]);
    const l5 = place({ eew: four, middle: [home, quake5, warn] });
    expect(l5.cover).toEqual([A, B, C, D]);
    expect(shape(l5)).toEqual({ ...topSlots(["A", "B", "C", "D"]), home: ["middle", true, true, rect(136, 40, 540, 258.5)],
      quake: ["middle", true, true, rect(136, 315.5, 540, 300)], warn: ["middle", true, true, rect(1244, 40, 540, 543)] });
    const l6 = place({ eew: four, middle: [home, tsunami] });
    expect(l6.cover).toEqual([A, B, C, D]);
    expect(shape(l6)).toEqual({ ...topSlots(["A", "B", "C", "D"]), home: ["middle", true, true, rect(136, 40, 540, 258.5)], tsunami: ["middle", true, true, rect(136, 315.5, 540, 322)] });
  });

  it("L7: 5 件で cover は場所 5 つだけ、設定した地域と津波はずれ、一部だけ覆われた今日の地震も暗くずれる", () => {
    const late = middle("quake", "left", rect(40, 654.5, 540, 288.5));
    const l7 = place({ eew: eewOf(["A", "B", "C", "D", "E"]), middle: [home, tsunami, late] });
    expect(l7.cover).toEqual([A, B, C, D, E]);
    expect(shape(l7)).toEqual({ ...topSlots(["A", "B", "C", "D", "E"]), home: ["middle", true, true, rect(136, 40, 540, 258.5)],
      tsunami: ["middle", true, true, rect(136, 315.5, 540, 322)], quake: ["middle", true, true, rect(136, 654.5, 540, 288.5)] });
  });

  it("L9: 開いたカードは先頭の最上層で cover は開いたカードの矩形、重なった津波と、一部だけ重なった設定した地域は暗くずれる", () => {
    const open = rect(40, 145, 540, 717);
    const l9 = place({ open: { id: "open", rect: open }, middle: [home, tsunami] });
    expect(l9.cover).toEqual([open]);
    expect(shape(l9)).toEqual({ open: ["top", false, false, open], home: ["middle", true, true, rect(136, 40, 540, 258.5)], tsunami: ["middle", true, true, rect(136, 315.5, 540, 322)] });
    expect(l9.top[0].id).toBe("open");
  });
});

// T11 受入条件（P4-DS-AC16・AC06）: 上がったカードがある場面 L11〜L14 と、下がったカードを押して戻す動き。
describe("P4-DS-T11 placeLayers L11〜L14", () => {
  it("L11: 警報を上げると、重ならない C も含めて A・B・C が全部下がって暗く、ずれない（FALL-ON-PAGE=B）", () => {
    const result = place({ eew: eewOf(["A", "B", "C"]), raised: ["warn"], middle: [warn] });
    expect(result.top.map((item) => item.id)).toEqual(["warn"]);
    expect(find(result, "warn")).toMatchObject({ layer: "top", dimmed: false, rect: rect(1244, 40, 540, 543) });
    expect(result.middle.map((item) => item.id)).toEqual(["A", "B", "C"]);
    for (const id of ["A", "B", "C"]) expect(find(result, id)).toMatchObject({ layer: "middle", dimmed: true, shifted: false, under: ["warn"] });
  });

  it("L11 の下がった A を押すと、右の列が戻って A・B・C が最上層に戻り、警報は中間の層の (1244, …) に残る", () => {
    const raised: ShellState = { open: false, raised: [], rightRaised: true, rightCards: true, eew: ["A", "B", "C"], report: [], base: [] };
    const input = { eew: eewOf(["A", "B", "C"]), middle: [warn] };
    const frame = frameOf(raised, place({ ...input, raised: ["warn"] }));
    const next = reduceShell(raised, { kind: "press", frame, x: 1850, y: 100 });
    expect(next).toEqual({ ...raised, rightRaised: false });
    const back = place({ ...input, raised: next.raised });
    expect(back.top.map((item) => item.id)).toEqual(["A", "B", "C"]);
    expect(find(back, "warn")).toMatchObject({ layer: "middle", dimmed: true, rect: rect(1244, 40, 540, 543) });
  });

  it("L12: 津波を上げると D・E は下がって暗くずれず、設定した地域は (136, 40) のまま暗い", () => {
    const tsunami = middle("tsunami", "left", rect(40, 315.5, 540, 322));
    const result = place({ eew: eewOf(["A", "B", "C", "D", "E"]), raised: ["tsunami"], middle: [home, tsunami] });
    expect(find(result, "tsunami")).toMatchObject({ layer: "top", dimmed: false, shifted: true, rect: rect(136, 315.5, 540, 322) });
    for (const id of ["D", "E"]) expect(find(result, id)).toMatchObject({ layer: "middle", dimmed: true, shifted: false, under: ["tsunami"] });
    expect(find(result, "home")).toMatchObject({ dimmed: true, shifted: true, rect: rect(136, 40, 540, 258.5) });
    expect(result.middle.map((item) => item.id)).toEqual(["home", "D", "E"]);
  });

  it("L13: 今日の地震を上げると (136, …) へずれて上がり、下がった D・E はどちらもずれない（DS-LAYER-19 は当たらない）", () => {
    const quake = middle("quake", "left", rect(40, 315.5, 540, 464.5));
    const result = place({ eew: eewOf(["A", "B", "C", "D", "E"]), raised: ["quake"], middle: [quake] });
    expect(find(result, "quake")).toMatchObject({ layer: "top", dimmed: false, shifted: true, rect: rect(136, 315.5, 540, 464.5), under: [] });
    expect(find(result, "D")).toMatchObject({ layer: "middle", dimmed: true, shifted: false, under: ["quake"] });
    expect(find(result, "E")).toMatchObject({ layer: "middle", dimmed: true, shifted: false, under: ["quake"], rect: rect(40, 379, 540, 322) });
  });

  it("L14: 緊急地震速報に重ならない上がったカードは、上がっていない扱い（D2）", () => {
    const quake = middle("quake", "left", rect(40, 700, 540, 200));
    const result = place({ eew: eewOf(["A", "B", "C", "D"]), raised: ["quake"], middle: [quake] });
    expect(find(result, "quake")).toMatchObject({ layer: "middle", dimmed: false });
    expect(find(result, "D")).toMatchObject({ layer: "top" });
  });
});

// T04 受入条件（P4-DS-AC07）: 表 §5.3 の点の組 Q1〜Q9。
describe("P4-DS-T04 reduceShell の press Q1〜Q9", () => {
  const press = (shell: ShellState, frame: ShellFrame, x: number, y: number) => reduceShell(shell, { kind: "press", frame, x, y });
  const l4 = (shell: ShellState) => frameOf(shell, place({ eew: eewOf(["A", "B", "C"]), middle: [warn] }));
  const tsunami = middle("tsunami", "left", rect(40, 315.5, 540, 322));
  const l12 = (shell: ShellState) => frameOf(shell, place({ eew: eewOf(["A", "B", "C", "D", "E"]), raised: shell.raised, middle: [home, tsunami] }));

  it("Q1〜Q3: 間の点は奥の暗いカードに当たって上がる、ずれて出た所は上がる、最上層のカードは変えない", () => {
    const state: ShellState = { ...NONE, rightCards: true, eew: ["A", "B", "C"] };
    const frame = l4(state);
    expect(press(state, frame, 1500, 370)).toEqual({ ...state, rightRaised: true });
    expect(press(state, frame, 1260, 300)).toEqual({ ...state, rightRaised: true });
    expect(press(state, frame, 1500, 300)).toBe(state);
    expect(press(state, frame, 1830, 370)).toBe(state);
    const left: ShellState = { ...NONE, eew: ["A", "B", "C", "D", "E"] };
    expect(press(left, l12(left), 300, 370)).toEqual({ ...left, raised: ["tsunami"] });
  });

  it("Q4・Q5: 下がった D は under を外し、暗い設定した地域は上がる", () => {
    const state: ShellState = { open: false, raised: ["tsunami"], rightRaised: false, rightCards: false, eew: ["A", "B", "C", "D", "E"], report: [], base: [] };
    const frame = l12(state);
    expect(press(state, frame, 60, 100).raised).toEqual([]);
    expect(press(state, frame, 600, 100).raised).toEqual(["tsunami", "home"]);
  });

  it("Q6・Q7: 開いたカードの中は変えず、外は閉じる", () => {
    const state: ShellState = { open: true, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
    const frame = frameOf(state, place({ open: { id: "open", rect: rect(40, 145, 540, 717) }, middle: [home, tsunami] }));
    expect(press(state, frame, 300, 500)).toBe(state);
    expect(press(state, frame, 700, 300)).toEqual({ ...state, open: false });
  });

  it("Q8・Q9: 暗くない今日の地震は、左の列に緊急地震速報が無ければ開き、4 件以上なら変えない", () => {
    const quake = middle("quake", "left", rect(40, 700, 540, 200));
    const four: ShellState = { ...NONE, eew: ["A", "B", "C", "D"] };
    const q8 = frameOf(four, place({ eew: eewOf(["A", "B", "C", "D"]), middle: [quake] }), ["quake"]);
    expect(press(four, q8, 300, 800)).toBe(four);
    const three: ShellState = { ...NONE, eew: ["A", "B", "C"] };
    const q9 = frameOf(three, place({ eew: eewOf(["A", "B", "C"]), middle: [middle("quake", "left", rect(40, 315.5, 540, 300))] }), ["quake"]);
    expect(press(three, q9, 300, 400)).toEqual({ ...three, open: true });
  });
});

// T12 受入条件（D3・DS-LAYER-22）: sync と、状態が変わった後の旧い frame への押下。
describe("P4-DS-T12 sync", () => {
  const base: ShellState = { open: true, raised: ["x"], rightRaised: true, rightCards: true, eew: ["A"], report: [], base: [] };
  const sync = (state: ShellState, eew: string[], openable = true, rightCards = true) => reduceShell(state, { kind: "sync", eew, report: eew.map(() => null), left: state.raised, openable, rightCards, frame: null });

  it("組が増えると raised を空にして閉じ、同じ組（並びだけ違う組を含む）は変えない", () => {
    expect(sync(base, ["A", "B"])).toEqual({ open: false, raised: [], rightRaised: false, rightCards: true, eew: ["A", "B"], report: [null, null], base: [] });
    expect(sync(base, ["A"])).toBe(base);
    const two: ShellState = { ...base, eew: ["A", "B"] };
    expect(sync(two, ["B", "A"])).toBe(two);
  });

  it("描く前に {A,B}・{A} と届いても raised は空、組が同じで openable が偽なら閉じる", () => {
    const state: ShellState = { open: false, raised: ["x"], rightRaised: false, rightCards: true, eew: ["A"], report: [], base: [] };
    expect(sync(sync(state, ["A", "B"]), ["A"]).raised).toEqual([]);
    expect(sync(base, ["A"], false)).toEqual({ ...base, open: false });
  });

  it("状態が変わった後は、旧い frame への押下は効かない", () => {
    const state: ShellState = { open: false, raised: ["x"], rightRaised: false, rightCards: true, eew: ["A"], report: [], base: [] };
    const old = frameOf(state, place({ eew: eewOf(["A"]), middle: [warn] }));
    const changed = sync(state, ["A", "B"]);
    expect(reduceShell(changed, { kind: "press", frame: old, x: 1260, y: 300 })).toBe(changed);
    expect(sync(changed, ["A"]).raised).toEqual([]);
  });
});

// P4-DS2-T02 受入条件（P4-DS2-AC03・AC04・AC01）: 右の列は列ごと上げ下げし、左の列の下がったカードでは右の列を戻さない。右の列のカードの有無が変わる sync。
describe("P4-DS2-T02 reduceShell の列ごとの上げ下げと sync", () => {
  const press = (shell: ShellState, frame: ShellFrame, x: number, y: number) => reduceShell(shell, { kind: "press", frame, x, y });
  const sync = (state: ShellState, rightCards: boolean) => reduceShell(state, { kind: "sync", eew: state.eew, report: state.report, left: state.raised, openable: true, rightCards, frame: null });

  it("(b) 右の列が上がると A・B・C が全部下がり under は右の列の上がったカード全部、A・C は右の列だけ、D は左の列だけを戻す（#6・#7）", () => {
    const tsunami = middle("tsunami", "left", rect(40, 315.5, 540, 322));
    const r1 = middle("r1", "right", rect(1340, 40, 540, 543)), r2 = middle("r2", "right", rect(1340, 740, 540, 250));
    const input = { eew: eewOf(["A", "B", "C", "D", "E"]), middle: [home, tsunami, r1, r2] };
    const state: ShellState = { open: false, raised: ["tsunami"], rightRaised: true, rightCards: true, eew: ["A", "B", "C", "D", "E"], report: [], base: [] };
    const result = place({ ...input, raised: ["tsunami", "r1", "r2"] });
    for (const id of ["A", "B", "C"]) expect(find(result, id)).toMatchObject({ layer: "middle", under: ["r1", "r2"], column: "right" });
    for (const id of ["D", "E"]) expect(find(result, id)).toMatchObject({ layer: "middle", under: ["tsunami"], column: "left" });
    const frame = frameOf(state, result);
    const lowered = press(state, frame, 1850, 100);
    expect(lowered).toEqual({ ...state, rightRaised: false });
    const back = place({ ...input, raised: lowered.raised });
    expect(back.top.map((item) => item.id)).toEqual(["A", "B", "C", "tsunami"]);
    for (const id of ["r1", "r2"]) expect(find(back, id)).toMatchObject({ layer: "middle", dimmed: true });
    expect(press(state, frame, 60, 100)).toEqual({ ...state, raised: [] });
    expect(press(state, frame, 1850, 1000)).toEqual({ ...state, rightRaised: false });
    const pair: ShellState = { open: false, raised: [], rightRaised: true, rightCards: true, eew: ["A", "B", "C"], report: [], base: [] };
    const s1 = middle("s1", "right", rect(1340, 40, 540, 90)), w1 = middle("w1", "right", rect(1340, 147, 540, 335.5));
    const pairFrame = frameOf(pair, place({ eew: eewOf(["A", "B", "C"]), raised: ["s1", "w1"], middle: [s1, w1] }));
    expect(press(pair, pairFrame, 1500, 138)).toEqual({ ...pair, rightRaised: false });
    expect(press(pair, pairFrame, 1300, 138)).toBe(pair);
    const both: ShellState = { ...state, raised: ["home", "tsunami"] };
    expect(press(both, frameOf(both, place({ ...input, raised: ["home", "tsunami", "r1", "r2"] })), 300, 305)).toEqual({ ...both, raised: [] });
  });

  it("(d) 組が同じで右の列のカードの有無が変わる sync は新しい shell を返し、0 枚なら右の列を戻し、旧い frame への押下は効かない（#4・#19・#20）", () => {
    const one = { eew: eewOf(["A"]), middle: [warn] };
    const up: ShellState = { open: false, raised: [], rightRaised: true, rightCards: true, eew: ["A"], report: [], base: [] };
    const upFrame = frameOf(up, place({ ...one, raised: ["warn"] }));
    expect(sync(up, true)).toBe(up);
    const emptied = sync(up, false);
    expect(emptied).toEqual({ ...up, rightRaised: false, rightCards: false });
    expect(press(emptied, upFrame, 1260, 300)).toBe(emptied);
    expect(sync(emptied, true)).toEqual({ ...up, rightRaised: false });

    const idle: ShellState = { ...up, rightRaised: false };
    const idleFrame = frameOf(idle, place(one));
    expect(press(idle, idleFrame, 1260, 300)).toEqual(up);
    const gone = sync(idle, false);
    expect(gone).toEqual({ ...idle, rightCards: false });
    expect(press(gone, idleFrame, 1260, 300)).toBe(gone);
  });
});

// P4-RAG-T01 契約境界（P4-RAG-AC01・AC02）: 上げたカードをもう 1 回押すと、下がった緊急地震速報のカードを押した時と同じ中身になる
describe("P4-RAG-T01 pressing a raised card again", () => {
  it("そのカードのために下がったカードを押した時と同じ。印を渡したカード・手前の緊急地震速報のカード・開いている間は、下げない", () => {
    const left = (id: string, y: number, h: number) => middle(id, "left", rect(40, y, 540, h)), right = (id: string, y: number, h: number) => middle(id, "right", rect(1340, y, 540, h));
    const near = left("tsunami", 315.5, 322), far = left("tsunami", 380, 322), tall = left("home", 40, 323), low = right("low", 740, 250);
    const D = [60, 100] as const, A = [1850, 100] as const, HOME = [600, 100] as const, TSUNAMI = [600, 500] as const;
    const press = (state: ShellState, frame: ShellFrame, [x, y]: readonly [number, number]) => reduceShell(state, { kind: "press", frame, x, y });
    const five = eewOf(["A", "B", "C", "D", "E"]), base: ShellState["base"] = [{ id: "D", report: "forecast" }, { id: "E", report: "forecast" }];
    const scene = (ids: readonly string[], list: readonly ShellMiddle[], raised: readonly string[], rightRaised = false) => {
      const state: ShellState = { ...NONE, raised, rightRaised, rightCards: rightRaised, eew: ids, report: ids.map(() => "forecast" as const), base: rightRaised ? [{ id: "A", report: "forecast" }] : base };
      return { state, frame: frameOf(state, place({ eew: five.filter((slot) => ids.includes(slot.id)), middle: list, raised: [...raised, ...list.filter((item) => rightRaised && item.column === "right").map((item) => item.id)] })) };
    };
    const ABCDE = ["A", "B", "C", "D", "E"];
    // 押す点と、同じ中身になる「下がったカード」の点、残る上げた状態
    const table: readonly (readonly [name: string, at: ReturnType<typeof scene>, point: readonly [number, number], same: readonly [number, number], want: Partial<ShellState>])[] = [
      ["左の 1 枚", scene(ABCDE, [home, near], ["tsunami"]), TSUNAMI, D, { raised: [], base: [] }],
      ["同じ D に重なる 2 枚の上", scene(ABCDE, [home, near], ["home", "tsunami"]), HOME, D, { raised: [], base: [] }],
      ["同じ D に重なる 2 枚の下", scene(ABCDE, [home, near], ["home", "tsunami"]), TSUNAMI, D, { raised: [], base: [] }],
      ["D に重なる 1 枚と E だけに重なる 1 枚", scene(ABCDE, [tall, far], ["home", "tsunami"]), HOME, D, { raised: ["tsunami"], base }],
      ["右の列の重なっていない 1 枚", scene(["A"], [warn, low], [], true), [1500, 800], A, { rightRaised: false, base: [] }],
    ];
    for (const [name, { state, frame }, point, same, want] of table) {
      if (name.startsWith("右")) expect(find({ top: frame.cards, middle: [], cover: [] }, "low")).toMatchObject({ layer: "top", shifted: false });
      const next = press(state, frame, point);
      expect([name, next]).toEqual([name, press(state, frame, same)]);
      expect([name, next]).toEqual([name, { ...state, ...want }]);
    }
    // D と E の両方に重なる 1 枚は、どちらか片方だけに重なるカードも一緒に下げる
    const both = scene(ABCDE, [home, near, left("quakes", 650, 60)], ["home", "tsunami", "quakes"]);
    expect(press(both.state, both.frame, TSUNAMI)).toEqual({ ...both.state, raised: [], base: [] });
    expect(press(both.state, both.frame, D).raised).toEqual(["quakes"]);
    const kept = scene(ABCDE, [home, near], ["tsunami"]);
    expect(press(kept.state, { ...kept.frame, cards: kept.frame.cards.map((card) => (card.id === "tsunami" ? { ...card, staysRaised: true } : card)) }, TSUNAMI)).toBe(kept.state);
    expect(press(kept.state, kept.frame, A)).toBe(kept.state);
    const open: ShellState = { ...NONE, open: true, rightRaised: true, rightCards: true, eew: ["A"], report: ["forecast"] };
    const opened = frameOf(open, place({ eew: eewOf(["A"]), open: { id: "open", rect: rect(40, 145, 540, 717) }, raised: ["warn"], middle: [warn] }));
    expect(press(open, opened, [1260, 300])).toEqual({ ...open, open: false });
  });
});

// P4-RNB-T04 契約境界（P4-RNB-AC03）: 手前に見えている縦書きの名前の箱の押下。箱が手前かはブラウザが決め、main.ts が name で渡す
describe("P4-RNB-T04 pressing a name box", () => {
  it("箱が手前に見えている点は、下に何が在ってもその箱のカードの押下で、見えていない点は箱が無い時と同じ", () => {
    const boxed = (shell: ShellState, input: Partial<ShellLayerInput>, boxes: Readonly<Record<string, ShellRect>>): ShellFrame => {
      const frame = frameOf(shell, place(input));
      return { ...frame, cards: frame.cards.map((item) => ({ ...item, nameBox: item.dimmed && boxes[item.id] != null ? { texts: [], rect: boxes[item.id] } : null })) };
    };
    const press = (shell: ShellState, frame: ShellFrame, x: number, y: number, hidden = false) => {
      const name = hidden ? undefined : frame.cards.find(({ nameBox: box }) => box != null && x >= box.rect.x && x < box.rect.x + box.rect.w && y >= box.rect.y && y < box.rect.y + box.rect.h)?.id;
      return reduceShell(shell, { kind: "press", frame, x, y, name });
    };
    const right: ShellState = { ...NONE, rightCards: true, eew: ["A"], report: ["forecast"] }, up: ShellState = { ...right, rightRaised: true, base: [{ id: "A", report: "forecast" }] };
    const special = middle("special", "right", rect(1340, 40, 540, 135.5)), danger = middle("danger", "right", rect(1340, 192.5, 540, 300));
    const onRight = (shell: ShellState) => boxed(shell, { eew: eewOf(["A"]), middle: [special, danger], raised: shell.rightRaised ? ["special", "danger"] : [] }, { special: rect(1260, 56, 64, 143.2) });
    expect(press(right, onRight(right), 1290, 185)).toEqual(up); // カードの間
    expect(press(up, onRight(up), 1290, 185)).toBe(up);
    expect(press(right, onRight(right), 1250, 185)).toBe(right);
    const left: ShellState = { ...NONE, eew: ["A", "B", "C", "D"] }, low = middle("low", "left", rect(40, 40, 540, 120)), under = middle("under", "left", rect(40, 177, 540, 300));
    const onLeft = boxed(left, { eew: eewOf(left.eew), middle: [low, under] }, { low: rect(596, 56, 64, 172) });
    expect([168, 215].map((y) => press(left, onLeft, 628, y).raised)).toEqual([["low"], ["low"]]); // 地図の上、下の暗いカードの上
    expect(press(right, onRight(right), 1290, 185, true)).toBe(right); // 上の中央の行に隠れた箱
  });
});
