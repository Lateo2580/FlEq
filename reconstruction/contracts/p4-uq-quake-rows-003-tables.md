# P4-UQ-QUAKE-ROWS-003 の設計の表 r1（地震 24時間: 行と件数を発生から 24 時間に、保存の版、配信の分け方）

起草: 2026-12-14 夜、写しの branch の 6aca117b の上（表示設計 spec に §20・§21 が入った版）。決めは JSON の decisionBranches、条文は acceptanceChecks。この表は数えと場面と改める所の一覧を置く。

材料の点検（repo 外、2026-12-13-C0-地震24時間-材料の点検）の §2 の行は main c24b00d2 で開いた行で、6aca117b との間に `reconstruction/src`・型・script の差は無い（`git diff --stat c24b00d2 6aca117b` が空）。下の行は 6aca117b で開き直した。

## 0. 結論

- 行: U-Q の行（`SeismicDailyHistory.recent`、区分ごと）を、発生から 24 時間の行にする。0 時で空にしない。行の鍵（P4-UQR-D-KEY の字。発生時刻、無ければ報の時刻）から 86,400,000 ms たった確かめた時計の期限の入力で、その行を外す。通常の行の上限は 256 行（統合担当の決めの候補）、訓練・試験は 9 行のまま（DS-QROW-52）。上限を越えた日は古い通常の行から外れる。
- 件数: 件数は発生から 24 時間の、取消を除いた通常の地震の数（数え方は 002 のまま、期間だけ替える）。数えた組 `counted` に鍵の時刻を持たせ、組も 24 時間で外す。件数は組の数そのもの（保存の `count` 欄と `dayKey` 欄を外す）。
- 配信（起草案、作者に聞く）: 案 1。wire の行は 3 区分を混ぜた新しい順の先頭 55 行だけにし、持っている行の数と、上限で外れた古い地震の数を wire に足す。開いたカードの続きの行は、U-Q の版つきのページ（新しい要求の種類 `part: "rows"`、1 ページ 32 行）で取る。
- 保存: 版を p3-seismic-unit-v12 に上げる（v11 は読まない）。上限 256 なら保存 1 世代の上限と予約が 1,088,249 byte 広がる（§4、起草の計算）。
- 容量（起草の計算）: 案 1 で保護 3 分野（組 A短）252,060 byte、262,144 に余り 10,084。新しい経路の上界 448,668（今の 400,418 から ＋48,250）。1 MiB を越える公開で要約になる分野は、配送の前に M5 で量り直す（§5）。

## 0.1 守る条件（JSON の P4-UQR3-AC08）

002 の §0.1 の I1〜I5 を 24 時間の形に読み替え、I6・I7 を足す。保証の範囲は 002 と同じ（unit が到達できる state と、v12 の encoder が書いた保存を復元した state）。

| # | 条件 | 002 からの差 | 例外（名指し） |
|---|---|---|---|
| I1 | 組を足すのは、窓の判定（§2.1 の J24）を通り、採用の後の event が visible な採用だけ。段階を上げるのは、それと、EventID が counted にあり visible な採用だけ。組を外すのは全取消と期限（組の時刻＋86,400,000 ≤ 確かめた時計の今）だけ | 「日の切替え（全部）」が「期限（組ごと）」になる | — |
| I2 | 取消でない行の EventID は counted にあり、その組の時刻は行の鍵の時刻と等しい | 時刻の一致を足す | E1 ＝ 組が 2,048 で埋まった後の地震（組を持たない）。E2 ＝ 002 と同じ（recovery で発生時刻の無い受信で作った行） |
| I3 | 002 の I3 のまま | — | E1・E2 |
| I4 | 最大震度の既知の段階 ＝ 組の段階の最大（組が無いか全部 −1 なら null） | 002 の例外「2,048 組を越えた日」が無くなる（越えた分は数えない、§2.4） | — |
| I5 | 件数 ＝ 組の数 | 「≥」が「＝」になる（件数の欄を外す） | — |
| I6 | 通常の行は上限（256）以下、訓練・試験の行は 9 以下。行は鍵の降順（同じ鍵は EventID の降順）。どの行の鍵も読める字（40 字以下で時差を明示した ISO の形） | 9 行が 256 行になる。鍵が読めることを足す | — |
| I7 | 確かめた時計の期限の入力の後、どの行の鍵の時刻も、どの組の時刻も、＋86,400,000 が今より後 | 新しい | 時計を確かめていない間（期限の入力が印だけを付ける間、reconstruction/src/units/seismic/seismic-unit.ts:1197 «54aece613204d8ca»） |
| I8 | daily が変わった回は contentRevision が上がる（今の形のまま、reconstruction/src/units/seismic/seismic-unit.ts:1376 «e7030c52859d89ef»）。`part: "rows"` の版はこれに頼る | 新しく名指す | — |

