// 画面で共通に使う小さな部品。

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** 数値を小数 d 桁で(NaN は —) */
export const fmt = (x: number | null | undefined, d = 1): string => (x !== null && x !== undefined && Number.isFinite(x) ? x.toFixed(d) : '—')

/** 単位に合わせた桁数(比は 2 桁、度・ms は 1 桁) */
export const fmtUnit = (x: number, unit: string): string => fmt(x, unit === '体幹長比' ? 2 : 1)

export const signed = (x: number, d = 2): string => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(d) : '—')

export function $<T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string): T {
  const e = root.querySelector<T>(sel)
  if (!e) throw new Error(`要素がありません: ${sel}`)
  return e
}

/** ファイルを JSON としてダウンロードする。開発サーバー(PC)では exports/ に保存する。結果の説明文を返す */
export async function saveJson(name: string, data: unknown): Promise<string> {
  const json = JSON.stringify(data)
  const mb = (json.length / 1e6).toFixed(1)
  if (__DEV_SAVE_POSE__) {
    const res = await fetch(`/__dev/save-pose?name=${encodeURIComponent(name)}`, { method: 'POST', body: json })
    return res.ok ? `保存しました: exports/${name}(${mb} MB)` : `保存に失敗しました(${res.status}): ${name}`
  }
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return `ダウンロードしました: ${name}(${mb} MB)`
}

/** canvas の大きさを表示サイズ × 画素密度に合わせる */
export function fitCanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number): number {
  const dpr = window.devicePixelRatio || 1
  canvas.style.width = `${cssW}px`
  canvas.style.height = `${cssH}px`
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  return dpr
}

/** 端末への保存を待たずに進める。失敗したら画面の上に知らせる */
export function persist(saving: Promise<unknown>): void {
  saving.catch((e: unknown) => {
    const el = document.querySelector<HTMLElement>('#saveWarn')
    if (!el) return
    el.hidden = false
    el.textContent = `端末に保存できませんでした(${e instanceof Error ? e.message : String(e)})。「解析結果を書き出す」でファイルに残してください。`
  })
}
