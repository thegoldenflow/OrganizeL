import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppState, Task } from '../data/types'
import { storageKey } from '../lib/account'
import type { Action } from '../state/reducer'
import type { KV } from './log'
import { familyOf, type HelpReason } from './modes'
import { ARMS } from './adaptive'
import { decide, type AutoSettings } from './autopilot'
import { contextOf } from './model'
import { taskOverride } from './rounds'
import type { CoachRecorder } from './recorder'
import {
  RoundStore,
  chooseAlt,
  closeSession,
  dropDraft,
  elapsed,
  newSession,
  pause,
  queueAdd,
  queueRemove,
  sessionEnds,
  startClock,
  stopClock,
  unpause,
  writeText,
  type RoundData,
  type Session,
} from './session'
import type { Burden, StartMode } from './types'
import { applyAi, type AiKind, type AiResult } from './ai'

/*
 * 把“本轮”面板接进页面（store.tsx 里调用一次）：开始、暂停、续做、结束、稍后做队列，
 * 刷新或从另一个窗口打开时接着做（C16）。陪跑事件交给记录器（coach/recorder.ts），文字只存在本机（coach/session.ts）。
 */

/** 切到后台超过这么久才记一条“看不到的那段” */
const AWAY_MIN_MS = 3000

export type BeginResult = 'started' | 'blocked' | 'busy' | 'missing'

export interface RoundApi {
  data: RoundData
  session: Session | null
  page: string
  /** 正在进行的这一轮归这个页面写 */
  mine: boolean
  /** 正在进行的这一轮在另一个还开着的窗口里 */
  elsewhere: boolean
  /**
   * 打开本轮面板。在稍后做里、上次稍后继续过的事默认是续做（带父轮，不算新的一次开始）；
   * fresh 是明确的“从头再做一次”，开一轮新的观察
   */
  begin: (taskId: string, opts?: { mode?: StartMode; fresh?: boolean; effort?: Session['effort']; entry?: 'round' | 'quick' }) => BeginResult
  /** 自适应陪跑：这一轮的提示到点了，显示出来（每轮最多一次） */
  showAuto: () => void
  /** 关掉自适应：正在进行的这一轮的提示计划作废，之后重新打开也不补发（H08 的回退） */
  cancelAuto: () => void
  /** 首页直接开始一件事：用一次性的编号建一件待整理的事（双击、重试都只建一件），再开始本轮 */
  quickStart: (requestId: string, title: string, opts?: { mode?: StartMode; effort?: Session['effort'] }) => BeginResult
  /** 把一件新想到的事放进稍后做（同样用一次性的编号建在待整理） */
  quickLater: (requestId: string, title: string) => void
  /** 面板显示出来时调用：刷新、接手之后接着记（开一轮带父轮的续做） */
  attach: () => void
  /** 在这里接着做另一个窗口里的这一轮 */
  takeOver: () => void
  pause: () => void
  unpause: () => void
  setText: (text: string, cursor: number) => void
  setMyStep: (text: string) => void
  nextGuide: () => void
  setMode: (mode: StartMode) => void
  help: (reason: HelpReason) => void
  clearHelp: () => void
  setMissing: (text: string) => void
  setQuiet: (on: boolean) => void
  /**
   * P5：记一次 AI 建议的结果（只记种类和结果），拿到了就存进这一轮的临时建议（只换提示那一块，不动随手写）。
   * task 是请求发出时的那件事：这一轮已经换了一件事、结束了，迟到的结果直接丢掉
   */
  aiResult: (task: string, ask: AiKind, result: AiResult, reason?: HelpReason) => boolean
  /** P5：丢掉这一轮里 AI 给的临时建议，回到内置建议 */
  clearAi: () => void
  startTrial: (minutes: number, reason: string) => void
  endTrial: () => void
  /** 结束本轮（ended）或稍后继续（parked）。没有会话（原版的“我来做”）时只结束陪跑轮次、留话存进草稿 */
  finish: (taskId: string, kind: 'ended' | 'parked', opts?: { next?: string; burden?: Burden; queue?: boolean; resume?: string }) => void
  queueAdd: (taskId: string, resume?: string) => boolean
  queueRemove: (taskId: string) => void
  dropDraft: (taskId: string) => void
  chooseAlt: (taskId: string, pick: 'keep' | 'alt') => void
  /** 派发了一个操作之后：完成、换当前行动、挪走、整份换掉时，这一轮的文字存成草稿并收起 */
  onAction: (prev: AppState, a: Action, next: AppState) => void
  /** 清空当前档案、重置演示 */
  clear: () => void
}

