// 画面2: 解析・確認。設計書「画面設計」F5〜F7。
//   - 2段解析をブラウザ内で進める(1段目: 動画全体を間引いて lite → 1球ずつに分割、2段目: 各球を2コマごとに heavy)
//   - 分割した球の一覧、各球のキーフレーム(投球: 足上げ最高点・足着地・リリース、打撃: 足着地・インパクト)の確認と、
//     コマ送りでの修正
//   - 揺れの判定(参考値)と、球の除外・範囲の追加

import { CONFIG } from '../analysis/config'
import { parsePose, toRightHanded } from '../analysis/poseData'
import { keyEvents, type KeyEvent } from '../analysis/rep'
import { segmentPose, stage1FrameStep, stage2FrameStep, stage2Range } from '../analysis/segment'
import { stage1Model, stage2Model } from '../pose/pipeline'
import type { PoseExport } from '../pose/poseExport'
import { drawSkeleton } from '../pose/skeleton'
import { keepAwake } from '../pwa/wakeLock'
import { analysisFileName } from '../storage/analysisFile'
import { remainingRanges } from '../storage/history'
import { parseFrameRanges } from '../video/frames'
import type { AppCtx, View } from './app'
import { $, esc, fmt, saveJson } from './common'
import { handLabel } from './profile'
import { makeRep, reanalyze, repStatus, saveRep, saveStage1, toAnalysisFile, usableReps, type RepState } from './session'

const KF_LABEL: Record<KeyEvent, string> = { peak_knee_height: '足上げ最高点', foot_plant: '足着地', ball_release: 'リリース', impact: 'インパクト' }
/** 自動検出の結果(Keyframes)の項目名 */
const DETECTED_KEY = { peak_knee_height: 'peakKnee', foot_plant: 'footPlant', ball_release: 'release', impact: 'impact' } as const

/** 書き出し形式の i コマ目の点を、描画用の詰めた配列にする。between なら、間引いたコマの間は前後から直線で補う(2段目) */
function landmarksAt(data: PoseExport | null, frame: number, between = false): Float32Array | null {
  if (!data) return null
  const step = data.frame_step ?? 1
  const off = frame - data.range.first_frame
  if (off < 0) return null
  const r = off % step
  if (r !== 0) {
    if (!between) return null
    const a = landmarksAt(data, frame - r)
    const b = landmarksAt(data, frame - r + step)
    return a && b ? a.map((v, i) => v + ((b[i] - v) * r) / step) : null
  }
  let fr = data.frames[off / step]
  if (!fr || fr.i !== frame) fr = data.frames.find((x) => x.i === frame)!
  if (!fr?.lm) return null
  return Float32Array.from(fr.lm.flat())
}

