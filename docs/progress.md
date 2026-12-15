# 進捗(セッション間の引き継ぎ)

セッションの終わりにClaudeが更新し、次のセッションの最初に読む。

## 現在
- 現在のステップ: 0(撮影と環境確認)の実装は完了。残りは「GitHub 公開リポジトリの作成と初回 push(利用者の承認待ち)」と「利用者の動画撮影・fps確認」
- 次のステップの推奨モデル: opus(ステップ1)

## 終わった作業
- 要件定義・設計書の確定(docs/requirements.md)
- 設計書・進捗ファイルを docs/ に移動し、docs/decisions.md を作成(2026-12-16)
- 事前確認(2026-12-16): リポジトリ名 baseball-form-analyzer、LICENSE 著作権者 kyou-tan、Python は venv。詳細は decisions.md
- 開発PCの環境: git 2.55 / Node 22.19 / npm 10.9 / Python 3.14.6 / gh 2.103(kyou-tan でログイン済み)
- ステップ0の実装(2026-12-16):
  - `git init`(ブランチ main)、`.gitignore`(動画・書き出しJSON・OBP元データ・venv・node_modules・dist を除外。check-ignore で動作確認済み)、`LICENSE`(MIT、kyou-tan)
  - `web/`: Vite 7 + TypeScript(strict)+ Vitest 3。`npm run build` と `npm test` が通る。フォルダ `src/{video,pose,analysis,storage,ui}`、`public/{motions,references}`、`src/analysis/config.ts`
  - `prep/`: venv(`prep/.venv`)、`requirements.txt`(pytest)、`config.py`、`tests/`、`data/raw/`。`pytest` が通る
  - この PC では Windows Application Control が Vite のネイティブ部品をブロックするため、rollup を WASM 版に置き換えた(decisions.md 参照)

## 残りの作業(現在のステップ)
- 初回コミットと GitHub 公開リポジトリ `baseball-form-analyzer` の作成・push(利用者の承認を得てから)
- 投球・打撃(素振り)の自分の動画を真横から撮り、スロービデオのfpsと保存形式を確認する(利用者の作業)。確認する項目:
  - スロービデオの撮影fps(AQUOS sense10 の設定画面の表示)
  - 保存ファイルのfps・コーデック・長さ(ファイルのプロパティや MediaInfo などで)
  - ファイル上の時刻が「実時間」か「再生用に引き伸ばされた時刻」か(未解決の問題の1つ目に対応)
  - 動画はリポジトリ外に置く(.gitignore で除外はしているが、テスト用動画はリポジトリ外が原則)

## 次にやること
- 動画の fps・形式の結果を docs/decisions.md か本ファイルに記録し、ステップ1(骨格表示)へ。推奨モデル: opus
- ステップ1の開始時に、MediaPipe モデルファイルの配布条件を確認する

## 未解決の問題(設計書の通読で見つけた点。担当ステップで決める)
- [ステップ0で確認] スロービデオのファイルが「実時間のコマ時刻」を持つか、再生用に引き伸ばされた時刻かを確認する。後者だと「足着地〜リリースの時間(ms)」が狂うため、実撮影fpsとファイル上のfps・時刻の両方を記録する
- [ステップ0の結果を受けて、ステップ4までに] OBPは120Hzで保存し「自分の動画のfpsに合わせて間引く」設計だが、自分の動画が120fpsを超える(例: 240fps)場合は間引けない。保存Hzを上げるか、自分側を120fpsに間引くかを決める
- [ステップ5] F4は「上位5名の平均と幅」、比較アルゴリズム章は「幅は上位20名の標準偏差」と書き方が違う。実装仕様の詳しい方(幅=20名)で進める想定だが、ステップ5で利用者に確認する
- [ステップ5] 「足着地〜リリース」のように区間で測る特徴量(前足の膝角度・肘角度など)の代表値(最小・平均・特定時点など)が未定義
- [ステップ8] 打撃の「体幹の傾き」の正負の向きが未定義(投球の前傾は定義あり)
- [環境] Windows Application Control が未署名のネイティブ `.node` をブロックする。今後ネイティブ部品を含む npm パッケージ・Python パッケージを追加するときは、動くか先に確認する(Python は numpy 等の導入時に要確認)
