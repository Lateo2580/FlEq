# P4-DISPLAY-SHELL-004 の設計の表 r6（S0 の時計の改訂: 秒つき・曜日なし・6 件の箱 272px・数字を 1 字ずつ同じ幅の箱に置く形 1）

- 起草: 2026-12-05 23:01（date の値。起草の子 r0）。r1（2026-12-05 夜）: ヘルツの品質レビュー（NO-GO）の 1〜7 と整合のレビュー（条件付き GO）の 8〜13 を当てた（JSON と §2・§3・§4・§6・§7.1）。基点 8ccf279575a2b22d1b37cfe9ba82ed98684f536b（main、表示の spec r7 の確定、DS 版 47 の写し。branch draft/clock-004-r8 の fac2884f の親）。行番号と anchor はこの commit の値（r0 の基点 40912e50 から screen/** と test/screen/** は変わっていない）。baseOid は unassigned（統合担当が発注前点検で割り当てる）。 この表の «» のうち、実装の後に外れた 19 本は実装の前（この表の draftedFromOid 910780e5。実装 4ab1c4ca の親 1ed10068 でも同じ）の行の記録として読み、付け直さない（2026-12-14 の点検）。
- r2（2026-12-05 夜）: ヘルツの再レビューの 2 件。T03 (f) は実時間へ戻した後の `__renders` の増分を見ず日時の一致だけを見る、§3 (1) の発火を 06:58:29.780 にそろえた（表 §3・§4、JSON の T03）。
- r3（2026-12-05 夜）: T03 (f) を、固定の 200ms 後の 1 回の判定から、2 秒まで待って時計の日時が実時間の字と一致する検査にした。
- r4（2026-12-05 夜）: T03 (f) の待つ条件に `__count().frames === 0` を足し、戻した時の描き直しが済んでから T10-c へ進む形にした。
- r5（2026-12-05 夜）: 時計を同期で書いてから rAF を予約する隙で数えがずれる族を、§4 の「数えの決まり」1 つにまとめ、T03 の (ii)〜(iv) と T10-c はそれを引く形にした。
- r6（2026-12-06 夜）: 作者の裁定 2026-12-06 05:34「時計の文字移動については、Bでお願いします。」・06:17「問1は形1、問2は年月日も当てる形にしましょう。」を受け、年月日・時分・秒の数字を 1 字ずつ同じ幅の箱 `.fx-d` に置く形にした（D-DIGIT-SHIFT の ruling を A から B へ、DOM・試験・数の行）。統合担当の決め（2026-12-06 夜）の 8 つを当て、7 つを decisionBranches に足した（§2 の D-DATE-EMPTY〜D-C1-STALE。8 つ目は計画:114 の句、§7.3）。時計を動かす条件を spec r8 の字（左の列が 3 枚で、かつ F が時計に重なる表示スケール）に合わせ、本契約は表示スケール 100% だけを受ける（D-SIX-CONDITION）。基点を 910780e530dcacd5b5cc842e0f5b9d0513b6fad7（main、表示の spec r8、DS 版 51〔中身は版 50〕の写し）にした。8ccf2795 と 910780e5 で screen/** と test/screen/** は同じ（git diff --stat が空）で、コードと試験の行番号はそのまま使える。spec の «» は全部 r8 の行で取り直した。
- r6 の 1 巡目の直し（2026-12-06 夜）: ヘルツの品質レビュー（条件付き GO）の P2 5 件・P3 1 件と、整合のレビュー（条件付き GO）の P2 1 件・P3 3 件を当てた。時刻だけの形かを frame の clock の矩形の幅が sixW かで読む（統合担当の決め 2026-12-06 夜、D-TIME-ONLY-READ。「時刻不明」から戻る tick で年月日を落とさない、§3 の場面 7）、張り直しの待ちの余りを 0〜999 にそろえる、年 0000〜9999 の外を「時刻不明」にする、T03 の (b) に DOM の変更の記録と計算・描画の関数の呼びの数を足す、T03 (e2) と T04 の測定で出ている字も照らす、T03 に (e3)・(e4) を足す。
- 入力: 表示設計 spec（docs/specs/reconstruction-display-design.md、以下 spec）の DS-CLOCK-01〜11、DS-LAYOUT-03・18・28、DS-TYPE-05 の例外 4、DS-SIZE-05、DS-CSS-12・19・24・25、DS-SCALE-01・02・04・05、DS-GAP-12。事実集め `~/research/fleq-display-design/p4design-canvas/prep-1205/clock-contract-facts.md`（repo の外、7820715c の行。以下「事実:n」）と、数字の幅の事実集め `prep-1205/clock-digit-b-facts.md`（repo の外。以下「幅の事実 §n」）。DS 版 47 の `components/Clock/preview.html:3`・`components/bundle.css:88〜:90・:133・:175`（repo の外、読んだ）。DS 版 51 の `components/Clock/README.md:3〜:26`・`components/Clock/preview.html:3〜:7`・`components/bundle.css:88〜:90・:132〜:133・:174〜:175・:182〜:183`（repo の外、読んだ。版 50 と中身が同じ）。
- 改める元: P4-DISPLAY-SHELL-001（以下 001）、P4-DISPLAY-SHELL-003（以下 003）。001・003 の file は本契約の実装で変えない（字の改めは配送で統合担当、§7）。
- 記号: 〔作〕は「」の作者の字で裏の取れる所。〔統決〕は統合担当の決め。〔統読〕は統合担当の読み。〔起読〕は起草の子の読み。

## 0. 結論

- 曜日を外す〔作〕（作者の裁定 2026-12-05 17:25「時計の秒についてですが、曜日を外してください。」）。
- 秒を足す。形は B で、秒の前にコロンを置かず、時分との間を 8px 空ける（例「2026/11/12 06:58 30」）〔作〕（作者の裁定 2026-12-05 19:00「確かめ1はB、2と3は推奨で進めてください。」の確かめ 1）。秒の大きさを時・分の半分にすることは作者の言葉（2026-12-05 17:1x「時計に秒表示（秒は時・分の半分の文字サイズ）を追加することは可能でしょうか？」、spec:826 の写し）。28px を 30px の決まりの例外にすることと間の 8px は〔統決〕（spec:151・:826）。
- 時刻だけの時計（条件は下の D-SIX-CONDITION の行。今の S0 では緊急地震速報が 6 件の間）は、箱を (824, 960, 272, 80) にする。年月日なしで下の中央に出す形は〔作〕（作者の裁定 2026-11-28 09:56「年月日をなくし、時刻表示だけにして下部中央に表示するようにしましょう。」）。272px と中心 x 960 は〔統決〕（spec:815・:826）。作者は 19:00 の確かめ 1 で、この数で描いた形 B の図を見て B を選んだ。
- 毎秒の書き換えは、時計の字だけにする。tick は 1 つの Date.now() から年月日・時分・秒を作り、書く前に今の年月日・時分と比べる。同じなら時分と秒だけを書き、年月日か時分が違えば 3 つを一緒に書いて全体を描き直す（screenFrame から全カードまで）。ほかの全体の描き直しは snapshot・押下・ページの切替のとき〔統決〕（計画:71 の R52）。
- 時計の字は 1 本の string をやめ、clockText(epochMs, timeOnly) が { date, time, sec } を返す。main.ts:197 の `slice(-5)` の決め打ちを除く〔統決〕。
- 時計の字の幅を固定する形（B）・形 1・年月日にも当てる、を選んだのは〔作〕（作者の裁定 2026-12-06 05:34「時計の文字移動については、Bでお願いします。」・06:17「問1は形1、問2は年月日も当てる形にしましょう。」）。選ばれた案の中身「数字を 1 字ずつ同じ幅に置く」「年月日の数字にも当てる」は統合担当の字（spec:880）。箱は `.fx-d`（inline-block・幅 1ch・字は中央）で、コロンと「/」は箱に入れない（spec:880・:926、DS の書き方）。「時刻不明」は箱に入れない〔統決〕（spec:881）。箱の DOM は main.ts が作り、毎秒は字の違う箱だけを書き換える〔統決〕（D-DIGIT-DOM）。
- 時計を下の中央の時刻だけの形にする条件は、spec r8 の「左の列が 3 枚で、かつ F が時計に重なる表示スケール（6 段では 100% だけ）」。本契約は表示スケール 100% だけを受け、今の S0 では置いた緊急地震速報のカードが 6 件のとき〔統決〕（D-SIX-CONDITION、§1.3）。main.ts の `scale`（窓の大きさに合わせて画面全体を縮める倍率、T10-f の 0.5 倍）は表示スケールの設定とは別の物。
- 範囲の外: 表示スケールの 100% のほかの段（DS-SCALE-01〜05）、左の列の数え方の改め（DS-LAYOUT-28、取消のカードの数え方、件数の箱 DS-LAYOUT-31）、隠れたタブでの timer の扱い、DS の見本と tokens.json の古い字（§6）。

## 1. 原文で確かめたこと

### 1.1 spec r8 の時計の決まり（本契約で spec の字は改めない）

| 決まり | 行 | 本契約で受ける所 |
|---|---|---|
| 年月日と時・分・秒を 1 行、曜日なし。数字は 1 字ずつ同じ幅の箱に置き横に動かない | docs/specs/reconstruction-display-design.md:367 «7c8fd5d436b5682d»、:190 «c3205231294c7546» | AC01・AC02 |
| 「YYYY/MM/DD」と「HH:MM SS」。数字は 1 字ずつ `.fx-d` の箱、コロンと「/」は箱の外 | docs/specs/reconstruction-display-design.md:370 «b351875ddd3fc4bf» | AC01・AC02 |
| 数字の箱: 幅 1ch・字は中央。年月日・時分・秒に当てる（作者の裁定 2026-12-06 05:34・06:17）。組の中央寄せは残り、組の位置も動かない（spec:880） | docs/specs/reconstruction-display-design.md:880 «11bd6c0ca3eaecc0» | AC02・AC03・AC04 |
| 「時刻不明」は箱に入れず中央に出す〔統決〕。Mac の実測（1ch・組の幅・余り）と、Pi では測っていないこと | docs/specs/reconstruction-display-design.md:881 «abf43e52bb9841c5» | AC02・AC04・§1.3 |
| `.fx-d` は inline-block・幅 1ch・字は中央（bundle.css:182〜:183） | docs/specs/reconstruction-display-design.md:926 «5ca8fff4c2471bb0» | AC02 |
| 時計を動かす条件の「6 件の間」を「左の列が 3 枚の間」に読み替え、列の中だけで詰める | docs/specs/reconstruction-display-design.md:890 «ec7987621f21ab72» | AC01 (3)・AC04（D-SIX-CONDITION） |
| 使う側が渡すもの「日本時間の年月日・時・分・秒」 | docs/specs/reconstruction-display-design.md:373 «f851ab6e0b36458a» | AC01・AC03 |
| 秒は時分の後ろ、コロンなし、`space-2`（8px）空け、28px の太字、下端を時分とそろえる、class `.fx-clock-sec` | docs/specs/reconstruction-display-design.md:826 «71ef8e045ffd9576»、:859 «5af6bfc9a10663c7» | AC02 |
| 年月日 30px、時分 56px の太字、秒 28px の太字 | docs/specs/reconstruction-display-design.md:369 «3fdaccc244fafa73»、:392 «55e88ecce269bbfd» | AC02 |
| 秒 28px は 30px の決まりの例外 4 | docs/specs/reconstruction-display-design.md:151 «dd81d38fc947f4c7» | AC02 |
| 時刻だけの箱（左の列が 3 枚で、かつ F が時計に重なる表示スケール。6 段では 100% だけ）: 中心 x 960・上 960・幅 272（x 824〜1096）・左右の余白 14・高さ 80 | docs/specs/reconstruction-display-design.md:815 «eacd5c23c3f9ffa2»、:368 «e1f6feffbd76ba71»、:214 «45523828c5bf80e1» | AC04 |
| `.fx-clock.is-time` は幅 272px・左右の内側 14px | docs/specs/reconstruction-display-design.md:854 «004f8a3edb13b6b7» | AC04（§2 の D-SIX-PAD） |
| 倍率（表示スケール）の基点と、F が時計に重ならない段では動かさない決まり。DS-GAP-12（問い 4 が DS に写っていない食い違い）は r8 で解消 | docs/specs/reconstruction-display-design.md:722 «e0c991e1f0f9bb3d»、:865 «d2fe73eafb20f0e7» | 範囲の外（§6） |
| 表示スケールの欄と段（100・90・80・70・60・50%） | docs/specs/reconstruction-display-design.md:885 «4f48ccf8f5ef446a»、:886 «2dacbb8fd8244c4f» | 範囲の外（§6）。本契約は 100% |

- 40912e50 と事実集めの基点 7820715c の差は 13 file（spec 1・契約 12）だけで、screen/** と test/screen/** は同じ（git diff --stat 7820715c 40912e50）。事実:57〜:133 のコードと試験の行番号はそのまま使える。r1 の基点 8ccf2795 と 40912e50 の差は 8 file（spec 1・契約 5・新築の試験 2〔test/host・test/terminal〕）で、screen/** と test/screen/** は同じ（git diff --stat 40912e50 8ccf2795）。
- 秒の 28px と 6 件の 272px の token は DS の tokens.json に無い（事実:46）。`space-2` 8px はある（事実:44）。

### 1.2 今の実装（910780e5。8ccf2795・40912e50 と同じ）

| 所 | 今 | 本契約の後 |
|---|---|---|
| reconstruction/src/display/screen/time.ts:5 «2a07e5612dbea4c7» | `WEEKDAYS` | 行の中で、時計の字の決まりの 1 行のコメントに置き換える（行を消さない） |
| reconstruction/src/display/screen/time.ts:44 «f0e8d566fa3aadb4»〜:48 | `clockText(epochMs): string`、「YYYY/MM/DD (曜) HH:MM」、読めなければ「時刻不明」 | `clockText(epochMs, timeOnly)` が { date, time, sec } を返す |
| reconstruction/src/display/screen/frame.ts:126 «37d0631113236353» | 6 件なら `formatJstTime(nowMs, "minute")`、ほかは `clockText(nowMs)` | `clock: { rect: clockRect(eew.length), ...clockText(nowMs, eew.length >= EEW_LIMIT) }`（行の中） |
| reconstruction/src/display/screen/frame.ts:9 «b1fd08dc22837b29» | `import { clockText, formatJstTime }` | `import { clockText }`（行の中） |
| reconstruction/contracts/p4-display-shell.types.ts:81 «7507f9c57c44d2ce» | `clock: Readonly<{ rect: ShellRect; text: string }>` | `clock: Readonly<{ rect: ShellRect; date: string; time: string; sec: string }>`（行の中） |
| reconstruction/src/display/screen/main.ts:197 «98b2b291e420c41d» | `clockDate.textContent = text.slice(0, -5); clockTime.textContent = text.slice(-5);` | 年月日・時分・秒の数字の箱に書く。形（数字を同じ字に置き換えた字）が今の DOM と違えば作り直し、同じなら字の違う箱の text node だけを書く（D-DIGIT-DOM）。箱を作る・書く関数は :191 より後に置く |
| reconstruction/src/display/screen/main.ts:228 «79af1943bd394c0e»〜:232 | `armClock`: 分の境目の 20ms 後に `requestFrame()` | 秒の境目の 20ms 後の tick（§3） |
| reconstruction/src/display/screen/main.ts:10・:36 | 空行 | :10 に `import { clockText } from "./time.js";`、:36 に `#clock-sec` を取る 1 行（`requireElement("clock-sec")`。行数を変えない） |
| reconstruction/src/display/screen/tokens.ts:11 «ce57ee5aba788937» | `sixX: 853, sixW: 214` | `sixX: 824, sixW: 272`（行の中） |
| reconstruction/src/display/screen/tokens.ts:23 «422fc10a12d7c4be» | `space: { s3: 12, s4: 16, s5: 24 }` | `s2: 8` を足す（行の中） |
| reconstruction/src/display/screen/tokens.ts:24 «f320bbcb67a2b2d8» | `clockText: { date: 30, time: 56, gap: 18, padTop: 6 }` | `sec: 28` を足す（行の中） |
| reconstruction/src/display/screen/index.html:53 «54e85a0310b2bab2» | `<span id="clock-time"></span>` | `<span id="clock-time"><span id="clock-sec" class="fx-clock-sec"></span></span>`（行の中。数字の箱は index.html に置かず main.ts が作る） |
| reconstruction/src/display/screen/index.html:42 «1525994c6309eb02» の後 | — | `.fx-clock-sec { font-size: var(--clock-text-sec); margin-left: var(--space-s2); }` と `.fx-d { display: inline-block; width: 1ch; text-align: center; }`、それぞれの上のコメント 1 行 |

- main.ts の import は今 frame.js・layout.js・tokens.js・client.js で、time.js を import していない（事実:87）。
- `#clock-time` に `textContent` を書くと中の箱と秒の span が消える。だから字は箱の text node に書く。秒の span を `#clock-time` の兄弟に置くと、`#clock` の flex の間 18px（reconstruction/src/display/screen/index.html:36 «1928760f26771d62»）が時分と秒の間に入る（事実:90）。
- 年月日が空のとき `#clock-date` に箱が 1 つでも残ると、index.html:41 の `#clock-date:empty` が効かない（:empty は子の要素も数える）。main.ts が子を全部外す（D-DATE-EMPTY、幅の事実 §2b）。
- 静的検査（static.test.ts:34〜:39）は index.html の style に px と色の字を許さない。28 と 8 は tokens.ts から CSS の変数で入れる（cssVariables、main.ts:38〜:48 が `--clock-text-sec`・`--space-s2` を作る）。`.fx-d` の `1ch` は「数字＋px」の式（static.test.ts:37）に当たらず、字の大きさに従うので token を足さない（幅の事実 §2b）。

### 1.3 時刻だけの箱と 540px の時計の数（表示スケール 100%、倍率 1.0）

数は算術（BIZ UDPGothic の hmtx の幅から、幅の事実 §1）と Mac の実測（DS 版 51 の Clock README:24、spec:881）を並べて書く（D-NUMBERS）。

| 数 | 値 | 出どころ |
|---|---|---|
| 左・上・幅・高さ | 824・960・272・80 | spec:815「x 824〜1096」「上 960px」「高さ 80px」 |
| 時刻の組の幅 | 数字の箱で、どの時刻も同じ幅。算術 239.77px、Mac の実測 239.75px（11 組とも）。間の 8px を含む。272px の出どころの「23:59 59」の 239.77px は箱の無い形の Mac の実測 | 算術は幅の事実 §1、実測は spec:881、272px の出どころは spec:815・:368 |
| 左右の内側 | CSS に置かない（中央寄せで左右 14.1px 余る〔起読〕: (272 − 枠 2×2 − 239.77) ÷ 2）。時刻によらず一定で、時分の先頭の箱の左端も動かない（DS の見本の 272px の箱で、箱の左端から 16.13px、Mac の実測） | 003 AC02 (4) のまま（§2 の D-SIX-PAD）。16.13px は DS 版 51 の Clock README:24 |
| 540px の時計の年月日 | 算術 212.34px、Mac の実測 212.25px（年月日も箱に入れて、日付によらず一定） | 幅の事実 §1、DS 版 51 の Clock README:24 |
| 540px の時計の組 | 算術 470.11px（212.34 ＋ 18 ＋ 239.77）、Mac の実測 470.00px。内側 536px に対し左右の余り約 33px（実測 33.00px）。時分の先頭の左端は日付によらず 265.25px（実測） | 幅の事実 §1、spec:881 |
| 箱の無い形の動き | 1 秒でいちばん大きく 3.64px（00:00 59 → 00:01 00）、日付の変わり目で 3.89px（2026/09/30 → 10/01）。箱で 0 になる | spec:881（Mac の実測） |
| 「時刻不明」 | 箱に入れない。56px の 4 字で約 224px。272px の箱に入る | 003 の表 §2.2 の算術を 272 に当てた〔起読〕、spec:881 |
| 左の列が 3 枚になる件数 | 今の S0 では 6 件のときだけ。layout.ts の eewSlots は件数を 6 で切り、1・2 件は右の列だけ、3〜6 件は 1〜3 番目を右の列・4 番目からを左の列に置く（frame.ts:73〜:75 の slotted と eewSlots。数えるのは slot のあるカードで、6 枚で切る、frame.ts:31〜:32）。取消のカードを左の列の 3 枚に数えるかは E0 の未決で、本契約は凍結しない。列の中だけで詰める形（DS-LAYOUT-28）が入ると、6 件より少ない間も左の列が 3 枚のまま残るので、この行は成り立たなくなる | layout.ts:26〜:33・frame.ts:31〜:32・:73〜:75 を読んだ（2026-12-06、910780e5）。D-SIX-CONDITION |

- 1ch は Pi で測っていない（spec:881、DS-OPEN-95〔spec:953〕）。1ch は「0」の送り幅で、BIZ UDPGothic が読めないときは代わりの書体の「0」の幅になる（index.html:11 は @font-face なし）。幅は一定のままだが、272px に入るかは変わる。箱の無い 239.77px は Pi の Chromium（headless）でも同じ数（事実:53、repo の外の pi-clock.md:6〜:9）。Pi の kiosk・GPU あり・dpr が 1 でない場合は確かめていない（事実:53）。配送の (4) で Pi の Chromium で 1ch と 272px の箱の余りを測り、Pi の画面を見る（artifactRequirements）。

### 1.4 試験の期待を変える所

| 試験 | 行 | 今 | 本契約の後 |
|---|---|---|---|
| 001 T02 の clockRect | reconstruction/test/screen/layers.test.ts:26 «c280f89c017c197e»・:28 «fac3fad4727ee413» | 名前「…6 件で下の中央（853、幅 214）」、`rect(853, 960, 214, 80)` | 「…（824、幅 272）」、`rect(824, 960, 272, 80)` |
| 001 T06 (a) | reconstruction/test/screen/frame.test.ts:27 «fd8ad0c4d09bcffc» | `clock: { rect: …, text: "2026/11/25 (Wed) 21:34" }` | `clock: { rect: rect(40, 960, 540, 80), date: "2026/11/25", time: "21:34", sec: "00" }` |
| 001 T06 (l) | reconstruction/test/screen/frame.test.ts:91 «6bb81326c7f86b07» | `{ rect: rect(853, 960, 214, 80), text: "21:34" }` | `{ rect: rect(824, 960, 272, 80), date: "", time: "21:34", sec: "00" }` |
| 001 T07 | reconstruction/test/screen/frame.test.ts:146 «b0401e9d71bf2fa0»・:152 «ccc81c7f54f5e21f» | 名前「…時計の曜日と 0 埋めが出る」、`clockText(Date.UTC(2026, 0, 4, 15, 5))` が「2026/01/05 (Mon) 00:05」 | 名前「…時計の年月日・時分・秒の 0 埋めが出る」、`clockText(Date.UTC(2026, 0, 4, 15, 5, 7), false)` が `{ date: "2026/01/05", time: "00:05", sec: "07" }`（toEqual） |
| 作り物の frame | reconstruction/test/screen/screen-fixture.ts:17 «1a1dfc78e819ef20» | `text: ""` | `date: "", time: "", sec: ""`（期待ではなく型の作り物） |
| T10-c | reconstruction/test/screen/smoke.mjs:180 «1ffc4601154eb7a6»〜:182 | `#clock-time` の textContent が 65 秒のうちに変わる | 秒が入ると 1 秒で変わり、分の境目を見なくなる。見る先を時分の字（時分の箱 4 つとコロンを連ねた字）に改め、分の境目で全体を 1 回描き直したこと（render() の入口の数がちょうど 1 増える）も見る（§4 の T03） |
| T10-c5 | reconstruction/test/screen/smoke.mjs:206 «f8bbf257dadee206» | 年月日 30px・時分 56px・上の内側 6px | 秒の span の 28px・左の間 8px を足す |
| 003 T02 | reconstruction/test/screen/smoke.mjs:244 «3226035884959c0b»・:247 «72e6ada32e4a6208»・:249 «3d6cee4a066060d9»・:250 «5dc81a56506ff482» | 853・214、`/^\d{2}:\d{2}$/.test(t.textContent)` | 824・272、時分の箱 4 つとコロンの字が `HH:MM`、秒の span の箱 2 つが `SS`、`#clock-date` の子が 0。:247 の前に 6 件の 2 つの時刻（「23:59 59」「11:11 11」）で時分の先頭の箱の左端が同じ・`#clock-time` の幅が 268 以下（§4 の手順 6） |

- 変えない所（確かめた）: shell-types.test.ts:145〜:158（formatJstTime。time.ts の formatJstTime は変えない）、smoke.mjs:146・:252〜:253・:258・:261（時計の位置 (40, 960)・(20, 480)）、smoke.mjs:140（textContent が undefined でないこと）。

## 2. 決めること（decisionBranches。全部 JSON の meta.decisionBranches に同じ id で置く）

| id | 種 | 決め | 理由 |
|---|---|---|---|
| P4-DS4-D-NO-WEEKDAY | 作者 | 曜日を外す | 作者の裁定 2026-12-05 17:25「時計の秒についてですが、曜日を外してください。」 |
| P4-DS4-D-SEC-FORM | 作者 | B（コロンなし、空きで分ける） | 作者の裁定 2026-12-05 19:00「確かめ1はB、2と3は推奨で進めてください。」の確かめ 1。28px・8px は〔統決〕 |
| P4-DS4-D-SIX-TIME-ONLY | 作者（形）・統合担当（数） | 年月日なしで下の中央、箱 272px・中心 x 960 | 形は作者の字で決まった（作者の裁定 2026-11-28 09:56）。数（272px）は統合担当の決め（spec:815・:826） |
| P4-DS4-D-TICK-PATH | 統合担当 | A: 毎秒は時計の字だけ。1 つの Date.now() の年月日・時分を書く前に比べ、違えば 3 つを一緒に書いて requestFrame。main.ts が time.ts の clockText を import する | 計画:71 の R52。毎秒の全カードの書き直しを避ける（§3）。選ばなかった形は JSON |
| P4-DS4-D-CLOCK-PARTS | 統合担当 | A: { date, time, sec } に分ける | main.ts:197 の `slice(-5)` の決め打ちを除く |
| P4-DS4-D-SEC-SPAN | 統合担当 | A: 秒の span を `#clock-time` の中、時分の箱 4 つとコロンの後ろに置き、中に秒の箱 2 つ。class `fx-clock-sec` | DS 版 51 の preview.html:3〜:7 の形（r5 までは版 47 の preview.html:3 の形） |
| P4-DS4-D-DIGIT-SHIFT | 作者 | B: 字の組の幅を固定する。形 1（数字を 1 字ずつ同じ幅の箱 `.fx-d` に置く）を年月日・時分・秒に当てる | 〔作〕作者の裁定 2026-12-06 05:34「時計の文字移動については、Bでお願いします。」・06:17「問1は形1、問2は年月日も当てる形にしましょう。」。選択肢の字は統合担当の字で、問い 2 の ★ は「時刻だけに当てる」だった（spec:880）。r5 までは A（中央寄せのまま、統合担当の決め 2026-12-05） |
| P4-DS4-D-THROTTLE | 統合担当 | A: 条文にしない | 受入は「次の tick で正しい字」だけ |
| P4-DS4-D-SIX-272 | 統合担当 | A: 272px を本契約で受ける、表示スケールの 100% のほかの段は範囲の外 | DS-GAP-12 は r8 で解消（spec:865、DS-SCALE-02 の spec:722 に 2026-12-04 18:55 の問い 4 が写った）。100% のほかの段は今の S0 に無い |
| P4-DS4-D-R52-CHECK | 統合担当 | A: smoke.mjs の数える包みで見る、PM へ送らない | 計画:71 |
| P4-DS4-D-TOKEN-NAMES | 統合担当 | A: `space.s2`（DS の `space-2`）、`clockText.sec`（DS の `.fx-clock-sec`） | DS の token 名に合わせる。28px の token は DS に無い |
| P4-DS4-D-FRAME-COUNT | 統合担当 | A: smoke が差し替える main.js の render() の入口に試験用の数 `window.__renders` を足し、同じ分の tick で増分 0、年月日か時分が変わる tick で増分 1 を見る。製品に計器は足さない | 〔統決〕2026-12-05 23:12（起草の子の案を採った）。r1 で数える先を rAF の呼びから render() の入口に替えた（rAF の呼びでは、通常の秒で render() を直に呼ぶ実装が通る。ヘルツの指摘） |
| P4-DS4-D-SIX-PAD | 統合担当 | A: 6 件の箱の左右の内側 14px を CSS に置かない（003 AC02 (4) のまま） | 〔統決〕2026-12-05 23:12（起草の子の案を採った）。組の幅は箱で時刻によらず一定で、画面は同じ（§1.3）。B（DS の `.fx-clock.is-time` の padding を CSS に置く）は token と CSS を 1 つずつ足す |
| P4-DS4-D-DATE-EMPTY | 統合担当 | A: 年月日が空のとき main.ts が `#clock-date` の子を全部外し、index.html:41 の `:empty` をそのまま効かせる | 〔統決〕2026-12-06 夜。箱が残ると :empty が効かず、時刻が中心から右へ寄る（003 の P4-DS3-D-DATE-HIDE）。index.html の :36〜:42 を変えない決まりと両立 |
| P4-DS4-D-DIGIT-DOM | 統合担当 | A: 箱の DOM は main.ts が作る。作り直すのは形が変わる時（起動・「時刻不明」との切り替え・時刻だけの形との切り替え）だけ。毎秒は字の違う箱の text node だけを書く（最大 6、年月日が変わる tick は最大 14） | 〔統決〕2026-12-06 夜。行の置き方は §4 の main.ts の行 |
| P4-DS4-D-TIME-COMPARE | 統合担当 | A: 時分の比べは `#clock-time` の子のうち `#clock-sec` を除いた子の字（字のある形では時分の箱 4 つとコロン、「時刻不明」の形では「時刻不明」）で行う。新しい状態は足さない | 〔統決〕2026-12-06 夜。`#clock-time` の textContent は秒の字も含む。「時刻不明」の形で箱だけを読むと空の字になり、毎秒描き直す |
| P4-DS4-D-NUMBERS | 統合担当 | A: 算術（239.77・212.34・470.11）と Mac の実測（239.75・212.25・470.00）を並べて書く。Pi は配送の (4) で測る | 〔統決〕2026-12-06 夜。§1.3 |
| P4-DS4-D-SIX-CONDITION | 統合担当 | A: 条件は spec r8 の字に合わせ、本契約は表示スケール 100% だけを条文にする。今の S0 では 6 件のときで、frame.ts:126 の条件は変えない。取消のカードの数え方は凍結しない | 〔統決〕2026-12-06 夜。spec:190・:214・:367〜:370・:815・:890。§1.3 の最後の行 |
| P4-DS4-D-TEST-ADD | 統合担当 | A: 事実の一覧の候補 1・2・4 を採り、既存の check に入れる（3・5・6 は採らない） | 〔統決〕2026-12-06 夜。§4 の手順 3 の (a)・(e2) と手順 6 |
| P4-DS4-D-TIME-ONLY-READ | 統合担当 | A: 毎秒の tick が時刻だけの形かは、最後に描いた frame の clock の矩形の幅が `LAYOUT.clock.sixW` と等しいかで読む | 〔統決〕2026-12-06 夜。決めるのは frame.ts の clockRect の 1 か所だけで、件数の 6 を main.ts に持たない。date が空かで読むと「時刻不明」から戻る tick で年月日が欠ける（§3 の場面 7） |
| P4-DS4-D-C1-STALE | 統合担当 | A: smoke の C1 の :219 と :220 の間に、点 (1830, 100) に中間の層の「緊急 0」があることの check を 1 つ足す（AC05・T05） | 〔統決〕2026-12-06 夜。バックログの「S0 の smoke の T04 が、右の列が上がっている間の切り抜きの古さを見逃す」（ヘルツ thread 01a2373e の P3） |

## 3. 毎秒の書き換えの場面（JST、Pi の画面、緊急地震速報 0 件、右の列に警報のカード 1 枚）

1. 06:58:29.780 に tick が起きる（前の tick が遅れて起きた形）。tick は最初に発火した自分の登録を破棄の表から外す。`Date.now()` を 1 回読み、`clockText(その値, false)` は { date: "2026/12/05", time: "06:58", sec: "29" }。書く前に #clock-date の字（箱と「/」を連ねた「2026/12/05」）と時分の字（時分の箱 4 つとコロンを連ねた「06:58」）と比べ、どちらも同じなので、時分と秒の箱のうち字の違う箱だけを書く（例: 前の字が「28」なら秒の 2 つ目の箱だけ。最大 6 つ）。screenFrame・shellSync・render・drawCards・drawStatus・clipMiddle と rAF は呼ばない。次の tick を 1000 − 780 + 20 = 240ms 後（06:58:30.020）に張る。
2. 06:59:00.020 の tick は time「06:59」。書く前の時分「06:58」と違うので、年月日・時分・秒を一緒に書き、`requestFrame()` を呼ぶ。次の rAF の render() が screenFrame を通してカード・状態の札と時計を今までどおり描く（分の境目の全体の描き直し、render() は 1 回）。
3. 06:59:12.500 に snapshot が届く。今までどおり `requestFrame()` → render() で、その時の Date.now() の字（秒「12」）を書く。次の tick（06:59:13.020）は年月日・時分が同じなので秒（と同じ時分）だけ。
4. 23:59:59.020 → 00:00:00.020 の tick: 時分「00:00」も年月日「2026/12/06」も違うので、その tick の中で 3 つを一緒に書く。次の rAF を待たずに年月日が翌日の字になり、そのうえで全体を描き直す。
5. 端末の休止・隠れたタブ: 12/05 07:10:12 の tick の後に止まり、12/06 07:10:40 に戻ったとき、戻った後の最初の tick は時分「07:10」が同じでも年月日が違うので、年月日を書いて全体を描き直す。間引きで callback が数秒遅れても、tick はその時の Date.now() から字を作るので、表示はその時の秒になる（前の秒に 1 を足さない）。rAF は隠れている間は走らず、requestFrame は 1 本のまま（frameRelease、main.ts:216〜:222。事実:80）。時計の字のために、可視性の listener と前の tick を覚える状態は足さない（D-THROTTLE。無受信の確かめは P4-SR-AC02 (3)）。Chromium の間引きの挙動そのものは確かめていない。
6. 時刻だけの形の間（今の S0 では 6 件。最後に描いた frame の clock の矩形の幅が `LAYOUT.clock.sixW`）: #clock-date は子を持たない（時刻だけの形へ切り替えた render が箱を全部外した。D-DATE-EMPTY）。tick は `clockText(その値, true)` で date を空にし、#clock-date の空の字と比べるので、年月日の違いでは描き直さない（時分の違いだけ）。frame が無い間（起動の最初の render の前）の tick は書かない。
7. 0 件で時刻が読めない間（frame の clock の date は空、time は「時刻不明」）から時刻が戻った tick: 時刻だけの形かは frame の clock の矩形の幅（0 件で 540、sixW と違う）で読むので `clockText(その値, false)` を作り、#clock-date の空の字と違うので、その tick の中で年月日の箱を作って書き、全体を描き直す。date が空かで決めると、この tick が年月日を書かず、次の rAF まで年月日が欠ける（rAF が止まっている間はずっと）。
8. 09/30 23:59:59.900 → 10/01 00:00:00.020 → 00:01:00.020: 年月日の「1」が 0 個から 2 個、時分の「1」が 0 個から 1 個になる。どの数字も 1ch の箱に入るので、年月日の組の幅と時分の先頭の箱の左端は動かない（箱の無い形では 3.89px・3.64px 動いていた、spec:881）。

- 数字の幅（D-DIGIT-SHIFT）: BIZ UDPGothic は tabular-nums が効かず、56px の「1」だけ 35.28px、ほかは 42.55px（事実:53）。箱の無い形では、28px の秒が「00」から「11」になると中身が約 7.28px 縮み、中央寄せのまま字の組が左右に約 3.6px 動いていた（事実:55 の算術）。数字を 1 字ずつ幅 1ch の箱に置くと、組の幅が時刻と日付によらず一定になり、中央寄せのまま組の位置も動かない（spec:880・:881）。「1」は 42.55px の箱に入り、56px で左右に約 3.6px ずつ空く（幅の事実 §1）。

## 4. 変える所（実装）と、変えない所

| file | 変えてよい所 | 変えない所 |
|---|---|---|
| reconstruction/src/display/screen/time.ts | :5（行の中でコメント 1 行に）、:44〜:48 の clockText（:33 より後なので行の数を変えてよい） | formatJst・formatJstTime・readJst・jst・isCalendar の式と字。:33（p4-shell-types.json:368 が引く）の字と番号。末尾の export の名前 |
| reconstruction/src/display/screen/frame.ts | :9・:126 の行の中 | p4-shell-types.json が引く :49・:52・:86・:104・:116・:120・:134。行を足さない |
| reconstruction/src/display/screen/main.ts | :10・:36（空行）を使う（:36 は `#clock-sec` を取る 1 行）。:194〜:197 の時計の字、:228〜:232 の armClock、数字の箱を作る・書く関数（:191 より後なので行を足してよい。D-DIGIT-DOM） | p4-shell-types.json が引く :61・:87・:90・:94・:162・:171・:191 の字と番号。:1〜:60 の行の数。smoke.mjs:54〜:57 が差し替える字（:61 の page、:66 の MARK_KEEP、:241 の press の reduceShell の呼び、末尾の `boot();`） |
| reconstruction/src/display/screen/tokens.ts | :11・:23・:24 の行の中 | p4-shell-types.json が引く :40・:41。行を足さない |
| reconstruction/src/display/screen/index.html | :53 の行の中。:42 の後に `.fx-clock-sec` と `.fx-d` の決まりとそれぞれのコメント（行を足してよい。screen の index.html を «» で引く契約の JSON は 0 本） | :36〜:42 の時計の決まり（`#clock-date:empty` を含む。年月日が空のときは main.ts が子を外して :41 を効かせる、D-DATE-EMPTY） |
| reconstruction/contracts/p4-display-shell.types.ts | :81 の行の中（ShellFrame の clock の形） | ほかの型。p4-shell-types.json と 002 の表が引く行の字と番号 |
| reconstruction/test/screen/frame.test.ts | :27・:91・:146・:152 の行の中と、:152 の後に T01 の 2 行（-8,640,000,000,000,001 の「時刻不明」と、年 0000〜9999 の境目の 4 つ） | p4-shell-types.json が引く :6・:17 の字と番号 |
| reconstruction/test/screen/layers.test.ts | :26・:28 の行の中 | ほかの行 |
| reconstruction/test/screen/screen-fixture.ts | :17 の行の中 | p4-shell-types.json が引く :6 |
| reconstruction/test/screen/smoke.mjs | 数える包み（:108〜:134）の setTimeout・clearTimeout の包みと Date.now の包み、:57 の後に render の patch 1 つ、:179 と :180 の間に T03 の (ii)(iii)、:180〜:182 の T10-c、:206、:219 と :220 の間に T05 の check 1 つ、:244・:247・:249・:250（:247 の check の前に手順 6）、(f) の press の check の後に T03 の (v)（:24 より後なので行を足してよい） | p4-shell-types.json が引く :24 より前。:54〜:57 の差し替えの字。ほかの check の期待 |

T03 の smoke の手順（実 Chrome。計器は試験の側だけで、製品は変えない）:

- 数えの決まり（2〜4 の `__renders` の増分を数える区間の始めと終わりに当てる）: 同じ evaluate の中で `__count().frames === 0`（smoke.mjs:132、予約された rAF が残っていない）を確かめてから、時計の字と `__renders` を一緒に取る。0 でなければ `until` で 2 秒まで待って取り直す。増分はその区間の始めと終わりに取った `__renders` の差。tick は時計を同期で書いてから rAF を予約するので、この隙で数えを取ると描き直しが別の区間に混ざる。

1. 計器: `:57` の後に `patch(/function render\(\) \{/, "function render() { window.__renders = (window.__renders ?? 0) + 1;")` を 1 つ足す（patch は字が当たらなければ throw する、smoke.mjs:50〜:52）。数える包み（:108〜:134）の setTimeout の包みで、最後に張った timer の待ちの ms と、それを今すぐ実行する関数（元の clearTimeout で外し、timers から消して callback を呼ぶ）を `window.__lastTimeout` に置く。clearTimeout の包みで、生きていない id を外す呼びを `window.__staleClears` に数える。Date.now を「`window.__now` が数ならその値、ほかは元の Date.now」の形に包む。同じ形で、main.js の clipMiddle・drawCards・drawStatus の入口と、写しの frame.js の screenFrame・shellSync、layout.js の reduceShell の入口で `window.__calls[名前]` を 1 足す patch を足す（写しの module だけ）。T10-b は listeners・timers・sources だけを比べるので答えは変わらない。
2. 実時間（:179 の T10-b の後）: `until` で `Date.now() % 60000` が 1000 以上 50000 未満になるのを待ち（15 秒まで、返り値を check に渡す）、数えの決まりで始めを取り、100ms ごとに 35 回、時分の字（AC03 (2) と同じ取り方: `#clock-time` の子のうち `#clock-sec` を除いた子の字）と `#clock-sec` の字を読み、数えの決まりで終わりを取る。1 つの check で、秒の字が 3 通り以上・時分の字が 1 通り・`__renders` の増分 0・`__count().timers` が 1。
3. 固定の時刻（(a) の前に数えの決まりで始めを取る。各段は `__now` を置いて `__lastTimeout` を実行し、数えの決まりでその段の終わり〔次の段の始め〕を取ってから字と増分を見る。固定の待ち時間は置かない。各段で `__count().timers` が 1）:
   - (a) 2026-12-05 06:58:29.780 JST → 年月日「2026/12/05」・時分「06:58」・秒「29」、新しい `__lastTimeout` の待ちが 240ms。同じ check で DOM の形（AC02 (1)）: `#clock-date` の子が箱 4 つ・「/」・箱 2 つ・「/」・箱 2 つ、`#clock-time` の子が箱 2 つ・「:」・箱 2 つ・`#clock-sec`、`#clock-sec` の子が箱 2 つ。各箱は class `fx-d` の span で子は数字 1 字の text node 1 つ、「/」「:」は text node（DOM を読むだけ。1 つの check）。
   - (b) 06:58:33.050（callback を 3 秒あまり遅らせた形）→ 秒「33」、時分「06:58」、`__renders` の増分 0。(a) の終わりの後に `#screen` へ MutationObserver（subtree・childList・attributes・characterData）を張り、(b) の終わりで集めて外す（callback は受けた記録を window の配列に足していき、終わりの evaluate で `takeRecords()` の分をその配列に合わせてから `disconnect()` する。evaluate の後の microtask で記録が callback へ渡ると observer の中の列は空になるので、`takeRecords()` だけでは 0 件になる）。集めた記録は秒の箱の text node の characterData だけで、数は値の変わった箱の数（29 → 33 で 2）と同じ、childList と attributes は 0。`__calls` の 6 つの増分も 0。
   - (c) 07:58:33.050（時分の末尾 2 桁が同じ）→ 時分「07:58」、`__renders` の増分 1。
   - (d) 2026-12-06 07:58:40.000（日付だけ違う）→ 年月日「2026/12/06」、`__renders` の増分 1。
   - (e) 2026-12-06 23:59:59.900 の後に 2026-12-07 00:00:00.020 → 実行した直後（同じ evaluate の中、rAF の前）に年月日「2026/12/07」・時分「00:00」・秒「00」を見て、その後に数えの決まりで終わりを取る。
   - (e2) 数字の「1」が入れ替わる段: 2026-09-30 23:59:59.900 → 2026-10-01 00:00:00.020 → 2026-10-01 00:01:00.020 を順に置いて実行する（各段は数えの決まりで終わりを取り、`__renders` の増分はどの段も 1）。各段の終わりの後に `probe`（smoke.mjs:99）で `#clock-date` の矩形の幅と `#clock-time` の先頭の箱の矩形の左端を、その時に出ている年月日・時分・秒の字と一緒に読み、3 つの段で字が置いた時刻の字と一致し、幅の差・左端の差がどちらも 0.5px 未満。tick の実行（`__lastTimeout`）は `evaluate` で行い、矩形の読みだけを `probe` に分ける（この区間は T10-c の数え〔:161〜:184〕の中で、`probe` を通さない矩形の読みは layout を読む API の呼びに数えられる。tick ごと `probe` に入れると、tick が layout を読んでも 0 回のまま通ってしまう）。
   - (e3) 「時刻不明」から戻る段: `__now` を JST 10000-01-01 00:00:00.000（epoch 253,402,268,400,000）に置いて実行し、`#clock-date` の子が 0・`#clock-time` の子が「時刻不明」の text node 1 つ。次に 2026-12-07 00:00:30.020 JST に置いて実行し、同じ evaluate の中（rAF の前）で年月日「2026/12/07」・時分「00:00」・秒「30」を見る（場面 7。0 件の時計は矩形の幅が 540 なので時刻だけの形と読まない）。`__renders` の増分はどちらの段も 1。
   - (e4) `__now` を −1,500 に置いて実行 → 新しい `__lastTimeout` の待ちが 520ms（AC03 (1) の余りのそろえ）。
   - (f) `__now` を消して実行 → 実時間の字に戻る（数えの決まりの待ちに「時計の年月日・時分が読んだ時の実時間の字と一致し、秒が 2 桁」を足して 2 秒まで待つ。戻した時の描き直しが済んでから T10-c へ進む。分の境目の描き直しと重なりうるので `__renders` の増分は見ない）。(b)〜(f)（(e2)〜(e4) を含む）を 1 つの check にする。
4. T10-c（:180〜:182）: 見る先を時分の字（手順 2 と同じ取り方）に改める。数えの決まりで始めの時分と `__renders` を取り、65 秒まで `until` で待つ条件を「時分が始めと違う・`__renders` の増分がちょうど 1・`__count().frames === 0`」の 3 つを同じ evaluate で見る形にする（分の境目で全体を 1 回描き直した）。1 つの check で見る。名前は「T10-c 分の変わり目で時分の字が変わり、全体を 1 回描き直す」。:183〜:184 の layout を読む API の呼びが 0 はそのまま（:161 の `__resetLayout` から測るので、60 回を超える毎秒の tick と分の境目と 3 の固定の時刻の tick を含む）。
5. smoke の最後（(f) の press の check の後）: `__staleClears` を 0 に戻し、window へ `pagehide` を dispatch して、`__count().timers` が 0・`__staleClears` が 0 を 1 つの check で見る。tick が発火した登録を外さずに張り直すと、破棄の表に発火済みの解除が毎秒 1 つ残り、teardown がその id を外しに行くので `__staleClears` が増える（AC03 (1)）。

T04・T05 の smoke の手順（D-TEST-ADD の候補 2、D-C1-STALE）:

6. 6 件の 2 つの時刻（:246 の 6 件の版が描かれた後、:247 の check の前。T10-c の数えの後なので数えには入らないが、矩形と計算した style は今の :247 と同じく `probe` で読む）: `__now` を 2026-12-06 23:59:59.500 JST に置いて `__lastTimeout` を実行し、`__count().frames === 0` を 2 秒まで待ってから `#clock-time` の先頭の箱の矩形の左端と `#clock-time` の矩形の幅を、その時に出ている時分・秒の字と一緒に読む。`__now` を 2026-12-06 11:11:11.500 に置いて同じく読む。`__now` を消して `__lastTimeout` を実行し、時計の時分が実時間の字に戻り frames が 0 になるまで 2 秒まで待つ（:251 の 45 の版の前に実時間へ戻す）。:247 の check に、読んだ字が「23:59」「59」と「11:11」「11」に一致し、2 つの時刻で左端の差が 0.5px 未満・幅がどちらも 268 以下を足す（中心の x の 1px 未満は実時間で読む今の照らしのまま）。
7. C1 の切り抜き（:219 と :220 の間）: 「T10-c1 右の列が上がっている間、下がった緊急地震速報のカードが押す点に見える」の check を 1 つ。`document.elementsFromPoint(1830, 100)` のどれかが `closest("#cards-middle .card")` で、そのカードの字が「緊急 0」で始まる。今の :219 は親の id だけを見るので、切り抜きが古くて点にカードが見えていなくても通る（バックログの項目、ヘルツ thread 01a2373e の P3）。

## 5. 費用

- 毎秒の tick は clockText（定数の計算）と、字の違う箱の text node の書き込み（最大 6 つ、年月日が変わる tick は最大 14）で、件数に依らない。比べる字は `#clock-date` の textContent と時分の箱 4 つとコロンの字で、読む要素の数も件数に依らない。箱を作り直すのは形が変わる時だけ（D-DIGIT-DOM）。毎秒の screenFrame・collect（CARD_SOURCES の全部を呼ぶ、frame.ts:18〜:29）と drawCards（全部のカードの className・left・top・width・height・zIndex を書く、main.ts:170〜:176）は起きない。
- 全体の描き直しの回数は今と同じ（分の境目・snapshot・押下・ページの切替）。timer は 1 本のまま。001 の P4-DS-RES-03（layout を読む API の呼び 0 回）は改めない。

## 6. 範囲の外（outOfScope）

| 物 | 本契約の後 | 受ける回 |
|---|---|---|
| 表示スケールの 100% のほかの段（DS-SCALE-01〜05、spec:722・:885・:886）。F が時計に重ならない段では左下に年月日つきのまま置くこと、縮めた後の置き場。DS-GAP-12 は r8 で解消（spec:865） | 表示スケール 100%（倍率 1.0）の (824, 960, 272, 80) | 受ける契約は未定 |
| 左の列の数え方の改め: 列の中だけで詰める形と右の列が 0 枚のときに列を移す形（DS-LAYOUT-28、spec:890）、取消のカードを左の列の 3 枚に数えるか、時計の上の件数の箱（DS-LAYOUT-31・DS-CSS-26） | 今の S0 の置き方（6 件のときだけ左の列が 3 枚）の上で条件を書く（D-SIX-CONDITION） | 列の置き方を改める契約（E0、計画:122 の見込み。〔起読〕） |
| 隠れたタブ・timer の間引きの扱い（visibilitychange など） | 何もしない | 条文にしない（D-THROTTLE） |
| DS の見本と tokens.json の古い字（`clock` の sample「23:15」、`space-2` の usage） | 変えない（repo の外） | DS の次の版 |
| R52 の予算の数と Pi の 72 時間の並走（計画 §4.4、PM の P4-DISPLAY-MEASURE-001） | 本契約は数える物を PM へ送らない | 計画のまま |
| 地図の震度の凡例（DS-MAP-34、docs/specs/reconstruction-display-design.md:840 «94cb275b3ad47398»。上 980・高さ 60・左右の列の間の中央）と 6 件の間の時刻だけの時計の重なり（凡例と残した震度分布の表示を今の案の置き場に置いた場面の実測で、横 102px・縦 60px。DS-OPEN-87、docs/specs/reconstruction-display-design.md:945 «6f01806534d2bb0d»。6 件の間に凡例を出すかは未決） | 6 件が出た時点では凡例は無い〔起読〕: 緊急地震速報の予測震度の塗りには凡例を出さず（DS-MAP-04、docs/specs/reconstruction-display-design.md:242 «230c53de0f6f3d3c»。作者の裁定 2026-12-05 20:27 の問い 2 の ★）、緊急地震速報が来たときは分布と凡例を消す（DS-MAP-36、docs/specs/reconstruction-display-design.md:842 «06fc5eba222cc551»）。6 件の間に今日の地震のカードを押して分布を出す場面は残る | 凡例の置き場は地図（M0）の契約 |
| 時計未確認（P3-CK）の扱い | 画面の時計の字はブラウザの時計のまま（001 AC09 (4)） | P3-CK-D-UNVERIFIED-EEW（host 側の EEW の扱い）は計画:122 の E0 |

## 7. ほかの契約・計画の字で、改める所（配送で統合担当が行の中に書き足す）

### 7.1 改める（今の規則として書いている字）

| file | 行 | 改める字 |
|---|---|---|
| reconstruction/contracts/p4-display-shell.json | :311（publicFunctions の clockText(epochMs)） | 「clockText(epochMs, timeOnly) は { date, time, sec }（P4-DISPLAY-SHELL-004）」を書き足す |
| 同上 | :464（AC04 の (1) の clockText の値、(3) の 6 件。r7 の句つき） | (1) に「clockText の sec 28、space の s2 8（P4-DISPLAY-SHELL-004）」、(3) の 003 の括弧に「P4-DISPLAY-SHELL-004 で (824, 960, 272, 80)、字は時分と秒」 |
| 同上 | :590（AC09 (4)。r7 の句つき） | 「P4-DISPLAY-SHELL-004 で、clockText(epochMs, timeOnly) が { date:「YYYY/MM/DD」（timeOnly なら空）, time:「HH:MM」, sec:「SS」 } を返す形に改めた。曜日は出さない（作者の裁定 2026-12-05 17:25）」 |
| 同上 | :617（AC11 (5)。r7 の句つき） | 「P4-DISPLAY-SHELL-004 で、毎秒 時計の字だけを書き替え、年月日か時分が変わる tick で全体を描き直す形に改めた（timer 1 本のまま）」 |
| 同上 | :735（T06 (l)） | 003 の括弧に「P4-DISPLAY-SHELL-004 で (824, 960, 272, 80)、date「」・time「21:34」・sec「00」」 |
| 同上 | :743（T07） | 「clockText の曜日と 0 埋め」に「P4-DISPLAY-SHELL-004 で年月日・時分・秒の 0 埋め」 |
| 同上 | :774（T10 の (c)） | 「時計の更新は P4-DISPLAY-SHELL-004 で毎秒」 |
| reconstruction/contracts/p4-display-shell-tables.md | :35（§1.1 の間 space の一覧） | 「s2 8（P4-DISPLAY-SHELL-004、DS の space-2、時計の秒の左の間）」を足す |
| 同上 | :112（「main.ts は ShellFrame だけを描く」） | 「毎秒の tick の時計の字は time.ts の clockText の値を描く（P4-DISPLAY-SHELL-004 の AC03 (7)）」を足す |
| reconstruction/contracts/p4-display-shell-tables.md | :37（§1.1 の時計の字。r7 の句つき） | 「sec 28・space の s2 8（P4-DISPLAY-SHELL-004、spec:826）」 |
| 同上 | :59（§1.2 の clockRect。r7 の句つき） | 「P4-DISPLAY-SHELL-004 で (824, 960, 272, 80)」 |
| 同上 | :107（§2.4 の時計） | 「P4-DISPLAY-SHELL-004 で clockText(nowMs, 6 件か) の { date, time, sec }」 |
| 同上 | :118（clockText の字。r7 の句つき） | AC09 (4) と同じ |
| 同上 | :127（時計の timer） | AC11 (5) と同じ |
| reconstruction/contracts/p4-display-shell-003.json | :217（AC02 の (1)(2)(3)。r7 の句つき） | 「P4-DISPLAY-SHELL-004 で (824, 960, 272, 80)、字は clockText(nowMs, true) の時分と秒、DOM は時分・秒の数字を 1 字ずつ .fx-d の箱に置き、年月日が空のとき #clock-date は子を持たない」 |
| 同上 | :41（P4-DS3-D-CLOCK-TEXT の status） | 「P4-DISPLAY-SHELL-004 で改まった（clockText に時刻だけの引数を足す形。003 の B の形）」 |
| 同上 | :261（T02 の behavior） | 「P4-DISPLAY-SHELL-004 で 824・272 と、時分の箱 4 つ・コロン・秒の span（中に箱 2 つ）と #clock-date の子が 0 の照らしに改めた」 |
| 同上 | :172（publicFunctions の「clockRect … 6 件で (853, 960, 214, 80)」と screenFrame の「6 件の時計の字」） | 「P4-DISPLAY-SHELL-004 で 6 件は (824, 960, 272, 80)、時計の字は { date, time, sec }」 |
| reconstruction/contracts/p4-order-plan.md | :134（6 件の時計） | 「P4-DISPLAY-SHELL-004 で幅 272px（x 824〜1096）・時分と秒に改めた」 |

- 計画:114（S0 の行）は本契約の起草で 004 の 1 句を書き足した（この変更）。001 の JSON :466・:546・:564 と 001 の表 :4・:471 の «» を新しい anchor に付け直し、001 の JSON の sha256 を取り直した。配送で実装の commit を書き足すときも同じ 5 本を付け直す。
- 当てない所: 001 の JSON :575（AC08 (2)）は p4-shell-types.json:332 が引くので、書き足しを当てない（003 と同じ）。毎秒の時計の字の例外は本契約の AC03 (7) に置き、同じ字を 001 の表 :112 に書き足す。
- spec r7 が足し、spec r8 が「r7・r8 で改め」に改めた句「この値は spec r6 の行の写し。r7・r8 で改め、P4-DISPLAY-SHELL-004 で受ける」（git grep で 23 か所、910780e5 で数え直した。場所は r7 の時と同じ）の振り分け。r8 が別に足した「この値は spec r7 の行の写し。r8 で改め、P4-EEW-DISPLAY-001 で受ける」（001 の JSON・表、P4-DISPLAY-WIRE-001 の JSON・表）は時計の行ではなく、本契約で受けない。「改める」の 7 か所は上の表の「r7 の句つき」の行（001 の JSON :464・:590・:617、001 の表 :37・:59・:118、003 の JSON :217）と、配送で句を「P4-DISPLAY-SHELL-004 で受けた」に替える。残りは次の 2 つに分け、句はそのまま残す。
  - 今も成り立つ: 001 の表 :31（時計 540×80・左 40・上 960 は r7 でも同じ。句は引いた spec:174・:190・:368 の曜日と秒の字が変わったため）、001 の JSON :638（AC13。(2) 824〜1096 は緊急地震速報の場所と重ならない〔起読〕、(3) 時計の CSS を index.html に置く決まりは秒の決まりにも当たる）。
  - 記録として直さない: 002 の JSON :369（P4-DS2-AC07 の範囲の外の記録。#13・#14 は 003 で改めたと既に書く）・:380（P4-DS2-AC08 (1) の 002 の時の配置の記録）、003 の JSON :62（Q-DS3-SOURCE-CHECKS の (c)。003 の起草の時の確かめ）・:239（P4-DS3-AC04 (3)(4)。003 の実装の範囲の決まりで、004 は自分の範囲を allowedPaths に書く）、003 の表 :71〜:79（§1.3。003 の起草の時の 6 件の数の確かめ）・:253（§7.2 の 8。003 の配送の手順）。
- 003 の JSON :116（objective の (2)「(853, 960, 214, 80)」）は記録として直さない（003 が何を変えたかの目的の字。今の数は AC02 と publicFunctions :172 に書き足す）。
- 記録として直さない物: p4-shell-types.json :51・:252・:366・:428 と p4-shell-types-tables.md :78・:117・:118・:123・:153（P4-SHELL-TYPES-001 が clockText を time.ts へ移したときの記録。「字は変えない」はその時の決め）、002 の JSON :285・:380 と 002 の表 :176・:254（002 の範囲の外の記録で、003 で改めたと書いてある）、003 の表 :20・:127・:155・:156・:177（003 の設計の記録）、p4-shell-types.json の P4-ST-AC05（formatJst・formatJstTime の読めない値の確かめは今の jst のまま。-8,640,000,000,000,001 は足した後に字になるが、本契約は clockText だけを直す。年 10000 以上の値で年が 5 字になるのも formatJst・formatJstTime は同じで、本契約は clockText の年の範囲だけを直す。残存リスク）。
- 今も成り立つ物: 001 の JSON :375（P4-DS-RES-03 の scope「時計の更新」）・:638（上の振り分け。824〜1096 は左の列 x 40〜580・ずれた左の列 x 136〜676・ずれた右の列 x 1244〜1784 と重ならない〔起読〕）・:652（AC14 の「時計の字」）、001 の表 :31・:365・:395・:429、003 の JSON の P4-DS3-D-DATE-HIDE（年月日が空のときの決まりは本契約でも使う。数字の箱を置くと :empty は #clock-date が子を持たないときだけ効くので、本契約の D-DATE-EMPTY で main.ts が子を外す）。

### 7.2 spec の字

- 改めない。spec r8（910780e5）は時計の行（:151・:174・:190・:214・:367〜:373・:392・:410・:815・:826・:854・:859・:865）を DS 版 51 の字に改め、数字の箱を §18 の DS-CLOCK-10・11（:880・:881）と DS-CSS-25（:926）に、条件の読み替えを DS-LAYOUT-28（:890）に足した（§1.1）。本契約の «» は r8 の行で全部取り直した。
- spec r8 の §0 は、版 51 の後の作者の裁定（2026-12-06 16:00:49・18:28:59・18:49:18）を書いていない。本契約もそれを引かない。

### 7.3 «» の付け直し（実装と配送）

| 引かれる file | 引く契約の行 | 本契約の実装でずれるか | 本数 |
|---|---|---|---|
| time.ts :33 | p4-shell-types.json:368 | ずれない（:5 を行の中で置き換える） | 0 |
| main.ts :61・:87・:90・:94・:162・:171・:191 | p4-shell-types.json の 7 本 | ずれない（:10・:36 の空行を使い、行を足すのは :191 より後） | 0 |
| frame.ts :49・:52・:86・:104・:116・:120・:134 | p4-shell-types.json の 7 本、002 の表 :61 | ずれない（:9・:126 の行の中） | 0 |
| tokens.ts :40・:41 | p4-shell-types.json の 2 本 | ずれない | 0 |
| types.ts :12・:15・:25・:44・:51・:67・:72・:74・:77・:83 | p4-shell-types.json・002 の表 | ずれない（:81 の行の中） | 0 |
| frame.test.ts :6・:17、screen-fixture.ts :6、smoke.mjs :24 | p4-shell-types.json | ずれない | 0 |
| main.ts :197、time.ts :38、index.html :36・:39、smoke.mjs :208〜:224、frame.test.ts :91、layers.test.ts :28 ほか | 003 の表（checker は md を照らさない） | 字か番号が変わる。003 の表の冒頭のとおり 86e242ba の行の記録として読み、付け直さない | 0 |
| smoke.mjs :211 | p4-persona-walk-tools3.json の AC01 の evidenceRefs（:258。check-contract が照らす） | ずれる（:57 の後・:108〜:134・:179 と :180 の間に行を足すので、字は変わらず番号が下がる）。実装の木の check-contract はこの 1 本だけ FAIL する見込みで、統合担当が配送で手で付け直す（reanchor-target.py は p3 の smoke.mjs に当たる）。発注前点検（2026-12-09、main 4ebc5cfb の木）で足した行 | 1 |
| 計画 :114 | 001 の JSON :466・:546・:564、001 の表 :4・:471 | 本契約の起草で字が変わった（r5 で付け直し済み）。r6 で句を「時計の改訂 `P4-DISPLAY-SHELL-004`〔秒つき・曜日なし・6 件の箱 272px・数字を 1 字ずつ同じ幅の箱に置く形〕は 2026-12-05 に起草、2026-12-06 に改めた」に改めたので、統合担当がもう一度付け直す（統合担当の決め 2026-12-06 夜の 8）。配送の書き足しでもう一度 | 5 |

- 実装で行がずれる形を選んだ場合は、p4-shell-types.json の該当の «» を統合担当が手で付け直す。reanchor-target.py は basename で引きを探すので、別の dir の time.ts・main.ts・index.html・smoke.mjs を引く p3 の契約の行に当たって止まる。
- 本契約の JSON は src と試験の行を «» で引かない（実装で字か番号が変わり、checker が実装の木で落ちるため。003 と同じ）。

## 8. 足す仕組み・消す仕組みと、無いと何が壊れるか

| 足す物 | 無いと何が壊れるか |
|---|---|
| clockText の timeOnly の引数と、足す前の値の Date の範囲の確かめ | 毎秒の tick と 6 件の frame が年月日なしの字を作れない（frame.ts が字を切ると決め打ちに戻る） |
| `#clock-sec` の span と `.fx-clock-sec` の決まり | 秒が 56px の時分と同じ大きさで出るか、コロンなしの形にならない |
| 数字の箱（main.ts が作り、形が変わる時だけ作り直し、毎秒は字の違う箱の text node だけを書く）と `.fx-d` の決まり（inline-block・幅 1ch・字は中央） | 数字の幅の違い（56px の「1」は 35.28px、ほかは 42.55px）で、秒が変わるたびと日付の変わり目に字の組が左右に動く（作者の裁定 2026-12-06 05:34・06:17 の形にならない）。`#clock-time` の textContent に書くと秒の span が消える |
| tokens の `space.s2`・`clockText.sec` | index.html に 8px・28px を直に書けない（静的検査） |
| smoke の差し替えの `__renders`・`__calls`、包みの `__lastTimeout`・`__staleClears`・`__now`、(b) の MutationObserver（試験の側だけ） | 毎秒の tick が render せず、計算と描画の関数も呼ばず、値の変わった箱の text node だけを書くこと、張り直しの待ちの ms、遅れた callback の秒、日付だけ違う tick、発火済みの登録の残りを観測できない |

| 消す物 | 消さないと何が残るか |
|---|---|
| time.ts の WEEKDAYS（行の中で置き換え） | 使われない定数 |
| frame.ts の formatJstTime の import | 使われない import |
| main.ts:197 の slice | 字の末尾 5 字を時分と決め打ちする形 |

- 足さない物: 毎秒の tick のための新しい状態（年月日・時分の比べは今の DOM の箱の字で行い〔D-TIME-COMPARE〕、時刻だけの形かは最後に描いた frame の clock の矩形の幅で読む〔D-TIME-ONLY-READ〕）、箱の形を覚える状態（形は今の DOM の字の数字を同じ字に置き換えて比べる）、製品の側の計器、visibilitychange の listener、2 本目の timer、秒の 28px の token の別名、`.fx-d` の幅の token（1ch は字の大きさに従う）、DS の `.fx-clock.is-time` の padding（D-SIX-PAD）。

## 9. 読んだ範囲と、読んでいないので書かなかった所

- 読んだ（r1 で足した物: spec :242・:840・:842、001 の表 :35・:112、003 の JSON :116・:172・:239・:62、002 の JSON :369、003 の表 :71〜:79・:253、r7 の句の 23 か所の前後）: 事実集めの全文、spec r7 の時計の行（§1.1）、screen/ の time.ts・tokens.ts・main.ts・index.html の全部、frame.ts の :1〜:36・:60〜:75・:110〜:134、layout.ts の :1〜:40、types.ts の :70〜:87、test/screen/ の static.test.ts の :1〜:45・smoke.mjs の :1〜:20・:48〜:58・:100〜:280・frame.test.ts の :14〜:17・:84〜:91・:138〜:153 と時計の行・layers.test.ts の時計の行、001 の JSON の時計の行（:311・:365〜:375・:464・:575・:590・:617・:638・:652・:735・:743・:774）と表の時計の行、003 の JSON と表の構成と時計の行、p4-shell-types.json の P4-ST-AC05、計画 :71・:114・:122・:134・:153・:329（§4.4 の見出し）、check-contract.mjs、check-manifest.mjs の citedLine、reanchor-target.py、DS 版 47 の Clock/preview.html と bundle.css の時計の行。
- r6 で読んだ: 数字の幅の事実集め（clock-digit-b-facts.md）と改める所の一覧（prep-1206/clock-004-fixlist.md、repo の外）の全文、spec r8 の :147・:151・:174・:190・:214・:242・:367〜:373・:392・:410・:569・:722・:815・:826・:840・:842・:854・:859・:865・§18 の時計と表示スケールと列の行（:875・:878〜:893・:917・:926・:927・:945・:946・:953）と §0 の :16、8ccf2795 の spec と r8 の時計の行の差、DS 版 51 の Clock/README.md・preview.html と bundle.css:86〜:92・:130〜:134・:172〜:186、screen/ の index.html:30〜:57・main.ts:1〜:70・:185〜:245・frame.ts:28〜:36・:70〜:76・:100〜:134・layout.ts:20〜:40、static.test.ts:28〜:39、smoke.mjs:95〜:135・:155〜:260、p0-contracts の testMapping の型（:2876〜:2884）、git grep の 23 か所の句と P4-EEW-DISPLAY-001 の句の場所。
- r6 で足して読んだ: frame.ts:12〜:27 の collect と smoke.mjs:20〜:58 の試験用のカードの登録。smoke の source は nowMs を見ないので、T04 の手順 6 で `__now` を替えても 6 件のカードは置かれたまま（時計は下の中央のまま）。
- ShellFrame の clock と clockText を使う所: reconstruction/src・test で ShellFrame の型か screen の time・frame を import する 12 file を grep し、frame.ts:9・:126、main.ts:194、time.ts:44・:50、frame.test.ts:6・:27・:91・:152、screen-fixture.ts:17 だけだった（allowedPaths の外に当たりは無い）。
- 書かなかった所: Chromium の隠れたタブでの timer の間引きの挙動、Pi の kiosk での毎秒の書き換えの負荷（事実:181 が確かめていない所に挙げる）、2026-12-04 18:55 の問い 4 の原文（DS-GAP-12 が「写っていない」と書く）、凡例と 6 件の時計が重なる記録のある確かめのページ（§6 はレビューの字から書いた）。どれも条文にしていない。