## 1. 今の材料と、どこが変わるか

| file:行 | 今 | 003 |
|---|---|---|
| reconstruction/src/units/seismic/seismic-unit.ts:36 «d041f4104d2ee8bd» | 版 v11 | v12 |
| reconstruction/src/units/seismic/seismic-unit.ts:54 «87d4b6ed6bf60bc8» | 行 9・組 2,048（区分ごと） | 通常の行 256、訓練・試験の行 9、組 2,048 |
| reconstruction/src/units/seismic/seismic-unit.ts:59 «d7a80864b605adda» | `RECENT_GROWTH` は 3 区分 × 9 行、`MEMORY_GROWTH` の組の項は 1 組 5 byte | 274 行、組の項は 1 組 22 byte（時刻の 17 byte を足す、§4） |
| reconstruction/src/units/seismic/seismic-unit.ts:200 «03e44fb47cee65d5» | 当日履歴の期限は dayKey の次の JST 0 時 | 区分ごとの、最も古い行と最も古い組の時刻＋86,400,000 |
| reconstruction/src/units/seismic/seismic-unit.ts:400 «76ad5eb304d8ad84» | 空の履歴 `{ dayKey, count, maxInt, counted, recent }` | `{ maxInt, counted, recent }`（§2.4） |
| reconstruction/src/units/seismic/seismic-unit.ts:436 «e7310a321d102451» | 確かめた時計で日が違えば空の履歴から始める | 受信では外さない（外すのは期限の入力だけ） |
| reconstruction/src/units/seismic/seismic-unit.ts:455 «ef3f36ff246eddc7» | 件数の判定 `isToday`（JST の日が今日） | 窓の判定 J24（§2.1） |
| reconstruction/src/units/seismic/seismic-unit.ts:465 «9530db5800abd62e» | 2,048 組で埋まった後は、組を足さずに件数だけ 1 増やす（:467） | 埋まった後の地震は数えない（§2.4） |
| reconstruction/src/units/seismic/seismic-unit.ts:471 «3897f43a12a9d90c» | 行は発生日が今日のときだけ作る | 窓の判定 J24 を通るときだけ作る |
| reconstruction/src/units/seismic/seismic-unit.ts:481 «4550283ee0f91bf6» | 受信ごとに行を全部並べ直し先頭 9 行に切る | 並んだ行へ 1 行を入れて上限で切る（全部を並べ直さない、AC07） |
| reconstruction/src/units/seismic/seismic-unit.ts:1231 «6cdd96a1162334fe» | 期限の入力で、次の 0 時を過ぎた区分の履歴を空にする | 期限の来た行と組だけを外し、最大震度を組から数え直す |
| reconstruction/src/units/seismic/seismic-unit.ts:1390 «c1d9e1889cb9a409» | view の semanticRevision に dayKey と件数 | 件数（組の数）だけ |
| reconstruction/src/units/seismic/seismic-unit.ts:1617 «4d5976ed5fdb24ce» | 復元は行 9 以下・組 2,048 以下・件数 ≥ 組の数 | §2.11 |
| reconstruction/src/view-projector/display-wire.ts:698 «eb38d1c0e94f1e18» | wire の行は区分の順に全部を繋ぐ | 3 区分を混ぜた新しい順の先頭 55 行（案 1） |
| reconstruction/src/view-projector/display-wire.ts:699 «9ff1f5c8d4a4386b» | `daily[].count` は当日の件数 | 24 時間の件数。`droppedOld` を足す |
| reconstruction/src/view-projector/display-wire.ts:692 «2ca9f74f17a5b581» | 行の `ref.rev` は同じ snapshot に記録があるときだけ | 変えない（§2.10） |
| reconstruction/src/view-projector/display-wire.ts:741 «f7e965aebbd37766» | `NEW_PATH_FIXED_BOUND = 400_418` | 448,668（script の出力を写す） |
| reconstruction/src/runtime/owner-runtime.ts:1022 «6e49c976f1375685» | U-Q の `part: "index"` は記録の id と版だけを返す | 変えない。`part: "rows"` を足す（案 1） |
| reconstruction/contracts/p4-display-wire.types.ts:84 «96ff52f965689e93» | `EarthquakeWire.rows` | 先頭 55 行。`heldRows: number` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:85 «d8d08ca7cdd6f9b6» | `daily[]` は operation・count・maxInt | `droppedOld: number` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:131 «9876ca346bc7b8e5» | `WireDetailRequest` | `{ unit: "U-Q"; part: "rows"; revision; page }` を足す |
| reconstruction/contracts/p4-display-wire.types.ts:161 «dc243d8dffb46cbd» | `WireDetailResponse` | `WirePage<"rows", EarthquakeRowWire>` を足す |
| reconstruction/contracts/p3-seismic-unit.types.ts:162 «bc15e5a9418143b8» | `dayKey: string \| null` | 外す |
| reconstruction/contracts/p3-seismic-unit.types.ts:165 «cd3e5205596f9f32» | 組 `[eventId, stage]` | `[eventId, stage, keyMs]` |
| reconstruction/contracts/p4-display-wire-max.mjs:94 «9cef2a2ab5183426» | 型の最大の行 27 | 55、`heldRows`・`droppedOld` を足す、`seismicRecent` は 274 行 |
| reconstruction/src/view-projector/view-projector.ts:799 «b66083ff9c611305» | 旧の経路の U-Q は view（daily を含む）をそのまま載せる | §6 |

