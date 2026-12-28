# P0 corpus manifest

作成: `node reconstruction/tools/corpus/check-manifest.mjs --emit-skeleton` の標準出力から各行を目視分類し固定（未確認雛形は検査不合格）。このオプションがないと全件のpath・byte・hashを手転記する必要がある。別builder・依存追加なし。検査: `node reconstruction/tools/corpus/check-manifest.mjs`。
形式判断 A/B: A=`{meta, fixtures: CorpusFixture[]}`（推奨・採用案）、B=別途meta格納規約を裁定。基準OIDは`46ea274fc216475f003647cc3d6626d2f52ef9d3`。自己hashは先頭meta.sha256の64文字だけをASCIIの0に置換したUTF-8全bytesのSHA-256（改行・空白も対象）。編集後は同規則で再固定する。検査は通常のファイル全体hashも別に出す。生bytesの自己hash埋込みは循環する。FieldChangeはA=既存replayの`{field,from,to}`（推奨・採用案、構造変更は説明文字列）、B=未定義の型を次契約で裁定。
本数は manifest.json の行を数える（道具と文書に数を書かない、P4-CONTRACT-UPKEEP-001）。足した記録（2026-12-24 P4-QUAKE-RECORD-001 の発注前（Q-QR-SAMPLE）で、同じ番号の市町村が 2 つある震度の報の入力として、気象庁サンプルの 2009-08-11 の駿河湾の地震の 1 本 32-35_07_06_240613_VXSE53（jmaxml_20260917_Samples.zip の同名ファイルの写しと jmaxml_20261118_Samples.zip の同名ファイルに全 bytes 一致、confirmedOriginal、publicApproved）を追加。2026-11-22 P4-TSUNAMI-MULTI-EVENT-001 の発注前（Q-TME-FIXTURES）で、津波の EventID の並びの報を流す corpus 履歴の入力として、気象庁サンプルの 2015-11-14 の列の 4 本 38-39_02_01_250206_VTSE41・38-39_02_03_250206_VTSE51・38-39_02_04_250206_VTSE41・38-39_02_05_250206_VTSE51（既存の 38-39_02_02 と同じ列、jmaxml_20260917_Samples.zip の同名ファイルの写しと全 bytes 一致、confirmedOriginal、publicApproved）を追加。2026-11-17 P3-SEQ-O10-O06-001 で、C22 の帳簿の群 4（O04:3・5〜8）の入力として合成5本 synthetic_VPWS50_national_0907_1300・synthetic_VPWW55_matsue_0907_1301・synthetic_VPWW57_kyoto_0907_1301・synthetic_VPWS50_national_training_0907_1301・synthetic_VPWS50_national_0907_1302（15_18_01_250630_VPWS50・15_17_01_251222_VPWW55・15_16_02_251222_VPWW57 の官署と区域のまま Control/DateTime・Head/ReportDateTime・Head/TargetDateTime を移し、訓練の 1 本だけ Control/Status を訓練にした、synthetic）を追加。2026-11-13 P3-WEATHER-OTHER-OFFICE-001 で、C22 の帳簿の O03:7（06:50 の全国 VPWS50 base）・O03:9（06:52 の京都 VPWW57 の partial）の入力として合成2本 synthetic_VPWS50_fukui_base（15_18_01_250630_VPWS50 の福井の区域の Item を 18_00_01_260830_VPWW55_fukui_L5 から写し、Control/DateTime・Head/ReportDateTime・Head/TargetDateTime を移した、synthetic）・synthetic_VPWW57_kyoto_partial（15_16_02_251222_VPWW57 の Control/DateTime・Head/ReportDateTime・Head/TargetDateTime だけを移した、synthetic）を追加。2026-11-13 P3-TIMESERIES-NEWER-EMPTY-001 で、C22 の帳簿の O02:3（VPWP50 の active の後の有効 period 0 の newer）の入力として合成1本 synthetic_VPWP50_newer_empty（81_02_01_260605_VPWP50_high_severity から Control/DateTime・Head/ReportDateTime を進め、見出しを空にし、TimeSeriesInfo を取り除いた、synthetic）を追加。2026-11-13 P3-EEW-SAME-CORRECTION-001 で、C22 の帳簿の O01:4・O01:11（EEW の同じ版の訂正）の入力として合成2本 synthetic_VXSE43_same_version_correction・synthetic_VXSE45_same_version_correction（37_01_02・77_01_26 の 240613 から InfoType だけを発表→訂正に替えた、synthetic）を追加。2026-10-21 K7 発注 2b の配送で、取消の採用を確かめる合成の取消2本 synthetic_VPTW60_cancel_newer・synthetic_VPOA50_JPTK_cancel_newer（Control/DateTime を元の報より後にした取消、synthetic）を追加。2026-10-21 K7 発注 2a の前に VXSE45 の気象庁サンプル3本 77_01_03・77_01_04・77_01_05（240613、Serial 3〜5、jmaxml_20260917_Samples.zip の同名ファイルと全 bytes 一致、confirmedOriginal、publicApproved）を追加。2026-10-13 作者裁定で、気象庁サンプル jmaxml_20260917_Samples.zip と全 bytes 一致する129本を distribution=publicApproved にした。うち来歴未確認の125本は kind=jmaPublished・byteIdentical・confirmedOriginal に確定し（VXKO50 13本と VXSU50 1本は zip の中の名前が VXKOii・VXSUii で fixture と違う）、台風3本 10_05_02・10_05_03・10_05_04 と WeatherCW VPWW56 1本は来歴を変えず distribution だけ直した（原本確認154・未確認42、publicApproved 146・unconfirmed 162）。2026-10-13 C14 発注前点検で台風の気象庁サンプル3本 10_05_02・10_05_03・10_05_04（200826 VPTW60、jmaxml_20260917_Samples.zip の同名ファイルと全 bytes 一致、confirmedOriginal、distribution は unconfirmed のまま）と合成3本 synthetic_VPTA50_TC2606_zero・synthetic_VPTA50_TC2606_noarea（76_01_03_260602_VPTA50 から派生）・synthetic_VPTW60_TC2606_lowering（synthetic_VPTW60_TC2606 から派生）を追加し、合成109・原本確認29。2026-10-12 C13 発注前点検で竜巻の合成4本 synthetic_VPHW50_tokyo_pair・synthetic_VPHW50_tokyo_cancel・synthetic_VPHW50_tokyo_release・synthetic_VPHW50_tokyo_empty（19_04_01_140425_VPHW51 から派生）を追加し、合成106。2026-10-10 C12 発注前点検で速報の合成3本 synthetic_VPOA50_JPTK_cancel・synthetic_VPBS50_KJPTK_correction・synthetic_VPBS50_KJPTK_cancel を追加し、合成102。2026-10-10 C11 発注前点検で洪水の合成2本 synthetic_VXKO50_code31_correction・synthetic_VXKO50_all_unknown と dmdata 原本照合2本 16_00_01_260603_VXKO70_kozagawa_l5・16_00_02_260603_VXKO70_kozagawa_overflow（2026-06-03 の telegram.weather Archive の member と全 bytes 一致、利用規約14項1号で publicApproved）を追加し、合成99・原本確認26。2026-10-10 C10 発注前点検で土砂の合成2本 synthetic_VPWW56_correction・synthetic_VPWW56_cancel と dmdata 原本照合1本 18_00_01_260603_VPWW56_kagawa_release（2026-06-03 の telegram.weather Archive の member と全 bytes 一致、利用規約14項1号で publicApproved）を追加し、合成97・原本確認24。2026-10-09 EEW 来歴の訂正: 公開 repo の EEW XML 12 本に dmdata 受信物はない。気象庁サンプル 7 本（36_01_10・37_01_01/02/03・77_01_01・77_01_26・77_01_33 の各 240613）は https://xml.kishou.go.jp/jmaxml_20260917_Samples.zip の同名ファイルと全 bytes 一致で、kind=jmaPublished・byteIdentical・confirmedOriginal に直した。自作 3 本（77_01_30・77_02_01・77_02_02 の各 260101）は generated・synthetic に直した（原本確認+7・派生確認-3・合成+2・未確認-6。以降の「合成」「派生」の数は昇格時点の記録）。2026-10-09 C9 発注前点検で火山の合成6本 synthetic_VFVO50/55/56_* を追加し合成93。2026-10-09 C8 発注前点検で南海トラフの合成4本 synthetic_VYSE50/51_* を追加し合成87。2026-10-09 C6 発注前点検で津波 E01 の template の合成6本 synthetic_VTSE41_e01_* を追加。2026-10-09 C7 発注前点検で地震の合成4本 synthetic_VXSE53_* を追加。2026-10-08 C5 発注前点検で津波の合成8本 synthetic_VTSE41/51/52 を追加。以下は 2026-09-16 昇格の時点の内訳:  `promotion-2026-09-16.md`、新規3・既存5の来歴確定）。原本確認16（熊本8、WeatherCW VPWW56 1、dmdata 原本照合7: 福井VPWW55 06:51・11:40 既存＋20:04 新規、桜島VFVO52 発表・訂正 新規、VPTA50 TC2606 serial 41・87 既存。P-4 の3本は同日夕に本文3 reqで一致）・派生確認6（昇格時点。うち EEW 3本は上の訂正で気象庁サンプルの原本へ移した）・合成65（昇格時点。うち 77_01_33 は上の訂正で気象庁サンプルの原本へ移した）・未確認173（2026-09-12 の181＝取得元/hash不足156、Phase6B原本hashなし12、親原本不明コピー1、REST本文hashなし1、REST整形履歴なし4、checkpoint来歴不足6、Pi改変前hashなし1 から福井2・VPTA50 2・EEW4を来歴確定で除いた）。distributionは publicApproved 146（気象・火山7本は利用規約14項1号、2026-09-16 裁定 R8 P-3 A・P-4 A。土砂の kagawa_release 1本と洪水の kozagawa 2本は同じ14項1号で 2026-10-10 に追加。気象庁公開サンプルEEW 7本は dmdata 受信物でなく15項の対象外、2026-10-09 夜ご主人裁定。気象庁サンプル zip と全 bytes 一致する他の129本は同じ根拠で 2026-10-13 ご主人裁定）／unconfirmed 162（EEW 12本に dmdata 受信物はない。他は個別根拠未確認）。公開mainへの配置承認は上記146本だけで、他は既存fixtureの所在台帳だ。 改変欄の再確認: 追記2行（Pi手順1・WeatherCW親hash1）、edited→unknownの降格4行（operational-v1/v2と各anonymized版）。4行は元からsourceStrength=unconfirmedのため強度別件数は不変、modification.kindはbyteIdentical16・edited7・synthetic65・unknown172（2026-09-16 夕）。
仮分類再導出: 官署名あり182・synthetic命名46・官署名○○の洪水7・WeatherCW抽出断片1。「182/47/7」の47は合成46と断片1を混ぜるため区別。官署あり群のVPWP50人工8と不正日時1も合成へ移し、最終XMLは原本9・派生2・合成55・未確認170（2026-09-12）→ 原本16・派生5・合成56・未確認162（2026-09-16 夕、P-4 反映後）。実在官署名では原本へ昇格しない。
JSONはcheckpoint9・restResponse4・expectedValues6・provenance2。判断 A/B: writer-outputはA=checkpoint（復元入力を優先、推奨・採用案）/B=expectedValues。旧hub出力はexpectedValuesだが独立oracleには使わない。replay日時変更はA=局所派生確認（親の配信原本性は未確認、推奨・採用案）/B=全てunconfirmed。コピーは親未確認ゆえbyteIdenticalにしない。外部corpus再取得・新規期待値・系列step・fixture追加なし。
対応規則: 以下は系列の材料割当であり系列合格ではない。全telegramXmlはO02、全checkpointはO07、REST応答は型に対応するO01/O03/O07、expectedValues/provenanceは本文の参照fixture・familyに対応するO02/O07/O09/O11の根拠に割り当てる（未対応なし）。日時nullは不存在または複数報で一意でないことをtransport.evidenceに記録。head.testは捏造せず、Control.Statusとreplay起源を分離。
route/familyはspec §4.3を適用（通常はheadType別family）。21route: eew=VXSE43/44/45、earthquake=VXSE51/52/53/61、lgObservation=VXSE62、seismicText=VXSE56/60・VZSE40、tsunami=VTSE41/51/52（51/52独立）、nankaiTrough=VYSE50/51/52/60、volcano=VFVO50/51・VFSVii(alert)/52/56(eruption)/53/54/55(ashfall)/60・VZVO40(短命)、weather=VPWS50・VPWW55–61（56独立）、weatherWarningTimeseries=VPWP50、briefing=VPBS50、legacyCounterpart=VPOA50・VPNO50、tornado=VPHW50/51、earlyWeather=VPAW51、climateInfo=VPZI50・VPCI50、weatherExplanation=VPCJ51・VPZJ51・VPFJ51・VMCJ53–55、heatAlert=VPFT50、typhoonAnalysis=VPTW60/61/62、typhoonProbability=VPTA50、floodForecast=VXKO50・VXSU50。ignoreは対象XMLなし、rawは未対応/不正の診断候補（WeatherCW断片を完全電文として受理しない）。
| 系列 | fixture選択・route/family対応・未充足条件 |
|---|---|
| O01 | eew・earthquake・volcano三slice・floodForecastのXML、RESTのVTSE41/VFVO50/54/55。発表/訂正/取消の個片はあるが、同一subject/revisionの完全履歴・重複/遅着stepは未作成。2026-09-16: 桜島VFVO52 原本2報で同Serial・新ReportDateTime訂正→重複→遅着のケース（O01:56〜60）を追加。同時刻訂正・取消はunmetのまま。 |
| O02 | 全XMLの正常・empty・unknown・不正判別。`synthetic_*`、`81_*VPWP50*`、`76_*VPTA50*`、WeatherCW断片を含む。JSON期待値6本は対象familyの根拠、provenance2本は由来根拠。現状の個片を全familyの境界充足としない。 |
| O03 | weatherのVPWS50/VPWW系＋legacyCounterpartのVPNO50、`phase6b_*` VPOA50→VPBS50と`replay/*`。code00は2026-09-16に福井20:04原本でO03:14を充足。所有現象/対応取消履歴のstep未作成。2026-11-13 P3-WEATHER-OTHER-OFFICE-001 で O03:7・9 を合成で充足（全国 base は福井の区域を福井 L5 から写した 2019 の全国報、京都は 2020 の京都の報の時刻を移したもの）。 |
| O04 | `vpws50-stale-lock/pi-stale-lock-state.json`＋VPWS50/VPWW*（weather）。既存README・`test/engine/messages/vpws50-stale-lock-recovery.test.ts`を根拠参照。8日前状態からの採否・官署/運用区分交差stepが不足。 |
| O05 | VTSE51/52 XML（tsunamiObservation各family）、特に`32-39_11_10_250206_VTSE51.xml`・`61_11_01_250206_VTSE52.xml`。station identityの根拠だけ。同revision分割・順序交換・同station訂正は不足。 |
| O06 | weatherのVPWS50/VPWW*、`vpws50-stale-lock/*`、`standby-persistence/*`。全国履歴2/partial8の境界・連続取消を結んだ履歴なし。 |
| O07 | 全checkpoint9本（standby-persistence8＋Pi状態1）、対応XMLとREST応答。v1/v2旧築migrationの材料であり新築checkpoint形式ではない。save/restart後の訂正・取消・unknownと通知期限の系列なし。 |
| O08 | 全XMLの対象/報告日時、特にVPFT50(heatAlert)、VFVO53(ashfall batch)、VPOA50/VPBS50(相関)。時計逆行・大幅補正・期限横断・入力停止のstepなし。 |
| O09 | 全XMLをbyteLengthで比較（VPWP50/VPTA50の大規模入力）、VXSE43/44/45・VTSE41優先割込み。`*capacity-expectations.json`は旧上限の参考のみ。最大XML・encode競合・burst・personal有効の時刻/実paint記録なし。 |
| O10 | 全checkpointと対応XML/REST（保存対象各family）。disk full/write遅延/rename前後kill/ack喪失/通知・export・stdout失敗の故障注入stepは全て未作成。 |
| O11 | `phase6b-legacy-card-production.json`(briefing)、`vpwp50-forecast-expectations.json`、`typhoon-probability-card/expectations.json`と対応XML、EEW/津波。SSE切断/slow client/更新合流/metadata churn/割込みのstep・新築期待値なし。 |
不足「正常」: 個片はあるが全21routeの原本確認が不足しignore対象は0本。REST取得見込み=VPWW53/54等のignore候補や各対応typeの発表報、契約・提供期間内の少数採取。公開許可と原本hashを同時に記録する（取得可能性は未実査の計画上の見立て）。
不足「訂正」: VFVO52/VFVO56と人工VXKO50には訂正片があるが全familyの同revision訂正連鎖なし。原本1例あり（2026-09-16、桜島VFVO52 同Serial・新ReportDateTime訂正。同時刻訂正ではない）。REST見込み=VXSE系/VFVO系/VXKO50等で訂正が発表された事例。未発生の組合せはsynthetic、原本確認とは分離。
不足「取消」: VXSE/VTSE/VFVO取消・人工VPWP50等の個片はあるが全familyの連続取消/重複/遅着系列なし。REST見込み=同EventIDの取消発表事例（VXSE51/52/53・VFVO52/56等）。遅着順序と重複はsyntheticなreplay操作で補う。
不足「解除」: VTSE41解除、VPNO50切替、VPTA50全ゼロ等はあるが区域別降格後の古報非復活系列なし。原本1例あり（2026-09-16、福井VPWW55 20:04 code00×16）。REST見込み=津波解除VTSE41、VPNO50区域解除、VXKO50解除、VPTA50消滅の前後報。制御した遅着はsynthetic。
不足「empty」: VPBS50/VPFT50人工空はあるがVPWP50/VPTA50 newer gate-onlyと全familyの明示空の期待判別なし。REST見込み=有効発表として空になる対象typeの観測事例があれば採取。欠落/空の意図的組合せはsyntheticで補い、合法性を別途公式仕様と照合。
不足「unknown」: 特殊震度/深さ/Magnitude・VPWP50未知コード等の個片はあるが洪水全unknown・復元直後unknown・運用区分交差系列なし。REST見込み=VXKO50水位不明やVXSE系未入電を含む事例。未観測形・矛盾入力はsynthetic。
不足「不正」: invalid-report-datetime・Head欠落はあるが壊れたXML/encode、必須運用区分欠落・矛盾・不正値の網羅なし。RESTで合法原本としての取得は見込まず、破損と拒否境界はsyntheticでしか制御できない。
不足「上限境界」: 大きい実XMLと旧容量期待JSONはあるが新築のbytes/node/depth/属性/text・履歴2/8・queue・SSE上限の直前/一致/+1系列なし。REST見込み=VPWP50/VPTA50の大規模正常報は参考負荷。厳密な閾値入力と故障/時計/SSE操作はsynthetic。取得も追加も次段の作者裁定待ち。

