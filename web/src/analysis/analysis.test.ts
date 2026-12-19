// 解析の純粋な関数の単体テスト(ステップ6で Python から移した部分)。
// Python と同じ結果になるかは crosscheck.test.ts(手元の動画のデータがあるときだけ)で確かめる。

import { describe, expect, it } from 'vitest'
import { jointAngle, trunkTilt } from './angles'
import {
  alignRep,
  bodyDistance,
  commonKnots,
  compareFeatures,
  loadPlayer,
  meanMotion,
  phaseDifferences,
  piecewiseTime,
  rankByBody,
  referenceStats,
  resampleToCommon,
  topItems,
  type Correlations,
  type IndexEntry,
  type PlayerJson,
  type PlayerMotion,
  type RefStat,
} from './compare'
import { CONFIG } from './config'
import { BATTING, battingFeatures, getMotion, headMove, PITCHING } from './features'
import { lowestPoint, shoulderTurn, velocity } from './keyframes'
import { facingDirection, normalize, quietestWindow, throwDirection, trunkLength } from './normalize'
import { emptyPts, emptyPts3, L_ANKLE, L_HIP, L_KNEE, L_SHOULDER, NOSE, R_ANKLE, R_HIP, R_SHOULDER, type Pts3 } from './points'
import { cleanWorld, mediapipeToObp, rotationFeatures, rotationSeries, wrapDeg } from './rotation'
import { KEY_EVENTS, keyEvents, shakeCheck } from './rep'
import { despike, findSegments, movingMean, stillRuns } from './segment'
import { butter2Lowpass, butterworthFiltfilt, filtfilt, interpolateGaps, lfilter, lfilterZi } from './smoothing'
import { arange, interp, nanArgmax, nanMedian, nanStd, searchSorted } from './stats'

const FS = 120
const range = (n: number, f: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i))

describe('stats(numpy と同じ意味)', () => {
  it('NaN を除いた中央値・標準偏差・最大の位置', () => {
    expect(nanMedian([3, NaN, 1, 2])).toBe(2)
    expect(nanMedian([NaN])).toBeNaN()
    expect(nanStd([1, 3, 10], 1)).toBeCloseTo(Math.sqrt(((1 - 14 / 3) ** 2 + (3 - 14 / 3) ** 2 + (10 - 14 / 3) ** 2) / 2))
    expect(nanStd([1], 1)).toBeNaN()
    expect(nanArgmax([NaN, 2, 5, 5, 1], 0, 5)).toBe(2)
    expect(nanArgmax([NaN, NaN], 0, 2)).toBeNull()
    expect(nanArgmax([1, 9, 2], -3, 99)).toBe(1)
  })
  it('searchSorted・interp・arange', () => {
    expect(searchSorted([1, 2, 2, 3], 2, 'left')).toBe(1)
    expect(searchSorted([1, 2, 2, 3], 2, 'right')).toBe(3)
    expect(interp(1.5, [1, 2], [10, 20])).toBe(15)
    expect(interp(0, [1, 2], [10, 20])).toBe(10)
    expect(interp(3, [1, 2], [10, 20])).toBe(20)
    expect(Array.from(arange(0, 1.05, 0.25))).toEqual([0, 0.25, 0.5, 0.75, 1])
  })
})

