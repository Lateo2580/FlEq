# P4-DISPLAY-CLOSE-FLUSH-001 の設計の表 r2（表示を閉じるときの最後の 1 通）

- 起草: 2026-12-01 22:41（date の値。起草の子 r0）。基点 a5a32d40196b65cdcfc6c5e9dbfe659e9aff72cc（main と同じ）。行番号と anchor はこの HEAD の値。baseOid は割り当てない（unassigned）。
- r1: 2026-12-01 23:04。r0（951449ce、契約の 2 file だけなので src と試験の行は a5a32d40 と同じ）へのレビュー 2 本（ヘルツ 条件付き GO、契約適合 条件付き GO）を当てた（対応は §11）。判断カードの行は親がカードに裁定の行を足した後の番号（r0 から +2）。
- r2: 2026-12-01 23:13。r1（ff9d45f0）へのレビュー（契約適合 GO、ヘルツ thread 01a231e0 条件付き GO の P2 1・P3 1）を当てた（対応は §11）。
- 発注前点検（2026-12-01 23:1x）: 統合担当の起草案 4 本（LIMIT・STOP-CAP・PLACE・PATHS）を推奨どおりの案 A で確定した（レビュー〔ヘルツ Astra high thread 01a231e0 の r2 GO、契約適合の r1 GO〕の後、JSON の Q-DCF-PRECHECK）。baseOid は 6bc51a1e58e3bc293d649391bf46b4df1390e731（r2 が main に入った commit。a5a32d40 からの差は本契約の 2 file だけで、src と試験の行は同じ）。下の〔起案〕は確定した 4 本の出どころの印として残す。
- 配送（2026-12-01、実装 a368c382・試験の精度 1a4d9c07 の上）: 表 §6.1 の原文改訂を当て、§6.2 の host.ts:606 の «» を実装の後の字に付け直した（JSON の Q-DCF-DELIVERY）。«» の無い host.ts・http-sse.ts・試験の行番号は起草の基点（a5a32d40）の行で、実装の後の行ではない（http-sse.ts は :417 の後に行が足された）。
- 改める元: P4-DISPLAY-CAPACITY-001（以下 B1）の AC04 (7) の残存と、P4-DISPLAY-SHELL-001（以下 S0）の AC02 (6) の残存の字。どちらの file も本契約では変えない（配送で統合担当が当てる、§6）。
- 材料: 判断カード `2026-12-01-表示を止めるときの最後の1通.md`（repo 外。「カード:n」はその n 行目）。子 close-probe の実走（Mac の loopback、補助の script は repo の外の final-msg.cjs・big-final.cjs・big-final2.cjs・hwm.cjs・tick.cjs。起草の子は script を読んだが走らせていない）。
- 記号: 〔作〕は作者の「」の字で裏の取れる所、〔起案〕は起草の子が置いた案（発注前点検で統合担当が確定する）。

## 0. 結論

- host の closeServer（`reconstruction/src/host/host.ts` の :606〜:610）は、`flushWire` の後、接続を切る前に、新しい経路の客のうち送信が待ちの客（`blocked`）だけを、drain するか切れるまで期限つきで待ち、その後に `setImmediate` を 1 回待つ（ここまでが判断カードの推奨 B で、P4-DCF-D-FLUSH=B〔作〕）（P4-DISPLAY-CLOSE-FLUSH-002 で、書き込みの途中の bytes がある客にも広げた。足した客は drain を待たず、その書き込みの終わりか切断まで同じ期限で待つ）。
- 期限の値は待ちの始まりから 2,000ms。停止を始めた後は、停止の要求から `STOP_LIMIT_MS`（30,000ms）と worker の終了段の期限（`root.workerCloseByRealMs`、composition-root.ts:1665）の早い方を越えない。closeServer は settle を始める時点でこの 2 つを読む（P4-DCF-D-LIMIT・P4-DCF-D-STOP-CAP、〔起案〕）。
- 待ちは http-sse の新しい口 `settleWire` に置く（客の組と `blocked` は http-sse が持つ）。closeServer は閉じ方の全部の入口なので、停止・REPL の closeDisplay・起動の失敗・開く途中の停止の全部に当たる（P4-DCF-D-PLACE・P4-DCF-D-PATHS、〔起案〕）。
- 画面の見た目は変わらない。書き終えてから切る客が増えるだけで、届くことは保証しない。

## 1. 場面と今のコードの答え

時刻は例。新しい画面を 1 つつないだまま、22:00:00.0 に止める。

