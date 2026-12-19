// 自分とお手本(OBP)の比較(Python の formlab/compare.py と同じ計算)。
//
// 流れ:
//   1. 体格の近さ d = √( ((h − h0) / σh)² + ((w − w0) / σw)² )。近い順に上位 nMean 名を「平均」、上位 nWidth 名を「幅」に使う
//   2. お手本の値: 特徴量ごとに nMean 名の選手平均の平均を「お手本の平均」、nWidth 名の選手平均の標準偏差を「幅」にする
//   3. 自分の値: 球ごとの特徴量の平均とばらつき(標準偏差)
//   4. 標準化した差 z = (自分の平均 − お手本の平均) ÷ 幅。|z| ≤ noDiffZ なら「差なし」
//   5. 優先順位 = |球速との相関 r| × |z|。|r| < minAbsR の指標と「参考」の指標は順位づけに使わない
//   6. 自分の球ごとのばらつきが幅の repeatSdRatio 倍を超える指標は「再現性の課題」
//
// 動作の種類(投球・打撃)ごとにキーフレームが違う(投球: 足上げ最高点・足着地・リリース、打撃: 足着地・インパクト)。
// お手本の平均骨格: 5名の動きを、キーフレームの時刻を5名の平均にそろえるよう区間ごとに直線で伸び縮みさせ、
// 共通の時間軸(足着地 = 0 秒、120Hz)の上で点ごとに平均する。
// 自分の1球の時間合わせ: キーフレームを共通の時間軸のキーフレームに合わせ、その間を直線で伸び縮みさせる
// (DTW は検証で改善が確かめられず使わない。decisions.md 2026-12-16 ステップ5)。

import { LANDMARK_NAMES } from '../pose/poseExport'
import { angleSeries, type SeriesName } from './angles'
import { CONFIG } from './config'
import type { FeatureDef, MotionDef } from './features'
import type { MotionKind } from './keyframes'
import { emptyPts, hipMid, N_POINTS, type Pts } from './points'
import { keyEvents, type KeyEvent } from './rep'
import { arange, interp, nanMean, nanStats, nanStd } from './stats'

// ---------------------------------------------------------------------------
// お手本データの形(web/public/references/pitching/・batting/)
// ---------------------------------------------------------------------------
export interface IndexEntry {
  id: string
  obp_user: string
  height_m: number
  mass_kg: number
  age_yrs: number | null
  /** 投げ腕(投球) */
  throws?: 'R' | 'L'
  /** 打席(打撃) */
  bats?: 'R' | 'L'
  mirrored: boolean
  level: string
  /** 投球は球速、打撃はバットスピード(最大)の選手平均(mph) */
  speed_mph: number
  n_pitches?: number
  rep_pitch?: string
  n_swings?: number
  rep_swing?: string
  /** 特徴量の選手平均 */
  features: Record<string, number | null>
}

export type Correlations = Record<string, { r: number | null; n: number; ci95?: [number, number] }>

export interface PlayerJson {
  id: string
  fps: number
  speed_mph: number
  height_m: number
  mass_kg: number
  trunk_length_m: number
  /** 足着地に使うイベントの名前(投球は foot_plant、打撃は接地 foot_contact) */
  foot_plant_event?: string
  /** 打撃の events_ms.impact の出どころ(rule = アプリと同じ検出ルール、contact = OBP のコンタクト) */
  impact_event?: 'rule' | 'contact' | null
  events_ms: Record<string, number | null>
  frames: Array<{ t_ms: number; pts: Record<string, [number, number]> }>
}

// ---------------------------------------------------------------------------
// 1. 体格の近さ
// ---------------------------------------------------------------------------
export function bodyDistance(h: number, w: number, h0: number, w0: number, sdH: number, sdW: number): number {
  return Math.sqrt(((h0 - h) / sdH) ** 2 + ((w0 - w) / sdW) ** 2)
}

export interface RankedPlayer {
  entry: IndexEntry
  distance: number
}

/** 体格の近い順に並べる。標準偏差は OBP 全体(選手単位、不偏)。同じ距離なら id 順 */
export function rankByBody(index: IndexEntry[], heightM: number, massKg: number): RankedPlayer[] {
  const sdH = nanStd(index.map((e) => e.height_m), 1)
  const sdW = nanStd(index.map((e) => e.mass_kg), 1)
  return index
    .map((entry) => ({ entry, distance: bodyDistance(heightM, massKg, entry.height_m, entry.mass_kg, sdH, sdW) }))
    .sort((a, b) => a.distance - b.distance || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0))
}

// ---------------------------------------------------------------------------
// 2〜6. 特徴量の比較
// ---------------------------------------------------------------------------
export interface RefStat {
  mean: number
  sd: number
  nMean: number
  nWidth: number
}

