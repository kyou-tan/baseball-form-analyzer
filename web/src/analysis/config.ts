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
} as const
