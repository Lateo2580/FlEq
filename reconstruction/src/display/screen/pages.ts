// P4-SCENE-001・002 列と、緊急地震速報の大きいカードの中のページを、時間と押下で替える純粋な関数。時刻は受けない（P4-SCN-D-TICK）。

import type { ShellColumn, ShellFrame } from "../../../contracts/p4-display-shell.types"; import type { StationReport } from "./stations.js"; import type { Arrived } from "./arrivals.js"; import type { ShellArranged } from "./frame.js";

const PAGE_SECONDS = 12; // 1 ページを出す秒（DS-PAGE-18・24）
const STOP_TICKS = 600; // 止めた列を自動に戻すまでの、1 秒ごとの処理の回数。10 分は仮の値（P4-SC2-RES-01）
const LIT_TICKS = 6; // 新着の行を明るくする、1 秒ごとの処理の回数。仮の値（P4-SC3-RES-03）

type PageTurn = Readonly<{ page: number; seconds: number }>;
// stopped は止めてからの 1 秒の処理の回数で、自動で送る間は null（P4-SC2-AC02 (2)）。toWait は、取消を出すために替えた右の列の 1 ページ目の印で、次の送りで待っている警報のページへ進む（P4-RYD-D-CANCEL-THEN-NEWS）
type ColumnTurn = PageTurn & Readonly<{ stopped: number | null; toWait?: true }>;
// 左の列の新着（P4-SCENE-003）。wait はまだ出ていない行で、value は持って来た値の順、due は、次に暗くない画面を描く時にその行のページへ替える印。
// lit は明るい行と、描いた後の処理の回数。cut は途中で替わったページで、passed は、番号が時間でその次へ進んだ後（描かれたら忘れる。AC03 (4)(5)）
// tsunamiNews は津波のカードの新着、warningNews は右の列の警報の新着で、同じ形を使う。value と cut は見ない。due が偽の行は順番待ち（P4-TSA-D-UNSEEN・P4-WNA-D-UNSEEN）
type News = Readonly<{ wait: readonly Readonly<{ id: string; value: number; due: boolean }>[]; lit: readonly Readonly<{ id: string; ticks: number }>[]; cut: Readonly<{ page: number; passed: boolean }> | null }>;
// null は 1 ページの相手で、番号を持たない（P4-SCN-AC02 (4)）。level は 1 つ前の処理が見た最大予測震度の段で、不明は -1
type CardTurn = (PageTurn & Readonly<{ id: string; level: number }>) | null; type PageState = Readonly<Record<ShellColumn, ColumnTurn | null>> & Readonly<{ eew: CardTurn; tsunami: CardTurn; news?: News; tsunamiNews?: News; warningNews?: News; cancels?: readonly string[] }>; // cancels は、見えている右の列に下りていた取消のカード（P4-RYD-AC02 (5)）。 tsunami は左の列の津波のカードの中のページで、level はその順位（P4-TCD-AC05）
// 押した操作（P4-SC2-AC01・AC02・AC04、P4-SC3-AC06）。dot の page は点の番号、arrived は「新着あり」
type PagePress = Readonly<{ kind: "next" | "resume" | "arrived"; column: ShellColumn }> | Readonly<{ kind: "dot"; page: number }>;

// 12 秒の後のページ。新着で替わっていた時は、途中で替わったページの次へ進む。それがいま出ているページなら、その次（P4-SC3-AC03 (4)）
function following(page: number, count: number, cut: number | null): number {
  const next = cut == null ? page : (Math.min(cut, count - 1) + 1) % count;
  return cut == null || next === page ? (page + 1) % count : next;
}

function turn(last: PageTurn | null, count: number, cut: number | null = null): PageTurn | null {
  if (count < 2) return null;
  if (last == null) return { page: 0, seconds: 0 };
  // 描く側も越えた番号を最後のページに丸める。ここでも直さないと、12 秒の後に 1 ページ目へ戻らない（P4-SCN-AC02 (2)）
  const page = Math.min(last.page, count - 1), seconds = last.seconds + 1;
  return seconds < PAGE_SECONDS ? { page, seconds } : { page: following(page, count, cut), seconds: 0 };
}

// hidden は列が見えていない間。番号も 12 秒も進めず、10 分だけを数える（P4-WNA-AC07 (1)(4)）
function columnTurn(last: ColumnTurn | null, count: number, cut: number | null = null, hidden = false): ColumnTurn | null {
  if (hidden && last?.stopped == null) return count < 2 ? null : last;
  if (last?.stopped != null && count > 1) {
    const stopped = last.stopped + 1;
    return { page: hidden ? last.page : Math.min(last.page, count - 1), seconds: 0, stopped: stopped < STOP_TICKS ? stopped : null };
  }
  const next = turn(last, count, cut);
  return next == null ? null : { ...next, stopped: null };
}

