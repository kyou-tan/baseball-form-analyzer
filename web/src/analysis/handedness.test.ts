// 左投げ・左打ちを右にそろえる処理(ステップ9b)。
// 後半は、書き出し済みの自分の動画(exports/。コミットしない)を左右反転した動画の推定結果に作り替え、
// 左として解析すると元と同じ結果になるかを確かめる。exports/ がない環境では飛ばす。

import { describe, expect, it } from 'vitest'
import { LANDMARK_NAMES, type PoseExport } from '../pose/poseExport'
import { MIRROR_POINT, N_POINTS } from './points'
import { parsePose, toRightHanded } from './poseData'
import { segmentPose } from './segment'
import { applyAnalysisFile, makeRep, newSession, toAnalysisFile } from '../ui/session'
import { parseAnalysisFile } from '../storage/analysisFile'
import type { MotionKind } from './keyframes'

const poseFiles = import.meta.glob(['../../../exports/*.lite.s12.pose.json', '../../../exports/*.heavy.f*.pose.json'], {
  eager: true,
  import: 'default',
})
const files = (re: RegExp) =>
  Object.keys(poseFiles)
    .filter((k) => re.test(k))
    .sort()
    .map((k) => ({ name: k.split('/').pop()!, data: poseFiles[k] as PoseExport }))

/**
 * 動画を左右反転したときに MediaPipe が返すはずの形: 画像の x を反転(1 − x)、world の x を反転し、
 * 見た目で名前を付けるので左右の点が入れ替わる(右腕が左腕に見える)。奥行き(z)はカメラが同じなので変わらない
 */
function flipVideo(d: PoseExport): PoseExport {
  const flipPts = (pts: number[][] | null, xFlip: (x: number) => number) =>
    pts && MIRROR_POINT.map((m) => [xFlip(pts[m][0]), ...pts[m].slice(1)])
  return {
    ...d,
    frames: d.frames.map((f) => ({ ...f, lm: flipPts(f.lm, (x) => 1 - x), world: flipPts(f.world, (x) => -x) })),
  }
}

describe('左右の点の対応', () => {
  it('名前の l_ と r_ を入れ替えた点になる(鼻は自分自身)', () => {
    for (let j = 0; j < N_POINTS; j++) {
      const name = LANDMARK_NAMES[j]
      // l_xxx ⇔ r_xxx、mouth_l ⇔ mouth_r
      const swapped = name.replace(/^([lr])_|_([lr])$/, (s) => s.replace(/[lr]/, (c) => (c === 'l' ? 'r' : 'l')))
      expect(LANDMARK_NAMES[MIRROR_POINT[j]], name).toBe(swapped)
      expect(MIRROR_POINT[MIRROR_POINT[j]]).toBe(j)
    }
    expect(MIRROR_POINT[0]).toBe(0)
  })

  it('右はそのまま、左は名前を入れ替えて world の奥行きを反転する(元は変えない)', () => {
    const lm = Array.from({ length: N_POINTS }, (_, j) => [j / 100, 0.5 + j / 200, 0, 0.9])
    const world = Array.from({ length: N_POINTS }, (_, j) => [j, -j, 10 + j])
    const data = {
      format: 'baseball-form-analyzer/pose',
      version: 1,
      source: { display_width: 1920, display_height: 1080, real_time_scale: 0.25, capture_fps: 120, file_fps: 30, frame_count: 1, file_name: 'x.mp4' },
      range: { first_frame: 0, last_frame: 0 },
      pose: { model: 'heavy' },
      frames: [{ i: 0, t_file: 0, t_real: 0, lm, world, infer_ms: 0 }],
    } as unknown as PoseExport
    const pose = parsePose(data)
    expect(toRightHanded(pose, 'R')).toBe(pose)
    const left = toRightHanded(pose, 'L')
    for (let j = 0; j < N_POINTS; j++) {
      const m = MIRROR_POINT[j]
      expect(left.xy.x[j][0]).toBe(pose.xy.x[m][0])
      expect(left.xy.y[j][0]).toBe(pose.xy.y[m][0])
      expect(left.vis[j][0]).toBe(pose.vis[m][0])
      expect(left.world.x[j][0]).toBe(pose.world.x[m][0])
      expect(left.world.y[j][0]).toBe(pose.world.y[m][0])
      expect(left.world.z[j][0]).toBe(-pose.world.z[m][0])
    }
    expect(pose.xy.x[11][0]).toBeCloseTo(0.11 * 1920)
    expect(pose.world.z[11][0]).toBe(21)
  })
})

describe('解析結果のファイルに左右を残す', () => {
  it('書き出して読み込むと左右が戻る。左右のない古いファイルは右', () => {
    const s = newSession()
    s.hand = 'L'
    const f = parseAnalysisFile(JSON.parse(JSON.stringify(toAnalysisFile(s))))
    expect(f.hand).toBe('L')
    const t = newSession()
    applyAnalysisFile(t, f)
    expect(t.hand).toBe('L')
    delete f.hand
    applyAnalysisFile(t, f)
    expect(t.hand).toBe('R')
    expect(() => parseAnalysisFile({ ...f, hand: 'X' })).toThrow()
  })
})

/** 元の動画を右、反転した動画を左として解析して、キーフレーム・特徴量・向きを比べる */
function expectSameAsMirrored(motion: MotionKind, list: Array<{ name: string; data: PoseExport }>) {
  for (const { name, data } of list) {
    const right = makeRep(motion, 'R', 1, data, 'auto', null)
    const left = makeRep(motion, 'L', 1, flipVideo(data), 'auto', null)
    expect(right.error, name).toBeNull()
    expect(left.error, name).toBeNull()
    const a = right.analysis!
    const b = left.analysis!
    expect(b.frames, name).toEqual(a.frames)
    expect(b.direction, name).toBe(-a.direction)
    expect(b.shake.move, name).toBeCloseTo(a.shake.move, 9)
    expect(Object.keys(b.features).sort()).toEqual(Object.keys(a.features).sort())
    for (const [k, v] of Object.entries(a.features)) {
      if (Number.isNaN(v)) expect(b.features[k], `${name} ${k}`).toBeNaN()
      else expect(Math.abs(b.features[k] - v), `${name} ${k}: 右 ${v} / 左 ${b.features[k]}`).toBeLessThan(1e-9)
    }
  }
}

const pitching = files(/\/889\.heavy\.f/)
const batting = files(/\/890\.heavy\.f/).filter((f) => !f.name.includes('f3924-4476'))
const stage1 = files(/\.lite\.s12\.pose\.json$/)

describe.skipIf(!pitching.length)('左右反転した自分の動画を左として解析する(exports/ がある環境だけ)', () => {
  it('投球(889): キーフレーム・全指標(3D を含む)が元と同じ', () => expectSameAsMirrored('pitching', pitching))
  it.skipIf(!batting.length)('打撃(890): キーフレーム・全指標が元と同じ', () => expectSameAsMirrored('batting', batting))
  it.skipIf(!stage1.length)('1段目の分割が元と同じ', () => {
    for (const { name, data } of stage1) {
      const a = segmentPose(parsePose(data)).segments
      const b = segmentPose(toRightHanded(parsePose(flipVideo(data)), 'L')).segments
      expect(b.map((x) => [x.startFrame, x.accepted]), name).toEqual(a.map((x) => [x.startFrame, x.accepted]))
    }
  })
})
