import type { DisplayWireSnapshot, EewCardLetter, WireDetailRequest, WireDetailResponse } from "./p4-display-wire.types";
import type { ShellAreaLayer, ShellPart } from "./p4-shell-types.types"; import type { AreaAnchorTable, AreaShapeLayer } from "./p4-gis-assets.types"; import type { MapDisplayScale } from "./p4-map.types"; import type { TsunamiStation } from "./p3-tsunami-unit.types";

// P4-DISPLAY-SHELL-001（S0）: 新しい画面（reconstruction/src/display/screen/）の骨組みの公開の型。
// 座標と大きさは、カードと時計と件数の箱が、表示スケールで縮める前の px（描く時に k 倍。P4-DISPLAY-SCALE-001）、地図と上の中央の行の左の端が 1920×1080 の画面の px（DS-SCREEN-01。ほかの大きさの画面は全体ごと縮める）。中身を DOM で測らない（D-AC06）。
// 値の出どころと決まりは表 p4-display-shell-tables.md。

export type ShellRect = Readonly<{ x: number; y: number; w: number; h: number }>;
export type ShellColumn = "left" | "right";

// 字の 1 区切り。text は wire の字のまま text node でだけ入れる（P2-A9-AC08）。token は tokens.ts の固定表の鍵で、class へは表で写す。
export type ShellText = Readonly<{ kind: "text"; text: string; token: string | null; id?: string }>; // id は津波の区域の名前と到達の字だけが持つ（P4-TSA-AC06 (1)）
// 割りの単位（DS-PAGE-13）。height はカードが宣言した高さ。continuation は、この行からページが始まるときに前へ出し直す行（府県の見出しと種別の組など）。
// token は行の class（見出しの行・行の区切り）を字と同じ固定表で引く鍵で、null なら付けない。id は本文の行（forms の body・inner の各ページ・opened.rows）が表す対象の id で、head・continuation・飾りの行は null、1 つの形の body・1 つの inner の全部のページ・opened.rows の中で null でない id は重ならない（字はカードの契約が作る、P4-ST-D-ROW-ID）。
export type ShellRow = Readonly<{ id: string | null; height: number; token: string | null; texts: readonly ShellPart[]; continuation: readonly ShellRow[]; arrival?: Readonly<{ set: string; groups: readonly string[] }> }>; // arrival は気象と土砂災害の警報の本文の行と、川のカードの名前の下の行だけが持つ（P4-WNA-AC05 (1)、P4-RVA-AC03 (2)）。groups はこの行に名前の在る新着の組、set は同じ種別の並び（川は、同じ府県の並び）の行に共通の字

