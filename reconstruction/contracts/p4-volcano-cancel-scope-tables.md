# P4-VOLCANO-CANCEL-SCOPE-001 の設計の表 r2

- 起草: 2026-12-16。基点 ccb0c15a148caad3d99291fc4111864badfcf7de（main）。行番号はこの木の値。
- r1: 2026-12-16、1 巡目のレビューと作者の P4-VCS-D-ASH-PAIR の聞き直し（09:1x、C → A）を当てた。r0 の §3（詳細の採用で速報を置き換える仕組み・stale の条件・replaced）は全部外した。
- r2: 2026-12-16、2 巡目のレビューを当てた。走らせていないコードの結果の予測（試験の新しい値、decision と intent の件数、同じ種類どうしの比べの言い直し）を外した。
- 出どころ: 構造的欠陥台帳 191（作業ノートの `FlEq-構造的欠陥台帳.md` の「## 191.」）。気象庁の資料では Title・EditorialOffice・Status・EventID の組が同じ一連の報が 1 つの「独立した情報単位」で（`~/research/fleq-jma-premises/sources/jma-2013-xml-guide.txt:396`〜`:398`）、取消はその情報単位の全体に効く（同 `:441`〜`:442`）。噴火速報（VFVO56）と噴火観測報（VFVO52）、降灰予報の速報（VFVO54）と詳細（VFVO55）は Title が違うので別の情報単位。降灰の速報は噴火の 5〜10 分後、詳細は 20〜30 分後に出る（同じ所の `jmbsc-denbun-datalist.txt:81`・`:83`）。
- 作者の裁定: P4-VCS-D-SCOPE=A（2026-12-16 06:57）、P4-VCS-D-RECORD=A「種類ごとに分ける」（08:2x）、P4-VCS-D-ASH-PAIR=A「両方出すに変える」（09:1x、08:2x の C を覆した。経緯は契約の Q-VCS-ASH-PAIR-HISTORY）。P4-VCS-D-SUBJECT=A は統合担当の決め（2026-12-16）。
- 記号: 報の種類＝ family（VFVO52・VFVO54・VFVO55・VFVO56）。時刻は日本時間の Head/ReportDateTime。「受信」の時刻は reducer に渡す時計。カード＝表示の部品に出る U-V の噴火・降灰の 1 件（噴火は owner-runtime.ts:915、降灰は :916。記録 1 件がカード 1 枚。変えない）。「鳴る」＝その報の通知（desktop・sound）が作られる。取り直し（origin recovery）は降灰を鳴らさない（volcano-unit.ts の finish と recoveryNotices）。
- 「今の main」の列は、S1・S2 が台帳 191 の Mac mini の写しでの再現。S3〜S6・S3'・S6' は Mac mini の写し（volcano の src は ccb0c15a と同じ）で流して観測した（2026-12-16 12:0x）。カードの期限（13:31・19:00）は時刻を進めて確かめていない。「本契約の後」の列は直した後のコードを走らせていない推論で、カードの枚数と鳴るか鳴らないかだけを書く。

## 1. subject（P4-VCS-D-SUBJECT=A）

| 報の種類 | 今の subject | 本契約の後 |
|---|---|---|
| 噴火速報 VFVO56 | `${operation}/volcano:eruption/${EventID}` | 同じ（変えない） |
| 噴火観測報 VFVO52 | `${operation}/volcano:eruption/${EventID}`（VFVO56 と共通） | `${operation}/VFVO52/${EventID}` |
| 降灰予報（詳細）VFVO55 | `${operation}/volcano:ashfall/${火山コード}` | 同じ（変えない） |
| 降灰予報（速報）VFVO54 | `${operation}/volcano:ashfall/${火山コード}`（VFVO55 と共通） | `${operation}/VFVO54/${火山コード}` |

