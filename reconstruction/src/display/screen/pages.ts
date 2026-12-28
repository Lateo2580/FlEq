// P4-SCENE-001 列と、緊急地震速報の大きいカードの中のページを、時間で進める純粋な関数。時刻は受けない（P4-SCN-D-TICK）。

import type { ShellColumn, ShellFrame } from "../../../contracts/p4-display-shell.types";

const PAGE_SECONDS = 12; // 1 ページを出す秒（DS-PAGE-18・24）

type PageTurn = Readonly<{ page: number; seconds: number }>;
// null は 1 ページの相手で、番号を持たない（P4-SCN-AC02 (4)）。level は 1 つ前の処理が見た最大予測震度の段で、不明は -1
type PageState = Readonly<Record<ShellColumn, PageTurn | null>> & Readonly<{ eew: (PageTurn & Readonly<{ id: string; level: number }>) | null }>;

function turn(last: PageTurn | null, count: number): PageTurn | null {
  if (count < 2) return null;
  if (last == null) return { page: 0, seconds: 0 };
  // 描く側も越えた番号を最後のページに丸める。ここでも直さないと、12 秒の後に 1 ページ目へ戻らない（P4-SCN-AC02 (2)）
  const page = Math.min(last.page, count - 1), seconds = last.seconds + 1;
  return seconds < PAGE_SECONDS ? { page, seconds } : { page: (page + 1) % count, seconds: 0 };
}

// 1 秒ごとの処理 1 回分の後の番号と秒。frame は、いま描いてある画面。levels に無いカードの段は不明で、どの段よりも低い（P4-SCN-D-EEW-KEEP）
function nextPages(last: PageState, frame: ShellFrame, levels: ReadonlyMap<string, number>): PageState {
  // innerPageCount には開いたカードも入るが、時間では送らない（P4-SCN-AC03 (4)）ので、緊急地震速報のカードだけから探す
  const id = frame.eew.find((card) => (frame.innerPageCount[card] ?? 0) > 1);
  const columns = { left: turn(last.left, frame.pageCount.left), right: turn(last.right, frame.pageCount.right) };
  if (id == null) return { ...columns, eew: null };
  const level = levels.get(id) ?? -1;
  const next = turn(last.eew?.id === id && level <= last.eew.level ? last.eew : null, frame.innerPageCount[id] ?? 0);
  return { ...columns, eew: next == null ? null : { ...next, id, level } };
}

export { nextPages };
export type { PageState };
