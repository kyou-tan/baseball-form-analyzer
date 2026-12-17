// 3D 座標での骨盤と肩の回転(開き)と、その差(捻じれ)の推定(Python の formlab/rotation3d.py と同じ計算。ステップ9)。
//
// 向きは OBP の座標(+X が投球方向(打撃は投手方向)、+Y はカメラから遠ざかる向き、+Z が上)にそろえる。
// MediaPipe の world は x が画像の右、y が下、z が奥(腰の中点が原点、m)なので、画像の向き direction を掛けて
// X = direction × x、Y = direction × z、Z = −y にする(左右反転した画像は反対側から見たことになり、奥行きも反転する)。
//
// 角度(度)は水平面(X, Y)に投影した線の向き:
//   骨盤の開き = 右腰 → 左腰、肩の開き = 右肩 → 左肩。0° = 投球方向と平行(閉じている)、正 = 投球方向へ開いた向き
//   捻じれ = 骨盤の開き − 肩の開き(骨盤が肩より先に開いていると正)
// MediaPipe の奥行きは 1 台のカメラからの推測で、正しさは確かめられていないので、指標は「参考」にする。

import { CONFIG } from './config'
import { L_HIP, L_SHOULDER, R_HIP, R_SHOULDER, emptyPts3, type Pts3 } from './points'
import { interpolateGaps, smoothSeries } from './smoothing'

/** 使う点(右投げ・右打ちにそろえた MediaPipe の番号) */
export const ROTATION_POINTS = [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP] as const

/**
 * 2D の点と同じ下ごしらえ(visibility の低い点を欠損 → 短い欠損の線形補間 → 平滑化)を world の x・y・z にかける。
 * points 以外の点は NaN のまま(計算を省くため)
 */
export function cleanWorld(world: Pts3, vis: Float64Array[], t: ArrayLike<number>, points: readonly number[] = ROTATION_POINTS): Pts3 {
  const out = emptyPts3(world.n)
  const s = CONFIG.smoothing
  for (const j of points) {
    for (const [src, dst] of [
      [world.x, out.x],
      [world.y, out.y],
      [world.z, out.z],
    ] as const) {
      const v = src[j].slice()
      for (let i = 0; i < v.length; i++) if (vis[j][i] < s.visibilityMin) v[i] = NaN
      dst[j] = smoothSeries(interpolateGaps(v, t, s.interpMaxGapSec), t)
    }
  }
  return out
}

/** MediaPipe の world(x 右・y 下・z 奥)→ OBP の向き(X 投球方向・Y 奥・Z 上) */
export function mediapipeToObp(world: Pts3, direction: 1 | -1): Pts3 {
  return {
    n: world.n,
    x: world.x.map((a) => a.map((v) => direction * v)),
    y: world.z.map((a) => a.map((v) => direction * v)),
    z: world.y.map((a) => a.map((v) => -v)),
  }
}

/** 角度を (−180, 180] に収める(Python の wrap_deg と同じ) */
export function wrapDeg(a: number): number {
  return 180 - ((((180 - a) % 360) + 360) % 360)
}

/** 点 a → b の線を水平面(X, Y)に投影した向き(度、+X が 0°、+Y へ回ると正) */
export function lineAngle(p: Pts3, a: number, b: number): Float64Array {
  const out = new Float64Array(p.n)
  for (let i = 0; i < p.n; i++) out[i] = (Math.atan2(p.y[b][i] - p.y[a][i], p.x[b][i] - p.x[a][i]) * 180) / Math.PI
  return out
}

export interface RotationSeries {
  pelvis: Float64Array
  shoulder: Float64Array
  separation: Float64Array
}

/** OBP の向きの 3D 座標 → 骨盤の開き・肩の開き・捻じれの系列(度) */
export function rotationSeries(p: Pts3): RotationSeries {
  const pelvis = lineAngle(p, R_HIP, L_HIP)
  const shoulder = lineAngle(p, R_SHOULDER, L_SHOULDER)
  return { pelvis, shoulder, separation: pelvis.map((v, i) => wrapDeg(v - shoulder[i])) }
}

const at = (s: ArrayLike<number>, i: number | null): number => (i === null || i < 0 || i >= s.length ? NaN : s[i])

/** 3D の特徴量(動作定義の pelvis_rotation@foot_plant など)。求められない値は NaN */
export function rotationFeatures(p: Pts3, fp: number | null): Record<string, number> {
  const s = rotationSeries(p)
  return {
    'pelvis_rotation@foot_plant': at(s.pelvis, fp),
    'shoulder_rotation@foot_plant': at(s.shoulder, fp),
    'hip_shoulder_separation@foot_plant': at(s.separation, fp),
  }
}
