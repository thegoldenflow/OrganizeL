import { useState } from 'react'
import { hasDirection } from '../data/seed'
import { taskById, useApp } from '../state/store'
import { focusPrimary } from '../lib/hooks'
import { Button, cx } from '../components/ui'
import type { Burden, OutcomeAnswer } from './types'

/*
 * 把这一轮收好（C17）：没动手也能结束，可以给下次留一句话，选择要不要放进稍后做。
 * 结束本轮不改任务的完成状态，也不会勾掉步骤（C06）。临时事项（在待整理里）还可以明确加入规划（B01）。
 *
 * 提示量评价（刚好 / 有点多 / 还想多一些）和完成后的难度反馈（刚好 / 有点吃力 / 还有余力）是两件事，分开记（D10）。
 */

/** 前五分钟动手了吗（G04）。不选就按记录判断；“不确定”这一轮不用于学习 */
const ANSWER: [OutcomeAnswer, string][] = [
  ['yes', '动手了'],
  ['no', '还没有'],
  ['unsure', '不确定'],
]

const BURDEN: [Burden, string][] = [
  ['ok', '刚好'],
  ['many', '有点多'],
  ['few', '还想多一些'],
]

export function EndRoundPanel({ taskId, onCancel }: { taskId: string; onCancel: () => void }) {
  const { state, round, coach, dispatch, showToast } = useApp()
  const task = taskById(state, taskId)
  const started = coach.version >= 0 && coach.recorder.started(taskId)
  const [next, setNext] = useState('')
  const [burden, setBurden] = useState<Burden | null>(null)
  const [answer, setAnswer] = useState<OutcomeAnswer | null>(null)
  const roundId = coach.recorder.roundOf(taskId)
  const canPlan = !!task && task.bucket === 'inbox' && hasDirection(state) && state.stages.some((s) => s.status === 'current')

  const save = (opts: { queue?: boolean; plan?: boolean } = {}) => {
    // 先记更正，再结束：更正挂在这一轮上，不改原来的检测记录
    if (answer && roundId) coach.review(roundId, 'outcome_fix', { answer })
    round.finish(taskId, 'ended', { next, burden: burden ?? undefined, queue: opts.queue })
    if (opts.plan && task) dispatch({ type: 'move', id: task.id, bucket: 'plan' })
    showToast(opts.plan ? '这一轮收好了，事情加进了当前阶段' : opts.queue ? '这一轮收好了，放进了稍后做' : '这一轮收好了，事情还在原来的地方')
    focusPrimary()
  }

  return (
    <section aria-labelledby="end-round-title" className="animate-rise rounded-xl border border-line bg-surface p-4 sm:p-5">
      <h2 id="end-round-title" className="text-[16px] font-semibold text-ink">
        把这一轮收好
      </h2>
      <p className="mt-1 text-[14px] leading-relaxed text-ink-2">
        {started ? '这一轮已经迈出了第一步。' : '没开始也可以结束，这次记录会留着。'}事情不会被标成完成，步骤也不会被勾掉。
      </p>
      <label htmlFor="end-round-next" className="mt-4 block text-[13px] font-medium text-ink-2">
        下次回来，接着做什么？<span className="font-normal text-muted">（选填，只存在这台设备上）</span>
      </label>
      <input
        id="end-round-next"
        autoFocus
        value={next}
        onChange={(e) => setNext(e.target.value)}
        maxLength={160}
        placeholder="给下次留个起点"
        className="mt-1.5 h-11 w-full rounded-xl border border-line-strong bg-surface px-3.5 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
      />
      {coach.settings.record && roundId && (
        <div className="mt-4" role="radiogroup" aria-label="前五分钟动手了吗">
          <p className="text-[13px] text-ink-2">
            前五分钟动手了吗<span className="text-muted">（选填，不选就按记录：{started ? '检测到动手了' : '没检测到'}）</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {ANSWER.map(([k, label]) => (
              <button
                key={k}
                role="radio"
                aria-checked={answer === k}
                onClick={() => setAnswer(answer === k ? null : k)}
                className={cx(
                  'min-h-8 rounded-full border px-3 text-[13px] transition-colors touch:min-h-11',
                  answer === k ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {coach.settings.record && (
        <div className="mt-4" role="radiogroup" aria-label="这一轮的提示量">
          <p className="text-[13px] text-ink-2">
            这一轮的提示量<span className="text-muted">（选填，和“难不难”分开问）</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {BURDEN.map(([k, label]) => (
              <button
                key={k}
                role="radio"
                aria-checked={burden === k}
                onClick={() => setBurden(burden === k ? null : k)}
                className={cx(
                  'min-h-8 rounded-full border px-3 text-[13px] transition-colors touch:min-h-11',
                  burden === k ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Button data-primary-action variant="primary" className="w-full sm:w-auto" onClick={() => save()}>
          保存本轮
        </Button>
        <Button variant="secondary" onClick={() => save({ queue: true })}>
          保存并放进稍后做
        </Button>
        {canPlan && (
          <Button variant="secondary" onClick={() => save({ plan: true })}>
            保存并加入规划
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          还没做完，回去
        </Button>
      </div>
    </section>
  )
}
