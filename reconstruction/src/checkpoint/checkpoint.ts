import { createHash } from "node:crypto";
import { join } from "node:path";

import type { CheckpointMeasurement } from "../../contracts/p2-eew-e01.types";
import type {
  CheckpointCapture,
  CheckpointEnvelope,
  CheckpointRequest,
  CheckpointResult,
  ClockReading,
  DiagnosticEvent, InputBoundary, InputHole,
  JsonValue, LossReason, LossTally,
  ParserDiagnosticReason,
  PersistenceStatus, RejectionReason,
  RestoreUnitResult,
  RuntimeUnitStates,
  RuntimeUnitId,
  UnitCodec,
  UnitId, UnreadableCard, WallBasis,
} from "../../contracts/p2-shared-runtime.types";
import { validInputId } from "../contracts-revision/version";
import { completeDiagnostic, parserDiagnosticReasons } from "../runtime/runtime-diagnostic";
import { classifyHeadType, runtimeUnits } from "../runtime/unit-coverage";

type WritableCheckpoint = Readonly<{
  write(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}>;

type CheckpointFileSystem = Readonly<{
  readFile(path: string): Uint8Array | null;
  unlinkSync(path: string): void; // Missing files are already reclaimed.
  mkdir(path: string): Promise<void>;
  open(path: string): Promise<WritableCheckpoint>;
  rename(from: string, to: string): Promise<void>;
  syncDirectory(path: string): Promise<void>;
}>;

type CodecMap<UnitStates extends RuntimeUnitStates = RuntimeUnitStates> = Readonly<{
  [Unit in keyof UnitStates]?: UnitCodec<UnitStates[Unit], JsonValue>;
}>;

type Correlation = Pick<CheckpointMeasurement, "inputIds" | "retryReason">;

type Attempt = {
  request: CheckpointRequest | null;
  unit: UnitId;
  generation: number;
  runId: string;
  inputIds: readonly string[];
  retryReason: CheckpointMeasurement["retryReason"];
  capturedAt: number;
  phase: "reserved" | "running" | "ended";
  renamed?: boolean;
  fileSynced?: boolean;
  bytes?: Uint8Array; // The one serialization of request.envelope (AC03); never added to the shared CheckpointRequest.
};

type Slot = "A" | "B";
type SlotRead = Readonly<{ slot: Slot; envelope: CheckpointEnvelope }>;
type SlotInvalid = "missing" | "invalid" | Readonly<{ unknownSchema: string }>;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const retryDelays = [1_000, 2_000, 4_000, 8_000, 10_000] as const;

function envelopeBytes(
  envelope: Omit<CheckpointEnvelope, "sha256">,
  sha256 = "0".repeat(64),
): Uint8Array {
  return encoder.encode(JSON.stringify({
    schemaVersion: envelope.schemaVersion,
    unit: envelope.unit,
    generation: envelope.generation,
    capturedAt: envelope.capturedAt,
    payload: envelope.payload, inputBoundary: envelope.inputBoundary, losses: envelope.losses, unreadable: envelope.unreadable,
    sha256,
  }));
}

// AC03: serialize once; the stored bytes are the zeroed form with its last 64 hex digits overwritten
// (the position readSlot zeroes), byte-identical to serializedEnvelope(hashEnvelope(envelope)).
function sealEnvelope(envelope: Omit<CheckpointEnvelope, "sha256">): Readonly<{ envelope: CheckpointEnvelope; bytes: Uint8Array }> {
  const bytes = envelopeBytes(envelope);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  bytes.set(encoder.encode(sha256), bytes.byteLength - 66);
  return { envelope: { ...envelope, sha256 }, bytes };
}

function hashEnvelope(envelope: Omit<CheckpointEnvelope, "sha256">): CheckpointEnvelope {
  return sealEnvelope(envelope).envelope;
}

function serializedEnvelope(envelope: CheckpointEnvelope): Uint8Array {
  return envelopeBytes(envelope, envelope.sha256);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const failureReasons = {
  encode: "checkpointEncodeFailed",
  write: "checkpointWriteFailed",
  fileSync: "checkpointFileSyncFailed",
  close: "checkpointCloseFailed",
  rename: "checkpointRenameFailed",
  directorySync: "checkpointDirectorySyncFailed",
  verify: "checkpointVerifyFailed",
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 512) : "checkpoint operation failed";
}
function errnoField(error: unknown): Readonly<{ errorCode?: string }> { const code = typeof error === "object" && error != null && "code" in error ? error.code : null; return typeof code === "string" && /^E[A-Z0-9]{1,31}$/.test(code) ? { errorCode: code } : {}; } // P3-WCI-AC02: 診断に載せるのは errno の名前だけ（message は path を含む、P2-A3-AC07）。m の旗が無いので末尾に改行を持つ値は合わない
// P3-C3A-WRITE-RIGHT: the owner's side of checkpointing. It captures, encodes, hashes, writes and reconciles the
// owner's own units, remembers their valid slot (C1) and keeps a failed generation's bytes for a same-generation
// retry. When to save and how long to wait after a failure is the publisher's (CheckpointWriter below).
class CheckpointCoordinator<UnitStates extends RuntimeUnitStates = RuntimeUnitStates> {
  private readonly attempts = new Map<string, Attempt>();
  // AC09: a retry of the same generation keeps its original envelope identity; request and bytes travel as a pair.
  private readonly held = new Map<UnitId, Readonly<{ request: CheckpointRequest; bytes: Uint8Array; fileSynced?: boolean }>>();
  // AC01: per unit, the slot this writer last knew to be valid (null = known empty, absent = unknown).
  // Without it every save re-reads both slots (ledger 55).
  private readonly knowledge = new Map<UnitId, Readonly<{ slot: Slot; generation: number; sha256: string }> | null>();
  private attemptSequence = 0;
  // P4-CKU-AC02: 読めなかった slot と退避の名前の語。退避が済むか file が無くなるまで持ち、読み直しで読めても使わない。
  private readonly unread = new Map<UnitId, ReadonlyMap<Slot, string>>(); readonly startedUnread = new Set<UnitId>(); // P4-CKU-AC08 (1): 読めない slot のために空から始まったか、別の版の slot が在って、もう片方から戻した unit（壊れた slot が在って、もう片方から戻した unit は入らない）。保存の前の読み直しでも入るので、起動の復元の直後に読む

  // readClock: wallTimeMs is business time (capturedAt, ackAt), monotonicMs is the measured clock of CheckpointMeasurement.
  constructor(
    private readonly directory: string,
    private readonly codecs: CodecMap<UnitStates>,
    private readonly fileSystem: CheckpointFileSystem,
    private readonly readClock: () => ClockReading,
    private readonly emitDiagnostic: (event: DiagnosticEvent) => void,
  ) {
    // Startup has no live writer; keep restoreUnit's synchronous boundary.
    for (const unit of Object.keys(codecs) as UnitId[]) {
      try { this.removeTemporaries(unit); }
      catch { this.restoreRejected(unit); }
    }
  }

  restoreUnit(unit: UnitId): RestoreUnitResult {
    this.knowledge.delete(unit);
    const codec = this.codec(unit);
    if (codec == null) {
      this.restoreRejected(unit);
      return { kind: "unavailable", reason: "unknownSchema" };
    }
    let slots: Readonly<Record<Slot, SlotRead | SlotInvalid>>;
    try { slots = { A: this.readSlot(unit, "A", codec), B: this.readSlot(unit, "B", codec) }; }
    catch {
      this.restoreRejected(unit);
      return { kind: "unavailable", reason: "noValidSlot" };
    }
    const waiting = this.unread.get(unit), unread = new Map<Slot, string>(), valid: SlotRead[] = [];
    for (const slot of ["A", "B"] as const) {
      const read = slots[slot];
      if (read === "missing") continue;
      const word = waiting?.get(slot) ?? (read === "invalid" ? "broken" : "envelope" in read ? null : read.unknownSchema);
      if (word != null) unread.set(slot, word); else if (read !== "invalid" && "envelope" in read) valid.push(read);
    }
    const conflicting = valid.length === 2 && valid[0].envelope.generation === valid[1].envelope.generation
      && valid[0].envelope.sha256 !== valid[1].envelope.sha256;
    if (conflicting) for (const { slot } of valid.splice(0)) unread.set(slot, "broken");
    this.unread.set(unit, unread);
    const unknown = [slots.A, slots.B].some((read) => typeof read !== "string" && "unknownSchema" in read); if (unread.size !== 0 && (valid.length === 0 || unknown)) this.startedUnread.add(unit);
    // P4-CKU-AC04: 見つけた時の 1 件だけ（退避を待つ間の読み直しでは出さない）。壊れた片方だけの 1 件は、保存を始める前（起動の復元）に限る。
    if ([...unread.keys()].some((slot) => waiting?.has(slot) !== true) && (valid.length === 0 || unknown || this.attemptSequence === 0))
      this.restoreRejected(unit);
    if (valid.length === 0) {
      this.knowledge.set(unit, null);
      return unread.size === 0 ? { kind: "empty" }
        : { kind: "unavailable", reason: conflicting ? "conflictingGeneration" : unknown ? "unknownSchema" : "noValidSlot" };
    }
    const selected = valid.reduce((latest, candidate) =>
      candidate.envelope.generation > latest.envelope.generation ? candidate : latest);
    this.knowledge.set(unit, { slot: selected.slot, generation: selected.envelope.generation, sha256: selected.envelope.sha256 });
    return { kind: "restored", envelope: selected.envelope, slot: selected.slot };
  }

  saves(unit: UnitId): boolean {
    return this.codec(unit) != null;
  }

  // P4-CKU-AC05 (1): 退避を待つ slot があるか。無いと OwnerHost が、読めない保存と読み取りの誤り（退避も上書きもしない）を分けられない。
  hasUnread(unit: UnitId): boolean {
    return (this.unread.get(unit)?.size ?? 0) !== 0;
  }

  // P4-CKU-AC02・AC03: 読めなかった slot を、名前を変えて残す。
  private async setAside(unit: UnitId, slots: readonly Slot[]): Promise<void> {
    for (const slot of slots) {
      const word = this.unread.get(unit)?.get(slot);
      if (word == null) continue;
      await this.fileSystem.rename(this.slotPath(unit, slot), join(this.directory, `${unit}-${slot}.${word}.unread.json`));
      this.unread.set(unit, new Map([...this.unread.get(unit) ?? []].filter(([waiting]) => waiting !== slot)));
    }
  }

  // The capture of one granted save: the generation current when the grant is applied, encoded once (C1 RES-03).
  capture(unit: RuntimeUnitId, value: unknown, generation: number, runId: string, correlation: Correlation, inputBoundary: InputBoundary | null = null,
    losses: readonly LossTally[] = [], cards: readonly UnreadableCard[] = [])
    : Readonly<{ capture: CheckpointCapture; request: CheckpointRequest; result: null; measurements: readonly CheckpointMeasurement[] }>
    | Readonly<{ capture: CheckpointCapture; request: null; result: Extract<CheckpointResult, { kind: "failed" }> & Readonly<{ stage: "encode" }>; measurements: readonly CheckpointMeasurement[] }> {
    const codec = this.codec(unit);
    if (codec == null) throw new Error(`unit ${unit} has no checkpoint codec`);
    const attemptId = `${runId}:${unit}:${generation}:${++this.attemptSequence}`;
    const started = this.readClock();
    const prior = this.held.get(unit);
    const retained = prior?.request.generation === generation ? prior : null;
    const capturedAt = retained?.request.capturedAt ?? started.wallTimeMs;
    const capture: CheckpointCapture = { attemptId, unit, generation, capturedAt };
    try {
      if (!Number.isSafeInteger(generation) || generation < 1 || !Number.isFinite(capturedAt)
        || JSON.stringify(generation).length > 32 || JSON.stringify(capturedAt).length > 32)
        throw new RangeError("invalid checkpoint generation or capture time");
      const { envelope, bytes } = retained != null
        ? { envelope: retained.request.envelope, bytes: retained.bytes }
        : sealEnvelope({ schemaVersion: codec.schemaVersion, unit, generation, capturedAt, payload: codec.encode(value), inputBoundary,
          ...keptLosses(losses, capturedAt), ...keptCards(cards, capturedAt) });
      const encodedByteLength = bytes.byteLength; if (encodedByteLength > (codec.maxEnvelopeBytes ?? Number.POSITIVE_INFINITY)) throw new RangeError("checkpoint envelope exceeds its unit limit"); // P3-VM-AC06: 最後の守り（書かずに encode の失敗にする）
      // A newer generation supersedes the held bytes (up to the whole payload); only a same-generation retry reuses them.
      if (prior != null && retained == null) this.held.delete(unit);
      const ended = this.readClock();
      const request: CheckpointRequest = {
        attemptId, unit, generation, reservedAt: started.monotonicMs, capturedAt,
        envelope, encodedByteLength,
      };
      this.attempts.set(attemptId, { request, unit, generation, runId, inputIds: [...correlation.inputIds],
        retryReason: correlation.retryReason, capturedAt, phase: "reserved", bytes, fileSynced: retained?.fileSynced });
      return { capture, request, result: null, measurements: retained != null ? []
        : [this.measurement(request, "encode", started.monotonicMs,
          ended.monotonicMs, encodedByteLength, "succeeded", runId, correlation)] };
    } catch (error) {
      const ended = this.readClock();
      const result = {
        kind: "failed", attemptId, unit, generation, failedAt: ended.wallTimeMs,
        stage: "encode", reason: errorMessage(error), encodedByteLength: 0,
      } as const;
      this.attempts.set(attemptId, { request: null, unit, generation, runId, inputIds: [...correlation.inputIds],
        retryReason: correlation.retryReason, capturedAt, phase: "ended" });
      return { capture, request: null, result, measurements: [{
        runId, inputIds: [...correlation.inputIds], unit, generation, attemptId, stage: "encode",
        startedMonotonicMs: started.monotonicMs, endedMonotonicMs: ended.monotonicMs,
        bytes: 0, outcome: "failed", retryReason: correlation.retryReason,
      }] };
    }
  }

  async executeCheckpoint(
    request: CheckpointRequest,
    runId: string,
    inputIds: readonly string[],
    retryReason: CheckpointMeasurement["retryReason"],
  ): Promise<Readonly<{ result: CheckpointResult; measurements: readonly CheckpointMeasurement[] }>> {
    const attempt = this.attempts.get(request.attemptId);
    if (attempt == null || attempt.request?.attemptId !== request.attemptId
      || attempt.unit !== request.unit || attempt.generation !== request.generation
      || attempt.request.envelope.sha256 !== request.envelope.sha256 || attempt.bytes == null
      || attempt.request.encodedByteLength !== request.encodedByteLength || attempt.runId !== runId
      || attempt.retryReason !== retryReason || !sameStrings(attempt.inputIds, inputIds))
      throw new Error("checkpoint correlation mismatch");
    if (attempt.phase !== "reserved") throw new Error("checkpoint attempt already executed");
    attempt.phase = "running";

    const measurements: CheckpointMeasurement[] = [];
    const byteLength = request.encodedByteLength;
    const bytes = attempt.bytes;
    let writable: WritableCheckpoint | null = null;
    let stage: CheckpointMeasurement["stage"] = "write";
    let stageStarted = this.readClock().monotonicMs;
    try {
      // AC02(3): a memory at the requested generation may come from a reconciliation read, so it is no proof
      // of a finished save; drop it and take the recovery path (spec:843 re-sync and re-read stay).
      let known = this.knowledge.get(request.unit);
      if (known?.generation === request.generation) { this.knowledge.delete(request.unit); known = undefined; }
      if (known === undefined) {
        const existing = this.restoreUnit(request.unit);
        // P4-CKU-AC05 (2): knowledge が無いのは読み取りの誤りの時だけ。読めない slot は、下で退避して保存を続ける。
        if (existing.kind === "unavailable" && !this.knowledge.has(request.unit)) throw new Error(`checkpoint slot unavailable: ${existing.reason}`);
        if (existing.kind === "restored" && existing.envelope.generation === request.generation) {
          if (existing.envelope.sha256 !== request.envelope.sha256)
            throw new Error("checkpoint generation conflicts with slot");
          attempt.renamed = true;
          let started = stageStarted = this.readClock().monotonicMs;
          if (this.hasUnread(request.unit)) {
            stage = "rename";
            await this.setAside(request.unit, ["A", "B"]);
            measurements.push(this.measurement(request, stage, started, this.readClock().monotonicMs, 0, "succeeded", runId, attempt));
          }
          stage = "directorySync";
          started = stageStarted = this.readClock().monotonicMs;
          await this.fileSystem.syncDirectory(this.directory);
          measurements.push(this.measurement(request, stage, started, this.readClock().monotonicMs,
            0, "succeeded", runId, attempt));
          stage = "verify";
          started = stageStarted = this.readClock().monotonicMs;
          const confirmed = this.readSlot(request.unit, existing.slot, this.codec(request.unit)!);
          if (typeof confirmed === "string" || !("envelope" in confirmed) || confirmed.envelope.sha256 !== request.envelope.sha256)
            throw new Error("existing checkpoint did not verify");
          measurements.push(this.measurement(request, stage, started, this.readClock().monotonicMs,
            byteLength, "succeeded", runId, attempt));
          // The attempt's ack overrides whatever a restoreUnit() during the sync left in memory.
          this.knowledge.set(request.unit, { slot: existing.slot, generation: request.generation, sha256: request.envelope.sha256 });
          return { result: { kind: "acknowledged", attemptId: request.attemptId, unit: request.unit,
            generation: request.generation, ackAt: this.readClock().wallTimeMs,
            encodedByteLength: byteLength }, measurements };
        }
        known = this.knowledge.get(request.unit) ?? null;
      }
      if (known != null && known.generation > request.generation) throw new Error("checkpoint generation is older than slot");
      // Ownership is held until this attempt (including close cleanup) has ended.
      this.removeTemporaries(request.unit);
      // P4-CKU-AC02 (4): 読めない slot が A だけなら空いている B に置く。A を先に退避して止まると、次の起動が「保存なし」になる。
      const unread = this.unread.get(request.unit);
      const slot: Slot = known?.slot === "A" || known == null && unread?.has("A") === true && !unread.has("B") ? "B" : "A";
      const target = this.slotPath(request.unit, slot);
      const temporary = join(this.directory, `${request.unit}.json.tmp`);
      await this.fileSystem.mkdir(this.directory);
      let started = stageStarted = this.readClock().monotonicMs;
      writable = await this.fileSystem.open(temporary);
      await writable.write(bytes);
      let ended = this.readClock().monotonicMs;
      measurements.push(this.measurement(request, "write", started, ended, bytes.byteLength, "succeeded", runId, attempt));

      stage = "fileSync";
      started = stageStarted = this.readClock().monotonicMs;
      await writable.sync();
      attempt.fileSynced = true;
      ended = this.readClock().monotonicMs;
      measurements.push(this.measurement(request, stage, started, ended, 0, "succeeded", runId, attempt));

      stage = "close";
      started = stageStarted = this.readClock().monotonicMs;
      await writable.close();
      writable = null;
      ended = this.readClock().monotonicMs;
      measurements.push(this.measurement(request, stage, started, ended, 0, "succeeded", runId, attempt));

      stage = "rename";
      started = stageStarted = this.readClock().monotonicMs;
      await this.setAside(request.unit, [slot]);
      await this.fileSystem.rename(temporary, target);
      attempt.renamed = true;
      await this.setAside(request.unit, ["A", "B"]); // もう片方は、新しい保存を置いた後（どこで止まっても、どちらかの名前が残る）
      ended = this.readClock().monotonicMs;
      measurements.push(this.measurement(request, stage, started, ended, 0, "succeeded", runId, attempt));

      stage = "directorySync";
      started = stageStarted = this.readClock().monotonicMs;
      await this.fileSystem.syncDirectory(this.directory);
      ended = this.readClock().monotonicMs;
      measurements.push(this.measurement(request, stage, started, ended, 0, "succeeded", runId, attempt));
      // The save is complete at directory sync; no read-back (the OS cache proves no durability).
      this.knowledge.set(request.unit, { slot, generation: request.generation, sha256: request.envelope.sha256 });
      return { result: { kind: "acknowledged", attemptId: request.attemptId, unit: request.unit,
        generation: request.generation, ackAt: this.readClock().wallTimeMs, encodedByteLength: bytes.byteLength }, measurements };
    } catch (error) {
      if (writable != null) try { await writable.close(); } catch { /* the original stage owns the result */ }
      const now = this.readClock();
      measurements.push(this.measurement(request, stage, stageStarted, now.monotonicMs,
        stage === "write" || stage === "verify" ? byteLength : 0, "failed", runId, attempt));
      const uncertain = attempt.renamed || stage === "rename";
      if (uncertain) this.knowledge.delete(request.unit);
      return { result: uncertain
        ? { kind: "uncertain", attemptId: request.attemptId, unit: request.unit, generation: request.generation,
            observedAt: now.wallTimeMs, stage: stage === "verify" ? "ack" : stage as "rename" | "directorySync", encodedByteLength: byteLength, ...errnoField(error) }
        : { kind: "failed", attemptId: request.attemptId, unit: request.unit, generation: request.generation,
            failedAt: now.wallTimeMs, stage, reason: errorMessage(error), encodedByteLength: byteLength, ...errnoField(error) }, measurements };
    } finally {
      attempt.phase = "ended";
    }
  }

  // The owner adopted this result: a failed or reconciliation-uncertain generation keeps its bytes for the retry,
  // an acknowledged one releases them, and an uncertain attempt stays until reconciliation ends it.
  ended(result: CheckpointResult, reconciliation: boolean): void {
    const attempt = this.attempts.get(result.attemptId);
    if (attempt == null) return;
    const hold = () => {
      if (attempt.request != null && attempt.bytes != null)
        this.held.set(attempt.unit, { request: attempt.request, bytes: attempt.bytes, fileSynced: attempt.fileSynced });
      else this.held.delete(attempt.unit);
    };
    if (result.kind === "acknowledged") this.held.delete(attempt.unit);
    else if (result.kind === "failed" || reconciliation) hold();
    if (result.kind !== "uncertain") this.attempts.delete(result.attemptId);
  }

  // spec §5.7: re-check an uncertain attempt once the publisher grants the reconciliation.
  async reconcile(unit: UnitId, attemptId: string): Promise<Readonly<{ result: CheckpointResult; measurements: readonly CheckpointMeasurement[] }>> {
    const attempt = this.attempts.get(attemptId);
    if (attempt?.request == null || attempt.request.unit !== unit || attempt.phase !== "ended")
      throw new Error("checkpoint is not awaiting reconciliation");
    const identity = { attemptId, unit, generation: attempt.generation,
      encodedByteLength: attempt.request.encodedByteLength };
    attempt.phase = "running";
    const measurements: CheckpointMeasurement[] = [];
    let stage: "verify" | "rename" | "directorySync" = "verify";
    let started = this.readClock().monotonicMs;
    const measure = (outcome: CheckpointMeasurement["outcome"]) => {
      measurements.push(this.measurement(attempt.request!, stage, started, this.readClock().monotonicMs,
        stage === "verify" ? attempt.request!.encodedByteLength : 0, outcome, attempt.runId, attempt));
    };
    try {
      const restored = this.restoreUnit(unit);
      if (!attempt.fileSynced || restored.kind !== "restored" || restored.envelope.generation !== attempt.generation
        || restored.envelope.sha256 !== attempt.request.envelope.sha256)
        throw new Error("uncertain checkpoint identity mismatch");
      measure("succeeded");
      if (this.hasUnread(unit)) {
        stage = "rename";
        started = this.readClock().monotonicMs;
        await this.setAside(unit, ["A", "B"]);
        measure("succeeded");
      }
      stage = "directorySync";
      started = this.readClock().monotonicMs;
      await this.fileSystem.syncDirectory(this.directory);
      measure("succeeded");
      // The original write completed fileSync before rename. Reconfirm the directory entry.
      stage = "verify";
      started = this.readClock().monotonicMs;
      const verified = this.restoreUnit(unit);
      if (verified.kind !== "restored" || verified.envelope.sha256 !== attempt.request.envelope.sha256 || this.hasUnread(unit)) // P4-CKU-AC02 (5): ここで初めて読めなくなった slot は、同じ世代の試し直しで退避する
        throw new Error("uncertain checkpoint changed during reconciliation");
      measure("succeeded");
      return { result: { ...identity, kind: "acknowledged", ackAt: this.readClock().wallTimeMs }, measurements };
    } catch (error) {
      this.knowledge.delete(unit); // AC02(4): only a successful reconciliation keeps the memory restoreUnit just set.
      measure("failed");
      return { result: stage !== "verify"
        ? { ...identity, kind: "uncertain", observedAt: this.readClock().wallTimeMs, stage, ...errnoField(error) }
        : { ...identity, kind: "failed", failedAt: this.readClock().wallTimeMs, stage, reason: errorMessage(error), ...errnoField(error) }, measurements };
    } finally {
      attempt.phase = "ended";
    }
  }

  private codec(unit: UnitId): UnitCodec<unknown, JsonValue> | null {
    return (this.codecs as Readonly<Partial<Record<UnitId, UnitCodec<unknown, JsonValue>>>>)[unit] ?? null;
  }

  private measurement(request: CheckpointRequest, stage: CheckpointMeasurement["stage"],
    startedMonotonicMs: number, endedMonotonicMs: number, bytes: number,
    outcome: CheckpointMeasurement["outcome"], runId: string, correlation: Correlation): CheckpointMeasurement {
    return { runId, inputIds: [...correlation.inputIds], unit: request.unit, generation: request.generation,
      attemptId: request.attemptId, stage, startedMonotonicMs, endedMonotonicMs, bytes, outcome,
      retryReason: correlation.retryReason };
  }

  private slotPath(unit: UnitId, slot: Slot): string {
    return join(this.directory, `${unit}-${slot}.json`);
  }

  private removeTemporaries(unit: UnitId): void {
    // Exact owned paths only; old slot-specific tmp files never participate in restore.
    for (const name of [`${unit}.json.tmp`, `${unit}-A.json.tmp`, `${unit}-B.json.tmp`])
      this.fileSystem.unlinkSync(join(this.directory, name));
  }

  private readSlot(unit: UnitId, slot: Slot, codec: UnitCodec<unknown, JsonValue>): SlotRead | SlotInvalid {
    const bytes = this.fileSystem.readFile(this.slotPath(unit, slot));
    if (bytes == null) return "missing";
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "invalid";
    let text: string;
    try { text = decoder.decode(bytes); } catch { return "invalid"; }
    const match = text.match(/,"sha256":"([0-9a-f]{64})"}$/);
    if (match == null) return "invalid";
    const zeroed = bytes.slice();
    zeroed.fill(0x30, bytes.byteLength - 66, bytes.byteLength - 2);
    if (createHash("sha256").update(zeroed).digest("hex") !== match[1]) return "invalid";
    let value: unknown;
    try { value = JSON.parse(text); } catch { return "invalid"; }
    if (value == null || typeof value !== "object" || Array.isArray(value)) return "invalid";
    const record = value as Record<string, unknown>;
    if (record.schemaVersion !== codec.schemaVersion) return { unknownSchema: typeof record.schemaVersion === "string" && record.schemaVersion !== ""
      ? record.schemaVersion.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) : "broken" }; // P4-CKU-AC03: 退避の名前の語。file の中の字で、フォルダの外を指せない
    if (record.unit !== unit || !Number.isSafeInteger(record.generation) || Number(record.generation) < 1
      || typeof record.capturedAt !== "number" || !Number.isFinite(record.capturedAt)
      || record.sha256 !== match[1]) return "invalid";
    const boundary = readBoundary(record); if (boundary == null) return "invalid";
    const losses = readLosses(record, unit); if (losses == null) return "invalid";
    const cards = readCards(record, unit); if (cards == null) return "invalid";
    const envelope: CheckpointEnvelope = {
      schemaVersion: record.schemaVersion,
      unit,
      generation: Number(record.generation),
      capturedAt: record.capturedAt,
      payload: record.payload as JsonValue, ...boundary, ...losses, ...cards,
      sha256: match[1],
    };
    if (decoder.decode(serializedEnvelope(envelope)) !== text) return "invalid";
    try {
      const decoded = codec.decode(envelope.payload);
      return decoded.kind === "restored" ? { slot, envelope } : "invalid";
    } catch { return "invalid"; }
  }

  private restoreRejected(unit: UnitId): void {
    const clock = this.readClock();
    this.emitDiagnostic(completeDiagnostic({ level: "ERROR", component: "checkpoint",
      reason: "checkpointRestoreRejected", unit }, clock, "restore"));
  }

}

