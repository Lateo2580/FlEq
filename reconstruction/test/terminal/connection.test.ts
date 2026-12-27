import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotificationSettings } from "../../src/cli/notification-gate";
import { notificationSettingsFrom } from "../../src/cli/repl";
import { checkSettings } from "../../src/cli/settings";
import { width } from "../../src/terminal/format";
import { world } from "./prompt-fixture";
import { at, harness } from "./terminal-fixture";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(21, 3, 0)); });
afterEach(() => { vi.useRealTimers(); });

const RULE = "━".repeat(80);
const lostBand = (time: string): string => `━ 回線が切れました ${"━".repeat(80 - 16 - 6 - 8)} ${time} ━`;
// 時刻 ms まで 1 秒ごとの読みを進める（読みは attach の時刻から 1 秒ごと）。
const AUTH_REJECTED = "dmdata.jp が API キーを受け付けなかったため、受信を止めています。retry と打つと、もう 1 度試します。キーを変えた時は、fleq config set apiKey <key> で設定して、FlEq を起動し直してください。";
const until = (ms: number) => { vi.advanceTimersByTime(ms - Date.now()); };

describe("P3-TO-T10 回線（spec §6.1、AC10）", () => {
  it("切れた行・戻った行・通知を出し、30 分で 3 回目は「回線が不安定です」、その後は 30 分繋がるまで通知しない", async () => {
    const h = harness();
    h.attach();
    until(at(21, 3, 39));
    h.set({ connection: "disconnected", lostConnections: 1, lastLossFrameWallMs: at(21, 3, 12), lastFrameWallMs: at(21, 3, 12) });
    until(at(21, 3, 40));
    expect(h.lines).toEqual([lostBand("21:03:40"), "21:03:12 から受信できていません。自動で繋ぎ直しています。", RULE]);
    expect(h.notices).toEqual(["回線が切れました（21:03:12 から受信できていません）"]);
    until(at(21, 6, 1));
    h.set({ connection: "connected", lastFrameWallMs: at(21, 6, 1) });
    until(at(21, 6, 2));
    // 戻った 3 行（作者裁定 2026-11-03）。
    expect(h.lines.slice(3)).toEqual([`━ 回線が戻りました ${"━".repeat(80 - 16 - 3)}`, "21:03:12 から 21:06:02 まで（2 分 50 秒）受信できていませんでした", RULE]);

    // 2 回目と 3 回目（30 分の中）。3 回目の通知はまとめの文。
    for (const [minute, count] of [[10, 2], [15, 3]] as const) {
      h.set({ connection: "disconnected", lostConnections: count, lastLossFrameWallMs: at(21, minute, 0) });
      until(at(21, minute, 5));
      h.set({ connection: "connected" });
      until(at(21, minute, 10));
    }
    expect(h.notices.slice(1)).toEqual(["回線が切れました（21:10:00 から受信できていません）", "回線が不安定です（30 分で 3 回切れました）"]);
    // 29 分の中の 4 回目は通知なし、端末の行はあり。
    h.set({ connection: "disconnected", lostConnections: 4, lastLossFrameWallMs: at(21, 40, 0) });
    until(at(21, 40, 5));
    expect(h.notices).toHaveLength(3);
    expect(h.lines.at(-2)).toBe("21:40:00 から受信できていません。自動で繋ぎ直しています。");
    // 30 分続けて繋がった後の切断は、また通知する。
    h.set({ connection: "connected" });
    until(at(22, 10, 10));
    h.set({ connection: "disconnected", lostConnections: 5, lastLossFrameWallMs: at(22, 10, 10) });
    until(at(22, 10, 15));
    expect(h.notices.slice(3)).toEqual(["回線が切れました（22:10:10 から受信できていません）"]);
    await h.output.close();
  });

  it("読みの間に切れて retry で繋がり直しても、時刻は切断の時点で固めた最後の受信", async () => {
    const h = harness();
    h.attach();
    until(at(21, 3, 12));
    // 読みの直後に切断（21:03:12 で固まる）→ 次の読みの前に繋がり直して lastFrameWallMs が進む。
    h.set({ lostConnections: 1, lastLossFrameWallMs: at(21, 3, 12), lastFrameWallMs: at(21, 3, 13) });
    until(at(21, 3, 13));
    expect(h.lines.slice(0, 3)).toEqual([lostBand("21:03:13"), "21:03:12 から受信できていません。自動で繋ぎ直しています。", RULE]);
    expect(h.notices).toEqual(["回線が切れました（21:03:12 から受信できていません）"]);
    await h.output.close();
  });

  it("分野 connection の key が無い間は通知し、mute の間は rules の有無によらず通知しない", async () => {
    const settings: NotificationSettings = { notify: {}, sound: true, mute: null, version: 0 };
    const h = harness({ notification: settings });
    h.attach();
    const lose = (count: number, minute: number) => {
      h.set({ connection: "disconnected", lostConnections: count, lastLossFrameWallMs: at(21, minute, 0) });
      until(at(21, minute, 5));
      h.set({ connection: "connected" });
      until(at(21, minute, 10));
    };
    lose(1, 4);
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    lose(2, 5);
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [{ category: "earthquake", level: "warning" }] };
    // 30 分の中の 3 回目でも mute なら通知しない（まとめの文も出さない）。
    lose(3, 6);
    expect(h.notices).toEqual(["回線が切れました（21:04:00 から受信できていません）"]);
    await h.output.close();
  });
});

