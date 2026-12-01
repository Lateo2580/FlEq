# P4-DISPLAY-SHELL-002 の設計の表 r2（S0 の状態の改訂: 右の列を上げた状態・一部でもずらす）

- 起草: 2026-12-01 17:54（date の値。起草の子 r0）。基点 ef9839e20848ab92149a593c8c8b9db3bf131c8f（branch draft/p4-s0-002、main と同じ）。行番号と anchor はこの HEAD の値（r0 の commit 1c4c6da3 は契約の 2 file だけなので、src と試験の行は同じ）。baseOid は割り当てない（unassigned）。
- r1: 2026-12-01 18:34。r0（1c4c6da3）へのレビュー 2 本（ヘルツ NO-GO、契約適合 条件付き GO）の指摘と統合担当の決め 3 件（2026-12-01 18:2x、r1 の起草の依頼。FALLEN-COLUMN を作者の分岐に、NEW-RIGHT の推奨を C に、作者に出す分岐の reason の頭に場面）を当てた（対応は §12）。
- r2: 2026-12-01 18:52（r1 は e997801e）。レビュー 2 本（ヘルツ 条件付き GO・r0 の P2 4 件 ADDRESSED・新しい P1/P2 0、契約適合 条件付き GO・P2 1・P3 4）と、ヘルツが証拠不足に置いた列（§2.10）を当てた（対応は §12.2）。
- 入力: 下調べ `2026-11-29-S0-改訂の下調べ.md`（repo 外、main 34584be2 で読んだ物。34584be2..ef9839e2 の差は reconstruction/contracts/p4-display-shell-tables.md の 1 行〔§12 の 18 の «»〕と spec の 3 行〔:729・:730・:740。§16 の中の「DS の中の不揃い」の項〕で、本契約の引く行に掛からない）、`2026-11-29-C0-S0の意味が変わる行.md`・`2026-11-29-C0-裁定の写しの台帳.md`（L-25・L-29〜L-33・L-40・L-111・L-112）・判断カード `2026-11-27-P4-C0-今日の地震の行の字.md`（どれも repo 外。「カード:n」はこの判断カードの n 行目）、表示設計 spec r5（docs/specs/reconstruction-display-design.md）の DS-LAYER-05〜07・09・13・15・17〜23・30・31・38・41〜44、DS-CLOCK-08。
- 改める元: P4-DISPLAY-SHELL-001（以下 001。reconstruction/contracts/p4-display-shell.json・-tables.md・.types.ts）。001 の file は本契約で変えない（p4-shell-types.json が 001 の JSON の :575 と 001 の表の :455 を引く）。001 の字の改め方は §2.8 と §7。
- 記号: 〔作〕は判断カードの「」の作者の字で裏の取れる所（「推奨で」の返事は問いの ★ に書いてあった字までを裏付ける）。〔統決〕は統合担当の決め、〔統読〕は統合担当の読み、〔起案〕は起草の子が置いた案（発注前点検で統合担当が確定する）。

## 0. 結論

- 持ち方（P4-DS2-D-HOLD=甲、〔統決〕）: `ShellState` を `{ open; raised; rightRaised; eew }` にする。`raised` は左の列の上がったカードの id の組（今の形と同じく 1 枚ずつ）、`rightRaised` は右の列のカードを全部上げているか。
- 押したとき: 右の列の暗いカード（ずれて出た所を含む）を押すと `rightRaised` を真にする。右の列の下がった緊急地震速報のカード（A〜C）を押すと偽にする。左の列は今のまま（暗いカードを押すと id を足し、下がった D〜F を押すとその under の id を外す。D〜F を押したときに右の列も戻すかは作者の未決 P4-DS2-D-FALLEN-COLUMN、仮は A＝戻さない）。
- 描くとき: screenFrame は、今のページの左の列のカードのうち `raised` にある id と、`rightRaised` が真なら今のページの右の列のカードの id を全部、placeLayers に渡す。ページが送られても `rightRaised` は変わらないので、次のページの右の列のカードも全部上がる（DS-LAYER-42）。
- 戻すとき: sync で緊急地震速報のカードの組が変われば、`raised` を空にし `rightRaised` を偽にし閉じる（DS-LAYER-21・42、D3）。組が同じでも、右の列のカード（slot の無い右の列のカード）が 0 枚になった sync で `rightRaised` を偽にする（P4-DS2-D-NEW-RIGHT の推奨 C、統合担当の決め 2026-12-01 18:2x、r1 の起草の依頼。作者の未決で、仮は C）。そのため sync に真偽 `rightCards` を足し、ShellState にも「最後に見た右の列のカードがあるか」`rightCards` を持ち、有無が変わった sync で新しい shell を返す（P4-DS2-D-EMPTY-SYNC=A の仮、〔起案〕。旧い frame への押下を止める）。
- 列の知り方（P4-DS2-D-COLUMN-OF=A、〔起案〕）: `ShellPlacement` と `ShellDrawCard` に `column` を足す。型の行は今の行の中で足し、p4-shell-types.json の引く行（types.ts:74・frame.ts:120 ほか）の字を変えない。付け直しは 0。
- 一部でもずらす（〔作〕2026-11-27 18:21・18:48）: placeLayers の列のカードは「元の矩形が覆い E と面で重なればずらす（shifted）」、「ずれていて上がっていなければ暗くする（dimmed）」に分ける。全体が入るかを見ない（今の layout.ts:60 の `covered` の条件を外す）。上がったカードは暗くしない（001 の AC06 (5) のまま）。
- DS-LAYER-19 の式（下がった緊急地震速報のカードを、上がったカードの和に全体が入ればずらす）は残す（P4-DS2-D-L19-CODE=A、〔起案〕）。一部でもずらす形では当たらない（§0.1 の I6、§2.3 の算術）。
- 作者に出す未決は 3 つ（P4-DS2-D-FALL-ON-PAGE 推奨 A、P4-DS2-D-NEW-RIGHT 推奨 C、P4-DS2-D-FALLEN-COLUMN 推奨 A）。どれも条文と試験は推奨の形で書き、裁定が推奨と違えば該当の AC を改める。
- 範囲の外（今の配置のまま。§6）: DS-LAYER-43（上がったカードの間の 17px）、DS-CLOCK-08 の時計の矩形と字、名前の箱、暗さ 0.45、DS-LAYER-11 の表、開いたカードの一式、hover。

## 0.1 守る条件（JSON の P4-DS2-AC01）

press・sync・ページの番号の変化（S1 が替える）・snapshot の変化のどの後も、次が成り立つ。条文はこれを守る形で書き、試験は各段の後にこれを照らす。

| # | 条件 | 支える条文 | 例外（名指し） |
|---|---|---|---|
| I1 | `raised` に入るのは、開いていない間に、今の state で組んだ frame の上で押した、暗い左の列のカードの id だけ。外れるのは、その id を under に持つ下がった左の列の緊急地震速報のカード（D〜F）を押したときと、組の変わる sync だけ | AC03 (2)(3)、AC04 | — |
| I2 | `rightRaised` が真になるのは、開いていない間に、今の state で組んだ frame の上で暗い右の列のカードを押したときだけ。偽になるのは、下がった右の列の緊急地震速報のカード（A〜C）を押したとき、組の変わる sync、右の列のカードの有無が真から偽に変わる sync（NEW-RIGHT の仮 C）だけ（D〜F の押下で戻すかは P4-DS2-D-FALLEN-COLUMN、仮は戻さない）。ページの番号の変化・組と右の列のカードの有無が同じ sync・開く・閉じるでは変わらない | AC03 (2)(4)、AC04、DS-LAYER-41・42 | — |
| I3 | 描く frame で、`rightRaised` が真で緊急地震速報のカードが 1 件以上なら、今のページの右の列のカードは全部最上層にあり、暗くない。偽なら右の列のカードは 1 枚も上がっていない | AC05 (1)、AC06 (3) | 緊急地震速報 0 件では `rightRaised` は真にならない（I2 の押せる暗いカードが無い。0 件へ減るのは組の変わる sync） |
| I4 | 描く frame で、左の列のカードが上がっているのは、その id が `raised` にあり、今のページにあり、緊急地震速報の場所に面で重なるときだけ（D2、S4 の左の列の分） | AC05 (1)、AC06 (3) | — |
| I5 | 下がった緊急地震速報のカードは状態に持たず、毎回、上がったカードの矩形と面で重なる場所から導く。下がったカードの under は 1 つの列のカードの id だけ（左の列のカードと場所の x は 40〜676、右の列は 1244〜1880 で、列をまたいで重ならない） | AC06 (2)(4)、001 の AC16 (2) | — |
| I6 | 列のカードの位置は覆い E だけで決まり、上がっているかに依らない（ずれる ⇔ 元の矩形が覆い E と面で重なる）。上がっていない列のカードは、暗い ⇔ ずれている。上がったカードは暗くなく、ずれている（上がるカードは場所と面で重なり、場所は覆い E に入る）。下がった緊急地震速報のカードは 96px ずれない（DS-LAYER-19 の式は残すが、上がったカードは必ずずれているので、場所の端の 96px〔左 40〜136・右 1784〜1880〕を覆うカードが無い） | AC06 (1)(2)、DS-LAYER-20・31・30・19、spec:706「上がったカードは暗くしない」 | 001 の入力の条件（AC06 (10)）を破る入力。答えは定めない |
| I7 | reduceShell は変えないとき同じ object を返す。sync は、組か右の列のカードの有無（`rightCards`）か開いた状態が変わるときだけ新しい object を返す（EMPTY-SYNC の仮 A）。press は frame.shell が今の state と同じ object のときだけ効く（R2） | AC03 (1)、AC04、001 の AC07 (0) | — |

- 守らない物（名指し）: 上がった右の列のカードの間（17px）に下がった緊急地震速報のカードが見えること（DS-LAYER-43、範囲の外。§3 の #11）。6 件の時計が左 620px・年月日つきのままであること（DS-CLOCK-08、範囲の外。§3 の #13・#14）。`raised` に今の snapshot に無いカードの id が残ること（S4、状態から消すのは S1・E0。費用は P4-DS2-RES-01 の r）。

