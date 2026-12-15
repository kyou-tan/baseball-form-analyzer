// MP4(ISO BMFF)のメタデータを読む最小限のパーサー。
// 動画本体(mdat)は読まず、moov ボックスだけを読む。
//
// MP4 は「ボックス」の入れ子でできている。各ボックスは
//   [サイズ 4バイト][種類 4文字][中身]
// の形で、サイズが 1 のときは直後の 8 バイトが本当のサイズ(64bit)になる。
// ここで使うボックス:
//   moov/mvhd            動画全体の時間の単位(timescale)と長さ
//   moov/meta(keys,ilst) Android が書く追加情報。com.android.capture.fps(撮影fps)など
//   trak/tkhd            トラックの表示サイズと回転行列
//   trak/edts/elst       編集リスト。先頭の空白(最初のコマが表示されるまでの時間)
//   mdia/mdhd            トラックの時間の単位
//   stbl/stsd            コーデック(hvc1 = HEVC、avc1 = H.264)
//   stbl/stts            各コマの長さ(デコード時刻の差分)
//   stbl/ctts            デコード時刻と表示時刻のずれ(B フレームがあるとき)
//   stbl/stss            キーフレームの番号

export interface Mp4VideoInfo {
  /** コーデックの種類(stsd の最初のエントリ。例: hvc1, avc1) */
  codec: string
  /** 符号化された画像の幅・高さ(回転前) */
  codedWidth: number
  codedHeight: number
  /** 表示時の時計回りの回転角(tkhd の行列から求めた値) */
  rotationDeg: 0 | 90 | 180 | 270
  /** コマ数 */
  frameCount: number
  /** 各コマの表示時刻(秒、ファイル上の時刻。編集リストを反映済み、昇順) */
  framePtsSec: Float64Array
  /** 各コマの長さ(秒、ファイル上の時刻。表示順) */
  frameDurSec: Float64Array
  /** キーフレームのコマ番号(0 始まり、表示順) */
  keyframes: number[]
  /** 長さ(秒、ファイル上の時刻) */
  durationSec: number
  /** ファイル上の平均fps(コマ数 ÷ 長さ) */
  fileFps: number
}

export interface Mp4Info {
  video: Mp4VideoInfo
  /** com.android.capture.fps(撮影fps)。無ければ null */
  captureFps: number | null
  /** moov/meta の keys/ilst から読めた値すべて(文字列か数値) */
  metadata: Record<string, string | number>
}

/** ボックスの位置情報 */
interface Box {
  type: string
  /** ボックスの先頭(ヘッダを含む)のオフセット */
  start: number
  /** 中身の先頭のオフセット */
  body: number
  /** ボックスの終わり(次のボックスの先頭) */
  end: number
}

function fourcc(v: DataView, off: number): string {
  return String.fromCharCode(v.getUint8(off), v.getUint8(off + 1), v.getUint8(off + 2), v.getUint8(off + 3))
}

function readU64(v: DataView, off: number): number {
  // 2^53 を超える値は動画では出てこない前提
  return v.getUint32(off) * 2 ** 32 + v.getUint32(off + 4)
}

function readI64(v: DataView, off: number): number {
  return Number(v.getBigInt64(off))
}

/** [start, end) の範囲にあるボックスを順に列挙する */
function* boxes(v: DataView, start: number, end: number): Generator<Box> {
  let pos = start
  while (pos + 8 <= end) {
    let size = v.getUint32(pos)
    const type = fourcc(v, pos + 4)
    let header = 8
    if (size === 1) {
      size = readU64(v, pos + 8)
      header = 16
    } else if (size === 0) {
      size = end - pos // ファイルの最後まで
    }
    if (size < header || pos + size > end) {
      throw new Error(`MP4 のボックス ${type} のサイズが不正です(位置 ${pos})`)
    }
    yield { type, start: pos, body: pos + header, end: pos + size }
    pos += size
  }
}

function child(v: DataView, parent: Box, type: string): Box | undefined {
  for (const b of boxes(v, parent.body, parent.end)) if (b.type === type) return b
  return undefined
}

function children(v: DataView, parent: Box, type: string): Box[] {
  return [...boxes(v, parent.body, parent.end)].filter((b) => b.type === type)
}

function path(v: DataView, parent: Box, ...types: string[]): Box | undefined {
  let cur: Box | undefined = parent
  for (const t of types) {
    if (!cur) return undefined
    cur = child(v, cur, t)
  }
  return cur
}