// カードの形 1 つ。形は順に試し、条件に合う最初の形を使う（今日の地震の形の順 DS-QROW-18 を受ける）。
// maxPages はページの数の上限（null は上限なし）。minBodyRows は最後を除く全部のページに入る本文の行の数の下限で、本文のある形は 1 以上（AC05 (7)(i)）。形を選ぶカードは左の列の 1 枚と、右の列の、本文が無く take が最後の 1 枚だけ（AC05 (7)(h)、P4-WCD-AC04 (6)）。firstPage は、列の 1 ページ目にだけ head の下に足す行（省ける。本文の無い形だけ。P4-EEW-CANCEL-CARD-001 の AC03）。keepPages は、本文を出す先頭からのページの数（1 以上の整数。省けば全部。越えた行はどのページにも出さない。左の列の、形を選ぶカードだけ。P4-QUAKE-CARD-001 の AC06）。
export type ShellCardForm = Readonly<{ head: readonly ShellRow[]; body: readonly ShellRow[]; maxPages: number | null; minBodyRows: number; firstPage?: readonly ShellRow[]; keepPages?: number }>;
// 登録したカードが返す 1 枚。place は列の上下の順（DS-LAYOUT-25）、take は高さを先に取る順（DS-PAGE-07、P4-CARD-HEIGHT-001 の AC02）。
// slot は最上層の緊急地震速報の場所の列と段の番号（右の列の段 0〜2 が 0〜2、左の列の段 0〜2 が 3〜5。P4-EEW2-AC04 (1)）で、null なら中間の層で列に入る。report が在って slot が null の物は、列へ下ろした取消のカード（P4-EEW-CANCEL-CARD-001）。
// report は緊急地震速報のカードの報の区分（ほかのカードは null、P4-EEW2-AC07 (1)）、cancelHeight は取消のカードの中身の高さ（px。取消でないカードとほかのカードは null、AC04 (1)）。
// mayHide は、どの形も入らないときに出さなくてよいカード（今日の地震だけ、DS-QROW-18）。
// opened は押して開けるカード（今日の地震、DS-LAYER-08）だけが返す、開いたときの矩形と行（矩形の決め方は DS-OPEN-65、C0）。その列で place がいちばん後ろ（AC05 (7)(g)）。 token はカードの枠の class の鍵（字と同じ固定表）。inner はカードの中のページごとの行で、緊急地震速報の場所と、開いたカードと、列の中の押して開けないカード（P4-TSUNAMI-CARD-001）を描くときに、番号のページを forms・opened.rows の代わりに描く。ページが無ければ null、番号は S1 が持つ（P4-ST-D-INNER）。coveredName は、覆われて暗い間に縦書きの箱に出す名前（省ける。空でない字。省けば箱を出さない。slot の無いカードだけに効く。P4-COVERED-NAME-001・P4-RIGHT-NAME-BOX-001）。staysRaised は、手前へ上げた後にもう 1 回押しても下げない印（省ける。省けば緊急地震速報のカードが手前へ戻る。P4-RAISE-AGAIN-001）。
export type ShellEewReport = "forecast" | "warning" | "cancel";
export type ShellCard = Readonly<{
  id: string; column: ShellColumn; place: number; take: number; slot: number | null; mayHide: boolean; token: string | null; inner: readonly [readonly ShellRow[], ...(readonly ShellRow[])[]] | null;
  report: ShellEewReport | null; cancelHeight: number | null;
  forms: readonly ShellCardForm[]; opened: Readonly<{ rect: ShellRect; rows: readonly ShellRow[] }> | null; coveredName?: string; staysRaised?: boolean; homeLevel?: number; lastForms?: readonly ShellCardForm[]; // lastForms は、forms のどれも入らず、列へ下ろした取消のカードを 1 ページ目だけにしても入らない時に、forms の代わりに見る形（省ける。右の列の mayHide のカードだけ。P4-WCD-AC04 (4)）。homeLevel は緊急地震速報のカードの「設定した地域」の欄の札の段（0〜9、「以上」は下の段）。段が無い時（地域の設定が無い・欄が無い・札が「−」か「不明」・取消）は付けない（P4-EHR-AC05、P4-EHR-D-LEVEL）
}>;
// カードの契約が cards.ts に 1 行で登録する関数（計画:227）。stations は画面が取った観測点の表で、津波のカードだけが読む（省ける。P4-TSUNAMI-STATIONS-001）。分野の包みは要約・取得待ちのまま渡す。カードを 1 枚ずつ作る関数の並びを返し、1 枚の例外で同じ登録のほかのカードを止めない（P4-SCF-AC02）。
// room は左の列に残る高さで、津波のカード（省けば下の限りの高さ。P4-CARD-HEIGHT-001）と、設定した地域のカード（省けば縮めない。P4-HAC-AC04）が読む。
// floor を渡すと、地震 24時間に残す分を、残りが floor に届くまで譲る（P4-CHT-D-FLOOR）。
export type ShellCardSource = (snapshot: DisplayWireSnapshot, nowMs: number, stations?: ShellStations, room?: (floor?: number) => number) => readonly (() => ShellCard)[];
// 登録の 1 行。max はその関数が返すカードの最大の枚数（列のカードの数の上限 K は max の和、P4-DS-D-CARD-BOUND）。title は作れなかった時の 1 行に出す、利用者に見せる情報の名前。名前が違う情報は登録を分ける（P4-SCF-D-TITLE）。
export type ShellCardEntry = Readonly<{ source: ShellCardSource; max: number; title: string }>;

