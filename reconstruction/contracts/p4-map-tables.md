# P4-MAP-001（M0 発注 1、地図）の表

契約は `reconstruction/contracts/p4-map.json`、型は `reconstruction/contracts/p4-map.types.ts`。
dab8d762（main 88d681ee に M0 の文書の下書きを当てた物）の行で引く。文書の行が動いたら «» を付け直す。

略記: DS = `docs/specs/reconstruction-display-design.md`、P0 = `docs/specs/reconstruction-p0-contracts.md`、計画 = `reconstruction/contracts/p4-order-plan.md`、E0 = `reconstruction/contracts/p4-eew-display.json`、wire の表 = `reconstruction/contracts/p4-display-wire-tables.md`。

## §1 発注 1 と、ほかの発注の境

M0 発注 1 は、入力を受けて地図に描く部品と、全部の表示種別×段の表（§2）を作る。描くのは DS-MAP-40 の範囲だけ。電文の値から入力を作ってつなぐのは、各分野の契約の後の発注。

| 物 | M0 発注 1 | 値をつなぐ・後に描く所 | 出典 |
|---|---|---|---|
| 全体図（枠なし・列の間に固定・表示スケール 6 段、DS-MAP-37〜39） | 作る。`/display` に海・陸・県境・海岸の線が出る | 表示スケールの値を届けるのは未決（Q-MAP-SCALE-SOURCE）。届くまでは 100% | DS:964・:965、DS:886 |
| 形の file を配る route と wireAssets の項目 | 作る | — | 計画:230 |
| 全部の表示種別×段の表（rank・色・地図に塗らない種別、§2） | 作る（map.ts の固定の表 MAP_KINDS） | 描く契約がその行を読む | DS:970、計画:121 |
| 予測震度の塗り・区域の字・× 印・名札・札「予測震度」 | 部品を作る（MapForecastInput → MapForecastLayer）。入力は 2 つに分ける: 塗りは配送済みの wire の合成（EewWire.composites の通常の 1 枚）、× 印・名札・札の色はカードの報（reports と cards） | E0 発注 2 が wire の eew から入力を作り、frame の map・marks・mapTitle へ入れる | DS:970、E0:957 |
| 最大予測震度のみの報を出さない（DS-MAP-64） | 部品が単体で守る出力の条件: detectOnly の報の × 印・名札は、座標がそろっていても出さない。paints はそのまま塗る（合成に最大予測震度のみの報の区域は入らない、eew.ts:860〜:862。6 枚とも detectOnly で 7 件目が通常の報の場面でも、7 件目の区域は合成にあれば塗る。P0:427 の縮退を作らない） | E0 発注 2 が E0:957 の申し送りをこの条件につないで検収する。地図を動かさない所は、予測で地図を動かす発注（Q-MAP-EEW-CAMERA） | DS:1000、E0:957 |
| 予測の塗りの震度 7 の枠 | 内側に描く（DS-MAP-06 の作者の裁定 2026-11-17 夜）。外側に描くかは Q-MAP-INT7-PREDICTION | — | DS:244・:970・:991 |
| 予測の間にほかを消す（DS-MAP-60） | 部品の出力は予測の物だけ（気象・火山・台風を含まない） | ほかの層を足す契約が、予測の出力が空でない間はその層を出さない。ただし塗りが無く震央だけの報の間に気象の塗りを消すかは作者の答え待ち（Q-MAP-NO-AREA）。津波の線の層は消さない（T0） | DS:999 |
| 予測での拡大とパン（DS-MAP-19） | 入れない | Q-MAP-EEW-CAMERA | DS:257 |
| 受信で寄せる形・寄せない形の試作 | 試作のページだけ（製品の `/display` は地図を動かさない） | 決めるのは Pi の段 1（計画 §5.1 の D-RECEIPT-CAMERA） | 計画:360・:603 |
| 描画方式の測定（N13） | 測る script（製品の外の試作のページ。初回 paint・更新・DOM の数、代表の県の層切替・drag・hit test・境界の品質） | Pi の段 1 に間に合わせる。製品の操作は作らない（P4-MAP-D-MEASURE-OPS） | 計画:358 |
| 2 層・県・wheel・drag・camera（N15） | 入れない | M0 発注 2 | 計画:121 |
| 気象の塗り、選んだ 1 件の分布（観測の札・中を抜いた × 印・印の大きさを変えない所・観測の震度 7 の枠を含む）、火山、台風（DS-MAP-42〜52・56〜59・61〜63） | 表の行だけ作り、描かない（気象の塗りは作者の裁定 2026-12-13 11:43「気象の塗りについては入れないようにしてください。」。選んだ 1 件の分布・火山・台風は統合担当の決め 2026-12-13〔作者に聞いたのは気象の塗りだけ〕） | 後の契約（DS-OPEN-99） | DS:970 |

