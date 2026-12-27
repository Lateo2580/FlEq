import { fork, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Interface } from "node:readline";
import { Writable } from "node:stream";
import { Worker } from "node:worker_threads";

import chalk from "chalk";

import type { ClockReading, DiagnosticEvent, RuntimeUnitId, RuntimeUnitView, SubjectOutcome } from "../../contracts/p2-shared-runtime.types";
import type { EewLogField, HostCommandPort, HostStatus, LegacyNotifyCategory, OwnerNotice } from "../../contracts/p3-cli-repl.types";
import type { DmdataConnectFailure } from "../../contracts/p3-dmdata-connect.types";
import type { ExecutionPlace, FailedReport, OwnerReply } from "../../contracts/p3-execution-split.types";
import type { RecoveryDigestView, RecoveryProgressUnit } from "../../contracts/p3-recovery.types";
import type { TerminalControl, TerminalReport } from "../../contracts/p3-terminal-output.types";
import { muteActive, notifyEnabled } from "../cli/notification-gate";
import type { NotificationSettings } from "../cli/notification-gate"; import { compareVersion } from "../contracts-revision/version";
import { desktopNotice, resolveRepoPath, soundNotice } from "../notification-delivery/adapter";
import { executionPlaces, runtimeUnits } from "../runtime/unit-coverage";
import { colorLevel, painter } from "./color";
import { createEewLog } from "./eew-log";
import { FAULT_ADVICE, faultTitle, jsonRecord, jstOf, jsonString, localClock, viewStoppedTitle, width } from "./format";
import type { SummaryCounts, TerminalBatch, TerminalNotice, TerminalUnit } from "./format";
import { currentItems, promptFrame } from "./prompt-current";
import type { PromptItem, PromptMirror } from "./prompt-current";
import { createTipShuffler } from "./tips";
import { checkForUpdate } from "./update-check";
import type { UpdateCheck } from "./update-check";

// P3-TO-AC02（O02、D-WRITER・D-DROP）: main は材料と行を有界の列に積み、worker の手が空いたら頭からまとめて 1 回送るだけ。
// 整形と fs.writeSync(1, …) は writer の worker が行う。無いと SSH の向こうの端末が止まったとき main の write(2) が止まり、受信と通知が止まる。
// RES-01: 上限は落とす順の 2 つの組を合わせて 1 MiB の 1 つ（P4-TOUT-AC05）。worker への 1 回の送りは 64 KiB まで（1 単位がそれより大きければその 1 単位だけ）。
// DLV-02: 停止の後は列の残りを最長 1 秒書かせる。
const QUEUE_BYTES = 1024 * 1024, SEND_BYTES = 64 * 1024, CLOSE_MS = 1_000;
// DLV-01: 回線の状態を 1 秒ごとに読む（変化を知らせる口は無い、P3-DC2-AC08 (7)）。要約の区切りと tips の待ちも同じ tick で見る。
// Q-TO-C-3: 30 分で 3 回切れたら「回線が不安定です」にまとめ、30 分続けて繋がるまで切断の通知を出さない。
const TICK_MS = 1_000, UNSTABLE_MS = 30 * 60_000, UNTOLD_MS = 30 * 60_000, DEFAULT_TIP_MINUTES = 30;
const CHILD_LOST = "端末へ表示する処理が止まったため、以後この端末には電文や返事を表示しません（受信と通知は続けます）", CLOSE_FAILED = "終了時に dmdata.jp との接続を閉じられませんでした";
// P3-TL10-AC01 (4): 降灰予報（定時）のまとまりの区切り（U-V の通知のまとめ P3-C9-BATCH と同じ数）。
const ASH_QUIET_MS = 8_000, ASH_MAX_MS = 90_000, ASH_LIMIT = 20;
// P3-TL11-AC01 (4)・D-TS-LIMIT=A: 気象警報・注意報時系列情報のまとまりの上限（全国 64 の府県予報区等）。最後の報から 8 秒は降灰と同じ。最初の報からは 180 秒（実測の 31 便の幅が 119〜144 秒で 90 秒では割れる、Q-TL15-TS-INTERVAL）。
const SERIES_LIMIT = 64, RISK_LIMIT = 32, SERIES_MAX_MS = 180_000;
// P3-TL10-AC03 (3): VPOA50 の待ち。60 秒は briefing-unit.ts の HOLD_MS と同じ値（T05 が結ぶ）。256 は端末自身の上限。
const RAIN_HOLD_MS = 60_000, RAIN_LIMIT = 256;

// P4-RF-AC05 (5): 分野ごとの通知の分類。通知の門（notification-gate.ts の UNIT_CATEGORIES・SUBJECT_CATEGORIES）の写しで、門は subject から 1 つを引くので、分野の全部を並べた物はここにだけある。
const UNIT_NOTIFY: Readonly<Record<RuntimeUnitId, readonly LegacyNotifyCategory[]>> = {
  "U-E": ["eew"], "U-T": ["tsunami"], "U-N": ["nankaiTrough"], "U-V": ["volcano"], "U-Q": ["earthquake", "lgObservation"], "U-W": ["weather"],
  "U-F": ["weatherWarningTimeseries"], "U-L": ["weather"], "U-R": ["floodForecast"], "U-B": ["briefing", "weather"],
  "U-M": ["tornado", "earlyWeather", "heatAlert", "seismicText", "climateInfo", "weatherExplanation"], "U-Y": ["typhoonAnalysis", "typhoonProbability"],
};
// 緊急の場所だけは、条件に緊急地震速報がある時だけ鳴らす（P4-RF-D-MUTE-URGENT、作者）。
const placeNotify = (place: ExecutionPlace): readonly LegacyNotifyCategory[] => place === "urgent" ? UNIT_NOTIFY["U-E"]
  : runtimeUnits.filter((unit) => executionPlaces[unit] === place).flatMap((unit) => UNIT_NOTIFY[unit]);
// P4-RF-AC05 (7): 入力の行の、停止・無応答の長い字と短い字。
const FAULT_WORDS: Readonly<Record<ExecutionPlace, Readonly<{ stopped: string; unresponsive: string }>>> = {
  urgent: { stopped: "緊急処理停止", unresponsive: "緊急無応答" }, seismic: { stopped: "地震処理停止", unresponsive: "地震無応答" },
  weatherCurrent: { stopped: "気象処理停止", unresponsive: "気象無応答" }, deferred: { stopped: "洪水等停止", unresponsive: "洪水等無応答" },
};
const FAULT_SHORT = { stopped: "停止中", unresponsive: "無応答" } as const;

// P4-RF-AC04: 1 通の失敗を鳴らす種類（噴火警報・噴火速報・火山の海上警報と予報・南海トラフ・後発地震）と、知らせ終えた報を覚える数（P4-RF-RES-01）。
const LOUD_TYPES = /^(?:VFVO5[06]|VFSV(?:5\d|6[01])|VYSE(?:5[0-2]|60))$/, TOLD_LIMIT = 64;

type InputDone = Extract<OwnerReply, { kind: "inputDone" }>;
// AC01 (4): host の config の terminal。返信を受けて列に積むだけ（AC08 (1)）。digest と分野ごとの進み具合は publishDisplay が snapshot ごとに渡す（AC14 (1)、P4-RDG-AC04）。
// mirror は参照を置き換えるだけ（P3-TP-AC06 (3)）。項目は promptLabel の中で作る。
type TerminalSink = Readonly<{ inputDone(reply: InputDone, adopted?: boolean): void; recoveryDone(reply: Extract<OwnerReply, { kind: "recoveryDone" }>): void;inputDropped(inputId: string, headType: string, reason: "discarded"): void; inputDropped(inputId: string, headType: string | null, reason: Readonly<{ refused: string }>): void; digest(view: RecoveryDigestView | null, progress?: readonly RecoveryProgressUnit[] | null): void; mirror(views: PromptMirror): void; ownerNotice(item: OwnerNotice): void; diagnosticFailed(line: string): void; socketCloseFailed(): void }>; // P3-TDR-AC02 (1): inputDropped は host が番号を振って owner に渡さなかった入力。捨てるのは種類のコードを読んだ後だけなので、種類のコードの無い「捨てた」は書けない形にする
// AC02 (5): 試験で差し替える writer。done を呼ぶまで次を送らない。failed は整形に失敗した単位の、batch の中の位置（P4-TOUT-AC03 (2)）。
type TerminalWriter = (batch: TerminalBatch, done: (failed?: readonly number[]) => void) => void;
type TerminalOutput = Readonly<{
  sink: TerminalSink;
  // readline の output（AC02 (4)）。write は readline の echo と prompt で、D-DROP で数えない。
  output: NodeJS.WritableStream;
  // 数える 1 行（REPL の返事・起動の後の行）。
  line(text: string): void;
  // 電文のブロックの後に書き直す prompt と入力中の文字を、積む時に readline から写す。
  bind(readline: Interface): void;
  // 【発注 2】host の起動の後に 1 回: 回線の読み・定期要約・tips の時計を始め、update check を 1 回だけ非同期で始める。
  attach(host: Pick<HostCommandPort, "status">): void;
  control: TerminalControl;
  close(): Promise<void>;
  // 試験の口（T06）: 列がまだ参照している単位の数。
  held(): number;
  // 試験の口（P3-TOV-AC03 (7)）: 時系列のまとまりが持つ報の estimate の合計（無ければ 0）。持つ報の数に比例するので試験だけが呼ぶ。
  seriesBytes(): number;
  // 【発注 3】列が空で、worker へ送った単位の書き込みも終わっている（O(1)）。入力の行の書き直しを詰まった端末に積まないため（P3-CLI-AC23 (3)）。
  drained(): boolean;
}>;

