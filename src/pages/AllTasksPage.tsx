import { useDeferredValue, useState, type ReactNode } from 'react'
import {
  Archive,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  FileText,
  Hourglass,
  Inbox,
  Plus,
  RefreshCcw,
  Search,
  Target,
  X,
} from 'lucide-react'
import type { AppState, Bucket, Task } from '../data/types'
import { BUCKET_LABEL, useApp } from '../state/store'
import { daysFromToday, dueLabel, relativeTime } from '../lib/dates'
import { Button, CategoryTag, Empty, IconButton, Pill, cx } from '../components/ui'

/*
 * 全部事项：记下的所有事都在这一页，按所在的位置分组。
 * 日常只看首页那一件；这里是想“找一件事”“看看一共有哪些”时用的，所以不在主导航里。
 * - 默认只列没做完的；做完的收在最下面，点开才显示
 * - 搜索标题、备注和时间说明；按位置筛选，每个位置的数字跟着搜索变
 * - 点一行打开详情，在详情里改、移动、设为当前行动，和别的页面共用同一份数据
 */

const ORDER: Bucket[] = ['inbox', 'plan', 'maintain', 'later', 'archived']

const ICON: Record<Bucket, ReactNode> = {
  inbox: <Inbox size={16} aria-hidden />,
  plan: <Target size={16} aria-hidden />,
  maintain: <RefreshCcw size={16} aria-hidden />,
  later: <Hourglass size={16} aria-hidden />,
  archived: <Archive size={16} aria-hidden />,
}

const HINT: Record<Bucket, string> = {
  inbox: '还没放好的，去“待整理”可以让 AI 建议去处',
  plan: '当前路线上的行动，按阶段排',
  maintain: '生活事务和休息，照常进行',
  later: '现在不做，放着不会丢',
  archived: '随时可以恢复',
}

type Filter = 'all' | Bucket

/** 每组里的顺序：待整理新的在上；规划按阶段、再按阶段里的先后；其余保持记下的顺序 */
function sortGroup(s: AppState, b: Bucket, items: Task[]) {
  if (b === 'inbox') return [...items].sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1))
  if (b === 'plan') {
    const idx = (t: Task) => {
      const i = s.stages.findIndex((st) => st.id === t.stageId)
      return i < 0 ? s.stages.length : i
    }
    return [...items].sort((x, y) => idx(x) - idx(y) || x.order - y.order)
  }
  return items
}