## §2 全部の表示種別×段の表

1 行に 1 つの段の値で、86 行（作業の記録の 2026-12-11 の数え 81 行に、高潮予報区間の 1 行と、表外の段 −2 の 4 行〔予測震度 12 行、観測の震度 84 行、長周期の観測 85 行、予測の長周期 86 行〕を足した。84〜86 行は後から足したので末尾に置いた）。試験（T09）はこの表の行を読んで MAP_KINDS と照らす。欄は型 MapKindRow と同じで、空は「-」。

- status: paint は描く（token あり）、valueOnly は色の値だけ決まり token の名前が無い（描く契約が token を足す）、noPaint は塗らない、undecided は未決。順は status に依らず、種別の中の順が決まっている行だけが持つ
- 未決の行は token も順も持たず、ほかの行の色や最低の順で描かない（P0:1433「対応漏れを暗黙の最低順位に落とさない」）
- 順は種別の中の順（数の大きい方が重い。火山の印は大きい方を手前、DS-MAP-61。注意報は警報の下、DS-MAP-43）。種別の間の順は、地図の場面（ふだん・選んだ 1 件の分布・予測）で決まる所（DS-MAP-49・50・60・64）のほかは決めていない（Q-MAP-RANK-CROSS）。発注 1 が描くのは 1〜9 行だけ
- 地図とカードで色が違う 2 つ（41 行の警戒レベルの無い警報は地図で `lv3`・カードの種別の字は灰、42・43 行の注意報は地図で暗い黄・カードは `lv2`）は、D-AC17 の「地図・カードが同じ意味トークンを参照」の検収で正しい出力とする（DS-MAP-42・43・65）

