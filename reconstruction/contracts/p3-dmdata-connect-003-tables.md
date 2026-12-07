# P3-DMDATA-CONNECT-003 の表

契約の本文は `p3-dmdata-connect-003.json`。
この file は、条文どおりに実装したときの列のたどり（§1）、実接続で確かめること（§2）、配送で統合担当が改める原文（§3）を表にしたもの。
条文は推奨の案（P3-DC3-D-SOURCE=A・P3-DC3-D-LEGACY=A ほか）で書き、作者の裁定 P3-DC3-D-LEGACY=A・P3-DC3-D-LIVE-PLACE=B（2026-12-07）と合う。
統合担当の起草案の 7 本は、2026-12-07 の発注前点検で推奨の A に確定した（P3-DC3-D-WAITING-AGE は同じ日に C で確定、Q-DC3-BASEOID）。実接続の確かめ（2026-12-07）の結果は §4。

## 1. 自分でたどった列（起草 2026-12-07、1 巡目のレビューで改め）

「上限」は P3-DC3-AC02 の上限（契約の一覧から読んだ合計、読めなければ 4）。
「数え」は open の全部から、この試行で DELETE に成功した自分の id を除いた本数。waiting は数えない（P3-DC3-D-WAITING-AGE=C、統合担当の確定 2026-12-07。dmdata は waiting を上限に数えない、§4）。
「止める者」は、手元の数えが外れたときに上限を越えた接続を止めるもの。V5（2026-12-07）では上限を越えた POST は 409 で断られ、既にある 4 本は 15 秒切られなかった（1 回の観測。旧築 `src/dmdata/rest-client.ts:661` のコメントの「他デバイスが切断される」と食い違う）。4409 は未観測（V6）。§4。

