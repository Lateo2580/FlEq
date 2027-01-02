# P4-DISPLAY-COLOR-001（新築の表示の色を替える）の表

- 契約は `reconstruction/contracts/p4-display-color.json`。
- 起草: 2026-12-17。基点 234f6152ec3cb7b6451b0761f16d2ea647570d8b（main）。src・test・contracts の行番号はこの木の値。
- 表示設計 spec（`docs/specs/reconstruction-display-design.md`、略記 DS）の行番号は、§23 の DS-MAP-104 の 1 行を統合担当が直した作業木の値（その直しは起草の時点で commit 前。DS:1303 の «» はこの直しの後の字から取った）。
- 色の真実源は DS の §23（DS-TOKEN-39・40・41、DS-COLOR-21〜30、DS-MAP-104〜109、DS-OPEN-150〜152）。この表は §23 の値を写した物で、試験の期待は §1 は DS の字、§2 はこの表の字から取る。
- 作者の裁定と書くのは DS の「」の中の作者の字を引く所だけ。ほかは統合担当の決め。

## §1 COLORS（tokens.ts）の 38 色

今の COLORS は 38 色（tokens.ts の `const COLORS`。→ P4-SETTINGS-REGION-001 で open-edge を足して 39 色、P4-VOLCANO-CARD-001 で volcano-2〜5 を足して 43 色）。DS-TOKEN-39 の表の 32 色のうち COLORS にある 25 色を「後」の値にし、DS-TOKEN-40 の 14 色のうち COLORS にある 13 色はそのまま。25＋13＝38 で、色を足さず消さない。token の名前と、どの札・塗り・線・字に使うかは変えない（DS-TOKEN-39 の「token の名前と、どの札・塗り・線に使うかは変えない」）。

替える 25 色（「今」は tokens.ts の値で、DS-TOKEN-39 の「前」と 25 色とも一致する。2026-12-17 に字を照らした）:

| token | 今 | 後（DS-TOKEN-39） |
|---|---|---|
| `land` | #313133 | #2c313d |
| `line` | #b0b8bf | #b1b7c8 |
| `surface-edge` | #3d414f | #3b4152 |
| `divider` | #313133 | #2c313d |
| `ink` | #e8ecef | #e9ebf1 |
| `ink-muted` | #aab3bb | #acb2c0 |
| `ink-clock` | #c9ced3 | #cacdd7 |
| `lv4` | #aa00aa | #ac2bc4 |
| `lv3` | #ff2800 | #f54635 |
| `lv2` | #f2e700 | #fbc629 |
| `int-7` | #b40068 | #c01c92 |
| `int-7-edge` | #ffe600 | #ffd84a |
| `int-6p` | #a50021 | #cc1447 |
| `int-6m` | #ff2800 | #f33820 |
| `int-5p` | #ff9900 | #f88207 |
| `int-5m` | #ffe600 | #feb510 |
| `int-4` | #fae696 | #f4e386 |
| `int-3` | #0041ff | #2c62d5 |
| `int-2` | #00aaff | #4a9bcb |
| `int-1` | #f2f2ff | #d8dce7 |
| `tsunami-major` | #c800ff | #d363fb |
| `tsunami-warning` | #ff2800 | #ff755c |
| `tsunami-advisory` | #faf500 | #f9db38 |
| `alert` | #ff2800 | #f33820 |
| `line-region` | #767b80 | #737a8c |

- そのままの 13 色（DS-TOKEN-40 の値と一致する）: `ground-sea`、`surface`、`ink-dark`、`lv5`、`epicenter`、`cancel`、`eq-a`、`eq-b`、`eq-c`、`eq-d`、`eq-e`、`eq-f`、`eew-forecast`。
- `int-7-edge` は前は `int-5m` と同じ値だったのが、独立した値になる。`alert` は `int-6m` と同じ値のまま（DS-TOKEN-39）。
- 足さない 8 色（P4-COLOR-D-MISSING-TOKENS。→ P4-SETTINGS-REGION-001 で open-edge を、P4-VOLCANO-CARD-001 で volcano-2〜5 を足したので 3 色）: DS-TOKEN-39 の `map-advisory`・`volcano-5`・`volcano-4`・`volcano-3`・`volcano-2`・`typhoon-storm`・`typhoon-gale` の 7 色と、DS-TOKEN-40 の `open-edge`。今の製品に使う所が無い。値の真実源は §23 の表で、気象・火山・台風の塗りの発注が新しい値で足す。

