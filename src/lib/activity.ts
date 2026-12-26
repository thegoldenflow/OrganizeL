import type { Activity, ActivityType } from '../data/types'
import { isLocalProfile, storageKey } from './account'
import { dayOf, timeZone } from './dates'
import { activityId } from './id'

/*
 * 行为记录（统计用）：盖上时间、时区、“属于哪一天”，先放进本机的待发队列，再分批发给服务器（POST /api/activity）。
 *
 * - 和整份状态（lib/sync.ts）分开发：状态会被撤销、被别的窗口的新版本换掉，行为记录不会，发出去就留在服务器上。
 * - 服务器按 (账号, id) 去重，所以同一批发两次没关系：没确认收到的会一直留在队列里，下次再发。
 * - 待发队列存在 localStorage，键里带账号：断网、刷新、关掉页面都不丢，下次打开同一个账号时补发。
 * - 本机档案（不登录）不连服务器：记录只留在这个浏览器里（键名 activity-local，最多 MAX_QUEUED 条），从不发送。
 */

export interface ActivityInput {
  type: ActivityType
  /** 不给就用现在 */
  at?: string
  taskId?: string
  stageId?: string
  data?: Record<string, unknown>
}

/** 去掉值为 undefined 的键：发出去、存进 jsonb 都更干净 */
function clean(data?: Record<string, unknown>) {
  if (!data) return undefined
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data)) if (v !== undefined) out[k] = v
  return Object.keys(out).length ? out : undefined
}

/** 补上 id、时间、时区、属于哪一天 */
export function stamp(x: ActivityInput, source: 'app' | 'demo' = 'app'): Activity {
  const at = x.at ?? new Date().toISOString()
  const d = new Date(at)
  const a: Activity = { id: activityId(), at, tz: timeZone(), offsetMin: -d.getTimezoneOffset(), day: dayOf(d), type: x.type, source }
  if (x.taskId) a.taskId = x.taskId
  if (x.stageId) a.stageId = x.stageId
  const data = clean(x.data)
  if (data) a.data = data
  return a
}

/* ---------------- 待发队列 ---------------- */

const outboxKey = () => storageKey(isLocalProfile() ? 'activity-local' : 'activity-outbox')
/** 本机最多留这么多条没发出去的（长期断网时防止把 localStorage 撑满）；超出时丢最早的 */
const MAX_QUEUED = 5000
const BATCH = 200
const DEBOUNCE_MS = 1500
const RETRY_MIN_MS = 5000
const RETRY_MAX_MS = 60_000

let queue: Activity[] | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let inFlight = false
let stopped = false
let retryMs = RETRY_MIN_MS

function load(): Activity[] {
  try {
    const v = JSON.parse(localStorage.getItem(outboxKey()) ?? '[]') as unknown
    return Array.isArray(v) ? (v as Activity[]) : []
  } catch {
    return []
  }
}

function persist() {
  try {
    if (queue?.length) localStorage.setItem(outboxKey(), JSON.stringify(queue))
    else localStorage.removeItem(outboxKey())
  } catch {
    /* 隐私模式等情况下只留在内存里 */
  }
}

/** 第一次用时才读本机队列：登录之后才知道是哪个账号 */
const q = () => (queue ??= load())

function schedule(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void flush(), ms)
}

async function post(body: unknown, keepalive = false) {
  return fetch('/api/activity', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    keepalive,
    signal: keepalive ? undefined : AbortSignal.timeout(8000),
  })
}

async function flush() {
  if (inFlight || stopped || isLocalProfile()) return
  const batch = q().slice(0, BATCH)
  if (!batch.length) return
  inFlight = true
  try {
    const res = await post({ items: batch })
    // 登录过期：不再发，记录留在本机队列里，重新登录同一个账号后补发
    if (res.status === 401) {
      stopped = true
      return
    }
    // 400 是这一批本身有问题（发多少次都一样），丢掉，免得一直卡住后面的
    if (res.status === 400) console.warn('[activity] 服务器拒收了一批行为记录：', await res.text().catch(() => ''))
    else if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const sent = new Set(batch.map((a) => a.id))
    queue = q().filter((a) => !sent.has(a.id))
    persist()
    retryMs = RETRY_MIN_MS
  } catch {
    schedule(retryMs)
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
    return
  } finally {
    inFlight = false
  }
  if (q().length) schedule(0)
}

/** 追加几条记录，停顿一会儿再发 */
export function record(list: Activity[]) {
  if (!list.length) return
  const all = q()
  all.push(...list)
  if (all.length > MAX_QUEUED) all.splice(0, all.length - MAX_QUEUED)
  persist()
  if (!isLocalProfile()) schedule(DEBOUNCE_MS)
}

/** 记一条（界面层的操作用：进出简洁视图、今天到这里、撤销……） */
export function track(x: ActivityInput) {
  record([stamp(x)])
}

/** 打开页面时：上次没发出去的先发 */
export function resumeOutbox() {
  if (q().length && !isLocalProfile()) schedule(DEBOUNCE_MS)
}

/** 退出登录前：把队列里的马上发出去（最多等几秒） */
export async function flushActivityNow() {
  clearTimeout(timer)
  if (isLocalProfile()) return
  const deadline = Date.now() + 4000
  while (q().length && !stopped && Date.now() < deadline) {
    const before = q().length
    if (inFlight) await new Promise((r) => setTimeout(r, 50))
    else {
      await flush()
      if (q().length >= before) break
    }
  }
}

/** 关页面时：把队列里的用 keepalive 发出去（浏览器限制 64KB 以内）。发没发成功都留在队列里，下次再发，服务器会去重 */
export function bindActivityPageHide() {
  const onHide = () => {
    if (stopped || inFlight || isLocalProfile()) return
    const items: Activity[] = []
    let size = 20
    for (const a of q()) {
      size += JSON.stringify(a).length + 1
      if (size > 60_000) break
      items.push(a)
    }
    if (items.length) void post({ items }, true).catch(() => {})
  }
  window.addEventListener('pagehide', onHide)
  return () => window.removeEventListener('pagehide', onHide)
}

/**
 * 演示账号换成新的演示数据时：服务器上这个账号的行为记录整份换成新的模拟历史（只有演示账号可以这样做）。
 * 失败了不要紧，只影响演示的统计
 */
export async function replaceDemoHistory(items: Activity[]) {
  if (isLocalProfile()) return
  // 本机还没发出去的是旧演示数据上的操作，发到新历史里只会混进去
  queue = []
  persist()
  try {
    const res = await post({ items, reset: true })
    if (!res.ok) console.warn(`[activity] 演示历史没换成：HTTP ${res.status}`)
  } catch (e) {
    console.warn('[activity] 演示历史没换成：', e)
  }
}

/** 本机档案在这个浏览器里留着的行为记录条数（不发送） */
export function localActivityCount() {
  return isLocalProfile() ? q().length : 0
}

/** 清空当前档案后：内存里的队列也清掉，下次用到时重新读 */
export function forgetActivityQueue() {
  clearTimeout(timer)
  queue = null
}
