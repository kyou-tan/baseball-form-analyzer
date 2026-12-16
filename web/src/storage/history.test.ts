import { describe, expect, it } from 'vitest'
import type { AnalysisHead } from './db'
import { findByVideo, findImported, remainingRanges, shotAt, speedTrend } from './history'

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

describe('findImported', () => {
  const heads = [head({ id: 'a', createdAt: '2026-12-01T10:00:00Z' }), head({ id: 'b', createdAt: '2026-12-02T10:00:00Z' })]
  it('動画の名前と書き出した日時が同じもの', () => {
    expect(findImported(heads, 'a.mp4', '2026-12-02T10:00:00Z')?.id).toBe('b')
  })
  it('日時か名前が違えば null', () => {
    expect(findImported(heads, 'a.mp4', '2026-12-03T10:00:00Z')).toBeNull()
    expect(findImported(heads, 'b.mp4', '2026-12-01T10:00:00Z')).toBeNull()
  })
})

describe('shotAt', () => {
  it('撮影日時が分からなければ作成日時', () => {
    expect(shotAt(head({ recordedAt: null, createdAt: '2026-11-30T00:00:00Z' }))).toBe('2026-11-30T00:00:00Z')
    expect(shotAt(head({ recordedAt: '2026-12-05T00:00:00Z' }))).toBe('2026-12-05T00:00:00Z')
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
  it('撮影日時が分からない解析は作成日時の位置に並ぶ', () => {
    const r = speedTrend([
      head({ recordedAt: '2026-12-03T00:00:00Z', speedKmh: 100 }),
      head({ recordedAt: null, createdAt: '2026-12-02T00:00:00Z', speedKmh: 98 }),
    ])
    expect(r.map((p) => p.speedKmh)).toEqual([98, 100])
  })
  it('動作ごとに分ける(motion のない古い解析は投球)', () => {
    const old = { ...head({ speedKmh: 90 }), motion: undefined } as unknown as AnalysisHead
    const heads = [old, head({ speedKmh: 100 }), head({ motion: 'batting', speedKmh: 110 })]
    expect(speedTrend(heads).map((p) => p.speedKmh)).toEqual([90, 100])
    expect(speedTrend(heads, 'batting').map((p) => p.speedKmh)).toEqual([110])
  })
})
