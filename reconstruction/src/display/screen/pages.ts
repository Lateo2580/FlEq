// P4-SCENE-001・002 列と、緊急地震速報の大きいカードの中のページを、時間と押下で替える純粋な関数。時刻は受けない（P4-SCN-D-TICK）。

import type { ShellColumn, ShellFrame } from "../../../contracts/p4-display-shell.types"; import type { StationReport } from "./stations.js";

const PAGE_SECONDS = 12; // 1 ページを出す秒（DS-PAGE-18・24）
const STOP_TICKS = 600; // 止めた列を自動に戻すまでの、1 秒ごとの処理の回数。10 分は仮の値（P4-SC2-RES-01）

type PageTurn = Readonly<{ page: number; seconds: number }>;
// stopped は止めてからの 1 秒の処理の回数で、自動で送る間は null（P4-SC2-AC02 (2)）
type ColumnTurn = PageTurn & Readonly<{ stopped: number | null }>;
// null は 1 ページの相手で、番号を持たない（P4-SCN-AC02 (4)）。level は 1 つ前の処理が見た最大予測震度の段で、不明は -1
type CardTurn = (PageTurn & Readonly<{ id: string; level: number }>) | null; type PageState = Readonly<Record<ShellColumn, ColumnTurn | null>> & Readonly<{ eew: CardTurn; tsunami: CardTurn }>; // tsunami は左の列の津波のカードの中のページで、level はその順位（P4-TCD-AC05）
// 押した操作（P4-SC2-AC01・AC02・AC04）。dot の page は点の番号
type PagePress = Readonly<{ kind: "next" | "resume"; column: ShellColumn }> | Readonly<{ kind: "dot"; page: number }>;

function turn(last: PageTurn | null, count: number): PageTurn | null {
  if (count < 2) return null;
  if (last == null) return { page: 0, seconds: 0 };
  // 描く側も越えた番号を最後のページに丸める。ここでも直さないと、12 秒の後に 1 ページ目へ戻らない（P4-SCN-AC02 (2)）
  const page = Math.min(last.page, count - 1), seconds = last.seconds + 1;
  return seconds < PAGE_SECONDS ? { page, seconds } : { page: (page + 1) % count, seconds: 0 };
}

function columnTurn(last: ColumnTurn | null, count: number): ColumnTurn | null {
  if (last?.stopped != null && count > 1) {
    const stopped = last.stopped + 1;
    return { page: Math.min(last.page, count - 1), seconds: 0, stopped: stopped < STOP_TICKS ? stopped : null };
  }
  const next = turn(last, count);
  return next == null ? null : { ...next, stopped: null };
}

// innerPageCount には開いたカードも入るが、時間でも点でも送らない（P4-SCN-AC03 (4)）ので、緊急地震速報のカードだけから探す
const pagedEew = (frame: ShellFrame): string | undefined => frame.eew.find((card) => (frame.innerPageCount[card] ?? 0) > 1);

// 受けた値で観測の見出しの組が替わり、その時に観測点のページが出ていたか（P4-TSS-AC03 (4)）。from は観測点のページの始まりの番号を返し、組が替わった時だけ呼ぶ
type StationKey = Pick<StationReport, "id" | "rev">;
const stationKeys = (reports: readonly StationKey[]): string => reports.map(({ id, rev }) => `${id} ${rev}`).sort().join();
function stationsMoved({ tsunami }: PageState, before: readonly StationKey[], after: readonly StationKey[], from: () => number | null): boolean {
  return stationKeys(before) !== stationKeys(after) && (tsunami?.page ?? 0) >= (from() ?? Infinity);
}

// 1 秒ごとの処理 1 回分の後の番号と秒。back は、津波のカードを 1 ページ目へ戻す印（stationsMoved が真の値を、前の処理の後に受けた）。frame は、いま描いてある画面。levels に無いカードの段は不明で、どの段よりも低い（P4-SCN-D-EEW-KEEP）
function nextPages(last: PageState, frame: ShellFrame, levels: ReadonlyMap<string, number>, back = false): PageState {
  const cardTurn = (id: string | undefined, kept: CardTurn): CardTurn => {
    if (id == null) return null;
    const level = levels.get(id) ?? -1, next = turn(kept?.id === id && level <= kept.level ? kept : null, frame.innerPageCount[id] ?? 0);
    return next == null ? null : { ...next, id, level };
  };
  return { left: columnTurn(last.left, frame.pageCount.left), right: columnTurn(last.right, frame.pageCount.right), eew: cardTurn(pagedEew(frame), last.eew), tsunami: cardTurn(Object.keys(frame.innerPageCount).find((id) => id.startsWith("tsunami:")), back ? null : last.tsunami) };
}

// 押した後の番号と秒。番号は、時間で進んだ状態ではなく、描いてある画面から数える（P4-SC2-D-FROM-DRAWN）。
// 秒と回数の -1 は、押した後の最初の 1 秒の処理を 0 と数えるため（P4-SC2-D-TWELVE）
function pressPages(last: PageState, frame: ShellFrame, levels: ReadonlyMap<string, number>, press: PagePress): PageState {
  if (press.kind === "dot") {
    const id = pagedEew(frame);
    if (id == null) return last;
    // 比べる段は、1 つ前の処理が見た段と、描いてある段の低い方。描いてある段だけにすると、押す前に上がった事が消える。前の段だけにすると、下がって上がる間に押した時に戻らない（P4-SC2-AC04 (3)）
    const drawn = levels.get(id) ?? -1;
    return { ...last, eew: { id, page: press.page, seconds: -1, level: last.eew?.id === id ? Math.min(last.eew.level, drawn) : drawn } };
  }
  const mark = frame.cards.find((card) => card.column === press.column && card.mark != null)?.mark;
  if (mark == null) return last;
  const pressed: ColumnTurn = press.kind === "next" ? { page: (mark.page + 1) % mark.pages, seconds: -1, stopped: -1 } : { page: mark.page, seconds: -1, stopped: null };
  return { ...last, [press.column]: pressed };
}

export { nextPages, pressPages, stationsMoved };
export type { PagePress, PageState };