- 噴火の記録はどちらの種類も view.eruptions と噴火の slice で、降灰の記録はどちらの種類も view.ashfalls と降灰の slice で扱う。記録の欄の形（VolcanoEruption・VolcanoAshfall）は変えない。
- volcano の subject の字を「/」で割って読む所は volcano-unit.ts の subjectOperation（:1399）。subject の字に「/volcano:eruption/」を含むかで噴火と降灰を分ける所が :242・:1115・:1124 にある（どう直すかは実装担当が決める）。通知の分野は notification-gate.ts:45 で unit から先に引き、U-V は :20 で volcano に決まる（:42 の subject の分割は U-B ほかの分岐に使い、U-V の分野には効かない）。表示の側（display-wire.ts:779）は subject の字を読まない。

## 2. 列（今の main と本契約の後）

| 列 | 入力（受信の時刻。実例か合成か） | 今の main（ccb0c15a） | 本契約の後（カードと鳴るか） |
|---|---|---|---|
| S1 台帳 (1) | 受信 12:00:12 噴火速報 67_01_01（御嶽山 312、EventID 20140927120000_312、Control/DateTime 03:00:12Z、公開サンプル）→ 受信 12:01:00 噴火観測報（**合成**: 43_01_01 の EventID を 20140927120000_312、ReportDateTime を 2014-09-27T12:00:00+09:00、Control/DateTime を 2014-09-27T03:01:00Z、火山コードを 312 に替えた）→ 受信 12:01:30 噴火速報の取消（**合成**: 67_01_04 の Control/DateTime を 2014-09-27T03:01:30Z、ReportDateTime を 2014-09-27T12:01:00+09:00 に替えた） | 12:01:00 から噴火のカード 1 枚（観測報）。12:01:30 の取消でカード 0 枚、取消が鳴る | 12:00:12 に速報が鳴りカード 1 枚。12:01:00 に観測報が鳴り 12:01:30 までカード 2 枚。12:01:30 に取消が鳴り、カードは観測報の 1 枚（12:00 の 1 日後まで） |
| S2 台帳 (2) | 受信 12:40 降灰予報（速報）66_01_02（桜島 506、公開サンプル）→ 受信 12:51 降灰予報（詳細）66_01_03（公開サンプル）→ 受信 12:55 速報の取消（**合成**: synthetic_VFVO55_cancel の Control/Title と Head/Title の「降灰予報（詳細）」を「降灰予報（速報）」、Control/DateTime を 2021-05-14T03:55:00Z、ReportDateTime を 2021-05-14T12:55:00+09:00 に替え、headType VFVO54 で渡す） | 12:51 からカード 1 枚（詳細）。12:55 の取消でカード 0 枚（詳細の予報は 19:00 まで） | 12:40 に速報が鳴る。12:51 に詳細が鳴り、12:51〜12:55 はカード 2 枚。12:55 に取消が鳴り、カードは詳細の 1 枚（19:00 まで） |
| S3 corpus O01:35〜:40 | 受信 12:40 速報 66_01_02 → 12:51 詳細 66_01_03 → 12:51 詳細の訂正 synthetic_VFVO55_correction → 12:52 詳細の取消 synthetic_VFVO55_cancel（2 回）→ 12:52 速報 66_01_02 の再送（公開サンプル 2 通と合成 2 通） | 観測した（2026-12-16、Mac mini の写し）: 12:40 速報 1 枚・鳴る → 12:51 詳細が置き換えて 1 枚・鳴る → 訂正 1 枚・鳴る → 12:52 の取消で 0 枚・取消が鳴る → 2 回目の取消は鳴らない → 速報の再送は 0 枚のまま・鳴らない | 12:51〜12:52 はカード 2 枚。12:52 の取消（1 回目）が鳴り、カードは速報の 1 枚（13:31 まで）。2 回目の取消と速報の再送は鳴らない |
| S3' 取り直し | S3 の報を dmdata が列の順で受けていて、空の state から取り直す（U-V の取り直しの型は VFVO50・VFVO54・VFVO55、一覧の頭の運用区分・型・EventID ごとに dmdata の受信の最新の 1 件を受信の古い順に、recovery.ts:34・:195〜:201・:219〜:228）。取るのは詳細の取消 12:52、その後に速報 66_01_02 の再送（12:52、取消より後の受信）の 2 通 | 観測した（2026-12-16、Mac mini の写し）: 取消は結び付く記録が無く空振りし、後の速報を採ってカード 1 枚（速報）。鳴らない（unit の入口に 2 通を直に渡した。recovery.ts の選ぶ段は通していない） | 同じ（カードは速報の 1 枚、13:31 まで。鳴らない）。受け続けた場合の 12:52 の後のカードと同じ |
| S4 新しい噴火の速報 | 受信 12:51 詳細 A 66_01_03 → 13:35 速報 B（**合成**: 66_01_02 の ReportDateTime・Control/DateTime・予報の期間の時刻を 55 分後へずらした）→ 13:40 速報 B の取消（**合成**: S2 の取消の時刻を 13:40・04:40:00Z に替えた） | 観測した（2026-12-16、Mac mini の写し）: 12:51 詳細 A 1 枚・鳴る → 13:35 速報 B が A を置き換えて 1 枚・鳴る → 13:40 の取消で 0 枚・取消が鳴る（A の詳細は 19:00 まで） | 13:35 に速報 B が鳴り、13:35〜13:40 はカード 2 枚。13:40 に取消が鳴り、カードは詳細 A の 1 枚 |
| S5 同じ報の対 | 受信 12:51 速報（**合成**: 66_01_02 の ReportDateTime と Control/DateTime を 66_01_03 と同じにした。volcano-unit.test.ts の同じ報の試験の形）と 12:51 詳細 66_01_03 を両順で | 観測した（2026-12-16、Mac mini の写し）: 両順ともカード 1 枚（詳細）。速報→詳細では詳細が鳴らない（速報の未配送の通知が残る）。詳細→速報では詳細が鳴り、速報は鳴らない | 両順とも両方の報が鳴り、カード 2 枚。どちらの通知も、もう片方の報の受信で撤回・置き換えされない |
| S6 結び付く相手の無い取消 | 受信 12:51 詳細 66_01_03 だけ → 12:55 S2 の速報の取消（**合成**、火山コード無し） | 観測した（2026-12-16、Mac mini の写し）: 12:51 詳細 1 枚・鳴る → 12:55 の速報の取消が詳細を取り消して 0 枚。取消は「[取消] 降灰予報（速報）（桜島 12:51 発表）」の題で鳴る（取り消したのは 12:51 の詳細なのに題は速報） | 取消は鳴らず、詳細のカード 1 枚が残る（live と取り直しの受け方は P3-EF-AC13 (6)・P3-REC-AC05 (a) の今の形。EventID が 3 桁の時は、速報の取消を覚える、P4-VOLCANO-RECORD-001 の AC08） |
| S6' 取消が先に届く | 受信 12:55 S2 の速報の取消（火山コード無し、降灰の記録 0 件）→ 受信 12:56 速報 66_01_02（遅れて届いた、取り消された元の報） | 観測した（2026-12-16、Mac mini の写し）: 12:55 の取消は鳴らない → 12:56 の速報が鳴り、カード 1 枚 | 同じ（P3-C9-CANCEL-SCOPE (3) の「結び付く記録が無ければ記憶を作らない」を変えない）。取り直しでも、dmdata が元の報を取消より後に受けていればカード 1 枚になり、通知は鳴らない。EventID が 3 桁の時は P4-VOLCANO-RECORD-001 の AC08 で覚えるので、12:56 の速報は鳴らず、カードも出ない（live と取り直しの両方） |

