// numpy の関数のうち、解析で使うものを同じ意味で書いた小さな部品(DOM に依存しない)。
// NaN の扱いは numpy の nan〜 関数に合わせる(NaN を除いて計算し、何も残らなければ NaN)。

export type Num = ArrayLike<number>

const finite = (v: Num, lo = 0, hi = v.length): number[] => {
  const out: number[] = []
  for (let i = Math.max(0, lo); i < Math.min(hi, v.length); i++) if (Number.isFinite(v[i])) out.push(v[i])
  return out
}

/** np.nanmedian(v[lo:hi]) */
export function nanMedian(v: Num, lo = 0, hi = v.length): number {
  const a = finite(v, lo, hi).sort((x, y) => x - y)
  if (a.length === 0) return NaN
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

/** np.nanmean(v[lo:hi]) */
export function nanMean(v: Num, lo = 0, hi = v.length): number {
  const a = finite(v, lo, hi)
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN
}

/** NaN を除いた標準偏差(ddof = 0 なら母集団、1 なら不偏)。個数が ddof 以下なら NaN */
export function nanStd(v: Num, ddof = 0, lo = 0, hi = v.length): number {
  const a = finite(v, lo, hi)
  if (a.length <= ddof) return NaN
  const m = a.reduce((s, x) => s + x, 0) / a.length
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - ddof))
}

/** NaN を除いた (平均, 標準偏差, 個数)(compare.py の _nan_stats) */
export function nanStats(values: Array<number | null | undefined>, ddof: number): { mean: number; sd: number; n: number } {
  const v = values.map((x) => (x === null || x === undefined ? NaN : x))
  const a = finite(v)
  return { mean: nanMean(a), sd: nanStd(a, ddof), n: a.length }
}

/** np.nanargmax(x[lo:hi]) の全体での位置(lo・hi は配列の中に切り詰める)。全部 NaN なら null */
export function nanArgmax(x: Num, lo: number, hi: number): number | null {
  lo = Math.max(lo, 0)
  hi = Math.min(hi, x.length)
  let best: number | null = null
  for (let i = lo; i < hi; i++) {
    if (Number.isNaN(x[i])) continue
    if (best === null || x[i] > x[best]) best = i
  }
  return best
}

/** np.searchsorted(a, v, side)(a は昇順) */
export function searchSorted(a: Num, v: number, side: 'left' | 'right' = 'left'): number {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (side === 'left' ? a[mid] < v : a[mid] <= v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** np.interp(x, xp, fp)(xp は昇順。範囲の外は端の値) */
export function interp(x: number, xp: Num, fp: Num): number {
  const n = xp.length
  if (n === 0) return NaN
  if (Number.isNaN(x)) return NaN
  if (x <= xp[0]) return fp[0]
  if (x >= xp[n - 1]) return fp[n - 1]
  const j = searchSorted(xp, x, 'right') - 1
  const x0 = xp[j]
  const x1 = xp[j + 1]
  if (x1 === x0) return fp[j]
  const s = (fp[j + 1] - fp[j]) / (x1 - x0)
  return s * (x - x0) + fp[j]
}

/** np.arange(start, stop, step) */
export function arange(start: number, stop: number, step: number): Float64Array {
  const n = Math.max(0, Math.ceil((stop - start) / step))
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) out[i] = start + i * step
  return out
}

export const nanArray = (n: number): Float64Array => new Float64Array(n).fill(NaN)
