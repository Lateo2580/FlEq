# P4-UQ-QUAKE-ROWS-002 の設計の表 r1（遠地の印・件数の数え方と日・長周期の階級）

- 起草: 2026-11-29 16:19（date の値。起草の子 r0）。基点 34584be21481cc475a1cc7bc111d406b382b5c7c（branch draft/p4-uq-002）。行番号と anchor はこの HEAD の値（r0 の commit c65621ad は契約の 2 file だけなので、src と試験の行は同じ）。baseOid は割り当てていない。
- r1: r0 へのレビュー 2 本（契約適合 条件付き GO、ヘルツ Astra high thread 01a2263a NO-GO）の指摘と、統合担当の決め 2 件（D-DAY-READ を B に、counted の O(n) を許す）を当てた（対応は §12）。
- 入力: 下調べ `2026-11-29-UQ-改訂の下調べ.md`（repo 外、節 a〜e と b2）、判断カード `2026-11-27-P4-C0-今日の地震の行の字.md`（repo 外）の 2 巡目（問い H）・5 巡目（問い R・S・T）・10 巡目（日の基準）、台帳 `2026-11-29-C0-裁定の写しの台帳.md`（repo 外）の L-113〜L-115、表示設計 spec r5 の DS-QROW-26・27・35・37・38。
- 作者の裁定は 4 つ（§2.1〜§2.4）。ほかの決めは decisionBranches の統合担当の案で、status は「起草案」（発注前の点検で確定する）。
- 範囲外: 札の字と形（「遠地」の札の形、「長周期 階級N」の札、階級 0・over・不明の札）。どれも C0 の領分で、§7 に書く。

## 0. 結論

- 遠地の印: unit の当日の行に `overseas`（boolean）を足す。行を作る報の時点で、active な VXSE53 の寄与のうち最も新しいものの題（Head/Title）が「遠地地震に関する情報」なら true。wire の行にそのまま写す。
- 件数: reconstruction/src/units/seismic/seismic-unit.ts:456 «913b9a057bae3d9c» の段階の門を外し、震度の分からない地震（遠地・VXSE52 だけ・VXSE61 だけ・震度が range や不明の報）も 1 件と数える。counted の組は段階 −1 で持つ。最大震度は今どおり既知の段階だけから作る。
- 日の基準: 件数・最大震度・counted の足す側と引上げを、発生日の判定が今日のときだけにする。live は行と同じ判定（reconstruction/src/units/seismic/seismic-unit.ts:470 «7e268fabb9c7fef6»）、recovery は発生時刻だけ（ReportDateTime へ代えない、P3-REC-AC12）。23:58 に起きて 00:01 に着いた地震は、今日の件数にも最大震度にも入らない。全取消は日の判定によらず引き、行に取消の印を付ける。確かめた時計の日の切替えでは、時計が verified でない間に受けた今日の地震の行と組を新しい日へ移す。
- 長周期: wire の行の組み立て（reconstruction/src/view-projector/display-wire.ts:483 «5d5ac8358c099cf4»）で、同じ区分・同じ EventID の VXSE62 の記録の `maxLg` を行に写す。unit の保存と VXSE62 の採用は変えない。wire の長周期の見出し（2 件）は残す。
- 保存: 行の欄と counted の組の形が変わるので、保存の版を v10 から v11 に上げる（v10 は読まない）。
- 容量（起草の計算）: U-Q の型の最大 78,089 byte、保護 3 分野（組 A短）203,479 byte で 262,144 に余り 58,665、新しい経路の上界 400,087。M5 の 1 MiB を越える公開の数は配送の前に量り直す（§5）。

## 1. 今の材料と、どこが変わるか

| 読む所 | file:行 | 今の振る舞い | 本契約で変わるか |
|---|---|---|---|
| 寄与の題 | reconstruction/src/domains/seismic/seismic.ts:243 «96dbfc7905384708»・reconstruction/src/domains/seismic/seismic.ts:288 «b9130dea2863b296» | active の寄与は Head/Title（無ければ Control/Title、無ければ family）を持つ。字は両端を trim した値（reconstruction/src/decode-material/xml-read.ts:17 «8f9c19620dcf6dce»） | 変えない。行の印はこの字から作る |
| 取消の寄与の題 | reconstruction/src/domains/seismic/seismic.ts:261 «ba3e9170bc90d855» | 取消の寄与の題は `""` | 変えない。取消では印を作らず前の行の値を保つ |
| 最も新しい寄与 | reconstruction/src/units/seismic/seismic-unit.ts:223 «5e9d500857712327» | `newest(event, order, has)` は active で ReportDateTime が最も新しい寄与（同時刻は order の先） | 変えない。印は `newest(after, ["VXSE53"], () => true)` の題で決める（§2.6） |
| 引く側 | reconstruction/src/units/seismic/seismic-unit.ts:441 «35436d8036d3fedb»・reconstruction/src/units/seismic/seismic-unit.ts:451 «700aafad63127529» | 採用の後の寄与が全部取消で、counted にある地震なら件数 −1、最大震度を数え直す | 変えない（日を見ない）。−1 の組は最大震度の数え直しに効かない |
| 段階の門 | reconstruction/src/units/seismic/seismic-unit.ts:453 «bff83e12b1de22ae»・reconstruction/src/units/seismic/seismic-unit.ts:456 «913b9a057bae3d9c» | 報の全体 MaxInt が既知の段階のときだけ、受信日に数える | 門を外す（§2.2・§2.7・§2.8）。:453 のコメントを改める |
| recovery の門 | reconstruction/src/units/seismic/seismic-unit.ts:460 «b5eb2510fce4e2a6» | counted に無い地震は、live なら数え、recovery なら生の発生時刻が今日のときだけ数える | 外して、live は :470 の判定、recovery は発生時刻だけの判定にする（§2.3・§2.9） |
| 足す | reconstruction/src/units/seismic/seismic-unit.ts:464 «bfc8ca42cf4483d1» | 件数 +1、最大震度は既知の段階の高い方。段階は候補の報の MaxInt | 段階 −1 の組を足せる形にし、段階は採用の後の facts の intensity（reconstruction/src/units/seismic/seismic-unit.ts:244 «5f6ab7ab0f7f962b»）から取る（§2.7） |
| counted の byte の和 | reconstruction/src/units/seismic/seismic-unit.ts:426 «8342ff3832dfddf1» | 足す・外すの各々で前の配列の長さから区切りを数える。書き換え（:463）は和をそのまま使う | 区切りの差を新旧の配列の長さから求め、書き換えでも外す組と足す組を渡す（§2.8） |
| 今日の判定 | reconstruction/src/units/seismic/seismic-unit.ts:470 «7e268fabb9c7fef6»・reconstruction/src/units/seismic/seismic-unit.ts:471 «bd30394a2ae65b0a» | 発生時刻（無ければ報の時刻）。40 字を超えるか時差を明示した ISO の形でなければ通さない。行だけが使う | 件数・最大震度・counted も同じ判定を使う。式は 1 か所に書く |
| 行を作る所 | reconstruction/src/units/seismic/seismic-unit.ts:479 «e077e294e50e3991»・reconstruction/src/units/seismic/seismic-unit.ts:480 «df648bb04657372d» | active なら採用の後の facts から作り直す。全取消は前の行に cancelled: true | 作り直す側で `overseas` を作る。全取消の側は前の行の値を保つ（:480 の行の中を変えない）。全取消の印は日の判定の外で付ける（:471〜:474 の行の中、§3 の 19） |
| 行と組の復元 | reconstruction/src/units/seismic/seismic-unit.ts:1599 «77eaff8782af9472»・reconstruction/src/units/seismic/seismic-unit.ts:1608 «a86242926336a2a0» | 行の欄ごとの確かめ。組の段階は 0 以上 10 未満の整数 | `overseas` が boolean か、段階が −1 以上 10 未満の整数か、件数が組の数以上かを確かめる（履歴の確かめは :1616・:1618〜:1619 の行の中） |
| 保存の版と予算 | reconstruction/src/units/seismic/seismic-unit.ts:36 «51ecd1c5f96ca6f0»・reconstruction/src/units/seismic/seismic-unit.ts:59 «a8e95aa09933eaa4» | p3-seismic-unit-v10。RECENT_GROWTH 88,992、MEMORY_GROWTH の組の項は `["",9]` | v11。:59 の行の中で RECENT_GROWTH に `overseas` を、組の項を `["",-1]` に（§4） |
| 長周期の採用 | reconstruction/src/units/seismic/seismic-unit.ts:969 «5d5ed2c6407483a9» | VXSE62 の採用は当日履歴を変えない | 変えない |
| 長周期の投影 | reconstruction/src/view-projector/display-wire.ts:471 «1b64fd1fbf79f9a1»・reconstruction/src/view-projector/display-wire.ts:82 «b3151170bf08ab16» | VXSE62 の記録を `${operation}/VXSE62/${eventId}` の鍵で `projection.longs` に持つ。`wire.maxLg` は 0〜4、over 10、不明 −1、表外 −2、欠けは null | 変えない。行がこの entry を引く |
| wire の行 | reconstruction/src/view-projector/display-wire.ts:483 «5d5ac8358c099cf4»・reconstruction/src/view-projector/display-wire.ts:490 «a785cc27e564faf5»・reconstruction/src/view-projector/display-wire.ts:491 «06bc13e6ab8c1e38»・reconstruction/src/view-projector/display-wire.ts:501 «015b54c047b5fe26» | 行の欄の写しと event の印。長周期は行に無い | `overseas` と `maxLg` を足す。:501 の呼び出しで長周期の entry を渡す |
| wire の長周期の見出し | reconstruction/src/view-projector/display-wire.ts:505 «5cec378faf7c69df» | 通常が先・新しい順に 2 件と、外した件数 | 変えない（§2.12） |
| 新しい経路の上界 | reconstruction/src/view-projector/display-wire.ts:544 «d4fe00fb27a44051» | 399_277 | 400_087（§5） |
| 型 | reconstruction/contracts/p3-seismic-unit.types.ts:158 «07bfe59a02d70b05»・reconstruction/contracts/p4-display-wire.types.ts:78 «50dbf77c099f2393» | SeismicRecentQuake・EarthquakeRowWire | 行の中で欄を足す |

