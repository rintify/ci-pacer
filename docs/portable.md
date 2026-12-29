# 他のCIから使う

まず[1コマンドで既存のCIを検出](install.md)できます。以下の例の `node tools/ci-pacer.mjs` は、導入後は `node .cipacer/run.cjs` に置き換えられます。

CLIはGitHubの外でも動きます。履歴の入手とファイルの受け渡しを各CIの仕組みに任せ、同じコミットから1回だけ作った計画を並列ジョブに配ります。以下では単体CLIを `tools/ci-pacer.mjs` に置きます。

- [GitHub Actionsの例](../examples/github.yml)はジョブ数を動的に決めるので、ファイルが少ないときも空のジョブを作りません。`--github` で出力した数値の担当番号を明示的に `--lane` に渡します。
- [GitLab CIの例](../examples/gitlab-ci.yml)は3台の固定並列です。各台が出した所要時間をまとめ、既定ブランチのpush時だけキャッシュに保存します。異なるOSやランナーを混ぜる場合はキーを分けます。

## 固定の並列ジョブ

配分を変えた結果が本当に速かったかを計測し、次回用の計画まで自動で選ぶ場合は[実行結果の比較](evaluate.md)を参照してください。

Gitルートから計画を作ります。初回は `--times` を省略できます。

```sh
node tools/ci-pacer.mjs plan --glob 'tests/**/test_*.py' --times times.json --shards 3 --out plan.json
```

`plan.json` をartifact、workspaceなどで共有し、同じ版の作業ツリーを用意した各台で実行します。

```sh
node tools/ci-pacer.mjs run --glob 'tests/**/test_*.py' --plan plan.json --lane auto -- python -m pytest
```

| CI                                                                                | 担当番号                 | 台数                           | 開始番号 |
| --------------------------------------------------------------------------------- | ------------------------ | ------------------------------ | -------: |
| [GitLab CI](https://docs.gitlab.com/ci/yaml/#parallel)                            | `CI_NODE_INDEX`          | `CI_NODE_TOTAL`                |        1 |
| [CircleCI](https://circleci.com/docs/reference/variables/)                        | `CIRCLE_NODE_INDEX`      | `CIRCLE_NODE_TOTAL`            |        0 |
| [Buildkite](https://buildkite.com/docs/pipelines/configure/environment-variables) | `BUILDKITE_PARALLEL_JOB` | `BUILDKITE_PARALLEL_JOB_COUNT` |        0 |
| 自前のCI・Jenkins等                                                               | `CI_PACER_LANE`          | `CI_PACER_LANES`               |        1 |

`--lane auto` は上の環境変数を検査し、内部で1始まりにそろえます。台数と計画が違う、複数のCIの変数が混ざっている、範囲外の番号、または不足している変数があればコマンドを起動せず失敗します。台数が固定なら `--target-ms` と `--slack-percent` は使わず、対象数以上の台数を指定しないようにしてください。手動の `--lane 1` などは常に1始まりです。

全台が成功したことをCI側で確認します。結果を集計する場合は各台で異なるファイル名を指定し、`learn --times lane1.json --times lane2.json --times lane3.json --out times.json` のようにまとめます。ランナーにファイル名の順序を任せるツールでは、優先順位の指定に `--each` が必要です。

このリポジトリで実際にGitHub Actionsに載せているのはGitHub向けの処理です。ほかのCIは環境変数・台数検証とコマンド実行をローカルで再現しています。各サービス上での権限、artifact受け渡し、キャッシュは利用先に依存します。

## Rustのテストバイナリ

`cargo test --locked --no-run --message-format=json` の `compiler-artifact` のうち `profile.test` が真の実行ファイルを1つ選び、環境変数 `TEST_BIN` に入れます。実行ファイルごとにID一覧と記録を分けます。[列挙スクリプト](../examples/rust-libtest.mjs)はRust標準のlibtestの出力を想定し、ベンチマークや無視対象が混じる場合は止めます。

```sh
node tools/rust-libtest.mjs "$TEST_BIN" > ids.json
node tools/ci-pacer.mjs plan --input ids.json --shards 2 --out plan.json
node tools/ci-pacer.mjs run --input ids.json --plan plan.json --lane 1 -- "$TEST_BIN" --exact
node tools/ci-pacer.mjs run --input ids.json --plan plan.json --lane 2 -- "$TEST_BIN" --exact
```

両方を順番に試す例です。検証ではWindows上でCASruDiscordArchiveの `packages/zipper` をコピーしてRust 1.99.1でビルドし、実際の2テストを各担当1件ずつ実行しました。実行対象のバイナリは信頼できるものだけを指定します。ドキュメントテストやほかのテストバイナリも必要なら別途実行します。

## .NETのテストプロジェクト

`dotnet restore` を完了してから、独立したテストプロジェクトを1件ずつ渡します。ビルド出力を共有するなら先にビルドを完了し、実行時は `--no-build` も指定します。

```sh
node tools/ci-pacer.mjs local --glob '**/*.Tests.csproj' --jobs 2 --record .ci-pacer/dotnet.json -- dotnet test --no-restore --nologo
```

Windowsの.NET SDK 9.0.321とxUnit 2.9.2で、小さな独立プロジェクト2個の3テストが通ることを確認しています。

## 大きな一覧

GitHubで環境変数の上限に近い場合は `plan --github --matrix-only --out plan.json` を指定します。数値の行列だけがステップ出力に残ります。Actionでは `plan-file: plan.json` と同じ動作です。計画は同じ実行のartifactとして各担当に渡し、`run --plan plan.json` で使います。

コマンドの引数が長くなる場合は `run --batch-size 100` で最大100件ずつに分けます。`--jobs 2` などで複数のまとまりを同時起動できます。分割するとセットアップや後処理も複数回走ります。個別の計測が必要なら `--each`、まとめて測る場合はJUnitなどを使います。`--batch-size` と `--each` や `--playwright` は併用できません。
