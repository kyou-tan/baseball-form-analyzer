// 1球(1スイング)ずつの分割(2段解析の1段目。Python の formlab/segment.py と同じ計算)。
//
// 設計書: 手首の速さが大きく跳ね上がる区間を1球の候補とし、前後の静止区間で区切る。
//   1. visibility の低い点を欠損にし、短い欠損を補間する(平滑化はしない。間引いたデータに平滑化は合わない)
//   2. 手首の軌跡から単発の飛び(A→B→A 型。左右の取り違えなど)を取り除く
//   3. 速さ(px/秒)を短い移動平均でならし、「動き」の系列にする
//   4. 静止区間 = 動きが「中央値 × quietFactor」未満の状態が stillSec 以上続くところ(短い欠けははさんでよい)
//   5. 動きが「中央値 × activeFactor」を超えたところを候補にし、前後の静止区間で区切る
//   6. 前後に静止区間がない候補・山が低い候補・体の大きさが違う候補(カメラに近づく歩き)を外す
//      (後ろが動画の終わりでも、山から終わりまで endEdgeMinTailSec 以上あれば採用する)

import { CONFIG } from './config'
import { trunkLength } from './normalize'
import type { PoseData } from './poseData'
import { cleanPoints } from './smoothing'
import { nanArgmax, nanMedian, searchSorted } from './stats'

export interface Segment {
  /** 開始・終了・山の添字(渡したコマ列の添字) */
  i0: number
  i1: number
  peak: number
  startFrame: number
  endFrame: number
  peakFrame: number
  /** 実時間(秒) */
  startT: number
  endT: number
  /** 動きの最大値 ÷ 中央値 */
  peakRatio: number
  accepted: boolean
  /** 外した理由(採用なら '') */
  reason: string
}

type XY = { x: Float64Array; y: Float64Array }

/** A→B→A 型の飛び(|AB| > jump、|BC| > jump、|AC| < 0.5 × min(|AB|, |BC|))の B を NaN にする */
export function despike(track: XY, jump: number): XY {
  const x = track.x.slice()
  const y = track.y.slice()
  const n = x.length
  for (let i = 1; i < n - 1; i++) {
    const ax = track.x[i - 1], ay = track.y[i - 1]
    const bx = track.x[i], by = track.y[i]
    const cx = track.x[i + 1], cy = track.y[i + 1]
    if ([ax, ay, bx, by, cx, cy].some(Number.isNaN)) continue
    const dab = Math.hypot(bx - ax, by - ay)
    const dbc = Math.hypot(cx - bx, cy - by)
    const dac = Math.hypot(cx - ax, cy - ay)
    if (dab > jump && dbc > jump && dac < 0.5 * Math.min(dab, dbc)) {
      x[i] = NaN
      y[i] = NaN
    }
  }
  return { x, y }
}

/** i 番目は i−1 → i の速さ(単位/秒)。先頭は NaN */
export function speed(track: XY, t: ArrayLike<number>): Float64Array {
  const v = new Float64Array(t.length).fill(NaN)
  for (let i = 1; i < t.length; i++) v[i] = Math.hypot(track.x[i] - track.x[i - 1], track.y[i] - track.y[i - 1]) / (t[i] - t[i - 1])
  return v
}

/** 前後 windowSec/2 の範囲の平均(NaN は除く)。範囲の半分以上が NaN なら NaN */
export function movingMean(x: ArrayLike<number>, t: ArrayLike<number>, windowSec: number): Float64Array {
  const out = new Float64Array(x.length).fill(NaN)
  const h = windowSec / 2
  for (let i = 0; i < x.length; i++) {
    const lo = searchSorted(t, t[i] - h - 1e-9, 'left')
    const hi = searchSorted(t, t[i] + h + 1e-9, 'right')
    let s = 0
    let c = 0
    for (let k = lo; k < hi; k++) {
      if (!Number.isNaN(x[k])) {
        s += x[k]
        c++
      }
    }
    if (c > 0 && c * 2 >= hi - lo) out[i] = s / c
  }
  return out
}

