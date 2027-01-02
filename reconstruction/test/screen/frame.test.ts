import { describe, expect, it, vi } from "vitest";

import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import type { ShellCard, ShellCardEntry, ShellClientState, ShellDetail, ShellFrameInput, ShellMapShapes, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import { receiveShell, screenFrame, shellSync } from "../../src/display/screen/frame";
import { clockText, formatJst } from "../../src/display/screen/time";
import { areaName } from "../../src/display/screen/area-names";
import { TOKEN_CLASS } from "../../src/display/screen/tokens";
import { tsunamiCards } from "../../src/display/screen/tsunami-cards";
import { warningArrivals } from "../../src/display/screen/arrivals";
import { arrivePages, nextPages, settlePages, type PageState } from "../../src/display/screen/pages";
import { warningCards } from "../../src/display/screen/warning-cards";
import { card, form, rect, row, rows, textOf } from "./screen-fixture";
import { reduceShell } from "../../src/display/screen/layout"; import { eewCards } from "../../src/display/screen/eew-cards"; import { toEewView } from "../../src/units/eew/eew-unit"; import { projectDisplayWire } from "../../src/view-projector/display-wire"; import type { DisplayWireState } from "../../src/view-projector/display-wire"; import { baseInput, emptyEew, emptyTsunami, eewStep, eewXml, fixture, projected, quietLosses, wire } from "../display-wire/display-wire-fixture"; import { clock, decodeFixture, receive } from "../tsunami-unit/tsunami-fixture"; import { arrivals } from "../../src/display/screen/arrivals"; import { quakeCards } from "../../src/display/screen/quake-cards";
const registry = vi.hoisted(() => ({ list: [] as ShellCardEntry[] }));
vi.mock("../../src/display/screen/cards", () => ({ get CARD_SOURCES() { return registry.list; } }));

// 要約の形（delivery summary）の分野の包みを持つ snapshot
const snapshot = { schemaVersion: "p4-display-wire-v3", streamId: "a", sequence: 1, current: { weatherCurrent: { unit: "U-W", contentRevision: "r", delivery: "summary", items: [] }, eew: { wire: { omitted: 0 } } } } as unknown as DisplayWireSnapshot;
const live: ShellClientState = { snapshot, unsupported: false, changed: [], detail: null };
const IDLE: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
const NOW = Date.UTC(2026, 10, 25, 12, 34);
const input = (state: ShellClientState, extra: Partial<ShellFrameInput> = {}): ShellFrameInput => ({ state, nowMs: NOW, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell: IDLE, silent: false, map: null, tsunamiLines: null, ...extra });
const use = (...sources: ShellCardEntry[]) => { registry.list = sources; };
const from = (source: (snapshot: DisplayWireSnapshot) => readonly ShellCard[], max: number): ShellCardEntry => ({ source: (snap) => source(snap).map((item) => () => item), max, title: "試験" }); const cards = (list: readonly ShellCard[], max = list.length): ShellCardEntry => from(() => list, max);
const find = (frame: ReturnType<typeof screenFrame>, id: string) => frame.cards.find((item) => item.id === id); const statusOf = (state: ShellClientState, extra: Partial<ShellFrameInput> = {}) => screenFrame(input(state, extra)).status.map(textOf);

// T06 受入条件（P4-DS-AC03・AC04・AC05・AC08・AC10・AC16）: CARD_SOURCES を作り物に差し替えた screenFrame と shellSync。
describe("P4-DS-T06 screenFrame・shellSync", () => {
  it("(a)(b) snapshot が無い・unsupported ならカード 0 で時計だけ、札は版が合わないときだけ。平常は札なし", () => {
    use(cards([card("c", "right", { forms: [form(90, rows(1))] })]));
    const none = screenFrame(input({ ...live, snapshot: null }));
    expect(none).toMatchObject({ cards: [], status: [], map: [], marks: [], mapTitle: null, clock: { rect: rect(40, 960, 540, 80), date: "2026/11/25", time: "21:34", sec: "00" } });
    expect(statusOf({ ...live, unsupported: true })).toEqual(["受け取った情報を表示できません"]);
    expect(screenFrame(input({ ...live, unsupported: true })).cards).toEqual([]);
    expect(screenFrame(input(live))).toMatchObject({ status: [], cards: [{ id: "c" }] });
  });

  it("(c)(f) ページの番号が多ければ最後のページ、要約の形の分野の包みはそのまま（無発令に替えず）関数へ渡り、カードは関数が返したものだけ", () => {
    const long = card("long", "right", { forms: [form(90, rows(30))] });
    const seen: unknown[] = [];
    use(from((snap) => { seen.push(snap.current.weatherCurrent); return [long]; }, 1));
    const last = screenFrame(input(live, { page: { left: 0, right: 99 } }));
    expect(last.pageCount.right).toBe(4);
    expect(textOf(find(last, "long")?.rows.at(-1))).toBe("r30");
    expect(seen[0]).toBe(snapshot.current.weatherCurrent);
    expect(seen[0]).toMatchObject({ delivery: "summary" });
    use(from(() => [], 1));
    expect(screenFrame(input(live)).cards).toEqual([]);
  });

  it("(d) 取消でカードが消えた snapshot の後は、今のページの外にあったカードも消える", () => {
    const long = card("long", "right", { place: 0, take: 0, forms: [form(90, rows(30))] });
    const side = card("side", "left", { forms: [form(90, [])] });
    const second = { ...snapshot, sequence: 2 } as DisplayWireSnapshot;
    use(from((snap) => (snap === snapshot ? [long, side] : [side]), 2));
    const before = screenFrame(input(live, { page: { left: 0, right: 2 } }));
    expect(before.cards.map((item) => item.id).sort()).toEqual(["long", "side"]);
    const after = screenFrame(input({ ...live, snapshot: second }, { page: { left: 0, right: 2 } }));
    expect(after.cards.map((item) => item.id)).toEqual(["side"]);
    expect(after.pageCount.right).toBe(1);

    // 1 ページ目だけに出るカード（本文の行を持つ形）は、2 ページ目を見ている間に消えても、1 ページ目からも消える
    const first = card("first", "right", { place: 0, take: 0, forms: [form(90, rows(2, 100, "f"))] });
    const flowing = card("flowing", "right", { place: 1, take: 1, forms: [form(90, rows(30))] });
    use(from((snap) => (snap === snapshot ? [first, flowing] : [flowing]), 2));
    const viewing = screenFrame(input(live, { page: { left: 0, right: 1 } }));
    expect(viewing.cards.map((item) => item.id)).toEqual(["flowing"]);
    expect(screenFrame(input(live, { page: { left: 0, right: 0 } })).cards.map((item) => item.id).sort()).toEqual(["first", "flowing"]);
    for (const right of [1, 0]) expect(screenFrame(input({ ...live, snapshot: second }, { page: { left: 0, right } })).cards.map((item) => item.id)).toEqual(["flowing"]);
  });

  it("(e)(k)(l) slot のカードは eewSlots の場所で最上層、開いたカードは先頭で中間の層に無く、同じ集め方で shellSync が組を返し、7 枚目は置かない", () => {
    const slots = Array.from({ length: 7 }, (_, i) => card(`e${i}`, "right", { slot: i, forms: [form(100, [])] }));
    const quake = card("quake", "left", { mayHide: true, forms: [form(90, rows(2))], opened: { rect: rect(40, 145, 540, 717), rows: [row(50, "open")] } });
    use(cards(slots.slice(0, 2), 2), cards([quake]));
    const frame = screenFrame(input(live, { shell: { open: true, raised: [], rightRaised: false, rightCards: false, eew: ["e0", "e1"], report: [], base: [] } }));
    expect(frame.cards.map((item) => item.id)).toEqual(["quake", "e0", "e1"]);
    expect(frame.cards[0]).toMatchObject({ layer: "top", rect: rect(40, 145, 540, 717), openable: true });
    expect(find(frame, "e1")).toMatchObject({ layer: "top", rect: rect(1340, 548, 540, 492) });
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["e0", "e1"], report: [null, null], left: ["quake"], openable: true, rightCards: false, frame: null });
    expect(shellSync({ ...live, unsupported: true }, NOW)).toEqual({ kind: "sync", eew: [], report: [], left: [], openable: false, rightCards: false, frame: null });

    // 集める順が slot の逆でも slot の順に並べ、6 までしか数えない
    use(cards([...slots].reverse(), 7));
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["e0", "e1", "e2", "e3", "e4", "e5"], report: [null, null, null, null, null, null], left: [], openable: false, rightCards: false, frame: null });
    // max を越えた分は、slot のカードも opened のあるカードも使わない
    const extra = [card("a", "right", { slot: 0, forms: [form(100, [])] }), card("b", "right", { slot: 1, forms: [form(100, [])] }),
      card("c", "left", { slot: 2, forms: [form(100, [])], opened: { rect: rect(40, 145, 540, 717), rows: [] } })];
    use(cards(extra, 2));
    expect(shellSync(live, NOW)).toEqual({ kind: "sync", eew: ["a", "b"], report: [null, null], left: [], openable: false, rightCards: false, frame: null });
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
    expect(find(frame, "right")?.mark).toMatchObject({ text: "1/4", at: "last" });
    expect(find(frame, "quake")?.mark).toMatchObject({ text: "1/2", at: "head" });
    expect(find(frame, "home")?.mark).toBeNull();
  });

  // P4-SC2-T03 受入条件（P4-SC2-AC01 (3)・AC03）
  it("P4-SC2-T03 止めた列は「停止中」と「再開」の字と左のボタンだけが違い、暗い間と開いている間は「再開」が無い", () => {
    const quake = (extra: Partial<ShellCard> = {}) => card("quake", "left", { place: 1, take: 1, mayHide: true, ...extra,
      forms: [{ ...form(90, rows(20)), head: [{ ...row(90), texts: [{ kind: "text", text: "地震 24時間", token: "text-head" }, { kind: "text", text: "25 件", token: "text-sub" }] }] }] });
    const right = card("right", "right", { forms: [form(90, rows(30))] }), BOTH = { left: true, right: true }, RESUME = { text: "地震の送りを再開", x: 247.4, y: 1.25 };
    const headOf = (frame: ReturnType<typeof screenFrame>) => find(frame, "quake")?.rows[0].texts.map((part) => (part.kind === "text" ? part.text : null));
    use(cards([right, quake()]));
    const moving = screenFrame(input(live)), held = screenFrame(input(live, { stopped: BOTH }));
    expect(headOf(moving)).toEqual(["地震 24時間", "25 件"]);
    expect(find(moving, "right")?.mark).toEqual({ text: "1/4", page: 0, pages: 4, at: "last", stopped: null, resume: null });
    expect(moving.resumeLeft).toBeNull();
    // 違いは、右の印、左の見出しの最後の字、左のボタンの 3 つだけ
    expect(held).toEqual({ ...moving, resumeLeft: RESUME, cards: moving.cards.map((item) => item.id === "right" ? { ...item, mark: { ...item.mark, stopped: "停止中", resume: "再開" } }
      : { ...item, rows: item.rows.map((line, i) => (i > 0 ? line : { ...line, texts: [line.texts[0], { kind: "text", text: "停止中", token: "text-sub" }] })) }) });

    // 緊急地震速報 4 件で左右とも暗い
    const eew = Array.from({ length: 4 }, (_, i) => card(`e${i}`, "right", { slot: i, forms: [form(100, [])] }));
    use(cards([right, quake(), ...eew]));
    const dark = screenFrame(input(live, { stopped: BOTH }));
    expect([find(dark, "right"), find(dark, "quake")].map((item) => item?.dimmed)).toEqual([true, true]);
    expect(find(dark, "right")?.mark).toMatchObject({ text: "1/4", stopped: "停止中", resume: null });
    expect([headOf(dark)?.at(-1), dark.resumeLeft]).toEqual(["停止中", RESUME]);
    // 地震のカードを開いている間
    use(cards([right, quake({ opened: { rect: rect(40, 145, 540, 717), rows: [row(50, "open")] } })]));
    const open = screenFrame(input(live, { stopped: BOTH, shell: { ...IDLE, open: true } }));
    expect([find(open, "right")?.mark?.stopped, find(open, "right")?.mark?.resume, open.resumeLeft]).toEqual(["停止中", null, null]);
    // 1 ページの列に止めた印を渡しても出さない
    use(cards([card("right", "right", { forms: [form(90, rows(1))] }), card("quake", "left", { mayHide: true, forms: [form(90, rows(1))] })]));
    expect(screenFrame(input(live, { stopped: BOTH }))).toEqual(screenFrame(input(live)));
  });

  it("(h) 同じ入力は割りを組み直さず、place と take だけ入れ替えると順が変わる", () => {
    const make = (placeA: number, placeB: number) => [
      card("A", "right", { place: placeA, take: placeA, forms: [form(100, rows(2))] }),
      card("B", "right", { place: placeB, take: placeB, forms: [form(100, rows(2))] })];
    let list = make(0, 1);
    use(from(() => list, 2));
    const first = screenFrame(input(live)), second = screenFrame(input(live));
    expect(find(second, "A")?.rows).toBe(find(first, "A")?.rows);
    expect(find(first, "A")?.rect.y).toBeLessThan(find(first, "B")?.rect.y ?? 0);
    list = make(1, 0);
    const swapped = screenFrame(input(live));
    expect(find(swapped, "B")?.rect.y).toBeLessThan(find(swapped, "A")?.rect.y ?? 0);
  });

  it("(i) max を越えて返す source は前から max 枚だけが描かれ、診断が 1 件残る", () => {
    const three = ["a", "b", "c"].map((id, i) => card(id, "right", { place: i, take: i, forms: [form(100, [])] }));
    use(from(() => three, 2));
    const frame = screenFrame(input(live));
    expect(frame.cards.map((item) => item.id)).toEqual(["a", "b"]);
    expect(frame.diagnostics).toEqual([{ reason: "cardSourceOverMax", entry: 0, returned: 3, max: 2 }]);
    expect(shellSync(live, NOW)).toMatchObject({ openable: false });
  });

  it("(j) 詳細が failed の札は 1 つ、版が合わない札が先、loading と refetch では出ない", () => {
    use();
    const detail = (status: ShellDetail["status"]): ShellDetail => ({ request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status, response: null });
    expect(statusOf({ ...live, detail: detail("failed") })).toEqual(["詳細を表示できません"]);
    expect(statusOf({ ...live, unsupported: true, detail: detail("failed") })).toEqual(["受け取った情報を表示できません", "詳細を表示できません"]);
    for (const status of ["loading", "refetch"] as const) expect(statusOf({ ...live, detail: detail(status) })).toEqual([]);
  });
});

// P4-SR-T02 受入条件（P4-SR-AC01 (3)(5)(6)）: 無受信の札
describe("P4-SR-T02 the line for a silent screen", () => {
  const SILENT = "画面の更新が止まっています";
  const failed: ShellDetail = { request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status: "failed", response: null };

  it("札だけが増え、ほかの frame の値は変わらない。snapshot が無い時も同じ字", () => {
    use(cards([card("c", "right", { forms: [form(90, rows(1))] })]));
    const usual = screenFrame(input(live));
    expect(usual).toMatchObject({ status: [], cards: [{ id: "c" }] });
    const silent = screenFrame(input(live, { silent: true })), empty = screenFrame(input({ ...live, snapshot: null }, { silent: true })); expect({ ...silent, status: silent.status.map(textOf) }).toEqual({ ...usual, status: [SILENT] });
    expect([empty.status.map(textOf), empty.cards]).toEqual([[SILENT], []]);
  });

  it("並びは、版違い・無受信・作れなかったカードの 1 行・詳細の失敗", () => {
    use(from(() => { throw new Error("fault"); }, 1));
    expect(statusOf({ ...live, unsupported: true, detail: failed }, { silent: true })).toEqual(["受け取った情報を表示できません", SILENT, "詳細を表示できません"]);
    expect(statusOf({ ...live, detail: failed }, { silent: true })).toEqual([SILENT, "表示できない情報があります（試験）", "詳細を表示できません"]);
  });
});

