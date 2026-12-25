import type { AppState } from '../data/types'
import { initialState, loadState, saveState, STATE_VERSION, upgradeState } from '../data/seed'
import { demoHistory } from '../data/demoHistory'
import { storageKey, type User } from './account'
import { replaceDemoHistory } from './activity'

/*
 * 前端和数据库之间的同步。
 *
 * - 数据库（PostgreSQL，经 /api/state）是正本；浏览器里的 localStorage 是一份随时可用的副本。
 *   每个账号的数据各存各的：服务端按登录的账号读写，本机副本的键里带账号 id（见 lib/account.ts）。
 * - 每次数据变化：先写本机副本，停顿一会儿（DEBOUNCE_MS）再整份存进数据库。
 * - 版本号（revision）防止互相覆盖：存的时候带上“我基于第几版改的”，
 *   数据库里已经有更新的版本（另一个标签页先存了），服务端会拒绝（409）并把最新版本发回来。
 * - 连不上数据库也照常能用：改动留在本机副本里，并记下“还有没存进去的改动”，连上之后补存。
 * - 冲突时（别的窗口、别的设备先存了更新的版本）仍然换成数据库里的最新版本，但先把这边没存进去的那份
 *   另存为“冲突副本”（L05），本人可以在“档案与数据”里查看、选用或丢掉，不会悄悄丢掉。
 * - 本机档案（不登录，storage = 'device'）不连服务器：只存这个浏览器。几个窗口同时开着时用本机版本号
 *   防止互相覆盖，别的窗口先存过就不盖掉它，同样另存冲突副本。
 */

export type Storage = 'db' | 'local' | 'device'

export interface Boot {
  state: AppState
  /** db：这次打开连上了数据库；local：没连上，只存本机；device：本机档案，只存这个浏览器 */
  storage: Storage
  revision: number | null
  /** 打开时发现本机有没存进去、而数据库已经是别的版本的改动：已经另存为冲突副本 */
  conflictCopied?: boolean
}

/* ---------------- 冲突副本 ---------------- */

export interface ConflictCopy {
  /** 什么时候另存的 */
  at: string
  /** boot：打开时发现的；save：保存时被拒；device：本机档案里别的窗口先存了 */
  reason: 'boot' | 'save' | 'device'
  state: AppState
}

const conflictKey = () => storageKey('conflict')

export function saveConflictCopy(state: AppState, reason: ConflictCopy['reason']) {
  try {
    localStorage.setItem(conflictKey(), JSON.stringify({ at: new Date().toISOString(), reason, state } satisfies ConflictCopy))
    return true
  } catch {
    return false
  }
}

export function readConflictCopy(): ConflictCopy | null {
  try {
    const c = JSON.parse(localStorage.getItem(conflictKey()) ?? 'null') as ConflictCopy | null
    if (c && typeof c.at === 'string' && c.state && Array.isArray(c.state.tasks)) return c
  } catch {
    /* 读不到就当没有 */
  }
  return null
}

export function dropConflictCopy() {
  try {
    localStorage.removeItem(conflictKey())
  } catch {
    /* 忽略 */
  }
}

/** 本机档案的本机版本号：每存一次加 1，几个窗口靠它知道别人存过没有 */
const deviceRevKey = () => storageKey('rev')
function readDeviceRev() {
  try {
    return Number(localStorage.getItem(deviceRevKey()) ?? '0') || 0
  } catch {
    return 0
  }
}

/**
 * 本机档案只存这个浏览器：存不进去（空间不足）要让人知道，所以返回结果。
 *
 * 先写版本号、再写数据。别的窗口按写入的先后收到 storage 事件，处理“数据变了”那一条时再去读版本号：
 * 要是反过来先写数据，那一刻版本号还是旧的，那个窗口记下旧版本号，下一次保存就被当成冲突
 * （调试案例 15）。数据没写进去时把版本号退回去。
 */
function writeLocalState(state: AppState, rev: number) {
  try {
    localStorage.setItem(deviceRevKey(), String(rev))
  } catch {
    return false
  }
  try {
    localStorage.setItem(storageKey(), JSON.stringify(state))
    return true
  } catch {
    try {
      localStorage.setItem(deviceRevKey(), String(rev - 1))
    } catch {
      /* 忽略 */
    }
    return false
  }
}

