import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BatteryLow, Check, CornerDownLeft, Hand, LifeBuoy, Moon, Pause, Play, Sparkles, Timer, Undo2, VolumeX, X } from 'lucide-react'
import type { Task } from '../data/types'
import { taskById, uid, useApp, useBackHandler } from '../state/store'
import { stuckAdjust, THOUGHTS } from '../lib/mockAI'
import { useNow } from '../lib/hooks'
import { Button, IconButton, cx } from '../components/ui'
import { ExamplePanel, ShrinkPanel } from '../components/StuckPanels'
import { useEditEvidence } from './useEvidence'
import { familyOf, HELP, HELP_REASONS, MODE_LABEL, MODE_NOTE, MODES, OBSERVE_MS, promptFor, type HelpReason } from './modes'
import { taskOverride } from './rounds'
import { elapsed, type Session } from './session'
import { ARMS, autoDue, HORIZON_MS } from './adaptive'
import { decisionReason } from './autopilot'
import { AutoWhy } from './AutoPanels'
import type { StartMode } from './types'
import { EndRoundPanel } from './EndRoundPanel'
import { whereLabel } from './LaterQueue'
import { autoAsk, FAIL_TEXT, leadOf, tipOf, type AiKind, type AiStatus } from './ai'

/*
 * 本轮面板（P2）：五种固定起步方式、五分钟启动观察、可以暂停和继续、随手写（只在本机）、七种卡点的即时帮助、
 * 稍后继续、结束本轮。“完成这件事”单独一个按钮，只有它改变任务的完成状态。
 *
 * 五分钟到了不会自动算成功，也不会自动结束，想继续就接着做（C08）。暂停和切到后台的时间不算专注时长，
 * 也不算启动观察时间（session.ts 的 elapsed）。
 */

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** 每秒刷新的计时：单独一个组件，面板其他部分（包括正在输入的随手写）不跟着每秒重画 */
function RoundClock({ s }: { s: Session }) {
  const now = useNow(1000).getTime()
  const used = elapsed(s, now)
  if (s.pausedAt !== null) return <span className="text-muted">已暂停</span>
  if (used < OBSERVE_MS) return <span className="tabular-nums">{clock(OBSERVE_MS - used)}</span>
  // 五分钟观察结束：不自动结束，也不算成功；之后显示专注了多久（正计时，不显示秒）
  return <span className="tabular-nums">五分钟到了，可以继续 · 已专注 {Math.floor(used / 60_000)} 分钟</span>
}

function TrialClock({ s, onEnd }: { s: Session; onEnd: () => void }) {
  const now = useNow(1000).getTime()
  if (!s.trial) return null
  const left = s.trial.at + s.trial.minutes * 60_000 - now
  const label = s.trial.minutes < 1 ? `${Math.round(s.trial.minutes * 60)} 秒尝试` : `${s.trial.minutes} 分钟尝试`
  return (
    <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-sky-soft/70 px-4 py-2.5 text-[13px] text-sky-ink">
      <span className="flex items-center gap-1.5">
        <Timer size={14} aria-hidden />
        {label} · {left > 0 ? `还剩 ${clock(left)}` : '时间到了，想停就停'}
      </span>
      <button onClick={onEnd} className="hit rounded-md px-2 py-0.5 font-medium hover:bg-sky-soft">
        {left > 0 ? '不试了' : '知道了'}
      </button>
    </div>
  )
}

