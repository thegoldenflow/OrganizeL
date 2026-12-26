/*
 * 页面是怎么打开的（P7）。
 *
 *   - 单文件版本（npm run build:single，L08）：页面、样式、代码都在一个 HTML 文件里，可以直接从本机打开。
 *     没有服务器：不能登录账号、不能调用模型，只用本机档案。
 *   - 直接打开文件（地址是 file://）：同样没有服务器，也没有离线缓存（Service Worker 只在 http(s) 下可用）。
 *   - 平常的网址：账号、同步、模型照旧；生产构建另外缓存一份离线副本（L12，见 src/pwa/）。
 */
const env = (import.meta as { env?: { MODE?: string; PROD?: boolean } }).env

/** 这是单文件版本 */
export const SINGLE_FILE = env?.MODE === 'single'
/** 生产构建（离线副本只在生产构建里注册） */
export const PROD = !!env?.PROD

/** 是直接从本机文件打开的（file://） */
export const fileMode = () => typeof location !== 'undefined' && location.protocol === 'file:'

/** 不连服务器：单文件版本，或者直接从文件打开 */
export const serverless = () => SINGLE_FILE || fileMode()

/** 记下单文件上次是从哪里打开的 */
export const FILE_PATH_KEY = 'nextstep-file-path'

/**
 * 直接打开的文件换了位置吗（L08）：返回原来的位置（没换、第一次打开都是 null），并记下这次的位置。
 * 同一个浏览器里本机文件共用一块存储时，换了位置档案还在；有的浏览器按文件位置分开存，换了位置就看不到原来的档案
 */
export function fileMoved(kv: Pick<Storage, 'getItem' | 'setItem'>, path: string): string | null {
  let before: string | null = null
  try {
    before = kv.getItem(FILE_PATH_KEY)
    if (before !== path) kv.setItem(FILE_PATH_KEY, path)
  } catch {
    return null
  }
  return before && before !== path ? before : null
}
