import type {
  DiagnosticDetails,
  MailboxEnqueueResult,
  MailboxEnvelope,
  MailboxStats,
} from "../../contracts/p2-shared-runtime.types";
import type { ExecutionPlace, ParserSettlement } from "../../contracts/p3-execution-split.types";
import { placeOfHeadType } from "../runtime/unit-coverage";

const ITEM_LIMIT = 128;
const BYTE_LIMIT = 16 * 1024 * 1024;
const NORMAL_ITEM_LIMIT = 120;
const NORMAL_BYTE_LIMIT = 14 * 1024 * 1024;
const RESERVED_ITEM_LIMIT = 8;
const RESERVED_BYTE_LIMIT = 2 * 1024 * 1024;
const DIAGNOSTIC_ITEM_LIMIT = 64;
// P3-REC-AC03 (2)・RES-01: 取り直しの本文（origin=recovery）の枠。全体の上限の外で数え、live の受理と overload の判定に入れない
// （無いと 8 MiB×2 件で全体の 16 MiB が埋まり、host が WebSocket を切って EEW の受信も止まる）。
const REST_ITEM_LIMIT = 2;
const REST_BYTE_LIMIT = 2 * 8 * 1024 * 1024;

type Entry = {
  readonly envelope: MailboxEnvelope;
  readonly bytes: number;
  readonly allocation: "normal" | "reserved" | "rest";
  // P3-C3A-AC03: decided at enqueue from headType.
  readonly place: ExecutionPlace;
};

function allocation(envelope: MailboxEnvelope): Entry["allocation"] {
  // P3-REC-AC03 (8): 枠は origin で決め、priorityReason を見ない（VTSE41 の tsunamiCandidate を予約の枠へ入れない）。
  if (envelope.payload.item.origin === "recovery") return "rest";
  const classification = operation(envelope);
  return envelope.priorityReason !== "normal" && (classification === "normal" || classification === "unknown")
    ? "reserved" : "normal";
}

function priority(entry: Entry): number {
  // REST の本文は live より後に取り出す（P3-REC-AC03 (2)）。
  if (entry.allocation === "rest") return 4;
  const classification = operation(entry.envelope);
  if (classification !== "normal" && classification !== "unknown") return 3;
  if (entry.envelope.priorityReason === "eewCandidate") return 1;
  if (entry.envelope.priorityReason === "tsunamiCandidate") return 2;
  return 3;
}

function operation(envelope: MailboxEnvelope): "normal" | "training" | "test" | "nonNormal" | "unknown" {
  // P2-A2-CLASSIFICATION table: scheduling only, not P1's final operation resolution.
  const { headTest, envelopeStatus } = envelope.payload.item;
  if (headTest.kind === "missing" || headTest.kind === "invalid"
    || envelopeStatus.kind === "missing" || envelopeStatus.kind === "invalid") return "unknown";
  if (envelopeStatus.kind === "provided") {
    if (headTest.kind === "provided" && headTest.value !== (envelopeStatus.value !== "normal")) return "unknown";
    return envelopeStatus.value;
  }
  if (headTest.kind === "provided") return headTest.value ? "nonNormal" : "normal";
  return "unknown";
}

// P2-A2-CLASSIFICATION ordering domain: an earlier pending item of the same headType blocks a later one when the
// earlier is unknown and the later normal, or both share a known operation (not nonNormal). `seen` holds the
// operations met so far per headType, so one forward pass decides every entry (P3-C3A-RES-08).
function blockedByEarlier(seen: ReadonlyMap<string, ReadonlySet<string>>, envelope: MailboxEnvelope): boolean {
  const earlier = seen.get(envelope.payload.item.headType);
  if (earlier == null) return false;
  const current = operation(envelope);
  return current === "normal" && earlier.has("unknown")
    || current !== "unknown" && current !== "nonNormal" && earlier.has(current);
}

