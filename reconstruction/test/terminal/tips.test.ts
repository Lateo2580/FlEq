import { describe, expect, it } from "vitest";

import { TIP_CATEGORIES } from "../../src/terminal/tips-data";

// 旧築の件数は旧築の TIP_CATEGORIES を esbuild で束ねて数えた値（試験から src/tips を import すると rootDir の外になる）。
// 知識の tips（コマンドの 2 分野と、写さない tool-internals を除く 24 分野）は 2,202 件。
const REMOVED = ["history", "mode", "tablewidth", "infotext", "filter", "focus", "night", "theme", "layout", "fold", "limit", "test", "detail",
  "colors", "stats", "contract", "socket", "backup"];

describe("P3-TO-T13 tips（spec §6.4、AC12）", () => {
  it("廃止した入口を案内する文が無く、知識の tips の件数が旧築と同じ", () => {
    const entry = new RegExp(`(?<![-\\w])(${REMOVED.join("|")})(?![\\w])`);
    expect(TIP_CATEGORIES.flatMap((category) => category.tips).filter((tip) => entry.test(tip))).toEqual([]);
    expect(TIP_CATEGORIES.some((category) => category.id === "tool-internals")).toBe(false);
    const knowledge = TIP_CATEGORIES.filter((category) => !["commands-basic", "commands-advanced"].includes(category.id));
    expect([knowledge.length, knowledge.reduce((total, category) => total + category.tips.length, 0)]).toEqual([24, 2202]);
  });
});

describe("P4-UW3-T01 command の tips の語（P4-USER-WORDS-003 AC01）", () => {
  // P4-UW3-T01 regression (AC01): 実不具合の再発防止。作者の裁定（3-1 の語の表、P4-UW3-D-WORDING=B・P4-UW3-D-SUMMARY-TIP=B）と食い違った字が残っていた。
  it("status・retry・summary on の tip が 3-1 の語で、再接続・ソケットの語が残らない", () => {
    const tips = TIP_CATEGORIES.filter((category) => ["commands-basic", "commands-advanced"].includes(category.id)).flatMap((category) => category.tips);
    expect([tips.filter((tip) => /再接続|ソケット/.test(tip)), ...["Tip: status で", "Tip: retry は", "Tip: summary on で"].map((head) => tips.filter((tip) => tip.startsWith(head)))]).toEqual([
      [],
      ["Tip: status で接続状態や socketId、繋ぎ直しの試行回数を確認できます。"],
      ["Tip: retry は切断中に手動で繋ぎ直しを試す時に使えます。"],
      ["Tip: summary on で情報の定期要約を有効にできます。summary now で今すぐ要約を確認することもできます。"],
    ]);
  });
});

describe("P4-UW6-T01 エレベーターと噴火警報の tip（P4-USER-WORDS-006 AC01）", () => {
  // P4-UW6-T01 regression (AC01): 実不具合の再発防止。エレベーターのボタンと噴火警報の発表の基準が事実と違っていた（P4-UW6-D-FACTS=A）。
  it("エレベーターと噴火警報の tip が直した字", () => {
    const tips = TIP_CATEGORIES.flatMap((category) => category.tips);
    expect(["Tip: エレベーターに乗っている時に", "Tip: 噴火警報は"].map((head) => tips.filter((tip) => tip.startsWith(head)))).toEqual([
      ["Tip: エレベーターに乗っている時に揺れを感じたら、全ての階のボタンを押して、最初に停止した階で降りましょう。"],
      ["Tip: 噴火警報は、噴火に伴って命に危険を及ぼす現象の発生やその拡大が予想される場合に、警戒が必要な範囲を示して発表されます。噴火速報は噴火の事実をいち早く知らせる情報です。用途と対応が異なります。"],
    ]);
  });
});
