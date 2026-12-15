// 骨格(33点)を Canvas 2D に描く。

import { LANDMARK_COUNT } from './messages'

/** MediaPipe Pose の点のつなぎ方(公式の POSE_CONNECTIONS と同じ組み合わせ) */
export const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
]

/** 体の左側の点(MediaPipe では奇数番号、0 の鼻は中央) */
const isLeft = (i: number) => i > 0 && i % 2 === 1

const COLOR_LEFT = '#3fa9f5'
const COLOR_RIGHT = '#ff8c1a'
const COLOR_CENTER = '#ffffff'

/**
 * landmarks: 33点 × [x, y, z, visibility](x, y は 0〜1)
 * minVisibility 未満の点と、その点につながる線は描かない
 */
export function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: Float32Array,
  width: number,
  height: number,
  minVisibility: number,
): void {
  const px = (i: number) => landmarks[i * 4] * width
  const py = (i: number) => landmarks[i * 4 + 1] * height
  const ok = (i: number) => landmarks[i * 4 + 3] >= minVisibility
  const lw = Math.max(2, Math.round(Math.min(width, height) / 200))

  ctx.save()
  ctx.lineWidth = lw
  ctx.lineCap = 'round'
  for (const [a, b] of POSE_CONNECTIONS) {
    if (!ok(a) || !ok(b)) continue
    ctx.strokeStyle = isLeft(a) && isLeft(b) ? COLOR_LEFT : !isLeft(a) && !isLeft(b) && a !== 0 ? COLOR_RIGHT : COLOR_CENTER
    ctx.beginPath()
    ctx.moveTo(px(a), py(a))
    ctx.lineTo(px(b), py(b))
    ctx.stroke()
  }
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    if (!ok(i)) continue
    ctx.fillStyle = i === 0 ? COLOR_CENTER : isLeft(i) ? COLOR_LEFT : COLOR_RIGHT
    ctx.beginPath()
    ctx.arc(px(i), py(i), lw * 1.5, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}
