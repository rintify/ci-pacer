# 既存テストの並列化

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.8.0/ci-pacer.tgz setup --parallel 2
```

既存の検査を同じジョブの中で並列化する。フレームワークが対象テストを収集し、元の終了コードがそのままCIへ伝わる。ジョブ名、必須チェック、他のコマンドは維持する。2〜16の整数を指定できる。共有DB、ポート、ファイルを占有する試験では並列実行の可否を先に確かめる。`--dry-run` は変更予定のファイルとコマンドを表示する。`detect` は候補を `parallel` に表示する。オプションなしの `setup` では[対応するコマンド](engines.md)を2ワーカーで実行する。その他のネイティブ並列指定は `--parallel` で有効にする。

## 実測で選ぶ

```sh
npx --yes https://github.com/rintify/ci-pacer/releases/download/v1.8.0/ci-pacer.tgz setup --parallel 2 --benchmark-tests
```

**信頼でき、繰り返し実行できるプロジェクト専用。** この指定では導入前に、検出したpytestとCTestをローカルでコマンドごとに最大4回実行する。依存パッケージとビルド済みのテストが必要。CIの環境変数やサービスは再現しない。テストが生成するデータや外部への作用も通常実行と同じ。計測専用のJUnitファイルは一時領域に作成する。ローカルでの測定値はCIでの時間を保証しない。

元の実行、候補、候補、元の実行の順に測る。すべて成功し、クラス名とテスト名の組み合わせが重複件数まで一致し、候補の遅い方が元の速い方より10%以上短ければ採用する。失敗、スキップ、計測できない形式、未対応の実行系は変更しない。結果は `trials`、適用した設定は `accelerated` に出力する。試行失敗は元の検査を維持するための情報であり、導入コマンドの成功はテスト合格の証明にはならない。

## 認識範囲

GitHub Actions、GitLab、CircleCI、Buildkite、Bitbucket Pipelines、Azure Pipelines、Travis、CodeBuild、Drone、Woodpecker、Gitea、Forgejoの定型YAMLが対象。複合シェルやテンプレート、明示的なワーカー指定は変えない。CI用の追加パッケージを勝手にインストールしない。導入済みの構成は同じコマンドで更新できる。`node .cipacer/run.cjs uninstall` で解除できる。管理された行が移動・編集されたときは自動で上書きせずに停止する。実行エンジンの自動更新は編集済みYAMLの書き換えを行わない。

| 実行系                                                                          | 対象例と制約                                                                                      |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [pytest-xdist](https://pytest-xdist.readthedocs.io/en/stable/distribution.html) | `pytest -q` など。xdist は必要に応じて自動取得する。`loadfile` で同じファイル内のテストをまとめる |
| [Django](https://docs.djangoproject.com/en/5.2/ref/django-admin/)               | `python manage.py test`。DBの分離と追加接続が必要                                                 |
| [CTest](https://cmake.org/cmake/help/latest/manual/ctest.1.html)                | `ctest --test-dir build --output-on-failure` など。計測モードではJUnit出力対応版が必要            |
| [CMake](https://cmake.org/cmake/help/latest/manual/cmake.1.html)                | `cmake --build build`。Unix Makefilesの明示を確認した場合。Ninjaの暗黙の並列数を制限しない        |
| [Gradle](https://docs.gradle.org/current/userguide/command_line_interface.html) | `./gradlew test` など。プロジェクト間並列とワーカー上限を設定                                     |
| [Maven](https://maven.apache.org/ref/3.9.9/maven-embedder/cli.html)             | `mvn -B verify` など。並列ビルド対応のプラグインが必要                                            |
| Swift                                                                           | `swift test`。並列実行可能なテスト向け                                                            |
| Bats                                                                            | `bats tests` など。事前のGNU Parallel導入を認識した場合                                           |

## 比較の再現

[検証スクリプト](../scripts/solver-check.py) は固定シードで生成した32組の整数コストを2〜8台に配分する。[OR-Tools](https://developers.google.com/optimization/scheduling/job_shop) のCP-SATが最適性を証明できない場合は比較を停止する。仕事の所要時間が既知、同速の実行機、独立した処理を仮定する。CI Pacerは2台34件まで厳密探索、3〜8台32件まで探索量に上限を設けた改善を行う。後者に一般の最適性保証はない。

```sh
python -m pip install ortools==9.15.6755 binpacking==2.0.1 pytest-split==0.11.0
node --version
python scripts/solver-check.py
```

今回の32組で最適値に一致した回数はCI Pacerが32、binpackingが4、pytest-splitのleast_durationが4、duration_based_chunksが0。実際のPRでは実行前に所要時間が確定しない。[過去9件のPRの推計](migration.md)ではleast_durationの方が約3秒速い。

[実行確認](../scripts/native-check.mjs) は使い捨てのプロジェクトを生成する。Python環境にpytest、pytest-xdist、Django、CMake、Ninjaを用意して `npm run bundle` の後に `node scripts/native-check.mjs` を実行する。短時間の待機を含む動作確認用の試験であり、実アプリの速度改善率は測定しない。
