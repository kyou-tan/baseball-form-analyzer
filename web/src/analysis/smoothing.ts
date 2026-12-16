// 平滑化(Python の formlab/smoothing.py と同じ計算)。
// visibility の低い点を欠損にし、短い欠損を線形補間してから平滑化する。
//
// 既定の平滑化は 2次 Butterworth ローパスを前後両方向にかける方式(filtfilt)。
//   1. 前向きにかける(位相が遅れる = 波形が後ろにずれる)
//   2. 結果を時間反転して、もう一度かける(逆向きに同じだけ遅れる)
// と、遅れが打ち消し合って 0 になる。撮影後にまとめて解析するので、未来のコマも使える。
// 係数は双一次変換(遮断周波数を事前に補正):
//   ωc = tan(π fc / fs)、K = ωc²、N = 1 + √2 ωc + K
//   b = [K, 2K, K] / N、a = [1, 2(K − 1) / N, (1 − √2 ωc + K) / N]
// 端は scipy.signal.filtfilt の既定と同じく、両端を点対称に 9 コマ延ばし、初期状態を定常状態にしてからかける。
// 時間は実時間(秒)で渡す。スロー動画のファイル時刻を使うと周波数が 4 倍ずれる。

import { CONFIG } from './config'
import { clonePts, N_POINTS, type Pts } from './points'
import { interp, nanMedian } from './stats'

/** 1次元の系列の NaN を、前後の有効な値の時刻の差が maxGapSec 以下なら線形補間する(先頭・末尾・長い欠損は残す) */
export function interpolateGaps(values: ArrayLike<number>, t: ArrayLike<number>, maxGapSec: number): Float64Array {
  const v = Float64Array.from(values)
  let prev = -1
  for (let i = 0; i < v.length; i++) {
    if (Number.isNaN(v[i])) continue
    if (prev >= 0 && i - prev > 1 && t[i] - t[prev] <= maxGapSec + 1e-12) {
      for (let k = prev + 1; k < i; k++) v[k] = interp(t[k], [t[prev], t[i]], [v[prev], v[i]])
    }
    prev = i
  }
  return v
}

/** 2次 Butterworth ローパスの係数。fs はサンプリング周波数(Hz) */
export function butter2Lowpass(cutoffHz: number, fs: number): { b: [number, number, number]; a: [number, number, number] } {
  if (!(cutoffHz > 0 && cutoffHz < fs / 2)) {
    throw new Error(`遮断周波数は 0 より大きくナイキスト周波数 ${(fs / 2).toFixed(1)}Hz 未満にしてください: ${cutoffHz}`)
  }
  const wc = Math.tan((Math.PI * cutoffHz) / fs)
  const k = wc * wc
  const s2 = Math.SQRT2
  const norm = 1 + s2 * wc + k
  return { b: [k / norm, (2 * k) / norm, k / norm], a: [1, (2 * (k - 1)) / norm, (1 - s2 * wc + k) / norm] }
}

/** 入力 1 が続いたときの定常状態(scipy.signal.lfilter_zi の2次の場合を解いた式) */
export function lfilterZi(b: readonly number[], a: readonly number[]): [number, number] {
  // (I − compᵀ) zi = b[1:] − a[1:] b[0]、compᵀ = [[−a1, 1], [−a2, 0]]
  const r0 = b[1] - a[1] * b[0]
  const r1 = b[2] - a[2] * b[0]
  const m00 = 1 + a[1]
  const m01 = -1
  const m10 = a[2]
  const m11 = 1
  const det = m00 * m11 - m01 * m10
  return [(r0 * m11 - m01 * r1) / det, (m00 * r1 - m10 * r0) / det]
}

/** 直接形 II 転置で2次の IIR フィルタをかける(a[0] = 1) */
export function lfilter(b: readonly number[], a: readonly number[], x: ArrayLike<number>, zi: readonly [number, number]): Float64Array {
  let z0 = zi[0]
  let z1 = zi[1]
  const y = new Float64Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]
    const yi = b[0] * xi + z0
    z0 = b[1] * xi + z1 - a[1] * yi
    z1 = b[2] * xi - a[2] * yi
    y[i] = yi
  }
  return y
}

/** 前後両方向にフィルタをかける(遅れ 0)。x は欠損のない系列。短いときは延ばす長さを縮める */
export function filtfilt(b: readonly number[], a: readonly number[], x: ArrayLike<number>): Float64Array {
  const n = x.length
  if (n < 2) return Float64Array.from(x)
  const pad = Math.min(3 * Math.max(a.length, b.length), n - 1)
  const ext = new Float64Array(n + 2 * pad)
  for (let k = 0; k < pad; k++) ext[k] = 2 * x[0] - x[pad - k]
  for (let i = 0; i < n; i++) ext[pad + i] = x[i]
  for (let k = 0; k < pad; k++) ext[pad + n + k] = 2 * x[n - 1] - x[n - 2 - k]
  const zi = lfilterZi(b, a)
  const y1 = lfilter(b, a, ext, [zi[0] * ext[0], zi[1] * ext[0]])
  y1.reverse()
  const y2 = lfilter(b, a, y1, [zi[0] * y1[0], zi[1] * y1[0]])
  y2.reverse()
  return y2.slice(pad, pad + n)
}