## 2. 決めること

### 2.1 窓（D-WINDOW、統合担当の決めの候補）

- J24: 鍵の時刻 k（P4-UQR-D-KEY の字を Date.parse した値。読めなければ通らない）について、`今 − 86,400,000 < k ≤ 今 ＋ 86,400,000`。live の件数・行と recovery の件数の読み分け（002 の D-DAY-READ=B、recovery は発生時刻だけ）はそのまま。
- 期限: 行も組も k ＋ 86,400,000。外すのは確かめた時計の期限の入力だけ（今の日の切替えと同じ入口、reconstruction/src/units/seismic/seismic-unit.ts:1197 «54aece613204d8ca»）。受信では外さない。
- 上の端（＋86,400,000）を置く理由: 置かないと、鍵が先の年の字の行が上限の 1 行と組 1 つを期限まで持ち続ける。今の判定（同じ JST の日）も、時計より先の時刻を最大で 1 日近く通している。材料の点検 §5 の案（発生 ≤ 今）は、時計が数分遅れているときに届いた地震を行にも件数にもしない（今の形より欠ける）ので採らない。

### 2.2 行の上限（D-LIMIT、統合担当の決めの候補）

| 通常の行の上限 | 3 区分の行 | 保存の増え（§4） | 根拠 |
|---|---:|---:|---|
| ★256 | 274 | ＋1,088,249 | 統合担当の決め 2026-12-13 の起点。手元の実物の最大は能登 2024-01-02 の 204 件（震度速報だけの EventID を足して 212 件） |
| 212 | 230 | ＋912,997 | 手元の実物の最大ちょうど |
| 128 | 146 | ＋578,425 | 気象庁の一覧の 1 か月（2026-11-12〜12-12）の最大 64 件の 2 倍 |

256 を推す。増えは保存 1 世代の上限の 4.1%、予約の 30.9%。予約は退去しない記録の器で、生きている記録の予算（4 MiB の頭）は変わらない（:63・:69 の両方に同じ分が足される）。

### 2.3 上限を越えた日（D-OVER、作者の裁定）と 1 行の数（D-DROPPED、統合担当の決めの候補）

作者の裁定 2026-12-14 19:36「A 全部の件数＋最後に 1 行」（DS-QROW-45）。図は取消の無い作り物の 300 件の日で、「300 件」と「ほか 44 件（古い地震）」は図の道具の字。取消が混ざる日の数え方は作者に聞いていないので、D-DROPPED に分けた。

| 案 | 1 行の数（wire の `droppedOld`、区分ごと） | 利用者に出る差（§3 の S4） |
|---|---|---|
| ★A | 組のうち、同じ EventID の行が無いものの数（上限で外れた、取消でない数えた地震の数）。外れた取消の行はどこにも数えない | 「ほか 40 件」。見出しの件数 290 − 40 ＝ 持っている取消でない数えた行 250 で、見出しの数え方（取消を除く）と揃う |
| B | 上限で外れた行の数（取消の行を含む） | 「ほか 44 件」。見出しの 290 とは取消の 4 件ぶん合わない。外れた行を時刻つきで数える欄を保存に足す（24 時間で減らすため） |

