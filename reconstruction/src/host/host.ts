import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { WebSocket } from "ws";
import type { RawData } from "ws";

import type { P2HostObservation } from "../../contracts/p2-eew-e01.types";
import type { ParserDiagnostic } from "../../contracts/p1-parser-boundary.types";
import type { ClockReading, DiagnosticLevel, DiagnosticReason, MailboxEnvelope, ShutdownSummary, WallBasis } from "../../contracts/p2-shared-runtime.types";
import type { DmdataClassification, DmdataSubscription } from "../../contracts/p3-dmdata-connect.types"; import type { HostCommandPort, HostStatus, OwnerFault, OwnerNotice, NotificationGate, NotificationGateVerdict } from "../../contracts/p3-cli-repl.types";
import { startDisplayServer } from "../http-sse/http-sse"; import type { DisplaySnapshot, DisplayWorkerView } from "../../contracts/p2-snapshot-sse.types"; import type { TerminalSink } from "../terminal/output"; import type { DisplayHostView, DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { ingestXmlData } from "../ingress/ingress";
import type { ParsedFrame } from "../ingress/ingress";
import { abortNotificationAttempt, resolveRepoPath, runNotificationAttempt } from "../notification-delivery/adapter";
import type { ExecutionPlace, OwnerReply, OwnerStartData } from "../../contracts/p3-execution-split.types";
import { RuntimeCompositionRoot, diagnosticFailureLine, linkedUnitCodecs, places } from "../runtime/composition-root";
import { completeDiagnostic } from "../runtime/runtime-diagnostic";
import { closeSocket, listSockets, startSocket } from "./dmdata-rest"; import { ListRequestLane, pollClassification, startupPlan, walkList } from "../recovery/recovery";
import { BodyRequestLane, fetchBody } from "../recovery/recovery";

// P3-DC2-D-BACKOFF（H26）: { dmdata } の繋ぎ直しの待ちは 5 秒から倍々で 60 秒まで。{ wsUrl } は固定 5 秒のまま（P2-A10-AC12・P2-A10-HOST）。
const RECONNECT_MS = 5_000, BACKOFF_CAP_MS = 60_000;
// 60 秒の待ちを 10 回使った後は 120 秒（作者裁定 Q-DC2-AUTHOR）。Retry-After は setTimeout が受ける最大まで（越えると 1 ms で発火する）。60 秒以上続いた接続を失ったら数え直す（P3-DC2-D-RESET）。
const CAPPED_RETRIES = 10, LONG_RETRY_MS = 120_000, TIMEOUT_MAX_MS = 2_147_483_647, STABLE_MS = 60_000;
// P3-C2-RES-04 / DLV-02 (provisional; legacy ws-client.ts:54): handshake limit, and the current WS is cut 90 s after its last frame.
const HANDSHAKE_MS = 15_000;
// P4-RCF-RES-04（Pi で確かめた値、Q-RCF-PI-START）: 起動の一覧が最初の接続を待つ上限。無いと、WebSocket だけ繋がらない起動で、止まっていた間の警報が出ない。
const WALK_WAIT_MS = 15_000;
const LIVENESS_MS = 90_000;
// P3-DC3-AC02・D-NULL-LIMIT: 上限を読めないとき（契約の一覧の失敗・connectionCounts の不正・{ wsUrl }）の上限。今と同じ 4 本で数える。
const SOCKET_LIMIT = 4;
// P3-C2-RES-07 (spec:889): the stop request through the connection cleanup, inside the overall shutdown limit.
const STOP_LIMIT_MS = 30_000;
const TICK_MS = 1_000; const FAULT_RANK: Readonly<Record<ExecutionPlace, number>> = { urgent: 0, seismic: 1, weatherCurrent: 2, deferred: 3 }; // P4-RF-AC05 (7): 端末に並べる順
// dmdata control frames (start/ping/pong/error) are small: a small frame is decoded and parsed once here and the
// result goes on to ingress. Larger frames go straight to ingress, which parses them once (P3-C3A-RES-04).
const CONTROL_PEEK_BYTES = 16 * 1024;
const knownClassifications: Readonly<Record<DmdataClassification, true>> = {
  "telegram.earthquake": true, "eew.forecast": true, "eew.warning": true, "telegram.volcano": true, "telegram.weather": true,
};

// P3-C2-ENTRY: one start function; only how the connection is obtained differs, frames take the same path.
type P2HostConfig = Readonly<({ wsUrl: string; origin?: "replay"; dmdata?: never } | { dmdata: DmdataSubscription; wsUrl?: never; origin?: never }) & {
  stateDirectory: string; home?: DisplayHostView["home"]; /* 設定した地域の番号（P4-RGN-AC04）。渡さない起動では画面へ送る値に欄が無い */ tsunamiBlink?: DisplayHostView["tsunamiBlink"]; /* 津波の線の点滅を設定で止めた時だけ（P4-TSL-AC11） */ scale?: DisplayHostView["scale"]; /* 表示スケール（P4-DSC-AC02）。渡さない時は home と同じ */ saveSetting?: (key: string, value: unknown) => Promise<"invalid" | "failed" | Readonly<{ view: Pick<DisplayHostView, "tsunamiBlink" | "scale"> }>>; /* 画面からの設定の保存（P4-SET-AC02）。view は保存した項目の、画面へ送る値 */ contracts?: (apiKey: string, signal: AbortSignal) => Promise<Readonly<{ classifications: readonly string[] }> | null>; // P3-NC2-AC01 (1): 402 の後に読み直す契約の一覧（dmdata の起動だけが呼ぶ）。null は一覧の失敗
  diagnosticDirectory: string; terminal?: TerminalSink; // P3-TO-AC01 (4): 端末の列（無ければ端末に出さない）
  displayPort: number | null; notificationGate?: NotificationGate; // P3-CLI-AC16 (1): null は起動で表示の server を開かない。門が無ければ adapter の既定のまま
  clock: () => ClockReading; onDmdataTime?: (asked: ClockReading, received: ClockReading, serverMs: number) => void; stopRequest?: AbortSignal; // P3-CSTOP-AC01 (1): CLI の終了の要求。host が SIGINT・SIGTERM を聞き始める前の要求と SIGHUP も stop() へ届ける。onDmdataTime は P4-CM-AC01 (3): { dmdata } の起動で dmdata の時刻を受けるたびに、要求の直前の読み・受けた時の読みと渡す
  observe: ((observation: P2HostObservation) => void) | null; measureInputHeap?: boolean; displayBind?: Readonly<{ measurementAddress: string }>;
}>;

// How one connection attempt ended; the retry interval follows from it (P3-C2-RETRY). retryLater は REST の段の失敗で、理由と Retry-After を運ぶ（P3-DC2-AC03）。
type Attempt = "opened" | "retrySoon" | Readonly<{ kind: "retryLater"; failure: NonNullable<HostStatus["lastFailure"]>; retryAfterMs: number | null }> | "authRejected" | "stopped";
type ControlHead = { type?: unknown; pingId?: unknown; socketId?: unknown; classifications?: unknown; close?: unknown; time?: unknown };

function toBuffer(raw: RawData): Buffer {
  return Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
}

// P3-C3A-AC04: the one fatal UTF-8 decode and JSON.parse of a small frame, as ingress would do it; the result goes
// on to ingress, which then does not parse again (invalid UTF-8 or JSON is rejected there as envelopeInvalid).
function parseFrame(bytes: Uint8Array): ParsedFrame {
  const start = performance.now();
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return { kind: "parsed", value, jsonMs: performance.now() - start };
  } catch { return { kind: "failed" }; }
}

// Only a parsed object can be a control frame; anything else goes the data path.
function controlHead(value: unknown): ControlHead | null {
  return value != null && typeof value === "object" ? value : null;
}

