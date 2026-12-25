import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Interface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HostStatus } from "../../contracts/p3-cli-repl.types";
import { runRepl } from "../../src/cli/repl";
import type { RuntimeMirror } from "../../src/runtime/shared-runtime";
import { createRenderer, width } from "../../src/terminal/format";
import { createTerminalOutput } from "../../src/terminal/output";
import { world } from "./prompt-fixture";
import { at, inputDoneOf, reportOf } from "./terminal-fixture";

// 繋ぎ始め（○ の形）にして、回線の印の 1 秒ごとの入れ替え（Q-TO8-PULSE）で字が変わらないようにする（この試験は現況の字の戻りを見る）。
const STATUS: HostStatus = { connection: "connecting", socketId: 1, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0,
  lastLossFrameWallMs: null, display: null, classifications: null };
const WARNING_TEXT = "南海トラフ地震臨時情報（巨大地震警戒）", ADVISORY_TEXT = "南海トラフ地震臨時情報（巨大地震注意）";
const stdoutColumns = Object.getOwnPropertyDescriptor(process.stdout, "columns"), stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const put = (key: "columns" | "isTTY", value: number | boolean) => { Object.defineProperty(process.stdout, key, { value, configurable: true, writable: true }); };
const restore = (key: "columns" | "isTTY", saved: PropertyDescriptor | undefined) => {
  if (saved == null) Reflect.deleteProperty(process.stdout, key); else Object.defineProperty(process.stdout, key, saved);
};
beforeEach(() => { put("columns", 56); put("isTTY", true); vi.stubEnv("NO_COLOR", "1"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); restore("columns", stdoutColumns); restore("isTTY", stdoutTty); });

// 字の違う 2 つの現況。56 桁では時計が外れるので、字は時刻で変わらない。
async function mirrors(): Promise<readonly [advisory: RuntimeMirror, warning: RuntimeMirror]> {
  const w = await world();
  await w.send("selected_xml/74_01_04_200512_VYSE50");
  const warning = w.mirror(), { view } = warning["U-N"];
  await w.close();
  if (view.unit !== "U-N" || view.currents[0].line !== "nankai") throw new Error("nankai");
  return [{ ...warning, "U-N": { ...warning["U-N"], view: { ...view, currents: [{ ...view.currents[0], status: "megaquakeAdvisory" }] } } }, warning];
}

describe("P3-TP-T12 受入条件 見送った書き直し", () => {
  it("待機する writer の間に積んだ字が画面に出た後、字が前の字へ戻っても次の 1 秒で書き直す", async () => {
    const [advisory, warning] = await mirrors();
    const before = `FlEq [○ ${ADVISORY_TEXT}]> `, shown = `FlEq [○ ${WARNING_TEXT}]> `;
    vi.useFakeTimers();
    const renderer = createRenderer(0), waiting: (() => void)[] = [];
    let screen = "";
    const output = createTerminalOutput({ tipInterval: 0, clock: () => ({ wallTimeMs: Date.now(), monotonicMs: Date.now() }),
      write: (batch, done) => { const text = renderer.render(batch); waiting.push(() => { screen += text; done(); }); } });
    const release = () => { while (waiting.length > 0) waiting.shift()!(); };
    output.sink.mirror(advisory);
    output.attach({ status: () => STATUS });
    const host = { displayPort: null, stop: vi.fn(), reconnect: () => "connected" as const, closeDisplay: async () => "notOpen" as const, status: () => STATUS,
      openDisplay: async () => ({ kind: "opened" as const, port: 7789 }) };
    const repl = runRepl({ host, settings: { notify: {}, sound: true, mute: null, version: 0 }, savedMute: undefined, displayPort: 7789,
      clock: () => ({ wallTimeMs: Date.now(), monotonicMs: Date.now() }), onClose: () => {}, terminal: output, control: output.control, drained: output.drained,
      initial: { summaryMinutes: 0, tipMinutes: 0, clock: "clock", eewLog: false, eewLogFields: {} } });
    release();
    expect(screen).toContain(before);
    // 書き出しの待ちの間に字が変わり、書き直しは見送られる。電文の後の入力の行が、その字を画面に書く。
    output.line("待ちの行");
    output.sink.mirror(warning);
    vi.advanceTimersByTime(1_000);
    expect(screen).not.toContain(shown);
    output.sink.inputDone(inputDoneOf("report", reportOf("32-39_11_02_250206_VTSE41.xml", "U-T")));
    release();
    expect(screen.lastIndexOf(shown)).toBeGreaterThan(screen.lastIndexOf(before));
    // 字が前の字へ戻る。written と同じ字でも、画面の字は違う。
    output.sink.mirror(advisory);
    vi.advanceTimersByTime(1_000);
    release();
    expect(screen.lastIndexOf(before)).toBeGreaterThan(screen.lastIndexOf(shown));
    repl.close();
    await output.close();
  });
});

