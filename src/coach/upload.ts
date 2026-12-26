import type { CoachLog } from './log'
import type { CoachEvent } from './types'

/*
 * 把陪跑事件同步到账号（L05）。默认不同步：只有本人在“档案与数据”里打开以后才发，而且
 *   - 只发打开同步之后开始的轮次；之前就在这台设备上的轮次，要本人另外点“也上传以前的”才发；
 *   - 每次都带上“这是哪个账号的”（owner）。服务器从登录状态取身份，对不上就拒收（409）：
 *     甲断网时记下的、还没发出去的事件，换成乙登录以后不会发到乙的账号里；
 *   - 401（登录过期）、403（同步已关）、409（账号对不上）都停下，事件留在本机；断网就过一会儿再试；
 *   - 服务器按操作编号去重：已经存过的再发一次不会多出一条（服务端存了但回复丢了、两个窗口一起发都没关系）。
 * 演示账号和本机档案不会走到这里。
 */

export interface CoachPrefs {
  /** 账号是否接收陪跑事件 */
  sync: boolean
  /** 这个账号能不能打开同步（演示账号不能） */
  allowed: boolean
}

export interface UploadStatus {
  state: 'idle' | 'sending' | 'stopped' | 'retrying'
  reason?: 'auth' | 'consent' | 'owner' | 'offline' | 'server'
  /** 还没确认存进账号的条数 */
  pending: number
  /** 服务器上同一个编号存着不一样的内容（以服务器那份为准） */
  differing: number
  /** 格式不对被拒收的 */
  rejected: number
  lastOkAt?: string
}

export interface UploadResult {
  accepted: string[]
  duplicate: string[]
  differing: string[]
  rejected: { id: string; error: string }[]
}

const BATCH = 200

export async function fetchPrefs(f: typeof fetch = fetch): Promise<CoachPrefs | null> {
  try {
    const res = await f('/api/coach/prefs', { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return null
    return (await res.json()) as CoachPrefs
  } catch {
    return null
  }
}

export async function savePrefs(sync: boolean, f: typeof fetch = fetch): Promise<CoachPrefs> {
  const res = await f('/api/coach/prefs', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sync }),
    signal: AbortSignal.timeout(8000),
  })
  const data = (await res.json().catch(() => ({}))) as CoachPrefs & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/** 删掉账号里同步过的陪跑事件（清空当前档案时选了“账号里的”才调用） */
export async function deleteRemoteEvents(owner: number, f: typeof fetch = fetch): Promise<number> {
  const res = await f('/api/coach/events', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ owner }),
    signal: AbortSignal.timeout(8000),
  })
  const data = (await res.json().catch(() => ({}))) as { deleted?: number; error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data.deleted ?? 0
}

export class CoachUploader {
  status: UploadStatus = { state: 'idle', pending: 0, differing: 0, rejected: 0 }
  private busy = false

  private log: CoachLog
  /** 这些事件属于哪个账号（就是本机存储键里的那个账号） */
  private owner: number
  /** 哪些事件允许发（只发打开同步之后的轮次，见 coach/useCoach.ts） */
  private uploadable: (e: CoachEvent) => boolean
  private f: typeof fetch

  constructor(log: CoachLog, owner: number, uploadable: (e: CoachEvent) => boolean, f: typeof fetch = (...args) => fetch(...args)) {
    this.log = log
    this.owner = owner
    this.uploadable = uploadable
    this.f = f
  }

  private queue() {
    const acked = this.log.acked()
    return this.log.all().filter((e) => e.source === 'app' && !acked.has(e.id) && this.uploadable(e))
  }

  /** 发一轮：能发的都发完，或者遇到要停下的情况就停 */
  async flush(): Promise<UploadStatus> {
    if (this.busy) return this.status
    this.busy = true
    try {
      for (;;) {
        const queue = this.queue()
        this.status = { ...this.status, pending: queue.length }
        if (!queue.length) {
          this.status = { ...this.status, state: 'idle', reason: undefined }
          return this.status
        }
        this.status = { ...this.status, state: 'sending' }
        const batch = queue.slice(0, BATCH)
        let res: Response
        try {
          res = await this.f('/api/coach/events', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ owner: this.owner, items: batch }),
            signal: AbortSignal.timeout(10_000),
          })
        } catch {
          this.status = { ...this.status, state: 'retrying', reason: 'offline' }
          return this.status
        }
        const stop = (reason: UploadStatus['reason']) => (this.status = { ...this.status, state: 'stopped', reason })
        if (res.status === 401) return stop('auth')
        if (res.status === 403) return stop('consent')
        if (res.status === 409) return stop('owner')
        if (!res.ok) {
          this.status = { ...this.status, state: 'retrying', reason: 'server' }
          return this.status
        }
        const r = (await res.json()) as UploadResult
        const done = [...r.accepted, ...r.duplicate, ...r.differing, ...r.rejected.map((x) => x.id)]
        this.log.markAcked(done)
        this.status = {
          ...this.status,
          differing: this.status.differing + r.differing.length,
          rejected: this.status.rejected + r.rejected.length,
          lastOkAt: new Date().toISOString(),
        }
        // 服务器一条都没认（不应该发生）：别原地打转
        if (!done.length) return stop('server')
      }
    } finally {
      this.busy = false
    }
  }

  /** 把账号里存着的（别的设备同步上来的）取回来，并进这台设备的记录 */
  async pull(): Promise<number> {
    try {
      const res = await this.f('/api/coach/events', { signal: AbortSignal.timeout(10_000) })
      if (!res.ok) return 0
      const { items } = (await res.json()) as { items: CoachEvent[] }
      const known = new Set(this.log.all().map((e) => e.id))
      const fresh = items.filter((e) => !known.has(e.id))
      if (fresh.length) this.log.append(fresh)
      this.log.markAcked(items.map((e) => e.id))
      return fresh.length
    } catch {
      return 0
    }
  }
}
