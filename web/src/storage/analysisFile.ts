// 解析結果の書き出し・読み込み(*.analysis.json)。IndexedDB への保存はステップ7。
// 中身は 2段目の推定結果(1球ずつの PoseExport)と、手で直したキーフレーム・除外した球・球速。
// 身長・体重は入れない(端末の中にだけ置く)。ファイル名は .gitignore の *.analysis.json に当たる名前にする。

import type { MotionKind } from '../analysis/keyframes'
import type { Hand } from '../analysis/poseData'
import type { KeyFrameNumbers } from '../analysis/rep'
import type { PoseExport } from '../pose/poseExport'

export const ANALYSIS_FORMAT = 'baseball-form-analyzer/analysis'
export const ANALYSIS_VERSION = 1

export interface SavedRep {
  /** 2段目の範囲(コマ番号、両端を含む) */
  range: [number, number]
  /** 自動で分割したか、手で範囲を足したか */
  source: 'auto' | 'manual'
  pose: PoseExport
  /** 手で直したキーフレーム(直していないものは入れない) */
  overrides: Partial<KeyFrameNumbers>
  excluded: boolean
}

export interface AnalysisFile {
  format: typeof ANALYSIS_FORMAT
  version: typeof ANALYSIS_VERSION
  created_at: string
  /** 動作の種類(打撃はステップ8から) */
  motion: MotionKind
  /** 投げる手・打席(ステップ9b。それより前のファイルには無い = 右) */
  hand?: Hand
  video_file_name: string
  /** 球速(km/h、任意) */
  speed_kmh: number | null
  memo: string
  /** 1段目の推定結果(分割をやり直すとき用) */
  stage1: PoseExport | null
  reps: SavedRep[]
}

export function analysisFileName(videoName: string): string {
  const base = videoName.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '_') || 'video'
  return `${base}.analysis.json`
}

export function parseAnalysisFile(data: unknown): AnalysisFile {
  const d = data as Partial<AnalysisFile>
  if (d?.format !== ANALYSIS_FORMAT) throw new Error(`解析結果のファイルではありません(format: ${String(d?.format)})`)
  if (d.version !== ANALYSIS_VERSION) throw new Error(`対応していない版です: ${String(d.version)}`)
  if (!Array.isArray(d.reps)) throw new Error('球の一覧がありません')
  if (d.motion !== 'pitching' && d.motion !== 'batting') throw new Error(`動作の種類が不明です: ${String(d.motion)}`)
  if (d.hand !== undefined && d.hand !== 'R' && d.hand !== 'L') throw new Error(`投げる手・打席が不明です: ${String(d.hand)}`)
  return d as AnalysisFile
}
