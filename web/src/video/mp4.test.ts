import { describe, expect, it } from 'vitest'
import { computePresentationTimes, parseMoov, readMp4Info, rotationFromMatrix } from './mp4'

// ---- テスト用の MP4 ボックスを組み立てる小さな道具 ----
type Bytes = number[]
const u8 = (n: number): Bytes => [n & 0xff]
const u16 = (n: number): Bytes => [(n >>> 8) & 0xff, n & 0xff]
const u32 = (n: number): Bytes => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const i32 = (n: number): Bytes => u32(n >>> 0)
const str = (s: string): Bytes => [...s].map((c) => c.charCodeAt(0))
const zeros = (n: number): Bytes => new Array<number>(n).fill(0)
const f32 = (x: number): Bytes => {
  const v = new DataView(new ArrayBuffer(4))
  v.setFloat32(0, x)
  return [v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)]
}
const box = (type: string, ...parts: Bytes[]): Bytes => {
  const body = parts.flat()
  return [...u32(body.length + 8), ...str(type), ...body]
}
const fullBox = (type: string, version: number, ...parts: Bytes[]): Bytes =>
  box(type, u8(version), [0, 0, 0], ...parts)

const fx = (x: number): Bytes => i32(Math.round(x * 65536))
/** 回転行列 (a, b, c, d) を持つ tkhd(version 0) */
const tkhd = (a: number, b: number, c: number, d: number): Bytes =>
  fullBox('tkhd', 0, zeros(4 + 4 + 4 + 4 + 4), zeros(8 + 2 + 2 + 2 + 2), fx(a), fx(b), u32(0), fx(c), fx(d), u32(0), zeros(8), u32(0x40000000), fx(1920), fx(1080))
const timescaleBox = (type: string, timescale: number, duration: number): Bytes =>
  fullBox(type, 0, zeros(8), u32(timescale), u32(duration), zeros(type === 'mvhd' ? 80 : 4))
const hdlr = (handler: string): Bytes => fullBox('hdlr', 0, u32(0), str(handler), zeros(12), [0])
const stsd = (codec: string, w: number, h: number): Bytes =>
  fullBox('stsd', 0, u32(1), box(codec, zeros(6), u16(1), zeros(16), u16(w), u16(h), zeros(50)))
const stts = (entries: Array<[number, number]>): Bytes =>
  fullBox('stts', 0, u32(entries.length), ...entries.map(([c, d]) => [...u32(c), ...u32(d)]))
const stss = (oneBased: number[]): Bytes => fullBox('stss', 0, u32(oneBased.length), ...oneBased.map(u32))
const elst = (entries: Array<[number, number]>): Bytes =>
  fullBox('elst', 0, u32(entries.length), ...entries.map(([dur, mt]) => [...u32(dur), ...i32(mt), ...u32(0x00010000)]))

/** Android 形式の moov/meta(QuickTime 形式で version/flags なし) */
const androidMeta = (captureFps: number): Bytes =>
  box(
    'meta',
    fullBox('hdlr', 0, u32(0), str('mdta'), zeros(12), [0]),
    fullBox(
      'keys',
      0,
      u32(2),
      box('mdta', str('com.android.version')),
      box('mdta', str('com.android.capture.fps')),
    ),
    box(
      'ilst',
      [...u32(8 + 8 + 8 + 2), ...u32(1), ...box('data', u32(1), u32(0), str('17'))],
      [...u32(8 + 8 + 8 + 4), ...u32(2), ...box('data', u32(23), u32(0), f32(captureFps))],
    ),
  )

interface MovieOptions {
  rotation?: [number, number, number, number]
  edit?: Array<[number, number]>
  captureFps?: number
  stts?: Array<[number, number]>
  keyframes?: number[]
}

function movie(o: MovieOptions = {}): ArrayBuffer {
  const [a, b, c, d] = o.rotation ?? [1, 0, 0, 1]
  const videoTrak = box(
    'trak',
    tkhd(a, b, c, d),
    ...(o.edit ? [box('edts', elst(o.edit))] : []),
    box(
      'mdia',
      timescaleBox('mdhd', 90000, 0),
      hdlr('vide'),
      box(
        'minf',
        box(
          'stbl',
          stsd('hvc1', 1920, 1080),
          stts(o.stts ?? [[4, 3000]]),
          ...(o.keyframes ? [stss(o.keyframes)] : []),
        ),
      ),
    ),
  )
  const soundTrak = box('trak', tkhd(1, 0, 0, 1), box('mdia', timescaleBox('mdhd', 48000, 0), hdlr('soun')))
  const moov = box(
    'moov',
    timescaleBox('mvhd', 10000, 0),
    ...(o.captureFps !== undefined ? [androidMeta(o.captureFps)] : []),
    soundTrak,
    videoTrak,
  )
  return new Uint8Array(moov).buffer
}