| no | kind | level | target | token | status | order | question |
|---|---|---|---|---|---|---|---|
| 1 | 緊急地震速報の予測震度 | 1 | forecastLocalE | int-1 | paint | 1 | - |
| 2 | 緊急地震速報の予測震度 | 2 | forecastLocalE | int-2 | paint | 2 | - |
| 3 | 緊急地震速報の予測震度 | 3 | forecastLocalE | int-3 | paint | 3 | - |
| 4 | 緊急地震速報の予測震度 | 4 | forecastLocalE | int-4 | paint | 4 | - |
| 5 | 緊急地震速報の予測震度 | 5弱 | forecastLocalE | int-5m | paint | 5 | - |
| 6 | 緊急地震速報の予測震度 | 5強 | forecastLocalE | int-5p | paint | 6 | - |
| 7 | 緊急地震速報の予測震度 | 6弱 | forecastLocalE | int-6m | paint | 7 | - |
| 8 | 緊急地震速報の予測震度 | 6強 | forecastLocalE | int-6p | paint | 8 | - |
| 9 | 緊急地震速報の予測震度 | 7 | forecastLocalE | int-7 | paint | 9 | - |
| 10 | 緊急地震速報の予測震度 | 0 | forecastLocalE | - | undecided | - | DS-OPEN-116 |
| 11 | 緊急地震速報の予測震度 | 不明（−1） | forecastLocalE | - | undecided | - | DS-OPEN-116 |
| 12 | 緊急地震速報の予測震度 | 表外（−2） | forecastLocalE | - | undecided | - | DS-OPEN-116 |
| 13 | 観測の震度 | 1 | city | int-1 | paint | 1 | - |
| 14 | 観測の震度 | 2 | city | int-2 | paint | 2 | - |
| 15 | 観測の震度 | 3 | city | int-3 | paint | 3 | - |
| 16 | 観測の震度 | 4 | city | int-4 | paint | 4 | - |
| 17 | 観測の震度 | 5弱 | city | int-5m | paint | 5 | - |
| 18 | 観測の震度 | 5強 | city | int-5p | paint | 6 | - |
| 19 | 観測の震度 | 6弱 | city | int-6m | paint | 7 | - |
| 20 | 観測の震度 | 6強 | city | int-6p | paint | 8 | - |
| 21 | 観測の震度 | 7 | city | int-7 | paint | 9 | - |
| 22 | 観測の震度 | 0 | city | - | undecided | - | Q-MAP-LATER |
| 23 | 観測の震度 | 不明（−1） | city | - | undecided | - | Q-MAP-LATER |
| 24 | 長周期地震動の観測 | 階級1 | forecastLocalE | int-3 | paint | 1 | - |
| 25 | 長周期地震動の観測 | 階級2 | forecastLocalE | int-5m | paint | 2 | - |
| 26 | 長周期地震動の観測 | 階級3 | forecastLocalE | int-6m | paint | 3 | - |
| 27 | 長周期地震動の観測 | 階級4 | forecastLocalE | int-6p | paint | 4 | - |
| 28 | 長周期地震動の観測 | 0 | forecastLocalE | - | undecided | - | Q-MAP-LATER |
| 29 | 長周期地震動の観測 | 不明（−1） | forecastLocalE | - | undecided | - | Q-MAP-LATER |
| 30 | 津波予報 | 大津波警報 | tsunamiArea | tsunami-major | paint | 3 | - |
| 31 | 津波予報 | 津波警報 | tsunamiArea | tsunami-warning | paint | 2 | - |
| 32 | 津波予報 | 津波注意報 | tsunamiArea | tsunami-advisory | paint | 1 | - |
| 33 | 津波予報 | 表に無いコード | tsunamiArea | - | undecided | - | Q-MAP-LATER |
| 34 | 津波予報 | 津波予報（若干の海面変動） | tsunamiArea | - | undecided | - | Q-MAP-LATER |
| 35 | 津波予報 | 解除 | tsunamiArea | - | undecided | - | Q-MAP-LATER |
| 36 | 津波予報 | なし | tsunamiArea | - | undecided | - | Q-MAP-LATER |
| 37 | 津波の観測 | 予報区ごとの最大の高さ | tsunamiArea | - | undecided | - | Q-MAP-LATER |
| 38 | 気象の警報・注意報 | レベル5（警戒レベルの無い特別警報を含む） | weatherCity | lv5 | paint | 4 | - |
| 39 | 気象の警報・注意報 | レベル4 | weatherCity | lv4 | paint | 3 | - |
| 40 | 気象の警報・注意報 | レベル3 | weatherCity | lv3 | paint | 2 | - |
| 41 | 気象の警報・注意報 | 警戒レベルの無い警報 | weatherCity | lv3 | paint | 2 | - |
| 42 | 気象の警報・注意報 | レベル2 | weatherGroup | - | valueOnly | 1 | - |
| 43 | 気象の警報・注意報 | 警戒レベルの無い注意報 | weatherGroup | - | valueOnly | 1 | - |
| 44 | 高潮 | 高潮予報区間 | - | - | noPaint | - | - |
| 45 | 土砂災害警戒情報 | L2 | - | - | undecided | - | DS-OPEN-98 |
| 46 | 土砂災害警戒情報 | L3 | - | - | undecided | - | DS-OPEN-98 |
| 47 | 土砂災害警戒情報 | L4 | - | - | undecided | - | DS-OPEN-98 |
| 48 | 土砂災害警戒情報 | L5 | - | - | undecided | - | DS-OPEN-98 |
| 49 | 土砂災害警戒情報 | 段なし | - | - | undecided | - | DS-OPEN-98 |
| 50 | 指定河川洪水予報 | L2 | - | - | noPaint | - | - |
| 51 | 指定河川洪水予報 | L3 | - | - | noPaint | - | - |
| 52 | 指定河川洪水予報 | L4 | - | - | noPaint | - | - |
| 53 | 指定河川洪水予報 | L5 | - | - | noPaint | - | - |
| 54 | 指定河川洪水予報 | 0 | - | - | noPaint | - | - |
| 55 | 指定河川洪水予報 | 段なし | - | - | noPaint | - | - |
| 56 | 噴火警報・噴火警戒レベル | レベル2 | point | - | valueOnly | 2 | - |
| 57 | 噴火警報・噴火警戒レベル | レベル3 | point | - | valueOnly | 3 | - |
| 58 | 噴火警報・噴火警戒レベル | レベル4 | point | - | valueOnly | 4 | - |
| 59 | 噴火警報・噴火警戒レベル | レベル5 | point | - | valueOnly | 5 | - |
| 60 | 噴火警報・噴火警戒レベル | 区分 22 | point | - | undecided | - | DS-OPEN-103 |
| 61 | 噴火警報・噴火警戒レベル | 区分 23 | point | - | undecided | - | DS-OPEN-103 |
| 62 | 噴火警報・噴火警戒レベル | 区分 24 | point | - | undecided | - | DS-OPEN-103 |
| 63 | 噴火警報・噴火警戒レベル | 区分 25 | point | - | undecided | - | DS-OPEN-103 |
| 64 | 噴火警報・噴火警戒レベル | 区分 36 | point | - | undecided | - | DS-OPEN-103 |
| 65 | 噴火警報・噴火警戒レベル | 表に無いコード | point | - | undecided | - | DS-OPEN-103 |
| 66 | 噴火速報 | 1 段 | - | - | undecided | - | DS-OPEN-98 |
| 67 | 降灰予報 | ballistic | - | - | noPaint | - | - |
| 68 | 降灰予報 | ash | - | - | noPaint | - | - |
| 69 | 降灰予報 | unknown | - | - | noPaint | - | - |
| 70 | 竜巻注意情報 | 注意情報 | - | - | undecided | - | DS-OPEN-98 |
| 71 | 竜巻注意情報 | 目撃 | - | - | undecided | - | DS-OPEN-98 |
| 72 | 記録的短時間大雨情報 | 1 段 | - | - | undecided | - | DS-OPEN-98 |
| 73 | 台風の暴風域に入る確率 | 1 段 | - | - | undecided | - | DS-OPEN-98 |
| 74 | 台風 | 暴風域 | circle | - | valueOnly | - | - |
| 75 | 台風 | 強風域 | circle | - | valueOnly | - | - |
| 76 | 台風 | 予報円 | circle | - | valueOnly | - | - |
| 77 | 台風 | 暴風警戒域 | circle | lv3 | paint | - | - |
| 78 | 緊急地震速報の予測の長周期地震動階級 | 0 | - | - | noPaint | - | - |
| 79 | 緊急地震速報の予測の長周期地震動階級 | 1 | - | - | noPaint | - | - |
| 80 | 緊急地震速報の予測の長周期地震動階級 | 2 | - | - | noPaint | - | - |
| 81 | 緊急地震速報の予測の長周期地震動階級 | 3 | - | - | noPaint | - | - |
| 82 | 緊急地震速報の予測の長周期地震動階級 | 4 | - | - | noPaint | - | - |
| 83 | 緊急地震速報の予測の長周期地震動階級 | 不明（−1） | - | - | noPaint | - | - |
| 84 | 観測の震度 | 表外（−2） | city | - | undecided | - | Q-MAP-LATER |
| 85 | 長周期地震動の観測 | 表外（−2） | forecastLocalE | - | undecided | - | Q-MAP-LATER |
| 86 | 緊急地震速報の予測の長周期地震動階級 | 表外（−2） | - | - | noPaint | - | - |

