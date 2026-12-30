# GitLab CI の自動導入

GitLab.com に origin があるプロジェクトのルートで [導入コマンド](install.md) を実行してください。CI がまだなく、対応する検査とその前提が確認できれば、`.gitlab-ci.yml` を生成します。`gitlabChecks`、`lanes`、`images` に結果が出ます。既存の CI がある場合は新規生成をせず、[対応するコマンド・キャッシュ・診断](install.md) の追加を調べます。セルフマネージド環境でも既存の標準パスは検出対象です。

[Git が追跡する依存定義](stacks.md#複数言語とワークスペース) を検索し、独立したプロジェクトに別々のジョブとキャッシュを割り当てます。再導入で前回の検査が失われる場合は、元の設定を残します。

## 生成するジョブ

[イメージの一覧](../src/setup/gitlab-images.json) は検証したダイジェストで固定します。[コンテナのイメージ指定](https://docs.gitlab.com/ci/docker/using_docker_images/) に対応したランナーを想定しています。導入する PC では各言語のインストールは不要です。プライベートレジストリの認証や独自のサービス設定は生成しません。

| 検出する検査               | 実行イメージ           | 実行内容                                                                                   |
| -------------------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| npm、pnpm、Yarn            | Node.js 24.24.0        | ロックどおりにインストール。対応するワークスペースは Nx またはパッケージマネージャーで実行 |
| pytest と requirements.txt | Python 3.11            | pip、pytest。条件が合えば pytest-xdist と execnet を取得                                   |
| uv と pytest               | uv 0.14.0、Python 3.13 | `uv sync --frozen` と仮想環境内での検査                                                    |
| Go                         | Go 1.26                | `go vet`、`go test` とモジュール・ビルドのキャッシュ                                       |
| Rust                       | Rust 1.99.1            | `cargo test --locked`。ツールチェーンの独自指定がある場合は対象外                          |
| Maven                      | Maven 3.9、Temurin 21  | Maven テスト。Java 21 の指定が必要                                                         |
| Ruby                       | Ruby 3.3               | Bundler と検出した RSpec または Rake テスト                                                |
| Dart                       | 検証済みの Dart stable | ロックを強制した依存取得と `dart test`                                                     |
| Bats                       | Node.js 24.24.0        | Bats と Rush の取得、ファイル単位の並列実行                                                |

- [workflow rules](https://docs.gitlab.com/ci/yaml/workflow/) で MR とブランチを対象にし、開いている MR があるブランチへの push では重複するパイプラインを抑制します。
- ルートの複数言語や [独立したサブプロジェクト](stacks.md) は同じ test ステージの別ジョブに分けます。言語のバージョン指定や必要ファイルが合わないときは、識別済みグループの一部だけの生成を避けます。対象の判定は [生成コード](../src/setup/gitlab.mjs) で確認できます。
- 対応する依存キャッシュは対象ディレクトリと依存ファイルで区別します。テスト結果のキャッシュは作りません。
- 自動更新は共通ランナーが起動する箇所に適用されます。生成した静的なイメージの参照は次回の `setup` で更新します。手で編集された生成ファイルは検出して、変更の前に停止します。

## 検証の再現

[gitlab-ci-local](https://github.com/firecow/gitlab-ci-local) 4.79.1 で13構成のジョブ一覧を読み取り、指定されたイメージで合計22ジョブのスクリプトを実行しました。発見、再導入時の差分ゼロ、取り外し後の復元も確認します。これはローカルの Docker での実行です。GitLab.com 側のランナー、キャッシュの永続化、MR イベントの配信は対象外です。

```sh
npm ci --ignore-scripts
npm run build
npm ci --prefix scripts/validation --ignore-scripts --no-audit --no-fund
GITLAB_CI_LOCAL=scripts/validation/node_modules/gitlab-ci-local/dist/index.js node scripts/gitlab-check.mjs --docker
```

`--docker` を外すと定義の検証と導入・解除のみを実行します。
