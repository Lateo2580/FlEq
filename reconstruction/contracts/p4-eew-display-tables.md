# P4-EEW-DISPLAY-001 発注 1a の表（下書き、baseOid は未割り当て）

本契約 `p4-eew-display.json` の条文が引く表。起草は 7ab3a007（main と同じ）の木で行った。
行番号は 7ab3a007 の行。DS は版 51（`~/dev/fleq-s0-draft/.tmp-s0/ds-v51/`、repo の外）。
版の記録は §0 の版の表。

## §0 出どころの書き方

| 版 | 直した所 |
|---|---|
| r2（2026-12-07） | 94bcc945 のレビュー 2 本（ヘルツ thread 01a24d92 と契約適合の子、どちらも NO-GO）の指摘と、作者 2026-12-07 08:00 の裁定を当てた |
| r3（2026-12-07、df8f216c） | カードの状態の置き場（§9.1、P4-EEW-D-CARD-STATE）と 6 状態 × 14 出来事の表（§9.2）を足した。AC は 2 巡目の字のまま |
| r4（2026-12-07） | dot のモデル検査（agent-mailbox の 2026-12-07-e0-card-state-model-check の result/report.md、J1〜J8）と作者 12:4x の裁定を当てた。§9.1: 採用の番号 adoptedSeq をやめ、(c)(d) で終端の current は EventID に 1 つでほかの current と並ばない形にして、勝ち手は「終端の current、無ければ今の cardEntry」にした（J1・J2）。閉じた印を（運用区分・EventID）ごとに持ち、終端→終端で引き継ぐ（J4）。1 回の公開の差分を全部当ててから EventID ごとに 1 回決める（複数 family の行）。消えたカードの一覧の U-E の分をカードごとに 1 件にした（J7）。同じ報の受け直し（J8）・配送の上限（J5）・比べで終端の current を前の current に数えないこと・(c)(d) で消した family の gate の currentUntil を書いた。§9.2: 照合で残ったマスと J4・J6 のマスを直した。§9.3: B に確定。AC01・AC03・AC05・AC07 と testMapping を §9 に合わせて書き直し、P4-EEW-D-CARD-WINNER と P4-EEW-D-UQ-CLOSED-LATCH を消した。作者に聞く分岐を 5 つ足した（P4-EEW-D-CLOSED-SPAN・OLDER-AFTER-TERMINAL・LATE-CANCEL・CANCEL-UQ・REFINAL）。r4 の規則で dot のモデルの写しを長さ 5 まで回し直した（§9 の頭） |
| r5（2026-12-07） | b8e094bf のレビュー 2 本（ヘルツ thread 01a24ed8 の NO-GO と契約適合の子の条件付き GO）のうち、作者に聞く分岐の答えに依らない指摘を当てた。条文は作者に聞く分岐の推奨の組（OLDER-AFTER-TERMINAL=B・LATE-CANCEL=A・CLOSED-SPAN=A・CANCEL-UQ=A・REFINAL=B・CANCEL-AFTER-EXPIRY=A）だけで成り立つ形に書き、推奨でない側を選んだら改める所は Q-EEW-CARD-AUTHOR に並べた。OLDER-AFTER-TERMINAL の B を期限の過ぎた最終報より先に当てる（§3、§9.1 (d)、§9.2 の頭の注）。受け直しの無音を通知済みの版に限り、horizon を通る時だけ作り直す（§9.1 (j)）。CANCEL-UQ の A に合わせて §4.3 と通常×取消を直した。待ち・7 件目で外した鍵が U-Q で閉じた時の一覧の 1 件（§9.1 (i)）と、1 回の公開で複数の鍵が消える時の空いた段の埋め方（§4.2）を今の動きのまま書いた。作者に聞く分岐 P4-EEW-D-CANCEL-AFTER-EXPIRY を足し、07:06 の問い 9 の A の引用を再起動の場面に絞った。r5 の規則で dot のモデルの写しを回し直した（§9 の頭） |
| r6（2026-12-07） | daaa22a0 のヘルツの再レビューで残った P2 2 件を当てた。gate が無く印の記録だけの同じ版の受け直しが horizon で拒まれた時は、今の current・表示を変えない（別の family の current が残る。§9.1 (j)、§9.2 の通常×horizon）。admitIntents が収めない取消で音が出ないことを、intent が音の配送になる境界（`composition-root.ts` の notificationAdapter.run）で見る試験を足した（AC01 (7)、T01、`notification-wiring.test.ts` を allowedPaths に）。作者に聞く分岐は推奨の組のまま |
| r7（2026-12-07） | 作者 2026-12-07 14:38 の裁定（6 問すべて推奨）を当てた。6 つの分岐を確定にし、Q-EEW-CARD-AUTHOR を閉じた（推奨でない側を選んだら改める所の一覧は消した）。条文の中身は変えず、「作者に聞く」「作者の答え待ち」「推奨 A・B」の字を裁定の記号に直した。§0 と §1 に 14:38 の行を足した |
| r8（2026-12-07） | b66c56b0 のヘルツの全体レビュー（thread 01a24f10、NO-GO、P1 1・P2 5）を当てた。規則ごとに文を足す直し方をやめ、§9.1 の規則を当てる順を (m) の 1 か所に書き、ほかの所の「〜より先に当てる」の字は消して (m) を指した。P1（再起動の後の同じ最終報の受け直しで、REFINAL の B の「別の family の current は消す」と OLDER-AFTER-TERMINAL の B の「終端の current を消さない」が同じカードに別の答えを出す）は、統合担当の決め（2026-12-07 14:58）で残る別の family の current の 2×2 の表にした（§9.1 (l)、P4-EEW-D-REFINAL-OTHER）。期限と次の報が同じ公開に入るときの閉じた印の区切り（(m) の 8）、無し×最終報の U-Q 先着、(j) の末尾の取消の再送の音、notification-wiring の列の組み方、T05 の差分の順を直した。§9.2 の全マスに当たる §9.1 の規則は表にして数えた（報告用の控えで、repo には入れない）。r8 の規則で dot のモデルの写しを回し直した（§9 の頭） |
| r9（2026-12-07） | r8 の品質レビュー（ヘルツ thread 01a24f10、NO-GO）の P2（同じ公開で F43→N43→F43 と通常を挟むと閉じた印が外れない）を受け、作者 2026-12-07 16:21「回線復帰の待ちとdotへの依頼については、どちらも推奨でどうぞ。」（判断カード `2026-12-07-E0-1a-1回の公開に受理が2つ入る場面.md`:13、A）で頼んだ dot の 2 回目のモデル検査（agent-mailbox #19 の `requests/fleq/2026-12-07-e0-card-state-model-check-2/result/report.md`、756b8221）の推奨を当てた（採ったのは統合担当）。閉じた印を、公開の U-E と U-Q の差分の列の区切りごとに畳み込む形にし（§9.1 (m) の 8、P4-EEW-D-CLOSED-FOLD）、(m) の 8 の「current が 0 になった所」の特別扱いと (m) の 9 の「公開の末尾の U-Q の記録で決め直す」字を消した。公開の区切りによらない物を閉じた印と表示の対象の鍵の集合に絞り、段・札・待ち・一覧は各公開の規則で違ってよいと書いた（§9.1 (h)）。(h) の保持を「current が残り、公開の末尾で閉じていない鍵」に限った。dot の J8 を gate のある duplicate と印だけの再送に分けた（§9.1 (j)）。通知の保証の範囲を intent までに限った（§9.1 (k)）。§4.3 の「その時点」を (m) の 8 の区切りに揃えた。§4.2 の 1 回の公開に入る経路を名指した。dot のモデルの写しで r9 の畳み込みを流した（§9 の頭） |
| r10（2026-12-07） | 39ef959d のレビュー 2 本（ヘルツ thread 01a24f92 の条件付き GO、P2 5 件と、契約適合の子の条件付き GO、P2 1 件・P3 6 件）を当てた（統合担当、17:29）。Control/DateTime の読めない再送は held で未確認の印の表示差分が出る（§9.1 (j) ①・(m) の 2）。一覧の理由と ref を鍵の最後の current が消える差分で決めた（§9.1 (i)）。待ちの鍵の警報への昇格を (h) の位置の保持より先にした（§9.1 (h)）。公開の費用の第 1 項を選び出す前の全差分の数にした（AC07）。T01 の音の配送の列で X の desktop の intent を先に失効させ、作る差分を消す差分より前に出す順を見る列を足した。T09 に勝ち手だった current を消す差分が 2 つの列を足した。P3: 区切りによらない物に勝ち手を足し、入力の種類に unreadable を足し、(m) の 8 の取り直しは U-Q の差分だけと書き、閉の行の (m) の 8 の繰り返しを消した |
| r11（2026-12-07） | 1e08b227 のヘルツの再レビュー（条件付き GO、P2 1 件）を当てた（統合担当、17:33）。current が残り U-Q で閉じて一覧に載せる時の ref を、閉じた時点の U-E の勝ち手の subject と書いた（§9.1 (i)、T09）。T05 の待ちの鍵の昇格と新しい警報の鍵が同じ公開に入る 2 つの順の期待を書いた |
| r12（2026-12-09） | 判断カード `2026-12-07-E0-1a-後の裁定の照合.md`（e7386eac の契約と表を照らした物）を当て、Q-EEW-LATER-RULINGS を閉じた（統合担当、2026-12-09 02:52）。R3 の「取消でないカードが 0 枚」・取消のカードを上・合わせて 3 枚を越えるなら移さないは 18:49 の問い 1 の ★ 案イ、R4 の取消のカードを数えるは 16:01 の問い 1 の ★ 案アで裏付けた（§0・§4.1）。右の列の最後の生きているカードが取消になった時は R3 を当てない（P4-EEW-D-R3-ON-CANCEL、照合のカードの「残り」の ★A。r12 では統合担当の決めとしたが、画面の出方が変わるので 2026-12-09 03:00（12-08 夜からの走行）で起草案に戻し、Q-EEW-INTEGRATOR-DRAFTS に足した）。「（運用区分によらず）」は P4-EEW-D-R5-FIRST の起草案のまま。§7 の 4・17 の字を改めた |
| r13（2026-12-09） | 統合担当の起草（2026-12-09 22:31、作者の裁定待ち）。仮定震源要素の報の生きているカードの epi の扱いを作者の分岐 P4-EEW-D-ASSUMED-EPI に足し（A は wire が null で送る、B は発注 1b・発注 2 が読まない。統合担当の起草の推奨は A）、AC03 (1) の末尾から指した。仮定震源要素の報で値の札を出す区域を Kind/Code の 09・19 で見分けてよいかを Q-EEW-PLUM-AREA（spec:449 の DS-OPEN-35、owner user、発注 1b を止める）に足した。条文の規則は変えていない。追記（統合担当、2026-12-09 夜）: P4-EEW-D-ASSUMED-EPI を統合担当の決めで A に確定した（両案とも正しく作れば画面は同じで、見た目の分岐ではない。作者 2026-12-09 21:41 の「★見た目以外は推奨で」に当てた）。AC03 (1) の末尾を A の字にし、表 §5 に `display-wire.test.ts`:458、表 §7 の 21 に `p4-display-wire.json`:636・計画:256 の改訂を足した。最大予測震度のみの報（detectOnly）は A の条件に含めない（wire は detectOnly の報の mag・depth を null にしておらず、既存の契約も A15b を仮定震源の報に限る）。Q-EEW-PLUM-AREA が止めるのは発注 1b だけにし（artifactRequirements の止める問いから外した）、requiredEvidence に気象庁のサンプル 37_01_02 の Kind/Code 19 と ArrivalTime の事実を書いた。追記（2026-12-09 夜、ヘルツの起草レビュー）: P4-EEW-D-ASSUMED-EPI の A と AC03 (1) を「assumed が真の報は、最終報のカードを含め epi を null で送る。取消は従来どおり null」にそろえた（最終報のカードは §4.3 の生きているカードに入らないが §3 で最長 2 分残るため）。Q-EEW-PLUM-AREA の問いを「09・19 に厳密に限るか、末尾 9 を採るか、コードの無い区域をどう出すか」に広げ、`display-wire.ts`:87 の末尾 9 の読みと 77_02_01 の区域 360（Condition はあるが ks が null）の 2 つの事実を足し、カードの区域の行では元の Condition を見分けられず区域詳細では読めると直し、写す先に `p4-display-wire-tables.md`:268 を足した。§7 の 21 に `p4-display-wire.json`:767（P4-DW-T09）を、§5 と allowedPaths に `display-wire.ts`:198・`display-wire.test.ts`:454 のコメントを足した。reason の `cli-terminal-output.md`:906 の引き方を記録の字に合わせた。detectOnly を A に含めないことと、発注 1b・発注 2 がその報で隠す物を outOfScope の 2 行に申し送った。決めは変えていない |
| 点検（2026-12-10） | 作者 2026-12-10 07:57 の答えで P4-EEW-D-TRAINING-COUNT を A、P4-EEW-D-R3-ON-CANCEL を A に確定し（§1、§7 の 4・5）、Q-EEW-TRAINING-COUNT を閉じた。AC04 (2) を A の字にした。§6 の数を 03a27e34 で数え直し、`removal-loss.test.ts` の行と P4-REMOVAL-LOSS-002 の付け直し（§6、§7 の 22）を足した。P4-EEW-D-BASE の reason に P3-LIFE-D-SKEW を書き足した。P4-EEW-D-CANCEL-CONTENT の reason と §8 の `owner-runtime.ts`:1023、Q-EEW-PLUM-AREA の :1025 を今の行（:1033・:1035）に直した。questionResolutions に r13 の起草レビュー（Q-EEW-REVIEW-R13）を足した |
| 点検の続き（2026-12-10） | 作者 2026-12-10 の 3 回目（08:26 より前）・4 回目（08:35 より前）の答え（判断カード `2026-12-10-E0-1a-朝の問いと005の字.md`:29〜:32・:38〜:40）で P4-EEW-D-CANCEL-SPLIT・CLOCK-MARK・REMOVAL-REASON・SEVENTH-ORDER・WAIT-ORDER・R5-FIRST・REMOVAL-CARD を A に確定し（kind を作者に。答えの場面に入らない所は統合担当の決めと書き分けた）、ほかの起草案 15 本を統合担当の決めで A に確定した（同じカードの :44〜:45、発注前点検のカード §5）。decisionBranches の起草案は 0 本。Q-EEW-INTEGRATOR-DRAFTS を閉じた。artifactRequirements の止める物を、図の問いが 1a を止めない形（発注前点検のカード §6）に直した。§1 に 7 行を足し、§4.1 の R3・R5、§4.2、§7 の 10・11、§9.1 の見出しの「起草案」の字を確定の字にした。P4-EEW-D-CANCEL-TEXT の reason に作者 2026-12-06 12:36 の字（spec:150）を、P4-EEW-D-AREA-HALF の reason の「表 §7 の 9」を 11 に、P4-EEW-D-FINAL-VICTIM の reason の「起草案」の字を直した。条文の規則は変えていない |
| r16（2026-12-10 09:52） | 発注 1a の実装（base bb20b641）が blocked で止まった所を閉じた（統合担当）。表 §5 に無い既存の試験 13 件（eew-unit.test.ts 9 か所・shared-runtime.test.ts・telegram-gen.test.ts・view-alert-text.test.ts・snapshot-sse/corpus.test.ts）を §5 に足し、新しい期待は条文から決まる値で数は実装担当が回して確かめる形にした。§5 の r4 の注と §9.1 の末尾の「corpus は変わらない」は手で組んだ corpus.test.ts の 3 つの it を数えていなかったので直した。区分の読めない起動で最終報が別の family の生きているカードを消す形を、作者 2026-12-10 の 5 回目の答え（09:46 より前）で P4-EEW-D-MIXED-FINAL=A に記録し（§0・§1）、§3 の view の注の「旧の画面と要約の件数を今のまま保つ」を改めた。`eew.ts`:493〜:494（held の写し）と `display-wire-fixture.ts`:101（covering() で終端の current を view に入れない）を allowedPaths と §5・§6 に足した。実装担当の読み 2 つ（§4.2 の段 1・段 2 の順は取消・最終報になった差分を wire が受けた順、§4.3 の取消のカードの形は初めて取消になった公開の末尾で決める）を統合担当の決めで書いた。§7 に 23〜29（他の契約の「終端で current が空」の字）を足した。§8 に終端の current を生きている event として読む 2 か所を範囲の外の残存として書いた |
| r18（2026-12-10） | ヘルツの r16・r17 のレビュー（thread 01a25d87、NO-GO、P2 5 件・P3 1 件）と、実装の品質レビュー（thread 01a25d88）が出した取消のカードの形の場面を当てた（統合担当、Q-EEW-REVIEW-R16）。r17（b37deaf8）は T10 と :448 の字だけを直した版。§7 に 30〜35（P3-LIFE の AC01・SEM-01・AC12、P3-ESC-AC03 (5)、P3-ERC-AC01 (2)、P3-NL-AC04 (3)(5) の「終端で current が空」「current は 10 分」の字）を足し、§3 の終端の期限の行から 30 を指した。§8 の残存に、最終報だけの地震で旧の画面の確認状態が 2 分後に「一部確認」から「未確認」に戻る列を時刻つきで書いた。P4-EEW-D-MIXED-FINAL と §3 の view の注の適用条件を「同じ運用区分・EventID の両 family が期限内に U-E に届いた時」に広げた（決めは A のまま）。T10・§9.2 の切れ×duplicate を時刻の読める取消に限った。§4.3 の取消のカードの形を解く区切り（画面から外れた時と公開の末尾で取消でない報に戻っていた時）を書き、T03 に場面を足した。allowedPaths と §5 の `eew-unit.test.ts`:1477〜:1482 から入力の :1480〜:1481 を外し、`telegram-gen.test.ts`:140・:188 の期待を terminal まで照らす形にした。契約適合レビュー（GO）の P3 2 件で、eew.ts の新しい関数の置き場を実装どおり file の末尾（:836 の export の行の後ろ）に直し、`snapshot-sse/corpus.test.ts`:158 のコメントを allowedPaths と §5 に足した |
| r19（2026-12-10 11:22） | 実装の品質レビュー 2 巡目（ヘルツ thread 01a25d88）の後に表を作り、字の無いマスが 3 つ出た所を閉じた（統合担当、Q-EEW-IMPL-R19）。作者 2026-12-10 の 6 回目の答え（11:20 より前）で、閉じた後に戻った鍵の待ちの届いた順を戻った時にし（§4.2 の待ちの順、P4-EEW-D-WAIT-ORDER）、同じ公開の中の終端 → null → 同じ種類の終端で段 1・段 2 の順を進めない形にした（§4.2 の段 1・段 2 の順。取消に広げたのと、始まりと終わりで種類が違う時の数え方は統合担当の決め）。段 4 の昇格を公開の始まりと終わりの勝ち手で決め、差分の列の位置を勝ち手が警報になった最後の差分にした（§4.2・§9.1 (h)、統合担当の決め）。AC05 (1)(2)(5)、T05 の 3 つの場面、P4-EEW-D-WAIT-ORDER・SEVENTH-ORDER の ruling、§0・§1 の作者の字を足した |