// innerPageCount には開いたカードも入るが、時間でも点でも送らない（P4-SCN-AC03 (4)）ので、緊急地震速報のカードだけから探す
const pagedEew = (frame: ShellFrame): string | undefined => frame.eew.find((card) => (frame.innerPageCount[card] ?? 0) > 1);

// 描いた画面の津波のカードが、観測点のページだったか。from は、その画面の観測点のページの始まりの番号
const onStations = ({ tsunami }: PageState, drawn: ShellFrame, from: number | null): boolean => tsunami != null && from != null && Math.min(tsunami.page, (drawn.innerPageCount[tsunami.id] ?? 0) - 1) >= from;
// 観測点のページを描いてある時に受けた値で、観測の見出しの組が替わったか（P4-TSS-AC03 (4)）。shown は最後に描いた時の onStations。受けた値からページの境を作ると、描く前に続けて届いた値で境がずれる
type StationKey = Pick<StationReport, "id" | "rev">;
const stationKeys = (reports: readonly StationKey[]): string => reports.map(({ id, rev }) => `${id} ${rev}`).sort().join();
const stationsMoved = (shown: boolean, before: readonly StationKey[], after: readonly StationKey[]): boolean => shown && stationKeys(before) !== stationKeys(after);

// 1 秒ごとの処理 1 回分の後の、明るい行
const faded = (lit: News["lit"]): News["lit"] => lit.flatMap((item) => (item.ticks + 1 < LIT_TICKS ? [{ ...item, ticks: item.ticks + 1 }] : []));
const queued = ({ wait, lit }: News): News["wait"] => [...wait.map((item) => ({ ...item, due: false })), ...lit.filter(({ id }) => !wait.some((item) => item.id === id)).map(({ id }) => ({ id, value: 0, due: false }))];
// 1 秒ごとの処理 1 回分の後の番号と秒。back は、津波のカードを 1 ページ目へ戻す印（stationsMoved が真か、最初の海岸の観測が出た値を、前の処理の後に受けた）。frame は、いま描いてある画面。levels に無いカードの段は不明で、どの段よりも低い（P4-SCN-D-EEW-KEEP）
function nextPages(last: PageState, frame: ShellFrame, levels: ReadonlyMap<string, number>, back = false): PageState {
  const { tsunamiNews, warningNews, cancels } = last, hidden = frame.rightHidden === true;
  const cardTurn = (id: string | undefined, kept: CardTurn): CardTurn => {
    if (id == null) return null;
    const level = levels.get(id) ?? -1, next = turn(kept?.id === id && level <= kept.level ? kept : null, frame.innerPageCount[id] ?? 0);
    return next == null ? null : { ...next, id, level };
  };
  // 印の在る列を送ったら、待っている警報をすぐ替わる物に戻す。行き先は、次に描く画面の割りから settleWarnings が決める（P4-RYD-D-CANCEL-THEN-NEWS）
  const right = columnTurn(last.right, frame.pageCount.right, null, hidden), toWait = last.right?.toWait === true, sent = toWait && right != null && right.page > 0;
  return { ...leftTurn(last, frame), right: toWait && right?.page === 0 ? { ...right, toWait } : right, eew: cardTurn(pagedEew(frame), last.eew), tsunami: cardTurn(Object.keys(frame.innerPageCount).find((id) => id.startsWith("tsunami:")), back ? null : last.tsunami), ...(cancels == null ? {} : { cancels }),
    // 据え置く組は、明るさの残りも数えない（P4-WNA-AC03 (4)）
    ...(warningNews == null ? {} : { warningNews: hidden ? warningNews : { ...warningNews, wait: sent ? warningNews.wait.map((item) => ({ ...item, due: true })) : warningNews.wait, lit: warningNews.lit.flatMap((item) => (frame.rowPages[item.id] == null ? [item] : faded([item]))) } }),
    // 1 ページ目へ戻したら、そこまでの新着は、明るい途中の区域も順番待ち（P4-TSA-AC05 (3)）。描画より先にこの処理が動いても、描画が先の時（settleTsunami）と同じにする
    ...(tsunamiNews == null ? {} : { tsunamiNews: back ? { ...tsunamiNews, lit: [], wait: queued(tsunamiNews) } : { ...tsunamiNews, lit: faded(tsunamiNews.lit) } }) };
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
  // 「新着あり」を押した列が止まっているかは、番号と同じに、描いてある画面のその列で決める（P4-SC3-AC06 (1)、P4-SC2-AC05 (5)、P4-WNA-AC06 (6)）
  const held = press.column === "left" ? frame.resumeLeft != null : mark.stopped != null;
  const pressed: ColumnTurn = press.kind === "next" ? { page: (mark.page + 1) % mark.pages, seconds: -1, stopped: -1 } : { page: mark.page, seconds: -1, stopped: press.kind === "arrived" && held ? -1 : null };
  // 押してページを離れたら、明るさはそこで終わる（P4-WNA-AC05 (2)）。番号は必ず替わるので、ここで外す。「再開」「新着あり」は、替わるかが描く時に決まるので settleWarnings が外す
  return { ...last, [press.column]: pressed, ...(press.column === "left" && last.news != null ? { news: { ...last.news, cut: null } } : {}),
    ...(press.column === "right" && press.kind === "next" && last.warningNews != null ? { warningNews: { ...last.warningNews, lit: [] } } : {}) };
}

