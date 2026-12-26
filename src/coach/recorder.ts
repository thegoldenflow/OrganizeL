import type { AppState, Task } from '../data/types'
import type { Action } from '../state/reducer'
import { planBegin, planEnd, planEvent, planFinish, planForAction, planIdle, planInput, planReport, primeInput, type BeginOpts, type Ctx, type EndWhy, type OpenRound } from './actions'
import type { InputKind } from './evidence'
import type { CoachLog, KV, WriteResult } from './log'
import { projectRounds, taskOverride } from './rounds'
import type { CoachEvent, CoachEventType, EventValue, FamilyOrUnknown, Identity, Round, RoundEndStatus, StartMode } from './types'
import type { Cap } from './adaptive'

/*
 * 一个页面里的陪跑记录：拿着这个页面开着的轮次，把操作翻译成事件（coach/actions.ts）写进本机记录（coach/log.ts）。
 * store.tsx 在派发操作、输入、关页面时调用它；界面用 subscribe / version 跟着刷新。
 */

/** 每个身份在本机的陪跑设置 */
export interface CoachSettings {
  /** 记录陪跑轮次（关掉后不再记新的，已有的只读保留） */
  record: boolean
  /** 按标题、规划分类推断训练分类（关掉后只用本人选的） */
  classifier: boolean
  /** 账号：从什么时候开始允许同步（在这台设备上打开同步的时间） */
  syncFrom?: string
  /** 账号：打开同步之前就在这台设备上的轮次也上传 */
  includeEarlier?: boolean
  /** 默认起步方式（C14）。本轮面板上单次切换不改它 */
  mode?: StartMode
  /** 首页的“直接开始一件事”（B01 的回退：关掉后入口收起，已有的临时事项照旧在待整理） */
  quickStart?: boolean
  /** 进展页的“行动回顾”和七天里的启动轮次（P3 的回退：关掉后进展页回到原来的统计） */
  review?: boolean
  /** 自适应陪跑（P4）：看过说明、自己选择启用。关掉（false）后只剩五种固定方式 */
  autoOk?: boolean
  /** 自动帮助的上限（H07），默认 5（可以逐步引导） */
  cap?: Cap
  /** 随机探索（H10），默认关 */
  explore?: boolean
  /** P5：关掉陪跑里的 AI 建议（F09 的回退：只用内置建议，正在等的请求取消）。不影响发送许可本身 */
  aiOff?: boolean
  /** P6：日常的自适应策略版本：main 主线（默认，contextual.2）；ext 扩展（V2 1.3，H12–H16）。切回 main 就是 H15/H16 的回退 */
  policy?: 'main' | 'ext'
}

export const DEFAULT_SETTINGS: CoachSettings = { record: true, classifier: true, mode: 'direct', quickStart: true }

export function readSettings(kv: KV, key: string): CoachSettings {
  try {
    const v = JSON.parse(kv.getItem(key) ?? 'null') as Partial<CoachSettings> | null
    if (v && typeof v === 'object') return { ...DEFAULT_SETTINGS, ...v }
  } catch {
    /* 读不到用默认 */
  }
  return { ...DEFAULT_SETTINGS }
}

export function writeSettings(kv: KV, key: string, s: CoachSettings) {
  try {
    kv.setItem(key, JSON.stringify(s))
  } catch {
    /* 忽略 */
  }
}

export interface Clock {
  now: () => Date
  mono: () => number
}

export interface RecorderOptions {
  log: CoachLog
  identity: Identity
  clock: Clock
  settings: () => CoachSettings
  /** 现在开始的轮次是否允许同步到账号 */
  syncNow: () => boolean
  tz?: string
  newRoundId?: () => string
  /** 写进本机存储失败（空间不足等） */
  onWriteFail?: (r: WriteResult) => void
}

let roundSeq = 0
const defaultRoundId = () => `r-${Date.now().toString(36)}-${(roundSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`

export class CoachRecorder {
  private open: OpenRound[] = []
  private version = 0
  private listeners = new Set<() => void>()
  private cache: { version: number; events: CoachEvent[]; rounds: Round[]; conflicts: string[] } | null = null
  /** 完成任务时记下的那条事件：撤销完成时更正它 */
  private completed = new Map<string, { round: string; event: string; nextSeq: number }>()
  lastWrite: WriteResult = { ok: true }
  /** 这个页面已经收尾（关页面、退出登录、切换档案）：之后什么都不再写 */
  private closed = false

  private o: RecorderOptions

  constructor(o: RecorderOptions) {
    this.o = o
  }

  get identity() {
    return this.o.identity
  }
  get log() {
    return this.o.log
  }

  /** 清空之后：这个页面开着的轮次也不要了 */
  reset() {
    this.open = []
    this.completed.clear()
    this.touch()
  }
  get page() {
    return this.o.log.page
  }

