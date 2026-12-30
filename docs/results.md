# 同じ139件で導入前後を比較する

[CASruDiscordArchive 8349e59](https://github.com/CASru-IT/CASruDiscordArchive/tree/8349e59fcbafa92580d5db5a8386c5699778ff30) を固定し、[公開ワークフロー](../.github/workflows/benchmark.yml) で5組を実行しました。UI 75件を3台、結合64件を2台に割り当て、コンテナ内のカバレッジ収集を有効にしました。検査ごとにファイル名、テストIDと件数を照合しました。UI の各ジョブは1ワーカー、結合は各2ワーカーです。

## 実測

単位は秒です。「待ち時間」は5ジョブの最初の開始から最後の完了まで、「合計」は5台のジョブ時間の和です。GitHub の課金時間、PR 作成からマージまでの時間、前後の計画や集約の時間は含みません。各組では CI Pacer 側のコミットも同じです。A は v1.8.0、B・C は v1.9.0 の開発版、D は [v1.10.0 と同じコミット](https://github.com/rintify/ci-pacer/commit/1abbe7ad1e65128e1b3c6c276d5ff2981158613c)、E は [v1.11.0 と同じコミット](https://github.com/rintify/ci-pacer/commit/b854834e25ffb872f2074738e82077c4142cab16) を使いました。

| 組                          |                                                    導入前の待ち時間 |                                                    導入後の待ち時間 | 導入前の合計 | 導入後の合計 |
| --------------------------- | ------------------------------------------------------------------: | ------------------------------------------------------------------: | -----------: | -----------: |
| A                           | [677](https://github.com/rintify/ci-pacer/actions/runs/52641855226) | [526](https://github.com/rintify/ci-pacer/actions/runs/52641859515) |        2,421 |        2,374 |
| B                           | [611](https://github.com/rintify/ci-pacer/actions/runs/52644431083) | [480](https://github.com/rintify/ci-pacer/actions/runs/52644427614) |        2,154 |        2,213 |
| C                           | [639](https://github.com/rintify/ci-pacer/actions/runs/52646099893) | [640](https://github.com/rintify/ci-pacer/actions/runs/52646103696) |        2,214 |        2,380 |
| D                           | [835](https://github.com/rintify/ci-pacer/actions/runs/52658862118) | [586](https://github.com/rintify/ci-pacer/actions/runs/52658858940) |        2,737 |        2,363 |
| E                           | [673](https://github.com/rintify/ci-pacer/actions/runs/52661651010) | [611](https://github.com/rintify/ci-pacer/actions/runs/52661654610) |        2,144 |        2,373 |
| 待ち時間の中央値と5組の累計 |                                                             **673** |                                                             **586** |   **11,670** |   **11,703** |

- 全5組で待ち時間の中央値は **12.9%短縮**、合計ジョブ時間は **0.3%増加** しました。5組中4組で早く完了し、C だけは1秒遅くなりました。
- v1.11.0 の組 E は、待ち時間が673秒から611秒へ62秒（9.2%）短くなり、合計は229秒（10.7%）増えました。UI は673秒から497秒に短縮しましたが、結合テストは471秒から611秒に延びました。合計の増加分のうち208秒は、配分を変えていない結合テストで発生しています。
- 全5組の UI の待ち時間の中央値は673秒から481秒へ28.5%短くなり、合計は7,351秒から6,833秒になりました。配分を変えた2ジョブの52件では、合計が5,045秒から4,711秒になりました。結合テストは5組とも同じ配分で、合計が4,319秒から4,870秒に増えました。[初期の測定](casru.md) は異なるアプリの版です。

## 起動時間とばらつき

組 D の [導入前の UI 1/3](https://github.com/rintify/ci-pacer/actions/runs/52658862118/job/162962013286) は Ubuntu の依存パッケージ22.2 MB の取得に601秒を要しました。ほかの UI 29ジョブでは同じ容量の取得が0～7秒でした。D の短縮幅をそのまま配分変更の効果とみなすと過大評価になるおそれがあります。

- 両側の結果を残したまま集計し、参考として1組ずつ除いて再計算しました。D を除く4組では待ち時間の中央値は656秒から568.5秒に13.3%短縮し、合計は8,933秒から9,340秒へ4.6%増えました。
- どの組を除くかによって、待ち時間の中央値の短縮は8.8～17.6%、合計時間の変化は2.1%減から4.6%増まで変わります。これは小標本の感度分析で、信頼区間を示すものではありません。
- 各ジョブで Playwright の `Running` から `passed` までを取り、各回の最長値を比較しました。5組の中央値は568.4秒から544.6秒で4.2%の短縮、合計は6.0%増加です。この区間にはテストの準備処理も入りますが、開始前の依存ファイル取得は入りません。UIだけでは最長値の中央値が568.4秒から421.0秒になりました。

D の初回はタグから起動したため、アプリのブランチ用カバレッジが記録されませんでした。[導入前](https://github.com/rintify/ci-pacer/actions/runs/52658127043) と [導入後](https://github.com/rintify/ci-pacer/actions/runs/52658124123) を中止して集計から除外し、同じコミットの main で両方取り直しました。ベンチマークでは、以後どこから起動しても対象の検査プロセス内でブランチへの push を再現します。アプリ本番の条件は変えていません。

[集計前のジョブ別データ](../examples/casru/current-runs.json) にはテスト集合のハッシュ、実行ID、時刻、テストファイル別の時間、ブラウザー準備時間、APT の取得量と秒数を収録しています。下の最初のコマンドは保存データの整合性を検査します。2行目はログが取得可能な期間に GitHub CLI から再取得する方法です。

```sh
node scripts/current-benchmark.mjs
node scripts/current-benchmark.mjs --collect > current-runs.json
```

新しい組を追加で調べるには `node scripts/current-benchmark.mjs --append <導入前の実行ID> <導入後の実行ID>` を使えます。保存分の整合性を検査し、指定した2件だけを取得して全組を標準出力に返します。重複した実行IDは集計しません。

## OSSとの比較

対象は配分を変更した UI の13ファイルです。直前までに完了した導入前の実行だけから重みを推定して分割し、次の回の各ファイルの時間を足して2台の遅い側を求めます。AからB、A・BからC、A・B・CからD、A・B・C・DからEを予測する4回です。起動コストと同時実行時の負荷変化を含まないオフライン試算です。

| 方法                                                                               | 次回の遅い側の所要時間の中央値 |
| ---------------------------------------------------------------------------------- | -----------------------------: |
| 導入前の固定配分                                                                   |                     491.953 秒 |
| 導入した配分                                                                       |                     309.752 秒 |
| CI Pacer で毎回再計算                                                              |                     299.546 秒 |
| [binpacking](https://github.com/benmaier/binpacking) 2.0.1                         |                     299.466 秒 |
| [pytest-split](https://github.com/jerry-git/pytest-split) 0.11.0 の least_duration |                     299.466 秒 |
| pytest-split の duration_based_chunks                                              |                     399.328 秒 |

学習時点の重みでは CI Pacer の再計算が4回とも [OR-Tools](https://developers.google.com/optimization) CP-SAT の最適値と一致しました。次の回では binpacking と least_duration の中央値が CI Pacer の再計算より0.080秒速く、個別には双方2勝ずつです。実際に導入した固定配分は両者より中央値で10.286秒長く、この比較では CI Pacer が一貫して速いとはいえません。

```sh
uv run --no-project scripts/compare-current.py
uv run --no-project scripts/robust-split.py --current
```

## 追加で試し、標準設定に採用しなかった変更

- [OR-Tools の複数回の所要時間を使う探索](../scripts/robust-split.py) で結合試験の移動を2ファイルまでに制限しました。同じ64件で [元の配分](https://github.com/rintify/ci-pacer/actions/runs/52648532538) の465秒に対し、[候補](https://github.com/rintify/ci-pacer/actions/runs/52648528501) は489秒、2台の合計は896秒から919秒に増えました。今回の5組10実行すべてを使って再計算しても、提案は同じ `delivery` と `lookup` の入れ替えでした。実測で改善を確認できなかったため標準の配分は維持しています。
- [Docker Buildx Bake](https://docs.docker.com/build/bake/) でパッケージの取得中にアプリイメージを先行ビルドしました。5ジョブの待ち時間は [482秒](https://github.com/rintify/ci-pacer/actions/runs/52648532538) から [462秒](https://github.com/rintify/ci-pacer/actions/runs/52648536227)、順番を逆にした2組目は [610秒](https://github.com/rintify/ci-pacer/actions/runs/52649825658) から [579秒](https://github.com/rintify/ci-pacer/actions/runs/52649821951) でした。合計はそれぞれ2,294秒から2,162秒、2,320秒から2,275秒です。全10ジョブで先行ビルドが完了し、最長ジョブ自体は481秒から462秒、609秒から579秒に短縮しました。2組とも待ち時間の短縮が10%に届かなかったため、実験用オプションとして残しました。
