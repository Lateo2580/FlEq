# P3-DMDATA-CONNECT-003 の表

契約の本文は `p3-dmdata-connect-003.json`。
この file は、条文どおりに実装したときの列のたどり（§1）、実接続で確かめること（§2）、配送で統合担当が改める原文（§3）を表にしたもの。
条文は推奨の案（P3-DC3-D-SOURCE=A・P3-DC3-D-LEGACY=A ほか）で書いている。
統合担当の起草案の 8 本は、V1〜V8 の後に統合担当が確定する。

## 1. 自分でたどった列（起草 2026-12-07、1 巡目のレビューで改め）

「上限」は P3-DC3-AC02 の上限（契約の一覧から読んだ合計、読めなければ 4）。
「数え」は open の全部と、経過 300 秒以内か経過を読めない waiting から、この試行で DELETE に成功した自分の id を除いた本数。
「止める者」は、手元の数えが外れたときに上限を越えた接続を止めるもの。dmdata が 409・4409・他の端末の切断のどれで止めるかは未観測で、文書の字を書いている（V5・V6・V7）。

| # | 列（時刻つき） | 条文どおりの動き | 同じプロセスの接続が 2 本になるか | 数え違い | 止める者 |
|---|---|---|---|---|---|
| L1 | 21:00:00 POST を送った後に答えが無い（結果不明）。dmdata に waiting の W（start 21:00:00、id は受け取っていない）が残りうる | 21:00:05 の試行（n=1）は一覧の Date 21:00:05 で W の経過 5 秒なので数える。数え＋1 が上限を越えれば容量で断り、10・20・40・60 秒の待ちへ。Date − start が 300 秒を越えた後の試行では W を数えずに POST | ならない。W の ticket は誰も持っていない（結果不明の答えを読んでいない）ので W は open にならない | W が 300 秒の後も dmdata の枠を使うなら、手元は 1 本少なく数える | 文書の字では POST の 409（未観測、V5）。枠を使うかは V3 |
| L2 | 21:00:00.000 GET status=open（S は waiting）→ 21:00:00.050 S が open に移る → GET status=waiting（S は無い） | S を数えない。逆向き（両方の一覧に出る）は 1 本多く数えて容量で断り、次の試行で数え直す | ならない | 1 本少ない・多い | 少ない側は文書の字では 409（未観測、V5）。多い側は次の試行 |
| L3 | 21:00:00 一覧に自分の前の id 21 がある → DELETE が成功 → 同じ試行で POST | id 21 を数えから外して POST（今の C2 と同じ順、本契約は変えない）。DELETE の成功は dmdata の数えに反映し終えたことを示さない | ならない（id 21 は閉じた） | dmdata が DELETE をまだ数えていなければ 1 本少ない | 文書の字では 409。旧築 `src/dmdata/rest-client.ts:661` は「他デバイスが切断される」と書く（どちらも未観測、V5・V7） |
| L4 | 21:00:00 POST が通る（ownSocketId=40）→ WS が open → error frame の code 4409 → 同じ受信の中でもう 1 つ 4409 の error frame → close | 1 つ目で WARN dmdataConnectionCapacityExceeded を 1 行、印にその WS を覚え、terminate は今のまま。2 つ目は close の前に onFrame に届く（§1.1 の probe: 1 回の write で届いた 2 つは 20 回中 20 回とも 2 つ目も message になった。host.ts:410 の socket === ws はまだ真）が、印がその WS なので WARN を書かない（emit と terminate は今のまま）。close で dispatchLost（start が来ていないので lostConnections は増えない）、lastFailure は capacity、timer を 1 本（scheduleReconnect の「timer があれば張らない」）。次の試行で 40 が一覧にあれば DELETE、無ければ忘れる | ならない。close の後に reconnect() が来ても timer を止めて試行を 1 本始めるだけ（P3-DC2-AC05 (c)） | なし | — |
| L5 | 21:00:00 POST が通り WS が open → error frame は無く、close frame の code 4409 で閉じる | error frame の 4409 と close frame の 4409 が同じ受信で届いたときは、terminate の後でも close の code は 4409（§1.1 の probe で 20 回中 20 回）で、印がその WS なので close の側も WARN を書かない。error frame が無いときは、:411 の行に並べた close の listener が、停止中でなく socket === ws で印がその WS でないときだけ印を立て WARN を 1 行、:418 が lastFailure を capacity にする。timer を 1 本。open の前の拒否は ws が close の code を 1006 にする（ws の _closeCode の既定。close frame の code は open の後の receiver だけが書く）ので、今どおり network（V6 で handshake の答えを見る） | ならない | open の前の拒否は capacity と見分けない | — |
| L6 | stop() が試行の途中に来る | 上限は起動の 1 回の契約の一覧（cli.ts）で読むので、host の試行に新しい await は無い。一覧の await の後の停止の確かめ（host.ts:370）は今のまま。cli の一覧を待つ間の終了の要求は P3-NC-AC02 (5) のまま host を起こさない | ならない | なし | — |
| L7 | 契約 2 区分（上限 2）。旧築が 1 本、ほかの端末が 1 本 open。21:00:00 に新築を起こす | 2＋1 > 2 なので容量で断る。POST は送らず、5・10・20・40 秒、60 秒×10、その後 120 秒で試行を続ける（1 試行に一覧 2 本）。どれかが閉じれば次の試行で繋がる | ならない | なし | — |
| L8a | 契約の一覧に有効な区分が 0 件（items が空か isValid が全部 false） | cli.ts:349・:350 で「有効な契約区分がありません。…」の Refusal、host を起こさず終了 code 1（P3-NC-AC02 (3) のまま）。timer は 0 本 | ならない | なし | — |
| L8b | 有効な区分が 1 件以上あり、その connectionCounts の合計が 0 | connectionLimit 0 を host に渡す。一覧が空でも毎回 0＋1 > 0 で容量で断り、L7 の待ちで試行を続ける | ならない | 契約 0 件の基本の枠や、0 の項目があっても繋げる枠があるなら、繋げるのに繋がない | V1 で確かめる。結果しだいで AC01 を改める |
| L9 | 同じアカウントの新主（fleq-a）と新副（fleq-b）が 21:00:00 に同時に試行。上限 2、ほかに 0 本 | 両方が 0＋1 ≤ 2 で POST、合計 2 で収まる。上限 1 なら両方が最後の 1 本へ POST する | ならない（プロセスごとに 1 本） | 同時の試行は互いを数えない | 文書の字では後の方が 409（未観測、V5） |
| L10 | 上限 2。旧築が 1 本、新築 0 本。21:00:00 旧築が切れる → 21:00:01 新築の試行（一覧に旧築が無い）→ 21:00:02 旧築の POST | P3-DC3-D-LEGACY=A: 新築は 0＋1 ≤ 2 で繋がり、旧築の POST も合計 2 で通る。上限 1 なら旧築の POST は文書どおりなら 409 になり、新築が閉じるまで旧築が繋がらない（409 でなく他の socket が切られるかは V5） | ならない | 旧築の繋ぎ直しの数秒の間、旧築の分が一覧に無い | 誰も止めない（A の残存リスク (1)）。B なら新築は上限 − R で数える |
| L11 | 一覧の応答の Date ヘッダが無いか IMF-fixdate でない、または waiting の start が Z か ±hh:mm の付いた形でない（offset の無い字は手元の時刻帯で読まれるので読めないとする） | その waiting を数える（今のまま）。読めない waiting が一覧に残っている間は、試行を何度繰り返しても数え続ける。上限 1 なら繋がらないまま L7 の待ちで試行を続ける | ならない | 多く数える | 今の C2 の残存リスクのまま（V2） |
| L12 | 期限切れの waiting が一覧に 100 件を越えて残る | nextToken が付き一覧の失敗。POST を送らずに待ちを繰り返す | ならない | — | V3 で残り方を確かめる。残るなら P3-DC3-D-PAGE を見直す |
| L13 | 経過 300 秒の境目 | 経過がちょうど 300,000 ms なら数え、越えたら次の試行の一覧で外す。Date は秒で切り捨てられるので、経過は実より 1 秒未満短く出て数える側に倒れる。300 秒の経過は試行の中で一覧を読んだ時だけ比べ、timer を足さない（ticket の期限で試行を起こさない）。次の試行の時は P3-DC2-AC01 の待ちの式だけが決める | ならない | 境目の 1 秒未満だけ多く数える | — |
| L14 | 上限 1（契約 1 区分）、ほかの端末が 1 本 open。21:00:00 に新築を起こす → 21:10:00 に作者が契約を足して枠が 2 になる | P3-DC3-D-SOURCE=A: 上限は起動の 1 回で読んだ 1 のまま。自動の繋ぎ直しも、手動の reconnect()（host.ts:649 で timer を止めて試行を始めるだけ）も、1＋1 > 1 で断り続ける。新築を起こし直すと 2 で読み直して繋がる | ならない | 少なく数える（繋げるのに繋がない） | — |
| L15 | 上限 1（実の枠）、ほかの端末が 1 本 open。起動の契約の一覧が 403 か、connectionCounts が整数でない | P3-DC3-D-NULL-LIMIT=A: 上限を 4 で数え、1＋1 ≤ 4 で POST する | ならない | 多く数える（実の枠を越えて POST） | 文書の字では 409（未観測）。旧築のコメントのとおりなら、ほかの端末が切られる（V5） |

