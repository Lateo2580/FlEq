# P4-UQ-QUAKE-ROWS-003 の設計の表 r5（地震 24時間: 行と件数を発生から 24 時間に、保存の版、配信の分け方）

起草: 2026-12-14 夜、写しの branch の 6aca117b の上（表示設計 spec に §20・§21 が入った版）。r2 はレビュー 2 本（ヘルツ NO-GO、契約適合 条件付き GO）の指摘を当てた版（§11）。決めは JSON の decisionBranches、条文は acceptanceChecks。この表は数えと場面と改める所の一覧を置く。

材料の点検（repo 外、2026-12-13-C0-地震24時間-材料の点検）の §2 の行は main c24b00d2 で開いた行で、6aca117b との間に `reconstruction/src`・型・script の差は無い（`git diff --stat c24b00d2 6aca117b` が空）。下の行は 6aca117b で開き直した。

## 0. 結論

- 行: U-Q の行（`SeismicDailyHistory.recent`、区分ごと）を、発生から 24 時間の行にする。0 時で空にしない。行の鍵（P4-UQR-D-KEY の字。発生時刻、無ければ報の時刻）から 86,400,000 ms たった確かめた時計の期限の入力で、その行を外す。行の鍵は、行を作った報の時刻と、受けた時の今＋24 時間の両方を越えない（I9: 行は記録より長く残らない）。通常の行の上限は 256 行（作者の裁定 2026-12-15 朝、§10）、訓練・試験は 9 行のまま（DS-QROW-52）。上限を越えた日は古い通常の行から外れる。
- 件数: 件数は発生から 24 時間の、取消を除いた通常の地震の数（数え方は 002 のまま、期間だけ替える）。数えた組 `counted` に鍵の時刻を持たせ、組も 24 時間で外す。件数は組の数そのもの（保存の `count` 欄と `dayKey` 欄を外す）。
- 配信（D-WIRE、作者の裁定 2026-12-15 朝、§10）: 案 1。wire の行は 3 区分を混ぜた新しい順の先頭 55 行だけにし、持っている行の数と、上限で外れた古い地震の数を wire に足す。開いたカードの続きの行は、U-Q の版つきのページ（新しい要求の種類 `part: "rows"`、1 ページ 32 行）で取る。
- 保存: 版を p3-seismic-unit-v12 に上げる（v11 は読まない）。上限 256 なら保存 1 世代の上限と予約が 1,094,393 byte 広がる（§4、起草の計算）。
- 容量（起草の計算）: 案 1 で保護 3 分野（組 A短）252,060 byte、262,144 に余り 10,084。新しい経路の上界 448,668（今の 400,418 から ＋48,250。script の後の数は P4-TSUNAMI-WIRE-001 で変わった）。1 MiB を越える公開で要約になる分野は、配送の前に M5 で量り直す（§5）。

## 0.1 守る条件（JSON の P4-UQR3-AC08）

002 の §0.1 の I1〜I5 を 24 時間の形に読み替え、I6〜I9 を足す。保証の範囲は 002 と同じ（unit が到達できる state と、v12 の encoder が書いた保存を復元した state）。

| # | 条件 | 002 からの差 | 例外（名指し） |
|---|---|---|---|
| I1 | 組を足すのは、窓の判定（§2.1 の J24）を通り、採用の後の event が visible な採用で、組の数が 2,048 未満のときだけ。段階を上げるのは、それと、EventID が counted にあり visible な採用だけ。組を外すのは全取消と期限（組の時刻＋86,400,000 ≤ 確かめた時計の今）だけ | 「日の切替え（全部）」が「期限（組ごと）」になる。2,048 で埋まった後は件数も足さない | — |
| I2 | 取消でない行の EventID は counted にあり、その組の時刻（§2.5）は行の鍵の時刻と等しい | 時刻の一致を足す（002 は同じ震度の訂正で組を書き換えない） | E1 ＝ 組が 2,048 で埋まった後の地震（組を持たない）。E2 ＝ 002 と同じ（recovery で発生時刻の無い受信で作った行） |
| I3 | 002 の I3 のまま | — | E1・E2 |
| I4 | 最大震度の既知の段階 ＝ 組の段階の最大（組が無いか全部 −1 なら null） | 002 の例外「2,048 組を越えた日」が無くなる（越えた分は数えない、§2.4） | — |
| I5 | 件数 ＝ 組の数 | 「≥」が「＝」になる（件数の欄を外す） | — |
| I6 | 通常の行は上限（256）以下、訓練・試験の行は 9 以下。行は鍵の降順（同じ鍵は EventID の降順）。どの行の鍵も読める字（40 字以下で時差を明示した ISO の形） | 9 行が 256 行になる。鍵が読めることを足す | — |
| I7 | 確かめた時計の期限の入力の後、どの行の鍵の時刻も、どの組の時刻も、＋86,400,000 が今より後 | 新しい | 時計を確かめていない間（期限の入力が印だけを付ける間、reconstruction/src/units/seismic/seismic-unit.ts:1197 «54aece613204d8ca»） |
| I8 | daily が変わった回は contentRevision が上がる（今の形のまま、reconstruction/src/units/seismic/seismic-unit.ts:1376 «e7030c52859d89ef»）。`part: "rows"` の版はこれに頼る | 新しく名指す | — |
| I9 | 行は記録より長く残らない: 行の鍵の時刻は、その行を作った・作り直した報の時刻（ReportDateTime）以下。記録は寄与の報の時刻の最大＋24 時間まで残る（reconstruction/src/units/seismic/seismic-unit.ts:872 «adfc6c10487b2655»、報の時刻は reconstruction/src/units/seismic/seismic-unit.ts:90 «d080ca9847c4ba9a» の ReportDateTime で J24 と同じ字）ので、行の期限（鍵＋24 時間）は記録の期限より後にならない | 新しい | 容量の超過での記録の退去（§2.10、D-RECORD）。E3 ＝ 同じ種類の後の報が前の報より前の ReportDateTime を持ち（地震の報の版は Control の時刻で比べる、reconstruction/src/contracts-revision/version.ts:17 «482d957885d1c4bd»）、その報で行を作り直さなかったとき（§2.6 の窓の外への移動）。記録の期限が行より先に来うる |

見出しの件数と 1 行の数の関係: 見出しの件数 − `droppedOld` ＝ 組のある行の数。取消でない行の数と等しくならないのは、(a) 002 の B9（reconstruction/contracts/p4-uq-quake-rows-002-tables.md:272 «18ac4d2a947c5fd3»）で行と組が残る場面（§3 の S15）と、(b) E1・E2（組の無い取消でない行）の 2 つ。利用者に出る差: (a) の地震は見出しの件数に入る（行の形は 002 の B9 のまま。この契約で変えない）。(b) の行は見出しの件数に入らない。

## 1. 今の材料と、どこが変わるか（「今」の欄は起草の木 6aca117b の形。«» は配送の commit で配送の後の行の中身に付け直した）