A は組と行から数えるので、組の無い行（E1・E2）があっても数がずれない。落ちる物と残す順は §3 の場面 S4〜S6。

### 2.4 2,048 組の後（D-COUNT-CAP、統合担当の決めの候補）

| 案 | 中身 | 利用者に出る差 |
|---|---|---|
| ★A | 件数は組の数。組が 2,048 で埋まった後の地震は数えない（組・件数・最大震度を変えない）。保存の `count` と `dayKey` の欄を外す | 24 時間に 2,049 件目からの地震は件数に入らない（見出しは 2,048 件で止まる）。手元の実物の最大は 212 件 |
| B | 今のまま、組を足さずに件数だけ増やす | 24 時間の形では、越えた分の件数が時刻を持たないので減らない（次に 0 件になるまで見出しの件数が大きいまま）。採らない |
| C | 越えた分の数と、越えた分の最も新しい鍵の時刻を別に持つ | 欄が 2 つ増える。2,048 件を越える日の見込みが無い |

### 2.5 組の時刻（D-PAIR-TIME、統合担当の決めの候補）

組を `[EventID, 段階, 鍵の時刻 ms]` にする。行を作り直す受信で、同じ EventID の組の時刻を行の鍵の時刻に揃える（I2）。行の無い組（上限で外れた地震・E2）は、組を足したときの鍵の時刻のまま。件数を行から数える形は、上限を越えた日に数えられないので採らない。

### 2.6 数えた後に鍵の時刻が窓の外へ動いた地震（D-MOVED-24、統合担当の読み）

002 の D-MOVED=C（数えた後に発生日が前の日へ移った地震は件数に残し、counted にある EventID の採用では段階を上げる）を、24 時間の窓に読み替える: 訂正で鍵の時刻が窓の外へ動いても、組と行は前の鍵の時刻のまま残り、その時刻の 24 時間後に外れる。行は作り直さない（今の reconstruction/src/units/seismic/seismic-unit.ts:471 «3897f43a12a9d90c» と同じく、判定を通らない報は行を触らない）。段階は上げる。

### 2.7 配信の分け方（D-WIRE、起草案・作者に聞く）

材料の点検 §3 の案。統合担当は決めない（利用者に出る差がある）。

| 案 | 中身 | 利用者に出る差 |
|---|---|---|
| ★1（起草案） | 閉じたカードの分だけ wire に載せ、開いたカードの残りは版つきのページで取る（§2.8） | 開いたカードで wire に無い行（56 行目から）へ送ると、押してから応答が来るまで遅れる。新しい地震で版が変わると取り直す。server に届かない間は wire に無い行が出ない。新しい経路の上界は 448,668 に広がり、1 MiB を越える公開は増える。要約になる分野は U-F だけの見込み（§5、量っていない） |
| 2 | 全部の行を wire に載せ、保護 3 分野の上限 262,144 を広げる（274 行で保護 3 分野 628,403、新しい経路の上界 825,011） | 地震の多い日に、U-F のほかの気象などの分野も要約の形になる時がある見込み（9 分野に残る分は 223,565 byte。どの分野がいつ要約になるかは量っていない）。開いたカードは遅れない |

案 3（閉じたカードの分だけ載せ、開いたカードも載せた行だけ）は外した。作者の裁定 2026-12-13 20:19「案 B5 先頭 5 ページだけ」の残りの行は開いたカードで見られる、と合わない。

本文（AC05・AC06）は案 1 で組んである。案 2 になったら AC05 (3)(4) を外し、RES-02 と P4-DISPLAY-CAPACITY-001 の AC01・AC07 を改める契約が要る。

### 2.8 案 1 の wire の行の数とページ（D-WIRE-ROWS、統合担当の決めの候補）