// P3-C3A-WRITE-RIGHT（spec §5.8、spec:859）と P3-UWR-AC01: publisher の側。書込み権は unit ごとに 1 つ（unit ごとに保存か照合を
// 最大 1 件持ち、他 unit の保存を待たない）。保存の候補の unit に出し、終わった失敗の後は 1/2/4/8/10 秒の再試行間隔を置く。
type CheckpointGrant = Readonly<{ grantId: string; unit: RuntimeUnitId; mode: "save" | "reconcile";
  retryReason: CheckpointMeasurement["retryReason"]; generation: number; grantedAtMonotonicMs: number; runId: string; inputBoundary: InputBoundary | null }>;

class CheckpointWriter {
  private readonly retry = new Map<UnitId, { failures: number; retryAfter: number; retryReason: CheckpointMeasurement["retryReason"] }>();
  private readonly overdue = new Map<UnitId, number>();
  // The generation an owner declined to save (nothing new, or its inputs are not all known): skipped until it changes.
  private readonly declined = new Map<UnitId, number>();
  // P3-UWR-AC01: unit ごとの出ている権。その unit の権はその grantId の checkpointDone でだけ戻る。
  private readonly held = new Map<UnitId, CheckpointGrant & { monitored: boolean }>();
  private sequence = 0;
  // P3-VM-AC07: 書込み権に載せる境界の材料（unit ごとの未解決の列）。
  readonly boundaries: InputBoundaries;

