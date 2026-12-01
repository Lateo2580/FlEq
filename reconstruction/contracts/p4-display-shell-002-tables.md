# P4-DISPLAY-SHELL-002 の設計の表 r0（S0 の状態の改訂: 右の列を上げた状態・一部でもずらす）

- 起草: 2026-12-01 17:54（date の値。起草の子 r0）。基点 ef9839e20848ab92149a593c8c8b9db3bf131c8f（branch draft/p4-s0-002、main と同じ）。行番号と anchor はこの HEAD の値。baseOid は割り当てない（unassigned）。
- 入力: 下調べ `2026-11-29-S0-改訂の下調べ.md`（repo 外、main 34584be2 で読んだ物。34584be2..ef9839e2 の差は reconstruction/contracts/p4-display-shell-tables.md の 1 行〔§12 の 18 の «»〕と spec の 3 行〔:729・:730・:740。§16 の中の「DS の中の不揃い」の項〕で、本契約の引く行に掛からない）、`2026-11-29-C0-S0の意味が変わる行.md`・`2026-11-29-C0-裁定の写しの台帳.md`（L-25・L-29〜L-33・L-40・L-111・L-112）・判断カード `2026-11-27-P4-C0-今日の地震の行の字.md`（どれも repo 外。「カード:n」はこの判断カードの n 行目）、表示設計 spec r5（docs/specs/reconstruction-display-design.md）の DS-LAYER-05〜07・09・13・15・17〜23・30・31・38・41〜44、DS-CLOCK-08。
- 改める元: P4-DISPLAY-SHELL-001（以下 001。reconstruction/contracts/p4-display-shell.json・-tables.md・.types.ts）。001 の file は本契約で変えない（p4-shell-types.json が 001 の JSON の :575 を引く）。001 の字の改め方は §2.8 と §7。
- 記号: 〔作〕は判断カードの「」の作者の字で裏の取れる所（「推奨で」の返事は問いの ★ に書いてあった字までを裏付ける）。〔統決〕は統合担当の決め、〔統読〕は統合担当の読み、〔起案〕は起草の子が置いた案（発注前点検で統合担当が確定する）。

## 0. 結論

- 持ち方（P4-DS2-D-HOLD=甲、〔統決〕）: `ShellState` を `{ open; raised; rightRaised; eew }` にする。`raised` は左の列の上がったカードの id の組（今の形と同じく 1 枚ずつ）、`rightRaised` は右の列のカードを全部上げているか。
- 押したとき: 右の列の暗いカード（ずれて出た所を含む）を押すと `rightRaised` を真にする。右の列の下がった緊急地震速報のカード（A〜C）を押すと偽にする。左の列は今のまま（暗いカードを押すと id を足し、下がった D〜F を押すとその under の id を外す）。
- 描くとき: screenFrame は、今のページの左の列のカードのうち `raised` にある id と、`rightRaised` が真なら今のページの右の列のカードの id を全部、placeLayers に渡す。ページが送られても `rightRaised` は変わらないので、次のページの右の列のカードも全部上がる（DS-LAYER-42）。
- 戻すとき: sync で緊急地震速報のカードの組が変われば、`raised` を空にし `rightRaised` を偽にし閉じる（DS-LAYER-21・42、D3）。
- 列の知り方（P4-DS2-D-COLUMN-OF=A、〔起案〕）: `ShellPlacement` と `ShellDrawCard` に `column` を足す。型の行は今の行の中で足し、p4-shell-types.json の引く行（types.ts:74・frame.ts:120 ほか）の字を変えない。付け直しは 0。
- 一部でもずらす（〔作〕2026-11-27 18:21・18:48）: placeLayers の列のカードは「覆い E と面で重なれば暗くし、96px ずらす」。全体が入るかを見ない（今の layout.ts:60 の `covered` の条件を外す）。
- DS-LAYER-19 の式（下がった緊急地震速報のカードを、上がったカードの和に全体が入ればずらす）は残す（P4-DS2-D-L19-CODE=A、〔起案〕）。一部でもずらす形では当たらない（§3 の I6、§2.3 の算術）。
- 作者に出す未決は 2 つ（P4-DS2-D-FALL-ON-PAGE、P4-DS2-D-NEW-RIGHT）。どちらも推奨は今の字のまま動く A で、A なら実装の形は §0 のまま。
- 範囲の外（今の配置のまま。§6）: DS-LAYER-43（上がったカードの間の 17px）、DS-CLOCK-08 の時計の矩形と字、名前の箱、暗さ 0.45、DS-LAYER-11 の表、開いたカードの一式、hover。

## 0.1 守る条件（JSON の P4-DS2-AC01）

press・sync・ページの番号の変化（S1 が替える）・snapshot の変化のどの後も、次が成り立つ。条文はこれを守る形で書き、試験は各段の後にこれを照らす。

| # | 条件 | 支える条文 | 例外（名指し） |
|---|---|---|---|
| I1 | `raised` に入るのは、開いていない間に、今の state で組んだ frame の上で押した、暗い左の列のカードの id だけ。外れるのは、その id を under に持つ下がった左の列の緊急地震速報のカード（D〜F）を押したときと、組の変わる sync だけ | AC03 (2)(3)、AC04 | — |
| I2 | `rightRaised` が真になるのは、開いていない間に、今の state で組んだ frame の上で暗い右の列のカードを押したときだけ。偽になるのは、下がった右の列の緊急地震速報のカード（A〜C）を押したときと、組の変わる sync だけ。ページの番号の変化・組の同じ sync・開く・閉じるでは変わらない | AC03 (2)(4)、AC04、DS-LAYER-41・42 | — |
| I3 | 描く frame で、`rightRaised` が真で緊急地震速報のカードが 1 件以上なら、今のページの右の列のカードは全部最上層にあり、暗くない。偽なら右の列のカードは 1 枚も上がっていない | AC05 (1)、AC06 (3) | 緊急地震速報 0 件では `rightRaised` は真にならない（I2 の押せる暗いカードが無い。0 件へ減るのは組の変わる sync） |
| I4 | 描く frame で、左の列のカードが上がっているのは、その id が `raised` にあり、今のページにあり、緊急地震速報の場所に面で重なるときだけ（D2、S4 の左の列の分） | AC05 (1)、AC06 (3) | — |
| I5 | 下がった緊急地震速報のカードは状態に持たず、毎回、上がったカードの矩形と面で重なる場所から導く。下がったカードの under は 1 つの列のカードの id だけ（左の列のカードの x は 40〜676、右の列は 1244〜1880 で、場所の列をまたいで重ならない） | AC06 (2)(4)、AC16 (2)（001） | — |
| I6 | 列のカードの位置と暗さは覆い E だけで決まり、上がっているかに依らない。暗い ⇔ ずれている（一部でも覆われたら 96px ずらす）。下がった緊急地震速報のカードは 96px ずれない（DS-LAYER-19 の式は残すが、上がったカードは必ずずれているので、場所の端の 96px〔左 40〜136・右 1784〜1880〕を覆うカードが無い） | AC06 (1)(2)、DS-LAYER-20・31・30・19 | 001 の入力の条件（AC06 (10)）を破る入力。答えは定めない |
| I7 | reduceShell は変えないとき同じ object を返す。press は frame.shell が今の state と同じ object のときだけ効く（R2） | AC03 (1)、001 の AC07 (0) | — |

