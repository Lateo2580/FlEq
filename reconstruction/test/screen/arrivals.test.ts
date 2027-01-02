import { describe, expect, it } from "vitest";

import type { ShellClientState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { areaName } from "../../src/display/screen/area-names";
import { arrivals, riverArrivals, tsunamiArrivals, warningArrivals } from "../../src/display/screen/arrivals";
import { acceptSnapshot } from "../../src/display/screen/client";
import { screenFrame } from "../../src/display/screen/frame";
import { arrivePages, nextPages, settlePages, type PageState } from "../../src/display/screen/pages";
import { addsWarning } from "../../src/display/screen/warning-cards";
import { emptyTsunami, fixture, projected, wire } from "../display-wire/display-wire-fixture";
import { clock, decodeFixture, receive } from "../tsunami-unit/tsunami-fixture";

const KEYS = ["eew", "tsunami", "earthquake", "weatherCurrent", "weatherTimeseries", "nankai", "volcano", "landslide", "flood", "briefing", "localBulletins", "typhoon"];
type Quake = Readonly<{ eventId: string; operation: string; reportTime: string | null; maxInt: unknown; cancelled: boolean }>;
// day は 2024-01 の日。段は電文の番号（5弱 5・5強 6・6弱 7、over 10、まだは null）
const at = (time: string, day = "01"): string => `2024-01-${day}T${time.length === 5 ? `${time}:00` : time}+09:00`;
const quake = (eventId: string, time: string, maxInt: unknown = 4, extra: Partial<Quake> = {}): Quake => ({ eventId, operation: "normal", reportTime: at(time), maxInt, cancelled: false, ...extra });
// 画面が採った値 1 つ。rows が null なら地震の分野の値が欠けている。rev を省くと前と違う版
type Step = Readonly<{ now: string; day?: string; rows: readonly unknown[] | null; stream?: string; rev?: string; want: readonly string[]; gone?: readonly string[] }>;

// P4-SC3-T01 契約境界（P4-SC3-AC02）
describe("P4-SC3-T01 新しい地震の判定", () => {
  it("AC02 (5) の表と、忘れる 2 つの時・読めない値", () => {
    const old = quake("a", "07:12"), late = quake("b", "09:02"), id = (event: string, operation = "normal") => `quake:${operation}:${event}`;
    const first = (...rows: readonly unknown[]): Step => ({ now: "09:00", rows, want: [] });
    const cancelled = (event: string) => quake(event, "09:03", 5, { cancelled: true }), many = (from: number, count: number) => Array.from({ length: count }, (_, i) => quake(`n${from + i}`, "09:05"));
    const table: readonly (readonly [string, readonly Step[]])[] = [
      ["イ 最初の値に前の発表の行", [first(old)]],
      ["ロ・ハ・ニ・ホ 取り直しで届く前の発表と、その間の震度速報", [first(), { now: "09:01:30", rows: [old], want: [] }, { now: "09:02:10", rows: [late, old], want: [id("b")] }, { now: "09:20", rows: [late, old, quake("c", "07:12")], want: [] }]],
      ["ヘ・ト FlEq の起動し直しと切断", [first(old), { now: "10:05", stream: "t", rows: [], want: [] }, { now: "10:05:10", stream: "t", rows: [quake("d", "10:03"), old], want: [id("d")] }]],
      ["チ 外へ押し出されて戻る", [first(), { now: "09:02:10", rows: [late], want: [id("b")] }, { now: "09:03", rows: [], want: [] }, { now: "09:04", rows: [late], want: [] }]],
      ["リ 5弱 → 取消 → 4", [first(), { now: "09:02", rows: [quake("e", "09:02", 5)], want: [id("e")] }, { now: "09:03", rows: [cancelled("e")], want: [], gone: [id("e")] }, { now: "09:04", rows: [quake("e", "09:04", 4)], want: [] }]],
      ["リ 5弱 → 取消 → 6弱", [first(), { now: "09:02", rows: [quake("e", "09:02", 5)], want: [id("e")] }, { now: "09:03", rows: [cancelled("e")], want: [], gone: [id("e")] }, { now: "09:04", rows: [quake("e", "09:04", 7)], want: [id("e")] }]],
      ["ヌ 初めて見たのが取消", [first(), { now: "09:03", rows: [cancelled("f")], want: [], gone: [id("f")] }, { now: "09:04", rows: [quake("f", "09:04", null)], want: [id("f")] }]],
      ["ヲ 開く 4 分前の発表", [{ now: "09:04", rows: [quake("g", "09:00")], want: [] }]],
      ["ル 震度が上がる・下がる・替わらない。まだ < 0 < 1、over は まだ と同じ段", [first(), ...([[null, 1], [10, 0], [0, 1], [1, 1], [3, 1], [5, 1], [4, 0], [5, 0]] as const).map(([level, count], i): Step => ({ now: `09:0${i + 1}`, rows: [quake("h", `09:0${i + 1}`, level)], want: count === 1 ? [id("h")] : [] }))]],
      ["開いたのと同じ分の発表", [{ now: "16:11:20", rows: [quake("i", "16:11"), quake("j", "16:10")], want: [id("i")] }, { now: "16:12", rows: [quake("k", "16:11"), quake("l", "16:10"), quake("i", "16:11"), quake("j", "16:10")], want: [id("k")] }]],
      ["版が同じ別の stream", [{ now: "09:00", rev: "0", rows: [], want: [] }, { now: "09:01", stream: "t", rev: "0", rows: [quake("m", "09:01")], want: [id("m")] }]],
      ["地震の値が欠けた最初の値が、時刻だけを覚える", [{ now: "09:00", rows: null, want: [] }, { now: "09:05", rows: [quake("a", "08:59"), late], want: [id("b")] }]],
      ["欠けた値・型の違う値は覚えた物を変えない", [first(), { now: "09:02", rows: [late], want: [id("b")] }, { now: "09:03", rows: null, want: [] }, { now: "09:04", rows: [quake("o", "09:04"), null], want: [] }, { now: "09:05", rows: [quake("o", "09:04"), late], want: [id("o")] }]],
      ["字でない発表の時刻は、値の全部を使わない", [first(), { now: "09:02", rows: [late, quake("o", "09:02", 4, { reportTime: Date.parse(at("09:02")) as never })], want: [] }, { now: "09:03", rows: [quake("o", "09:02"), late], want: [id("o"), id("b")] }]],
      ["読めない発表の時刻。番号と段は覚える", [first(), { now: "09:02", rows: [quake("p", "09:02", 4, { reportTime: null }), quake("q", "09:02", 4, { reportTime: "2024-02-30T09:02:00+09:00" })], want: [] }, { now: "09:03", rows: [quake("p", "09:03"), quake("q", "09:03", 5)], want: [id("q")] }]],
      ["訓練と通常の同じ番号", [first(), { now: "09:02", rows: [quake("b", "09:02", 7, { operation: "training" })], want: [] }, { now: "09:03", rows: [late], want: [id("b")] }]],
      ["24 時間 59 分では忘れず、行が戻ると数え直す。25 時間で忘れる", [first(), { now: "09:02", rows: [late], want: [id("b")] }, { now: "09:03", rows: [], want: [] }, { now: "10:02", day: "02", rows: [late], want: [] }, { now: "10:03", day: "02", rows: [], want: [] }, { now: "11:03", day: "03", rows: [late], want: [id("b")], gone: [id("b")] }]],
      ["512 個を越えたら、行の無くなったのがいちばん古い番号から", [first(), { now: "09:02", rows: [late], want: [id("b")] }, { now: "09:05", rows: many(0, 55), want: many(0, 55).map((item) => id(item.eventId)) },
        ...Array.from({ length: 8 }, (_, i): Step => ({ now: `09:0${i < 4 ? 6 : 7}:${10 + i}`, rows: many(55 * (i + 1), 55), want: many(55 * (i + 1), 55).map((item) => id(item.eventId)) })),
        { now: "09:08", rows: many(495, 17), want: many(495, 17).map((item) => id(item.eventId)), gone: [id("b")] }, { now: "09:09", rows: [late, quake("n0", "09:05")], want: [id("b")], gone: [id("n1")] }]],
    ];
    for (const [name, steps] of table) {
      let client: ShellClientState = { snapshot: null, unsupported: false, changed: [], detail: null }, seen: Parameters<typeof arrivals>[0] = null;
      for (const [i, { now, day, rows, stream = "s", rev, want, gone = [] }] of steps.entries()) {
        const current = Object.fromEntries(KEYS.map((key) => [key, { unit: key, contentRevision: key === "earthquake" ? rev ?? `r${i}` : "r", ...(key === "earthquake" && rows != null ? { wire: { rows } } : {}) }]));
        client = acceptSnapshot(client, JSON.stringify({ schemaVersion: "p4-display-wire-v3", streamId: stream, sequence: i + 1, semanticRevision: "x", current }));
        if (client.snapshot == null) throw new Error(name);
        const found = arrivals(seen, client.snapshot, client.changed.includes("earthquake"), Date.parse(at(now, day)));
        expect([name, i, found.fresh, found.gone]).toEqual([name, i, want, gone]);
        seen = found.seen;
      }
      // 地震の値が替わっていない受信では、行を読まない
      const { snapshot } = client;
      if (snapshot == null) throw new Error(name);
      let read = 0;
      const shut = { ...snapshot, current: { ...snapshot.current, get earthquake(): never { read += 1; throw new Error("read"); } } };
      expect([arrivals(seen, shut, false, Date.parse(at("12:00", "09"))), read]).toEqual([{ seen, fresh: [], gone: [] }, 0]);
    }
  });
});

// P4-TSA-T01 受入条件（P4-TSA-AC01・AC02）
describe("P4-TSA-T01 新着の区域の判定", () => {
  type Row = Readonly<{ c: string; k: string; h: string | null; cut: boolean }>;
  const row = (c: string, k: string, h: string | null = null, cut = false): Row => ({ c, k, h, cut });
  const report = (rows: readonly Row[], operation = "normal", unkeyed: readonly (readonly [string, string])[] = []) => ({ eventId: "A", reportTime: null, operation, unkeyed: unkeyed.map(([text, k]) => ({ name: { text, cut: false }, k })),
    rows: rows.map(({ c, k, h, cut }) => ({ c, k, first: { raw: null, cond: null }, h: h == null ? null : { v: "NaN", desc: h, cut } })) });
  const value = (forecasts: unknown, observations: unknown = []): DisplayWireSnapshot => ({ current: { tsunami: { wire: { forecasts, observations } } } }) as unknown as DisplayWireSnapshot;
  // 値を順に採り、値ごとの新着の数（2 つ目の字は初めて出た印）
  const play = (...values: readonly unknown[]) => {
    let seen: Parameters<typeof tsunamiArrivals>[0] = null;
    return values.map((forecasts) => { const found = tsunamiArrivals(seen, value(forecasts), true); seen = found.seen; return found.first ? "初" : found.fresh.length; });
  };
  const codes = (k: string, text: string): Row[] => text.split(" ").filter(Boolean).map((code) => row(code, k));
  const noto = (major: string, warning: string, advisory: string, forecast: string) => [report([...codes("majorWarning", major), ...codes("warning", warning), ...codes("advisory", advisory), ...codes("forecast", forecast)])];
  // 区分は実配信（P4-TSL-T01 の表と同じ字）
  const FIRST = noto("", "340 341 350 360 361", "111 200 230 240 370 500 520 540 550 551 700", "101 102 110 120 201 202 711 720 730 731");
  const SECOND = noto("360", "240 340 341 350 361 370 520", "102 110 111 200 230 500 540 550 551 700 711 720 731", "101 120 201 202 730");

  it("能登の 7 通・見本の 15:12・高さの表・覚える値", async () => {
    const all = "102 110 111 200 230 240 340 341 350 360 361 370 500 520 540 550 551 700 711 720 731";
    expect(play(FIRST, SECOND, noto("", "240 340 341 350 360 361 370 520", "102 110 111 200 230 500 540 550 551 700 711 720 731", "101 120 201 202 730"), noto("", "", all, "101 120 201 202 730"),
      noto("", "", all.replace(" 711 720", ""), "101 120 201 202 711 720 730"), noto("", "", all.replace(" 551 700 711 720", ""), "101 120 201 202 551 700 711 720 730"), [])).toEqual(["初", 9, 0, 0, 0, 0, 0]);
    const { seen } = tsunamiArrivals(null, value(FIRST), true), named = (text: string) => text.split(" ").map((code) => `tsunami-area:${areaName("tsunamiArea", code)}`).sort();
    expect([...tsunamiArrivals(seen, value(SECOND), true).fresh].sort()).toEqual(named("360 240 370 520 102 110 711 720 731"));

    // 見本 15:00 → 15:12 の 23 件は、電文の字から数えた
    const real = async (file: string) => { const step = receive(emptyTsunami(), decodeFixture(file, "VTSE41"), clock(Date.parse(/<ReportDateTime>([^<]+)/.exec(fixture(file))![1]) + 1000)); return projected(await wire({ tsunami: step.state }, step.displayChanges, null)).snapshot; };
    const before = tsunamiArrivals(null, await real("32-39_11_09_250206_VTSE41"), true).seen;
    expect([...tsunamiArrivals(before, await real("32-39_11_11_250206_VTSE41"), true).fresh].sort()).toEqual(SAMPLE.map((name) => `tsunami-area:${name}`).sort());

    // 1 区域の、値ごとの高さ。無い高さは null、途中で切れた字は「…」
    const heights: readonly (readonly [heights: readonly (string | null)[], count: number])[] = [
      [["５ｍ", "１０ｍ"], 1], [["１０ｍ", "１０ｍ超"], 1], [["５ｍ", "５ｍ以上"], 1], [["１０ｍ超", "１０ｍ"], 0], [["５ｍ", "５ｍ"], 0], [["５ｍ以上", "５ｍ超"], 0], [["巨大", "１０ｍ超"], 0], [["高い", "３ｍ"], 0], [[null, "５ｍ"], 0], [["不明", "５ｍ"], 0],
      [["５ｍ", "巨大"], 0], [["３ｍ", "高い"], 0], [["５ｍ", null], 0], [["５ｍ", "不明"], 0], [["５ｍ", "１０…"], 0],
      [["５ｍ", null, "１０ｍ"], 1], [["５ｍ", "不明", "１０ｍ"], 1], [["５ｍ", "９…", "１０ｍ"], 1], [["５ｍ", null, "５ｍ"], 0], [["５ｍ", "巨大", "１０ｍ"], 0], [["３ｍ", "高い", "５ｍ"], 0],
      [["５ｍ", "１０ｍ", "５ｍ", "１０ｍ"], 1],
    ];
    const one = (k: string, h: string | null = null) => [report([h?.endsWith("…") ? row("360", k, h.slice(0, -1), true) : row("360", k, h)])];
    for (const [steps, count] of heights) expect([steps, play(...steps.map((h) => one("majorWarning", h))).at(-1)]).toEqual([steps, count]);

    const twice = (main: string) => [report([row("360", "warning", "５ｍ")]), report([row("360", "warning", main)])], lost = [report([], "normal", [["", "warning"]])], empty: unknown[] = [], drill = [report([row("360", "warning")], "training")];
    const table: readonly (readonly [string, readonly unknown[], readonly (string | number)[]])[] = [
      ["津波警報と区分不明は同じ重さ", [one("warning"), one("unknown"), one("warning")], ["初", 0, 0]],
      ["下がって、また上がる", [one("advisory"), one("warning"), one("advisory"), one("warning")], ["初", 1, 0, 1]],
      ["2 つの予報の片方だけが上がる", [twice("５ｍ"), twice("１０ｍ"), twice("１０ｍ")], ["初", 1, 0]],
      ["番号で届いた区域が、名前だけで届く", [one("warning"), [report([], "normal", [["石川県能登", "warning"]])], one("warning")], ["初", 0, 0]],
      ["番号も名前も無い予報をはさむ", [one("warning"), lost, one("warning")], ["初", 0, 1]],
      ["AC02 (5) 保存なしの起動し直し", [FIRST, empty, SECOND, SECOND, noto("360 361", "", "", "")], ["初", 0, "初", 0, 1]],
      ["若干の海面変動だけ（カードは出ない）の後に、初めて 10 区域が出る", [noto("", "", "", "360 361"), noto("", "340 341 350 360 361 370 520 240 102 110", "", ""), noto("", "", "", "360")], [0, "初", 0]],
      ["AC02 (6) 全部解除の後の出し直し", [one("warning"), empty, one("warning")], ["初", 0, "初"]],
      ["訓練だけの値をはさむ", [FIRST, drill, SECOND, one("majorWarning")], ["初", 0, "初", 0]],
      ["型と違う値をはさむ", [FIRST, null, [null], [{ operation: "normal", rows: [...SECOND[0].rows, null], unkeyed: [], eventId: "A", reportTime: null }], SECOND], ["初", 0, 0, 0, 9]],
    ];
    for (const [name, values, want] of table) expect([name, play(...values)]).toEqual([name, want]);
    // 大津波警報 → 津波警報（下がっただけ）ではやめず、津波注意報より下と、無くなった時にやめる
    const high = tsunamiArrivals(null, value(one("majorWarning")), true).seen, goneOn = (forecasts: unknown) => tsunamiArrivals(high, value(forecasts), true).gone;
    expect([goneOn(one("warning")), goneOn(one("forecast")), goneOn([report([row("370", "warning")])]), goneOn([])]).toEqual([[], ["tsunami-area:石川県能登"], ["tsunami-area:石川県能登"], ["tsunami-area:石川県能登"]]);
    // 読む欄ごとに、型と違う値を 2 つの津波警報の間にはさむ。前の値を保つので、次の津波警報は 0 件、大津波警報は 1 件
    const good = one("warning", "５ｍ")[0], area = good.rows[0], height = { v: "NaN", desc: "１０ｍ", cut: false }, nameless = { name: { text: "石川県能登", cut: false }, k: "majorWarning" };
    // 津波注意報以上の行と、若干の海面変動だけの行（中を読まずに「予報が無い」と読める形）の両方で見る
    const kinds = ["warning", "forecast"], rowsOf = (...changes: readonly object[]) => kinds.flatMap((k) => changes.map((change) => [{ ...good, rows: [{ ...area, k, ...change }] }])), unkeyedOf = (...changes: readonly object[]) => kinds.flatMap((k) => changes.map((change) => [{ ...good, rows: [{ ...area, k }], unkeyed: [{ ...nameless, k, ...change }] }]));
    const wrong: Readonly<Record<string, readonly unknown[]>> = {
      "報の並び": [null, "", {}], "報": [[null], [{}], [good, {}]], "operation": [[{ ...good, operation: ["normal"] }], [{ ...good, operation: "ほか" }]],
      "rows": [[{ ...good, rows: "" }], [{ ...good, rows: null }], [{ ...good, rows: [null] }]], "unkeyed": [[{ ...good, rows: [], unkeyed: "" }], [{ ...good, unkeyed: null }], [{ ...good, unkeyed: [null] }]],
      "c": rowsOf({ c: null }, { c: ["360"] }), "k": [...rowsOf({ k: ["majorWarning"] }, { k: "ほか" }, { k: null }), ...unkeyedOf({ k: ["majorWarning"] }, { k: null })],
      "h": rowsOf({ h: undefined }, { h: "１０ｍ" }, { h: { ...height, v: null } }, { h: { ...height, desc: 10 } }, { h: { ...height, cut: "true" } }),
      "first": rowsOf({ first: undefined }, { first: null }, { first: { raw: 0, cond: null } }, { first: { raw: null, cond: "" } }, { first: { raw: null, cond: { text: "", cut: 0 } } }), "name": unkeyedOf({ name: undefined }, { name: null }, { name: { text: null, cut: false } }, { name: { text: "石川県能登", cut: 0 } }),
    };
    for (const [field, values] of Object.entries(wrong)) for (const [at, bad] of values.entries()) expect([field, at, play([good], bad, [good], one("majorWarning", "５ｍ"))]).toEqual([field, at, ["初", 0, 0, 1]]);
    // 型で許される null は読める。若干の海面変動だけなら、カードが無いので初めから
    expect(rowsOf({ h: null }, { h: { ...height, desc: null } }, { first: { raw: null, cond: null } }, { first: { raw: "", cond: { text: "", cut: false } } }).map((value) => play([good], value, [good]))).toEqual([...Array(4).fill(["初", 0, 0]), ...Array(4).fill(["初", 0, "初"])]);
    // 訓練の報の中は読まない
    expect(play([good], [{ ...report([], "training"), rows: null }, ...one("majorWarning")])).toEqual(["初", 1]);
    // 津波の分野が替わっていない値では、区域を読まない
    let reads = 0;
    const counted = { current: { get tsunami() { reads += 1; return value(SECOND).current.tsunami; } } } as unknown as DisplayWireSnapshot;
    expect([tsunamiArrivals(seen, counted, false), reads]).toEqual([{ seen, fresh: [], gone: [], first: false, coast: false }, 0]);
  });

  it("最初の海岸の観測も、最後に読めた値とだけ比べる", () => {
    const at = (k: string, event = "A") => ({ ...report([row("360", k, "３ｍ"), row("350", k, "３ｍ")]), eventId: event }), warning = [at("warning")], major = [at("majorWarning")], drill = [{ ...at("warning"), operation: "training" }];
    const top = { h: { v: "1.2", desc: null, cut: false }, hCond: null }, found = { eventId: "A", operation: "normal", family: "VTSE51", top }, seen = [found];
    type Value = readonly [forecasts: unknown, observations: unknown];
    const watch = (...values: readonly Value[]) => {
      let last: Parameters<typeof tsunamiArrivals>[0] = null;
      return values.map(([forecasts, observations]) => { const got = tsunamiArrivals(last, value(forecasts, observations), true); last = got.seen; return `${got.first ? "初" : got.fresh.length}${got.coast ? "観" : ""}`; }).join(" ");
    };
    const far = { ...report([row("200", "advisory", "１ｍ")]), eventId: "B" }, torn = [{ ...major[0], rows: major[0].rows.map((item) => ({ ...item, first: null })) }];
    const table: readonly (readonly [string, readonly Value[], string])[] = [
      ["最初だけ", [[warning, []], [warning, seen], [warning, seen]], "初 0観 0"], ["引き上げと同じ値", [[warning, []], [major, seen]], "初 2観"], ["区分が下がるのと同じ値", [[major, []], [warning, seen]], "初 0観"],
      ["1 秒の間に下がってから観測", [[major, []], [warning, []], [warning, seen]], "初 0 0観"], ["初めて出たカード・出し直し", [[warning, seen], [[], []], [warning, seen]], "初 0 初"], ["消えて、また出る", [[warning, seen], [warning, []], [warning, seen]], "初 0 0観"],
      ["観測の在る値の間に、読めない予報", [[warning, seen], [[null], seen], [warning, seen]], "初 0 0"], ["最初の観測の前に、読めない大津波警報", [[warning, []], [torn, []], [[...warning, far], seen]], "初 0 1観"],
      ["訓練 → 観測の在る通常 → 訓練", [[drill, []], [warning, seen], [drill, seen]], "0 初 0"], ["訓練の観測・ほかの津波の観測・沖合の観測・高さの無い観測", [[warning, []], ...[{ operation: "training" }, { eventId: "B" }, { family: "VTSE52" }, { top: null }].map((change): Value => [warning, [{ ...found, ...change }]])], "初 0 0 0 0"],
      ["読めない観測を 1 秒ごとにはさむ", [[warning, seen], [warning, null], [warning, seen], [warning, null], [warning, seen]], "初 0 0 0 0"], ["観測が読めないまま最初の観測", [[warning, []], [warning, [{ ...found, top: "" }]], [warning, seen]], "初 0 0観"],
    ];
    for (const [name, values, want] of table) expect([name, watch(...values)]).toEqual([name, want]);
    // 観測の在り無しを決める欄ごとに、型と違う大津波警報の値をはさむ。区域も変えない
    const broken: Readonly<Record<string, readonly Value[]>> = {
      "予報の eventId・reportTime": [{ eventId: 1 }, { reportTime: 0 }].map((change): Value => [[{ ...major[0], ...change }], seen]), "観測の並び・報": [undefined, null, "", [null], [{}]].map((value): Value => [major, value === undefined ? {} : value]),
      "観測の欄": [{ operation: ["normal"] }, { eventId: 1 }, { family: "VTSE41" }, { top: undefined }, { top: "" }, ...[{ h: null }, { h: { ...top.h, v: null } }, { h: { ...top.h, desc: 1 } }, { h: { ...top.h, cut: 0 } }, { hCond: undefined }, { hCond: "" }, { hCond: { text: null, cut: false } }].map((change) => ({ top: { ...top, ...change } }))].map((change): Value => [major, [{ ...found, ...change }]]),
    };
    for (const [field, values] of Object.entries(broken)) for (const [i, bad] of values.entries()) expect([field, i, watch([warning, seen], bad, [major, seen]), watch([warning, []], bad, [warning, seen])]).toEqual([field, i, "初 0 2", "初 0 0観"]);
  });
  const SAMPLE = ["岩手県", "宮城県", "福島県", "茨城県", "千葉県九十九里・外房", "北海道太平洋沿岸東部", "千葉県内房", "北海道太平洋沿岸西部", "青森県日本海沿岸", "小笠原諸島", "東京湾内湾", "陸奥湾", "伊勢・三河湾", "北海道日本海沿岸南部", "淡路島南部", "愛媛県宇和海沿岸", "大分県豊後水道沿岸", "鹿児島県東部", "鹿児島県西部", "大東島地方", "大分県瀬戸内海沿岸", "沖縄本島地方", "宮古島・八重山地方"];
});

// P4-WNA-T01 受入条件（P4-WNA-AC01・AC02）
describe("P4-WNA-T01 新着の警報の組の判定", () => {
  type Cities = Readonly<Record<string, string>>;
  // weather と land は市町村の番号と種別の番号。字なら要約、null なら型と違う値。時刻は 2026-09-21 の時と分
  type Value = Readonly<{ weather?: Cities | "summary" | null; at?: string; upper?: Cities; drill?: Cities; land?: Cities | "summary" | null; landAt?: string; names?: string; progress?: string; throws?: true }>;
  const time = (hhmm: string) => `2026-09-21T${hhmm}:00+09:00`, blank = { op: "normal", facts: [] as unknown[], time: time("12:30"), lists: [] as unknown[] };
  function snapshotOf({ weather = {}, at = "12:30", upper = {}, drill = {}, land = {}, landAt = "12:40", names, progress = "recovered", throws }: Value): DisplayWireSnapshot {
    if (throws) return { get current(): never { throw new Error("test"); } } as unknown as DisplayWireSnapshot;
    const area = (cities: Cities, sys: string, op: string) => Object.entries(cities).map(([code, kinds]) => ({ ...blank, k: "weatherCurrent.area", op, time: time(at), facts: [["prefecture", code.slice(0, 2)]],
      lists: [{ role: "areas", sys, rows: [[code, null, kinds]] }, { role: "phenomena", sys: null, rows: kinds.split(" ").map((kind) => [kind, names ?? null, 1]) }] }));
    const office = (cities: Cities) => Object.entries(cities).map(([code, kind]) => ({ ...blank, k: "landslide.office", time: time(landAt), lists: [{ role: "kinds", sys: "municipality", label: null, facts: [["code", kind]], rows: [[code, null]] }] }));
    const items = [{ operation: "normal", highestSeverity: "danger", updatedAt: 0, confirmation: { state: progress === "running" ? "partial" : "confirmed" } }];
    const domain = (value: Cities | "summary" | null, full: () => unknown) => ({ contentRevision: "1", items, ...(value === "summary" ? { delivery: "summary" } : { delivery: "full", wire: { items: value == null ? "" : full() } }) });
    return { recovery: { progress: [{ unit: "U-W", state: progress }] }, current: { weatherCurrent: { unit: "U-W", nationalReportMs: { normal: Date.parse(time(at)) }, ...domain(weather, () => [...area(weather as Cities, "municipality", "normal"), ...area(upper, "prefecture", "normal"), ...area(drill, "municipality", "training")]) }, landslide: { unit: "U-L", ...domain(land, () => office(land as Cities)) } } } as unknown as DisplayWireSnapshot;
  }
  function play(...values: readonly Value[]): (readonly string[])[] {
    let seen: Parameters<typeof warningArrivals>[0] = null;
    return values.map((value) => { const found = warningArrivals(seen, snapshotOf(value)); seen = found.seen; return found.fresh; });
  }
  const A = "1336100", B = "1410000", w = (kinds: string, at?: string): Value => ({ weather: { [A]: kinds }, ...(at == null ? {} : { at }) }), land = (kind: string, weather: Value = {}): Value => ({ ...weather, land: { [A]: kind } });
  // 実配信（2026-09-21 と 2026-06-03）の電文から作った値の、選んだ後の番号だけ。「種別の番号:市町村の番号」で、5 桁の市町村は後ろに 00 が付く
  const REAL = {
    sep1240: "03:08203 08205 08208 08216 08217 08220 08224 08231 08235 08443 08447 08564 11203 11214 11221 11234 11237 11243 11465 12228 12231 12329 13106 13110 13114 13115 13118 13119 13229 14130 14212 14214|03 05 07:12423 12424|03 05 07 49:12205 12223 12234 12237 12239 12421|03 05 49:12422 12426 12441|03 07:14203|03 07 09:14207 22208|03 07 49:14205|03 09:12203 14213|03 49:12204 12206 12207 12208 12211 12212 12216 12217 12219 12220 12222 12224 12225 12226 12229 12230 12232 12233 12322 1410011 1410012|05:12236 12347 12349 12409|05 07:12202 12215 12235 12403 12410 13401 13402 2210001 2213001 22211 22212 22213 22216 22219 22221 22223 22226 22301 22302 22304 22305 22306 22424|05 07 09:12443 13381 13382|05 07 39:13361|05 07 49:12218 12238 12463 13362 13363 13364|05 43 49:12210|05 49:12213 12342 12427|07:08202 08214 08215 08221 08222 08232 08234 08309 08341 14206 14341 14342 14383 14384 22205 23201 23216 23231 23445 23446 24203 24209 24211 24212 24215 24471 24472 24543 24561 24562|07 49:14201 14204 14208 14210 14301|09:14218|43 49:12100 12221",
    sep1251: "03:08203 08205 08208 08216 08217 08220 08224 08231 08235 08443 08447 08564 11203 11214 11221 11234 11237 11243 11465 12231 12329 13106 13110 13114 13115 13118 13119 13229 14130 14212 14214|03 05 07:12423 12424|03 05 07 49:12205 12223 12234 12237 12239 12421|03 05 49:12422 12426 12441|03 07:14203|03 07 09:14207 22208|03 07 49:14201 14204 14205 14208|03 09:12203 12228 14213|03 49:12204 12206 12207 12208 12211 12212 12216 12217 12219 12220 12222 12224 12225 12226 12229 12230 12232 12233 12322 1410011 1410012|05:12236 12347 12349 12409|05 07:12202 12215 12235 12403 12410 13401 13402 2210001 2213001 22211 22212 22213 22216 22219 22221 22223 22226 22301 22302 22304 22305 22306 22424|05 07 09:12443 13381 13382|05 07 39:13361|05 07 49:12218 12238 12463 13362 13363 13364|05 43 49:12210|05 49:12213 12342 12427|07:08202 08214 08215 08221 08222 08232 08234 08309 08341 14206 14341 14342 14383 14384 22205 23201 23216 23231 23445 23446 24203 24209 24211 24212 24215 24471 24472 24543 24561 24562|07 49:14210 14301|09:14218|43 49:12100 12221",
    sep1521: "03:08203 08205 08216 08220 08224 08231 08235 08443 08447 08564 11203 11214 11221 11234 11237 11243 11465 13114 13115 13119 13120 13229 14212 14214 14321 22203|03 05 07:12403 12423 12424|03 05 07 49:12205 12223 12234 12237 12239 12421 12463|03 05 49:12213 12422 12426 12441|03 07:14342|03 07 09:14203|03 07 49:14207 14208 14210 14301 22205 22208|03 09:08208 08217 12329 13106 13112 13118|03 49:12203 12204 12206 12207 12208 12211 12212 12216 12217 12219 12220 12222 12224 12225 12226 12228 12229 12230 12231 12232 12233 12322 13109 13110 13111 13113 14213 14218 22222 22225|05:12349|05 07:07204 07209 07212 07541 07542 07543 07545 07546 07547 07561 12202 12215 12235 13401 13402 2210001 2213001 22211 22212 22213 22216 22219 22221 22223 22226 22302 22304 22305 22306 22424|05 07 09:12410 12443 13381 22301|05 07 39:13361|05 07 49:12218 12238 13362 13363 13364 13382|05 09:12236|05 43 49:12210|05 49:12342 12347 12409 12427|07:08202 08214 08215 08221 08222 08232 08234 08309 08341 14206 14384 23201 23216 23231 23445 23446 24203 24209 24211 24212 24215 24471 24472 24543 24561 24562|07 09:14341 14383|07 43 49:14201 14204 14205|09:08229 13104 13105 13117|43 49:12100 12221 1410011 1410012 14130|49:13101 13103",
    jun1434: "03 05:08201|03 05 07:07204 08214 08215|05:08212 08216 08223 08225 08226 08233 08236 08302 08310 08364 22209 22214 22222 22224 22225 22325 22461|05 07:07209 07212 07541 07542 07543 07545 07546 07547 07561 08202 08221 08222 08232 08234 08309 08341 12202 12205 12215 12218 12223 12234 12235 12237 12238 12239 12403 12410 12421 12423 12424 12443 12463 13361 13362 13363 13364 2210001 2213001 22205 22208 22211 22212 22213 22216 22219 22221 22223 22226 22301 22302 22304 22305 22306 22424|07:12206 12225 12226 12229 13381 13382 13401 13402 14201 14203 14204 14205 14206 14207 14208 14210 14301 14341 14342 14383 14384 23201 23216 23231 23445 23446 24203 24209 24211 24212 24215 24471 24472 24543 24561 24562",
    jun1441: "03 05:08201|03 05 07:07204 08214 08215|05:08212 08216 08223 08225 08226 08233 08236 08302 08310 08364 22209 22214 22222 22224 22225 22325 22461|05 07:07209 07212 07541 07542 07543 07545 07546 07547 07561 08202 08221 08222 08232 08234 08309 08341 12202 12205 12215 12218 12223 12234 12235 12237 12238 12239 12403 12410 12421 12423 12424 12443 12463 13361 13362 13363 13364 2210001 2213001 22205 22208 22211 22212 22213 22216 22219 22221 22223 22226 22301 22302 22304 22305 22306 22424|07:12206 12225 12226 12229 13381 13382 13401 13402 14201 14203 14204 14205 14206 14207 14208 14210 14301 14341 14342 14383 14384 24203 24209 24211 24212 24215 24471 24472 24543 24561 24562"
  };
  const real = (text: string): Value => ({ weather: Object.fromEntries(text.split("|").flatMap((part) => { const [kinds, cities] = part.split(":"); return cities.split(" ").map((city) => [city.padEnd(7, "0"), kinds]); })) });

  it("値の順に、新着の組の数", () => {
    const table: readonly (readonly [string, readonly Value[], readonly number[]])[] = [
      ["AC02 (4)", [w("43"), w("03"), w("43"), w("43")], [0, 0, 1, 0]], ["無くなって、また出る", [w("05"), {}, w("05")], [0, 0, 1]], ["最初の値が空", [{}, w("05")], [0, 1]],
      ["両方が読めない値をはさむ", [land("49", w("05")), { weather: null, land: null }, land("49", w("05"))], [0, 0, 0]],
      ["土砂災害だけが読めず、古い 39 が出る", [land("29", w("39")), { ...w("39"), land: null }, land("29", w("39"))], [0, 0, 0]], ["同じ所で 09 が出て、戻る", [land("49", w("09")), { ...w("09"), land: "summary" }, land("49", w("09"))], [0, 0, 0]],
      ["気象が要約の間の土砂災害", [{}, land("49", { weather: "summary" }), land("49")], [0, 0, 1]], ["39 → 29 → 全解除 → 49", [w("39"), land("29", w("39")), w("39"), { ...land("49", w("39")), landAt: "12:43" }], [0, 0, 1, 0]],
      ["隠れた府県が戻る（AC02 (5)）", [{ weather: { [A]: "03", [B]: "03" } }, { weather: { [B]: "03" } }, { weather: { [A]: "03", [B]: "03" } }], [0, 0, 1]],
      ["同じ内容版の、読めない値 → 読める値", [w("05"), { weather: null }, { weather: { [A]: "05", [B]: "05" } }], [0, 0, 1]], ["最初の値が読めない", [{ weather: null }, w("05")], [0, 1]], ["訓練だけ", [{}, { drill: { [A]: "33" } }], [0, 0]],
      ["大雨 03 と 33 が同時", [{}, w("03 33")], [0, 1]], ["時刻・名前・「再取得中」だけ", [w("05"), { ...w("05", "12:50"), names: "暴風警報", progress: "running" }], [0, 0]],
      ["全国の報の時刻だけが新しい", [land("49", w("39")), land("49", w("39", "12:50"))], [0, 1]], ["表に無い市町村と、上の層だけの種別", [{}, { weather: { "1399900": "05" }, upper: { "180000": "33" } }, { weather: { "1399900": "05" }, upper: { "180000": "33" } }], [0, 2, 0]],
      ["例外になる値をはさむ", [w("43"), { throws: true }, w("43"), w("33")], [0, 0, 0, 1]], ["AC01 (7) 9 月", [real(REAL.sep1240), real(REAL.sep1251), real(REAL.sep1521)], [0, 4, 79]], ["AC01 (7) 6 月", [real(REAL.jun1434), real(REAL.jun1441)], [0, 0]],
    ];
    for (const [name, values, want] of table) expect([name, play(...values).map((fresh) => fresh.length)]).toEqual([name, want]);
    // 足された種類・上がった種類の組だけ
    expect([play(w("03"), w("03 05"))[1], play(w("03 05"), w("05 33"))[1]]).toEqual([[`warn:${A}:5`], [`warn:${A}:3`]]);
    // やめるのは、比べた組が警報より下になった・無くなった時だけ
    const held = warningArrivals(null, snapshotOf(land("49", w("33")))).seen, gone = (value: Value) => warningArrivals(held, snapshotOf(value)).gone;
    expect([gone(land("09", w("03"))), gone(land("29", w("13"))), gone({ ...w("33"), land: "summary" }), gone({ weather: null, land: {} })]).toEqual([[], [`warn:${A}:3`, `warn:${A}:9`], [], []]);
  });

  // P4-WNA-T05 の 1 列（P4-WNA-AC04 (6)）。値をここの REAL から取るので、この file に置く
  it("12:51:09 の四街道市と 3 市が、行の在るページで明るい", () => {
    const [before, after] = [REAL.sep1240, REAL.sep1251].map((text) => { const shown = snapshotOf(real(text)); return { ...shown, connection: { state: "connected" }, current: { ...shown.current, eew: { wire: { cards: [], composites: [], omitted: 0 } } } } as unknown as DisplayWireSnapshot; });
    const found = warningArrivals(warningArrivals(null, before).seen, after), cities = found.fresh.map((id) => areaName("weatherCity", id.split(":")[1]));
    expect([...cities].sort()).toEqual(["四街道市", "横須賀市", "鎌倉市", "逗子市"].sort());
    let pages: PageState = arrivePages({ left: null, right: { page: 5, seconds: 3, stopped: null }, eew: null, tsunami: null }, found, "warningNews");
    const draw = () => screenFrame({ state: { snapshot: after, unsupported: false, changed: [], detail: null }, nowMs: 0, page: { left: 0, right: pages.right?.page ?? 0 }, stopped: { left: false, right: false }, innerPage: {}, shell: { open: false, raised: [], rightRaised: false, rightCards: true, eew: [], report: [], base: [] }, silent: false, map: null, tsunamiLines: null, lit: (pages.warningNews?.lit ?? []).map(({ id }) => id) });
    const paint = () => { const frame = draw(); pages = settlePages(pages, frame, frame, []); }, lit = () => cities.filter((name) => draw().cards.flatMap((card) => card.rows).some((row) => row.token === "warn-row-lit" && JSON.stringify(row.texts).includes(name ?? "?")));
    paint();
    const first = pages.right?.page ?? -1, count = draw().pageCount.right, seen = new Map<number, number>();
    expect([lit(), first, pages.right?.seconds]).toEqual([["四街道市"], draw().rowPages["warn:1222800:9"], -1]);
    for (let second = 1; second <= 13 + 12 * (count - 1); second++) { pages = nextPages(pages, draw(), new Map()); paint(); if (lit().includes("横須賀市")) seen.set(pages.right?.page ?? -1, lit().length); }
    expect([...seen]).toEqual([[draw().rowPages["warn:1420100:3"], 3]]);
  });
});

// P4-RVA-T01 受入条件（P4-RVA-AC01・AC02・AC05）。見本 16_00_01 → 16_00_02 の列は、電文を通す所の在る river-cards.test.ts（P4-RVA-T02）に置く
describe("P4-RVA-T01 新着の川の組の判定", () => {
  // level の null は段の分からない川。cities が空なら地区の並びを持たない。null の市町村は欠けた地区
  type River = Readonly<{ id?: string; level: number | null; cities?: readonly (string | null)[]; over?: true; lost?: true; op?: string; time?: string; name?: string; torn?: true; rest?: number }>; // rest は省いた地区の数
  type Value = readonly River[] | "summary" | "broken" | "throws";
  const wireOf = ({ id = "a", level, cities = [], over, lost, op = "normal", time = "08:00", name = "川", torn, rest = 0 }: River) => ({ id, op, title: null, time: `2026-06-03T${time}:00+09:00`, k: "flood.event", facts: [["areaName", name]],
    lists: torn ? null : [...[...(level == null ? [] : [level]), ...(level == null || lost ? [null] : [])].map((value) => ({ role: "kinds", label: null, cols: [], facts: [["level", value]], rows: [], omitted: 0 })),
      ...(cities.length + rest === 0 ? [] : [{ role: "inundation", cols: ["prefecture", "city"], facts: [], rows: cities.map((city) => ["1", "地区", "三重県", city]), omitted: rest }])], special: { kind: "floodSeries", ...(over ? { overflow: true } : {}) } });
  function snapshotOf(value: Value): DisplayWireSnapshot {
    if (value === "throws") return null as unknown as DisplayWireSnapshot; // 読み取りの中の例外は、全体を読めない値になる。その外で投げる値
    const own = { operation: "normal", highestSeverity: null, updatedAt: null, unknownCode: {} }, domain = { contentRevision: "1", items: [own], delivery: "full", wire: { items: [] as unknown } };
    return { current: { weatherCurrent: domain, landslide: domain, flood: value === "summary" ? { ...domain, delivery: "summary", items: [{ ...own, highestSeverity: "danger" }] } : { ...domain, wire: { items: value === "broken" ? "字" : value.map(wireOf) } } } } as unknown as DisplayWireSnapshot;
  }
  const word = (group: string): string => { const [, id, ...rest] = JSON.parse(group) as [string, string, ...(string | null)[]]; return id + (rest.length === 0 ? "" : rest[rest.length - 1] ?? "区域不明"); };
  const state = (snapshot: DisplayWireSnapshot): ShellClientState => ({ snapshot, unsupported: false, changed: [], detail: null });
  // 2 つ目の値からの、新着の組・やめる組・設定の枠が閉じるか。枠を見ない列は null
  type Want = readonly [fresh: string, gone: string, closes: boolean | null];
  const S = ["津市", "松阪市"], ALL = "a a津市 a松阪市", a = (level: number | null, cities: readonly (string | null)[] = S, more: Partial<River> = {}): Value => [{ level, cities, ...more }];
  const table: readonly (readonly [string, readonly Value[], readonly Want[]])[] = [
    ["無い → 3", [[], a(3)], [[ALL, "", true]]], ["2 → 3", [a(2), a(3)], [[ALL, "", true]]], ["4 → 5", [a(4), a(5)], [[ALL, "", true]]], ["4 → 3 → 4", [a(4), a(3), a(4)], [["", "", true], [ALL, "", true]]],
    ["4 → 3 と同時に市町村", [a(4, ["津市"]), a(3)], [["a松阪市", "", true]]], ["5 → 4 と同時に氾濫発生", [a(5), a(4, S, { over: true })], [["a氾濫発生", "", true]]], ["5 のまま氾濫発生", [a(5), a(5, S, { over: true })], [["a氾濫発生", "", true]]],
    ["3 のまま市町村", [a(3), a(3, [...S, "伊勢市"])], [["a伊勢市", "", true]]], ["3 のまま区域不明。2 つ目は同じ組", [a(3), a(3, [...S, null]), a(3, [...S, null, null])], [["a区域不明", "", true], ["", "", false]]],
    ["3 のままレベル不明", [a(3), a(3, S, { lost: true })], [["aレベル不明", "", true]]], ["4 → 不明 → 4", [a(4), a(null), a(4)], [["a aレベル不明 a津市 a松阪市", "", true], ["", "aレベル不明", true]]], ["不明 → 5", [a(null), a(5)], [[ALL, "aレベル不明", true]]],
    ["時刻と名前だけ", [a(4), a(4, S, { time: "08:20", name: "別の字" })], [["", "", false]]], ["市町村が減る", [a(4), a(4, ["津市"])], [["", "a松阪市", false]]],
    ["5 → 2 → 5", [a(5), a(2), a(5)], [["", ALL, false], [ALL, "", true]]], ["解除", [a(5), []], [["", ALL, false]]],
    ["最初が要約", ["summary", a(4)], [[ALL, "", true]]], ["最初が読めない", ["broken", a(4)], [[ALL, "", true]]],
    ["読めない値をはさむ", [a(4), "broken", a(4)], [["", "", false], ["", "", true]]], ["読めない値の後に 5", [a(4), "broken", a(5)], [["", "", false], [ALL, "", true]]],
    ["要約をはさむ", [a(4), "summary", a(4)], [["", "", true], ["", "", true]]], ["要約の後に 5", [a(4), "summary", a(5)], [["", "", true], [ALL, "", true]]],
    ["市町村が消えて 3 で戻る", [a(4), a(4, []), a(3)], [["", "", false], ["", "", true]]], ["1 つ多く戻る", [a(4), a(4, []), a(3, [...S, "度会町"])], [["", "", false], ["a度会町", "", true]]], ["5 で戻る", [a(4), a(4, []), a(5)], [["", "", false], [ALL, "", true]]],
    ["市町村の無い 5 をはさむ", [a(4), a(5, []), a(5)], [["a", "", true], ["", "", true]]], ["最初に市町村が無い", [a(4, []), a(4)], [["a津市 a松阪市", "", true]]],
    ["省いた地区の数だけの川", [[], a(4, [], { rest: 12 }), a(5, [], { rest: 12 }), a(5)], [["a", "", true], ["a", "", true], ["a津市 a松阪市", "", true]]],
    ["市町村の無い川の解除と出直し", [a(4, []), [], a(4, []), a(4)], [["", "a", false], ["a", "", true], ["a津市 a松阪市", "", true]]], ["残した市町村も、解除でやめる", [a(4), a(4, []), []], [["", "", false], ["", ALL, false]]],
    ["片方だけ読めない", [[{ level: 4, cities: S }, { id: "b", level: 3, cities: ["亀山市"] }], [{ level: 4, torn: true }, { id: "b", level: 4, cities: ["亀山市"] }], [{ level: 4, cities: S }, { id: "b", level: 4, cities: ["亀山市"] }]], [["b b亀山市", ALL, true], [ALL, "", true]]],
    ["訓練の川", [a(4), [{ level: 4, cities: S }, { id: "t", op: "training", level: 5, cities: S }]], [["", "", true]]],
    ["例外になる値をはさむ", [a(4), "throws", a(4), "throws", a(5)], [["", "", null], ["", "", null], ["", "", null], [ALL, "", null]]],
  ];
  it.each(table)("%s", (_, values, want) => {
    let { seen, ...first } = riverArrivals(null, snapshotOf(values[0]));
    expect(first).toEqual({ fresh: [], gone: [] });
    const text = (groups: readonly string[]) => groups.map(word).sort().join(" "), sorted = (words: string) => words.split(" ").sort().join(" ");
    const found = values.slice(1).map((value, i) => { const next = riverArrivals(seen, snapshotOf(value)); seen = next.seen; return [text(next.fresh), text(next.gone), want[i][2] == null ? null : addsWarning(state(snapshotOf(values[i])), state(snapshotOf(value)))]; });
    expect(found).toEqual(want.map(([fresh, gone, closes]) => [sorted(fresh), sorted(gone), closes]));
    // 新着が在れば枠は閉じる（P4-RVA-AC05 (2)）
    expect(found.filter(([fresh, , closes]) => fresh !== "" && closes === false)).toEqual([]);
  });
});