- 作者の裁定と書くのは、作者の字（「」）を file:行で引ける物だけ。
- 本契約が新しく写す作者の裁定は 8 つ（2026-12-06 16:01・18:29・18:49 の 3 つの返事は下の別の項）。判断カードは repo の外（`~/Obsidian/Liebe/Artifacts/FlEq/判断カード/`）なので evidenceRefs には入れない。
  - 作者 2026-12-07 07:06「e0-1a-text のうち2はA、7はB、他は推奨で進めてください。」（`2026-12-07-E0-1a-字で聞く問い.md`:16。採った案の字は :18〜:28 の表〔リーベの字〕、「起草で当てること」:30〜:33 はリーベの読み）
  - 作者 2026-12-07 08:00「判断を要する事項については、すべて推奨で進めてください。」（`2026-12-07-E0-1a-起草で出た問い.md`:13。問い 1 は P4-EEW-D-TRAINING-SCOPE の ★A〔:26〕、問い 2 は最終報のカードの読みの ★A〔:41〕）
  - 作者 2026-12-07 12:4x の問い 2 ＝ B「取消には抑止を当てない」（`2026-12-07-E0-1a-3巡のNO-GOと取消の音.md`:16。選んだ選択肢の字。問いの場面と選択肢は :40〜:58 でリーベの字）
  - 作者 2026-12-07 14:38「地震回数の表・緊急地震速報のカードの判断についてはすべて推奨で進めてください。」（`2026-12-07-E0-1a-緊急地震速報のカードの終わり方6問.md`:13。6 問の推奨と場面は :25〜:54 でリーベの字）
  - 作者 2026-12-10 07:57 の答え「数える（今のまま）(Recommended)」（P4-EEW-D-TRAINING-COUNT）・「動かさない (Recommended)」（P4-EEW-D-R3-ON-CANCEL）。会話の記録で、判断カード `2026-12-10-E0-1a-朝の問いと005の字.md`:14・:15 に写した。問いの文と選択肢の説明はリーベの字
  - 作者 2026-12-10 の 3 回目（08:26 より前）・4 回目（08:35 より前）の答え（同じカードの :29〜:32・:38〜:40。選んだ選択肢の字）: CANCEL-SPLIT「09:11:00（最初の取消） (Recommended)」・CLOCK-MARK「09:20:35 に消す (Recommended)」・REMOVAL-REASON「取消 (Recommended)」・SEVENTH-ORDER「訓練のカード (Recommended)」・WAIT-ORDER「X（初めて届いた順） (Recommended)」・R5-FIRST「B・G・T (Recommended)」・REMOVAL-CARD「09:08 に 1 件 (Recommended)」。問いの場面と選択肢の説明はリーベの字。どの問いも場面 1 つを聞いたので、分岐の A のうち場面に入らない所は統合担当の決め（各分岐の ruling に書いた）
  - 作者 2026-12-10 の 5 回目（09:46 より前、1a の実装が止まった後）の答え「「最終」に替え 23:17:30 に消す (Recommended)」（同じカードの :51。選んだ選択肢の字）: P4-EEW-D-MIXED-FINAL。問いの場面（区分の読めない起動で、23:14:59 に出ている警報 VXSE43 のカードと同じ地震の予報 VXSE45 の最終報が 23:15:30 に届く）と選択肢の説明はリーベの字。旧の画面と要約の件数（activeCount）が 1 から 0 になることは答えの場面に入らず、統合担当の読み
  - 作者 2026-12-10 の 6 回目（11:20 より前、実装の品質レビュー 2 巡目の後）の答え「Y を出す (Recommended)」（同じカードの :57）・「X を外す (Recommended)」（:58）。選んだ選択肢の字。前者は P4-EEW-D-WAIT-ORDER の閉じた後に戻った鍵の届いた順、後者は §4.2 の段 2 の順（P4-EEW-D-SEVENTH-ORDER のうち差分を受けた順の所）。問いの場面と選択肢の説明、カードの「当たる所」の列はリーベの字。取消に広げた所、始まりと終わりで終端の種類が違う時の数え方、「戻った時」の位置の決め方は答えの場面に入らず、統合担当の決め
- spec・契約に記録済みの作者の裁定も、その記録の file:行で引いて使う: 2026-12-06 06:29（spec:890・:892）、06:32（spec:196、判断カード 07:06 の :253 に字）、12:44 の問い 4（spec:892 の待ちの順）、P3-LIFE-D-SKEW の「作者裁定（2026-10-10）: A」（`p3-lifetime-and-eew-gate.json` の decisionBranches）、P3-CK-D-UNVERIFIED-EEW の「作者裁定（2026-10-20 夕）: A」（`p3-clock-check.json` の decisionBranches）。
- 2026-12-06 16:01・18:29・18:49 の作者の返事は、spec r8 に無い（spec r8 §0 が「版 51 の後の作者の裁定は書いていない」と書く）。判断カード `2026-12-07-E0-1a-後の裁定の照合.md` が会話の記録から写し、R3・R4 と 12 の句に分けて照らした（照合の表 :52〜:65、食い違い 0）。作者の字は 16:01「どちらも推奨でお願いします。」（16:00:49 に打ち 16:01:06 に届いた、:29）・18:29「問1と2は推奨、問3は案イでお願いします。」「確かめについてはどちらも問題ありません。」（18:28:59、:30）・18:49「すべて推奨でお願いします！」（18:49:18、:31）。選ばれた案の字（:38〜:46）はリーベの字で、本契約では〔統合担当の字〕と書く。r11 までは見本のページの控え（repo の外）を R3・R4 の統合担当の読みとしてだけ使い、照合を発注の前の条件にしていた（Q-EEW-LATER-RULINGS、r12 で閉じた）。
- 作者 08:00 の字が当たるのは、その字のカードに載っている問い 1・2 だけ。図の問い（D5 の後半・D9・D12・D17・D18a）は「図で確かめる・作者の答え待ち」のまま残す。D5 の後半（P4-EEW-D-TRAINING-COUNT）は作者 2026-12-10 07:57 の答えで A に閉じた。D9・D12・D17・D18a は発注 1b の起草の前に決める物で、1a を止めない（判断カード `2026-12-10-E0-1a-発注前点検.md` §6。D12 は答えが段の番号を変えれば R3 が変わる）。
- ほかは「統合担当の決め」か「統合担当の読み」。

## §1 作者の裁定と採った案

| 問い | 分岐 | 採った案（カードの字） | 本契約で当てる所 |
|---|---|---|---|
| 07:06 の 1（D1） | P4-EEW-D-AFTER-CANCEL | A 第 4 報のカードに戻す（取り消された予測は引き継がない） | AC01 (5)、AC03 (2) |
| 07:06 の 2（D28） | P4-EEW-D-SECOND-CANCEL | A 今のまま、2 本目の取消でも鳴る | AC01 (7)。問いの場面は同じ family の発表時刻を改めた取消（カード :83〜:87） |
| 07:06 の 3（D3） | P4-EEW-D-FINAL-PAINT | A 最終報の 2 分は塗りを残す | AC03 (3) |
| 07:06 の 4（D8a） | P4-EEW-D-QUAKE-FIRST | A 震度速報が先でもカードを出して鳴らす | AC03 (4) |
| 07:06 の 5 | P4-EEW-D-FINAL-NO-CARD-MAP | A 開いた震度分布を消さない | AC03 (5) |
| 07:06 の 6（D16） | P4-EEW-D-SEVENTH-PLACE | B 外した段の下を詰めてから 7 件目を出す | AC05 (1)、§4.2 |
| 07:06 の 7（D5 の前半） | P4-EEW-D-TRAINING-ROW | B 訓練のカードを通常の後ろへ回す（推奨は A だった） | AC04 (4)、§4.1 R5 |
| 07:06 の 8（D4） | P4-EEW-D-TRAINING-SEVENTH | C 外さず、段が空いたら訓練の 7 件目を出す | AC05 (4)(6) |
| 07:06 の 9（D7） | P4-EEW-D-RESTART | A 再起動の後は戻さない（場面は再起動だけ。期限で消えた後の取消は P4-EEW-D-CANCEL-AFTER-EXPIRY） | AC01 (3) |
| 08:00 の 1 | P4-EEW-D-TRAINING-SCOPE | A Z は左の列に出て、T は右の列に残る | AC04 (4)、§4.1 R5 |
| 08:00 の 2 | P4-EEW-D-FINAL-VICTIM | A 最終報を早く受けたカードを外す | AC05 (1)、§4.2 の段 2 |
| 12:4x の 2 | P4-EEW-D-CROSS-FAMILY-SOUND | B「取消には抑止を当てない」 | AC01 (7)、§9.3 |
| 14:38 の 1 | P4-EEW-D-CLOSED-SPAN | A 09:20:00 に「最終」のカードが 2 分出る（閉じた印は、その地震のカードの元が残る間だけ持つ）（カード :39） | AC03 (4)、§9.1 (g) |
| 14:38 の 2 | P4-EEW-D-OLDER-AFTER-TERMINAL | B 09:12:05 も「最終」のカードのまま（カード :40） | AC01 (1)(4)、§9.1 (d) |
| 14:38 の 3 | P4-EEW-D-LATE-CANCEL | A 取消の 10 分が届いた時に過ぎていれば、カードを消して取消のカードは出さない（音は鳴る）（カード :41） | AC01 (2)、P4-EEW-SEM-02、§9.1 (b) |
| 14:38 の 4 | P4-EEW-D-CANCEL-UQ | A 09:11:00 に出た取消のカードも、09:12:00 に同じ地震の震度速報が来たら閉じる（カード :42） | AC03 (4)、§4.3 |
| 14:38 の 5 | P4-EEW-D-REFINAL | B 09:12:20 に再起動、09:13:00 に同じ最終報が送り直されてもカードは戻らない。再起動の後に受けた別の種類の予報のカードがあれば、それは消える（14:35 の r5 で足した字）（カード :43） | AC01 (1)(10)、§9.1 (j)(l)、§7 の 20 |
| 14:38 の 6 | P4-EEW-D-CANCEL-AFTER-EXPIRY | A 09:14:00 に最終報が切れた後、09:15:00 の取消ではカードを出さない（カード :44） | AC01 (3)、§9.1 (b) |
| 12-10 07:57 | P4-EEW-D-TRAINING-COUNT | A「数える（今のまま）(Recommended)」（訓練・試験のカードも 6 枚・形・件数の箱に数える） | AC04 (2)、AC05、§4.2 |
| 12-10 07:57 | P4-EEW-D-R3-ON-CANCEL | A「動かさない (Recommended)」（右の列の最後の生きているカードが取消になった時は動かさない） | AC04 (1)、§4.1 R3、§4.2 |
| 12-10 08:26 より前 | P4-EEW-D-CANCEL-SPLIT | A「09:11:00（最初の取消） (Recommended)」（VXSE43 と VXSE45 の取消が分かれて届いたら、最初に届いた取消でカードを取消のカードに替える） | §2 の S3b、§9.1 (a)(c) |
| 12-10 08:26 より前 | P4-EEW-D-CLOCK-MARK | A「09:20:35 に消す (Recommended)」（時計未確認の印は時計を確かめ終えた時に消える。1a は印の欄を足さず、描くのは 1b） | AC02、発注 1b |
| 12-10 08:26 より前 | P4-EEW-D-REMOVAL-REASON | A「取消 (Recommended)」（取消のカードが 10 分で消えた時の一覧の理由は取消。最終報の ended は統合担当の決め） | §3、§2 の S1、§7 の 19 |
| 12-10 08:26 より前 | P4-EEW-D-SEVENTH-ORDER | A「訓練のカード (Recommended)」（通常の 7 件目は、取消・最終報のカードが無ければ、06:29 の決まりより先に取消でない訓練・試験のカードを外す。段 0 は 07:06 の問い 8 の C） | AC05、§4.2 の段 0〜4 |
| 12-10 08:35 より前 | P4-EEW-D-WAIT-ORDER | A「X（初めて届いた順） (Recommended)」（7 件目に押し出されて待ちに回った報の届いた順は、その EventID を初めて受けた順） | AC05、§4.2 の待ちの順 |
| 12-10 08:35 より前 | P4-EEW-D-R5-FIRST | A「B・G・T (Recommended)」（7 件目の通常のカードは右の列の訓練・試験のカードの前に入る。取消のカードは R5 で動かさない） | AC04 (4)、§4.1 R5 |
| 12-10 08:35 より前 | P4-EEW-D-REMOVAL-CARD | A「09:08 に 1 件 (Recommended)」（待ちのまま報が終わった EventID は、終わった時〔current が全部無くなった時、最終報なら 2 分の期限。統合担当の読み〕に一覧に 1 件） | AC03 (7)、§9.1 (i) |
| 12-10 09:46 より前 | P4-EEW-D-MIXED-FINAL | A「「最終」に替え 23:17:30 に消す (Recommended)」（区分の読めない起動で、警報 VXSE43 のカードが出ている地震に予報 VXSE45 の最終報が届いたら、カードは最終報の「最終」のカードに替わり 2 分で消える。§9.1 (c) の最終報の分で VXSE43 の生きている current を消す、今の条文の形） | AC01 (4)、§3 の view の注、§5 の `corpus.test.ts`:179・:182 |
| 12-10 11:20 より前 | P4-EEW-D-WAIT-ORDER | A「Y を出す (Recommended)」（閉じた後に戻った鍵〔§9.1 (g)〕の待ちの届いた順は、戻った時） | AC05 (5)、§4.2 の待ちの順 |
| 12-10 11:20 より前 | P4-EEW-D-SEVENTH-ORDER | A「X を外す (Recommended)」（同じ公開の中で最終報 → null → 新しい版の最終報と続いたカードは、最終報を受けた順を進めない。取消に広げたのは統合担当の決め） | AC05 (1)、§4.2 の段 1・段 2 の順 |

## §2 場面（設定した地域は栃木県南部。時刻は日本時間）

| 番号 | 場面 | 画面と音 |
|---|---|---|
| S1 | 09:10:00 通常の EEW X の第 1 報（栃木県南部 4）が右の列の 1 段目に札 A で出る。09:10:20 第 3 報。09:11:00 X の取消（VXSE43） | 09:11:00 に A は同じ段で札「取消」のカードに替わり、予測震度・区域の一覧・栃木県南部の震度を消し、震源・第 3 報の発表時刻・取消の電文の字・取消の時刻を残す。詳細（ref）にも予測を出さない。地図の X の塗りは 09:11:00 に消える。取消の音は今のとおり。09:21:00 にカードが消え、消えたカードの一覧の理由は cancelled |
| S2 | S1 の 09:11:30 に X の第 4 報（取消より新しい Control/DateTime） | A は同じ段・同じ札のまま第 4 報のカードに戻る。予測は第 4 報の物だけで、第 3 報の予測を引き継がない（07:06 の問い 1 の A） |
| S3 | S1 の 09:11:10 に、同じ VXSE43 の取消がもう 1 本届く。発表時刻が 09:11:10 に改まっている（判断カード 07:06 の :83〜:87 の場面） | 09:11:10 にもう一度取消の音が鳴る（07:06 の問い 2 の A、今の `eew.ts` の通知の規則のまま）。カードの 10 分は 2 本目の時刻から数え直し、09:21:10 に消える（カード :87 のリーベの読み）。「元の報の発表時刻」は 1 本目の取消の current から写した第 3 報の時刻のまま |
| S3b | X が 09:10:05 に予報（VXSE45）の第 1 報も受けていた。09:11:00 VXSE43 の取消、09:11:05 VXSE45 の取消 | 今のコードでは、09:10:05 に VXSE45 を採った時点で X の印の vxse45Accepted が真になり（`eew.ts`:697）、その後の VXSE43 の取消は順によらず鳴らない（:617 の eligibleNotice）。09:11:00 は鳴らず、09:11:05 の VXSE45 の取消で 1 回鳴る。VXSE45 の取消が来なければ、取消の音は一度も鳴らない。本契約では取消に :617 の抑止を当てず（作者 12:4x「取消には抑止を当てない」、P4-EEW-D-CROSS-FAMILY-SOUND=B）、09:11:00 と 09:11:05 の 2 回鳴る（§9.3 の場面 3）。カードは 09:11:00 に取消のカードになり、09:11:05 に VXSE45 の取消のカードに替わる（元の報の発表時刻は 09:11:00 の取消の cancel の欄から写す、§9.1 (e)） |
| S4 | 09:12:00 通常の EEW Y の最終報（栃木県南部 3） | 札は「最終」になり、Y の塗りは残る（07:06 の問い 3 の A）。09:14:00 に消える（理由 ended）。09:13:00 に Y と同じ運用区分・EventID の震度速報（VXSE51）が来たら、09:13:00 にカードと塗りが消える |
| S4b | 報の時刻 09:00:00 の最終報を、時計を確かめた手元の時計の 09:03:00 に受ける | 受理と通知は今のとおり。2 分の期限（09:02:00）は受けた時に過ぎているので、最終報のカードは出さない（P4-EEW-D-LATE-FINAL=A、統合担当の決め） |
| S5 | 09:12:30 に Z と同じ EventID の震度速報（VXSE51）、09:12:40 に Z の第 1 報、09:13:10 に Z の最終報 | 09:12:40 にカードを出して鳴らす（07:06 の問い 4 の A）。09:13:10 の最終報の時点でカードと塗りが消える。最終報のカードは出ない。09:13:20 に VXSE51 の取消が来ても、最終報のカードは戻らない（§9.1 の閉じた印）。09:13:30 に Z の新しい版の最終報か取消が来ても、閉じた印を引き継いでカードは出ない（§9.1、dot の J4）。開いている震度分布は消さない（07:06 の問い 5 の A、地図の側は発注 2 と C0） |
| S6 | 右の列に取消のカード A（09:00:30 に取消）・B（09:02:00）・C（09:03:00）、左の列の D・E・F は続報の途中。09:05:00 に通常の 7 件目 G | 09:05:00 に A が消え、B・C が 1 段上がり、G は右の列の 3 段目に札 A で出る。右の列の札は上から B・C・A（07:06 の問い 6 の B） |
| S7 | 09:00:00 訓練の EEW X が右の列の 1 段目に札 A。09:01:00 通常の EEW Y | 09:01:00 に Y が右の列の 1 段目、X が 2 段目へ下がる。札は X が A、Y が B のまま（07:06 の問い 7 の B） |
| S7b | 右の列が通常 Y・通常 W・訓練 T（上から）。09:02:00 通常の EEW Z | Z は左の列の 1 段目に出て、T は右の列の 3 段目に残る（08:00 の問い 1 の A） |
| S8 | 6 枚のうち 1 枚が 08:58:00 に取消になった訓練の取消のカード、5 枚は通常の続報の途中。09:05:00 に訓練の 7 件目 W | 09:05:00 には W は出ない（訓練の 7 件目は §4.2 の段 0 で待ちに入り、段 1 の取消のカードの入れ替えに当てない）。09:08:00 に訓練の取消のカードが消え、その段の列で詰めた後の一番下の段に W が出る（07:06 の問い 8 の C） |
| S9 | 6 枚とも通常の続報の途中。A・B は警報、C は予報で栃木県南部の行が無い。09:20:00 に警報の 7 件目 G | 09:20:00 に C を外して待ちに回し、C の列で詰めた後の一番下の段に G が札 C で出る。09:30:00 に D が 10 分で消えたら、C が空いた札の字でもう一度出る（2026-12-06 06:29、spec:892） |
| S9b | 6 枚とも通常の警報で埋まり、09:21:00 に通常の予報 P、09:22:00 に通常の警報 Q が届いて、どちらも待つ。09:25:00 に 1 枚が消える | 空いた段には Q が出る（警報を先、同じなら届いた順。作者 2026-12-06 12:44 の問い 4、spec:892） |
| S10 | S1 の 09:12:00 に再起動 | 取消のカードは戻らない（07:06 の問い 9 の A。current は保存しない） |
| S11 | 起動直後で時計を確かめる前（wallBasis が verified でない）。手元の時計は 20 分進んでいる。手元の時計の 09:20:05（本当は 09:00:05）に報の時刻 09:00:00 の第 1 報 | 今は base＝09:00:00 で base＋10 分が手元の時計より前なので stale で捨てる（`eew.ts`:539〜:540）。本契約では horizon（10 分）を当てずに受け入れて鳴らす。古さは同じ subject の既知の報の時刻と evictedNormalReportMs だけで比べる（P3-CK-D-UNVERIFIED-EEW=A）。寿命の起点は手元の時計の 09:20:05 で、カードは手元の時計の 09:30:05 まで残る。同じ間に受けた最終報は 09:22:05、取消は 09:30:05、gate は 24 時間後まで（P4-EEW-D-UNVERIFIED-LIFE）。印の描画は発注 1b |

