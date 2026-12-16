// 自分の1球(2段目の範囲)を、キーフレーム検出 → 平滑化 → 正規化 → 特徴量 → 揺れの判定まで通す
// (Python の formlab/rep.py と plots.analyze と同じ計算。揺れの判定はステップ6で追加)。
//
// 正規化は設計書どおり: スケール = 範囲の始め〜足着地で最も静かな区間の体幹長、向き = 構え → 足着地の腰の移動。
// キーフレームを手で直したとき(overrides)は、直した足着地で正規化し直す。

import { CONFIG } from './config'
import { pitchingFeatures } from './features'
import { detectKeyframes, type Keyframes, type MotionKind } from './keyframes'
import { bodyScale, facingDirection, normalize } from './normalize'
import { L_HIP, R_HIP, type Pts } from './points'
import type { PoseData } from './poseData'
import { cleanPoints } from './smoothing'
import { nanMedian, searchSorted } from './stats'

/** お手本(OBP)のイベント名。自分のキーフレームもこの名前で持つ */
export const KEY_EVENTS = ['peak_knee_height', 'foot_plant', 'ball_release'] as const
export type KeyEvent = (typeof KEY_EVENTS)[number]

/** キーフレームのコマ番号(手で直した値で上書きする) */
export type KeyFrameNumbers = Record<KeyEvent, number | null>

export interface ShakeResult {
  /** 軸足が構えの位置から動いた最大の量(スケール比)。測れなければ NaN */
  move: number
  /** 揺れが大きい(参考値)か */
  reference: boolean
  /** 測った区間(添字) */
  from: number
  to: number
}

export interface RepAnalysis {
  pose: PoseData
  /** 自動検出の結果 */
  detected: Keyframes
  /** 使ったキーフレーム(コマ番号。手で直した値を含む) */
  frames: KeyFrameNumbers
  /** 手で直したキーフレーム */
  manual: Partial<Record<KeyEvent, boolean>>
  /** 実時間(秒) */
  t: Float64Array
  /** 平滑化したピクセル座標(動画に骨格を重ねるとき・お手本を合わせるとき用) */
  smoothPx: Pts
  /** 平滑化 → 正規化した座標 */
  xy: Pts
  scale: number
  scaleWindow: [number, number]
  direction: 1 | -1
  /** キーフレーム → 添字 */
  index: Record<KeyEvent, number | null>
  features: Record<string, number>
  shake: ShakeResult
  notes: string[]
}

/** 2段目の範囲から、前後に足した余白を除いた「基準を探す範囲」(添字 [lo, hi))。1段目の間引きの分だけ広げる */
export function stage2Search(pose: PoseData): [number, number] {
  const sc = CONFIG.segment
  const fps = pose.fpsReal
  const step1 = Math.max(1, Math.round(fps * sc.stage1IntervalSec))
  const n = pose.frame.length
  const lo = Math.max(0, Math.round(sc.stage2BeforeSec * fps) - step1)
  const hi = Math.min(n, n - Math.round(sc.stage2AfterSec * fps) + step1)
  return [lo, hi]
}

/**
 * 揺れの判定: 足上げ最高点の windowSec 前〜足上げ最高点(軸足が確実に地面に着いている区間)に、
 * 軸足が区間の最初の refSec 秒の位置からどれだけ動いたか(スケール比)。三脚ならほぼ動かない前提
 */
export function shakeCheck(smoothPx: Pts, scale: number, peakKnee: number, fps: number): ShakeResult {
  const c = CONFIG.shake
  const j = c.point
  const from = Math.max(0, peakKnee - Math.round(c.windowSec * fps))
  const refEnd = from + Math.max(1, Math.round(c.refSec * fps))
  const x0 = nanMedian(smoothPx.x[j], from, refEnd)
  const y0 = nanMedian(smoothPx.y[j], from, refEnd)
  let move = NaN
  for (let i = from; i <= peakKnee; i++) {
    const d = Math.hypot(smoothPx.x[j][i] - x0, smoothPx.y[j][i] - y0) / scale
    if (Number.isFinite(d) && !(d <= move)) move = d
  }
  return { move, reference: move > c.maxMove, from, to: peakKnee }
}

const detectedFrames = (kf: Keyframes): KeyFrameNumbers => ({
  peak_knee_height: kf.peakKnee,
  foot_plant: kf.footPlant,
  ball_release: kf.release,
})

/** 1球を解析する。今は投球だけ(打撃の特徴量はステップ8) */
export function analyzeRep(pose: PoseData, motion: MotionKind = 'pitching', overrides: Partial<KeyFrameNumbers> = {}): RepAnalysis {
  if (motion !== 'pitching') throw new Error('打撃の比較はステップ8で作ります')
  const t = pose.tReal
  const smoothPx = cleanPoints(pose.xy, pose.vis, t, true)
  const detected = detectKeyframes(pose, motion, stage2Search(pose), smoothPx)
  const frames = { ...detectedFrames(detected) }
  const manual: Partial<Record<KeyEvent, boolean>> = {}
  for (const k of KEY_EVENTS) {
    const v = overrides[k]
    if (v !== undefined && v !== frames[k]) {
      frames[k] = v
      manual[k] = true
    }
  }
  const notes = [...detected.notes]
  if (frames.foot_plant === null) throw new Error(`足着地が見つからないので正規化できません(${notes.join('、')})`)

  const plant = searchSorted(pose.frame, frames.foot_plant)
  if (plant === 0 && pose.frame[0] === frames.foot_plant) {
    throw new Error(`足着地 #${frames.foot_plant} が範囲の最初のコマです。足着地より前のコマがないと解析できないので、あとのコマを選ぶか、前を広げた範囲で球を足してください`)
  }
  if (!(plant > 0 && plant < pose.frame.length) || pose.frame[plant] !== frames.foot_plant) {
    throw new Error(`足着地 #${frames.foot_plant} が範囲 #${pose.frame[0]}〜#${pose.frame[pose.frame.length - 1]} の中にありません`)
  }
  const { scale, window } = bodyScale(smoothPx, t, CONFIG.smoothing.scaleWindowSec, 0, plant)
  const before: number[] = []
  for (let i = 0; i <= plant; i++) if (!Number.isNaN(smoothPx.x[L_HIP][i]) && !Number.isNaN(smoothPx.x[R_HIP][i])) before.push(i)
  if (before.length < 2) throw new Error('足着地より前に腰の位置がありません')
  const direction = facingDirection(smoothPx, before[0], before[before.length - 1])
  const xy = normalize(smoothPx, scale, direction)

  const index = {} as Record<KeyEvent, number | null>
  for (const k of KEY_EVENTS) {
    const f = frames[k]
    if (f === null) index[k] = null
    else {
      const i = searchSorted(pose.frame, f)
      index[k] = i < pose.frame.length && pose.frame[i] === f ? i : null
    }
  }
  if (index.ball_release === null) notes.push('リリースが見つからない')
  const features = pitchingFeatures(xy, t, index.foot_plant, index.ball_release)
  const shake: ShakeResult =
    index.peak_knee_height === null
      ? { move: NaN, reference: false, from: 0, to: 0 }
      : shakeCheck(smoothPx, scale, index.peak_knee_height, pose.fpsReal)
  if (Number.isNaN(shake.move)) notes.push('軸足か足上げ最高点が見えず、揺れを測れない')
  return { pose, detected, frames, manual, t, smoothPx, xy, scale, scaleWindow: window, direction, index, features, shake, notes }
}