- 0 時の切替え（reconstruction/src/units/seismic/seismic-unit.ts:1231 «6cdd96a1162334fe»、verified の期限だけ）と verified の受信の切替え（reconstruction/src/units/seismic/seismic-unit.ts:436 «e7310a321d102451»）は、件数・最大震度・counted・行を一度に空にする。本契約は、今日に起きた地震の行と組を新しい日へ移す処理を両方に入れる（§2.16）。:436 は reconstruction/contracts/p3-expiry-form.json:514 «5ebb67506205138a»、:1231 は reconstruction/contracts/p3-seismic-reserve-close.json:178 «6688320957ecad56» が引く。
- 時計が verified でない受信（:436）は前の日の履歴を使い続け、判定の today は now の日になる。その間に今日に起きた地震は前の日の履歴に数えられ、行に入る（今もそう）。確かめた時計の切替えで消えないよう §2.16 で移す（§3 の 15・15'）。

## 2. 決めること

### 2.1 遠地の印（D-OVERSEAS、作者の裁定）

判断カード 2 巡目の問い H。案は「まだ」のまま／★札の欄を空ける／「遠地」。案 2・3 は行に「海外の地震の報」の印を足す改訂が要る、とカードに書いて出した。
作者の言葉（2026-11-27 16:11）:「Gは推奨、Hは国内と海外の地震の判別をつけるようにして「遠地」、Iは推奨、Jは推奨でお願いします。」
→ 印を行と wire に持たせる（札「遠地」の字と形は C0）。統合担当の推奨は「札の欄を空ける」だった。

### 2.2 件数の数え方（D-COUNT、作者の裁定）

判断カード 5 巡目の問い R の ★案 3「件数を『取消を除いた今日の地震の数』に改める」。作者の言葉（2026-11-27 17:29）:「問いR,S,Uは推奨でお願いします。」
→ 海外の地震も、震源だけが届いている地震も 1 件。訓練・試験は数えない（問い S の ★案 2 の字「件数に数えない」）。区分ごとの履歴なので、訓練・試験の報は normal の件数に入らない（今の形のまま）。

### 2.3 日の基準（D-DAY、作者の裁定）

判断カード 10 巡目。案は A 残す（件数・最大震度は受信した日）／★B そろえる（件数・最大震度も起きた日）。作者の言葉（2026-11-29 15:50）:「判断事項について、どちらも推奨でお願いします！」（帯の 2 件: daily-basis と ds-v42-publish）
→ B。件数と最大震度も地震が起きた日で数え、P3-C7-DAILY-BASIS=B（2026-10-09）を改める。

字の対応（同じ記号が逆を指すので書いておく）: P3-C7-DAILY-BASIS の A は「件数と recent を同じ日（発生日）」、B は「件数・最大震度は受信日」。判断カード 10 巡目の A は「残す（受信日）」、★B は「そろえる（発生日）」。下調べ b2 の「案 B 残す」は P3 の B と同じ向き。本契約の決めは「そろえる」。

落ちる場面（カードの表の 3 行目）: 23:58 に起きて 00:01 に着いた地震は、今日の件数にも最大震度にも入らず、行にも出ない（前の日の履歴は 0 時に空にしている）。

### 2.4 長周期（D-LONG、作者の裁定）

判断カード 5 巡目の問い T の ★案 1「同じ地震の行に札『長周期 階級N』」。作者の言葉（2026-11-27 17:29）:「問いTの長周期階級については出すようにして、階級別に色を分けるようにしてください。」
→ 行に階級を持たせる。色は DS-QROW-38（作者の裁定 17:43）で C0 が当てる。

### 2.5 見分けに使う欄（D-FAR-FIELD、統合担当の案）

| 案 | 欄 | 国内を遠地にする組 | 遠地を国内にする組 | 今届いているか |
|---|---|---|---|---|
| ★A | 寄与の Head/Title ＝「遠地地震に関する情報」（受理が両端を trim した字の完全一致） | 見つからない（気象庁の定義そのもの） | 見つからない | 寄与まで届く |
| B | 震央地名コード ≥ 930 | 中国東北部・朝鮮半島北部などの深い地震で国内に震度が出て「震源・震度情報」になる報（corpus に実物は無い） | 無い | view まで届く |
| C | 震央地名コード ≥ 900 | 四国沖・日本海北部・千島列島など、国内の震度が出る地震 | 無い | 同上 |
| D | Hypocenter/Source がある | 無い | 気象庁が自分で決めた国外の震源（Source が付かない） | parser が読まない |
| E | 固定付加文 0221〜0230 | 無い | 0215・0203 だけの遠地の報（test/fixtures/32-35_01_03_100514_VXSE53.xml は 0203） | 寄与まで届く |
| F | Intensity が無い | VXSE52 だけ・VXSE61 だけの国内の地震 | 無い | 届く |