  // holeUnits: 穴を持つ unit（本文を取り直す unit、P3-RB-AC04 (2)。recovery.ts を import すると循環しうるので呼び手が渡す）。
  constructor(
    private readonly saves: (unit: RuntimeUnitId) => boolean,
    private readonly emitDiagnostic: (event: DiagnosticEvent) => void,
    holeUnits: readonly UnitId[],
  ) { this.boundaries = new InputBoundaries(holeUnits); }

  grantOf(unit: UnitId): CheckpointGrant | null { return this.held.get(unit) ?? null; }

  // 出ている権（出した順）。
  get grants(): readonly CheckpointGrant[] { return [...this.held.values()]; }

  retryAfter(unit: UnitId): number | null {
    return this.retry.get(unit)?.retryAfter ?? null;
  }

  retryReason(unit: UnitId): CheckpointMeasurement["retryReason"] {
    return this.retry.get(unit)?.retryReason ?? "notRetry";
  }

  // The one "save is due now" test.
  saveDue(persistence: PersistenceStatus, unit: RuntimeUnitId, clock: ClockReading, force = false): boolean {
    return persistence.kind !== "uncertain" && persistence.dirtySince != null
      && persistence.currentGeneration !== persistence.savedGeneration && this.saves(unit)
      && this.declined.get(unit) !== persistence.currentGeneration
      && (force || (this.retry.get(unit)?.retryAfter ?? Number.NEGATIVE_INFINITY) <= clock.monotonicMs);
  }

