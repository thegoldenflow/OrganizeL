/*
 * 导览里小手的位置：导览（lib/tour.ts）照亮哪里，就告诉这里；components/TourHand.tsx 订阅后画出来。
 * 单独成一个文件，是为了让 driver.js 只在开始导览时才加载（store 里用 import() 按需引入 tour.ts）。
 */

/** 小手的指尖落在目标框里的哪个位置（0–1，相对宽高） */
export type HandAt = { x: number; y: number }
export type HandTarget = { el: Element; at: HandAt }

let hand: HandTarget | null = null
const listeners = new Set<() => void>()

export function setHand(v: HandTarget | null) {
  hand = v
  listeners.forEach((l) => l())
}

export const tourHand = {
  subscribe(l: () => void) {
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  },
  get: () => hand,
}