// AC08 (1): 積む時に 1 回だけ見積もる（JSON にしない）。文字列は UTF-8 の byte、ほかの値と入れ物は 8 byte。
// TerminalReport は件数の上限（RES-02）があり、EEW の facts は 1 報分なので、1 単位の中を辿るだけで受信 1 回の仕事は有界。VPWP50 の riskRows はこの件数の上限の外で、十の位 4・5 の名前とどの段階の時間帯の帯も数で切らず、1 報の材料は電文の大きさに比例して ingress の 8 MiB で縛られ、列の 1 単位の限りは QUEUE_BYTES の 1 MiB だけ（P3-TL19-AC04・Q-TOV-BOUND）。
// 津波の報の uncounted の欄は数えない（P4-TLT-RES-02。数えると、足した値のために警報の報が 1 MiB を越えて落ちうる。件数と字の長さは material.ts が限る）。
function estimate(value: unknown): number {
  if (typeof value === "string") return Buffer.byteLength(value);
  if (value == null || typeof value !== "object") return 8;
  let total = 8;
  for (const [key, item] of Object.entries(value)) if (key !== "uncounted") total += Buffer.byteLength(key) + estimate(item);
  return total;
}
const counted = (unit: TerminalUnit): boolean => unit.kind !== "echo";
type ShortReport = Extract<TerminalReport, { kind: "short" }>;
// P3-TL8-AC04 (1)・AC05 (2): 全国の集約通報の帯と表に出す値（段・運用区分・表の行・読まなかった予報区の数）が同じか。行と名前の数に比例するだけ。
// 注意報だけの報は行の予報区が空なので Kind の名前の並びだけを比べる（AC03 (1)）。
function sameNational(before: ShortReport, now: ShortReport): boolean {
  const left = before.national, right = now.national;
  return left != null && right != null && before.level === now.level && before.head.operation === now.head.operation && left.others === right.others
    && left.rows.length === right.rows.length && left.rows.every((row, index) => {
      const other = right.rows[index];
      return row.label === other.label && row.areas.length === other.areas.length && row.areas.every((name, at) => name === other.areas[at]);
    });
}
// P3-TL8-AC04 (3): その入力が U-W の通知の intent を作ったか（返信の U-W の pendingIntents は 128 件まで）。鳴ったのに画面に何も出ない列を作らない。
const rang = (reply: InputDone): boolean =>
  reply.output.units.find((delta) => delta.unit === "U-W")?.pendingIntents?.some((intent) => intent.source.inputId === reply.settlement.inputId) === true;
// P3-TL9-AC02 (2)・D-CANCEL-SOURCE: 地震の取消の報だけ、同じ返信の U-Q の accepted の outcome から取り消した地震の震源名と発生時刻を取る（outcomes の数に比例、AC06 (3)）。
// 無いと worker は U-Q の記録を読めず、取消の行に震源名を書けない。facts は丸ごと積まず 2 つの字だけにする。
type Cancelled = Extract<TerminalUnit, { kind: "report" }>["cancelled"];
function cancelledOf(reply: InputDone, report: TerminalReport): Cancelled {
  const eventId = report.kind === "seismic" && report.head.infoType === "取消" ? report.head.eventId?.trim() : undefined;
  if (eventId == null) return undefined;
  for (const { unit, outcome } of reply.output.outcomes) {
    if (unit !== "U-Q" || outcome.kind !== "accepted") continue;
    const facts = outcome.subjects.find((subject) => jsonString(subject.facts.eventId) === eventId)?.facts;
    if (facts == null) continue;
    const summary = jsonRecord(facts.cancelledSummary), hypocenter = jsonRecord(facts.hypocenter);
    // U-Q の cancelledSummary と同じ切り方（64 字、サロゲート対を割らない）。
    const name = jsonString(summary?.hypocenterName) ?? jsonString(hypocenter?.name), head = name?.slice(0, 64) ?? null;
    return { name: head != null && /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head,
      originTimeRaw: jsonString(summary?.originTimeRaw) ?? jsonString(facts.originTimeRaw) ?? jsonString(hypocenter?.originTimeRaw) };
  }
  return undefined;
}

// P4-TLT-AC01 (3): 津波の取消の報に添える、取り消した発表の時刻。U-T が渡さない時（手元に記録が無い取消など、P4-TSR-AC05）は添えない。字を 64 字で切ると末尾の時差が落ちて違う時刻に読めるので、読んだ時刻を UTC の決まった長さの字に直して渡す（P4-TLT-RES-02）。日を比べる取消の報の時刻も、判定が読んだ字から取る（表示用の head は 4,096 字で切れ、接頭辞の付いた同名の要素も拾う）。
function cancelledAtOf(reply: InputDone, report: TerminalReport): Readonly<{ cancelledAt: string; reportedAt: string }> | null {
  if (report.kind !== "tsunami") return null;
  for (const { unit, outcome } of reply.output.outcomes) {
    if (unit !== "U-T" || outcome.kind !== "accepted") continue;
    for (const { facts, source } of outcome.subjects) { const ms = Date.parse(jsonString(facts.cancelledAt) ?? ""), reportMs = Date.parse(source?.reportDateTimeRaw ?? ""); if (Number.isFinite(ms) && Number.isFinite(reportMs)) return { cancelledAt: new Date(ms).toISOString(), reportedAt: new Date(reportMs).toISOString() }; }
  }
  return null;
}

// 【発注 2】の口。どれも省けば出さない（試験と測定の起動）。cli.ts は起動の時に読んだ値を渡す。
type TerminalOptions = Readonly<{
  write?: TerminalWriter;
  clock?: () => ClockReading;
  // AC10 (4): cli.ts が通知の門と REPL に渡している object と同じもの（その場で読む）。
  notification?: Readonly<NotificationSettings>;
  // 切断の通知の口（既定は adapter の desktopNotice。試験で差し替える）。
  notify?: (title: string, body: string) => Promise<void>; sound?: (asset: string) => Promise<void>; // P3-OSN-AC02 (3): 急ぐ側の owner が止まった時の音の口（既定は adapter の soundNotice。試験で差し替える）
  // AC11 (2)・AC12 (2): 分。0 か無しは出さない（tips の既定は 30 分）。
  summaryInterval?: number;
  tipInterval?: number;
  random?: () => number;
  // AC17 (1)
  debug?: boolean;
  // AC15: 置き場は settingsPaths().directory の下の eew-logs（P3-TO-D-LOGDIR）。
  eewLog?: Readonly<{ directory: string; enabled: boolean; fields: Readonly<Partial<Record<EewLogField, boolean>>> }>;
  // AC13: 無しは確かめない。
  updateCheck?: Omit<UpdateCheck, "now">;
  // P3-TL7-AC04: 起動画面（spec §6.7）。classifications は求めた区分で、偽の dmdata（FLEQ_WS_URL）では null（区分の行を出さない）。
  startup?: Readonly<{ appName: string; version: string; testMode: string; classifications: readonly string[] | null; label: (name: string) => string }>;
}>;

// AC11 (3)・P3-TO-D-SUMMARY: 分野は §6.2 の 6 つ。U-M の地震の解説（VXSE56・VXSE60・VZSE40）は地震に数える。
const summaryKind = (unit: RuntimeUnitId, headType: string): "eew" | "quake" | "tsunami" | "nankai" | "volcano" | "weather" =>
  unit === "U-E" ? "eew" : unit === "U-Q" || (unit === "U-M" && /^V[XZ]SE/.test(headType)) ? "quake" : unit === "U-T" ? "tsunami"
    : unit === "U-N" ? "nankai" : unit === "U-V" ? "volcano" : "weather";
