# 設計判断の記録

設計書(docs/requirements.md)から変えた点や、決めた初期値を日付つきで追記する。

## 2026-12-16
- 設計書と進捗ファイルをリポジトリ直下から `docs/` に移し、本ファイルを新規作成した(CLAUDE.md・設計書の記述に合わせるため)
- GitHub リポジトリ名は `baseball-form-analyzer`(アカウント kyou-tan、公開)。Pages の URL は https://kyou-tan.github.io/baseball-form-analyzer/ になる予定
- コードの LICENSE(MIT)の著作権者表記は `kyou-tan`
- prep/ の Python 環境は標準の venv(`prep/.venv`、requirements.txt で管理)。Python 3.14.6。C3D 系ライブラリが 3.14 に未対応なら作り直す
- 【Vite を 7 系、Vitest を 3 系に固定し、rollup を WASM 版に置き換え】この PC の Windows Application Control が、Vite 8(rolldown)と Vite 7(rollup)のネイティブ部品(`.node`)の読み込みをブロックしたため。`web/package.json` の `overrides` で `rollup` を `npm:@rollup/wasm-node` にした(ネイティブ部品なし、build と vitest の成功を確認)。ポリシー自体は変更していない。Vite 8 系に戻すときは、ブロックが解消しているか先に確認する。TypeScript 7(ネイティブ版 tsc)は問題なく動いた
- 書き出し解析JSONの除外ルール: `.gitignore` で `exports/`、`*.pose.json`、`*.analysis.json` を除外する。解析結果を書き出すときはこのどれかの名前・場所にする(設計書は「書き出した解析結果JSON」としか書いていなかったため具体化)
- `web/public/references/` と `web/public/motions/` は、空フォルダを残すため `.gitkeep` を置いた(OBP由来データを置く時点で LICENSE を同じフォルダに追加する)
- `prep/requirements.txt` は pytest のみで開始。numpy・matplotlib・jupyter などはステップ2以降で必要になった時点で追加する

## 2026-12-16(利用者の動画 889.mp4 / 890.mp4 を ffprobe で確認)
- 動画は AQUOS sense10 のスロービデオ(撮影 `com.android.capture.fps=120`)。保存形式: MP4(mp42)、HEVC(Main)、1920x1080、yuv420p、音声 AAC。ビットレート約3.5〜3.8 Mbps、動画の置き場所は `C:\Users\kyota\Downloads`(リポジトリ外)
- **ファイル上のコマ間隔は約33.3ms(約30fps)で一定**(889: 4984コマ・166.0秒、890: 6662コマ・221.5秒)。撮影は120fpsなので、**ファイル上の時刻は実時間の約4倍に引き伸ばされている**(実時間 = ファイル上の時刻 ÷ 4、1コマ = 実時間8.33ms)。根拠: 撮影fpsが120、ファイル上は30fps固定。補強材料: 2本の creation_time の差(2分4秒)に対し、実時間が166秒・221秒だと撮影時間が重なる(1台のカメラでは不可)が、÷4(41.5秒・55.4秒)だと重ならない。**利用者が実際の撮影時間(889: 約41秒、890: 約55秒)を確認し、推定どおりと確定した**
- 設計への影響: 「足着地〜リリースの時間(ms)」はファイル時刻のままだと4倍に狂う。撮影fps(120)とファイル上のfps(約30)の両方を動画ごとに記録し、時間の計算は `実時間 = ファイル時刻 × (ファイル上のfps ÷ 撮影fps)` で行う。撮影fpsはメタデータ `com.android.capture.fps` から取れる見込み(ブラウザから読めるかはステップ1で確認、未確認)。読めない場合は利用者が入力する
- **OBP(120Hz)との関係**: 撮影が120fpsなので、実時間で120Hzのコマ列になる。OBP を間引く必要はなく、保存Hzは120のままでよい(未解決の問題「120fps超」は、この端末・このモードでは該当しない。240fpsなど別設定で撮る場合は再検討)
- 動画の特徴: 889 は 99.6ms(約3コマ分)の間隔が4箇所ある(コマ落ちの可能性、実時間では約25ms)。890 は回転メタデータ(Display Matrix -180°=上下逆さ)が付いている。889 は回転なし。ステップ1で、コマ取り出し方式(requestVideoFrameCallback / WebCodecs)が回転を正しく扱うかを確認する
- 要確認(ステップ1): HEVC(H.265)のブラウザ再生。スマホの Chrome は端末のデコーダーで再生できる見込みだが、開発PCの Chrome / Edge は環境によって HEVC を再生できない(未確認)。再生できない場合の対応(H.264への変換など)はステップ1で決める

## 2026-12-16(ステップ1)
- `@mediapipe/tasks-vision` 1.4.0 を追加(Apache-2.0、利用者承認)。Worker はモジュール形式で動かし、WASM は `vision_wasm_module_internal.*` を Vite の `?url` で配信する(CDN は使わない)
- 姿勢推定モデル(.task)はリポジトリに入れず、Google の配布元(storage.googleapis.com/mediapipe-models/...)から実行時に読み込む(利用者の判断)。lite 5.8MB / full 9.4MB / heavy 30.7MB。同梱するかはステップ7で決める。ライセンスは Hugging Face の表記で Apache-2.0(モデルカード PDF の本文は未読)
- MP4 のメタデータは依存を増やさず自作パーサー(`web/src/video/mp4.ts`)で読む。撮影fps(moov/meta の keys・ilst、float32)、コマの時刻表(stts/ctts)、編集リスト(elst)、回転(tkhd の行列)、キーフレーム(stss)
- **コマの取り出しはシーク方式を標準にする**。コマの真ん中の時刻にシークし、requestVideoFrameCallback の mediaTime を時刻表と照合してコマ番号を決める。根拠: PC で mediaTime が時刻表と完全一致、取りこぼし 0。再生方式は低速再生でコマを飛ばした(rVFC は画面の更新に合わせて呼ばれるため、すべてのコマで呼ばれる保証がない)
- WebCodecs による取り出しは実装しない(シーク方式で精度・速度とも足りたため)。スマホでシーク方式が遅すぎる場合に再検討する
- 推論用の画像は長辺 960px に縮小して Worker に渡す(`CONFIG.pose.inputLongSide`、仮置き)
- 回転メタデータ(890 の 180°)は、ブラウザが `<video>` の表示と `createImageBitmap(video)` の両方に反映するため、アプリ側で回す処理は不要(PC の Chrome・AQUOS sense10 の Chrome で骨格の重なりを確認)
