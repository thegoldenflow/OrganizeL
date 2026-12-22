/*
 * 让 Node 直接跑 src 里的 TypeScript（npm test 用）。
 *
 * Node 22.18 起能直接执行 .ts（去掉类型标注），但 src 里的 import 是给 Vite 用的写法，不写扩展名
 * （import { x } from '../lib/dates'），Node 找不到。这里在找不到时补上 .ts 再找一次。
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (e) {
      if (/^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context)
      throw e
    }
  },
})