describe("P3-TO-T11 一度も繋がらない（H29、AC10 (5)）", () => {
  it("理由が変わったときだけ 1 回ずつ出し、5 種の文は spec の表の字", async () => {
    const h = harness({}, { connection: "disconnected" });
    h.attach();
    for (const reason of ["network", "network", "authRejected"] as const) {
      h.set({ lastFailure: reason });
      vi.advanceTimersByTime(1_000);
    }
    // 文は spec の表の字（80 桁で折り返して 2 字下げ、AC04 (5)）。続く行を繋いで比べる。
    const joined = () => h.lines.join("\n").replace(/\n {2}/g, "").split("\n");
    expect(joined()).toEqual([
      "dmdata.jp に繋がりません。ネットワークの接続を確かめてください。繋がるまで自動で試し続けます。",
      AUTH_REJECTED,
    ]);
    for (const reason of ["capacity", "dmdata", "startUncertain"] as const) {
      h.set({ lastFailure: reason });
      vi.advanceTimersByTime(1_000);
    }
    expect(joined().slice(2)).toEqual([
      "この API キーで開ける接続の数が上限に達しています。ほかのパソコンなどで動いている FlEq を止めるか、dmdata.jp の契約の接続数を確かめてください。",
      "dmdata.jp が接続を受け付けませんでした。しばらくしてから自動で繋ぎ直します。",
      "dmdata.jp に接続の開始を求めましたが、成功したかどうかを確かめられませんでした。自動で繋ぎ直します。",
    ]);
    // 最初に受信したら以後出さない。
    h.set({ lastFrameWallMs: Date.now(), lastFailure: "network" });
    vi.advanceTimersByTime(1_000);
    expect(joined()).toHaveLength(5);
    await h.output.close();
  });
});

// P3-CLI-T20 contractBoundary (P3-CLI-AC24): 設定の読み戻しから端末の判定までの経路。保存の側は T16 (j)。
describe("P3-CLI-T20 分野 connection の設定", () => {
  it("設定ファイルの notify.connection が false なら切断の行だけを出して通知せず、欄が無ければ通知する", async () => {
    expect(checkSettings({ notify: { connection: "x" } }).ok).toBe(false);
    for (const [notify, notices] of [[{ connection: false }, 0], [{}, 1]] as const) {
      const checked = checkSettings({ notify });
      if (!checked.ok) throw new Error(checked.reason);
      vi.setSystemTime(at(21, 3, 0));
      const h = harness({ notification: notificationSettingsFrom(checked.settings, () => ({ wallTimeMs: Date.now(), monotonicMs: Date.now() })) });
      h.attach();
      h.set({ connection: "disconnected", lostConnections: 1, lastLossFrameWallMs: at(21, 3, 0) });
      until(at(21, 3, 5));
      expect(h.lines).toContain("21:03:00 から受信できていません。自動で繋ぎ直しています。");
      expect(h.notices).toHaveLength(notices);
      await h.output.close();
    }
  });
});

