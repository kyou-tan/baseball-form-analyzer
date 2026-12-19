// TS への移植が Python(prep/formlab)と同じ結果になるかの突き合わせ(ステップ6)。
// 期待値は prep/export_crosscheck.py が exports/crosscheck/expected.json に書き出す(個人の動作データなのでコミットしない)。
// exports/ にファイルがない環境(GitHub など)では、このテストは飛ばす。

import { describe, expect, it } from 'vitest'
import type { PoseExport } from '../pose/poseExport'
import { angleSeries } from './angles'
import {
  alignRep,
  compareFeatures,
  loadPlayer,
  meanMotion,
  phaseDifferences,
  rankByBody,
  referenceStats,
  topItems,
  type Correlations,
  type IndexEntry,
  type PlayerJson,
} from './compare'
import { CONFIG } from './config'
import { BATTING, PITCHING, type MotionDef } from './features'
import { detectKeyframes, type MotionKind } from './keyframes'
import { L_KNEE, R_WRIST } from './points'
import { parsePose, parseStage2 } from './poseData'
import { analyzeRep, stage2Search, type RepAnalysis } from './rep'
import { segmentPose, stage2Range } from './segment'
import { cleanPoints } from './smoothing'
import { parseAnalysisFile } from '../storage/analysisFile'
import { applyAnalysisFile, makeRep, newSession, toAnalysisFile, usableReps } from '../ui/session'

/* eslint-disable @typescript-eslint/no-explicit-any */
const expectedFiles = import.meta.glob('../../../exports/crosscheck/expected.json', { eager: true, import: 'default' })
const poseFiles = import.meta.glob(['../../../exports/*.lite.s12.pose.json', '../../../exports/*.heavy.f*.pose.json', '../../../exports/*.heavy.s2.f*.pose.json'], {
  eager: true,
  import: 'default',
})
const refFiles = import.meta.glob('../../public/references/{pitching,batting}/*.json', { eager: true, import: 'default' })
const expected: any = Object.values(expectedFiles)[0]
const byName = (name: string): PoseExport => {
  const k = Object.keys(poseFiles).find((p) => p.endsWith('/' + name))
  if (!k) throw new Error(`見つかりません: ${name}`)
  return poseFiles[k] as PoseExport
}
const refFile = (motion: MotionKind, name: string) => refFiles[Object.keys(refFiles).find((p) => p.endsWith(`/${motion}/${name}`))!]

/** null(Python の NaN)と NaN を同じとみなして、差が tol 以内か */
function close(actual: number | null, exp: number | null, tol: number, what: string) {
  const a = actual === null || Number.isNaN(actual) ? null : actual
  if (exp === null || a === null) {
    expect(a, what).toBe(exp)
    return
  }
  expect(Math.abs(a - exp), `${what}: TS ${a} / Python ${exp}`).toBeLessThanOrEqual(tol)
}
function closeArray(actual: ArrayLike<number>, exp: Array<number | null>, tol: number, what: string) {
  expect(actual.length, `${what} の長さ`).toBe(exp.length)
  let worst = 0
  let worstAt = -1
  for (let i = 0; i < exp.length; i++) {
    const a = Number.isNaN(actual[i]) ? null : actual[i]
    const e = exp[i]
    if (a === null || e === null) {
      expect(a, `${what}[${i}]`).toBe(e)
      continue
    }
    const d = Math.abs(a - e)
    if (d > worst) {
      worst = d
      worstAt = i
    }
  }
  expect(worst, `${what}: 差の最大 ${worst}([${worstAt}])`).toBeLessThanOrEqual(tol)
}

