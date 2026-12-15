# 進捗(セッション間の引き継ぎ)

セッションの終わりにClaudeが更新し、次のセッションの最初に読む。

## 現在
- 現在のステップ: 1(骨格表示)は**完了**(2026-12-16)。PC(Claude アプリ内のブラウザ・利用者の Chrome)とスマホ(AQUOS sense10 の Chrome)で、889/890 に骨格を重ねて表示できた。次はステップ2
- 次のステップの推奨モデル: opusplan(ステップ2)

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
  - ステップ0の確認: GitHub 公開リポジトリ作成・初回 push、動画の fps・形式(撮影120fps、ファイル約30fps・HEVC、実時間 = ファイル時刻 ÷ 4 を利用者が確認)
- ステップ1の実装(2026-12-16):
  - 依存追加: `@mediapipe/tasks-vision` 1.4.0(Apache-2.0、利用者承認済み)。モデル(.task)は Google の配布元から実行時に読み込み、リポジトリには入れない(利用者の判断)
  - `web/src/video/mp4.ts`: MP4 の moov を読む自作パーサー(撮影fps・コマ時刻表・編集リスト・回転・キーフレーム)。889/890 で ffprobe と一致を確認
  - `web/src/video/frames.ts`: コマ番号⇔時刻、実時間への倍率、コマ落ち候補。`web/src/video/extract.ts`: シーク方式・再生方式のコマ取り出し
  - `web/src/pose/`: Worker(モジュール形式)で PoseLandmarker を実行、GPU→CPU 自動切替、骨格描画
  - `web/src/ui/step1.ts`: 検証画面(環境チェック、動画情報、推定、骨格を重ねたコマ送り・再生)
  - `web/vite.config.ts`: 開発時だけ `web/.env.local` の `DEV_VIDEO_DIR` から動画を読める(本番ビルドに埋め込まないことを確認)。`npm run dev:phone` は LAN 公開用で、このフォルダは無効になる
  - 単体テスト 27 件、`npm run build` 成功
- ステップ1の検証結果(PC、Claude アプリ内ブラウザ = Chromium、Intel UHD Graphics)。数値は 890.mp4 の 90コマ(ファイル3秒)
  - HEVC: `<video>` 再生可、WebCodecs も可。890 の 180° 回転はブラウザが反映し、`createImageBitmap(video)` も回転後の向きで取り出せた(骨格の重なりを目視確認)
  - コマ時刻: rVFC の mediaTime は MP4 の時刻表と完全一致(誤差 0.000ms、889 の先頭 36.9ms の空白も反映)。シーク方式は 90/90 コマ・狙い違い 0
  - 再生方式は 1倍速で 90/90 だが、0.25倍速で 7 コマ取りこぼした → **シーク方式を標準にする**
  - Worker 内 GPU: 使える(ANGLE / Direct3D11)。推論 lite 約20ms・full 約28ms・heavy 約49ms/コマ。シーク方式の1コマあたり合計 lite 約60ms・heavy 約85ms → 1球(実時間3秒=360コマ)で lite 約22秒・heavy 約31秒
  - 撮影fps(com.android.capture.fps = 120)はブラウザ内で読める(自作パーサー)
- ステップ1の実機確認(2026-12-16、利用者の報告):
  - 利用者の PC の Chrome: 環境チェックはアプリ内ブラウザと同じ(HEVC・WebCodecs・rVFC・OffscreenCanvas すべて可)。889/890 とも推定・骨格表示できた
  - AQUOS sense10 の Chrome(`npm --prefix web run dev:phone` で LAN 公開、http): 端末内の 889/890 とも推定・骨格表示できた。GPU の名前・速度は未記録
  - LAN 公開中は `/@fs/` で PC の Downloads を読めない(403)ことを確認

## 残りの作業(現在のステップ)
- なし。ステップ1の確認結果は「終わった作業」に記載
- (任意)スマホでの GPU の名前・1コマあたりの時間は未記録。ステップ2以降で速度が問題になったら測る

## 次にやること
- ステップ2(座標の保存と分析)へ。推奨モデル: opusplan。シーク方式で全コマの座標を取り、JSON に書き出す(`*.pose.json` などコミットされない名前にする)。Python で読み込み、平滑化・正規化・角度計算をしてグラフを描く
- 開発サーバー: PC だけなら `npm --prefix web run dev`、スマホ確認は `npm --prefix web run dev:phone`(.claude/launch.json に web-dev / web-phone)

## 未解決の問題(設計書の通読で見つけた点。担当ステップで決める)
- [解決 2026-12-16] 撮影fpsはブラウザ内で MP4 から読める。HEVC・回転は PC の Chrome・スマホの Chrome とも問題なし
- [ステップ3以降] 人物が画面の約1/3の高さと小さい(889/890)。精度が足りなければ、人物の周りを切り出して推論する(ImageProcessingOptions.regionOfInterest)か、近づいて撮る
- [ステップ1の残り] 889・890 のどちらが投球か素振りかは未記録(利用者の回答: 1本ずつ)。890 はバットを持っているように見える(未確認)
- [ステップ7] MediaPipe モデルのモデルカード(PDF)本文のライセンス記載は未読。HF の表記は Apache-2.0。同梱するならステップ7で確認する
- [解決見込み] OBP 120Hz と自分の動画の撮影120fpsが一致するため、間引きは不要。240fpsなど別設定で撮る場合のみ再検討
- [ステップ5] F4は「上位5名の平均と幅」、比較アルゴリズム章は「幅は上位20名の標準偏差」と書き方が違う。実装仕様の詳しい方(幅=20名)で進める想定だが、ステップ5で利用者に確認する
- [ステップ5] 「足着地〜リリース」のように区間で測る特徴量(前足の膝角度・肘角度など)の代表値(最小・平均・特定時点など)が未定義
- [ステップ8] 打撃の「体幹の傾き」の正負の向きが未定義(投球の前傾は定義あり)
- [環境] Windows Application Control が未署名のネイティブ `.node` をブロックする。今後ネイティブ部品を含む npm パッケージ・Python パッケージを追加するときは、動くか先に確認する(Python は numpy 等の導入時に要確認)
