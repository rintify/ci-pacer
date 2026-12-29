# 実測から次回の分割を自動で決める

既存の配分と候補を、それぞれ同じコード・台数・ランナー構成で一度ずつ実行できるときに使います。比較のために勝手にジョブを追加することはありません。実験で得た出力を集めれば、`evaluate --write-plan` が次に使う計画を選びます。

## 1. 計画を用意する

例は4つのpytestファイルを2台で実行する構成です。`groups.json` に現在の担当を記録します。以前の `plan` の出力も使えます。

```json
[["tests/test_case1.py", "tests/test_case2.py", "tests/test_case3.py"], ["tests/test_case4.py"]]
```

履歴がない場合、`--baseline` で今の配分を維持したまま実行可能な計画を作れます。

```sh
node tools/ci-pacer.mjs plan --glob 'tests/test_*.py' --baseline groups.json --out before.json
```

## 2. 既存の配分を計測する

最初の2コマンドは同じ実験で別々の台に割り当て、**同時に**動かします。`--trial-id` はこの実験に共通の一意な値です。各台は空の出力先に書き、成功した担当の記録をartifactなどで集めます。

```sh
node tools/ci-pacer.mjs run --glob 'tests/test_*.py' --plan before.json --lane 1 --each --record time1.json --trial-id control-001 --receipt a1.json -- python -m pytest -q
node tools/ci-pacer.mjs run --glob 'tests/test_*.py' --plan before.json --lane 2 --each --record time2.json --trial-id control-001 --receipt a2.json -- python -m pytest -q
```

両方が成功したら、測った時間から候補を作ります。`decision.adopted` が `false` なら推定差が小さいため、元の計画を維持して比較を終えられます。

```sh
node tools/ci-pacer.mjs plan --glob 'tests/test_*.py' --baseline before.json --times time1.json --times time2.json --out candidate.json
```

## 3. 候補を同じ台数で実行する

こちらも2台で同時に実行します。実験名だけ別の共通の値にします。

```sh
node tools/ci-pacer.mjs run --glob 'tests/test_*.py' --plan candidate.json --lane 1 --each --trial-id trial-002 --receipt b1.json -- python -m pytest -q
node tools/ci-pacer.mjs run --glob 'tests/test_*.py' --plan candidate.json --lane 2 --each --trial-id trial-002 --receipt b2.json -- python -m pytest -q
```

## 4. 自動判定して計画を出力する

```sh
node tools/ci-pacer.mjs evaluate --glob 'tests/test_*.py' --before a1.json --before a2.json --after b1.json --after b2.json --out result.json --write-plan next.json
node tools/ci-pacer.mjs verify --glob 'tests/test_*.py' --plan next.json
```

- 全担当と全IDがそろい、重複・混在がないことを両側で検査します。成果物の順番は問いません。ワーカー数、OS、アーキテクチャ、利用可能な並列数、Nodeのメジャー版、コマンドの引数が一致する必要があります。
- 全担当の開始から完了までと最長の担当がともに既定で10%以上短くなり、合計時間も増えなければ候補を選びます。`--min-gain-percent` で調整できます。条件未達の場合は元の計画を `next.json` に出力します。検査失敗や記録不整合でコマンドが失敗したときは成果物を使わず、CIも失敗させてください。
- `next.json` は次の `run --plan` でそのまま利用できます。対象の一覧が変わると実行前に検査が止まるので、最新の一覧で計画を作り直します。今の時間で採用判断を見直す場合は `plan --baseline before.json --evidence result.json --times …` を使います。

## 計測する範囲

`--each` は1つのIDごとに1つの子プロセスを実行します。比較対象はそれらの開始から終了までです。各台の時計は同期している必要があります。チェックアウト・依存導入などの前処理や実行後の集計は含みません。ホストやキャッシュの違い、コードの一致、個別コマンド内部のテスト件数までは判定しません。コマンドが検査の失敗を必ず非ゼロの終了コードで返すことを確認してください。

記録は署名付き証明ではありません。各回の成功した信頼できるジョブからだけ取得します。生ログ、ファイル名、コマンド、引数の平文は記録しません。ハッシュ値から短い名前などを推測できることがあるため、IDや引数に秘密情報を含めないでください。
