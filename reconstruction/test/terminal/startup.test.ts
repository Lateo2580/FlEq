import { afterEach, describe, expect, it, vi } from "vitest";

import { harness } from "./terminal-fixture";

afterEach(() => { vi.useRealTimers(); });

const BANNER = ["", "fleq-next v4.1.0 — Project DM-D.S.S リアルタイム地震・津波情報モニター", ""];
const startup = (classifications: readonly string[] | null) => ({ appName: "fleq-next", version: "4.1.0", testMode: "テスト電文を受信しない", classifications, label: (name: string) => name.toUpperCase() });

// P3-TL7-T04（受入条件 P3-TL7-AC04、spec §6.7 の図）
describe("P3-TL7-T04 起動画面", () => {
  it("帯は作った時に出し、区分の行は start の区分が読めた最初の確立で 1 回だけ出す。繋ぎ直しでは出さない", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 8, 7, 0, 0));
    const h = harness({ startup: startup(["telegram.earthquake", "eew.forecast", "telegram.volcano", "eew.warning"]) }, { socketId: null });
    expect(h.lines).toEqual(BANNER);
    h.attach();
    expect(h.lines).toEqual(BANNER);
    h.set({ socketId: 12345, classifications: ["eew.forecast", "eew.warning"] });
    vi.advanceTimersByTime(1_000);
    const session = [
      "TELEGRAM.EARTHQUAKE は未契約のため受信できません", "TELEGRAM.VOLCANO は未契約のため受信できません",
      "dmdata.jp に接続しました（socketId=12345）", "受信区分: EEW.FORECAST, EEW.WARNING", "テスト電文を受信しない", "リアルタイム受信中...",
      "help でコマンド一覧を表示（終了は quit か Ctrl+C）"];
    expect(h.lines).toEqual([...BANNER, ...session]);
    h.set({ connection: "disconnected", lostConnections: 1, lastLossFrameWallMs: Date.now() });
    vi.advanceTimersByTime(1_000);
    h.set({ connection: "connected", socketId: 12346 });
    vi.advanceTimersByTime(1_000);
    expect(h.lines.filter((line) => line.startsWith("dmdata.jp に接続しました"))).toEqual(["dmdata.jp に接続しました（socketId=12345）"]);
    expect(h.lines.some((line) => line.startsWith("━ 回線が戻りました"))).toBe(true);
    await h.output.close();
  });
  it("端末なら帯の前に端末の題名を付け、close で空に戻す（端末でなければ付けない、上の試験の BANNER）", async () => {
    const saved = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true, writable: true });
    try {
      const h = harness({ startup: startup(null) });
      await h.output.close();
      const text = h.lines.join("\n"), set = text.indexOf("\x1b]2;fleq-next v4.1.0\x07"), reset = text.lastIndexOf("\x1b]2;\x07");
      expect([set >= 0 && set < text.indexOf(BANNER[1]), reset > text.indexOf(BANNER[1])]).toEqual([true, true]);
    } finally {
      if (saved == null) Reflect.deleteProperty(process.stdout, "isTTY"); else Object.defineProperty(process.stdout, "isTTY", saved);
    }
  });
  it("偽の dmdata（classifications が null）は帯だけで、区分の行を出さない", async () => {
    const h = harness({ startup: startup(null) }, { classifications: ["eew.forecast"] });
    h.attach();
    expect(h.lines).toEqual(BANNER);
    await h.output.close();
  });
});

// P3-NC2-T04 acceptance (P3-NC2-AC09)
describe("P3-NC2-T04 繋ぎ直しで外れた区分の未契約の行", () => {
  it("host の dropCounts が増え今の start に無い区分だけを、回線が戻りました帯の前に 1 回出す。帯は start の受理を読むまで待つ", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 7, 22, 0, 0));
    const three = ["telegram.earthquake", "eew.forecast", "telegram.weather"];
    const h = harness({ startup: startup(three) }, { socketId: null });
    h.attach();
    const WEATHER = "TELEGRAM.WEATHER は未契約のため受信できません", FORECAST = "EEW.FORECAST は未契約のため受信できません";
    const count = (text: string) => h.lines.filter((line) => line === text).length;
    const missing = () => h.lines.filter((line) => line.endsWith("は未契約のため受信できません")).length;
    const bands = () => h.lines.filter((line) => line.startsWith("━ 回線が戻りました")).length;
    let lost = 0;
    const cut = () => { lost += 1; h.set({ connection: "disconnected", lostConnections: lost, lastLossFrameWallMs: Date.now(), classifications: null }); vi.advanceTimersByTime(1_000); };
    // (a) 最初の確立
    h.set({ socketId: 1, classifications: three, dropCounts: {} });
    vi.advanceTimersByTime(1_000);
    expect(missing()).toBe(0);
    // (b) 気象が外れて繋がる
    cut();
    let from = h.lines.length;
    h.set({ connection: "connected", socketId: 2, classifications: ["telegram.earthquake", "eew.forecast"], dropCounts: { "telegram.weather": 1 } });
    vi.advanceTimersByTime(1_000);
    const added = h.lines.slice(from), at = added.indexOf(WEATHER);
    expect([at >= 0, at < added.findIndex((line) => line.startsWith("━ 回線が戻りました"))]).toEqual([true, true]);
    // (c) 同じ区分の繋ぎ直し
    cut();
    h.set({ connection: "connected", socketId: 3, classifications: ["telegram.earthquake", "eew.forecast"], dropCounts: { "telegram.weather": 1 } });
    vi.advanceTimersByTime(1_000);
    expect(count(WEATHER)).toBe(1);
    // (d) 読まなかった確立の後、start の frame の前の読みでは何も出さず、受理の読みで黄の行・帯の順
    cut();
    h.set({ connection: "connected", socketId: 4, classifications: ["telegram.earthquake", "telegram.weather"], dropCounts: { "telegram.weather": 1, "eew.forecast": 1 } });
    cut();
    const [missingBefore, bandsBefore] = [missing(), bands()];
    h.set({ connection: "connected", socketId: 5, classifications: null });
    vi.advanceTimersByTime(1_000);
    expect([missing(), bands()]).toEqual([missingBefore, bandsBefore]);
    from = h.lines.length;
    h.set({ classifications: ["telegram.earthquake"], dropCounts: { "telegram.weather": 2, "eew.forecast": 1 } });
    vi.advanceTimersByTime(1_000);
    expect(h.lines.slice(from, from + 2)).toEqual([FORECAST, WEATHER]);
    expect(h.lines[from + 2].startsWith("━ 回線が戻りました")).toBe(true);
    expect([count(FORECAST), count(WEATHER)]).toEqual([1, 2]);
    // (e) 数は増えたが今は戻っている
    cut();
    h.set({ connection: "connected", socketId: 6, classifications: ["telegram.earthquake", "telegram.weather"], dropCounts: { "telegram.weather": 3, "eew.forecast": 1 } });
    vi.advanceTimersByTime(1_000);
    expect([count(FORECAST), count(WEATHER)]).toEqual([1, 2]);
    // (f) また外れる
    cut();
    h.set({ connection: "connected", socketId: 7, classifications: ["telegram.earthquake"], dropCounts: { "telegram.weather": 4, "eew.forecast": 1 } });
    vi.advanceTimersByTime(1_000);
    expect([count(FORECAST), count(WEATHER)]).toEqual([1, 3]);
    // (g)
    expect(h.lines.filter((line) => line.startsWith("dmdata.jp に接続しました"))).toHaveLength(1);
    await h.output.close();
  });
});
