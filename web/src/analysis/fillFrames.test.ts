// 間引いて推定した2段目を、全コマの並びに直す処理(2026-12-19)

import { describe, expect, it } from 'vitest'
import type { PoseExport } from '../pose/poseExport'
import { applyPoseFiles, makeRep, newSession } from '../ui/session'
import { N_POINTS } from './points'
import { fillFrames, parsePose, parseStage2 } from './poseData'
import { stage2FrameStep } from './segment'

/** first から step おきに推定した結果。点の座標はコマ番号に比例する。none のコマは人なし、drop のコマは取りこぼし */
function thinned(first: number, last: number, step: number, opt: { none?: number[]; drop?: number[]; frameCount?: number } = {}): PoseExport {
  const frames = []
  for (let i = first; i <= last; i += step) {
    if (opt.drop?.includes(i)) continue
    const none = opt.none?.includes(i)
    frames.push({
      i,
      t_file: i / 30,
      t_real: i / 120,
      lm: none ? null : Array.from({ length: N_POINTS }, (_, j) => [i / 1000, j / 100, 0, 0.5 + i / 1000]),
      world: none ? null : Array.from({ length: N_POINTS }, (_, j) => [i, j, -i, 0.9]),
      infer_ms: 0,
    })
  }
  return {
    format: 'baseball-form-analyzer/pose',
    version: 1,
    source: { display_width: 1000, display_height: 100, real_time_scale: 0.25, capture_fps: 120, file_fps: 30, frame_count: opt.frameCount ?? 1000, file_name: 'x.mp4' },
    range: { first_frame: first, last_frame: last },
    frame_step: step,
    pose: { model: 'heavy' },
    frames,
  } as unknown as PoseExport
}

describe('fillFrames: 間引いたコマを直線で補う', () => {
  it('全コマの並びになり、間は前後の平均(時刻・座標・visibility・3D)', () => {
    const p = parseStage2(thinned(10, 14, 2))
    expect(Array.from(p.frame)).toEqual([10, 11, 12, 13, 14])
    expect(p.frameStep).toBe(1)
    p.frame.forEach((f, k) => {
      expect(p.tReal[k]).toBeCloseTo(f / 120, 12)
      expect(p.xy.x[3][k]).toBeCloseTo(f, 9)
      expect(p.xy.y[3][k]).toBeCloseTo(3, 9)
      expect(p.vis[3][k]).toBeCloseTo(0.5 + f / 1000, 9)
      expect(p.world.z[3][k]).toBeCloseTo(-f, 9)
      expect(p.detected[k]).toBe(1)
    })
  })
  it('全コマ推定した結果はそのまま返す', () => {
    const p = parsePose(thinned(10, 14, 1))
    expect(fillFrames(p, 14)).toBe(p)
  })
  it('隣が人なし・取りこぼしなら、間のコマも欠損にする(0 との平均にしない)', () => {
    for (const opt of [{ none: [12] }, { drop: [12] }]) {
      const p = parseStage2(thinned(10, 16, 2, opt))
      expect(Array.from(p.detected)).toEqual([1, 0, 0, 0, 1, 1, 1])
      expect(Array.from(p.xy.x[0], (v) => (Number.isNaN(v) ? null : Math.round(v)))).toEqual([10, null, null, null, 14, 15, 16])
      expect(Array.from(p.vis[0], (v) => v > 0)).toEqual([true, false, false, false, true, true, true])
      expect(p.tReal[2]).toBeCloseTo(12 / 120, 12)
    }
  })
  it('範囲が間引きの倍数でないときも、コマ数は範囲どおり(端は欠損、時刻は続く)', () => {
    const p = parseStage2(thinned(10, 15, 2))
    expect(Array.from(p.frame)).toEqual([10, 11, 12, 13, 14, 15])
    expect(p.xy.x[0][4]).toBeCloseTo(14, 9)
    expect(p.xy.x[0][5]).toBeNaN()
    expect(p.detected[5]).toBe(0)
    expect(p.tReal[5]).toBeCloseTo(15 / 120, 12)
  })
  it('球を作るときも補う。範囲は推定した範囲のまま', () => {
    const r = makeRep('pitching', 'L', 1, thinned(10, 15, 2), 'auto', null)
    expect(r.range).toEqual([10, 15])
    expect(r.pose.frame.length).toBe(6)
  })
})

describe('2段目の間引き', () => {
  it('実時間 60fps 相当。撮影fpsが 60 以下なら全コマ', () => {
    expect([240, 120, 119.88, 60, 30].map(stage2FrameStep)).toEqual([4, 2, 2, 1, 1])
  })
  it('書き出したファイルの1段目と2段目を、範囲で見分ける(2段目も間引いているため)', () => {
    const s = newSession()
    applyPoseFiles(s, [thinned(40, 60, 2), thinned(0, 99, 12, { frameCount: 100 }), thinned(10, 30, 1)])
    expect(s.stage1?.frame_step).toBe(12)
    expect(s.reps.map((r) => r.range)).toEqual([[10, 30], [40, 60]])
  })
})