// 入力の行のミュート表示（P3-TL-AC10、spec §6.1 の図）。期限は 21:30、時計は偽の時計（monotonic は Date.now と同じ）。
describe("P3-TL-T09 入力の行のミュート表示", () => {
  it("ミュートなし・期限なし・期限あり・条件つき・切断中の字が図のとおりで、解除の後に消え、切断中の字は 56 桁に入る", async () => {
    const settings: NotificationSettings = { notify: {}, sound: true, mute: null, version: 0 };
    const h = harness({ notification: settings });
    h.attach();
    until(at(21, 3, 0));
    const label = () => h.output.control.promptLabel("clock");
    const ends = at(21, 30, 0), rules = [{ category: "earthquake", level: "warning" }] as const;
    expect(label()).toBe("FlEq [● 21:03:00]> ");
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    expect(label()).toBe("FlEq [● 21:03:00 ミュート中]> ");
    settings.mute = { endsAtMonotonicMs: ends, until: null, rules: [] };
    expect(label()).toBe("FlEq [● 21:03:00 ミュート中 21:30 まで]> ");
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [...rules] };
    expect(label()).toBe("FlEq [● 21:03:00 ミュート中（条件つき）]> ");
    settings.mute = { endsAtMonotonicMs: ends, until: null, rules: [...rules] };
    expect(label()).toBe("FlEq [● 21:03:00 ミュート中（条件つき） 21:30 まで]> ");
    expect(h.output.control.promptLabel("uptime")).toMatch(/^FlEq \[● \d{3}:\d\d:\d\d:\d\d ミュート中（条件つき） 21:30 まで\]> $/);
    h.set({ connection: "disconnected", lostConnections: 1, lastLossFrameWallMs: at(21, 3, 12), failedAttempts: 3 });
    until(at(21, 3, 1));
    expect(label()).toBe("FlEq [21:03:12 から 切断中・ミュート中]> ");
    expect(width(label())).toBeLessThanOrEqual(56);
    settings.mute = null;
    expect(label()).toBe("FlEq [21:03:12 から 切断中・繋ぎ直し 3 回目]> ");
    h.set({ connection: "connected" });
    until(at(21, 3, 2));
    expect(label()).toBe("FlEq [● 21:03:02]> ");
    await h.output.close();
  });
});

// P3-NC-T05 acceptance (P3-NC-AC04 (2)): noContract だけは受信の後も、直前の読みが noContract でなく今の読みが noContract のときに 1 回出す。
it("P3-NC-T05: 受信の後の noContract は 1 回出て、同じままなら増えず、network では出ず、noContract に戻るたびと null の後にまた出る", async () => {
  const h = harness({}, { connection: "connecting" });
  h.attach();
  const NO_CONTRACT = "dmdata.jp に有効な契約がありません。dmdata.jp で区分を契約すると、自動で繋ぎ直して受信を始めます。";
  const shown = () => h.lines.join("\n").replace(/\n {2}/g, "").split("\n").filter((line) => line === NO_CONTRACT).length;
  h.set({ lastFrameWallMs: Date.now() });
  vi.advanceTimersByTime(1_000);
  for (const [lastFailure, count] of [["noContract", 1], ["noContract", 1], ["network", 1], ["noContract", 2], [null, 2], ["noContract", 3]] as const) {
    h.set({ lastFailure });
    vi.advanceTimersByTime(1_000);
    expect(shown(), String(lastFailure)).toBe(count);
  }
  expect(h.lines.join("\n")).not.toContain("dmdata.jp に繋がりません");
  await h.output.close();
});

