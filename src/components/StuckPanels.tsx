import { useState } from 'react'
import { Check, ChevronDown, Feather, Focus, Lightbulb, PackageSearch, Undo2 } from 'lucide-react'
import type { Task } from '../data/types'
import { useApp } from '../state/store'
import { THOUGHTS } from '../lib/mockAI'
import { focusPrimary } from '../lib/hooks'
import { useEditEvidence } from '../coach/useEvidence'
import { Button, cx } from './ui'

/*
 * “卡住了”之后的几个面板。首页行动卡和本轮面板（coach/RoundView.tsx）共用：
 * 缩小一步（太大了）、给一个开头（不知道怎么开始）、换个说法（怕做不好、无聊）、缺少材料。
 */

export function ShrinkPanel({ task }: { task: Task }) {
  const { dispatch, showToast, say } = useApp()
  const adj = task.adjust?.reason === 'too_big' ? task.adjust : null
  const [ok, setOk] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [showSource, setShowSource] = useState(false)
  const evidence = useEditEvidence(task.id, 'check')
  if (!adj) return null
  const total = adj.checks.length
  const all = ok.size === total

  const toggle = (id: string) =>
    setOk((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const backToRow = (id: string) => requestAnimationFrame(() => document.getElementById(`check-btn-${id}`)?.focus())
  const saveEdit = (id: string) => {
    const v = draft.trim()
    if (v) dispatch({ type: 'update_check', taskId: task.id, checkId: id, value: v })
    setOk((prev) => new Set(prev).add(id))
    setEditing(null)
    backToRow(id)
  }
  const confirm = () => {
    dispatch({ type: 'confirm_small', taskId: task.id })
    showToast('推进了一小步，已记到进展')
    say('确认好了，这就是一个具体推进。接下来可以让我按这些信息写草稿，也可以先停在这里。')
    focusPrimary()
  }

  return (
    <div className="animate-rise">
      <p className="text-[14px] leading-relaxed text-ink-2">看一眼下面几项对不对，不用改写。对的点一下，不对就直接改。</p>
      <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line">
        {adj.checks.map((c) => {
          const checked = ok.has(c.id)
          if (editing === c.id) {
            return (
              <li key={c.id} className="bg-surface px-4 py-2.5">
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    saveEdit(c.id)
                  }}
                >
                  <label htmlFor={`check-${c.id}`} className="w-[72px] shrink-0 text-[13px] text-muted">
                    {c.label}
                  </label>
                  <input
                    id={`check-${c.id}`}
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    {...evidence}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape') return
                      e.stopPropagation()
                      setEditing(null)
                      backToRow(c.id)
                    }}
                    className="h-10 min-w-0 flex-1 rounded-lg border border-accent/50 bg-surface px-3 text-[14px] outline-none ring-4 ring-accent/10"
                  />
                  <Button type="submit" size="sm" variant="soft">
                    好了
                  </Button>
                </form>
              </li>
            )
          }
          return (
            <li key={c.id} className={cx('flex items-center gap-1 pr-2 transition-colors', checked ? 'bg-accent-softer' : 'bg-surface')}>
              <button
                id={`check-btn-${c.id}`}
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(c.id)}
                className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
              >
                <span
                  className={cx(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-[1.5px] transition-colors',
                    checked ? 'border-accent bg-accent text-on-accent' : 'border-control bg-surface',
                  )}
                >
                  {checked && <Check size={13} strokeWidth={3} aria-hidden />}
                </span>
                <span className="w-[72px] shrink-0 text-[13px] text-muted">{c.label}</span>
                <span className="min-w-0 text-[14px] text-ink">{c.value}</span>
              </button>
              <button
                onClick={() => {
                  setDraft(c.value)
                  setEditing(c.id)
                }}
                aria-label={`修改${c.label}`}
                className="hit shrink-0 rounded-md px-2 py-1 text-[13px] font-medium text-accent hover:bg-accent-soft"
              >
                改
              </button>
            </li>
          )
        })}
      </ul>

      {adj.source && (
        <div className="mt-2">
          <button
            onClick={() => setShowSource((v) => !v)}
            aria-expanded={showSource}
            className="hit inline-flex items-center gap-1 rounded-md py-1 text-[13px] text-muted hover:text-ink"
          >
            <ChevronDown size={14} aria-hidden className={cx('transition-transform', showSource && 'rotate-180')} />
            {showSource ? '收起原文' : '对照简历里现在的这段'}
          </button>
          {showSource && (
            <p className="mt-1.5 animate-fade-in whitespace-pre-wrap rounded-xl bg-sunken/70 px-4 py-3 text-[13px] leading-relaxed text-ink-2">{adj.source}</p>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Button data-primary-action variant="primary" size="lg" className="w-full sm:w-auto" icon={<Check size={17} aria-hidden />} onClick={confirm}>
          {all ? '都确认了，记一小步' : '没问题，记一小步'}
        </Button>
        <span className="text-center text-[12px] tabular-nums text-muted sm:text-left">{ok.size ? `已核对 ${ok.size}/${total}` : '逐项点一下，或者直接确认'}</span>
        <Button
          variant="ghost"
          className="sm:ml-auto"
          icon={<Undo2 size={15} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'set_adjust', taskId: task.id, adjust: undefined })
            focusPrimary()
          }}
        >
          换回原来的行动
        </Button>
      </div>
    </div>
  )
}

