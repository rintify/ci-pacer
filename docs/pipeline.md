# ビルド・検査・テストをまとめて走らせる

検査の種類ごとにコマンドが違う場合は `pipeline` を使います。1台の中で共通の前処理を一度だけ実行し、完了したものから次の処理を開始します。このリポジトリでは `npm run pipeline` が[8処理の例](../examples/pipeline.json)を実行します。初回に `npm ci --ignore-scripts` が必要です。

## 使い方

信頼できるリポジトリに `checks.json` を置きます。以下はNodeとPythonが同居するプロジェクトの例です。ツールは `command` にある実行ファイルを直接起動するため、CIの手順と同じ権限を持つ設定として扱います。未確認の外部設定にデプロイ用の認証情報を渡さないでください。

```json
{
  "version": 1,
  "tasks": {
    "build": { "command": ["node", "scripts/build.mjs"], "estimateMs": 18000 },
    "lint": { "command": ["python", "-m", "ruff", "check", "."] },
    "unit": { "command": ["node", "--test"], "needs": ["build"] },
    "api": {
      "command": ["python", "-m", "pytest", "tests/api"],
      "needs": ["build"],
      "resource": "test-database"
    },
    "worker": {
      "command": ["python", "-m", "pytest", "tests/worker"],
      "needs": ["build"],
      "resource": "test-database"
    }
  }
}
```

```sh
node tools/ci-pacer.mjs pipeline --config checks.json --jobs 3 --record .ci-pacer/checks.json --dry-run
node tools/ci-pacer.mjs pipeline --config checks.json --jobs 3 --record .ci-pacer/checks.json --out .ci-pacer/run.json
```

- `--dry-run` はコマンドを起動せず、循環や未定義の依存を検査してから開始・終了の予測を出します。`--record` の時間は全件成功した場合だけ更新します。
- `needs` に指定した処理を全て終えてから起動します。上の例で `build` は1度だけ実行し、`lint` は独立に進みます。
- 同じ `resource` の処理は同時に1件だけ起動します。排他の範囲はこのCLIの1プロセスです。他のCIジョブや別プロセスのロックはCI側で管理します。
- 実測がない項目は `estimateMs`、既知の時間の中央値、1000ミリ秒の順に値を探します。実行できる処理のうち、終了までの依存経路が長いものを優先します。`--jobs` は1〜64、既定はOSが利用可能とする並列数と4の小さいほうです。子コマンドの中でも多重に並列化する場合は少なくします。
- `criticalPathMs` は依存だけを考えた最長経路、`serialMs` は時間の合計、`estimatedWallMs` は台数と排他を反映した予測、`wallMs` は実際の経過時間です。`timeline` は予測、`actual` は実測です。
- 1件でも失敗したら後続の起動を止め、実行中の処理を待って失敗コードを返します。後片付けが不可欠ならCI側の常時実行ステップに置きます。
- シェル展開やパイプはありません。必要な複合処理はリポジトリで管理するスクリプトにします。作業ディレクトリは呼び出した場所です。
- `--auto ci.yml --job checks --emit` で成功したpushの計測を次回の実行順に使えます。計測の取得にはGitHub CLIと読み取り権限が必要です。子プロセスは環境変数を引き継ぐため、不要な権限やシークレットは渡さないでください。

すでにTurborepo、Nx、Gradle、Cargoなどが処理の依存やキャッシュを管理している場合は、そのコマンドを1項目にまとめます。キャッシュの有効性はそれぞれのビルドツールに任せます。CI Pacerは過去の時間を実行順に使い、処理の成功結果を流用しません。