## §3 終端の current（取消・最終報）の寿命と表示差分

base は受けた時の basis が verified なら今の `eew.ts`:539 の min(報の時刻, 受けた時刻)、verified でなければ受けた時刻（P4-EEW-D-BASE・P4-EEW-D-UNVERIFIED-LIFE）。同じ base を続報・最終報・取消の currentUntil と gate の retainUntil に使う。

| 受けた報・期限 | U-E の current | currentUntil | 表示差分 | decisions・outcomes |
|---|---|---|---|---|
| 続報（取消でも最終報でもない報。今のとおり） | terminal false | base＋600,000 | 前→新 | 今のとおり |
| 最終報（NextAdvisory） | 最終報の中身で terminal true、cancel null。別の family の終端の current があり、この報の報時刻がその終端の報時刻以前なら current を作らない（§9.1 (d) の OLDER-AFTER-TERMINAL の B）。gate が無く印の family の記録と同じ版の受け直しは current を作らない（§9.1 (j)(l)、REFINAL の B）。この 2 つと右の期限の判定の当てる順は §9.1 (m) | base＋120,000。受けた時に過ぎていれば current を作らない（S4b） | 前→新（after は消えない） | 今のとおり（終端の採用） |
| 取消、その EventID に current がある（取消の family に current が無くても、§9.1 (b)） | 取消の family の subject に、勝ち手だった current（§9.1 の勝ち手）から作る: terminal true、source は取消の報、cancel は {元の報の発表時刻の字, 取消の電文の字}。prediction は maximum の from・to が missing・areaCoverage none・areas 空、reportAreas 空、maxLgInt・magnitude・depthRaw・coordinateRaw・place は null、detectOnly false、retainedPrediction null。eventId・warningClass・hypocenterName・isAssumedHypocenter は勝ち手のまま。元の報の発表時刻は、勝ち手が生きている報か最終報ならその source の時刻、勝ち手が取消の current（2 本目の取消、family を問わない）ならその cancel の欄から写す（§9.1 (e)）。別の family の current は消す（§9.1 (c)）。source を取消の報にするのは、corpus の照合（`oracle.test.ts` の revisionOf と :149）が current の source を版と取消の印として読むため | 取消の base＋600,000。受けた時に過ぎていれば作らない（P4-EEW-D-LATE-CANCEL=A。前の current は前→null、理由 cancelled） | 前→新 | 今のとおり |
| 取消、その EventID に current が無い（再起動の後は 07:06 の問い 9 の A。期限で消えた後は P4-EEW-D-CANCEL-AFTER-EXPIRY=A。まだ受けていない EventID は、出ていたカードが無いので作らない） | 作らない | null | 出さない | 今のとおり |
| 終端の current の後の続報（取消でも最終報でもない報） | 終端の current は「前の生きている current」に数えない（retainedPrediction・predictionChanged・同じ中身の比べ・transition は current が無いときと同じ。§9.1 の比べの規則。最終報・取消の再送の比べも同じ） | base＋600,000 | 終端→新 | 今のとおり（activated） |
| 終端の current の後の最終報・取消 | 上の最終報・取消の行（最終報の後の新しい版の最終報は、その報から 2 分） | 上の行 | 終端→新 | 今のとおり |
| 期限（終端の current） | 消す | — | 理由は取消なら cancelled、最終報なら ended | 足さない（今の取消・最終報の受理の時と同じ数。P3-LIFE-AC01 の「current の除去は changed/semantic と deadlineApplied/expired」は生きている current だけの字に §7 の 30 で改める） |
| 期限（生きている current） | 消す | — | 理由 expired（今のとおり） | 今のとおり |

view の current・activeCount・subjects には終端の current を入れない（P4-EEW-D-TERMINAL-CURRENT。終端の current そのものは旧の画面 chrome-eew と要約の件数に出ない。ただし (c) で消す別の family の生きている current は旧の view からも消える。これが起きるのは同じ運用区分・EventID の VXSE43 と VXSE45 の両方が期限内に U-E に届いた時だけで〔P3-EEW-DROP43-001。区分の読めない起動のほか、警報だけの接続で VXSE43 を受けた後、期限内につなぎ直した接続で eew.forecast も許され、同じ地震の VXSE45 を受けた時。host は接続ごとに区分を覚え直し〔`src/host/host.ts`:284・:408〕、VXSE43 を捨てるのは eew.forecast の許された接続だけ〔:326、P3-ED43-AC01 (1)(2)〕〕、取消は CANCEL-SPLIT=A、最終報は MIXED-FINAL=A の向き。`snapshot-sse/corpus.test.ts`:168・:182 の activeCount が 1 から 0 になる、§5）。同じ理由で、`view-projector.ts` の eewTally は終端の current の差分で byte を 0 にする（:186 の終端の判定を :185 の byte の加算より前へ置く 2 行の入れ替え。行の数を変えない。P4-EEW-D-TALLY）。今は終端の判定の前に current と subjects の byte を足す（:181〜:186）。今の current は `eew.ts`:465 で常に terminal false なので :186 の分岐は通らず、入れ替えは今の動きを変えない。本契約で終端の current ができると、入れ替えないままでは view から外した終端の current の byte が予算に残り、最初の射影で view の実測と食い違う（`view-projector.ts`:649）。eewTally が表示差分のどの値を受けるか（:792 の呼び出しの先）は開いていない。

## §4 カードの段と 7 件目

### §4.1 段（wire の各カードの slot ＝ {列, 列の中の段}）

| 番号 | 決まり | 出どころ |
|---|---|---|
| R1 | 新しいカードは、右の列が 3 枚未満なら右の列の一番下の空いた段、右の列が 3 枚なら左の列の一番下の空いた段に出る | spec:196（DS-LAYOUT-06）、spec:890（DS-LAYOUT-28 の「次の新しい地震は、右の列の空いた段に出る」） |
| R2 | カードが消えたら、同じ列の下のカードが上へ詰める。列を移らない | spec:199（DS-LAYOUT-09）、spec:890 |
| R3 | 右の列の取消でないカードが 0 枚になったら、左の列の取消でないカードを出た順のまま右の列へ移す。右の列に取消のカードが残るときは、取消のカードを上に出た順で（運用区分によらず）、移したカードをその下に置き、合わせて 3 枚を越えるなら移さない。左の列の取消のカードは左の列に残る。R3 は鍵が消える・閉じる所で当て（§4.2）、右の列のカードが消えずに取消になった時には当てない（P4-EEW-D-R3-ON-CANCEL） | 作者 06:32 の字は「右の列が空になったときだけ左の列のカードを右へ移す形としてください。」（判断カード 07:06 の :253、spec:196 の「右の列のカードが 0 枚」）。取消のカードを除いて 0 枚と読むこと、左の取消でないカードを出た順のまま移すこと、取消のカードを上に移したカードをその下に置くこと、合わせて 3 枚を越えるなら移さないことは、作者 2026-12-06 18:49「すべて推奨でお願いします！」の問い 1 の ★ 案イ「入るときだけ、左の生きているカードを右の列へ移す」〔統合担当の字〕で裏付けた（照合のカードの R3-1・2・3・5、§0）。「（運用区分によらず）」は 18:49 の答えに無く、P4-EEW-D-R5-FIRST=A の字による（作者 2026-12-10 の答え「B・G・T (Recommended)」の場面には入らず、この所は統合担当の決め）。左の列の取消のカードが左の列に残ること（R3-6）と、取消のカードが消えて合わせて 3 枚以下になった時に移すこと（R3-8）は統合担当の読み。取消になった時に当てないのは P4-EEW-D-R3-ON-CANCEL=A（作者 2026-12-10 07:57「動かさない (Recommended)」） |
| R4 | 1 件・2 件・3 件以上の形は、出ているカード（取消・最終報のカードを含む）の数で決める | spec:195（DS-LAYOUT-05）。取消のカードを数えること（両方の列で数えることを含む）は、作者 2026-12-06 16:01「どちらも推奨でお願いします。」の問い 1 の ★ 案ア「数える」〔統合担当の字〕で裏付けた（照合のカードの R4-1・2、§0）。最終報のカードを含むのは spec:195 の件数の読み、最上層から下ろした取消のカードも数えるのは 16:01 の字のとおりの読み（どちらも統合担当の読み、R4-3・4） |
| R5 | 取消でない通常のカードが右の列に入るとき（R1 の新しいカード、R3 で移したカード、待ちから出たカード、7 件目）は、右の列の取消でない訓練・試験のカードの前に入る。訓練・試験のカードは右の列の中で下がる。取消のカードは R3 のとおり上に残り、R5 で動かさない。右の列が 3 枚なら新しい通常のカードは左の列へ出て、右の列の訓練・試験のカードは右に残る。左の列の並びは変えない。札の字は出た順のまま | 作者の裁定 07:06 の問い 7 の B と 08:00 の問い 1 の A。7 件目で問い 6 の B（一番下の空いた段）と食い違うときは R5 を先に当てる（P4-EEW-D-R5-FIRST=A、7 件目の場面は作者 2026-12-10「B・G・T (Recommended)」） |
| R6 | 札の字は今の `nextLetter`（出た順・空いたら次の字・F の次は空いている一番前・0 枚で A） | spec:198・:200・:201 |

wire の slot は段の番号だけを持つ。画素の位置（2 件の形の段、取消のカードの高さ、移した後の間）は発注 1b で、D12（図の問い）が 1b の位置を決める。
S0 の `eewSlots(count)` は件数から矩形を返す形で、列ごとの空きを表せない。slot を読むのは 1b（統合担当の決め P4-EEW-D-SLOT-FIELD）。

### §4.2 7 件目（6 枚が出ているときに新しい EventID が届いた）

順に当て、最初に当たった所で決まる（段 0 は 07:06 の問い 8 の C、段 1・段 2 の順は spec:197、段 2 の読みは 08:00 の問い 2 の A、段 4 は spec:892。段の並びは P4-EEW-D-SEVENTH-ORDER=A。段 3 を段 4 より先に置くのは作者 2026-12-10 の答え「訓練のカード (Recommended)」）。

| 段 | 条件 | 動き |
|---|---|---|
| 0 | 7 件目が訓練・試験 | 何も外さず待ち（07:06 の問い 8 の C）。合成に入らない |
| 1 | 7 件目が通常で、取消のカードがある | いちばん早く取消になったカードを外す（判断カード 07:06 の :199 のリーベの決め）。R2 で詰め、7 件目は R1（外した列の一番下の空いた段。R5 を先に当てる）に出る（07:06 の問い 6 の B） |
| 2 | 7 件目が通常で、最終報のカードがある | 最終報を早く受けたカードを外す（08:00 の問い 2 の A）。以下同じ |
| 3 | 7 件目が通常で、取消でない訓練・試験のカードがある | 出た順のいちばん古い訓練・試験のカードを外す。外した訓練・試験の報は戻さない（今の `display-wire.ts`:249 のまま） |
| 4 | 7 件目が通常で警報（設定した地域の分は P4-EEW-D-AREA-HALF） | 「警報でなく、設定した地域の行も無い」通常のカードのうちいちばん古いものを外して待ちに回し、7 件目を入れる。当たるカードが無ければ待つ |
| 5 | ほか（通常の予報） | 待ち。合成には区域ごとの最大としてだけ入る（計画:122 の F1） |

- 段 1 の「いちばん早く取消になった物」と段 2 の「最終報を早く受けた物」の順は、報時刻でなく、カードを取消（段 2 は最終報）にした差分そのものを wire が受けた順で数える（鍵の最初の差分の順ではない。同じ公開で「X の通常報 → Y の取消 → X の取消」なら Y が先。r16、統合担当の決め。P4-EEW-D-SEVENTH-ORDER=A のうち統合担当の決めの所）。数えるのはカードが取消（最終報）になった差分で、取消のまま続く 2 本目の取消（S3・S3b）と、最終報のまま続く新しい版の最終報は順を進めない。最終報から取消、取消でない報から取消に替わった時は、その差分で数え直す。同じ公開の中で終端 → null（current が全部無くなる）→ 同じ種類の終端と続いた時（期限の回収と新しい版の最終報が同じ公開に入る、`owner-runtime.ts`:483〜:484）も順を進めない。公開の始まりと終わりでカードの終端の種類が同じなら、公開の中の差分によらず前の順を保つ（最終報は作者 2026-12-10 の 6 回目の答え「X を外す (Recommended)」、取消を同じ形に広げたのは統合担当の決め、r19）。始まりと終わりで種類が違う時は、終わりの種類に替わった差分で数え、null を挟んで同じ種類に戻った差分は替わったと数えない（同じ公開の通常報 → 最終報 → null → 最終報は最初の最終報で数える。統合担当の決め、r19）。
- 待っている通常の報が続報で警報に変わったら、段 4 を当てる（spec:892）。変わったかは公開ごとに 1 回（§9.1 (h)）、公開の始まりと終わりのその鍵の勝ち手で決め、始まりが予報で終わりが警報の時だけ当てる。公開の中の予報 → 警報 → 予報は当てず、予報 → null（current が全部無くなる）→ 警報は当てる。同じ公開に入るほかの鍵との順（§9.1 (h)）に使う差分の列の位置は、勝ち手が警報になった最後の差分にする。差分の位置は段の順番にだけ使う（r19、統合担当の決め）。
- 「通常を訓練・試験より先」を 12:44 の「警報を先」より上の順に置くのは統合担当の読み（12:44 の問い 4 は通常の報どうしの順だけを聞いた）。
- 段が空いたら、待ちから 1 件ずつ出す。順は、通常を訓練・試験より先（判断カード 07:06 の :312 のリーベの決め）、通常の中は警報を先、同じなら届いた順（作者 2026-12-06 12:44 の問い 4、spec:892。設定した地域の分は P4-EEW-D-AREA-HALF で偽）、訓練・試験の中は届いた順。段 4 で外した報の「届いた順」は、その EventID を初めて受けた順（P4-EEW-D-WAIT-ORDER）。ただし閉じた後に戻った鍵（§9.1 (g)・(h) の、公開の前に閉じていて末尾で閉じていない鍵）は、戻った時を初めて受けた時として数え、閉じる前に受けた順は使わない（作者 2026-12-10 の 6 回目の答え「Y を出す (Recommended)」）。戻った時の位置は、戻った公開の差分の列のその鍵の最初の差分で、そのまま待ちに入った時も、出た後に段 4 で外した時も同じ（統合担当の決め、r19）。出る段は R1（R5 を先に当てる）。
- 1 回の公開で鍵が消える・閉じる・新しく来るときの順（統合担当の決め。今の `projectEew` の順のまま）: §9.1 (h) で差分を全部当てた後、公開の差分の列の順に、新しい鍵はその鍵の最初の差分の所で R1 と 7 件目の規則を当て（今の `display-wire.ts`:244〜:256 のループ）、公開の後に current が残らない鍵と閉じる鍵はその鍵の最後の差分の所で R2・R3 を当てる（今の :229〜:239 は最後の subject が消える差分で鍵を外す）。待ちからの補充は、全部の鍵を当てた後に 1 回だけ、待ちの順で R1 を当てる（今の :258 がループの後で待ちを読む）。1 回の公開は wire の射影の 1 回の呼び出し（`composition-root.ts`:986 の projectDisplayWire）で、入る入力の数は決め打ちしない（2 つ以上が入る経路: owner の 1 回の返信に入る受信の前の期限の回収〔`owner-runtime.ts`:483〜:484〕、起動の restored の返信を足した公開〔`composition-root.ts`:578〜:589〕、停止の確定で採った差分を次の公開の前に足す所〔:1601・:986〕。dot #19 の報告 §4 は、通常の連続する 2 つの受理が 1 回の射影に入る保証を確かめていない）ので、順は入力の数によらずこの差分の列の順で決める。例: 右の列が A・B・C、左の列が D・E・F で、同じ順位の通常の報 W・V がこの順で待っている。A と D が同じ公開で期限を迎えると、B・C と E・F が 1 段上がり、W は右の列の 3 段目、V は左の列の 3 段目に出る。
- 件数の箱の数（`omitted`）は今の式（EventID の数 − カードの数）。ただし U-Q で閉じた EventID は EventID の数に入れない（§4.3 の「件数から外す」）。取消・最終報のカードはカードに数える。7 件目で外したカードと待ちのカードは、EventID の current が残るので EventID の数に入り、件数の箱に数える。訓練・試験のカードも数える（D5 の後半、P4-EEW-D-TRAINING-COUNT=A、作者 2026-12-10 07:57）。