/** 1回分の解析(特徴量・キーフレーム)を Python と比べ、解析結果を返す */
function checkReps(motion: MotionKind): RepAnalysis[] {
  const reps: RepAnalysis[] = []
  for (const [name, exp] of Object.entries<any>(expected.stage2)) {
    if (exp.motion !== motion) continue
    const r = analyzeRep(parsePose(byName(name)), motion)
    reps.push(r)
    close(r.scale, exp.rep.scale, 1e-6, `${name} スケール`)
    expect(r.direction).toBe(exp.rep.direction)
    // Python はその動作のキーフレームだけを持つ
    expect(Object.fromEntries(Object.keys(exp.rep.index).map((k) => [k, (r.index as any)[k]]))).toEqual(exp.rep.index)
    for (const [k, v] of Object.entries<number | null>(exp.rep.features)) close(r.features[k], v, 1e-6, `${name} ${k}`)
  }
  // 揺れの判定(TS だけの処理): 889・890 は三脚で撮ったので、全部「通常」になること
  console.log(`揺れ(${motion}、軸足の移動 ÷ スケール):`, reps.map((r) => r.shake.move.toFixed(3)).join(', '))
  for (const r of reps) expect(r.shake.reference).toBe(false)
  return reps
}

/** お手本との比較・平均骨格・時間合わせ・局面ごとの差を Python と比べる */
function checkCompare(def: MotionDef, c: any, reps: RepAnalysis[]) {
  const motion = def.motion
  expect(def.features.map((f) => f.id)).toEqual(c.feature_keys)
  expect(Object.fromEntries(def.features.map((f) => [f.id, f.mode]))).toEqual(c.feature_modes)
  expect(def.features.filter((f) => f.noReferenceDiff).map((f) => f.id).sort()).toEqual(c.feature_no_reference_diff)

  const index = refFile(motion, 'index.json') as IndexEntry[]
  const correlations = refFile(motion, 'correlations.json') as Correlations
  const ranked = rankByBody(index, c.height_m, c.mass_kg)
  expect(ranked.map((p) => p.entry.id)).toEqual(c.ranked.map((p: any) => p.id))
  ranked.forEach((p, i) => close(p.distance, c.ranked[i].distance, 1e-9, `距離 ${p.entry.id}`))
  const cc = CONFIG.compare
  const ref = referenceStats(ranked, cc.nMean, cc.nWidth, def.features.map((f) => f.id))
  for (const [k, v] of Object.entries<any>(c.ref)) {
    close(ref[k].mean, v.mean, 1e-9, `お手本の平均 ${k}`)
    close(ref[k].sd, v.sd, 1e-9, `お手本の幅 ${k}`)
  }
  const comps = compareFeatures(reps.map((r) => r.features), ref, correlations, def.features, def.repCounter)
  expect(comps.map((x) => x.def.id)).toEqual(c.comparisons.map((x: any) => x.key))
  comps.forEach((x, i) => {
    const e = c.comparisons[i]
    close(x.ownMean, e.own_mean, 1e-6, `${e.key} 自分の平均`)
    close(x.ownSd, e.own_sd, 1e-6, `${e.key} ばらつき`)
    close(x.z, e.z, 1e-6, `${e.key} z`)
    close(x.priority, e.priority, 1e-6, `${e.key} 優先度`)
    expect([x.noDiff, x.rankable, x.repeatIssue], e.key).toEqual([e.no_diff, e.rankable, e.repeat_issue])
  })
  expect(topItems(comps, cc.topN).map((x) => x.def.id)).toEqual(c.top)

  const players = ranked.slice(0, cc.nWidth).map((p) => loadPlayer(refFile(motion, `${p.entry.id}.json`) as PlayerJson, motion))
  const mm = meanMotion(players, cc.nMean, motion)
  const em = c.mean_motion
  expect(mm.ids).toEqual(em.ids)
  expect(mm.knots.length).toBe(em.knots.length)
  mm.knots.forEach((k, i) => close(k, em.knots[i], 1e-12, 'キーフレーム'))
  close(mm.t[0], em.t0, 1e-12, '時間軸の始め')
  expect(mm.t.length).toBe(em.n)
  expect(Array.from(mm.count)).toEqual(em.count)
  closeArray(mm.xy.x[23], em.hip_l_x, 1e-9, '平均骨格 左腰 x')
  closeArray(mm.xy.y[25], em.knee_l_y, 1e-9, '平均骨格 左膝 y')
  for (const k of Object.keys(em.curves)) {
    closeArray((mm.curves as any)[k], em.curves[k], 1e-6, `お手本の平均 ${k}`)
    closeArray((mm.bandMean as any)[k], em.band_mean[k], 1e-6, `幅の平均 ${k}`)
    closeArray((mm.bandSd as any)[k], em.band_sd[k], 1e-6, `幅 ${k}`)
  }
  expect(reps.length).toBe(c.align_t.length)
  reps.forEach((r, i) => {
    const tc = alignRep(r.t, r.index, mm)
    closeArray(tc, c.align_t[i], 1e-9, `${i + 1}回目 時間合わせ`)
    const ph = phaseDifferences(tc, r.xy, mm, def)
    const ep = Object.values<any>(c.phase[i])
    expect(ph.length).toBe(ep.length)
    ph.forEach((p, j) => {
      for (const k of CONFIG.compare.phaseSeries) close(p.diff[k], ep[j][k], 1e-6, `${i + 1}回目 ${p.label} ${k}`)
    })
  })
}