## 1. 今の材料と、どこが変わるか

| 読む所 | file:行 | 今の振る舞い | 本契約で変わるか |
|---|---|---|---|
| ShellState | reconstruction/contracts/p4-display-shell.types.ts:51 «9fa799f775283c5b» | `{ open; raised; eew }`。:49 のコメント「raised は上がったカードの id（DS-LAYER-06・15）」 | :51 の行の中で `rightRaised: boolean` と `rightCards: boolean`（最後に見た右の列のカードがあるか、EMPTY-SYNC の仮 A）を足す。:49〜:50 のコメントを行の中で改める（raised は左の列だけ） |
| ShellPlacement | reconstruction/contracts/p4-display-shell.types.ts:44 «c871966444ee320b» | column の欄が無い | :44 の行の中で `column: ShellColumn` を足す（:43 のコメントも行の中で） |
| ShellDrawCard | reconstruction/contracts/p4-display-shell.types.ts:74 «e27ccad13c2858dc»・:75 | column の欄が無い。:74 は p4-shell-types.json が引く | :75（`mark` の行）の中で `column: ShellColumn` を足す。:74 の字は変えない |
| ShellEvent の sync | reconstruction/contracts/p4-display-shell.types.ts:53・:54 | `{ kind: "sync"; eew; openable }` | :54 の行の中で `rightCards: boolean` を足す（:53 のコメントも行の中で。P4-DS2-D-NEW-RIGHT=C の仮） |
| ShellLayerInput | reconstruction/contracts/p4-display-shell.types.ts:42 | placeLayers の raised は id の組 | 変えない（ページの事象も足さない） |
| ずらしと暗さ | reconstruction/src/display/screen/layout.ts:59〜:60 «7c7ab5c0182eecc4»（:60） | `dimmed = 覆い E と面で重なる`、`shifted = dimmed && covered(card.rect, cover)`（全体が入るときだけ）。上がったカードは :81 で dimmed を偽にして最上層へ | `shifted = 覆い E と面で重なる`、中間の層に残るカードの `dimmed = shifted`、上がったカードは `dimmed: false`（:81 のまま）（§2.3） |
| 上がったカード | reconstruction/src/display/screen/layout.ts:66 | raised の id で、緊急地震速報の場所に面で重なるもの（D2） | 変えない（右の列では D2 は起きない、§2.1 の算術） |
| 下がったカードのずらし | reconstruction/src/display/screen/layout.ts:72 «60506f7e3d46d3ed» | 上がったカードの和に全体が入ればずらす（DS-LAYER-19） | 変えない（P4-DS2-D-L19-CODE=A）。当たらない |
| cover | reconstruction/src/display/screen/layout.ts:87 | 最上層の矩形と、最上層の緊急地震速報の場所どうしの間 | 変えない（DS-LAYER-43 は範囲の外） |
| 置いた物の列 | reconstruction/src/display/screen/layout.ts:73・:79〜:85 | ShellPlacement に列を入れていない | 列のカードと上がったカードは card.column、緊急地震速報の場所（最上層も下がったものも）は slot.column、開いたカードは "left"（001 の AC06 (10) の入力の条件） |
| sync | reconstruction/src/display/screen/layout.ts:277〜:278 | 組が違えば `{ open: false, raised: [], eew }`。組が同じで開いていて openable が偽なら閉じる | 組が違えば `{ open: false, raised: [], rightRaised: false, rightCards: event.rightCards, eew }`。組が同じで `rightCards` が state と違えば、`rightCards` を替え、真から偽なら `rightRaised` も偽にした新しい object（開いていて openable が偽なら同じ 1 回で閉じる）（§2.6・§2.10） |
| 下がったカードを押す | reconstruction/src/display/screen/layout.ts:289〜:291 | under の id を raised から外す（`target.under.includes` を raised の各 id で引く、O(r×\|under\|)） | 相手の column が "right" なら `rightRaised` を偽、"left" なら under を 1 度 Set にして raised から外す（O(r＋\|under\|)）（§2.4） |
| 暗いカードを押す | reconstruction/src/display/screen/layout.ts:293 | その id を raised に足す（`includes` で O(r)） | 相手の column が "right" なら `rightRaised` を真、"left" なら今のまま |
| sync の材料 | reconstruction/src/display/screen/frame.ts:34〜:37（:36） | 緊急地震速報のカードの id の組と、opened のあるカードがあるか | :36 の行の中で `rightCards: cards.some((card) => card.slot == null && card.column === "right")` を足す |
| 今のページで絞る | reconstruction/src/display/screen/frame.ts:99〜:102 | `shell.raised` のうち今のページの列のカードにある id（S4） | 左の列のカードにある `raised` の id と、`rightRaised` なら右の列のカードの id 全部（:99・:102 の行の中） |
| 描く 1 枚 | reconstruction/src/display/screen/frame.ts:120 «fbf09f62b14f5ba6»・:121 | placement から ShellDrawCard を作る。:120 は p4-shell-types.json が引く | :121 の行の中で `column: placement.column` を足す。:120 の字は変えない |
| 初めの状態 | reconstruction/src/display/screen/main.ts:59 | `{ open: false, raised: [], eew: [] }` | 行の中で `rightRaised: false, rightCards: false` を足す。:61 以降の行はずらさない |
| sync を当てる所 | reconstruction/src/display/screen/main.ts:190・:260 | 描く前と snapshot を採るたび（合流しない）に shellSync を当てる | 変えない。0 枚の snapshot も合流せずに sync を受ける |
| 押下の経路 | reconstruction/src/display/screen/main.ts:239〜:243 | reduceShell を呼ぶだけ | 変えない（smoke.mjs:54 の正規表現の差し替えが当たる字のまま） |
| 右の列の割り | reconstruction/src/display/screen/layout.ts:257 «830b82167655bbee»〜:263 | 2 ページ以上の右の列で 1 枚だけのページは、そのカードを列いっぱい（40〜1040）にする | 変えない。§2.5 の例はこの割りで計算した |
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
- ずらすと暗くするの分け方: ずらす（shifted）は「元の矩形が覆い E と面で重なる」で、上がっているかに依らない（DS-LAYER-20「カードの位置は、上がっているかどうかに依らない」、DS-LAYER-18）。暗くする（dimmed）は「ずれていて、上がっていない」（spec:706「上がったカードは暗くしない」、001 の AC06 (5) の「（上がったカードは暗くしない）」）。上がったカードは dimmed 偽・shifted 真（001 の試験 reconstruction/test/screen/layers.test.ts:117 «bacdc84745e432f5» の津波と同じ）。
- 下がった緊急地震速報のカードを一部でずらすかは裁定の外で、DS-LAYER-19 の「全体」のまま（〔統読〕、spec:765・:706）。
- 当たらないこと（〔統読〕、算術）: 上がるカードは緊急地震速報の場所と面で重なる（layout.ts:66）ので覆い E と重なり、ずれている。ずれた左の列のカードの x は 136〜676 で、左の場所 40〜580 の x 40〜136 を覆わない。ずれた右の列のカードの x は 1244〜1784 で、右の場所 1340〜1880 の x 1784〜1880 を覆わない。列をまたいでは重ならない。開いたカードは下がったカードのずらしの和に入らない（layout.ts:72 は under の矩形だけ）。よって上がったカードの和に場所の全体が入る組は無い。spec:704 の「撮った 6 場面と x の算術では出ていない」と同じ結論。

| 案 | 形 | 判断 |
|---|---|---|
| ★A | layout.ts:72 の式と `covered` を残す | 推奨。spec:704 は「条文は残す（統合担当の決め 2026-11-29）」で、式はその条文のただ 1 つの実装。消すなら spec の条文を先に改める |
| B | :72 の式を消し、`shifted: false` に固定し、使い手の無くなる `covered` も消す | 採らない（spec と式が食い違う） |

- 費用は §2.9。

### 2.4 下がった D〜F を押したときに右の列も戻すか（P4-DS2-D-FALLEN-COLUMN、作者・未決。統合担当の決め 2026-12-01 18:2x、r1 の起草の依頼で作者の分岐にした）

場面: 10:00 に緊急地震速報 5 件（A・B・C は右の列、D・E は左の列）。10:01 に右の列の警報のカードを押すと、右の列のカードが全部上がり A・B が下がる。10:02 に左の列の津波のカードを押すと、津波のカードが上がり D・E が下がる。10:03 に D を読もうとして下がった D を押す。

| 案 | 10:03 の画面 | 判断 |
|---|---|---|
| ★A | 津波のカードが戻り、D・E が最上層へ戻る。右の列の警報のカードは上がったまま（A・B は下がったまま） | 推奨（統合担当の読み）。押した下がったカードの列で決める。右の列（A〜C）なら `rightRaised` を偽、左の列（D〜F）なら under の id だけを `raised` から外す |
| B | 津波のカードも右の列の警報のカードも戻り、A・B・C・D・E が全部最上層へ戻る | 採らない |

- 条文の字: spec:778（DS-LAYER-41）「右の列は、1 回押すとそのページのカードが全部上がる。下がった緊急地震速報のカードを押すと、上がっていた右の列のカードが全部戻る。左の列は押した 1 枚だけ」。「下がった緊急地震速報のカード」は A〜C に限っていないので、B も字に合う。
- A の理由: 下がったカードの under は 1 つの列のカードだけ（I5）で、DS-LAYER-06 の文 2「押す前の重なりに戻る」は押したカードの重なりを戻す字。B では D を押すと押していない右の列まで戻る。
- B の理由（反対側の材料）: 下がった緊急地震速報のカードのどれを押しても右の列が戻るので、spec:778 の字をそのまま当てる形になる。
- 実装の違い: A は reduceShell の下がったカードの分岐で column を見る。B は下がったカードの押下で常に `rightRaised` を偽にし、左の列なら under の id も外す。

### 2.5 ページが送られて下がる緊急地震速報のカードが変わるとき（P4-DS2-D-FALL-ON-PAGE、作者・未決。下調べ §5 の #2）