- synthetic_VFVO55_cancel は火山コードを持たない（`<Code>` が 0 個）。S2・S3・S4・S6 の取消は火山コードの無い取消で、§1 の同じ種類の eventId の一致で結び付く。
- S2 の速報の通知は 12:40 の受信から作られ、今の期限（sound 60 秒・desktop 180 秒、volcano-unit.ts:45）で 12:41・12:43 に外れる。12:51 に速報と詳細の未配送の通知が並ぶのは S5 の形。
- 入力例は S1〜S6 の 6 列と S3'・S6' の 2 つの補い。実配信の電文だけで組める列は無い。公開サンプル（気象庁の XML サンプル zip と全 bytes が一致、manifest の jmaPublished）の対は S2・S3 の 66_01_02 → 66_01_03（EventID がどちらも 506）。噴火の同じ EventID の速報と観測報の対は corpus に無い（43_04_01・43_04_02 は実配信の VFVO52 だが、同じ EventID の VFVO56 は無い）。降灰の速報の取消は corpus に無い。
- 観測の使い捨ての試験は Mac mini の ~/dev/fleq-volc-repro/reconstruction/test/volcano-unit/volc-repro-s3s6.test.ts（子 volc-observe、2026-12-16 12:0x）。S4 の B は XML の時刻を全部 55 分後へずらして作った。
- 合成の入力は試験の file の中で既存の fixture の字から作り、fixture の file を足さない。