// P4-SN-T01 受入条件（P4-SN-AC02・AC03・AC04）: 上の中央の白い行と灰色の行の、字・見た目・高さと順
describe("P4-SN-T01 the status lines", () => {
  const jst = (text: string): number => Date.parse(`${text}+09:00`);
  const LOST_AT = jst("2026-12-26T23:08:01"), SCENE = jst("2026-12-26T23:08:20");
  type Shell = Pick<DisplayWireSnapshot, "host" | "connection" | "channels" | "recovery">;
  const calm: Shell = { host: { failure: null, lostFrameAt: null, faults: [] }, connection: { state: "connected", disconnectedAt: null, lastInputAt: null },
    channels: { desktop: "available", sound: "available" }, recovery: { restoration: {} as Shell["recovery"]["restoration"], digest: null, progress: null, eewUnverified: null } };
  const cut = (failure: Shell["host"]["failure"], lostFrameAt: number | null = LOST_AT): Partial<Shell> => ({ host: { ...calm.host, failure, lostFrameAt }, connection: { ...calm.connection, state: "reconnecting" } });
  const faults = (...list: Shell["host"]["faults"]): Partial<Shell> => ({ host: { ...calm.host, faults: list } });
  const heard = (sound: Shell["channels"]["sound"], desktop: Shell["channels"]["desktop"]): Partial<Shell> => ({ channels: { sound, desktop } });
  const unverified: Partial<Shell> = { recovery: { ...calm.recovery, eewUnverified: { fromWallMs: jst("2026-12-26T22:58:40"), toWallMs: jst("2026-12-26T23:05:10") } } };
  const white = (...lines: string[]) => ["status-strong", lines.length === 1 ? 48 : 88, ...lines], gray = (line: string) => ["status-quiet", 48, line];
  const CUT = white("切断中・再接続を試行中／最終受信 23:08"), SOUND = white("サウンドの問題が発生しています"), DESKTOP = white("通知の問題が発生しています");
  const UNVERIFIED = gray("緊急地震速報 22:58–23:05 は未確認"), CARD = white("表示できない情報があります（試験）"), DETAIL = gray("詳細を表示できません");
  const urgentStopped = { place: "urgent", kind: "stopped" } as const, RESTART = "FlEq を起動し直してください";
  const everything: Partial<Shell> = { ...cut("network"), host: { failure: "network", lostFrameAt: LOST_AT, faults: [urgentStopped, { place: "seismic", kind: "unresponsive" }] }, ...heard("failing", "failing"), ...unverified };
  const CLOCK = white("時計未確認"), unchecked = (values: Partial<Shell>): Partial<Shell> => ({ ...values, host: { ...(values.host ?? calm.host), clock: "unverified" } });
  const failed: ShellDetail = { request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status: "failed", response: null };
  const NONE: Partial<ShellClientState> = {};

  it("届いた値と時刻から、行の字・見た目・高さと順が決まる", () => {
    const table: readonly (readonly [name: string, values: Partial<Shell>, want: readonly unknown[], state?: Partial<ShellClientState>, extra?: Partial<ShellFrameInput>, broken?: boolean])[] = [
      ["平常", calm, []],
      ["23:08:20 の切断と未確認", { ...cut("network"), ...unverified }, [CUT, UNVERIFIED]],
      ["繋がり直した後の未確認（失った時刻は残る）", { ...unverified, host: { ...calm.host, lostFrameAt: LOST_AT } }, [UNVERIFIED]],
      ["翌日の 08:10 に見た切断", cut("network"), [white("切断中・再接続を試行中／最終受信 12月26日 23:08")], NONE, { nowMs: jst("2026-12-27T08:10:00") }],
      ["キーを断られた", cut("authRejected"), [white("受信を止めています", "API キーを確かめて、FlEq を起動し直してください")]],
      ...([
        ["network", "dmdata.jp に繋がりません・接続を試行中", "ネットワークの接続を確かめてください"], [null, "dmdata.jp に繋がりません・接続を試行中", "ネットワークの接続を確かめてください"],
        ["noContract", "dmdata.jp に有効な契約がありません", "区分を契約すると、自動で繋ぎ直して受信を始めます"],
        ["capacity", "この API キーで開ける接続の数が上限に達しています", "ほかの FlEq を止めるか、契約を確かめてください"],
        ["dmdata", "dmdata.jp が接続を受け付けませんでした", "しばらくしてから自動で繋ぎ直します"], ["startUncertain", "dmdata.jp に接続できたか確かめられませんでした", "自動で繋ぎ直します"],
      ] as const).map(([failure, reason, next]) => [`1 度も繋がらない ${failure}`, cut(failure, null), [white(reason, next)]] as const),
      ["緊急と地震の停止", faults(urgentStopped, { place: "seismic", kind: "stopped" }), [white("緊急地震速報などの処理が止まっています"), white("地震の処理が止まっています。", RESTART)]],
      ["応答しない物だけ", faults({ place: "weatherCurrent", kind: "unresponsive" }), [white("気象警報の処理が応答していません")]],
      ["止まった後ろに応答しない物", faults(urgentStopped, { place: "deferred", kind: "unresponsive" }), [white("緊急地震速報などの処理が止まっています。", RESTART), white("洪水などの処理が応答していません")]],
      ...(["unavailable", "isolated", "failing", "checking", "available"] as const).map((view, i) => [`音と通知が ${view}`, heard(view, view), [[SOUND], [SOUND, DESKTOP], [SOUND, DESKTOP], [], []][i]] as const),
      ["音だけ隔離中", heard("isolated", "available"), [SOUND]], ["通知だけ隔離中", heard("available", "isolated"), [DESKTOP]],
      ["版が合わない時のほかの全部", everything, [white("画面の更新が止まっています"), white("緊急地震速報などの処理が止まっています。", RESTART), white("地震の処理が応答していません"), CUT, SOUND, DESKTOP, CARD, UNVERIFIED, DETAIL],
        { detail: failed }, { silent: true }, true],
      // P4-ECM-T02 受入条件（P4-ECM-AC03）: 手元の時計を確かめ終えていない間の行
      ["時計だけ", unchecked({}), [CLOCK]],
      ["1 度も繋がらず時計も確かめていない", unchecked(cut("network", null)), [white("dmdata.jp に繋がりません・接続を試行中", "ネットワークの接続を確かめてください"), CLOCK]],
      ["ほかの全部と時計", unchecked(everything), [white("画面の更新が止まっています"), white("緊急地震速報などの処理が止まっています。", RESTART), white("地震の処理が応答していません"), CUT, CLOCK, SOUND, DESKTOP, CARD, UNVERIFIED, DETAIL],
        { detail: failed }, { silent: true }, true],
      ["版が合わない時の時計", unchecked(everything), [white("受け取った情報を表示できません")], { unsupported: true }],
      ["終了した時の時計", { ...unchecked(everything), connection: { ...calm.connection, state: "stopped" } }, [CARD, DETAIL], { detail: failed }, {}, true],
      ["時計の欄が知らない字", { host: { ...calm.host, clock: "later" } as unknown as Shell["host"] }, []],
      ["1 通も届いていない", everything, [], { snapshot: null }],
      ["版が合わない", everything, [white("受け取った情報を表示できません")], { unsupported: true }],
      ["終了した", { ...everything, connection: { ...calm.connection, state: "stopped" } }, [CARD, DETAIL], { detail: failed }, {}, true],
    ];
    for (const [name, values, want, state, extra, broken] of table) {
      use(...(broken === true ? [from(() => { throw new Error("fault"); }, 1)] : []));
      const frame = screenFrame(input({ ...live, snapshot: { ...snapshot, ...calm, ...values }, ...state }, { nowMs: SCENE, ...extra }));
      expect([name, frame.status.map((row) => [row.token, row.height, ...row.texts.map((part) => (part.kind === "text" ? part.text : part))])]).toEqual([name, want]);
    }
    // 届いた値に欄が無い時（配送より前の FlEq）は、その行だけが出ない
    use();
    expect(statusOf(live, { nowMs: SCENE })).toEqual([]);
    const { host: _host, ...older } = { ...calm, ...everything };
    expect(statusOf({ ...live, snapshot: { ...snapshot, ...older, host: undefined } as unknown as DisplayWireSnapshot }, { nowMs: SCENE })).toEqual([SOUND, DESKTOP, UNVERIFIED].map((row) => row[2]));
  });
});

// P4-SN-T02 受入条件（P4-SN-AC05）: 予報から警報に変わった時の赤い 1 行
describe("P4-SN-T02 the red line", () => {
  type Notice = DisplayWireSnapshot["notices"][number];
  const RED = "緊急地震速報が警報に変わりました", AT = Date.parse("2099-01-01T03:12:05+09:00");
  const source: NonNullable<Notice["source"]> = { id: "s", family: "VXSE45", office: null, officeTruncated: false, reportTime: AT };
  const notice = (extra: Partial<Notice> = {}): Notice => ({ id: "n", targetId: "t", unit: "U-E", kind: "eewWarning", operation: "normal", text: RED, source, expiresAt: AT + 15_000, ...extra });
  const [BOLD, TIME] = [["eew-bold", RED], ["ink", "　03:12:05"]] as const;
  const red = (...texts: (readonly [string | null, string])[]) => ["status-alert", 80, texts], drill = (...texts: (readonly [string | null, string])[]) => ["status-drill", 80, texts];
  const host = { failure: "network", lostFrameAt: AT, faults: [] }, recovery = { eewUnverified: { fromWallMs: AT, toWallMs: AT } };

  it("届いたお知らせから、赤い 1 行の字・見た目・高さが決まり、ほかの行の下に並びのまま出る", () => {
    use();
    const table: readonly (readonly [name: string, notices: readonly Notice[], want: readonly unknown[], values?: object, extra?: Partial<ShellFrameInput>])[] = [
      ["1 件", [notice()], [red(BOLD, TIME)]],
      ["2 件は届いた並びのまま", [notice({ source: { ...source, reportTime: AT + 2_000 } }), notice()], [red(BOLD, ["ink", "　03:12:07"]), red(BOLD, TIME)]],
      ["別の 2 件で、発表の時刻と届いた順が逆", [notice({ id: "z", targetId: "z" }), notice({ id: "a", targetId: "a", source: { ...source, reportTime: AT + 2_000 } })], [red(BOLD, TIME), red(BOLD, ["ink", "　03:12:07"])]],
      ["訓練", [notice({ operation: "training" })], [drill(["eew-train", "訓練"], BOLD, [null, "　03:12:05"])]],
      ["試験", [notice({ operation: "test" })], [drill(["eew-train", "試験"], BOLD, [null, "　03:12:05"])]],
      ["発表の時刻が無い", [notice({ source: { ...source, reportTime: null } }), notice({ source: null })], [red(BOLD), red(BOLD)]],
      ["ほかの種類だけ", [notice({ kind: "eewNew", text: "緊急地震速報を確認" }), notice({ kind: "unavailable" })], []],
      ["白い行と灰色の行の下", [notice()], ["切断中・再接続を試行中／最終受信 03:12", "緊急地震速報 03:12–03:12 は未確認", red(BOLD, TIME)], { host, recovery, connection: { state: "reconnecting" } }],
      ["無受信", [notice()], ["画面の更新が止まっています"], {}, { silent: true }],
      ["終了した", [notice()], [], { connection: { state: "stopped" } }],
    ];
    for (const [name, notices, want, values, extra] of table) {
      const frame = screenFrame(input({ ...live, snapshot: { ...snapshot, ...values, notices } as DisplayWireSnapshot }, { nowMs: AT + 1_000, ...extra }));
      expect([name, frame.status.map((row) => { const [part] = row.texts; return part.kind === "text" ? part.text : [row.token, row.height, part.texts.map((text) => [text.token, text.text])]; })]).toEqual([name, want]);
    }
  });
});