/** NaN でない値が続く区間 [i0, i1) の一覧 */
function finiteRuns(v: ArrayLike<number>): Array<[number, number]> {
  const runs: Array<[number, number]> = []
  let s = -1
  for (let i = 0; i <= v.length; i++) {
    const ok = i < v.length && Number.isFinite(v[i])
    if (ok && s < 0) s = i
    else if (!ok && s >= 0) {
      runs.push([s, i])
      s = -1
    }
  }
  return runs
}

/**
 * 1次元の系列に 2次 Butterworth を前後両方向にかける。NaN で区切られた区間ごとにかける。
 * サンプリング周波数は t の間隔の中央値から求める。コマ落ちで間隔が中央値の 1.5 倍を超える区間は、
 * 等間隔に並べ直してからかけ、元の時刻に戻す。
 */
export function butterworthFiltfilt(values: ArrayLike<number>, t: ArrayLike<number>, cutoffHz: number): Float64Array {
  const v = Float64Array.from(values)
  const out = new Float64Array(v.length).fill(NaN)
  const dts: number[] = []
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > 0) dts.push(t[i] - t[i - 1])
  if (dts.length === 0) return v
  const dt = nanMedian(dts)
  const { b, a } = butter2Lowpass(cutoffHz, 1 / dt)
  for (const [i0, i1] of finiteRuns(v)) {
    const segT = Array.prototype.slice.call(t, i0, i1) as number[]
    const segV = v.slice(i0, i1)
    let maxGap = 0
    for (let i = 1; i < segT.length; i++) maxGap = Math.max(maxGap, segT[i] - segT[i - 1])
    if (i1 - i0 >= 2 && maxGap > 1.5 * dt) {
      const m = Math.max(0, Math.ceil((segT[segT.length - 1] + dt / 2 - segT[0]) / dt))
      const grid = new Float64Array(m)
      for (let k = 0; k < m; k++) grid[k] = segT[0] + k * dt
      const onGrid = grid.map((g) => interp(g, segT, segV))
      const f = filtfilt(b, a, onGrid)
      for (let i = i0; i < i1; i++) out[i] = interp(segT[i - i0], grid, f)
    } else {
      out.set(filtfilt(b, a, segV), i0)
    }
  }
  return out
}

/** One Euro Filter(比較用。NaN のところで初期化し直す) */
export function oneEuro(values: ArrayLike<number>, t: ArrayLike<number>, minCutoff = 1, beta = 0, dCutoff = 1): Float64Array {
  const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt)
  const out = new Float64Array(values.length).fill(NaN)
  let prevX: number | null = null
  let prevDx = 0
  let prevT = 0
  for (let i = 0; i < values.length; i++) {
    const x = values[i]
    if (Number.isNaN(x)) {
      prevX = null
      continue
    }
    if (prevX === null) {
      out[i] = prevX = x
      prevDx = 0
      prevT = t[i]
      continue
    }
    const dt = t[i] - prevT
    if (dt <= 0) {
      out[i] = prevX
      continue
    }
    const dx = (x - prevX) / dt
    const ad = alpha(dCutoff, dt)
    const dxHat = ad * dx + (1 - ad) * prevDx
    const a = alpha(minCutoff + beta * Math.abs(dxHat), dt)
    out[i] = prevX = a * x + (1 - a) * prevX
    prevDx = dxHat
    prevT = t[i]
  }
  return out
}

/** config の方式で1次元の系列を平滑化する */
export function smoothSeries(values: ArrayLike<number>, t: ArrayLike<number>): Float64Array {
  const s = CONFIG.smoothing
  if (s.method === 'butterworth') return butterworthFiltfilt(values, t, s.butterworth.cutoffHz)
  return oneEuro(values, t, s.oneEuro.minCutoff, s.oneEuro.beta, s.oneEuro.dCutoff)
}

/**
 * 欠損扱い → 線形補間 → (smooth なら)平滑化を、渡した点の x・y にかける。
 * xy: ピクセル座標、vis: 点ごとの visibility、t: 実時間(秒)。points を省略するとすべての点
 */
export function cleanPoints(xy: Pts, vis: Float64Array[], t: ArrayLike<number>, smooth = true, points?: number[]): Pts {
  const out = clonePts(xy)
  const s = CONFIG.smoothing
  const list = points ?? Array.from({ length: N_POINTS }, (_, j) => j)
  for (const j of list) {
    for (const arr of [out.x, out.y]) {
      const v = arr[j]
      for (let i = 0; i < v.length; i++) if (vis[j][i] < s.visibilityMin) v[i] = NaN
      let r = interpolateGaps(v, t, s.interpMaxGapSec)
      if (smooth) r = smoothSeries(r, t)
      arr[j] = r
    }
  }
  return out
}