describe('平滑化', () => {
  it('Butterworth の係数が scipy.signal.butter(2, 12/60) と一致する', () => {
    const { b, a } = butter2Lowpass(12, FS)
    ;[0.06745527, 0.13491055, 0.06745527].forEach((v, i) => expect(b[i]).toBeCloseTo(v, 7))
    ;[1, -1.1429805, 0.4128016].forEach((v, i) => expect(a[i]).toBeCloseTo(v, 7))
    expect(() => butter2Lowpass(60, FS)).toThrow()
    expect(() => butter2Lowpass(0, FS)).toThrow()
  })
  it('定常状態から始めると一定の入力はそのまま', () => {
    const { b, a } = butter2Lowpass(12, FS)
    const zi = lfilterZi(b, a)
    const y = lfilter(b, a, new Float64Array(50).fill(3), [zi[0] * 3, zi[1] * 3])
    for (const v of y) expect(v).toBeCloseTo(3, 10)
  })
  it('前後両方向にかけると、等速の動きは遅れない', () => {
    const { b, a } = butter2Lowpass(12, FS)
    const ramp = range(100, (i) => i)
    const y = filtfilt(b, a, ramp)
    for (let i = 15; i < 85; i++) expect(Math.abs(y[i] - ramp[i])).toBeLessThan(1e-4)
    for (let i = 0; i < 100; i++) expect(Math.abs(y[i] - ramp[i])).toBeLessThan(0.02)
  })
  it('速いガタつき(40Hz)を落とし、ゆっくりした動き(2Hz)は残す', () => {
    const t = range(600, (i) => i / FS)
    const slow = t.map((s) => Math.sin(2 * Math.PI * 2 * s))
    const y = butterworthFiltfilt(t.map((s, i) => slow[i] + 0.5 * Math.sin(2 * Math.PI * 40 * s)), t, 12)
    for (let i = 60; i < 540; i++) expect(Math.abs(y[i] - slow[i])).toBeLessThan(0.05)
  })
  it('NaN で区切られた区間ごとにかけ、NaN は残す', () => {
    const t = range(40, (i) => i / FS)
    const v = range(40, () => 2)
    v[20] = NaN
    const y = butterworthFiltfilt(v, t, 12)
    expect(y[20]).toBeNaN()
    expect(y[5]).toBeCloseTo(2, 10)
    expect(y[30]).toBeCloseTo(2, 10)
  })
  it('短い欠損だけを時刻で線形補間する', () => {
    const t = [0, 0.05, 0.1, 0.15, 0.5, 0.55]
    const v = interpolateGaps([0, NaN, 2, NaN, NaN, 5], t, 0.1)
    expect(v[1]).toBeCloseTo(1)
    expect(v[3]).toBeNaN() // 0.1 → 0.55 は 0.1 秒を超える
  })
})

describe('正規化・角度', () => {
  const standing = () => {
    const p = emptyPts(1)
    const set = (j: number, x: number, y: number) => {
      p.x[j][0] = x
      p.y[j][0] = y
    }
    set(L_SHOULDER, 105, 0)
    set(R_SHOULDER, 95, 0)
    set(L_HIP, 105, 100)
    set(R_HIP, 95, 100)
    set(L_KNEE, 105, 150)
    set(L_ANKLE, 105, 200)
    return p
  }
  it('体幹長・正規化(両腰の中点が原点、x の反転)', () => {
    const p = standing()
    expect(trunkLength(p)[0]).toBeCloseTo(100)
    const n = normalize(p, 100, -1)
    expect(n.x[L_HIP][0]).toBeCloseTo(-0.05)
    expect(n.y[L_SHOULDER][0]).toBeCloseTo(-1)
  })
  it('膝が伸びきりで 180 度、直立の前傾が 0 度、投球方向へ倒れると正', () => {
    const p = standing()
    expect(jointAngle(p, L_HIP, L_KNEE, L_ANKLE)[0]).toBeCloseTo(180)
    expect(trunkTilt(p)[0]).toBeCloseTo(0)
    p.x[L_SHOULDER][0] += 100
    p.x[R_SHOULDER][0] += 100
    expect(trunkTilt(p)[0]).toBeCloseTo(45)
  })
  it('最も静かな区間を選ぶ', () => {
    const n = 120
    const t = range(n, (i) => i / FS)
    const p = emptyPts(n)
    for (let j = 0; j < 33; j++) {
      for (let i = 0; i < n; i++) {
        p.x[j][i] = i >= 60 && i < 100 ? 0 : Math.sin(i) * 10
        p.y[j][i] = 0
      }
    }
    const [i0, i1] = quietestWindow(p, t, 0.3)
    expect(i0).toBeGreaterThanOrEqual(60)
    expect(i1).toBeLessThanOrEqual(100)
  })
})

