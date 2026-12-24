# P4-DISPLAY-CAPACITY-004 の設計の表 r0（E6 の試験を地震の行 55 行で照らす）

- 起草: 2026-12-17。基点 main `234f6152ec3cb7b6451b0761f16d2ea647570d8b`（branch draft/e6-55）。行番号はこの木の値。
- 材料: 資料 `2026-12-15-E6を55行で照らす下調べ.md`（作業ノート、repo の外。行番号は deliver/c0-quake24 `66866488` の木で、E6 の試験の file はこの木と差が 0 行）。
- 統合担当の決め（2026-12-17 20:2x）: 入力は資料 §5.1 の (a)（P4-DC4-D-INPUT=A）、改訂は新しい契約（P4-DC4-D-FORM=A）。利用者に出る差が無いので作者には聞かない。
- 印: 「量った」は記録にある実走の値、「導いた」は量った値と上界の足し引き（その組を流してはいない）。

## 0. 何を確かめるか

- 確かめるのは、本物の host を通した最後の snapshot で、地震の行が wire の上限 55 行のとき、地震の行に欠けも誤値も無いこと。
- 1 MiB に入ることの保証は変えない。上界 1,047,892（NEW_PATH_FIXED_BOUND 458,068 ＋ 9 × 65,536、`reconstruction/src/view-projector/display-wire.ts:743`）は算術（P4-DISPLAY-CAPACITY-001 の表 §2.1、`p4-display-capacity-tables.md:52`）と 55 行の型の最大の試験（P4-DW-AC04、`reconstruction/test/display-wire/display-wire.test.ts:72`〜`:73`）が持つ。script の後の数は P4-TSUNAMI-WIRE-001 で変わった。
- E6 は実の電文が出しうる形の入力で組むので、55 行にしても全体は 1 MiB から遠い（§3）。バックログ :28 の「1 MiB に入ることは計算でだけ保たれている」は、本契約の後も同じ。
- 利用者に出る差: 無い（試験と契約の字だけ）。

## 1. 入力と出力

| 項目 | 今（234f6152） | 本契約の後 |
|---|---|---|
| VXSE53 | 通常 9・訓練 9・試験 9 の 27 通 | 通常 37・訓練 9・試験 9 の 55 通 |
| 市町村 1,894 を持つ報 | 通常の 9 通 | 同じ通常の 9 通だけ（足す 28 通は持たない） |
| 発生時刻と報時刻 | 27 通とも atMs | 55 通とも atMs |
| EventID | `2099010109` ＋ 4 桁（区分の番号 × 9 ＋ 通し番号） | 55 通で互いに違う。VXSE62 の 2 通とも違う |
| VXSE62 | 2 通（通常、EventID の 4 桁は 0020・0021） | 2 通（EventID だけ VXSE53 と重ならない値に替えてよい） |
| 地震の群の通数／E6 の全体 | 29 ／ 546 | 57 ／ 574 |
| 地震の群の受信の幅（先頭の報時刻から） | 1.0〜3.8 秒、次の群の先頭は 4 秒後 | 1.0〜6.6 秒、次の群の先頭は 7 秒後 |
| 最後の受信（START から） | 約 286.3 秒 | 約 289.3 秒 |
| wire の rows | 27 行 | 55 行（上限ちょうど） |
| wire の heldRows | 27 | 55 |

