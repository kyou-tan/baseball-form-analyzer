import { describe, expect, it } from 'vitest'
import { CONFIG } from './config'

describe('CONFIG', () => {
  it('3種類のモデルの URL がある', () => {
    for (const m of ['lite', 'full', 'heavy'] as const) {
      expect(CONFIG.pose.modelUrls[m]).toMatch(/^https:\/\/.+\.task$/)
    }
  })
  it('閾値が 0〜1 の範囲', () => {
    expect(CONFIG.draw.minVisibility).toBeGreaterThanOrEqual(0)
    expect(CONFIG.draw.minVisibility).toBeLessThanOrEqual(1)
  })
})
