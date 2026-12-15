// メインスレッドから姿勢推定 Worker を使うための窓口。
// 送ったコマの順に結果が返る(Worker は1件ずつ順に処理する)。

import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'
import { CONFIG, type PoseModel } from '../analysis/config'
import type { DelegatePreference, FromWorker, PoseFrame, ToWorker } from './messages'

export type ReadyInfo = Extract<FromWorker, { type: 'ready' }>

export class PoseClient {
  private worker: Worker
  private pending: Array<{ resolve: (f: PoseFrame) => void; reject: (e: Error) => void }> = []
  private readyWaiter: { resolve: (r: ReadyInfo) => void; reject: (e: Error) => void } | null = null
  /** タイムスタンプが単調増加でなかった回数(シーク方式で順番が崩れたら増える) */
  nonMonotonicCount = 0

  constructor() {
    this.worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => this.onMessage(ev.data)
    this.worker.onerror = (ev) => this.failAll(new Error(`Worker のエラー: ${ev.message}`))
  }

  /** 処理待ちのコマ数 */
  get queueLength(): number {
    return this.pending.length
  }

  init(model: PoseModel, delegate: DelegatePreference): Promise<ReadyInfo> {
    // 開発時に Vite が返す URL は相対パスなので、Worker から読めるよう絶対 URL にする
    const abs = (p: string) => new URL(p, location.href).href
    return new Promise((resolve, reject) => {
      this.readyWaiter = { resolve, reject }
      this.send({
        type: 'init',
        model,
        modelUrl: CONFIG.pose.modelUrls[model],
        wasmLoaderPath: abs(wasmLoaderPath),
        wasmBinaryPath: abs(wasmBinaryPath),
        delegate,
      })
    })
  }

  /** 新しい解析を始める前に呼ぶ(タイムスタンプの基準をずらす) */
  reset(): void {
    this.send({ type: 'reset' })
  }

  /** bitmap は Worker に移され、こちらでは使えなくなる */
  detect(frameIndex: number, ptsSec: number, bitmap: ImageBitmap): Promise<PoseFrame> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject })
      this.send({ type: 'detect', frameIndex, ptsSec, bitmap }, [bitmap])
    })
  }

  terminate(): void {
    this.worker.terminate()
    this.failAll(new Error('Worker を終了しました'))
  }

  private send(msg: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(msg, transfer)
  }

  private onMessage(msg: FromWorker) {
    if (msg.type === 'ready') {
      this.readyWaiter?.resolve(msg)
      this.readyWaiter = null
    } else if (msg.type === 'result') {
      if (msg.nonMonotonic) this.nonMonotonicCount++
      this.pending.shift()?.resolve(msg.frame)
    } else if (msg.type === 'error') {
      const err = new Error(msg.message)
      if (this.readyWaiter) {
        this.readyWaiter.reject(err)
        this.readyWaiter = null
      } else {
        this.pending.shift()?.reject(err)
      }
    }
  }

  private failAll(err: Error) {
    this.readyWaiter?.reject(err)
    this.readyWaiter = null
    for (const p of this.pending.splice(0)) p.reject(err)
  }
}
