import type { Operation, ProcessingMarks } from "./p1-parser-boundary.types";
import type { CheckpointMeasurement } from "./p2-eew-e01.types"; import type { TerminalReport } from "./p3-terminal-output.types";
import type {
  CheckpointResult,
  ClockReading,
  CurrentConfirmationEvidence,
  DiagnosticEvent, InputBoundary, LossTally,
  MailboxCompletion,
  MailboxEnvelope,
  NotificationIntent,
  NotificationIntentUpdate,
  PersistenceStatus,
  RuntimeDisplayChange,
  RuntimePublishedOutcome,
  RuntimeRestoration,
  RuntimeUnitId,
  RuntimeUnitView, WallBasis,
} from "./p2-shared-runtime.types";

// P3-EXECUTION-SPLIT-001 (C3a). D-P3-1: the publisher is Node main; resident worker_threads own the units, one per place
// (four since P3-SEISMIC-PLACE-001).
// Every value below crosses a thread by structured clone: plain data only, no function, class instance or shared
// mutable reference (p3-execution-boundary.md §2). No parse tree, canonical unit state or checkpoint bytes appear here.

// One place per unit, kept as one column next to the unit list (P3-C3A-PLACE-COLUMN). Urgent and non-urgent units
// never share a place. An input whose headType is not ready (ignored / notPorted / unlisted) is decoded in "deferred".
// seismic は U-Q だけの場所（P3-SP-D-PLACE=A、台帳 100）: 観測点の多い VXSE53 の処理と U-Q の保存で EEW・津波を待たせない。
export type ExecutionPlace = "urgent" | "seismic" | "weatherCurrent" | "deferred";

// workerData of one owner thread. publisherTimeOriginMs is the publisher's performance.timeOrigin.
// measured は測定の印（host の config.observe != null、P3-C4-AC04）。印があるときだけ owner は full parse と書込み権の着手の
// 時刻を取り、write を数える。印が無いときはどれも作らない。inputHeap は inputDone に heap を載せる印で、補助窓 ownerHeap だけで立てる
// （inputDone の heap は返信の前に取るので、ほかの窓では測りたい区間に入る、P3-C4-OWNER-HEAP=B'）。measured が無ければ使わない。
export type OwnerStartData = Readonly<{ place: ExecutionPlace; stateDirectory: string; publisherTimeOriginMs: number;
  measured: boolean; inputHeap: boolean }>;

// P3-C4-OWNER-HEAP=B': その owner の thread の process.memoryUsage() の heapUsed と external（RSS は process 全体なので載せない）。
export type OwnerHeap = Readonly<{ heapUsedBytes: number; externalBytes: number }>;

// P3-C4-WRITE-COUNT（RES-05）: 1 thread の write の回数（呼出しの数。diagnosticLog だけは追記した行の数）と byte の区分別の累積。checkpoint は checkpoint の file へ直接の
// write、tmp は rename で置き換える一時 file（checkpoint の保存・終了要約）、diagnosticLog は診断 log への追記、other はそれ以外。
export type WriteCounts = Readonly<Record<"checkpoint" | "tmp" | "diagnosticLog" | "other", Readonly<{ count: number; bytes: number }>>>;

// P3-C3A-CLOCK: two clocks, never mixed.
// Business time (receive application, deadlines, dirtySince, capturedAt, ackAt, mailbox settlement): the publisher's
// injected clock at post, extrapolated by real elapsed time: clock + (sharedNow - sharedMs), sharedNow being
// performance.timeOrigin + performance.now() (the same base in every thread). A fixed decision clock in the request
// (intentUpdate.decisionClock, finalize.cutoff) is used as is and never extrapolated.
// Measured time (T2, decode, processing marks, CheckpointMeasurement): the publisher's real monotonic clock,
// sharedNow - publisherTimeOriginMs, with no injected offset (P2-A10-AC03: measurements use Node's real monotonic clock).
export type SentClock = Readonly<{ clock: ClockReading; sharedMs: number; basis: WallBasis; desktopMissing?: true }>; // P3-EF-AC01: clock と同じ時点の時計の根拠（外挿しない）。desktopMissing: デスクトップ通知の道具が無いと起動の確かめで決まった後の要求だけが持つ（P4-RN-AC04 (1)）

export type ParserEnvelope = Extract<MailboxEnvelope, Readonly<{ payload: Readonly<{ kind: "parser" }> }>>;

// The mailbox settles a parser input by identity only; the decode result stays in the owner.
export type ParserSettlement = Omit<Extract<MailboxCompletion, Readonly<{ kind: "parser" }>>, "result">;

