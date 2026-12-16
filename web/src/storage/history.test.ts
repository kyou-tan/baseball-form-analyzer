import { describe, expect, it } from 'vitest'
import type { AnalysisHead } from './db'
import { findByVideo, remainingRanges, speedTrend } from './history'

const head = (o: Partial<AnalysisHead>): AnalysisHead => ({
  id: 'x',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  recordedAt: '2026-12-01T00:00:00Z',
  motion: 'pitching',
  videoFileName: 'a.mp4',
  frameCount: 100,
  speedKmh: null,
  memo: '',
  plan: [],
  repCount: 1,
  pending: 0,
  ...o,
})

describe('remainingRanges', () => {
  it('解析済みの範囲を除く。手で足した球は計画に影響しない', () => {
    const plan: Array<[number, number]> = [[0, 10], [20, 30], [40, 50]]
    expect(remainingRanges(plan, [{ range: [20, 30] }, { range: [60, 70] }])).toEqual([[0, 10], [40, 50]])
  })
  it('全部済んでいれば空', () => {
    expect(remainingRanges([[0, 10]], [{ range: [0, 10] }])).toEqual([])
  })
})

describe('findByVideo', () => {
  const heads = [
    head({ id: 'old', updatedAt: '2026-12-01T00:00:00Z' }),
    head({ id: 'new', updatedAt: '2026-12-05T00:00:00Z' }),
    head({ id: 'other', videoFileName: 'b.mp4' }),
    head({ id: 'len', frameCount: 999, updatedAt: '2026-12-09T00:00:00Z' }),
  ]
  it('名前とコマ数が同じもののうち、最後に更新したもの', () => {
    expect(findByVideo(heads, 'a.mp4', 100)?.id).toBe('new')
  })
  it('なければ null', () => {
    expect(findByVideo(heads, 'c.mp4', 100)).toBeNull()
  })
})

describe('speedTrend', () => {
  it('球速を入力した分だけ、撮った日の古い順', () => {
    const r = speedTrend([
      head({ recordedAt: '2026-12-03T00:00:00Z', speedKmh: 100 }),
      head({ recordedAt: '2026-12-02T00:00:00Z' }),
      head({ recordedAt: '2026-12-01T00:00:00Z', speedKmh: 95 }),
    ])
    expect(r.map((p) => p.speedKmh)).toEqual([95, 100])
  })
})
