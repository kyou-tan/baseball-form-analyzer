// 画面3: 比較。設計書「画面設計」F8〜F10・F12。
//   上: 自分の動画(骨格付き)とお手本の平均骨格の同期再生(重ねる / 並べる、コマ送り・スロー、球の切り替え)
//   中: まず見るべき点(上位3つ)、再現性の課題、全指標の平均とばらつき、球ごとの値・揺れ
//   下: 角度の時系列(自分とお手本の平均・幅)
// 時間合わせはキーフレーム(投球: 足上げ最高点・足着地・リリース、打撃: 足着地・インパクト)の間を直線で伸び縮み(decisions.md ステップ5・8)。
// お手本の骨格は、腰の中点と体幹長(スケール)で自分に合わせて拡大縮小する(設計書「画面設計」)。

import { angleSeries, type SeriesName } from '../analysis/angles'
import { alignRep, compareFeatures, meanFrameAt, phaseDifferences, topItems, type FeatureComparison } from '../analysis/compare'
import { CONFIG } from '../analysis/config'
import { hipMid } from '../analysis/points'
import { selectReferences, type ReferenceSelection } from '../analysis/references'
import type { AppCtx, View } from './app'
import { $, esc, fitCanvas, fmt, fmtUnit, signed } from './common'
import { handLabel } from './profile'
import { drawGraph, drawPts } from './draw'
import { repStatus, saveHead, usableReps, type RepState } from './session'

const OWN = '#ff8c1a'
const OWN_LEFT = '#3fa9f5'
const REF = '#ffe14d'
const REF_ON_WHITE = '#555'

interface Aligned {
  rep: RepState
  tCommon: Float64Array
}

