# AGENTS.md

dmdata.jp の地震・津波・EEW・火山・気象電文を受信して表示する TypeScript CLI。

## 実行環境

- Node 20 / 22 / 24 のいずれか（vitest 4 が Node 20 以上を要求する）
- 依存関係の準備は `npm ci --ignore-scripts`（lockfile どおりに入れる。`package.json` / `package-lock.json` は変更しない）

## ビルド・テスト

- `npm run build` — TypeScript コンパイル → dist/
- `npm test` — vitest でテスト実行（test/setup.ts で node-notifier をグローバルモック済み）
- `npm run test:shuffle` — ファイル・it の実行順をシャッフルして実行。**永続化・共有状態・module スコープの変数を触ったときは必ず通す**。2026-07-25 に、デフォルト順では緑なのに順序を変えると落ちるテストが実在した（`vi.hoisted()` の一方向カウンタをファイル内の複数 it が共有していた）。「テストが緑」と「テストが常に緑」は別物
- 揺れる試験（flaky） — 落ちたら再実行の前に、失敗した試験の名前を控える。時間切れは、上限を延ばす前に通った回の所要時間と並べ、落ちた回が待ちの上限ちょうどなら、遅さではなく「待っている事柄が来ていない」を疑う。後片づけの失敗（ENOTEMPTY など）は、試験が待っていない非同期の書き込みを探す。retry・maxRetries・上限の延長で黙らせない
- `npm run typecheck:test` — `test/` 配下の型検査（段階導入中。範囲と次段の手順は `tsconfig.test.json` 冒頭コメント）
- reconstruction ゲート — 新築 P1/P2 は root の build/test に含まれず、専用ゲートで回す。`./node_modules/.bin/tsc --project reconstruction/tsconfig.json`（src と契約の型検査＋`reconstruction/dist/` の生成。テストがこの dist を require するので vitest より先に走らせる）→ `./node_modules/.bin/tsc --project reconstruction/tsconfig.test.json`（`reconstruction/test/` を含めた型検査、noEmit）→ `./node_modules/.bin/tsc --project reconstruction/src/display/chrome-eew/tsconfig.json`（`reconstruction/dist/chrome-eew/` の生成。C6 の runner が import する）→ `./node_modules/.bin/tsc --project reconstruction/src/display/screen/tsconfig.json`（`reconstruction/dist/screen/` の生成。host の試験が /display/main.js を読む）→ `./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts`。checker は `node reconstruction/tools/corpus/check-manifest.mjs`・`node reconstruction/tools/corpus/check-sequences.mjs`・`node reconstruction/contracts/check-contract.mjs` の 3 本。画面のコードか、画面へ送る中身（view-projector・display-wire・http-sse）を変えた配送では、統合担当が BIZ UDPゴシックの置き場を `FLEQ_SMOKE_FONT_DIR` で渡して画面の smoke（`node reconstruction/test/screen/smoke.mjs`）を流し、地図の smoke（`node reconstruction/test/map/smoke.mjs`）も、同じ `FLEQ_SMOKE_FONT_DIR` を渡して流す。子は流さない。配送の前のゲートでは `./node_modules/.bin/vitest run --config reconstruction/vitest.config.ts --maxWorkers=2 --sequence.shuffle` も流す（永続化・共有状態・module スコープの変数を触ったときは必ず）。契約の requiredCommands は、この項と `git diff --check` を 1 行で指し、足すのはその契約だけの命令・見込みの失敗・誰がどこで流すかだけにする

## コーディング規約

