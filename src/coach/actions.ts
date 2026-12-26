import type { AppState, Task } from '../data/types'
import type { Action } from '../state/reducer'
import { classify } from './category'
import { newTracker, trackInput, type EditTracker, type InputKind } from './evidence'
import { ASSIST_MODES } from './modes'
import type { CoachEvent, CoachEventType, EventValue, FamilyOrUnknown, RoundEndStatus, StartMode } from './types'

/*
 * 把 V1 原有的操作翻译成陪跑事件（纯函数，Node 里可以测）。
 *
 * 一轮从原有的几个“开始做”入口开始：我来做（简洁视图）、卡住了、AI 先帮我做、专注模式，
 * 也就是派发 start_work 的地方。V1 原有的 work_started（“接触”）照旧记在行为记录里，含义不变；
 * 这里另外开一轮，之后的动手证据只来自这一轮里的有效编辑和明确自报。
 *
 * 一个页面同时可以有几轮（不同的事），每轮只由开始它的页面写。另一个窗口正在陪跑同一件事时，
 * 这里不再开第二轮（L06：同一件事不会被两个窗口重复计入）。
 */

/** 一轮超过这么久没有动静：按离开结束（隔了这么久又开始做同一件事，也开一轮新的） */
export const STALE_MS = 30 * 60_000

export interface OpenRound {
  round: string
  task: string
  seq: number
  startedAt: string
  lastAt: string
  edited: boolean
  pasted: boolean
  reported: boolean
  /** 每个输入框各算各的有效编辑 */
  trackers: Record<string, EditTracker>
  /** 暂停中：不按“30 分钟没动静”结束（P2） */
  paused?: boolean
  mode?: StartMode
  /** 已经记过的只记一次的事件（自拟第一步、本轮安静……） */
  once?: string[]
}

export interface Ctx {
  now: Date
  page: string
  /** 页面打开后经过的毫秒 */
  mono: number
  source: 'app' | 'demo'
  tz?: string
  newRoundId: () => string
  /** 本人对这件事选过的训练分类 */
  override: (taskId: string) => FamilyOrUnknown | null
  /** 按标题、规划分类推断训练分类（B09 回退时关掉） */
  classifier: boolean
  /** 这一轮开始时是否允许同步到账号 */
  sync: boolean
  /** 另一个还开着的窗口正在陪跑这件事 */
  busyElsewhere: (taskId: string) => boolean
}

export interface Planned {
  events: CoachEvent[]
  open: OpenRound[]
  /** 另一个窗口正在陪跑、这里没有开轮的那件事 */
  blocked?: string
  /** 这次结束的轮次，以及其中完成任务的那条事件（撤销完成时要更正它） */
  completed?: { task: string; round: string; event: string; nextSeq: number }
}

function make(o: OpenRound, type: CoachEventType, ctx: Ctx, data?: Record<string, EventValue>, suffix?: string): CoachEvent {
  const seq = o.seq++
  const at = ctx.now.toISOString()
  o.lastAt = at
  const e: CoachEvent = {
    id: `${o.round}:${suffix ?? seq}`,
    round: o.round,
    seq,
    type,
    at,
    offsetMin: -ctx.now.getTimezoneOffset(),
    page: ctx.page,
    mono: Math.round(ctx.mono),
    source: ctx.source,
  }
  if (ctx.tz) e.tz = ctx.tz
  if (data) e.data = data
  return e
}

const clone = (open: OpenRound[]): OpenRound[] => open.map((o) => ({ ...o, trackers: { ...o.trackers }, ...(o.once ? { once: [...o.once] } : {}) }))
const findTask = (s: AppState, id: string | null | undefined): Task | undefined => (id ? s.tasks.find((t) => t.id === id) : undefined)

export function startRound(task: Task, entry: string, ctx: Ctx, extra?: Record<string, EventValue>): { open: OpenRound; event: CoachEvent } {
  const at = ctx.now.toISOString()
  const o: OpenRound = { round: ctx.newRoundId(), task: task.id, seq: 0, startedAt: at, lastAt: at, edited: false, pasted: false, reported: false, trackers: {} }
  const cat = classify(task.title, task.category, ctx.override(task.id), ctx.classifier)
  const event = make(o, 'round_start', ctx, {
    task: task.id,
    entry,
    planning: task.category,
    family: cat.family,
    catSource: cat.source,
    catVersion: cat.version,
    sync: ctx.sync,
    ...extra,
  }, 'start')
  if (typeof extra?.mode === 'string') o.mode = extra.mode as StartMode
  return { open: o, event }
}

