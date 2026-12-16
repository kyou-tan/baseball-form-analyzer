// 1本の動画の解析の状態(画面どうしで共有する)。保存は *.analysis.json の書き出し(IndexedDB はステップ7)。

import { PITCHING, type MotionDef } from '../analysis/features'
import { parsePose, type PoseData } from '../analysis/poseData'
import { analyzeRep, type KeyFrameNumbers, type RepAnalysis } from '../analysis/rep'
import type { Segment } from '../analysis/segment'
import type { PoseExport } from '../pose/poseExport'
import { ANALYSIS_FORMAT, ANALYSIS_VERSION, type AnalysisFile } from '../storage/analysisFile'
import type { Mp4Info } from '../video/mp4'

export interface RepState {
  /** 1 始まりの番号(並べ替えても変えない) */
  no: number
  range: [number, number]
  source: 'auto' | 'manual'
  data: PoseExport
  pose: PoseData
  overrides: Partial<KeyFrameNumbers>
  excluded: boolean
  analysis: RepAnalysis | null
  error: string | null
  /** 2段目の推定にかかった時間(ms。読み込んだ球は null) */
  elapsedMs: number | null
}

export interface Session {
  motion: MotionDef
  fileName: string
  file: File | null
  videoUrl: string | null
  info: Mp4Info | null
  stage1: PoseExport | null
  segments: Segment[]
  reps: RepState[]
  speedKmh: number | null
  memo: string
  /** 1段目の推定にかかった時間(ms) */
  stage1Ms: number | null
}

export function newSession(): Session {
  return { motion: PITCHING, fileName: '', file: null, videoUrl: null, info: null, stage1: null, segments: [], reps: [], speedKmh: null, memo: '', stage1Ms: null }
}

/** 球を解析し直す(キーフレームを手で直したとき)。失敗したら error に理由を入れる */
export function reanalyze(rep: RepState): void {
  try {
    rep.analysis = analyzeRep(rep.pose, 'pitching', rep.overrides)
    rep.error = null
  } catch (e) {
    rep.analysis = null
    rep.error = e instanceof Error ? e.message : String(e)
  }
}

export function makeRep(no: number, data: PoseExport, source: 'auto' | 'manual', elapsedMs: number | null, overrides: Partial<KeyFrameNumbers> = {}, excluded = false): RepState {
  const rep: RepState = {
    no,
    range: [data.range.first_frame, data.range.last_frame],
    source,
    data,
    pose: parsePose(data),
    overrides,
    excluded,
    analysis: null,
    error: null,
    elapsedMs,
  }
  reanalyze(rep)
  return rep
}

/** 平均に入れる球(解析できた・除外していない・揺れが大きくない) */
export const usableReps = (s: Session): RepState[] => s.reps.filter((r) => r.analysis && !r.excluded && !r.analysis.shake.reference)

/** この球を平均に入れない理由('' なら入れる) */
export function repStatus(r: RepState): string {
  if (!r.analysis) return '解析できない'
  if (r.excluded) return '除外'
  if (r.analysis.shake.reference) return '参考値(揺れが大きい)'
  return ''
}

export function toAnalysisFile(s: Session): AnalysisFile {
  return {
    format: ANALYSIS_FORMAT,
    version: ANALYSIS_VERSION,
    created_at: new Date().toISOString(),
    motion: 'pitching',
    video_file_name: s.fileName,
    speed_kmh: s.speedKmh,
    memo: s.memo,
    stage1: s.stage1,
    reps: s.reps.map((r) => ({ range: r.range, source: r.source, pose: r.data, overrides: r.overrides, excluded: r.excluded })),
  }
}

/** 書き出したファイルから球を戻す(動画は別に選び直す) */
export function applyAnalysisFile(s: Session, f: AnalysisFile): void {
  s.fileName = f.video_file_name
  s.speedKmh = f.speed_kmh
  s.memo = f.memo ?? ''
  s.stage1 = f.stage1
  s.segments = []
  s.stage1Ms = null
  s.reps = f.reps.map((r, i) => makeRep(i + 1, r.pose, r.source, null, r.overrides ?? {}, r.excluded ?? false))
}

/** 書き出し済みの *.pose.json(1段目 *.s12 と 2段目の範囲ごと)から球を作る(開発・検証用) */
export function applyPoseFiles(s: Session, files: PoseExport[]): void {
  const stage2 = files.filter((d) => (d.frame_step ?? 1) === 1).sort((a, b) => a.range.first_frame - b.range.first_frame)
  s.stage1 = files.find((d) => (d.frame_step ?? 1) > 1) ?? null
  s.fileName = (stage2[0] ?? s.stage1)?.source.file_name ?? ''
  s.segments = []
  s.stage1Ms = null
  s.reps = stage2.map((d, i) => makeRep(i + 1, d, 'auto', null))
}
