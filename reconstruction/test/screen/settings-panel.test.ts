import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ShellClientState, ShellFrame } from "../../contracts/p4-display-shell.types";
import { acceptSnapshot } from "../../src/display/screen/client";
import { screenFrame } from "../../src/display/screen/frame";
import { MAP_SOURCES, SETTING_WORDS } from "../../src/display/screen/settings-panel";
import { LAYOUT } from "../../src/display/screen/tokens";
import { wide } from "../../src/display/screen/tsunami-cards";

const UNITS = { eew: "U-E", tsunami: "U-T", earthquake: "U-Q", weatherCurrent: "U-W", weatherTimeseries: "U-F", nankai: "U-N",
  volcano: "U-V", landslide: "U-L", flood: "U-R", briefing: "U-B", localBulletins: "U-M", typhoon: "U-Y" };
const EMPTY: ShellClientState = { snapshot: null, unsupported: false, changed: [], detail: null };
const receive = (eew: unknown, scale = 100, schemaVersion = "p4-display-wire-v3", last = EMPTY): ShellClientState => acceptSnapshot(last, JSON.stringify({ schemaVersion, streamId: "a", sequence: 1, semanticRevision: "s", notices: [],
  host: { failure: null, lostFrameAt: null, faults: [], scale }, current: Object.fromEntries(Object.entries(UNITS).map(([key, unit]) => [key, { unit, contentRevision: "r", ...(key === "eew" ? { wire: eew } : {}) }])) }));
const gearOf = (state: ShellClientState): ShellFrame["gear"] => screenFrame({ state, nowMs: 0, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {},
  shell: { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] }, silent: false, map: null, tsunamiLines: null }).gear;
const wire = (...cards: unknown[]) => ({ cards, composites: [], omitted: 0 });

// P4-SET-T04 契約境界（P4-SET-AC04 (1)(3)(3c)・AC05 (6)）
describe("P4-SET-T04 歯車の場所と、出典の字", () => {
  it.each([[100, 1635.1, 1.25, 37.5], [80, 1692.08, 1, 30], [50, 1777.55, 0.625, 18.75]])("表示スケール %d%% の歯車は、画面の px で左端 %d・上端 %d・%d 四方", (scale, x, y, size) => {
    const gear = gearOf(receive(wire(), scale)), k = scale / 100;
    expect(gear).not.toBeNull();
    for (const [got, want] of [[gear?.x, x], [gear?.y, y], [gear?.w, size], [gear?.h, size]]) expect((got ?? NaN) * k).toBeCloseTo(want ?? NaN, 6);
  });

  it("緊急地震速報のカードが 1 枚でも届いているか、並びが読めないか、読める値が無い間は、歯車が無い", () => {
    // カードを描けたかに依らないので、描けない中身のカードも「在る」に数える
    for (const [name, state] of [["1 枚", receive(wire({ kind: "report" }))], ["取消だけ", receive(wire({ kind: "cancel" }))], ["cards が無い", receive({})], ["wire が無い", receive(undefined)],
      ["まだ受けていない", EMPTY], ["版が合わない", receive(wire(), 100, "p4-display-wire-v999", receive(wire()))]] as const) expect(gearOf(state), name).toBeNull();
  });

  it("出典の字は、画面が読む形の file の manifest の attribution と sourceNotice の全部で、同じ字の sourceNotice は 1 回だけ", () => {
    const layers: Readonly<Record<string, Readonly<{ attribution: string; sourceNotice: string }>>> = JSON.parse(readFileSync(join(__dirname, "../../assets/gis/manifest.json"), "utf8")).layers;
    expect([...MAP_SOURCES].sort()).toEqual([...new Set(["pref", "forecastLocalE", "tsunamiArea"].flatMap((name) => [layers[name].attribution, layers[name].sourceNotice]))].sort());
  });

  // P4-SHA-T04 実不具合（「保存できたか確かめられません」が枠の内側より 13px 右へ出た）。仮名も 1em と数える多めの幅で見る
  it("保存の結果の字は、どれも枠の内側に 1 行で入る", () => {
    const html = readFileSync(join(__dirname, "../../src/display/screen/index.html"), "utf8"), { w, line, padX, word } = LAYOUT.settings;
    expect(/\.fx-set-word \{[^}]*font-size: var\(--settings-word\)/.test(html)).toBe(true);
    for (const text of Object.values(SETTING_WORDS)) expect(wide(text, word), text).toBeLessThanOrEqual(w - 2 * (line + padX));
  });
});
