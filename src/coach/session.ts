import type { AppState } from '../data/types'
import type { Action } from '../state/reducer'
import type { KV } from './log'
import type { HelpReason } from './modes'
import type { StartMode } from './types'

/*
 * “本轮”面板在这台设备上的存法（P2）：正在进行的这一轮、稍后做队列、每件事的随手写草稿。
 *
 * 只存在这台设备上（按身份分开的 localStorage 键），不进整份任务快照、不进行为记录、不上传：
 * 随手写的文字、给下次的留话、自拟的第一步都是正文（L05）。陪跑事件（coach/log.ts）里只有它们“有没有”，没有文字。
 *
 * 任务快照的每个字段都对应数据库里的一列，旧版本页面整份保存时会把不认识的列清空，所以队列和草稿不放进 Task。
 * 队列以任务编号去重（同名的两件事是两项），改名不换编号；事情本身在哪个分组、哪个阶段照旧由任务决定。
 *
 * 每次改动都是“读最新的 → 改 → 写回去，修订号加 1”。正在进行的这一轮只归一个页面（page）写：
 * 另一个窗口要接着做，先“接手”（换成自己的页面编号），原来的页面发现不归自己了就不再写正文，
 * 来不及停下写进来的那份另存为备选草稿，两份都留着让本人选（C16）。
 */

export interface Session {
  /** 这件事的任务编号 */
  task: string
  /** 开始时的标题（只用来显示：事情被删了也看得出是哪件） */
  title: string
  mode: StartMode
  /** 这一轮现在对应的陪跑轮次编号；刷新、接手之后会换成一轮续做（带父轮） */
  round?: string
  /** 这次会话经过的所有轮次编号（第一个是最初那一轮） */
  rounds: string[]
  /** 本轮从续做开始（从稍后做接着做）：不是一次新的启动 */
  resumed: boolean
  /** 写的页面 */
  page: string
  /** 开始的时间（钟表毫秒） */
  at: number
  /** 之前几段累计的专注毫秒（不算暂停、切到后台、页面关着的时间） */
  activeMs: number
  /** 现在这一轮（续做时换了轮次）开始时，会话已经累计的专注毫秒：结束事件只记这一轮的专注时长 */
  roundBase?: number
  /** 这一段从什么时候开始算；暂停、切到后台、页面关着时是 null */
  runningSince: number | null
  /** 暂停的时刻（没暂停是 null） */
  pausedAt: number | null
  /** 逐步引导到第几个小动作（0–2） */
  guide: number
  myStep: string
  text: string
  cursor: number
  help: number
  reason?: HelpReason
  /** 缺少材料：缺什么（只在本机） */
  missing?: string
  quiet: boolean
  /** 上次留下的一步（续做提示） */
  resume?: string
  /** 限时尝试（十分钟、三十秒……）：从什么时候开始、几分钟 */
  trial?: { at: number; minutes: number; reason: string }
  effort?: 'easy' | 'normal' | 'hard'
  /** 自适应陪跑（P4）：这次会话选中的方案（编号）和理由代码；提示有没有显示过 */
  auto?: { arm: number; reason: string; prefix?: string; poolWait?: number; shown?: boolean; cancelled?: boolean }
  /**
   * P5：这一轮里 AI 给的临时建议（只在本机，不进任务、不上传）：一步、三小步、针对某个卡点换的办法，以及来自哪个服务。
   * 不改正式的步骤清单；本人确认“写进步骤清单”才会写回（F07）
   */
  ai?: { step?: string; steps?: string[]; tip?: string; tipFor?: HelpReason; by?: string }
}

export interface QueueItem {
  task: string
  /** 放进来时的标题（只用来显示） */
  title: string
  at: string
  /** 下次从哪接着做（只在本机） */
  resume?: string
}

export interface TaskDraft {
  text: string
  cursor: number
  at: string
  /** 结束本轮时给下次的留话 */
  next?: string
  /** 最近一轮的陪跑轮次编号（接着做时作为父轮） */
  lastRound?: string
  /** 另一个窗口同时写下、没合进来的那一份：两份都留着，让本人选 */
  alt?: { text: string; at: string }
}

export interface RoundData {
  v: 1
  rev: number
  session: Session | null
  queue: QueueItem[]
  drafts: Record<string, TaskDraft>
}