- 持つ行の上限は通常 256・訓練 9・試験 9（`reconstruction/src/units/seismic/seismic-unit.ts:54 «21cd39e6999a9aa8»`、P4-UQR3-D-LIMIT=A）。訓練・試験は上限ちょうど。
- 受信の時刻は試験の時計（display-capacity-manifest.test.ts の :400 と :409）から計算した（導いた・流していない）。1 通の受信は、前の受信の 100 ms 後・報時刻の 1 秒後・Control/DateTime の 1 秒後の最も遅い時刻で、次の群の先頭は最後の受信の次の整数秒。写しの Control/DateTime は、VTSE51（32-39_11_03）が報時刻の 46 秒後、VPBS50（82_01_01）が 55 秒後で、ほかの群の写しは報時刻と同じ。群の先頭は E4 0・E5 2・地震 50・U-B 54・U-R 136・E3 149・VPWW57 の初報 271・取消 279 秒で、最後の受信は 286.3 秒。55 行では地震の群の最後の受信が 3.8 秒から 6.6 秒になり、U-B から後の 5 群が 3 秒ずつ後ろへ動く（E3 は群の中の 0・60・120 秒の差を保つ）。
- 3 秒動いても、EEW の現在の表示の 600 秒（`reconstruction/src/domains/eew/eew.ts` の :266 の CURRENT_MS と :602）の内で、U-W の通知の 60 秒（`reconstruction/src/view-projector/view-projector.ts` の :45 の TTL）は VPWW57 の群と最後の受信が同じ幅だけ動くので、期待は変わらない。EEW の受信（1.0〜1.5 秒）から最後の受信まで約 289 秒で、600 秒の内。
- wire の行の上限は 55（`reconstruction/src/view-projector/display-wire.ts:34 «e2945bc0fab0eedd»`、P4-UQR3-D-WIRE-ROWS=A）。heldRows は 3 区分を合わせた持つ行の数（同じ file の `:700 «766d08493f4af5d7»`）。

## 2. 既存の試験の期待を変える所

| file | 試験 | 今の期待 | 後の期待 | 変える理由 |
|---|---|---|---|---|
| `display-capacity-manifest.test.ts`（今の :595〜:598） | P4-DC-T06 の E6（P4-DC2-T02） | rows の [operation, eventId] の集合が、区分ごとに 9 行の 27 件と一致 | rows の [operation, eventId] の集合が入力の 55 件と一致し、heldRows は 55 | C0（P4-UQ-QUAKE-ROWS-003）で wire に載る地震の行の上限が 55 行になったのに、他分野と同時に最大の量を流す E6 は 27 行のままで、その上限の行数を通っていなかったため |

## 3. 変えない期待と見込み

E6 の it の expect のうち、地震の行の 1 つ（§2）のほかは字も値も変えない。
根拠の列の「読んだ・変わらない」は 234f6152 の行を開いて確かめた読みで、55 行の入力では量っていない。
落ちたら期待を合わせずに止める（P4-DC4-AC03）。

| expect（今の行） | 期待 | 見込みの根拠 |
|---|---|---|
| :575〜:577 | 件数 [256, 120, 64, 64, 64] | 読んだ・変わらない: 画面の通知を作るのは U-E（新しい報・警報への切り替え）と U-W・U-F の取れなくなった知らせだけで、U-Q の報は通知を作らない（`view-projector.ts` の :828〜:855）。件数は地震の群の外 |
| :580〜:581 | digest は 11 unit がそれぞれ 3 件・omitted の値が [1]、進み具合が null でない | 読んだ・変わらない: digest は起動の辿りの結果で 1 回作り（`host.ts` の :564・:568〜:571、:575 は辿りの後の freshness の開始）、live で受けた id は数える前に除く（`composition-root.ts` の :1923 の withoutReceived）。unit の順と要求の間は `recovery.ts` の :16・:20。omitted は候補の headType ごとの数（同じ file の :501〜:502） |
| :587 | 要約の前の全体 > 1,048,576 | 量った: 27 行で 1,624,906（002 の P4-DC2-AC05 (7)、`p4-display-capacity-002.json` の :292、2026-12-08）。行を足すと増えるだけ |
| :589〜:590 | 要約は B の順で [briefing, flood]、U-W は full で 65,536 を越える | 導いた: 足す 28 行は 1 行が型の最大 1,719 byte（`p4-uq-quake-rows-003-tables.md:135` の §2 の「1 行の最大」）を越えないので、U-Q の増えは 28 × 1,719 ＝ 48,132 以下。27 行の E6 の全体 383,232（002 の P4-DC2-AC05 (7)）に足すと 431,364 以下。briefing だけを要約にした全体は約 1.22 MB で 1 MiB を越える（資料 §3 の導いた値）。読んだ・変わらない: 要約は 9 分野を B の順に見て、全体が 1,048,576 以下になった所で止め、65,536 以下の分野は飛ばす（`display-wire.ts` の :1074〜:1078）。地震は保護分野で、この繰り返しの外 |
| :591 | 全体 ≦ 1,048,576 | 同上（431,364 以下） |
| :592 | 長周期 2 件・omittedLongPeriods 0 | 読んだ・変わらない: 長周期は VXSE62 の記録だけから並べ（`display-wire.ts` の :664〜:671）、wire はその先頭 2 件と残りの数（:704〜:705）。VXSE62 の 2 通は変えない |
| :593〜:594 | E4・E5 の期待集合 | 読んだ・変わらない: 地震の群の外。EEW のカードは報時刻と受信時刻の早い方から 600 秒まで現在の表示に残り（`eew.ts` の :266・:602）、最後の公開が 3 秒動いても（§1）その内 |
| :599〜:600 | 地震の合成は市町村 1,894・unknownAreas 0 | 読んだ・変わらない: 合成は通常の報の市町村の塗りを足し合わせる（`display-wire.ts` の :658〜:662）。市町村の要素の無い報は塗りも既知でない区域も足さない（:627〜:631）。足す 28 通は市町村を持たない |
| :601〜:602 | 津波の観測の 66 区域 | 地震の群の外 |

