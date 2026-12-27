import { join } from "node:path";

import type { ParserDiagnostic } from "../../contracts/p1-parser-boundary.types";
import type {
  DiagnosticEvent,
  DiagnosticLevel,
  DiagnosticReason,
  DiagnosticReadQuery,
  DiagnosticReadResult,
  DiagnosticSinkResult,
  ParserDiagnosticProjection,
  ShutdownSummary,
  UnitId,
} from "../../contracts/p2-shared-runtime.types";
import { completeDiagnostic, parserDiagnosticReasons } from "../runtime/runtime-diagnostic";

type DiagnosticFile = Readonly<{ name: string; size: number; mtimeMs: number }>;

type DiagnosticFileSystem = Readonly<{
  mkdir(path: string): Promise<void>;
  appendFile(path: string, data: string): Promise<void>;
  readLastByte(path: string): Promise<number | null>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  readFile(path: string): Promise<string>;
  files(path: string): Promise<readonly DiagnosticFile[]>;
  unlink(path: string): Promise<void>;
}>;

type QueueEntry = Readonly<{ event: DiagnosticEvent; line: string; bytes: number; occurrences: number }>;

const ITEM_LIMIT = 256;
const BYTE_LIMIT = 1024 * 1024;
const LINE_LIMIT = 8192;
const RETENTION_BYTES = 100 * 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const utf8 = new TextEncoder();
const levels = ["DEBUG", "INFO", "WARN", "ERROR"] as const;
const units = ["U-E", "U-Q", "U-T", "U-N", "U-W", "U-L", "U-F", "U-B", "U-M", "U-Y", "U-V", "U-R"] as const;
const diagnosticReasons = [
  ...parserDiagnosticReasons,
  "headMissing", "reportDateTimeMissing", "reportDateTimeInvalid", "identityMissing", "identityInvalid",
  "requiredStructureMissing", "requiredStructureInvalid",
  "checkpointEncodeFailed", "checkpointWriteFailed", "checkpointFileSyncFailed", "checkpointCloseFailed",
  "checkpointRenameFailed", "checkpointDirectorySyncFailed", "checkpointVerifyFailed",
  "checkpointRetryScheduled", "checkpointOverdue", "checkpointUncertain", "checkpointRestoreRejected",
  "mailboxRejectedDraining", "mailboxRejectedItemLimit", "mailboxRejectedByteLimit", "mailboxStalled",
  "mailboxLimitViolation", "shutdownStarted", "shutdownUnsavedUnits", "diagnosticSinkFailed",
  "diagnosticQueueOverflow", "snapshotNoticeCapacityExceeded", "snapshotCommonBudgetExceeded",
  "snapshotStringLimitExceeded", "weatherCurrentCapacityEvicted", "eewCapacityEvicted", "tsunamiRevisionConflict", "tsunamiCapacityEvicted",
  "seismicRevisionConflict", "seismicCapacityEvicted", "seismicStationsFolded", "nankaiRevisionConflict", "nankaiCapacityEvicted",
  "volcanoRevisionConflict", "volcanoCapacityEvicted", "landslideRevisionConflict", "landslideCapacityEvicted",
  "floodRevisionConflict", "floodCapacityEvicted",
  "briefingRevisionConflict", "briefingCapacityEvicted",
  "localBulletinsRevisionConflict", "localBulletinsCapacityEvicted",
  "typhoonRevisionConflict", "typhoonCapacityEvicted",
  "notificationAttemptFailed", "notificationExpired", "notificationExpiredClockUnverified", "notificationCapacityEvicted", "notificationAdapterIsolated",
  "notificationOutcomeUnknown", "noticeMarkEvicted", "notificationSuppressed",
  "routeIgnored", "routeNotPorted", "routeUnlisted", "ownerReplyLate",
  "dmdataSocketStarted", "dmdataSubscriptionNarrowed", "dmdataSocketListFailed", "dmdataConnectionCapacityExceeded",
  "dmdataSocketStartFailed", "dmdataSocketStartUncertain", "dmdataSocketCloseFailed", "dmdataAuthRejected",
  "dmdataErrorFrame", "connectionLivenessExpired", "ownerStopped", "ownerResponded", "unitReceiveFailed", "terminalTextFailed", "displayViewFailed",
  "eewHorizonStale", "hostClockAhead", "hostClockBehind", "hostClockUnverified", "capacityRejected",
  "weatherTimeseriesElementSkipped", "weatherTimeseriesScopeUnclear", "unreadableDropped", "unreadableReport", "recoveryFetchFailed", "recoveryLimit", "recoveryAuthRejected", "eewWindowUnverified", "seriesCapacityEvicted",
  "recoveryGenerationConflict", "recoveryBaseMissing", "recoveryClockEvidenceMissing", "recoveryOwnerStopped", "recoveryNotAdopted",
] satisfies readonly DiagnosticReason[];

