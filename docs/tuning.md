# 待ち時間を減らす設定

## 配分を試し、採否まで決める

独立した検査を別プロセスで実行できるときは、まずローカルで `tune` を使えます。次の例は既存の担当を `groups.json` に指定し、同じテスト全件を使って比較します。

```sh
node tools/ci-pacer.mjs tune --glob 'tests/test_*.py' --baseline groups.json --rounds 2 --record .ci-pacer/times.json --out .ci-pacer/next.json -- python -m pytest -q
```

1. 1台の中で2〜8担当を並列実行します。各担当内は1項目ずつ順番に起動します。既存の担当がなければ `--baseline` の代わりに `--shards 2` などを使います。初期配分は同じ重みで組みます。
2. 実測した所要時間から再配分を試算し、最長担当の推定短縮率が既定の10%に届かない場合は初回だけで完了します。
3. 見込みがあれば候補を実行します。`--rounds` は1〜5で、既定は1です。2以上なら実行順を「元、候補、候補、元」と交互に入れ替えます。1組でも待ち時間と最長担当の短縮が不十分、または合計時間が増えると残りの比較を止め、元の配分を選びます。失敗時は非ゼロで終了し、新たな計画は保存しません。
4. 計測の中央値でも効果が見込める場合にだけ、検証済みの候補を採用します。`decision` は採否、`calibration.runs` は全件を実行した回数、`calibration.rounds` は各比較の結果です。`--record` を指定すると検査別の時間も残せます。

このコマンドはローカルの比較用です。最大で全件を `2 × rounds` 回実行するため、毎回のPRや本番への反映コマンドには使いません。キャッシュ、同時起動、外部サービス、ワーカー構成による差は[実際のCIでの比較](evaluate.md)で確認できます。

## 修正結果を早く知る

単体CLIを `tools/ci-pacer.mjs` に置き、`.ci-pacer/` をGitの対象外にします。最初はこれだけで使えます。

```sh
node tools/ci-pacer.mjs local --glob 'test/*.test.mjs' --jobs 2 --record .ci-pacer/times.json -- node --test
```

`local` は1項目ずつ実行します。`--record` の隣に `times.json.failed.json` があれば、その失敗IDを一番先に試します。成功時は通常どおり残りも実行し、全件完走してから失敗記録を空にします。新しい失敗時は計測値を保存せず、実行中の検査を待って失敗IDを記録します。同じ記録ファイルへの同時書き込みは避けます。

変更に関係するファイルを先に調べるには、クリーンな基準コミットで実行記録を作ります。ソースを変更した後は2行目だけを繰り返します。

```sh
node tools/ci-pacer.mjs local --glob 'test/*.test.mjs' --jobs 2 --record .ci-pacer/times.json --trace node --map .ci-pacer/base.json -- node --test
node tools/ci-pacer.mjs local --glob 'test/*.test.mjs' --jobs 2 --record .ci-pacer/times.json --focus .ci-pacer/base.json -- node --test
```

`--focus` は複数指定できます。IDのJSON配列、影響判定のJSON、失敗一覧、JUnit XMLの失敗（`--key file|classname|name`）、NodeまたはLCOVの実行記録を読めます。記録から優先度を決める際は、祖先コミットとの差分に未コミットの変更と未追跡ファイルも含めます。記録にないIDが新しく現れても検査対象に残ります。優先順位は前回の失敗、指定した優先対象、その他の順です。各グループの中では計測に基づく順序を保ちます。

`plan --focus` は各担当内の配列だけを並べ替えます。ファイルをまとめて渡すランナーが独自に順序を変えるときは効果がありません。検査の省略を検討するときは、クリーンなコミットで[影響判定](impact.md)を使います。

### 失敗が分かるまでのローカル実験

CI Pacerの初期版 `2f29e1c` のコピーでJUnitの時間変換に意図的な不具合を加え、テストファイル10個を1プロセスずつ実行しました。Windowsで各3回、ツールの起動から同じ `test/junit.test.mjs` の失敗を返すまでを計測しています。

| 順序                   | 各回の実測値（ミリ秒） | 中央値 |
| ---------------------- | ---------------------- | -----: |
| 計測時間の長い順       | 3636、3504、3518       |   3518 |
| 実行記録と変更から優先 | 301、296、295          |    296 |
| 前回の失敗を優先       | 169、166、171          |    169 |

