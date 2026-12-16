// 1球の特徴量(Python の formlab/features.py と同じ計算)。自分の動画とお手本(OBP)で同じ定義。
// 名前は「指標@キーフレーム」。名前・単位・扱い(数値比較 / 参考)は動作定義 public/motions/pitching.json に置く。
// 入力は正規化した座標(両腰の中点が原点、スケールで割った値、投球方向が +x、y は下が正)とキーフレームの添字。

import pitchingMotion from '../../public/motions/pitching.json'
import { elbowAngle, elbowHeight, frontKneeAngle, trunkTilt } from './angles'
import { L_ANKLE, R_ANKLE, type Pts } from './points'

export interface FeatureDef {
  id: string
  label: string
  unit: string
  /** numeric = 数値比較、reference = 参考(順位づけに使わない) */
  mode: 'numeric' | 'reference'
  /** 差が大きいときに比較画面で強調する関節(MediaPipe の番号) */
  joints: number[]
}

export interface MotionDef {
  motion: string
  label: string
  keyframes: Array<{ id: string; label: string }>
  phases: Array<{ id: string; label: string; from: string; to: string }>
  series: Array<{ id: string; label: string; unit: string }>
  features: FeatureDef[]
}

export const PITCHING: MotionDef = pitchingMotion as MotionDef

/** 踏み出し幅: 左右の足首の水平距離(正規化済みなら体幹長比) */
export function strideLength(p: Pts): Float64Array {
  return p.x[L_ANKLE].map((x, i) => Math.abs(x - p.x[R_ANKLE][i]))
}

const at = (s: ArrayLike<number>, i: number | null): number => (i === null || i < 0 || i >= s.length ? NaN : s[i])

/** 投球の特徴量。求められない値は NaN。fp・br は足着地・リリースの添字(なければ null) */
export function pitchingFeatures(p: Pts, t: ArrayLike<number>, fp: number | null, br: number | null): Record<string, number> {
  const knee = frontKneeAngle(p)
  const tilt = trunkTilt(p)
  const elbow = elbowAngle(p)
  const elbowH = elbowHeight(p)
  const out: Record<string, number> = {
    'stride_length@foot_plant': at(strideLength(p), fp),
    'front_knee_angle@foot_plant': at(knee, fp),
    'front_knee_angle@ball_release': at(knee, br),
    'trunk_tilt@foot_plant': at(tilt, fp),
    'trunk_tilt@ball_release': at(tilt, br),
    'elbow_angle@foot_plant': at(elbow, fp),
    'elbow_angle@ball_release': at(elbow, br),
    'elbow_height@foot_plant': at(elbowH, fp),
    'elbow_height@ball_release': at(elbowH, br),
  }
  out['front_knee_extension'] = out['front_knee_angle@ball_release'] - out['front_knee_angle@foot_plant']
  out['foot_plant_to_release_ms'] = fp !== null && br !== null ? (t[br] - t[fp]) * 1000 : NaN
  const ordered: Record<string, number> = {}
  for (const f of PITCHING.features) ordered[f.id] = out[f.id]
  return ordered
}
