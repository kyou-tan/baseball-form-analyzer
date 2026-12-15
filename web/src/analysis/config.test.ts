import { describe, expect, it } from 'vitest'
import { CONFIG } from './config'

describe('CONFIG', () => {
  it('オブジェクトとして読み込める(Vitest の動作確認用)', () => {
    expect(typeof CONFIG).toBe('object')
  })
})