class Mailbox {
  private accepting = true;
  private readonly pending: Entry[] = [];
  // P3-C3A-RES-01: at most one normal data item in flight per execution place.
  private readonly parserInFlight = new Map<ExecutionPlace, Entry>();
  private lastProgress: number | null = null;
  private initialProgress: number | null = null;
  private lastArrival: number | null = null;
  private highWaterItems = 0;
  private highWaterBytes = 0;
  private accepted = 0;
  private completed = 0;
  private cancelled = 0;
  private rejected = 0;
  private limitViolations = 0;
  private readonly diagnostics: DiagnosticDetails[] = [];
  private droppedDiagnostics = 0;
  private stalledReported = false;

  enqueue(envelope: MailboxEnvelope): MailboxEnqueueResult {
    this.lastArrival = envelope.enqueuedMonotonicMs;
    this.initialProgress ??= this.lastArrival;
    if (!this.accepting) return this.reject("draining", envelope.enqueuedMonotonicMs);

    const bytes = envelope.payload.item.encodedByteLength;
    if (!Number.isSafeInteger(bytes) || bytes < 0) return this.reject("byteLimit", envelope.enqueuedMonotonicMs);
    const entry: Entry = { envelope, bytes, allocation: allocation(envelope),
      place: placeOfHeadType(envelope.payload.item.headType) };
    const lane = [...this.pending, ...this.parserInFlight.values()].filter((candidate) => candidate.allocation === entry.allocation);
    // REST の枠は全体の上限の外（P3-REC-AC03 (2)）。
    const all = entry.allocation === "rest" ? [] : this.entries();
    const laneItemLimit = entry.allocation === "normal" ? NORMAL_ITEM_LIMIT : entry.allocation === "rest" ? REST_ITEM_LIMIT : RESERVED_ITEM_LIMIT;
    const laneByteLimit = entry.allocation === "normal" ? NORMAL_BYTE_LIMIT : entry.allocation === "rest" ? REST_BYTE_LIMIT : RESERVED_BYTE_LIMIT;
    if (all.length + 1 > ITEM_LIMIT || lane.length + 1 > laneItemLimit) return this.reject("itemLimit", envelope.enqueuedMonotonicMs);
    if (this.bytes(all) + bytes > BYTE_LIMIT || this.bytes(lane) + bytes > laneByteLimit) return this.reject("byteLimit", envelope.enqueuedMonotonicMs);

    this.pending.push(entry);
    this.accepted += 1;
    this.checkLimits();
    return { kind: "accepted", stats: this.stats(envelope.enqueuedMonotonicMs) };
  }

  takeNext(nowMonotonicMs: number): MailboxEnvelope | null {
    let selected = -1;
    let selectedPriority = Number.POSITIVE_INFINITY;
    const seen = new Map<string, Set<string>>();
    for (let index = 0; index < this.pending.length; index += 1) {
      const entry = this.pending[index];
      const { envelope } = entry;
      // REST の本文は live の取り出しを止めない（同じ headType の順の判定に入れない、P3-REC-AC03 (2)）。
      if (entry.allocation === "rest") {
        if (!this.parserInFlight.has(entry.place) && priority(entry) < selectedPriority) { selected = index; selectedPriority = priority(entry); }
        continue;
      }
      const eligible = !this.parserInFlight.has(entry.place) && !blockedByEarlier(seen, envelope);
      const { headType } = envelope.payload.item;
      const operations = seen.get(headType) ?? new Set<string>();
      operations.add(operation(envelope));
      seen.set(headType, operations);
      if (!eligible) continue;
      const candidatePriority = priority(entry);
      if (candidatePriority < selectedPriority) {
        selected = index;
        selectedPriority = candidatePriority;
      }
    }
    if (selected < 0) return null;

    const [entry] = this.pending.splice(selected, 1);
    this.parserInFlight.set(entry.place, entry);
    this.lastProgress = Math.max(this.lastProgress ?? nowMonotonicMs, nowMonotonicMs);
    this.stalledReported = false;
    this.checkLimits();
    return entry.envelope;
  }

