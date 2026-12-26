import { useMemo, useState } from 'react'
import { ChevronDown, RotateCcw, Sparkles, Undo2 } from 'lucide-react'
import { taskById, useApp } from '../state/store'
import { Button, Pill, cx } from '../components/ui'
import { FAMILY_LABEL } from './category'
import { familyStats, finalStarted, NO_LABEL_TEXT, outcomes, overall, type Rate, type RoundOutcome, type WeekBoard } from './labels'
import { MODE_LABEL, recommend } from './modes'
import type { Burden, OutcomeAnswer, Round, RoundEndStatus, RoundEntry } from './types'
import { rebuild } from './model'
import { ARMS } from './adaptive'
import { AutoWhy } from './AutoPanels'
import { storageKey } from '../lib/account'
import { retestText } from '../research/retest'

/*
 * 行动回顾（P3，在“进展”里）：
 *   - 三个自主启动指标分开展示，分母各自算（G07）：本轮提示或求助前、下次同类、研究复测（P6）
 *   - 按类别的陪跑规律（J09）：三项标签各自几次、最近 40 轮用过的方式、现在的建议
 *   - 按事情分组的逐轮记录（J08、J02）：同一件事的多轮展开看，不算完成件数；可以更正“前五分钟动手了吗”（G04）、
 *     改提示量（G05）、撤回或重新纳入学习（G09），每次都从全部记录重新算
 *   - “再做一次”开一轮新的观察
 * 文字（随手写、留话）只在本机，这里只是读出来给本人看。
 */

const ENTRY: Record<RoundEntry, string> = { self: '我来做', stuck: '卡住了', ai: 'AI 先帮我做', focus: '简洁视图', round: '先做五分钟', quick: '直接开始' }
const STATUS: Record<'open' | RoundEndStatus, string> = {
  open: '进行中',
  completed: '完成了这件事',
  ended: '结束本轮',
  parked: '稍后继续',
  left: '离开了',
  interrupted: '中途看不到',
}
const ANSWER: [OutcomeAnswer, string][] = [
  ['detected', '按记录'],
  ['yes', '动手了'],
  ['no', '没有'],
  ['unsure', '不确定'],
]
const BURDEN: [Burden | 'none', string][] = [
  ['ok', '刚好'],
  ['many', '有点多'],
  ['few', '还想多一些'],
  ['none', '未评价'],
]

const pct = (r: Rate) => (r.n ? `${r.yes} / ${r.n}` : '还没有')
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

function evidenceText(r: Round) {
  if (r.answer === 'yes') return '结束后你确认动手了（没有时刻）'
  if (r.evidence.started !== 'yes') return '没检测到动手'
  return r.evidence.startSource === 'edit' ? '有文字改动' : '你确认动手了（系统没法核验线下的事）'
}

function labelText(o: RoundOutcome) {
  if (!o.labeled) return `不用于学习：${NO_LABEL_TEXT[o.noLabel!]}`
  const parts = [o.success ? '五分钟内、没追加求助就动手' : o.rescue ? '动手前有追加求助' : '五分钟内没动手']
  if (o.independent === 1) parts.push('在提示和求助之前')
  if (o.delayed === 1) parts.push('下一轮同类事也自己起步了')
  else if (o.delayed === 0) parts.push('下一轮同类事没在前 20 秒自己起步')
  return parts.join(' · ')
}

