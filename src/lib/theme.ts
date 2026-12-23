import { useSyncExternalStore } from 'react'

/*
 * 配色：绿色（默认）、蓝色、深色三套，像白天 / 夜晚模式那样随时切换（右上角的配色按钮）。
 * - 颜色都在 index.css 里：绿色是 @theme 的默认值，蓝色、深色是 :root[data-theme="…"] 里的一组覆盖。
 * - 记在这台设备上（localStorage 的 nextstep-theme），不分账号：和系统的深色模式一样是“这台设备怎么看”，
 *   登录页也跟着变。index.html 里有一段小脚本在页面画出来之前就设好，打开时不会先闪一下绿色。
 * - 不进数据库，也不记行为记录。
 */

export type Theme = 'green' | 'blue' | 'dark'

/** swatch：[主按钮的颜色, 页面底色] */
export const THEMES: { id: Theme; label: string; hint: string; swatch: [string, string] }[] = [
  { id: 'green', label: '绿色', hint: '暖米白底，默认', swatch: ['#1f7a62', '#f6f4ef'] },
  { id: 'blue', label: '蓝色', hint: '冷灰白底', swatch: ['#1f6cb8', '#f3f6f9'] },
  { id: 'dark', label: '深色', hint: '深底，夜里用', swatch: ['#5aa5f0', '#0f1620'] },
]

const KEY = 'nextstep-theme'
/** 浏览器顶栏的颜色（手机上地址栏那一条），和页面底色一致 */
const BAR: Record<Theme, string> = { green: '#f6f4ef', blue: '#f3f6f9', dark: '#0f1620' }

export function currentTheme(): Theme {
  const t = document.documentElement.dataset.theme
  return t === 'blue' || t === 'dark' ? t : 'green'
}

const listeners = new Set<() => void>()

export function setTheme(t: Theme) {
  if (t === 'green') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = t
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[t])
  try {
    if (t === 'green') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, t)
  } catch {
    // 隐私模式等存不进去：这次照样换，下次打开回到默认
  }
  listeners.forEach((fn) => fn())
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    currentTheme,
  )
}
