import { useEffect, useRef, useState } from 'react'
import {
  AlarmClock,
  ArrowLeft,
  ArrowRight,
  BatteryLow,
  Bookmark,
  CalendarClock,
  CalendarPlus,
  Check,
  CircleCheck,
  Clock3,
  PackageSearch,
  Feather,
  FileText,
  Flag,
  Focus,
  Footprints,
  Hand,
  History,
  Hourglass,
  LifeBuoy,
  Lightbulb,
  ListChecks,
  Moon,
  PenLine,
  Pointer,
  Scissors,
  Sparkles,
  Sunrise,
  Target,
  Timer,
  X,
} from 'lucide-react'
import type { StuckReason, Task, TimelineEvent } from '../data/types'
import {
  artifactById,
  attentionItems,
  focusTask,
  inboxItems,
  restRule,
  stageTasks,
  stepsFor,
  taskById,
  useApp,
  useBackHandler,
  visitGapDays,
} from '../state/store'
import { aiHelp, planDirection, SOURCE_NOTE, stuckAdjust, type PlanTemplate } from '../lib/mockAI'
import { hasDirection } from '../data/seed'
import { RoutePreview } from './PlanPage'
import { clockLabel, dueLabel, daysFromToday, greeting, minutesOf, relativeTime, savedAtLabel } from '../lib/dates'
import { focusPrimary, reveal, useNow } from '../lib/hooks'
import { calibrationFor } from '../lib/calibrate'
import { afterDoneCaption, stageCaption, stepTag } from '../lib/progress'
import { downloadFile, firstStepOf, planIcs, planLabel, planOptions, planRulesFor, ruleConflict, toLocalInput } from '../lib/plan'
import { Button, CheckDraw, IconButton, Pill, Spinner, cx } from '../components/ui'
import { useEditEvidence } from '../coach/useEvidence'
import { ExamplePanel, MissingPanel, ReframePanel, ShrinkPanel } from '../components/StuckPanels'
import { HELP } from '../coach/modes'
import { RoundView } from '../coach/RoundView'
import { QuickStart } from '../coach/QuickStart'
import { LaterQueue } from '../coach/LaterQueue'
import { DuePlans, OtherPlans } from '../components/PlanCards'
import { calNote as calNoteOf, notifyNote, planCheck } from '../lib/remind'
import { RoundBanner } from '../coach/RoundBanner'
import { EndRoundPanel } from '../coach/EndRoundPanel'

export function NowPage() {
  const { state, nowView, round } = useApp()
  // 本轮面板（P2）：有正在进行的一轮，不管有没有方向都能接着做
  if (nowView === 'round' && round.session) return <RoundView />
  // 新账号还没有方向：先请用户写下方向，排出路线，首页才有“这一件”；也可以不定方向、直接做一件事
  if (!hasDirection(state)) return <DirectionSetup />
  const task = focusTask(state)
  if (nowView === 'self' && task) return <SelfDoView task={task} />
  return <NowHome />
}

/* ---------------- 新账号：先写下近期方向 ---------------- */

/** 不知道怎么写时可以点的例子：每类方向一个（求职、学习、运动、项目、生活），拟出来的路线各不相同 */
const DIRECTION_EXAMPLES = ['找到一份合适的前端开发工作', '三个月内考过英语六级', '每周跑三次步，能跑完 5 公里', '把记账小程序做到能上线', '把作息调整规律']

function DirectionSetup() {
  const { state, dispatch, go, say, showToast } = useApp()
  const saved = state.savedDirection
  const [value, setValue] = useState('')
  // 有存着的方向：先给它一张卡（现在拆解 / 改一改），点了“改一改”才回到输入框
  const [editing, setEditing] = useState(!saved)
  // 系统先拟路线给用户看，确认了才定下来（系统提议，用户决定）
  const [proposal, setProposal] = useState<{ title: string; plan: PlanTemplate } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inbox = inboxItems(state).length
  const focusLater = (fn: () => void) => requestAnimationFrame(fn)
  const showProposal = (title: string) => {
    setProposal({ title, plan: planDirection(title) })
    focusLater(() => document.getElementById('first-route-title')?.focus())
  }

  const propose = () => {
    const title = value.trim()
    if (!title) return inputRef.current?.focus()
    showProposal(title)
  }

  /** 先存着，以后再拆：不拟路线，首页先放这张卡 */
  const saveForLater = () => {
    const title = value.trim()
    if (!title) return inputRef.current?.focus()
    dispatch({ type: 'save_direction', title })
    setEditing(false)
    setValue('')
    showToast(saved && saved.title !== title ? `存下了，换掉了之前存着的“${saved.title}”` : '存下了，想好了再拆成路线')
    focusLater(() => document.getElementById('saved-direction-title')?.focus())
  }

  const start = () => {
    if (!proposal) return
    const { title, plan } = proposal
    // 这一页只有一个方向的位置：有存着的方向时，拆的就是它（可能改过说法）
    dispatch({ type: 'replan', title, plan, fromSaved: !!saved })
    const first = plan.stages[0]
    say(`定好了近期方向：“${title}”。路线分 ${plan.stages.length} 个阶段，现在从“${first.title}”开始，第一件是：${first.tasks[0].title}。`)
    showToast('近期方向定好了，先从这一件开始')
    focusLater(() => focusPrimary())
  }

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <header className="mb-5 sm:mb-6">
        <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-ink sm:text-[28px]">
          {saved && !editing ? `${greeting()}，存着的方向还没拆` : `${greeting()}，从哪里开始都行`}
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          {saved && !editing ? '想好了就拆成路线；还没想好，放着也不要紧。' : '可以直接做一件事，先给它五分钟；也可以先定一个近期方向，排出路线。'}
        </p>
      </header>

      <RoundBanner />
      {/* 不先定方向也能开始（B01）：建一件待整理的事，做完再决定要不要纳入规划 */}
      <QuickStart prominent />

      {proposal ? (
        <section aria-labelledby="first-route-title" className="card animate-rise border-accent/30 p-5 sm:p-6">
          <h2 id="first-route-title" tabIndex={-1} className="text-[17px] font-semibold leading-snug text-ink outline-none">
            按“{proposal.title}”拟了一条路线
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">大约{proposal.plan.horizon.replace(/^未来/, '需要')}。你看看合不合适：</p>
          <RoutePreview plan={proposal.plan} />
          <p className="mt-4 rounded-lg bg-canvas px-3 py-2 text-[13px] leading-relaxed text-ink-2">
            先只拆第一件事的步骤，后面的事用到时再拆。路线随时能在“规划”页调整。
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button variant="primary" className="w-full sm:w-auto" onClick={start}>
              就从第一件开始
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setProposal(null)
                if (editing) return focusLater(() => inputRef.current?.focus())
                focusLater(() => document.getElementById('saved-direction-title')?.focus())
              }}
            >
              {editing ? '换个说法' : '先不拆'}
            </Button>
          </div>
        </section>
      ) : saved && !editing ? (
        <section aria-labelledby="saved-direction-title" className="card animate-rise p-5 sm:p-6">
          <p className="flex items-center gap-1.5 text-[12px] text-muted">
            <Bookmark size={13} aria-hidden className="text-accent" />
            先存着的方向 · {savedAtLabel(saved.savedAt)} · 还没拆成路线
          </p>
          <h2 id="saved-direction-title" tabIndex={-1} className="mt-1.5 text-[19px] font-semibold leading-snug tracking-tight text-ink outline-none">
            {saved.title}
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">点“现在拆解”，系统把它拆成几个阶段、每个阶段几件事，先给你看，确认了才开始。</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button variant="primary" className="w-full sm:w-auto" iconRight={<ArrowRight size={16} aria-hidden />} onClick={() => showProposal(saved.title)}>
              现在拆解
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setValue(saved.title)
                setEditing(true)
                focusLater(() => inputRef.current?.select())
              }}
            >
              改一改
            </Button>
          </div>
        </section>
      ) : (
        <section className="card p-5 sm:p-6">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              propose()
            }}
          >
            <label htmlFor="first-direction" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <Target size={17} aria-hidden className="text-accent" />
              或者，写下近期方向
            </label>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                id="first-direction"
                ref={inputRef}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="比如：找到一份合适的前端开发工作"
                maxLength={60}
                autoComplete="off"
                className="h-12 min-w-0 rounded-xl border border-line bg-surface px-3.5 text-[16px] sm:flex-1 text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
              />
              <Button type="submit" variant="primary" size="lg" iconRight={<ArrowRight size={16} aria-hidden />}>
                拟一条路线
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button type="button" variant="ghost" size="sm" icon={<Bookmark size={14} aria-hidden />} onClick={saveForLater}>
                先存着，以后再拆
              </Button>
              {saved && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditing(false)
                    setValue('')
                    focusLater(() => document.getElementById('saved-direction-title')?.focus())
                  }}
                >
                  取消
                </Button>
              )}
            </div>
          </form>
          {!saved && (
            <div className="mt-4">
              <p className="text-[12px] text-muted">不知道怎么写？点一个改改看：</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {DIRECTION_EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => {
                      setValue(ex)
                      inputRef.current?.focus()
                    }}
                    className="min-h-8 rounded-full border border-line bg-surface px-3 text-[13px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink touch:min-h-11"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="mt-5 border-t border-line pt-4 text-[13px] leading-relaxed text-muted">
            写好后，系统会把它拆成几个阶段、每个阶段几件具体的事，先给你看；你确认了才开始。还没想好怎么拆，可以先存着。首页每次只放一件事。
          </p>
        </section>
      )}

      <section className="mt-4 flex flex-col gap-3 rounded-2xl border border-dashed border-line-strong p-4 sm:flex-row sm:items-center sm:p-5">
        <p className="flex-1 text-[14px] leading-relaxed text-ink-2">
          脑子里事情很多、一时定不下方向？先把它们随手记下来，回头再整理。
          {inbox > 0 && <span className="text-muted">（待整理里已经有 {inbox} 件）</span>}
        </p>
        <Button variant="secondary" size="sm" icon={<Feather size={15} aria-hidden />} onClick={() => go('inbox')}>
          去随手记
        </Button>
      </section>

      <LaterQueue />
    </div>
  )
}

