# P3-DMDATA-CONNECT-003 の表

契約の本文は `p3-dmdata-connect-003.json`。
この file は、条文どおりに実装したときの列のたどり（§1）、実接続で確かめること（§2）、配送で統合担当が改める原文（§3）を表にしたもの。
条文は推奨の案（P3-DC3-D-SOURCE=A・P3-DC3-D-LEGACY=A ほか）で書いている。

## 1. 自分でたどった列（起草、2026-12-07）

「上限」は P3-DC3-AC02 の上限（契約の一覧から読んだ合計、読めなければ 4）。
「数え」は open の全部と、経過 300 秒以内の waiting から、この試行で DELETE に成功した自分の id を除いた本数。
「止める者」は、手元の数えが外れたときに上限を越えた接続を止めるもの。

| # | 列（時刻つき） | 条文どおりの動き | 同じプロセスの接続が 2 本になるか | 数え違い | 止める者 |
|---|---|---|---|---|---|
| L1 | 21:00:00 POST を送った後に答えが無い（結果不明）。dmdata に waiting の W（start 21:00:00、id は受け取っていない）が残りうる | 21:00:05 の試行（n=1）は一覧の Date 21:00:05 で W の経過 5 秒なので数える。数え＋1 が上限を越えれば容量で断り、10・20・40・60 秒の待ちへ。Date − start が 300 秒を越えた後の試行では W を数えずに POST | ならない。W の ticket は誰も持っていない（結果不明の答えを読んでいない）ので W は open にならない | W が 300 秒の後も dmdata の枠を使うなら、手元は 1 本少なく数える | POST の 409（P3-DC3-AC05）。枠を使うかは V3 |
| L2 | 21:00:00.000 GET status=open（S は waiting）→ 21:00:00.050 S が open に移る → GET status=waiting（S は無い） | S を数えない。上限ちょうどなら POST が 409 になり容量で待つ。逆向き（両方の一覧に出る）は 1 本多く数えて容量で断り、次の試行で数え直す | ならない | 1 本少ない・多い | 少ない側は 409。多い側は次の試行 |
| L3 | 21:00:00 一覧に自分の前の id 21 がある → DELETE が成功 → 同じ試行で POST | id 21 を数えから外して POST（今の C2 と同じ順、本契約は変えない） | ならない（id 21 は閉じた） | dmdata が DELETE をまだ数えていなければ 1 本少ない | 文書では 409。旧築 `src/dmdata/rest-client.ts:661` は「他デバイスが切断される」と書く（V5・V7） |
| L4 | 21:00:00 POST が通る（ownSocketId=40）→ WS が open → error frame の code 4409 → close | WARN dmdataConnectionCapacityExceeded を 1 行、terminate は今のまま。close で dispatchLost（start が来ていないので lostConnections は増えない）、lastFailure は capacity、timer を 1 本（scheduleReconnect の「timer があれば張らない」）。次の試行で 40 が一覧にあれば DELETE、無ければ忘れる | ならない。close の後に reconnect() が来ても timer を止めて試行を 1 本始めるだけ（P3-DC2-AC05 (c)） | なし | — |
| L5 | 21:00:00 POST が通り WS が open → error frame は無く、close frame の code 4409 で閉じる | :411 の行に並べた close の listener が印を立て WARN を 1 行、:418 が lastFailure を capacity にする。timer を 1 本。open の前の拒否は ws が close の code を 1006 にする（node_modules/ws/lib/websocket.js の _closeCode の既定。close frame の code は open の後の receiver だけが書く）ので、今どおり network（V6 で handshake の答えを見る） | ならない | open の前の拒否は capacity と見分けない | — |
| L6 | stop() が試行の途中に来る | 上限は起動の 1 回の契約の一覧（cli.ts）で読むので、host の試行に新しい await は無い。一覧の await の後の停止の確かめ（host.ts:370）は今のまま。cli の一覧を待つ間の終了の要求は P3-NC-AC02 (5) のまま host を起こさない | ならない | なし | — |
| L7 | 契約 2 区分（上限 2）。旧築が 1 本、ほかの端末が 1 本 open。21:00:00 に新築を起こす | 2＋1 > 2 なので容量で断る。POST は送らず、5・10・20・40 秒、60 秒×10、その後 120 秒で試行を続ける（1 試行に一覧 2 本）。どれかが閉じれば次の試行で繋がる | ならない | なし | — |
| L8 | 有効な項目の connectionCounts の合計が 0 | 毎回 0＋1 > 0 で容量で断り続ける | ならない | 契約 0 件の基本の枠があるなら、繋げるのに繋がない | V1 で確かめる。結果しだいで AC01 を改める |
| L9 | 同じアカウントの新主（fleq-a）と新副（fleq-b）が 21:00:00 に同時に試行。上限 2、ほかに 0 本 | 両方が 0＋1 ≤ 2 で POST、合計 2 で収まる。上限 1 なら両方が POST して後の方が 409 で容量で待つ | ならない（プロセスごとに 1 本） | 同時の試行は互いを数えない | 409 |
| L10 | 上限 2。旧築が 1 本、新築 0 本。21:00:00 旧築が切れる → 21:00:01 新築の試行（一覧に旧築が無い）→ 21:00:02 旧築の POST | P3-DC3-D-LEGACY=A: 新築は 0＋1 ≤ 2 で繋がり、旧築の POST も合計 2 で通る。上限 1 なら旧築の POST は文書どおりなら 409 になり、新築が閉じるまで旧築が繋がらない（409 でなく他の socket が切られるかは V5） | ならない | 旧築の繋ぎ直しの数秒の間、旧築の分が一覧に無い | 誰も止めない（A の残存リスク (1)）。B なら新築は上限 − R で数える |
| L11 | 一覧の応答に Date ヘッダが無い・IMF-fixdate でない、または waiting の start が Z か ±hh:mm の付いた形でない（offset の無い字は手元の時刻帯で読まれるので読めないとする） | その waiting を数える（今のまま）。期限切れの waiting が残り続ければ容量の断りが続く | ならない | 多く数える | 今の C2 の残存リスクのまま（V2） |
| L12 | 期限切れの waiting が一覧に 100 件を越えて残る | nextToken が付き一覧の失敗。POST を送らずに待ちを繰り返す | ならない | — | V3 で残り方を確かめる。残るなら P3-DC3-D-PAGE を見直す |
| L13 | 経過 300 秒の境目 | Date は秒で切り捨てられるので、経過は実より 1 秒未満短く出て数える側に倒れる。300 秒の経過は試行の中で一覧を読んだ時だけ比べ、timer を足さない（ticket の期限で試行を起こさない）。次の試行の時は P3-DC2-AC01 の待ちの式だけが決める | ならない | 境目の 1 秒未満だけ多く数える | — |