| 場面 | 今（a5a32d40） | 本契約の後 |
|---|---|---|
| S1 停止の完了の公開（composition-root.ts:992、:1786 の project）の後に要約の保存（:1797）を待ち、その後に closeDisplay（host.ts:536） | 詰まっていない客には届く（保存の待ちの間に書き出しが回る。カード:71、読んだ。走らせていない） | 同じ |
| S2 書いた直後に、同じ同期の処理で closeServer が close する | 届かない（子の実走 tick.cjs・final-msg.cjs。nextTick か setImmediate を 1 回挟めば届いた） | その書き込みの終わり・切断・期限のどれかまで待ち、その後に setImmediate を 1 回待ってから end で閉じる（届くことは保証しない）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた） |
| S3 保留（1,000ms）がある間に REPL の closeDisplay、停止の完了の前の例外、起動の失敗で closeServer が `flushWire` する | flush の書き込みの直後に同じ同期の処理で destroy し、どの客にも届かない（カード:74、読んだ） | 詰まっていない客は、その書き込みの終わり・切断・期限のどれかまで待ち、その後に setImmediate を 1 回待ってから end で閉じる（届くことは保証しない）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた） |
| S4 2 MB の公開の直後に最後の 1 通（読み続けている客。2 MB の write は false を返し、最後の 1 通は waiting に入る） | 届かない（子の実走 hwm.cjs・カード:49） | drain の処理が waiting を書き、その書き込みが終わるまで待ってから切る（P4-DISPLAY-CLOSE-FLUSH-002 で改めた） |
| S5 受信の止まった客（drain が来ない） | 届かない | 待つ客の全部の待ちが P4-DCF2-AC01 (2) で終わるか（書き込みの終わりか切断）、期限か、の先に起きた時点まで待って切る。write が false になってから 3 秒より長くたっていた客は、既存の 5 秒の timer（http-sse.ts:327・:331）が期限より先に切る。期限か切断までに drain と待ちの 1 通の書き込みの終わりが来なければ、その 1 通は取り消されうる（残存、§5）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた） |

## 2. 決めること

### 2.1 待つか・どう待つか（P4-DCF-D-FLUSH、〔作〕B）

カード:34〜:38 の推奨 B を、作者の言葉「判断事項については、推奨で進めてください。」（2026-12-01 22:2x）で採る。
裁定はカード:10 に記録されている（「→ 推奨 B。このカードの推奨を B に直した後の言葉。受ける契約は P4-DISPLAY-CLOSE-FLUSH-001。」）。frontmatter の status は「裁定済み（2026-12-01 22:2x、推奨 B）」（カード:5）。
〔作〕が裏付けるのは、推奨の字のカード:34〜:38（「例 2 秒」を含む）まで。
カード:55 の期限の字（5 秒より短く、停止の全体 30 秒を越えない）はカード §3 の字で推奨の字の外なので、統合担当の決めの根拠として引く（統合担当の起草の依頼も同じ制約を書いた）。
期限の値・停止の上限の渡し方・置き場・当てる閉じ方・待つ客の決め方は〔起案〕。

| 案 | 詰まっていない客 | 詰まった客 | 止めるのが遅れる時間 |
|---|---|---|---|
| A setImmediate を 1 回待つだけ | 届く（Mac で 4 MB まで。Linux は走らせていない） | 届かない（S4 も落ちる） | ほぼ 0 |
| **B 待ちの客だけ期限つきで待ち、setImmediate を 1 回（〔作〕）** | 届く | 期限内に drain すれば届く | 普段ほぼ 0（子の実走で 0.1〜2.0ms）、止まった客があれば期限まで |
| C 今のまま | S2・S3 で届かない | 届かない | 0 |

### 2.2 期限の値（P4-DCF-D-LIMIT、〔起案〕A 2,000ms）

- 上の制約: 遅い客を切る 5,000ms（http-sse.ts:24 の `SLOW_CLIENT_MS`。カード:55 の §3 の字）より短い。REPL の command の期限 5,000ms（repl.ts:14 の `COMMAND_DEADLINE_MS`）の中で `display close` が答えられる。停止では値だけでは足りず、worker の終了段の期限（段の開始から 5 秒、shared-runtime.ts:187、spec:889 の終了処理 5 秒）を §2.3 の上限で越えない。
- 下の制約: 読み続けている客の待ちは子の実走で 0.1〜2.0ms（Mac の loopback、65,537 byte〜4 MB）。Pi は測っていない。
- A 2,000（カード:34 の例）。B 1,000 は Pi の余りを半分にする。C 4,000 は REPL の 5 秒の期限に近く、close の他の処理と合わせて「5 秒以内に終わりませんでした」を出しうる。

### 2.3 停止の上限の渡し方（P4-DCF-D-STOP-CAP、〔起案〕A）

停止の finally の close には期限が 2 つ掛かる。

1. 停止の全体 30 秒（host.ts:32 の `STOP_LIMIT_MS`、spec:889）。カード:55（§3 の字、推奨の字の外）と統合担当の起草の依頼も同じ制約を書いた。
2. worker の終了段の期限。shared-runtime.ts:187 が段の開始＋5 秒と全体の期限の早い方にし、composition-root.ts:1715 がそれを実時間の `workerCloseBy` にする。host.ts:532 の `until`（`root.workerCloseByRealMs ?? requestedReal + STOP_LIMIT_MS`）はこの段の期限。