| file:行 | 今 | 003 |
|---|---|---|
| reconstruction/src/units/seismic/seismic-unit.ts:36 «87b0b7b2aed2e2e4» | 版 v11 | v12 |
| reconstruction/src/units/seismic/seismic-unit.ts:54 «21cd39e6999a9aa8» | 行 9・組 2,048（区分ごと） | 通常の行 256、訓練・試験の行 9、組 2,048 |
| reconstruction/src/units/seismic/seismic-unit.ts:59 «9dd454f84863386e» | `RECENT_GROWTH` は 3 区分 × 9 行、`MEMORY_GROWTH` の組の項は 1 組 5 byte | 274 行、組の項は 1 組 23 byte（時刻の 18 byte を足す、§4） |
| reconstruction/src/units/seismic/seismic-unit.ts:200 «03e44fb47cee65d5» | 当日履歴の期限は dayKey の次の JST 0 時 | 区分ごとの、最も古い行と最も古い組の時刻＋86,400,000 |
| reconstruction/src/units/seismic/seismic-unit.ts:400 «cbd102ec29428caa» | 空の履歴 `{ dayKey, count, maxInt, counted, recent }` | `{ maxInt, counted, recent }`（§2.4） |
| reconstruction/src/units/seismic/seismic-unit.ts:436 «017a7238a4ac7f82» | 確かめた時計で日が違えば空の履歴から始める | 受信では外さない（外すのは期限の入力だけ） |
| reconstruction/src/units/seismic/seismic-unit.ts:455 «5b5137ee29e8d978» | 件数の判定 `isToday`（JST の日が今日） | 窓の判定 J24（§2.1） |
| reconstruction/src/units/seismic/seismic-unit.ts:465 «8f268f23d6641dd2» | 2,048 組で埋まった後は、組を足さずに件数だけ 1 増やす | 埋まった後の地震は数えない（§2.4） |
| reconstruction/src/units/seismic/seismic-unit.ts:471 «a10be15eb62eb0b8» | 行は発生日が今日のときだけ作る | 窓の判定 J24 を通るときだけ作る |
| reconstruction/src/units/seismic/seismic-unit.ts:481 «6704b90f5f6e9cbb» | 受信ごとに行を全部並べ直し先頭 9 行に切る | 上限の 256 行で切る。全部を並べ直さない（AC07） |
| reconstruction/src/units/seismic/seismic-unit.ts:1231 «ca7b6bddccace129» | 期限の入力で、次の 0 時を過ぎた区分の履歴を空にする | 期限の来た行と組だけを外し、最大震度を組から数え直す |
| reconstruction/src/units/seismic/seismic-unit.ts:1390 «90e06a02e5617810» | view の semanticRevision に dayKey と件数 | 件数（組の数）だけ |
| reconstruction/src/units/seismic/seismic-unit.ts:1617 «d50d4090b740a938» | 復元は行 9 以下・組 2,048 以下・件数 ≥ 組の数 | §2.11 |
| reconstruction/src/view-projector/display-wire.ts:698 «766d08493f4af5d7» | wire の行は区分の順に全部を繋ぐ | 3 区分を混ぜた新しい順の先頭 55 行（案 1） |
| reconstruction/src/view-projector/display-wire.ts:699 «1db8cf61b8785180» | `daily[].count` は当日の件数 | 24 時間の件数。`droppedOld` を足す |
| reconstruction/src/view-projector/display-wire.ts:692 «2ca9f74f17a5b581» | 行の `ref.rev` は同じ snapshot に記録があるときだけ | 変えない（§2.10） |
| reconstruction/src/view-projector/display-wire.ts:741 «a3b4d4fa00c8139b» | `NEW_PATH_FIXED_BOUND = 400_418` | 448,668（script の出力を写す） |
| reconstruction/src/view-projector/display-wire.ts:931 «f35769115b4c1188» | 新しい経路も U-Q の view を分野の投影（projectDomain）に通す | 固定の部分の計量で daily の全体を直列化しない（§2.14） |
| reconstruction/src/view-projector/view-projector.ts:589 «b9ef6730e8b930f3» | 分野の投影は、表示の差分があるか view が替わった回（:571 の早い戻りを通らない回）に、前と後の view の固定の部分（U-Q では daily を含む）を直列化して数える（:649 も） | §2.14 |
| reconstruction/src/http-sse/http-sse.ts:372 «36ff5758cde06bed» | 詳細の要求の読み取り。`index`・`losses`・`raw` のほかは 64 桁の id を要る（:381） | `part: "rows"` を id なしで通す（§2.8） |
| reconstruction/src/runtime/composition-root.ts:1845 «21453d3b24b884a2» | 詳細の要求は streamId が今の stream と違えば `versionChanged` | 変えない。`part: "rows"` も同じ照合を通る |
| reconstruction/src/runtime/owner-runtime.ts:1022 «6e49c976f1375685» | U-Q の `part: "index"` は記録の id と版だけを返す | 変えない |
| reconstruction/contracts/p4-display-wire.types.ts:84 «dfdbf11aa8e59656» | `EarthquakeWire.rows` | 先頭 55 行。`heldRows: number` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:85 «d8d53aad2e4941c3» | `daily[]` は operation・count・maxInt | `droppedOld: number` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:131 «9876ca346bc7b8e5» | `WireDetailRequest` | `{ unit: "U-Q"; part: "rows"; revision; page }` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:161 «dc243d8dffb46cbd» | `WireDetailResponse` | `WirePage<"rows", EarthquakeRowWire>` を足す |
| reconstruction/contracts/p3-seismic-unit.types.ts:162 «01ed6e4273e6f53d» | `dayKey: string \| null` | 外す |
| reconstruction/contracts/p3-seismic-unit.types.ts:165 «0e2cf53457725940» | 組 `[eventId, stage]` | `[eventId, stage, keyMs]` |
| reconstruction/contracts/p4-display-wire-max.mjs:94 «aa4aa18184d783b9» | 型の最大の行 27 | 55、`heldRows`・`droppedOld` を足す、`seismicRecent` は 274 行 |
| reconstruction/src/view-projector/view-projector.ts:799 «dfd67e946867f9e7» | 旧の経路の U-Q は view（daily を含む）をそのまま載せる | §2.12 |

## 2. 決めること

### 2.1 窓（D-WINDOW、統合担当の決め 2026-12-15: A）

- J24: 鍵の時刻 k（P4-UQR-D-KEY の字を Date.parse した値。読めなければ通らない）について、`今 − 86,400,000 < k ≤ 報の時刻` かつ `k ≤ 今 ＋ 86,400,000`（報の時刻は、受けた報の ReportDateTime を Date.parse した値）。live の件数・行と recovery の件数の読み分け（002 の D-DAY-READ=B、recovery は発生時刻だけ）はそのまま。
- 期限: 行も組も k ＋ 86,400,000。外すのは確かめた時計の期限の入力だけ（今の日の切替えと同じ入口、reconstruction/src/units/seismic/seismic-unit.ts:1197 «54aece613204d8ca»）。受信では外さない。
- 上の端を「報の時刻」にした理由（r2、ヘルツの指摘を単純にする向きで当てた）: 発生時刻は報の時刻より前なので、ふつうの報は全部通る。時計が数分遅れていても、報の時刻までに起きた地震は通る。この上の端で I9（行は記録より長く残らない）が成り立つ。r1 の「今＋86,400,000」だけでは、発生時刻が先の字の報で行が記録より 8 時間長く残る反例があった。「今＋86,400,000」も残すのは、報の時刻も発生時刻も先の年の字の報（受理は報の時刻が先でも断らない。地震の受理に先の時刻を断る所は無い、grep）が、行の先頭と組 1 つを先の年まで持ち続けないため。
- 時刻の範囲: k は Date.parse の値（±8,640,000,000,000,000 の整数、負もある）。受信で通した k は、復元でも通す（組の時刻の確かめは「安全な整数」、負を拒まない）。時計 0 で発生 −1,000 の受信は、組の時刻 −1,000 で保存し、復元できる。
- 利用者に出る差: 発生時刻が報の時刻より後の報と、発生時刻が今より 24 時間を越えて先の報（どちらも電文の誤りか時計の誤り）は、行にも件数にもならない。今より先で 24 時間の内の発生時刻の行は、受けてから最長 48 時間残る。前の日の地震も、発生から 24 時間は行と件数に残る。