## §2 区域の境の線の表

P4-COLOR-D-EDGE-TABLE: 塗りの token ごとに境の線の色の hex を表で持ち、製品のコードで式から計算しない。値は図の道具の式（`~/research/fleq-display-design/p4design-canvas/prep-1216/pal/e/m0base.py` の EG〔作業の記録、repo 外〕: 塗りの sRGB の相対輝度が 0.24 を超えれば各値 ×0.72、0.24 以下なら各値 ×0.68＋(233, 235, 241)×0.32、整数に丸める）で統合担当が出し、起草で同じ式で計算し直して 13 行とも一致した（2026-12-17）。DS-MAP-104 の「#e9ebf1 を 32% 混ぜる」の #e9ebf1 は (233, 235, 241)。

試験（P4-COLOR-T02）はこの節の表の行（最初の欄が token の行）を読む。「製品」の欄が「置く」の 10 行が tokens.ts の境の線の表の全部で、「置かない」の 3 行は気象の塗りの発注が使う値。

| 塗りの token | 塗り（§23） | 境の線 | 相対輝度 | 製品 |
|---|---|---|---|---|
| int-1 | #d8dce7 | #9c9ea6 | 0.71555 | 置く |
| int-2 | #4a9bcb | #357092 | 0.29210 | 置く |
| int-3 | #2c62d5 | #688ede | 0.14075 | 置く |
| int-4 | #f4e386 | #b0a360 | 0.75892 | 置く |
| int-5m | #feb510 | #b7820c | 0.54156 | 置く |
| int-5p | #f88207 | #b35e05 | 0.35937 | 置く |
| int-6m | #f33820 | #f07163 | 0.21987 | 置く |
| int-6p | #cc1447 | #d5597d | 0.13793 | 置く |
| int-7 | #c01c92 | #cd5eb0 | 0.14112 | 置く |
| line-region | #737a8c | #999eac | 0.19457 | 置く |
| lv5 | #0c000c | #534b55 | 0.00105 | 置かない |
| lv4 | #ac2bc4 | #c068d2 | 0.14484 | 置かない |
| lv3 | #f54635 | #b03226 | 0.24050 | 置かない |

- 式から計算しない理由（統合担当の決め）: 式は相対輝度 0.24 で向きが入れ替わる。`lv3` の 0.24050 は境との差が 0.0005 で、相対輝度の計算の丸め方で線の色が #b03226 と、#e9ebf1 を混ぜた側の色とに分かれる。
- 置き場は tokens.ts（px と色は tokens.ts だけ、P4-DS-AC04）。TOKEN_CLASS の宣言（基点の 84〜101 行）より後ろに置く（82〜83 行は TOKEN_CLASS の注で、注と宣言の間に置かない。§6）。表の名前と、CSS の変数にするならその名前に `-edge` を使わない（`int-7-edge` は震度 7 の黄の枠の token で別物）。COLORS の名前と重ねない。
- 予測震度 0 の灰の面と、不明（−1）・表外（−2）の網掛けの区域の境は `line-region` の行（#999eac、P4-COLOR-D-GREY-EDGE）。作者は図でも Pi でも見ていない値で、Pi の画面で決め直す（DS-OPEN-151 の「予測震度 0 の灰の面と不明の網掛け」）。作者の裁定ではない。
- 太さ（P4-COLOR-D-WIDTH）: 予測の地図の区域の境は今の 1px（LAYOUT.map.region）のまま（DS-MAP-105 の「区域の境の 1px」）。図の道具の 0.8px は市町村の境（気象の塗り・観測の震度の分布）の値で、その発注が製品の描き方で決める（DS-OPEN-152）。県境 2px・海岸 1px は変えない（色は `line` の新しい値 #b1b7c8）。

## §3 予測の地図の境（AC03 の場面）

入力は試験の今の入力: `test/fixtures/37_01_02_240613_VXSE43.xml` の予測の区域 35 件（smoke.mjs の paints。To の段で、622 愛媛県南予が 6弱、632 高知県西部が 5強、621 愛媛県中予・751 大分県中部・752 大分県南部・760 宮崎県北部平野部が 5弱、ほかの 29 区域が 4）を 100% の全体図で描いた画面（× 印と名札が境に掛からないよう、smoke の画素の場面は reports を空、cards を 0 にする。smoke の `layerIn(100, …, [], 0)` の形）。区域の名前は `reconstruction/assets/gis/known-codes.v1.json` と fixture の Name の字。隣り合うかは forecastLocalE の overview の形が共有する頂点で数えた（2026-12-17、node で数えた。数は共有する頂点の数）。