## 2. 実接続で確かめること（P3-DC3-D-LIVE-PLACE の後、発注の前）

確かめる順: まず V1・V8（何も作らない）で上限と一覧の本数を読む。空き（上限 − 一覧の本数）が 1 本以上あるときだけ、自分で waiting を 1 本作る V2・V3 の「一覧に残るか」・V4 を確かめる。上限まで埋める V3 の残り・V5・V6・V7 は、旧築を止めた窓か別のアカウントで確かめる（P3-DC3-D-LIVE-PLACE）。
上限に届いているアカウントで waiting を作ると、旧築 `src/dmdata/rest-client.ts:661` の書く場面（他の端末の切断）になりうる。

文書の字は 2026-10-11 の調べ（子 dmdata-socket-research、公式の文書の原本の HTML、docs の lastUpdate 2026/10/8）の引用だけで、repo の中には無い。
旧築の型（`src/types.ts` の ContractItem）にも connectionCounts は無い。

| # | 確かめること | 枠を埋めるか | 結果ごとに改める条文 |
|---|---|---|---|
| V1 | GET /v2/contract の items[].connectionCounts の型と値（作者のキーで、合計が契約した区分の数と合うか）。isValid が false の項目の値。契約 0 件の基本の枠。キーに contract.list の権限が無いときの答えの番号 | 埋めない | 数でない・合計が区分の数と合わない → AC01 の読み方を改める。基本の枠がある → AC01 の合計に足す。権限が無いと 403 → 今の P3-NC-D-LIST-FAIL のまま（上限 4 で続ける）で足りるかを確かめる |
| V2 | GET /v2/socket の items[].start の書式（Z か offset が付くか。waiting では作成の時刻か）と、応答の Date ヘッダの有無と形 | 1 本使う（waiting を作る。空きがあるときだけ。open の項目の書式だけなら使わない） | start が作成の時刻でない・書式が Date.parse で読めない → AC02 の経過の求め方を改める |
| V3 | 期限切れの waiting（作成から 300 秒を越えたもの）が一覧に残るか、いつ closed になるか・消えるか。枠を使うか（300 秒の後に上限ちょうどで POST が通るか） | 残り方は 1 本使う（空きがあるときだけ）。枠を使うかは上限まで埋める | 枠を使い続ける → 300 秒で数えから外すのをやめ、AC02 と残存リスクを改める。一覧に残り続ける → P3-DC3-D-PAGE を見直す |
| V4 | waiting の socket への DELETE の答え（2xx か 404 か、その後の一覧） | 1 本使う（自分の waiting。空きがあるときだけ） | 2xx・404 以外 → P3-C2 の RES-02 の DELETE の成功の定義を改める |
| V5 | 上限ちょうどで POST したときの答え（409 の本文、Retry-After の有無）と、ほかの socket が切られないか | 埋める | 409 でなくほかの socket が切られる → 手元の数えを外したときに旧築が切れるので、AC02 の数え方を保守側へ改める（作者に聞く） |
| V6 | 4409 の届き方: error frame の形（error.code か code か）、open の後の close frame の code か、open の前の handshake の拒否（HTTP の答え）か | 埋める | open の前の拒否なら、handshake の答えを capacity に分ける条文を足すかを決める（今は network）。AC06 で読む所を届いた形だけに絞るのは任意 |
| V7 | 自分の socket を DELETE した直後に POST したとき、dmdata がまだ数えているか | 埋める | 数えている → 旧築の awaitSocketCleanup と同じ待ちを足すかを作者に聞く |
| V8 | GET /v2/socket?status=open&limit=100 の答えの形（limit を付けても今と同じ形か） | 埋めない | 形が違う → AC04 を改める |

