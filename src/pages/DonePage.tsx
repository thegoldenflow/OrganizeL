import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleCheck, CornerDownLeft, Flag, Mail, Repeat, Sparkles, Trophy, X } from 'lucide-react'
import type { Task } from '../data/types'
import { uid, useApp } from '../state/store'
import { COUNTED, PLANNED, dayLabel, doneCounts, doneItems, groupByDay, matchOpenTasks, type DoneItem, type DoneKind } from '../state/done'
import { track } from '../lib/activity'
import { addDays, dayOf } from '../lib/dates'
import { Button, Empty, IconButton, cx } from '../components/ui'

/*
 * “做到了”：做完的事都列在这里。
 * - 之前记下的事（规划、待整理、维持安排里的）做完了，自动出现，不用另外补记
 * - 计划外做成的（帮朋友看了简历、把衣服洗完了），在这里记一笔，一样算数
 * - 记的这句话像之前记下、还没做完的某件事，就问一句“是这件吗”，勾掉它，免得同一件事记两遍
 * 数据从哪儿来、怎么算件数，见 state/done.ts
 */

const KIND: Record<DoneKind, { icon: ReactNode; dot: string }> = {
  task: { icon: <CircleCheck size={14} aria-hidden />, dot: 'bg-accent text-on-accent' },
  recurring: { icon: <Repeat size={13} aria-hidden />, dot: 'bg-accent-soft text-accent-ink' },
  stage: { icon: <Flag size={13} aria-hidden />, dot: 'bg-sky-soft text-sky-ink' },
  good_news: { icon: <Mail size={13} aria-hidden />, dot: 'bg-amber-soft text-amber-ink' },
  win: { icon: <Sparkles size={13} aria-hidden />, dot: 'bg-plum-soft text-plum-ink' },
}

type Filter = 'all' | 'planned' | 'unplanned'

const hm = (at: string) => {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function DonePage() {
  const { state } = useApp()
  const items = doneItems(state)
  const counts = doneCounts(items)
  // 刚记上的那一条：在列表里亮一下，眼睛知道它去哪儿了
  const [fresh, setFresh] = useState<string | null>(null)
  useEffect(() => {
    if (!fresh) return
    const t = window.setTimeout(() => setFresh(null), 2400)
    return () => window.clearTimeout(t)
  }, [fresh])

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <header className="mb-5">
        <h1 className="text-[26px] font-semibold tracking-tight">做到了</h1>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">做完的事都在这里。之前记下的事做完了会自动出现；计划外做成的，自己记一笔，一样算数。</p>
      </header>

      <section className="card p-5 sm:p-6" aria-label="做成了几件">
        {counts.today > 0 ? (
          <p className="text-[16px] leading-relaxed text-ink">
            今天做到了 <b className="font-semibold tabular-nums text-accent-ink">{counts.today}</b> 件。
          </p>
        ) : (
          <p className="text-[16px] leading-relaxed text-ink">今天还没有记上的。做完一件会自动出现；计划外做成的，在下面记一笔。</p>
        )}
        {counts.total > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-[13px] leading-relaxed text-muted">
            <Trophy size={14} aria-hidden className="mt-[3px] shrink-0 text-accent" />
            <span>
              最近 7 天 <b className="font-semibold tabular-nums text-ink-2">{counts.week}</b> 件，一共 <b className="font-semibold tabular-nums text-ink-2">{counts.total}</b> 件
              {counts.unplanned > 0 && (
                <>
                  ，其中计划外的 <b className="font-semibold tabular-nums text-ink-2">{counts.unplanned}</b> 件
                </>
              )}
              。
            </span>
          </p>
        )}
      </section>

      <AddWin onAdded={setFresh} />

      <DoneList items={items} fresh={fresh} />
    </div>
  )
}