function lineFor(source: DiagnosticEvent, occurrences = 1): QueueEntry {
  const event = completeDiagnostic(source, { wallTimeMs: source.timestamp, monotonicMs: 0 }, source.runId);
  const ordered: DiagnosticEvent = {
    timestamp: event.timestamp,
    level: event.level,
    component: event.component,
    reason: event.reason,
    runId: event.runId,
    ...(event.inputId == null ? {} : { inputId: event.inputId }),
    ...(event.unit == null ? {} : { unit: event.unit }),
    ...(event.generation == null ? {} : { generation: event.generation }),
    ...(event.attemptId == null ? {} : { attemptId: event.attemptId }),
    ...(event.durationMs == null ? {} : { durationMs: event.durationMs }),
    ...(event.count == null ? {} : { count: event.count }),
  };
  const line = `${JSON.stringify(ordered)}\n`;
  const bytes = utf8.encode(line).byteLength;
  if (bytes > LINE_LIMIT) throw new Error("bounded diagnostic exceeded line limit");
  return { event: Object.freeze({ ...ordered }), line, bytes, occurrences };
}

function validQuery(query: DiagnosticReadQuery): boolean {
  return Number.isInteger(query.limit) && query.limit >= 1 && query.limit <= ITEM_LIMIT
    && (query.level == null || levels.includes(query.level))
    && (query.unit == null || units.includes(query.unit))
    && (query.fromTimestampMs == null || Number.isFinite(query.fromTimestampMs))
    && (query.throughTimestampMs == null || Number.isFinite(query.throughTimestampMs))
    && (query.fromTimestampMs == null || query.throughTimestampMs == null
      || query.fromTimestampMs <= query.throughTimestampMs);
}

function parsedEvent(value: unknown): DiagnosticEvent | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  const allowed = new Set(["timestamp", "level", "component", "reason", "runId", "inputId", "unit",
    "generation", "attemptId", "durationMs", "count"]);
  if (Object.keys(event).some((key) => !allowed.has(key))
    || typeof event.timestamp !== "number" || !Number.isFinite(event.timestamp)
    || typeof event.component !== "string" || typeof event.reason !== "string"
    || !diagnosticReasons.includes(event.reason as DiagnosticReason) || typeof event.runId !== "string"
    || typeof event.level !== "string" || !levels.includes(event.level as DiagnosticLevel)) return null;
  if (event.unit != null && (typeof event.unit !== "string" || !units.includes(event.unit as UnitId))) return null;
  if (event.inputId != null && typeof event.inputId !== "string"
    || event.attemptId != null && typeof event.attemptId !== "string") return null;
  for (const key of ["generation", "durationMs", "count"] as const)
    if (event[key] != null && (typeof event[key] !== "number" || !Number.isFinite(event[key]))) return null;
  return Object.freeze({ ...event }) as unknown as DiagnosticEvent;
}