## 3. 配送の commit で統合担当が改める原文（P3-DC3-AC09）

| 原文 | 今の字 | 改め |
|---|---|---|
| spec :166 | dmdata の同時接続枠は最大4本。 | 契約の一覧の connectionCounts の合計で決まる（P3-DMDATA-CONNECT-003）。読めないときは 4 |
| spec :2111 | dmdataの最大4本という入力上の前提を採る。 | 上限は契約の一覧から読む（P3-DMDATA-CONNECT-003）旨に |
| spec :2113 | 旧主・旧副・新主・新副を合算して4本以内。 | 合算して上限以内（P3-DC3-D-LEGACY の裁定の形） |
| p3-dmdata-connect.json :246 | RES-02 の (i)「4本の上限を超えない」 | 「上限（P3-DMDATA-CONNECT-003 の P3-DC3-AC02）を超えない」 |
| p3-dmdata-connect.json :255 | RES-03 の scope「+1して4を超えるならstartしない。waitingを数えるのは安全側の暫定」 | 上限と経過 300 秒の waiting に。limit は P3-DMDATA-CONNECT-003 |
| p3-dmdata-connect.json :332 | AC02 の (3)「+1が4を超えるなら」 | P3-DC3-AC02 の上限と数えに |
| p3-dmdata-connect.json :564 | 残存リスク「dmdataがそれらを失効させるまでEEWの受信が再開しない」 | 経過 300 秒で数えから外す（P3-DMDATA-CONNECT-003）。枠を使い続けるかは V3 の結果 |
| p3-dmdata-no-contract.json :80 | P3-NC-D-LIST-FAIL の「contractedClassifications が null を返すとき」 | 戻りの形が { classifications, connectionLimit } になった旨（null の意味は変えない） |