// 列の割りの結果。mark はページの表示（2 ページ以上の列だけ）。右の列は cardId のカードの最後の行として、カードの下端に置く（表 §4.4 の c）。
export type ShellCardSlice = Readonly<{ id: string; rect: ShellRect; form: number; rows: readonly ShellRow[] }>;
export type ShellPageMark = Readonly<{ cardId: string; page: number; pages: number }>;
export type ShellColumnPage = Readonly<{ cards: readonly ShellCardSlice[]; mark: ShellPageMark | null }>;
export type ShellColumnPages = Readonly<{ pages: readonly ShellColumnPage[] }>;

export type ShellTop = Readonly<{ id: string; rect: ShellRect }>;
export type ShellMiddle = Readonly<{ id: string; column: ShellColumn; rect: ShellRect }>;
// eew は緊急地震速報のカードの場所（場所の番号の順）、open は開いたカード（左の列の x の中で、緊急地震速報の場所と上がったカードに重ならない、DS-LAYER-23）、raised は上がったカードの id、middle は列のカードの割りの位置。
export type ShellLayerInput = Readonly<{ eew: readonly ShellMiddle[]; open: ShellTop | null; raised: readonly string[]; middle: readonly ShellMiddle[] }>;
// dimmed は暗い、shifted は中央寄りへ 96px ずらした（rect はずらした後）。under は下がった緊急地震速報のカードを下げた上がったカードの id（ほかは空）。column は押した相手の列を reduceShell が知るための列（開いたカードは "left"、P4-DS2-D-COLUMN-OF）。
export type ShellPlacement = Readonly<{ id: string; layer: "top" | "middle"; rect: ShellRect; dimmed: boolean; shifted: boolean; under: readonly string[]; column: ShellColumn }>;
// top は前から奥、middle は奥から手前（列のカード、その手前に下がった緊急地震速報のカード）の描く順。
// cover は最上層のカードの矩形で、中間の層はこの中を描かない。
export type ShellLayerResult = Readonly<{ top: readonly ShellPlacement[]; middle: readonly ShellPlacement[]; cover: readonly ShellRect[] }>;

// 押したことで変わる状態。raised は左の列の上がったカードの id（DS-LAYER-06・15）、rightRaised は右の列のカードを全部上げているか（ページが送られても保つ、DS-LAYER-41・42）、rightCards は最後に見た右の列のカードがあるか（P4-DS2-D-EMPTY-SYNC）、eew は最後に見た緊急地震速報のカードの id の組（DS-LAYER-21）。
// 下がった緊急地震速報のカードは状態に持たず導く（左の列の場所は上がったカードに重なるもの、右の列の場所は右の列が上がっていれば全部、P4-DS2-D-FALL-ON-PAGE）。
// report は eew と同じ順の今の報の区分（P4-EEW2-AC07 (1)）。base は押下で下げた緊急地震速報のカードの下げた時の報か、受信で新しく下がったカードの前に出す判定に使う値（受ける前の報、sync の before。取消なら予報、P4-EFR-AC01 (1)）。覆う物は持たず、受けた時に組んだ frame の under から読む。
// 基準は sync で運ばず、ここだけが持つ（P4-EEW2-D-BASE-IN-SHELL）。
export type ShellBase = Readonly<{ id: string; report: ShellEewReport; homeLevel?: number }>; // homeLevel は report と同じ報の、設定した地域の段。段なしなら付けない（P4-EHR-AC05 (2)(5)）
export type ShellState = Readonly<{ open: boolean; raised: readonly string[]; rightRaised: boolean; rightCards: boolean; eew: readonly string[]; report: readonly (ShellEewReport | null)[];
  base: readonly ShellBase[]; homeLevels?: readonly (number | null)[] }>; // homeLevels は eew と同じ順の、設定した地域の段（段なしは null）。どのカードにも段が無い時は付けない