### §4.3 取消のカードの勝ち方と U-Q との突き合わせ（純粋な判定）

- EventID のカードの報（勝ち手）と閉じた印は §9.1 で決める（r4 で 2 巡目の CARD-WINNER と UQ-CLOSED-LATCH の字を消した）。
- 取消のカードの form は、その EventID のカードが初めて取消になった時の形で決め、解くまで変えない。「初めて取消になった時」は、取消になった差分を含む公開の末尾（その公開の差分を全部当てた後、出ているカードの数〔R4〕で 1 枚なら one）で決める（r16、統合担当の決め。form は §9.1 (h) の公開の区切りによらない物に入らず、段・札と同じく各公開の規則で決まる）。待ちの間に取消になった鍵も、その公開の末尾で 1 回決める。
- 形は、カードが画面から外れた時（閉じた印・7 件目で外れる・期限・current が無くなる）と、公開の末尾でカードが取消でない報に戻っていた時に解く。解いた後に取消になったカードは、その公開の末尾の枚数（R4）で決め直す。公開の途中の通常報だけでは解かない（r18、統合担当の決め。実装の品質レビュー thread 01a25d88 の場面: X だけが出ていて取消になり形 one → VXSE51 で X が閉じて画面から外れ、形を解く → その U-Q の source が消える → 別の Y が出る → 同じ公開に「X の新しい通常報 → X の新しい取消」。公開の末尾は X・Y の 2 枚で、X は small）。
- 最終報のカードは、同じ運用区分・同じ EventID の U-Q の地震の記録に VXSE51・VXSE52・VXSE53 の source があれば出さない。最終報を受けた時に既にあれば最終報の時点で、2 分の間に届けばその U-Q の差分の所で（§9.1 (m) の 8 の畳み込みの区切り。同じ公開の後の差分で source が無くなっても外れない）、カード・待ち・合成・件数から外す（spec:206・:207、統合担当の決め P4-EEW-D-UQ-CLOSE）。VXSE61 は数えない。U-E の差分が空で U-Q の差分だけの公開でも、その EventID を引き直す（今の `display-wire.ts`:219 の早期の return を越える）。
- U-Q で閉じた後の扱い（U-Q の source が無くなる・新しい終端の報・期限・再起動）は §9.1 の閉じた印。
- 勝ち手が取消でも最終報でもない報のカード（生きている通常報のカード）は U-Q の記録で外さない（07:06 の問い 4 の A、P0 の H20 spec:3047）。勝ち手が取消のカードは最終報のカードと同じく閉じる（P4-EEW-D-CANCEL-UQ=A）。U-Q の記録が先にあれば、最終報・取消を採った公開で閉じる（§9.2 の通常×最終報・通常×取消）。
- 判定は受けた差分の EventID ごとに引く（全件×全件の走査をしない）。

## §5 期待を変える既存の試験（変える前に理由を成果物に書く）

| 試験の行 | 今の期待 | 変わる理由 |
|---|---|---|
| `test/display-wire/display-wire.test.ts`:147〜:162 | 取消でカードが消え、札が B〜F・A と回る | 取消のカードが 10 分残る（spec:205）。A の取消のカードが出たまま |
| `test/display-wire/display-wire.test.ts`:184〜:188 | 7 件目の訓練は件数だけ（仮の規則） | 07:06 の問い 8 の C で待ちに入る（件数の数は同じでありうる。コメントを改める） |
| `test/display-wire/display-wire.test.ts`:233〜:247 | 取消で空いた段に待ちの 7 が入る | 取消のカードが段を埋めたまま。7 は 10 分後か 7 件目の段 1 で入る |
| `test/display-wire/display-wire.test.ts`:458 | 仮定震源の報の見出しの組 `[header.assumed, header.mag, header.depth, header.hypo?.text]` が `[true, null, null, "豊後水道"]`（epi を見ない） | P4-EEW-D-ASSUMED-EPI=A で epi も null で送る（最終報のカードを含む）。行の中で組に `header.epi` と期待の null を足す（行を足さない）。:454 のコメントと `display-wire.ts`:198 のコメントも、行の中で「仮定震源の報では M・深さ・epi を null で送る」にそろえる |
| `test/eew-unit/eew-unit.test.ts`:397・:413・:610・:616・:1282 | 最終報・取消の直後に `state.current` が空（:616 は VXSE45 の current が無い） | 終端の current は残り、view からは外れる。行の中で「終端でない current が無い」の期待へ改める（行を足さない） |
| `test/eew-unit/eew-unit.test.ts`:1914〜:1921 | 受理の時点の消える理由が cancelled・ended | 受理の時点では消えず、終端の current の期限で cancelled・ended |
| `test/final-gate/oracle.test.ts`:149 | U-E の gate（retainUntil を持つ記録）だけを inactive と読む | 終端の current（terminal true）も同じ式（source の InfoType が取消なら cancelled、ほかは released）で読む。取消の current の source は取消の報なので、O01:5〜:7 の期待 inactive・cancelled と revision は変えない |
| `test/display-wire/removal-loss.test.ts`:126〜:128 | 取消の時点の差分が expired・cancelled | 取消の時点は expired・shown。cancelled は 10 分後。U-E の一覧はカードごとに 1 件（§9.1 の消えたカードの一覧） |

r16 で足した行（1a の実装が回して落ちた 13 件。base bb20b641 の行。どの行も行の中の書き換えだけで、行を足さない。どの行も «» で引かれていない）。右の列の値は統合担当の見込みで、新しい期待は条文（AC01・§3・§9.1）から決まる値にする。実装担当は回して値を確かめ、見込みと違えば値と理由を成果物に書く（条文と食い違う時だけ止めて報告する）。

| 試験の行 | 今の期待 | 変わる理由と新しい期待の見込み |
|---|---|---|
| `test/eew-unit/eew-unit.test.ts`:1046・:1052・:1066（P2-A4-T05） | 取消の後の U-E の current が [] | 43 の取消の current（terminal true）が 1 件残る（AC01 (2)） |
| `test/eew-unit/eew-unit.test.ts`:1100（P2-A4-T06） | 取消の後の current が normal でない current だけ | normal でない current に、43 の取消の current（normal）が加わる（AC01 (2)） |
| `test/eew-unit/eew-unit.test.ts`:1335〜:1336（P2-A4-T13） | 取消の枝の nextDeadline が受けた時刻＋86,400,000（gate の retainUntil）、最終報の枝が＋15,000（intent の TTL） | 取消の枝は取消の current の currentUntil（取消の base＋600,000）が先に来るので＋600,000。最終報の枝は intent の TTL が currentUntil（＋120,000）より先なので変わらない見込み（§3、AC01 (6)） |
| `test/eew-unit/eew-unit.test.ts`:1477〜:1479・:1482（P3-LIFE-T01。:1480〜:1481 は入力〔期限を入れる時刻 lastTtl と翌日の gate の境界 firstRetain〕なので変えない） | 512 件の最終報で current 0、nextDeadline は intent の TTL 14:15:45、intent の失効の後は翌 10:00 の最初の retainUntil | current 512（最終報の current、AC01 (1)）。:1479 は最初の最終報の currentUntil 10:02:00、:1482 は [0, 14:16:00]（最終報の currentUntil が gate の retainUntil より先、§3） |
| `test/eew-unit/eew-unit.test.ts`:1584・:1593（P3-LIFE-T03） | 訂正の最終報の後の current が [] | 訂正の最終報の current（terminal true）が 1 件（AC01 (1)） |
| `test/eew-unit/eew-unit.test.ts`:1628（P3-EVICT-T01） | [gate, current, intent] が [512, 0, 0] | [512, 105, 0]（currentUntil の過ぎていない最終報の current が残る、AC01 (1)） |
| `test/shared-runtime/shared-runtime.test.ts`:1102 | 3 本目（37_01_03 の取消）の後の U-E の current が [] | 43 の取消の current が 1 件（AC01 (2)、§9.1 (e)） |
| `test/telegram-gen/telegram-gen.test.ts`:140（P3-RW2-T12）・:188（P3-RW2-T16） | 最終報・取消の後にその EventID の current が無い（false） | その EventID の current が終端（terminal true）で残る。`some(eventId)` だけでなく terminal まで照らす: :140 は最後の報で terminal true の current があり、それより前の報では terminal false の current がある形（`some((c) => c.eventId === … && c.terminal === last)` が真）、:188 は terminal true の current がある形（AC01 (1)(2)） |
| `test/view-alert-text/view-alert-text.test.ts`:62・:66（P3-VAT-T02） | 取消（37_01_03）・最終報（77_01_30）の後の current が [] | 取消の current（reportAreas と予測の区域が空、§3）と最終報の current がそれぞれ 1 件（AC01 (1)(2)） |
| `test/snapshot-sse/corpus.test.ts`:75（:63 の it） | VXSE45 → VXSE43 の後の 43 の取消で、U-E の current の family が ["VXSE45"] | ["VXSE43"]（43 の取消の current ができ、45 の生きている current を (c) で消す。CANCEL-SPLIT=A の向き） |
| `test/snapshot-sse/corpus.test.ts`:158・:160・:168（:152 の it） | current の無い family の取消で displayChanges が []、activeCount 1（:158 のコメント「VXSE43 never had a current here, so the cancel produces an outcome but no display change.」） | 取消の current を作る差分と、別の family の current を消す差分の 2 件（§9.1 (b)(c)）。activeCount 0（終端は view に入らず、消した family も view から出る。§3 の view の注）。:158 のコメントは行の中でこの形の字に改める（r18、字の中の食い違いの解消） |
| `test/snapshot-sse/corpus.test.ts`:179・:182（:171 の it） | current の無い family の最終報で displayChanges が []、activeCount 1 | 最終報の current を作る差分と、別の family の生きている current を消す差分の 2 件（§9.1 (c)）。activeCount 0。最終報が別の family の生きているカードを消すのは P4-EEW-D-MIXED-FINAL=A（作者 2026-12-10 の 5 回目） |
| `test/display-wire/display-wire-fixture.ts`:101（試験の補助。期待ではない） | covering() は U-E の差分の after に current があれば view に入れる（終端の current も入る） | 行の中で条件に `!after.current.terminal` を足す（行を足さない。この file を «» で引く契約は 0）。製品の toEewView は終端の current を view から外す（AC01 (8)）ので、補助を製品に合わせる。これで最初の射影に終端の current を入れても startup の検査で止まらず、実装担当の「空の公開を先に 1 回入れる」回避は要らない（入れた試験は外してよい、期待は変えない） |

r4 で開いて確かめた: `test/eew-unit/eew-unit.test.ts`:1798 は outcome の transition で、`eew.ts`:688 は取消を先に見るので変わらない。:1012 の effective は :981 の発表の報（`first`）だけを読むので変わらない。:156〜:162 は §9.1 の末尾。`test/disaster/disaster.test.ts`:322 は VXSE45 の続報の 10 分の current を読み、`test/disaster/runner.ts`:102 は current と gate の subject の数を family ごとに数える（終端の current の subject は gate と同じ）ので変わらない。`test/chrome-eew/`・`test/final-gate/` の U-E を読む file（pure.test.ts・tsunami.test.ts・notify-isolation.test.ts・persona-scenes.test.ts・shutdown.test.ts）は U-E の state の current を直に読まない（grep で 0 か所）。旧の画面と要約は view から終端の current を外した値を読む。r4 のこの確かめは、`test/shared-runtime/`・`test/telegram-gen/`・`test/view-alert-text/`・`test/snapshot-sse/` と eew-unit.test.ts の上の 9 か所を数えていなかった（1a の実装で 13 件落ちた、r16 で上の表に足した）。`snapshot-sse/corpus.test.ts` の 3 つの it（:63・:152・:171）は手で組んだ列で、`sequences.json` の sequence ではない。実装担当は全試験を回し、上の 2 つの表に無い期待の変更が要れば変える前に止めて報告する。

## §6 他の契約が «» で引く行（変える file の、最初に変える行より後、03a27e34）

`check-contract.mjs` は行の番号と字の両方を照らす。行を足すと後ろの全部の «» がずれ、字を変えた行の «» は外れる。

| file | 最初に変える行より後で引かれる行（本契約を除く） | 引く契約 |
|---|---|---|
| `src/domains/eew/eew.ts`（:360〜） | 68 か所: :361・:362・:375・:390・:405・:420・:428・:429・:431・:434・:437・:446・:448・:452・:460・:461・:462・:472・:473・:475・:478・:484・:489・:495・:502・:504・:518・:535・:539・:540・:541・:545・:552・:553・:556・:583・:585・:590・:597・:599・:602・:607・:611・:612・:613・:614・:616・:617・:620・:623・:630・:671・:676・:677・:686・:687・:708・:714・:726・:728・:743・:745・:783・:809・:811・:822・:824・:836 | p3-clock-check・p3-currency-coverage・p3-disaster-capacity・p3-eew-drop43・p3-eew-facts・p3-eew-gate-evict・p3-eew-restart-correction・p3-eew-same-correction・p3-lifetime-and-eew-gate・p3-measure-harness・p3-notice-ledger・p3-recovery・p3-replay-watch-002・p3-terminal-layout9・p3-terminal-regex-linear・p3-unreadable-mark・p3-version-material・p3-view-alert-text・p4-eew-no-intensity・p4-notice-text-sound |
| `src/units/eew/eew-unit.ts`（:226〜） | 16 か所: :233・:238・:265・:266・:273・:281・:285・:292・:296・:297・:301・:320・:338・:349・:351・:352 | p3-currency-coverage・p3-disaster-capacity・p3-eew-facts・p3-eew-gate-evict・p3-eew-restart-correction・p3-expiry-form・p3-final-review-fix・p3-lifetime-and-eew-gate・p3-notice-ledger・p3-notify-fail-recover・p3-replay-watch-002・p3-view-alert-text・p4-notice-text-sound |
| `contracts/p2-eew-unit.types.ts`（:47〜） | 4 か所: :59・:69・:105・:126 | p3-lifetime-and-eew-gate・p3-notice-ledger・p4-persona-walk-tools |
| `src/view-projector/display-wire.ts`（:155〜） | 41 か所: :227・:244・:300・:337・:385・:399・:471・:483・:490・:491・:501・:505・:541・:544・:567・:597・:599・:601・:611・:613・:614・:629・:692・:697・:703・:779・:784・:830・:837・:866・:868・:871・:875・:876・:877・:899・:934・:940・:951・:952・:997 | p3-unit-t-capacity・p4-display-capacity・p4-display-capacity-002・p4-display-vocab・p4-display-vocab-002・p4-quake-commentary-text・p4-removal-loss・p4-removal-loss-002・p4-ub-snow-branch-002・p4-um-branch・p4-uq-quake-rows・p4-uq-quake-rows-002・p4-uw-area-kind |
| `contracts/p4-display-wire.types.ts`（:39〜） | 21 か所: :53・:77・:78・:81・:99・:100・:101・:126・:145・:147・:163・:181・:186・:187・:193・:229・:230・:231・:243・:244・:248 | p4-display-capacity・p4-display-shell・p4-display-vocab・p4-display-vocab-002・p4-display-vocab-003・p4-quake-commentary-text・p4-removal-loss-002・p4-uq-quake-rows・p4-uq-quake-rows-002・p4-uw-area-kind |
| `contracts/p4-display-wire-max.mjs`（:38〜） | 6 か所: :86・:94・:112・:152・:160・:163 | p4-display-vocab・p4-display-wire・p4-uq-quake-rows・p4-uq-quake-rows-002 |
| `src/view-projector/view-projector.ts`（:185〜:186 の 2 行の入れ替えだけ） | 行を足さないのでずれない。:185・:186 を引く他の契約は無い | — |
| `src/view-projector/display-vocab.ts`（:24 の行の末尾に `cancelText: 192,` を足すだけ） | 行を足さないのでずれない。:24 を引く契約は無い（:22 は p4-tsunami-multi-event が引く。:22 の字は変えない） | — |
| `contracts/p4-display-wire-max.mjs`（:17 の行の末尾に `cancelText: 192,` を足す） | :17 を引く契約は無い | — |
| `test/eew-unit/eew-unit.test.ts`（:397 ほかの行の中と末尾） | 行の中の書き換えと末尾の追加だけなのでずれない（:1488 までの 18 か所。:397・:413・:610・:616・:1282 とは重ならない） | p3-eew-facts ほか 8 契約 |
| `test/display-wire/removal-loss.test.ts`（:115〜:129 の後） | 4 か所: :343・:349・:357・:417（:115〜:129 の期待を書き換えて行の数が変わるとずれる） | p4-display-vocab-002・p4-removal-loss-002 |
| `test/display-wire/display-wire.test.ts`（:139〜） | 2 か所: :502・:506（:139〜:248 の行の数が変わるとずれる） | p4-uq-quake-rows・p4-uq-quake-rows-002 |
| `test/final-gate/oracle.test.ts`（:149 の行の中だけ） | 行を足さない。:149 は p3-weather-other-office が引くので «» が外れる | p3-weather-other-office |
| `src/domains/eew/eew.ts`（:493〜:494 の行の中だけ、r16） | 行を足さない。:493・:494 を引く «» は 0（:489・:495 は引かれるが字を変えない） | — |
| `test/shared-runtime/shared-runtime.test.ts`:1102・`test/telegram-gen/telegram-gen.test.ts`:140・:188・`test/view-alert-text/view-alert-text.test.ts`:62・:66・`test/snapshot-sse/corpus.test.ts`:75・:158・:160・:168・:179・:182、`test/eew-unit/eew-unit.test.ts` の §5 の r16 の行（行の中だけ、r16） | 行を足さないのでずれない。書き換える行を引く «» は 0。同じ file で引かれる行は shared-runtime.test.ts の :137・:138・:398・:718 と snapshot-sse/corpus.test.ts の :125 で、字を変えない | p3-typhoon-unit・p3-mailbox-control・p4-uw-area-kind・p3-uw-canon（字を変えないので付け直さない） |
| `test/display-wire/display-wire-fixture.ts`（:101 の行の中だけ、r16） | 行を足さない。この file を «» で引く契約は 0 | — |
| 本契約 `p4-eew-display.json` | `eew.ts`:380・:420・:451・:462・:482・:485・:539・:540・:596・:602・:617・:676・:692・:705・:768（:617 は行の中だけ改める。P4-EEW-D-CROSS-FAMILY-SOUND=B）、`eew-unit.ts`:273、`display-wire.ts`:161・:195・:216・:221・:227・:229・:244・:251・:252・:258・:270・:283・:458・:544・:937・:939・:940、`p4-display-wire.types.ts`:100、`p4-display-wire-max.mjs`:38、`view-projector.ts`:186（入れ替えで :185 へ）、`oracle.test.ts`:149。r8 で足した «»: `eew.ts`:519・:521、`eew-unit.ts`:338、`display-wire.ts`:699（`view-projector.ts`:620 は行を足さない入れ替えの後ろなのでずれず、`owner-runtime.ts`:483 は変えない file） | 実装で字の変わる行・動く行を引く。配送で本契約の «» も付け直す |

