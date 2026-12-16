import './style.css'
import { mountApp } from './ui/app'
import { mountStep1 } from './ui/step1'

// #/dev はステップ1〜3の検証画面(骨格表示・座標の書き出し・2段目の範囲ごとの推定)。それ以外はアプリ本体
const root = document.querySelector<HTMLDivElement>('#app')!
const route = () => {
  if (location.hash.startsWith('#/dev')) mountStep1(root)
  else mountApp(root)
}
window.addEventListener('hashchange', () => location.reload())
route()