  // overdue（3 秒）と出ている権ごとの 10 秒の監視は呼出しのたびに判定する。権が出ている unit には 2 件目を出さず、ほかの候補の
  // unit にはそれぞれ出す（照合が先、次に dirtySince の古い順、同じなら UnitId の順）。limit はこの呼出しで出す権の数の上限
  // （最終保存の段は 1 つずつ、P3-UWR-AC07）。
  next(persistence: Readonly<Record<RuntimeUnitId, PersistenceStatus>>, clock: ClockReading, runId: string,
    options: Readonly<{ force?: boolean; reconcile?: boolean; excluded?: ReadonlySet<UnitId>; limit?: number }> = {}): readonly CheckpointGrant[] {
    for (const unit of runtimeUnits) {
      const status = persistence[unit];
      if (status.dirtySince != null && clock.monotonicMs - status.dirtySince > 3_000) this.emitOverdue(unit, status.currentGeneration, runId, clock);
    }
    for (const held of this.held.values()) if (!held.monitored && clock.monotonicMs - held.grantedAtMonotonicMs >= 10_000) {
      held.monitored = true;
      this.emitDiagnostic(completeDiagnostic({ level: "WARN", component: "checkpoint",
        reason: "checkpointUncertain", unit: held.unit, generation: held.generation,
        attemptId: held.grantId, durationMs: clock.monotonicMs - held.grantedAtMonotonicMs }, clock, held.runId));
    }
    const selected: { unit: RuntimeUnitId; mode: "save" | "reconcile"; generation: number; order: number }[] = [];
    for (const unit of runtimeUnits) {
      const status = persistence[unit];
      if (this.held.has(unit) || options.excluded?.has(unit)) continue;
      // uncertain の unit は保存の候補にしない。ack されるまで、再試行の時刻に達した呼出しのたびに照合する。
      if (status.kind === "uncertain") {
        if (options.reconcile !== false && clock.monotonicMs >= (this.retry.get(unit)?.retryAfter ?? -Infinity))
          selected.push({ unit, mode: "reconcile", generation: status.attemptedGeneration, order: -Infinity });
      } else if (this.saveDue(status, unit, clock, options.force))
        selected.push({ unit, mode: "save", generation: status.currentGeneration, order: status.dirtySince! });
    }
    selected.sort((left, right) => left.order - right.order || left.unit.localeCompare(right.unit));
    return selected.slice(0, options.limit ?? selected.length).map(({ unit, mode, generation }) => {
      const grant = { unit, mode, generation, grantId: `${runId}:grant:${++this.sequence}`, retryReason: this.retryReason(unit),
        grantedAtMonotonicMs: clock.monotonicMs, runId, monitored: false, inputBoundary: this.boundaries.boundary(unit) };
      this.held.set(unit, grant);
      return grant;
    });
  }