| # | 列（時刻つき） | 条文どおりの動き | 同じプロセスの接続が 2 本になるか | 数え違い | 止める者 |
|---|---|---|---|---|---|
| L1 | 21:00:00 POST を送った後に答えが無い（結果不明）。dmdata に waiting の W（start 21:00:00、id は受け取っていない）が残りうる | W は waiting なので数えない。21:00:05 の試行（n=1）は open の数え＋1 が上限以内なら POST、越えれば容量で断り、10・20・40・60 秒の待ちへ | ならない。W の ticket は誰も持っていない（結果不明の答えを読んでいない）ので W は open にならない | なし（dmdata も W を数えない、§4） | —（W は作って 33〜38 分で一覧から消える、V3） |
| L2 | 21:00:00.000 GET status=open（S は waiting）→ 21:00:00.050 S が open に移る → GET status=waiting | S を数えない（open の一覧に出ていない）。waiting は数えないので、両方の一覧に出て二度数えることは無い | ならない | 1 本少ない | 409（V5）で断られ、次の試行で数え直す |
| L3 | 21:00:00 一覧に自分の前の id 21 がある → DELETE が成功 → 同じ試行で POST | id 21 が open なら数えから外して POST（今の C2 と同じ順、本契約は変えない）。DELETE の成功は dmdata の数えに反映し終えたことを示さない（V7 では open の DELETE の 204 の 1 ms 後に送った POST が通った、1 回）。id 21 が waiting なら DELETE は 404 で一覧に残る（V4）が、waiting は数えないので数えは変わらない | ならない（id 21 は閉じた。waiting の 21 は ticket を誰も使わない） | dmdata が open の 21 の DELETE をまだ数えていなければ 1 本少ない | 409（V5）。旧築 `src/dmdata/rest-client.ts:661` は「他デバイスが切断される」と書く（V5 の 1 回では切られなかった） |
| L4 | 21:00:00 POST が通る（ownSocketId=40）→ WS が open → error frame の code 4409 → 同じ受信の中でもう 1 つ 4409 の error frame → close | 1 つ目で WARN dmdataConnectionCapacityExceeded を 1 行、印にその WS を覚え、terminate は今のまま。2 つ目は close の前に onFrame に届く（§1.1 の probe: 1 回の write で届いた 2 つは 20 回中 20 回とも 2 つ目も message になった。host.ts:410 の socket === ws はまだ真）が、印がその WS なので WARN を書かない（emit と terminate は今のまま）。close で dispatchLost（start が来ていないので lostConnections は増えない）、lastFailure は capacity、timer を 1 本（scheduleReconnect の「timer があれば張らない」）。次の試行で 40 が一覧にあれば DELETE、無ければ忘れる | ならない。close の後に reconnect() が来ても timer を止めて試行を 1 本始めるだけ（P3-DC2-AC05 (c)） | なし | — |
| L5 | 21:00:00 POST が通り WS が open → error frame は無く、close frame の code 4409 で閉じる | error frame の 4409 と close frame の 4409 が同じ受信で届いたときは、terminate の後でも close の code は 4409（§1.1 の probe で 20 回中 20 回）で、印がその WS なので close の側も WARN を書かない。error frame が無いときは、:411 の行に並べた close の listener が、停止中でなく socket === ws で印がその WS でないときだけ印を立て WARN を 1 行、:418 が lastFailure を capacity にする。timer を 1 本。open の前の拒否は ws が close の code を 1006 にする（ws の _closeCode の既定。close frame の code は open の後の receiver だけが書く）ので、今どおり network（V6 は実接続で未観測） | ならない | open の前の拒否は capacity と見分けない | — |
| L6 | stop() が試行の途中に来る | 上限は起動の 1 回の契約の一覧（cli.ts）で読むので、host の試行に新しい await は無い（P3-DMDATA-NO-CONTRACT-002 で、一覧・DELETE・socket.start のどれかが 402 を返した試行に契約の一覧の await が 1 つ入る。待つ前と待った後に停止を確かめる）。一覧の await の後の停止の確かめ（host.ts:370）は今のまま。cli の一覧を待つ間の終了の要求は P3-NC-AC02 (5) のまま host を起こさない | ならない | なし | — |
| L7 | 契約 2 区分（上限 2）。旧築が 1 本、ほかの端末が 1 本 open。21:00:00 に新築を起こす | 2＋1 > 2 なので容量で断る。POST は送らず、5・10・20・40 秒、60 秒×10、その後 120 秒で試行を続ける（1 試行に一覧 2 本）。どれかが閉じれば次の試行で繋がる | ならない | なし | — |
| L8a | 設定の区分と契約の一覧の有効な区分の共通部分が空（items が空、isValid が全部 false、または設定の区分がどれも有効でない） | cli.ts:349 で共通部分を取り、:350 で「有効な契約区分がありません。…」の Refusal、host を起こさず終了 code 1（P3-NC-AC02 (3) のまま）。timer は 0 本 | ならない | なし | — |
| L8b | 設定の区分と有効な区分の共通部分があり、isValid が true の項目の connectionCounts の合計が 0 | connectionLimit 0 を host に渡す。一覧が空でも毎回 0＋1 > 0 で容量で断り、L7 の待ちで試行を続ける | ならない | 契約 0 件の基本の枠や、0 の項目があっても繋げる枠があるなら、繋げるのに繋がない | V1 で基本の枠は観測できなかった（作者のアカウントは有効な区分 4 つ、各 1）。AC01 は改めない |
| L9 | 同じアカウントの新主（fleq-a）と新副（fleq-b）が 21:00:00 の同じ数秒に試行。上限 2、ほかに 0 本 | 両方が 0＋1 ≤ 2 で POST、合計 2 で収まる。上限 1 なら両方の POST が通りうる（dmdata は waiting を数えないので、POST の時はどちらも open でない。記録の D3 は作って 3〜11 秒の waiting 2 本がある所で POST 200）。上限を越えるのは後から WS を開く方 | ならない（プロセスごとに 1 本） | 同時の試行は互いを数えない | 文書の字では後から開く WS の 4409（実接続で未観測、V6）。片方が open になった後の POST なら 409（V5） |
| L10 | 上限 2。旧築が 1 本、新築 0 本。21:00:00 旧築が切れる → 21:00:01 新築の試行（一覧に旧築が無い）→ 21:00:02 旧築の POST | P3-DC3-D-LEGACY=A: 新築は 0＋1 ≤ 2 で繋がり、旧築の POST も合計 2 で通る。上限 1 なら旧築の POST は 409 になり（V5）、新築が閉じるまで旧築が繋がらない | ならない | 旧築の繋ぎ直しの数秒の間、旧築の分が一覧に無い | 誰も止めない（P3-DC3-D-LEGACY=A、作者の裁定 2026-12-07。残存リスク (1)） |
| L11 | 一覧の応答の Date ヘッダが無い、または waiting の start が読めない形 | 数えに Date も start も使わない（P3-DC3-D-WAITING-AGE=C）ので、振る舞いは変わらない | ならない | なし | — |
| L12 | waiting が一覧に 100 件を越えて残る（REST は通り WS がすぐ失敗する障害の間、試行ごとに POST が waiting を 1 本作り、DELETE は 404 で消せない） | waiting の一覧に nextToken が付き一覧の失敗。open が 0 本でも POST を送らずに待ちを繰り返す | ならない | — | waiting は作って 33〜38 分で消える（V3）が、待ちの式（5・10・20・40 秒、60 秒×10、その後 120 秒）では最初の 38 分で 28 本ほど作り、手動の reconnect と他のプロセスの分でさらに増えるので、100 件に届かないとは言えない。頁送りは見送る（P3-DC3-D-PAGE=A、残存リスク (7)、§4） |
| L13 | waiting の作成から 300 秒（ticket の期限）の境目 | waiting は経過に依らず数えないので、境目で振る舞いは変わらない。timer を足さない | ならない | なし | — |
| L14 | 上限 1（契約 1 区分）、ほかの端末が 1 本 open。21:00:00 に新築を起こす → 21:10:00 に作者が契約を足して枠が 2 になる | P3-DC3-D-SOURCE=A: 上限は起動の 1 回で読んだ 1 のまま。自動の繋ぎ直しも、手動の reconnect()（host.ts:649 で timer を止めて試行を始めるだけ）も、1＋1 > 1 で断り続ける。新築を起こし直すと 2 で読み直して繋がる | ならない | 少なく数える（繋げるのに繋がない） | — |
| L15 | 上限 1（実の枠）、ほかの端末が 1 本 open。起動の契約の一覧が 403 か、connectionCounts が整数でない | P3-DC3-D-NULL-LIMIT=A: 上限を 4 で数え、1＋1 ≤ 4 で POST する。逆に実の上限が 5 以上の人では、open 4 本で空きがあっても 4＋1 > 4 で見送る | ならない | 多く数える（実の枠を越えて POST）。実の上限が 5 以上なら少なく数える（繋げるのに繋がない） | 409（V5、1 回の観測）。旧築のコメントは、ほかの端末が切られると書く |

