// 1球の特徴量(Python の formlab/features.py と同じ計算)。自分の動画とお手本(OBP)で同じ定義。
// 名前は「指標@キーフレーム」。名前・単位・扱い(数値比較 / 参考)は動作定義 src/motions/<動作>.json に置く。
// 入力は正規化した座標(両腰の中点が原点、スケールで割った値、投球方向(打撃は投手方向)が +x、y は下が正)と
// キーフレームの添字。打撃はステップ8(motions/batting.json)。

import battingMotion from '../motions/batting.json'
import pitchingMotion from '../motions/pitching.json'
import { elbowAngle, elbowHeight, frontKneeAngle, trunkTilt } from './angles'
import type { MotionKind } from './keyframes'
import { L_ANKLE, NOSE, R_ANKLE, type Pts } from './points'
import { nanMedian } from './stats'

export interface FeatureDef {
  id: string
  label: string
  unit: string
  /** numeric = 数値比較、reference = 参考(順位づけに使わない) */
  mode: 'numeric' | 'reference'
  /**
   * true = お手本との差(z・差あり/差なし)を出さない(3D の開き・捻じれ。奥行きの推定に偏りがあるため。Python の rotation3d.NO_REFERENCE_DIFF)
   */
  noReferenceDiff?: boolean
  /** 差が大きいときに比較画面で強調する関節(MediaPipe の番号) */
  joints: number[]
}

export interface MotionDef {
  motion: MotionKind
  label: string
  /** お手本の速さの名前(投球は球速、打撃はバットスピード)。相関・一覧の列に使う */
  speedLabel: string
  /** 自分で入力する速さの名前(投球は球速、打撃はスイング速度) */
  ownSpeedLabel: string
  /** お手本の左右の列の名前(投げ / 打席) */
  sideLabel: string
  /** 1回分の数え方(球 / スイング) */
  repUnit: string
  /** 数を数えるときの助数詞(3 球 / 3 回) */
  repCounter: string
  /** 骨格の横向きの正の向きの名前(投球方向 / 投手方向) */
  directionLabel: string
  keyframes: Array<{ id: string; label: string }>
  phases: Array<{ id: string; label: string; from: string; to: string }>
  series: Array<{ id: string; label: string; unit: string }>
  features: FeatureDef[]
}

export const PITCHING: MotionDef = pitchingMotion as MotionDef
export const BATTING: MotionDef = battingMotion as MotionDef

export function getMotion(kind: MotionKind): MotionDef {
  if (kind === 'pitching') return PITCHING
  if (kind === 'batting') return BATTING
  throw new Error(`動作の種類が不明です: ${String(kind)}`)
}

/** 踏み出し幅: 左右の足首の水平距離(正規化済みなら体幹長比) */
export function strideLength(p: Pts): Float64Array {
  return p.x[L_ANKLE].map((x, i) => Math.abs(x - p.x[R_ANKLE][i]))
}

const at = (s: ArrayLike<number>, i: number | null): number => (i === null || i < 0 || i >= s.length ? NaN : s[i])

/** 3D の特徴量がないとき(rotation.ts の rotationFeatures と同じ名前、値は NaN) */
const NO_ROTATION: Record<string, number> = {
  'pelvis_rotation@foot_plant': NaN,
  'shoulder_rotation@foot_plant': NaN,
  'hip_shoulder_separation@foot_plant': NaN,
}

/**
 * 投球の特徴量。求められない値は NaN。fp・br は足着地・リリースの添字(なければ null)。
 * rotation は 3D の特徴量(rotation.ts の rotationFeatures。省くと NaN)
 */
export function pitchingFeatures(p: Pts, t: ArrayLike<number>, fp: number | null, br: number | null, rotation: Record<string, number> = NO_ROTATION): Record<string, number> {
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
  Object.assign(out, rotation)
  const ordered: Record<string, number> = {}
  for (const f of PITCHING.features) ordered[f.id] = out[f.id]
  return ordered
}

/**
 * 打撃の特徴量(設計書「比較する特徴量」の打撃の5つ)。求められない値は NaN。fp・imp は足着地・インパクトの添字。
 * head は頭の移動量(headMove で別に求める。正規化の座標は腰の中点が原点なので、ここでは測れない)。rotation は投球と同じ
 */
export function battingFeatures(
  p: Pts,
  t: ArrayLike<number>,
  fp: number | null,
  imp: number | null,
  head = NaN,
  rotation: Record<string, number> = NO_ROTATION,
): Record<string, number> {
  const out: Record<string, number> = {
    'stride_length@foot_plant': at(strideLength(p), fp),
    'front_knee_angle@impact': at(frontKneeAngle(p), imp),
    'trunk_tilt@impact': at(trunkTilt(p), imp),
    head_move: head,
    'foot_plant_to_impact_ms': fp !== null && imp !== null ? (t[imp] - t[fp]) * 1000 : NaN,
  }
  Object.assign(out, rotation)
  const ordered: Record<string, number> = {}
  for (const f of BATTING.features) ordered[f.id] = out[f.id]
  return ordered
}

/**
 * 頭の移動量(設計書): 構えの静止時からインパクトまでの鼻(0)の水平移動 ÷ スケール。投手方向が正。
 * px は平滑化したピクセル座標(正規化の前)、stance は構えの区間 [i0, i1)(スケールを測った区間)。鼻が欠けていれば NaN
 */
export function headMove(px: Pts, scale: number, direction: 1 | -1, stance: [number, number], imp: number | null): number {
  if (imp === null || imp < 0 || imp >= px.x[NOSE].length) return NaN
  const x0 = nanMedian(px.x[NOSE], stance[0], stance[1])
  const x1 = px.x[NOSE][imp]
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !(scale > 0)) return NaN
  return ((x1 - x0) / scale) * direction
}
