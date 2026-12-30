# GitHub Actions に必要なツールを入れる

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.tgz setup
```

リポジトリのルートで実行します。最初のコマンドには Node.js 22.14 以上と npm が必要です。導入先に以下のツールを用意しておく必要はありません。CI Pacer はリポジトリ外に取得する [実行エンジン](engines.md) と、GitHub のランナー上で動く Action を別々に管理します。追加する Action は `actions` に、実行エンジンは `engines` に出力します。ローカルだけにツールを入れても一時ランナーからは見えないため、ランナー上の準備も生成します。

## 既存のジョブがある場合

Ubuntu の GitHub Actions で checkout 後のコマンド、Git 追跡中の依存ファイル、すでに導入されているツールを照合します。例えば次のジョブでは `cargo test --locked` の直前に [Swatinem/rust-cache](https://github.com/Swatinem/rust-cache) を追加します。Cargo.toml と Cargo.lock が必要です。

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: cargo test --locked
```

| 対象        | 識別に使うファイルの例                                                       | 自動で準備するもの                                                            |
| ----------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| npm         | package.json と package-lock.json または npm-shrinkwrap.json                 | [actions/cache](https://github.com/actions/cache) で npm の `_cacache` を保存 |
| pip         | requirements.txt                                                             | actions/cache で pip のダウンロードを保存                                     |
| CMake       | テストのある CMakeLists.txt、設定とビルドが同じ出力先                        | sccache と設定・ビルドに限定した環境変数                                      |
| Go          | go.mod、go.sum                                                               | setup-go と依存・ビルドキャッシュ                                             |
| Rust        | Cargo.toml、Cargo.lock                                                       | rust-cache                                                                    |
| Python / uv | pyproject.toml、uv.lock                                                      | setup-uv とロックに対応するキャッシュ                                         |
| pnpm        | packageManager の固定版、pnpm-lock.yaml                                      | action-setup とストアキャッシュ                                               |
| Bun         | packageManager の固定版、bun.lock または bun.lockb                           | setup-bun                                                                     |
| Maven       | pom.xml、.java-version                                                       | setup-java と Maven キャッシュ                                                |
| Gradle      | ラッパー、設定ファイル、build.gradle または build.gradle.kts                 | setup-gradle                                                                  |
| Ruby        | .ruby-version、Gemfile とロック                                              | setup-ruby と bundler-cache                                                   |
| .NET        | global.json、packages.lock.json、ルートのプロジェクトまたはソリューション1件 | setup-dotnet と NuGet キャッシュ                                              |
| Deno        | .deno-version、deno.json、deno.lock                                          | setup-deno とキャッシュ                                                       |
| Dart        | pubspec.yaml、pubspec.lock、Flutter 依存なし                                 | setup-dart とキャッシュ                                                       |
| PHP         | .php-version、composer.json、composer.lock                                   | setup-php と Composer 2                                                       |
| Elixir      | mix.exs、mix.lock、Erlang と Elixir を指定した .tool-versions                | setup-beam                                                                    |
| Docker      | Dockerfile に依存の準備とテストを分けた構成                                  | Buildx と GitHub Actions の依存レイヤーキャッシュ                             |
| mise        | mise.toml、.mise.toml、.tool-versions のいずれか                             | mise-action とキャッシュ                                                      |

npm・pip は既存のセットアップがない単純なインストール行の直前に、ロックまたは依存ファイルのハッシュで区別したキャッシュを追加します。インストールそのものは毎回実行します。すでにある setup-node、setup-python、setup-java、setup-dotnet には条件が合えばキャッシュ入力だけを追加します。専用の準備やキャッシュと衝突する場合は既存の設定を優先します。条件付きのステップ、マトリックス、シークレット、公開処理、作業ディレクトリの切り替えなどに制約があります。[コマンドの照合条件](../src/setup/tool-steps.mjs) と [キャッシュの条件](../src/setup/hooks.mjs) を確認できます。すべてのジョブが変更対象になるわけではありません。

### Dockerfile でテストする場合

[Dockerfile の解析](../src/setup/docker.mjs) で、ルートの依存ファイルと `deps`・`test` の2ステージを確認します。Docker の設定や Buildx 用 Action がまだない GitHub ホストの Ubuntu ジョブで、checkout の直後に `docker build --target test .` を実行する場合に対応します。CI がなく他の検査が見つからない場合も、この構成から同じジョブを作れます。

```dockerfile
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
FROM deps AS test
COPY . .
RUN npm test
```

[Docker 公式の Buildx](https://github.com/docker/setup-buildx-action) で使い捨てのビルダーを用意し、[GitHub Actions のキャッシュ](https://docs.docker.com/build/cache/backends/gha/) に `deps` までを保存します。イメージの公開はしません。本番のテストビルドも同じ保存先から依存を読み込みます。`test` は [ステージ単位でキャッシュを無効にし](https://docs.docker.com/build/cache/invalidation/)、結果を保存しません。ビルダーや依存の準備が失敗してテスト用 Action が実行されなかった場合は、元の Docker コマンドを実行します。テストが失敗した場合は再実行せず、ジョブの失敗として扱います。Dockerfile が変わった後は、再導入で内容を確認するまでリモートキャッシュを使いません。

[初回の検証](https://github.com/rintify/ci-pacer/actions/runs/52655503526) ではビルダーの起動と依存レイヤーの保存に22〜25秒かかりました。既存の Docker テストで [過去の実行記録](engines.md) が2件以上あり、中央値が30秒以下なら元のステップを維持します。未計測の構成には導入し、導入後の短縮されたテスト時間を元の実行時間として扱いません。小さいプロジェクトではビルダーの準備で遅くなる可能性があります。

Node.js の npm ci、Python の pip install、Go の go mod download と、対応するテストを扱います。依存の準備でソース全体をコピーする構成、秘密情報のマウント、独自のフロントエンド、イメージの配布、ビルド引数、他のビルダーを持つジョブは対象外です。GitHub のキャッシュを読み取れる PR に共有できる依存だけを使ってください。

## 既存 CI がない場合

検査が1つだけの Rust・Maven・Gradle・Swift などでは、タスク管理ツールの追加取得を省いて直接実行します。GitHub の origin と検査内容が分かる構成に `.github/workflows/ci-pacer.yml` を生成します。読み取り権限で実行し、PR の更新時は古い同一 PR の実行をキャンセルします。

- 上表の構成では、依存関係の復元と実行コマンドを生成します。例として uv は pytest のロック、Gradle は Java バージョン、mise は TOML の `[tasks.ci]` を確認します。Go の go.sum がない場合はキャッシュを切り、Rust の Cargo.lock がない場合は rust-cache を追加しません。
- npm ワークスペース、Yarn、requirements.txt の pytest、PHP の Composer、CMake と CTest、macOS 上の Swift Package にも[専用の判定](../src/setup/presets.mjs)があります。CMake では [sccache](https://github.com/mozilla/sccache) にコンパイル結果の再利用を任せ、CTest を最大2並列で実行します。
- 必要な検査や依存関係が不明な場合、検査が成功したように見える空のジョブを作りません。必須チェックの登録やブランチ保護の変更は行いません。

## 複数言語とワークスペース

- ルートに複数の言語がある場合は、言語ごとにジョブを分けます。`checks` は依存するすべてのジョブの成功を確認します。失敗、キャンセル、スキップは成功と扱いません。
- フォルダーの名前や階層を決め打ちせず、[Git のインデックス](https://git-scm.com/docs/git-ls-files) から [依存定義を検索](../src/setup/subprojects.mjs) します。たとえば `console.v2` の npm、`products/ledger/v3/query` の Go、`teams/data/ingest` の pytest を別々のジョブで実行します。依存関係の復元にはそのディレクトリのロックファイルを使います。
- [Renovate の探索方法](https://docs.renovatebot.com/modules/manager/npm/) と [除外設定](https://docs.renovatebot.com/configuration-options/#ignorepaths) を参考に、`node_modules`、`vendor`、隠しディレクトリ、ビルド出力、サンプルやテスト用のデータなどは候補から外します。Git が追跡していないプロジェクトは追加しません。
- 1リポジトリ最大32個の検査ジョブが対象です。子のパスは半角英字始まりで、各階層は半角英数字で始まる48文字以内、パス全体で97文字以内です。`_`、`-`、末尾や連続以外の `.` も使えます。生成するジョブ名の衝突、親子で検査範囲が重なる可能性、必要なファイルの不足がある場合、検査の一部だけが通る定義を作らないよう生成を見送ります。
- 既存ジョブでも単一の追跡済みサブプロジェクトを指す `working-directory` を認識し、対象ディレクトリのロックに合わせます。別の階層にあるロックは使い回しません。
- npm・pnpm ワークスペースは親のタスクグラフを使い、子プロジェクトの重複実行を防ぎます。[実行エンジンの選択](engines.md) では、Nx が未導入でも取得し、実行前に検査の一覧を照合します。
- ルートの `test/` または `tests/` 直下に追跡済みの `.bats` テストがあり、ほかに検出した検査がない場合は Bats と Rush を取得します。並列化はファイル間だけに適用します。

## 更新と取り外し

実行エンジンの互換更新は [起動時](install.md) に確認します。GitHub が読み込む Action は [コミット ID で固定](../src/setup/actions-v1.json) します。CI に定義ファイルへの書き込み権限を与えず、定義の変更は次回の `setup` で適用します。ツールを直接実行するだけのステップには起動時の互換更新はありません。プロジェクトが指定した言語版や依存ファイルは書き換えません。

再導入や `upgrade` で前回生成した検査ジョブが減る場合は、ワークフローを元のまま残して警告します。別の CI が加わった場合も、検査用ワークフローを集計専用で上書きしません。`setup --dry-run` で差分候補を表示できます。`node .cipacer/run.cjs uninstall` は管理記録を照合し、追加した部分だけを取り外します。生成したワークフロー自体が手で編集された場合は上書きや削除の前に停止します。

## 検証方法

[検証用のプロジェクト](../scripts/stack-fixtures.mjs) ごとに一時リポジトリを作り、導入、同じ導入の再実行、解除後の元ファイルの一致を調べます。`node scripts/stack-proof.mjs` で [実際に動かす定義](../.github/workflows/stack-proof.yml) が生成結果と一致するかを検査します。新規24構成と既存ジョブ5構成、合計41ジョブに対して、GitHub 上では個別のランナーで配布用 CLI から導入し、生成された Action・入力・コマンドを照合して実行します。CMake は同じソースを再ビルドしてコンパイルキャッシュのヒットも確認します。[実行記録](https://github.com/rintify/ci-pacer/actions/workflows/stack-proof.yml) は構成の動作確認です。各プロジェクトの短縮幅は負荷とキャッシュ状態によって変わります。

Docker は同じ依存ファイルで検証を2度実行し、2回目の実行 ID を `node scripts/check-buildx.mjs <ID> --warm` に渡します。GitHub CLI でログを読み、準備とテストの両方で依存レイヤーが再利用され、テスト本体は1度だけ走ったことを調べます。初回は `--warm` を外すとテスト側だけに依存キャッシュのヒットを要求します。