行の出どころ（表の字の根拠）:
- 1〜9・13〜21: `int-1`〜`int-7`（DS-MAP-11・12・26）。7 の枠は `int-7-edge` と `ink-dark`（DS-MAP-06）。24〜27: DS-QROW-38 の札の色を地図に当てる（DS-MAP-51。震度と同じ token の組は DS-OPEN-104）
- 30〜32: `tsunami-*`。33 の重さは警報と同じ（`p3-tsunami-unit.types.ts:27`）だが、地図の色は決まっていない
- 38〜41: DS-MAP-42・46（38 は外周に `lv2` の縁）。42・43: 暗い黄 #666100（DS-MAP-43）。44・50〜55・67〜69・78〜83・86: DS-MAP-41
- 56〜59: 噴火の色 2 黄 250,245,0・3 橙 255,170,0・4 赤 255,40,0・5 紫 200,0,255 の三角の印（DS-MAP-61）。74・75: 赤 255,40,0・黄 250,245,0 の 20%、76: 輪郭の値は図の道具の値、77: `lv3` 2px・塗りなし（DS-MAP-62）
- rank の外の印: 震央の × 印（予測は赤い芯 DS-MAP-13、観測は中を抜いた形 DS-MAP-54）、火山の三角（DS-MAP-61）、台風の中心の記号（DS-MAP-63）

