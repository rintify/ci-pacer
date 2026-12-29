# 他のCIから使う

CLIはGitHubの外でも動きます。履歴の入手とファイルの受け渡しを各CIの仕組みに任せ、同じコミットから1回だけ作った計画を並列ジョブに配ります。以下では単体CLIを `tools/ci-pacer.mjs` に置きます。

- [GitHub Actionsの例](../examples/github.yml)はジョブ数を動的に決めるので、ファイルが少ないときも空のジョブを作りません。`--github` で出力した数値の担当番号を明示的に `--lane` に渡します。
- [GitLab CIの例](../examples/gitlab-ci.yml)は3台の固定並列です。各台が出した所要時間をまとめ、既定ブランチのpush時だけキャッシュに保存します。異なるOSやランナーを混ぜる場合はキーを分けます。

## 固定の並列ジョブ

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