  // unit の書込み権は、その unit の今の権への返信でだけ戻る。ほかの返信はここで何も変えない。previous は返信を反映する前の
  // その unit の persistence。今の権への返信でなければ false。
  done(grantId: string, unit: UnitId, result: CheckpointResult | null, measurements: readonly CheckpointMeasurement[],
    previous: PersistenceStatus, clock: ClockReading): boolean {
    const grant = this.held.get(unit);
    if (grant == null || grant.grantId !== grantId) return false;
    this.held.delete(unit);
    if (result == null) {
      this.declined.set(grant.unit, grant.generation);
      return true;
    }
    const diagnostics: DiagnosticEvent[] = []; // P3-WCI-AC02(2): この保存の段の失敗と成否不明の診断だけ、errno の名前を component に付ける
    const component = result.kind === "acknowledged" || result.errorCode == null ? "checkpoint" : `checkpoint.${result.errorCode}`; const failedStage = [...measurements].reverse().find((item) => item.outcome === "failed")?.stage ?? null;
    if (grant.mode === "reconcile" && result.kind !== "acknowledged")
      diagnostics.push(this.scheduleRetry(grant, result, clock, "ackUncertain"));
    if (result.kind === "acknowledged") {
      this.retry.delete(result.unit);
      // P3-UWR-AC06: 古い世代の ack では、より新しい世代の overdue の記録を消さない（同じ世代の WARN を再び出さない）。
      if ((this.overdue.get(result.unit) ?? Infinity) <= result.generation) this.overdue.delete(result.unit);
    } else if (result.kind === "failed") {
      diagnostics.push(completeDiagnostic({ level: "ERROR", component,
        reason: failureReasons[result.stage], unit: result.unit, generation: result.generation,
        attemptId: result.attemptId }, clock, grant.runId));
      if (grant.mode === "save") diagnostics.push(this.scheduleRetry(grant, result, clock,
        previous.kind === "uncertain" ? "ackUncertain" : "saveFailed"));
    } else {
      const stage = failedStage ?? (result.stage === "ack" ? null : result.stage);
      if (stage != null && stage !== "encode") diagnostics.push(completeDiagnostic({ level: "ERROR", component,
        reason: failureReasons[stage], unit: result.unit, generation: result.generation,
        attemptId: result.attemptId }, clock, grant.runId));
      diagnostics.push(completeDiagnostic({ level: "WARN", component,
        reason: "checkpointUncertain", unit: result.unit, generation: result.generation,
        attemptId: result.attemptId }, clock, grant.runId));
    }
    diagnostics.forEach(this.emitDiagnostic);
    return true;
  }

  private scheduleRetry(grant: CheckpointGrant, result: CheckpointResult, clock: ClockReading,
    retryReason: CheckpointMeasurement["retryReason"]): DiagnosticEvent {
    const failures = (this.retry.get(grant.unit)?.failures ?? 0) + 1;
    const delay = retryDelays[Math.min(failures - 1, retryDelays.length - 1)];
    this.retry.set(grant.unit, { failures, retryAfter: clock.monotonicMs + delay, retryReason });
    return completeDiagnostic({ level: "WARN", component: "checkpoint", reason: "checkpointRetryScheduled",
      unit: grant.unit, generation: result.generation, attemptId: result.attemptId, durationMs: delay, count: failures }, clock, grant.runId);
  }

  private emitOverdue(unit: UnitId, generation: number, runId: string, clock: ClockReading): void {
    if (this.overdue.get(unit) === generation) return;
    this.overdue.set(unit, generation);
    this.emitDiagnostic(completeDiagnostic({ level: "WARN", component: "checkpoint",
      reason: "checkpointOverdue", unit, generation }, clock, runId));
  }
}

// P3-VM-AC06: dmdata の電文 id は印字できる ASCII（0x21〜0x7E）の 128 byte 以下だけを運ぶ（ほかは null）。ingress と保存の
// 読み戻しが同じ判定を使い、INPUT_BOUNDARY_MAX_BYTES の前提になる。
function dmdataIdOf(value: unknown): string | null {
  return typeof value === "string" && /^[\x21-\x7e]{1,128}$/.test(value) ? value : null;
}

// P3-VM-AC06: envelope に inputBoundary が足す byte の最大。各 unit の世代の上界（空の envelope の大きさ）に足す。最長の形は、有限な
// 数の JSON の最長 25 文字（符号・"0." と 5 つの 0・17 桁）が 2 つ、id が 128 文字すべて 2 byte に逃がす '"'、最長の basis と穴の種類。
const INPUT_BOUNDARY_MAX_BYTES = encoder.encode(`,"inputBoundary":${JSON.stringify({
  receivedAt: { wallTimeMs: -0.0000012345678901234567, basis: "unverified" }, dmdataTime: -0.0000012345678901234567,
  dmdataId: "\"".repeat(128), oldestHole: "disconnected" })}`).byteLength;