export const emptyRoundData = (): RoundData => ({ v: 1, rev: 0, session: null, queue: [], drafts: {} })

function isData(x: unknown): x is RoundData {
  const d = x as Partial<RoundData> | null
  return !!d && d.v === 1 && typeof d.rev === 'number' && Array.isArray(d.queue) && !!d.drafts && typeof d.drafts === 'object'
}

export function readRoundData(kv: KV, key: string): RoundData {
  try {
    const d = JSON.parse(kv.getItem(key) ?? 'null') as unknown
    if (isData(d)) return { ...emptyRoundData(), ...d }
  } catch {
    /* 读不到就是空的 */
  }
  return emptyRoundData()
}

export type CommitResult = { ok: true; data: RoundData } | { ok: false; data: RoundData; error: 'quota' | 'unavailable' }

export class RoundStore {
  private kv: KV
  readonly key: string

  constructor(kv: KV, key: string) {
    this.kv = kv
    this.key = key
  }

  read(): RoundData {
    return readRoundData(this.kv, this.key)
  }

  /** 读最新的 → 改 → 写回去。fn 返回 false 表示不用写 */
  commit(fn: (d: RoundData) => void | false): CommitResult {
    const d = this.read()
    if (fn(d) === false) return { ok: true, data: d }
    d.rev++
    try {
      this.kv.setItem(this.key, JSON.stringify(d))
      return { ok: true, data: d }
    } catch (e) {
      const name = (e as { name?: string }).name
      return { ok: false, data: d, error: name === 'QuotaExceededError' ? 'quota' : 'unavailable' }
    }
  }

  clear() {
    try {
      this.kv.removeItem(this.key)
    } catch {
      /* 忽略 */
    }
  }
}

/* ---------------- 时间：专注时长和五分钟观察 ---------------- */

/** 到 now 为止的专注毫秒数（不算暂停、切到后台和页面关着的时间）。钟表倒退时不会变成负数 */
export function elapsed(s: Pick<Session, 'activeMs' | 'runningSince'>, now: number) {
  return Math.max(0, s.activeMs + (s.runningSince !== null ? Math.max(0, now - s.runningSince) : 0))
}

/** 停下这一段计时（暂停、切到后台、关页面） */
export function stopClock(s: Session, now: number) {
  if (s.runningSince === null) return
  s.activeMs = elapsed(s, now)
  s.runningSince = null
}

/** 接着计时（继续、回到前台、重新打开）。暂停中不计 */
export function startClock(s: Session, now: number) {
  if (s.runningSince !== null || s.pausedAt !== null) return
  s.runningSince = now
}

export function pause(s: Session, now: number) {
  if (s.pausedAt !== null) return
  stopClock(s, now)
  s.pausedAt = now
}

export function unpause(s: Session, now: number) {
  if (s.pausedAt === null) return
  s.pausedAt = null
  startClock(s, now)
}

/* ---------------- 稍后做队列（B08） ---------------- */

/** 放进稍后做：同一件事只有一项（按任务编号，不按标题）。已经在队列里就更新续做提示，不重复 */
export function queueAdd(d: RoundData, item: Omit<QueueItem, 'at'> & { at?: string }, now = new Date()) {
  const had = d.queue.find((q) => q.task === item.task)
  if (had) {
    if (item.resume) had.resume = item.resume
    had.title = item.title
    return false
  }
  d.queue.unshift({ task: item.task, title: item.title, at: item.at ?? now.toISOString(), ...(item.resume ? { resume: item.resume } : {}) })
  return true
}

/** 移出队列：只动队列，事情本身、它的预约、草稿和所在阶段都不变 */
export function queueRemove(d: RoundData, task: string) {
  const n = d.queue.length
  d.queue = d.queue.filter((q) => q.task !== task)
  return d.queue.length !== n
}

/** 删掉这件事在这台设备上的续做记录（草稿、留话），不删事情本身，也不移出队列 */
export function dropDraft(d: RoundData, task: string) {
  const q = d.queue.find((x) => x.task === task)
  if (q) delete q.resume
  if (!(task in d.drafts)) return false
  delete d.drafts[task]
  return true
}

/* ---------------- 正在进行的这一轮 ---------------- */

export interface NewSession {
  task: string
  title: string
  mode: StartMode
  round?: string
  page: string
  now: number
  resumed?: boolean
  parent?: string
  effort?: Session['effort']
}