export type EndWhy = 'complete' | 'end' | 'park' | 'switch' | 'move' | 'idle' | 'restart' | 'load' | 'page' | 'swept' | 'handoff'

export function endRound(o: OpenRound, status: RoundEndStatus, why: EndWhy, ctx: Ctx, extra?: Record<string, EventValue>): CoachEvent {
  return make(o, 'round_end', ctx, { status, why, ...extra }, 'end')
}

/** 一次 V1 操作（派发前后的状态都在）对应的陪跑事件 */
export function planForAction(openIn: OpenRound[], prev: AppState, a: Action, next: AppState, ctx: Ctx): Planned {
  let open = clone(openIn)
  const events: CoachEvent[] = []
  const of = (taskId: string | null | undefined) => (taskId ? open.find((o) => o.task === taskId) : undefined)
  const close = (o: OpenRound, status: RoundEndStatus, why: EndWhy) => {
    events.push(endRound(o, status, why, ctx))
    open = open.filter((x) => x !== o)
  }
  let blocked: string | undefined
  let completed: Planned['completed']

  switch (a.type) {
    case 'start_work': {
      const task = findTask(next, a.taskId)
      if (!task || task.status === 'done') break
      let o = of(task.id)
      if (o && ctx.now.getTime() - Date.parse(o.lastAt) > STALE_MS) {
        close(o, 'left', 'restart')
        o = undefined
      }
      if (!o) {
        if (ctx.busyElsewhere(task.id)) {
          blocked = task.id
          break
        }
        const s = startRound(task, a.via, ctx)
        o = s.open
        open.push(o)
        events.push(s.event)
      }
      if (a.via === 'stuck') events.push(make(o, 'help_request', ctx, { via: 'stuck' }))
      break
    }
    case 'set_adjust': {
      const o = of(a.taskId)
      if (o && a.adjust) events.push(make(o, 'help_reason', ctx, { reason: a.adjust.reason }))
      break
    }
    case 'set_energy': {
      const o = a.via === 'stuck' ? of(a.taskId) : undefined
      if (o) events.push(make(o, 'help_reason', ctx, { reason: 'tired' }))
      break
    }
    case 'draft_ready': {
      const o = of(a.taskId)
      if (o) events.push(make(o, 'ai_draft', ctx))
      break
    }
    case 'toggle_step': {
      const o = of(a.taskId)
      const before = findTask(prev, a.taskId)?.stepsDone ?? []
      const after = findTask(next, a.taskId)?.stepsDone ?? []
      if (o && !o.reported && !before.includes(a.index) && after.includes(a.index)) {
        o.reported = true
        events.push(make(o, 'self_report', ctx, { via: 'step' }, 'report'))
      }
      break
    }
    case 'confirm_small': {
      const o = of(a.taskId)
      if (o && !o.reported) {
        o.reported = true
        events.push(make(o, 'self_report', ctx, { via: 'small_step' }, 'report'))
      }
      break
    }
    case 'complete_task': {
      const o = of(a.taskId)
      const was = findTask(prev, a.taskId)
      if (o && was && was.status !== 'done' && findTask(next, a.taskId)?.status === 'done') {
        const e = make(o, 'task_complete', ctx)
        events.push(e)
        close(o, 'completed', 'complete')
        completed = { task: a.taskId, round: o.round, event: e.id, nextSeq: o.seq }
      }
      break
    }
    case 'set_focus': {
      const o = prev.focusTaskId !== a.taskId ? of(prev.focusTaskId) : undefined
      if (o) close(o, 'left', 'switch')
      break
    }
    case 'move': {
      const o = a.bucket !== 'plan' ? of(a.id) : undefined
      if (o) close(o, 'left', 'move')
      break
    }
    case 'load': {
      // 整份换掉（撤销、换成别的窗口的新版本、切换演示场景）：事情不在了的轮次按离开结束
      for (const o of [...open]) if (!findTask(next, o.task)) close(o, 'left', 'load')
      break
    }
  }
  return { events, open, blocked, completed }
}