// ---- 左の列の新着（P4-SCENE-003）。どれも、行の id とページの突き合わせは frame の rowPages で、行の数に比例 ----

// 新着の行が入る「地震 24時間」のカード。無ければ undefined
const newsCard = (frame: ShellArranged): ShellFrame["cards"][number] | undefined => frame.cards.find((card) => card.column === "left" && card.rows.some((row) => row.id != null && Object.hasOwn(frame.rowPages, row.id)));
const drawnPage = (last: PageState, frame: ShellArranged): number => Math.min(last.left?.page ?? 0, frame.pageCount.left - 1);

function leftTurn(last: PageState, frame: ShellFrame): Pick<PageState, "left" | "news"> {
  const { news } = last, cut = news?.cut ?? null, left = columnTurn(last.left, frame.pageCount.left, cut == null || cut.passed ? null : cut.page);
  if (news == null) return { left };
  const passed = last.left != null && last.left.seconds > 0 && left?.seconds === 0;
  return { left, news: { ...news,
    lit: faded(news.lit), cut: cut == null || left == null ? null : { ...cut, passed: cut.passed || passed } } };
}

// 値を 1 つ採った後の状態。描く前に続けて届いた値は、ここで合わさる（P4-SC3-AC01 (6)）
// key は新着の相手。津波と警報は、やめた区域・組を明るい行からも外す（残すと、後で順番待ちへ戻る。P4-TSA-AC06 (2)）
function arrivePages(last: PageState, { fresh, gone }: Arrived, key: "news" | "tsunamiNews" | "warningNews" = "news"): PageState {
  const kept = last[key];
  if (fresh.length === 0 && (kept == null || gone.length === 0)) return last; // 受信ごとに新着の元の数だけ呼ばれるので、動かない時は並びを作り直さない
  const { wait, lit, cut } = kept ?? { wait: [], lit: [], cut: null }, ended = new Set(gone), out = new Set([...fresh, ...gone]), value = Math.max(0, ...wait.map((item) => item.value)) + 1;
  return { ...last, [key]: { wait: [...wait.filter((item) => !out.has(item.id)), ...fresh.map((id) => ({ id, value, due: true }))], lit: key === "news" ? lit : lit.filter((item) => !ended.has(item.id)), cut } };
}
// 通常の津波のカードが初めて出た（P4-TSA-AC02 (1)）。1 秒の処理は、処理と処理の間だけ消えたカードの番号を忘れないので、ここで忘れる。訓練・試験のカードの番号は残す
const firstTsunami = (last: PageState): PageState => ({ ...last, tsunamiNews: undefined, tsunami: last.tsunami?.id === TSUNAMI ? null : last.tsunami });

// 出すページ（page）の行を「出た」にして明るくし、stays の言う行だけを明るいまま残す。dark の間は「出た」にしない
function lightRows({ wait, lit }: News, pageOf: (id: string) => number | undefined, page: number, dark: boolean, stays: (id: string) => boolean): Pick<News, "wait" | "lit"> {
  const shown = dark ? [] : wait.filter((item) => pageOf(item.id) === page), again = new Set(shown.map((item) => item.id)), kept = lit.filter((item) => stays(item.id) && !again.has(item.id));
  return { wait: wait.filter((item) => !again.has(item.id)), lit: shown.length === 0 && kept.length === lit.length ? lit : [...kept, ...shown.map(({ id }) => ({ id, ticks: -1 }))] };
}

