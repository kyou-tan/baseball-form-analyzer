// コマ番号と時刻の変換(DOM に依存しない純粋な関数)。
// 時刻は特に断りがなければ「ファイル上の時刻(秒)」。スロービデオでは実時間より引き伸ばされている。

/** 昇順の pts の中で、時刻 t に表示されているコマ(pts <= t の最後のコマ)の番号。t が先頭より前なら 0 */
export function frameIndexAt(pts: ArrayLike<number>, t: number): number {
  let lo = 0
  let hi = pts.length - 1
  if (hi < 0) return -1
  if (t < pts[0]) return 0
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (pts[mid] <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 時刻 t に最も近い pts を持つコマの番号と、その差(秒、t - pts) */
export function nearestFrame(pts: ArrayLike<number>, t: number): { index: number; errorSec: number } {
  if (pts.length === 0) return { index: -1, errorSec: NaN }
  const i = frameIndexAt(pts, t)
  let best = i
  if (i + 1 < pts.length && Math.abs(pts[i + 1] - t) < Math.abs(pts[i] - t)) best = i + 1
  return { index: best, errorSec: t - pts[best] }
}

/**
 * コマ i を表示させるためにシークする時刻。
 * コマの境目ちょうどにシークすると前後どちらのコマになるかがブラウザ次第なので、コマの真ん中を狙う。
 */
export function seekTimeForFrame(pts: ArrayLike<number>, durs: ArrayLike<number>, i: number): number {
  return pts[i] + durs[i] / 2
}

/**
 * ファイル上の時刻を実時間に直す倍率。
 * 実時間 = ファイル時刻 × (ファイル上のfps ÷ 撮影fps)(docs/decisions.md 2026-12-16)
 * 撮影fpsが不明なら 1(引き伸ばしなし)とみなす。
 */
export function realTimeScale(fileFps: number, captureFps: number | null): number {
  if (!captureFps || !(captureFps > 0) || !(fileFps > 0)) return 1
  return fileFps / captureFps
}

export interface FrameGap {
  /** 間隔が長いコマの番号(このコマと次のコマの間が空いている) */
  index: number
  /** 間隔(秒、ファイル上の時刻) */
  durSec: number
  /** 中央値の何倍か */
  ratio: number
}

export function median(values: ArrayLike<number>): number {
  const a = Array.from(values).sort((x, y) => x - y)
  if (a.length === 0) return NaN
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

/**
 * コマ間隔が中央値の factor 倍を超えるところ(コマ落ちの候補)を返す。
 * 最後のコマは次のコマが無いので対象外。
 */
export function findFrameGaps(durs: ArrayLike<number>, factor: number): FrameGap[] {
  const n = durs.length - 1
  if (n <= 0) return []
  const inner = Array.from(durs).slice(0, n)
  const med = median(inner)
  const gaps: FrameGap[] = []
  for (let i = 0; i < n; i++) {
    if (durs[i] > med * factor) gaps.push({ index: i, durSec: durs[i], ratio: durs[i] / med })
  }
  return gaps
}

/** 解析範囲 [startSec, endSec](ファイル時刻)に表示が始まるコマの番号の範囲 [first, last] */
export function frameRange(pts: ArrayLike<number>, startSec: number, endSec: number): [number, number] {
  const n = pts.length
  if (n === 0 || endSec < startSec) return [0, -1]
  let first = frameIndexAt(pts, startSec)
  if (pts[first] < startSec && first + 1 < n) first++
  const last = frameIndexAt(pts, endSec)
  return [first, Math.max(first - 1, last)]
}

/**
 * first〜last から step コマごとに選んだコマ番号(first を含む。last は step の倍数の位置なら含む)。
 * 2段解析の1段目(間引いた走査)で使う。step は 1 以上の整数
 */
export function steppedFrames(first: number, last: number, step: number): number[] {
  if (!Number.isInteger(step) || step < 1) throw new Error(`間引きは1以上の整数にしてください: ${step}`)
  const out: number[] = []
  for (let i = first; i <= last; i += step) out.push(i)
  return out
}

/**
 * "1400-1700, 2100-2400" のような範囲のリストを読む(コマ番号、両端を含む)。
 * 区切りはカンマ・空白・改行。0〜frameCount-1 に切り詰める。読めない部分があれば Error
 */
export function parseFrameRanges(text: string, frameCount: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const tok of text.split(/[\s,、]+/).filter(Boolean)) {
    const m = /^#?(\d+)\s*[-〜~]\s*#?(\d+)$/.exec(tok)
    if (!m) throw new Error(`範囲として読めません: ${tok}`)
    const a = Math.max(0, Number(m[1]))
    const b = Math.min(frameCount - 1, Number(m[2]))
    if (b < a) throw new Error(`範囲が空です: ${tok}`)
    out.push([a, b])
  }
  return out
}