### 1.1 ws の probe（2026-12-07、loopback、repo の ws 8.19.0、Node 26.12.1）

client（ws の WebSocket）は 1 個目の message の handler の中で terminate() を呼び、close までに届いた message の数を数えた。server は ws の WebSocketServer で、connection の時に送る。各 20 回。

| server の送り方 | 結果 |
|---|---|
| 4409 の error frame 2 つを ws の Sender.frame で作り、連結した Buffer を connection の request の socket（req.socket）に 1 回 write | 2 個が 20 回 |
| ws.send を await なしで 2 回 | 1 個が 7〜12 回、2 個が 8〜13 回（2 回走らせた） |
| 4409 の error frame と close frame（code 4409）を連結して 1 回 write | message 1 個・close の code 4409 が 20 回 |

送り方で結果が変わるので、P3-DC3-T03 (e) は 1 回の write で送る。

## 2. 実接続で確かめること（P3-DC3-D-LIVE-PLACE の後、発注の前）

確かめる順（P3-DC3-D-LIVE-PLACE=B、作者の裁定 2026-12-07 07:06。2026-12-07 07:35〜07:43 と 08:15:09〜08:15:29 の 2 回の窓で行い、結果は §4）:
旧築を動かしたままの間は GET だけにする（V1、V8、V2 のうち既にある open の項目の start の書式と Date ヘッダの形）。
socket を作る試し（V2 の waiting の start、V3〜V7）は、旧築を止めた窓の中で、最初の POST の直前に open と waiting の両方の一覧を読み、自分のほかに 0 本であることを確かめてから行う。
一覧を読んだ後に作者の別の端末が繋ぐ競合は、両方の一覧を読んでも防げない。窓の間は作者の別の端末を起こさない。
上限に届いているアカウントで socket を作ると、旧築 `src/dmdata/rest-client.ts:661` の書く場面（他の端末の切断）になりうる。
POST の答えと WS の届き方は別々に記録する。409 で ticket が得られず V6 に届かないなら、V6 は「未観測」と残す。
窓を閉じる条件: 旧築を起こす前に、自分の試しの socket を全部 DELETE し、open と waiting の両方の一覧で自分の試しの socket が 0 本になったのを確かめる。消えないもの（V3・V4 の結果しだい）が残っても旧築は起こす（受信を止めたままにしない）。
窓の記録は 2 つに分ける。窓の完了（全部 DELETE し、両方の一覧で自分の試しの socket が 0 本、旧築を起こした時刻）と、復旧できなかった場合（残った本数と id、旧築を起こした時刻、旧築が繋ぎ直せたか〔Pi の旧築の接続の表示と一覧の open〕）。復旧できなかった場合は作者に報告する。
V5・V7 で他の端末の socket が切られたら、その結果を添えて作者に P3-DC3-D-LEGACY を聞き、AC・試験・allowedPaths を合わせてから発注する（P3-DC3-D-ORDER）。

