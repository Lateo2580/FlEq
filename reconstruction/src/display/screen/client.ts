// P4-DISPLAY-SHELL-001（S0）snapshot client の状態遷移（D02、表 §2.3）。ブラウザの API を触らない。
// 持つのは最新の snapshot 1 個・開いている詳細 1 件（P4-DS-RET-01）。旧版・差分・通知の履歴は持たない。

import type { DisplayWireSnapshot, DisplayWireVersion, WireDetailRequest } from "../../../contracts/p4-display-wire.types";
import type { ShellClientState, ShellDetail, ShellDetailAnswer, ShellDomainKey } from "../../../contracts/p4-display-shell.types";

const WIRE_VERSION: DisplayWireVersion = "p4-display-wire-v3";

// 12 分野の key。unit の名前では分岐しない（P4-DW-AC11）ので、unit は snapshot の欄どうしで照らす。
const DOMAIN_KEYS: readonly ShellDomainKey[] = ["eew", "tsunami", "earthquake", "weatherCurrent", "weatherTimeseries", "nankai",
  "volcano", "landslide", "flood", "briefing", "localBulletins", "typhoon"];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);

// 外形の確かめ（schemaVersion・streamId・sequence・semanticRevision と、12 分野の unit・contentRevision が字であること）。費用は 12 分野の数。
// unit の値の照合は、その分野を読むカードの契約が持つ（P4-DW-AC11 が src/display の unit 名の字を禁じるため）。
function isWireSnapshot(value: unknown): value is DisplayWireSnapshot {
  if (!isRecord(value) || value.schemaVersion !== WIRE_VERSION || typeof value.streamId !== "string"
    || typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || typeof value.semanticRevision !== "string") return false;
  const current = value.current;
  return isRecord(current) && DOMAIN_KEYS.every((key) => {
    const domain = current[key];
    return isRecord(domain) && typeof domain.unit === "string" && typeof domain.contentRevision === "string";
  });
}

function acceptSnapshot(state: ShellClientState, data: string): ShellClientState {
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return state; }
  if (!isRecord(parsed) || typeof parsed.schemaVersion !== "string") return state;
  // 版が違うときは描かず、非対応の札を出す（spec:1391）。持っている snapshot は変えない
  if (parsed.schemaVersion !== WIRE_VERSION) return state.unsupported ? state : { ...state, unsupported: true };
  if (!isWireSnapshot(parsed)) return state;
  const previous = state.snapshot;
  const sameStream = previous != null && previous.streamId === parsed.streamId;
  if (sameStream && parsed.sequence <= previous.sequence) return state;
  const changed = DOMAIN_KEYS.filter((key) => !sameStream || previous.current[key].contentRevision !== parsed.current[key].contentRevision);
  // 詳細は、同じ unit の分野が新しい snapshot にあり、その内容版が変わっていないときだけ保つ（unit が無いときも取り直し）
  const detail = state.detail;
  const key = detail == null ? undefined : DOMAIN_KEYS.find((candidate) => parsed.current[candidate].unit === detail.request.unit);
  const kept = sameStream && key != null && !changed.includes(key);
  return { snapshot: parsed, unsupported: false, changed, detail: detail != null && !kept ? { ...detail, status: "refetch" } : detail };
}

function detailRequested(state: ShellClientState, request: WireDetailRequest): ShellClientState {
  const detail: ShellDetail = { request, streamId: state.snapshot?.streamId ?? "", status: "loading", response: null };
  return { ...state, detail };
}

// 応答は、asked がまだ今の詳細で、要求した時の stream が今と同じときだけ採る（旧い stream の遅れた応答を捨てる）。
function detailAnswered(state: ShellClientState, asked: ShellDetail, answer: ShellDetailAnswer): ShellClientState {
  if (state.detail !== asked || state.snapshot == null || asked.streamId !== state.snapshot.streamId) return state;
  if (answer.kind === "ok") return { ...state, detail: { ...asked, status: "ready", response: answer } };
  const refetch = answer.kind === "error" && answer.reason === "versionChanged";
  return { ...state, detail: { ...asked, status: refetch ? "refetch" : "failed", response: null } };
}

// ---- 無受信と張り直し（P4-SR-RES-01・02）----
const SILENT_MS = 45_000, RELINK_MS = 15_000;

// 引数は、最後に届いてから・最後に接続を張ってからの ms と、接続が閉じられているか
function checkLink(sinceHeard: number, sinceLinked: number, closed: boolean): Readonly<{ silent: boolean; relink: boolean }> {
  const silent = sinceHeard >= SILENT_MS;
  return { silent, relink: (silent || closed) && sinceLinked >= RELINK_MS };
}

// ---- 地図の file の取り直し（P4-MRT-AC01・AC02）----
const MAP_SLOW_MS = 5_000, MAP_RETRY_MS = 30_000;

// 引数は、組を始めてからの ms と、その組の状態（動いている・読めずに終わった・読めた）。打ち切った組が終わってから次を始めるので、abort と ask は同時に立たない
function checkMap(sinceAsked: number, state: "loading" | "failed" | "ready"): Readonly<{ failed: boolean; abort: boolean; ask: boolean }> {
  const due = sinceAsked >= MAP_RETRY_MS;
  return { failed: state === "loading" && sinceAsked >= MAP_SLOW_MS, abort: state === "loading" && due, ask: state === "failed" && due };
}

// 送れる snapshot がまだ無い heartbeat は数えない。数えると、FlEq が保存を読み戻す間、前の起動のカードが札の無いまま残る（P4-SR-D-ARRIVED）
function heartbeatCounts(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(data);
    return isRecord(parsed) && isRecord(parsed.latestVersion);
  } catch { return false; }
}

// 1 つの分野の、取り直しの進み。外形の確かめは recovery を見ないので、並びでない値は無いのと同じにし、null の項は飛ばす（P4-SN-AC02 (7)・P4-DR-AC01 (7)）
function progressOf({ recovery }: DisplayWireSnapshot, unit: string) {
  const progress = recovery?.progress, entries: NonNullable<typeof progress> = Array.isArray(progress) ? progress : [];
  return entries.find((entry) => entry?.unit === unit)?.state ?? null;
}

export { acceptSnapshot, checkLink, checkMap, detailAnswered, detailRequested, heartbeatCounts, progressOf };