系列起草: `sequences.json` は O01〜O11 の `steps` と、`expectedRef` で結ぶ `expectations`。各stepのfield集合・順序・nullableはspec §9.5どおり。
形式 A/B: A=`{meta,sequences,expectations,unresolvedQuestions}`（推奨・採用）、B=別file分割。自己hashはmanifestと同規約、baseOidは本契約`3669dfd6a`、参照manifestは`meta.manifestSha256`で固定（manifestの来歴baseとは別）。
期待値型 A/B: A=Step/Effectiveの部分射影＋subjectsの入力revision tuple・intents・input・checks（根拠は step の expectationBasis だけ）（推奨・採用）、B=未定義ExpectedDecision/EvidenceRefを先に全面設計。型と各fieldの必要理由はmetaに記載。
比較: `checks`にcurrent/watermark/tombstone/履歴/副作用/性能条件、`input`に制御操作または必要入力形とREST見込み/syntheticを記す。nullは非適用かQ-*未決で、未決を一致と数えない。
時計: 全値は合成epoch ms。原XML日時は変更せず、独立ケースのrestartで初期時計/stateを固定。旧checkpointはsavedAt、Pi stale-lockは8日差。replay起源とControl.Statusを分離しhead.testを捏造しない。
unmet（系列別）: O01=14、O02=12、O03=3、O04=5、O05=12、O06=24、O07=1、O08=4、O09=57、O10=0、O11=5（計137、2026-09-16。起草時は O03=4・計138）。fixtureId=nullと`unmet:Oxx:n`で明示、依存する後続stepも条件付き。O05の分割/順序交換はsynthetic待ち。
検査 A/B: A=別`check-sequences.mjs`（推奨・採用）、B=既存checkerへ一体化。別fileがないと来歴と系列受入の検査が混在するため分離し、既存hash関数/定数はexportして再利用。追加検査はP0受入条件と参照・型・時計の契約境界だけ。
実行: `node reconstruction/tools/corpus/check-manifest.mjs` と `node reconstruction/tools/corpus/check-sequences.mjs`。後者も前者を実行する。build/vitest=N/A（契約対象外）。検査PASSは意味oracle/故障注入/実paintの実行PASSではない。
未決: 末尾unresolvedQuestionsの11件にowner/blocks/resolveBy。fixture追加・REST取得・manifest更新なし。2026-09-14「すべてA」は作業の3分岐への裁定。Q5-a・Q5-b・Q7はspec §15.1どおり未裁定（owner user、期限P4着手前）で、裁定依存の期待はnullとQ-NOTICE等で区別する。