場面（今のコードの割りで計算した。.s0v2work の script で layout.ts の paginateColumn と placeLayers を走らせた値）: 10:00 に緊急地震速報 3 件（A 40〜362・B 379〜701・C 718〜1040、右の列）。右の列のカードは 3 枚で、見出しの高さはどれも 90。S は特別警報の府県の一覧の小さいカード（本文なし、全ページに出る）、W1 は警報の区分のカード（本文 1 行 200）、W2 は特別警報の区分のカード（本文 1 行 650）。割りは 2 ページで、1 ページ目は S（40〜130）と W1（147〜482.5）、2 ページ目は S（40〜130）と W2（147〜932.5）（ページの表示の 45.5 を下のカードに含む。どのページも 2 枚なので、1 枚だけのページを伸ばす layout.ts:257〜:263 は当たらない）。10:01 に 1 ページ目の W1 のずれて出た所 (1260, 300) を押すと、S と W1 が上がり（x 1244）、A（under は S と W1）と B（under は W1）が下がり、C は最上層のまま。10:01 の 12 秒後に 2 ページ目へ送られる。

| 案 | 10:01 の 12 秒後の画面 | 判断 |
|---|---|---|
| ★A | 2 ページ目の S と W2 が上がり、A・B・C が全部下がる（C の under は W2）。1 ページ目に戻ると C が最上層へ戻る（下がるカードはページごとに、上がったカードと重なる場所から決め直す） | 推奨。DS-LAYER-15「そのカードに重なっていた緊急地震速報のカードは、何枚でも全部、中間の層へ下がって暗くなる」と DS-LAYER-42「ページが送られても上がったまま」をそのまま当てた形で、状態を足さない |
| B | 右の列が上がっている間は、重なるかに依らず A〜C を全部下げる（1 ページ目でも C が下がる） | 採らない。DS-LAYER-15 の「重なっていた」を右の列だけ改める字が要り、重ならない下がったカードの under と押したときの相手の決め方を足す |

- A と B を分ける事実: 1 ページ目で C が最上層か（A）、下がっているか（B）。T03 の (a)(b) はこの例で、1 ページ目の C が最上層、2 ページ目の W2（1 ページ目に無かった id）が最上層、2 ページ目の C が新たに下がり under が W2、を見る。
- 状態に下がったカードの組を持ち、押したページの組のまま保つ形は、001 の AC16 (2)「下がったカードを状態に持たない」を改めるので案に入れない。
- A なら実装は §0 のまま（足す物は無い）。B なら placeLayers に「右の列が上がっている」の入力を足す改訂になる。
- r0 の例（1 ページ目の警報のカード 40〜583）は今の割りでは出ない: そのページに右の列のカードが 1 枚だけなら layout.ts:257〜:263 で 40〜1040 に伸び、A・B・C が全部下がるので A と B を見分けられない（ヘルツの r0 の指摘）。

### 2.6 右の列が上がっている間に右の列のカードが替わるとき（P4-DS2-D-NEW-RIGHT、作者・未決。推奨は C〔統合担当の決め 2026-12-01 18:2x、r1 の起草の依頼〕）

場面（時刻の順）: 10:00 に緊急地震速報 1 件（A、右の列の全部 40〜1040）と警報のカード 1 枚。10:01 に警報のカードを押すと、警報のカードが上がり A が下がる。10:02 に同じ A が出ている間に別の府県の警報のカードが届き、右の列に 2 枚目が並ぶ。10:03 に警報が全部解除されて右の列のカードが 0 枚になり、A は最上層へ戻る（重なる上がったカードが無い）。10:06 に同じ A が出ている間に新しい警報が届く。緊急地震速報のカードがいつまで出ているか（寿命、DS-OPEN-45）は E0 で決まっていないので、時間は仮の数。

| 案 | 10:02 の画面 | 10:06 の画面 | 判断 |
|---|---|---|---|
| A | 2 枚目も上がった形で出る（A は下がったまま） | 新しい警報のカードが上がった形で出て、押していないのに A が下がる（右端の 96px だけになる。印も震度も入らない、DS-OPEN-69） | 採らない。DS-LAYER-42 の「戻るのは緊急地震速報のカードの組が変わるか、下がった緊急地震速報のカードを押したとき」の字のまま。上がった状態の長さは緊急地震速報の組の長さで上限がある |
| B | 右の列のカードの組が替わったので右の列を戻し、2 枚とも暗くずれて A の後ろに出る（A は最上層） | 新しい警報のカードは暗くずれて A の後ろに出る（A は最上層のまま） | 採らない。sync に右の列のカードの id の組を足し、状態に前の組を持つ |
| ★C | A と同じ（2 枚目も上がる） | 新しい警報のカードは暗くずれて A の後ろに出る（A は最上層のまま） | 推奨（統合担当の決め 2026-12-01 18:2x、r1 の起草の依頼）。sync に「右の列のカードがあるか」の真偽を 1 つ足す |

- 10:02 の列で A・C と B が分かれ、10:06 の列で A と B・C が分かれる。
- C の理由: A では右の列が 0 枚になった後に届いた警報のカードで、押していないのに緊急地震速報のカードが下がる（10:06。ヘルツ thread 01a230e4、2026-12-01 18:24 の r0 のレビュー で成立を確かめた）。DS-LAYER-21 の理由（spec:707「無いと、新しく届いた緊急地震速報のカードが、前の操作で上げたカードや開いたカードの後ろに出る」）と同じ向きで、押していない間に緊急地震速報のカードを後ろへ回さない。
- 反対側の材料: DS-LAYER-42 の字（作者の裁定 2026-11-28 11:02、★ はカード:573）は戻る条件を 2 つだけ書く。C はそこに 3 つ目を足すので、作者の字の改訂になる（spec を改める行は §7.2 の 1）。統合担当が添えた理由「押した人は警報のページを続けて読みたいはず」（カード:582、〔統読〕）は、0 枚になった後には当たらない（読んでいたページが無い）。緊急地震速報のカードの寿命（DS-OPEN-45）が決まると、10:03〜10:06 の列が起きる長さが変わる。
- C の形（EMPTY-SYNC=A の仮で書く。§2.10）: (1) ShellEvent の sync に `rightCards: boolean`（集め方は screenFrame と同じ collect で、slot の無い右の列のカードが 1 枚以上あるか。frame.ts:36 の行の中）。(2) ShellState に `rightCards`（最後に見た右の列のカードがあるか）を持つ。(3) reduceShell の sync: 組が違えば全部を戻す（`rightCards` は event の値）。組が同じで `rightCards` が state と違えば、`rightCards` を替え、真から偽のときは `rightRaised` も偽にした新しい object を返す（開いていて openable が偽なら同じ 1 回で閉じる）。偽から真では `rightRaised` を真にしない。どちらも同じなら同じ object。(4) 時点: main.ts は snapshot を採るたび（合流しない、main.ts:260）と描く前（main.ts:190）に sync を当てるので、0 枚の snapshot を採った時点で新しい shell になる。そこから次に描くまでの押下は、描いてある frame の shell が今の state と違うので R2 で効かない。
- §3 の #19（ヘルツが r0 で証拠不足に置いた列、右の列が上がっている時）: frame F（右の列 W が上がっている、`rightRaised` 真）を描いた後、(i) 0 枚の snapshot を採る → sync で `rightRaised`・`rightCards` が偽の新しい shell S′ (ii) 描く前に F の上の W の所を押す → F.shell が S′ と違うので変えない (iii) 次に描く前に別の警報のカード X の snapshot を採る → `rightCards` が真の新しい shell、`rightRaised` は偽のまま (iv) 描くと X は暗く、ずれて A の後ろ。(i) より前に押していれば、F.shell が今の state と同じなので押下は効く（`rightRaised` は既に真なので同じ object）。
- §3 の #20（ヘルツが r1 で証拠不足に置いた列、右の列が上がっていない時）は §2.10。

### 2.7 条文が無いが、今の決めの範囲で書ける所

- #5 ページが替わった後、描く前の押下（P4-DS2-D-STALE-PAGE-PRESS、〔統決〕の範囲）: 押下は描いてある frame の矩形で相手を決める。ページの番号は ShellState に無い（S1 が持つ）ので、R2（frame.shell が今の state と同じ object か）の対象に入らない。根拠は DS-LAYER-23 の字「押下は、描いた画面と、その画面を組んだ時の状態の組に当て」（docs/specs/reconstruction-display-design.md:709 «4458c7a23a81d028»、統合担当の決め 2026-11-24 22:0x）。旧い frame で右の列のカードを押すと `rightRaised` が真になり、次に描く新しいページの右の列に効く（列で持つので、押したカードが新しいページに無くても同じ結果）。左の列のカードを押して足した id が新しいページに無ければ I4 で上がらない。
- #12 左の列のページが送られたとき（P4-DS2-D-LEFT-PAGE、〔統決〕の範囲）: S4「raised の id が今のページの列のカードに無いときは無視する（状態から消すのは S1・E0）」（reconstruction/contracts/p4-display-shell-tables.md:322 «66e9978a86554e04»、統合担当の決め 2026-11-25 07:05）を左の列に限って残す。001 の AC05 (7)(d)（左の列で本文を持つ形のカードは mayHide のカードだけ）により、左の列のほかのカードは本文の無い形として全ページに出るので、上がった津波がページから外れる場面は今の入力の条件では起きない。S4 が効くのは snapshot でカードが消えた id と、(d) を広げる後の契約のとき。左の列のページ送りは DS-LAYER-41・42 に書かれていない（DS-LAYER-41 の左の列の字は「押した 1 枚だけ」）。
- #8 緊急地震速報 1〜3 件で右の列を上げたまま、暗くない今日の地震を押して開く（〔統読〕）: 開ける（state.eew が 3 件以下）。開いたカード（x 40〜580）と右の列の上がったカード（x 1244〜1784）と下がった A〜C は重ならない。DS-LAYER-23 が禁じるのは左の列の組だけ。