- 守らない物（名指し）: 上がった右の列のカードの間（17px）に下がった緊急地震速報のカードが見えること（DS-LAYER-43、範囲の外。§3 の #11）。6 件の時計が左 620px・年月日つきのままであること（DS-CLOCK-08、範囲の外。§3 の #13・#14）。

## 1. 今の材料と、どこが変わるか

| 読む所 | file:行 | 今の振る舞い | 本契約で変わるか |
|---|---|---|---|
| ShellState | reconstruction/contracts/p4-display-shell.types.ts:51 «9fa799f775283c5b» | `{ open; raised; eew }`。:49 のコメント「raised は上がったカードの id（DS-LAYER-06・15）」 | :51 の行の中で `rightRaised: boolean` を足す。:49〜:50 のコメントを行の中で改める（raised は左の列だけ） |
| ShellPlacement | reconstruction/contracts/p4-display-shell.types.ts:44 «c871966444ee320b» | column の欄が無い | :44 の行の中で `column: ShellColumn` を足す（:43 のコメントも行の中で） |
| ShellDrawCard | reconstruction/contracts/p4-display-shell.types.ts:74 «e27ccad13c2858dc»・:75 | column の欄が無い。:74 は p4-shell-types.json が引く | :75（`mark` の行）の中で `column: ShellColumn` を足す。:74 の字は変えない |
| ShellEvent・ShellLayerInput | reconstruction/contracts/p4-display-shell.types.ts:54・:42 | press・sync。placeLayers の raised は id の組 | 変えない（ページの事象を足さない。placeLayers の入力は id の組のまま） |
| ずらし | reconstruction/src/display/screen/layout.ts:60 «7c7ab5c0182eecc4» | `shifted = dimmed && covered(card.rect, cover)`（全体が入るときだけ） | `shifted = dimmed`（§2.3） |
| 上がったカード | reconstruction/src/display/screen/layout.ts:66 | raised の id で、緊急地震速報の場所に面で重なるもの（D2） | 変えない（右の列では D2 は起きない、§2.1 の算術） |
| 下がったカードのずらし | reconstruction/src/display/screen/layout.ts:72 «60506f7e3d46d3ed» | 上がったカードの和に全体が入ればずらす（DS-LAYER-19） | 変えない（P4-DS2-D-L19-CODE=A）。当たらない |
| cover | reconstruction/src/display/screen/layout.ts:87 | 最上層の矩形と、最上層の緊急地震速報の場所どうしの間 | 変えない（DS-LAYER-43 は範囲の外） |
| 置いた物の列 | reconstruction/src/display/screen/layout.ts:73・:79〜:85 | ShellPlacement に列を入れていない | 列のカードと上がったカードは card.column、緊急地震速報の場所（最上層も下がったものも）は slot.column、開いたカードは "left"（001 の AC06 (10) の入力の条件） |
| sync | reconstruction/src/display/screen/layout.ts:277 | 組が違えば `{ open: false, raised: [], eew }` | `rightRaised: false` も入れる |
| 下がったカードを押す | reconstruction/src/display/screen/layout.ts:289〜:291 | under の id を raised から外す | 相手の column が "right" なら `rightRaised` を偽、"left" なら今のまま（§2.4） |
| 暗いカードを押す | reconstruction/src/display/screen/layout.ts:293 | その id を raised に足す | 相手の column が "right" なら `rightRaised` を真、"left" なら今のまま |
| 今のページで絞る | reconstruction/src/display/screen/frame.ts:99〜:102 | `shell.raised` のうち今のページの列のカードにある id（S4） | 左の列のカードにある `raised` の id と、`rightRaised` なら右の列のカードの id 全部（:99・:102 の行の中） |
| 描く 1 枚 | reconstruction/src/display/screen/frame.ts:120 «fbf09f62b14f5ba6»・:121 | placement から ShellDrawCard を作る。:120 は p4-shell-types.json が引く | :121 の行の中で `column: placement.column` を足す。:120 の字は変えない |
| 初めの状態 | reconstruction/src/display/screen/main.ts:59 | `{ open: false, raised: [], eew: [] }` | 行の中で `rightRaised: false` を足す。:61 以降の行はずらさない |
| 押下の経路 | reconstruction/src/display/screen/main.ts:239〜:243 | reduceShell を呼ぶだけ | 変えない（smoke.mjs:54 の正規表現の差し替えが当たる字のまま） |
| 本文の無い形 | reconstruction/src/display/screen/layout.ts:123 «8a8a24e479f66f8b» | 全ページに同じ id で出る | 変えない。右の列が上がっている間は全ページで上がる（§3 の #3） |

- layout.ts を «» で引く契約は 0 件（`git grep` で reconstruction/contracts と docs/specs を見た）。layout.ts の中は行の数を変えてよい。表の layout.ts の «» は起草の時の行の字で、JSON は引かない。

## 2. 決めること

### 2.1 持ち方（P4-DS2-D-HOLD、〔統決〕で甲）