/**
 * meta ボックスの中身の先頭を返す。
 * ISO 形式の meta は version/flags(4バイト)を持つが、QuickTime 形式(Android が moov 直下に書く)は持たない。
 * 先頭 4 バイトが 0 で、その次にボックスが続いていれば ISO 形式とみなす。
 */
function metaBody(v: DataView, meta: Box): Box {
  if (meta.body + 12 <= meta.end && v.getUint32(meta.body) === 0) {
    return { ...meta, body: meta.body + 4 }
  }
  return meta
}

/** moov/meta の keys + ilst(QuickTime のメタデータ形式)を読む */
function readMdtaMetadata(v: DataView, meta: Box): Record<string, string | number> {
  const m = metaBody(v, meta)
  const keysBox = child(v, m, 'keys')
  const ilst = child(v, m, 'ilst')
  const out: Record<string, string | number> = {}
  if (!keysBox || !ilst) return out

  // keys: version/flags(4) + entry_count(4) + [size(4) namespace(4) 名前]...
  const keys: string[] = []
  const count = v.getUint32(keysBox.body + 4)
  let pos = keysBox.body + 8
  for (let i = 0; i < count && pos + 8 <= keysBox.end; i++) {
    const size = v.getUint32(pos)
    let name = ''
    for (let p = pos + 8; p < pos + size; p++) name += String.fromCharCode(v.getUint8(p))
    keys.push(name)
    pos += size
  }

  // ilst: 子ボックスの種類が「keys の 1 始まりの番号」になっている。中に data ボックスがある
  for (const item of boxes(v, ilst.body, ilst.end)) {
    const keyIndex = v.getUint32(item.start + 4)
    const name = keys[keyIndex - 1]
    const data = child(v, item, 'data')
    if (!name || !data) continue
    // data: type indicator(4) + locale(4) + 値
    const typeCode = v.getUint32(data.body) & 0xffffff
    const valOff = data.body + 8
    const valLen = data.end - valOff
    if (typeCode === 1) {
      // UTF-8 文字列
      const bytes = new Uint8Array(v.buffer, v.byteOffset + valOff, valLen)
      out[name] = new TextDecoder().decode(bytes)
    } else if (typeCode === 23 && valLen === 4) {
      out[name] = v.getFloat32(valOff) // float32(ビッグエンディアン)
    } else if (typeCode === 24 && valLen === 8) {
      out[name] = v.getFloat64(valOff)
    } else if ((typeCode === 21 || typeCode === 22) && valLen >= 1 && valLen <= 4) {
      // 21 = 符号付き整数、22 = 符号なし整数(1〜4バイト)
      let n = 0
      for (let i = 0; i < valLen; i++) n = n * 256 + v.getUint8(valOff + i)
      if (typeCode === 21 && n >= 2 ** (valLen * 8 - 1)) n -= 2 ** (valLen * 8)
      out[name] = n
    }
  }
  return out
}

/** tkhd の行列(a b / c d、16.16 固定小数点)から時計回りの回転角を求める */
export function rotationFromMatrix(a: number, b: number): 0 | 90 | 180 | 270 {
  // 表示座標 (x', y') = (a*x + c*y, b*x + d*y)。回転だけなら a = cosθ, b = sinθ なので atan2(b, a)。
  // 例: Android の縦撮り(a=0, b=1)→ 90 度、890.mp4(a=-1, b=0)→ 180 度
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI)
  const norm = ((deg % 360) + 360) % 360
  const snapped = (Math.round(norm / 90) * 90) % 360
  if (Math.abs(snapped - norm) > 1 && Math.abs(snapped - norm) < 359) {
    throw new Error(`回転角 ${norm} 度は 90 度単位ではありません`)
  }
  return snapped as 0 | 90 | 180 | 270
}

function readTkhd(v: DataView, tkhd: Box): { rotationDeg: 0 | 90 | 180 | 270 } {
  const version = v.getUint8(tkhd.body)
  // version 0: 作成時刻などが 32bit、1: 64bit。行列の位置がずれる
  const matrixOff = tkhd.body + (version === 1 ? 52 : 40)
  const fx = (off: number) => v.getInt32(off) / 65536
  // 行列は a b u / c d v / x y w の順に 9 個。使うのは a と b だけ
  return { rotationDeg: rotationFromMatrix(fx(matrixOff), fx(matrixOff + 4)) }
}

function readTimescale(v: DataView, box: Box): { timescale: number; duration: number } {
  // mvhd / mdhd は同じ並び: version(1) flags(3) 作成時刻 変更時刻 timescale duration
  const version = v.getUint8(box.body)
  if (version === 1) {
    return { timescale: v.getUint32(box.body + 20), duration: readU64(v, box.body + 24) }
  }
  return { timescale: v.getUint32(box.body + 12), duration: v.getUint32(box.body + 16) }
}