段の中の要約の保存（composition-root.ts:1741）だけで段の 5 秒を使い切れる（review-regressions.test.ts:680〜:686）。
その後に :1786・:992 で完了の版を公開し、host.ts:534 で `until` まで owner を待ち、:536 で閉じる。
r0 の上限（停止の要求＋30 秒だけ）では、使い切った段にさらに最大 2 秒を足す。
r1 の案 A（:532 の行の中で `stopBy` を短くする形）では、既に始まった settle の期限は短くならない（ヘルツ thread 01a231e0 の場面）。

| 時刻 | 起きること |
|---|---|
| t=0 | worker の終了段が始まる（composition-root.ts:1715。段の期限 t=5、全体の期限 t=30） |
| t=4.8 | 客がつなぐ。最初の write が false で blocked（http-sse.ts:355・:328〜:331、既存の切断の予定 t=9.8） |
| t=4.9 | 並行の closeDisplay が :633〜:638・:606 を通る。r1 では stopBy=30 を渡し、settle の期限は t=6.9 |
| t=5 | 要約の保存（:1741）が段の期限で切れ、停止の finally の :532 が stopBy を 5 にする。:536 の closeDisplay は queueDisplay（:612〜:616）で先の close を待つ |
| t=6.9 | 先の settle が期限で終わり、停止がやっと閉じる（段の期限を 1.9 秒越える） |

r2 は closeServer が settle を始める時点で `root?.workerCloseByRealMs`（既存の getter）も読み、`Math.min(stopBy, root?.workerCloseByRealMs ?? Infinity)` を渡す。上の場面では t=4.9 の settle の期限が t=5 になる。
- 始める時点の 1 回の読みで足りる理由: settle を時刻 s に始め、段が時刻 g＞s に始まると、段の期限は min(g＋5 秒, 全体の期限)。g＋5 秒は settle の期限（s＋2 秒以下）より後なので、効きうるのは全体の期限だけで、それは `stopBy` が持つ。
- :532 の行の中の `Math.min` は外した（無くても壊れるものが無い）: `until` の前の項は settle の始めに読む `workerCloseByRealMs` と同じ、後の項（`requestedReal + STOP_LIMIT_MS`）は `stopBy` と同じ。
- root は :103 で `let` 宣言、:174（:155 の try の中）で代入する。:174 の前に起動が失敗して :201 に来ると未設定で、その時は段も始まっていない。`root?.` で読み、無ければ Infinity にする（理由を 1 行のコメントに）。

| 案 | 字を変える行 | 付け直す «» | 違い |
|---|---|---|---|
| **A** host の変数 `stopBy`（初めは Infinity）を :91 の行の中で宣言し、:517 の行の中で `stopBy = requestedReal + STOP_LIMIT_MS`。closeServer は `settleWire(Math.min(stopBy, root?.workerCloseByRealMs ?? Infinity))` | :91・:517・:606 | :606 を引く S0 の表 :343 の 1 本 | 停止の要求の後の全部の閉じ方（停止の間の REPL の closeDisplay を含む）に全体の上限が掛かる |
| B 全体の上限を closeDisplay(stopByMs?) → closeServer(open, stopByMs?) と引数で渡し、:536 を `closeDisplay(requestedReal + STOP_LIMIT_MS)` に。段の期限は A と同じく closeServer が始める時点で読む | :536・:606・:633・:638 | :536 を引く B1 の JSON :359・S0 の JSON :423・S0 の表 :346、:606 の S0 の表 :343 の 4 本。S0 の JSON :416 の (7) の「:92・:95・:96・:179・:526・:536・:629 は変えない」に注記が要る | 全体の上限が呼ぶ所に見える。停止の間の REPL の closeDisplay には全体の上限が掛からない |
| C 上限を置かない | :606 | 1 本 | 段の期限も全体の期限も越えうる |

- A・B はどちらも、settle を始めた時点の min(段の期限, 停止の要求＋30 秒) を期限にする。段の期限が過ぎていれば待たず、setImmediate の 1 回だけ。
- A の宣言の置き場: closeServer は :201（起動の失敗）から startRuntime の途中に呼ばれるので、:209 より後の `let` を読むと TDZ で投げる。host.ts:589 の P3-CLI-D-O2-HOST-LINES と同じ制約で、startRuntime より前の :91 に置く（:91 はどの契約の «» も引かない。:99 は引かれる）。
- :532 は r2 で変えなくなった。どの契約の «» も引かず、本契約は AC03 で引き直した。
- 推奨 A: 付け直しが 1 本で、停止の要求の後の全部の閉じ方に上限が掛かる。

### 2.4 待ちを置く場所（P4-DCF-D-PLACE、〔起案〕A）

