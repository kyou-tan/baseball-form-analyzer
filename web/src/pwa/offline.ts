// オフラインで使う準備。アプリ本体・WASM・お手本データは Service Worker(web/sw/sw.js)がまとめて保存する。
// 姿勢推定モデルはリポジトリに入れず Google の配布元から読むので、使う2つをここで保存できるようにする。

import { CONFIG } from '../analysis/config'

/** sw.js の MODEL_CACHE と同じ名前にする */
const MODEL_CACHE = 'bfa-models-v1'

const modelUrls = () => [CONFIG.pose.modelUrls[CONFIG.segment.stage1Model], CONFIG.pose.modelUrls[CONFIG.segment.stage2Model]]

/** Service Worker と Cache API が使えるか(HTTPS か localhost) */
export const offlineSupported = (): boolean => 'serviceWorker' in navigator && 'caches' in window

export async function modelsCached(): Promise<boolean> {
  const cache = await caches.open(MODEL_CACHE)
  const hits = await Promise.all(modelUrls().map((u) => cache.match(u)))
  return hits.every(Boolean)
}

/** アプリ本体の保存が済んでいるか(Service Worker が有効になっている) */
export async function appCached(): Promise<boolean> {
  return !!(await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL))?.active
}

export async function downloadModels(onProgress: (text: string) => void): Promise<void> {
  const cache = await caches.open(MODEL_CACHE)
  const urls = modelUrls()
  for (const [i, url] of urls.entries()) {
    if (await cache.match(url)) continue
    onProgress(`モデルをダウンロード中… ${i + 1}/${urls.length}(合計 約37MB)`)
    const res = await fetch(url)
    if (!res.ok) throw new Error(`モデルを取得できませんでした(${res.status})`)
    await cache.put(url, res)
  }
}