予測の地図の入力の例（AC04・AC05）:
- paints に [622, 8]・[632, 7] のとき、622 は `int-6p`、632 は `int-6m` で 1 つずつ塗る。字「6強」「6弱」（42.23px）は、622・632 の外接（100% で幅 23.82px・21.28px、70%〜50% でも 32.45px・28.98px）に 6 段のどれでも載らないので、label は null
- paints に [161, 5]（釧路地方中南部）のとき、字「5弱」は 100% では載らず label は null、90% では §3 の 8 の条件を満たして label が付く
- 100% で paints に [622, 4]・[632, 3] のとき、どちらの字も単独では §3 の 8 の条件を満たすが、字の箱が重なるので、強い方の「4」だけが残り、632 の label は null（DS-MAP-33）
- paints の [622, 0]・[622, −1]・[622, −2]・[622, 10]・[999, 5]（G0 の forecastLocalE に無いコード）は、どれも出力に入らない（10〜12 行は DS-OPEN-116 の答えまで。10 は塗りの段に来ない値）
- 字の色: `int-3`・`int-6p`・`int-7` の上は `ink`、ほかは `ink-dark`（DS-MAP-05・06）。例: [622, 3] の字「3」の label.token は `ink`、[622, 4] の字「4」は `ink-dark`

## §3 値（統合担当の決め。図の道具の値を仮に置き、Pi の段で決め直す）

DS:959 のとおり、裁定の label に無い px・色は図の道具の値。計画 §4.5 の「値が決まるまでは試作の値で実装する」に従う。作者が図で見ていない値には Q-MAP-UNSEEN-VALUES を付けた。座標は 1920×1080 の画面の px。