describe("P4-CONNECTION-NOTICE-001 キーを断られて止まった事の行と、切れたままの通知", () => {
  type Harness = ReturnType<typeof harness>;
  // 80 桁の折り返し（2 字下げ）を繋いだ行。
  const joined = (h: Harness) => h.lines.join("\n").replace(/\n {2}/g, "").split("\n");
  const settingsOf = (): NotificationSettings => ({ notify: {}, sound: true, mute: null, version: 0 });
  const startup = { appName: "fleq", version: "0", testMode: "off", classifications: ["telegram.earthquake"], label: (name: string) => name };
  const UP = { connection: "connected", classifications: ["telegram.earthquake"], lastFailure: null } as const;
  const start = (options: Parameters<typeof harness>[0] = {}) => {
    const h = harness({ startup, ...options }, { ...UP, lastFrameWallMs: Date.now() });
    h.attach();
    return h;
  };
  let losses = 0;
  beforeEach(() => { losses = 0; });
  const lose = (h: Harness, ms: number) => {
    until(ms);
    losses += 1;
    h.set({ connection: "disconnected", classifications: null, lastFailure: "network", lostConnections: losses, lastLossFrameWallMs: ms });
  };
  const back = (h: Harness, ms: number) => { until(ms); h.set(UP); };
  const still = (time: string) => `回線が切れたままです（${time} から受信できていません）`;

  // 受入条件 P4-CN-AC01
  it("P4-CN-T01: 受信の後に断られると 1 行出て、断られたままなら増えず、戻った後とほかの失敗の後はまた出て、契約なしの行とは重ならない", async () => {
    const h = start();
    lose(h, at(22, 0, 0));
    until(at(22, 0, 5));
    expect(joined(h)).not.toContain(AUTH_REJECTED);
    const count = (text: string) => joined(h).filter((line) => line.includes(text)).length;
    for (const [lastFailure, refused, noContract] of [["authRejected", 1, 0], ["authRejected", 1, 0], ["network", 1, 0], ["authRejected", 2, 0], [null, 2, 0],
      ["authRejected", 3, 0], ["noContract", 3, 1], ["authRejected", 4, 1], ["capacity", 4, 1]] as const) {
      h.set({ lastFailure });
      vi.advanceTimersByTime(1_000);
      expect([count(AUTH_REJECTED), count("有効な契約がありません")], String(lastFailure)).toEqual([refused, noContract]);
    }
    expect(h.notices).toEqual(["回線が切れました（22:00:00 から受信できていません）"]);
    await h.output.close();
  });

  it("P4-CN-T01: 切断と断りを同じ読みで読むと、切断の行の後に出る", async () => {
    const h = start();
    lose(h, at(22, 0, 0));
    h.set({ lastFailure: "authRejected" });
    until(at(22, 0, 1));
    const lines = joined(h);
    const cut = "22:00:00 から受信できていません。自動で繋ぎ直しています。";
    expect(lines).toEqual(expect.arrayContaining([cut, AUTH_REJECTED]));
    expect(lines.indexOf(AUTH_REJECTED)).toBeGreaterThan(lines.indexOf(cut));
    expect(lines.at(-1)).toBe(AUTH_REJECTED);
    // 契約なしの行は切断の行の前のまま。
    back(h, at(22, 5, 0));
    lose(h, at(22, 10, 0));
    h.set({ lastFailure: "noContract" });
    until(at(22, 10, 1));
    const later = joined(h), contract = later.findIndex((line) => line.includes("有効な契約がありません")), second = later.indexOf(cut.replace("22:00:00", "22:10:00"));
    expect([contract >= 0, second > contract]).toEqual([true, true]);
    await h.output.close();
  });

  it("P4-CN-T01: 断られた後に、1 秒の読みの間で戻って切れてまた断られると、もう 1 行出る", async () => {
    const h = start();
    const count = () => joined(h).filter((line) => line === AUTH_REJECTED).length;
    lose(h, at(22, 0, 0));
    until(at(22, 0, 5));
    h.set({ lastFailure: "authRejected" });
    until(at(22, 1, 0));
    expect(count()).toBe(1);
    lose(h, at(22, 1, 0));
    h.set({ lastFailure: "authRejected" });
    until(at(22, 1, 1));
    expect([count(), joined(h).at(-1)]).toEqual([2, AUTH_REJECTED]);
    until(at(22, 5, 0));
    expect(count()).toBe(2);
    await h.output.close();
  });

  it.each([true, false])("P4-CN-T01: 断りを retry の試みの最中に初めて読むと待ち、また断られて止まると出て、繋がるかほかの失敗に変わると出ない（受信の後: %s）", async (after) => {
    const run = async (...steps: readonly Parameters<Harness["set"]>[0][]) => {
      vi.setSystemTime(at(21, 59, 0));
      losses = 0;
      const h = after ? start() : harness({ startup }, { connection: "disconnected", socketId: null, lastFailure: "network" });
      if (after) lose(h, at(22, 0, 0)); else h.attach();
      until(at(22, 0, 5));
      const counts = steps.map((step) => {
        h.set(step);
        vi.advanceTimersByTime(2_000);
        return joined(h).filter((line) => line === AUTH_REJECTED).length;
      });
      await h.output.close();
      return counts;
    };
    const trying = { connection: "connecting", lastFailure: "authRejected" } as const, stopped = { connection: "disconnected", lastFailure: "authRejected" } as const;
    expect(await run(trying, stopped, trying, stopped)).toEqual([0, 1, 1, 1]);
    expect(await run(trying, { connection: "disconnected", lastFailure: "network" }, { connection: "connecting" })).toEqual([0, 0, 0]);
    expect(await run(trying, { connection: "connected" }, UP)).toEqual([0, 0, 0]);
  });

  // 受入条件 P4-CN-AC02。reopened は、開いてはすぐ閉じる接続（start の無い connected）が間に入る列。
  it.each([false, true])("P4-CN-T02: (ア) ミュート中に切れて戻らなければ、ミュートの終わりに 1 回（間に開いて閉じる: %s）", async (reopened) => {
    vi.setSystemTime(at(13, 0, 0));
    const settings = settingsOf();
    settings.mute = { endsAtMonotonicMs: at(16, 0, 0), until: null, rules: [] };
    const h = start({ notification: settings });
    lose(h, at(13, 10, 0));
    if (reopened) {
      until(at(13, 20, 0));
      h.set({ connection: "connected" });
      until(at(13, 20, 2));
      h.set({ connection: "disconnected" });
    }
    until(at(15, 59, 59));
    expect(h.notices).toEqual([]);
    until(at(16, 0, 1));
    expect(h.notices).toEqual([still("13:10:00")]);
    until(at(18, 0, 0));
    expect(h.notices).toHaveLength(1);
    await h.output.close();
  });

  it("P4-CN-T02: 読みの間に繋がって切れる事が続いても、最初の切断から 30 分で 1 回出て、時刻は最後の切断の行と同じ", async () => {
    vi.setSystemTime(at(13, 0, 0));
    const settings = settingsOf();
    settings.mute = { endsAtMonotonicMs: at(13, 20, 0), until: null, rules: [] };
    const h = start({ notification: settings });
    // 13:10 から 2 分ごと。3 回目で「不安定」の扱いになり、ミュートの後も切断ごとの通知は出ない。
    for (let minute = 10; minute <= 38; minute += 2) lose(h, at(13, minute, 0));
    until(at(13, 39, 59));
    expect(h.notices).toEqual([]);
    until(at(13, 40, 2));
    expect(h.notices).toEqual([still("13:38:00")]);
    expect(joined(h)).toContain("13:38:00 から受信できていません。自動で繋ぎ直しています。");
    await h.output.close();
  });

  it("P4-CN-T02: 繋がっていると読む間は 30 分を過ぎても待ち、次に切れていると読んだ時に 1 回出る", async () => {
    vi.setSystemTime(at(13, 0, 0));
    const settings = settingsOf();
    settings.mute = { endsAtMonotonicMs: at(13, 20, 0), until: null, rules: [] };
    const h = start({ notification: settings });
    lose(h, at(13, 10, 0));
    until(at(13, 30, 0));
    h.set({ connection: "connected" });
    until(at(14, 0, 0));
    expect(h.notices).toEqual([]);
    h.set({ connection: "disconnected" });
    until(at(14, 0, 1));
    expect(h.notices).toEqual([still("13:10:00")]);
    // 1 秒ごとに開閉する接続でも、切れている読みで出る。
    h.set(UP);
    until(at(14, 1, 0));
    lose(h, at(14, 2, 0));
    back(h, at(14, 2, 5));
    lose(h, at(14, 3, 0));
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    h.set(UP);
    until(at(14, 50, 0));
    const before = h.notices.length;
    lose(h, at(15, 0, 0));
    until(at(15, 0, 5));
    settings.mute = null;
    for (let second = 6; second < 31 * 60; second += 1) { h.set({ connection: second % 2 === 0 ? "connected" : "connecting" }); until(at(15, 0, second)); }
    expect(h.notices.slice(before)).toEqual([still("15:00:00")]);
    await h.output.close();
  });

  it("P4-CN-T02: (イ) 「回線が不安定です」の後の切断は 30 分で 1 回。30 分の手前で戻れば出ない", async () => {
    const h = start();
    for (const minute of [5, 10, 15]) { lose(h, at(21, minute, 0)); back(h, at(21, minute, 5)); }
    expect(h.notices.at(-1)).toBe("回線が不安定です（30 分で 3 回切れました）");
    // 21:20:00 に切れて 21:49:59 に戻る。
    lose(h, at(21, 20, 0));
    back(h, at(21, 49, 59));
    until(at(21, 55, 0));
    lose(h, at(21, 56, 0));
    until(at(22, 25, 59));
    expect(h.notices).toHaveLength(3);
    until(at(22, 26, 2));
    expect(h.notices.slice(3)).toEqual([still("21:56:00")]);
    await h.output.close();
  });

  it("P4-CN-T02: (ウ) ミュート中に 3 回切れ、解いた後に切れて戻らなければ 30 分で 1 回", async () => {
    vi.setSystemTime(at(14, 0, 0));
    const settings = settingsOf();
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    const h = start({ notification: settings });
    for (const minute of [1, 10, 19]) { lose(h, at(14, minute, 0)); back(h, at(14, minute, 5)); }
    until(at(14, 25, 0));
    settings.mute = null;
    lose(h, at(14, 30, 0));
    until(at(14, 59, 59));
    expect(h.notices).toEqual([]);
    until(at(15, 0, 2));
    expect(h.notices).toEqual([still("14:30:00")]);
    await h.output.close();
  });

  it("P4-CN-T02: 回線の通知が off の間は出ず、on にすると出る。断られて止まった切断も同じ", async () => {
    const settings = settingsOf();
    settings.notify.connection = false;
    const h = start({ notification: settings });
    lose(h, at(21, 10, 0));
    until(at(21, 10, 5));
    h.set({ lastFailure: "authRejected" });
    until(at(22, 0, 0));
    expect([h.notices, joined(h).at(-1)]).toEqual([[], AUTH_REJECTED]);
    settings.notify.connection = true;
    until(at(23, 0, 0));
    expect(h.notices).toEqual([still("21:10:00")]);
    await h.output.close();
  });

  it("P4-CN-T02: 知らせた切断は断られて止まっても 2 回目を出さず、数秒の切断では何も増えない", async () => {
    const h = start();
    lose(h, at(21, 10, 0));
    back(h, at(21, 10, 6));
    until(at(22, 10, 0));
    expect(h.notices).toEqual(["回線が切れました（21:10:00 から受信できていません）"]);
    lose(h, at(22, 20, 0));
    until(at(22, 20, 5));
    h.set({ lastFailure: "authRejected" });
    until(at(23, 30, 0));
    expect(h.notices.slice(1)).toEqual(["回線が切れました（22:20:00 から受信できていません）"]);
    await h.output.close();
  });

  // 契約境界 P4-CN-AC03
  it("P4-CN-T03: 端末の readline が閉じた後は、断りを読んでも、知らせていない切断が 30 分になっても、何も出ない", async () => {
    const settings = settingsOf();
    settings.mute = { endsAtMonotonicMs: at(21, 20, 0), until: null, rules: [] };
    const h = start({ notification: settings });
    const readline = createInterface({ input: new PassThrough(), output: new PassThrough() });
    h.output.bind(readline);
    lose(h, at(21, 10, 0));
    until(at(21, 39, 59));
    readline.close();
    h.set({ lastFailure: "authRejected" });
    until(at(21, 41, 0));
    expect([h.notices, joined(h).includes(AUTH_REJECTED)]).toEqual([[], false]);
    await h.output.close();
    // 1 度も受信していない間の断りも同じ
    const before = harness({ startup }, { ...UP, connection: "connecting", socketId: null, classifications: null, lastFrameWallMs: null, lastFailure: "authRejected" });
    before.attach();
    vi.advanceTimersByTime(1_000);
    const second = createInterface({ input: new PassThrough(), output: new PassThrough() });
    before.output.bind(second);
    second.close();
    before.set({ connection: "disconnected" });
    vi.advanceTimersByTime(2_000);
    expect(joined(before).includes(AUTH_REJECTED)).toBe(false);
    await before.output.close();
  });

  // 受入条件 P4-CN-AC06
  it("P4-CN-T05: 断られて受信をやめている間だけ、入力の行が「受信を止めています」になる", async () => {
    const settings = settingsOf();
    const h = start({ notification: settings });
    const label = () => h.output.control.promptLabel("clock");
    const shown = (next: Parameters<Harness["set"]>[0]) => { h.set(next); vi.advanceTimersByTime(1_000); return label(); };
    const trying = "FlEq [22:00:00 から 切断中・繋ぎ直し 1 回目]> ", halted = "FlEq [22:00:00 から 受信を止めています]> ";
    lose(h, at(22, 0, 0));
    expect(shown({ failedAttempts: 1 })).toBe(trying);
    expect(shown({ lastFailure: "authRejected" })).toBe(halted);
    expect(width(halted)).toBeLessThan(56);
    settings.mute = { endsAtMonotonicMs: null, until: null, rules: [] };
    expect(label()).toBe("FlEq [22:00:00 から 切断中・ミュート中]> ");
    settings.mute = null;
    // retry の試みの最中 → また断られる → 次の retry はネットワークの失敗 → 戻る。
    expect(shown({ connection: "connecting" })).toBe(trying);
    expect(shown({ connection: "disconnected" })).toBe(halted);
    expect(shown({ lastFailure: "network", failedAttempts: 2 })).toBe("FlEq [22:00:00 から 切断中・繋ぎ直し 2 回目]> ");
    expect(shown({ lastFailure: "noContract", failedAttempts: 3 })).toBe("FlEq [22:00:00 から 切断中・繋ぎ直し 3 回目]> ");
    expect(shown(UP)).toMatch(/^FlEq \[[●○] 22:00:0\d\]> $/);
    await h.output.close();
  });

  it("P4-CN-T05: 津波警報の項目が在る 56 桁の端末と、処理の停止が重なった時の字", async () => {
    vi.useRealTimers();
    const w = await world();
    await w.send("32-39_11_02_250206_VTSE41");
    const mirror = w.mirror();
    await w.close();
    vi.useFakeTimers();
    vi.setSystemTime(at(21, 59, 0));
    const stdoutColumns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    try {
      const h = start();
      lose(h, at(22, 0, 0));
      h.set({ lastFailure: "authRejected", ownerFaults: [{ place: "urgent", kind: "stopped", fromWallMs: at(21, 12, 0) }] });
      Object.defineProperty(process.stdout, "columns", { value: 80, configurable: true, writable: true });
      until(at(22, 0, 1));
      expect(h.output.control.promptLabel("clock")).toBe("FlEq [21:12:00 から 緊急処理停止・22:00:00 から 受信を止めています]> ");
      h.set({ ownerFaults: [] });
      h.output.sink.mirror(mirror);
      Object.defineProperty(process.stdout, "columns", { value: 56, configurable: true, writable: true });
      const seen = new Set<string>();
      for (let second = 2; second < 120; second += 1) { until(at(22, 0, second)); seen.add(h.output.control.promptLabel("clock")); }
      expect([...seen].filter((line) => !line.includes("大津波警報"))).toEqual(["FlEq [22:00:00 から 受信を止めています]> "]);
      expect([...seen].filter((line) => width(line) >= 56)).toEqual([]);
      expect(seen.size).toBeGreaterThan(1);
      await h.output.close();
    } finally {
      if (stdoutColumns == null) Reflect.deleteProperty(process.stdout, "columns"); else Object.defineProperty(process.stdout, "columns", stdoutColumns);
    }
  });
});