/** 打开本机档案：不连服务器，读这个浏览器里的数据（没有就是空白） */
export function bootDevice(): Boot {
  return { state: loadState() ?? initialState(false), storage: 'device', revision: readDeviceRev() }
}

/** 本机副本和数据库的关系：基于数据库的第几版，之后有没有没存进去的改动 */
interface SyncMeta {
  revision: number | null
  dirty: boolean
}

const metaKey = () => storageKey('db')
const DEBOUNCE_MS = 400
const RETRY_MS = 5000

/** 登录过期了（服务端回 401）：不再重试，回到登录页 */
export class AuthLost extends Error {}

function readMeta(): SyncMeta {
  try {
    const m = JSON.parse(localStorage.getItem(metaKey()) ?? 'null') as SyncMeta | null
    if (m && typeof m.dirty === 'boolean') return m
  } catch {
    /* 读不到就当没同步过 */
  }
  return { revision: null, dirty: false }
}

function writeMeta(m: SyncMeta) {
  try {
    localStorage.setItem(metaKey(), JSON.stringify(m))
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
  if (res.status === 401) throw new AuthLost()
  if (res.status === 409) {
    const latest = (await res.json()) as { state: AppState; revision: number }
    return { ok: false, ...latest }
  }
  if (!res.ok) throw new Error(`保存失败：HTTP ${res.status}`)
  const { revision } = (await res.json()) as { revision: number }
  return { ok: true, revision }
}

/**
 * 退出登录时：本机副本已经全部存进数据库的话，把它删掉（公用电脑上不留下这个账号的数据）；
 * 还有没存进去的改动就留着，下次登录同一个账号时补存
 */
export function dropLocalCopy() {
  if (readMeta().dirty) return false
  try {
    localStorage.removeItem(storageKey())
    localStorage.removeItem(metaKey())
  } catch {
    /* 忽略 */
  }
  return true
}

/**
 * 打开页面（登录之后）时决定用哪一份数据。
 * offline：一开始就知道连不上服务器（只有本机副本可用），不再去请求。
 */
export async function boot(user: User, offline = false): Promise<Boot> {
  const local = loadState()
  const meta = readMeta()
  const fallback: Boot = { state: local ?? initialState(user.isDemo), storage: 'local', revision: meta.revision }
  if (offline) return fallback

  let res: Response
  try {
    res = await request('GET')
  } catch {
    return fallback
  }
  if (res.status === 401) throw new AuthLost()

  try {
    // 这个账号在数据库里还没有数据：本机有没存进去的改动就存它，否则给一份初始数据
    // （新账号是空白，演示账号是演示数据）
    if (res.status === 204) {
      if (local && meta.dirty) return await adopt(local, null)
      return await adoptInitial(user, null)
    }
    if (!res.ok) return fallback

    const remote = (await res.json()) as { state: AppState; revision: number }
    // 本机有没存进去的改动，而且是在数据库这一版的基础上改的：补存进去
    if (local && meta.dirty && meta.revision === remote.revision) return await adopt(local, remote.revision)
    // 有没存进去的改动，但数据库已经是别的版本（别的窗口、别的设备先存了）：用数据库的，本机这份另存为冲突副本
    const conflictCopied = !!(local && meta.dirty) && saveConflictCopy(local, 'boot')
    if (remote.state.version !== STATE_VERSION) {
      // 数据库里是旧格式的数据（前端升级过）：演示账号直接换成新的演示数据（连同统计用的模拟历史）；
      // 普通账号是用户自己的数据，不能丢，升级格式后接着用（下次保存时存回数据库）
      if (user.isDemo) return await adoptInitial(user, remote.revision)
      console.info(`[sync] 数据格式版本是 ${remote.state.version}，升级到 ${STATE_VERSION}`)
      remote.state = upgradeState(remote.state)
    }

    saveState(remote.state)
    writeMeta({ revision: remote.revision, dirty: false })
    return { state: remote.state, storage: 'db', revision: remote.revision, conflictCopied }
  } catch (e) {
    if (e instanceof AuthLost) throw e
    return fallback
  }
}

/** 存一份初始数据（新账号空白，演示账号是演示数据）；演示账号的行为记录也换成配套的模拟历史 */
async function adoptInitial(user: User, baseRevision: number | null) {
  const b = await adopt(initialState(user.isDemo), baseRevision)
  if (user.isDemo) await replaceDemoHistory(demoHistory(b.state.scenario))
  return b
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
  /** 别的窗口先存了更新的版本：换成它。copied：这边没存进去的那份已经另存为冲突副本 */
  onConflict: (state: AppState, copied: boolean) => void
  /** 刚开始存不进去（之后会自动重试） */
  onFail: () => void
  /** 之前存不进去，现在存进去了 */
  onRecover: () => void
  /** 登录过期了：改动留在本机副本里，重新登录后会补存 */
  onAuthLost: () => void
  /** 本机档案存不进浏览器（空间不足等）：这次的改动只在内存里 */
  onDeviceFail?: () => void
}

export interface Sync {
  save: (state: AppState) => void
  /** 退出登录前：把还在等停顿的改动马上存进去 */
  flushNow: () => Promise<void>
  /** 关页面时把还没发出去的改动发出去；返回取消监听的函数 */
  bindPageHide: () => () => void
  dispose: () => void
  /** 本机档案：别的窗口存了新版本（storage 事件），换成它；返回那份数据（不是本机档案时是 null） */
  adoptExternal: () => AppState | null
}

export function createSync(b: Boot, hooks: SyncHooks): Sync {
  let revision = b.revision
  /** 本机档案：这个窗口基于第几版改的 */
  let deviceRev = b.storage === 'device' ? (b.revision ?? 0) : 0
  let lastWritten = ''
  let pending: AppState | null = null
  let inFlight = false
  let failing = false
  let lost = false
  let timer: number | undefined

  const schedule = (ms: number) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void flush(), ms)
  }

  /** 一次只发一个请求：前一个回来、拿到新版本号，才发下一个，保证先改的先存 */
  async function flush() {
    if (inFlight || !pending || lost) return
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
        // 被拒：这边最新的那份（等待期间可能又改过）另存为冲突副本，再换成数据库里的版本
        const copied = saveConflictCopy(pending ?? state, 'save')
        pending = null
        saveState(r.state)
        writeMeta({ revision, dirty: false })
        hooks.onConflict(r.state, copied)
      }
      if (failing) {
        failing = false
        hooks.onRecover()
      }
    } catch (e) {
      pending ??= state
      if (e instanceof AuthLost) {
        lost = true
        hooks.onAuthLost()
        return
      }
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

  /** 等前一个请求回来，再把剩下的改动存进去（最多等几秒，存不进去也不拦着） */
  async function flushNow() {
    window.clearTimeout(timer)
    const deadline = Date.now() + 5000
    while ((pending || inFlight) && !failing && !lost && Date.now() < deadline) {
      if (!inFlight) await flush()
      else await new Promise((r) => window.setTimeout(r, 50))
    }
  }

  /** 本机档案：别的窗口先存过就不盖掉，另存冲突副本、换成那边的版本 */
  function saveDevice(state: AppState) {
    const json = JSON.stringify(state)
    if (json === lastWritten) return
    const stored = readDeviceRev()
    if (stored !== deviceRev) {
      const copied = saveConflictCopy(state, 'device')
      deviceRev = stored
      const latest = loadState()
      if (latest) {
        lastWritten = JSON.stringify(latest)
        hooks.onConflict(latest, copied)
        return
      }
    }
    if (writeLocalState(state, deviceRev + 1)) {
      deviceRev += 1
      lastWritten = json
    } else hooks.onDeviceFail?.()
  }

  return {
    save(state) {
      if (b.storage === 'device') return saveDevice(state)
      saveState(state)
      writeMeta({ revision, dirty: true })
      if (b.storage !== 'db') return
      pending = state
      if (!failing) schedule(DEBOUNCE_MS)
    },
    flushNow,
    bindPageHide() {
      // 页面关掉时还在等停顿的那份改动：用 keepalive 发出去（浏览器限制这种请求 64KB 以内）。
      // 发没发成功都不要紧：本机副本记着“有没存的改动”，下次打开会补存
      const onHide = () => {
        if (!pending || inFlight || lost) return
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
    adoptExternal() {
      if (b.storage !== 'device') return null
      const latest = loadState()
      deviceRev = readDeviceRev()
      if (!latest) return null
      lastWritten = JSON.stringify(latest)
      return latest
    },
  }
}