export function AllTasksPage() {
  const { state, go } = useApp()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [showDone, setShowDone] = useState(false)
  const q = useDeferredValue(query.trim().toLowerCase())

  const matched = state.tasks.filter((t) => !q || [t.title, t.note, t.schedule].some((v) => v?.toLowerCase().includes(q)))
  const open = matched.filter((t) => t.status !== 'done')
  const done = matched
    .filter((t) => t.status === 'done' && (filter === 'all' || t.bucket === filter))
    .sort((x, y) => ((x.doneAt ?? '') < (y.doneAt ?? '') ? 1 : -1))
  const count = (f: Filter) => open.filter((t) => f === 'all' || t.bucket === f).length
  const groups = ORDER.filter((b) => filter === 'all' || b === filter)
    .map((b) => ({ b, items: sortGroup(state, b, open.filter((t) => t.bucket === b)) }))
    .filter((g) => g.items.length)
  const shown = groups.reduce((n, g) => n + g.items.length, 0)

  const capture = () => {
    go('inbox')
    // 切页后 App 会把焦点放到主要内容开头，等它做完再把焦点交给输入框
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('capture-input')?.focus()))
  }

  return (
    <div className="mx-auto w-full max-w-[820px]">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-[26px] font-semibold tracking-tight">全部事项</h1>
          <p className="mt-1 text-[14px] leading-relaxed text-muted">记下的事都在这里。日常不用看这一页，首页那一件就够了。</p>
        </div>
        <Button size="sm" variant="soft" icon={<Plus size={15} aria-hidden />} onClick={capture}>
          记一件新的事
        </Button>
      </header>

      <div className="card flex items-center gap-2 pl-3.5 pr-1.5 transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:ring-4 focus-within:ring-accent/10">
        <Search size={16} aria-hidden className="shrink-0 text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              setQuery('')
            }
          }}
          aria-label="搜索事项"
          placeholder="搜索，例如：简历、电费"
          enterKeyHint="search"
          className="min-h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <IconButton label="清空搜索" onClick={() => setQuery('')}>
            <X size={15} aria-hidden />
          </IconButton>
        )}
      </div>

      <div role="group" aria-label="按位置筛选" className="mt-3 flex flex-wrap gap-1.5">
        {(['all', ...ORDER] as Filter[]).map((f) => {
          const active = filter === f
          return (
            <button
              key={f}
              aria-pressed={active}
              aria-label={`${f === 'all' ? '全部' : BUCKET_LABEL[f]}，${count(f)} 件`}
              onClick={() => setFilter(f)}
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors touch:h-11',
                active ? 'border-accent/30 bg-accent-soft font-medium text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong',
              )}
            >
              {f === 'all' ? '全部' : BUCKET_LABEL[f]}
              <span className={cx('tabular-nums', active ? 'text-accent-ink' : 'text-muted')}>{count(f)}</span>
            </button>
          )
        })}
      </div>

      {/* 搜索、筛选后读屏软件会听到结果数，不用自己去数 */}
      <p aria-live="polite" className="sr-only">
        {q || filter !== 'all' ? `没做完的有 ${shown} 件${done.length ? `，做完的 ${done.length} 件` : ''}` : ''}
      </p>

      <div className="mt-5 space-y-4">
        {groups.map((g) => (
          <section key={g.b} aria-labelledby={`all-${g.b}`} className="card p-4 sm:p-5">
            <h2 id={`all-${g.b}`} className="flex items-center gap-2 text-[15px] font-semibold">
              <span className="text-muted">{ICON[g.b]}</span>
              {BUCKET_LABEL[g.b]}
              <span className="text-[13px] font-normal tabular-nums text-muted">{g.items.length}</span>
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">{HINT[g.b]}</p>
            <ul className="-mx-2 mt-2 space-y-0.5">
              {g.items.map((t) => (
                <Row key={t.id} task={t} />
              ))}
            </ul>
          </section>
        ))}

        {!groups.length &&
          (q ? (
            <Empty
              icon={<Search size={24} />}
              title={`没有找到“${query.trim()}”`}
              hint={done.length ? `做完的事里有 ${done.length} 件，在下面。` : '换个说法试试，或者看看是不是记在了别的地方。'}
              action={
                <Button size="sm" onClick={() => setQuery('')}>
                  清空搜索
                </Button>
              }
            />
          ) : (
            <Empty
              icon={filter === 'all' ? <CircleCheck size={24} /> : ICON[filter]}
              title={filter === 'all' ? '没有没做完的事' : `“${BUCKET_LABEL[filter]}”里暂时没有没做完的事`}
            />
          ))}

        {done.length > 0 && (
          <section aria-label="已完成" className="pt-1">
            <button
              onClick={() => setShowDone((v) => !v)}
              aria-expanded={showDone}
              aria-controls="all-done"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-[14px] font-medium text-ink-2 hover:text-ink touch:min-h-11"
            >
              <ChevronDown size={16} aria-hidden className={cx('transition-transform', showDone && 'rotate-180')} />
              已完成 <span className="tabular-nums">{done.length}</span> 件
              <span className="text-[13px] font-normal text-muted">{showDone ? '收起' : '显示'}</span>
            </button>
            {showDone && (
              <ul id="all-done" className="card mt-2 animate-fade-in space-y-0.5 p-2 sm:p-3">
                {done.map((t) => (
                  <Row key={t.id} task={t} showBucket />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  )
}

function Row({ task, showBucket = false }: { task: Task; showBucket?: boolean }) {
  const { state, openTask, round } = useApp()
  const isFocus = state.focusTaskId === task.id
  // 同一件事在各处的状态一致（B07）：在稍后做里、正在进行本轮的，这里也标出来
  const queued = round.data.queue.some((q) => q.task === task.id)
  const inRound = round.session?.task === task.id
  const done = task.status === 'done'
  const stageIdx = task.stageId ? state.stages.findIndex((s) => s.id === task.stageId) : -1
  const stage = stageIdx >= 0 ? state.stages[stageIdx] : undefined

  return (
    <li>
      <button onClick={() => openTask(task.id)} className="group flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-canvas touch:min-h-12">
        {done ? (
          <CircleCheck size={18} aria-hidden className="mt-px shrink-0 text-accent" />
        ) : isFocus ? (
          <span aria-hidden className="mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 border-accent">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          </span>
        ) : (
          <Circle size={18} aria-hidden className="mt-px shrink-0 text-control" />
        )}
        <span className="min-w-0 flex-1">
          <span className={cx('wrap-anywhere block text-[14px] leading-snug', done ? 'text-muted line-through decoration-faint' : 'text-ink group-hover:text-accent-ink')}>
            {task.title}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
            {done && <span className="sr-only">已完成</span>}
            {isFocus && <Pill tone="accent">当前</Pill>}
            {inRound && <Pill tone="accent">本轮进行中</Pill>}
            {queued && !done && <Pill tone="outline">稍后做</Pill>}
            {task.status === 'draft' && (
              <Pill tone="sky" icon={<FileText size={11} aria-hidden />}>
                草稿
              </Pill>
            )}
            {showBucket && <span>{BUCKET_LABEL[task.bucket]}</span>}
            {stage && (
              <span>
                阶段 {stageIdx + 1} · {stage.title}
              </span>
            )}
            {task.due && !done && (
              <span className={cx('inline-flex items-center gap-1', daysFromToday(task.due) <= 3 && 'font-medium text-amber-ink')}>
                <CalendarClock size={12} aria-hidden /> {dueLabel(task.due)}
              </span>
            )}
            {task.rest && <span className="text-sky-ink">休息</span>}
            {task.schedule && <span>{task.schedule}</span>}
            {!stage && !task.rest && !task.schedule && task.category !== '其他' && <CategoryTag category={task.category} />}
            {done && task.doneAt && <span>{relativeTime(task.doneAt)} 完成</span>}
          </span>
        </span>
        <ChevronRight size={16} aria-hidden className="mt-0.5 shrink-0 text-ghost transition-colors group-hover:text-ink-2" />
      </button>
    </li>
  )
}
