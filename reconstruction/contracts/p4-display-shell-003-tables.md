# P4-DISPLAY-SHELL-003 の設計の表 r3（S0 の配置と見た目の改訂: DS-LAYER-43 の取り下げ・6 件の時計・暗さ 0.45）

- 起草: 2026-12-02 19:07（date の値。起草の子 r0）。基点 86e242bab2ab6b4bf850951e7444559939f26f26（branch draft/p4-s0-003、main と同じ）。行番号と anchor はこの HEAD の値。baseOid は割り当てない（unassigned。発注前点検は統合担当）。
- r1（19:27）: 上がったカードの間を cover に足す形で、横の範囲と当てる列を統合担当の推奨で書いた。r2: レビュー 2 本（ヘルツ thread 01a2364f、契約適合）の指摘を当て、横の範囲と当てる列を作者への問いに戻した（図 e12p は問い AN の図で、作者が 11-28 に受けたのは AP の字まで）。
- r3（20:05）: 作者の裁定 2026-12-02 20:03「Bでお願いします。正直に言ってしまえば、これは機能の問題ではなく見た目の問題です。」で、上がったカードの間は切らない形（帯の選択肢の B）に決まった。DS-LAYER-43 を取り下げ、cover は今のコードのまま変えない。r1・r2 で足した間の矩形・数え方（GAP-MATCH）・費用・開いているときの場面・3 枚の例は消した。時計と暗さは r2 のまま。
- 入力: 表示設計 spec（docs/specs/reconstruction-display-design.md）の DS-LAYER-13・43、DS-CLOCK-02・03・08、DS-LAYOUT-18、DS-CSS-12、DS-LAYER-33、DS-OPEN-62。DS の README（版 42、repo 外。README:235・:337・:372・:324 と Clock の README:5・:6）。判断カード 2026-11-27-P4-C0-今日の地震の行の字.md と 2026-12-01-P4-S0-右の列の上がった状態.md（どちらも repo 外。「カード:n」は前者の n 行目）。問いのページ https://claude.ai/artifact/CGW4mnrpLg7qdW3SAdhMsW。
- 改める元: P4-DISPLAY-SHELL-001（以下 001）と P4-DISPLAY-SHELL-002（以下 002）。002 の outOfScope の 3 つ（DS-LAYER-43、DS-CLOCK-08 の時計、暗さ 0.45）を本契約が受ける。001・002 の file は本契約の実装で変えない（字の改めは配送で統合担当、§7）。
- 記号: 〔作〕は「」の作者の字と、作者が選んだ帯の選択肢の字で裏の取れる所。〔統決〕は統合担当の決め。〔統読〕は統合担当の読み。〔起読〕は起草の子の読み。

## 0. 結論

- 上がったカードの間（DS-LAYER-43 の取り下げ）: 押して上げた 2 枚の間 17px は cover に足さない。間には下がった緊急地震速報のカードが見え、押すとそのカードに当たって上げたカードが戻る〔作〕（作者の裁定 2026-12-02 20:03「Bでお願いします。正直に言ってしまえば、これは機能の問題ではなく見た目の問題です。」、帯の B「切らない。間にも下がったカードが見え、押すと上げたカードが戻る（11-28 の AP の後半を取り下げる）」）。今のコードがこの形なので、layout.ts の cover は変えない〔統決〕。両方の列に当たる（問いのページは両方の列を同じ問いで出し、作者は分けていない）。
- 最上層の緊急地震速報の場所どうしの間（DS-LAYER-13 の 1 文目、作者の裁定 2026-11-24 19:12）は変えない。裁定の範囲は押して上げた 2 枚の間だけ。
- 6 件の時計（DS-CLOCK-08）: clockRect(6) を (853, 960, 214, 80) にし、6 件の間の字を時と分だけ（「21:34」）にする。字は time.ts にある formatJstTime(nowMs, "minute") を使い、time.ts を変えない（P4-DS3-D-CLOCK-TEXT〔統決〕）。年月日の要素が空のときは消す（index.html に `#clock-date:empty` の 1 つ。P4-DS3-D-DATE-HIDE〔統決〕）。消さないと flex の間 18px が残り、時刻の字が 9px 右へ寄る。
- 暗さ（DS-LAYER-33）: tokens.ts の dim を 0.6 から 0.45 にする。CSS の `.card.dim`（index.html:21）は列の暗いカードと下がった緊急地震速報のカードの両方に当たるので、値 1 つで両方が 0.45 になる。
- 範囲の外: 名前の箱（DS-LAYER-32〜40）、DS-LAYER-11 の表の撮り直し、カードの層の倍率（DS-SCALE-01〜03）、DS の見本（§6）。

