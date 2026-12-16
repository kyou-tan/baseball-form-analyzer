import { describe, expect, it } from 'vitest'
import type { Mp4Info } from '../video/mp4'
import { LANDMARK_COUNT, type PoseFrame } from './messages'
import { buildPoseExport, exportFileName, LANDMARK_NAMES, roundTo, unpackLandmarks } from './poseExport'

function fakeInfo(frameCount: number): Mp4Info {
  const pts = new Float64Array(frameCount).map((_, i) => i / 30)
  return {
    video: {
      codec: 'hvc1',
      codedWidth: 1920,
      codedHeight: 1080,
      rotationDeg: 180,
      frameCount,
      framePtsSec: pts,
      frameDurSec: new Float64Array(frameCount).fill(1 / 30),
      keyframes: [0],
      durationSec: frameCount / 30,
      fileFps: 30,
    },
    captureFps: 120,
    metadata: {},
  }
}

function fakePose(i: number, withPerson = true): PoseFrame {
  const lm = new Float32Array(LANDMARK_COUNT * 4)
  for (let k = 0; k < LANDMARK_COUNT; k++) lm.set([k / 100, 0.5, -0.1, 0.9], k * 4)
  return { frameIndex: i, ptsSec: i / 30, landmarks: withPerson ? lm : null, worldLandmarks: withPerson ? lm : null, inferMs: 20.04 }
}

describe('LANDMARK_NAMES', () => {
  it('33点で、設計書で使う番号の名前が合っている', () => {
    expect(LANDMARK_NAMES).toHaveLength(33)
    expect(LANDMARK_NAMES[0]).toBe('nose')
    expect(LANDMARK_NAMES[11]).toBe('l_shoulder')
    expect(LANDMARK_NAMES[16]).toBe('r_wrist')
    expect(LANDMARK_NAMES[23]).toBe('l_hip')
    expect(LANDMARK_NAMES[25]).toBe('l_knee')
    expect(LANDMARK_NAMES[28]).toBe('r_ankle')
    expect(LANDMARK_NAMES[30]).toBe('r_heel')
  })
})

describe('roundTo / unpackLandmarks', () => {
  it('桁数で丸める', () => {
    expect(roundTo(0.123456789, 5)).toBe(0.12346)
    expect(roundTo(-0.000004, 5)).toBe(-0)
  })
  it('33点 × [x, y, z, v] に直す', () => {
    const out = unpackLandmarks(fakePose(0).landmarks, 5)!
    expect(out).toHaveLength(33)
    expect(out[10]).toEqual([0.1, 0.5, -0.1, 0.9])
  })
  it('null はそのまま、点の数が違えばエラー', () => {
    expect(unpackLandmarks(null, 5)).toBeNull()
    expect(() => unpackLandmarks(new Float32Array(8), 5)).toThrow()
  })
})

describe('buildPoseExport', () => {
  const ex = buildPoseExport({
    fileName: '890.mp4',
    info: fakeInfo(10),
    displayWidth: 1920,
    displayHeight: 1080,
    model: 'lite',
    delegate: 'GPU',
    firstFrame: 2,
    lastFrame: 5,
    poses: [fakePose(5), fakePose(3, false), fakePose(2), fakePose(9)],
    missingFrames: [4],
    now: new Date('2026-12-16T00:00:00Z'),
  })
  it('範囲内のコマだけをコマ番号順に入れる', () => {
    expect(ex.frames.map((f) => f.i)).toEqual([2, 3, 5])
  })
  it('実時間は ファイル時刻 × (ファイルfps ÷ 撮影fps)', () => {
    expect(ex.source.real_time_scale).toBe(0.25)
    expect(ex.frames[0].t_file).toBeCloseTo(2 / 30, 6)
    expect(ex.frames[0].t_real).toBeCloseTo(2 / 120, 6)
  })
  it('人がいないコマは null', () => {
    expect(ex.frames[1].lm).toBeNull()
    expect(ex.frames[1].world).toBeNull()
  })
  it('表示サイズ・範囲・取りこぼし・モデルを記録する', () => {
    expect(ex.source.display_width).toBe(1920)
    expect(ex.range).toEqual({ first_frame: 2, last_frame: 5 })
    expect(ex.frame_step).toBe(1)
    expect(ex.missing_frames).toEqual([4])
    expect(ex.pose.model).toBe('lite')
    expect(ex.version).toBe(1)
  })
  it('JSON にして戻しても同じ', () => {
    expect(JSON.parse(JSON.stringify(ex))).toEqual(ex)
  })
})

describe('exportFileName', () => {
  it('全コマなら範囲を付けない', () => {
    expect(exportFileName('889.mp4', 'lite', 0, 4983, 4984)).toBe('889.lite.pose.json')
  })
  it('一部なら範囲を付ける', () => {
    expect(exportFileName('889.mp4', 'heavy', 120, 479, 4984)).toBe('889.heavy.f120-479.pose.json')
  })
  it('ファイル名に使えない文字は _ にする', () => {
    expect(exportFileName('my video (1).MP4', 'full', 0, 9, 10)).toBe('my_video_1_.full.pose.json')
  })
  it('間引いたら .s<コマ数> を付ける', () => {
    expect(exportFileName('889.mp4', 'lite', 0, 4983, 4984, 12)).toBe('889.lite.s12.pose.json')
    expect(exportFileName('889.mp4', 'lite', 100, 200, 4984, 6)).toBe('889.lite.s6.f100-200.pose.json')
  })
  it('.gitignore の *.pose.json に当たる', () => {
    expect(exportFileName('a.mp4', 'lite', 0, 1, 5)).toMatch(/\.pose\.json$/)
  })
})