describe('投球方向', () => {
  // 左へ歩いて戻る → 静止 → 右へ踏み込む(足着地 5秒)
  const t = range(5 * FS + 1, (i) => i / FS)
  const hips = (f: (x: number) => number) => {
    const p = emptyPts(t.length)
    for (const j of [L_HIP, R_HIP]) t.forEach((s, i) => (p.x[j][i] = f(interp(s, [0, 1, 4, 5], [900, 700, 700, 800]))))
    return p
  }
  it('前の球のあとに歩いて戻る途中から範囲が始まっても、投球の動きで決まる(2026-12-19、動画912)', () => {
    const end = t.length - 1
    expect(facingDirection(hips((x) => x), 0, end)).toBe(-1) // 範囲の最初からだと逆になる
    expect(throwDirection(hips((x) => x), t, end, 1)).toBe(1)
    expect(throwDirection(hips((x) => 1920 - x), t, end, 1)).toBe(-1)
  })
  it('腰が見えないコマは前の見えるコマで代える。1秒より短い範囲・見えないときも決まりどおり', () => {
    const end = t.length - 1
    const p = hips((x) => x)
    for (let i = 3.5 * FS; i < 4.5 * FS; i++) p.x[L_HIP][i] = NaN
    expect(throwDirection(p, t, end, 1)).toBe(1)
    expect(throwDirection(hips((x) => x), t, end, 99)).toBe(-1) // 範囲が足りなければ最初に見えるコマから
    const none = hips(() => NaN)
    expect(throwDirection(none, t, end, 1)).toBeNull()
  })
})

describe('分割・キーフレームの部品', () => {
  it('A→B→A 型の飛びだけを外す', () => {
    const out = despike({ x: Float64Array.from([0, 100, 0, 10, 20]), y: new Float64Array(5) }, 50)
    expect(out.x[1]).toBeNaN()
    expect(out.x[3]).toBe(10)
  })
  it('移動平均は半分以上が NaN なら NaN', () => {
    const t = range(5, (i) => i)
    const m = movingMean([1, NaN, NaN, 4, 5], t, 2)
    expect(m[0]).toBe(1)
    expect(m[1]).toBeNaN()
    expect(m[4]).toBe(4.5)
  })
  it('静止が stillSec 以上続く区間', () => {
    const t = range(10, (i) => i * 0.1)
    expect(stillRuns(t, [true, true, true, false, true, true, true, true, true, true], 0.5)).toEqual([[4, 9]])
  })
  it('静止 → 大きな動き → 静止 を1球として採用し、動画の端に接する動きは外す', () => {
    const n = 100
    const t = range(n, (i) => i * 0.1)
    const act = range(n, (i) => (i >= 30 && i < 40 ? 100 : i >= 95 ? 100 : 1))
    const { segments } = findSegments(t, act, range(n, (i) => i * 12))
    expect(segments.filter((s) => s.accepted).map((s) => [s.startFrame, s.endFrame])).toEqual([[360, 468]])
    expect(segments.find((s) => !s.accepted)?.reason).toContain('動画の終わり')
  })
  it('投げ終わって止まらないまま動画が終わっても、山から終わりまで 0.5 秒以上あれば採用する', () => {
    const n = 80
    const t = range(n, (i) => i * 0.1)
    const act = range(n, (i) => (i < 50 ? 1 : i < 55 ? 100 : 4)) // 山のあとも静止の基準(中央値の2倍)を超えて動き続ける
    const { segments } = findSegments(t, act, range(n, (i) => i))
    expect(segments.map((s) => [s.startFrame, s.endFrame, s.accepted])).toEqual([[50, 79, true]])
    // 山から終わりまで 0.5 秒に満たなければ、これまでどおり外す
    const short = findSegments(t.slice(0, 54), act.slice(0, 54), range(54, (i) => i)).segments // 山 5.0 秒、終わり 5.3 秒
    expect(short.map((s) => [s.accepted, s.reason])).toEqual([[false, '後に静止区間がない(動画の終わり)']])
  })
  it('速度(中心差分)と、低い方の点', () => {
    const v = velocity({ x: [0, 1, 4], y: [0, 0, 0] }, [0, 1, 2])
    expect(Array.from(v.x)).toEqual([1, 2, 3])
    const low = lowestPoint({ x: [1, 1], y: [5, NaN] }, { x: [2, 2], y: [3, 4] })
    expect(Array.from(low.x)).toEqual([1, 2])
  })
  it('揺れの判定: 足上げ最高点の 0.5 秒前〜足上げで、軸足がスケールの 0.1 倍を超えて動いたら参考値', () => {
    const n = 200
    const p = emptyPts(n)
    for (let i = 0; i < n; i++) {
      p.x[R_ANKLE][i] = i < 120 ? 0 : i < 160 ? 5 : 50 // 足上げ(150)の後の大きな動きは数えない
      p.y[R_ANKLE][i] = 0
    }
    const r1 = shakeCheck(p, 100, 150, FS) // 区間 90〜150、5 / 100 = 0.05
    expect([r1.from, r1.to, r1.reference]).toEqual([90, 150, false])
    const r2 = shakeCheck(p, 20, 150, FS) // 5 / 20 = 0.25
    expect(r2.reference).toBe(true)
    expect(r2.move).toBeCloseTo(0.25)
  })
})