## P1 parser boundary contract

作成: `reconstruction/contracts/p1-parser-boundary.json` はspec §14.1の全fieldを持ち、`fixtureIds`でmanifestの全件、`sequenceIds`と`expectedRef`でO02/O09およびO01の運用区分stepを参照する。`expectedRef`先のdecisionがnullなら合格値に数えない。保存単位は実装しないため`persistenceUnits: []`とし、全`I-U-*`は運用区分の下流伝播先としてのみ`integrationContractIds`に列挙する。

型判断 A/B: A=`p1-parser-boundary.types.ts`へ依存なしのTypeScript型として分離（推奨・暫定採用）、B=JSON内文字列。Aがないと実装側が`Operation`・取得起源・三判定源のpresence・拒否reasonをコンパイル時に参照できない。自己hashはmanifestと同規約で、参照したmanifest/sequencesの`meta.sha256`も固定する。

検査: `node reconstruction/contracts/check-contract.mjs`。このcheckerがないと§14.1必須field・全fixture参照・sequence/expectedRef実在・null decision除外・未決owner/resolveBy・自己hashの破損をP0完了前に検出できない。hash関数・規約・zero hashは`check-manifest.mjs`からexportを再利用し、複製しない。build/vitestは契約起草ではN/A、P1実装完了時は`npm run build`と`npm test`を必須とする。