### 2.2 行の上限（D-LIMIT、作者の裁定 2026-12-15 朝: 256、§10）

| 通常の行の上限 | 3 区分の行 | 保存の増え（§4） | 根拠 |
|---|---:|---:|---|
| ★256 | 274 | ＋1,094,393 | 統合担当の決め 2026-12-13 の起点。手元の実物の最大は能登 2024-01-02 の 204 件（震度速報だけの EventID を足して 212 件） |
| 212 | 230 | ＋919,141 | 手元の実物の最大ちょうど |
| 128 | 146 | ＋584,569 | 気象庁の一覧の 1 か月（2026-11-12〜12-12）の最大 64 件の 2 倍 |

増えは保存 1 世代の上限の 4.1%、予約の 31.1%（256 のとき）。予約は退去しない記録の器で、生きている記録の予算（4 MiB の頭）は変わらない（保存 1 世代の上限と予約の両方に同じ分が足される）。利用者に出る差: 上限を越える日は古い通常の行が外れる（256 なら手元の実物では起きない、212 なら能登の日に 0 件、128 なら能登の日に 76〜84 件が外れる）。

### 2.3 上限を越えた日（D-OVER、作者の裁定）と 1 行の数（D-DROPPED、作者の裁定 2026-12-15 朝: A、§10）

作者の裁定 2026-12-14 19:36「A 全部の件数＋最後に 1 行」（DS-QROW-45）。図は取消の無い作り物の 300 件の日で、「300 件」と「ほか 44 件（古い地震）」は図の道具の字。取消が混ざる日の数え方は D-DROPPED に分けて作者に聞き、A になった（§10）。

| 案 | 1 行の数（wire の `droppedOld`、区分ごと） | 利用者に出る差（§3 の S4） |
|---|---|---|
| ★A | 組のうち、同じ EventID の行が無いものの数（上限で外れた、見出しの件数に入っている地震の数）。全取消で組が外れた地震の行は、外れてもどこにも数えない | 「ほか 40 件」。見出しの件数 290 − 40 ＝ 組のある行 250 で、見出しの数え方（取消を除く）と揃う（揃わない場面は §0.1 の末尾） |
| B | 上限で外れた行の数（取消の行を含む） | 「ほか 44 件」。見出しの 290 とは取消の 4 件ぶん合わない。外れた行を時刻つきで数える欄を保存に足す（24 時間で減らすため） |

落ちる物と残す順は §3 の場面 S4〜S6。

### 2.4 2,048 組の後（D-COUNT-CAP、統合担当の決め 2026-12-15: A）

| 案 | 中身 | 利用者に出る差 |
|---|---|---|
| ★A | 件数は組の数。組が 2,048 で埋まった後の地震は数えない（組・件数・最大震度を変えない）。保存の `count` と `dayKey` の欄を外す | 24 時間に 2,049 件目からの地震は件数に入らない（見出しは 2,048 件で止まる。002 は件数だけ足していた）。手元の実物の最大は 212 件 |
| B | 今のまま、組を足さずに件数だけ増やす | 越えた分の件数が時刻を持たないので 24 時間で減らない。採らない |
| C | 越えた分の数と、越えた分の最も新しい鍵の時刻を別に持つ | 欄が 2 つ増える。2,048 件を越える日の見込みが無い |

### 2.5 組の時刻（D-PAIR-TIME、統合担当の決め 2026-12-15: A）

組を `[EventID, 段階, 鍵の時刻 ms]` にする。組の時刻の定め（この契約で 1 か所）: 組の時刻は最後に揃えた鍵の時刻で、揃えるのは、採用の後の event が visible で窓の判定 J24 を通った受信（組を足す受信と、行を作る・作り直す受信。段階が変わらなくても揃える）。行の退去（上限・期限）では変えない。002 の AC02 (1) は段階が上がるときだけ組を書き換えていた。件数を行から数える形は、上限を越えた日に数えられないので採らない。利用者に出る差: 無い（件数と行が同じ時に減る）。

### 2.6 数えた後に鍵の時刻が窓の外へ動いた地震（D-MOVED-24、統合担当の読み）

002 の D-MOVED=C（数えた後に発生日が前の日へ移った地震は件数に残し、counted にある EventID の採用では段階を上げる）を、24 時間の窓に読み替えた。期待: 訂正で鍵の時刻が窓の外へ動いた報を受けても、行は前の鍵のまま残り、組の時刻も変わらず（§2.5）、その時刻の 24 時間後に外れる。段階は上がる。利用者に出る差: 訂正で発生時刻が 24 時間より前になった地震は、前の時刻のまま、前の時刻の 24 時間後まで行と件数に残る。

### 2.7 配信の分け方（D-WIRE、作者の裁定 2026-12-15 朝: 案 1、§10）

材料の点検 §3 の案。利用者に出る差があるので作者に聞き、案 1 になった（§10）。

| 案 | 中身 | 利用者に出る差 |
|---|---|---|
| ★1（裁定） | 閉じたカードの分だけ wire に載せ、開いたカードの残りは版つきのページで取る（§2.8） | 開いたカードで wire に無い行（56 行目から）へ送ると、押してから応答が来るまで遅れる。新しい地震で版が変わると取り直す。server に届かない間は 56 行目から先が出ない。新しい経路の上界は 448,668 に広がり、1 MiB を越える公開は増える。要約になる分野は U-F だけの見込み（§5、量っていない） |
| 2 | 全部の行を wire に載せ、保護 3 分野の上限 262,144 を広げる（274 行で保護 3 分野 628,403、新しい経路の上界 825,011） | 開いたカードは遅れない。地震の多い日に、U-F のほかの気象などの分野も要約の形になる見込み。上界 825,011 ＋ 9 × 65,536 ＝ 1,414,835 で、どの分野も 65,536 以下のまま 1 MiB を越える公開がありうる（今の要約は 65,536 を越えた分野だけを要約にする、reconstruction/src/view-projector/display-wire.ts:1074 «45e1cf7adc79b508»）。全公開を 1 MiB に収める今の証明が無くなるので、要約の条件の作り直し（別の契約）が要る |

案 3（閉じたカードの分だけ載せ、開いたカードも載せた行だけ）は外した。作者の裁定 2026-12-13 20:19「案 B5 先頭 5 ページだけ」の選択肢の説明（統合担当の字、DS-QROW-43）の「残りの行は開いたカードでだけ見られる」と合わない。

本文（AC05・AC06）は案 1 で組んである。

### 2.8 案 1 の wire の行の数とページ（D-WIRE-ROWS、統合担当の決め 2026-12-15: A）

