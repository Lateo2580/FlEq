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
    const startsWith = (head: string) => tips.filter((tip) => tip.startsWith(head));
    expect([tips.filter((tip) => /再接続|ソケット/.test(tip)), startsWith("Tip: status で"), startsWith("Tip: retry は"), startsWith("Tip: summary on で")]).toEqual([
      [],
      ["Tip: status で接続状態や socketId、繋ぎ直しの試行回数を確認できます。"],
      ["Tip: retry は切断中に手動で繋ぎ直しを試す時に使えます。"],
      ["Tip: summary on で情報の定期要約を有効にできます。summary now で今すぐ要約を確認することもできます。"],
    ]);
  });
});