文書の字は 2026-10-11 の調べ（子 dmdata-socket-research、公式の文書の原本の HTML、docs の lastUpdate 2026/10/8）の引用だけで、repo の中には無い。
旧築の型（`src/types.ts` の ContractItem）にも connectionCounts は無い。

| # | 確かめること | socket を作るか | 結果ごとに改める条文 |
|---|---|---|---|
| V1 | GET /v2/contract の items[].connectionCounts の型と値（作者のキーで、合計が契約した区分の数と合うか）。isValid が false の項目の値。契約 0 件の基本の枠。個人の契約の追加オプション（接続数を増やすもの）が契約の一覧に項目として出て connectionCounts に足されるか。キーに contract.list の権限が無いときの答えの番号 | 作らない | 数でない・合計が区分の数と合わない → AC01 の読み方を改める。基本の枠がある → AC01 の合計に足す（表 L8b）。追加オプションが一覧に出ない → 上限が少なく出るので AC01 を改めるか作者に聞く。権限が無いと 403 → 今の P3-NC-D-LIST-FAIL のまま（上限 4 で続ける、表 L15）で足りるかを確かめる |
| V2 | GET /v2/socket の items[].start の書式（末尾に Z か ±hh:mm が付くか。waiting では作成の時刻か）と、応答の Date ヘッダが IMF-fixdate（例 Mon, 07 Dec 2026 12:05:00 GMT）か | open の項目の書式と Date の形は作らない。waiting の start は 1 本作る（窓の中） | Date が IMF-fixdate でない・start に offset が無い・start が作成の時刻でない → AC02 の経過の求め方を改める（今の条文では数え続ける側になり、表 L11 の形で繋がらないことがある） |
| V3 | 期限切れの waiting（作成から 300 秒を越えたもの）が一覧に残るか、いつ closed になるか・消えるか。枠を使うか（300 秒の後に上限ちょうどで POST が通るか） | 残り方は 1 本作る。枠を使うかは上限まで作る（窓の中） | 枠を使い続ける → 300 秒で数えから外すのをやめ、AC02 と残存リスクを改める。一覧に残り続ける → P3-DC3-D-PAGE を見直す |
| V4 | waiting の socket への DELETE の答え（2xx か 404 か、その後の一覧） | 1 本作る（窓の中） | 2xx・404 以外 → P3-C2 の RES-02 の DELETE の成功の定義を改める |
| V5 | 上限ちょうどで POST したときの答え（HTTP の番号、409 なら本文と Retry-After の有無）と、ほかの socket が切られないか（POST の答えと、ほかの socket の一覧の変化を別々に記録） | 上限まで作る（窓の中） | 409 でなくほかの socket が切られる → 手元の数えを外したときに旧築が切れるので、AC02 の数え方を保守側へ改める（作者に聞く）。409 に Retry-After が付く → P3-DC3-D-409 の「Retry-After は読まない」を見直す |
| V6 | 4409 の届き方: error frame の形（error.code か code か）、open の後の close frame の code か、open の前の handshake の拒否（HTTP の答え）か | 上限まで作る（窓の中）。POST が 409 で ticket が得られなければ届かないので「未観測」と残す | open の前の拒否なら、handshake の答えを capacity に分ける条文を足すかを決める（今は network）。AC06 で読む所を届いた形だけに絞るのは任意 |
| V7 | 自分の socket を DELETE した直後に POST したとき、dmdata がまだ数えているか | 上限まで作る（窓の中） | 数えている → 旧築の awaitSocketCleanup と同じ待ちを足すかを作者に聞く |
| V8 | GET /v2/socket?status=open&limit=100 と status=waiting&limit=100 の答えの形（limit を付けても今と同じ形か） | 作らない | 形が違う → AC04 を改める |