## 4. 変える範囲と «»

| file | 変える所 | 行の数 | 引かれ方 |
|---|---|---|---|
| `reconstruction/test/display-wire/display-capacity-manifest.test.ts` | :242〜:243（コメント）、:246〜:253（quakeInputs）、:595〜:598（地震の行の期待とコメント） | :1〜:594 は変えない（配送済みの契約の字〔JSON と md〕の行番号の引用を古くしないため）。:595〜:598 は変えてよい | «» で引く行は 0 本（234f6152 の reconstruction/ と docs/ を python で数えた）。«» でない字の引用: `p4-uw-area-kind.json` が E3 の it を :508〜:522、P4-DISPLAY-CAPACITY-002 の Q-DC2-DELIVERY (1) が :589 |
| `reconstruction/src/**` と `reconstruction/test/seismic-unit/seismic-fixture.ts` | 変えない | — | 本契約の «» は `seismic-unit.ts:54`、`display-wire.ts:34`・`:700`、`seismic-fixture.ts:72` を引く。実装はどれも動かさない |
| 表 §6 の 5 file（⑦⑧ は ③④ と同じ p4-display-capacity-002.json） | 配送で統合担当が行の中を書き換える | 変えない | ほかの契約がこれらの file を «» で引くのは `p4-display-capacity.json:453`、`p4-display-capacity-tables.md` の :29・:65・:181 の 4 本で、書き換える行と別。本契約も `p4-uq-quake-rows-003.json:447` を «» で引く。⑥ は同じ file の :229 なので、行を足すと本契約の check-contract が FAIL する。付け直しは 0 本 |

## 5. 時間

| 何 | 値 | 印 |
|---|---|---|
| 今の E6 の通数 | 546 | 読んで数えた（資料 §2） |
| CI の E6 の実時間（main 485b30ae の run を 3 回、E6 の入る 4 job の 12 本） | 最大 74,298 ms（node 24）、最小 28,038 ms | 量った（002 の Q-DC2-DELIVERY (8)） |
| Mac mini のゲートの E6 | 27.6〜28.58 秒 | 量った（バックログ :616 と、試験の file の :347 のコメント） |
| E6_TIMEOUT_MS ／ 本体の待ち | 120,000 ／ 115,000（E6_TIMEOUT_MS − 5,000） | 作者裁定「120 秒のままにする」（2026-12-09、002 の Q-DC2-DELIVERY (8)） |
| 55 行の入力（574 通）の E6 の実時間 | 量った: 試験の行の ms の中央値 19,110（§7、P4-DC4-AC04） | — |
| CI の node 24 の E6（同じ commit の 6 本） | 36,397〜74,298 ms | 量った（002 の Q-DC2-DELIVERY (8)） |
| 見込みの比 | 574 ÷ 546 ≒ 1.051（74,298 × 1.051 ≒ 78,100 ms） | 導いた（通数の比、量っていない） |
| 理論上の限度 | 1.547（115,000 ÷ 74,298。CI の最大をこの比で伸ばすと本体の待ちの余りが 0） | 導いた |
| 止まる条件 | Mac mini で 2 つの木を交互に 3 回ずつ流した中央値の比 ＞ 1.20 | 統合担当の決め（2026-12-17）。CI の揺れが 1.547 より大きく、1.547 では止める決まりが働く前に CI が赤になりうるため |
| 量りの命令 | 各木で `./node_modules/.bin/tsc --project reconstruction/tsconfig.json` の後に `./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts reconstruction/test/display-wire/display-capacity-manifest.test.ts -t 'E6:' --maxWorkers=2` | — |