「今の製品」の欄は、色だけを §1・§2 の値に替えて描き方を今のまま（区域ごとに外周を 1px で引く、index.html の `#map-regions > g` の stroke）にした場合の、コードを読んだ推論で、Chrome で描いて見ていない。

| 受入 | 場面（区域と段） | 境に出る色 | 今の製品 |
|---|---|---|---|
| (a) 同じ段 | 751 大分県中部（5弱）と 752 大分県南部（5弱）の境（共有 27 頂点、同じ大分県で県境ではない） | int-5m の境の線 #b7820c | 同じ（両方の区域の線が同じ色） |
| (b) 違う段 | 752 大分県南部（5弱）と 753 大分県西部（4）の境（共有 11 頂点、同じ大分県）。もう 1 組: 760 宮崎県北部平野部（5弱）と 761 宮崎県北部山沿い（4）（共有 41 頂点、同じ宮崎県） | 重い段（5弱）の境の線 #b7820c | 形の file の順（buildMap が作る g の順）で 753 は 752 の後、761 は 760 の後なので、後に描いた 4 の区域の線 #b0a360 が残る |
| (c) 塗っていない陸 | 571 島根県西部（4）と 570 島根県東部（塗らない。共有 18 頂点、同じ島根県） | 塗った区域の境の線 #b0a360 | 同じ（570 の g は display none） |
| (a)(b) 灰と網掛け | 段 0 の 400 福井県嶺北と段 −1 の 401 福井県嶺南（smoke の「段 0 と段 −1 を足す」入力）の境（共有 5 頂点、同じ福井県。2 区域のほかの境は県境か海岸で、(e) の場面） | `line-region` の行 #999eac | 同じ |
| (d1) 段 9 どうし | 90% で 213 岩手県内陸南部・210 岩手県沿岸北部・211 岩手県沿岸南部・212 岩手県内陸北部・220 宮城県北部・233 秋田県内陸南部を段 9（smoke の今の場面。213 は内側の枠、ほかの 5 区域は外側の枠で、外側の枠は 6 区域の集まりの外周にだけ出る。213 の内側の枠は 213 の縁の内側の全部に出る）。210 と 212 の境（共有 45 頂点、同じ岩手県） | 0.5px＋0.5px で 1px の #cd5eb0 | 灰の 1px（`line`） |
| (d2) 外側の枠 | 571 だけを段 9（100% の外接 29.82×31.61px で外側の枠、P4-MAP-001 の T07 の入力） | 境から外へ 0〜2px が `int-7-edge` #ffd84a、2〜3px が `ink-dark`、境から内へ 0〜0.5px が #cd5eb0。枠の帯の上に線の色は出ない | 段 9 の g（`#map-regions-7`）は外側の枠の後に描くので、571 の 1px の線の外の半分（0〜0.5px）が黄の帯の上に出る（smoke.mjs の framePoints はこの帯を避けて点を選んでいる） |
| (d3) 内側の枠 | 90% で 213 を段 9（内側の枠） | 境から内へ 0〜1px が `ink-dark`、1〜3px が `int-7-edge`。213 の線は内側の帯に覆われて出ない | 内側の枠は線の後に描くので内の半分は覆われ、外の半分（隣の側の 0.5px）に 213 の線が出る |
| (d4) 内側の枠と塗った隣 | 90% で 213 を段 9、212 岩手県内陸北部を段 4（213 と 212 の共有 27 頂点、同じ岩手県） | 境から 212 の側へ 0〜0.5px が 212 の境の線 #b0a360（DS-MAP-104 の「重い段の色」から外れるのはこの 0.5px だけ） | 213 の線の外の半分が 212 の側に出る |
| (e) 県境と海岸 | 571 島根県西部（4）の海岸（区域の形と陸〔pref の overview〕の形が同じ頂点を持ち、ほかの区域と共有しない所。571 の頂点 119 のうち 32）。県境: 622 愛媛県南予と 632 高知県西部の境（愛媛県と高知県の県境） | 陸の形の外（海の上）は `ground-sea` #0c1028 で、区域の境の線の色が出ない。県境の 2px の線の所は `line` #b1b7c8 | 区域の外周の 1px の線は陸で切っていないので、海岸の外の 0.5px に区域の境の線の色が出る（今は県境・海岸と同じ `line` の値なので目立たない） |
| (f) 字 | 741 熊本県熊本の「4」、571 を段 9 にしたときの「7」 | 「4」は `ink-dark` #000000、「7」は `ink` #e9ebf1（割り当ては map.ts の INK_ON のまま） | 同じ |