  // P4-RQ-AC01: その場所の処理中の 1 件を識別子だけで照合し、枠を外したかを返す。時計は場所ごとにずれうるので、返信の時刻は
  // 照合に使わず、最後に進んだ時刻の材料だけにする。
  complete(place: ExecutionPlace, completion: ParserSettlement): boolean {
    const entry = this.parserInFlight.get(place);
    if (entry == null || entry.envelope.messageId !== completion.messageId || entry.envelope.runId !== completion.runId
      || entry.envelope.payload.item.inputId !== completion.inputId
      || entry.envelope.payload.item.inputSequence !== completion.inputSequence
      || entry.bytes !== completion.encodedByteLength) return false;
    this.parserInFlight.delete(place);
    this.completed += 1;
    const at = completion.completedMonotonicMs;
    if (Number.isFinite(at)) this.lastProgress = Math.max(this.lastProgress ?? at, at);
    this.stalledReported = false;
    this.checkLimits();
    return true;
  }

  cancel(inputId: string, nowMonotonicMs: number): MailboxStats {
    const index = this.pending.findIndex(({ envelope }) => envelope.payload.item.inputId === inputId);
    if (index < 0) return this.stats(nowMonotonicMs);
    this.pending.splice(index, 1);
    this.cancelled += 1;
    this.checkLimits();
    return this.stats(nowMonotonicMs);
  }

  // P3-C3B-DEAD-PLACE-INPUT: a stopped owner's items leave in one pass. Pending ones count as cancelled; the in-flight
  // one counts as neither (it was not completed), so a late completion for it releases nothing.
  removePlace(place: ExecutionPlace): Readonly<{ pending: number; inFlight: number; eew: boolean }> {
    let kept = 0, eew = this.parserInFlight.get(place)?.envelope.priorityReason === "eewCandidate"; // eew: 外した入力（待ち・処理中）に U-E の入力があった（P3-ECF-AC07）。eewCandidate は host が VXSE43・VXSE45 にだけ付ける
    for (const entry of this.pending) if (entry.place !== place) this.pending[kept++] = entry; else eew ||= entry.envelope.priorityReason === "eewCandidate";
    const pending = this.pending.length - kept;
    this.pending.length = kept;
    const inFlight = this.parserInFlight.delete(place) ? 1 : 0;
    this.cancelled += pending;
    this.checkLimits();
    return { pending, inFlight, eew };
  }

  beginDrain(nowMonotonicMs: number): MailboxStats {
    this.accepting = false;
    this.checkLimits();
    return this.stats(nowMonotonicMs);
  }

  stats(nowMonotonicMs: number): MailboxStats {
    // P3-REC-AC03 (8): REST の枠の本文は pendingItems に数えない（overload の後の再接続を本文が引き止めない）。
    const live = this.pending.filter((entry) => entry.allocation !== "rest");
    const pendingBytes = this.bytes(live);
    // P3-REC-AC03 (8): 処理中の REST の本文も数えない（overload の後の再接続〔resumeIfDrained〕が本文の処理を待たない）。
    const inFlight = [...this.parserInFlight.values()].filter((entry) => entry.allocation !== "rest");
    const all = [...live, ...inFlight];
    const pendingOldest = this.oldest(live, nowMonotonicMs);
    const incompleteOldest = this.oldest(all, nowMonotonicMs);
    return {
      accepting: this.accepting,
      pendingItems: live.length,
      pendingBytes,
      inFlightItems: inFlight.length,
      inFlightBytes: this.bytes(inFlight),
      lastProgressMonotonicMs: this.lastProgress ?? this.initialProgress,
      lastArrivalMonotonicMs: this.lastArrival,
      highWaterItems: this.highWaterItems,
      highWaterBytes: this.highWaterBytes,
      oldestPendingAgeMs: pendingOldest,
      oldestIncompleteAgeMs: incompleteOldest,
      accepted: this.accepted,
      completed: this.completed,
      cancelled: this.cancelled,
      rejected: this.rejected,
      limitViolations: this.limitViolations,
    };
  }

