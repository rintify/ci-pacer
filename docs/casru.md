# CASruDiscordArchiveでの導入と検証

## 何が変わるか

既存の `plan` が選んだ範囲を維持し、UIか結合試験の範囲が `all` のとき、そのプロジェクトの分割だけを入れ替えます。UIは3台、結合試験は2台のままです。シナリオをファイル内で分割しないため、同じfeatureの準備・記録が複数台に分かれません。明示的な対象リスト、資料限定、独立ファイルの直接検査、同一内容の再利用、通常検査、分離検査、合否ゲート、配布条件は変更しません。

- 最初の計画ジョブだけが現在のfeatureを列挙し、全ランナーへ同じフィルターを渡します。
- 過去の成功したmainの実行が読めるときは、計測できたファイルの重みを更新します。取得の時間上限は8秒です。記録がないときは同梱の時間を使い、新規ファイルには既知の中央値を使います。
- 一覧と異なる新規specは最後の担当が引き受けます。安全に組み立てられないパスや担当数不足では元の配分に戻ります。渡された計画から担当が欠けていれば失敗させます。
- APIトークンの追加や非公開リポジトリへのCIからのアクセスは不要です。外部サービスに計測データを送らず、公開アプリ自身のGitHub Actionsログを読みます。

## ローカル導入

`ci-pacer` のルートで対象の作業ブランチを別途用意し、まず互換性だけ検査します。

```sh
node examples/casru/install.mjs ../CASruDiscordArchive
node examples/casru/install.mjs ../CASruDiscordArchive --apply
git -C ../CASruDiscordArchive status --short
git -C ../CASruDiscordArchive diff -- tools/ci.ts .github/workflows/pr.yml
```

`--apply` だけが書き込みます。新規ファイルは `.github/ci-pacer/` 以下に置きます。GitHub APIへの書き込み、ブランチ作成、コミット、pushはありません。既に導入済み、または元のコードが想定と異なる場合は上書きしません。変更は独立したコミットにまとめるとそのコミットをrevertして元の配分に戻せます。PR作成時は対象プロジェクトの検査・レビュー手順に従ってください。

## 検証範囲

[検証ワークフロー](../.github/workflows/benchmark.yml)は手動起動専用で、一時的なチェックアウトへ導入します。明示的な実行がない限り重いアプリ検証は起動しません。

| モード | 内容 |
| --- | --- |
| `list` | [#273統合後のcb46c05](https://github.com/CASru-IT/CASruDiscordArchive/commit/cb46c05985eaaafda50b7a5e90c61d22d00a272b)で、全件と分割後をPlaywrightのテストIDで照合し、`pnpm check:base` と `pnpm test:bdd` を実行 |
| `baseline` | [8333063](https://github.com/CASru-IT/CASruDiscordArchive/commit/8333063e4df85831270563ed3f568afb6459b2e5)の元の固定フィルターで実行 |
| `balanced` | 同じ8333063に、過去5回から学習した同梱の重みを使うフィルターを適用 |

[導入後の互換性検証](https://github.com/rintify/ci-pacer/actions/runs/52572755850)で、UI 73件は26・25・22件、結合63件は26・37件に分かれました。IDの重複・欠落は0件です。ツール試験167件とドメイン・APIのBDD 327件を含む通常検査も成功しました。

### 過去ログの再計算

`npm run replay` で[集計済みデータ](../examples/casru/samples.json)から再計算できます。2026年12月29日の成功した全件実行11回、対象55ジョブです。最初の5回を初期学習とし、それ以降の各回で過去5回しか配分に使いません。評価時にその回の実績を新しい割り当てに足し直します。実際の各ジョブからファイルの推定作業時間を引いた残りはその台に残します。通常検査と分離検査も最長時間の候補に含めます。

- 6回中5回で改善の推計。各回の推定短縮率の中央値は22.0%です。
- [52551403428](https://github.com/CASru-IT/CASruDiscordArchive/actions/runs/52551403428)は逆に19.5%悪化する推計です。ブラウザー準備だけで約10分かかった台があり、テストの配分だけではこうした遅延を解消できません。
- ランナー待機、再試行、環境の再利用、OpenSearchの初回起動、テスト間の干渉などは正確には予測できません。これらの数値は実測の短縮率ではありません。

### 同じ版での比較

[固定配分](https://github.com/rintify/ci-pacer/actions/runs/52571942012)と[時間配分](https://github.com/rintify/ci-pacer/actions/runs/52571298118)を非公開リポジトリのGitHubホストランナーで実行しました。この比較はUIと結合の5台が対象で、アプリのPR全体の時間とは区別します。元の公開CIでは結合試験に2ワーカーを使用していましたが、非公開リポジトリの比較では1ワーカーでした。環境の異なる数値を直接引き算しません。

```sh
node bin/pacer.mjs compare --repo rintify/ci-pacer --before 52571942012 --after 52571298118 --job replay
```

両方のログがGitHubに残っている期間は上記で再集計できます。比較対象のジョブが全て成功し、同じPlaywrightプロジェクト・ファイル・行番号・テスト名の組が重複なく一致することを必須にしています。`spanMs` は5台の最初の開始から最後の完了まで、`peakMs` は最長ジョブ、`totalMs` は5台の所要時間の合計です。