// reduceShell の事象。press はその時の frame と押した点（その frame の表示スケールで縮める前の座標。相手は点に描かれた一番手前の面）。
// sync は snapshot を採るたびに当てる、緊急地震速報のカードの id の組（slot の順。4 件目からは左の列。列へ下ろした取消のカード〔slot は null〕も、届いた列と段の順で入る、P4-EEW-CANCEL-CARD-001）と、開けるカードがあるか、slot の無い右の列のカードがあるか（取消のカードを下ろしている間は偽、P4-CCD-D-RAISED。P4-DS2-D-NEW-RIGHT。shellSync が screenFrame と同じ集め方で作る）。report は eew と同じ順の今の報の区分（P4-EEW2-AC07 (1)）。
// left は集めた全部の slot の無い左の列のカードの id（消えたカードの id を raised から外す。S4 の「状態から消すのは E0」）。
// frame はこの state で組んだ frame（受けた時の receiveShell だけが渡し、ほかは null）。戻す判定と基準の外しは frame の under から読む（P4-EEW2-AC07 (3)(6)(7)）
export type ShellEvent = Readonly<{ kind: "press"; frame: ShellFrame; x: number; y: number; name?: string }> // name は、押した点でいちばん手前に在る物が縦書きの名前の箱の時だけの、その箱のカードの id（P4-RNB-D-PRESS）
  | Readonly<{ kind: "sync"; eew: readonly string[]; report: readonly (ShellEewReport | null)[]; left: readonly string[]; openable: boolean; rightCards: boolean; frame: ShellFrame | null; before?: readonly (ShellEewReport | null)[]; homeLevels?: readonly (number | null)[]; homeLevelsBefore?: readonly (number | null)[] }>; // before と homeLevelsBefore は受ける前の ShellState の report と homeLevels（frame と一緒に receiveShell だけが渡す）。homeLevels は report と同じ順の、設定した地域の段

export type ShellDomainKey = keyof DisplayWireSnapshot["current"];
// 開いている詳細 1 件（D02）。refetch は対象分野の内容版か stream が変わったか、対象分野の unit が新しい snapshot に無いか、応答が 409 versionChanged だった。
// streamId は要求した時の stream。応答はこの object がまだ今の詳細で、stream が今と同じときだけ採る。
// ready・refetch・failed は detailAnswered が answer から決める（表 §2.3、AC03 (5)）。理由は main.ts が log に残す（足すのは最初に詳細を開くカードの契約〔C0・C1〕）。
export type ShellDetail = Readonly<{ request: WireDetailRequest; streamId: string; status: "loading" | "ready" | "refetch" | "failed"; response: WireDetailResponse | null }>;
// detailAnswered に渡す answer。failed への変換は main.ts だけが行う（足すのは最初に詳細を開くカードの契約〔C0・C1〕。表 §2.3。WireDetailResponse に responseTooLarge が無い、表 §11）。
export type ShellDetailAnswer = WireDetailResponse | Readonly<{ kind: "failed"; reason: string }>;
// changed は直前の snapshot から contentRevision が変わった分野（stream が変われば全部）。
export type ShellClientState = Readonly<{ snapshot: DisplayWireSnapshot | null; unsupported: boolean; changed: readonly ShellDomainKey[]; detail: ShellDetail | null }>;