export function ReviewPanel() {
  const { state, coach, round, showToast, go } = useApp()
  const rounds = coach.rounds
  const list = useMemo(() => outcomes(rounds, coach.identity), [rounds, coach.identity])
  const byRound = useMemo(() => new Map(list.map((o) => [o.round, o])), [list])
  const stats = useMemo(() => familyStats(list), [list])
  const model = useMemo(() => rebuild(rounds, coach.identity), [rounds, coach.identity])
  const all = overall(list)
  // 研究里的静默复测（P6，K05）：单独存、单独算，只在这里显示一个数
  const retest = useMemo(() => retestText(localStorage.getItem(storageKey('research'))), [])

  // 按事情分组，最近做过的在前
  const tasks = useMemo(() => {
    const m = new Map<string, Round[]>()
    for (const r of rounds) {
      const l = m.get(r.task)
      if (l) l.push(r)
      else m.set(r.task, [r])
    }
    return [...m.entries()]
      .map(([task, rs]) => ({ task, rounds: [...rs].sort((a, b) => b.startedAt.localeCompare(a.startedAt)) }))
      .sort((a, b) => b.rounds[0].startedAt.localeCompare(a.rounds[0].startedAt))
  }, [rounds])

  const ended = rounds.filter((r) => r.status !== 'open')
  const started = ended.filter(finalStarted)

  if (!rounds.length) {
    return (
      <section className="card p-5 sm:p-6">
        <h2 className="text-[15px] font-semibold text-ink">还没有陪跑记录</h2>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">在首页点“先做五分钟”“我来做”或“卡住了”开始一轮，结束后就能在这里看到每一轮。</p>
      </section>
    )
  }

  return (
    <div className="space-y-5">
      <section className="card p-5 sm:p-6" aria-labelledby="review-metrics">
        <h2 id="review-metrics" className="text-[15px] font-semibold text-ink">
          自己起步的三种看法
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted">
          三个数各算各的，分母不同，不能合成一个成功率。缺失的记录（中途看不到、没确认、续做……）不算失败。
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <Metric title="本轮：提示或求助之前" value={pct(all.independent)} hint="动手早于任何实际显示的提示和你的求助" />
          <Metric title="下次：同类事七天内" value={pct(all.delayed)} hint="紧挨着的下一轮同类事，前 20 秒、求助前自己动手" />
          <Metric title="独立复测" value={retest} hint="十六天验证里第 15 天的静默复测，在研究与实验里单独计分，不混进上面两项" />
        </div>
        <p className="mt-2 text-[13px] text-ink-2">
          想单独测一测撤掉提示后能不能自己开始？可以参加自愿的
          <button type="button" onClick={() => go('lab')} className="mx-1 font-medium text-accent-ink underline underline-offset-2">
            研究与实验
          </button>
          ，日常使用不需要它。
        </p>
        <p className="mt-3 text-[13px] text-ink-2">
          一共 {rounds.length} 轮，已结束 {ended.length} 轮，其中 {started.length} 轮启动过（包括你确认的）。
        </p>
        {coach.identity.scope === 'demo' && (
          <p className="mt-1 text-[13px] text-muted">这是演示账号：轮次照样记，但都不用于学习，所以上面的数都是空的。</p>
        )}
      </section>

      {stats.length > 0 && (
        <section className="card p-5 sm:p-6" aria-labelledby="review-patterns">
          <h2 id="review-patterns" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Sparkles size={16} aria-hidden className="text-accent" /> 我的陪跑规律
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            按陪跑分类分开算。三项标签各自数：本轮启动（五分钟内、没追加求助）、下次自主（同上）、提示负担（只算你评价过的）。个人学习在 P4 才会用到，现在只是记录。
          </p>
          <div className="mt-3 space-y-3">
            {stats.map((f) => {
              const rec = recommend(rounds, f.family, coach.settings.mode ?? 'direct')
              return (
                <div key={f.family} className="rounded-xl bg-canvas p-3.5">
                  <p className="text-[14px] font-medium text-ink">
                    {FAMILY_LABEL[f.family]} <span className="font-normal text-muted">· {f.labeled} / {f.rounds} 轮有标签</span>
                  </p>
                  <p className="mt-1 text-[13px] text-ink-2">
                    本轮启动 {pct(f.start)} · 下次自主 {pct(f.next)} · 觉得提示多 {pct(f.burden)}
                  </p>
                  {model.byFamily[f.family] && (
                    <p className="mt-1 text-[12px] text-muted">
                      自适应模型已训练：启动 {model.byFamily[f.family]!.start.n} 次 · 下次自主 {model.byFamily[f.family]!.next.n} 次 · 提示负担 {model.byFamily[f.family]!.burden.n} 次
                    </p>
                  )}
                  {Object.keys(f.modes).length > 0 && (
                    <p className="mt-1 text-[12px] text-muted">
                      最近 40 轮：
                      {Object.entries(f.modes)
                        .map(([m, v]) => `${m === 'other' ? '原版入口' : MODE_LABEL[m as keyof typeof MODE_LABEL]} ${v!.success}/${v!.n}`)
                        .join('，')}
                    </p>
                  )}
                  <p className="mt-1 text-[12px] text-muted">
                    现在的建议：{MODE_LABEL[rec.mode]} · {rec.why}
                  </p>
                </div>
              )
            })}
          </div>
        </section>
      )}

      <section className="card p-5 sm:p-6" aria-labelledby="review-rounds">
        <h2 id="review-rounds" className="text-[15px] font-semibold text-ink">
          逐轮记录
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted">同一件事的几轮放在一起，不算成几件完成。改了哪一轮，统计都会从全部记录重新算。</p>
        <ul className="mt-3 divide-y divide-line">
          {tasks.slice(0, 40).map(({ task, rounds: rs }) => (
            <TaskRounds
              key={task}
              taskId={task}
              rounds={rs}
              outcome={(id) => byRound.get(id)!}
              onAgain={() => {
                // 先回到“现在”（会把首页视图重置），再打开本轮面板
                go('now')
                const r = round.begin(task, { fresh: true })
                if (r === 'busy') showToast('还有一轮没结束：先回到那一轮，结束它或者稍后继续')
                else if (r === 'missing') showToast('这件事已经完成或不在清单里了')
                else if (r === 'blocked') showToast('这件事正在另一个窗口里进行')
              }}
              title={taskById(state, task)?.title ?? round.data.queue.find((q) => q.task === task)?.title}
              done={taskById(state, task)?.status === 'done'}
              draft={round.data.drafts[task]}
            />
          ))}
        </ul>
      </section>
    </div>
  )
}

