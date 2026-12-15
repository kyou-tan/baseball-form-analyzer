// ブラウザの機能チェック(ステップ1の検証用)。

export interface EnvItem {
  label: string
  value: string
  /** true = 問題なし、false = 問題あり、null = 参考情報 */
  ok: boolean | null
}

// HEVC Main プロファイル・レベル4.1(1080p)の一般的なコーデック文字列
const HEVC = 'hvc1.1.6.L123.B0'
const AVC = 'avc1.640028'

export async function checkEnvironment(): Promise<EnvItem[]> {
  const v = document.createElement('video')
  const items: EnvItem[] = []
  const can = (type: string) => v.canPlayType(type) || '(空 = 不可)'

  const hevcPlay = v.canPlayType(`video/mp4; codecs="${HEVC}"`)
  items.push({ label: '<video> で HEVC(H.265)', value: can(`video/mp4; codecs="${HEVC}"`), ok: hevcPlay !== '' })
  items.push({ label: '<video> で H.264', value: can(`video/mp4; codecs="${AVC}"`), ok: null })

  if ('VideoDecoder' in window) {
    try {
      const r = await VideoDecoder.isConfigSupported({ codec: HEVC, codedWidth: 1920, codedHeight: 1080 })
      items.push({ label: 'WebCodecs で HEVC デコード', value: String(r.supported), ok: r.supported ?? false })
    } catch (e) {
      items.push({ label: 'WebCodecs で HEVC デコード', value: `エラー: ${String(e)}`, ok: false })
    }
  } else {
    items.push({
      label: 'WebCodecs(VideoDecoder)',
      value: isSecureContext ? '無し' : '無し(HTTPS か localhost でないと使えない)',
      ok: null,
    })
  }

  const rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype
  items.push({ label: 'requestVideoFrameCallback(コマ時刻の取得)', value: String(rvfc), ok: rvfc })
  items.push({ label: 'OffscreenCanvas', value: String(typeof OffscreenCanvas !== 'undefined'), ok: typeof OffscreenCanvas !== 'undefined' })
  items.push({ label: '安全な接続(HTTPS / localhost)', value: String(isSecureContext), ok: null })
  items.push({ label: 'CPU のスレッド数', value: String(navigator.hardwareConcurrency ?? '?'), ok: null })
  items.push({ label: 'ブラウザ', value: navigator.userAgent, ok: null })
  return items
}

export function renderEnvTable(items: EnvItem[]): string {
  const mark = (ok: boolean | null) => (ok === null ? '' : ok ? '✅' : '❌')
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
  return `<table class="kv">${items
    .map((i) => `<tr><th>${esc(i.label)}</th><td>${mark(i.ok)} ${esc(i.value)}</td></tr>`)
    .join('')}</table>`
}