未決: Q-OPは合法なStatus非提供形式、Q-ENUMは非operation拒否とunavailable、Q-LIMITはXML構造上限だけをowner/blocks/resolveBy付きで残す。operation reason四種、8 MiBのWS/REST入力、展開後10 MiB、Q-NOTICE-Q7の2026-09-14裁定（spec §11全行）は契約側で閉じた。manifest/sequences自体は変更しない。

### 2026-09-15 独立レビュー反映（上記P1記述の更新）

D01は型分離Aを裁定済み（2026-09-15 ご主人）。D03はA=起草来歴`meta.draftedFromOid`と実装開始`contract.baseOid`を分離（推奨・暫定採用）、B=空契約を先にlandする2段commit。来歴と開始条件の混同を防ぐため分離し、`unassigned`はWARN付き起草PASS・実装着手不可。main掲載後、統合担当が契約を含むOIDを発注commitで設定し自己hashを再固定する。実装checkoutは指定OIDに固定し、発注OIDは委譲文で受け取る（別資材のJSONは作らない。checkerはcheckout内のJSONしか読まないため）。checkerは`P1_BASE_OID=<oid>`（未設定なら`contract.baseOid`）を入力口とし、OID指定時に`git cat-file -e <oid>:reconstruction/contracts/p1-parser-boundary.json`で存在を検証する。引数でなく環境変数なのはimport先`check-manifest.mjs`がargvを所有するため。見出し行の参照は本文として許す（空行・罫線・コードフェンスは拒否）。前回D02（sequencesの16参照+1）はbase汚染の誤診断につき不採用。