## 1. 原文で確かめたこと（依頼の (a)〜(d)）

### 1.1 (a) 17px の決まりと 2026-12-01 の裁定、と r3 の取り下げ

- r0 の確かめ: DS-LAYER-43（docs/specs/reconstruction-display-design.md:780 «3be5f641f444b034»）と DS-LAYER-13 の 2 文目（docs/specs/reconstruction-display-design.md:659 «c6d908156ef0354e»）の「右の列で 2 枚が上がったとき、カードの間の 17px に下がった緊急地震速報のカードを見せず、地図を見せる」は、2026-12-01 の裁定（FALL-ON-PAGE=B・NEW-RIGHT=C・FALLEN-COLUMN=A）と食い違わなかった。
- r3: この決まりは 作者の裁定 2026-12-02 20:03「Bでお願いします。正直に言ってしまえば、これは機能の問題ではなく見た目の問題です。」で取り下げた（帯の B）。作者は 19:5x に「上がったカードの間についてですが、最上層カードの間隙だけ中間層カードが切れてしまっているのはちょっと不自然ですね・・・」と書いた。
- 今のコードが取り下げの形であること（layout.ts を開いて確かめた）:
  - cover は `[...top.map((item) => item.rect), ...gapsBetween(topRects)]`（reconstruction/src/display/screen/layout.ts:88 «831717b98c8375f7»）。topRects は最上層の緊急地震速報の場所だけ（:87 «74cfe0000e5d4c0c»）。上がったカードの矩形は入るが、その間は入らない。
  - 押した点が最上層のカードに無ければ、中間の層を手前から探し、点が cover の中でなければ当たる（:290・:291 «a7ca78b7aef03fc3»）。間の後ろの下がった緊急地震速報のカードの under は、右の列なら右の列の上がったカード全部、左の列なら重なる上がったカード（:70・:71）。
  - 右の列は rightRaised を偽にし（:295 «556b76387ddbceca»）、左の列は under の id を raised から外す（:297 «69bccc7c84356ebf»）。

右の列の場面（緊急地震速報 3 件: A 40〜362・B 379〜701・C 718〜1040、x 1340〜1880。右の列のカードは上がると x 1244〜1784）:

| 右の列の今のページ | 上がった時の並び（y） | 間（17px） | 間に見える物 | 間を押した結果 |
|---|---|---|---|---|
| 0 枚 | — | — | rightRaised は真にならない（NEW-RIGHT=C、002 の I2） | — |
| 1 枚（W 40〜583、または伸ばした 40〜1040） | W | 無い | — | — |
| 2 枚（S 40〜130・W1 147〜482.5） | S・W1 | 130〜147 | x 1340〜1880 に下がった A（明るさ 0.45）、x 1244〜1340 は地図 | x 1340〜1880 は A に当たり、右の列が全部戻る（rightRaised を偽） |
| 2 枚で、間が場所の間 362〜379 に重なる並び | 2 枚 | 362〜379 | 地図（A と B の間で、後ろに何も無い） | 何も変えない |

- 左の列（緊急地震速報 5 件、D 40〜362・E 379〜701）: 設定した地域（40〜298.5）と津波（315.5〜637.5）を両方押して上げると、x 136〜676 で上下に 17px の間（298.5〜315.5）ができ、x 40〜580 に下がった D が見える。押すと D に当たり、D の under（設定した地域と津波）を raised から外す（2 枚とも戻る）。
- 002 の表 §3 の #11 は「DS-LAYER-43 を当てる回で、この点は地図になり変えない形に改まる」と書いたが、取り下げで改まらない。#11 の今の答え（下がったカードが見え、押すと右の列が全部戻る）が決まりになる。

### 1.2 (b) 002 が暗さ 0.45 の出どころに引いた DS-CSS-18

- 002 の JSON :286（reconstruction/contracts/p4-display-shell-002.json:286 «5a3df6d919f164f4»）と 002 の表 :256（reconstruction/contracts/p4-display-shell-002-tables.md:256 «4f9946397d18fd7c»）は「暗さ 0.45（DS-OPEN-62・DS-CSS-18）」と書く。
- DS-CSS-18（docs/specs/reconstruction-display-design.md:667 «1545658df98cfddd»）は圧縮の形の 1 行目 `fx-quake-line` の CSS の決まりで、0.45 は末尾の「暗くする値とずらす量は bundle.css に入れていない（暗くする値は 0.45 に決まった、DS-OPEN-62）」の記録に出るだけ。0.45 を決めた行は DS-LAYER-33（docs/specs/reconstruction-display-design.md:767 «8550c4de1306b5d3»）と DS-OPEN-62（docs/specs/reconstruction-display-design.md:690 «6934626f31d553c6»）。
- 誤りとして、配送で 002 の 2 行の末尾に書き足す（§7.1）。001 が DS-CSS-18 を引く所（001 の JSON :520、001 の表 :33）はページの表示の字 30px（fx-card-pg）の出どころで、正しい。