- wire の行の数 W ＝ 55。3 区分を混ぜた表示の順（鍵の降順、同じ鍵は区分の順〔通常・訓練・試験〕、その中は EventID の降順）の先頭から。DS-QROW-47（作者の裁定 2026-12-14 19:36「案 A 新しい順に全部」、訓練の行も新しい順の所に入る）に合わせ、今の reconstruction/src/view-projector/display-wire.ts:698 «766d08493f4af5d7» の区分の順の繋ぎを替える。
- 55 の根拠: 閉じたカードの先頭 5 ページに入る行は、ふつうの形で最大 50（80%・設定した地域のカードなし、c2 の数え）。訓練の行は 81.5px でふつうの行の 95.5px より低い（c4 の数え）ので、訓練・試験の行が混ざる日は 50 を数行越えうる。圧縮の形の最大は 80%・地域のカードなしで 1 ページ 11 行（c3 の、道具で強いた数え。場面の決まりではこの組は圧縮にならない）で 5 ページ 55 行。55 はこの両方を覆う見込み（全部の組を数えてはいない）。
- 60 行は保護 3 分野の余りが 1,489 byte で、次に欄を足す契約の余地が無いので採らない。50 行は余り 18,679 だが、上の圧縮の形と訓練の行の日に足りない。
- 利用者に出る差: 先頭 5 ページに要る行が 55 を越える日（今の数えでは無い）は、閉じたカードは 55 行までを出す（C0 で受ける）。開いたカードの 56 行目から先は応答を待つ。
- 要求: `GET` の詳細の要求で `unit=U-Q&part=rows&revision=<10 進の字>&page=<番号>`、id は付けない（付ければ 400）。今の読み取り（reconstruction/src/http-sse/http-sse.ts:381 «2ffed886e0558630»）は index・losses のほかに id を要るので、`rows` を id なしで通す分岐を足す。streamId の照合（reconstruction/src/runtime/composition-root.ts:1845 «21453d3b24b884a2»、再起動で版の字が同じ値に戻っても前の stream の要求は `versionChanged`）は今の規則のまま。
- 応答: `WirePage<"rows", EarthquakeRowWire>`。revision は wire の投影が持つ U-Q の contentRevision。1 ページ 32 行（`WIRE_INDEX_PAGE` と同じ数）、行は wire と同じ表示の順・同じ値で、ページ p は表示の順の 32p 番目から。1 行の最大 1,719 byte で 32 行 55,008 byte、1 応答の 65,536 に入る（`pageBudget` で外れる行は型の最大で 0）。274 行で 9 ページ。版が違えば今の `changed` の応答。
- 応答を組み立てる場所（Q-UQR3-ROWS-SITE、発注前点検 2026-12-15 で閉じた）: 行の `marks`・`unknownAreas`・`ref.rev`・`maxLg` は wire の投影（display-wire.ts の地震の投影）から作る。投影の state は composition-root が持つ（reconstruction/src/runtime/composition-root.ts:437 «73a0a58644b141b9» の `wireProjection`）。詳細の要求は composition-root の受付（:1845）から unit の place の owner へ mailbox で送られ（reconstruction/src/runtime/composition-root.ts:1905 «715200ba0dadd1f3»）、owner は投影を持たない。形: `part: "rows"` は composition-root の受付で streamId を照らした後、owner へ送らず `wireProjection` の地震の投影から答える。投影は内容版が変わったときに表示の順の全部の行を組んで持ち、wire はその先頭 55 行を載せる。受付の数え（上限 8）・2 秒の期限・切断の扱いは今の詳細の要求と同じ。違うのは owner の入力とほかの詳細の要求の後ろに並ばないこと（JSON の questionResolutions）。

### 2.9 外した行（D-EDGE-24、統合担当の読み）

001 の D-EDGE=A（作者の裁定 2026-11-26 18:38、9 行の端で外した地震の行は戻さない）と 001 の AC01 (3)(4)（今回の報で作った行は、持っている行と並べて上限の内に入れば入る）を、256 行の端にそのまま読み替える。全部の記録から選び直すことはしない。上限で外れた地震の報が来て、作った行の鍵が上限の内に入れば行は戻り、いちばん古い行が外れる。入らなければ戻らない（件数には残る）。利用者に出る差: 外れた古い地震が訂正で新しい発生時刻になると、行に戻り、いちばん古い行が外れる。§3 の S13 はヘルツの反例の列（7 段）。

### 2.10 行のある記録の退去（D-RECORD、作者の裁定 2026-12-15 朝: A、§10）

- 今の形: 記録は最新の報＋24 時間まで残る（reconstruction/src/units/seismic/seismic-unit.ts:872 «adfc6c10487b2655»）。I9 で行の期限はこれより後にならない。容量の超過（件数 1,024・byte）の退去では、守る線（震度 5 弱以上・長周期階級 2 以上）の外の通常の記録が古い順に外れる（reconstruction/src/units/seismic/seismic-unit.ts:702 «e9aac283f5f9801e»）。外れた記録の行は残り、`ref.rev` が null になる（reconstruction/src/view-projector/display-wire.ts:692 «2ca9f74f17a5b581»）。
- ★A: 今の形のまま（003 は退去を変えない）。利用者に出る差: byte の超過が起きた日、古い小さな地震の行を押しても分布が出ない（材料の無い行の形、DS-OPEN-102）。
- B: 行のある記録を退去の候補から外す（表示設計 spec の DS-OPEN-130 に書いた統合担当の決めの案「行が残る間は記録も残す」）。
- A を推す理由（DS-OPEN-130 の案を裏返す理由）: B は、畳んだ記録 1 件の最悪の byte × 最大 256 件を予約に足すか、足さずに越えたら新しい報を断る（capacityExceeded）形になる。前者の数えは誰もしていない。後者は古い行のために新しい地震を断るので、新しい地震が出なくなる。期限だけで記録が行より先に消えることは、I9 の名指しの例外 E3 を除いて無くなった。
- B を採るなら要った数え（Q-UQR3-RECORD。D-RECORD=A で要らなくなった）: 畳んだ後の記録 1 件の最悪の byte（市区町村の要素の最大）と、能登 2024-01-02 の 24 時間の記録を全部入れたときの世代の byte。

### 2.11 保存の版（D-RESTORE、統合担当の決め 2026-12-15: A）

- 版を p3-seismic-unit-v12 に上げる。旧い版の一覧（`discardableSchemaVersions`）には足さない（P3-MIG-D-LIST-AFTER=A、作者の裁定 2026-10-20「P5 の前は初期化してよい」の範囲、`reconstruction/contracts/p3-migration.json`）。
- 3 つの境界（T02 (a)）: (1) codec: v11 の payload を v12 の decode に渡すと invalid。(2) slot が旧い版だけ: `unknownSchema` で復元できない（reconstruction/src/checkpoint/checkpoint.ts:462 «b6fdb65e4e225b7d»）。(3) 旧い版と v12 が並ぶ: v12 から復元するが、その run の保存は止まる（reconstruction/src/checkpoint/checkpoint.ts:178 «46ff3b1af5af6d7b»）（P4-CHECKPOINT-UNREADABLE-001 の後は、読めない slot を名前を変えて残し、保存を続ける）。
- 配送で開発機の新築の stateDirectory の U-Q の slot のうち v12 でないものを、作者の了承を得て消す（P3-MIG-AC02 (2)、001・002 と同じ。Pi は旧築なので消さない）。消す前に起動すると (2)(3) になる（P4-CHECKPOINT-UNREADABLE-001 の後は、消す手順は要らない）。
- v12 の decode は、通常の行 ≤ 256・訓練と試験の行 ≤ 9、どの行の鍵も読めること、鍵の降順、EventID の一意、組の段階が −1 以上 10 未満の整数、組の時刻が安全な整数（負も通す、§2.1）、組の数 ≤ 2,048 を確かめ、外れたら invalid。行の期限が過ぎた保存は通し、次の確かめた時計の期限の入力で外す。