hashは先頭`meta.draftedFromOid`に続く`meta.sha256`の64文字だけをASCII 0に置換して全UTF-8 bytesを計算する。`sha256`・`zeroHash`・`hashConvention`は既存`check-manifest.mjs`のexportを使う。manifest/sequencesの自己hashを参照し直す。field集合は検査するが一般fieldの順序は強制しない。

保存単位を扱わないため`integrationContractIds: []`へ更新し、伝播先は`operationContract.propagation`に保持する。展開失敗等は診断の`undetermined`と観測済みsourceだけを記録する。未判定を表せないと壊れたXMLへ架空の区分を補うため、この診断状態が必要だ。四source状態は維持する。

新築検証はrepo rootで`./node_modules/.bin/tsc --project reconstruction/tsconfig.json`と`./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts`。P1実装が両設定を作り、新築src/testを対象にし、出力を`reconstruction/dist/`へ隔離する。rootのcleanを呼ばず旧distを削除・上書きしない。今回の起草検査は従来の3つのnode checkerのみ、build/vitest=N/A。

七区間は§9.4の名前付きdurationMsとしてP1-AC14/P1-T07に対応し、最大VPWS50のenvelope・194period VPWP50・特殊値VXSE53を計測する。T0〜T6実paint時刻とは別。未実行はnullと理由を記録する。Q-OP期限は②のB03/B04境界契約前へ戻し、先行可能な独立作業をblocks欄へ明記した。Q-NOTICE-Q7の採否は閉じ、training/test通知・訓練音の具体条件はP2通知契約へ引き継ぐ。

### Q-LIMIT 計測（2026-09-16、P1 契約 requiredEvidence の 1 点目）

manifest の telegramXml 236 本を Python `xml.etree` で走査した最大値。parse 失敗 0。byteLength 4,567,490（`15_18_01_250630_VPWS50`）、node 数 155,247（同 VPWS50）、depth 12（`10_04_03_170913_VPTW60`）、1 node の属性数 5（`81_01_01_260129_VPWP50`）、属性値 36 文字（`32-35_01_03_240613_VXSE53`）、text 3,852 文字（`66_01_01_210517_VFVO53`）。node 数の上位 5 は VPWS50 が独占する。開始上限候補は最大正常 fixture に 2 倍の余裕を置いた node 320,000・depth 24・属性 16・属性値 256・text 16,384 を起点に P1-T05 で決める（この値は候補であり採用値ではない）。再計測は同じ走査（要素数・最大深さ・最大属性数・最長属性値・最長 text）を行えば足りる。