/** 记一件做成的事：计划外的直接记上；像之前记下、还没做完的某件，就问一句要不要勾掉那件 */
function AddWin({ onAdded }: { onAdded: (key: string) => void }) {
  const { state, dispatch, showToast, announce } = useApp()
  const [text, setText] = useState('')
  const [yesterday, setYesterday] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const matches = matchOpenTasks(state, text)

  const add = () => {
    const title = text.trim()
    if (!title) return
    const snap = state
    const id = uid('w')
    const day = dayOf(yesterday ? addDays(new Date(), -1) : new Date())
    dispatch({ type: 'add_win', id, title, day })
    setText('')
    setYesterday(false)
    onAdded(`w:${id}`)
    announce(`记上了：${title}`)
    showToast(yesterday ? '记上了，算在昨天' : '记上了', () => {
      dispatch({ type: 'load', state: snap })
      track({ type: 'undo', data: { what: 'win_added', winId: id } })
      showToast('已撤销')
    })
    inputRef.current?.focus()
  }

  const checkOff = (t: Task) => {
    const snap = state
    const recurring = t.bucket === 'maintain' && !!t.schedule
    dispatch({ type: 'complete_task', taskId: t.id })
    setText('')
    setYesterday(false)
    announce(recurring ? `记下了这一次：${t.title}` : `勾掉了：${t.title}`)
    showToast(recurring ? '记下了这一次' : '勾掉了，这件算做完了', () => {
      dispatch({ type: 'load', state: snap })
      track({ type: 'undo', taskId: t.id, data: { what: 'complete' } })
      showToast('已撤销')
    })
    inputRef.current?.focus()
  }

  return (
    <section className="mt-5" aria-labelledby="add-win-title">
      <h2 id="add-win-title" className="mb-2 px-1 text-[15px] font-semibold text-ink">
        还做成了什么？
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
        className="card flex flex-wrap items-center gap-2 p-2 pl-4 transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:ring-4 focus-within:ring-accent/10"
      >
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="done"
          maxLength={200}
          placeholder="比如：帮朋友看了简历、把衣服洗完了"
          aria-label="记一件做成的事"
          aria-describedby="add-win-hint"
          className="h-10 min-w-0 flex-1 basis-[12em] bg-transparent text-[15px] outline-none touch:h-11"
        />
        {/* 窄屏放不下一行时，这一组换到下一行、靠右（按钮在拇指那一侧） */}
        <div className="ml-auto flex items-center gap-2">
          <div role="group" aria-label="算在哪天" className="flex rounded-lg bg-sunken p-0.5">
            {[false, true].map((y) => (
              <button
                key={String(y)}
                type="button"
                aria-pressed={yesterday === y}
                onClick={() => setYesterday(y)}
                className={cx(
                  'h-8 rounded-md px-2.5 text-[13px] transition-colors touch:h-10',
                  yesterday === y ? 'bg-surface font-medium text-ink shadow-[var(--shadow-card)]' : 'text-muted hover:text-ink',
                )}
              >
                {y ? '昨天' : '今天'}
              </button>
            ))}
          </div>
          <Button type="submit" variant={text.trim() ? 'primary' : 'secondary'} disabled={!text.trim()} iconRight={<CornerDownLeft size={14} aria-hidden />}>
            记上
          </Button>
        </div>
      </form>
      <p id="add-win-hint" className="mt-2 px-1 text-[12px] leading-relaxed text-muted">
        小事也算：回了一封拖了很久的邮件、出门走了一圈。之前记下的事做完了会自动出现，不用在这里再记。
      </p>

      {matches.length > 0 && (
        <div className="mt-3 animate-fade-in rounded-xl border border-line bg-surface p-3 sm:p-4" role="region" aria-label="之前记下的、差不多的事">
          <p className="text-[13px] leading-relaxed text-ink-2">
            之前记下的事里有差不多的，是这件吗？勾掉它，就不用再记一遍{yesterday ? '（勾掉的算今天完成）' : ''}。
          </p>
          <ul className="mt-2 space-y-1.5">
            {matches.map((t) => {
              const recurring = t.bucket === 'maintain' && !!t.schedule
              return (
                <li key={t.id} className="flex items-center gap-3 rounded-lg bg-canvas/60 px-3 py-2">
                  <span className="min-w-0 flex-1 text-[14px] leading-snug text-ink">{t.title}</span>
                  <Button size="sm" variant="soft" icon={<Check size={14} aria-hidden />} onClick={() => checkOff(t)} aria-label={`${recurring ? '记一次' : '勾掉'}：${t.title}`}>
                    {recurring ? '记一次' : '勾掉它'}
                  </Button>
                </li>
              )
            })}
          </ul>
          <p className="mt-2 text-[12px] text-muted">都不是的话，点“记上”，算计划外的。</p>
        </div>
      )}
    </section>
  )
}

