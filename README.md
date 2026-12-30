# CI Pacer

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

[導入手順](docs/install.md)には事前確認、uv・Python 配布版、対応プラットフォームと解除の方法があります。初回の URL は固定です。`setup` が新しい互換リリースを検証するため、次回も同じコマンドが使えます。

`setup` は検査に合わせて **Nx、Turborepo、moon、pytest-xdist、execnet、Bats、Rush** をリポジトリ外へ自動導入します。実行するマシンでも不足分を取得します。適用したコマンドは `accelerated`、選んだツールと取得状況は `engines` に表示します。[対応条件と自動実行の例](docs/engines.md)を確認できます。

GitHub Actions と [GitLab CI](docs/gitlab.md) に対応した生成機能は、複数言語や独立したサブプロジェクトを別のジョブに分けます。GitHub Actions では、依存ファイルと実際のコマンドから必要な OSS を選びます。たとえば Cargo なら Rust 用キャッシュ、uv なら uv 本体とキャッシュ、Docker のテスト用ステージには Buildx と依存レイヤーのキャッシュを CI に追加します。CI がなくても、Git に登録された依存定義を検索し、依存関係の準備からテストまでを含むワークフローを作れます。独自のディレクトリ名や深い階層にも対応します。追加した Action は `actions` に表示します。[対応構成と実行結果](docs/stacks.md)を参照してください。

対応する検査は、通常の実行時間を使って並列化の効果を判定します。実行履歴を得られた短い処理は元のまま維持します。検証済みの CASru の版では、同じコマンドで [CI の判断処理を共通化](docs/migration.md) します。

初回の差分を通常の手順でコミットして反映すると、以後は `.cipacer/run.cjs` が起動時に互換リリースを確認し、リポジトリ内の設定ファイルを編集せずに新しい本体を使います。固定した Action・コンテナイメージの更新には同じ導入コマンドか `node .cipacer/run.cjs upgrade` を使います。アプリの判定コードの新規移行には導入コマンドを使います。利用側のコミット、push、必須チェックの設定変更は行いません。