describe('rotationFromMatrix', () => {
  it('単位行列は 0 度', () => expect(rotationFromMatrix(1, 0)).toBe(0))
  it('Android の縦撮り(a=0, b=1)は 90 度', () => expect(rotationFromMatrix(0, 1)).toBe(90))
  it('上下逆さ(a=-1, b=0)は 180 度', () => expect(rotationFromMatrix(-1, 0)).toBe(180))
  it('a=0, b=-1 は 270 度', () => expect(rotationFromMatrix(0, -1)).toBe(270))
  it('90 度単位でない回転はエラー', () => expect(() => rotationFromMatrix(Math.SQRT1_2, Math.SQRT1_2)).toThrow())
})

describe('computePresentationTimes', () => {
  it('ctts が無ければデコード時刻の累積和', () => {
    expect(computePresentationTimes([[2, 3000], [1, 2984]], null).pts).toEqual([0, 3000, 6000])
  })
  it('B フレームの ctts で表示順に並べ替える', () => {
    // デコード順 I P B(dts 0,1,2)、表示順 I B P
    const r = computePresentationTimes([[3, 1]], [[1, 1], [1, 2], [1, 0]])
    expect(r.pts).toEqual([1, 2, 3])
    expect(r.decodeOrderOfPts).toEqual([0, 2, 1])
  })
})

describe('parseMoov', () => {
  it('コーデック・サイズ・コマ時刻・fps を読む', () => {
    const info = parseMoov(movie({ stts: [[1, 3000], [1, 2984], [1, 3000], [1, 2984]] }))
    const v = info.video
    expect(v.codec).toBe('hvc1')
    expect([v.codedWidth, v.codedHeight]).toEqual([1920, 1080])
    expect(v.frameCount).toBe(4)
    expect(Array.from(v.framePtsSec)).toEqual([0, 3000 / 90000, 5984 / 90000, 8984 / 90000])
    expect(v.frameDurSec[1]).toBeCloseTo(2984 / 90000, 12)
    // 最後のコマの長さは stts の最後の値
    expect(v.frameDurSec[3]).toBeCloseTo(2984 / 90000, 12)
    expect(v.durationSec).toBeCloseTo(11968 / 90000, 12)
    expect(v.fileFps).toBeCloseTo(4 / (11968 / 90000), 9)
    expect(v.rotationDeg).toBe(0)
    expect(info.captureFps).toBeNull()
  })

  it('Android の com.android.capture.fps を読む', () => {
    const info = parseMoov(movie({ captureFps: 120 }))
    expect(info.captureFps).toBe(120)
    expect(info.metadata['com.android.version']).toBe('17')
  })

  it('回転行列(890.mp4 と同じ上下逆さ)を読む', () => {
    expect(parseMoov(movie({ rotation: [-1, 0, 0, -1] })).video.rotationDeg).toBe(180)
  })

  it('編集リストの先頭の空白(889.mp4 と同じ 36.9ms)を表示時刻に足す', () => {
    // movie timescale 10000 で 369 = 36.9ms の空白、その後メディア時刻 0 から表示
    const v = parseMoov(movie({ edit: [[369, -1], [10000, 0]] })).video
    expect(v.framePtsSec[0]).toBeCloseTo(0.0369, 12)
    expect(v.framePtsSec[1]).toBeCloseTo(0.0369 + 3000 / 90000, 12)
  })

  it('編集リストの media_time 分だけ前を切り落とす', () => {
    const v = parseMoov(movie({ edit: [[10000, 3000]] })).video
    expect(v.framePtsSec[0]).toBeCloseTo(-3000 / 90000, 12)
    expect(v.framePtsSec[1]).toBe(0)
  })

  it('キーフレーム(stss、1 始まり)を 0 始まりで返す。無ければ全コマ', () => {
    expect(parseMoov(movie({ keyframes: [1, 3] })).video.keyframes).toEqual([0, 2])
    expect(parseMoov(movie()).video.keyframes).toEqual([0, 1, 2, 3])
  })

  it('moov が無ければエラー', () => {
    expect(() => parseMoov(new Uint8Array(box('free', zeros(8))).buffer)).toThrow(/moov/)
  })
})

describe('readMp4Info', () => {
  it('ftyp・mdat を飛ばして moov を読む(moov が後ろにある形)', async () => {
    const ftyp = box('ftyp', str('mp42'), u32(0), str('isom'))
    const mdat = box('mdat', zeros(1000))
    const bytes = new Uint8Array([...ftyp, ...mdat, ...new Uint8Array(movie({ captureFps: 120 }))])
    const info = await readMp4Info(new Blob([bytes]))
    expect(info.captureFps).toBe(120)
    expect(info.video.frameCount).toBe(4)
  })
})