| 案 | 形 | 判断 |
|---|---|---|
| ★甲 | `raised: string[]`（左の列）＋`rightRaised: boolean` | 採る。ページの事象を足さずに DS-LAYER-42 を満たす。左の列の押下と Q4・Q5 の期待を変えない |
| 乙 | `raised: { left: string[]; right: boolean }` | 採らない。Q4・Q5 の期待（`raised` の配列）を変える |
| 丙 | `raised: string[]` に右の列のページの id を全部入れる | 採らない。ページが替わるたびに組を替える事象が要り、その事象は契約の無い S1 が送る。事象が無いと、本文の無い形のカード（layout.ts:123）だけが次のページでも上がったままになる（カード:572 の「このままだと、毎ページ出る小さいカード…は上がったまま」と同じ） |

- 右の列で D2（緊急地震速報に重ならない上がったカードは上がっていない扱い）は起きない（〔統読〕、下調べ §4 の算術を起草で確かめた）: 緊急地震速報が 1 件なら場所 (1340, 40, 540, 1000) が列の全部を覆う。2 件・3 件なら場所の間は 16px・17px で、列のカードの最小の高さ 90px（001 の AC06 (10)）より小さいので、どのカードも場所の 1 つと重なる。4〜6 件の右の列は 3 件と同じ場所。0 件では暗いカードが無く `rightRaised` は真にならない。spec:706（DS-LAYER-20 の末尾）の「D2 は左の列に当てる」〔統読〕は、placeLayers の D2 の照合を列を問わず今のまま残しても画面が変わらない。
- 同じ算術で、右の列のカードは緊急地震速報が 1 件以上の間、全部が覆い E に全体が入る（一部でもずらす前から全部ずれていた）。右の列は一部でもずらす改訂の影響を受けない。

### 2.2 押した相手の列の知り方（P4-DS2-D-COLUMN-OF、〔起案〕）

| 案 | 形 | 判断 |
|---|---|---|
| ★A | `ShellPlacement`・`ShellDrawCard` に `column: ShellColumn` を足す。placeLayers が入力の ShellMiddle の column（緊急地震速報の場所は screenFrame が場所の x から決めた列、frame.ts:75）を写す | 推奨 |
| B | reduceShell の中で、相手の矩形の中心の x が画面の中央（960）より左か右かで決める | 採らない |

- 理由（1 行）: 列は割りと場所の番号が既に知っている事実で、矩形から読み直すと「左右の列は画面の中央で分かれる」という書いていない入力の条件に頼る。A でも types.ts:74・frame.ts:120 の字を変えずに書けるので、p4-shell-types.json の付け直しは 0 件。
- 無いと何が壊れるか: reduceShell が押した暗いカード・下がったカードの列を知れず、DS-LAYER-41（右の列は全部上がる・全部戻る、左の列は 1 枚）を書けない。

### 2.3 一部でもずらす（〔作〕）と DS-LAYER-19 の式（P4-DS2-D-L19-CODE、〔起案〕）

- 作者の字: 2026-11-27 18:21「確かめADは、 **横に** ずれたカード＝押せるという前提があるため、 **縦に** ずれたカード＝押せるかわからないという判断になりそうです。　そのため一部だけ隠れていてもずらしてください。」（カード:364）。開いたカードに覆われる列のカード（DS-LAYER-30）は 18:48「確かめについてはどちらも推奨でOKです。」で、問い AK の ★「同じ形（一部でもずらす・暗いまま名前の箱。押すと開いたカードが閉じてそのカードが見える）を当てる」（カード:444・:454）。名前の箱は範囲の外。
- 下がった緊急地震速報のカードを一部でずらすかは裁定の外で、DS-LAYER-19 の「全体」のまま（〔統読〕、spec:765・:706）。
- 当たらないこと（〔統読〕、算術）: 上がるカードは緊急地震速報の場所と面で重なる（layout.ts:66）ので覆い E と重なり、暗く、ずれている。ずれた左の列のカードの x は 136〜676 で、左の場所 40〜580 の x 40〜136 を覆わない。ずれた右の列のカードの x は 1244〜1784 で、右の場所 1340〜1880 の x 1784〜1880 を覆わない。列をまたいでは重ならない。開いたカードは下がったカードのずらしの和に入らない（layout.ts:72 は under の矩形だけ）。よって上がったカードの和に場所の全体が入る組は無い。spec:704 の「撮った 6 場面と x の算術では出ていない」と同じ結論。

| 案 | 形 | 判断 |
|---|---|---|
| ★A | layout.ts:72 の式と `covered` を残す | 推奨。spec:704 は「条文は残す（統合担当の決め 2026-11-29）」で、式はその条文のただ 1 つの実装。消すなら spec の条文を先に改める |
| B | :72 の式を消し、`shifted: false` に固定し、使い手の無くなる `covered` も消す | 採らない（spec と式が食い違う） |

- 費用: 列のカードごとの `covered` の照合が無くなり、P4-DS-RES-01（001）の「列のカードと覆い E の照合は 1 枚につき場所 6・間 5・開いたカード 1」は面の重なりだけになる。上限の字（O(n log n)）は変えない。

### 2.4 下がった緊急地震速報のカードを押したときの列（P4-DS2-D-FALLEN-COLUMN、〔起案〕。DS-LAYER-41 の〔統読〕）

| 案 | 形 | 判断 |
|---|---|---|
| ★A | 押した下がったカードの列で決める。右の列（A〜C）なら `rightRaised` を偽、左の列（D〜F）なら under の id だけを `raised` から外す | 推奨 |
| B | どの下がったカードを押しても右の列を全部戻し、左の列は under の id を外す | 採らない |

- 理由: 下がったカードの under は 1 つの列のカードだけ（I5）で、DS-LAYER-06 の文 2「押す前の重なりに戻る」は押したカードの重なりを戻す字。DS-LAYER-41 の「下がった緊急地震速報のカードを押すと、上がっていた右の列のカードが全部戻る」は右の列の場所（A〜C）の字と読む。D を押して右の列まで戻ると、押していない側の画面が変わる。

### 2.5 ページが送られて下がる緊急地震速報のカードが変わるとき（P4-DS2-D-FALL-ON-PAGE、作者・未決。下調べ §5 の #2）