### Q-OP 根拠（2026-09-16、P1 契約 requiredEvidence の 1 点目）

Control.Status が形式上 notProvided になる合法入力は、WS `data` の `format` が `a/n` または `binary` の電文。dmdata WebSocket v2 仕様は `xmlReport` を「format が xml か json のときに含む」と定めるので、これらの電文では `xmlReport.control.status` も本文の `Control/Status` も存在せず、`head.test` だけが残る（三判定源のうち 1 源のみ）。FlEq が購読する区分では telegram.earthquake に WEPA60（a/n）・IXAC41（binary）、telegram.weather に WTJPii（a/n）が該当する（dmdata 電文データ一覧、2026-09-16 取得。telegram.volcano・eew.* は XML のみ）。既存型 `WsDataMessage.format` は `"xml" | "a/n" | "binary" | "json" | null` で、この形式を既に受ける。corpus 側の実例: telegramXml 236 本のうち `Control/Status` 欠落は 0、`Control` 自体の欠落は WeatherCW 抽出断片 1 本のみ（既知の断片、合法電文ではない）。Status 値の分布は 通常 223・訓練 5・試験 7。a/n・binary の実受信例は未取得で、必要なら REST 取得計画の probe で WTJPii の 1 ページを確認する（これも作者裁定後）。

### Q-OP 三判定源 matrix と必須 field 表（2026-09-16、P1 契約 requiredEvidence の 2 点目）

出典は dmdata docs `reference/api/v2/websocket/`（type="data" の field 表）と `reference/api/v2/socket.start/`（2026-09-16 取得）、電文一覧 `docs/telegrams/`。FlEq の socket.start は `classifications`・`test`・`appName`・`formatMode:"raw"` だけを送り `formats` を指定しない（`src/dmdata/rest-client.ts:528-533`）ので、契約区分に a/n・binary の型があればそのまま届く。対象は telegram.earthquake の WEPA60（a/n）・IXAC41（binary）、telegram.weather の WTJPii（a/n、ii=21〜26 定時・31〜36 臨時）。telegram.volcano・eew.forecast・eew.warning は XML のみ。

仕様の硬い 2 文（原文）: head.test は「訓練・試験等のテスト電文かどうか。**注意：XML以外は常にfalse**」。socket.start の test は「**注意：XML電文以外のテスト配信は no 時も配信されます。本文中を参照するようにしてください。**」。つまり a/n・binary では head.test が定数 false で、テスト電文の判別は本文形式ごとの内部表記にしか無い。

必須 field 表（type="data"。「いつも」は仕様の必須、「内容による」は仕様の任意）:

| field | xml | json | a/n | binary | 備考 |
|---|---|---|---|---|---|
| type／version／classification／id／passing | いつも | いつも | いつも | いつも | 共通 envelope |
| head.type／author／time／designation | いつも | いつも | いつも | いつも | designation は通常 null |
| head.target | 内容による | 内容による | 内容による | 内容による | 対象観測地点コード |
| head.test | いつも（実値） | いつも（実値） | いつも（**常に false**） | いつも（**常に false**） | XML 以外は定数 |
| head.xml | 内容による（true） | 内容による | 内容による（false／無し） | 内容による（false／無し） | |
| xmlReport.control.status（envelope Status） | あり | あり | **無し** | **無し** | 「format=xml または json 時」のみ |
| xmlReport.head.* | あり | あり | 無し | 無し | 同上 |
| 本文 Control/Status | あり（full parse） | JSON 変換版の control.status | **無し**（XML ではない） | **無し** | |
| format／compression／encoding／body | いつも | いつも（compression null・utf-8） | いつも | いつも | |

三判定源 matrix（`OperationEvidence` の sourceState で表す）:

| format | headTest | envelopeStatus | controlStatus | 帰結 |
|---|---|---|---|---|
| xml | provided（実値） | provided | provided | 三源を正規化して一致なら resolved、不一致は operationMismatch、欠落は operationMissing、不正値は operationInvalid |
| json | provided | provided | provided（JSON 内 control.status） | FlEq は `formatMode:"raw"` なので受けない。契約の対象外（xml と同じ扱いにするかは B03 で決める） |
| a/n | provided だが定数 false | notProvided | notProvided | 実値を持つ源が 0。**notProvided を normal の根拠にしない**規則により resolved にできない → operationAmbiguous（三源の存在状態を診断に残す）。format 境界で先に「XML でない」として拒否するなら、その reason は Q-ENUM 側で定める |
| binary | 同上 | notProvided | notProvided | 同上 |

Control.Status が形式上 notProvided になる合法入力は a/n・binary の 2 形式で、どちらも head.test が仕様上の定数なので「head.test だけで normal と判定する」経路を作らないことが B03/B04 の受入条件になる。テスト電文が test=no でも届く以上、a/n・binary を normal として業務 state に流す実装は訓練電文を本番表示する経路になる。実受信例（WEPA60・WTJPii）は未取得で、operationAmbiguous fixture は REST 取得計画の別段階（WTJPii 1 ページ、作者裁定後）で採るか synthetic で作る。json は FlEq の運用外なので fixture を作らない。