function failureKey(event: DiagnosticEvent): string | null {
  if (event.level !== "WARN" && event.level !== "ERROR") return null;
  const { timestamp: _timestamp, count: _count, ...identity } = event;
  return JSON.stringify([new Date(event.timestamp).toISOString().slice(0, 10), identity]);
}

class PersistentDiagnosticSink {
  private readonly queue: QueueEntry[] = [];
  private inFlight: readonly QueueEntry[] = [];
  private queuedBytes = 0;
  private inFlightBytes = 0;
  private flushing: Promise<void> | null = null;
  private reporting = false;
  private overflowPending = false; private failureReported = false;
  private readonly startup: Promise<void>;
  private fileOperation: Promise<void> = Promise.resolve();
  private readonly dropped: Record<DiagnosticLevel, number> = { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 };

  constructor(
    private readonly directory: string,
    private readonly fileSystem: DiagnosticFileSystem,
    private readonly readWallTime: () => number,
    private readonly reportFailure: (event: DiagnosticEvent) => void,
    // P3-C4-WRITE-COUNT（E15）: 測定の時だけ渡す。終了要約の一時 file を書く試行ごとに書く byte を受ける（包みと独立した書き手の記録）。
    private readonly onSummaryWrite?: (bytes: number) => void,
  ) {
    this.startup = this.serial(() => this.prune(this.readWallTime())).then(() => {}, () => { this.report("diagnosticSinkFailed"); });
  }

  enqueueDiagnostic(event: DiagnosticEvent): DiagnosticSinkResult {
    // A failure callback may feed the event back: never enqueue or recursively report it.
    if (this.reporting) return { kind: "dropped", reason: "sinkUnavailable", level: event.level, count: this.dropped[event.level] };
    let entry = lineFor(event);
    const key = failureKey(entry.event);
    if (key != null && entry.event.count == null) {
      const first = this.queue.find((candidate) => failureKey(candidate.event) === key && candidate.event.count == null);
      if (first != null) {
        const repeated = this.queue.findIndex((candidate) => failureKey(candidate.event) === key && candidate.event.count != null);
        entry = lineFor({ ...entry.event,
          timestamp: repeated < 0 ? entry.event.timestamp : Math.min(entry.event.timestamp, this.queue[repeated].event.timestamp),
          count: repeated < 0 ? 1
          : Math.min(Number.MAX_SAFE_INTEGER, this.queue[repeated].event.count! + 1) },
        repeated < 0 ? 1 : Math.min(Number.MAX_SAFE_INTEGER, this.queue[repeated].occurrences + 1));
        if (repeated >= 0) {
          const bytes = this.queuedBytes - this.queue[repeated].bytes + entry.bytes;
          if (bytes + this.inFlightBytes > BYTE_LIMIT) return this.drop(event.level, "byteLimit");
          this.queue[repeated] = entry;
          this.queuedBytes = bytes;
          return { kind: "accepted", queuedItems: this.queue.length + this.inFlight.length,
            queuedBytes: this.queuedBytes + this.inFlightBytes };
        }
      }
    }
    while (this.queue.length + this.inFlight.length + 1 > ITEM_LIMIT
      || this.queuedBytes + this.inFlightBytes + entry.bytes > BYTE_LIMIT) {
      const index = this.queue.findIndex((candidate) => candidate.event.level === "DEBUG") >= 0
        ? this.queue.findIndex((candidate) => candidate.event.level === "DEBUG")
        : this.queue.findIndex((candidate) => candidate.event.level === "INFO");
      if (index < 0 || levels.indexOf(this.queue[index].event.level) >= levels.indexOf(entry.event.level))
        return this.drop(event.level, this.queue.length + this.inFlight.length + 1 > ITEM_LIMIT ? "itemLimit" : "byteLimit");
      const [removed] = this.queue.splice(index, 1);
      this.queuedBytes -= removed.bytes;
      this.dropped[removed.event.level] += 1;
      this.overflowPending = true;
    }
    this.queue.push(entry);
    this.queuedBytes += entry.bytes;
    this.scheduleFlush();
    return { kind: "accepted", queuedItems: this.queue.length + this.inFlight.length,
      queuedBytes: this.queuedBytes + this.inFlightBytes };
  }