場面: 10:00 に緊急地震速報 3 件（A 40〜362・B 379〜701・C 718〜1040、右の列）と警報のページが 2 つ（1 ページ目は警報のカード 40〜583、2 ページ目は特別警報の区分のカード 40〜1040）。10:01 に 1 ページ目の警報のカードを押すと、警報のカードが上がり A・B が下がる（C は最上層のまま）。10:01 の 12 秒後に 2 ページ目へ送られる。

| 案 | 10:01 の 12 秒後の画面 | 判断 |
|---|---|---|
| ★A | 2 ページ目の特別警報のカードが上がり、A・B・C が全部下がる。1 ページ目に戻ると C が最上層へ戻る（下がるカードはページごとに、上がったカードと重なる場所から決め直す） | 推奨。DS-LAYER-15「そのカードに重なっていた緊急地震速報のカードは、何枚でも全部、中間の層へ下がって暗くなる」と DS-LAYER-42「ページが送られても上がったまま」をそのまま当てた形で、状態を足さない |
| B | 右の列が上がっている間は、重なるかに依らず A〜C を全部下げる（C は 1 ページ目でも下がる） | 採らない。DS-LAYER-15 の「重なっていた」を右の列だけ改める字が要り、重ならない下がったカードの under と押したときの相手の決め方を足す |

- 状態に下がったカードの組を持ち、押したページの組のまま保つ形は、001 の AC16 (2)「下がったカードを状態に持たない」を改めるので案に入れない。
- A なら実装は §0 のまま（足す物は無い）。B なら placeLayers に「右の列が上がっている」の入力を足す改訂になる。

### 2.6 右の列が上がっている間に右の列のカードが替わるとき（P4-DS2-D-NEW-RIGHT、作者・未決。下調べ §5 の #4）

場面 1（起きやすい方）: 10:00 に緊急地震速報 1 件（A、右の列の全部 40〜1040）と警報のカード 1 枚（40〜583）。10:01 に警報のカードを押すと、警報のカードが上がり A が下がる。10:02 に同じ A が出ている間に、別の府県の警報のカードが届き右の列に 2 枚目（600〜1000）が並ぶ。
場面 2: 場面 1 の 10:01 の後、10:03 に警報が全部解除されて右の列のカードが 0 枚になり、A は最上層へ戻る（重なる上がったカードが無い）。10:06 に同じ A が出ている間に新しい警報が届く。緊急地震速報のカードがいつまで出ているか（寿命、DS-OPEN-45）は E0 で決まっていないので、場面 2 の長さは仮の数。

| 案 | 10:02・10:06 の画面 | 判断 |
|---|---|---|
| ★A | 10:02 は 2 枚目も上がった形で出る（A は下がったまま）。10:06 は新しい警報のカードが上がった形で出て、押していないのに A が下がる（右端の 96px だけになる） | 推奨。DS-LAYER-42 の「戻るのは緊急地震速報のカードの組が変わるか、下がった緊急地震速報のカードを押したとき」の字のまま。上がった状態の長さは緊急地震速報の組の長さで上限がある（組が変われば sync で戻る） |
| B | 右の列のカードの組が替わったら（増えた・減った・入れ替わった）右の列を戻す。10:02 に 1 枚目も戻り、2 枚とも暗くずれて A の後ろに出る。10:06 も暗くずれて出る | 採らない。sync に右の列のカードの id の組を足し、状態に前の組を持つ |
| C | 右の列のカードが 0 枚になったら戻す。10:02 は A と同じ（2 枚目も上がる）。10:06 は B と同じ（暗くずれて A の後ろ） | 採らない。sync に「右の列のカードがあるか」の真偽を 1 つ足す |

- A と B を分ける事実は場面 1 で出る（押した後に届いたカードを上げるか）。A と C を分ける事実は場面 2 で出る: 押していないのに緊急地震速報のカードが下がる時があるか。A では、上がった後に届いた警報のカードが上がって出て、その場所の緊急地震速報のカードが下がる（右の列で下がったカードは右端の 96px に印も震度も入らない、DS-OPEN-69）。
- 統合担当が添えた理由「押した人は警報のページを続けて読みたいはず」（カード:582、〔統読〕）は A の向き。

### 2.7 条文が無いが、今の決めの範囲で書ける所

- #5 ページが替わった後、描く前の押下（P4-DS2-D-STALE-PAGE-PRESS、〔統決〕の範囲）: 押下は描いてある frame の矩形で相手を決める。ページの番号は ShellState に無い（S1 が持つ）ので、R2（frame.shell が今の state と同じ object か）の対象に入らない。根拠は DS-LAYER-23 の字「押下は、描いた画面と、その画面を組んだ時の状態の組に当て」（docs/specs/reconstruction-display-design.md:709 «4458c7a23a81d028»、統合担当の決め 2026-11-24 22:0x）。旧い frame で右の列のカードを押すと `rightRaised` が真になり、次に描く新しいページの右の列に効く（列で持つので、押したカードが新しいページに無くても同じ結果）。左の列のカードを押して足した id が新しいページに無ければ I4 で上がらない。
- #12 左の列のページが送られたとき（P4-DS2-D-LEFT-PAGE、〔統決〕の範囲）: S4「raised の id が今のページの列のカードに無いときは無視する（状態から消すのは S1・E0）」（reconstruction/contracts/p4-display-shell-tables.md:322 «66e9978a86554e04»、統合担当の決め 2026-11-25 07:05）を左の列に限って残す。001 の AC05 (7)(d)（左の列で本文を持つ形のカードは mayHide のカードだけ）により、左の列のほかのカードは本文の無い形として全ページに出るので、上がった津波がページから外れる場面は今の入力の条件では起きない。S4 が効くのは snapshot でカードが消えた id と、(d) を広げる後の契約のとき。左の列のページ送りは DS-LAYER-41・42 に書かれていない（DS-LAYER-41 の左の列の字は「押した 1 枚だけ」）。
- #8 緊急地震速報 1〜3 件で右の列を上げたまま、暗くない今日の地震を押して開く（〔統読〕）: 開ける（state.eew が 3 件以下）。開いたカード（x 40〜580）と右の列の上がったカード（x 1244〜1784）と下がった A〜C は重ならない。DS-LAYER-23 が禁じるのは左の列の組だけ。

### 2.8 001 の ruling の字の改め方