1. 全体図の箱: 表示スケールを k（100% で 1.0）として、x は 580k＋20 から 1920−580k−20、y は 40 から 1040（DS-MAP-38 の図の値）。pref の overview の形の全部を mainProjection で写した外接を、縦横の比を変えずに箱へ最大に収め、箱の中央に置く（図の道具 `prep-1211/comp/noframe/ncount.py` の fit と同じ形。作業の記録は repo 外）
2. 縮尺の確かめの値（DS-MAP-38 の数。MapView.scale を基準 1.3675 で割った値）: 100% 0.785、90% 0.912、80% 1.038、70%・60%・50% 1.069。小数 3 桁に丸めて一致すること。図の道具の外接は、pref の overview の各地物の外側の輪を mainProjection で写した (x0, y0, 幅, 高さ) = (94.2, 3.5, 670.7, 684.0)、x1 764.9・y1 687.5（作業の記録 ncount.json）
3. 海・陸・県境・海岸の線: 海 `ground-sea`、陸 `land`、海岸は `line` 1px（DS-MAP-45 の図の値）。県境と、予測の塗りの間に引く細分区域の境は Q-MAP-UNSEEN-VALUES（仮に、県境は DS-MAP-45 の「県境は太い線で、地図全体に当てる」の図の値 `line` 2px、細分区域の境は `line` 1px）
4. 震度 7 の枠（予測の塗り）: 境の内側に、外から `ink-dark` の細線 → `int-7-edge` の枠 → `int-7` の塗り（DS-MAP-06 の作者の裁定 2026-11-17 夜）。太さは DS-MAP-07 の全国図の大きさの試作の値（黒 1px・黄 2px）。外側に描く形は Q-MAP-INT7-PREDICTION の選択肢
5. × 印: 芯は入力のカードの数（MapForecastInput.cards。画面に出ている緊急地震速報のカードの枚数で、訓練・試験と最大予測震度のみの報のカードも数える）が 1 のとき `epicenter`、2 以上のとき報の letter の `eq-a`〜`eq-f`（DS-MAP-17 はカードを数える。DS-MAP-64）。縁は内から `ink-dark`・`ink`（DS-MAP-13）。箱の大きさは Q-MAP-UNSEEN-VALUES（仮に 56px、DS-MAP-54 の観測の × の図の値）
6. 名札: 海の上に置く（DS-MAP-16）。2 件以上のときの縁は札の色（DS-MAP-17）。字の大きさ・面・1 件のときの縁・つなぐ線は、作者が図で見た形（DS-MAP-53「震央の名札は今のまま」）から統合担当が発注の前に写す（Q-MAP-LABEL-VALUES）。右の列のカードの下に名札が入る場面と、名札どうしが重なる場面は作者が図で見ていない（Q-MAP-LABEL-OVERLAP）。× 印と名札は地図の層の物なので、表示スケールで縮めない（DS-SCALE-02「縮めるのはカードの層だけ」）
7. 札「予測震度」: 上の中央（x の中心 960）、y は `status.top`（40）。状態の札が出ている間はその下へずらす（DS-MAP-53）。字の大きさ・面・ずらす量は Q-MAP-LABEL-VALUES
8. 区域の字（予測の塗り）: 24px（DS-MAP-32）。置く点は G0 の forecastLocalE.anchors の代表点を写した画面の位置で、字の箱はその点を中心にする。載る条件は、区域の overview の形を写した外接の幅が字の幅以上で、高さが 24px 以上（DS-MAP-33 の図の道具の条件。P4-MAP-D-TEXT-FIT）。代表点を中心にした字の箱は外接からはみ出しうる（100% の「4」で 36 区域中 20）。字の幅は、作者が見た図を作った道具の実測（作業の記録 `prep-1211/comp/noframe/glyph-1205m.json` の 24px）を写す: 「1」15.13px、「2」「3」「4」「7」18.23px、「5弱」「5強」「6弱」「6強」42.23px（Pi の段で決め直す値）。重なったら強い震度を残し、同じなら区域の広い方を残す（DS-MAP-33）。参考の数（照らす値にはしない）: 図の道具（ncount.py の labels）は、1 字の幅 18.23px で、外接が幅 18.23px 以上・高さ 24px 以上の細分区域を広い順に並べ、代表点どうしの差が横 18.23px 未満かつ縦 24px 未満の区域を間引いて、100% で 22、90% で 42、80% で 60、70%・60%・50% で 62 と数えた（2 字の幅 42.23px では 0・1・8・8・8・8。作業の記録 ncount.json の labels_24px）。DS-MAP-38（:965）の 22・43・68・70 は 24px の字の延べ数（1 字と 2 字の和。区域の数ではない）で、区域の数はこの参考の数と同じ 22・42・60・62（§6 の文書の側の直し (1)、閉じた）

## §4 気象の塗りを描く後の契約が足す物

気象の塗りは発注 1 で描かない（P4-MAP-D-WEATHER-FIRST=A、作者の裁定 2026-12-13 11:43「気象の塗りについては入れないようにしてください。」）。後の契約が気象の塗りを描くときは、次を足す。

1. 範囲: DS-MAP-42・43・45・46・48・49（警報の市町村等の塗り、注意報のまとまり、線 4 種、レベル5 の黄の縁、線の重なりの順、ふだんの全体図は気象だけ）。DS-MAP-44（拡大したとき）は層の切替に結び付くので発注 2 のまま。DS-MAP-47（津波の線の陸側の暗い線）は T0
2. 入力: U-W の areas の行の種別（`reconstruction/contracts/p4-uw-area-kind.json`）から、weatherCity の値と weatherGroup のまとまりを作る形。注意報のまとまりの入力を area-codes の親子で合わせるか電文のまとまりの層か（DS-OPEN-104 の最初の項）を起草で決める
3. 形の file: weatherCity・weatherGroup の overview を route から読む（route は 9 層を配るので変えない）
4. token: 暗い黄 #666100、地域の境 #767b80（どちらも図の道具の値。DS-OPEN-105）を tokens.ts に足し、§2 の 42・43 行を paint にする
5. 型: ShellMapPaint に線の種類と太さ、レベル5 の黄の縁を足す
6. §2 の 38〜43 行を描く。全体図の区域の字と凡例は DS-OPEN-111 の答えを待つ
7. 予測の間の消し方（DS-MAP-60）を、気象の層の側の不変条件として書く（震央だけの報の間に消すかは Q-MAP-NO-AREA の答え）
8. 見積もり: 計画:864 の M0 発注 1 の 1.5〜2.5 日に、気象の塗りは入っていない

