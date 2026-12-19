// 1本の動画の解析の状態(画面どうしで共有する)。端末への保存は IndexedDB(storage/db.ts)、
// ファイルへの書き出しは *.analysis.json。

import { getMotion, PITCHING, type MotionDef } from '../analysis/features'
import type { MotionKind } from '../analysis/keyframes'
import { isHand, parseStage2, type Hand, type PoseData } from '../analysis/poseData'
import { analyzeRep, type KeyFrameNumbers, type RepAnalysis } from '../analysis/rep'
import type { Segment } from '../analysis/segment'
import type { PoseExport } from '../pose/poseExport'
import { ANALYSIS_FORMAT, ANALYSIS_VERSION, type AnalysisFile } from '../storage/analysisFile'
import type { Mp4Info } from '../video/mp4'
import { clearReps, loadAnalysis, putHead, putRep, putStage1, requestPersistentStorage, type AnalysisHead } from '../storage/db'
import { newId, remainingRanges } from '../storage/history'
import { persist } from './common'

export interface RepState {
  motion: MotionKind
  /** 左投げ・左打ちなら 'L'(pose は右にそろえたもの) */
  hand: Hand
  /** 1 始まりの番号(並べ替えても変えない) */
  no: number
  range: [number, number]
  source: 'auto' | 'manual'
  data: PoseExport
  /** data を解析用の配列にして(間引いたコマは補って)、右投げ・右打ちの形にそろえたもの */
  pose: PoseData
  overrides: Partial<KeyFrameNumbers>
  excluded: boolean
  analysis: RepAnalysis | null
  error: string | null
  /** 2段目の推定にかかった時間(ms。読み込んだ球は null) */
  elapsedMs: number | null
}

export interface Session {
  /** 端末に保存した解析の ID(まだ保存していなければ null) */
  id: string | null
  createdAt: string | null
  /** 動画を撮った日時(動画ファイルの更新日時) */
  recordedAt: string | null
  frameCount: number | null
  /** 1段目の分割で決めた2段目の範囲 */
  plan: Array<[number, number]>
  motion: MotionDef
  /** 投げる手(投球)・打席(打撃)。左なら解析の前に右にそろえる(ステップ9b) */
  hand: Hand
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
  return { id: null, createdAt: null, recordedAt: null, frameCount: null, plan: [], motion: PITCHING, hand: 'R', fileName: '', file: null, videoUrl: null, info: null, stage1: null, segments: [], reps: [], speedKmh: null, memo: '', stage1Ms: null }
}

/** 球を解析し直す(キーフレームを手で直したとき)。失敗したら error に理由を入れる */
export function reanalyze(rep: RepState): void {
  try {
    rep.analysis = analyzeRep(rep.pose, rep.motion, rep.overrides)
    rep.error = null
  } catch (e) {
    rep.analysis = null
    rep.error = e instanceof Error ? e.message : String(e)
  }
}

