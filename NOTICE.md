# 利用しているOSSと考え方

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