  async flush(): Promise<void> {
    await this.startup;
    if (this.flushing != null) { await this.flushing; return this.flush(); }
    this.reportOverflow();
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    this.inFlight = batch;
    this.inFlightBytes = batch.reduce((sum, entry) => sum + entry.bytes, 0);
    this.queuedBytes = 0;
    this.flushing = this.serial(async () => {
      const appended = new Set<QueueEntry>();
      try {
        await this.fileSystem.mkdir(this.directory);
        const grouped = new Map<string, QueueEntry[]>();
        for (const entry of batch) {
          const date = new Date(entry.event.timestamp).toISOString().slice(0, 10);
          const entries = grouped.get(date) ?? [];
          entries.push(entry);
          grouped.set(date, entries);
        }
        const incoming: { name: string; newline: string; content: string; entries: readonly QueueEntry[] }[] = [];
        for (const [date, entries] of grouped) {
          const name = `diagnostics-${date}.jsonl`;
          const lastByte = await this.fileSystem.readLastByte(join(this.directory, name));
          const newline = lastByte == null || lastByte === 0x0a ? "" : "\n";
          incoming.push({ name, newline, content: entries.map((entry) => entry.line).join(""), entries });
        }
        // P4-TOUT-AC01 (2): 回収が通るまで追記しない。無いと、回収が失敗し続ける間に日別の file が保存の場所を埋める。
        const reclaimed = await this.prune(this.readWallTime(), incoming);
        // 書いてもすぐ回収される日の行は書かない。書く失敗ではないので、失った数に入れず知らせない。ほかの日の追記の失敗に巻き込まれないよう、先に外す。
        for (const { name, entries } of incoming)
          if (reclaimed.get(name) === "incoming") entries.forEach((entry) => appended.add(entry));
        for (const { name, newline, content, entries } of incoming) {
          if (reclaimed.get(name) === "incoming") continue;
          await this.fileSystem.appendFile(join(this.directory, name), reclaimed.has(name) ? content : newline + content);
          entries.forEach((entry) => appended.add(entry));
        }
      } catch {
        // P4-TOUT-AC01 (1): 失うのはこの回に書けなかったまとまりだけ。次の書き出しで試し直す。
        for (const entry of batch)
          if (!appended.has(entry))
            this.dropped[entry.event.level] += entry.occurrences;
        this.report("diagnosticSinkFailed");
      } finally {
        this.inFlight = [];
        this.inFlightBytes = 0;
        this.flushing = null;
        this.reportOverflow();
        if (this.queue.length !== 0) this.scheduleFlush();
      }
    });
    await this.flushing;
    if (this.queue.length !== 0) await this.flush();
  }