- wire の行の数 W ＝ 55。3 区分を混ぜた表示の順（鍵の降順、同じ鍵は区分の順〔通常・訓練・試験〕、その中は EventID の降順）の先頭から。DS-QROW-47（訓練の行も新しい順の所に入る）に合わせ、今の reconstruction/src/view-projector/display-wire.ts:698 «eb38d1c0e94f1e18» の区分の順の繋ぎを替える。
- 55 の根拠: 閉じたカードの先頭 5 ページに入る行は、ふつうの形で最大 50（80%・設定した地域のカードなし、c2 の数え）。訓練の行は 81.5px でふつうの行の 95.5px より低い（c4 の数え）ので、訓練・試験の行が混ざる日は 50 を数行越えうる。圧縮の形の最大は 80%・地域のカードなしで 1 ページ 11 行（c3 の、道具で強いた数え。場面の決まりではこの組は圧縮にならない）で 5 ページ 55 行。55 はこの両方を覆う。
- 60 行は保護 3 分野の余りが 1,489 byte で、次に欄を足す契約の余地が無いので採らない。50 行は余り 18,679 だが、上の圧縮の形と訓練の行の日に足りない。
- 先頭 5 ページに要る行が 55 を越える日（今の数えでは無い）は、閉じたカードは 55 行までを出す（C0 で受ける）。
- ページ: `{ unit: "U-Q", part: "rows", revision, page }`。revision は U-Q の contentRevision（`part: "index"` と同じ値）。1 ページ 32 行（`WIRE_INDEX_PAGE` と同じ数）、行は wire と同じ表示の順・同じ `EarthquakeRowWire` の値で、ページ p は表示の順の 32p 番目から。1 行の最大 1,719 byte で 32 行 55,008 byte、1 応答の 65,536 に入る（`pageBudget` で外れる行は型の最大で 0）。274 行で 9 ページ。版が違えば今の `changed` の応答。
- 応答を組み立てる場所: 未決（Q-UQR3-ROWS-SITE）。行の `marks`・`unknownAreas`・`ref.rev`・`maxLg` は view-projector の投影（記録と長周期）から作るが、詳細の要求は owner-runtime が unit の state で答えている（reconstruction/src/runtime/owner-runtime.ts:1022 «6e49c976f1375685»）。

### 2.9 外した行（D-EDGE-24、統合担当の読み）

001 の D-EDGE=A（作者の裁定 2026-11-26 18:38、9 行の端で外した地震の行は戻さない）を 256 行の端に読み替える。上限で外れた地震に後から報が来ても、行は戻らない（今の reconstruction/src/units/seismic/seismic-unit.ts:481 «4550283ee0f91bf6» の形）。件数には残る（組は外れない）。

### 2.10 行のある記録の退去（D-RECORD、統合担当の決めの候補）

- 今の形: 記録は最新の報＋24 時間まで残る（reconstruction/src/units/seismic/seismic-unit.ts:872 «adfc6c10487b2655»）ので、期限だけなら行（発生＋24 時間）より先に消えない。容量の超過（件数 1,024・byte）の退去では、守る線（震度 5 弱以上・長周期階級 2 以上）の外の通常の記録が古い順に外れる（reconstruction/src/units/seismic/seismic-unit.ts:702 «e9aac283f5f9801e»）。外れた記録の行は残り、`ref.rev` が null になる（reconstruction/src/view-projector/display-wire.ts:692 «2ca9f74f17a5b581»）。
- 利用者に出る差（今の形のまま）: byte の超過が起きた日、古い小さな地震の行を押しても分布が出ない（材料の無い行の形、DS-OPEN-102）。
- ★A: 今の形のまま（003 は退去を変えない）。B: 行のある記録を退去の候補から外す。B は記録 1 件の最悪の byte（畳んだ後）×最大 256 件を予約に足すか、足さずに越えたら新しい報を断る（capacityExceeded）形になる。前者の数えは誰もしていない。後者は新しい報を古い行のために断るので、新しい地震が出なくなる。
- B を決めるのに要る数え: 畳んだ後の記録 1 件の最悪の byte（市区町村の要素の最大）と、能登 2024-01-02 の 24 時間の記録を全部入れたときの世代の byte。

### 2.11 保存の版（D-RESTORE、統合担当の決めの候補）

版を p3-seismic-unit-v12 に上げ、v11 は読まない（unknownSchema）。配送で開発機の新築の stateDirectory の U-Q の slot のうち v12 でないものを、作者の了承を得て消す（P3-MIG-AC02 (2)、001・002 と同じ。Pi は旧築なので消さない）。v12 の decode は、通常の行 ≤ 256・訓練と試験の行 ≤ 9、どの行の鍵も読めること、鍵の降順、EventID の一意、組の段階が −1 以上 10 未満の整数、組の時刻が 0 以上の安全な整数、組の数 ≤ 2,048 を確かめ、外れたら invalid。行の期限が過ぎた保存は通し、次の確かめた時計の期限の入力で外す。

