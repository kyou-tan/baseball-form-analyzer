// 利用者の身長・体重(お手本選び用)。端末のブラウザの localStorage にだけ置き、外部には送らない。
// ステップ7で IndexedDB の profile ストアに移す。

export interface Profile {
  heightCm: number
  massKg: number
  /** お手本の候補から外した選手 */
  excludedRefs: string[]
}

const KEY = 'bfa.profile.v1'

export function loadProfile(): Profile | null {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Profile> | null
    if (!p || !(Number(p.heightCm) > 0) || !(Number(p.massKg) > 0)) return null
    return { heightCm: Number(p.heightCm), massKg: Number(p.massKg), excludedRefs: Array.isArray(p.excludedRefs) ? p.excludedRefs : [] }
  } catch {
    return null
  }
}

export function saveProfile(p: Profile): void {
  localStorage.setItem(KEY, JSON.stringify(p))
}

/** 入力の目安(明らかな打ち間違いを止める。OBP は 165〜203cm 程度) */
export function validateProfile(heightCm: number, massKg: number): string | null {
  if (!(heightCm >= 120 && heightCm <= 220)) return '身長は 120〜220 cm で入力してください'
  if (!(massKg >= 30 && massKg <= 160)) return '体重は 30〜160 kg で入力してください'
  return null
}