### 2.12 旧の経路（D-LEGACY、統合担当の決め 2026-12-15: A）

旧の /events の U-Q の view は daily を丸ごと載せる（reconstruction/src/units/seismic/seismic-unit.ts:1392 «b2e1357512e060b2» の `daily: state.daily`、旧の projector は reconstruction/src/view-projector/view-projector.ts:799 «dfd67e946867f9e7»）。274 行で daily の行は約 1.09 MB になる。

- ★A: 旧の projector が U-Q の view を旧の snapshot に入れる所で、daily の行を区分ごとに新しい 9 行に切る（今と同じ最大 27 行）。toSeismicView では切らない（新しい経路が同じ view を読む）。
- B: 切らない（地震の多い日に旧の経路の U-Q が要約の形になる。要約の規則は読んでいない）。
- A でも組は切らないので、旧の view の組は時刻の分 1 組 18 byte 増える（最大 3 × 2,048 × 18 ＝ 110,592）。
- 旧の経路は T0 で消える。端末は daily を読まない（`reconstruction/src/terminal` に daily の読み手が無い、grep）。利用者に出る差: 新しい画面には無い。

### 2.13 wire の版（D-WIRE-SHAPE、統合担当の決め 2026-12-15: A）

wire の schemaVersion は p4-display-wire-v3 のまま（002 の D-WIRE-SHAPE=A と同じ理由: 行を読む描画〔C0〕はまだ無い）。`daily[].count` の意味が「今日」から「24 時間」に替わる。

### 2.14 分野の投影の固定の部分の計量（r2 で足した、統合担当の決め 2026-12-15: A）

- 今: 分野の投影（projectDomain、旧の経路の reconstruction/src/view-projector/view-projector.ts:799 «dfd67e946867f9e7» と新しい経路の reconstruction/src/view-projector/display-wire.ts:931 «f35769115b4c1188» の両方）は、表示の差分があるか view が替わった回（reconstruction/src/view-projector/view-projector.ts:571 «5c9a84c4195877a7» の早い戻りを通らない回）に、前と後の view の固定の部分（U-Q では subjects・earthquakes・longPeriods を除いた全部、daily を含む）を JSON にして数える（reconstruction/src/view-projector/view-projector.ts:589 «b9ef6730e8b930f3»・reconstruction/src/view-projector/view-projector.ts:649 «94314be9bf118295»・reconstruction/src/view-projector/view-projector.ts:463 «4313e921cab2b69e»）。
- 274 行・3 × 2,048 組で daily は約 1.2 MB になり、U-Q の daily が変わる受信 1 回で 2 経路 × 前後 2 回 ＝ 4 回直列化する。D-LEGACY=A で旧の経路の行を 9 行に切っても、組と新しい経路の 256 行は残る。
- 決め（A）: U-Q の固定の部分の byte は、daily の区分ごとの履歴の byte を、変わらない行・組を数え直さずに数える（unit の中の今の数え方と同じ足し引き。直列化の値と同じ数になること）。量るのは投影込みの受信 1 回（AC07 (5)）。

### 2.15 取り直しの報の件数（D-RECOVERY-24、作者の裁定 2026-12-15 朝: A、§10）

作者の裁定「数えない」（P3-RECOVERY-001 の Q-REC-PRECHECK-6 の N1）は、取り直しで拾った地震を当日の件数に数えるかの問いへの答えで、統合担当が「発生の JST 暦日が受理の日の地震だけを足す」形の条文にした（Q-REC-PRECHECK-6 の closed の N1 (a)、試験は reconstruction/contracts/p3-recovery.json:1367 «59a83421fe68f926» の P3-REC-T22）。数える期間が発生から 24 時間になる（DS-QROW-41）と、この読みが分かれるので作者に聞き、A になった（§10）。

| 案 | 中身 | 利用者に出る差 |
|---|---|---|
| ★A | 取り直しの報も live と同じ 24 時間の窓で数える（発生時刻だけで判定、無ければ数えない） | 再起動の後に取り直しで拾った、前の日 23:59 発生の地震（翌 07:00 に取り直し）が件数に入る。live で受けていれば入る地震と同じ数え方になる |
| B | 取り直しの報は今どおり、発生の JST 暦日が受理の日の地震だけを数える | 同じ地震が、live で受ければ件数に入り、取り直しで拾えば入らない |

## 3. 場面（T01・T02 の起こし元）

時刻は JST。鍵は発生時刻。報の時刻は発生の 1〜3 分後。

| # | 場面 | 期待 |
|---|---|---|
| S1 | 12-13 23:58 発生の地震を 12-14 00:01 に受ける（確かめた時計） | 行になり件数に入る（今は前の日なので入らない）。期限は 12-14 23:58:00 |
| S2 | S1 の後、時計が 12-14 23:58:00 を過ぎて期限の入力 | 行と組が外れ、件数が 1 減り、最大震度を残りの組から数え直す |
| S3 | 時計が 2 分遅れて 10:00:00 の時に、10:02:00 発生・報 10:03:30 の地震を受ける | 窓の内（k ≤ 報の時刻）。行になり数える |
| S4 | 24 時間に通常の地震 300 件、うち 10 件が全取消（新しい 256 件の中に 6 件、古い 44 件の中に 4 件） | 行は新しい 256 行（取消の行 6 を含む）、組と件数 290、行の無い組（`droppedOld`、D-DROPPED=A）40。外れた取消の行 4 本はどこにも数えない。見出し「290 件」、開いたカードの最後に「ほか 40 件（古い地震）」（字は C0） |
| S5 | S4 の後、外れた古い地震の 1 件が全取消 | 件数 289、`droppedOld` 39。行は変わらない |
| S6 | S4 の後、外れた古い地震に続報（震度が上がる、発生時刻は同じ） | 作った行は上限の内に入らないので戻らない（§2.9）。組の段階と最大震度は上がる |
| S7 | 数えた地震の訂正で発生時刻が 25 時間前になる | 行は前の鍵のまま、組の時刻も変わらない（§2.5）。その 24 時間後に外れる（§2.6） |
| S8 | (a) 発生時刻が報の時刻より後の字の報 (b) 報の時刻も発生時刻も今より 30 時間先の字の報 | どちらも行にも件数にもならない |
| S9 | 止まった時刻（確かめた時計）が、全部の行の鍵と全部の組の時刻（§2.5）より後で、30 時間止まった後の復元と、続く確かめた時計の期限の入力 | 復元は通り、期限の入力 1 回で全部の行（最大 274）と組（最大 6,144）が外れる。件数 0、最大震度 null、行 0 本（カードは出ない、DS-QROW-41） |
| S10 | 訓練の地震が 24 時間に 10 件 | 訓練の行は新しい 9 行（DS-QROW-52）。通常の件数は変わらない |
| S11 | 案 1、行が 60 本（通常 55・訓練 5、訓練は混ざった時刻） | wire の行は表示の順の先頭 55、`heldRows` 60。`part: "rows"` の page 0 は 32 行、page 1 は 28 行。2 ページを合わせた 60 行が、試験の中で作った表示の順の 60 行の期待（wire に載らない 56〜60 行目を含む、鍵・区分・EventID・cancelled・ref.id）と一致し、1〜55 行目は wire の行と同じ値 |
| S12 | 時計を確かめていない間に、期限の来た行がある | 行は残る（期限の入力は印だけ）。確かめた後の期限の入力で外れる。利用者に出る差: 時計を確かめるまで 24 時間より古い行が残る |
| S13 | ヘルツの反例の列（通常、行数／件数／`droppedOld`）: (1) 23:58 に A、23:59 に B を受信 2／2／0 (2) B の続報（発生時刻は同じ）2／2／0 (3) B を全取消。取消の行は残り 2／1／0 (4) 0 時を越えて確かめた時計の期限の入力 2／1／0 (5) v12 で保存・再起動、期限の前 2／1／0 (6) 00:01〜04:15 に新しい地震 255 件。A が外れ 256／256／1。wire 55 行、`part: "rows"` 8 ページ (7) A の発生時刻を 04:16 に訂正（報 04:17） | (7) A の作った行は先頭に入り、いちばん古い B（取消の行）が外れる。256／256／0。組の A の時刻は 04:16。page 0 の先頭は A |
| S14 | 時計 0（1970-01-01T09:00 JST）・発生 −1,000 ms・報 0 の報を受け、保存し、復元する | 窓の内。組の時刻 −1,000 で保存され、復元が通る |
| S15 | 002 の B9（記録が期限切れになった後の取消、002 の表 :255 の字）。同じ family の報は寄与を置き換える（reconstruction/src/units/seismic/seismic-unit.ts:869 «2c478593c6bd7870»）ので、別の family の寄与が期限切れのまま残るときだけ起きる | 記録の期限（寄与の報の時刻の最大＋24 時間）は行と組の期限より後なので（I9）、ふつうは記録が期限切れになる確かめた時計の期限の入力で行と組も外れていて、そのあとの取消は行も組も変えない（reconstruction/src/units/seismic/seismic-unit.ts:441 «35436d8036d3fedb» は全取消でないので組を外さず、:471〜:480 は行が無い）。行と組が残るのは、I9 の例外 E3 と、時計を確かめていない間に印を付けた記録が確かめた後に期限切れになるとき（reconstruction/src/units/seismic/seismic-unit.ts:1210 «3a11a5755f99500e»）。そのあとの取消で組は残る（全取消でない）。行の形（取消の形になるか）はこの契約で変えない（002 の B9 のまま）。行も組も残るので、見出し − droppedOld ＝ 組のある行の数は成り立つ。T01 では流さない（002 の表 :313 と同じ。T01 の VXSE53 だけでは作れない） |
| S16 | 取り直し（recovery）で、前の日 23:59 発生の VXSE53 を翌日 07:00 に当てる | 窓の内なので 1 件（D-RECOVERY-24=A。P3-REC-T22 (a) は 0 件、§7 で改める） |

