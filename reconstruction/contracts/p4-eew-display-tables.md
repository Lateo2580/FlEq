# P4-EEW-DISPLAY-001 発注 1a の表（下書き、baseOid は未割り当て）

本契約 `p4-eew-display.json` の条文が引く表。起草は 7ab3a007（main と同じ）の木で行った。
行番号は 7ab3a007 の行。DS は版 51（`~/dev/fleq-s0-draft/.tmp-s0/ds-v51/`、repo の外）。
r2（2026-12-07）: 94bcc945 のレビュー 2 本（ヘルツ thread 01a24d92 と契約適合の子、どちらも NO-GO）の指摘と、作者 2026-12-07 08:00 の裁定を当てた。

## §0 出どころの書き方

- 作者の裁定と書くのは、作者の字（「」）を file:行で引ける物だけ。
- 本契約が新しく写す作者の裁定は 2 つ。判断カードは repo の外（`~/Obsidian/Liebe/Artifacts/FlEq/判断カード/`）なので evidenceRefs には入れない。
  - 作者 2026-12-07 07:06「e0-1a-text のうち2はA、7はB、他は推奨で進めてください。」（`2026-12-07-E0-1a-字で聞く問い.md`:16。採った案の字は :18〜:28 の表〔リーベの字〕、「起草で当てること」:30〜:33 はリーベの読み）
  - 作者 2026-12-07 08:00「判断を要する事項については、すべて推奨で進めてください。」（`2026-12-07-E0-1a-起草で出た問い.md`:13。問い 1 は P4-EEW-D-TRAINING-SCOPE の ★A〔:26〕、問い 2 は最終報のカードの読みの ★A〔:41〕）
- spec・契約に記録済みの作者の裁定も、その記録の file:行で引いて使う: 2026-12-06 06:29（spec:890・:892）、06:32（spec:196、判断カード 07:06 の :253 に字）、12:44 の問い 4（spec:892 の待ちの順）、P3-LIFE-D-SKEW の「作者裁定（2026-10-10）: A」（`p3-lifetime-and-eew-gate.json` の decisionBranches）、P3-CK-D-UNVERIFIED-EEW の「作者裁定（2026-10-20 夕）: A」（`p3-clock-check.json` の decisionBranches）。
- 2026-12-06 16:01・18:29・18:49 の作者の返事は、見本のページの控え（`~/research/fleq-display-design/p4design-canvas/prep-1206/x1-pending.md`・`lm-pending.md`、repo の外）にある。判断カードにも spec r8 にも無い（spec r8 §0 が「版 51 の後の作者の裁定は書いていない」と書く）。本契約はこれらの中身を R3・R4 の「統合担当の読み」としてだけ使い、照合を発注の前の条件にする（Q-EEW-LATER-RULINGS）。
- 作者 08:00 の字は、図を見せていない問い（D5 の後半・D9・D12・D17・D18a）では「推奨を仮に採った。図で確かめる」と書き、発注を止める条件から外さない。
- ほかは「統合担当の決め」か「統合担当の読み」。

## §1 作者の裁定と採った案

| 問い | 分岐 | 採った案（カードの字） | 本契約で当てる所 |
|---|---|---|---|
| 07:06 の 1（D1） | P4-EEW-D-AFTER-CANCEL | A 第 4 報のカードに戻す（取り消された予測は引き継がない） | AC01 (4)、AC03 (2) |
| 07:06 の 2（D28） | P4-EEW-D-SECOND-CANCEL | A 今のまま、2 本目の取消でも鳴る | AC01 (7)。問いの場面は同じ family の発表時刻を改めた取消（カード :83〜:87） |
| 07:06 の 3（D3） | P4-EEW-D-FINAL-PAINT | A 最終報の 2 分は塗りを残す | AC03 (3) |
| 07:06 の 4（D8a） | P4-EEW-D-QUAKE-FIRST | A 震度速報が先でもカードを出して鳴らす | AC03 (4) |
| 07:06 の 5 | P4-EEW-D-FINAL-NO-CARD-MAP | A 開いた震度分布を消さない | AC03 (5) |
| 07:06 の 6（D16） | P4-EEW-D-SEVENTH-PLACE | B 外した段の下を詰めてから 7 件目を出す | AC05 (1)、§4.2 |
| 07:06 の 7（D5 の前半） | P4-EEW-D-TRAINING-ROW | B 訓練のカードを通常の後ろへ回す（推奨は A だった） | AC04 (4)、§4.1 R5 |
| 07:06 の 8（D4） | P4-EEW-D-TRAINING-SEVENTH | C 外さず、段が空いたら訓練の 7 件目を出す | AC05 (4)(6) |
| 07:06 の 9（D7） | P4-EEW-D-RESTART | A 再起動の後は戻さない | AC01 (3) |
| 08:00 の 1 | P4-EEW-D-TRAINING-SCOPE | A Z は左の列に出て、T は右の列に残る | AC04 (4)、§4.1 R5 |
| 08:00 の 2 | P4-EEW-D-FINAL-VICTIM | A 最終報を早く受けたカードを外す | AC05 (1)、§4.2 の段 2 |