### 2.12 旧の経路（D-LEGACY、統合担当の決めの候補）

旧の /events の U-Q の view は daily を丸ごと載せる（reconstruction/src/units/seismic/seismic-unit.ts:1392 «b2e1357512e060b2» の `daily: state.daily`、旧の projector は reconstruction/src/view-projector/view-projector.ts:799 «b66083ff9c611305»）。274 行で daily は約 1.09 MB になり、旧の分野の予算 65,536 を越える。

- ★A: 旧の projector が U-Q の view を旧の snapshot に入れる所で、daily の行を区分ごとに新しい 9 行に切る（今と同じ最大 27 行）。toSeismicView では切らない（新しい経路が同じ view を読む）。
- B: 切らない（地震の多い日に旧の経路の U-Q が要約の形になる。要約の規則は読んでいない）。
- A でも組は切らないので、旧の view の組は時刻の分 1 組 17 byte 増える（最大 3 × 2,048 × 17 ＝ 104,448）。
- 旧の経路は T0 で消える。端末は daily を読まない（`reconstruction/src/terminal` に daily の読み手が無い、grep）。

### 2.13 wire の版（D-WIRE-SHAPE、統合担当の決めの候補）

wire の schemaVersion は p4-display-wire-v3 のまま（002 の D-WIRE-SHAPE=A と同じ理由: 行を読む描画〔C0〕はまだ無い）。`daily[].count` の意味が「今日」から「24 時間」に替わる。

## 3. 場面（T01 の起こし元）

時刻は JST。鍵は発生時刻。

| # | 場面 | 期待 |
|---|---|---|
| S1 | 12-13 23:58 発生の地震を 12-14 00:01 に受ける（確かめた時計） | 行になり件数に入る（今は前の日なので入らない）。期限は 12-14 23:58:00 |
| S2 | S1 の後、時計が 12-14 23:58:00 を過ぎて期限の入力 | 行と組が外れ、件数が 1 減り、最大震度を残りの組から数え直す |
| S3 | 時計が 2 分遅れて 10:00:00 の時に、10:02:00 発生の地震を受ける | 窓の内（k ≤ 今＋86,400,000）。行になり数える |
| S4 | 24 時間に通常の地震 300 件、うち 10 件が全取消（新しい 256 件の中に 6 件、古い 44 件の中に 4 件） | 行は新しい 256 行（取消の行 6 を含む）、組と件数 290、行の無い組（`droppedOld`、D-DROPPED=A）40。外れた取消の行 4 本はどこにも数えない。見出し「290 件」、開いたカードの最後に「ほか 40 件（古い地震）」（字は C0） |
| S5 | S4 の後、外れた古い地震の 1 件が全取消 | 件数 289、`droppedOld` 39。行は変わらない |
| S6 | S4 の後、外れた古い地震に続報（震度が上がる） | 行は戻らない（§2.9）。組の段階と最大震度は上がる |
| S7 | 数えた地震の訂正で発生時刻が 25 時間前になる | 行と組は前の鍵の時刻のまま。その 24 時間後に外れる（§2.6） |
| S8 | 発生時刻が先の年の字（今＋86,400,000 より後）の報 | 行にも件数にもならない |
| S9 | 30 時間止まった後の復元と、続く確かめた時計の期限の入力 | 復元は通り、期限の入力 1 回で全部の行（最大 274）と組（最大 6,144）が外れる。件数 0、最大震度 null、行 0 本（カードは出ない、DS-QROW-41） |
| S10 | 訓練の地震が 24 時間に 10 件 | 訓練の行は新しい 9 行（DS-QROW-52）。通常の件数は変わらない |
| S11 | 案 1、行が 60 本（通常 55・訓練 5、訓練は混ざった時刻） | wire の行は表示の順の先頭 55、`heldRows` 60。`part: "rows"` の page 0 は 32 行、page 1 は 28 行。同じ版で全部を合わせると表示の順の 60 行 |
| S12 | 時計を確かめていない間に、期限の来た行がある | 行は残る（期限の入力は印だけ）。確かめた後の期限の入力で外れる |

## 4. 保存の予算（D-LIMIT の候補ごと、起草の計算）