/** 用户自己定的休息边界：到点后（到凌晨 5 点前）不再催主线 */
function useRestBoundary(task?: Task) {
  const { state } = useApp()
  const now = useNow()
  const rule = restRule(state)
  if (!rule || !task || task.category !== '求职') return { active: false, now, rule: undefined as Task | undefined }
  const mins = now.getHours() * 60 + now.getMinutes()
  const active = mins >= minutesOf(rule.at) || mins < 5 * 60
  return { active, now, rule: rule.task as Task | undefined }
}

function NowHome() {
  const { state, go, restDecision, onboarding } = useApp()
  const task = focusTask(state)
  const [recoveryOff, setRecoveryOff] = useState(false)
  const low = state.energy === 'low'
  const resuming = !!state.resume && state.resume.taskId === task?.id
  const rest = useRestBoundary(task)
  const resting = !!task && restDecision === 'stop'
  // 约个时间：还没到点就先不催；到点后 6 小时内提一句。过了很久就不再提，不做“逾期”式提醒
  const planAt = task?.planAt ? new Date(task.planAt) : null
  const booked = !!planAt && planAt > rest.now
  // 到了休息时间就不再提“约好的时间到了”，和休息提醒不打架
  const planDue = !!planAt && !booked && !rest.active && rest.now.getTime() - planAt.getTime() < 6 * 3600_000
  const restPrompt = rest.active && restDecision === null && !booked
  // 第一次打开时自动出现的引导，只在普通状态下出现（从菜单里打开的是导览，见 lib/tour.ts）
  const showGuide = onboarding === 'first' && !low && !resuming && !resting && !restPrompt
  const showSaved = !!state.savedDirection && !low && !resting && !restPrompt

  // 页面开着时到了约好的时间，“约好了”卡片会换成行动卡：焦点如果因此丢了，交给新的主按钮
  const wasBooked = useRef(booked)
  useEffect(() => {
    if (wasBooked.current && !booked && (!document.activeElement || document.activeElement === document.body)) focusPrimary()
    wasBooked.current = booked
  }, [booked])

  // 新起点效应：周一、隔了几天再打开，都是“重新开始”的好时机，用不带内疚的说法接住
  const now = new Date()
  const freshWeek = now.getDay() === 1 && now.getHours() >= 5 && now.getHours() < 14

  const title = resting
    ? '今天就到这里'
    : !task
      ? '行动都完成了，可以歇一歇'
      : booked
        ? '约好了，现在可以先忙别的'
        : restPrompt
          ? `${greeting()}，今天可以收工了`
          : planDue
            ? '约好的时间到了，从这一件开始'
            : resuming
              ? '欢迎回来，接着上次的来'
              : low
                ? '今天精力有限，推进一小步就够'
                : visitGapDays() >= 3
                  ? '好久不见，从这一件重新开始就好'
                  : freshWeek
                    ? '新的一周，先推进这一件'
                    : `${greeting()}，先推进这一件`

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <header className="mb-5 sm:mb-6">
        <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-ink sm:text-[28px]">{title}</h1>
        {/*
          近期方向和“还存着一个方向没拆”并成一行：两样都是去规划页看的，分两行时手机上会把“这一件”的主按钮往下挤。
          存着的方向只用一个小标记提一句，不抢“这一件”的位置；精力低、到了休息时间、收工了就不提
        */}
        <button
          onClick={() => go('plan')}
          aria-label={showSaved ? `近期方向：${state.direction.title}。还存着一个方向没拆：${state.savedDirection!.title}。去规划页` : undefined}
          className="group mt-3 inline-flex min-h-8 max-w-full touch:min-h-11 items-center gap-2 rounded-lg text-left text-[14px] text-ink-2"
        >
          <span className="shrink-0 rounded-md bg-sunken px-1.5 py-0.5 text-[12px] text-ink-2">近期方向</span>
          <span className="truncate font-medium text-ink">{state.direction.title}</span>
          {showSaved && (
            <span
              title={`还存着一个方向没拆：${state.savedDirection!.title}`}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-dashed border-line-strong px-2 text-[12px] text-muted"
            >
              <Bookmark size={12} aria-hidden />
              <span className="sm:hidden">还存着 1 个</span>
              <span className="hidden sm:inline">还存着一个方向没拆</span>
            </span>
          )}
          <ArrowRight size={14} aria-hidden className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
        </button>
      </header>

      <RoundBanner />

      {state.justCompleted && <CompletedBanner />}

      {task && visitGapDays() >= 3 && !recoveryOff && !resting && !booked && !restPrompt && !low && !state.justCompleted && (
        <RecoveryCard inbox={inboxItems(state).length} onClose={() => setRecoveryOff(true)} />
      )}

      {task ? (
        resting ? (
          <RestingCard task={task} />
        ) : booked ? (
          <BookedCard key={task.id} task={task} at={planAt!} />
        ) : restPrompt && rest.rule ? (
          // 到了自己定的休息时间：这时只问一件事“今天到这里吗”，行动卡先收起来，不和它抢
          <RestPrompt task={task} ruleTitle={rest.rule.title} clock={clockLabel(rest.now)} />
        ) : (
          <ActionCard key={task.id} task={task} planDue={planDue} />
        )
      ) : (
        <AllDone />
      )}

      {/* 放在行动卡下面：先看到“这一件事”，再看到怎么用；手机上主按钮不会被挤到屏幕外 */}
      {showGuide && <Onboarding />}

      {/* 当前行动以外的事到点了（P5，E01）：每件事的约定各自提醒 */}
      <DuePlans />

      {/* 临时做一件事、稍后做（P2）：次要信息收起时也看得到快捷入口（B10） */}
      <QuickStart />
      <LaterQueue />
      <OtherPlans />

      <SideInfo quiet={low || resting || restPrompt} />
    </div>
  )
}

/* ---------------- 休息边界 ---------------- */

/**
 * 到了用户自己定的休息时间（例如“晚上 9 点半以后，不再处理求职的事”），首页只留一个决定：今天到这里吗？
 * 原来行动卡还在下面，实心的“AI 先帮我做”比提醒里的“好，今天到这里”更显眼，两个方向打架，
 * 手机上主按钮还会被挤到屏幕外。现在“好，今天到这里”是唯一的主按钮；这件事收成一行，告诉人进度都在。
 * 选“我还想做一点”，行动卡照常回来（自主感：提醒，但不替人决定）。
 */
function RestPrompt({ task, ruleTitle, clock }: { task: Task; ruleTitle: string; clock: string }) {
  const { decideRest } = useApp()
  return (
    <section aria-labelledby="rest-title" className="card animate-rise p-5 sm:p-7">
      <h2 id="rest-title" className="flex items-center gap-2 text-[17px] font-semibold text-ink">
        <Moon size={18} aria-hidden className="shrink-0 text-sky-ink" />
        已经 {clock} 了
      </h2>
      <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">你定过：“{ruleTitle}”。</p>
      <div className="mt-4 rounded-xl bg-sky-soft px-4 py-3">
        <p className="text-[12px] font-medium text-sky-ink">当前这件，明天接着做，进度都记着</p>
        <p className="mt-0.5 text-[15px] font-medium leading-snug text-ink">{task.title}</p>
      </div>
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button
          data-primary-action
          variant="primary"
          size="lg"
          className="w-full sm:w-auto"
          icon={<Moon size={17} aria-hidden />}
          onClick={() => {
            decideRest('stop')
            focusPrimary()
          }}
        >
          好，今天到这里
        </Button>
        <Button
          variant="ghost"
          className="max-sm:bg-sunken/70"
          onClick={() => {
            decideRest('continue')
            focusPrimary()
          }}
        >
          我还想做一点
        </Button>
      </div>
    </section>
  )
}