確かめない（理由つき）:
同じ appName の socket を 2 本作ったときの dmdata の扱いは確かめない。本契約の数えは appName を問わず全部を数え（P3-C2-OWNERSHIP）、新築は旧築と異なる appName を使う（spec §10.1）ので、扱いが条文に効かない。
REST の 429（呼び出しの頻度の上限）は確かめない。本契約は REST の呼び出しを足さず（P3-DC3-D-SOURCE=A。1 試行に一覧 2 本・start 1 本のまま、120 秒の段で 1 日 1,440 本）、429 は今の failed と Retry-After の待ち（P3-DC2-AC01）のまま。

## 3. 配送の commit で統合担当が改める原文（P3-DC3-AC09）

| 原文 | 今の字 | 改め |
|---|---|---|
| spec :166 | dmdata の同時接続枠は最大4本。 | 契約の一覧で isValid が true の項目の connectionCounts の合計で決まる（P3-DMDATA-CONNECT-003）。読めないときは 4 |
| spec :2111 | dmdataの最大4本という入力上の前提を採る。 | 上限は契約の一覧から読む（P3-DMDATA-CONNECT-003）旨に |
| spec :2113 | 旧主・旧副・新主・新副を合算して4本以内。 | 合算して上限以内（P3-DC3-D-LEGACY=A、作者の裁定: 旧築の分を取り置かず、一覧に出ている間だけ数える） |
| p3-dmdata-connect.json :75 | P3-C2-START-UNCERTAIN の A「次のPOSTは通常の容量確認（openとwaitingの合計+1が4以内、AC02(3)）」 | 「P3-DMDATA-CONNECT-003 の P3-DC3-AC02 の上限と数え」に（結果不明の後も 4 で固定しない） |
| p3-dmdata-connect.json :125 | objective の「4本以内」 | 「上限以内（P3-DMDATA-CONNECT-003）」に |
| p3-dmdata-connect.json :246 | RES-02 の (i)「4本の上限を超えない」 | 「上限（P3-DMDATA-CONNECT-003 の P3-DC3-AC02）を超えない」。DELETE の成功（404 を含む）は今のまま、waiting への DELETE は 404 で一覧に残り（dmdata は waiting を枠に数えない）、既に閉じた接続への DELETE も 404 で一覧から消えている（どちらも成功と同じ扱い。V4、2026-12-07 の 2 つの窓）旨を足す |
| p3-dmdata-connect.json :251・:255 | RES-03 の target「open and waiting dmdata sockets of all appNames including the one to start」と scope「+1して4を超えるならstartしない。waitingを数えるのは安全側の暫定」 | target は open の socket に（waiting は一覧を取るが数えない）。scope は上限と open だけに（P3-DC3-D-WAITING-AGE=C。「waitingを数えるのは安全側の暫定」は、dmdata が waiting を数えないと分かったので外す）。limit は P3-DMDATA-CONNECT-003 |
| p3-dmdata-connect.json :320 | AC01 の dmdata-rest.ts の説明「一覧はid（有限の整数）・appName（string\|null）・status・classificationsだけへ射影」「socket startの結果は成功・失敗・結果不明の3つ」 | start の結果に容量の不足（409、P3-DC3-AC05）を足す（射影は変えない） |
| p3-dmdata-connect.json :332 | AC02 の (3)「+1が4を超えるなら」 | P3-DC3-AC02 の上限と数えに |
| p3-dmdata-connect.json :368 | AC05 の「errorフレームはWARN dmdataErrorFrame（countなし）を入れてから既存どおりterminateする」 | code 4409 の error frame は WARN dmdataConnectionCapacityExceeded（P3-DC3-AC06）の例外を足す |
| p3-dmdata-connect.json :443・:484 | 旧 T02 の「openとwaitingの合計が4件（waiting側だけに件数がある場合を含む）」と、試験の「一覧（openとwaiting）の合計+1が4以内ならPOSTし、4を超えるなら」 | P3-DC3-AC02 の上限と数えに（試験の mock は connectionLimit を省くので 4 のまま通る。P3-DC3-D-WAITING-AGE=C で「open の合計」に。旧 T02 の「（waiting側だけに件数がある場合を含む）」の括弧は外す） |
| p3-dmdata-connect.json :493 | 試験の「一覧の射影がid・appName・status・classificationsだけ」「形の読める非2xxが失敗」 | start の 409 は容量の不足（P3-DC3-T02）の例外を足す（射影の字は変えない） |
| p3-dmdata-connect.json :564 | 残存リスク「dmdataがそれらを失効させるまでEEWの受信が再開しない」 | waiting は作って 33〜38 分で一覧から消え、dmdata は waiting を枠に数えない（2026-12-07 の 2 つの窓、§4）。P3-DC3-D-WAITING-AGE=C で waiting を数えない旨に |
| p3-dmdata-connect-002.json :255 | AC01 の「その試行の REST の失敗の答えに retryAfterMs があれば、その値を…使う」 | start の 409 は容量の不足で Retry-After を読まず、式の待ち（初回 5 秒）の例外を足す（今は failed で、Retry-After: 90 なら 90 秒待つ） |
| p3-dmdata-connect-002.json :295 | AC03 の (3)「capacity（:384）」「REST の failed で answered が true なら dmdata」「open の後の close…は network」 | capacity に start の 409（P3-DC3-AC05）と WS の 4409（P3-DC3-AC06）を足す |
| p3-dmdata-connect-002.json :424 | 試験の「capacity（4 本の上限）」 | 「capacity（上限、P3-DMDATA-CONNECT-003）」に |
| p3-dmdata-no-contract.json :80 | P3-NC-D-LIST-FAIL の「contractedClassifications が null を返すとき」 | 戻りの形が { classifications, connectionLimit } になった旨（null の意味は変えない） |
| p3-dmdata-no-contract.json :253 | P3-NC-AC01 の「ほかは今の failed」「listSockets・closeSocket・startSocket の 3 本がこの refusal を通る」 | startSocket だけは refusal の前に 409 を容量の不足に分ける（一覧・DELETE の 409 は failed のまま）旨を足す |
| p3-dmdata-no-contract.json :264 | P3-NC-AC02 の (2)〜(4)・(7) の contractedClassifications の戻り（区分の配列・[]・null） | 戻りが { classifications, connectionLimit } \| null になり、(3) の起動を拒む条件は設定の区分と有効な区分の共通部分が空のとき（cli.ts:349・:350）、(7) の形の確かめは今のまま |
| p3-dmdata-no-contract.json :470 | Q-NC-PARTIAL の「接続の上限（4）に 1 本の余り」 | 「接続の上限（契約の一覧の合計、P3-DMDATA-CONNECT-003）に 1 本の余り」に。Q-NC-PARTIAL は 2026-12-07 の窓で確かめた: 契約していない区分を含む申し込みは 402「No contract. [telegram.forecast]」（§4）。結果を Q-NC-PARTIAL に写して閉じる。402 のときに立てるとある「繋ぎ直しの前に契約の一覧を取り直す契約か文の改訂」は本契約の外で、統合担当が別に決める |