// 描く直前に、出すページと明るくする行を決める。next は last の番号で仮に組んだ画面、drawn は前に描いた画面。番号か明るい行が替わったら、呼ぶ側が組み直してから描くので、前のページは見えない（P4-SC3-AC03 (1)）。
// first は「再開」「新着あり」を押した列と自動に戻った列で、その場の描画だけが渡す（P4-SC3-AC06）。状態に残すと、描く前に届いた値や覆いの解除まで、押した時の決まりで扱ってしまう
function settlePages(last: PageState, drawn: ShellFrame | null, next: ShellArranged, first: readonly ShellColumn[], back = false, level = -1): PageState {
  const settled = settleTsunami(settleLeft(last, drawn, next, first.includes("left")), next, back, level), fresh = freshCancel(last, next);
  return { ...settleWarnings(fresh ? { ...settled, right: { page: 0, seconds: -1, stopped: null, toWait: true } } : settled, next, first.includes("right")), ...cancelsOf(last, next) };
}
function settleLeft(last: PageState, drawn: ShellFrame | null, next: ShellArranged, first: boolean): PageState {
  const { news } = last;
  if (news == null) return last;
  const count = next.pageCount.left, dark = newsCard(next)?.dimmed !== false, before = drawn == null ? undefined : newsCard(drawn), from = before == null ? null : before.mark?.page ?? 0;
  const pageOf = (id: string): number | undefined => next.rowPages[id];
  // 替える先になる新着。暗いか無いカードは替えない。止めた列は、押した時（first）だけ替える（P4-SC3-AC05 (1)・AC06・AC07 (1)(4)）
  const due = dark || (count > 1 && last.left?.stopped != null && !first) ? [] : news.wait.filter((item) => (first || item.due) && pageOf(item.id) != null), latest = Math.max(...due.map((item) => item.value));
  const page = due.length === 0 ? drawnPage(last, next) : Math.min(...due.flatMap((item) => (first || item.value === latest ? pageOf(item.id) ?? [] : [])));
  const kept = news.cut == null ? (from == null || from === page ? null : { page: from, passed: false }) : { ...news.cut, passed: false };
  const cut = count < 2 || first ? null : due.length > 0 ? kept : news.cut?.passed === true ? null : news.cut;
  const { wait: left, lit } = lightRows(news, pageOf, page, dark, (id) => from === page && pageOf(id) === page);
  // due が残るのは、暗い間と、行が送るページに無い間だけ。出したほかのページの新着は、順番か押下で出る（P4-SC3-AC01 (4)・AC07 (2)）
  const wait = left.map((item) => ({ ...item, due: dark || pageOf(item.id) == null }));
  const after: News = { wait, lit, cut };
  return { ...last, left: due.length > 0 && count > 1 ? { seconds: -1, stopped: null, ...(first ? last.left : null), page } : last.left, news: wait.length + after.lit.length === 0 && cut == null ? undefined : after };
}

const TSUNAMI = "tsunami:normal"; // 新着を持つカード
// back は 1 ページ目へ戻る前の印、level はいま描く値の段（tsunamiLevels）
function settleTsunami(last: PageState, next: ShellArranged, back: boolean, level: number): PageState {
  const { tsunamiNews: news } = last;
  if (news == null) return last;
  const turned = last.tsunami?.id === TSUNAMI ? last.tsunami : null, count = next.innerPageCount[TSUNAMI] ?? 0, hold = back || next.cards.find((card) => card.id === TSUNAMI)?.dimmed !== false;
  const pageOf = (id: string): number | undefined => next.rowPages[id];
  const due = hold ? [] : news.wait.flatMap((item) => (item.due ? pageOf(item.id) ?? [] : [])), page = due.length > 0 ? Math.min(...due) : Math.min(turned?.page ?? 0, Math.max(count - 1, 0));
  const { wait, lit } = lightRows(news, pageOf, page, hold, (id) => !hold && pageOf(id) === page), on = new Set([...wait, ...lit].map(({ id }) => id));
  // 明るさが終わる前にページから外れた区域は、順番待ちへ戻す（P4-TSA-D-PUSHED）。描けた後に残った新着も順番待ちで、後から行き先にならない（P4-TSA-D-UNSEEN）
  const waiting = [...wait.map((item) => ({ ...item, due: hold && item.due })), ...news.lit.filter(({ id }) => !on.has(id)).map(({ id }) => ({ id, value: 0, due: false }))];
  // 替えた時は、段を見た事にして 1 ページ目へ戻さない（P4-TSA-D-LEVEL）
  const tsunami = due.length > 0 && count > 1 ? { id: TSUNAMI, page, seconds: -1, level } : last.tsunami;
  return { ...last, tsunami, tsunamiNews: waiting.length + lit.length === 0 ? undefined : { wait: waiting, lit, cut: null } };
}