function Metric({ title, value, hint }: { title: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl bg-canvas px-3.5 py-3">
      <div className="text-[12px] text-muted">{title}</div>
      <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-ink">{value}</div>
      <div className="mt-0.5 text-[12px] leading-snug text-muted">{hint}</div>
    </div>
  )
}

function TaskRounds({
  taskId,
  rounds,
  outcome,
  onAgain,
  title,
  done,
  draft,
}: {
  taskId: string
  rounds: Round[]
  outcome: (id: string) => RoundOutcome
  onAgain: () => void
  title?: string
  done: boolean
  draft?: { text: string; next?: string }
}) {
  const [open, setOpen] = useState(false)
  const latest = rounds[0]
  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-2 text-left">
          <ChevronDown size={16} aria-hidden className={cx('mt-0.5 shrink-0 text-muted transition-transform', open && 'rotate-180')} />
          <span className="min-w-0">
            <span className="wrap-anywhere block text-[14px] font-medium leading-snug text-ink">{title ?? '这件事已经不在清单里了'}</span>
            <span className="mt-0.5 block text-[12px] text-muted">
              {rounds.length} 轮 · 最近 {when(latest.startedAt)} · {STATUS[latest.status]}
              {done ? ' · 事情已完成' : ''}
            </span>
          </span>
        </button>
        {!done && title && (
          <Button size="sm" variant="ghost" icon={<RotateCcw size={14} aria-hidden />} onClick={onAgain}>
            再做一次
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2 pl-6 animate-fade-in">
          {(draft?.text.trim() || draft?.next) && (
            <div className="rounded-lg bg-canvas px-3 py-2 text-[13px] text-ink-2">
              {draft.text.trim() && <pre className="whitespace-pre-wrap break-words font-sans">{draft.text}</pre>}
              {draft.next && <p className="mt-1">下次 · {draft.next}</p>}
              <p className="mt-1 text-[12px] text-muted">随手写和留话只存在这台设备上，不是正式成果，也不会自动发布。</p>
            </div>
          )}
          {rounds.map((r) => (
            <RoundRow key={r.id} r={r} o={outcome(r.id)} taskId={taskId} />
          ))}
        </div>
      )}
    </li>
  )
}