// Per owner at most one outstanding request of each kind except intentUpdate (at most 2 per channel: one reservation
// and one result update). The publisher sends nothing else (P3-C3A-AC15).
export type OwnerRequest = SentClock & (
  | Readonly<{ kind: "restore"; runId: string }>
  | Readonly<{ kind: "input"; envelope: ParserEnvelope }>
  | Readonly<{ kind: "deadline" }>
  // All-or-nothing: the owner adopts every update or none. The publisher binds requestId to its reservation
  // (attemptId and channel) and never lets the owner see channel state (P3-C3A-NOTIFY-ADOPT).
  // decisionClock is the unit input clock, as in P2: the selection clock, or the result's completedAt.
  | Readonly<{ kind: "intentUpdate"; requestId: string; unit: RuntimeUnitId; updates: readonly NotificationIntentUpdate[];
      decisionClock: ClockReading }>
  // The write right of one unit (spec §5.8, P3-UWR-AC01). "reconcile" re-checks an uncertain unit (spec §5.7).
  | Readonly<{ kind: "checkpointGrant"; grantId: string; unit: RuntimeUnitId; mode: "save" | "reconcile";
      retryReason: CheckpointMeasurement["retryReason"]; inputBoundary: InputBoundary | null }> // P3-VM-AC07: publisher が出す時点の境界
  // spec §5.9 step 3 (each unit's declared shutdown input) and step 4 (last deadlines, then only checkpointGrant).
  | Readonly<{ kind: "shutdownInput" }> | Readonly<{ kind: "detail"; detail: import("./p2-weather-timeseries-unit.types").WeatherTimeseriesDetailRequest | import("./p3-uw-canon.types").WeatherCurrentDetailRequest | import("./p3-bulletin-text-api.types").BulletinTextRequest | import("./p4-display-wire.types").WireDetailRequest }> // P4-DW-AC08: 新しい part の要求
  // cutoff is the one finalization clock for every owner, decided after every earlier request has been answered;
  // deadlines up to it are applied, later ones are not. Owners apply deadlines only while handling a request.
  // If the stage deadline passes before every earlier reply arrives, no cutoff is decided and finalizationAt stays null.
  | Readonly<{ kind: "finalize"; cutoff: ClockReading }>
  // P3-RECOVERY-001【発注 3】: 1 unit の取り直しの候補（P3-REC-D-CANDIDATE-PLACE=A）。recoveryId は始めた時の epoch を結ぶ（P3-REC-AC07）。
  // 同じ owner に同時に 1 件（P3-C3A-AC15 の未回答 1 件）。候補の本文は origin=recovery の input で別に届く。
  | Readonly<{ kind: "recovery"; recoveryId: string; unit: RuntimeUnitId; phase: "open" | "adopt" | "discard"; uncut?: boolean }> // uncut: 取り直しを始めてからこの要求まで切断が無い（P4-WRC-AC02 (d)）
);

// P3-REC-AC06 (b): 候補の下で owner が見た本文ごとの結果（operation は載せず、publisher が自分の本文の表で突き合わせる）。
// held: unit が取り直しの本文の版を決められず採らなかった（作者裁定 2026-10-28 午後。採用の確認を止める）。
export type RecoveryInputResult = Readonly<{ inputSequence: number; result: "adopted" | "capacityExceeded" | "unreadableReport" | "unreadable" | "held" }>;
export type RecoveryOutcome =
  | Readonly<{ kind: "opened" }>
  | Readonly<{ kind: "discarded" }>
  | Readonly<{ kind: "adopted"; generation: number; inputs: readonly RecoveryInputResult[]; cancelled: readonly string[]; reports: readonly Readonly<{ report: TerminalReport; always: boolean }>[] }> // cancelled: その採用で取消に進んだ unit の subject（P3-RRC-AC03 (4)。端末が待ちから外す）。reports: 端末に出す報を受けた順に（P4-TR-AC01）。always は前と同じ全国の表でも出す印（P4-TR-AC03 (5)）
  | Readonly<{ kind: "generationConflict" }>
  | Readonly<{ kind: "unsatisfied"; reason: "baseMissing" | "clockEvidenceMissing" }>;

// The publisher's bounded mirror entry for one unit. Sent only for units this step changed.
export type OwnerUnitDelta = Readonly<{
  unit: RuntimeUnitId;
  persistence: PersistenceStatus;
  // null: unchanged in this step. A view is the unit's public view, never the unit state.
  view: RuntimeUnitView | null;
  // Pending intents only (at most 128 items / 128 KiB per unit, P2-A7-RES-01/02); terminal records stay in the owner.
  pendingIntents: readonly NotificationIntent[] | null; losses: readonly LossTally[] | null; // P4-RL-AC05 (1): unit の LossTally の行（null は変わらない、行の無い unit は []）
}>;

export type OwnerOutput = Readonly<{
  units: readonly OwnerUnitDelta[];
  outcomes: readonly RuntimePublishedOutcome[];
  displayChanges: readonly RuntimeDisplayChange[];
  confirmationEvidence: readonly CurrentConfirmationEvidence[];
  // Event-scoped confirmation records the publisher retires: events no current subject of the owner still holds.
  retiredEvents: readonly Readonly<{ unit: RuntimeUnitId; operation: Operation; eventId: string }>[];
  diagnostics: readonly DiagnosticEvent[];
}>;