## §2 場面（設定した地域は栃木県南部。時刻は日本時間）

| 番号 | 場面 | 画面と音 |
|---|---|---|
| S1 | 09:10:00 通常の EEW X の第 1 報（栃木県南部 4）が右の列の 1 段目に札 A で出る。09:10:20 第 3 報。09:11:00 X の取消（VXSE43） | 09:11:00 に A は同じ段で札「取消」のカードに替わり、予測震度・区域の一覧・栃木県南部の震度を消し、震源・第 3 報の発表時刻・取消の電文の字・取消の時刻を残す。詳細（ref）にも予測を出さない。地図の X の塗りは 09:11:00 に消える。取消の音は今のとおり。09:21:00 にカードが消え、消えたカードの一覧の理由は cancelled |
| S2 | S1 の 09:11:30 に X の第 4 報（取消より新しい Control/DateTime） | A は同じ段・同じ札のまま第 4 報のカードに戻る。予測は第 4 報の物だけで、第 3 報の予測を引き継がない（07:06 の問い 1 の A） |
| S3 | S1 の 09:11:10 に、同じ VXSE43 の取消がもう 1 本届く。発表時刻が 09:11:10 に改まっている（判断カード 07:06 の :83〜:87 の場面） | 09:11:10 にもう一度取消の音が鳴る（07:06 の問い 2 の A、今の `eew.ts` の通知の規則のまま）。カードの 10 分は 2 本目の時刻から数え直し、09:21:10 に消える（カード :87 のリーベの読み）。「元の報の発表時刻」は 1 本目の取消の current から写した第 3 報の時刻のまま |
| S3b | X が 09:10:05 に予報（VXSE45）の第 1 報も受けていた。09:11:00 VXSE43 の取消、09:11:05 VXSE45 の取消 | VXSE43 の取消で鳴り、カードが取消に替わる。VXSE45 の取消は、今の規則（`eew.ts`:617 の eligibleNotice）では 43→45 の順なら鳴り、45→43 の順なら 2 本目の VXSE43 は鳴らない。この食い違いは変えない（P4-EEW-D-CROSS-FAMILY-SOUND の起草案 A） |
| S4 | 09:12:00 通常の EEW Y の最終報（栃木県南部 3） | 札は「最終」になり、Y の塗りは残る（07:06 の問い 3 の A）。09:14:00 に消える（理由 ended）。09:13:00 に Y と同じ運用区分・EventID の震度速報（VXSE51）が来たら、09:13:00 にカードと塗りが消える |
| S4b | 報の時刻 09:00:00 の最終報を、時計を確かめた手元の時計の 09:03:00 に受ける | 受理と通知は今のとおり。2 分の期限（09:02:00）は受けた時に過ぎているので、最終報のカードは出さない（P4-EEW-D-LATE-FINAL の起草案 A） |
| S5 | 09:12:30 に Z と同じ EventID の震度速報（VXSE51）、09:12:40 に Z の第 1 報、09:13:10 に Z の最終報 | 09:12:40 にカードを出して鳴らす（07:06 の問い 4 の A）。09:13:10 の最終報の時点でカードと塗りが消える。最終報のカードは出ない。09:13:20 に VXSE51 の取消が来ても、最終報のカードは戻らない（P4-EEW-D-UQ-CLOSED-LATCH）。開いている震度分布は消さない（07:06 の問い 5 の A、地図の側は発注 2 と C0） |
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
| 最終報（NextAdvisory） | 最終報の中身で terminal true、cancel null | base＋120,000。受けた時に過ぎていれば current を作らない（S4b） | 前→新（after は消えない） | 今のとおり（終端の採用） |
| 取消、その subject の current がある | 取り消した subject の前の current から作る: terminal true、source は取消の報、cancel は {元の報の発表時刻の字, 取消の電文の字}。prediction は maximum の from・to が missing・areaCoverage none・areas 空、reportAreas 空、maxLgInt・magnitude・depthRaw・coordinateRaw・place は null、detectOnly false、retainedPrediction null。eventId・warningClass・hypocenterName・isAssumedHypocenter は前のまま。元の報の発表時刻は、前の current が生きている報ならその source の時刻、前の current が取消の current（同じ family の 2 本目の取消）ならその cancel の欄から写す。source を取消の報にするのは、corpus の照合（`oracle.test.ts` の revisionOf と :149）が current の source を版と取消の印として読むため | 取消の base＋600,000 | 前→新 | 今のとおり |
| 取消、current が無い（再起動・失効の後、まだ受けていない） | 作らない | null | 出さない | 今のとおり |
| 終端の current の後の続報（取消でも最終報でもない報） | 終端の current は「前の生きている current」に数えない（retainedPrediction・predictionChanged・同じ中身の比べ・transition は current が無いときと同じ） | base＋600,000 | 終端→新 | 今のとおり（activated） |
| 終端の current の後の最終報・取消 | 上の最終報・取消の行（最終報の後の新しい版の最終報は、その報から 2 分） | 上の行 | 終端→新 | 今のとおり |
| 期限（終端の current） | 消す | — | 理由は取消なら cancelled、最終報なら ended | 足さない（今の取消・最終報の受理の時と同じ数） |
| 期限（生きている current） | 消す | — | 理由 expired（今のとおり） | 今のとおり |