// ---------- 比較 ----------
const entry = (id: string, h: number, w: number, features: Record<string, number | null> = {}): IndexEntry => ({
  id,
  obp_user: id,
  height_m: h,
  mass_kg: w,
  age_yrs: null,
  throws: 'R',
  mirrored: false,
  level: 'college',
  speed_mph: 80,
  n_pitches: 3,
  rep_pitch: '',
  features,
})
const keys = PITCHING.features.map((f) => f.id)
const refAll = (mean = 0, sd = 1): Record<string, RefStat> => Object.fromEntries(keys.map((k) => [k, { mean, sd, nMean: 5, nWidth: 20 }]))
const corr = (r: number): Correlations => Object.fromEntries(keys.map((k) => [k, { r, n: 100 }]))
const reps = (...vals: number[]) => vals.map((v) => Object.fromEntries(keys.map((k) => [k, v])))

describe('比較', () => {
  it('体格の距離と並べ方', () => {
    expect(bodyDistance(1.8, 80, 1.9, 90, 0.1, 10)).toBeCloseTo(Math.SQRT2)
    const ranked = rankByBody([entry('p_3', 1.95, 100), entry('p_1', 1.7, 70), entry('p_2', 1.8, 80)], 1.68, 68)
    expect(ranked.map((p) => p.entry.id)).toEqual(['p_1', 'p_2', 'p_3'])
  })
  it('お手本の平均は上位 nMean 名、幅は上位 nWidth 名の標準偏差(欠けは除く)', () => {
    const ranked = rankByBody([1, 3, 10, 20].map((v, i) => entry(`p_${i}`, 1.7 + i / 100, 70 + i, { x: v })), 1.7, 70)
    const st = referenceStats(ranked, 2, 3, ['x']).x
    expect(st.mean).toBeCloseTo(2)
    expect(st.sd).toBeCloseTo(nanStd([1, 3, 10], 1))
    const r2 = rankByBody([entry('p_0', 1.7, 70, { x: null }), entry('p_1', 1.71, 71, { x: 2 }), entry('p_2', 1.72, 72, { x: 4 })], 1.7, 70)
    expect(referenceStats(r2, 2, 3, ['x']).x).toMatchObject({ mean: 2, nMean: 1, nWidth: 2 })
  })
  it('測れない数の注記は動作の助数詞で数える', () => {
    const feats = (n: number) => Array.from({ length: n }, () => Object.fromEntries(BATTING.features.map((f) => [f.id, 3])))
    const r = feats(3)
    r[1]['stride_length@foot_plant'] = NaN
    const ref = Object.fromEntries(BATTING.features.map((f) => [f.id, { mean: 0, sd: 1, nMean: 5, nWidth: 20 }]))
    const cr = Object.fromEntries(BATTING.features.map((f) => [f.id, { r: 0.1, n: 98 }]))
    const c = compareFeatures(r, ref, cr, BATTING.features, BATTING.repCounter).find((x) => x.def.id === 'stride_length@foot_plant')!
    expect(c.notes).toEqual(['1回で測れない'])
  })
  it('標準化した差と差なし・1球ではばらつきを出さない', () => {
    let c = compareFeatures(reps(2, 2), refAll(0, 4), corr(0.3), PITCHING.features).find((x) => x.def.id === 'trunk_tilt@ball_release')!
    expect(c.z).toBeCloseTo(0.5)
    expect(c.noDiff).toBe(true)
    c = compareFeatures(reps(8), refAll(0, 4), corr(0.3), PITCHING.features).find((x) => x.def.id === 'trunk_tilt@ball_release')!
    expect(c.z).toBeCloseTo(2)
    expect(c.noDiff).toBe(false)
    expect(c.ownSd).toBeNaN()
    expect(c.priority).toBeCloseTo(0.6)
  })
  it('関係が弱い指標と参考の指標は順位づけに使わない。上位は差なしを除く', () => {
    const cr = corr(0.5)
    cr['stride_length@foot_plant'].r = 0.1
    const byId = Object.fromEntries(compareFeatures(reps(3), refAll(), cr, PITCHING.features).map((x) => [x.def.id, x]))
    expect(byId['stride_length@foot_plant'].rankable).toBe(false)
    expect(byId['elbow_angle@foot_plant'].rankable).toBe(false)
    expect(byId['trunk_tilt@ball_release'].rankable).toBe(true)

    const r = reps(0.5)
    r[0]['trunk_tilt@ball_release'] = 3
    r[0]['front_knee_extension'] = -2
    const c2 = corr(0.3)
    c2['front_knee_extension'].r = -0.4
    const comps = compareFeatures(r, refAll(), c2, PITCHING.features)
    expect(comps.slice(0, 2).map((x) => x.def.id)).toEqual(['trunk_tilt@ball_release', 'front_knee_extension'])
    expect(topItems(comps, 3).map((x) => x.def.id)).toEqual(['trunk_tilt@ball_release', 'front_knee_extension'])
  })
  it('再現性の課題: 球ごとの標準偏差が幅の 0.5 倍を超える', () => {
    const r = reps(0, 2, 4)
    expect(compareFeatures(r, refAll(2, 3), corr(0.3), PITCHING.features)[0].repeatIssue).toBe(true)
    expect(compareFeatures(r, refAll(2, 5), corr(0.3), PITCHING.features)[0].repeatIssue).toBe(false)
  })
})

