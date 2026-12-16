# お手本データ(OBP 由来)

このフォルダのデータは **The OpenBiomechanics Project(OBP)** のデータを加工したものです。
ライセンスは元データと同じ **CC BY-NC-SA 4.0**(表示・非営利・継承)です。条件は同じフォルダの [LICENSE](LICENSE) を見てください。
アプリのコードのライセンス(MIT)とは別です。

## 出典

- The OpenBiomechanics Project, Driveline Baseball Research and Development(<https://openbiomechanics.org>)
- リポジトリ: <https://github.com/drivelineresearch/openbiomechanics>(コミット `331af0d196437cfc28c011a859a45543291099b5`)
- データ(投球): GitHub Releases `dataset-v1` の `pitching_landmarks.zip`(関節中心の 3D 座標、360Hz)、`baseball_pitching/data/metadata.csv`、`baseball_pitching/data/poi/poi_metrics.csv`
- データ(打撃): GitHub Releases `dataset-v1` の `hitting_landmarks.zip`(関節中心の 3D 座標、360Hz)、`baseball_hitting/data/metadata.csv`、`baseball_hitting/data/poi/poi_metrics.csv`
- 取得日: 投球 2026-12-16、打撃 2026-12-17

## 加工の内容(元データからの変更点): 投球

作成スクリプト: `prep/build_references.py`(処理は `prep/formlab/obp.py`・`prep/formlab/features.py`)

1. 関節中心 12 点(両肩・両肘・両手首・両股関節・両膝・両足首)を、アプリが使う MediaPipe Pose の点に対応づけた。頭・かかと・つま先・手・胸郭・重心は含めていない
2. 3D 座標を、三塁側から見た真横の面に正射影して 2D にした(横 = 本塁方向が正、縦 = 下が正、単位 m)
3. 360Hz を 120Hz に間引いた(3 コマごと)。アプリが自分の動画にかけるのと同じ平滑化(2次 Butterworth、遮断周波数 12Hz、前後両方向)をかけた。値は小数 3 桁(1mm)に丸めた
4. 左投手は左右反転した: 投げ腕側の点を「右」、グラブ側・踏み出し足を「左」と呼び、3D では一塁方向(y)の符号を反転した。2D は反転しても形が変わらない。`mirrored: true` が反転した選手
5. 選手ごとに、球速がその選手の中央値に最も近い 1 球を代表として選んだ(`p_<選手>.json`)
6. 特徴量(踏み出し幅・前足の膝角度・体幹の前傾・足着地〜リリースの時間・肘)を、アプリと同じ式で計算した。選手ごとの平均と、球速(選手平均)との相関を加えた
7. 足上げ最高点・足着地(体重の 100%)・リリースなどのイベントの時刻は、OBP の値をミリ秒に直してそのまま使った

## 加工の内容(元データからの変更点): 打撃

作成スクリプト: `prep/build_references.py --motion batting`(処理は投球と同じファイル)

1. 関節中心 12 点(両肩・両肘・両手首・両股関節・両膝・両足首)を MediaPipe Pose の点に対応づけた。頭・かかと・つま先・バット・胸郭・重心は含めていない
2. 3D 座標を、打者の真横の面に正射影して 2D にした(横 = 投手方向が正、縦 = 下が正、単位 m)
3. 120Hz への間引き・平滑化・丸めは投球と同じ
4. 左打者は左右反転した: 捕手側(軸足側)の点を「右」、投手側(踏み出し足側)を「左」と呼び、3D では y の符号を反転した。`mirrored: true` が反転した選手
5. 選手ごとに、バットスピード(`bat_speed_mph_max_x`)がその選手の中央値に最も近い 1 スイングを代表として選んだ(`b_<選手>.json`)。元データの単位(インチ・ポンド)は m・kg に直した
6. 特徴量(ステップ幅・前足の膝角度・体幹の傾き・足着地〜インパクトの時間)を、アプリと同じ式で計算した。選手ごとの平均と、バットスピード(選手平均)との相関を加えた。頭の点がないので、頭の移動量は計算していない
7. 足着地は OBP の `fp_10_time`(前足に体重の 10% がかかった時刻。選手 JSON の `foot_plant_event`)を使った。インパクト(`events_ms.impact`)は、アプリと同じ検出ルール(両肩の見かけの幅が最大になってから 0.4 倍まで狭まった時刻)を足着地から当てて決めた(`impact_event: "rule"`)。見つからないスイングは OBP の `contact_time` を使った(`"contact"`)。OBP の `contact_time` は `events_ms.contact` にそのまま残した。足着地がコンタクトより後になっているスイングは、そのイベントを使わない

## ファイル

| ファイル | 内容 |
| --- | --- |
| `pitching/index.json` | 選手の一覧(身長 m・体重 kg・年齢・元の投げ腕・反転の有無・競技レベル・平均球速 mph・球数・代表球・特徴量の選手平均) |
| `pitching/p_<選手>.json` | 代表球の 120Hz の真横 2D 座標(m)、イベントの時刻(ms)、特徴量 |
| `pitching/correlations.json` | 特徴量(選手平均)と球速(選手平均)の相関係数 r・人数 n・95% 信頼区間 |
| `batting/index.json` | 選手の一覧(身長 m・体重 kg・年齢・元の打席・反転の有無・競技レベル・平均バットスピード mph・スイング数・代表スイング・特徴量の選手平均) |
| `batting/b_<選手>.json` | 代表スイングの 120Hz の真横 2D 座標(m)、イベントの時刻(ms)、特徴量 |
| `batting/correlations.json` | 特徴量(選手平均)とバットスピード(選手平均)の相関係数 r・人数 n・95% 信頼区間 |

## 注意

- 相関は主に大学生の選手(投球 100 人・打撃 98 人)での傾向で、因果関係を示すものではありません
- 打撃のデータは、マシンの球を実際に打ったときの動きです。アプリで撮る素振りとは条件が違います
- OBP は光学式マーカーの 3D 計測、アプリはスマホ映像からの 2D 推定です。計測方法が違うので、角度の値に系統的なずれが出ることがあります(どの程度かは未検証)