view の current・activeCount・subjects には終端の current を入れない（旧の画面 chrome-eew と要約の件数を今のまま保つ。P4-EEW-D-TERMINAL-CURRENT）。同じ理由で、`view-projector.ts` の eewTally は終端の current の差分で byte を 0 にする（:186 の終端の判定を :185 の byte の加算より前へ置く 2 行の入れ替え。行の数を変えない。P4-EEW-D-TALLY）。今は終端の判定の前に current と subjects の byte を足す（:181〜:186）。今の current は `eew.ts`:465 で常に terminal false なので :186 の分岐は通らず、入れ替えは今の動きを変えない。本契約で終端の current ができると、入れ替えないままでは view から外した終端の current の byte が予算に残り、最初の射影で view の実測と食い違う（`view-projector.ts`:649）。eewTally が表示差分のどの値を受けるか（:792 の呼び出しの先）は開いていない。

## §4 カードの段と 7 件目

### §4.1 段（wire の各カードの slot ＝ {列, 列の中の段}）

| 番号 | 決まり | 出どころ |
|---|---|---|
| R1 | 新しいカードは、右の列が 3 枚未満なら右の列の一番下の空いた段、右の列が 3 枚なら左の列の一番下の空いた段に出る | spec:196（DS-LAYOUT-06）、spec:890（DS-LAYOUT-28 の「次の新しい地震は、右の列の空いた段に出る」） |
| R2 | カードが消えたら、同じ列の下のカードが上へ詰める。列を移らない | spec:199（DS-LAYOUT-09）、spec:890 |
| R3 | 右の列の取消でないカードが 0 枚になったら、左の列の取消でないカードを出た順のまま右の列へ移す。右の列に取消のカードが残るときは、取消のカードを上に出た順で（運用区分によらず）、移したカードをその下に置き、合わせて 3 枚を越えるなら移さない。左の列の取消のカードは左の列に残る | 作者 06:32 の字は「右の列が空になったときだけ左の列のカードを右へ移す形としてください。」（判断カード 07:06 の :253、spec:196 の「右の列のカードが 0 枚」）。取消のカードを除いて 0 枚と読むことと、取消のカードとの並びは統合担当の読み（2026-12-06 18:49 の問い 1・2 の案、§0、Q-EEW-LATER-RULINGS） |
| R4 | 1 件・2 件・3 件以上の形は、出ているカード（取消・最終報のカードを含む）の数で決める | spec:195（DS-LAYOUT-05）、2026-12-06 16:01 の問い 1 の案ア（統合担当の読み、§0、Q-EEW-LATER-RULINGS） |
| R5 | 取消でない通常のカードが右の列に入るとき（R1 の新しいカード、R3 で移したカード、待ちから出たカード、7 件目）は、右の列の取消でない訓練・試験のカードの前に入る。訓練・試験のカードは右の列の中で下がる。取消のカードは R3 のとおり上に残り、R5 で動かさない。右の列が 3 枚なら新しい通常のカードは左の列へ出て、右の列の訓練・試験のカードは右に残る。左の列の並びは変えない。札の字は出た順のまま | 作者の裁定 07:06 の問い 7 の B と 08:00 の問い 1 の A。7 件目で問い 6 の B（一番下の空いた段）と食い違うときは R5 を先に当てる（P4-EEW-D-R5-FIRST の起草案 A） |
| R6 | 札の字は今の `nextLetter`（出た順・空いたら次の字・F の次は空いている一番前・0 枚で A） | spec:198・:200・:201 |