## 3. 同じ種類・違う種類の報

| 届いた報 | 結果 |
|---|---|
| 同じ種類の報（発表・訂正・取消） | 今の main のまま（P3-VM-AC02〜AC04、作者裁定 2026-10-21 昼） |
| 違う種類の報（発表・訂正・取消のどれも） | 違う種類の記録と比べない。違う種類の記録の事実・effective・通知の印・未配送の通知は変わらない（§4 の期限と容量による退去は別） |

- 降灰の速報と詳細は、それぞれ自分の期限（予報の終わり）までカードを出す（P4-VCS-D-ASH-PAIR=A）。

## 4. 保存の形と上限

- schemaVersion を p3-volcano-unit-v8 から p3-volcano-unit-v9 に上げる（subject の字が変わり、v8 の codec の subject の検査〔volcano-unit.ts:1523・:1571〕では v9 の記録を読めないため）。型の字（p3-volcano-unit.types.ts:216・:232・:278）も v9 にする。v8 の保存は P3-MIG-AC01 のとおり一覧に足さず、unknownSchema で読まない。配送で開発機の U-V の v8 の slot を消す（P3-MIG-AC02 (2)、作者の了承の後に統合担当が消す。片方の slot が残ると U-V の保存がその run で止まる）。新築は P5 前（2026-10-20 裁定）。
- 記録の欄・上限（slice ごとに 128 件、保存 1 世代の byte の上限）と退去の順（P3-C9-CAPACITY: (1) retainUntil を過ぎた記録 (2) active でない記録 (3) 訓練・試験の記録 (4) 通常の active の記録、それぞれ ReportDateTime の古いものから）は変えない。
- 「違う種類の報は取消で消えない」の保証は取消だけのもので、期限と容量による退去はその外にある。
- 記録が増える分: 降灰は 1 つの火山の記録が最大 2 件（今は 1 件）、噴火は同じ EventID の速報と観測報の組で 1 件増える。
- 上限で落ちるもの（作者に見せる）:
  - 降灰: 128 件の全部が通常の active のときに新しい記録が来ると、最も古い有効な予報のカードが消える。そこに届く火山の数は今の 128 から 64 に半分になる。それより前は、7 日の保存の間の active でない記録（画面に出ていない）から落ちる。
  - 噴火: 128 件の全部が通常の active（2 日の保存の間に 128 の噴火の記録が有効）のときに噴火速報の取消が来ると、取消の記憶（active でない記録）を足すために、最も古い有効な噴火の記録が消える。その記録が観測報なら、有効な観測報のカードが取消の記憶に押し出される。今の main でも同じ数で同じことが起きるが、本契約の後は観測報が別の記録になるので、押し出されるのが別の噴火の観測報のこともある。
  - 残す順位は退去の順の裏返しで、通常の active の記録が最後まで残り、その中では新しい ReportDateTime が残る。
- 上限 128 件のまま（作者の裁定 2026-12-16 10:3x、AskUserQuestion で選んだ label「128 件のままでよい」）。降灰の有効な予報のカードが上限で押し出されるのに要る火山は 128→64、噴火速報の取消の記憶が有効な観測報のカードを押し出す場面がある、を見せた上での答え。気象庁の活火山は 111（気象庁「活火山とは」2024-04 の記述）。

## 5. 試験の期待が変わる既存の試験（実装の前に報告する）

新しい期待の値はここに書かない。実装担当が、変える前に file・試験の名前・今の期待・後の期待を報告する（AC05）。

