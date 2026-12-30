# 導入と自動更新

## 1コマンドで導入

Git リポジトリのルートで、環境に合うコマンドを1つ実行します。CI Pacer が CI、依存ファイル、テストコマンドを調べ、必要な実行ツールを PC と CI の両方で用意します。Node.js・npm・Python の事前インストールや管理者権限は不要です。

**Windows PowerShell**

```powershell
& ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.ps1)))
```

**Linux、macOS**

```sh
curl -fsSL https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.sh | sh
```

**Node.js 22.14 以上と npm を使う場合**

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.tgz setup
```

配布スクリプトをダウンロードしてそのまま実行するコマンドです。実行前に確認したい場合は [公開リリース](https://github.com/rintify/ci-pacer/releases/tag/v1.11.0) の該当ファイルと `.sha256` を保存し、内容とハッシュを確認できます。スクリプトには本体を同梱しており、本体と取得したランタイムの SHA-256 を照合します。グローバルな PATH、Git の設定、アプリの依存ファイルは変更しません。

| 目的         | Windows で保存したファイル       | Linux・macOS で保存したファイル  |
| ------------ | -------------------------------- | -------------------------------- |
| 差分候補のみ | `.\ci-pacer.ps1 setup --dry-run` | `sh ci-pacer.sh setup --dry-run` |
| 導入         | `.\ci-pacer.ps1`                 | `sh ci-pacer.sh`                 |
| 状態         | `.\ci-pacer.ps1 status`          | `sh ci-pacer.sh status`          |
| 解除         | `.\ci-pacer.ps1 uninstall`       | `sh ci-pacer.sh uninstall`       |

初回の自動取得は Windows、Linux（glibc）、macOS の x64・arm64 に対応します。Windows は PowerShell 5.1 または 7、Linux・macOS は POSIX sh、curl、tar、gzip、base64、sha256sum または shasum を使います。musl 環境などではネイティブの Node.js 22.14 以上と npm が必要です。CI を新規生成する場合は Git が利用できる状態で、依存ファイルを追跡対象にしてください。初回導入時には GitHub と必要なツールの配布元に接続します。

### uv・Python からの導入

Python 3.9 以上を使える環境では、[Python 配布版](https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.py) も選べます。次のいずれかを実行します。

```sh
uv run --no-project https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.py setup
```

```sh
curl -fsSL https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.py | python3 -I - setup
```

取得したファイルを先に確認したい場合や Windows では、配布版を保存して `python -I ci-pacer.py setup` と実行できます。引数を `status` や `uninstall` に変えると Node.js のない環境でも状態確認・解除ができます。

Python 配布版には同じ CLI を圧縮して同梱しています。利用可能な Node.js を検出できない場合は Windows、macOS、Linux（glibc）の x64・arm64 用に [Node.js 24.24.0 の公式配布物](https://nodejs.org/dist/v24.24.0/) を取得します。署名済み一覧から固定した SHA-256 で毎回照合し、Node.js と npm を一時領域に展開します。グローバル設定やリポジトリの依存は変更しません。アーカイブを `CI_PACER_CACHE_DIR` またはユーザーのキャッシュ領域に保存します。オフラインでの初回実行には対応する Node.js または取得済みアーカイブが必要です。各配布版を起動するためのダウンロードは CLI のプレビューより前に発生します。

### 反映と更新

`setup --dry-run` は通信やアプリコードの実行をせず、変更候補を表示します。実際の導入時には取得できた履歴に基づいて短いコマンドを変更対象から外すため、プレビューより変更が少なくなる場合があります。

`setup` は利用側にファイルを書き込む前に、新しい互換リリースを確認します。URLの `v1.11.0` は起動用パッケージを固定するための指定です。同じURLのパッケージをnpmが再利用しても、導入に使う本体を改めて選びます。すでにv1.0・v1.1を導入済みの場合も同じコマンドで更新できます。

返された `changes` をいつものコミットに含めてください。自動でコミットやpushはしません。再実行しても同じ処理を二重に挿入しません。

`*.gz` や `*.lock` で生成物が除外される場合は、新規の `.cipacer/.gitignore` で生成物だけを例外にします。既存の無視規則ファイルやディレクトリ全体の除外は変更しません。`warnings` に無視対象が残っている場合は、コミットに必要なファイルが揃っているか確認してください。

| やりたいこと                             | コマンド                                                    |
| ---------------------------------------- | ----------------------------------------------------------- |
| 検出だけ行う                             | 上の `setup` を `detect` に変更                             |
| 変更予定を確認                           | `setup --dry-run`                                           |
| パスを指定                               | `setup --dir ../app`                                        |
| GitHubで元のワークフローを変更せずに分析 | `setup --observe-only`                                      |
| 自動更新なしで導入                       | `setup --pinned`                                            |
| 初回だけ同梱版で導入                     | `setup` を `init` に変更                                    |
| 現在の接続と保管版を確認                 | `node .cipacer/run.cjs status`                              |
| 今すぐ最新の互換版を調べる               | `node .cipacer/run.cjs check-update`                        |
| 実行される本体のバージョンを確認         | `node .cipacer/run.cjs --version`                           |
| ワークフローの追加や保管版の更新を反映   | 導入コマンドを再実行するか、`node .cipacer/run.cjs upgrade` |
| 取り外しの差分を確認                     | `node .cipacer/run.cjs uninstall --dry-run`                 |
| 取り外す                                 | `node .cipacer/run.cjs uninstall`                           |

## 自動化する範囲

[実行ツールの自動導入](engines.md) を標準で行います。単純な pytest、複数の npm 検査、npm ワークスペース、Go 等の識別可能な検査の組み合わせを同一ジョブ内で並列化します。`--observe-only` を初回に指定した場合はツールの取得や検査の並列化を行いません。

CIの標準パスを検出し、プロジェクト直下と主なモノレポの配置から技術構成を調べます。通常の導入ではリポジトリのスクリプトを実行しません。[実測オプション](native.md)を指定した場合に限りローカルのテストを実行します。元のテスト、必須チェック、保護ブランチのルールは維持します。

| 構成                                                                                                                       | 導入時の動作                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Actions                                                                                                             | 認識した処理名を対象に、既存CIが成功した後に実行する読み取り専用の分析ワークフローを別ファイルに作成。結果はActionsのサマリーに表示                                                                |
| GitHub Actionsの標準的なNode・Python・Java構成                                                                             | Ubuntu、checkout、対応するsetupアクション、追跡済みの依存ファイルと標準のインストール手順がそろい、既存キャッシュ設定等がない場合に限りnpm・pnpm・Yarn・pip・Maven・Gradleの依存キャッシュを有効化 |
| CASruDiscordArchive                                                                                                        | 検証済みのソースと一致するときは自動で共通処理へ移行。既知の型と手順を照合できる場合に実測に基づく分割を接続。v0.1.0のパッチがある場合は呼び出し先を移行                                           |
| GitLab CI、CircleCI、Buildkite、Bitbucket Pipelines、Azure Pipelines、Travis、CodeBuild、Drone、Woodpecker、Gitea、Forgejo | 対応する検査ジョブに、失敗しても本来の処理を止めない診断を追加。POSIXシェルと対応版Nodeが必要。GitLabの単純なローカルincludeも探索                                                                 |
| Jenkinsfile、AppVeyor、Cloud Build、TeamCity、Bitrise、Semaphore、Codemagic、Cirrusなど                                    | 自動検出。独自言語、外部テンプレート等を勝手に変更せず、共通の起動処理を導入                                                                                                                       |
| 未対応の定義・CIなし（下記の新規作成対象を除く）                                                                           | 起動処理を導入し、既存ファイルは維持。必要な場合は既存の検査に `node .cipacer/run.cjs ci` を追加                                                                                                   |

既存 CI がなく、origin と追跡ファイルから検査を識別できた場合は [GitHub Actions](stacks.md) または [GitLab CI](gitlab.md) を生成します。複数の言語、独立したサブプロジェクト、npm・pnpm ワークスペースに対応します。既存の定義でも、対象のコマンドの直前に不足する Action を入れます。

既存CIに追加するGitHub分析ジョブは既存の合否ゲートの後で動きます。実行時間が別途発生します。分析対象のブランチ名やPRのコードをシェルで実行せず、既定ブランチのツールを使います。`actions: read` と `contents: read` が必要です。リポジトリまたは組織の設定でActionsが無効な場合、その設定は変更しません。

GitHubでは既定ブランチへの反映後に `CI Pacer insights` が起動します。成功した最大8回分を調べ、依存関係が読めれば合否を決めるジョブの短縮余地を、判定できなければ時間のかかったジョブを表示します。タグ発行専用のワークフローは対象外です。

GitLabでは単独のジョブに既存の後処理や継承設定がなければ [after_script](https://docs.gitlab.com/ci/yaml/#after_script) でテスト後に診断します。`npm ci --cache .npm` を既に使っていて[キャッシュ](https://docs.gitlab.com/ci/caching/examples/)が未設定のときは、条件が合えば `.npm/_cacache/` を `package-lock.json` に応じて保存します。通常の `setup` では、追跡済みの依存定義に合う `npm ci` と `pip install -r requirements.txt` も認識します。キャッシュや変数の競合、外部設定の継承がない単純なジョブに、ダウンロード先と依存ファイル別のキャッシュキーを追加します。テスト結果や node_modules は共有しません。ほかにもGitLab・Buildkite・Travisの1行コマンドや、短い配列、Azureのステージ内のジョブ、Bitbucketのブランチ・PR向けジョブなどを認識します。解析した構造が意図した追加以外で変化するときは書き込みません。

`node .cipacer/run.cjs ci` はGitHubの専用ジョブ以外でも使えます。実行時に `junit.xml`、`reports/junit.xml`、`test-results/junit.xml`、Maven・Gradleのレポートなどがあれば、ファイルまたはクラス単位で最大4台に配分する場合の最長時間を試算します。準備時間やテスト間の依存を含まない推計です。未実行や失敗を含むデータからは推計しません。結果にテスト名は含めません。診断がテストの前に動くCIでは、既に存在するレポートだけを使います。

自動検出は、テストを任意に分割しても同じ結果になることまでは証明できません。並列化で実行順が変わるため、共有リソースのあるテストでは注意してください。分割対象が明確な場合は[分割の実測と判定](tuning.md)または[複数台での比較](evaluate.md)を利用できます。

## 自動更新の仕組み

- `setup` は導入時にも下記と同じ検証を行います。更新先が見つからない場合や通信・検証に失敗した場合は手元のパッケージで導入します。新しいインストーラーが起動した後に失敗した場合は、変更の二重適用を避けるため再実行しません。`--pinned`、既存の固定設定、`CI_PACER_OFFLINE=1` は導入時の更新確認も止めます。初回のパッケージ自体をオフラインで用意する場合は、事前にダウンロードした単体CLIで `node ci-pacer.mjs init` を使います。

- `.cipacer/run.cjs` が互換版を確認し、更新できる場合は新しい本体を実行します。更新がなかった場合は同じキャッシュを使う環境で6時間再確認しません。新しい一時ランナーでは初回に確認します。
- GitHubの固定リポジトリIDから直近20件のリリースを取得し、同一メジャーの新しい正式版で、[不変リリース](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)として保護されたものだけを対象にします。配布元URL、サイズとGitHubが返すSHA-256を検証します。GitHubと配布元の管理者を信頼する方式です。
- 通信失敗、検証不一致、更新対象なしの場合は、導入時の `.cipacer/runtime.gz` を展開し、導入時に固定したSHA-256を確認して起動します。実行したテスト自体が失敗した場合は再実行せず、失敗コードを返します。
- 自動更新で変わるのは実行する本体です。起動ファイル、保管用本体、接続したYAML、プロジェクトごとの設定は自動で書き換えません。導入済みファイル自体を新しくするには共通インストーラーを再実行します。メジャー版の移行は新しいパッケージから明示的に実行してください。
- `.cipacer/config.json` の `updates` を `"pinned"` に変更すると保管版に固定します。1回だけ保管版を使うには環境変数 `CI_PACER_OFFLINE=1` を指定します。`enabled: false` は自動診断とCASruの動的計画を止めます。YAMLへ既に加えた静的なキャッシュ入力は取り外し時に戻ります。
- 設定ファイルは利用者用、`.cipacer/install.lock` は管理記録です。導入済みの箇所を手編集したときは更新や取り外しを停止し、他の箇所を変更しません。追加箇所以外の編集は維持します。利用者が編集した設定ファイルも取り外し時に残ります。

[GitHubのworkflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)・[setup-node](https://github.com/actions/setup-node)・[setup-python](https://github.com/actions/setup-python)・[setup-java](https://github.com/actions/setup-java)の仕様を前提にしています。