全9回とも終了コードは1でした。この実験では壊した検査が元の順序では後方にあり、優先実行の効果が大きく出ています。全件成功時には同じ検査を全て実行します。

## いまの分割を変えるべきか

`groups.json` に現在の担当ごとのID配列を入れます。過去の `plan` が出したJSONも使えます。入力一覧は別に今の版から作ります。

```json
[["ui", "search"], ["db", "api"], ["unit", "lint"]]
```

```sh
node tools/ci-pacer.mjs plan --input ids.json --baseline groups.json --times times.json --startup-ms 30000 --min-gain-percent 10 --out next.json
```

- 前回の推定値は使い回さず、元の配分と新しい配分を同じ計測値で計算します。各台の起動時間を足し、最長ジョブの予測がしきい値以上改善し、かつ短くなる場合にだけ変更します。`decision.adopted` と `decision.reason` に理由が残ります。
- 未計測IDがあれば配分を維持します。対象漏れや重複など、元の配分自体が現行一覧と矛盾する場合は実行を止めます。新しい対象一覧だけで組み直すときは `--baseline` を外します。
- 外部から手動で与える時間は同じランナーと並列設定での値を用意します。`--solo` を併用する場合は元の担当にも専用の枠が必要です。
- `--baseline` は台数を固定します。`--target-ms` や `--slack-percent` と同時には使いません。

### 実測済みの分割だけを採用する

GitHub ActionsでPlaywrightのlistレポーターを使っている場合、`compare` で同じテストが成功した2回を比較できます。下の例では担当名が `validate (ui-1/2)` と `validate (ui-2/2)` で、`ids.json` にログと同じ相対ファイル名を指定しています。

```sh
node tools/ci-pacer.mjs compare --repo owner/repo --before 100 --after 101 --job validate --suite ui-1/2 --suite ui-2/2 --out comparison.json
node tools/ci-pacer.mjs plan --input ids.json --baseline groups.json --times times.json --evidence comparison.json --workers 1 --out next.json
```

`--workers` は1台の中のプロセス数です。`--evidence` は複数指定できます。GitHub Actionでは `evidence` に1行1ファイルを渡します。信頼できる同じコード・環境の実験を指定してください。テストIDや実行条件が異なる場合の因果関係までは判定できません。

- 最初の開始から最後の完了までの時間と、最長ジョブの時間が**両方とも**既定で10%以上短縮し、ジョブ時間の合計が増えていないことを確認します。`--min-gain-percent` は予測と実測の両方に適用します。
- 現在のファイル一覧、元の担当ごとの内訳、台数、台内の並列数を照合します。`--solo` の専用担当を全て除いて比較することもできます。ファイルのハッシュから元のIDに戻し、重複・欠落をもう一度確認します。
- 測定した割り当てを最新の重みで再計算します。採用条件を下回った場合、対応する記録がない場合、実測同士が矛盾する場合は元を維持します。壊れた記録や不正な割り当てはエラーにします。
- 実行間のテストID一致を検査できるのは比較した2回です。以後はファイル単位で照合するため、同じファイル内でテストの内容や数が変わることがあります。ファイル内の全テストを通常どおり実行します。

## ランナー台数を調整する

```sh
node tools/ci-pacer.mjs plan --input ids.json --times times.json --shards 8 --startup-ms 30000 --slack-percent 5 --out next.json
```

最大台数での最長時間を予測し、その105%以内に収まる少ない台数を探索します。すべてのIDが計測済みのときだけ有効です。`capacity.savedStartupMs` は減った台数分の起動時間の合計です。ジョブの待ち時間、ランナー間の性能差、課金の分単位の丸めは含みません。待ち時間そのものに上限を設ける場合は `--slack-percent` の代わりに `--target-ms` を使います。

## ランナーの負荷を分けて見る

```sh
node tools/ci-pacer.mjs profile --interval-ms 2000 --path . --out runner.json -- node --test
```

子コマンドの終了コードと標準出力・エラーを引き継ぎます。レポートにはコマンドの引数、ログ、環境変数を保存しません。CPU稼働率は開始から終了までのOS全体の平均、空きメモリと指定したファイルシステムの利用可能領域は定期測定の最小値です。ディスクの使用率は全ブロック数から一般ユーザーが利用できるブロック数を差し引いています。短いピークは見逃すことがあります。コンテナ内で見える値はホストの値やcgroupの上限と異なる場合があります。
