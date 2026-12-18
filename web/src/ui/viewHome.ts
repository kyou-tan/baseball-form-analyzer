// ホーム画面。設計書「画面設計」: 新規比較、過去の解析一覧、球速(打撃はスイング速度)の推移、身長・体重の設定。
// 加えて、オフラインで使う準備(姿勢推定モデルの保存)の状態を出す。

import { appCached, downloadModels, modelsCached, offlineSupported } from '../pwa/offline'
import { deleteAnalysis, listAnalyses, type AnalysisHead } from '../storage/db'
import { BATTING, getMotion, PITCHING } from '../analysis/features'
import { motionOf, shotAt, speedTrend } from '../storage/history'
import type { AppCtx, View } from './app'
import { $, esc, fitCanvas, fmt } from './common'
import { defaultHand, handLabel, validateProfile } from './profile'
import { openSaved } from './session'

const dateText = (iso: string): string => {
  const d = new Date(iso)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 球速の推移(入力した解析を撮った順に等間隔で並べる) */
function drawTrend(canvas: HTMLCanvasElement, points: Array<{ date: string; speedKmh: number }>): void {
  const cssW = canvas.parentElement!.clientWidth || 600
  const dpr = fitCanvas(canvas, cssW, 180)
  const c = canvas.getContext('2d')!
  c.scale(dpr, dpr)
  const values = points.map((p) => p.speedKmh)
  const lo = Math.floor((Math.min(...values) - 5) / 5) * 5
  const hi = Math.ceil((Math.max(...values) + 5) / 5) * 5
  const left = 44
  const right = cssW - 16
  const top = 16
  const bottom = 150
  const x = (i: number) => (points.length === 1 ? (left + right) / 2 : left + 16 + ((right - left - 32) * i) / (points.length - 1))
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top)

  c.font = '11px system-ui, sans-serif'
  c.lineWidth = 1
  for (const v of [lo, (lo + hi) / 2, hi]) {
    c.strokeStyle = '#eee'
    c.beginPath()
    c.moveTo(left, y(v))
    c.lineTo(right, y(v))
    c.stroke()
    c.fillStyle = '#777'
    c.textAlign = 'right'
    c.fillText(fmt(v, 0), left - 6, y(v) + 4)
  }
  c.strokeStyle = '#1f6feb'
  c.lineWidth = 2
  c.beginPath()
  points.forEach((p, i) => (i ? c.lineTo(x(i), y(p.speedKmh)) : c.moveTo(x(i), y(p.speedKmh))))
  c.stroke()
  // 点が多いときは、値と日付の文字が重ならないように間引く
  const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor((right - left) / 48))))
  c.textAlign = 'center'
  points.forEach((p, i) => {
    c.fillStyle = '#1f6feb'
    c.beginPath()
    c.arc(x(i), y(p.speedKmh), 3.5, 0, Math.PI * 2)
    c.fill()
    if (i % every) return
    const d = new Date(p.date)
    c.fillStyle = '#333'
    c.fillText(fmt(p.speedKmh, 1), x(i), y(p.speedKmh) - 7)
    c.fillStyle = '#777'
    c.fillText(`${d.getMonth() + 1}/${d.getDate()}`, x(i), bottom + 18)
  })
}

