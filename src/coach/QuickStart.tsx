import { useRef, useState } from 'react'
import { ArrowRight, ListPlus, PenLine, Zap } from 'lucide-react'
import { uid, useApp } from '../state/store'
import { Button, cx } from '../components/ui'
import { familyOf, MODE_LABEL, MODE_NOTE, MODES, recommend } from './modes'
import type { Session } from './session'
import type { StartMode } from './types'
import { AutoExplain, useAutoAccept } from './AutoPanels'

/*
 * 直接开始一件事（B01、C01）：不用先定长期目标，输入一件事就先做五分钟。
 * 建的是一件待整理的临时事项（没有阶段），本轮结束后可以留在待整理、放进稍后做，或明确加入规划。
 *
 * 起步方式在这里单次选择，不改默认（C14）；近期同类的事做过几次之后给一条建议，选不选都能开始（C15）。
 * 用一次性的编号建事项：双击、重试都只建一件。
 */

const EXAMPLES = ['修改一条简历经历', '练习法语口语', '收拾书桌']
const EFFORT: [NonNullable<Session['effort']>, string][] = [
  ['easy', '很容易'],
  ['normal', '一般'],
  ['hard', '有点难'],
]

export function QuickStart({ prominent = false }: { prominent?: boolean }) {
  const { round, coach, showToast } = useApp()
  const [open, setOpen] = useState(prominent)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<StartMode | null>(null)
  const [effort, setEffort] = useState<Session['effort'] | ''>('')
  const [explain, setExplain] = useState(false)
  const accept = useAutoAccept()
  const requestId = useRef(uid('q'))
  const inputRef = useRef<HTMLInputElement>(null)
  // 关掉“直接开始”入口（B01 的回退）：已经建的临时事项照旧在待整理里
  if (coach.settings.quickStart === false) return null
  if (round.session) return null

  const fallback = coach.settings.mode === 'auto' && !coach.settings.autoOk ? 'direct' : (coach.settings.mode ?? 'direct')
  const chosen = mode ?? fallback
  const family = familyOf({ title, category: '其他' }, null, coach.settings.classifier)
  const rec = title.trim() ? recommend(coach.rounds, family, fallback) : null

  const start = () => {
    const text = title.trim()
    if (!text) {
      inputRef.current?.focus()
      return showToast('先写下想做的一件事')
    }
    const r = round.quickStart(requestId.current, text, { mode: chosen, effort: effort || undefined })
    if (r === 'started') {
      requestId.current = uid('q')
      setTitle('')
      setMode(null)
    } else if (r === 'busy') showToast('还有一轮没结束：先回到那一轮，结束它或者稍后继续')
  }
  const later = () => {
    const text = title.trim()
    if (!text) return inputRef.current?.focus()
    round.quickLater(requestId.current, text)
    requestId.current = uid('q')
    setTitle('')
    showToast('放进了稍后做，也在待整理里')
  }

  if (!open) {
    return (
      <button
        onClick={() => {
          setOpen(true)
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
        className="mt-4 flex min-h-12 w-full items-center gap-2 rounded-2xl border border-dashed border-line-strong px-4 text-left text-[14px] text-ink-2 transition-colors hover:border-accent/50 hover:text-ink"
      >
        <Zap size={16} aria-hidden className="text-accent" />
        临时做一件事
        <span className="text-muted">· 不进规划，先给它五分钟</span>
      </button>
    )
  }

  return (
    <section aria-labelledby="quick-title" className={cx('card mt-4 p-4 sm:p-5', prominent && 'mt-0 mb-4 border-accent/30')}>
      <h2 id="quick-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
        <Zap size={16} aria-hidden className="text-accent" />
        {prominent ? '不想先定方向？直接做一件事' : '临时做一件事'}
      </h2>
      <p className="mt-1 text-[13px] text-muted">只选一件，先给它五分钟，做多少都可以。会放在待整理里，之后再决定要不要纳入规划。</p>
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault()
          start()
        }}
      >
        <label htmlFor="quick-title-input" className="sr-only">
          现在想做的事
        </label>
        <div className="relative min-w-0 sm:flex-1">
          <PenLine size={16} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            id="quick-title-input"
            ref={inputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            autoComplete="off"
            placeholder="写下此刻想开始的事…"
            className="h-12 w-full rounded-xl border border-line bg-surface pl-10 pr-3.5 text-[16px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
          />
        </div>
        <Button type="submit" variant="soft" size="lg" iconRight={<ArrowRight size={16} aria-hidden />}>
          先做五分钟
        </Button>
      </form>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-muted">试一试</span>
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => {
              setTitle(ex)
              inputRef.current?.focus()
            }}
            className="min-h-8 rounded-full border border-line bg-surface px-3 text-[13px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink touch:min-h-11"
          >
            {ex}
          </button>
        ))}
        <button type="button" onClick={later} className="hit ml-auto inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-accent hover:underline">
          <ListPlus size={14} aria-hidden /> 稍后做
        </button>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <p className="text-[13px] font-medium text-ink-2">起步方式</p>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="这一次的起步方式">
          {[...MODES, 'auto' as const].map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={chosen === m}
              onClick={() => {
                // 自适应陪跑要先看说明、本人选了才用（P4）
                if (m === 'auto' && !coach.settings.autoOk) return setExplain(true)
                setExplain(false)
                setMode(m)
              }}
              className={cx(
                'min-h-8 rounded-full border px-3 text-[13px] transition-colors touch:min-h-11',
                chosen === m ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
              )}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        {explain && (
          <AutoExplain
            onAccept={(asDefault) => {
              accept(asDefault)
              setExplain(false)
              setMode(asDefault ? null : 'auto')
            }}
            onCancel={() => setExplain(false)}
          />
        )}
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          {rec && !rec.fallback && rec.mode !== chosen && chosen !== 'auto' ? (
            <>
              {rec.why}{' '}
              <button type="button" onClick={() => setMode(rec.mode)} className="hit font-medium text-accent hover:underline">
                试试「{MODE_LABEL[rec.mode]}」
              </button>
            </>
          ) : (
            MODE_NOTE[chosen]
          )}
          {mode && mode !== fallback && (
            <>
              {' '}
              <span>只用这一次。</span>
              <button
                type="button"
                onClick={() => {
                  coach.setSettings({ mode })
                  showToast(`默认起步方式改成了「${MODE_LABEL[mode]}」，下次开始时生效`)
                }}
                className="hit font-medium text-accent hover:underline"
              >
                设为默认
              </button>
            </>
          )}
        </p>
        <label className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-muted">
          现在的启动难度（选填，和精力分开记）
          <select
            value={effort}
            onChange={(e) => setEffort(e.target.value as Session['effort'] | '')}
            className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink-2 touch:h-11"
          >
            <option value="">不填</option>
            {EFFORT.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  )
}