- 根拠: 気象庁の解説資料（repo 外、`~/research/fleq-jma-premises/sources/manual/地震火山関連_解説資料.txt:157`〜:158）「震源・震度に関する情報において、近地地震の場合には“震源・震度情報”、遠地地震の場合には“遠地地震に関する情報”と記載する。」
- corpus の遠地の報は 2 本: test/fixtures/32-35_01_03_100514_VXSE53.xml:11 «dbf100d57941cfda»（発表、震央 950、Intensity 無し）と test/fixtures/32-39_05_12_100915_VXSE53.xml（取消、Body は Text だけ）。どちらも Control/Title は「震源・震度に関する情報」（test/fixtures/32-35_01_03_100514_VXSE53.xml:4 «77a3719f38178b04»）で国内の報と同じ。国内の VXSE53 の Head/Title は corpus の 10 本とも「震源・震度情報」。研究用の気象庁サンプル（repo 外）の遠地の発表 10 本も全部「遠地地震に関する情報」。
- 字は完全一致にする（NFKC と中の空白の除去はしない）。受理が両端を trim するので、前後の空白は既に落ちている。
- 作者の札の字「遠地」が、気象庁の Head/Title の字と同じ。

### 2.6 同じ地震に遠地と国内の題が来たとき（D-FAR-MIXED、統合担当の案）

| 案 | 中身 | 起きること |
|---|---|---|
| ★A 行を作り直す報の時点で、active な VXSE53 の寄与のうち最も新しいもの（`newest` の規則）の題で決める | 取消の寄与は題が `""` なので選ばれない。active な VXSE53 が無ければ false | 後の報の題に従う（国内に震度が出て「震源・震度情報」が来たら国内の行になる）。全取消の行は前の値を保つ |
| B 一度 true になったら残す | 前の行が true なら true | 国内の題の報が後に来ても「遠地」のまま |
| C active な VXSE53 のどれかが遠地の題なら true | 寄与を全部見る | 国内の題が最新でも「遠地」のまま |

- 下調べの結果: 同じ EventID に両方の題が来る例は、corpus にもサンプルにも無い（確かめられなかった）。起こるかを気象庁の資料で確かめられていないので、作者には聞かず統合担当が決める（依頼の指示）。
- A は寄与の数（最大 4 family）だけを見る。一部取消で active な VXSE53 が無くなった行は false に戻る。

### 2.7 数える条件（D-COUNT-GATE、統合担当の案）

| 案 | 中身 | 起きること |
|---|---|---|
| ★A 採用の後の event が visible（active な寄与を持つ、reconstruction/src/units/seismic/seismic-unit.ts:91 «a631cd88c9964441»）で、EventID が counted に無ければ 1 件 | 報の family・震度の有無を問わない。行の :473〜:474 と同じ側 | 取消の報だけでは数えない。一部取消で発生日が今日へ動いた地震も行と一緒に数える |
| B 候補の報の寄与が active なら 1 件 | 候補の family で決める | 一部取消で発生日が今日へ動いた地震は行に出て件数に入らない |

- 門を外すと、今は段階の門が止めている取消の報（寄与の intensity が null）が数えられうる。全取消の後は `factsOf(after).originTimeRaw` が null で、:470 の判定は報の時刻で今日と読む。A はここで止める。
- 足す側と引く側は同じ受信で両方は走らない: 引く側は `allCancelled(after)`（reconstruction/src/units/seismic/seismic-unit.ts:101 «c65875e2c4e4f9b9»、寄与が全部 cancelled）、足す側は `visible(after)`（active な寄与が 1 つ以上）で、両方は同時に真にならない。
- 組の段階は、候補の報の MaxInt でなく、採用の後の facts の intensity（`factsOf(after).intensity`、VXSE53・VXSE51 の新しい方、行の maxInt と同じ材料）の全体 MaxInt から取る。理由: 発生日の訂正で今日へ移って初めて数える報が VXSE52（震度を持たない）でも、先に受けた VXSE53 の震度を拾う（§3 の 19、ヘルツ r0 の P2-1）。一部取消で残った VXSE51 の震度も同じ材料から拾う（契約適合 r0 の P3）。facts から取るのは新しく数える所だけで、counted にある地震の引上げは今どおり候補の報の MaxInt で比べる（遅れて着いた古い VXSE51 の高い震度で上がる今の振る舞いを変えない）。

### 2.8 震度の分からない地震の counted の組（D-PAIR、統合担当の案）

| 案 | 組の形 | 動く所 | 1 組の byte の増え |
|---|---|---|---|
| ★A 段階 −1（`[EventID, -1]`） | 型は今の `[eventId: string, stage: number]` のまま | decode（:1608）を −1 以上に。:447 の比べと :448 の数え直しは −1 で何もしない（−1 は既知の段階 0 以上に届かず、数え直しは −1 から始めて 0 未満なら null）。:459 の raised は −1 から既知の段階へ上げる | ＋1（`["",-1]` は `["",9]` より 1 字長い）。3 区分 × 2048 組で ＋6,144 |
| B 段階 null | 型を `number \| null` に | 型・decode・比べの全部に null の枝 | ＋3 |
| C 段階を持たない組（EventID の字だけ）を別の配列に | counted が 2 本 | 索引・byte の数え・decode が 2 本 | 減る |

- 最大震度は今どおり既知の段階だけから作る（−1 は最大震度に効かない）。
- 2048 組を越えた日は組を足さずに件数だけ足す（今どおり）。−1 の組も 1 組と数える。
- byte の数え: `pairBytes`（reconstruction/src/units/seismic/seismic-unit.ts:136 «c5df81a1ddf09161»）は JSON.stringify で数えるので、−1 の組も実の byte になる。ただし段階の書き換え（reconstruction/src/units/seismic/seismic-unit.ts:463 «a30b227e7b7c7ee7»）は `withPairs(…, null, null)` で、組の byte が変わらない前提で前の和を使う。−1 から既知の段階へ上げると組が 1 byte 短くなるので、外す組と足す組を `withPairs` に渡して和（sumCache）を実の byte に合わせる。区切りの数は新旧の配列の長さの差（`commas(next.length) - commas(previous.length)`）で求める。今の式（:426〜:427）は足す・外すの各々で前の長さから区切りを数えるので、長さ 1 の配列で組を書き換えると和が 1 byte 多くなる（ヘルツ r0 の P2-3）。:425〜:427 の行の中で直す。行の byte（`historyBytes`、:140）は行ごとに JSON.stringify で数えるので、`overseas` の分も実の byte になる。

### 2.9 件数の日の判定の字（D-DAY-READ、統合担当の決め 2026-11-29 で B）

| 案 | 中身 | 起きること |
|---|---|---|
| A live も recovery も :470 と同じ式（発生時刻、無ければ報の時刻、40 字を超えるか時差を明示した ISO の形でなければ通さない） | 件数と行が同じ値を読む | 作者の裁定の受入場面 P3-REC-T22 (a) の件数が 0 から 1 に変わる（下の箇条） |
| ★B live は :470 と同じ式、recovery は発生時刻（`factsOf(after).originTimeRaw`）だけで、無ければ数えない | recovery では ReportDateTime へ代えない（P3-REC-AC12 の字） | recovery で受けた発生時刻の無い報だけの地震は、行に出て件数に入らない（行の :470 は報の時刻で代える） |

- r0 は A を推奨し「代えないは統合担当の字」と書いたが、統合担当が 2026-11-29 に B へ改めた。「ReportDateTime へ代えない」は P3-REC-AC12（reconstruction/contracts/p3-recovery.json:1120 «b3e67387a30f5582»）が「作者の裁定 2 件」の (1) に書く字で、判断カード 10 巡目の推奨の理由にも「取り直しの報の数え方（10 月 29 日の裁定「発生時刻が今日のときだけ数える」）とも同じ形になる」と書いて作者に出した。
- P3-REC-T22 (a) は、07:00 に取り直しで TargetDateTime の無い VXSE51（報の時刻 00:00:30）を受け、続けて同じ地震の前日 23:59 発生の VXSE53 を受ける場面で、件数 0 が作者の「数えない」の受入。A では VXSE51 が報の時刻で今日に数えられ、§2.10 の A で件数 1 が残る。B では件数 0 のまま。
- B で残る食い違い（行に出て件数に入らない）は、recovery で受けた発生時刻の無い報だけの地震に限る。corpus の実物（合成でない）にこの形は無い: VXSE51 は 10 本とも TargetDateTime を持ち、取消でない VXSE52・VXSE53・VXSE61 で OriginTime の無いのは合成の synthetic_phase4a_VXSE53_special だけ（起草の子が 2026-11-29 に数えた）。live は :470 と同じ式なので、live では件数と行が食い違わない。
- AC12 の「live は P3-C7-DAILY-BASIS=B の受信日のまま」は、後の裁定（10 巡目の B）で改まる。