wire の slot は段の番号だけを持つ。画素の位置（2 件の形の段、取消のカードの高さ、移した後の間）は発注 1b で、D12（図の問い）が 1b の位置を決める。
S0 の `eewSlots(count)` は件数から矩形を返す形で、列ごとの空きを表せない。slot を読むのは 1b（統合担当の決め P4-EEW-D-SLOT-FIELD）。

### §4.2 7 件目（6 枚が出ているときに新しい EventID が届いた）

順に当て、最初に当たった所で決まる（段 0 は 07:06 の問い 8 の C、段 1・段 2 の順は spec:197、段 2 の読みは 08:00 の問い 2 の A、段 4 は spec:892。段の並びは統合担当の起草案 P4-EEW-D-SEVENTH-ORDER）。

| 段 | 条件 | 動き |
|---|---|---|
| 0 | 7 件目が訓練・試験 | 何も外さず待ち（07:06 の問い 8 の C）。合成に入らない |
| 1 | 7 件目が通常で、取消のカードがある | いちばん早く取消になったカードを外す（判断カード 07:06 の :199 のリーベの決め）。R2 で詰め、7 件目は R1（外した列の一番下の空いた段。R5 を先に当てる）に出る（07:06 の問い 6 の B） |
| 2 | 7 件目が通常で、最終報のカードがある | 最終報を早く受けたカードを外す（08:00 の問い 2 の A）。以下同じ |
| 3 | 7 件目が通常で、取消でない訓練・試験のカードがある | 出た順のいちばん古い訓練・試験のカードを外す。外した訓練・試験の報は戻さない（今の `display-wire.ts`:249 のまま） |
| 4 | 7 件目が通常で警報（設定した地域の分は P4-EEW-D-AREA-HALF） | 「警報でなく、設定した地域の行も無い」通常のカードのうちいちばん古いものを外して待ちに回し、7 件目を入れる。当たるカードが無ければ待つ |
| 5 | ほか（通常の予報） | 待ち。合成には区域ごとの最大としてだけ入る（計画:122 の F1） |

- 同じ時刻の取消・最終報が 2 枚以上なら、wire がその取消・最終報の差分を受けた順で先の方を外す（統合担当の起草案 P4-EEW-D-SEVENTH-ORDER）。
- 待っている通常の報が続報で警報に変わったら、その時に段 4 を当てる（spec:892）。
- 段が空いたら、待ちから 1 件ずつ出す。順は、通常を訓練・試験より先（判断カード 07:06 の :312 のリーベの決め）、通常の中は警報を先、同じなら届いた順（作者 2026-12-06 12:44 の問い 4、spec:892。設定した地域の分は P4-EEW-D-AREA-HALF で偽）、訓練・試験の中は届いた順。段 4 で外した報の「届いた順」は、その EventID を初めて受けた順（P4-EEW-D-WAIT-ORDER）。出る段は R1（R5 を先に当てる）。
- 件数の箱の数（`omitted`）は今の式（EventID の数 − カードの数）のまま。取消・最終報のカードはカードに数える。訓練・試験を数えるかは D5 の後半（P4-EEW-D-TRAINING-COUNT）で図で確かめる。