### 1.3 (c) 6 件の時計の数（倍率 1.0）

| 数 | 値 | 原文 |
|---|---|---|
| 箱の左 x | 853（中心 960 − 幅の半分 107） | spec:815「箱の中心 x 960・上 960px・幅 214px（x 853〜1067）」、spec:214・:368、Clock の README:5、DS の README:372 |
| 箱の幅 | 214 | 同上。spec:369（DS-CLOCK-03）「6 件の間の時刻だけの形は幅 214px」 |
| 箱の上 y | 960 | 同上 |
| 箱の高さ | 80 | 同上 |
| 左右の余白 | 14 | spec:815「左右の余白 14px」。判断カード:526「子が今の時計の図から測った値。DS に決まった数は無い」。214 − 14×2 = 186 は「HH:MM」の字の幅として測った数で、CSS の値ではない（§2.2） |
| 時分の字 | 56px・700 | spec:815「字と面と枠は今の時計のまま」、spec:392（DS-CSS-12）「時分 56px・700」 |
| 上の内側 | 6px | spec:392「上の内側 6px」（今の時計のまま） |
| 面・線 | surface、線 2px の surface-edge | spec:392（今の時計のまま） |
| 字 | 年月日と曜日なしの「HH:MM」 | spec:815・:370（DS-CLOCK-04「6 件の間は年月日と曜日を出さない」） |

- 原文に無い数は無い。帰属: 箱の数（中心 960・幅 214・余白 14）は統合担当の決めで、作者が 2026-11-28 10:12 に受けた（判断カード:526 の数、:536「AQはこれで大丈夫です！」、確かめ AQ の ★ は:525）。年月日をなくして下の中央へ出すことは作者の字（判断カード:514、2026-11-28 09:56「AMについてですが、この場合は年月日をなくし、時刻表示だけにして下部中央に表示するようにしましょう。」）。
- 字の幅 186px は、図の道具の書体で測った数。Pi の書体で「HH:MM」が 186px を越えるかは測っていない（越えても箱の中で中央に置かれ、はみ出しは左右に等しく出る）。

### 1.4 (d) 試験の期待値を変える所

| 試験 | file:行 | 変える前 | 変えた後 | 理由 |
|---|---|---|---|---|
| 001 T02 の clockRect | reconstruction/test/screen/layers.test.ts:26・:28 «4ff4db20ae611ddc»（:28） | it の名前「clockRect は 0〜5 件で左 40、6 件で左 620」、`clockRect(6)` は `rect(620, 960, 540, 80)` | 名前「… 6 件で下の中央（853、幅 214）」、`rect(853, 960, 214, 80)` | DS-CLOCK-08 |
| 001 T06 (l) | reconstruction/test/screen/frame.test.ts:91 «fafc965398d90999» | `expect(seven.clock.rect).toEqual(rect(620, 960, 540, 80))` | `expect(seven.clock).toEqual({ rect: rect(853, 960, 214, 80), text: "21:34" })`（NOW は日本時間 21:34） | DS-CLOCK-08（箱と年月日なしの字） |

- 変えない所（確かめた）: frame.test.ts:27（0 件の時計 (40, 960, 540, 80) と「2026/11/25 (Wed) 21:34」）、frame.test.ts:152（clockText の字）、screen-fixture.ts:17（frameOf の時計）、smoke.mjs の T10-e3・T10-f（どちらも緊急地震速報 0 件の場面で (40, 960)）、T10-c5（clock-date の 30px は display に依らず getComputedStyle が返す）、L1〜L14 と 002 の T02・T03 の cover の期待（cover の式を変えないので変わらない）。
- 暗さ 0.6 を期待する試験は無い（reconstruction/test/screen の grep で「dim」「0.6」「brightness」は class 名の `.card.dim` だけ）。

## 2. 決めること

### 2.1 上がったカードの間（P4-DS3-D-GAP-SHOW、作者の裁定 2026-12-02 20:03「Bでお願いします。正直に言ってしまえば、これは機能の問題ではなく見た目の問題です。」で B に確定）

問いのページ https://claude.ai/artifact/CGW4mnrpLg7qdW3SAdhMsW（2026-12-02 19:52 に出し、20:00 に 3 つの形に出し直した）。場面: 10:00 に緊急地震速報 3 件。10:01 に右の列の S（40〜130）と W1（147〜482.5）が上がり（x 1244〜1784）、A〜C が下がる。下がった A は x 1784〜1880 の 96px が見えている。

