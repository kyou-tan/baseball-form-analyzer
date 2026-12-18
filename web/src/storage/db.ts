// 端末内の保存(IndexedDB)。外部には送らない。
// 設計書の6ストアではなく、書き出し形式(*.analysis.json)に合わせた3ストアにした(decisions.md ステップ7)。
//   profile  : 身長・体重・除外したお手本(1件)
//   analyses : 解析の見出し(動画1本分)
//   reps     : 球ごとの2段目の推定結果と手修正。no = 0 は1段目の推定結果
// 比較結果は保存せず、開くたびに計算し直す。動画本体は保存しない。

import type { MotionKind } from '../analysis/keyframes'
import type { Hand } from '../analysis/poseData'
import type { Profile } from '../ui/profile'
import type { PoseExport } from '../pose/poseExport'
import type { SavedRep } from './analysisFile'

export interface AnalysisHead {
  id: string
  createdAt: string
  updatedAt: string
  /** 動画を撮った日時(動画ファイルの更新日時)。一覧と球速の推移に使う。動画をまだ選んでいない読み込みは null */
  recordedAt: string | null
  /** 動作の種類(打撃はステップ8から) */
  motion: MotionKind
  /** 投げる手・打席(ステップ9b。それより前に保存したものは無い = 右) */
  hand?: Hand
  videoFileName: string
  /** 動画のコマ数。動画を選び直したときに同じ動画かを確かめる */
  frameCount: number | null
  speedKmh: number | null
  memo: string
  /** 1段目の分割で決めた2段目の範囲。まだ球がないものが、途中で止まった分 */
  plan: Array<[number, number]>
  repCount: number
  /** 途中で止まって、まだ解析していない球の数 */
  pending: number
}

export interface RepRecord extends SavedRep {
  analysisId: string
  no: number
}

interface Stage1Record {
  analysisId: string
  no: 0
  pose: PoseExport
}

const DB_NAME = 'bfa'
const DB_VERSION = 1
const PROFILE_KEY = 'me'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('profile')
      db.createObjectStore('analyses', { keyPath: 'id' })
      db.createObjectStore('reps', { keyPath: ['analysisId', 'no'] })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  // 開けなかったときは次の呼び出しでやり直す
  dbPromise.catch(() => (dbPromise = null))
  return dbPromise
}

/** 1つのトランザクションで読み書きする。完了(保存が確定)してから、run が返した要求の結果を返す */
async function tx<T>(stores: string[], mode: IDBTransactionMode, run: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode)
    const req = run(t)
    t.oncomplete = () => resolve(req ? req.result : (undefined as T))
    t.onabort = () => reject(t.error ?? new Error('保存を中止しました'))
  })
}

/** ある解析の reps 全部(1段目を含む)。配列は数値より大きいキーなので [id, []] が上限になる */
const repsOf = (id: string) => IDBKeyRange.bound([id, 0], [id, []])

export const getProfile = () => tx<Profile | undefined>(['profile'], 'readonly', (t) => t.objectStore('profile').get(PROFILE_KEY))

export const putProfile = (p: Profile) => tx(['profile'], 'readwrite', (t) => void t.objectStore('profile').put(p, PROFILE_KEY))

export const listAnalyses = () => tx<AnalysisHead[]>(['analyses'], 'readonly', (t) => t.objectStore('analyses').getAll())

export const putHead = (head: AnalysisHead) => tx(['analyses'], 'readwrite', (t) => void t.objectStore('analyses').put(head))

export const putRep = (rec: RepRecord) => tx(['reps'], 'readwrite', (t) => void t.objectStore('reps').put(rec))

export const putStage1 = (analysisId: string, pose: PoseExport) =>
  tx(['reps'], 'readwrite', (t) => void t.objectStore('reps').put({ analysisId, no: 0, pose } satisfies Stage1Record))

export async function loadAnalysis(id: string): Promise<{ head: AnalysisHead; stage1: PoseExport | null; reps: RepRecord[] } | null> {
  const head = await tx<AnalysisHead | undefined>(['analyses'], 'readonly', (t) => t.objectStore('analyses').get(id))
  if (!head) return null
  const records = await tx<Array<RepRecord | Stage1Record>>(['reps'], 'readonly', (t) => t.objectStore('reps').getAll(repsOf(id)))
  const first = records.find((r): r is Stage1Record => r.no === 0)
  return { head, stage1: first?.pose ?? null, reps: records.filter((r): r is RepRecord => r.no !== 0) }
}

/** 球と1段目の結果を消す(最初から解析し直すとき) */
export const clearReps = (id: string) => tx(['reps'], 'readwrite', (t) => void t.objectStore('reps').delete(repsOf(id)))

export const deleteAnalysis = (id: string) =>
  tx(['analyses', 'reps'], 'readwrite', (t) => {
    t.objectStore('analyses').delete(id)
    t.objectStore('reps').delete(repsOf(id))
  })

/** ブラウザが容量不足でもデータを消さないように頼む(HTTPS か localhost でだけ使える) */
export function requestPersistentStorage(): void {
  void navigator.storage?.persist?.().catch(() => {})
}
