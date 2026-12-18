// 33点の座標の入れ物と、点の番号(設計書「座標の向きと使う関節点」)。
// 座標は点ごと・軸ごとの配列で持つ(x[点][コマ])。平滑化を点・軸ごとにかけるため。
// Python の (n, 33, 2) の配列 xy[i, j, d] は、ここでは x[j][i] / y[j][i] に当たる。

export const N_POINTS = 33

export const NOSE = 0
export const L_SHOULDER = 11
export const R_SHOULDER = 12
export const L_ELBOW = 13
export const R_ELBOW = 14
export const L_WRIST = 15
export const R_WRIST = 16
export const L_HIP = 23
export const R_HIP = 24
export const L_KNEE = 25
export const R_KNEE = 26
export const L_ANKLE = 27
export const R_ANKLE = 28
export const L_HEEL = 29
export const R_HEEL = 30
export const L_FOOT_INDEX = 31
export const R_FOOT_INDEX = 32

/**
 * 左右で対になる点の番号(MediaPipe の 33 点。鼻は自分自身)。左投げ・左打ちを右にそろえるとき(ステップ9b)に使う。
 * 1〜3 左目(内・中・外)⇔ 4〜6 右目。7 以降は奇数が左・偶数が右(7・8 耳、9・10 口、11・12 肩 …)
 */
export const MIRROR_POINT: readonly number[] = Array.from({ length: N_POINTS }, (_, j) => {
  if (j === NOSE) return j
  if (j <= 6) return j <= 3 ? j + 3 : j - 3
  return j % 2 === 1 ? j + 1 : j - 1
})

/** 33点 × n コマの 2D 座標。欠損は NaN */
export interface Pts {
  n: number
  x: Float64Array[]
  y: Float64Array[]
}

/** 33点 × n コマの 3D 座標(MediaPipe の world、m)。欠損は NaN */
export interface Pts3 extends Pts {
  z: Float64Array[]
}

export function emptyPts3(n: number): Pts3 {
  const mk = () => Array.from({ length: N_POINTS }, () => new Float64Array(n).fill(NaN))
  return { n, x: mk(), y: mk(), z: mk() }
}

export function emptyPts(n: number): Pts {
  const mk = () => Array.from({ length: N_POINTS }, () => new Float64Array(n).fill(NaN))
  return { n, x: mk(), y: mk() }
}

export function clonePts(p: Pts): Pts {
  return { n: p.n, x: p.x.map((a) => a.slice()), y: p.y.map((a) => a.slice()) }
}

/** 2点の中点の系列 */
export function midpoint(p: Pts, a: number, b: number): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(p.n)
  const y = new Float64Array(p.n)
  for (let i = 0; i < p.n; i++) {
    x[i] = (p.x[a][i] + p.x[b][i]) / 2
    y[i] = (p.y[a][i] + p.y[b][i]) / 2
  }
  return { x, y }
}

/** 両腰の中点 */
export const hipMid = (p: Pts) => midpoint(p, L_HIP, R_HIP)
/** 両肩の中点 */
export const shoulderMid = (p: Pts) => midpoint(p, L_SHOULDER, R_SHOULDER)