// ---- 右の列の警報の新着（P4-WARNING-ARRIVE-001）。rowPages に無い組は据え置く（P4-WNA-D-FREEZE）----
// 1 ページ目だけに出る取消のカードが新しく下り、すぐ替わる警報の新着が無いか（P4-RYD-AC02 (5)、P4-RYD-D-NEWS-FIRST）。止めた列は替えない
const freshCancel = ({ cancels, right, warningNews }: PageState, { lowered, rightHidden, rowPages }: ShellArranged): boolean => rightHidden !== true && right?.stopped == null && warningNews?.wait.some(({ id, due }) => due && rowPages[id] != null) !== true && lowered?.once === true && lowered.ids.some((id) => cancels?.includes(id) !== true);
// 見えない間は足さず、手前へ戻ったカードだけを忘れる。次に見えた時と、もう 1 度下りた時に、新しいと見るため
const cancelsOf = ({ cancels = [] }: PageState, { lowered, rightHidden }: ShellArranged): Pick<PageState, "cancels"> => { const ids = (lowered?.ids ?? []).filter((id) => rightHidden !== true || cancels.includes(id)); return ids.length === 0 ? { cancels: undefined } : { cancels: ids }; };
const rightPage = (last: PageState, { pageCount }: ShellArranged): number => Math.min(last.right?.page ?? 0, pageCount.right - 1);
function settleWarnings(last: PageState, next: ShellArranged, first: boolean): PageState {
  const { warningNews: news, right } = last;
  if (news == null || next.rightHidden === true) return last;
  const pageOf = (id: string): number | undefined => next.rowPages[id], count = next.pageCount.right, held = count > 1 && right?.stopped != null;
  // 止めた列は、押した時（first）だけ替える。押した時は、順番待ちも行き先にする（P4-WNA-AC04 (1)・AC06 (1)(3)(4)）
  const due = held && !first ? [] : news.wait.flatMap((item) => (first || item.due ? pageOf(item.id) ?? [] : [])), page = due.length > 0 ? Math.min(...due) : rightPage(last, next);
  const stays = (id: string): boolean => (pageOf(id) ?? page) === page;
  const shown = first && page !== rightPage(last, next) ? news.lit.filter(({ id }) => stays(id)) : news.lit;
  const { wait, lit } = lightRows({ ...news, lit: shown }, pageOf, page, false, stays), on = new Set([...wait, ...lit].map(({ id }) => id));
  // 止めた列の残りは行き先の候補のまま。見えない間に 10 分で戻ると、次に見えた時に替わる（P4-WNA-AC07 (2)）
  const waiting = [...wait.map((item) => (held || pageOf(item.id) == null ? item : { ...item, due: false })), ...shown.filter(({ id }) => !on.has(id)).map(({ id }) => ({ id, value: 0, due: false }))];
  const after: News = { wait: waiting, lit, cut: null };
  return { ...last, right: due.length > 0 && count > 1 ? { page, seconds: -1, stopped: right?.stopped ?? null } : right, warningNews: waiting.length + lit.length === 0 ? undefined : after };
}
// 右の列の「新着あり」。据え置く組は、行が無くても数える（P4-WNA-AC06 (2)）
const unseenWarnings = (last: PageState, frame: ShellArranged): boolean => frame.rightHidden !== true && (last.warningNews?.wait.some(({ id }) => frame.rowPages[id] !== rightPage(last, frame)) ?? false);

// 出ているページのほかに、まだ出ていない新着の行が在るか（P4-SC3-AC05 (1)）
const unseen = (last: PageState, frame: ShellArranged): boolean => last.news?.wait.some(({ id }) => (frame.rowPages[id] ?? drawnPage(last, frame)) !== drawnPage(last, frame)) ?? false;

// その場で描く列（P4-SC3-AC06 (3)、P4-WNA-AC06 (6)）: 「再開」「新着あり」を押した列と、10 分で自動に戻った列。無ければ空
const jumps = (press: PagePress): readonly ShellColumn[] => (press.kind === "resume" || press.kind === "arrived" ? [press.column] : []);
const returned = (before: PageState, after: PageState): readonly ShellColumn[] => (["left", "right"] as const).filter((column) => before[column]?.stopped != null && after[column]?.stopped === null);

export { arrivePages, firstTsunami, jumps, nextPages, onStations, pressPages, returned, settlePages, stationsMoved, unseen, unseenWarnings };
export type { PagePress, PageState };