### §4.3 取消のカードの勝ち方と U-Q との突き合わせ（純粋な判定）

- EventID のカードの報は、その EventID の subject のうち、wire が最後に取消の差分を受けた後に受けた取消でない報があればその報（新しい方の報時刻、同じなら VXSE43。今の cardEntry）、無ければ取消の current（P4-EEW-D-CARD-WINNER）。取消の後に受けた報が無い subject（取消の前の報のままの別の family）は、カードの報にも合成にも使わない（07:06 の問い 1 の A の「取り消された予測は引き継がない」）。
- 取消のカードの form は、その EventID のカードが初めて取消になった時の形で決め、取消でない報でカードが戻るか、カードが消えるまで変えない。
- 最終報のカードは、同じ運用区分・同じ EventID の U-Q の地震の記録に VXSE51・VXSE52・VXSE53 の source があれば出さない。最終報を受けた時に既にあれば最終報の時点で、2 分の間に届けばその時点で、カード・待ち・合成・件数から外す（spec:206・:207、統合担当の決め P4-EEW-D-UQ-CLOSE）。VXSE61 は数えない。U-E の差分が空で U-Q の差分だけの公開でも、その EventID を引き直す（今の `display-wire.ts`:219 の早期の return を越える）。
- U-Q で閉じた EventID は、その後に U-Q の source が無くなっても（取消）、U-E の取消の current ができても、カードに戻さない。戻すのは取消でも最終報でもない報を受けた時だけ（P4-EEW-D-UQ-CLOSED-LATCH）。
- 最終報の前のカードは U-Q の記録で外さない（07:06 の問い 4 の A、P0 の H20 spec:3047）。
- 判定は受けた差分の EventID ごとに引く（全件×全件の走査をしない）。

## §5 期待を変える既存の試験（変える前に理由を成果物に書く）

| 試験の行 | 今の期待 | 変わる理由 |
|---|---|---|
| `test/display-wire/display-wire.test.ts`:147〜:162 | 取消でカードが消え、札が B〜F・A と回る | 取消のカードが 10 分残る（spec:205）。A の取消のカードが出たまま |
| `test/display-wire/display-wire.test.ts`:184〜:188 | 7 件目の訓練は件数だけ（仮の規則） | 07:06 の問い 8 の C で待ちに入る（件数の数は同じでありうる。コメントを改める） |
| `test/display-wire/display-wire.test.ts`:233〜:247 | 取消で空いた段に待ちの 7 が入る | 取消のカードが段を埋めたまま。7 は 10 分後か 7 件目の段 1 で入る |
| `test/eew-unit/eew-unit.test.ts`:397・:413・:610・:616・:1282 | 最終報・取消の直後に `state.current` が空（:616 は VXSE45 の current が無い） | 終端の current は残り、view からは外れる。行の中で「終端でない current が無い」の期待へ改める（行を足さない） |
| `test/eew-unit/eew-unit.test.ts`:1914〜:1921 | 受理の時点の消える理由が cancelled・ended | 受理の時点では消えず、終端の current の期限で cancelled・ended |
| `test/final-gate/oracle.test.ts`:149 | U-E の gate（retainUntil を持つ記録）だけを inactive と読む | 終端の current（terminal true）も同じ式（source の InfoType が取消なら cancelled、ほかは released）で読む。取消の current の source は取消の報なので、O01:5〜:7 の期待 inactive・cancelled と revision は変えない |
| `test/display-wire/removal-loss.test.ts`:126〜:128 | 取消の時点の差分が expired・cancelled | 取消の時点は expired・shown。cancelled は 10 分後 |

確かめていない: `test/eew-unit/eew-unit.test.ts`:1798 の transition（通知の transition なので変わらない見込み）、`test/disaster/`・`test/chrome-eew/`・`test/final-gate/` のほかの U-E の読み。view から終端の current を外し、eewTally も終端を数えないので、旧の画面と要約の試験は変わらない見込み。実装担当は全試験を回し、表に無い期待の変更が要れば変える前に止めて報告する。

