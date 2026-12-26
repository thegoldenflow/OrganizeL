import { CACHE_PREFIX } from './swSource'
import { PROD, serverless } from '../lib/runtime'

/*
 * 注册离线副本、接住“安装到桌面”的提示（P7，L12）。
 *
 *   - 只在生产构建、通过网址（http/https）打开时注册：开发环境、单文件版本、直接打开的文件都不注册
 *   - 本人在“档案与数据 → 安装与离线”里删掉离线副本后不再注册（这台设备上记一个开关），可以再打开
 *   - 浏览器的安装提示（beforeinstallprompt）一打开页面就会来，这里先收着，设置页要用时再拿
 */

export const OFFLINE_OFF_KEY = 'nextstep-offline-off'

interface InstallPrompt extends Event {
  prompt: () => Promise<void>
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPrompt | null = null
let installed = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((f) => f())

export const installPrompt = () => deferred
export const justInstalled = () => installed
export function onInstallChange(f: () => void) {
  listeners.add(f)
  return () => void listeners.delete(f)
}

/** 现在能不能注册离线副本（不能的原因给设置页显示） */
export function offlineSupport(): 'ok' | 'dev' | 'file' | 'unsupported' | 'off' {
  if (serverless()) return 'file'
  if (!PROD) return 'dev'
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported'
  try {
    if (localStorage.getItem(OFFLINE_OFF_KEY) === '1') return 'off'
  } catch {
    /* 读不到当没关 */
  }
  return 'ok'
}

export function registerOffline() {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPrompt
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    installed = true
    notify()
  })
  if (offlineSupport() !== 'ok') return
  const go = () => void navigator.serviceWorker.register('/sw.js').catch(() => {})
  if (document.readyState === 'complete') go()
  else window.addEventListener('load', go, { once: true })
}

/** 删掉离线副本（L12 的回退）：注销 Service Worker、删掉缓存，之后不再注册；下次打开要连上服务器 */
export async function removeOffline() {
  try {
    localStorage.setItem(OFFLINE_OFF_KEY, '1')
  } catch {
    /* 记不下开关：下次打开会重新注册 */
  }
  const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
  await Promise.all(regs.map((r) => r.unregister()))
  if (typeof caches !== 'undefined') for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX)) await caches.delete(name)
}

/** 重新打开离线副本 */
export function enableOffline() {
  try {
    localStorage.removeItem(OFFLINE_OFF_KEY)
  } catch {
    /* 忽略 */
  }
  if (offlineSupport() === 'ok') void navigator.serviceWorker.register('/sw.js').catch(() => {})
}
