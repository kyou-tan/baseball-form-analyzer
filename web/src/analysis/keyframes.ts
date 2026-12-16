// キーフレームの検出(2段解析の2段目。Python の formlab/keyframes.py と同じ計算)。
//
// 探す順番(先に一番はっきりした山を見つけ、その前後を探す):
//   1. 基準: 区間の中で手首の速さが最大のコマ(投球は右手首、打撃は両手首の平均)
//   2. 足着地: 基準より前で、前足(左)のかかと・つま先の低い方が「基準のときの高さ」近くまで下がり、止まった最初のコマ
//   3. 足上げ最高点: 足着地より前で、左膝が最も高いコマ
//   4. リリース: 足着地の後で、右手首の前方向の速さが最大のコマ
//      インパクト: 足着地の後で、両肩の見かけの幅が最大になってから impactShoulderRatio 倍まで狭まったコマ
// 座標は平滑化した画像のピクセル座標(y は下が正)、長さはスケール(構えの体幹長)で割る。

import { CONFIG } from './config'
import { bodyScale } from './normalize'
import { hipMid, L_FOOT_INDEX, L_HEEL, L_KNEE, L_SHOULDER, L_WRIST, NOSE, R_SHOULDER, R_WRIST, type Pts } from './points'
import type { PoseData } from './poseData'
import { movingMean } from './segment'
import { cleanPoints } from './smoothing'
import { nanArgmax, nanMean, nanMedian } from './stats'

export type MotionKind = 'pitching' | 'batting'

/** 1球のキーフレーム。値はコマ番号(見つからなければ null) */
export interface Keyframes {
  motion: MotionKind
  peakKnee: number | null
  footPlant: number | null
  release: number | null
  impact: number | null
  /** 参考: 右手首が鼻より前に出た最初のコマ */
  wristPassesHead: number | null
  /** 基準にした手首の速さが最大のコマ */
  anchor: number | null
  scale: number
  direction: 1 | -1
  notes: string[]
}

type XY = { x: ArrayLike<number>; y: ArrayLike<number> }

/** 軌跡の速度(中心差分、単位/秒)。端は片側差分 */
export function velocity(track: XY, t: ArrayLike<number>): { x: Float64Array; y: Float64Array } {
  const n = t.length
  const vx = new Float64Array(n).fill(NaN)
  const vy = new Float64Array(n).fill(NaN)
  for (let i = 1; i < n - 1; i++) {
    const dt = t[i + 1] - t[i - 1]
    vx[i] = (track.x[i + 1] - track.x[i - 1]) / dt
    vy[i] = (track.y[i + 1] - track.y[i - 1]) / dt
  }
  if (n >= 2) {
    vx[0] = (track.x[1] - track.x[0]) / (t[1] - t[0])
    vy[0] = (track.y[1] - track.y[0]) / (t[1] - t[0])
    vx[n - 1] = (track.x[n - 1] - track.x[n - 2]) / (t[n - 1] - t[n - 2])
    vy[n - 1] = (track.y[n - 1] - track.y[n - 2]) / (t[n - 1] - t[n - 2])
  }
  return { x: vx, y: vy }
}

const norm = (v: { x: Float64Array; y: Float64Array }) => v.x.map((x, i) => Math.hypot(x, v.y[i]))

/** 2点のうち、各コマで画像の下にある(y が大きい)方。片方が欠けたらもう片方、両方欠けたら NaN */
export function lowestPoint(a: XY, b: XY): { x: Float64Array; y: Float64Array } {
  const n = a.x.length
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const ya = Number.isNaN(a.y[i]) ? -Infinity : a.y[i]
    const yb = Number.isNaN(b.y[i]) ? -Infinity : b.y[i]
    const useA = ya >= yb
    x[i] = useA ? a.x[i] : b.x[i]
    y[i] = useA ? a.y[i] : b.y[i]
  }
  return { x, y }
}

const pt = (p: Pts, j: number): XY => ({ x: p.x[j], y: p.y[j] })

/**
 * 1球分のデータからキーフレームを検出する。search は基準を探す範囲(添字 [lo, hi))。
 * smoothPx を渡すと平滑化をやり直さない(rep.ts で正規化と共用するため)
 */
