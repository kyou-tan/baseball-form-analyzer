# 進捗(セッション間の引き継ぎ)

セッションの終わりにClaudeが更新し、次のセッションの最初に読む。

## 現在
- 現在のステップ: 0(撮影と環境確認)は**完了**(2026-12-16)。実装・GitHub 初回 push(f8451a7)・動画の fps/形式の確認・撮影時間の確認がすべて済んだ。次はステップ1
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
- (完了)GitHub 公開リポジトリ https://github.com/kyou-tan/baseball-form-analyzer を作成し main に初回 push 済み(2026-12-16)
- (完了)動画の fps・形式の確認: 撮影120fps、ファイルは約30fps・HEVC・1080p・MP4。ファイル時刻は実時間の約4倍に引き伸ばされている(利用者が実際の撮影時間で確認済み。decisions.md 2026-12-16 後半)
- (完了)利用者が889.mp4(約41秒)・890.mp4(約55秒)の実際の撮影時間を確認し、「ファイル時刻 ÷ 4 = 実時間」が確定
- (任意・ステップ1で聞く)2本が投球か素振りか、真横から撮ったか、三脚か手持ちか

## 次にやること
- ステップ1(骨格表示)へ。推奨モデル: opus。冒頭で、ファイル時刻の ÷4 補正、撮影fpsの取得方法、HEVC の再生可否、回転メタデータ(890)の扱いを検証する
- ステップ1の開始時に、MediaPipe モデルファイルの配布条件を確認する

## 未解決の問題(設計書の通読で見つけた点。担当ステップで決める)
- [ステップ1で確認] ファイル時刻は実時間の約4倍(ステップ0で確定)。撮影fps(`com.android.capture.fps`)をブラウザから読めるか、HEVC・回転メタデータの扱いを確認する
- [解決見込み] OBP 120Hz と自分の動画の撮影120fpsが一致するため、間引きは不要。240fpsなど別設定で撮る場合のみ再検討
- [ステップ5] F4は「上位5名の平均と幅」、比較アルゴリズム章は「幅は上位20名の標準偏差」と書き方が違う。実装仕様の詳しい方(幅=20名)で進める想定だが、ステップ5で利用者に確認する
- [ステップ5] 「足着地〜リリース」のように区間で測る特徴量(前足の膝角度・肘角度など)の代表値(最小・平均・特定時点など)が未定義
- [ステップ8] 打撃の「体幹の傾き」の正負の向きが未定義(投球の前傾は定義あり)
- [環境] Windows Application Control が未署名のネイティブ `.node` をブロックする。今後ネイティブ部品を含む npm パッケージ・Python パッケージを追加するときは、動くか先に確認する(Python は numpy 等の導入時に要確認)
