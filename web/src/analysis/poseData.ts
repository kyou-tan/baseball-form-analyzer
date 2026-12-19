// 書き出し形式(poseExport.ts の PoseExport)の推定結果を、解析用の配列に直す(Python の formlab/pose_io.py と同じ)。
//   - 範囲内のすべてのコマを連続した配列にする(取りこぼし・人なしのコマは NaN)。間引いたときは間引いたコマだけ
//   - x, y を 0〜1 からピクセルに直す(16:9 の縦横比で角度が歪まないように)。y は画像と同じ下が正
// アプリの中でも、推定結果をいったん PoseExport にしてからこの関数で読む(Python と同じ丸めの値で計算するため)。

import { POSE_EXPORT_FORMAT, type PoseExport } from '../pose/poseExport'
import { emptyPts, emptyPts3, MIRROR_POINT, N_POINTS, type Pts, type Pts3 } from './points'
import { interp } from './stats'

/** 利き手('R' = 右投げ・右打ち、'L' = 左投げ・左打ち。ステップ9b) */
export type Hand = 'R' | 'L'

export const isHand = (v: unknown): v is Hand => v === 'R' || v === 'L'

export interface PoseData {
  /** コマ番号(間引いたときは frameStep おき) */
  frame: Int32Array
  /** ファイル上の時刻(秒)。取りこぼしは補間した値 */
  tFile: Float64Array
  /** 実時間(秒) = tFile × real_time_scale */
  tReal: Float64Array
  /** ピクセル座標。人なし・取りこぼしは NaN */
  xy: Pts
  /** visibility(点ごと)。人なし・取りこぼしは 0 */
  vis: Float64Array[]
  /** 3D ワールド座標(m。x 右・y 下・z 奥、腰の中点が原点)。人なしは NaN(ステップ9の骨盤・肩の開きに使う) */
  world: Pts3
  detected: Uint8Array
  width: number
  height: number
  frameStep: number
  /** 実時間でのコマの頻度(撮影fps。読めなければファイル上のfps) */
  fpsReal: number
  /** 動画全体のコマ数 */
  frameCount: number
  source: PoseExport['source']
  model: string
}

export function parsePose(data: PoseExport): PoseData {
  if (data.format !== POSE_EXPORT_FORMAT) throw new Error(`形式が違います: ${String(data.format)}`)
  if (data.version !== 1) throw new Error(`対応していない版です: ${String(data.version)}`)
  const src = data.source
  const w = src.display_width
  const h = src.display_height
  const first = data.range.first_frame
  const last = data.range.last_frame
  const step = data.frame_step ?? 1
  if (!(step >= 1)) throw new Error(`frame_step が不正です: ${step}`)
  const n = Math.max(0, Math.floor((last - first) / step) + 1)
  if (n <= 0) throw new Error('範囲にコマがありません')
  const frame = new Int32Array(n)
  for (let k = 0; k < n; k++) frame[k] = first + k * step

  const tFile = new Float64Array(n).fill(NaN)
  const xy = emptyPts(n)
  const world = emptyPts3(n)
  const vis = Array.from({ length: N_POINTS }, () => new Float64Array(n))
  const detected = new Uint8Array(n)
  for (const fr of data.frames) {
    const off = fr.i - first
    if (off % step !== 0) continue
    const k = off / step
    if (k < 0 || k >= n) continue
    tFile[k] = fr.t_file
    if (fr.lm) {
      detected[k] = 1
      for (let j = 0; j < N_POINTS; j++) {
        const p = fr.lm[j]
        xy.x[j][k] = p[0] * w
        xy.y[j][k] = p[1] * h
        vis[j][k] = Number.isFinite(p[3]) ? p[3] : 0
      }
    }
    if (fr.world) {
      for (let j = 0; j < N_POINTS; j++) {
        const p = fr.world[j]
        world.x[j][k] = p[0]
        world.y[j][k] = p[1]
        world.z[j][k] = p[2]
      }
    }
  }

  // 取りこぼしたコマの時刻は前後から補間する(座標は NaN のまま)。範囲の外側はファイル上の fps で延ばす
  const knownF: number[] = []
  const knownT: number[] = []
  for (let k = 0; k < n; k++) {
    if (!Number.isNaN(tFile[k])) {
      knownF.push(frame[k])
      knownT.push(tFile[k])
    }
  }
  if (knownF.length === 0) throw new Error('コマがありません')
  if (knownF.length < n) {
    const fps = src.file_fps || 30
    for (let k = 0; k < n; k++) {
      if (!Number.isNaN(tFile[k])) continue
      const f = frame[k]
      if (f < knownF[0]) tFile[k] = knownT[0] - (knownF[0] - f) / fps
      else if (f > knownF[knownF.length - 1]) tFile[k] = knownT[knownT.length - 1] + (f - knownF[knownF.length - 1]) / fps
      else tFile[k] = interp(f, knownF, knownT)
    }
  }
  const tReal = tFile.map((t) => t * src.real_time_scale)
  return {
    frame,
    tFile,
    tReal,
    xy,
    vis,
    world,
    detected,
    width: w,
    height: h,
    frameStep: step,
    fpsReal: src.capture_fps || src.file_fps,
    frameCount: src.frame_count,
    source: src,
    model: data.pose.model,
  }
}

