// アプリの画面: ホーム(履歴・身長と体重) → 動画登録 → 解析・確認 → 比較。
// 動画の <video> とその上に重ねる canvas は1組だけ作り、表示中の画面に移して使う。

import { PoseRunner } from '../pose/pipeline'
import { nearestFrame, seekTimeForFrame } from '../video/frames'
import { readMp4Info } from '../video/mp4'
import { $, persist } from './common'
import { defaultHand, loadProfile, saveProfile, type Profile } from './profile'
import { newSession, saveHead, type Session } from './session'
import { mountAnalyze } from './viewAnalyze'
import { mountCompare } from './viewCompare'
import { mountHome } from './viewHome'
import { mountSetup } from './viewSetup'

export type ViewName = 'home' | 'setup' | 'analyze' | 'compare'

export interface Stage {
  root: HTMLDivElement
  video: HTMLVideoElement
  overlay: HTMLCanvasElement
}

export interface View {
  /** 動画のコマが表示されたとき(コマ番号)。骨格を描き直す */
  onFrame?(frame: number): void
  /** 画面を離れるとき */
  leave?(): void
}

export interface AppCtx {
  session: Session
  profile: Profile | null
  runner: PoseRunner
  stage: Stage
  go(view: ViewName): void
  setProfile(p: Profile): void
  /** 開いている解析と動画を閉じる */
  resetSession(): void
  /** 動画を読み込む(MP4 の時刻表を読み、<video> に入れる)。開いている解析とコマ数が違えば失敗する */
  loadVideo(file: File): Promise<void>
  /** 今表示しているコマの番号 */
  currentFrame(): number
  /** コマ番号 i を表示する */
  showFrame(i: number): Promise<void>
  /** 再生を止めずに、コマ番号 i へ移る(再生中に頭へ戻すため) */
  seekFrame(i: number): void
  /** 骨格を描き直す */
  redraw(): void
}

const VIEWS = { home: mountHome, setup: mountSetup, analyze: mountAnalyze, compare: mountCompare }

const TABS: Array<[ViewName, string]> = [
  ['home', 'ホーム'],
  ['setup', '1. 動画登録'],
  ['analyze', '2. 解析・確認'],
  ['compare', '3. 比較'],
]

