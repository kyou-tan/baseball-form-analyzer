// <video> 要素から1コマずつ画像を取り出し、姿勢推定にかける。
// 2つの方式を比べるために両方を実装する(ステップ1の検証用)。
//
// シーク方式: 1コマずつ currentTime を動かし、requestVideoFrameCallback(rVFC)で
//             「実際に表示されたコマの時刻(mediaTime)」を確かめてから取り出す。確実だが遅い。
// 再生方式:   再生しながら rVFC で表示されたコマを取り出す。速いが、処理が追いつかないとコマを飛ばす。
//
// どちらも mediaTime を MP4 の時刻表(mp4.ts)と照合し、何コマ目かを決める。

import { CONFIG } from '../analysis/config'
import type { PoseClient } from '../pose/poseClient'
import type { PoseFrame } from '../pose/messages'
import { nearestFrame, seekTimeForFrame, steppedFrames } from './frames'
import type { Mp4VideoInfo } from './mp4'

export interface FrameRecord {
  /** 時刻表から決めたコマ番号 */
  frameIndex: number
  /** ブラウザが返した表示中のコマの時刻(秒)。取れなければ null */
  mediaTime: number | null
  /** mediaTime − 時刻表の pts(秒) */
  errorSec: number | null
  pose: PoseFrame
}

export interface RunStats {
  mode: 'seek' | 'play'
  firstFrame: number
  lastFrame: number
  /** 何コマごとに推定したか(1 = 全コマ) */
  frameStep: number
  expected: number
  received: number
  /** 範囲内で取り出せなかったコマの番号 */
  missing: number[]
  /** シーク方式で、狙ったコマと違うコマが表示された回数 */
  wrongFrame: number
  /** mediaTime が取れなかった回数 */
  noMediaTime: number
  maxAbsErrorMs: number
  meanAbsErrorMs: number
  meanInferMs: number
  elapsedMs: number
  /** 再生方式で一時停止した回数(Worker の処理待ち) */
  pauses: number
}

export interface RunOptions {
  video: HTMLVideoElement
  info: Mp4VideoInfo
  client: PoseClient
  firstFrame: number
  lastFrame: number
  /** シーク方式で何コマごとに推定するか(1 = 全コマ。2段解析の1段目で間引く) */
  frameStep?: number
  /** 再生方式の再生速度 */
  playbackRate?: number
  signal?: AbortSignal
  onFrame?: (rec: FrameRecord, done: number, total: number) => void
}

/** 次に表示されるコマの rVFC を待つ。timeoutMs 以内に来なければ null */
function nextVideoFrame(video: HTMLVideoElement, timeoutMs: number): Promise<VideoFrameCallbackMetadata | null> {
  return new Promise((resolve) => {
    let done = false
    const id = video.requestVideoFrameCallback((_now, meta) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(meta)
    })
    const timer = setTimeout(() => {
      if (done) return
      done = true
      video.cancelVideoFrameCallback(id)
      resolve(null)
    }, timeoutMs)
  })
}

/** 推論用に縮小した画像を作る(表示の向き=回転を反映した向きで取り出される前提。要検証) */
export function grabBitmap(video: HTMLVideoElement): Promise<ImageBitmap> {
  const w = video.videoWidth
  const h = video.videoHeight
  const scale = Math.min(1, CONFIG.pose.inputLongSide / Math.max(w, h))
  return createImageBitmap(video, {
    resizeWidth: Math.round(w * scale),
    resizeHeight: Math.round(h * scale),
    resizeQuality: 'medium',
  })
}

function summarize(
  mode: 'seek' | 'play',
  o: RunOptions,
  records: FrameRecord[],
  extra: { wrongFrame: number; noMediaTime: number; pauses: number; elapsedMs: number },
): RunStats {
  const got = new Set(records.map((r) => r.frameIndex))
  const step = mode === 'seek' ? (o.frameStep ?? 1) : 1
  const targets = steppedFrames(o.firstFrame, o.lastFrame, step)
  const missing = targets.filter((i) => !got.has(i))
  const errs = records.filter((r) => r.errorSec !== null).map((r) => Math.abs(r.errorSec!) * 1000)
  const infer = records.map((r) => r.pose.inferMs)
  const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN)
  return {
    mode,
    firstFrame: o.firstFrame,
    lastFrame: o.lastFrame,
    frameStep: step,
    expected: targets.length,
    received: targets.filter((i) => got.has(i)).length,
    missing,
    maxAbsErrorMs: errs.length ? Math.max(...errs) : NaN,
    meanAbsErrorMs: mean(errs),
    meanInferMs: mean(infer),
    ...extra,
  }
}

/** 画面が隠れていれば、戻る(か中止される)まで待つ。隠れている間はコマが表示されず、正しく取り出せないため */
function whenVisible(signal?: AbortSignal): Promise<void> {
  if (!document.hidden || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const check = () => {
      if (document.hidden && !signal?.aborted) return
      document.removeEventListener('visibilitychange', check)
      signal?.removeEventListener('abort', check)
      resolve()
    }
    document.addEventListener('visibilitychange', check)
    signal?.addEventListener('abort', check)
  })
}