- 保存の 1 行の最悪は 3,983 byte（`p4-display-wire-max.mjs` の seismicRecent の perRow 1,673 ＋ baseRow 2,310、1 字 6 byte）。今の `RECENT_GROWTH` 89,451 ＝ 27 × 3,983 − 15 × 1,206。
- 組に時刻を足す分: `["",-1,9007199254740991]` と `["",-1]` の差 17 byte × 3 区分 × 2,048 組 ＝ 104,448。`dayKey`・`count` を外す分は引かない（器を狭めない側に置く）。
- 足す分は `MEMORY_GROWTH` を通って `GENERATION_LIMIT`（:63）と `RESERVE_BYTES`（:69）の両方に入る（283_209 と :63・:69 の式の形は変えない、002 の D-BUDGET=A と同じ）。

| 通常の行の上限 | `RECENT_GROWTH` | 増え（行＋組） | `GENERATION_LIMIT` | `RESERVE_BYTES` |
|---|---:|---:|---:|---:|
| 今（9） | 89,451 | 0 | 26,615,124 | 3,518,132 |
| ★256 | 1,073,252 | 1,088,249 | 27,703,373 | 4,606,381 |
| 212 | 898,000 | 912,997 | 27,528,121 | 4,431,129 |
| 128 | 563,428 | 578,425 | 27,193,549 | 4,096,557 |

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
- M5 の見込み（量っていない）: 002 の表 §5.2 は、上界 400,087 で 1 MiB を越えた公開 1,796、要約は U-F だけ、どの公開でも「U-F の byte − 3,882 − 越えた量 ≥ 78,710」。案 1 の上界 448,668 は ＋48,581 なので、同じ式で 30,129 残り、U-F だけで入る見込み。案 2 の 825,011 は ＋424,924 で、78,710 を越えるので U-F のほかも要約になる見込み。
- 配送の前に統合担当が、量り直した M5 の公開に実装の後の上界を足して数え直す（AC06 (3)。止める条件は 001・002 と同じ）。
- `part: "rows"` の 1 応答は 32 行で最大 55,008 ＋ 包み。65,536 に入る。

## 6. C0・S1・M0 へ送る物（003 では決めない）

- C0: 見出しの名前「地震 24時間」と件数（DS-QROW-41）、区切りの行（DS-QROW-40）、先頭 5 ページの送り（DS-QROW-43・46）と 5 ページ目の 1 行（DS-QROW-44。N は DS-OPEN-144 の仮の形 ＝ `heldRows` − 閉じたカードに出た行）、開いたカードの最後の 1 行（DS-QROW-45。N ＝ `droppedOld`）、訓練の小見出し（DS-QROW-47〜49）、押せる行の見分け（DS-QROW-50）、1 ページ 6 件の最大（DS-QROW-51）、名前の箱（DS-LAYER-58）、`maxPages` の値と仕組み（P4-DS-AC05 (7)）、55 行を越える日の閉じたカード。
- S1: 閉じた地震 24時間のカードの一巡は先頭 5 ページ。
- M0: 分布を消すのは、選んだ行が wire と `part: "rows"` の両方から無くなったとき（DS-MAP-66）。上の中央の日付（DS-MAP-99・100）、「震源に関する情報」の札（DS-MAP-98）。
- 範囲に入れない: 作者の新しい要望（2026-12-14 21:1x、左右の列のカードの格納と、格納中の緊急の報の横からのトースト）。

## 7. ほかの契約・計画・spec の字で、改める必要がある所（改めていない。配送で統合担当が当てる）

印を足したのは 001・002 の JSON だけ（«» で引かれていない行の中に「P4-UQ-QUAKE-ROWS-003〔起草〕で改める」を足した。行の数は変えていない）。下はどれも字を変えていない。