export function makeRep(motion: MotionKind, hand: Hand, no: number, data: PoseExport, source: 'auto' | 'manual', elapsedMs: number | null, overrides: Partial<KeyFrameNumbers> = {}, excluded = false): RepState {
  const rep: RepState = {
    motion,
    hand,
    no,
    range: [data.range.first_frame, data.range.last_frame],
    source,
    data,
    pose: parseStage2(data, hand),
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
    motion: s.motion.motion,
    hand: s.hand,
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
  s.motion = getMotion(f.motion ?? 'pitching')
  // ステップ9b より前のファイルには無い(右として読む)
  s.hand = isHand(f.hand) ? f.hand : 'R'
  s.speedKmh = f.speed_kmh
  s.memo = f.memo ?? ''
  s.stage1 = f.stage1
  // 別の解析として保存する。1段目は動画全体を範囲にしているので、コマ数が分かる
  s.id = null
  s.createdAt = f.created_at ?? null
  // 撮影日時はファイルにないので、動画を選んだときに決める
  s.recordedAt = null
  s.frameCount = f.stage1 ? f.stage1.range.last_frame + 1 : null
  s.plan = []
  s.segments = []
  s.stage1Ms = null
  s.reps = f.reps.map((r, i) => makeRep(s.motion.motion, s.hand, i + 1, r.pose, r.source, null, r.overrides ?? {}, r.excluded ?? false))
}

/** 書き出し済みの *.pose.json(1段目 *.s12 と 2段目の範囲ごと)から球を作る(開発・検証用。動作の種類・左右は今選んでいるもの) */
export function applyPoseFiles(s: Session, files: PoseExport[]): void {
  // 1段目は、動画全体を間引いて推定したもの。2段目も間引くことがある(2026-12-19)ので、範囲で見分ける
  const isStage1 = (d: PoseExport) => (d.frame_step ?? 1) > 1 && d.range.first_frame === 0 && d.range.last_frame === d.source.frame_count - 1
  const stage2 = files.filter((d) => !isStage1(d)).sort((a, b) => a.range.first_frame - b.range.first_frame)
  s.stage1 = files.find(isStage1) ?? null
  s.id = null
  s.createdAt = null
  s.recordedAt = null
  s.frameCount = s.stage1 ? s.stage1.range.last_frame + 1 : null
  s.plan = []
  s.fileName = (stage2[0] ?? s.stage1)?.source.file_name ?? ''
  s.segments = []
  s.stage1Ms = null
  s.reps = stage2.map((d, i) => makeRep(s.motion.motion, s.hand, i + 1, d, 'auto', null))
}

// ---- 端末への保存 ----

function headOf(s: Session): AnalysisHead {
  const now = new Date().toISOString()
  return {
    id: s.id!,
    createdAt: s.createdAt ?? now,
    updatedAt: now,
    recordedAt: s.recordedAt,
    motion: s.motion.motion,
    hand: s.hand,
    videoFileName: s.fileName,
    frameCount: s.frameCount,
    speedKmh: s.speedKmh,
    memo: s.memo,
    plan: s.plan,
    repCount: s.reps.length,
    pending: remainingRanges(s.plan, s.reps).length,
  }
}

/** 見出し(球速・メモ・解析の範囲)を保存する。ID がなければ作る */
export function saveHead(s: Session): void {
  if (!s.id) {
    s.id = newId()
    s.createdAt ??= new Date().toISOString()
    requestPersistentStorage()
  }
  persist(putHead(headOf(s)))
}

export function saveRep(s: Session, r: RepState): void {
  if (!s.id) return
  persist(putRep({ analysisId: s.id, no: r.no, range: r.range, source: r.source, pose: r.data, overrides: r.overrides, excluded: r.excluded }))
  saveHead(s)
}

/** 1段目が終わったとき: 前の結果があれば消して、見出しと1段目を保存する */
export function saveStage1(s: Session): void {
  const old = s.id
  if (old) persist(clearReps(old))
  saveHead(s)
  if (s.stage1) persist(putStage1(s.id!, s.stage1))
}

/** 読み込んだ解析(書き出しファイルから)をまるごと保存する */
export function saveAll(s: Session): void {
  saveHead(s)
  if (s.stage1) persist(putStage1(s.id!, s.stage1))
  for (const r of s.reps) saveRep(s, r)
}

/** 端末に保存した解析を開く。動画は別に選び直す */
export async function openSaved(s: Session, id: string): Promise<void> {
  const saved = await loadAnalysis(id)
  if (!saved) throw new Error('保存した解析が見つかりません')
  const h = saved.head
  Object.assign(s, {
    id: h.id,
    createdAt: h.createdAt,
    recordedAt: h.recordedAt,
    frameCount: h.frameCount,
    plan: h.plan,
    motion: getMotion(h.motion ?? 'pitching'),
    hand: isHand(h.hand) ? h.hand : 'R',
    fileName: h.videoFileName,
    speedKmh: h.speedKmh,
    memo: h.memo,
    stage1: saved.stage1,
    segments: [],
    stage1Ms: null,
  } satisfies Partial<Session>)
  s.reps = saved.reps
    .sort((a, b) => a.range[0] - b.range[0])
    .map((r) => makeRep(s.motion.motion, s.hand, r.no, r.pose, r.source, null, r.overrides, r.excluded))
}