export function ExamplePanel({ task }: { task: Task }) {
  const { dispatch, showToast, say } = useApp()
  const adj = task.adjust?.reason === 'unknown' ? task.adjust : null
  const [text, setText] = useState(adj?.example ?? '')
  // 示例是程序写好的：改它时自己敲的字才算有效编辑
  const evidence = useEditEvidence(task.id, 'example')
  if (!adj) return null
  return (
    <div className="animate-rise">
      <p className="flex items-start gap-2 text-[14px] leading-relaxed text-ink-2">
        <Lightbulb size={16} aria-hidden className="mt-0.5 shrink-0 text-amber-ink" />
        {adj.hint}
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        {...evidence}
        rows={3}
        className="mt-3 w-full resize-y rounded-xl border border-line-strong bg-surface px-4 py-3 text-[15px] leading-relaxed text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
        aria-label="可直接修改的示例"
      />
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button
          data-primary-action
          variant="primary"
          size="lg"
          className="w-full sm:w-auto"
          disabled={!text.trim()}
          icon={<Check size={17} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'save_example', taskId: task.id, text })
            showToast('第一段已保存，已记到进展')
            say('第一段有了。剩下的可以让我接着写，你再改。')
            focusPrimary()
          }}
        >
          保存这一段
        </Button>
        <Button
          variant="ghost"
          icon={<Undo2 size={15} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'set_adjust', taskId: task.id, adjust: undefined })
            focusPrimary()
          }}
        >
          换回原来的行动
        </Button>
      </div>
    </div>
  )
}

/* ---------------- 卡住了：换个说法（CBT 想法改写） ---------------- */

/**
 * 担心做不好 / 无聊时：①选一句最像脑子里的话 ②给一个能马上行动的说法，可以改 ③只承诺开始 5／10 分钟。
 * 不追问、不打分；不想选可以直接开始。
 */