export function mountCompare(root: HTMLElement, ctx: AppCtx): View {
  const s = ctx.session
  const md = s.motion
  const U = md.repUnit
  const hasVideo = !!(s.file && s.info)
  root.innerHTML = `
    <section id="refInfo"><p class="note">お手本を準備中…</p></section>
    <section>
      <h2>同期再生</h2>
      <div class="row">
        <label>${U} <select id="rep"></select></label>
        <label>表示 <select id="mode"><option value="overlay">重ねる</option><option value="side">並べる</option></select></label>
        <label>速度 <select id="speed"><option>0.1</option><option>0.25</option><option selected>0.5</option><option>1</option></select></label>
        <button id="play">再生 / 停止</button>
        <button data-step="-1">◀ 1</button><button data-step="1">1 ▶</button>
        <span class="legend"><span style="color:${OWN}">━ 自分</span> <span class="refkey">┅ お手本の平均</span> <span style="color:#e0245e">◯ 差の大きい関節</span></span>
      </div>
      <input type="range" id="seek" class="seekbar" step="1" min="0">
      <div class="playback">
        <div id="stageHost" class="pane"></div>
        <canvas id="side" class="pane side"></canvas>
      </div>
      <div id="playInfo" class="mono"></div>
      <p class="note">${hasVideo ? '' : '動画が読み込まれていないので、骨格だけを表示します(「1. 動画登録」で同じ動画を選ぶと重ねて表示できます)。'}
      お手本は腰の中点を自分に合わせ、体幹長で拡大縮小しています。速度はスロー動画のファイル上の速さに対する倍率です。</p>
    </section>
    <section id="results"></section>
    <section>
      <h2>角度の時系列</h2>
      <p class="note">横軸は足着地を 0 とした時間(お手本の平均のキーフレームに合わせて伸び縮み)。灰色の帯はお手本 ${CONFIG.compare.nWidth} 名の平均 ± 標準偏差、点線はお手本 ${CONFIG.compare.nMean} 名の平均。太線が選んだ${U}、細線がほかの${U}。</p>
      <canvas id="g_front_knee_angle" class="graph"></canvas>
      <canvas id="g_trunk_tilt" class="graph"></canvas>
    </section>
    <section>
      <h2>記録(任意)</h2>
      <div class="row">
        <label>${md.ownSpeedLabel} <input id="speedKmh" type="number" min="0" max="200" step="0.1" size="6" value="${s.speedKmh ?? ''}"> km/h</label>
        <label>メモ <input id="memo" size="30" value="${esc(s.memo)}"></label>
      </div>
      <p class="note">入力しなくても比較はできます。端末に保存され、${md.ownSpeedLabel}はホーム画面の推移グラフに表示されます。${md.motion === 'batting' ? '(スイング速度はセンサーなどで測った値。お手本のバットスピードと同じ測り方とは限りません)' : ''}</p>
    </section>
  `
  $<HTMLInputElement>(root, '#speedKmh').addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value)
    s.speedKmh = (e.target as HTMLInputElement).value === '' || !(v > 0) ? null : v
    if (s.id) saveHead(s)
  })
  $<HTMLInputElement>(root, '#memo').addEventListener('change', (e) => {
    s.memo = (e.target as HTMLInputElement).value
    if (s.id) saveHead(s)
  })

  const side = $<HTMLCanvasElement>(root, '#side')
  if (hasVideo) $(root, '#stageHost').append(ctx.stage.root)
  else $(root, '#stageHost').hidden = true

  let sel: ReferenceSelection | null = null
  let aligned: Aligned[] = []
  let cur: Aligned | null = null
  let k = 0
  let highlight: number[] = []
  let timer = 0
  // 動画の再生。video.paused はブラウザの都合でも変わるので、利用者が再生中にしているかは playing で覚える
  const video = ctx.stage.video
  let playing = false
  let startedAt = 0
  let rewoundAt = 0
  /** 利用者の操作ではなく再生が止まった理由。次に操作するまで出しておく */
  let stopNote = ''

  // ---- 準備 ----
  async function prepare() {
    if (!ctx.profile) {
      $(root, '#refInfo').innerHTML = '<p class="err">身長・体重が登録されていません。「1. 動画登録」で登録してください。</p>'
      return
    }
    const withAnalysis = s.reps.filter((r) => r.analysis)
    if (!withAnalysis.length) {
      $(root, '#refInfo').innerHTML = `<p class="err">比較できる${U}がありません。「2. 解析・確認」で解析してください。</p>`
      return
    }
    try {
      sel = await selectReferences(ctx.profile.heightCm / 100, ctx.profile.massKg, s.motion, new Set(ctx.profile.excludedRefs))
    } catch (e) {
      $(root, '#refInfo').innerHTML = `<p class="err">${esc(e instanceof Error ? e.message : String(e))}</p>`
      return
    }
    aligned = []
    for (const r of withAnalysis) {
      try {
        aligned.push({ rep: r, tCommon: alignRep(r.analysis!.t, r.analysis!.index, sel.motion) })
      } catch {
        /* 時間合わせできない回(リリース・インパクトがないなど)は同期再生から外す */
      }
    }
    renderRefInfo()
    renderResults()
    const usable = new Set(usableReps(s))
    $(root, '#rep').innerHTML = aligned
      .map((a, i) => `<option value="${i}">${a.rep.no}${U}目${usable.has(a.rep) ? '' : `(${esc(repStatus(a.rep))})`}</option>`)
      .join('')
    if (aligned.length) void selectRep(Math.max(0, aligned.findIndex((a) => usable.has(a.rep))))
  }

  function renderRefInfo() {
    if (!sel || !ctx.profile) return
    const p = sel.population
    const near = sel.meanPlayers
    const far = near.length && near[0].distance > 1
    $(root, '#refInfo').innerHTML = `
      <h2>お手本</h2>
      <p>動作: ${esc(md.label)}(${handLabel(s.hand, md.motion)}${s.hand === 'L' ? '。右に反転して比べています' : ''})。あなた: 身長 ${fmt(ctx.profile.heightCm, 1)}cm・体重 ${fmt(ctx.profile.massKg, 1)}kg。お手本は体格の近い OBP の選手 ${near.length} 名の平均
      (幅は ${sel.widthPlayers.length} 名のばらつき)。</p>
      <div class="scroll"><table class="kv"><tr><th>選手</th><th>身長cm</th><th>体重kg</th><th>${md.speedLabel}km/h</th><th>レベル</th><th>距離</th></tr>
      ${near.map((r) => `<tr><td>${esc(r.entry.id)}</td><td>${fmt(r.entry.height_m * 100, 1)}</td><td>${fmt(r.entry.mass_kg, 1)}</td>
        <td>${fmt(r.entry.speed_mph * 1.609, 1)}</td><td>${esc(r.entry.level)}</td><td>${fmt(r.distance, 2)}</td></tr>`).join('')}</table></div>
      ${md.motion === 'batting' ? `<p class="note">お手本(OBP)は、マシンの球(約 105km/h)を実際に打ったときの動きです。素振りとは条件が違うので、差は目安として見てください。</p>` : ''}
      ${far ? `<p class="warn">OBP(${p.n} 人、身長 ${fmt(p.heightMin * 100, 0)}〜${fmt(p.heightMax * 100, 0)}cm、主に大学生)には体格の近い選手がいません(最も近い選手でも距離 ${fmt(near[0].distance, 2)})。差は目安として見てください。</p>` : ''}`
  }

  function renderResults() {
    if (!sel) return
    const usable = usableReps(s)
    const out: string[] = []
    const nRef = s.reps.filter((r) => r.analysis?.shake.reference).length
    out.push(`<h2>結果(比較に使った${U}: ${usable.length} / ${s.reps.length})</h2>`)
    if (nRef) out.push(`<p class="warn">揺れが大きい${U} ${nRef} ${md.repCounter}を「参考値」として平均から外しました(${md.motion === 'pitching' ? '足上げ' : '足着地'}の前に軸足が動いた。手持ち撮影の揺れのおそれ)。</p>`)
    if (!usable.length) {
      out.push(`<p class="err">比較に使える${U}がありません。</p>`)
      $(root, '#results').innerHTML = out.join('')
      return
    }
    const comps = compareFeatures(usable.map((r) => r.analysis!.features), sel.stats, sel.correlations, s.motion.features, s.motion.repCounter)
    const top = topItems(comps, CONFIG.compare.topN)
    highlight = [...new Set(top.flatMap((c) => c.def.joints))]
    const issues = comps.filter((c) => c.repeatIssue)
    const cc = CONFIG.compare

    out.push(`<h3>まず見るべき点</h3>`)
    const rankableDefs = comps.filter((c) => c.def.mode === 'numeric' && Math.abs(c.r) >= cc.minAbsR)
    if (!rankableDefs.length)
      out.push(`<p>なし(${md.speedLabel}との関係が |r| ${cc.minAbsR} 以上の指標がないため、順位づけしません)</p>
        <p class="note">OBP の${md.motion === 'batting' ? '打撃' : ''}データでは、どの指標も${md.speedLabel}との相関が弱く(|r| < ${cc.minAbsR})、「この差を直すと速くなりやすい」とは言えません。下の全指標の差と再現性を見てください。</p>`)
    else if (!top.length) out.push(`<p>なし(${md.speedLabel}と関係のある指標は、すべてお手本の幅の内側 = 差なし)</p>`)
    else {
      out.push('<ol class="top">' + top.map((c) => topCard(c)).join('') + '</ol>')
    }
    out.push(`<p class="note">順位は「${md.speedLabel}との関係の強さ |r| × お手本との差の大きさ |z|」(z = 差 ÷ お手本の幅)。|r| < ${cc.minAbsR} の指標と参考の指標は順位づけに使いません。
      相関は主に大学生の選手 ${sel.population.n} 人の集団での傾向で、因果関係を示すものではありません。
      また OBP は光学式マーカーの 3D 計測、このアプリはスマホ映像からの 2D 推定なので、角度に系統的なずれが出ることがあります。差は目安として見てください。</p>`)

    out.push(`<h3>再現性の課題</h3>`)
    out.push(issues.length
      ? `<p class="note">${U}ごとのばらつきが、お手本の幅の ${cc.repeatSdRatio} 倍を超える指標。お手本との差より先に、毎回同じように動けているかを見てください。</p><ul>` +
        issues.map((c) => `<li>${esc(c.def.label)}${c.def.mode === 'reference' ? '(参考)' : ''}: ばらつき ${fmtUnit(c.ownSd, c.def.unit)} / お手本の幅 ${fmtUnit(c.refSd, c.def.unit)} ${esc(c.def.unit)}</li>`).join('') + '</ul>'
      : `<p>なし${usable.length < 2 ? `(2${md.repCounter}以上で判定します)` : ''}</p>`)

    out.push(`<h3>全指標</h3><div class="scroll"><table class="kv list"><tr><th>指標</th><th>あなた(平均 ± ばらつき)</th><th>お手本(平均・幅)</th><th>z</th><th>${md.speedLabel}との相関 r</th><th>判定</th></tr>`)
    for (const c of comps) {
      const tags: string[] = []
      if (c.def.mode === 'reference') tags.push('参考')
      else if (!c.rankable) tags.push(`${md.speedLabel}との関係が弱い`)
      if (c.repeatIssue) tags.push('再現性')
      tags.push(...c.notes)
      const verdict = c.noDiff ? '差なし' : Number.isFinite(c.z) ? (c.z > 0 ? 'お手本より大きい' : 'お手本より小さい') : '—'
      out.push(`<tr class="${top.includes(c) ? 'hot' : ''}"><td>${esc(c.def.label)} <span class="note">${esc(c.def.unit)}</span></td>
        <td>${fmtUnit(c.ownMean, c.def.unit)} ± ${fmtUnit(c.ownSd, c.def.unit)}</td><td>${fmtUnit(c.refMean, c.def.unit)}・${fmtUnit(c.refSd, c.def.unit)}</td>
        <td>${signed(c.z)}</td><td>${signed(c.r)}</td><td>${verdict}${tags.length ? `<br><span class="note">${esc(tags.join('・'))}</span>` : ''}</td></tr>`)
    }
    out.push('</table></div>')
    if (comps.some((c) => c.def.label.includes('3D 推定')))
      out.push(`<p class="note">「3D 推定」の指標(骨盤・肩の開きと捻じれ)は、MediaPipe が1台のカメラの映像から推測した奥行きを使うため、正しさを確かめられていない参考値です。
        開きは真上から見た腰・肩の線の向きで、0° = ${esc(md.directionLabel)}と平行(閉じている)、正 = ${esc(md.directionLabel)}へ開いた向き。捻じれ = 骨盤の開き − 肩の開き。
        奥行きの推定には一定の向きの偏りがあり、同じ投球の動画を左右反転して解析すると、本来は同じになるはずの捻じれが約 50° 変わって符号も逆になりました。
        また開きは足着地の前後で速く変わり(投球では 0.07 秒で 40° 以上)、足着地の時刻が少しずれるだけで値が大きく変わります。このため、お手本との差(z・判定)は出しません。
        お手本は関節中心の線で同じ計算をしていますが、計測方式の違いで系統的にずれることがあります(OBP 自身の胸郭の向きで測った捻じれとも約 20° 違う)。
        同じ撮り方の自分の値どうしの比較に使ってください。右投げ(右打ち)と左投げ(左打ち)の動画どうしでは比べられません。</p>`)

    // 球ごとの値
    const feats = s.motion.features
    out.push(`<h3>${U}ごとの値</h3><div class="scroll"><table class="kv list"><tr><th>${U}</th><th>状態</th><th>揺れ</th>${feats.map((f) => `<th title="${esc(f.label)}">${esc(shortLabel(f.label))}</th>`).join('')}</tr>`)
    for (const r of s.reps) {
      const a = r.analysis
      out.push(`<tr class="${repStatus(r) ? 'muted' : ''}"><td>${r.no}</td><td>${esc(repStatus(r) || '使う')}${a && Object.keys(a.manual).length ? '<br><span class="note">手修正あり</span>' : ''}</td>
        <td>${a ? fmt(a.shake.move, 3) : '—'}</td>${feats.map((f) => `<td>${a ? fmtUnit(a.features[f.id], f.unit) : '—'}</td>`).join('')}</tr>`)
    }
    out.push('</table></div>')

    // 区間ごとの角度の差(参考)
    out.push(`<h3>区間ごとの角度の差(参考)</h3><p class="note">時間を合わせたあとの「自分 − お手本の平均」を区間で平均した値(度)。順位づけには使いません。</p>`)
    const rows: string[] = []
    for (const a of aligned.filter((x) => usable.includes(x.rep))) {
      const ph = phaseDifferences(a.tCommon, a.rep.analysis!.xy, sel.motion, s.motion)
      rows.push(`<tr><td>${a.rep.no}</td>${ph.map((p) => cc.phaseSeries.map((k) => `<td>${signed(p.diff[k], 1)}</td>`).join('')).join('')}</tr>`)
    }
    const seriesLabel = (k: string) => s.motion.series.find((x) => x.id === k)?.label ?? k
    out.push(`<div class="scroll"><table class="kv list"><tr><th rowspan="2">${U}</th>${s.motion.phases.map((p) => `<th colspan="${cc.phaseSeries.length}">${esc(p.label)}</th>`).join('')}</tr>
      <tr>${s.motion.phases.map(() => cc.phaseSeries.map((k) => `<th>${esc(seriesLabel(k))}</th>`).join('')).join('')}</tr>${rows.join('')}</table></div>`)
    $(root, '#results').innerHTML = out.join('')
  }

  function topCard(c: FeatureComparison): string {
    const trend = c.r > 0 ? '大きい' : '小さい'
    const mine = c.z > 0 ? '大きい' : '小さい'
    return `<li><strong>${esc(c.def.label)}</strong>: あなた ${fmtUnit(c.ownMean, c.def.unit)} / お手本 ${fmtUnit(c.refMean, c.def.unit)} ${esc(c.def.unit)}
      (z = ${signed(c.z)}、r = ${signed(c.r)})<br><span class="note">${md.speedLabel}の速い選手ほどこの値が${trend}傾向。あなたはお手本より${mine}。</span></li>`
  }

  // ---- 同期再生 ----
  async function selectRep(i: number) {
    stop()
    cur = aligned[i] ?? null
    $<HTMLSelectElement>(root, '#rep').value = String(i)
    if (!cur) return
    const n = cur.rep.pose.frame.length
    const seek = $<HTMLInputElement>(root, '#seek')
    seek.max = String(n - 1)
    // お手本の時間軸の始め(投球は足上げ最高点の 0.3 秒前、打撃は足着地の 0.5 秒前)から見せる
    const start = sel ? cur.tCommon.findIndex((t) => t >= sel!.motion.t[0]) : -1
    const fp = cur.rep.analysis!.index.foot_plant ?? 0
    await setK(start >= 0 ? start : Math.max(0, fp - Math.round(0.6 * cur.rep.pose.fpsReal)))
  }

  async function setK(newK: number) {
    if (!cur) return
    k = Math.max(0, Math.min(cur.rep.pose.frame.length - 1, newK))
    if (hasVideo) await ctx.showFrame(cur.rep.pose.frame[k])
    else draw()
  }

  function layout() {
    const mode = $<HTMLSelectElement>(root, '#mode').value
    const showSide = mode === 'side' || !hasVideo
    side.hidden = !showSide
    root.querySelector('.playback')!.classList.toggle('two', showSide && hasVideo)
    if (showSide) {
      // 狭い画面(スマホの縦持ち)では縦に並ぶ(style.css の max-width: 600px)ので、幅いっぱいに使う
      const pb = side.parentElement!
      const column = getComputedStyle(pb).flexDirection === 'column'
      const w = (pb.clientWidth || 600) / (hasVideo && !column ? 2 : 1) - (hasVideo && !column ? 8 : 0)
      const vh = hasVideo && !column ? ctx.stage.video.clientHeight : 0
      fitCanvas(side, Math.max(200, w), Math.max(240, vh || Math.min(w * 0.9, 420)))
    }
  }

  function draw() {
    if (!cur || !sel) return
    const a = cur.rep.analysis!
    const mm = sel.motion
    const tc = cur.tCommon[k]
    const mi = meanFrameAt(mm, tc)
    const inside = tc >= mm.t[0] && tc <= mm.t[mm.t.length - 1]
    const mode = $<HTMLSelectElement>(root, '#mode').value
    const dpr = window.devicePixelRatio || 1
    // 重ねる: 動画の上に、自分(平滑化した骨格)とお手本(腰の中点・体幹長で合わせる)
    if (hasVideo) {
      const ov = ctx.stage.overlay
      const c = ov.getContext('2d')!
      c.clearRect(0, 0, ov.width, ov.height)
      const sx = ov.width / ctx.stage.video.videoWidth
      const sy = ov.height / ctx.stage.video.videoHeight
      const lw = Math.max(2, Math.round(Math.min(ov.width, ov.height) / 220))
      drawPts(c, a.smoothPx, k, (x, y) => [x * sx, y * sy], { color: OWN, leftColor: OWN_LEFT, width: lw, highlight })
      if (mode === 'overlay' && inside) {
        const hm = hipMid(a.smoothPx)
        const hx = hm.x[k]
        const hy = hm.y[k]
        if (Number.isFinite(hx)) {
          drawPts(c, mm.xy, mi, (x, y) => [(hx + a.direction * x * a.scale) * sx, (hy + y * a.scale) * sy], { color: REF, width: lw, dashed: true })
        }
      }
    }
    // 並べる(動画がないときも): 正規化した座標で、自分とお手本を同じ大きさに
    if (!side.hidden) {
      const c = side.getContext('2d')!
      const W = side.width
      const H = side.height
      c.clearRect(0, 0, W, H)
      c.fillStyle = '#fff'
      c.fillRect(0, 0, W, H)
      const unit = H / 4.2 // 体幹長 1 つ分のピクセル(上は頭 −1.8、下は足 +2.2 くらい)
      const ox = W / 2
      const oy = H * 0.45
      const map = (x: number, y: number): [number, number] => [ox + x * unit, oy + y * unit]
      c.strokeStyle = '#eee'
      c.beginPath()
      c.moveTo(0, oy + 1.95 * unit)
      c.lineTo(W, oy + 1.95 * unit)
      c.stroke()
      if (inside) drawPts(c, mm.xy, mi, map, { color: REF_ON_WHITE, width: 2.5 * dpr, dashed: true })
      drawPts(c, a.xy, k, map, { color: OWN, leftColor: OWN_LEFT, width: 3 * dpr, highlight })
      c.fillStyle = '#777'
      c.font = `${11 * dpr}px system-ui, sans-serif`
      c.fillText(`→ ${md.directionLabel}`, 8 * dpr, 16 * dpr)
    }
    // 情報
    const t = a.t
    const fp = a.index.foot_plant!
    const ms = (t[k] - t[fp]) * 1000
    // 今の区間: 最初のキーフレームより前は準備、区間(動作の定義)の中はその名前、最後のキーフレームより後はフォロースルー
    const at = (e: string) => (a.index as Record<string, number | null>)[e] ?? null
    const first = at(a.keyEvents[0])
    const last = at(a.keyEvents[a.keyEvents.length - 1])
    const ph = md.phases.find((p) => at(p.from) !== null && at(p.to) !== null && k >= at(p.from)! && k <= at(p.to)!)
    const where = ph ? ph.label : first !== null && k < first ? '準備' : last !== null && k > last ? 'フォロースルー' : ''
    const here = a.keyEvents.filter((e) => a.index[e] === k).map((e) => md.keyframes.find((x) => x.id === e)?.label)
    $(root, '#playInfo').textContent = `${cur.rep.no}${U}目 #${cur.rep.pose.frame[k]}  足着地から ${signed(ms, 0)} ms(お手本の時間軸 ${signed(tc * 1000, 0)} ms)  ${where}` +
      (here.length ? `  【${here.join('・')}】` : '') + (inside ? '' : '  (お手本の範囲の外)') + stopNote
    $<HTMLInputElement>(root, '#seek').value = String(k)
    drawGraphs()
  }

  function drawGraphs() {
    if (!sel) return
    const mm = sel.motion
    const usable = new Set(usableReps(s))
    for (const key of CONFIG.compare.phaseSeries as SeriesName[]) {
      const canvas = root.querySelector<HTMLCanvasElement>(`#g_${key}`)
      if (!canvas) continue
      const w = canvas.parentElement!.clientWidth || 600
      if (canvas.width !== Math.round(w * (window.devicePixelRatio || 1))) fitCanvas(canvas, w, 180)
      const def = s.motion.series.find((x) => x.id === key)!
      const series = aligned
        .filter((x) => usable.has(x.rep) || x === cur)
        .map((x) => ({ t: x.tCommon, v: angleSeries(x.rep.analysis!.xy)[key], color: OWN, width: x === cur ? 2.5 : 1, alpha: x === cur ? 1 : 0.35 }))
      series.push({ t: mm.t, v: mm.curves[key], color: '#333', width: 1.5, alpha: 1, dashed: true } as (typeof series)[number])
      drawGraph(canvas, {
        title: def.label,
        unit: def.unit,
        band: { t: mm.t, mean: mm.bandMean[key], sd: mm.bandSd[key] },
        series,
        knots: s.motion.keyframes.map((kf, i) => ({ t: mm.knots[i], label: kf.label })),
        cursor: cur ? cur.tCommon[k] : undefined,
        tMin: mm.t[0],
        tMax: mm.t[mm.t.length - 1],
      })
    }
  }

  // 再生: 動画があれば動画を再生し、表示されたコマに合わせて描く。なければタイマーで進める
  function play() {
    if (!cur) return
    const speed = Number($<HTMLSelectElement>(root, '#speed').value)
    if (hasVideo) {
      if (playing) return stop()
      playing = true
      stopNote = ''
      if (k >= cur.rep.pose.frame.length - 1) ctx.seekFrame(cur.rep.range[0])
      video.playbackRate = speed
      startVideo()
    } else {
      if (timer) return stop()
      const fps = cur.rep.data.source.file_fps * speed
      let last = performance.now()
      let acc = 0
      const tick = (now: number) => {
        acc += ((now - last) / 1000) * fps
        last = now
        if (acc >= 1) {
          const n = Math.floor(acc)
          acc -= n
          k = (k + n) % cur!.rep.pose.frame.length
          draw()
        }
        timer = requestAnimationFrame(tick)
      }
      timer = requestAnimationFrame(tick)
    }
  }
  function startVideo() {
    startedAt = performance.now()
    video.play().catch((e: unknown) => {
      // 再生の開始待ちの間に止めた・シークしたときの AbortError は、止まった理由ではない
      if (playing && (e as DOMException)?.name !== 'AbortError') stopped(String(e))
    })
  }
  /** 1回分の範囲の始めに戻って、再生を続ける(一時停止を挟まない) */
  function rewind() {
    rewoundAt = performance.now()
    ctx.seekFrame(cur!.rep.range[0])
    // 動画の最後まで行くとブラウザが止めるので、そのときだけ再生し直す
    if (video.paused) startVideo()
  }
  function stopped(reason: string) {
    stop()
    stopNote = `  (再生が止められました: ${reason})`
    draw()
  }
  // 1回分の範囲が動画の最後のコマまであるとき(投げてすぐ録画を止めた動画)は、範囲を過ぎたコマが来ないのでここで戻る
  const onEnded = () => {
    if (playing && cur) rewind()
  }
  // 利用者が止めていないのに止まったとき(ブラウザの都合)は再生し直す。すぐまた止められるなら、あきらめて理由を出す
  const onPause = () => {
    if (!playing || !video.paused || video.ended || document.hidden) return
    if (performance.now() - startedAt > 1000) startVideo()
    else stopped('ブラウザによる一時停止')
  }
  const onVisible = () => {
    if (playing && !document.hidden && video.paused) startVideo()
  }
  video.addEventListener('ended', onEnded)
  video.addEventListener('pause', onPause)
  document.addEventListener('visibilitychange', onVisible)
  function stop() {
    playing = false
    stopNote = ''
    video.pause()
    if (timer) cancelAnimationFrame(timer)
    timer = 0
  }

  $<HTMLSelectElement>(root, '#rep').addEventListener('change', (e) => void selectRep(Number((e.target as HTMLSelectElement).value)))
  $<HTMLSelectElement>(root, '#mode').addEventListener('change', () => {
    layout()
    draw()
  })
  $(root, '#play').addEventListener('click', play)
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-step]')) b.addEventListener('click', () => {
    stop()
    void setK(k + Number(b.dataset.step))
  })
  $<HTMLInputElement>(root, '#seek').addEventListener('input', (e) => {
    stop()
    void setK(Number((e.target as HTMLInputElement).value))
  })
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'SELECT' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range'))) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      stop()
      void setK(k + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))
    } else if (e.key === ' ') {
      e.preventDefault()
      play()
    }
  }
  document.addEventListener('keydown', onKey)
  const ro = new ResizeObserver(() => {
    layout()
    draw()
  })
  ro.observe(root)

  layout()
  void prepare()

  return {
    onFrame(frame) {
      if (!cur) return
      const r = cur.rep
      // 再生中に1回分の範囲を過ぎたら、その始めに戻る(戻った直後に届く前のコマでは、もう一度戻らない)
      if (frame > r.range[1] || frame < r.range[0]) {
        if (playing && !video.seeking && performance.now() - rewoundAt > 500) rewind()
        return
      }
      k = frame - r.range[0]
      draw()
    },
    leave() {
      stop()
      video.removeEventListener('ended', onEnded)
      video.removeEventListener('pause', onPause)
      document.removeEventListener('visibilitychange', onVisible)
      ro.disconnect()
      document.removeEventListener('keydown', onKey)
    },
  }
}

/** 表の見出し用に短くした名前 */
function shortLabel(label: string): string {
  return label.replace('前足の', '').replace('投げ腕の', '').replace('(リリース − 足着地)', '').replace('、肩より下が正', '')
}