function RoundRow({ r, o }: { r: Round; o: RoundOutcome; taskId: string }) {
  const { coach, showToast } = useApp()
  const [open, setOpen] = useState(false)
  const [why, setWhy] = useState(false)
  const live = r.fixes.filter((f) => !f.undone)
  const lastFix = live[live.length - 1]
  const fix = (answer: OutcomeAnswer) => {
    if ((r.answer ?? 'detected') === answer) return
    coach.review(r.id, 'outcome_fix', { answer }, lastFix?.id)
    showToast(answer === 'unsure' ? '改成了不确定：这一轮不用于学习，原来的记录还在' : '已更正，统计按新的结果重新算')
  }
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-left text-[13px]">
        <span className="text-ink">{when(r.startedAt)}</span>
        <span className="text-muted">
          {ENTRY[r.entry]}
          {r.mode ? ` · ${MODE_LABEL[r.mode]}` : ''} · {STATUS[r.status]}
        </span>
        {finalStarted(r) ? <Pill tone="accent">启动过</Pill> : <Pill tone="neutral">没检测到动手</Pill>}
        {!o.labeled && <Pill tone="outline">不用于学习</Pill>}
        {r.answer && <Pill tone="sky">更正过</Pill>}
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-[13px] text-ink-2 animate-fade-in">
          <p>
            {evidenceText(r)} · 求助 {r.evidence.helpCount} 次 · {o.shown ? '显示过提示' : '没显示提示'}
            {r.plannedHintAt && !o.shown ? '（有计划但没显示，不算提示过）' : ''} · 提示量{' '}
            {r.burden ? { ok: '刚好', many: '有点多', few: '还想多一些' }[r.burden] : '未评价'}
          </p>
          <p className="text-muted">{labelText(o)}</p>
          {r.decision && (
            <div>
              <button onClick={() => setWhy(!why)} aria-expanded={why} className="hit text-[12px] font-medium text-accent hover:underline">
                为什么这样提示（{ARMS[r.decision.arm]?.label ?? '方案'}）
              </button>
              {why && <AutoWhy d={r.decision} />}
            </div>
          )}
          {r.status !== 'open' && (
            <>
              <div role="radiogroup" aria-label="前五分钟动手了吗" className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] text-muted">前五分钟动手了吗</span>
                {ANSWER.map(([a, label]) => (
                  <button
                    key={a}
                    role="radio"
                    aria-checked={(r.answer ?? 'detected') === a}
                    onClick={() => fix(a)}
                    className={cx(
                      'min-h-7 rounded-full border px-2.5 text-[12px] transition-colors touch:min-h-10',
                      (r.answer ?? 'detected') === a ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
                    )}
                  >
                    {label}
                  </button>
                ))}
                {lastFix && (
                  <button
                    onClick={() => {
                      coach.review(r.id, 'fix_undo', undefined, lastFix.id)
                      showToast('撤销了这次更正，回到上一个版本')
                    }}
                    className="hit inline-flex items-center gap-1 rounded-md text-[12px] text-muted hover:text-ink"
                  >
                    <Undo2 size={12} aria-hidden /> 撤销更正
                  </button>
                )}
              </div>
              <div role="radiogroup" aria-label="这一轮的提示量" className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] text-muted">提示量</span>
                {BURDEN.map(([b, label]) => (
                  <button
                    key={b}
                    role="radio"
                    aria-checked={(r.burden ?? 'none') === b}
                    onClick={() => (r.burden ?? 'none') !== b && coach.review(r.id, 'burden_fix', { burden: b })}
                    className={cx(
                      'min-h-7 rounded-full border px-2.5 text-[12px] transition-colors touch:min-h-10',
                      (r.burden ?? 'none') === b ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {(o.labeled || r.learn === false) && (
                <button
                  onClick={() => {
                    coach.review(r.id, 'learn_set', { use: r.learn === false })
                    showToast(r.learn === false ? '重新纳入了，前后几轮的标签一起重算' : '撤回了这一轮：不用于学习，前后几轮的关联也断开')
                  }}
                  className="hit text-[12px] font-medium text-accent hover:underline"
                >
                  {r.learn === false ? '重新纳入学习' : '这一轮记错了，不用于学习'}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 七天回顾（J01）：任务完成和启动轮次并列，各自写明日界。
 * 完成按任务日（凌晨 5 点前算前一天，和“做到了”一样）；启动按轮次开始时所在时区的自然日。
 */
export function WeekBoardCard({ board, withSentence = true }: { board: WeekBoard; withSentence?: boolean }) {
  const label = (d: string) => {
    const [, m, day] = d.split('-')
    return `${Number(m)}/${Number(day)}`
  }
  const doneTotal = board.done.reduce((a, b) => a + b, 0)
  const startTotal = board.starts.reduce((a, b) => a + b, 0)
  return (
    <div className="mt-4 border-t border-line pt-4">
      <div>
        {/* 固定列宽：手机上九列也放得下，“今天”那列不用横向滚动才看得到 */}
        <table className="w-full table-fixed border-separate border-spacing-y-1 text-center text-[11px] tabular-nums sm:text-[13px]">
          <caption className="sr-only">最近七天的完成件数和启动轮次</caption>
          <thead>
            <tr className="text-[12px] text-muted">
              <th scope="col" className="w-[3.25rem] text-left font-normal sm:w-20">
                <span className="sr-only sm:not-sr-only">最近 7 天</span>
              </th>
              {board.days.map((d, i) => (
                <th key={d} scope="col" className="font-normal">
                  {i === 6 ? (
                    '今天'
                  ) : (
                    <>
                      <span className="sm:hidden" aria-label={label(d)}>
                        {Number(d.slice(8))}日
                      </span>
                      <span className="hidden sm:inline">{label(d)}</span>
                    </>
                  )}
                </th>
              ))}
              <th scope="col" className="font-normal">
                合计
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="text-left font-medium text-ink-2">
                做到了
              </th>
              {board.done.map((n, i) => (
                <td key={i} className={n ? 'font-semibold text-accent-ink' : 'text-muted'}>
                  {n || '·'}
                </td>
              ))}
              <td className="font-semibold text-ink">{doneTotal}</td>
            </tr>
            <tr>
              <th scope="row" className="text-left font-medium text-ink-2">
                启动
              </th>
              {board.starts.map((n, i) => (
                <td key={i} className={n ? 'font-semibold text-sky-ink' : 'text-muted'}>
                  {n || '·'}
                </td>
              ))}
              <td className="font-semibold text-ink">{startTotal}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">
        做到了：和“做到了”页同一种算法，做完的事、周期事项的这一次、计划外补记都算，按任务日（凌晨 5 点前算前一天，补记按你选的那天）{withSentence ? '；上面那句“完成了几个行动”只数做完的事' : ''}。启动：动手过的陪跑轮次（包括你确认的），按开始时所在时区的自然日（零点换天），续做不另算。同一件事试了几轮，完成仍只算一件。
        {board.unknownTz > 0 ? ` 另有 ${board.unknownTz} 轮没有时区信息，没法归到哪天，没算进来。` : ''}
      </p>
    </div>
  )
}
