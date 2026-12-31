import { describe, expect, it } from "vitest";

import type { ShellClientState } from "../../contracts/p4-display-shell.types";
import { arrivals } from "../../src/display/screen/arrivals";
import { acceptSnapshot } from "../../src/display/screen/client";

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
