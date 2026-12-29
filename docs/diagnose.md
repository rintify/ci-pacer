# マージを早められる箇所を探す

成功したCIの履歴を使い、1か所だけ変更したときに合否が確定する時刻をどれだけ早められるか見積もります。`npm run diagnose` は同梱の10実行から結果を再現します。別のリポジトリは次のコマンドで調べられます。

```sh
node tools/ci-pacer.mjs analyze --repo owner/repo --workflow ci.yml --event pull_request --gate "Required checks" --limit 20 --out diagnosis.json
```

`--gate` は必須ジョブの表示名です。`--branch` で指定したブランチ（既定はmain）からワークフロー定義を読みます。PRの実行一覧は全ブランチが対象です。実行履歴の読み取りには `actions: read`、定義の取得には `contents: read` が必要です。計測対象を変更したり、コードを実行したりする操作は含みません。

## 結果の読み方

`gateModel.scenarios` の先頭から、対策の候補を確認します。`averageSavedMs` はそのジョブが起動しなかった回も0として含めた平均、`wouldHelp` は短縮の余地があった回数、`present` は対象があった回数です。`medianSavedMs` は中央値です。下の3通りを独立に計算します。影響が重なるため、数値を足しません。

| action                     | 仮定                                                       | 使い方                                                               |
| -------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `ideal-balance`            | 同じ台数と開始時刻で総時間を均等になるよう自由に移動できる | 偏りを減らす分割を試す価値があるか確認。準備を含めた理論上の上限     |
| `reduce-job-by-25-percent` | 1ジョブの実行時間が25%減る                                 | 分割・キャッシュ・テスト高速化の調査対象を絞るための共通条件         |
| `remove-start-delay`       | 依存が完了してから対象が起動するまでの時間が0になる        | キューやランナー起動などの遅れを調べる。遅れの原因までは分離できない |

計算には[GitHub Actionsの依存関係](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds)を使います。ゲートの前提だけをたどり、各ジョブの依存がそろってから起動するまでの差を記録します。その差を一定に保ち、各対策後の終了時刻を依存順に計算し直します。例えば並列のUIが14秒、ほかの必須検査が13秒で完了するとき、UIを4秒短縮してもゲートが早まる時間は最大1秒です。

## オフライン入力

ほかのCIからも、成功した実行ごとに同じ形式へ変換して入力できます。[実例](../examples/casru/gate-runs.json)はジョブの開始と完了時刻だけを残し、ステップとログを省いています。

```json
[
  {
    "id": 1,
    "created_at": "2026-01-01T00:00:00Z",
    "jobs": [
      {
        "name": "test",
        "conclusion": "success",
        "started_at": "2026-01-01T00:00:02Z",
        "completed_at": "2026-01-01T00:01:00Z"
      },
      {
        "name": "gate",
        "conclusion": "success",
        "started_at": "2026-01-01T00:01:05Z",
        "completed_at": "2026-01-01T00:01:10Z"
      }
    ]
  }
]
```

`needs.yml` は分析に必要な情報だけで十分です。

```yaml
jobs:
  test: {}
  gate:
    needs: [test]
```

```sh
node tools/ci-pacer.mjs analyze --runs runs.json --definition needs.yml --gate gate
```

## 適用条件

- ワークフロー定義は1つだけを全実行に適用します。変更前後を混ぜず、必要に応じて該当版の定義を `--definition file.yml` で指定します。定義を使わない場合は `--definition none` です。自動読込できない場合も通常の集計は残します。明示的に `--definition auto` を付けると取得・解析の失敗をエラーにできます。
- [yaml](https://eemeli.org/yaml/) で静的に読み、式の評価はしません。固定名、通常のmatrixの表示名、単一の `${{ matrix.key }}` を含む表示名に対応します。ゲートは単一ジョブです。再利用ワークフロー、任意の動的な名前、実行中に変化する依存関係などは扱いません。
- スキップされた依存は処理時間を0として扱います。依存ジョブの欠落、時刻の逆転、重複名等で照合できなかった実行は `excluded` で確認できます。通常の統計は `gateModel` と別集計です。
- 均等化の対象は `ui-1/3` 形式などの一連の番号がそろった同一matrixです。マシンの違い、最大並列数、キャッシュ、再実行、準備の固定費を厳密に再現するモデルではありません。ゲートの推定短縮余地は候補選びに使い、変更の採否は[同じ対象の実測](tuning.md)でも確認します。