| 案（帯の字） | 間（y 130〜147）に見える物 | 間を押した結果 | 判断 |
|---|---|---|---|
| A | カードの幅（x 1244〜1784）だけ地図、x 1784〜1880 は A | 地図の所は何も変えない | ★ だった（統合担当の推奨） |
| B | 切らない。x 1340〜1880 に下がった A が見える | A に当たり、右の列が全部戻る | 作者の裁定 20:03〔作〕 |
| C | 列の端まで（x 1244〜1880）地図 | 何も変えない | — |

- 帰属: 「Bでお願いします。」と、B の字（切らない・見える・押すと戻る・11-28 の AP の後半の取り下げ）は作者の裁定〔作〕。「B」が帯の選択肢の B を指すことは統合担当の読み〔統読〕。コードを変えないこと・試験の形・配送の直し方は統合担当の決め〔統決〕。
- 当たる列: 問いのページは右の列・左の列を同じ問いで出し、「左の列は右の列と同じ形にするのが推奨。違う形にするならそう言ってもらう」と書いた。作者は分けていないので、両方の列に当たる。
- 19:12 の裁定（DS-LAYER-13 の 1 文目、「問いについて「数える」ようにしてください。」。出どころは作業メモ ~/dev/FlEq/.tmp-s0/s0-prework.md:448〔main の checkout の未追跡の file で、git には無い〕）は、最上層の緊急地震速報の場所どうしの間で、変えない。

### 2.2 6 件の時計の字と年月日の要素（P4-DS3-D-CLOCK-TEXT・P4-DS3-D-DATE-HIDE、統合担当の決め 2026-12-02 19:26。画面は案で変わらない）

| 分岐 | ★案 | 他の案 | 理由（1 行） |
|---|---|---|---|
| CLOCK-TEXT | frame.ts:126 で、置いた緊急地震速報が 6 件なら `formatJstTime(nowMs, "minute")`、ほかは今の `clockText(nowMs)`。:9 の import に formatJstTime を足す（行の中） | clockText に「時刻だけ」の引数を足す | formatJstTime（reconstruction/src/display/screen/time.ts:38 «1543cc972e45b792»）が「HH:MM」と読めない値の「時刻不明」を既に返すので、time.ts を変えない（p4-shell-types.json が time.ts:33 を引く） |
| DATE-HIDE | index.html の `#clock-date` の行（reconstruction/src/display/screen/index.html:39 «c62d6e46c13bb3ed»）に `#clock-date:empty { display: none; }` を足す | main.ts:197 で clockDate の hidden を切り替える | reconstruction/src/display/screen/main.ts:197 «98b2b291e420c41d» は字を年月日（`slice(0, -5)`）と時分（`slice(-5)`）に分けるだけで、「21:34」なら年月日は空になる。CSS 1 つで main.ts を変えない |

- DATE-HIDE が無いと何が壊れるか: `#clock` は flex で間 18px（reconstruction/src/display/screen/index.html:36 «1928760f26771d62»）。空の年月日の要素も flex の子に数えられて間が残り、時刻の字が箱の中心から 9px 右へ寄る（DS-CLOCK-08 の「箱の中心 x 960」と左右の余白 14px が合わない）。
- 左右の余白 14px は CSS に置かない: `justify-content: center` で 214px の中に中央に置けば、字の幅が 186px のとき左右 14px になる。余白を padding で置いても、字が 186px を越えたときの見え方は変わらない（はみ出しは同じ）。
- 読めない時刻: 6 件の間に nowMs が読めないと「時刻不明」（56px の 4 字、約 224px）が 214px の箱をはみ出す。nowMs は main.ts の Date.now() で、読めない値にならない（今の clockText の「時刻不明」と同じ扱い）。

## 3. 組み合わせの表（002 の表 §3 から答えが変わる行と、新しい行）

