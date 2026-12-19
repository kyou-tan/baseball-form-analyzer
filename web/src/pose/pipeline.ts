// 2段解析の推定部分(ブラウザ内)。
//   1段目: 動画全体を間引いて(実時間10fps相当)lite で推定 → 1球ずつに分割
//   2段目: 1球ごとの範囲を heavy で推定(実時間60fps相当。120fps なら2コマごと。間のコマは解析の前に補う)
// コマの取り出しはシーク方式(ステップ1で決めた標準)。推定結果は書き出し形式(PoseExport)にまとめ、
// analysis/poseData.ts の parsePose で解析用の配列に直す(Python と同じ丸めの値で計算するため)。

import { CONFIG, type PoseModel } from '../analysis/config'
import { runSeekMode, type FrameRecord, type RunStats } from '../video/extract'
import type { Mp4Info } from '../video/mp4'
import type { DelegatePreference } from './messages'
import { PoseClient, type ReadyInfo } from './poseClient'
import { buildPoseExport, type PoseExport } from './poseExport'

export interface Progress {
  done: number
  total: number
  elapsedMs: number
}

export class PoseRunner {
  private client: PoseClient | null = null
  ready: ReadyInfo | null = null

  private delegate: DelegatePreference

  constructor(delegate: DelegatePreference = 'GPU') {
    this.delegate = delegate
  }

  /** モデルを準備する(違うモデルなら Worker を作り直す)。初回はモデルのダウンロードがある(heavy は約 31MB) */
  async ensure(model: PoseModel): Promise<ReadyInfo> {
    if (this.client && this.ready?.model === model) return this.ready
    this.client?.terminate()
    this.client = new PoseClient()
    this.ready = await this.client.init(model, this.delegate)
    return this.ready
  }

  /** first〜last を step コマごとに推定して、書き出し形式にまとめる */
  async run(o: {
    video: HTMLVideoElement
    info: Mp4Info
    fileName: string
    model: PoseModel
    first: number
    last: number
    step: number
    signal?: AbortSignal
    onProgress?: (p: Progress) => void
  }): Promise<{ data: PoseExport; stats: RunStats; records: FrameRecord[] }> {
    const ready = await this.ensure(o.model)
    const t0 = performance.now()
    const { records, stats } = await runSeekMode({
      video: o.video,
      info: o.info.video,
      client: this.client!,
      firstFrame: o.first,
      lastFrame: o.last,
      frameStep: o.step,
      signal: o.signal,
      onFrame: (_rec, done, total) => o.onProgress?.({ done, total, elapsedMs: performance.now() - t0 }),
    })
    if (o.signal?.aborted) throw new DOMException('中止しました', 'AbortError')
    const data = buildPoseExport({
      fileName: o.fileName,
      info: o.info,
      displayWidth: o.video.videoWidth,
      displayHeight: o.video.videoHeight,
      model: ready.model,
      delegate: ready.delegate,
      firstFrame: o.first,
      lastFrame: o.last,
      frameStep: o.step,
      poses: records.map((r) => r.pose),
      missingFrames: stats.missing,
    })
    return { data, stats, records }
  }

  terminate(): void {
    this.client?.terminate()
    this.client = null
    this.ready = null
  }
}

export const stage1Model = (): PoseModel => CONFIG.segment.stage1Model
export const stage2Model = (): PoseModel => CONFIG.segment.stage2Model
