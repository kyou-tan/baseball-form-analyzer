import { describe, expect, it } from 'vitest'
import { findFrameGaps, frameIndexAt, frameRange, median, nearestFrame, realTimeScale, seekTimeForFrame } from './frames'

const pts = [0.0369, 0.0702, 0.1034, 0.1367]

describe('frameIndexAt', () => {
  it('pts <= t の最後のコマを返す', () => {
    expect(frameIndexAt(pts, 0.0369)).toBe(0)
    expect(frameIndexAt(pts, 0.07)).toBe(0)
    expect(frameIndexAt(pts, 0.0702)).toBe(1)
    expect(frameIndexAt(pts, 10)).toBe(3)
  })
  it('先頭より前は 0、空なら -1', () => {
    expect(frameIndexAt(pts, 0)).toBe(0)
    expect(frameIndexAt([], 0)).toBe(-1)
  })
})

describe('nearestFrame', () => {
  it('最も近いコマと差を返す', () => {
    expect(nearestFrame(pts, 0.0701).index).toBe(1)
    expect(nearestFrame(pts, 0.0701).errorSec).toBeCloseTo(-0.0001, 12)
    expect(nearestFrame(pts, 0.04).index).toBe(0)
  })
})

describe('seekTimeForFrame', () => {
  it('コマの真ん中の時刻', () => {
    expect(seekTimeForFrame([0, 1 / 30], [1 / 30, 1 / 30], 1)).toBeCloseTo(1.5 / 30, 12)
  })
})

describe('realTimeScale', () => {
  it('撮影120fps・ファイル30fps なら 1/4', () => expect(realTimeScale(30, 120)).toBe(0.25))
  it('撮影fpsが不明なら 1', () => {
    expect(realTimeScale(30, null)).toBe(1)
    expect(realTimeScale(30, 0)).toBe(1)
  })
})

describe('median', () => {
  it('奇数個・偶数個', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
    expect(median([])).toBeNaN()
  })
})

describe('findFrameGaps', () => {
  it('中央値の factor 倍を超える間隔を返す(最後のコマは対象外)', () => {
    const d = 1 / 30
    const gaps = findFrameGaps([d, d, 3 * d, d, 5 * d], 1.5)
    expect(gaps.map((g) => g.index)).toEqual([2])
    expect(gaps[0].ratio).toBeCloseTo(3, 9)
  })
})

describe('frameRange', () => {
  it('範囲内に表示が始まるコマ', () => {
    expect(frameRange(pts, 0.05, 0.11)).toEqual([1, 2])
    expect(frameRange(pts, 0, 1)).toEqual([0, 3])
  })
  it('空の範囲', () => {
    expect(frameRange(pts, 0.08, 0.09)).toEqual([2, 1])
  })
})
