import { describe, expect, it, vi } from "vitest";

import type { TerminalReport } from "../../contracts/p3-terminal-output.types";
import type { OwnerReply } from "../../contracts/p3-execution-split.types";
import { createRenderer } from "../../src/terminal/format";
import type { TerminalBatch, TerminalUnit } from "../../src/terminal/format";
import { createTerminalOutput, estimate } from "../../src/terminal/output";
import { at, eewOutcome, eewUnits, harness, inputDoneOf, reportOf } from "./terminal-fixture";

const MIB = 1024 * 1024;
// 返事を返さない writer。release で 1 回分ずつ返す（試験の writer は main で動く、AC02 (5)）。
function heldWriter() {
  const batches: TerminalBatch[] = [];
  const waiting: (() => void)[] = [];
  return { batches, write: (batch: TerminalBatch, done: () => void) => { batches.push(batch); waiting.push(done); },
    release: () => { while (waiting.length > 0) waiting.shift()!(); } };
}
const inputDone = (terminal: TerminalReport): Extract<OwnerReply, { kind: "inputDone" }> => ({
  kind: "inputDone", settlement: { kind: "parser", messageId: "m", runId: "r", encodedByteLength: 0, startedMonotonicMs: 0, completedMonotonicMs: 0,
    inputId: "i", inputSequence: 1 }, processingStartedMs: 0, marks: { ingressJsonMs: null, base64DecodeMs: null, decompressionMs: null,
    fullXmlParseMs: null, metadataSpecialValueMs: null, domainExtractionMs: null, workerTransferMs: null }, decode: null, heap: null,
  inputGenerations: null, generationRaisedMs: null, terminal,
  output: { units: [], outcomes: [], displayChanges: [], confirmationEvidence: [], retiredEvents: [], diagnostics: [] },
});

