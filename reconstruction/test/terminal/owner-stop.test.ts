import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { HostStatus } from "../../contracts/p3-cli-repl.types";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { createRenderer, width } from "../../src/terminal/format";
import { createTerminalOutput } from "../../src/terminal/output";
import { at, harness } from "./terminal-fixture";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(21, 12, 0)); });
afterEach(() => { vi.useRealTimers(); });

const until = (ms: number) => { vi.advanceTimersByTime(ms - Date.now()); };
const TITLE = "緊急地震速報などの処理が止まりました";
const BAND = [`━ ${TITLE} ${"━".repeat(80 - width(TITLE) - 3)}`, "21:12:00 から、緊急地震速報・津波・南海トラフ・火山の情報を処理していません。",
  "FlEq を起動し直してください。", "━".repeat(80)];
const WAV = "reconstruction/assets/sounds/weather-warning.wav";

// P3-OSN-T02 受入（P3-OSN-AC02 (1)〜(3)）: 帯はいつも出し、desktop と音は mute（条件に eew の無いもの）と sound off で止める。
it("P3-OSN-T02 acceptance / AC02: the owner-stop band always, desktop and sound once unless muted without an eew rule, sound off keeps only the desktop", async () => {
  const stopped = async (mute: NotificationSettings["mute"], sound: boolean) => {
    const sounds: string[] = [];
    const h = harness({ notification: { notify: {}, sound, mute, version: 0 }, sound: async (asset) => { sounds.push(asset); } });
    h.output.sink.ownerNotice({ place: "urgent", kind: "stopped", fromWallMs: at(21, 12, 0) });
    until(at(21, 12, 1));
    await h.output.close();
    return { lines: h.lines, notices: h.notices, sounds };
  };
  const loud = await stopped(null, true);
  expect(loud).toEqual({ lines: BAND, notices: ["緊急地震速報などの処理が止まりました。FlEq を起動し直してください。"], sounds: [WAV] });
  expect(await stopped({ endsAtMonotonicMs: null, until: null, rules: [] }, true)).toEqual({ lines: BAND, notices: [], sounds: [] });
  const eewRule = await stopped({ endsAtMonotonicMs: null, until: null, rules: [{ category: "eew", level: "warning" }] }, true);
  expect([eewRule.notices.length, eewRule.sounds.length]).toEqual([1, 1]);
  const soundOff = await stopped(null, false);
  expect([soundOff.notices.length, soundOff.sounds.length]).toEqual([1, 0]);
});

// P4-OSS-T04 実不具合（構造的欠陥台帳 204、P4-OSS-AC01）: 停止の帯が列の上限で落ちても、入力の行には停止が出続ける。
it("P4-OSS-T04 regression / P4-OSS-AC01: the prompt keeps the stop even when the queue limit drops the band", async () => {
  const settings: NotificationSettings = { notify: {}, sound: true, mute: { endsAtMonotonicMs: null, until: null, rules: [] }, version: 0 };
  const renderer = createRenderer(0), waiting: (() => void)[] = [];
  let shown = "", held = true;
  let status: HostStatus = { connection: "connected", socketId: 1, failedAttempts: 0, lastFailure: null, lastFrameWallMs: null, lostConnections: 0,
    lastLossFrameWallMs: null, display: null, classifications: null };
  const output = createTerminalOutput({ tipInterval: 0, clock: () => ({ wallTimeMs: Date.now(), monotonicMs: Date.now() }), notification: settings,
    write: (batch, done) => { shown += renderer.render(batch); if (held) waiting.push(done); else done(); } });
  output.attach({ status: () => status });
  // 先の 1 行の書き出しを終わらせないので、帯は列で待つ。
  output.line("先の行");
  output.sink.ownerNotice({ place: "urgent", kind: "stopped", fromWallMs: at(21, 12, 0) });
  status = { ...status, ownerFaults: [{ place: "urgent", kind: "stopped", fromWallMs: at(21, 12, 0) }] };
  output.line("a".repeat(600 * 1024));
  output.line("b".repeat(600 * 1024));
  held = false;
  waiting.shift()!();
  expect([shown.includes(TITLE), shown.includes("2 件の表示を省きました")]).toEqual([false, true]);
  until(at(21, 12, 1));
  expect(output.control.promptLabel("clock")).toBe("FlEq [21:12:00 から 緊急処理停止・ミュート中]> ");
  settings.mute = null;
  expect(output.control.promptLabel("clock")).toBe("FlEq [21:12:00 から 緊急処理停止]> ");
  await output.close();
});
