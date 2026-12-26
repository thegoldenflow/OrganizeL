/*
 * 离线副本的 Service Worker（P7，L12）。npm run build 时由 vite.config.ts 的插件调用，生成 dist/sw.js：
 * 文件清单（构建出来的全部文件）和版本号（清单和页面内容的指纹）写在文件开头，每次构建都不一样，浏览器据此更新。
 *
 * 规则（和 V2 的 sw.js 同一个思路：能连上就用新的，连不上用上次的）：
 *   - 只缓存应用本身：页面、脚本、样式、图标。/api/ 一律不碰，任务、陪跑记录照旧在浏览器存储里，模型调用照旧要连服务
 *   - 打开页面（导航）：先问服务器，拿到就顺手更新缓存；连不上或服务器出错（例如反向代理回 502）就用缓存的页面
 *   - 带哈希的脚本和样式（/assets/）内容不会变：先用缓存
 *   - 安装时把清单里的文件一次存好，第一次访问之后就能断网打开
 *   - 新版本生效时删掉旧版本的缓存
 *
 * 写成返回源码字符串的函数：测试（test/p7.test.ts）在模拟的 Service Worker 环境里直接跑生成的代码。
 */

export const CACHE_PREFIX = 'nextstep-shell-'

export function serviceWorkerSource(files: string[], version: string): string {
  const list = JSON.stringify([...new Set(files)].sort())
  return `// NextStep 离线副本（自动生成，不要手改）：src/pwa/swSource.ts
'use strict'
const CACHE = ${JSON.stringify(CACHE_PREFIX + version)}
const FILES = ${list}

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)))
})

self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith(${JSON.stringify(CACHE_PREFIX)}) && name !== CACHE) await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // 接口、Service Worker 自己都不缓存
  if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return
  const nav = req.mode === 'navigate'
  // 页面的各个地址（#lab 这类在哈希里，不到这里）都是同一个 index.html
  const key = nav ? '/' : url.pathname
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)
      if (!nav && url.pathname.startsWith('/assets/')) {
        const hit = await cache.match(key)
        if (hit) return hit
      }
      let fresh
      try {
        fresh = await fetch(req)
      } catch (err) {
        fresh = null
      }
      if (fresh && fresh.ok) {
        await cache.put(key, fresh.clone())
        return fresh
      }
      return (await cache.match(key)) || fresh || Response.error()
    })(),
  )
})
`
}

/** 版本号：清单和页面内容的指纹（FNV-1a，够区分构建就行，不是安全用途） */
export function versionOf(parts: string[]): string {
  let h = 0x811c9dc5
  for (const part of parts)
    for (let i = 0; i < part.length; i++) {
      h ^= part.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
  return h.toString(16).padStart(8, '0')
}