const isStrings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** The one P2 product host: WS frames in, mailbox, decode, runtime, display out. displayPort が number の起動は戻りの displayPort も number（{ wsUrl } の呼び手を変えない、P3-CLI-AC16 (1)）。flushDiagnostics は呼んだ時点で診断の列にある行と書き出し中の行を、file へ書き終えるか、書けずに数えて捨てるまで待つ（上限は呼び手が持つ、P3-DXF-AC02）。 */ function startP2Host(config: P2HostConfig & Readonly<{ displayPort: number }>): Promise<HostCommandPort & Readonly<{ flushDiagnostics(): Promise<void> }> & Readonly<{ displayPort: number }>>; function startP2Host(config: P2HostConfig): Promise<HostCommandPort & Readonly<{ flushDiagnostics(): Promise<void> }>>;
async function startP2Host(config: P2HostConfig): Promise<HostCommandPort & Readonly<{ flushDiagnostics(): Promise<void> }>> {
  const { clock } = config;
  // P3-C2-AC01: checked before anything starts; the appName is validateAppConfig's (empty and "fleq" are refused there).
  if (config.dmdata != null) {
    const { apiKey, classifications } = config.dmdata;
    if (apiKey.trim() === "" || classifications.length === 0 || new Set(classifications).size !== classifications.length
      || !classifications.every((item) => Object.hasOwn(knownClassifications, item)))
      throw new Error("invalid dmdata subscription");
  }
  const runId = randomUUID();
  // A measurement observer must not change the product path.
  const emit = (observation: P2HostObservation) => {
    if (config.observe == null) return;
    try { config.observe(observation); } catch { /* observer failure is the runner's to detect */ }
  };
  let latestWire: DisplayWireSnapshot | null = null, stopBy = Infinity, lastFailure: HostStatus["lastFailure"] = null, lastLossFrameWallMs: number | null = null; // P4-DS-RET-02: 表示を閉じている間も持ち、開き直しで送る。stopBy は P4-DCF-D-STOP-CAP の停止の全体の上限（closeServer は起動の失敗から startRuntime の途中にも呼ばれるので、ここで宣言する）。lastFailure は最後の失敗の理由（P3-DC2-AC03）、lastLossFrameWallMs は切断の時点の最後の受信の wall で、次の切断まで変えない（P3-TO-AC10 (2)）。保存を読み戻す間の公開も hostView から読むので、startRuntime より前で宣言する（P3-CLI-D-O2-HOST-LINES、P4-SN-AC01 (3)）
  let accepting = false; const { saveSetting } = config, screen: Pick<DisplayHostView, "tsunamiBlink" | "scale"> = { tsunamiBlink: config.tsunamiBlink, scale: config.scale }, settings: Parameters<typeof startDisplayServer>[0]["settings"] = saveSetting == null ? undefined : { waiting: 0, save: async (key, value) => { if (!accepting || stopping != null) return "unavailable"; const saved = await saveSetting(key, value); if (typeof saved === "string") return saved; if (stopping == null) { Object.assign(screen, saved.view); root.republish(); } return "saved"; } }; let server: Awaited<ReturnType<typeof startDisplayServer>> | null = null, latestSnapshot: DisplaySnapshot | null = null, latestWorker: DisplayWorkerView = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null }; const displayOptions = (port: number): Parameters<typeof startDisplayServer>[0] => ({
    host: config.displayBind ?? "127.0.0.1", port,
    worker: latestWorker,
    browserAssets: { htmlPath: resolveRepoPath("reconstruction/src/display/chrome-eew/index.html"),
      moduleDirectory: resolveRepoPath("reconstruction/dist/chrome-eew/src/display/chrome-eew") },
    onMarker: (marker, displayVersion) => emit({ kind: "marker", point: "T4", runId, displayVersion, monotonicMs: marker.monotonicMs }),
    onSerialize: ({ version, bytes, durationMs }) => emit({ kind: "publishSerialization", displayVersion: version, bytes, durationMs }), detail: (request) => root.requestDetail(request), settings, wireAssets: { htmlPath: resolveRepoPath("reconstruction/src/display/screen/index.html"), moduleDirectory: resolveRepoPath("reconstruction/dist/screen/src/display/screen"), mapDirectory: resolveRepoPath("reconstruction/assets/gis/shapes") },
  }); let displayQueue: Promise<unknown> = Promise.resolve(); if (config.displayPort != null) server = await startDisplayServer(displayOptions(config.displayPort)); // P3-CLI-D-O2-HOST-LINES: 表示と門の包みは startRuntime の間から呼ばれるので、読む変数はここで宣言する。settings の save は起動の途中にも呼ばれるので、後で宣言する stopping より先に accepting を見る（P4-SET-AC01 (5)）

  // P3-C3A-AC01: one resident owner thread per execution place (dist worker entry), created once here, never per input or request.
  const workers = new Map<ExecutionPlace, Worker>();
  let root: RuntimeCompositionRoot;
  // From the worker close stage (and on a failed start) an owner's exit is expected and is not a failure (P3-C3B).
  let ownersStopping = false;
  // One terminate per owner: the worker close stage starts it, and later callers (the clean-up after stop() and a
  // failed start) wait for the same promise instead of terminating again.
  let ending: Promise<void> | null = null;
  const endOwners = (): Promise<void> => {
    ownersStopping = true;
    ending ??= Promise.all([...workers.values()].map((worker) => worker.terminate())).then(() => {});
    return ending;
  };
  let started = false, forecastGranted = false, startClassifications: readonly string[] | null = null, lastStart: readonly string[] | null = null, dropCounts: Readonly<Record<string, number>> = {}; const ownerFaults = new Map<ExecutionPlace, OwnerFault>(), faultsInOrder = () => [...ownerFaults.values()].sort((left, right) => FAULT_RANK[left.place] - FAULT_RANK[right.place]); // P3-ED43-AC01: 今の接続の start frame が eew.forecast を含み、dmdata の設定で起動した。P3-TL7-AC04 (6): 今の接続で受理した start の区分。P3-NC2-AC09: 端末が読み取りの間の確立を取りこぼさないよう、前の確立の start（替える前の字）から外れた区分を数で渡す
  // P3-C3B-OWNER-STOP (A): an owner's error, or an exit before endOwners, stops that owner only; the process goes on.
  // Before the runtime has started, the recorded stop rejects startRuntime (and so startP2Host) instead.
  // root is unassigned only if its constructor threw; the catch below then ends the owners. A stop can empty the mailbox (its items leave it) while the WS is cut for overload: that is a drain too.
  const ownerNotice = (notice: OwnerNotice) => { if (notice.kind === "responded") ownerFaults.delete(notice.place); else if (notice.kind !== "viewStopped") ownerFaults.set(notice.place, notice); config.terminal?.ownerNotice(notice); }; // P4-RF-AC05 (7): 帯は 1 回で流れるので、続いている間は status() にも残す。画面の表示の停止は残さない（残すと画面・status・入力の行に処理の停止と出る、AC06 (6)）
  const ownerFailed = (place: ExecutionPlace, cause: unknown) => {
    if (root == null) return;
    const stoppedAt = root.ownerFailed(place, cause);
    if (started) { resumeIfDrained(); if (stoppedAt != null && root.state.shutdown.stage === "running") ownerNotice({ place, kind: "stopped", fromWallMs: stoppedAt.wallTimeMs }); } // P3-OSN-AC01・P4-RF-AC05: 場所の初めての停止だけを、停止を求める前に限って端末へ 1 回渡す
  };
  // P3-CK-AC01: 手元の時計の確かめ（作者裁定の案 1・案 A）。時計は差し替えず、接続先の時刻を受けたその場で比べるだけで、後の読みへ外挿しない。
  // 置き値: 起動から 30 秒の待ち（P3-CK-DLV-01）、幅と G の上限 5 秒（一番短い TTL の 3 分の 1）、R〜M の休止 1 秒（Q-CK-RULER）。
  const CLOCK_WAIT_MS = 30_000, CLOCK_TOLERANCE_MS = 5_000, CLOCK_PAUSE_MS = 1_000;
  // t0: startRuntime に渡した時計の monotonic。seenMs: host が見た最新の読み。inTime: M が締切より前の合う確かめがあった。
  let t0 = Infinity, seenMs = -Infinity, verified = false, inTime = false, deadlineMissed = false;
  // P3-CK-AC01 (3)(5): 締切の印は一度立てたら下ろさない。過去の時計を渡されても seenMs は戻らない。通知用の根拠（root の wallBasis）は先に今の観測を渡してから印を読み、印を状態より先に見る。
  const wallBasis = (at: ClockReading): WallBasis => {
    if (at.monotonicMs > seenMs) seenMs = at.monotonicMs;
    if (!inTime && seenMs >= t0 + CLOCK_WAIT_MS) deadlineMissed = true;
    return verified ? "verified" : seenMs < t0 + CLOCK_WAIT_MS ? "awaiting" : "unverified";
  };
  // Q-CK-RULER: asked は要求の直前の読み（R・Wr）、received は受けた瞬間の読み（M・Wm）、serverMs は接続先の時刻 S。真の時刻は M で
  // [S, S + G] にあるので、合うなら手元の時計のずれは ±5 秒の内。確かめにならないものは状態を変えない。
  const verifyClock = (asked: ClockReading, received: ClockReading, serverMs: number, subSecond: boolean): void => {
    wallBasis(received);
    const wallMs = received.wallTimeMs - asked.wallTimeMs, monotonicMs = received.monotonicMs - asked.monotonicMs;
    // R〜M の休止か wall の飛び（見分けないが、どちらでも次の確かめを待つ安全な向き）。
    if (wallMs - monotonicMs > CLOCK_PAUSE_MS) return;
    const gap = Math.max(monotonicMs, wallMs) + (subSecond ? 0 : 1_000);
    if (gap > CLOCK_TOLERANCE_MS) return;
    const skew = received.wallTimeMs - serverMs;
    verified = gap - CLOCK_TOLERANCE_MS <= skew && skew <= CLOCK_TOLERANCE_MS;
    if (verified && received.monotonicMs < t0 + CLOCK_WAIT_MS) inTime = true;
  };
  // 暦の上で実在する UTC の年月日と時刻だけを数にする（Date.parse は 2 月 30 日を 3 月 2 日に丸めるので、組み直して一致を見る）。
  const calendarMs = (year: number, monthIndex: number, day: number, hour: number, minute: number, second: number): number => {
    const ms = Date.UTC(year, monthIndex, day, hour, minute, second), at = new Date(ms);
    return hour < 24 && minute < 60 && second < 60 && at.getUTCFullYear() === year && at.getUTCMonth() === monthIndex && at.getUTCDate() === day ? ms : NaN;
  };
  // 接続を頼む直前の読み（{ dmdata } は socket start の POST の直前、{ wsUrl } は WebSocket を作る直前）。
  let startAsked: ClockReading | null = null;
  try {
    const entry = resolveRepoPath("reconstruction/dist/src/runtime/owner-worker.js");
    // P3-SP-AC02 (2): root と同じ一覧で立てる（足し忘れた場所の入力は owner の無いまま mailbox に残る）。
    for (const place of places) {
      const worker = new Worker(entry, { workerData: { place, stateDirectory: config.stateDirectory, publisherTimeOriginMs: performance.timeOrigin,
        measured: config.observe != null, inputHeap: config.observe != null && config.measureInputHeap === true } satisfies OwnerStartData, ...(place === "urgent" || place === "seismic" ? {} : { resourceLimits: { maxYoungGenerationSizeMb: 12 } }) }); // weatherCurrent は E05-P の山の若い世代の広がり（J2、P3-WYL-RES-01、作者裁定 D-WYL-NEXT）、deferred は e05y-P の山の区間の heap の枠の広がり（S1V、P3-DYL-RES-01、作者裁定 D-DYL-NEXT）なので縛る。urgent は回収の増えを EEW・津波に持ち込まないよう縛らない。seismic は震度速報の処理を延ばさないよう縛らない（P3-SP-D-YOUNG=A）。古い世代は縛らない
      workers.set(place, worker);
      worker.on("message", (reply: OwnerReply) => {
        // AC13: T2 and decode are the owner's times, so they are observed before the reply is projected (T3).
        if (reply.kind === "inputDone") {
          const { inputId } = reply.settlement;
          emit({ kind: "marker", point: "T2", runId, inputId, monotonicMs: reply.processingStartedMs });
          if (reply.decode != null) emit({ kind: "decode", runId, inputId, ...reply.decode });
        }
        observeHeap(place, reply); root.receive(place, reply);
      });
      worker.on("error", (error) => ownerFailed(place, error));
      worker.on("exit", (code) => { if (!ownersStopping) ownerFailed(place, new Error(`owner thread exited (code ${code})`)); });
    }
    root = new RuntimeCompositionRoot({ appName: config.dmdata?.appName ?? "fleq-p2", legacyAppName: "fleq", stateDirectory: config.stateDirectory,
      legacyStateDirectory: `${resolve(config.stateDirectory)}.legacy`, diagnosticDirectory: config.diagnosticDirectory },
    linkedUnitCodecs, {
      send: (place, request) => workers.get(place)!.postMessage(request), clock, wallBasis: (at) => { const basis = wallBasis(at); return deadlineMissed ? "unverified" : basis; }, measure: config.observe == null ? undefined : emit,
      contentBasis: wallBasis, reportFailure: config.terminal != null && process.stderr.isTTY ? (event) => { config.terminal?.diagnosticFailed(diagnosticFailureLine(event)); } : undefined, // P3-EF-AC01: 締切の印を反映しない生の状態。P4-TOUT-AC02: 標準エラーの端末が詰まると、main が直に書く 1 行で受信が止まる
      notificationAdapter: config.notificationGate == null ? undefined : gatedAdapter(config.notificationGate), notificationGate: config.notificationGate, display: { publish: publishDisplay, setWorker: setDisplayWorker,
        onMarker: (marker, displayVersion) => emit({ kind: "marker", point: "T3", runId, displayVersion, monotonicMs: marker.monotonicMs }), mirror: (mirror) => { config.terminal?.mirror(mirror); }, publishWire: (snapshot, urgent) => { latestWire = snapshot; server?.publishWire(snapshot, urgent); }, flushWire: () => server?.flushWire(), hostView: () => ({ failure: lastFailure, lostFrameAt: lastLossFrameWallMs, faults: faultsInOrder(), home: config.home, ...screen, ...(verified ? {} : { clock: "unverified" }) }) }, // P3-TP-AC06 (2)。clock は 30 秒の締切の印でなく、いちばん新しい確かめで決める（P4-ECM-AC01 (2)）。screen は画面からの保存で替わる（P4-SET-AC03）
      onMeasurements: (measurements) => { for (const measurement of measurements) emit({ kind: "checkpoint", measurement }); },
      onOwnerNotice: ownerNotice, onReceiving: () => beginWalk(true), onRecoveryDone: (reply) => { config.terminal?.recoveryDone(reply); }, onInputDone: (reply, adopted) => { // P4-TR-D-GATE=A: 取り直しの採用は root が反映した後に端末へ渡す
        const { inputId } = reply.settlement;
        if (config.observe != null) {
          // A decoded input has its parse marks; a parser rejection has none (no processing record, as before).
          const { workerTransferMs: _transfer, ingressJsonMs: _json, ...parsed } = reply.marks;
          if (Object.values(parsed).some((value) => value != null)) emit({ kind: "processing", measurement: { runId, inputId,
            startedMonotonicMs: reply.processingStartedMs, endedMonotonicMs: performance.now(),
            marks: { ...reply.marks, ingressJsonMs: ingressJsonMs.get(inputId) ?? null } } });
          ingressJsonMs.delete(inputId);
        }
        config.terminal?.inputDone(reply, adopted); resumeIfDrained(); // P3-TO-AC08 (1): 端末は列に積むだけ
      },
      shutdownHooks: { drainMailbox: async (_deadline, active) => root.drainInputs(active), closeWorker: endOwners },
    });
    const begun = clock(); t0 = begun.monotonicMs; await root.startRuntime(runId, begun, { desktop: { kind: "idle" }, sound: { kind: "idle" } });
    started = true;
  } catch (error) {
    // Every owner created so far ends before the rejection (P3-C3A-AC01).
    await endOwners();
    if (server != null) await closeServer(server);
    throw error;
  }
  const mailbox = root.mailbox;

  let stopping: Promise<ShutdownSummary> | null = null;
  let socket: WebSocket | null = null; let narrowed: readonly DmdataClassification[] | null = null; // P3-NC2-AC01 (2): 402 の後に絞った区分。null は起動の区分のまま（保存しない）
  let reconnectTimer: NodeJS.Timeout | null = null;
  // The attempt in flight (or the last one); stop() lets it settle before releasing the own dmdata socket.
  let attempt: Promise<Attempt> | null = null, attempting = false, retries = 0, lostConnections = 0, establishedAt: number | null = null; // P3-CLI-AC16 (6)・P3-DC2-AC02・AC03・AC09: 試みの最中か、繋ぎ直しの数 n（timer を張った数）、確立した接続を失った数、確立した時刻（monotonic）
  // The id a successful POST returned to this process, until a DELETE succeeds or a list no longer has it (RES-02).
  let ownSocketId: number | null = null; let failedHost: string | null = null; // P3-DE-AC01・AC05: 最後に失敗した WS の host 名だけ（URL・ticket は持たず、保存も表示もしない）
  // Aborted at the stop request + 30 s: every dmdata REST still in flight is destroyed and none starts (RES-07).
  const halt = new AbortController();
  // Monotonic time of the current WS's open or last frame (P3-C2-LIVENESS).
  let lastFrameAt = 0;
  let overloaded = false; let capacityClosed: WebSocket | null = null; // P3-DC3-AC06: 4409 を読んだ WS。同じ WS の 2 つ目の 4409（terminate の後も同じ受信の frame が届く）で WARN を重ねない
  let lastSequence = root.restoredInputSequence; // P3-FINAL-REVIEW-FIX-001: 保存にある input-N の次から振る（1 から振ると戻したカード・報・intent の番号と重なる。台帳 140）
  let lastAccepted: Readonly<{ sequence: number; inputId: string }> | null = null;
  // Only kept while observing: ingress's JSON time is one of the seven P1 durations of the processing record.
  const ingressJsonMs = new Map<string, number | null>();
  // P3-CK-AC01 (2): 応答待ちの時計の確かめの REST と、最後に尋ねた時の monotonic。
  let probing: Promise<void> | null = null;
  let probedAt: number | null = null;
  let walkBy: number | null = null; // 接続を待たずに起動の一覧を引き始める monotonic（null は、辿らない起動か引き始めた後）

  const recordRejected = (diagnostic: ParserDiagnostic, wallTimeMs: number) =>
    root.enqueueDiagnostic(root.projectParserDiagnostic(diagnostic, runId, wallTimeMs).event);
  // WARN and ERROR carry no count or durationMs: the sink counts repeats in count (AC05).
  const note = (level: DiagnosticLevel, reason: DiagnosticReason, count?: number) =>
    root.enqueueDiagnostic(completeDiagnostic({ level, component: "host", reason, ...(count == null ? {} : { count }) }, clock(), runId));

  const dispatchLost = () => {
    if (root.state.shutdown.stage !== "running") return;
    const at = clock(); if (establishedAt != null) { lostConnections += 1; lastLossFrameWallMs = root.lastReceivedWallMs; if (at.monotonicMs - establishedAt >= STABLE_MS) retries = 0; establishedAt = null; } root.dispatch({ kind: "connectionLost", acceptedThroughSequence: lastAccepted?.sequence ?? -1, clock: at }); // P3-DC2-AC09 (3)・D-RESET: 確立した接続だけ数え、60 秒以上続いていたら n を数え直す
  };

  // The one place an attempt starts: an unexpected rejection counts as a WS failure, so stop() and the retry still run.
  function startAttempt(): Promise<Attempt> {
    attempting = true; attempt = connect().catch((): Attempt => "retrySoon").then((result) => { attempting = false; if (stopping == null && result !== "opened" && result !== "stopped") lastFailure = result === "retrySoon" ? "network" : result === "authRejected" ? result : result.failure; return result; }); // P3-DC2-AC03 (3): 停止の後は書かない
    return attempt;
  }

  function startConnect(): void {
    if (attempting || socket != null || stopping != null) return; void startAttempt().then(retryAfter); // P3-CLI-AC16 (6): 試行は同時に最大 1 本（閉じかけの WS の close が後から timer を張っても重ねない）
  }

  function retryAfter(result: Attempt): void {
    if (result === "retrySoon") scheduleReconnect(null);
    else if (typeof result === "object") scheduleReconnect(result.retryAfterMs);
  }

  function scheduleReconnect(retryAfterMs: number | null): void {
    if (stopping != null || reconnectTimer != null) return;
    retries += 1; reconnectTimer = setTimeout(() => { reconnectTimer = null; startConnect(); }, reconnectDelay(retries, retryAfterMs)); // P3-DC2-AC02 (1): n を増やすのは timer を張るここだけ
  }

  // Overload reconnects only after the parser input waiting in the mailbox is gone; a normal disconnect uses the timer.
  function resumeIfDrained(): void {
    if (!overloaded || stopping != null) return;
    const stats = mailbox.stats(clock().monotonicMs);
    if (stats.pendingItems !== 0 || stats.inFlightItems !== 0) return;
    overloaded = false;
    startConnect();
  }

  function overload(reason: "itemLimit" | "byteLimit", ws: WebSocket, wallTimeMs: number): void {
    overloaded = true;
    // The loss starts after the last accepted input; the event timestamp is the loss start wall clock.
    root.enqueueDiagnostic(completeDiagnostic({ level: "WARN", component: "host",
      reason: reason === "itemLimit" ? "mailboxRejectedItemLimit" : "mailboxRejectedByteLimit",
      ...(lastAccepted == null ? {} : { inputId: lastAccepted.inputId }), count: lastAccepted?.sequence ?? -1 },
    { wallTimeMs, monotonicMs: clock().monotonicMs }, runId));
    dispatchLost();
    socket = null;
    ws.terminate();
    resumeIfDrained();
  }

  // P3-C2-AC05/AC06: a well-formed start is recorded and ends reconnecting; a malformed one is an unknown control frame.
  function acceptStart(head: ControlHead, t0: number, wallTimeMs: number): boolean {
    const { socketId, classifications } = head;
    if (typeof socketId !== "number" || !Number.isInteger(socketId) || !isStrings(classifications)) return false;
    note("INFO", "dmdataSocketStarted", socketId);
    if (config.dmdata?.classifications.some((item) => !classifications.includes(item))) note("WARN", "dmdataSubscriptionNarrowed"); forecastGranted = config.dmdata != null && classifications.includes("eew.forecast"); startClassifications = classifications.map((item) => item.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")); if (config.dmdata != null) { const before = lastStart; if (before != null) { const dropped = config.dmdata.classifications.filter((item) => before.includes(item) && !classifications.includes(item)); if (dropped.length > 0) dropCounts = { ...dropCounts, ...Object.fromEntries(dropped.map((item) => [item, (dropCounts[item] ?? 0) + 1])) }; } lastStart = classifications; } // 区分は起動画面の「区分:」の行へ字のまま出るので制御の字を半角の空白に替える。照合は替える前の字で行う（台帳 139、P4-TERMINAL-EXTERNAL-TEXT-002）
    root.recordConnected(wallTimeMs, config.dmdata == null ? undefined : classifications.some((item) => item === "eew.forecast" || item === "eew.warning")); // P3-REC-AC14 (1): 札の終わりは新しい WS の最初の frame の wall。P3-ECF-AC01: dmdata の起動では、この接続の start の区分に EEW があるか
    emit({ kind: "controlFrame", frameType: "start", monotonicMs: t0, errorClose: null });
    lastFailure = null; establishedAt = lastFrameAt; return true; // P3-DC2-AC03 (4)・AC09 (2): onFrame がこの frame の entry の monotonic を lastFrameAt に書いた直後なので同じ時計の同じ読み
  }

  function onFrame(ws: WebSocket, raw: RawData): void {
    const t0 = performance.now();
    if (overloaded || stopping != null) return;
    const bytes = toBuffer(raw);
    const entry = clock();
    lastFrameAt = entry.monotonicMs; root.recordFrame(entry.wallTimeMs); // P3-REC-AC14 (1): ping を含む最後の frame の wall（札の始まり）
    const parsed = bytes.byteLength <= CONTROL_PEEK_BYTES ? parseFrame(bytes) : undefined;
    if (parsed != null) {
      const head = parsed.kind === "parsed" ? controlHead(parsed.value) : null;
      if (head?.type === "ping") {
        emit({ kind: "controlFrame", frameType: "ping", monotonicMs: t0, errorClose: null }); observeMailbox("ping", t0, entry.monotonicMs);
        if (typeof head.pingId === "string") ws.send(JSON.stringify({ type: "pong", pingId: head.pingId }), () => {});
        return;
      }
      if (head?.type === "start" && acceptStart(head, t0, entry.wallTimeMs)) { checkClock(head.time, entry); return; }
      if (head?.type === "pong") return;
      if (head?.type === "error") {
        if (errorFrameCode(head) !== 4409) note("WARN", "dmdataErrorFrame"); else if (capacityClosed !== ws) { capacityClosed = ws; note("WARN", "dmdataConnectionCapacityExceeded"); } // P3-DC3-AC06 (1): 4409 は容量の不足（open の後の close が lastFailure を capacity にする）
        emit({ kind: "controlFrame", frameType: "error", monotonicMs: t0, errorClose: typeof head.close === "boolean" ? head.close : null });
        ws.terminate();
        return;
      }
      if (typeof head?.type === "string" && head.type !== "data") {
        recordRejected({ inputId: "unknown-control", reason: "envelopeInvalid", operation: { kind: "undetermined", sources: {} },
          encodedByteLength: bytes.byteLength, expandedByteLength: null }, entry.wallTimeMs);
        return;
      }
    }
    // Everything else may be data: it is an input whether or not ingress or the mailbox accept it.
    root.recordInput(entry.wallTimeMs);
    lastSequence += 1;
    const inputId = `input-${lastSequence}`;
    emit({ kind: "marker", point: "T0", runId, inputId, monotonicMs: t0 });
    const ingressed = ingestXmlData({ inputId, inputSequence: lastSequence, receivedAt: entry.wallTimeMs,
      origin: config.origin ?? "live", kind: "ws", frame: bytes, parsed });
    if (ingressed.kind === "rejected") { recordRejected(ingressed.diagnostic, entry.wallTimeMs); config.terminal?.inputDropped(inputId, null, { refused: ingressed.diagnostic.reason }); return; } // P3-TDR-AC01 (1)
    const { item } = ingressed; if (item.headType === "VXSE43" && forecastGranted) { config.terminal?.inputDropped(inputId, item.headType, "discarded"); return; } // P3-ED43-AC01・P3-TDR-AC01 (2): 同じ地震の警報は VXSE45 が運ぶので VXSE43 は使わない（作者裁定 2026-11-08）。区分の読めない {wsUrl} の起動は捨てない
    // The priority reason is the validated outer shape only; meaning stays with parser and units.
    const envelope: MailboxEnvelope = { messageId: inputId, runId, t0MonotonicMs: entry.monotonicMs,
      enqueuedMonotonicMs: clock().monotonicMs, payload: { kind: "parser", item },
      priorityReason: item.headType === "VXSE43" || item.headType === "VXSE45" ? "eewCandidate"
        // P3-C5-AC09: VTSE41 は発令・解除・降格・訓練を問わず津波候補（訓練の優先は mailbox が運用区分で外す）。
        : item.headType === "VTSE41" ? "tsunamiCandidate" : "normal" };
    // P3-C3B-AC02: an input for a stopped or unresponsive owner is refused here; the other places go on receiving.
    if (root.refuseInput(inputId, item.headType, entry)) { root.checkpoint.boundaries.refused(item, wallBasis(entry)); config.terminal?.inputDropped(inputId, item.headType, { refused: "ownerStopped" }); return; } // P3-TDR-AC01 (3)
    const t1 = performance.now();
    const result = mailbox.enqueue(envelope);
    if (result.kind === "rejected") {
      if (result.reason !== "draining") { root.checkpoint.boundaries.refused(item, wallBasis(entry)); root.recoveryRefused(item.headType); overload(result.reason, ws, entry.wallTimeMs); }
      config.terminal?.inputDropped(inputId, item.headType, { refused: result.reason }); return; // P3-TDR-AC01 (4): draining も同じ行
    }
    lastAccepted = { sequence: lastSequence, inputId }; root.checkpoint.boundaries.queued(item, wallBasis(entry)); // P3-CK-AC04: basis は frame を受けた読みの根拠
    root.recordLiveId(item.headType, item.dmdataId, entry.monotonicMs); // P3-REC-AC13 (8): mailbox に受け取らせた時点の id（H41 の帳簿）
    if (config.observe != null) ingressJsonMs.set(inputId, ingressed.ingressJsonMs);
    emit({ kind: "marker", point: "T1", runId, inputId, monotonicMs: t1 });
    if (stopping == null) root.pump();
  }

  // P3-LIFE-AC13: start ごとに host の時計と dmdata start.time（ISO 8601）のずれを診断に出す。受信・判定・接続は止めず、時刻も補正しない。
  // 60 秒は D-SKEW の起点の詰めが効き始める目安、300 秒は horizon（600 秒）の半分。形の正しい time は時計の確かめにも使う（P3-CK-AC01 (1)）。
  function checkClock(time: unknown, entry: ClockReading): void {
    const parts = typeof time === "string" ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(time) : null;
    const serverMs = parts == null || !Number.isFinite(calendarMs(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4]),
      Number(parts[5]), Number(parts[6]))) ? NaN : Date.parse(parts[0]);
    if (parts == null || !Number.isFinite(serverMs)) { note("WARN", "hostClockUnverified"); return; }
    const skew = entry.wallTimeMs - serverMs;
    if (Math.abs(skew) >= 60_000) note(Math.abs(skew) >= 300_000 ? "ERROR" : "WARN", skew > 0 ? "hostClockAhead" : "hostClockBehind");
    if (startAsked != null) { if (config.dmdata != null) config.onDmdataTime?.(startAsked, entry, serverMs); verifyClock(startAsked, entry, serverMs, parts[7] != null); }
  }

  // spec §10.1 / P3-C2-AC02: list, release the own previous socket, check capacity, start. A failure leaves the WS closed.
  // Every await is followed by the stop check so a stopping host never opens a WS.
  async function startDmdataSocket(dmdata: DmdataSubscription): Promise<Readonly<{ url: string; protocol: readonly string[] }> | Attempt> {
    const refused = (kind: "failed" | "authRejected" | "noContract" | "uncertain", reason: DiagnosticReason, answers: readonly Awaited<ReturnType<typeof listSockets | typeof closeSocket | typeof startSocket>>[] = []): Attempt => {
      if (kind === "authRejected") { note("ERROR", "dmdataAuthRejected"); return "authRejected"; }
      note("WARN", kind === "uncertain" ? "dmdataSocketStartUncertain" : reason);
      const failed = answers.flatMap((answer) => answer.kind === "failed" ? [answer] : []), hinted = Math.max(-1, ...failed.map((answer) => answer.retryAfterMs ?? -1)); return { kind: "retryLater", failure: kind === "uncertain" ? "startUncertain" : kind === "noContract" ? "noContract" : reason === "dmdataConnectionCapacityExceeded" ? "capacity" : failed.some((answer) => !answer.answered) ? "network" : "dmdata", retryAfterMs: hinted < 0 || kind === "noContract" ? null : hinted }; // P3-DC2-AC03 (3): 答えの無い failed が 1 つでもあれば network。AC01: 一覧 2 本の Retry-After は大きい方。noContract は待っても直らないので使わない（P3-NC-AC01 (4)）
    };
    const denial = new AbortController(), listing = AbortSignal.any([halt.signal, denial.signal]), settled = (listed: Awaited<ReturnType<typeof listSockets>>) => { if (listed.kind === "authRejected") denial.abort(); return listed; }; // P4-RCF-AC06 (3): 片方の断りで試みの答えは決まるので、もう片方の要求を打ち切り、決着させてから終える（P3-C2-RES-07）。答えを待つ間に 15 秒が来ると、起動が終わると決まった後に起動の一覧を引く。DELETE に使う halt は中止しない。host が残る試みでは 15 秒の始まりを消さない
    const asked = clock(), [open, waiting] = await Promise.all([listSockets(dmdata.apiKey, "open", listing).then((listed) => { listedDateMs(listed, asked, clock()); return settled(listed); }), listSockets(dmdata.apiKey, "waiting", listing).then(settled)]); // P4-CM-AC01 (3): waiting の答えを待たない
    if (stopping != null) return "stopped";
    if (open.kind !== "ok" || waiting.kind !== "ok")
      return refused(open.kind === "authRejected" || waiting.kind === "authRejected" ? "authRejected" : open.kind === "noContract" || waiting.kind === "noContract" ? "noContract" : "failed", "dmdataSocketListFailed", [open, waiting]);
    const listed = [...open.sockets, ...waiting.sockets];
    let released: number | null = null;
    // Only the id this process got back is ever closed; every other socket is counted, never closed (P3-C2-OWNERSHIP).
    if (ownSocketId != null && listed.some((item) => item.id === ownSocketId)) {
      const closed = await closeSocket(dmdata.apiKey, ownSocketId, halt.signal);
      // Forgotten before the stop check, so stop() does not DELETE the same id again.
      if (closed.kind === "ok") { released = ownSocketId; ownSocketId = null; }
      if (stopping != null) return "stopped";
      if (closed.kind !== "ok") return refused(closed.kind, "dmdataSocketCloseFailed", [closed]);
    }
    ownSocketId = null;
    if (open.sockets.filter((item) => item.id !== released).length + 1 > (dmdata.connectionLimit ?? SOCKET_LIMIT)) return refused("failed", "dmdataConnectionCapacityExceeded"); // P3-DC3-AC02: waiting は数えない（dmdata は waiting を上限に数えない、P3-DC3-D-WAITING-AGE=C）。0 は読めた上限なので ?? で受ける
    startAsked = clock(); const started = await startSocket(dmdata, halt.signal);
    if (started.kind === "ok") ownSocketId = started.id;
    if (stopping != null) return "stopped";
    if (started.kind === "capacity") return refused("failed", "dmdataConnectionCapacityExceeded"); if (started.kind !== "ok") return refused(started.kind, "dmdataSocketStartFailed", [started]); // P3-DC3-AC05 (2): 409 は手元の容量の断りと同じ（answers を渡さないので Retry-After を使わない）
    return { url: started.url, protocol: started.protocol };
  }

  async function connect(): Promise<Attempt> {
    if (stopping != null) return "stopped"; let url: string; // P3-CSTOP-AC02 (1): startDmdataSocket は先頭で停止を確かめずに一覧を送るので、止めた後の最初の試行をここで止める
    let protocols: readonly string[] = []; let wsHost: string | null = null; // P3-DE-AC06 (1): この試行で選んだ host 名（close で覚える。URL を解析し直さない）
    if (config.dmdata == null) { url = config.wsUrl; startAsked = clock(); }
    else {
      const dmdata = config.dmdata, sent = narrowed ?? dmdata.classifications; let target = await startDmdataSocket(narrowed == null ? dmdata : { ...dmdata, classifications: narrowed }); if (typeof target === "object" && "kind" in target && target.failure === "noContract" && config.contracts != null) { if (stopping != null) return "stopped"; const listed = await config.contracts(dmdata.apiKey, halt.signal); if (stopping != null) return "stopped"; const next = listed == null ? [] : dmdata.classifications.filter((item) => listed.classifications.includes(item)); if (next.length > 0 && (next.length !== sent.length || next.some((item, index) => item !== sent[index]))) { narrowed = next; target = await startDmdataSocket({ ...dmdata, classifications: next }); } } // P3-NC2-AC01 (3)・AC02: 402 の後の読み直しは試行に 1 回。起動の区分から絞り（D-BASE）、2 本目の 402 は試行の結果にする。読み直しの前と後に停止を確かめる（startDmdataSocket と同じく、停止の後に REST を始めない）
      if (typeof target === "string" || !("url" in target)) return target;
      // stop() may have begun in the turn between that check and this one.
      if (stopping != null) return "stopped";
      ({ url, protocol: protocols } = target); ({ url, host: wsHost } = endpointAvoiding(url, failedHost)); failedHost = null; // P3-DE-D-FORGET=B: 覚えは比べた後に消す（書き換えたかによらず）
    }
    return new Promise<Attempt>((settle) => {
      let ws: WebSocket;
      // The URL may carry a credential: nothing here keeps it.
      try { ws = new WebSocket(url, [...protocols], { handshakeTimeout: HANDSHAKE_MS }); } catch { settle("retrySoon"); return; }
      let opened = false;
      socket = ws; forecastGranted = false; startClassifications = null; // P3-ED43-AC01 (1)・P3-TL7-AC04 (6): 前の接続の区分は持ち越さない。この接続の start frame まで捨てない
      ws.on("open", () => { opened = true; lastFrameAt = clock().monotonicMs; if (config.dmdata == null) { retries = 0; lastFailure = null; establishedAt = lastFrameAt; } settle("opened"); }); // P3-DC2-AC02 (2)・AC03 (4)・AC09 (2): { wsUrl } は start が来ない接続先もあるので open で確立
      ws.on("message", (raw) => { if (socket === ws) onFrame(ws, raw); });
      ws.on("error", () => { /* close follows */ }); ws.on("close", (code) => { if (code === 4409 && opened && stopping == null && socket === ws && capacityClosed !== ws) { capacityClosed = ws; note("WARN", "dmdataConnectionCapacityExceeded"); } }); // P3-DC3-AC06 (2): open の後の close code 4409。下の close の listener より先に走る
      ws.on("close", () => { if (stopping == null && socket === ws) failedHost = wsHost; // P3-DE-AC01 (1)・AC02 (1)・AC03 (4): 溢れ（socket を先に外す）と停止の後の close は覚えない
        if (!opened) { if (socket === ws) socket = null; settle(stopping != null ? "stopped" : "retrySoon"); return; }
        if (socket !== ws) return;
        socket = null;
        if (stopping != null) return;
        lastFailure = capacityClosed === ws ? "capacity" : "network"; capacityClosed = null; // P3-DC3-AC06 (3)。切断を写す最初の公開が理由を読むので、dispatchLost より前に決める（P4-SN-AC01 (4)）
        dispatchLost(); scheduleReconnect(null);
      });
    });
  }

  // P3-C4-E07-SOURCE（B）: 測定の時だけ、tick ごとと投入側の ping の受信ごとに mailbox の値を 1 行出す。ping の行は同じ WS で
  // その ping より前に受けた frame を含み、後の frame を含まない（frame ごとの callback が受信順に同期で走る）。
  // P3-C4-OWNER-HEAP=B': heap を持つ返信（deadlineDone は印のとき、inputDone は補助窓 ownerHeap の measureInputHeap のとき）ごとに 1 行。
  // config.measureInputHeap は inputDone に heap を載せる印で、observe が null なら無視する（OwnerStartData.inputHeap）。
  function observeHeap(place: ExecutionPlace, reply: OwnerReply): void {
    if ((reply.kind !== "deadlineDone" && reply.kind !== "inputDone") || reply.heap == null) return;
    emit({ kind: "ownerHeap", runId, place, replyKind: reply.kind, inputId: reply.kind === "inputDone" ? reply.settlement.inputId : null,
      monotonicMs: performance.now(), ...reply.heap });
  }

  function observeMailbox(trigger: "tick" | "ping", monotonicMs: number, businessMs: number): void {
    if (config.observe == null) return;
    const stats = mailbox.stats(businessMs);
    emit({ kind: "mailbox", runId, monotonicMs, trigger, pendingItems: stats.pendingItems, pendingBytes: stats.pendingBytes,
      inFlightItems: stats.inFlightItems, inFlightBytes: stats.inFlightBytes, oldestPendingAgeMs: stats.oldestPendingAgeMs,
      oldestIncompleteAgeMs: stats.oldestIncompleteAgeMs, highWaterItems: stats.highWaterItems, highWaterBytes: stats.highWaterBytes,
      limitViolations: stats.limitViolations, accepted: stats.accepted });
  }

  // P3-CK-AC01 (2)（{ dmdata } だけ）: "verified" でない間、起動の 30 秒に T0 + 15 秒以後の 1 回、以後は締切と最後の問い合わせの遅いほうから
  // 10 分に 1 回だけ尋ね、応答の Date で確かめる。接続の処理には使わず、失敗・Date の無い応答は確かめにならず診断も足さない。
  function probeClock(apiKey: string, asked: ClockReading): void {
    const due = probedAt == null && asked.monotonicMs < t0 + CLOCK_WAIT_MS ? t0 + 15_000 : Math.max(t0 + CLOCK_WAIT_MS, probedAt ?? -Infinity) + 600_000;
    if (verified || probing != null || asked.monotonicMs < due) return;
    probedAt = asked.monotonicMs;
    probing = listSockets(apiKey, "open", halt.signal).then((listed) => {
      const received = clock(), date = listedDateMs(listed, asked, received);
      // 停止を始めた後の応答は確かめに数えない（ヘルツ r7 の P2）。
      if (stopping == null && Number.isFinite(date)) verifyClock(asked, received, date, false);
    }).finally(() => { probing = null; });
  }

  /** 一覧の答えの Date。読めれば、止まり始める前に限って onDmdataTime へも渡す（P4-CM-AC01 (3)(4)）。 */ function listedDateMs(listed: Awaited<ReturnType<typeof listSockets>>, asked: ClockReading, received: ClockReading): number { const date = listed.kind === "ok" ? httpDateMs(listed.date) : NaN; if (stopping == null && Number.isFinite(date)) config.onDmdataTime?.(asked, received, date); return date; }
  // RFC 7231 の IMF-fixdate（秒まで）だけを読む。曜日と月名は名前の表で、日付は暦の上の実在で、曜日はその日付との一致で確かめる。
  function httpDateMs(text: string | null): number {
    const parts = text == null ? null : /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(text);
    if (parts == null) return NaN;
    const ms = calendarMs(Number(parts[4]), "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(parts[3]) / 3, Number(parts[2]),
      Number(parts[5]), Number(parts[6]), Number(parts[7]));
    return Number.isFinite(ms) && "SunMonTueWedThuFriSat".indexOf(parts[1]) / 3 === new Date(ms).getUTCDay() ? ms : NaN;
  }

  function tick(): void {
    if (stopping != null) return;
    const now = clock();
    if (config.dmdata != null) probeClock(config.dmdata.apiKey, now);
    observeMailbox("tick", performance.now(), now.monotonicMs);
    // P3-C2-LIVENESS: one comparison per tick cuts a half-open TCP; the close path reports the loss and reconnects.
    const current = socket;
    if (current?.readyState === WebSocket.OPEN && now.monotonicMs - lastFrameAt >= LIVENESS_MS) {
      note("WARN", "connectionLivenessExpired");
      current.terminate();
    }
    if (walkBy != null && now.monotonicMs >= walkBy) beginWalk(false);
    root.tick(now);
    // P3-C3B-AC01: the owners' own answers decide the worker state, not the tick.
    if (root.setWorker(root.monitorOwners(now))) server?.heartbeat();
    // Every tick, a write right out included: its 3 s / 10 s monitor must run while an owner holds it (P3-C3B-AC02).
    // A broken invariant takes the process down (I/O failures come back as failed/uncertain results); ignored while stopping.
    void root.driveCheckpoint().catch((error) => { if (stopping == null) throw error; });
  }
  const tickTimer = setInterval(tick, TICK_MS);

  // P3-C2-RES-07: let the attempt in flight settle, then DELETE the own socket once. At the stop request + 30 s the
  // REST still in flight is destroyed (halt) and the wait ends.
  async function releaseOwnSocket(deadlineMonotonicMs: number): Promise<void> {
    const dmdata = config.dmdata;
    if (dmdata == null) return;
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<"expired">((done) => {
      timer = setTimeout(() => { halt.abort(); done("expired"); }, deadlineMonotonicMs - clock().monotonicMs);
    });
    const released = (async () => {
      await Promise.all([attempt, probing]); // P3-CK-AC01 (2): 応答待ちの時計の確かめも決着させる
      if (ownSocketId == null) return "ok";
      // No DELETE starts at or after the limit, even before its timer has run: that socket stays (residual risk).
      if (halt.signal.aborted || clock().monotonicMs >= deadlineMonotonicMs) return "expired";
      const closed = await closeSocket(dmdata.apiKey, ownSocketId, halt.signal);
      if (closed.kind === "ok") ownSocketId = null;
      return closed.kind;
    })();
    const outcome = await Promise.race([released, expired]);
    clearTimeout(timer);
    if (outcome === "ok") return;
    note("WARN", "dmdataSocketCloseFailed");
    config.terminal?.socketCloseFailed(); // P4-TOUT-AC09: 診断に書けたかによらない
  }

  // P3-REC-AC03 (6): 一覧の歩きだけを停止の開始で打ち切る。halt は接続の後始末（DELETE）用で停止の開始では abort しないので、歩きには使わない。
  const walking = new AbortController();

  const stop = (): Promise<ShutdownSummary> => stopping ??= (async () => {
    // The stop request is the origin of the overall shutdown limit; the cleanup runs beside shutdownRuntime, not before it.
    const requested = clock();
    walking.abort();
    const requestedReal = performance.now(); stopBy = requestedReal + STOP_LIMIT_MS; // P4-DCF-D-STOP-CAP: 停止の要求の後の表示の閉じる待ちは停止の全体の上限を越えない
    clearInterval(tickTimer);
    if (reconnectTimer != null) clearTimeout(reconnectTimer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    const ws = socket;
    socket = null;
    ws?.terminate();
    const cleanup = releaseOwnSocket(requested.monotonicMs + STOP_LIMIT_MS);
    try { return await root.shutdownRuntime(lastAccepted?.sequence ?? 0, requested); }
    finally {
      await cleanup;
      // The owners' termination is waited for only up to the worker close stage's limit, fixed in real time when that
      // stage began (or the overall one if the stages did not get there); an owner left running is already counted in
      // the summary (workers, code 4).
      const until = root.workerCloseByRealMs ?? requestedReal + STOP_LIMIT_MS;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([endOwners(), new Promise<void>((done) => { timer = setTimeout(done, Math.max(0, until - performance.now())); })]);
      clearTimeout(timer);
      await closeDisplay();
    }
  })();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop); const requestStop = () => { void stop().catch(() => {}); }; if (config.stopRequest?.aborted) requestStop(); else config.stopRequest?.addEventListener("abort", requestStop, { once: true }); // P3-CSTOP-AC01 (2)(3): abort 済みの signal では listener が発火しないので先に確かめる。拒否を返すと EventTarget が uncaughtException にする（拒否は CLI が同じ Promise で受ける）。stop() は 2 回目以後同じ Promise なので外さない

  // P2-A1-PROBE: startup publishes the checking snapshot; the probe result arrives asynchronously.
  void root.probeNotificationChannels().then((channels) => {
    if (stopping == null) root.dispatch({ kind: "notificationProbeCompleted", channels, clock: clock() });
  });

  // P3-REC-AC14 (3): 購読に EEW が無いときは札を作らない（受けていない種類を「未確認」と言わない）。{ wsUrl } は購読が分からないので作る。
  if (config.dmdata == null || config.dmdata.classifications.some((item) => item === "eew.forecast" || item === "eew.warning")) root.watchEewWindow();
  // P3-REC-AC13 (8): 鮮度の帳簿は辿りの完了を待たずに作り、mailbox に受け取らせた live の id を最初から集める。周期は辿りの後に付ける。
  if (config.dmdata != null) root.watchFreshness(config.dmdata.classifications.filter((item) => item.startsWith("telegram.")));

  // P3-REC-AC15・AC02 (6): 起動時の一覧の辿り（穴 d）。最初の接続で受信中になった時に始める（P4-RCF-AC06。先に引くと、一覧から接続までに出た報が一覧にも live にも無い）。{ wsUrl } と telegram.* の無い購読では辿らず digest は null。
  // 一覧の 401/403 は辿りの側だけで止まり、接続（dmdataAuthRejected）へは渡さない（P3-REC-AC03 (3)）。
  // P3-REC-AC13 (7): 取り直しの一覧の要求は run で 1 本の lane を通す（起動の辿りと H41 が待ちを共有し、引き継ぐ）。
  const lane = new ListRequestLane();
  const now = () => clock().monotonicMs;
  // P3-REC-AC05: 取り直しの本文と範囲の終わりは受信の順の列（lastSequence）で数える。
  root.attachSequence(() => ++lastSequence, () => lastSequence);
  const walk = config.dmdata == null ? null : startupPlan(config.dmdata.classifications, root.restoredBoundaries, clock().wallTimeMs);
  if (walk != null && stopping == null) { walkBy = now() + WALK_WAIT_MS; root.holdStartup(walk.starts); }
  function beginWalk(confirmable: boolean): void {
    if (config.dmdata == null || walk == null || walkBy == null || stopping != null) return; // P3-CSTOP-AC02 (2): 止めた後は起動の辿りと取り直しを始めない
    walkBy = null;
    const { apiKey, classifications } = config.dmdata;
    // P3-REC-AC03 (9)・AC05【発注 3】: 本文の待ちは run に 1 つ。取り直しの口は apiKey と停止の signal を閉じて root へ渡し、起動の辿りがそのまま起動の取り直しになる。
    const bodyLane = new BodyRequestLane();
    const listed = walkList(lane, apiKey, walk.plan, walking.signal, now);
    root.attachRecovery({ classifications, walk: (plan) => walkList(lane, apiKey, plan, walking.signal, now),
      fetchBody: (head) => fetchBody(bodyLane, apiKey, head, walking.signal, now),
      notBefore: () => Math.max(lane.notBeforeMonotonicMs, bodyLane.notBeforeMonotonicMs) }, walk.starts, listed, confirmable);
    void listed.then((results) => {
      // 停止を始めた後に揃った結果は公開しない（P3-REC-AC03 (6)）。
      if (stopping != null) return;
      root.showRecoveryDigest(results, walk.starts, clock());
      // P3-REC-AC13 (5): 辿りの完了で H41 を起こす（購読している telegram.* だけ）。辿りが 401/403 なら run の H41 も起こさない（AC13 (7)）。
      // 停止は歩き専用の signal で打ち切り、halt に触らない。
      if (results.some((result) => result.kind === "unsatisfied" && result.reason === "authRejected")) return;
      root.startFreshness((classification, position) => pollClassification(lane, apiKey, classification, position, walking.signal, now));
    }).catch(() => { if (stopping == null) note("WARN", "recoveryFetchFailed"); }); // 辿りの失敗は診断だけにし、live の受信を止めない
  }

  const first = await startAttempt();
  // { wsUrl } rejects on any initial failure (P2-A10-AC12); { dmdata } only where retrying cannot help (P3-C2-RETRY).
  if (first === "authRejected" || (config.dmdata == null && first !== "opened")) {
    await stop().catch(() => {});
    throw new Error(first === "authRejected" ? "dmdata authentication rejected" : "WebSocket connection failed");
  } accepting = true; // P4-SET-AC01 (5): 最初の接続で起動が失敗しうる間は、画面からの保存を受けない
  if (first !== "opened") {
    dispatchLost();
    retryAfter(first);
  }
  // P3-CLI-D-O2-HOST-LINES: ここに置けるのは hoist される function の宣言だけ。:589 の前から呼ばれる表示と門の包みは、startRuntime より前で宣言した変数だけを読む。
  // P3-CLI-D-O2-DISPLAY: 閉じている間は最新の 1 枚と worker の値を持つだけにし、開いた直後に渡す（次の電文まで /snapshot と /events が空にならない）。
  function publishDisplay(snapshot: DisplaySnapshot): void { latestSnapshot = snapshot; server?.publish(snapshot); config.terminal?.digest(snapshot.recovery.digest, snapshot.recovery.progress); } // P3-TO-AC14 (1): 端末は最初の digest だけを出す。progress はその後も見る（P4-RDG-AC04）
  function setDisplayWorker(worker: DisplayWorkerView): void { latestWorker = worker; server?.setWorker(worker); }
  // P3-CLI-D-O2-GATE: 門が false なら子を作らずに delivered で終え（印の evidence は unknown）、止めた段と設定の版を INFO の 1 行に書く。門が投げたら鳴らす側に倒す。
  function gatedAdapter(gate: NotificationGate): Readonly<{ run: typeof runNotificationAttempt; abort: typeof abortNotificationAttempt }> {
    const stages = { sound: 1, category: 2, mute: 3 } as const;
    return { abort: abortNotificationAttempt, run: async (attempt, adapterClock, soundBackend) => {
      let verdict: NotificationGateVerdict;
      try { verdict = gate(attempt); } catch { verdict = { allow: true }; }
      if (verdict.allow) return runNotificationAttempt(attempt, adapterClock, soundBackend);
      root.enqueueDiagnostic(completeDiagnostic({ level: "INFO", component: "host", reason: "notificationSuppressed", unit: attempt.unit, attemptId: attempt.attemptId,
        generation: verdict.settingsVersion, count: stages[verdict.stage] }, clock(), runId));
      return { kind: "delivered", attemptId: attempt.attemptId, intentId: attempt.intentId, channel: attempt.channel, completedAt: clock() };
    } };
  }
  // P3-CLI-AC16 (5): http-sse の close() は SSE の client だけを切る。keep-alive や読みかけの普通の接続も切らないと close が終わらない。
  async function closeServer(open: Awaited<ReturnType<typeof startDisplayServer>>): Promise<void> { open.flushWire(); await open.settleWire(Math.min(stopBy, root?.workerCloseByRealMs ?? Infinity)); // P4-DCF-AC01・AC03 (2): 送信が待ちの客の drain を待ってから切る。root は起動の失敗では未設定で、その時は worker の終了段も始まっていない
    const closing = open.close();
    open.server.closeAllConnections();
    return closing;
  }
  // 開け閉めは 1 本に並べる（閉じている途中の openDisplay はその close の終わりを待つ）。
  function queueDisplay<T>(task: () => Promise<T>): Promise<T> {
    const run = displayQueue.then(task);
    displayQueue = run.catch(() => {});
    return run;
  }
  function openDisplay(port: number): ReturnType<HostCommandPort["openDisplay"]> {
    return queueDisplay<Awaited<ReturnType<HostCommandPort["openDisplay"]>>>(async () => {
      // 順番が来たときに停止を読み直す。開いている途中に停止が始まったら、開けた server を閉じてから stopping。
      if (stopping != null) return { kind: "stopping" };
      if (server != null) return { kind: "alreadyOpen", port: server.port };
      let opened: Awaited<ReturnType<typeof startDisplayServer>>;
      try { opened = await startDisplayServer(displayOptions(port)); }
      catch (error) { return { kind: error != null && typeof error === "object" && "code" in error && error.code === "EADDRINUSE" ? "portInUse" : "failed" }; }
      if (stopping != null) { await closeServer(opened); return { kind: "stopping" }; }
      server = opened;
      // listen を待つ間に来た worker の値も渡す（AC16 (4)）。
      opened.setWorker(latestWorker); if (latestWire != null) opened.publishWire(latestWire, true);
      if (latestSnapshot != null) opened.publish(latestSnapshot);
      return { kind: "opened", port: opened.port };
    });
  }
  function closeDisplay(): Promise<"closed" | "notOpen"> {
    return queueDisplay(async (): Promise<"closed" | "notOpen"> => {
      const open = server;
      if (open == null) return "notOpen";
      server = null;
      await closeServer(open);
      return "closed";
    });
  }
  // P3-CLI-D-O2-RETRY: 切れている間だけ、待ちの timer を止めて今すぐ試みる。試みの最中・overload の片付け中・停止中は始めない（接続を 1 本に保つ）。
  function reconnect(): ReturnType<HostCommandPort["reconnect"]> {
    if (stopping != null) return "stopping";
    if (socket?.readyState === WebSocket.OPEN) return "connected";
    // 閉じかけ（CLOSING）の WS の間は始めない。閉じ終われば、その close が張る timer が繋ぎ直す。
    if (attempting || socket != null) return "connecting";
    if (overloaded) return "draining";
    if (reconnectTimer != null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    startConnect();
    return "started";
  }
  function status(): HostStatus {
    const channels = root.state.notificationChannels, unavailableChannels = (["desktop", "sound"] as const).filter((name) => channels[name].kind === "unavailable"); // P4-NC-AC05
    return { connection: socket?.readyState === WebSocket.OPEN ? "connected" : attempting ? "connecting" : "disconnected", socketId: ownSocketId, failedAttempts: establishedAt == null ? retries : 0, lastFailure, lastFrameWallMs: root.lastReceivedWallMs, lostConnections, // P3-DC2-AC02 (2'): 確立している間は 0
      display: server == null ? null : { port: server.port, clients: server.clientCount() }, lastLossFrameWallMs, classifications: startClassifications, dropCounts, ownerFaults: faultsInOrder(), ...unavailableChannels.length === 0 ? {} : { unavailableChannels } };
  }
  // P3-DC2-AC01: { dmdata } は n ≤ 14 で min(5 秒×2^(n−1), 60 秒)、n ≥ 15 で 120 秒。Retry-After があれば式の代わりに 5 秒〜setTimeout の最大に収めて使う（recovery の lane と同じ上書き）。
  function reconnectDelay(n: number, retryAfterMs: number | null): number {
    if (config.dmdata == null) return RECONNECT_MS;
    if (retryAfterMs != null) return Math.min(Math.max(retryAfterMs, RECONNECT_MS), TIMEOUT_MAX_MS);
    // 4 は 5 秒の倍々が 60 秒に届く前の回数（5・10・20・40 秒）。その後に 60 秒を CAPPED_RETRIES 回使う。
    return n > 4 + CAPPED_RETRIES ? LONG_RETRY_MS : Math.min(RECONNECT_MS * 2 ** (n - 1), BACKOFF_CAP_MS);
  }
  return { displayPort: server?.port ?? null, stop, reconnect, openDisplay, closeDisplay, status, flushDiagnostics: () => root.diagnostics.flush() };
}