/** シーク方式: 範囲のコマを1つずつ表示させて取り出す */
export async function runSeekMode(o: RunOptions): Promise<{ records: FrameRecord[]; stats: RunStats }> {
  const { video, info, client } = o
  const pts = info.framePtsSec
  const t0 = performance.now()
  video.pause()
  client.reset()
  const records: FrameRecord[] = []
  const inflight: Array<Promise<void>> = []
  let wrongFrame = 0
  let noMediaTime = 0
  const targets = steppedFrames(o.firstFrame, o.lastFrame, o.frameStep ?? 1)
  const total = targets.length

  for (let n = 0, retry = false; n < targets.length; n++) {
    const i = targets[n]
    await whenVisible(o.signal)
    if (o.signal?.aborted) break
    // やり直すときは、同じコマの中で時刻を少しずらす(同じ時刻へのシークではコマが表示し直されないことがある)
    const target = seekTimeForFrame(pts, info.frameDurSec, i) + (retry ? info.frameDurSec[i] * 0.1 : 0)
    const frameShown = nextVideoFrame(video, CONFIG.video.seekTimeoutMs)
    const seeked = new Promise<void>((r) => video.addEventListener('seeked', () => r(), { once: true }))
    video.currentTime = target
    await seeked
    const meta = await frameShown

    // 取り出す途中で画面が隠れたコマは、戻ってからやり直す
    retry = !meta && document.hidden
    if (retry) {
      n--
      continue
    }

    let frameIndex = i
    let mediaTime: number | null = null
    let errorSec: number | null = null
    if (meta) {
      mediaTime = meta.mediaTime
      const near = nearestFrame(pts, mediaTime)
      frameIndex = near.index
      errorSec = near.errorSec
      if (frameIndex !== i) wrongFrame++
    } else {
      noMediaTime++
    }
    const bitmap = await grabBitmap(video)

    // Worker が推論している間に次のシークを進める(待ちが多すぎるときだけ待つ)
    const p = client.detect(frameIndex, pts[frameIndex], bitmap).then((pose) => {
      const rec: FrameRecord = { frameIndex, mediaTime, errorSec, pose }
      records.push(rec)
      o.onFrame?.(rec, records.length, total)
    })
    inflight.push(p)
    if (client.queueLength > CONFIG.video.playModeMaxQueue) await inflight[inflight.length - CONFIG.video.playModeMaxQueue]
  }
  await Promise.all(inflight)
  records.sort((a, b) => a.frameIndex - b.frameIndex)
  return {
    records,
    stats: summarize('seek', o, records, { wrongFrame, noMediaTime, pauses: 0, elapsedMs: performance.now() - t0 }),
  }
}

/** 再生方式: 再生しながら表示されたコマを取り出す。Worker が追いつかなければ一時停止して待つ */
export async function runPlayMode(o: RunOptions): Promise<{ records: FrameRecord[]; stats: RunStats }> {
  const { video, info, client } = o
  const pts = info.framePtsSec
  const t0 = performance.now()
  client.reset()
  const records: FrameRecord[] = []
  const inflight: Array<Promise<void>> = []
  const seen = new Set<number>()
  let noMediaTime = 0
  let pauses = 0
  const total = o.lastFrame - o.firstFrame + 1

  video.pause()
  const seeked = new Promise<void>((r) => video.addEventListener('seeked', () => r(), { once: true }))
  // 1つ前のコマから再生を始める(シークで表示済みのコマには rVFC が呼ばれないため)
  const startFrame = Math.max(0, o.firstFrame - 1)
  video.currentTime = seekTimeForFrame(pts, info.frameDurSec, startFrame)
  await seeked
  video.playbackRate = o.playbackRate ?? 1

  await new Promise<void>((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      video.pause()
      resolve()
    }
    const onFrame = async (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (finished) return
      if (o.signal?.aborted) return finish()
      const near = nearestFrame(pts, meta.mediaTime)
      const i = near.index
      if (i > o.lastFrame) return finish()
      // 次のコマの予約を先にしておく(取りこぼしを減らすため)
      video.requestVideoFrameCallback(onFrame)
      if (i < o.firstFrame || seen.has(i)) return
      seen.add(i)
      const bitmap = await grabBitmap(video)
      inflight.push(
        client.detect(i, pts[i], bitmap).then((pose) => {
          const rec: FrameRecord = { frameIndex: i, mediaTime: meta.mediaTime, errorSec: near.errorSec, pose }
          records.push(rec)
          o.onFrame?.(rec, records.length, total)
        }),
      )
      if (client.queueLength > CONFIG.video.playModeMaxQueue && !video.paused) {
        video.pause()
        pauses++
        await inflight[inflight.length - 1]
        if (!finished) void video.play()
      }
      if (i === o.lastFrame) finish()
    }
    video.requestVideoFrameCallback(onFrame)
    video.addEventListener('ended', finish, { once: true })
    void video.play()
  })
  await Promise.all(inflight)
  video.playbackRate = 1
  records.sort((a, b) => a.frameIndex - b.frameIndex)
  return {
    records,
    stats: summarize('play', o, records, { wrongFrame: 0, noMediaTime, pauses, elapsedMs: performance.now() - t0 }),
  }
}