// 出た字を端末の画面にする: readline の使う制御の列（CSI の G・A・B・C・D・J・K）と改行・折り返しだけを読む。全角は 2 つの升（後ろは空）。
function screenOf(columns: number) {
  const rows: string[][] = [[]];
  let row = 0, col = 0;
  return {
    write(text: string) {
      for (const [char, count, code] of text.matchAll(/\x1b\[(\d*)([A-Z])|[\s\S]/gu)) {
        const by = count === "" || count == null ? 1 : Number(count);
        if (code === "G") col = by - 1;
        else if (code === "A") row = Math.max(0, row - by);
        else if (code === "B") row += by;
        else if (code === "C") col += by;
        else if (code === "D") col = Math.max(0, col - by);
        else if (code === "K") rows[row].length = Math.min(rows[row].length, col);
        else if (code === "J") { rows.length = row + 1; rows[row].length = Math.min(rows[row].length, col); }
        else if (code != null) throw new Error(`CSI ${code}`);
        else if (char === "\r") col = 0;
        else if (char === "\n") { row += 1; col = 0; }
        else {
          if (col + width(char) > columns) { row += 1; col = 0; }
          rows[row] ??= [];
          while (rows[row].length < col) rows[row].push(" ");
          rows[row].splice(col, width(char), char, ...width(char) === 2 ? [""] : []);
          col += width(char);
        }
        rows[row] ??= [];
      }
    },
    lines: () => rows.map((cells) => cells.join("")),
    cursor: () => ({ row, col }),
  };
}

// P4-OSS-T06（P4-OSS-AC01 (5)・AC10）: 本物の readline・端末の出力・runRepl。端末は毎秒 .000、REPL は毎秒 .500 に読む。
describe("P4-OSS-T06 受入条件 停止と打ちかけの入力の行", () => {
  const STOPPED = "FlEq [21:12:00 から 緊急処理停止]> ", BEFORE = "FlEq [● 21:11:58]> ";
  let tmp = "";
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "fleq-oss-")); vi.stubEnv("XDG_CONFIG_HOME", tmp); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });
  // 保存の file の読みは本物の I/O なので setImmediate は差し替えない。
  function start(connection: HostStatus["connection"] = "connected") {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(at(21, 11, 58));
    const renderer = createRenderer(0), waiting: (() => void)[] = [], screen = screenOf(56), shown = { raw: "", held: false };
    let status: HostStatus = { ...STATUS, connection }, readline: Interface | null = null, opened = () => {};
    const clock = () => ({ wallTimeMs: Date.now(), monotonicMs: Date.now() });
    // 既定は本物の通知と音（osascript・afplay）なので、呼ばない物を渡す。
    const output = createTerminalOutput({ tipInterval: 0, clock, notify: async () => {}, sound: async () => {}, write: (batch, done) => {
      const text = renderer.render(batch);
      shown.raw += text;
      screen.write(text);
      if (shown.held) waiting.push(done); else done();
    } });
    output.attach({ status: () => status });
    vi.advanceTimersByTime(500);
    const host = { displayPort: null, stop: vi.fn(), reconnect: () => "connected" as const, closeDisplay: async () => "notOpen" as const, status: () => status,
      openDisplay: () => new Promise<{ kind: "opened"; port: number }>((done) => { opened = () => done({ kind: "opened", port: 7789 }); }) };
    const repl = runRepl({ host, settings: { notify: {}, sound: true, mute: null, version: 0 }, savedMute: undefined, displayPort: 7789, clock, onClose: () => {},
      terminal: { output: output.output, line: output.line, bind: (next) => { readline = next; output.bind(next); } }, control: output.control, drained: output.drained,
      initial: { summaryMinutes: 0, tipMinutes: 0, clock: "clock", eewLog: false, eewLogFields: {} } });
    return { output, repl, screen, shown,
      type: (text: string) => { readline!.write(text); }, left: () => { readline!.write(null, { name: "left" }); },
      stop: () => { status = { ...status, ownerFaults: [{ place: "urgent", kind: "stopped", fromWallMs: at(21, 12, 0) }] }; }, open: () => opened(),
      faults: (ownerFaults: HostStatus["ownerFaults"]) => { status = { ...status, ownerFaults }; },
      release: () => { shown.held = false; while (waiting.length > 0) waiting.shift()!(); },
      // 端末の最後の行と、その行の中のカーソルの桁（最後の行に無ければ null）。
      last: () => { const lines = screen.lines(), { row, col } = screen.cursor(); return [lines.at(-1), row === lines.length - 1 ? col : null]; },
      settle: async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); },
      end: async () => { repl.close(); await repl.idle(); await output.close(); } };
  }
  // 停止の字が入力の行に出てから、壊れた設定ファイルで始める。
  function stopped() {
    mkdirSync(join(tmp, "fleq-next"), { recursive: true });
    writeFileSync(join(tmp, "fleq-next", "config.json"), "{");
    const t = start();
    t.stop();
    vi.advanceTimersByTime(1_500);
    return t;
  }
  const times = (raw: string, text: string) => raw.split(text).length - 1;
  const failure = () => `  設定ファイル ${join(tmp, "fleq-next", "config.json")} を読めないので、この変更は保存しません（今の実行には効いています）\n`;

  it("(a) 打ちかけの間に止まると、停止の字とカーソルの位置のまま 1 回だけ書き直し、その後の字の変化では書き直さない", async () => {
    const w = await world();
    await w.send("32-39_11_02_250206_VTSE41");
    const tsunami = w.mirror();
    await w.close();
    const t = start();
    t.type("ab");
    t.left();
    expect(t.last()).toEqual([`${BEFORE}ab`, width(BEFORE) + 1]);
    // 端末が host を読んだ直後に止まる。REPL の次の回は、まだ時計の字で迎える。
    vi.advanceTimersByTime(1_500);
    t.stop();
    const typed = t.shown.raw;
    vi.advanceTimersByTime(500);
    expect([t.output.control.promptLabel("clock"), t.shown.raw]).toEqual(["FlEq [● 21:12:00]> ", typed]);
    vi.advanceTimersByTime(2_500);
    expect([t.screen.lines(), t.last()]).toEqual([[`${STOPPED}ab`], [`${STOPPED}ab`, width(STOPPED) + 1]]);
    expect(times(t.shown.raw, STOPPED)).toBe(1);
    const once = t.shown.raw;
    t.output.sink.mirror(tsunami);
    expect(t.output.control.promptLabel("clock")).toContain("大津波警報");
    vi.advanceTimersByTime(10_000);
    expect(t.shown.raw).toBe(once);
    t.type("X");
    const [line, col] = t.last();
    expect(line).toMatch(/\]> aXb$/);
    expect(col).toBe(width(String(line)) - 1);
    await t.end();
  });

  it("(b) 書き出しを止めている間に止まると、戻した後に 1 回書き直す", async () => {
    const t = start();
    t.type("ab");
    t.left();
    t.shown.held = true;
    t.type("c");
    t.stop();
    const queued = t.output.held();
    vi.advanceTimersByTime(3_000);
    expect(t.output.held()).toBe(queued);
    t.release();
    vi.advanceTimersByTime(1_000);
    expect([t.screen.lines(), t.last()]).toEqual([[`${STOPPED}acb`], [`${STOPPED}acb`, width(STOPPED) + 2]]);
    expect(times(t.shown.raw, STOPPED)).toBe(1);
    const once = t.shown.raw;
    vi.advanceTimersByTime(3_000);
    expect(t.shown.raw).toBe(once);
    await t.end();
  });

  it("(c) 停止なしで、返事を待つ間に打った字の続きに、返事の後の字が入る", async () => {
    const t = start();
    t.type("display on\n");
    await t.settle();
    t.type("help ");
    t.open();
    await t.settle();
    expect(t.last()).toEqual([`${BEFORE}help `, width(BEFORE) + 5]);
    t.type("quit ");
    expect(t.last()).toEqual([`${BEFORE}help quit `, width(BEFORE) + 10]);
    await t.end();
  });

  it("(d) 返事を待つ間に止まると、返事まで入力の行を書かず、返事の行の後に停止の字と打ちかけが出る", async () => {
    const t = start();
    t.type("display on\n");
    await t.settle();
    t.type("help ");
    t.stop();
    const waiting = t.shown.raw;
    vi.advanceTimersByTime(3_000);
    expect(t.shown.raw).toBe(waiting);
    t.open();
    await t.settle();
    expect(t.screen.lines().at(-2)).toContain("情報ディスプレイを起動しました (ポート 7789)");
    expect(t.last()).toEqual([`${STOPPED}help `, width(STOPPED) + 5]);
    t.type("quit ");
    expect(t.last()).toEqual([`${STOPPED}help quit `, width(STOPPED) + 10]);
    await t.end();
  });

  it("(e) 打ちかけが空なら、設定の保存の失敗の 1 行の後に停止の字の入力の行が出る", async () => {
    const t = stopped();
    t.type("sound off\n");
    await t.settle();
    await t.repl.idle();
    expect(t.last()).toEqual([STOPPED, width(STOPPED)]);
    expect(`${t.screen.lines().slice(0, -1).join("")}\n`.endsWith(failure())).toBe(true);
    await t.end();
  });

  it("(e) 打ちかけの途中なら、失敗の 1 行だけが出て、次の字は元の位置に入る", async () => {
    const t = stopped();
    t.type("sound off\n");
    await t.settle();
    t.type("ab");
    t.left();
    const typed = t.shown.raw;
    await t.repl.idle();
    expect(t.shown.raw).toBe(`${typed}${failure()}`);
    t.type("X");
    expect(t.last()).toEqual([`${STOPPED}aXb`, width(STOPPED) + 2]);
    expect(t.screen.lines().join("")).toContain("（今の実行には効いています）");
    await t.end();
  });

  it("(e) 別の command が走っている間・REPL を閉じた後・標準出力が端末でない時は、失敗のための入力の行が出ない", async () => {
    const running = stopped();
    running.type("sound off\n");
    running.type("display on\n");
    await running.settle();
    const before = running.shown.raw;
    await running.repl.idle();
    expect(running.shown.raw).toBe(`${before}${failure()}`);
    running.open();
    await running.settle();
    expect(running.last()).toEqual([STOPPED, width(STOPPED)]);
    await running.end();

    const closing = stopped();
    closing.type("sound off\n");
    await closing.settle();
    closing.repl.close();
    const closed = closing.shown.raw;
    expect(await closing.repl.idle()).toContain("最後の変更を保存できませんでした");
    expect(closing.shown.raw).toBe(closed);
    await closing.output.close();

    put("isTTY", false);
    const pipe = stopped();
    pipe.type("sound off\n");
    await pipe.settle();
    await pipe.repl.idle();
    expect(pipe.shown.raw.endsWith(failure())).toBe(true);
    await pipe.end();
  });

  // P4-OSS-T04 実不具合（構造的欠陥台帳 204 の続き、P4-OSS-AC01 (3)）: 本物の REPL を繋いだ列。
  it.each(["", "ab"])("P4-OSS-T04 書き出しが詰まる間に書いた停止の入力の行が列から落ちても、戻った後に 1 回書き直す（打ちかけ「%s」）", async (draft) => {
    const t = start();
    vi.advanceTimersByTime(500);
    // 21:11:59.5 の時計の書き直しが詰まり、21:12:00 に止まり、端末が停止を読んだ後に status を打つ。
    t.shown.held = true;
    vi.advanceTimersByTime(1_000);
    t.stop();
    vi.advanceTimersByTime(2_000);
    t.type("status\n");
    await t.settle();
    t.output.line("a".repeat(600 * 1024));
    t.output.line("b".repeat(600 * 1024));
    if (draft !== "") t.type(draft);
    t.release();
    // 場面の確かめ: 返事も停止の入力の行も落ちて、一度も画面に出ていない。
    expect([t.shown.raw.includes("件の表示を省きました"), t.shown.raw.includes("緊急地震速報などの処理"), times(t.shown.raw, STOPPED)]).toEqual([true, false, 0]);
    vi.advanceTimersByTime(10_000);
    expect([t.last(), times(t.shown.raw, STOPPED)]).toEqual([[`${STOPPED}${draft}`, width(STOPPED) + draft.length], 1]);
    await t.end();
  });

  // P4-RF-T08 受入条件・実不具合（P4-RF-AC05 (7)、構造的欠陥台帳 236）: 打ちかけの間も、出す停止・無応答が替わるたびに 1 回書き直す。
  const at12 = at(21, 12, 0), URGENT_HUNG = "FlEq [21:12:00 から 緊急無応答]> ", QUAKE = "FlEq [21:12:00 から 地震処理停止]> ";
  it("P4-RF-T08 地震の停止・緊急の停止・無応答・戻りのそれぞれで 1 回だけ書き直し、打ちかけの字とカーソルが残る", async () => {
    const t = start();
    t.type("ab");
    t.left();
    // 替わってから 10 秒進め、書き直した回数と最後の行とカーソルを見る。
    const step = (faults: HostStatus["ownerFaults"], label: string) => {
      const before = t.shown.raw.length;
      t.faults(faults);
      vi.advanceTimersByTime(10_000);
      expect([times(t.shown.raw.slice(before), "FlEq ["), t.last()]).toEqual([1, [`${label}ab`, width(label) + 1]]);
    };
    vi.advanceTimersByTime(1_500);
    step([{ place: "seismic", kind: "stopped", fromWallMs: at12 }], QUAKE);
    step([{ place: "urgent", kind: "stopped", fromWallMs: at12 }, { place: "seismic", kind: "stopped", fromWallMs: at12 }], STOPPED);
    await t.end();
    const hung = start();
    hung.type("ab");
    hung.left();
    hung.faults([{ place: "urgent", kind: "unresponsive", fromWallMs: at12 }]);
    vi.advanceTimersByTime(10_000);
    expect([times(hung.shown.raw, URGENT_HUNG), hung.last()]).toEqual([1, [`${URGENT_HUNG}ab`, width(URGENT_HUNG) + 1]]);
    const before = hung.shown.raw.length;
    hung.faults([]);
    vi.advanceTimersByTime(10_000);
    expect(times(hung.shown.raw.slice(before), "FlEq [")).toBe(1);
    const [line, col] = hung.last();
    expect(line).toMatch(/^FlEq \[[●○] 21:12:\d\d\]> ab$/);
    expect(col).toBe(width(BEFORE) + 1);
    await hung.end();
  });

  it("P4-RF-T08 書き出しが詰まっている間に無応答から戻ると、流れた後に 1 回書き直す", async () => {
    const t = start();
    t.faults([{ place: "urgent", kind: "unresponsive", fromWallMs: at12 }]);
    vi.advanceTimersByTime(2_000);
    expect(t.last()).toEqual([URGENT_HUNG, width(URGENT_HUNG)]);
    t.shown.held = true;
    t.type("status\n");
    await t.settle();
    t.faults([]);
    vi.advanceTimersByTime(2_000);
    // 戻った後の字を、流れない列に 1 回積む（返事の後の入力の行）。
    t.type("status\n");
    await t.settle();
    t.output.line("a".repeat(600 * 1024));
    t.output.line("b".repeat(600 * 1024));
    t.type("ab");
    t.release();
    expect(t.shown.raw).toContain("件の表示を省きました");
    const before = t.shown.raw.length;
    vi.advanceTimersByTime(10_000);
    expect(times(t.shown.raw.slice(before), "FlEq [")).toBe(1);
    expect(t.last()[0]).toMatch(/^FlEq \[[●○] 21:12:\d\d\]> ab$/);
    await t.end();
  });

  it("P4-RF-T08 書き出しが詰まっている間に無応答が出て戻っても、戻りの帯が書いた「緊急無応答」の行を、流れた後に 1 回書き直す", async () => {
    const t = start();
    t.type("ab");
    vi.advanceTimersByTime(500);
    t.shown.held = true;
    t.output.line("待ちの行");
    t.faults([{ place: "urgent", kind: "unresponsive", fromWallMs: at12 }]);
    t.output.sink.ownerNotice({ place: "urgent", kind: "unresponsive", fromWallMs: at12 });
    vi.advanceTimersByTime(2_000);
    t.faults([]);
    t.output.sink.ownerNotice({ place: "urgent", kind: "responded", fromWallMs: at12, toWallMs: at(21, 13, 30) });
    vi.advanceTimersByTime(2_000);
    t.release();
    // 場面の確かめ: 戻りの帯の後の行は、帯を積んだ時の「緊急無応答」。
    expect([t.shown.raw.includes("処理の応答が戻りました"), t.last()[0]]).toEqual([true, `${URGENT_HUNG}ab`]);
    const before = t.shown.raw.length;
    vi.advanceTimersByTime(10_000);
    expect(times(t.shown.raw.slice(before), "FlEq [")).toBe(1);
    expect(t.last()[0]).toMatch(/^FlEq \[[●○] 21:12:\d\d\]> ab$/);
    await t.end();
  });

  it("P4-RF-T08 区域の名前に「停止」が入る津波の報の字を書いた後でも、緊急の停止で 1 回書き直し、その報の字では書き直さない", async () => {
    const w = await world();
    await w.send("32-39_11_02_250206_VTSE41", (xml: string) => xml.replaceAll("<Name>岩手県</Name>", "<Name>停止県</Name>"));
    const tsunami = w.mirror();
    await w.close();
    const t = start();
    t.output.sink.mirror(tsunami);
    vi.advanceTimersByTime(20_000);
    expect(t.shown.raw).toContain("大津波警報 停止県");
    t.type("ab");
    const typed = t.shown.raw.length;
    vi.advanceTimersByTime(20_000);
    expect(t.shown.raw.length).toBe(typed);
    t.stop();
    vi.advanceTimersByTime(20_000);
    expect(times(t.shown.raw.slice(typed), "緊急処理停止")).toBe(1);
    expect(String(t.last()[0])).toMatch(/^FlEq \[緊急処理停止 大津波警報 .*\]> ab$/);
    await t.end();
  });

  it("P4-OSS-T04 停止なしでは、詰まる間に書いた入力の行を、戻った後に書き直さない", async () => {
    const t = start("connecting"), label = "FlEq [○ --:--:--]> ";
    t.shown.held = true;
    t.type("status\n");
    await t.settle();
    t.release();
    expect(t.last()).toEqual([label, width(label)]);
    const released = t.shown.raw;
    vi.advanceTimersByTime(3_000);
    expect(t.shown.raw).toBe(released);
    await t.end();
  });
});
