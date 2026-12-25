import { promises as fileSystem } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { DiagnosticEvent, ShutdownSummary } from "../../contracts/p2-shared-runtime.types";
import { PersistentDiagnosticSink, projectParserDiagnostic } from "../../src/checkpoint/persistent-diagnostic-sink";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { nodeDiagnosticFileSystem } from "../../src/runtime/composition-root";

const temporary: string[] = [];
const shutdownSummary: ShutdownSummary = { code: 0, requestedAt: 1_000, finalizationAt: 1_000, completedAt: 1_000, acceptedThroughSequence: 0,
  pendingInputs: 0, inFlightInputs: 0, persistence: {}, reasons: [], droppedDiagnostics: { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 } };

async function directory(): Promise<string> {
  const path = await fileSystem.mkdtemp(join(tmpdir(), "fleq-a3-diagnostic-"));
  temporary.push(path);
  return path;
}

afterEach(async () => {
  for (const path of temporary.splice(0)) await fileSystem.rm(path, { recursive: true, force: true });
});

describe("P2 persistent diagnostic sink", () => {
  it("P2-A3-T07 contractBoundary / AC07: bounded JSONL survives restart, filters safely and contains no extra secrets", async () => {
    const path = await directory();
    const failures: DiagnosticEvent[] = [];
    const sink = new PersistentDiagnosticSink(path, nodeDiagnosticFileSystem(), () => 2_000,
      (message) => failures.push(message));
    const first = {
      timestamp: 1_000, level: "WARN", component: "parser", reason: "xmlInvalid", runId: "run",
      inputId: "x".repeat(9_000), token: "secret-token", raw: "<Report>secret</Report>",
    } satisfies DiagnosticEvent & { token: string; raw: string };
    expect(sink.enqueueDiagnostic(first).kind).toBe("accepted");
    sink.enqueueDiagnostic({ timestamp: 1_000, level: "ERROR", component: "checkpoint",
      reason: "checkpointWriteFailed", runId: "run", unit: "U-F", generation: 2 });
    const eviction: DiagnosticEvent = { timestamp: 1_001, level: "WARN", component: "eew",
      reason: "eewCapacityEvicted", runId: "run", unit: "U-E", count: 1 };
    expect(sink.enqueueDiagnostic(eviction).kind).toBe("accepted");
    await sink.flush();
    expect(failures).toEqual([]);

    const name = (await fileSystem.readdir(path))[0];
    const lines = (await fileSystem.readFile(join(path, name), "utf8")).trim().split("\n");
    expect(lines.every((line) => Buffer.byteLength(`${line}\n`) <= 8192)).toBe(true);
    expect(lines.join("\n")).not.toContain("secret-token");
    expect(lines.join("\n")).not.toContain("<Report>");
    expect(lines[0]).toContain("[truncated:fieldLimit]");

    await fileSystem.appendFile(join(path, name), '{"timestamp":');
    const restarted = new PersistentDiagnosticSink(path, nodeDiagnosticFileSystem(), () => 2_000, () => {});
    expect((await restarted.readDiagnostics({ unit: "U-E", limit: 256 })).records).toEqual([eviction]);
    expect(await restarted.readDiagnostics({ level: "ERROR", unit: "U-F", limit: 256 })).toMatchObject({
      records: [{ timestamp: 1_000, level: "ERROR", unit: "U-F", generation: 2 }], truncated: false,
    });
    const ordered = await restarted.readDiagnostics({ fromTimestampMs: 1_000, throughTimestampMs: 1_000, limit: 1 });
    expect(ordered.records).toHaveLength(1);
    expect(ordered.truncated).toBe(true);
    await expect(restarted.readDiagnostics({ limit: 0 })).rejects.toThrow(RangeError);
    await expect(restarted.readDiagnostics({ fromTimestampMs: 2, throughTimestampMs: 1, limit: 1 }))
      .rejects.toThrow(RangeError);

    expect(projectParserDiagnostic({ inputId: "id", reason: "xmlInvalid", encodedByteLength: 10,
      expandedByteLength: 20, operation: { kind: "undetermined", sources: {} } }, "run", 3_000))
      .toMatchObject({ event: { timestamp: 3_000, reason: "xmlInvalid", runId: "run" },
        encodedByteLength: 10, expandedByteLength: 20 });
    const next = { ...eviction, timestamp: 1_002 };
    restarted.enqueueDiagnostic(next);
    expect((await restarted.readDiagnostics({ unit: "U-E", limit: 256 })).records).toEqual([eviction, next]);
    expect(await fileSystem.readFile(join(path, name), "utf8"))
      .toBe(lines.join("\n") + '\n{"timestamp":\n' + JSON.stringify(next) + "\n");
  });

  it("P2-A3-T07 contractBoundary / AC07: queue pressure and sink failure drop finitely without recursion", async () => {
    const removed: string[] = [];
    const retained: DiagnosticFileSystem = {
      async readLastByte() { return null; },
      async mkdir() {}, async appendFile() {}, async writeFile() {}, async rename() {},
      async readFile() { throw new Error("retention must not read saved records"); },
      async files() { return [
        { name: "diagnostics-1970-01-01.jsonl", size: 1, mtimeMs: 8 * 24 * 60 * 60 * 1000 },
        { name: "diagnostics-1970-01-09.jsonl", size: 101 * 1024 * 1024, mtimeMs: 0 },
      ].filter((file) => !removed.includes(join("/retention", file.name))); },
      async unlink(path) { removed.push(path); },
    };
    const retention = new PersistentDiagnosticSink("/retention", retained,
      () => 8 * 24 * 60 * 60 * 1000, () => {});
    retention.enqueueDiagnostic({ timestamp: 1, level: "INFO", component: "retention",
      reason: "shutdownStarted", runId: "run" });
    await retention.flush();
    expect(removed).toEqual([
      join("/retention", "diagnostics-1970-01-01.jsonl"), join("/retention", "diagnostics-1970-01-09.jsonl"),
    ]);


    const held: DiagnosticFileSystem = {
      async readLastByte() { return null; },
      async mkdir() {}, async appendFile() { await new Promise<void>(() => {}); },
      async writeFile() {},
      async rename() {},
      async readFile() { return ""; }, async files() { return []; }, async unlink() {},
    };
    const bounded = new PersistentDiagnosticSink("/virtual", held, () => 0, () => {});
    let last;
    for (let index = 0; index <= 256; index += 1) last = bounded.enqueueDiagnostic({ timestamp: index,
      level: "WARN", component: "queue", reason: "diagnosticQueueOverflow", runId: "run", inputId: String(index) });
    expect(last).toMatchObject({ kind: "dropped", reason: "itemLimit", level: "WARN", count: 1 });
  });

  it("P2-A3-T07B contractBoundary / AC07: queue and JSON records enforce the 1 MiB byte budget independently of item count", async () => {
    const path = await directory();
    const sink = new PersistentDiagnosticSink(path, nodeDiagnosticFileSystem(), () => 1_000, () => {});
    const large = (index: number): DiagnosticEvent => ({ timestamp: 1_000, level: "WARN", reason: "xmlInvalid",
      component: "c".repeat(3_000), runId: "r".repeat(3_000), inputId: `${index}:${"i".repeat(3_000)}`,
      attemptId: "a".repeat(3_000) });
    for (let batch = 0; batch < 2; batch += 1) {
      for (let index = 0; index < 100; index += 1)
        expect(sink.enqueueDiagnostic(large(batch * 100 + index)).kind).toBe("accepted");
      await sink.flush();
    }
    const read = await sink.readDiagnostics({ limit: 256 });
    expect(read.truncated).toBe(true);
    expect(read.records.length).toBeLessThan(200);
    expect(read.encodedByteLength).toBe(Buffer.byteLength(JSON.stringify(read.records)));
    expect(read.encodedByteLength).toBeLessThanOrEqual(1024 * 1024);
    let last;
    for (let index = 0; index < 200; index += 1) last = sink.enqueueDiagnostic(large(200 + index));
    expect(last).toMatchObject({ kind: "dropped", reason: "byteLimit" });
    await sink.flush();
  });

  it("P3-DSR-T03 contractBoundary / P3-DSR-AC03: a sink that keeps failing retries batch by batch and reports once", async () => {
    let appends = 0;
    let reach!: () => void;
    const reached = new Promise<void>((resolve) => { reach = resolve; });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const broken: DiagnosticFileSystem = {
      async readLastByte() { return null; },
      async mkdir() {},
      async appendFile() {
        appends += 1;
        if (appends === 1) { reach(); await gate; }
        throw new Error("disk unavailable");
      },
      async writeFile() {}, async rename() {}, async readFile() { return ""; },
      async files() { return []; }, async unlink() {},
    };
    const failures: DiagnosticEvent[] = [];
    const sink: PersistentDiagnosticSink = new PersistentDiagnosticSink("/virtual", broken, () => 0, (event) => {
      failures.push(event);
      sink.enqueueDiagnostic(event);
    });
    const event = (timestamp: number, level: "WARN" | "ERROR", inputId: string): DiagnosticEvent =>
      ({ timestamp, level, component: "checkpoint", reason: "checkpointWriteFailed", runId: "run", inputId });
    sink.enqueueDiagnostic(event(0, "ERROR", "A"));
    const flushing = sink.flush();
    await reached;
    expect(sink.enqueueDiagnostic(event(1, "WARN", "B")).kind).toBe("accepted");
    open();
    await flushing;
    // 試し直しは finally が起こした別の flush が持つことがあるので、それも待つ。
    await sink.flush();
    expect(appends).toBe(2);
    expect(sink.droppedCounts()).toMatchObject({ ERROR: 1, WARN: 1 });
    expect(failures).toEqual([expect.objectContaining({ reason: "diagnosticSinkFailed", count: 1 })]);
    expect(sink.enqueueDiagnostic(event(2, "ERROR", "C")).kind).toBe("accepted");
    await sink.flush();
    expect(appends).toBe(3);
    expect(failures).toHaveLength(1);
  });

  it("P3-DSR-T04・P4-TOUT-T02 contractBoundary / P3-DSR-AC06・P4-TOUT-AC01 (2): a partly written failed append still reclaims old files, and nothing is appended until the reclaim passes", async () => {
    const root = "/virtual";
    const saved = new Map<string, string>();
    let appends = 0;
    let unlinkFails = false;
    let appendFails = true;
    const partial: DiagnosticFileSystem = {
      async mkdir() {},
      async readLastByte(path) { return Buffer.from(saved.get(path) ?? "").at(-1) ?? null; },
      async appendFile(path, data) {
        appends += 1;
        if (!appendFails) { saved.set(path, (saved.get(path) ?? "") + data); return; }
        saved.set(path, (saved.get(path) ?? "") + data.slice(0, Math.floor(data.length / 2)));
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      },
      async writeFile() {}, async rename() {}, async readFile() { return ""; },
      async files() {
        return [...saved].map(([path, content]) =>
          ({ name: path.slice(root.length + 1), size: Buffer.byteLength(content), mtimeMs: 0 }));
      },
      async unlink(path) { if (unlinkFails) throw new Error("EACCES"); saved.delete(path); },
    };
    const failures: DiagnosticEvent[] = [];
    const now = Date.parse("2026-11-13T12:00:00Z");
    const sink = new PersistentDiagnosticSink(root, partial, () => now, (event) => failures.push(event));
    await sink.flush();
    const daily = (date: string) => join(root, `diagnostics-${date}.jsonl`);
    const error = (inputId: string): DiagnosticEvent =>
      ({ timestamp: now, level: "ERROR", component: "checkpoint", reason: "checkpointWriteFailed", runId: "run", inputId });

    saved.set(daily("2026-11-05"), "{}\n");
    sink.enqueueDiagnostic(error("A"));
    await sink.flush();
    expect(saved.has(daily("2026-11-05"))).toBe(false);
    expect(sink.enqueueDiagnostic(error("B")).kind).toBe("accepted");
    await sink.flush();

    unlinkFails = true;
    saved.set(daily("2026-11-04"), "{}\n");
    const attempts = appends;
    for (const inputId of ["C", "D"]) {
      expect(sink.enqueueDiagnostic(error(inputId)).kind).toBe("accepted");
      await sink.flush();
    }
    expect(appends).toBe(attempts);
    expect(sink.droppedCounts().ERROR).toBe(4);

    unlinkFails = appendFails = false;
    sink.enqueueDiagnostic(error("E"));
    await sink.flush();
    expect([...saved.keys()]).toEqual([daily("2026-11-13")]);
    expect(saved.get(daily("2026-11-13"))!.endsWith(`\n${JSON.stringify(error("E"))}\n`)).toBe(true);
    expect(sink.droppedCounts().ERROR).toBe(4);
    expect(failures).toEqual([expect.objectContaining({ reason: "diagnosticSinkFailed" })]);
  });

  it("P4-TOUT-T01 regression / P4-TOUT-AC01 (1)(3): one failed listing at startup loses nothing that follows, and is reported once", async () => {
    const path = await directory();
    const node = nodeDiagnosticFileSystem();
    let listings = 0;
    const failures: DiagnosticEvent[] = [];
    const sink = new PersistentDiagnosticSink(path, { ...node, async files(directory) {
      listings += 1;
      if (listings === 1) throw new Error("EIO");
      return node.files(directory);
    } }, () => 2_000, (event) => failures.push(event));
    await sink.flush();
    const events = [1, 2, 3, 4, 5].map((index): DiagnosticEvent => ({ timestamp: 1_000 + index, level: "WARN", component: "parser", reason: "xmlInvalid", runId: "run", inputId: `input-${index}` }));
    for (const event of events) sink.enqueueDiagnostic(event);
    await sink.flush();
    const saved = await fileSystem.readFile(join(path, "diagnostics-1970-01-01.jsonl"), "utf8").catch(() => "");
    expect(saved.split("\n").filter((line) => line !== "").map((line): unknown => JSON.parse(line))).toEqual(events);
    expect(listings).toBe(2);
    await sink.persistShutdownSummary(shutdownSummary);
    expect(JSON.parse(await fileSystem.readFile(join(path, "shutdown-summary.json"), "utf8"))).toEqual(shutdownSummary);
    expect(failures).toEqual([expect.objectContaining({ reason: "diagnosticSinkFailed" })]);
  });

  it("P4-TOUT-T02 contractBoundary / P4-TOUT-AC01 (2)(4): the reclaim counts exactly the bytes about to be written, takes the oldest day first, and a summary cut by its deadline is not a sink failure", async () => {
    const path = await directory();
    const node = nodeDiagnosticFileSystem();
    const now = Date.parse("2026-11-13T12:00:00Z");
    const failures: DiagnosticEvent[] = [];
    let active = true;
    const event: DiagnosticEvent = { timestamp: now, level: "WARN", component: "parser", reason: "xmlInvalid", runId: "run" };
    const lineBytes = Buffer.byteLength(`${JSON.stringify(event)}\n`);
    let oldSize = 100 * 1024 * 1024 - lineBytes;
    const atAppend: string[][] = [];
    const sink = new PersistentDiagnosticSink(path, { ...node,
      async files(directory) { return (await node.files(directory)).map((file) => file.name === "diagnostics-2026-11-12.jsonl" ? { ...file, size: oldSize } : file); },
      async appendFile(file, data) { atAppend.push((await fileSystem.readdir(path)).sort()); await node.appendFile(file, data); },
      async writeFile(file, data) { await node.writeFile(file, data); active = false; },
    }, () => now, (event) => failures.push(event));
    await fileSystem.writeFile(join(path, "diagnostics-2026-11-12.jsonl"), "{}\n");
    await sink.flush();
    // 8 日前の行は書かれず、上限いっぱいの前の日の file を押し出さない。
    sink.enqueueDiagnostic({ ...event, timestamp: now - 8 * 24 * 60 * 60 * 1000 });
    await sink.flush();
    expect(await fileSystem.readdir(path)).toEqual(["diagnostics-2026-11-12.jsonl"]);
    // 足してちょうど 100 MiB なら消さない。
    sink.enqueueDiagnostic(event);
    await sink.flush();
    expect((await fileSystem.readdir(path)).sort()).toEqual(["diagnostics-2026-11-12.jsonl", "diagnostics-2026-11-13.jsonl"]);
    // 越えるなら、追記の前に消えている。
    oldSize -= lineBytes - 1;
    sink.enqueueDiagnostic(event);
    await sink.flush();
    expect(atAppend).toEqual([["diagnostics-2026-11-12.jsonl"], ["diagnostics-2026-11-13.jsonl"]]);
    expect(await fileSystem.readFile(join(path, "diagnostics-2026-11-13.jsonl"), "utf8")).toBe(`${JSON.stringify(event)}\n`.repeat(2));
    expect(sink.droppedCounts()).toEqual({ DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 });
    // 時計が戻った日の、改行の無い 1 byte の file: 消せば改行も要らず、行はちょうど 100 MiB に収まるので残る。
    await fileSystem.unlink(join(path, "diagnostics-2026-11-13.jsonl"));
    await fileSystem.writeFile(join(path, "diagnostics-2026-11-12.jsonl"), "{}\n");
    await fileSystem.writeFile(join(path, "diagnostics-2026-11-11.jsonl"), "{");
    oldSize = 100 * 1024 * 1024 - lineBytes;
    const earlier = { ...event, timestamp: now - 2 * 24 * 60 * 60 * 1000 };
    sink.enqueueDiagnostic(earlier);
    await sink.flush();
    expect((await fileSystem.readdir(path)).sort()).toEqual(["diagnostics-2026-11-11.jsonl", "diagnostics-2026-11-12.jsonl"]);
    expect(await fileSystem.readFile(join(path, "diagnostics-2026-11-11.jsonl"), "utf8")).toBe(`${JSON.stringify(earlier)}\n`);
    // 7 日を過ぎた日の行は、同じ回のほかの日の追記が失敗しても、入った順によらず失った数に入らない。
    for (const days of [[0, 8], [8, 0]]) {
      const failing = new PersistentDiagnosticSink(path, { ...node, async appendFile() { throw new Error("ENOSPC"); } }, () => now, () => {});
      for (const day of days) failing.enqueueDiagnostic({ ...event, timestamp: now - day * 24 * 60 * 60 * 1000 });
      await failing.flush();
      expect(failing.droppedCounts().WARN).toBe(1);
    }

    await expect(sink.persistShutdownSummary(shutdownSummary, () => active)).rejects.toThrow("diagnostic sink unavailable");
    expect(failures).toEqual([]);
  });
});