- 前例: CI の node 24 で E6 が 53 秒の期限に届かず main が赤になった（バックログ :619、2026-12-09）。
- 2026-12-09 の作者裁定「120 秒のままにする」は 546 通の E6 で受けた危険で、足す 28 通の分は含まない。

## 6. 配送で統合担当が当てる原文の改訂

どれも行の中の書き換えで、行の数は変えない。
「今の字」は各 file の中で 1 か所だけ（234f6152 で数えた）。

| 番 | 場所 | 今の字 | 後の字 |
|---|---|---|---|
| ① | `p4-display-capacity.json` :366（P4-DISPLAY-CAPACITY-001 の AC06 (1) の E6） | U-Q は B0 の行数の上限（区分ごとに 9 行〔P4-UQ-QUAKE-ROWS-001。P4-UQ-QUAKE-ROWS-003 の後は wire の地震の行の最大は 3 区分を混ぜた先頭 55 行で、E6 の 27 行の組は最大の形でなくなった。E6 の試験は P4-UQ-QUAKE-ROWS-003 の範囲の外で 27 行のまま。55 行の型の最大は P4-DW-AC04 の試験と script が持つ〕、既知の市町村 1,894 の合成、長周期の見出し 2 件） | U-Q は wire の地震の行の上限 55 行の組（通常 37・訓練 9・試験 9 の同じ発生時刻の報〔P4-UQR3-D-WIRE-ROWS=A。P4-DISPLAY-CAPACITY-004 で区分ごとに 9 行の 27 行から改めた。55 行の型の最大は P4-DW-AC04 の試験と script が持つ〕、既知の市町村 1,894 の合成、長周期の見出し 2 件） |
| ② | `p4-display-capacity-tables.md` :185（001 の表 §8 の E6） | U-Q は B0 の行数の上限（区分ごとに 9 行〔P4-UQ-QUAKE-ROWS-001。P4-UQ-QUAKE-ROWS-003 の後は wire の先頭 55 行が最大の形で、E6 の 27 行の組は最大でない〕、既知の市町村 1,894 の合成、長周期の見出し 2 件） | U-Q は wire の地震の行の上限 55 行の組（通常 37・訓練 9・試験 9〔P4-UQR3-D-WIRE-ROWS=A。P4-DISPLAY-CAPACITY-004 で 27 行から改めた〕、既知の市町村 1,894 の合成、長周期の見出し 2 件） |
| ③ | `p4-display-capacity-002.json` :303（002 の AC06 (5)） | 地震の区分ごとの 27 行〔P4-UQ-QUAKE-ROWS-003 の後は wire の行の最大が 3 区分を混ぜた先頭 55 行。E6 は 27 行の組のまま照らす〕 | 地震の 55 行〔P4-DISPLAY-CAPACITY-004 で 27 行から改めた。入力は通常 37・訓練 9・試験 9 で、wire の rows の [operation, eventId] の集合が入力の 55 件と一致し、heldRows は 55〕 |
| ④ | `p4-display-capacity-002.json` :330（P4-DC2-T02 の behavior） | 地震の 27 行〔P4-UQ-QUAKE-ROWS-003 の後も E6 の組は 27 行〕 | 地震の 55 行〔通常 37・訓練 9・試験 9、heldRows 55。P4-DISPLAY-CAPACITY-004 で 27 行から改めた〕 |
| ⑤ | `p4-uq-quake-rows-003-tables.md` :257（表 §7） | 55 行（配送で当てなかった。理由は Q-UQR3-DELIVERY の (1)） | 55 行（C0 の配送では当てなかった。理由は Q-UQR3-DELIVERY の (1)。P4-DISPLAY-CAPACITY-004 で通常 37・訓練 9・試験 9 の 55 行にした） |
| ⑥ | `p4-uq-quake-rows-003.json` :229（Q-UQR3-DELIVERY の closed (1)） | （55 行で照らす仕事は統合担当がバックログに足す） | （55 行で照らす仕事は統合担当がバックログに足す。後に P4-DISPLAY-CAPACITY-004 で当てた） |
| ⑦ | `p4-display-capacity-002.json` :147（002 の operationContract の rule） | 地震の VXSE53 は通常・訓練・試験 9 通ずつ（display-capacity-manifest.test.ts の quakeInputs。市町村は通常の報だけ） | 地震の VXSE53 は通常・訓練・試験 9 通ずつ〔P4-DISPLAY-CAPACITY-004 で通常 37・訓練 9・試験 9 に改めた〕（display-capacity-manifest.test.ts の quakeInputs。市町村は通常の報だけ） |
| ⑧ | `p4-display-capacity-002.json` :292（P4-DC2-AC05 (1)） | 地震 29（VXSE53 27・VXSE62 2） | 地震 29（VXSE53 27・VXSE62 2〔P4-DISPLAY-CAPACITY-004 で地震 57・VXSE53 55 に改めた〕） |