export function mountHome(root: HTMLElement, ctx: AppCtx): View {
  const p = ctx.profile
  const s = ctx.session
  root.innerHTML = `
    <section>
      <div class="row">
        <button id="new" class="primary">新しく比較する</button>
        ${s.reps.length || s.plan.length ? '<button id="current">開いている解析に戻る</button>' : ''}
      </div>
    </section>

    <section>
      <h2>身長・体重・投打(お手本選びと解析に使う)</h2>
      <div class="row">
        <label>身長 <input id="h" type="number" min="120" max="220" step="0.1" size="5" value="${p ? p.heightCm : ''}"> cm</label>
        <label>体重 <input id="w" type="number" min="30" max="160" step="0.1" size="5" value="${p ? p.massKg : ''}"> kg</label>
        <label>投げ <select id="throws"><option value="R">右</option><option value="L" ${p?.throws === 'L' ? 'selected' : ''}>左</option></select></label>
        <label>打ち <select id="bats"><option value="R">右</option><option value="L" ${p?.bats === 'L' ? 'selected' : ''}>左</option></select></label>
        <button id="saveProfile">保存</button>
        <span id="profileMsg" class="note"></span>
      </div>
      <p class="note">この端末のブラウザの中にだけ保存します(外部には送りません)。投げ・打ちは動画登録の初期値で、動画ごとに変えられます(左は右に反転して解析します)。</p>
    </section>

    <section>
      <h2>過去の解析</h2>
      <div id="list" class="note">読み込み中…</div>
      <p id="listMsg" class="note err"></p>
    </section>

    <section id="trend_pitching" hidden>
      <h2>${PITCHING.ownSpeedLabel}の推移(${PITCHING.label}、km/h)</h2>
      <div><canvas></canvas></div>
    </section>
    <section id="trend_batting" hidden>
      <h2>${BATTING.ownSpeedLabel}の推移(${BATTING.label}、km/h)</h2>
      <div><canvas></canvas></div>
    </section>

    <section>
      <h2>オフラインで使う準備</h2>
      <div id="offline" class="note"></div>
      <div class="row"><button id="download" hidden>モデルを保存する(約37MB)</button><span id="downloadMsg" class="note"></span></div>
    </section>
  `

  const fail = (id: string, e: unknown) => ($(root, id).textContent = e instanceof Error ? e.message : String(e))
  let left = false

  $(root, '#new').addEventListener('click', () => {
    ctx.resetSession()
    ctx.go('setup')
  })
  root.querySelector('#current')?.addEventListener('click', () => ctx.go('analyze'))

  $(root, '#saveProfile').addEventListener('click', () => {
    const h = Number($<HTMLInputElement>(root, '#h').value)
    const w = Number($<HTMLInputElement>(root, '#w').value)
    const err = validateProfile(h, w)
    const msg = $(root, '#profileMsg')
    msg.classList.toggle('err', !!err)
    if (err) return void (msg.textContent = err)
    const throws = $<HTMLSelectElement>(root, '#throws').value === 'L' ? 'L' : 'R'
    const bats = $<HTMLSelectElement>(root, '#bats').value === 'L' ? 'L' : 'R'
    const before = defaultHand(ctx.profile, s.motion.motion)
    ctx.setProfile({ heightCm: h, massKg: w, excludedRefs: ctx.profile?.excludedRefs ?? [], throws, bats })
    // 投げ・打ちを変えたときだけ、次の動画登録の左右も変える(身長・体重だけの保存で、動画ごとに選んだ左右を戻さない)
    const after = defaultHand(ctx.profile, s.motion.motion)
    if (after !== before && !s.reps.length && !s.stage1) s.hand = after
    msg.textContent = '保存しました'
  })

  // ---- 過去の解析 ----
  async function renderList() {
    const heads = (await listAnalyses()).sort((a, b) => shotAt(b).localeCompare(shotAt(a)))
    if (left) return
    renderTrend(heads)
    if (!heads.length) return void ($(root, '#list').textContent = 'まだありません。解析すると、ここに残ります。')
    $(root, '#list').innerHTML = `<div class="scroll"><table class="kv list"><tr><th>撮影日時</th><th></th><th>動画</th><th>動作</th><th>回数</th><th>速さkm/h</th><th>メモ</th></tr>
      ${heads.map((h) => `<tr><td>${esc(dateText(shotAt(h)))}${h.recordedAt ? '' : '<br><span class="note">書き出した日時</span>'}</td><td class="actions"><button data-open="${h.id}">開く</button> <button data-delete="${h.id}">削除</button></td><td>${esc(h.videoFileName)}</td><td>${esc(getMotion(motionOf(h)).label)}${h.hand === 'L' ? `(${handLabel('L', motionOf(h))})` : ''}</td>
        <td>${h.repCount}${h.pending ? `<span class="tag warn">途中(残り ${h.pending})</span>` : ''}</td>
        <td>${h.speedKmh === null ? '' : fmt(h.speedKmh, 1)}</td><td>${esc(h.memo)}</td></tr>`).join('')}</table></div>`
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-open]')) {
      b.addEventListener('click', async () => {
        try {
          const id = b.dataset.open!
          // 開いている解析なら、動画を閉じずにそのまま戻る
          if (s.id !== id) {
            ctx.resetSession()
            await openSaved(s, id)
          }
          ctx.go('analyze')
        } catch (e) {
          fail('#listMsg', e)
        }
      })
    }
    // 1回目で「本当に削除」に変え、2回目で消す(押し間違いを防ぐ)
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-delete]')) {
      b.addEventListener('click', async () => {
        if (!b.dataset.confirm) {
          b.dataset.confirm = '1'
          b.textContent = '本当に削除'
          b.classList.add('err')
          return
        }
        try {
          await deleteAnalysis(b.dataset.delete!)
          if (s.id === b.dataset.delete) ctx.resetSession()
          ctx.go('home')
        } catch (e) {
          fail('#listMsg', e)
        }
      })
    }
  }

  function renderTrend(heads: AnalysisHead[]) {
    for (const m of [PITCHING, BATTING]) {
      const points = speedTrend(heads, m.motion)
      const section = $(root, `#trend_${m.motion}`)
      section.hidden = !points.length
      if (points.length) drawTrend(section.querySelector('canvas')!, points)
    }
  }

  // ---- オフライン ----
  async function renderOffline() {
    const box = $(root, '#offline')
    if (!offlineSupported()) return void (box.textContent = 'このアドレス(http)ではオフラインで使えません。公開した URL(https)か localhost で開いてください。')
    const [app, models] = await Promise.all([appCached(), modelsCached()])
    if (left) return
    box.textContent = `アプリとお手本データ: ${app ? '保存済み' : import.meta.env.PROD ? '保存中…(ずっと変わらないときは、このブラウザではオフラインで使えません)' : '開発中は保存しません'} / 姿勢推定モデル: ${models ? '保存済み' : '未保存'}` +
      (app && models ? '。通信がなくても使えます。' : '')
    $(root, '#download').hidden = models
    // 初回は保存が終わるまで少しかかるので、終わったら表示を直す
    if (!app && import.meta.env.PROD) void navigator.serviceWorker.ready.then(() => (left ? undefined : renderOffline()))
  }

  $(root, '#download').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>(root, '#download')
    b.disabled = true
    try {
      await downloadModels((t) => ($(root, '#downloadMsg').textContent = t))
      $(root, '#downloadMsg').textContent = ''
      await renderOffline()
    } catch (e) {
      if (!left) fail('#downloadMsg', e)
    } finally {
      b.disabled = false
    }
  })

  renderList().catch((e: unknown) => fail('#list', e))
  renderOffline().catch((e: unknown) => fail('#offline', e))
  return {
    leave() {
      left = true
    },
  }
}
