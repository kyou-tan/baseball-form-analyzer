# 進捗(セッション間の引き継ぎ)

セッションの終わりにClaudeが更新し、次のセッションの最初に読む。

## 現在
- 現在のステップ: **8(打撃対応)実装済み・Opus でのレビュー待ち**(2026-12-17)。MVP はステップ8まで
- 次は **ステップ8のレビュー**(`/model opus`)、その後スマホでの素振りの確認と公開(push は利用者の承認を得てから)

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

- ステップ3の実装(2026-12-16):
  - 正解データの置き場所と書き方: `prep/data/truth/README.md`(CSV は `.gitignore` で除外)。889 はタオルのシャドーピッチング(リリースの正解は「投げ腕の手が頭より前に出た最初のコマ」)
  - 検証画面: スライダー・コマ番号への移動・←→キー(Shift で10コマ)・Space、シーク方式の「間引き」、「2段目: 複数の範囲を全コマ推定して範囲ごとに保存」
  - Python: `formlab/segment.py`(1球の分割)、`formlab/keyframes.py`(キーフレーム)、`formlab/evaluate.py`(正解との採点)、`detect_events.py`(stage1 / stage2、`--truth` で採点)、`plot_keyframes.py`(検出の確認用グラフ → `prep/out/keyframes/`)。テスト 47 件
  - 正規化を設計書どおりにした: `formlab/plots.py` の `analyze(…, plant_frame=)`、`plot_angles.py --plant <足着地のコマ>`。スケールは範囲の始め〜足着地で最も静かな区間、向きは構え→足着地の腰の移動。足着地を渡さないときは従来の簡易版(889 の1球目は両方とも スケール 110.7px・右 で一致)
  - 書き出し済み(exports/、コミットしない): `889.lite.s12` / `890.lite.s12`(1段目、各30秒前後)、`889.heavy.f*`(5範囲)、`890.heavy.f*`(4範囲。うち #3924〜#4476 はあとで分割の除外ルールを足したため今は使わない)
- 正解データ(2026-12-16): 自動検出したコマの前後9枚(3コマおき)を並べた画像 `prep/make_review_sheets.py` → `prep/out/review/` を利用者がスマホで見て、正しいコマを A〜I で答えた。`prep/data/truth/889.csv`・`890.csv`(コミットしない)。start・end は2段目の範囲(分割の採点は重なりで行うので足りる)
  - 890 の後半の正面向き2スイングは撮影条件外なので数えない。打撃の足上げ最高点は採点しない(打撃の指標・イベントで使わない)
- ステップ3の採点結果(2026-12-16、基準 ±8コマ = ±66.7ms):
  - 分割(1段目 lite・12コマごと): 889 5/5、890 3/3。見逃し・誤検出なし → 合格
  - 889 投球(2段目 heavy): 足上げ最高点 差0(5球)、足着地 −4〜+3、リリース 差0(5球) → 合格
  - 890 素振り(2段目 heavy): 足着地 +1〜+6、インパクト 0〜−1 → 合格
  - 調整したこと: 足着地は「かかととつま先の低い方」で判定(素振りが 6〜9コマ遅れていた)、インパクトは「両肩の見かけの幅が最大の0.4倍まで狭まったコマ」に変更(利用者の承認済み。両手首の速さ最大は、スイング中に手首を見失って ±12コマずれた)
  - 2段目のモデル: heavy に決めた。lite で同じ検出をすると、足上げ最高点が 20・25コマ、インパクトが 14・10コマずれた
  - 注意: 画像の間隔が3コマなので差0は ±1コマ程度の意味。真ん中が自動検出と分かる画像なので、答えが自動検出に寄っているおそれがある(アンカリング)
- 調べたが変えなかったこと: 打撃の分割に両手首を使う案(890 の見逃し候補は正面向きのスイングで、正解に数えないため不要)。2段目の外れ値の除去(基準を満たしたので入れない)

- ステップ4の実装(2026-12-16):
  - OBP の投球データを入手(利用者承認): GitHub Releases `dataset-v1` の `pitching_landmarks.zip`(チェックサム一致)と、リポジトリの `metadata.csv`・`poi_metrics.csv`・`data_dictionary.csv`・`release_checksums.sha256`、取得したコミット(`source_commit.txt`)。置き場所 `prep/data/raw/obp/`(`.gitignore` で除外を確認)
  - `prep/formlab/obp.py`: zip から直接読み込み、投げ腕側を右とする点の対応、左投手の反転、真横 2D への正射影、360→120Hz の間引き、3D の体幹長(スケール)、代表球、`prepare_pitch`(間引き→射影→正規化→特徴量)、検出ルールを試すための `as_pose_data`
  - `prep/formlab/features.py`: 投球の特徴量 11 個(足着地・リリースの時点の候補を含む)、ピアソンの相関、95% 信頼区間。自分の動画と OBP で共用
  - `prep/build_references.py`: `web/public/references/pitching/` に `index.json`・`p_XXXX.json`(100人)・`correlations.json` を書き出す(約 6.6MB)。`--check` で確認の数値、`--plots` で `prep/out/obp/` に図
  - `web/public/references/LICENSE`(CC BY-NC-SA 4.0、OBP の追加条項)と `README.md`(出典・加工内容・ファイルの説明)。`.gitkeep` は削除
  - `prep/config.py` に `obp`(src_hz・out_hz・px_per_scale・one_euro=False・coord_digits・foot_plant_event)を追加
  - テスト 18 件追加(`tests/test_step4.py`、合計 65 件)
- ステップ4の確認結果(`build_references.py --check`):
  - 411球・100人(右投げ 78、左投げ 22 は反転)。反転後、全球でリリース時に投げ腕の手首が腰より前・投げ腕の肩がグラブ側より前。棒人間の図(`prep/out/obp/sticks.png`)で右投げと左投げ(反転)が同じ形になることを目視で確認
  - アプリの検出ルール(平滑化なし)と OBP のイベントの差: 足上げ最高点 中央値 0ms、足着地(fp_100)中央値 0ms・±66.7ms 以内 93%、リリース 中央値 −11ms(すべて ±66.7ms 以内)
  - 真横 2D と OBP の 3D 指標の相関(1球ごと): リリースの体幹の前傾 r=0.82、膝の伸び(足着地→リリース) r=0.82、足着地の肘 r=−0.57(曲げと伸びで符号が逆)、踏み出し幅 r=0.59(OBP の stride_length の定義は未確認。3D の足首の距離でも r=0.69)。足着地の前傾は胸が三塁側を向くため側屈に当たり、合わない(r=−0.18、想定どおり)
  - 球速との相関(選手平均、n=100): 膝の伸び +0.28、足着地の前傾 +0.26、リリースの前傾 +0.26、リリースの肘の高さ +0.22(参考)。ほかは |r| < 0.2
  - 参考: 自分の 889(タオルのシャドーピッチング5球、平滑化なし)を OBP の分布と並べると、リリースの前傾 14.6°(OBP の 2% 点、中央値 31.5°)、踏み出し幅 2.12(4% 点、中央値 2.54)、足着地の膝角度 150°(97% 点)、足着地〜リリース 173ms(95% 点)。フォームの違いか、計測方法(MediaPipe と OBP の腰の点の位置など)・タオルの違いかは未確認
- 調べたが変えなかったこと: OBP への One Euro(かけると値がずれるので、かけないことにした。下の「未解決の問題」参照)

- ステップ5の実装(2026-12-16):
  - 平滑化: `formlab/smoothing.py` に 2次 Butterworth の前後両方向(`butter2_lowpass`・`lfilter`・`lfilter_zi`・`filtfilt`・`butterworth_filtfilt`、numpy で自作)と `smooth_series`(方式の切り替え)。既定は 12Hz(`config.py` の `smoothing`)。OBP にも同じ平滑化をかけ(`obp.smooth = True`)、お手本データを作り直した。`tune_smoothing.py` で方式・遮断周波数を比べる
  - `formlab/rep.py`: 自分の1球をキーフレーム検出 → 平滑化 → 正規化(設計書どおり、足着地を使う)→ 特徴量まで通す `analyze_rep`、2段目の基準の探索範囲 `stage2_search`(`detect_events.py` と共用)
  - `formlab/dtw.py`: DTW(Sakoe-Chiba の帯つき)、キーフレームの区分線形の時間写像 `piecewise_time`、区間ごとの DTW `segment_dtw`(キーフレームは必ず対応)
  - `formlab/compare.py`: 体格の距離・順位(`rank_by_body`)、お手本の平均と幅(`reference_stats`)、比較・優先順位・差なし・再現性(`compare_features`・`top_items`)、選手 JSON の読み込み(`load_player`)、お手本の平均骨格と角度の幅(`mean_motion`)、自分の1球の時間合わせ(`align_rep`)、区間ごとの角度の差(`phase_differences`)
  - `compare_reps.py`(結果を画面に出す)・`compare_plots.py`(`--plots` で `prep/out/compare/` に angles・sticks・z の PNG)
  - `obp.drop_inconsistent_events`: リリースより後に記録された足着地をイベントなしにする(1球)
  - `config.py` に `smoothing`・`compare`、`web/src/analysis/config.ts` にも同じ値(JS への移植はステップ6)。`web/public/references/README.md` の加工内容に平滑化を追記
  - テスト 32 件追加(`tests/test_step5.py`、合計 97 件)。Web のテスト 49 件・ビルドも通る
- ステップ5の確認結果(889 のタオルのシャドーピッチング5球と、体格の近い OBP の選手):
  - 平滑化を変えた後のステップ3の採点: 889 足上げ最高点 −6〜−2コマ・足着地 −3〜+3・リリース −1、890 足着地 0〜+4・インパクト −3〜−2 → 合格(基準 ±8コマ)
  - 流れ: 体格の近い順の選択 → 5名の平均・20名の幅 → 球ごとの特徴量の平均・ばらつき → 標準化した差 z・差なし → |r| × |z| の順位 → 上位3つ・再現性の課題、お手本の平均骨格(キーフレームで時間正規化)、時間合わせ、区間ごとの角度の差、まで計算できた
  - 体格: 利用者は OBP のどの選手よりも小柄な側にいて、最も近い選手でも距離 1.5 以上(OBP は主に大学生)。お手本が体格の近い選手とは言いにくいことを画面で示す必要がある
  - まず見るべき点: 体幹の前傾(リリース)のみ(自分 13.5° / お手本 34.2°、z = −2.25、r = +0.26)。ほかの |r| ≥ 0.2 の指標(膝の伸び・前傾(足着地))は差なし
  - 再現性の課題: 膝の伸び(ばらつき 20.8° / 幅 16.4°)、膝角度(リリース)19.1° / 13.8°、踏み出し幅、足着地〜リリースの時間、肘(参考)。膝は推定のガタつきではなく実際の動きの違い(visibility 0.89〜1.0。1・2球目は足着地後に膝が曲がり 152°→126°、4・5球目は伸びる 147°→167°)
  - DTW の検証(上の decisions.md 参照): 改善が確かめられず、時間合わせはキーフレームだけにした

- ステップ6の実装(2026-12-16):
  - TS への移植(`web/src/analysis/`): `stats`・`points`・`poseData`(書き出し形式の読み込み、実時間)・`smoothing`(Butterworth filtfilt)・`normalize`・`angles`・`segment`(1球の分割)・`keyframes`・`features`・`rep`(1球の解析・揺れの判定)・`compare`(体格の距離・お手本の平均と幅・比較・優先順位・平均骨格・時間合わせ・区間の差)・`references`(お手本の読み込みと選択)。DTW は移していない
  - 特徴量などの定義: `web/public/motions/pitching.json`(ステップ7で `web/src/motions/` に移した)
  - 突き合わせ: `prep/export_crosscheck.py` が Python の結果を `exports/crosscheck/expected.json` に書き出し、`web/src/analysis/crosscheck.test.ts` が TS の結果と比べる(期待値と2段目の JSON がないときは飛ばす)
  - 画面(`web/src/ui/`): `app.ts`(タブ・出典とライセンスの表示)、`viewSetup.ts`(動作の種類、身長・体重、お手本の候補と除外、撮り方、動画の選択、解析結果の読み込み)、`viewAnalyze.ts`(2段解析の実行と進み具合、球の一覧、キーフレームのコマ送り修正、除外、範囲を手で足す、書き出し)、`viewCompare.ts`(同期再生 重ねる/並べる・速度・コマ送り・球の切り替え、まず見るべき点、再現性の課題、全指標、球ごとの値・揺れ、区間ごとの角度の差、角度のグラフ、球速・メモ)、`draw.ts`・`profile.ts`・`session.ts`・`common.ts`、`web/src/pose/pipeline.ts`、`web/src/storage/analysisFile.ts`
  - `main.ts`: `#/dev` は検証画面、それ以外はアプリ本体
  - 揺れの判定を「足上げ最高点の 0.5秒前〜足上げ最高点」に変えた(利用者の承認。decisions.md)
  - テスト: Web 80 件(うち突き合わせ 4 件、単体 27 件追加)、pytest 97 件、`npm run build` 成功
- ステップ6の確認結果(PC のアプリ内ブラウザ、GPU、889.mp4):
  - Python との一致: 1段目の分割(889 5球・890 3スイング)、2段目の平滑化・キーフレーム(8範囲)、特徴量・比較・上位3つ・z・お手本の平均骨格・時間合わせ・区間の差(Vitest。差は 0.01 未満の基準に対し、キーフレームのコマ番号は完全一致)
  - ブラウザでの解析(889 を選んで「解析を始める」): 1段目 11秒で5球(外した候補2つは動画の最初と最後)、2段目 1球あたり 19〜26秒(平均 23〜24秒、目標 30秒以内)、全体 約130秒。2回とも同じ結果。キーフレームは Python と同じコマ(例: 1球目 足上げ最高点 #1472・足着地 #1569・リリース #1594)
  - 揺れ: 5球とも「通常」(0.014〜0.055)。手持ち撮影の動画では未検証
  - キーフレームの修正: 足着地を2コマずらすと「手修正」の印がつき特徴量が計算し直される、「自動検出に戻す」で元に戻る
  - 解析結果の書き出し(`exports/889.analysis.json`、6.6MB)。読み込みはファイル選択をこのセッションで操作できなかったので、往復のテスト(書き出し → JSON → 読み込みで、手修正・除外・球速・特徴量が戻る)で確認
  - 比較画面: 同期再生(重ねる・並べる、速度 0.5 倍で再生、コマ送り)、上位3つ・再現性の課題・全指標・球ごとの値・区間の差・角度のグラフ・出典とライセンスの表示を確認(確認用の身長・体重は仮の値。終わったあと消した)
  - 画面幅が狭い(600px 以下)と「並べる」は縦に並ぶ
- ステップ6の確認結果(スマホ、2026-12-17): 利用者が AQUOS sense10 の Chrome(LAN の開発サーバー)で、解析 → 修正 → 比較(重ねる・並べる・再生・グラフ)まで全部動くことを確認。気になった点は2つ(下の未解決の問題): ①バックグラウンドに回るたびに解析がやり直しになる、②解析時間が長い。901.mp4(1球、2段目の範囲 #36〜#549 = 514コマ)でスマホ 1段目 5秒・2段目 65秒・全体 71秒(GPU)、PC は 1段目 1秒・2段目 21秒。スマホは PC の約3倍で、目標の1球30秒を超えた。キーフレームはスマホ #233/#352/#365、PC #227/#348/#363 で 2〜6コマ違った(GPU の計算の差か、コマ送りの位置の差かは未確認)
- ステップ6のレビュー(2026-12-17、Opus): 完了条件はスマホの解析時間(目標 1球30秒)以外すべて満たした。見つけた不具合「解析中に球の行・コマ送り・矢印キーを使うと、推定と同じ video 要素がシークされて推定するコマが入れ替わる。範囲の追加ボタンで推定が2つ同時に走る」を直した(`viewAnalyze.ts` の `running()`・`setBusy()`: 推定中は球の選択・コマ送り・キーフレームの設定・やり直し・範囲の追加を受け付けない)。889 で解析中の操作が効かないこと、終わったあとは操作でき、キーフレームが前と同じことを確認
- 分割のルールを直した(2026-12-17、利用者の承認。decisions.md): 投げ終わって止まらないまま動画が終わる 901.mp4 が0球になったため、山から動画の終わりまで 0.5秒以上あれば採用。901 は1球、PC で 1段目 1秒・2段目 21秒。テスト Web 81 件・pytest 98 件

- ステップ7の実装(2026-12-17、decisions.md):
  - `web/src/storage/`: `db.ts`(IndexedDB の3ストア)、`history.ts`(残りの範囲・同じ動画の解析・球速の推移。テスト5件)
  - `web/src/ui/viewHome.ts`: ホーム(身長・体重、過去の解析の一覧、球速の推移、オフラインの準備)
  - `web/src/pwa/`(Service Worker の登録と更新の案内、モデルの保存、Wake Lock)、`web/sw/sw.js`、`public/manifest.webmanifest`、アイコン
  - `.github/workflows/pages.yml`、`.claude/launch.json` に `web-preview`(ビルド版の確認用、4173番)
  - 直したもの: お手本の読み込み失敗が残る不具合、`pitching.json` の警告、足着地を範囲の最初に直したときの説明
- ステップ7の確認結果(PC のアプリ内ブラウザ、ビルド版、889.mp4 から切り出した19秒の動画):
  - サーバーを止めた状態で、起動 → 解析(1球、2段目 約20秒)→ 比較が動いた。キーフレームは読み込み直しの前後で同じ
  - 解析の途中で読み込み直すと「途中(残り 1)」で残り、同じ動画を選んで再開できた
  - 同じ動画を選び直すと保存した解析が案内される。球速の入力がホームのグラフに出る。削除で球のデータも消える
  - 新しい版の案内と更新で、保存したデータが残る
  - テスト Web 86件、`npm run build` 成功(pytest は今回 Python を変えていないので実行していない)
- 公開(2026-12-17、利用者の承認): Pages を GitHub Actions 方式で有効にして push。Actions のテスト・ビルド・公開が成功
  - 公開 URL を画面なしの PC の Chrome(一時プロファイル)で確認: Service Worker が有効、114ファイルを保存、オフラインで読み込み直してお手本100人分を読めた
  - Claude アプリ内ブラウザでは、公開 URL の Service Worker の登録だけ失敗した(sw.js は 200 で配信。localhost では成功。原因は未確認)

- ステップ7の確認結果(スマホ、2026-12-17): 利用者が AQUOS sense10 の Chrome で、公開 URL のホーム画面への追加、モデルの保存後の機内モードでの解析 → 比較、解析中に別のアプリへ切り替えて戻ると続きから進むこと、解析中に画面が消えないことを確認して「問題なし」と報告

- ステップ7のレビュー(2026-12-17、Opus): 完了条件は満たしている。テスト Web 86件・pytest 98件。「新しく比較する」で動画を閉じて選び直したあとも、比較の再生で骨格が描き直されることを確認。見つけた4点を直した(decisions.md): ①「最初から解析し直す」が保存した解析を確認なしで上書きする → 2回押し ②同じ書き出しファイルを2回読み込むと履歴が2件になる → 保存したものを開く ③読み込んだ解析の撮影日時が書き出した日時のままになる → 動画を選ぶまで null、選んだら保存し直す ④設計書の動作定義の置き場所が古い。直したあとテスト Web 90件、PC のアプリ内ブラウザ(開発サーバー)で①〜③を確認。IndexedDB 部分の単体テストは依存の追加が要るので入れていない(ブラウザでの確認のみ)

- ステップ8の実装(2026-12-17、decisions.md):
  - OBP の打撃データ(利用者の承認)を `prep/data/raw/obp/hitting/` に置いた(コミットしない)。`hitting_landmarks.zip` の sha256 は配布元の値と一致
  - Python: `formlab/motions.py`(動作の定義 `MotionSpec`)、`formlab/obp.py`(打撃の読み込み・左打者の反転・代表スイング)、`formlab/features.py`(打撃の特徴量・頭の移動量)、`formlab/keyframes.py`(打撃の足上げの基準・肩の幅の符号の直し)、`formlab/compare.py`・`rep.py`(動作ごとのキーフレーム・時間軸)、`build_references.py`・`compare_reps.py` に `--motion batting`、`export_crosscheck.py` に打撃の比較。テスト `tests/test_step8.py`(13件)
  - お手本データ `web/public/references/batting/`(98人、約 7.6MB)。投球のお手本は作り直してもバイト単位で同じ
  - TS: `motions/batting.json`、`features.ts`・`keyframes.ts`・`rep.ts`・`compare.ts`・`references.ts`(動作ごと)、保存と書き出しに `motion`。画面: 動画登録で打撃を選べる(撮り方・お手本の候補が切り替わる)、解析・比較・ホームの文言と速さの名前を動作に合わせた、打撃では「まず見るべき点」の代わりに理由を出す、ホームの推移は動作ごと
- ステップ8の確認結果:
  - 890 の正解(3スイング): 足着地 0・0・+4 コマ、インパクト −2・−3・−3 コマ(変更の前後で同じ)。889 の投球も変わらない
  - OBP の 677 スイングでのインパクト検出: 667 で検出、contact との差の中央値 −27.8ms、全部が ±66.7ms 以内。向きの判定 100%
  - バットスピードとの相関: 足着地〜インパクトの時間 r = −0.34(参考)、前足の膝角度(インパクト)+0.15、体幹の傾き(インパクト)+0.10、ステップ幅 +0.03 → 数値比較で |r| ≥ 0.2 の指標がなく、「まず見るべき点」は出ない(利用者の判断)
  - 890 を仮の身長・体重で比較: 再現性の課題なし、体幹の傾き(インパクト)z = +1.62 で差あり
  - Python と TS の突き合わせ(投球5球・打撃3スイング)が一致。テスト Web 98件・pytest 111件、`npm run build` 成功
  - PC のアプリ内ブラウザ(開発サーバー、仮の身長・体重)で 890.mp4 を打撃として解析: 1段目で3スイング、2段目 3スイングで約1分。足着地・インパクトは #1883/#1906・#2759/#2783・#3680/#3704(3つ目は1段目の範囲の始めが #3444 で書き出し済みの JSON(#3432〜)と違い、足着地が1コマ遅い)。揺れ 0.035〜0.049 で全部「通常」。途中で読み込み直しても、同じ動画を選んで続きから解析できた。比較画面で「まず見るべき点」の代わりに理由、マシン打撃との条件の違いの注記、全指標・スイングごとの値・区間の差、同期再生(並べる表示で「→ 投手方向」)を確認。ホームの一覧に動作が出る

## 残りの作業(現在のステップ)
- Opus でのレビュー(完了条件・検証基準の確認)
- スマホ(AQUOS sense10)で素振りを撮って解析 → 比較できるかの確認。公開(push)は利用者の承認を得てから

## 次にやること
- ステップ8のレビューは `/clear` か新しいセッションで、`/model opus` で行う。その後ステップ9(拡張、推奨 opus)
- 打撃のお手本を作り直すとき(prep フォルダで): `.venv\Scripts\python build_references.py --motion batting --check --plots`(確認だけ)、`.venv\Scripts\python build_references.py --motion batting`(書き出し)。元データがなければ、リポジトリのルートで次を実行して `prep/data/raw/obp/hitting/` に置く:
  - `gh release download dataset-v1 -R drivelineresearch/openbiomechanics -p hitting_landmarks.zip -D prep\data\raw\obp\hitting`
  - `metadata.csv`・`poi_metrics.csv` は `gh api repos/drivelineresearch/openbiomechanics/contents/baseball_hitting/data/<ファイル> -H "Accept: application/vnd.github.raw"` で取る(poi は `poi/poi_metrics.csv`)
- 打撃の比較を確かめ直すとき(prep フォルダで。身長・体重は自分の値): `.venv\Scripts\python compare_reps.py --motion batting --height-cm <身長cm> --mass-kg <体重kg> "..\exports\890.heavy.f1644-2160.pose.json" "..\exports\890.heavy.f2520-3012.pose.json" "..\exports\890.heavy.f3432-3840.pose.json"`
- 突き合わせの期待値を作り直すとき(prep フォルダで): `.venv\Scripts\python export_crosscheck.py`(2段目の JSON が `exports/` に必要)
- 比較を確かめ直すとき(prep フォルダで。身長・体重は自分の値): `.venv\Scripts\python compare_reps.py --height-cm <身長cm> --mass-kg <体重kg> "..\exports\889.heavy.f*.pose.json" --plots`
- 平滑化の比較: `.venv\Scripts\python tune_smoothing.py`(OBP の元データと 889/890 の2段目の JSON が必要)
- お手本データを作り直すとき(prep フォルダで): `.venv\Scripts\python build_references.py --check --plots`(確認だけ)、`.venv\Scripts\python build_references.py`(書き出し)。元データがなければ、リポジトリのルートで次を実行して `prep/data/raw/obp/` に置く:
  - `gh release download dataset-v1 -R drivelineresearch/openbiomechanics -p pitching_landmarks.zip -D prep\data\raw\obp`
  - `metadata.csv`・`poi_metrics.csv` は `gh api repos/drivelineresearch/openbiomechanics/contents/baseball_pitching/data/<ファイル> -H "Accept: application/vnd.github.raw"` で取る(poi は `poi/poi_metrics.csv`)
- ステップ3の検出を確かめ直すとき(prep フォルダで):
  - `.venv\Scripts\python detect_events.py stage1 ..\exports\889.lite.s12.pose.json --truth data\truth\889.csv`
  - `.venv\Scripts\python detect_events.py stage2 --motion pitching "..\exports\889.heavy.f*.pose.json" --truth data\truth\889.csv`、890 は `--motion batting`(`890.heavy.f3924-4476` は除く)
  - 正解を足すとき: `make_review_sheets.py --video <動画> --motion … <2段目の JSON>` で画像を作り、A〜I で答えてもらう
  - 2段目を作り直すとき: 検証画面でモデル heavy を選び、「2段目」欄に stage1 が出した範囲を貼って「範囲ごとに推定して保存」

## 未解決の問題(設計書の通読で見つけた点。担当ステップで決める)
- [解決 2026-12-16] 自分の動画の平滑化 → Butterworth 12Hz の前後両方向。OBP にも同じ平滑化(decisions.md)
- [解決 2026-12-16] 区間で測る指標の代表値 → 足着地・リリースの2時点と膝の伸び
- [未解決] 自分の 889 は、リリースの前傾(z = −2.25)が OBP の下端、足着地の膝角度・肘が上端。フォームの違いか、計測方法の違い(MediaPipe の腰の点と OBP の股関節中心の位置の差、透視投影と正射影、2D の体幹長と 3D の体幹長のスケールの違い)か、タオルの違いかは未確認。確かめるには、ボールで投げた動画・カメラ角度を変えた動画(検証計画の再現性・カメラ角度)が要る。画面では「差は目安」と注記する
- [解決 2026-12-16] 利用者は OBP の全選手より小柄な側にいる → お手本の選手の体格と距離を画面に出し、最も近い選手でも距離が 1 を超えたら注意を出す
- [解決 2026-12-16] 時間合わせはキーフレームだけ(DTW は使わない)。同期再生もキーフレームの区分線形で作った。DTW を試し直すなら `config.py` の `compare.align = "dtw"`(TS には未移植)
- [未確認] MediaPipe(tasks-vision)の VIDEO モードに内部の平滑化があるか。生の座標が滑らかで、同じ値が続くところがある(889)
- [解決 2026-12-16] OBP の出典とライセンス(CC BY-NC-SA 4.0)をアプリの画面の下に表示した(LICENSE・README へのリンクつき)
- [解決 2026-12-17] スマホでバックグラウンドに回ると解析がやり直しになる(タブが止まる・破棄されて読み込み直しになり、メモリにある結果が消える)。球ごとに IndexedDB に保存して続きから再開する、解析中は Wake Lock で画面を消さない(HTTPS が必要なので公開後)で対応する
- [未解決] スマホの解析時間が目標を超えた(901 で2段目 65秒/514コマ、PC の約3倍。目標 1球30秒以内)。候補: 2段目のモデルを heavy → full にする(ステップ3で lite は基準外だった。full は未検証)、2段目の範囲を狭める(今は1段目の区間の 2.0秒前〜0.5秒後)。どれも精度と引き換えなので、検証してから利用者に確認する
- [解決 2026-12-17] お手本データ(`references.ts` の読み込み)は、一度失敗すると失敗した Promise をキャッシュしたままになり、ページを読み込み直すまで比較画面が開けない。オフライン対応のときに、失敗したらキャッシュから消す
- [解決 2026-12-17] `features.ts` が `web/public/motions/pitching.json` を import していて、開発サーバーで「public の中のファイルは JavaScript から import できない」という警告が出る(動作はする)。`src` に移すか、fetch で読む
- [解決 2026-12-17] 足着地を2段目の範囲の最初のコマに手で直すと、「範囲の中にありません」というわかりにくいエラーになる(`rep.ts` の `plant > 0`)
- [解決 2026-12-17] 100人全部をキャッシュする。お手本データは 100人で約 6.6MB。オフライン用にすべてキャッシュするか、体格の近い選手だけにするかを決める
- [解決 2026-12-17] 打撃の OBP データは利用者の承認でダウンロードした。頭(鼻)の点はなかった → 頭の移動量は「参考」(自分の値だけ)
- [未確認] OBP の `stride_length`(POI)の定義。真横 2D の踏み出し幅との相関は r=0.59 にとどまる
- [ステップ3の残り・動画を撮ったとき] 分割・キーフレームの正解は動画2本・8回分(889 投球5球、890 素振り3スイング)で、検証計画の目安(3本・15球程度)に足りない。特に打撃のインパクト(肩の幅のルール)は3スイングでしか確かめていない。新しい動画を撮ったら `make_review_sheets.py` で正解を足して採点し直す(ステップ8の打撃対応の前が目安)
- [ステップ8の残り] 打撃のインパクト・足着地の正解は 890 の素振り3スイングだけ。左打ちの撮影は未検証。素振りの動画を撮ったら正解を足して採点し直す
- [未確認] 打撃のお手本(OBP)はマシンの球を打ったときの動き。素振りとの系統的な違いの大きさは未確認(画面に注記した)
- [ステップ6以降] 正解の画像は自動検出を真ん中に置いたので、答えが自動検出に寄っているおそれがある。修正画面でずれを直した記録(keyFrames の手修正の有無)が集まったら、それでも精度を確かめる
- [解決 2026-12-16] 撮影fpsはブラウザ内で MP4 から読める。HEVC・回転は PC の Chrome・スマホの Chrome とも問題なし
- [ステップ3以降] 人物が画面の約1/3の高さと小さい(889/890)。精度が足りなければ、人物の周りを切り出して推論する(ImageProcessingOptions.regionOfInterest)か、近づいて撮る
- [解決 2026-12-16] 889 は投球、890 は素振り(動画のコマで確認)
- [ステップ3] 動作の途中から推定を始めると人を見失いやすい(889 #2291〜#2299 を単独で推定すると 9コマ中4コマしか検出できず、動画の頭から追跡したときは検出できていた)。2段目の解析は、動作の前の静止区間から始める(設計書の「前1.0秒」)
- [ステップ3] 右手首・右肘は visibility が低いコマが多い(26〜31%)。リリース・インパクトの検出や肘の指標で問題になるかもしれない。heavy モデルとの比較が必要
- [ステップ3] 生の座標に単発の飛び(左右の取り違えなど)がある(889 の 17.6 秒付近の膝角度など)。One Euro では取れないので、必要なら外れ値を除く処理(中央値フィルタなど)を検討する
- [解決 2026-12-16] スケールと向きは簡易版(範囲内で最も静かな0.3秒・範囲の最初と最後の腰の移動)。1球の分割と足着地の検出ができたら、設計書どおりの定義に直す。動画全体を範囲にすると向きの判定が当てにならない(889 の全体では「左」、1球では「右」と出た)→ `analyze` に足着地を渡せば設計書どおりになる
- [未確認] Worker は MediaPipe にファイル時刻(30fps)のタイムスタンプを渡している。VIDEO モードに内部の平滑化があるか、その場合にスロー動画の時刻で効き方が変わるかは未確認。実時間を渡すかどうかはステップ3以降で検討する
- [ステップ1の残り・任意] スマホでの GPU の名前・1コマあたりの時間は未記録。速度が問題になったら測る
- [同梱しないので保留] MediaPipe モデルのモデルカード(PDF)本文のライセンス記載は未読。HF の表記は Apache-2.0。同梱するならステップ7で確認する
- [解決 2026-12-16] OBP は 120Hz に間引いて保存した(自分の動画の撮影 120fps と一致)。240fpsなど別設定で撮る場合のみ再検討
- [解決 2026-12-16] F4 と比較アルゴリズム章の幅の書き方の違い → 平均は上位5名、幅は上位20名(利用者の確認)
- [解決 2026-12-16] 区間で測る特徴量の代表値 → 2時点と膝の伸び
- [解決 2026-12-17] 打撃の「体幹の傾き」は投手方向へ倒れると正(投球の前傾と同じ式)
- [環境] Windows Application Control が未署名のネイティブ `.node` をブロックする。今後ネイティブ部品を含む npm パッケージ・Python パッケージを追加するときは、動くか先に確認する(Python は numpy 等の導入時に要確認)
- [ステップ6の残り・手持ちの動画を撮ったとき] 新しい揺れの判定(足上げ前の0.5秒)を手持ち撮影の動画で確かめる。基準 0.1 は仮置き
- [解決 2026-12-17] 解析の状態はメモリにだけあるので、ページを読み込み直すと消える(書き出した analysis.json から戻せる)。IndexedDB への保存で解消する
