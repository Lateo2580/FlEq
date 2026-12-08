# P4-UB-SNOW-BRANCH-002 の設計の表 r4（取消の表 §2 の C2 を改める）

- 起草: 2026-12-03 11:2x。基点 a488476adc647a269c7359bbbace0654ccb83565（main）。行番号はこの HEAD の値。briefing-unit.ts の行は P4-UB-SNOW-BRANCH-001 の配送の後の行で、001 の表（起草の基点 e7a7e9f0 の行）とは :547 より後で 2 行ずれる。
- r2: 2026-12-03 12:1x、r1 のレビュー（ヘルツ thread 01a239d1 の品質、契約適合）を当てた。§1 の C2・C3 の差分と held の条件、§2 の列 8・9 と列 12・13、§2 の下の reducer 直呼びの段落、§3 の probe4・probe5 と試験の見本。
- r3: 2026-12-03 12:4x、r2 のレビュー（ヘルツ thread 01a239d1）と統合担当〔親〕の決め（12:3x）を当てた。D-TWIN を外し（C1 は 001 のまま）、列 12・14・15 を今の main と同じ動き（本契約では直さない、残存 (9)）として残した。§1 の C2 の「verified なら除く」を expired の記憶の形に直した。
- r4: 2026-12-03 12:4x、r3 のレビュー（ヘルツの P2、契約適合）を当てた。§1 の C2 の VPOA50 の期限切れの形を時計の根拠ごとに書いた。残存の出どころと分け方は契約の Q-UBS2-RESIDUAL-APPROVAL。
- 発注前点検: 2026-12-03 12:5x、baseOid 0b9214c1（src・試験は a488476a と同じ。check-contract が baseOid に本契約の file を求めるため）。残存 (2)・(7)・(9) は作者承認、(5) は配送で開発機の U-B の slot を消す（作者 12:55、契約の Q-UBS2-RESIDUAL-APPROVAL）。
- 記号と共通の規則: 001 の表（reconstruction/contracts/p4-ub-snow-branch-tables.md）の §0 の記号と G1〜G6 をそのまま使う。全体 = `${operation}/VPBS50/${EventID の全体}`、親番 = `${operation}/VPBS50/${「_」より前}`、E = 届いた取消の EventID の全体、R = 親番にある記録。
- 変えるのは 001 の表 §2 の C2 の行と、C3 の行の差分の字だけ。§0 の G1〜G6 と §1 の N1〜N6 は変えない。
- 取消は今も情報タグを読まず、subject はいつも全体（briefing.ts:72）。変わるのは、全体に記録が無いときに親番の R を比べる元にするかどうか（移す元を引く関数 movedFrom の briefing-unit.ts:562 の条件から `candidate.cancelled ||` を外す）。

## 1. 取消（001 の表 §2 を置き換える）