- A: http-sse の startDisplayServer の戻りに `settleWire(stopByMs?: number): Promise<void>` を足し、closeServer が `flushWire` の後・`close` の前に待つ。客の組（wireClients）と `blocked` は http-sse の中にしか無い。
- B: http-sse の `close()`（:258〜:262）の中で待つ。closeServer は `close()` を呼んだ直後に同じ同期の処理で `closeAllConnections()`（:608）を呼ぶので、close の中の待ちの前に socket が切れる。順を入れ替えるには :607・:608 を変えるが、2 行は p3-replay-watch.json:433・:434 が引く。試験が直接呼ぶ `server.close()`（display-capacity-sse.test.ts の T04・T05 など）の意味も変わる。
- 推奨 A。

### 2.5 当てる閉じ方（P4-DCF-D-PATHS、〔起案〕A 全部）

closeServer の呼び手は 4 つ: 起動の失敗（host.ts:201）、開く途中の停止（:625）、closeDisplay（:633〜:640。REPL と停止の finally の :536 から）。
- A: closeServer の中に置き、全部に当てる。S3 の REPL と起動の失敗の保留の 1 通も届く。
- B: 停止の finally だけ。closeServer に旗が要り、S3 の REPL の場面が残る。
- 推奨 A。開く途中の停止（:625）は publishWire の前なので客は書かれておらず、待ちは 0 で setImmediate の 1 回だけ。

## 3. 待ちの手順（JSON の P4-DCF-AC02・AC03 の元）

1. 待つ客を決めるのは closeServer の `flushWire` の後（flush の書き込み自体が false を返して `blocked` になる客を入れる）。wireClients を 1 回なめて `blocked` が真の客と、`blocked` でなく `response.writableLength` が 0 より大きい客を取り出し（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）、待つ間につないだ客は入れない。
2. 待つ客の判定は WireClient の `blocked`（write が false を返し、drain がまだ。:330・:348）と、`blocked` でない客の `response.writableLength` が 0 より大きいこと（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）。`waiting` はその間だけ空でない（:327）。`writableNeedDrain` は読まない（Windows の既定の highWaterMark 16 KiB でも、試験が write の結果を決めれば同じ答えになる。commit 46c957c3 の教訓）。
3. 1 つの客の待ちが終わるのは、次のどちらかが先に起きた時。(a) 書き込みの終わり: その客の待ちの書き込みが済んだ時点（`blocked` の客は、その客の `drain` の後に openWire の drain の処理 :345〜:349 が waiting を書いて `blocked` が偽のとき。また false なら `blocked` に戻るので、次の drain で (a) を当て直す。`blocked` でない客は、呼ばれた時点）までに書いた write の callback が全部返った時（その時点で `response.write("", callback)` を書き、その callback で終える。空の write の callback がそれより前の write の callback より後に来ることは Node v26.12.1 の実測で、source は読んでいない）、(b) その客の `close`（既存の 5 秒の遅い客の切断 :327・:331 や客の切断。close の処理 :351〜:354 が客を除く）。1 つの客の待ちは 1 回だけ終わり、callback が error で返っても終わりとして数える（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）。settleWire の drain の listener は openWire の listener より後に登録するので、呼ばれた時には waiting の書き込みが済んでいる（EventEmitter は登録の順に呼ぶ）。
4. 期限は `min(待ちの始まり + 2,000ms, stopByMs)`（performance.now の時計）。timer の遅れは `min(2_000, Math.ceil(stopByMs - performance.now()))` で、stopByMs が無ければちょうど 2,000（偽の時計は小数の遅れを切り捨てるので切り上げる。:74・:404 の `Math.ceil` と同じ）。待つ客の全部の待ちが P4-DCF2-AC01 (2) で終わるか（書き込みの終わりか切断）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）、期限か、の先に起きた時点で終える。期限が過ぎていれば待たない。待つ客が 0 なら timer を張らない（setTimeout を偽にした既存の試験に timer を足さない）。終えたら timer と listener を外す。
5. 待ちの後に `setImmediate` を 1 回待ってから戻る（待つ客が 0 でも、期限が過ぎていても）。S2・S3 の同じ同期の処理の destroy を避ける。
6. settleWire は客を切らず、保留・保留の timer・heartbeat・遅い客の timer（:327・:331）を変えない。切るのは今の `close()`（:259〜:261、変えない）と既存の遅い客の timer。旧の /events の客は待たない（T0 が経路ごと消す）。setImmediate の 1 回は旧の客の destroy の前にも入る。

## 4. 費用（JSON の P4-DCF-RES-01）

閉じる 1 回だけの処理。wireClients を 1 回なめる O(c)（c は新しい経路の客の数、`CLIENT_LIMIT` 8 以下、http-sse.ts:22）、待つ客ごとに listener 2 つ、timer は 1 つまで、setImmediate 1 回。drain 1 回ごとの確かめは O(1)。受信の経路（publishWire・writeWire）には何も足さない。

## 5. 狭めた後の残存（B1 の AC04 (7) と S0 の AC02 (6) の新しい字の元）