## §5 発注 2 以降へ送る物

| 送り先 | 物 |
|---|---|
| E0 発注 2 | wire の eew から MapForecastInput を作る。paints は wire の合成（EewWire.composites の通常の 1 枚）をそのまま渡す。reports はカード 1 枚を報 1 件にし、letter・detectOnly・assumed・震央の経緯度・名札の字を写す（訓練・試験の報は入れない。訓練・試験の報は × 印と名札も地図に出ない、統合担当の読みで、作者の P4-DW-D-OPERATION=A の字は「地図には塗らない」。出すかは DS-OPEN-114）。cards は画面に出ているカードの枚数（訓練・試験も数える）。入力の例と地図に出る物: (1) 同じ EventID の VXSE45（先、622 が 6強）と VXSE43（後、632 が 4）が両方生きているとき、カードは後の報 1 枚、合成は 622 が 6強・632 が 4 で、地図は両方を塗り、× 印は後の報の震央に 1 つ (2) 通常の報 1 件と訓練の報 1 件のカード: cards 2、reports は通常の報 1 件、× 印の芯は letter の色、訓練の報の区域は合成に入らず塗らない (3) カードに出ていない通常の報（待ち・7 件目・押し出された報）: 区域は合成に区域ごとの最大として入り塗られる（訓練・試験の待ちは合成に入らない）。カードが無いので × 印と名札は出ない (4) 合成の段（wire の表:44）: 通常（5弱〜5弱）→ 5弱、幅あり（4〜5弱）→ 5弱、以上（5弱以上）→ 5弱、To の欠け（From 5弱）→ 5弱、不明 → −1（塗らない、DS-OPEN-116）。frame.ts の map・marks・mapTitle へつなぐ。E0:957 の申し送り（detectOnly で地図の × 印・名札・塗り・カメラの移動を抑えるか）を、部品の出力の条件（AC05、DS-MAP-64）につないで検収する。形を frame の入力へ届ける所（Q-MAP-SHAPES-TO-FRAME）。表示スケールを替えた後の見え方（161 の「5弱」が 100% で出ず 90% で出る）で検収する |
| 予測で地図を動かす発注（Q-MAP-EEW-CAMERA） | 予測での拡大とパン（DS-MAP-19）と、最大予測震度のみの報で地図を動かさない所（DS-MAP-64）。試作の「寄せる形」と同じ範囲の計算（区域の形の全体を箱に入れる）を使える |
| M0 発注 2 | 2 層・県・wheel・drag・camera（N15、D-AC13、E25・E26）、選んだ 1 件の分布（§2 の 13〜29・84・85、DS-MAP-25〜36・50〜59、印の大きさを変えない所）、拡大したときの注意報（DS-MAP-44） |
| §2 の行を描く後の契約 | 気象（38〜43）、津波（30〜37、T0）、火山（56〜65）、台風（74〜77）、C1 で開け直す種別（45〜49・66・70〜73、DS-OPEN-98）。どの契約が描くかは DS-OPEN-99。種別の間の順（Q-MAP-RANK-CROSS）と D-AC17 の検収はその契約 |
| T0 | 津波の線の層（予測の間も消さない、DS-MAP-60。陸側の暗い線 DS-MAP-47） |
| R0 か設定の契約 | 表示スケールの値（Q-MAP-SCALE-SOURCE） |
| Pi の段 1（PI 発注 1） | 測定の script と試作のページを Pi で開く（計画:358・:360）。決めた値は表示設計 spec に写す |
| Pi の段 2 | 震度 7 の枠の太さと「紫が区域の大半に残る」の検収（計画:368、DS-OPEN-112） |

## §6 配送済みの契約への申し送り（この契約はそれらの JSON を書き換えない）