## §6 他の契約が «» で引く行（変える file の、最初に変える行より後、7ab3a007）

`check-contract.mjs` は行の番号と字の両方を照らす。行を足すと後ろの全部の «» がずれ、字を変えた行の «» は外れる。

| file | 最初に変える行より後で引かれる行（本契約を除く） | 引く契約 |
|---|---|---|
| `src/domains/eew/eew.ts`（:360〜） | 68 か所: :361・:362・:375・:390・:405・:420・:428・:429・:431・:434・:437・:446・:448・:452・:460・:461・:462・:472・:473・:475・:478・:484・:489・:495・:502・:504・:518・:535・:539・:540・:541・:545・:552・:553・:556・:583・:585・:590・:597・:599・:602・:607・:611・:612・:613・:614・:616・:617・:620・:623・:630・:671・:676・:677・:686・:687・:708・:714・:726・:728・:743・:745・:783・:809・:811・:822・:824・:836 | p3-clock-check・p3-currency-coverage・p3-disaster-capacity・p3-eew-drop43・p3-eew-facts・p3-eew-gate-evict・p3-eew-restart-correction・p3-eew-same-correction・p3-lifetime-and-eew-gate・p3-measure-harness・p3-notice-ledger・p3-recovery・p3-replay-watch-002・p3-terminal-layout9・p3-terminal-regex-linear・p3-unreadable-mark・p3-version-material・p3-view-alert-text・p4-eew-no-intensity・p4-notice-text-sound |
| `src/units/eew/eew-unit.ts`（:226〜） | 16 か所: :233・:238・:265・:266・:273・:281・:285・:292・:296・:297・:301・:320・:338・:349・:351・:352 | p3-currency-coverage・p3-disaster-capacity・p3-eew-facts・p3-eew-gate-evict・p3-eew-restart-correction・p3-expiry-form・p3-final-review-fix・p3-lifetime-and-eew-gate・p3-notice-ledger・p3-notify-fail-recover・p3-replay-watch-002・p3-view-alert-text・p4-notice-text-sound |
| `contracts/p2-eew-unit.types.ts`（:47〜） | 4 か所: :59・:69・:105・:126 | p3-lifetime-and-eew-gate・p3-notice-ledger・p4-persona-walk-tools |
| `src/view-projector/display-wire.ts`（:155〜） | 23 か所: :227・:244・:300・:471・:483・:490・:491・:501・:505・:541・:544・:567・:599・:692・:697・:703・:830・:866・:871・:875・:899・:934・:997 | p4-display-capacity・p4-display-vocab・p4-removal-loss・p4-ub-snow-branch-002・p4-uq-quake-rows・p4-uq-quake-rows-002・p4-uw-area-kind |
| `contracts/p4-display-wire.types.ts`（:39〜） | 10 か所: :53・:77・:78・:81・:99・:100・:101・:145・:193・:248 | p4-display-capacity・p4-display-shell・p4-display-vocab・p4-uq-quake-rows・p4-uq-quake-rows-002・p4-uw-area-kind |
| `contracts/p4-display-wire-max.mjs`（:38〜） | 6 か所: :86・:94・:112・:152・:160・:163 | p4-display-vocab・p4-display-wire・p4-uq-quake-rows・p4-uq-quake-rows-002 |
| `src/view-projector/view-projector.ts`（:185〜:186 の 2 行の入れ替えだけ） | 行を足さないのでずれない。:185・:186 を引く他の契約は無い | — |
| `src/view-projector/display-vocab.ts`（:24 の行の末尾に `cancelText: 192,` を足すだけ） | 行を足さないのでずれない。:24 を引く契約は無い（:22 は p4-tsunami-multi-event が引く。:22 の字は変えない） | — |
| `contracts/p4-display-wire-max.mjs`（:17 の行の末尾に `cancelText: 192,` を足す） | :17 を引く契約は無い | — |
| `test/eew-unit/eew-unit.test.ts`（:397 ほかの行の中と末尾） | 行の中の書き換えと末尾の追加だけなのでずれない（:1488 までの 14 か所） | p3-eew-facts ほか 6 契約 |
| `test/display-wire/display-wire.test.ts`（:139〜） | 2 か所: :502・:506（:139〜:248 の行の数が変わるとずれる） | p4-uq-quake-rows・p4-uq-quake-rows-002 |
| `test/final-gate/oracle.test.ts`（:149 の行の中だけ） | 行を足さない。:149 は p3-weather-other-office が引くので «» が外れる | p3-weather-other-office |
| 本契約 `p4-eew-display.json` | `eew.ts`:380・:462・:539・:540・:596・:602、`eew-unit.ts`:273、`display-wire.ts`:195・:221・:227・:244・:251・:252・:283・:458・:544、`p4-display-wire-max.mjs`:38、`view-projector.ts`:186（入れ替えで :185 へ）、`oracle.test.ts`:149 | 実装で字の変わる行・動く行を引く。配送で本契約の «» も付け直す |

