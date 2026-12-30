# 同じ139件で導入前後を比較する

[CASruDiscordArchive 8349e59](https://github.com/CASru-IT/CASruDiscordArchive/tree/8349e59fcbafa92580d5db5a8386c5699778ff30) を固定し、[公開ワークフロー](../.github/workflows/benchmark.yml) で3組を実行しました。UI 75件を3台、結合64件を2台に割り当て、コンテナ内のカバレッジ収集を有効にしました。検査ごとにファイル名、テストIDと件数を照合しました。UI の各ジョブは1ワーカー、結合は各2ワーカーです。

## 実測

単位は秒です。「待ち時間」は5ジョブの最初の開始から最後の完了まで、「合計」は5台のジョブ時間の和です。GitHub の課金時間、PR 作成からマージまでの時間、前後の計画や集約の時間は含みません。各組では CI Pacer 側のコミットも同じです。最初の組は v1.8.0、後の2組は v1.9.0 の開発版を使いました。

| 組                          |                                                    導入前の待ち時間 |                                                    導入後の待ち時間 | 導入前の合計 | 導入後の合計 |
| --------------------------- | ------------------------------------------------------------------: | ------------------------------------------------------------------: | -----------: | -----------: |
| A                           | [677](https://github.com/rintify/ci-pacer/actions/runs/52641855226) | [526](https://github.com/rintify/ci-pacer/actions/runs/52641859515) |        2,421 |        2,374 |
| B                           | [611](https://github.com/rintify/ci-pacer/actions/runs/52644431083) | [480](https://github.com/rintify/ci-pacer/actions/runs/52644427614) |        2,154 |        2,213 |
| C                           | [639](https://github.com/rintify/ci-pacer/actions/runs/52646099893) | [640](https://github.com/rintify/ci-pacer/actions/runs/52646103696) |        2,214 |        2,380 |
| 待ち時間の中央値と3組の累計 |                                                             **639** |                                                             **526** |    **6,789** |    **6,967** |

待ち時間の中央値は17.7%短く、合計ジョブ時間は2.6%増えました。組 C は1秒遅く、3組だけで安定した優位性は判断できません。UI のみでは中央値が638秒から481秒へ24.6%短くなり、合計は4,079秒から4,108秒に増えました。配分を変えた UI 2ジョブの52件についても、合計は2,682秒から2,818秒に増えました。結合試験の割り当ては3組とも変更していません。もともとの [採用時の測定](casru.md) は異なるアプリの版です。

[集計前のジョブ別データ](../examples/casru/current-runs.json) にはテスト集合のハッシュ、実行ID、時刻、テスト別ファイルの時間を収録しています。下の最初のコマンドは保存データの整合性を検査します。2行目はログが取得可能な期間に GitHub CLI から再取得する方法です。

```sh
node scripts/current-benchmark.mjs
node scripts/current-benchmark.mjs --collect > current-runs.json
```

## OSSとの比較

対象は配分を変更した UI の13ファイルです。直前までに完了した導入前の実行だけから重みを推定して分割し、次の回の各ファイルの時間を足して2台の遅い側を求めます。Aで学習してBで評価、A・Bで学習してCで評価の2回です。起動コストと同時実行時の負荷変化を含まないオフライン試算です。

| 方法                                                                               | 次回の遅い側の所要時間の中央値 |
| ---------------------------------------------------------------------------------- | -----------------------------: |
| 導入前の固定配分                                                                   |                     491.953 秒 |
| 導入した配分                                                                       |                     309.752 秒 |
| CI Pacer で毎回再計算                                                              |                     299.546 秒 |
| [binpacking](https://github.com/benmaier/binpacking) 2.0.1                         |                     299.466 秒 |
| [pytest-split](https://github.com/jerry-git/pytest-split) 0.11.0 の least_duration |                     299.466 秒 |
| pytest-split の duration_based_chunks                                              |                     399.328 秒 |

学習時点の重みでは CI Pacer の再計算が2回とも [OR-Tools](https://developers.google.com/optimization) CP-SAT の最適値と一致しました。次の回では binpacking と least_duration が中央値で0.080秒速く、実際の待ち時間は学習値だけでは決まりません。自動再配分が常に有利とはいえません。

```sh
uv run --no-project scripts/compare-current.py
uv run --no-project scripts/robust-split.py --current
```

## 追加で試し、標準設定に採用しなかった変更

- [OR-Tools の複数回の所要時間を使う探索](../scripts/robust-split.py) で結合試験の移動を2ファイルまでに制限しました。同じ64件で [元の配分](https://github.com/rintify/ci-pacer/actions/runs/52648532538) の465秒に対し、[候補](https://github.com/rintify/ci-pacer/actions/runs/52648528501) は489秒、2台の合計は896秒から919秒に増えました。
- [Docker Buildx Bake](https://docs.docker.com/build/bake/) でパッケージの取得中にアプリイメージを先行ビルドしました。5ジョブの待ち時間は [482秒](https://github.com/rintify/ci-pacer/actions/runs/52648532538) から [462秒](https://github.com/rintify/ci-pacer/actions/runs/52648536227)、順番を逆にした2組目は [610秒](https://github.com/rintify/ci-pacer/actions/runs/52649825658) から [579秒](https://github.com/rintify/ci-pacer/actions/runs/52649821951) でした。合計はそれぞれ2,294秒から2,162秒、2,320秒から2,275秒です。全10ジョブで先行ビルドが完了し、最長ジョブ自体は481秒から462秒、609秒から579秒に短縮しました。2組とも待ち時間の短縮が10%に届かなかったため、実験用オプションとして残しました。
