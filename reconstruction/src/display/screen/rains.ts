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
// faulty は、外した報が在るか、分野の全体が読めなかった事
type Rains = Readonly<{ reports: readonly RainReport[]; faulty: boolean }>;

const HEADLINE_LIMIT = 192; // domains/briefing の BOUNDS.headline と同じ値。受信側の file は画面から import できない
// 「頃」と、2 つ目の時刻や雨量などの数字が在る行は読まない（落とすと、時刻か雨量が電文と違って見える）
const TIME = /^([01]?\d|2[0-4])時(?:([0-5]?\d)分)?(?!頃|[こご]ろ)[^\d。]+で記録的短時間大雨。?$/;
const AMOUNT = /^((?:(?!ミリ)[^、。])+)で(?:1時間に)?(約?\d+ミリ(?:以上)?)。?$/;
const CLOSING = "猛烈な雨が降っており、災害発生の危険度が急激に高まっています。";
const half = (value: string): string => value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));

function readRain(headline: string): RainText {
  const full = headline.length >= HEADLINE_LIMIT, text = half(headline), lines = text.split("\n").map((line) => line.trim());
  const unread: RainText = { kind: "unread", text: full ? `${text}…` : text };
  if (full) {
    // 切れた所が終わりの文の中なら、雨量の行は全部そろっている
    const last = lines.pop() ?? "";
    if (last === "" || !CLOSING.startsWith(last)) return unread;
  }
  const rows: RainRow[] = [];
  let at: string | null = null, empty = true; // empty は、雨量の行がまだ無い時刻の行が在る事。時刻の行だけに在る場所の名前を落とさない
  for (const line of lines) {
    if (line === "" || line === CLOSING || `${line}。` === CLOSING) continue;
    const time = TIME.exec(line), amount = AMOUNT.exec(line);
    if (time != null && (at == null || !empty)) { at = `${time[1].padStart(2, "0")}:${(time[2] ?? "").padStart(2, "0")}`; empty = true; }
    else if (amount != null && at != null) { rows.push({ amount: amount[2], place: amount[1], time: at }); empty = false; }
    else return unread;
  }
  return empty ? unread : { kind: "rows", rows };
}

// 届いた値は client.ts が外形しか確かめていない。使う欄だけを確かめ、違えばその報を外す（P4-HRC-AC04 (3)）
function among<T>(value: T, ...known: readonly T[]): T { if (!known.includes(value)) throw new TypeError("rain word"); return value; }
function str(value: unknown): string { if (typeof value !== "string") throw new TypeError("rain value"); return value; }
function list<T>(value: readonly T[]): readonly T[] { if (!Array.isArray(value)) throw new TypeError("rain list"); return value; }
function fact(facts: readonly (readonly [string, unknown])[], name: string): string { return str(list(facts).find(([key]) => key === name)?.[1]); }

// 記録的短時間大雨でない報は null
function reportOf(item: VocabItem): RainReport | null {
  if (item.k !== "briefing.current") throw new TypeError("rain kind");
  const old = among(fact(item.facts, "headType"), "VPBS50", "VPOA50") === "VPOA50";
  const parts = list(item.lists).filter((part) => (old ? part.role === "areas" : part.role === "items" && fact(part.facts, "kind") === "recordRain"));
  if (!old && parts.length === 0) return null;
  const time = formatJst(str(item.time));
  if (!/^\d/.test(time)) throw new TypeError("rain time");
  const area = parts.flatMap((part) => list(part.rows))[0];
  return { id: str(item.id), operation: among(item.op, "normal", "training", "test"), time, text: readRain(str(list(item.texts).find(([role]) => role === "headline")?.[1])),
    pref: (area == null ? null : areaName("pref", str(list(area)[0]).slice(0, 2))) ?? "区域不明" };
}

function build({ current: { briefing } }: DisplayWireSnapshot): Rains {
  const reports: RainReport[] = [];
  let faulty = false;
  const attempt = (read: () => void): void => { try { read(); } catch { faulty = true; } };
  attempt(() => {
    among(briefing.delivery, "full", "summary");
    if (briefing.delivery === "summary") return;
    for (const item of list(briefing.wire.items)) attempt(() => { const report = reportOf(item); if (report != null) reports.push(report); });
  });
  reports.sort((a, b) => (a.time === b.time ? (a.id < b.id ? -1 : 1) : a.time > b.time ? -1 : 1));
  // 府県は、いちばん新しい報の在る順。訓練の報が通常の府県の順を動かさないよう、区分ごとに組む
  const groups = new Map<string, RainReport[]>();
  for (const report of reports) {
    const key = `${report.operation}|${report.pref}`, group = groups.get(key);
    if (group == null) groups.set(key, [report]); else group.push(report);
  }
  return { reports: [...groups.values()].flat(), faulty };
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