| # | 組み合わせ | 期待（003 の後） | 決める字 | 試験 |
|---|---|---|---|---|
| 002 の #11 | 右の列で 2 枚が上がり、その間 17px を押す | 間に下がった緊急地震速報のカードが見え、押すと右の列が全部戻る（002 の今の答えのまま。「改まる」と書いた予告は取り下げで消える） | 作者の裁定 2026-12-02 20:03「Bでお…」と帯の B〔作〕 | T01（右の列） |
| 002 の #13 | 緊急地震速報 6 件 | 時計は (853, 960, 214, 80) で「HH:MM」。ずれた左の列のカード（x 136〜676）・右の列のカード（x 1244〜1784）とは x で重ならない | DS-CLOCK-08（年月日をなくし下の中央へ〔作〕、箱の数〔統決〕） | T02 |
| 002 の #14 | 5 件 → 6 件 | 時計は (40, 960, 540, 80) の年月日つきから (853, 960, 214, 80) の時と分だけへ | DS-CLOCK-08（年月日をなくし下の中央へ〔作〕、箱の数〔統決〕） | T02（6 件の frame） |
| 21 | 左の列の 2 枚（設定した地域・津波）が上がって隣り合い、その間を押す | 間に下がった D が見え、押すと 2 枚とも戻る | 同上（作者は列を分けていない） | T01（左の列） |
| 22 | 暗い列のカードと下がった緊急地震速報のカード | 明るさ 0.45 | DS-LAYER-33〔作〕 | T03 |

## 4. 変える所（実装）と、変えない所

| file | 変えてよい所 | 変えない所 |
|---|---|---|
| reconstruction/src/display/screen/tokens.ts | :11 «e88baa3dfae2540f»（`clock` に `sixX: 853` と `sixW: 214`）、:18 «a0b05e12fd39908a» のコメント（0.45 の出どころ DS-LAYER-33）、:19 «f554cb692f00e341»（`dim: 0.45`）。どれも行の中。間の数は足さない | p4-shell-types.json が引く :40・:41。行を足さない |
| reconstruction/src/display/screen/layout.ts | clockRect の :37 «5edc68ee87114ab3» の行の中だけ（6 件で sixX・sixW） | cover（:87・:88）・placeLayers・reduceShell・export の一覧（:306）。行を足さない（002 の表が引く :73・:124・:258 をずらさない） |
| reconstruction/src/display/screen/frame.ts | :9 «245e2751d9313433» の import と :126 «3ee005b2f4c5dc54» の時計の字。行の中 | p4-shell-types.json が引く :49・:52・:86・:104・:116・:120・:134。行を足さない |
| reconstruction/src/display/screen/index.html | `#clock-date` の行（:39）に `:empty` の決まり 1 つ（行の中でも、行を足してもよい。index.html を «» で引く契約は 0 本） | ほかの style と要素 |
| reconstruction/test/screen/layers.test.ts | :26・:28（§1.4）と、002 の T02 の it「(b) 右の列が上がると…」（:211 «6ced304b0b417191»〜:228）の終わりの `});` の前に T01 の expect 2 つ | 002 の表が引く :117・:150 の字と番号（:211 より前に行を足さない） |
| reconstruction/test/screen/frame.test.ts | :91（§1.4）。行の中 | p4-shell-types.json が引く :6・:17。行を足さない |
| reconstruction/test/screen/smoke.mjs | C1 の場面（:215 «1ffdea754512b127» の後）に T03 の 1 行、T04 の最後の check（:245）と (f) の見出しのコメント（:247）の間に T02 の 6 件の場面（stream「smoke」の sequence 44。client.ts の acceptSnapshot は同じ stream で前より大きい sequence だけを採り、C1 の 40 と T04 の 41〜43 の間に整数が無い）。44 を出したら until で painted の印 fleq:s0:painted:smoke:44（:196 と同じ形）を待ってから測り、最後に sequence 45 の slot 0 の snapshot を出して、painted の印 smoke:45 と #clock の left 40px を until で待つ（(f) の 50 の直後の測り〔:248〜:250〕が 853 を読まないため）。(f) の行は変えない | p4-shell-types.json が引く :24 より前の行、:54〜:55 の差し替えの字、ほかの check の期待 |
| reconstruction/contracts/p4-display-shell.types.ts | 変えない（:46 の cover のコメントは今の形のまま正しい） | 全部 |
| reconstruction/src/display/screen/main.ts | 変えない（`slice(-5)` が「21:34」をそのまま時分に入れる） | 全部 |
| reconstruction/src/display/screen/time.ts | 変えない（P4-DS3-D-CLOCK-TEXT=A） | 全部 |

## 5. 費用

- 本契約で描く 1 回に足す計算は無い。clockRect・時計の字・暗さは定数の計算で、件数に依らない。cover の式は 001・002 のまま（001 の P4-DS-RES-01）。

## 6. 範囲の外（outOfScope）

