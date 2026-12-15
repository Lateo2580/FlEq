# P4-VOLCANO-CANCEL-SCOPE-001 の設計の表 r0（起草）

- 起草: 2026-12-16。基点 ccb0c15a148caad3d99291fc4111864badfcf7de（main）。行番号はこの木の値。
- 出どころ: 構造的欠陥台帳 191（作業ノートの `FlEq-構造的欠陥台帳.md` の「## 191.」）。気象庁の資料では Title・EditorialOffice・Status・EventID の組が同じ一連の報が 1 つの「独立した情報単位」で（`~/research/fleq-jma-premises/sources/jma-2013-xml-guide.txt:396`〜`:398`）、取消はその情報単位の全体に効く（同 `:441`〜`:442`）。噴火速報（VFVO56）と噴火観測報（VFVO52）、降灰予報の速報（VFVO54）と詳細（VFVO55）は Title が違うので別の情報単位。降灰の速報は噴火の 5〜10 分後、詳細は 20〜30 分後に出る（同じ所の `jmbsc-denbun-datalist.txt:81`・`:83`）。
- 作者の裁定: P4-VCS-D-SCOPE=A（2026-12-16 06:57「判断事項については、すべて推奨でお願いします。」、帯の volc-191 の推奨 A「始める（報の種類が違う報は取消で消えない形）」）。P4-VCS-D-RECORD=A「種類ごとに分ける」・P4-VCS-D-ASH-PAIR=C「詳細が速報を置き換える」（2026-12-16 08:2x、AskUserQuestion）。本表の §2 の列はこの 3 件で当てた結果。
- 記号: 報の種類＝ family（VFVO52・VFVO54・VFVO55・VFVO56）。時刻は日本時間の Head/ReportDateTime、版の比べは Control/DateTime（P3-VM-AC02）。カード＝表示の部品に出る U-V の噴火・降灰の 1 件（記録 1 件がカード 1 枚。owner-runtime.ts の U-V の部品の作り方は変えない）。
- 「今の main」の列は、S1・S2 が台帳 191 の Mac mini の写しでの再現、S3 が sequences.json の今の期待、S4〜S6 は走らせていないコードの読み。

## 1. subject（P4-VCS-D-SUBJECT=A、起草案）

| 報の種類 | 今の subject | 本契約の後 |
|---|---|---|
| 噴火速報 VFVO56 | `${operation}/volcano:eruption/${EventID}` | 同じ（変えない） |
| 噴火観測報 VFVO52 | `${operation}/volcano:eruption/${EventID}`（VFVO56 と共通） | `${operation}/VFVO52/${EventID}` |
| 降灰予報（詳細）VFVO55 | `${operation}/volcano:ashfall/${火山コード}` | 同じ（変えない） |
| 降灰予報（速報）VFVO54 | `${operation}/volcano:ashfall/${火山コード}`（VFVO55 と共通） | `${operation}/VFVO54/${火山コード}` |

- 噴火の記録はどちらの種類も view.eruptions、降灰の記録はどちらの種類も view.ashfalls に入る（slice は変えない）。記録の欄の形（VolcanoEruption・VolcanoAshfall）は変えない。変わるのは subject の字と、1 つの火山・1 つの EventID に記録が最大 2 件になること。
- 取消は、自分の種類の subject の記録だけを取り消す。撤回する pending（P3-C9-REPLACEMENT）も自分の種類の subject の分だけ。
- 火山コードの無い降灰の取消（P3-C9-CANCEL-SCOPE (2)）は、同じ運用区分・同じ種類の降灰の記録のうち eventId の一致が 1 件のときだけ、その記録に結び付く。別の種類の記録は数えない（数えると速報と詳細の 2 件が一致し、結び付くはずの取消が WARN で受け取られるだけになる）。
- 同じ種類で同じ subject の報どうしの比べ（P3-VM-AC02・AC03、取消の優先）は変えない。違う種類どうしの関係は §3 だけ。
- volcano の subject の字を「/」で割って読む所は volcano-unit.ts の subjectOperation（:1399）だけ（2026-12-16 に src と tools を grep）。表示の側（display-wire.ts:779）は flash の欄で噴火と降灰を分け、subject の字を読まない。

## 2. 列（今の main と本契約の後）

