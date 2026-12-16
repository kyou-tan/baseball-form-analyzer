// お手本データ(OBP 由来、web/public/references/)の読み込みと、比較に使う形への組み立て。
// ファイルは GitHub Pages から配信する静的 JSON(Service Worker がまとめてキャッシュする)。

import {
  loadPlayer,
  meanMotion,
  rankByBody,
  referenceStats,
  type Correlations,
  type IndexEntry,
  type MeanMotion,
  type PlayerJson,
  type RankedPlayer,
  type RefStat,
} from './compare'
import { CONFIG } from './config'
import type { MotionDef } from './features'
import type { MotionKind } from './keyframes'

/** お手本データの置き場所(動作ごと) */
const base = (motion: MotionKind) => `${import.meta.env.BASE_URL}references/${motion}/`

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`お手本データを読めませんでした(${res.status}): ${url}`)
  return (await res.json()) as T
}

export interface ReferenceSet {
  index: IndexEntry[]
  correlations: Correlations
}

const cache = new Map<MotionKind, Promise<ReferenceSet>>()
const playerCache = new Map<string, Promise<PlayerJson>>()

export function loadReferenceSet(motion: MotionKind = 'pitching'): Promise<ReferenceSet> {
  let c = cache.get(motion)
  if (!c) {
    c = Promise.all([getJson<IndexEntry[]>(base(motion) + 'index.json'), getJson<Correlations>(base(motion) + 'correlations.json')]).then(
      ([index, correlations]) => ({ index, correlations }),
    )
    cache.set(motion, c)
    // 失敗したら残さない(次の呼び出しで読み直す)
    c.catch(() => cache.delete(motion))
  }
  return c
}

export function loadPlayerJson(id: string, motion: MotionKind = 'pitching'): Promise<PlayerJson> {
  const key = `${motion}/${id}`
  let p = playerCache.get(key)
  if (!p) {
    p = getJson<PlayerJson>(`${base(motion)}${id}.json`)
    playerCache.set(key, p)
    p.catch(() => playerCache.delete(key))
  }
  return p
}

/** 体格で選んだお手本(平均に使う上位 nMean 名と、幅に使う上位 nWidth 名) */
export interface ReferenceSelection {
  /** 体格の近い順(除外した選手を除く) */
  ranked: RankedPlayer[]
  /** 平均に使う選手 */
  meanPlayers: RankedPlayer[]
  /** 幅に使う選手 */
  widthPlayers: RankedPlayer[]
  stats: Record<string, RefStat>
  motion: MeanMotion
  correlations: Correlations
  /** OBP 全体の身長・体重の範囲(体格が近いと言えるかの目安を出すため) */
  population: { heightMin: number; heightMax: number; massMin: number; massMax: number; n: number; shorter: number; lighter: number }
}

/** 身長・体重からお手本を選び、平均と幅・平均骨格を作る。excluded の選手は候補から外す */
export async function selectReferences(heightM: number, massKg: number, motion: MotionDef, excluded: ReadonlySet<string> = new Set()): Promise<ReferenceSelection> {
  const { index, correlations } = await loadReferenceSet(motion.motion)
  const cc = CONFIG.compare
  // 標準偏差は OBP 全体で計算するため、除外は並べた後で行う
  const ranked = rankByBody(index, heightM, massKg).filter((p) => !excluded.has(p.entry.id))
  const meanPlayers = ranked.slice(0, cc.nMean)
  const widthPlayers = ranked.slice(0, cc.nWidth)
  const stats = referenceStats(ranked, cc.nMean, cc.nWidth, motion.features.map((f) => f.id))
  const players = await Promise.all(widthPlayers.map((p) => loadPlayerJson(p.entry.id, motion.motion).then((d) => loadPlayer(d, motion.motion))))
  const mm = meanMotion(players, cc.nMean, motion.motion)
  const hs = index.map((e) => e.height_m)
  const ws = index.map((e) => e.mass_kg)
  return {
    ranked,
    meanPlayers,
    widthPlayers,
    stats,
    motion: mm,
    correlations,
    population: {
      heightMin: Math.min(...hs),
      heightMax: Math.max(...hs),
      massMin: Math.min(...ws),
      massMax: Math.max(...ws),
      n: index.length,
      shorter: hs.filter((h) => h < heightM).length,
      lighter: ws.filter((w) => w < massKg).length,
    },
  }
}