### 2.10 数えた後に発生日が前の日へ移った地震（D-MOVED、統合担当の案）

| 案 | 中身 | 起きること |
|---|---|---|
| ★A 件数と counted に残し、その後の報では段階も最大震度も上げない | 判定を通らない報は件数の側も触らない（行と同じ） | 01:00 に数えた地震（震度 3）の発生時刻が 01:10 の訂正で前の日の 23:50 になり、01:20 の訂正で震度 5弱 → 件数は 1 のまま、最大震度は 3 のまま、行も最初の中身のまま（001 の表 §3 の 14） |
| B 件数を引き、最大震度を数え直す | 判定を通らない報で counted にあれば引く | 行は残るのに件数から消える（行は D-KEY=A で触らない） |
| C 件数に残し、段階の引上げは続ける | 引上げだけ日を見ない | 最大震度は 5弱、行は震度 3 のまま（行と件数の中身が食い違う） |

- A は「一度数えたものは引かない」（N1 の (b)）と同じ向きで、件数・最大震度・行が同じ判定で動く。

### 2.11 長周期の階級の経路（D-LONG-PATH、統合担当の案）

| 案 | 中身 | 要る直し | 欠け |
|---|---|---|---|
| ★A wire で引く | `quakeRow` が `projection.longs.get(\`${operation}/VXSE62/${row.eventId}\`)` の `wire.maxLg` を行に写す | `EarthquakeRowWire` に 1 欄、型の最大の script の行、`NEW_PATH_FIXED_BOUND` | VXSE62 の記録が容量で退去されたか、記憶から外れると行から階級が消える（取消・期限切れの記録は intensity が null で null）。今日の行は 24 時間以内なので、保持の 36 時間では消えない |
| B 保存の行に持つ | `SeismicRecentQuake` に階級の欄 | VXSE62 の採用から当日履歴へ書く新しい経路（:969 は今は当日履歴を変えない）、VXSE62 が先に着いた場合の扱い、予算と decode | 経路が 1 本増え、P3 の採用の形に触れる |

- A の値は `LongPeriodWire.maxLg`（reconstruction/contracts/p4-display-wire.types.ts:81 «7a189a5c1e0cc411»）と同じ `DisplayLevel`: 0〜4、over は 10、不明は −1、表外の字は −2、記録が無い・intensity が null なら null。VXSE62 の仕様の値は 0〜4（気象庁の解説資料 :5938、repo 外）で、−1・−2・10 は合成と表外の字から来る。
- 行の作り直し: `projectQuake` は変化のある公開のたびに `state.built = null` にする（reconstruction/src/view-projector/display-wire.ts:480、行の字は `state.built = null;` で file の中に 2 か所あるので «» を付けない）。VXSE62 の採用も U-Q の変化なので、VXSE62 が地震の報より後でも先でも、次の公開の行に階級が出る。
- 鍵: VXSE62 の記録の subject は `${operation}/VXSE62/${eventId}`（decode が確かめる、seismic-unit.ts:1571）で、`projection.longs` は change の subject を鍵に持つ（display-wire.ts:471）。同じ区分の同じ EventID だけを引く。

### 2.12 wire の長周期の見出し（D-LONG-HEADLINE、統合担当の案）

| 案 | 中身 | 起きること |
|---|---|---|
| ★A 残す（変えない） | `longPeriods`（2 件）と `omittedLongPeriods` のまま | 行に出ない長周期（前の日に起きて 36 時間以内の地震、9 行に入らない地震）の材料が残る。直しは無い |
| B 外す | 型・script・試験 4 本・表 p4-display-wire-tables.md:63 を動かす | 前の日の地震の長周期の材料が wire から消える |

- 画面（reconstruction/src/display/screen/）は earthquake の wire をまだ読んでいない。どちらでも画面の直しは無い。見出しを画面でどう使うかは C0 で決める（§7）。

### 2.13 保存の版（D-RESTORE、統合担当の案）

A v11 に上げ、v10 は読まない（一覧に無い版として unknownSchema。新築は P5 の前で、保存の初期化を許す、作者の裁定 2026-10-20。001 の P4-UQR-D-RESTORE=A と同じ）。v11 の decode は `overseas` が boolean であること、組の段階が −1 以上 10 未満の整数であること、件数が組の数以上であること（件数を引くのは組を外すときだけ、移す処理は件数を組の数にする）を確かめ、外れたら invalid。取消でない行が counted に無いことは許す（2,049 件目からの地震と、recovery で受けた発生時刻の無い報だけの地震は組を持たない）。取消の行と組の対応は確かめない: 期限切れと取消の寄与が混ざった event（visible でも allCancelled でもない）への取消では、今の行の作り直し（:474・:480）が行に取消の印を付け、引く側（allCancelled）は組を残すので、unit が作る state にも取消の行と組が並びうる（行の日の内に起きるかは確かめていない）。確かめると、その保存を丸ごと失う。B v10 を読んで `overseas` を false、組をそのままにする移行（v10 の遠地の行を国内と読む）。

### 2.14 保存の予算（D-BUDGET、統合担当の案）

A 283_209 と :63・:69 の字は変えず、:59 の行の中だけを変える（001 の P4-UQR-D-BUDGET=A と同じ形）。RECENT_GROWTH の足した欄の object に `overseas: false` を足し、MEMORY_GROWTH の組の項を `sizeOf('["",-1]') - sizeOf('""')` にする（§4）。B 283_209 を数え直す（引く契約と :63・:69 の «» が動く）。

### 2.15 wire の版と旧の経路（D-WIRE-SHAPE、統合担当の案）

A wire の schemaVersion は p4-display-wire-v3 のまま、旧の /events の U-Q の view にも `overseas` と組の −1 をそのまま出す（001 の P4-UQR-D-VERSION=A・D-LEGACY=A と同じ。行を読む描画 C0 はまだ無い）。B wire を v4 に上げる／旧の view で切る（旧のためだけに投影の処理を足す）。

### 2.16 日の切替えで今日の地震を移す（D-CARRY、統合担当の案）

| 案 | 中身 | 起きること |
|---|---|---|
| ★A 確かめた時計の日の切替え（verified の受信の :436 と、verified の期限の :1231）で、前の履歴の行のうち鍵の日（行の鍵の字を :470 と同じ判定で読んだ JST 暦日）が新しい日の行を、並びのまま新しい日の履歴へ移す。counted は移した行のうち counted にある EventID の組、件数はその組の数、最大震度はその組の既知の段階の最大（無ければ null） | 移す処理は 1 か所に書き（:430 の行の中に置いてよい）、:436 と :1231 の行の中から呼ぶ | 時計が verified でない間に受けた今日の地震が、確かめた時計の後も件数・最大震度・行に残る。処理は高々 9 行と索引の引きで、切替えのときだけ走る |
| B 移さない（今のまま） | — | 時計が verified でない間に受けた今日の地震は、確かめた時計の切替えで件数からも行からも消える（ヘルツ r0 の P2-2） |
| C 時計が verified でない間は新しい日の履歴を別に持つ | 保存の形が変わる | 予算と decode が増える |

