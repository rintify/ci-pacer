# 既存CIを一括移行する

[CASruDiscordArchive 8349e59](https://github.com/CASru-IT/CASruDiscordArchive/tree/8349e59fcbafa92580d5db5a8386c5699778ff30)で確認した13ファイルを対象にする。対象リポジトリのルートで実行する。

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.10.0/ci-pacer.tgz setup
```

通常の `setup` は検証済みの13個の TypeScript ファイルと `.dockerignore` をハッシュで照合し、全て一致した場合に一括移行する。移行前の内容は管理記録に保管し、解除時に復元する。1ファイルでも未知の版であれば一括移行は行わず、対応可能な接続だけを行う。初回に `--keep-policy` を付ければ、この自動移行を見送れる。`--migrate` は対象ソースのハッシュを照合し、未知の版や編集済みの管理ファイルがあれば書き込み前に停止する。末尾に `--dry-run` を付けて変更対象を確認できる。Gitに含めるのは `.cipacer/`、変更されたワークフロー、Dockerの検査ステージで読み込む8個のTypeScriptファイルだけを許可する `.dockerignore` の追記、以下の13ファイル。元の呼び出し口は必要なので削除しない。

| tools/ 以下                                              | 共通化した処理                                                 |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| standalone.ts                                            | 独立ディレクトリの判定と構文検査                               |
| ci-report.ts                                             | ゲート待ち時間、再試行、キューと実行時間の集計                 |
| coverage-pack.ts、coverage-record.ts、coverage-report.ts | V8データの変換、記録の欠損検知、変更行と通過位置の照合         |
| ci.ts                                                    | Gitの差分、履歴の遡及、検査計画の出力、通常・部分検査の実行順  |
| reuse.ts、main-selection.ts                              | 同じ検証対象の成功確認、マージ後の再利用条件                   |
| impact.ts                                                | 逆依存、ワークスペース探索、Gherkinの参照解析                  |
| suite.ts、aggregate.ts                                   | 分割と補集合、記録条件、必須ジョブの過不足・失敗の検出         |
| reach.ts、record.ts                                      | 変更行と関数の対応付け、カバレッジ収集、異なる版を除外した統合 |

`.cipacer/policy.ts` はCI Pacer配布物の共通ライブラリ。ほかのプロジェクトでも `node .cipacer/run.cjs policy` でソースを標準出力に取り出せる。`githubPolicy` でブランチと必須ゲート、`lanes` で分割規則、`historyIndex` で履歴の参照方法を指定できる。実行時にパッケージ導入は不要。

`workspace.ts`、`gherkin.ts`、`trace.ts`、`records.ts`、`standalone.ts`、`capture.ts`、`v8.ts` は導入先の既存コードからローカルで抽出する。対象ディレクトリ、タグ、検査コマンド、成果物の取得、レビュー条件などプロジェクト固有の規則は残る。ランナーは従来の互換版更新に従う。検査を省略できる判定コードは導入時点に固定し、遠隔更新しない。`node .cipacer/run.cjs uninstall` は `install.lock` の圧縮バックアップを照合し、変更していないファイルを復元する。移行後に対象ソースを編集した場合はそのまま停止する。

## アプリ側で保守する行数

固定版の `tools/` で対象の13ファイルを数えると、1,932行から627行になります。移動しただけの処理を除外しないよう、`.cipacer/` に抽出したアプリ固有の7ファイル（702行）も足すと、移行後は1,329行で **603行（31.2%）の純減** です。空行とコメントを含む TypeScript の行数で、機能の移行率を示すものではありません。

共通の `.cipacer/policy.ts`（957行）、ランナー、復元用データなどは配布物として別に加わります。このため、リポジトリ全体の行数は増えます。

## 検証と比較

固定版 `8349e59` を使った最新の [139件の対照実験とOSS比較](results.md) に、短縮幅、合計時間、見送った案をまとめました。

[アプリ再生ワークフロー](../.github/workflows/benchmark.yml) の list モードで導入の前後を比較する。669パスそれぞれの単独変更・複数変更・安全に絞れない変更と4種類の固定計画を照合する。さらに実際のPlaywrightのテストIDの過不足、既存の検査、取り外し後の差分を確認する。

[公開実行20件の計測値](../examples/casru/gate-samples.json)の末尾9件のPRを評価に使った。[pytest-split](https://github.com/jerry-git/pytest-split) 0.11.0 の実装に同じファイル名と推定時間を渡した。各回の開始前に終了した直近最大5回を学習に使う。検索専用ジョブ、各ジョブの開始時刻、テスト以外の所要時間、他の検査と最後の集約時間を固定し、UIの2ジョブ間でテスト時間だけを移す。

| 方法                  | 2ジョブのうち長い方の中央値 | PR作成済み実行の開始から必須ゲート完了までの中央値 |
| --------------------- | --------------------------: | -------------------------------------------------: |
| 元の配分              |                     700.0秒 |                                            766.0秒 |
| duration_based_chunks |                     553.0秒 |                                            647.4秒 |
| least_duration        |                     486.4秒 |                                            580.0秒 |
| CI Pacer              |                     484.0秒 |                                            583.0秒 |

[各回の結果](../examples/casru/gate-comparison.json)は再配分候補の推計。実際の採用判定、再実行時のばらつき、キューの変化はモデル化していない。総実行時間はモデル上一定。ゲートの中央値では least_duration が約3秒速い。

```sh
python -m pip install pytest-split==0.11.0
node scripts/compare-split.mjs python
```