  drainDiagnostics(nowMonotonicMs: number): DiagnosticDetails[] {
    const stalledMs = this.stalledDurationMs(nowMonotonicMs);
    if (!this.stalledReported && stalledMs != null) {
      this.diagnose("mailboxStalled", stalledMs);
      this.stalledReported = true;
    }
    if (this.droppedDiagnostics > 0) {
      if (this.diagnostics.length === DIAGNOSTIC_ITEM_LIMIT) {
        this.diagnostics.shift();
        this.droppedDiagnostics += 1;
      }
      this.diagnostics.push({ level: "WARN", component: "mailbox", reason: "diagnosticQueueOverflow",
        count: this.droppedDiagnostics });
      this.droppedDiagnostics = 0;
    }
    return this.diagnostics.splice(0);
  }

  // P4-RQ-AC02 (1): 場所が空いているのに電文が渡らない滞留は、場所ごとの見張りに現れず、ここにだけ出る。
  private stalledDurationMs(nowMonotonicMs: number): number | null {
    if (this.initialProgress == null) return null;
    if (this.entries().length === 0) return null;
    const progress = Math.max(this.initialProgress, this.lastProgress ?? this.initialProgress);
    return nowMonotonicMs - progress >= 5_000 ? nowMonotonicMs - progress : null;
  }

  private diagnose(reason: "mailboxRejectedDraining" | "mailboxRejectedItemLimit" | "mailboxRejectedByteLimit"
    | "mailboxStalled" | "mailboxLimitViolation", durationMs?: number): void {
    if (this.diagnostics.length === DIAGNOSTIC_ITEM_LIMIT) {
      this.diagnostics.shift();
      this.droppedDiagnostics += 1;
    }
    this.diagnostics.push({ level: reason === "mailboxLimitViolation" ? "ERROR" : "WARN",
      component: "mailbox", reason, count: 1, ...(durationMs == null ? {} : { durationMs }) });
  }

  // live の上限で数える項目（REST の枠を除く）。
  private entries(): Entry[] {
    // ponytail: the declared 128-item ceiling makes a scan safer than mirrored counters.
    return [...this.pending, ...this.parserInFlight.values()].filter((entry) => entry.allocation !== "rest");
  }

  private bytes(entries: readonly Entry[]): number {
    return entries.reduce((sum, entry) => sum + entry.bytes, 0);
  }

  private oldest(entries: readonly Entry[], nowMonotonicMs: number): number | null {
    return entries.length === 0 ? null : Math.max(0, nowMonotonicMs - Math.min(...entries.map((entry) => entry.envelope.enqueuedMonotonicMs)));
  }

  private reject(reason: "draining" | "itemLimit" | "byteLimit", nowMonotonicMs: number): MailboxEnqueueResult {
    this.rejected += 1;
    this.diagnose(reason === "draining" ? "mailboxRejectedDraining"
      : reason === "itemLimit" ? "mailboxRejectedItemLimit" : "mailboxRejectedByteLimit");
    return { kind: "rejected", reason, stats: this.stats(nowMonotonicMs) };
  }

  private checkLimits(): void {
    const all = this.entries();
    this.highWaterItems = Math.max(this.highWaterItems, all.length);
    this.highWaterBytes = Math.max(this.highWaterBytes, this.bytes(all));
    const normal = all.filter((entry) => entry.allocation === "normal");
    const reserved = all.filter((entry) => entry.allocation === "reserved");
    const rest = [...this.pending, ...this.parserInFlight.values()].filter((entry) => entry.allocation === "rest");
    if (rest.length > REST_ITEM_LIMIT || this.bytes(rest) > REST_BYTE_LIMIT || all.length > ITEM_LIMIT || this.bytes(all) > BYTE_LIMIT
      || normal.length > NORMAL_ITEM_LIMIT || this.bytes(normal) > NORMAL_BYTE_LIMIT
      || reserved.length > RESERVED_ITEM_LIMIT || this.bytes(reserved) > RESERVED_BYTE_LIMIT) {
      this.limitViolations += 1;
      this.diagnose("mailboxLimitViolation");
    }
  }
}

export { Mailbox };
