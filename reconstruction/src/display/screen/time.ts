// P4-SHELL-TYPES-001（P4-ST-D-TIME）日本時間の字。カードの部品が frame.ts を import すると frame.ts → cards.ts → 部品 → frame.ts の輪になるので、時刻の関数はこの file に置く。
// epoch ms に 32,400,000 を足して getUTC* で読む。端末の時差に依らない（P2-A9-AC10、P4-DS-AC09 (3)(4)）。

const JST_OFFSET_MS = 32_400_000;
// 時計の字（P4-DISPLAY-SHELL-004）: 曜日なし。年月日「YYYY/MM/DD」・時分「HH:MM」・秒「SS」を分けて返し、秒の前のコロンは字に持たない

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
const OFFSET_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

// 暦に無い日付（2026-02-30）と 24 時は、Date.parse が繰り上げて読むので、項目を読み戻して照らす。
// Date.UTC は年 0〜99 を 1900 年台に読み替えるので、setUTCFullYear で年をそのまま置く（0000-02-29 を epoch と同じに読む）
function isCalendar(match: RegExpExecArray): boolean {
  const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = match.slice(1).map((part) => (part == null ? 0 : Number(part)));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return month >= 1 && month <= 12 && date.getUTCDate() === day && hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

function jst(epochMs: number): Date | null {
  const shifted = new Date(epochMs + JST_OFFSET_MS);
  return Number.isFinite(shifted.getTime()) ? shifted : null;
}

// formatJst と formatJstTime が同じ照らしを使うための 1 か所（P4-ST-AC05 (2)）。読めない値は null
function readJst(value: number | string | null): Date | null {
  const parts = typeof value === "string" ? OFFSET_ISO.exec(value) : null;
  const epoch = typeof value === "number" ? value : parts != null && isCalendar(parts) ? Date.parse(parts[0]) : Number.NaN;
  return Number.isFinite(epoch) ? jst(epoch) : null;
}

const hourMinute = (at: Date): string => `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;

function formatJst(value: number | string | null): string {
  const at = readJst(value);
  return at == null ? "時刻不明" : `${pad(at.getUTCFullYear(), 4)}/${pad(at.getUTCMonth() + 1)}/${pad(at.getUTCDate())} ${hourMinute(at)}:${pad(at.getUTCSeconds())}`;
}

function formatJstTime(value: number | string | null, unit: "second" | "minute"): string {
  const at = readJst(value);
  if (at == null) return "時刻不明";
  return unit === "second" ? `${hourMinute(at)}:${pad(at.getUTCSeconds())}` : hourMinute(at);
}

// 読めないのは足す前か後が Date の範囲の外のときと、年の箱 4 つに入らない年（0000〜9999 の外）のとき（P4-DS4-AC01 (2)）
function clockText(epochMs: number, timeOnly: boolean): Readonly<{ date: string; time: string; sec: string }> {
  const at = Number.isFinite(new Date(epochMs).getTime()) ? jst(epochMs) : null;
  const year = at?.getUTCFullYear() ?? -1;
  if (at == null || year < 0 || year > 9999) return { date: "", time: "時刻不明", sec: "" };
  return { date: timeOnly ? "" : `${pad(year, 4)}/${pad(at.getUTCMonth() + 1)}/${pad(at.getUTCDate())}`, time: hourMinute(at), sec: pad(at.getUTCSeconds()) };
}

export { clockText, formatJst, formatJstTime };
