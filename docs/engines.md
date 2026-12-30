# CI Pacer が導入する実行ツール

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.11.0/ci-pacer.tgz setup
```

プロジェクトに高速化用パッケージを追加する作業は不要です。Node.js 22.14 以降と npm がない場合も [シェル版と PowerShell 版](install.md) が必要なランタイムを取得します。`setup` が CI 定義とマニフェストを読み、使うツールを選んで取得します。実際のジョブが別のマシンで始まるときも必要なツールを取得します。アプリ自体の開発環境や依存関係は従来の手順で準備します。

| 確認できた構成                                       | 使用する実装                                                                                                                                         | 実行範囲                                                                                                                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm ワークスペース、pnpm のモノレポ、Nx プロジェクト | [Nx 24.2.1](https://nx.dev/docs/reference/nx-commands)                                                                                               | 所有パッケージ、逆依存、タスクの前提を認識。`nx.json` がなくてもワークスペースからグラフを取得                                                    |
| Python 3.9 以上、pytest 7 以上                       | [pytest-xdist 3.8.0](https://pypi.org/project/pytest-xdist/3.8.0/) と [execnet 2.1.1](https://pypi.org/project/execnet/2.1.1/)                       | 単純な `python -m pytest -q tests` などを2ワーカーでファイル単位に分配。ワーカーの異常終了時に再試行しない                                        |
| npm ロックファイル、複数の検査またはワークスペース   | [Turborepo 2.11.18](https://turborepo.dev/docs/reference/run)                                                                                        | `npm run lint && npm run typecheck` や `npm run lint --workspaces --if-present` を並列化。実行予定のパス・タスク名・スクリプト本文を npm 側と照合 |
| シェルテスト                                         | [Bats 1.13.0](https://github.com/bats-core/bats-core/releases/tag/v1.13.0) と [Rush 0.11.1](https://github.com/shenwei356/rush/releases/tag/v0.11.1) | `bats tests` などをファイルごとに並列化。ファイル内の順序を維持                                                                                   |
| 言語横断のタスク、Go・Rust など                      | [moon 2.6.10](https://moonrepo.dev/docs/commands/run)                                                                                                | `go vet ./... && go test ./...` などを独立タスクとして実行。指定した依存関係付きグラフにも対応                                                    |

自動変更した行は `accelerated`、取得状況は `engines`、手元で起動できる検査は `checks` に表示します。実行系を用意できても、自動で置換できるコマンドがない場合は `accelerated` が空になります。管理対象のコマンドはジョブ内で実行します。失敗時に別のエンジンで同じテストをやり直しません。

## 自動変更の条件

- [対象の12種類のCI](native.md) で、引数と呼び出し方を識別できる短い記述だけを書き換えます。複数行シェル、任意の変数展開、既存の並列指定、独自の実行条件、シークレットや公開処理を含む定義などは対象外です。
- pytest の `addopts`、プロジェクト自身の Turbo や Nx の設定を上書きしません。`turbo.json` などがある場合はその依存関係を使います。CASru の固定版 Turbo 2.11.17 にも対応し、プロジェクトに別の版が固定されている場合はそのローカル版を尊重します。pytest-xdist は、元の Python に適合する版があればその指定を尊重します。未導入なら純 Python の wheel を検査プロセスの `PYTHONPATH` にだけ追加します。
- 並列化すると実行順が変わります。DB、ポート、ファイルを共有するテストでは競合することがあります。事前に確認するには `setup --dry-run`、診断だけなら初回に `setup --observe-only` を使います。信頼できる環境でテスト単位の一致と速度を確認するには [実測による選択](native.md) を使えます。
- 既存 CI がなく、追跡済みの依存ファイルとコマンドがそろっていれば、origin に応じて [GitHub Actions](stacks.md) または [GitLab CI](gitlab.md) を生成します。独立した言語やサブプロジェクトは並列のジョブに分けます。
- 実行時にツールが取得できない場合や、Turborepo と npm の対象が一致しない場合は、起動前に元のコマンドに戻します。対応する既存ジョブには `.cipacer/run.sh` または `.cipacer/py-run.py` を加え、ランタイムがない場合も利用できるようにします。`CI_PACER_DISABLED=1` または `.cipacer/config.json` の `enabled: false` で管理された呼び出しを元の実行方法に戻せます。既存ファイルへの変更を取り消すには `node .cipacer/run.cjs uninstall` を使います。

## 未導入のツールを実行する

- 既存の `bats test`、`bats tests` と自動生成したシェル検査では、Linux・macOS の x64 と arm64 で Bats と Rush を取得します。各アーカイブと Rush 実行ファイルのハッシュを照合します。Bash と標準 Unix コマンドが必要です。既存ジョブに Bats があればそちらを優先し、対応オプションがない場合は元のコマンドで動作します。[Bats の並列化](https://bats-core.readthedocs.io/en/stable/usage.html) はファイル数を上限とし、1ファイルや複雑なパス、Rush の取得失敗時は逐次実行します。
- Python 以外の対象コマンドに追加する `.cipacer/run.sh` は、利用可能な Node.js と npm がなければ、導入用 `.sh` と同じ公式配布物を取得・照合してから `.cipacer/run.cjs` を起動します。取得できない場合は、導入時に照合した元のコマンドを呼びます。開始後に失敗した検査は再実行しません。元コマンド自体にも必要なツールがない場合は失敗します。オフラインでの初回実行を成功扱いにはしません。
- 新規ワークスペースのジョブでは、`packages/*` などの単純な配置と、親が子のタスクをそのまま呼ぶ構成を識別します。`nx.json` がなくても Nx の実行予定とパッケージ・検査の一覧が一致すれば実行します。不一致なら npm のワークスペース実行か [pnpm の再帰実行](https://pnpm.io/cli/recursive) を使います。依存ゼロで Nx に必要なメタデータを生成しない pnpm では、初めから pnpm を使います。

## 実行時間からの自動選択

- ローカルでの通常導入時には GitHub の origin があれば、最大3ワークフローについて既定ブランチの成功した push を直近3件まで参照します。ローカルの `origin/HEAD` からブランチを判別し、不明な場合は `main` を使います。GitHub CLI が利用できなければ、[公開 API の実行履歴](https://docs.github.com/en/rest/actions/workflow-runs) を認証なしで取得します。非公開プロジェクトの履歴にはアクセスできる GitHub CLI が必要です。ジョブ名とステップ名が一意に対応する履歴が2件以上あり、中央値が3秒以下なら並列化しません。固定のステップ名にも対応します。`keptShort` がその一覧です。ログ本文は取得しません。無効にするには `CI_PACER_HISTORY=0` を使います。
- 自動生成した GitHub ジョブの対応検査にも `CI_PACER_ADAPTIVE=1` を設定します。pytest は検出できるテストファイル数でワーカー数を制限します。新規ジョブでは Nx と外部コマンドの直接実行は計測の対象外です。
- 自動で並列化した検査では、1回の実行につき1つだけ時間を記録します。短い検査は最初の4回を並列・元のコマンド・元のコマンド・並列の順に使い、実行時間の中央値が10%以上短いときに並列を採用します。最初の並列実行が15秒を超える場合には比較のための直列化を避けます。呼び出しを追加する処理ではありません。変更内容やマシン負荷が異なる測定値なので、結果は目安です。
- 対応する GitHub Actions ジョブには [actions/cache](https://github.com/actions/cache) のコミットを固定して追加します。成功した検査の時間と実行方法だけを記録します。コード・ログ・実行ファイルはこのキャッシュに含めません。利用できない場合は手元にある記録だけを使います。キャッシュの復元・保存には別途時間がかかります。ほかの CI で履歴を引き継ぐには専用キャッシュを保持します。
- `--parallel N` は指定した並列数を優先し、実行中の自動切り替えを行いません。[初回にテスト ID を照合する実測モード](native.md) は別の明示的なオプションです。

## 依存グラフ

```sh
node .cipacer/run.cjs graph
node .cipacer/run.cjs graph --base "$GREEN_COMMIT"
node .cipacer/run.cjs checks --target test --jobs 2
```

`graph` では設定済みの Turborepo があればその GraphQL API を、それ以外は Nx を使います。プロジェクトのプラグインが実行される場合があるので信頼する環境で実行してください。`--base` には既知の成功コミットの完全な SHA を指定します。未追跡ファイル、祖先関係の不一致、所有者不明のファイル等があれば全体に戻します。`affected` は影響候補の表示専用で、検査を自動で間引きません。`--target` を使うと宣言されたタスクの前提関係を保って実行できます。

## 使い分け

```sh
node .cipacer/run.cjs engines
node .cipacer/run.cjs checks --dry-run
node .cipacer/run.cjs checks --jobs 2
node .cipacer/run.cjs checks --only npm-lint --only npm-typecheck --reuse
node .cipacer/run.cjs checks --config tasks.json --jobs 4
```

`engines` は取得と整合性検査だけを行い、利用できないものがあれば非ゼロで終了します。通常は直接呼び出す必要はありません。`checks` は作業ツリーから検出した検査を実行します。`--only` は `checks --dry-run` に出た ID を指定します。自動で変換した CI で対象を絞ることはありません。

`--reuse` は副作用のない検査専用です。Nx のターゲットでは Nx のローカルキャッシュ設定を有効にします。既存の Turbo 構成はプロジェクトのキャッシュ方針に従います。CI Pacer が設定する npm 検査では次の動作になります。同じマシンで Turbo が結果を再利用します。入力ファイルと環境変数に加え、プロセス環境全体のダイジェストをキーに含めます。ネットワーク、時刻、外部 DB、無視ファイルなどの変化は保証できません。ログもキャッシュされるため機密出力を含む検査には使わないでください。CI Pacer が生成した Turbo 構成では自動変更時にテスト結果のキャッシュを無効にしています。

`--config` は [pipeline のタスク定義](pipeline.md) を読みます。moon に渡す情報は一時ディレクトリに置き、元の引数をシェル解釈せずに渡します。排他リソースの指定がある場合、128タスクを超える場合、moon の取得に失敗した場合は既存の依存順スケジューラーが動きます。

## 配布・更新・検証

Nx には [専用の npm ロックファイル](../src/engines/nx-lock.json) を同梱します。プロジェクトの外で `npm ci --ignore-scripts` を使って依存物を取得し、再使用時にはインストール済みファイルの変化を照合します。実行時に npm が必要です。

- [固定した配布 URL と SHA-256](../src/engines/tools.json) を CLI に含めます。ダウンロードしたアーカイブと実行ファイルを検証し、取得後も起動ごとに照合します。[更新用スクリプト](../scripts/pin-tools.mjs) で npm の integrity または PyPI の配布ハッシュを照合してから、変更をレビューしてリリースします。
- キャッシュは `CI_PACER_CACHE_DIR`、`RUNNER_TEMP`、`LOCALAPPDATA`、`XDG_CACHE_HOME`、ユーザーの `.cache` の順に選んだ場所の `ci-pacer/tools-v1` に作ります。リポジトリ外を指定してください。`CI_PACER_OFFLINE=1` なら取得済みのものだけを使用します。キャッシュは複数のプロジェクトで共用するため、解除後にも残ります。
- ツールのバージョンは [CI Pacer の互換リリース](install.md) と一緒に更新されます。更新に合わせて利用側の設定を書き換える必要はありません。`setup` の再実行では管理ファイルと未導入の連携を更新できます。
- [実行確認スクリプト](../scripts/engine-check.mjs) は空のキャッシュからダウンロードし、2パッケージの実行、再利用と入力変更、pytest の失敗伝播、オフライン時の退避、依存タスクの順序、解除後の原状復帰を検査します。

## Python 専用の CI イメージ

`setup` は対象の pytest コマンドに対して `.cipacer/py-run.py` も生成します。Node.js がない実行環境でも Python 3.9 以上と pytest 7 以上があれば、同じバージョン・ハッシュの pytest-xdist と execnet を使えます。通常のインストール環境や依存ファイルを書き換えません。テスト開始前に取得できなかった場合や、オフラインで検証済みキャッシュがない場合は元のコマンドを実行します。開始したテストが失敗しても再試行しません。設定に追加された `addopts` もその都度確認します。

この Python 用の補助スクリプト自体は次回の `setup` で更新されます。Node.js のない経路では CLI による時間の学習は行いません。`node scripts/python-check.mjs --docker` は実際に生成された GitLab の行を Node.js のないイメージで実行し、各テストの実行回数・終了コード・キャッシュ破損時の動作を確認します。
