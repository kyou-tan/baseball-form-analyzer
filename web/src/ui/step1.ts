// ステップ1の検証画面: 動画に骨格を重ねて再生し、コマ時刻の取り方と Worker 内の GPU を確かめる。

import { CONFIG, type PoseModel } from '../analysis/config'
import type { DelegatePreference, PoseFrame } from '../pose/messages'
import { PoseClient, type ReadyInfo } from '../pose/poseClient'
import { buildPoseExport, exportFileName } from '../pose/poseExport'
import { drawSkeleton } from '../pose/skeleton'
import { runPlayMode, runSeekMode, type FrameRecord, type RunStats } from '../video/extract'
import { findFrameGaps, frameRange, median, nearestFrame, parseFrameRanges, realTimeScale, seekTimeForFrame } from '../video/frames'
import { readMp4Info, type Mp4Info } from '../video/mp4'
import { checkEnvironment, renderEnvTable } from './envCheck'

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-')

export function mountStep1(root: HTMLElement): void {
  root.innerHTML = `
    <h1>野球フォーム解析 <small>ステップ1〜2: 骨格表示と座標の書き出し</small></h1>
    <p class="note">動画はこの端末の中だけで処理し、外部には送信しません。姿勢推定モデルは Google の配布元から読み込みます。</p>

    <details open><summary>1. 環境チェック</summary><div id="env">確認中…</div></details>

    <section>
      <h2>2. 動画を選ぶ</h2>
      <input type="file" id="file" accept="video/*">
      <span id="devLoader" hidden>
        または開発用フォルダから: <input id="devName" value="889.mp4" size="12"> <button id="devLoad">読み込む</button>
      </span>
      <div id="meta"></div>
    </section>

    <section>
      <h2>3. 骨格を推定する</h2>
      <div class="row">
        <label>モデル <select id="model"><option>lite</option><option>full</option><option>heavy</option></select></label>
        <label>推論 <select id="delegate"><option>GPU</option><option>CPU</option></select></label>
        <label>方式 <select id="mode"><option value="seek">シーク方式</option><option value="play">再生方式</option></select></label>
        <label>再生速度 <select id="rate"><option>0.25</option><option>0.5</option><option selected>1</option><option>2</option></select></label>
        <label>間引き <input id="frameStep" type="number" min="1" step="1" value="1" size="3"> コマごと</label>
      </div>
      <p class="note">間引きはシーク方式だけ。2段解析の1段目(動画全体の走査)は lite・12コマごと(撮影120fpsで実時間10fps相当)</p>
      <div class="row">
        <label>開始(ファイル時刻 秒) <input id="start" type="number" step="0.1" min="0" value="0" size="6"></label>
        <label>長さ(秒) <input id="len" type="number" step="0.5" min="0.1" value="3" size="5"></label>
        <button id="useCurrent">今の位置から</button>
        <button id="useWhole">動画全体</button>
        <button id="run" disabled>推定する</button>
        <button id="abort" disabled>中止</button>
      </div>
      <progress id="progress" value="0" max="1"></progress> <span id="progressText"></span>
      <div id="worker"></div>
      <div id="stats"></div>
      <div class="row">
        <button id="export" disabled>座標を JSON に書き出す</button>
        <span id="exportInfo" class="note">シーク方式で推定すると書き出せます(ファイル名は *.pose.json。コミットされません)</span>
      </div>
      <details>
        <summary>2段目: 複数の範囲を全コマ推定して、範囲ごとに保存する</summary>
        <p class="note">コマ番号の範囲を「1400-1700, 2100-2400」のように入れる(Python の detect_events.py が出す)。モデルは上の選択を使う</p>
        <textarea id="ranges" rows="3" cols="60"></textarea>
        <div class="row"><button id="runRanges">範囲ごとに推定して保存</button></div>
        <pre id="rangesLog" class="mono"></pre>
      </details>
    </section>

    <section>
      <h2>4. 骨格を重ねて再生</h2>
      <div class="stage" id="stage">
        <video id="video" playsinline muted preload="auto"></video>
        <canvas id="overlay"></canvas>
      </div>
      <div class="row">
        <button id="prev">◀ 1コマ</button>
        <button id="play">再生 / 停止</button>
        <button id="next">1コマ ▶</button>
        <label>速度 <select id="viewRate"><option>0.1</option><option>0.25</option><option>0.5</option><option selected>1</option></select></label>
        <label><input type="checkbox" id="showSkeleton" checked> 骨格</label>
      </div>
      <div class="row">
        <input type="range" id="seekBar" min="0" max="0" value="0" step="1" class="seekbar">
      </div>
      <div class="row">
        <button id="back10">◀◀ 10コマ</button>
        <button id="fwd10">10コマ ▶▶</button>
        <label>コマ番号 <input id="gotoFrame" type="number" min="0" step="1" size="7"></label>
        <button id="goto">移動</button>
        <span class="note">キー: ← → 1コマ、Shift+← → 10コマ、Space 再生 / 停止</span>
      </div>
      <div id="frameInfo" class="mono"></div>
    </section>
  `

  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!
  const video = $<HTMLVideoElement>('video')
  const overlay = $<HTMLCanvasElement>('overlay')
  const ctx = overlay.getContext('2d')!

  let info: Mp4Info | null = null
  let objectUrl: string | null = null
  let client: PoseClient | null = null
  let ready: ReadyInfo | null = null
  let abort: AbortController | null = null
  let fileName = ''
  const poses = new Map<number, PoseFrame>()
  /** 最後にシーク方式で推定した結果(書き出し用) */
  let lastRun: { ready: ReadyInfo; stats: RunStats; records: FrameRecord[] } | null = null

  // ---- 1. 環境チェック ----
  void checkEnvironment().then((items) => ($('env').innerHTML = renderEnvTable(items)))

  // ---- 2. 動画の読み込み ----
  async function loadFile(file: File) {
    $('meta').textContent = '読み込み中…'
    poses.clear()
    lastRun = null
    $<HTMLButtonElement>('export').disabled = true
    fileName = file.name
    try {
      info = await readMp4Info(file)
    } catch (e) {
      info = null
      $('meta').innerHTML = `<p class="err">MP4 として読めませんでした: ${esc(String(e))}</p>`
      return
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = URL.createObjectURL(file)
    video.src = objectUrl
    renderMeta(file.name)
    $<HTMLButtonElement>('run').disabled = false
  }

  function renderMeta(name: string) {
    if (!info) return
    const v = info.video
    const scale = realTimeScale(v.fileFps, info.captureFps)
    const gaps = findFrameGaps(v.frameDurSec, CONFIG.video.gapFactor)
    const medDur = median(Array.from(v.frameDurSec).slice(0, -1))
    const keyGap = v.keyframes.length > 1 ? (v.keyframes[v.keyframes.length - 1] - v.keyframes[0]) / (v.keyframes.length - 1) : NaN
    const rows: Array<[string, string]> = [
      ['ファイル', name],
      ['コーデック', v.codec + (v.codec.startsWith('hvc') || v.codec.startsWith('hev') ? '(HEVC)' : '')],
      ['サイズ(回転前)', `${v.codedWidth} × ${v.codedHeight}`],
      ['回転(メタデータ)', `${v.rotationDeg} 度`],
      ['コマ数', String(v.frameCount)],
      ['長さ(ファイル時刻)', `${f(v.durationSec, 2)} 秒`],
      ['ファイル上の fps', f(v.fileFps, 3)],
      ['撮影 fps(com.android.capture.fps)', info.captureFps === null ? '読めず(要入力)' : String(info.captureFps)],
      ['実時間への倍率', `${f(scale, 4)}(実時間の長さ ${f(v.durationSec * scale, 2)} 秒)`],
      ['最初のコマの時刻', `${f(v.framePtsSec[0] * 1000, 2)} ms`],
      ['コマ間隔の中央値', `${f(medDur * 1000, 2)} ms(実時間 ${f(medDur * scale * 1000, 2)} ms)`],
      ['キーフレームの間隔', `平均 ${f(keyGap, 1)} コマ`],
      [
        `コマ落ちの候補(間隔が中央値の${CONFIG.video.gapFactor}倍超)`,
        gaps.length === 0 ? 'なし' : gaps.map((g) => `#${g.index}(${f(g.durSec * 1000, 1)}ms)`).join(', '),
      ],
    ]
    $('meta').innerHTML =
      `<table class="kv">${rows.map(([k, val]) => `<tr><th>${esc(k)}</th><td>${esc(val)}</td></tr>`).join('')}</table>` +
      `<p id="playable" class="note">再生できるか確認中…</p>`
  }

  video.addEventListener('loadedmetadata', () => {
    const p = root.querySelector('#playable')
    if (p) p.textContent = `ブラウザでの表示サイズ(回転後): ${video.videoWidth} × ${video.videoHeight}、長さ ${f(video.duration, 2)} 秒`
    resizeOverlay()
    void showFrame(0)
  })
  video.addEventListener('error', () => {
    const p = root.querySelector('#playable')
    const msg = `このブラウザでは再生できません(${video.error?.message || 'コード ' + video.error?.code})。HEVC に対応していない可能性があります`
    if (p) p.innerHTML = `<span class="err">${esc(msg)}</span>`
  })

  $<HTMLInputElement>('file').addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (file) void loadFile(file)
  })

  if (__DEV_VIDEO_DIR__) {
    $('devLoader').hidden = false
    $('devLoad').addEventListener('click', async () => {
      const name = $<HTMLInputElement>('devName').value.trim()
      $('meta').textContent = '開発サーバーから読み込み中…'
      const res = await fetch(`/@fs/${__DEV_VIDEO_DIR__}/${encodeURIComponent(name)}`)
      if (!res.ok) {
        $('meta').innerHTML = `<p class="err">読み込めませんでした(${res.status})</p>`
        return
      }
      await loadFile(new File([await res.blob()], name, { type: 'video/mp4' }))
    })
  }

  // ---- 3. 推定 ----
  async function ensureClient(): Promise<ReadyInfo> {
    const model = $<HTMLSelectElement>('model').value as PoseModel
    const delegate = $<HTMLSelectElement>('delegate').value as DelegatePreference
    if (client && ready && ready.model === model && (delegate === ready.delegate || (delegate === 'GPU' && ready.gpuError))) return ready
    client?.terminate()
    client = new PoseClient()
    $('worker').textContent = `Worker でモデル(${model})を準備中…`
    ready = await client.init(model, delegate)
    renderWorker()
    return ready
  }

  function renderWorker() {
    if (!ready) return
    const rows: Array<[string, string]> = [
      ['モデル', ready.model],
      ['推論方式(実際)', ready.delegate + (ready.gpuError ? `(GPU 失敗: ${ready.gpuError})` : '')],
      ['Worker 内の WebGL2', String(ready.webgl2)],
      ['GPU の名前', ready.renderer ?? '-'],
      ['準備にかかった時間', `${f(ready.initMs, 0)} ms`],
    ]
    $('worker').innerHTML = `<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`
  }

  $('useCurrent').addEventListener('click', () => {
    $<HTMLInputElement>('start').value = video.currentTime.toFixed(2)
  })
  $('useWhole').addEventListener('click', () => {
    if (!info) return
    $<HTMLInputElement>('start').value = '0'
    $<HTMLInputElement>('len').value = String(Math.ceil(info.video.durationSec + 1))
  })

  /** 1つの範囲を推定する(画面の進み具合を更新する)。mode は seek / play */
  async function runRange(first: number, last: number, frameStep: number, mode: string, label = '') {
    if (!info) throw new Error('動画がありません')
    abort = new AbortController()
    const progress = $<HTMLProgressElement>('progress')
    progress.value = 0
    const tStart = performance.now()
    const opts = {
      video,
      info: info.video,
      client: client!,
      firstFrame: first,
      lastFrame: last,
      frameStep,
      playbackRate: Number($<HTMLSelectElement>('rate').value),
      signal: abort.signal,
      onFrame: (rec: FrameRecord, done: number, total: number) => {
        poses.set(rec.frameIndex, rec.pose)
        progress.value = done / total
        const elapsed = (performance.now() - tStart) / 1000
        const remain = done > 0 ? (elapsed / done) * (total - done) : NaN
        $('progressText').textContent = `${label}${done} / ${total} コマ(経過 ${f(elapsed, 0)} 秒、残り約 ${f(remain, 0)} 秒)`
      },
    }
    return mode === 'play' ? await runPlayMode(opts) : await runSeekMode(opts)
  }

  function readFrameStep(): number {
    const step = Number($<HTMLInputElement>('frameStep').value)
    if (!Number.isInteger(step) || step < 1) throw new Error('間引きは1以上の整数にしてください')
    return step
  }

  $('run').addEventListener('click', async () => {
    if (!info) return
    const runBtn = $<HTMLButtonElement>('run')
    const abortBtn = $<HTMLButtonElement>('abort')
    runBtn.disabled = true
    abortBtn.disabled = false
    $('stats').textContent = ''
    try {
      await ensureClient()
      const start = Number($<HTMLInputElement>('start').value)
      const len = Number($<HTMLInputElement>('len').value)
      const [first, last] = frameRange(info.video.framePtsSec, start, start + len)
      if (last < first) throw new Error('範囲にコマがありません')
      const mode = $<HTMLSelectElement>('mode').value
      const frameStep = mode === 'seek' ? readFrameStep() : 1
      const { records, stats } = await runRange(first, last, frameStep, mode)
      renderStats(stats, records)
      // 書き出しはシーク方式だけ(再生方式はコマを取りこぼすことがあるため)
      lastRun = mode === 'seek' && ready ? { ready, stats, records } : null
      $<HTMLButtonElement>('export').disabled = !lastRun
      $('exportInfo').textContent = lastRun
        ? `#${stats.firstFrame}〜#${stats.lastFrame}${stats.frameStep > 1 ? `(${stats.frameStep}コマごと)` : ''} を書き出せます`
        : '再生方式の結果は書き出しません(シーク方式で推定してください)'
      void showFrame(first)
    } catch (e) {
      $('stats').innerHTML = `<p class="err">${esc(String(e))}</p>`
    } finally {
      runBtn.disabled = false
      abortBtn.disabled = true
    }
  })
  $('abort').addEventListener('click', () => abort?.abort())

  // ---- 座標の書き出し(ステップ2) ----
  /** 推定結果を JSON にして、開発サーバーなら exports/ に保存、それ以外はダウンロードする。結果の説明文を返す */
  async function saveRun(run: { ready: ReadyInfo; stats: RunStats; records: FrameRecord[] }): Promise<string> {
    if (!info) throw new Error('動画がありません')
    const { ready: r, stats, records } = run
    const data = buildPoseExport({
      fileName,
      info,
      displayWidth: video.videoWidth,
      displayHeight: video.videoHeight,
      model: r.model,
      delegate: r.delegate,
      firstFrame: stats.firstFrame,
      lastFrame: stats.lastFrame,
      frameStep: stats.frameStep,
      poses: records.map((rec) => rec.pose),
      missingFrames: stats.missing,
    })
    const name = exportFileName(fileName, r.model, stats.firstFrame, stats.lastFrame, info.video.frameCount, stats.frameStep)
    const json = JSON.stringify(data)
    const mb = f(json.length / 1e6, 1)
    if (__DEV_SAVE_POSE__) {
      // 開発サーバー(PC)では、リポジトリの exports/ に直接保存する
      const res = await fetch(`/__dev/save-pose?name=${encodeURIComponent(name)}`, { method: 'POST', body: json })
      return res.ok ? `保存しました: exports/${name}(${mb} MB)` : `保存に失敗しました(${res.status}): ${name}`
    }
    // それ以外(スマホなど)はファイルとしてダウンロードする
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return `ダウンロードしました: ${name}(${mb} MB)`
  }

  $('export').addEventListener('click', async () => {
    if (!lastRun) return
    $('exportInfo').textContent = await saveRun(lastRun)
  })

  // ---- 2段目: 複数の範囲を順に全コマ推定して、範囲ごとに保存する(ステップ3) ----
  $('runRanges').addEventListener('click', async () => {
    if (!info) return
    const btn = $<HTMLButtonElement>('runRanges')
    const abortBtn = $<HTMLButtonElement>('abort')
    const log = $('rangesLog')
    btn.disabled = true
    abortBtn.disabled = false
    log.textContent = ''
    try {
      const ranges = parseFrameRanges($<HTMLTextAreaElement>('ranges').value, info.video.frameCount)
      if (ranges.length === 0) throw new Error('範囲を入力してください')
      const r = await ensureClient()
      for (const [k, [first, last]] of ranges.entries()) {
        const { records, stats } = await runRange(first, last, 1, 'seek', `範囲 ${k + 1}/${ranges.length}: `)
        if (abort?.signal.aborted) {
          log.textContent += '中止しました\n'
          break
        }
        const detected = records.filter((rec) => rec.pose.landmarks).length
        const msg = await saveRun({ ready: r, stats, records })
        log.textContent += `#${first}〜#${last}: 人を検出 ${detected}/${stats.received} コマ、取りこぼし ${stats.missing.length}。${msg}\n`
      }
    } catch (e) {
      log.textContent += `エラー: ${String(e)}\n`
    } finally {
      btn.disabled = false
      abortBtn.disabled = true
    }
  })

  function renderStats(s: RunStats, records: FrameRecord[]) {
    if (!info) return
    const scale = realTimeScale(info.video.fileFps, info.captureFps)
    const detected = records.filter((r) => r.pose.landmarks).length
    const perFrame = s.received ? s.elapsedMs / s.received : NaN
    const rows: Array<[string, string]> = [
      ['方式', s.mode === 'seek' ? 'シーク方式' : '再生方式'],
      ['範囲', `#${s.firstFrame}〜#${s.lastFrame}(${s.expected} コマ${s.frameStep > 1 ? `、${s.frameStep}コマごと` : ''}、実時間 ${f((s.lastFrame - s.firstFrame + 1) / (info.captureFps ?? info.video.fileFps), 2)} 秒)`],
      ['取り出せたコマ', `${s.received} / ${s.expected}`],
      ['取りこぼし', s.missing.length === 0 ? 'なし' : `${s.missing.length} コマ: ${s.missing.slice(0, 20).map((i) => '#' + i).join(', ')}${s.missing.length > 20 ? ' …' : ''}`],
      ['狙いと違うコマが表示された回数', String(s.wrongFrame)],
      ['mediaTime が取れなかった回数', String(s.noMediaTime)],
      ['mediaTime と時刻表の差', `平均 ${f(s.meanAbsErrorMs, 3)} ms / 最大 ${f(s.maxAbsErrorMs, 3)} ms(許容 ${CONFIG.video.frameMatchToleranceSec * 1000} ms)`],
      ['人を検出できたコマ', `${detected} / ${records.length}`],
      ['推論時間(1コマ平均)', `${f(s.meanInferMs, 1)} ms`],
      ['全体の時間', `${f(s.elapsedMs / 1000, 1)} 秒(1コマあたり ${f(perFrame, 1)} ms)`],
      ['1球(実時間3秒 = 360コマ)の見込み', `${f((perFrame * 3 * (info.captureFps ?? 30)) / 1000, 1)} 秒`],
      ['再生方式の一時停止', String(s.pauses)],
      ['タイムスタンプの逆転', String(client?.nonMonotonicCount ?? 0)],
      ['実時間への倍率', f(scale, 4)],
    ]
    const okTiming = s.missing.length === 0 && s.wrongFrame === 0 && s.maxAbsErrorMs <= CONFIG.video.frameMatchToleranceSec * 1000
    $('stats').innerHTML =
      `<p>${okTiming ? '✅ すべてのコマを、時刻表どおりの時刻で取り出せました' : '⚠️ 取りこぼしか時刻のずれがあります(下の表を確認)'}</p>` +
      `<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`
    console.table(records.slice(0, 30).map((r) => ({ frame: r.frameIndex, mediaTime: r.mediaTime, errorMs: r.errorSec === null ? null : r.errorSec * 1000, inferMs: r.pose.inferMs })))
  }

  // ---- 4. 骨格を重ねて再生 ----
  function resizeOverlay() {
    const dpr = window.devicePixelRatio || 1
    const w = video.clientWidth
    const h = video.clientHeight
    overlay.style.width = `${w}px`
    overlay.style.height = `${h}px`
    overlay.width = Math.round(w * dpr)
    overlay.height = Math.round(h * dpr)
  }
  new ResizeObserver(resizeOverlay).observe(video)

  function draw(mediaTime: number) {
    ctx.clearRect(0, 0, overlay.width, overlay.height)
    if (!info) return
    const pts = info.video.framePtsSec
    const { index, errorSec } = nearestFrame(pts, mediaTime)
    const pose = poses.get(index)
    if (pose?.landmarks && $<HTMLInputElement>('showSkeleton').checked) {
      drawSkeleton(ctx, pose.landmarks, overlay.width, overlay.height, CONFIG.draw.minVisibility)
    }
    const scale = realTimeScale(info.video.fileFps, info.captureFps)
    $('frameInfo').textContent =
      `コマ #${index} / ${pts.length - 1}  ファイル時刻 ${f(pts[index], 3)} 秒  実時間 ${f(pts[index] * scale, 3)} 秒  ` +
      `(mediaTime との差 ${f(errorSec * 1000, 3)} ms)  ` +
      (pose ? (pose.landmarks ? `推定済み(${f(pose.inferMs, 1)} ms)` : '推定済み・人なし') : '未推定')
  }

  // 表示されたコマごとに骨格を描き直す
  const onVideoFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    draw(meta.mediaTime)
    video.requestVideoFrameCallback(onVideoFrame)
  }
  video.requestVideoFrameCallback(onVideoFrame)

  async function showFrame(i: number) {
    if (!info) return
    const n = info.video.frameCount
    const idx = Math.max(0, Math.min(n - 1, i))
    video.pause()
    video.currentTime = seekTimeForFrame(info.video.framePtsSec, info.video.frameDurSec, idx)
  }
  const currentIndex = () => (info ? nearestFrame(info.video.framePtsSec, video.currentTime).index : 0)
  // コマの真ん中にシークしているので、currentTime を含むコマが今のコマ
  const currentShown = () => {
    if (!info) return 0
    const pts = info.video.framePtsSec
    const i = currentIndex()
    return pts[i] > video.currentTime && i > 0 ? i - 1 : i
  }
  const step = (d: number) => void showFrame(currentShown() + d)
  const togglePlay = () => {
    if (video.paused) {
      video.playbackRate = Number($<HTMLSelectElement>('viewRate').value)
      void video.play()
    } else video.pause()
  }
  $('prev').addEventListener('click', () => step(-1))
  $('next').addEventListener('click', () => step(1))
  $('back10').addEventListener('click', () => step(-10))
  $('fwd10').addEventListener('click', () => step(10))
  $('play').addEventListener('click', togglePlay)

  // 正解データ(各球のコマ番号)を手で付けるための移動手段(ステップ3)
  const seekBar = $<HTMLInputElement>('seekBar')
  const gotoInput = $<HTMLInputElement>('gotoFrame')
  video.addEventListener('loadedmetadata', () => {
    seekBar.max = String(info ? info.video.frameCount - 1 : 0)
    seekBar.value = '0'
  })
  video.addEventListener('timeupdate', () => {
    if (document.activeElement !== seekBar) seekBar.value = String(currentShown())
  })
  seekBar.addEventListener('input', () => void showFrame(Number(seekBar.value)))
  const goto = () => {
    const i = Number(gotoInput.value)
    if (gotoInput.value !== '' && Number.isInteger(i)) void showFrame(i)
  }
  $('goto').addEventListener('click', goto)
  gotoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') goto()
  })
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null
    // 入力欄・選択欄で打っているときは横取りしない(スライダーは矢印キーで動かせるので対象にする)
    if (target && (target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range'))) return
    if (!info) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      step((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))
    } else if (e.key === ' ') {
      e.preventDefault()
      togglePlay()
    }
  })
  $('showSkeleton').addEventListener('change', () => draw(video.currentTime))
}
