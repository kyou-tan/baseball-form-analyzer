// 姿勢推定 Worker。MediaPipe の detectForVideo は同期処理でスレッドを止めるため、
// メインスレッド(画面)ではなくこの Worker の中で動かす。
//
// Worker は ES モジュール形式で動かす(new Worker(url, { type: 'module' }))。
// MediaPipe の WASM ローダーは、モジュール Worker では importScripts の代わりに import() で読み込まれる。

import { PoseLandmarker, type Landmark, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { CONFIG } from '../analysis/config'
import { LANDMARK_COUNT, LANDMARK_STRIDE, type DelegatePreference, type FromWorker, type ToWorker } from './messages'

let landmarker: PoseLandmarker | null = null
/** detectForVideo に渡した最後のタイムスタンプ(ms)。単調増加でないとエラーになる */
let lastTs = -1
let tsOffset = 0
let rebase = true

const post = (msg: FromWorker, transfer: Transferable[] = []) => self.postMessage(msg, { transfer })

function probeWebGL2(): { webgl2: boolean; renderer: string | null } {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
    if (!gl) return { webgl2: false, renderer: null }
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return { webgl2: true, renderer }
  } catch {
    return { webgl2: false, renderer: null }
  }
}

async function create(
  msg: Extract<ToWorker, { type: 'init' }>,
  delegate: DelegatePreference,
): Promise<PoseLandmarker> {
  return PoseLandmarker.createFromOptions(
    { wasmLoaderPath: msg.wasmLoaderPath, wasmBinaryPath: msg.wasmBinaryPath },
    {
      baseOptions: { modelAssetPath: msg.modelUrl, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: CONFIG.pose.minPoseDetectionConfidence,
      minPosePresenceConfidence: CONFIG.pose.minPosePresenceConfidence,
      minTrackingConfidence: CONFIG.pose.minTrackingConfidence,
      outputSegmentationMasks: false,
    },
  )
}

function pack(points: Array<NormalizedLandmark | Landmark> | undefined): Float32Array | null {
  if (!points || points.length < LANDMARK_COUNT) return null
  const out = new Float32Array(LANDMARK_COUNT * LANDMARK_STRIDE)
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const p = points[i]
    out[i * 4] = p.x
    out[i * 4 + 1] = p.y
    out[i * 4 + 2] = p.z
    out[i * 4 + 3] = p.visibility ?? 0
  }
  return out
}

async function handleInit(msg: Extract<ToWorker, { type: 'init' }>) {
  const t0 = performance.now()
  landmarker?.close()
  landmarker = null
  lastTs = -1
  rebase = true
  let gpuError: string | null = null
  let delegate: DelegatePreference = msg.delegate
  if (msg.delegate === 'GPU') {
    try {
      landmarker = await create(msg, 'GPU')
    } catch (e) {
      gpuError = e instanceof Error ? e.message : String(e)
      delegate = 'CPU'
    }
  }
  if (!landmarker) landmarker = await create(msg, 'CPU')
  post({ type: 'ready', model: msg.model, delegate, gpuError, ...probeWebGL2(), initMs: performance.now() - t0 })
}

function handleDetect(msg: Extract<ToWorker, { type: 'detect' }>) {
  const { bitmap } = msg
  try {
    if (!landmarker) throw new Error('初期化されていません')
    const t = msg.ptsSec * 1000
    if (rebase) {
      // 新しい解析の始まり: 前回より必ず大きいタイムスタンプになるようにずらす
      tsOffset = lastTs < 0 ? 0 : lastTs + 1000 - t
      rebase = false
    }
    let ts = t + tsOffset
    const nonMonotonic = ts <= lastTs
    if (nonMonotonic) ts = lastTs + 1
    lastTs = ts
    const t0 = performance.now()
    const r = landmarker.detectForVideo(bitmap, ts)
    const inferMs = performance.now() - t0
    const landmarks = pack(r.landmarks[0])
    const worldLandmarks = pack(r.worldLandmarks[0])
    const transfer: Transferable[] = []
    if (landmarks) transfer.push(landmarks.buffer)
    if (worldLandmarks) transfer.push(worldLandmarks.buffer)
    post(
      { type: 'result', frame: { frameIndex: msg.frameIndex, ptsSec: msg.ptsSec, landmarks, worldLandmarks, inferMs }, nonMonotonic },
      transfer,
    )
  } finally {
    bitmap.close()
  }
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data
  try {
    if (msg.type === 'init') await handleInit(msg)
    else if (msg.type === 'reset') rebase = true
    else if (msg.type === 'detect') handleDetect(msg)
  } catch (e) {
    if (msg.type === 'detect') msg.bitmap.close?.()
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  }
}
