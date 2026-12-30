# 利用しているOSSと考え方

Dockerfile の構文解析には [dockerfile-ast](https://github.com/rcjsuen/dockerfile-ast) を使います。パーサーと vscode-languageserver-textdocument・vscode-languageserver-types の MIT ライセンスを配布物に同梱しています。依存レイヤーの準備には Docker 公式の [setup-buildx-action](https://github.com/docker/setup-buildx-action) と [build-push-action](https://github.com/docker/build-push-action) をコミット固定で呼び出します。

JUnit XMLの読込には [sax 2.0.1](https://github.com/isaacs/sax-js) を使います。Isaac Z. Schlueter と各貢献者による [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0) の対象で、単体CLIにもライセンスへのリンクを含めています。

ワークフローの依存関係の読込には [yaml 2.9.1](https://github.com/eemeli/yaml) を使います。著作権者はEemeli Aro、ライセンスはISCです。配布用CLIに同パッケージのLICENSE全文を含めています。

取得したアーカイブの読込には [modern-tar 0.8.7](https://github.com/ayuhito/modern-tar) を使います。Copyright (c) 2025 Ayuhito。単体 CLI に MIT ライセンスの全文を含めています。

[Nx](https://github.com/nrwl/nx)、[Turborepo](https://github.com/vercel/turborepo)、[moon](https://github.com/moonrepo/moon)、[pytest-xdist](https://github.com/pytest-dev/pytest-xdist)、[execnet](https://github.com/pytest-dev/execnet) は必要に応じて各配布元から取得する外部ツールです。配布ファイルとバージョンは [tools.json](src/engines/tools.json) と [nx-lock.json](src/engines/nx-lock.json) を参照してください。

開発用に [Biome](https://github.com/biomejs/biome) と [esbuild](https://github.com/evanw/esbuild) を使います。CIはGitHubの [checkout](https://github.com/actions/checkout) と [setup-node](https://github.com/actions/setup-node) をコミット固定で使用します。

次のプロジェクトを調査し、アルゴリズムや運用上の考え方を参考にして実装しています。各プロジェクトのソースの転載は行っていません。

- [pytest-split](https://github.com/jerry-git/pytest-split) と [Knapsack](https://github.com/KnapsackPro/knapsack_pro-ruby) の所要時間に応じた分割
- [bazel-diff](https://github.com/Tinder/bazel-diff) の依存関係を考慮した差分選択
- [testpick](https://github.com/rubenmaas/testpick) のテスト別カバレッジと保守的な判定
- [siftwise](https://github.com/PramodBasavarajMenasi/siftwise) の全件実行との照合による見逃しの確認
- [Playwright](https://playwright.dev/docs/api/class-reporter) のレポーターAPI
- [Turborepo](https://turborepo.dev/docs/crafting-your-repository/configuring-tasks) のタスク依存関係と [GitLab resource groups](https://docs.gitlab.com/ci/resource_groups/) の排他制御

開発時に [actionlint](https://github.com/rhysd/actionlint) でもワークフローを検査しました。Python向けの例は [pytest](https://github.com/pytest-dev/pytest) と [coverage.py](https://github.com/coveragepy/coveragepy) を使います。これらのツール本体は配布ファイルに含めません。

`examples/casru/` には [CASruDiscordArchive](https://github.com/CASru-IT/CASruDiscordArchive) の公開CIで観測したファイル別の時間、件数、実行IDなどの集計と、導入用の処理が含まれます。元アプリや生ログを同梱していません。

## GitHub Actions で利用するプロジェクト

参照先は [配布時に固定したコミット](src/setup/actions-v1.json) です。該当する構成を検出した場合に GitHub Actions がその Action を取得します。実装は配布ファイルに同梱していません。

- [actions/cache v6.1.0](https://github.com/actions/cache/tree/55cc8345863c7cc4c66a329aec7e433d2d1c52a9)
- [actions/setup-go v7.1.0](https://github.com/actions/setup-go/tree/d8cbb8045d7f43706b9177cceb36c1f91a6644d5)
- [actions/setup-python v7.1.0](https://github.com/actions/setup-python/tree/6d4fd22b20465ccc0f7354476588e8df7c9ca0e0)
- [actions/setup-java v6.3.0](https://github.com/actions/setup-java/tree/d1374f8ac74474200d16ef8ecee22c7ae7a51880)
- [actions/setup-dotnet v6.1.0](https://github.com/actions/setup-dotnet/tree/0f4a354dd5547a28c70b7853dbd95d5b67886e73)
- [pnpm/action-setup v6.1.1](https://github.com/pnpm/action-setup/tree/73e46992e05b19abd31f2f3c20e0e7370d762115)
- [oven-sh/setup-bun v2.2.0](https://github.com/oven-sh/setup-bun/tree/0c5077e51419868618aeaa5fe8019c62421857d6)
- [astral-sh/setup-uv v10.4.2](https://github.com/astral-sh/setup-uv/tree/36300bab3f61b84e19f32b6bd26b7897f3c7e951)
- [Swatinem/rust-cache v2.9.3](https://github.com/Swatinem/rust-cache/tree/d1527c8f67ef9af357290475d4af4b0fab8f12e0)
- [Mozilla-Actions/sccache-action v0.0.11](https://github.com/Mozilla-Actions/sccache-action/tree/fc920bf0ec8de6ee65d409111f7ec508035751ba)
- [ruby/setup-ruby v1.353.0](https://github.com/ruby/setup-ruby/tree/34b365e1e32b15356c6b9ac5c747c8bcfc9ffd5b)
- [jdx/mise-action v5.8.0](https://github.com/jdx/mise-action/tree/52c224d3fd1306f28093070a2459b5ad26d3fcf7)
- [gradle/actions/setup-gradle v6.5.0](https://github.com/gradle/actions/tree/e8fca55a592a1b6a1217db26eec54c8faaf5aceb)
- [denoland/setup-deno v2.0.5](https://github.com/denoland/setup-deno/tree/22d081ff2d3a40755e97629de92e3bcbfa7cf2ed)
- [dart-lang/setup-dart v1.9.0](https://github.com/dart-lang/setup-dart/tree/cee4e449d4fea02e63936d7de06aebedcd436e91)
- [erlef/setup-beam v1.24.1](https://github.com/erlef/setup-beam/tree/54075bcc5e249e4758d363f27d099f55d843f124)
- [shivammathur/setup-php 2.41.0](https://github.com/shivammathur/setup-php/tree/c91f2a269170e088f7ac26baf75b2ed61772ce8a)

PowerShell 版、シェル版、Python 版は、必要な場合に [Node.js 公式アーカイブ](https://nodejs.org/dist/v24.24.0/) から Node.js と npm を一時展開します。[Node.js のライセンス](https://github.com/nodejs/node/blob/v24.24.0/LICENSE) は配布元で確認できます。これらのバイナリやソースは CI Pacer に同梱していません。

[Bats](https://github.com/bats-core/bats-core/releases/tag/v1.13.0) と [Rush](https://github.com/shenwei356/rush/releases/tag/v0.11.1) は対象のシェル検査があるときに上流の配布物を取得します。各ライセンスは各プロジェクトに付属しています。CI Pacer に実行ファイルは同梱していません。GitLab で使う [イメージ一覧](src/setup/gitlab-images.json) も配布元への参照です。

[gitlab-ci-local 4.79.1](https://github.com/firecow/gitlab-ci-local) と [ShellCheck](https://github.com/koalaman/shellcheck) は開発時の生成物の検査に使用します。[OR-Tools CP-SAT](https://github.com/google/or-tools)、[binpacking](https://github.com/benmaier/binpacking)、[pytest-split](https://github.com/jerry-git/pytest-split) は分割の比較に、[Docker Buildx Bake](https://docs.docker.com/build/bake/) はビルドの先行実行の比較に使います。いずれも [検証用の依存](docs/results.md) です。