## P1 実装（2026-09-16 夜、配送）

`reconstruction/src/`（B01 `contracts-revision/operation.ts`・B03 `ingress/ingress.ts`・B04 `decode-material/decode-material.ts`・B05 型境界 `mailbox/parser-boundary.ts`）と `reconstruction/test/parser-boundary/`（P1-T01〜T07 のテスト、計測 helper `evidence.mjs`、報告生成 `report.mjs`）。発注 OID `0f2fe89f`、実装ヘルツ Terra high、独立レビュー Astra high（NO-GO 12 件 → 修正 → 再判定）。メモリの中の診断の記録と classifyMaterial は P4-DECODE-PATH-001 が消した。

- 公開口 5 つ: `resolveOperation`・`decodeMaterial`・`ingestXmlData`（B03 入口。WS frame／REST 本文／replay 生 XML を `ParserMailboxItem` へ）・`parserLimits`・`parserMailboxLimits`。契約型 `ParserMailboxItem` に `headType`（dmdata envelope の電文種別。JMA XML 本文には無い）と `encoding`／`compression`（B03 が許可値で検証して載せる。`encodedBody` は無加工 bytes で B04 は先頭 bytes から形式を推測しない）を追加。実装側が一度採った「encodedBody 先頭の内部 3 byte ヘッダ」は生本文と識別できず（レビュー再現）、型で運ぶ形に改めた
- 閉じた未決: Q-OP（B03 は format xml のみ通す、a/n・binary は `formatUnsupported`）、Q-LIMIT（採用値 = 要素 320,000・depth 24・属性 16・属性値 256・text 16,384）、Q-ENUM の parser 拒否 reason 10 種。Unit reducer の unavailable reason は P2-SHARED-RUNTIME-001 の Q-ENUM と分野ごとの契約で閉じた
- ゲート: `./node_modules/.bin/tsc --project reconstruction/tsconfig.json`／`./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts`／3 checker（`P1_BASE_OID` は契約の `baseOid` に固定済みなので不要）。CI の `reconstruction` suite で常時実行
- 七区間の実測（開発機 M4、VPWS50 4,567,490 byte・要素 155,247）: full XML parse 約 231ms、metadata＋特殊値 約 37ms、MessageChannel 転送（tree を含む結果）約 212ms。VPWP50（2,268,084 byte）は parse 約 105ms・転送 約 71ms。parse worker 分割の判断材料（契約 outOfScope「parse worker split B」）。記録は作業ノート（repo 外）へ
- 報告生成: `node reconstruction/test/parser-boundary/report.mjs <出力先>`（vitest は書き込まない）

## 根拠参照のアンカー（2026-09-16）

sequences.json の `expectationBasis` と P1 契約の `evidenceRefs`・`contractTypeRef`・`referenceIds` にある行参照は `<path>:<line> «<anchor>»` の形にする。anchor は引用行を trim した全文の sha256 先頭 16 hex。checker（`check-manifest.mjs` の `citedLine`、check-sequences／check-contract が共用）は行番号の範囲と本文性に加えて、**anchor が引用行に一致し、かつ同じファイルの他の行に一致しないこと**を検査する。行が移動すれば「matches line N (must match only line M)」で移動先を示し、引用行の文言が変われば「cited line changed (current anchor «…»)」で新しい anchor を示して FAIL する。同一内容の行が複数ある箇所（JSON の `{`、`},` だけの行）は引用にならないので、最寄りの一意な本文行へ寄せた（10 参照）。これがないと、spec に行を足したとき参照が別の本文行へずれても黙って通っていた（2026-09-15 までは「spec に行を足さない」運用で回避）。spec を編集したら checker を再実行し、移動した参照は示された行番号へ、文言を変えた行は示された anchor へ直す。初版（先頭 16 文字）は Astra high 独立レビューで「同じ書き出しの隣接行と衝突する・行後半の変更を検出しない」と NO-GO になり、hash と一意性検査に改めた。1,104 参照＋契約 27 参照を機械移行、manifest は無変更。

## P2 契約（Wave 0 第 1 弾）