- 段の重さ: 段 1〜9 は震度の順（9 が震度 7）。段 0・−1・−2 は段 1〜9 のどれより軽く、3 つの境の線は同じ `line-region` の行なので、3 つの間の重さは画面に出ない。
- (d) 段 9 の区域の境の線は、§2 の int-7 の行の #cd5eb0 を自分の区域の形の内側の半分（0.5px）だけに描く（P4-COLOR-D-INT7-LINE=C、統合担当の決め 2026-12-17。一度決めた B を 1 巡目のレビューの P2 で覆した。B では (d1) の境に何も出ず紫の面がつながる）。震度 7 の枠は線の手前（DS-MAP-104 の「震度7 の枠（黒い細線と黄）がある所は枠を手前に描く」）。(d4) の 0.5px は区域ごとに外周を引く今の描き方の結果で、境を辺ごとに分けて引く形は採らない（統合担当の決め）。
- P4-MAP-001 の Q-MAP-INT7-SHARED-EDGE（段 9 どうしの境で内側の枠も消すか、作者に聞く予定）で枠を消すと決まれば、その境も (d1) の 1px の #cd5eb0 になる。本契約は枠の出し方を変えない。
- (b) の 622（6弱）と 632（5強）、621（5弱）と 632 は県境の上なので、(b) の場面にはならない（県境の 2px の線が手前）。
- (e) の段 9 どうしの県境（統合担当の決め 2026-12-17）: 段 9 の区域どうしの境が県境の上にある所では、段 9 の区域の g（`#map-regions-7`）を県境と海岸の線（`#map-lines`）より後に描く（P4-MAP-001 の層の順）ので、県境の 2px の線は段 9 の塗りに隠れる。外側の枠の区域どうし（(d1) の 90% の場面の 211 と 220・212 と 233・220 と 233）の境は (d1) の 1px の #cd5eb0、内側の枠の 213 との境（213 と 220・213 と 233）は 213 の側が内側の枠の黒（(d3)）、隣の側が 0.5px の #cd5eb0 になる（ヘルツの総合レビュー 2026-12-17 の P2）。基点でも県境は段 9 の塗りに隠れ、灰の 1px が出ていた。製品はこのままにし、作者が Pi の画面で見る（Q-COLOR-PI-VIEW）。
- (e) の注（実装で決まった事実、2026-12-17）: 段 9 の塗り（`#map-regions-7`）は陸の形で切っていないので、区域の形が陸の形の外へ出る所（100% で最大 0.275px）では紫の塗り（`int-7`）が海の上に残る。段 9 の区域の境の線（#cd5eb0）は陸の形で切ったので、海の上に出ない。

## §4 smoke.mjs（T07）の古い色の字

古い値の字は 6 種で、7 行・8 か所にある（2026-12-17 に grep）。新しい値は §1。

| 行 | 今の字 | 後の字 | token |
|---|---|---|---|
| 159 | `rgb(49, 49, 51)` | `rgb(44, 49, 61)` | `land` |
| 159 | `rgb(176, 184, 191)` | `rgb(177, 183, 200)` | `line` |
| 199 | `rgb(232, 236, 239)` | `rgb(233, 235, 241)` | `ink`（字「7」） |
| 204 | `rgb(255, 230, 0)` | `rgb(255, 216, 74)` | `int-7-edge`（枠の要素の stroke） |
| 205 | `rgb(118, 123, 128)` | `rgb(115, 122, 140)` | `line-region`（段 0 の面） |
| 210 | `near(…, [255, 230, 0])` | `near(…, [255, 216, 74])` | `int-7-edge`（外側の枠の画素） |
| 218 | `rgb(170, 179, 187)` | `rgb(172, 178, 192)` | `ink-muted`（訓練の × 印の芯） |
| 233 | `near(…, [255, 230, 0])` | `near(…, [255, 216, 74])` | `int-7-edge`（内側の枠の画素） |

- 159・176・204・210・233 の `rgb(12, 16, 40)`・`rgb(0, 0, 0)`・`[0, 0, 0]` は `ground-sea`・`ink-dark` で変わらない。
- `near` の許しは各値 ±16（smoke.mjs の near）。新しい `int-7-edge` (255, 216, 74) は古い (255, 230, 0) と青で 74 違うので、字を替えないと 210・233 は落ちる。

