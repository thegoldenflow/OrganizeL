import { dedupe } from './rounds'
import type { CoachEvent } from './types'

/*
 * 陪跑事件在这台设备上的存法（localStorage），几个窗口同时写也不会互相覆盖（L06）。
 *
 * 每个页面只写自己的一段（键名 <base>-seg-<页面编号>），读的时候把所有段合起来、按操作编号去重。
 * 一个键只有一个页面在写，所以不存在“两个窗口先后读、再各自整份写回去，后写的盖掉先写的”。
 *
 * 页面关掉以后它那一段还在。别的页面定时（和打开时）把这种“没人写了”的段并进自己那一段，再删掉原来的键：
 * 两个页面同时并同一段也没关系，内容会在两段里各有一份，读的时候去重。页面活着的判断靠每段里的心跳时间；
 * 关页面时会标上 closed。
 *
 * 清空当前档案（L13）时换一个“清空编号”（epoch）：还开着的别的窗口下次写入前发现编号变了，
 * 就丢掉自己内存里的旧事件，不会把清掉的内容又写回来。
 */

export interface KV {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  key(index: number): string | null
  readonly length: number
}

interface Segment {
  v: 1
  page: string
  epoch: string
  hb: string
  closed?: boolean
  events: CoachEvent[]
}

/** 心跳超过这么久没更新，就当那个页面已经不在了（后台标签页的定时器可能一分钟才跑一次） */
export const ALIVE_MS = 3 * 60_000

export type WriteResult = { ok: true } | { ok: false; error: 'quota' | 'unavailable' }

function isQuota(e: unknown) {
  const err = e as { name?: string; code?: number }
  return err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err?.code === 22 || err?.code === 1014
}

export class CoachLog {
  private mine: CoachEvent[] = []
  private epoch: string
  /** 写不进去的（空间不足）：留在内存里，下次写时一起再试 */
  private unsaved = 0

  private kv: KV
  readonly base: string
  readonly page: string
  private now: () => Date

  constructor(kv: KV, base: string, page: string, now: () => Date = () => new Date()) {
    this.kv = kv
    this.base = base
    this.page = page
    this.now = now
    this.epoch = this.kv.getItem(this.epochKey) ?? '0'
  }

  private get epochKey() {
    return `${this.base}-epoch`
  }
  private get ackKey() {
    return `${this.base}-acked`
  }
  private segKey(page: string) {
    return `${this.base}-seg-${page}`
  }

  /** 别的窗口清空过这个档案：丢掉内存里的旧事件 */
  private checkEpoch() {
    const e = this.kv.getItem(this.epochKey) ?? '0'
    if (e !== this.epoch) {
      this.epoch = e
      this.mine = []
      this.unsaved = 0
      return true
    }
    return false
  }

  private write(closed = false): WriteResult {
    const seg: Segment = { v: 1, page: this.page, epoch: this.epoch, hb: this.now().toISOString(), events: this.mine }
    if (closed) seg.closed = true
    try {
      this.kv.setItem(this.segKey(this.page), JSON.stringify(seg))
      this.unsaved = 0
      return { ok: true }
    } catch (e) {
      return { ok: false, error: isQuota(e) ? 'quota' : 'unavailable' }
    }
  }

  /** 追加事件（重复的操作编号不会重复存） */
  append(events: CoachEvent[]): WriteResult {
    this.checkEpoch()
    if (!events.length && !this.unsaved) return { ok: true }
    const have = new Set(this.mine.map((e) => e.id))
    for (const e of events) {
      if (have.has(e.id)) continue
      have.add(e.id)
      this.mine.push(e)
      this.unsaved++
    }
    return this.write()
  }

  /** 内存里还有几条没写进本机存储 */
  get pendingWrites() {
    return this.unsaved
  }

  heartbeat(): WriteResult {
    this.checkEpoch()
    return this.write()
  }

  /** 关页面时：标上 closed，别的页面可以马上接手这一段 */
  close() {
    this.checkEpoch()
    this.write(true)
  }