export function RoundView() {
  const { state, round, coach, coachAi, dispatch, setNowView, completeWithUndo, undoComplete, say, showToast, reportStarted } = useApp()
  const s = round.session!
  const task = taskById(state, s.task)
  const [helpOpen, setHelpOpen] = useState(false)
  const [modesOpen, setModesOpen] = useState(false)
  const [ending, setEnding] = useState(false)
  const [whyOpen, setWhyOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  // 自适应陪跑（P4）：最近一次输入、输入法是否在选字，到点检查时用（正在输入就推迟提示，M04、H08）
  const lastInput = useRef<number | undefined>(undefined)
  const composingRef = useRef(false)
  useBackHandler(true, () => setNowView('home'))

  // 显示出来就接着记：刷新、从缓存回来、另一个窗口关掉之后（开一轮带父轮的续做）
  useEffect(() => {
    round.attach()
    window.scrollTo({ top: 0 })
    headingRef.current?.focus({ preventScroll: true })
    const onShow = (e: PageTransitionEvent) => e.persisted && round.attach()
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.task])

  const readOnly = !round.mine
  const family = task ? familyOf(task, taskOverride(coach.events, task.id), coach.settings.classifier) : 'unknown'
  // 自适应：到点显示前一直安静；显示后按选中的方案给提示。本轮安静、求助过、计划作废后不再给
  const auto = s.mode === 'auto' && s.auto && !s.auto.cancelled ? s.auto : undefined
  const autoArm = auto ? ARMS[auto.arm] : undefined
  const showing = !!auto?.shown && !s.quiet && s.help === 0
  const mode: StartMode = auto ? (showing ? autoArm!.mode : 'quiet') : s.mode === 'auto' ? 'quiet' : s.mode
  const prompt = task && !s.quiet ? promptFor(mode, task, family, s.guide) : { text: '', from: 'none' as const }
  // P5：本人选的固定方式“给我一步”“逐步引导”可以请 AI 按这件事来想；自适应的提示只用固定文案（F10）
  const ownLead = !auto && s.mode !== 'auto' && (s.mode === 'direct' || s.mode === 'guide') && !s.quiet
  const lead = ownLead && prompt.text ? leadOf(mode, s, prompt.text) : { text: prompt.text, by: 'local' as const, from: undefined }
  const [aiNote, setAiNote] = useState('')
  const [consent, setConsent] = useState<null | { kind: AiKind; reason?: HelpReason; current?: string }>(null)
  const [writeBack, setWriteBack] = useState(false)
  const runAi = async (kind: AiKind, reason: HelpReason | undefined, current: string | undefined, once: boolean) => {
    if (!task) return
    setAiNote('')
    const r = await coachAi.ask(kind, { task: task.id, title: task.title, reason, current }, once)
    round.aiResult(task.id, kind, r, reason)
    if (r.ok) return
    if (r.why === 'stale' || r.why === 'required') setConsent({ kind, reason, current })
    else if (r.why !== 'cancelled' && r.why !== 'off') setAiNote(FAIL_TEXT[r.why])
  }
  /** 本人点了“让 AI 想”：已经允许直接发送就发；否则先说清楚发什么、发到哪里 */
  const requestAi = (kind: AiKind, reason?: HelpReason, current?: string) => {
    if (coachAi.trusted) void runAi(kind, reason, current, false)
    else setConsent({ kind, reason, current })
  }
  // 进入本轮面板时重新问一次模型服务的状态（刚加的连接、刚换的地址都能看到）
  useEffect(() => {
    void coachAi.refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.task])
  // 已经允许直接发送：用“给我一步”“逐步引导”开始时自动请一次（每轮一次；续做、本轮安静、自适应都不请）
  const autoAsked = useRef('')
  useEffect(() => {
    if (!task || readOnly || autoAsked.current === s.round) return
    const k = autoAsk(s.mode, { usable: coachAi.usable, trusted: coachAi.trusted, resumed: s.resumed, quiet: s.quiet })
    if (!k) return
    autoAsked.current = s.round ?? ''
    if (k === 'steps' ? !s.ai?.steps : !s.ai?.step) void runAi(k, undefined, prompt.text || undefined, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.round, coachAi.usable, coachAi.trusted])
  // 卡住时：先给内置的办法（立刻），已经允许直接发送的再请 AI 换一个更贴合的（F08）
  useEffect(() => {
    if (!s.reason || readOnly || !coachAi.usable || !coachAi.trusted || s.ai?.tipFor === s.reason) return
    void runAi('stuck', s.reason, HELP[s.reason].tip, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.reason])
  const decision = s.auto ? coach.rounds.find((r) => s.rounds.includes(r.id) && r.decision)?.decision : undefined
  const thisRound = coach.rounds.find((r) => r.id === s.round)
  const interrupted = !!thisRound?.firstAnyBreakAt && Date.parse(thisRound.firstAnyBreakAt) < Date.parse(thisRound.startedAt) + HORIZON_MS

  // 到点检查：每秒看一次；显示前重新核对暂停、页面可见、输入法、帮助上限（autoDue）
  useEffect(() => {
    if (!auto || auto.shown || !round.mine) return
    const timer = window.setInterval(() => {
      const r = coach.recorder.rounds().find((x) => x.id === s.round)
      if (!r) return
      const due = autoDue(r, {
        now: Date.now(),
        paused: s.pausedAt !== null,
        visible: document.visibilityState === 'visible',
        composing: composingRef.current,
        lastInputAt: lastInput.current,
        cap: coach.settings.cap ?? 5,
      })
      if (due) round.showAuto()
    }, 1000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto?.arm, auto?.shown, s.round, s.pausedAt, round.mine, coach.settings.cap])
  const started = coach.version >= 0 && coach.recorder.started(s.task)
  const paused = s.pausedAt !== null
  const alt = round.data.drafts[s.task]?.alt

  const complete = () => {
    if (!task) return
    const isFocus = state.focusTaskId === task.id
    completeWithUndo({ type: 'complete_task', taskId: task.id }, task.id)
    setNowView('home')
    say(`记下了：“${task.title}”已完成。随手写的内容还在这台设备上。`)
    // 当前行动完成后首页有完成横幅（可以撤销）；临时事项、别的事没有横幅，用一条可撤销的提示
    if (!isFocus) showToast(`完成了：${task.title}，已记到进展`, undoComplete)
  }

  return (
    <div className="mx-auto w-full max-w-[640px] animate-fade-in">
      <div className="mb-4 flex items-center justify-between gap-3">
        <button onClick={() => setNowView('home')} className="hit inline-flex items-center gap-1.5 rounded-lg py-1 text-[13px] text-muted hover:text-ink">
          <ArrowLeft size={15} aria-hidden /> 回到首页
          <span className="sr-only">（这一轮不会结束）</span>
        </button>
        {!readOnly && (
          <div className="flex items-center gap-2 text-[13px] text-ink-2">
            <span aria-live="off">
              <RoundClock s={s} />
            </span>
            <Button size="sm" variant="secondary" icon={paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />} onClick={() => (paused ? round.unpause() : round.pause())}>
              {paused ? '继续' : '暂停'}
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-accent-ink">
          <Timer size={14} aria-hidden /> 本轮 · {MODE_LABEL[s.mode]}
          {auto && autoArm ? ` · ${autoArm.label}` : ''}
        </span>
        {!readOnly && (
          <>
            <button onClick={() => setModesOpen((v) => !v)} aria-expanded={modesOpen} className="hit rounded-md text-muted hover:text-ink">
              换个方式
            </button>
            <button
              onClick={() => round.setQuiet(!s.quiet)}
              aria-pressed={s.quiet}
              className={cx('hit inline-flex items-center gap-1 rounded-md', s.quiet ? 'font-medium text-ink' : 'text-muted hover:text-ink')}
            >
              <VolumeX size={13} aria-hidden /> {s.quiet ? '本轮安静中' : '本轮安静'}
            </button>
          </>
        )}
      </div>
      {modesOpen && !readOnly && (
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="这一轮的起步方式">
          {MODES.map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={s.mode === m}
              onClick={() => {
                round.setMode(m)
                setModesOpen(false)
              }}
              className={cx(
                'min-h-8 rounded-full border px-3 text-[13px] transition-colors touch:min-h-11',
                s.mode === m ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
              )}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
          <p className="w-full text-[12px] text-muted">只改这一轮，默认方式不变（在“档案与数据”里改默认）。</p>
        </div>
      )}

      {s.mode === 'auto' && !readOnly && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted" role="status">
          <span>
            {s.auto?.cancelled
              ? '自动提示已关掉，本轮不再主动提示。'
              : s.resumed
                ? '接着上次的线索继续，本轮不学习。'
                : interrupted
                  ? '观测已中断，本轮不再主动提示或学习。'
                  : s.quiet
                    ? '本轮不再提示。'
                    : s.help > 0
                      ? '已按你的请求提供帮助。'
                      : auto?.shown
                        ? '已提示一次。'
                        : coach.recorder.started(s.task)
                          ? '已动手，保持安静。'
                          : auto?.arm === 0
                            ? '保持安静，需要时随时求助。'
                            : '先自己试试，动手后就不提醒。'}
          </span>
          {decision && (
            <button onClick={() => setWhyOpen((v) => !v)} aria-expanded={whyOpen} className="hit font-medium text-accent hover:underline">
              为什么？
            </button>
          )}
        </div>
      )}
      {whyOpen && decision && <AutoWhy d={decision} />}

      <h1 ref={headingRef} tabIndex={-1} className="wrap-anywhere mt-2 text-balance text-[24px] font-semibold leading-snug tracking-tight text-ink outline-none">
        {task?.title ?? s.title}
      </h1>
      <p className="mt-1 text-[13px] text-muted">{task ? whereLabel(state, task) : '这件事已经不在清单里了，写的内容还在这里'}</p>

      {readOnly ? (
        <section className="mt-5 rounded-xl border border-line bg-surface p-4">
          <p className="text-[14px] leading-relaxed text-ink-2">{round.elsewhere ? '这一轮正在另一个窗口里进行。为了不让两边互相覆盖，这里先只看不改。' : '这一轮之前在别的窗口里进行。'}</p>
          <Button className="mt-3" variant="primary" data-primary-action onClick={round.takeOver}>
            在这里接着做
          </Button>
          {s.text && <pre className="mt-4 whitespace-pre-wrap break-words rounded-lg bg-canvas px-3 py-2 font-sans text-[14px] text-ink-2">{s.text}</pre>}
        </section>
      ) : paused ? (
        <section className="mt-5 rounded-xl bg-canvas p-4">
          <p className="flex items-center gap-2 text-[14px] text-ink-2">
            <Moon size={16} aria-hidden className="text-sky-ink" /> 计时已暂停。写的内容和下一步都会留着，不会再提示你。
          </p>
          <Button className="mt-3" variant="primary" data-primary-action icon={<Play size={16} aria-hidden />} onClick={round.unpause}>
            回来继续
          </Button>
        </section>
      ) : (
        <>
          {s.resume && (
            <p className="mt-4 rounded-xl bg-canvas px-4 py-2.5 text-[14px] leading-relaxed text-ink-2">
              <span className="text-muted">上次留下的一步 · </span>
              {s.resume}
            </p>
          )}
          {prompt.text && !s.reason && (
            <div id="round-lead" className="mt-4 rounded-xl border border-accent/25 bg-accent-softer px-4 py-3">
              <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-accent-ink-2">
                <Sparkles size={13} aria-hidden />
                {mode === 'guide' ? `第 ${s.guide + 1} / 3 步` : lead.by === 'ai' ? '给自己一个起点' : prompt.from === 'steps' ? '你步骤清单里的下一步' : '给自己一个起点'}
                {/* F01、F02：标出来源，内置规则和模型分开 */}
                <span className="font-normal">· {lead.by === 'ai' ? `AI 建议 · ${lead.from}` : '内置建议'}</span>
              </p>
              <p className="mt-1 text-[16px] font-medium leading-relaxed text-ink">{lead.text}</p>
              {coachAi.pending === `${s.task}:${mode === 'guide' ? 'steps' : 'step'}` && (
                <p className="mt-1 text-[12px] text-accent-ink-2" role="status">
                  正在为这件事想{mode === 'guide' ? '三小步' : '一步'}…上面的建议照样可以先做。
                </p>
              )}
              {aiNote && !consent && (
                <p className="mt-1 text-[12px] text-accent-ink-2" role="status">
                  {aiNote}
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                {mode === 'guide' && s.guide < 2 && (
                  <button onClick={round.nextGuide} className="hit inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-accent hover:underline">
                    下一步 <ArrowRight size={14} aria-hidden />
                  </button>
                )}
                {ownLead && coachAi.usable && !coachAi.pending && (
                  <button
                    onClick={() => requestAi(mode === 'guide' ? 'steps' : 'step', undefined, lead.text)}
                    className="hit inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-accent hover:underline"
                  >
                    {lead.by === 'ai' ? (mode === 'guide' ? '换一组' : '换一个') : mode === 'guide' ? '让 AI 按这件事想三小步' : '让 AI 按这件事想一步'}
                  </button>
                )}
                {/* F07：AI 的三小步是这一轮的临时建议，本人确认才写进正式的步骤清单 */}
                {mode === 'guide' && lead.by === 'ai' && task && task.status !== 'done' && !writeBack && JSON.stringify(task.steps ?? []) !== JSON.stringify(s.ai?.steps ?? []) && (
                  <button onClick={() => setWriteBack(true)} className="hit inline-flex items-center gap-1 rounded-md text-[13px] text-accent-ink-2 hover:underline">
                    写进步骤清单…
                  </button>
                )}
              </div>
              {writeBack && task && s.ai?.steps && (
                <div className="mt-2 rounded-lg bg-surface px-3 py-2 text-[13px] leading-relaxed text-ink-2">
                  <p>{task.steps?.length ? `会替换这件事现在的 ${task.steps.length} 步（已经勾掉的也会清掉）。确定写进去吗？` : '把这三步写进这件事的步骤清单？'}</p>
                  <div className="mt-1.5 flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        dispatch({ type: 'set_steps', taskId: task.id, steps: s.ai!.steps!.map((text) => ({ text, done: false })), by: 'user' })
                        setWriteBack(false)
                        showToast('已写进步骤清单，可以在事情详情里再改')
                      }}
                    >
                      写进去
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setWriteBack(false)}>
                      先不
                    </Button>
                  </div>
                </div>
              )}
              {/* A07：为什么这样提示（和“为什么做这件事”分开） */}
              <p className="mt-1.5 text-[12px] text-accent-ink-2">为什么这样提示：{auto ? decisionReason(auto) : MODE_NOTE[s.mode]}</p>
            </div>
          )}
          {mode === 'self' && !s.quiet && (
            <div className="mt-3">
              <label htmlFor="round-mystep" className="text-[13px] text-muted">
                自己定的第一步（选填，写不写都可以直接去做）
              </label>
              <input
                id="round-mystep"
                defaultValue={s.myStep}
                maxLength={180}
                placeholder="我先做……"
                onBlur={(e) => round.setMyStep(e.currentTarget.value)}
                onKeyDown={(e) => e.key === 'Enter' && round.setMyStep(e.currentTarget.value)}
                className="mt-1.5 h-11 w-full rounded-xl border border-line-strong bg-surface px-3.5 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
              />
            </div>
          )}

          {consent && task && coachAi.status && (
            <AiConsent
              status={coachAi.status}
              title={task.title}
              reason={consent.reason}
              hasCurrent={!!consent.current}
              onOnce={() => {
                const c = consent
                setConsent(null)
                void runAi(c.kind, c.reason, c.current, true)
              }}
              onAlways={async () => {
                const c = consent
                setConsent(null)
                if (await coachAi.grant()) void runAi(c.kind, c.reason, c.current, false)
                else setAiNote('没能保存许可，这次没有发送')
              }}
              onCancel={() => setConsent(null)}
            />
          )}

          <TrialClock s={s} onEnd={round.endTrial} />

          {(helpOpen || s.reason) && task && (
            <HelpPanel
              task={task}
              s={s}
              onClose={() => setHelpOpen(false)}
              ai={coachAi.usable ? { pending: coachAi.pending === `${s.task}:stuck`, note: aiNote, ask: (reason, current) => requestAi('stuck', reason, current) } : undefined}
            />
          )}

          <Pad
            s={s}
            onActivity={() => {
              lastInput.current = Date.now()
            }}
            composingRef={composingRef}
          />

          {alt && <AltDraft taskId={s.task} text={alt.text} />}

          {coach.settings.record && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-muted">{started ? '已记下：这一轮动手了' : '做的是线下的事？开始了就点“我已动手”'}</span>
              {!started && (
                <button
                  onClick={() => reportStarted(s.task) && showToast('记下了：这一轮你已经动手了')}
                  className="hit inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-accent hover:underline"
                >
                  <Hand size={14} aria-hidden /> 我已动手
                </button>
              )}
            </div>
          )}
        </>
      )}

      {!readOnly &&
        (ending ? (
          <div className="mt-6">
            <EndRoundPanel taskId={s.task} onCancel={() => setEnding(false)} />
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            {/* 暂停时主按钮是上面的“回来继续”，这里退成次要按钮：一屏只有一个主按钮 */}
            <Button
              data-primary-action={paused ? undefined : true}
              variant={paused ? 'secondary' : 'primary'}
              size="lg"
              className="w-full sm:w-auto"
              iconRight={<ArrowRight size={16} aria-hidden />}
              onClick={() => setEnding(true)}
            >
              结束本轮
            </Button>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-1">
              <Button
                variant="ghost"
                className="max-sm:bg-sunken/70"
                icon={<LifeBuoy size={15} aria-hidden />}
                onClick={() => {
                  round.clearHelp()
                  setHelpOpen(true)
                }}
              >
                我卡住了
              </Button>
              <Button
                variant="ghost"
                className="max-sm:bg-sunken/70"
                onClick={() => {
                  const resume = s.myStep.trim() || (s.mode === 'guide' && task ? promptFor('guide', task, family, s.guide).text : undefined)
                  round.finish(s.task, 'parked', { resume })
                  showToast('已放进稍后做，写的内容都留着')
                }}
              >
                稍后继续
              </Button>
            </div>
            {task && task.status !== 'done' && (
              <Button variant="ghost" className="sm:ml-auto" icon={<Check size={15} aria-hidden />} onClick={complete}>
                完成这件事
              </Button>
            )}
          </div>
        ))}
      <p className="mt-6 text-[12px] leading-relaxed text-muted">
        五分钟到了不会自动结束，也不会自动算完成。“结束本轮”只结束这一轮，事情照旧留在原处；“完成这件事”才会标记完成。
      </p>
    </div>
  )
}

/* ---------------- 随手写（只在这台设备上，C09） ---------------- */

function Pad({ s, onActivity, composingRef }: { s: Session; onActivity?: () => void; composingRef?: { current: boolean } }) {
  const { round } = useApp()
  const [text, setText] = useState(s.text)
  const ref = useRef<HTMLTextAreaElement>(null)
  const own = useRef(false)
  const composing = composingRef ?? own
  const evidence = useEditEvidence(s.task, 'pad')

  // 别的窗口改了、选用了另一份草稿：正在输入（有焦点、输入法选字中）时不换，避免丢字、抢光标（M04）
  useEffect(() => {
    if (s.text === text) return
    if (document.activeElement === ref.current || composing.current) return
    setText(s.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.text])

  // 回来接着写：光标放回上次的位置（不超出文字长度）
  useEffect(() => {
    const el = ref.current
    if (!el || !s.text) return
    const at = Math.min(s.cursor, el.value.length)
    el.setSelectionRange(at, at)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = (el: HTMLTextAreaElement) => round.setText(el.value, el.selectionStart ?? el.value.length)

  return (
    <div className="mt-5">
      <label htmlFor="round-pad" className="flex items-baseline justify-between gap-3 text-[13px] font-medium text-ink-2">
        <span>随手写</span>
        <span className="text-[12px] font-normal text-muted">只存在这台设备上，不上传</span>
      </label>
      <textarea
        id="round-pad"
        ref={ref}
        value={text}
        rows={5}
        placeholder={s.reason === 'afraid' ? '只给自己看的草稿，写得粗糙也没关系' : '写第一句、列个要点，或者直接去做'}
        onChange={(e) => {
          setText(e.target.value)
          onActivity?.()
          if (!composing.current) save(e.currentTarget)
        }}
        onFocus={evidence.onFocus}
        onInput={evidence.onInput}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(e) => {
          composing.current = false
          evidence.onCompositionEnd(e)
          save(e.currentTarget)
        }}
        onBlur={(e) => save(e.currentTarget)}
        onSelect={(e) => {
          if (!composing.current) round.setText(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)
        }}
        className="mt-1.5 w-full resize-y rounded-xl border border-line-strong bg-surface px-4 py-3 text-[15px] leading-relaxed text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
      />
    </div>
  )
}

/** 两个窗口同时写了这件事的草稿：两份都留着，本人选 */
function AltDraft({ taskId, text }: { taskId: string; text: string }) {
  const { round } = useApp()
  return (
    <div className="mt-3 rounded-xl border border-amber-ink/30 bg-amber-soft/60 p-3 text-[13px]">
      <p className="font-medium text-amber-ink">另一个窗口也写过这份草稿，两份都留着：</p>
      <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface px-3 py-2 font-sans text-[13px] text-ink-2">{text}</pre>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => round.chooseAlt(taskId, 'alt')}>
          换成这一份
        </Button>
        <Button size="sm" variant="ghost" onClick={() => round.chooseAlt(taskId, 'keep')}>
          留现在这份
        </Button>
      </div>
    </div>
  )
}

/* ---------------- 让 AI 来想：先说清楚发什么、发到哪里（F09） ---------------- */

function AiConsent({
  status,
  title,
  reason,
  hasCurrent,
  onOnce,
  onAlways,
  onCancel,
}: {
  status: AiStatus
  title: string
  reason?: HelpReason
  hasCurrent: boolean
  onOnce: () => void
  onAlways: () => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => ref.current?.focus({ preventScroll: false }), [])
  return (
    <section ref={ref} tabIndex={-1} aria-labelledby="ai-consent-title" className="mt-4 animate-rise rounded-xl border border-line bg-surface p-4 outline-none">
      <h2 id="ai-consent-title" className="text-[15px] font-semibold text-ink">
        {status.stale ? '模型服务换过了，再确认一次？' : '让 AI 来想？'}
      </h2>
      <p className="mt-1 text-[14px] leading-relaxed text-ink-2">
        会发送到 <span className="font-medium text-ink">{status.conn?.dest}</span>（{status.conn?.name}）：任务标题“{title}”
        {reason ? `、卡住的原因“${HELP[reason].label}”` : ''}
        {hasCurrent ? '，以及页面上已经给出的建议（用来避免重复）' : ''}。
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-muted">
        随手写、自己写的第一步、给下次的留话和草稿都不会发送。请确认标题里没有不想发出去的内容，模型服务可能收费。选“以后都直接发送”后，用“给我一步”“逐步引导”开始和点“我卡住了”时会自动请 AI 想；在“档案与数据”里可以改回每次询问。换了模型服务或地址会重新问。
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {/* 一屏只有一个主按钮（“结束本轮”），这里都用次要按钮 */}
        <Button variant="secondary" onClick={onOnce}>
          这次发送
        </Button>
        <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={onAlways}>
          以后都直接发送
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          取消
        </Button>
      </div>
    </section>
  )
}

/* ---------------- 我卡住了：七种原因（D01–D07） ---------------- */

function HelpPanel({
  task,
  s,
  onClose,
  ai,
}: {
  task: Task
  s: Session
  onClose: () => void
  /** P5：可以请 AI 针对这个卡点换个办法（F08）；本机档案、演示账号、没连模型时没有 */
  ai?: { pending: boolean; note: string; ask: (reason: HelpReason, current: string) => void }
}) {
  const { round, dispatch, showToast } = useApp()
  const reason = s.reason
  // 先给内置的办法，立刻显示，不等任何计时（F08）；AI 换过的办法对得上这个原因才用
  const tip = tipOf(s)
  const close = () => {
    round.clearHelp()
    onClose()
    requestAnimationFrame(() => document.getElementById('round-pad')?.focus({ preventScroll: true }))
  }
  if (!reason) {
    return (
      <section className="mt-4 animate-rise rounded-xl border border-line bg-surface p-4" aria-labelledby="round-help-title">
        <div className="flex items-center justify-between gap-3">
          <h2 id="round-help-title" className="text-[15px] font-semibold text-ink">
            现在主要卡在哪里？
          </h2>
          <IconButton label="不卡了，收起" onClick={close}>
            <X size={17} aria-hidden />
          </IconButton>
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {HELP_REASONS.map((r) => (
            <button
              key={r}
              onClick={() => round.help(r)}
              className="flex min-h-11 items-center rounded-xl border border-line bg-surface px-3.5 py-2 text-left text-[14px] text-ink transition-colors hover:border-accent/50 active:bg-accent-softer"
            >
              {HELP[r].label}
            </button>
          ))}
        </div>
      </section>
    )
  }
  return (
    <section className="mt-4 animate-rise rounded-xl border border-line bg-surface p-4" aria-labelledby="round-help-title">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="round-help-title" className="text-[15px] font-semibold text-ink">
            {HELP[reason].label}
          </h2>
          <p className="mt-1 text-[14px] leading-relaxed text-ink-2">{tip!.text}</p>
          <p className="mt-0.5 text-[12px] text-muted">{tip!.by === 'ai' ? `AI 建议 · ${tip!.from}` : '内置建议'}</p>
          {ai?.pending && (
            <p className="mt-0.5 text-[12px] text-muted" role="status">
              正在想一个更贴合的办法…上面这个可以先试。
            </p>
          )}
          {ai && !ai.pending && ai.note && <p className="mt-0.5 text-[12px] text-muted">{ai.note}</p>}
          {ai && !ai.pending && (
            <button onClick={() => ai.ask(reason, tip!.text)} className="hit mt-1 inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-accent hover:underline">
              <Sparkles size={13} aria-hidden /> {tip!.by === 'ai' ? '换一个' : '问 AI 换个办法'}
            </button>
          )}
        </div>
        <IconButton label="收起" onClick={close}>
          <X size={17} aria-hidden />
        </IconButton>
      </div>
      <div className="mt-3">
        <HelpMore task={task} s={s} reason={reason} dispatch={dispatch} showToast={showToast} />
      </div>
      <button onClick={() => round.clearHelp()} className="hit mt-3 inline-flex items-center gap-1 rounded-md text-[13px] text-muted hover:text-ink">
        <Undo2 size={13} aria-hidden /> 换个原因
      </button>
    </section>
  )
}

/** 选了原因之后能展开的帮助：先给最小动作，需要时再展开原版的面板（核对表、开头、换个说法） */
function HelpMore({
  task,
  s,
  reason,
  dispatch,
  showToast,
}: {
  task: Task
  s: Session
  reason: HelpReason
  dispatch: ReturnType<typeof useApp>['dispatch']
  showToast: (t: string) => void
}) {
  const { round } = useApp()
  const [aside, setAside] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [missing, setMissing] = useState(s.missing ?? '')

  if (reason === 'too_big') {
    if (task.adjust?.reason === 'too_big') return <ShrinkPanel task={task} />
    return (
      <Button size="sm" variant="soft" onClick={() => dispatch({ type: 'set_adjust', taskId: task.id, adjust: stuckAdjust(task, 'too_big') })}>
        {HELP.too_big.more}
      </Button>
    )
  }
  if (reason === 'unknown') {
    if (task.adjust?.reason === 'unknown') return <ExamplePanel task={task} />
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted">打开材料后还是不知道从哪写？</span>
        <Button size="sm" variant="soft" onClick={() => dispatch({ type: 'set_adjust', taskId: task.id, adjust: stuckAdjust(task, 'unknown') })}>
          {HELP.unknown.more}
        </Button>
      </div>
    )
  }
  if (reason === 'distracted') {
    // 冒出来的念头记进待整理，焦点回到原来的事；这里写的字不算动手（D03）
    return (
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault()
          const text = aside.trim()
          if (!text) return
          dispatch({ type: 'add_item', id: uid('i'), text, via: 'round' })
          setAside('')
          showToast('记进待整理了，回到这件事')
          requestAnimationFrame(() => document.getElementById('round-pad')?.focus({ preventScroll: true }))
        }}
      >
        <label htmlFor="round-aside" className="sr-only">
          冒出来的念头
        </label>
        <input
          id="round-aside"
          value={aside}
          onChange={(e) => setAside(e.target.value)}
          maxLength={120}
          placeholder="冒出来的念头，先记下"
          className="h-10 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10 touch:h-11"
        />
        <Button type="submit" size="sm" variant="secondary" icon={<CornerDownLeft size={14} aria-hidden />} disabled={!aside.trim()}>
          记下，回来
        </Button>
      </form>
    )
  }
  if (reason === 'afraid' || reason === 'boring') {
    const minutes = reason === 'afraid' ? 5 : 10
    const thoughts = THOUGHTS[reason]
    const t = thoughts.find((x) => x.id === picked)
    return (
      <div>
        <p className="text-[13px] text-muted">脑子里最像哪一句？可以跳过。</p>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="脑子里的想法">
          {thoughts.map((x) => (
            <button
              key={x.id}
              role="radio"
              aria-checked={picked === x.id}
              onClick={() => setPicked(picked === x.id ? null : x.id)}
              className={cx(
                'rounded-full border px-3 py-1.5 text-[13px] transition-colors touch:py-2.5',
                picked === x.id ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
              )}
            >
              {x.text}
            </button>
          ))}
        </div>
        {t && <p className="mt-2 rounded-lg bg-canvas px-3 py-2 text-[14px] leading-relaxed text-ink-2">换个说法：{t.reframe}</p>}
        {/* 十分钟（或五分钟）尝试和五分钟启动观察分开记（D05） */}
        <Button className="mt-3" size="sm" variant="soft" icon={<Timer size={14} aria-hidden />} onClick={() => round.startTrial(minutes, reason)} disabled={!!s.trial}>
          先试 {minutes} 分钟，到了可以停
        </Button>
      </div>
    )
  }
  if (reason === 'tired') {
    // 休息、短尝试、低精力三种都能选；选休息就暂停，并且这一轮不再给提示（D06）
    return (
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          icon={<Moon size={14} aria-hidden />}
          onClick={() => {
            round.setQuiet(true)
            round.pause()
            showToast('先休息。这一轮暂停了，不会再提示你')
          }}
        >
          先休息
        </Button>
        <Button size="sm" variant="secondary" icon={<Timer size={14} aria-hidden />} disabled={!!s.trial} onClick={() => round.startTrial(0.5, 'tired')}>
          只试 30 秒
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={<BatteryLow size={14} aria-hidden />}
          onClick={() => {
            dispatch({ type: 'set_energy', energy: 'low', via: 'stuck', taskId: task.id })
            showToast('今天调成了精力偏低：首页只留最小的一步')
          }}
        >
          今天调成低精力
        </Button>
      </div>
    )
  }
  // missing：缺的东西写成一个问题，和“不知道怎么开始”分开（D07）
  return (
    <form
      className="flex flex-col gap-2 sm:flex-row"
      onSubmit={(e) => {
        e.preventDefault()
        const q = missing.trim()
        if (!q) return
        round.setMissing(q)
        dispatch({ type: 'add_item', id: uid('i'), text: `要到：${q}`, via: 'round' })
        showToast('缺的东西记进了待整理，先做不依赖它的部分')
      }}
    >
      <label htmlFor="round-missing" className="sr-only">
        缺什么
      </label>
      <input
        id="round-missing"
        value={missing}
        onChange={(e) => setMissing(e.target.value)}
        maxLength={80}
        placeholder="缺什么？写成一个问题"
        className="h-10 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10 touch:h-11"
      />
      <Button type="submit" size="sm" variant="secondary" disabled={!missing.trim()}>
        记进待整理
      </Button>
    </form>
  )
}
