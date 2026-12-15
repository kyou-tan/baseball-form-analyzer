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
     * One Euro Filter(時間は実時間の秒、座標はピクセル)。既定値 1.0 / 0.0 / 1.0 では速い動きで約60ms遅れたため
     * beta を 0.01 にした(2026-12-16 ステップ2、prep/tune_one_euro.py。仮置き)
     */
    oneEuro: { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 },
    /** スケール(体幹長)を測る静止区間の長さ(実時間 秒。設計書の値) */
    scaleWindowSec: 0.3,
  },
  export: {
    /**
     * 書き出す座標(x, y, z)の小数点以下の桁数。0〜1 の座標で 1e-5 は 1080px の 0.01px 相当。
     * 推定の揺れ(数px)より十分細かい(仮置き)。visibility は 3 桁
     */
    coordDigits: 5,
  },
} as const
