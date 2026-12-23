import { useEffect, useRef, useState } from 'react'
import { Check, CornerDownLeft, LifeBuoy, LogOut, Timer } from 'lucide-react'
import { focusTask, uid, useApp, useBackHandler } from '../state/store'
import { storageKey } from '../lib/account'
import { track } from '../lib/activity'
import { useDialog, useExitGhost, useMedia, useNow } from '../lib/hooks'
import { Button, KeepPhrases, cx } from './ui'

/**
 * 可选的正计时：只显示“已专注几分钟”，不倒计时、不显示秒、不到点提醒。
 * 对时间不敏感的人，把时间“摆在眼前”能帮助感知时间（Barkley 关于 ADHD 的“把时间外化”建议）；
 * 倒计时则会带来截止压力，所以默认关闭，想用的人点一下“计时”，下次进来还记得。
 */
const timerKey = () => storageKey('focus-timer')
function readTimerPref() {
  try {
    return localStorage.getItem(timerKey()) === '1'
  } catch {
    return false
  }
}
function writeTimerPref(on: boolean) {
  try {
    if (on) localStorage.setItem(timerKey(), '1')
    else localStorage.removeItem(timerKey())
  } catch {
    /* 隐私模式下忽略 */
  }
}

const minutesSince = (t: number, now = Date.now()) => Math.max(0, Math.floor((now - t) / 60_000))

/** 这一次进简洁视图（统计用）：openedAt 是进来的时刻，away 是期间切走、锁屏的总毫秒数 */
interface FocusSession {
  id: string
  taskId: string
  openedAt: number
  away: number
  ended: boolean
}

type EndedBy = 'exit' | 'done' | 'stuck' | 'leave' | 'closed'

/** 每 15 秒刷新一次，只在计时打开时挂载 */
function FocusClock({ since }: { since: number }) {
  const now = useNow(15_000)
  const m = minutesSince(since, now.getTime())
  return <>{m < 1 ? '刚开始专注' : `已专注 ${m} 分钟`}</>
}