// P3-NL-AC14 (3): 数える理由の閉集合。unit の行に出るのは通知の 4 語・容量の拒否・その unit の容量の退去と、U-E だけ印の退去、U-Q だけ
// 観測点の畳み（P3-QC-AC03 (6)）。H43 のカードは 12 unit の envelope に載るので、原文の外し（P3-UM-AC03 (4)）と読めない報（P3-UM-AC11 (5)）は
// 12 unit の行（P3-UM-AC11 (11)）。
const NOTICE_LOSSES: readonly LossReason[] = ["notificationExpired", "notificationExpiredClockUnverified", "notificationCapacityEvicted",
  "notificationOutcomeUnknown", "capacityRejected"];
const UNIT_EVICTION: Readonly<Partial<Record<UnitId, LossReason>>> = { "U-E": "eewCapacityEvicted", "U-W": "weatherCurrentCapacityEvicted",
  "U-T": "tsunamiCapacityEvicted", "U-Q": "seismicCapacityEvicted", "U-N": "nankaiCapacityEvicted", "U-V": "volcanoCapacityEvicted",
  "U-L": "landslideCapacityEvicted", "U-R": "floodCapacityEvicted", "U-B": "briefingCapacityEvicted", "U-M": "localBulletinsCapacityEvicted",
  "U-Y": "typhoonCapacityEvicted", "U-F": "seriesCapacityEvicted" }; // P4-RL-AC05 (4): U-F は予約の変わらない 21 字の語
function lossReasons(unit: UnitId): readonly LossReason[] {
  const eviction = UNIT_EVICTION[unit];
  return [...NOTICE_LOSSES, ...unit === "U-E" ? ["noticeMarkEvicted" as const] : [], ...eviction == null ? [] : [eviction],
    ...unit === "U-Q" ? ["seismicStationsFolded" as const] : [], "unreadableDropped", "unreadableReport"];
}
// P3-NL-AC14 (7): envelope に losses が足す byte の最大（INPUT_BOUNDARY_MAX_BYTES と同じ作り方）。最長の形は、閉集合の長い順の 9 語（unit の
// 行の最大、U-E と U-Q。P3-UM-AC11 (11)）に、count が安全な整数の最長 16 桁、lastAt が有限な数の JSON の最長 25 文字。
const LOSS_TALLY_MAX_BYTES = encoder.encode(`,"losses":${JSON.stringify([...new Set([...NOTICE_LOSSES, "noticeMarkEvicted", "seismicStationsFolded",
  "unreadableDropped", "unreadableReport", ...Object.values(UNIT_EVICTION)])].sort((left, right) => right.length - left.length).slice(0, 9)
  .map((reason) => ({ reason, count: Number.MAX_SAFE_INTEGER, lastAt: -0.0000012345678901234567 })))}`).byteLength;
// P3-NL-RET-03（置き値）: 行は lastAt＋24 時間を過ぎたら capture と復元のときに外す。
const LOSS_RETAIN_MS = 86_400_000;
function keptLosses(losses: readonly LossTally[], wallTimeMs: number): Readonly<{ losses?: readonly LossTally[] }> {
  const kept = losses.filter((item) => item.lastAt + LOSS_RETAIN_MS > wallTimeMs);
  return kept.length === 0 ? {} : { losses: kept };
}
// P3-NL-AC14 (1): 欄の無い envelope は空。行は unit の理由の閉集合で reason ごとに 1 行、count は 1 以上の安全な整数、lastAt は有限な数。
function readLosses(record: Readonly<Record<string, unknown>>, unit: UnitId): Readonly<{ losses?: readonly LossTally[] }> | null {
  const value = record.losses;
  if (value === undefined) return {};
  if (!Array.isArray(value)) return null;
  const allowed = lossReasons(unit), rows: LossTally[] = [];
  for (const row of value) {
    if (!plain(row)) return null;
    const reason = allowed.find((item) => item === row.reason);
    if (reason == null || rows.some((item) => item.reason === reason) || !Number.isSafeInteger(row.count) || Number(row.count) < 1
      || typeof row.lastAt !== "number" || !Number.isFinite(row.lastAt)) return null;
    rows.push({ reason, count: Number(row.count), lastAt: row.lastAt });
  }
  return { losses: rows };
}

// ---- H43 のカード（P3-UM-AC11、AC16 (3)(b)(4)） ----

// P3-UM-RES-04・05・07（置き値）と AC11 (12) の文字列の上限（引用符を除いた JSON の byte。boundedString の引数）。U-M は unit の決まらない入力の
// カードも持つので枚数と原文の予算が 2 倍。areas（U-Y）は 1 枚 384 件・24,576 byte まで（AC11 (9)）。
const CARD_TEXT = { headType: 64, reportDateTimeRaw: 64, title: 1536, headline: 1536, raw: 16_382 } as const;
const cardLimits = (unit: UnitId): Readonly<{ cards: number; rawBudget: number }> =>
  unit === "U-M" ? { cards: 16, rawBudget: 131_072 } : { cards: 8, rawBudget: 65_536 };
const CARD_AREAS = 384, CARD_AREAS_BYTES = 24_576;
// P3-UM-AC11 (10)(12): envelope の欄（,"unreadable":[…]）の上界。合法な形の最長のカード（raw は null）を枚数分 JSON にした長さに原文の予算を足す
// （LOSS_TALLY_MAX_BYTES と同じ作り）。U-Y は areas（欄名 ,"areas": と 24,576 byte）を 1 枚ごとに足す。
function cardsMaxBytes(unit: UnitId, areas = false): number {
  const { cards, rawBudget } = cardLimits(unit);
  const longest: UnreadableCard = { kind: "unidentified", inputId: "i".repeat(64), headType: "h".repeat(CARD_TEXT.headType), operation: "training",
    receivedAt: -0.0000012345678901234567, reason: "requiredStructureInvalid", title: "t".repeat(CARD_TEXT.title),
    headline: "t".repeat(CARD_TEXT.headline), reportDateTimeRaw: "d".repeat(CARD_TEXT.reportDateTimeRaw), raw: null, rawCut: true, rawDropped: true,
    count: Number.MAX_SAFE_INTEGER };
  return encoder.encode(`,"unreadable":${JSON.stringify(Array.from({ length: cards }, () => longest))}`).byteLength
    + (areas ? cards * (encoder.encode(',"areas":').byteLength + CARD_AREAS_BYTES) : 0) + rawBudget;
}
const UNREADABLE_CARDS_MAX_BYTES = cardsMaxBytes("U-E");
const LOCAL_BULLETINS_CARDS_MAX_BYTES = cardsMaxBytes("U-M");
const TYPHOON_CARDS_MAX_BYTES = cardsMaxBytes("U-Y", true);

// P3-UM-RET-02（置き値）: カードは受信時刻＋24 時間を過ぎたら capture と復元のときに外す（H39 には数えない）。
const CARD_RETAIN_MS = 86_400_000;
function keptCards(cards: readonly UnreadableCard[], wallTimeMs: number): Readonly<{ unreadable?: readonly UnreadableCard[] }> {
  const kept = cards.filter((card) => card.receivedAt + CARD_RETAIN_MS > wallTimeMs);
  return kept.length === 0 ? {} : { unreadable: kept.length === cards.length ? cards : kept };
}

const jsonBytes = (value: string): number => encoder.encode(JSON.stringify(value)).byteLength;
const rejectionReasons: readonly RejectionReason[] = ["headMissing", "reportDateTimeMissing", "reportDateTimeInvalid", "identityMissing",
  "identityInvalid", "requiredStructureMissing", "requiredStructureInvalid"];
const cardOperations = ["normal", "training", "test"] as const;
// 種類と理由・件数の組（P3-UM-AC16 (3)(b)）。
function cardReason(kind: unknown, reason: unknown, count: number): UnreadableCard["reason"] | undefined {
  if (kind === "unknownType") return reason === "routeUnlisted" || reason === "routeNotPorted" ? reason : undefined;
  if (count !== 1) return undefined;
  if (kind === "unreadable") return rejectionReasons.find((item) => item === reason);
  return kind === "unidentified" ? parserDiagnosticReasons.find((item): item is ParserDiagnosticReason => item === reason) : undefined;
}
// 引用符を除いた上限 limit の文字列か null（AC11 (12)）。
const cardText = (value: unknown, limit: number): string | null | undefined =>
  value === null ? null : typeof value === "string" && jsonBytes(value) <= limit + 2 ? value : undefined;