| 契約 | 申し送り |
|---|---|
| P4-EEW-DISPLAY-001（E0） | E0:957 の「地図の塗り・camera・marker: 発注 2」は、M0 発注 1 が部品（MapForecastInput → MapForecastLayer）を作り、E0 発注 2 が値をつなぐと読む。detectOnly の報を出さない所は部品が単体でも守り（DS-MAP-64）、E0 発注 2 がつないで検収する。E0 発注 2 の起草で、この読みを E0 の条文に書く |
| P4-DISPLAY-WIRE-001（B0） | wire の表:62・:63 と :253 の「板待ち: M0-1」と行に出ない地震の例「6 件目から」（行の上限 9 では 10 件目から、上限の根拠は同 :60）は、M0-1 が閉じた（DS-MAP-53）ので統合担当が配送で改める（DS-OPEN-104）。予測の塗りは配送済みの合成をそのまま使い、wire は変えない |
| P4-GIS-ASSETS-001（G0） | AC09 は manifest.projection に insets と判定の control point を写し、値を当てる関数を M0 に申し送った（p4-gis-assets.json:215・:626）。新しい画面は insets を読まず mainProjection だけを全部の形と点に当てる（DS-MAP-38）。G0 の資材として insets の値は manifest に残り、画面は使わない。輪ごとの inset の判定は作らない。G0 の JSON と manifest は変えない（P4-MAP-D-INSETS） |
| 新築の spec :1665・N15（:2938） | 「離島 inset は固定値として宣言し境界 fixture を持つ」は、inset なし（mainProjection 1 本）を宣言した値とし、境界 fixture は G0 の manifest の referencePoints 5 点と、外接の端（与那国島・波照間島・北方領土の東の端・小笠原を含む pref の形の全部）が箱に入ることを試験で照らす（AC02）。離島 inset の camera 規則は無くなり、残る camera の規則は M0 発注 2・S1 発注 2 |
| P4-DISPLAY-SHELL-001（S0）・P4-SHELL-TYPES-001 | 型の file（ShellMapPaint・ShellMapMark・ShellFrame）と tokens.ts・main.ts・index.html・frame.ts・test/screen/screen-fixture.ts は S0 の所有。M0 の足し分は統合担当が直列に合流する（計画:227）。p4-display-shell.json:400 の「server が配るのは /display の html と /display/<name>.js だけ」は、M0 が形の file の route（/display/map/…json）を足した後は当たらなくなる。S0 の字は変えず、M0 の route が足したと読む |
| 行の引用が外れる契約（配送の commit で統合担当が付け直す） | M0 の実装が行を足すと、次の引用が外れうる。(a) 行が動いた引用（同じ字の行を探して付け直せる）: P4-PERSONA-WALK-TOOLS-003 の evidenceRefs（index.html:19・:22、main.ts:139、http-sse.ts:161・:264、p4-display-shell.types.ts:64・:77）、p4-display-shell-tables.md:123・:343・:344・:349・:368 が引く http-sse.ts:209・:259・:321・:323・:355。配送の commit で、変えた file ごとに `python3 ~/dev/fleq-vault-archive/tools/reanchor-target.py <file>` を当て、check-contract.mjs で壊れ 0 を確かめる。checker が照らさない地の文の引用（p4-display-shell-tables.md:341・:387 の host.ts:98・http-sse.ts:151・:198）は、行を見て手で直す (b) 引く行の字が変わった引用（同じ字の行が無いので、引く先を決め直す）: http-sse.ts:198（route を足す行）と host.ts:98（wireAssets に mapDirectory を足す行）を引く所 (c) 付け直さない: 旧版を明示して引く表（p4-display-shell-004-tables.md:49〜:65 など）は当時の記録のまま。frame.ts は :129 の行の中に mapTitle を足し、:130 を動かさない（p3-unit-t-capacity.json:18・:74 が frame.ts:130 を地の文で引く） |
| 文書の側の直し（統合担当） | (1) 閉じた: 表示設計 spec の DS-MAP-38（:965）の 22・43・68・70 は、文書の下書き r10 で列の名前を「24px の字の延べ数（1 字と 2 字の和。区域の数ではない）」にしたので、§3 の 8 の参考の数（区域の数 22・42・60・62）と食い違わなくなった (2) 表示設計 spec の DS-OPEN-116 の問いに、表外（−2）の区域を足す（§2 の 12 行） |