1. 期限（2,000ms。停止では停止の要求から 30,000ms と worker の終了段の期限の早い方）か、既存の 5 秒の切断までに 待ちの書き込みが終わらない客（blocked の客は drain の後の待ちの 1 通。D-UNBLOCKED=A なら、書き込みの途中の bytes がある blocked でない客のその書き込みを含む）の最後の 1 通は取り消されうる（期限で待ちを終えた客の 1 通は、その後の setImmediate 1 回の間に書き終わる余地がある。書き終わっても頁に届くことは保証しない。P4-DCF2-AC02 (2)）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）。
2. worker の終了段の期限を要約の保存などで使い切った停止では待たない（setImmediate の 1 回だけ）。その時に blocked の客（D-UNBLOCKED=A なら書き込みの途中の bytes がある blocked でない客も）の最後の 1 通は取り消されうる（setImmediate 1 回の間に書き終わる余地がある。書き終わっても頁に届くことは保証しない。P4-DCF2-AC02 (2)）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）。
3. 受信の止まった客で、最後の write が true を返したが、bytes が highWaterMark より下で Node の中に残っている客は、`blocked` でないが書き込みの途中の bytes がある客として、drain を待たず、待ちの始まりの時点までに書いた write の callback を直ちに、同じ期限まで待つ。期限までに待ちの書き込みが終わらなければ、その 1 通は取り消されうる（書き込みが終わった後も届くことは保証しない。閉じるのは end。Mac の headless Chrome で確かめ、Pi の Chromium では走らせていない）（P4-DISPLAY-CLOSE-FLUSH-002 で改めた）。
4. 待つ間につないだ客は待たない（つないだ時に最後に公開した 1 通を書く、:355）。
5. close の後に root が作った版は届かない（server が null。S0 の AC02 (6) のまま）。
6. 子の実走は Mac の loopback だけ。Pi（Linux）で走らせていない。CI の reconstruction の job は ubuntu-latest（.github/workflows/test.yml:23）と windows-latest（test-windows.yml:9）で試験を回すが、Pi の Chromium の受け方とは別。

## 6. ほかの契約の字で改める所（配送で統合担当が当てる。行を足さず、行の中で改める）

### 6.1 原文の改訂

新しい B1 の字（以下「新 (7)」）: 「。表示を閉じるとき（host の closeServer）は、送信が待ちの客の drain を期限（2,000ms。停止を始めた後は停止の要求から 30,000ms と worker の終了段の期限の早い方まで）まで待ち、setImmediate を 1 回待ってから切るので、停止の最後の snapshot が届かないのは、期限か既存の 5 秒の切断までに drain しない客、最後の write が true を返したまま受信の止まった客、待つ間につないだ客だけ（残存。Pi〔Linux〕では走らせていない。P4-DISPLAY-CLOSE-FLUSH-001 で狭めた）」