- import は近傍ファイルの既存スタイルに合わせる（logger/theme 等は namespace import が多い）
- null チェックは `== null` を使う（`=== null || === undefined` ではなく）
- `any` 禁止（strict TypeScript）
- 新しい電文対応は parser → router → formatter → notifier → test の順で追加する。電文処理を触るときは `.claude/rules/message-pipeline.md` も読むこと
- 最小実装: 仕組み（型・層・抽象・設定・helper）を 1 つ足す前に「無いと何が壊れるか」を 1 行で示す。実装が 1 つしかない interface、製品が 1 つの factory、変わらない値の設定化、将来のための拡張点・scaffolding は作らない。既存の helper・型・パターンがあれば再利用する
- 受信経路の計算量: 受信・選択・結果照合 1 回の処理（hot path）で、全件×全件の走査や state・intent 全体の直列化（`JSON.stringify` での byte 計量・変更検出を含む）をしない。容量は subject や要素ごとの加算で数える。上限のある稀な一括処理（大量失効など）だけ O(N²) を許容し、その上限が保持件数と復元境界の両方で本当に効くことを確かめて、上限と計測値を契約に書く。2026-09-23、条文ごとに正しい latch 掃除が受信ごとの O(n²) になり、容量付近の受信 1 回が約 25 倍に後退した
- 最小テスト: テストは受入条件・契約の境界・実際に起きた不具合の再発防止・corpus 履歴（fixture→期待状態）に限る。実装の内部構造を写すテスト、同じ分岐の言い換え、fixture の焼き直し、private 関数ごとの suite は作らない。1 つの振る舞いに 1 テスト。既存テストの期待値を変える必要があるときは、変更前に理由を報告する
- コメント: 書くのは「なぜ」と、コードから読めない約束だけにする（処理の言い換えは書かない）。型の言い換え・順序に頼る処理・並行性の前提・意図して残した近道（上限や O(n²)）には理由を 1 行添える。根拠は契約や spec の ID で書き、行番号は書かない（行はずれる）。言語は日本語にする（識別子とログの reason は英語のまま）。既存のコメントは、触った関数の中だけ合わせる
- 外部データと保存データの読み戻し: 確かめた値を項目ごとに組み立てて返す。確かめた後に全体を `as` で言い換えない（型に項目を足したとき、確かめの足し忘れをコンパイラが止められない）。既存の言い換えは、触った関数の中だけ直す（2026-10-06、担い手別の調査で codec の `as` が多かった）

## 作業開始時の確認

- `git rev-parse HEAD` が作業契約の base_oid と一致すること
- `git status --porcelain` が空であること
- どちらかを満たさない場合は作業せず中止して報告する（fetch や reset で直そうとしない）

## 完了条件（タスク種別ごと）

- **コード実装**: `npm run build` と `npm test` の両方が成功していること。テストを実行せずに「完了」と報告しない。委譲を受けた側は、変えた所に関わる test file だけを名指して手元で 1 回回す（`--maxWorkers=2`）。`npm run build`・`npm test` の全体・`test:shuffle`・reconstruction ゲート・fuzz・測定は手元で回さず、要るものの名前と形を「未実行の検証」に書いて返す（統合担当が Mac mini で回し、両方の成功を確かめて完了とする。作業契約が Mac mini での実行まで頼んでいるときは、そこで回す）。追加・変更した各テストについて「受入条件／契約境界／実不具合／corpus 履歴」のどれに対応するかを 1 行で書く（どれにも当たらないテストは削る）
- **文書・設定のみの変更**: 該当する検証があれば実行、なければ N/A と明記する
- **read-only レビュー**: build は実行しない。レビュー依頼で指定された検査のみ行う
- 依存取得失敗などで検証を実行できない場合は、成功扱いにせず **blocked** と明記し、現状の成果物と理由を返す
- 依頼された範囲外のファイルを変更しない。範囲外の問題を見つけたら変更せず報告する

## 成果物の返し方（実装タスク）

- allowed_paths に限定した `git diff --binary --no-ext-diff` の patch
- 変更ファイル一覧
- 実行したコマンドと結果（build / test の成否）
- 未実行の検証とその理由、残存リスク

## git 操作

許可（読み取りのみ）:

- `git status --porcelain` / `git rev-parse HEAD`
- `git diff`（allowed_paths に限定）/ `git diff --check`
- 必要最小限の `git show` / `git ls-files`

上記以外の git 操作は禁止。特に commit / push / fetch / merge / rebase / cherry-pick / reset / branch / tag / add / restore / switch / stash / clean / worktree / config は実行しない。履歴操作と統合は統合担当が行う。

## 探索範囲

- この checkout の作業ディレクトリ内のみを読む
- 親ディレクトリ、他の checkout、ユーザープロファイル、global git config、認証情報は対象外