/** 分割に使う「動き」の系列(px/秒)。points の各点の速さ(飛びを除き、移動平均でならす)の平均 */
export function activity(pose: PoseData, points: number[]): Float64Array {
  const sc = CONFIG.segment
  const t = pose.tReal
  const xy = cleanPoints(pose.xy, pose.vis, t, false, points)
  const acts = points.map((j) => {
    const track = despike({ x: xy.x[j], y: xy.y[j] }, sc.despikeJump * pose.height)
    return movingMean(speed(track, t), t, sc.smoothSec)
  })
  const out = new Float64Array(t.length).fill(NaN)
  for (let i = 0; i < t.length; i++) {
    let s = 0
    let c = 0
    for (const a of acts) {
      if (!Number.isNaN(a[i])) {
        s += a[i]
        c++
      }
    }
    if (c > 0) out[i] = s / c
  }
  return out
}

/** flags が続く区間のうち、長さ(最初と最後のコマの時刻の差)が stillSec 以上のもの [a, b](両端を含む) */
export function stillRuns(t: ArrayLike<number>, flags: ArrayLike<boolean>, stillSec: number): Array<[number, number]> {
  const runs: Array<[number, number]> = []
  let i = 0
  const n = t.length
  while (i < n) {
    if (!flags[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < n && flags[j + 1]) j++
    if (t[j] - t[i] >= stillSec - 1e-9) runs.push([i, j])
    i = j + 1
  }
  return runs
}

type Bound = [number, number, 'edge' | 'still' | 'lost']

/** 動きの系列から1球の候補を見つける(外したものも含む)。size は各コマの体の大きさ(体幹長) */
export function findSegments(
  t: ArrayLike<number>,
  act: Float64Array,
  frame: ArrayLike<number>,
  size?: Float64Array,
): { segments: Segment[]; median: number } {
  const sc = CONFIG.segment
  const med = nanMedian(act)
  if (!(med > 0)) return { segments: [], median: med }
  const n = t.length
  const active = Array.from(act, (a) => a > sc.activeFactor * med)
  const quiet = Array.from(act, (a) => a < sc.quietFactor * med)
  const missing = Array.from(act, (a) => Number.isNaN(a))
  const lost = stillRuns(t, missing, sc.stillSec)
  const longMissing = new Array<boolean>(n).fill(false)
  for (const [a, b] of lost) for (let k = a; k <= b; k++) longMissing[k] = true
  const bridged = quiet.map((q, i) => q || (missing[i] && !longMissing[i]))
  const stills = stillRuns(t, bridged, sc.stillSec).filter(([a, b]) => {
    let q = 0
    for (let k = a; k <= b; k++) if (quiet[k]) q++
    return q / (b - a + 1) >= sc.stillMinQuietRatio
  })
  const inner: Bound[] = [...stills.map(([a, b]): Bound => [a, b, 'still']), ...lost.map(([a, b]): Bound => [a, b, 'lost'])]
  // Python の sorted(タプル) と同じ順(開始、終了、種類の名前)
  inner.sort((p, q) => p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : p[2] > q[2] ? 1 : 0))
  const bounds: Bound[] = [[-1, -1, 'edge'], ...inner, [n, n, 'edge']]

  const anyActive = (lo: number, hi: number) => {
    for (let k = Math.max(0, lo); k < Math.min(hi, n); k++) if (active[k]) return true
    return false
  }
  /** 区切り bounds[k] が静止として使えるか。見失いでも、その向こうに動きなしで静止区間が続けば静止とみなす */
  const settled = (k: number, step: number): string => {
    const kind = bounds[k][2]
    if (kind !== 'lost') return kind
    const j = k + step
    if (j >= 0 && j < bounds.length && bounds[j][2] === 'still') {
      const [lo, hi] = step > 0 ? [bounds[k][1] + 1, bounds[j][0]] : [bounds[j][1] + 1, bounds[k][0]]
      if (!anyActive(lo, hi)) return 'still'
    }
    return 'lost'
  }

  const sizeMed = size ? nanMedian(size) : NaN
  const segments: Segment[] = []
  for (let k = 0; k < bounds.length - 1; k++) {
    const i0 = bounds[k][1] + 1
    const i1 = bounds[k + 1][0] - 1
    if (i1 < i0 || !anyActive(i0, i1 + 1)) continue
    const peak = nanArgmax(act, i0, i1 + 1)!
    const ratio = act[peak] / med
    const prevKind = settled(k, -1)
    let nextKind = settled(k + 1, +1)
    // 投げ終わって止まらないまま動画が終わっても、山から動画の終わりまで十分あれば1球とみなす
    // (2026-12-17 ステップ6。見失ったまま終わる場合は lost なので対象外)
    if (nextKind === 'edge' && t[n - 1] - t[peak] >= sc.endEdgeMinTailSec - 1e-9) nextKind = 'still'
    let reason = ''
    if (prevKind !== 'still') reason = `前に静止区間がない(${prevKind === 'edge' ? '動画の始め' : '見失った区間の後'})`
    else if (nextKind !== 'still') reason = `後に静止区間がない(${nextKind === 'edge' ? '動画の終わり' : '見失った区間の前'})`
    else if (ratio < sc.minPeakFactor) reason = `山が低い(中央値の${ratio.toFixed(1)}倍)`
    if (!reason && size) {
      const m = nanMedian(size, i0, i1 + 1)
      if (Number.isFinite(m)) {
        const rel = m / sizeMed
        if (!(1 / sc.sizeRatioMax <= rel && rel <= sc.sizeRatioMax)) {
          reason = `体の大きさが違う(動画全体の${rel.toFixed(2)}倍。カメラに近づく・離れる動き)`
        }
      }
    }
    segments.push({
      i0,
      i1,
      peak,
      startFrame: frame[i0],
      endFrame: frame[i1],
      peakFrame: frame[peak],
      startT: t[i0],
      endT: t[i1],
      peakRatio: ratio,
      accepted: reason === '',
      reason,
    })
  }
  return { segments, median: med }
}