interface Opts {
  recorder: CoachRecorder
  getState: () => AppState
  dispatch: (a: Action) => void
  startNow: (taskId: string) => void
  setNowView: (v: 'home' | 'round') => void
  defaultMode: () => StartMode
  toast: (text: string) => void
  /** 自适应陪跑的设置（上限、探索）和要不要按标题推断分类 */
  autoSettings: () => AutoSettings & { classifier: boolean }
}

export function useRound(o: Opts): RoundApi {
  const optsRef = useRef(o)
  optsRef.current = o
  const recorder = o.recorder
  const page = recorder.page
  const store = useMemo(() => new RoundStore(localStorage as KV, storageKey('round')), [])
  const [data, setData] = useState<RoundData>(() => store.read())
  const [aliveTick, setAliveTick] = useState(0)

  const commit = useCallback(
    (fn: (d: RoundData) => void | false) => {
      const r = store.commit(fn)
      if (!r.ok) optsRef.current.toast('这台设备的存储空间不够，本轮的文字没存上。清理一下浏览器空间再试')
      setData(r.data)
      return r.data
    },
    [store],
  )

  const taskOf = (id: string): Task | undefined => optsRef.current.getState().tasks.find((t) => t.id === id)

  const begin = useCallback<RoundApi['begin']>(
    (taskId, opts = {}) => {
      const { recorder: rec, defaultMode, startNow, setNowView } = optsRef.current
      const task = taskOf(taskId)
      if (!task || task.status === 'done') return 'missing'
      const d = store.read()
      if (d.session) {
        if (d.session.task !== taskId) return 'busy'
        if (d.session.page !== page && rec.log.alivePages().has(d.session.page)) return 'blocked'
        setNowView('round')
        return 'started'
      }
      const mode = opts.mode ?? defaultMode()
      const queued = d.queue.find((q) => q.task === taskId)
      const draft = d.drafts[taskId]
      // 放进稍后做、之前做过一轮的：接着做（续做，不是新的一次开始）。明确“从头再做一次”才开新的观察
      const parent = !opts.fresh && queued ? draft?.lastRound : undefined
      const hint = !opts.fresh && !!(queued?.resume ?? draft?.next)
      // 自适应陪跑：续做不学习，也不另做决定（V2：带续做线索的会话不提示）
      let auto: ReturnType<typeof decide> | null = null
      if (mode === 'auto' && !parent) {
        const s = optsRef.current.autoSettings()
        const family = familyOf(task, taskOverride(rec.events(), task.id), s.classifier)
        const draw = crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296
        auto = decide(rec.rounds(), rec.identity, family, contextOf(Date.now(), opts.effort), s, draw)
      }
      const r = rec.begin(task, {
        mode,
        entry: opts.entry ?? 'round',
        parent,
        resume: !!parent,
        effort: opts.effort,
        resumeHint: hint,
        ...(auto ? { decision: auto.data, plannedMs: auto.plannedMs, plannedKind: ARMS[auto.decision.arm].mode } : {}),
      })
      if (r.blocked) return 'blocked'
      commit((x) => {
        if (x.session) return false
        x.session = newSession(x, { task: taskId, title: task.title, mode, round: r.round, page, now: Date.now(), resumed: !!parent, effort: opts.effort })
        if (opts.fresh) delete x.session.resume
        if (auto)
          x.session.auto = {
            arm: auto.decision.arm,
            reason: auto.decision.reason,
            ...(auto.decision.prefix ? { prefix: auto.decision.prefix } : {}),
            ...(auto.decision.poolWait !== undefined ? { poolWait: auto.decision.poolWait } : {}),
          }
        queueRemove(x, taskId)
      })
      startNow(taskId)
      setNowView('round')
      return 'started'
    },
    [store, commit, page],
  )

  const quickStart = useCallback<RoundApi['quickStart']>(
    (requestId, title, opts = {}) => {
      const text = title.trim()
      if (!text) return 'missing'
      if (!taskOf(requestId)) optsRef.current.dispatch({ type: 'add_item', id: requestId, text, via: 'quick' })
      return begin(requestId, { ...opts, entry: 'quick' })
    },
    [begin],
  )

  const quickLater = useCallback<RoundApi['quickLater']>(
    (requestId, title) => {
      const text = title.trim()
      if (!text) return
      if (!taskOf(requestId)) optsRef.current.dispatch({ type: 'add_item', id: requestId, text, via: 'quick' })
      commit((d) => {
        queueAdd(d, { task: requestId, title: text })
      })
    },
    [commit],
  )

  /** 改正在进行的这一轮（只有归这个页面写时才改） */
  const patch = useCallback(
    (fn: (s: Session, d: RoundData) => void | false) =>
      commit((d) => {
        if (!d.session || d.session.page !== page) return false
        return fn(d.session, d)
      }),
    [commit, page],
  )
  const current = () => {
    const s = store.read().session
    return s && s.page === page ? s : null
  }

  const attach = useCallback(() => {
    const rec = optsRef.current.recorder
    const d = store.read()
    const s = d.session
    if (!s) return
    if (s.page !== page && rec.log.alivePages().has(s.page)) return
    const task = taskOf(s.task)
    if (s.page === page && s.round && rec.roundOf(s.task) === s.round) return
    // 刷新、从缓存回来、接手：原来那一轮已经按中断结束了，接着记的是一轮带父轮的续做
    const parent = s.round ?? s.rounds.at(-1)
    const r = task && task.status !== 'done' ? rec.begin(task, { mode: s.mode, entry: 'round', parent, resume: true, force: true, replay: true, paused: s.pausedAt !== null }) : {}
    commit((x) => {
      const cur = x.session
      if (!cur || cur.task !== s.task) return false
      cur.page = page
      const now = Date.now()
      if (r.round && r.round !== cur.round) {
        cur.round = r.round
        cur.rounds = [...cur.rounds, r.round]
        cur.roundBase = elapsed(cur, now)
      }
      startClock(cur, now)
    })
  }, [store, commit, page])

  const takeOver = useCallback(() => {
    const s = store.read().session
    if (!s) return
    // 先换成自己的页面编号：原来的窗口收到通知后不再写正文，也会结束它那边的轮次
    commit((x) => {
      if (!x.session) return false
      stopClock(x.session, Date.now())
      x.session.page = page
      x.session.round = undefined
    })
    attach()
  }, [store, commit, page, attach])

  // 别的窗口改了（接手、加队列、结束）：读最新的。正在进行的这一轮被别的窗口接手了，这边的陪跑轮次结束
  useEffect(() => {
    const coachBase = `${optsRef.current.recorder.log.base}-`
    const onStorage = (e: StorageEvent) => {
      // 别的窗口关掉、心跳停了（陪跑记录那几个键）：马上重新判断“另一个窗口还开着吗”
      if (e.key?.startsWith(coachBase)) setAliveTick((n) => n + 1)
      if (e.key !== store.key && e.key !== null) return
      const next = store.read()
      setData((prev) => {
        const was = prev.session
        if (was && was.page === page && (!next.session || next.session.page !== page || next.session.task !== was.task)) {
          if (optsRef.current.recorder.roundOf(was.task)) optsRef.current.recorder.end(was.task, 'left', 'handoff')
        }
        return next
      })
    }
    window.addEventListener('storage', onStorage)
    // 另一个窗口关掉以后，它手里的那一轮就可以在这里接着做：每 20 秒看一眼
    const timer = window.setInterval(() => setAliveTick((n) => n + 1), 20_000)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.clearInterval(timer)
    }
  }, [store, page])

  // 切到后台、关页面：停下计时（后台的时间不算专注，也不算启动观察）；回来时记一条看不到的那段
  useEffect(() => {
    let hiddenAt: number | null = null
    const onVis = () => {
      const s = current()
      if (!s) return
      const now = Date.now()
      if (document.visibilityState === 'hidden') {
        hiddenAt = now
        patch((x) => stopClock(x, now))
      } else {
        const away = hiddenAt !== null ? now - hiddenAt : 0
        hiddenAt = null
        if (away >= AWAY_MIN_MS && s.pausedAt === null) optsRef.current.recorder.event(s.task, 'away', { ms: Math.round(away) })
        patch((x) => startClock(x, now))
      }
    }
    const onHide = () => {
      if (current()) patch((x) => stopClock(x, Date.now()))
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
    }
  }, [patch])

  const ev = (type: Parameters<CoachRecorder['event']>[1], extra?: Parameters<CoachRecorder['event']>[2], once?: string) => {
    const s = current()
    if (s) optsRef.current.recorder.event(s.task, type, extra, once)
  }

  const finish = useCallback<RoundApi['finish']>(
    (taskId, kind, opts = {}) => {
      const rec = optsRef.current.recorder
      const s = current()
      const now = Date.now()
      const next = opts.next?.trim() || undefined
      if (s && s.task === taskId) {
        // 只算这一轮的专注时长（续做之前那几段算在各自的轮次里）
        const active = Math.max(0, elapsed(s, now) - (s.roundBase ?? 0))
        rec.finish(taskId, kind, { activeMs: Math.round(active), ...(opts.burden ? { burden: opts.burden } : {}), note: !!next, queued: kind === 'parked' || !!opts.queue })
        const resume = next ?? opts.resume
        commit((d) => {
          if (d.session) stopClock(d.session, now)
          const closed = closeSession(d, { next })
          if (closed && (kind === 'parked' || opts.queue)) queueAdd(d, { task: taskId, title: closed.title, resume })
        })
      } else {
        // 原版“我来做”里结束本轮：只有陪跑轮次，没有本轮面板的会话
        rec.finish(taskId, kind, { ...(opts.burden ? { burden: opts.burden } : {}), note: !!next, queued: kind === 'parked' || !!opts.queue })
        const task = taskOf(taskId)
        commit((d) => {
          if (next) d.drafts[taskId] = { ...(d.drafts[taskId] ?? { text: '', cursor: 0 }), at: new Date(now).toISOString(), next, lastRound: rec.roundOf(taskId) ?? d.drafts[taskId]?.lastRound }
          if (task && (kind === 'parked' || opts.queue)) queueAdd(d, { task: taskId, title: task.title, resume: next ?? opts.resume })
        })
      }
      optsRef.current.setNowView('home')
    },
    [commit],
  )

  const onAction = useCallback<RoundApi['onAction']>(
    (prev, a, nextState) => {
      const s = current()
      if (!s) return
      const why = sessionEnds(prev, a, nextState, s.task)
      if (!why) return
      const now = Date.now()
      commit((d) => {
        if (!d.session || d.session.task !== s.task) return false
        stopClock(d.session, now)
        closeSession(d)
        if (why === 'done') queueRemove(d, s.task)
      })
      if (why === 'switched' || why === 'moved') optsRef.current.toast('换到别的事之前写的内容已经存成草稿，下次打开这件事还在')
    },
    [commit],
  )

  const session = data.session

  return useMemo<RoundApi>(() => {
  // aliveTick 让“另一个窗口还开着吗”定时重新判断
  void aliveTick
  const elsewhere = !!session && session.page !== page && recorder.log.alivePages().has(session.page)
  const mine = !!session && session.page === page
  return {
    data,
    session,
    page,
    mine,
    elsewhere,
    begin,
    quickStart,
    quickLater,
    attach,
    takeOver,
    pause: () => {
      const s = current()
      if (!s || s.pausedAt !== null) return
      ev('pause')
      patch((x) => pause(x, Date.now()))
    },
    unpause: () => {
      const s = current()
      if (!s || s.pausedAt === null) return
      ev('unpause')
      patch((x) => unpause(x, Date.now()))
    },
    setText: (text, cursor) => {
      const s = store.read().session
      const task = s?.task
      if (!task) return
      const out: { r: ReturnType<typeof writeText> } = { r: 'same' }
      commit((d) => {
        out.r = writeText(d, page, task, text, cursor)
        return out.r === 'same' ? false : undefined
      })
      if (out.r === 'alt') optsRef.current.toast('这一轮已经在另一个窗口接着做了。你刚写的另存了一份，可以在那边选用哪份')
    },
    setMyStep: (text) => {
      const s = current()
      if (!s) return
      if (text.trim()) ev('self_step', undefined, 'self_step')
      patch((x) => {
        x.myStep = text
      })
    },
    nextGuide: () => {
      const s = current()
      if (!s || s.guide >= 2) return
      ev('hint_shown', { kind: 'guide' })
      patch((x) => {
        x.guide = Math.min(2, x.guide + 1)
      })
    },
    setMode: (mode) => {
      const s = current()
      const task = s ? taskOf(s.task) : undefined
      if (!s || !task || s.mode === mode || mode === 'auto') return
      // 单次切换：只改这一轮，不改默认方式（C14）。从自适应换成固定方式：自动提示的计划作废
      if (s.mode === 'auto') ev('plan_cancel', undefined, 'plan_cancel')
      optsRef.current.recorder.begin(task, { mode, entry: 'round' })
      patch((x) => {
        x.mode = mode
        x.guide = 0
        if (x.auto) x.auto.cancelled = true
      })
    },
    showAuto: () => {
      const s = current()
      if (!s?.auto || s.auto.shown) return
      ev('hint_shown', { kind: ARMS[s.auto.arm]?.mode ?? 'direct' }, 'auto-shown')
      patch((x) => {
        if (x.auto) x.auto.shown = true
      })
    },
    cancelAuto: () => {
      const s = current()
      if (!s?.auto || s.auto.cancelled) return
      ev('plan_cancel', undefined, 'plan_cancel')
      patch((x) => {
        if (x.auto) x.auto.cancelled = true
      })
    },
    help: (reason) => {
      const s = current()
      if (!s) return
      ev('help_request', { via: 'round' })
      ev('help_reason', { reason })
      patch((x) => {
        x.help++
        x.reason = reason
        // 求助时正暂停着：接着计时
        if (x.pausedAt !== null) unpause(x, Date.now())
      })
    },
    clearHelp: () =>
      patch((x) => {
        delete x.reason
      }),
    setMissing: (text) =>
      patch((x) => {
        x.missing = text
      }),
    setQuiet: (on) => {
      ev('quiet_set', { on })
      patch((x) => {
        x.quiet = on
      })
    },
    aiResult: (task, ask, result, reason) => {
      const s = current()
      if (!s || s.task !== task) return false
      ev('ai_suggest', { ask, result: result.ok ? 'ok' : result.why })
      if (!result.ok) return false
      let used = false
      patch((x) => {
        used = applyAi(x, task, ask, result, reason)
        return used ? undefined : false
      })
      return used
    },
    clearAi: () =>
      patch((x) => {
        delete x.ai
      }),
    startTrial: (minutes, reason) => {
      ev('try_start', { minutes, reason })
      patch((x) => {
        x.trial = { at: Date.now(), minutes, reason }
        if (x.pausedAt !== null) unpause(x, Date.now())
      })
    },
    endTrial: () =>
      patch((x) => {
        delete x.trial
      }),
    finish,
    queueAdd: (taskId, resume) => {
      const task = taskOf(taskId)
      if (!task) return false
      let added = false
      commit((d) => {
        added = queueAdd(d, { task: taskId, title: task.title, resume })
      })
      return added
    },
    queueRemove: (taskId) => {
      commit((d) => (queueRemove(d, taskId) ? undefined : false))
    },
    dropDraft: (taskId) => {
      commit((d) => (dropDraft(d, taskId) ? undefined : false))
    },
    chooseAlt: (taskId, pick) => {
      commit((d) => (chooseAlt(d, taskId, pick) ? undefined : false))
    },
    onAction,
    clear: () => {
      store.clear()
      setData(store.read())
    },
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, aliveTick, begin, quickStart, quickLater, attach, takeOver, patch, commit, finish, onAction, store, page, recorder])
}