- 場面: 00:00 に時計が verified でなくなり（前の日の履歴を保つ、:436）、00:01 に今日 00:00 発生の地震（震度 4）を受ける → 前の日の履歴に件数 1・行 1 → 00:02 に確かめた時計の期限（:1231）→ A では新しい日の履歴に件数 1・最大震度 4・組・行。B では件数 0・行 0。
- 限り: 時計が verified でない間に今日の地震が 10 件以上あって 9 行に入らなかった地震と、2,049 件目からで組を持たない地震は移らず、件数から落ちる。前の日に起きた地震は移さない。
- 前の日の履歴を保つ規則（P3-EF-AC04）は変えない。:436 と :1231 の行の中身は変わるので、引く «»（p3-expiry-form.json:514、p3-seismic-reserve-close.json:178）は配送で付け直す。

### 2.17 counted の写しの計算量（D-COUNTED-COST、統合担当の決め 2026-11-29）

A 受信 1 回の counted の写し・map・filter（:444 の filter と :448 の数え直し、:462 の写し、:463 の map。今のコードにもある形）を、組の上限 2,048 で抑えた O(n) として許す。B counted を索引だけで足し引きできる形に作り直す（保存の形と byte の数え方が変わる）。

- r0 の「全走査は最大取消のときだけ」は事実と違った（ヘルツ r0 の P2-4）。reconstruction/src/units/seismic/seismic-unit.ts:462 «002f2ece79152b38» の `[...pairs, 組]` と :463 の map も受信 1 回で最大 2,048 組を写す。
- 1 回の受信で走るのは、足す（写し 1 回）・引上げ（map 1 回）・引く（filter 1 回と、外した段階が最大以上のときの数え直し 1 回）のどれか 1 つ。上限は組の数で決まり、受信の数や state の全体では増えない。
- 002 が新しく足す全走査は無い。増えるのは、震度の分からない地震の最初の受信でも足す写しが走ること。
- 測る条件: 実装の後に、counted が 2,048 組の当日履歴で、新しい地震（段階 −1）・段階の引上げ・全取消の受信 1 回の時間を手元の build で量り、成果物に書く。

## 3. 件数と日の場面（受けた報 → 件数／最大震度／行）

区分は通常、時計は verified、live（断りが無ければ）。「今」は 001 の配送の後の main。

| # | 受けた報 | 今 | 本契約の後 | 根拠 |
|---|---|---|---|---|
| 1 | 23:58 発生・00:01 着の VXSE53（震度 4） | 新しい日に 1／4／0 | 0／null／0（履歴は dayKey が null のまま） | :470 の判定が前の日（§2.3） |
| 2 | 1 を recovery で受けた | 0／null／0 | 0／null／0 | 同じ判定 |
| 3 | 23:59 に VXSE51（TargetDateTime 23:58、震度 4）、0 時の期限、00:01 に VXSE53 | 前の日 1／行 1。新しい日 ＋1／行 0 | 前の日 1／行 1。新しい日 ＋0 | 同じ地震を 2 日に数えない |
| 4 | 前の日 23:30 発生の遠地（Intensity 無し）が 00:20 着、今日の地震がほかに 1 件 | 1／行 1 | 1／行 1 | 遠地は前の日に起きたので数えない |
| 5 | 今日発生の遠地（Intensity 無し、32-35_01_03_100514_VXSE53 の形） | 0／null／行 1 | 1／null／行 1（overseas true、組 [id, −1]） | §2.2・§2.8 |
| 6 | 今日発生の VXSE52 だけ → 同じ地震の VXSE53（震度 4） | 0 → 1／4 | 1／null（組 −1）→ 1／4（組 4） | raised が −1 から 4 へ |
| 7 | 今日発生の VXSE61 だけ | 0／行 1 | 1／行 1 | §2.2 |
| 8 | 5 の後に、その地震の全取消 | 0／行 1（取消） | 0／null／行 1（取消、overseas は true のまま） | :441 で引く、:480 で前の行を保つ |
| 9 | 空の state に取消の報だけ（記録の無い地震、32-39_05_12_100915_VXSE53） | 0／0 | 0／0 | visible でない（§2.7） |
| 10 | 前の日の地震の訂正の VXSE53 が新しい日に着く | ＋1 | ＋0 | :470 の判定が前の日 |
| 11 | 01:00 に数えた地震（震度 3）の発生時刻が 01:10 の訂正で前の日の 23:50 に、01:20 の訂正で震度 5弱 | 1／3（01:20 で 1／5弱） | 1／3 のまま、行も最初の中身のまま | §2.10 の A |
| 12 | recovery で今日発生の VXSE52 だけ | 0／行 1 | 1／行 1 | 発生時刻があるので recovery でも数える |
| 13 | recovery で TargetDateTime の無い VXSE51（報の時刻が今日、32-35_01_01_260824_VXSE51 の全体の MaxInt 3） | 0／null／行 1 | 0／null／行 1（行の maxInt は 3） | §2.9 の B（recovery は ReportDateTime へ代えない）。行に出て件数に入らない |
| 13' | 13 と同じ字を live で受けた | 0／null／行 1 | 1／3／行 1 | live は :470 と同じ式 |
| 14 | 001 の表 §3 の 14''（40 字を超える前の日の発生時刻の報だけ） | live 1・recovery 0、行 0 | live 0・recovery 0、行 0 | 判定を通らない |
| 15 | 時計が verified でない受信（前の日の履歴が残る間）に、23:58 発生の地震が 00:01 着 | 前の日の履歴に ＋1、行 0 | ＋0、行 0 | :436 は前の日の履歴、today は now の日（行と同じ） |
| 15' | 15 と同じ間（00:01 着）に今日 00:00 発生の地震（震度 4）→ 00:02 に確かめた時計の期限 | 前の日の履歴に ＋1・行 1 → 期限で 0・行 0 | 前の日の履歴に ＋1・行 1 → 新しい日に 1／4／行 1 | §2.16 の A（今は消える） |
| 16 | 今日発生の訓練の報 | normal 0、training 1 | 同じ | 区分ごとの履歴（今の形） |
| 17 | 2048 組を越えた日の新しい地震（震度の分からない地震を含む） | 件数 ＋1、組は足さない | 同じ。2,049 件目からの地震は組を持たないので、その全取消で件数を引かず、段階の引上げも残らず、日の切替えでも移らない | :462 の上限の枝（今どおり） |
| 18 | 同じ受信で引く側と足す側 | — | 起きない | §2.7 の後の箇条 |
| 19 | ヘルツ r0 の列: 00:01 に前日 23:55 発生・震度 4・報の時刻 23:57 の VXSE53 を取り直し → 00:02 に発生を今日 00:00 とする VXSE52（live）→ 00:03 にその VXSE52 の取消 → 00:04 に前日 23:58 発表の VXSE53 の取消を取り直し → 同じ日に v11 で保存・復元 | 0 → 0／行 1（VXSE52 は段階の門で数えない）→ 0 → 0（行は取消の印が付かないまま）→ — | 0／null／行 0 → 1／4／[[id,4]]／行 1 → 1／4（行は変わらない、§2.10）→ 0／null／[]／行は cancelled → 同じ daily で復元 | 段階は facts の intensity（§2.7）、全取消の印は日の判定の外（AC03 (3)、条件は引く側と同じ allCancelled）、復元は件数が組の数以上かを確かめる（AC05 (3)） |

- 件数と行の数が違うのは、取消の行がある日（8・19）、10 件以上の日、2048 組を越えた日と、recovery で受けた発生時刻の無い報だけの地震（13、corpus の実物に無い形）だけになる。
- 計算量: 地震は counted の索引（WeakMap、reconstruction/src/units/seismic/seismic-unit.ts:418〜:423）で引く。counted の写し・map・filter は組の上限 2,048 で抑えた O(n) を受信 1 回にどれか 1 つ（§2.17）。日の切替えで移す処理は高々 9 行。遠地の印は寄与（最大 4 family）を見るだけ。