| 物 | 本契約の後 | 受ける回 |
|---|---|---|
| 名前の箱（DS-LAYER-32〜40。上がったカードに箱を出さない〔AP〕、同じ字の箱をまとめる〔AN〕を含む） | 描かない（screen/ に箱は無い）。箱の字は C0 のカードの型が入るまで無いので、003 では受けない | 持ち手は未定 |
| DS-LAYER-11 の表の撮り直し | 表の値は変えない | 図の回 |
| カードの層の倍率（DS-SCALE-01〜03。6 件の時計を縮めた後も下の中央に置く DS-SCALE-02 を含む） | 倍率 1.0 のまま | 受ける契約は未定 |
| DS の見本（bundle.css・preview.html の 0.45 と 6 件の時計の未反映） | 変えない（repo の外） | DS の次の版 |
| 開いたカードの一式、hover（DS-LAYER-44） | 001・002 のまま | C0 発注 2・S1 |
| DS の README:235・:337（DS-LAYER-13・43 の字）の取り下げの直し | 本契約では直さない | 親が別の子に直させる |

## 7. ほかの契約・計画・spec の字で、改める所（配送で統合担当が行の中に書き足す）

### 7.1 改める（今の規則として書いている字）

| file | 行 | 改める字 |
|---|---|---|
| reconstruction/contracts/p4-display-shell.json | :464（AC04 の (2)(3)） | (2) の「案 0.6 を tokens.ts に置き、凍結しない」に 0.45（DS-LAYER-33）、(3) の「6 件で左 620・上 960」に (853, 960, 214, 80) と時と分だけの字（DS-CLOCK-08）。「P4-DISPLAY-SHELL-003 で改めた」と末尾に書き足す |
| 同上 | :735（T06 の (l)） | 「時計は 6 枚のときの位置 (620, 960, 540, 80)」に (853, 960, 214, 80) と「21:34」を書き足す |
| reconstruction/contracts/p4-display-shell-tables.md | :40（§1.1 の暗くする値） | 「案 0.6（凍結しない）」に 0.45（DS-LAYER-33、作者の裁定 2026-11-27 18:40・2026-11-28 10:12） |
| 同上 | :59（§1.2 の clockRect） | 6 件は (853, 960, 214, 80)（DS-CLOCK-08） |
| 同上 | :107（§2.4 の時計） | 6 件の字は formatJstTime(nowMs, "minute") |
| reconstruction/contracts/p4-display-shell-002.json | :284（outOfScope の DS-LAYER-43） | 「作者の裁定 2026-12-02 20:03 で取り下げた（P4-DISPLAY-SHELL-003）。cover は今のまま」 |
| 同上 | :285（DS-CLOCK-08）・:286（名前の箱と暗さ 0.45） | 「P4-DISPLAY-SHELL-003 が受けた」。:286 は出どころを DS-LAYER-33（spec:767）・DS-OPEN-62 と改め、DS-CSS-18 は bundle.css に値が無いことの記録と書き足す（§1.2） |
| 同上 | :369（AC07 の範囲の外の #11・#13・#14） | 「#11 は DS-LAYER-43 の取り下げで今の答えが決まりになった、#13・#14 は P4-DISPLAY-SHELL-003 で改めた」 |
| 同上 | :380（AC08 (1)。cover に上がったカードの間を入れない・clockRect(6) は 620・clockText） | 「cover は今のまま決まりになった（DS-LAYER-43 の取り下げ）、時計は P4-DISPLAY-SHELL-003 で改めた」 |
| reconstruction/contracts/p4-display-shell-002-tables.md | :23（§0 の範囲の外）・:253（§6 の DS-LAYER-43 の行） | 「DS-LAYER-43 は作者の裁定 2026-12-02 20:03 で取り下げた（P4-DISPLAY-SHELL-003）」 |
| 同上 | :39（守らない物「上がった右の列のカードの間に下がった緊急地震速報のカードが見えること」） | 「取り下げで、この形が決まりになった（P4-DISPLAY-SHELL-003）」 |
| 同上 | :54（§1 の cover「変えない（DS-LAYER-43 は範囲の外）」） | 「DS-LAYER-43 は取り下げ。cover は今のまま（P4-DISPLAY-SHELL-003）」 |
| 同上 | :217（§3 の #11「DS-LAYER-43 を当てる回で…改まる」） | 「改まらない。DS-LAYER-43 は取り下げ（P4-DISPLAY-SHELL-003）」 |
| 同上 | :219（#13）・:220（#14）・:254・:256（§6 の時計と暗さ） | 「P4-DISPLAY-SHELL-003 で改めた」。:256 は §1.2 と同じ |
| reconstruction/contracts/p4-order-plan.md | :114（S0 の行）・:134（6 件の時計の「左 620px・上 960px」） | :114 に本契約の ID と配送の commit、:134 に下の中央 (853, 960, 214, 80) と年月日なし（DS-CLOCK-08） |