改めない（理由つき）:
p3-dmdata-connect.json の :12・:71 は、spec :2113 の範囲（4 本）を引いた理由の字で、spec の改めで足りる。
:406 は 2026-10-05 に済んだ確かめ（P3-C2-AC09）の判定の字で、その日の上限の前提の記録として残す。

本文を改めた行を引く他の契約の «»（2026-12-07 に reconstruction/contracts/ と docs/specs/ を数えた。配送で付け直す）:
spec :2111・:2113 → p3-dmdata-connect.json :334・:335。
p3-dmdata-connect.json :320 → p3-clock-check.json :362。
p3-dmdata-connect.json :332 → p3-dmdata-connect-002.json :385。
p3-dmdata-connect.json :368 → p3-lifetime-and-eew-gate.json :437。
p3-dmdata-connect.json :443・:484 → p3-dmdata-connect-002.json :387・:388。
ほかの改める行を引く «» は 0。

## 4. 実接続の確かめの結果（2026-12-07、P3-DC3-D-LIVE-PLACE=B）

記録は `~/dev/fleq-vault-archive/2026-12-07-absent/dc3-live/` の get-1.json（07:18:15 の GET）・window.log（1 回目の窓の 86 行）・get-2.json（07:43:41 の GET）・window2.log（2 回目の窓の 38 行）・waiting-watch.txt（07:48〜08:13 の 5 分ごとの見張り）。API キー・ticket・IP は伏せてある。
時刻は JST（記録は UTC）。id は試しの socket（appName fleq-probe）。
1 回目の窓は window.log の begin 07:35:16 から legacy-started 07:42:59、2 回目の窓は window2.log の begin 08:15:09 から legacy-started 08:15:29。どちらも最初の POST の直前の両方の一覧は 0 本。

