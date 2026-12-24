import type { BriefingCurrent, BriefingItem, BriefingKind, BriefingRecordRainCurrent, BriefingReportCurrent } from "../../../contracts/p3-briefing-unit.types";

// P4-BRIEFING-FORECAST-001: 記録の見える形。発生に隠れている予測の区域は記録に残し、見せる時に除く。unit と owner-runtime の一覧・詳細が
// 同じ形を使う（owner-runtime が briefing-unit を読むと循環するので、ここは型だけを読む）。

type Visible = Extract<BriefingReportCurrent, Readonly<{ effective: "active" }>> | Extract<BriefingRecordRainCurrent, Readonly<{ effective: "released" }>>;

// view に載りうるのは VPBS50 の active と VPOA50 の released だけ（I-U-B.view）。保留の印のある記録は見えない（P3-EF-AC02 (2)）。
// 発生に隠れているかは見ない（shownIn が見る）。
const shownKind = (value: BriefingCurrent | null): value is Visible => value?.effective === "active" || value?.effective === "released";
const visible = (value: BriefingCurrent | null): value is Visible => shownKind(value) && value.expiryPending !== true;
const predicted = (item: BriefingItem) => item.kind === "linearRainPredicted";

// ---- 索引（配列に結び付けた Map、I-U-B.computation） ----

// subject の位置と、区域の code（`${operation}|${code}`）ごとの「その区域の発生を持つ記録の位置」と「その区域の予測を持つ記録の位置」。
type Index = Readonly<{ subjects: ReadonlyMap<string, number>; observed: ReadonlyMap<string, readonly number[]>; predicted: ReadonlyMap<string, readonly number[]> }>;
const indexCache = new WeakMap<readonly BriefingCurrent[], Index>();
const codesOf = (items: readonly BriefingItem[], kind: BriefingKind) =>
  new Set(items.filter((item) => item.kind === kind).flatMap((item) => item.areas.map((area) => area.code)));
function indexOf(values: readonly BriefingCurrent[]): Index {
  let index = indexCache.get(values);
  if (index == null) {
    const subjects = new Map<string, number>(), observed = new Map<string, number[]>(), predictedAt = new Map<string, number[]>();
    values.forEach((item, at) => {
      subjects.set(item.subject, at);
      // 保留の印のある記録は見えないので、発生・予測に数えない。
      if (item.effective !== "active" || item.expiryPending === true) return;
      for (const [kind, positions] of [["linearRainObserved", observed], ["linearRainPredicted", predictedAt]] as const)
        for (const code of codesOf(item.items, kind)) {
          const key = `${item.operation}|${code}`;
          const list = positions.get(key);
          if (list == null) positions.set(key, [at]);
          else list.push(at);
        }
    });
    index = { subjects, observed, predicted: predictedAt };
    indexCache.set(values, index);
  }
  return index;
}
// 予測の item から covered な区域を除き、区域が 0 になった item を除く（P3-C12-REPLACE.common）。
function withoutAreas(items: readonly BriefingItem[], covered: (code: string) => boolean): readonly BriefingItem[] {
  let removed = false;
  const kept = items.flatMap((item) => {
    if (!predicted(item)) return [item];
    const areas = item.areas.filter((area) => !covered(area.code));
    if (areas.length === item.areas.length) return [item];
    removed = true;
    return areas.length === 0 ? [] : [{ ...item, areas }];
  });
  return removed ? kept : items;
}

// ---- 見える形 ----

// 表示の変化は参照で比べるので、同じ記録と同じ隠れた区域には同じ object を返す。
const formCache = new WeakMap<BriefingCurrent, Map<string, BriefingCurrent>>();
// values の中で見た item の形。隠れた区域が無ければ item そのもの、情報タグの区域が全部隠れた予測は null。values にまだ入っていない記録も渡せ、
// skip はその記録が置き換える前の版の位置（前の版の発生は数えない）。
function visibleForm(values: readonly BriefingCurrent[], item: BriefingCurrent, skip?: number): BriefingCurrent | null {
  if (item.effective !== "active" || item.expiryPending === true || !item.items.some(predicted)) return item;
  const { observed } = indexOf(values);
  const hidden = [...codesOf(item.items, "linearRainPredicted")].filter((code) => observed.get(`${item.operation}|${code}`)?.some((at) => at !== skip) === true);
  if (hidden.length === 0) return item;
  const items = withoutAreas(item.items, (code) => hidden.includes(code));
  if (items.length === 0) return null;
  let forms = formCache.get(item);
  if (forms == null) { forms = new Map(); formCache.set(item, forms); }
  const key = hidden.join();
  const form = forms.get(key) ?? { ...item, items };
  forms.set(key, form);
  return form;
}
function shownIn(values: readonly BriefingCurrent[], item: BriefingCurrent | null): Visible | null {
  const form = item == null ? null : visibleForm(values, item);
  return visible(form) ? form : null;
}
const shownCurrents = (values: readonly BriefingCurrent[]): readonly Visible[] => values.flatMap((item) => shownIn(values, item) ?? []);

export { codesOf, indexOf, predicted, shownCurrents, shownIn, shownKind, visible, visibleForm, withoutAreas };
export type { Visible };
