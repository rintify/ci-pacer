# CI Pacer が導入する実行ツール

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.5.0/ci-pacer.tgz setup
```

プロジェクトに高速化用パッケージを追加する作業は不要です。Node.js 22.14以降と npm がある環境で実行します。`setup` が CI 定義とマニフェストを読み、使うツールを選んで取得します。実際のジョブが別のマシンで始まるときも必要なツールを取得します。アプリ自体の開発環境や依存関係は従来の手順で準備します。

| 確認できた構成                                     | 使用する実装                                                                                                                   | 実行範囲                                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python 3.9 以上、pytest 7 以上                     | [pytest-xdist 3.8.0](https://pypi.org/project/pytest-xdist/3.8.0/) と [execnet 2.1.1](https://pypi.org/project/execnet/2.1.1/) | 単純な `python -m pytest -q tests` などを2ワーカーでファイル単位に分配。ワーカーの異常終了時に再試行しない                                        |
| npm ロックファイル、複数の検査またはワークスペース | [Turborepo 2.11.18](https://turborepo.dev/docs/reference/run)                                                                  | `npm run lint && npm run typecheck` や `npm run lint --workspaces --if-present` を並列化。実行予定のパス・タスク名・スクリプト本文を npm 側と照合 |
| 言語横断のタスク、Go・Rust など                    | [moon 2.6.10](https://moonrepo.dev/docs/commands/run)                                                                          | `go vet ./... && go test ./...` などを独立タスクとして実行。指定した依存関係付きグラフにも対応                                                    |

自動変更した行は `accelerated`、取得状況は `engines`、手元で起動できる検査は `checks` に表示します。実行系を用意できても、自動で置換できるコマンドがない場合は `accelerated` が空になります。管理対象のコマンドはジョブ内で実行します。失敗時に別のエンジンで同じテストをやり直しません。

## 自動変更の条件

- [対象の12種類のCI](native.md) で、引数と呼び出し方を識別できる短い記述だけを書き換えます。複数行シェル、任意の変数展開、既存の並列指定、独自の実行条件、シークレットや公開処理を含む定義などは対象外です。
- pytest の `addopts`、プロジェクト自身の Turbo や Nx の設定を上書きしません。pytest-xdist は、元の Python に適合する版があればその指定を尊重します。未導入なら純 Python の wheel を検査プロセスの `PYTHONPATH` にだけ追加します。
- 並列化すると実行順が変わります。DB、ポート、ファイルを共有するテストでは競合することがあります。事前に確認するには `setup --dry-run`、診断だけなら初回に `setup --observe-only` を使います。信頼できる環境でテスト単位の一致と速度を確認するには [実測による選択](native.md) を使えます。
- GitHub の origin を確認でき、既存 CI がなく、npm、pytest、Go、Rust の単一構成で検査を認識した場合は `.github/workflows/ci-pacer.yml` に検査ジョブを作ります。npm と pytest は追跡済みの依存ファイルも確認します。新規ジョブは読み取り権限で push、PR、手動起動に反応します。他の構成では不明な CI を追加しません。
- 実行時にツールが取得できない場合や、Turborepo と npm の対象が一致しない場合は、起動前に元のコマンドに戻します。ジョブに Node がない場合も元の行を実行します。`CI_PACER_DISABLED=1` または `.cipacer/config.json` の `enabled: false` で管理された呼び出しを元の実行方法に戻せます。既存ファイルへの変更を取り消すには `node .cipacer/run.cjs uninstall` を使います。

## 使い分け

```sh
node .cipacer/run.cjs engines
node .cipacer/run.cjs checks --dry-run
node .cipacer/run.cjs checks --jobs 2
node .cipacer/run.cjs checks --only npm-lint --only npm-typecheck --reuse
node .cipacer/run.cjs checks --config tasks.json --jobs 4
```

`engines` は取得と整合性検査だけを行い、利用できないものがあれば非ゼロで終了します。通常は直接呼び出す必要はありません。`checks` は作業ツリーから検出した検査を実行します。`--only` は `checks --dry-run` に出た ID を指定します。自動で変換した CI で対象を絞ることはありません。

`--reuse` は副作用のない npm 検査専用です。同じマシンで Turbo が結果を再利用します。入力ファイルと環境変数に加え、プロセス環境全体のダイジェストをキーに含めます。ネットワーク、時刻、外部 DB、無視ファイルなどの変化は保証できません。ログもキャッシュされるため機密出力を含む検査には使わないでください。自動変更ではテスト結果のキャッシュを無効にしています。

`--config` は [pipeline のタスク定義](pipeline.md) を読みます。moon に渡す情報は一時ディレクトリに置き、元の引数をシェル解釈せずに渡します。排他リソースの指定がある場合、128タスクを超える場合、moon の取得に失敗した場合は既存の依存順スケジューラーが動きます。

## 配布・更新・検証

- [固定した配布 URL と SHA-256](../src/engines/tools.json) を CLI に含めます。ダウンロードしたアーカイブと実行ファイルを検証し、取得後も起動ごとに照合します。[更新用スクリプト](../scripts/pin-tools.mjs) で npm の integrity または PyPI の配布ハッシュを照合してから、変更をレビューしてリリースします。
- キャッシュは `CI_PACER_CACHE_DIR`、`RUNNER_TEMP`、`LOCALAPPDATA`、`XDG_CACHE_HOME`、ユーザーの `.cache` の順に選んだ場所の `ci-pacer/tools-v1` に作ります。リポジトリ外を指定してください。`CI_PACER_OFFLINE=1` なら取得済みのものだけを使用します。キャッシュは複数のプロジェクトで共用するため、解除後にも残ります。
- ツールのバージョンは [CI Pacer の互換リリース](install.md) と一緒に更新されます。更新に合わせて利用側の設定を書き換える必要はありません。`setup` の再実行では管理ファイルと未導入の連携を更新できます。
- [実行確認スクリプト](../scripts/engine-check.mjs) は空のキャッシュからダウンロードし、2パッケージの実行、再利用と入力変更、pytest の失敗伝播、オフライン時の退避、依存タスクの順序、解除後の原状復帰を検査します。
