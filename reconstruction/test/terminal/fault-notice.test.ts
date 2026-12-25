import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LegacyNotifyCategory, OwnerNotice } from "../../contracts/p3-cli-repl.types";
import type { NotificationSettings } from "../../src/cli/notification-gate";
import { width } from "../../src/terminal/format";
import type { TerminalOptions } from "../../src/terminal/output";
import { at, harness } from "./terminal-fixture";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(21, 13, 30)); });
afterEach(() => { vi.useRealTimers(); });

type Place = OwnerNotice["place"];
const WAV = "reconstruction/assets/sounds/weather-warning.wav";
const PLACES: readonly Place[] = ["urgent", "seismic", "weatherCurrent", "deferred"];
const stopped = (place: Place): OwnerNotice => ({ place, kind: "stopped", fromWallMs: at(21, 12, 0) });
const hung = (place: Place): OwnerNotice => ({ place, kind: "unresponsive", fromWallMs: at(21, 12, 0) });
const back = (place: Place): OwnerNotice => ({ place, kind: "responded", fromWallMs: at(21, 12, 0), toWallMs: at(21, 13, 30) });
// 知らせ 1 つの端末の行・通知の本文・音。残りの場所の 2 行目は一番広い 100 桁でも折れるので、折り返し（次の行の頭の 2 桁）を戻して見る。
async function shown(item: OwnerNotice, settings: Partial<NotificationSettings> = {}, options: TerminalOptions = {}) {
  const sounds: string[] = [];
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 200, configurable: true, writable: true });
  try {
    const h = harness({ notification: { notify: {}, sound: true, mute: null, version: 0, ...settings }, sound: async (asset) => { sounds.push(asset); }, ...options });
    h.output.sink.ownerNotice(item);
    await h.output.close();
    return { lines: h.lines.join("\n").replaceAll("\n  ", "").split("\n"), notices: h.notices, sounds };
  } finally {
    if (columns == null) Reflect.deleteProperty(process.stdout, "columns"); else Object.defineProperty(process.stdout, "columns", columns);
  }
}
const only = (category: LegacyNotifyCategory): Partial<NotificationSettings> => ({ mute: { endsAtMonotonicMs: null, until: null, rules: [{ category, level: "critical" }] } });
const framed = (title: string, ...body: string[]) => [`━ ${title} ${"━".repeat(100 - width(title) - 3)}`, ...body, "━".repeat(100)];

describe("P4-RF-T06 受入条件 場所の停止・無応答・戻りの知らせ（P4-RF-AC05 (1)(2)(5)(6)）", () => {
  // 期待の字は契約の AC05 の場面と p4-report-fault-tables.md から。
  it.each([
    ["urgent", "緊急地震速報など", "緊急地震速報・津波・南海トラフ・火山"], ["seismic", "地震", "地震"], ["weatherCurrent", "気象警報", "気象警報"],
    ["deferred", "洪水など", "気象の時系列・土砂災害・洪水・気象防災速報・地方の情報・台風"],
  ] as const)("%s: 停止と無応答は名前の付いた帯・通知・音が 1 回、戻りは帯だけ", async (place, name, fields) => {
    expect(await shown(stopped(place))).toEqual({ lines: framed(`${name}の処理が止まりました`, `21:12:00 から、${fields}の情報を処理していません。`, "FlEq を起動し直してください。"),
      notices: [`${name}の処理が止まりました。FlEq を起動し直してください。`], sounds: [WAV] });
    expect(await shown(hung(place))).toEqual({ lines: framed(`${name}の処理が応答していません`, `21:12:00 から、${fields}の情報を処理できていません。`, "続く時は FlEq を起動し直してください。"),
      notices: [`${name}の処理が応答していません。続く時は FlEq を起動し直してください。`], sounds: [WAV] });
    expect(await shown(back(place))).toEqual({ lines: framed(`${name}の処理の応答が戻りました`, "21:12:00 から 21:13:30 まで処理できていませんでした。その間に届いた情報は、出ないことがあります。"),
      notices: [], sounds: [] });
  });

  it("ミュートの間は、条件にその場所の分類が 1 つでもある時だけ鳴り、緊急の場所は緊急地震速報だけを見る。帯はいつも出る", async () => {
    const rings: Record<LegacyNotifyCategory, readonly Place[]> = {
      eew: ["urgent"], tsunami: [], nankaiTrough: [], volcano: [], earthquake: ["seismic"], lgObservation: ["seismic"], weather: ["weatherCurrent", "deferred"],
      weatherWarningTimeseries: ["deferred"], floodForecast: ["deferred"], briefing: ["deferred"], tornado: ["deferred"], earlyWeather: ["deferred"], heatAlert: ["deferred"],
      seismicText: ["deferred"], climateInfo: ["deferred"], weatherExplanation: ["deferred"], typhoonAnalysis: ["deferred"], typhoonProbability: ["deferred"],
    };
    for (const [category, places] of Object.entries(rings) as [LegacyNotifyCategory, readonly Place[]][])
      for (const place of PLACES) for (const item of [stopped(place), hung(place)]) {
        const { lines, notices, sounds } = await shown(item, only(category)), times = places.includes(place) ? 1 : 0;
        expect([category, item.kind, place, lines.length, notices.length, sounds.length]).toEqual([category, item.kind, place, 4, times, times]);
      }
    const quiet = await shown(stopped("seismic"), { mute: { endsAtMonotonicMs: null, until: null, rules: [] } });
    expect([quiet.lines.length, quiet.notices, quiet.sounds]).toEqual([4, [], []]);
  });

  it("sound off は音だけを止め、notify の分野の off は見ない。notify と play が投げても外へ出ない", async () => {
    const soundOff = await shown(hung("deferred"), { sound: false });
    expect([soundOff.notices.length, soundOff.sounds]).toEqual([1, []]);
    const notifyOff = await shown(stopped("seismic"), { notify: { earthquake: false, lgObservation: false } });
    expect([notifyOff.notices.length, notifyOff.sounds.length]).toEqual([1, 1]);
    const tried: string[] = [];
    const broken = await shown(stopped("seismic"), {}, { notify: () => { tried.push("notify"); throw new Error("no notifier"); }, sound: () => { tried.push("sound"); throw new Error("no player"); } });
    expect([broken.lines.length, tried]).toEqual([4, ["notify", "sound"]]);
    const rejected = await shown(stopped("seismic"), {}, { notify: async () => { throw new Error("no notifier"); }, sound: async () => { throw new Error("no player"); } });
    expect(rejected.lines.length).toBe(4);
  });
});