export function mountApp(root: HTMLElement): void {
  root.innerHTML = `
    <header class="app-head">
      <h1>野球フォーム解析 <small>投球・打撃(素振り)をお手本と比較</small></h1>
      <nav class="tabs">${TABS.map(([v, l]) => `<button data-view="${v}">${l}</button>`).join('')}</nav>
    </header>
    <div id="saveWarn" class="warn" hidden></div>
    <main id="view"></main>
    <footer class="note attribution">
      お手本データ: <a href="https://github.com/drivelineresearch/openbiomechanics" target="_blank" rel="noopener">OpenBiomechanics Project</a>
      (Driveline Baseball)の投球・打撃のデータを加工(真横から見た2Dへの投影・120Hz への間引き・平滑化)したもの。
      ライセンス <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener">CC BY-NC-SA 4.0</a>
      (<a href="${import.meta.env.BASE_URL}references/LICENSE" target="_blank">LICENSE</a>・<a href="${import.meta.env.BASE_URL}references/README.md" target="_blank">出典と加工内容</a>)。
      非営利の利用に限ります。アプリのコードは MIT ライセンス。動画と解析結果はこの端末の中だけで処理し、外部には送信しません
      (姿勢推定モデルは Google の配布元から読み込みます)。
      <a href="#/dev">開発用の検証画面</a>
    </footer>
  `
  const viewRoot = $(root, '#view')
  const stageRoot = document.createElement('div')
  stageRoot.className = 'stage'
  stageRoot.innerHTML = `<video playsinline muted preload="auto"></video><canvas></canvas>`
  const stage: Stage = { root: stageRoot, video: $(stageRoot, 'video'), overlay: $(stageRoot, 'canvas') }

  let current: View | null = null
  let currentName: ViewName = 'home'

  const ctx: AppCtx = {
    session: newSession(),
    profile: null,
    runner: new PoseRunner(),
    stage,
    go(view) {
      current?.leave?.()
      stage.video.pause()
      currentName = view
      for (const b of root.querySelectorAll<HTMLButtonElement>('.tabs button')) b.classList.toggle('active', b.dataset.view === view)
      viewRoot.innerHTML = ''
      current = VIEWS[view](viewRoot, ctx)
      window.scrollTo(0, 0)
    },
    setProfile(p) {
      ctx.profile = p
      persist(saveProfile(p))
    },
    resetSession() {
      const s = ctx.session
      if (s.videoUrl) {
        URL.revokeObjectURL(s.videoUrl)
        stage.video.removeAttribute('src')
        stage.video.load()
      }
      // 選んだ動作の種類は残す(動画を選び直しても、打撃なら打撃のまま)。左右はプロフィールの値に戻す
      const motion = s.motion
      Object.assign(s, newSession())
      s.motion = motion
      s.hand = defaultHand(ctx.profile, motion.motion)
    },
    async loadVideo(file) {
      const s = ctx.session
      const info = await readMp4Info(file)
      if (s.frameCount !== null && info.video.frameCount !== s.frameCount) {
        throw new Error(`開いている解析(${s.fileName}、${s.frameCount} コマ)と違う動画です(${info.video.frameCount} コマ)`)
      }
      // 読み込んだ解析は、動画を選んだときにコマ数と撮影日時が決まるので保存し直す
      const learned = s.frameCount === null || s.recordedAt === null
      s.info = info
      s.frameCount = info.video.frameCount
      s.recordedAt ??= new Date(file.lastModified).toISOString()
      if (s.id && learned) saveHead(s)
      if (s.videoUrl) URL.revokeObjectURL(s.videoUrl)
      s.file = file
      s.videoUrl = URL.createObjectURL(file)
      if (!s.fileName) s.fileName = file.name
      const loaded = new Promise<void>((resolve, reject) => {
        stage.video.addEventListener('loadedmetadata', () => resolve(), { once: true })
        stage.video.addEventListener('error', () => reject(new Error(`このブラウザでは再生できません(${stage.video.error?.message || stage.video.error?.code})`)), { once: true })
      })
      stage.video.src = s.videoUrl
      await loaded
    },
    currentFrame() {
      const info = ctx.session.info
      if (!info) return 0
      const pts = info.video.framePtsSec
      const i = nearestFrame(pts, stage.video.currentTime).index
      // コマの真ん中にシークしているので、currentTime を含むコマが今のコマ
      return pts[i] > stage.video.currentTime && i > 0 ? i - 1 : i
    },
    async showFrame(i) {
      const info = ctx.session.info
      if (!info) return
      const idx = Math.max(0, Math.min(info.video.frameCount - 1, i))
      stage.video.pause()
      const seeked = new Promise<void>((r) => stage.video.addEventListener('seeked', () => r(), { once: true }))
      ctx.seekFrame(idx)
      await seeked
      current?.onFrame?.(idx)
    },
    seekFrame(i) {
      const info = ctx.session.info
      if (info) stage.video.currentTime = seekTimeForFrame(info.video.framePtsSec, info.video.frameDurSec, i)
    },
    redraw() {
      if (ctx.session.info) current?.onFrame?.(ctx.currentFrame())
    },
  }

  // 表示されたコマごとに、今の画面に骨格を描かせる
  const onVideoFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    const info = ctx.session.info
    if (info) current?.onFrame?.(nearestFrame(info.video.framePtsSec, meta.mediaTime).index)
    stage.video.requestVideoFrameCallback(onVideoFrame)
  }
  stage.video.requestVideoFrameCallback(onVideoFrame)
  new ResizeObserver(() => {
    const dpr = window.devicePixelRatio || 1
    const w = stage.video.clientWidth
    const h = stage.video.clientHeight
    stage.overlay.style.width = `${w}px`
    stage.overlay.style.height = `${h}px`
    stage.overlay.width = Math.round(w * dpr)
    stage.overlay.height = Math.round(h * dpr)
    ctx.redraw()
  }).observe(stage.video)

  for (const b of root.querySelectorAll<HTMLButtonElement>('.tabs button')) b.addEventListener('click', () => ctx.go(b.dataset.view as ViewName))
  // 身長・体重を読み込んでから最初の画面を出す
  loadProfile()
    .then((p) => {
      ctx.profile = p
      ctx.session.hand = defaultHand(p, ctx.session.motion.motion)
    })
    .catch((e: unknown) => persist(Promise.reject(e)))
    .finally(() => ctx.go(currentName))
}