// P3-UM-AC16 (3)(b)(4): 欄の無い envelope は空。カードを項目ごとに確かめて組み立てる（余分なキーと欄の欠けは再直列化の照合で拒否される）。
function readCards(record: Readonly<Record<string, unknown>>, unit: UnitId): Readonly<{ unreadable?: readonly UnreadableCard[] }> | null {
  const value = record.unreadable;
  if (value === undefined) return {};
  const { cards: limit, rawBudget } = cardLimits(unit);
  if (!Array.isArray(value) || value.length > limit) return null;
  const cards: UnreadableCard[] = [];
  let raws = 0;
  for (const row of value) {
    const areas = !plain(row) || row.areas === undefined ? undefined : unit === "U-Y" && row.kind === "unreadable" ? readAreas(row.areas) : null; // areas は U-Y の unreadable のカードだけ
    if (!plain(row) || areas === null || typeof row.inputId !== "string" || !validInputId(row.inputId)
      || typeof row.receivedAt !== "number" || !Number.isFinite(row.receivedAt) || typeof row.rawCut !== "boolean"
      || row.rawDropped !== undefined && row.rawDropped !== true || !Number.isSafeInteger(row.count) || Number(row.count) < 1) return null;
    const kind = row.kind === "unknownType" || row.kind === "unreadable" || row.kind === "unidentified" ? row.kind : undefined;
    const reason = cardReason(row.kind, row.reason, Number(row.count));
    const operation = row.operation === null ? null : cardOperations.find((item) => item === row.operation);
    const headType = cardText(row.headType, CARD_TEXT.headType), title = cardText(row.title, CARD_TEXT.title);
    const headline = cardText(row.headline, CARD_TEXT.headline), reportDateTimeRaw = cardText(row.reportDateTimeRaw, CARD_TEXT.reportDateTimeRaw);
    const raw = cardText(row.raw, CARD_TEXT.raw);
    if (kind === undefined || reason === undefined || operation === undefined || headType == null || title === undefined || headline === undefined
      || reportDateTimeRaw === undefined || raw === undefined || row.rawDropped === true && raw !== null) return null;
    raws += raw == null ? 0 : jsonBytes(raw);
    cards.push({ kind, inputId: row.inputId, headType, operation, receivedAt: row.receivedAt, reason, title, headline, reportDateTimeRaw, raw,
      rawCut: row.rawCut, ...row.rawDropped === true ? { rawDropped: true } : {}, count: Number(row.count), ...areas == null ? {} : { areas } });
  }
  return raws > rawBudget ? null : { unreadable: cards };
}

// P3-VM-AC06: 保存の envelope の inputBoundary を項目ごとに確かめて組み立てる。形の崩れは null（その slot は invalid）。余分な
// キーと欄の欠けは再直列化の照合で拒否される。
const holeKinds: readonly InputHole[] = ["refused", "disconnected", "restarted"];
const basisKinds: readonly WallBasis[] = ["awaiting", "verified", "unverified"];
const plain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value != null && typeof value === "object" && !Array.isArray(value);

function readBoundary(record: Readonly<Record<string, unknown>>): Readonly<{ inputBoundary: InputBoundary | null }> | null {
  const value = record.inputBoundary;
  if (value === null) return { inputBoundary: null };
  if (!plain(value)) return null;
  const { receivedAt, dmdataTime, dmdataId, oldestHole } = value;
  const time = dmdataTime === null ? null : typeof dmdataTime === "number" && Number.isFinite(dmdataTime) ? dmdataTime : undefined;
  const id = dmdataId === null ? null : dmdataIdOf(dmdataId) ?? undefined;
  const hole = oldestHole === null ? null : holeKinds.find((kind) => kind === oldestHole);
  let received: InputBoundary["receivedAt"] | undefined = null;
  if (receivedAt !== null) {
    const shaped = plain(receivedAt);
    const wallTimeMs = shaped && typeof receivedAt.wallTimeMs === "number" && Number.isFinite(receivedAt.wallTimeMs) ? receivedAt.wallTimeMs : undefined;
    const basis = !shaped ? undefined : receivedAt.basis === null ? null : basisKinds.find((kind) => kind === receivedAt.basis);
    received = wallTimeMs === undefined || basis === undefined ? undefined : { wallTimeMs, basis };
  }
  if (time === undefined || id === undefined || hole === undefined || received === undefined) return null;
  return { inputBoundary: { receivedAt: received, dmdataTime: time, dmdataId: id, oldestHole: hole } };
}

// P3-VM-AC07: publisher が unit ごとに持つ未解決の列。境界は「受信の順でそこ以前の、その unit に振り分けた入力がすべて処理され、
// この世代に入っている位置」で、書込み権を出すときの最古の未解決の直前の入力（未解決が無ければ受信末尾）。書込み権は parser 入力の
// 処理中には出ないので、そこまでの入力は capture した state に入っている。持つのは処理待ち（mailbox の 128 件で有界）・最古の穴
// 1 件・受信末尾 1 件の材料だけで、完了した入力の材料は捨てる（Q-VM-COST）。穴（断った入力・切断・再起動）は C16 まで解決しないので、
// 境界を決めるのは最古の穴だけ。
// 優先度で後着を先に処理しても、先着の処理待ちが残る間は境界はその前で止まる（メモ §2.4 の受信順 10 と 11）。
type MailboxItem = import("../../contracts/p1-parser-boundary.types").ParserMailboxItem;
type BoundaryPosition = Omit<InputBoundary, "oldestHole">;
// confirmable: 接続の無い回の採用で残した穴で、確認を止めない印（P3-RB-AC07 (3)。境界は止める）。
type OldestHole = Readonly<{ from: number; kind: InputHole; before: BoundaryPosition | null; confirmable?: true }>;
// recovering・afterStart（P3-REC-D-HOLE-AFTER-START=A）: 取り直しを始めた印と、始めた後に開いた最古の穴（run の中だけ、envelope の形は変えない）。
// holes: 穴を持つ unit か（P3-RB-D-UF=B。U-E・U-F は本文を取り直さず穴を解く口が無いので、穴を置くと境界が run をまたいで止まる）。
type UnitInputs = { tail: Readonly<{ sequence: number; position: BoundaryPosition }> | null;
  readonly pending: Map<number, BoundaryPosition | null>; oldestHole: OldestHole | null; recovering: boolean; afterStart: OldestHole | null; readonly holes: boolean; holeAfterMark: boolean }; // holeAfterMark: confirmable の印の後に開いた穴（P4-RL-D-HOLE=B、H39 の欠けだけが読む）

class InputBoundaries {
  private readonly units: Map<UnitId, UnitInputs>;

  constructor(holeUnits: readonly UnitId[]) {
    this.units = new Map(runtimeUnits.map((unit) => [unit, { tail: null, pending: new Map(), oldestHole: null, recovering: false, afterStart: null,
      holes: holeUnits.includes(unit), holeAfterMark: false }]));
  }

  // mailbox が受けた入力。basis は host が frame の entry を読んだ時点の根拠で、受信時刻と一緒に運ぶ（K9 の前は null、AC06）。
  queued(item: MailboxItem, basis: WallBasis | null): void {
    const record = this.routed(item);
    if (record == null) return;
    record.pending.set(item.inputSequence, record.tail?.position ?? null);
    this.advance(record, item, basis);
  }

  // host が停止・無応答の owner に断った入力と、mailbox が overload で断った入力。
  refused(item: MailboxItem, basis: WallBasis | null): void {
    const record = this.routed(item);
    if (record == null) return;
    this.hole(record, item.inputSequence, "refused");
    this.advance(record, item, basis);
  }