function DoneList({ items, fresh }: { items: DoneItem[]; fresh: string | null }) {
  const [filter, setFilter] = useState<Filter>('all')
  const planned = items.filter((x) => PLANNED.has(x.kind)).length
  const unplanned = items.filter((x) => x.kind === 'win').length
  const shown = items.filter((x) => filter === 'all' || (filter === 'planned' ? PLANNED.has(x.kind) : x.kind === 'win'))
  const groups = groupByDay(shown)

  return (
    <section className="card mt-6 p-5 sm:p-6" aria-labelledby="done-list-title">
      <h2 id="done-list-title" className="text-[15px] font-semibold text-ink">
        做完的事
      </h2>
      {items.length === 0 ? (
        <div className="mt-4">
          <Empty icon={<Trophy size={22} />} title="还没有做完的事" hint="之前记下的事做完一件，或者在上面记一件计划外做成的，就会出现在这里。" />
        </div>
      ) : (
        <>
          <div role="group" aria-label="按来源筛选" className="scroll-thin -mx-1 mb-4 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
            <Chip active={filter === 'all'} onClick={() => setFilter('all')} label="全部" count={items.length} />
            <Chip active={filter === 'planned'} onClick={() => setFilter('planned')} label="计划内的" count={planned} />
            <Chip active={filter === 'unplanned'} onClick={() => setFilter('unplanned')} label="计划外的" count={unplanned} />
          </div>
          {groups.length === 0 ? (
            <p className="py-4 text-[13px] text-muted">{filter === 'unplanned' ? '还没记过计划外的事。' : '这一类还没有。'}</p>
          ) : (
            groups.map((g) => {
              const n = g.items.filter((x) => COUNTED.has(x.kind)).length
              return (
                <div key={g.day} className="mb-5 last:mb-0">
                  <h3 className="mb-1.5 text-[12px] font-medium text-muted">
                    {dayLabel(g.day)}
                    {n > 0 && <span className="ml-1.5 tabular-nums">· {n} 件</span>}
                  </h3>
                  <ul className="-mx-2">
                    {g.items.map((x) => (
                      <Row key={x.key} item={x} fresh={fresh === x.key} />
                    ))}
                  </ul>
                </div>
              )
            })
          )}
        </>
      )}
    </section>
  )
}

function Row({ item: x, fresh }: { item: DoneItem; fresh: boolean }) {
  const { state, dispatch, openTask, showToast } = useApp()
  const k = KIND[x.kind]
  // 补记的（记的是昨天做成的事）：时间是记下的时间，不是做的时间，不显示钟点
  const late = x.kind === 'win' && x.day !== dayOf(new Date(x.at))
  const meta = `${x.from}${late ? ' · 补记的' : ` · ${hm(x.at)}`}`

  const remove = () => {
    const snap = state
    dispatch({ type: 'remove_win', id: x.winId! })
    showToast('删掉了这一条', () => {
      dispatch({ type: 'load', state: snap })
      track({ type: 'undo', data: { what: 'win_removed', winId: x.winId } })
      showToast('已撤销')
    })
  }

  const body = (
    <>
      <span className={cx('mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full', k.dot)}>{k.icon}</span>
      <span className="min-w-0 flex-1">
        <span className={cx('block text-[14px] leading-snug text-ink', x.kind === 'stage' && 'font-medium')}>
          {x.kind === 'stage' ? `走完了“${x.title}”这个阶段` : x.title}
        </span>
        {x.detail && <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{x.detail}</span>}
        <span className="mt-0.5 block text-[12px] text-muted">{meta}</span>
      </span>
    </>
  )

  return (
    <li className={cx('flex items-start gap-1 rounded-lg transition-colors duration-700', fresh && 'bg-accent-soft/60')}>
      {x.taskId && state.tasks.some((t) => t.id === x.taskId) ? (
        <button onClick={() => openTask(x.taskId!)} className="flex min-w-0 flex-1 items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-canvas">
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-3 px-2 py-2">{body}</div>
      )}
      {x.kind === 'win' && (
        <IconButton label={`删掉：${x.title}`} onClick={remove} className="mr-1 mt-1">
          <X size={15} aria-hidden />
        </IconButton>
      )}
    </li>
  )
}

function Chip({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors touch:h-11',
        active ? 'border-accent/40 bg-accent-soft font-medium text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong',
      )}
    >
      {label}
      <span className="tabular-nums text-muted">{count}</span>
    </button>
  )
}
