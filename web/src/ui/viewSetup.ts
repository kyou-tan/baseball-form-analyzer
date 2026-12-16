// 画面1: 動画登録(動作種別・身長と体重・自分の動画・お手本の候補)。設計書「画面設計」F1〜F4。

import { CONFIG } from '../analysis/config'
import { rankByBody } from '../analysis/compare'
import { loadReferenceSet } from '../analysis/references'
import type { PoseExport } from '../pose/poseExport'
import { parseAnalysisFile } from '../storage/analysisFile'
import type { AppCtx, View } from './app'
import { $, esc, fmt } from './common'
import { saveProfile, validateProfile } from './profile'
import { applyAnalysisFile, applyPoseFiles, newSession } from './session'

export function mountSetup(root: HTMLElement, ctx: AppCtx): View {
  const p = ctx.profile
  const s = ctx.session
  root.innerHTML = `
    <section>
      <h2>動作の種類</h2>
      <label><input type="radio" name="motion" value="pitching" checked> 投球(右投げ)</label>
      <label class="disabled"><input type="radio" name="motion" value="batting" disabled> 打撃(素振り)— ステップ8で対応</label>
    </section>

    <section>
      <h2>身長・体重(お手本選びに使う)</h2>
      <div class="row">
        <label>身長 <input id="h" type="number" min="120" max="220" step="0.1" size="5" value="${p ? p.heightCm : ''}"> cm</label>
        <label>体重 <input id="w" type="number" min="30" max="160" step="0.1" size="5" value="${p ? p.massKg : ''}"> kg</label>
        <button id="saveProfile">保存</button>
        <span id="profileMsg" class="note"></span>
      </div>
      <p class="note">この端末のブラウザの中にだけ保存します(外部には送りません)。</p>
    </section>

    <section>
      <h2>お手本の候補(体格の近い順)</h2>
      <div id="refs" class="note">身長・体重を保存すると表示します</div>
    </section>

    <section>
      <h2>自分の動画</h2>
      <details class="guide"><summary>撮り方</summary>
        <ul>
          <li>三塁側(投げ腕・胸の側)の<strong>真横</strong>から、全身が画面に入るように撮る</li>
          <li>三脚で固定する(手持ちなら、ズームせず、なるべく動かさない。揺れが大きい球は「参考値」になる)</li>
          <li>スロービデオ(120fps)で撮る。1本に何球入っていてもよい(投げる前に 0.5 秒ほど止まる)</li>
        </ul>
      </details>
      <div class="row">
        <input type="file" id="file" accept="video/*">
        <span id="devLoader" hidden>開発用フォルダから: <input id="devName" value="889.mp4" size="10"> <button id="devLoad">読み込む</button></span>
      </div>
      <div id="videoMsg" class="note">${s.file ? `読み込み済み: ${esc(s.file.name)}` : ''}</div>
      <div class="row">
        <button id="start" class="primary" disabled>解析を始める</button>
        <span class="note">動画全体を軽いモデルで走査して1球ずつに分け、各球を精度の高いモデルで解析します(1球あたり数十秒)</span>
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

  // ---- 身長・体重とお手本の候補 ----
  async function renderRefs() {
    const pr = ctx.profile
    if (!pr) return
    const { index } = await loadReferenceSet()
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
        <td>${e.throws === 'L' ? '左(反転)' : '右'}</td><td>${fmt(r.distance, 2)}</td><td>${role}</td></tr>`
    })
    const hs = index.map((e) => e.height_m * 100)
    const ws = index.map((e) => e.mass_kg)
    const nearest = ranked.find((r) => !excluded.has(r.entry.id))
    const far = nearest && nearest.distance > 1
    $(root, '#refs').innerHTML = `
      <p class="note">OBP の ${index.length} 人(主に大学生)。身長 ${fmt(Math.min(...hs), 0)}〜${fmt(Math.max(...hs), 0)}cm、体重 ${fmt(Math.min(...ws), 0)}〜${fmt(Math.max(...ws), 0)}kg。
      あなたより背の低い選手 ${hs.filter((h) => h < pr.heightCm).length} 人・軽い選手 ${ws.filter((w) => w < pr.massKg).length} 人。
      距離は身長・体重の差を OBP 全体の標準偏差で割った値(1.0 = 標準偏差1つ分)。上位 ${cc.nMean} 名の平均を「お手本」、上位 ${cc.nWidth} 名のばらつきを「幅」にします。</p>
      ${far ? `<p class="warn">最も近い選手でも距離 ${fmt(nearest!.distance, 2)}。体格が近いお手本とは言いにくいので、差は目安として見てください。</p>` : ''}
      <div class="scroll"><table class="kv"><tr><th>使う</th><th>選手</th><th>身長cm</th><th>体重kg</th><th>球速km/h</th><th>レベル</th><th>投げ</th><th>距離</th><th>役割</th></tr>${rows.join('')}</table></div>`
    for (const cb of root.querySelectorAll<HTMLInputElement>('#refs input[type=checkbox]')) {
      cb.addEventListener('change', () => {
        const set = new Set(ctx.profile!.excludedRefs)
        if (cb.checked) set.delete(cb.dataset.id!)
        else set.add(cb.dataset.id!)
        ctx.profile!.excludedRefs = [...set]
        saveProfile(ctx.profile!)
        void renderRefs()
      })
    }
  }

  $(root, '#saveProfile').addEventListener('click', () => {
    const h = Number($<HTMLInputElement>(root, '#h').value)
    const w = Number($<HTMLInputElement>(root, '#w').value)
    const err = validateProfile(h, w)
    if (err) return msg('#profileMsg', err, true)
    const prof = { heightCm: h, massKg: w, excludedRefs: ctx.profile?.excludedRefs ?? [] }
    saveProfile(prof)
    ctx.setProfile(prof)
    msg('#profileMsg', '保存しました')
    updateStart()
    void renderRefs()
  })

  // ---- 動画 ----
  async function useVideo(file: File) {
    msg('#videoMsg', '読み込み中…')
    try {
      // 別の動画なら、前の解析は捨てる(書き出した JSON を読み込んだあとに同じ動画を選んだ場合は残す)
      if (s.fileName && s.fileName !== file.name) Object.assign(s, { ...newSession(), videoUrl: s.videoUrl })
      await ctx.loadVideo(file)
      const v = s.info!.video
      const fps = s.info!.captureFps
      msg('#videoMsg', `${file.name}: ${v.frameCount} コマ、撮影 ${fps ?? '不明(ファイル上の ' + fmt(v.fileFps, 1) + ')'} fps、表示 ${ctx.stage.video.videoWidth}×${ctx.stage.video.videoHeight}` +
        (fps ? '' : '。撮影fpsが読めないので、時間の指標が正しくないおそれがあります'))
    } catch (e) {
      msg('#videoMsg', String(e instanceof Error ? e.message : e), true)
    }
    updateStart()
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
      if (analysis) applyAnalysisFile(s, parseAnalysisFile(analysis))
      else applyPoseFiles(s, datas.filter((d) => d.format === 'baseball-form-analyzer/pose') as PoseExport[])
      const ok = s.reps.filter((r) => r.analysis).length
      msg('#jsonMsg', `${s.fileName}: ${s.reps.length} 球を読み込みました(解析できた球 ${ok})。動画を選ぶと同期再生できます`)
      ctx.go('analyze')
    } catch (err) {
      msg('#jsonMsg', String(err instanceof Error ? err.message : err), true)
    }
  })

  updateStart()
  void renderRefs()
  return {}
}