describe.skipIf(!expected)('Python との突き合わせ', () => {
  it('1段目: 1球ずつの分割が同じ', () => {
    expect(Object.keys(expected.stage1)).toHaveLength(2)
    for (const [name, exp] of Object.entries<any>(expected.stage1)) {
      const pose = parsePose(byName(name))
      const { segments, median, activity } = segmentPose(pose)
      close(median, exp.median, 1e-6, `${name} 動きの中央値`)
      closeArray(activity, exp.activity, 1e-6, `${name} 動き`)
      expect(segments.length, name).toBe(exp.segments.length)
      segments.forEach((s, i) => {
        const e = exp.segments[i]
        expect([s.startFrame, s.endFrame, s.peakFrame, s.accepted, s.reason]).toEqual([e.start_frame, e.end_frame, e.peak_frame, e.accepted, e.reason])
        close(s.peakRatio, e.peak_ratio, 1e-9, `${name} 山の高さ`)
        if (s.accepted) expect(stage2Range(s, pose.fpsReal, pose.frameCount)).toEqual(e.stage2)
      })
    }
  })

  it('2段目: 平滑化とキーフレームが同じ', () => {
    expect(Object.keys(expected.stage2)).toHaveLength(8) // 889 の5球・890 の3スイング
    for (const [name, exp] of Object.entries<any>(expected.stage2)) {
      const pose = parsePose(byName(name))
      expect(stage2Search(pose)).toEqual(exp.search)
      const smooth = cleanPoints(pose.xy, pose.vis, pose.tReal, true)
      closeArray(smooth.x[R_WRIST], exp.smooth_r_wrist_x, 1e-6, `${name} 右手首 x`)
      closeArray(smooth.y[L_KNEE], exp.smooth_l_knee_y, 1e-6, `${name} 左膝 y`)
      const kf = detectKeyframes(pose, exp.motion, stage2Search(pose))
      const e = exp.keyframes
      expect(
        { peak: kf.peakKnee, plant: kf.footPlant, release: kf.release, impact: kf.impact, head: kf.wristPassesHead, anchor: kf.anchor, dir: kf.direction },
        name,
      ).toEqual({ peak: e.peak_knee, plant: e.foot_plant, release: e.release, impact: e.impact, head: e.wrist_passes_head, anchor: e.anchor, dir: e.direction })
      close(kf.scale, e.scale, 1e-6, `${name} スケール`)
    }
  })

  it('2段目を2コマごとに推定したとき: 補間・平滑化・キーフレーム・特徴量が同じ(2026-12-19)', (ctx) => {
    const list = Object.entries<any>(expected.stage2_thinned ?? {})
    if (!list.length) ctx.skip() // *.heavy.s2.f* がない環境
    for (const [name, exp] of list) {
      const data = byName(name)
      expect(data.frame_step, name).toBe(2)
      const pose = parseStage2(data)
      expect(pose.frame.length, name).toBe(data.range.last_frame - data.range.first_frame + 1)
      expect(stage2Search(pose)).toEqual(exp.search)
      const smooth = cleanPoints(pose.xy, pose.vis, pose.tReal, true)
      closeArray(smooth.x[R_WRIST], exp.smooth_r_wrist_x, 1e-6, `${name} 右手首 x`)
      closeArray(smooth.y[L_KNEE], exp.smooth_l_knee_y, 1e-6, `${name} 左膝 y`)
      const r = analyzeRep(pose, exp.motion)
      close(r.scale, exp.rep.scale, 1e-6, `${name} スケール`)
      expect(Object.fromEntries(Object.keys(exp.rep.index).map((k) => [k, (r.index as any)[k]])), name).toEqual(exp.rep.index)
      for (const [k, v] of Object.entries<number | null>(exp.rep.features)) close(r.features[k], v, 1e-6, `${name} ${k}`)
      expect(r.shake.reference, name).toBe(false)
    }
  })

  it('投球: 1球の特徴量と比較・お手本の平均骨格・時間合わせが同じ', () => {
    const reps = checkReps('pitching')
    // 889 の5球すべてを比べたこと(期待値の数と同じ)
    expect(reps.length).toBe(5)
    checkCompare(PITCHING, expected.compare, reps)
    // 角度の系列も同じ関数で出せること(グラフ用)
    expect(Object.keys(angleSeries(reps[0].xy))).toEqual(['front_knee_angle', 'trunk_tilt', 'elbow_angle', 'elbow_height'])
  })

  it('打撃: 1スイングの特徴量と比較・お手本の平均骨格・時間合わせが同じ(ステップ8)', () => {
    const reps = checkReps('batting')
    // 890 の3スイングすべて
    expect(reps.length).toBe(3)
    checkCompare(BATTING, expected.compare_batting, reps)
    // 打撃はバットスピードとの関係が |r| 0.2 以上の数値比較の指標がないので、「まず見るべき点」は出ない
    expect(expected.compare_batting.top).toEqual([])
  })

  it('解析結果の書き出しと読み込み: 手修正・除外・球速が戻り、特徴量が同じ', () => {
    const names = Object.keys(expected.stage2).filter((n) => n.startsWith('889.')).sort()
    const s = newSession()
    s.fileName = '889.mp4'
    s.reps = names.map((n, i) => makeRep('pitching', 'R', i + 1, byName(n), 'auto', null))
    const r0 = s.reps[0]
    r0.overrides = { foot_plant: r0.analysis!.frames.foot_plant! + 2 }
    r0.analysis = analyzeRep(r0.pose, 'pitching', r0.overrides)
    s.reps[1].excluded = true
    s.speedKmh = 98.5
    const text = JSON.stringify(toAnalysisFile(s))
    const back = newSession()
    applyAnalysisFile(back, parseAnalysisFile(JSON.parse(text)))
    expect(back.fileName).toBe('889.mp4')
    expect(back.speedKmh).toBe(98.5)
    expect(back.reps.length).toBe(s.reps.length)
    expect(back.reps[0].analysis!.manual.foot_plant).toBe(true)
    expect(usableReps(back).length).toBe(usableReps(s).length)
    for (const [i, r] of back.reps.entries()) {
      expect(r.analysis!.frames, `${i + 1}球目`).toEqual(s.reps[i].analysis!.frames)
      for (const [k, v] of Object.entries(s.reps[i].analysis!.features)) close(r.analysis!.features[k], v, 1e-9, `${i + 1}球目 ${k}`)
    }
  })

  it('打撃の解析結果の書き出しと読み込み: 動作が打撃のまま戻る(ステップ8)', () => {
    const names = Object.keys(expected.stage2).filter((n) => n.startsWith('890.')).sort()
    const s = newSession()
    s.motion = BATTING
    s.fileName = '890.mp4'
    s.reps = names.map((n, i) => makeRep('batting', 'R', i + 1, byName(n), 'auto', null))
    const text = JSON.stringify(toAnalysisFile(s))
    const back = newSession()
    applyAnalysisFile(back, parseAnalysisFile(JSON.parse(text)))
    expect(back.motion.motion).toBe('batting')
    expect(back.reps.map((r) => r.motion)).toEqual(['batting', 'batting', 'batting'])
    for (const [i, r] of back.reps.entries()) {
      expect(r.analysis!.frames, `${i + 1}回目`).toEqual(s.reps[i].analysis!.frames)
      for (const [k, v] of Object.entries(s.reps[i].analysis!.features)) close(r.analysis!.features[k], v, 1e-9, `${i + 1}回目 ${k}`)
    }
  })
})