| file:行 | 今の字（抜き書き） | 改めた字の案 |
|---|---|---|
| reconstruction/contracts/p4-display-capacity.json:352（AC04 (7)） | 「、停止の最後の snapshot が close までに詰まった客へ届かないことはありうる（残存）」 | 新 (7) に替える |
| reconstruction/contracts/p4-display-capacity.json:116（Q-DC-DELIVERY の remaining） | 「停止の最後の 1 通が close までに届かないことがある（AC04 (7)）」 | 末尾に「（P4-DISPLAY-CLOSE-FLUSH-001 で期限までに drain しない客などに狭めた）」を書き足す |
| reconstruction/contracts/p4-display-capacity.json:588（artifactRequirements） | 「停止の最後の snapshot が close までに詰まった客へ届かないことはありうる」 | 同じ書き足し |
| reconstruction/contracts/p4-display-capacity-tables.md:122（§4.3 の残存） | 「残存: 停止の最後の snapshot が close までに詰まった客へ届かないことはありうる（close は client を切る）。」 | 「残存」に続けて新 (7) と同じ中身に改める |
| reconstruction/contracts/p4-display-shell.json:196（実装のレビューの #12） | 「#12 closeServer の flush が書くのは詰まっていない client まで（AC02 (6)、§6）。」 | #12 の句の末尾に「（P4-DISPLAY-CLOSE-FLUSH-001 で、待ちの客の drain を期限まで待つ形に改めた）」 |
| reconstruction/contracts/p4-display-shell.json:211（Q-DS-DELIVERY の remaining） | 「詰まっている客には保留が届かない（AC02 (6)）」 | 末尾に「（P4-DISPLAY-CLOSE-FLUSH-001 で、期限までに drain する客には届く形に改めた）」 |
| reconstruction/contracts/p4-display-shell.json:416（AC02 (6) の「保証しない場合（残存）」） | 「書き込みが詰まっている客（前の write が false を返し drain を待つ客）には保留は書かれず、その客の待ちに置かれるまでで、close の destroy で届かない（P4-DC-AC04 (7) の残存。統合担当の決め 2026-11-25 21:3x、r10-items.md の #12）。最後の write が false を返した客には、書いた直後の destroy で届かないことがある（P4-DC-AC04 (7) と同じ）」 | 「書き込みが詰まっている客（前の write が false を返し drain を待つ客）には保留はその客の待ちに置かれ、closeServer は期限（2,000ms。停止を始めた後は停止の要求から 30,000ms と worker の終了段の期限の早い方まで）か既存の 5 秒の切断までその客の drain を待ってから切る。それまでに drain しない客と、最後の write が true を返したまま受信の止まった客と、待つ間につないだ客には届かないことがある（届くことを保証しない。P4-DC-AC04 (7) の残存。統合担当の決め 2026-11-25 21:3x、r10-items.md の #12。P4-DISPLAY-CLOSE-FLUSH-001 で狭めた）」。同じ行の (7) は STOP-CAP=A なら改めない（:536 を変えず、(7) の「:92・:95・:96・:179・:526・:536・:629 は変えない」はそのまま成り立つ）。B なら (7) の末尾に「（:536 は P4-DISPLAY-CLOSE-FLUSH-001 で行の中を改めた）」 |
| reconstruction/contracts/p4-display-shell.json:762（P4-DS-T09 の behavior） | 「(d) 停止で、close の前に最後に書かれた 1 通が保留の分を含む（…）」 | 入れる。(d) の句の末尾に「（P4-DISPLAY-CLOSE-FLUSH-001 の T01 で、客が切断までに受けた最後の 1 通が close の前に最後に書かれた版と同じことを足した）」。同じ it に期待を足すので、S0 の T09 の behavior の字を今の試験と揃える |
| reconstruction/contracts/p4-display-shell-tables.md:343（§6 の :606 の行） | 「close の前に保留を、詰まっていない client に書く」 | 末尾に「P4-DISPLAY-CLOSE-FLUSH-001 で、flush の後に settleWire（待ちの客の drain を期限まで、setImmediate 1 回）を待つ形に改めた」 |
| reconstruction/contracts/p4-display-shell-tables.md:347（§6 の停止の close の前の flush） | 「書き込みが詰まっている客（…）には保留は書かれず、…close の destroy で届かない（…）。最後の write が false を返した客には、書いた直後の destroy で届かないことがある」 | :416 の案と同じ字に改める |
| reconstruction/contracts/p4-display-shell-tables.md:423（§9 の closeServer の flushWire の行） | 「停止の完了の前の例外や並行した closeDisplay で保留が消える」 | 末尾に「。書いた直後の destroy と詰まった客の分は P4-DISPLAY-CLOSE-FLUSH-001 の settleWire」 |
| reconstruction/contracts/p4-display-shell-tables.md:622（r10 の #12） | 「closeServer の flush が書くのは詰まっていない client まで」 | 末尾に「（P4-DISPLAY-CLOSE-FLUSH-001 で期限まで待つ形に改めた）」 |

- STOP-CAP=B のときだけ足す: reconstruction/contracts/p4-display-shell-tables.md:346 の「変えない行」の :536 に同じ注記。
- 探した範囲: `git grep` で reconstruction/contracts と docs/specs の「詰まっ」「closeServer」「close までに」「close の destroy」「最後の 1 通」「最後の snapshot」（2026-12-01 22:4x、a5a32d40）。上の表のほかに当たったのは、旧築・端末・地震の記録の「詰まる」と、B1 の :74・:261 と表 :114（drain の後に最新が届く、の字で、改めなくても成り立つ）。docs/specs の当たりは端末の出力（cli-terminal-output.md:5・:28）と気象の後回しの案（reconstruction-p0-contracts.md:3166）で、表示を閉じる話ではない。S0 の JSON :196・:762 は r1 で足した（契約適合の P3）。
- 上の行を «» で引く契約は 0 本（`git grep` で p4-display-capacity と p4-display-shell の JSON・表の行の引用を数えた。引かれているのは JSON の :19・:91・:408・:417・:487・:575 と表の :13・:28・:29・:64・:65・:181・:187・:224・:322・:455・:488 で、上の行と重ならない）。

### 6.2 «» の付け直し（配送の commit、統合担当）

| 変える行 | 引いている所 | 案 |
|---|---|---|
| reconstruction/src/host/host.ts:606 «5a39ddf9bd9f31cd» | reconstruction/contracts/p4-display-shell-tables.md:343 | A・B・C とも |
| reconstruction/src/host/host.ts:536 «6a1da25a695ded94» | reconstruction/contracts/p4-display-capacity.json:359、reconstruction/contracts/p4-display-shell.json:423、reconstruction/contracts/p4-display-shell-tables.md:346 | B のときだけ |

- host.ts の :91・:517・:633・:638 と http-sse.ts の :268・:270 はどの契約の «» も引かない（:268・:270 は同じ字の行が 3 つあり引けない）。
- 本契約の JSON の evidenceRefs は、実装で変えない行だけを引く。この表の §6.2 の 2 本の «» は起草の時の行の字で、実装の後に配送で付け直すか «» を外す（本契約の表も付け直しの対象）。