| 列 | 入力（実例か合成か） | 今の main（ccb0c15a） | 本契約の後 |
|---|---|---|---|
| S1 台帳 (1) | 12:00 噴火速報 67_01_01（御嶽山 312、EventID 20140927120000_312、公開サンプル）→ 12:01 噴火観測報（**合成**: 43_01_01 の EventID を 20140927120000_312、ReportDateTime を 2014-09-27T12:00:00+09:00、Control/DateTime を 2014-09-27T03:01:00Z、火山コードを 312 に替えた）→ 12:10 噴火速報の取消 67_01_04（公開サンプル） | 12:01 で記録 1 件が観測報に置き換わり、カードは観測報の 1 枚。12:10 の取消で記録は cancelled、噴火のカードは 0 枚。取消の通知 1 件 | 12:01 で記録 2 件、カード 2 枚（速報・観測報）。観測報の通知は自分の subject の activated で、速報の pending を置き換えない。12:10 で速報の記録だけ cancelled、カードは観測報の 1 枚（12:00 の 1 日後まで）。取消の通知 1 件（速報）。観測報の pending は撤回しない |
| S2 台帳 (2) | 12:40 降灰予報（速報）66_01_02（桜島 506、公開サンプル）→ 12:51 降灰予報（詳細）66_01_03（公開サンプル）→ 12:55 速報の取消（**合成**: synthetic_VFVO55_cancel の Control/Title と Head/Title の「降灰予報（詳細）」を「降灰予報（速報）」、Control/DateTime を 2021-05-14T03:55:00Z、ReportDateTime を 2021-05-14T12:55:00+09:00 に替え、headType VFVO54 で渡す） | 12:51 で詳細が速報を置き換え、カード 1 枚。12:55 の取消で記録は cancelled、降灰のカード 0 枚（詳細の予報は 19:00 まで） | 12:51 で詳細を採り、速報の記録は §3 で置き換え（カードは replaced で外れ、詳細の 1 枚）。12:55 で速報の記録だけ cancelled。詳細のカード 1 枚が 19:00 まで残る。取消の通知 1 件（速報は 12:40 に通知したので P3-NL-AC09 (1) のとおり鳴る） |
| S3 corpus O01:35〜:40 | 12:40 速報 66_01_02 → 12:51 詳細 66_01_03 → 12:51 詳細の訂正 synthetic_VFVO55_correction → 12:52 詳細の取消 synthetic_VFVO55_cancel（2 回）→ 12:52 速報 66_01_02 の再送（公開サンプル 2 通と合成 2 通） | 12:52 の取消で記録 cancelled、カード 0 枚。速報の再送は stale | 12:52 の取消で詳細の記録だけ cancelled、カード 0 枚（速報は 12:51 に置き換え済みで出直さない。今と同じ見え方）。速報の再送は、置き換えた速報の記録と同じ版なので duplicate |
| S4 新しい噴火の速報 | 12:51 詳細 A 66_01_03 → 13:35 速報 B（**合成**: 66_01_02 の ReportDateTime・Control/DateTime・予報の期間の時刻を 55 分後へずらした）→ 13:40 速報 B の取消（**合成**: S2 の取消の時刻を 13:40・04:40:00Z に替えた） | 13:35 で B が A を置き換え、カード 1 枚（速報 B）。13:40 の取消でカード 0 枚（A の詳細は 19:00 まで） | 13:35 で記録 2 件、カード 2 枚（詳細 A、速報 B。B は A より新しいので §3 の stale に当たらない）。13:40 で B だけ cancelled、カード 1 枚（詳細 A） |
| S5 同じ報の対 | 12:51 速報（**合成**: 66_01_02 の ReportDateTime と Control/DateTime を 66_01_03 と同じにした。volcano-unit.test.ts の同じ報の試験の形）と 12:51 詳細 66_01_03 を両順で | 両順とも記録 1 件（詳細）。速報が後なら stale | 速報 → 詳細: 詳細を採り速報を置き換え、カード 1 枚（詳細）。詳細 → 速報: 速報は stale、記録も通知も作らない（今と同じ） |
| S6 結び付く相手の無い取消 | 12:51 詳細 66_01_03 だけを受けた後、S2 の速報の取消（**合成**） | 結び付く記録 1 件（詳細）を取り消す。降灰のカード 0 枚 | 同じ種類（速報）の記録が無いので、手元の記録を変えずに受け取り（unchanged/noChange、subject は空）、WARN requiredStructureMissing 1 件（P3-EF-AC13 (6) の 0 件の形）。詳細のカード 1 枚が残る |

- synthetic_VFVO55_cancel は火山コードを持たない（`<Code>` が 0 個）。S2・S3・S4・S6 の取消はどれも火山コードの無い取消で、§1 の同じ種類の eventId の一致で結び付く。
- 入力例 6 列のうち、実配信の電文だけで組める列は無い。公開サンプル（気象庁の XML サンプル zip と全 bytes が一致、manifest の jmaPublished）の対は S2・S3 の 66_01_02 → 66_01_03（EventID がどちらも 506）。噴火の同じ EventID の速報と観測報の対は corpus に無い（43_04_01・43_04_02 は実配信の VFVO52 だが、同じ EventID の VFVO56 は無い）。降灰の速報の取消は corpus に無い。
- 合成の入力は試験の file の中で既存の fixture の字から作り、fixture の file を足さない。

## 3. 降灰の速報と詳細の関係（P4-VCS-D-ASH-PAIR=C、作者裁定 2026-12-16 08:2x）