/** 1段目の推定結果から1球の候補を見つける */
export function segmentPose(pose: PoseData, points: number[] = CONFIG.segment.points): { segments: Segment[]; median: number; activity: Float64Array } {
  const act = activity(pose, points)
  const xy = cleanPoints(pose.xy, pose.vis, pose.tReal, false)
  const { segments, median } = findSegments(pose.tReal, act, pose.frame, trunkLength(xy))
  return { segments, median, activity: act }
}

/** 2段目で細かく推定する範囲(コマ番号、両端を含む)。分割した区間の前 stage2BeforeSec・後 stage2AfterSec */
export function stage2Range(seg: Pick<Segment, 'startFrame' | 'endFrame'>, fpsReal: number, frameCount: number): [number, number] {
  const sc = CONFIG.segment
  const first = Math.max(0, seg.startFrame - Math.round(sc.stage2BeforeSec * fpsReal))
  const last = Math.min(frameCount - 1, seg.endFrame + Math.round(sc.stage2AfterSec * fpsReal))
  return [first, last]
}

/** 1段目の間引きのコマ数(撮影fps × 間隔。120fps なら 12) */
export function stage1FrameStep(fpsReal: number): number {
  return Math.max(1, Math.round(fpsReal * CONFIG.segment.stage1IntervalSec))
}

/** 2段目の間引きのコマ数(撮影fps × 間隔。120fps なら 2、60fps 以下なら 1 = 全コマ) */
export function stage2FrameStep(fpsReal: number): number {
  return Math.max(1, Math.round(fpsReal * CONFIG.segment.stage2IntervalSec))
}