/** “今天”从早上 5 点算起，和“今天到这里”的有效期一致 */
function startOfRestDay() {
  const d = new Date()
  if (d.getHours() < 5) d.setDate(d.getDate() - 1)
  d.setHours(5, 0, 0, 0)
  return d.getTime()
}

const SUMMARY_KIND: Partial<Record<TimelineEvent['kind'], string>> = { action: '完成', progress: '小步', artifact: '成果' }

function RestingCard({ task }: { task: Task }) {
  const { state, decideRest, openArtifact, openTask } = useApp()
  // 收工小结：把今天推进了什么列出来（进步原则），再写清明天从哪开始（给没做完的事一个计划，晚上就不容易惦记）
  const since = startOfRestDay()
  const todays = state.events.filter((e) => SUMMARY_KIND[e.kind] && new Date(e.at).getTime() >= since)
  const doneTasks = new Set(todays.filter((e) => e.kind === 'action').map((e) => e.taskId))
  // 采用草稿和完成行动是同一件事，只记一次；“草稿已准备”还不算推进
  const today = todays
    .filter((e) => !(e.kind === 'artifact' && (e.detail === '草稿已准备' || doneTasks.has(e.taskId))))
    .sort((a, b) => (a.at < b.at ? -1 : 1))
  const steps = task.steps ?? []
  const done = new Set(task.stepsDone ?? [])
  const next = steps.findIndex((_, i) => !done.has(i))
  const art = artifactById(state, task.artifactId)
  const planAt = task.planAt && new Date(task.planAt).getTime() > Date.now() ? new Date(task.planAt) : null
  const where = state.resume?.taskId === task.id ? state.resume.where : undefined
  const status = planAt
    ? `到时候先做：${firstStepOf(task, where)}。`
    : art?.status === 'draft'
      ? '草稿已经存好，明天打开就能接着改。'
      : done.size && next !== -1
        ? `已经做了 ${done.size}/${steps.length} 步，明天从第 ${next + 1} 步开始。`
        : aiHelp(task)
          ? '还没开始也没关系，明天可以先让 AI 写一版草稿。'
          : `还没开始也没关系，明天从第一步开始：${steps[0] ?? '花 5 分钟看一眼要做什么'}。`
  return (
    <section className="card animate-rise p-5 sm:p-7" aria-labelledby="tomorrow-title">
      <p className="flex items-center gap-2 text-[13px] font-medium text-sky-ink">
        {planAt ? (
          <>
            <CalendarClock size={15} aria-hidden /> 约好了 · {planLabel(planAt)}
          </>
        ) : (
          <>
            <Moon size={15} aria-hidden /> 明天从这里开始
          </>
        )}
      </p>
      <h2 id="tomorrow-title" className="mt-2 text-balance text-[20px] font-semibold leading-snug tracking-tight">
        {task.title}
      </h2>
      <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">{status}</p>

      <div className="mt-5 border-t border-line pt-4">
        <h3 className="text-[13px] font-medium text-ink-2">{today.length ? `今天推进了 ${today.length} 次` : '今天推进了'}</h3>
        {today.length ? (
          <ul className="-mx-2 mt-1.5">
            {today.slice(-5).map((e) => (
              <li key={e.id}>
                <button
                  onClick={() => (e.artifactId ? openArtifact(e.artifactId) : e.taskId ? openTask(e.taskId) : undefined)}
                  className="flex min-h-9 w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-canvas touch:min-h-11"
                >
                  <Check size={15} aria-hidden className="mt-0.5 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 text-[14px] leading-snug text-ink">
                    <span className="mr-1.5 text-[12px] text-muted">{SUMMARY_KIND[e.kind]}</span>
                    {e.title}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[14px] leading-relaxed text-muted">今天没有记录也没关系，休息本身就在安排里。</p>
        )}
      </div>

      <div className="mt-5">
        {/* 独立的文字按钮：让文字和上面的内容左对齐，背景只在悬停时出现 */}
        <Button
          variant="ghost"
          className="-ml-4"
          data-primary-action
          onClick={() => {
            decideRest('continue')
            focusPrimary()
          }}
        >
          我还想做一点
        </Button>
      </div>
    </section>
  )
}

/* ---------------- 新手引导 ---------------- */

/**
 * 只讲三件事（工作记忆一次大约装得下 4 块，Cowan, 2001），不弹窗、不分页、随时可以收起。
 * 人一般不读说明就直接开始用（“主动用户悖论”，Carroll & Rosson, 1987），所以引导写在首页里，几秒能看完。
 */
const ONBOARDING: [string, string][] = [
  ['首页每次只放一件事。', '完整的规划在“规划”页，不用每天自己排。'],
  ['做不动就点“卡住了”。', '选个原因，这一步会变小，或者给你一个开头。'],
  ['想到别的事，去“待整理”随手记。', '不用分类，也不用填日期。'],
]

function Onboarding() {
  const { setOnboarding, startTour } = useApp()
  return (
    <section aria-labelledby="onboard-title" className="mt-4 animate-rise rounded-2xl border border-line bg-surface/70 p-4 sm:p-5">
      <h2 id="onboard-title" tabIndex={-1} className="text-[15px] font-semibold text-ink outline-none">
        第一次用？记住三件事就够了
      </h2>
      <ol className="mt-2 space-y-1.5">
        {ONBOARDING.map(([lead, more], i) => (
          <li key={lead} className="flex items-start gap-3 text-[14px] leading-relaxed">
            <span
              aria-hidden
              className="mt-[3px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold tabular-nums text-accent-ink"
            >
              {i + 1}
            </span>
            <span>
              <span className="font-medium text-ink">{lead}</span>
              <span className="hidden text-ink-2 sm:inline">{more}</span>
            </span>
          </li>
        ))}
      </ol>
      {/* 读完再收起：按钮放在最后，也不会被手机右下角的助手按钮挡住 */}
      <div className="mt-3 flex flex-wrap items-center gap-1">
        <Button size="sm" variant="soft" icon={<Pointer size={15} aria-hidden />} onClick={startTour}>
          带我走一遍
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOnboarding(false)
            focusPrimary()
          }}
        >
          知道了
        </Button>
      </div>
    </section>
  )
}

/* ---------------- 约好了时间 ---------------- */

function BookedCard({ task, at }: { task: Task; at: Date }) {
  const { state, dispatch, cancelPlan, showToast, planFor, setPlanFor } = useApp()
  const [changingHere, setChanging] = useState(false)
  // 也可以从助手里说“约个时间”来改
  const changing = changingHere || planFor === task.id
  const pickerRef = useRef<HTMLDivElement>(null)
  const label = planLabel(at)
  const where = state.resume?.taskId === task.id ? state.resume.where : undefined
  useEffect(() => {
    if (changing) reveal(pickerRef.current, { focus: true })
  }, [changing])
  // 从助手里改约成功后，也收起时间选项
  useEffect(() => setChanging(false), [task.planAt])

  const addToCalendar = () => {
    downloadFile('nextstep-plan.ics', planIcs(task, at, where), 'text/calendar;charset=utf-8')
    dispatch({ type: 'plan_cal', taskId: task.id })
    showToast('日历文件已生成，打开它就能加进日历')
  }
  // E03：同一个约定只对应日历里的一条（同一个 UID，再加一次是更新它）；导出后在这里改约，日历不会自动跟着改
  const { stale: calStale, text: calNote } = calNoteOf(task)

  return (
    <section className="card animate-rise p-5 sm:p-7" aria-labelledby="booked-title">
      <p className="flex items-center gap-2 text-[13px] font-medium text-sky-ink">
        <CalendarClock size={15} aria-hidden /> 约好了 · {label}
      </p>
      <h2 id="booked-title" className="wrap-anywhere mt-2 text-balance text-[20px] font-semibold leading-snug tracking-tight text-ink">
        {task.title}
      </h2>
      {/* 执行意图的写法：“到了什么时候，就先做哪一步” */}
      <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
        到了{label}，先做这一步：<span className="font-medium text-ink">{firstStepOf(task, where)}</span>
      </p>

      {changing ? (
        <div ref={pickerRef} tabIndex={-1} className="mt-5 outline-none">
          <PlanPicker
            task={task}
            onBooked={() => setChanging(false)}
            onClose={() => {
              setChanging(false)
              setPlanFor(null)
              focusPrimary()
            }}
          />
        </div>
      ) : (
        <>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button data-primary-action variant="primary" className="w-full sm:w-auto" icon={<CalendarPlus size={16} aria-hidden />} onClick={addToCalendar}>
              加到日历
            </Button>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-1">
              <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => cancelPlan(task.id, 'start')}>
                现在就做
              </Button>
              <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => setChanging(true)}>
                改个时间
              </Button>
            </div>
          </div>
          <p className={cx('mt-3 text-[12px] leading-relaxed', calStale ? 'text-amber-ink' : 'text-muted')}>{calNote}</p>
        </>
      )}
    </section>
  )
}