- 数え方: 001 の JSON・001 の表・002・計画・p4-shell-types.json・型を「620・0.6・0.45・dim・暗さ・暗くする値・cover・年月日・clockText・clockRect・sixX・DS-LAYER-43・DS-CLOCK-08・CLOCK-SIX・17px・DS-OPEN-62・DS-LAYER-33・DS-CSS-18・下の中央・上がったカードの間」で引いた（.s0v3work/grep001.py、git に入らない）。上の表のほかの hit は、記録（その時の裁定・レビューの字。001 の JSON :45〜:52・:58・:112・:113・:119・:126・:134・:161・:876、001 の表 :16・:45・:46・:437〜:441・:471〜:480・:545・:576）、今も成り立つ（001 の JSON :311・:359〔cover の費用の内訳。cover を変えないので〕・:526〔AC06 (9) の cover。取り下げで今の字が決まり〕・:555〔(1) の「中間の層のカードは点が frame の cover の中なら当たらない（最上層のカードの間は地図）」。最上層の緊急地震速報の場所どうしの間のこと〕・:590〔(4) は clockText の字の形で、clockText は変えない。6 件の字は clockText を通らない〕・:638〔(2) 6 件で F の場所の外へ動かす〕・:697〔表 §1.2 と一致〕・:743・:783、001 の表 :37・:49・:75・:99・:118・:139・:145〔§3.1 の 9 の cover〕・:147・:158〜:164・:185・:273・:305・:330・:363・:365・:395・:412・:429、p4-shell-types.json の clockText・dim の行、計画 :546・:96・:113・:115・:125・:127・:371・:396・:766・:789）。
- DS-LAYER-43・上がったカードの間・17px に下がった・DS-CLOCK-08・AN・09:56 で 001・002・計画を引き直した（r3）。上の表のほかの hit で記録として直さない物: 002 の表 :228（002 の改めの前後の比べで、#11 の答えは同じと書く）、 002 の表 :176（P4-DS-D-CLOCK-SIX が DS-CLOCK-08 に改まったことの記録で、自分で「本契約は記録だけ」と書く）、002 の表 :297（002 の範囲の外の一覧で、001 の 3 行は上の表で改める）、002 の JSON :130（Q-DS2 の closed。2026-11-28 09:56 の AN の裁定の写し）、002 の JSON :158（P4-DS-D-READINGS が改まったことの記録）、001 の JSON :52（P4-DS-D-CLOCK-SIX の ruling。002 が「DS-CLOCK-08 で改まった」を書き足し済み）。
- 001 の JSON :575 と 001 の表 :455 は p4-shell-types.json が引くので、書き足しを当てない（002 と同じ）。

### 7.2 そのほか

1. spec:780（DS-LAYER-43）を取り下げの字に改める（行の中。例「（取り下げ: 作者の裁定 2026-12-02 20:03。上がったカードの間は切らず、下がったカードが見え、押すと上げたカードが戻る。P4-DISPLAY-SHELL-003）」）。spec:659（DS-LAYER-13）の 2 文目「右の列で 2 枚が押して上がったときも…（§16 の DS-LAYER-43）」も同じく取り下げに改め、1 文目（作者の裁定 2026-11-24 19:12）は残す。引く «» の付け直しは §7.3。
2. DS の README:235・:337 は本契約の範囲の外（親が別の子に直させる）。
3. spec の DS-CLOCK-08・DS-LAYER-33 は改めない（実装が字に合わせる）。spec:690（DS-OPEN-62）と spec:392 の「見本は未反映」「bundle.css にはまだ入れていない」は DS の見本の話で、本契約で変わらない。

### 7.3 «» の付け直し（実装と配送）

