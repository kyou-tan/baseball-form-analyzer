// 推定した全コマの座標を JSON にまとめる(ステップ2: Python で分析するための書き出し)。
// DOM に依存しない純粋な関数だけを置く。ファイルの保存は画面側(ui/)で行う。
//
// 書き出したファイルは個人の動作データなので、名前は .gitignore で除外される *.pose.json にする。

import { CONFIG, type PoseModel } from '../analysis/config'
import { realTimeScale } from '../video/frames'
import type { Mp4Info } from '../video/mp4'
import { LANDMARK_COUNT, LANDMARK_STRIDE, type DelegatePreference, type PoseFrame } from './messages'

/** MediaPipe Pose Landmarker の 33 点の名前(番号順) */
export const LANDMARK_NAMES = [
  'nose', 'l_eye_inner', 'l_eye', 'l_eye_outer', 'r_eye_inner', 'r_eye', 'r_eye_outer',
  'l_ear', 'r_ear', 'mouth_l', 'mouth_r',
  'l_shoulder', 'r_shoulder', 'l_elbow', 'r_elbow', 'l_wrist', 'r_wrist',
  'l_pinky', 'r_pinky', 'l_index', 'r_index', 'l_thumb', 'r_thumb',
  'l_hip', 'r_hip', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle',
  'l_heel', 'r_heel', 'l_foot_index', 'r_foot_index',
] as const

export const POSE_EXPORT_FORMAT = 'baseball-form-analyzer/pose'
export const POSE_EXPORT_VERSION = 1

/** 1コマ分。点は [x, y, z, visibility] の 33 個 */
export interface ExportFrame {
  /** コマ番号(0 始まり、表示順) */
  i: number
  /** ファイル上の時刻(秒) */
  t_file: number
  /** 実時間(秒)= t_file × realTimeScale */
  t_real: number
  /** 画像座標。x, y は 0〜1(回転後の表示の向き)。人がいなければ null */
  lm: number[][] | null
  /** 3D ワールド座標(m、腰の中点が原点)。人がいなければ null */
  world: number[][] | null
  /** 推論時間(ms) */
  infer_ms: number
}

export interface PoseExport {
  format: typeof POSE_EXPORT_FORMAT
  version: typeof POSE_EXPORT_VERSION
  created_at: string
  source: {
    file_name: string
    codec: string
    rotation_deg: number
    /** 回転後の表示サイズ(px)。x・y をピクセルに直すときに使う(縦横比の補正) */
    display_width: number
    display_height: number
    frame_count: number
    duration_sec: number
    file_fps: number
    /** 撮影fps。読めなければ null */
    capture_fps: number | null
    /** 実時間 = ファイル時刻 × この値 */
    real_time_scale: number
  }
  pose: {
    model: PoseModel
    delegate: DelegatePreference
    input_long_side: number
    min_pose_detection_confidence: number
    min_pose_presence_confidence: number
    min_tracking_confidence: number
    landmark_names: readonly string[]
  }
  /** 推定したコマの範囲(両端を含む) */
  range: { first_frame: number; last_frame: number }
  /** 何コマごとに推定したか(1 = 全コマ。2段解析の1段目と、2026-12-19 からは2段目も間引く)。無ければ 1 として読む */
  frame_step: number
  /** 範囲内で取り出せなかったコマの番号 */
  missing_frames: number[]
  frames: ExportFrame[]
}

export interface BuildExportInput {
  fileName: string
  info: Mp4Info
  displayWidth: number
  displayHeight: number
  model: PoseModel
  delegate: DelegatePreference
  firstFrame: number
  lastFrame: number
  /** 省略時 1 */
  frameStep?: number
  poses: Iterable<PoseFrame>
  missingFrames: number[]
  now?: Date
}

/** 小数点以下 digits 桁に丸める(ファイルを小さくするため。MediaPipe の精度より十分細かい) */
export function roundTo(x: number, digits: number): number {
  if (!Number.isFinite(x)) return x
  const k = 10 ** digits
  return Math.round(x * k) / k
}

/** Float32Array(33点 × 4)を [[x, y, z, v], ...] に直す */
export function unpackLandmarks(packed: Float32Array | null, digits: number): number[][] | null {
  if (!packed) return null
  if (packed.length !== LANDMARK_COUNT * LANDMARK_STRIDE) throw new Error(`点の数が違います: ${packed.length}`)
  const out: number[][] = []
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const o = i * LANDMARK_STRIDE
    out.push([roundTo(packed[o], digits), roundTo(packed[o + 1], digits), roundTo(packed[o + 2], digits), roundTo(packed[o + 3], 3)])
  }
  return out
}

export function buildPoseExport(input: BuildExportInput): PoseExport {
  const v = input.info.video
  const scale = realTimeScale(v.fileFps, input.info.captureFps)
  const digits = CONFIG.export.coordDigits
  const frames = Array.from(input.poses)
    .filter((p) => p.frameIndex >= input.firstFrame && p.frameIndex <= input.lastFrame)
    .sort((a, b) => a.frameIndex - b.frameIndex)
    .map(
      (p): ExportFrame => ({
        i: p.frameIndex,
        t_file: roundTo(p.ptsSec, 6),
        t_real: roundTo(p.ptsSec * scale, 6),
        lm: unpackLandmarks(p.landmarks, digits),
        world: unpackLandmarks(p.worldLandmarks, digits),
        infer_ms: roundTo(p.inferMs, 1),
      }),
    )
  return {
    format: POSE_EXPORT_FORMAT,
    version: POSE_EXPORT_VERSION,
    created_at: (input.now ?? new Date()).toISOString(),
    source: {
      file_name: input.fileName,
      codec: v.codec,
      rotation_deg: v.rotationDeg,
      display_width: input.displayWidth,
      display_height: input.displayHeight,
      frame_count: v.frameCount,
      duration_sec: roundTo(v.durationSec, 6),
      file_fps: roundTo(v.fileFps, 6),
      capture_fps: input.info.captureFps,
      real_time_scale: roundTo(scale, 9),
    },
    pose: {
      model: input.model,
      delegate: input.delegate,
      input_long_side: CONFIG.pose.inputLongSide,
      min_pose_detection_confidence: CONFIG.pose.minPoseDetectionConfidence,
      min_pose_presence_confidence: CONFIG.pose.minPosePresenceConfidence,
      min_tracking_confidence: CONFIG.pose.minTrackingConfidence,
      landmark_names: LANDMARK_NAMES,
    },
    range: { first_frame: input.firstFrame, last_frame: input.lastFrame },
    frame_step: input.frameStep ?? 1,
    missing_frames: input.missingFrames,
    frames,
  }
}

/**
 * 書き出しファイル名。.gitignore の *.pose.json に当たる名前にする。
 * 例: 889.mp4 を lite で全コマ → 889.lite.pose.json、一部の範囲 → 889.lite.f120-479.pose.json、
 *     12コマごとに間引いて全体 → 889.lite.s12.pose.json
 */
export function exportFileName(videoName: string, model: PoseModel, firstFrame: number, lastFrame: number, frameCount: number, frameStep = 1): string {
  const base = videoName.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '_') || 'video'
  const whole = firstFrame === 0 && lastFrame === frameCount - 1
  return `${base}.${model}${frameStep > 1 ? `.s${frameStep}` : ''}${whole ? '' : `.f${firstFrame}-${lastFrame}`}.pose.json`
}