describe('時間合わせ・お手本の平均骨格', () => {
  it('キーフレームの間は直線、外は傾き 1', () => {
    expect(Array.from(piecewiseTime([-1, 0, 1, 2, 4, 5], [0, 2, 4], [10, 11, 15]))).toEqual([9, 10, 10.5, 11, 15, 16])
    expect(() => piecewiseTime([0], [0, 2, 1], [0, 1, 2])).toThrow()
  })

  /** 足着地で前足の膝が前に出る合成の選手(120Hz、0〜2 秒) */
  const player = (id: string, pk: number, fp: number, br: number, amp = 0): PlayerMotion => {
    const t = arange(0, 2 + 1e-9, 1 / FS)
    const xy = emptyPts(t.length)
    const pts: Record<number, [number, number]> = {
      [L_SHOULDER]: [0.1, -1], [R_SHOULDER]: [-0.1, -1], [L_HIP]: [0.1, 0], [R_HIP]: [-0.1, 0],
      [L_KNEE]: [0.1, 0.8], [L_ANKLE]: [0.1, 1.6], [R_ANKLE]: [-0.1, 1.6],
    }
    for (const [j, [x, y]] of Object.entries(pts)) {
      for (let i = 0; i < t.length; i++) {
        xy.x[Number(j)][i] = x + (Number(j) === L_KNEE ? amp * Math.exp(-(((t[i] - fp) / 0.05) ** 2)) : 0)
        xy.y[Number(j)][i] = y
      }
    }
    return { id, t, xy, events: { peak_knee_height: pk, foot_plant: fp, ball_release: br }, keyEvents: KEY_EVENTS }
  }

  it('共通のキーフレームと写し替え', () => {
    const p1 = player('a', 0.4, 1.0, 1.1)
    const knots = commonKnots([p1, player('b', 0.6, 1.2, 1.4)])
    knots.forEach((k, i) => expect(k).toBeCloseTo([-0.6, 0, 0.15][i], 12))
    const r = resampleToCommon(p1, knots, arange(-0.9, 0.5, 1 / FS))
    for (const v of r.x[L_HIP]) expect(v).toBeCloseTo(0.1, 12)
  })
  it('足着地の時刻が違う2人でも、平均では膝の山が足着地(0)に重なる', () => {
    const mm = meanMotion([player('a', 0.4, 1.0, 1.1, 0.3), player('b', 0.6, 1.2, 1.4, 0.3)], 2)
    const peak = nanArgmax(mm.xy.x[L_KNEE], 0, mm.t.length)!
    expect(Math.abs(mm.t[peak])).toBeLessThanOrEqual(1 / FS + 1e-9)
    expect(Math.max(...mm.count)).toBe(2)
    expect(mm.ids).toEqual(['a', 'b'])
  })
  it('自分のキーフレームが共通の時間軸のキーフレームに移る。足着地がなければエラー', () => {
    const mm = meanMotion([player('a', 0.4, 1.0, 1.1, 0.3), player('b', 0.6, 1.2, 1.4, 0.3)], 2)
    const own = player('me', 0.3, 1.3, 1.5)
    const idx = { peak_knee_height: 36, foot_plant: 156, ball_release: 180, impact: null }
    const tc = alignRep(own.t, idx, mm)
    expect(tc[36]).toBeCloseTo(mm.knots[0], 9)
    expect(tc[156]).toBeCloseTo(mm.knots[1], 9)
    expect(tc[180]).toBeCloseTo(mm.knots[2], 9)
    expect(() => alignRep(own.t, { ...idx, foot_plant: null }, mm)).toThrow()
  })
  it('設定: 比較の人数', () => {
    expect(CONFIG.compare.nMean).toBeLessThanOrEqual(CONFIG.compare.nWidth)
  })

  /** 打撃の合成の選手: インパクトで前足の膝が前に出る */
  const batter = (id: string, fp: number, imp: number, amp = 0): PlayerMotion => {
    const p = player(id, 0, fp, imp)
    for (let i = 0; i < p.t.length; i++) p.xy.x[L_KNEE][i] = 0.1 + amp * Math.exp(-(((p.t[i] - imp) / 0.05) ** 2))
    return { ...p, events: { foot_contact: fp, foot_plant: fp, impact: imp }, keyEvents: keyEvents('batting') }
  }
  it('打撃: キーフレームは足着地・インパクトの2つで、時間合わせと区間の差ができる', () => {
    const mm = meanMotion([batter('a', 1.0, 1.12, 0.3), batter('b', 1.2, 1.36, 0.3)], 2, 'batting')
    expect(mm.keyEvents).toEqual(['foot_plant', 'impact'])
    mm.knots.forEach((k, i) => expect(k).toBeCloseTo([0, 0.14][i], 12))
    expect(mm.t[0]).toBeCloseTo(-CONFIG.compare.timeline.batting.beforeSec, 9)
    const peak = nanArgmax(mm.xy.x[L_KNEE], 0, mm.t.length)!
    expect(Math.abs(mm.t[peak] - 0.14)).toBeLessThanOrEqual(1 / FS + 1e-9)
    const own = batter('me', 0.8, 1.0)
    const idx = { peak_knee_height: null, foot_plant: 96, ball_release: null, impact: 120 }
    const tc = alignRep(own.t, idx, mm)
    expect(tc[96]).toBeCloseTo(0, 9)
    expect(tc[120]).toBeCloseTo(0.14, 9)
    const ph = phaseDifferences(tc, own.xy, mm, BATTING)
    expect(ph.map((x) => x.id)).toEqual(['swing'])
  })
})

