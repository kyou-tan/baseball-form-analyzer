# 進捗(セッション間の引き継ぎ)

セッションの終わりにClaudeが更新し、次のセッションの最初に読む。

## 現在
- 現在のステップ: 2(座標の保存と分析)は**完了**(2026-12-16)。889・890 の全コマの座標を JSON に書き出し、Python で平滑化・正規化・角度グラフまで描けた。次はステップ3
- 次のステップの推奨モデル: opus(ステップ3 分割とキーフレーム検出)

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

- ステップ2の実装(2026-12-16):
  - Web: `web/src/pose/poseExport.ts`(書き出し形式 v1、単体テスト13件)。画面に「動画全体」「座標を JSON に書き出す」ボタンと残り時間の表示を追加。開発サーバー(PC)では `exports/<動画名>.<モデル>.pose.json` に直接保存(`vite.config.ts` の開発用ミドルウェア。本番ビルドに含まれないことを確認)、それ以外はダウンロード
  - Python: `prep/formlab/`(`pose_io` 読み込み・ピクセル化、`smoothing` 欠損扱い・補間・One Euro、`normalize` 腰の中点・スケール・向き、`angles` 膝・肘・体幹の前傾・肘の高さ、`plots` グラフ)。テスト22件(ノートブックに出力が残っていないかの検査を含む)
  - `prep/plot_angles.py`(全体の様子・角度の時系列・棒人間の図を `prep/out/` に PNG で出す)、`prep/tune_one_euro.py`(パラメータ比較)、`prep/notebooks/step2.ipynb`
  - 依存: numpy 2.5.5・matplotlib 3.11.2・ipykernel 7.4.0(Application Control のブロックなし)。`.gitignore` に `prep/out/` を追加
  - One Euro の初期値を min_cutoff=1.0・beta=0.01 に決めた(根拠は decisions.md)
- ステップ2の確認結果(PC のアプリ内ブラウザ、lite、GPU):
  - 889: 4984/4984 コマ、取りこぼし0、時刻のずれ0、人を検出 96.8%、180秒(36ms/コマ)、JSON 10.5MB
  - 890: 6662/6662 コマ、取りこぼし0、時刻のずれ0、人を検出 97.1%、261秒(39ms/コマ)、JSON 14.1MB
  - visibility < 0.5 の割合(人を検出できたコマ): 右手首 26%(889)・31%(890)、右肘 16%・26%。肩・鼻は 0%、腰・膝・足首は 6〜14%
  - **889 は投球**(右投げ、左足を踏み出す。タオルのような物を持っているように見える。未確認)、**890 は素振り**(バットが見える)。動画のコマに重ねた骨格と、Python の棒人間の図・角度(889 #2293: 前傾21°・左膝133°、890 #2868: 前傾−12°・左膝177°)が一致することを目視で確認
  - 889 の1球(実時間17.5〜21.5秒): 体幹の前傾が −22°(足上げで後ろへ傾く)→ +21°(リリース付近)と、投球らしい形になった

## 残りの作業(現在のステップ)
- なし

## 次にやること
- ステップ3(分割とキーフレーム検出)へ。推奨モデル: opus。Python 上で、右手首の速さから1球ずつに分け、足上げ最高点・足着地・リリース(素振りはインパクト)を自動で検出する。検証計画の正解データ(各球の開始・終了、キーフレームのコマ番号)を利用者に手で付けてもらう必要がある
- グラフの出し方: `prep\.venv\Scripts\python prep\plot_angles.py exports\889.lite.pose.json --start 17.5 --end 21.5`(prep フォルダで実行する場合はパスを合わせる)。全体の様子(overview.png)で動作の位置を探せる
- 開発サーバー: PC だけなら `npm --prefix web run dev`、スマホ確認は `npm --prefix web run dev:phone`(.claude/launch.json に web-dev / web-phone)。**開発サーバーで推定中に web/ のファイルを編集すると、ページが再読み込みされて推定が止まる**

## 未解決の問題(設計書の通読で見つけた点。担当ステップで決める)
- [解決 2026-12-16] 撮影fpsはブラウザ内で MP4 から読める。HEVC・回転は PC の Chrome・スマホの Chrome とも問題なし
- [ステップ3以降] 人物が画面の約1/3の高さと小さい(889/890)。精度が足りなければ、人物の周りを切り出して推論する(ImageProcessingOptions.regionOfInterest)か、近づいて撮る
- [解決 2026-12-16] 889 は投球、890 は素振り(動画のコマで確認)
- [ステップ3] 動作の途中から推定を始めると人を見失いやすい(889 #2291〜#2299 を単独で推定すると 9コマ中4コマしか検出できず、動画の頭から追跡したときは検出できていた)。2段目の解析は、動作の前の静止区間から始める(設計書の「前1.0秒」)
- [ステップ3] 右手首・右肘は visibility が低いコマが多い(26〜31%)。リリース・インパクトの検出や肘の指標で問題になるかもしれない。heavy モデルとの比較が必要
- [ステップ3] 生の座標に単発の飛び(左右の取り違えなど)がある(889 の 17.6 秒付近の膝角度など)。One Euro では取れないので、必要なら外れ値を除く処理(中央値フィルタなど)を検討する
- [ステップ3] スケールと向きは簡易版(範囲内で最も静かな0.3秒・範囲の最初と最後の腰の移動)。1球の分割と足着地の検出ができたら、設計書どおりの定義に直す。動画全体を範囲にすると向きの判定が当てにならない(889 の全体では「左」、1球では「右」と出た)
- [未確認] Worker は MediaPipe にファイル時刻(30fps)のタイムスタンプを渡している。VIDEO モードに内部の平滑化があるか、その場合にスロー動画の時刻で効き方が変わるかは未確認。実時間を渡すかどうかはステップ3以降で検討する
- [ステップ1の残り・任意] スマホでの GPU の名前・1コマあたりの時間は未記録。速度が問題になったら測る
- [ステップ7] MediaPipe モデルのモデルカード(PDF)本文のライセンス記載は未読。HF の表記は Apache-2.0。同梱するならステップ7で確認する
- [解決見込み] OBP 120Hz と自分の動画の撮影120fpsが一致するため、間引きは不要。240fpsなど別設定で撮る場合のみ再検討
- [ステップ5] F4は「上位5名の平均と幅」、比較アルゴリズム章は「幅は上位20名の標準偏差」と書き方が違う。実装仕様の詳しい方(幅=20名)で進める想定だが、ステップ5で利用者に確認する
- [ステップ5] 「足着地〜リリース」のように区間で測る特徴量(前足の膝角度・肘角度など)の代表値(最小・平均・特定時点など)が未定義
- [ステップ8] 打撃の「体幹の傾き」の正負の向きが未定義(投球の前傾は定義あり)
- [環境] Windows Application Control が未署名のネイティブ `.node` をブロックする。今後ネイティブ部品を含む npm パッケージ・Python パッケージを追加するときは、動くか先に確認する(Python は numpy 等の導入時に要確認)
