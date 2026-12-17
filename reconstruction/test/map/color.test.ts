import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { COLORS, REGION_LINE } from "../../src/display/screen/tokens";

const REPO = join(__dirname, "../../..");
const lines = (path: string): string[] => readFileSync(join(REPO, path), "utf8").split("\n");

// 期待は spec と契約の表の字から取り、tokens.ts から作らない（P4-COLOR-T01・T02）
const spec = lines("docs/specs/reconstruction-display-design.md");
const start39 = spec.findIndex((line) => line.startsWith("- DS-TOKEN-39 "));
const end39 = spec.findIndex((line, i) => i > start39 && line.startsWith("- DS-TOKEN-40 "));
const after39 = new Map(spec.slice(start39, end39).flatMap((line) => {
  const row = /^\| `([a-z0-9-]+)` \| (#[0-9a-f]{6}) \| (#[0-9a-f]{6}) \|/.exec(line);
  return row == null ? [] : [[row[1], row[3]] as const];
}));
const keep40 = new Map([...(spec[end39] ?? "").matchAll(/`([a-z0-9-]+)` (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]] as const));

// 受入条件 P4-COLOR-AC01（DS-TOKEN-39・40、表 §1）
describe("P4-COLOR-T01 COLORS は §23 の値", () => {
  it("38 色で、25 色は DS-TOKEN-39 の「後」、13 色は DS-TOKEN-40、COLORS に無いのは 8 色だけ", () => {
    expect([after39.size, keep40.size]).toEqual([32, 14]);
    const names = Object.keys(COLORS);
    expect(names).toHaveLength(38);
    for (const [name, value] of Object.entries(COLORS)) expect(value, name).toBe(after39.get(name) ?? keep40.get(name));
    expect(names.filter((name) => after39.has(name))).toHaveLength(25);
    expect(names.filter((name) => keep40.has(name))).toHaveLength(13);
    const missing = [...after39.keys(), ...keep40.keys()].filter((name) => !Object.hasOwn(COLORS, name)).sort();
    expect(missing).toEqual(["map-advisory", "open-edge", "typhoon-gale", "typhoon-storm", "volcano-2", "volcano-3", "volcano-4", "volcano-5"]);
  });
});

// 受入条件 P4-COLOR-AC02（表 §2 の「置く」の 10 行）
describe("P4-COLOR-T02 区域の境の線の表は契約の表 §2 の「置く」の行", () => {
  it("token と hex の組が「置く」の 10 行と同じ（多くも少なくもない）で、鍵は軽い段から重い段の順", () => {
    const table = lines("reconstruction/contracts/p4-display-color-tables.md");
    const rows = table.flatMap((line) => {
      const row = /^\| ([a-z0-9-]+) \| #[0-9a-f]{6} \| (#[0-9a-f]{6}) \| [0-9.]+ \| (置く|置かない) \|$/.exec(line);
      return row == null ? [] : [{ token: row[1], line: row[2], put: row[3] === "置く" }];
    });
    expect(rows).toHaveLength(13);
    const expected = rows.filter((row) => row.put).map((row) => [row.token, row.line]).sort();
    expect(expected).toHaveLength(10);
    expect(Object.entries(REGION_LINE).sort()).toEqual(expected);
    // main.ts は鍵の並びを段の重さに使う。表 §3 の「段の重さ」: 段 0・−1・−2（その行の token）がいちばん軽く、段 1〜9 は震度の順（表 §2 の int の行の順）
    const weight = table.find((line) => line.startsWith("- 段の重さ: ")) ?? "", lightest = /同じ `([a-z-]+)` の行/.exec(weight)?.[1];
    expect([weight.includes("段 1〜9 は震度の順") && weight.includes("段 0・−1・−2 は段 1〜9 のどれより軽く"), lightest]).toEqual([true, "line-region"]);
    expect(Object.keys(REGION_LINE)).toEqual([lightest, ...rows.filter((row) => row.put && row.token !== lightest).map((row) => row.token)]);
  });
});
