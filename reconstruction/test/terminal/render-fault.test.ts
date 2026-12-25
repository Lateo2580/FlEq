import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { TerminalReport } from "../../contracts/p3-terminal-output.types";
import { createRenderer } from "../../src/terminal/format";
import type { TerminalUnit } from "../../src/terminal/format";
import { createTerminalOutput } from "../../src/terminal/output";
import { eewUnits, inputDoneOf, reportOf, reportUnit } from "./terminal-fixture";

// 端末の整形が投げる報（合成）。見出し文が字でない。main の見積もりと書き手への受け渡しは通る。
const broken = (report: TerminalReport): TerminalReport => ({ ...report, head: { ...report.head, headline: 5 as never } });
const lostLine = (count: number): string => `（表示できなかった情報が ${count} 件あります）`;
const national = reportOf("15_18_01_250630_VPWS50.xml", "U-W"), weather = reportOf("18_00_01_260830_VPWW55_fukui_L5.xml", "U-W");
const VXSE45 = "77_01_01_240613_VXSE45.xml";
const print = (units: readonly TerminalUnit[], renderer = createRenderer(0), dropped = 0): string => renderer.render({ columns: 80, dropped, units });

// P4-TOUT-T05 regression / P4-TOUT-AC03
describe("P4-TOUT-T05 整形の失敗はその 1 つだけで止まる", () => {
  it("失敗した報を挟んだ 3 つは前後が入力の行ごとそのまま出て、間に件数の 1 行が入る。続けて失敗した物は 1 行にまとめ、省いた件数の行に混ぜない", () => {
    const prompt = "FlEq> sta";
    const [eew] = eewUnits([VXSE45])[0].map((unit): TerminalUnit => unit.kind === "eew" ? { ...unit, prompt } : unit);
    const bad: TerminalUnit = { kind: "report", report: broken(weather), prompt };
    const wave: TerminalUnit = { kind: "report", report: reportOf("32-39_11_02_250206_VTSE41.xml", "U-T"), prompt };
    const told = (count: number) => `\r\x1b[K${lostLine(count)}\n${prompt}`;
    expect(print([eew, bad, wave])).toBe(`${print([eew])}${told(1)}${print([wave])}`);
    expect(print([bad, bad, eew, bad], undefined, 3)).toBe(`${print([], undefined, 3)}${told(2)}${print([eew])}${told(1)}`);
  });

  it.each([["整形の始め", "family"], ["覚えを書いた後", "nextAdvisory"]])("第 2 報の整形が%sで失敗すると、第 3 報の矢印は最後に出せた第 1 報と比べる", (_where, key) => {
    const numbered = (serial: number, intensity: string) => ({ path: VXSE45, transform: (xml: string) => xml.replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`)
      .replace("<From>3</From><To>3</To>", `<From>${intensity}</From><To>${intensity}</To>`) });
    const [[one], [two], [three]] = eewUnits([VXSE45, numbered(2, "4"), numbered(3, "5-")]);
    if (two.kind !== "eew") throw new Error(two.kind);
    const failing = (value: object): object => Object.defineProperty({ ...value }, key, { enumerable: true, get() { throw new Error("broken"); } });
    const { facts } = two.subject;
    const second: TerminalUnit = { ...two, subject: { ...two.subject, facts: (key === "family" ? failing(facts) : { ...facts, report: failing(facts.report as object) }) as typeof facts } };
    const renderer = createRenderer(0);
    expect(print([one], renderer)).toContain("最大予測震度 3");
    expect(print([second], renderer)).toBe(`${lostLine(1)}\n`);
    expect(print([three], renderer)).toContain("最大予測震度 3 →  5弱");
  });

  // 本物の書き手を通す（macOS・Linux の worker と、platform を替えた Windows の子）。
  it.each(["linux", "win32"])("%s の書き手: 失敗した全国の表の次に届いた同じ表は出て、ほかの報の失敗の後は前と同じ表が出ない", async (platform) => {
    const script = `Object.defineProperty(process, "platform", { value: process.argv[1] });
      const { createTerminalOutput } = require(process.argv[2]);
      (async () => {
        const terminal = createTerminalOutput({ tipInterval: 0 });
        for (const reply of JSON.parse(require("node:fs").readFileSync(0, "utf8"))) {
          terminal.sink.inputDone(reply);
          for (let waited = 0; !terminal.drained() && waited < 20000; waited += 5) await new Promise((done) => setTimeout(done, 5));
        }
        await terminal.close();
        process.exit(0);
      })();`;
    const child = spawn(process.execPath, ["-e", script, platform, join(__dirname, "../../dist/src/terminal/output.js")], { cwd: join(__dirname, "../../.."), stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
    child.stdin.end(JSON.stringify([broken(national), national, broken(weather), national].map((report, index) => inputDoneOf(`r${index}`, report))));
    expect(await new Promise((done) => { child.once("close", done); })).toBe(0);
    expect(out.split("\n").filter((line) => line.includes("件あります") || line.startsWith("━"))).toEqual([lostLine(1), expect.stringContaining("（集約通報） 全国"), lostLine(1)]);
  });

  it("前の全国の表の整形の失敗が、その間に積んだ新しい表の覚えを消さない", async () => {
    const sent: TerminalUnit[] = [], answers: (() => void)[] = [], renderer = createRenderer(0);
    const terminal = createTerminalOutput({ tipInterval: 0, write: (batch, done) => {
      sent.push(...batch.units);
      const failed: number[] = [];
      renderer.render(batch, failed);
      answers.push(() => { done(failed); });
    } });
    if (national.kind !== "short") throw new Error(national.kind);
    const newer = { ...national, national: { rows: [], others: 0 } };
    terminal.sink.inputDone(inputDoneOf("a", broken(national)));
    terminal.sink.inputDone(inputDoneOf("b", newer));
    answers.shift()!();
    terminal.sink.inputDone(inputDoneOf("c", { ...newer }));
    while (answers.length > 0) answers.shift()!();
    expect(sent.slice(1)).toEqual([reportUnit(newer)]);
    await terminal.close();
  });
});