  async readDiagnostics(query: DiagnosticReadQuery): Promise<DiagnosticReadResult> {
    if (!validQuery(query)) throw new RangeError("invalid diagnostic query");
    await this.flush();
    return this.serial(async () => {
      try {
        await this.prune(this.readWallTime());
        const files = (await this.fileSystem.files(this.directory))
          .filter((file) => /^diagnostics-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file.name))
          .sort((left, right) => left.name.localeCompare(right.name));
        const matches: { event: DiagnosticEvent; order: number }[] = [];
        let order = 0;
        for (const file of files) {
          const content = await this.fileSystem.readFile(join(this.directory, file.name));
          for (const line of content.split("\n")) {
            if (line === "" || utf8.encode(`${line}\n`).byteLength > LINE_LIMIT) continue;
            let value: unknown;
            try { value = JSON.parse(line); } catch { continue; }
            const event = parsedEvent(value);
            if (event == null || query.level != null && event.level !== query.level
              || query.unit != null && event.unit !== query.unit
              || query.fromTimestampMs != null && event.timestamp < query.fromTimestampMs
              || query.throughTimestampMs != null && event.timestamp > query.throughTimestampMs) continue;
            matches.push({ event, order: order++ });
          }
        }
        matches.sort((left, right) => left.event.timestamp - right.event.timestamp || left.order - right.order);
        const records: DiagnosticEvent[] = [];
        let encodedByteLength = 2; // JSON array brackets; commas are counted below.
        let truncated = false;
        for (const { event } of matches) {
          const bytes = utf8.encode(JSON.stringify(event)).byteLength + (records.length === 0 ? 0 : 1);
          if (records.length >= query.limit || encodedByteLength + bytes > BYTE_LIMIT) {
            truncated = true;
            break;
          }
          records.push(Object.freeze({ ...event }));
          encodedByteLength += bytes;
        }
        return { records: Object.freeze(records), encodedByteLength, truncated };
      } catch { this.report("diagnosticSinkFailed"); throw new Error("diagnostic sink unavailable"); }
    });
  }

  droppedCounts(): Readonly<Record<DiagnosticLevel, number>> {
    return Object.freeze({ ...this.dropped });
  }

  async persistShutdownSummary(summary: ShutdownSummary, active: () => boolean = () => true): Promise<void> {
    await this.flush();
    const persistence = Object.fromEntries((Object.entries(summary.persistence) as [UnitId,
      ShutdownSummary["persistence"][UnitId]][]).map(([unit, status]) => [unit, status?.kind === "failed"
      ? { ...status, reason: "checkpoint operation failed" } : status]));
    const record = { ...summary, persistence, reasons: summary.reasons.map((reason) =>
      /^(mailboxDrain|sideEffectFinalization|finalCheckpoint|workerClose):(failed:operationFailed|failed:ownerStopped|deadlineExceeded|remainingInputs|remainingBatches|unconfirmedNotifications|unsavedUnits|remainingWorkers)$/.test(reason)
        ? reason : "shutdown incomplete") };
    await this.serial(async () => {
      try {
        if (!active()) throw new Error("shutdown summary deadline exceeded");
        await this.fileSystem.mkdir(this.directory);
        await this.replaceFile(join(this.directory, "shutdown-summary.json"), JSON.stringify(record), active);
      } catch {
        // P4-TOUT-AC01 (4): 段の期限で切られた保存は診断の故障ではない。
        if (active()) this.report("diagnosticSinkFailed");
        throw new Error("diagnostic sink unavailable");
      }
    });
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.fileOperation.then(operation);
    this.fileOperation = result.then(() => {}, () => {});
    return result;
  }

  private async replaceFile(path: string, content: string, active: () => boolean = () => true): Promise<void> {
    const temporary = `${path}.tmp`;
    try {
      if (!active()) throw new Error("replacement deadline exceeded");
      // 置き換えるのは終了要約だけ（persistShutdownSummary）。
      this.onSummaryWrite?.(Buffer.byteLength(content));
      await this.fileSystem.writeFile(temporary, content);
      if (!active()) throw new Error("replacement deadline exceeded");
      await this.fileSystem.rename(temporary, path);
    } catch (error) {
      try { await this.fileSystem.unlink(temporary); } catch { /* preserve the original failure and file */ }
      throw error;
    }
  }

  private drop(level: DiagnosticLevel, reason: "itemLimit" | "byteLimit"): DiagnosticSinkResult {
    this.dropped[level] += 1;
    this.overflowPending = true;
    this.scheduleFlush();
    return { kind: "dropped", reason, level, count: this.dropped[level] };
  }

  private scheduleFlush(): void {
    if (this.flushing != null) return;
    queueMicrotask(() => { void this.flush(); });
  }

  private report(reason: "diagnosticSinkFailed" | "diagnosticQueueOverflow"): void {
    if (this.reporting || this.failureReported) return;
    this.reporting = true; this.failureReported ||= reason === "diagnosticSinkFailed";
    try {
      this.reportFailure(completeDiagnostic({ level: "ERROR", component: "diagnosticSink", reason,
        count: Object.values(this.dropped).reduce((sum, count) => sum + count, 0) },
      { wallTimeMs: this.readWallTime(), monotonicMs: 0 }, "diagnosticSink"));
    } catch { /* the fallback must not cause another sink failure */ }
    finally { this.reporting = false; }
  }

  private reportOverflow(): void {
    if (!this.overflowPending) return;
    this.overflowPending = false;
    this.report("diagnosticQueueOverflow");
  }

  // incoming はこれから書く分。file と同じ列に並べて古い日から外し、日ごとに最後に外した物を返す（P4-TOUT-AC01 (2)）。合計にだけ足すと、古い日の行のために新しい日の file が消える。
  private async prune(now: number, incoming: readonly Readonly<{ name: string; newline: string; content: string }>[] = []): Promise<ReadonlyMap<string, "file" | "incoming">> {
    const candidates = (await this.fileSystem.files(this.directory))
      .filter((file) => /^diagnostics-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file.name)
        || file.name === "shutdown-summary.json.tmp")
      .sort((left, right) => Number(right.name.endsWith(".tmp")) - Number(left.name.endsWith(".tmp"))
        || left.name.localeCompare(right.name));
    const dateOf = (name: string): number => Date.parse(name.slice(12, 22));
    const files: { name: string; size: number; timestamp: number; incoming?: true }[] = [];
    let cleanupFailed = false;
    for (const file of candidates) {
      const path = join(this.directory, file.name);
      if (file.name.endsWith(".tmp")) {
        // Only shutdown-summary replacement remains; serialization excludes its live tmp.
        try { await this.fileSystem.unlink(path); }
        catch {
          cleanupFailed = true;
          files.push({ name: file.name, size: file.size, timestamp: -Infinity });
        }
        continue;
      }
      // 切れた行を閉じる改行は在る file の側に数える。file が消えれば要らなくなる。
      const newline = incoming.find(({ name }) => name === file.name)?.newline ?? "";
      files.push({ name: file.name, size: file.size + newline.length, timestamp: dateOf(file.name) });
    }
    // 同じ日は、在る file が先（sort は安定）。file だけを外せば収まるなら、新しい行は残る。
    for (const { name, content } of incoming) files.push({ name, size: Buffer.byteLength(content), timestamp: dateOf(name), incoming: true });
    files.sort((left, right) => left.timestamp - right.timestamp || left.name.localeCompare(right.name));
    let total = files.reduce((sum, file) => sum + file.size, 0);
    const reclaimed = new Map<string, "file" | "incoming">();
    for (const file of files) {
      if (total <= RETENTION_BYTES && now - file.timestamp <= RETENTION_MS) continue;
      if (file.name.endsWith(".tmp")) continue; // Failed above; still counted, never treated as reclaimed.
      if (!file.incoming) await this.fileSystem.unlink(join(this.directory, file.name));
      reclaimed.set(file.name, file.incoming ? "incoming" : "file");
      total -= file.size;
    }
    if (cleanupFailed) throw new Error("diagnostic temporary cleanup failed");
    return reclaimed;
  }
}

function projectParserDiagnostic(parser: ParserDiagnostic, runId: string, timestamp: number): ParserDiagnosticProjection {
  const reason = parserDiagnosticReasons.find((candidate) => candidate === parser.reason);
  if (reason == null || !Number.isFinite(timestamp)) throw new Error("unsupported parser diagnostic");
  return {
    event: completeDiagnostic({ level: "WARN", component: "parser", reason, inputId: parser.inputId },
      { wallTimeMs: timestamp, monotonicMs: 0 }, runId),
    encodedByteLength: parser.encodedByteLength,
    expandedByteLength: parser.expandedByteLength,
  };
}

export { PersistentDiagnosticSink, projectParserDiagnostic };
export type { DiagnosticFile, DiagnosticFileSystem };