| 001 の分岐 | 今の字（要点） | 改まった所 | 改まらない所 |
|---|---|---|---|
| P4-DS-D-READINGS（作者の裁定 2026-11-25 18:50、A） | 一部だけ覆われたカードも暗くする（AC06 (5)）・左の列のページの表示は今日の地震の見出しの行・状態の印の「上 40px」は上端・D1（上げても下げても列のカードは横に動かない、下がったカードは上がっていない列のカードの手前） | 「一部だけ覆われたカードは動かず暗くする」の「動かず」だけ。作者の裁定 2026-11-27 18:21（カード:364）で「一部だけでも覆われたら暗くして 96px ずらす」に改まった（spec:636・:765） | 暗くすること、ページの表示の置き場、上 40px、D1（横に動かないのは上げ下げで、覆いによるずらしは位置の決め方の中） |
| P4-DS-D-SECOND-GROUP（作者の裁定 2026-11-25 07:0x、A） | 暗くする形・開いている間は暗いカードの上を押しても閉じるだけ・開いている間は元のカードを描かない・組が変わると上げたカードを戻して閉じる（D3、DS-LAYER-21） | 無い。D3 の「上げたカードを戻して」は `raised` を空にし `rightRaised` を偽にすることになる。DS-LAYER-42 の「戻るのは緊急地震速報のカードの組が変わるか」とそろう | 全部 |
| P4-DS-D-CLOCK-SIX（作者の裁定 2026-11-25 07:0x、A） | 6 件の間だけ時計を左 620px・上 960px | 作者の裁定 2026-11-28 09:56「AMについてですが、この場合は年月日をなくし、時刻表示だけにして下部中央に表示するようにしましょう。」・10:12「AQはこれで大丈夫です！」（カード:514・:536）で DS-CLOCK-08 に改まった（spec:815）。本契約は記録だけ | 実装と試験（clockRect と clockText）は今のまま。時計の矩形と字は範囲の外（§6、図と測りの回） |

- 001 の questionResolutions のうち、本契約が字を改める物: Q-DS-SWAP-HOLES の「下がったカードは…上がったカードに全体を覆われたときだけ 96px ずらす（raised は id だけ）」の「raised は id だけ」（右の列は `rightRaised` で持つ）。Q-DS-SWAP の文 4（DS-LAYER-19・DS-OPEN-63）は残す（§2.3）。ほかの件は §5 の 1。

## 3. 組み合わせの表（下調べ §5 の 18 行。期待は本契約の後）

「範囲の外」は §6 の物で、期待は今の配置のまま。「試験」は §8 の testMapping。

| # | 組み合わせ | 期待 | 決める字 | 試験 |
|---|---|---|---|---|
| 1 | 右の列を上げた後、S1 がページを送る | `rightRaised` は真のまま。新しいページの右の列のカードが全部上がる | DS-LAYER-42〔作〕 | T03 |
| 2 | 1 の後、下がる緊急地震速報のカードの組が押さずに変わる（1 ページ目は A・B、2 ページ目は A・B・C） | ページごとに上がったカードと重なる場所から決め直す（2 ページ目は C も下がる） | P4-DS2-D-FALL-ON-PAGE（未決、推奨 A） | — （推奨 A は実装を足さない。毎回導く形〔I5〕は T02 の (b) と T03 の (a)(b) が見る） |
| 3 | 本文の無い形のカード（特別警報の小さいカード）が全ページに出る日に右の列を上げてページ送り | 全ページで、そのカードとほかの右の列のカードが全部上がる | DS-LAYER-42〔作〕 | T03 |
| 4 | 右の列が上がっている間に右の列のカードが入れ替わる・増える・0 枚になる（緊急地震速報の組は同じ） | `rightRaised` は真のまま。新しいカードも上がって出る。0 枚の間も真 | P4-DS2-D-NEW-RIGHT（未決、推奨 A） | — （推奨 A は sync を変えない。裁定の後に期待を足すかを決める） |
| 5 | ページが替わった後、描く前の押下 | 描いてある frame の矩形で相手を決める。右の列なら `rightRaised` が真になり新しいページに効く。左の列で足した id は新しいページに無ければ上がらない | P4-DS2-D-STALE-PAGE-PRESS〔統決〕の範囲 | — （今の R2 の試験〔001 の T12 (e)〕のまま） |
| 6 | 左で津波を上げ、右も上げた後に、下がった D を押す／下がった A を押す | D: `raised` から津波だけを外し、`rightRaised` は真のまま。A: `rightRaised` を偽にし、`raised` は変えない | DS-LAYER-41〔作〕、P4-DS2-D-FALLEN-COLUMN〔起案〕 | T02 |
| 7 | 右の列のカード 2 枚（1 枚目は A・B、2 枚目は C だけに重なる）を上げ、A を押す | 2 枚とも中間の層へ戻り、A・B・C が最上層へ戻る | DS-LAYER-41〔作〕 | T02 |
| 8 | 緊急地震速報 1〜3 件で右の列を上げたまま、暗くない今日の地震を押して開く | 開く。開いたカード・右の列の上がったカード・下がった A〜C が同時にあり、重ならない | 〔統読〕（§2.7） | — （001 の Q9 と T03 の組み合わせ。足さない） |
| 9 | 8 の後、開いたカードの外を押す | 閉じるだけ。`raised`・`rightRaised` は変えない | DS-LAYER-09（001 の AC07 (6)） | — （001 の Q7 のまま。閉じる式は state を写すので rightRaised も保つ） |
| 10 | 8 の後、緊急地震速報の組が変わる | 閉じ、`raised` を空、`rightRaised` を偽 | DS-LAYER-21・42 | T02 |
| 11 | 右の列で 2 枚が上がり、その間 17px を押す（範囲の外） | 今の配置のまま: cover に入らないので、17px に下がった緊急地震速報のカードが見え、押すとそのカードに当たり、右の列が全部戻る（DS-LAYER-43 を当てる回で、この点は地図になり変えない形に改まる） | DS-LAYER-41〔作〕（押した結果）、DS-LAYER-43 は範囲の外 | — |
| 12 | 左の列のページ送りで、上がった津波がページから外れて戻る | 今の入力の条件では起きない: 001 の AC05 (7)(d) で左の列の本文を持つカードは mayHide のカード（今日の地震）だけで、ほかのカードは本文の無い形として全ページに同じ id で出る。津波は上がったまま、緊急地震速報の場所と重なるページで上がる。`raised` の id が今のページに無いのは、snapshot でカードが消えたとき（状態から消すのは S1・E0）と、(d) を広げる後の契約（台帳 L-117 の C0）のとき | P4-DS2-D-LEFT-PAGE〔統決〕の範囲（S4 の左の列の分） | T03 の (d)（左の列の id が渡ること） |
| 13 | 緊急地震速報 6 件（範囲の外） | 今の配置のまま: 開けない。時計は (620, 960, 540, 80) で年月日つき。ずれた左の列のカードは x 136〜676 で時計の x 620〜676 と重なるが、左の列の下端は 943 以下で時計の上端 960 に届かない | 001 の AC07 (5)、時計は範囲の外 | — （001 の T02 の clockRect のまま） |
| 14 | 5 件 → 6 件（組が変わる。範囲の外） | sync で `raised` を空・`rightRaised` を偽にし閉じる。時計は左 40 → 620（今の配置のまま） | DS-LAYER-21、時計は範囲の外 | T02（sync） |
| 15 | shell.eew と frame.eew の件数が違う時 | 起きない。render は同じ now で sync と screenFrame を作る（main.ts:190〜:191） | 001 の AC16 (4) | — |
| 16 | 一部だけ覆われた左の列のカード（4 件の時の今日の地震 315.5〜362 が D と重なる）を押して上げる | (136, …) へずれた位置のまま上がる（DS-LAYER-18）。下がった D は x 40〜136 が見え、押せる | DS-LAYER-31・18〔作〕 | T01 |
| 17 | 開いたカードに一部だけ覆われたカードを押す | そのカードは (136, …) へずれている。押すと閉じるだけ | DS-LAYER-30〔作〕・09 | T01（位置）、001 の Q6・Q7（閉じる） |
| 18 | {A} → {A,B} → {A} が描く前に届き、その間に右の列の押下 | 最初の変化で `raised` が空・`rightRaised` が偽になり、押下は R2 で効かない | 001 の AC16 (4)・AC07 (0) | T02 |