`seismic-unit.ts` は変える見込みが無い（P4-EEW-D-SEISMIC-PATH）。変えるなら :244 より後の 123 か所がずれる。
統合担当は配送の commit で、字の変わらない行の «» を `reanchor-target.py` で中身から付け直し、字の変わった行は引いている条文が今も成り立つかを 1 行ずつ見て付け直し、各契約の meta.sha256 を取り直す。数は配送の前に `check-contract.mjs` の FAIL の一覧で数え直す。

## §7 配送で改める原文（spec r9 にまとめる）

| 番号 | 原文 | 今の字 | 改める形 |
|---|---|---|---|
| 1 | spec:892（DS-LAYOUT-30）と DS 版 51 README:286・`pages/e0seven-1206/index.html`:34 | 「7 件目は外したカードのあった段に出る（リーベ）」 | 外した段の下を同じ列で詰め、その列の一番下の空いた段に出す（07:06 の問い 6 の B。通常の 7 件目も同じ。訓練・試験のカードがあれば R5 を先に当てる） |
| 2 | spec:937（DS-OPEN-79）と DS 版 51 RULINGS:641 | 「取消のカードを残している間にもう一度は鳴らさない」（統合担当の決め） | 消す。同じ family の発表時刻を改めた取消でも鳴る（07:06 の問い 2 の A）。別の family の取消は今の規則のまま（S3b）。DS-OPEN-79 を閉じる |
| 3 | spec:196（DS-LAYOUT-06）・spec:353（DS-EEWS-04）と DS 版 51 README:100・:271 | 「小さいカードは出た順で固定」 | 例外を足す: 訓練・試験のカードは右の列の中だけで通常のカードの後ろへ回る（07:06 の問い 7 の B、08:00 の問い 1 の A。札の字は出た順） |
| 4 | spec:196（DS-LAYOUT-06）・spec:890（DS-LAYOUT-28） | 「列を移るのは右の列のカードが 0 枚になったときだけ」 | R3 の形（取消のカードを除いて 0 枚、取消のカードと合わせて 3 枚まで）を、Q-EEW-LATER-RULINGS の照合で 18:49 の答えの字と照らしてから書く |
| 5 | spec:948（DS-OPEN-90） | 訓練の報のカードの段と 6 枚に数えること | 段は 07:06 の問い 7 の B と 08:00 の問い 1 の A で閉じる。6 枚に数えるかは D5 の後半（図で確かめる） |
| 6 | spec:938（DS-OPEN-80） | 左の列の取消のカード・取消の後の報・塗り | 取消の後の報は 07:06 の問い 1 の A、塗りは取消で消す（S1）で閉じる。左の列の取消のカードは R3（18:49 の読み）と 1b |
| 7 | spec:892（DS-LAYOUT-30） | 「訓練・試験の報のカードを先に外す今の仮の動き」 | §4.2 の段 0〜5 と待ちの順を書く（08:00 の問い 2 の A を含む） |
| 8 | 計画:122 の F2a | 「訓練・試験の 7 件目は合成にも入らず件数だけ」 | 合成に入らず、段が空いたら出る（07:06 の問い 8 の C） |
| 9 | 計画:122・:942 | 1a は DS-OPEN-31 の作者の裁定の後 | 裁定済み（2026-12-06 06:29、spec:442・:892）と書く |
| 10 | 計画:122 | H33・Serial の欠けた EEW の受理・P3-LIFE-D-SKEW・「10 分に 512 EventID」を E0 に置く | P4-EEW-D-SCOPE-1C の答えで、発注 1c に置くか 1a に戻す |
| 11 | 計画:122・:259 | 7 件目の選び方の「設定した地域に予測がある報」、「設定した地域の予測は描画の側で引く」 | P4-EEW-D-AREA-HALF の答えで、R0 が wire に地域を渡す形か、7 件目の選び方の一部を描画の側に置く形を書く |
| 12 | P0 spec（docs/specs/reconstruction-p0-contracts.md）:3047（H20）、計画:393 | 最終報の後の閉じ方 | 同じ運用区分・同じ EventID の震度速報か地震情報で閉じ、来なければ最終報から 2 分（計画:393 の「E0 の凍結時」） |
| 13 | P0 spec:1582（§8.7.1）、計画:392 | 揺れの到達時間をカードに載せない | 計画:392 の形（E0 の凍結時）。本契約は字を変えない、統合担当が配送で当てる |
| 14 | `p4-display-wire.json` の P4-DW-D-SEVENTH-OPERATION・FREED-SLOT・NO-RETURN（仮） | 仮の規則 | 本契約の §4.2 で決めたと書く |
| 15 | `p4-display-wire-tables.md` §1.2（カードの見出しの欄の一覧）・§1.3（文字列の上限） | 見出しの欄の一覧と字の上限 | cancel と slot の欄、取消のカードで空・null にする欄（§3）、字の上限（cancelText 192 byte）を足す |
| 16 | `p3-lifetime-and-eew-gate.json` の P3-LIFE-SEM-01・P3-LIFE-RET-01（base＝min の式、P3-LIFE-D-SKEW=A） | base＝min(検証済み ReportDateTime, 採用時の clock.wallTimeMs) | 例外を足す: 受けた時の basis が verified でない receive の base は受けた時刻（P4-EEW-D-UNVERIFIED-LIFE）。最終報 2 分・取消 10 分も同じ base |
| 17 | spec r9 の新しい行 | 2026-12-06 16:01（問い 1 案ア・問い 2 案イ）・18:29（ページ L の問い 1〜3）・18:49（問い 1〜3）の答え | spec r8 §0 が書いていない答えを、照合の子が原文と照らしてから書く（Q-EEW-LATER-RULINGS。本契約は R3・R4 だけ統合担当の読みとして使う） |
| 18 | 図 `pages/kunren-1206/` | 訓練のカードを届いた順で描いた図 | 07:06 の問い 7 の B の形で描き直す（Fable の親、判断カード 07:06 の :32） |