/** 开一个新的会话：带上这件事在本机留着的草稿和续做提示（不覆盖，接着写） */
export function newSession(d: RoundData, o: NewSession): Session {
  const draft = d.drafts[o.task]
  const queued = d.queue.find((q) => q.task === o.task)
  return {
    task: o.task,
    title: o.title,
    mode: o.mode,
    round: o.round,
    rounds: o.round ? [o.round] : [],
    resumed: !!o.resumed,
    page: o.page,
    at: o.now,
    activeMs: 0,
    runningSince: o.now,
    pausedAt: null,
    guide: 0,
    myStep: '',
    text: draft?.text ?? '',
    cursor: Math.min(draft?.cursor ?? (draft?.text.length ?? 0), draft?.text.length ?? 0),
    help: 0,
    quiet: false,
    resume: queued?.resume ?? draft?.next,
    effort: o.effort,
  }
}

/** 会话结束（结束本轮、稍后继续、完成）：文字留在这件事的草稿里，下次接着写 */
export function closeSession(d: RoundData, extra: { next?: string } = {}, now = new Date()) {
  const s = d.session
  if (!s) return null
  const had = d.drafts[s.task]
  if (s.text.trim() || had || extra.next) {
    d.drafts[s.task] = {
      ...had,
      text: s.text,
      cursor: Math.min(s.cursor, s.text.length),
      at: now.toISOString(),
      lastRound: s.round ?? had?.lastRound,
      ...(extra.next !== undefined ? { next: extra.next || undefined } : {}),
    }
    if (!d.drafts[s.task].next) delete d.drafts[s.task].next
  }
  d.session = null
  return s
}

/**
 * 写正文。不归这个页面写了（被别的窗口接手）、或者已经换成别的事：这份另存为备选草稿，不盖掉对方的。
 * 返回 'saved' / 'alt'（另存了）/ 'same'（内容一样，不用存）
 */
export function writeText(d: RoundData, page: string, task: string, text: string, cursor: number, now = new Date()): 'saved' | 'alt' | 'same' {
  const s = d.session
  if (s && s.task === task && s.page === page) {
    if (s.text === text && s.cursor === cursor) return 'same'
    s.text = text
    s.cursor = Math.min(cursor, text.length)
    return 'saved'
  }
  const current = s && s.task === task ? s.text : (d.drafts[task]?.text ?? '')
  if (current === text) return 'same'
  const had = d.drafts[task]
  d.drafts[task] = had ? { ...had, alt: { text, at: now.toISOString() } } : { text: current, cursor: current.length, at: now.toISOString(), alt: { text, at: now.toISOString() } }
  return 'alt'
}

/** 有两份草稿时选一份：keep 留现在这份（丢掉备选），alt 换成备选那份 */
export function chooseAlt(d: RoundData, task: string, pick: 'keep' | 'alt') {
  const dr = d.drafts[task]
  if (!dr?.alt) return false
  if (pick === 'alt') {
    if (d.session?.task === task) {
      d.session.text = dr.alt.text
      d.session.cursor = Math.min(d.session.cursor, dr.alt.text.length)
    } else {
      dr.text = dr.alt.text
      dr.cursor = Math.min(dr.cursor, dr.alt.text.length)
    }
  }
  delete dr.alt
  return true
}

/**
 * 派发了一个操作之后，正在进行的这一轮要不要收起（文字存成草稿）：
 *   done      这件事完成了（同时移出稍后做）
 *   switched  当前行动换成了别的事（A09：切换前保存正在写的内容，结束旧的计时）
 *   moved     事情挪出了规划（放到稍后考虑、维持安排、归档）
 *   gone      整份换掉之后这件事不在了（撤销、换成别的窗口的新版本）
 */
export function sessionEnds(prev: AppState, a: Action, next: AppState, task: string): 'done' | 'switched' | 'moved' | 'gone' | null {
  const t = next.tasks.find((x) => x.id === task)
  if (a.type === 'complete_task' && a.taskId === task && t?.status === 'done') return 'done'
  if (a.type === 'set_focus' && prev.focusTaskId === task && a.taskId !== task) return 'switched'
  if (a.type === 'move' && a.id === task && a.bucket !== 'plan') return 'moved'
  if (a.type === 'load' && !t) return 'gone'
  return null
}