/* ---------------- 当前行动卡 ---------------- */

/** 本阶段的行动进度：每一小段是一个行动，紧挨着“本阶段已完成”的文字 */
/** 本阶段的小段进度。用深浅不同的灰，不用绿：行动卡上只让主按钮是彩色的（见 ActionCard 上面的说明） */
function StageTrail({ list, currentId }: { list: Task[]; currentId: string }) {
  return (
    <span className="flex items-center gap-1" aria-hidden>
      {list.map((t) => (
        <span
          key={t.id}
          className={cx(
            'h-1.5 w-4 rounded-full transition-colors duration-500',
            t.status === 'done' ? 'bg-ink-2/75' : t.id === currentId ? 'bg-ink-2/40' : 'bg-line-strong',
          )}
        />
      ))}
    </span>
  )
}

const RESUME_NAME: Record<string, string> = { project: '项目经历', skills: '技能栏', intro: '自我介绍' }

/**
 * 首页的“这一件”。颜色只给主按钮：卡片里的阶段标签、进度小段、完成标准都用中性色，
 * 整张卡上唯一的彩色就是下一步要按的那个按钮（孤立效应：和周围不一样的那一个最先被看到；
 * Zentall 的研究也是把颜色加在“要做的那件事”上才有帮助，加在别处反而分心）。
 * 状态提示（草稿已准备、已缩小、精力偏低、今天够了）照旧有自己的颜色，它们说的是“现在是什么情况”。
 */