| 受けた報 | 手元の記録 | 結果 |
|---|---|---|
| 詳細の発表・訂正を採る | 同じ運用区分・同じ火山の active の速報で、Head/ReportDateTime が詳細と同じか古い | 速報の記録は事実を捨てた形（期限切れと同じ形、effective expired）になり、カードは表示の変化の理由 replaced で外れる。速報の subject の pending は撤回する（今の同じ subject の置き換えと同じ結果）。速報の側の通知は作らない。詳細の通知は今どおり |
| 同上 | 速報の Head/ReportDateTime が詳細より新しい（S4 の B の後に A の訂正が来るなど） | 速報は変えない |
| 速報の発表・訂正 | 同じ運用区分・同じ火山の active の詳細で、Head/ReportDateTime が速報と同じか新しい | unchanged/stale。記録も通知も作らない（今の同じ subject の stale と同じ） |
| 速報の取消 | どれでも | §1 のとおり速報の記録だけに効く。上の行の stale に当てない |
| 詳細の取消・期限切れ・退去 | 置き換えた速報 | 出直さない（今と同じ） |

- 表示の側の replaced の扱い（EEW・weather-current と同じ理由）は変えない。
- 置き換えた速報の記録は、ほかの inactive の記録と同じく retainUntil（ReportDateTime＋7 日）まで残り、同じ版の再送を duplicate にする。

## 4. 保存の形

- schemaVersion を p3-volcano-unit-v8 から p3-volcano-unit-v9 に上げる（subject の字が変わり、v8 の codec の subject の検査〔volcano-unit.ts:1523・:1571〕では v9 の記録を読めないため）。v8 の保存は P3-MIG-AC01 のとおり一覧に足さず、unknownSchema で読まない。配送で開発機の U-V の v8 の slot を消す（P3-MIG-AC02 (2)、作者の了承の後に統合担当が消す）。新築は P5 前（2026-10-20 裁定）。
- 記録の欄・上限（slice ごとに 128 件、保存 1 世代の byte の上限）は変えない。1 つの火山の降灰の記録が最大 2 件、1 つの EventID の噴火の記録が最大 2 件になる分、128 件に早く届く。上限の退去の順（P3-C9-CAPACITY）は変えない。

## 5. 試験の期待が変わる既存の試験（実装の前に報告する）

| file | 今の期待 | 本契約の後 | 理由 |
|---|---|---|---|
| reconstruction/test/volcano-unit/volcano-unit.test.ts の「降灰: 同じ時刻・同じ InfoType の VFVO54…」の段（基点の :973〜:980） | 両順とも ashfalls の family が ["VFVO55"] | 速報 → 詳細の順は記録 2 件（置き換えた速報と詳細）。詳細 → 速報の順は今のまま（stale、記録 1 件）。verdict は今のまま | 同じ報の対を 1 記録にまとめる P3-VM-D-SAME-REPORT (3) を、記録を分けて §3 で置き換える形に改める |
| 同 file の P3-C9-T04 の ashfalls[0] を詳細と読む所（基点の :236〜:245） | ashfalls[0] が詳細 | 詳細は subject で引く。同じ時刻の速報は今どおり stale | 同上 |
| 同 file・volcano-corpus.test.ts・recovery-projection.test.ts の VFVO52・VFVO54 の subject の字 | `volcano:eruption/`・`volcano:ashfall/` | §1 の字 | P4-VCS-D-SUBJECT |
| volcano-unit.test.ts・volcano-fixture.ts・shared-runtime.test.ts の p3-volcano-unit-v8 | v8 | v9 | §4 |

## 6. sequences.json の改め（実装担当、同じ patch）

| expectedRef | 今 | 本契約の後 |
|---|---|---|
| expected:O01:26・:27・:28・:57・:58・:59・:60、expected:O02:37（synthetic_phase5c_plume_3000m_or_more は VFVO52） | subject `normal/volcano:eruption/<EventID>` | subject `normal/VFVO52/<EventID>`。decision・effective・notices・intents は変えない |
| expected:O01:35 | subject `normal/volcano:ashfall/506` | subject `normal/VFVO54/506`。ほかは変えない |
| expected:O01:36〜:39 | subject `normal/volcano:ashfall/506` | 変えない（:36 の受信の decisions の先頭は詳細の subject。速報の置き換えの decision は先頭に来ない） |
| expected:O01:40 | unchanged/stale、effective inactive（cancelled）、checks「前段unmet取消の充足が前提。古い速報で復活0。」 | subject `normal/VFVO54/506`、unchanged/duplicate、effective inactive（cause expired）、checks「12:51 の詳細で置き換えた速報の記録と同じ版。カードは出ない。再送で通知 0。」 |

- 他の step の字・順・時計は変えない。meta.sha256 を取り直す。sequences.json の meta.baseOid・manifestSha256 は変えない。effective の cause の expired は check-sequences.mjs が受ける値（released・cancelled・noActiveItems・expired）。