## 4. 保存の予算（D-LIMIT の候補ごと、起草の計算）

- 保存の 1 行の最悪は 3,983 byte（`p4-display-wire-max.mjs` の seismicRecent の perRow 1,673 ＋ baseRow 2,310、1 字 6 byte）。今の `RECENT_GROWTH` 89,451 ＝ 27 × 3,983 − 15 × 1,206。
- 組に時刻を足す分: `["",-1,-9007199254740991]` と `["",-1]` の差 18 byte（負の時刻を通すので符号の 1 byte を含む）× 3 区分 × 2,048 組 ＝ 110,592。`dayKey`・`count` を外す分は引かない（器を狭めない側に置く）。
- 足す分は `MEMORY_GROWTH` を通って `GENERATION_LIMIT` と `RESERVE_BYTES` の両方に入る（283_209 と式の形は変えない、002 の D-BUDGET=A と同じ）。

| 通常の行の上限 | `RECENT_GROWTH` | 増え（行＋組） | `GENERATION_LIMIT` | `RESERVE_BYTES` |
|---|---:|---:|---:|---:|
| 今（9） | 89,451 | 0 | 26,615,124 | 3,518,132 |
| ★256 | 1,073,252 | 1,094,393 | 27,709,517 | 4,612,525 |
| 212 | 898,000 | 919,141 | 27,534,265 | 4,437,273 |
| 128 | 563,428 | 584,569 | 27,199,693 | 4,102,701 |

26,615,124 と 3,518,132 は 002 の RES-01 の字（起草の計算）で、build から読んでいない。実装の後に `maxEnvelopeBytes` と `RESERVE_BYTES` を読んで報告させる。

## 5. 容量の数え直し（案 1、起草の計算）

`p4-display-wire-max.mjs` の写しで、行 `array(27, row)` を W に、`EarthquakeWire` に `heldRows: MS`、`daily` の要素に `droppedOld: MS`、seismicRecent を 274 行にして走らせた値（rc 0）。

| W | U-Q | 保護 3 分野（A短） | 262,144 の余り | 新しい経路の上界 |
|---:|---:|---:|---:|---:|
| 今（27、欄なし） | 78,089 | 203,810 | 58,334 | 400,418 |
| 50 | 117,744 | 243,465 | 18,679 | 440,073 |
| ★55 | 126,339 | 252,060 | 10,084 | 448,668 |
| 60 | 134,934 | 260,655 | 1,489 | 457,263 |

- 9 分野の full は 1 分野 65,536 を越えうる（全体が 1 MiB を越えた公開でだけ、予算を越えた分野を要約にする、reconstruction/src/view-projector/display-wire.ts:1068 «7bc2896cb98ff782»・reconstruction/src/view-projector/display-wire.ts:1074 «45e1cf7adc79b508»）。上界が広がると 1 MiB を越える公開が増える。
- M5 の見込み（量っていない）: 土台は reconstruction/contracts/p4-quake-commentary-text.json:158 «872a752a26142f53» の今の値（8229589f の木、上界 400,087、公開 9,245、どの公開でも U-F の余り ≥ 76,256）。案 1 の上界 448,668 は ＋48,581 なので 27,675 残り、U-F だけで入る見込み。案 2 の 825,011 は ＋424,924 で、76,256 を越えるので U-F のほかも要約になる見込み（§2.7 の 1,414,835 の件も）。
- 配送の前に統合担当が、量り直した M5 の公開に実装の後の上界を足して数え直す（AC06 (3)。止める条件は 001・002 と同じ）。

## 6. C0・S1・M0 へ送る物（003 では決めない）

- C0: 見出しの名前「地震 24時間」と件数（DS-QROW-41）、区切りの行（DS-QROW-40）、先頭 5 ページの送り（DS-QROW-43・46）と 5 ページ目の 1 行（DS-QROW-44。N は DS-OPEN-144 の仮の形 ＝ `heldRows` − 閉じたカードに出た行）、開いたカードの最後の 1 行（DS-QROW-45。N ＝ `droppedOld`）、訓練の小見出し（DS-QROW-47〜49）、押せる行の見分け（DS-QROW-50）、1 ページ 6 件の最大（DS-QROW-51）、名前の箱（DS-LAYER-58）、`maxPages` の値と仕組み（P4-DS-AC05 (7)）、55 行を越える日の閉じたカード、`part: "rows"` の応答を待つ間と届かない間の見せ方。
- S1: 閉じた地震 24時間のカードの一巡は先頭 5 ページ。
- M0: 分布を消すのは、選んだ行が wire と `part: "rows"` の両方から無くなったとき（DS-MAP-66）。上の中央の日付（DS-MAP-99・100）、「震源に関する情報」の札（DS-MAP-98）。
- 範囲に入れない: 作者の新しい要望（2026-12-14 21:1x、左右の列のカードの格納と、格納中の緊急の報の横からのトースト）。

## 7. ほかの契約・計画・spec の字で、改める必要がある所（配送の commit で当てた。行ごとの当て方は JSON の Q-UQR3-DELIVERY）

