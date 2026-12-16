// 保存した解析の一覧まわりの計算(画面や IndexedDB に依存しない部分)。

import type { MotionKind } from '../analysis/keyframes'
import type { AnalysisHead } from './db'

/** 動作の種類(ステップ7までに保存した解析には motion がないので投球とみなす) */
export const motionOf = (h: AnalysisHead): MotionKind => h.motion ?? 'pitching'

/** 一覧と推移に使う日時。撮影日時が分からない(動画をまだ選んでいない読み込み)ときは作成日時 */
export const shotAt = (h: AnalysisHead): string => h.recordedAt ?? h.createdAt

/** まだ解析していない2段目の範囲(途中で止まった分) */
export function remainingRanges(plan: ReadonlyArray<[number, number]>, done: ReadonlyArray<{ range: [number, number] }>): Array<[number, number]> {
  return plan.filter((p) => !done.some((d) => d.range[0] === p[0] && d.range[1] === p[1]))
}

/** 同じ動画(ファイル名とコマ数が同じ)の保存済み解析のうち、最後に更新したもの */
export function findByVideo(heads: readonly AnalysisHead[], fileName: string, frameCount: number): AnalysisHead | null {
  const same = heads.filter((h) => h.videoFileName === fileName && (h.frameCount === null || h.frameCount === frameCount))
  return same.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
}

/** 同じ書き出しファイル(動画の名前と書き出した日時が同じ)から読み込んで保存した解析 */
export function findImported(heads: readonly AnalysisHead[], fileName: string, createdAt: string): AnalysisHead | null {
  return heads.find((h) => h.videoFileName === fileName && h.createdAt === createdAt) ?? null
}

/** その動作で速さ(球速・スイング速度)を入力した解析を、撮った日時の古い順に並べる */
export function speedTrend(heads: readonly AnalysisHead[], motion: MotionKind = 'pitching'): Array<{ date: string; speedKmh: number }> {
  return heads
    .filter((h) => h.speedKmh !== null && motionOf(h) === motion)
    .map((h) => ({ date: shotAt(h), speedKmh: h.speedKmh! }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** 端末の中で一意な ID(crypto.randomUUID は http の LAN 公開では使えないため) */
export const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