| 行 | E の記録の居場所 | 取消の当て | duplicate（再送） | stale（古い版の取消） | held（G4） | 期限切れで先に返る |
|---|---|---|---|---|---|---|
| C1 | 全体（取消の記憶を含む） | 001 のまま。**記録のある取消**。全体の記録を cancelled にする。通知は G2（前の記録が見えていたか通知の証拠があれば鳴る）。差分は見えていた記録の削除 cancelled | state を変えない | state を変えない | 全体の記録と本文と pending を保ち、未確認の印とその差分を足す。取り直しなら noChange（G4） | 001 のまま（G6） |
| C2 | 全体に無く、親番に R があり、R の EventID の全体が E | **移して当てる**（P4-UBS2-D-PLACE=A、作者の裁定 2026-12-03 11:50）。比べ・通知の判定・通知の印の引き継ぎは R と行う（:394・:413。001 の N5 と同じ）。採ったら全体に cancelled の記憶を置き、R を同じ受理で外す（:462）。pending は親番と全体の分を外す（:462・:463）。通知は G2（R が見えていたか、R の印に通知の証拠があれば鳴る、:501。H19）。通常は desktop と sound、訓練・試験は desktop だけ（:312）、取り直し（recovery）は新しい通知を作らない。親番自身の差分は R が見えていれば [親番 R→null cancelled] の 1 つ（P4-UBS2-D-REMOVAL=A、:522 の行の中）。結んだ VPOA50 が released になれば [VPOA50 null→released] がもう 1 つ出る（配信の消えたカードの一覧に載るのは親番の 1 つ、display-wire.ts:934〜:944）。件数は変わらない（G5。比べる元があるので :437 で退去しない）。R と結んだ aliased の VPOA50 は :482〜:490 で無音の released になる（R は cancelled なので P3-C12-COUNTERPART-CANCEL=B の字どおり）。VPOA50 自身の retainUntil（released の 2 時間）を過ぎていたときは時計の根拠で分かれる（:94〜:97・:488〜:489）: verified なら expired の記憶にして再表示せず、記憶の期限も過ぎていれば除く。unverified なら released に保留の印を付けて見せない。awaiting なら released のまま見える。対応の候補が K 付きと K 無しの 2 つある場面は今の main と同じで直さない（§2 の列 12・14、残存 (9)） | 起きない（R は取消でないので、同じ時刻なら取消が勝って採る。version.ts:96〜:97） | state を変えない（R が取消より新しい訂正のとき。R は親番に残る） | R と本文と pending を保ち、R に未確認の印を置く（印の ReportRef の subject は親番、:407）。WARN requiredStructureMissing と印の差分 [親番 R→R']（P3-HMU-AC01）。取り直しなら noChange（G4）。比べる時刻を欠く取消（Control/DateTime が空）は、Head が R と同じときだけここ（P3-VM-D-MISSING=A の (1)「手元の版があれば…印を付けて WARN」）。通常の受信は印と WARN と、R が見えていれば印の差分。同じものの再送は印が同じで stale、差分は無いが WARN はもう一度出る（:407〜:409）。取り直し（recovery）は noChange で印・差分・通知を足さない（:403〜:404）。Head が R より新しい空の取消は Head の比べで newer になり、取消の当てに進む（全体の cancelled、cancel が鳴る） | 001 の N5 と同じ G6: R が見えなければ stale で state を変えない（:422）。見えれば R と親番・全体の pending を外し、差分は [親番 R→null expired]。鳴らさない。全体の記憶は verified なら置かない（記憶の期限も過ぎている）、awaiting・unverified なら見えない記憶を置く（:425〜:427） |
| C3 | どこにも無い（親番に別の EventID の記録 F があってもよい） | **記録の無い取消**。全体に記憶を置く。鳴らさない。F には当てない（P3-EF-AC09 (1) の「無いと」）。差分: E と結んだ aliased の VPOA50 が残っていれば :482〜:490 で無音の released にし、[VPOA50 null→released] の 1 つが出る（対応の記録が退去か別の枝の上書きで先に消えた場合。P3-C12-EVICT-AFTER の (c)「続報か対応報の取消が来るまで aliased」の字どおりで、今の main と同じ）。取消の記憶を置くための退去（G5）が起きれば、退去した見える記録の [→null evicted] が出る（:437〜:450。写しで 256 件から 1 件）。どちらも無ければ差分なし。容量は G5 | 起きない（再送は C1） | 起きない | 起きない | stale（:422） |

マスは 3 行×5 列＝15。「起きない」は 4（C2 の duplicate、C3 の duplicate・stale・held）。001 の表で「起きない」だった C2 の stale と held は、比べる元 R があるので起きる。空いたマスは無い。

全体と親番の両方に E の記録があるとき（001 の配送の後に保存した state に、dot の I1 の 2 件〔親番の active と全体の取消の記憶〕が残っている場合）は、:563 の recordAt が全体を見つけて C1 になり、親番の記録は自分の期限まで残る。本契約の後の受信ではこの組は作られない（§2 の列 1）。

## 2. 列（今の main と本契約の後）

時刻は受理の時刻。Y_a = VPBS50_YJPNB202608270448（線状降水帯直前、EventID YJPNB202608270448_202608270448、Head 04:48、Control/DateTime 19:48:41Z、期限 07:48）。版の時刻 c は Control/DateTime。

| 列 | 今の main（a488476a） | 本契約の後（A） | 親番に置く形（D-PLACE の B） |
|---|---|---|---|
| 1 dot の I1（cancelSplit）: 04:48:30 Y_a → 05:00 Y_a の取消（c 19:58:00Z）→ 05:01 Y_a を短時間大雪へ訂正（c 20:00:00Z） | 取消は記録の無い取消で、親番の Y_a は active のまま、鳴らない。訂正で全体に active ができ、カード 2 枚 | 取消で親番が外れ全体が cancelled、desktop と sound の cancel が鳴る、差分 [親番 Y_a→null cancelled]。訂正は全体の記憶と比べて採り、カード 1 枚（全体） | 取消で親番が cancelled。訂正は movedFrom で親番の記憶を移し、カード 1 枚 |
| 2 取消の後に別の枝: 列 1 の取消の後、05:00:30 Y_b（EventID …_202608270500、Head 05:00）→ 05:01 Y_a の訂正（c 19:50:00Z、取消より古い） | Y_b は親番の Y_a と比べて採る（中身が Y_a と同じ写しなので鳴らない）。Y_a の訂正は全体の記憶と比べて stale | Y_b は空いた親番に入り activated で鳴る。Y_a の訂正は全体の記憶と比べて stale | Y_b が親番の取消の記憶を上書きする。Y_a の訂正は比べる元が無く採られ、取り消した Y_a のカードが全体に戻って鳴る（カード 2 枚） |
| 2 の基準（順どおり）: 04:48:30 Y_a → 04:50:30 Y_a の短時間大雪への訂正（c 19:50:00Z）→ 05:00 Y_a の取消（c 19:58:00Z）→ 05:00:30 Y_b | 3 つの形とも同じ。訂正で全体へ移り（updated）、取消は全体に当たり（cancel）、Y_b は親番に入る（activated）。最後の画面は Y_b（05:00）の 1 枚 | 同じ | 同じ |
| 3 取消の後に古い別の枝: 列 1 の取消の後、05:00:30 に Head 04:30 の別の枝が初めて届く | 親番の Y_a（Head 04:48）より古いので stale | 空いた親番に入り、activated で鳴る（今の main で Y_a を雨雪へ直して全体へ移した後に、同じ Head 04:30 の別の枝が届く列と同じ動き） | 親番の取消の記憶（Head 04:48）より古いので stale |
| 3 の基準（順どおり）: 04:30:30 Head 04:30 の別の枝 → 04:48:30 Y_a（親番を上書き、鳴らない）→ 05:00 Y_a の取消 | 取消は当たらず、最後の画面は Y_a（04:48）の 1 枚。取消は鳴らない | 取消で Y_a が外れ cancel が鳴る。最後の画面は 0 枚 | A と同じ。0 枚 |
| 4 dot の I9（capacityC2）: Y_a と別の 255 件で 256 件 → 05:00 Y_a の取消 | 比べる元が無いので 1 件を退去する（診断 briefingCapacityEvicted） | 比べる元が R なので退去しない。256 件のまま | 同じく退去しない |
| 5 ヘルツの P2-b: K1（EventID KJPTK202608221709_202608221709）を線状降水帯直前に替えて 17:09:01 → 17:09:02 VPOA50 JPTK202608221709_202608221709（aliased）→ 17:29 K1 の取消 | 親番の K の記録は active のまま、VPOA50 が released になりカード 2 枚。鳴らない | K の記録は全体の cancelled になり、VPOA50 が released でカード 1 枚。cancel が鳴る | K の記録は親番の cancelled、カード 1 枚 |
| 6 C3 の残り: 列 5 の VPOA50 の後、17:15 の別の枝（…_202608221715）が親番を上書き → 17:29 K1 の取消 | VPOA50 が released、差分 [VPOA50 null→released]、鳴らない | 同じ（C3） | 同じ |
| 7 別の EventID の取消（P3-EF-T06 の expiry-form.test.ts:176〜:181 の形）: 親番の K 系列の記録（…_1709）→ EventID …_1717 の取消 | 当たらず鳴らない | 同じ（C3） | 同じ |
| 8 遅れた取消: 04:48:30 Y_a → 07:59 Y_a の取消（取消の記憶の期限 07:48 を過ぎている） | 比べる元が無く stale。Y_a は次の期限処理まで残る | G6: Y_a を外し差分 [親番 Y_a→null expired]、鳴らない、記憶は置かない（verified）。reducer 直呼びの値で、通常の入口では表の下の段落のとおり 07:48 の期限で先に外れ、取消は stale | 同じ形 |
| 9 Control/DateTime の空の取消: 04:48:30 Y_a → 05:00 Y_a の取消（Control/DateTime が空）→ 05:00:10 同じ取消の再送 | 1 通目で全体に記憶ができ、親番の Y_a は active のまま。再送は stale | Head が Y_a と同じ 04:48 のとき、1 通目は held: 親番の Y_a に未確認の印、WARN requiredStructureMissing、印の差分。再送は stale で差分なし、WARN はもう一度出る。取り直し（recovery）で受けると noChange。Head を 04:49 へ進めた空の取消は newer で採り、全体の cancelled、cancel が鳴る | 走らせていない |
| 10 残存リスク (17) の残り: 04:48:30 Y_a → 05:00:30 Y_b が親番を上書き → 05:01 Y_a の取消（C3）→ 05:02 Y_a の訂正（c 20:00:00Z、短時間大雪か線状のまま） | — | 訂正は全体の記憶と比べて採り、全体に Y_a、親番に Y_b でカード 2 枚。どちらも別の報（001 の残存 (4) と同じ形） | — |
| 11 残存 (2) の①（P2-a）: 04:48:30 Y_a → 05:10:30 EventID が「YJPNB202608270448」（枝番なし）の短時間大雪 | 雪の報の subject が親番と同じ字になり、Y_a を上書き。カード 1 枚、updated で鳴る | 同じ（本契約では直さない） | 同じ |
| 12 残存 (9)（ヘルツ r1 の P2、VPOA50 の 2 つの候補）: 17:09:01 K1 を線状降水帯直前に替えた報（KJ_a、EventID KJPTK202608221709_202608221709）→ 17:09:02 VPOA50 J_a（counterpartOf は K 付きを先に引くので KJ_a と結び aliased）→ 17:09:03 K1 の EventID を JPTK202608221709_202608221709 に替えた線状の報（J_a）→ 17:29 J_a の取消 | J_a の取消は当たらず J_a は active のまま、VPOA50 が released。カード 3 枚（KJ_a・VPOA50・J_a）、鳴らない | J_a は全体の cancelled、cancel が鳴る。VPOA50 が released でカード 2 枚（KJ_a・VPOA50）。VPOA50 の released は今の main と同じで、本契約では直さない（P4-UB-VPOA50-CANCEL-001 で改めた: カード 1 枚） | 走らせていない |
| 13 残存 (2) の②（ヘルツ r1 の P1）: 04:48:30 Y_a → 05:00 EventID が「YJPNB202608270448」（枝番なし）の取消（同じ Head、c 19:58:00Z、通常） | 取消の subject（全体 normal/VPBS50/YJPNB202608270448）が親番と同じ字で、Y_a を C1 として取り消す。カード 0 枚、desktop と sound の cancel が鳴る。同じ取消を先に訓練で受けても、訓練の subject に記憶ができるだけで通常の Y_a は変わらず、その後の通常の取消で同じ形 | 同じ（本契約では直さない） | — |
| 14 残存 (9) の C1（ヘルツ r2 の列、記録雨のまま）: 17:09:01 K1（記録雨、全体 normal/VPBS50/KJPTK202608221709_202608221709）→ 17:09:02 VPOA50（aliased）→ 17:09:03 K1 の EventID を JPTK202608221709_202608221709 に替えた記録雨の報 → 17:29 K1 の取消（C1）→ 17:30 VPOA50 の訂正（Control 08:30Z）→ 17:31 期限処理 | 17:29 に K1 が cancelled、cancel が鳴り、VPOA50 が released でカード 2 枚（VPOA50 と K 無しの報）。K 無しの報の取消でも VPOA50 が released | 同じ（C1 は 001 のまま）。17:30 の訂正は released の続報で updated の通知 2 件、17:31 の期限処理では変わらず、カード 2 枚（P4-UB-VPOA50-CANCEL-001 で改めた: カード 1 枚） | 走らせていない |
| 15 VPOA50 の EventID が K で始まる端（r2 の D-TWIN の最初の形の確かめ。D-TWIN は r3 で外した）: VPOA50 の EventID を KJPTK202608221709_202608221709 にした報（結ぶ相手は全体が一致する線状の K1）と、無関係な線状の報 JPTK202608221709_202608221709 が見えている → 17:29 K1 の取消 | 取消は当たらず（C3）、VPOA50 が released、カード 3 枚、鳴らない | K1 が全体の cancelled、cancel が鳴り、VPOA50 は released でカード 2 枚（VPOA50 と JPTK）。結んだ相手の取消なので COUNTERPART-CANCEL=B の字どおり | 走らせていない |

基準との比べ（列 2・3 の後から届いた側の最後の画面を、同じ電文を順どおりに受けた基準と比べる。どれも写しで走らせた値）:

- A（全体に置く）: 列 2 は基準と同じ（Y_b の 1 枚）。列 3 は基準と違う（基準は 0 枚、後から届くと Head 04:30 の別の枝のカード 1 枚が出て activated で鳴る。出るのは取り消されていない別の報）。
- B（親番に置く）: 列 2 は基準と違う（基準は Y_b の 1 枚、後から届くと取り消した Y_a のカードが戻り 2 枚、updated で鳴る）。列 3 は基準と同じ（0 枚）。
- 今の main: 列 2 は最後の画面が基準と同じ 1 枚だが、取消が鳴らない。列 3 は基準（順どおりでも取消が当たらず Y_a の 1 枚）と同じ。

§2 の値は reducer（reduceBriefingUnit）を直に呼んだもの。通常の入口（owner-runtime.ts:483〜:484）は受信の前に U-B の期限（記録の retainUntil・held の holdUntil・intent の expiresAt の最小、briefing-unit.ts:117）を回収し、verified なら期限の過ぎた pending を外す（:603）。そのため列 8 は、通常の入口では 07:48 の期限で親番の Y_a が先に expired になり（差分 [親番 Y_a→null expired]）、07:59 の取消は stale になる（写しで、07:59 の期限処理の後に取消を送って確かめた）。列 4 の期限の過ぎた pending 107 件も受信の前に外れ、取消の desktop と sound は両方受ける。

列 4 の続き（取消の記憶の保持の境界、AC02）: 256 件で取消を受けた後に新しい雪の報 1 件が届くと、全体の取消の記憶が退去し、その後の取消より古い訂正は比べる元が無く採られてカードに戻る（P3-C12-EVICT-AFTER の (a)、p3-briefing-unit.json:403。今の main は取消が当たらないので Y_a の記録が active のまま残る）。

列 9 の印の見え方: 印は配信の欄に載る（display-wire.ts:94 と display-vocab.ts:69 が記録の unconfirmed から mark「unconfirmed」を作る）が、今の Chrome の画面（reconstruction/src/display/screen）と端末（reconstruction/src/terminal）には unconfirmed も「未確認」の印の字も無く（2026-12-03 の grep。terminal の「未確認」は tips-data.ts:1728 の地震の豆知識の文だけ）、画面にはまだ出ない。バックログの 11-08 の記録（「Chrome と端末は unconfirmed を読まない」）と同じ。

## 3. 確かめた方法（git に入らない）

- 写し: 作業ツリーを `cp -cR` で `.ubc2work/full`（.git を除く）に写し、briefing-unit.ts の :562 から `candidate.cancelled ||` を外し、:522 の移す元の外れの理由を取消のとき cancelled にした形（A）と、retarget で取消を親番の記録へ当て直す形（B）と、今の main の 3 つを用意した。
- §2 の列は、写しに置いた `ubc2-probe.test.ts`（試験 1 本、各段の decisions・currents・view・intents・displayChanges・診断を console に出す）を `./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts --maxWorkers=2 <file>`（XDG_CONFIG_HOME は写しの中）で走らせた値。列 1〜8 は 3 つの形、列 9・11 は A と main、列 10 は A だけ。
- §1 の C2 の stale（R が取消より新しい訂正）・期限切れ（verified・awaiting・unverified の 3 つ）・held の取り直し（noChange）と、C2 の後の線状のままの訂正（取消より新しければ全体に 1 枚で updated、古ければ stale。今の main では新しい訂正で 2 枚）は、写しの `ubc2-probe2.test.ts` を A と main で走らせた値。
- R が見えず通知の証拠だけで鳴る場合（§1 の C2）は、写しの `ubc2-probe3.test.ts` で、区域 170020 の予測 Y_a を受けて配送済み（intentUpdate の delivered、印の evidence が possible）にし、別の親番の同じ区域の発生で Y_a を replaced（見えない）にしてから Y_a の取消を送った。A で desktop と sound の cancel が鳴り、差分は無い。配送していない（unattempted）同じ列は鳴らない。今の main はどちらも鳴らない。
- 列 2・3 の基準の列と比べ、列 4 の通知の容量（P4-UBS2-AC03 (2)）も同じ `ubc2-probe3.test.ts` を A・B・main で走らせた値。
- r1 のレビューの確かめは、写しの `ubc2-probe4.test.ts`（列 12・13、列 9 の Head・recovery・再送、列 4 の続き、C3 の退去の差分）を A と main で、`ubc2-probe5.test.ts`（列 8 を 07:59 の期限処理の後に）を A で走らせた値。列 14・15 は `ubc2-probe6.test.ts` を main と A で走らせた値（r2 では D-TWIN の 2 つの形でも走らせた）。r3 の確かめ（D-TWIN を外した A で、列 12・14 の続き〔17:30 の訂正・17:31 の期限処理〕、列 13 の対応の VPOA50、§1 の C2 の expired の記憶）は `ubc2-probe7.test.ts`。
- 試験の見本: 写しの A に testMapping の T01〜T04 の見本と P3-EF-T06 の :217・:222・:223 の改めを当て、`tsc`（reconstruction/tsconfig.json・tsconfig.test.json）が rc 0、全 reconstruction の vitest（`--maxWorkers=2`）が 180 file・1,946 試験の緑、`npm run test:shuffle -- --config reconstruction/vitest.config.ts --maxWorkers=2` も緑（seed 1796269067399）。見本の T01・T03・T04 と改めた P3-EF-T06 は今の main で落ち、T02 は今の main でも緑（B の形で落ちることは列 2 の値）。A の形で既存の試験の期待が変わったのは P3-EF-T06 の :222〜:223 の 1 か所だけ。