| 引かれる file | 引く契約の行 | 本契約の実装でずれるか | 本数 |
|---|---|---|---|
| tokens.ts :40・:41 | p4-shell-types.json:344・:345 | ずれない（:11・:18・:19 の行の中だけ） | 0 |
| layout.ts :73・:124・:258 | 002 の表 :52・:66・:65（checker は照らさない） | ずれない（:37 の行の中だけ） | 0 |
| layout.ts :60 | 002 の表 :50（«7c7ab5c0182eecc4»。checker は照らさない） | 86e242ba で既に合わない（002 の表 :8 が「次の改訂で付け直すか外す」と書き残した。今の :60 は `const shifted = cover.some(…)`）。本契約の実装で :60 はずれない | 1（配送で今の :60 の字に付け直す） |
| frame.ts :49・:52・:86・:104・:116・:120・:134 | p4-shell-types.json の 7 本、002 の表 :61 | ずれない（:9・:126 の行の中だけ） | 0 |
| main.ts :61・:87・:90・:94・:162・:171・:191 | p4-shell-types.json の 7 本 | 変えない | 0 |
| types.ts :12・:15・:25・:44・:51・:67・:72・:74・:77・:83 | p4-shell-types.json の 8 本、002 の表 :45〜:47 | 変えない | 0 |
| time.ts :33 | p4-shell-types.json:368 | 変えない | 0 |
| layers.test.ts :117・:150 | 002 の表 :96・:340 | ずれない（:26・:28 の行の中と、:211〜:228 の it の中） | 0 |
| frame.test.ts :6・:17 | p4-shell-types.json:397・:398 | ずれない（:91 の行の中） | 0 |
| smoke.mjs :24 | p4-shell-types.json:399 | ずれない（:215 より後に足す） | 0 |
| index.html | 0 本 | — | 0 |
| 計画 :114（配送の書き足し） | 001 の JSON :466・:546・:564（照らす）、001 の表 :4・:471 | 配送で字が変わる | 5 |
| spec :780（§7.2 の 1 の取り下げ） | 002 の JSON :373・:382、本契約の JSON の AC01 の evidenceRefs（照らす）、本契約の表 §1.1 の 1 本（照らさない） | 配送で字が変わる | 4（照らすのは 3） |
| spec :659（§7.2 の 1 の 2 文目の取り下げ） | 001 の JSON :535、本契約の JSON の AC01 の evidenceRefs（照らす）、001 の表 :54・:139・:145、本契約の表 §1.1 の 1 本（照らさない） | 配送で字が変わる | 6（照らすのは 2） |
| 002 の JSON :286・002 の表 :256（§7.1 の書き足し） | 本契約の表 §1.2 の 2 本（照らさない） | 配送で字が変わる | 2 |

- 数えた道具: .s0v3work/cites.py（git grep で reconstruction/contracts と docs/specs の «» を全パスと basename の形で引いた。smoke.mjs は別の file〔chrome-eew〕に同じ名があるので全パスだけで数えた）。
- 001・002 の JSON・表への書き足し（§7.1）を引く «» は 2 本（本契約の表 §1.2 が 002 の JSON :286 と 002 の表 :256 を引く。001 の JSON :575 と表 :455 は当てない）。書き足した 001・002 の JSON と、付け直した本契約の JSON は sha256 を取り直す。
- spec:780・:659 の数えの字: «3be5f641f444b034»・«c6d908156ef0354e»・reconstruction-display-design.md:780・:659（git grep、reconstruction と docs。r3 の書き換えの後の本契約を含めて数えた）。本契約の JSON は AC01 だけが spec:780・:659 を引く（AC04 の spec:780 は r3 で外した）。

## 8. 足す仕組みと、無いと何が壊れるか

| 足す物 | 無いと何が壊れるか |
|---|---|
| LAYOUT.clock の sixW | clockRect が 6 件で幅 540 のまま（DS-CLOCK-08 の 214px にならない） |
| `#clock-date:empty` の決まり | 時刻の字が箱の中心から 9px 右へ寄る（§2.2） |

- 足さない物: 上がったカードの間の矩形（DS-LAYER-43 の取り下げ）、時計の字の新しい関数（formatJstTime を使う）、状態・事象・型の欄。

## 9. 読んだ範囲

- reconstruction/src/display/screen/ の layout.ts・frame.ts・main.ts・tokens.ts・time.ts 全行、index.html の style の grep（:21・:36〜:40・:51）。
- reconstruction/contracts/p4-display-shell.types.ts :36〜:87。
- reconstruction/test/screen/ の layers.test.ts 全行、frame.test.ts :1〜:40・:60〜:end、screen-fixture.ts 全行、smoke.mjs :40〜:75・:120〜:270、shell-types.test.ts は raised・cover の grep。
- 002 の JSON 全行・表 全行。001 の JSON :464・:526・:638 全文、:520・:697・:735 は字で絞って、001 の表 :33・:40・:59・:107・:118・:145・:147。p4-order-plan.md :114・:128〜:136。
- docs/specs/reconstruction-display-design.md の :214・:367〜:373・:392・:636〜:638・:659〜:663・:667・:676・:690・:697・:703〜:709・:721〜:723・:765〜:768・:776〜:781・:815。
- DS の README（版 42、repo 外）の時計・暗さ・17px の grep の行、Clock の README 全行。判断カード 2026-12-01（repo 外）全行、2026-11-27（repo 外）の :419〜:422・:480〜:537。
- 計算: T01 の期待値（JSON の testMapping）は layout.ts の式（:50・:57・:66・:70〜:71・:87〜:88・:290〜:291・:294〜:298）を手でたどった値。走らせていない。