/**
 * 編集リスト(elst)から、メディア時刻 → 表示時刻の対応を求める。
 * 戻り値: 表示時刻(秒) = (メディア時刻 - mediaStart) / mediaTimescale + offsetSec
 * 対応するのは「先頭の空白編集(media_time = -1)0個以上 + 通常の編集1つ」の形だけ。
 */
function readEditList(
  v: DataView,
  elst: Box | undefined,
  movieTimescale: number,
): { mediaStart: number; offsetSec: number } {
  if (!elst) return { mediaStart: 0, offsetSec: 0 }
  const version = v.getUint8(elst.body)
  const count = v.getUint32(elst.body + 4)
  const entrySize = version === 1 ? 20 : 12
  let offsetSec = 0
  let pos = elst.body + 8
  for (let i = 0; i < count; i++, pos += entrySize) {
    const segDuration = version === 1 ? readU64(v, pos) : v.getUint32(pos)
    const mediaTime = version === 1 ? readI64(v, pos + 8) : v.getInt32(pos + 4)
    if (mediaTime === -1) {
      offsetSec += segDuration / movieTimescale // 空白の編集: その分だけ表示が遅れる
      continue
    }
    return { mediaStart: mediaTime, offsetSec } // 最初の通常の編集だけを使う
  }
  return { mediaStart: 0, offsetSec }
}

/**
 * stts(各コマの長さ)と ctts(表示時刻のずれ)から、各コマの表示時刻を求める。
 * 戻り値はメディア時刻(トラックの timescale 単位)で、表示順に並べ替えてある。
 */
export function computePresentationTimes(
  stts: Array<[count: number, delta: number]>,
  ctts: Array<[count: number, offset: number]> | null,
): { pts: number[]; decodeOrderOfPts: number[] } {
  const dts: number[] = []
  let t = 0
  for (const [count, delta] of stts) {
    for (let i = 0; i < count; i++) {
      dts.push(t)
      t += delta
    }
  }
  const pts = dts.slice()
  if (ctts) {
    let i = 0
    for (const [count, offset] of ctts) {
      for (let k = 0; k < count && i < pts.length; k++, i++) pts[i] += offset
    }
  }
  // 表示順に並べ替える(B フレームが無ければデコード順と同じ)
  const order = pts.map((_, i) => i).sort((a, b) => pts[a] - pts[b])
  return { pts: order.map((i) => pts[i]), decodeOrderOfPts: order }
}

function readStts(v: DataView, box: Box): Array<[number, number]> {
  const count = v.getUint32(box.body + 4)
  const out: Array<[number, number]> = []
  for (let i = 0; i < count; i++) {
    const off = box.body + 8 + i * 8
    out.push([v.getUint32(off), v.getUint32(off + 4)])
  }
  return out
}

function readCtts(v: DataView, box: Box): Array<[number, number]> {
  const version = v.getUint8(box.body)
  const count = v.getUint32(box.body + 4)
  const out: Array<[number, number]> = []
  for (let i = 0; i < count; i++) {
    const off = box.body + 8 + i * 8
    out.push([v.getUint32(off), version === 1 ? v.getInt32(off + 4) : v.getUint32(off + 4)])
  }
  return out
}

function readStss(v: DataView, box: Box): number[] {
  const count = v.getUint32(box.body + 4)
  const out: number[] = []
  for (let i = 0; i < count; i++) out.push(v.getUint32(box.body + 8 + i * 4) - 1) // 1 始まり → 0 始まり
  return out
}

function readStsd(v: DataView, box: Box): { codec: string; width: number; height: number } {
  // version/flags(4) entry_count(4) 最初のエントリ: size(4) 種類(4) reserved(6) data_ref_index(2)
  // 映像のエントリ: pre_defined(2) reserved(2) pre_defined(12) width(2) height(2) ...
  const entry = box.body + 8
  const codec = fourcc(v, entry + 4)
  const width = v.getUint16(entry + 8 + 8 + 16)
  const height = v.getUint16(entry + 8 + 8 + 18)
  return { codec, width, height }
}

