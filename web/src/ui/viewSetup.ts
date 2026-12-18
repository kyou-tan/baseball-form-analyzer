// 画面1: 動画登録(動作種別・自分の動画・お手本の候補)。身長・体重の登録はホーム。設計書「画面設計」F1〜F4。

import { CONFIG } from '../analysis/config'
import { rankByBody } from '../analysis/compare'
import { getMotion } from '../analysis/features'
import type { MotionKind } from '../analysis/keyframes'
import type { Hand } from '../analysis/poseData'
import { loadReferenceSet } from '../analysis/references'
import type { PoseExport } from '../pose/poseExport'
import { parseAnalysisFile } from '../storage/analysisFile'
import { listAnalyses } from '../storage/db'
import { findByVideo, findImported, motionOf } from '../storage/history'
import { readMp4Info } from '../video/mp4'
import type { AppCtx, View } from './app'
import { $, esc, fmt } from './common'
import { defaultHand, handLabel } from './profile'
import { applyAnalysisFile, applyPoseFiles, openSaved, saveAll } from './session'

export function mountSetup(root: HTMLElement, ctx: AppCtx): View {
  const p = ctx.profile
  const s = ctx.session
  root.innerHTML = `
    <section>
      <h2>動作の種類</h2>
      <label><input type="radio" name="motion" value="pitching"> 投球</label>
      <label><input type="radio" name="motion" value="batting"> 打撃(素振り)</label>
      <div class="row"><span id="handName"></span>
        <label><input type="radio" name="hand" value="R"> 右</label>
        <label><input type="radio" name="hand" value="L"> 左</label>
      </div>
      <p id="handNote" class="note"></p>
    </section>

    <section>
      <h2>お手本の候補(体格の近い順)</h2>
      <div id="refs" class="note">身長・体重を「ホーム」で登録すると表示します</div>
    </section>

    <section>
      <h2>自分の動画</h2>
      <details class="guide"><summary>撮り方</summary><ul id="guide"></ul></details>
      <div class="row">
        <input type="file" id="file" accept="video/*">
        <span id="devLoader" hidden>開発用フォルダから: <input id="devName" value="889.mp4" size="10"> <button id="devLoad">読み込む</button></span>
      </div>
      <div id="videoMsg" class="note">${s.file ? `読み込み済み: ${esc(s.file.name)}` : ''}</div>
      <div id="saved" class="warn" hidden><span></span> <button>保存した解析を開く</button></div>
      <p id="needProfile" class="err" ${p ? 'hidden' : ''}>解析には身長・体重が必要です。「ホーム」で登録してください。</p>
      <div class="row">
        <button id="start" class="primary" disabled>解析を始める</button>
        <span id="startNote" class="note"></span>
      </div>
    </section>

    <details>
      <summary>書き出した解析結果を読み込む</summary>
      <p class="note">「解析・確認」画面で書き出した <code>*.analysis.json</code>(または開発用の <code>*.pose.json</code> を複数)を選ぶと、解析をやり直さずに比較できます。動画は上で選び直すと同期再生できます。</p>
      <input type="file" id="jsonFiles" accept=".json,application/json" multiple>
      <div id="jsonMsg" class="note"></div>
    </details>
  `

  const msg = (id: string, text: string, err = false) => {
    const e = $(root, id)
    e.textContent = text
    e.classList.toggle('err', err)
  }
  const updateStart = () => {
    $<HTMLButtonElement>(root, '#start').disabled = !(s.file && ctx.profile)
  }

  // ---- 動作の種類 ----
  const GUIDE: Record<MotionKind, (hand: Hand) => string[]> = {
    pitching: (hand) => [
      `${hand === 'L' ? '一塁側' : '三塁側'}(投げ腕・胸の側)の<strong>真横</strong>から、全身が画面に入るように撮る`,
      '三脚で固定する(手持ちなら、ズームせず、なるべく動かさない。揺れが大きい球は「参考値」になる)',
      'スロービデオ(120fps)で撮る。1本に何球入っていてもよい(投げる前に 0.5 秒ほど止まる)',
    ],
    batting: (hand) => [
      `打者の<strong>胸の側</strong>(${hand === 'L' ? '左打ちなら三塁側' : '右打ちなら一塁側'})の<strong>真横</strong>から、全身とバットの振り終わりまでが画面に入るように撮る`,
      '三脚で固定する(手持ちなら、ズームせず、なるべく動かさない。揺れが大きいスイングは「参考値」になる)',
      'スロービデオ(120fps)で撮る。1本に何スイング入っていてもよい(構えで 0.5 秒ほど止まってから振る)',
      'お手本(OBP)はマシンの球(約 105km/h)を打ったときの動き。素振りとは条件が違うので、差は目安として見る',
    ],
  }
  const showMotion = () => {
    for (const r of root.querySelectorAll<HTMLInputElement>('input[name=motion]')) r.checked = r.value === s.motion.motion
    for (const r of root.querySelectorAll<HTMLInputElement>('input[name=hand]')) r.checked = r.value === s.hand
    $(root, '#handName').textContent = s.motion.motion === 'pitching' ? '投げる手:' : '打席:'
    $(root, '#handNote').textContent =
      (s.hand === 'L' ? `${handLabel('L', s.motion.motion)}の動画は、左右を反転して右${s.motion.motion === 'pitching' ? '投げ' : '打ち'}の形にしてから解析・比較します。` : '') +
      (s.hand !== defaultHand(ctx.profile, s.motion.motion) ? 'この動画だけプロフィールと違う設定です。' : '')
    $(root, '#guide').innerHTML = GUIDE[s.motion.motion](s.hand).map((x) => `<li>${x}</li>`).join('')
    const u = s.motion.repUnit
    $(root, '#startNote').textContent = `動画全体を軽いモデルで走査して1${s.motion.repCounter}ずつに分け、各${u}を精度の高いモデルで解析します(1${s.motion.repCounter}あたり数十秒)`
  }
  for (const r of root.querySelectorAll<HTMLInputElement>('input[name=motion]')) {
    r.addEventListener('change', () => {
      const kind = r.value as MotionKind
      if (kind === s.motion.motion) return
      // 解析を開いていれば閉じる(動画はそのまま使う)。保存した解析は消さず、次の解析は別の解析になる
      if (s.reps.length || s.stage1) {
        if (!confirm(`開いている解析(${s.motion.label})を閉じて、${getMotion(kind).label}として解析し直しますか?(保存した解析は消えません)`)) return showMotion()
        Object.assign(s, { id: null, createdAt: null, speedKmh: null, memo: '', plan: [], stage1: null, segments: [], reps: [], stage1Ms: null })
      }
      s.motion = getMotion(kind)
      s.hand = defaultHand(ctx.profile, kind)
      showMotion()
      void renderRefs()
      void offerSaved()
    })
  }
  for (const r of root.querySelectorAll<HTMLInputElement>('input[name=hand]')) {
    r.addEventListener('change', () => {
      const hand = r.value as Hand
      if (hand === s.hand) return
      // 解析を開いていれば閉じる(左右を変えると結果が変わるので、別の解析としてやり直す)
      if (s.reps.length || s.stage1) {
        if (!confirm(`開いている解析(${handLabel(s.hand, s.motion.motion)})を閉じて、${handLabel(hand, s.motion.motion)}として解析し直しますか?(保存した解析は消えません)`)) return showMotion()
        Object.assign(s, { id: null, createdAt: null, speedKmh: null, memo: '', plan: [], stage1: null, segments: [], reps: [], stage1Ms: null })
      }
      s.hand = hand
      showMotion()
      void offerSaved()
    })
  }

  // ---- 身長・体重とお手本の候補 ----
  async function renderRefs() {
    const pr = ctx.profile
    if (!pr) return
    const md = s.motion
    const { index } = await loadReferenceSet(md.motion)
    if (md !== s.motion) return // 読み込み中に動作を切り替えた
    const ranked = rankByBody(index, pr.heightCm / 100, pr.massKg)
    const excluded = new Set(pr.excludedRefs)
    const cc = CONFIG.compare
    let k = 0
    const rows = ranked.slice(0, cc.nWidth + 10).map((r) => {
      const e = r.entry
      const ex = excluded.has(e.id)
      const role = ex ? '外す' : ++k <= cc.nMean ? '平均・幅' : k <= cc.nWidth ? '幅' : ''
      return `<tr class="${ex ? 'muted' : ''}"><td><input type="checkbox" data-id="${e.id}" ${ex ? '' : 'checked'}></td><td>${esc(e.id)}</td>
        <td>${fmt(e.height_m * 100, 1)}</td><td>${fmt(e.mass_kg, 1)}</td><td>${fmt(e.speed_mph * 1.609, 1)}</td><td>${esc(e.level)}</td>
        <td>${(e.bats ?? e.throws) === 'L' ? '左(反転)' : '右'}</td><td>${fmt(r.distance, 2)}</td><td>${role}</td></tr>`
    })
    const hs = index.map((e) => e.height_m * 100)
    const ws = index.map((e) => e.mass_kg)
    const nearest = ranked.find((r) => !excluded.has(r.entry.id))
    const far = nearest && nearest.distance > 1
    $(root, '#refs').innerHTML = `
      <p class="note">OBP の${md.motion === 'pitching' ? '投球' : '打撃'}データ ${index.length} 人(主に大学生)。身長 ${fmt(Math.min(...hs), 0)}〜${fmt(Math.max(...hs), 0)}cm、体重 ${fmt(Math.min(...ws), 0)}〜${fmt(Math.max(...ws), 0)}kg。
      あなたより背の低い選手 ${hs.filter((h) => h < pr.heightCm).length} 人・軽い選手 ${ws.filter((w) => w < pr.massKg).length} 人。
      距離は身長・体重の差を OBP 全体の標準偏差で割った値(1.0 = 標準偏差1つ分)。上位 ${cc.nMean} 名の平均を「お手本」、上位 ${cc.nWidth} 名のばらつきを「幅」にします。</p>
      ${far ? `<p class="warn">最も近い選手でも距離 ${fmt(nearest!.distance, 2)}。体格が近いお手本とは言いにくいので、差は目安として見てください。</p>` : ''}
      <div class="scroll"><table class="kv"><tr><th>使う</th><th>選手</th><th>身長cm</th><th>体重kg</th><th>${md.speedLabel}km/h</th><th>レベル</th><th>${md.sideLabel}</th><th>距離</th><th>役割</th></tr>${rows.join('')}</table></div>`
    for (const cb of root.querySelectorAll<HTMLInputElement>('#refs input[type=checkbox]')) {
      cb.addEventListener('change', () => {
        const set = new Set(ctx.profile!.excludedRefs)
        if (cb.checked) set.delete(cb.dataset.id!)
        else set.add(cb.dataset.id!)
        ctx.setProfile({ ...ctx.profile!, excludedRefs: [...set] })
        void renderRefs()
      })
    }
  }

  // ---- 動画 ----
  async function useVideo(file: File) {
    msg('#videoMsg', '読み込み中…')
    try {
      // 別の動画なら、開いている解析を閉じる(解析を読み込んだあとに同じ動画を選んだ場合は残す)
      const { frameCount } = (await readMp4Info(file)).video
      if ((s.fileName && s.fileName !== file.name) || (s.frameCount !== null && s.frameCount !== frameCount)) {
        // 画面で選んでいる左右は残す(resetSession はプロフィールの値に戻すので、表示と食い違う)
        const hand = s.hand
        ctx.resetSession()
        s.hand = hand
      }
      await ctx.loadVideo(file)
      const v = s.info!.video
      const fps = s.info!.captureFps
      msg('#videoMsg', `${file.name}: ${v.frameCount} コマ、撮影 ${fps ?? '不明(ファイル上の ' + fmt(v.fileFps, 1) + ')'} fps、表示 ${ctx.stage.video.videoWidth}×${ctx.stage.video.videoHeight}` +
        (fps ? '' : '。撮影fpsが読めないので、時間の指標が正しくないおそれがあります'))
    } catch (e) {
      msg('#videoMsg', String(e instanceof Error ? e.message : e), true)
    }
    updateStart()
    void offerSaved()
  }

  /** この動画の解析を保存してあれば、開けるようにする(読み込み直したあとの続きから) */
  async function offerSaved() {
    if (!s.file || !s.info) return
    const found = findByVideo(await listAnalyses(), s.file.name, s.info.video.frameCount)
    const box = $(root, '#saved')
    box.hidden = !found
    if (!found) return
    const md = getMotion(motionOf(found))
    const c = md.repCounter
    $(box, 'span').textContent = `この動画の${md.label}の解析が保存されています(${found.repCount} ${c}${found.pending ? `、残り ${found.pending} ${c}` : ''})。` +
      (md.motion === s.motion.motion && (found.hand ?? 'R') === s.hand ? '' : `開くと${md.label}(${handLabel(found.hand ?? 'R', md.motion)})に切り替わります。`) +
      '「解析を始める」は別の解析として最初から行います。'
    $(box, 'button').onclick = async () => {
      try {
        await openSaved(s, found.id)
        ctx.go('analyze')
      } catch (e) {
        msg('#videoMsg', String(e instanceof Error ? e.message : e), true)
      }
    }
  }
  $<HTMLInputElement>(root, '#file').addEventListener('change', (e) => {
    const f = (e.target as HTMLInputElement).files?.[0]
    if (f) void useVideo(f)
  })
  if (__DEV_VIDEO_DIR__) {
    $(root, '#devLoader').hidden = false
    $(root, '#devLoad').addEventListener('click', async () => {
      const name = $<HTMLInputElement>(root, '#devName').value.trim()
      const res = await fetch(`/@fs/${__DEV_VIDEO_DIR__}/${encodeURIComponent(name)}`)
      if (!res.ok) return msg('#videoMsg', `読み込めませんでした(${res.status})`, true)
      await useVideo(new File([await res.blob()], name, { type: 'video/mp4' }))
    })
  }
  $(root, '#start').addEventListener('click', () => {
    // すでに保存した解析を開いているときは、上書きせず別の解析にする
    if (s.id) Object.assign(s, { id: null, createdAt: null, speedKmh: null, memo: '' })
    s.plan = []
    s.stage1 = null
    s.segments = []
    s.reps = []
    ctx.go('analyze')
  })

  // ---- 書き出した解析結果 ----
  $<HTMLInputElement>(root, '#jsonFiles').addEventListener('change', async (e) => {
    const files = Array.from((e.target as HTMLInputElement).files ?? [])
    if (!files.length) return
    msg('#jsonMsg', '読み込み中…')
    try {
      const datas = await Promise.all(files.map(async (f) => JSON.parse(await f.text()) as { format?: string }))
      const analysis = datas.find((d) => d.format === 'baseball-form-analyzer/analysis')
      if (analysis) {
        const f = parseAnalysisFile(analysis)
        if (s.file && s.file.name !== f.video_file_name) ctx.resetSession()
        // 同じファイルを前に読み込んでいれば、新しく保存せず、保存したもの(直した分を含む)を開く
        const same = findImported(await listAnalyses(), f.video_file_name, f.created_at)
        if (same) {
          await openSaved(s, same.id)
          ctx.go('analyze')
          return
        }
        applyAnalysisFile(s, f)
      } else applyPoseFiles(s, datas.filter((d) => d.format === 'baseball-form-analyzer/pose') as PoseExport[])
      if (s.reps.length) saveAll(s)
      const ok = s.reps.filter((r) => r.analysis).length
      msg('#jsonMsg', `${s.fileName}: ${s.reps.length} 球を読み込みました(解析できた球 ${ok})。動画を選ぶと同期再生できます`)
      ctx.go('analyze')
    } catch (err) {
      msg('#jsonMsg', String(err instanceof Error ? err.message : err), true)
    }
  })

  showMotion()
  updateStart()
  void renderRefs()
  void offerSaved()
  return {}
}