## §5 試験

| 試験 | 置き場 | 期待の出どころ |
|---|---|---|
| P4-COLOR-T01（AC01） | 新しい `reconstruction/test/map/color.test.ts` | DS の DS-TOKEN-39 の表（「後」の欄）と DS-TOKEN-40 の行の字を読む。tokens.ts から作らない |
| P4-COLOR-T02（AC02） | 同じ file | この表の §2 の「置く」の 10 行の字を読む |
| P4-COLOR-T03（AC03） | `reconstruction/test/map/smoke.mjs`（T07 の実 Chrome。統合担当が開発機で走らせる） | §3 の (b)(c)(d1)(d2)(d4)(e) の場面と §4 の字 |

- 新しい file にする理由（起草の決め）: map.test.ts は P4-MAP-001 の試験 ID で組んであり、色の契約の試験 ID を混ぜない（P4-VOLCANO-CANCEL-SCOPE-001 が試験の file を分けたのと同じ）。境の線の表と T07 が地図の物なので test/map に置く。
- map.test.ts の T09（p4-map-tables.md §2 の表と MAP_KINDS の照合）は、本契約で表 §2 の token の欄を変えないので通るまま。

## §6 行の引用が外れる契約（実装の制約）

ほかの契約が «» で引く tokens.ts・main.ts・index.html の行（2026-12-17、contracts と docs と sequences.json を grep）。本契約の AC05 が中身と行を固定するのは、check-contract が照らす JSON の引用の 6 行（tokens.ts:83・main.ts:53・:139・:444・index.html:19・:22）と、行がずれるとその引用が外れる範囲（tokens.ts は 83 行より前、main.ts は 444 行より前、index.html は 22 行より前で行の数を変えない）だけ。md の表だけが引く行は固定しない。

| 行 | 今の «» | 引く所 | 今の字と合うか |
|---|---|---|---|
| tokens.ts:83 | «979a1033a2353a26» | p4-eew-display-002.json | 合う（check-contract が照らす） |
| main.ts:53 | «1708cb05cc38a26b» | p4-eew-display-002.json | 合う（同） |
| main.ts:444 | «e813fd663dd5ca30» | p4-eew-display-002.json | 合う（同） |
| main.ts:139 | «590e548c379ec224» | p4-persona-walk-tools3.json | 合う（同） |
| index.html:19 | «ad38a13e13fba024» | p4-persona-walk-tools3.json | 合う（同） |
| index.html:22 | «54a7602dc93dcf36» | p4-persona-walk-tools3.json | 合う（同） |
| index.html:36 | «1928760f26771d62» | p4-display-shell-003-tables.md・p4-display-shell-004-tables.md | 合う（md なので check-contract は照らさない。この契約は固定しない。地図の style は 53 行より後ろなので、ふつうはずれない） |
| index.html:39 | «c62d6e46c13bb3ed» | p4-display-shell-003-tables.md | 合う（同） |
| index.html:42 | «1525994c6309eb02» | p4-display-shell-004-tables.md | 合う（同） |
| tokens.ts:11 | 引く所の «ce57ee5aba788937»、今の字は «0ec0eefed52a910f» | p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |
| tokens.ts:23 | 引く所の «422fc10a12d7c4be»、今の字は «e1909e09015f04d3» | p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |
| tokens.ts:24 | 引く所の «f320bbcb67a2b2d8»、今の字は «851daaa9a8ced6bb» | p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |
| main.ts:197 | 引く所の «98b2b291e420c41d»、今の字は «65c035752c324b5a» | p4-display-shell-003-tables.md・p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |
| main.ts:228 | 引く所の «79af1943bd394c0e»、今の字は «8c8ea2f5ef7ee688» | p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |
| index.html:53 | 引く所の «54e85a0310b2bab2»、今の字は «b74cdcf676d589d0» | p4-display-shell-004-tables.md | md の引用で、基点で既に合っていない。この契約は直さない |

