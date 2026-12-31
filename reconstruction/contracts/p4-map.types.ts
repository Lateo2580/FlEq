import type { DisplayPaint, EewCardLetter } from "./p4-display-wire.types";
import type { ShellMapMark, ShellMapPaint } from "./p4-display-shell.types";

// P4-MAP-001（M0 発注 1）: 全体図の海・陸・県境・海岸の線と、緊急地震速報の予測の地図の部品の公開の型。
// 値をつなぐ所（wire の eew から MapForecastInput を作り、frame の map・marks・mapTitle へ入れる所）は P4-EEW-MAP-001（表 p4-map-tables.md §1）。

// 表示スケール（DS-SCALE-05 の 6 段）。設定 displayScale の値が host.scale で届き、画面は ShellFrame の scale で使う（P4-DISPLAY-SCALE-001）。欄が無い時は 100。
export type MapDisplayScale = 100 | 90 | 80 | 70 | 60 | 50;

// mainProjection で写した viewBox の座標から画面の px へ: x' = scale·x + tx、y' = scale·y + ty。
export type MapView = Readonly<{ scale: number; tx: number; ty: number }>;

// 予測の地図の × 印・名札の入力の報 1 件（wire の EewCard の 1 枚から P4-EEW-MAP-001 が作る。試験の報は入れない、DS-MAP-86）。
// detectOnly は最大予測震度のみの報、assumed は仮定震源要素の報（2 つは同時に真になりうる、DS-MAP-64）。
// training は訓練の報（× 印の芯を ink-muted にし、名札に札「訓練」を付ける、DS-MAP-76）。
// id は wire のカードの operation と eventId を "<operation>/<eventId>" に並べた字で、出力の ShellMapMark.id にそのまま写す（運用区分が違えば同じ EventID でも別の id）。
// epi は震央の経緯度（無ければ null）。name は名札の字（無ければ null）。
export type MapForecastReport = Readonly<{
  id: string; letter: EewCardLetter; detectOnly: boolean; assumed: boolean; training: boolean;
  epi: Readonly<{ lat: number; lon: number }> | null; name: string | null;
}>;

// 予測の地図の入力。塗りと、× 印・名札の 2 つに分ける。
// paints は配送済みの wire の合成（EewWire.composites の通常の 1 枚）の細分区域（forecastLocalE）の [コード, 段]（段の番号は DisplayLevel と同じ）。
// reports は今出ている緊急地震速報のカードの報（訓練の報を含み、試験の報を除く。取消のカードの報は epi が null で合成に区域が無く、入れても何も出ない、DS-MAP-85）。
// cards は画面に出ている緊急地震速報のカードの枚数（訓練・試験と最大予測震度のみの報のカードも数える）。× 印の芯の色は cards で決める（DS-MAP-17）。
// columnEdges は名札を収める左右の端の x（left は左の列のカードの右端、right は右の列のカードの左端で、警報のカードがずれている間はずれたカードの左端、画面の px。DS-MAP-90 の仮の形）。
// 表示スケール 70%・60%・50% は view が同じ値になるので、無いと名札を寄せる端を決められない（AC05 (2)）。
export type MapForecastInput = Readonly<{
  paints: readonly DisplayPaint[]; cards: number; reports: readonly MapForecastReport[];
  columnEdges: Readonly<{ left: number; right: number }>;
}>;

// 予測の地図の出力。title は上の中央の札（map が空で、訓練でない報の × 印も無ければ null）。
// title が null でない間が、後の契約がほかの層を消す「予測震度を地図に出している間」（DS-MAP-60・75）。
export type MapForecastLayer = Readonly<{ map: readonly ShellMapPaint[]; marks: readonly ShellMapMark[]; title: string | null }>;

// 全部の表示種別×段の表の 1 行（表 §2 の 1 行と同じ欄）。
// status: paint は描く（token あり）、valueOnly は色の値だけ決まり token の名前が無い（描く契約が足す）、noPaint は塗らない、undecided は未決。
// token は paint のときだけ値を持つ。order（種別の中の順、数の大きい方が重い・手前）は、種別の中の順が決まっている行だけ値を持つ（status に依らない）。
// noPaint・undecided の行は token も order も null。question は未決の行の問いの ID（ほかは null）。
export type MapKindRow = Readonly<{
  no: number; kind: string; level: string; target: string;
  token: string | null; status: "paint" | "valueOnly" | "noPaint" | "undecided"; order: number | null; question: string | null;
}>;
