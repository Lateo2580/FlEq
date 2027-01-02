// P4-HEAVY-RAIN-CARD-001 記録的短時間大雨の報。見出しの文から 1 行ずつの雨量を読み（P4-HRC-AC03）、採った値から報の並びを作る（P4-HRC-AC02 (2)）。
// 訓練・試験の報も残す。区分に絞るのは読む側
import type { Operation } from "../../../contracts/p1-parser-boundary.types";
import type { DisplayWireSnapshot, VocabItem } from "../../../contracts/p4-display-wire.types";
import { areaName } from "./area-names.js";
import { formatJst } from "./time.js";

type RainRow = Readonly<{ amount: string; place: string; time: string }>; // time は雨を観測・解析した時刻
// 読めない報の text は、見出しの文の全部（電文の改行のまま）
type RainText = Readonly<{ kind: "rows"; rows: readonly RainRow[] }> | Readonly<{ kind: "unread"; text: string }>;
type RainReport = Readonly<{ id: string; operation: Operation; pref: string; time: string; text: RainText }>; // time は発表の時刻
type RainSummary = Readonly<{ updatedAt: number | null }>; // 通常の件数が 1 以上の要約（P4-HRC-AC04 (2)）
// faulty は、外した報が在るか、分野の全体が読めなかった事。whole は、報の並びの全体を読めた事。要約と、全体を読めない値では偽で、1 つの報だけを読めない時は真（P4-HRC-AC05 (3)）
type Rains = Readonly<{ reports: readonly RainReport[]; summary: RainSummary | null; faulty: boolean; whole: boolean }>;

// 受信側の上限は 192 字（domains/briefing の BOUNDS.headline。画面から import できない）。切れ目が 2 単位の漢字に当たると 191 字で切れる
const CUT_LENGTH = 191;
// 時刻のすぐ後ろが都道府県の名前の行だけを読む（「頃」「半」などを落とすと、時刻が電文と違って見える）。2 つ目の時刻や雨量などの数字が在る行も読まない
const PREFECTURES = Array.from({ length: 47 }, (_, index) => areaName("pref", String(index + 1).padStart(2, "0")) ?? []).flat().join("|");
const TIME = new RegExp(`^([01]?\\d|2[0-4])時(?:([0-5]?\\d)分)?、?(?:${PREFECTURES})([^\\d。]*)で記録的短時間大雨。?$`);
const AMOUNT = /^((?:(?!ミリ)[^、。])+)で(?:1時間に)?(約?\d{1,4}ミリ(?:以上)?)。?$/; // 長すぎる数字は場所の字に重なるので、読めない報にする（P4-HRC-AC03）
const CLOSING = "猛烈な雨が降っており、災害発生の危険度が急激に高まっています。";
const half = (value: string): string => value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));

const isCut = (headline: string): boolean => headline.length >= CUT_LENGTH;
const wholeText = (headline: string): RainText => ({ kind: "unread", text: isCut(headline) ? `${half(headline)}…` : half(headline) });

function readRain(headline: string): RainText {
  const lines = half(headline).split("\n").map((line) => line.trim()), unread = wholeText(headline);
  if (isCut(headline)) {
    // 切れた所が終わりの文の中なら、雨量の行は全部そろっている
    const last = lines.pop() ?? "";
    if (last === "" || !CLOSING.startsWith(last)) return unread;
  }
  const rows: RainRow[] = [];
  // 時刻の行だけに在る場所の名前を落とさないため、雨量の行がまだ無い時刻の行（empty）と、雨量の行に出ていない名前（named）が残れば読まない
  let at: string | null = null, empty = true, named: readonly string[] = [];
  for (const line of lines) {
    if (line === "" || line === CLOSING || `${line}。` === CLOSING) continue;
    const time = TIME.exec(line), amount = AMOUNT.exec(line);
    if (time != null && (at == null || !empty && named.length === 0)) { at = `${time[1].padStart(2, "0")}:${(time[2] ?? "").padStart(2, "0")}`; empty = true; named = time[3].split("、").filter((name) => name !== ""); }
    else if (amount != null && at != null) { rows.push({ amount: amount[2], place: amount[1], time: at }); empty = false; named = named.filter((name) => !amount[1].startsWith(name)); }
    else return unread;
  }
  return empty || named.length > 0 ? unread : { kind: "rows", rows };
}

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを確かめ、違えばその報を外す（P4-HRC-AC04 (3)）
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("rain word"); return value; }
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("rain value"); return value; }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("rain list"); return value; }
function fact(facts: readonly (readonly [string, unknown])[], name: string): string { return str(list(facts).find(([key]) => key === name)?.[1]); }