`seismic-unit.ts` は変える見込みが無い（P4-EEW-D-SEISMIC-PATH）。変えるなら :244 から後の 139 か所がずれる。
数え方: 追跡された .json・.md・.ts・.mjs・.js の中の `path:行 «anchor»` で、今の行の字と anchor が合う物を、本契約と本表を除いて行ごとに数えた（03a27e34。7ab3a007 で数えた版の数は display-wire.ts 23・types.ts 10、eew-unit.test.ts 14、seismic-unit.ts 123）。
`display-wire.ts`:940（projectRemovals の飛ばす条件の行）は P4-REMOVAL-LOSS-002 の P4-RL2-AC01 の evidenceRefs で、1a が書き換える :934〜:947 の中にある。付け直しは §7 の 22。
統合担当は配送の commit で、字の変わらない行の «» を `reanchor-target.py` で中身から付け直し、字の変わった行は引いている条文が今も成り立つかを 1 行ずつ見て付け直し、各契約の meta.sha256 を取り直す。数は配送の前に `check-contract.mjs` の FAIL の一覧で数え直す。

## §7 配送で改める原文（spec r9 にまとめる）

| 番号 | 原文 | 今の字 | 改める形 |
|---|---|---|---|
| 1 | spec:892（DS-LAYOUT-30）と DS 版 51 README:286・`pages/e0seven-1206/index.html`:34 | 「7 件目は外したカードのあった段に出る（リーベ）」 | 外した段の下を同じ列で詰め、その列の一番下の空いた段に出す（07:06 の問い 6 の B。通常の 7 件目も同じ。訓練・試験のカードがあれば R5 を先に当てる） |
| 2 | spec:937（DS-OPEN-79）と DS 版 51 RULINGS:641 | 「取消のカードを残している間にもう一度は鳴らさない」（統合担当の決め） | 消す。同じ family の発表時刻を改めた取消でも鳴る（07:06 の問い 2 の A）。別の family の取消も鳴る（12:4x の B「取消には抑止を当てない」、§9.3）。DS-OPEN-79 を閉じる |
| 3 | spec:196（DS-LAYOUT-06）・spec:353（DS-EEWS-04）と DS 版 51 README:100・:271 | 「小さいカードは出た順で固定」 | 例外を足す: 訓練・試験のカードは右の列の中だけで通常のカードの後ろへ回る（07:06 の問い 7 の B、08:00 の問い 1 の A。札の字は出た順） |
| 4 | spec:196（DS-LAYOUT-06）・spec:890（DS-LAYOUT-28） | 「列を移るのは右の列のカードが 0 枚になったときだけ」 | R3 の形（取消のカードを除いて 0 枚、取消のカードと合わせて 3 枚まで、取消になった時には動かさない（P4-EEW-D-R3-ON-CANCEL=A、作者 2026-12-10 07:57））を書く。18:49 の問い 1 の ★ 案イとの照合は r12 で済んだ（§0、照合のカード） |
| 5 | spec:948（DS-OPEN-90） | 訓練の報のカードの段と 6 枚に数えること | 段は 07:06 の問い 7 の B と 08:00 の問い 1 の A で閉じる。6 枚に数える（D5 の後半、P4-EEW-D-TRAINING-COUNT=A、作者 2026-12-10 07:57） |
| 6 | spec:938（DS-OPEN-80） | 左の列の取消のカード・取消の後の報・塗り | 取消の後の報は 07:06 の問い 1 の A、塗りは取消で消す（S1）で閉じる。左の列の取消のカードは R3（18:49 の読み）と 1b |
| 7 | spec:892（DS-LAYOUT-30） | 「訓練・試験の報のカードを先に外す今の仮の動き」 | §4.2 の段 0〜5 と待ちの順を書く（08:00 の問い 2 の A を含む） |
| 8 | 計画:122 の F2a | 「訓練・試験の 7 件目は合成にも入らず件数だけ」 | 合成に入らず、段が空いたら出る（07:06 の問い 8 の C） |
| 9 | 計画:122・:942 | 1a は DS-OPEN-31 の作者の裁定の後 | 裁定済み（2026-12-06 06:29、spec:442・:892）と書く |
| 10 | 計画:122 | H33・Serial の欠けた EEW の受理・P3-LIFE-D-SKEW・「10 分に 512 EventID」を E0 に置く | 新しい発注 1c に置く（P4-EEW-D-SCOPE-1C=A、統合担当の決め 2026-12-10）。1a の括弧の中には入れない |
| 11 | 計画:122・:259 | 7 件目の選び方の「設定した地域に予測がある報」、「設定した地域の予測は描画の側で引く」 | 1a は 06:29 の決まりのうち警報の分だけを入れ、「設定した地域に予測がある報」は常に偽とし、地域を wire へ渡すのは R0 と書く（P4-EEW-D-AREA-HALF=A、統合担当の決め 2026-12-10） |
| 12 | P0 spec（docs/specs/reconstruction-p0-contracts.md）:3047（H20）、計画:393 | 最終報の後の閉じ方 | 同じ運用区分・同じ EventID の震度速報か地震情報で閉じ、来なければ最終報から 2 分（計画:393 の「E0 の凍結時」） |
| 13 | P0 spec:1582（§8.7.1）、計画:392 | 揺れの到達時間をカードに載せない | 計画:392 の形（E0 の凍結時）。本契約は字を変えない、統合担当が配送で当てる |
| 14 | `p4-display-wire.json` の P4-DW-D-SEVENTH-OPERATION・FREED-SLOT・NO-RETURN（仮） | 仮の規則 | 本契約の §4.2 で決めたと書く |
| 15 | `p4-display-wire-tables.md` §1.2（カードの見出しの欄の一覧）・§1.3（文字列の上限） | 見出しの欄の一覧と字の上限 | cancel と slot の欄、取消のカードで空・null にする欄（§3）、字の上限（cancelText 192 byte）を足す |
| 16 | `p3-lifetime-and-eew-gate.json` の P3-LIFE-SEM-01・P3-LIFE-RET-01（base＝min の式、P3-LIFE-D-SKEW=A） | base＝min(検証済み ReportDateTime, 採用時の clock.wallTimeMs) | 例外を足す: 受けた時の basis が verified でない receive の base は受けた時刻（P4-EEW-D-UNVERIFIED-LIFE）。最終報 2 分・取消 10 分も同じ base。この項は base の式だけで、寿命の長さ・終端の currentUntil・期限の decision と outcome は 30〜32 |
| 17 | spec r9 の新しい行 | 2026-12-06 16:01（問い 1 案ア・問い 2 案イ）・18:29（ページ L の問い 1〜3）・18:49（問い 1〜3）の答え | spec r8 §0 が書いていない答えを、照合のカード（`2026-12-07-E0-1a-後の裁定の照合.md` の作者の字の表 :26〜:31 と照合の表）から書く。控えの file（`x1-pending.md`・`lm-pending.md`）の今の字は、許可のある子に確かめさせる（カード :110） |
| 18 | 図 `pages/kunren-1206/` | 訓練のカードを届いた順で描いた図 | 07:06 の問い 7 の B の形で描き直す（Fable の親、判断カード 07:06 の :32） |
| 19 | `p4-removal-loss.json` の P4-RL-AC02 (5) と P4-RL-AC01 (2) | U-E の理由は eew.ts の changed で付け、終端の current（:596）は受理の時に cancelled・ended。一覧は after が null の差分ごと | U-E の終端は期限の時に cancelled・ended（P4-EEW-D-REMOVAL-REASON）。(c)(d) で消す別の family の current は cancelled・ended・replaced、遅れた最終報・取消は受理の時に ended・cancelled。U-E の消えたカードの一覧は差分ごとでなく EventID のカードごとに 1 件（P4-EEW-D-REMOVAL-CARD、§9.1） |
| 20 | `p3-eew-restart-correction.json` の P3-ERC-D-SCOPE の A（:35、統合担当の確定） | 「記録と同じ版の発表・続報・最終報（受け直し）は今どおり採り、current を作り直す」 | P4-EEW-D-REFINAL=B（作者の裁定 2026-12-07 14:38）: 最終報の受け直しは採るが current を作らない。残る別の family の current は §9.1 (l) の表で消すか残す（P4-EEW-D-REFINAL-OTHER） |
| 21 | `p4-display-wire.json`:636（P4-DW-AC09）・:767（P4-DW-T09 の behavior）・計画:256 | 「M と深さは仮定震源の報で出さない（A15b）」・「仮定震源の報で M と深さを出さない」 | M・深さ・震央の位置（epi）を仮定震源の報で出さない（最終報のカードを含め wire が null で送る。P4-EEW-D-ASSUMED-EPI=A、統合担当の決め 2026-12-09 夜） |
| 22 | `p4-removal-loss-002.json` の P4-RL2-AC01 (6) と evidenceRefs の `display-wire.ts`:940 | 「消えた理由は display-wire.ts の projectRemovals（:940 で expiredWhileStopped を飛ばす）から wire の removals（p4-display-wire.types.ts:126）に入る」 | 見込み: 1a は U-E の分をカードごとに作り直す（AC03 (7)、P4-EEW-D-REMOVAL-CARD）が、U-F ほか U-E 以外の分の subject ごとの経路と、markCleared・expiredWhileStopped を飛ばすことは変えない。配送で、U-F の分が今も expiredWhileStopped を飛ばすことを実装の行で確かめてから、行の番号と «» を付け直す（字が変わらなければ `reanchor-target.py`、変われば飛ばす条件の行を選び直す）。関数の名前・置き場が変われば (6) の字も改める。:126 の «» も §6 のとおりずれる |
| 23 | `p3-view-alert-text.json`:309（P3-VAT-AC02 (3)） | 「取消・最終報・期限・容量の退去で current と一緒に消え、残らない」 | 取消・最終報では、終端の current（取消は reportAreas と予測の区域が空、最終報は報の中身）が currentUntil まで残り、その期限で消える。view には終端の current を入れないので、view の reportAreas は取消・最終報の時に消える（P4-EEW-D-TERMINAL-CURRENT、表 §3）。期限・容量の退去は今の字のまま |
| 24 | `p3-view-alert-text.json`:386（P3-VAT-T02 の behavior） | 「取消（37_01_03）と最終報（77_01_30）で current が空」 | 「取消と最終報で終端の current が 1 件（取消の current は区域が空）、view の current は空」（表 §5 の `view-alert-text.test.ts`:62・:66） |
| 25 | `p3-lifetime-and-eew-gate.json`:310（P3-LIFE-AC02） | 512 件の最終報で「gate 512・current 0」、nextDeadline は intent の 15 秒 TTL（14:15:45）、失効の後は最初の gate の retainUntil（翌 10:00） | current は最終報の current の数（受けた時に 2 分が過ぎていない物。期限の入力で回収するまで残る）、nextDeadline は終端の current の currentUntil を含めた最も早い期限（表 §5 の `eew-unit.test.ts`:1477〜:1482）。「90 日後は gate 0・current 0・nextDeadline null」は今の字のまま |
| 26 | `p3-lifetime-and-eew-gate.json`:330（P3-LIFE-AC04）・:468（P3-LIFE-T03 の behavior） | 「current 0 のまま（最終報の current を復活させない）」・「current 0」 | 訂正の最終報の current（terminal true）が 1 件で、生きている current は 0（表 §5 の `eew-unit.test.ts`:1584・:1593） |
| 27 | `p3-replay-watch-002.json`:671（P3-RW2-T12 の behavior） | 「最後の後に current が空」 | 「最後の後に生きている current が無く、終端の current だけがある」（表 §5 の `telegram-gen.test.ts`:140） |
| 28 | `p3-replay-watch-002.json`:740（P3-RW2-T16 の behavior） | 「EEW（VXSE43・45）は state.current からその subject が消える」 | 「EEW は state.current のその subject が取消の current（terminal true）になる」（表 §5 の `telegram-gen.test.ts`:188） |
| 29 | `p2-snapshot-sse.json`:553（P2-A8-T05 の behavior）の「両方の family を流す O07・O09 と 20240417231454 の列は区分の読めない経路の検収」 | 字は current の数を書いていない | 字は変えない。手で組んだ `snapshot-sse/corpus.test.ts` の 3 つの it の期待は表 §5 のとおり改まる（取消は CANCEL-SPLIT=A、最終報は MIXED-FINAL=A）と、配送の commit の記録に書く |
| 30 | `p3-lifetime-and-eew-gate.json`:297（P3-LIFE-AC01） | 「current を作る版は currentUntil＝base＋600,000、作らない版（取消・終端）は null」「current の除去は displayChanges の before→null、decision は changed/semantic・currentEstablished=null、outcome は deadlineApplied で transition="expired"」 | 終端の版も current を作る: 最終報は currentUntil＝base＋120,000、取消は EventID に current があれば base＋600,000（表 §3、AC01 (1)(2)）。currentUntil が null なのは current を作らない版（current の無い EventID の取消、遅れた終端、OLDER-AFTER-TERMINAL の B、REFINAL の B）と、(c)(d) で消した subject・期限で current を除いた subject の gate。期限の除去で decision・outcome を出すのは生きている current だけで、終端の current の期限は表示差分だけ（理由 cancelled・ended、decision・outcome は足さない。表 §3 の終端の期限の行、AC01 (6)）。nextEewDeadline に終端の currentUntil が入ることは今の字のまま |
| 31 | `p3-lifetime-and-eew-gate.json`:223〜:228（P3-LIFE-SEM-01。:226 の unit、:227 の rule） | target「U-E の EEW current」、limit 600,000、rule「失効は取消ではない」 | 生きている current は 600,000 のまま。終端の current は P4-EEW-SEM-01（最終報 120,000、理由 ended）と P4-EEW-SEM-02（取消 600,000、理由 cancelled）を指す。「失効は取消ではない」は生きている current の字に限る（取消の current の期限の理由は cancelled だが、取消の通知・transition cancelled は作らない） |
| 32 | `p3-lifetime-and-eew-gate.json`:418（P3-LIFE-AC12 のパラメータ表の Lifetime 行と Notification 行） | 「U-E＝current 起点＋10分」 | 「U-E＝生きている current 起点＋10分・最終報の current 起点＋2分・取消の current 起点＋10分」（起点は 16 の式）。Notification 行の「U-E の自然失効は通知を作らない」は終端の current の期限にも当たり、字は変えない |
| 33 | `p3-eew-same-correction.json`:234（P3-ESC-AC03 (5)） | 「U-E の取消の採用は current を [] にし、gates に terminal で InfoType 取消の gate を残す（eew.ts:599〜:605）」 | 取消の採用は、EventID に current があれば取消の current（terminal true、source は取消の報）を作り、gate も残す（AC01 (2)）。oracle の effectiveOf は current に終端の current があれば gate と同じ式（取消なら cancelled、ほかは released）で inactive と読む（表 §5 の `oracle.test.ts`:149、AC01 (9)）。O01:5〜:7 の期待と数は変えない |
| 34 | `p3-eew-restart-correction.json`:174（P3-ERC-AC01 (2)） | 「同じ版の訂正でない報は adopt（current を作り直す）」 | 同じ版の発表・続報は adopt で current を作り直す（horizon を通る時だけ、表 §9.1 (j)）。同じ版の最終報は adopt するが current を作らない（P4-EEW-D-REFINAL=B）、残る別の family の current は表 §9.1 (l)。20（D-SCOPE の :35）と同じ向きで、AC01 の字も改める |
| 35 | `p3-notice-ledger.json`:468（P3-NL-AC04 (3)(5)） | (3)「same・newer は今どおり採る（current は作り直すが…）」、(5)「newer（か同じ時刻の取消の優先）なら採用して gate を置き（current は作らない、取消の版は current を作らない）」 | (3): same の最終報は current を作らない（REFINAL=B、表 §9.1 (l)）。(5): horizon の外の取消は受けた時に取消の 10 分が過ぎているので取消の current を作らない（P4-EEW-D-LATE-CANCEL=A、§9.1 (m) の 5）。ただし同じ EventID の別の family に生きている current があれば、それを前→null（理由 cancelled）で消す（同じ所）。括弧の「取消の版は current を作らない」は horizon の外の取消に限る字に改め、horizon の内の取消は EventID に current があれば取消の current を作る（§9.1 (b)、EventID に current が無ければ作らない、(m) の 6） |

## §8 corpus に無い場面と、開いて確かめた行