### 2.8 001 の作者の裁定の改め方（手本: P4-UQ-QUAKE-ROWS-002 の表 §8.1 の :108）

001 の作者の裁定は、本契約では「作者の裁定で改まったもの」として記録し、元の ruling の末尾への書き足しは配送で統合担当が当てる（§7.1）。

| 001 の分岐 | 今の字（原文） | 改まった所 | 改まらない所 |
|---|---|---|---|
| P4-DS-D-READINGS（作者の裁定 2026-11-25 18:50、A） | A の原文（reconstruction/contracts/p4-display-shell.json:91 «398cc391a0db8812»）「今の図の形のまま凍結する: 一部だけ覆われたカードも暗くする（AC06 (5)）、左の列のページの表示は今日の地震の見出しの行に置く（AC08 (11)）、状態の印の「上 40px」は上端（AC10 (2)）、版 13 の図 sp-23k の形: 上げても下げても列のカードは横に動かない（覆いは緊急地震速報のカード全部で取る）、下がったカードは上がっていない列のカードの手前に描く（D1、DS-LAYER-20）」 | 1 つ目の項が引く AC06 (5) の「全体が入れば…96px ずらす」から、一部だけ覆われたカードは暗くなるが動かない形が出ていた。この「動かない」所が、作者の裁定 2026-11-27 18:21（カード:364）で「一部だけでも覆われたら 96px ずらす」に改まった（spec:636・:765） | 一部だけ覆われたカードも暗くすること、ページの表示の置き場、上 40px、D1（「上げても下げても横に動かない」は上げ下げで位置が変わらないことで、覆いによるずらしは位置の決め方の中） |
| P4-DS-D-SECOND-GROUP（作者の裁定 2026-11-25 07:0x、A） | 暗くする形・開いている間は暗いカードの上を押しても閉じるだけ・開いている間は元のカードを描かない・組が変わると上げたカードを戻して閉じる（D3、DS-LAYER-21） | 無い。D3 の「上げたカードを戻して」は `raised` を空にし `rightRaised` を偽にすることになる。DS-LAYER-42 の「戻るのは緊急地震速報のカードの組が変わるか」とそろう | 全部 |
| P4-DS-D-CLOCK-SIX（作者の裁定 2026-11-25 07:0x、A） | 「緊急地震速報が 6 件の間だけ、時計を左 620px・上 960px へ動かす（DS-LAYOUT-18 の今の字）」 | 作者の裁定 2026-11-28 09:56「AMについてですが、この場合は年月日をなくし、時刻表示だけにして下部中央に表示するようにしましょう。」・10:12「AQはこれで大丈夫です！」（カード:514・:536）で DS-CLOCK-08 に改まった（spec:815）。本契約は記録だけ | 実装と試験（clockRect と clockText）は今のまま。時計の矩形と字は範囲の外（§6、図と測りの回） |

- 001 の questionResolutions: Q-DS-SWAP-HOLES の「raised は id だけ」は右の列を `rightRaised` で持つ形に改まる（§7.1 の改める）。Q-DS-SWAP の文 4（DS-LAYER-19・DS-OPEN-63）は残す（§2.3）。ほかの件は §5 の 1。

### 2.9 費用（JSON の P4-DS2-RES-01）

- 変数: n は今のページの列のカードの数（K 以下、001 の P4-DS-D-CARD-BOUND）。r は `state.raised` の長さ。|under| は押した下がったカードの under の長さ（n 以下）。
- 描く 1 回（screenFrame）のうち placeLayers に渡す raised の組み立て: 左の列のカードの id の Set を 1 回作り（O(n)）、`raised` を 1 回なめ（O(r)）、`rightRaised` なら右の列のカードを 1 回なめる（O(n)）。placeLayers に渡す raised は n 以下。この部分が O(n＋r)。screenFrame のほかの部分（集め・割り・placeLayers）は 001 の P4-DS-RES-01・RES-02 のまま（placeLayers は列のカードの照合から covered が外れて面の重なりだけになる）。
- 押す 1 回（reduceShell）: 相手の探しは frame の cards（O(n)）。暗い左の列のカードは `raised` の重なりの確かめで O(r)。下がった左の列のカードは under を 1 度 Set にして `raised` を 1 回なめる（O(r＋|under|)。今の :290 の `target.under.includes` を各 id で引く形〔O(r×|under|)〕を改める）。右の列は真偽を替えるだけ（O(1)）。sync は組の比べ（6 まで）と真偽で O(1)。
- shellSync 1 回: 全ページのカードを集めてなめる（今のページに限らない）。m を集めたカードの数（登録の max の和 K 以下、001 の P4-DS-D-CARD-BOUND）として O(m)。`rightCards` は同じなめ方に 1 つ条件を足すだけで、001 の shellSync（O(m)）の上限を変えない。
- r の上限: r が増えるのは、開いていない間に、`raised` に無い id の暗い左の列のカードを人が押したときだけで、1 回の押下で 1 つまで。自動で増える列は無い（sync・ページの番号・snapshot は増やさない）。空になるのは組の変わる sync だけで、下がった D〜F の押下は under の id だけを外す。今の snapshot に無いカードの id も残る（S4、状態から消すのは S1・E0）。よって同じ緊急地震速報の組のまま、左の列のカードが替わるたびに押すと r は増え続け、上限は「その組の間に押した、違う id の左の列のカードの数」。組の長さは緊急地震速報のカードの寿命（DS-OPEN-45、E0 で未決）で決まる。上限の数は本契約では置かない（人の押下の数）。

### 2.10 右の列のカードの有無が変わった sync で新しい shell を返すか（P4-DS2-D-EMPTY-SYNC、〔起案〕。NEW-RIGHT=C のときだけ要る）

場面（ヘルツが r1 で証拠不足に置いた列）: 10:00 に緊急地震速報 A と右の列の暗い警報のカード W を描いた frame F（`rightRaised` 偽、開いていない）。10:01 に同じ組のまま警報が全部解除された snapshot を採る（右の列 0 枚）。描く前に、画面に残っている F の W のずれて出た所を押す。描く前に新しい警報のカード X の snapshot を採る。

| 案 | 形 | 10:01 の後の画面 | 判断 |
|---|---|---|---|
| ★A | ShellState に `rightCards`（最後に見た右の列のカードがあるか）を持ち、sync の `rightCards` が違えば新しい shell を返す（真から偽なら `rightRaised` も偽） | 0 枚の sync で新しい shell になり、F の上の押下は R2 で効かない。X は暗くずれて A の後ろに出る | 推奨。無いと、画面にもう無いカードの押下が、後から届いたカードを上げる |
| B | r1 の形（`rightRaised` が真のときだけ偽にした新しい shell、ほかは同じ shell） | 0 枚の sync は `rightRaised` が偽なので同じ shell。F の上の W の押下は R2 を通り `rightRaised` が真になり、X が上がって出て A が下がる（押した W はもう無い） | 採らない |
| C | 状態に持たず、`rightCards` が偽の sync では毎回新しい shell を返す | A と同じ | 採らない。右の列のカードが無い日（平常の日）は描くたび・snapshot ごとに新しい shell になり、I7（変えないときは同じ object）を破る |

- A の費用: ShellState に真偽 1 つ。偽から真の sync でも新しい shell になるので、警報のカードが新しく届いた snapshot から次に描くまでの旧い frame への押下も効かない（その frame には右の列のカードが無い。左の列のカードの押下も次の描画まで効かない。組が変わる sync と同じ扱い）。
- A で守る条件と表 §3 を照らし直した（〔起案〕の確かめ）: I1（raised は sync の有無の変化で変えない）、I3・I4・I5・I6（描く値は shell の `rightCards` を読まない）は変わらない。I2 は「有無が真から偽に変わる sync」と書いた。I7 は「有無が変わる sync でも新しい object」と書いた。表 §3 で答えが変わるのは #20 だけ（B なら X が上がる）。#4・#19 は B と同じ答え、#18 は組の変わる sync が先に全部を戻すので同じ。#15 は render が同じ now で sync と screenFrame を作るので同じ。

## 3. 組み合わせの表（下調べ §5 の 18 行と、r1 で足した #19、r2 で足した #20。期待は本契約の後）

「範囲の外」は §6 の物で、期待は今の配置のまま。「試験」は testMapping。