| # | 観測（window.log の行。2 回目の窓は window2.log の行） | 改めた条文 |
|---|---|---|
| V1 | GET /contract は契約していない区分も isValid false で返し、全部の項目に connectionCounts（区分は 1、追加オプション websocket.plus2・websocket.plus5 は 2・5、どちらも isValid false）。isValid true は 4 項目で各 1、合計 4。基本の枠・権限の無いキーの答え・有効な追加オプションは未観測 | なし |
| V2 | start は末尾 Z のミリ秒つき、Date は IMF-fixdate。waiting 9124164 は POST を 07:35:16.553 に送り start 22:35:16.571Z（作成の時刻）。open 9124166 は start 22:35:26.313Z で ws-open 07:35:26.323（WS の open の時刻）（3〜4・11〜13・20 行） | なし |
| V3 | 作って 300 秒を過ぎた waiting（07:40:39 の一覧で 9124165 は 314 秒、9124164 は 322 秒）も status waiting・end null で残る（21 行）。2 本は 08:08:53 の見張りまで残り、08:13:53 の見張りで消えていた（作ってから 33〜38 分。消えた時刻はこの 5 分の間までしか分からない、waiting-watch.txt） | WAITING-AGE・PAGE の reason、残存リスク (3)・(7) |
| V4 | waiting への DELETE は 404「Socket ID not found.」で一覧に残る（7〜9 行、07:41:07〜07:42:49 の 11 回の再試も 404）。open への DELETE は 204 で、その WS に error frame `{ type: 'error', error: 'Closed by user.', code: 4808, close: true }` と close 4808（30〜32 行）。client が 1000 で閉じた接続への 2 秒後の DELETE は 404 で、open の一覧から消えていた（43〜50 行、window2.log 27〜35 行） | AC02（waiting と閉じた接続の 404）、表 §3 の :246 |
| V5 | D4: open 3＋waiting 2（314・322 秒）で POST 200（22 行）。E: open 4＋waiting 2 で POST 409「The maximum number of simultaneous connections is full.」、Retry-After 無し、socket は増えない（27 行）。open の 4 本は 07:40:55 まで 15 秒切られなかった（28〜29 行、1 回の観測）。2 回目の窓は下の表 | D-409 の reason、AC03・AC07 (4)・AC09、残存リスク、表 §1 の止める者 |
| V6 | 409 で ticket が出ず WS を開けないので、4409 は未観測 | D-4409 の reason、T03 に 1 行 |
| V7 | open 9124166 の DELETE の 204 を 07:40:58.321 に受け、07:40:58.322 に送った POST が 07:41:00.212 に 200（送った時の一覧は記録に無く、open 3＋waiting 2 は推定。応答を待つ間に D1 の close 4808 が届いた。30〜33 行） | outOfScope の反映の待ち、表 L3、残存リスク (4) |
| V8 | status=open・waiting の limit=100 の有無で答えの形は同じ（responseId・responseTime・status・items）、nextToken 無し。waiting の項目は ticket に字が入り ipAddress は null（形の比べは get-1.json・get-2.json、waiting の項目は get-2.json だけ。get-1.json の waiting は 0 件） | なし |
| Q-NC-PARTIAL | classifications [telegram.earthquake, telegram.forecast]（forecast は isValid false）の POST は 402「No contract. [telegram.forecast]」、Retry-After 無し、socket は増えない（5〜6 行） | 表 §3 の :470 |