describe('打撃の特徴量・インパクト(ステップ8)', () => {
  it('動作の定義: 打撃の指標と扱い', () => {
    expect(getMotion('batting')).toBe(BATTING)
    expect([PITCHING.repCounter, BATTING.repCounter]).toEqual(['球', '回'])
    expect(BATTING.features.filter((f) => f.mode === 'numeric').map((f) => f.id)).toEqual([
      'stride_length@foot_plant',
      'front_knee_angle@impact',
      'trunk_tilt@impact',
    ])
    expect(keyEvents('batting')).toEqual(['foot_plant', 'impact'])
    expect(keyEvents('pitching')).toEqual(['peak_knee_height', 'foot_plant', 'ball_release'])
  })
  it('足着地・インパクトがなければ NaN、頭の移動量はそのまま入る', () => {
    const p = emptyPts(5)
    const f = battingFeatures(p, [0, 1, 2, 3, 4], null, null, 0.5)
    expect(Object.keys(f)).toEqual(BATTING.features.map((x) => x.id))
    expect(f['stride_length@foot_plant']).toBeNaN()
    expect(f['foot_plant_to_impact_ms']).toBeNaN()
    expect(f.head_move).toBe(0.5)
  })
  it('頭の移動量: 構えからの鼻の水平移動 ÷ スケール。投手方向が正', () => {
    const px = emptyPts(40)
    for (let i = 0; i < 40; i++) px.x[NOSE][i] = i >= 30 ? 560 : 500
    expect(headMove(px, 120, 1, [0, 10], 35)).toBeCloseTo(0.5, 12)
    expect(headMove(px, 120, -1, [0, 10], 35)).toBeCloseTo(-0.5, 12)
    expect(headMove(px, 120, 1, [0, 10], null)).toBeNaN()
  })
  it('選手 JSON の読み込み: 足着地は foot_plant_event のイベント(打撃は接地。ステップ8のレビュー)', () => {
    const frames = [0, 1, 2].map((i) => ({ t_ms: i * 10, pts: { left_hip: [0.1, 0] as [number, number], right_hip: [-0.1, 0] as [number, number] } }))
    const base = { id: 'b_0001', fps: 120, speed_mph: 70, height_m: 1.8, mass_kg: 80, trunk_length_m: 0.5, frames }
    const events_ms = { foot_contact: 1500, foot_plant: 1550, contact: 1700, impact: 1675 }
    const bat = loadPlayer({ ...base, foot_plant_event: 'foot_contact', impact_event: 'rule', events_ms } as PlayerJson, 'batting')
    expect(bat.events.foot_plant).toBeCloseTo(1.5, 12)
    expect(bat.events.impact).toBeCloseTo(1.675, 12)
    // foot_plant_event がない(古い形式)か foot_plant なら、そのまま
    expect(loadPlayer({ ...base, events_ms } as PlayerJson, 'batting').events.foot_plant).toBeCloseTo(1.55, 12)
    expect(loadPlayer({ ...base, foot_plant_event: 'foot_plant', events_ms } as PlayerJson).events.foot_plant).toBeCloseTo(1.55, 12)
  })
  it('肩の幅: 探す範囲の後半で幅が負になっても、範囲の最初の向きで符号を決める', () => {
    const xy = emptyPts(60)
    for (let i = 0; i < 60; i++) {
      xy.x[L_SHOULDER][i] = Math.max(-50, i < 10 ? 50 : 50 - (i - 9) * 10)
      xy.x[R_SHOULDER][i] = 0
    }
    expect(shoulderTurn(xy, 0, 60, 30, 0.4)).toBe(12)
    for (let i = 0; i < 60; i++) xy.x[L_SHOULDER][i] *= -1
    expect(shoulderTurn(xy, 0, 60, 30, 0.4)).toBe(12)
  })
})