| file と試験 | 変わる理由 |
|---|---|
| reconstruction/test/volcano-unit/volcano-unit.test.ts の P3-ORDER-T02 の「降灰: 同じ時刻・同じ InfoType の VFVO54…」の段（基点の :973〜:980） | 同じ報の降灰の対を 1 記録にまとめる期待（P3-VM-D-SAME-REPORT (3)）を本契約で改める |
| 同 file の P3-C9-T04 の降灰の段（基点の :236〜:245） | 速報と詳細が別の記録になる |
| 同 file の budgetState（基点の :1120〜:1133） | seed の記録の source の family が VFVO52（噴火の subject）・VFVO54（降灰の subject）で、v9 の codec の family と subject の照合に合わない。seed の family を VFVO56・VFVO55 に替え、subject の字と byte を変えない |
| 同 file の P3-C9-T01・P3-C9-T05・P4-RL-T01、reconstruction/test/volcano-unit/volcano-corpus.test.ts の P3-C9-T09、reconstruction/test/recovery/recovery-projection.test.ts の T21-2 (b) U-V の VFVO52・VFVO54 の subject の字 | P4-VCS-D-SUBJECT |
| volcano-unit.test.ts・reconstruction/test/volcano-unit/volcano-fixture.ts・reconstruction/test/shared-runtime/shared-runtime.test.ts の p3-volcano-unit-v8 | §4 の v9 |

- 既存の試験で変わるのは 5 file（新しい試験 file を入れて 6 file）。表に無い既存の試験（容量の境界の F08 ほか）が落ちたら、期待を変えずに止めて報告する。

## 6. sequences.json の改め（実装担当、同じ patch）

| expectedRef | 今 | 本契約の後 |
|---|---|---|
| expected:O01:26・:27・:28・:57・:58・:59・:60、expected:O02:37（synthetic_phase5c_plume_3000m_or_more は VFVO52） | subject `normal/volcano:eruption/<EventID>` | subject `normal/VFVO52/<EventID>`。decision・effective・notices・intents は変えない |
| expected:O01:35 | subject `normal/volcano:ashfall/506` | subject `normal/VFVO54/506`。ほかは変えない |
| expected:O01:36 | checks「同火山・対象開始12:31の詳細variant。…」 | subject・decision は変えない。checks の 1 つ目の末尾に「速報の記録（:35）は別の記録で残り、13:31 まで出る。」を足す |
| expected:O01:37 | checks「同じrevision（12:51・Serial 1・VFVO55）の訂正はInfoTypeの優先で採用し、…」 | checks の頭を「Control/DateTime（03:51:30Z）が :36（03:51:00Z）より新しいので訂正を採用し（P3-VM-AC02、InfoType の順位は使わない）、」に改める。ほかは変えない |
| expected:O01:38 | checks「…降灰の記録のうちeventIdが506と一致する記録が一つだけなので…54/55の共通系列で以後の速報・詳細の旧報を止める。…」、通知の checks「同じsubjectの未配送のintentは両channelともsupersededにする」 | 1 つ目を「火山コードの無い降灰の詳細の取消は、詳細の記録のうちeventIdが506と一致する記録が一つだけなので、桜島506の詳細を取り消す（P3-C9-CANCEL-SCOPE=Aの(2)、種類の違う速報の記録は数えない）。取消記憶（ReportDateTime+7日）は詳細の subject にだけ残り、速報の記録（:35）は変えない。警報・噴火は不変。」に改める。通知の checks は「詳細の subject の未配送の intent だけ」と改める |
| expected:O01:39 | subject `normal/volcano:ashfall/506` | 変えない |
| expected:O01:40 | unchanged/stale、effective inactive（cancelled）、checks「前段unmet取消の充足が前提。古い速報で復活0。」 | subject `normal/VFVO54/506`、unchanged/duplicate、effective active、checks「速報の記録は取り消されていない（12:52 の取消は詳細の情報単位だけ）。13:31 まで出る。再送で通知 0。」 |

- subject を改める step は 10（O01 の 9 と O02:37）、checks を改める step は 4（:36・:37・:38・:40）。他の step の字・順・時計は変えない。meta.sha256 を取り直す。sequences.json の meta.baseOid・manifestSha256 は変えない。