| # | 組み合わせ | 期待 | 決める字 | 試験 |
|---|---|---|---|---|
| 1 | 右の列を上げた後、S1 がページを送る | `rightRaised` は真のまま。新しいページの右の列のカードが全部上がる（1 ページ目に無かった W2 も上がる） | DS-LAYER-42〔作〕 | T03 (b) |
| 2 | 1 の後、下がる緊急地震速報のカードの組が押さずに変わる（§2.5 の例: 1 ページ目は A・B、2 ページ目は A・B・C） | ページごとに上がったカードと重なる場所から決め直す（1 ページ目の C は最上層、2 ページ目の C は under が W2 で下がる） | P4-DS2-D-FALL-ON-PAGE（未決、推奨 A） | T03 (a)(b) |
| 3 | 本文の無い形のカード（特別警報の小さいカード）が全ページに出る日に右の列を上げてページ送り | 全ページで、そのカードとほかの右の列のカードが全部上がる | DS-LAYER-42〔作〕 | T03 (a)(b)（S） |
| 4 | 右の列が上がっている間に右の列のカードが入れ替わる・増える・0 枚になる（緊急地震速報の組は同じ） | 入れ替わる・増える（1 枚以上残る）: `rightRaised` は真のまま、新しいカードも上がって出る（同じ shell）。0 枚の sync: `rightRaised`・`rightCards` を偽にした新しい shell、後から届いたカードは暗くずれて出る | P4-DS2-D-NEW-RIGHT（未決、推奨 C）、P4-DS2-D-EMPTY-SYNC（〔起案〕A） | T02 (d) |
| 5 | ページが替わった後、描く前の押下 | 描いてある frame の矩形で相手を決める。右の列なら `rightRaised` が真になり新しいページに効く。左の列で足した id は新しいページに無ければ上がらない | P4-DS2-D-STALE-PAGE-PRESS〔統決〕の範囲 | — （今の R2 の試験〔001 の T12 (e)〕のまま） |
| 6 | 左で津波を上げ、右も上げた後に、下がった D を押す／下がった A を押す | D: `raised` から津波だけを外し、`rightRaised` は真のまま（FALLEN-COLUMN の仮 A）。A: `rightRaised` を偽にし、`raised` は変えない | DS-LAYER-41〔作〕、P4-DS2-D-FALLEN-COLUMN（未決、推奨 A） | T02 (b) |
| 7 | 右の列のカード 2 枚（1 枚目は A・B、2 枚目は C だけに重なる）を上げ、A を押す | 2 枚とも中間の層へ戻り、A・B・C が最上層へ戻る | DS-LAYER-41〔作〕 | T02 (b) |
| 8 | 緊急地震速報 1〜3 件で右の列を上げたまま、暗くない今日の地震を押して開く | 開く。開いたカード・右の列の上がったカード・下がった A〜C が同時にあり、重ならない | 〔統読〕（§2.7） | — （001 の Q9 と T03 の組み合わせ。足さない） |
| 9 | 8 の後、開いたカードの外を押す | 閉じるだけ。`raised`・`rightRaised` は変えない | DS-LAYER-09（001 の AC07 (6)） | — （001 の Q7 のまま。閉じる式は state を写すので rightRaised も保つ） |
| 10 | 8 の後、緊急地震速報の組が変わる | 閉じ、`raised` を空、`rightRaised` を偽 | DS-LAYER-21・42 | T02 (c) |
| 11 | 右の列で 2 枚が上がり、その間 17px を押す（範囲の外） | 今の配置のまま: cover に入らないので、17px に下がった緊急地震速報のカードが見え、押すとそのカードに当たり、右の列が全部戻る（DS-LAYER-43 を当てる回で、この点は地図になり変えない形に改まる） | DS-LAYER-41〔作〕（押した結果）、DS-LAYER-43 は範囲の外 | — |
| 12 | 左の列のページ送りで、上がった津波がページから外れて戻る | 今の入力の条件では起きない: 001 の AC05 (7)(d) で左の列の本文を持つカードは mayHide のカード（今日の地震）だけで、ほかのカードは本文の無い形として全ページに同じ id で出る。津波は上がったまま、緊急地震速報の場所と重なるページで上がる。`raised` の id が今のページに無いのは、snapshot でカードが消えたとき（状態から消すのは S1・E0）と、(d) を広げる後の契約（台帳 L-117 の C0）のとき | P4-DS2-D-LEFT-PAGE〔統決〕の範囲（S4 の左の列の分） | T03 (d)（左の列の id が渡ること） |
| 13 | 緊急地震速報 6 件（範囲の外） | 今の配置のまま: 開けない。時計は (620, 960, 540, 80) で年月日つき。ずれた左の列のカードは x 136〜676 で時計の x 620〜676 と重なるが、左の列の下端は 943 以下（LAYOUT.left の top 40＋usable 903）で時計の上端 960 に届かない | 001 の AC07 (5)、時計は範囲の外 | — （001 の T02 の clockRect のまま） |
| 14 | 5 件 → 6 件（組が変わる。範囲の外） | sync で `raised` を空・`rightRaised` を偽にし閉じる。時計は左 40 → 620（今の配置のまま） | DS-LAYER-21、時計は範囲の外 | T02 (c)（sync） |
| 15 | shell.eew と frame.eew の件数が違う時 | 起きない。render は同じ now で sync と screenFrame を作る（main.ts:190〜:191） | 001 の AC16 (4) | — |
| 16 | 一部だけ覆われた左の列のカード（4 件の時の今日の地震 315.5〜362 が D と重なる）を押して上げる | (136, …) へずれた位置のまま上がり、暗くない（DS-LAYER-18）。下がった D は x 40〜136 が見え、押せる | DS-LAYER-31・18〔作〕 | T01 |
| 17 | 開いたカードに一部だけ覆われたカードを押す | そのカードは (136, …) へずれて暗い。押すと閉じるだけ | DS-LAYER-30〔作〕・09 | T01（位置）、001 の Q6・Q7（閉じる） |
| 18 | {A} → {A,B} → {A} が描く前に届き、その間に右の列の押下 | 最初の変化で `raised` が空・`rightRaised` が偽になり、押下は R2 で効かない | 001 の AC16 (4)・AC07 (0) | T02 (c) |
| 19 | 右の列が上がっている frame F を描いた後、0 枚の snapshot、描く前に F の上の旧いカードを押す、次に描く前に別のカード X の snapshot（§2.6） | 0 枚の sync で `rightRaised` 偽の新しい shell。押下は R2 で効かない。X の sync では `rightCards` 真の新しい shell で `rightRaised` は偽のまま。描くと X は暗くずれて出る | P4-DS2-D-NEW-RIGHT（未決、推奨 C）、001 の AC07 (0) | T02 (d) |
| 20 | 右の列が上がっていない frame F（A と暗い W）を描いた後、同じ組で 0 枚の snapshot、描く前に F の W のずれて出た所を押す、次に描く前に X の snapshot（§2.10） | 0 枚の sync で `rightCards` 偽の新しい shell。押下は R2 で効かず `rightRaised` は偽のまま。X は暗くずれて出る | P4-DS2-D-EMPTY-SYNC（〔起案〕A）、001 の AC07 (0) | T02 (d) |

- 足した組（下調べに無かった組）: 右の列が上がっている間に右の列の暗いカードを押す組は作れない（I3 で右の列に暗いカードが無い）。答えは「変えない（同じ object）」と書く（AC03 (4)）。右の列の下がったカードを `rightRaised` が偽の時に押す組も作れない（I5 で右の列の下がったカードは右の列のカードが上がっている時だけ）。答えは「変えない」。

## 4. reduceShell の表（改訂後。001 の表 §5.2 との違いだけ）

| 開いているか | 事象と相手 | 結果 | 001 との違い |
|---|---|---|---|
| 開いていない | press・下がった緊急地震速報のカードで column が "right"（A〜C） | `rightRaised` を偽（偽なら変えない） | 001 は under の id を raised から外す |
| 開いていない | press・下がった緊急地震速報のカードで column が "left"（D〜F） | `raised` から under の id を外す（under は 1 度 Set にする）。`rightRaised` は変えない（FALLEN-COLUMN の仮 A。B なら偽にもする） | 外し方の費用だけ |
| 開いていない | press・暗い列のカードで column が "right"（ずれて出た所を含む） | `rightRaised` を真（真なら変えない） | 001 は id を raised に足す |
| 開いていない | press・暗い列のカードで column が "left"（openable を含む） | `raised` に id を足す | 同じ |
| どちらでも | sync・組が違う | `{ open: false, raised: [], rightRaised: false, rightCards: event.rightCards, eew }` | `rightRaised: false` と `rightCards` が加わる |
| どちらでも | sync・組が同じで `rightCards` が state と違う | `rightCards` を替えた新しい object。真から偽なら `rightRaised` も偽（開いていて openable が偽なら同じ 1 回で閉じる） | 新しい行（NEW-RIGHT の仮 C、EMPTY-SYNC の仮 A） |
| ほか | 001 の表 §5.2 のまま | — | — |

## 5. 最初に閉じたこと（下調べの「確かめられなかったこと」）

1. questionResolutions の残り: 001 の 17 件のうち 10 件（Q-DS-SWAP・Q-DS-SECOND-GROUP・Q-DS-SWAP-HOLES・Q-DS-R1-REVIEW・Q-DS-R2-REVIEW・Q-DS-R3-REVIEW・Q-DS-R5-SWEEP・Q-DS-R6・Q-DS-R10・Q-DS-DELIVERY）は全文を読み、Q-DS-SWAP・Q-DS-SECOND-GROUP・Q-DS-SWAP-HOLES を除く 14 件を「raised・S4・D1・D2・D3・ずら・上が・下が・上げ・ページ送り・page・DS-LAYER-06/15/18〜21/23/30/31/41〜43」で引いた。Q-DS-SWAP・Q-DS-SWAP-HOLES のほかに当たったのは Q-DS-SECOND-GROUP（D3 の凍結の元。改まらない、§2.8）、Q-DS-R1-REVIEW（2「押した点の相手は一番手前の面、間は地図」。#11 の今の動きの元で、本契約は変えない）、Q-DS-R2-REVIEW（15「frame の shell、旧い frame への押下は効かない」。I7 のまま）、Q-DS-R3-REVIEW（D1 と READINGS。§2.8）、Q-DS-R10（#17「ページの番号を外から替える公開物は置かない」。本契約も置かない）。ほかの 10 件（Q-DS-R4-REVIEW・Q-DS-R5-SWEEP・Q-DS-R6・Q-DS-COLUMN-FLOW-DETAILS・Q-DS-STATUS-WORDS・Q-DS-COLUMN-FLOW・Q-DS-R9・Q-DS-R11・Q-DS-DELIVERY・Q-DS-SPEC-REVISION）は引いた字に当たらない（割り・client・host・字・時計・配送の件。Q-DS-R6 の clockRect の入力は範囲の外の時計）。
2. 左の列に同じ種類のカードが 2 枚並ぶ形: 表示設計 spec の字は左の列の 3 種を 1 枚ずつ書く（DS-LAYOUT-25「設定した地域のカード → 津波の大きいカード → 今日の地震のカード」、docs/specs/reconstruction-display-design.md:593 «880aea340f7bd4bd»）。cards.ts の登録は 0 本（reconstruction/src/display/screen/cards.ts:5 «7d833957d2a56b5c»）で、津波の大きいカードの枚数を決める T0 と C0 は起草されていない。よって「2 枚並ぶ形は無い」とは確かめられない。探した範囲は spec の「津波の大きいカード」「設定した地域のカードは」「枚」と、reconstruction/contracts の p4-tsunami-multi-event.json の objective（1 つの記録に続ける形で、カードの枚数は書かない）。甲では左の列は id ごとに持つので、2 枚並んでも押した 1 枚だけが上がり、状態の答えは変わらない。並んだときに名前の箱をまとめるか（DS-LAYER-38）は範囲の外。
3. ShellFrameInput・screenFrame・reduceShell を組む呼び手: reconstruction/tools に 0 件。reconstruction/src は frame.ts・layout.ts・main.ts（:59・:190〜:191・:241・:260）、試験は reconstruction/test/screen/ の layers.test.ts・frame.test.ts・shell-types.test.ts・screen-fixture.ts（frameOf は placement を展開するので `column` は手を入れずに入る）と smoke.mjs（:54〜:55 は main.js の押下の呼びと `const page` の字を正規表現で差し替える。本契約はその字を変えない）。X0（reconstruction/contracts/p4-persona-walk-tools3.json:155 «cc011a9c00ef7b44»、baseOid unassigned）は screenFrame を「使う口（変えない）」に挙げるが、まだ呼び手が無い。X0 が呼ぶときは ShellState に `rightRaised: false` を入れる（§7.2 の 2）。