## 4. 保存の予算（D-BUDGET=A、数は起草の計算）

| 項 | 今 | 本契約の後 | 増え |
|---|---|---|---|
| RECENT_GROWTH（:59） | 88,992 | 89,451 | ＋459（27 行 × `,"overseas":false` の 17 byte） |
| MEMORY_GROWTH の組の項 | 3 × 2048 × 4 | 3 × 2048 × 5 | ＋6,144 |
| GENERATION_LIMIT（seismicUnitCodec.maxEnvelopeBytes） | 26,608,521 | 26,615,124 | ＋6,603 |
| RESERVE_BYTES | 3,511,529 | 3,518,132 | ＋6,603 |

- 「今」の 2 つの上限は 001 の P4-UQR-RES-01 の値（本 r0 では build を走らせていない）。後の値は今に ＋6,603 を足した計算。実装の後に build から `seismicUnitCodec.maxEnvelopeBytes` を読んで報告する。
- 89,451 は型の最大の script の写し（`.uq2work/max-uqr2.mjs`、git に入らない。reconstruction/contracts/p4-display-wire-max.mjs の rowAdded に `overseas: BOOL` を足した）の seismicRecent.growth。
- 試験の写し: seismic-unit.test.ts:35・seismic-capacity.test.ts:23 の MEMORY_GROWTH の `3 * 2048 * 4` を `3 * 2048 * 5` に、`88_992` を `89_451` に。seismic-capacity.test.ts:419 の期待は MEMORY_GROWTH の写しを通らないので、`88_992` を `89_451` にし、組の増え `3 * 2048` を足す。同時最大状態の当日履歴（seismic-unit.test.ts:1159〜:1161・seismic-capacity.test.ts:698〜:700）は、組を段階 −1（最も長い組）で、行に `overseas: false`（最も長い値）を足して組む。
- 器が広がるので、`maxEnvelopeBytes` を山の記録の effectiveLimits と照らす測り手は、本契約の前に取った山の記録で limitMismatch になる（001 と同じ性質）。

## 5. 容量の数え直し

### 5.1 型の最大（起草の計算）

`.uq2work/max-uqr2.mjs`（reconstruction/contracts/p4-display-wire-max.mjs の写しで、地震の行に `overseas: BOOL, maxLg: LEVEL`、rowAdded に `overseas: BOOL` を足した）を node で走らせた値。

| 形 | U-Q の最大 | 保護 3 分野（A短） | 262,144 の余り | 新しい経路の上界（newPath.sum） | seismicRecent |
|---|---|---|---|---|---|
| 今（001 の後） | 77,279 | 202,669 | 59,475 | 399,277 | perRow 1,656・growth 88,992 |
| 本契約 | 78,089 | 203,479 | 58,665 | 400,087 | perRow 1,673・growth 89,451 |

- wire の 1 行が 30 byte 増える（`,"overseas":false` 17、`,"maxLg":null` 13。27 行で 810）。
- `NEW_PATH_FIXED_BOUND`（reconstruction/src/view-projector/display-wire.ts:544 «d4fe00fb27a44051»）を 400_087 にする。display-capacity.test.ts が script の newPath.sum と同じかを見るので、script と一緒に変える。
- 本契約は 9 分野（語彙の分野）の byte を変えないので、B1 の 9 分野の和は数え直さない。和に足す上界（`NEW_PATH_FIXED_BOUND`）だけが 810 増える。

### 5.2 M5 の 1 MiB を越える公開

本 r0 では量っていない。上界が 399,277 から 400,087 に 810 増えるので、配送の前に統合担当が Mac mini で、量り直した M5 の行（001 の Q-UQR-CAPACITY と同じ入力）に実装の後の上界を足して数え直す。止める条件は 001 と同じ（要約になる分野が U-F のほかに出るか、収まらない公開が 1 つでもあれば配送しない）。

## 6. 旧の経路（D-WIRE-SHAPE=A）

- 旧の /events の U-Q の view は daily（counted と recent を含む、toSeismicView、reconstruction/src/units/seismic/seismic-unit.ts:1392）をそのまま載せる。
- 型の最大どうしの差: 27 行 × 17 ＋ 3 × 2048 × 1 ＝ 6,603 byte（1 字 6 byte の数え方でも数だけなので同じ）。
- 同じ入力を受けた差: これより大きくなりうる。今は数えない震度の分からない地震が組を持つようになるので、例えば VXSE52 だけの地震 320 件を受けた日は組が 320 個増え、7,039 byte 増える（EventID 14 字の組 `["…",-1]` 21 byte × 320 ＋ 区切り 319。ヘルツ r0 の P2-5）。組は今も 2,048 組まで持てる型の最大の内なので、旧の分野の予算 65,536 と要約の規則は変えない。旧の U-Q は今も分野の予算を越えうる（001 の表 §6）。
- 行の `maxLg` は wire の行だけで、旧の view には出ない。
- 端末（reconstruction/src/cli・reconstruction/src/terminal）は daily を読まない（001 の表 §1 の grep）ので、端末の画面は変わらない。

## 7. C0（P4-STANDBY-CARDS-001、未起草）への未決の問い

本契約は wire に値を載せる所までで、下の問いは決めない。

| id | 問い | 本契約の後に wire にある材料 |
|---|---|---|
| C0-Q5 | 「遠地」の札の形（図は実線の枠・字 30px の仮、DS-QROW-27）。遠地の行に震度の札を出さず「遠地」だけにするか | `overseas`・`maxInt` |
| C0-Q6 | 長周期の階級が 0・over（10）・不明（−1）・表外（−2）のときの札（台帳 L-119、判断カード 5 巡目の後の点検） | `maxLg` |
| C0-Q7 | wire の長周期の見出し（2 件）を画面で使うか（§2.12。行に出ない長周期の材料） | `longPeriods`・`omittedLongPeriods` |

- 本契約の後は、件数が 1 以上なら行も 1 本以上ある（件数を足す受信は同じ判定で行を作り、行と件数は 0 時に一緒に空になる）。

## 8. ほかの契約・計画・spec の字で、改める必要がある所（改めていない。配送で統合担当が当てる）

### 8.1 改める（今の規則として書いている字）