// P3-DE-AC01 (2): dmdata の文書の地域の入口（ws001・ws002 は東京、ws003・ws004 は大阪）。切れた host の反対の地域を指す。
const OPPOSITE_ENTRY = new Map([
  ["ws001.api.dmdata.jp", "ws-osaka.api.dmdata.jp"], ["ws002.api.dmdata.jp", "ws-osaka.api.dmdata.jp"],
  ["ws003.api.dmdata.jp", "ws-tokyo.api.dmdata.jp"], ["ws004.api.dmdata.jp", "ws-tokyo.api.dmdata.jp"],
]);

// P3-DE-AC01・AC02 (3): start の URL の host が最後に失敗した host と同じで表にあれば、host 名だけを替える（scheme・port・path・query は保つ）。
// 解析できない URL は投げずにそのまま返す。host は null になり、その試行の失敗は覚えに残らない（host 名を読めない）。
function endpointAvoiding(url: string, failed: string | null): Readonly<{ url: string; host: string | null }> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { url, host: null }; }
  const entry = parsed.hostname === failed ? OPPOSITE_ENTRY.get(parsed.hostname) : undefined;
  if (entry == null) return { url, host: parsed.hostname };
  parsed.hostname = entry;
  return { url: parsed.href, host: entry };
}

export { startP2Host };
export type { P2HostConfig };

// P3-DC3-AC06 (1): error frame の code。top-level の code が数ならそれ、error が object でその code が数ならそれ（旧築 ws-client.ts の 2 つの形）。
function errorFrameCode(frame: unknown): number | null {
  if (frame == null || typeof frame !== "object") return null;
  if ("code" in frame && typeof frame.code === "number") return frame.code;
  const inner = "error" in frame ? frame.error : null;
  return inner != null && typeof inner === "object" && "code" in inner && typeof inner.code === "number" ? inner.code : null;
}
