# FlEq 全面再構成 P0 spec — 契約・境界・route 対応表・oracle・機能採否表

版: v4（ChatGPT Pro 独立レビュー IR01〜IR15 反映、ご主人裁定 IR05=A・IR11=A） / 2026-09-12  
対象 checkout: 使い捨て clone（public main、`8e0b785`）  
基準版: ご主人提示の main `8e0b785`。git による照合は行っていない。

## 0. 判断分岐・読み方・用語集

### 0.1 判断分岐の表

「裁定済み」は実装の前提だ。「保留」の A は推奨案であり、採用済みとは扱わない。Q5-a・Q5-b は P4 着手前に裁定する。Q7 は 2026-09-14 に裁定済み（§11）。

| ID | 状態 | 選択肢（採用案・推奨案を先頭） | 理由 |
|---|---|---|---|
| J1 新築の置き場 | **裁定済み：A** | **A：同 repo の `reconstruction/`** ／ B：別 repo | 資材・fixtures と検証経路を共有し、公開 main と personal の境界は配線・配送対象で守る。 |
| J2 v3.5.0 の公開順 | **裁定済み：B** | **B：再構成より先に v3.5.0 を公開する** ／ A：再構成と独立に保留する | 不安定な最新版へ対症療法のパッチを重ねている現状に、先に区切りを付ける。 |
| J3 実装費の配分 | **裁定済み：A** | **A：P1 の実装・レビュー・配送 1 サイクルのトークン実費を採り、以後を段階ごとに配分する** ／ B：全フェーズを先に一括配分する | 実測した単位費用と手戻りを、次の発注量へ反映できる。 |
| Q5-a 必須掲載と器の割当 | **保留：A 推奨** | **A：§8.5 の「通常・見出し・伸縮・テロップ」の割当表を製品要件にする** ／ B：割当・常設対象を変更して再検証する | 高さを情報種別に合わせ、多発令時も概要を同時に見渡せるようにする。 |
| Q5-b あふれ時の巡回時間 | **保留：A 推奨** → 2026-11-27 に 1 ページ 12 秒を作者が裁定した（17:06「Qは1ページあたり12秒」）。一巡の上限は置かず、一巡はページ数 × 12 秒と読む（統合担当の読み。表示設計 spec r5 の DS-PAGE-18・19） | **A：器でも収まらない場合だけページ送りを使い、全対象の一巡を最長 60 秒にする** ／ B：最長 120 秒に緩和する | ページ送りは保険とし、普段の表示に周期フォーカスを持ち込まない。 |
| Q7 機能採否 | **裁定済み（2026-09-14、§11）** | 各機能について **A：互換必須** ／ B：廃止可 | §11 の各行に記入済み（空欄なし）。`--test` は互換必須。training／test の電文で音を鳴らさないことは別に R28＝A（2026-09-23）で決まった（§5.1）。使用実績の推測や既定値だけで廃止しない。 |

J1〜J3、津波 T1〜T3・片側への集約、見出し帯 48px、snapshot 超過時の分野別縮退、EEW＋大津波警報の残り高さ利用、あふれ時のページ送りとクリック可能なドットは裁定済み（agenda-v2 §11.1・§10.2・§11.2）。Q5-a の全種別への器割当、Q5-b の自動送り一巡上限（推奨 60 秒）は保留。Q7 は 2026-09-14 に裁定済み（§11）。手動ページ選択後の自動送り調停は §8.5.5 の仕様案とする。（§16 で改定）

### 0.2 読み方

ご主人が先に見る箇所は、上の判断表、§4 の保存単位、§5 の保存障害、§8 の画面、§11 の機能採否表だ。本文と契約を読む前に §16 の変更一覧と未定事項を確かめる。（§16 で改定）

新築は、届いた電文を整理する係を一人にする。電文を読む部品、地図を描く部品、音を出す部品は分けるが、それぞれが勝手に「現在の警報一覧」を持つことはさせない。

保存は、関連する記録を同じ引き出しに入れる形だ。例えば「この警報は取り消された」という記録と、その警報の現在状態は同じ引き出しに置く。別々に保存して片方だけ新しくなることを防ぐ。一方、地震の更新のために全国の気象警報を全部書き直す必要はない。

保存装置が故障しても、届いた最新情報の表示は続ける。ただし、画面に「未保存」と出す。その間に電源が切れれば、最後に保存できた地点までの記録しか残らない。取消を失った可能性もあるため、再起動後の古い写しを、確認済みの現在情報として無言で表示しない。

地図は「どこで、どれほど広く」を受け持つ。カードは「何が、どれくらい、いつまで」を受け持つ。カードがページ送りされても、有効な区域は地図から消えない。

争点から結論までの見取り図は次のとおりだ。

| 争点 | この spec の結論 | 詳細 |
|---|---|---|
| 部品を23個にするか45個にするか | 実装契約は細かく分け、状態更新と保存の持ち主は増やさない | §3 |
| 複数ファイルを同時に保存する仕組みが必要か | 横断する意味状態を同じ保存単位へまとめる。確認した route では不要 | §4 |
| 保存に失敗したら更新を止めるか | 最新表示を続け、「未保存」と失いうる範囲を示す | §5 |
| 通知を再送するか | 期限内の通知予定を保存して再試行する。同じ通知を二重には鳴らさない（§16 で改定） | §6 |
| worker は1本で足りるか | 1本で始め、大型 XML 直後の EEW 実表示で判定する | §7 |
| カードをどう詰めるか | 全面地図の上の層に不透明な左右列を重ね（表示設計 spec の DS-MAP-22）、通常・見出し・伸縮・テロップの器を使う。収まらない対象はページ送りし、クリック可能なドットでページを選ぶ | §8.5・§8.7 |
| 新築の正しさを何と比較するか | 裁定済み仕様と根拠付き期待値を先に置き、旧築は比較材料にする | §9 |
| いつ旧築を止めるか | personal を含む検収と切替を終え、戻せることを確認した後 | §10・§13 |
| どの情報を大きく見るか | 時間で勝手に巡回しない。ホバーは「指す」、クリックは「開く」。受信した情報だけは自動で開き、初期値 6 秒で概要へ戻る。 | §8.6 |
| 地図をどう見るか | 全体図は都道府県、拡大すると市区町村の **2 層地図**だ。選んだ **フォーカス県**を浮き立たせ、拡大中はドラッグで移動できる。 | §8.8 |
| カードが増えたらどうするか | 発令中の情報だけを載せ、情報種別に応じた高さの「器」に入れる。詳細は隣のカードを押し動かさず、その場に重ねる。 | §8.5〜§8.6 |
| 届いた場所をどう伝えるか | 受信演出とホバーで区域・カードを対応付け、引き出し線は最大 1 本。camera は手動操作と津波の全体図固定を尊重する。津波の左列大カード・大津波だけの点滅は裁定済み。避難を呼びかける文言は出さない（§16 で改定）（→ 点滅は表示設計 spec §38 で改めた。3 つの区分とも 3 秒点いて 0.5 秒消える） | §8.6〜§8.8 |

### 0.3 用語集

| 用語 | この spec での意味 |
|---|---|
| engine | 電文を受信し、内容を解釈し、状態を更新する側 |
| display | engine の結果をブラウザで地図・カードとして見せる側 |
| route | 電文の配送先分類。郵便物を仕分ける宛先に相当する |
| 意味モジュール | 地震、津波、気象など、それぞれの電文の規則を扱う部品 |
| family | 新旧判定や取消規則を共通にする電文系列 |
| subject | 更新・取消の対象を識別する鍵。EventID、官署と電文種別、火山コードなど |
| revision | 種類ごとに気象庁の資料が書く発表時刻（記述の無い種類と同じ時刻の並びは Control/DateTime）から判断する報の版。報番号は新旧の判定に使わない（§16 で改定） |
| gate | 重複、古い報、取消対象の不一致などを判定する処理 |
| watermark | 「ここまでの報を判断した」という記録 |
| tombstone | 取消・終了を覚えておく記録。遅れて届いた古い報の復活を防ぐ |
| current | その系列について、現在有効と判断している状態 |
| reducer | 現在状態、入力、時刻から、次の状態と判断を返す関数。自分では保存や通知をしない |
| 整合性単位 | 一緒に更新・保存・復元しなければ意味が壊れる記録のまとまり |
| checkpoint | 整合性単位の保存済みの写し。再起動時の出発点 |
| snapshot | ブラウザへ渡す、その時点の表示情報一式。checkpoint とは別物 |
| durable | 再起動後にも復元する対象として保存すること。受信直後の保存完了を意味しない |
| non-durable | 実行中だけ保持し、再起動時にはその状態を復活させないこと |
| 原子的保存 | 一つの保存単位について、途中まで書いた内容を完成品として読ませない保存方法 |
| codec | 保存用データへの変換と、保存データの検証・読込みを行う部品 |
| outbox / intent | 「この通知を、この期限までに届ける」という予定の保存場所／予定そのもの |
| worker | Node のメイン処理とは別のスレッド。重い XML 処理で接続や HTTP を止めないために使う |
| mailbox | worker に渡す前の有限の待ち列 |
| SSE | サーバからブラウザへ更新を送り続ける通信方式 |
| slow client | 通信や描画が遅く、配信に追い付けないブラウザ |
| paint | ブラウザが実際に画面へ描いた段階。データ受信や DOM 更新とは異なる |
| p99 | 測定の99%がその値以内に収まる境界。最大値ではない |
| fixture | 試験に使う固定の電文・状態・期待値 |
| corpus | fixtures と、その出典・順序・期待値をまとめた検収資材 |
| oracle | 何を正解とするか、その根拠と判定方法 |
| shadow | 旧築を運用したまま、新築を並走させて比較する運転 |
| overlay | 公開 main に対し、personal 側だけで追加する配線・機能 |
| scene | ページ送り、フォーカス、EEW 割込みを一元管理する表示側の状態機械 |
| GIS | 区域の形や位置を扱う地理データ |
| ポリゴン | 地図上の区域の輪郭 |
| 重心／引き出し点 | 区域の代表座標／カードからの線を実際につなぐ座標。両者が同じとは限らない |
| unavailable | 情報を信頼できる形で利用できない状態。「警報なし」ではない |
| 2 層地図 | 引いて見ると都道府県、寄って見ると市区町村になる地図。気象や津波などの情報の重ね合わせとは別の区分だ。 |
| フォーカス県 | クリックして選んだ都道府県。周囲を暗くし、選んだ県の縁を太くして、見ている範囲を示す。 |
| 受信演出 | 新しい情報が届いた場所を光らせ、地図を寄せ、担当カードを一時的に開く一連の表示。 |
| ホバー | マウスを重ねて「ここを指している」と示す操作。相手の縁と線を出すが、カードの高さは変えない。 |
| 詳細モード | クリックまたは受信によって、カードの詳しい内容を開いた状態。他カードの位置を動かさず、上に重ねて表示する。 |
| 器 | 情報を入れるカードの高さと掲載方法。通常・見出し・伸縮・テロップの 4 種を使う推奨案だ。 |
| scene | EEW 割込み、受信演出、ホバー、開いているカード、フォーカス県、ズームをまとめて管理する表示側の状態。周期フォーカスは持たない。 |
| dissolve | 隣り合う区域をまとめ、内側の境界を消す加工。細分区域を県ごとにまとめ、都道府県の輪郭を作るために使う。 |
| LOD | 拡大率に応じた地図の細かさ。全体図には軽い資材、拡大図には細かい資材を使う。 |
| 描画方式 | 地図をブラウザで描く方法。SVG は図形要素、Canvas は描画面、WebGL は GPU を使う方式だ。速さと見栄えを測って選ぶ。 |

### 0.4 根拠と状態の表記

- **確認済み**: この checkout の実装・設定・fixture・テスト定義を静的に確認した事実。
- **入力上の確定事項**: ご主人の指示と `agenda-v2.md` の裁定。Pi の提示測定値もここに含む。
- **仕様案**: 今回採る構造・契約・開始値。実装済み、達成済みではない。
- **未確認**: この checkout に実体がないもの、実行・実機測定・外部確認が必要なもの。

以下の `file:line` は、この checkout を基準とする。長い対応表では次の略記を使う。

| 略記 | ファイル |
|---|---|
| RC | `src/engine/messages/route-catalog.ts:115` |
| RF | `src/engine/messages/revision-family-registry.ts:122` |
| PM | `src/engine/presentation/processors/process-message.ts:378` |
| CMD | `src/ui/repl-handlers/command-definitions.ts:8` |

## 1. 目的・範囲・非目標

### 1.1 目的

意味の正しさと継続運転を維持しながら、全状態の複製・比較・保存、多重の状態所有、表示の反復探索を取り除く。

設計候補は、次の必須制約をすべて通して比較する。

1. 誤取消、誤降格、別区域への誤適用を防ぎ、不明・欠落・復旧不足を明示する。
2. 大型入力、保存障害、遅い出力先が全体の処理停止へ波及しない。
3. queue、状態、履歴、保存、配信が有限で、復旧可能範囲が説明できる。
4. 固定入力・初期状態・時計・設定から、重要な判断を再検証できる。

制約を満たした案の間では、状態の持ち主と同期条件、例外経路、実装・検証量、余剰性能の順に単純なものを選ぶ。

「シンプルで堅牢」「型で守る」「足す前に引く」を適用する。この checkout の `CLAUDE.md` に後二者の本文がないことは、適用しない理由にならない。

根拠: `agenda-v2.md:32`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）、`plan-hertz.md:11`（Vault To-Claude/Archive/2026-09-10-Astra_Codex_max_reconstruction.md）、`CLAUDE.md:35`。

### 1.2 再構成範囲

| 対象 | 扱い |
|---|---|
| `src/engine/` | 更地から再構成する |
| `src/ui/` | 更地から再構成する。採用する CLI・REPL の意味と機能を維持する |
| `display/frontend/` | 地図を中央に置く新設計として再構成する |
| `src/dmdata/` のパーサ | 資材として持ち越す。境界整理、一回 decode・parse 化、最適化を認める |
| `src/dmdata/` の REST・WS・接続管理 | パーサ資材とは区別して設計する |
| `test/fixtures/` | 原本を保存し、出典と改変有無を再分類する |
| 地図・フォント・ライセンス | 来歴を維持して再利用し、必要な GIS を追加する |
| personal 限定機能 | events JSON、exploration、REPL 拡張を切替条件に含める |
| 旧築 | Pi で継続運用し、新築の検収後に切り替える |

### 1.3 変更しない裁定

- 状態更新担当は保存単位ごとに一つ、公開担当は一つ。
- 初期構成は Node main と常駐 worker 一本。P3 で §7.1 の 3 本へ移した。P3-SEISMIC-PLACE-001 で U-Q の 4 本目（seismic）を足した（作者裁定 P3-SP-D-PLACE＝A、2026-10-26）。
- P2 の大型 XML 直後 EEW 検収で必要なら parse 分離へ進む。
- 整合性単位ごとに原子的 JSON 保存を行う。
- 表示 API は有界な完全 snapshot SSE と有限の表示中通知項目。容量超過分野だけを最小事実へ縮退し、その詳細は版付き個別取得に分ける（§8.1・§8.3）。
- display は主領域全面の地図と、その上の層の不透明な左右カード列（カードと時計の面は不透明、表示設計 spec の DS-MAP-22。D05〔:425〕の「半透明の左右列」もこの字に読み替える。:425 は契約の表が «» で引く行なので直していない）。発令中・現在有効な情報だけを載せ、あふれはページ送りとクリック可能なドットで扱う。
- 器は通常・見出し・伸縮・テロップの 4 種。見出しは 48px の帯 1 本。通常の基準高 214px と全種別への割当は Q5-a、詳細高さは別の宣言値とし、詳細を周囲へ被せる。
- 保存不能時も最新情報を表示し、「未保存」を明示する。
- 通知は同じ通知を二重に鳴らさないことを優先し、期限付き intent を保存・再試行する。（§16 で改定）
- EEW は受信から実表示まで p99 250ms を出発点とする。
- main は汎用拡張点、personal は具体的配線を持つ。
- dmdata の同時接続枠は、契約の一覧で isValid が true の項目の connectionCounts の合計で決まる（P3-DMDATA-CONNECT-003）。読めないときは 4。
- 最初の display 検収端末は開発機の Chrome。Pi にブラウザを追加することは本 spec の前提にしない。
- Q5 は未決のまま保持する。Q7 は 2026-09-14 に裁定済み（§11）。

根拠: `agenda-v2.md:36`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）、`agenda-v2.md:106`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）。

### 1.4 非目標

初期構成では次を作らない。

- 常設 raw journal、全履歴 event sourcing、汎用 claim。
- SQLite、複数ファイルの commit journal、commit manifest、二段 commit。
- owner 間の楽観ロックと version 突合せ。
- v1／v2 の同時書込み。
- 表示 snapshot の別永続化。
- 全状態を自己往復させる本番経路の検査。
- 差分配送の再送ログ。
- 表示5層、Layout Solver、hidden shelf、収束まで繰り返す DOM 計測。
- 任意 viewport における最大情報密度。
- 旧画面配置・罫線・文字列の全面一致。
- 全保存ファイル喪失からの無条件な自動復旧。
- 受理済み入力の RPO=0、通知の exactly-once。

検収用の有限の入力記録は、常設 journal とは別だ。製品の正しさをその記録の存在に依存させない。

### 1.5 今回の検証範囲

静的読解、ファイル件数、byte 数、指定 fixture の SHA-256 を確認した。書込み・git 操作・build/test・実ブラウザ・Pi 測定は行っていない。

本書は P0 spec の起草成果物だ。corpus manifest の全件作成、oracle の実行、P0 凍結の完了を主張しない。

## 2. 新築の置き場

### 2.1 推奨: 同 repository の新ディレクトリ

J1-A を推奨する。以下は採用時の配置案だ。

```text
reconstruction/
  AGENTS.md
  src/
    contracts/
    app/
    ingress/
    decode/
    runtime/
    domains/
    checkpoint/
    delivery/
    extensions/
    http/
    cli/
    diagnostics/
  display/
    client/
    scene/
    maps/
    components/
  material/
    telegram-types/
    parser/
    values/
  test/
    contracts/
    histories/
    fault/
    performance/
  tools/
    corpus/
    compare/
    migrate-v2/
  build/
    engine/
    display/

test/fixtures/                  既存資材の共有元
display/maps/quake/              既存 GIS の出典・投影設定
docs/licenses/                  既存ライセンスの共有元
```

`material/` は、旧パーサを出所付きで新しい純粋境界へ抽出した資材だ。旧 engine の wrapper、logger、設定読込みまで持ち込む場所ではない。

共有対象は fixture 原本、パーサの出所と期待値、純粋な値処理、地図の出典・生成資材だ。Pi で稼働中の旧配布物は固定する。新築のビルド先が旧 `dist/` を消したり上書きしたりしてはならない。

### 2.2 公開 main と personal

公開 main に置くものは次に限定する。

- 新築本体。
- 型付きの非同期・有界な outcome 購読口。
- 名前空間付きの REPL 拡張登録口。
- 拡張を使わなくても完結する fake consumer による契約テスト。
- 公開可能性を確認した fixtures と GIS 資材。

personal 側に置くものは次だ。

- events JSON の schema、writer、保存先・保持設定。
- exploration のデータ処理・UI・索引。
- personal 専用 REPL コマンド。
- 実運用の入力記録、比較記録、private fixture、移行コピー。
- main の拡張口を personal 実装へ接続する composition root。

環境変数で無効にしているだけの personal writer を公開 main に置くことは認めない。公開 source、browser bundle、npm tarball、公開 CI artifact のすべてを対象にする。

この制約は今回の要求と既存の表示専用ポリシーに基づく。現行 dmdata 規約全文の外部確認は行っておらず、repository を分ければ再配信条件を満たす、とは判断しない。

確認済みの公開制限: `docs/specs/engine.md:2746`、`src/engine/template/parser.ts:174`。

### 2.3 CI と release の分離

現物では次が確認できる。

- root TypeScript は `src/**/*` を対象とする。
- npm 配布対象は `dist`、`display/dist`、`assets` 等の許可リスト。
- `prepack` は engine と display をビルドする。
- release workflow は `v*` tag で起動し、tag commit が main に到達可能であることを確認する。
- release workflow は `npm publish --provenance --access public` を実行する。
- 通常 CI は main への push／PR を対象に build、型検査、通常 test、shuffle、strict sweep、display test を実行する。

根拠: `tsconfig.json:6`、`package.json:9`、`package.json:29`、`.github/workflows/release.yml:3`、`.github/workflows/release.yml:20`、`.github/workflows/test.yml:25`。

新築では以下を契約にする。

1. 新築用の build／test／型検査を明示的な別 target にする。
2. 旧 target の include／exclude と出力先を維持し、新築の追加だけで旧 release 内容が変わらないようにする。
3. root と display の既存 lockfile を利用する。追加 package は必要性を別契約で示すまで作らない。
4. package scripts、TypeScript 設定、CI の変更は、許可パスを明記した専用契約で行う。
5. main CI では公開資材だけを使う。personal の検収は private 側で、main 基準版と overlay 版の組を記録する。
6. shadow 用配布は npm 公開を起動しない経路にする。新築検収用の名前に既存 `v*` release trigger を流用しない。
7. P6 までは npm の通常 `fleq` entry を旧築のままにする。
8. 切替版では配布内容を実際に展開して検査し、personal の実装・データ、旧 reader、検収専用 recorder の混入がないことを確認する。
9. 公開前に main 本体と personal 配線の双方が切替対象版で検収済みであることを記録する。

### 2.4 別 repository を選ぶ場合

J1-B では、次の追加負担を受け入れる。

- パーサ・fixtures・GIS ごとの移入版、hash、出典を別途固定する。
- 旧新比較で二つの repository の基準版を常に記録する。
- 公開 main／personal 相当の境界と private CI を新設する。
- npm package 名、既存利用者の更新経路、release 権限を設計し直す。
- 資材のコピーに含まれる公開可否を再監査する。

別 repository は公開境界を自動的に解決しない。今回の要求では、これらの負担を増やす具体的な利益が確認できないため A を推奨する。

## 3. モジュール一覧と責務

### 3.1 統合方針

**45の責務モジュール、12の保存単位、公開担当一つ、保存単位ごとの状態更新担当一つ**を仕様案とする。

45は package 数、常駐処理数、独立した current store の数ではない。

- ヘルツ案の「関連する意味状態をまとめる」「公開口を絞る」を採る。
- ChatGPT 案の「一つの AI 実装契約を閉じられる粒度」を採る。
- display の15分野中心の分割を、地図・区域塗り・フラッシュ・引き出し線・カード列・EEW 縮退・scene に組み替える。
- 意味モジュールは純関数群だ。状態参照の交換は runtime だけが行う。
- 保存単位内の複数モジュールを、別 owner の同期問題にしない。

根拠: `plan-hertz.md:46`（Vault To-Claude/Archive/2026-09-10-Astra_Codex_max_reconstruction.md）、`plan-chatgpt.md:126`（Vault To-Claude/Archive/FlEq_Reconstruction_Simple_Robust_2026-09-10.md）、`agenda-v2.md:253`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）。

### 3.2 共通の公開契約

状態の所有者は保存単位ごとの runtime であり、意味モジュールの数だけ所有者を増やさない。

意味モジュールは、入力型・純粋な意味判定・slice の更新・表示事実の射影を持つ。共有保存単位の公開口は、その単位の統合契約が一つだけ所有する。

```ts
reduceUnit(state, input, clock): Step<UnitState>
toView(state, clock): UnitView
encodeCheckpoint(state): PersistedUnit
decodeCheckpoint(value: unknown): DecodeResult<UnitState>
nextDeadline(state): Deadline | null
```

複数の意味モジュールを持つ単位では、各モジュールの純関数を `reduceUnit` が組み立てる。個別モジュールに同じ単位の全量 codec・独立した保存世代・公開 mutator を持たせない。単独モジュールの単位でも、委譲だけの class や interface を追加せず、その関数を統合契約の実装として使ってよい。

`reduceUnit` に logger、filesystem、通知、HTTP、現在時刻取得、他単位の mutator を渡さない。時計・設定版・入力起源を値で渡す。意味更新、期限処理、batch 終了、復元結果の採用、通知結果、保存 ack は runtime が直列に処理する。

状態は private とし、可変 Map・配列・内部 object を外へ貸さない。公開 DTO は再帰的に readonly な値型とし、mutable state への参照を含めない。境界テストでは入力・未変更枝の不変性を確認する。本番で変更検出のために全状態を clone・freeze・stringify しない。

各契約は次を必須とする。

| 項目 | 必須内容 |
|---|---|
| 公開型・関数 | 入力、結果、reason、公開関数、呼出主体 |
| 依存 | 許可 module・adapter と先行契約 ID |
| 保存単位 | `U-*` と統合契約 ID、状態・codec の所有者 |
| 受理方針 | 複数 subject の適用範囲、全体拒否・部分受理の条件 |
| 副作用境界 | intent・表示・outcome を作る条件と公開時点 |
| 時間 | 業務上の絶対期限、保持期限、試行 timeout、作業期限を分離 |
| 上限 | 件数・byte・in-flight・超過時の結果 |
| oracle | 系列 ID、fixture ID、各 step の期待 decision と根拠 |
| 検証 | 受入条件・契約境界・実不具合・corpus 履歴のどれを確認するか |
| 未決 | owner、依存する作業、解決期限。期限未記入で発注しない |

契約は新しい抽象層を必須にするものではない。型と関数と受入条件のまとまりであり、同じ責務を別の wrapper へ複製しない。

### 3.3 基盤15モジュール

表中の O01〜O11 は §9 の必須系列だ。意味 reducer を持たない部品は、期待 decision の代わりに境界の期待結果を記載する。

| ID / モジュール | 公開口・責務 | 許可依存 | fixture・期待結果 | 期限・保存対象・非対象 |
|---|---|---|---|---|
| B01 `contracts-revision` | `ReportRef`、取得起源と独立した `Operation`、区域参照、特殊値、結果型、純粋な revision 比較 | 純粋な値型のみ | O01/O02、§5.1。先頭ゼロ、同一 revision 訂正、不明値、運用区分の一致・不一致・欠落 | 保存 schema を定義するが I/O・current を持たない |
| B02 `app-config` | 設定検証、composition root、起動・停止 | 各公開 adapter | 新旧ディレクトリ・appName 衝突を拒否 | 起動・停止期限。設定だけを保存し、電文状態は持たない |
| B03 `ingress` | WS/REST/replay を共通入力へ変換、購読根拠を保持 | B01、通信 adapter | O09/O10。接続所有、受信時刻の自前確定 | 再接続・REST deadline。入力の無制限蓄積をしない |
| B04 `decode-material` | decode、展開、XML tree、metadata、分野抽出 | B01、純粋パーサ資材 | 全 XML、O02/O09。一回 decode・展開・full parse | 入力上限。tree・raw は処理後解放、保存しない |
| B05 `mailbox` | credit、入力順、件数・byte、worker 完了、§7.10 の詳細 request/response と取消（U-F・U-W の詳細は B05 を通さず、B02 の composition root が数え・照合し・捨てる。`P3-UF-PUBLIC-001`・`P3-UW-CANON-001`） | B01、MessagePort adapter | O09/O10。満杯・停止・異常終了時も計数一致。詳細要求で通常・緊急入力を待たせない | §7 の入力上限と §7.10 の独立した詳細上限。queue は non-durable |
| B06 `runtime-clock` | 保存単位ごとに唯一の state 更新、期限入力、保存完了入力 | B01、意味モジュール、port | 全系列。同じ入力順・時計で同じ decision | 単調時間と絶対時刻を分離。保存対象は §4 |
| B07 `checkpoint` | encode 要求、2スロット保存、検証・世代選択 | B01、filesystem adapter | O07/O10。途中書込み・成否不明を区別 | 正常系では初回 dirty から包含世代の保存確認まで3秒以内（§5.8）。状態の意味を補修しない |
| B08 `view-projector` | unit の worker 内で domain view を射影し、main で各 unit の view から完全 snapshot を射影する。要求された詳細 1 ページは worker 内で射影する | B01、各 `toView` | O02/O11、E13a、D-AC21。危険区域の配送、対象内容版の照合、失敗単位の局所化 | 別 current・旧版保存庫を持たず、main へ full view を別配送しない。詳細は §7.10 |
| B09 `notification-delivery` | intent の試行、ack・失敗を runtime に戻す | B01、通知・音 adapter | O01/O07/O10。期限内再試行、二重に鳴らさない（§16 で改定） | intent は発生元単位へ保存。独立 outbox DB は作らない |
| B10 `extension-port` | 型付き outcome の非同期・有界配送 | B01、登録 consumer | O10/O11。遅い／失敗する consumer の隔離 | §12。公開 main は exporter を持たない |
| B11 `http-sse` | snapshot、health、詳細要求の検証・中継、静的配信、認証 | B01、immutable snapshot、B05 の型付き詳細 port（U-F・U-W は B02 の composition root の requestDetail を呼ぶ。`P3-UF-PUBLIC-001`・`P3-UW-CANON-001`） | O11、D-AC21。再接続直後から一枚で復元。詳細の上限・timeout・worker 停止応答 | 最新 snapshot 一枚＋client ごとの待機一枚。詳細応答は §7.10 の有界な一時保持だけとし、配信履歴・full view 複製を持たない |
| B12 `cli-commands` | CLI/REPL を typed command に変換 | B01、command port | §11、O10。無効入力で副作用なし | command deadline。domain state を直接変更しない |
| B13 `terminal-output` | 採用した意味事実の整形、stdout への有界配送 | B01、表示用値処理 | §11、O02。特殊値と取消を保持 | 出力滞留上限。受理完了条件にしない |
| B14 `filter-template` | 採用した DSL の構文・型・評価 | B01、出力 DTO | §11。既存文法、表示専用制限、未知 field 拒否 | 式サイズ・深さ上限。通知・受理状態へ作用しない |
| B15 `diagnostics` | reason、遅延、進捗、保存・容量・接続状態 | B01、小さい log sink | O04/O09/O10/O11。凍結・欠落を観測 | 有限の書き込み待ちと保持上限付きログ。raw/token を通常記録しない |

### 3.4 意味18モジュール

| ID / モジュール | 主な責務・公開結果 | fixture・期待 decision | 保存単位・期限 | 非対象 |
|---|---|---|---|---|
| M01 `eew` | VXSE43/45、報番号、終端、取消、予想震度（前の予測は持たない、`P4-EEW-EXPIRY-001`） | O01/O02/O09。重複抑制、unknown 続報で誤降格しない | U-E。current は N、intent は D | 地震観測、永続 EEW current |
| M02 `earthquake` | EventID ごとの観測・訂正、24 時間の履歴（強震保持は P4-QUAKE-RECORD-001 で外した） | O01/O07。取消と復元後 unknown | U-Q。既存地震期限を明示移植 | 別 quake map store |
| M03 `long-period` | VXSE62、長周期値・観測根拠 | O01/O02/O07 | U-Q。36時間の gate retention を基準 | 震度 rank との混同 |
| M04 `tsunami` | VTSE41 警報、VTSE51/52 観測系列、区域・観測点取消 | O01/O05/O07 | U-T。family ごとの期限 | fragment の足し合わせ（しない） |
| M05 `nankai` | 現況を変える情報と説明だけの情報を分離 | O01/O02/O07 | U-N。現況 D、情報系列 N | 全 VYSE を同じ current へ上書き |
| M06 `weather-current` | 全国 base、官署 partial、code00、VPNO50 終了 | O03/O04/O06 | U-W | VPWW56、表示容量による受理拒否 |
| M07 `landslide` | VPWW56 の官署別 current、解除、取消 | O01/O03/O07 | U-L。官署×type、解除・取消の記憶 48 時間（P4-LANDSLIDE-48H-001） | 他官署の一括消去 |
| M08 `weather-timeseries` | VPWP50 の subject、period、正常 empty、容量不足 | O02/O09。194 period と gate-only | U-F。7日 retention | カードに合わせた state 削減探索 |
| M09 `tornado` | 官署別区域、目撃、通常解除、有効期限 | O01/O02/O08 | U-M の tornado slice、36時間 retention | 名前からの地図区域推定 |
| M10 `heat` | 対象日・地域、通常／特別、取消 | O01/O08 | U-M の heat slice、対象日終了・3日 retention | 日付の受信時刻置換 |
| M11 `typhoon-analysis` | VPTW60〜65、台風 identity、解析、低気圧化、発生取消 | O01/O02/O07 | U-Y の analysis slice、7日 tombstone | 根拠のない確率 slice の消去 |
| M12 `typhoon-probability` | VPTA50〜55、地域・時刻・値、連続ゼロ、empty | O02/O07/O10 | U-Y の probability slice、7日 retention | 表示失敗による gate 巻戻し |
| M13 `flood` | EventID、河川・発表区間・観測点、解除と unknown | O01/O02/O07 | U-R。36時間 retention | 全 unknown の解除扱い |
| M14 `volcano-alert` | VFVO50/51/VFSVii、火山別数値・非数値警報 | O01/O07。多火山報の局所取消 | U-V。alert tombstone30日 | 同火山の噴火・降灰の無条件取消 |
| M15 `volcano-eruption` | VFVO52/56、火山と EventID の対応、空コード取消 | O01/O07 | U-V。eruption tombstone2日 | 出典不明 identity の推測 |
| M16 `volcano-ashfall` | VFVO54/55 共通系列、VFVO53 集約 | O01/O08。54/55 variant、53無音 flush | U-V。54/55 D・7日、53 N | 保存単位を三つに割ること |
| M17 `briefing-counterpart` | VPBS50、VPOA50、予測→発生、対応報置換、取消 | O01/O03/O07/O08 | U-B。意味 lifecycle と必要 watermark | 全 legacy 電文への未確認相関規則 |
| M18 `bulletins` | 地震解説、早期天候、気候、気象解説、未確認 legacy、raw の短命表示事実 | O01/O02/O08 | U-M の transient slice、family 固定期限 | 永続警報 current の捏造 |

M02/M03、M09/M10、M11/M12、M14〜M16 の分割はコードと発注の分割だ。保存単位を別にする要求ではない。

### 3.5 display モジュール

以下の 12 モジュールを display の発注単位とする。モジュール数は実行プロセス数・保存単位数を意味しない。engine の意味状態を display が更新することは禁止する。

**製品要件上確定**：地図全面配置、発令中のみのカード、区域ごとの最大重大度と共有色トークン、周期フォーカスなし、ホバー＝指す／クリック＝開く、詳細 overlay、4 種の器と見出し帯 48px、2 層地図、県フォーカス、EEW の猶予秒廃止、津波 T1〜T3、片側集約、同時発生時の EEW 宣言高と右列残余の見出し表示、あふれ時のページ送り・クリック可能なドット、snapshot の分野別容量縮退。（§16 で改定）

**仕様案・未裁定**：Q5-a の全種別・状態への器割当、Q5-b の自動送り一巡上限（推奨 60 秒 → 2026-11-27 に 1 ページ 12 秒を作者が裁定し、一巡の上限は置かない〔統合担当の読み。表示設計 spec r5 の DS-PAGE-18・19〕。ページの数が途中で変わったときに一巡をどのページ数で数えるかは決まっていない〔C0 の契約で決める〕）、§8.5.5 の手動選択後の自動送り停止・明示再開、§8 の容量配分・詳細取得開始値と操作調停案。津波 T1〜T3 と agenda-v2 §11.2 の裁定を未決へ戻さず、P4 前に残る仕様案の採用値・fixture を固定する。

| ID／モジュール | 公開型・責務 | 許可する依存 | fixture・期待 decision | 期限・保持対象／非対象 |
|---|---|---|---|---|
| D01 `gis-assets` | `MapAssetManifest`、`AreaGeometry`、`AreaName`、`AreaAnchor`。都道府県は気象庁の都道府県等の GIS をそのまま使い（dissolve しない）、全体図用・ズーム用資材、コード対応表、代表点・境界・bounds を build する。 | 固定した GIS 入力、コード表、build 用 GIS ライブラリ | 47 県、1,894 区域、離島、複数ポリゴン、欠損コード、異なる LOD。対応不明は明示し、名前から区域を推測しない。 | build 時に生成・hash 固定。実行時の dissolve、一般化処理、電文本文は保持しない。 |
| D02 `snapshot-client` | `DisplaySnapshot` の接続・schema・連番を管理し、容量縮退分野の詳細を版付きで個別取得する。 | 公開 wire 型、SSE、個別取得 API、単調時計 | 完全 snapshot の置換、再接続、旧版破棄、容量縮退中の別分野取消、詳細取得中の更新・取消・版不一致。metadata 更新で scene を初期化しない。 | 最新 snapshot 1 個、開いている詳細 1 件・その現在ページ、個別取得 in-flight 1 件。旧版履歴・先読み列を持たない。 |
| D03 `scene` | `SceneState`、`SceneEvent`、純粋な `reduceScene`。受信演出、ホバー、詳細、県フォーカス、camera 所有、ページ位置・自動送り停止を管理する。 | 公開 view 型、D04 の宣言値、明示時計 | 手動操作前後の受信、津波固定、EEW 割込み、ドット選択と timer 同時発火、取消、単独→同時→単独。周期フォーカス遷移は存在しない。 | 受信詳細は初期 6 秒。手動詳細とページ停止は明示操作まで。実行中 scene のみで、engine checkpoint へ保存しない。 |
| D04 `card-profiles` | `VesselProfile`、`DetailProfile`、`ColumnBudget`。器・詳細・行高・gap・時計・ページドットの予約高、EEW 固定高、残余高、ページ範囲を宣言値で計算する。 | 固定 profile、viewport、カードの意味種別・件数 | 通常 214px、見出し 48px、伸縮、片側の自動昇格、同時発生時の右列残余、全対象のページ到達、下端補正。 | profile と現在の算術結果のみ。候補 DOM、測定キャッシュ、Layout Solver は持たない。 |
| D05 `display-shell` | 主領域全面の地図、半透明の左右列、下段テロップ、右下時計、表示モード・接続状態だけのヘッダを配置する。 | D02〜D04、表示 component | 無発令、通常、多発令、EEW、時計予約、テロップ。空の災害カードを作らない。 | 表示中の component のみ。画面外カードの測定用 mount をしない。 |
| D06 `map-viewport` | `MapCamera`、`GeographicLevel`。全体図・市区町村層、県クリック、wheel、drag、県フォーカスと全体図復帰を扱う。 | D01、D03 | 県クリックで拡大・周囲 dim、県外クリックで復帰、wheel の層切替、pan 制限、離島。 | camera と入力操作状態のみ。地理形状の runtime 再生成はしない。 |
| D07 `hazard-layers` | 区域ごとの最大重大度、共有色トークン、EEW 予想震度、津波海岸線、hover 境界を描く。容量縮退で失った地理情報を正常な無発令に見せない。 | 公開意味 view、D01、D06、固定した重大度対応表 | 異種災害の重なり、同順位、入力順逆転、最大状態の取消、LOD 切替、縮退、未対応区域。海岸線と陸の塗りを別検証する。 | 最新 view の描画情報のみ。警報 current を別所有しない。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた） |
| D08 `receipt-effects` | フラッシュ、許可された camera 遷移、自動詳細、終了を scene event として進める。 | D03、D06、宣言済み motion profile | 自動 camera の通常系列、既存の手動 camera 維持、津波中の zoom 抑止、取消、連続受信、古い timeout、reduced motion。 | 実行中 1 件＋最新候補 1 件を開始案とし、演出の省略で意味状態・通知を落とさない。 |
| D09 `pointer-link` | hover の相手縁取り、区域名札、カードから代表区域への線 1 本を表示する。 | D01、D03、D04、D06 | 平常時 0 本、hover／受信時最大 1 本、カード hover、区域 hover、対象消失。高さは変更しない。 | 現在の pointer 対象と線だけ。周期的な線の巡回はしない。 |
| D10 `active-cards` | 発令中の概要、クリック詳細、詳細 overlay、共通見出しを描く。 | 公開 view、D03、D04 | 種別別 compact 内容、器、詳細再クリック、隠れるカードの減光、下端補正、空カード不在。 | 表示対象のみ mount。詳細高さは宣言値。全候補の hidden DOM は作らない。 |
| D11 `emergency-columns` | EEW 右列大カード、津波左列大カード、片側への他カード集約、同時発生時の EEW 宣言高と右列残余の 48px 見出し・ページ送りを扱う。 | 公開 EEW／津波 view、D03〜D07、D10 の見出し契約 | 猶予秒なし、津波なし時の EEW bounds、T1〜T3、単独→同時→単独、重大度順・取消・全ページ到達。避難を呼びかける文言は出さない（§16 で改定） | 有効な緊急情報と表示状態のみ。独自期限・独自取消判定を持たない。 |
| D12 `notices-ticker` | 表示中の通知項目、受信診断、テロップとチップを描く。熱中症・竜巻の器割当案を受け持つ。 | 公開 snapshot、D03、D04 | 有効期限、再接続、複数チップ、未保存・復元不確実性、内容欠落の明示。 | 有界の表示項目のみ。通知履歴全件、音声再送、engine intent の更新を行わない。 |

見出しの現行契約は `.standby-card-header`、title、metadata の構造と container／on／band の三組で確認済みだ。新築でも継承する。根拠：`docs/specs/2026-08-28-standby-card-header-unification.md:41`、`display/frontend/src/lib/theme.css:282`。

### 3.6 依存規則

- `domains/*` は contracts、純粋な値処理、自モジュールの内部 helper だけに依存する。
- 関連する複数意味モジュールの組立ては保存単位の reducer 境界で行う。
- formatter、HTTP、display、personal consumer から reducer の private state を変更できない。
- 新 runtime は旧 engine／ui の実装に依存しない。
- 旧 reader、旧出力 adapter は `tools/` と比較テストだけに置く。
- browser に共有するのは表示 protocol と純粋な値型であり、保存 schema や Node の状態実装ではない。
- `optional` 引数を省くと gate・保存・通知条件を迂回できる公開口を作らない。

## 4. 整合性単位と全 route 対応表

### 4.1 durable の読み分け

**確認済み:** 現行 RF の `durable` は主として revision gate の保存指定であり、その route に関する保存の全体像ではない。

例えば earthquake の gate policy は non-durable だが、実際には `gateDurablePresentationOutcome` を経由する。地図保持・強震保持・日次履歴も別途更新される。VPBS50/VPOA50 も transient gate と durable な速報 lifecycle を併せ持つ。

根拠: RF:172–229、PM:481–490、PM:539–548、`src/engine/monitor/display-sink.ts:266`、`src/engine/display/standby-state-store.ts:409`。

新築では次を分けて固定する。

1. **意味状態の保存**: current、取消・復元に必要な記憶、期限。
2. **通知 intent の保存**: Q4 に従う短命の配送予定。
3. **実行中だけの状態**: 接続、queue、表示周期、一般の重複 cache。

EEW の current は non-durable のままだ。EEW intent を保存しても、EEW current を再起動後に復活させる契約にはしない。

表中の D は保存対象、N は実行中だけの対象だ。D でも受理時に保存待ちを挟むとは限らず、保存完了は別に示す。

### 4.2 保存単位

12単位を定義する。各単位は一つの schema を持ち、物理ファイルは A/B の2スロットとする。

byte 予算は**開始値**だ。P1〜P3 で最大正常入力・同時最大状態を通すことを検収する。予算内で安全に拒否できることだけでは、機能合格にならない。

| 単位 | 内容 | 保存するもの | 保存しないもの | 1世代の開始 byte 予算 |
|---|---|---|---|---:|
| U-E `eew` | EEW | 期限付き intent、EventID ごとの通知の印（配送済み／失効の記録の代わり、`P3-NOTICE-LEDGER-001` の P3-NL-AC04） | active EEW、実行中 gate | 2 MiB（2026-10-22 `P3-NOTICE-LEDGER-001` で印 2,048 件の分を足した、P3-NL-AC04 の (8)。当初 256 KiB） |
| U-Q `seismic` | 地震・長周期 | 有効観測、出典、取消記憶、必要な 24 時間の履歴、intent | 描画 path、カード配置、別地図 snapshot | 4 MiB（器は K7・K8 の作者裁定で広げた 5,374,354 byte、`P3-UNIT-Q-001` の P3-C7-RES-01） |
| U-T `tsunami` | 津波警報・観測 | EventID 別警報、区域状態、VTSE51/52 の独立観測系列、station記憶、取消、intent | 表示用複製、復旧用 REST queue | 4 MiB（器は 2026-10-22 の作者裁定 P3-NL-D-CAPACITY=A で印の分を足し、`P3-EXPIRY-FORM-001` で期限の印の予約〔1,024×21〕を足した 4,698,345 byte、P3-C5-RES-01） |
| U-N `nankai` | 南海トラフ | 現況、現況更新の出典・取消記憶、intent、情報系列（全文、`P3-UNIT-N-SERIES-001`） | 説明だけの報の永続 current | 2.5 MiB（`P3-UNIT-N-SERIES-001`、2,621,440 byte。前は 288 KiB〔2026-10-10 作者裁定 P3-AUTH-D-N-BUDGET=A、K2〕、当初 256 KiB） |
| U-W `weather-current` | VPWS50、VPWW55/57–61、VPNO50終了 | 全国 base、partial、watermark、区域終了 tombstone、intent | 別 standby／promotion current | 16 MiB |
| U-L `landslide` | VPWW56 | 官署×type の current・gate・取消・期限・intent | 全国一括の権威ある union | 2 MiB |
| U-F `weather-timeseries` | VPWP50 | period、subject revision、正常 empty、unavailable根拠、取消、期限、intent | カード幅に合わせた切捨て state | 32 MiB（器は `P3-EXPIRY-FORM-001` で期限の印の予約を足した 33,565,184 byte、P2-A6-RES-01） |
| U-B `briefing` | VPBS50/VPOA50 | 復元が必要な速報 lifecycle、予測置換・取消・alias記憶、出典、intent | 相関待ち timer、raw原文、一般 holdback queue | 2 MiB |
| U-M `local-and-bulletins` | 竜巻・熱中症・各種短命情報 | tornado/heat の意味状態・取消・期限、通知対象の intent | 早期天候・気候・解説・raw の永続 current | 4 MiB（器は K7・K8 の作者裁定で印の分を足した 4,904,960 byte、P3-C13-RES-01） |
| U-Y `typhoon` | 台風解析・確率 | 独立 slice、各 revision・期限・取消、連続ゼロ判定、intent | formatter 別の台風 cache | 8 MiB |
| U-V `volcano` | 警報・噴火・降灰 | 三 slice、火山と EventID の対応、provenance、取消、intent | VFVO53 待機 batch、runtime `restored` | 5 MiB（2026-10-10 作者裁定 P3-CODEC-D-LIMIT=A、K5。当初 4 MiB） |
| U-R `flood` | 指定河川・水位周知 | EventID lifecycle、河川・区間・station事実、gate、取消・期限、intent | 別 card current、表示用 station 複製 | 16 MiB（2026-10-10 作者裁定 P3-C11-BOUNDS=B、R20。当初 8 MiB） |

設定は電文保存単位とは別の設定ファイルとする。設定変更と電文状態の複数ファイル原子性は要求しない。設定版を各 decision と intent に記録し、どの設定で判断したかを説明できるようにする。

### 4.3 全 route 対応

RC には21 route がある。以下は全21 route を網羅し、意味の異なる下位分類を展開した表だ。

| route / 対象 | 意味モジュール | 保存単位 | D / N | 取消・復元で一緒に変える状態 | 現行根拠 |
|---|---|---|---|---|---|
| `ignore` / VPWW53/54、VPZJ50、VPCJ50、VPFJ50、VMCJ50/51/52、VXWW50 | ingress の明示 ignore | なし | N | current、通知、業務統計を作らない（VXWW50 は VPWW56 と内容重複、P3-C13-VXWW50=A） | RC:91–120 |
| `legacyCounterpart` / VPOA50 | M17 | U-B | lifecycle D、相関待ち N | raw由来速報、VPBS50へのalias、取消・置換記憶、intent | RC:123、PM:1067、`standby-state-store.ts:3337` |
| `legacyCounterpart` / VPNO50 の区域解除 | M06 | U-W | 終了記憶 D | 対象区域の特別警報終了、官署watermark、base/partial合成、intent | PM:378–453、PM:1062–1076 |
| `legacyCounterpart` / その他VPNO50 | M18 | U-W | N | U-W が受けて状態・通知を作らない（区域解除以外の VPNO50、P3-C13-VPNO50=A）。気象 current を推測で変更しない | RF:271–289、PM:1074 |
| `eew` / VXSE43/45 | M01 | U-E | current/gate N、intent D | EventID と family の報番号、終端、取消、該当intent | RC:133、RF:122–143 |
| `volcano` / VFVO50/51/VFSVii | M14 | U-V | D | 対象火山の alert、非数値警報、出典、取消、intent | RC:139、RF:651–670 |
| `volcano` / VFVO52/56 | M15 | U-V | D | eruption、EventID逆引き、空コード取消、provenance、intent | RF:672–693 |
| `volcano` / VFVO54/55 | M16 | U-V | D | 共通 ashfall、54/55 variant、取消、期限、未配送intent | RF:315–335 |
| `volcano` / VFVO53 | M16 | U-V | batch/gate N、intent D | 火山別batch、取消、54/55割込み時の無音flush | RF:292–313、`volcano-vfvo53-aggregator.ts:2–42` |
| `volcano` / VFVO60/VZVO40 | M16内の短命情報処理 | U-V | current N、intent D | 当該 type×EventID の短命表示・取消 | RF:347–354 |
| `seismicText` / VXSE56/60/VZSE40 | M18 | U-M | current/gate N、intent D | type×EventID の情報項目・取消 | RC:145、RF:214–221 |
| `lgObservation` / VXSE62 | M03 | U-Q | D | 長周期の観測、特殊値、EventID、取消、保持期限、intent | RC:155、RF:496–507 |
| `earthquake` / VXSE51/52/53/61 | M02 | U-Q | 復元対象D、受信cache N | EventIDの観測寄与、取消、24 時間の履歴、地図表示根拠、intent | RC:165、PM:481、`display-sink.ts:268–270` |
| `tsunami` / VTSE41 | M04 | U-T | D | EventIDごとの警報・区域・種別、取消・解除、出典、intent | RC:171、RF:824–844 |
| `tsunami` / VTSE51 | M04 | U-T | D | VTSE51のfamily watermarkとstation item、訂正・取消、観測値。予報の欄の到達の状態は VTSE41 の記録へ | RF:715–743 |
| `tsunami` / VTSE52 | M04 | U-T | D | VTSE52の独立family watermarkとstation item、訂正・取消 | RF:715–743 |
| `nankaiTrough` / 現況を更新するVYSE50/51/52/60 | M05 | U-N | D | `nankai:current`、出典EventID、取消・終了、intent | RC:177、RF:451–460、PM:506–514 |
| `nankaiTrough` / 説明だけの同型電文 | M05 | U-N | 情報系列D（`P3-UNIT-N-SERIES-001`）、intent D | 情報subjectだけ。現況を更新しない | RF:462–478、PM:516–520 |
| `weather` / VPWS50 | M06 | U-W | D | 全国base、gate、partialとの合成、取消の記憶、intent | RC:183、RF:769–790 |
| `weather` / VPWW55/57/58/59/60/61 | M06 | U-W | D | type×官署partial、code00、取消の記憶 | `weather-stream-key.ts:5–28`、`vpws50-state.ts:997–1012` |
| `weather` / VPWW56 | M07 | U-L | D | type×官署だけを clear、gate、期限。ほかの官署を維持 | RF:793–820 |
| `tornado` / VPHW50/51 | M09 | U-M | D | 官署別区域、目撃、有効期限、取消、intent | RC:189、RF:398–408 |
| `briefing` / VPBS50 | M17 | U-B | 復元対象lifecycle D、一般短命表示N | 予測→発生、意味subject、VPOA alias、取消、期限、intent | RC:199、PM:539–548、`standby-state-store.ts:3337` |
| `earlyWeather` / VPAW51 | M18 | U-M | current/gate N、intent D | type×EventIDの短命情報と取消 | RC:205、RF:232–239 |
| `weatherWarningTimeseries` / VPWP50 | M08 | U-F | D | subject、period、正常empty、watermark、取消、unavailable、intent | RC:211、RF:480–494 |
| `climateInfo` / VPZI50/VPCI50 | M18 | U-M | current/gate N、intent D | 当該情報subjectの表示・取消 | RC:217、RF:241–248 |
| `weatherExplanation` / VPCJ51/VPZJ51/VPFJ51/VMCJ53/54/55 | M18 | U-M | current/gate N、intent D | 当該情報subjectの表示・取消。気象警報を変更しない | RC:227、RF:250–257 |
| `heatAlert` / VPFT50 | M10 | U-M | D | 対象日・対象地域、取消、期限、intent | RC:237、RF:410–421 |
| `typhoonAnalysis` / VPTW60〜65 | M11 | U-Y | D | 台風analysis、低気圧化・発生取消、watermark、intent | RC:243、RF:423–435 |
| `typhoonProbability` / VPTA50〜55 | M12 | U-Y | D | probability、gate-only、連続ゼロ、取消・期限、intent | RC:253、RF:437–449 |
| `floodForecast` / VXKO50–89 | M13 | U-R | D | EventID、station digest、河川・区間、取消・解除、unknown保持根拠 | RC:259、RF:508–569 |
| `floodForecast` / VXSU50–59 | M13 | U-R | D対象のlifecycle、観測seriesなし | 確定できる見出し・区間状態、取消。存在しない観測seriesを作らない | RC:82–85、RF:520–569 |
| `raw` / 未対応・parse失敗のfallback | M18 | U-M | N | 業務currentを作らない。元route・reasonを診断へ残す | RC:269、RF:259–266 |

追加規則:

- classification／prefix の広い route に入っただけでは、意味対応済みにしない。明示 policy のない head type は raw／未対応診断へ送る。
- `ignore` が最優先である順序を維持する。
- parse failure と semantic suppression を区別する。重複・古い報を raw に戻して再表示しない。
- identity が確定できない入力から、名前・受信時刻で擬似 subject を作って durable current を更新しない。
- transient と durable の区別は表示の大きさや緊急モードで切り替えない。
- 復元対象の地震・速報では、旧 gate の `durable:false` を理由に必要な取消記憶まで捨てない。既存の分散した保持根拠を同じ新 schema に収める。

### 4.4 Q13 の結論

**結論: 上記の保存単位に統合した後、確認した21 route に、複数保存単位の同時 commit を要求する例は残らない。初期 SQLite／commit journal は不要だ。**

コード上の横断関係を次のように閉じる。

| 横断関係 | 確認した現行処理 | 新築での解決 |
|---|---|---|
| 全国警報と官署別先行報 | 同じ VPWS50 holder の base/partial を構成 | U-W に同居 |
| VPNO50 と気象警報 | gate・VPWS50・standby をまとめて更新し、区域終了 tombstone を記録 | VPNO50 の当該意味分岐を U-W に割り当てる |
| 地震と地図・日次履歴 | 一つの受理結果から複数 store を更新 | 観測寄与と必要履歴を U-Q に統合し、地図はそこから射影 |
| VPBS50 と VPOA50 | 速報カードの canonical 置換とalias・取消記憶 | U-B に同居 |
| 火山三系列と VFVO53 待機batch | 警報・噴火・降灰に関連する取消と割込み | U-V に同居。batch自体はN |
| 台風解析と確率 | 独立した意味sliceを表示時に結合 | U-Y に同居し、根拠のある操作だけを対象sliceへ適用 |
| 受理結果と通知 | 保存状態と通知予定が別に進み得る | intentを発生元単位へ同居 |
| 全分野の画面 | 複数状態から表示を構成 | 保存不要の純粋な射影。全分野同時保存を要求しない |

重要な根拠は、PM:406–453、`src/engine/messages/vpws50-state.ts:1016`、`src/engine/monitor/display-sink.ts:266`、`src/engine/display/standby-state-store.ts:3337` だ。

定期 tick が複数単位の期限を同時に迎えることは、複数ファイルの原子性を必要としない。それぞれの単位を直列に更新し、snapshot は runtime の一時点の組合せから作る。

復旧後の単位間 checkpoint 世代が異なることも許容する。各単位の保存世代と鮮度を示し、全体で一つの保存時点だったと偽らない。

P3 の追加実装で新しい横断不変条件を発見した場合は、Q13 を根拠付きで再開する。file journal を先に作って解決してはならない。

### 4.5 保持上限

現行の開始基準として次を採る。active の有効期限と tombstone retention は別欄で扱う。U-W の 16 MiB および U-F の 32 MiB 縮退では、拒否記録の unavailable 自体が収まらなければ lastKnown を落として保存し、なお収まらなければ state を変更せず decision=capacityExceeded で拒否する。

| 対象 | 件数・保持基準 |
|---|---|
| EEW | familyごと最大512 subject。再起動復元なし |
| 地震 | 最大1024 EventIDを基準（P3-SEISMIC-EVENT-LIMIT-001 で 512 から改めた）。日次履歴は別の有限期限を明示（強震保持は P4-QUAKE-RECORD-001 で外した） |
| 長周期 | 最大256 subject、gate retention36時間 |
| VPWS50 | 全国base1、partial（normal 384・training/test 64） |
| VPWW56 | 最大128 subject。active も解除・取消の記憶も発表から 48 時間（作者の答え 2026-12-23「先に 48 時間、後で統合」、P4-LANDSLIDE-48H-001） |
| VPWP50 | 最大512 subject、7日 retention。194 periodの正常系列を必ず扱う |
| 津波観測 | VTSE51/52それぞれstation最大3,072（P3-UNIT-T-CAPACITY-001）とfamily watermark |
| 竜巻 | 最大128 subject、36時間 retention |
| 熱中症 | 最大256 subject、3日 retention、activeは対象日で評価 |
| 台風解析 | 最大64 subject、tombstone7日。毎時の報の後も、前の予報を元の報の発表から 12 時間まで持つ（P4-TYPHOON-FORECAST-001） |
| 台風確率 | 最大64 subject、7日 retention（P3-C14-PROB-FACTS=A、作者裁定2026-10-13） |
| 火山 | 各family最大128 subject。alert30日、eruption2日、ashfall7日の取消記憶 |
| 洪水 | 最大512 subject、36時間 retention |
| VFVO53 batch | 最大20件、quiet8秒、maxWait90秒を互換開始値 |
| 通知 intent | §6の件数・byte・期限上限 |

根拠: RF:139、RF:146–154、RF:398–569、RF:571–573、`src/engine/messages/vpws50-state.ts:34`、`src/engine/messages/tsunami-state.ts:37`、`src/engine/messages/volcano-vfvo53-aggregator.ts:40`。

容量の拒否（capacityExceeded）の後の扱いは P3-CURRENCY-COVERAGE-001（2026-10-15 作者裁定）で改めた。対象は U-E・U-T・U-Q・U-W・U-F の 5 単位。view に出ている記録の更新が入らないとき、U-T・U-Q は記録に印（unavailable：理由と拒否した報）を足して値を最終確認として残し（P3-CC-AC03）、U-W・U-F は上の lastKnown 付きの印のままとする。印を付けない拒否（新しい subject、byte の超過、U-T の観測、上の最終段の拒否）では state を変えず、その unit／operation の確認状態を理由 capacityExceeded の未確認にし、unit を覆う回復の証拠（coverageVerified）が来るまで時間・再起動・別 subject の採用では消さない（P3-CC-AC02・P3-CC-D-CLEAR）。残る古い情報は最新としてではなく最終確認・網羅性未確認として示し、§5.2 の「古い current を新報として保持しない」をこの印と未確認で満たす。
### 4.6 保存単位の統合契約

各保存単位に統合契約 `I-U-*` を一つ置く。契約を所有するのは統合担当、実装を所有するのはその単位の担当者とする。P2 対象は P2 着手前、残りは各 P3 単位の実装前に凍結する。

| 統合契約 | 組み立てる意味モジュール | 単位内で一緒に確定するもの |
|---|---|---|
| I-U-E | M01 | 実行中 EEW と期限付き intent の区別。保存から active EEW を作らない。eew.forecast を受けている dmdata の接続では、VXSE43 を host で捨て U-E に渡さない（`P3-EEW-DROP43-001`） |
| I-U-Q | M02・M03 | 地震・長周期の関連付け、取消、保持根拠、履歴、intent |
| I-U-T | M04 | 警報、独立した観測系列、station、取消・復元の coverage |
| I-U-N | M05 | 現況と説明報の区別、現況取消、intent |
| I-U-W | M06 | 全国 base、partial、VPNO50 終了、watermark |
| I-U-L | M07 | 官署×type の更新・取消。他官署を消さない |
| I-U-F | M08 | subject・period・gate-only・正常 empty・容量超過 |
| I-U-B | M17 | VPOA50／VPBS50 の置換、alias、取消記憶、lifecycle |
| I-U-M | M09・M10・M18 | tornado・heat・短命情報の独立 slice と期限、intent |
| I-U-Y | M11・M12 | 解析・確率の独立 slice、identity、各取消・期限 |
| I-U-V | M14・M15・M16 | 三系列、火山 identity、取消、VFVO53 batch 終了、intent |
| I-U-R | M13 | EventID、河川・区間・station、unknown、取消・期限 |

各契約は次を一つの公開境界で定める。

- 入力の route・family・subject から、更新対象 slice と保存単位を決める対応。
- 単位全体の `UnitState／PersistedUnit／UnitView` と、唯一の codec。
- gate、意味更新、取消記憶、intent、公開 outcome の整合条件。
- 複数 subject の受理方針と、各 subject の decision。
- batch・期限・復元結果・保存 ack による遷移。
- 正常、訂正、取消、旧報、復元直後の続報、容量境界の系列。

**複数 subject の既定方針は一入力内で原子的に適用する**。一部を不正として拒否すべき入力では、残りだけを変更しない。ただし、正常な重複・旧報の subject が `unchanged` となり、他の正常 subject が変化することは拒否と同一視しない。

family に独立 subject の部分受理が必要な根拠がある場合だけ、統合契約に対象・根拠・拒否時の残存状態を明記する。部分受理でも、runtime の単位参照交換は一回、保存世代は一つとする。VFVO51 の複数火山報は、火山ごとに新旧を決める（作者 2026-12-23、P4-VOLCANO-RECORD-001。根拠は、1 つの火山が古いだけで残る 13 火山の警報が出ない事。食い違う火山は手元の記録を残す）。

個別意味モジュールは純関数として先行検証できる。ただし単位の完了は、組立て reducer・codec・取消と復元・出力まで接続した時点とする。コードの分割を別保存単位や複数 commit の根拠にしない。§4.4 の SQLite・commit journal 不要という結論は維持する。

## 5. 一電文の経路と結果型

### 5.1 入力経路と運用区分

```text
自プロセスで取込時刻・入力連番・取得起源を確定
  → frame／REST body の byte・外形検査
  → 有界 mailbox
  → decode・展開・全文 XML parse
  → metadata・運用区分・特殊値・意味入力を確定
  → route／family／運用区分付き subject／保存単位を確定
  → gate
  → 対象単位の reduceUnit
  → runtime が次状態・保存対象世代・dirty 状態を一回の遷移として採用
  → 採用後の状態から表示・intent・公開 outcome を射影
  → 対象単位の非同期 checkpoint を予約
  → 非同期 checkpoint
  → 保存 ack を runtime 入力として処理
```

取得起源 `live／recovery／replay` と運用区分は別の必須契約とする。

```ts
type Operation = "normal" | "training" | "test";
```

- `live` は現在の購読から得た電文。自プロセスの取込時刻を受信時刻とする。
- `recovery` は過去状態を充足する取得。取込時刻と元報の発表・対象時刻を分け、現在受信した新報として扱わない。
- `replay` は固定時計と manifest を持つ検証入力。ただし `fleq watch`（手で試す）は実時計と呼び手が渡す headType を持つ。意味更新・intent 生成・射影は製品と同じ経路を通す。外部配送の無効化、試験専用保存先、実 adapter 使用を試験ごとに明示する。性能・保存・personal 検収で対象負荷を無効化した結果を製品条件の合格に使わない。
- `replay` や試験 harness からの入力であることを、電文の `operation:"test"` と同一視しない。

運用区分の判定源は `head.test`、本文の `Control.Status`、envelope の運用区分 metadata とする。B03 は取得時の値と存在状態を保持し、B04 が本文との照合後に区分を確定する。本文を読まず envelope の区分だけで意味状態を更新しない。

| 判定源 | 解釈 |
|---|---|
| `head.test=false` | `normal` と整合 |
| `head.test=true` | `training／test` と整合するが、二者を単独では識別できない |
| `Control.Status`、envelope の Status | 定義済みの通常・訓練・試験の値を、それぞれ `normal／training／test` へ正規化する |
| 形式上存在しない情報源 | `notProvided`。通常扱いの根拠にはしない |
| 当該入力形式で必須の情報源の欠落、不正値 | `rejected` |
| 存在する情報源どうしの矛盾、区分を一意に確定できない入力 | `rejected` |

対応する入力形式ごとに、必須 field・許可値・形式上存在しない field を B03/B04 契約で固定する。生 XML fixture に存在しない `head.test` を捏造しない。一方、必須 `Control.Status` の欠落を「情報源なし」として通さない。

拒否 reason は少なくとも `operationMissing／operationInvalid／operationMismatch／operationAmbiguous` を区別する。診断には判定源ごとの値・存在状態を有界に残す。矛盾時に true 優先・本文優先・通常への fallback で受理しない。

確定した区分は、出典 `ReportRef`、意味入力、subject identity、current、gate／watermark、取消記憶、batch、相関、通知 intent、公開 outcome、full／summary view、checkpoint と復元候補へ伝播する。通常・訓練・試験は同じ保存単位内の別 subject 空間とし、相互の取消・重複抑制・置換・coverage 充足を禁止する。保存単位・保存ファイルを区分ごとに増やさず、既存の件数・byte 上限は三区分の合計に適用する。

既存 checkpoint・移行入力で区分を確認できない場合、通常へ補完しない。根拠付きで変換できるものだけ移行し、判定不能部分は移行未確認として報告する。復元でも元の運用区分・通知期限を維持する。

`--test` による受信採否は Q7 で互換必須と裁定済み（§11.2、2026-09-14）。**training／test の電文では音を鳴らさず、区分付きの desktop 通知だけを出す**。これは Q7 の後に R28＝A（2026-09-23）で決まり、Q-NOTICE で閉じた（P2-EEW-UNIT-001 の P2-A4-D07＝A と questionResolutions Q7、配送側の正本は P2-NOTIFICATION-DELIVERY-001 の P2-A7-D07＝A）。通知・表示では区分を必ず明示し、実災害の警報と識別できない表現にしない。

`recovery` は同じ parser・gate・reducer を用いるが、途中結果を §10.5 の候補状態へ適用する。履歴報から途中の音・desktop intent・受信演出を作らず、中間 current を公開しない。取り直しの最後に、いまも有効な引上げと、通知した報の取消（報ごとに 1 回）だけを、§16 の H27・H19 に従って知らせる。採用は runtime の型付き入力で行う。（§16 で改定）

保存待ちは電文受理の完了条件にしない。直列化するのは状態遷移であり、I/O 中も次入力を扱う。I/O callback が current を直接変更することは禁止する。

`unchanged／rejected` では業務状態の参照と意味 revision を変えない。診断更新は別に許す。通知だけ・保存対象だけの変更も、その変更に従って結果型と世代へ反映する。変更しない枝は参照共有し、変更判定の全状態 clone・stringify と、受理 stack での外部 consumer 呼出しを禁止する。

P1 で三判定源の組合せと欠落・不正・矛盾を検証する。P2 で同じ EventID の通常／訓練 EEW の交差更新・取消・再起動を、P3/P4 で訓練津波の full／summary・復元 intent・表示区分を検証する。manifest の receive step は期待区分または期待拒否 reason を必須にする。

### 5.2 結果型

概念型を次に固定する。

```ts
type Step<S> =
  | {
      kind: "unchanged";
      reason: "duplicate" | "stale" | "noChange";
    }
  | {
      kind: "rejected";
      reason: RejectionReason;
      diagnostic: DiagnosticRef;
    }
  | {
      kind: "changed";
      next: Readonly<S>;
      change: "semantic" | "revisionOnly" | "deliveryOnly";
      notices: readonly DisplayNotice[];
      intents: readonly NotificationIntent[];
    };

type Effective<T> =
  | {
      kind: "active";
      value: T;
      source: ReportRef;
      validUntil: number | null;
    }
  | {
      kind: "inactive";
      cause:
        | { kind: "released"; report: ReportRef }
        | { kind: "cancelled"; report: ReportRef }
        | { kind: "noActiveItems"; report: ReportRef }
        | { kind: "expired"; source: ReportRef; expiredAt: number };
    }
  | {
      kind: "unavailable";
      reason: UnavailableReason;
      source: ReportRef | null;
      lastKnown: T | null;
      affectedScope: AffectedScope;
    };
```

重要な区別:

- 正常な newer report に有効 period がない場合は `changed → inactive/noActiveItems`。watermark を残し、旧 current を除く。
- 正当な newer report の意味は確認できたが扱える容量を超える場合は `changed → unavailable`。古い current を新報として保持しない。
- identity・日時・構造を信頼できない場合は `rejected`。それを利用して watermark を進めない。
- 無変化に見える受理済み訂正でも、通知や revision 記憶が変われば `changed` だ。
- 期限切れは解除報ではない。`expired` を「解除」と表示しない。
- 起動直後の未充足状態を `inactive` にしない。
- diagnostics の更新は `rejected` でも可能だが、業務 current の更新とは区別する。

確認済みの区別: `src/engine/display/weather-warning-forecast-active-reducer.ts:62`、`test/engine/telegram-foundation/phase0-manifest.ts:58`。

### 5.3 保存の状態型

保存単位ごとに、メモリ上の世代と保存確認済み世代を分ける。

```ts
type SaveProgress = Readonly<{
  currentGeneration: number;
  savedGeneration: number | null;
  savedCapturedAt: number | null;
  savedAckAt: number | null;
  dirtySince: number | null;
}>;

type PersistenceStatus =
  | (SaveProgress & { kind: "saved" })
  | (SaveProgress & { kind: "pending" })
  | (SaveProgress & {
      kind: "failed";
      stage: SaveFailureStage;
      reason: string;
    })
  | (SaveProgress & {
      kind: "uncertain";
      attemptedGeneration: number;
    });
```

- `currentGeneration` は保存対象が変わるたびに進める。意味 revision と同一ではない。 復元済み世代gはcurrent=saved=gから始め、復元時の期限回収で保存内容が変わればcurrentだけg+1とする。emptyは世代0だが無発令確認済みではない。
- `savedGeneration` は §5.7 の完了を確認した世代。試行開始や rename だけでは進めない。
- `savedCapturedAt` はその世代の状態を切り出した時刻、`savedAckAt` は保存完了を確認した時刻。ack 時刻までの状態が入っていると誤認させない。 復元確認は過去のack時刻の証明ではないため、復元時はenvelopeのcapturedAtを引き継ぎsavedAckAt=nullとする。
- `dirtySince` は、保存確認済み世代に含まれない最初の更新時刻（同一runのclock.monotonicMs）。後続更新で先送りしない。
- 保存中に新しい更新が来た場合は、その試行に含まれない最初の更新時刻を一つ記録する。古い ack 後はこれを次の `dirtySince` にする。電文ごとの時刻列は保持しない。
- `saved` は保存対象について `currentGeneration === savedGeneration` のときだけ使う。

時刻は表示用の絶対時刻と、同一プロセス内の待ち時間計算用単調時刻を分けて記録する。再起動をまたいで単調時刻を比較しない。

### 5.4 Q2=B: 保存不能時

1. 受信、意味判定、最新状態への更新、画面配信を続ける。
2. 常設状態領域に「未保存」を出し、影響単位、開始時刻、最終保存時刻を確認可能にする。
3. 影響するカードにも未保存を識別できる印を付ける。
4. 原因が解消するまで、保存待ち入力列を無限にためない。単位ごとの最新 state と、書込み中の一世代だけを保持する。
5. 通知は §6 に従う。保存の障害の間（失敗・結果不明・保存されない）も、すべての通知を、保存を待たずに鳴らす（2026-10-22 の作者の裁定〔統合担当の記録〕、H48、`P3-NOTICE-LEDGER-001` の P3-NL-AC07 の (3)）。鳴った直後に再起動すると、もう一度鳴りうる。未保存 intent は crash で失う可能性を明示する。（§16 で改定）
6. 復帰時は dirty 単位の**最新状態を一括して順に保存**する。受信した電文を一件ずつ再演算する意味ではない。
7. 「一括保存」は全単位の同時 commit を意味しない。保存が済んだ単位から状態を更新する。
8. 保存失敗を接続正常表示だけで覆い隠さない。

### 5.5 未保存中の取消と tombstone

保存故障中も、取消は通常と同じ reducer を通す。

- `clearCurrent` は対象 current を除き、tombstone を残す。気象の取消もこれに当たる（P4-WEATHER-HISTORY-001）。
- （P4-WEATHER-HISTORY-001 で廃止）
- VPNO50 の区域終了は U-W 内で記録し、全国 base・partial を通じて終了済みの特別警報を再露出させない。
- 取消された危険情報の未配送 intent を失効／置換する。同じ変更に取消通知の intent があれば同居させる。
- 書込み中の古い世代が完了しても、取消後の current を上書きしない。その単位は最新世代が保存されるまで dirty のままだ。
- tombstone を保存する前に、古い current だけを「復旧用の正常値」として保存し直さない。
- tombstone と必要な履歴の回収は family 契約による。未保存の取消記憶を容量確保のために無言で捨てない。

保存不能が長引いて保持上限に達した場合は、当該単位を `unavailable` とし、保持できなかった範囲を示す。上限を外すこと、古い current を平常の確定状態として使い続けることは認めない。

### 5.6 再起動後に失うもの

保存済み checkpoint 以降の変更は失い得る。取消、訂正、正常 empty、通知 intent の追加・完了も含む。

journal がないため、再起動後に**実際に失った電文の完全な一覧は分からない**。推定値を実測件数として出さない。

起動時は各単位の保存検証結果を一度だけruntimeへ渡し、保存世代を引き継いでから期限を評価する。unavailableは理由を残す。読めないslotは上書きせず、次の保存の時に名前を変えて残し、保存を続ける（P4-CHECKPOINT-UNREADABLE-001）。次を行う。

1. 各単位の有効な保存世代を検証する。
2. 絶対期限を、接続先の時刻で直した現在時刻で評価し、期限を再延長しない。補正の根拠が無いときの扱いは §16 の H42 の未定に従う。（§16 で改定）
3. 保存時点以降の欠落可能区間と、復旧・照合が済んだ範囲を表示する。
4. 取消を失った可能性がある復元値は、出典・保存時刻付きの「復元した前回情報」として扱う。
5. 部分的な新報で全単位を確認済みにしない。官署・subject・系列ごとに充足を進める。
6. REST で coverage を証明できる範囲だけを再確認する。
7. 古い危険情報を表示する必要がある場合も、確認済み current の色・文言と区別する。
8. 全状態喪失を正常 empty として扱わない。

この契約は未保存取消の喪失を防ぐものではない。喪失を許容した Q1/Q2 の下で、喪失の可能性を現在情報と混同しないための契約だ。

### 5.7 原子的 JSON と成否不明

保存は次の順だ。

```text
対象単位の最新世代を encode
  → 空いている側のslot用tmpへ書く
  → file sync
  → close（この後、読めないslotがあれば名前を変えて残す。もう1つのslotの分は、renameの後・directory syncの前でもよい。P4-CHECKPOINT-UNREADABLE-001）
  → 同一filesystem内でrename
  → directory sync
  → 世代・hash付き保存完了をruntimeへ通知
```

2スロット交互保存と tmp→rename は併用する。単一置換だけの案に対し、直前の検証可能な写しを一つ残せるためだ。世代選択は二つの envelope 内の世代とhashで行い、別 manifest は作らない。

| 位置 | 契約 |
|---|---|
| encode失敗 | 現在のメモリ状態を巻き戻さない。型／容量／保存障害を区別し、未保存またはunavailableを示す |
| write／sync／rename前失敗 | 保存成功としない。最新stateを保持して再試行する |
| rename後・ack前 | `uncertain`。当該単位の次の上書きを止め、2slot の世代・hash を再照合する。停止未確認の filesystem 操作が残る間は全体 writer を占有する。操作終了後の照合失敗は §5.8 の当該単位の再試行待ちとし、正常な他単位の保存を妨げない |
| directory sync失敗 | 保存完了を確認できたとは扱わない。再試行・再照合する |
| 再読込みで試行世代を確認 | 必要なsyncを再確認し、保存世代を進める。メモリのより新しい世代は維持 |
| 旧世代しか確認できない | 最新メモリ世代を改めて保存する |
| 読込み結果が矛盾／未知schema | 自動合成しない。読めないslotは名前を変えて残し、当該単位の保存を続ける。読み取りの命令そのものが失敗した時だけ、その起動の間は保存しない（P4-CHECKPOINT-UNREADABLE-001） |
| 保存後にview生成失敗 | 保存を取り消さず、その分野だけを、FlEq を起動し直すまで、最後に送った中身のまま未確認で送る（新しい画面の緊急地震速報だけは、終わった地震を外す）。ほかの分野の公開は続け、端末・通知・音で 1 回知らせる（P4-REPORT-FAULT-001 の AC06） |

起動時に新しい側が破損し古い側だけ読める場合、古い側を読み込めることと、最新状態が復旧したことは別だ。「古い世代へ退避した復旧」として欠落可能性を示す。（診断の 1 件は P4-CHECKPOINT-UNREADABLE-001 で足した。画面で示す事は、その契約の範囲の外）

Pi の filesystem・媒体での停電耐性は未確認だ。rename の原子性と、電源断後に残る保証を同一視しない。


### 5.8 保存の期限・公平性・未保存区間

Q1 の「最後の未保存更新は最長 3 秒ぶん」は、保存開始までの期限ではない。**正常な保存環境では、各 dirty 更新の発生から 3 秒以内に、その更新を含む世代の保存完了を確認する**。

disk full・I/O 停止・成否不明中にも成立する電源断保証とはしない。未達時は Q2=B に従い最新表示を続け、影響単位と 3 秒を超える未保存区間を明示する。

実行中の writer の in-flight は保存単位ごとに 1 件とし、単位ごとに最新 dirty 参照、`dirtySince`、`retryAfter`、連続失敗回数を持つ。§5.8 の 2 の選択と停止未確認の操作の範囲は単位の中に当たる。失敗単位が即時再選択され、正常単位を永久に待たせることを防ぐための最小状態であり、別 queue や journal は作らない。

1. 新しく dirty になった単位は直ちに試行可能とする。後続更新で `dirtySince`・保存期限・失敗待ちの `retryAfter` を延長・初期化しない。
2. writer が空けば、**dirty かつ現在時刻が `retryAfter` 以上の単位のうち、最古の `dirtySince`** を選ぶ。同時刻なら固定 UnitId 順とする。intent の存在だけで他単位を無制限に追い越さない。
3. 選択時点の最新世代を capture して encode する。予約時の古い state を後で保存しない。
4. `reservedAt／capturedAt／writeStartedAt／ackAt`、対象世代、試行 ID を記録する。更新を包含する世代の ack までを 3 秒判定に用いる。
5. 終了が確認できた失敗は、失敗確定から **1、2、4、8 秒、その後最大 10 秒**を空けて当該単位だけ再試行する。encode 例外・単位固有の書込み失敗・再照合失敗を含む。`dirtySince` は失敗時刻へ置き換えない。
6. 確認済み成功で当該単位の失敗回数と再試行待ちを解除する。古い世代の ack は保存進捗だけを更新し、新しい current・取消・intent を巻き戻さない。
7. 試行可能単位がなければ最も近い `retryAfter` まで待つ。busy loop を作らず、新しい正常単位の dirty 発生では選択を再評価する。
8. 未保存年齢 3 秒超で `checkpointOverdue` を示す。接続正常を保存正常の代用にせず、失敗単位と正常単位の期限超過を別々に計数する。

`retryAfter` は実行時の再試行制御であり、業務状態・出典時刻ではない。再起動時は復元した状態から保存要否を再評価し、前プロセスの単調時刻を再利用しない。

一試行の監視期限は暫定 10 秒とする。停止を確認できない filesystem 操作は、timeout だけで writer から取り除かない。実行中は当該単位に新しい書込みを重ねず、当該単位の保存障害を表示する（通常終了の段の扱いは §5.9 の段の扱いのまま）。遅延 ack は世代・試行 ID を照合する。`uncertain` の当該単位は照合完了前に上書きしないが、古い操作の終了後は、当該単位の再試行待ちを正常単位へ波及させない。

保存開始を 3 秒まで遅らせる debounce は置かない。合流は writer 待ちの最新参照への置換で行う。通常最大負荷で 3 秒条件を満たせなければ encode 量・I/O を減らして再測定する。単位追加分割や journal を自動追加せず、正常系の期限変更は Q1 の変更として扱う。

E14 に「一単位だけ永続失敗＋他単位正常」を含める。終了済み失敗の試行間隔、正常単位の 3 秒以内の保存完了、停止未確認時の書込み重複 0 を別々に判定する。凍結担当は checkpoint 担当と統合担当、時期は P2 の B07 契約前とする。

### 5.9 通常終了と保存確認

通常終了は次の順に行う。SIGINT／SIGTERM と通常の終了 command を同じ入口へ集約する。

1. **入力受付終了**：購読・新規 REST・変更 command の受付を止める。受付境界の入力連番を記録する。
2. **受理済み処理の収束**：境界までに mailbox が引き受けた待機・in-flight を処理する。受信 callback に入っただけで受付済みと呼ばない。
3. **batch 終了**：受理済み入力から残った batch・holdback を、各単位の宣言した終了入力で閉じる。VFVO53 は終了理由付きの無音 flush とし、未検証の相関を確定させない。
4. **副作用結果の固定**：通知の新規試行を止め、実行中試行を期限内で終了または無効化する。consumer の終了待ちは有界とし、未配送を記録する。以後の遅い結果が保存世代を変えない境界を確定する。この段階の終了時刻を `finalizationAt` とし、その時刻までの業務期限を適用した後、期限 timer と新たな状態変更入力を止める。以後は保存 ack と終了処理だけを扱う。`finalizationAt` より後の期限は次回起動時に評価し、最終保存対象の世代を途中で動かさない。
5. **最新 dirty 世代の保存確認**：各単位の最終世代を §5.7 で保存し、すべての対象について世代一致を確認する。通常の待ち合わせを省略して直ちに保存要求する。
6. **worker 終了**：保存結果と終了要約を記録してから worker・接続・出力を閉じる。

開始上限は、全体 30 秒、受理済み入力の収束 10 秒、batch・通知等の固定 5 秒、最終保存 10 秒、終了処理 5 秒とする。すべて単調時計で測る暫定値であり、前段の超過分を後段の上限へ足さない。統合担当が P2 の終了試験前に固定し、P3 の全単位接続後に同じ条件で確認する。

終了コードは次とする。

| code | 意味 |
|---:|---|
| 0 | 受付済み処理・batch が収束し、最終保存対象の全世代を確認 |
| 2 | 最終保存が failed／uncertain／未完了 |
| 3 | 受理済み処理または batch が期限内に収束せず、未処理が残る |
| 4 | 保存確認後の worker・adapter 終了が期限内に完了しない |

複数理由がある場合は `3 → 2 → 4` の順に終了コードを選び、要約には全理由を残す。期限超過時に exit 0 を返さない。未配送の期限内 intent は保存して再起動後の対象とし、通常終了のために全通知の成功まで待たない。

二度目の終了要求や強制終了は通常終了完了ではない。未処理件数、保存済み／最終世代、未保存範囲を可能な限り出して非正常終了する。OS の強制 kill や電源断では要約保存自体も保証しない。

## 6. 通知契約

### 6.1 基本保証

Q4 に従い、期限付き intent を発生元の保存単位に同居させる。失敗・再起動後は、送っていないと分かる intent だけを再試行する。（§16 で改定）

- 同じ通知を二重に鳴らさないことを優先する。取りこぼしは §16 の H39 のまとめに出す。（§16 で改定）
- 重複通知を許容しない。送ったか不明な通知は出し直さない（例外は H48 の 1 回の鳴らし直し）。保存できない間と、保存の待ちの上限を越えた時も、すべての通知を鳴らし、その通知の二重を許す（2026-10-22 の作者の裁定〔統合担当の記録〕、H48）。旧築との切替・rollback の短い重複窓は §6.6 の別例外として維持する（2026-10-18 レビュー判断 5）。（§16 で改定）
- exactly-once は主張しない。
- OS 通知が表示されたことや、人が音を聞いたことまでは保証しない。
- 通知失敗を理由に current を巻き戻さない。
- filter／template／CLI focus は通知条件に影響させない。

現行の通知と表示条件の分離は README にも記載される。根拠: `README.md:161`。

### 6.2 intent の最小型

```ts
interface NotificationIntent {
  id: string;
  unit: UnitId;
  subject: string; operation: Operation;
  source: ReportRef;
  transition: NotificationTransition;
  channel: "desktop" | "sound";
  payload: NotificationPayload;
  createdAt: number;
  expiresAt: number;
  nextAttemptAt: number;
  attempts: number;
  configRevision: string;
  disposition: "pending" | "delivered" | "expired" | "superseded";
}
```

- `id` は保存単位、運用区分、subject、電文識別、意味 revision、遷移、channel から決定する。区分を `payload` の任意表示 field だけへ埋めず、復元・選択・取消時にも必須値として照合する。
- SSE seq、画面ページ、process内連番だけを id にしない。
- 同一 revision の異なる受理済み訂正を区別する。
- 意図的な再通知は、業務上の再通知機会を識別する情報を含める。
- raw XML、巨大な parsed object、formatter の可変状態を保存しない。
- desktop と sound の成否を別々に記録する。`channel:"sound"` の音源は、保存単位の分野（気象／火山／地震・EEW／津波）× 段階で選ぶ。分野別根音表（`docs/specs/sound-design-system.md` §分野別根音表 v1、2026-09-17 統合済み）は新築で実装し、旧築の 5 段階 `playSound(level)` には入れない（2026-09-15 ご主人裁定 B）。Linux の再生列は旧築と同じ `ffplay → paplay → aplay` を使い、起動時 probe も同じ列を辿る（Issue #20）。probe で音を使えないと決めるのは、道具を 1 つも起動できなかった時だけで、ほかの失敗は次の通知で試す（2026-12-24 作者、`P4-NOTICE-COMMAND-001`）。 同じ試行の中で次の backend へ進むのは前の backend が何も出していない（notStarted）ときだけで、起動した後の失敗・timeout の試行の後は、次の試行を列の次の backend から始める。delivery は probe で鳴った backend から始める（2026-10-22 作者裁定、`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (3)・分岐 P3-NL-D-SOUND-BACKEND=B）。

### 6.3 試行・選択順・保存順序（保存と再試行の順序は §16 の H48）（§16 で改定）

1. reducer が意味変更と区分付き intent を同時に返し、runtime が同じ保存単位へ採用する。
2. 保存を予約し、通知は試行の開始を記録した世代の保存完了（ack）を待ってから試行する。待ちの上限は EEW・津波・最も重い音が 1 秒、ほかは 10 秒で、保存の障害の間（失敗・結果不明・保存されない）はすべての通知を待たずに試行する（2026-10-22 作者裁定、H48、`P3-NOTICE-LEDGER-001` の P3-NL-AC07）。起動の時に、読めない保存の file のために空から始まった分野と、別の版の file が在って、もう片方から戻した分野は、その起動の間、保存を待たずに試行する（P4-CHECKPOINT-UNREADABLE-001 の AC08）。
3. 空いた channel は、有効かつ `nextAttemptAt` 到達済みの intent から選ぶ。
4. 固定優先群は **通常運用の EEW → 通常運用の津波緊急 → その他**。津波緊急は大津波警報・津波警報の発令・引上げとする。区分や優先度を自由な数値設定にしない。同群は、通常運用の最も重い段（critical）を先にし、その中とほかは期限、生成時刻、intent ID の順とする。訓練・試験の通知は先にしない。同群の走っている試行は止めない（作者 2026-12-24「重い通知を先に出す」、P4-NOTICE-QUEUE-001）。例外は、満杯で最も重い段が入らない時の、最も重い段でない試行だけ（§6.4）。
5. 試行ごとに `attemptId`、AbortSignal、単調時計の timeout を与える。
6. 結果を runtime 入力へ戻し、現在の intent・区分・attemptId・期限・置換状態と照合する。
7. 有効な成功だけを delivered にして同じ単位を dirty にする。失敗・timeout は、送っていないと確定したものだけを元の期限内で再試行対象とする。sound の起動した後に結果の分からずに終わった試行（起動後の失敗・timeout・上位群の中断）は 1 回だけ鳴らし直す（H48 の 2026-10-22 の例外、`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (2)）。（§16 で改定）

正常 adapter と固定した合法負荷における、緊急 intent の生成から**初回 adapter 呼出しまでの待ち時間は暫定 1 秒以内**を開始目標とする。保存待ち・queue 待ち・進行中処理の停止待ちを含め、選択可能になった時刻から測り直さない。音の終了・人の認知までの値ではない。設定で外へ出ない緊急 intent は選択の前に終わり、数えない（`P4-NOTIFY-GATE-ABORT-001`）。

緊急 intent 到着時に下位群を実行中なら、その試行結果を無効化して abort を要求する。設定（notify・sound・mute）で外へ出ない緊急 intent は選択の前に終え、abort の理由にせず、後で設定が戻っても出さない（`P4-NOTIFY-GATE-ABORT-001`）。通常の channel timeout 満了まで待たず、既存の停止確認猶予内で処理を閉じる。外部へ既に出た音・通知を巻き戻したとは扱わない。上位群が下位群の再試行より先に選ばれること、同群・上位群の処理がある場合も初回待ちの実測から除外しないことを契約とする。

取消・置換・期限・試行 timeout でも結果を無効化し、abort を要求して論理 channel を解放する。遅い成功で delivered や別試行の結果を書き換えない。中断した intent がなお意味上有効なら（上位群の中断・試行 timeout）、sound は 1 回だけ鳴らし直し、期限は終わった時から元の長さで数え直す（生成から元の長さの 2 倍まで）。desktop と 2 回目は通知したか不明として再試行しない（2026-10-22 作者裁定、`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (2)）。

論理 channel の解放と外部実処理の停止は別だ。停止確認できない adapter は隔離・無効化し、同じ実処理へ次を重ねない。channel は新しい intent を有界に保持できるが、利用可能になるまで試行せず、期限到達で欠落を記録する。隔離中の欠落を 1 秒条件の成功として数えない。

Q7 で採用される training／test 通知は区分を明示し、通常運用の緊急通知を追い越さない。訓練音は §5.1 の開始案と Q7 に従う。

成功は adapter の送信完了であり、人が見聞きした保証ではない。保存前 crash の欠落を許容する。送信後・delivered 保存前 crash の intent は通知したか不明として出し直さない。exactly-once を主張しない。（§16 で改定）

### 6.4 期限・queue・試行上限

| 項目 | 開始値・契約 |
|---|---|
| live EEW intent | 元の生成から 15 秒以内。より早い取消・失効・置換を優先。sound の 1 回の鳴らし直しは最長 30 秒まで（`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (2)） |
| その他 sound | 元の生成から 60 秒以内。津波緊急も TTL と初回待ちを別判定。sound の 1 回の鳴らし直しは最長 120 秒まで（`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (2)） |
| その他 desktop | 元の生成から 180 秒以内 |
| sound の一試行 timeout | 暫定 10 秒。緊急到着による下位群の中断は §6.3 |
| desktop の一試行 timeout | 暫定 5 秒。緊急到着による下位群の中断は §6.3 |
| 実際の試行期限 | channel timeout と intent 残存期限の短い方。取消・置換・優先中断は先に適用 |
| abort 後の停止確認猶予 | 暫定 1 秒。未確認なら強く止める信号を 1 回送り（`P4-NOTICE-COMMAND-001`）、adapter を隔離・無効化 |
| 緊急群の初回試行待ち | 生成から呼出しまで暫定 1 秒以内。停止・dispatch の費用も含む。設定で外へ出ない緊急 intent は選択の前に終わり、数えない（`P4-NOTIFY-GATE-ABORT-001`） |
| 再試行間隔 | 失敗確定から 1、2、4、8 秒、その後最大 10 秒。元の期限を延長しない（sound の 1 回の鳴らし直しを除く、`P3-NOTICE-LEDGER-001` の P3-NL-AC06 の (2)） |
| pending intent | 保存単位ごと最大 128 件かつ 128 KiB。運用区分・channel を合算 |
| 同時試行 | channel ごと 1 件。停止未確認の実処理を別に計数し、重ね呼出ししない |
| 完了・失効記録 | family の重複判定に必要な期間だけ保持 |

timeout は adapter ごとの宣言定数であり、利用者設定を増やさない。sound 10 秒は平常時の音を途中で切りすぎない開始値、desktop 5 秒は応答不能を EEW intent の全寿命より短くする開始値、緊急初回待ち 1 秒は通常 backlog への埋没を防ぐ暫定目標だ。

停止確認猶予 1 秒を丸ごと消費すれば dispatch を含む初回待ち目標を超え得る。実 adapter の検収では合計時間で判定し、目標未達を timeout の宣言だけで合格にしない。B09 担当と統合担当が P2 前に EEW、P3 の津波契約前に津波緊急の測定条件と採用値を凍結する。

満杯時は期限切れ・superseded・完了済みを先に回収する。それでも不足する場合、当該単位の intent と新 intent の間で、試行を始めた最も重い段、待機中の最も重い段、試行を始めたほかの段、待機中のほかの段の順に残し、同じ組の中は §6.3 の同じ順序を適用し（2026-12-25 の統合担当の決め（配送 4 の総合レビューの P1-2）、P4-NQ-AC03 (3)。津波の分野の中は、期限・生成時刻・ID の遅い順のまま。緊急地震速報の分野の中は、P2-EEW-UNIT-001 の Q-NOTICE.capacity のまま、下位群だけを外し、同じ群は外さない）、下位群を保持したまま収容可能な上位群を拒否しない。必要な件数・byte 分の下位候補を外し、欠落理由・件数を記録する。停止未確認の実処理を回収済みと偽らない。他保存単位を同期 commit するための追出しは行わない。

新報というだけで旧 intent を全削除しない。取消・解除・意味上の置換は意味モジュールが決め、区分をまたがない。recovery 履歴から新しい期限付き intent を作らず（取り直しの最後に作る、いまも有効な引上げと、通知した報の取消の intent は §16 の H27・H19 に従う）、復元後の再試行も元の `createdAt／expiresAt` を使う。（§16 で改定）

E21 で通常 backlog・再試行・満杯・通常試行中に津波緊急／EEW を投入し、選択順、初回待ち、実処理停止、欠落、遅い成功の無効化を検証する。

### 6.5 non-durable family

EEW、一般解説、VFVO53 などは、currentを復元しなくても、期限内の未配送 intent は保存対象にする。

復元 intent を配信する場合は、保存されている出典と期限を使い、「受信済み報の通知を再試行している」ことを区別する。intent から active current を生成してはならない。

期限切れ、既知の取消、置換済み、設定上の無効化に当たる intent は再生しない。停止中・未保存中の取消を把握できない可能性は §5.6 の復旧状態として残す。

### 6.6 旧築との handoff

通常 shadow は通知・音を停止し、生成された intent の比較だけを行う。長期間の shadow intent を、切替時にまとめて再生しない。

Q4 の優先順位から、切替は短い重複窓を許す手順を推奨する。この窓は H48 の別例外として維持する（2026-10-18 レビュー判断 5）。（§16 で改定）

1. 新築の追従、保存、通知 adapter、設定を確認する。
2. 切替対象となる受信時刻／電文の境界を記録する。
3. 新築の通知を有効化する。対象は境界以後と、明示した短い引継ぎ窓だけにする。
4. 旧築で `notify all:off`、続いて `sound off` を行う。
5. 両設定が反映されたことを確認する。
6. 旧築は受信・状態更新を継続する。

確認済みのコマンド: CMD:81–90、CMD:195–203。

rollback は旧側を先に有効化し、新側を止める順序を基本とする。どちらも二プロセス間の原子的な通知 handoff ではない。重複・失敗・切替窓を記録する。

## 7. 実行構成・mailbox・EEW 遅延

### 7.1 初期構成 A

| 実行場所 | 責務 |
|---|---|
| Node main（公開担当） | 接続、軽いcontrol frame、実行場所への振り分け、mailbox、workerが返すviewからのsnapshot射影、HTTP/SSE、通知adapter、checkpoint書込み権の配分、小さい端末出力、health |
| 常駐 engine worker 4本 | urgent（急ぐ unit: U-E・U-T・U-N・U-V）・seismic（急ぐ unit のうち U-Q）・weatherCurrent（U-W）・deferred（U-Fなど急がないunitと、readyでないheadTypeの入力）。各workerが自分のunitのdecode・展開・XML parse、意味状態、reducer、期限処理、view生成、checkpoint encodeと書込みを行う |
| 非同期I/O | checkpoint、ログ、採用したexport。完了はtyped入力へ戻す |
| 開発機Chrome | 完全snapshotの受信、scene、地図・カード描画 |

worker は電文ごとに生成しない。Node の worker 数だけで全体のメモリ上限や障害隔離を保証しない。

確認済みの現行課題:

- `ws-client` は `onData` 前に normalize を行う。
- body decode は同期 gunzip/unzip を使う。
- `requireTelegramMeta` は normalize を呼び直す。
- 一部の電文では通常 tree と特殊値用 tree の二つを作る。

根拠: `src/dmdata/ws-client.ts:527`、`src/dmdata/telegram-body.ts:8`、`src/dmdata/telegram-ingress.ts:217`、`src/dmdata/telegram-parser.ts:780`。

### 7.2 入力上限と計数

| 対象 | 開始上限 |
|---|---:|
| 入力mailbox全体 | 128件かつ16 MiB |
| 通常入力の利用枠 | 120件かつ14 MiBまで |
| 残り予約 | 緊急入力・必要control用8件／2 MiB |
| workerへの通常data in-flight | 実行場所ごとに1件 |
| 単一WS frame／REST本文 | 8 MiB |
| 展開後本文 | 10 MiB |
| REST同時本文取得 | 2件。mailbox creditを使う |
| checkpoint書込み | 単位ごとに1件in-flight、各単位に最新dirty参照 |
| workerからmainへ送る待機view | workerごとの未完了要求の返信分。返信1件に変わったunitのview各1枚 |

mailbox の計数には、待機中と worker へ渡した未完了入力を含める。`postMessage` 済みだから計数から外すことはしない。

encoded frame の byte、展開後 byte、parsed state の予算は別々に記録する。queue 16 MiB はプロセス RSS の上限ではない。

最大の既存 XML は以下だ。

| fixture | 実ファイルbyte |
|---|---:|
| `15_18_01_250630_VPWS50.xml` | 4,567,490 |
| `81_09_01_260605_VPWP50.xml` | 2,268,084 |
| `76_01_01_200630_VPTA50.xml` | 1,850,328 |

既存の展開後上限は10 MiBだ。一方、現行 REST 本文取得には4 MiB上限があり、最大 XML をそのまま収められない。このため新築は入口ごとの上限を揃え、envelope化後も最大正常fixtureが通ることを P1 で確認する。

根拠: `src/dmdata/telegram-body.ts:4`、`src/dmdata/rest-client.ts:328`。

小さいframeはmainで外形を確認し、大きいdata frameはraw bytesのままworkerへ渡せる境界にする。外形JSONをどこで読む場合も、全文のJSON parseは一回とする。mainに大型XMLのdecode・normalizeを残さない。

### 7.3 queue 満杯時

1. 容量を超える入力を無制限に受け付けない。
2. 自分が所有する入力接続を停止／切断し、過負荷を表示する。
3. 最後に取り込めた入力、欠落が始まった時刻、購読範囲を記録する。
4. 待機列を排出し、低水位へ戻ってから再接続する。
5. REST補完は権限とcoverageを確認できた範囲だけにする。
6. 回復できなかった範囲を「未回復」として残す。
7. 状態型・snapshotには小さい障害表示用の予約予算を確保する。
8. 旧築の接続やqueueを操作しない。

有限queueとjournalなしで任意burstを無欠落処理する保証はない。通常の合法流量で満杯が繰り返される場合は、過負荷処理が動いたとしても検収不合格だ。

### 7.4 優先順位と決定論

入力側の固定優先順は、必要な control・期限・保存 ack の進行を保ったうえで、**EEW 候補 → 津波警報候補 → その他**とする。通常 backlog の後ろへ緊急候補を固定しない。

- 外形 metadata で確認できる route を選択根拠にする。津波の階級判定だけのために main で XML を追加 parse しない。
- 津波候補は VTSE41 を保守的に対象とし、発令だけでなく解除・降格も通常 backlog を追い越せるようにする。本文確定後の意味処理・通知生成は各契約に従う。
- 未検証 metadata は優先処理の候補判定にだけ使い、運用区分・発令・取消の確定に使わない。確認済み training／test を通常運用の緊急入力より優先しない。
- 同一 `operation／family／subject` の順序を維持する。先行する同対象入力がある場合、その入力を飛ばして後続だけ採用しない。
- A では実行中の非中断処理を途中で追い越せない。その待ちを §7.5 の遅延に含める。
- 入力連番、受信順、実際の処理順、選択理由を比較記録に残す。検収時の選択規則を固定し、全 family に順序無関係性を要求しない。

§7.2 の緊急予約枠は EEW・津波候補・必要 control で共有し、枠を別々に増やさない。満杯時は §7.3 に従い、欠落を隠さない。

入力待ちには §9.9 E07 の上限を適用するが、緊急入力はそれに収まるだけでは合格にしない。受信から実表示までの E01、p99 250ms を優先する。津波通知の優先群は §6.3 であり、入力側で解除・降格を優先することと混同しない。

### 7.5 EEW・津波の受信から実表示までの測定プロトコル

本節を緊急表示の共通測定プロトコルとする。**IR05=A：大津波警報・津波警報も EEW と同じ p99 250ms を開始目標とする。** P2 の A/B 判定前に EEW 条件、津波を閉じる P3 契約前に津波条件を凍結し、P4/P5 では製品経路で再検収する。

測定担当が manifest を作り、統合担当が入力・時計・描画証拠・集計式を確認する。結果を見て母集団・除外条件を変更しない。

| 項目 | 固定条件 |
|---|---|
| 起点 T0 | main が完全な WS frame を受け取った callback の入口。decode 前の単調時刻 |
| 中間点 T1〜T3 | mailbox 入場、worker 処理開始、採用・公開用射影完了を対応付け、queue と処理の待ちを分離 |
| T4 | 対象 snapshot を SSE writer へ渡した時刻。送信完了とは呼ばない |
| T5 | Chrome が対象 snapshot を受け取った時刻 |
| EEW の T6 | 対象更新を反映したカードと必要な予想震度地図が初めて同時に実 paint された時刻 |
| 津波の T6 | 対象更新を反映した大カード・警報区分・必要な海岸線が初めて同時に実 paint された時刻。解除では旧表示の除去、降格では区分・色・点滅・文言の更新完了 |
| 対応 ID | run ID、input ID、operation、対象 subject、意味 revision、snapshot の streamId／sequence |
| ブラウザ | 開発機 Chrome の前景 tab。版・viewport・DPR・地図資材 hash・motion 設定を固定 |
| warm-up | 各 run の最初に測定対象と別 ID の固定入力 100 件 |
| 正式標本 | 各母集団 1,000 件を 3 run。各 run と合算を報告し、各 run が合格すること |
| 分位点 | 昇順 n 件の `ceil(p × n)` 番目。補間しない |
| 欠落 | T0 から 10 秒までに期待する実 paint がないもの。欠落 1 件でも不合格 |
| 報告 | p50／p95／p99／max、標本数、欠落数、時計不確かさ、trace 欠落数 |

EEW は次を別母集団で測る。

1. 固定した通常負荷・backlog 中。
2. 最大正常 XML の full parse 開始直後。
3. 最大正常 checkpoint encode 開始直後。
4. P4/P5 では容量縮退中、および津波同時表示中。P5 は旧築＋新築＋採用 personal の最終構成で 1〜4 を再測定する。

津波は **発令・引上げ・区域拡大**と**解除・降格**を別系列とし、各遷移を識別して報告する。各系列について、通常 backlog、大型 parse 直後、checkpoint encode 直後、EEW 同時、容量縮退を別母集団にする。容量縮退の母集団は P3 で期待値だけを固定し、測定は P4 の容量契約で行う（D-P3-6）。大津波警報・津波警報と、そこから注意報・解除へ移る期待値を manifest に固定する。軽い発令だけの集計で解除・降格を代替しない。

parse／encode 直後は開始から 1ms 後を目標に投入し、実際の T0 が開始後 0〜5ms、かつ対象処理が進行中であることを正式条件とする。投入失敗は理由付きで別記する。処理が短く条件を作れない場合は所要時間と試行を報告し、統合担当が判定前に代替条件を固定する。

各試行は既知の初期状態から開始し、後続入力が対象をすぐ置換して描画不要にする条件を避ける。burst・相互取消の正しさは別の契約系列で検証する。

容量縮退系列は、他分野の縮退中と対象分野自身の fallback を分ける。通常合法最大 manifest は E13a を満たし、危険区域の省略を T6 の軽量化に使わない。対象分野の意図的な予算超過系列だけは §8.1 の最小事実・緊急配置・省略表示・旧地図除去を T6 の期待値とする。個別詳細の取得完了を 250ms の必須経路へ入れない。

**時計対応**：

- Node と Chrome の単調時計を開始時・終了時・実行中 30 秒ごとの往復測定で対応付ける。通信の非対称遅延をゼロと仮定しない。
- 各標本を誤差込みの遅延区間 `[L_i, U_i]` とし、`p99(U_i) ≤ 250ms` は合格、`p99(L_i) > 250ms` は不合格、それ以外は未確認。
- 時計対応の区間幅は暫定 5ms 以下。超過時は測定改善を先に行い、A 合格・B 必須の根拠にしない。

Chrome の描画 trace と画面記録を対応付ける。DOM 更新・rAF callback だけを実 paint に置き換えない。保存完了・通常表示 debounce・ページ巡回を緊急表示の前提にしない。

P2 は EEW の最小実描画経路、P3 は津波の最小実描画経路、P4/P5 は製品実装を使う。背景 tab は別の復帰試験とし、前景性能へ混ぜない。§7.6 の分岐は、同じ測定定義で原因を特定した未達を根拠にする。

### 7.6 A の未達原因と parse 分離 B

§7.5 の未達、緊急予約枠の反復枯渇、期限・緊急処理の停止が確認された場合、A のまま合格にしない。health の応答だけで worker の進行を証明しない。

まず T0〜T6 と七区間計測から、待ちの主因を XML parse、checkpoint encode、射影・整形、転送・描画へ帰属させる。複合原因は別々に記録する。

**XML parse が主因の場合だけ、現在の B へ移行する。**

- 大型 XML の parse は公開担当の thread の外で行い、保存単位ごとの状態更新担当は一つのままとする。§7.1 の配置がこれを満たす。
- EEW・津波候補が大型通常 parse の待ちへ埋もれない処理経路を確保する。
- 同一 `operation／family／subject` の順序を維持し、parse 完了順で採用しない。
- 同じ電文を二つの worker で再 parse しない。
- parse 待ち結果にも件数・byte 上限を設ける。
- control・期限・保存 ack の進行を保ち、汎用 worker pool へ拡大しない。

checkpoint encode・射影・整形・転送が主因なら、§7.1 の 4 本を超える worker の追加を解決としない（4 本目は本節の末尾の別の作者裁定で足した）。不要な全量処理の除去、既存の枝共有、必要なページだけの射影、非中断処理量の縮小を先に比較する。新たな worker・journal・coordinator を必須化しない。

採用した最小修正後も §7.5 の同じ母集団で再測定する。parse 対策後に encode 直後の未達が残れば、B 採用だけでは不合格だ。成立する最小案がない場合は当該 P2 契約を **Blocked** とし、原因・未達量・試した対策を残す。津波経路を閉じる P3 でも同じ判断を適用する。

条件付き B 移行そのものは裁定済みであり、parse 起因の根拠が出た後に A/B を未決へ戻さない。異なる原因の解決案や目標変更を、この裁定に含めて承認済みとは扱わない。4 本目の seismic〔U-Q〕は、この裁定とは別の作者裁定 P3-SP-D-PLACE＝A〔2026-10-26〕で足した。観測点 30,000 の VXSE53 の非中断処理は XML parse と reduce がほぼ半分ずつで、どちらも U-Q の worker の中にあり、移せば両方とも urgent から外れる（P3-SEISMIC-PLACE-001 の AC01・Q-SP-CAUSE）。

### 7.7 その他の性能ゲート

試験条件・母集団・計数範囲・暫定閾値・判定式は **§9.9 の一表へ集約する**。本節と §10.6 に別の閾値表を持たない。

対象は backend 応答、最大正常入力、frontend 更新、RSS・allocation・FD・queue、checkpoint、書込み、固定 corpus の加速試験、Pi 72 時間、旧築への影響とする。

通常負荷・ピーク負荷・故障注入を混ぜて分位点を計算しない。故障時の継続動作を確認できたことと、通常負荷で性能目標を満たしたことを分ける。

EEW は §7.5 の測定プロトコルを使う。開始値を達成実績として書かず、計測不能・標本不足・条件未凍結を Pass にしない。


### 7.8 接続・処理進捗・意味鮮度の監視

「接続がある」「worker が応答する」「新しい意味状態が確認できている」を別々に示す。災害状態が変わらないことだけを凍結と判定しない。

既存の main・worker・SSE に次の有界な進捗値を持たせ、新しい監視プロセスは作らない。

| 観測対象 | 持つ値 | 故障判定・動作 |
|---|---|---|
| SSE 到達 | 最終有効 snapshot／名前付き heartbeat の受信単調時刻（P4 の画面は、latestVersion が null の heartbeat を数えず、snapshot は読めるかを問わず数える。P4-SR-AC01 (1)） | 45 秒無受信で stale、最大 15 秒周期の検査で検知。接続を閉じて最新 snapshot を再取得 |
| main→worker | 最古の未完了入力時刻、入力・完了件数、処理中 ID（MailboxStats の処理中の番号の一覧は P4-RECEIVE-QUEUE-001 で無くなる。処理中の 1 件は場所ごとに publisher が持つ）、次期限、最後の進捗時刻 | 未完了仕事または期限超過があり、5 秒進捗なしで stalled |
| worker 生存 | idle 時も返す小さい進捗応答 | 1 秒周期を開始値とし、5 秒応答なしで unresponsive。決めた長さ続いたら 1 回知らせる（P4-REPORT-FAULT-001 の AC07） |
| 意味対象の受理 | `operation／family／subject／影響範囲` ごとの最新候補出典、decision・reason、現在の受理出典・意味 revision | 公開 revision 比較で現在より新しい候補が `unchanged/stale` 等で不採用なら、その対象に `freshnessSuspect` を記録する。新旧不明は不明とする。解除は疑っている同じ対象・範囲を確認する正常採用、または coverage 確認だけで行う。別官署・別 subject・別区分の受理や heartbeat では解除しない。部分的新報で単位全体を確認済みにしない §5.6 の規則を通常稼働にも適用し、current を自動補修しない |
| 復元・coverage | 単位／subject／系列ごとの確認済み範囲と last-known | 未充足を正常 current に昇格させない。O04 の既知凍結系列を独立して検証 |
| 保存 | §5.3・§5.8 の世代・dirty 年齢 | 3 秒超過・failed・uncertain を接続状態と別表示 |

SSE heartbeat は **名前付きイベントを 15 秒周期**で送る。EventSource から観測できないコメントだけを監視信号にしない。heartbeat は snapshot の semanticRevision・sequence を進めず、内容 snapshot の生成や scene 初期化を起こさない。最新の worker 状態・既知の最新 snapshot 版を小さく含める。

worker 停止を main が検知した場合、main は接続・処理停止の状態を配信する。現在の災害情報は「更新未確認の最終情報」として識別し、古い情報を正常な最新状態に見せない。止まった worker が受け持つ分野と、画面の値の計算が失敗した分野は、確認の状態を未確認にして送る。1 つの分野の計算が失敗しただけでは、処理停止の状態を配信しない（P4-REPORT-FAULT-001 の AC06）。heartbeat が届くだけで worker 正常に戻さない。

worker が進まない間は有界 mailbox と §7.3 の過負荷動作を守る。ただし、停止した worker と unresponsive（上表の worker 生存）の worker の実行場所へ振り分ける入力は、その間 mailbox に入れずに拒否して件数を診断に残し、他の実行場所の受信を止めない。分野の受信の計算が 1 通の電文で失敗した時は、worker を止めず、その 1 通を、分野が断った報と同じに扱う（P4-REPORT-FAULT-001 の AC02）。自動で state を初期化したり worker を再生成して未保存状態を捨てたりしない。回復操作は通常終了・再起動の契約に従う。復帰判定には実際の進捗と、未完了仕事・期限・coverage の再評価を必要とする。

frontend が背景から前景へ戻った際は、通常の timer 発火を待たず無受信時間を確認し、必要なら再同期する。

これらの時間は、SSE は現行の 15／45 秒を継承し、worker は暫定値とする。B05・B15 担当が P2 の停止注入前に固定する。停止のない長時間無更新、新入力なし、worker busy、heartbeat だけ継続、SSE だけ停止、worker は進むが newer 候補を採用しない系列を別々に試験する。意味的な全バグを heartbeat で検出できるとは主張しない。


### 7.9 診断ログと保持

B15 は診断を次の固定 field で出す。

`timestamp／level／component／reason／runId` を必須とし、該当時だけ `inputId／unit／generation／attemptId／durationMs／count` を加える。level は `DEBUG／INFO／WARN／ERROR` の文字列で保持し、色だけで区別しない。reason は自由文ではなく列挙値とし、各単位契約が名前を固定する。unit は単位 ID（`U-*`）で書く。1 行 1 イベントとし、本文に改行を含めない。外部の行監視が 1 行を 1 イベントとして読める形を保つ。

本番の永続 sink は、運用環境の保持上限付きログ機構、または非同期の回転ファイルの**どちらか一つ**を使う。tmux scrollback だけを保存先にしない。新しい logger framework は必須にしない。

開始値は次のとおりとする。

- ログ配送 queue：256 件かつ 1 MiB、in-flight を含む。
- 一行：8 KiB 以下。本文を切った場合は省略理由を付け、必須 field と field の順序は保つ。
- 永続保持：7 日または合計 100 MiB の早い方で回収。
- DEBUG：通常無効。性能標本は電文全文のログではなく固定 field の測定記録へ出す。

queue 満杯では DEBUG、通常 INFO を先に落とし、level 別欠落数を保持する。同じ障害を無制限に積まず、最初の一件と反復件数を記録する。ERROR でも無限保持はしない。

sink 失敗は受理を止めず、main の小さい状態表示と stderr に理由・欠落数を示す（標準エラーが端末の時は、端末の書き出しの列を通す。P4-TERMINAL-OUTPUT-001）。失敗した sink 自身へ無制限に再帰ログを出さない。process 再起動を越えてログと終了要約を読めることを検証するが、電源断直前の未排出ログまでは保証しない。

token・認証 header・query の秘密値・raw XML・巨大 parsed object を通常ログへ渡さない。許可 field の射影を先に行い、例外 object の丸ごと stringify を禁止する。

B15 担当と運用担当が P2 前に形式・上限を固定し、Pi の sink と回収は P5 開始前に確認する。level、再起動後の可読性、容量回収、sink 故障、秘密値混入を契約境界として検証する。断った報の区分の値は file に書かない。§5.1 の「判定源ごとの値・存在状態を有界に残す」は、拒否の結果（ParserDiagnostic）がその入力の処理の間だけ持つ事を指し、file には理由の語だけを残す。


### 7.10 worker 内の詳細ページ射影

summary で省いた詳細の取得は、既存の B05 MessagePort を使って **worker が要求された一ページだけを射影する**。main は最新 snapshot 一枚を保持する方式を維持し、別の full view・旧版詳細・別 current を持たない。

B05 は要求の計数・取消・応答照合、B08 は現在状態からの射影、B11 は認証・HTTP 入出力を所有する。

```ts
type DetailRequest = Readonly<{ // U-F・U-W（P3-UF-PUBLIC-001・P3-UW-CANON-001）は { streamId, part, id?, revision, page }（U-W は unit: "U-W" も持つ）で、下の requestId・domainId・operation・requestedVersion・contentRevision を持たない
  requestId: string;
  domainId: UnitId;
  operation: Operation;
  requestedVersion: DisplayVersion;
  contentRevision: string;
  page: number;
}>;

type DetailResponse = // U-F・U-W（P3-UF-PUBLIC-001・P3-UW-CANON-001）は WeatherTimeseriesDetailResponse・WeatherCurrentDetailResponse に streamId を足した形で、requestId・domainId・operation・requestedVersion・observedVersion・contentRevision を持たない
  | Readonly<{
      kind: "ok";
      requestId: string;
      domainId: UnitId;
      operation: Operation;
      requestedVersion: DisplayVersion;
      observedVersion: DisplayVersion;
      contentRevision: string;
      page: number;
      pageCount: number;
      payload: DomainDetailPage;
    }>
  | Readonly<{
      kind: "error";
      requestId: string;
      reason: "invalidRequest" | "versionChanged" | "busy"
        | "unavailable" | "timeout" | "cancelled"; // U-F・U-W は cancelled を持たない（切断した要求は応答を返さず捨てる）
    }>;
```

`DomainDetailPage` は B08 の分野別公開 DTO の union とし、許可 field・行／項目境界・最大数を P4 前に固定する。任意 object・関数・raw XML・内部 state を通さない。要求の文字列長、page の整数範囲、分野・運用区分を受付時に検査する。

| 対象 | 契約 |
|---|---|
| 要求総数 | 全 client 合計 8 件。受付済みから HTTP 応答の排出・終了までを含む |
| 要求 byte | UTF-8 JSON で 1 件 1 KiB、合計 8 KiB 以下 |
| worker 内の射影 | in-flight 1 件。通常受理より下位で開始し、control・期限・緊急入力を待たせない |
| 応答 byte | wrapper を含む UTF-8 JSON で 1 応答 64 KiB 以下 |
| main の応答保持 | 最大 8 応答・合計 512 KiB。全詳細 cache に転用しない |
| client | 同時取得 1 件、保持は現在開いている詳細の現在ページだけ |
| timeout | B11 の受付から応答本文の排出まで暫定 2 秒。queue・射影・転送待ちを含む |
| worker 停止 | 新規・待機要求に 503 相当。既存 snapshot を詳細応答に偽装しない |
| 満杯 | 429 相当。client 数・要求数を増やして逃げない |
| 版不一致 | 409 `versionChanged` |
| timeout | 504 相当。既に本文送信中なら通信を終了し、不完全 JSON を正常応答にしない |

要求された `streamId` と対象内容版を射影前に照合する。worker が実際に参照した公開版を `observedVersion` として返す。他分野・保存 metadata だけが更新された場合は要求 snapshot と異なる sequence でもよいが、対象内容版は一致しなければならない。対象が射影中に変更された場合も、異版のページを混ぜず 409 とする。

取消・client 切断・timeout では request ID を無効化し、待機中なら取り除く。開始済みの処理には取消を通知し、遅い応答を廃棄する。実処理終了の確認前に worker の in-flight を解放して次の射影を重ねない。worker 無応答は §7.8 の停止判定へ渡す。

詳細が通常入力の継続で開始できず timeout する場合は取得失敗を返す。詳細を成功させるために通常受理の優先度を下げない。一方、開始済み射影の非中断区間も E01 の負荷条件に含め、64 KiB 応答上限だけで CPU 時間を保証したとは扱わない。

停止未確認の処理、待機要求、排出待ち応答はそれぞれ有界に計数する。取消通知用の別無限 queue、汎用 broker、世代別詳細アーカイブは作らない。B05/B08/B11 担当と統合担当が P4 着手前、wire 型を先行使用する場合はその前に凍結する。

## 8. 表示 API と display 像

### 8.1 API の境界と完全 snapshot

engine は現在有効な意味状態と表示に必要な事実を公開し、display は配置・操作・演出を所有する。zoom、hover、詳細の開閉、県フォーカス、ページ位置は engine の保存状態へ入れない。

SSE は差分列ではなく**完全 snapshot** を配信する。任意の 1 通だけで、全分野の現在の表示状態と、接続・保存・復元状態を再構成できることを契約とする。容量縮退がある場合も、過去の snapshot との合成を要求しない。「完全」は全詳細を必ず同梱する意味ではなく、詳細の省略範囲と取得先を含む現在表示の完全性を指す。

```ts
type DisplayVersion = Readonly<{
  streamId: string;
  semanticRevision: string;
  sequence: number;
}>;

type DisplaySnapshot = Readonly<{
  schemaVersion: number;
  streamId: string;
  sequence: number;
  generatedAt: string;
  semanticRevision: string;
  connection: ConnectionView;
  persistence: PersistenceView;
  recovery: RecoveryView;
  current: CurrentDisplayView;
  notices: readonly VisibleNotice[];
}>;
```

`CurrentDisplayView` は固定した分野 ID ごとに、意味状態と配送状態を別々に持つ。

- 意味状態は `active／inactive／unavailable`。容量縮退を意味上の取消・失効・`unavailable` へ変換しない。
- 配送状態は `full／summary`。`summary` の理由は `snapshotBudget` とし、分野 ID、元の byte 数、適用予算、版付き詳細取得の参照を付ける。
- `full` は安定した事象・カード ID、運用区分、情報種別、更新時刻、出典、復元状態、区域コードと体系、数値・時刻・件数・代表地名、有界な詳細、EEW 予想震度区域、津波予報区・警報区分、有効期限を含む。観測等の詳細を先行して個別取得へ分ける場合、その省略範囲と §7.10 の参照を明示する。危険区域の必須事実まで取得待ちにしない。 EEW は区域ごとの名前・到達予想時刻・長周期階級を、津波は VTSE41 の警告の文（WarningComment）を `full` に含む。字は電文のままで、EEW の分は保存せず、津波の文は予報の記録と一緒に保存する（P3-VIEW-ALERT-TEXT-001）。 火山の警報は VFVO50 の防災事項（VolcanoPrevention）を、洪水は浸水想定地区を `full` に含む。字は電文のままで、防災事項は警報の記録と一緒に保存し、浸水想定地区は保存しない（P3-RESTORE-DROPPED-TEXT-001）。
- `summary` は、現在有効な **運用区分・情報種別ごと**に情報種別・最上階級・対象区域数・時刻を含む。区分をまたいで最大階級や区域数を合算しない。区域数は同じ体系内の重複を除き、異なる体系の同一性を推測しない。時刻は要約を構成する意味更新の最新時刻とし、生成時刻で代用しない。未提供の階級・時刻は型付き不明値にする。training／test の識別表示を見出し・詳細の表示時にも省略しない。（§16 で改定）
- 要約の最上階級は、その情報種別の意味上の最大値とする。個々の数値・区域一覧を要約から推定しない。
- 取消後に有効情報がなくなった分野は `inactive` と空の有効項目を送る。以前の要約を残さない。

容量縮退した分野は、見出し帯相当の最小事実と「詳細は個別取得」「地図の対象範囲は省略中」を表示する。区域一覧を持たない場合、古い地図塗りを最新として残さず、当該分野の描画を外す。他分野の地図・カード・取消反映を継続し、分野別の省略表示を常に残す。ページ送りでカードが見えない状態とは区別する。

U-E／U-T の容量縮退中も緊急表示モード、EEW 宣言高、津波の左列、全体図固定、大津波警報の「今すぐ避難！」と運用区分の明示を維持する。未取得の区域別値・geometry は推測せず、省略中を示す。ただし **P4 前に固定した通常合法最大 manifest では、U-E の区域別予想震度と U-T の予報区別警報区分の配送欠落を 0 とする（E13a）**。観測詳細の先行分離または分野予算の配分が必要かを実測し、不要なら仕組みを足さない。F01=A の最終 fallback は維持するが、正常容量の不足を summary の合格条件で免除しない。意図的な予算超過系列は最小事実・緊急配置・省略表示・詳細到達を検証し、通常合法最大系列と混ぜない。

個別取得は次を契約とする。HTTP の経路名と開始値は仕様案だ。

1. `GET /api/display/domains/{domainId}/detail` に `streamId`、`semanticRevision`、`sequence`、ページ番号を渡す。任意 URL を snapshot に埋め込まず、既知の API と分野 ID から参照する。U-F・U-W（`P3-UF-PUBLIC-001`・`P3-UW-CANON-001`）は `semanticRevision`・`sequence` の代わりに `part`（U-F は `index`・`current`・`lastKnown`、U-W は `index`・`areas`・`lastKnown`）・`id`・`revision` を渡す。
2. 要求には対象分野の `contentRevision` と運用区分も付ける。応答は要求版 `requestedVersion` と実際に参照した公開版 `observedVersion`、対象内容版、分野・区分・ページ番号・ページ数を返す。一応答へ異なる対象内容版を混ぜない。型と worker 経路は §7.10 に従う。U-F・U-W は運用区分・`requestedVersion`・`observedVersion`・対象内容版を持たず、`id` と `revision` で対象の subject とその版を指す。
3. 要求・応答には streamId、semanticRevision、sequence を保持する。詳細の有効性は、対象分野の公開内容の版でも照合する。他分野・接続・保存 metadata だけの更新では対象詳細を無効化しない。対象分野の内容版が変わった場合だけ `409 versionChanged` とし、旧版保存庫は作らない。U-F の 409 の照合の単位は分野の内容版ではなく対象の subject の版で、索引ページだけが分野の内容版で照合する。
4. client は応答の request ID、対象分野、運用区分、streamId、対象内容版が現在の要求・表示と一致する場合だけ採用する。対象の取消・失効・内容変更・streamId 変更で無効化する。他分野だけの更新による sequence 差では捨てない。worker は要求時の旧版を保存・再現せず、その時点の現在状態だけから射影する。U-V・U-N の解説の本文（`P3-BULLETIN-TEXT-API-001`）は、1〜3 の欄と照合を次のように置き換える。要求は `streamId`・`part=text`・`id`（view の `subject`）・`revision`（view の `source` の `inputId`・`reportDateTimeRaw`・`controlDateTimeRaw` を順に並べた JSON 配列の文字列）を渡し、`semanticRevision`・`sequence`・`contentRevision`・運用区分・ページ番号を渡さない（運用区分は `subject` に入り、1 件が 1 応答に収まる）。応答は `requestedVersion`・`observedVersion`・対象内容版・分野・区分・ページ番号・ページ数を持たず、`id` と `revision` で対象とその版を返す。409 の照合の単位は分野の内容版ではなく対象の `subject` の版で、view に載っていない対象は `revision` を null にし、置き換えられた対象は今の `revision` を返す。
5. 版不一致・通信失敗時は最小事実を残し、「更新済み・詳細再取得」または取得失敗を表示する。無制限の自動再試行はせず、再取得操作は最新の版を使う。
6. 詳細も有界とし、宣言した行・項目境界でページ分割する。1 応答の JSON は開始値 64 KiB 以下。単一項目が上限内に表現できない場合は、該当項目と理由を明示して未取得とし、途中切断した JSON や不完全な正常値を返さない。通常合法 corpus でこの状態が出る設計は受入不可とする。
7. client は現在開いている詳細の現在ページだけを保持し、in-flight は 1 件。main は full view を保持せず §7.10 の worker 射影を中継する。要求総数・byte・応答保持・優先順位・取消・2 秒 timeout・worker 停止応答も同節に従う。詳細経路は既存 display API と同じ認証境界に置き、snapshot 配送を取得完了待ちにしない。

SVG path、DOM 寸法、HTML、CSS class、投影後の画面座標、生 XML、engine の mutable object、checkpoint 全体を wire 型へ入れない。

カード表示は現在有効な情報から決める。「津波なし」「台風なし」の空カードは作らない。`unavailable`・未保存・復元不確実性・配送縮退を「何も発令されていない」に読み替えず、状態表示として明示する。

### 8.2 意味更新・metadata 更新・scene の分離

snapshot の置換と scene の更新を分離する。

| 入力 | 更新するもの | 維持するもの |
|---|---|---|
| 現在の意味状態が変わった | 対象カード・区域・件数・詳細内容 | 無関係な対象の手動選択。配置変更は必要な範囲だけ |
| 新しい表示対象の受信通知 | §8.6 の受信演出 | 無関係なページ・scene。手動状態は同節の調停に従う |
| 接続・保存・復元 metadata だけの変化 | 状態表示と snapshot の版 | camera、hover、詳細の開閉と開いている詳細の内容、県フォーカス、ページ停止状態 |
| 同じ受信項目を含む次の snapshot | 最新内容 | 同じ受信演出を再起動しない |
| 対象の取消・失効 | 対象表示と依存する詳細・線・取得要求を除去 | 他事象の意味状態 |
| `full／summary` の切替 | 当該分野の表示・地図省略状態・詳細参照 | 他分野と障害表示 |
| viewport・緊急表示モードの変化 | 宣言値による矩形・ページ範囲 | engine current。手動ページ停止は維持する |

表示中の通知項目には安定 ID と期限を付ける。新旧 snapshot の ID 比較で新着を識別し、毎回フラッシュし直さない。

初回接続・再接続の既存項目を新規受信として一斉演出しない。現在情報を即表示し、その後の新しい項目から演出する。復元表示は維持する。

個別取得した詳細は対象分野の公開内容の版に束縛する。対象内容または streamId が変われば、開閉状態を保ったまま再取得が必要な状態にする。保存・接続 metadata や他分野だけの更新では詳細内容を維持する。これは scene の全初期化や自動再取得を意味しない。対象分野の内容版は §12.2 の保存世代と混同せず、表示内容の変更判定から得る。

scene の時計は明示的に渡す。周期フォーカス用 timer は作らない。ページ送りの timer は §8.5.5 に限定し、時計表示の更新だけで全カード・地図を再構築しない。

### 8.3 SSE・容量縮退・slow client

**裁定済み**：完全 snapshot が 1 MiB を超える場合、超過分野だけを §8.1 の最小事実へ縮退し、他分野と接続・保存・復元状態の完全配送を続ける。snapshot 超過を理由に SSE 全体を切断しない。

次の容量配分は、この保証を実装可能にする**開始仕様案**とする。

| 項目 | 契約 |
|---|---|
| 完全 snapshot | シリアライズ後の JSON 本体を UTF-8 で計数し、1,048,576 byte 以下。SSE framing は別計数 |
| 分野境界 | §4.2 の 12 保存単位に対応する固定の表示分野。保存内容そのものは送らない |
| 分野の基準予算 | 各 64 KiB。先に要約にする分野を選ぶ境。緊急地震速報・地震・津波には当てない。分野の wrapper を含める |
| 分野の要約 | 各 4 KiB 以下、基準予算の内数（例外: 気象は 158,653 byte、土砂災害は 5,497 byte まで。設定した市の種別の分。P4-HOME-AREA-CARD-001 の P4-HAC-RES-03・04）。情報種別ごとの最小事実と縮退診断を含める |
| 表示中通知項目 | §8.4 の 128 KiB 以下 |
| 共通状態・構造 | 接続・保存・復元状態、版、JSON の共通構造。最大は型から組んで数え、全体の余り 1 つで見る（P4-TSUNAMI-WIRE-001） |
| 残余 | 全体の余り 1 つで見る。値を足す契約は、script と、和が変わる時は NEW_PATH_FIXED_BOUND を、同じ commit で直す（P4-TSUNAMI-WIRE-001） |
| 同時 display client | 最大 8 接続 |
| engine→HTTP 側 | 最新 snapshot 1 個。未配送の旧版を蓄積しない |
| client ごとの送信待ち | 最新 1 個。未送信の旧版は置き換える |
| backpressure | `write()` の結果と `drain` を扱い、無制限に書き込まない |
| slow client | 排出できない状態が 5 秒続けば切断する |
| 再接続 | その時点の完全 snapshot。差分再送や履歴再生はしない |
| schema 不一致 | 非対応を明示し、未知の payload を正常表示しない |

生成手順を固定する。

1. 分野ごとに full view の byte 数を得る。総量が 1 MiB 以下なら、全分野を full で送る。
2. 総量が超過した場合、基準予算を超えた分野を、決めた順に 1 つずつ summary にし、入った所で止める。全部を summary にしても越える時だけ、残りの分野を同じ順に summary にする（作者 2026-12-23「要約にする」）。EEW・地震・津波は summary にしない。旧予算の収容保証は §16 の H37 で成り立ち直す。（§16 で改定）
3. 保護 3 分野・お知らせ・共通部の最大と、9 分野の要約の最大の和によって、縮退後の全体が必ず 1 MiB 以下になることを schema の最大値テストで確認する。
4. summary にも運用区分別の全情報種別の最小事実が収まることを保証する。三区分を合わせて既存の分野予算内とし、訓練表示や障害表示を削って収めない。文字列長・項目数・診断表現を有界にする。P4 の容量契約では E13a を先に検収し、必要な観測詳細分離・分野予算変更を固定してから F01=A の fallback を適用する。
5. 次の意味更新で全体が上限内へ戻れば full に復帰する。復帰のための周期 timer、履歴、容量探索用の全状態 clone は作らない。

基準予算は engine の受理上限・保存上限ではない。超過で意味状態を捨てない。初期の均等配分は単純な開始案であり、変更する場合は分野ごとの値・総和・合法 corpus の結果を同時に更新する。

保護 3 分野・お知らせ・共通状態の最大と、9 分野の要約の最大の和が 1 MiB を超える schema は設計不合格とする。未知の拡張 field を無制限に通したり、障害表示を削って正常配送と扱ったりしない。

遅い client・個別詳細取得・一分野の容量超過は、受信・reducer・通知・他 client の待ち合わせ条件にしない。snapshot 全体の再送も、全 DOM の再 mount を意味しない。

### 8.4 表示中の通知項目と通知契約の区別

`VisibleNotice` は、現在表示できる有期限の項目だ。音・desktop 通知の配送を担う §6 の intent とは別の view であり、display が intent の完了を記録しない。

開始上限は **64 項目・合計 128 KiB** とする仕様案だ。期限切れを除去し、容量超過は診断へ出す。任意の古い snapshot を保存して通知履歴を増殖させない。

SSE の中間 snapshot が置き換わっても、まだ有効な通知項目は次の完全 snapshot に含める。ただし、切断中に期限が切れた全演出の再現までは保証しない。通知の配送は engine の有期限 intent と §16 の H48 の再試行の規則で扱い、フラッシュの再生を通知配送保証と混同しない。（§16 で改定）

未保存・復元不確実性・GIS 未対応は災害の空カードにせず、意味の異なる状態表示として提示する。

### 8.5 全体配置・器・概要表示

#### 8.5.1 地図とカードの配置・重大度

**製品要件上確定**：

- 地図を主領域全面に敷き、左右カード列との間に地図を切る境界を作らない。
- カードと時計の面は不透明とする。地図は画面全体の層で、カードはその上の層に置く。（表示設計 spec の DS-MAP-22〔2026-11-23 13:03〕で改定。カードの透け具合を不透明に決めたのは 2026-11-12〔DS の RULINGS:33〕。:1427 の「半透明の札」の時計と、H03〔:3030〕の時計の字も、面は不透明と読み替える。:3030 は契約の表が «» で引くので直していない）
- 発令中・現在有効な情報だけを表示する。固定なのは宣言寸法であり、空のカテゴリ枠や固定数のカード枠ではない。
- ヘッダの帯は作らない。接続・保存・復元・縮退の状態は、出すものがあるときだけ地図の上に浮かせ、要る大きさだけを使う。平常時は接続の状態を出さない。（§16 で改定）
- 時計は列に場所を取らず、地図の上の真ん中に小さな半透明の札で浮かせる（暫定。位置と大きさは P4 の見本で詰める）。異常の印は、出すものがあるときだけ時計の札の横に並べる。（§16 で改定）（時計の面は :1424 のとおり不透明）
- 平常時の地図は、現在有効な情報を重ね、**同じ場所では最も重大な状態の色を採る**。（→ 表示設計 spec §19 の DS-MAP-49・50・60 で改めた）
- 重大度の色トークンを地図の塗りとカードの縁取りで共有する。カードの見出し三組も同じ意味トークンから導く。（→ 表示設計 spec §19 の DS-MAP-42・43 で改めた）

直近の地震は意味モジュールが定める掲載期間内の情報を対象とし、警報の有無だけで消さない。（→ 表示設計 spec §19 の DS-MAP-49 で改めた）

異なる災害の重なりを描画順に任せない。P4 の hazard 契約で、全表示種別・階級から比較可能な `displayRank` と色トークンへの対応表を固定する。これは表示優先度であり、異種の観測数値を同じ物理量に変換するものではない。対応漏れを暗黙の最低順位に落とさない。

**同順位の開始仕様案**は、情報種別の固定順、安定した事象 ID の辞書順とする。地図の塗り・カードの重大度順・区域 hover の代表相手で同じ順を使い、受信順や DOM 順で結果を変えない。取消後は残る有効状態から最大値を選び直す。

異なる区域体系が重なる場合は、コード対応と検証済み geometry に基づいて重なりを扱う。一部区域の警戒を根拠なく県全域へ拡張しない。細分区域の最大値を県の概要色へ集約する場合は、県内最大値の要約表示であることを凡例に示し、拡大図では元の対象範囲を維持する。（→ 表示設計 spec §19 の DS-MAP-43 で改めた）

EEW 中の陸は予想震度表示を優先し、津波は独立した海岸線層へ描く。hover 境界は強調用の別層であり、重大度の色を別の意味へ置き換えない。容量縮退分野の地理情報が省略されている場合は §8.1 に従い、その範囲の完全表示を主張しない。（→ 表示設計 spec §19 の DS-MAP-60 で改めた）（→ 表示設計 spec §20 の DS-MAP-75 で改めた）

#### 8.5.2 器の割当表

器は 4 種、見出しは帯 1 本 48px とする。以下の全種別への割当と通常の基準高は **Q5-a の推奨案**であり、P4 前に割当を完結させる。

| 器 | 概要時の高さ・表示 | 割当の推奨 |
|---|---|---|
| 通常 | 基準 214px。§8.5.3 の概要事実を表示 | 特別警報、警報級、氾濫危険、火山 L3、台風 |
| 見出し | 48px、本文なし、帯 1 本。最上階級の見出しを 1 行、右端に時刻 | 火山 L2、氾濫警戒（→ 新しい画面の川のカードは、本文も出す。P4-RIVER-CARD-001）、記録的短時間大雨、南海トラフ調査中。片側集約時は直近の地震も（→ 新しい画面では、記録的短時間大雨は P4-HEAVY-RAIN-CARD-001、火山は P4-VOLCANO-CARD-001 の複数行のカードにした。作者の答え 2027-01-02） |
| 伸縮 | 他の器・予約領域を引いた残り高さから表示行数を計算 | 直近の地震 |
| テロップ | 下段の宣言高に情報種別チップと要点を表示 | 熱中症警戒アラート、竜巻注意情報 |

未記載の種別・警戒段階・状態を暗黙に通常へ割り当てない。詳細高さは器の概要高さと別に、情報種別ごとの宣言値を持つ。見出しを本文付きへ戻して高さを増やすことはしない。

伸縮は、列の利用可能高から他の器・gap・時計・ページ操作領域を引き、見出し高・行高・footer 高から表示件数を算術で決める。残る地震項目もページ対象とし、件数要約だけで到達不能にしない。

モックの多発令例は入力上の確認情報であり、この checkout の合格実績ではない。P4 で事象 ID・件数・viewport を明示した fixture に置き換える。旧モックで件数要約に隠れていた対象を「全件表示済み」に数えず、全件が収まらなければページ送りを使う。

#### 8.5.3 器ごとの必須情報

次の表は通常・伸縮・テロップに載せる事実と、見出しから開いた詳細に必ず残す事実を定める。電文にない値は補わず、未提供・不明・未確認を区別する。

| 情報 | 通常・伸縮・テロップの必須事実／詳細で保持する事実 |
|---|---|
| 気象 | 警報の種別と対象区域、注意報の件数と種別（例外: 設定した地域のカードが高さに入らず注意報の行を「注意報 7 種」のように数だけにするときは、注意報の種別が概要から落ちる（詳細の画面が入るまでは、どこでも読めない）。それでも入らない日は警報と危険警報を区分とレベルごとに 1 行へまとめ、種別の名前もレベルも残る（レベルごとにまとめる事は作者の答え 2026-12-22、DS-WARN-41。特別警報はまとめず、警報と危険警報だけに当てるのは統合担当の決め、P4-HOME-AREA-CARD-001 の D-MERGE-STEP・AC04）。それでも入らない日は、津波の到達予想の行も概要から落ち、津波のカードで読む（作者の答え 2027-01-02、同 D-OVER）。到達予想がどちらのカードからも読めない日が在る（自分の予報区に津波が 2 つ以上重なって津波のカードの下が時計の箱に隠れる日と、通常の津波が 4 つ以上重なる日の 4 つ目から。同 AC08 (4)(7)）。概要から落ちる所は作者の裁定 2026-11-27 17:37 の形から出る統合担当の読み、H49、表示設計 spec r5 の DS-WARN-37） |
| 記録的短時間大雨などの速報 | 雨量と発表官署（→ 記録的短時間大雨のカードは、府県・場所・雨量・時刻を出し、発表官署を出さない。統合担当の決め 2027-01-02、P4-HEAVY-RAIN-CARD-001 の D-OFFICE） |
| 地震 | 発生時刻、規模・震度の提供値、津波の有無・評価（閉じた地震 24時間のカードの行には、津波の有無を表示〔「津波情報あり」など。通常の津波のカードが左の列に在る間は、固定付加文 0211 の分の「津波情報あり」を出さない（P4-CARD-HEIGHT-001 の AC03）〕で出し、評価の文は詳細で読む。最大震度 2 以下の行には、0215・0203 の「津波の心配はありません」を出さない。高さが足りない日の圧縮の形と、震源の名前の無い行では、規模と深さも出さない。H49、表示設計 spec の DS-QROW-07・08・13、P4-QUAKE-CARD-001）。未確認を「なし」にしない |
| 火山 | 最新噴火と警戒範囲。噴火情報なし・未提供を区別 |
| 洪水 | 河川・対象範囲・警戒段階。観測値不明を正常値にしない |
| 台風 | 台風の識別、解析時刻、中心・勢力など提供された現在情報。解析と確率の出典時刻を分ける |
| 熱中症 | 情報種別、対象地域・対象日、提供された指数。指数未提供なら未提供と表示 |
| 竜巻 | 情報種別、対象区域、発表時刻・有効期限 |
| 南海トラフ | 調査・評価の区分、発表時刻、提供された要点 |

**48px 見出しは上表の全事実を帯へ詰め込む対象外**とする。後日の帯 1 本裁定を優先し、情報種別・最上階級・識別に必要な地域または事象名を 1 行にまとめ、右端は時刻だけとする。下位階級の列挙や概要本文は付けない。省いた上表の事実はクリック詳細で取得・表示できなければならない。

例は「大雨特別警報 宮崎県」「線状降水帯 発生 宮崎県」「桜島 警戒レベル3」「レベル4 氾濫危険情報 鹿児島県 川内川」「日向灘 M7.1 震度6弱」とする。長い正式名称は詳細で確認できるようにし、意味の異なる状態へ略記しない。

容量縮退の見出しは別契約であり、§8.1 の情報種別・最上階級・区域数・時刻を表示する。（→ 新しい画面の気象防災速報の要約は、最上階級と区域数を出さない。P4-HEAVY-RAIN-CARD-001 の AC04 (2)）未取得の区域名・雨量等を、通常の見出し生成のために推測しない。

#### 8.5.4 見出し契約

現行の `standby-card-header` を継承する。

- 色は `container／on／band` の三組で指定する。
- 見出し下辺に基準 4px の帯を置き、外殻の角丸で clip する。
- title と付随 metadata を分離する。
- 縦リボンは使わない。
- 詳細 overlay でも同じ意味色を保つ。

地図の塗り・カードの縁取り・見出し三組は共通の意味トークンを参照する。可読性のための派生色は許すが、component ごとに独立した重大度色表を持たない。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）

現行 CSS の下辺は `--header-band-width` の基準 4px に `panel-scale` を掛ける。基準値と実ピクセル幅を混同しない。根拠は `display/frontend/src/lib/theme.css:99`、同 `:282`、`docs/specs/2026-08-28-standby-card-header-unification.md:45`。

#### 8.5.5 あふれ・ページドット・手動操作

**裁定済み**：通常時・片側集約・EEW 大カードと津波大カードの同時表示のいずれでも、器に収まらない対象はページ送りにする。件数だけの要約へ畳んで対象を隠す方式は採用しない。ページごとのドットを置き、クリックでそのページへ切り替えられるようにする。（→ 表示設計 spec §20 の DS-QROW-43 で改めた: 閉じた地震 24時間のカードは先頭 5 ページ。残りの行は開いたカードで到達する）

ページ送りはカードやテロップの表示範囲だけを変える。camera・県フォーカス・詳細を周期的に巡回させない。ページ外のカードに対応する有効な地図情報も消さない。容量縮退による地理情報省略だけは §8.1 に従う。

ページ構成は次の開始仕様案とする。

1. 対象を §8.5.1 の重大度順に整列し、同順位は固定順で決める。
2. 宣言寸法で一画面へ収まるかを判定する。収まらない場合だけ、ページドットの宣言領域を予約して順に分割する。候補 DOM や収束探索を使わない。
3. 各対象はその表示面のいずれかのページに存在する。伸縮リスト・テロップ・大カード内の一覧・詳細内の一覧も、あふれをページ分割する場合は同じドット操作に従う。（→ 表示設計 spec §20 の DS-QROW-43 で改めた: 閉じた地震 24時間のカードは先頭 5 ページ。残りの行は開いたカードで到達する）
4. ドットにはページ番号の accessible name と現在ページ状態を付け、keyboard でも選択可能にする。ドットを省略して到達不能なページを作らない。必要な行数・予約高を profile で宣言し、最大対象数でも操作領域が収まることを検証する。（→ 表示設計 spec §20 の DS-QROW-43 で改めた: 閉じた地震 24時間のカードは先頭 5 ページ。残りの行は開いたカードで到達する）（→ P4-SCENE-002 の AC05 (6) で受けた。17 ページ以上は点が無く、時間の送りで着く）
5. 内容更新では現在ページ先頭の安定 ID を含むページを維持し、消えた場合は旧ページ番号を範囲内へ clamp する。ただし自動巡回の期限到達時は巡回を進める。新着・取消・再分割で未表示の対象を表示済みにしたり、一巡の開始時刻・継続対象の未表示時間を初期化したりしない。未表示ページの進捗は、そのページが含む安定した対象 ID に対応付けて引き継ぐ。消えた ID だけを除き、新しい ID は未表示として加える。metadata 更新ではページも進捗も変えない。（→ P4-SCENE-001 の P4-SCN-D-KEEP-NUMBER で、番号を保つ形にした。対象ごとの進捗は持たない。差は同じ契約の AC06 (3)。作者の答え 2026-12-28「番号のまま」）（→ 新しい地震が届いた時に切り替えるのは P4-SCENE-003。続けて届いた時も、いつもすぐ替える〔作者の答え 2027-01-01、Q-SC3-LAP〕ので、ほかのページが出るまでの時間は決まった長さに収まらない事がある〔P4-SC3-AC09 (2)〕）
6. ページ数が 1 になれば timer を解除する。再び複数になっても、手動停止中なら停止を維持する。（→ P4-SC2-D-FORGET で、1 ページになったら忘れる形にした）

**手動と自動の調停案**：ドット選択後は、その表示面の自動送りを停止し、「自動送りを再開」操作まで再開しない。一定時間で勝手に再開する timeout は作らない。手動詳細を開いた表示面も同様に停止する。再開操作は現在ページから新しい滞在時間を開始し、古い timer は世代照合で無効にする。ドット選択と timer が同時なら手動選択を優先する。（→ 表示設計 spec §27 の DS-PAGE-31 で、手で止めた列は操作の無いまま時間がたつと自動のページ送りに戻すと決まった〔作者の答え 2026-12-20 14:59「戻す（仮に 10 分）」〕。列ではこの案の「一定時間で勝手に再開する timeout は作らない」は当たらない。この案が残るのは緊急地震速報の大きいカードの中のページ〔DS-PAGE-24〕と、手動詳細を開いた表示面（開いた「地震 24時間」のカード、DS-QROW-60）で、点を押して止めた後を時間で戻すかは決めていない〔DS-OPEN-156〕。開いたカードが操作の無いまま 10 分で閉じる決まり（DS-MAP-31・36）が、この案の「timeout は作らない」に当たるかも決めていない。列の「再開」の操作を置くかと、10 分の数え方は DS-OPEN-161。→ 後の決め: 大きいカードの点を押した時は「そのページへ移るだけ」で、自動送りは止めない〔DS-PAGE-44、作者の答え 2026-12-21 21:52〕ので、この案は大きいカードの中のページにも当たらない。押して止めた右の列には、自動送りへ戻す「再開」のボタンを「置く」〔DS-PAGE-46、作者の答え 2026-12-21 22:13〕）（→ 「再開」の操作と 10 分の数え方は P4-SCENE-002 の AC02 で受けた）

ページ変更時は旧ページに属する通常の詳細 overlay と受信演出を終了する。手動停止中は新着による自動ページ移動を行わない。（→ 津波のカードは、左の列を手で止めている間も、新しい区域のページへ替わる〔作者の答え 2027-01-01「替わる」、P4-TSUNAMI-ARRIVE-001 の AC07 (2)〕）（→ 表示設計 spec §27 の DS-PAGE-32 で、手で止めた列に新しい警報が届いた時は、ページを動かさず、ページ番号の表示の左に「新着 12/12」の形の表示を出すと決まった〔作者の字 2026-12-20 15:09（「新着」の字と色）と 15:11 の確かめ（色）。ページを動かさない所は、作者の字を 1 つ目の選択肢と読んだ統合担当の読み〕。止めていない列で新着のページへ切り替えるのは DS-PAGE-26〜28。→ 後の決め: 表示の字は、ページの番号を付けない「新着あり」に替わった〔DS-PAGE-38、作者の字 2026-12-20 17:38。右の列に当てるのは統合担当の読み〕）自動送り中は新着の対象ページへ移ってよいが、通常巡回の次回期限と未表示対象の進捗を巻き戻さない。受信演出の都合で期限を延ばさず、次の巡回に必要なら演出を短縮・省略する。EEW・津波大カードはページ送りと別に即反映し、モード変更後も手動停止と継続対象の進捗を引き継ぐ。

自動送りの一巡上限 `L` は **Q5-b の推奨 60 秒、P4 前裁定**のまま保留する → 2026-11-27 に 1 ページ 12 秒を作者が裁定し（17:06「Qは1ページあたり12秒」）、`L` は一巡に上限を置かずページ数 × 12 秒と読む（統合担当の読み。表示設計 spec r5 の DS-PAGE-18・19）。ページの数が途中で変わったときに一巡をどのページ数で数えるかは決まっていない（C0 の契約で決める）。採用後は滞在時間の総和だけでなく、継続して有効な各対象 ID の初回表示待ちと実 paint 間隔の最大値が `L` 以下であることを判定する。未表示対象を通常巡回で先に処理し、受信演出で既表示ページへ戻っても未表示対象を後回しにし続けない。scene が持つ進捗は現在有効な ID の範囲に限定し、過去全件の履歴を作らない。新着・取消・再分割・単独／同時遷移を続ける系列で検収する。手動停止・手動詳細・背景 tab の時間は別報告とし、自動再開時から保証を再開する。自動受信演出による停止時間は除外しない。最小読取時間と `L` が両立しない最大件数・入力頻度は P4 前に Q5-b の裁定材料とし、黙って高速送りや期限延長をしない。（→ 表示設計 spec §20 の DS-QROW-43 で改めた: 閉じた地震 24時間のカードは新しい順の先頭 5 ページだけを自動で送り、残りの行は開いたカードで見る。初回の実 paint 待ち・実 paint 間隔・飢餓の件数は先頭 5 ページの行に当てる〔統合担当の読み〕）

### 8.6 ホバー・クリック・詳細 overlay・受信演出

#### 8.6.1 ホバーは「指す」

カードまたは区域へマウスを重ねた間だけ、対応関係を示す。

- 対応相手を縁取りし、カードから代表区域への線を最大 1 本表示する。
- 区域 hover の名札には**区域名と現在の状態**を表示する。
- 対象区域境界を地理・災害描画の最前面で強調する。
- カード高さ・列内位置・詳細開閉・ページ位置・camera を変えない。

複数の有効状態が同じ区域に対応する場合、名札の代表状態と線の相手は §8.5.1 の最大重大度・固定同順位規則で選ぶ。他の状態を「存在しない」とは表示せず、全状態は詳細から確認可能にする。

対応カードがページ外なら自動ページ移動せず、区域名札と境界を表示し、実在しないカードへの線は引かない。容量縮退で区域対応を取得できていなければ、省略中を明示して推測の線を引かない。

hover と受信演出が競合した場合は hover の線を優先する仕様案とし、合計最大 1 本を守る。hover・受信演出のない平常時と手動詳細表示中は線を出し続けない。

#### 8.6.2 クリックは「開く」

- カードをクリックすると詳細を開く。容量縮退カードでは版付き個別取得を開始し、取得待ち・失敗・版不一致を表示する。
- 同じカードの再クリック、または地図の何もない所のクリックで閉じる。
- 県クリックは県フォーカスの操作とし、同じ click をカード開閉へ二重処理しない。
- 手動詳細には受信演出の 6 秒 timeout を適用しない。
- 対象の取消・失効時は詳細・取得要求・依存する線を終了する。

同時に手動で開く通常の詳細は 1 枚を開始案とする。別カードを開けば前を閉じる。EEW・津波の大カードの存在数とは別に扱う。手動詳細を開いた表示面の自動ページ送りは §8.5.5 に従って停止する。

#### 8.6.3 詳細は列を押し動かさない

詳細は元カードの位置に重ね、周囲カードの並びと概要矩形を維持する。

- 境界を影と縁取りで立たせ、下に隠れるカードを減光する。
- 下端を超える場合だけ上へずらす。
- 高さは器・情報種別ごとの宣言値を使い、重なりも宣言矩形で計算する。
- DOM 計測を使わない。
- 右列の下端は時計予約領域より上とし、ページ操作領域も覆わない。
- 同時発生時の他カード詳細は、EEW 大カードを除いた右列残余内へ重ねる。緊急大カードを隠さない。

詳細高さを `H`、元カード上端を `Y`、その表示面の下端を `B` とした場合、上端は原則 `min(Y, B - H)` とする。`H` が表示面の利用可能高を超える profile は不正とし、宣言高に収まる内部分割とページドットで解決する。画面外にはみ出した結果を測って収束させない。

#### 8.6.4 受信演出と camera の所有

通常の受信演出は、対象区域のフラッシュ、許可された camera 遷移、担当カードの自動詳細、終了の順とする。保持時間の初期値は **6 秒**、起点は詳細を実際に表示した時点とする。個別取得待ちだけの表示を起点にしない。

自動詳細を省略する場合は、宣言したフラッシュの終了で演出を終了する。個別取得の待機上限は §7.10 と共通の暫定 2 秒とし、失敗・版不一致・timeout では待機を終了し、その演出が所有する camera だけを復帰させる。手動詳細では取得失敗表示と再取得操作を残す。受信演出の 6 秒保持も §8.5.5 の巡回期限を延長せず、必要なら短縮する。

演出の詳細・camera・ページを一括して所有したことにしない。各操作について、その演出が開始時に取得した所有だけを終了時に戻す。

| 開始時の状態 | 通常受信時の camera | 演出終了時 |
|---|---|---|
| 津波の全体図固定中 | zoom しない | 全体図固定を維持 |
| 県フォーカス、手動 wheel・drag による camera | 変更しない | 手動 camera を維持 |
| EEW camera 中 | 通常受信では変更しない | EEW の規則を維持 |
| 手動所有のない通常全体図 | 対象区域へ zoom | 所有を保っている場合だけ全体図へ戻す |

フラッシュは現在 camera 内で可能な範囲に行い、画面外の対象へ寄ることを手動状態維持の例外にしない。手動詳細を自動詳細で置き換えない。対象カードがページ外なら、手動停止中はページを動かさず演出を省略する。自動送り中の対象ページへの移動は §8.5.5 の巡回期限・未表示進捗を維持できる場合だけ行い、camera・県フォーカスを連動させない。新着のたびに先頭ページへ戻して timer を再開する実装を禁止する。（→ P4-SCENE-003: 左の列の「地震 24時間」は、続けて届いても、いつもすぐ新しい地震のページへ替わる〔作者の答え 2027-01-01、Q-SC3-LAP〕。巡回の期限を維持できる場合だけ、とはしない。途中で替わったページの次から番号の順に続く。津波のカードと右の列の警報も、新着のページへ替わり、そこから番号の順に続く〔作者の答え 2027-01-01「新着のページから番号順」〕。1 ページ目へ戻すのは P4-TSUNAMI-ARRIVE-001 の AC05 の時だけ。camera は動かさない）

演出中に drag・wheel・県選択・手動詳細・ページ選択があれば、該当する自動所有を失わせる。古い timeout は演出 ID と所有の世代を照合し、新しい手動状態を閉じたり戻したりしない。drag 開始後は自動で全体図へ戻さず、明示的な全体図操作を待つ。

通常受信の演出候補は「実行中 1 件＋最新候補 1 件」を開始案とする。省略対象は演出だけであり、意味更新・カード・通知 intent を省略しない。EEW は通常受信演出に優先するが、津波の全体図固定を破らない。

### 8.7 EEW と津波

#### 8.7.1 EEW

- EEW は右列に宣言高の大カードを表示する。
- 地図を主役に保ち、陸を予想震度で色分けする。
- 揺れの到達時間・猶予秒・countdown をカードに載せない。
- current・取消・期限は engine が所有し、演出終了を解除と同一視しない。

EEW の対象は、一件の新着ではなく**現在有効な EventID 集合**とする。identity は運用区分を含め、同じ EventID の通常・訓練・試験を混同しない。

津波表示がない場合、自動 camera の bounds は、その集合に属する予想最大震度 3 以上の区域の和集合から計算する。代表点ではなく全対象 geometry を用い、欠損区域を除外して「全部入った」としない。不明・範囲値は意味型の規則に従い、文字列比較や不明値の 0 扱いで対象から落とさない。

一件の取消・失効ではその事象だけを集合から外し、残存事象の大カード内容・地図・緊急モードを維持する。EEW 終了は集合が空になった時点とする。大カード内の一覧が宣言高を超える場合は既存の内部分割とドットで扱い、別の画面方式を追加しない。

EEW の camera 割込みは通常受信より優先する。津波なしでは退避した手動状態より EEW bounds を優先する開始案を維持する。EEW 中の新たな手動 camera 操作は保持し、古い復帰処理で戻さない。津波表示中は全体図固定を優先する。

#### 8.7.2 津波

以下は裁定済みとする。

1. **T1=A**：地図主役を維持し、左列に津波大カードを置く。
2. **T2**：海岸線は大津波警報だけ点滅、津波警報は赤・静止、津波注意報は黄・静止。大津波の紫 6px と正規予報区 GIS の島保持は P4 で検証する開始案。（→ 表示設計 spec §19 の DS-MAP-47 で改めた）（→ 点滅は表示設計 spec §38 で改めた。3 つの区分とも 3 秒点いて 0.5 秒消える）
3. **T3=A**：津波表示中は zoom なし・全体図固定。EEW 同時でも陸は予想震度、海岸線は津波を描く。（→ 表示設計 spec §19 の DS-MAP-57 で改めた）
4. 避難を呼びかける文言（「今すぐ避難！」など）は出さない。重さは色と点滅で見せ、文字は電文の事実（区域、到達予想、高さ）だけにする。training／test では同じ表示面に区分を明示し、通常の警報に見せない。（§16 で改定）（→ 点滅は 3 つの区分で同じ。重さは色と太さで見せる。表示設計 spec §38）
5. 津波単独なら他カードを右へ、EEW 単独なら左へ集約し、あふれはページ送りとドットで扱う。

津波大カードの有効性は、engine が公開する現在有効な津波表示対象から決める。大津波から津波警報・注意報への降格だけで大カードを消さない。取消・失効後も他の有効対象があれば残す。

大カードには予報区ごとの予想高さ・到達予想時刻・観測値・警報／注意報区分を載せる。予想と観測、到達予想と観測時刻を混同せず、未提供値を計算して埋めない。観測詳細の個別取得と危険区域の配送条件は §8.1・E13a に従う。一覧のあふれはカード内でページ分割する。

海岸線と hover／受信時の引き出し線は別物とし、引き出し線を常設しない。モックの県輪郭を正規津波予報区 GIS として採用せず、予報区コード・範囲・島・複数区間に対応する資材を用意する。現行 `display/maps/quake/source.lock.json:11`、同 `:44` の入力に津波予報区 GIS は含まれない。

#### 8.7.3 片側集約と同時発生

片側集約では反対列のカードをすべて 48px の見出しにし、同じページの空きに応じて重大度上位から通常カードへ戻す。直近の地震は集約中は見出しを維持し、通常カード化のためにページを増やさない。

見出しでも収まらなければ先に全対象をページ分割し、各ページの残余で昇格を計算する。取消で空きが増えれば同じ算術で自動昇格する。重大度・同順位・ページ進捗は §8.5 に従い、テロップは下段に残す。

**同時モードは、EEW 大カードと津波大カードが両方有効であることだけで定義する。津波の階級から切り離し、F08=A の配置を適用する。**

- 左列に津波大カード。
- 右列上部に EEW 大カード。高さ `H_EEW` は採用 profile の宣言値で固定。
- 時計・余白・gap・ページドットを予約した右列残余に、他カードを 48px 見出しだけで重大度順に配置。同時モードでは通常カードへ昇格させない。
- あふれはページ送りとし、全ページをドットで選択可能にする。
- 両大カードを他カードのページと一緒に消さない。
- 陸は予想震度、海岸線は津波、camera は全体図固定。

右列全高 `H_R`、時計等の予約 `R`、大カードとの gap `G`、ページ操作予約 `P` に対し、他カードの利用可能高は `H_R - R - H_EEW - G - P` とする。見出し間 gap も算入し、DOM 計測を使わない。対応 viewport では見出し 1 本とページ操作が必ず収まる profile を N17 で固定する。

EEW 継続中の大津波→警報→注意報では、階級に応じて色・点滅を更新し、同時配置を維持する。津波対象がなくなれば EEW 単独へ、EEW 集合が空なら津波単独へ移る。注意報中に EEW が始まる場合も同じ規則を使う。（§16 で改定）（→ 階級で替わるのは色と太さ。点滅は全部の階級で同じ。表示設計 spec §38）

#### 8.7.4 緊急表示中の県フォーカスと復帰

EEW または津波大カードが有効な間は、県フォーカスによる **dim と県選択の強調を保留**する。危険区域が選択県外であることを理由に、色・不透明度・点滅を弱めない。camera を手動操作した場合も、緊急危険層へ県 dim を復活させない。

通常から最初の緊急表示へ入る際、手動 camera と `focusedPrefecture` を一組だけ退避する。単独→同時→単独で退避を重ねず、両方の緊急表示が終了するまで復帰しない。EEW 中の明示的な手動変更は復帰先へ反映し、古い退避値で上書きしない。津波中に禁止された camera 操作は受理しない。

全緊急表示の終了後に有効な退避状態を復元する。対象県・camera が不正なら全体図・県選択なしへ戻して理由を示す。通常受信演出の timeout はこの所有を解除できない。

運用区分をまたいで危険値を上書き・合算しない。Q7 で通常と訓練の同時表示を採る場合も、通常運用の危険区域・緊急表示を訓練側の取消・camera 要求で隠さない条件を P4 前に固定する。

### 8.8 2 層地図・県フォーカス・操作・描画品質

#### 8.8.1 地理的な 2 層

| 層 | 表示・操作 |
|---|---|
| 全体図 | 都道府県単位の輪郭で日本を表示 |
| 拡大図 | 市区町村等の区域を表示。県 click または wheel で拡大し、drag で移動 |

これは地理形状の粒度であり、気象・予想震度・津波・火山・洪水の意味層を 2 種へ制限しない。

出発資材は G0（P4-GIS-ASSETS-001）の manifest の city 層（区域コード 1,894、地物 1,910）とする（旧築の `area-information-city-quake.v1.json` の 1,892 は、旧築の build が港区・江東区を落とした数。:1696）。1,894 は区域コード数であり、行政上の自治体数と同一だとは主張しない。

#### 8.8.2 県フォーカスと camera 調停

県クリックによる拡大では `focusedPrefecture` を保持し、平常時は他県と他県の市区町村を dim し、対象県の縁を太く最前面へ出す。選択範囲外の click で解除し全体図へ戻す。EEW／津波の緊急表示中は §8.7.4 に従って dim・県選択強調を保留し、危険色を減光しない。

wheel 拡大だけでは特定県を選択しない。wheel で拡大した後の市区町村 click は、その所属県をフォーカスする。所属は検証済み対応表から得る。

地図の空白 click が詳細を閉じる条件と県フォーカス解除の両方を満たす場合は両方を閉じる。drag 終了を click と誤認しない。「全体図へ戻る」操作を提供し、手動 camera と県フォーカスを明示的に解除できるようにする。

手動 camera の保持は、受信演出が始まる前から存在した操作にも適用する。県フォーカス中・手動 pan／wheel 後は、通常電文の到着やその timeout で zoom・全体図復帰をしない。

津波の全体図固定を守るため、津波表示中は camera を変える県選択・wheel・drag を停止し、hover・名札・カード詳細は使用可能とする開始案を採る。固定理由を表示する。手動 camera と県フォーカスの退避・復帰は §8.7.4 の一組に統一する。津波終了時に EEW が残れば EEW の規則へ移り、両方の緊急表示が終了するまで通常状態へ戻さない。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）

camera の適用優先順位は、津波全体図固定、津波なしの EEW 割込み、手動 camera、通常受信の自動 camera とする。タイマーは自分が取得した所有だけを解放する。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）

wheel の層切替閾値・zoom 上下限・drag 範囲・離島 inset は固定値として宣言し、境界 fixture を持つ。（→ 表示設計 spec §19 の DS-MAP-38 で枠なしに決まった。扱いは DS-OPEN-97）

#### 8.8.3 高速できれいな地図

現行の 0.1% 間引き資材を拡大するだけで合格にしない。

- 全体図用と zoom 用で異なる細かさの資材を build する。
- 共有境界、島、細い地形、県境・市区町村境の連続性を検証する。
- zoom 用は粗い path の再加工ではなく、十分な精度の元 GIS から生成する。
- SVG を初期比較対象とし、必要な場合だけ Canvas／WebGL を比較する。
- renderer や LOD を変えても区域 ID、重大度の結果、色トークン、hit test、名札、hover 境界、代表点を変えない。

P4 の開発機 Chrome における開始性能目標は次の仕様案とする。

| 計測 | 開始目標 |
|---|---|
| 資材読込済みの層切替要求→市区町村層の実 paint | p99 ≤ 250ms |
| drag／wheel 中のフレーム時間 | p95 ≤ 16.7ms、p99 ≤ 33.3ms |
| EEW・大津波警報・津波警報の受信→実表示 | §7.5・E01 の p99 250ms。層切替は E25、操作フレームは E26 で別に測る |
| 初回読込 | 資材転送・decode・初回 paint を分離して報告 |

最大値・標本数・viewport・DPR・zoom・端末・Chrome 版を併記する。DOM 更新完了や rAF callback だけを実 paint の証拠にしない。

最終端末は未定であり、検収はまず開発機 Chrome とする。§15.4 の端末条件を変更しない。測定定義は §7.5・§9.9 に従う。本節の開始値だけで解決済みとしない。

### 8.9 現行 GIS 資材の確認結果と再生成要件

| 現物 | 確認済みの内容 | 新築での扱い |
|---|---|---|
| `source.lock.json` の投影 | JGD2011、EPSG:6668。元 archive に `.prj` がないことを明示 | 宣言・座標範囲・control point の検証を維持する |
| `AreaForecastLocalE` | 3 桁 code、期待 188 コード | 細分区域の形として使う。県の輪郭は都道府県等の GIS から作り、細分区域の dissolve はしない（P4-GIS-ASSETS-001） |
| `AreaInformationCity_quake` | 7 桁 `regioncode`、期待 1,894 コード（既知はコード表 sheet 24 の 1,894。GIS の archive 20241128 も regioncode の異なり 1,894 で、旧築の資材の 1,892 は旧築の build が港区・江東区を落とした数、P4-GIS-ASSETS-001 AC05） | 市区町村層の対応元にする |
| 現行 build | mapshaper の `-simplify 0.1% keep-shapes` を使用 | 全層共通の固定値をやめ、層ごとの build profile を持つ |
| 名称 | 加工途中で `name` を保持するが、生成物は code 別 path を中心とする | 名札用の区域名テーブルを明示的な生成物へ追加する |
| mapshaper | display の依存に含まれる | 使用版・コマンド・入力 hash・出力 hash を再現可能に固定する |

根拠：`display/maps/quake/source.lock.json:5`、同 `:13`、同 `:44`、`display/scripts/build-quake-map-assets.mjs:157`、同 `:486`、`display/package.json:24`。

都道府県の独立した輪郭資材は、この lock の入力にはない。新築は県の輪郭を気象庁の都道府県等の GIS（地震情報／都道府県等）から作り、細分区域から dissolve しない（P4-GIS-ASSETS-001 の P4-GIS-I-PREF）。細分区域から 47 県を生成できたというモック結果は**ご主人からの確認情報**で、新築では使わない。

細分区域・市区町村の県の所属は、代表点が県の形の中にあるか（形の包含）で確かめる。名前の部分一致やコード先頭の推測だけで県を割り当てない。生成物は次を分離する。

- 全体図用の都道府県 geometry。
- zoom 用の市区町村等 geometry。
- 意味区域から geometry への対応表。
- 区域名、都道府県との所属対応。
- bounds、名札位置、引き出し線の代表点。
- 元資料・変換手順・除外区域・hash を記した manifest。

代表点は単純な重心が海上や区域外に出る場合を扱う。複数島・飛び地では、全体 bounds とラベル・線の代表点を同一視しない。

### 8.10 GIS 拡張・LOD・区域名の受入要件

| 対象 | 必要な資材・対応 | 禁止する代用 |
|---|---|---|
| 気象警報 | 電文の区域体系に対応する polygon、行政階層、コード表 | 地震用コードとの名前一致だけによる対応 |
| 津波 | 津波予報区コードに対応する海岸線・範囲、区間境界、島の扱い | 県輪郭から抽出した海岸線を正規の予報区線とすること |
| 火山 | 火山の位置、提供される警戒範囲との対応 | 電文にない警戒半径を独自計算して描くこと |
| 洪水 | 河川・区間・観測点・対象範囲の対応 | 河川情報を根拠なく県全域や市全域の警戒塗りにすること |
| 都道府県 | 気象庁の都道府県等の GIS（2 桁、47）。所属は形の包含で確かめる | 名称推測や未検証のコード切出し |
| 区域名 | 元資料の code・name・所属を保持した生成表 | path しかない生成物から名称を推測すること |

全生成物に、入手元、版、取得日、利用条件、元 archive hash、変換 tool 版、変換引数、出力 hash、期待コード数、既知の欠損・除外を持たせる。公開可否は資材ごとに確認し、dmdata の電文再配信条件と GIS の利用条件を混ぜない。

LOD の選定は次を満たす。

1. 全体図用・zoom 用の間引き率を別々に宣言する。
2. 同じ意味区域の色塗りと境界が LOD 切替で別の区域へずれない。
3. 47 県・1,894 区域（P4-GIS-ASSETS-001 AC05）を基準に、欠落・重複・空 geometry を検査する。元資料の正当な除外は理由付き allowlist とする。
4. 代表的な都市部、細い地形、入り組んだ海岸線、離島で、元形状との視覚差を検収する。
5. 資材 byte 数、点数、初回読込、層切替、連続操作を同じ corpus・端末条件で比較する。
6. SVG／Canvas／WebGL の選択を、速度だけでなく境界品質・hit test・保守範囲と合わせて決める。
7. 未対応コードは件数と対象を診断し、地図に出なかった情報を「対象なし」にしない。

間引き率・描画方式・区域名テーブルの生成方法は §15.2 に残す。これらの数値・方式を、今回の静的読解だけで確定済みとしない。

## 9. oracle・必須系列・corpus manifest

### 9.1 正解の順序

1. 今回の裁定済み要求と、採用版を固定した公式電文意味仕様。
2. 元電文を確認して作った期待値、既知インシデントの期待結果。
3. 独立した小さい参照モデル、不変条件、許可範囲の順序交換試験。
4. 旧築との意味比較。
5. screenshot・装飾の一致。

旧築と一致しただけでは合格ではない。新築の出力をそのままgoldenへ保存して正解を作ることも禁止する。

根拠: `plan-chatgpt.md:513`（Vault To-Claude/Archive/FlEq_Reconstruction_Simple_Robust_2026-09-10.md）。

### 9.2 比較単位

```text
初期checkpoint／初期state
＋ 順序付き入力
＋ 各入力の受信時刻と入力元
＋ 時計の進行
＋ 設定版
＋ scheduler規則
→ 各stepのdecision・reason・subject・revision
→ current・watermark・tombstone・必要履歴
→ active / inactive / unavailable
→ 地図区域・カード事実・通知intent
→ 保存・停止・復元後の続報の結果
```

fixtureを現在時刻で流して全部失効させ、「空で一致」と判定しない。

### 9.3 必須11系列

| ID | 入力系列 | 必須の期待 |
|---|---|---|
| O01 | 発表→続報→同一revision訂正→取消→重複→遅着 | 対象だけ取消。受理済み訂正は表示差分なしでも通知判定。取消後の古い報は復活しない。EEW、火山三slice、洪水、地震を含む |
| O02 | 正常newer empty／unknown／構造不正／容量超過 | inactive・unavailable・rejectedを区別。VPWP50/VPTA50 gate-only、洪水全unknown、特殊値0/missing/empty/rangeを含む |
| O03 | 全国base＋複数官署partial＋code00＋VPNO50、VPOA50→VPBS50 | 所有現象を保持し、区域終了後に古いbaseを再露出しない。対応報置換で取消記憶を失わず、未確認相関を確定扱いしない |
| O04 | 8日前の VPWS50 current＋新しい正常全国報、全国報不採用→別官署 partial 受理→全国確認 | stale lock から脱出し有効 partial を維持。故障注入で全国報が不採用の間、別官署・別 subject・別運用区分の正常受理では全国の `freshnessSuspect` を解除しない。同じ対象・影響範囲の正常採用または coverage 確認でだけ解除 |
| O05 | VTSE51/52の続報と、同じ時刻で中身の違う 2 通、訂正 | family独立。新しい 1 通で丸ごと置き換える。同じ時刻で中身が違えば先の報を残し未確認の印（作者 2026-12-23「丸ごと置き換える」） |
| O06 | 全国・partial の取消と連続取消 | 今の値を外し、前の版へ戻さず、確かめられない事を明示する。取消記憶をcurrent revisionと混同しない |
| O07 | 保存→停止→復元→直後の訂正／取消／unknown | 復元単位の整合、期限非延長、地震の既知の震度と、容量から守る印の保持（強震保持は P4-QUAKE-RECORD-001 で外した）、火山identity、pending intentの再試行 |
| O08 | 時計逆行、大幅補正、期限横断、入力停止 | 期限切れと解除を区別。失効・取消を復活させない。熱中症対象日、VFVO53 batch、相関holdbackを含む |
| O09 | 最大 XML／encode 開始→EEW・津波、通常 backlog、burst、EEW 同時、容量縮退、personal 有効 | §7.5・E01 の各母集団で実 paint p99 250ms。津波の発令・引上げ・区域拡大と解除・降格を分離。main health、queue 待ち、固定優先順、原因別 A/B 判定 |
| O10 | disk full、write遅延、rename前後kill、ack喪失、通知／export／stdout失敗 | Q2=B、未保存取消、保存再開、成否不明の解決、重複許容（H48 の 2026-10-22 の例外〔保存の失敗中の通知、結果の分からずに終わった音の 1 回の鳴らし直し、記録の無い EEW の取消〕に限る、`P3-NOTICE-LEDGER-001`）、有限資源 |
| O11 | SSE切断、slow client、内容更新合流、metadata churn、EEW割込み | 最新一枚で復元、取消notice保持、全区域掲載、ページ滞在維持、引き出し線、資源有界 |

O05の根拠には限界がある。現行manifestも、実corpusはstation identityの根拠で、同一revisionの分割到着はsyntheticで補っていると明記する。

根拠: `test/engine/telegram-foundation/phase0-manifest.ts:1210`・`:1226`（VTSE51／VTSE52 各 family の `limits` 行）。

O04の既存試験は確認済みだ。O07には復元後unknownの試験が存在する。ただし今回実行してはいない。

根拠: `test/engine/messages/vpws50-stale-lock-recovery.test.ts:118`、`test/engine/telegram-foundation/phase7_5-end-to-end-production.test.ts:590`。

### 9.4 構造上の合格条件

| 条件 | 合格値 |
|---|---:|
| 無変化tickの全状態clone | 0回 |
| 無変化tickの全状態stringify | 0回 |
| 無変化tickのcheckpoint write | 0回 |
| 無変化tickの内容snapshot生成 | 0回 |
| 他保存単位の電文受理によるU-W全量encode | 0回 |
| 変更検出のための全状態stringify | 0回 |
| 一入力のbase64 decode | 必要時1回以下 |
| 一入力の展開 | 必要時1回以下 |
| 一XMLのfull parse | 1回 |
| 別出力のための同電文再parse | 0回 |
| 旧probe/shelf/settle pass | 0 |
| display off中に失われる意味更新 | 0件 |
| queueの計数外in-flight | 0件 |
| 保存に含まれるruntime専用field | 0件 |
| 未確認差分を合格扱い | 0件 |
| 通常合法corpusの恒常的unavailable | 0件 |

metadataを読む小さいenvelope parseと、Body全体のfull parseは計数を分ける。

性能は七区間で採る。

1. ingress JSON。
2. base64 decode。
3. gunzip/unzip。
4. full XML parse。
5. metadata・SpecialValue抽出。
6. 分野抽出・集約。
7. worker転送。

台帳のms/KBだけからXML parser単体が超線形であるとは確定しない。encoded、展開後、node数、深さ、属性、text量を併記する。

#### 9.4.1 display 関連の合格条件

表の ID を系列 fixture と検証報告の参照先にする。これは検証実績ではない。測定定義は §7.5・§9.9 に従う。

| ID | 対象 | 合格条件 |
|---|---|---|
| D-AC01 | 線・周期フォーカス | hover・受信演出なしでは線 0 本、競合中も最大 1 本。時間だけで対象・zoom・詳細を巡回する timer・遷移 0 |
| D-AC02 | 有効情報 | 空の災害カード 0。取消・失効を現在ページ外でも反映。`unavailable`・容量縮退を無発令に変換しない |
| D-AC03 | hover | 高さ・概要矩形・詳細・ページ・camera が前後で不変。名札の区域名と状態が期待値に一致し、境界が最前面 |
| D-AC04 | 手動詳細 | 再クリック・空白 click で閉じる。受信 timeout で閉じない。取消で詳細と取得要求を終了 |
| D-AC05 | overlay | 周囲の概要矩形が不変。減光・宣言値による下端補正が成立。時計・ページ操作・緊急大カードを隠さない |
| D-AC06 | 算術配置 | 器・詳細・行高・gap・予約高だけで計算。内容 fit の DOM 計測 0、測定用・非表示ページ・全詳細候補の mount 0 |
| D-AC07 | 器・情報量 | Q5-a 裁定後、全種別・状態の割当漏れ 0。見出しは 48px・本文なし・右端時刻。§8.5.3 の省略事実が詳細から取得可能。熱中症の指数・対象と区域 hover の状態を検証 |
| D-AC08 | ページ到達 | 通常・片側・同時・伸縮・テロップ・内部分割で、ページ集合の対象 ID が有効対象集合と一致。ドットで全ページへ到達し、件数だけの畳みによる到達不能 0。新着・取消・再分割でも継続対象の未表示進捗を巻き戻さない（→ 列は「3/12」を繰り返し押すか、時間の送りで着く。大きいカードの点は 16 ページまで、17 ページからは時間の送り。P4-SCENE-002。左の列の「地震 24時間」の新着は P4-SCENE-003 で、出るまで「新着あり」を残す） |
| D-AC09 | 手動ページ調停 | ドット click 後、明示再開まで自動ページ遷移 0。timer 同時発火では手動が勝つ。metadata・単独／同時切替でも停止を維持。再開は現在ページから新しい timer。例外: 右の列のページの表示は字だけで点を出さない（表示設計 spec r5 の DS-PAGE-08・DS-OPEN-59、作者の裁定 2026-11-27 18:21 AB）。左の列の今日の地震は DS-QROW-21、開いたカードは DS-LAYER-25 に従う。D-AC08 のドットは緊急地震速報のカードの分（→ 列は、「再開」か、最後に押してから 10 分で自動に戻る。大きいカードの点は止めない。1 ページになると停止を忘れる。P4-SCENE-002、作者の答え 2026-12-20・12-21） |
| D-AC10 | 自動一巡 | Q5-b 裁定後（2026-11-27: 1 ページ 12 秒は作者の裁定 17:06、採用上限 L を一巡の上限を置かずページ数 × 12 秒と読む所は統合担当の読み。表示設計 spec r5 の DS-PAGE-18・19）、最大件数・固定新着頻度・取消・再分割・受信ページ移動を継続する系列で、各継続有効 ID の初回実 paint 待ちと実 paint 間隔の最大値≤採用上限 L。新着による先頭復帰・timer 再開で未表示対象が飢餓になる件数 0。手動停止・背景時間は別報告し、受信演出時間は除外しない。自動 zoom・詳細をページ送りに付随させない（→ 表示設計 spec §20 の DS-QROW-43 で改めた: 閉じた地震 24時間のカードでは先頭 5 ページの外の行は自動では出ないので、初回の実 paint 待ち・実 paint 間隔・飢餓の件数は先頭 5 ページの行に当てる〔統合担当の読み〕）（→ P4-SCENE-001 の P4-SCN-D-KEEP-NUMBER で改めた: 列の行が解除・追加でずれた時は番号を保ち、実 paint の間隔がページ数 × 12 秒を越える事を受け入れる。作者の答え 2026-12-28「番号のまま」。越える長さは AC06 (3)）（→ 左の列の「地震 24時間」は、続けて新しい地震が届いても、いつもすぐ替わる〔作者の答え 2027-01-01、Q-SC3-LAP〕ので、採用上限 L を越える事を受け入れる。P4-SCENE-003 の AC09 (2)。津波のカードも同じで、次の新着が続く間は後ろのページが出にくい。P4-TSUNAMI-ARRIVE-001 の AC09 (4)。右の列の警報は、次の新着が続くと、順番待ちのページが 1 度も出ない事がある〔飢餓の件数 0 を満たさない〕。P4-WARNING-ARRIVE-001 の AC09 (1)） |
| D-AC11 | 受信・camera | 通常自動系列と、受信前からの県フォーカス・pan・wheel、演出中の手動操作、連続受信、古い timeout を検証。手動状態の巻戻し 0、津波中の自動 zoom 0 |
| D-AC12 | metadata | metadata だけで scene 初期化・camera 復帰・全カード再 mount・ページ停止解除 0。版付き詳細は対象分野の内容版が変わった場合だけ再取得状態にし、他分野・metadata だけの更新では維持する |
| D-AC13 | 2 層・県操作 | 47 県・1,894 区域の coverage。県 click の dim・太線、市区町村 click の所属県選択、県外復帰、drag と click の分離。県選択中の別県 EEW／津波と単独→同時→単独で、危険色・不透明度が県 dim の影響を受けず、全緊急終了後に有効な手動状態へ復帰 |
| D-AC14 | EEW | 猶予秒・到達 countdown 0。津波なしの自動 camera 適用直後は全 active EventID 集合の震度 3 以上の全対応 geometry が bounds 内。欠損は明示。A 発表→B 発表→A 取消→B 続報→B 終了で残存 B の表示・緊急モードを維持。手動操作後は自動 bounds 保証から分離。通常／訓練の交差取消 0。full／summary は §8.1、通常合法最大は E13a |
| D-AC15 | 津波 | 地図主役、左大カード、大津波のみ点滅、全体図固定、「今すぐ避難！」と運用区分の明示。正規予報区の線・島・警報／注意報区分を検証し、県輪郭代用を合格にしない。full／summary は §8.1、通常合法最大は E13a。発令・引上げ・区域拡大と解除・降格の実表示は E01（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）（→ 点滅は表示設計 spec §38 で改めた。3 つの区分とも 3 秒点いて 0.5 秒消える） |
| D-AC16 | 片側・同時発生 | 同時モードは両大カードの有効性で判定。EEW 継続中の大津波→警報→注意報→解除、注意報→EEW、最大件数・取消を系列化。両大カード有効中は EEW 宣言高・右残余の 48px 見出し・ドットを維持。片側では空きに応じ上位から昇格。進捗・手動停止・県 dim 保留を引き継ぎ、全対象へ到達。容量条件は §8.1・E13a（→ 配置と「同時モード」は、表示設計 spec の DS-LAYER-02 と `P4-DISPLAY-SHELL-001` の AC05・AC06 で改めた。場面は残す） |
| D-AC17 | 最大重大度・共有色 | 異種災害の重なり、同順位、入力順逆転、最大状態取消で区域ごとの期待 rank・token が一致。LOD 変更で意味結果不変。地図・カードが同じ意味トークンを参照（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた） |
| D-AC18 | 見出し | container／on／band、基準下辺 4px、title／metadata、角丸 clip。縦リボン 0 |
| D-AC19 | 容量と分野隔離 | 上限直下・一致・超過・複数分野超過を生成。全 SSE JSON が 1 MiB 以下、予算内分野と共通状態の内容欠落 0（全部を要約にしても越える時の 9 分野を除く）、容量超過だけを理由とする SSE 切断 0 |
| D-AC20 | 縮退中の別分野取消 | 一分野を summary に保ったまま別分野を取消。次の配送 snapshot と表示で取消が反映され、縮退分野の最小事実・接続・保存・復元状態も維持 |
| D-AC21 | 版付き詳細 | 正常取得、ページ切替、対象／他分野更新、取消、再起動、遅延旧応答、409、満杯、2 秒 timeout、worker 停止・client 切断を検証。異なる対象内容版・運用区分の合成 0、旧詳細の現在値表示 0。§7.10 の件数・byte・in-flight 上限内、main の full view 複製 0、停止未確認処理への重ね呼出し 0。詳細負荷中も E01 を満たす |
| D-AC22 | 容量縮退の復帰 | full→summary→full。省略中を常時明示し、古い地図塗りを最新扱いしない。他分野は継続。新規接続も単一 snapshot だけで同じ縮退状態を再構成 |
| D-AC23 | 地図品質 | §8.10 の LOD・境界・島・細部・区域名・hit test を検証。目視検収と機械検査を分け、粗い資材の拡大だけで合格にしない |
| D-AC24 | 実表示性能 | E01 の EEW・津波受信→実表示、E04 の snapshot 受信→paint、E25 の層切替、E26 の提示フレーム間隔を別々に検収する。最大値・標本数・条件・時計誤差・描画証拠を併記し、CPU 描画時間や rAF callback を実提示の代用にしない |

モック多発令 fixture は事象の全 ID と表示先を列挙する。旧モックの「ページ送りなし」を、件数要約に隠れた対象を除外して再現しない。裁定済み profile で全件収まれば 1 ページ、収まらなければページ分割を正解とする。

T1〜T3・F01=A・F08=A・ページドットは裁定済みである。ただし避難を呼びかける文言、F01=A の EEW・地震・津波の要約、T1=A・F08=A の列の割当は §16 で改めた。Q5-a・Q5-b と残る仕様案は採用値を固定してから検証する。未実施の Chrome 操作・実 paint・描画品質を unit test 成功で代用せず、未裁定・未実測を Pass に含めない。（§16 で改定）

### 9.5 corpus manifest の形式

依存追加を避け、JSONまたはTypeScriptにする。fixtureの来歴と、系列での使い方を分ける。

```ts
interface CorpusFixture {
  fixtureId: string;
  path: string;
  sha256: string;
  byteLength: number;
  role: "telegramXml" | "checkpoint" | "restResponse"
      | "expectedValues" | "provenance";

  acquisition: {
    kind: "jmaPublished" | "dmdataCaptured" | "externalCorpus"
        | "generated" | "unknown";
    locator: string | null;
    acquiredAt: string | null;
    evidenceRefs: readonly string[];
  };

  modification: {
    kind: "byteIdentical" | "edited" | "synthetic" | "unknown";
    parentFixtureId: string | null;
    parentSha256: string | null;
    changes: readonly FieldChange[];
  };

  transport: {
    classification: string | null;
    headType: string | null;
    evidence: string;
  };

  documentTimes: {
    reportDateTimeRaw: string | null;
    targetDateTimeRaw: string | null;
  };

  sourceStrength: "confirmedOriginal" | "confirmedDerived"
      | "synthetic" | "unconfirmed";

  distribution: "publicApproved" | "privateOnly" | "unconfirmed";
}

interface CorpusSequenceStep {
  sequenceId: string;
  position: number;
  action: "receive" | "advanceClock" | "save" | "restart"
        | "injectFailure" | "recover";
  fixtureId: string | null;
  receivedAt: number | null;
  evaluatedAt: number;
  inputSource: "ws" | "rest" | "replay" | "test"; operationExpected: Operation | "rejected" | null;
  expectedRef: string;
  expectationBasis: readonly string[];
}
```

必須規則:

- `source:"repo"` を原本証明に使わない。
- 入手元と改変有無を別欄にする。
- 原本未確認を `byteIdentical` にしない。
- 合成受信時刻は、実際の受信時刻として記録しない。
- XML filenameから補ったhead typeと、実配信metadataに記録されたhead typeを区別する。
- 期待値の根拠は、新築の出力以外に置く。
- 元XMLを改変せず、時計入力だけを変えた場合はその差を明示する。
- fixtureの公開可否と、利用規約・ライセンスの確認状態を記録する。

確認したhash例:

```text
15_18_01_250630_VPWS50.xml
4730b26b18e285be6b6141b1140aa5c2f81ce32907571bdd17e80525e3746981

81_09_01_260605_VPWP50.xml
f4614dc206b143ef3a9997fecf1ebffaef2f4f9b3000ddd2df0de522bc8cad4b
```

hash一致は、このcheckoutのbytesを固定する証拠だ。配信原本であることの証拠とは分ける。

### 9.6 XML236本・JSON21本の再分類手順

1. `test/fixtures/` の全XML236本、JSON21本を列挙し、相対path、byte、SHA-256を記録する。
2. XMLは内容、既存helper、既存manifest、provenance文書を照合し、head type・分類・日時を抽出する。
3. JSONは電文として一律に扱わず、checkpoint、REST応答、期待値、provenanceへ分類する。
4. 既存の「実182・synthetic47・不明7」は仮分類として取り込む。
5. ファイル名にsyntheticがなくても、日時・EventID・値の改変根拠があれば派生とする。
6. 官署名が実在することだけで原本に昇格させない。
7. 原本hash・取得元・改変列挙があるものを優先して確定する。
8. 取得元を確認できないものはunknownのまま残す。
9. 各fixtureをO01〜O11とroute/familyへ対応付ける。
10. 正常・訂正・取消・解除・empty・unknown・不正・上限境界の不足を列挙する。
11. 足りない系列はsyntheticを追加するが、公式に観測済みの形とは区別する。
12. 公開mainには公開確認済み資材だけを置く。
13. 全257ファイルについて、分類済みまたは理由付き未確認のどちらかが存在することを機械検査する。
14. 基準版とmanifest自身のhashを固定する。

`phase0-manifest.ts` の `source` 表記は39件で、repo28・weathercw7・synthetic4だった。全236 XMLの来歴表ではない。

根拠: `test/engine/telegram-foundation/phase0-manifest.ts:82`、`test/engine/telegram-foundation/phase0-manifest.ts:584`、`agenda-v2.md:208`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）。

### 9.7 旧テストの移植

`it`単位で次へ分類する。

- パーサ・値処理の期待値を持ち越す。
- 順序付き履歴テストへ変換する。
- 通知・DSL・表示の契約を抽出する。
- 旧owner/token/pair/solver構造の試験として廃棄する。
- 根拠不足として保留する。

既存helperは旧比較側に残してよい。新testkitが旧engineを暗黙起動する依存を作らない。

旧新差分は必ず以下のいずれかへ分類する。

```text
newImplementationBug
knownLegacyBug
approvedSpecificationChange
insufficientEvidence
```

`insufficientEvidence` は一致でもPassでもない。


### 9.8 構造的欠陥台帳 36 項目との対応

台帳の実項目数は **36 項目・6 節**と訂正する。内訳は ①9・②8・③6・④4・⑤5・⑥4。冒頭の記入例 `- **題**` は項目に数えない。

安定 ID は台帳の「節番号-節内順」とし、この表の採番を固定する。以後の追記で既存 ID を振り直さない。対応先の記載は解決実績ではなく、設計構造と検証先の追跡表である。契約上の解決先は下表と §9.9。実装検証は未実施。

| 台帳 ID | 欠陥 | 消す・抑える spec 構造 | 受入条件・残る確認 |
|---|---|---|---|
| ①-1 | 一電文で永続状態を最大 3 回 JSON 化 | §4.2 の保存単位、§5.1・§5.7 の変更単位 encode | §9.4 の無関係 U-W encode 0・変更検出 stringify 0。E10/E15 で無関係単位の巻込みと、同一単位の受理→通知完了／失効までの encode 回数・総 byte・worker 占有を分離計測する |
| ①-2 | 却下前に全コストを払う | §5.1 の gate と reducer 境界 | 却下後の reduce・encode・write が不要に走らない。判定に必要な parse 費用は残る |
| ①-3 | 同期受理で event loop 停止 | §7.1 の worker 境界 | §7.5・§7.7。停止検出・測定定義は F02・F12・F13 |
| ①-4 | VPWS50 二重 parse | §5.1 の decode 済み入力共有 | §9.4 の full parse 1 回・出力別再 parse 0 |
| ①-5 | transact 外のサイズ比例残差 | §9.4 の七区間計測 | 区間外残差を報告。計測自体は処理費用の除去ではなく、F12〜F14 で定義補完 |
| ①-6 | 自作 byte 列の再 parse・stringify 検証 | §1.4・§5.7 の本番自己往復検査廃止 | 本番経路の自己往復 0、codec 検査は境界・テスト |
| ①-7 | 一電文 heapDelta 50〜75MB | §5.1 の共有・変更単位処理 | allocation・GC の測定と基準は F14。RSS だけで解決扱いしない |
| ①-8 | 初回 XML parse が main を同期停止 | §7.1 の decode・parse worker | §7.5・§7.7、大型入力中の main 応答 |
| ①-9 | 大型 XML parse が停止時間の半分 | §7.5・§7.6 の実測による A/B 判断 | 大型 XML 直後 EEW、七区間。parse 自体の高速化を未測定で主張しない |
| ②-1 | v2/v1 二重 envelope | §5.7 の新形式、§10.4 の一方向移行 | 通常保存で旧 v1 生成 0 |
| ②-2 | lossless 検査の全量往復 | §5.7 の codec 境界 | 本番自己往復 0、独立した codec 往復 fixture |
| ②-3 | current が凍結しても検出できない | §5.6・§10.5 の復元、O04 | §7.8、O04 |
| ②-4 | no-op sweep の全量 JSON 化 | §3.2 `nextDeadline`、§5.1・§5.2 | §9.4 の無変化 tick の clone・stringify・write・内容 snapshot 0 |
| ②-5 | runtimeVersion 過剰 bump の権威 | §3.2・§5.2 の結果型と単一 runtime | 無変化で意味 revision を進めない。統合契約は F18 |
| ②-6 | coordinator 外の holder 変異 | §3.2・§3.6 の私有状態と入口制限 | 公開 mutator・別所有の状態変異経路 0。F18 で共有単位契約補完 |
| ②-7 | runtime 専用 restored の保存漏出 | §3.2 の runtime／persisted 型分離、§5.7 | §9.4 の runtime 専用 field 0、合法 persisted 入力の往復 |
| ②-8 | VPWS50 history による肥大 | §4.5 の保持上限、§4.2 の U-W 分離 | 履歴を持たない（P4-WEATHER-HISTORY-001）。無関係単位の encode 0。E10/E15 で同一単位の受理→通知完了／失効までの encode 回数・総 byte・worker 占有を計測する |
| ③-1 | settle 107 pass の長時間 task | §8.5・§8.6 の宣言矩形 | D-AC06、D-AC24 |
| ③-2 | 毎 pass の partition 再計算 | §3.5 D04、§8.5.5 の算術分割 | D-AC06。DOM・probe を介する再計算 0 |
| ③-3 | metadata だけで全カード再計測 | §8.2 の意味・metadata・scene 分離 | D-AC12 |
| ③-4 | gate trace が pass² 成長 | §9.4 の旧 pass 廃止 | 旧 pass trace を移植しない。計測器の有界性は F14 |
| ③-5 | solvePlan・partition の反復 | §8.5 の宣言 profile と入力起点計算 | D-AC06、旧 solver・settle pass 0 |
| ③-6 | probe 副作用が探索を進める構造 | §3.5 D04、§8.6.3 | D-AC06、hidden DOM・収束探索 0 |
| ④-1 | 実データ 194 periods が上限脱落 | §4.5、§9.3 O06、§13 P2 | 194 periods の保持と境界超過時の明示 |
| ④-2 | 容量探索と全状態 clone の結合 | §5.2 の意味更新と §8.3・§8.5 の表示容量分離 | D-AC06・D-AC19、表示 fit のための意味状態 clone 0 |
| ④-3 | 拒否理由 9 種が一警告へ潰れる | §5.2 の型付き rejected・diagnostic | 拒否理由ごとの期待値。具体 enum・観測契約は F14・F15 |
| ④-4 | snapshot 超過で SSE 全体切断 | §8.1・§8.3 の分野別 summary と版付き詳細 | D-AC19〜D-AC22。特に超過中の別分野取消 |
| ⑤-1 | ログが scrollback のみで消える | §7.1・B15 の観測基盤 | §7.9、E23 |
| ⑤-2 | ログの level prefix なし | B15 の診断契約 | §7.9、E23 |
| ⑤-3 | 受理・sweep 所要時間の観測不足 | §7.5・§7.7・§9.4・§10.6 | 区間・標本・時計・閾値定義は F12〜F14 |
| ⑤-4 | アクセストークンの平文ログ | B15・§14 の秘匿情報禁止 | token を含む入力・例外・接続ログで露出 0 |
| ⑤-5 | personal export が受理を同期停止 | §12.2 の汎用 consumer 境界 | 契約と timeout 隔離は F16・F17。personal 実コードは未確認 |
| ⑥-1 | 変更検出の全状態コピー・文字列化 | §5.2 の明示結果、§9.4 | 無変化 tick と変更検出の全状態 clone／stringify 0 |
| ⑥-2 | owner と保存単位の不一致 | §4.2・§4.4 の整合性単位 | 一入力一保存単位、無関係 encode 0。単位内統合契約は F18。E10/E15 で intent 同居に残る同一単位の encode 回数・総 byte・worker 占有を計測し、整合性の費用として追跡する |
| ⑥-3 | 受理・保存・表示の同期結合 | §7.1、§8.2・§8.3 の実行・配送境界 | §7 の遅延・応答、D-AC12・D-AC19。凍結検出は F02 |
| ⑥-4 | 局所修正が次の同型欠陥を露出 | §1 の第一原則、§13 の段階検収、§14 の仕組み追加条件 | 本表の全 ID に構造・検証先・未解決状態を残す。単独機能の追加で解決扱いしない |


### 9.9 試験条件表・計数範囲・判定式

§7.7・§9.4・§10.6 の性能・資源判定は本節を共通定義とし、§9.4.1 の display 条件と併用する。

試験 manifest は入力 hash・順序・投入時刻、運用区分、初期 checkpoint、設定、時計、端末、OS、Node／Chrome、viewport／DPR、実行構成、client 数、personal consumer、測定器、標本数、期待値と根拠を含む。未記入のまま正式測定しない。

通常負荷 N は採用実入力窓の時刻間隔を維持した replay、ピーク負荷 P は固定倍率 replay と最大正常入力・同時最大状態の系列とする。窓・倍率・最大状態を結果を見る前に凍結する。queue の周期末比較には、更新・取消・期限処理が実際に生じる固定周期負荷 C を別に用意し、周期長・入力・時刻／revision の進め方・warm-up 終了点を固定する。重複拒否だけの反復で代用しない。

接続条件は backend 単独、display 1 client、最大 8 client、旧新並走、personal 有効を分ける。故障注入 F と意図的な容量超過は通常合法最大と分離する。

| ID | 試験条件・測定対象 | 判定式・報告 | 凍結担当・時期 |
|---|---|---|---|
| E01 | §7.5 の EEW・津波各母集団。詳細射影中も含む | 各 run の遅延上界 p99≤250ms、欠落 0。時計境界不確かは未確認。津波の発令・引上げ・区域拡大と解除・降格を混合しない | 測定＋統合担当。EEW は P2 A/B 前、津波は P3 契約前、製品は P4/P5 前 |
| E02 | N・P 中、独立 client から `/healthz` を毎秒要求。確立済み接続で要求開始→本文受信完了 | 暫定 p99≤100ms。transport 応答と worker 正常判定を分離し、stalled を正常と返さない | B11 担当、P2 性能測定前 |
| E03 | 最大正常 XML、worker 処理開始→decision・公開用射影確定。decode・parse・reduce・射影を含む | 暫定 p99≤1秒。queue 待ちは別計数し、parse だけの値に置換しない | B04・測定担当、P2 前 |
| E04 | 資材読込済み Chrome、意味 snapshot 受信→対象内容の実 paint | 暫定 p99≤250ms。上流待ちを含む E01、層切替の E25 と区別 | display 担当、P4 性能測定前 |
| E05 | N・P、Node プロセス RSS を毎秒。worker を含み Chrome は別集計 | 暫定 N 最大≤300MiB、P 最大≤400MiB | 測定担当、P2 前。製品構成は P5 前 |
| E06 | 保持上限を充足し、更新・取消・期限回収が各巡で発生する固定系列を 60 分。10 分窓を 6 窓 | RSS 窓中央値の回帰傾き≤暫定1MiB/時、最終中央値≤初窓＋暫定5MiB。FD 最終最大≤初窓最大。queue は E07。超過原因未分類のまま合格にしない | 測定担当、P2 長時間試験前 |
| E07 | N と固定周期負荷 C を各 60 分。queue の件数・byte・最古待機年齢、未完了年齢、周期末 backlog、最後の入力停止 | 全遷移で宣言上限内。通常入力の最大待機年齢は暫定5秒以下。入力停止から暫定10秒以内に入力 mailbox の pending／in-flight が0。C の warm-up 後は周期末 backlog の件数・byte が前周期末以下。3窓連続の年齢最大値増加は要調査シグナルであり、それだけでは不合格にしない | B05＋統合担当、P2 前 |
| E08 | 保存済み state、intent・batch・I/O なし、期限未到達。固定時計で無変化 tick 1,000回 | 全状態 clone・変更検出 stringify・checkpoint write・内容 snapshot 生成が各0。heartbeat 等は別計数 | runtime 担当、P2 契約前 |
| E09 | 正常・拒否・ignore 入力を別系列化 | 必要時の base64・展開は各1回以下。Body を読む XML は full parse 1回、事前拒否・ignore は0を許す。出力別再 parse 0 | B04 担当、P1 契約前 |
| E10 | U-W 保存済みから他単位だけ更新。U-W 期限未到達 | U-W 全量 encode 0。別理由で既に dirty な系列を混ぜない。同一単位の費用は E15 と分離 | checkpoint 担当、P2 前 |
| E11 | 正常／取消／no-op／最大入力 | 変更検出の全状態 stringify 0。手動全量コピー・JSON roundtrip も監査し、必要な変更枝構築・codec encode は別計数 | runtime 担当、P2 前 |
| E12 | 小型・大型・最大 XML。旧新を同一入力・初期状態・Node で別実行 | allocation profiler の割当量推定、GC 回数・停止時間、heap 前後を報告。RSS・heapDelta を割当総量と呼ばず、改善主張は同条件差分だけ | 測定担当、P2 前 |
| E13 | 全正常 corpus と同時最大状態。既知 GIS／REST 未対応は理由付き別群 | 意味上の恒常的 unavailable 0。必要な期限処理後も残るものを数える。配送 summary は別状態として報告 | 各単位担当、実装契約前 |
| E13a | 固定した通常合法最大 manifest。U-T の観測最大、U-E の複数 EventID、他分野との同時最大、運用区分混在を含む | U-E の区域別予想震度・U-T の予報区別警報区分の期待集合と配送値が一致し、欠落・誤値 0。summary・個別取得待ちを免除理由にしない。全 snapshot は1MiB以下。実現手段は §8.1 | B08・display＋統合担当、P4 容量契約前 |
| E14 | 同時 dirty、連続更新、遅い旧世代 ack。一単位だけ encode／書込み／照合が永続失敗し他単位は正常。停止未確認 I/O は別故障系列 | 正常単位の各 dirty 更新を含む世代 ack まで≤3秒、current 巻戻し0。終了済み失敗は1/2/4/8/10秒の再試行間隔を下回らず、正常単位を飢餓にしない。停止未確認時の書込み重複0、期限超過を明示 | checkpoint 担当、P2 B07 契約前 |
| E15 | 保存試行ごとに unit・generation・stage・byte。受理から通知完了／失効までの系列を対応付ける | checkpoint／tmp／ログ／採用 export への write 帰属、帰属不能0。retry は理由付き。同一単位の encode 回数・総 encode/write byte・worker 占有時間を報告し、byte/保存・受理・日も示す。改善量の根拠なし閾値を置かない | checkpoint・運用担当、P2／P5 前 |
| E16 | Pi 並走中、MemAvailable・disk を毎秒 | 暫定 MemAvailable≥2GiB、空きdisk≥10GiB。未達は新築 shadow 停止判断 | 運用＋統合担当、P5 開始前 |
| E17 | Pi swap counter・throttle 現在 bit を毎秒、10秒窓差分 | 暫定 swap-in/out 正の窓が3連続、または新規 throttle が30秒継続で停止判断。起動前の履歴 bit は別扱い | 運用担当、P5 開始前 |
| E18 | 旧築単独と旧新並走、同一入力・速度・設定の30分窓を各3回 | 旧系受信 callback 入口→同期受理終了の p99 を比較。`新窓−基準窓≥100ms` かつ `新窓≥1.2×基準窓` が2窓連続で停止判断。同一 ID 群1,000件以上。不足時の延長窓は試験前固定。非同等・標本不足は未確認 | 測定担当、P5 開始前 |
| E19 | Pi 72時間。N・P・障害系列、display・personal 条件を実行計画へ配置 | 全系列実施、上限内、未知の欠落・未分類障害0。重大変更後は影響する連続試験を再実施。稼働時間だけで合格にしない | 運用＋統合担当、P5 開始前 |
| E20 | 通常終了、保存不能、worker 停止、batch 残存、終了中の遅い ack | §5.9 の順序・世代・終了 code・時間上限が一致。保存未確認の code0 は0 | B02・checkpoint 担当、P2 前／全単位 P3 |
| E21 | adapter／consumer の成功・reject・timeout・abort 無視・遅い成功。通常 backlog・再試行・満杯・実行中へ津波緊急／EEW を投入 | §6.3・§12.7 の無効化・隔離・欠落、停止未確認処理への重ね呼出し0。固定優先順と満杯採否が一致。正常 adapter の正式緊急系列で各初回待ち≤暫定1秒。隔離・期限切れは成功に数えない | B09・B10＋統合担当、EEW P2／津波 P3 契約前 |
| E22 | 履歴復元中の live 更新・取消、期限横断、coverage 不足、運用区分交差 | 中間 current 公開0、新規履歴通知0（採用の時の H27・H19 の知らせを除く）、期限延長0、live 上書き0、区分間の取消・coverage 混入0。未充足理由を保持 | 復旧担当、各 P3 単位契約前 |
| E23 | ログ最大量・sink 失敗・再起動・秘密値例外 | level・保持上限を維持、再起動後読取可、秘密値露出0、sink 失敗の再帰増殖0 | B15・運用担当、P2／P5 前 |
| E24 | GIS の機械検査と目視検収 | code・coverage・geometry は数値結果、境界・島・細部は指定画面と原資料に対する担当判定。目視未実施を機械 Pass で代替しない | GIS＋検収担当、P4 検収前 |
| E25 | 資材読込済みの層切替。要求 handler 入口→要求した市区町村層の最初の実 paint | 暫定 p99≤250ms。固定 zoom・対象県・資材・viewport で各条件100 warm-up、1,000標本×3 run、各 run 合格。10秒以内に paint なしは欠落、不合格 | display・測定＋統合担当、P4 性能測定前 |
| E26 | 前景 Chrome・固定60Hz表示で連続 drag／wheel。実際に提示された地図フレーム間隔 | 暫定 p95≤16.7ms、p99≤33.3ms。CPU 描画時間でなく提示間隔を計数し、無提示時間を落とさない。条件・計数は下記。各 run 合格、証拠不足は未確認 | display・測定＋統合担当、P4 性能測定前 |

E02〜E04・E25 は各条件 1,000 標本以上・3 run、nearest-rank とする。E01 は §7.5、E26 は時間固定の以下の条件を用いる。標本不足は未確認とし、最大値条件を p99 へ置き換えない。

**E07 の計数**：enqueue・dequeue・転送・完了・取消の各遷移で件数・byte 上限を検査し、high-water と違反回数を保持する。待機年齢は enqueue から処理開始まで、未完了年齢は完了までと分ける。件数が変化しない滞留も既存の進捗監視で上限判定し、次の dequeue まで違反を隠さない。毎秒値は時系列報告に使う。C の周期末 backlog は pending と in-flight を含み、終了境界で測る。故障注入の停止未確認処理は正常排出合格に含めない。

通常待機 5 秒・停止後排出 10 秒は、既存の進捗監視・終了待機と対応させた**暫定値**だ。緊急入力の待ちを 5 秒まで認める値ではない。B05 担当が予備測定し、統合担当が P2 前に固定する。3窓増加を検出したら年齢・backlog・排出結果を報告し、実際の累積滞留と瞬間的な burst 差を分ける。

**E26 の操作条件**：

- 資材・初期 camera・zoom・viewport・DPR・motion・Chrome・端末を固定し、表示 refresh rate は 60Hz とする。別 refresh rate の結果を混ぜない。
- drag と wheel を別系列とし、それぞれ操作開始前 10 秒を warm-up、連続操作 60 秒を 3 run 行う。
- 入力は毎秒 60 回の固定 trace とする。drag の経路・CSS px/秒、wheel の deltaMode・delta 値・方向転換・zoom 範囲を具体値と trace hash で P4 測定前に凍結する。clamp に当たり続けて画面変化がなくなる列は使わない。
- compositor／描画 trace から実際の地図提示時刻を取得する。連続する提示時刻の差に、測定開始から初回提示、最終提示から測定終了の無提示区間も含める。途中停止を削除したり、実行された描画関数の短い CPU 時間だけを集計したりしない。
- 1 run ごとに有効な提示間隔 1,000 標本以上、p50／p95／p99／max、無提示最大時間、入力数、提示数を報告する。提示なし、10 秒以上の無提示、trace 欠落で停止区間を評価不能な場合は合格にしない。
- 16.7／33.3ms は 60Hz の約1／2フレームに対応する暫定開始目標であり、実証済み値ではない。SVG／Canvas／WebGL は同じ trace・資材・条件で比較する。

E06 の回帰傾きは窓中央時刻と窓中央値の最小二乗直線とする。1MiB/時・5MiB は allocator の揺れを許す経験的暫定値であり、保持上限・queue 上限の構造検査と併用する。

E12 は allocation 観測を必須とするが、根拠のない全入力共通 byte 閾値を置かない。全状態コピーは E11、実資源は E05/E06 で判定する。

E15 の同一単位全量 encode は intent 同居に残る整合性の費用として扱う。E01 または保存 3 秒の予算を侵す実測が出た場合だけ、期限内の短い合流・不変枝再利用を比較する。別 outbox DB・差分 journal を先回りして追加しない。

その他の暫定値の根拠は、100ms・1秒・300/400MiB が既存開始目標、2GiB・10GiB が旧系を残す運用余裕、20%かつ100ms が微小差での誤判定を避けるためである。正式試験前に担当が予備測定し統合担当が凍結する。結果後の緩和で旧結果を合格化せず、新しい試験版にする。

72時間には通常・ピーク・停止排出・再接続・保存失敗と復帰・終了と復元・通知失敗・consumer 隔離を含める。別環境の故障試験を Pi 実施と偽らない。構造ゼロ条件は counter と静的な経路確認を併用し、実装と同じ分岐を写した oracle を作らない。

**契約補完と実装検証済みは別**であり、§9.8 の実施結果がない行を Pass に変更しない。

## 10. 並走・切替・移行・rollback

### 10.1 起動前の接続条件

dmdataの同時接続の上限は契約の一覧から読む（P3-DMDATA-CONNECT-003）。開始時には、その時点の使用本数を確認する。

- 旧主・旧副・新主・新副を合算して上限以内（P3-DC3-D-LEGACY=A、作者の裁定: 旧築の分を取り置かず、一覧に出ている間だけ数える）。
- 初期shadowは新主一本から始める。
- 新築には旧築と異なるappNameを必須指定する。
- デフォルト`fleq`のまま設定をコピーして起動しない。
- 新しい接続名は、ほかの稼働端末とも重ならないよう役割・端末を区別する。
- 起動・再接続・停止で閉じるsocketは、新築が所有するものに限定する。
- socket一覧取得に失敗して所有・容量が判断できない場合は、新規接続を開始しない。

現行`prepareAndStartSocket`は、`keepExistingConnections=true`でも、初回起動で同じappNameの残留socketを閉じる。したがって`--keep-existing`だけでは旧築を保護できない。

根拠: `src/dmdata/rest-client.ts:585`、`src/dmdata/rest-client.ts:627`。

### 10.2 配置分離

新旧で以下を分離する。

- 実行・インストールディレクトリ。
- 設定ディレクトリ。
- state directory。
- port。
- display token。
- appNameとsocket ownership。
- 通知の有効化状態。
- personal export先と検収記録先。

現行の設定読込みには旧パスからの自動移行や権限変更がある。新築の起動で旧設定ファイルを読んだだけのつもりでも、旧領域へ作用しないようにする。

根拠: `src/config.ts:84`、`src/config.ts:242`。

### 10.3 並走の順序

1. 開発機で固定corpusを旧新へ同じ順序・時計で流す。
2. 旧v2から新checkpointを作り、復元直後の続報を検証する。
3. 別appNameの独立購読を開始する。
4. message ID、本文hash、購読区分、受信範囲、欠落区間を照合する。
5. Piへ新backendだけを配置し、旧築を動かしたまま資源測定する。
6. 開発機Chromeを新backendへ接続し、地図・カード・EEW実表示を検収する。
7. personalを含めた72時間の並走を行う。
8. 表示と通知を切り替え、旧築をwarm rollback先として残す。

独立購読では到着順が一致するとは限らない。live比較だけで順序差と不具合を混同せず、共通の固定順序replayを併用する。

`outcomeTaps`はsuppressed入力を通さないため、完全な入力比較の源には使えない。

根拠: `src/engine/messages/message-router.ts:703`。

### 10.4 旧v2一方向移行ツール（取り下げ: 2026-11-13 作者裁定。切替は §10.5 の起動時の取り直しで行う。読みは `reconstruction/contracts/p3-order-plan.md` の節「C15 の取り下げと C21 の外出し」）

移行器は製品runtime外に置く。

入力:

- 読取り専用コピーの旧v2。
- 必要な旧地震・強震・日次等の補助保存のコピー。
- writer版・出典・取得時刻。
- 必要に応じたREST取得結果とcoverage証拠。

出力:

- 新しい空の移行先directoryへのU-* checkpoint。
- 単位ごとの成功／未充足／拒否。
- source hash、移行器版、schema版、入力・出力件数。
- 落とした／解釈できないfieldと理由。
- 復元後に投入する取消・訂正fixtureの結果。

保存する意味:

- gate/watermark。
- cancellation tombstone。
- currentの出典。
- （P4-WEATHER-HISTORY-001 で廃止）
- （P4-WEATHER-HISTORY-001 で廃止）
- VPNO50終了記憶。
- 火山の三slice・identity・provenance不足。
- 速報のalias・予測置換・取消記憶。
- 特殊値と危険保持の根拠。
- 絶対期限。

移行しないもの:

- timer handle、listener、queue。
- 旧v1へのmirror。
- display layout、描画snapshot。
- runtime専用`restored`。
- 実際の未配送を証明できない過去通知。

旧保存が複数ファイルに分かれている場合、一括コピーしたという理由だけで相互整合を仮定しない。revision・出典を検証し、同じU-*へ安全に統合できないものは未充足にする。

移行後に旧schemaへ逆変換するtoolは作らない。

### 10.5 REST による充足と副作用

現行で確認できるのは、津波の VTSE41 と火山の VFVO50/54/55 を中心とする履歴取得・coverage 判定である。全 family の完全復元が可能だとは主張しない。

新築は同じ parser・意味 reducer を利用するが、**履歴再構築と live 受理の公開・通知条件を分ける**。

1. 復旧対象の単位・subject・系列・取得範囲・必要な基点を固定する。
2. 開始時の対象 UnitState 参照と記録用の版を控え、不変の基点から一つの候補状態を作る。候補は runtime の権威ある current ではない。
3. REST 取得は既存 mailbox credit と本文上限を使う。候補は全体で一単位だけとし、入力本文を無期限に保存しない。
4. 履歴は、取得順ではなく family 契約の revision・出典時刻・fragment 順（津波の観測は丸ごと置き換え、P4-NOTICE-MARK-001）で適用する。元の受信時刻が不明なら不明とし、REST 取得時刻で代用しない。
5. 業務上の期限は元報の絶対時刻から計算する。履歴順の評価時計が必要な family は基準を統合契約に明記する。根拠が足りず結果が変わる場合は未充足にする。
6. 途中の発表・訂正・取消・batch から、新規の音・desktop intent・受信演出・通常 outcome を公開しない（候補を作る途中の決まり。採用の時の知らせは §16 の H27・H19）。
7. 最後に、接続先の時刻で直した現在時刻で期限を評価し、coverage と期待する取消・watermark の整合を確認する。（§16 で改定）
8. runtime は候補作成時に参照した UnitState が現在も同一参照であることを照合し、一致した場合だけ候補を一回の状態遷移として採用する。保存 ack だけの進捗更新は比較対象外とする。候補に含まれる意味状態・runtime slice・intent が変われば競合とし、保存世代だけで判定しない。別単位の更新は妨げない。

live 更新で対象単位の世代が変わった場合、古い候補で上書きしない。新しい基点から再構築するか未充足で終了する。再試行は一回の復旧要求あたり暫定 3 回・合計 30 秒を上限とし、live 入力の journal を追加して無理に成立させない。

復旧完了の公開は `recoveryApplied` の一件とし、確認した scope・coverage・採用世代を含める。中間の歴史的な危険状態を新規発令として見せない。既存 pending intent は候補 state の再構築で消さず、現在の期限・既知取消・置換で再評価する。復元履歴から新しい通知期限を起こさない（取り直しの最後に、いまも有効な引上げと、通知した報の取消を知らせる intent は §16 の H27・H19 に従う）。（§16 で改定）

取得失敗・基点不足・時計根拠不足・世代競合・容量超過は理由付き未充足とする。取得できた一部 subject だけで単位全体を確認済みにしない。

受入は、過去の発表→訂正→取消、既に期限切れの報、元受信時刻不明、再構築中の live 取消、別単位更新、世代競合、coverage 不足を含む。途中公開 0、新規履歴通知 0（採用の時の H27・H19 の知らせを除く）、live 上書き 0、期限延長 0 を確認する。N2 の対象範囲は復旧担当が P3 の各単位契約前に固定し、実 API の権限・coverage 証拠は P5 前に確認する。

### 10.6 Pi の資源ゲート

2026-09-10 の提示値は Pi 500、Node v22.22.3、RAM 約 8GB、MemAvailable 7,045MB、swap 未使用、旧 Node RSS 161MB、空き disk 44GB、Pi 上ブラウザなしである。これは入力上の過去測定値であり、今回の実測でも並走合格の証拠でもない。

試験開始前に実端末・OS・Node・filesystem・媒体・旧新の版・設定・接続数・温度・RSS・空き容量を取り直し、§9.9 の試験 manifest に記録する。旧 Node 780MB を前提にしない。

並走の判定式は §9.9 に集約する。旧系への影響、MemAvailable、swap、throttling、disk、FD、queue、保存量を同じ窓で測る。

停止基準を超えた場合は新築 shadow を停止し、旧築を止めて資源条件を満たしたことにしない。通常終了が可能なら §5.9、進捗不能なら未保存・未処理を明示した非正常終了として記録する。

### 10.7 rollback

rollback条件:

- 誤取消、誤降格、別区域表示。
- 重大な意味差分の未分類。
- EEW遅延の継続的逸脱。
- 保存破損・復旧不能・未保存状態の解消不能。
- personal必須機能の喪失。
- 旧築を含む資源悪化。

手順:

1. 旧築の入力追従と鮮度を確認する。
2. 表示先を旧築へ戻す。
3. §6の通知handoffを逆向きに行う。
4. 新築の外部副作用を止める。
5. 新状態・比較記録を保全する。
6. 新schemaを旧stateへ書き戻さない。

旧築が追従していない場合、古い画面に戻すだけで安全なrollbackが成立したとは扱わない。

## 11. 機能採否表 — Q7

### 11.1 記入規則

裁定欄へ「互換必須」または「廃止可」を記入する。空欄は未決だ。

- 既定値は利用実績ではない。
- docs掲載は現在の利用を証明しない。
- testの存在は、今回の成功を意味しない。
- このcheckoutに実利用ログはなく、実際の利用頻度はすべて未確認だ。
- 空欄の機能を、不要と推測して削除しない。
- 内部の旧solver・pair等は非目標として廃止するが、ユーザー機能の廃止とは区別する。

既定値の根拠は `src/types.ts:403`。以下のtest言及は存在・対象の静的確認であり、未実行だ。

**裁定（2026-09-14 作者）**: 以下の裁定欄は作者の裁定を転記した。`summary`（定期要約・sparkline・`--summary-interval`）・`tipinterval`（待機 tips）・`clock` は互換必須、それ以外の実装したきりの設定・整形・DSL 系は廃止可。同日追加裁定: `eewlog`・EEW ログファイルは互換必須、`history`・地震の再表示／再放送は廃止可（空欄なし）。filter 廃止可に伴い、下記の filter 公開 field 一覧も廃止対象。旧築からの物理削除は別途の配送（まず filter と `detail`）で行い、Q7 の採否とは区別する。

### 11.2 CLIコマンド・起動option

| 機能 | 現行の内容・既定値 | docs・test等の材料 | 裁定 |
|---|---|---|---|
| `fleq` 通常起動 | 指定区分を常時受信 | `cli.ts:22–80` | 互換必須（2026-09-14 作者） |
| `--help` / `--version` | commanderの案内・版表示 | `cli.ts:19–27` | 互換必須（2026-09-14 作者） |
| `init` | 対話初期設定 | `cli.ts:85–92` | 互換必須（2026-09-14 作者） |
| `config show` | 設定表示 | `cli.ts:98–103` | 互換必須（2026-09-14 作者） |
| `config set <key> <value>` | 設定保存 | `cli.ts:105–119` | 互換必須（2026-09-14 作者） |
| `config unset <key>` | 設定削除 | `cli.ts:121–135` | 互換必須（2026-09-14 作者） |
| `config path` | 設定path | `cli.ts:137–142` | 互換必須（2026-09-14 作者） |
| `config keys` | 設定key一覧 | `cli.ts:144–149` | 互換必須（2026-09-14 作者） |
| `-k / --api-key`、環境変数 | 認証入力 | `cli.ts:28–31` | 互換必須（2026-09-14 作者） |
| `-c / --classifications` | 5区分を既定購読 | `cli.ts:32–35`、`types.ts:404` | 互換必須（2026-09-14 作者）→ 2026-11-09 作者の裁定で、区分が無ければ fleq init を案内して断る（P3-DMDATA-NO-CONTRACT-001） |
| `--test` | `no / including / only`、既定no | `cli.ts:36–39` | 互換必須（2026-09-14 作者）。音の扱いは Q7 と別に R28＝A（2026-09-23）で決まり、training／test の電文は区分付きの desktop 通知だけで音を鳴らさない（P2-A4-D07＝A・P2-A7-D07＝A、§5.1） |
| `--keep-existing` | 互換option、既定true | `cli.ts:40–43` | 廃止可（2026-09-14 作者） |
| `--close-others` | 接続整理。説明と実装のappName範囲を揃える必要あり | `cli.ts:44–47`、`rest-client.ts:585` | 廃止可（2026-09-14 作者） |
| `--mode` | normal / compact、既定normal | `cli.ts:48–51` | 廃止可（2026-09-14 作者） |
| `--filter` | 複数指定AND、表示限定 | `cli.ts:52–57`、README:161 | 廃止可（2026-09-14 作者） |
| `--template` | inline／`@file`要約 | `cli.ts:58–61` | 廃止可（2026-09-14 作者） |
| `--focus` | 非一致をdim compactへ | `cli.ts:62–65` | 廃止可（2026-09-14 作者） |
| `--summary-interval` | 指定時既定10分、0で無効 | `cli.ts:66–71` | 互換必須（2026-09-14 作者） |
| `--night` | 既定false | `cli.ts:72` | 廃止可（2026-09-14 作者） |
| `--display` | browser server、既定false | `cli.ts:73` | 互換必須（2026-09-14 作者） |
| `--display-port` | 既定7788 | `cli.ts:74` | 互換必須（2026-09-14 作者） |
| `--display-bind` | 既定127.0.0.1 | `cli.ts:75` | 互換必須（2026-09-14 作者） |
| `--display-token` | 非loopback認証 | `cli.ts:76` | 互換必須（2026-09-14 作者） |
| `--debug` | 既定false | `cli.ts:77` | 互換必須（2026-09-14 作者） |
| `replay <prediction> <occurrence>` | 固定VPBS50二通 | `cli-replay.ts:42`、`replay-cli.test.ts:35` | 廃止可（2026-09-14 作者） |
| replay `--state-dir` | 空の専用directory必須 | `cli-replay.ts:44` | 廃止可（2026-09-14 作者） |
| replay `--interval` | 既定1000ms | `cli-replay.ts:45` | 廃止可（2026-09-14 作者） |
| replay `--hold` | SSE client待ち・終了後保持 | `cli-replay.ts:46` | 廃止可（2026-09-14 作者） |

一般的なcorpus replay検収器と、公開CLIの固定二通replayを同一機能にしない。後者は廃止可だが、検収用replayの公開口 `fleq replay <fixture...>`（開発者CLI、checkoutの中で使う）は互換必須（新設、R10。P3-REPLAY-CLI-001）。

### 11.3 REPL全36入口

| 入口 | 下位操作・現行機能 | 利用を推定する材料 | 裁定 |
|---|---|---|---|
| `help` | 一覧（commands と同じ、[値] と検索つき。2026-11-03 作者）、command/subcommand詳細 | CMD:10。定義あり | 互換必須（2026-09-14 作者） |
| `commands` | 一覧、category、検索 | CMD:16 | 互換必須（2026-09-14 作者） |
| `?` | help alias | CMD:22 | 互換必須（2026-09-14 作者） |
| `history` | REST地震履歴1〜100、既定10 | CMD:27。`repl.test.ts:232` | 廃止可（2026-09-14 作者） |
| `stats` | 電文統計 | CMD:33。`statistics-formatter.test.ts:99` | 廃止可（2026-09-14 作者） |
| `colors` | palette・震度色 | CMD:38 | 廃止可（2026-09-14 作者） |
| `detail` | 既定津波、tsunami/tornado/vpws50/vpwp50/volcano | CMD:44–54 | 廃止可（2026-09-14 作者） |
| `status` | WS、socket ID、再接続、ミュートの状態（ミュート中か・残り・条件。2026-11-03 作者） | CMD:57。`repl.test.ts:313` | 互換必須（2026-09-14 作者） |
| `config` | 保存設定表示 | CMD:63。`repl.test.ts:414` | 互換必須（2026-09-14 作者） |
| `contract` | 契約区分取得 | CMD:69。`repl.test.ts:349` | 廃止可（2026-09-14 作者） |
| `socket` | 接続socket一覧 | CMD:75。`repl.test.ts:373` | 廃止可（2026-09-14 作者） |
| `notify` | category の状態の表示/on/off、all:on/off、connection（回線の切断、既定 on）（toggle は 2026-11-03 作者裁定で廃止） | CMD:81。地震系等・weather（気象警報・注意報）・floodForecast（洪水予報）on、ほかの気象系offが既定（weather は C20 の配送から、H11。floodForecast は P4-NOTICE-TEXT-SOUND-001 発注 3 から） | 互換必須（2026-09-14 作者） |
| `eewlog` | on/off、12記録fieldの切替 | CMD:92。既定off、`eew-logger.test.ts:95` | 互換必須（2026-09-14 作者） |
| `tablewidth` | 40〜200 / auto | CMD:103。既定auto | 廃止可（2026-09-14 作者） |
| `infotext` | full / short | CMD:113。既定short | 廃止可（2026-09-14 作者） |
| `tipinterval` | 0〜1440分、0無効 | CMD:123。既定30分 | 互換必須（2026-09-14 作者） |
| `mode` | normal / compact | CMD:132。既定normal | 廃止可（2026-09-14 作者） |
| `filter` | 表示、set、clear、test | CMD:142。filter test群あり | 廃止可（2026-09-14 作者） |
| `focus` | 式設定、off | CMD:153。README:289 | 廃止可（2026-09-14 作者） |
| `clock` | elapsed / now / uptime | CMD:163。既定elapsed | 互換必須（2026-09-14 作者） |
| `night` | on/off | CMD:174。既定off、night-overlay testあり | 廃止可（2026-09-14 作者） |
| `summary` | on [分] / off / now | CMD:184。既定停止、summary-tracker testあり | 互換必須（2026-09-14 作者） |
| `sound` | on/off | CMD:195。既定on、sound-player testあり | 互換必須（2026-09-14 作者） |
| `theme` | path/show/reset/reload/validate | CMD:205。theme testあり | 廃止可（2026-09-14 作者） |
| `layout` | path/reset/reload/validate | CMD:218。display-layout/repl-layout testあり | 廃止可（2026-09-14 作者） |
| `mute` | duration / off | CMD:230 | 互換必須（2026-09-14 作者） |
| `fold` | 上位N観測点 / off | CMD:240。既定無制限 | 廃止可（2026-09-14 作者） |
| `limit` | key N/default/reset | CMD:250。11種類の省略上限 | 廃止可（2026-09-14 作者） |
| `test` | sound level、table type/番号 | CMD:261。専用operation-handler testあり | 廃止可（2026-09-14 作者） |
| `clear` | 端末画面clear | CMD:277 | 互換必須（2026-09-14 作者） |
| `backup` | EEW副回線 on/off | CMD:282。既定off | 廃止可（2026-10-31 作者。2026-09-14 の互換必須を改める。旧設定の `backup` の key は §11.5 の設定移行で捨てる） |
| `retry` | 手動WS再接続 | CMD:292 | 互換必須（2026-09-14 作者） |
| `display` | status/on/off | CMD:298。専用operation-handler testあり | 互換必須（2026-09-14 作者） |
| `volcanorepair` | status/accept/clear/acknowledge-domain/rest | CMD:308–322 | 互換必須（2026-09-14 作者） |
| `quit` | 終了 | CMD:324 | 互換必須（2026-09-14 作者） |
| `exit` | quit alias | CMD:329 | 互換必須（2026-09-14 作者） |

`volcanorepair` の内部実装をそのまま移植することは要求しない。採用する場合は、復旧不足の確認・明示解決という機能を、新しいU-Vと移行契約で実現する。

### 11.4 DSL・統計・整形・display補助

| 機能 | 現行の内容 | 根拠・材料 | 裁定 |
|---|---|---|---|
| filter論理式 | and/or/not、括弧、truthy | `filter/parser.ts:23–68` | 廃止可（2026-09-14 作者） |
| filter比較 | `= != < <= > >= ~ !~ in contains` | `filter/types.ts:53` | 廃止可（2026-09-14 作者） |
| filter型検査 | field、alias、enum rank、配列、未知field検出 | `filter/field-registry.ts:97–169`、専用test群 | 廃止可（2026-09-14 作者） |
| filter特殊値 | M/深さのsemantic、予想震度safety rank | `filter/field-registry.ts:124–140` | 廃止可（2026-09-14 作者） |
| template構文 | path、literal、if/else、filter chain | `template/parser.ts:57–110` | 廃止可（2026-09-14 作者） |
| template filter | default/truncate/pad/date/replace/upper/lower | `template/filters.ts:5–13` | 廃止可（2026-09-14 作者） |
| template表示専用制限 | raw参照・配列index禁止、joinなし、改行結合の制限 | `template/parser.ts:174`、`template/filters.ts:22` | 廃止可（2026-09-14 作者） |
| normal/compact整形 | フルframe／一行要約 | CMD:132 | 廃止可（2026-09-14 作者） |
| CLI focus dim | 条件非一致だけ薄いcompact | README:162 | 廃止可（2026-09-14 作者） |
| CLI night | 彩度・輝度低下、危険色維持 | README:24、night-overlay test | 廃止可（2026-09-14 作者） |
| カスタムtheme | palette/role、再読込み | CMD:205 | 廃止可（2026-09-14 作者） |
| カスタムdisplay-layout | CLI表示block構成 | CMD:218 | 廃止可（2026-09-14 作者） |
| 観測点fold | 件数制限 | CMD:240 | 廃止可（2026-09-14 作者） |
| テキスト省略limit | 地震解説・南海・火山・洪水等11項目 | `config.ts:191–204` | 廃止可（2026-09-14 作者） |
| VPWP50端末詳細幅 | standard120、wide160、entry8行、全体60行 | `types.ts:470–473` | 廃止可（2026-09-14 作者） |
| 統計 | 分野件数、EEWイベント数、震度内訳 | `statistics-formatter.test.ts:166–182` | 廃止可（2026-09-14 作者） |
| 定期要約 | 時刻つきの 1 行（sparkline は 2026-11-01 作者裁定 Q-TO-R-1 で廃止） | `summary-tracker.test.ts:54–143`、`docs/specs/cli-terminal-output.md` §6.2 | 互換必須（2026-09-14 作者）。sparkline は廃止可（2026-11-01 作者） |
| 当日地震履歴 | display off中も更新 | `display-sink.ts:92–93` | 互換必須（2026-09-14 作者） |
| EEWログファイル | 続報・差分・取消・特殊値 | `eew-logger.test.ts:95–640` | 互換必須（2026-09-14 作者） |
| 待機tips | interval設定、表示 | CMD:123、`types.ts:413` | 互換必須（2026-09-14 作者） |
| 地震の再表示／再放送 | 既存card関連機能。操作範囲の追加棚卸しが必要 | `quake-replay-card.test.ts`あり、挙動全体未確認 | 廃止可（2026-09-14 作者） |
| 津波chip再放送 | clickで低優先tickerへ、受理と独立 | `App.svelte:115–158`、`tsunami-replay.ts:2–4` | 廃止可（2026-11-23 作者、表示設計 spec の DS-LAYOUT-24） |
| browser dim | localStorageに希望を保存、警報中の実効値と分離 | `dim.svelte.ts:1–31` | 互換必須（2026-09-14 作者） |
| browser reduced-motion | 動きを軽減。周期停止とは別（→ 津波の線の点滅は、この設定でも続ける。統合担当の決め、表示設計 spec §38） | `display-design-system.md:310` | 互換必須（2026-09-14 作者） |
| 起動時update check | npm、失敗時GitHub、24時間cache、無効化env | README:231 | 互換必須（2026-09-14 作者） |
| lowmem起動 | `--optimize-for-size` | `package.json:20–22` | 互換必須（2026-09-14 作者） |
| studio補助起動 | root scriptsにbackend/studioあり | `package.json:34–35`。利用・全機能未確認 | 廃止可（2026-09-14 作者） |

filter公開fieldも採否対象に含める。

```text
domain, type/headType, subType, classification, id, infoType,
frameLevel/level,
isCancellation/isCancelled, isWarning, isFinal, isTest, isRenotification,
eventId, serial, volcanoCode, volcanoName,
hypocenterName/hypocenter, depth, magnitude/mag,
maxInt, maxLgInt, forecastMaxInt, forecastMaxIntSafetyRank, alertLevel,
title, controlTitle, headline,
areaNames, forecastAreaNames, municipalityNames, observationNames,
areaCount, tsunamiKinds
```

旧REPLの「focus」と新displayのカードフォーカスは別の機能だ。名前が同じでも設定を流用しない。

### 11.5 採否後の扱い

- 互換必須: 入出力例・設定移行・エラー・副作用を契約化する。
- 廃止可: UI、help、設定key、文書、関連コードを一緒に除く。
- 代替機能へ統合: 旧操作から新操作への対応と、意味差を明示する。
- 未決: 実装済みとしない。必要ならP3/P4の該当契約を待機させる。

`notify all:off` と `sound off` は旧築のhandoff操作として使用するため、新築側Q7の採否と無関係に切替手順へ残る。

## 12. personal限定機能の扱い

### 12.1 確認済みと未確認

確認済み:

- mainには処理後の汎用`outcomeTaps`がある。
- 同期callbackで、suppressedの入力は含まれない。
- これを完全なraw記録として扱えない。

根拠: `src/engine/messages/message-router.ts:703`。

入力上の確定事項:

- personalのevents JSONは処理後射影。
- raw原文や完全な配信metadata・受信順を保持する記録ではない。
- events JSON、exploration、REPL拡張は切替条件に含む。

未確認:

- personalの実装、全schema、全コマンド、読込み側、保持設定。
- 最新overlayの差分全体。
- 新築と組み合わせた実性能。

根拠: `agenda-v2.md:207`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）。

### 12.2 main の拡張点と公開結果

main は既に要求されている処理結果購読・query・typed command の境界だけを持つ。events JSON・exploration の名前、保存先、schema 変換、専用分岐を main に置かない。

公開結果は runtime が採用した結果から B10 が射影する。consumer が reducer の状態や戻り値を直接受け取る構造にしない。

```ts
type PublicValue =
  | null | boolean | number | string
  | readonly PublicValue[]
  | { readonly [key: string]: PublicValue };

type OutcomePersistence = Readonly<{
  kind: "saved" | "pending" | "failed" | "uncertain";
  currentGeneration: number;
  savedGeneration: number | null;
}>;

type PublishedOutcome =
  | Readonly<{
      kind: "accepted";
      change: "semantic" | "revisionOnly" | "deliveryOnly";
      subjects: readonly SubjectOutcome[];
    }>
  | Readonly<{
      kind: "batchCompleted";
      reason: "deadline" | "interrupted" | "shutdown";
      subjects: readonly SubjectOutcome[];
    }>
  | Readonly<{
      kind: "deadlineApplied";
      subjects: readonly SubjectOutcome[];
    }>
  | Readonly<{
      kind: "recoveryApplied";
      scope: readonly string[];
      coverage: readonly string[];
      subjects: readonly SubjectOutcome[];
    }>;

type SubjectOutcome = Readonly<{
  subject: string; operation: Operation;
  informationType: string;
  transition: string;
  severity: string | null;
  source: ReportRef | null;
  facts: Readonly<Record<string, PublicValue>>;
  changedFields: readonly string[];
}>;

type OutcomeEnvelope = Readonly<{
  schemaVersion: number;
  outcomeId: string;
  runId: string;
  causeId: string;
  inputSequence: number | null;
  receivedAt: number | null;
  decidedAt: number;
  unit: UnitId;
  unitRevision: number;
  persistence: OutcomePersistence;
  outcome: PublishedOutcome;
}>;

type ConsumerResult =
  | Readonly<{ kind: "consumed" }>
  | Readonly<{ kind: "skipped"; reason: string }>
  | Readonly<{ kind: "failed"; reason: string }>;

type OutcomeConsumer = Readonly<{
  id: string;
  timeoutMs: number;
  maxPendingItems: number;
  maxPendingBytes: number;
  consume: (
    outcome: OutcomeEnvelope,
    signal: AbortSignal
  ) => Promise<ConsumerResult>;
}>;
```

`PublicValue` は任意の状態 object を通す抜け道ではない。各 `I-U-*` が `informationType／transition／severity／facts／changedFields` の許可値と schema を固定し、境界で検査する。有限数でない number、関数、Map、内部 class、raw XML、未宣言 field は拒否する。全単位に共通しない facts の巨大な共通 class は作らない。

公開時点は次に固定する。

| runtime 結果 | 購読への公開 |
|---|---|
| live の `changed` | 採用後に `accepted` 一件。subject ごとの事実・変更 field を含む |
| `unchanged／rejected` | 通常 outcome は出さず、reason を診断へ出す |
| batch の待機開始・中間追加 | 出さない |
| batch 終了 | 採用後に `batchCompleted` 一件 |
| 業務期限による変更 | `deadlineApplied` 一件 |
| recovery の途中 | 出さない |
| recovery の採用 | `recoveryApplied` 一件 |
| 保存 ack・保存失敗だけ | 業務 outcome を再発行しない。保存状態 query・診断を更新 |
| 通知結果による deliveryOnly | 新しい runtime 結果として一件。元報の再受理と区別 |

`outcomeId` は `runId` と runtime の公開連番から一意にする。永続的な無欠落台帳ではなく、consumer の欠落追跡用である。期限入力・batch 終了には新しい `causeId` を付け、存在しない電文受信連番を捏造しない。

`persistence` は公開時点の状態であり、後日の保存成功をその envelope に遡及して書き込まない。保存確認が必要な consumer は、公開 query で当該単位の保存世代を確認する。保存対象が変わった outcome は、新しい currentGeneration と未保存状態を記録してから公開する。

公開 query は `getStatus`、`getUnitView(unit)`、§7.10 の型を使う `getDisplayDetail(request)` を開始範囲とする。`getUnitView` は公開済みの有界な分野 DTO と単位 revision を返し、snapshot が summary ならその省略状態を保持する。main に full view を複製する抜け道にしない。詳細は同じ worker 射影・上限・対象内容版・運用区分・timeout を使い、内部 state・codec・任意 filesystem を公開しない。command は §11 の採用操作の型付き union に限り、不正引数・未知 command・任意関数を受付前に拒否する。

登録・queue は汎用 port が所有する。consumer ごとの開始上限は 64 件かつ 4 MiB、in-flight 1 件を含む。DTO の一回のサイズ計数を配送先間で再利用し、consumer 数だけ全状態を stringify しない。

電文受理 stack で consumer を呼ばず、後続の配送処理として実行する。Promise・queue・旧 envelope を無制限に増やさない。公開値は state から独立した再帰的 readonly DTO とし、consumer が変更して他の consumer や engine に影響しないことを境界試験で確認する。

personal の実体との互換性は、personal 側で実 schema と利用機能を照合して判定する。main の受入は、汎用の試験 consumer で訂正・取消・batch・期限・復元・最大 payload・保存未完了を受け取り、必要な事実と出典を識別できることとする。

### 12.3 events JSON

personal側で次を実装する。

- 新しいOutcomeEnvelopeから既存利用者向けschemaへの射影。
- 非同期write、保持・回転、byte上限。
- schemaVersionとsource outcome ID。
- 欠落・失敗・未保存の識別。
- 必要な旧schema読込み互換。
- 最大電文とburst時のCPU・I/O測定。

完全入力記録ではなく、採用された処理結果の書出しであることを明示する。無欠落exportが必要かどうかは、その消費側の要求として別に確認する。Q4の通知保証を、そのままexport保証へ拡張しない。

### 12.4 exploration

personal側の消費者として実装する。

- immutableな処理結果、またはpersonalが保有するファイルを読む。
- engineの意味状態を別途再解釈して現在警報の権威にしない。
- 件数・検索範囲・保持期間・計算時間を有界にする。
- 重い集計をengine受理stackへ戻さない。
- exploration用索引の失敗でmainを停止しない。
- 既存の検索・表示・操作の互換範囲はpersonal実体から棚卸しする。

### 12.5 REPL 拡張

main は名前空間付き command の登録口を持ち、コマンド名、help、引数 schema、timeout、handler を宣言する。

- main の予約名・登録済み名との衝突は起動時に拒否する。
- 引数は呼出前に検査し、不正入力で handler を呼ばない。
- handler は §12.2 の公開 query と採用済み typed command を使う。
- state holder、任意 filesystem、内部 codec を能力として貸さない。
- query 結果は版付きの不変 DTO とし、query 時点と command 適用時点が同じだと仮定しない。
- handler の timeout・AbortSignal 無視は §12.7 と同じく隔離・無効化する。同じ handler の実処理を重ねない。
- personal 固有の writer・探索・保存先は personal の composition root で配線する。拡張追加のたびに main へ固有名分岐を足さない。

公開 main の契約試験には汎用名の handler を使い、query、正常 command、不正引数、名前衝突、timeout を確認する。personal の実コマンド互換性は personal 側の契約で検証する。

### 12.6 追加実行単位の扱い

consumerの同期CPUが目標を妨げる場合は、まずpayload・射影・処理量を減らす。それでも成立しなければ、personal側の専用consumer実行単位を四点契約付きで再設計する。

これはP2の大型XML parse分離とは別の判断だ。`async`にしたという理由だけで隔離済みとせず、未達のpersonal機能を残して切替を通さない。


### 12.7 consumer の timeout・隔離・終了

consumer の一試行 timeout は登録時の必須宣言値とし、開始値は暫定 5 秒、abort 後の完了確認猶予は暫定 1 秒とする。B10 担当と consumer 担当が P3 の接続契約前に固定する。

- timeout・終了要求で AbortSignal を通知し、その試行の結果を無効化する。
- 猶予内に実処理が完了した場合は timeout 欠落を記録し、次の項目へ進める。
- **AbortSignal を無視して完了しない場合は、その consumer を隔離・無効化する。次を呼んで実処理を重ねない。**
- 無効化時は待機項目を排出せず、未配送として欠落を記録して解放する。以後の公開結果も欠落数へ加える。
- 失効した試行の遅い成功・失敗で、consumer を再有効化したり欠落を成功へ書き換えたりしない。
- 再有効化は、旧処理の停止・完了を確認した後の明示操作または再起動だけとする。自動再起動 loop は作らない。

欠落は consumer ごとに reason 別件数と、最初・最後の outcome ID、時刻を記録する。範囲内の全件が欠落したと証明できない場合は「欠落を含む範囲」と書く。無限の欠落 ID リストは持たない。queue full、timeout、reject、disabled、shutdown を区別する。

通常終了で consumer の完了を無限に待たない。未配送を記録し、engine の最終保存を妨げない。consumer の成果物を engine checkpoint と原子的に commit する保証は付けない。

同じ event loop を同期 CPU で占有する consumer は、timer や AbortSignal 自体を動かせなくする。この場合は隔離できたと主張せず、§12.6 の性能不合格として扱う。同期処理量を減らしても満たせないと実測された場合だけ、personal 側の専用実行単位を検討する。

## 13. フェーズ計画 P0〜P6

| Phase | 成果物 | 機械的に確認する受入条件 |
|---|---|---|
| P0 契約・境界・oracle | 本spec、route表、単位表、corpus manifest、機能採否、比較形式 | 21routeの未対応0、全257fixtureの分類行あり、全系列に期待根拠あり、Q13の未処理横断0、未決事項にownerと期限あり |
| P1 パーサ境界 | 純粋な資材型、decode 済み入力、診断、運用区分、七区間計測 | 全 XML の期待差分分類、一入力一回 decode／展開／full parse、特殊値・空白・属性・先頭ゼロ保持、旧 engine/ui 依存0、入力上限検査。§5.1 の三判定源・区分必須型・拒否 reason を契約前に固定し、全257 fixture の分類・期待根拠と P1 作業契約の存在を確認 |
| P2 最小縦断 | EEW＋VPWS50＋VPWP50、runtime、mailbox、checkpoint、通知 intent、最小 SSE/Chrome 表示 | O02/O04/O06/O07/O09/O10 成功、194period 保持、無変化 tick 0仕事、Q2=B、成否不明解決、P2 限定 E01（fixedBacklog の EEW250ms）と原因別 A/B 判定（4 条件と衝突試験は P3 の C4 で再検収）。IR01/03/06/08/14 の契約を事前固定し、単位固有保存失敗の隔離、緊急初回試行、意味鮮度の対象束縛、区分交差、queue 排出、E15 を検収 |
| P3 意味・出力・移行 | 残りの意味モジュール、旧v2移行、採用CLI/DSL、personal配線、津波縦断 | 全 route の正常／取消／復元が oracle を通り、一入力一保存単位、必須機能契約、移行直後続報、通知・export 故障隔離を検収。津波単位を閉じる前に運用区分・津波緊急通知と §7.5 の各系列を固定し、最小実描画経路で E01 を検収（津波の容量縮退の母集団は期待値の固定までで、測定は P4。D-P3-6） |
| **P4：display・GIS・実操作** | 完全 snapshot・容量契約・worker 詳細射影、地図・カード・県フォーカス・ドット・受信調停・EEW／津波・LOD・Chrome 記録 | 着手前に Q5-a/Q5-b と残る表示案、§7.10 の wire 契約を固定。T1〜T3・F01=A・F08=A・IR05=A・IR11=A を反映し D-AC01〜24、E01/E13a/E25/E26 を検収。危険区域配送欠落0、縮退中の別分野取消、版競合、緊急時 dim 保留、全 active EventID、階級非依存の同時配置、新着継続中の実 paint 到達を含める。§9.8 を追跡し、未裁定・未実測・目視未検収を Pass にしない |
| P5 並走検収 | 固定比較、独立購読照合、Pi72時間、開発機Chrome実表示 | 未分類重大差分0、資源ゲート内、旧系非退行、personal 有効の最終構成で EEW・津波の E01、入力停止排出、保存復帰、切断復帰を検収。P3 行の「personal配線」と「export 故障隔離」は 2026-11-13 の作者裁定で P3 から外し、P5 の前に要るかを決め直す（作るなら PERS-1〜5 と personal 有効の O09/O10 をここで検収）。P3 行の「旧v2移行」「移行直後続報」は同日に取り下げ。P3 行は他の契約が引くので書き換えない（読みは `reconstruction/contracts/p3-order-plan.md` の節「C15 の取り下げと C21 の外出し」） |
| P6 切替・rollback | 実行手順、表示・通知handoff、warm rollback、運用記録 | 新築単独の必須機能、旧state非変更、通知設定反映、rollback実走、版・hash・未確認事項が記録済み |

### 13.1 P0の未決と進行

P0は、未決事項を消して見せるphaseではない。P1作業契約 `P1-PARSER-BOUNDARY-001`（`reconstruction/contracts/`）は 2026-09-15 に起草固定し、check-manifest／check-sequences／check-contract の 3 検査が PASS した（発注OIDは統合担当が設定）。P0 の完了資材 ①〜④ の残りは §9.3 の REST 取得計画だけで、未決の裁定（Q5 の P4 前）とは独立に扱う。

- Q5未決でもP1/P2を進められる。
- Q7（2026-09-14 裁定済み、§11）を待たずにパーサ・保存・EEW基本経路を進められた。
- 採否未決機能の作り直しや削除は確定しない。
- Q5はP4本契約前に解決する。Q7は2026-09-14に裁定済み（§11）。
- 最終切替では未決を残さない。

### 13.2 P1のトークン実費

P1を最初の費用測定単位にする。

記録するもの:

- 作業契約IDと基準版。
- 実装、独立レビュー、修正、配送、再検証の各工程。
- 実際に表示・取得できたinput/output/cached token。
- モデル、試行回数、再作業理由。
- 人手修正量、意味的手直しの有無。
- 実測できない使用量は未計測として別記。

一工程のtokenだけで1サイクルの費用としない。P1の実費からP3以降の係数を更新する。両案のLOC見積もりの平均を、確定費用へ置き換えない。

根拠: `agenda-v2.md:162`（Vault Artifacts/FlEq/資料/2026-09-10-fleq-reconstruction-agenda-v2.md）。

### 13.3 一保存単位を閉じる条件

実装の完結単位は `I-U-*` とする。個別意味モジュールの純関数は先行検証できるが、次の統合境界を閉じずに多数の未接続部品を積まない。

```text
単位入力・複数subject方針
→ 個別意味関数
→ 組立てreduceUnit
→ persisted型・唯一のcodec
→ toView・intent・PublishedOutcome
→ 期限・batch・取消
→ 保存障害・通常終了
→ 復元直後の続報
→ 履歴oracle・構造条件
```

各単位契約には先行契約 ID、担当、凍結版、受入 ID を記す。共有型が未定なら、それに依存しない純関数までを作業範囲とする。未決の意味を実装者が推測で埋めて完成扱いしない。

P2 は対象単位の統合契約・§7.5 の測定 manifest・保存と終了契約を先に固定する。P3 は残る単位を一つずつ閉じ、最後に全 route の正常・取消・復元と共有資源の契約を検証する。

通常終了、consumer 隔離、復元副作用、観測 sink は後日の運用補足へ送らず、対応単位・基盤契約の受入に含める。

### 13.4 検証の報告

コード実装では、対象のbuildとtestを必須にする。永続化・共有状態・module scopeを触る契約はshuffleも必須とする。

- Pass: 実行して合格したもの。
- Fail: 実行して不合格のもの。
- Blocked: 必要な検証を実行できないもの。
- N/A: 当該契約に該当しないもの。
- 未確認: 未測定・未実行・実体不在。

本書起草のbuild/testは、read-only起草契約により未実行・対象外だ。実装時の完了条件を免除するものではない。

## 14. 新築の AGENTS.md 案

以下を `reconstruction/AGENTS.md` の本文案とする。

````markdown
# AGENTS.md — FlEq reconstruction

## 第一原則

シンプルで堅牢。
型で守る。
足す前に引く。

意味の正しさ、不確実性の明示、継続運転、有界資源、検証可能性を
必須制約にする。その中で状態所有者・同期条件・例外経路が少ない案を選ぶ。

## 要求の優先順位

1. ユーザーの最新の明示指示・裁定。
2. 採用済みP0 specと、その後の裁定記録。
3. 固定版の意味仕様・根拠付きoracle。
4. この作業契約。
5. 旧実装・旧文書。

旧実装と一致するだけで正しいと判断しない。
新出力をそのままgoldenへ書いて正解を作らない。

## 状態と境界

- state参照を交換するのはruntimeだけ。
- reducerは純関数。I/O、logger、通知、Date.now、timer生成をしない。
- gate/current/tombstone/必要履歴/intentを定義済み保存単位に収める。
- 別の権威あるcurrent storeを作らない。
- display、CLI、personal consumerへ可変stateを貸さない。
- persisted型、runtime型、wire型を分ける。
- durable/non-durableはfamily/slice契約で固定する。
- EEW currentはnon-durable。intent保存からcurrentを復活させない。
- parse済み入力を必須にし、optional引数で検証を迂回させない。
- 新runtimeから旧engine/uiをimportしない。
- 旧reader・移行・比較adapterはtools/test側だけに置く。

## 停止条件

次の兆候が出たら、該当する仕組みの実装を止め、契約と入力例を添えて報告する。

1. stateとは別に、正しい現在状態を持つstoreを増やす。
2. 変化検出のために全stateをstringifyする。
3. 複数JSONファイルのcommit journalやmanifestを自作し始める。
4. workerやMessagePortのqueue量を数えられない。
5. 表示が収まるまでDOM計測と候補生成を反復する。
6. 同じ電文を別の副作用のために再parseする。
7. freshnessを確認せず、最後の画面を正常表示として保持する。
8. 旧新差分を原因未確認のまま新goldenに更新する。
9. 「asyncにした」「上限がある」「型が通る」だけで
   性能・正しさを検収する。

停止は、根拠のない追加機構を作らないためのもの。
既に裁定されたQ2=BやP2条件付きparse分離を、再承認待ちに戻さない。
無関係な読解・fixture整理・許可済み検証は継続してよい。

## 仕組みを足す前の四点

1. 無いと壊れる具体的な契約。
2. それを示す入力例。
3. 最小の実装と、より小さい代替を採れない理由。
4. 将来削除できる条件。

変更説明には、増える状態と故障経路も記載する。
「将来役立ちそう」「念のため」だけを理由に追加しない。


## 最小実装・最小テスト

- 型・層・抽象・設定・helper を足す前に「無いと何が壊れるか」を一行で示す。既存の型・関数・標準機能で満たせるなら再利用する。
- 一実装だけのための interface、一製品だけの factory、変わらない値の利用者設定化、将来用の拡張点は作らない。境界の入出力を定める型や、実際に複数の採用 consumer が使う契約とは区別する。
- テストの目的は、受入条件、契約境界、実不具合の再発防止、corpus 履歴のいずれかに限る。
- 内部構造を写すテスト、同じ分岐を言い換えたテスト、private helper の形を固定するだけのテストは作らない。
- 一振る舞いにつき一テストを基本とし、値の違いは同じテストの表形式入力へまとめる。独立した故障境界や実機証拠を一つに潰す意味ではない。
- 追加した各テストについて「テストID → 対応する受入条件・境界・不具合・履歴ID」を成果物に一行で書く。対応を説明できない追加テストは除く。
- build・型検査・既定の必要検証を減らす口実にしない。実機が必要な受入を unit test の増量で代替しない。

## 入力・保存・通知

- 入力、queue、state、history、intent、wireに件数・byte上限を持つ。
- queue上限にはin-flightを含める。
- unknown、empty、missing、range、qualitative、0を区別する。
- 取消・期限切れ・正常empty・unavailableを区別する。
- 保存不能時は最新表示を続け、未保存を明示する。
- 保存ackで、より新しいメモリstateを上書きしない。
- rename後ack前の成否不明を成功・失敗のどちらかへ推測で倒さない。
- 通知intentは期限付きで発生元保存単位へ同居させる。
- 同じ通知を二重に鳴らさず（送ったか不明なものは出し直さない。§16 の H48 の例外を除く）、exactly-onceを主張しない。（§16 で改定）
- raw XMLやtokenを通常log、公開artifact、browser bundleへ混入させない。

## display

- 地図を主領域全面に敷き、その上の層に不透明な左右カード列を重ねる（表示設計 spec の DS-MAP-22）。発令中・現在有効な情報だけを載せ、あふれは通常・片側・同時発生ともページ送りとクリック可能なドットで扱う。
- 器は通常・見出し・伸縮・テロップの 4 種。見出しは 48px の帯 1 本、通常は採用 profile の宣言高。詳細は別の宣言高で被せる。津波 T1〜T3、同時発生時の EEW 宣言高と右列残余の見出し表示を守る。（§16 で改定）
- 地図は区域ごとの最大重大度を描き、カードと意味色トークンを共有する。容量縮退分野は最小事実と省略状態を明示し、詳細を版付きで取得する。他分野と接続・保存・復元状態を欠落させない。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）
- scene がページ・手動停止・県フォーカス・camera 所有・受信演出を管理する。周期フォーカスは作らず、通常受信で既存の手動 camera を奪わない。津波中は全体図固定を優先する。（→ 表示設計 spec §19 の DS-MAP-65 の一覧で改めた）
- codeとGIS体系で区域を結合し、名称から推測しない。
- hidden shelf、反復solver、全ページhidden mountを作らない。
- metadataだけでページ滞在・詳細の開閉・camera を初期化しない（周期フォーカスは存在しない）。
- 実paintの検収をDOM更新やrAF callbackだけで代用しない。

## public / personal

- mainは汎用の型付き拡張口だけを持つ。
- events JSON writer、exploration、personal REPL配線はpersonal側に置く。
- 拡張は非同期・有界にし、受理stateのcommit条件にしない。
- async関数内の同期CPU処理が隔離されたとはみなさない。
- personal必須機能未検収のまま切替完了と報告しない。

## 作業開始

実装契約ではbase_oid一致とclean treeを確認する。
不一致をfetch/reset/stash等で修正しない。

read-only契約では、契約に指定された開始条件とgit禁止を優先する。
read-only起草に実装用clean-tree条件を自動適用しない。

## 探索・変更範囲

- read_pathsとallowed_pathsを守る。
- 他checkout、ユーザープロファイル、global設定、認証情報を探索しない。
- 範囲外の問題は変更せず、根拠付きで報告する。
- package.json / lockfile / CI変更は専用契約でのみ行う。

## 検証

- 実装は対象buildとtestを成功させる。
- 永続化・共有状態・module scope変更ではshuffleを実行する。
- test用型検査も対象契約に従って実行する。
- 履歴oracleは初期状態・入力順・時計・設定を固定する。
- 実機目標を単体testの成功で代用しない。
- 実行不能はblocked。N/AやPassに置き換えない。
- 原因未確認のgolden更新をしない。

## gitと成果物

履歴操作・統合は統合担当が行う。
commit/push/fetch/merge/rebase/cherry-pick/reset/branch/tag/add/
restore/switch/stash/clean/worktree/configは禁止。

許可する読取りgit操作も作業契約に列挙する。
read-only契約でgit禁止なら実行しない。

実装成果物:
- allowed_pathsに限定したbinary-safe patch。新規fileも漏らさない。
- 変更file一覧。
- 実行commandと結果。
- 未実行検証と理由。
- 仕様差分、残存リスク、未確認事項。

配送・公開・統合は、その作業契約で明示された担当が行う。
````

停止条件の出典: `plan-chatgpt.md:841`（Vault To-Claude/Archive/FlEq_Reconstruction_Simple_Robust_2026-09-10.md）。四点の出典: `plan-hertz.md:40`（Vault To-Claude/Archive/2026-09-10-Astra_Codex_max_reconstruction.md）。

### 14.1 作業契約の型

```ts
interface ReconstructionWorkContract {
  contractId: string;
  mode: "read-only" | "implementation";
  objective: string;

  baseOid: string;
  cleanTreeRequired: boolean;
  readPaths: readonly string[];
  allowedPaths: readonly string[];
  allowedGitCommands: readonly string[];

  moduleIds: readonly string[];
  integrationContractIds: readonly string[];
  dependsOnContractIds: readonly string[];
  publicTypes: readonly string[];
  publicFunctions: readonly string[];
  allowedDependencies: readonly string[];

  fixtureIds: readonly string[];
  sequenceIds: readonly string[];
  expectedDecisions: readonly ExpectedDecision[];
  expectationEvidence: readonly EvidenceRef[];

  semanticDeadlines: readonly DeadlineContract[];
  deliveryDeadlines: readonly DeadlineContract[];
  retentionLimits: readonly RetentionContract[];
  resourceLimits: readonly ResourceLimit[];
  workDeadline: string | null;

  persistenceUnits: readonly UnitId[];
  persistedFields: readonly string[];
  nonPersistedFields: readonly string[];

  outOfScope: readonly string[];
  acceptanceChecks: readonly AcceptanceCheck[];
  testMapping: readonly {
    testId: string;
    purpose:
      | "acceptance"
      | "contractBoundary"
      | "regression"
      | "corpusHistory";
    referenceIds: readonly string[];
    behavior: string;
  }[];
  requiredCommands: readonly CommandSpec[];
  artifactRequirements: readonly string[];

  unresolvedQuestions: readonly {
    id: string;
    owner: "user" | "implementer" | "integrator" | "personal";
    blocks: readonly string[];
    resolveBy: string;
    requiredEvidence: readonly string[];
  }[];
}
```

`integrationContractIds` は対象の `I-U-*`、`dependsOnContractIds` は先行して凍結が必要な契約を指す。保存単位を触る実装契約で統合契約 ID を省略しない。

`testMapping` は追加・変更するテストごとに一行を持ち、`behavior` に確認する一振る舞いを書く。同じ目的の重複テストを増やさず、fixture の追加だけなら対応する既存テスト ID を記す。read-only 作業でテスト追加がない場合は空配列とする。

`resolveBy` は日付または明確な契約開始前・判定前の milestone とする。「後で」「P3」だけではなく、どの作業を開始するまでかを記す。未決によって変わる意味を実装者が埋めず、依存しない作業だけを先行できるよう `blocks` を具体化する。

## 15. 未決事項と起草で見つかった問い

### 15.1 ご主人の裁定が必要な項目

J1〜J3 は裁定済みのため、この表から外す。

| ID | 未決事項 | 推奨 A／代案 B | 裁定期限 |
|---|---|---|---|
| Q5-a | 必須掲載と器の割当 | **A：§8.5 の通常 214px・見出し 48px（帯 1 本）・伸縮・テロップの割当を製品要件にする。** B：割当・常設対象を変更する。未記載の種別・段階も含めて完結させる。 | P4 着手前 |
| Q5-b | 自動ページ送りの一巡上限 | **A：あふれ時の自動送りを最長 60 秒。** B：最長 120 秒。あふれをページ送りしクリック可能なドットを置くこと自体は裁定済み。§8.5.5 の手動停止・明示再開案、各ページの最小読取時間と最大対象数を合わせて裁定する。周期フォーカスは採用しない。 | P4 着手前。2026-11-27 に 1 ページ 12 秒（作者の裁定 17:06「Qは1ページあたり12秒」）、一巡の上限は置かない（統合担当の読み。表示設計 spec r5 の DS-PAGE-18・19） |
| Q7 | 現行機能の互換必須／廃止可 | 2026-09-14 に裁定済み（§11 の各行、空欄なし）。`--test` は互換必須。training／test の電文で音を鳴らさないことは R28＝A（2026-09-23）で決まり Q-NOTICE で閉じた（§5.1）。 | 裁定済み |

T1〜T3 は 2026-09-10 21:45 に裁定済み（§8.7.2）。

### 15.2 実装・検証で解決する問い

| ID | 問い | 必要な証拠・決める内容 | 解決期限 |
|---|---|---|---|
| N1 | Pi の filesystem で保存の成否不明をどう判定するか | file／directory sync、rename 前後の障害注入、再読込による世代判定 | P2・P5 |
| N2 | REST で回復できる範囲はどこまでか | 契約・権限・種別・取得期間・欠落検出の実証。未対応を回復済みにしない | 対象範囲は各 P3 単位契約前、実 API の権限・coverage 証拠は P5 前（§10.5） |
| N3 | 各 GIS の正規入力・利用条件・coverage は揃うか | archive、hash、区域体系、再生成手順、津波予報区を含む欠損一覧 | P4 |
| N4 | 公開物へ含められる資材の境界は何か | main／personal の source・bundle・npm pack・artifact を含む配送検査 | 公開前 |
| N5 | 最大正規入力と同時発生時の容量開始値は足りるか | corpus の byte 数・展開量・queue・snapshot・checkpoint・RSS | P1〜P5 |
| N6 | Pi 受信時刻と Chrome 実 paint をどの精度で対応付けられるか | 時計誤差、trace、対応 ID、測定不確かさ | 測定方法は P2 A/B 判定前に凍結、最終構成は P5 前に再確認（§7.5） |
| N7 | parse 分離 B が必要か | 大型 XML 直後 EEW の O9。§7 の移行条件に従う | P3（C3a の配置で構成として閉じ、C4 の衝突試験と parse 母集団の E01 で記録） |
| N8 | 旧 v2 と補助保存物の移行入力に整合した切り口を作れるか | 読み取り専用コピーの世代・時刻・相互参照検査。不明部分の移行報告 | P3 |
| N9 | 新旧の依存・build・CI・配送をどう分離するか | `reconstruction/` 専用 target、旧成果物の非上書き、公開物の検査。P1作業契約 `P1-PARSER-BOUNDARY-001` | P1 |
| N10 | 再放送・studio 等の実際の外部契約は何か | コマンド・docs・tests・使用側の棚卸し。Q7 と混同せず材料を出す | 対象機能の実装契約前 |
| N11 | 未保存中の取消を再起動で失った場合、回復限界をどう運用表示するか | 回復可能範囲、last-known 表示、確認手順、rollback 手順 | P5・P6 |
| N12 | 全体図用・zoom 用の間引き率をいくつにするか | 元形状との比較、境界・島・細部、点数・byte 数、層切替と操作性能。率は層別に固定する | P4 GIS 契約で候補固定、P4 検収で確定 |
| N13 | SVG／Canvas／WebGL のどれを採るか | 同じ資材・viewport・DPR で paint、操作、hit test、境界品質、保守範囲を比較する | P4 |
| N14 | 区域名テーブルと県所属対応をどう生成するか | 元 GIS 属性・コード表の出典、code/name/所属 schema、47 県・1,894 区域の照合、名称不明の扱い | P4 GIS 契約前 |
| N15 | wheel・pan・離島 inset の camera 規則をどう固定するか | §8.6・§8.8 の手動所有保護・津波固定を前提に、層切替閾値・zoom 上下限・drag 範囲・EEW 退避復帰案の採用値と遷移 fixture を固定する | P4 scene 契約の camera の発注（P4 計画の S1 発注 2）の前（→ 表示設計 spec §19 の DS-MAP-38 で枠なしに決まった。扱いは DS-OPEN-97） |
| N16 | 操作・受信演出・ページ timer の調停案をどう確定するか | §8.5.5 のドット手動停止・明示再開、§8.6 の線 1 本・詳細所有・6 秒起点、§8.8 の camera 優先順位を採否決定し、同時発火・取消・古い timeout の期待遷移を固定する | P4 scene 契約前（ページの分は P4 計画の S1 発注 1 の前、camera との調停の分は S1 発注 2 の前） |
| N17 | 器・詳細・緊急大カード・ページ予約をどう固定するか | 全種別割当、正確なモック事象 ID・viewport、時計とドット予約、EEW 宣言高、同時発生時の最小残余、詳細内部分割、伸縮行高、最大件数での全対象到達を宣言値だけで検証する | Q5 裁定後、P4 component 契約前 |
| N18 | 正規津波予報区 GIS をどう線へ加工するか | 裁定済み T1〜T3 を前提に、予報区境界・海岸区間・島・複数区間・警報種別を対応させる。県輪郭代用との差を検証する | P4 GIS 契約前 |

Q13 の「複数保存単位の同時 commit が必要な例が残るか」は §4 の結論を維持し、未決事項へ戻さない。

### 15.3 personal側で必要な追加材料

| ID | 必要な確認 | 切替への影響 |
|---|---|---|
| PERS-1 | events JSONの全field、読込み側、schema互換 | 未確認のままexport互換をPassにしない |
| PERS-2 | explorationの全操作・保持・性能・依存 | mainのみ完成しても切替不可 |
| PERS-3 | personal REPLコマンド一覧と副作用 | §11とは別に同じ形式の採否・契約表を作る |
| PERS-4 | consumer queue満杯時に許される欠落と再生成方法 | mainの受理を止めずに成立する保証を定義 |
| PERS-5 | personalの同期CPUがEEWを妨げないか | 実配線でO09/O10を通す |

このcheckoutには実体がないため、今回の確認済み事項には含めない。

### 15.4 最終表示端末

Q6として、最終的なviewport、DPR、zoom、画面サイズ、視聴距離を確定する。

現時点では開発機Chromeを検収端末とする。PiのブラウザRSSを予算へ加えたり、Piの描画性能を測定済みとしたりしない。将来Piへブラウザを置く場合は、追加の端末・資源検収となる。

### 15.5 根拠の更新で修正した点

- 両案の旧Node780 MB前提を採らず、提示された161 MBを並走開始時の基準にした。
- 両案・旧文書の「全体保存4 MiB」をそのまま採らず、現物の16 MiBを確認した。新築では単位別予算へ分ける。
- RFの`durable`だけで保存分類せず、地震・速報の別経路の保存を取り込んだ。
- VPNO50→気象状態、VPOA50→速報状態の横断を保存単位へ収めた。
- 津波観測を一律EventID単位にせず、現物のVTSE51/52独立familyとstation identityを保持した。
- `source:"repo"`を原本証明として扱わない。
- card中心の旧提案を、中央地図と左右固定列へ置き換えた。
- 保存待ちで受理を止める経路を、Q2=Bに従う単一更新担当と非同期checkpointへ統合した。
- EEW currentのnon-durableと、Q4によるintent保存を分離して明文化した。

本書に記した性能値、容量開始値、新しい保存・表示・通知契約は仕様案だ。build/test、fault injection、実paint、Pi並走、personal実配線による検収は今後の各phaseで行う。

### 15.6 改訂差分（2026-09-10 夜、ヘルツ）

- J1＝A、J2＝B、J3＝A を裁定済みに変更した。Q5-a・Q5-b・Q7 は保留を維持した。
- 周期フォーカスと空カードを廃止し、全面地図・半透明カード・右下時計の構成へ変更した。
- ホバーを縁取り・名札・線 1 本に限定し、高さを変えない契約へ変更した。クリックで詳細を開閉する。
- 詳細を他カードへ重ね、列の並びを保つ契約にした。宣言高さによる下端補正と、隠れるカードの減光を追加した。
- 通常 214px・見出し 48px（帯 1 本）・伸縮・テロップの器と、あふれ時だけ最長 60 秒で巡回する推奨案を追加した。
- 受信時の flash→zoom→自動詳細→初期 6 秒後の復帰と、古い timeout の無効化を追加した。
- EEW の猶予秒を除き、震度 3 以上の全区域を収める zoom を明記した。
- 都道府県／市区町村の 2 層、県フォーカス、wheel・drag、LOD・描画品質・区域名生成の要件を追加した。
- 見出しの container／on／band と下辺の基準 4px 帯を継承し、縦リボンを不採用とした。
- 津波の左列大カード・海岸線表示・EEW 同時表示を未裁定の叩き台として追加し、3 点の裁定を §15.1 に分離した。
- display の構造検査と P4 受入条件を更新した。最終端末未定・開発機 Chrome 検収という §15.4 の条件は変更していない。
- （Liebe 反映）津波の T1〜T3 と避難文言・右ペインへの寄せを 2026-09-10 21:45 の裁定で確定に変更し、§8.7.2・§9.4.1・§15.1 を更新した。
- （Liebe 反映 22:05）見出しの器を 96px から帯 1 本 48px（本文なし・最上階級だけを 1 行）へ変更し、片側に寄せた状態の「全部見出し → 空きが許す限り上位から通常へ戻す」規則と、直近の地震の見出し化を §8.7.2 に追記した。


- （2026-09-11、display 改訂）独立レビュー（gpt-6-astra xhigh）の F01・F06〜F10・F19 を反映。ご主人裁定 F01=A（snapshot 超過は分野別に最小事実へ縮退・版付き個別取得）、F08=A（EEW 宣言高＋右列残余の見出し）、ページ送りの統一（「ほか N 件」撤回・クリック可能なドット）。§8.1〜8.8・§9.4 を差し替え、§9.8（台帳 36 項目対応表）を新設、§0.1・§0.2・§1.3・§3.5・§13・§14・§15 の旧記述を同期。
- （2026-09-11、engine 契約改訂）F02〜F05・F11〜F18 を反映。SSE／worker／意味鮮度の監視、履歴復元の副作用抑止、通知 timeout と EEW 優先、通常終了と最終保存確認、保存 3 秒境界、U-* 統合契約、公開 outcome・consumer 隔離を具体化した。
- EEW の P2 A/B 測定プロトコルを §7.5、性能・構造・Pi 資源の共通試験条件と判定式を §9.9 に集約した。経験的閾値は暫定とし、正式試験前の凍結担当・時期を指定した。
- §14 に最小実装・最小テストの規則を追加し、§14.1 に統合契約・先行依存・テスト対応表・未決事項の解決期限を追加した。
- 本改訂は契約文の補完であり、実装・build・test・実機検収の完了を意味しない。
- （2026-09-11 深夜、v3.1）同スレッドの scoped 再レビュー R01〜R13 を Liebe が反映。詳細の版束縛を対象分野の内容版へ緩和（R01）、U-E／U-T 縮退中の緊急表示維持（R02）、通常終了の期限凍結 `finalizationAt`（R03）、自動詳細の取得待機上限 5 秒（R04）、outcome の保存状態の順序（R05）、復元候補の照合を UnitState 参照へ（R06）、E06／E07／E18 の判定式（R07）、replay の副作用条件（R08）、P2 母集団の循環除去（R09）、`freshnessSuspect`（R10）、索引の同期（R11〜R13）。


- （2026-09-12、v4）ChatGPT Pro 独立レビュー IR01〜IR14 を契約へ反映。単位別保存再試行、運用区分の全経路伝播、EEW→津波緊急→その他の通知順、通常合法最大での危険区域配送欠落0、原因別 A/B 判定、worker 詳細ページ射影、対象別の意味鮮度解除を明文化した。
- ご主人裁定 IR05=A により津波の受信→実表示も p99 250ms を開始目標とし、発令・引上げ・区域拡大と解除・降格を別系列化した。IR11=A により受信ページ移動で巡回進捗を巻き戻さず、継続有効 ID の実 paint 最大待ちを受入へ追加した。（→ 例外: 津波のカードと気象の警報のカードは、新着のページから番号順に進む〔作者の答え 2027-01-01「新着のページから番号順」。聞いたのは津波と気象の警報のカード。P4-TSUNAMI-ARRIVE-001 の P4-TSA-D-NEXT、P4-WARNING-ARRIVE-001 の P4-WNA-D-NEXT〕。川の氾濫の警報のカードにも当てる〔統合担当の決め。作者には聞いていない。P4-RIVER-ARRIVE-001 の AC03 (1)〕。「地震 24時間」は元のページの続きから）Q5-b の推奨60秒は保留を維持する。
- 緊急時の県 dim 保留、津波階級に依存しない同時配置、全 active EventID に対する bounds・終了条件を追加。詳細取得 timeout は5秒から2秒の共通契約へ変更し、地図層切替 E25・提示フレーム間隔 E26 を定義した。
- E07 の三窓連続増加は要調査シグナルへ変更し、最大待機年齢・排出期限・周期末 backlog を合否条件とした。IR15 は台帳対応表へ E10/E15 の残余費用計測を追記した。本改訂は契約補完であり、実装・試験・P0成果物の完成を意味しない。

## 16. 利用者から見た振る舞い表の決まり（2026-10-17〜19）

この節は、利用者から見た振る舞い表で作者が 2026-10-17〜19 に決めたことの記録である。
決まりの真実源は repo 外の振る舞い表で、この節はそこから新築に効く決まりだけを写した。
この節と本文が食い違うときは、この節を優先する。

### 16.1 決まりの一覧

音の段の名前は、最も重い音（critical）、警報の音（warning）、普通の音（normal）、最も軽い音（info）、取消の音（cancel）を指す。

「改める本文の行」の印は次のとおり。

- `:<行>` は、その行の中で文言を置き換えた行（末尾に「（§16 で改定）」がある）。
- `:<行>※` は、契約から引かれているので文言を変えていない行。この節を優先して読む。
- `:<行>†` は、引かれていないが、後の契約や P4 で書き直すので今回は変えていない行。

「運ぶ契約」の未起草は、C16 `P3-RECOVERY-001`、C18 `P3-CLI-REPL-001`、C19 `P3-TERMINAL-OUTPUT-001`、C20 `P3-WEATHER-NOTICE-001`、③ U-W の正本の持ち方、P4 の契約群である。
`P2-CHROME-EEW-001` は P4 で作り直す試作の画面なので、この節の決まりに合わせて直さない。

| ID | 決まり | 改める本文の行 | 運ぶ契約 |
|---|---|---|---|
| H01 | 平常時は接続の状態を出さない。目立たせるのは、切断（1 度も繋がらない・受信を止めた時を含む）、音や通知が使えない時、処理が止まった時・応答しない時、画面の更新が止まった時、受け取った情報かカードを表示できない時、手元の時計を確かめ終えていない時（P4-EEW-CLOCK-MARK-001。白い行にするのは統合担当の決め）、緊急地震速報が予報から警報に変わった時だけにする（P4-STATUS-NOTICES-001 AC02・AC05）。未確認は控えめな側に置く（H04）。 | :1426 | P4（試作の `P2-CHROME-EEW-001` P2-A9-AC09 は状態の行を常に出すが直さない） |
| H02 | ヘッダの帯は作らない。状態は出すものがあるときだけ地図の上に浮かせ、要る大きさだけを使う。 | :1426、:425※、:780†（§5.4 の「常設状態領域」は浮かせる札の置き場を指す） | P4 |
| H03 | 時計は列に場所を取らず、地図の上の真ん中に小さな半透明の札で浮かせる。異常の印はその横に並べる（暫定。位置と大きさは P4 の見本で詰める）。 | :1427、:425※、:424†、:1454†、:1550†、:1619†、:1624†、:2940†（時計の予約） | P4 |
| H04 | 確認が取れた分野から通常の表示に戻す。分野の未確認は控えめな側に置き、目立たせない（手元の時計の「時計未確認」は別で、H01）。取り直しの最中に残っているカードは薄くせず、「再取得中」の表示を付けるだけにする（表示はカードを作る契約 C0・T0・C1 が持つ。→ 気象の警報のカードは P4-WARNING-CARD-001 の AC06 (1)）。確認の取り方は H41 の突き合わせと同じ道具で作る。 | — | C16（戻す仕組み）、`P2-SHARED-RUNTIME-001` P2-A1-CONFIRMATION（whole marker は coverage の確認で外す形のまま）、P4（見せ方） |
| H05 | 個人契約で受け取れる電文は、すべて画面に出すことを新築の目標にする。P4 で見せ方を決める範囲もこれにする。 | —（§8.5.2 の器の割当は Q5-a で全種別へ広げる） | P4、`P3-UNIT-TABLE-001` の coverage 表の ignored 行（:495 の種別が個人契約で受け取れるかは未確認） |
| H06 | EEW の最終報は普通の音にし、通知の本文に「最終報」と書く。警報の区分のままで、まだ終わっていない警報の音と置き換わる最終報だけは、警報の音を、普通の音と同じ長さにして 1 回鳴らす（2026-12-26 作者、`P4-EEW-FINAL-SOUND-001`）。第 1 報、警報への切替、危険が増した続報は今の音、取消は取消の音のまま。 | — | `P2-EEW-UNIT-001` の Q-NOTICE.payloadRules（level の式と body）、`P3-NOTICE-LEDGER-001`（P3-NL-AC12） |
| H07 | 新築の EEW の画面は、地図に加えて地名の一覧も出す。予想の震度は「最大予測震度」と書く。 | — | P4 |
| H08 | 地震は最大震度 5 弱以上か長周期地震動階級 2 以上で最も重い音にする。同じ地震の続報は、強く・広くなった報だけを最も重い音にする。詳しい報の後から来た震度速報は、5 弱以上ならいつも最も重い音（作者 2026-12-23・12-24、P4-NOTICE-QUEUE-001）。緊急画面と端末の最も重い枠も同じ境目にそろえる。 | — | `P3-UNIT-Q-001` P3-C7-NOTICE-LEVELS、`P3-UNIT-Q-CAPACITY-001` の P3-QC-AC06、C19（端末の枠）、P4（緊急画面） |
| H09 | 津波注意報も警報の音にする（16.2.1 のしきい値と合わせて決める）。大津波警報への引上げは最も重い音、観測の報は最も軽い音で 1 回のまま。通知の固定優先群の「津波緊急」は音の段から切り離して判定する（下の注）。 | —（:951※ は群の判定を切り離せば本文どおり） | `P3-TSUNAMI-UNIT-001` P3-C5-NOTICE-LEVELS（置き換えの段は `P4-TSUNAMI-REPLACE-LEVEL-001`） と通知の優先順の導出、`P2-NOTIFICATION-DELIVERY-001` P2-A7-IR03 の津波緊急の判定、`P3-NOTICE-LEDGER-001`（P3-NL-AC11） |
| H10 | 「今すぐ避難！」のような呼びかけの文言は出さない。重さは色と点滅で見せ、文字は電文の事実（区域、到達予想、高さ）だけにする。例外: 火山の警報の電文の文を引く所（P4-VOLCANO-CARD-001 の D-H10）と、決まった形に分けられない記録的短時間大雨の報の、見出しの文を引く所（P4-HEAVY-RAIN-CARD-001 の D-H10）。（→ 点滅は 3 つの区分で同じ。重さは色と太さで見せる。表示設計 spec §38） | :22、:51、:415、:431、:1326、:1600、:1626、:1865、:2777、:1332※、:1852※ | P4（`P3-TSUNAMI-E01-001` は帯を作らないので変えない） |
| H11 | 気象・土砂・洪水は、危険警報（L4）と特別警報（L5）で通知と音を出す（L4 の音は作者 2026-11-21）。洪水は「氾濫発生」に変わった時も出す（作者 2026-12-20）。危険度が上がったお知らせを作らない決まりは見直す。 | :2325†（`notify` の weather の既定は C20 で on） | C20（`P3-WEATHER-NOTICE-001`。U-W と U-L に当て、記録的短時間大雨情報は普通の音、作者裁定 2026-11-01）。画面のお知らせは §16 の候補表の「消えた理由と欠けの件数のお知らせ」の契約（作者裁定 2026-11-01 の問い 3=B） |
| H12 | 南海トラフの調査中は普通の音にする。巨大地震警戒は最も重い音、巨大地震注意は警報の音のまま。 | — | `P3-UNIT-N-001` P3-C8-NOTICE-LEVELS、`P3-UNIT-N-SERIES-001` の P3-NS-AC05（採った現況が今見える形で巨大地震注意なら warning、作者裁定 2026-10-25、P3-NS-AC03 の (8)、`P3-UNIT-N-NOTICE-001`） |
| H13 | 竜巻注意情報は普通の音、目撃情報があれば警報の音にする。 | — | `P3-UNIT-M-001` P3-C13-NOTICE-LEVELS（目撃の判定は P3-C13-TORNADO-PAIR のまま）、`P3-EXPIRY-FORM-001` の P3-EF-AC07 |
| H14 | 新旧は種類ごとに気象庁の資料が書く発表時刻で比べ、報番号は使わない（16.2.5）。EEW も同じ。種類別の比較時刻に加え、同時刻のときの Control/DateTime まで一致し、中身の違う 2 通は「未確認」とし、最後に確定した情報を残す。 | :63 | `P3-REVISION-ORDER-001` の後継の横断修正（新規）、`P2-EEW-UNIT-001` と `P3-LIFETIME-AND-EEW-GATE-001` P3-LIFE-D-LATE（報番号の比べ）、`P2-WEATHER-CURRENT-UNIT-001`（同時刻の後着）、全 unit の codec |
| H15 | 続報と訂正で変わった項目を示す。訂正の通知もどこが変わったかを示す。例外: 待機画面の行には続報・訂正の印を足さない。通知と端末で扱う（どちらも未実装。作者の裁定 2026-11-27 17:29、問い U）。 | — | P4、通知の本文にも書くなら各 unit の payloadRules |
| H16 | 取消には何を取り消したかを書く（例「震度速報を取消」）。取消の見出しと通知に震源名と発表時刻を入れる。 | — | `P2-EEW-UNIT-001` Q-NOTICE.payloadRules（取消の title と body）、`P3-UNIT-Q-001` ほか各 unit の取消の payload、`P3-NOTICE-LEDGER-001`（P3-NL-AC10） |
| H17 | 取消は画面に出し、事由を添える。取消、期限切れ、容量で押し出された、を画面で見分けられるようにする。 | — | `P2-SNAPSHOT-SSE-001` P2-A8-NOTICE（取消・期限切れ・押し出しのお知らせ）、各 unit の容量の退去、`P4-REMOVAL-NAMES-001`（消えた物の一覧の 1 件に、名前と発表の時刻。取消の報の見出しと本文は添えない、統合担当の決め P4-RN-D-TEXT）、P4（試作の P2-A9-R59 は直さない） |
| H18 | 取り消された地震は一覧に残し、取消と分かるようにする。今日の地震の件数は取消を除いて数える。（→ 表示設計 spec §20 の DS-QROW-41 で改めた: 件数は発生から 24 時間の数） | — | `P3-UNIT-Q-001` P3-C7-CANCEL-SCOPE（view に取消の印で残す）、`P3-UNIT-Q-CAPACITY-001` の P3-QC-AC07（取消の一覧の印 cancelledSummary と、件数の数え直し。最大震度は P4-QUAKE-RECORD-001 で外した）、件数は C19 と P4 |
| H19 | 元の報を通知したものは、その取消も通知する。全分野の決まりとする。洪水の 36 時間の期限切れも、知らせた予報だけで通知する（作者 2026-12-20「しない」）。気象と土砂は、取消を知らせる時はいつも取消の音も出す（作者 2026-12-20「取消にも音を付ける」・2026-12-25「4 と 5 の両方で付ける」）。切断・停止の間の取消も、取り直しで採れた時に報ごとに 1 回知らせ、音も繋がっている時と同じ（作者 2026-12-24「地震も含めて通知」「取消の音も付ける」、P4-NOTICE-MARK-001）。取り直さない種類（噴火速報・噴火観測報など）は含まない。 | — | C20、各 unit の LEGACY-DIFF の取消の条件（今は「取消の直前まで画面に出ていた対象」）、`P3-NOTICE-LEDGER-001`（P3-NL-AC09） |
| H20 | EEW は最終報から 2 分、最後の報から 10 分で閉じる。時計を確かめる前に受けた報は、受けた時から数える（`P4-EEW-EXPIRY-001`）。EEW が続く間に同じ地震の震度速報が届いたら、EEW は閉じず、反対側の列に震度速報を出す。閉じたあとの震度速報は通常のカードとして残る。EEW と震度速報は運用区分（通常・訓練・試験）と地震識別番号で結び付け、正しく読めた震度速報の発表と訂正だけを使う。EEW の取消の知らせは止めない。 | — | `P3-LIFETIME-AND-EEW-GATE-001` P3-LIFE-D-EEW（最終報から 2 分を足す）、`P2-EEW-UNIT-001`（最終報で current を除く所）、P4 |
| H21 | 緊急カードは「右は緊急の列、左はそれ以外の列」に統一する（暫定。細かい配置は P4 で詰める）。 | :1865、:1597※、:1332※、:1852※、:1601†、:1615†、:1617†、:1619†、:1624†（§8.7.2・§8.7.3 の配置） | P4 |
| H22 | 起動と再接続のたびに津波の電文を取り直す。終わるまで津波の欄に「再取得中」の表示を出す（形は津波のカードの契約 T0 で決める）。 | — | C16、`P3-TSUNAMI-UNIT-001` P3-C5-N2、P4（津波のカードの場所は T0、上の中央の行は P4-DOMAIN-STATUS-001） |
| H23 | 期限で消すときは、理由と最終更新の時刻を全分野で同じ形で出す。何時間で消すかは電文の有効期限を使い、有効期限の無い種類だけこちらで決める。 | :735※ | `P3-UNIT-L-001` P3-C10-ACTIVE-EXPIRY、`P3-UNIT-Y-001` P3-C14-EXPIRY、`P3-UNIT-N-001` P3-C8-CURRENT-EXPIRY、`P3-UNIT-M-001` P3-C13-TORNADO-EXPIRY、`P3-UNIT-V-001`（噴火の期限）、`P3-EXPIRY-FORM-001`（期限切れの保留と記憶、U-T・U-F・U-M の形、時計の根拠ごとの当て方。短命の解説〔M18〕は見える長さを有効期限にしない、分岐 P3-EF-D-TRANSIENT-VALID=A。VTSE41 の若干の海面変動だけの予報の有効期限は P4 で決める、作者裁定 2026-10-25。→ 出さないので、有効期限も読まない〔作者の答え 2026-12-28「出さない」、P4-TCD-D-END〕）、`P3-UNIT-Q-CAPACITY-001` の P3-QC-AC08（U-Q の期限切れの記憶）、`P3-SEISMIC-EXPIRY-VIEW-001`（U-Q の時計未確認の間の表示の期限切れ。事実・守り・当日の履歴を残す保留の印）、`P3-UNIT-N-SERIES-001` の P3-NS-AC03・AC04（巨大地震警戒の二段と情報の期限切れの記憶）、P4 |
| H24 | 切れている間は「切断中・再接続を試行中／最終受信 HH:MM」を目立たせ、繋がり直したら消す。CLI では 1 回の切断に 1 回デスクトップ通知を出す（16.2.4）。 | — | C19、`P3-DMDATA-CONNECT-001` P3-C2-RECOVERY、`P3-DMDATA-CONNECT-002`（最後の frame の時刻 HostStatus.lastFrameWallMs、切断の数 HostStatus.lostConnections）、P4-STATUS-NOTICES-001 AC02 (3) |
| H25 | 何度か接続が切れたら、「回線が不安定です」の 1 つの知らせにまとめる。 | — | C19、画面には出さない（DS-EEWS-52 (3)）、回数の材料は `P3-DMDATA-CONNECT-002` の HostStatus.lostConnections（view には載せない） |
| H26 | 切れていた間と止まっていた間の電文を、一覧に出る全分野で取り直す。dmdata への負担は 3 つで抑える（16.2.3）。 | — | C16、`P3-DMDATA-CONNECT-001` P3-C2-RETRY（繋ぎ直す間隔）、`P3-DMDATA-CONNECT-002` P3-DC2-D-BACKOFF（繋ぎ直す間隔を延ばす）、各 unit の N2（P3-C7-N2〜P3-C14-N2） |
| H27 | 取り直しで拾った、いまも有効な引上げは、軽い音を 1 回鳴らし（どの段かは C16 で決める）、発表時刻と、取り直しで拾った情報だと分かる表示を大きく出す。大津波警報と津波警報は、その種類のいつもの音で鳴らす（大津波警報への引上げは最も重い音、津波警報は警報の音）。途中の報は鳴らさない。前の回に鳴らないまま終わった、いまも有効な警報は、起動の後の取り直しの採用で 1 回知らせる（作者 2026-12-24「再起動の後に 1 回知らせる」、P4-NOTICE-MARK-001）。噴火速報も同じ（作者 2026-12-25「1 回知らせる」。本文は取り直さず、手元の記録で決める）。既存の pending・送信済み・送信したか不明の記録と照合し、同じ引上げの通知を重ねない。何と比べた引上げかと、照合に使う同一性と記録期間は未定（C16 で決める）。 | :674、:991、:2220、:2224※ | C16、各 unit の recovery の通知（`P3-TSUNAMI-UNIT-001` ほか）、`P3-NOTICE-LEDGER-001`（P3-NL-AC13）、`P3-WEATHER-NOTICE-001`（U-W・U-L は L4・L5 に上がったときだけ、info の desktop＋音、作者裁定 2026-11-01）、U-R も L4・L5 と「氾濫発生」だけ（作者 2026-12-20「出さない」・2026-12-24「原因の側を直す」、P4-NOTICE-TEXT-SOUND-001） |
| H28 | 切れていた間の EEW は出し直さず、「緊急地震速報 HH:MM–HH:MM は未確認」と控えめに出す。EEW の一覧と照合できたら消し、照合できないまま時間がたったら上端の中央から外して H39 のまとめへ移す。履歴にも残す。 | — | C16（外すまでの時間も決める） |
| H29 | 一度も繋がらないときは、繋がらない理由（ネット、API キー）と対処の手引きを出す。 | — | `P3-DMDATA-CONNECT-001` P3-C2-RETRY（理由を接続の状態に載せる）、`P3-DMDATA-CONNECT-002` P3-DC2-D-REASON（繋がらない理由 HostStatus.lastFailure）、C19、P4-STATUS-NOTICES-001 AC02 (3) |
| H30 | 南海トラフの情報の一覧も、再起動の後に戻す。 | :394※、:477※、:512※ | `P3-UNIT-N-001` P3-C8-SUBJECTS（情報系列を保存する。永続 schema の移行と 288 KiB の見直し）、`P3-UNIT-N-SERIES-001` の P3-NS-AC01 |
| H31 | 分野ごとに、止まっていた間がどうなったか（「再取得中」「再取得失敗」「情報が未確認」）を、上の中央の灰色の行に文言で出す。確認が済んだ分野は行から消し、済んだ事の字は出さない。ただし再取得に失敗した分野は、確認が済んでいても「再取得失敗」を出す（表示設計 spec の DS-EEWS-54〜57、契約 P4-DOMAIN-STATUS-001）。 | — | C16、`P2-SHARED-RUNTIME-001` P2-A1-CONFIRMATION、P4 |
| H32 | 停電中の受信は保証しない。電源が戻って起動したら、止まっていた間のダイジェストを出す（16.2.3）。 | — | C16、P4 |
| H33 | 再起動の後、画面にカードが無い EEW は鳴らさない。 | :997※、:999※ | `P2-CHECKPOINT-SHUTDOWN-001` P2-A3-AC01、`P2-EEW-UNIT-001`、`P3-LIFETIME-AND-EEW-GATE-001`（H48 とは別に、復元した EEW の intent の配送可否を current の有無で制限する） |
| H34 | 台風の予報などを黙ってこぼさない。切り捨てた印を画面に出す。 | — | P4（`P3-UNIT-Y-001` は切り捨ての印を持つ） |
| H35 | EEW、津波、大きな地震は、上限で落ちない作り（容量を先に取っておく）にする。「処理できていません」の表示は最後の網に下げる。保証は測れる条件で書く。 | — | 容量を先に取る新しい契約、`P3-CURRENCY-COVERAGE-001`（最後の網）、`P3-EEW-GATE-EVICT-001`、`P3-TSUNAMI-UNIT-001`・`P3-UNIT-Q-001` の容量の分岐、`P3-UNIT-Q-CAPACITY-001`（U-Q の守る線・観測点の畳み・N_guard） |
| H36 | 地震の保持件数を増やす。数は、過去の大地震の後に震度 3 以上が何件続いたかを実例から数えて決める。 | :475※、:570※ | `P3-UNIT-Q-001` P3-C7-CAPACITY、`P3-UNIT-Q-CAPACITY-001`（件数 512 は据え置き〔P3-UNIT-Q-CAPACITY-001 の時点〕。件数 1024 は P3-SEISMIC-EVENT-LIMIT-001 で作者裁定（P3-SEL-D-LIMIT=A）。R1〔能登 2024〕の実例は 2026-12-29 に数え、大地震の後の 24 時間に震度 3 以上が 105 個、全部で 210 個。Q-QC-H36 は閉じた） |
| H37 | EEW、地震、津波は、画面に送るときに要約へ落とさない。災害の日の測定をこの線で測り直す。旧予算の収容保証は成り立ち直しが要る。公開形式・予算・最大合法入力を変更の契約で固定する。 | :1396、:1865、:1332※、:1372※、:1397※ | `P2-SNAPSHOT-SSE-001`（P2-A8-RES-06 に分野の優先を足す新しい契約）、`P3-DISASTER-CAPACITY-001`（測り直し） |
| H38 | 気象警報の置き場は、普段の日の数に十分な余裕を持てる大きさにする（:513・:514 の base と partial の合成で満たす。同じ警報は最新の版だけを出す）。 | :572※ | `P2-WEATHER-CURRENT-UNIT-001`、`P3-UW-CANON-001`（③ U-W の正本の持ち方） |
| H39 | 落としたもの、押し出したもの、取りこぼしたもの、通知したか不明なものを 1 か所にまとめ、分野と件数だけを出す（16.2.6）。 | :1411※、:989※ | `P2-SNAPSHOT-SSE-001` P2-A8-NOTICE（件数を wire に載せる）、`P2-EEW-UNIT-001` Q-NOTICE.capacity、各 unit の退去、P4、`P3-NOTICE-LEDGER-001`（P3-NL-AC14）、`P4-REMOVAL-NAMES-001`（通知の道具が無い機械では、今回の起動で作ったデスクトップの通知が期限で終わっても数えない。P4-RN-AC04） |
| H40 | 全部のカードに更新時刻を出す。例外: 今日の地震のカードには出さない（作者の裁定 2026-11-27 16:11、表示設計 spec r5 の DS-QROW-24）。（→ P4-QUAKE-CARD-001 の AC01 (5) で当てた。気象の警報のカードは見出しの時刻〔P4-WARNING-CARD-001 の AC01 (5)〕）例外: 火口周辺警報と噴火警報（居住地域）のカードは、見出しに時刻を出さず、火山の行ごとに警報の時刻か日付を出す（P4-VOLCANO-CARD-001 の AC02 (1)(4)・AC04 (2)） | —（§8.5.3 の表に P4 で足す） | P4 |
| H41 | 繋がっているのに来ないことに気付けるようにする。分野ごとに、前に確かめた境界から dmdata の一覧をたどって突き合わせ、差があればその分野を未確認にする（画面の字は、取り直しが走っていれば「再取得中」、失敗すれば「再取得失敗」、済んでいれば「情報が未確認」。16.2.3）。 | :1192※ | C16、`P2-WEATHER-CURRENT-UNIT-001` P2-A5-SEM-01 |
| H42 | 手元の時計に頼らない。新旧は電文どうし、期限は接続先の時刻で直した時刻、待ち時間は戻らない時計で数える。直す仕組みができるまで、起動時の時計の点検（2026-10-10 の承認）は撤回しない。補正の根拠が未取得・無効・再補正のときの期限評価と公開の順序は、変更の契約で確定する（オフライン起動を含む）。 | :811、:2215 | `P3-CLOCK-CHECK-001`（host が接続先の時刻で時計を確かめ、確かめるまで前回の通知を鳴らさない。`P3-LIFETIME-AND-EEW-GATE-001` の AC13 と残存リスク (3)、`P2-NOTIFICATION-DELIVERY-001` の通知の期限、`P2-SHARED-RUNTIME-001`、`P3-VERSION-MATERIAL-001`、`P3-DMDATA-CONNECT-001` を改める。時計の供給は無くなり、host の確かめだけになる）、P3-LIFE-D-SKEW は EEW の閉じ方の契約（分岐 P3-CK-D-UNVERIFIED-EEW）、`P3-UNIT-B-001`・`P3-UNIT-M-001`・`P3-UNIT-Y-001` の時計の残存リスク（案 1 で変わらない）、unit の期限処理は `P3-EXPIRY-FORM-001` |
| H43 | 読めなかった電文も画面に出す。「知らない種類」「知っているが読めない」「種類も分からない」を分け、取れた情報（種類の名前や表題、取れなければ種類のコードと受信時刻）を出す。EEW と津波が読めなかったときは H39 のまとめにも載せる。 | :527※ | `P3-UNIT-TABLE-001` P3-C0-RUNTIME-DISTINCTION、`P3-UNIT-M-001` P3-C13-RAW（作者裁定を覆す）、P4 |
| H44 | 実際の気象時系列の電文の約半分を「形の誤り」として断るのは誤りとして直す。形が少し変わっても消えない読み方にし、意味の分からない危険度を「警報なし」に読み替えない。 | — | `P3-WEATHER-SHAPE-001`（`P2-WEATHER-TIMESERIES-UNIT-001`、`P3-UNIT-Y-001`、`P2-SNAPSHOT-SSE-001`、`P2-SHARED-RUNTIME-001` を改める） |
| H45 | 保存失敗の表示は、試作の画面では出さず、P4 の本番の画面で出す。 | :780† | P4（`P2-CHROME-EEW-001` には 2026-10-18 に書いた） |
| H46 | 分野ごとの通知設定に加えて、条件の設定を持つ。ミュートは通知も音も全部止め、鳴らす条件は `mute` の引数でその回だけ付ける（16.2.2。2026-10-31 作者が「条件付き・初期値 3 つ」から改めた）。 | :2339†、:2325† | C18 |
| H47 | ミュート中はアイコンで示し、鳴らす条件を数字のバッジで添える。マウスを重ねると条件の詳細を出す。 | — | P4 |
| H48 | 同じ通知を二重には鳴らさない。ただし、鳴らないか二重かのどちらかになるときは二重を選ぶ（2026-10-22 作者裁定。旧築より鳴らなくなる所のうち、保存の失敗中の通知、切られた音と時間内に終わらない音、再生の道具が動いてから失敗した音、記録の無い EEW の取消の 4 組に当てる。記録の無い系列の取消は、EEW のほかは H19 のまま鳴らさない）。時計が 24 時間以上遅れた起動で、鳴らす前に通知が期限切れで消えた緊急地震速報と同じ報がもう 1 度届いた時は、受けてから 10 分は鳴らさず、その後は古い報として断る（取消だけは、もう 1 度知らせる。作者 2026-12-25「受けた記録を残す（鳴らさない）」、`P4-EEW-EXPIRY-001`）。保存に失敗している間も、通知は鳴らす（2026-10-18 は EEW、津波、最も重い音の 3 つだけを例外にしていたが、2026-10-22 作者裁定ですべての通知に広げた）。通知したか分からないものは「通知したか不明・出し直さない」とする。ただし、外部の呼び出しの後に結果が分からずに終わった音（より急ぐ通知に切られた音、再生の道具が動いてから失敗した音、時間内に終わらなかった音）は 1 回だけ鳴らし直し、記録の無い EEW の取消も通知する（2026-10-22 作者裁定）。旧築との切替・rollback の短い重複窓は §6.6 の別例外として維持する（2026-10-18 レビュー判断 5）。変更の契約では、原則として外部の呼び出しの前に再送を抑える記録の保存完了を確かめる。ただし保存失敗中は、保存完了を配送の条件にしない。再試行は、送っていないと確定した失敗と、上の 1 回の鳴らし直しだけとする。 | :43、:163、:378、:783、:908、:910、:911、:946、:954※、:966、:1007、:1413、:2771、:949※、:960※、:972※、:973※、:980※、:1786※ | `P2-NOTIFICATION-DELIVERY-001`、`P2-CHECKPOINT-SHUTDOWN-001` P2-A3-AC01、`P2-EEW-UNIT-001` Q-NOTICE.capacity、全 unit の復元 intent の再試行、`P3-LIFETIME-AND-EEW-GATE-001`・`P3-EEW-GATE-EVICT-001`（記録の無い EEW の取消）、各 unit 契約の sound の期限（1 回の鳴らし直し）、`P3-NOTICE-LEDGER-001`（P3-NL-AC04 の (5)・AC06〜AC08） |
| H49 | マウス無しで読めなければならない事実は、全部カードの概要（§8.5.3）に残す。詳細の中身は減らさない。時間で詳細を巡回させない（D-AC01 のまま）。例外: 設定した地域のカードが高さに入らず注意報の行を「注意報 7 種」のように数だけにするときは、注意報の種別が概要から落ちる（詳細の画面が入るまでは、どこでも読めない）。それでも入らない日は警報と危険警報を区分とレベルごとに 1 行へまとめ、種別の名前もレベルも残る（レベルごとにまとめる事は作者の答え 2026-12-22、DS-WARN-41。特別警報はまとめず、警報と危険警報だけに当てるのは統合担当の決め、P4-HOME-AREA-CARD-001 の D-MERGE-STEP・AC04）。それでも入らない日は、津波の到達予想の行も概要から落ち、津波のカードで読む（作者の答え 2027-01-02、同 D-OVER）。到達予想がどちらのカードからも読めない日が在る（自分の予報区に津波が 2 つ以上重なって津波のカードの下が時計の箱に隠れる日と、通常の津波が 4 つ以上重なる日の 4 つ目から。同 AC08 (4)(7)）（1 段目は作者の裁定 2026-11-27 17:37 の X。概要から落ちる所は作者の裁定 2026-11-27 17:37 の形から出る統合担当の読み、:1464、表示設計 spec r5 の DS-WARN-37）。（→ 表示設計 spec §20 の DS-QROW-43: 閉じた地震 24時間のカードの先頭 5 ページの外の行は、開いたカードで読む例外。開いたカードは後の契約で、それまでは読めない〔P4-QUAKE-CARD-001 の AC09 (1)〕）例外: 地震の行の津波の評価の文は、閉じたカードには出さず、詳細で読む（表示設計 spec の DS-QROW-13。詳細を開く形は後の契約で、それまでは画面で読めない〔P4-QUAKE-CARD-001 の AC09 (10)〕。圧縮の形で落ちる規模・深さ・震度速報の地域〔AC09 (7)〕と、震源の名前の無い行で落ちる規模・深さ〔AC09 (10)〕も同じ）例外: 右の列の警報のカードが緊急地震速報のカードに覆われている間は、押して手前へ出さないと読めない（P4-WARNING-CARD-001 の AC08 (3)） | — | P4 |
| H50 | 地域設定を取り入れる（16.2.1）。作者裁定 R38 を見直す。 | — | C18（設定）、区域の対応表の資材（新しい契約）、P4（試作の P2-A9-AC07 は直さない） |

注（H09）: いまの設計では、通知の固定優先群（:951）の「津波緊急」を、津波の intent の音の段（warning 以上）で判定している。
注意報を警報の音にすると、この判定では注意報が津波緊急の群に入り、:951 の「大津波警報・津波警報の発令・引上げ」と食い違う。
そこで、群の判定を音の段から切り離し、津波の unit が警報区分から決める形にする（統合担当の判断）。
通常運用で、警報以上（津波警報・大津波警報）への発令・引上げ・区域拡大を含む報を群に入れる。ほかの区域の降格・部分解除を含んでも除かず（`P3-TSUNAMI-UNIT-001` の Q-NOTICE.overlap と同じ）、警報以上へのこれらの上昇を含まない報は入れない。
未知の区分を警報相当とする既存の裁定（P3-C5-KIND-ENUM）は維持する。
unit の中で群の判定を使う所（置換、容量の退去、復元した intent、`P3-CURRENCY-COVERAGE-001` の失敗警報）も、同じ判定に揃える。
変わるのは `P2-NOTIFICATION-DELIVERY-001` の P2-A7-IR03 の実装と、`P3-TSUNAMI-UNIT-001` の通知の優先順の導出である。

### 16.2 本文の行を置き換えずに書いたもの

次の 6 件は、本文の 1 行の置換では書けないので、ここに決まった中身だけを書く。

#### 16.2.1 地域設定（H50）

- 自宅の地域を 1 つ設定できる。地域は市区町村で入れる。
- EEW の区域と津波予報区は、気象庁の対応表で市区町村から引く。対応表は新しい資材として用意する。
- 設定した地域が対象に入らない情報には、「設定した地域は対象外」のように出す（言い方は未定）。この形（全部出して印を添える）と、設定した地域の情報だけを出す形を、利用者が設定で選ぶ（2026-10-31 作者）。既定は暫定でこの形とする。地域だけを出す形で何を出さなくなるか（重いものは残すか）と見た目は未定（P4 の見本で決める）。
- 重いものは、地域が外れていても「対象外」と出さない。そのしきい値を設ける。しきい値の初期値は未定（P4 の見本で決める）。
- 対象外の情報の音を軽くするかと、表示の言い方は未定（P4 の見本で決める）。
- 津波注意報の音（H09）は、このしきい値と合わせて決める。
- 地域設定を入れた人には、EEW のカードに設定した地域の予測震度を大きな文字で出す。
- カードでは「この地域」ではなく「設定した地域」と書く。
- 設定の置き場は、電文の保存単位とは別の設定ファイル（:487）とする。

#### 16.2.2 ミュート（H46、H47）

- 分野ごとの通知設定に加えて、鳴らす条件を持つ。条件は分野と音の段で書く（例 `mute earthquake:warning` は、ミュートの間も地震情報の警報の音以上を鳴らす。2026-10-31 作者）。
- ミュートは、引数の無い `mute`（時間の制限なし、`mute off` まで）と `mute <時間>`（その時間）で、通知も音も全部止める（2026-10-31 作者。旧築の `mute` と同じく全部止める）。
- 条件は `mute` の引数で、その回のミュートだけに付ける（例 `mute earthquake:warning`、`mute 1h earthquake:warning,eew:critical`）。条件を付けたミュートの間は、条件に当たるものだけを鳴らす。初期値を持たない（2026-10-31 作者。当初の初期値 3 つ〔EEW の警報・最大震度 5 弱以上・長周期地震動階級 2 以上〕はやめる）。ミュートの終わりと条件は設定ファイルに持ち越し、起動し直した後もミュートのまま続ける（2026-10-31 作者）。手元の時計が遅れていても、終わりを過ぎたミュートでは止めない（2026-12-24 作者。P4-CLOCK-MUTE-001）。
- ミュートにする操作のときに注意文を出す（条件が無ければ通知も音も出ないこと、条件があれば何が鳴るか）。何が鳴るかは、分野の ON・OFF と sound を引いた結果で書き、ミュートの間に notify・sound を変えて中身が変わるときは、その返事の後にも出す（P4-MUTE-NOTE-001）。
- ミュートの間は、画面に印を出し続ける。バッジの書き方（「5弱」や長周期地震動の階級の縮め方）は未定（P4 の見本で決める）。
- §11 の `mute`（:2339）と `notify`（:2325）の行は、互換の表として残す。`mute` の書式と条件の書き方は C18 で書く（既定の条件は持たない、2026-10-31 作者）。

#### 16.2.3 取り直しの範囲、負担の抑え方、一覧の突き合わせ、起動時のダイジェスト（H22、H26、H31、H32、H41）

- 取り直す範囲は、dmdata の電文の一覧に出る全分野とする。§10.5 の今の範囲（:2205 の津波と火山）を広げる。
- EEW は一覧に出ないので、取り直しの対象にしない。切れていた間の EEW は H28 で扱う。
- 取り直しの起点は、状態に反映して保存できた境界とする。
- 繋ぎ直す間隔は、少しずつ延ばす。今の `P3-DMDATA-CONNECT-001` P3-C2-RETRY の固定の間隔を改める（`P3-DMDATA-CONNECT-002` P3-DC2-D-BACKOFF）。
- 取り直しは 1 本にまとめる。短い間に何度も繋がり直したときも 1 回にする。
- 取り直しの最中は、確認が済んでいない分野を「再取得中」の行に出す。終わったら、取れなかった分野を「再取得失敗」の行に出し、取れて確認が済んだ分野は行から消す（表示設計 spec の DS-EEWS-54〜57、契約 P4-DOMAIN-STATUS-001）。
- 突き合わせ: 分野ごとに、前に確かめた境界から一覧を全部たどって、受け取った電文と比べる。最後の 1 件が合うだけでは確かめたことにしない。
- 差があれば、その分野を未確認にする（画面の字は、取り直しが走っていれば「再取得中」、失敗すれば「再取得失敗」、済んでいれば「情報が未確認」。理由の語 freshnessSuspect は画面に出さない）。:1192 の freshnessSuspect（不採用の新しい候補から立つ）に、この経路を足す。
- 確認が取れた分野を通常の表示に戻す（H04）のも、この突き合わせで行う。
- 起動時のダイジェスト: 電源が戻って起動したら、止まっていた間に出た情報のダイジェストを出す。もう終わったもの（解除済みの注意報など）も含める。起動の後に live で受けた電文は、一覧に載っていてもダイジェストから除く（P3-RECOVERY-DIGEST-LIVE-001、2026-11-12 作者）。
- ダイジェストは dmdata の一覧の実物から作る。遡れる期間の上限は未定（C16 で確かめる）。見せ方は未定（P4 の見本で決める）。

#### 16.2.4 回線が切れたときのデスクトップ通知（H24、H25）

- CLI では、1 回の切断に 1 回デスクトップ通知を出す。
- 何度も切れるときは、通知も「回線が不安定です」の 1 つにまとめる。30 分で 3 回（cli-terminal-output.md の Q-TO-C-3）。知らせていない切断が 30 分続いたら、1 回知らせる（作者 2026-12-27、P4-CONNECTION-NOTICE-001）。
- 切断の始まりは、気付いた時刻ではなく、最後に受信できた時刻で書く。
- 「最後に受信できた時刻」は、生存確認も含む最後の通信の時刻（端末は作者 Q-TO-C-2、画面は統合担当 DS-EEWS-40 (1)）。
- §6 の intent は unit の reducer から出る（:948）ので、接続の状態から出す通知は §6 の外にある。C19 の端末の出力として書く。

#### 16.2.5 新旧の比べ方（H14）

新旧の判定に使う時刻は、種類ごとに次のとおりとする（2026-10-18、気象庁の解説資料と XML 共通仕様で確かめた）。

| 種類 | 新旧を比べる時刻 |
|---|---|
| 地震火山（EEW、津波、南海トラフ、火山を含む）、土砂災害 | 配信側の発表時刻（Control/DateTime） |
| 気象警報（R06 と時系列を含む）、気象解説情報形式 | 本文側の発表時刻（Head/ReportDateTime）。同じ時刻で並んだら Control/DateTime |
| 洪水、竜巻、記録的短時間大雨、台風、海上警報など、資料に記述の無い種類 | Control/DateTime |

- 報番号は新旧の判定に使わない。共通仕様は報番号の一意を保証していない。
- 種類別の比較時刻に加え、同時刻のときの Control/DateTime まで一致し、中身の違う 2 通が来たら、どちらも最新と断定せず「未確認」を出す。画面には最後に確定した情報を残す。ただし同じ時刻の取消は、訂正と発表より優先する（作者裁定 2026-10-21 昼、全分野）。
- 比べる材料（Control/DateTime）は保存と復元まで運ぶ。今の保存の型は持っていないので、版を上げ、P5 の前の開発用の保存は初期化する（作者裁定 2026-10-20。P3-VERSION-MATERIAL-001 の AC05・AC08、P3-VM-AC09(10)）。
- 比べる前に系列をどう決めるかと、同じ版の別形式（VPHW50/51、VFVO54/55 など）から 1 つを採る規則は、未定（変更の契約で決める）。

#### 16.2.6 落とした通知のまとめ（H39）

- 落としたもの、押し出したもの、取りこぼしたもの、通知したか不明なものを、1 か所にまとめる。
- まとめには分野と件数だけを出す。理由は開けば読める。
- 通知したか分からないものは「未通知」と書かず、「通知したか不明・出し直さない」とする（H48）。
- 読めなかった EEW と津波（H43）、照合できないまま時間がたった EEW の「…は未確認」（H28）もここへ移す。
- 件数の分からない欠け（通信断など）を「0 件」と出さない。
- 今の本文は、容量超過を診断へだけ出す（:1411、:989）。件数を画面へ送るには `P2-SNAPSHOT-SSE-001` の P2-A8-NOTICE の改訂が要る。
- 置き場と見せ方は未定（P4 の見本で決める）。

### 16.3 未定のまま残すもの

振る舞い表で、統合担当が案を出すもの（案）と、事実の確かめを待つもの（確かめ待ち）。

- （案）震度 4 以下の地震の音の段（H08）。
- （案）震度速報の最も重い音を「もっと大きいのが来る」と受け取られうる件の、既存の文言の見直し（H08）。
- （案）H35 の「大きな地震」の線と、先に取っておく容量の大きさ。
- （案）気象が詰まっても接続を切らず、気象の処理だけを後回しにする。後回しの待ち行列の上限と、超えたときの扱いも決める。:1077※ の「入力接続を停止／切断」と逆向きなので、決まったら直す。気象の一部を最初から受け取らない手も一緒に決める。
- （案）分野ごとに画面へ送る枠を分け、気象の量で地震と津波が要約に落ちないようにする（H37 と一緒に決める）。
- （案）止まった処理を自動でやり直し、どの分野が止まったかを出す。:1200※ と `P3-EXECUTION-LIFECYCLE-001` の P3-C3B-AUTO-RESTART に当たるので、決まったら直す。止まったことを出す分は P3-OWNER-STOP-NOTICE-001（2026-11-13）で入れた。分野の名前と、応答しない時の知らせは P4-REPORT-FAULT-001。自動でやり直す分は P5。
- （案）「復元した前回情報」の札の色と文言（P4 の見本）。
- （案）保存失敗を出す場所。H39 のまとめと同じ 1 か所にする案（P4）。
- （案）「対象外」のしきい値の初期値、音を軽くするか、言い方（16.2.1）。
- （決めた）「回線が不安定です」を出す回数（H25）: 30 分で 3 回（Q-TO-C-3）。
- （案）未確認、鮮度の疑い、対象外、ミュート中、取消、期限切れ、通知したか不明の 7 種の印を、同時にいくつまで浮かせ、重なったらどう畳むか（P4 の見本）。
- （案）§8.5.3 に足す、マウス無しで読めなければならない事実（H49）。
- 契約していない分野に「未確認」「鮮度の疑い」などの印を出さない（表示設計 spec の DS-EEWS-29・57、契約 P4-DOMAIN-STATUS-001）。`P2-SHARED-RUNTIME-001` の P2-A1-CONFIRMATION の起動時の whole marker は変えず、画面の側で、再取得の対象に載っている分野だけを行に出す。
- （確かめた）止まっていた間のダイジェストを遡れる期間の上限は 7 日（16.2.3、C16 の P3-REC-D-DIGEST-WINDOW）。
- （確かめ待ち）Pi での受信から画面までの時間（C22 で測る）。
- （確かめ待ち）津波警報の最中に再起動と切断が重なると、津波の欄が空のまま「未確認」も出ない件。コードからの推測で、再現していない。直し方は H22 で決まり。確かめ待ちは再現だけで、C16 の前に確かめる。
- （未定）震度速報が EEW より先に届いたとき、EEW を開くか（H20）。
- （未定）5 弱以上の震度速報を、緊急の列、反対側の列、通常のカードのどれに出すか（H08、H20）。
- （決めた）設定した地域が EEW の予測の一覧に無いときは何も出さない（16.2.1、cli-terminal-output.md の Q-TO-EEW-5）。
- （未定）分野ごとの通知設定で地震を切ったとき、ミュートの条件の 3 つを鳴らすか（16.2.2）。

### 16.4 読めない所と決められない所の扱い（H51、2026-10-20）

作者は 2026-10-20、電文を黙って断る作りを見直し、次の決まり H51 を決めた。
H43・H44 を含めて、P3 のこれからの契約すべてに当てる。

H51: 電文を黙って断らない。
読めた所は使い、読めなかった所は原文で残す。
読めない所や決められない所があるという印は表に出し、原文は折り畳んで、読みたい人が開く形にする（P4）。（→ 表示設計 spec §20 の DS-EEW-22: 区域の Condition の知らない字は、例外として 2 行目に電文の字をそのまま出す）
意味の分からないものを、推測で既知の値に読み替えない。

場合ごとの扱いは次のとおり。

| 場合 | 表に出すもの | 畳むもの |
|---|---|---|
| 意味を変えない欄が読めない（付加事項など） | 読めた中身と、小さな印 | 読めなかった欄の原文 |
| 意味を変えうる欄が読めない（知らない危険度のコード、値の束ね方を変えうる外側の欄など） | 読めた中身と、その欄が効く範囲の「区分不明」などの印 | 原文（→ 区域の Condition の知らない字は例外として表に出す。表示設計 spec §20 の DS-EEW-22） |
| 報の全体が読めない（XML として壊れている、種類が分からないなど） | H43 の「読めなかった電文」のカードと見出し文（Head/Headline） | 原文の全体 |
| 手元の情報との突き合わせで決められない（比べる時刻が欠ける、同じ時刻で中身が違う、取消の相手が決まらないなど） | 手元の版は変えず、「決められなかった」の印 | 原文と、手元の候補 |

- 鳴らすかどうかは各契約で決める。画面・音・通知の出方が変わる選択は、判断カードで作者に戻す。
- 診断の 1 行だけを残して画面に何も残さない拒否は、この決まりに反する。
- 原文の持ち方:
  - 持つのは、その電文の読めなかった部分と見出し文だけにする。報の全体が読めないときは全体を持つ。
  - 持つ期間は、その情報の中身と同じにする（中身と一緒に生まれ、一緒に消える）。版が替われば、前の版の原文も消える。
  - 器が足りないときは、原文を中身より先に消し、「原文は器の都合で消えた」の印を残す。消した件数は H39 のまとめに数える。
- 置き換えるもの: `P3-WEATHER-SHAPE-001` の Q-WS-LEVELS の「値の階層より外の、表に無い要素は報ごと拒否する」と残存リスク (1)・(4)（`P3-WEATHER-SHAPE-001` は H51 に合わせて、外の階層の知らないものは読まずに受け取り WARN の診断を出す形と、外れた時間帯から後を読まず truncated にする形に書き直し、2026-10-21 に配送した。印の保存は K14）、K7（起草中）の P3-VM-D-MISSING の「比べる時刻を欠く報は拒否する」。
- 入れる場所と順は `reconstruction/contracts/p3-order-plan.md` の末尾「読めない所と決められない所の扱い（H51、2026-10-20 作者裁定）」に書く。

### 16.5 H42 の読み替え（2026-10-20 作者裁定）

作者は 2026-10-20 夕、H42 の「接続先の時刻で直した時刻」を「確かめた時刻」と読み替えた。
補正した時計（手元の時計を直す仕組み）は作らない。
dmdata の接続先から届く時刻を物差しにして、手元の時計と比べるだけにする。
合わない、または確かめられない間は「時計未確認」の印を出す。場所は画面の上の中央の 1 行で、どの分野の情報が出ている時も、何も出ていない時も出す（作者 2027-01-02「C 画面の上の中央の 1 行」「A 時計未確認」。`P4-EEW-CLOCK-MARK-001`）。
期限の評価は手元の時計のまま行い、印で利用者に知らせる。例外は、時計を確かめる前に受けた緊急地震速報のカード。受けてから 10 分（最終報は 2 分）を戻らない時計で数えて消す（作者 2026-12-23「受けてから 10 分で消す」、`P4-EEW-EXPIRY-001`）。

- 時計未確認の間、前回の起動から持ち越した未送信の通知は鳴らさない。起動から 30 秒待ち、過ぎたら捨てて H39 のまとめに数える（`reconstruction/contracts/p3-persist-premises.md` §7 の 4）。
- 時計未確認の間に届いた EEW は、印を付けて表示し、鳴らす（印は画面の上の中央の 1 行で、カードには付けない。作者 2027-01-02、`P4-EEW-CLOCK-MARK-001`）。
- 想定する場面は、停電の後の Pi が NTP で時計を合わせるまでの数十秒。
- H42 のほかの部分（新旧は電文どうし、待ち時間は戻らない時計）は変えない。:811 の「接続先の時刻で直した現在時刻で評価し」も、手元の時計で評価して時計未確認の間は印を出す、と読む。
- 選ばなかった案: 補正した時計を作って走行中も使い、全部の担い手の切替え手順を設計する。レビューで 2 巡 NO-GO になり、設計の相談 2 回でも閉じなかった。
- 置き換えるもの: H42 の行の「補正の根拠が未取得・無効・再補正のときの期限評価と公開の順序は、変更の契約で確定する」は、この読み替えの形で K9（`P3-CLOCK-CHECK-001`、仮）が確定する。`reconstruction/contracts/p3-persist-premises.md` §3.3 の「時計の作り方」は採らない（同 §11）。
- 計画への入れ方は `reconstruction/contracts/p3-order-plan.md` の末尾「作者裁定（2026-10-20 夕）」に書いた。
- 追加の裁定（2026-10-20 夜）: 確かめるのは、接続先の時刻（socket の start の time か、REST の応答の Date ヘッダ）を受けたその場だけにする。受けた時刻を戻らない時計で先へ延ばして比べ続けることはしない（端末の休止で物差しが狂うため）。接続先へ尋ねる頻度は低く抑え、回数の上限は K9 の契約本体で決める。例外（2026-12-25 作者、「受けた時刻を進めて使う」。P4-CLOCK-MUTE-001 の P4-CM-D-ELAPSED）: 設定ファイルから戻したミュートの終わりだけは、接続先の時刻で早い方へ計り直す。ミュートを打った時に、受けた接続先の時刻を戻らない時計で先へ延ばし、計り直しに使う終わりを数える。時計の確かめ・ほかの期限の評価には使わない。