## 6. 範囲の外（outOfScope。今の配置のまま）

| 物 | 今の配置（本契約の後も同じ） | 受ける回 |
|---|---|---|
| DS-LAYER-43（上がった右の列のカードの間 17px に地図を見せる。〔作〕09:56「APはその形で合っています。」） | cover は最上層の矩形と、最上層の緊急地震速報の場所どうしの間だけ（layout.ts:87）。上がったカードの間は入らない | 図と測りの回（Fable の親） |
| DS-CLOCK-08（6 件の時計） | clockRect(6) は (620, 960, 540, 80)、clockText は年月日つき（001 の T02・T06 (e) のまま） | 同上 |
| 名前の箱（DS-LAYER-32〜38、上がったカードに箱を出さない〔AP〕、同じ字の箱をまとめる） | 描かない（screen/ に箱は無い） | C0 または図の回 |
| 暗さ 0.45（DS-OPEN-62・DS-CSS-18） | 今の CSS の値（tokens.ts の dim 0.6） | 同上 |
| DS-LAYER-11 の表の取り直し | 表の値は変えない | 同上 |
| 開いたカードの一式（DS-LAYER-24〜29、「閉じる」・◀ ▶・分布） | 001 の AC07 (6) のまま | C0 発注 2・S1 発注 2 |
| hover（DS-LAYER-44） | 無い | S1 |
| DS-OPEN-45・46・75 | 001 のまま（D3・入れ替え・左の列に緊急地震速報がある間は開かない） | S1・E0 |

## 7. ほかの契約・計画・spec の字で、改める必要がある所（改めていない。配送で統合担当が当てる）

### 7.1 改める（今の規則として書いている字）

| file | 行 | 改める字 |
|---|---|---|
| reconstruction/contracts/p4-display-shell-tables.md | :15（§0 の結論） | 状態を「開いているか」「上がったカードの id の組」「最後に見た緊急地震速報のカードの組」にする字に、左の列の id の組と右の列の真偽 |
| 同上 | :99（§2.4 の層） | 「raised（今のページの列のカードにある id だけ）」を、左の列の id と `rightRaised` なら右の列のカード全部 |
| 同上 | :140（§3.1 の 4） | 「全体が入れば…96px ずらす」を、面が重なればずらし、上がっていないカードを暗くする |
| 同上 | :141（§3.1 の 5） | 「上がったカードは raised の id で」に、右の列は `rightRaised` で今のページのカード全部 |
| 同上 | :143（§3.1 の 7） | DS-LAYER-19 の式は残し、一部でもずらす形では当たらない（本契約の表 §2.3）を書き足す |
| 同上 | :162〜:165（§3.2 の L5・L6・L7・L9）・:168（L13） | 本契約の表 §8 の期待 |
| 同上 | :282〜:284・:289・:290・:294（§5.2 の表と注） | 本契約の表 §4 |
| 同上 | :306（§5.3 の Q2） | `rightRaised` を真 |
| 同上 | :319・:321・:322・:323（§5.4 の S1・S3・S4・S5） | S1 は状態の 4 つ、S3 は列で分ける、S4 は左の列に限る、S5 は `rightRaised` も偽にし右の列のカードが 0 枚でも偽（NEW-RIGHT の裁定の後） |
| 同上 | :424（§9 の ShellState の行） | `rightRaised` と column |
| 同上 | :101（§2.4 の shellSync） | 返す物に「slot の無い右の列のカードがあるか（rightCards）」を書き足す（NEW-RIGHT の裁定の後） |
| 同上 | :291・:299（§5.2 の sync の行と注） | 組が同じで右の列のカードが 0 枚の sync の行（本契約の表 §4）、比べの費用に rightCards の O(1) |
| 同上 | :417（§9 の shellSync の行） | 右の列のカードがあるかを見る所が無いと、0 枚の後に届いたカードが上がって出る（本契約の表 §10）を書き足す |
| reconstruction/contracts/p4-display-shell.json | :52（P4-DS-D-CLOCK-SIX の ruling） | 末尾に「DS-CLOCK-08 で改まった（作者の裁定 2026-11-28 09:56・10:12）。実装は時計の回、P4-DISPLAY-SHELL-002 の表 §2.8」を書き足す（行を足さない） |
| 同上 | :96（P4-DS-D-READINGS の ruling） | 末尾に「1 つ目の項の AC06 (5) から出ていた『一部だけ覆われたカードは動かない』所は、P4-DISPLAY-SHELL-002 で『一部でも 96px ずらす』に改めた（作者の裁定 2026-11-27 18:21）」を書き足す |
| 同上 | :119（Q-DS-SWAP-HOLES の closed） | 「（raised は id だけ）」に、右の列は P4-DISPLAY-SHELL-002 で `rightRaised` に改めた旨 |
| 同上 | :359（P4-DS-RES-01 の scope） | r（raised の長さ）と、列のカードの照合から covered が外れた旨（本契約の P4-DS2-RES-01） |
| 同上 | :383（nonPersistedFields） | 「上がったカードの id の組」を、左の列の id の組と右の列の真偽 |
| 同上 | :526（AC06 の (5)(6)(7)） | (5) の「全体が入れば」、(6) の raised、(7) に当たらない旨 |
| 同上 | :555（AC07 の冒頭の ShellState の字と (3)(4)(9)） | 状態の 4 つ、(3)(4) は列で分ける、(9) は `rightRaised` も偽、組が同じで右の列のカードが 0 枚の sync（NEW-RIGHT の裁定の後） |
| 同上 | :676（AC16 の (1)(2)(4)） | (1) の「今のページの列のカードにある id だけ」を左の列に限り右の列は `rightRaised`、(2) の「raised から id を外せば」に右の列の分、(4) の shellSync が返す物に rightCards |
| 同上 | :735（P4-DS-T06 の behavior の (k)） | shellSync が返す物に rightCards |
| 同上 | :783（P4-DS-T11 の behavior） | L13 の期待（E はずれない） |
| 同上 | :792（P4-DS-T12 の behavior） | (a) の「raised が空」に `rightRaised` が偽 |
| reconstruction/contracts/p4-order-plan.md | :114（S0 の行）・:124（C0 の行の「S0 の改訂」） | 本契約の ID と配送の commit を書き足す（行の中） |

- 数え方: 001 の JSON・表・型を「raised・全体が入れば・全体が入る・全体を覆われ・暗くするだけ・暗いだけ・上がったカードの id・id を足す・id を外す・under の id・raised を空・上げたカードを戻・DS-LAYER-19・文 4・一部だけ・620・CLOCK-SIX・READINGS・S4・今のページの列のカードにある・動かず」で引き（.s0v2work/grep001.py）、r1 で sync と column の字「shellSync・openable・ShellPlacement・ShellDrawCard・sync の・sync は・sync を」でも引いて（.s0v2work/grep2.py）（どちらもフィルタなし、2026-12-01）、全部の hit を「改める」と下の「記録」「今も成り立つ」に割った。型（p4-display-shell.types.ts の :41・:43・:49〜:51・:53・:54・:70）は実装の allowedPaths（§9）。
- 記録（改めない。その時の裁定・状態・レビューの字）: 001 の表 :3・:16・:32・:328（§5.5 の閉じた所）・:437・:439・:440・:471・:475・:476・:535・:536・:545・:561・:577、001 の JSON :45〜:47（CLOCK-SIX の id と A）・:58（SECOND-GROUP の A）・:64・:70（OPEN-WHILE-EEW の B）・:89〜:91（READINGS の id と A）・:97・:105（Q-DS-SWAP の closed、文 4 は残る）・:120・:134・:140・:141・:148・:155・:161・:876。
- 今も成り立つ（改めない）: 001 の表 :99 の ShellDrawCard の並び・:100（集め方）・:105（ページの表示）・:123・:284〜:287（openable の行）・:295（左の列の有無は eew の件数）・:312・:313（Q8・Q9）・:365・:395・:422（mark）・:508・:527・:553・:559（レビューの記録）、001 の JSON :126・:133（記録）・:311（publicFunctions の shellSync の形は変えない）・:440（AC03）、001 の表 :76（placeLayers の入力は id の組のまま）・:142（§3.1 の 6）・:144（§3.1 の 8）・:154（L1〜L9 の raised は空）・:166・:167（L11・L12、全体が入る）・:169（L14）・:308・:309（Q4・Q5）、001 の JSON :91 の READINGS の暗くする所、:575（AC08。p4-shell-types.json:332 が引く）・:603（AC10）・:697（T02 の behavior、raised は空）。
- 範囲の外で今のまま（時計の回で改める）: 001 の表 :59、001 の JSON :464（AC04 の 620）・:735（T06 の 620）。
- 字が当たっただけの所: 001 の表 :187・:236 と JSON :497（「本文 4」の「文 4」）。

### 7.2 そのほか