describe('3D の骨盤・肩の開きと捻じれ(ステップ9)', () => {
  /** OBP の向きの合成の体(1コマ): 骨盤の線・肩の線を水平面で指定の角度に置き、全体を鉛直軸まわりに yaw 回す */
  function body(pelvisDeg: number, shoulderDeg: number, yawDeg = 0): Pts3 {
    const p = emptyPts3(1)
    for (const [r, l, deg, half, z] of [
      [R_HIP, L_HIP, pelvisDeg, 0.1, 0],
      [R_SHOULDER, L_SHOULDER, shoulderDeg, 0.18, 0.5],
    ] as const) {
      const a = ((deg + yawDeg) * Math.PI) / 180
      p.x[r][0] = -Math.cos(a) * half
      p.y[r][0] = -Math.sin(a) * half
      p.x[l][0] = Math.cos(a) * half
      p.y[l][0] = Math.sin(a) * half
      p.z[r][0] = z
      p.z[l][0] = z
    }
    return p
  }
  it('角度を (−180, 180] に収める(Python の wrap_deg と同じ)', () => {
    expect(wrapDeg(190)).toBeCloseTo(-170, 12)
    expect(wrapDeg(-190)).toBeCloseTo(170, 12)
    expect(wrapDeg(180)).toBeCloseTo(180, 12)
    expect(wrapDeg(-180)).toBeCloseTo(180, 12)
    expect(wrapDeg(NaN)).toBeNaN()
  })
  it('開きと捻じれ。カメラが鉛直軸まわりにずれても捻じれは変わらない', () => {
    const s = rotationSeries(body(40, -15))
    expect(s.pelvis[0]).toBeCloseTo(40, 9)
    expect(s.shoulder[0]).toBeCloseTo(-15, 9)
    expect(s.separation[0]).toBeCloseTo(55, 9)
    for (const yaw of [-10, 10, 25]) {
      const r = rotationSeries(body(40, -15, yaw))
      expect(r.pelvis[0]).toBeCloseTo(40 + yaw, 9)
      expect(r.separation[0]).toBeCloseTo(55, 9)
    }
    expect(rotationSeries(body(170, 160, 15)).separation[0]).toBeCloseTo(10, 9)
    const f = rotationFeatures(body(20, 0), 0)
    expect(f['hip_shoulder_separation@foot_plant']).toBeCloseTo(20, 9)
    expect(rotationFeatures(body(20, 0), null)['pelvis_rotation@foot_plant']).toBeNaN()
  })
  it('MediaPipe の world → OBP の向き(反転した画像は横と奥行きが反転)', () => {
    const w = emptyPts3(1)
    w.x[0][0] = 0.1
    w.y[0][0] = -0.2
    w.z[0][0] = 0.3
    const o = mediapipeToObp(w, 1)
    expect([o.x[0][0], o.y[0][0], o.z[0][0]]).toEqual([0.1, 0.3, 0.2])
    const m = mediapipeToObp(w, -1)
    expect([m.x[0][0], m.y[0][0], m.z[0][0]]).toEqual([-0.1, -0.3, 0.2])
    // 胸をカメラに向けた右投手は骨盤の開き 0°、左腰が奥へ動くと投球方向へ開いた向き(正)
    const b = emptyPts3(1)
    b.x[L_HIP][0] = 0.1
    b.x[R_HIP][0] = -0.1
    b.y[L_HIP][0] = b.y[R_HIP][0] = 0
    b.z[L_HIP][0] = b.z[R_HIP][0] = 0
    expect(rotationSeries(mediapipeToObp(b, 1)).pelvis[0]).toBeCloseTo(0, 12)
    b.z[L_HIP][0] = 0.1
    b.z[R_HIP][0] = -0.1
    expect(rotationSeries(mediapipeToObp(b, 1)).pelvis[0]).toBeCloseTo(45, 9)
  })
  it('world の下ごしらえ: visibility の低い点は前後から補間、使わない点は NaN、一定の値は平滑化で変わらない', () => {
    const n = 12
    const t = Array.from({ length: n }, (_, i) => i / 120)
    const w = emptyPts3(n)
    const vis = Array.from({ length: 33 }, () => new Float64Array(n).fill(1))
    for (const j of [L_HIP, R_HIP, L_SHOULDER, R_SHOULDER]) {
      w.x[j].fill(0.2)
      w.y[j].fill(-0.5)
      w.z[j].fill(0.1)
    }
    w.x[L_HIP][5] = 9
    vis[L_HIP][5] = 0.1
    const c = cleanWorld(w, vis, t)
    for (let i = 0; i < n; i++) {
      expect(c.x[L_HIP][i]).toBeCloseTo(0.2, 9)
      expect(c.y[R_SHOULDER][i]).toBeCloseTo(-0.5, 9)
      expect(c.z[R_HIP][i]).toBeCloseTo(0.1, 9)
    }
    expect(c.x[0][0]).toBeNaN()
  })
  it('3D の開き・捻じれはお手本との差(z)を出さない(ステップ9a・9b のレビュー)', () => {
    const feats = Object.fromEntries(PITCHING.features.map((f) => [f.id, 10]))
    const ref = Object.fromEntries(PITCHING.features.map((f) => [f.id, { mean: 0, sd: 5, nMean: 5, nWidth: 20 } as RefStat]))
    const comps = Object.fromEntries(compareFeatures([feats, feats], ref, {}, PITCHING.features).map((c) => [c.def.id, c]))
    const ids = ['pelvis_rotation@foot_plant', 'shoulder_rotation@foot_plant', 'hip_shoulder_separation@foot_plant']
    for (const k of ids) {
      expect(comps[k].z).toBeNaN()
      expect(comps[k].noDiff).toBe(false)
      expect(comps[k].ownMean).toBeCloseTo(10, 12)
      expect(comps[k].notes).toContain('お手本との差は出さない(3D の奥行きの推定に偏りがある)')
    }
    // 2D の指標はこれまでどおり z を出す
    expect(comps['trunk_tilt@foot_plant'].z).toBeCloseTo(2, 12)
    for (const def of [PITCHING, BATTING]) expect(def.features.filter((f) => f.noReferenceDiff).map((f) => f.id)).toEqual(ids)
  })
  it('動作定義の 3D の指標は参考で、投球・打撃の両方の最後にある', () => {
    for (const def of [PITCHING, BATTING]) {
      const last = def.features.slice(-3)
      expect(last.map((f) => f.id)).toEqual(['pelvis_rotation@foot_plant', 'shoulder_rotation@foot_plant', 'hip_shoulder_separation@foot_plant'])
      expect(last.every((f) => f.mode === 'reference' && f.unit === '度')).toBe(true)
    }
  })
})