- `P2-SHARED-RUNTIME-001`: B01補完・B06・B15の共有型と純粋runtime。`validateSemanticEnvelope`は有界な診断詳細だけを返し、runtimeがclock/runIdを付与する。parser 10種・operation 4種・意味拒否7種と基盤診断20種は同じ`DiagnosticReason`で配送する。保存失敗段階はcheckpointEncodeFailed／checkpointWriteFailed／checkpointFileSyncFailed／checkpointCloseFailed／checkpointRenameFailed／checkpointDirectorySyncFailed／checkpointVerifyFailed、mailbox拒否内訳はmailboxRejectedDraining／mailboxRejectedItemLimit／mailboxRejectedByteLimitへ展開し、診断fieldはspec §7.9の固定集合だけとする。`PublishedOutcome`は§12.2の4種union、意味状態は`SubjectOutcome`の許可値、`UnitView.subjects`は現在DTOで履歴ではない。`FreshnessRecord`の記録型・不変条件はA1、判定と解除はA5。共有型（A2/A3含む）はA1だけが所有し、型の複製を防ぐ。`DisplaySnapshot`はA8、E01 traceはA10。共通Q-ENUMのO02:8/10 reason対応・複数不備優先はA1のblockとして残し、unavailableの正本はP1から移さない。
- `P2-MAILBOX-001`: parser/control payloadとcompletionを分離し、保存ack・期限・shutdownは緊急予約の件数/byteへ算入する。D9=AでP1型は無変更。確認済みtraining/testは通常緊急より優先しない。`enqueue/takeNext/complete/beginDrain`に副作用なしの`stats(nowMonotonicMs)`と生存応答記録を加え、処理中ID・進捗・応答時刻・次期限を公開する。到着lastArrivalと処理lastProgressを分離する。enqueue・空振りtakeNext・生存応答は処理進捗を更新しない。enqueueと応答が続いても処理停止を5秒で検知する検収を含む。共通Q-PERFの測定条件はA10所有・EEW A/B測定前、A2は自契約のblock部分だけを記す。
- `P2-CHECKPOINT-SHUTDOWN-001`: 2slot・Q2=B・uncertain・公平な再試行・終了・永続診断を担当する。A4〜A6所有の`UnitCodec`をA3が捕捉/復元時に呼ぶ。hashはトップレベルsha256を64個の0へ置換したenvelope全保存UTF-8 bytes。世代・unit・schemaVersion・capturedAtの破損も世代選択前に拒否する。`readDiagnostics`はlevel/unit/時刻範囲/limitを持ち、一回256件かつ1 MiB以内。A3だけがcomposition root結線・再検収を所有する。AC02の起草時blockは `P2-O10-CHECKPOINT-v2` と `expected:O10:31-40および56-90` の追加で解除した。旧O10のU-V意味はP3へ残し、P2では既存VPWP50取消fixtureによるU-F置換系列を使う。共通Q-MIGRATIONはA5/A10/P3所有、初期状態はA5前・旧移行はP3移行契約前。Q-PERFはA10の共通期限を参照する。
- checkerは全契約のfixture部分集合、sequence/expectedRef、依存ID、export、アンカー、自己hash、未決owner/期限を検査する。fragmentは必ず指定ファイルを読み、そのexpectationsに存在することを検査し、別ファイルの同名IDでは通さない。P1の260件fixture参照は無変更で、sequences参照hashと自己hashだけを第2弾で再固定した。実装時のrequiredCommandsは新築tsconfig/vitest config（shuffle含む）を対象にする。今回の起草修正はcheckerとtsc --noEmitで検証し、実装受入のPASSとは区別する。

## P2 契約（Wave 0 第 2 弾）

- `P2-EEW-UNIT-001`（M01/I-U-E）は active current と gate を保存せず、15秒以内の intent と配送記録だけを U-E に保存する。512 subject、報番号、終端、取消、operation 交差、復元後 active 0 を一つの統合契約で扱う。
- `P2-WEATHER-CURRENT-UNIT-001`（M06/I-U-W）は全国 base 1/履歴2、partial 128/履歴8、所有現象、取消復元、16 MiB と IR08 の freshness target を一つの codec で扱う。旧 Pi/v2 移行器は P3 のままだ。
- `P2-WEATHER-TIMESERIES-UNIT-001`（M08/I-U-F）は subject/period、194 period、正常 empty、gate-only、取消、7日、512 subject、16 MiB と意味上の `unavailable` を扱う。VPTA50 と P4 詳細 API は含めない。
- 各契約は §13.3 の9段を同じ契約内に持つ。起草時の検査 PASS は reducer/codec/A3 composition root の実装・結線・故障注入・復元試験の PASS ではない。

## P2 用系列 subset

`sequences.json` の `meta.p2Subsets` が D5=A の版付き正本だ。`P2-O02-U-F-v1`、`P2-O04-U-W-v1`、`P2-O06-U-W-v1`、`P2-O07-U-E-v1`、`P2-O10-CHECKPOINT-v2` の `stepRefs` だけを P2 の系列母集団と呼び、列挙外を Oxx 全体の Pass に含めない。

- O04:2 は旧 Pi checkpoint のまま P3 に残し、新築の operation/時計/出典/範囲を持つ `expected:O04:9` で初期化条件を置換する。
- O06:29-30 は旧 v2 履歴移行のまま P3 に残し、全国1/履歴2・partial128/履歴8を直接生成する `expected:O06:31` で置換する。
- O10:5/9 の U-V 取消は、既存 VPWP50 fixture と新築 U-F state を使う `expected:O10:31-40および56-90` へ対応付ける。新規 synthetic fixture は作らない。
- 置換stepは旧移行やU-V意味の合格証拠ではない。`replaces` が旧IDとの対応、`deferred` がP3〜P5へ残す範囲を保持する。

第2弾レビュー修正: O10:31-40はU-F初期化から取消未保存・同じslotの旧世代復元・取消再取得までの連続系列。56-75は4種の保存故障を各5 step（保存済みg1初期化→受信g2 dirty→capture/故障設定→取消g3→復旧）で検収する。76-90は単位固有永続失敗で、Tから1500/4000/8500/17000/27500msの固定時計に再試行し、82-83で正常U-Wの受信/保存ackを挟む。37500msで最終成功試行へ接続する。旧O10:1-30と到達不能な旧ドラフト41-55はsubset外。subsetはstepRefsの列挙順で実行する。O10は45 step、全subsetは102 step。
型はDiagnosticDetailsとsubject別decisionsを返す。件数・byte上限は三区分合計。7日はretention、194 periodは必須正常例で上限ではない。Q-ENUMのreasonと保存型改訂を凍結ゲートに含める。
subset検査はstepRefs重複、置換元/先の実在、置換先のsubset所属を検出する契約境界の回帰検査だ。