function ActionCard({ task, planDue = false }: { task: Task; planDue?: boolean }) {
  const { state, dispatch, processing, runAI, stuckFor, setStuckFor, planFor, setPlanFor, setNowView, openArtifact, openTask, showToast, decideRest, round } = useApp()
  const stage = state.stages.find((s) => s.id === task.stageId)
  const stageIdx = stage ? state.stages.findIndex((s) => s.id === stage.id) : -1
  const stageList = stage ? stageTasks(state, stage.id) : []
  const doneInStage = stageList.filter((t) => t.status === 'done').length
  const isProcessing = processing?.taskId === task.id
  const showStuck = stuckFor === task.id && !task.adjust
  const showPlan = planFor === task.id && !showStuck && !isProcessing
  const adjust = task.adjust && task.adjust.reason !== 'distracted' ? task.adjust : undefined
  const resume = state.resume?.taskId === task.id ? state.resume : null
  const artifact = artifactById(state, task.artifactId)
  const low = state.energy === 'low'
  const steps = task.steps ?? []
  const stepsDone = new Set(task.stepsDone ?? [])
  const nextStep = steps.findIndex((_, i) => !stepsDone.has(i))
  const startedSteps = stepsDone.size > 0 && nextStep !== -1
  const allStepsDone = steps.length > 0 && nextStep === -1
  const displayTitle = adjust?.reason === 'too_big' ? adjust.smallTitle : task.title
  const reframing = adjust?.reason === 'afraid' || adjust?.reason === 'boring'
  // 同类事过去实际花了多久：至少 5 件才显示，只给参考，不评价快慢
  const cal = calibrationFor(state.tasks, task.category, task.id)
  // AI 只在能做出东西的事上出现在主按钮里（写草稿、写消息、做判断）；修车、交电费这类，主按钮就是“开始第一步”
  const help = aiHelp(task)
  const aiPrimary = !!help && artifact?.status !== 'adopted'
  const selfPrimary = !resume && !(task.status === 'draft' && artifact) && !aiPrimary
  const selfLabel = allStepsDone ? '步骤都做完了，去确认' : startedSteps ? `接着做第 ${nextStep + 1} 步` : '开始第一步'

  // 交互区换了内容（处理中 / 卡住了 / 缩小 / 示例）时，滚到能看见的位置，并把焦点移过去
  const panelRef = useRef<HTMLDivElement>(null)
  const mode = isProcessing ? 'processing' : showStuck ? 'stuck' : showPlan ? 'plan' : (adjust?.reason ?? 'idle')
  // 从助手或别的页面打开“卡住了 / 约个时间”时，卡片是带着面板出现的：也要滚过去并移焦点
  const prevMode = useRef(mode === 'stuck' || mode === 'plan' ? 'idle' : mode)
  useEffect(() => {
    if (prevMode.current !== mode && mode !== 'idle') reveal(panelRef.current, { focus: true })
    prevMode.current = mode
  }, [mode])

  const leaveBanner = () => state.justCompleted && dispatch({ type: 'dismiss_completed' })
  /** 先做五分钟：用默认起步方式打开本轮面板（P2）。原版“我来做”不计时，照旧在旁边 */
  const startRound = () => {
    leaveBanner()
    const r = round.begin(task.id)
    if (r === 'busy') showToast('还有一轮没结束：先回到那一轮，结束它或者稍后继续')
    else if (r === 'blocked') showToast('这件事正在另一个窗口里进行')
  }
  const today = new Date().toDateString()
  const smallStepToday = state.events.filter((e) => e.taskId === task.id && e.kind === 'progress' && new Date(e.at).toDateString() === today).at(-1)
  const [more, setMore] = useState(false)
  const enough = low && !!smallStepToday && !more && !adjust && !isProcessing && !showStuck
  const tinyStep = steps[nextStep === -1 ? 0 : nextStep]
  const doTinyStep = () => {
    if (nextStep !== -1) dispatch({ type: 'toggle_step', taskId: task.id, index: nextStep })
    dispatch({ type: 'log_progress', taskId: task.id, title: `小步推进：${tinyStep ?? '看了一眼要做什么'}`, detail: task.title })
    showToast('推进了一小步，已记到进展')
  }

  return (
    <section data-tour="task-card" className="card relative animate-rise overflow-hidden" aria-labelledby="action-title">
      <div className="p-5 sm:p-7">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {stage ? (
            <Pill tone="neutral">
              阶段 {stageIdx + 1}/{state.stages.length} · {stage.title}
            </Pill>
          ) : (
            <Pill tone="neutral">当前行动</Pill>
          )}
          {stageList.length > 1 && (
            <span className="inline-flex items-center gap-2 text-[12px] tabular-nums text-muted">
              <StageTrail list={stageList} currentId={task.id} />
              {stageCaption(doneInStage, stageList.length, stageIdx)}
              <span className="sr-only">
                （本阶段 {stageList.length} 件，已完成 {doneInStage} 件）
              </span>
            </span>
          )}
          <span className="ml-auto flex items-center gap-2">
            {planDue && (
              <Pill tone="sky" icon={<AlarmClock size={12} aria-hidden />}>
                约好的时间到了
              </Pill>
            )}
            {task.status === 'draft' && !resume && (
              <Pill tone="sky" icon={<FileText size={12} aria-hidden />}>
                草稿已准备
              </Pill>
            )}
            {adjust && (
              <Pill
                tone="amber"
                icon={
                  adjust.reason === 'too_big' ? (
                    <Scissors size={12} aria-hidden />
                  ) : reframing ? (
                    <Feather size={12} aria-hidden />
                  ) : adjust.reason === 'missing' ? (
                    <PackageSearch size={12} aria-hidden />
                  ) : (
                    <Lightbulb size={12} aria-hidden />
                  )
                }
              >
                {adjust.reason === 'too_big' ? '已缩小' : reframing ? '换个说法' : adjust.reason === 'missing' ? '缺材料' : '有示例'}
              </Pill>
            )}
          </span>
        </div>

        {resume && artifact && (
          <ResumeBlock name={RESUME_NAME[task.aiKind ?? ''] ?? '草稿'} text={artifact.after} cursor={resume.cursor} at={resume.at} where={resume.where} />
        )}

        <h2 id="action-title" className="wrap-anywhere mt-4 text-balance text-[21px] font-semibold leading-snug tracking-tight text-ink sm:text-[23px]">
          {displayTitle}
        </h2>
        {adjust?.reason === 'too_big' && (
          <p className="mt-1 text-[13px] leading-relaxed text-muted">先做这一小步。原来的“{task.title}”还在，做完再接着。</p>
        )}

        {!adjust && !low && task.why && <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{task.why}</p>}

        {/* 主按钮是“开始第一步”时，把第一步直接写出来：看一眼就知道从哪开始 */}
        {!adjust && !low && selfPrimary && !startedSteps && !allStepsDone && steps.length > 0 && (
          <p className="mt-3 flex items-start gap-2 text-[15px] leading-relaxed text-ink-2">
            <ListChecks size={16} aria-hidden className="mt-[3px] shrink-0 text-muted" />
            <span>
              {task.stepsBy === 'ai' ? `按内置规则拆成了 ${steps.length} 步` : `一共 ${steps.length} 步`} · 第一步：
              <span className="font-medium text-ink">{steps[0]}</span>
            </span>
          </p>
        )}

        {!adjust && task.progress && task.progress.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {task.progress.map((p) => (
              <Pill key={p} tone="outline" icon={<Check size={12} className="text-ink-2" aria-hidden />}>
                {p}
              </Pill>
            ))}
          </div>
        )}

        {enough ? (
          <div className="mt-4 animate-rise rounded-xl bg-accent-softer px-4 py-3">
            <p className="flex items-center gap-1.5 text-[14px] font-medium text-accent-ink">
              <CircleCheck size={16} aria-hidden className="text-accent" /> 今天推进了一小步，够了
            </p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-accent-ink-2">
              {smallStepToday!.title}。剩下的明天再说，进度都记着。
            </p>
          </div>
        ) : (
          !adjust &&
          low && (
            <div className="mt-4 rounded-xl bg-amber-soft/70 px-4 py-3">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-amber-ink">
                <BatteryLow size={15} aria-hidden /> 今天只做最小的一步，也算推进
              </p>
              <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[15px] leading-relaxed text-ink">{tinyStep ?? '花 5 分钟看一眼要做什么'}</p>
                <Button
                  size="sm"
                  variant={selfPrimary ? 'primary' : 'secondary'}
                  data-primary-action={selfPrimary || undefined}
                  className="shrink-0 self-start sm:self-auto"
                  icon={<Check size={14} aria-hidden />}
                  onClick={doTinyStep}
                >
                  这一步做完了
                </Button>
              </div>
            </div>
          )
        )}

        {!adjust && !low && (task.criteria || task.estimate || cal) && (
          <div className="mt-5 rounded-xl bg-canvas px-4 py-3 text-[14px] leading-relaxed">
            {task.criteria && (
              <p className="flex items-start gap-3">
                <Target size={17} aria-hidden className="mt-0.5 shrink-0 text-muted" />
                <span>
                  <span className="font-medium text-ink">完成标准</span>
                  <span className="mx-1.5 text-muted">·</span>
                  <span className="text-ink-2">{task.criteria}</span>
                </span>
              </p>
            )}
            {task.estimate && (
              <p className={cx('flex items-center gap-1.5 text-[13px] text-muted', task.criteria && 'mt-1 pl-[29px]')}>
                <Clock3 size={14} aria-hidden /> {task.estimate}
              </p>
            )}
            {cal && (
              <p className={cx('text-[13px] text-muted', (task.criteria || task.estimate) && 'mt-1 pl-[29px]', !(task.criteria || task.estimate) && 'flex items-center gap-1.5')}>
                {!(task.criteria || task.estimate) && <Clock3 size={14} aria-hidden />}
                你过去 {cal.count} 件“{task.category}”的事，实际专注用时中位数约 {cal.median} 分钟
              </p>
            )}
          </div>
        )}

        {!adjust && startedSteps && !low && (
          <p className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-ink-2">
            <ListChecks size={15} aria-hidden className="mt-0.5 shrink-0 text-muted" />
            <span>
              已做 {stepsDone.size}/{steps.length} 步 · 下一步：{steps[nextStep]}
            </span>
          </p>
        )}

        {/* 交互区 */}
        <div ref={panelRef} tabIndex={-1} className="mt-6 outline-none">
          {isProcessing ? (
            <ProcessingSteps task={task} step={processing!.step} />
          ) : showStuck ? (
            <StuckQuestion task={task} />
          ) : showPlan ? (
            <PlanPicker
              task={task}
              onClose={() => {
                setPlanFor(null)
                focusPrimary()
              }}
            />
          ) : adjust?.reason === 'too_big' ? (
            <ShrinkPanel task={task} />
          ) : adjust?.reason === 'unknown' ? (
            <ExamplePanel task={task} />
          ) : adjust?.reason === 'missing' ? (
            <MissingPanel task={task} />
          ) : reframing ? (
            <ReframePanel task={task} cal={cal?.median} />
          ) : enough ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Button
                data-primary-action
                variant="primary"
                size="lg"
                className="w-full sm:w-auto"
                icon={<Moon size={17} aria-hidden />}
                onClick={() => {
                  decideRest('stop')
                  focusPrimary()
                }}
              >
                好，今天到这里
              </Button>
              <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => setMore(true)}>
                再做一点
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              {resume ? (
                <Button
                  data-primary-action
                  variant="primary"
                  size="lg"
                  className="w-full sm:w-auto"
                  icon={<PenLine size={17} aria-hidden />}
                  onClick={() => openArtifact(resume.artifactId, resume.cursor)}
                >
                  接着改
                </Button>
              ) : task.status === 'draft' && artifact ? (
                <Button
                  data-primary-action
                  variant="primary"
                  size="lg"
                  className="w-full sm:w-auto"
                  icon={<FileText size={17} aria-hidden />}
                  onClick={() => openArtifact(artifact.id)}
                >
                  查看草稿
                </Button>
              ) : aiPrimary ? (
                <Button
                  data-primary-action
                  data-tour="ai-help"
                  variant="primary"
                  size="lg"
                  className="w-full sm:w-auto"
                  icon={<Sparkles size={17} aria-hidden />}
                  onClick={() => runAI(task.id)}
                >
                  {help === 'message' ? 'AI 先写消息' : help === 'judge' ? 'AI 先帮我判断' : task.note || task.progress?.length ? 'AI 接着帮我写完' : 'AI 先帮我做'}
                </Button>
              ) : low ? null : (
                // 低精力时，上面“这一步做完了”就是主按钮，这里不再重复一个“开始第一步”
                <Button
                  data-primary-action
                  data-tour="self-start"
                  variant="primary"
                  size="lg"
                  className="w-full sm:w-auto"
                  icon={<ListChecks size={17} aria-hidden />}
                  onClick={() => {
                    leaveBanner()
                    setNowView('self')
                  }}
                >
                  {selfLabel}
                </Button>
              )}
              <div className="grid grid-cols-3 gap-2 sm:flex sm:gap-1">
                {selfPrimary ? (
                  // 主按钮已经是“自己做”：这里给“改步骤”，AI 拆得不合适时随时能改
                  <Button
                    variant="ghost"
                    className="max-sm:bg-sunken/70"
                    icon={<PenLine size={15} aria-hidden />}
                    onClick={() => {
                      leaveBanner()
                      openTask(task.id, { editSteps: true })
                    }}
                  >
                    改步骤
                  </Button>
                ) : resume && task.aiKind ? (
                  <Button variant="ghost" className="max-sm:bg-sunken/70" onClick={() => runAI(task.id)} icon={<Sparkles size={15} aria-hidden />}>
                    AI 帮我改完
                  </Button>
                ) : (
                  <Button
                    data-tour="self-start"
                    variant="ghost"
                    className="max-sm:bg-sunken/70"
                    icon={<ListChecks size={15} aria-hidden />}
                    onClick={() => {
                      leaveBanner()
                      setNowView('self')
                    }}
                  >
                    {startedSteps ? `接着做第 ${nextStep + 1} 步` : '我来做'}
                  </Button>
                )}
                <Button
                  data-tour="stuck"
                  variant={low ? 'secondary' : 'ghost'}
                  className={cx(!low && 'max-sm:bg-sunken/70')}
                  icon={<LifeBuoy size={15} aria-hidden />}
                  onClick={() => {
                    leaveBanner()
                    setStuckFor(task.id)
                  }}
                >
                  卡住了
                </Button>
                <Button
                  data-tour="round-start"
                  variant="ghost"
                  className="max-sm:bg-sunken/70"
                  icon={<Timer size={15} aria-hidden />}
                  aria-label="先做五分钟（打开本轮面板）"
                  onClick={startRound}
                >
                  <span className="sm:hidden">五分钟</span>
                  <span className="hidden sm:inline">先做五分钟</span>
                </Button>
              </div>
              {/* 第三层级：不和主按钮抢注意力，需要时才看得到 */}
              <button
                onClick={() => {
                  leaveBanner()
                  setPlanFor(task.id)
                }}
                className="hit inline-flex items-center gap-1.5 self-start rounded-md py-1 text-[13px] text-muted transition-colors hover:text-ink sm:ml-auto sm:self-center"
              >
                <CalendarClock size={14} aria-hidden /> 现在不方便？约个时间
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function ResumeBlock({ name, text, cursor, at, where }: { name: string; text: string; cursor: number; at: string; where: string }) {
  const before = text.slice(0, cursor)
  const after = text.slice(cursor)
  const shownBefore = before.split('\n').slice(-3).join('\n')
  return (
    <div className="mt-4 rounded-xl bg-canvas p-4">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
        <History size={15} aria-hidden className="text-accent" />
        <span className="font-semibold text-ink">接上次：{name}已改到这里</span>
        <span className="text-muted">· 停在{where} · {relativeTime(at)}</span>
      </p>
      <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-[14px] leading-relaxed text-ink-2">
        {shownBefore}
        <span className="mx-px inline-block h-[1.1em] w-[2px] translate-y-[3px] animate-pulse bg-accent" role="img" aria-label="上次停在这里" />
        <span className="text-muted">{after.split('\n').slice(0, 2).join('\n')}</span>
      </pre>
    </div>
  )
}

function ProcessingSteps({ task, step }: { task: Task; step: number }) {
  const labels = stepsFor(task)
  return (
    <div className="rounded-xl bg-canvas p-4" role="status" aria-live="polite">
      <p className="mb-3 flex items-center gap-2 text-[13px] font-medium text-accent-ink">
        <Sparkles size={15} aria-hidden className="text-accent" /> 正在按内置模板准备草稿…
      </p>
      <ol className="space-y-2.5">
        {labels.map((l, i) => {
          const done = i < step
          const active = i === step
          return (
            <li key={l} className={cx('flex items-center gap-3 text-[14px] transition-colors', done ? 'text-ink-2' : active ? 'text-ink' : 'text-muted')}>
              <span className="flex h-5 w-5 items-center justify-center">
                {done ? (
                  <CircleCheck size={18} aria-hidden className="animate-pop text-accent" />
                ) : active ? (
                  <span className="text-accent">
                    <Spinner size={16} />
                  </span>
                ) : (
                  <span className="h-2 w-2 rounded-full bg-ghost" />
                )}
              </span>
              {l}
              {done && <span className="sr-only">（已完成）</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/* ---------------- 卡住了 ---------------- */

/**
 * 七种原因（和本轮面板里的“我卡住了”同一套显示名，coach/modes.ts 的 HELP）。原因值沿用 V1，旧记录照旧能读；
 * 缺少材料是 V2 的独立原因（D07），不并进“不知道怎么开始”
 */
const STUCK_OPTIONS: { id: StuckReason; label: string; hint: string; icon: React.ReactNode }[] = [
  { id: 'unknown', label: HELP.unknown.label, hint: '给我一个能直接改的开头', icon: <Lightbulb size={18} aria-hidden /> },
  { id: 'too_big', label: HELP.too_big.label, hint: '缩小成几分钟能做完的一步', icon: <Scissors size={18} aria-hidden /> },
  { id: 'distracted', label: HELP.distracted.label, hint: '换成只有这件事的简洁视图', icon: <Focus size={18} aria-hidden /> },
  // 下面三个来自成人 ADHD-CBT 手册的拖延触发因素：不是“行为”卡住，而是想法和身体状态
  { id: 'afraid', label: HELP.afraid.label, hint: '换个说法，先只做 5 分钟', icon: <Feather size={18} aria-hidden /> },
  { id: 'boring', label: HELP.boring.label, hint: '换个说法，先只做 10 分钟', icon: <Hourglass size={18} aria-hidden /> },
  { id: 'tired', label: HELP.tired.label, hint: '今天只做最小的一步', icon: <BatteryLow size={18} aria-hidden /> },
  { id: 'missing', label: HELP.missing.label, hint: '写下缺什么，先做不依赖它的部分', icon: <PackageSearch size={18} aria-hidden /> },
]

export function useApplyStuck() {
  const { state, dispatch, setStuckFor, setFocusMode, say } = useApp()
  return (taskId: string, reason: StuckReason) => {
    const task = taskById(state, taskId)
    if (!task) return
    if (reason === 'tired') {
      // 累不是意志力问题：不改这件事，只把今天的要求降到最小一步
      dispatch({ type: 'set_energy', energy: 'low', via: 'stuck', taskId })
      setStuckFor(null)
      say('那今天只做最小的一步，做完就够了。累的时候先照顾好自己，进度都记着。')
      return
    }
    const adjust = stuckAdjust(task, reason)
    dispatch({ type: 'set_adjust', taskId, adjust })
    setStuckFor(null)
    if (reason === 'distracted') {
      setFocusMode(true)
      say('切到简洁视图了，只留当前这件事和下一小步。想回来随时点“退出”。')
    } else if (reason === 'too_big') {
      say(`那先只做一小步：${adjust.reason === 'too_big' ? adjust.smallTitle : ''}。确认几项信息就行，不用改写。`)
    } else if (reason === 'afraid' || reason === 'boring') {
      say('先看看脑子里冒出的是哪句话，换个说法，再只开始几分钟。不想选也可以直接开始。')
    } else if (reason === 'missing') {
      say('缺的东西先写成一个问题，记进待整理回头去要。现在先做不依赖它的部分。')
    } else {
      say('给了一个可以直接改的开头，在首页卡片里。改成你的说法，保存就算推进了一步。')
    }
  }
}

function StuckQuestion({ task }: { task: Task }) {
  const { setStuckFor } = useApp()
  const apply = useApplyStuck()
  return (
    <div className="animate-rise border-t border-line pt-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[16px] font-semibold text-ink">现在主要卡在哪里？</h3>
          <p className="mt-0.5 text-[13px] text-muted">选一个最接近的就行，不用解释。</p>
        </div>
        <IconButton
          label="不卡了，收起"
          onClick={() => {
            setStuckFor(null)
            focusPrimary()
          }}
        >
          <X size={18} aria-hidden />
        </IconButton>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {STUCK_OPTIONS.map((o) => (
          <button
            key={o.id}
            onClick={() => apply(task.id, o.id)}
            className="group flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left transition-[border-color,box-shadow,background] hover:border-accent/50 hover:shadow-[var(--shadow-card)] active:bg-accent-softer sm:flex-col sm:items-start sm:gap-2 sm:px-3"
          >
            <span className="text-accent-ink-2 transition-colors group-hover:text-accent">{o.icon}</span>
            <span>
              <span className="block text-[15px] font-medium text-ink sm:text-[14px]">{o.label}</span>
              <span className="block text-[12px] leading-snug text-muted">{o.hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/* ---------------- 约个时间 ---------------- */

/** 现在不方便时，定好“什么时候”和“先做哪一步”。三个常用时间一点就约好，也可以自己选 */
export function PlanPicker({ task, onClose, onBooked, refocus }: { task: Task; onClose: () => void; onBooked?: () => void; refocus?: boolean }) {
  const { state, bookPlan } = useApp()
  // 面板开着时时间也在走：选项每分钟重算，不会约到已经过去的时间
  const now = useNow()
  const rules = planRulesFor(state.tasks, task)
  const options = planOptions(now, rules)
  const where = state.resume?.taskId === task.id ? state.resume.where : undefined
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState(() => toLocalInput(options[0]?.at ?? new Date(now.getTime() + 3600_000)))
  const [error, setError] = useState('')
  const chosen = value ? new Date(value) : null
  const valid = !!chosen && !Number.isNaN(chosen.getTime())
  // 选的时间和用户自己定的规矩冲突（休息日、休息时间）：先提醒，再点一次才约（E02：多件事预约都沿用休息规则，冲突先提示）
  // 和另一件事约在差不多同一时间：只说一句，不拦
  const check = valid ? planCheck(chosen!, { now: now.getTime(), conflictWith: (d) => ruleConflict(d, rules), tasks: state.tasks, taskId: task.id }) : null
  const conflict = check?.ok ? check.conflict : null
  const overlap = check?.ok ? check.overlap : null
  const [confirmed, setConfirmed] = useState('')
  const permission = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

  const book = (at: Date) => {
    if (bookPlan(task.id, at, refocus === undefined ? undefined : { refocus })) onBooked?.()
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return setError('先选一个日期和时间')
    if (chosen!.getTime() <= Date.now()) return setError('选一个现在之后的时间')
    if (conflict && confirmed !== value) {
      setConfirmed(value)
      return setError(`这个时间和你定的“${conflict}”冲突。确定的话，再点一次“仍然约这个时间”。`)
    }
    book(chosen!)
  }

  return (
    <div className="animate-rise border-t border-line pt-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[16px] font-semibold text-ink">什么时候做这件事？</h3>
          <p className="mt-0.5 text-[13px] text-muted">定好时间和第一步，到时候更容易开始。</p>
        </div>
        <IconButton label="先不约了，收起" onClick={onClose}>
          <X size={18} aria-hidden />
        </IconButton>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {options.map((o) => (
          <button
            key={o.id}
            onClick={() => book(o.at)}
            className="group flex min-h-14 items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left transition-[border-color,box-shadow,background] hover:border-accent/50 hover:shadow-[var(--shadow-card)] active:bg-accent-softer sm:flex-col sm:items-start sm:justify-start sm:gap-0.5 sm:px-3"
          >
            <span className="text-[15px] font-medium text-ink sm:text-[14px]">{o.label}</span>
            <span className="text-[12px] tabular-nums text-muted">{o.hint}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-ink-2">
        <Footprints size={15} aria-hidden className="mt-0.5 shrink-0 text-accent" />
        <span>到时候先做：{firstStepOf(task, where)}</span>
      </p>
      {custom ? (
        <form onSubmit={submit} noValidate className="mt-3 animate-fade-in">
          <label htmlFor="plan-time" className="text-[13px] font-medium text-ink-2">
            选个时间
          </label>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              id="plan-time"
              type="datetime-local"
              autoFocus
              min={toLocalInput(now)}
              value={value}
              onChange={(e) => {
                setValue(e.target.value)
                setError('')
              }}
              aria-invalid={!!error}
              aria-describedby="plan-time-note"
              className="h-10 min-w-0 rounded-xl border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10 touch:h-11"
            />
            <Button type="submit" variant="secondary">
              {conflict && confirmed === value ? '仍然约这个时间' : '就这个时间'}
            </Button>
          </div>
          <p id="plan-time-note" aria-live="polite" className={cx('mt-1.5 text-[12px] leading-relaxed', error || conflict ? 'text-amber-ink' : 'text-muted')}>
            {error || (conflict ? `这个时间和你定的“${conflict}”冲突。` : '')}
            {!error && overlap ? `${conflict ? '另外，' : ''}“${overlap}”也约在差不多这个时间。` : ''}
          </p>
        </form>
      ) : (
        <button onClick={() => setCustom(true)} className="hit mt-2 inline-flex items-center rounded-md py-1 text-[13px] font-medium text-accent hover:underline">
          选别的时间…
        </button>
      )}
      {/* E04：到点提醒靠页面开着；拒绝通知也有页面里的提示；应用关着时靠日历 */}
      <p className="mt-2 text-[12px] leading-relaxed text-muted">{notifyNote(permission)}</p>
    </div>
  )
}

/* ---------------- 断档回来：24 小时恢复 ---------------- */

/** 隔了几天再打开：不提隔了多久，只给三件就够的事（成人 ADHD-CBT 手册的“24 小时恢复”） */
function RecoveryCard({ inbox, onClose }: { inbox: number; onClose: () => void }) {
  const { go, setFocusMode } = useApp()
  return (
    <section aria-labelledby="recovery-title" className="mb-4 animate-rise rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 id="recovery-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
          <Sunrise size={17} aria-hidden className="text-accent" /> 回来就好，先做这三件就够
        </h2>
        <IconButton label="收起" onClick={onClose}>
          <X size={18} aria-hidden />
        </IconButton>
      </div>
      <ol className="mt-2 space-y-1.5 text-[14px] leading-relaxed text-ink-2">
        <li>1. {inbox > 0 ? `清一下待整理（${inbox} 件），不用都处理，看一眼就行` : '待整理是空的，这一件可以跳过'}</li>
        <li>2. 只看下面这一件，别的先不管</li>
        <li>3. 做一段 15 分钟，到了可以停</li>
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        {inbox > 0 && (
          <Button variant="secondary" size="sm" onClick={() => go('inbox')}>
            去待整理
          </Button>
        )}
        <Button
          variant="soft"
          size="sm"
          icon={<Focus size={14} aria-hidden />}
          onClick={() => {
            onClose()
            setFocusMode(true)
          }}
        >
          开始 15 分钟
        </Button>
      </div>
    </section>
  )
}

/* ---------------- 完成后的反馈 ---------------- */

const FEEDBACK_REPLY = {
  ok: '好，就按这个节奏。',
  hard: '收到。下一件今天先做前两步就好，约 10 分钟。也可以先休息，进度都记着。',
  more: '下一件已经在下面了，准备好就开始。',
} as const

function CompletedBanner() {
  const { state, dispatch, openArtifact, say, canUndo, undoComplete } = useApp()
  const jc = state.justCompleted!
  const task = taskById(state, jc.taskId)
  if (!task) return null
  const stage = state.stages.find((s) => s.id === task.stageId)
  const list = stage ? stageTasks(state, stage.id) : []
  const done = list.filter((t) => t.status === 'done').length
  const summary = !stage ? '已记到进展' : afterDoneCaption(done, list.length, stage.title)

  const feedback = (level: 'ok' | 'hard' | 'more') => {
    dispatch({ type: 'feedback', level })
    say(FEEDBACK_REPLY[level])
    focusPrimary()
  }

  return (
    <section aria-labelledby="done-title" className="mb-4 animate-rise rounded-2xl border border-accent/25 bg-accent-softer p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <CheckDraw />
        <div className="min-w-0 flex-1">
          <h2 id="done-title" className="text-[15px] font-semibold leading-snug text-ink">
            完成了：{task.title}
          </h2>
          <p className="mt-0.5 text-[13px] text-accent-ink-2">
            {summary}
            {jc.artifactId && (
              <>
                <span className="mx-1.5">·</span>
                <button onClick={() => openArtifact(jc.artifactId!)} className="hit font-medium text-accent-ink underline decoration-accent/40 underline-offset-[3px] hover:decoration-accent">
                  查看成果
                </button>
              </>
            )}
          </p>
          {jc.feedback ? (
            <p className="mt-3 animate-fade-in text-[13px] leading-relaxed text-accent-ink">{FEEDBACK_REPLY[jc.feedback]}</p>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="这一步感觉怎么样">
              <span className="text-[13px] text-accent-ink-2">这一步感觉：</span>
              {(
                [
                  ['ok', '刚好'],
                  ['hard', '有点吃力'],
                  ['more', '还有余力'],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  onClick={() => feedback(k)}
                  className="h-8 rounded-full border border-accent/20 bg-surface px-3 text-[13px] text-ink-2 transition-colors hover:border-accent/50 hover:text-ink touch:h-11 touch:px-4"
                >
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="-mr-1 -mt-1 flex shrink-0 items-center">
          {canUndo(task.id) && (
            <button
              onClick={() => {
                undoComplete()
                focusPrimary()
              }}
              className="hit rounded-md px-2 py-1 text-[13px] font-medium text-accent-ink hover:bg-accent-soft"
            >
              撤销
            </button>
          )}
          <IconButton
            label="收起"
            onClick={() => {
              dispatch({ type: 'dismiss_completed' })
              focusPrimary()
            }}
          >
            <X size={16} aria-hidden />
          </IconButton>
        </div>
      </div>
    </section>
  )
}

function AllDone() {
  const { go } = useApp()
  return (
    <section className="card p-8 text-center">
      <CircleCheck size={28} aria-hidden className="mx-auto text-accent" />
      <h2 className="mt-3 text-[18px] font-semibold">当前规划里的行动都完成了</h2>
      <p className="mt-1 text-[14px] text-muted">可以休息一下，或者看看这一路做了什么。</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button variant="secondary" onClick={() => go('done')}>
          看看做到了什么
        </Button>
        <Button variant="ghost" onClick={() => go('plan')}>
          查看规划
        </Button>
      </div>
    </section>
  )
}

/* ---------------- 辅助信息 ---------------- */

function SideInfo({ quiet }: { quiet: boolean }) {
  const { state, openTask } = useApp()
  const [expanded, setExpanded] = useState(false)
  const items = attentionItems(state).slice(0, 2)
  const life =
    state.tasks.find((t) => t.id === 'm-night' && t.bucket === 'maintain') ?? state.tasks.find((t) => t.bucket === 'maintain' && t.rest)

  useEffect(() => setExpanded(false), [quiet])

  const attention = (
    <div className="p-4 sm:p-5">
      <h3 className="mb-1.5 flex items-center gap-2 text-[14px] font-semibold">
        <CalendarClock size={16} aria-hidden className="text-amber-ink" />
        有期限的事
      </h3>
      {items.length === 0 ? (
        <p className="py-2 text-[13px] text-muted">近期没有带期限的事。</p>
      ) : (
        <ul className="-mx-2">
          {items.map((t) => {
            const n = daysFromToday(t.due!)
            return (
              <li key={t.id}>
                <button onClick={() => openTask(t.id)} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-canvas">
                  <span
                    className={cx(
                      'w-[64px] shrink-0 rounded-md px-1.5 py-0.5 text-center text-[12px] font-medium',
                      n <= 3 ? 'bg-amber-soft text-amber-ink' : 'bg-sunken text-ink-2',
                    )}
                  >
                    {dueLabel(t.due!).replace(/（.*）/, '')}
                  </span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-[14px] leading-snug text-ink">{t.title}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )

  const lifeBlock = life && (
    <div className="p-4 sm:p-5">
      <h3 className="mb-1.5 flex items-center gap-2 text-[14px] font-semibold">
        <Moon size={16} aria-hidden className="text-sky-ink" />
        维持安排
      </h3>
      <button onClick={() => openTask(life.id)} className="-mx-2 flex min-h-11 w-[calc(100%+16px)] flex-col rounded-lg px-2 py-1.5 text-left hover:bg-canvas">
        <span className="text-[14px] text-ink">{life.title}</span>
        <span className="mt-0.5 text-[12px] text-muted">{life.schedule} · 留给休息</span>
      </button>
    </div>
  )

  if (quiet) {
    return (
      <div className="mt-5 space-y-3">
        {lifeBlock && <section className="card">{lifeBlock}</section>}
        {items.length > 0 &&
          (expanded ? (
            <section className="card animate-fade-in">{attention}</section>
          ) : (
            <button onClick={() => setExpanded(true)} className="min-h-11 w-full rounded-xl px-1 text-left text-[13px] text-muted hover:text-ink">
              还有 {items.length} 件有期限的事先收着，不会丢 · <span className="font-medium text-accent">展开看看</span>
            </button>
          ))}
      </div>
    )
  }

  return (
    <section
      aria-label="顺便留意"
      className="card mt-5 grid grid-cols-1 divide-y divide-line sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] sm:divide-x sm:divide-y-0"
    >
      {attention}
      {lifeBlock}
    </section>
  )
}

/* ---------------- 我来做 ---------------- */

function SelfDoView({ task }: { task: Task }) {
  const { state, dispatch, setNowView, setStuckFor, say, completeWithUndo, openTask, coach, reportStarted, showToast } = useApp()
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  // 结束本轮（不完成任务，步骤也不会被勾掉，C06、C17）
  const [ending, setEnding] = useState(false)
  const evidence = useEditEvidence(task.id, 'note')
  // 这一轮有没有动手证据（自己敲过字或说过已经动手）：有了就不再显示“我已经动手了”
  const started = coach.version >= 0 && coach.recorder.started(task.id)
  useBackHandler(true, () => setNowView('home'))
  const stage = state.stages.find((s) => s.id === task.stageId)
  const steps = task.steps ?? ['想清楚这件事要得到什么', '做第一步', '检查一下结果']
  const done = new Set(task.stepsDone ?? [])
  const nextIdx = steps.findIndex((_, i) => !done.has(i))
  const adjust = task.adjust?.reason === 'too_big' ? task.adjust : undefined
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), [])

  const complete = () => {
    const withNote = !!note.trim()
    completeWithUndo({ type: 'complete_task', taskId: task.id, note: withNote ? note : undefined }, task.id)
    setNowView('home')
    say(`记下了：“${task.title}”已完成。${withNote ? '你写的版本存进了进展。' : ''}`)
  }

  return (
    <div className="mx-auto w-full max-w-[640px] animate-fade-in">
      <button onClick={() => setNowView('home')} className="hit mb-5 inline-flex items-center gap-1.5 rounded-lg py-1 text-[13px] text-muted hover:text-ink">
        <ArrowLeft size={15} aria-hidden /> 回到首页
      </button>

      <h1 ref={headingRef} tabIndex={-1} className="text-balance text-[24px] font-semibold leading-snug tracking-tight outline-none">
        {adjust ? adjust.smallTitle : task.title}
      </h1>
      <p className="mt-1 text-[13px] text-muted">
        {stage ? `“${stage.title}”阶段` : '当前行动'}
        {task.estimate ? ` · ${task.estimate}` : ''}
      </p>

      <section className="mt-6" aria-labelledby="steps-title">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 id="steps-title" className="text-[13px] font-medium text-ink-2">
            一步一步来，做完一步点一下
            {task.stepsBy === 'ai' && <span className="ml-1.5 font-normal text-muted">· {SOURCE_NOTE.steps}</span>}
          </h2>
          <button onClick={() => openTask(task.id, { editSteps: true })} className="hit inline-flex items-center gap-1 rounded-md py-0.5 text-[13px] font-medium text-accent hover:underline">
            <PenLine size={13} aria-hidden /> 改步骤
          </button>
        </div>
        <ol className="space-y-2">
          {steps.map((s, i) => {
            const isDone = done.has(i)
            const isNext = i === nextIdx
            return (
              <li key={`${i}-${s}`}>
                <button
                  role="checkbox"
                  aria-checked={isDone}
                  onClick={() => dispatch({ type: 'toggle_step', taskId: task.id, index: i })}
                  className={cx(
                    'flex min-h-14 w-full items-start gap-3 rounded-xl border px-4 py-3.5 text-left transition-colors',
                    isDone ? 'border-line bg-canvas text-muted' : isNext ? 'border-accent/50 bg-surface shadow-[var(--shadow-card)]' : 'border-line bg-surface hover:border-line-strong',
                  )}
                >
                  <span
                    className={cx(
                      'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-[1.5px] text-[11px] tabular-nums',
                      isDone ? 'border-accent bg-accent text-on-accent' : isNext ? 'border-accent text-accent' : 'border-control text-muted',
                    )}
                  >
                    {isDone ? <Check size={12} strokeWidth={3} aria-hidden /> : i + 1}
                  </span>
                  <span className={cx('flex-1 text-[15px] leading-relaxed', isDone && 'line-through decoration-ghost')}>{s}</span>
                  {isNext && (
                    <span className="mt-0.5 shrink-0 rounded-full bg-accent-soft px-2 text-[12px] font-medium leading-6 text-accent-ink">
                      {stepTag(i, steps.length)}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ol>
      </section>

      {task.criteria && (
        <p className="mt-4 flex items-start gap-2 text-[13px] leading-relaxed text-muted">
          <Target size={15} aria-hidden className="mt-0.5 shrink-0" /> 完成标准：{task.criteria}
        </p>
      )}

      <div className="mt-6">
        {showNote ? (
          <div className="animate-rise">
            <label htmlFor="self-note" className="text-[13px] font-medium text-ink-2">
              附上你写的内容（可选，会存进进展）
            </label>
            <textarea
              id="self-note"
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              {...evidence}
              rows={4}
              placeholder="粘贴你改好的段落"
              className="mt-2 w-full resize-y rounded-xl border border-line-strong bg-surface px-3 py-2.5 text-[15px] outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
            />
          </div>
        ) : (
          <button onClick={() => setShowNote(true)} className="hit inline-flex items-center gap-1.5 rounded-md py-1 text-[13px] font-medium text-accent hover:underline">
            <PenLine size={14} aria-hidden /> 附上我写的内容（可选）
          </button>
        )}
      </div>

      {ending ? (
        <div className="mt-6">
          <EndRoundPanel taskId={task.id} onCancel={() => setEnding(false)} />
        </div>
      ) : (
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button data-primary-action variant="primary" size="lg" className="w-full sm:w-auto" icon={<Check size={17} aria-hidden />} onClick={complete}>
          完成了
        </Button>
        <Button
          variant="ghost"
          icon={<LifeBuoy size={15} aria-hidden />}
          onClick={() => {
            setNowView('home')
            setStuckFor(task.id)
          }}
        >
          卡住了
        </Button>
        {coach.settings.record && coach.recorder.isOpen(task.id) && (
          <Button
            variant="ghost"
            icon={<Hand size={15} aria-hidden />}
            disabled={started}
            aria-describedby="self-report-note"
            onClick={() => {
              if (reportStarted(task.id)) showToast('记下了：这一轮你已经动手了')
            }}
          >
            {started ? '已记下：动手了' : '我已经动手了'}
          </Button>
        )}
        <Button variant="ghost" icon={<Flag size={15} aria-hidden />} onClick={() => setEnding(true)}>
          结束本轮
        </Button>
      </div>
      )}
      {coach.settings.record && coach.recorder.isOpen(task.id) && (
        <p id="self-report-note" className="mt-2 text-[12px] text-muted">
          做的是线下的事（打电话、收拾、出门）？开始做了就点“我已经动手了”，只记在陪跑记录里。
        </p>
      )}
      <p className="mt-6 text-[12px] text-muted">不计时，按你的节奏来。离开后再回来，勾选的步骤都会保留。</p>
    </div>
  )
}
