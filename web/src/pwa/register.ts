// Service Worker の登録(本番ビルドだけ)。新しい版は勝手に切り替えず、画面のボタンで切り替える
// (開いたままの画面が古いファイルを読みに行くことがあるため)。

export function registerServiceWorker(onUpdate: (apply: () => void) => void): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const sw = navigator.serviceWorker
  void sw.register(`${import.meta.env.BASE_URL}sw.js`).then((reg) => {
    const offer = (worker: ServiceWorker) =>
      onUpdate(() => {
        sw.addEventListener('controllerchange', () => location.reload(), { once: true })
        worker.postMessage('skip-waiting')
      })
    // すでに待っている版がある
    if (reg.waiting && sw.controller) offer(reg.waiting)
    reg.addEventListener('updatefound', () => {
      const next = reg.installing
      next?.addEventListener('statechange', () => {
        // controller がないのは初回の登録で、切り替えの案内はいらない
        if (next.state === 'installed' && sw.controller) offer(next)
      })
    })
  })
}
