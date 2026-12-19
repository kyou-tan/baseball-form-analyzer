// 判定の閾値などの初期値(仮置き)をここにまとめる。
// 実際の動画で検証してから見直す(設計書「精度の検証計画」)。
// 値を追加するときは、根拠(仮置きか、検証済みか)をコメントに書く。

export type PoseModel = 'lite' | 'full' | 'heavy'

export const CONFIG = {
  pose: {
    /** 既定のモデル。設計書: 最初は lite で確認し、足りなければ full / heavy */
    defaultModel: 'lite' as PoseModel,
    /**
     * モデルファイルの配布元(Google)。リポジトリには入れず実行時に読み込む(2026-12-16 利用者の判断)。
     * 同梱するかはステップ7(オフライン対応)で決める。
     */
    modelUrls: {
      lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
      full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
      heavy: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task',
    } satisfies Record<PoseModel, string>,
    /** MediaPipe の検出・追跡の確信度(ライブラリの既定値 0.5。仮置き) */
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    /**
     * 推論に渡す画像の長辺(px)。1080p をそのまま Worker に渡すと転送が重いので縮小する。
     * MediaPipe は内部で 256x256 程度に縮小するため、精度への影響は小さい見込み(仮置き・未検証)
     */
    inputLongSide: 960,
  },
  draw: {
    /** この visibility 未満の点は描かない(設計書「欠損扱い」の初期値 0.5。仮置き) */
    minVisibility: 0.5,
  },
  video: {
    /** コマ間隔が中央値の何倍を超えたらコマ落ちの候補とするか(仮置き) */
    gapFactor: 1.5,
    /** シーク後にコマが表示されるのを待つ上限(ms) */
    seekTimeoutMs: 3000,
    /**
     * ブラウザが返したコマの時刻と MP4 の時刻表の差が、この値(秒)以内なら一致とみなす。
     * 時刻表の1単位は 1/90000 秒。ブラウザは マイクロ秒単位に丸めるため 1ms あれば十分(仮置き)
     */
    frameMatchToleranceSec: 0.001,
    /** 再生方式で Worker の処理待ちがこのコマ数を超えたら一時停止する(仮置き) */
    playModeMaxQueue: 4,
  },
  /** 平滑化(Python の prep/config.py と同じ値にする。JS への移植はステップ6) */
  smoothing: {
    /** この visibility 未満の点は欠損扱い(設計書の初期値 0.5。仮置き) */
    visibilityMin: 0.5,
    /** 線形補間で埋める欠損の最大の長さ(実時間 秒。仮置き) */
    interpMaxGapSec: 0.1,
    /**
     * 平滑化の方式。2026-12-16 ステップ5で One Euro から 2次 Butterworth の前後両方向(filtfilt、遅れ 0)に変えた。
     * 遮断周波数 12Hz(実時間)。お手本(OBP)にも同じ平滑化をかけてある(prep/tune_smoothing.py。仮置き)
     */
    method: 'butterworth' as 'butterworth' | 'oneEuro',
    butterworth: { cutoffHz: 12.0 },
    /**
     * One Euro Filter(比較用。時間は実時間の秒、座標はピクセル)。既定値 1.0 / 0.0 / 1.0 では速い動きで約60ms遅れたため
     * beta を 0.01 にした(2026-12-16 ステップ2、prep/tune_one_euro.py。仮置き)
     */
    oneEuro: { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 },
    /** スケール(体幹長)を測る静止区間の長さ(実時間 秒。設計書の値) */
    scaleWindowSec: 0.3,
    /**
     * 投球方向(画像の左右どちらへ投げたか)を、足着地のこの秒数前(実時間)から足着地までの腰の移動で決める。
     * 範囲の最初のコマからにすると、前の球のあとに歩いて戻る途中が入ったときに逆になる(2026-12-19、動画912)
     */
    directionSec: 1.0,
  },
  /**
   * 1球の分割(2段解析の1段目。Python の prep/config.py の segment と同じ値。ステップ3、すべて仮置き)
   * 速さは px/秒、時間は実時間 秒
   */
  segment: {
    /** 分割に使う点(MediaPipe の番号)。設計書は右手首(16) */
    points: [16] as number[],
    /**
     * 1段目の走査の間隔(実時間 秒)。撮影120fpsで 12コマごと = 実時間10fps(設計書「1段目の走査」)。
     * Python は 12コマ固定。アプリでは撮影fps × この値を四捨五入したコマ数ごとにする(2026-12-16 ステップ6)
     */
    stage1IntervalSec: 0.1,
    /** 1段目のモデル(設計書: lite) */
    stage1Model: 'lite' as PoseModel,
    /** 2段目のモデル(2026-12-16 ステップ3で heavy に決めた。lite では足上げ最高点・インパクトが基準外) */
    stage2Model: 'heavy' as PoseModel,
    /**
     * 2段目の推定の間隔(実時間 秒)。撮影120fpsで 2コマごと = 実時間60fps。間のコマは直線で補う(poseData.ts の fillFrames)。
     * 2026-12-19: 全コマだとスマホで目標(1球30秒)を超えたため。889・890 の 8回分で、キーフレームは基準(±8コマ)内、
     * 指標の差はお手本の幅の 0.17 倍以内(decisions.md)
     */
    stage2IntervalSec: 1 / 60,
    /** 右手首の単発の飛び(A→B→A)とみなす移動量(画像の高さに対する比) */
    despikeJump: 0.05,
    /** 速さをならす移動平均の幅(秒) */
    smoothSec: 0.3,
    /** 候補: 動きが中央値のこの倍を超えるところ(設計書: 5倍) */
    activeFactor: 5.0,
    /** 静止: 動きが中央値のこの倍を下回るところ */
    quietFactor: 2.0,
    /** 静止区間の最短の長さ(設計書: 0.5秒以上の静止で区切る) */
    stillSec: 0.5,
    /** 静止区間に欠けをはさんでよいが、静止のコマがこの割合以上を占めること */
    stillMinQuietRatio: 0.5,
    /**
     * 後ろが静止区間でなく動画の終わりでも、動きの山から動画の終わりまでこの秒数以上あれば採用する
     * (投げ終わって動き続けたまま撮影を止めた動画。2026-12-17 ステップ6、仮置き)
     */
    endEdgeMinTailSec: 0.5,
    /** 採用する候補の山の高さ(中央値の倍) */
    minPeakFactor: 5.0,
    /** 区間の体の大きさが動画全体の中央値のこの倍を超える(または 1/この倍 未満)候補を外す */
    sizeRatioMax: 1.4,
    /** 2段目の範囲: 分割した区間の前・後(秒。設計書は前1.0秒、889 で足上げが手首より約1秒前に始まるので 2.0秒) */
    stage2BeforeSec: 2.0,
    stage2AfterSec: 0.5,
  },
  /** キーフレームの検出(2段目。Python の keyframes と同じ値。長さはスケール比、時間は実時間 秒。すべて仮置き) */
  keyframes: {
    /** 足着地を探す範囲: 基準(手首の速さ最大)の何秒前から */
    plantSearchSec: 1.5,
    /** 地面の高さ: 基準からこの秒数の間の、前足(かかと・つま先の低い方)の高さの中央値 */
    groundRefSec: 0.05,
    /** 足が上がっているとみなす高さ(地面より上) */
    footLifted: 0.3,
    /**
     * 打撃の「足が上がっている」高さ(2026-12-17 ステップ8)。OBP 打撃の打者は前足を体幹長の 0.3倍以上上げるのが約半分で、
     * 上げ幅の小さい打者は着地を 1秒以上早く判定した。0.15 で OBP の接地(fp_10)との差が中央値 +14ms・±66.7ms 以内 87%。
     * 890 の正解3スイングも基準内(仮置き)
     */
    footLiftedBatting: 0.15,
    /** 着地とみなす高さ(地面からこの範囲) */
    footGroundTol: 0.1,
    /** 着地とみなす前足の速さ(スケール比/秒。正解で 1.5 → 2.0 に調整)と、速さをならす幅(秒) */
    footStopSpeed: 2.0,
    footSpeedSmoothSec: 0.03,
    /** 足上げ最高点を探す範囲: 足着地の何秒前から */
    kneeSearchSec: 1.5,
    /** リリース・インパクトを探す範囲: 足着地から何秒後まで */
    releaseSearchSec: 0.5,
    /** インパクト(打撃): 両肩の見かけの幅の最大を探す秒数と、狭まったとみなす割合 */
    impactMaxSearchSec: 0.4,
    impactShoulderRatio: 0.4,
  },
  /**
   * 手持ちの揺れの判定(設計書「判定の初期値」。2026-12-16 ステップ6。手持ちの動画では未検証・仮置き)
   * 足上げ最高点(打撃は足着地。打撃では足上げ最高点を検出しないため。2026-12-17 ステップ8)の windowSec 前〜
   * 足上げ最高点(軸足が確実に地面に着いている区間)に、軸足(右足首 28)が
   * 区間の最初の refSec 秒の位置からスケールの maxMove 倍を超えて動いたら「参考値」にして平均から外す。
   * 設計書の「動作開始〜足着地」では、三脚で撮った 889 でも踏み出し中の推定の飛びや軸足の実際の動きで
   * 5球中2球が参考値になったため、区間を変えた(利用者が承認。decisions.md)
   */
  shake: {
    point: 28,
    windowSec: 0.5,
    refSec: 0.1,
    maxMove: 0.1,
  },
  /** 自分とお手本の比較(Python の prep/config.py の compare と同じ値。JS への移植はステップ6。すべて仮置き) */
  compare: {
    /** 体格の近い順に、平均(骨格アニメーション・特徴量)に使う人数と、幅(標準偏差)に使う人数 */
    nMean: 5,
    nWidth: 20,
    /** 差なし: 標準化した差の絶対値がこの値以下(設計書の初期値) */
    noDiffZ: 1.0,
    /** 球速との相関の絶対値がこの値未満の指標は順位づけに使わない(設計書の初期値) */
    minAbsR: 0.2,
    /** 強調する上位の数 */
    topN: 3,
    /** 再現性の課題: 自分の球ごとの標準偏差がお手本の幅のこの倍を超える */
    repeatSdRatio: 0.5,
    /** 時間合わせ: キーフレームの間を直線で伸び縮み(DTW は検証で改善が確かめられず使わない。decisions.md) */
    align: 'keyframe' as 'keyframe' | 'dtw',
    /**
     * 共通の時間軸: 最初のキーフレーム(投球は足上げ最高点、打撃は足着地)の何秒前から、最後のキーフレーム
     * (リリース・インパクト)の何秒後まで。打撃の 0.5秒は踏み出しが入るように(OBP 打撃の記録は足着地の 0.46秒前〜。
     * 2026-12-17 ステップ8、仮置き)
     */
    timeline: {
      pitching: { beforeSec: 0.3, afterSec: 0.3 },
      batting: { beforeSec: 0.5, afterSec: 0.3 },
    },
    /** 共通の時間軸の刻み(秒。120Hz) */
    gridDt: 1 / 120,
    /** 区間ごとの角度の差・角度グラフに使う系列(肘は腕が撮影面から外れて見かけが変わるので入れない) */
    phaseSeries: ['front_knee_angle', 'trunk_tilt'] as Array<'front_knee_angle' | 'trunk_tilt'>,
  },
  export: {
    /**
     * 書き出す座標(x, y, z)の小数点以下の桁数。0〜1 の座標で 1e-5 は 1080px の 0.01px 相当。
     * 推定の揺れ(数px)より十分細かい(仮置き)。visibility は 3 桁
     */
    coordDigits: 5,
  },
} as const
