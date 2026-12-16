// 角度・比率(Python の formlab/angles.py と同じ計算)。入力は正規化した座標(投球方向が +x、y は下が正)。

import { hipMid, L_ANKLE, L_HIP, L_KNEE, R_ELBOW, R_SHOULDER, R_WRIST, shoulderMid, type Pts } from './points'

const DEG = 180 / Math.PI

/** 点 b でなす角 ∠abc(度、0〜180)。atan2 で求める(acos より 0°・180° 付近の誤差が小さい) */
export function jointAngle(p: Pts, a: number, b: number, c: number): Float64Array {
  const out = new Float64Array(p.n)
  for (let i = 0; i < p.n; i++) {
    const ux = p.x[a][i] - p.x[b][i]
    const uy = p.y[a][i] - p.y[b][i]
    const vx = p.x[c][i] - p.x[b][i]
    const vy = p.y[c][i] - p.y[b][i]
    out[i] = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) * DEG
  }
  return out
}

/** 体幹の前傾(度)。両腰の中点→両肩の中点と鉛直上向きのなす角。投球方向(+x)へ倒れると正 */
export function trunkTilt(p: Pts): Float64Array {
  const h = hipMid(p)
  const s = shoulderMid(p)
  return h.x.map((_, i) => Math.atan2(s.x[i] - h.x[i], -(s.y[i] - h.y[i])) * DEG)
}

/** 前足(左足)の膝角度: 左腰・左膝・左足首 */
export const frontKneeAngle = (p: Pts) => jointAngle(p, L_HIP, L_KNEE, L_ANKLE)
/** 投げ腕(右腕)の肘角度(参考): 右肩・右肘・右手首 */
export const elbowAngle = (p: Pts) => jointAngle(p, R_SHOULDER, R_ELBOW, R_WRIST)

/** 肘の高さ(参考): 両肩の中点の高さ − 右肘の高さ。肘が肩より下なら正 */
export function elbowHeight(p: Pts): Float64Array {
  const s = shoulderMid(p)
  return s.y.map((sy, i) => p.y[R_ELBOW][i] - sy)
}

export type SeriesName = 'front_knee_angle' | 'trunk_tilt' | 'elbow_angle' | 'elbow_height'

export function angleSeries(p: Pts): Record<SeriesName, Float64Array> {
  return {
    front_knee_angle: frontKneeAngle(p),
    trunk_tilt: trunkTilt(p),
    elbow_angle: elbowAngle(p),
    elbow_height: elbowHeight(p),
  }
}