/** moov ボックス全体(ヘッダを含む)のバイト列を解析する */
export function parseMoov(buf: ArrayBuffer): Mp4Info {
  const v = new DataView(buf)
  const top = [...boxes(v, 0, buf.byteLength)]
  const moov = top.find((b) => b.type === 'moov')
  if (!moov) throw new Error('moov ボックスがありません')

  const mvhd = child(v, moov, 'mvhd')
  if (!mvhd) throw new Error('mvhd ボックスがありません')
  const movie = readTimescale(v, mvhd)

  const meta = child(v, moov, 'meta')
  const udtaMeta = path(v, moov, 'udta', 'meta')
  const metadata = {
    ...(udtaMeta ? readMdtaMetadata(v, udtaMeta) : {}),
    ...(meta ? readMdtaMetadata(v, meta) : {}),
  }
  const fpsRaw = metadata['com.android.capture.fps']
  const fpsNum = typeof fpsRaw === 'number' ? fpsRaw : typeof fpsRaw === 'string' ? Number(fpsRaw) : NaN
  const captureFps = Number.isFinite(fpsNum) && fpsNum > 0 ? fpsNum : null

  const videoTrak = children(v, moov, 'trak').find((trak) => {
    const hdlr = path(v, trak, 'mdia', 'hdlr')
    return hdlr !== undefined && fourcc(v, hdlr.body + 8) === 'vide'
  })
  if (!videoTrak) throw new Error('映像トラックがありません')

  const tkhd = child(v, videoTrak, 'tkhd')
  const mdhd = path(v, videoTrak, 'mdia', 'mdhd')
  const stbl = path(v, videoTrak, 'mdia', 'minf', 'stbl')
  if (!tkhd || !mdhd || !stbl) throw new Error('映像トラックに必要なボックスがありません')
  const sttsBox = child(v, stbl, 'stts')
  const stsdBox = child(v, stbl, 'stsd')
  if (!sttsBox || !stsdBox) throw new Error('stts / stsd ボックスがありません')

  const { rotationDeg } = readTkhd(v, tkhd)
  const media = readTimescale(v, mdhd)
  const edit = readEditList(v, path(v, videoTrak, 'edts', 'elst'), movie.timescale)
  const cttsBox = child(v, stbl, 'ctts')
  const stssBox = child(v, stbl, 'stss')
  const stts = readStts(v, sttsBox)
  const { pts, decodeOrderOfPts } = computePresentationTimes(stts, cttsBox ? readCtts(v, cttsBox) : null)

  const n = pts.length
  const framePtsSec = new Float64Array(n)
  for (let i = 0; i < n; i++) framePtsSec[i] = (pts[i] - edit.mediaStart) / media.timescale + edit.offsetSec

  // 各コマの長さ: 表示順で次のコマとの差。最後のコマは stts の最後の長さを使う
  const frameDurSec = new Float64Array(n)
  const lastDelta = stts.length > 0 ? stts[stts.length - 1][1] : 0
  for (let i = 0; i < n; i++) {
    frameDurSec[i] = i + 1 < n ? framePtsSec[i + 1] - framePtsSec[i] : lastDelta / media.timescale
  }

  // キーフレーム(stss が無ければ全コマがキーフレーム)。デコード順の番号を表示順の番号に直す
  const decodeToDisplay = new Array<number>(n)
  decodeOrderOfPts.forEach((dec, disp) => (decodeToDisplay[dec] = disp))
  const keyframes = stssBox
    ? readStss(v, stssBox)
        .filter((i) => i < n)
        .map((i) => decodeToDisplay[i])
        .sort((a, b) => a - b)
    : decodeToDisplay.map((_, i) => i)

  const stsd = readStsd(v, stsdBox)
  const durationSec = n > 0 ? framePtsSec[n - 1] + frameDurSec[n - 1] - framePtsSec[0] : 0

  return {
    video: {
      codec: stsd.codec,
      codedWidth: stsd.width,
      codedHeight: stsd.height,
      rotationDeg,
      frameCount: n,
      framePtsSec,
      frameDurSec,
      keyframes,
      durationSec,
      fileFps: durationSec > 0 ? n / durationSec : 0,
    },
    captureFps,
    metadata,
  }
}

/** ファイル(Blob)からトップレベルのボックスをたどって moov だけを読み、解析する */
export async function readMp4Info(file: Blob): Promise<Mp4Info> {
  let pos = 0
  while (pos + 8 <= file.size) {
    const head = new DataView(await file.slice(pos, pos + 16).arrayBuffer())
    let size = head.getUint32(0)
    const type = fourcc(head, 4)
    if (size === 1) size = readU64(head, 8)
    else if (size === 0) size = file.size - pos
    if (size < 8) throw new Error(`MP4 のボックス ${type} のサイズが不正です`)
    if (type === 'moov') {
      const buf = await file.slice(pos, pos + size).arrayBuffer()
      return parseMoov(buf)
    }
    pos += size
  }
  throw new Error('moov ボックスが見つかりません(MP4 ではない可能性があります)')
}