- ⑦⑧ の行を «» で引く行は無い（234f6152 の reconstruction/ と docs/ で `p4-display-capacity-002.json:<行> «` を数えて 0 本）。
- 当てた後に `p4-display-capacity.json`・`p4-display-capacity-002.json`・`p4-uq-quake-rows-003.json` の meta.sha256 を取り直す。
- 002 の P4-DC2-AC05 (7)（:292）の量った値（27 行、2026-12-08）は配送の記録なので改めない。

## 7. 55 行で量った値（配送で書く）

| 何 | 値 |
|---|---|
| E6 の実時間（Mac mini、baseOid の木 3 回・直した木 3 回） | 試験の行の ms の中央値 17,559 → 19,110（比 1.088）。6 回の値は p4-display-capacity-004.json の Q-DC4-DELIVERY |
| T01 の parts（common・notices・earthquake・total・full） | 19,103・30,286・67,118・404,118・1,645,792（Q-DC4-DELIVERY） |
| 要約になった分野 | briefing と flood（:589〜:590 の expect が直した木で緑、Q-DC4-DELIVERY） |
| CI の E6 の入る 4 job の E6 の ms | （配送の後） |

## 8. 資料と今の main で違っていた所

- 資料の行番号の木（66866488）と 234f6152 で、E6 の試験の file の差は 0 行。資料の引く行は全部同じ位置にあった。
- 資料 §3・§6 の「002 の AC04 (7) の量った値（1,624,906・383,232）」は、002 の P4-DC2-AC05 (7)（`p4-display-capacity-002.json` の :292）にある。
- 統合担当の r2 の依頼の「最後の公開は START から約 186 秒後 → 約 189 秒後」は、002 の P4-DC2-AC05 (5) の記録（最後は 13:03:05.3）と合うが、その記録は受信の時計に Control/DateTime を入れる前（4 巡目）の形。今の試験（:400、P4-DC2-AC06 (2)）の時計では、VTSE51 と VPBS50 の写しの Control/DateTime で約 286 秒後から約 289 秒後になる（計算）。3 秒動くことと、期待が変わらないことは同じ。
- 資料 §3 の上界 1,038,492（448,668 ＋ 9 × 65,536）は C0 の木の値。234f6152 の NEW_PATH_FIXED_BOUND は 458,068（`display-wire.ts:743`）で、上界は 1,047,892（001 の表 §2.1 の :52 と同じ）。
- 資料 §3 の「U-Q の増えは 48,250 以下」は C0 の上界の増え（行の分 48,132 と heldRows・droppedOld の 118）。足す 28 行の分は 48,132 以下で、本表 §3 はこちらを使った。
- 資料の `display-wire.ts:34` の path は `reconstruction/src/view-projector/display-wire.ts`。
- 資料 §8.1 の ① の後の字は、「（」が 1 つで「）」が 2 つあり対応しない。本表の ① は内側を〔〕にした。② も同じ形にそろえた。
- 資料 §8.1 の ①〜⑥ の今の字は「…」で略していた。本表の今の字は 234f6152 の行から写した全文。
- バックログ :29 は契約を p4-display-capacity-003 と書くが、003 は draft/flood-summary の起草が使っている（Q-DC4-ID）。
- 53 秒の前例はバックログの :619（:618 ではない）。
