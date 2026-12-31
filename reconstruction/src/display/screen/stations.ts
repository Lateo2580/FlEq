// P4-TSUNAMI-STATIONS-001 津波の観測点の表を取る順と、見出しごとの状態。DOM・通信・時計を触らない純粋な関数で、時刻は呼ぶ側が渡す（P4-TSS-AC02・AC03）。
import type { MaterialValue } from "../../../contracts/p1-parser-boundary.types";
import type { TsunamiHeight, TsunamiStation } from "../../../contracts/p3-tsunami-unit.types";
import type { ShellStations, ShellStationTable } from "../../../contracts/p4-display-shell.types";

const RETRY_MS = 30_000;
const PAGE = 100; // 配る側の 1 ページの地点の数（owner-runtime.ts の WIRE_STATION_PAGE）。これより短い途中のページを採ると、要求の数が上限を越える（P4-TSS-RES-01）

// カードが使う観測の見出し 1 つ。stations はその報の観測点の数
type StationReport = Readonly<{ id: string; rev: string; stations: number }>;
type StationAsk = Readonly<{ id: string; revision: string; page: number; streamId: string; at: number }>;
// stations はその版の観測点の数。got は取りかけの観測点で、page は次に取る番号。done は今の版がそろった印、retryAt は次の要求を出してよい時刻
type Entry = Readonly<{ id: string; rev: string; stations: number; got: readonly TsunamiStation[]; omitted: number; page: number; done: boolean; retryAt: number; shown: ShellStationTable | null }>;
// entries の並びが待ちの順。tables は、中身が替わった時だけ別の object にする（カードの作り直しと描き直しの印を兼ねる）
type StationState = Readonly<{ streamId: string; entries: readonly Entry[]; asking: StationAsk | null; tables: ShellStations }>;
const NO_STATIONS: StationState = { streamId: "", entries: [], asking: null, tables: new Map() };
const FAILED: ShellStationTable = { kind: "failed" };

function settle(streamId: string, entries: readonly Entry[], asking: StationAsk | null, last: ShellStations): StationState {
  const shown = entries.flatMap(({ id, shown: table }) => (table == null ? [] : [[id, table] as const]));
  return { streamId, entries, asking, tables: shown.length === last.size && shown.every(([id, table]) => last.get(id) === table) ? last : new Map(shown) };
}

// 1 ページ目から取る形。観測点が 0 の版は、要求なしでそろう
const begin = ({ id, rev, stations }: StationReport, shown: ShellStationTable | null): Entry => ({ id, rev, stations, got: [], omitted: 0, page: 0, done: stations === 0, retryAt: 0, shown: stations === 0 ? { kind: "ready", rev, stations: [], omitted: 0 } : shown });

// 値を受けた時。要求の途中の見出しの版か streamId が替わるか、見出しが無くなれば、asking が替わる（呼ぶ側がその場で打ち切る）
function followStations(state: StationState, streamId: string, reports: readonly StationReport[]): StationState {
  const fresh = new Map<string, StationReport>(), front: Entry[] = [], back: Entry[] = [];
  for (const report of reports) if (!fresh.has(report.id)) fresh.set(report.id, report);
  let { asking } = state;
  for (const entry of state.entries) {
    const report = fresh.get(entry.id), own = asking?.id === entry.id;
    fresh.delete(entry.id);
    if (report != null && report.rev === entry.rev && (entry.done || streamId === state.streamId)) { front.push(entry); continue; }
    if (own) asking = null;
    if (report == null) continue;
    // そろった後の版の替わりは「まだ無い」。そろう前なら「取れない」で、次にそろうまで続く（P4-TSS-D-FAIL-STAYS）
    const next = begin(report, report.rev === entry.rev ? entry.shown : entry.done ? null : FAILED);
    // 末尾へ回るのは、新しく待ち始めた時と、要求を打ち切った時だけ。替わるたびに回すと、替わり続ける見出しの後ろが取れない（P4-TSS-AC02 (2)(3)）
    (own || entry.done ? back : front).push(next);
  }
  return settle(streamId, [...front, ...back, ...[...fresh.values()].map((report) => begin(report, null))], asking, state.tables);
}