1. 表示設計 spec: 推奨どおりの裁定でも変える行がある。裁定ごとに改める行（字は起草の子が開いて確かめた。配送で統合担当が行の中に書き足す）: NEW-RIGHT=C なら spec:779（DS-LAYER-42「戻るのは緊急地震速報のカードの組が変わるか、下がった緊急地震速報のカードを押したとき」に「右の列のカードが 0 枚になったとき」を足す）と spec:637（DS-LAYER-06 の「右の列は、ページが送られても上がったまま」に同じ条件を足す）。NEW-RIGHT=B なら同じ 2 行に「右の列のカードの組が替わったとき」。FALLEN-COLUMN=A なら spec:778（DS-LAYER-41「下がった緊急地震速報のカードを押すと、上がっていた右の列のカードが全部戻る」を右の列の下がったカード〔A〜C〕に限る字）と、同じ字を持つ spec:637（「下がった緊急地震速報のカードを押すと全部戻る」）。FALL-ON-PAGE=B なら spec:661（DS-LAYER-15「そのカードに重なっていた緊急地震速報のカードは、何枚でも全部、中間の層へ下がって暗くなる」に、右の列が上がっている間は重なるかに依らず A〜C を下げる字）。FALLEN-COLUMN=B・FALL-ON-PAGE=A・NEW-RIGHT=A は spec を変えない。DS-LAYER-19 の「条文は残す」は変えない。spec の行を改めたときの «» の付け直しは §7.3。
2. X0（P4-PERSONA-WALK-TOOLS-003）の起草・実装: screenFrame に渡す ShellState は `{ open: false, raised: [], rightRaised: false, eew: [] }`。
3. 作者の裁定が推奨と違えば（契約・実装・試験の側）: FALLEN-COLUMN=B は AC03 (2)・表 §4 の D〜F の行・I2、試験は T02 (b) の (60, 100) の期待（rightRaised も偽）。FALL-ON-PAGE=B は AC05 (3)・placeLayers の入力、試験は T03 (a)（1 ページ目の C も下がる）と (b)。NEW-RIGHT=A は sync の `rightCards`・ShellState の `rightCards`・AC02 (1)(3)・AC04 (2)・I2・I7・P4-DS2-D-EMPTY-SYNC を外し、試験は T02 (d) を外し、表 §8 の「sync の作り」「shellSync の期待」の 2 行と ShellState の字の `rightCards` を戻し、allowedPaths の types.ts:53・:54 と frame.ts:36 を外す。NEW-RIGHT=B は sync に右の列のカードの id の組と状態に前の組を足す改訂で、T02 (d) の期待（10:02 で戻る）と表 §8 の 2 行を改める。

### 7.3 «» の付け直し（配送の commit、統合担当）

- 本契約の実装は «» で引かれた行の字を変えない（§9）。実装の付け直しは 0 本の見込み。check-contract の FAIL が出たら実装の成果物に列挙する。
- §7.1 の書き足しは引かれた行の字を変えるので、同じ commit で付け直す:
  - 計画:114 を引く «»: 001 の JSON の AC04・AC06・AC07 の evidenceRefs（001 の JSON の :466・:546・:564、check-contract が照らす）と、001 の表の 2 本（照らさない）。
  - 計画:124 を引く «»: reconstruction/contracts/p4-uq-quake-rows-tables.md の :4 と reconstruction/contracts/p4-display-shell-tables.md の :488（どちらも表で、check-contract は照らさない。`git grep "p4-order-plan.md:124 «"` で 2 本。この 2 行は計画:124 の付け直しで字が変わるので、ここでは «» を付けない）。
  - 001 の表 :322（S4）を引く «»: 本契約の表 §2.7（照らさない。`git grep "p4-display-shell-tables.md:322 «"` で本契約の 1 本だけ）。
  - 001 の JSON の :575 は p4-shell-types.json:332 が、001 の表の :455 は p4-shell-types.json:372 が引くので、§7.1 の書き足しは :575・:455 の行に当てず、行を足さない。
- §7.2 の 1 で spec の行を改めたときに付け直す «»（`git grep` で数えた）: spec:637 は 001 の JSON :557・:678（照らす）・001 の表 :141・:142・:282・:321・本契約の JSON の AC01・AC03 の evidenceRefs。spec:661 は 001 の JSON :565・:679（照らす）・001 の表 :142・:283・本契約の JSON の AC01・AC03・AC05。spec:778 は本契約の JSON の AC01〜AC03・AC05・AC07。spec:779 は本契約の JSON の AC01・AC02・AC04・AC05・AC07。どれも 001 の JSON の :575 は引かない。
- 本契約の JSON は 001 の表の行も計画の行も引かない（evidenceRefs は spec・本契約の表・p4-shell-types.json の file だけ）。

## 8. 既存の試験で期待が変わる所（実装の前に分かっているもの）

印: ◆ は状態の改訂で期待の意味が変わる。◇ は一部でもずらす改訂で期待が変わる。○ は ShellState・ShellEvent・ShellDrawCard の形だけ（欄を足す）。

| 試験 | file:行 | 今の期待 | 改訂後 | 理由 | 印 |
|---|---|---|---|---|---|
| 001 T02 L5・L6 | reconstruction/test/screen/layers.test.ts:65〜:74 | 今日の地震 (40, 315.5, 540, 300)・津波 (40, 315.5, 540, 322) は暗いだけ。it の名前「一部だけ覆われた今日の地震・津波は暗いだけ」 | 暗く、(136, 315.5, …) へずれる。it の名前も改める | D（40〜362）と一部が重なる。DS-LAYER-31 | ◇ |
| 001 T02 L7 | layers.test.ts:76〜:82 | 今日の地震 (40, 654.5, 540, 288.5) は暗いだけ。it の名前「…今日の地震は暗いだけ」 | 暗く、(136, 654.5, …) へずれる。it の名前も改める | E（379〜701）と一部が重なる | ◇ |
| 001 T02 L9 | layers.test.ts:84〜:90 | 設定した地域 (40, 40, 540, 258.5) は暗いだけ。it の名前「…設定した地域は暗いだけ」 | 暗く、(136, 40, …) へずれる。it の名前も改める | 開いたカード (40, 145, …) と一部が重なる。DS-LAYER-30 | ◇ |
| 001 T11 L13 | layers.test.ts:123〜:129 | 今日の地震は (40, 315.5) で上がり、E は (136, 379) へずれる | 今日の地震は (136, 315.5, 540, 464.5)・shifted 真・dimmed 偽で上がる。D・E は under が今日の地震で、どちらもずれない（E は (40, 379, 540, 322)） | DS-LAYER-31・18。DS-LAYER-19 は当たらない（§2.3）。it の名前の「全体が覆われた E は 96px ずれ」も改める | ◇ |
| 001 T11 L11 の戻し | layers.test.ts:103〜:112 | `raised: ["warn"]` の状態で下がった A を押すと `raised` が空 | `rightRaised: true` の状態で押すと `rightRaised` が偽。placeLayers に渡す raised は ["warn"] のまま | 右の列は `rightRaised` で持つ | ◆ |
| 001 T04 Q2 | reconstruction/test/screen/layers.test.ts:150 «e385ad696f69536c» | `{ ...state, raised: ["warn"] }` | `{ ...state, rightRaised: true }` | 右の列の暗いカード。DS-LAYER-41 | ◆ |
| ST-T02 (カ) | reconstruction/test/screen/shell-types.test.ts:137 «46c59ef73e6d9660» | `raised: ["R"]`（右の列のカード）で slot の E が下がる | `rightRaised: true`（`raised: []`）で E が下がる。:138 の期待は同じ | `raised` は左の列の id だけで、右の列の id は screenFrame が渡さない | ◆ |
| 001 T12 (a) | layers.test.ts:181・:185 | `{ open: false, raised: [], eew: ["A", "B"] }` | `rightRaised: false, rightCards: true` が加わる（:182 の既定）。:181 の base は `rightRaised: true, rightCards: true` にし、組の変わる sync で `rightRaised` が偽になることを見る | DS-LAYER-21・42 | ○ |
| sync の作り | layers.test.ts:182 | `{ kind: "sync", eew, openable }` | `rightCards` を足す（既定は真。T12 の state の literal も `rightCards: true` にして、組の同じ sync が同じ object を返す期待〔:186・:188〕を保つ。T02 (d) で偽を渡す） | 型の欄（NEW-RIGHT の仮 C、EMPTY-SYNC の仮 A） | ○ |
| shellSync の期待 | reconstruction/test/screen/frame.test.ts:75・:76・:80・:85 | `{ kind: "sync", eew, openable }` を toEqual | `rightCards: false` を足す（どの入力も右の列のカードが slot のカードだけか、unsupported） | 型の欄（NEW-RIGHT の仮 C） | ○ |
| ShellState の字 | layers.test.ts:11・:104・:155・:162・:192・:198、frame.test.ts:15・:71、shell-types.test.ts:23・:128 | `{ open; raised; eew }` | `rightRaised: false` と `rightCards`（T12 の :181・:192・:198 は true、ほかは false）を足す（:104 は ◆ の行で `rightRaised: true`） | 型の欄 | ○ |

- 期待の意味が変わる it は 7 本（◇ 4・◆ 3）。形だけの所は上の ○ の行。
- 確かめた方法: layout.ts を esbuild で束ねた写しの :60 だけを `shifted = dimmed` に替えた使い捨ての file（.s0v2work/layout-r1.mjs、実装ではない）で、L5・L6・L7・L9・L12・L13 と T02 (b)・T03 (d) の placeLayers を走らせた（.s0v2work/verify-r1.mjs）。上の表の矩形・dimmed・shifted・under と、T02 (b) の (1850, 100)→A（under r1）・(60, 100)→D（under tsunami）、A を押した後の r1・r2 が中間の層で A・B・C が最上層、T03 (d) の H が (136, 40) で最上層・D が下がる、が全部同じだった。reduceShell の新しい分岐と試験そのものは、実装が無いので走らせていない（本契約の範囲は起草）。
- 期待が変わらない所（確かめた）: L1〜L4・L11・L12・L14、Q1・Q3〜Q9（Q4・Q5 は L12 の設定した地域と津波が前から全体を覆われていてずれていた、Q7 の (700, 300) はずれた設定した地域〔136〜676〕の外）、T12 の (b)〜(e)、001 T06（:125 の shellSync は toMatchObject）・T10（smoke の T10-c1 は右の列のカード 1 枚なので、id で上げても全部上げても同じ。sync の欄は main.js の中で作られ smoke は見ない）、clockRect（範囲の外）。
- L12（layers.test.ts:117）は上がった津波を dimmed 偽・shifted 真で見る。本契約の分け方（§2.3）と同じで変わらない。
- screen-fixture.ts:16 の frameOf は placement を展開するので、`column` は試験の変更なしに ShellDrawCard へ入る。shell-types.test.ts と host.test.ts に cards や placement の object 全体を toEqual で比べる所は無い（grep）。