  // 切断の間: 接続が切れた位置の後ろは、全 unit の穴。
  disconnected(acceptedThroughSequence: number): void {
    for (const record of this.units.values()) this.hole(record, acceptedThroughSequence + 1, "disconnected");
  }

  // 再起動の間: 復元した境界からこの run の最初の入力までは穴で、前の run の最古の穴の種類を引き継ぐ。保存の無い unit
  // （初めての起動・初期化の直後）には前の入力が無いので穴を置かない。
  restarted(unit: UnitId, restoration: "restored" | "empty" | "unavailable", restored: InputBoundary | null): void {
    if (restoration === "empty") return;
    const before = restored == null ? null : { receivedAt: restored.receivedAt, dmdataTime: restored.dmdataTime, dmdataId: restored.dmdataId };
    const record = this.units.get(unit)!;
    // P3-RB-AC04 (1): 穴を持たない unit は復元した位置を受信末尾の材料にする（最初の live の入力までの保存も null に落とさない）。
    if (!record.holes) { if (before != null) record.tail = { sequence: 0, position: before }; return; }
    record.oldestHole ??= { from: 0, kind: restored?.oldestHole ?? "restarted", before };
  }

  // owner が処理を終えた入力（decode で拒否した入力も処理済み）。
  completed(inputSequence: number): void {
    for (const record of this.units.values()) record.pending.delete(inputSequence);
  }

  boundary(unit: UnitId): InputBoundary | null {
    const record = this.units.get(unit)!;
    const hole = record.oldestHole;
    let before = hole == null ? record.tail?.position ?? null : hole.before;
    // Map は入れた順（受信の順）なので先頭が最古の処理待ち。
    for (const [sequence, position] of record.pending) { if (hole == null || sequence < hole.from) before = position; break; }
    return before == null ? null : { ...before, oldestHole: hole?.kind ?? null };
  }

  // P3-REC-AC19・D-HOLE-AFTER-START: 取り直しを始めた（一覧を引き始めた）。これより後に開いた穴は解決の対象にしない。atSequence は範囲の終わりで、
  // 穴の区別は開いた時で行う（切断の穴の from は次の入力の番号なので、番号では始めた前後を分けられない）。
  recoveryStarted(unit: UnitId, atSequence: number): void {
    if (!Number.isSafeInteger(atSequence)) throw new RangeError("invalid recovery start");
    const record = this.units.get(unit)!;
    record.recovering = true;
    record.afterStart = null;
  }

  // P3-REC-AC19 (2)(3)(5): 採用で覆った区間の穴を解き、始めた後に開いた穴を最古の穴へ繰り上げる。解決した位置は自分の受信時刻が null で
  // dmdata 側の時刻か電文 id を持つ境界（両方 null の位置は置かない）。受信末尾がそれより前なら末尾にする。
  resolve(unit: UnitId, throughSequence: number, position: BoundaryPosition): void {
    const record = this.units.get(unit)!;
    if (!record.recovering) return;
    const solved = record.oldestHole?.before ?? null;
    record.oldestHole = record.afterStart;
    record.recovering = false; record.holeAfterMark = false;
    record.afterStart = null;
    // P3-RB-AC03 (4): 位置が両方 null なら、末尾が無いときだけ解いた穴の before を末尾に残す（穴を消して境界を null に落とさない。末尾は処理済みの入力なので戻さない）。
    if (position.dmdataTime == null && position.dmdataId == null) { if (record.tail == null && solved != null) record.tail = { sequence: throughSequence, position: solved }; return; }
    if (record.tail == null || record.tail.sequence <= throughSequence) record.tail = { sequence: throughSequence, position };
  }

  // P3-RB-AC07 (2)(3)・D-GAP=A: 一覧を引き始めた時に接続の無かった回の採用。一覧の終わりから接続までの報を覆わないので最古の穴を残し、before だけを
  // 解決の位置へ進める（位置が両方 null なら変えない）。始めた後に開いた穴は残した穴より新しいので捨て、無ければ確認を止めない印を付ける（C16 の確認の時刻のまま）。
  advanceHole(unit: UnitId, position: BoundaryPosition): void {
    const record = this.units.get(unit)!;
    if (!record.recovering) return;
    const hole = record.oldestHole, confirmable = record.afterStart == null;
    record.recovering = false; record.holeAfterMark = false;
    record.afterStart = null;
    if (hole != null) record.oldestHole = { from: hole.from, kind: hole.kind, before: position.dmdataTime == null && position.dmdataId == null ? hole.before : position,
      ...confirmable ? { confirmable: true } : {} };
  }

  // P3-REC-AC19・AC09（統合担当の決め）: 解決の後にも穴が残る unit には確認を出さない（境界の位置が null でも穴を見る）。印の穴は数えない（P3-RB-AC07 (3)）。
  hasHole(unit: UnitId): boolean { const hole = this.units.get(unit)!.oldestHole; return hole != null && hole.confirmable !== true; }
  lossHole(unit: UnitId): boolean | null { const record = this.units.get(unit)!; return record.holes ? this.hasHole(unit) || record.holeAfterMark : null; } // P4-RL-AC06: H39 の欠け。印の後に開いた穴も数え、穴を持たない unit（U-E・U-F）は null（追えない）
  // 振り分け先の無い入力（ignored・notPorted・unlisted）と取り直しの入力（origin=recovery）は列に入れない。
  private routed(item: MailboxItem): UnitInputs | null {
    const route = classifyHeadType(item.headType);
    return item.origin === "recovery" || route.status !== "ready" ? null : this.units.get(route.unit)!;
  }

  private advance(record: UnitInputs, item: MailboxItem, basis: WallBasis | null): void {
    record.tail = { sequence: item.inputSequence,
      position: { receivedAt: { wallTimeMs: item.receivedAt, basis }, dmdataTime: null, dmdataId: item.dmdataId } };
  }

  private hole(record: UnitInputs, sequence: number, kind: InputHole): void {
    if (!record.holes) return; // P3-RB-AC04 (1): 断った入力・切断でも穴を開かない（refused は受信末尾を進める）
    const opened = { from: sequence, kind, before: record.tail?.position ?? null }; if (record.oldestHole?.confirmable === true) record.holeAfterMark = true; // P4-RL-AC06 (1): 印の穴は残したまま、後に開いた穴を H39 の欠けに数える
    record.oldestHole ??= opened;
    if (record.recovering) record.afterStart ??= opened;
  }
}

// P3-UM-AC16 (3)(b): U-Y のカードの地域。code・name は typhoon.ts の validCode6・BOUNDS.areaName（UTF-16 で 24）と同じ検査（import すると
// checkpoint → domains → units → checkpoint の循環になる）。value は null か 0〜100 の整数。
function readAreas(value: unknown): UnreadableCard["areas"] | null {
  if (!Array.isArray(value) || value.length > CARD_AREAS || encoder.encode(JSON.stringify(value)).byteLength > CARD_AREAS_BYTES) return null;
  const areas: NonNullable<UnreadableCard["areas"]>[number][] = [];
  for (const row of value) {
    if (!plain(row) || typeof row.code !== "string" || !/^\d{6}$/.test(row.code) || typeof row.name !== "string" || row.name.length > 24
      || row.value !== null && (!Number.isInteger(row.value) || Number(row.value) < 0 || Number(row.value) > 100)) return null;
    areas.push({ code: row.code, name: row.name, value: row.value === null ? null : Number(row.value) });
  }
  return areas;
}

export { CARD_AREAS, CARD_AREAS_BYTES, CARD_TEXT, CheckpointCoordinator, CheckpointWriter, INPUT_BOUNDARY_MAX_BYTES, InputBoundaries, LOCAL_BULLETINS_CARDS_MAX_BYTES, LOSS_TALLY_MAX_BYTES,
  TYPHOON_CARDS_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, cardLimits, dmdataIdOf, hashEnvelope, keptCards, keptLosses, lossReasons, serializedEnvelope };
export type { CheckpointFileSystem, CheckpointGrant, CodecMap, Correlation, WritableCheckpoint };