  private ctx(): Ctx {
    return {
      now: this.o.clock.now(),
      page: this.o.log.page,
      mono: this.o.clock.mono(),
      source: this.o.identity.scope === 'demo' ? 'demo' : 'app',
      tz: this.o.tz,
      newRoundId: this.o.newRoundId ?? defaultRoundId,
      override: (taskId) => taskOverride(this.events(), taskId),
      classifier: this.o.settings().classifier,
      sync: this.o.syncNow(),
      busyElsewhere: (taskId) => this.busyElsewhere(taskId),
    }
  }

  private write(events: CoachEvent[]) {
    if (!events.length || this.closed) return
    this.lastWrite = this.o.log.append(events)
    if (!this.lastWrite.ok) this.o.onWriteFail?.(this.lastWrite)
    this.touch()
  }

  /** 本机记录变了（自己写的，或别的窗口写的）：界面重新算 */
  touch() {
    this.version++
    for (const l of this.listeners) l()
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  getVersion = () => this.version

  events(): CoachEvent[] {
    return this.snapshot().events
  }
  rounds(): Round[] {
    return this.snapshot().rounds
  }
  conflicts(): string[] {
    return this.snapshot().conflicts
  }
  private snapshot() {
    if (this.cache?.version !== this.version) {
      const events = this.o.log.all()
      const { rounds, conflicts } = projectRounds(events)
      this.cache = { version: this.version, events, rounds, conflicts }
    }
    return this.cache
  }

  /** 另一个还开着的窗口有没有正在进行的、同一件事的轮次 */
  busyElsewhere(taskId: string) {
    const alive = this.o.log.alivePages()
    return this.rounds().some((r) => r.task === taskId && r.status === 'open' && r.page !== this.page && alive.has(r.page))
  }

  isOpen(taskId: string) {
    return this.open.some((o) => o.task === taskId)
  }
  /** 这个页面里这件事的这一轮已经有动手证据（有效编辑或自报） */
  started(taskId: string) {
    const o = this.open.find((x) => x.task === taskId)
    return !!o && (o.edited || o.reported)
  }

  /** 派发了一个 V1 操作。返回被另一个窗口占着、这里没开轮的那件事 */
  onAction(prev: AppState, a: Action, next: AppState): string | undefined {
    if (!this.o.settings().record) return
    const p = planForAction(this.open, prev, a, next, this.ctx())
    this.open = p.open
    if (p.completed) this.completed.set(p.completed.task, p.completed)
    this.write(p.events)
    return p.blocked
  }

  /** 输入框打开时：里面已有的内容（程序填的）不算本人敲的 */
  prime(taskId: string, target: string, value: string) {
    this.open = primeInput(this.open, taskId, target, value)
  }

  input(taskId: string, target: string, kind: InputKind, value: string) {
    if (!this.o.settings().record) return
    const p = planInput(this.open, taskId, target, kind, value, this.ctx())
    this.open = p.open
    this.write(p.events)
  }

  /** 这个页面里这件事开着的那一轮的编号 */
  roundOf(taskId: string): string | undefined {
    return this.open.find((o) => o.task === taskId)?.round
  }

  /**
   * 打开本轮面板（P2）。返回这一轮的编号；记录关着、或另一个窗口正在做这件事时返回 blocked。
   * 记录关着时照样能用面板，只是不记陪跑事件
   */
  begin(task: Task, opts: BeginOpts): { round?: string; blocked?: boolean } {
    if (!this.o.settings().record) return {}
    const p = planBegin(this.open, task, opts, this.ctx())
    this.open = p.open
    this.write(p.events)
    return p.blocked ? { blocked: true } : { round: p.round }
  }

  /** 本轮里的一条事件：暂停、继续、自拟第一步、限时尝试、本轮安静、切到后台、逐步引导的下一步、求助 */
  event(taskId: string, type: CoachEventType, data?: Record<string, EventValue>, once?: string) {
    if (!this.o.settings().record) return
    const p = planEvent(this.open, taskId, type, this.ctx(), data, once)
    this.open = p.open
    this.write(p.events)
  }

  /** 本人结束这一轮：结束本轮（ended）或稍后继续（parked） */
  finish(taskId: string, status: 'ended' | 'parked', extra: Record<string, EventValue> = {}) {
    const p = planFinish(this.open, taskId, status, this.ctx(), extra)
    this.open = p.open
    this.write(p.events)
  }

  /**
   * 回顾里的更正（P3）：更正“前五分钟动手了吗”、撤销某次更正、改提示量、撤回或重新纳入学习。
   * 不改原来的事件，只追加；可以写给已经结束、别的页面开的轮次。演示账号照样记（来源是 demo，不参与训练）
   */
  review(round: string, type: 'outcome_fix' | 'fix_undo' | 'burden_fix' | 'learn_set', data?: Record<string, EventValue>, corrects?: string) {
    const ctx = this.ctx()
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const e: CoachEvent = {
      id: `${round}:${type}-${stamp}`,
      round,
      // 排在这一轮所有事件（包括补写的中断结束）之后
      seq: 2_000_000,
      type,
      at: ctx.now.toISOString(),
      offsetMin: -ctx.now.getTimezoneOffset(),
      page: ctx.page,
      mono: Math.round(ctx.mono),
      source: ctx.source,
      ...(ctx.tz ? { tz: ctx.tz } : {}),
      ...(data ? { data } : {}),
      ...(corrects ? { corrects } : {}),
    }
    this.write([e])
    return e.id
  }

  /** 这一轮在这个页面里是不是暂停着 */
  isPaused(taskId: string) {
    return !!this.open.find((o) => o.task === taskId)?.paused
  }

  /** “我已经动手了”。没有开着的轮次时返回 false */
  report(taskId: string): boolean {
    if (!this.o.settings().record) return false
    const p = planReport(this.open, taskId, this.ctx())
    this.open = p.open
    this.write(p.events)
    return p.events.length > 0 || this.started(taskId)
  }

  end(taskId: string | null, status: RoundEndStatus, why: EndWhy) {
    const p = planEnd(this.open, taskId, status, why, this.ctx())
    this.open = p.open
    this.write(p.events)
  }

  /** 定时：这个页面里很久没动静的轮次按离开结束 */
  endIdle() {
    const p = planIdle(this.open, this.ctx())
    this.open = p.open
    this.write(p.events)
  }

  /** 撤销了刚才的完成：追加一条更正，原来那条留着 */
  undoComplete(taskId: string) {
    const c = this.completed.get(taskId)
    if (!c) return
    this.completed.delete(taskId)
    const ctx = this.ctx()
    this.write([
      {
        id: `${c.round}:undo`,
        round: c.round,
        seq: c.nextSeq,
        type: 'complete_undo',
        at: ctx.now.toISOString(),
        offsetMin: -ctx.now.getTimezoneOffset(),
        page: ctx.page,
        mono: Math.round(ctx.mono),
        source: ctx.source,
        corrects: c.event,
        ...(ctx.tz ? { tz: ctx.tz } : {}),
      },
    ])
  }

  /**
   * 改训练分类（B09）。默认只影响这件事现在和以后的轮次；history 里列出的旧轮次是本人明确要一起改的。
   */
  fixCategory(taskId: string, family: FamilyOrUnknown, history: string[] = []) {
    const ctx = this.ctx()
    const base = { offsetMin: -ctx.now.getTimezoneOffset(), page: ctx.page, mono: Math.round(ctx.mono), source: ctx.source, ...(ctx.tz ? { tz: ctx.tz } : {}) }
    const at = ctx.now.toISOString()
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const open = this.open.find((o) => o.task === taskId)
    const events: CoachEvent[] = [
      { id: `cat-${stamp}`, round: open?.round ?? `task-${taskId}`, seq: 0, type: 'category_fix', at, ...base, data: { task: taskId, family, scope: 'current' } },
    ]
    // 正在进行的这一轮也按新分类算：作为这一轮的历史更正
    const rounds = new Set(history)
    if (open) rounds.add(open.round)
    for (const r of rounds) events.push({ id: `cat-${stamp}-${r}`, round: r, seq: 0, type: 'category_fix', at, ...base, data: { task: taskId, family, scope: 'history' } })
    this.write(events)
  }

  /**
   * 打开页面时、以及之后定时：已经不在了的页面留下的、没结束的轮次，补一条“中断”结束。
   * 结束事件的编号是固定的，几个窗口同时补也只算一条。
   */
  sweep() {
    const alive = this.o.log.alivePages()
    const stale = this.rounds().filter((r) => r.status === 'open' && !alive.has(r.page))
    if (!stale.length) return 0
    const ctx = this.ctx()
    this.write(
      stale.map((r) => ({
        id: `${r.id}:end`,
        round: r.id,
        seq: 1_000_000,
        type: 'round_end' as const,
        at: ctx.now.toISOString(),
        offsetMin: -ctx.now.getTimezoneOffset(),
        page: ctx.page,
        mono: Math.round(ctx.mono),
        source: r.source,
        data: { status: 'interrupted', why: 'swept' },
        ...(ctx.tz ? { tz: ctx.tz } : {}),
      })),
    )
    return stale.length
  }

  /** 关页面：这个页面开着的轮次都按中断结束，并标上这一段已经没人写了 */
  get isClosed() {
    return this.closed
  }

  /** 从浏览器缓存里回到这一页：页面又活了，之后的操作照常记（关页面时开着的轮次已经按中断结束） */
  reopen() {
    this.closed = false
  }

  closePage() {
    if (this.closed) return
    this.end(null, 'interrupted', 'page')
    this.o.log.close()
    this.closed = true
  }
}