## 9. 変えてよい行の範囲（実装）

| file | 変えてよい所 | 変えない所 |
|---|---|---|
| reconstruction/contracts/p4-display-shell.types.ts | :43・:44（ShellPlacement の column とコメント）、:49〜:51（ShellState の rightRaised とコメント）、:53・:54（ShellEvent の sync の rightCards とコメント）、:70・:75（ShellDrawCard の column とコメント）。どれも行の中で、行を足さない | p4-shell-types.json が引く :12・:15・:25・:67・:72・:74・:77・:83 の字 |
| reconstruction/src/display/screen/layout.ts | placeLayers の column と :59〜:60 のずらしと暗さ、reduceShell。行の数は変えてよい（«» で引く契約が無い） | :72 の式（P4-DS2-D-L19-CODE=A）、export の一覧 |
| reconstruction/src/display/screen/frame.ts | :36・:99・:102・:121 の行の中 | p4-shell-types.json が引く :49・:52・:86・:104・:116・:120・:134 の字。行を足さない |
| reconstruction/src/display/screen/main.ts | :59 の行の中 | :61 以降の行の番号（p4-shell-types.json が :61・:87・:90・:94・:162・:171・:191 を引く）、smoke.mjs:54〜:55 が差し替える字 |
| reconstruction/test/screen/layers.test.ts・shell-types.test.ts | §8 の行と、testMapping の試験を足す所 | ほかの期待 |
| reconstruction/test/screen/frame.test.ts | §8 の行、T03 の it（file の末尾に足す新しい describe に置く。今の末尾の describe は T07 の formatJst）、T03 の import は空の行 :8 を `import { reduceShell } from "../../src/display/screen/layout";` の 1 行に替える（:17 より前の行の数を変えない） | p4-shell-types.json:397・:398 が引く :6 «c590d2f73b173c97»・:17 «4d5ee1dc15a80194» の字と行の番号。:1〜:17 に行を足さない |
| reconstruction/test/screen/screen-fixture.ts・smoke.mjs | 変えない（p4-shell-types.json が :6・:24 を引く） | — |

## 10. 足す仕組みと、無いと何が壊れるか

| 足す物 | 無いと何が壊れるか |
|---|---|
| ShellState の `rightRaised` | 右の列の上がった状態をページ送りの後も保てず、次のページの右の列のカードが中間の層へ戻る（DS-LAYER-42）。本文の無い形のカードだけが上がったままになる |
| ShellPlacement・ShellDrawCard の `column` | reduceShell が押した相手の列を知れず、DS-LAYER-41 の右と左の違いを書けない（§2.2） |
| ShellEvent の sync の `rightCards`（NEW-RIGHT=C の仮） | 右の列が 0 枚になった後に届いた警報のカードが上がった形で出て、押していないのに緊急地震速報のカードが下がる（§2.6 の 10:06） |
| ShellState の `rightCards`（EMPTY-SYNC=A の仮） | 0 枚の sync で shell が替わらず、画面にもう無いカードの押下が R2 を通り、後から届いたカードを上げる（§2.10、表 §3 の #20） |

- 足さない物: ページの事象（ShellEvent）、下がったカードの組の状態、右の列のカードの組の状態（NEW-RIGHT=B のときだけ要る）、名前の箱の型。

## 11. 読んだ範囲

- reconstruction/contracts/p4-display-shell.types.ts 全行、reconstruction/src/display/screen/layout.ts 全行、frame.ts 全行、main.ts :40〜:110・:180〜:267、cards.ts 全行、tokens.ts :1〜:30。
- reconstruction/test/screen/layers.test.ts 全行、frame.test.ts 全行、shell-types.test.ts :1〜:40・:120〜:162（ほかは toEqual・toMatchObject の grep）、screen-fixture.ts 全行、smoke.mjs :40〜:70・:195〜:240、host.test.ts は screenFrame・placeLayers・ShellDrawCard の grep（0 件）。
- 001 の JSON の decisionBranches・questionResolutions（17 件。10 件は全文、14 件を §5 の 1 の字で引いた）・AC05 (7)・AC06・AC07・AC16・nonPersistedFields・resourceLimits・outOfScope・testMapping、表 §3.1・§3.2・§5、§7.1 の grep の hit の行。
- docs/specs/reconstruction-display-design.md の :636〜:640・:659〜:663・:703〜:709・:712〜:717・:752・:765・:772・:778〜:781・:815。
- reconstruction/contracts/p4-shell-types.json の «»（31 本: 001 の型 8・frame.ts 7・main.ts 7・tokens.ts 2・time.ts 1・001 の JSON 1・001 の表 1・試験 4）と ST-T02 (カ) の字、p4-persona-walk-tools3.json:155・:331、p4-order-plan.md:114・:115・:124、p4-uq-quake-rows-002-tables.md §8。
- 判断カード（repo 外）:300〜:459 は字で絞って見た（18:21・18:48・★・作者の言葉）、:364・:444・:454・:460〜:616 は全行、台帳（repo 外）:1〜:40・L-25〜L-40・L-111・L-112、下調べと「意味が変わる行」（repo 外）の全行。
- 計算: .s0v2work/example.mjs（layout.ts を esbuild で束ねて、§2.5 の例の paginateColumn と placeLayers を走らせた）、.s0v2work/verify-r1.mjs（§8 の期待と T02 (b)・T03 (d) の配置。一部でもずらす形の使い捨ての写し）。

## 12. レビューの指摘と対応

### 12.1 r0 → r1

| 指摘（出どころ） | 対応 |
|---|---|
| I6 と AC06 (1) が I3・L12（layers.test.ts:117 は dimmed 偽・shifted 真）と矛盾（ヘルツ P2・契約適合 P2） | shifted と dimmed を分けた（§2.3、I6、AC06 (1) に「上がったカードは暗くしない」を戻した） |
| 費用に左の列の raised の長さ r が無い（ヘルツ P2） | P4-DS2-RES-01 を n と r で書き、下がったカードの押下は under を Set にする（§2.9） |
| FALL-ON-PAGE の例が今の割りで出ない（ヘルツ P2） | ヘルツの例を今のコードで計算して確かめ、§2.5 と T03 に使った |
| 付け直しの file の列挙の漏れ（ヘルツ P2・契約適合 P2） | §7.3 に p4-uq-quake-rows-tables.md:4 と 001 の表 :488、§9 に frame.test.ts:6・:17 と T03 の import の置き場 |
| 改める字の列挙の漏れ（契約適合 P3） | §7.1 を grep で取り直し、改める・記録・今も成り立つに割った |
| READINGS の A の引用（契約適合 P3） | 原文を引き、「動かない」は AC06 (5) から出ると書いた（§2.8） |
| L5〜L9 の it の名前（契約適合 P3） | §8 に入れた |
| FALLEN-COLUMN の扱い（統合担当の決め） | 作者の分岐（未決、推奨 A）にした（§2.4） |
| NEW-RIGHT の推奨（統合担当の決め） | C に替え、C の形と #19 の答えを書いた（§2.6） |
| 作者に出す分岐の reason の頭（統合担当の決め） | 3 本とも時刻つきの場面を頭に置いた |
| r0 の §5 の 2 の頭（下調べの 2 の答えの 1 文目）が字の置き換えで消えていた（r1 で見つけた） | 戻した |
| §7.1 に sync の字が無かった（r1 の相談役の点検） | 001 の表 :101・:291・:299・:417、JSON :676 の (4)・:735 の (k) を足した |
| §8 の数が手の算術だけだった（r1 の相談役の点検） | 使い捨ての写しで走らせて確かめた（§8 の末尾） |

### 12.2 r1 → r2

| 指摘（出どころ） | 対応 |
|---|---|
| §7.2 の 1 が「spec は変えない」なのに C は DS-LAYER-42 に 3 つ目の条件を足す（契約適合 P2） | §7.2 の 1 に裁定ごとに改める spec の行（:637・:661・:778・:779）を書き、§7.3 に付け直す «»、artifactRequirements の配送の手順に入れた |
| shellSync の費用を今のページの n で書いていた（契約適合 P3・ヘルツ P3） | 全カードの m（K 以下）で O(m)。O(n＋r) は raised の組み立ての部分と書いた（§2.9、RES-01） |
| publicFunctions の「形は変えない」（契約適合 P3） | sync の形が変わる口と書いた |
| Q-DS2-AUTHOR の blocks の漏れ（契約適合 P3） | 仮の裁定に掛かる AC・I・試験・表 §8 の行・allowedPaths を全部入れ、§7.2 の 3 に試験の側の改めを挙げた |
| NEW-RIGHT の reason の時刻の順と B の 10:06（契約適合 P3） | 時刻の順に並べ、表を 10:02 と 10:06 の 2 列にした |
| 表 §8 の frame.test.ts の :121（契約適合 P3） | :125 に直した |
| 右の列が上がっていない時の 0 枚の sync と旧い frame への押下（ヘルツの証拠不足） | P4-DS2-D-EMPTY-SYNC（〔起案〕、推奨 A）を足し、#20 を表 §3 に足した。A で I1〜I7 と表 §3 のほかの行を照らし直した（§2.10） |
| 出どころの字（統合担当） | ヘルツの確かめに thread 01a230e4、統合担当の決め 2 件に「2026-12-01 18:2x、r1 の起草の依頼」 |
