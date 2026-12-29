# 差分の影響を小さく調べる

この機能は最初に**全件実行と照合**します。変更されたファイルと検査の関連を、宣言された入力または過去に読み込んだファイルから求めます。自動配分単体で使うときは設定不要です。

## 1. 比較元を用意する

- 同じOS・依存・実行方法で全件成功した祖先の完全なコミットSHAを `BASE` に指定します。CI Pacerは祖先関係を検証します。成功実績と記録の出所はCI側で確認してください。
- `actions/checkout` で `fetch-depth: 0` を設定します。作業ディレクトリはGitのルートにし、変更・未追跡ファイルを残しません。生成物は無視するかリポジトリ外に置きます。
- 比較元が見つからない、作業中の変更がある、差分なし、未知のファイル、依存定義などの全体入力、検査一覧が不一致の場合は全件に広げます。改名は削除と追加の両方を確認します。
- テスト一覧は**今の版**から独立に列挙します。過去に観測されたIDをそのまま検査一覧にしてはいけません。

GitHubでは `--base "$BASE"` の代わりに `--auto ci.yml --repo owner/repo` が使えます。指定のワークフローでmainへの成功したpushを新しい順に最大10回調べ、同じリポジトリかつ手元のHEADの祖先であるコミットを探します。`--branch` で信頼するブランチを固定できます。GitHub Actions内では `--repo` の既定は `GITHUB_REPOSITORY` です。選ばれたSHAと実行IDが `base` と `baseRun` に残ります。参照元のワークフローが必要な検査を全て走らせていることは事前に確認します。履歴が読めないときも検査は全件に広げます。

## 2A. 実行記録から学習する

比較元の全件検査で一度、Node.jsなら次のように記録します。`.ci-pacer/` は先に `.gitignore` へ入れます。

```sh
node tools/ci-pacer.mjs plan --glob 'test/*.test.mjs' --shards 1 --out .ci-pacer/plan.json
node tools/ci-pacer.mjs run --glob 'test/*.test.mjs' --plan .ci-pacer/plan.json --lane 1 --each --trace node --map .ci-pacer/base.json --record .ci-pacer/times.json -- node --test
```

`--trace node` は各コマンドの `NODE_V8_COVERAGE` から作業ツリー内のスクリプトを記録します。実行ファイルの一覧だけを保存し、生のカバレッジは一時ディレクトリから削除します。実行が失敗した場合は新しい結果を出力しません。

ほかの言語には `--trace lcov` を使えます。コマンドの最後にIDが1つ渡るので、ラッパーからその検査だけを計測し、**その項目専用の** `CI_PACER_LCOV` で指定されたファイルにLCOVを出力します。`SF:` はGitルートからの相対パスか同じマシン上の絶対パスです。ヒット数ゼロを含め、報告されたソースを安全側に含めます。複数台の場合はファイル名を分け、比較時に `--map` を台数分繰り返します。

新しいコミットで信頼できる比較元の記録を復元し、候補一覧を出します。

```sh
node tools/ci-pacer.mjs impact --glob 'test/*.test.mjs' --base "$BASE" --map .ci-pacer/base.json --write-input .ci-pacer/run.json
```

SHA違い、欠けた担当、重複、読めない記録があれば全件です。動的記録はファイル単位です。未実行分岐、別プロセスのサーバー、コンテナ、ネットワーク、設定、動的ロード、ソースマップ越しの依存は完全には追跡できません。記録にない変更で全件に戻っても、別のテストだけ記録が部分的に欠けた場合までは検知できません。モデルの限界が問題になる用途では選択を助言に留めます。

## 2B. 依存関係を明示する

`--map` の代わりに `--config ci-inputs.json` を使います。テストIDは任意です。以下の例なら現在の検査一覧 `ids.json` は `["api","ui","docs","policy"]` です。

```json
{
  "version": 1,
  "global": ["infra/", "shared/"],
  "tasks": {
    "api": { "inputs": ["server/", "tests/api/"] },
    "ui": { "inputs": ["client/", "tests/ui/"], "dependsOn": ["api"] },
    "docs": { "inputs": ["docs/"] },
    "policy": { "inputs": [], "always": true }
  }
}
```

ディレクトリは末尾を `/` にし、ファイル名は完全一致です。パターンは使いません。`server/` の変更には `api` とその利用先の `ui` と毎回の `policy` が選ばれます。未知の規則・依存先・循環はエラーになります。ここでの依存は影響の伝播用です。ビルド順序は既存のTurbo、Nx、Makeなどに委ねます。

## 3. 検査漏れを測る

```sh
node tools/ci-pacer.mjs impact --input ids.json --base "$BASE" --config ci-inputs.json --failed failures.json --write-input .ci-pacer/run.json
```

- `selected` と `skipped` は候補、`reasons` は選択理由です。通常は `--write-input` に**全ID**を書きます。
- `--failed` に全件検査で失敗したIDのJSON配列を渡すか、`--junit file.xml --key file` を使います。省略候補の失敗があれば `missed` に列挙し、終了コード2で失敗します。未知の失敗IDもエラーです。
- 信頼できる範囲だけ `--enforce` を付けると、`--write-input` に選択分を書きます。見逃しを検出した場合は全件に戻します。`plan` と各 `run` にはこの同じファイルを渡してください。
- スキップで発生する偽陰性を避けるため、記録を更新する全件実行と配布前の全件ゲートを維持します。認可やリリース条件を省略する用途には使いません。