1 回目の窓の終わりは P3-DC3-D-LIVE-PLACE の B の「復旧できなかった場合」の形: waiting 2 本（9124164・9124165）が DELETE 404 で残ったまま（84 行）旧築を起こし（07:42:59）、旧築 fleq-rpi500 は 07:43:02 に open で繋ぎ直した（get-2.json の start）。作者への報告は判断カード 2026-12-07-003-旧築と上限の数え方.md。2 本は 08:13:53 までに消えた。
2 回目の窓の終わりは「窓の完了」の形: 繋いだ 4 本を client が閉じ（08:15:26）、DELETE は 4 本とも 404、両方の一覧で 0 本（08:15:29、window2.log 35〜36 行）を確かめて旧築を起こした。

上限と waiting（2 つの窓の記録から決まる）:

| 窓 | 送った時の一覧 | POST の答え |
|---|---|---|
| 1 回目 D3（07:35:27.733、14〜17 行） | open 2、waiting 2（作って 11 秒・3 秒）。送る前の一覧は記録に無く、ws-open と 20 行の一覧からの推定 | 200 |
| 1 回目 D4（07:40:39、22 行） | open 3、waiting 2（314 秒・322 秒） | 200 |
| 1 回目 E（07:40:40、27 行） | open 4、waiting 2 | 409 |
| 1 回目 F（07:40:58、33 行） | open 3、waiting 2。送った時の一覧は記録に無く、29 行の一覧と D1 の DELETE からの推定（応答を待つ間に D1 の close 4808 が届いた） | 200 |
| 2 回目 G1〜G4（08:15:09〜08:15:16、3〜22 行） | open 0〜3、waiting 0 | 4 本とも 200 |
| 2 回目 G5（08:15:16.765、23 行） | open 4、waiting 0 | 409「The maximum number of simultaneous connections is full.」 |

上限は 4 本で、isValid true の connectionCounts の合計（V1）と同じ。
waiting は、作って間もないもの（D3）も期限切れのもの（D4・F）も上限に数えられない。
G1〜G4 の 4 本は G5 の 409 の後の 08:15:26 まで切られなかった（window2.log 25〜26 行）。

積もる場面（統合担当の読み）: REST は通り WS がすぐ失敗する障害の間は、試行ごとに POST が waiting を 1 本作り、次の試行の DELETE は 404 で消せない（V4）。waiting は作って 33〜38 分で消えるが、待ちの式（5・10・20・40 秒、60 秒×10、その後 120 秒）では最初の 38 分で 28 本ほど作り、手動の reconnect と他のプロセスの分でさらに増える。waiting の一覧の 100 件（P3-DC3-D-PAGE）に届かないとは言えず、届けば open が 0 本でも nextToken で一覧の失敗になり POST しない（表 L12）。dmdata は waiting を数えないので 409 にはならない。