export function detectKeyframes(pose: PoseData, motion: MotionKind, search?: [number, number], smoothPx?: Pts): Keyframes {
  const kc = CONFIG.keyframes
  const t = pose.tReal
  const n = t.length
  const fps = pose.fpsReal
  const kf: Keyframes = {
    motion,
    peakKnee: null,
    footPlant: null,
    release: null,
    impact: null,
    wristPassesHead: null,
    anchor: null,
    scale: NaN,
    direction: 1,
    notes: [],
  }
  const xy = smoothPx ?? cleanPoints(pose.xy, pose.vis, t, true)
  const [lo, hi] = search ?? [0, n]
  try {
    kf.scale = bodyScale(xy, t, CONFIG.smoothing.scaleWindowSec, 0, hi).scale
  } catch {
    kf.notes.push('スケールが測れない')
    return kf
  }
  const sc = kf.scale

  // 1. 基準: 手首の速さが最大
  const wrists = motion === 'pitching' ? [R_WRIST] : [L_WRIST, R_WRIST]
  const speeds = wrists.map((j) => norm(velocity(pt(xy, j), t)))
  const wristSpeed = new Float64Array(n).map((_, i) => nanMean(speeds.map((s) => s[i])))
  const anchor = nanArgmax(wristSpeed, lo, hi)
  if (anchor === null) {
    kf.notes.push('手首の速さが求められない')
    return kf
  }
  kf.anchor = pose.frame[anchor]

  // 向き: 区間の最初と基準の腰の中点の移動方向
  const hm = hipMid(xy)
  const ok: number[] = []
  for (let i = 0; i <= anchor; i++) if (Number.isFinite(hm.x[i])) ok.push(i)
  kf.direction = ok.length < 2 || hm.x[ok[ok.length - 1]] >= hm.x[ok[0]] ? 1 : -1
  const d = kf.direction

  // 2. 足着地
  const ankle = lowestPoint(pt(xy, L_HEEL), pt(xy, L_FOOT_INDEX))
  const ankSpeed = movingMean(norm(velocity(ankle, t)).map((v) => v / sc), t, kc.footSpeedSmoothSec)
  const k = Math.round(kc.groundRefSec * fps)
  const groundY = nanMedian(ankle.y, anchor, anchor + k + 1)
  const first = Math.max(0, anchor - Math.round(kc.plantSearchSec * fps))
  let plant: number | null = null
  if (Number.isFinite(groundY)) {
    let start = first
    const liftMin = motion === 'batting' ? kc.footLiftedBatting : kc.footLifted
    for (let i = first; i < anchor; i++) {
      if ((groundY - ankle.y[i]) / sc > liftMin) {
        start = i
        break
      }
    }
    for (let i = start; i <= anchor; i++) {
      const near = (groundY - ankle.y[i]) / sc < kc.footGroundTol
      if (near && ankSpeed[i] < kc.footStopSpeed) {
        plant = i
        break
      }
    }
  }
  if (plant === null) kf.notes.push('足着地が見つからない')
  else kf.footPlant = pose.frame[plant]

  // 3. 足上げ最高点
  const end = plant ?? anchor
  const kneeH = xy.y[L_KNEE].map((y) => -y)
  const pk = nanArgmax(kneeH, end - Math.round(kc.kneeSearchSec * fps), end)
  if (pk !== null) kf.peakKnee = pose.frame[pk]

  // 4. リリース / インパクト
  const after = plant ?? lo
  const winEnd = Math.min(hi, after + Math.round(kc.releaseSearchSec * fps) + 1)
  if (motion === 'pitching') {
    const vx = velocity(pt(xy, R_WRIST), t).x.map((v) => v * d)
    const rel = nanArgmax(vx, after, winEnd)
    if (rel !== null) kf.release = pose.frame[rel]
    for (let i = after; i < winEnd; i++) {
      const ahead = (xy.x[R_WRIST][i] - xy.x[NOSE][i]) * d
      const prev = i > 0 ? (xy.x[R_WRIST][i - 1] - xy.x[NOSE][i - 1]) * d : NaN
      if (ahead > 0 && (i === 0 || !(prev > 0))) {
        kf.wristPassesHead = pose.frame[i]
        break
      }
    }
  } else {
    const imp = shoulderTurn(xy, after, winEnd, Math.round(kc.impactMaxSearchSec * fps), kc.impactShoulderRatio)
    if (imp === null) kf.notes.push('インパクトが見つからない(肩の幅が狭まらない)')
    else kf.impact = pose.frame[imp]
  }
  return kf
}

/**
 * [start, end) で、両肩の見かけの幅が最大になってから ratio 倍まで狭まったコマ(添字)。見つからなければ null。
 * 幅の符号は、最大を探す範囲の最初の 1/4 の中央値の向きにそろえる(2026-12-17 ステップ8: 範囲全体の中央値だと、
 * 速いスイングで範囲の後半に肩が回りきって幅が負になり、符号を取り違えた。OBP 677スイングで検出 135 → 667)
 */
export function shoulderTurn(xy: Pts, start: number, end: number, maxSearch: number, ratio: number): number | null {
  const raw = xy.x[L_SHOULDER].map((x, i) => x - xy.x[R_SHOULDER][i])
  const headMed = nanMedian(raw, start, start + maxSearch)
  if (Number.isNaN(headMed)) return null
  const firstMed = nanMedian(raw, start, start + Math.max(1, Math.floor(Math.min(maxSearch, raw.length - start) / 4)))
  const sign = (Number.isNaN(firstMed) ? headMed : firstMed) >= 0 ? 1 : -1
  const w = raw.map((v) => v * sign)
  const m = nanArgmax(w, start, start + maxSearch)
  if (m === null || !(w[m] > 0)) return null
  const target = ratio * w[m]
  for (let i = m + 1; i < Math.min(end, w.length); i++) {
    if (w[i] < target) {
      const prev = w[i - 1]
      return Number.isFinite(prev) && Math.abs(prev - target) <= Math.abs(w[i] - target) ? i - 1 : i
    }
  }
  return null
}