- 実装の書き方（制約）: tokens.ts は 83 行より前で行の数を変えない（COLORS の 25 色は今の行の中で値を替える）。境の線の表は TOKEN_CLASS の宣言（基点の 84〜101 行）より後ろに置く。main.ts は 444 行より前で行の数を変えない（P4-MAP-001 の「行を足さない書き方」と同じ。行を足すなら同じ数を除く）。index.html は 22 行より前で行の数を変えない（地図の style は基点の 53 行より後ろ）。
- index.html の style には px と色の字を書けない（static.test.ts の「CSS に px と色の字を直に書かない」）。色は tokens.ts の値を CSS の変数か main.ts の style で入れる。
- «» の無い地の文の引用（check-contract は照らさない）: main.ts:10・:59・:190・:239（p4-display-shell-002・004 の表）、main.ts:245・:246・:248（p4-display-close-flush-002.json）、tokens.ts:40（p4-display-shell-002.json・004.json）、index.html:11・:21・:30・:41・:43（p4-display-shell-003・004 の表と json）は、それぞれ書かれた時点の木の行で、付け直さない。smoke.mjs:36（p4-eew-display-002-tables.md:389 の地の文。frame の差し替えの行）は、smoke.mjs の 36 行より前で行の数を変えなければ同じ行のまま。

## §7 一緒に改める字（配送の commit で統合担当が当てる）

本契約の実装の patch では書き換えない。配送の commit で統合担当が当てる。2026-12-17 の配送の commit で、p4-map.json:297 のほかを全部当てた（225 の行は p4-map-tables.md の §7 の「済み」へ移した）。どの行も 2026-12-17 にほかの契約が «» で引いていないことを grep で確かめた。

| 行 | 今の字 | 改め方 |
|---|---|---|
| p4-map-tables.md:149 | 「灰 `line-region` #767b80（DS-MAP-78。値は図の道具の値で、Pi の画面で決め直す）」 | #767b80 を #737a8c（DS-TOKEN-39）にし、区域の境の線は本契約 §2 の `line-region` の行 #999eac と足す。「Pi の画面で決め直す」は残す |
| p4-map-tables.md:151 | 「42・43: 暗い黄 #666100（DS-MAP-43）」 | `map-advisory` #6a5300（DS-COLOR-24・DS-TOKEN-39）にする |
| p4-map-tables.md:152 | 火山の 2 黄 250,245,0・3 橙 255,170,0・4 赤 255,40,0・5 紫 200,0,255、台風の「赤 255,40,0・黄 250,245,0 の 20%」 | 依頼の一覧に無かった行（起草で足した）。火山は `volcano-2` #f7ea5a・`volcano-3` #ffa51f・`volcano-4` #ee3018・`volcano-5` #d363fb（DS-MAP-107・DS-TOKEN-39）、台風は `typhoon-storm` #f54635・`typhoon-gale` #fff6a0 の 20%（DS-MAP-108）。数字の無い印の区分と色の割り当ては変えない（DS-MAP-107） |
| p4-map-tables.md:169 | 「予測の塗りの間に引く細分区域の境（0・網掛けの区域を含む）は `line` 1px」 | 「塗りの token ごとの境の線（本契約 §2、0・網掛けの区域は `line-region` の行）1px」にする。海岸と県境は `line`（値は #b1b7c8）のまま |
| p4-map-tables.md:180 | 「`line-region` #767b80 の 45 度の線」 | #737a8c にする |
| p4-map-tables.md:189 | 「暗い黄 #666100（図の道具の値。DS-OPEN-105）を tokens.ts に足し（地域の境の #767b80 は…）」 | 暗い黄を `map-advisory` #6a5300（DS-COLOR-24）に、#767b80 を #737a8c にする |
| p4-map-tables.md:225 | 「token `line-region`（#767b80）の定義」の行（DS-TOKEN の一覧に行が無い） | DS-TOKEN-39 の表に `line-region` の行ができたので、値を #737a8c にして §7 の「済み」へ移す |
| p4-display-shell-tables.md:41 | 「DS-TOKEN-01〜37 の名前と値」（DS:107〜:143） | 値の出どころに §23 を足す: 25 色は DS-TOKEN-39（DS:1257）、そのままの 13 色は DS-TOKEN-40（DS:1294）が後の決まり |
| p4-order-plan.md:178 | 「新しいディスプレイの震度 7 を紫 #b40068 に黄の太枠」 | #b40068 を #c01c92（DS-TOKEN-39）にする。黄の枠の値は #ffd84a |
| p4-eew-display-002-tables.md:230 | 「`ink-muted`（#aab3bb）」 | #acb2c0 にする |
| p4-map.json:297 | allowedPaths の「COLORS に line-region（#767b80、表 §3 の 9）を 1 つ足すだけ」 | 書き換えない（P4-MAP-001 が足した時の記録。書き換えると契約の自己 hash が変わる）。本契約が後の決まり |
