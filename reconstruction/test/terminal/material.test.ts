import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AcquisitionOrigin } from "../../contracts/p1-parser-boundary.types";
import type { ClockReading } from "../../contracts/p2-shared-runtime.types";
import type { ParserEnvelope } from "../../contracts/p3-execution-split.types";
import { ingestXmlData } from "../../src/ingress/ingress";
import { linkedUnitCodecs } from "../../src/runtime/composition-root";
import { harnessedRoot, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";

const directories: string[] = [], roots: { root: Harness["root"]; clock: ClockReading }[] = [];
// submit が例外で終わっても、通知の timer（固定の時計では満了せず張り直し続ける）を止め、診断の書き出しを待ってから消す（rm と競うと ENOTEMPTY）。
afterEach(async () => {
  try { for (const { root, clock } of roots.splice(0)) try { await root.shutdownRuntime(0, clock); } finally { await root.diagnostics.flush(); } }
  finally { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); }
});
function config() {
  const path = mkdtempSync(join(tmpdir(), "fleq-terminal-"));
  directories.push(path);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"),
    legacyStateDirectory: join(path, "legacy"), diagnosticDirectory: join(path, "diagnostics") } as const;
}
// owner-harness の envelope と同じ形で、取得の origin を選べるもの。
function input(headType: string, inputId: string, path: string, origin: AcquisitionOrigin, sequence: number, clock: ClockReading, rewrite: (xml: string) => string = (xml) => xml): ParserEnvelope {
  const entered = ingestXmlData({ kind: "replay", inputId, inputSequence: sequence, receivedAt: clock.wallTimeMs, origin, headType,
    body: Buffer.from(rewrite(readFileSync(`test/fixtures/${path}`, "utf8"))) });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  return { messageId: inputId, runId: "run-terminal", t0MonotonicMs: clock.monotonicMs, enqueuedMonotonicMs: clock.monotonicMs,
    priorityReason: headType === "VXSE45" ? "eewCandidate" : "normal", payload: { kind: "parser", item: entered.item } };
}

describe("P3-TO-T08 材料を作る入力（AC01 (2)）", () => {
  it("採った live の報だけが返信の terminal を持ち、duplicate・U-E・取り直しの本文は null", async () => {
    // 時計は VXSE53 の発表の直後（古い報を期限切れの記憶にしない）。
    const clock: ClockReading = { wallTimeMs: Date.parse("2010-01-25T16:19:30+09:00"), monotonicMs: 1 };
    const h = harnessedRoot(config(), linkedUnitCodecs, { clock: () => clock });
    roots.push({ root: h.root, clock });
    await startHarness(h, "run-terminal");
    await submit(h, input("VXSE53", "quake-1", "32-35_04_04_240613_VXSE53.xml", "live", 1, clock));
    await submit(h, input("VXSE53", "quake-2", "32-35_04_04_240613_VXSE53.xml", "live", 2, clock));
    await submit(h, input("VXSE45", "eew-1", "77_01_01_240613_VXSE45.xml", "live", 3, clock));
    await submit(h, input("VXSE53", "recovered-1", "32-35_01_03_240613_VXSE53.xml", "recovery", 4, clock));
    const terminals = new Map(h.delivered.flatMap(({ reply }) => reply.kind === "inputDone" ? [[reply.settlement.inputId, reply.terminal] as const] : []));
    expect(terminals.get("quake-1")?.kind).toBe("seismic");
    expect([...terminals].filter(([id]) => id !== "quake-1")).toEqual([["quake-2", null], ["eew-1", null], ["recovered-1", null]]);
  });
});

describe("P3-TL5-T02 owner-host の満潮の報と拒否の報", () => {
  it("満潮の報は reply.terminal が tsunami、U-T が拒否する報（EventID なし）は null", async () => {
    const clock: ClockReading = { wallTimeMs: Date.parse("2011-03-11T14:50:00+09:00"), monotonicMs: 1 };
    const h = harnessedRoot(config(), linkedUnitCodecs, { clock: () => clock });
    roots.push({ root: h.root, clock });
    await startHarness(h, "run-terminal");
    const tide = "32-39_11_03_250206_VTSE51.xml";
    await submit(h, input("VTSE51", "tide-ok", tide, "live", 1, clock));
    await submit(h, input("VTSE51", "tide-rejected", tide, "live", 2, clock, (xml) => xml.replace(/<EventID>.*<\/EventID>/, "")));
    const terminals = new Map(h.delivered.flatMap(({ reply }) => reply.kind === "inputDone" ? [[reply.settlement.inputId, reply.terminal?.kind ?? null] as const] : []));
    expect([...terminals]).toEqual([["tide-ok", "tsunami"], ["tide-rejected", null]]);
  });
});