export function referenceStats(ranked: RankedPlayer[], nMean: number, nWidth: number, keys: string[]): Record<string, RefStat> {
  const out: Record<string, RefStat> = {}
  for (const k of keys) {
    const m = nanStats(ranked.slice(0, nMean).map((p) => p.entry.features[k]), 0)
    const w = nanStats(ranked.slice(0, nWidth).map((p) => p.entry.features[k]), 1)
    out[k] = { mean: m.mean, sd: w.sd, nMean: m.n, nWidth: w.n }
  }
  return out
}

export interface FeatureComparison {
  def: FeatureDef
  /** 球ごとの値 */
  ownValues: number[]
  ownMean: number
  /** 球ごとの標準偏差(2球以上) */
  ownSd: number
  refMean: number
  refSd: number
  /** 標準化した差 */
  z: number
  /** 球速との相関(選手平均どうし) */
  r: number
  noDiff: boolean
  /** 順位づけに使う(数値比較で |r| ≥ minAbsR) */
  rankable: boolean
  /** |r| × |z|(順位づけに使わない指標は 0) */
  priority: number
  repeatIssue: boolean
  notes: string[]
}

/** 球ごとの特徴量とお手本を比べ、優先順位の高い順に並べる(同点は特徴量の定義の順) */
export function compareFeatures(
  repFeatures: Array<Record<string, number>>,
  ref: Record<string, RefStat>,
  correlations: Correlations,
  defs: FeatureDef[],
  /** 数を数えるときの助数詞(MotionDef.repCounter) */
  counter = '球',
): FeatureComparison[] {
  const cc = CONFIG.compare
  const out = defs.map((def, order) => {
    const k = def.id
    const vals = repFeatures.map((f) => (k in f ? f[k] : NaN))
    const own = nanStats(vals, 1)
    const rs = ref[k]
    // 3D の開き・捻じれ(ステップ9a・9b のレビュー)は、お手本との差を出さない
    const z = !def.noReferenceDiff && rs.sd && Number.isFinite(rs.sd) && rs.sd > 0 ? (own.mean - rs.mean) / rs.sd : NaN
    const rRaw = correlations[k]?.r
    const r = rRaw === null || rRaw === undefined ? NaN : rRaw
    const rankable = def.mode === 'numeric' && Number.isFinite(r) && Math.abs(r) >= cc.minAbsR && Number.isFinite(z)
    const notes: string[] = []
    if (own.n < vals.length) notes.push(`${vals.length - own.n}${counter}で測れない`)
    if (def.noReferenceDiff) notes.push('お手本との差は出さない(3D の奥行きの推定に偏りがある)')
    const repeatIssue = Number.isFinite(own.sd) && Number.isFinite(rs.sd) && own.sd > cc.repeatSdRatio * rs.sd
    const c: FeatureComparison = {
      def,
      ownValues: vals,
      ownMean: own.mean,
      ownSd: own.sd,
      refMean: rs.mean,
      refSd: rs.sd,
      z,
      r,
      noDiff: Number.isFinite(z) && Math.abs(z) <= cc.noDiffZ,
      rankable,
      priority: rankable ? Math.abs(r) * Math.abs(z) : 0,
      repeatIssue,
      notes,
    }
    return { order, c }
  })
  out.sort((a, b) => b.c.priority - a.c.priority || a.order - b.order)
  return out.map((o) => o.c)
}

/** 「まず見るべき点」: 順位づけに使う指標のうち、差なしでないものを優先順位の高い順に topN 個 */
export function topItems(comps: FeatureComparison[], topN: number): FeatureComparison[] {
  return comps.filter((c) => c.rankable && !c.noDiff).slice(0, topN)
}

// ---------------------------------------------------------------------------
// お手本の動き(選手 JSON)と平均骨格
// ---------------------------------------------------------------------------
export interface PlayerMotion {
  id: string
  /** 秒(記録の先頭から) */
  t: Float64Array
  /** 正規化(両腰の中点が原点、3D の体幹長で割る。投球方向 +x、y は下が正) */
  xy: Pts
  /** 秒 */
  events: Record<string, number | null>
  /** 時間合わせに使うキーフレーム(投球は足上げ最高点・足着地・リリース、打撃は足着地・インパクト) */
  keyEvents: readonly KeyEvent[]
}

/** キーフレームの時刻(keyEvents の順)。どれかがない、または順番が逆なら null */
export function keyTimes(p: PlayerMotion): number[] | null {
  const ts = p.keyEvents.map((k) => p.events[k])
  if (ts.some((v) => v === null || v === undefined)) return null
  const v = ts as number[]
  for (let i = 1; i < v.length; i++) if (!(v[i - 1] < v[i])) return null
  return v
}

const NAME_TO_INDEX = new Map<string, number>(LANDMARK_NAMES.map((n, i) => [n, i]))