- 足した行（下調べに無かった組）: 右の列が上がっている間に右の列の暗いカードを押す組は作れない（I3 で右の列に暗いカードが無い）。答えは「変えない（同じ object）」と書く（AC03 (4)）。右の列の下がったカードを `rightRaised` が偽の時に押す組も作れない（I5 で右の列の下がったカードは右の列のカードが上がっている時だけ）。答えは「変えない」。

## 4. reduceShell の表（改訂後。001 の表 §5.2 との違いだけ）

| 開いているか | 事象と相手 | 結果 | 001 との違い |
|---|---|---|---|
| 開いていない | press・下がった緊急地震速報のカードで column が "right"（A〜C） | `rightRaised` を偽（偽なら変えない） | 001 は under の id を raised から外す |
| 開いていない | press・下がった緊急地震速報のカードで column が "left"（D〜F） | `raised` から under の id を外す | 同じ |
| 開いていない | press・暗い列のカードで column が "right"（ずれて出た所を含む） | `rightRaised` を真（真なら変えない） | 001 は id を raised に足す |
| 開いていない | press・暗い列のカードで column が "left"（openable を含む） | `raised` に id を足す | 同じ |
| どちらでも | sync・組が違う | `{ open: false, raised: [], rightRaised: false, eew }` | `rightRaised: false` が加わる |
| ほか | 001 の表 §5.2 のまま | — | — |

## 5. 最初に閉じたこと（下調べの「確かめられなかったこと」）

1. questionResolutions の残り: 001 の 17 件のうち 10 件（Q-DS-SWAP・Q-DS-SECOND-GROUP・Q-DS-SWAP-HOLES・Q-DS-R1-REVIEW・Q-DS-R2-REVIEW・Q-DS-R3-REVIEW・Q-DS-R5-SWEEP・Q-DS-R6・Q-DS-R10・Q-DS-DELIVERY）は全文を読み、Q-DS-SWAP・Q-DS-SECOND-GROUP・Q-DS-SWAP-HOLES を除く 14 件を「raised・S4・D1・D2・D3・ずら・上が・下が・上げ・ページ送り・page・DS-LAYER-06/15/18〜21/23/30/31/41〜43」で引いた。Q-DS-SWAP・Q-DS-SWAP-HOLES のほかに当たったのは Q-DS-SECOND-GROUP（D3 の凍結の元。改まらない、§2.8）、Q-DS-R1-REVIEW（2「押した点の相手は一番手前の面、間は地図」。#11 の今の動きの元で、本契約は変えない）、Q-DS-R2-REVIEW（15「frame の shell、旧い frame への押下は効かない」。I7 のまま）、Q-DS-R3-REVIEW（D1 と READINGS。§2.8）、Q-DS-R10（#17「ページの番号を外から替える公開物は置かない」。本契約も置かない）。ほかの 10 件（Q-DS-R4-REVIEW・Q-DS-R5-SWEEP・Q-DS-R6・Q-DS-COLUMN-FLOW-DETAILS・Q-DS-STATUS-WORDS・Q-DS-COLUMN-FLOW・Q-DS-R9・Q-DS-R11・Q-DS-DELIVERY・Q-DS-SPEC-REVISION）は引いた字に当たらない（割り・client・host・字・時計・配送の件。Q-DS-R6 の clockRect の入力は範囲の外の時計）。cards.ts の登録は 0 本（reconstruction/src/display/screen/cards.ts:5 «7d833957d2a56b5c»）で、津波の大きいカードの枚数を決める T0 と C0 は起草されていない。よって「2 枚並ぶ形は無い」とは確かめられない。探した範囲は spec の「津波の大きいカード」「設定した地域のカードは」「枚」と、reconstruction/contracts の p4-tsunami-multi-event.json の objective（1 つの記録に続ける形で、カードの枚数は書かない）。甲では左の列は id ごとに持つので、2 枚並んでも押した 1 枚だけが上がり、状態の答えは変わらない。並んだときに名前の箱をまとめるか（DS-LAYER-38）は範囲の外。
3. ShellFrameInput・screenFrame・reduceShell を組む呼び手: reconstruction/tools に 0 件。reconstruction/src は frame.ts・layout.ts・main.ts（:59・:190〜:191・:241・:260）、試験は reconstruction/test/screen/ の layers.test.ts・frame.test.ts・shell-types.test.ts・screen-fixture.ts（frameOf は placement を展開するので `column` は手を入れずに入る）と smoke.mjs（:54〜:55 は main.js の押下の呼びと `const page` の字を正規表現で差し替える。本契約はその字を変えない）。X0（reconstruction/contracts/p4-persona-walk-tools3.json:155 «cc011a9c00ef7b44»、baseOid unassigned）は screenFrame を「使う口（変えない）」に挙げるが、まだ呼び手が無い。X0 が呼ぶときは ShellState に `rightRaised: false` を入れる（§7 の 4）。

