import type { AppState } from '../data/types'
import { buildScenario, loadState, saveState, STATE_VERSION, STORAGE_KEY } from '../data/seed'

/*
 * 前端和数据库之间的同步。
 *
 * - 数据库（PostgreSQL，经 /api/state）是正本；浏览器里的 localStorage 是一份随时可用的副本。
 * - 每次数据变化：先写本机副本，停顿一会儿（DEBOUNCE_MS）再整份存进数据库。
 * - 版本号（revision）防止互相覆盖：存的时候带上“我基于第几版改的”，
 *   数据库里已经有更新的版本（另一个标签页先存了），服务端会拒绝（409）并把最新版本发回来。
 * - 连不上数据库也照常能用：改动留在本机副本里，并记下“还有没存进去的改动”，连上之后补存。
 */

export type Storage = 'db' | 'local'

export interface Boot {
  state: AppState
  /** db：这次打开连上了数据库；local：没连上，只存本机 */
  storage: Storage
  revision: number | null
}

/** 本机副本和数据库的关系：基于数据库的第几版，之后有没有没存进去的改动 */
interface SyncMeta {
  revision: number | null
  dirty: boolean
}

const META_KEY = `${STORAGE_KEY}-db`
const DEBOUNCE_MS = 400
const RETRY_MS = 5000

function readMeta(): SyncMeta {
  try {
    const m = JSON.parse(localStorage.getItem(META_KEY) ?? 'null') as SyncMeta | null
    if (m && typeof m.dirty === 'boolean') return m
  } catch {
    /* 读不到就当没同步过 */
  }
  return { revision: null, dirty: false }
}

function writeMeta(m: SyncMeta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(m))
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

async function request(method: 'GET' | 'PUT', body?: unknown, timeoutMs = 4000) {
  return fetch('/api/state', {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
}

type PutResult = { ok: true; revision: number } | { ok: false; state: AppState; revision: number }

async function put(state: AppState, baseRevision: number | null): Promise<PutResult> {
  const res = await request('PUT', { baseRevision, state })
  if (res.status === 409) {
    const latest = (await res.json()) as { state: AppState; revision: number }
    return { ok: false, ...latest }
  }
  if (!res.ok) throw new Error(`保存失败：HTTP ${res.status}`)
  const { revision } = (await res.json()) as { revision: number }
  return { ok: true, revision }
}

/** 打开页面时决定用哪一份数据 */
export async function boot(): Promise<Boot> {
  const local = loadState()
  const meta = readMeta()
  const offline: Boot = { state: local, storage: 'local', revision: meta.revision }

  let res: Response
  try {
    res = await request('GET')
  } catch {
    return offline
  }

  try {
    // 数据库还是空的：把本机现有的数据（以前存在浏览器里的，或初始示例）作为第一版存进去
    if (res.status === 204) return await adopt(local, null)
    if (!res.ok) return offline

    const remote = (await res.json()) as { state: AppState; revision: number }
    // 本机有没存进去的改动，而且是在数据库这一版的基础上改的：补存进去
    if (meta.dirty && meta.revision === remote.revision) return await adopt(local, remote.revision)
    // 数据库里是旧格式的数据（前端升级过）：和 localStorage 的做法一样，回到初始示例
    if (remote.state.version !== STATE_VERSION) return await adopt(buildScenario('normal'), remote.revision)

    saveState(remote.state)
    writeMeta({ revision: remote.revision, dirty: false })
    return { state: remote.state, storage: 'db', revision: remote.revision }
  } catch {
    return offline
  }
}

/** 把一份数据存进数据库并作为这次打开用的数据；冲突时改用数据库里的最新版本 */
async function adopt(state: AppState, baseRevision: number | null): Promise<Boot> {
  const r = await put(state, baseRevision)
  const used = r.ok ? state : r.state
  saveState(used)
  writeMeta({ revision: r.revision, dirty: false })
  return { state: used, storage: 'db', revision: r.revision }
}

export interface SyncHooks {
  /** 别的窗口先存了更新的版本：换成它 */
  onConflict: (state: AppState) => void
  /** 刚开始存不进去（之后会自动重试） */
  onFail: () => void
  /** 之前存不进去，现在存进去了 */
  onRecover: () => void
}

export interface Sync {
  save: (state: AppState) => void
  /** 关页面时把还没发出去的改动发出去；返回取消监听的函数 */
  bindPageHide: () => () => void
  dispose: () => void
}

export function createSync(b: Boot, hooks: SyncHooks): Sync {
  let revision = b.revision
  let pending: AppState | null = null
  let inFlight = false
  let failing = false
  let timer: number | undefined

  const schedule = (ms: number) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void flush(), ms)
  }

  /** 一次只发一个请求：前一个回来、拿到新版本号，才发下一个，保证先改的先存 */
  async function flush() {
    if (inFlight || !pending) return
    const state = pending
    pending = null
    inFlight = true
    try {
      const r = await put(state, revision)
      revision = r.revision
      if (r.ok) {
        // 等待期间又有新改动的话，本机副本仍然是“有没存的改动”
        writeMeta({ revision, dirty: !!pending })
      } else {
        pending = null
        saveState(r.state)
        writeMeta({ revision, dirty: false })
        hooks.onConflict(r.state)
      }
      if (failing) {
        failing = false
        hooks.onRecover()
      }
    } catch {
      pending ??= state
      if (!failing) {
        failing = true
        hooks.onFail()
      }
      schedule(RETRY_MS)
    } finally {
      inFlight = false
    }
    if (pending && !failing) schedule(DEBOUNCE_MS)
  }

  return {
    save(state) {
      saveState(state)
      writeMeta({ revision, dirty: true })
      if (b.storage !== 'db') return
      pending = state
      if (!failing) schedule(DEBOUNCE_MS)
    },
    bindPageHide() {
      // 页面关掉时还在等停顿的那份改动：用 keepalive 发出去（浏览器限制这种请求 64KB 以内）。
      // 发没发成功都不要紧：本机副本记着“有没存的改动”，下次打开会补存
      const onHide = () => {
        if (!pending || inFlight) return
        const body = JSON.stringify({ baseRevision: revision, state: pending })
        if (body.length > 60_000) return
        void fetch('/api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {})
      }
      window.addEventListener('pagehide', onHide)
      return () => window.removeEventListener('pagehide', onHide)
    },
    dispose() {
      window.clearTimeout(timer)
    },
  }
}