// P4-DR-T01 受入条件（P4-DR-AC01〜AC04）: 確認できていない分野の行の、入る分野・字・折り・高さと順
describe("P4-DR-T01 the domain rows", () => {
  const UNITS = { tsunami: "U-T", volcano: "U-V", earthquake: "U-Q", nankai: "U-N", weatherCurrent: "U-W", landslide: "U-L", flood: "U-R", briefing: "U-B", localBulletins: "U-M", typhoon: "U-Y", weatherTimeseries: "U-F", eew: "U-E" } as const;
  type Key = keyof typeof UNITS;
  // 取り直しの進み（null は progress に載っていない）と、通常の報の確認の状態
  type Seen = readonly [progress: "running" | "recovered" | "notRecovered" | "unsatisfied" | null, confirmation: "confirmed" | "partial" | "unconfirmed"];
  type Values = Readonly<{ connection?: object; notices?: readonly object[]; recovery: Readonly<{ progress: readonly object[] | null; eewUnverified?: object }>; current: Readonly<Record<string, object>> }>;
  const KEYS = Object.keys(UNITS) as Key[], TEN = KEYS.slice(0, 10);
  const item = (state: Seen[1], unconfirmed: object = {}) => ({ confirmation: { state, confirmedAt: null }, unconfirmed });
  // 届く progress は、名前の順の逆に並べる。確認の理由の件数は、緊急地震速報のほかは全部 0
  const shown = (seen: Partial<Record<Key, Seen>>, eew: object = {}, drill: Seen[1] = "confirmed", spoiled: object = drill === "confirmed" ? {} : { unreadableReport: 1 }): Values => ({
    recovery: { progress: KEYS.filter((key) => seen[key]?.[0] != null).reverse().map((key) => ({ unit: UNITS[key], state: seen[key]?.[0] })) },
    current: Object.fromEntries(KEYS.map((key) => [key, { unit: UNITS[key], items: [item(seen[key]?.[1] ?? "confirmed", key === "eew" ? eew : {}), item(drill, spoiled), item(drill, spoiled)] }])) });
  const same = (keys: readonly Key[], seen: Seen): Partial<Record<Key, Seen>> => Object.fromEntries(keys.map((key) => [key, seen]));
  const noProgress = (values: Values): Values => ({ ...values, recovery: { progress: null } });
  const without = (values: Values, items: unknown): Values => ({ ...values, current: { ...values.current, flood: { unit: UNITS.flood, items } } });
  const line = (label: string) => (height: number, ...names: string[]) => ["status-domains", height, ["eew-bold", label], ["status-names", ...names]];
  const FAILED = line("再取得失敗"), UNVERIFIED = line("情報が未確認"), RUNNING = line("再取得中");
  const TEN_LINES = ["津波・火山・地震・南海トラフ・", "気象警報・土砂災害・洪水・", "気象防災速報・地方の情報・台風"];
  const LOST = { freshnessSuspect: 1 }, EEW_ROW = UNVERIFIED(48, "緊急地震速報"), CUT = { connection: { state: "reconnecting" } };
  const mixed = { ...same(TEN, ["running", "unconfirmed"]), ...same(["tsunami", "volcano"], ["unsatisfied", "unconfirmed"]), ...same(["earthquake", "nankai"], ["recovered", "confirmed"]) };
  const three = shown({ tsunami: ["unsatisfied", "confirmed"], flood: ["recovered", "partial"], typhoon: ["running", "partial"] }, LOST);
  const detail: ShellDetail = { request: { unit: "U-T", part: "index", revision: "1", page: 0 }, streamId: "a", status: "failed", response: null };

  it("届いた取り直しの進みと確認の状態から、行の字・段ごとの名前・見た目・高さと順が決まる", () => {
    use();
    const table: readonly (readonly [name: string, values: Values, want: readonly unknown[], state?: Partial<ShellClientState>, extra?: Partial<ShellFrameInput>])[] = [
      // 進み 4 つ × 確認 3 つの 12 組。2 つの値で出る行の組は 10 分野とも違う
      ["12 組の 1 つ目", shown({ tsunami: ["unsatisfied", "confirmed"], volcano: ["running", "unconfirmed"], earthquake: ["recovered", "partial"], nankai: ["recovered", "confirmed"], weatherCurrent: ["unsatisfied", "unconfirmed"],
        landslide: ["notRecovered", "unconfirmed"], flood: ["running", "partial"], briefing: ["running", "confirmed"], localBulletins: ["unsatisfied", "partial"], typhoon: ["notRecovered", "confirmed"] }),
        [FAILED(48, "津波・気象警報・地方の情報"), UNVERIFIED(48, "地震・土砂災害"), RUNNING(48, "火山・洪水")]],
      ["12 組の 2 つ目", shown({ tsunami: ["running", "partial"], volcano: ["unsatisfied", "partial"], earthquake: ["running", "confirmed"], nankai: ["recovered", "unconfirmed"], weatherCurrent: ["notRecovered", "partial"],
        landslide: ["unsatisfied", "confirmed"], flood: ["notRecovered", "confirmed"], briefing: ["running", "unconfirmed"], localBulletins: ["recovered", "confirmed"], typhoon: ["unsatisfied", "unconfirmed"] }),
        [FAILED(48, "火山・土砂災害・台風"), UNVERIFIED(48, "南海トラフ・気象警報"), RUNNING(48, "津波・気象防災速報")]],
      ["08:12:03 の起動の直後（時系列は出ない）", shown(same([...TEN, "weatherTimeseries"], ["running", "unconfirmed"])), [RUNNING(128, ...TEN_LINES)]],
      ["時系列だけの失敗と未確認", shown({ weatherTimeseries: ["unsatisfied", "unconfirmed"] }), []],
      ["地震から後ろの 8 分野の失敗", shown({ ...same(TEN, ["unsatisfied", "unconfirmed"]), ...same(["tsunami", "volcano"], ["recovered", "confirmed"]) }),
        [FAILED(128, "地震・南海トラフ・気象警報・", "土砂災害・洪水・気象防災速報・", "地方の情報・台風")]],
      ["14:25:00 の津波だけの失敗", shown({ ...same(TEN, ["recovered", "confirmed"]), tsunami: ["unsatisfied", "unconfirmed"] }), [FAILED(48, "津波")]],
      ["21:13:10", shown(mixed), [FAILED(48, "津波・火山"), RUNNING(88, "気象警報・土砂災害・洪水・", "気象防災速報・地方の情報・台風")]],
      ["ほかの灰色の行・赤い 1 行との順", { ...three, notices: [{ kind: "eewWarning", operation: "normal", text: "赤い 1 行", source: null }], recovery: { ...three.recovery, eewUnverified: { fromWallMs: NOW, toWallMs: NOW } } },
        [["status-quiet", 48, "緊急地震速報 21:34–21:34 は未確認"], FAILED(48, "津波"), UNVERIFIED(48, "緊急地震速報・洪水"), RUNNING(48, "台風"), ["status-quiet", 48, "詳細を表示できません"], ["status-alert", 80, [null, "赤い 1 行"]]], { detail }],
      ["progress に載っていない分野", shown({ ...same(TEN, [null, "unconfirmed"]), earthquake: ["running", "unconfirmed"] }), [RUNNING(48, "地震")]],
      ["progress が null", noProgress(shown(same(TEN, ["running", "unconfirmed"]))), []],
      ["切れている間は失敗だけ", { ...three, ...CUT }, [FAILED(48, "津波")]],
      ["無受信の間は失敗だけ", three, [["status-strong", 48, "画面の更新が止まっています"], FAILED(48, "津波")], {}, { silent: true }],
      ["1 通も届いていない", three, [], { snapshot: null }],
      ["版が合わない", three, [["status-strong", 48, "受け取った情報を表示できません"]], { unsupported: true }],
      ["終了した", { ...three, connection: { state: "stopped" } }, []],
      ["訓練と試験だけが未確認", shown(same(TEN, ["running", "confirmed"]), {}, "unconfirmed"), []],
      ...(["freshnessSuspect", "unreadableReport", "capacityExceeded"] as const).map((reason) => [`緊急地震速報の ${reason}（progress は null）`, noProgress(shown({ eew: [null, "unconfirmed"] }, { [reason]: 1 })), [EEW_ROW]] as const),
      ["緊急地震速報の起動・切断・記録の片づけの理由だけ", shown({ eew: [null, "unconfirmed"] }, { startup: 1, disconnected: 1, scopeCapacity: 1, scopeRetired: 1 }), []],
      ["10 分野が確認済みで緊急地震速報だけ", shown(same(TEN, ["recovered", "confirmed"]), LOST), [EEW_ROW]],
      ["11 個で 4 段", shown(same(TEN, ["recovered", "unconfirmed"]), LOST),
        [UNVERIFIED(168, "緊急地震速報・津波・火山・地震・", "南海トラフ・気象警報・土砂災害・", "洪水・気象防災速報・地方の情報・", "台風")]],
      // 届いた値に欄が無い時は、その分野の失敗のほかだけが出ない（P4-DR-AC01 (7)）
      ...([["items が無い", undefined], ["確認の欄が無い", [{}, item("unconfirmed"), item("unconfirmed")]]] as const).flatMap(([name, items]) => [
        [`${name}分野`, without(shown({ flood: ["running", "unconfirmed"], typhoon: ["running", "unconfirmed"] }), items), [RUNNING(48, "台風")]],
        [`${name}分野の失敗`, without(shown({ flood: ["unsatisfied", "unconfirmed"], typhoon: ["running", "unconfirmed"] }), items), [FAILED(48, "洪水"), RUNNING(48, "台風")]]] as const),
      ["知らない記号", { ...three, recovery: { progress: [{ unit: "U-X", state: "unsatisfied" }, ...three.recovery.progress ?? []] } }, [FAILED(48, "津波"), UNVERIFIED(48, "緊急地震速報・洪水"), RUNNING(48, "台風")]],
    ];
    for (const [name, values, want, state, extra] of table) {
      const frame = screenFrame(input({ ...live, snapshot: { ...snapshot, connection: { state: "connected" }, ...values } as unknown as DisplayWireSnapshot, ...state }, extra));
      expect([name, frame.status.map((row) => [row.token, row.height, ...row.texts.map((part) => (part.kind === "group" ? [part.token, ...part.texts.map((text) => text.text)] : row.token === "status-domains" ? [part.token, part.text] : part.text))])]).toEqual([name, want]);
    }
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
  const W1 = card("W1", "right", { place: 1, take: 1, forms: [form(90, [row(400)])] });
  const W2 = card("W2", "right", { place: 2, take: 2, forms: [form(90, [row(410)])] });
  const at = (frame: ReturnType<typeof screenFrame>, layer: "top" | "middle") => frame.cards.filter((item) => item.layer === layer).map((item) => item.id);

  it("(a)〜(d) 右の列のずれて出た所を押すと今のページの右の列が全部上がり A〜C が全部下がり、ページを送っても上がったまま、左の列は raised の id だけ", () => {
    use(cards([slot("A", 0), slot("B", 1), slot("C", 2), S, W1, W2]));
    const idle = reduceShell(IDLE, shellSync(live, NOW));
    expect(idle).toEqual({ ...IDLE, rightCards: true, eew: ["A", "B", "C"], report: [null, null, null] });
    const first = screenFrame(input(live, { shell: idle }));
    expect([find(first, "S")?.rect, find(first, "W1")?.rect]).toEqual([rect(1244, 40, 540, 90), rect(1244, 147, 540, 545.5)]);
    const up = reduceShell(idle, { kind: "press", frame: first, x: 1260, y: 300 });
    expect(up).toEqual({ ...idle, rightRaised: true });

    const page1 = screenFrame(input(live, { shell: up }));
    expect(at(page1, "top")).toEqual(["S", "W1"]);
    for (const id of ["S", "W1"]) expect(find(page1, id)).toMatchObject({ dimmed: false, column: "right" });
    for (const id of ["A", "B", "C"]) expect(find(page1, id)).toMatchObject({ layer: "middle", under: ["S", "W1"] });

    const page2 = screenFrame(input(live, { shell: up, page: { left: 0, right: 1 } }));
    expect(find(page2, "W2")?.rect).toEqual(rect(1244, 147, 540, 545.5));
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

// 緊急地震速報のカード（slot は列と段の番号、report は報の区分、cancel は取消のカードの中身の高さ）
const eewCard = (id: string, slot: number, report: ShellCard["report"] = "forecast", cancel: number | null = null): ShellCard =>
  card(id, slot < 3 ? "right" : "left", { slot, report: cancel == null ? report : "cancel", cancelHeight: cancel, forms: [form(100, [])] });
const SHORT_CANCEL = 259.5;

// P4-EEW2-T02 受入条件（P4-EEW2-AC04）: 決まった位置（表 §3.1、100%）。上端は slot と形だけで決まり、取消のカードの高さは中身の高さ。
describe("P4-EEW2-T02 the fixed places of the EEW cards and the clock", () => {
  const rects = (list: readonly ShellCard[]) => { use(cards(list)); const frame = screenFrame(input(live)); return list.map((item) => find(frame, item.id)?.rect); };

  it("表 §5.1 の場面: 上端は slot と形だけで決まり、取消のカードの高さ・取消になったこと・字の長さでは変わらない", () => {
    const A = eewCard("A", 0, "cancel", SHORT_CANCEL);
    // S9・S9b: 取消の A だけの右の列へ移した D・届いた G は 2 件の形の段 1
    expect(rects([A, eewCard("D", 1)])).toEqual([rect(1340, 40, 540, SHORT_CANCEL), rect(1340, 548, 540, 492)]);
    // S9c: D・E が移ると 3 件の形で 379・718、D が取消になっても E は 718
    expect(rects([A, eewCard("D", 1), eewCard("E", 2)]).slice(1)).toEqual([rect(1340, 379, 540, 322), rect(1340, 718, 540, 322)]);
    expect(rects([A, eewCard("D", 1, "cancel", SHORT_CANCEL), eewCard("E", 2)]).slice(1)).toEqual([rect(1340, 379, 540, SHORT_CANCEL), rect(1340, 718, 540, 322)]);
    // S16: D 40・E 548、D が取消になっても E は 548
    expect(rects([eewCard("D", 0, "cancel", SHORT_CANCEL), eewCard("E", 1)])).toEqual([rect(1340, 40, 540, SHORT_CANCEL), rect(1340, 548, 540, 492)]);
    // S18: D だけになると 1 件の形
    expect(rects([eewCard("D", 0)])).toEqual([rect(1340, 40, 540, 1000)]);
    // S20・S24: G 379・D 718、G が取消で短くなっても D は 718
    expect(rects([A, eewCard("G", 1), eewCard("D", 2)]).slice(1)).toEqual([rect(1340, 379, 540, 322), rect(1340, 718, 540, 322)]);
    expect(rects([A, eewCard("G", 1, "cancel", SHORT_CANCEL), eewCard("D", 2)])[2]).toEqual(rect(1340, 718, 540, 322));
    // S21: A の取消が外れると、G の取消は段 0 の 40、D は 2 件の形の段 1
    expect(rects([eewCard("G", 0, "cancel", SHORT_CANCEL), eewCard("D", 1)])).toEqual([rect(1340, 40, 540, SHORT_CANCEL), rect(1340, 548, 540, 492)]);
    // S25: A の取消の文が 1 行（37.5px）伸びても D は 548
    expect(rects([eewCard("A", 0, "cancel", SHORT_CANCEL + 37.5), eewCard("D", 1)])[1]).toEqual(rect(1340, 548, 540, 492));
    // S10: 分かれた 2 件はそれぞれの列の 40 で 492
    expect(rects([eewCard("A", 0), eewCard("D", 3)])).toEqual([rect(1340, 40, 540, 492), rect(40, 40, 540, 492)]);
    // 左の列の D だけが残る 1 件（slot 3、取消のカード）は左の列の (40, 40) で、高さは中身
    expect(rects([eewCard("D", 3, "cancel", SHORT_CANCEL)])).toEqual([rect(40, 40, 540, SHORT_CANCEL)]);
  });

  it("S13: 左の列の緊急地震速報のカードが 3 枚の 5 件は時計が下の中央の時刻だけ、左の列が 2 枚の 5 件は左下の年月日つき", () => {
    use(cards([eewCard("B", 1), eewCard("C", 2), eewCard("D", 3), eewCard("E", 4), eewCard("F", 5)]));
    const centered = screenFrame(input(live));
    expect(centered.clock).toEqual({ rect: rect(824, 960, 272, 80), date: "", time: "21:34", sec: "00" });
    expect(centered.cards.every((item) => item.layer === "top")).toBe(true);
    use(cards([eewCard("A", 0), eewCard("B", 1), eewCard("C", 2), eewCard("D", 3), eewCard("E", 4)]));
    expect(screenFrame(input(live)).clock).toEqual({ rect: rect(40, 960, 540, 80), date: "2026/11/25", time: "21:34", sec: "00" });
  });

  it("AC04 (5)（2026-12-15 夜 e0-left-clock の問い 1 A、面の重なりは 2026-12-16 問い 3 A）: 左の列に 1 件の D は取消の間は左下の年月日つき、続報で生きた D（高さ 1000）が時計に重なると下の中央の時刻だけ", () => {
    use(cards([eewCard("D", 3, "cancel", SHORT_CANCEL)]));
    expect(screenFrame(input(live)).clock.rect).toEqual(rect(40, 960, 540, 80));
    use(cards([eewCard("D", 3)]));
    expect(screenFrame(input(live)).clock).toEqual({ rect: rect(824, 960, 272, 80), date: "", time: "21:34", sec: "00" });
  });

  // AC04 (5) の境: 右の列が空で左の列に取消の D・E が残り（R3 は取消を移さない）、E が生きた報に戻ると 2 件の形の段 1（548〜1040）が時計に重なる
  it("2 件の形の左の列の段 1 の E が取消の間は左下の年月日つき、生きた報に戻ると下の中央の時刻だけ", () => {
    use(cards([eewCard("D", 3, "cancel", SHORT_CANCEL), eewCard("E", 4, "cancel", SHORT_CANCEL)]));
    expect(screenFrame(input(live)).clock.rect).toEqual(rect(40, 960, 540, 80));
    use(cards([eewCard("D", 3, "cancel", SHORT_CANCEL), eewCard("E", 4)]));
    const frame = screenFrame(input(live));
    expect(find(frame, "E")?.rect).toEqual(rect(40, 548, 540, 492));
    expect(frame.clock.rect).toEqual(rect(824, 960, 272, 80));
  });
});

// P4-EEW2-T03 受入条件（P4-EEW2-AC06・AC07）: reduceShell・screenFrame・shellSync の列で、表 §5.1 の S1〜S8・S12・S14・S15・S19・S27 を流す。
describe("P4-EEW2-T03 opening the dark quake card and returning lowered EEW cards on a warning", () => {
  // 左の列: 設定した地域 40〜298.5、津波 315.5〜637.5、今日の地震 654.5〜943（L7 の組）。右の列: 警報のカード 40〜583（A に重なる）
  const OPENED = rect(40, 40, 540, 817);
  const home = card("home", "left", { place: 0, take: 0, forms: [form(258.5, [])] });
  const tsunami = card("tsunami", "left", { place: 1, take: 1, forms: [form(322, [])] });
  const quake = card("quake", "left", { place: 2, take: 2, mayHide: true, forms: [form(288.5, [])], opened: { rect: OPENED, rows: [row(50, "open")] } });
  const warnCard = card("W", "right", { place: 0, take: 0, forms: [form(543, [])] });
  const run = (list: () => readonly ShellCard[]) => {
    let shell: ShellState = IDLE;
    let frame = screenFrame(input(live, { shell }));
    use(from(() => list(), 12));
    // 受けて描く（main.ts の snapshot の受けと描く 1 回）
    const sync = () => { shell = receiveShell(input(live, { shell })); frame = screenFrame(input(live, { shell })); return shell; };
    // 描く 1 回だけ（状態を変えない）
    const draw = () => { frame = screenFrame(input(live, { shell })); return shell; };
    // main.ts の snapshot を採った時の 1 回（描かない）
    const publish = () => { shell = receiveShell(input(live, { shell })); return shell; };
    const press = (x: number, y: number) => { shell = reduceShell(shell, { kind: "press", frame, x, y }); frame = screenFrame(input(live, { shell })); return shell; };
    const at = (id: string) => find(frame, id);
    return { sync, publish, draw, press, at, frame: () => frame, shell: () => shell };
  };
  const reports = (values: Record<string, ShellCard["report"]>) => (id: string): ShellCard["report"] => values[id] ?? "forecast";
  const five = (report: (id: string) => ShellCard["report"]) => [...["A", "B", "C", "D", "E"].map((id, slot) => eewCard(id, slot, report(id))), home, tsunami, quake, warnCard];

  it("S1・S2・S8: 右の列を上げて下がった A は、予報のままでは戻らず、警報の続報で A〜C が全部戻る", () => {
    let report = reports({});
    const screen = run(() => [eewCard("A", 0, report("A")), eewCard("B", 1, report("B")), eewCard("C", 2, report("C")), warnCard]);
    const before = screen.sync();
    expect(screen.press(1260, 300)).toMatchObject({ rightRaised: true });
    for (const id of ["A", "B", "C"]) expect(screen.at(id)).toMatchObject({ layer: "middle" });
    const raised = screen.shell();
    expect(raised).not.toBe(before);
    // 第5報（予報のまま）。1 回の公開の中で予報 → 警報 → 予報と変わっても、画面が見るのは末尾の予報
    expect(screen.sync()).toBe(raised);
    report = reports({ B: "warning" });
    expect(screen.sync()).toMatchObject({ rightRaised: false, base: [] });
    for (const id of ["A", "B", "C"]) expect(screen.at(id)).toMatchObject({ layer: "top" });
  });

  it("S3・S4: 取消では戻らず、組が変われば上げた状態と基準が空になり、新しいカードの続報では何も戻らない", () => {
    let list: ShellCard[] = [eewCard("A", 0), eewCard("B", 1), eewCard("C", 2), warnCard];
    const screen = run(() => list);
    screen.sync();
    screen.press(1260, 300);
    list = [eewCard("A", 0, "cancel", SHORT_CANCEL), eewCard("B", 1), eewCard("C", 2), warnCard];
    expect(screen.sync()).toMatchObject({ rightRaised: true });
    list = [eewCard("B", 0), eewCard("C", 1), eewCard("G", 2), warnCard];
    expect(screen.sync()).toMatchObject({ rightRaised: false, raised: [], base: [] });
    list = [eewCard("B", 0), eewCard("C", 1), eewCard("G", 2, "warning"), warnCard];
    expect(screen.sync()).toMatchObject({ rightRaised: false, base: [] });
  });

  it("S14・S27: 左の列は、警報になったカードを覆う上げたカードだけを下ろし、ほかに覆われたカードは下がったまま", () => {
    let report = reports({});
    const screen = run(() => five(report));
    screen.sync();
    screen.press(600, 500);
    expect(screen.shell().raised).toEqual(["tsunami"]);
    for (const id of ["D", "E"]) expect(screen.at(id)).toMatchObject({ layer: "middle", under: ["tsunami"] });
    // S14: D が警報になると津波のカードが下りて D・E が戻る
    report = reports({ D: "warning" });
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
    for (const id of ["D", "E"]) expect(screen.at(id)).toMatchObject({ layer: "top" });

    // S27: 津波が D・E を、設定した地域が D を覆う組で E が警報になると、津波だけが下りて D は設定した地域の下に残る
    report = reports({});
    const again = run(() => five(report));
    again.sync();
    again.press(600, 500);
    again.press(600, 100);
    expect(again.shell().raised).toEqual(["tsunami", "home"]);
    report = reports({ E: "warning" });
    expect(again.sync()).toMatchObject({ raised: ["home"], base: [{ id: "D", report: "forecast" }] });
    expect(again.at("D")).toMatchObject({ layer: "middle", under: ["home"] });
    expect(again.at("E")).toMatchObject({ layer: "top" });
  });

  it("S19: 警報の時に下げた D は、予報を経て警報になっても戻らず、右の列の押下でも基準は替わらない", () => {
    let report = reports({ D: "warning" });
    const screen = run(() => five(report));
    screen.sync();
    screen.press(600, 500);
    report = reports({});
    screen.sync();
    screen.press(1260, 300);
    expect(screen.shell().base.find((item) => item.id === "D")).toEqual({ id: "D", report: "warning" });
    report = reports({ D: "warning" });
    expect(screen.sync()).toMatchObject({ raised: ["tsunami"] });
    expect(screen.at("D")).toMatchObject({ layer: "middle", under: ["tsunami"] });
  });

  it("S7・S15: 報の区分だけが変わった sync の後は旧い frame への押下が効かず、値の同じ sync は同じ object で基準も残る", () => {
    let report = reports({});
    const screen = run(() => five(report));
    screen.sync();
    screen.press(600, 500);
    const pressed = screen.shell();
    expect(screen.sync()).toBe(pressed);
    expect(screen.sync()).toBe(pressed);
    const old = screen.frame();
    report = reports({ A: "warning" });
    const changed = screen.sync();
    expect(changed).not.toBe(pressed);
    expect(changed.base).toBe(pressed.base);
    expect(reduceShell(changed, { kind: "press", frame: old, x: 600, y: 100 })).toBe(changed);
  });

  it("AC06 (1)(2)(5) S5: 6 件で暗い今日の地震を押すと開き、D・E・F は下がって x 136、E の警報で閉じて戻る。4 件の D も x 136", () => {
    let report = reports({});
    const six = () => [...["A", "B", "C", "D", "E", "F"].map((id, slot) => eewCard(id, slot, report(id))), home, tsunami, quake, warnCard];
    const screen = run(six);
    screen.sync();
    screen.press(600, 500);
    screen.press(1260, 300);
    expect(screen.shell()).toMatchObject({ raised: ["tsunami"], rightRaised: true });
    // 左の列の上げた状態は空、右の列の上げた状態はそのまま（DS-LAYER-57）
    expect(screen.press(600, 800)).toMatchObject({ open: true, raised: [], rightRaised: true });
    expect(screen.frame().cards[0]).toMatchObject({ id: "quake", layer: "top", rect: OPENED });
    // 下がった D・E・F の旧い矩形を cover に残さない（残ると中間の層のずれた F の見えている所が切り抜かれる）
    expect(screen.frame().cover.filter((r) => r.x === 40)).toEqual([OPENED]);
    for (const [id, y] of [["D", 40], ["E", 379], ["F", 718]] as const) expect(screen.at(id)).toMatchObject({ layer: "middle", dimmed: true, shifted: true, rect: rect(136, y, 540, 322), under: ["quake"] });
    report = reports({ E: "warning" });
    expect(screen.sync()).toMatchObject({ open: false });
    for (const id of ["D", "E", "F"]) expect(screen.at(id)).toMatchObject({ layer: "top" });

    // (5) ずれた D の見えている所を押すと閉じる
    report = reports({});
    const closing = run(six);
    closing.sync();
    closing.press(600, 800);
    expect(closing.press(650, 100)).toMatchObject({ open: false, base: [] });

    const first = card("quake", "left", { place: 0, take: 0, mayHide: true, forms: [form(288.5, [])], opened: { rect: OPENED, rows: [row(50, "open")] } });
    const four = run(() => [...["A", "B", "C", "D"].map((id, slot) => eewCard(id, slot)), first]);
    four.sync();
    expect(four.press(600, 200)).toMatchObject({ open: true });
    expect(four.at("D")).toMatchObject({ layer: "middle", rect: rect(136, 40, 540, 322) });
  });

  it("S6・S12: 開いている間に組が変われば閉じる。分かれた 2 件で暗くない今日の地震を押しても変えない", () => {
    let list = [...["A", "B", "C", "D", "E", "F"].map((id, slot) => eewCard(id, slot)), home, tsunami, quake];
    const screen = run(() => list);
    screen.sync();
    screen.press(600, 800);
    list = [...["A", "B", "C", "D", "E", "G"].map((id, slot) => eewCard(id, slot, id === "G" ? "warning" : "forecast")), home, tsunami, quake];
    expect(screen.sync()).toMatchObject({ open: false, raised: [], base: [] });

    const split = run(() => [eewCard("A", 0), eewCard("D", 3), home, tsunami, quake]);
    const idle = split.sync();
    expect(split.at("quake")).toMatchObject({ dimmed: false });
    expect(split.press(300, 800)).toBe(idle);
  });

  // ヘルツの場面 a・b、短い開いたカード、S4 相当: 戻すかは下げた時に記録した覆いでなく、今の重なりで決める（AC07 (3)(6)(7)、AC06 (2)）
  const abcde = (report: (id: string) => ShellCard["report"]) => ["A", "B", "C", "D", "E"].map((id, slot) => eewCard(id, slot, report(id)));

  it("場面 a: 上げたカードの高さが変わって津波も D を覆うと、警報になった D を今覆う 2 枚を下ろし D・E が戻る", () => {
    let report = reports({}), homeHeight = 323;
    const screen = run(() => [...abcde(report), card("home", "left", { place: 0, take: 0, forms: [form(homeHeight, [])] }), tsunami, quake, warnCard]);
    screen.sync();
    screen.press(600, 100);
    screen.press(600, 500);
    expect([screen.at("D")?.under, screen.at("E")?.under]).toEqual([["home"], ["tsunami"]]);
    homeHeight = 258.5;
    screen.sync();
    expect(screen.at("D")?.under).toEqual(["home", "tsunami"]);
    report = reports({ D: "warning" });
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
    for (const id of ["D", "E"]) expect(screen.at(id)).toMatchObject({ layer: "top" });
  });

  it("場面 b: 警報で下げた D は津波のカードが消えて戻ると基準が外れ、設定した地域のカードで予報の時に下げ直すと、警報で戻る", () => {
    let report = reports({ D: "warning" }), withTsunami = true;
    const screen = run(() => [...abcde(report), home, ...(withTsunami ? [tsunami] : []), quake, warnCard]);
    screen.sync();
    screen.press(600, 500);
    expect(screen.shell().base).toContainEqual({ id: "D", report: "warning" });
    withTsunami = false;
    report = reports({});
    expect(screen.sync().base).toEqual([]);
    expect(screen.at("D")).toMatchObject({ layer: "top" });
    screen.press(600, 100);
    expect(screen.shell().base).toEqual([{ id: "D", report: "forecast" }]);
    report = reports({ D: "warning" });
    expect(screen.sync().raised).not.toContain("home");
    expect(screen.at("D")).toMatchObject({ layer: "top" });
  });

  // ヘルツの 4 巡目の P1-1（S31）の準備: 10:00 津波を上げて予報の D・E が下がる → 10:01.000 設定した地域が 323px に伸び、描いた直後に D は最上層 →
  // 10:01.005 258.5px に戻り D が警報。予報の時に下げた D は戻る（DS-LAYER-50）
  it("S31: 重なりが一時的に解けて D が最上層に出ても、予報の時に下げた D が警報になると津波が下りる", () => {
    let report = reports({}), homeHeight = 258.5;
    const screen = run(() => [...abcde(report), card("home", "left", { place: 0, take: 0, forms: [form(homeHeight, [])] }), tsunami, quake, warnCard]);
    screen.sync();
    screen.press(600, 500);
    homeHeight = 323;
    screen.sync();
    expect(screen.at("D")).toMatchObject({ layer: "top" });
    homeHeight = 258.5;
    report = reports({ D: "warning" });
    expect(screen.sync().raised).toEqual([]);
    expect(screen.at("D")).toMatchObject({ layer: "top" });
  });

  // 性質（P4-EEW2-AC07 (7)）: 受けた公開と押下の列が同じなら、間に描く 1 回を挟んでも終わりの raised・open・層が同じ。列ごとに終わりの期待も見る。
  // 押す前は必ず描く（押下は描いた frame に当たる）。列: 既存の S 場面、ヘルツの 5 巡目の 3 列のうち状態の 2 列、e0-fit-r5 の場面 A・B（B はヘルツの 1 列目と同じ）
  // size は list で組む場面の左の列のカードの高さ（id ごと）
  type Env = { report: (id: string) => ShellCard["report"]; homeHeight: number; openHeight: number; tsunami: boolean; size: Readonly<Record<string, number>> };
  type Step = ((env: Env) => void) | readonly [number, number];
  const warn = (ids: string) => (env: Env) => { env.report = reports(Object.fromEntries([...ids].map((id) => [id, "warning"]))); };
  const grow = (homeHeight: number, ids = "") => (env: Env) => { env.homeHeight = homeHeight; warn(ids)(env); };
  const openTo = (openHeight: number, ids = "") => (env: Env) => { env.openHeight = openHeight; warn(ids)(env); };
  // 欄を置き換え、報の区分を values だけにする（取消を含む列）
  const set = (patch: Partial<Env>, values: Record<string, ShellCard["report"]> = {}) => (env: Env) => { Object.assign(env, patch); env.report = reports(values); };
  const leftCard = (id: string, place: number, h: number) => card(id, "left", { place, take: place, forms: [form(h, [])] });
  const eews = (env: Env, ids: string) => [...ids].map((id, slot) => eewCard(id, slot, env.report(id)));
  // F3: 今日の地震のカードを入れない。F6: 津波 258.5px と X（ヘルツの 7 巡目の hz7-p12-probe の組）。F13: 6 件、津波と X
  const homeOnly = (env: Env) => [...eews(env, "ABCDE"), leftCard("home", 0, env.homeHeight), tsunami, warnCard];
  const withX = (env: Env) => [...eews(env, "ABCDE"), leftCard("home", 0, env.homeHeight), ...(env.tsunami ? [leftCard("tsunami", 1, 258.5)] : []), leftCard("X", 2, env.size.X ?? 200)];
  const sixX = (env: Env) => [...eews(env, "ABCDEF"), leftCard("home", 0, env.homeHeight), leftCard("tsunami", 1, env.size.tsunami ?? 370), leftCard("X", 2, 200)];
  const scenes: readonly { name: string; six?: boolean; quake?: number; other?: boolean; list?: (env: Env) => readonly ShellCard[]; steps: readonly Step[];
    mid?: Readonly<Record<number, Record<string, unknown>>>; end: Record<string, unknown> }[] = [
    { name: "S1・S2・S8 右の列を上げ、B の警報で戻る", steps: [[1260, 300], warn("B")], end: { rightRaised: false, layer: { A: "top", B: "top", C: "top" } } },
    { name: "S14 津波を上げ、D の警報で戻る", steps: [[600, 500], warn("D")], end: { raised: [], layer: { D: "top", E: "top" } } },
    { name: "S27 津波と設定した地域を上げ、E の警報で津波だけ下りる", steps: [[600, 500], [600, 100], warn("E")], end: { raised: ["home"], layer: { D: "middle", E: "top" } } },
    { name: "S19 警報の時に下げた D は戻らない", steps: [warn("D"), [600, 500], warn(""), [1260, 300], warn("D")], end: { raised: ["tsunami"], layer: { D: "middle" } } },
    { name: "S5 開いて E の警報で閉じる", six: true, steps: [[600, 500], [1260, 300], [600, 800], warn("E")], end: { open: false, layer: { D: "top", E: "top", F: "top" } } },
    { name: "S28 開いて E の警報、続けて予報", six: true, steps: [[600, 800], warn("E"), warn("")], end: { open: false, layer: { D: "top", E: "top", F: "top" } } },
    { name: "S31 重なりが一時的に解ける", steps: [[600, 500], grow(323), grow(258.5, "D")], end: { raised: [], layer: { D: "top" } } },
    { name: "ヘルツ 1・場面 B: 覆いが解けて警報の D を設定した地域で下げ直すと、次の公開でも下りない", steps: [[600, 500], grow(323, "D"), [600, 100], grow(323, "D")], end: { raised: ["tsunami", "home"], layer: { D: "middle" } } },
    { name: "場面 A: 6 件・今日の地震 200px で覆いが解けて警報の D を開いたカードで下げ直すと、次の公開でも閉じない", six: true, quake: 200, steps: [[600, 500], grow(323, "D"), [600, 800], grow(323, "D")], end: { open: true, layer: { D: "middle" } } },
    { name: "ヘルツ 2: 開いたカードが 300px に縮んで E の覆いが解け、817px に戻って E が警報", steps: [[600, 800], openTo(300), openTo(817, "E")], end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "S39 ヘルツ 6 巡目: 津波で D・E を下げ、300px の今日の地震を開いて D だけ覆い、817px と E の警報が同時", steps: [[600, 500], openTo(300), [600, 800], openTo(817, "E")], end: { open: false, layer: { E: "top" } } },
    { name: "S37 津波と X を上げ、津波が消えて D が見え、D が警報、X が D を覆うと X が下りる", other: true,
      steps: [[600, 800], [600, 500], (env) => { env.tsunami = false; env.homeHeight = 400; }, warn("D"), grow(258.5, "D")], end: { raised: [], layer: { D: "top" } } },
    { name: "P4-RAG-T02 設定した地域と津波を上げ、設定した地域をもう 1 回押して D を戻した後、D が警報になり、津波が D に重なると津波が下りる", steps: [grow(323), [600, 100], [600, 500], [600, 100], warn("D"), grow(258.5, "D")],
      mid: { 2: { raised: ["home", "tsunami"], layer: { D: "middle", E: "middle" } }, 3: { raised: ["tsunami"], layer: { D: "top", E: "middle", home: "middle" } }, 4: { raised: ["tsunami"] } }, end: { raised: [], layer: { D: "top", tsunami: "middle" } } },
    // P4-EFR-T01〜T04（表 §2.2 の F 列）。mid は step の番号の後の状態
    { name: "P4-EFR-T01 F2: 300px で開いて D だけを覆い、817px への伸びと E の警報が同じ公開で、開いたカードが閉じる", steps: [openTo(300), [600, 800], openTo(817, "E")],
      end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T02 F6: X と津波を上げ、津波が E の警報で下り、X が伸びて D・E を新しく覆い、D の警報で X が下りる", list: withX,
      steps: [set({ homeHeight: 323 }), [600, 800], [600, 500], set({ homeHeight: 400 }, { E: "warning" }), set({ tsunami: false, homeHeight: 258.5, size: { X: 288.5 } }, { E: "warning" }),
        set({}, { D: "warning", E: "warning" })],
      mid: { 3: { raised: ["X"], base: [] }, 4: { raised: ["X"], base: [{ id: "D", report: "forecast" }, { id: "E", report: "warning" }], layer: { D: "middle", E: "middle" } } }, end: { raised: [], layer: { D: "top" } } },
    { name: "P4-EFR-T03 F1: 300px で開いて D だけを覆い、817px に伸びて E を覆い、E の警報で閉じる", steps: [openTo(300), [600, 800], openTo(817), warn("E")],
      mid: { 2: { open: true, layer: { E: "middle" } } }, end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T03 F3: 設定した地域を上げて D を下げ、伸びて E も覆い、E の警報で下りる", list: homeOnly, steps: [[600, 100], grow(400), warn("E")],
      mid: { 1: { raised: ["home"], layer: { E: "middle" } } }, end: { raised: [], layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T03 F4: 警報の E が開いたカードの伸びで覆われ、予報 → 警報でも閉じない",
      steps: [set({ openHeight: 300 }, { E: "warning" }), [600, 800], set({ openHeight: 817 }, { E: "warning" }), set({}), set({}, { E: "warning" })], end: { open: true, layer: { E: "middle" } } },
    { name: "P4-EFR-T04 (i) F5: 警報の E に、伸びと予報が同じ公開、後で警報でも閉じない", steps: [set({ openHeight: 300 }, { E: "warning" }), [600, 800], set({ openHeight: 817 }), set({}, { E: "warning" })],
      end: { open: true, layer: { E: "middle" } } },
    { name: "P4-EFR-T04 (iii) F7: 予報で覆われた E が、覆いが解けた間に警報になり、また覆われると閉じる", steps: [openTo(300), [600, 800], openTo(817), openTo(300), openTo(300, "E"), openTo(817, "E")],
      mid: { 4: { open: true, layer: { E: "top" } } }, end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T04 (iv) F12: 取消の E に、伸びと警報が同じ公開で閉じる", steps: [set({ openHeight: 300 }, { E: "cancel" }), [600, 800], set({ openHeight: 817 }, { E: "warning" })],
      end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T04 (v) F11: 取消の間に覆われた E が、後の警報で閉じる",
      steps: [set({ openHeight: 300 }, { E: "cancel" }), [600, 800], set({ openHeight: 817 }, { E: "cancel" }), set({}, { E: "warning" })],
      mid: { 2: { open: true, layer: { E: "middle" } } }, end: { open: false, layer: { D: "top", E: "top" } } },
    { name: "P4-EFR-T04 (v') 押して下げた取消の E は、警報になっても戻らない", steps: [set({}, { E: "cancel" }), [600, 500], set({}, { E: "warning" })],
      end: { raised: ["tsunami"], base: expect.arrayContaining([{ id: "E", report: "cancel" }]), layer: { E: "middle" } } },
    { name: "P4-EFR-T04 (vi) F13: 上げたカード 2 枚で、伸びた設定した地域が E も覆い、同じ公開の D の警報で下りると、E は基準を持たない", list: sixX,
      steps: [[600, 100], [600, 800], set({ homeHeight: 400, size: { tsunami: 228.5 } }, { D: "warning" })],
      end: { raised: ["X"], base: [{ id: "F", report: "forecast" }], layer: { D: "top", E: "top", F: "middle" } } },
  ];
  for (const scene of scenes) it(`性質: ${scene.name}`, () => {
    const ends = [true, false].map((every) => {
      const env: Env = { report: reports({}), homeHeight: 258.5, openHeight: 817, tsunami: true, size: {} };
      const opened = () => card("quake", "left", { place: 2, take: 2, mayHide: true, forms: [form(scene.quake ?? 288.5, [])], opened: { rect: rect(40, 40, 540, env.openHeight), rows: [row(50, "open")] } });
      const screen = run(() => scene.list?.(env) ?? [...(scene.six ? "ABCDEF" : "ABCDE").split("").map((id, slot) => eewCard(id, slot, env.report(id))),
        card("home", "left", { place: 0, take: 0, forms: [form(env.homeHeight, [])] }), ...(env.tsunami ? [tsunami] : []),
        scene.other ? card("other", "left", { place: 2, take: 2, forms: [form(288.5, [])] }) : opened(), warnCard]);
      const look = (frame: ReturnType<typeof screenFrame>) => {
        const { raised, open, rightRaised, base } = screen.shell();
        return { raised, open, rightRaised, base, layer: Object.fromEntries(frame.cards.map((item) => [item.id, item.layer])) };
      };
      screen.sync();
      scene.steps.forEach((step, k) => {
        if (typeof step === "function") { step(env); screen.publish(); if (every) screen.draw(); } else { screen.draw(); screen.press(step[0], step[1]); }
        // 途中の確かめは描く側だけで、その回に描いた frame で読む（描かない側で frame を組むと、受信の間に割りの計算を挟む）
        const mid = scene.mid?.[k];
        if (mid != null && every) expect(look(screen.frame()), `step ${k}`).toMatchObject(mid);
      });
      screen.draw();
      return look(screen.frame());
    });
    // 描く 1 回の有無で同じかは上げた状態・開いた状態・層で見る（P4-EEW2-AC07 (7)）。base は scene.end だけが見る
    expect({ ...ends[0], base: null }).toEqual({ ...ends[1], base: null });
    expect(ends[0]).toMatchObject(scene.end);
  });

  it("性質: P4-EFR-T04 (ii) F1 の 10:01 の公開をもう 1 回受けると ShellState が同じ object", () => {
    for (const every of [true, false]) {
      let openHeight = 300;
      const opened = () => card("quake", "left", { place: 2, take: 2, mayHide: true, forms: [form(288.5, [])], opened: { rect: rect(40, 40, 540, openHeight), rows: [row(50, "open")] } });
      const screen = run(() => [...abcde(reports({})), home, tsunami, opened(), warnCard]);
      screen.sync();
      screen.press(600, 800);
      openHeight = 817;
      const first = screen.publish();
      if (every) screen.draw();
      expect(first.base).toContainEqual({ id: "E", report: "forecast" });
      expect(screen.publish()).toBe(first);
    }
  });

  // ページ L の問い 3 案イ（DS-LAYER-53）: 開いたカードは警報の D に重なってもよい（作者 2026-12-16 08:1x「案イを保つ」、S32）
  it("S32: 6 件で D が警報の間に暗い今日の地震を押すと開き、D は下がって x 136、次の描く 1 回でも開いたまま", () => {
    const screen = run(() => [...["A", "B", "C", "D", "E", "F"].map((id, slot) => eewCard(id, slot, reports({ D: "warning" })(id))), home, tsunami, quake, warnCard]);
    screen.sync();
    expect(screen.press(600, 800)).toMatchObject({ open: true });
    expect(screen.sync()).toMatchObject({ open: true });
    expect(screen.at("D")).toMatchObject({ layer: "middle", shifted: true, rect: rect(136, 40, 540, 322) });
  });

  it("短い開いたカード: 覆われる D だけが下がって基準を持ち、E の警報では閉じず、D の警報で閉じる", () => {
    const short = card("quake", "left", { place: 2, take: 2, mayHide: true, forms: [form(288.5, [])], opened: { rect: rect(40, 40, 540, 300), rows: [row(50, "open")] } });
    let report = reports({});
    const screen = run(() => [...abcde(report), home, tsunami, short, warnCard]);
    screen.sync();
    expect(screen.press(600, 800)).toMatchObject({ open: true, base: [{ id: "D", report: "forecast" }] });
    expect([screen.at("D")?.layer, screen.at("E")?.layer]).toEqual(["middle", "top"]);
    report = reports({ E: "warning" });
    expect(screen.sync()).toMatchObject({ open: true });
    report = reports({ D: "warning", E: "warning" });
    expect(screen.sync()).toMatchObject({ open: false, base: [] });
    expect(screen.at("D")).toMatchObject({ layer: "top" });
  });

  it("S4: 右 A・B、左 D で設定した地域を上げて D が下がり、A の取消の後に B が消えて D が右の段 1 へ移ると上げた状態と基準が空、D の警報では何も戻さない", () => {
    let list = [eewCard("A", 0), eewCard("B", 1), eewCard("D", 3), home, tsunami, quake];
    const screen = run(() => list);
    screen.sync();
    expect(screen.press(600, 100)).toMatchObject({ raised: ["home"], base: [{ id: "D", report: "forecast" }] });
    list = [eewCard("A", 0, "cancel", SHORT_CANCEL), eewCard("B", 1), eewCard("D", 3), home, tsunami, quake];
    expect(screen.sync()).toMatchObject({ raised: ["home"], base: [{ id: "D", report: "forecast" }] });
    list = [eewCard("A", 0, "cancel", SHORT_CANCEL), eewCard("D", 1), home, tsunami, quake];
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
    expect(screen.at("D")).toMatchObject({ layer: "top", rect: rect(1340, 548, 540, 492) });
    list = [eewCard("A", 0, "cancel", SHORT_CANCEL), eewCard("D", 1, "warning"), home, tsunami, quake];
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
  });

  it("S28 描く前に別々の公開が続けて届く: 開いて D・E・F が下がり、E の警報の公開を受けた時に閉じ、E の予報の公開の後の描く 1 回でも閉じたまま戻る", () => {
    let report = reports({});
    const screen = run(() => [...["A", "B", "C", "D", "E", "F"].map((id, slot) => eewCard(id, slot, report(id))), home, tsunami, quake]);
    screen.sync();
    expect(screen.press(600, 800)).toMatchObject({ open: true });
    report = reports({ E: "warning" });
    expect(screen.publish()).toMatchObject({ open: false });
    report = reports({});
    screen.publish();
    expect(screen.sync()).toMatchObject({ open: false, base: [] });
    for (const id of ["D", "E", "F"]) expect(screen.at(id)).toMatchObject({ layer: "top" });
  });

  it("消えたカード: 09:00 津波を上げて D・E が下がり、09:01 津波が消えると raised と基準が空、09:02 同じ id の津波が出直しても D・E は最上層", () => {
    let withTsunami = true;
    const screen = run(() => [...abcde(reports({})), home, ...(withTsunami ? [tsunami] : []), quake, warnCard]);
    screen.sync();
    screen.press(600, 500);
    expect(screen.shell()).toMatchObject({ raised: ["tsunami"], base: [{ id: "D", report: "forecast" }, { id: "E", report: "forecast" }] });
    withTsunami = false;
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
    withTsunami = true;
    expect(screen.sync()).toMatchObject({ raised: [], base: [] });
    expect([screen.at("D")?.layer, screen.at("E")?.layer]).toEqual(["top", "top"]);
  });

  // 3 巡目の根 4 の再発防止（shellSync が frame を組み、受信 1 回で frame を 3 つ組んでいた）
  it("上げた状態の受信 1 回は collect 3 回（snapshot を採った時の sync、覆いを読む frame 1 つ、描く frame 1 つ）で、shellSync は frame を組まない", () => {
    let calls = 0;
    const screen = run(() => { calls++; return five(reports({})); });
    screen.sync();
    screen.press(600, 500);
    expect(screen.shell().raised).toEqual(["tsunami"]);
    calls = 0;
    const before = screen.shell();
    expect(screen.publish()).toBe(before);
    expect(calls).toBe(2);
    screen.draw();
    expect(calls).toBe(3);
  });

  it("DS-LAYER-41: 右の列はそのページのカードが全部上がり、短い取消のカードに重ならないカードも最上層", () => {
    const lower = card("R2", "right", { place: 1, take: 1, forms: [form(200, [])] });
    const screen = run(() => [eewCard("A", 0, "cancel", 310), warnCard, lower]);
    screen.sync();
    expect(screen.at("R2")).toMatchObject({ layer: "middle", dimmed: false });
    screen.press(1260, 300);
    expect([screen.at("W")?.layer, screen.at("R2")?.layer, screen.at("A")?.layer]).toEqual(["top", "top", "middle"]);
  });

  // 右の列へ下ろした取消のカード（slot は無く、報の区分が在る）。text は 1 ページ目だけの行の字
  const lowered = (id: string, text = "取消の文"): ShellCard => card(id, "right", { place: -3, report: "cancel", forms: [{ ...form(100, []), firstPage: [row(50, text)] }] });

  // P4-CCD-T03 契約境界（P4-CCD-AC04）
  it("P4-CCD-T03: 下ろした取消のカードは組と枚数に残り、右の列を暗くせず、右の列の上げた状態を終える", () => {
    let list: ShellCard[] = [eewCard("A", 0), home, tsunami, quake, warnCard];
    let screen = run(() => list);
    screen.sync();
    expect(screen.press(300, 700)).toMatchObject({ open: true });
    list = [lowered("A"), home, tsunami, quake, warnCard];
    const kept = screen.sync();
    expect(kept).toMatchObject({ open: true, eew: ["A"] });
    // 同じ値をもう 1 回当てても、状態の object は替わらない
    expect(screen.sync()).toBe(kept);
    list = [home, tsunami, quake, warnCard];
    expect(screen.sync()).toMatchObject({ open: false });

    for (const next of ["forecast", "warning"] as const) {
      list = [eewCard("A", 0, "warning"), warnCard];
      screen = run(() => list);
      screen.sync();
      expect(screen.press(1260, 300)).toMatchObject({ rightRaised: true });
      list = [lowered("A"), warnCard];
      const down = screen.sync();
      expect([screen.at("A"), screen.at("W")]).toMatchObject([{ rect: rect(1340, 40, 540, 150), dimmed: false }, { rect: rect(1340, 207, 540, 543), dimmed: false, shifted: false }]);
      expect(screen.press(1600, 60)).toBe(down);
      list = [eewCard("A", 0, next), warnCard];
      screen.sync();
      expect(screen.at("A"), next).toMatchObject({ layer: "top", dimmed: false });
    }

    use(cards([lowered("A"), eewCard("D", 3, "cancel", SHORT_CANCEL), eewCard("E", 4, "cancel", SHORT_CANCEL)]));
    const frame = screenFrame(input(live));
    expect([frame.eew, find(frame, "D")?.rect, find(frame, "E")?.rect]).toEqual([["A", "D", "E"], rect(40, 40, 540, SHORT_CANCEL), rect(40, 379, 540, SHORT_CANCEL)]);
  });

  // P4-CCD-T02 契約境界（P4-CCD-AC03 (6)）
  it("P4-CCD-T02: 1 ページ目だけの行の字が替わると、前の割りを使い回さない", () => {
    const shownOf = (text: string) => { use(cards([lowered("A", text)])); return find(screenFrame(input(live)), "A")?.rows.map(textOf); };
    expect([shownOf("前の文"), shownOf("後の文")]).toEqual([["head", "前の文"], ["head", "後の文"]]);
  });

  // P4-EHR-T03 受入条件（P4-EHR-AC05）。1 枚は「地震・設定した地域の段（無しは -）・w 警報か c 取消」の字で、| の後は左の列。並びが段の順
  const homed = (text: string): ShellCard[] => text.split(" | ").flatMap((column, left) => column.split(" ").map((word, row) =>
    ({ ...eewCard(word[0], left * 3 + row, word[2] === "w" ? "warning" : "forecast", word[2] === "c" ? SHORT_CANCEL : null), ...(word[1] === "-" ? {} : { homeLevel: Number(word[1]) }) })));
  const PRESS = "press";
  it.each<readonly [name: string, first: string, steps: readonly (typeof PRESS | readonly [cards: string, lowered: boolean])[]]>([
    ["4 → 3 → 4 は戻らず、5弱 で戻る", "A4 B-", [["A3 B-", true], ["A4 B-", true], ["A5 B-", false]]],
    ["無し → 3 で戻る", "A4 B-", [["A4 B3", false]]],
    ["4 → 無し → 4 は戻らず、5弱 で戻る", "A4 B-", [["A- B-", true], ["A4 B-", true], ["A5 B-", false]]],
    ["警報の時に下げたカードは、予報 → 警報では戻らず、段が上がれば戻る", "A4w B-", [["A4 B-", true], ["A4w B-", true], ["A5w B-", false]]],
    ["取消の続報では戻らず、その後に段が上がれば戻る", "A4 B4", [["A-c B4", true], ["A5 B4", false]]],
    ["押して下げた時に取消だったカードは戻らない", "A-c B4", [["A5 B4", true]]],
    ["もう 1 度下げたら、その時の報が新しい相手", "A4 B-", [["A5 B-", false], PRESS, ["A4 B-", true], ["A5 B-", true], ["A6 B-", false]]],
    ["手前に出ている間に上がった段も、押して下げた時の相手になる", "A4 B-", [["A5 B-", false], ["A6 B-", false], PRESS, ["A6 B-", true], ["A7 B-", false]]],
    ["左の列のカードの段が上がっても、右の列は戻らない", "A4 B4 C4 | D3", [["A4 B4 C4 | D5", true]]],
    ["切断の間に左の列の D が右の列へ移り、段が上がった", "B4 C4 | D3", [["B-c C-c D5", false]]],
    ["移った公開で段が同じ D は、後で上がれば戻る", "B4 C4 | D3", [["B-c C-c D3", true], ["B-c C-c D4", false]]],
    ["段の順が入れ替わっても、別の地震の段とは比べない", "A5 B3", [["B3 A5", true]]],
  ])("P4-EHR-T03: %s", (_name, first, steps) => {
    let text = first;
    const screen = run(() => [...homed(text), warnCard]);
    screen.sync();
    expect(screen.press(1260, 300)).toMatchObject({ rightRaised: true });
    for (const step of steps) {
      if (step === PRESS) { expect(screen.press(1260, 300)).toMatchObject({ rightRaised: true }); continue; }
      text = step[0];
      expect([text, screen.sync().rightRaised]).toEqual(step);
      expect(screen.at("B")?.layer).toBe(step[1] ? "middle" : "top");
      // 同じ公開をもう 1 回受けても変わらない
      const held = screen.shell();
      expect(screen.sync()).toBe(held);
    }
  });

  // P4-RYD-T03 受入条件（P4-RYD-AC03）: 左の列。押すのは津波のカード（D の下の端に一部だけ、E の上の大部分に重なる）か、地震 24時間（開いて D・E に重なる）
  it.each<readonly [name: string, y: number, covered: string, down: Partial<ShellState>, steps: readonly (readonly [cards: string, lowered: boolean])[]]>([
    ["一部だけ覆われた D", 500, "D", { raised: ["tsunami"] }, [["D3 E-", true], ["D2 E-", true], ["D3 E-", true], ["D5 E-", false]]],
    ["無し → 3 の E", 500, "E", { raised: ["tsunami"] }, [["D3 E3", false]]],
    ["津波だけに覆われた E も、D と一緒に戻る", 500, "E", { raised: ["tsunami"] }, [["D5 E-", false]]],
    ["取消の続報と、その後に段が上がった E", 500, "E", { raised: ["tsunami"] }, [["D3 E-c", true], ["D3 E4", false]]],
    ["開いたカードに覆われた D", 800, "D", { open: true }, [["D3 E-", true], ["D4 E-", false]]],
  ])("P4-RYD-T03: %s", (_name, y, covered, down, steps) => {
    let text = "D3 E-";
    const screen = run(() => [...homed(`A4 B4 C4 | ${text}`), home, tsunami, quake, warnCard]);
    screen.sync();
    expect(screen.press(600, y)).toMatchObject(down);
    for (const [next, lowered] of steps) {
      text = next;
      expect(screen.sync(), next).toMatchObject(lowered ? down : { open: false, raised: [] });
      expect([next, screen.at(covered)?.layer]).toEqual([next, lowered ? "middle" : "top"]);
      const held = screen.shell();
      expect(screen.sync()).toBe(held);
    }
  });

  // P4-RYD-T03 受入条件（P4-RYD-AC03 (2)）: 両方の列を下げてある時
  it.each([["A4 B4 C4 | D5 E-", { raised: [], rightRaised: true }], ["A6 B4 C4 | D3 E-", { raised: ["tsunami"], rightRaised: false }]])("P4-RYD-T03: 段が上がった列だけが戻る（%s）", (next, left) => {
    let text = "A4 B4 C4 | D3 E-";
    const screen = run(() => [...homed(text), home, tsunami, quake, warnCard]);
    screen.sync();
    screen.press(1260, 300);
    expect(screen.press(600, 500)).toMatchObject({ raised: ["tsunami"], rightRaised: true });
    text = next;
    expect(screen.sync()).toMatchObject(left);
  });

  // P4-RYD-T03 受入条件（P4-RYD-AC03 (2)）: 津波は D・E、設定した地域は D だけに重なる
  it("P4-RYD-T03: E の段が上がると、E に重なる津波だけが下がり、設定した地域は手前のまま", () => {
    let text = "A4 B4 C4 | D3 E3";
    const screen = run(() => [...homed(text), home, tsunami, quake, warnCard]);
    screen.sync();
    screen.press(600, 500);
    expect(screen.press(600, 100)).toMatchObject({ raised: ["tsunami", "home"] });
    text = "A4 B4 C4 | D3 E4";
    expect([screen.sync().raised, screen.at("D")?.layer, screen.at("E")?.layer]).toEqual([["home"], "middle", "top"]);
  });

  // P4-RYD-T03 受入条件（P4-RYD-AC03 (1)）: 訓練・試験の報は、通常の津波のカードを下げない
  it.each([["normal", []], ["training", ["tsunami"]], ["test", ["tsunami"]]])("P4-RYD-T03: 左の列で段が上がった %s の報", (operation, raised) => {
    let level = 3;
    const screen = run(() => [...homed("A4 B4 C4"), { ...eewCard(`eew:${operation}:D`, 3, "forecast"), homeLevel: level }, home, tsunami, quake, warnCard]);
    screen.sync();
    expect(screen.press(600, 500)).toMatchObject({ raised: ["tsunami"] });
    level = 5;
    expect(screen.sync()).toMatchObject({ raised });
  });

  it("P4-EHR-T03: 届いた値から、欄の札の段で比べる。5弱 → 5弱以上 は戻らず 5強 で戻り、「−」→ 4 で戻る。設定が無ければ段の欄を付けない", async () => {
    const { input: base } = await baseInput(), host = { failure: null, lostFrameAt: null, faults: [] };
    const screenOf = (code: string | null) => {
      let eew = emptyEew(), wire: DisplayWireState | null = null, shell = IDLE, serial = 0;
      const publish = (from: string, to: string, assumed = false) => {
        serial++;
        const xmls = ["1", ...(serial === 1 ? ["2"] : [])].map((id) => eewXml({ eventId: `2099010100000${id}`, at: `2099-01-01T09:00:0${serial}+09:00`, serial, areas: [["622", "3", "3"], ...(id === "1" ? [["770", from, to] as const] : [])] }));
        const displayChanges = xmls.flatMap((xml) => { const step = eewStep(eew, xml); eew = step.state; return step.displayChanges; });
        wire = projectDisplayWire({ projection: { ...base, displayChanges }, views: { ...base, eew: toEewView(eew) }, confirmation: base.confirmation, notices: [], removalLoss: quietLosses,
          host: { ...host, ...(code == null ? {} : { home: { pref: "46", city: "4621500", weather: null, eew: code, tsunami: [] } }) } }, wire).state;
        const shown = wire.snapshot!, { eew: domain } = shown.current;
        // 仮定震源要素の報は、届いたカードの assumed だけを替えて作る
        const next: DisplayWireSnapshot = { ...shown, current: { ...shown.current, eew: { ...domain, wire: { ...domain.wire, cards: domain.wire.cards.map((item) => ({ ...item, assumed })) } } } };
        use({ source: eewCards, max: 6, title: "緊急地震速報" }, cards([warnCard]));
        const state = { ...live, snapshot: next };
        shell = receiveShell(input(state, { shell }));
        return { state, shell };
      };
      const press = (state: ShellClientState) => { shell = reduceShell(shell, { kind: "press", frame: screenFrame(input(state, { shell })), x: 1260, y: 300 }); return shell; };
      return { publish, press };
    };
    const over = screenOf("770");
    expect(over.press(over.publish("5-", "5-").state)).toMatchObject({ rightRaised: true, homeLevels: [5, null] });
    expect(over.publish("5-", "over").shell.rightRaised).toBe(true);
    expect(over.publish("5+", "5+").shell.rightRaised).toBe(false);
    const dash = screenOf("770");
    expect(dash.press(dash.publish("4", "4", true).state)).not.toHaveProperty("homeLevels");
    expect(dash.publish("4", "4", true).shell.rightRaised).toBe(true);
    expect(dash.publish("4", "4").shell.rightRaised).toBe(false);
    const unset = screenOf(null), first = unset.publish("3", "3");
    expect(eewCards(first.state.snapshot!, NOW).some((make) => "homeLevel" in make())).toBe(false);
    unset.press(first.state);
    const last = unset.publish("6+", "6+").shell;
    expect([last.rightRaised, "homeLevels" in last, last.base.some((item) => "homeLevel" in item)]).toEqual([true, false, false]);
  });
});

// P4-CVN-T01 受入条件（P4-CVN-AC01・AC02・AC04 (3)）・P4-RNB-T01 受入条件（P4-RNB-AC01・AC02・AC04）: 覆われて暗いカードの、縦書きの名前の箱の有無・字・場所
describe("P4-CVN-T01 P4-RNB-T01 the name boxes of the dark cards", () => {
  it("覆われて暗く、名前を渡した列のカードにだけ、決まった場所の箱が出る", () => {
    const named = (id: string, place: number, height: number, coveredName?: string): ShellCard => card(id, "left", { place, take: place, forms: [form(height, [])], coveredName });
    const eews = (...slots: readonly number[]) => slots.map((slot) => ({ ...eewCard(`e${slot}`, slot), coveredName: "緊急地震速報" })), cancelled = (slot: number) => eewCard(`e${slot}`, slot, "cancel", SHORT_CANCEL);
    const quake = named("quake", 2, 300, "地震 24時間"), home = (height: number) => named("home", 0, height, "設定した地域"), tsunami = (height: number) => named("tsunami", 1, height, "津波注意報");
    const FIVE = [0, 1, 2, 3, 4], three = [home(202.5), tsunami(169), quake], moved = [home(258.5), tsunami(169), quake];
    const right = card("W", "right", { forms: [form(543, [])], coveredName: "警報" }), Q = (y: number) => ["quake", "地震 24時間", 596, y, 64, 180.8];
    const T = (y: number) => ["tsunami", "津波注意報", 596, y, 64, 172], H = (y: number) => ["home", "設定した地域", 596, y, 64, 200.8];
    const warn = (id: string, place: number, height: number, coveredName: string) => card(id, "right", { place, take: place, forms: [form(height, [])], coveredName });
    const S = warn("S", 0, 135.5, "特別警報"), W = (y: number, x = 1260) => ["W", "警報", x, y, 64, 85.6], boxOf = (id: string, name: string, y: number, x = 1260) => [id, name, x, y, 64, 143.2];
    const scaled: ShellClientState = { ...live, snapshot: { ...snapshot, host: { failure: null, lostFrameAt: null, faults: [], scale: 80 } } as unknown as DisplayWireSnapshot };
    const table: readonly (readonly [name: string, list: readonly ShellCard[], want: readonly unknown[], raised?: readonly string[], failed?: string, extra?: Readonly<{ state?: ShellClientState; rightRaised?: boolean }>])[] = [
      ["(a) 緊急地震速報 3 件", [...eews(0, 1, 2), quake], []],
      ["(a) 4 件", [...eews(0, 1, 2, 3), quake], [Q(56)]],
      ["(a) 右 2 件・左 1 件", [...eews(0, 1, 3), quake], [Q(56)]],
      ["(a) 左に取消の 1 件だけ", [cancelled(3), quake], [Q(56)]],
      ["(a) 中の段だけ", [...eews(0, 1, 2, 4), named("quake", 2, 600, "地震 24時間")], [Q(395)]],
      ["(a) 押して上げた時", [...eews(0, 1, 2, 3), quake], [], ["quake"]],
      ["(b) 名前を渡さないカードと、名前を渡す右の列のカード・緊急地震速報のカード", [...eews(0, 1, 2, 3), named("quake", 2, 300), right], [W(56)]],
      ["(b) 下がって暗い緊急地震速報のカード", [...eews(0, 1, 2, 3), quake, right], [W(56)], ["quake"]],
      ["右の列の、同じ字が続く 2 枚と別の字", [...eews(0), S, warn("S2", 1, 196, "特別警報"), warn("D", 2, 200, "危険警報")], [boxOf("S", "特別警報", 56), boxOf("D", "危険警報", 421.5)]],
      ["右の列の、前の箱から 16 空ける 2 枚", [...eews(0), S, warn("W", 1, 200, "警報")], [boxOf("S", "特別警報", 56), W(215.2)]],
      ["右の列の、間に別の字が在る同じ字", [...eews(0), S, warn("W", 1, 135.5, "警報"), warn("S2", 2, 196, "特別警報")], [boxOf("S", "特別警報", 56), W(215.2), boxOf("S2", "特別警報", 361)]],
      ["右の中の段だけで、上の同じ字のカードは明るい", [...eews(1, 3, 4), S, warn("S2", 1, 196, "特別警報")], [boxOf("S2", "特別警報", 395)]],
      ["右の列を上げた時", [...eews(0), S], [], [], undefined, { rightRaised: true }],
      ["右の列の 80%", [...eews(0), S], [boxOf("S", "特別警報", 56, 1740)], [], undefined, { state: scaled }],
      ["左右の列が一緒に暗い", [...eews(0, 1, 2, 3), quake, right], [Q(56), W(56)]],
      ["左右の列の、同じ字", [...eews(0, 1, 2, 3), named("quake", 2, 300, "訓練"), warn("W", 0, 543, "訓練")], [["quake", "訓練", 596, 56, 64, 85.6], ["W", "訓練", 1260, 56, 64, 85.6]]],
      ["(c) 5 件に 3 枚", [...eews(...FIVE), ...three], [H(56), T(275.5), Q(463.5)]],
      ["(c) 津波のカードを上げて左の 2 件が下がる", [...eews(...FIVE), ...three], [H(56), Q(461.5)], ["tsunami"]],
      ["(c) 6 件で 643・136・90", [...eews(...FIVE, 5), home(643), tsunami(136), named("quake", 2, 90, "地震 24時間")], [H(56), T(671.2), Q(859.2)]],
      ["(c) D が在る間", [...eews(0, 1, 2, 3), home(258.5), tsunami(169)], [H(56), T(331.5)]],
      ["(c) D が取消で低くなる", [...eews(0, 1, 2), cancelled(3), home(258.5), tsunami(169)], [H(56)]],
      ["(c) 5 件で 258.5・169・地震", [...eews(...FIVE), ...moved], [H(56), T(331.5), Q(519.5)]],
      ["(c) 5 件で D が取消で低くなる", [...eews(0, 1, 2, 4), cancelled(3), ...moved], [H(56), T(395), Q(583)]],
      ["(c) 2 件の形で左の下の段だけ", [...eews(0, 4), named("quake", 2, 900, "地震 24時間")], [Q(564)]],
      ["(d) 名前が空の字", [...eews(0, 1, 2, 3), named("quake", 2, 300, "")], [], [], ".coveredName"],
    ];
    const boxesOf = (frame: ReturnType<typeof screenFrame>) => frame.cards.flatMap(({ id, nameBox }) => (nameBox == null ? [] : [[id, nameBox.texts.map((text) => text.text).join(""), ...[nameBox.rect.x, nameBox.rect.y, nameBox.rect.w, nameBox.rect.h].map((value) => Math.round(value * 1000) / 1000)]]));
    for (const [name, list, want, raised = [], failed, { state = live, rightRaised = false } = {}] of table) {
      use(cards(list));
      const frame = screenFrame(input(state, { shell: { ...IDLE, raised, rightRaised } }));
      expect([name, boxesOf(frame), frame.diagnostics.map((item) => (item.reason === "cardInvalid" ? item.field : item.reason))]).toEqual([name, want, failed == null ? [] : [failed]]);
    }
    // 同じページの番号のまま、届いた値で特別警報のカードが加わって無くなる（P4-RNB-AC04 (3)(4)）
    const only = warn("W", 1, 200, "警報");
    expect([[only], [S, only], [only]].map((list) => { use(cards([...eews(0), ...list])); return boxesOf(screenFrame(input(live))); })).toEqual([[W(56)], [boxOf("S", "特別警報", 56), W(215.2)], [W(56)]]);
  });
});

// P4-MRT-T01 契約境界（P4-MRT-AC04）: 地図の file を読めない事を知らせる、上の中央の一番下の行
describe("P4-MRT-T01 the lines for unreadable map files", () => {
  it("読めない file に合わせた行が一番下に足され、ほかの行と frame の値は、まだの時と同じ", () => {
    const AT = Date.parse("2099-01-01T03:12:05+09:00"), SILENT = "画面の更新が止まっています";
    const wire = (values: object): Partial<ShellClientState> => ({ snapshot: { ...snapshot, ...values } as DisplayWireSnapshot });
    const notice = { kind: "eewWarning", operation: "normal", text: "緊急地震速報が警報に変わりました", source: { reportTime: AT } };
    const table: readonly (readonly [name: string, state: Partial<ShellClientState>, others: readonly string[], extra?: Partial<ShellFrameInput>, broken?: boolean])[] = [
      ["平常", {}, []],
      ["1 通も届いていない", { snapshot: null }, []],
      ["版が合わない", { unsupported: true }, ["受け取った情報を表示できません"]],
      ["無受信", {}, [SILENT], { silent: true }],
      ["切断中", wire({ host: { failure: "network", lostFrameAt: AT, faults: [] }, connection: { state: "reconnecting" } }), ["切断中・再接続を試行中／最終受信 03:12"]],
      ["終了の後", wire({ connection: { state: "stopped" } }), []],
      ["作れなかったカード・灰色の行・赤い 1 行 2 つ", wire({ recovery: { eewUnverified: { fromWallMs: AT, toWallMs: AT } }, notices: [notice, notice] }),
        ["表示できない情報があります（試験）", "緊急地震速報 03:12–03:12 は未確認", "status-alert", "status-alert"], {}, true],
    ];
    const areas = { type: "FeatureCollection", features: [] }, anchors = { schemaVersion: 1, layer: "forecastLocalE", anchors: [] };
    const read: ShellMapShapes = { areas, anchors, pref: areas };
    const COLOR = "予測震度の色を表示できません", LAND = "地図の陸を表示できません", LABEL = "予測震度の数字を表示できません";
    const unread: readonly (readonly [Partial<ShellMapShapes>, ...string[]])[] = [
      [{}], [{ areas: null }, COLOR], [{ pref: null }, LAND], [{ anchors: null }, LABEL],
      [{ areas: null, pref: null }, COLOR, LAND], [{ areas: null, anchors: null }, COLOR, LABEL], [{ pref: null, anchors: null }, LAND, LABEL],
      [{ areas: null, pref: null, anchors: null }, "地図を表示できません"],
    ];
    for (const [name, state, others, extra, broken] of table) {
      use(...(broken === true ? [from(() => { throw new Error("fault"); }, 1)] : []));
      const draw = (map: ShellFrameInput["map"]) => screenFrame(input({ ...live, ...state }, { nowMs: AT + 1_000, ...extra, map }));
      const waiting = draw(null);
      expect([name, waiting.status.map((row) => textOf(row) ?? row.token)]).toEqual([name, others]);
      for (const [missing, ...lines] of unread) // 値に緊急地震速報は無いので、替わるのは行だけ
        expect([name, lines, draw({ ...read, ...missing })]).toEqual([name, lines, { ...waiting, status: [...waiting.status, ...lines.map((text) => ({ id: null, height: 48, token: "status-strong", texts: [{ kind: "text", text, token: null }], continuation: [] }))] }]);
    }
  });
});

// P4-SC3-T04 契約境界（P4-SC3-AC01・AC05・AC08）: 製品の地震のカード。先頭は訓練の行、2 件目は日付の区切りを持つ通常の行
describe("P4-SC3-T04 行の id のページ・「新着あり」・明るい行", () => {
  const nowMs = Date.parse("2024-01-02T00:10:00+09:00");
  const quakes = Array.from({ length: 55 }, (_, i) => { const origin = i === 0 ? "2024-01-02T00:05:00+09:00" : new Date(Date.UTC(2024, 0, 1, 23, 50 - i)).toISOString().replace("Z", "+09:00");
    return { eventId: `q${i}`, operation: i === 0 ? "training" : "normal", origin, reportTime: origin, hypo: { text: "石川県能登地方", cut: false }, mag: null, depth: null, depthBound: null, maxInt: 4, cancelled: false, overseas: false, maxLg: null, tsunami: null,
      strongest: [], omittedStrongest: 0, tsunamiCodes: [], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: "x", rev: null } }; });
  const wire = { ...snapshot, current: { ...snapshot.current, tsunami: {}, earthquake: { wire: { rows: quakes, daily: [{ operation: "normal", count: 54 }] } } } } as unknown as DisplayWireSnapshot;
  const eew = Array.from({ length: 4 }, (_, i) => card(`e${i}`, "right", { slot: i, forms: [form(100, [])] }));
  const show = (extra: Partial<ShellFrameInput> = {}) => screenFrame(input({ ...live, snapshot: wire }, { nowMs, ...extra }));
  const headOf = (frame: ReturnType<typeof screenFrame>) => find(frame, "quake")?.rows[0].texts.map((part) => (part.kind === "text" ? part.text : null));

  it("判定が返す id の行のあるページが返り、6 ページ目からの行は返らない。字と印だけが替わる", () => {
    use({ source: quakeCards, max: 1, title: "地震" });
    const plain = show(), pages = Array.from({ length: 5 }, (_, page) => find(show({ page: { left: page, right: 0 } }), "quake")?.rows.flatMap((line) => line.id ?? []) ?? []);
    expect(plain.pageCount.left).toBe(5);
    // 手で計算した境。1 ページ目は 90（見出し）＋151（訓練の小見出しの付く q0）＋157（日付の区切りの付く q1）＋107.5×4 で q5 まで、続きは 90＋49.5（日付）＋107.5×7 で 7 行ずつ、5 ページ目の q33 まで（上限 903）
    const border = Object.fromEntries(Array.from({ length: 34 }, (_, i) => [`quake:${i === 0 ? "training" : "normal"}:q${i}`, i < 6 ? 0 : 1 + Math.floor((i - 6) / 7)]));
    expect([plain.rowPages, Object.fromEntries(pages.flatMap((ids, page) => ids.map((id) => [id, page])))]).toEqual([border, border]);
    expect(["q5", "q6", "q33", "q34"].map((id) => plain.rowPages[`quake:normal:${id}`])).toEqual([0, 1, 4, undefined]);
    const fresh = arrivals(null, wire, true, Date.parse("2024-01-01T22:00:00+09:00")).fresh;
    expect([fresh.length, fresh.every((id) => id === "quake:normal:q54" || Number(id.slice(14)) > 0), fresh.slice(0, 3).map((id) => plain.rowPages[id])]).toEqual([54, true, [0, 0, 0]]);

    const [, first] = pages[0], marked = show({ arrived: true, lit: [first] }), stopped = { left: true, right: false };
    expect([headOf(plain), headOf(marked), headOf(show({ stopped })), headOf(show({ stopped, arrived: true }))]).toEqual([["地震 24時間", "54 件"], ["地震 24時間", "新着あり"], ["地震 24時間", "停止中"], ["地震 24時間", "新着あり"]]);
    // 違いは、見出しの最後の字と、明るい行の印だけ。区切りと小見出しの字の token は替わらない
    expect(marked).toEqual({ ...plain, cards: plain.cards.map((item) => ({ ...item, rows: item.rows.map((line, i) => i === 0 ? { ...line, texts: [line.texts[0], { kind: "text", text: "新着あり", token: "quake-arrived" }] }
      : line.id === first ? { ...line, token: "quake-row-lit" } : line) })) });
    const at = plain.cards[0].rows.find((line) => line.id === first)?.texts[0];
    expect(at).toEqual({ kind: "text", text: "1月1日", token: "quake-day" });
    // 緊急地震速報 4 件で暗いカード
    use({ source: quakeCards, max: 1, title: "地震" }, cards(eew));
    const dark = show({ stopped, arrived: true });
    expect([find(dark, "quake")?.dimmed, headOf(dark)?.at(-1)]).toEqual([true, "停止中"]);
  });
});

// 契約の境界（P4-SN-AC02 (7)、P4-DR-AC01 (7)）: 画面へ届いた共通部の値の型が違う時
describe("P4-SN-AC02 (7) a broken shared value keeps the cards and says so", () => {
  it("取り直しの進み・停止した処理・お知らせ・津波の線の材料の型が違う時も、緊急地震速報と津波のカード・時計・ほかのまとまりの行は出たままで、表示できない事を 1 行で知らせる", async () => {
    const { CARD_SOURCES } = await vi.importActual<typeof import("../../src/display/screen/cards")>("../../src/display/screen/cards");
    use(...CARD_SOURCES);
    const eew = eewStep(emptyEew(), fixture("37_01_02_240613_VXSE43")), sea = receive(emptyTsunami(), decodeFixture("32-39_11_02_250206_VTSE41", "VTSE41"), clock(NOW));
    const { snapshot: base } = projected(await wire({ eew: eew.state, tsunami: sea.state }, [...eew.displayChanges, ...sea.displayChanges], null));
    const [normal, ...drills] = base.current.tsunami.items, progress = [{ unit: base.current.tsunami.unit, state: "running" }], faults = [{ place: "seismic", kind: "unresponsive" }], notices = [{ kind: "eewWarning", operation: "normal", text: "赤い 1 行", source: null }];
    const shown = (values: Readonly<{ progress?: unknown; faults?: unknown; notices?: unknown; state?: string; forecast?: unknown }>) => {
      const { wire: sea } = base.current.tsunami, sent = { progress, faults, notices, state: "connected", forecast: sea.composites[0].forecast, ...values };
      const frame = screenFrame(input({ ...live, snapshot: { ...base, connection: { state: sent.state }, channels: { sound: "failing" }, host: { faults: sent.faults }, notices: sent.notices, recovery: { progress: sent.progress, eewUnverified: { fromWallMs: NOW, toWallMs: NOW } },
        current: { ...base.current, tsunami: { ...base.current.tsunami, wire: { ...sea, composites: [{ ...sea.composites[0], forecast: sent.forecast }] }, items: [{ ...normal, confirmation: { state: "partial" } }, ...drills] } } } as unknown as DisplayWireSnapshot }, { tsunamiLines: true }));
      return { cards: frame.cards.map((item) => item.token), clock: frame.clock.time, faults: frame.diagnostics.length, lines: frame.map.length, rows: frame.status.map((item) => item.texts.map((part) => (part.kind === "text" ? part.text : part.texts.map((text) => text.text).join("")))).map((texts) => texts.join("|")) };
    };
    const FAULT = "地震の処理が応答していません", SOUND = "サウンドの問題が発生しています", UNVERIFIED = "緊急地震速報 21:34–21:34 は未確認", RUNNING = "再取得中|津波", RED = "赤い 1 行";
    // 読めないまとまりは、黙って省かずに FAILED で知らせる。何か所が壊れても 1 行
    const FAILED = "表示できない情報があります", LINES = "津波の線を表示できません", CUT = "dmdata.jp に繋がりません・接続を試行中|ネットワークの接続を確かめてください", stop = { place: "urgent", kind: "stopped" };
    const table: readonly (readonly [name: string, values: Parameters<typeof shown>[0], rows: readonly string[], lines?: number])[] = [["全部が良い値", {}, [FAULT, SOUND, UNVERIFIED, RUNNING, RED]], ["進みが物", { progress: {} }, [FAULT, SOUND, FAILED, UNVERIFIED, RED]], ["進みに null の項", { progress: [null, ...progress] }, [FAULT, SOUND, UNVERIFIED, RUNNING, RED]],
      ["停止した処理が物で、切断中", { faults: {}, state: "reconnecting" }, [CUT, SOUND, FAILED, UNVERIFIED, RED]], ["停止した処理に null の項", { faults: [null, stop] }, [SOUND, FAILED, UNVERIFIED, RUNNING, RED]],
      ["お知らせが物", { notices: {} }, [FAULT, SOUND, FAILED, UNVERIFIED, RUNNING]], ["お知らせに null の項", { notices: [null, ...notices] }, [FAULT, SOUND, FAILED, UNVERIFIED, RUNNING]], ["赤い行の本文が物", { notices: [{ ...notices[0], text: {} }] }, [FAULT, SOUND, FAILED, UNVERIFIED, RUNNING]],
      ["3 つとも", { faults: {}, progress: {}, notices: {} }, [SOUND, FAILED, UNVERIFIED]], ["線の材料が物", { forecast: {} }, [FAULT, SOUND, LINES, UNVERIFIED, RUNNING, RED], 0], ["線の材料に null の項", { forecast: [null, ["210", "majorWarning"]] }, [FAULT, SOUND, LINES, UNVERIFIED, RUNNING, RED], 0]];
    const seen = table.map(([name, values]) => { try { return [name, shown(values)]; } catch (error) { return [name, String(error)]; } });
    expect(seen).toEqual(table.map(([name, , rows, lines = 23]) => [name, { cards: ["eew-big", "tsunami-card-tsunami-major"], clock: "21:34", faults: 0, lines, rows }]));
  });
});

// P4-TSA-T04 契約境界（P4-TSA-AC01・AC03・AC06・AC08）: 製品の津波のカード
describe("P4-TSA-T04 区域の id のページと、明るい区域", () => {
  const FILE = "32-39_11_11_250206_VTSE41", KIND: Readonly<Record<string, boolean>> = { "51": true, "52": true, "53": true, "62": true };
  const textsIn = (rows: readonly ShellRow[]) => rows.flatMap((line) => line.texts.flatMap((part) => (part.kind === "group" ? part.texts : [part])));
  const frameOn = (shown: DisplayWireSnapshot, extra: Partial<ShellFrameInput> = {}) => screenFrame(input({ ...live, snapshot: shown }, extra));
  const cardOn = (frame: ReturnType<typeof screenFrame>) => find(frame, "tsunami:normal")?.rows ?? [];
  const real = async () => { const step = receive(emptyTsunami(), decodeFixture(FILE, "VTSE41"), clock(Date.parse("2011-03-11T15:14:01+09:00"))); return projected(await wire({ tsunami: step.state }, step.displayChanges, null)).snapshot; };

  it("見本の全部の区域が、返ったページに在る。明るくしても、その区域の名前と到達の字の印しか替わらない", async () => {
    use({ source: tsunamiCards, max: 1, title: "津波" });
    const shown = await real(), plain = frameOn(shown), count = plain.innerPageCount["tsunami:normal"] ?? 0;
    const warned = [...(/<Forecast>([\s\S]*?)<\/Forecast>/.exec(fixture(FILE))?.[1] ?? "").matchAll(/<Item>[\s\S]*?<\/Item>/g)].flatMap(([item]) => (KIND[/<Kind><Name>[^<]*<\/Name><Code>(\d+)/.exec(item)?.[1] ?? ""] ? [areaName("tsunamiArea", /<Area><Name>[^<]*<\/Name><Code>(\d+)/.exec(item)![1])!] : []));
    expect([warned.length, Object.keys(plain.rowPages).sort()]).toEqual([36, warned.map((name) => `tsunami-area:${name}`).sort()]);
    const pages = Array.from({ length: count }, (_, page) => cardOn(frameOn(shown, { innerPage: { "tsunami:normal": page } })));
    for (const name of warned) expect([name, textsIn(pages[plain.rowPages[`tsunami-area:${name}`] ?? -1]).some(({ text, token }) => text === name && /^tsunami-name/.test(token ?? ""))]).toEqual([name, true]);

    // 同じ箱の 2 つ目の区域だけ
    const box = pages.findIndex((rows) => textsIn(rows).some(({ token }) => token === "tsunami-name-next")), target = textsIn(pages[box]).find(({ token }) => token === "tsunami-name-next")!, innerPage = { "tsunami:normal": box };
    const lit = frameOn(shown, { innerPage, lit: [target.id!] }), before = textsIn(pages[box]), after = textsIn(cardOn(lit)), changed = after.filter((text, i) => text.token !== before[i].token);
    expect(after.map(({ token, ...rest }) => rest)).toEqual(before.map(({ token, ...rest }) => rest));
    expect(cardOn(lit).map(({ height }) => height)).toEqual(pages[box].map(({ height }) => height));
    expect([changed.length > 1, changed.every(({ id }) => id === target.id), changed.map(({ token }) => token)[0], changed.length]).toEqual([true, true, "tsunami-name-next-lit", before.filter(({ id }) => id === target.id).length]);
    for (const { token } of after) if (token != null) expect([token, Object.hasOwn(TOKEN_CLASS, token)]).toEqual([token, true]);
  });

  it("2 つの予報に在る区域は重い行、同じ重さなら高い行。2 ページに分かれた区域は始まりのページ", async () => {
    use({ source: tsunamiCards, max: 1, title: "津波" });
    const base = await real(), [model] = base.current.tsunami.wire.forecasts;
    const area = (c: string, k: "majorWarning" | "warning", desc: string, cond: string | null = null) => ({ c, k, first: { raw: null, cond: cond == null ? null : { text: cond, cut: false } }, h: { v: "3", desc, cut: false } });
    const two = (...reports: readonly (readonly ReturnType<typeof area>[])[]) => ({ ...base, current: { ...base.current, tsunami: { ...base.current.tsunami, wire: { ...base.current.tsunami.wire, observations: [], forecasts: reports.map((rows, i) => ({ ...model, eventId: `e${i}`, reportTime: `2024-01-01T16:${40 - i}:00+09:00`, rows, unkeyed: [], unknownAreas: 0 })) } } } }) as DisplayWireSnapshot;
    const ID = "tsunami-area:石川県能登", where = (shown: DisplayWireSnapshot) => { const page = frameOn(shown).rowPages[ID] ?? -1, rows = cardOn(frameOn(shown, { innerPage: { "tsunami:normal": page } })); return [page, rows.filter((line) => textsIn([line]).some(({ id }) => id === ID)).map((line) => textsIn([line])[0].text)]; };
    expect(where(two([area("360", "majorWarning", "５ｍ")], [area("360", "majorWarning", "１０ｍ")]))).toEqual([1, ["10m"]]);
    expect(where(two([area("360", "warning", "３ｍ"), area("370", "majorWarning", "５ｍ")], [area("360", "majorWarning", "５ｍ")]))).toEqual([1, ["5m"]]);
    const long = two([area("360", "majorWarning", "５ｍ", "到達の字".repeat(80))]), split = frameOn(long);
    const parts = Array.from({ length: split.innerPageCount["tsunami:normal"] ?? 0 }, (_, page) => textsIn(cardOn(frameOn(long, { innerPage: { "tsunami:normal": page } }))).some(({ id }) => id === ID));
    expect([parts.filter(Boolean).length > 1, split.rowPages[ID]]).toEqual([true, parts.indexOf(true)]);
  });
});

// P4-WNA-T05 契約境界（P4-WNA-AC03・AC05・AC06・AC08）
describe("P4-WNA-T05 警報の組の在るページと、明るい行", () => {
  // 市町村の番号 → 種別の番号の並び。upper は府県の層だけの種別
  type Cities = ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  const KINDS: Readonly<Record<string, string>> = { "03": "レベル３大雨警報", "05": "暴風警報", "07": "波浪警報", "08": "レベル３高潮警報", "09": "レベル３土砂災害警報", "33": "レベル５大雨特別警報", "38": "レベル５高潮特別警報", "39": "レベル５土砂災害特別警報", "43": "レベル４大雨危険警報", "49": "レベル４土砂災害危険警報" };
  function value(cities: Cities, upper: Readonly<Record<string, string>> = {}): DisplayWireSnapshot {
    const prefs = new Map<string, { city: string[][]; upper: string[][] }>(), at = (code: string) => { const held = prefs.get(code.slice(0, 2)) ?? { city: [], upper: [] }; prefs.set(code.slice(0, 2), held); return held; };
    for (const [code, kinds] of cities instanceof Map ? cities : Object.entries(cities)) at(code).city.push([code, "", kinds]);
    for (const [code, kinds] of Object.entries(upper)) at(code).upper.push([code, "", kinds]);
    const items = [...prefs].map(([pref, rows]) => ({ k: "weatherCurrent.area", op: "normal", time: "2026-09-21T12:40:00+09:00", facts: [["prefecture", pref]], lists: [{ role: "areas", sys: "municipality", rows: rows.city }, { role: "areas", sys: "prefecture", rows: rows.upper }, { role: "phenomena", sys: null, rows: Object.entries(KINDS) }] }));
    return { ...snapshot, connection: { state: "connected" }, current: { ...snapshot.current, weatherCurrent: { unit: "U-W", contentRevision: "r", delivery: "full", items: [], wire: { items } }, landslide: { unit: "U-L", contentRevision: "r", delivery: "full", items: [], wire: { items: [] } } } } as unknown as DisplayWireSnapshot;
  }
  // 見本の市町村等の一覧。電文の字から読む
  function sample(): Map<string, string> {
    const xml = fixture("15_18_01_250630_VPWS50"), start = xml.indexOf('<Information type="気象警報・注意報（市町村等）">'), out = new Map<string, string>();
    for (const [item] of xml.slice(start, xml.indexOf("</Information>", start)).matchAll(/<Item>[\s\S]*?<\/Item>/g)) {
      const kinds = [...item.matchAll(/<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)].map(([, code]) => code).filter((code) => code in KINDS);
      if (kinds.length > 0) for (const [, code] of item.matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)) out.set(code, kinds.join(" "));
    }
    return out;
  }
  const show = (shown: DisplayWireSnapshot, right = 0, lit: readonly string[] = []) => { use({ source: warningCards, max: 12, title: "警報" }); return screenFrame(input({ ...live, snapshot: shown }, { page: { left: 0, right }, lit })); };
  const rowsOf = (frame: ReturnType<typeof show>) => frame.cards.flatMap((item) => item.rows), lineText = (line: ShellRow) => line.texts.flatMap((part) => (part.kind === "text" ? [part] : part.texts)).map(({ text }) => text).join("");
  const litOf = (frame: ReturnType<typeof show>) => rowsOf(frame).filter((line) => line.token === "warn-row-lit").map(lineText);
  const group = (code: string, kind: string) => `warn:${code}:${kind}`;

  it("見本の全部の組が、返ったページに名前で在り、明るくしても、その行の印のほかは何も替わらない", () => {
    const cities = sample(), shown = value(cities), first = show(shown), frames = Array.from({ length: first.pageCount.right }, (_, page) => show(shown, page));
    const wrong = [...cities].flatMap(([code, kinds]) => kinds.split(" ").filter((kind) => { const page = first.rowPages[group(code, kind[1])], name = areaName("weatherCity", code) ?? areaName("floodCity", code) ?? "?"; return page == null || !rowsOf(frames[page]).some((line) => line.arrival?.groups.includes(group(code, kind[1])) && lineText(line).includes(name)); }).map((kind) => `${code} ${kind}`));
    expect([cities.size > 100, frames.length > 5, wrong]).toEqual([true, true, []]);
    // 2 ページに分かれた行は、そのページの分だけ。「（続き）」と、出し直した種別の字は明るくない
    const setsOf = (frame: ReturnType<typeof show>) => rowsOf(frame).flatMap(({ arrival }) => (arrival == null ? [] : [arrival.set]));
    const split = frames.findIndex((frame, page) => page > 0 && setsOf(frames[page - 1]).some((set) => setsOf(frame).includes(set))), target = rowsOf(frames[split]).find(({ arrival }) => arrival != null && setsOf(frames[split - 1]).includes(arrival.set))!.arrival!;
    const before = rowsOf(frames[split]), after = show(shown, split, [target.groups[0]]), changed = rowsOf(after).filter((line, i) => line.token !== before[i].token);
    expect([after.pageCount, after.rowPages, rowsOf(after).map(({ token, ...rest }) => rest)]).toEqual([frames[split].pageCount, frames[split].rowPages, before.map(({ token, ...rest }) => rest)]);
    expect([changed.length > 0, changed.every(({ token, arrival }) => token === "warn-row-lit" && arrival?.set === target.set), changed.length]).toEqual([true, true, before.filter(({ arrival }) => arrival?.set === target.set).length]);
    expect([before.some((line) => lineText(line).endsWith("（続き）")), changed.some((line) => lineText(line).includes("（続き）"))]).toEqual([true, false]);
    expect(litOf(show(shown, split - 1, [target.groups[0]]))).toEqual([]);
    expect(Object.hasOwn(TOKEN_CLASS, "warn-row-lit")).toBe(true);
  });

  it("折り返した行の全部・区域不明・小さいカード・2 枚が並ぶページ・別の行へ移った組", () => {
    // 東京都の大雨と、静岡県の暴風。静岡県は 3 行より多く折り返す
    const shizuoka = [...sample().keys()].filter((code) => code.startsWith("22")).slice(0, 24), many = value({ "1336100": "03", ...Object.fromEntries(shizuoka.map((code) => [code, "05"])) });
    const plain = rowsOf(show(many)).filter(({ arrival }) => arrival != null), last = plain.at(-1)!, own = plain.filter(({ arrival }) => arrival?.set === last.arrival?.set);
    expect([own.length >= 3, litOf(show(many, 0, [last.arrival!.groups[0]]))]).toEqual([true, own.map(lineText)]);
    // 表に無い市町村と、府県の層だけの種別。通常の報のほかの行には印が無い
    const unknown = value({ "1399900": "05", "1336100": "05" }, { "180000": "33" });
    expect([litOf(show(unknown, 0, [group("1399900", "5")])).map((text) => text.includes("区域不明 1")), litOf(show(unknown, 0, [group("18", "3")])).map((text) => text.includes("区域不明"))]).toEqual([[true], [true]]);
    // 特別警報の小さいカードは明るくならず、2 枚が並ぶページでは上のカードの行も下のカードの行もそのページに在る
    const pair = value({ "1336100": "33", "1820100": "05" }), both = show(pair, 0, [group("1336100", "3"), group("1820100", "5")]);
    expect([both.rowPages, both.cards.map(({ id, rows: lines }) => [id, lines.filter(({ token }) => token === "warn-row-lit").length])]).toEqual([{ [group("1336100", "3")]: 0, [group("1820100", "5")]: 0 }, [["warning:small", 0], ["warning:normal:special", 1], ["warning:normal:warning", 1]]]);
    // 字の同じ「区域不明 1」でも、市町村が替われば新しい組で在る
    const ids = ["1399900", "1399800"].map((code) => Object.keys(show(value({ [code]: "05" })).rowPages));
    expect(ids).toEqual([[group("1399900", "5")], [group("1399800", "5")]]);
    // 種別が足されて別の行へ移れば、移った先が明るい
    expect(litOf(show(value({ "1336100": "05", "1336200": "05" }), 0, [group("1336100", "5")])).length).toBe(1);
    const moved = value({ "1336100": "03 05", "1336200": "05" });
    expect(litOf(show(moved, 0, [group("1336100", "5")]))).toEqual([rowsOf(show(moved)).filter(({ arrival }) => arrival?.groups.includes(group("1336100", "5"))).map(lineText)[0]]);
  });

  it("14:00:00.5 と 14:00:04.5 に同じ行へ足された 2 市。上のカードの行も、終わりまで明るい", () => {
    const steps = [value({ "1820100": "05" }), value({ "1336100": "33", "1820100": "05" }), value({ "1336100": "33", "1336200": "33", "1820100": "05" })];
    let pages: PageState = { left: null, right: null, eew: null, tsunami: null }, seen: Parameters<typeof warningArrivals>[0] = null, shown = steps[0];
    const draw = () => show(shown, pages.right?.page ?? 0, (pages.warningNews?.lit ?? []).map(({ id }) => id)), paint = () => { const frame = draw(); pages = settlePages(pages, frame, frame, []); };
    const take = (next: DisplayWireSnapshot) => { shown = next; const found = warningArrivals(seen, next); seen = found.seen; pages = arrivePages(pages, found, "warningNews"); paint(); };
    take(steps[0]); take(steps[1]);
    const lit = [litOf(draw()).length];
    for (let second = 1; second <= 11; second++) { if (second === 5) take(steps[2]); pages = nextPages(pages, draw(), new Map()); paint(); lit.push(litOf(draw()).length); }
    expect(lit).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);
  });

  it("右の「新着あり」は下端の 4 つの字の 1 つで、見えていない間は無い。行と割りは同じ", () => {
    use(cards([card("long", "right", { forms: [form(90, rows(30))] })]));
    const at = (extra: Partial<ShellFrameInput>) => screenFrame(input(live, { stopped: { left: false, right: true }, ...extra })), [plain, mark, hidden] = [at({}), at({ arrivedRight: true }), at({ arrivedRight: true, panel: true })];
    expect([mark.cards[0].mark, hidden.cards[0].mark, hidden.rightHidden, plain.rightHidden]).toEqual([{ ...plain.cards[0].mark, arrived: "新着あり" }, plain.cards[0].mark, true, false]);
    expect([mark.cards[0].rows, mark.cards[0].rect, mark.pageCount]).toEqual([plain.cards[0].rows, plain.cards[0].rect, plain.pageCount]);
    // 押して開いたカードが在る間も、見えていない（P4-WNA-D-HIDDEN）
    use(cards([card("quake", "left", { mayHide: true, forms: [form(90, rows(2))], opened: { rect: rect(40, 145, 540, 717), rows: [row(50, "open")] } }), card("long", "right", { forms: [form(90, rows(30))] })]));
    expect([true, false].map((open) => at({ shell: { ...IDLE, open } }).rightHidden)).toEqual([true, false]);
  });
});
