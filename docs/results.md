# 同じ139件で導入前後を比較する

[CASruDiscordArchive 8349e59](https://github.com/CASru-IT/CASruDiscordArchive/tree/8349e59fcbafa92580d5db5a8386c5699778ff30) を固定し、[公開ワークフロー](../.github/workflows/benchmark.yml) で4組を実行しました。UI 75件を3台、結合64件を2台に割り当て、コンテナ内のカバレッジ収集を有効にしました。検査ごとにファイル名、テストIDと件数を照合しました。UI の各ジョブは1ワーカー、結合は各2ワーカーです。

## 実測

単位は秒です。「待ち時間」は5ジョブの最初の開始から最後の完了まで、「合計」は5台のジョブ時間の和です。GitHub の課金時間、PR 作成からマージまでの時間、前後の計画や集約の時間は含みません。各組では CI Pacer 側のコミットも同じです。A は v1.8.0、B・C は v1.9.0 の開発版、D は [v1.10.0 と同じコミット](https://github.com/rintify/ci-pacer/commit/1abbe7ad1e65128e1b3c6c276d5ff2981158613c) を使いました。

| 組                          |                                                    導入前の待ち時間 |                                                    導入後の待ち時間 | 導入前の合計 | 導入後の合計 |
| --------------------------- | ------------------------------------------------------------------: | ------------------------------------------------------------------: | -----------: | -----------: |
| A                           | [677](https://github.com/rintify/ci-pacer/actions/runs/52641855226) | [526](https://github.com/rintify/ci-pacer/actions/runs/52641859515) |        2,421 |        2,374 |
| B                           | [611](https://github.com/rintify/ci-pacer/actions/runs/52644431083) | [480](https://github.com/rintify/ci-pacer/actions/runs/52644427614) |        2,154 |        2,213 |
| C                           | [639](https://github.com/rintify/ci-pacer/actions/runs/52646099893) | [640](https://github.com/rintify/ci-pacer/actions/runs/52646103696) |        2,214 |        2,380 |
| D                           | [835](https://github.com/rintify/ci-pacer/actions/runs/52658862118) | [586](https://github.com/rintify/ci-pacer/actions/runs/52658858940) |        2,737 |        2,363 |
| 待ち時間の中央値と4組の累計 |                                                             **658** |                                                             **556** |    **9,526** |    **9,330** |

- 待ち時間の中央値は **15.5%短縮**、合計ジョブ時間は **2.1%減少** しました。C は1秒遅く、B・C は合計が増えました。D だけでは待ち時間が249秒（29.8%）、合計が374秒（13.7%）減りました。D の導入前はほかの3組より長く、1組の短縮幅だけで普段の効果は判断できません。
- UI のみでは待ち時間の中央値が657.5秒から478秒へ27.3%短くなり、合計は6,006秒から5,467秒になりました。配分を変えた2ジョブの52件では、合計が4,141秒から3,734秒になりました。
- 配分を変えていない結合テストでも、合計は3,520秒から3,863秒へ9.7%増えました。同じ検査でもランナーの負荷や起動時間にはばらつきがあります。[初期の測定](casru.md) は異なるアプリの版です。

D の初回はタグから起動したため、アプリのブランチ用カバレッジが記録されませんでした。[導入前](https://github.com/rintify/ci-pacer/actions/runs/52658127043) と [導入後](https://github.com/rintify/ci-pacer/actions/runs/52658124123) を中止して集計から除外し、同じコミットの main で両方取り直しました。ベンチマークでは、以後どこから起動しても対象の検査プロセス内でブランチへの push を再現します。アプリ本番の条件は変えていません。

[集計前のジョブ別データ](../examples/casru/current-runs.json) にはテスト集合のハッシュ、実行ID、時刻、テスト別ファイルの時間を収録しています。下の最初のコマンドは保存データの整合性を検査します。2行目はログが取得可能な期間に GitHub CLI から再取得する方法です。

```sh
node scripts/current-benchmark.mjs
node scripts/current-benchmark.mjs --collect > current-runs.json
```

新しい組を追加で調べるには `node scripts/current-benchmark.mjs --append <導入前の実行ID> <導入後の実行ID>` を使えます。保存分の整合性を検査し、指定した2件だけを取得して全組を標準出力に返します。重複した実行IDは集計しません。

## OSSとの比較

対象は配分を変更した UI の13ファイルです。直前までに完了した導入前の実行だけから重みを推定して分割し、次の回の各ファイルの時間を足して2台の遅い側を求めます。AからB、A・BからC、A・B・CからDを予測する3回です。起動コストと同時実行時の負荷変化を含まないオフライン試算です。

| 方法                                                                               | 次回の遅い側の所要時間の中央値 |
| ---------------------------------------------------------------------------------- | -----------------------------: |
| 導入前の固定配分                                                                   |                     491.822 秒 |
| 導入した配分                                                                       |                     308.330 秒 |
| CI Pacer で毎回再計算                                                              |                     297.530 秒 |
| [binpacking](https://github.com/benmaier/binpacking) 2.0.1                         |                     298.530 秒 |
| [pytest-split](https://github.com/jerry-git/pytest-split) 0.11.0 の least_duration |                     298.530 秒 |
| pytest-split の duration_based_chunks                                              |                     396.342 秒 |

学習時点の重みでは CI Pacer の再計算が3回とも [OR-Tools](https://developers.google.com/optimization) CP-SAT の最適値と一致しました。次回の所要時間の中央値では CI Pacer の再計算が binpacking と least_duration より1.000秒速くなりました。一方、1回ずつ比較すると3回中2回はこの2つの OSS が速く、実際に導入した固定配分の中央値も両者より9.800秒長くなりました。この比較から、どの構成でも CI Pacer が最速とはいえません。

```sh
uv run --no-project scripts/compare-current.py
uv run --no-project scripts/robust-split.py --current
```

## 追加で試し、標準設定に採用しなかった変更

- [OR-Tools の複数回の所要時間を使う探索](../scripts/robust-split.py) で結合試験の移動を2ファイルまでに制限しました。同じ64件で [元の配分](https://github.com/rintify/ci-pacer/actions/runs/52648532538) の465秒に対し、[候補](https://github.com/rintify/ci-pacer/actions/runs/52648528501) は489秒、2台の合計は896秒から919秒に増えました。
- [Docker Buildx Bake](https://docs.docker.com/build/bake/) でパッケージの取得中にアプリイメージを先行ビルドしました。5ジョブの待ち時間は [482秒](https://github.com/rintify/ci-pacer/actions/runs/52648532538) から [462秒](https://github.com/rintify/ci-pacer/actions/runs/52648536227)、順番を逆にした2組目は [610秒](https://github.com/rintify/ci-pacer/actions/runs/52649825658) から [579秒](https://github.com/rintify/ci-pacer/actions/runs/52649821951) でした。合計はそれぞれ2,294秒から2,162秒、2,320秒から2,275秒です。全10ジョブで先行ビルドが完了し、最長ジョブ自体は481秒から462秒、609秒から579秒に短縮しました。2組とも待ち時間の短縮が10%に届かなかったため、実験用オプションとして残しました。