/**
 * 間引いて推定した2段目の結果を、間のコマを直線で補って全コマの並びに直す(2026-12-19。Python の fill_frames と同じ)。
 *   - キーフレームの検出は撮影fpsの間隔を前提にしているので、間引いたままでは渡さない(足着地が最大 37 コマずれた)
 *   - 両隣のどちらかが人なし・取りこぼしなら、間のコマも欠損にする
 *   - 範囲の長さが間引きの倍数でないとき、最後に推定したコマより後ろは欠損にする(コマ数は範囲どおりに保つ)
 * 全コマ推定した結果(frameStep = 1)はそのまま返す
 */
export function fillFrames(pose: PoseData, lastFrame: number): PoseData {
  const step = pose.frameStep
  if (step === 1) return pose
  const m = pose.frame.length
  const first = pose.frame[0]
  const n = lastFrame - first + 1
  const dt = 1 / (pose.source.file_fps || 30)
  const scale = pose.source.real_time_scale
  const fill = (src: Float64Array, rest: (over: number) => number): Float64Array => {
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i / step)
      const r = i % step
      if (r === 0) out[i] = src[a]
      else if (a + 1 < m) out[i] = src[a] * (1 - r / step) + src[a + 1] * (r / step)
      else out[i] = rest(i - (m - 1) * step)
    }
    return out
  }
  const coord = (a: Float64Array[]) => a.map((v) => fill(v, () => NaN))
  const detected = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i / step)
    detected[i] = i % step === 0 ? pose.detected[a] : a + 1 < m ? pose.detected[a] & pose.detected[a + 1] : 0
  }
  const tFile = fill(pose.tFile, (over) => pose.tFile[m - 1] + over * dt)
  return {
    ...pose,
    frame: Int32Array.from({ length: n }, (_, i) => first + i),
    tFile,
    tReal: tFile.map((t) => t * scale),
    xy: { n, x: coord(pose.xy.x), y: coord(pose.xy.y) },
    vis: pose.vis.map((v) => fill(v, () => 0).map((x, i) => (detected[i] ? x : 0))),
    world: { n, x: coord(pose.world.x), y: coord(pose.world.y), z: coord(pose.world.z) },
    detected,
    frameStep: 1,
  }
}

/** 2段目の推定結果(1回分)を読む。間引いて推定したものは全コマの並びに直し、左は右の形にそろえる */
export function parseStage2(data: PoseExport, hand: Hand = 'R'): PoseData {
  return toRightHanded(fillFrames(parsePose(data), data.range.last_frame), hand)
}

/**
 * 左投げ・左打ちの推定結果を、右投げ・右打ちの形にそろえる(ステップ9b)。'R' ならそのまま返す。
 *   - 左右の点の名前を入れ替える(左肩 ⇔ 右肩 など)。前足・軸足・投げ腕が右投げと同じ番号になる
 *   - 2D の座標はそのまま。真横から写した像は、体を前後(奥行き)に鏡写しにしても変わらないので、
 *     名前を入れ替えるだけで右投げの像になる。投球方向の左右は、あとの正規化(腰の移動の向き)でそろえる
 *   - 3D の world は奥行き(z)の符号も反転する(投球方向を含む鉛直面での鏡写し)
 * 動画に重ねる骨格の位置は変わらない(点の名前が入れ替わるだけ)。
 */
export function toRightHanded(pose: PoseData, hand: Hand): PoseData {
  if (hand === 'R') return pose
  const swap = (a: Float64Array[], sign = 1) => MIRROR_POINT.map((m) => (sign === 1 ? a[m].slice() : a[m].map((v) => -v)))
  return {
    ...pose,
    xy: { n: pose.xy.n, x: swap(pose.xy.x), y: swap(pose.xy.y) },
    vis: swap(pose.vis),
    world: { n: pose.world.n, x: swap(pose.world.x), y: swap(pose.world.y), z: swap(pose.world.z, -1) },
  }
}
