// 正規化(Python の formlab/normalize.py と同じ計算)。
// 両腰の中点を原点にし、スケール(構えの静止時の体幹長)で割り、投球方向を +x に揃える。y は下が正のまま。
//   スケール = 最も動きが小さい 0.3 秒間の、両肩の中点〜両腰の中点の距離の中央値
// 左右反転は x の符号だけを変え、左右の点の名前は入れ替えない。

import { emptyPts, hipMid, L_HIP, N_POINTS, R_HIP, shoulderMid, type Pts } from './points'
import { nanMean, nanMedian } from './stats'

/** 各コマの体幹長(両肩の中点〜両腰の中点の距離) */
export function trunkLength(p: Pts): Float64Array {
  const h = hipMid(p)
  const s = shoulderMid(p)
  return h.x.map((_, i) => Math.hypot(s.x[i] - h.x[i], s.y[i] - h.y[i]))
}

/** 各コマの全身の動きの大きさ(33点の速さの中央値、単位/秒)。先頭のコマは NaN */
export function motionEnergy(p: Pts, t: ArrayLike<number>): Float64Array {
  const v = new Float64Array(p.n).fill(NaN)
  const sp = new Float64Array(N_POINTS)
  for (let i = 1; i < p.n; i++) {
    const dt = t[i] - t[i - 1]
    for (let j = 0; j < N_POINTS; j++) sp[j] = Math.hypot(p.x[j][i] - p.x[j][i - 1], p.y[j][i] - p.y[j][i - 1]) / dt
    v[i] = nanMedian(sp)
  }
  return v
}

/** [start, end) の中で、動きの大きさの平均が最も小さい windowSec の区間 [i0, i1)。欠損の多い区間(半分超)は選ばない */
export function quietestWindow(p: Pts, t: ArrayLike<number>, windowSec: number, start = 0, end?: number): [number, number] {
  const e = end ?? t.length
  const energy = motionEnergy(p, t)
  let best: [number, number] | null = null
  let bestVal = Infinity
  let j = start
  for (let i = start; i < e; i++) {
    while (j < e && t[j] - t[i] < windowSec) j++
    if (t[j - 1] - t[i] < windowSec * 0.9 || j - i < 2) break
    let nan = 0
    for (let k = i + 1; k < j; k++) if (Number.isNaN(energy[k])) nan++
    if (nan / (j - i - 1) > 0.5) continue
    const val = nanMean(energy, i + 1, j)
    if (val < bestVal) {
      best = [i, j]
      bestVal = val
    }
  }
  if (!best) throw new Error('静止区間が見つかりません')
  return best
}

/** スケール(静止区間の体幹長の中央値、px)と、その区間 */
export function bodyScale(p: Pts, t: ArrayLike<number>, windowSec: number, start = 0, end?: number): { scale: number; window: [number, number] } {
  const [i0, i1] = quietestWindow(p, t, windowSec, start, end)
  const scale = nanMedian(trunkLength(p), i0, i1)
  if (!(scale > 0)) throw new Error('体幹長が測れません')
  return { scale, window: [i0, i1] }
}

/** i0 → i1 で両腰の中点が +x へ動いたら +1、−x なら −1 */
export function facingDirection(p: Pts, i0: number, i1: number): 1 | -1 {
  const a = (p.x[L_HIP][i0] + p.x[R_HIP][i0]) / 2
  const b = (p.x[L_HIP][i1] + p.x[R_HIP][i1]) / 2
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error('腰の位置が欠けています')
  return b >= a ? 1 : -1
}

/**
 * 投球方向: 足着地(添字 end)の sec 秒前から足着地までの腰の移動の向き。腰が見えないコマは、その前の見えるコマで代える
 * (sec 秒前より前に見えるコマがなければ、最初に見えるコマから)。腰が2コマ以上見えなければ null
 */
export function throwDirection(p: Pts, t: ArrayLike<number>, end: number, sec: number): 1 | -1 | null {
  const ok: number[] = []
  for (let i = 0; i <= end; i++) if (!Number.isNaN(p.x[L_HIP][i]) && !Number.isNaN(p.x[R_HIP][i])) ok.push(i)
  if (ok.length < 2) return null
  const last = ok[ok.length - 1]
  let from = ok[0]
  for (const i of ok) if (i < last && t[i] <= t[end] - sec) from = i
  return facingDirection(p, from, last)
}

/** 両腰の中点を原点にしてスケールで割り、direction = −1 なら x を反転する */
export function normalize(p: Pts, scale: number, direction: number = 1): Pts {
  const h = hipMid(p)
  const out = emptyPts(p.n)
  for (let j = 0; j < N_POINTS; j++) {
    for (let i = 0; i < p.n; i++) {
      out.x[j][i] = ((p.x[j][i] - h.x[i]) / scale) * direction
      out.y[j][i] = (p.y[j][i] - h.y[i]) / scale
    }
  }
  return out
}