## 6. 範囲の外（outOfScope。今の配置のまま）

| 物 | 今の配置（本契約の後も同じ） | 受ける回 |
|---|---|---|
| DS-LAYER-43（上がった右の列のカードの間 17px に地図を見せる。〔作〕09:56「APはその形で合っています。」） | cover は最上層の矩形と、最上層の緊急地震速報の場所どうしの間だけ（layout.ts:87）。上がったカードの間は入らない | 図と測りの回（Fable の親） |
| DS-CLOCK-08（6 件の時計） | clockRect(6) は (620, 960, 540, 80)、clockText は年月日つき（001 の T02・T06 (e) のまま） | 同上 |
| 名前の箱（DS-LAYER-32〜38、上がったカードに箱を出さない〔AP〕、同じ字の箱をまとめる） | 描かない（screen/ に箱は無い） | C0 または図の回 |
| 暗さ 0.45（DS-OPEN-62・DS-CSS-18） | 今の CSS の値 | 同上 |
| DS-LAYER-11 の表の取り直し | 表の値は変えない | 同上 |
| 開いたカードの一式（DS-LAYER-24〜29、「閉じる」・◀ ▶・分布） | 001 の AC07 (6) のまま | C0 発注 2・S1 発注 2 |
| hover（DS-LAYER-44） | 無い | S1 |
| DS-OPEN-45・46・75 | 001 のまま（D3・入れ替え・左の列に緊急地震速報がある間は開かない） | S1・E0 |

## 7. ほかの契約・計画・spec の字で、改める必要がある所（改めていない。配送で統合担当が当てる）

1. 001 の JSON と表（今の規則として書いている字）: AC06 (5)（「全体が入れば…ずらす」）・(6)・(7)、AC07 (3)(4)、AC16 (1)(2)、nonPersistedFields（「上がったカードの id の組」）、P4-DS-RES-01 の scope、decisionBranches の P4-DS-D-READINGS・P4-DS-D-CLOCK-SIX の reason の末尾、Q-DS-SWAP-HOLES の「raised は id だけ」、表 §3.1 の 4〜7、§3.2 の L5〜L7・L9・L13 の期待、§5.2、§5.3 の Q2、§5.4 の S1・S3・S4。改め方は「P4-DISPLAY-SHELL-002 で改めた（表の §n）」を行の中に書き足す形（行を足さない。p4-shell-types.json:332 が 001 の JSON の :575 を引く）。
2. 計画 reconstruction/contracts/p4-order-plan.md:114（S0 の行）と :124（C0 の行の「S0 の改訂」の字）: 本契約の ID と配送の commit を書き足す（行の中）。
3. 表示設計 spec: 変えない（r5 の字のまま。DS-LAYER-19 の「条文は残す」も変えない）。
4. X0（P4-PERSONA-WALK-TOOLS-003）の起草・実装: screenFrame に渡す ShellState は `{ open: false, raised: [], rightRaised: false, eew: [] }`。
5. «» の付け直し: 本契約の実装は «» で引かれた行の字を変えない（§9）。実装の付け直しは 0 本の見込み。check-contract の FAIL が出たら実装の成果物に列挙する。配送の 1・2 の書き足しは引かれた行の字を変えるので、同じ commit で付け直す: 計画:114 は 001 の JSON の AC04・AC06・AC07 の evidenceRefs（001 の JSON の :466・:546・:564、check-contract が照らす）と 001 の表（2 本）が引く。計画:124 は 001 の表と reconstruction/contracts/p4-uq-quake-rows-tables.md が引く（表は check-contract が照らさない）。001 の表の :322（S4）は本契約の表 §2.7 が引く（照らさない）。001 の JSON の :575 は p4-shell-types.json:332 が引くので、1 の書き足しは :575 の行に当てず、行を足さない。本契約の JSON は 001 の表の行も計画の行も引かない。

## 8. 既存の試験で期待が変わる所（実装の前に分かっているもの）

印: ◆ は状態の改訂で期待の意味が変わる。◇ は一部でもずらす改訂で期待が変わる。○ は ShellState・ShellDrawCard の形だけ（欄を足す）。