印を足したのは 001・002 の JSON だけ（«» で引かれていない行の中に「P4-UQ-QUAKE-ROWS-003〔起草〕で改める」を足した。行の数は変えていない）。下はどれも起草の時には字を変えていなかった。配送の commit で、001・002 の印を「で改めた」の字に替え、下の行を当てた（当てなかった行と理由は JSON の Q-UQR3-DELIVERY (1)）。

| 契約・文書 | 所 | 改める中身 |
|---|---|---|
| P4-UQ-QUAKE-ROWS-001 | RET-01、AC01 (1)、AC05 (1)、AC07、AC09、表 §2.8〜§2.10・§7 | 9 行 → 24 時間・256 行、wire の上限、計算量、旧の経路。AC01 (3)(4) の入れ直しの規則は 256 行の端にそのまま当てる |
| P4-UQ-QUAKE-ROWS-002 | RET-01、AC02 (1)（組を書き換えるのは段階が上がるときだけ）・(6)（2,049 件目からも件数を足す）、AC03、AC09・表 §0.1、AC05、AC07、表 §2.16 | 日 → 24 時間、組の時刻（段階と別に揃える）、件数 ＝ 組の数・2,049 件目から数えない、D-CARRY は日の切替えが無くなり当たらない |
| P3-UNIT-Q-001 | P3-C7-SEM-04、P3-C7-DAILY・DAILY-BASIS（reconstruction/contracts/p3-seismic-unit.json:649 «3ea97a577888848a»〜:653） | 0 時で空にしない、行と組ごとの期限 |
| P3-RECOVERY-001 | P3-REC-AC12、P3-REC-T22 (a)（reconstruction/contracts/p3-recovery.json:1367 «59a83421fe68f926»） | 作者の裁定「数えない」（Q-REC-PRECHECK-6 の N1。統合担当が条文にした形は、取り直しの報は発生の JST 暦日が受理の日の地震だけを当日の件数に足す）。数える期間を発生から 24 時間にした DS-QROW-41 の下での読みは、作者の裁定 2026-12-15 朝で D-RECOVERY-24=A（§2.15）。前の日 23:59 発生を翌 07:00 に取り直すと 1 件になる（S16）。発生時刻の無い取り直しを数えないのは変えない |
| P4-DISPLAY-WIRE-001 | AC03（表 §1.2 の「区分ごとに 9 行」）、AC09（当日の件数）、AC16、表 §5.6、`WireDetailRequest` | 55 行・混ぜた順、24 時間の件数、`heldRows`・`droppedOld`、`part: "rows"` |
| P4-DISPLAY-CAPACITY-001 | AC06（区分ごとに 9 行）、AC01・AC07 の `NEW_PATH_FIXED_BOUND` | 55 行、448,668 |
| P4-DISPLAY-CAPACITY-002 | AC06（27 行） | 55 行（C0 の配送では当てなかった。理由は Q-UQR3-DELIVERY の (1)。P4-DISPLAY-CAPACITY-004 で通常 37・訓練 9・試験 9 の 55 行にした） |
| P4-DISPLAY-SHELL-001 | AC05 (7)、AC08 (11) | C0 の発注で宣言（§6） |
| 表示設計 spec | DS-QROW-45（1 行の数の数え方は D-DROPPED=A）、DS-OPEN-130（保存と配信の分け方と、記録が退去した行が残る。D-RECORD=A は DS-OPEN-130 の統合担当の決めの案を裏返す） | 作者の裁定 2026-12-15 朝の答えを写して閉じる |
| P4 発注計画 | :124 の「区分ごとに 9 行」、計画 §2.3 の表（DS-OPEN-109） | 003 を足す |

«» の付け直し: 実装で行が動く file を引く «» は、`seismic-unit.ts` 78 本、`display-wire.ts` 43 本、`owner-runtime.ts` 22 本、`view-projector.ts` 22 本、`p4-display-wire.types.ts` 8 本、`p3-seismic-unit.types.ts` 3 本、`p4-display-wire-max.mjs` 1 本（6aca117b で数えた）、ほかに `http-sse.ts`・`composition-root.ts`（数えていない）。行の数を変えない書き方で動く本数を減らし、残りは配送で付け直す。

## 8. 既存の試験で期待が変わる所（起草の見込み）

- `reconstruction/test/seismic-unit/quake-rows.test.ts`・`quake-rows-002.test.ts`: 9 行・日の切替え・件数 ≥ 組・D-CARRY の段（行は開いていない）。
- `reconstruction/test/seismic-unit/seismic-unit.test.ts`: reconstruction/test/seismic-unit/seismic-unit.test.ts:1276 «92b367d90a5bb195»〜:1287（前の日の地震を取り直しと live で数えない、P3-REC-T22 の (a)(c)）は 24 時間の窓で期待が 1 件に変わる。ほかに版の字・`dayKey`。reconstruction/test/seismic-unit/seismic-unit.test.ts:35 «52b15bed7ac4b198» の `MEMORY_GROWTH` の写し（組の項 `3 * 2048 * 5`・行の項 `89_451`）は、§4 の起草の計算で組の項 `3 * 2048 * 23`・行の項 `1_073_252` に変わる。seismic-unit.ts の式に合わせ、build から読んだ値が違えば実装が数え直して報告する（RES-01）。
- `seismic-capacity.test.ts`・`seismic-expiry-view.test.ts`: 版の字、`dayKey`、器の値（行は開いていない）。
- `seismic-fixture.ts`・`display-wire-fixture.ts`・`shared-runtime.test.ts`: 版の字と空の履歴の形。
- `display-wire.test.ts`: 型の最大の行と wire の行の並び。
- `reconstruction/test/disaster/runner.ts`: `"earthquake.recent": 4` の数え（:658 の行）は wire か view の行の数を読む見込み。読んでいない。
- `reconstruction/test/recovery/recovery-host.test.ts`・`reconstruction/test/eew-e01/run.mjs` は grep で当たったが、変数の名の `recent` で、daily を読まない。
- 配送で足した（実装の契約適合レビュー〔Claude の子、1 巡で GO〕の P2。どれも裁定か条文から出る期待の変更で、配送の木 c46f2c88 の行で確かめた）: `seismic-runtime.test.ts:114` の件数を `count` から組の数へ（D-COUNT-CAP、件数 ＝ 組の数）、`seismic-unit.test.ts:1289`〜`:1294` の P3-REC-T22 (d)（取り直しの前の日 23:59 の地震が窓の内で 2 件目に入る、D-RECOVERY-24=A）、`quake-rows.test.ts:104`（読めない鍵の行の復元は並びの位置によらず invalid、§2.11 の「どの行の鍵も読める」）、`seismic-unit.test.ts:572`（復元で 10 行を断る区分を normal から training へ、通常の上限 256・訓練 9、D-LIMIT）、`seismic-unit.test.ts:936`・`:949` の crowd の `half()`（組の時刻で伸びた器の分、訓練と試験の組を 1,024 に減らして同じ境界を組む）、`seismic-unit.test.ts:1158` の器の fixture `budgetState`（`dayKey`・`count` を外し、組に時刻、行は区分の上限の数・読める 40 字の鍵）。

## 9. 読んだ範囲

