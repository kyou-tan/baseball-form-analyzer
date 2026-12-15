// メインスレッド ⇔ 姿勢推定 Worker のメッセージの型。

import type { PoseModel } from '../analysis/config'

export type DelegatePreference = 'GPU' | 'CPU'

/** 1コマ分の推定結果。33点 × [x, y, z, visibility] を詰めた配列 */
export interface PoseFrame {
  frameIndex: number
  /** ファイル上の時刻(秒)。MP4 の時刻表の値 */
  ptsSec: number
  /** 画像座標(0〜1 に正規化。回転を反映した表示の向き)。人が見つからなければ null */
  landmarks: Float32Array | null
  /** 3D ワールド座標(m、腰の中点が原点)。人が見つからなければ null */
  worldLandmarks: Float32Array | null
  /** 推論にかかった時間(ms) */
  inferMs: number
}

export type ToWorker =
  | {
      type: 'init'
      model: PoseModel
      modelUrl: string
      wasmLoaderPath: string
      wasmBinaryPath: string
      delegate: DelegatePreference
    }
  | { type: 'reset' }
  | { type: 'detect'; frameIndex: number; ptsSec: number; bitmap: ImageBitmap }

export type FromWorker =
  | {
      type: 'ready'
      model: PoseModel
      /** 実際に使われた推論方式 */
      delegate: DelegatePreference
      /** GPU を試して失敗したときの理由 */
      gpuError: string | null
      /** Worker 内の OffscreenCanvas で WebGL2 が使えるか、と GPU の名前 */
      webgl2: boolean
      renderer: string | null
      initMs: number
    }
  | { type: 'result'; frame: PoseFrame; nonMonotonic: boolean }
  | { type: 'error'; message: string }

export const LANDMARK_COUNT = 33
export const LANDMARK_STRIDE = 4