## 7. 変えてよい行の範囲（実装）

- `reconstruction/src/host/host.ts`: 行の中の書き換えだけ。行を足さない（:539 から後を多くの契約が引く）。STOP-CAP=A なら :91（`stopBy` の宣言）・:517（停止の要求で `stopBy` を置く）・:606（`async`、`flushWire` の後に `await open.settleWire(Math.min(stopBy, root?.workerCloseByRealMs ?? Infinity))`）。:607・:608・:609 は変えない（:607・:608 は p3-replay-watch.json:433・:434 が引く）。:103・:201・:532・:534・:536・:625・:633〜:640 は変えない（STOP-CAP=B なら :536・:633・:638 の行の中）。
- `reconstruction/src/http-sse/http-sse.ts`: 待ちの関数と期限の定数は file の末尾（:417 の後）に足す。返す object の `settleWire` の欄は :268 か :270 の行の中。:269 は変えない（p4-display-shell.json:429 が引く）。:417 より前に行を足さない（:24・:161・:258・:264・:325〜:355・:363・:413 を他の契約が引く）。`close()`・`writeWire`・`openWire`・`publishWire`・`flushWire` は変えない。
- 試験: reconstruction/test/screen/host.test.ts の P4-DS-T09 (d) の同じ it と :206 のコメント、listen（:128〜:147）の返り値に接続の成立を見る欄（T01）、reconstruction/test/display-wire/display-capacity-sse.test.ts の末尾の新しい describe（T02・T03）。ほかの既存の試験の期待を変えない。

## 8. 試験

| 試験 | 受入条件 | 場所と中身 | 今のコードで |
|---|---|---|---|
| T01 | AC01 | screen/host.test.ts の P4-DS-T09 (d) の同じ it に、客（`listen`）の受け取りの期待を足す（試験を足さない）。it の名前は慣習（`P4-DS2-T02 …` の形）に合わせて P4-DCF-T01 と P4-DCF-AC01 を入れる。各場面で、通常の版を送る前に客の接続の成立（応答の header を受けた）を待つ（listen は header を待たずに返る）。closeDisplay・stop・stopThrows の後に接続が切れるまで待ち、客が切断までに受けた最後の完全な snapshot の sequence が、既存の `lastWritten`（:240、destroy の前にサーバーが最後に書いた版）の sequence と一致することを合格の条件にする（最初に当たる held〔:226〜:231〕との比べでは、正常停止の複数の公開の後の版の欠けを見分けられない）。既存の `held.weather` の期待は残す。:206 のコメントを改める | closeDisplay・stopThrows は落ちる見込み（S3。同じ形の S2 は子の実走、host の S3 は読んだだけ）。stop は届く見込み（S1、読んだ。走らせていない） |
| T02 | AC02 | display-capacity-sse.test.ts の新しい describe。本物の socket で読み続ける客（`recordWrites` を使わない。true に変えると blocked が立たない）に、2,000,000 字以上の版を urgent で公開し、続けて小さい版を urgent で公開し、`await server.settleWire()` の後に `await server.close()`。客が小さい版の id を受ける。T02 は本物の socket の受け取りを見る | settleWire が無いので落ちる。setImmediate 1 回だけ（案 A）では落ちる（S4、子の実走 hwm.cjs） |
| T03 | AC03 | 同じ describe。偽の setTimeout・clearTimeout と `recordWrites`。単調の時計は reconstruction/test/uf-public/uf-detail-http.test.ts:160 の形で制御する（node:perf_hooks の `performance.now` を試験の変数 `now` に差し替え、偽の時計を進めるたびに `now` も同じだけ進める。http-sse は node:perf_hooks を import するので〔:6〕、toFake に performance を入れても効かない）。期限を作る側と http-sse が読む時計はどちらも `now`（controlled は :37〜:40 の形、drain は :243 のように試験が emit する）。客 2 つ。(e) controlled にする前の `settleWire()` は時計を進めずに終わる。1 つを controlled にして urgent で 2 回公開する（waiting を持つ）。(a) `settleWire()` は 1,999ms では終わらず 2,000ms で終わり、controlled の客を切らない。もう 1 つの客は公開の版を書かれている (b) 正の短い `stopByMs`（`now + 500`）では 499ms で終わらず 500ms で終わる (d) 過ぎた `stopByMs`（`now - 1`）では時計を進めずに終わる (c) controlled を外して drain を emit すると、期限の前に時計を進めずに終わり、終わる前に waiting の版が書かれている。偽の時計の合計は 5,000ms より前に収める。`vi.getTimerCount()` は (d)(e) で timer が増えないことの確かめだけに使う | settleWire が無いので落ちる |

- 試験の答えは本物の write の返り値に依らない（T02 は 2 MB の write がどの OS でも false を返す、T03 は controlled の false で決める。Windows の 16 KiB）。
- host の期限の算術（`stopBy` と `root?.workerCloseByRealMs` の早い方）は試験にしない（owner や要約の保存で段を止める場面が要る）。実装の diff で読んで確かめる。