// P4-RF-AC02・AC04: 分野の受信の計算が例外で終わった 1 通。report は同じ報かを見分ける値（分野・種類・運用の区分・EventID・Serial・発表時刻・
// Control/DateTime・InfoType が全部同じなら同じ字）。無いと、端末は壊れた電文を断った時と FlEq の失敗を見分けられない。
export type FailedReport = Readonly<{ unit: RuntimeUnitId; headType: string; operation: Operation; receivedAt: number; report: string }>;

// One reply per request, sent in the order the owner applied them to its state (one port keeps that order);
// checkpointDone is sent when that attempt's filesystem operations have ended and its result has been applied.
export type OwnerReply =
  | Readonly<{ kind: "restored"; units: readonly (OwnerUnitDelta & Readonly<{
      restoration: RuntimeRestoration[RuntimeUnitId]; inputBoundary: InputBoundary | null; startedUnread: boolean; view: RuntimeUnitView; pendingIntents: readonly NotificationIntent[] }>)[]; // P4-CKU-AC08: startedUnread=true の unit の通知は、保存の完了を待たない
      output: OwnerOutput; lastInputSequence: number }> // P3-FINAL-REVIEW-FIX-001: この owner の保存から戻した input-N の最大の N（無ければ 0）。host は次の入力をその次から振る
  // settlement times are business time (mailbox matching). processingStartedMs is T2 in measured time;
  // marks.workerTransferMs = T2 - (sharedMs - publisherTimeOriginMs).
  // full parse の区間（P3-C4-PARSE-MARK）は印が無いと null、parse tree の前で拒否された入力では終了が null。
  | Readonly<{ kind: "inputDone"; settlement: ParserSettlement; processingStartedMs: number; marks: ProcessingMarks;
      decode: Readonly<{ startedMonotonicMs: number; endedMonotonicMs: number; xmlParseStartedMonotonicMs: number | null;
        xmlParseEndedMonotonicMs: number | null }> | null; heap: OwnerHeap | null;
      // P3-C4-AC13(3)②（工程2c）: この入力の採用で世代が上がった unit と、返信の時点の currentGeneration（RuntimeStep.generationInputIds に
      // この入力 ID を持つ unit だけ。入力の前の期限回収だけで上がった世代は入らない）。印が無いと null。
      inputGenerations: Readonly<Partial<Record<RuntimeUnitId, number>>> | null; terminal: TerminalReport | null; // P3-TO-AC01 (2): 端末の材料（recoveryInput と、採らなかった入力は null。例外は P3-TL5-AC01 の満潮の報で、outcome が無くても載る）
      // P3-UWR-AC08（台帳68）: 入力の適用で state が決まった後・view の射影の前に owner が読んだ測定時刻。印が無いと null。
      generationRaisedMs: number | null; output: OwnerOutput; failedReports?: readonly FailedReport[] }> // failedReports: 失敗が無い返信には欄を付けない（P4-RF-AC02）
  // heap は deadlineDone では measured のとき、inputDone では measured と inputHeap の両方のときだけ値を持つ。
  | Readonly<{ kind: "deadlineDone"; heap: OwnerHeap | null; output: OwnerOutput }>
  | Readonly<{ kind: "intentUpdateDone"; requestId: string; adopted: boolean; output: OwnerOutput }>
  // result null: nothing to save or reconcile at grant time. The publisher releases the write right on this reply only.
  // grantStartedMs（owner が権の処理を始めた測定時刻）と writeCounts（この owner の累積）は印が無いと null（P3-C4-AC04）。
  | Readonly<{ kind: "checkpointDone"; grantId: string; unit: RuntimeUnitId; result: CheckpointResult | null;
      measurements: readonly CheckpointMeasurement[]; grantStartedMs: number | null; writeCounts: WriteCounts | null;
      output: OwnerOutput }>
  | Readonly<{ kind: "shutdownInputDone"; output: OwnerOutput }>
  | Readonly<{ kind: "finalizeDone"; appliedThrough: ClockReading; output: OwnerOutput }>
  // P3-UFP-AC07: U-F の詳細の 1 ページ。owner は state も期限も動かさないので output を持たない。
  | Readonly<{ kind: "recoveryDone"; recoveryId: string; unit: RuntimeUnitId; result: RecoveryOutcome; output: OwnerOutput; failedReports?: readonly FailedReport[] }> // failedReports: 採った時の返信だけが、採った結果に入っている失敗の全部を持つ（P4-RF-AC02 (5)）
  | Readonly<{ kind: "detailDone"; response: import("./p2-weather-timeseries-unit.types").WeatherTimeseriesDetailResponse | import("./p3-uw-canon.types").WeatherCurrentDetailResponse | import("./p3-bulletin-text-api.types").BulletinTextResponse | import("./p4-display-wire.types").WireDetailResponse }>; // P4-DW-AC08: 新しい part の応答