describe("P3-TO-T06 列の上限（O02、AC02 (3)・AC08 (1)）", () => {
  // P4-TOUT-T07 acceptance / P4-TOUT-AC05: 緊急地震速報・津波・地震と、気象・返事を混ぜて積む。先頭の 1 行だけが送られて返事待ち。
  const [eew] = eewUnits(["77_01_01_240613_VXSE45.xml"])[0];
  const quake = reportOf("32-35_01_03_240613_VXSE53.xml", "U-Q"), wave = reportOf("32-39_11_02_250206_VTSE41.xml", "U-T"), weather = reportOf("18_00_01_260830_VPWW55_fukui_L5.xml", "U-W");
  const long = (report: TerminalReport, id: string): TerminalReport => ({ ...report, head: { ...report.head, headline: `${id}${"x".repeat(8 * 1024)}` } });
  function mixed() {
    const writer = heldWriter(), terminal = createTerminalOutput({ write: writer.write });
    const kept: TerminalUnit[] = [], others: TerminalUnit[] = [], pushed: TerminalUnit[] = [];
    const add = (to: TerminalUnit[], unit: TerminalUnit) => { to.push(unit); pushed.push(unit); };
    const report = (to: TerminalUnit[], value: TerminalReport) => { terminal.sink.inputDone(inputDone(value)); add(to, { kind: "report", report: value, prompt: null }); };
    terminal.line("先頭");
    return { writer, terminal, kept, others, pushed,
      wave: (id: string) => { report(kept, long(wave, id)); },
      quake: (id: string) => { report(kept, long(quake, id)); },
      weather: (id: string) => { report(others, long(weather, id)); },
      reply: (id: string, size = 8 * 1024) => { const text = `${id}${"y".repeat(size)}`; expect(terminal.line(text)).toBeUndefined(); add(others, { kind: "line", text }); },
      eew: () => {
        if (eew.kind !== "eew") throw new Error(eew.kind);
        terminal.sink.inputDone(inputDoneOf("eew", null, [eewOutcome(eew.subject)]));
        add(kept, { ...eew, nowMs: expect.any(Number) as never });
      },
      // 返事を全部返し、先頭の 1 行の後に出た単位と省いた件数を返す。
      flush: () => {
        for (let from = 0; from !== writer.batches.length;) { from = writer.batches.length; writer.release(); }
        const [first, ...rest] = writer.batches, written = rest.flatMap((batch) => batch.units);
        expect(first.units).toEqual([{ kind: "line", text: "先頭" }]);
        // 列の中身は 1 MiB を越えず、件数は次の書き出しの頭にだけ載る。落とした単位と送り終えた単位は参照を残さない。
        expect(written.reduce((total, unit) => total + estimate(unit), 0)).toBeLessThanOrEqual(MIB);
        expect(rest.slice(1).every((batch) => batch.dropped === 0)).toBe(true);
        expect(rest[0].dropped + written.length).toBe(pushed.length);
        expect(terminal.held()).toBe(0);
        expect(createRenderer(0).render(rest[0]).split("\n")[0]).toBe(`（表示が間に合わなかったため、${rest[0].dropped} 件の表示を省きました）`);
        return written;
      } };
  }

  it("1 MiB を越えると気象の報と返事が種類によらず古い順に落ち、緊急地震速報・津波・地震は全部残って、届いた順に出る", async () => {
    const m = mixed();
    m.eew();
    for (let index = 0; index < 40; index += 1) { m.weather(`w${index}`); if (index % 4 === 0) m.wave(`t${index}`); m.reply(`r${index}`); m.quake(`q${index}`); }
    const held = m.terminal.held(), written = m.flush();
    expect(held).toBe(written.length);
    const left = written.length - m.kept.length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(m.others.length);
    const gone = new Set(m.others.slice(0, m.others.length - left));
    expect(written).toEqual(m.pushed.filter((unit) => !gone.has(unit)));
    await m.terminal.close();
  });

  it("「ほか」を全部落としても足りなければ 3 分野の古い順に落ち、3 分野で埋まった列に入れた返事はそれだけが落ちる", async () => {
    const m = mixed();
    m.eew();
    m.weather("w");
    for (let index = 0; index < 80; index += 1) { m.quake(`q${index}`); m.wave(`t${index}`); }
    // 3 分野の 1 報より大きくして、残りの隙間に入らないようにする。
    m.reply("r", 64 * 1024);
    const written = m.flush();
    expect(written.length).toBeGreaterThan(0);
    expect(written).toEqual(m.kept.slice(-written.length));
    await m.terminal.close();
  });

  it("津波の処理できなかった電文の表示は残り、南海トラフの処理できなかった電文の表示は先に落ちる", async () => {
    const m = mixed();
    const card = (unit: "U-T" | "U-N", headType: string) => {
      const shown = { kind: "unreadable", inputId: unit, headType, operation: "normal", receivedAt: 0, reason: "requiredStructureInvalid", title: null, headline: null,
        reportDateTimeRaw: null, rawCut: false, count: 1, hasRaw: true } as const;
      const shared = { semanticRevision: "", contentRevision: "", subjects: [], unreadableCards: [shown] }, none = { items: [], omitted: 0 };
      const view = unit === "U-T" ? { ...shared, unit, forecasts: [], observations: [], closedObservations: { normal: none, training: none, test: none } } : { ...shared, unit, currents: [], information: [] };
      m.terminal.sink.inputDone(inputDoneOf(unit, null, [], [{ unit, persistence: { kind: "saved", currentGeneration: 0, savedGeneration: 0, savedCapturedAt: null, savedAckAt: null, dirtySince: null },
        pendingIntents: null, losses: null, view }]));
      m.pushed.push({ kind: "unreadable", card: shown, prompt: null });
    };
    card("U-T", "VTSE41");
    card("U-N", "VYSE50");
    for (let index = 0; index < 140; index += 1) m.reply(`r${index}`);
    expect(m.flush().flatMap((unit) => unit.kind === "unreadable" ? [unit.card.headType] : [])).toEqual(["VTSE41"]);
    await m.terminal.close();
  });

  it("1 MiB より大きい 1 つの返事は積まずに数え、前に積んだ単位は落とさない", async () => {
    const writer = heldWriter();
    const terminal = createTerminalOutput({ write: writer.write });
    for (const text of ["a", "b", "c"]) terminal.line(text);
    terminal.line("y".repeat(MIB + 1));
    writer.release();
    expect(writer.batches.slice(1).map((batch) => [batch.dropped, batch.units])).toEqual([
      [1, [{ kind: "line", text: "b" }, { kind: "line", text: "c" }]]]);
    await terminal.close();
  });
});