/** 選手 JSON を読み、正規化する */
export function loadPlayer(data: PlayerJson, motion: MotionKind = 'pitching'): PlayerMotion {
  const n = data.frames.length
  const raw = emptyPts(n)
  const t = new Float64Array(n)
  data.frames.forEach((fr, i) => {
    t[i] = fr.t_ms / 1000
    for (const [name, [x, y]] of Object.entries(fr.pts)) {
      const j = NAME_TO_INDEX.get(name)
      if (j === undefined) continue
      raw.x[j][i] = x
      raw.y[j][i] = y
    }
  })
  const scale = data.trunk_length_m
  const h = hipMid(raw)
  const xy = emptyPts(n)
  for (let j = 0; j < N_POINTS; j++) {
    for (let i = 0; i < n; i++) {
      xy.x[j][i] = (raw.x[j][i] - h.x[i]) / scale
      xy.y[j][i] = (raw.y[j][i] - h.y[i]) / scale
    }
  }
  const events: Record<string, number | null> = {}
  for (const [k, v] of Object.entries(data.events_ms)) events[k] = v === null ? null : v / 1000
  // 足着地は foot_plant_event のイベント(打撃は接地。2026-12-17 ステップ8のレビュー: 以前は events_ms の
  // foot_plant(打撃では体重 100%)をそのまま使い、特徴量の足着地と食い違っていた)。Python の load_player と同じ
  const fpEvent = data.foot_plant_event ?? 'foot_plant'
  if (fpEvent !== 'foot_plant') events.foot_plant = events[fpEvent] ?? null
  return { id: data.id, t, xy, events, keyEvents: keyEvents(motion) }
}

/**
 * 時刻 t を、キーフレームの時刻 src → dst を直線でつないだ写像で移す(Python の dtw.piecewise_time)。
 * 最初のキーフレームより前・最後より後は傾き 1 でずらす
 */
export function piecewiseTime(t: ArrayLike<number>, src: number[], dst: number[]): Float64Array {
  if (src.length !== dst.length || src.length === 0) throw new Error('キーフレームの数が合いません')
  for (let i = 1; i < src.length; i++) {
    if (!(src[i] > src[i - 1]) || !(dst[i] > dst[i - 1])) throw new Error('キーフレームの時刻が昇順になっていません')
  }
  const out = new Float64Array(t.length)
  const last = src.length - 1
  for (let i = 0; i < t.length; i++) {
    const v = t[i]
    if (v < src[0]) out[i] = v - src[0] + dst[0]
    else if (v > src[last]) out[i] = v - src[last] + dst[last]
    else out[i] = src.length > 1 ? interp(v, src, dst) : v - src[0] + dst[0]
  }
  return out
}

export interface MeanMotion {
  /** 共通の時間軸(秒、足着地 = 0) */
  t: Float64Array
  /** キーフレーム(keyEvents の順)の時刻(共通の時間軸) */
  knots: number[]
  keyEvents: readonly KeyEvent[]
  /** 上位 nMean 名の平均骨格 */
  xy: Pts
  /** 平均に入った人数(各コマ) */
  count: Int32Array
  /** 角度の系列(上位 nMean 名の平均) */
  curves: Record<SeriesName, Float64Array>
  /** 角度の系列の平均・標準偏差(上位 nWidth 名。グラフの幅) */
  bandMean: Record<SeriesName, Float64Array>
  bandSd: Record<SeriesName, Float64Array>
  ids: string[]
}

/** キーフレームの時刻(足着地からの差)の選手平均 */
export function commonKnots(players: PlayerMotion[]): number[] {
  const rel = players
    .map((p) => ({ k: keyTimes(p), fp: p.keyEvents.indexOf('foot_plant') }))
    .filter((x): x is { k: number[]; fp: number } => x.k !== null)
    .map(({ k, fp }) => k.map((v) => v - k[fp]))
  if (rel.length === 0) throw new Error('キーフレームのそろった選手がいません')
  return rel[0].map((_, c) => rel.reduce((s, r) => s + r[c], 0) / rel.length)
}

/** 選手の動きを共通の時間軸 grid に写す(範囲の外は NaN。欠けのある点は写さない) */
const TIME_EPS = 1e-9 // 時間の比較の余裕(秒)

export function resampleToCommon(p: PlayerMotion, knots: number[], grid: Float64Array): Pts {
  const tc = piecewiseTime(p.t, keyTimes(p)!, knots)
  const out = emptyPts(grid.length)
  // 端の一致は浮動小数の誤差で揺れる(numpy の arange と作り方が違う)ので、1e-9 秒の余裕をとる(Python と同じ)
  const t0 = tc[0] - TIME_EPS
  const t1 = tc[tc.length - 1] + TIME_EPS
  for (let j = 0; j < N_POINTS; j++) {
    for (const [src, dst] of [[p.xy.x[j], out.x[j]], [p.xy.y[j], out.y[j]]] as const) {
      if (!src.every(Number.isFinite)) continue
      for (let g = 0; g < grid.length; g++) if (grid[g] >= t0 && grid[g] <= t1) dst[g] = interp(grid[g], tc, src)
    }
  }
  return out
}

