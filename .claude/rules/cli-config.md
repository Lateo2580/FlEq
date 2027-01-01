---
paths:
  - src/config.ts
  - src/engine/cli/**
  - src/engine/monitor/**
  - test/engine/cli-run.test.ts
  - test/engine/config.test.ts
---

# CLI/設定ルール

## 遅延ロード

`cli.ts → cli-run.ts / cli-init.ts`、`monitor.ts → repl.ts` は dynamic import（メモリ最適化）。静的な import に変えない。

## 設定優先順位

設定は以下の優先順位で解決される (上位が優先):

1. CLI オプション (`--api-key`, `-c`, `--test`, `--mode`, `--debug` 等)
2. 環境変数 `DMDATA_API_KEY`
3. `.env` ファイル
4. Config ファイル (OS 依存パス。`XDG_CONFIG_HOME` 設定時はそちら優先)
5. デフォルト値 (`DEFAULT_CONFIG`)

新しい設定項目を追加する際もこの優先順位に従うこと。

## 主要な CLI オプション

| オプション | 設定キー | 説明 |
|-----------|---------|------|
| `--mode compact` | `displayMode` | compact 表示モード |
| `--night` | `nightMode` | ナイトモード |
| `--summary-interval N` | `summaryInterval` | 定期要約の間隔(分) |

EEW 副回線は CLI オプションが無く、Config ファイルの `backup` で設定する。

## CLI オプション追加時

- `src/engine/cli/` のコマンド定義を更新
- `src/config.ts` の型定義と解決ロジックを更新
- 関連テストを追加・更新