  private segments(): Segment[] {
    const out: Segment[] = []
    const prefix = `${this.base}-seg-`
    for (let i = 0; i < this.kv.length; i++) {
      const k = this.kv.key(i)
      if (!k?.startsWith(prefix)) continue
      try {
        const s = JSON.parse(this.kv.getItem(k) ?? 'null') as Segment | null
        if (s && Array.isArray(s.events) && typeof s.page === 'string') out.push(s)
      } catch {
        /* 坏掉的段跳过 */
      }
    }
    return out
  }

  /** 这个档案在这台设备上的全部事件（所有窗口合起来，已去重） */
  all(): CoachEvent[] {
    this.checkEpoch()
    const all: unknown[] = [...this.mine]
    for (const s of this.segments()) if (s.page !== this.page && s.epoch === this.epoch) all.push(...s.events)
    return dedupe(all).events
  }

  /** 还开着的页面（包括自己） */
  alivePages(): Set<string> {
    const now = this.now().getTime()
    const alive = new Set([this.page])
    for (const s of this.segments()) if (!s.closed && now - Date.parse(s.hb) < ALIVE_MS) alive.add(s.page)
    return alive
  }

  /** 已经不在了的页面写下的事件：打开时用来补写这些页面没结束的轮次 */
  deadPages(): Set<string> {
    const alive = this.alivePages()
    const dead = new Set<string>()
    for (const s of this.segments()) if (!alive.has(s.page)) dead.add(s.page)
    return dead
  }

  /** 把没人写了的段并进自己这一段，再删掉原来的键；返回并了几段 */
  compact(): number {
    this.checkEpoch()
    const alive = this.alivePages()
    const dead = this.segments().filter((s) => !alive.has(s.page))
    if (!dead.length) return 0
    const have = new Set(this.mine.map((e) => e.id))
    for (const s of dead) {
      if (s.epoch !== this.epoch) continue // 清空之前留下的，直接删
      for (const e of s.events) {
        if (have.has(e.id)) continue
        have.add(e.id)
        this.mine.push(e)
      }
    }
    // 先把并好的写进自己这一段，写成功了才删原来的键：写失败时什么都不删
    if (!this.write().ok) return 0
    for (const s of dead) this.kv.removeItem(this.segKey(s.page))
    return dead.length
  }

  /** 已经确认存进账号的操作编号 */
  acked(): Set<string> {
    try {
      const v = JSON.parse(this.kv.getItem(this.ackKey) ?? '[]') as unknown
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    } catch {
      return new Set()
    }
  }

  /**
   * 记下这些已经存进账号。几个窗口同时记可能丢掉一部分记录，丢了的会被再发一次：
   * 服务器按操作编号去重，重发不会多出一条。
   */
  markAcked(ids: string[]) {
    if (!ids.length) return
    const set = this.acked()
    for (const id of ids) set.add(id)
    const known = new Set(this.all().map((e) => e.id))
    try {
      this.kv.setItem(this.ackKey, JSON.stringify([...set].filter((id) => known.has(id))))
    } catch {
      /* 写不进去就下次再发 */
    }
  }

  /** 清空这个档案在这台设备上的陪跑事件（所有窗口的），其他档案、其他账号不动 */
  clear() {
    const prefix = `${this.base}-seg-`
    const keys: string[] = []
    for (let i = 0; i < this.kv.length; i++) {
      const k = this.kv.key(i)
      if (k?.startsWith(prefix) || k === this.ackKey) keys.push(k)
    }
    for (const k of keys) this.kv.removeItem(k)
    this.epoch = `${this.now().getTime().toString(36)}-${this.page}`
    try {
      this.kv.setItem(this.epochKey, this.epoch)
    } catch {
      /* 忽略 */
    }
    this.mine = []
    this.unsaved = 0
  }

  /** 这个档案的陪跑事件大约占了多少字节 */
  bytes(): number {
    let n = 0
    const prefix = `${this.base}-`
    for (let i = 0; i < this.kv.length; i++) {
      const k = this.kv.key(i)
      if (k?.startsWith(prefix)) n += (this.kv.getItem(k)?.length ?? 0) * 2
    }
    return n
  }
}