**[CIごとの対応範囲・自動更新・取り外し](docs/install.md)** ｜ [GitHub Releases](https://github.com/rintify/ci-pacer/releases/latest)

[既存CIの一括移行と比較結果](docs/migration.md)

[12種類のCIでの並列化と実測による自動選択](docs/native.md)

## できること

CIのテストを、過去の所要時間から並列ジョブへ配分するCLIとGitHub Actionです。テストファイルや検査IDを受け取り、Python・Rust・Java・Node.jsなどの既存コマンドに引数として渡します。CLI 本体は Node.js 22.14 以上で実行します。シェル版、PowerShell 版と Python 版は必要に応じてランタイムを取得します。既存 CI の pytest は Node.js のないイメージにも対応します。

**既定では検査を減らしません。** 分割前の一覧と全担当の和を照合し、新規・重複・欠落・空の担当を確認します。失敗したコマンドの終了コードも引き継ぎます。変更の影響を受ける検査だけを実行する機能は明示的に有効化します。

CASruDiscordArchive の同じ UI 75 件・結合 64 件で、導入前後を [5 組実行して比較](docs/results.md) しました。v1.11.0 の1組では、5ジョブの待ち時間が **11分13秒 → 10分11秒**、合計ジョブ時間は **10.7%増加** しました。旧版を含む5組では待ち時間の中央値が **12.9%短縮**、合計は **0.3%増加** しました。1組で依存パッケージの取得が大幅に遅れたため、[1組ずつ除いた場合とテスト実行区間だけの結果](docs/results.md#起動時間とばらつき) も掲載しています。PR全体の所要時間や料金の変化は未確認です。

- [CASruDiscordArchiveでの検証と導入](docs/casru.md)
- [ビルド・検査・テストの依存順実行](docs/pipeline.md)
- [Python・pytest・coverage.pyでの使い方](docs/python.md)
- [GitHub Actionsの実装例](examples/github.yml) ｜ [GitLab CI・CircleCI・Buildkite・自前CI](docs/portable.md)
- [検査選択と見逃しの検証](docs/impact.md) ｜ [優先実行と配分判断](docs/tuning.md)
- [GitHubを使わず実測から次回の配分を決める](docs/evaluate.md)
- [仕組みと制約](docs/design.md) ｜ [参考にしたOSS](NOTICE.md)

## まず試す

単体CLIを入手済みなら `node ci-pacer.mjs --help` ですぐに使えます。ソースから試す場合は次のように実行します。

```sh
git clone https://github.com/rintify/ci-pacer.git
cd ci-pacer
npm ci --ignore-scripts
npm test
npm run demo
npm run diagnose
npm run pipeline
npm run replay
npm run build
```

`demo` は合成データです。`replay` は公開アプリの過去11回のうち後半6回を、それぞれの開始時に完了済みの履歴だけで予測します。`build` で生成した **`dist/ci-pacer.mjs` だけ**を他のリポジトリへコピーできます。実行時のnpmインストールや専用サーバーは不要です。

## 1台ですぐ試す

Gitでクローンしたリポジトリで実行できます。ZIPを展開した場合は先に `npm run pipeline` を実行し、下の `--glob` とパターンを `--input .ci-pacer/tests.json` に置き換えます。初回に履歴を収集し、同じコマンドをもう一度実行すると重いファイルから順に、空いたワーカーへ渡します。ビルドや静的検査も一緒に走らせる場合は [`pipeline`](docs/pipeline.md) を使います。

```sh
node dist/ci-pacer.mjs local --glob 'test/*.test.mjs' --jobs 4 --record .ci-pacer/times.json -- node --test
```

独立した項目に使います。共有DBを更新するテストやもともと並列実行されるテストは、同じ環境で同時実行せず、下記のジョブ分割を使ってください。失敗した場合は新規の割り当てを止め、実行中の検査の終了を待ち、計測ファイルを更新しません。`--record` があれば、次回は前に失敗した項目から再開し、通れば残りも実行します。未コミットの変更に関係するテストは [`--focus`](docs/tuning.md) で優先できます。

## 配分の採否まで1コマンドで決める

現状を測り、改善余地があれば新しい分割も試し、次回の計画を保存します。初期の配分がない場合は次の例で始められます。既存の分割を使う場合は `--shards 2` を `--baseline groups.json` に置き換えます。

```sh
node dist/ci-pacer.mjs tune --glob 'test/*.test.mjs' --shards 2 --out .ci-pacer/next.json -- node --test
```

`tune` は1台の中で並列実行し、既定で全件を1〜2回実行します。繰り返し可能で独立した検査を対象にしてください。待ち時間と最長担当が両方10%以上短くなり、合計時間が増えなければ候補を採用します。`next.json` は `run --plan` に渡せます。別のマシンでこの効果が出るかは[実際のCIで比較](docs/evaluate.md)できます。

## 自動化する判断を選ぶ

| 目的                                   | CLIの指定                                              | 動作                                                                      |
| -------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| 早く失敗を見つける                     | `local --record times.json`                            | 前回の失敗を優先し、成功したら全件の時間を更新                            |
| 現状より十分に速いときだけ分割を替える | `plan --baseline groups.json --times times.json`       | 既定では起動時間込みの最長ジョブが10%以上短くなる予測で採用               |
| 実測で裏付けられた配分に限定する       | 上記に `--evidence comparison.json --workers 1` を追加 | 実測で待ち時間が十分に短くなり、合計ジョブ時間が増えなかった配分だけ採用  |
| ほぼ同じ時間で台数を抑える             | `plan --shards 8 --slack-percent 5 --times times.json` | 全件計測済みなら8台まで使う場合の予測時間から5%以内の少ない台数を探す     |
| ランナーの余裕を調べる                 | `profile --out machine.json -- node --test`            | CPUの平均稼働率、メモリ・ディスク空きの最小値、所要時間と終了コードを記録 |

`plan` には現在の一覧を `--glob` か `--input` で指定します。基準の分割がある場合と台数を動かす場合の[実行例](docs/tuning.md)を用意しています。

## 待ち時間を調べる

GitHub CLIにログインした環境で実行します。`--gate` にはマージを待たせているジョブの表示名を指定します。

```sh
node dist/ci-pacer.mjs analyze --repo CASru-IT/CASruDiscordArchive --workflow pr.yml --event pull_request --gate pr-ci --limit 10
```

- **最初に `gateModel.scenarios` を見ます。** ワークフローの `needs` を読み、対象の短縮で後続の開始が早まる時間を再計算します。ほかのジョブを待つ時間も考慮した平均短縮余地の大きい順です。[判定の仕組みとほかのCIでの使い方](docs/diagnose.md)も参照してください。
- `wall` は起動からゲート完了まで、`totalJobTime` は成功ジョブの時間の合計です。単位はミリ秒です。
- `lastFinishCounts` はゲート前に最後に終わったジョブの回数です。ゲートと無関係なジョブも含み得ます。
- `theoreticalPoolHeadroom` は同じ分割群の最長と平均の差です。実際の短縮保証ではありません。
- `slowSteps` で依存導入やビルドのばらつきも確認できます。

## 実行時間を学習して配分する

以下では生成したファイルを対象リポジトリの `tools/ci-pacer.mjs` に置きます。実行例はリポジトリ直下からです。

```sh
node tools/ci-pacer.mjs plan --glob 'tests/**/test_*.py' --shards 3 --out .ci-pacer/plan.json
node tools/ci-pacer.mjs run --glob 'tests/**/test_*.py' --plan .ci-pacer/plan.json --lane 1 -- python -m pytest
```

上の `run` は1台目だけを実行します。実際のCIでは `lanes` の数だけ、1から順に別々のランナーへ渡します。GitHubでは `--github` で必要な台数の行列を出力できます。**計画は必ず一度だけ生成し、全台で同じものを使います。** 実行前には各台で一覧を再照合します。

| 実行方法                                  | 計測方法                                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 既存のテストコマンドに複数ファイルを渡す  | JUnit XMLまたはテストランナーのレポートを収集                                                   |
| `run --each --record lane.json`           | 1項目1プロセスで起動から終了までを計測。長い検査向け                                            |
| `run --each --emit` または `learn --emit` | GitHubのジョブログにIDのハッシュと所要時間を出力                                                |
| `plan --auto ci.yml --job test --github`  | 成功したmainへのpushの直近3回までから同名ジョブの中央値を取得。取得できなければ通常の配分へ復帰 |
| `run --playwright`                        | 正規表現をエスケープしたファイルフィルターを作成。最終担当が未知のファイルを引き受ける          |

`--glob` はGitのglobです。追跡中のファイルと無視されていない新規ファイルが対象です。生成物や任意の検査IDにはJSON配列の `--input ids.json` を使えます。履歴がない場合もIDの一覧は必須です。

### JUnit・Playwrightから移行

```sh
node tools/ci-pacer.mjs learn --junit results.xml --key file --out .ci-pacer/times.json
node tools/ci-pacer.mjs plan --input ids.json --times .ci-pacer/times.json --shards 6 --startup-ms 15000 --target-ms 180000 --out .ci-pacer/plan.json
node tools/ci-pacer.mjs verify --input ids.json --plan .ci-pacer/plan.json
```

- JUnitは `file`、`classname`、`name` のいずれかを指定できます。使うキーを一覧のIDと一致させます。同じIDの時間は一つのレポート内で合計します。
- `--times`、`--junit`、`--log` は複数指定できます。複数回の観測はIDごとに中央値を使います。
- Playwrightの時刻付きリストログには `learn --log job.log` を使います。[専用レポーター](src/reporter.mjs)も利用できます。
- `--shards` は上限です。`--target-ms` 指定時は、起動コスト込みで目標時間を満たす少ない台数を探索します。指定しない場合は項目数まで上限を使います。
- 高コストの専用環境を持つ項目は `--solo tests/search.py` で独立させられます。複数指定できます。履歴を自動復元するときはOS、CPUアーキテクチャ、利用できる並列数が同じ実行環境の重みを使います。
- 機密データをIDに含めないでください。`--emit` のハッシュは匿名化を保証しません。生ログやトークンの送信先を追加することはありません。

## 配布と運用

本体はGitHub Releasesで配布しています。機能を特定の版に固定するには `setup --pinned` を使うか、単体の `ci-pacer.mjs` を対象リポジトリに含めます。npmレジストリへの公開は行っていません。

依存の取得、テスト環境の構築、保護ブランチの必須チェック、独立レビュー、配布前の全件確認は利用側の責任です。テスト自体の削除や失敗の成功扱いは行いません。