/** “容易分心”时的简洁视图：只保留当前行动和下一小步 */
export function FocusOverlay() {
  const { state, dispatch, focusMode, setFocusMode, setStuckFor, say, showToast, completeWithUndo } = useApp()
  const task = focusTask(state)
  const ref = useRef<HTMLDivElement>(null)
  const doneHere = useRef(0)
  // 分心延迟：走神时冒出来的念头先记下，放进“待整理”，人留在这里（成人 ADHD-CBT 的 distractibility delay）
  const captured = useRef(0)
  const [note, setNote] = useState('')
  const [justNoted, setJustNoted] = useState<string | null>(null)
  const [finished, setFinished] = useState(false)
  const [showTimer, setShowTimer] = useState(readTimerPref)
  // 每次进入简洁视图都从 0 开始算；在渲染时就重置，避免先闪一下上一次的时长
  const [startedAt, setStartedAt] = useState(() => Date.now())
  const [wasOpen, setWasOpen] = useState(focusMode)
  if (focusMode !== wasOpen) {
    setWasOpen(focusMode)
    if (focusMode) setStartedAt(Date.now())
  }
  const touch = useMedia('(pointer: coarse)')
  const open = focusMode && !!task
  const session = useRef<FocusSession | null>(null)

  /**
   * 结束这一次专注，记一条 focus_end。不管有没有打开“计时”都记（只进统计，界面上照旧不显示，也不拿来校准）。
   * secs 是真正停在这里的秒数（切走、锁屏的时间不算），wallSecs 是从进来到离开的总时长
   */
  const endSession = (endedBy: EndedBy, extra: Record<string, unknown> = {}) => {
    const s = session.current
    if (!s || s.ended) return
    s.ended = true
    const wall = Date.now() - s.openedAt
    const secs = Math.max(0, Math.round((wall - s.away) / 1000))
    track({
      type: 'focus_end',
      taskId: s.taskId,
      data: { session: s.id, secs, mins: Math.floor(secs / 60), wallSecs: Math.round(wall / 1000), timerShown: readTimerPref(), endedBy, ...extra },
    })
  }
  const endRef = useRef(endSession)
  endRef.current = endSession

  // 进来时记一条 focus_start（也算“开始做了”）；不经过“退出”就关掉了（切页面、开导览）也补一条 focus_end
  const taskId = task?.id
  useEffect(() => {
    if (!open || !taskId) return
    const s: FocusSession = { id: uid('f'), taskId, openedAt: Date.now(), away: 0, ended: false }
    session.current = s
    track({ type: 'focus_start', taskId, data: { session: s.id, timerShown: readTimerPref() } })
    dispatch({ type: 'start_work', taskId, via: 'focus' })
    // 关掉页面：记为离开。被浏览器缓存、之后又回到这一页的情况很少，不再接着记
    const onHide = () => endRef.current('leave', { stepsDone: doneHere.current, captured: captured.current })
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      endRef.current('closed', { stepsDone: doneHere.current, captured: captured.current })
    }
  }, [open, taskId, dispatch])

  useEffect(() => {
    if (focusMode) {
      doneHere.current = 0
      captured.current = 0
      setNote('')
      setJustNoted(null)
      setFinished(false)
    }
  }, [focusMode])

  // 切到别的应用、锁屏的那段时间不算“专注”：页面隐藏期间暂停计时
  useEffect(() => {
    if (!open) return
    let hiddenAt: number | null = null
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now()
      else if (hiddenAt !== null) {
        const away = Date.now() - hiddenAt
        hiddenAt = null
        setStartedAt((t) => t + away)
        if (session.current) session.current.away += away
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [open])

  const toggleTimer = () => {
    const next = !showTimer
    setShowTimer(next)
    writeTimerPref(next)
  }

  function exit(extra?: () => void, endedBy: EndedBy = 'exit') {
    if (!task) return setFocusMode(false)
    // 打开了计时才提专注时长；没打开就不统计给用户看
    const mins = showTimer ? minutesSince(startedAt) : 0
    const n = captured.current
    endSession(endedBy, { stepsDone: doneHere.current, captured: n })
    // 成功不是“一次都没走神”，而是走神后回来了：记下一件、回到这里，就算一次
    const back = n > 0 ? `走神时记下 ${n} 件、回来了 ${n} 次` : ''
    if (doneHere.current > 0) {
      dispatch({
        type: 'log_progress',
        taskId: task.id,
        title: `在简洁视图里完成了 ${doneHere.current} 步`,
        detail: [task.title, mins >= 1 ? `专注 ${mins} 分钟` : '', back].filter(Boolean).join(' · '),
      })
    } else if (n > 0) {
      dispatch({ type: 'log_progress', taskId: task.id, title: `专注时把 ${n} 个念头先记下，回到了“${task.title}”`, detail: back })
    }
    // 实际用时：只在打开计时时记，用来校准同类事的预计时间
    if (mins >= 1) dispatch({ type: 'add_actual', taskId: task.id, mins })
    dispatch({ type: 'set_adjust', taskId: task.id, adjust: undefined })
    setFocusMode(false)
    const parts = [
      doneHere.current > 0 ? `推进了 ${doneHere.current} 步` : '',
      mins >= 1 ? `专注了 ${mins} 分钟` : '',
      n > 0 ? `记下的 ${n} 件已放进待整理` : '',
    ].filter(Boolean)
    if (parts.length) showToast(`${parts.join('，')}${doneHere.current > 0 ? '，已记到进展' : ''}`)
    extra?.()
  }

  useDialog(ref, open, () => exit(), () => ref.current?.querySelector<HTMLElement>('#focus-title'))
  useBackHandler(open, () => exit())
  const ghost = useExitGhost(ref)

  if (!open || !task) return null

  const steps = task.steps ?? ['做第一步']
  const done = new Set(task.stepsDone ?? [])
  const idx = steps.findIndex((_, i) => !done.has(i))
  const allDone = idx === -1

  const saveNote = () => {
    const text = note.trim()
    if (!text) return
    dispatch({ type: 'add_item', id: uid('i'), text, via: 'focus' })
    captured.current += 1
    setNote('')
    setJustNoted(text)
  }

  const promise = task.adjust && (task.adjust.reason === 'afraid' || task.adjust.reason === 'boring') ? task.adjust.minutes : 0

  const stepDone = () => {
    dispatch({ type: 'toggle_step', taskId: task.id, index: idx })
    doneHere.current += 1
    if (idx === steps.length - 1) setFinished(true)
  }

  return (
    <div ref={ghost} data-exit="fade" role="dialog" aria-modal="true" aria-labelledby="focus-title" className="fixed inset-0 z-[80] flex animate-fade-in flex-col bg-canvas">
      <div className="flex items-center justify-between gap-3 px-4 py-2 sm:px-8 sm:py-4">
        <span className="pl-1 text-[13px] tabular-nums text-muted">
          {showTimer ? (
            <>
              {/* 窄屏上只留时长，不折行 */}
              <span className="hidden sm:inline">简洁视图 · </span>
              <FocusClock since={startedAt} />
            </>
          ) : (
            <>
              简洁视图
              <span className="hidden sm:inline"> · 其他内容已收起</span>
            </>
          )}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={showTimer}
            title={showTimer ? '关掉计时' : '显示已专注多久（不倒计时）'}
            icon={<Timer size={14} aria-hidden />}
            onClick={toggleTimer}
            className={cx(showTimer && 'bg-sunken text-ink')}
          >
            计时
          </Button>
          <Button variant="ghost" size="sm" icon={<LogOut size={14} aria-hidden />} onClick={() => exit()}>
            退出
          </Button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[600px] flex-1 flex-col px-5 sm:justify-center sm:pb-24">
        <div className="my-auto sm:my-0">
          {finished || allDone ? (
            <div className="animate-rise">
              <h1 id="focus-title" tabIndex={-1} className="text-pretty text-[26px] font-semibold leading-snug tracking-tight outline-none sm:text-[30px]">
                {finished ? '这件事做完了吗？' : '步骤都勾完了'}
              </h1>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
                做完了就记下来；没做完也没关系，停在这里，下次接着来。
              </p>
              <p className="mt-3 text-[13px] text-muted">{task.title}</p>
            </div>
          ) : (
            <div key={idx} className="animate-rise">
              <h1 id="focus-title" tabIndex={-1} className="text-pretty text-[26px] font-semibold leading-snug tracking-tight outline-none sm:text-[32px]">
                <KeepPhrases text={steps[idx]} />
              </h1>
              <div className="mt-5 flex items-center gap-1.5" role="img" aria-label={`第 ${idx + 1} 步，共 ${steps.length} 步`}>
                {steps.map((_, i) => (
                  <span
                    key={i}
                    className={cx('h-1.5 rounded-full transition-all', done.has(i) ? 'w-6 bg-accent' : i === idx ? 'w-10 bg-accent/60' : 'w-6 bg-line-strong')}
                  />
                ))}
              </div>
              <p className="mt-2.5 text-[13px] leading-relaxed text-muted">
                第 {idx + 1} 步，共 {steps.length} 步 · {idx === steps.length - 1 && steps.length > 1 ? '最后一步了' : '现在只做这一步'}
                <span className="block">{task.title}</span>
              </p>
              {promise > 0 && (
                <p className="mt-3 text-[13px] leading-relaxed text-ink-2">这次只说好开始 {promise} 分钟，到了想停就停，停下也算数。</p>
              )}
            </div>
          )}

          {!(finished || allDone) && (
            <form
              className="mt-8"
              onSubmit={(e) => {
                e.preventDefault()
                saveNote()
              }}
            >
              <label htmlFor="focus-note" className="block text-[13px] text-muted">
                想起别的事？先记一句，等会儿再管
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="focus-note"
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value)
                    if (justNoted) setJustNoted(null)
                  }}
                  placeholder="比如：回小王消息"
                  autoComplete="off"
                  enterKeyHint="done"
                  className="h-10 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10 touch:h-11"
                />
                <Button type="submit" variant="secondary" size="md" icon={<CornerDownLeft size={14} aria-hidden />} disabled={!note.trim()}>
                  记下来
                </Button>
              </div>
              <p className="mt-1.5 min-h-[18px] text-[12px] text-muted" aria-live="polite">
                {justNoted ? `已放进待整理：${justNoted}。回到这一步就好。` : ''}
              </p>
            </form>
          )}
        </div>

        <div className="flex flex-col gap-2 pb-[calc(16px+env(safe-area-inset-bottom))] pt-8 sm:flex-row sm:pb-0 sm:pt-10">
          {finished || allDone ? (
            <>
              <Button
                variant="primary"
                size="lg"
                className="w-full sm:w-auto"
                icon={<Check size={17} aria-hidden />}
                onClick={() =>
                  exit(() => {
                    completeWithUndo({ type: 'complete_task', taskId: task.id }, task.id)
                    say(`“${task.title}”完成了，已记到进展。`)
                  }, 'done')
                }
              >
                做完了
              </Button>
              <Button variant="ghost" size="lg" onClick={() => exit()}>
                先停在这里
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<Check size={17} aria-hidden />} onClick={stepDone}>
                这一步做完了
              </Button>
              <Button variant="ghost" size="lg" icon={<LifeBuoy size={16} aria-hidden />} onClick={() => exit(() => setStuckFor(task.id), 'stuck')}>
                还是卡住
              </Button>
            </>
          )}
        </div>
      </div>

      <p className="hidden px-5 pb-6 text-center text-[12px] text-muted sm:block">
        {touch ? '需要时随时点右上角“退出”。' : '如果手机就在手边，可以先把它扣过来。按 Esc 也能退出。'}
      </p>
    </div>
  )
}
