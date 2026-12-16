// 利用者の身長・体重(お手本選び用)。端末のブラウザの IndexedDB にだけ置き、外部には送らない。
// ステップ6で localStorage に保存した値は、最初の読み込みで移す。

import { getProfile, putProfile } from '../storage/db'

export interface Profile {
  heightCm: number
  massKg: number
  /** お手本の候補から外した選手 */
  excludedRefs: string[]
}

const OLD_KEY = 'bfa.profile.v1'

function readProfile(p: Partial<Profile> | null | undefined): Profile | null {
  if (!p || !(Number(p.heightCm) > 0) || !(Number(p.massKg) > 0)) return null
  return { heightCm: Number(p.heightCm), massKg: Number(p.massKg), excludedRefs: Array.isArray(p.excludedRefs) ? p.excludedRefs : [] }
}

export async function loadProfile(): Promise<Profile | null> {
  const saved = readProfile(await getProfile())
  if (saved) return saved
  let old: Profile | null = null
  try {
    old = readProfile(JSON.parse(localStorage.getItem(OLD_KEY) ?? 'null') as Partial<Profile> | null)
  } catch {
    /* 壊れた値は無視する */
  }
  if (old) {
    await putProfile(old)
    localStorage.removeItem(OLD_KEY)
  }
  return old
}

export async function saveProfile(p: Profile): Promise<void> {
  await putProfile(p)
}

/** 入力の目安(明らかな打ち間違いを止める。OBP は 165〜203cm 程度) */
export function validateProfile(heightCm: number, massKg: number): string | null {
  if (!(heightCm >= 120 && heightCm <= 220)) return '身長は 120〜220 cm で入力してください'
  if (!(massKg >= 30 && massKg <= 160)) return '体重は 30〜160 kg で入力してください'
  return null
}