| file | 行 | 改める字 |
|---|---|---|
| reconstruction/contracts/p3-seismic-unit.json | :95（P3-C7-DAILY の A）・:108（P3-C7-DAILY-BASIS の ruling）・:245・:655・:799・:949 | 「件数・最大震度は受信時刻の日」「全体の震度が既知の段階の報だけ」「rangeだけの地震を数えない」「受信日の境界」を、本契約の後の規則に。:108 は行を足さず、ruling の末尾に「P4-UQ-QUAKE-ROWS-002 で件数・最大震度も発生日に改めた（作者の裁定 2026-11-29 15:50）」を書き足す形（:95 は他の契約の «» が 1 本引く） |
| reconstruction/contracts/p3-recovery.json | :676 の Q-REC-PRECHECK-6 の N1、:1120 の P3-REC-AC12、:1394 の P3-REC-T22 の behavior | 「live は受信日のまま」を本契約の後の規則に（行を足さない）。「取り直しでは ReportDateTime へ代えない」は残す（D-DAY-READ=B） |
| reconstruction/contracts/p4-uq-quake-rows.json | :54（P4-UQR-D-KEY の reason）・:370（outOfScope の「件数・最大震度・counted の規則、日の切替え」） | 「件数は :460 の今の規則のまま」と outOfScope の字に、本契約で改めた旨を書き足す（契約適合 r0 の P3） |
| reconstruction/contracts/p4-uq-quake-rows-tables.md | :45・:47（§2.1 の A・C の「件数は :460 …」） | 同上 |
| reconstruction/contracts/p4-uq-quake-rows.json・p4-uq-quake-rows-tables.md | AC01 (3)（:377）と表 §3 の 14・16（:146・:154） | 「判定を通らない報は行を触らない」に全取消の印（日の判定の外）の例外を、「確かめた時計の期限で空になる」に今日の地震を移す旨を書き足す |
| reconstruction/contracts/p3-seismic-unit.json | :108・:655 の「件数・最大震度・countedEventIds・recent を一度に空にする」「時計の JST 0 時で空の当日へ戻す」 | 今日の地震の行と組を移す旨（D-CARRY）を書き足す |
| reconstruction/contracts/p3-expiry-form.json | :506 の P3-EF-AC04 の「切替えは verified になってから当てる」 | 確かめた時計の切替えで、保留の間に受けた今日の地震を移す旨（D-CARRY）を書き足す（:514 の «» も付け直す） |
| reconstruction/contracts/p3-migration.json | :942 の Q-MIG-UQ-DAILY-STAGE（unresolvedQuestions） | requiredEvidence に 1 行「P4-UQ-QUAKE-ROWS-002 で組に段階 −1（震度の分からない地震）が入り、件数・最大震度の日が発生日になった。旧の countedEventIds から移す件数と段階の意味が変わる」を足す（行を足さない形は統合担当が決める） |
| reconstruction/contracts/p3-seismic-unit.json | :298（I-U-Q.originTime の「件数と最大震度は受信日で決め、これを使わない」、他の契約の «» が 1 本引く）・:909（「live は P3-C7-DAILY-BASIS=B の受信日のまま」） | 本契約の後の規則に（行を足さない） |
| reconstruction/contracts/p3-migration.json | :234 | 「新築の当日地震履歴の日の基準（P3-C7-DAILY-BASIS=B、受信時刻の JST 暦日）は旧築の dayKey と同じ」に、件数・最大震度は本契約で発生日に改めた旨 |
| reconstruction/contracts/p4-uq-quake-rows.json | :331（P4-UQR-RET-01）・:377（AC01 (2)(6)）・:493（T01 の 14''） | 「件数・最大震度・counted・日の切替えの規則は変えない」「:460 の判定は変えない」「通常の受信なら件数 1」に、本契約で改めた旨を書き足す |
| reconstruction/contracts/p4-uq-quake-rows-tables.md | :123・:148・:229 | :123 の「件数・最大震度・counted の規則は変えない」、:148 の 14'' の件数、:229 の「取消の行と、震度の分からない地震は数えない」 |
| reconstruction/contracts/p3-persist-premises.md | :174 | 「当日の件数は受信時刻の JST 暦日」→ 発生日 |
| reconstruction/contracts/p3-seismic-unit.types.ts | :146〜:150 | 件数の数え方・日の基準・組の段階 −1・`overseas`。実装の allowedPaths に入れる |
| reconstruction/contracts/p4-display-wire.json・p4-display-wire-tables.md・p4-display-capacity.json・p4-display-capacity-tables.md・p4-display-vocab.json・p4-display-vocab-tables.md | 001 の表 §8.1 が 399,277・202,669・77,279・59,475・88,992 に改めた行 | 400,087・203,479・78,089・58,665・89,451 に。行の一覧は配送の前に 001 と同じ grep（`.tmp-uq/g.py` の形）で取り直す |
| reconstruction/contracts/p4-display-wire-tables.md | :457 の今日の地震の行の形 | `overseas`・`maxLg` |
| reconstruction/contracts/p4-order-plan.md | :124・:225 | C0 の依存に本契約、seismic-unit.ts と display-wire.ts の直列に本契約 |
| docs/specs/reconstruction-display-design.md | DS-QROW-26・27・37 の「見本は未反映」の後 | 材料が wire に載った旨（行を足さない） |

- 数え方: contracts と docs/specs を「受信日・受信時刻の日・受信時刻のJST・受信時刻の JST・受信した日・既知の段階の（報・地震・event）・rangeだけの地震・DAILY-BASIS」で grep し（フィルタなし、2026-11-29）、全部の hit を上の「改める」と下の「記録」に割った。
- 記録（改めない。その時の裁定・状態の字）: p3-seismic-unit.json:90（P3-C7-CAPACITY の ruling）・:99（P3-C7-DAILY の ruling）・:103〜:107（P3-C7-DAILY-BASIS の id・案・推奨）・:295（status）・:332（発注前点検の記録）。
- sequences.json は p3-seismic-unit.json の :40・:113・:122・:183・:194・:205・:221・:257・:290・:297・:301 を引き、上の「改める」行を引かない。行を足さない書き足しなら sequences.json は動かない。

### 8.2 «» の付け直し（配送の commit、統合担当）

- 実装で中身が変わる行を引く «»（001 の外）: seismic-unit.ts:436（p3-expiry-form.json:514）、:453（p3-unit-q-capacity.json:438）、:464（p3-seismic-reserve-close.json:205）、:1231（p3-seismic-reserve-close.json:178）、owner-runtime.ts:84（p3-unit-q-capacity.json:476）、display-wire.ts:544（p4-display-capacity.json:408）。001 の «» は :474 も足す。
- 001 の JSON と表の «»: seismic-unit.ts の :36・:59・:470・:471・:479・:1599、display-wire.ts の :490・:491・:501・:544、型の :77・:158、max の script の :86、試験の行（seismic-unit.test.ts:35、seismic-capacity.test.ts:419、display-wire.test.ts:73・:506）、表 :148 の :460。
- §8.1 で字を変える行を引く «»: p3-seismic-unit.json:95（1 本）・:298（1 本）ほか、配送の前に `git grep` で数える。
- 本契約の JSON と表の «» のうち、実装と §8.1 で中身が変わる行。
- :63・:69・:1617 は変えないので、引く契約の «» は動かない。

## 9. 既存の試験で期待が変わる所（実装の前に分かっているもの）

| 試験 | 行 | 今の期待 | 変わる理由 |
|---|---|---|---|
| seismic-unit.test.ts（当日履歴） | :316 | range だけの VXSE51（synthetic_phase4a_VXSE51_special、TargetDateTime 20:59・時計 21:00）で件数 0 | 件数 1・最大震度 null・組 −1（§2.2） |
| 同 | :322〜:323 | 23:58 発生を 0 時 0 分に受けて dayKey 2026-08-02・件数 1 | 何も記録せず dayKey null・件数 0（§2.3） |
| 同 | :326〜:327 | 23:59 発生・0 時 1 分着で件数 1・最大震度 4・recent 空 | dayKey null・件数 0・最大震度 null |
| 同（P3-REC-T22） | :1263〜:1294 | (c) live の前の日の地震で件数 1・最大震度 3、取り直しの訂正で 4 | (c) live でも前の日の地震は件数 0・最大震度 null・counted 空のまま（§2.3）。(a)(b)(d) の値は変わらない（(a) は D-DAY-READ=B で件数 0 のまま、(b) は facts の intensity でも 4）。:1263〜:1264 の説明の「live は受信日のまま」も改める |
| quake-rows.test.ts（001 の T01） | :74 | 14'' で通常の受信の件数 1 | 0 |
| quake-rows.test.ts（001 の T02） | :85 | 行の組み立てに `overseas` が無い | `overseas` を足す（型の付け忘れ） |
| seismic-unit.test.ts・seismic-capacity.test.ts | :35・:23・:419 | MEMORY_GROWTH の写しと期待 | §4 |
| seismic-unit.test.ts（コメント） | :33 | 「counted 3×2048×4」 | 3×2048×5（期待ではないが字が古くなる） |
| seismic-unit.test.ts・seismic-capacity.test.ts（同時最大状態） | :1159〜:1161・:698〜:700 | 組の段階 9、行に `overseas` が無い | 組を −1、行に `overseas: false`（§4） |
| display-wire.test.ts（型の最大） | :68〜:75 | 行の欄は今の型 | `overseas: false`・`maxLg: null` を足す（期待は script と同じ数のまま） |
| display-wire.test.ts（P4-DW-T12） | :482〜:507 | 足した欄 7 つで seismicRecent を照らす | 8 つ（`overseas` を足す） |
| 版の字 | seismic-fixture.ts:17・display-wire-fixture.ts:27・shared-runtime.test.ts:74・seismic-capacity.test.ts:49・seismic-unit.test.ts:543・:905 | p3-seismic-unit-v10 | v11（字の長さは同じ） |