| 契約・文書 | 所 | 改める中身 |
|---|---|---|
| P4-UQ-QUAKE-ROWS-001 | RET-01、AC01 (1)、AC05 (1)、AC07、AC09、表 §2.8〜§2.10・§7 | 9 行 → 24 時間・256 行、wire の上限、計算量、旧の経路 |
| P4-UQ-QUAKE-ROWS-002 | RET-01、AC03、AC09・表 §0.1、AC05、AC07、表 §2.16 | 日 → 24 時間、組の時刻、件数 ＝ 組の数、D-CARRY は日の切替えが無くなり当たらない |
| P3-UNIT-Q-001 | P3-C7-SEM-04、P3-C7-DAILY・DAILY-BASIS（reconstruction/contracts/p3-seismic-unit.json:649 «3ea97a577888848a»〜:653） | 0 時で空にしない、行と組ごとの期限 |
| P4-DISPLAY-WIRE-001 | AC03（表 §1.2 の「区分ごとに 9 行」）、AC09（当日の件数）、AC16、表 §5.6、`WireDetailRequest` | 55 行・混ぜた順、24 時間の件数、`heldRows`・`droppedOld`、`part: "rows"` |
| P4-DISPLAY-CAPACITY-001 | AC06（区分ごとに 9 行）、AC01・AC07 の `NEW_PATH_FIXED_BOUND` | 55 行、448,668 |
| P4-DISPLAY-CAPACITY-002 | AC06（27 行） | 55 行 |
| P4-DISPLAY-SHELL-001 | AC05 (7)、AC08 (11) | C0 の発注で宣言（§6） |
| 表示設計 spec | DS-OPEN-130（保存と配信の分け方と、記録が退去した行が残る） | 作者の答えの後に閉じる |
| P4 発注計画 | :124 の「区分ごとに 9 行」、計画 §2.3 の表（DS-OPEN-109） | 003 を足す |

«» の付け直し: 実装で行が動く file を引く «» は、`seismic-unit.ts` 78 本、`display-wire.ts` 43 本、`owner-runtime.ts` 22 本、`view-projector.ts` 22 本、`p4-display-wire.types.ts` 8 本、`p3-seismic-unit.types.ts` 3 本、`p4-display-wire-max.mjs` 1 本（6aca117b で数えた）。行の数を変えない書き方で動く本数を減らし、残りは配送で付け直す。

## 8. 既存の試験で期待が変わる所（起草の見込み、行は開いていない）

- `reconstruction/test/seismic-unit/quake-rows.test.ts`・`quake-rows-002.test.ts`: 9 行・日の切替え・件数 ≥ 組・D-CARRY の段。
- `seismic-unit.test.ts`・`seismic-capacity.test.ts`・`seismic-expiry-view.test.ts`: 版の字、`dayKey`、器の値。
- `seismic-fixture.ts`・`display-wire-fixture.ts`・`shared-runtime.test.ts`: 版の字と空の履歴の形。
- `display-wire.test.ts`: 型の最大の行と wire の行の並び。
- `reconstruction/test/disaster/runner.ts`: `"earthquake.recent": 4` の数え（:658 の行）は wire か view の行の数を読む見込み。読んでいない。
- `reconstruction/test/recovery/recovery-host.test.ts`・`reconstruction/test/eew-e01/run.mjs` は grep で当たったが、変数の名の `recent` で、daily を読まない。

## 9. 読んだ範囲

- 材料の点検（repo 外）、表示設計 spec の DS-QROW-40〜52・DS-MAP-66・DS-MAP-98〜101・DS-OPEN-130・144・DS-LAYER-58、ハンドオフ 2026-12-14 夜の表（19:36・20:12・20:19・20:53）、図の記録 c3・c4（prep-1214/notes）。r2 の記録は上の中央の表示（M0 の領分）で、003 の条文には使っていない。
- `seismic-unit.ts` の :30〜:80・:98〜:106・:126〜:152・:186〜:215・:305〜:338・:355〜:362・:386〜:396・:398〜:486・:625〜:720・:868〜:878・:1185〜:1240・:1384〜:1393・:1598〜:1621・:1665〜:1672、`display-wire.ts` の :640〜:705・:736〜:745、`owner-runtime.ts` の :80〜:86・:834〜:842・:852〜:870・:876〜:890・:1014〜:1034、`view-projector.ts` の :455〜:475・:797〜:800、`p4-display-wire.types.ts` の :75〜:86・:131〜:171、`p3-seismic-unit.types.ts` の :155〜:167、`p4-display-wire-max.mjs` の :80〜:100・:150〜:183。
- 001・002 の JSON（decisionBranches・RET・RES・AC の字）と 002 の表 §0.1。

## 10. 未決

- Q-UQR3-WIRE（作者）: §2.7 の案 1・2。
- Q-UQR3-ROWS-SITE（統合担当、発注前）: `part: "rows"` の応答を組み立てる場所（§2.8）。`reconstruction/src/runtime/composition-root.ts` が投影の state（`this.projection`）を持ち、詳細の要求は `reconstruction/src/http-sse/http-sse.ts` から owner へ渡る。この経路は読んでいない。
- Q-UQR3-RECORD（統合担当）: §2.10 の B を採るなら要る数え。