### 1.1 ws の probe（2026-12-07、loopback、repo の ws 8.19.0、Node 26.12.1）

client（ws の WebSocket）は 1 個目の message の handler の中で terminate() を呼び、close までに届いた message の数を数えた。server は ws の WebSocketServer で、connection の時に送る。各 20 回。

| server の送り方 | 結果 |
|---|---|
| 4409 の error frame 2 つを ws の Sender.frame で作り、連結した Buffer を connection の request の socket（req.socket）に 1 回 write | 2 個が 20 回 |
| ws.send を await なしで 2 回 | 1 個が 7〜12 回、2 個が 8〜13 回（2 回走らせた） |
| 4409 の error frame と close frame（code 4409）を連結して 1 回 write | message 1 個・close の code 4409 が 20 回 |

送り方で結果が変わるので、P3-DC3-T03 (e) は 1 回の write で送る。

## 2. 実接続で確かめること（P3-DC3-D-LIVE-PLACE の後、発注の前）

確かめる順（P3-DC3-D-LIVE-PLACE の推奨 B）:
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
| spec :166 | dmdata の同時接続枠は最大4本。 | 契約の一覧の connectionCounts の合計で決まる（P3-DMDATA-CONNECT-003）。読めないときは 4 |
| spec :2111 | dmdataの最大4本という入力上の前提を採る。 | 上限は契約の一覧から読む（P3-DMDATA-CONNECT-003）旨に |
| spec :2113 | 旧主・旧副・新主・新副を合算して4本以内。 | 合算して上限以内（P3-DC3-D-LEGACY の裁定の形） |
| p3-dmdata-connect.json :75 | P3-C2-START-UNCERTAIN の A「次のPOSTは通常の容量確認（openとwaitingの合計+1が4以内、AC02(3)）」 | 「P3-DMDATA-CONNECT-003 の P3-DC3-AC02 の上限と数え」に（結果不明の後も 4 で固定しない） |
| p3-dmdata-connect.json :125 | objective の「4本以内」 | 「上限以内（P3-DMDATA-CONNECT-003）」に |
| p3-dmdata-connect.json :246 | RES-02 の (i)「4本の上限を超えない」 | 「上限（P3-DMDATA-CONNECT-003 の P3-DC3-AC02）を超えない」 |
| p3-dmdata-connect.json :255 | RES-03 の scope「+1して4を超えるならstartしない。waitingを数えるのは安全側の暫定」 | 上限と経過 300 秒の waiting に。limit は P3-DMDATA-CONNECT-003 |
| p3-dmdata-connect.json :320 | AC01 の dmdata-rest.ts の説明「一覧はid（有限の整数）・appName（string\|null）・status・classificationsだけへ射影」「socket startの結果は成功・失敗・結果不明の3つ」 | 射影に start（string\|null）を足し、start の結果に容量の不足（409、P3-DC3-AC05）を足す |
| p3-dmdata-connect.json :332 | AC02 の (3)「+1が4を超えるなら」 | P3-DC3-AC02 の上限と数えに |
| p3-dmdata-connect.json :368 | AC05 の「errorフレームはWARN dmdataErrorFrame（countなし）を入れてから既存どおりterminateする」 | code 4409 の error frame は WARN dmdataConnectionCapacityExceeded（P3-DC3-AC06）の例外を足す |
| p3-dmdata-connect.json :484 | 試験の「一覧（openとwaiting）の合計+1が4以内ならPOSTし、4を超えるなら」 | P3-DC3-AC02 の上限と数えに（試験の mock は connectionLimit を省くので 4 のまま通る） |
| p3-dmdata-connect.json :493 | 試験の「一覧の射影がid・appName・status・classificationsだけ」「形の読める非2xxが失敗」 | 射影に start、start の 409 は容量の不足（P3-DC3-T02）の例外を足す |
| p3-dmdata-connect.json :564 | 残存リスク「dmdataがそれらを失効させるまでEEWの受信が再開しない」 | 経過 300 秒で数えから外す（P3-DMDATA-CONNECT-003）。枠を使い続けるかは V3 の結果 |
| p3-dmdata-connect-002.json :255 | AC01 の「その試行の REST の失敗の答えに retryAfterMs があれば、その値を…使う」 | start の 409 は容量の不足で Retry-After を読まず、式の待ち（初回 5 秒）の例外を足す（今は failed で、Retry-After: 90 なら 90 秒待つ） |
| p3-dmdata-connect-002.json :295 | AC03 の (3)「capacity（:384）」「REST の failed で answered が true なら dmdata」「open の後の close…は network」 | capacity に start の 409（P3-DC3-AC05）と WS の 4409（P3-DC3-AC06）を足す |
| p3-dmdata-connect-002.json :424 | 試験の「capacity（4 本の上限）」 | 「capacity（上限、P3-DMDATA-CONNECT-003）」に |
| p3-dmdata-no-contract.json :80 | P3-NC-D-LIST-FAIL の「contractedClassifications が null を返すとき」 | 戻りの形が { classifications, connectionLimit } になった旨（null の意味は変えない） |
| p3-dmdata-no-contract.json :253 | P3-NC-AC01 の「ほかは今の failed」「listSockets・closeSocket・startSocket の 3 本がこの refusal を通る」 | startSocket だけは refusal の前に 409 を容量の不足に分ける（一覧・DELETE の 409 は failed のまま）旨を足す |
| p3-dmdata-no-contract.json :264 | P3-NC-AC02 の (2)〜(4)・(7) の contractedClassifications の戻り（区分の配列・[]・null） | 戻りが { classifications, connectionLimit } \| null になり、(3) の 0 件は classifications が [] のとき、(7) の形の確かめは今のまま |
| p3-dmdata-no-contract.json :470 | Q-NC-PARTIAL の「接続の上限（4）に 1 本の余り」 | 「接続の上限（契約の一覧の合計、P3-DMDATA-CONNECT-003）に 1 本の余り」に。Q-NC-PARTIAL の 1 本は、P3-DC3-D-LIVE-PLACE の窓の中で V1〜V8 と一緒に確かめるのを勧める |

改めない（理由つき）:
p3-dmdata-connect.json の :12・:71 は、spec :2113 の範囲（4 本）を引いた理由の字で、spec の改めで足りる。
:406 は 2026-10-05 に済んだ確かめ（P3-C2-AC09）の判定の字で、その日の上限の前提の記録として残す。

本文を改めた行を引く他の契約の «»（2026-12-07 に reconstruction/contracts/ と docs/specs/ を数えた。配送で付け直す）:
spec :2111・:2113 → p3-dmdata-connect.json :334・:335。
p3-dmdata-connect.json :320 → p3-clock-check.json :362。
p3-dmdata-connect.json :332 → p3-dmdata-connect-002.json :385。
p3-dmdata-connect.json :368 → p3-lifetime-and-eew-gate.json :437。
p3-dmdata-connect.json :484 → p3-dmdata-connect-002.json :388。
ほかの改める行を引く «» は 0。