// 地図の塗りの役目と印（M0 が埋める。S0 は空を返す、Q-PWT3-ROWS-FN）。
export type ShellMapPaint = Readonly<{ layer: ShellAreaLayer; code: string; token: string; label: Readonly<{ text: string; x: number; y: number; token: string }> | null; hatch: boolean; int7Edge: "inside" | "outside" | null }>; // P4-MAP-AC07: label は区域の字（x・y は 1920×1080 の画面の px で字の箱の中心、token は字の色）、hatch は網掛け、int7Edge は震度 7 の枠
export type ShellMapMark = Readonly<{ id: string; lat: number; lon: number; token: string; kind: "eewEpicenter"; letter: EewCardLetter | null; label: Readonly<{ text: string; x: number; y: number; training: boolean }> | null }>; // P4-MAP-AC07: token は × 印の芯、label は名札（x・y は画面の px で名札の箱の中心、training は札「訓練」）
// 描く 1 枚。frame の cards は最上層（前から奥、開いたカードは先頭）、続けて中間の層（奥から手前）の順。openable は押して開けるカード。
// under は下がった緊急地震速報のカードだけが持つ、そのカードを下げた上がったカードの id（ほかは空）。column は placement の列（P4-DS2-D-COLUMN-OF）。
// mark はそのカードに描くページの表示（text は「2/4」の字、at は見出しの行か、カードの下端の最後の行か。DS-PAGE-11、DS-QROW-21）。stopped は右の列を止めている間の「停止中」、resume は「再開」で、出さない間は null（P4-SC2-AC03 (1)。左の列は見出しの件数の字を替えるので、いつも null）。 nameBox は覆われて暗いカードの縦書きの名前の箱で、無ければ null。rect は縮める前の px、texts は名前を縦の並びで区切った字（つなぐと coveredName。横に並べる 2 桁の数字だけが token を持つ。P4-COVERED-NAME-001）。staysRaised はカードが渡した印。
export type ShellDrawMark = Readonly<{ text: string; page: number; pages: number; at: "head" | "last"; stopped: string | null; resume: string | null; arrived?: string }>; // arrived は右の列の「新着あり」で、出さない間は無い（P4-WNA-AC06 (2)）
export type ShellDrawCard = Readonly<{
  id: string; layer: "top" | "middle"; rect: ShellRect; dimmed: boolean; shifted: boolean; openable: boolean; under: readonly string[]; rows: readonly ShellRow[]; token: string | null;
  mark: ShellDrawMark | null; column: ShellColumn; nameBox?: Readonly<{ texts: readonly ShellText[]; rect: ShellRect }> | null; staysRaised?: boolean;
}>;
export type ShellFrameInput = Readonly<{ state: ShellClientState; nowMs: number; page: Readonly<Record<ShellColumn, number>>; stopped: Readonly<Record<ShellColumn, boolean>>; innerPage: Readonly<Partial<Record<string, number>>>; shell: ShellState; silent: boolean; map: ShellMapShapes | null; tsunamiLines: boolean | null; stations?: ShellStations; arrived?: boolean; lit?: readonly string[]; arrivedRight?: boolean; panel?: boolean }>; // arrivedRight は右の列に「新着あり」を出す印、panel は設定の枠が開いている印（P4-WNA-AC06・AC07）。arrived は左の列に「新着あり」を出す印、lit は明るい行の id と警報の新着の組（どちらも省けば無し。P4-SC3-AC04・AC05）。 stations は観測点の表（省けば一覧の無いカード。P4-TSS-AC04 (3)）。stopped は手で止めた列の印（P4-SC2-AC01）。tsunamiLines は津波予報区の線の file が読めたか。区切りの前は null（P4-TSL-AC04 (5)(6)）。silent は 45 秒なにも届いていない印（P4-SR-AC01 (7)）。map は地図の形の組で、区切り（P4-MRT-AC01 (3)）の前は null（P4-EMAP-AC05 (1)）
// DOM はこの値だけを描く（Q-PWT3-ROWS-FN）。status は上の中央の状態の行で、上からの順（P4-SN-AC02・AC03）。token は面と字の色の鍵、height は行の高さ、texts は折った行ごとに 1 つ（P4-SN-AC04）。津波の線を引けない時の行は、作れなかったカードの行のすぐ下（P4-TSL-AC04）。分野の行の texts は、状態の字 1 つと、名前の段ごとの字を持つ束 1 つ（P4-DR-AC02・AC03）。shell はこの frame を組んだ時の ShellState（押下はこれが今の状態と同じ object のときだけ効く、DS-LAYER-23 の R2）。
export type ShellFrame = Readonly<{
  shell: ShellState; scale: MapDisplayScale; statusLeft: number | null; // scale はこの frame を組んだ表示スケール（描く側と、押した点を読む側はこの値だけを使う、P4-DSC-AC02 (4)）。statusLeft は上の中央の行を左へ寄せる時の左の端（画面の px）で、中央に置く時は null（P4-DSC-AC03 (10)）。clock・cards・cover・more・resumeLeft・opened と status の行の高さは縮める前の px、map・marks は画面の px
  clock: Readonly<{ rect: ShellRect; date: string; time: string; sec: string }>; status: readonly ShellRow[];
  // rowPages は左の列の本文の行の id と、その行のあるページ（0 から。送らないページの行は無い。P4-SC3-AC01）と、津波のカードの区域の id と、その区域の始まる、カードの中のページ（P4-TSA-AC03）と、比べられる警報の組と、名前の在る右の列のページ（P4-WNA-AC03 (1)(4)）。eew は frame に置いた緊急地震速報のカードの id（slot の順、6 まで。列へ下ろした取消のカード〔slot は null〕も、届いた列と段の順で入る、P4-EEW-CANCEL-CARD-001。作れなかったカードは入らない、P4-SCF-AC02）。
  // stationsFrom は津波のカードの観測点のページの始まりの番号（0 から）で、この画面の割りの物。一覧が無ければ null（P4-TSS-AC03 (4)、P4-CARD-HEIGHT-001 の D-STATIONS-FROM）
  cards: readonly ShellDrawCard[]; cover: readonly ShellRect[]; pageCount: Readonly<Record<ShellColumn, number>>; rowPages: Readonly<Partial<Record<string, number>>>; innerPageCount: Readonly<Partial<Record<string, number>>>; stationsFrom: number | null; eew: readonly string[]; rightHidden?: boolean; // rightHidden は右の列が見えていない印（P4-WNA-D-HIDDEN）。省けば見えている
  map: readonly ShellMapPaint[]; marks: readonly ShellMapMark[]; mapTitle: string | null; // map は予測震度の塗りと、津波の線（layer が tsunamiArea。線の file が読めた間だけ、P4-TSL-AC01）。P4-MAP-AC07: 札「予測震度」（無ければ null）
  // 件数の箱（「緊急地震速報 ほか N 件」、DS-LAYOUT-31）。カードが 6 枚（作れなかったカードを含む）で 1 枚以上が出て、omitted が 1 以上の間だけ、ほかは null。N は omitted に作れなかった枚数を足した数（P4-EEW2-AC08 (2)、P4-SCF-AC02 (3)）
  more: Readonly<{ text: string; rect: ShellRect }> | null;
  // 「地震の送りを再開」のボタン。左の列を止めている間だけ（P4-SC2-AC03 (3)）。x・y は左端と上端で、幅は字に従う
  resumeLeft: Readonly<{ text: string; x: number; y: number }> | null; gear: ShellRect | null; // gear は設定を開く歯車（縮める前の px）。緊急地震速報のカードが届いている間と、読める値が無い間は null（P4-SET-AC04 (1)(3)）
  // 開けるカードを開いた時の矩形（無ければ null）。開く押下で、開いたカードに覆われて新しく下がるカードだけの基準を採る（P4-EEW2-AC07 (2)）
  opened: ShellRect | null;
  // cardSourceOverMax は source が max を越えて返したとき（越えるのは source の実装の誤り。前から max 枚を使う、P4-DS-D-CARD-BOUND）。
  // cardThrew と cardInvalid は作れなかったカード（P4-SCF-AC05）。index はその登録の中の番目で、カードを並べる前に失敗した時は null。error は例外の中身、field は型に合わなかった欄の名前
  diagnostics: readonly (Readonly<{ reason: "cardSourceOverMax"; entry: number; returned: number; max: number }>
    | Readonly<{ reason: "cardThrew"; entry: number; index: number | null; error: unknown }> | Readonly<{ reason: "cardInvalid"; entry: number; index: number | null; field: string }> | Readonly<{ reason: "mapThrew"; error: unknown }>)[]; // mapThrew は緊急地震速報の地図の値を作れなかったとき（P4-EMAP-AC04 (3)(5)）
}>;
// 地図の値を作るのに要る形の組。areas は細分区域、anchors はその代表点、pref は陸の形（P4-EMAP-AC05 (1)(3)）。表示スケールは ShellFrame の scale だけが持つ
export type ShellMapShapes = Readonly<{ areas: AreaShapeLayer | null; anchors: AreaAnchorTable | null; pref: AreaShapeLayer | null }>; // 読めない file の所だけ null（P4-MRT-AC04 (6)）
// 観測の見出しの id ごとの、画面が取った観測点の表（P4-TSS-AC03 (1)）。見出しが「まだ無い」の間は項が無い。ready は 1 つの版の全部のページで、omitted は応答の上限で届かなかった地点の数。failed は「取れない」
export type ShellStationTable = Readonly<{ kind: "ready"; rev: string; stations: readonly TsunamiStation[]; omitted: number }> | Readonly<{ kind: "failed" }>;
export type ShellStations = ReadonlyMap<string, ShellStationTable>;
