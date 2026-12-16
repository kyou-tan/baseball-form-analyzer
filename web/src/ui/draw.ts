// 比較画面の描画: 自分(実線)とお手本の平均(点線)の骨格、角度の時系列グラフ。

import type { Pts } from '../analysis/points'

/** 骨格の線(顔は描かない。お手本には頭・かかと・つま先がないので、ある点だけ描く) */
export const BONES: ReadonlyArray<readonly [number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
]

export interface SkeletonStyle {
  color: string
  /** 左半身(奇数番号)の色。省略すると color */
  leftColor?: string
  dashed?: boolean
  width: number
  /** 強調する関節(赤い丸) */
  highlight?: number[]
  alpha?: number
}

/** pts の i コマ目を、map で canvas の座標に移して描く */
export function drawPts(ctx: CanvasRenderingContext2D, pts: Pts, i: number, map: (x: number, y: number) => [number, number], st: SkeletonStyle): void {
  if (i < 0 || i >= pts.n) return
  const P = (j: number): [number, number] | null => {
    const x = pts.x[j][i]
    const y = pts.y[j][i]
    return Number.isFinite(x) && Number.isFinite(y) ? map(x, y) : null
  }
  ctx.save()
  ctx.globalAlpha = st.alpha ?? 1
  ctx.lineWidth = st.width
  ctx.lineCap = 'round'
  ctx.setLineDash(st.dashed ? [st.width * 2.5, st.width * 2] : [])
  for (const [a, b] of BONES) {
    const pa = P(a)
    const pb = P(b)
    if (!pa || !pb) continue
    ctx.strokeStyle = st.leftColor && a % 2 === 1 && b % 2 === 1 ? st.leftColor : st.color
    ctx.beginPath()
    ctx.moveTo(pa[0], pa[1])
    ctx.lineTo(pb[0], pb[1])
    ctx.stroke()
  }
  ctx.setLineDash([])
  for (const j of st.highlight ?? []) {
    const p = P(j)
    if (!p) continue
    ctx.strokeStyle = '#e0245e'
    ctx.lineWidth = Math.max(2, st.width * 0.8)
    ctx.beginPath()
    ctx.arc(p[0], p[1], st.width * 3, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()
}

export interface GraphSeries {
  t: ArrayLike<number>
  v: ArrayLike<number>
  color: string
  width: number
  dashed?: boolean
  alpha?: number
}

export interface GraphSpec {
  title: string
  unit: string
  /** お手本の幅(平均 ± 標準偏差) */
  band?: { t: ArrayLike<number>; mean: ArrayLike<number>; sd: ArrayLike<number> }
  series: GraphSeries[]
  /** キーフレームの縦線 */
  knots: Array<{ t: number; label: string }>
  /** 今の時刻の縦線 */
  cursor?: number
  tMin: number
  tMax: number
}

/** 角度の時系列グラフ(横軸: 共通の時間軸の秒、足着地 = 0) */
export function drawGraph(canvas: HTMLCanvasElement, g: GraphSpec): void {
  const ctx = canvas.getContext('2d')!
  const dpr = window.devicePixelRatio || 1
  const W = canvas.width
  const H = canvas.height
  ctx.clearRect(0, 0, W, H)
  const padL = 40 * dpr
  const padR = 8 * dpr
  const padT = 18 * dpr
  const padB = 18 * dpr
  // 縦軸の範囲: 幅と系列の値から
  let lo = Infinity
  let hi = -Infinity
  const take = (v: number) => {
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
  }
  if (g.band) for (let i = 0; i < g.band.mean.length; i++) {
    take(g.band.mean[i] - g.band.sd[i])
    take(g.band.mean[i] + g.band.sd[i])
  }
  for (const s of g.series) for (let i = 0; i < s.v.length; i++) if (s.t[i] >= g.tMin && s.t[i] <= g.tMax) take(s.v[i])
  if (!Number.isFinite(lo)) return
  const pad = (hi - lo) * 0.08 || 1
  lo -= pad
  hi += pad
  const X = (t: number) => padL + ((t - g.tMin) / (g.tMax - g.tMin)) * (W - padL - padR)
  const Y = (v: number) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB)

  ctx.font = `${11 * dpr}px system-ui, sans-serif`
  ctx.fillStyle = '#333'
  ctx.fillText(`${g.title}(${g.unit})`, padL, 12 * dpr)
  // 目盛り
  ctx.strokeStyle = '#e5e5e5'
  ctx.lineWidth = 1
  ctx.fillStyle = '#777'
  const step = niceStep((hi - lo) / 4)
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    ctx.beginPath()
    ctx.moveTo(padL, Y(v))
    ctx.lineTo(W - padR, Y(v))
    ctx.stroke()
    ctx.fillText(Math.abs(step) < 1 ? v.toFixed(1) : v.toFixed(0), 2 * dpr, Y(v) + 4 * dpr)
  }
  // キーフレーム
  ctx.strokeStyle = '#bbb'
  ctx.fillStyle = '#777'
  for (const k of g.knots) {
    ctx.beginPath()
    ctx.moveTo(X(k.t), padT)
    ctx.lineTo(X(k.t), H - padB)
    ctx.stroke()
    ctx.fillText(k.label, X(k.t) + 2 * dpr, H - 5 * dpr)
  }
  // お手本の幅
  if (g.band) {
    const b = g.band
    ctx.fillStyle = 'rgba(120,120,120,0.18)'
    ctx.beginPath()
    let started = false
    const idx: number[] = []
    for (let i = 0; i < b.t.length; i++) if (Number.isFinite(b.mean[i]) && Number.isFinite(b.sd[i])) idx.push(i)
    for (const i of idx) {
      const p: [number, number] = [X(b.t[i]), Y(b.mean[i] + b.sd[i])]
      if (!started) {
        ctx.moveTo(...p)
        started = true
      } else ctx.lineTo(...p)
    }
    for (const i of [...idx].reverse()) ctx.lineTo(X(b.t[i]), Y(b.mean[i] - b.sd[i]))
    ctx.closePath()
    ctx.fill()
  }
  // 系列
  ctx.save()
  ctx.beginPath()
  ctx.rect(padL, padT, W - padL - padR, H - padT - padB)
  ctx.clip()
  for (const s of g.series) {
    ctx.strokeStyle = s.color
    ctx.globalAlpha = s.alpha ?? 1
    ctx.lineWidth = s.width * dpr
    ctx.setLineDash(s.dashed ? [5 * dpr, 4 * dpr] : [])
    ctx.beginPath()
    let pen = false
    for (let i = 0; i < s.v.length; i++) {
      if (!Number.isFinite(s.v[i])) {
        pen = false
        continue
      }
      const p: [number, number] = [X(s.t[i]), Y(s.v[i])]
      if (pen) ctx.lineTo(...p)
      else ctx.moveTo(...p)
      pen = true
    }
    ctx.stroke()
  }
  ctx.restore()
  if (g.cursor !== undefined && Number.isFinite(g.cursor)) {
    ctx.strokeStyle = '#e0245e'
    ctx.lineWidth = 1.5 * dpr
    ctx.beginPath()
    ctx.moveTo(X(g.cursor), padT)
    ctx.lineTo(X(g.cursor), H - padB)
    ctx.stroke()
  }
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.abs(raw) || 1))
  const m = raw / p
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p
}