- 2 本の取消が分かれて届く場面（VXSE43 と VXSE45）と、同じ family の発表時刻を改めた取消の実例は corpus に 0 本（r3 で `sequences.json` をスクリプトで数え、再起動を挟まずに 43 と 45 を両方受ける区間は 0 本）。7 件が同時の電文の並び、訓練・試験の EEW の電文も 0 本。試験は今の書き方（`eewXml` の EventID・運用区分・InfoType・時刻の差し替え）で作る。
- 取消の電文の字: `eew.ts`:809 の `eewReportFacts` が Headline/Text を、:828 が取消のときだけ Body/Text を読む。45 の取消 fixture（`test/fixtures/77_01_33_240613_VXSE45.xml`:4〜:5）は Headline の Text が空で Body の Text がある。43 の取消（`37_01_03_240613_VXSE43.xml`:20・:24）は両方ある。
- r4 で開いた: `display-wire.ts`:934〜:947 の projectRemovals は mergedByUnit の後の差分ごとに、after が null で before.current のある差分を 1 件にする（subject ごと）。:982〜:995 の hiddenNotices は、U-E の差分で events の鍵が消えた EventID の旧のお知らせを新しい経路から外す。旧のお知らせは `view-projector.ts`:181〜:188 の eewTally が終端の current で event を作らず、:604・:621・:637〜:638 で EventID の遷移の after が null になり、:828〜:832 で受理の時に外れるので、新しい経路で events の鍵が終端の current の期限まで残っても、:993 の present で旧に無いお知らせは捨てられる。:960〜:977（欠けの集計）は開いたが本契約は変えない。`owner-runtime.ts`:1023（03a27e34 では :1033）が詳細の区域を `state.current` の `prediction.areas` から返すこともヘルツの読み（取消の current の prediction を空にする理由）。
- `seismic-unit.ts` は変えずに済む: U-Q の記録の sources は `seismic-unit.ts`:249 で寄与のうち active なものの source を並べ、型は `readonly ReportRef[]`（`p3-seismic-unit.types.ts`:207）で、ReportRef は family を持つ（`p2-shared-runtime.types.ts`:72）。wire の `display-wire.ts`:458 は `"sources" in record` で地震の記録かを見分けるだけで family を読まないので、family を読む所は wire に足す。
- `test/eew-unit/eew-unit.test.ts`:1012 の effective の読みは :981 の発表の報だけに当たるので変わらない。
- 範囲の外の残存（r16、変えない）: `owner-runtime.ts`:364 の retiredEvents（`next.units["U-E"].current` の EventID を生きている event に数える）と `shared-runtime.ts`:353 の addedScopes（U-E の差分の after に current があれば event の確認範囲を足す）は、終端の current を生きている event として読む。このため起動時の未確認の確認範囲は、取消・最終報の時でなく終端の current の期限（取消は 10 分、最終報は 2 分）まで外れない。新しい画面ではカードが期限まで残るので、向きは合う。
- 旧の画面への効き（r18、ヘルツ thread 01a25d87 の P2。扱いは統合担当の決めで残存として記録する。旧の画面は P4 の新しい画面に置き換わる物で、新築は未稼働）: 23:15:00 に起動し、通常運用の確認状態は「未確認」。23:15:30 に通常運用の最終報を 1 件採る（他の報も全域の確認も無い）。受理の decision の currentEstablished（`eew.ts`:724）から `eew-unit.ts`:319 が acceptedReport の event の scope を出し、確認済みの scope が 0→1 で、旧の画面 chrome-eew の確認状態の行（`display/chrome-eew/pure.ts`:165、`view-projector.ts`:522 の partial）は「一部確認」になる（ここまでは 1a の前と同じ）。23:17:30 に最終報の current の期限で、最後の current が消える差分が owner-runtime.ts:361 の leaving に当たり、:364 の live に残る current が無いので retiredEvents に入り、`shared-runtime.ts`:76 の retireConfirmation が event の scope を外して確認済みの scope が 1→0、確認状態は「未確認」に戻る。activeCount は終端の current を view に入れないのでずっと 0。1a の前は最終報が current を作らず、23:17:30 のこの差分は無かった（「一部確認」のまま）。通知・音・保存には伝わらない（ヘルツが阻止を確かめた）。開いた所は owner-runtime.ts:359〜:372、owner-host.ts:423、shared-runtime.ts:73〜:77・:389〜:403、view-projector.ts:519〜:523、pure.ts:164〜:168、eew-unit.ts:317〜:321。

## §9 カードの状態（3 巡目で足し、r4 で dot の検査を当てた）

2 巡目までの起草は、wire に family ごとの表示差分から EventID の事実を組み直させていた。その差分には「採ったか」が載っていない。
ヘルツ thread 01a24d92 の 2 巡目の P1 2 件、P2-4、P2-6 と、1 巡目の CARD-WINNER・UQ-CLOSED-LATCH は、どれもこの所から出た。
この節で、どこに何を持つかを先に決め（§9.1、分岐 P4-EEW-D-CARD-STATE）、カードの状態と出来事の全部の組を表にする（§9.2）。
r4 で、dot のモデル検査（agent-mailbox の `requests/fleq/2026-12-07-e0-card-state-model-check/result/report.md`。固定 main 61e48564、1 EventID・2 family・長さ 5 までの非空の接頭辞 12,281,941、84 マスのうち 81 に到達）の J1〜J8 と「照合で残った表のセル」を当て、AC01・AC03・AC05・AC07 と testMapping をこの節に合わせて書き直した。
dot が検査したのは r3 の (a)（採用の番号 adoptedSeq）なので、r4 の規則（(a) の勝ち手、(g) の鍵ごとの閉じた印、OLDER-AFTER-TERMINAL の推奨 B、LATE-CANCEL の推奨 A、CANCEL-UQ の推奨 A）を dot の model.mjs・search.mjs の写しに入れて長さ 5 まで回し直した（worktree の中の未追跡の写しで回し、終わった後に消した）。非空の接頭辞 12,262,325、84 マスのうち 81 に到達（届かない 3 マスは dot と同じ無し×held・duplicate・版が古い）。J1（終端の current がほかの current と並ばない、強い形）・J2・J3・J4・J5・J6・J7 の反例は 0。残ったのは J8 の厳しい読みの 2 手（horizon で拒んだ取消の再送が duplicate でなく older）だけで、表示と音は変わらず (j) で受ける。7 件目・待ち・複数の EventID・CLOSED-SPAN の B・REFINAL はこの写しの外。
r5 で、dot の model.mjs・search.mjs から写し直し（r4 の写しは消していたので、r4 の規則を入れ直した版で長さ 5 を回すと非空の接頭辞 12,249,829・81 マスで、r4 の記録の 12,262,325 とは一致しない）、r5 の規則（推奨の組。OLDER-AFTER-TERMINAL の B を期限の過ぎた最終報より先、REFINAL の B は current を作らず (c) は当てる、CANCEL-AFTER-EXPIRY の A）を入れて長さ 5 まで回した（写しは worktree の未追跡の `.model-r5/`）。非空の接頭辞 12,261,953、84 マスのうち 81 に到達（届かない 3 マスは上と同じ）。J1（強い形）・J2（期限の過ぎた取消でカードが消えるのを許す読み）・J3・J4・J5・J6・J7 と、足した J9（OLDER-AFTER-TERMINAL の B が期限の過ぎた最終報でも終端の current を残す）の反例は 0。r4 の規則の写しでは J9 の反例が出る（`F43[報時刻 1000] → F45[報時刻 880]` で終端の current が消える。ヘルツ r4 の P1 の場面）。J8 の厳しい読みは r4 と同じ 2 手。(j) の字どおりの照合（J8j）では、時刻の読めない取消の再送が `eew.ts`:485 で採られる列だけが残り、current が無ければカードも音も変わらず、再起動の後に受けた別の family の current があれば取消のカードになる（音は :676 で鳴らない）。これは今のコードの受理のままで、(j) に書いた。REFINAL の B で (c) を当てない形にすると、`F43 → 再起動 → N45 → 同じ F43` で 45 の予測のカードが最終報の後に残る（J3）ので、(c) は当てる形にした。名前つきの列（ヘルツ r4 の P1・P2 の場面、契約適合 P2-1 の dot の 2 手）は search.mjs の assert で推奨の組の字どおりに通る。音は取消だけを数え、通常報・最終報の音（REFINAL の未通知の版）と 7 件目・待ち・複数の EventID・CLOSED-SPAN の B はこの写しの外。
r8 で、r5 の控えの model.mjs・search.mjs を worktree の未追跡の `.model-r8/` に写して回した。初めに r5 のモデルのままヘルツ r7 の P1 の列（`F43[報時刻 1000] → 再起動 → 報時刻 1020 の初めての F45 → 同じ F43`）を流すと、F45 の current が残り「最終」のカードは F45 のままだった。r5 の写しは OLDER-AFTER-TERMINAL の B を REFINAL の (c) より先に当てていて、r5 の (j) の字（別の family の current は消す）とモデルが食い違っていた。長さ 5 の検査に、この食い違いを見る不変条件は無かった（J9 は報時刻の古い報で終端が消えるかだけ、J8j は受け直した subject だけを見る）。r8 の規則は (m) の順のとおりで r5 の写しの式と同じなので式は変えず、(l) の表を J10 として足した: 受け直しの最終報で自身の current を作らず、残る別の family の current は、終端で報時刻が送り直しの報時刻以上なら残し、ほかは消す。非空の接頭辞 12,261,953、84 マスのうち 81 に到達（r5 と同じ）。長さ 5 までに (l) の 4 マスを通る受け直しは、通常×古い 264・通常×新しい 800・終端×古い 12・終端×新しい 560 手（search.mjs の出力の refinalCells）で、J1〜J7・J9・J10 の反例は 0。J8 の厳しい読みと J8j は r5 と同じ（時刻の読めない取消の再送）。名前つきの列に、(l) の 4 マスと同じ時刻・取消の終端、同じ順で再起動の無い 4 列、U-Q が先に来て最初の報が最終報の列（閉、一覧なし）、初回の取消を通知の上限で拒んだ後の再送（初回 0、再送 1 の取消の音）を足し、search.mjs の assert で通る。期限と次の報が同じ公開に入る場面は、この写しでは期限と受信が別の手なので外（(m) の 8 は T03 で見る）。
r9 で、dot #19 の result の batch-model.mjs・search.mjs（公開の区切りを決め打ちしない形。input の model-r8 をそのまま使う）を worktree の未追跡の `.r9-tmp/` に写し、r9 の (m) の 8 の畳み込みを差分ごとの規則（家ごとの current の種類を U-E の差分ごとに進め、current が無ければ外し、終端があれば前の印か U-Q の source、生きている current だけなら外す。U-Q の有無が変わる入力でも同じ式）として足して、長さ 5 まで回した（終わった後に写しは消した）。r8 の規則のままでは dot の数（列 230,383、公開の分け方 3,515,614、まとめた公開と分けた公開の差: 一覧 488,529・段と札 50,921・閉じた印 22,784・表示の対象 22,784・出ている鍵 22,784）がそのまま出た。r9 の畳み込みでは、閉じた印・表示の対象・出ている鍵の差は 0、残る差は一覧 477,836・段と札 28,744 で、(h) の公開ごとの規則で違ってよい物。全部を 1 入力ずつ分けた公開では、230,383 列のどれも r8 と r9 で結果（current・閉じた印・段と札・待ち・一覧・取消の音）が同じで、r9 はまとめた公開の結果を分けた公開の側に揃えるだけ。名前つきの 55 列も分けた公開の結果は r8 と同じで、まとめた公開と分けた公開で閉じた印と表示の対象が違う列は 0（反例 A の 16 列を含む）。J8 の厳しい読みの検出（逐次 525・分け方 8,164）は r8 と同じで、(j) の 2 つ目の場合。dot の診断用の foldLogical（受理の区切りごとの畳み込み）も同じ結果で、差分ごとに当てても受理の区切りで当てた時と同じ（(m) の 7 の順）。

### §9.1 どこに何を持つか（P4-EEW-D-CARD-STATE=A、統合担当の決め）

開いて確かめたこと（7ab3a007。7ab3a007..61e48564 で domains/eew・units/eew・view-projector・contracts-revision は変わっていない）:

- EventID ごとの印（`EewNoticeMark`）は保存する。`eew-unit.ts`:288 が `state.notices` をそのまま保存の値にし、`p2-eew-unit.types.ts`:126〜:130 の `PersistedEewUnit` に入る。
- 印の寿命は 24 時間（`eew.ts`:703 の retainUntil、回収は `eew-unit.ts`:238〜:239）。カードは長くて 10 分。
- 印を書き換えるのは採用の箇所（`eew.ts`:694〜:707）と、採らない取消の通知の箇所（:517〜:534 の cancelOnly）。
- held・duplicate・版が古い報は、印も current も版も進めずに :488〜:496 で返る。held だけは、前の current に未確認の印を写した表示差分を出す（:493）。区別は `stepVersion`（`version.ts`:86〜:103）で、同じ版で中身が同じなら duplicate、同じ時刻の取消と取消でない報は取消が勝ち、古ければ older、比べられなければ held。gate が無く印の family の記録だけがある時は、`eew.ts`:484〜:485 が held を、訂正なら held のまま、取消済みの取消の再送なら older、ほかは adopt に寄せる（P3-EEW-RESTART-CORRECTION-001）。時刻の読めない取消も held になる（dot の probe）。
- 比べの「前の current」は `eew.ts`:451 の同じ subject の current で、retainedPrediction（:452〜:456）・predictionChanged（:460〜:461）・同じ中身の比べ（:475〜:481）・transition（:688）が読む。candidate の prediction の型は `EewPrediction | null`（:63）。
- U-E は U-Q の報を受けない。入力は receive・deadline・restore・intentUpdate・shutdown・unreadable だけ（`p2-eew-unit.types.ts`:138〜:147）。「U-Q で閉じたか」は U-E が持てない。
- U-E の表示差分は subject（family つき）ごとで、前も後も null の差分は出さない（`eew-unit.ts`:308）。wire は subject ごとに読み（`display-wire.ts`:222〜:257）、ある subject の差分で EventID の最後の subject が消えると、その時点で shown・letters・waiting から鍵を外す（:229〜:239）。U-E の差分が無い公開では :219 で戻る。
- 今のカードの報は cardEntry（`display-wire.ts`:266〜:273）で、報時刻の新しい方、同じなら VXSE43。
- 期限の回収（`eew.ts`:362〜:384）は gate の currentUntil で current を外し、理由は expired（:380）。
- 復元（`eew-unit.ts`:162〜:188）は current・gate を空にし（:296）、started のまま残った intent の EventID の印だけ証拠を unknown に上げ（:171〜:173）、evidenceUnknownUntil を 10 分先にする（:175）。取消の証拠は印があればその値、無ければ unknown（`eew.ts`:610〜:611）。
- 取り直し（origin recovery）の報は採らない（`eew.ts`:420〜:424）。
- 配送の上限: admitIntents（`eew.ts`:738〜:779）は 128 件・131,072 byte に収まらなければ新しい intent を入れない（:768〜:773）。採らない取消は :521 で refused を返し、採った報は :691〜:692 で notified が偽になる。
- 消えたカードの一覧（`display-wire.ts`:934〜:947）は、after が null で before.current のある差分を subject ごとに 1 件にする。dot の J7 の測りでは、今の作りを本契約の U-E の差分に当てると、閉じたカードが 0 件、カードが出たままの (c) が 1 件、2 family が同時に消えると 2 件になる。

案:

| 案 | 持つ所 | 起きること |
|---|---|---|
| **A（推奨）** | 採った報の事実は U-E の current に持つ。EventID の中の整合は U-E が採用の箇所で保ち、終端の current（最終報・取消）は EventID に多くて 1 つで、ほかの current と並ばない。段・札・形（form）と U-Q で閉じた印は wire の今の記憶（`EewProjection`、`display-wire.ts`:162〜:167）に持つ | 下の (a)〜(k) |
| B | U-E に EventID ごとの非保存の配列 `cards` を新しく持つ（印と同じ鍵、:694 の隣で更新） | 状態は U-E に集まる。ただし、wire へ渡すには family の subject と別の表示差分の種類が要り、今の表示差分の形（`eew-unit.ts`:301〜:311）と eewTally（`view-projector.ts`:181）を変える |
| C | 印（`EewNoticeMark`）に載せる | 保存されて RESTART=A（再起動の後は戻さない）と食い違う。保存の schema p2-eew-unit-v5 を変える移行が要る。24 時間残るので、閉じた印も 24 時間残る。cancelOnly が採らない取消で書き換える |
| D | CANCEL-SPLIT の範囲を狭める（別の family の取消では、その family の予測だけを消す） | 取り消した地震の予測が、もう片方の family の current から画面に残る。作者に聞く案で、推奨にしない |

A の中身:

- (a) 勝ち手: その EventID に終端の current があればそれ。無ければ今の cardEntry（報時刻の新しい方、同じなら VXSE43）。r3 の採用の番号 adoptedSeq は足さない。取消・最終報が勝つのは (c) が別の family の current を消すからで、番号が効くのは生きている current どうしの選び方だけになり、そこは今の cardEntry のままでよい。遅れて届いた古い報時刻の取消も、(c) で EventID の唯一の current になって勝つ（2 巡目の P1-2、1 巡目の P1-3、dot の J2）。
- (b) 取消を採ったら、その EventID に current が 1 つでもあれば、取消の family の subject に取消の current を作る。その family に current が無くても作る（2 巡目の P1-1）。EventID に current が 1 つも無ければ作らない（再起動の後は 07:06 の問い 9 の A。current が期限で消えた後は P4-EEW-D-CANCEL-AFTER-EXPIRY=A）。受けた時に取消の 10 分が過ぎていれば作らない（P4-EEW-D-LATE-CANCEL=A。前の current は前→null、理由 cancelled）。dot の J2 の読み（採用の後すぐ期限の来る取消）は、この (b) で「採用の時の U-E の勝ち手」に課す形に決まる。
- (c) 終端の報（最終報・取消）を採ったら、同じ EventID の別の family の current を消す。理由は、取消なら cancelled、最終報なら ended。消した subject の gate と印は残し、gate の currentUntil を null にする（`eew.ts`:369〜:381 の期限の回収が、もう無い current の期限を数えないため）。CANCEL-SPLIT=A と同じ向きで、最終報・取消の後に別の family の古い予測が戻ることも防ぐ（dot の J3 の「終端を採る前から持っていた current」の読み）。
- (d) 取消でも最終報でもない報を採ったら、同じ EventID の別の family の終端の current を消す（理由 replaced、gate の currentUntil は (c) と同じく null）。生きている current どうしは今のとおり 2 つ並ぶ。これで (c) と合わせ、終端の current は EventID に多くて 1 つで、ほかの current と並ばない（dot の J1）。終端の current があり、受けた報が別の family の通常報か最終報で、報時刻がその終端の current の報時刻以前のときは P4-EEW-D-OLDER-AFTER-TERMINAL（B は「採るが current を作らない、(c)(d) も当てない」。dot の J3 の強い読み）。B と、受けた最終報の 2 分が受けた時に過ぎている時（§9.2 の頭の注、P4-EEW-D-LATE-FINAL）の当てる順は (m)。終端の current は消さず、終端の current 自身の期限まで残す（ヘルツ r4 の P1。`F43 → 報時刻の古い初めての F45` で、F45 の 2 分が過ぎていても F43 のカードのまま）。
- (e) 取消の current の cancel の欄の「元の報の時刻」と震源は、取消を採る前の勝ち手から写す。勝ち手が生きている報か最終報ならその source の時刻、取消ならその cancel の欄の時刻。勝ち手が閉じた取消のときも同じ（2 巡目の P2-4、dot の J6）。
- (f) 比べの規則: 終端の current は、比べ（`eew.ts`:451 の previous を読む retainedPrediction・predictionChanged・同じ中身の比べ・transition）の「前の current」に数えない。これで、取消の current がある時の同じ取消の再送は gate と比べて duplicate になる（3 巡目のヘルツの指摘「held になる」を直す）。held の未確認の印の写し（:493）と表示差分の before には終端の current を使う。
- (g) 閉じた印（dot の J4）: wire は（運用区分・EventID）の鍵ごとに閉じた印を持つ。勝ち手が最終報で、同じ運用区分・EventID の U-Q の記録に VXSE51・52・53 の source がある時に立てる（勝ち手が取消の時にも立てるかは P4-EEW-D-CANCEL-UQ=A で立てる）。印は (m) の 8 の畳み込みで、差分の列の区切り（期限・1 つの受理・U-Q の差分）ごとに決める（dot #19 の反例 A・B、P4-EEW-D-CLOSED-FOLD）。立った印は、勝ち手が終端から終端に替わっても（同じ family の新しい版、別の family の最終報・取消）引き継ぎ、U-Q の source が後で無くなっても外さない。外すのは、勝ち手が取消でも最終報でもない報になった区切りと、その鍵の current が全部無くなった区切り（期限・再起動・遅れた終端の報・同じ最終報の受け直し）で、1 回の公開の途中の区切りでも外す（同じ公開で後に新しい終端が来ても、外れた後は (m) の 8 の式で決め直す）。U-E の差分を出さない入力（OLDER-AFTER-TERMINAL の B で current を作らない報・duplicate・older・horizon と容量で拒む報）は区切りにならず印を変えない。held の写しの差分は current の種類を変えないので印は変わらない。current が全部無くなった後の新しい終端の報で閉じるかは、その時の U-Q の記録だけで決める（P4-EEW-D-CLOSED-SPAN=A）。印のある鍵は、カード・待ち・合成・件数から外す（§4.3）。閉じた鍵が通常報で戻るときは、新しいカードとして R1 と 7 件目の規則で出る（札は nextLetter）。
- (h) 1 回の公開の決め方: wire は 1 回の公開の U-E の差分を全部当ててから、差分のあった鍵と U-Q の差分のあった鍵（U-E の差分が無い公開でも）を、鍵ごとに 1 回決める。決めるのは勝ち手・段と札と待ち。閉じた印は (m) の 8 で差分の列の順に畳み込んだ値を使い、公開の末尾で決め直さない。公開の後にその鍵の current が残り、公開の末尾で閉じていなければ、段・札・待ちの位置を保つ（(c)(d) の消す差分と作る差分が同じ受理で出ても、鍵を外して振り直さない。dot の「複数 family の before/after と公開」）。ただし待ちの鍵が続報で警報に変わった時は、§4.2 の「待っている通常の報が続報で警報に変わったら段 4 を当てる」を保持より先に当てる（T05 の期待。変わったかの決め方と、同じ公開に新しい警報の鍵も入る時の並べ方の基準にする差分の列の位置は §4.2 のその行。ヘルツ r9 の P2、r19）。期限と次の報が同じ公開に入って current が途中で 0 になっても段・札は保つ（閉じた印は (m) の 8 で途中の区切りで外れる）。公開の前に閉じていて末尾で閉じていない鍵は、新しいカードとして R1 と 7 件目の規則で出る（札は nextLetter）。公開の区切りによらないのは、同じ入力の列（順と配送の証拠を含む）での各鍵の閉じた印と勝ち手（出ているカードの報）と、公開の後に表示の対象になる鍵の集合（勝ち手があり閉じていない鍵。6 枚に出るか待ちか 7 件目で外したかは問わない）だけ（dot #19 の J11 を絞った形）。段・札・待ち・待ちからの補充の順・消えたカードの一覧は各公開の規則（§4.2、この (h)、(i)）で決まり、まとめた公開と分けた公開の同じさから外す（dot #19 の報告 §2 の表の差は仕様どおり）。
- (i) 消えたカードの一覧（dot の J7、P4-EEW-D-REMOVAL-CARD）: U-E の分は EventID のカードごとに作る。1 件を作るのは 2 つのときだけ: ① 前の公開でカードに出ていた鍵が、この公開の後に出ていない ② 待ちの鍵か 7 件目で外した鍵（閉じていない）が、この公開で U-Q で閉じたか、current が全部無くなった（どちらも件数の箱から消える。今の :940 が subject ごとに載せるのと同じ所で載る）。② の U-Q で閉じた時の理由は ended で、U-E の差分の無い公開でも載せる（統合担当の決め。今の `projectRemovals`〔`display-wire.ts`:939〜:940〕は shown・waiting を見ずに current の消えた subject ごとに載せるので、出ていない鍵も消える時に一覧に載る。閉じた鍵は後の期限で載せないので、1 つの鍵は閉じた時と期限を合わせて 1 件）。理由は、鍵の current が残り閉じた印が立ったなら ended。current が残らないなら、鍵の最後の current が消える差分を使い、その差分で消えた current（最後の current が消える直前の勝ち手）の subject を ref に、その差分の理由を理由にする（同じ公開に勝ち手だった current を消す差分が 2 つ以上あっても 1 つに決まる。例: N43〔受信 1000・報時刻 1060〕→ N45〔受信 1020〕→ 1600 に 43 の期限と同じ返信で遅れた F45 は、43 の expired でなく 45 の ended。ヘルツ r9 の P2）。差分の理由は、生きている報の期限は expired と updatedAt、終端の期限は cancelled・ended、遅れた最終報・取消は ended・cancelled、U-E の容量の退去は evicted。7 件目で外したカードと待ちに回したカードは、外した時には載せない（current が残り、件数の箱に数える。今の訓練の外し `display-wire.ts`:250〜:255 も差分が無く載らない）。閉じた EventID は、閉じた時に載せたので、後で current が無くなっても載せない。ref は、current が残らない時は上の subject、current が残り閉じた印で載せる時は、閉じた時点の U-E の勝ち手の subject（U-E の消える差分が無いため。ヘルツ r10 の P2）の、今の sha256([unit, operation, subject])（:941）。通常から終端への header の入れ替えと、(c)(d) で消す別の family の差分は、カードが出たままなので載せない。再起動の公開は今のとおり載せない（:937）。同じ公開で閉じた印と期限が重なったら、current が残らない側の理由を取る。
- (j) 同じ報の受け直し（dot の J8。dot #19 の報告 §3 で 2 つに分けた）: ① gate がある間に、版の比べ（`version.ts` の compareVersion）が same で中身も同じ再送は duplicate（`version.ts`:96。current・印・表示・音を変えない）。Control/DateTime の読めない電文の再送は比べが undecidable（`version.ts`:34）で held になり（:102）、decision は unchanged・理由 stale、current の版は変えず音も無いが、未確認の印を current に写した表示差分を出す（`eew.ts`:493。nextMark〔`version.ts`:105〜:107〕は同じ versionKey の印を替えないので、出るのは印が初めて付く再送の 1 件だけ）。② gate が無く印の family の記録だけがある時の同じ版の再送は duplicate とは限らず、下のとおり older・stale・採るのどれかになる（horizon の外の取消を cancelOnly で鳴らし印だけができた後の同じ取消は、まとめた公開でも分けた公開でも older でカードなし、取消の音の intent は最初の 1 件だけ。dot #19 の 2 手）。② の時（再起動・gate の 24 時間の後・cancelOnly の後）は P3-EEW-RESTART-CORRECTION-001 のまま: 同じ版の発表・続報は、horizon（`eew.ts`:540 の base＋600,000 が受けた時刻より後）を通る時だけ採って current を作り直し（P3-ERC-D-SCOPE=A）、カードは新しい表示の区間として出る。horizon を通らなければ今のとおり stale で拒み、今の current・表示を変えない（`eew.ts`:540〜:543 の拒みは state をそのまま返す。別の family の current があればそのまま残り、無ければ切れのまま。ヘルツ r4 の `N43 → 23:59 に N45 → 翌 00:00 に 43 の gate が切れる → 同じ N43` は通常の行で、N45 のカードのまま。§9.2 の通常×horizon・容量で拒む）。同じ版の最終報は、SCOPE の A の字（`p3-eew-restart-correction.json`:35）が「最終報（受け直し）」も current を作り直すと名指すが、1a の前は最終報が current を作らなかった（`eew.ts`:462）上の裁定なので、P4-EEW-D-REFINAL=B（SCOPE の字を改める、§7 の 20。B は current を作らない。残る別の family の current は (l) の表で扱い、通常の current は消し、終端の current は報時刻が送り直しの最終報以上なら残す。通常の current を消さないと、再起動の後に受けた別の family の予測が最終報の後に残る）。音は、その family の記録にその版の種類（report・cancel）がある時（通知済み）だけ `eew.ts`:676 の照合で鳴らない。初回の配送を通知の上限で拒んだ版は、:692 の notified が偽で :705 が種類を記録しないので、受け直しで鳴りうる（:482 のコメントと P3-ERC の AC03 (6)。カードの有無は REFINAL のとおり）。取消の再送は older（:485）、時刻の読めない取消の再送は :485 で採られ、EventID に current があれば取消のカードを作る（音は、その版の取消が通知済みなら :676 で鳴らない。`version.ts` の versionKey は読めない時刻を字のまま比べる）。訂正は stale（P3-ERC-D-RULING=A）。07:06 の問い 9 の A は「再起動だけでは戻さない」の答えで、受け直しは別の受理（統合担当の決め。根拠は P3-ERC-D-SCOPE と P3-ERC-AC03 (1) の「同じ版の発表の受け直しまで画面に出ない」）。取り直しの報は :420 で採らないので、起動の後の取り直しではカードは戻らない。horizon で拒んだ取消の再送は duplicate でなく older・stale になるが、表示は変わらない（dot の J8 の 2 手）。取消の音が変わらないのは、初回の取消が通知の記録（その family の記録の cancel の種類）にある場合だけ（採らない取消は `eew.ts`:518〜:519、採った取消は :676 で intent を作らない）。初回の取消を admitIntents が収めず :521 で拒んだ時は印も記録もできないので、同じ取消の再送が収まれば取消の音が鳴る（T01 の拒否の後の再送の列）。
- (k) 取消の音（dot の J5）: §9.3 の B（作者 12:4x）。鳴るのは admitIntents が intent を収めた時だけで、収められない時は今のとおり intent を作らない（dot の 64 EventID の probe。B でも変わらない）。AC01 (7) はこの上限を仮定に置き、拒んだ時の契約は今の admitIntents のまま。本契約が音について決めるのは、同じ入力の列・同じ配送の証拠・同じ容量（他の intent が上限をどれだけ使っているか）・同じ配送の更新の列のもとで U-E が作る intent まで（dot #19 の報告 §3 の J5・J11 の音）。intent は owner の受理で決まり、wire の公開の区切りには依らない。実際に鳴った音、SSE の送る区切り、配送を始めた時刻は含めない（新しい版の取消は同じ EventID の始まっていない intent を置き換える〔`eew.ts`:745〜:747〕ので、2 つの受理の間に配送が始まったかで鳴る回数が変わりうる）。
- (l) 同じ最終報の受け直しで残る別の family の current（P4-EEW-D-REFINAL-OTHER、統合担当の決め 2026-12-07 14:58、ヘルツ r7 の P1）: REFINAL の B（gate が無く印の family の記録と同じ版の最終報は自身の current を作らない）の時に、同じ EventID に残る別の family の current を下の表で扱う。「新しい」は、残る current の報時刻が送り直された最終報の報時刻以上（OLDER-AFTER-TERMINAL の B の「以前」に合わせ、同じ時刻は新しい側）。消す理由は ended、gate の currentUntil は (c) と同じく null。

| 残る別の family の current | 古い | 新しい（同じ時刻を含む） |
|---|---|---|
| 通常（生きている報） | 消す。根拠: 作者の裁定 14:38 で採った REFINAL の B の字（判断カード :43「再起動の後に受けた別の種類の予報のカードがあれば、それは消える」。VXSE45 の受け直しで VXSE43 の current が残る向きも同じに読むのは統合担当の読み）。再起動の無い同じ順（F43 → 報時刻の古い N45 → 同じ F43）は、2 手目が OLDER の B で N45 の current を作らず、F43 のカードのまま | 消す。根拠は左と同じ。再起動の無い同じ順（F43 → 報時刻の新しい N45 → 同じ F43）は、2 手目の (d) で N45 のカードになり、3 手目は gate があるので duplicate で N45 のカードのまま |
| 終端（最終報・取消） | 消す。根拠: 統合担当の決め（カード :43 の「予報のカード」が終端のカードを含むかは字だけでは決まらない。OLDER の B は報時刻が終端以前の報だけを名指すので当たらない。期限の過ぎた最終報・(c) と同じ形）。再起動の無い同じ順（F43 → 報時刻の古い F45 → 同じ F43）は、2 手目が OLDER の B で F45 の current を作らず F43 のカードのまま。再起動の後はこのマスで F45 のカードが消えて何も出ない | 残す（current・表示差分を変えない）。根拠: 統合担当の決め（2026-12-07 14:58）で、作者が 14:38 に採った OLDER-AFTER-TERMINAL の B の条文（本契約の分岐の B「終端の current の報時刻以前の、別の family の通常報・最終報は、採っても（gate・印・通知は今のとおり）current を作らず、終端の current を消さない」）に従う。判断カード :40 で作者が採った場面は報時刻の古い予報で、送り直しの最終報ではない。当てる順は (m)。再起動の無い同じ順（F43 → 報時刻の新しい F45、または N45 → C45 → 同じ F43）も、最後の手は duplicate で同じ |

- (m) 当てる順: この節の規則が 1 つの入力か 1 回の公開で 2 つ以上当たるときは、この順で当て、先に決まった所で決まる。ほかの所の当てる順の字はここを指す。
  1. 期限: owner は U-E の受信の直前に U-E の期限を回収する（`owner-runtime.ts`:483〜:484。U-E は `eew-unit.ts`:338 で reclaimDeadlineBeforeReceive が真）。期限の差分は、同じ公開の受信の差分より前に並ぶ。期限の来た current は、次の報の規則（3〜7）より前に消えている。
  2. 受理: 今の判定（duplicate・held・older〔`version.ts`、gate が無く印の記録だけの時は `eew.ts`:484〜:485〕、horizon〔:540〕、容量、採らない取消の cancelOnly〔:517〜:534〕）。採らなければ current・表示は変えない（(j)）。例外は held で、版も current の種類も変えず、未確認の印を前の current に写した表示差分を出す（`eew.ts`:493、P4-DW-D-EEW-UNCONFIRMED=A。current の種類が変わらないので 8 の印は変わらない）。
  3. OLDER-AFTER-TERMINAL の B: 採った通常報・最終報の報時刻が、別の family の終端の current の報時刻以前なら、current を作らず (c)(d) を当てない（(d)）。
  4. REFINAL の B: gate が無く印の family の記録と同じ版の最終報は、自身の current を作らず、残る別の family の current を (l) の表で消す（(j)(l)）。
  5. 遅れた終端: 最終報の 2 分・取消の 10 分が受けた時に過ぎていれば作らず、EventID の current を全部消す（P4-EEW-D-LATE-FINAL・LATE-CANCEL、§9.2 の頭の注）。
  6. EventID に current が無い取消は作らない（(b)。再起動の後は RESTART、期限の後は CANCEL-AFTER-EXPIRY）。
  7. ほかは (b) で作り、(c)(d) で別の family の current を消す。1 つの受理の中では、作る差分を、消す差分より前に出す（`eew.ts` の changed を呼ぶ順。wire の差分〔RuntimeDisplayChange〕には受理の区切りが載らないので、8 の畳み込みは差分ごとに当てる。この順なら 1 つの受理の途中で鍵の current が 0 に見えず、終端の報の受理の途中は終端の current があり、通常報の受理で終端を消す差分の前は終端が残るので、差分ごとに当てても受理の区切りで当てた時と同じ印になる）。
  8. wire の閉じた印の畳み込み（(g)、P4-EEW-D-CLOSED-FOLD）: 公開の U-E と U-Q の差分を、wire が受けた列の並び（`display-wire.ts`:816 の source.displayChanges。publisher が owner の返信を受けた順で、入力の時刻で並べ直さない。取り直しの採用は正味の差分〔`owner-runtime.ts`:709〕をその並びのまま見る。U-E は取り直しの報を採らない〔`eew.ts`:420〕ので、これは U-Q の差分だけの話）で、subject ごとにまとめる前に 1 つずつ見て、その差分の鍵の印を決める。その鍵の current が無ければ外す。終端の current があれば、前の印か、その差分の時点の U-Q の記録（前の公開までの索引に、この公開のそれより前の U-Q の差分を当てた物）に VXSE51・52・53 の source があれば立て、どちらも無ければ外したまま。生きている current だけなら外す。U-Q の差分では U-E の current はそのままで同じ式を当てる。これで同じ入力の列は、公開の区切りによらず同じ印になる（dot #19 の反例 A〔閉じた終端 → 新しい通常報 → 新しい終端、16 列〕と B〔`(F43)|(UQ+,UQ-)`・`(UQ+,F43,UQ-)`〕）。r8 の「鍵の current が 0 になった所で外す」は、この式の current の無い場合に含まれる。今の `display-wire.ts`:697〜:700 の changesOf は同じ subject の差分を最後の after 1 つにまとめ、U-E と U-Q を別の列に分けるので、changesOf は U-T・U-Q の射影も使い allowedPaths の外なので変えず、:816 の projectEew の呼び出しで、まとめる前の U-E と U-Q の差分の列（source.displayChanges を 2 つの unit に絞り、順を保つ）も渡す。
  9. wire の決め: まとめた差分を当て、差分のあった鍵と U-Q の差分のあった鍵ごとに 1 回、勝ち手 (a) → 閉じた印は 8 の畳み込みの値をそのまま使う（公開の末尾の U-Q の記録で決め直さない）→ 段・札・待ち（§4.2 の鍵どうしの順、(h)）→ 待ちからの補充を 1 回 → 消えたカードの一覧 (i)。

A で `sequences.json` の期待が変わらないことを確かめた範囲: `tools/corpus/sequences.json` の全 sequence で、再起動を挟まずに VXSE43 と VXSE45 を両方受ける区間は 0 本（スクリプトで数えた）。(c)(d) が当たる場面は sequences.json に無い。手で組んだ `test/snapshot-sse/corpus.test.ts` の 3 つの it（:63・:152・:171、区分の読めない起動で両方の family を流す列）は (b)(c) が当たり、期待が変わる（表 §5 の r16 の行。r4〜r13 はこの 3 つを数えていなかった）。
`oracle.test.ts`:146〜:147 は、current の無い U-E の subject を gate から読む（取消の gate なら cancelled、終端なら released、ほかは expired）。(c) で消した別の family は、gate が通常の報なので expired と読まれる。
`test/eew-unit/eew-unit.test.ts` の 43 と 45 を混ぜた試験: :156〜:162 は同じ EventID の 43 の後に 45 を採り（生きている current どうしで (c)(d) は当たらない）、43 の取消の intent が 0。印の証拠が unattempted（:29〜:35 の emptyState に evidenceUnknownUntil が無く、`eew.ts`:610〜:613 の (1) で取消は鳴らない）なので B でも 0 のまま。:615〜:617 は取消の後に別の EventID の VXSE45 の最終報を受け、終端の current ができるので表 §5 の行で期待を改める。