## 9. 足す仕組みと、無いと何が壊れるか

| 足す物 | 無いと何が壊れるか |
|---|---|
| http-sse の `settleWire` と期限の定数 2,000ms | 送信が待ちの客の drain を待てず、S4 の読み続けている客にも最後の 1 通が届かない |
| `settleWire` の終わりの setImmediate 1 回 | S2・S3 で、書いた直後の同じ同期の処理の destroy で、詰まっていない客にも届かない |
| host の `stopBy`（STOP-CAP=A） | 停止の finally の待ちが worker の終了段の期限と停止の全体 30 秒を越えうる（カード:55、shared-runtime.ts:187） |

## 10. 読んだ範囲と、確かめられなかったこと

- 開いた行: host.ts の :20〜:40・:88〜:100・:185〜:215・:500〜:540・:600〜:664、http-sse.ts の全部、composition-root.ts の :140〜:145・:978〜:995・:1690〜:1697・:1708〜:1745・:1780〜:1800、shared-runtime.ts の :180〜:192、review-regressions.test.ts の :676〜:688、repl.ts の :12〜:14・:361〜:366、p3-cli-repl.types.ts:104、spec p0 の :889・:1385〜:1392、screen/host.test.ts の全部、display-capacity-sse.test.ts の全部、B1 の JSON（:44〜:110・:351〜:380・:470〜:500）と表 §4.3・§4.4、S0 の JSON の :196・:211・:416・:762 と表 §6・§9、.github/workflows の test.yml・test-windows.yml、子の補助の script 5 本、判断カード（r1 で :1〜:21・:34〜:38・:49・:55・:68・:71・:74・:86 を読み直した）。
- 確かめられなかったこと: 子の実走は Mac の loopback だけで、Pi（Linux）では走らせていない。受信の止まった客に B を当てた実走は無い。起草の子は補助の script を走らせていない（数は子 close-probe の報告とカード:68 から）。S1 で今のコードが届くことは読んだだけ。

## 11. r1 の対応（r0〔951449ce〕へのレビュー 2 本）

| 指摘 | 対応 |
|---|---|
| ヘルツ H1（P2）期限が 2 つある | 当てた。STOP-CAP の A・B を min(`until`, 停止の要求＋30 秒) に、AC03 (2)・DLV-01・§2.2・§2.3・§5 の 2 を改めた。shared-runtime.ts:187・composition-root.ts:1715・:1741・review-regressions.test.ts:680〜:686 を開いて確かめた |
| ヘルツ H2（P2）受信の止まった客が 2 秒より早く切れる | 当てた。AC03 (6)・DLV-01 の scope・表 §1 の S5・§3 の 3 と 4 を「待つ客の全部が drain か切断になるか、期限か、の先」に。既存の timer は変えない |
| ヘルツ H3（P2）T01 が最後の版の欠けを見分けられない | 当てた。T01 の合格の条件を `lastWritten.sequence` と客の最後の完全な snapshot の sequence の一致に、送る前に接続の成立を待つ形に |
| C1 カードの行が +2 | 当てた。全部 +2 にして中身で照らした。出どころにカード:10・:5、「下書きのまま」の 2 か所を今の事実に |
| ヘルツ P3（T03） | 当てた。(b) 正の短い stopBy、(c) 手で drain を起こして期限の前に戻る、を足し、getTimerCount は (d)(e) の資源の数の確かめだけに |

### 11.1 r2 の対応（r1〔ff9d45f0〕へのヘルツ thread 01a231e0 の条件付き GO。契約適合は GO）

| 指摘 | 対応 |
|---|---|
| P2 :532 で stopBy を短くしても始まった settle の期限は短くならない | 当てた。closeServer が settle を始める時点で `root?.workerCloseByRealMs`（composition-root.ts:1665）も読み、min に入れる。:532 の `Math.min` は外した（§2.3）。起動の失敗で root が未設定なら Infinity。STOP-CAP の A・B・reason、AC03 (2)、DLV-01、allowedPaths、§0・§2.3・§7・§8 を改めた。host.ts:103・:174・:532・:612〜:638、composition-root.ts:1664〜:1665・:1715 を開いて確かめた |
| P3 T03 (b) の実時間と偽の timer の混ざり | 当てた。uf-detail-http.test.ts:160 の `performance.now` の差し替えを再利用し、期限を作る側と http-sse の時計を同じ `now` にした。(b) は 499ms で未完了・500ms で完了 |
| 契約適合 1〜9 | 全部当てた。1 objective と §0 の括弧、2 S0 の JSON :196、3 :762 を入れる、4 新 (7) の残存を §5 と揃えた、5 :416 の案に残存と帰属、6 (7) の字を正しく引き STOP-CAP の後の形に、7 readPaths に 3 file（と shared-runtime.ts・review-regressions.test.ts）、8 T01 の it の名前、9 §6.2 を完全な path に |