| 試験 | file:行 | 今の期待 | 改訂後 | 理由 | 印 |
|---|---|---|---|---|---|
| 001 T02 L5・L6 | reconstruction/test/screen/layers.test.ts:65〜:74 | 今日の地震 (40, 315.5, 540, 300)・津波 (40, 315.5, 540, 322) は暗いだけ | 暗く、(136, 315.5, …) へずれる | D（40〜362）と一部が重なる。DS-LAYER-31 | ◇ |
| 001 T02 L7 | layers.test.ts:76〜:82 | 今日の地震 (40, 654.5, 540, 288.5) は暗いだけ | 暗く、(136, 654.5, …) へずれる | E（379〜701）と一部が重なる | ◇ |
| 001 T02 L9 | layers.test.ts:84〜:90 | 設定した地域 (40, 40, 540, 258.5) は暗いだけ | 暗く、(136, 40, …) へずれる | 開いたカード (40, 145, …) と一部が重なる。DS-LAYER-30 | ◇ |
| 001 T11 L13 | layers.test.ts:123〜:129 | 今日の地震は (40, 315.5) で上がり、E は (136, 379) へずれる | 今日の地震は (136, 315.5, 540, 464.5)・shifted で上がる。D・E は under が今日の地震で、どちらもずれない（E は (40, 379, 540, 322)） | DS-LAYER-31・18。DS-LAYER-19 は当たらない（§2.3）。試験の名前の「全体が覆われた E は 96px ずれ」も改める | ◇ |
| 001 T11 L11 の戻し | layers.test.ts:103〜:112 | `raised: ["warn"]` の状態で下がった A を押すと `raised` が空 | `rightRaised: true` の状態で押すと `rightRaised` が偽。placeLayers に渡す raised は ["warn"] のまま | 右の列は `rightRaised` で持つ | ◆ |
| 001 T04 Q2 | reconstruction/test/screen/layers.test.ts:150 «e385ad696f69536c» | `{ ...state, raised: ["warn"] }` | `{ ...state, rightRaised: true }` | 右の列の暗いカード。DS-LAYER-41 | ◆ |
| ST-T02 (カ) | reconstruction/test/screen/shell-types.test.ts:137 «46c59ef73e6d9660» | `raised: ["R"]`（右の列のカード）で slot の E が下がる | `rightRaised: true`（`raised: []`）で E が下がる。:138 の期待は同じ | `raised` は左の列の id だけで、右の列の id は screenFrame が渡さない | ◆ |
| 001 T12 (a) | layers.test.ts:181・:185 | `{ open: false, raised: [], eew: ["A", "B"] }` | `rightRaised: false` が加わる。:181 の base は `rightRaised: true` にし、組の変わる sync で偽になることを見る | DS-LAYER-21・42 | ○ |
| ShellState の字 | layers.test.ts:11・:104・:155・:162・:192・:198、reconstruction/test/screen/frame.test.ts:15・:71、shell-types.test.ts:23・:128 | `{ open; raised; eew }` | `rightRaised: false` を足す（:104 は ◆ の行で `true`） | 型の欄 | ○ |

- 期待の意味が変わる it は 7 本（◇ 4・◆ 3）。形だけの所は上の ○ の行。
- 期待が変わらない所（確かめた）: L1〜L4・L11・L12・L14、Q1・Q3〜Q9（Q4・Q5 は L12 の設定した地域と津波が前から全体を覆われていてずれていた、Q7 の (700, 300) はずれた設定した地域〔136〜676〕の外）、T12 の (b)〜(e)、001 T06・T10（smoke の T10-c1 は右の列のカード 1 枚なので、id で上げても全部上げても同じ）、clockRect（範囲の外）。
- screen-fixture.ts:16 の frameOf は placement を展開するので、`column` は試験の変更なしに ShellDrawCard へ入る。screen-fixture.ts:6 と smoke.mjs:24 は p4-shell-types.json が引くので変えない。

## 9. 変えてよい行の範囲（実装）

| file | 変えてよい所 | 変えない所 |
|---|---|---|
| reconstruction/contracts/p4-display-shell.types.ts | :43・:44（ShellPlacement の column とコメント）、:49〜:51（ShellState の rightRaised とコメント）、:70・:75（ShellDrawCard の column とコメント）。どれも行の中で、行を足さない | p4-shell-types.json が引く :12・:15・:25・:67・:72・:74・:77・:83 の字 |
| reconstruction/src/display/screen/layout.ts | placeLayers の column と :60 のずらし、reduceShell。行の数は変えてよい（«» で引く契約が無い） | :72 の式（P4-DS2-D-L19-CODE=A）、export の一覧 |
| reconstruction/src/display/screen/frame.ts | :99・:102・:121 の行の中 | p4-shell-types.json が引く :49・:52・:86・:104・:116・:120・:134 の字。行を足さない |
| reconstruction/src/display/screen/main.ts | :59 の行の中 | :61 以降の行の番号（p4-shell-types.json が :61・:87・:90・:94・:162・:171・:191 を引く）、smoke.mjs:54〜:55 が差し替える字 |
| reconstruction/test/screen/layers.test.ts・frame.test.ts・shell-types.test.ts | §8 の行と、testMapping の試験を足す所 | ほかの期待 |
| reconstruction/test/screen/screen-fixture.ts・smoke.mjs | 変えない | — |

## 10. 足す仕組みと、無いと何が壊れるか

| 足す物 | 無いと何が壊れるか |
|---|---|
| ShellState の `rightRaised` | 右の列の上がった状態をページ送りの後も保てず、次のページの右の列のカードが中間の層へ戻る（DS-LAYER-42）。本文の無い形のカードだけが上がったままになる |
| ShellPlacement・ShellDrawCard の `column` | reduceShell が押した相手の列を知れず、DS-LAYER-41 の右と左の違いを書けない（§2.2） |

- 足さない物: ページの事象（ShellEvent）、下がったカードの組の状態、右の列のカードの組の状態（P4-DS2-D-NEW-RIGHT=A のとき）、名前の箱の型。

## 11. 読んだ範囲

- reconstruction/contracts/p4-display-shell.types.ts 全行、reconstruction/src/display/screen/layout.ts 全行、frame.ts 全行、main.ts :40〜:110・:180〜:267、cards.ts 全行。
- reconstruction/test/screen/layers.test.ts 全行、frame.test.ts 全行、shell-types.test.ts :1〜:40・:120〜:162、screen-fixture.ts 全行、smoke.mjs :40〜:70・:195〜:240。
- 001 の JSON の decisionBranches・questionResolutions（17 件。10 件は全文、14 件を §5 の 1 の字で引いた）・AC06・AC07・AC16・nonPersistedFields・resourceLimits・outOfScope・testMapping、表 §3.1・§3.2・§5。
- docs/specs/reconstruction-display-design.md の :636〜:640・:659〜:663・:703〜:709・:712〜:717・:752・:765・:772・:778〜:781・:815。
- reconstruction/contracts/p4-shell-types.json の evidenceRefs（001 の型と screen のコードを引く 22 本）と ST-T02 (カ) の字、p4-persona-walk-tools3.json:155・:331、p4-order-plan.md:114・:115・:124。
- 判断カード（repo 外）:300〜:459 は字で絞って見た（18:21・18:48・★・作者の言葉）、:364・:444・:454・:460〜:616 は全行、台帳（repo 外）:1〜:40・L-25〜L-40・L-111・L-112、下調べと「意味が変わる行」（repo 外）の全行。