export function ReframePanel({ task, cal }: { task: Task; cal?: number }) {
  const { dispatch, setFocusMode, say } = useApp()
  const adj = task.adjust?.reason === 'afraid' || task.adjust?.reason === 'boring' ? task.adjust : null
  const [picked, setPicked] = useState<string | null>(null)
  const [text, setText] = useState('')
  if (!adj) return null
  const thoughts = THOUGHTS[adj.reason]
  const pick = (id: string) => {
    const t = thoughts.find((x) => x.id === id)!
    setPicked(id)
    // “来得及”这类过度乐观的想法：有真实数据时，用数据说话
    setText(id === 'plenty' && cal ? `同类事过去实际要 ${cal} 分钟左右，比感觉的久。先做 ${adj.minutes} 分钟，看看这次要多久。` : t.reframe)
  }
  const start = () => {
    const thought = thoughts.find((x) => x.id === picked)
    dispatch({
      type: 'log_progress',
      taskId: task.id,
      title: `换了个说法，开始 ${adj.minutes} 分钟：${adj.step}`,
      detail: thought ? `原来的想法：${thought.text} → ${text.trim() || thought.reframe}` : task.title,
    })
    setFocusMode(true)
    say(`只说好开始 ${adj.minutes} 分钟，到了想停就停。`)
  }
  return (
    <div className="animate-rise">
      <p className="flex items-start gap-2 text-[14px] leading-relaxed text-ink-2">
        <Feather size={16} aria-hidden className="mt-0.5 shrink-0 text-amber-ink" />
        {adj.reason === 'afraid' ? '担心做不好的时候，脑子里最像哪一句？' : '提不起劲的时候，脑子里最像哪一句？'}
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="脑子里的想法">
        {thoughts.map((t) => (
          <button
            key={t.id}
            role="radio"
            aria-checked={picked === t.id}
            onClick={() => pick(t.id)}
            className={cx(
              'rounded-full border px-3 py-1.5 text-[14px] transition-colors touch:py-2.5',
              picked === t.id ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
            )}
          >
            {t.text}
          </button>
        ))}
      </div>
      {picked && (
        <>
          <label htmlFor="reframe-text" className="mt-4 block text-[13px] text-muted">
            换个说法（可以改成你自己的话）
          </label>
          <textarea
            id="reframe-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            className="mt-1.5 w-full resize-y rounded-xl border border-line-strong bg-surface px-4 py-3 text-[15px] leading-relaxed text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
          />
        </>
      )}
      <p className="mt-3 text-[14px] text-ink-2">
        先只做：<span className="font-medium text-ink">{adj.step}</span>
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button data-primary-action variant="primary" size="lg" className="w-full sm:w-auto" icon={<Focus size={17} aria-hidden />} onClick={start}>
          开始 {adj.minutes} 分钟，到了可以停
        </Button>
        <Button
          variant="ghost"
          icon={<Undo2 size={15} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'set_adjust', taskId: task.id, adjust: undefined })
            focusPrimary()
          }}
        >
          换回原来的行动
        </Button>
      </div>
    </div>
  )
}

/* ---------------- 卡住了：缺少材料（D07） ---------------- */

/**
 * 缺少材料：把缺的东西写成一个问题，先做不依赖它的那一步。和“不知道怎么开始”分开：
 * 知道怎么做、只是东西还没到手，给开头没有用。问题可以记进待整理，回头去要
 */
export function MissingPanel({ task }: { task: Task }) {
  const { dispatch, showToast } = useApp()
  const adj = task.adjust?.reason === 'missing' ? task.adjust : null
  const [ask, setAsk] = useState(adj?.ask ?? '')
  if (!adj) return null
  const save = () => {
    const q = ask.trim()
    if (!q) return
    dispatch({ type: 'add_item', id: `i-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: `要到：${q}`, via: 'round' })
    showToast('缺的东西记进了待整理，先做不依赖它的部分')
    setAsk('')
  }
  return (
    <div className="animate-rise">
      <p className="flex items-start gap-2 text-[14px] leading-relaxed text-ink-2">
        <PackageSearch size={16} aria-hidden className="mt-0.5 shrink-0 text-amber-ink" />
        先把缺的东西写成一个问题，其他部分留空。
      </p>
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label htmlFor="missing-ask" className="sr-only">
          缺什么
        </label>
        <input
          id="missing-ask"
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          maxLength={80}
          placeholder="缺什么？比如：岗位描述的原文"
          className="h-11 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3.5 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
        />
        <Button type="submit" variant="secondary" disabled={!ask.trim()}>
          记进待整理
        </Button>
      </form>
      <p className="mt-3 text-[14px] text-ink-2">
        先做不依赖它的：<span className="font-medium text-ink">{adj.step}</span>
      </p>
      <div className="mt-3">
        <Button
          variant="ghost"
          icon={<Undo2 size={15} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'set_adjust', taskId: task.id, adjust: undefined })
            focusPrimary()
          }}
        >
          换回原来的行动
        </Button>
      </div>
    </div>
  )
}
