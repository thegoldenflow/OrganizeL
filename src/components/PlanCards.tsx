import { AlarmClock, CalendarClock } from 'lucide-react'
import { useApp } from '../state/store'
import { useNow } from '../lib/hooks'
import { planLabel } from '../lib/plan'
import { dueNow, upcoming } from '../lib/remind'
import { Button } from './ui'

/*
 * 首页上的约定（整合 P5，E01）。每件事的约定各自保留：
 *   - 到点了的（当前行动以外的事；当前行动到点时，行动卡本身会说“约好的时间到了”）：可以开始、换个时间、先放着；
 *   - 还没到点的其他约定：一行一件，点开是那件事的详情，在那里改约、取消、加到日历。
 * 稍后做队列里的事在队列里已经显示约定，这里不重复列。
 */

export function DuePlans() {
  const { state, round, openTask, cancelPlan, showToast, reminders } = useApp()
  // 到点提醒每 15 秒看一次，这张卡片跟着同样的节奏刷新
  const now = useNow(15_000)
  const queued = new Set(round.data.queue.map((q) => q.task))
  const due = dueNow(state.tasks, now.getTime()).filter((t) => t.id !== state.focusTaskId)
  if (!due.length) return null
  const t = due[0]
  const start = () => {
    const r = round.begin(t.id)
    if (r === 'busy') showToast('另一件事的这一轮还没结束。先回到那一轮结束它，再开始这件')
    else if (r === 'blocked') showToast('这件事正在另一个窗口里进行')
  }
  return (
    <section aria-labelledby="due-plan-title" className="card mt-4 border-sky-soft p-4 sm:p-5" role="status">
      <p className="flex items-center gap-2 text-[13px] font-medium text-sky-ink">
        <AlarmClock size={15} aria-hidden /> 约好的时间到了 · {planLabel(new Date(t.planAt!), now)}
      </p>
      <h2 id="due-plan-title" className="wrap-anywhere mt-1.5 text-[17px] font-semibold leading-snug text-ink">
        {t.title}
      </h2>
      {due.length > 1 && <p className="mt-1 text-[13px] text-muted">另外还有 {due.length - 1} 件也到点了，处理完这件会接着显示。</p>}
      {!reminders.enabled && <p className="mt-1 text-[12px] text-muted">到点提醒已关掉，这里照样列出到点的约定。</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Button variant="secondary" className="w-full sm:w-auto" onClick={start}>
          先做五分钟
        </Button>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-1">
          <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => openTask(t.id)}>
            换个时间
          </Button>
          <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => cancelPlan(t.id, 'cancel')}>
            先放着
          </Button>
        </div>
      </div>
      {queued.has(t.id) && <p className="mt-2 text-[12px] text-muted">这件事也在稍后做里，接着做会带上次的线索。</p>}
    </section>
  )
}

export function OtherPlans() {
  const { state, round, openTask } = useApp()
  const now = useNow()
  const queued = new Set(round.data.queue.map((q) => q.task))
  const list = upcoming(state.tasks, now.getTime()).filter((t) => t.id !== state.focusTaskId && !queued.has(t.id))
  if (!list.length) return null
  return (
    <section aria-labelledby="other-plans-title" className="card mt-4 p-4 sm:p-5">
      <h2 id="other-plans-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
        <CalendarClock size={16} aria-hidden className="text-sky-ink" /> 其他约好的事
        <span className="text-[13px] font-normal tabular-nums text-muted">{list.length}</span>
      </h2>
      <p className="mt-0.5 text-[12px] text-muted">每件事的约定各自保留，换当前行动不会取消它们。</p>
      <ul className="mt-2 divide-y divide-line">
        {list.map((t) => (
          <li key={t.id}>
            <button
              onClick={() => openTask(t.id)}
              className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left text-[14px] hover:text-accent"
            >
              <span className="wrap-anywhere min-w-0 flex-1 text-ink">{t.title}</span>
              <span className="shrink-0 text-[13px] tabular-nums text-sky-ink">{planLabel(new Date(t.planAt!), now)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