const SERIES: SeriesName[] = ['front_knee_angle', 'trunk_tilt', 'elbow_angle', 'elbow_height']

/** playersWidth(体格の近い順、nWidth 名)から、平均骨格と角度の幅を作る */
export function meanMotion(playersWidth: PlayerMotion[], nMean: number, motion: MotionKind = 'pitching'): MeanMotion {
  const cc = CONFIG.compare
  const tl = cc.timeline[motion]
  const usable = playersWidth.filter((p) => keyTimes(p) !== null)
  const top = usable.slice(0, nMean)
  const knots = commonKnots(top)
  const dt = cc.gridDt
  const grid = arange(knots[0] - tl.beforeSec, knots[knots.length - 1] + tl.afterSec + dt / 2, dt)
  const g = grid.length
  const each = usable.map((p) => resampleToCommon(p, knots, grid))
  const topEach = each.slice(0, nMean)

  const xy = emptyPts(g)
  const count = new Int32Array(g)
  for (let i = 0; i < g; i++) {
    for (let j = 0; j < N_POINTS; j++) {
      xy.x[j][i] = nanMean(topEach.map((e) => e.x[j][i]))
      xy.y[j][i] = nanMean(topEach.map((e) => e.y[j][i]))
    }
    count[i] = topEach.filter((e) => e.x.some((a) => Number.isFinite(a[i]))).length
  }
  const series = each.map(angleSeries)
  const mk = () => ({}) as Record<SeriesName, Float64Array>
  const curves = mk()
  const bandMean = mk()
  const bandSd = mk()
  for (const k of SERIES) {
    curves[k] = new Float64Array(g)
    bandMean[k] = new Float64Array(g)
    bandSd[k] = new Float64Array(g)
    for (let i = 0; i < g; i++) {
      const all = series.map((s) => s[k][i])
      curves[k][i] = nanMean(all.slice(0, nMean))
      bandMean[k][i] = nanMean(all)
      bandSd[k][i] = nanStd(all, 1)
    }
  }
  return { t: grid, knots, keyEvents: keyEvents(motion), xy, count, curves, bandMean, bandSd, ids: usable.map((p) => p.id) }
}

// ---------------------------------------------------------------------------
// 自分の1球とお手本の時間合わせ(キーフレームだけ)
// ---------------------------------------------------------------------------
/** 自分の各コマの、共通の時間軸での時刻(t: 実時間 秒、index: キーフレーム → 添字) */
export function alignRep(t: ArrayLike<number>, index: Record<KeyEvent, number | null>, mean: MeanMotion): Float64Array {
  const names = mean.keyEvents.filter((k) => index[k] !== null && index[k] !== undefined)
  if (!names.includes('foot_plant') || names.length < 2) throw new Error('時間合わせには足着地ともう1つのキーフレームが必要です')
  const src = names.map((k) => t[index[k]!])
  const dst = names.map((k) => mean.knots[mean.keyEvents.indexOf(k)])
  return piecewiseTime(t, src, dst)
}

/** 共通の時間軸の時刻 → お手本の平均骨格のコマ(範囲の外は端) */
export function meanFrameAt(mean: MeanMotion, tc: number): number {
  const i = Math.round((tc - mean.t[0]) / CONFIG.compare.gridDt)
  return Math.max(0, Math.min(mean.t.length - 1, i))
}

/** 区間ごとの角度の差(自分 − お手本の平均、時間合わせ後の平均) */
export function phaseDifferences(tCommon: Float64Array, xy: Pts, mean: MeanMotion, motion: MotionDef): Array<{ id: string; label: string; diff: Record<string, number> }> {
  const own = angleSeries(xy)
  return motion.phases.map((ph) => {
    const t0 = mean.knots[mean.keyEvents.indexOf(ph.from as KeyEvent)]
    const t1 = mean.knots[mean.keyEvents.indexOf(ph.to as KeyEvent)]
    const diff: Record<string, number> = {}
    for (const k of CONFIG.compare.phaseSeries) {
      const d: number[] = []
      for (let i = 0; i < tCommon.length; i++) {
        if (tCommon[i] >= t0 && tCommon[i] <= t1) d.push(own[k][i] - interp(tCommon[i], mean.t, mean.curves[k]))
      }
      diff[k] = nanMean(d)
    }
    return { id: ph.id, label: ph.label, diff }
  })
}