- seismic-expiry-view.test.ts の :46（unverified の期限で当日履歴を同じ object のまま保つ）と :107（保留の記録の取消で件数 0）は変わらない見込み（unverified では切り替えず、取消は allCancelled で引く）。
- seismic-capacity.test.ts:523〜:568（P3-QC-T04）は、受信の時計と発生時刻が同じ日（vxse53 の既定は発生時刻＝報の時刻）なので変わらない見込み。seismic-unit.test.ts:311・:341・:349・:757・:773 も同じ日の報で変わらない見込み。
- ほかに期待が動く試験が出たら、変える前に試験名・旧の期待・理由を報告して止める。

## 10. 変えてよい行の範囲（実装。行の数を変えない）

| file | 変えてよい行 | 変えない行（他の契約が引く） |
|---|---|---|
| reconstruction/src/units/seismic/seismic-unit.ts | :36・:58〜:59・:425〜:427（withPairs）・:430（移す処理を置いてよい）・:436・:453〜:474（:463 の withPairs の呼び出しと、全取消の印を含む）・:479・:1231・:1341・:1595〜:1602・:1608・:1616・:1618〜:1619 の行の中 | :63・:69・:480・:481・:1617 |
| reconstruction/contracts/p3-seismic-unit.types.ts | :146〜:150・:158・:180・:192・:256 の行の中 | :161・:165 |
| reconstruction/src/view-projector/display-wire.ts | :483・:490〜:491・:501・:544 の行の中 | :502・:505 |
| reconstruction/contracts/p4-display-wire.types.ts | :77〜:78 の行の中 | :81 |
| reconstruction/contracts/p4-display-wire-max.mjs | :86・:160 の行の中 | :163 |
| reconstruction/src/runtime/owner-runtime.ts | :84 の版の字だけ | |
| 試験 | §9 の行と、新しい file reconstruction/test/seismic-unit/quake-rows-002.test.ts | 既存の試験の file の行の数（seismic-capacity.test.ts は :691 まで） |

- seismic-unit.ts の :59 より上で行を足すと :63 以降の 180 本余りの «» がずれ、:453〜:481 の中で行を足すと :490 以降がずれる（下調べ e）。001 と同じく既にある行の中へ書く。
- 件数の判定の式は 1 か所に書く。:470 の `const origin` を :453〜:469 の行の中へ移し、:470 の行に別の文を置く形でもよい（行の数を変えない）。

## 11. 読んだ範囲

- seismic-unit.ts の :30〜:75・:86〜:102・:125〜:150・:218〜:290・:400〜:486・:905〜:972・:1168〜:1172・:1222〜:1234・:1336〜:1346・:1384〜:1392・:1585〜:1621、seismic.ts の :20〜:60・:236〜:300、xml-read.ts の :1〜:27、display-wire.ts の :28〜:36・:70〜:84・:410〜:510・:540〜:546、p4-display-wire.types.ts の :60〜:100、p3-seismic-unit.types.ts の :140〜:195・:250〜:257、p4-display-wire-max.mjs の :1〜:30・:78〜:104・:150〜:183、check-contract.mjs の全部、check-manifest.mjs の :15〜:24。
- 試験: seismic-unit.test.ts の :30〜:52・:300〜:353・:750〜:775・:1155〜:1163・:1262〜:1296、seismic-capacity.test.ts の :20〜:24・:416〜:420・:505〜:570・:694〜:702、quake-rows.test.ts の :1〜:80、display-wire.test.ts の :64〜:76・:474〜:508、display-capacity-manifest.test.ts の :193〜:207、seismic-fixture.ts の :67〜:80。
- 契約: p4-uq-quake-rows.json の全部と表の全部、p3-seismic-unit.json の :103〜:111 と «» の引用の数え、p3-recovery.json の Q-REC-PRECHECK-6 の N1 と :1394、sequences.json の expectations（U-Q の当日の件数を持つ物は無い。「daily」で当たる 3 件は VPTA50 の物）。
- fixture: 32-35_01_03_100514_VXSE53・32-39_05_12_100915_VXSE53 の Head、phase7_5_VXSE62_20260728162718_f9786edc27df の EventID・MaxLgInt、synthetic_phase4a_VXSE51_special の時刻。
- grep: 本契約が中身を変える行を «» で引く行（`.uq2work/cites.py`、git に入らない）、contracts の「受信日」「受信時刻の日」「既知の段階の地震」、reconstruction/test の `omittedTsunamiCodes`・`p3-seismic-unit-v10`・当日の件数の期待。
- r1 で足した: seismic-unit.ts の :1190〜:1200（collect は awaiting・unverified で回収を止める）と :1613〜:1620 の «» の引用の数え、p3-recovery.json:1120 の AC12 の字、p3-migration.json:940〜:950、p4-uq-quake-rows.json:54・:370 と表 :45・:47、test/fixtures の取消でない VXSE52・VXSE53・VXSE61 の OriginTime と VXSE51 の TargetDateTime の有無。

## 12. r0 のレビューの指摘と r1 の対応

| 指摘（出どころ） | 当てた所 |
|---|---|
| 統合担当の決め: D-DAY-READ を B に | §2.9、JSON の D-DAY-READ・Q-UQR2-N1-SOURCE・AC03 (1)(7)、§3 の 13・13'、§9 の T22 |
| 統合担当の決め: counted の O(n) を許す（ヘルツ P2-4） | §2.17（D-COUNTED-COST）、AC07、§3 の後の箇条 |
| 発生日の訂正と全取消（ヘルツ P2-1、契約適合 P3 の一部取消の段階） | §2.7（段階は facts の intensity）、AC02 (1)（新しく数える所だけ facts から）、AC03 (3)（全取消の印は日の判定の外、条件は allCancelled）、§3 の 19、T01 の 19、AC05 (3)（件数が組の数以上。取消の行と組の対応は、unit 自身の作る state を拒みうるので確かめない） |
| 未確認の時計で今日の地震が消える（ヘルツ P2-2） | §2.16（D-CARRY）、§1 の後の箇条、AC03 (6)、§3 の 15'、T01 の 15'、allowedPaths の :430・:436・:1231 |
| counted の byte の 1 byte（ヘルツ P2-3） | §2.8、AC02 (3)、allowedPaths の :425〜:427、T02 の容量の境界 |
| 旧 /events の増え（ヘルツ P2-5） | §6、AC06 (5) |
| T01 の場面 13 の震度（ヘルツ P2-6） | §3 の 13・13'（fixture の全体の MaxInt 3 のまま、期待を 3 に） |
| T03 の別の EventID・区分と取消の後（ヘルツ P3）、2,049 件目（ヘルツ P3） | T03、§3 の 17、AC02 (6) |
| §8.1 の漏れ（契約適合 P3） | §8.1 の p4-uq-quake-rows.json:54・:370、表 :45・:47、p3-migration.json:942 |
| 試験の重なり（契約適合 P3） | T03 から synthetic_phase4a_VXSE51_special を外し、T01 から場面 5・8 を外した（T03 で照らす） |

| 版 | 品質（ヘルツ Astra high） | 契約適合（Opus） |
|---|---|---|
| r0（c65621ad） | NO-GO（P2 6・P3 1、thread 01a2263a） | 条件付き GO（P3） |
| r1 | — | — |