/** 在某个输入框里的一次输入：第一次有效编辑、第一次粘贴各记一条 */
export function planInput(openIn: OpenRound[], taskId: string, target: string, kind: InputKind, value: string, ctx: Ctx): Planned {
  const open = clone(openIn)
  const o = open.find((x) => x.task === taskId)
  if (!o) return { events: [], open }
  const events: CoachEvent[] = []
  if (kind === 'paste' && !o.pasted) {
    o.pasted = true
    events.push(make(o, 'paste', ctx, { target }, 'paste'))
  }
  const had = o.trackers[target]
  if (!had) {
    // 没先记下输入框里原有的内容：这一次只当作基准，不知道其中哪些是刚敲的
    o.trackers[target] = newTracker(value)
    return { events, open }
  }
  const t = (o.trackers[target] = { ...had, typed: [...had.typed] })
  if (trackInput(t, kind, value) && !o.edited) {
    o.edited = true
    events.push(make(o, 'edit', ctx, { target, input: kind }, 'edit'))
  }
  return { events, open }
}

/** 输入框打开时先记下里面已有的内容：程序填进去的草稿、示例不算本人敲的字 */
export function primeInput(openIn: OpenRound[], taskId: string, target: string, value: string): OpenRound[] {
  const open = clone(openIn)
  const o = open.find((x) => x.task === taskId)
  if (o && !o.trackers[target]) o.trackers[target] = newTracker(value)
  return open
}

/** 明确说“我已经动手了”（线下的事也能记） */
export function planReport(openIn: OpenRound[], taskId: string, ctx: Ctx): Planned {
  const open = clone(openIn)
  const o = open.find((x) => x.task === taskId)
  if (!o || o.reported) return { events: [], open }
  o.reported = true
  return { events: [make(o, 'self_report', ctx, { via: 'button' }, 'report')], open }
}

/**
 * 结束这个页面里的轮次：taskId 不给就是全部。
 * 关页面时（why = page）：最近 30 分钟里还有动静的按中断结束（之后的情况看不到）；早就没动静的按离开结束。
 */
export function planEnd(openIn: OpenRound[], taskId: string | null, status: RoundEndStatus, why: EndWhy, ctx: Ctx): Planned {
  const open = clone(openIn)
  const events: CoachEvent[] = []
  const rest: OpenRound[] = []
  for (const o of open) {
    if (taskId !== null && o.task !== taskId) {
      rest.push(o)
      continue
    }
    const idle = ctx.now.getTime() - Date.parse(o.lastAt) > STALE_MS
    events.push(idle && why === 'page' ? endRound(o, 'left', 'idle', ctx) : endRound(o, status, why, ctx))
  }
  return { events, open: rest }
}

/** 这个页面里超过 30 分钟没有动静的轮次，按离开结束 */
export function planIdle(openIn: OpenRound[], ctx: Ctx): Planned {
  const open = clone(openIn)
  const events: CoachEvent[] = []
  const rest: OpenRound[] = []
  for (const o of open) {
    if (!o.paused && ctx.now.getTime() - Date.parse(o.lastAt) > STALE_MS) events.push(endRound(o, 'left', 'idle', ctx))
    else rest.push(o)
  }
  return { events, open: rest }
}

/* ---------------- P2：本轮面板 ---------------- */

export interface BeginOpts {
  mode: StartMode
  /** round：已有的事打开本轮面板；quick：首页直接开始新建的临时事项 */
  entry: 'round' | 'quick'
  /** 续做：从稍后做接着做、刷新后接着做。带上原来那一轮的编号，不算一次新的启动 */
  parent?: string
  resume?: boolean
  effort?: 'easy' | 'normal' | 'hard'
  /** 带着上次留下的一步（续做提示）开始 */
  resumeHint?: boolean
  /** 接手另一个窗口里的这一轮：不因为“另一个窗口正在做”而不开 */
  force?: boolean
  /** 刷新、接手后接着记：屏幕上还是原来那条提示，不算新显示了一次提示（旧提示不补发，C16） */
  replay?: boolean
  /** 接着记的时候这一轮正暂停着：不按“30 分钟没动静”结束 */
  paused?: boolean
  /** 自适应陪跑（P4）：决策快照，和计划在第几毫秒提示（全程安静没有） */
  decision?: Record<string, EventValue>
  plannedMs?: number | null
  /** 计划提示的方式（self / direct / guide） */
  plannedKind?: string
}

