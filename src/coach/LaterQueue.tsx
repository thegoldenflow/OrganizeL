import { useState } from 'react'
import { ArrowRight, CalendarClock, ChevronDown, FileText, ListTodo } from 'lucide-react'
import type { AppState, Task } from '../data/types'
import { taskById, useApp } from '../state/store'
import { planLabel } from '../lib/plan'
import { Button, cx } from '../components/ui'

/*
 * 稍后做（B08）：按任务编号排的续做队列，只存在这台设备上。
 *
 * 放进来不挪动事情本身（不移出阶段、不取消预约）；同名的两件事是两项。
 * 移出队列、移到稍后考虑（原版的分组）、删除续做记录是三件不同的事，各做各的：
 *   移出队列       只从这里拿掉，事情、预约、草稿、阶段都不变
 *   移到稍后考虑   原版的“稍后考虑”分组（照原版规则，约好的时间一并取消），同时移出队列
 *   删除续做记录   删掉这台设备上的草稿和留话，事情本身和队列位置不变
 */

const BUCKET_LABEL: Record<Task['bucket'], string> = { inbox: '待整理', plan: '规划', maintain: '维持安排', later: '稍后考虑', archived: '已归档' }

/** 这件事现在在哪（和全部事项、事项详情里的说法一致，B07） */
export function whereLabel(state: AppState, task: Task) {
  if (task.status === 'done') return '已完成'
  if (task.bucket === 'plan' && task.stageId) {
    const stage = state.stages.find((s) => s.id === task.stageId)
    if (stage) return `规划 · ${stage.title}`
  }
  if (task.bucket === 'inbox' && task.captured) return '待整理 · 临时事项'
  return BUCKET_LABEL[task.bucket]
}

export function LaterQueue() {
  const { state, round, dispatch, showToast, openTask } = useApp()
  const [open, setOpen] = useState<string | null>(null)
  const queue = round.data.queue
  if (!queue.length) return null

  const start = (taskId: string, fresh: boolean) => {
    const r = round.begin(taskId, { fresh })
    if (r === 'busy') showToast('还有一轮没结束：先回到那一轮，结束它或者稍后继续')
    else if (r === 'blocked') showToast('这件事正在另一个窗口里进行')
    else if (r === 'missing') showToast('这件事已经完成或不在清单里了')
  }

  return (
    <section aria-labelledby="later-title" className="card mt-4 p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="later-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
          <ListTodo size={16} aria-hidden className="text-accent" /> 稍后做
          <span className="text-[13px] font-normal tabular-nums text-muted">{queue.length}</span>
        </h2>
        <span className="text-[12px] text-muted">只存在这台设备上</span>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {queue.map((q) => {
          const task = taskById(state, q.task)
          const draft = round.data.drafts[q.task]
          const done = task?.status === 'done'
          const expanded = open === q.task
          const plan = task?.planAt ? new Date(task.planAt) : null
          return (
            <li key={q.task} className="py-3">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="wrap-anywhere text-[14px] font-medium leading-snug text-ink">{task?.title ?? q.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted">
                    <span>{task ? whereLabel(state, task) : '已经不在清单里了'}</span>
                    {plan && (
                      <span className="inline-flex items-center gap-1 text-sky-ink">
                        <CalendarClock size={12} aria-hidden /> 约好了 · {planLabel(plan)}
                      </span>
                    )}
                    {draft?.text.trim() && (
                      <span className="inline-flex items-center gap-1">
                        <FileText size={12} aria-hidden /> 有草稿
                      </span>
                    )}
                  </p>
                  {(q.resume || draft?.next) && <p className="mt-1 text-[13px] leading-relaxed text-ink-2">接着做 · {q.resume ?? draft?.next}</p>}
                </div>
                {task && !done && (
                  <Button size="sm" variant="soft" iconRight={<ArrowRight size={14} aria-hidden />} onClick={() => start(q.task, false)}>
                    接着做
                  </Button>
                )}
              </div>
              <button
                onClick={() => setOpen(expanded ? null : q.task)}
                aria-expanded={expanded}
                className="hit mt-1 inline-flex items-center gap-1 rounded-md text-[12px] text-muted hover:text-ink"
              >
                <ChevronDown size={13} aria-hidden className={cx('transition-transform', expanded && 'rotate-180')} /> 更多
              </button>
              {expanded && (
                <div className="mt-2 flex flex-wrap gap-2 animate-fade-in">
                  {task && !done && (
                    <Button size="sm" variant="ghost" className="bg-sunken/60" onClick={() => start(q.task, true)}>
                      从头再做一次
                    </Button>
                  )}
                  {/* P5（E01）：稍后做里的每件事都能各自约时间，在事情详情里约、改约、取消、加到日历 */}
                  {task && !done && (
                    <Button size="sm" variant="ghost" className="bg-sunken/60" onClick={() => openTask(q.task)}>
                      {plan ? '改约 · 加到日历' : '约个时间'}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="bg-sunken/60"
                    onClick={() => {
                      round.queueRemove(q.task)
                      setOpen(null)
                      showToast(plan ? `移出了稍后做。约好的时间（${planLabel(plan)}）还在，事情也还在原来的地方` : '移出了稍后做，事情还在原来的地方')
                    }}
                  >
                    移出队列
                  </Button>
                  {task && !done && task.bucket !== 'later' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="bg-sunken/60"
                      onClick={() => {
                        dispatch({ type: 'move', id: task.id, bucket: 'later' })
                        round.queueRemove(q.task)
                        setOpen(null)
                        showToast(plan ? '放到了稍后考虑。按原来的规则，约好的时间一并取消了' : '放到了稍后考虑，在全部事项里能找到')
                      }}
                    >
                      移到稍后考虑
                    </Button>
                  )}
                  {(draft || q.resume) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="bg-sunken/60"
                      onClick={() => {
                        round.dropDraft(q.task)
                        showToast('这件事在本机的草稿和留话删掉了，事情本身还在')
                      }}
                    >
                      删除续做记录
                    </Button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