- 材料の点検（repo 外）、表示設計 spec の DS-QROW-40〜52・DS-MAP-66・DS-MAP-98〜101・DS-OPEN-130・144・DS-LAYER-58、ハンドオフ 2026-12-14 夜の表（19:36・20:12・20:19・20:53）、図の記録 c3・c4（prep-1214/notes）。r2 の記録は上の中央の表示（M0 の領分）で、003 の条文には使っていない。
- `seismic-unit.ts` の :30〜:80・:98〜:106・:126〜:152・:186〜:215・:305〜:338・:355〜:362・:386〜:396・:398〜:486・:625〜:720・:868〜:878・:1185〜:1240・:1368〜:1393・:1598〜:1621・:1665〜:1677、`display-wire.ts` の :640〜:705・:736〜:745・:924〜:936・:1068〜:1074、`owner-runtime.ts` の :80〜:86・:383〜:391・:834〜:842・:852〜:870・:876〜:890・:1014〜:1034、`view-projector.ts` の :144〜:152・:455〜:475・:589・:649・:797〜:800、`http-sse.ts` の :277〜:282・:360〜:396、`composition-root.ts` の :437・:986・:1838〜:1906、`checkpoint.ts` の :175〜:200・:458〜:465、`version.ts`（reconstruction/src/contracts-revision）の :7〜:35、`seismic-unit.ts` の :90・:218〜:236・:852〜:866、`view-projector.ts` の :566〜:592、`p4-display-wire.types.ts` の :75〜:86・:131〜:171、`p3-seismic-unit.types.ts` の :155〜:167、`p4-display-wire-max.mjs` の :80〜:100・:150〜:183、`seismic-unit.test.ts` の :1274〜:1288。
- 001・002 の JSON（decisionBranches・RET・RES・AC の字）と 002 の表 §0.1・§3.2 の B7〜B10、`p3-recovery.json` の P3-REC-AC12・T22・Q-REC-PRECHECK-6 の N1、`p3-migration.json` の P3-MIG-AC02・D-LIST-AFTER、`p4-quake-commentary-text.json:158`、`p4-contract-path-refs.json` の AC。

## 10. 未決

- 作者の裁定 2026-12-15 朝（作者の字は 「判断事項についてはすべて推奨で進め、publishとpushもどうぞ。」 だけ。判断カード「C0 地震 24時間」の 5 問の推奨〔★〕を当てた）: D-WIRE=案 1（§2.7）、D-LIMIT=256（§2.2）、D-DROPPED=A（§2.3）、D-RECORD=A（§2.10）、D-RECOVERY-24=A（§2.15）。
- Q-UQR3-ROWS-SITE は発注前点検（2026-12-15）で §2.8 の形のまま閉じた（questionResolutions）。統合担当の決め 10 本も同じ点検で A に確定した（Q-UQR3-INTEGRATOR-RULINGS）。
- Q-UQR3-RECORD は D-RECORD=A で要らなくなった（questionResolutions）。
- allowedPaths は発注前点検（2026-12-15）で見直した（r6、§13。r2 で http-sse.ts・composition-root.ts・view-projector.ts の分野の投影の所・seismic-unit.test.ts を足した）。

## 11. レビューの指摘と対応（r1 → r2）

| 指摘 | 対応 |
|---|---|
| ヘルツ P1 `rows` は id なしで HTTP 400 | §2.8 に読み取りの分岐と HTTP の往復の試験（T02 (e)）。http-sse.ts・composition-root.ts を allowedPaths に |
| ヘルツ P1 外れた地震の訂正（001 と食い違い） | §2.9 を 001 の形（今回の報の行は入れ直す、全記録から選び直さない）に。S13 |
| ヘルツ P2 002 AC02 (1)(6) | §2.5・§2.4 に差を書き、§7 に足した |
| ヘルツ P2 P3-REC-T22 (a)・AC12 | §7・§8・S16 |
| ヘルツ P2 窓の上の端と S9 | 上の端を「報の時刻」にし、I9（行は記録より長く残らない）を置いた。S9 に条件 |
| ヘルツ P2 B9 と見出し − droppedOld | §0.1 の末尾・S15 |
| ヘルツ P2 P3-REC-T22 (a) の向き | 作者に聞き、作者の裁定 2026-12-15 朝で D-RECOVERY-24=A（§2.15） |
| ヘルツ P2 固定の部分の直列化 | §2.14、AC07 |
| ヘルツ P2 負の組時刻 | §2.1・§2.11・S14、組の項を 18 byte に（§4 の数を直した） |
| ヘルツ P2 v11 と v12 の混ざり | §2.11 の 3 つの境界、T02 (a) |
| ヘルツ P2 案 2 の 1,414,835 | §2.7 |
| ヘルツ P3 I8・56〜60 行目・AC07 (5) | AC08 に I8・I9、S11 の独立の期待。AC07 を (1)〜(5) にし、成果物の字の (5) と合わせた |
| 適合 P2 D-OVER の A | label だけにした。数え方は D-DROPPED。DS-QROW-45 を §7 に |
| 適合 P2 D-RECORD と DS-OPEN-130 | §2.10 に裏返す理由。Q-UQR3-RECORD を JSON に |
| 適合 P3 の 9 件 | RULINGS の closed・AC05 (1) の DS-QROW-47・D-WIRE の選択肢の字・M5 の土台・AC05 (6)・AC03 (6)・§2.6・AC07 (3)・allowedPaths の 1 行 |

## 12. r4（2026-12-15 朝）

| 指摘・答え | 対応 |
|---|---|
| 作者の裁定 2026-12-15 朝（5 問とも推奨） | §2.2・§2.3・§2.7・§2.10・§2.15・§7・§10、decisionBranches の 5 本を ruling A に、Q-UQR3-WIRE・LIMIT・DROPPED・RECOVERY・RECORD を questionResolutions へ |
| ヘルツ r3 P2 S15 の「行は取消の形」 | 主張を外した。行の形は 002 の B9 のまま、この契約で変えない（S15） |
| ヘルツ r4 P2 §0.1 (a) の「行は取消の形で出る」 | S15 と同じく外した（§0.1） |
| ヘルツ r4 P2 B9 の取消の印の行が上限で外れたとき | D-DROPPED=A の字を式に合わせた: 組の残る地震は「ほか N 件」に入り、全取消で組が外れた地震だけ数えない（§2.3） |

## 13. r6（2026-12-15 発注前点検）

| 指摘・答え | 対応 |
|---|---|
| 点検: 統合担当の決め 10 本が起草のまま | decisionBranches の 10 本を ruling A に。判断カードに載せた 6 本と内部だけの 4 本で status を書き分けた。Q-UQR3-INTEGRATOR-RULINGS を questionResolutions へ。§2 の見出し |
| 点検: Q-UQR3-ROWS-SITE と allowedPaths の外の 4 か所 | §2.8 の形で閉じた。allowedPaths に noHistory・owner で rows を受けない所・owner-runtime.ts の 3 つの export（wirePage・wireChanged・WIRE_INDEX_PAGE。WIRE_RESPONSE_BYTES は wirePage が当てるので出さない、ヘルツ r6）・QuakeProjection と projectQuake の全部の行の欄を足し、「見直す」の行を外した。publicFunctions・AC05 (3)・AC10 (1)(2) |
| ヘルツ r6 P2 v12 の型の版 | allowedPaths の p3-seismic-unit.types.ts の括弧に、SeismicUnitState・PersistedSeismicUnit・SeismicUnitCodec の schemaVersion を v12 にする所を足した |
| 点検: seismic-unit.test.ts:35 の MEMORY_GROWTH が §8 に無い | §8 に足した |
