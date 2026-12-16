// 解析中に画面が消えないようにする(Screen Wake Lock API)。HTTPS か localhost でだけ使える。
// 画面が隠れるとロックはブラウザに解除されるので、戻ったら取り直す。

/** ロックを取り、解除する関数を返す。使えない環境では何もしない */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null
  let released = false
  const acquire = async () => {
    if (released || document.hidden || !('wakeLock' in navigator)) return
    try {
      lock = await navigator.wakeLock.request('screen')
      if (released) await lock.release()
    } catch {
      /* 省電力モードなどで断られたら、そのまま続ける */
    }
  }
  const onVisible = () => void acquire()
  document.addEventListener('visibilitychange', onVisible)
  void acquire()
  return () => {
    released = true
    document.removeEventListener('visibilitychange', onVisible)
    void lock?.release().catch(() => {})
  }
}