### §9.2 カードの状態と出来事の表

状態（行）: 無し（その EventID の current・gate・印のどれも無い）／通常（勝ち手が生きている報）／最終（勝ち手が最終報で、閉じた印が無い）／取消（勝ち手が取消で、閉じた印が無い）／閉（勝ち手が終端で、閉じた印がある）／切れ（current は無いが gate か印が残る。期限の後・再起動の後・遅れた終端の後）。
出来事（列）: 通常報 43／通常報 45／最終報 43／最終報 45／取消 43／取消 45／held／duplicate／版が古い／horizon・容量で拒む／U-Q が来る／U-Q が消える／期限／再起動。6 行 × 14 列 ＝ 84 組。
音は状態でなく印で決まる（§9.3）。表の「今の規則」は `eew.ts`:609〜:618 と :671〜:688 のまま。「取消の音」は §9.3 の B（:617 の抑止を当てない）で、admitIntents が収めた時（§9.1 (k)）。
「中身」はカードに出す報。「元」は取消のカードに出す元の報の時刻（§9.1 (e)）。「一覧」は消えたカードの一覧（§9.1 (i)）。
最終報・取消の列は、採った報で受けた時に 2 分・10 分が過ぎていれば（P4-EEW-D-LATE-FINAL・LATE-CANCEL）その EventID の current を全部消して切れ（一覧は、カードに出ていたら ended・cancelled）。10 分が過ぎた取消を採るのは、その取消の family の gate か印の記録があるときだけで（`eew.ts`:540〜:541 の horizon）、無ければ「horizon・容量で拒む」の列になる。別の family の終端の current の報時刻以前の通常報・最終報（P4-EEW-D-OLDER-AFTER-TERMINAL の B、§9.1 (d)）と、gate が無く印の family の記録と同じ版の最終報の受け直し（P4-EEW-D-REFINAL の B、§9.1 (j)(l)）がこの注と同じマスに当たる時の順は §9.1 (m)。1 回の公開に 2 つ以上の入力（期限・受理・U-Q の差分）が入る時も §9.1 (m)（期限が先。表の各マスは区切り 1 つの動きで、閉じた印は (m) の 8 で区切りごとに畳み込む）。この注は各行で繰り返さない。

#### 無し

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常 | 43 の報 | 今の規則（第 1 報） |
| 通常報 45 | 通常 | 45 の報 | 今の規則（第 1 報） |
| 最終報 43 | 最終。同じ運用区分・EventID の U-Q の記録に VXSE51・52・53 の source が先にあれば閉（この報を採った公開で閉じた印を立てる。前の公開でカードに出ていないので一覧に載せない、§4.3・§9.1 (g)(i)）。遅れていれば gate と印だけができて切れ | 最終報。閉・切れならカードなし | 今の規則 |
| 最終報 45 | 43 と同じ | 同上 | 今の規則 |
| 取消 43 | 切れ（EventID に current が無いのでカードを作らない。gate と印はできる） | カードなし | 取消の音（印が無いので証拠は unknown、`eew.ts`:610〜:611） |
| 取消 45 | 43 と同じ | カードなし | 取消の音 |
| held | 起きない（gate も印の記録も無いので版を比べない。dot も到達しない） | — | — |
| duplicate | 起きない | — | — |
| 版が古い | 起きない | — | — |
| horizon・容量で拒む | 通常報なら無し。取消は cancelOnly で intent を収めたら印ができて切れ、収めなければ無し | カードなし | 通常報は鳴らない。取消は cancelOnly で取消の音（:517〜:521） |
| U-Q が来る | 無し（震度速報だけでは U-E の gate・印もカードもできない） | — | 鳴らない |
| U-Q が消える | 無し | — | 鳴らない |
| 期限 | 無し | — | — |
| 再起動 | 無し | — | — |

#### 通常

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常 | cardEntry（報時刻の新しい方、同じなら VXSE43。今のとおり）。45 の生きている current は並んだまま合成に入る | 今の規則（警報への切替・危険が増えた時。45 を採った後の 43 は :615 で抑える） |
| 通常報 45 | 通常 | 同上 | 今の規則 |
| 最終報 43 | 最終。43 の current を最終報に替え、45 の current を消す（ended、(c)、45 の gate の currentUntil は null）。U-Q の記録に source が先にあれば閉（§4.3） | 最終報、塗りを 2 分残す。一覧は載せない（カードは出たまま）。閉ならカードなし・一覧に ended | 今の規則（最終報だけの報は普通の音） |
| 最終報 45 | 43 と同じ（family を入れ替える） | 最終報 | 今の規則 |
| 取消 43 | 取消。43 の subject に取消の current（43 に current が無くても、(b)）。45 の current を消す（cancelled、(c)）。U-Q の記録に source が先にあれば閉（P4-EEW-D-CANCEL-UQ=A） | 取消のカード。元と震源は採る前の勝ち手から。閉ならカードなし・一覧に ended | 取消の音 |
| 取消 45 | 43 と同じ（family を入れ替える） | 取消のカード | 取消の音 |
| held | 通常（勝ち手は替わらない） | held の subject に current があれば未確認の印を写す（:493） | 鳴らない |
| duplicate | 通常 | 変えない | 鳴らない |
| 版が古い | 通常 | 変えない | 鳴らない |
| horizon・容量で拒む | 通常（取消は、その family の gate か印の記録があれば horizon で拒まれない、`eew.ts`:541。拒まれた取消はカードを替えない。gate が無く印の記録だけの同じ版の受け直しが horizon で拒まれた時も通常のままで、別の family の current が残る、§9.1 (j)） | 変えない | 通常報は鳴らない。取消は cancelOnly で取消の音 |
| U-Q が来る | 通常（最終報の前のカードは閉じない、07:06 の問い 4 の A） | 変えない | 鳴らない |
| U-Q が消える | 通常 | 変えない | 鳴らない |
| 期限 | 勝ち手が切れたら、残る生きている current の cardEntry へ（dot の「通常×期限」）。残らなければ切れ | 残る報。切れなら一覧に expired | 鳴らない |
| 再起動 | 切れ（印は残る） | カードなし。一覧に載せない | 鳴らない |

#### 最終

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常。最終報の current を消す（同じ subject なら置き換え、別の subject なら replaced、(d)）。別の family で報時刻が最終報以前なら P4-EEW-D-OLDER-AFTER-TERMINAL（B: 最終のまま） | 新しい 43 の報（retainedPrediction なし、transition activated、(f)） | 今の規則 |
| 通常報 45 | 43 と同じ | 新しい 45 の報 | 今の規則 |
| 最終報 43 | 最終（新しい最終報。2 分は新しい base から）。前の最終報の current を消す。別の family で報時刻が前の最終報以前なら OLDER-AFTER-TERMINAL | 新しい最終報 | 今の規則 |
| 最終報 45 | 43 と同じ | 新しい最終報 | 今の規則 |
| 取消 43 | 取消。最終報の current を消して取消の current を作る | 取消のカード。元は最終報の時刻（P2-4） | 取消の音 |
| 取消 45 | 43 と同じ | 取消のカード。元は最終報の時刻 | 取消の音 |
| held | 最終 | 未確認の印を最終報の current に写す | 鳴らない |
| duplicate | 最終（同じ最終報の再送は (f) で gate と比べて duplicate） | 変えない | 鳴らない |
| 版が古い | 最終 | 変えない | 鳴らない |
| horizon・容量で拒む | 最終 | 変えない | 取消は cancelOnly で取消の音 |
| U-Q が来る | 閉（wire が鍵に閉じた印を立て、カード・待ち・合成・件数から外す） | カードなし。一覧に ended | 鳴らない |
| U-Q が消える | 最終（U-Q の source がある間は閉なので、この行では起きない） | 変えない | 鳴らない |
| 期限 | 切れ（最終報の 2 分） | カードなし。一覧に ended | 鳴らない |
| 再起動 | 切れ | カードなし。一覧に載せない | 鳴らない |

#### 取消

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常。取消の current を消す（同じ subject なら置き換え、別なら replaced、(d)）。同じ family で版が同じか古ければ version.ts:97・:99 で older。別の family で報時刻が取消以前なら OLDER-AFTER-TERMINAL（B: 取消のまま） | 新しい 43 の報だけ。取り消した予測は引き継がない（07:06 の問い 1 の A） | 今の規則（第 1 報を鳴らした後なら、警報への切替・危険が増えた時だけ） |
| 通常報 45 | 43 と同じ | 新しい 45 の報だけ | 今の規則 |
| 最終報 43 | 最終。取消の current を消す。別の family で報時刻が取消以前なら OLDER-AFTER-TERMINAL | 最終報 | 今の規則 |
| 最終報 45 | 43 と同じ | 最終報 | 今の規則 |
| 取消 43 | 取消。同じ family の新しい版の取消なら同じ subject で作り直し、別の family なら前の取消の current を消して 43 に作る（(c)） | 元は前の取消の cancel の欄から写す。10 分は新しい取消から | 取消の音（同じ family の改めた取消は 07:06 の問い 2 の A、別の family は §9.3 の B） |
| 取消 45 | 43 と同じ | 同上 | 同上 |
| held | 取消（時刻の読めない取消も held。dot の probe） | 未確認の印を取消の current に写す | 鳴らない |
| duplicate | 取消（同じ版の取消の再送。(f) で gate と比べて duplicate） | 変えない | 鳴らない（:676 の noticed も） |
| 版が古い | 取消 | 変えない | 鳴らない |
| horizon・容量で拒む | 取消 | 変えない | 取消は cancelOnly で取消の音（同じ版は noticed で鳴らない） |
| U-Q が来る | 閉（P4-EEW-D-CANCEL-UQ=A） | カードなし・一覧に ended | 鳴らない |
| U-Q が消える | 取消 | 変えない | 鳴らない |
| 期限 | 切れ（取消の 10 分） | カードなし。一覧に cancelled | 鳴らない |
| 再起動 | 切れ | カードなし。一覧に載せない | 鳴らない |

#### 閉

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常（終端の current が消え、閉じた印も外れる）。別の family で報時刻が終端以前なら OLDER-AFTER-TERMINAL（B: 閉のまま） | 新しい 43 の報。新しいカードとして R1・7 件目の規則で出る | 今の規則 |
| 通常報 45 | 43 と同じ | 新しい 45 の報 | 今の規則 |
| 最終報 43 | 閉（閉じた印を引き継ぐ。U-Q の source の今の有無によらない、dot の J4） | カードなし | 今の規則 |
| 最終報 45 | 43 と同じ | カードなし | 今の規則 |
| 取消 43 | 閉（閉じた印を引き継ぐ） | カードなし。current の元は (e) で直前の勝ち手から（閉じた取消なら cancel の欄） | 取消の音 |
| 取消 45 | 43 と同じ | 同上 | 取消の音 |
| held | 閉 | — | 鳴らない |
| duplicate | 閉 | — | 鳴らない |
| 版が古い | 閉 | — | 鳴らない |
| horizon・容量で拒む | 閉 | — | 取消は cancelOnly で取消の音 |
| U-Q が来る | 閉 | — | 鳴らない |
| U-Q が消える | 閉（閉じた印は U-Q の source が無くなっても外れない） | — | 鳴らない |
| 期限 | 切れ（current が全部無くなり、閉じた印も外れる。CLOSED-SPAN） | 一覧に載せない（前の公開でカードに出ていない） | 鳴らない |
| 再起動 | 切れ（wire の記憶ごと消える） | — | 鳴らない |

#### 切れ

| 出来事 | 次 | 中身・元 | 音 |
|---|---|---|---|
| 通常報 43 | 通常（gate があり同じ版・同じ中身なら duplicate で切れのまま。gate が無く印の記録だけなら、horizon を通る時だけ同じ版でも採る、§9.1 (j)） | 新しい 43 の報（transition activated） | 今の規則（第 1 報を鳴らした後なら、警報への切替・危険が増えた時だけ。同じ版の受け直しは、その版が通知済みなら :676 で鳴らず、未通知なら鳴りうる） |
| 通常報 45 | 43 と同じ | 新しい 45 の報 | 今の規則 |
| 最終報 43 | 最終。U-Q の記録に source があれば閉（CLOSED-SPAN の A では、前の閉じた印は引き継がず今の記録で決める）。gate が無く印の記録と同じ版の受け直しは切れのまま（REFINAL の B） | 最終報か、閉・切れならカードなし | 今の規則（同じ版の受け直しは通常報 43 の行と同じ） |
| 最終報 45 | 43 と同じ | 同上 | 今の規則 |
| 取消 43 | 切れ（EventID に current が無いのでカードは作らない。再起動の後は 07:06 の問い 9 の A、期限の後は P4-EEW-D-CANCEL-AFTER-EXPIRY の A。horizon の外でも採るのは、取消の family の gate か印の記録があるときだけ、`eew.ts`:541。無ければ cancelOnly） | カードなし | 取消の音（証拠は印の値。復元の後は started の intent の EventID だけ unknown に上がる、`eew-unit.ts`:171〜:173。印の無い取消は unknown） |
| 取消 45 | 43 と同じ | カードなし | 取消の音 |
| held | 切れ（gate の未確認の印だけ。current が無いので表示差分なし） | — | 鳴らない |
| duplicate | 切れ（gate がある間の同じ報。Control/DateTime の読める同じ取消の再送は gate が無ければ版の比べが older で、reason は stale。時刻の読めない取消の再送は `eew.ts`:485 の missing で採る、§9.1 (j)） | — | 鳴らない |
| 版が古い | 切れ | — | 鳴らない |
| horizon・容量で拒む | 切れ | — | 取消は cancelOnly で取消の音 |
| U-Q が来る | 切れ | — | 鳴らない |
| U-Q が消える | 切れ | — | 鳴らない |
| 期限 | gate と印の 24 時間が両方過ぎたら無し（印は時計を確かめた期限の入力でだけ外す、`eew-unit.ts`:238） | — | — |
| 再起動 | 切れ（印は保存される、gate は消える） | — | — |

表で決めたこと:

- 2 巡目の P2-4（最終報→取消の元の時刻）: 最終の行の取消の列。元は最終報の時刻。閉の行の取消の列も (e) で直前の勝ち手から写す（dot の J6 の 4 手 `N45 → C43 → UQ+ → C45` は C43 の cancel の欄から最初の N45 の時刻と震源を写す）。
- 2 巡目の P2-5（遅れた最終報）: 表の頭の注。current を作らず、前の current は前→null（理由 ended）。表 §3 の「前→新（after は消えない）」は期限内の最終報だけの字。無し・切れの行の遅れた最終報・取消は gate と印ができるので切れ（dot の「無し×遅い最終」）。
- 通常の行の期限の列: 勝ち手が先に切れても、残る生きている current があればそのカードのまま出す。
- dot の J4: 閉の行の最終報・取消の列は閉じた印を引き継ぐ。2 巡目の UQ-CLOSED-LATCH（「通常報まで戻さない」）と r3 の「current が替わると entry と一緒に消える」の食い違いは、(g) の「鍵の current が残る間は終端→終端で引き継ぎ、通常報か current が全部無くなる時に外す」で解いた。current が全部無くなった後は P4-EEW-D-CLOSED-SPAN。
- dot の J3: 「古い予測を戻さない」が指すのは、終端を採る前から持っていた current（(c) で消す）。後から初めて受ける別の family の報時刻の古い報は P4-EEW-D-OLDER-AFTER-TERMINAL。

### §9.3 取消の音（P4-EEW-D-CROSS-FAMILY-SOUND、作者 12:4x で B）

今のコードで取消が鳴る条件（`eew.ts` を開いて確かめた）:

- (1) その EventID の通知の証拠が unattempted でない（:613。印が無ければ取消では unknown、:610）。
- (2) VXSE43 の取消なら、その EventID で VXSE45 の報を一度も採っていない（:617 の eligibleNotice）。vxse45Accepted は VXSE45 を採ると、取消でも真になる（:697）。取消の順は関係しない。
- (3) その family の記録に、同じ版の取消の通知が無い（:676 の noticed、:326〜:329）。
- 採らない取消（horizon の外の未知の subject、容量）も、(1)(3) を満たせば cancelOnly で鳴る（:515〜:521）。(2) は当たらない。
- どれも、admitIntents（:738〜:779）が intent を収めた時だけ（§9.1 (k)）。

案:

- A 今のまま。
- **B 取消には (2) を当てない（:617 の式の先頭に「取消なら真」を足す。行の数は変えない。:617 は他の契約が «» で引く行なので、配送で付け直す）。作者 12:4x の問い 2 ＝ B「取消には抑止を当てない」（判断カード `2026-12-07-E0-1a-3巡のNO-GOと取消の音.md`:16）で確定。**
- C 取消は EventID で 1 回だけ。もう片方の family の記録に取消の通知（kinds の cancel）があれば鳴らさない。同じ family の発表時刻を改めた取消は鳴る。

場面ごとの取消の音の回数（どれも (1) を満たし、版は全部違い、intent が収まる）:

| 場面 | A | B | C |
|---|---|---|---|
| 1. 43 だけ → 43 の取消 | 1 | 1 | 1 |
| 2. 45 だけ → 45 の取消 | 1 | 1 | 1 |
| 3. 43・45 → 43 の取消 → 45 の取消 | 1（45 だけ） | 2 | 1（43 だけ） |
| 4. 43・45 → 45 の取消 → 43 の取消 | 1（45 だけ） | 2 | 1（45 だけ） |
| 5. 43・45 → 43 の取消だけ（45 の取消は来ない） | **0** | 1 | 1 |
| 6. 45 だけ → 43 の取消だけ | **0** | 1 | 1 |
| 7. 43 だけ → 43 の取消 → 45 の取消（45 の報は無い） | 2 | 2 | 1 |
| 8. 43 だけ → 43 の取消 → 発表時刻を改めた 43 の取消（07:06 の問い 2 の場面） | 2 | 2 | 2 |
| 9. 43・45 → 43 の取消 → 発表時刻を改めた 43 の取消 | **0** | 2 | 2 |

判断カードで推奨に置いた基準: K8 の「鳴らないより、二重に鳴るほうがまし」。これは判断カード K8 でリーベが出した基準で、作者が 2026-10-22 に「推奨通りで進めてください。」で受けた（判断カード 07:06 の :99・:105）。
A は場面 5・6・9 で取消の音が一度も鳴らない。B は場面 3・4・7・9 で 2 回鳴る。
配送の上限で intent が収まらない時は、B でも鳴らない（dot の J5。§9.1 (k)）。訓練・試験の取消は desktop だけ（:500）。
