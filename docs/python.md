# Pythonでテストごとの実行記録を使う

検証した組み合わせはPython 3.10.11、pytest 9.2.0、coverage.py 7.16.2です。仮想環境に `pytest` と `coverage` を入れた上で、[ラッパー](../examples/pytest_lcov.py)とビルドした `ci-pacer.mjs` を対象リポジトリの `tools/` に置きます。Windowsでも `python` が仮想環境の実行ファイルを指すようにしておきます。

## 既存JUnit XMLを時間配分に使う

```sh
python -m pytest -o junit_family=xunit1 --junitxml=.ci-pacer/tests.xml
node tools/ci-pacer.mjs learn --junit .ci-pacer/tests.xml --key file --out .ci-pacer/times.json
node tools/ci-pacer.mjs plan --glob 'tests/**/test_*.py' --times .ci-pacer/times.json --shards 3 --out .ci-pacer/plan.json
```

ファイルのパスを取得するため、ここでは `junit_family=xunit1` を指定しています。短いテストを1ファイルずつ別プロセスにするとpytest自体の起動が支配的になるため、通常は同じ担当のファイルをまとめて起動します。

```sh
node tools/ci-pacer.mjs run --glob 'tests/**/test_*.py' --plan .ci-pacer/plan.json --lane 1 -- python -m pytest -q
```

上記は1台目の例です。残りの担当も同じ計画を使って実行してください。

## カバレッジを学習する

`.ci-pacer/`、`.venv/`、`__pycache__/` などは事前にGitの対象外にします。基準にするクリーンなコミットで実行してください。ラッパーの `data_file=None` により複数の測定プロセスが同じカバレッジDBへ書き込むことを避けています。独立していないテストには `--jobs 1` を指定します。

```sh
node tools/ci-pacer.mjs local --glob 'tests/**/test_*.py' --jobs 2 --trace lcov --map .ci-pacer/base.json --record .ci-pacer/times.json -- python tools/pytest_lcov.py
```

新しい版で全件を実行し、失敗したテストが省略候補に含まれないかを確認します。`BASE` は記録を取得したコミットの完全なSHAです。シェルやCIで最初のテストが失敗しても次を実行できるようにし、テスト自体の終了結果を保持してください。

```sh
python -m pytest -q -o junit_family=xunit1 --junitxml=.ci-pacer/full.xml
node tools/ci-pacer.mjs impact --glob 'tests/**/test_*.py' --base "$BASE" --map .ci-pacer/base.json --junit .ci-pacer/full.xml
```

計測開始前にimportされたコード、別プロセス、データファイル、C拡張の内部などは把握できない場合があります。[影響判定の制約](impact.md)も確認してください。
