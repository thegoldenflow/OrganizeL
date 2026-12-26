import { useCallback, useEffect, useRef, useState } from 'react'
import type { Task } from '../data/types'
import { storageKey } from '../lib/account'
import { elapsed, type Session } from '../coach/session'
import {
  channelsFor,
  dueToTell,
  envNow,
  holdOf,
  markTold,
  noteBooking,
  pruneLedger,
  readLedger,
  restingFor,
  type Hold,
  type RemindLedger,
} from '../lib/remind'

/*
 * 到点提醒的调度（整合 P5，E01、E04、E05）。页面开着就每 15 秒、切回前台时各看一次：
 * 约好的、到点了、这一版约定还没提醒过、现在不需要避让的事，记成已提醒，再在页面里提示；
 * 取得了通知权限、页面在后台时另发一条系统通知。关掉应用后不保证送达，所以约时间时一直建议加到日历。
 *
 * 提醒过没有记在这台设备上按身份分开的键里（<身份键>-plan-remind），不进任务快照：
 * 同一版约定在这台设备上最多提醒一次，改约后是新的一版。
 */

export interface RemindersApi {
  /** 到点提醒开着没有（档案与数据里可以关；关掉后定时器撤掉，约定都还在） */
  enabled: boolean
  setEnabled: (on: boolean) => void
  /** 约好、改约时记下时区和修订次数 */
  noteBooked: (taskId: string, eventId: string, at: string) => void
  /** 现在先不提醒的原因（调试和设置页显示用） */
  hold: Hold
  /** 这台设备上记下的约定信息（约定时的时区等） */
  ledger: RemindLedger
}

interface Opts {
  getTasks: () => Task[]
  session: Session | null
  focusMode: boolean
  restStop: boolean
  onTell: (list: Task[], channels: ('page' | 'system')[]) => void
}

/** 实验期间（配对练习、独立启动验证的计时中）先不提醒。研究页（src/research/LabPage.tsx）在计时开始、结束时登记 */
export const experimentRunning = { current: false }

/** 登记实验开始、结束（P6）。结束时马上看一次有没有到点的约定，不用等下一个 15 秒；每版约定仍然最多提醒一次 */
export function setExperimentRunning(on: boolean) {
  if (experimentRunning.current === on) return
  experimentRunning.current = on
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('ns-experiment'))
}

const read = (key: string) => {
  try {
    return readLedger(localStorage.getItem(key))
  } catch {
    return readLedger(null)
  }
}
const write = (key: string, l: RemindLedger) => {
  try {
    localStorage.setItem(key, JSON.stringify(l))
  } catch {
    /* 存不下：最多重复提醒一次 */
  }
}

export function useReminders(o: Opts): RemindersApi {
  const key = useRef(storageKey('plan-remind')).current
  const [ledger, setLedger] = useState<RemindLedger>(() => read(key))
  const optsRef = useRef(o)
  optsRef.current = o
  const enabled = !ledger.off

  const holdNow = useCallback((now: number, on: boolean): Hold => {
    const { session, focusMode, restStop } = optsRef.current
    return holdOf({
      now,
      enabled: on,
      round: session ? { activeMs: elapsed(session, now), paused: session.pausedAt !== null } : null,
      focus: focusMode,
      experiment: experimentRunning.current,
      restStop,
    })
  }, [])

  const tick = useCallback(() => {
    const now = Date.now()
    // 每次都读最新的：另一个窗口可能已经提醒过了
    const l = read(key)
    if (l.off || holdNow(now, true)) return
    const tasks = optsRef.current.getTasks()
    const due = dueToTell(tasks, l, now).filter((t) => !restingFor(t, tasks, new Date(now)))
    if (!due.length) return
    const next = pruneLedger(markTold(l, due, now), now)
    write(key, next)
    setLedger(next)
    const permission = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
    const hidden = typeof document !== 'undefined' && (document.visibilityState === 'hidden' || !document.hasFocus())
    optsRef.current.onTell(due, channelsFor({ permission, hidden }))
  }, [key, holdNow])

  // 定时器：关掉提醒时撤掉（E01 的回退）
  useEffect(() => {
    if (!enabled) return
    tick()
    const timer = window.setInterval(tick, 15_000)
    const onVis = () => document.visibilityState === 'visible' && tick()
    // 实验结束（P6）：马上看一次
    const onExperiment = () => !experimentRunning.current && tick()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('ns-experiment', onExperiment)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('ns-experiment', onExperiment)
    }
  }, [enabled, tick])

  // 避让结束（本轮过了前五分钟、暂停、收起简洁视图）时马上看一次，不用等下一个 15 秒
  const holding = holdNow(Date.now(), enabled)
  useEffect(() => {
    if (enabled && !holding) tick()
  }, [enabled, holding, tick, o.session?.pausedAt, o.focusMode])

  const setEnabled = useCallback(
    (on: boolean) => {
      const l = { ...read(key), off: on ? undefined : true }
      write(key, l)
      setLedger(l)
    },
    [key],
  )

  const noteBooked = useCallback(
    (taskId: string, eventId: string, at: string) => {
      const l = { ...noteBooking(read(key), taskId, eventId, at, envNow()), off: read(key).off }
      write(key, l)
      setLedger(l)
    },
    [key],
  )

  return { enabled, setEnabled, noteBooked, hold: holding, ledger }
}

/** 约好之后问一次要不要允许通知（浏览器只在点击之后才弹这个问题）。拒绝也没关系，页面里照样提示 */
export function askNotifyPermission(onDenied: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try {
    Promise.resolve(Notification.requestPermission())
      .then((r) => r === 'denied' && onDenied())
      .catch(() => {})
  } catch {
    /* 老浏览器 */
  }
}

/** 发一条系统通知（页面在后台时）。失败就算了：页面里已经提示过 */
export function systemNotify(list: Task[]) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const body = list[0].title + (list.length > 1 ? ` 等 ${list.length} 件` : '')
  try {
    const n = new Notification('约好的时间到了', { body, tag: `plan-${list[0].id}`, icon: '/favicon.svg' })
    n.onclick = () => {
      window.focus()
      n.close()
    }
  } catch {
    /* 有的浏览器只允许 Service Worker 发通知 */
  }
}