// 要求を出していなければ、待ちの列の先頭から 1 つ出す。失敗の後の 30 秒を待つ見出しは飛ばす
function askStations(state: StationState, now: number): StationState {
  const next = state.asking != null ? undefined : state.entries.find(({ done, retryAt }) => !done && now >= retryAt);
  return next == null ? state : { ...state, asking: { id: next.id, revision: next.rev, page: next.page, streamId: state.streamId, at: now } };
}

// 応答は、出している要求の物だけを採る。body は 200 の本文で、ほかの応答・通信の失敗・時間切れは null
function answerStations(state: StationState, ask: StationAsk, body: unknown): StationState {
  const entry = state.entries.find(({ id }) => id === ask.id);
  if (state.asking !== ask || entry == null) return state;
  const read = readPage(body, ask, entry), page = ask.page + 1;
  const got = [...entry.got, ...(read?.stations ?? [])], omitted = entry.omitted + (read?.omitted ?? 0), done = got.length + omitted === entry.stations;
  const next: Entry = read == null ? { ...entry, got: [], omitted: 0, page: 0, retryAt: ask.at + RETRY_MS, shown: FAILED }
    : done ? { ...entry, got: [], done, shown: { kind: "ready", rev: entry.rev, stations: got, omitted } } : { ...entry, got, omitted, page };
  return settle(state.streamId, [...state.entries.filter((item) => item !== entry), next], null, state.tables);
}

// ---- 応答の読み取り。項目ごとに確かめて組み立て、1 か所でも形が合わなければ表の全部を採らない（P4-TSS-AC02 (4)） ----
function wrong(): never { throw new TypeError("観測点の表の形が合わない"); }
const record = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : wrong());
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : wrong());
const word = (value: unknown): string => (typeof value === "string" ? value : wrong());
const wordOrNull = (value: unknown): string | null => (value === null ? null : word(value));
const amount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : wrong());

function material(value: unknown): MaterialValue {
  const item = record(value), { kind } = item;
  switch (kind) {
    case "missing": return { kind };
    case "empty": case "unknown": return { kind, raw: word(item.raw) };
    case "text": return { kind, value: word(item.value), raw: word(item.raw) };
    case "number": return { kind, value: amount(item.value), raw: word(item.raw) };
    case "range": return { kind, bound: item.bound === "lower" || item.bound === "upper" ? item.bound : wrong(), value: amount(item.value), raw: word(item.raw) };
    default: return wrong();
  }
}
function height(value: unknown): TsunamiHeight {
  const item = record(value);
  return { value: material(item.value), condition: wordOrNull(item.condition), description: wordOrNull(item.description) };
}
function station(value: unknown): TsunamiStation {
  const item = record(value), first = record(item.firstHeight), max = record(item.maxHeight);
  return { code: word(item.code), name: word(item.name), areaCode: wordOrNull(item.areaCode), areaName: wordOrNull(item.areaName), sensor: wordOrNull(item.sensor),
    firstHeight: { arrivalTimeRaw: wordOrNull(first.arrivalTimeRaw), initial: wordOrNull(first.initial), condition: wordOrNull(first.condition) },
    maxHeight: { dateTimeRaw: wordOrNull(max.dateTimeRaw), condition: wordOrNull(max.condition), height: max.height === null ? null : height(max.height) } };
}
// 届いた地点と落ちた地点の番号は、合わせて、取りかけの続きから 1 ページ分、1 つずつ続き、見出しの数で終わる。どこかが違えば、欠けた表か、終わらない要求になる
function readPage(body: unknown, { id, revision, page }: StationAsk, entry: Entry): Readonly<{ stations: readonly TsunamiStation[]; omitted: number }> | null {
  try {
    const answer = record(body);
    if (answer.kind !== "ok" || answer.part !== "stations" || answer.id !== id || answer.revision !== revision || answer.page !== page) return null;
    const items = list(answer.items).map(record), omitted = list(answer.omitted).map(record), from = entry.got.length + entry.omitted, all = from + items.length + omitted.length;
    for (let at = from, i = 0, k = 0; at < all; at++) if (items[i]?.index === at) i++; else if (omitted[k]?.index === at) k++; else return null;
    if (all !== Math.min(from + PAGE, entry.stations) || (all === entry.stations) === (page + 1 < amount(answer.pageCount))) return null;
    return { stations: items.map(({ item }) => station(item)), omitted: omitted.length };
  } catch { return null; }
}

export { answerStations, askStations, followStations, NO_STATIONS };
export type { StationAsk, StationReport, StationState };