/**
 * 打开本轮面板。这个页面里这件事已经有一轮开着（例如刚点过“卡住了”），就接着用这一轮，只记换了起步方式；
 * 没有就开一轮新的。一开始就给了具体动作的方式（给我一步、逐步引导）、带着续做提示的，记一条提示已显示
 */
export function planBegin(openIn: OpenRound[], task: Task, opts: BeginOpts, ctx: Ctx): Planned & { round?: string } {
  let open = clone(openIn)
  const events: CoachEvent[] = []
  let o = open.find((x) => x.task === task.id)
  if (o && ctx.now.getTime() - Date.parse(o.lastAt) > STALE_MS && !o.paused) {
    events.push(endRound(o, 'left', 'restart', ctx))
    open = open.filter((x) => x !== o)
    o = undefined
  }
  if (o && opts.parent) {
    // 续做要开新的一轮（带父轮）：这里还开着的那一轮先按离开结束
    events.push(endRound(o, 'left', 'restart', ctx))
    open = open.filter((x) => x !== o)
    o = undefined
  }
  if (o) {
    if (o.mode !== opts.mode) {
      o.mode = opts.mode
      events.push(make(o, 'mode_set', ctx, { mode: opts.mode }))
    }
  } else {
    if (!opts.force && ctx.busyElsewhere(task.id)) return { events, open, blocked: task.id }
    const extra: Record<string, EventValue> = { mode: opts.mode }
    if (opts.parent) extra.parent = opts.parent
    if (opts.resume) extra.resume = true
    if (opts.effort) extra.effort = opts.effort
    const s = startRound(task, opts.entry, ctx, extra)
    o = s.open
    open.push(o)
    events.push(s.event)
  }
  if (opts.paused) o.paused = true
  if (opts.decision && !opts.replay) {
    // 快照只写一次（固定编号）；计划提示不算曝光，真正显示时另记 hint_shown（G06）
    if (!o.once?.includes('decision')) {
      o.once = [...(o.once ?? []), 'decision']
      events.push(make(o, 'decision', ctx, opts.decision, 'decision'))
      if (opts.plannedMs != null) events.push(make(o, 'hint_planned', ctx, { kind: opts.plannedKind ?? 'direct', ms: opts.plannedMs }, 'planned'))
    }
  }
  if (!opts.replay && ASSIST_MODES.has(opts.mode)) events.push(make(o, 'hint_shown', ctx, { kind: opts.mode }))
  if (!opts.replay && opts.resumeHint) events.push(make(o, 'hint_shown', ctx, { kind: 'resume' }))
  return { events, open, round: o.round }
}

/** 这一轮里的一条普通事件。once 给了就只记一次（固定编号，两个窗口、两次重试都只算一条） */
export function planEvent(openIn: OpenRound[], taskId: string, type: CoachEventType, ctx: Ctx, data?: Record<string, EventValue>, once?: string): Planned {
  const open = clone(openIn)
  const o = open.find((x) => x.task === taskId)
  if (!o) return { events: [], open }
  if (once) {
    if (o.once?.includes(once)) return { events: [], open }
    o.once = [...(o.once ?? []), once]
  }
  if (type === 'pause') o.paused = true
  if (type === 'unpause') o.paused = false
  return { events: [make(o, type, ctx, data, once)], open }
}

/**
 * 本人结束这一轮：ended 是“结束本轮”，parked 是“稍后继续”。任务状态不变，步骤不会被勾掉（C06、C17）。
 * extra 里是专注时长、提示量评价、有没有留话这类数字和枚举，不放文字
 */
export function planFinish(openIn: OpenRound[], taskId: string, status: 'ended' | 'parked', ctx: Ctx, extra: Record<string, EventValue> = {}): Planned {
  const open = clone(openIn)
  const o = open.find((x) => x.task === taskId)
  if (!o) return { events: [], open }
  return { events: [endRound(o, status, status === 'ended' ? 'end' : 'park', ctx, extra)], open: open.filter((x) => x !== o) }
}