const UNKNOWN = "区域不明";
// 記録的短時間大雨でない報は null
function reportOf(item: VocabItem): RainReport | null {
  if (item.k !== "briefing.current") throw new TypeError("rain kind");
  const old = among(fact(item.facts, "headType"), "VPBS50", "VPOA50") === "VPOA50";
  // role の違う一覧を「大雨でない」と読むと、報が印なしで消える
  for (const part of list(item.lists)) among(part.role, "items", "observations", "areas", "unreadable");
  const tagged = item.lists.filter(({ role }) => role === (old ? "areas" : "items")), kindOf = (part: (typeof tagged)[number]) => among(fact(part.facts, "kind"), "recordRain", "unknown", "linearRainObserved", "linearRainPredicted", "shortSnow");
  const sure = old || tagged.some((part) => kindOf(part) === "recordRain"), parts = old ? tagged : tagged.filter((part) => kindOf(part) === (sure ? "recordRain" : "unknown"));
  if (parts.length === 0 && tagged.length > 0) return null;
  const headline = str(list(item.texts).find(([role]) => role === "headline")?.[1]);
  // 情報タグが無いか表に無い報は、題か見出しの文に名前が在れば大雨。気象庁の表には、この種別で使える「大雨」「台風」などのタグも在るので、名前の無い報は故障に数えない（P4-HRC-AC01 (1)）
  if (!sure && ![item.title === null ? "" : str(item.title), headline].some((words) => words.includes("記録的短時間大雨"))) return null;
  const time = formatJst(str(item.time));
  if (!/^\d/.test(time)) throw new TypeError("rain time");
  // 府県が 1 つに決まらない報は全文を出す。行に分けると府県の名前が落ち、別の府県の同じ名前の場所と同じ行に見える
  const prefs = new Set(parts.flatMap((part) => list(part.rows)).map((area) => areaName("pref", str(list(area)[0]).slice(0, 2)))), pref = prefs.size === 1 ? [...prefs][0] : null;
  return { id: str(item.id), operation: among(item.op, "normal", "training", "test"), time, text: pref == null ? wholeText(headline) : readRain(headline), pref: pref ?? UNKNOWN };
}

function build({ current: { briefing } }: DisplayWireSnapshot): Rains {
  const reports: RainReport[] = [];
  let faulty = false, whole = false, summary: RainSummary | null = null;
  const attempt = (read: () => void): void => { try { read(); } catch { faulty = true; } };
  attempt(() => {
    among(briefing.delivery, "full", "summary");
    if (briefing.delivery === "summary") {
      const { operation, activeCount, updatedAt } = briefing.items[0];
      among(operation, "normal");
      if (!Number.isSafeInteger(activeCount) || activeCount < 0 || (updatedAt !== null && typeof updatedAt !== "number")) throw new TypeError("rain summary");
      if (activeCount > 0) summary = { updatedAt };
      return;
    }
    const items = list(briefing.wire.items);
    whole = true;
    for (const item of items) attempt(() => { const report = reportOf(item); if (report != null) reports.push(report); });
  });
  reports.sort((a, b) => (a.time === b.time ? (a.id < b.id ? -1 : 1) : a.time > b.time ? -1 : 1));
  // 府県は、いちばん新しい報の在る順。訓練の報が通常の府県の順を動かさないよう、区分ごとに組む
  const groups = new Map<string, RainReport[]>();
  for (const report of reports) {
    const key = `${report.operation}|${report.pref}`, group = groups.get(key);
    if (group == null) groups.set(key, [report]); else group.push(report);
  }
  return { reports: [...groups.values()].flat(), summary, faulty, whole };
}

// 同じ値は、受けた時も描く時も同じ object で来る
const built = new WeakMap<DisplayWireSnapshot, Rains>();
function rainsOf(snapshot: DisplayWireSnapshot): Rains {
  const held = built.get(snapshot) ?? build(snapshot);
  built.set(snapshot, held);
  return held;
}

export { rainsOf, readRain };
export type { RainReport, RainRow, Rains, RainText };