## §8 確かめていないこと

- 2 本の取消が分かれて届く場面（VXSE43 と VXSE45）と、同じ family の発表時刻を改めた取消の実例は corpus に 0 本（O01 は 43 と 45 の取消の間に再起動がある、ヘルツの読み）。7 件が同時の電文の並び、訓練・試験の EEW の電文も 0 本。試験は今の書き方（`eewXml` の EventID・運用区分・InfoType・時刻の差し替え）で作る。
- 取消の電文の字: ヘルツの読みでは `eew.ts`:809・:828 の `eewReportFacts` が Headline/Text と Body/Text の両方を読み、45 の取消 fixture は Headline が空で Body がある。ぼくはその行を開いていない。
- `display-wire.ts`:936〜:942（消えたカードの一覧を作る所）・:960〜:977（欠けの集計）・:985〜:989（最後の EventID が消えた時の通知の非表示）の役割はヘルツの読みで、ぼくは開いていない。`owner-runtime.ts`:1023 が詳細の区域を `state.current` の `prediction.areas` から返すこともヘルツの読み（取消の current の prediction を空にする理由）。
- `seismic-unit.ts` を変える必要: wire の U-Q の記録（`display-wire.ts`:458 の `record.sources`）で足りる見込み。ヘルツの読みでは :458 は sources の有無だけを見て family を読んでいないので、family を読む所は wire に足す。allowedPaths の :240〜:260 の中身は開いていない。
- `test/eew-unit/eew-unit.test.ts`:1012 の effective の読みは O07:16（通常の報、active）だけに当たるので変わらない見込み。