// P3-TL8-T04 acceptance (AC04 (6)): 落とす場面は共通の harness（write がその場で done）では作れないので、ここの heldWriter で作る。
describe("P3-TL8-T04 列が覚えた全国の集約通報の単位を落とした後", () => {
  it("書き出し中に積んだ VPWS50 の単位が、合わせて 1 MiB を越える数える単位に押し出されると、次の同じ報は出る", async () => {
    const writer = heldWriter();
    const terminal = createTerminalOutput({ write: writer.write });
    const report = reportOf("15_18_01_250630_VPWS50.xml", "U-W");
    terminal.line("a");
    terminal.sink.inputDone(inputDone(report));
    // 見積もりがちょうど 1 MiB の行（kind・text の鍵と入れ物で 20 byte）。積むには前の VPWS50 の単位を落とす。
    terminal.line("y".repeat(MIB - 20));
    writer.release();
    writer.release();
    terminal.sink.inputDone(inputDone(report));
    writer.release();
    expect(writer.batches.map((batch) => [batch.dropped, batch.units.map((unit) => unit.kind)])).toEqual([[0, ["line"]], [1, ["line"]], [0, ["report"]]]);
    await terminal.close();
  });

  it("P4-TOUT-T07 / P4-TOUT-AC05 (4): 列の途中から落ちた後も、次の同じ報は出る", async () => {
    const writer = heldWriter();
    const terminal = createTerminalOutput({ write: writer.write });
    const report = reportOf("15_18_01_250630_VPWS50.xml", "U-W"), quake = reportOf("32-35_01_03_240613_VXSE53.xml", "U-Q");
    terminal.line("a");
    for (const next of [quake, report, quake]) terminal.sink.inputDone(inputDone(next));
    // 地震の 2 報と合わせてちょうど 1 MiB の行（kind・text の鍵と入れ物で 20 byte）。
    terminal.line("y".repeat(MIB - 20 - 2 * estimate({ kind: "report", report: quake, prompt: null })));
    terminal.sink.inputDone(inputDone(report));
    writer.release();
    writer.release();
    writer.release();
    const sent = writer.batches.slice(1);
    expect([sent[0].dropped, sent.flatMap((batch) => batch.units.map((unit) => unit.kind === "report" ? unit.report.head.headType : unit.kind))]).toEqual([2, ["VXSE53", "VXSE53", "VPWS50"]]);
    await terminal.close();
  });
});

// P3-CLI-T19 contractBoundary (P3-CLI-AC27 (2)(3)・AC23)
describe("P3-CLI-T19 入力の行の書き直しと tips・drained", () => {
  it("入力の行を 1 秒ごとに書き直しても tips の待ちは延びず、drained は worker の書き込みが終わるまで false", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(21, 0, 0));
    try {
      const h = harness({ tipInterval: 1 });
      h.attach();
      for (let second = 1; second <= 61; second += 1) {
        h.output.output.write(`\r\x1b[0JFlEq [● 00:00:${String(second % 60).padStart(2, "0")}]> `);
        vi.advanceTimersByTime(1_000);
      }
      expect(h.lines.filter((line) => line.includes("Tip:"))).toHaveLength(1);
      await h.output.close();
    } finally { vi.useRealTimers(); }
    const writer = heldWriter();
    const terminal = createTerminalOutput({ write: writer.write });
    terminal.line("a");
    expect([terminal.held(), terminal.drained()]).toEqual([0, false]);
    writer.release();
    expect(terminal.drained()).toBe(true);
    await terminal.close();
  });
});