const unitOf = (report: TerminalReport): RuntimeUnitId => report.kind === "seismic" ? "U-Q" : report.kind === "tsunami" ? "U-T" : report.unit;
// 区切りは interval の分の境目（地方時の 0 時から数える、P3-TO-D-SUMMARY）。
function nextBoundary(afterMs: number, minutes: number): number {
  const at = new Date(afterMs);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate(), 0, (Math.floor((at.getHours() * 60 + at.getMinutes()) / minutes) + 1) * minutes).getTime();
}
const hms = (ms: number): string => {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(total / 3600), Math.floor(total % 3600 / 60), total % 60].map((part) => String(part).padStart(2, "0")).join(":");
};
const uptime = (ms: number): string => {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(total / 86400)).padStart(3, "0")}:${hms((total % 86400) * 1000)}`;
};

function createTerminalOutput(options: TerminalOptions = {}): TerminalOutput {
  const tty = process.stdout.isTTY === true;
  const clock = options.clock ?? (() => ({ wallTimeMs: Date.now(), monotonicMs: performance.now() }));
  const level = colorLevel(process.env.NO_COLOR, tty, chalk.level);
  // P4-TOUT-AC05: 列は落とす順の組ごとに 1 本ずつ持ち、どちらも頭からだけ落とす。送る時は積んだ番号（order）の小さい頭から取るので、出る順は届いた順のまま。1 本だと途中の物を落とすたびに列を走査する。
  // 前から次へつなぐ（配列だと、頭を外した後に詰める 1 回が残りの全部を移す、P4-TOUT-AC05 (5)）。
  type Queued = { unit: TerminalUnit; bytes: number; order: number; next: Queued | null };
  type Queue = { head: Queued | null; tail: Queued | null; bytes: number };
  const others: Queue = { head: null, tail: null, bytes: 0 }, kept: Queue = { head: null, tail: null, bytes: 0 };
  let order = 0, dropped = 0, inFlight = false, failed = false;
  const first = (): Queue | null => {
    const left = others.head, right = kept.head;
    return left == null ? right == null ? null : kept : right == null || left.order < right.order ? others : kept;
  };
  const empty = (queue: Queue) => { queue.head = queue.tail = null; queue.bytes = 0; };
  let readline: Interface | null = null, idle: (() => void) | null = null, closing: Promise<void> | null = null;
  let pending: ((failed?: readonly number[]) => void) | null = null;
  let worker: Worker | null = null, child: ChildProcess | null = null;
  let post: (batch: TerminalBatch) => void = () => {};
  let lastOutputMs = clock().monotonicMs;
  // P3-TL8-AC04 (4)(7)・D-MEMORY: 最後に積んだ全国の集約通報の参照（保存しない）。push の前に置き、push がその単位を落としたら消す。
  let national: ShortReport | null = null;
  // P3-TL10-AC01 (1)(9): 降灰予報（定時）のまとまり（保存しない。回線・取り直し・clear では消さない）。鍵は ReportDateTime の生の字と運用区分、時刻は monotonic。
  const ashSubjects = new WeakMap<ShortReport, string>(); // 待ちの報の、分野の記録の subject（火山コードごと。P4-RF-AC03 の取消で引く）
  let ash: { reports: ShortReport[]; reportDateTimeRaw: string | null; status: string | null; firstMs: number; lastMs: number } | null = null;
  // P3-TL10-AC03 (3)(6): held の VPOA50 の待ちの表（subject → 報と期限〔monotonic〕）。置いた順が期限の順で、置き換えは位置と期限を保つ（Map.set）。
  const rain = new Map<string, { report: ShortReport; dueMs: number }>();
  // P3-TL11-AC01 (1)(9): 気象警報・注意報時系列情報のまとまり（保存しない。降灰のまとまりと別で、同時にありうる）。reports は U-F の自分の記録の subject → 報で、
  // 挿入順が束の並び。鍵は ReportDateTime の生の字と運用区分、時刻は monotonic。
  let series: { reports: Map<string, ShortReport>; reportDateTimeRaw: string | null; status: string | null; firstMs: number; lastMs: number } | null = null;
  const fail = () => {
    if (failed) return;
    // AC02 (2): worker が落ちても process は落とさず、受信も止めない。以後は積まずに数えるだけ。
    failed = true;
    inFlight = false;
    pending = null;
    for (const queue of [others, kept]) {
      for (let item = queue.head; item != null; item = item.next) if (counted(item.unit)) dropped += 1;
      empty(queue);
    }
    idle?.();
  };
  // 書き手の返事は "done" か、整形に失敗した単位の位置の並び。
  const reply = (answer: unknown) => { const done = pending; pending = null; done?.(Array.isArray(answer) ? answer : []); };
  // 標準エラーへの知らせを main が書くと、字の選択の WriteConsoleW で受信が止まり、切れた pipe の error で main が落ちるので、1 回限りの別の子に書かせる。
  // 返す Promise は子の終わりで、起動できない時も終わる。書けなければ諦める（知らせなしになる、P3-TW-D-FAIL）。
  const tellApart = (text: string): Promise<void> => new Promise((resolve) => {
    const done = () => { resolve(); };
    try {
      spawn(process.execPath, ["-e", "process.stderr.write(process.argv[1])", `${text}\n`], { stdio: ["ignore", "ignore", "inherit"] })
        .on("error", done).on("exit", done).unref();
    } catch { done(); }
  });
  let closeTold: Promise<void> = Promise.resolve();
  // P3-TW-AC04・P4-TOUT-AC04: 起動の失敗・途中の消滅・IPC の切断をここに集める。
  const lostChild = () => {
    if (failed) return;
    fail();
    child?.kill();
    if (closing == null) void tellApart(CHILD_LOST);
  };
  if (options.write == null && process.platform === "win32") {
    // P3-TW-D-WRITER・D-NONTTY: Windows は fd 1 が何でも子が書く（worker の fs.writeSync だと pipe で終われず、TTY は日本語が化ける）。
    try {
      const started = fork(resolveRepoPath("reconstruction/dist/src/terminal/writer-child.js"), [String(level)],
        { stdio: ["ignore", "inherit", "ignore", "ipc"], serialization: "advanced" });
      child = started;
      started.unref();
      started.channel?.unref();
      started.on("message", reply);
      started.on("error", lostChild);
      started.on("exit", lostChild);
      started.on("disconnect", lostChild);
      post = (batch) => { started.send(batch, (error) => { if (error != null) lostChild(); }); };
    } catch { lostChild(); }
  } else if (options.write == null) {
    try {
      const started = new Worker(resolveRepoPath("reconstruction/dist/src/terminal/writer-worker.js"),
        { workerData: { level } });
      worker = started;
      started.unref();
      started.on("message", reply);
      started.on("error", lostChild);
      started.on("exit", lostChild);
      post = (batch) => { started.postMessage(batch); };
    } catch { lostChild(); }
  }
  const write: TerminalWriter = options.write ?? ((batch, done) => { pending = done; post(batch); });
  const take = (queue: Queue): Queued => {
    const item = queue.head!;
    queue.head = item.next;
    if (queue.head == null) queue.tail = null;
    queue.bytes -= item.bytes;
    return item;
  };
  // 数える単位なら件数に足す。P3-TL8-AC04 (6)・P4-TOUT-AC05 (4): 覚えた全国の集約通報の単位なら覚えを消す（参照の比べ 1 回）。無いと画面に無い報と比べて次の同じ報を出さない。
  const drop = (unit: TerminalUnit): void => {
    if (counted(unit)) dropped += 1;
    forget(unit);
  };
  const forget = (unit: TerminalUnit): void => { if (unit.kind === "report" && unit.report === national) national = null; };
  const kick = (): void => {
    if (inFlight) return;
    if (failed || (first() == null && dropped === 0)) { idle?.(); return; }
    const units: TerminalUnit[] = [];
    // P3-TOV-AC01 (1)(5): 列が空でも省いた件数は次の出力を待たずに出す。入力の行は echo で書き直し、1 MiB を越えるなら載せない（push を通らない単位も列の限りに合わせる）。
    const echo: TerminalUnit = { kind: "echo", text: promptOf() ?? "" };
    if (first() == null && estimate(echo) <= QUEUE_BYTES) units.push(echo);
    let size = 0;
    for (let queue = first(); queue != null && (units.length === 0 || size + queue.head!.bytes <= SEND_BYTES); queue = first()) {
      const item = take(queue);
      units.push(item.unit);
      size += item.bytes;
    }
    // AC04 (1): 桁数は送る時に読む（無ければ 80）。途中で端末の大きさが変われば次の送りから合う。
    const batch: TerminalBatch = { columns: process.stdout.columns || 80, dropped, units };
    dropped = 0;
    inFlight = true;
    // P4-TOUT-AC03 (2): 整形に失敗した全国の集約通報が今の覚えなら消す。送っている間に積んだ新しい報の覚えは残す。
    write(batch, (lost = []) => { inFlight = false; for (const index of lost) forget(units[index]); kick(); });
  };
  // P4-TOUT-AC05 (1)(2): 越えたら「ほか」（others）の古い単位から丸ごと落とし、足りなければ緊急地震速報・地震・津波（kept）の古い単位を落とす。
  // 上限より大きい 1 単位と、kept だけで入る所の無い「ほか」の 1 単位は、積まずに落とす。echo と prompt は数えない。from は処理できなかった電文のカードを出した分野。
  const push = (unit: TerminalUnit, from: RuntimeUnitId | null = null): void => {
    // P3-CLI-AC27 (2)・P3-TDT-AC01: tips の待ちの起点は数える単位だけが動かす（入力の echo・入力の行の書き直し・--debug の行は「何かを出した」に数えない。観察用の行が画面の出方を変えないため）。
    if (counted(unit) && !(unit.kind === "notice" && unit.notice.kind === "debug")) lastOutputMs = clock().monotonicMs;
    const size = failed ? 0 : estimate(unit);
    const queue = unit.kind === "eew" || unit.kind === "quake" || (unit.kind === "report" && unit.report.kind !== "short") || from === "U-E" || from === "U-Q" || from === "U-T" ? kept : others;
    // P3-TOV-AC01 (2): 省いた件数を出す書き出しを作る（返事待ちなら kick は何もせず、次の書き出しの頭に載る）。
    if (failed || (queue === kept ? 0 : kept.bytes) + size > QUEUE_BYTES) { drop(unit); kick(); return; }
    while (others.bytes + kept.bytes + size > QUEUE_BYTES) drop(take(others.bytes > 0 ? others : kept).unit);
    const item: Queued = { unit, bytes: size, order: order += 1, next: null };
    if (queue.tail == null) queue.head = item; else queue.tail.next = item;
    queue.tail = item;
    queue.bytes += size;
    kick();
  };
  const promptOf = (): string | null => tty && readline != null ? readline.getPrompt() + readline.line : null;
  const output = new Writable({ decodeStrings: false, write(chunk: string | Buffer, _encoding, callback) {
    push({ kind: "echo", text: String(chunk) });
    callback();
  } });
  // readline は isTTY で行編集の形を、columns で折り返しを決める（process.stdout の値を返す）。
  Object.defineProperties(output, { isTTY: { value: tty }, columns: { get: () => process.stdout.columns }, rows: { get: () => process.stdout.rows } });
  const resize = () => { output.emit("resize"); };
  process.stdout.on("resize", resize);
  const notice = (item: TerminalNotice) => { push({ kind: "notice", notice: item, prompt: promptOf() }); };

  // ---- 定期要約（AC11、P3-TO-D-SUMMARY）: 分野ごとの件数の 6 つの数だけを持つ（受信 1 回で O(1)） ----
  const created = clock();
  let counts = { eew: 0, quake: 0, tsunami: 0, nankai: 0, volcano: 0, weather: 0 };
  let summaryMinutes = options.summaryInterval ?? 0, nextSummaryMinutes = summaryMinutes, periodStart = created.wallTimeMs;
  let boundary: number | null = summaryMinutes > 0 ? nextBoundary(periodStart, summaryMinutes) : null;
  const summarize = (toMs: number) => {
    const done: SummaryCounts = { ...counts };
    notice({ kind: "summary", fromWallMs: periodStart, toWallMs: toMs, counts: done });
    counts = { eew: 0, quake: 0, tsunami: 0, nankai: 0, volcano: 0, weather: 0 };
    periodStart = toMs;
  };
  // 区切りを過ぎていたら前の時間の要約を出して区切りを進める（tick と数える前の両方で見る）。
  // 無いと tick の間（最長 1 秒）に区切りを過ぎた受信が前の時間に数えられる。
  const roll = (nowMs: number) => {
    if (boundary == null || nowMs < boundary) return;
    const ended = boundary;
    summarize(ended);
    summaryMinutes = nextSummaryMinutes;
    boundary = summaryMinutes > 0 ? nextBoundary(Math.max(ended, nowMs), summaryMinutes) : null;
  };
  // nowMs は受信 1 回で 1 回だけ読んだ時刻（読み直すと区切りの直前の受信が、報の後に区切りを越えて次の時間に数えられる）。
  const count = (unit: RuntimeUnitId, headType: string, nowMs: number) => {
    roll(nowMs);
    counts[summaryKind(unit, headType)] += 1;
  };

  // ---- まとめて出す・待って出す（P3-TL10-AC01・AC03） ----
  // 積んだ時に入力の行の経過の時刻を動かす（AC01 (8)・AC03 (3)）。
  const release = (unit: TerminalUnit): void => {
    push(unit);
    lastReportWallMs = clock().wallTimeMs;
  };
  const flushAsh = (): void => {
    if (ash == null) return;
    const { reports } = ash;
    ash = null;
    release(reports.length === 1 ? { kind: "report", report: reports[0], prompt: promptOf() } : { kind: "ashfall", reports, prompt: promptOf() });
  };
  // P3-TL11-AC01 (5): 1 件はその報の今の形、2 件以上は束の単位。種類の合わせと官署の数えは束を出す時に 1 回だけ（報 64 × 組 32 と官署 64 まで、AC05 (1)）。
  const flushSeries = (): void => {
    if (series == null) return;
    const reports = [...series.reports.values()];
    series = null;
    // P3-TOV-AC03 (2)(6)・Q-TOV-MARK: riskRows が null の報はまとまりで材料を除いた 1 MiB 越えの報なので、1 件では積まずに数える（経過は release と同じく動かす）。
    if (reports.length === 1 && reports[0].riskRows == null) { dropped += 1; kick(); lastReportWallMs = clock().wallTimeMs; return; }
    if (reports.length === 1) { release({ kind: "report", report: reports[0], prompt: promptOf() }); return; }
    const risks = new Map<string, NonNullable<ShortReport["risks"]>[number]>(), offices = new Set<string>();
    let unread = false;
    for (const report of reports) {
      if (report.unread === true) unread = true;
      for (const risk of report.risks ?? []) {
        const before = risks.get(risk.type);
        if (before == null ? risks.size < RISK_LIMIT : Number(risk.code) > Number(before.code)) risks.set(risk.type, risk);
      }
      const office = report.head.publishingOffice;
      if (office != null && office !== "") offices.add(office);
    }
    // P3-TOV-AC02 (1): 束は report の head だけを使うので、reports[0] の大きな材料で束の単位が 1 MiB を越えて同じ便の報を巻き込まないよう riskRows を除く。
    release({ kind: "timeseries", report: { ...reports[0], riskRows: null }, count: reports.length, offices: offices.size, risks: [...risks.values()], ...unread ? { unread } : {}, prompt: promptOf() });
  };
  // tick と inputDone の初めに見る（U-V が入力の前に期限を当てる順と同じ、AC01 (4)・AC03 (4)）。表は先頭から期限の過ぎた分だけ。時系列のまとまりは降灰の後（P3-TL11-AC01 (4)）。
  const expire = (nowMono: number): void => {
    if (ash != null && (nowMono - ash.lastMs >= ASH_QUIET_MS || nowMono - ash.firstMs >= ASH_MAX_MS)) flushAsh();
    if (series != null && (nowMono - series.lastMs >= ASH_QUIET_MS || nowMono - series.firstMs >= SERIES_MAX_MS)) flushSeries();
    for (const [subject, item] of rain) {
      if (nowMono < item.dueMs) break;
      rain.delete(subject);
      release({ kind: "report", report: item.report, prompt: promptOf() });
    }
  };
  const flushAll = (): void => {
    flushAsh();
    flushSeries();
    for (const item of rain.values()) release({ kind: "report", report: item.report, prompt: promptOf() });
    rain.clear();
  };

  // ---- tips（AC12） ----
  let tipMs = (options.tipInterval ?? DEFAULT_TIP_MINUTES) * 60_000;
  const tips = createTipShuffler(options.random);

  // ---- 回線（AC10） ----
  const settings = options.notification;
  const notify = options.notify ?? desktopNotice, play = options.sound ?? soundNotice;
  let host: Pick<HostCommandPort, "status"> | null = null, status: HostStatus | null = null, timer: NodeJS.Timeout | null = null, closed = false;
  // P3-TL7-D-SESSION-ONCE: 区分の行は最初の確立で 1 回だけ。繋ぎ直しは §6.1 の回線の行が受け持つ。繋ぎ直しで区分が外れた確立では、host の dropCounts が増えて今の start に無い区分の未契約の行だけを、回線が戻りました帯の前に出す。帯は start の受理を読んだ読み取りで出す（P3-NC2-D-NOTICE=B・D-NOTICE-ORDER）。
  let sessionShown = false, seenDrops: Readonly<Record<string, number>> | null = null; // P3-NC2-AC09 (2): 前の読みの dropCounts。null は最初の確立の前
  const titled = tty && options.startup != null;
  let seenLost = 0, down = false, lostFrom: number | null = null, shownFailure: DmdataConnectFailure | null = null, seenFailure: DmdataConnectFailure | null = null, received = false;
  // P4-CN-AC02: 通知の命令を出さなかった切断。ending は AC03（終了の指示の後）。
  let untold: Readonly<{ sinceMs: number; fromWallMs: number }> | null = null, ending = false, refusalDue = false; // refusalDue は AC01 の、まだ出していない断り
  let unstable = false, upSince: number | null = null, lastReportWallMs: number | null = null, attachedWallMs = created.wallTimeMs;
  // RET-02: 覚える切断の時刻は直近 3 つ（monotonic）。
  const losses: number[] = [];
  // P4-RF-AC05 (5)(6): FlEq の失敗の通知と音。ミュートの間は、条件に categories のどれかがある時だけ。host の worker の listener と返信の処理の中で同期に呼ばれるので投げない。
  const ring = (title: string, body: string, categories: readonly LegacyNotifyCategory[], audible = true): void => {
    if (settings != null && muteActive(settings, clock().monotonicMs) && settings.mute?.rules.some((rule) => categories.includes(rule.category)) !== true) return;
    try { notify(title, body).catch(() => {}); } catch { /* 投げない */ }
    if (!audible || settings?.sound === false) return;
    try { play("reconstruction/assets/sounds/weather-warning.wav").catch(() => {}); } catch { /* 投げない */ }
  };
  const told = new Set<string>();
  // P4-RF-AC04: 1 通の失敗。出すかは設定で 1 回だけ判じ、出さなかった報も知らせ終えたと数える（ミュートが解けても出し直さない）。
  const tellFailed = (reports: readonly FailedReport[] = []): void => {
    const fresh = reports.filter((item) => LOUD_TYPES.test(item.headType) && !told.has(item.report));
    if (fresh.length === 0) return;
    for (const { report } of fresh) told.add(report);
    for (const report of told) { if (told.size <= TOLD_LIMIT) break; told.delete(report); }
    const normal = fresh.filter((item) => item.operation === "normal");
    const last = (normal.length > 0 ? normal : fresh).reduce((left, right) => right.receivedAt >= left.receivedAt ? right : left), categories = UNIT_NOTIFY[last.unit];
    if (settings != null && !categories.some((category) => notifyEnabled(settings, category))) return;
    const name = last.headType === "VYSE60" ? "北海道・三陸沖後発地震注意情報" : last.unit === "U-N" ? "南海トラフの情報" : "火山の情報";
    const prefix = last.operation === "normal" ? "" : last.operation === "training" ? "【訓練】" : "【試験】";
    let received = "";
    try { received = `受信 ${jstOf(last.receivedAt).slice(11, 16)}。`; } catch { /* 取り直しの一覧の受信時刻は Date の上限まで通る。日時に直せなければ省いて知らせる */ }
    // 時刻は、並んで出る緊急地震速報・津波の「（処理できなかった情報）を受信」（unreadableBody）と同じ日本時間。
    ring(`${prefix}${name}（処理できなかった情報）を受信`, `${received}FlEq の失敗で処理できませんでした`, categories, last.operation === "normal");
  };
  // P4-RF-AC03: 端末の材料を作れなかった返信なら、その報の所に 1 行を出す。取消の材料だったかは分からないので、全国の集約通報の覚えも消す
  //（残すと、取消の後に同じ中身で出し直された報が端末に出ない）。
  const lostTextOf = (diagnostics: readonly DiagnosticEvent[]) => diagnostics.find((event) => event.reason === "terminalTextFailed");
  const tellLostText = (event: DiagnosticEvent): void => {
    national = null;
    push({ kind: "notice", notice: { kind: "lostText" }, prompt: promptOf() }, event.unit ?? null);
  };
  // P3-TO-D-CONN-NOTIFY（作者裁定 A）: 分野 connection が off か mute の間（rules によらない）は出さない。
  // 分野 connection の key（C18 の NotifyCategory）が無ければ on。
  const notifyAllowed = (now: ClockReading): boolean => {
    if (settings == null) return true;
    return settings.notify.connection !== false && !muteActive(settings, now.monotonicMs);
  };
  const lost = (fromWallMs: number | null, now: ClockReading) => {
    upSince = null;
    // 長さは「戻りました」の帯の出ていない最初の切断から数える。数え直すと、1 秒の読みの間に繋がって切れる事が続く間は 30 分に届かない。
    untold = { sinceMs: untold?.sinceMs ?? now.monotonicMs, fromWallMs: fromWallMs ?? now.wallTimeMs };
    losses.push(now.monotonicMs);
    if (losses.length > 3) losses.shift();
    if (unstable) return;
    const third = losses.length === 3 && now.monotonicMs - losses[0] <= UNSTABLE_MS;
    if (third) unstable = true;
    if (!notifyAllowed(now)) return;
    untold = null;
    notify("FlEq", third ? "回線が不安定です（30 分で 3 回切れました）" : `回線が切れました（${localClock(fromWallMs ?? now.wallTimeMs)} から受信できていません）`).catch(() => {});
  };
  const read = (now: ClockReading) => {
    if (host == null) return;
    const next = host.status();
    status = next;
    const { startup } = options, granted = next.classifications;
    if (!sessionShown && startup?.classifications != null && next.connection === "connected" && next.socketId != null && granted != null) {
      sessionShown = true;
      notice({ kind: "session", socketId: next.socketId, classifications: granted.map(startup.label), missing: startup.classifications.filter((name) => !granted.includes(name)).map(startup.label), testMode: startup.testMode });
    }
    // AC10 (5): 一度も受信していない間だけ、理由が変わったときに 1 回出す。
    if (next.lastFrameWallMs != null) received = true;
    // P3-NC-AC04 (2): noContract だけは受信の後も、直前の読みが noContract でなく今の読みが noContract のときに 1 回出す。
    // shownFailure と比べないのは、402→network→402 や、繋がって null に戻った後の 2 回目の解約でも出すため。
    const failureShown = !received ? next.lastFailure !== shownFailure : next.lastFailure === "noContract" && seenFailure !== "noContract";
    // P4-CN-AC01: host は断られると繋ぎ直しをやめる。切断の数も見るのは、読みの間に戻って切れてまた断られると、理由の読みが変わらないため。
    if (next.lastFailure !== "authRejected" || next.connection === "connected") refusalDue = false;
    else if (!received ? shownFailure !== "authRejected" : seenFailure !== "authRejected" || next.lostConnections > seenLost) refusalDue = true;
    seenFailure = next.lastFailure;
    if (next.lastFailure != null && next.lastFailure !== "authRejected" && failureShown) {
      shownFailure = next.lastFailure;
      notice({ kind: "failure", reason: next.lastFailure });
    }
    // AC10 (2): 増えた数だけ行を出す。時刻は切断の時点で固めた最後の受信（読む前に新しい接続の frame で上書きされうる lastFrameWallMs は使わない）。
    for (; seenLost < next.lostConnections; seenLost += 1) {
      down = true;
      lostFrom = next.lastLossFrameWallMs;
      notice({ kind: "lost", fromWallMs: next.lastLossFrameWallMs, noticedWallMs: now.wallTimeMs });
      lost(next.lastLossFrameWallMs, now);
    }
    // P4-CN-AC01 (2): 切断の行の後に出す。前だと、同じ読みで断りも読んだ時に「自動で繋ぎ直しています。」が最後に残る。
    // disconnected だけなのは、retry の試みの最中は前の断りの理由が残り、受信を止めていないため。
    if (refusalDue && next.connection === "disconnected" && !ending) {
      refusalDue = false;
      shownFailure = "authRejected";
      notice({ kind: "failure", reason: "authRejected" });
    }
    if (next.connection === "connected") {
      if (startup?.classifications != null && next.socketId != null && granted != null) { const drops = next.dropCounts ?? {}, seen = seenDrops; if (seen != null) { const added = startup.classifications.filter((name) => (drops[name] ?? 0) > (seen[name] ?? 0) && !granted.includes(name)); if (added.length > 0) notice({ kind: "missing", missing: added.map(startup.label) }); } seenDrops = drops; } if (down && (startup?.classifications == null || granted != null)) { down = false; untold = null; notice({ kind: "restored", fromWallMs: lostFrom, toWallMs: now.wallTimeMs }); } // P3-NC2-AC09 (2)(4): 黄の行を帯の前に。dmdata の起動では帯と down の解除を start の受理を読むまで待たせる
      upSince ??= now.monotonicMs;
      if (unstable && now.monotonicMs - upSince >= UNSTABLE_MS) unstable = false;
    } else upSince = null;
    // 繋がっている読みでは待つ（start を読めない接続でも、電文は受けている事がある）。
    if (untold != null && !ending && next.connection !== "connected" && now.monotonicMs - untold.sinceMs >= UNTOLD_MS && notifyAllowed(now)) {
      notify("FlEq", `回線が切れたままです（${localClock(untold.fromWallMs)} から受信できていません）`).catch(() => {});
      untold = null;
    }
  };
  const tick = () => {
    const now = clock();
    read(now);
    roll(now.wallTimeMs);
    expire(now.monotonicMs);
    // AC12 (2): 最後に何かを出してから間隔の分だけ何も出していないときに 1 つ。
    if (tipMs > 0 && now.monotonicMs - lastOutputMs >= tipMs) notice({ kind: "tip", text: tips.next() });
  };

  // ---- 入力の行の現況（P3-TERMINAL-PROMPT-001）: 最新の mirror の参照と、それから作った項目。受信の数によらず promptLabel の回数でだけ作り直す ----
  let shownFault: ReturnType<TerminalControl["promptFault"]> = null; // promptLabel が最後に返した字の停止・無応答（P4-RF-AC05 (7)）
  let mirror: PromptMirror | null = null, itemsMirror: PromptMirror | null = null, items: readonly PromptItem[] = [];
  // Q-TO6-COLOR: 色の水準は writer と同じ。TTY でなければ字を変えない。
  const paint = painter(tty ? level : 0);
  const itemMemo = new WeakMap<RuntimeUnitView, readonly PromptItem[]>();

  const eewLog = options.eewLog == null ? null : createEewLog({ ...options.eewLog, clock });
  const control: TerminalControl = {
    // 次の区切りから効く。止まっている間に入れたら今から数え始める。
    // 0 はその場で止め、数と区切りを捨てる（区切りに 1 行を出さない。P3-CLI-D-O3-SUMMARY-OFF=A）。
    setSummaryInterval(minutes) {
      nextSummaryMinutes = minutes;
      if (minutes === 0) {
        summaryMinutes = 0;
        boundary = null;
        counts = { eew: 0, quake: 0, tsunami: 0, nankai: 0, volcano: 0, weather: 0 };
        periodStart = clock().wallTimeMs;
        return;
      }
      if (boundary == null && minutes > 0) {
        const now = clock().wallTimeMs;
        counts = { eew: 0, quake: 0, tsunami: 0, nankai: 0, volcano: 0, weather: 0 };
        summaryMinutes = minutes;
        periodStart = now;
        boundary = nextBoundary(now, minutes);
      }
    },
    // P3-CLI-AC27 (1): 区切りを過ぎていれば、その区切りの 1 行を今の要約にして区切りを進める（期限の過ぎた区切りを残すと次の tick が空の 1 行を出す）。
    summaryNow() {
      const now = clock().wallTimeMs;
      if (boundary != null && now >= boundary) roll(now); else summarize(now);
    },
    setTipInterval(minutes) { tipMs = minutes * 60_000; },
    setEewLog(enabled, fields) { eewLog?.set(enabled, fields); },
    // 画面を消す制御の列も同じ書き出しの列に積む（直に書くと列の順を追い越す）。画面から消えた全国の集約通報の覚えも消す（P3-TL8-AC04 (6)）。
    clear() { national = null; push({ kind: "echo", text: "\x1b[2J\x1b[H" }); },
    // P3-TO-D-PROMPT: 文字を作るだけ（readline の prompt に当てるのは C18 の発注 3）。色は現況の項目と番号と切断の字と回線の印（Q-TO8-PULSE）で、太字は項目の区分の字だけ（Q-TO6-COLOR）。
    // readline は prompt の幅を制御の字を除いて数えるので、色の符号でカーソルはずれない。
    // P3-TL-AC10: ミュート中は後ろに足す（期限は repl.ts の muteStartLine と同じ換算）。切断中は 56 桁に入るよう繋ぎ直しの回数と期限と条件を外す。
    promptLabel(mode) {
      shownFault = null;
      if (status == null) return "FlEq> ";
      const now = clock(), mute = settings?.mute;
      const muted = settings != null && mute != null && muteActive(settings, now.monotonicMs);
      if (mirror != null && mirror !== itemsMirror) { itemsMirror = mirror; items = currentItems(mirror, itemMemo); }
      const columns = process.stdout.columns || 80;
      const from = lostFrom == null ? "--:--:--" : localClock(lostFrom), state = muted ? "ミュート中" : `繋ぎ直し ${status.failedAttempts} 回目`;
      // P4-CN-AC06: 断られた後は繋ぎ直しをしない。retry の試みの最中（connecting）は今の字のまま。
      const halted = !muted && status.connection === "disconnected" && status.lastFailure === "authRejected", cut = halted ? "受信を止めています" : `切断中・${state}`;
      // P4-RF-AC05 (7): 停止を先に、場所の順で 1 つ目だけ（ownerFaults は場所の順）。
      const fault = status.ownerFaults?.find((item) => item.kind === "stopped") ?? status.ownerFaults?.[0];
      if (fault != null) {
        shownFault = { place: fault.place, kind: fault.kind };
        // P4-OSS-AC02・AC03: 停止は起動し直すまで直らないので、どの枠の頭にも出し、時刻だけの枠（spare）は足さない。無応答も同じ形。
        const word = FAULT_WORDS[fault.place][fault.kind], brief = FAULT_SHORT[fault.kind];
        const stop = `${localClock(fault.fromWallMs)} から ${word}`, tail = muted ? "・ミュート中" : "", long = `${stop}・${from} から ${cut}`;
        const heads = !down ? { full: `${stop}${tail}`, narrow: muted ? `${brief}・ミュート中` : word, bare: brief }
          : { full: width(`FlEq [${long}]> `) < columns ? long : `${stop}・切断中${tail}`, narrow: muted ? "停止・切断・ミュート中" : `${word}・切断中`, bare: "停止・切断" };
        return promptFrame(items, { ...heads, spare: null, role: "connLost", mark: null }, columns, now.wallTimeMs, paint);
      }
      if (down) {
        return promptFrame(items, { full: `${from} から ${cut}`, narrow: "切断中", spare: halted ? `${from} から ${cut}` : `切断中 ${from} から・${state}`, bare: null, role: "connLost", mark: null }, columns, now.wallTimeMs, paint);
      }
      const until = muted && mute.endsAtMonotonicMs != null ? ` ${localClock(now.wallTimeMs + (mute.endsAtMonotonicMs - now.monotonicMs)).slice(0, 5)} まで` : "";
      const mark = muted ? ` ミュート中${mute.rules.length > 0 ? "（条件つき）" : ""}${until}` : "";
      // live は印が ● の形（繋がっているか、時計の形で受信がある）。時刻を --:--:-- にするかはこれで決め、字形では決めない（P3-TL7-AC03 (2)）。
      const live = status.connection === "connected" || (mode !== "uptime" && received);
      const time = mode === "uptime" ? uptime(process.uptime() * 1000) : !live ? "--:--:--"
        : mode === "clock" ? localClock(now.wallTimeMs) : hms(now.wallTimeMs - (lastReportWallMs ?? attachedWallMs));
      // Q-TO8-PULSE: 旧築の 1 秒の tick の入れ替えを、時計の秒の偶奇で決める（タイマーと状態を持たない。入力の行の書き直しは repl.ts の 1 秒ごと）。
      const on = live && Math.floor(now.wallTimeMs / 1000) % 2 === 0, dot = on ? "●" : "○";
      return promptFrame(items, { full: `${dot} ${time}${mark}`, narrow: `${dot} ${time}`, spare: muted ? `${dot} ${time}${mark}` : null, bare: dot, role: null, mark: on ? "pulse" : "dim" }, columns, now.wallTimeMs, paint);
    },
    promptFault: () => shownFault,
  };

  // P3-TL7-AC04 (1)(2): 帯は host を起こす前に出す（旧築も契約の確かめの前）。端末の題名は旧築 src/ui/terminal-title.ts の OSC 2 で、close で戻す。
  if (options.startup != null) {
    if (titled) push({ kind: "echo", text: `\x1b]2;${options.startup.appName} v${options.startup.version}\x07` });
    notice({ kind: "banner", appName: options.startup.appName, version: options.startup.version });
  }
  let digestShown = false;
  // P4-RDG-AC04: 起動のまとめに失敗と出した分野。取れた行を出したら外す。
  const retrying = new Set<RuntimeUnitId>();
  // P4-RDG-AC02 (1): 行を出した取り直しの地震の報。無いと、発表から 24 時間を過ぎて地震の記録に残らない報の行が、繋ぎ直すたびに出る。
  const quakesShown = new Map<string, Readonly<{ eventId: string | null; headType: string; at: number }>>();
  return {
    sink: { inputDone(reply, adopted = true) { // adopted: 採らなかった返信では、失敗の 1 行・通知・音を出さない。待ちの扱いは採った時と同じ（P4-RF-AC03・AC04）
      // AC08 (1): 返信の terminal の参照と、その返信の outcomes のうち U-E のもの（facts.report を持つ）を積み、地震の取消の報では同じ outcomes の U-Q の facts から震源名と発生時刻の字を読む（P3-TL9-AC06 (3)）だけ。
      // P3-CLI-AC27 (1): 区切りを過ぎていれば、前の時間の要約を報より先に積む。時刻はこの 1 回だけ読む。
      const now = clock(), nowMs = now.wallTimeMs;
      roll(nowMs);
      expire(now.monotonicMs);
      const prompt = promptOf();
      const { inputId } = reply.settlement;
      let shown: { unit: RuntimeUnitId; headType: string } | null = null, repeated: { unit: RuntimeUnitId; headType: string } | null = null;
      // P3-TL10: まとまりか待ちの表に置いた報と、U-B の判定で出さない報（result は --debug の字、AC01 (8)・AC03 (2)(3)(5)）。
      let held: { unit: RuntimeUnitId; headType: string; result: string } | null = null;
      // P3-TL10-AC03 (1)(5): 返信の U-B の accepted の subjects を 1 回見て、自分の記録を取り、表の subject で held でなくなったものを積まずに外す。
      const short = reply.terminal?.kind === "short" && reply.terminal.unit === "U-B" ? reply.terminal : null;
      const rainReport = short?.head.headType === "VPOA50" ? short : null;
      const textLost = lostTextOf(reply.output.diagnostics);
      let own: SubjectOutcome | null = null, waited = false;
      if (rain.size > 0 || rainReport != null) {
        for (const { unit, outcome } of reply.output.outcomes) {
          if (unit !== "U-B" || outcome.kind !== "accepted") continue;
          for (const subject of outcome.subjects) {
            const mine = subject.source?.inputId === inputId;
            if (mine) own ??= subject;
            // P4-RF-AC03: 対応報の字を作れなかった時は、待っている報を残す（外すと、どちらの字でも端末に出ない）。
            if (subject.transition !== "held" && !(textLost != null && subject.transition === "aliased") && rain.delete(subject.subject) && mine) waited = true;
          }
        }
      }
      // P3-TRE-AC01: U-B が受けた記録自身を容量で退去すると（遅着も）subjects に自分の記録が無い。運用区分と EventID の同じ待ちを引き、
      // 取消なら外し、訂正・続報は U-B と同じ比べ方で新しい版のときだけ報を替える（期限と位置は最初のまま。同じ・古い版の再送で戻さない）。無いと退去した訓練の速報が取消・訂正の後に出る。
      let refreshed = false;
      if (rainReport != null && own == null) {
        const version = ({ head }: ShortReport) => ({ family: head.headType, reportDateTimeRaw: head.reportDateTimeRaw ?? "", controlDateTimeRaw: head.controlDateTimeRaw, serialRaw: head.serial ?? "" });
        for (const [subject, item] of rain) {
          if (item.report.head.operation !== rainReport.head.operation || item.report.head.eventId !== rainReport.head.eventId) continue;
          if (rainReport.head.infoType === "取消") waited = rain.delete(subject);
          else { if (compareVersion(version(item.report), version(rainReport)) === "newer") item.report = rainReport; refreshed = true; }
          break;
        }
      }
      if (reply.terminal != null) {
        const report = reply.terminal, taken = { unit: unitOf(report), headType: report.head.headType };
        // P3-TL8-AC04: 全国の集約通報は最後に積んだ報と同じなら積まない（(3) その入力が通知の intent を作ったら比べない）。
        // 積む報は push の前に覚えにし（(7)）、取消と層の無い報は覚えを消す（(6)）。積まなかった報も定期要約に数える（(8)）。
        const nationwide = report.kind === "short" && report.head.headType === "VPWS50" ? report : null;
        // P3-TL10-AC01: 対象の降灰予報（定時）。取消は (6) で別に扱う。
        const volcano = report.kind === "short" && report.unit === "U-V" ? report : null;
        const ashfall = volcano?.head.headType === "VFVO53" ? volcano : null;
        // P3-TL11-AC01 (2)・D-TS-IDENTITY=A: VPWP50 の返信だけ、U-F の accepted のうち自分の記録の subject を取る（その返信の outcomes の数に比例、AC05 (1)）。
        const timeline = report.kind === "short" && report.unit === "U-F" && report.head.headType === "VPWP50" ? report : null;
        let mine: string | null = null;
        if (timeline != null) {
          for (const { unit, outcome } of reply.output.outcomes) {
            if (unit === "U-F" && outcome.kind === "accepted") mine ??= outcome.subjects.find((subject) => subject.source?.inputId === inputId)?.subject ?? null;
          }
          // (6): 取消は待たずに今のとおり積み、まとめている同じ subject の報を外す（空になったらまとまりを無くす）。
          if (timeline.head.infoType === "取消" && series != null && mine != null && series.reports.delete(mine) && series.reports.size === 0) series = null;
        }
        if (ashfall != null && ashfall.head.infoType === "取消") {
          // (6): 同じ火山・同じ運用区分の報を並びから外す（20 までの並び）。
          if (ash != null && ash.status === ashfall.head.operation) {
            ash.reports = ash.reports.filter((item) => item.head.eventId !== ashfall.head.eventId);
            if (ash.reports.length === 0) ash = null;
          }
        } else if (volcano != null && ash != null && (volcano.head.headType === "VFVO54" || volcano.head.headType === "VFVO55") && volcano.head.operation === ash.status) {
          // (4)・D-ASH-INTERRUPT=A: 鍵と同じ運用区分の降灰予報（速報・詳細）の前にまとまりを出す。
          flushAsh();
        }
        if (nationwide != null && national != null && sameNational(national, nationwide) && !rang(reply)) repeated = taken;
        else if (ashfall != null && ashfall.head.infoType !== "取消") {
          // (1)〜(4): 鍵が違えば先に出し、同じ火山は前の報を外して最後に置き、20 になったらその場で出す。tips の待ちの起点は置いた時に動かす（(8)）。
          if (ash != null && (ash.reportDateTimeRaw !== ashfall.head.reportDateTimeRaw || ash.status !== ashfall.head.operation)) flushAsh();
          if (ash == null) ash = { reports: [], reportDateTimeRaw: ashfall.head.reportDateTimeRaw, status: ashfall.head.operation, firstMs: now.monotonicMs, lastMs: now.monotonicMs };
          ash.reports = [...ash.reports.filter((item) => item.head.eventId !== ashfall.head.eventId), ashfall];
          for (const { outcome } of reply.output.outcomes) if (outcome.kind === "accepted")
            for (const { subject, source } of outcome.subjects) if (source?.inputId === inputId && source.family === "VFVO53") ashSubjects.set(ashfall, subject);
          ash.lastMs = now.monotonicMs;
          lastOutputMs = now.monotonicMs;
          held = { ...taken, result: "まとめて出す" };
          if (ash.reports.length >= ASH_LIMIT) flushAsh();
        } else if (timeline != null && timeline.head.infoType !== "取消" && mine != null) {
          // P3-TL11-AC01 (2)〜(4): 鍵が違えば先に出し、同じ subject は前の報を外して最後に置き（Map.set は位置を保つので delete してから）、64 件でその場で出す。
          // 自分の記録の subject が無い報（taken が U-F の accepted を要るので起きない）は下の else ですぐ積む。
          if (series != null && (series.reportDateTimeRaw !== timeline.head.reportDateTimeRaw || series.status !== timeline.head.operation)) flushSeries();
          if (series == null) series = { reports: new Map(), reportDateTimeRaw: timeline.head.reportDateTimeRaw, status: timeline.head.operation, firstMs: now.monotonicMs, lastMs: now.monotonicMs };
          series.reports.delete(mine);
          // P3-TOV-AC03 (1)・D-HOLD=A: 1 MiB を越える報は riskRows だけを除いた写しで置く（束には数え、1 件なら flushSeries で数える）。無いと出せない材料を 64 件まで持つ。
          series.reports.set(mine, estimate(timeline) > QUEUE_BYTES ? { ...timeline, riskRows: null } : timeline);
          series.lastMs = now.monotonicMs;
          lastOutputMs = now.monotonicMs;
          held = { ...taken, result: "まとめて出す" };
          if (series.reports.size >= SERIES_LIMIT) flushSeries();
        } else if (rainReport != null && own?.transition === "aliased") held = { ...taken, result: "出さない・対応報あり" };
        else if (rainReport != null && own?.transition === "held") {
          // AC03 (3): 置き換えは報だけ（期限と位置は最初のまま）。満杯なら最も古い待ちを積んでから置く（出さずに捨てない）。
          const before = rain.get(own.subject);
          if (before != null) before.report = rainReport;
          else {
            if (rain.size >= RAIN_LIMIT) {
              const [oldest, item] = rain.entries().next().value!;
              rain.delete(oldest);
              release({ kind: "report", report: item.report, prompt });
            }
            rain.set(own.subject, { report: rainReport, dueMs: now.monotonicMs + RAIN_HOLD_MS });
          }
          lastOutputMs = now.monotonicMs;
          held = { ...taken, result: "対応報を待つ" };
        } else if (rainReport != null && waited && rainReport.head.infoType === "取消") held = { ...taken, result: "出さない・待っていた報の取消" };
        else if (refreshed) { lastOutputMs = now.monotonicMs; held = { ...taken, result: "対応報を待つ" }; }
        else {
          if (nationwide != null) national = nationwide.national == null ? null : nationwide;
          const cancelled = cancelledOf(reply, report), uncounted = cancelledAtOf(reply, report), unrecorded = (report.kind === "seismic" || report.kind === "tsunami") && reply.output.outcomes.some(({ unit, outcome }) => unit === taken.unit && outcome.kind === "accepted" && outcome.subjects.some((subject) => subject.transition === "unavailable" && subject.source?.inputId === inputId)); // P3-TCN-AC01: 容量で断られ印だけが付いた続報（P3-CC-AC03 (2) の形）は worker から見分けられない。short は U-W の履歴の無い取消と同じ形になるので入れない
          push({ kind: "report", report, prompt, ...cancelled == null ? {} : { cancelled }, ...uncounted == null ? {} : { uncounted }, ...unrecorded ? { unrecorded: true as const } : {} });
          shown = taken;
        }
        count(taken.unit, taken.headType, nowMs);
      }
      for (const { unit, outcome } of reply.output.outcomes) {
        if (unit !== "U-E" || outcome.kind !== "accepted" || outcome.change === "deliveryOnly") continue;
        for (const subject of outcome.subjects) {
          if (subject.facts.report == null) continue;
          push({ kind: "eew", subject, prompt, nowMs });
          shown = { unit, headType: typeof subject.facts.family === "string" ? subject.facts.family : subject.source?.family ?? "VXSE" };
          count(unit, shown.headType, nowMs);
          eewLog?.record(subject);
        }
      }
      if (textLost != null) {
        if (adopted) tellLostText(textLost);
        // P4-RF-AC03: 取消の報の材料が無い時も、分野が取り消した対象のまとめ待ちを外す（VPOA50 の待ちは上の走査が外している）。無いと取り消された報が後から出る。
        for (const { unit, outcome } of reply.output.outcomes) {
          if (outcome.kind !== "accepted") continue;
          for (const { subject, transition, operation, source, facts } of outcome.subjects) {
            if (transition !== "cancelled") continue;
            if (unit === "U-F" && series?.reports.delete(subject) === true && series.reports.size === 0) series = null;
            if (unit === "U-V" && source?.family === "VFVO53" && ash != null) {
              const status = ash.status; // 受けた時に保持の期限を過ぎていた報は subject が付かないので、EventID で引く
              ash.reports = ash.reports.filter((item) => ashSubjects.has(item) ? ashSubjects.get(item) !== subject : status !== operation || item.head.eventId?.trim() !== facts.eventId);
              if (ash.reports.length === 0) ash = null;
            }
          }
        }
      }
      if (adopted) tellFailed(reply.failedReports);
      // P3-TO-D-UNREADABLE（作者裁定 A）: 何も出さなかった入力だけ、その入力の unreadable・unidentified のカードを返信の view から探す（views は変わった unit だけ）。
      let card: Readonly<{ unit: RuntimeUnitId; headType: string }> | null = null;
      if (shown == null && repeated == null && held == null) {
        for (const delta of reply.output.units) {
          const found = delta.view?.unreadableCards?.find((item) => item.inputId === inputId && item.kind !== "unknownType");
          if (found != null) { push({ kind: "unreadable", card: found, prompt }, delta.unit); card = { unit: delta.unit, headType: found.headType }; break; }
        }
      }
      // P4-RF-AC02 (2): 新しい読めない報のカードが上限まで在ると、受信時刻の古い失敗の 1 通はカードに残らない。帯だけは出す。
      const [failed] = reply.failedReports ?? [];
      if (failed != null && card == null) push({ kind: "unreadable", card: { kind: "unreadable", inputId, headType: failed.headType, operation: failed.operation, receivedAt: failed.receivedAt, reason: "requiredStructureInvalid", title: null, headline: null, reportDateTimeRaw: null, rawCut: false, count: 1, hasRaw: false }, prompt }, failed.unit);
      if (shown != null) lastReportWallMs = nowMs;
      // AC17 (1): 出さない理由は取り直し（owner の recoveryInput は decode を持たない返信）か採らなかったか、全国の集約通報の前と同じ（P3-TL8-AC04 (8)）。
      if (options.debug === true) {
        // 返信が種類のコードを持たない入力（採らなかった入力・取り直し）は、種類のコードと unit を書かない（「不明」とは出さない）。
        const known = shown ?? repeated ?? held ?? card ?? failed;
        const result = shown != null ? "出した" : repeated != null ? "出さない・前と同じ" : held != null ? held.result : `出さない・${reply.decode == null ? "取り直し" : "採らなかった"}`;
        notice({ kind: "debug", text: known == null ? `debug: ${inputId}（${result}）` : `debug: ${known.headType} ${inputId}（${known.unit}、${result}）` });
      }
    }, inputDropped(inputId: string, headType: string | null, reason: "discarded" | Readonly<{ refused: string }>) {
      // P3-TDR-AC01: owner の返信が来ないので、断った・捨てた時点に行を出す（入力 ID の抜けの行き先）。unit は決まっていないので書かない。
      if (options.debug !== true) return;
      notice({ kind: "debug", text: `debug: ${headType == null ? "" : `${headType} `}${inputId}（出さない・${reason === "discarded" ? "捨てた" : `断った ${reason.refused}`}）` });
    }, ownerNotice(item) {
      // P3-OSN-AC02 (1)(3)・P4-RF-AC05 (5)(6): host の worker の listener と毎秒の判定の中で同期に呼ばれるので投げない。帯は設定によらずいつも出し、戻りは帯だけ。
      notice({ kind: "owner", notice: item });
      if (item.kind === "responded") return;
      if (item.kind === "viewStopped") { ring("FlEq", `${viewStoppedTitle(item.units)}。${FAULT_ADVICE.stopped}`, item.units.flatMap((unit) => UNIT_NOTIFY[unit])); return; }
      ring("FlEq", `${faultTitle(item)}。${FAULT_ADVICE[item.kind]}`, placeNotify(item.place));
    }, digest(view, progress) {
      // P3-TO-D-DIGEST: null から値になった最初の 1 回だけ。
      if (!digestShown && view != null) {
        digestShown = true;
        notice({ kind: "digest", digest: view, nowMs: clock().wallTimeMs });
        for (const item of view.units) if (item.kind === "unsatisfied") retrying.add(item.unit);
      }
      for (const unit of retrying) if (progress?.find((entry) => entry.unit === unit)?.state === "recovered") { retrying.delete(unit); notice({ kind: "retried", unit }); }
    }, mirror(views) { mirror = views; }, recoveryDone(reply) {
      if (reply.result.kind !== "adopted") return;
      // P3-RRC-AC04: 期限を過ぎた待ちは先に出し（inputDone・tick と同じ順）、取消に進んだ subject の待ちだけを出さずに外す。
      const now = clock();
      roll(now.wallTimeMs);
      expire(now.monotonicMs);
      for (const subject of reply.result.cancelled) rain.delete(subject);
      // P4-TR-AC04: 取り直しの報は受信に数えないので release と count を通さない。全国の表の比べは inputDone と同じ（P4-TR-D-NATIONAL=C）。
      for (const { report, always } of reply.result.reports) {
        if (report.kind === "seismic") {
          const { eventId, headType, reportDateTimeRaw, controlDateTimeRaw } = report.head, key = JSON.stringify([eventId, headType, reportDateTimeRaw, controlDateTimeRaw]);
          // P4-RDG-AC02 (1): 記録から消える境（発表から 24 時間）をまたいで同じ範囲を取り直すと、前は震源・震度の報に負けた震度速報だけが残る。行を出した震源・震度の報より後に送信されていない速報は出さない。
          // 前後の比べは material.ts の sentMs と同じ（送信の時刻、読めなければ発表の時刻）。
          const sent = Date.parse(controlDateTimeRaw), at = Number.isFinite(sent) ? sent : Date.parse(reportDateTimeRaw ?? "");
          const outdated = [...quakesShown.values()].some((shown) => headType === "VXSE51" && shown.headType === "VXSE53" && shown.eventId === eventId && shown.at >= at);
          if (!outdated && !quakesShown.has(key)) { quakesShown.set(key, { eventId, headType, at }); push({ kind: "quake", report, prompt: promptOf(), nowMs: now.wallTimeMs }); }
          continue;
        }
        const nationwide = report.kind === "short" && report.head.headType === "VPWS50" ? report : null;
        if (nationwide != null && national != null && !always && sameNational(national, nationwide)) continue;
        if (nationwide != null) national = nationwide.national == null ? null : nationwide;
        push({ kind: "report", report, prompt: promptOf(), recovered: true });
      }
      const textLost = lostTextOf(reply.output.diagnostics);
      if (textLost != null) tellLostText(textLost);
      tellFailed(reply.failedReports);
    }, diagnosticFailed(text) {
      // P4-TOUT-AC02 (2): 閉じた後の 1 行は出さない。
      if (!closed) push({ kind: "line", text, prompt: promptOf() });
    }, socketCloseFailed() { closeTold = tellApart(CLOSE_FAILED); } },
    output,
    control,
    line: (text) => { push({ kind: "line", text }); },
    held: () => { let count = 0; for (const queue of [others, kept]) for (let item = queue.head; item != null; item = item.next) count += 1; return count; },
    seriesBytes: () => series == null ? 0 : [...series.reports.values()].reduce((total, report) => total + estimate(report), 0),
    drained: () => !inFlight && first() == null,
    bind(next) {
      readline = next;
      next.once("close", () => { ending = true; if (readline === next) readline = null; }); // 終了の指示は、quit も signal も readline を閉じる（repl.ts の close）
    },
    attach(next) {
      if (closed || host != null) return;
      host = next;
      attachedWallMs = clock().wallTimeMs;
      read(clock());
      // 時計は process の終わりを延ばさない（unref、close で止める）。
      timer = setInterval(tick, TICK_MS);
      timer.unref();
      // AC13 (2): 起動と受信を待たせず 1 回だけ。close の後に返った答えは出さない。
      if (options.updateCheck != null) {
        void checkForUpdate({ ...options.updateCheck, now: () => clock().wallTimeMs }).then((found) => {
          if (found != null && !closed) notice({ kind: "update", ...found });
        });
      }
    },
    // AC02 (6): 列の残りを最長 1 秒書かせる。返事が来なければ（worker が同期の write(2) の中で止まっている）待たずに終える。
    close() {
      closing ??= new Promise<void>((resolve) => {
        // P3-TL10-AC01 (4)・AC03 (4): まとまりと待ちの表の残りを、列の残りを書かせる前に積む。
        flushAll();
        if (titled) push({ kind: "echo", text: "\x1b]2;\x07" });
        closed = true;
        if (timer != null) clearInterval(timer);
        process.stdout.off("resize", resize);
        // AC15 (1): 開いている EventID を「シャットダウン」で閉じ、同じ 1 秒の内で書き終わりを待つ。
        const logs = eewLog?.close() ?? Promise.resolve();
        let drained = false, logged = false, ended = false;
        const end = (finished: boolean) => {
          if (ended) return;
          ended = true;
          clearTimeout(deadline);
          idle = null;
          empty(others);
          empty(kept);
          // P3-TW-D-CLOSE: 子の消滅を待たない（Windows の仕様が時刻を保証しない）。
          if (child != null) { child.kill(); resolve(); return; }
          if (worker == null) { resolve(); return; }
          worker.off("exit", lostChild);
          if (finished) { worker.terminate().then(() => resolve(), () => resolve()); return; }
          worker.unref();
          worker.terminate().catch(() => {});
          resolve();
        };
        const deadline = setTimeout(() => end(false), CLOSE_MS);
        const settle = () => { if (drained && logged) end(true); };
        // P4-TOUT-AC09 (3): 接続を閉じられなかった 1 行を書く子も同じ 1 秒の中で待つ。待たないと Windows では書く前に一緒に終わる。
        void Promise.all([logs, closeTold]).then(() => { logged = true; settle(); });
        idle = () => { drained = true; settle(); };
        if (failed || (!inFlight && first() == null)) { drained = true; settle(); }
      });
      return closing;
    },
  };
}

export { createTerminalOutput, estimate };
export type { TerminalOptions, TerminalOutput, TerminalSink, TerminalWriter };