export function mountAnalyze(root: HTMLElement, ctx: AppCtx): View {
  const s = ctx.session
  const hasVideo = !!(s.file && s.info)
  const batting = s.motion.motion === 'batting'
  const U = s.motion.repUnit // 1回分の数え方(球 / スイング)
  const KEY_EVENTS = keyEvents(s.motion.motion)
  /** 足着地から最後のキーフレーム(リリース・インパクト)までの時間の特徴量 */
  const lastKf = KEY_EVENTS[KEY_EVENTS.length - 1]
  const timeKey = batting ? 'foot_plant_to_impact_ms' : 'foot_plant_to_release_ms'
  const shakeFrom = batting ? '足着地' : '足上げ最高点'
  root.innerHTML = `
    <section>
      <h2>解析の進み具合</h2>
      <div id="steps" class="mono"></div>
      <progress id="progress" value="0" max="1"></progress> <span id="progressText" class="note"></span>
      <div class="row"><button id="abort" disabled>中止</button><button id="rerun" ${hasVideo ? '' : 'disabled'}>最初から解析し直す</button></div>
      <p id="hiddenNote" class="note" hidden>画面を離れている間は解析が止まり、戻ると続きから進みます。</p>
      <div id="resume" class="warn" hidden><span></span> <button id="resumeBtn" ${hasVideo ? '' : 'disabled'}>続きを解析</button></div>
      <div class="row" ${hasVideo ? 'hidden' : ''}><label>動画を選ぶ <input type="file" id="pickVideo" accept="video/*"></label><span id="pickMsg" class="note err"></span></div>
    </section>

    <section>
      <h2>${s.motion.label}${s.hand === 'L' ? `(${handLabel('L', s.motion.motion)})` : ''}: ${U}の一覧</h2>
      <p class="note">行を選ぶと、下で動画とキーフレームを確かめられます。揺れが大きい${U}(参考値)と除外した${U}は、平均・比較に入れません。</p>
      <div id="reps" class="scroll"></div>
      <div class="row">
        <button id="toCompare" class="primary">比較へ</button>
        <button id="exportAnalysis">解析結果を書き出す</button>
        <span id="exportMsg" class="note"></span>
      </div>
    </section>

    <section id="editor" ${hasVideo ? '' : 'hidden'}>
      <h2 id="editorTitle">動画</h2>
      <div id="stageHost"></div>
      <p id="noVideo" class="note" ${hasVideo ? 'hidden' : ''}>動画が読み込まれていません。上の「動画を選ぶ」で同じ動画を選ぶと、コマを見ながら直せます。下のコマ番号で直すこともできます。</p>
      <div class="row">
        <button data-step="-10">◀◀ 10</button><button data-step="-1">◀ 1</button>
        <button data-step="1">1 ▶</button><button data-step="10">10 ▶▶</button>
        <label>コマ <input id="frameNo" type="number" step="1" size="7"></label>
        <span class="note">← → で1コマ、Shift で10コマ</span>
      </div>
      <input type="range" id="seek" class="seekbar" step="1">
      <div id="frameInfo" class="mono"></div>
      <div class="row" id="kfButtons">
        ${KEY_EVENTS.map((k) => `<button data-set="${k}">今のコマを「${KF_LABEL[k]}」にする</button>`).join('')}
        <button id="resetKf">自動検出に戻す</button>
      </div>
      <div id="kfInfo" class="note"></div>
      <p id="busyNote" class="note" hidden>解析中は、${U}の選択・コマ送り・キーフレームの修正はできません(推定と同じ動画を使うため)。終わってから操作してください。</p>
    </section>

    <details>
      <summary>${U}を足す(自動の分割で見落とした${U})</summary>
      <p class="note">コマ番号の範囲を「1400-1700」のように入れる。${batting ? '構えの静止から、振り終わりまで' : '足上げの前の静止から、投げ終わりまで'}を含める。</p>
      <div class="row"><input id="addRange" size="16"><button id="addRep" ${hasVideo ? '' : 'disabled'}>この範囲を解析して足す</button></div>
    </details>
  `

  let abort: AbortController | null = null
  let selected: RepState | null = null
  let editFrame = 0
  /** この画面を離れたあとは、解析の後始末が画面を書き換えないようにする(同じ場所に次の画面が入るため) */
  let left = false
  const steps: string[] = []
  const log = (line: string, replaceLast = false) => {
    if (left) return
    if (replaceLast) steps[steps.length - 1] = line
    else steps.push(line)
    $(root, '#steps').innerHTML = steps.map(esc).join('<br>')
  }
  /**
   * 推定中か。推定は表示用と同じ video 要素をシークしてコマを取り出すので、推定中に画面からシークすると
   * 推定するコマが入れ替わる。推定中は、動画を動かす操作(球の選択・コマ送り・キーフレームの設定)と
   * 別の推定の開始を受け付けない
   */
  const running = () => abort !== null
  const setBusy = (busy: boolean) => {
    if (left) return
    $(root, '#hiddenNote').hidden = !busy
    renderResume()
    $<HTMLButtonElement>(root, '#abort').disabled = !busy
    $<HTMLButtonElement>(root, '#rerun').disabled = busy || !hasVideo
    $<HTMLButtonElement>(root, '#addRep').disabled = busy || !hasVideo
    for (const el of root.querySelectorAll<HTMLButtonElement | HTMLInputElement>('#editor button, #editor input')) el.disabled = busy
    $(root, '#busyNote').hidden = !busy
  }
  const renderResume = () => {
    const n = remainingRanges(s.plan, s.reps).length
    $(root, '#resume').hidden = running() || n === 0
    $(root, '#resume span').textContent = `途中で止まった解析があります(残り ${n} ${s.motion.repCounter})。` + (hasVideo ? '' : '同じ動画を選ぶと続きから解析できます。')
  }
  const progress = (done: number, total: number, label: string, elapsedMs: number) => {
    if (left) return
    $<HTMLProgressElement>(root, '#progress').value = total ? done / total : 0
    const remain = done > 0 ? (elapsedMs / done) * (total - done) / 1000 : NaN
    $(root, '#progressText').textContent = `${label} ${done} / ${total} コマ(経過 ${fmt(elapsedMs / 1000, 0)} 秒、残り約 ${fmt(remain, 0)} 秒)`
  }

  // ---- 球の一覧 ----
  function renderReps() {
    if (left) return
    renderResume()
    const usable = usableReps(s).length
    const rows = s.reps.map((r) => {
      const a = r.analysis
      const kf = (k: KeyEvent) => {
        const f = a?.frames[k] ?? null
        return f === null ? '—' : `<a href="#" data-jump="${r.no}:${f}">#${f}</a>${a?.manual[k] ? '<span class="tag">手修正</span>' : ''}`
      }
      const st = repStatus(r)
      const shake = a ? `${fmt(a.shake.move, 3)}${a.shake.reference ? ' <span class="tag warn">参考値</span>' : ''}` : '—'
      const notes = [...(a?.notes ?? []), ...(r.error ? [r.error] : [])]
      return `<tr class="${selected === r ? 'sel' : ''} ${st ? 'muted' : ''}" data-no="${r.no}">
        <td>${r.no}</td><td>#${r.range[0]}〜#${r.range[1]}${r.source === 'manual' ? '<span class="tag">手で追加</span>' : ''}</td>
        ${KEY_EVENTS.map((k) => `<td>${kf(k)}</td>`).join('')}
        <td>${a ? fmt(a.features[timeKey], 0) : '—'}</td>
        <td>${shake}</td>
        <td><label><input type="checkbox" data-exclude="${r.no}" ${r.excluded ? 'checked' : ''}> 除外</label></td>
        <td>${st ? esc(st) : '使う'}</td>
        <td class="note">${esc(notes.join('、'))}${r.elapsedMs !== null ? ` 解析 ${fmt(r.elapsedMs / 1000, 0)}秒` : ''}</td></tr>`
    })
    $(root, '#reps').innerHTML = s.reps.length
      ? `<table class="kv list"><tr><th>${U}</th><th>範囲</th>${KEY_EVENTS.map((k) => `<th>${KF_LABEL[k]}</th>`).join('')}<th>着地→${KF_LABEL[lastKf]}(ms)</th>
         <th title="${shakeFrom}の${CONFIG.shake.windowSec}秒前〜${shakeFrom}で、軸足が動いた量(スケール比)。${CONFIG.shake.maxMove} を超えると参考値">揺れ</th><th></th><th>状態</th><th>メモ</th></tr>${rows.join('')}</table>
         <p class="note">比較に使う${U}: ${usable} / ${s.reps.length}</p>`
      : `<p class="note">まだ${U}がありません</p>`
    for (const tr of root.querySelectorAll<HTMLTableRowElement>('#reps tr[data-no]')) {
      tr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('input,a,label')) return
        select(s.reps.find((r) => r.no === Number(tr.dataset.no))!)
      })
    }
    for (const a of root.querySelectorAll<HTMLAnchorElement>('#reps a[data-jump]')) {
      a.addEventListener('click', (e) => {
        e.preventDefault()
        const [no, f] = a.dataset.jump!.split(':').map(Number)
        select(s.reps.find((r) => r.no === no)!, f)
      })
    }
    for (const cb of root.querySelectorAll<HTMLInputElement>('#reps input[data-exclude]')) {
      cb.addEventListener('change', () => {
        const rep = s.reps.find((r) => r.no === Number(cb.dataset.exclude))!
        rep.excluded = cb.checked
        saveRep(s, rep)
        renderReps()
      })
    }
  }

  // ---- 修正画面 ----
  function select(rep: RepState, frame?: number) {
    if (running()) return
    selected = rep
    $(root, '#editor').hidden = false
    $(root, '#editorTitle').textContent = `${rep.no}${U}目のキーフレーム(#${rep.range[0]}〜#${rep.range[1]})`
    const seek = $<HTMLInputElement>(root, '#seek')
    seek.min = String(rep.range[0])
    seek.max = String(rep.range[1])
    renderReps()
    const f = frame ?? rep.analysis?.frames.foot_plant ?? rep.range[0]
    void goto(f)
    $(root, '#editor').scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function goto(f: number) {
    if (!selected || running()) return
    editFrame = Math.max(selected.range[0], Math.min(selected.range[1], Math.round(f)))
    if (hasVideo) await ctx.showFrame(editFrame)
    else drawInfo(editFrame)
  }

  function drawInfo(frame: number) {
    editFrame = frame
    $<HTMLInputElement>(root, '#seek').value = String(frame)
    $<HTMLInputElement>(root, '#frameNo').value = String(frame)
    const a = selected?.analysis
    const lines: string[] = []
    if (selected) {
      const i = frame - selected.range[0]
      const t = selected.pose.tReal
      const fp = a?.index.foot_plant
      lines.push(`#${frame}  実時間 ${fmt(t[i], 3)} 秒` + (fp !== null && fp !== undefined ? `(足着地から ${fmt((t[i] - t[fp]) * 1000, 0)} ms)` : ''))
      const here = KEY_EVENTS.filter((k) => a?.frames[k] === frame).map((k) => KF_LABEL[k])
      if (here.length) lines.push(`このコマ: ${here.join('・')}`)
      if (a?.detected.wristPassesHead !== null && a?.detected.wristPassesHead !== undefined) lines.push(`参考: 右手首が鼻より前に出た最初のコマ #${a.detected.wristPassesHead}`)
    }
    $(root, '#frameInfo').textContent = lines.join('  /  ')
    if (a) {
      $(root, '#kfInfo').innerHTML = KEY_EVENTS.map((k) => {
        const auto = a.detected[DETECTED_KEY[k]]
        return `${KF_LABEL[k]}: <a href="#" data-goto="${a.frames[k]}">#${a.frames[k] ?? '—'}</a>${a.manual[k] ? `(自動 #${auto ?? '—'} から手で修正)` : ''}`
      }).join('  ')
      for (const el of root.querySelectorAll<HTMLAnchorElement>('#kfInfo a[data-goto]')) {
        el.addEventListener('click', (e) => {
          e.preventDefault()
          if (el.dataset.goto !== 'null') void goto(Number(el.dataset.goto))
        })
      }
    } else $(root, '#kfInfo').textContent = selected?.error ?? ''
  }

  function setKeyframe(k: KeyEvent) {
    if (!selected || running()) return
    selected.overrides = { ...selected.overrides, [k]: editFrame }
    reanalyze(selected)
    saveRep(s, selected)
    renderReps()
    drawInfo(editFrame)
  }

  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-step]')) b.addEventListener('click', () => void goto(editFrame + Number(b.dataset.step)))
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-set]')) b.addEventListener('click', () => setKeyframe(b.dataset.set as KeyEvent))
  $(root, '#resetKf').addEventListener('click', () => {
    if (!selected || running()) return
    selected.overrides = {}
    reanalyze(selected)
    saveRep(s, selected)
    renderReps()
    drawInfo(editFrame)
  })
  $<HTMLInputElement>(root, '#seek').addEventListener('input', (e) => void goto(Number((e.target as HTMLInputElement).value)))
  $<HTMLInputElement>(root, '#frameNo').addEventListener('change', (e) => void goto(Number((e.target as HTMLInputElement).value)))
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null
    if (!selected || (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range')))) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      void goto(editFrame + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))
    }
  }
  document.addEventListener('keydown', onKey)

  if (hasVideo) $(root, '#stageHost').append(ctx.stage.root)

  // ---- 解析の実行 ----
  // 1段目が終わった時点と、1球終わるごとに端末に保存する(読み込み直しても続きから解析できる)
  async function runRep(range: [number, number], source: 'auto' | 'manual', label: string, signal: AbortSignal): Promise<RepState> {
    const t0 = performance.now()
    const { data } = await ctx.runner.run({
      video: ctx.stage.video,
      info: s.info!,
      fileName: s.fileName,
      model: stage2Model(),
      first: range[0],
      last: range[1],
      step: stage2FrameStep(s.info!.captureFps ?? s.info!.video.fileFps),
      signal,
      onProgress: (p) => progress(p.done, p.total, label, p.elapsedMs),
    })
    const no = Math.max(0, ...s.reps.map((r) => r.no)) + 1
    const rep = makeRep(s.motion.motion, s.hand, no, data, source, performance.now() - t0)
    s.reps.push(rep)
    s.reps.sort((a, b) => a.range[0] - b.range[0])
    saveRep(s, rep)
    renderReps()
    return rep
  }

  /** 1段目: 動画全体を間引いて推定し、1球ずつに分ける。成功したら前の結果と入れ替える */
  async function runStage1(signal: AbortSignal) {
    const info = s.info!
    const fc = info.video.frameCount
    const step = stage1FrameStep(info.captureFps ?? info.video.fileFps)
    log(`モデル(${stage1Model()})を準備中…`)
    await ctx.runner.ensure(stage1Model())
    log(`1段目: 動画全体を ${step} コマごとに ${stage1Model()} で推定中…(推論 ${ctx.runner.ready?.delegate})`, true)
    const t1 = performance.now()
    const { data } = await ctx.runner.run({
      video: ctx.stage.video, info, fileName: s.fileName, model: stage1Model(), first: 0, last: fc - 1, step, signal,
      onProgress: (p) => progress(p.done, p.total, '1段目', p.elapsedMs),
    })
    const stage1Ms = performance.now() - t1
    // 分割は投げ腕の手首で見るので、左投げ・左打ちは右にそろえてから(ステップ9b)
    const pose1 = toRightHanded(parsePose(data), s.hand)
    const { segments } = segmentPose(pose1)
    const accepted = segments.filter((x) => x.accepted)
    log(`1段目: ${fmt(stage1Ms / 1000, 0)} 秒。${accepted.length} ${s.motion.repCounter}を見つけました` +
      (segments.length > accepted.length ? `(外した候補 ${segments.length - accepted.length}: ${segments.filter((x) => !x.accepted).map((x) => `#${x.startFrame}〜 ${x.reason}`).join('、')})` : ''), true)
    if (!accepted.length) throw new Error(batting ? 'スイングが見つかりませんでした。撮り方(真横・全身・構えで止まる)を確かめてください' : '球が見つかりませんでした。撮り方(真横・全身・投げる前に止まる)を確かめてください')
    s.stage1 = data
    s.stage1Ms = stage1Ms
    s.segments = segments
    s.plan = accepted.map((seg) => stage2Range(seg, pose1.fpsReal, fc))
    s.reps = []
    saveStage1(s)
    renderReps()
  }

  /** resume なら1段目を飛ばして、まだ解析していない球だけを解析する */
  async function runAll(resume = false) {
    if (!s.info || !s.file || running()) return
    abort = new AbortController()
    const { signal } = abort
    const releaseWake = keepAwake()
    setBusy(true)
    steps.length = 0
    selected = null
    $(root, '#editorTitle').textContent = '動画(解析中はコマを順に表示します)'
    const t0 = performance.now()
    try {
      if (!resume) await runStage1(signal)
      const todo = remainingRanges(s.plan, s.reps)
      const total = s.plan.length
      log(`2段目のモデル(${stage2Model()})を準備中…(初回は約 31MB のダウンロード)`)
      await ctx.runner.ensure(stage2Model())
      const step = stage2FrameStep(s.info.captureFps ?? s.info.video.fileFps)
      log(`2段目: 各${U}を${step > 1 ? ` ${step} コマごとに` : '全コマ'} ${stage2Model()} で推定(推論 ${ctx.runner.ready?.delegate})`, true)
      for (const [k, range] of todo.entries()) {
        const no = total - todo.length + k + 1
        const name = `${no}/${total} ${U}目 #${range[0]}〜#${range[1]}`
        log(`  ${name} を推定中…`)
        const rep = await runRep(range, 'auto', `2段目 ${no}/${total} ${U}目`, signal)
        log(`  ${name}: ${fmt(rep.elapsedMs! / 1000, 0)} 秒${rep.error ? `(解析できない: ${rep.error})` : ''}`, true)
      }
      log(`完了: ${fmt((performance.now() - t0) / 1000, 0)} 秒`)
    } catch (e) {
      log(e instanceof DOMException && e.name === 'AbortError' ? '中止しました' : `エラー: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      releaseWake()
      abort = null
      setBusy(false)
      if (!left) $(root, '#progressText').textContent = ''
    }
  }

  $(root, '#abort').addEventListener('click', () => abort?.abort())
  // 球があるときは2回目の押下でやり直す。保存した球と手で直したキーフレームが消えることを1回目で知らせる
  const rerun = $<HTMLButtonElement>(root, '#rerun')
  const resetRerun = () => {
    delete rerun.dataset.confirm
    rerun.textContent = '最初から解析し直す'
    rerun.classList.remove('err')
  }
  rerun.addEventListener('click', () => {
    if (s.reps.length && !rerun.dataset.confirm) {
      rerun.dataset.confirm = '1'
      rerun.textContent = `本当にやり直す(この解析の${U}と手修正が消えます)`
      rerun.classList.add('err')
      return
    }
    resetRerun()
    void runAll()
  })
  $(root, '#resumeBtn').addEventListener('click', () => void runAll(true))
  $<HTMLInputElement>(root, '#pickVideo').addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return
    try {
      await ctx.loadVideo(file)
      ctx.go('analyze')
    } catch (err) {
      $(root, '#pickMsg').textContent = err instanceof Error ? err.message : String(err)
    }
  })
  $(root, '#addRep').addEventListener('click', async () => {
    if (!s.info || running()) return
    let releaseWake = () => {}
    try {
      const ranges = parseFrameRanges($<HTMLInputElement>(root, '#addRange').value, s.info.video.frameCount)
      abort = new AbortController()
      const { signal } = abort
      releaseWake = keepAwake()
      setBusy(true)
      if (!s.id) saveStage1(s)
      for (const r of ranges) {
        log(`手で足した範囲 #${r[0]}〜#${r[1]} を推定中…`)
        await runRep(r, 'manual', '追加', signal)
        log(`手で足した範囲 #${r[0]}〜#${r[1]}: 完了`, true)
      }
    } catch (e) {
      log(`エラー: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      releaseWake()
      abort = null
      setBusy(false)
    }
  })
  $(root, '#toCompare').addEventListener('click', () => ctx.go('compare'))
  $(root, '#exportAnalysis').addEventListener('click', async () => {
    $(root, '#exportMsg').textContent = await saveJson(analysisFileName(s.fileName || 'video'), toAnalysisFile(s))
  })

  renderReps()
  if (s.reps.length || s.plan.length) {
    log(`${s.reps.length} ${s.motion.repCounter}(${s.stage1Ms !== null ? '解析済み' : '保存・読み込みした結果'})`)
    if (s.reps.length) select(s.reps[0])
  } else if (hasVideo) void runAll()
  else log('動画がありません。「1. 動画登録」で動画を選んでください')

  return {
    onFrame(frame) {
      const ov = ctx.stage.overlay
      const c = ov.getContext('2d')!
      c.clearRect(0, 0, ov.width, ov.height)
      const lm = selected && frame >= selected.range[0] && frame <= selected.range[1] ? landmarksAt(selected.data, frame, true) : abort ? null : landmarksAt(s.stage1, frame)
      if (lm) drawSkeleton(c, lm, ov.width, ov.height, CONFIG.draw.minVisibility)
      if (selected && !abort) drawInfo(frame)
    },
    leave() {
      left = true
      abort?.abort()
      document.removeEventListener('keydown', onKey)
    },
  }
}
