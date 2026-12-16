// Service Worker の雛形。vite.config.ts が __FILES__ を「配信ファイル → 中身のハッシュ」に置き換えて dist/sw.js を作る。
//   - 本体・WASM・お手本データ: 登録時にまとめて保存する。版が変わっても、中身が同じファイルは取り直さない
//   - 姿勢推定モデル(Google の配布元): 最初に使ったときに保存する
// 利用者の動画は端末から直接読むので、ここは通らない。

const FILES = __FILES__
const APP_CACHE = 'bfa-app-v1'
const MODEL_CACHE = 'bfa-models-v1' // src/pwa/offline.ts と同じ名前
const MODEL_PREFIX = 'https://storage.googleapis.com/mediapipe-models/'

const SCOPE = new URL(self.registration.scope)
/** 保存するときの鍵。ハッシュを付けるので、中身が変われば別の鍵になる */
const keyOf = (path) => new URL(`${path}?v=${FILES[path]}`, SCOPE).href

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE)
      const have = new Set((await cache.keys()).map((r) => r.url))
      for (const path of Object.keys(FILES)) {
        if (have.has(keyOf(path))) continue
        const res = await fetch(new URL(path, SCOPE), { cache: 'no-cache' })
        if (!res.ok) throw new Error(`${path}: ${res.status}`)
        await cache.put(keyOf(path), res)
      }
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE)
      const wanted = new Set(Object.keys(FILES).map(keyOf))
      for (const req of await cache.keys()) if (!wanted.has(req.url)) await cache.delete(req)
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') void self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  if (request.url.startsWith(MODEL_PREFIX)) {
    event.respondWith(modelFirst(event))
    return
  }
  const url = new URL(request.url)
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return
  const path = url.pathname.slice(SCOPE.pathname.length) || 'index.html'
  if (!Object.hasOwn(FILES, path)) return
  event.respondWith(
    (async () => (await (await caches.open(APP_CACHE)).match(keyOf(path))) ?? fetch(request))(),
  )
})

async function modelFirst(event) {
  const cache = await caches.open(MODEL_CACHE)
  const hit = await cache.match(event.request.url)
  if (hit) return hit
  const res = await fetch(event.request)
  if (res.ok) event.waitUntil(cache.put(event.request.url, res.clone()).catch(() => {}))
  return res
}
