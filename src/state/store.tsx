import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppState, ChatAction, Page, Scenario, Task } from '../data/types'
import { buildScenario } from '../data/seed'
import { demoHistory } from '../data/demoHistory'
import { createSync, dropConflictCopy, dropLocalCopy, readConflictCopy, type Boot, type ConflictCopy, type Storage } from '../lib/sync'
import { currentIdentity, currentUser, forgetLocalProfile, isLocalProfile, logout, storageKey, type User } from '../lib/account'
import { initialState } from '../data/seed'
import { useCoach, type CoachApi } from '../coach/useCoach'
import { useRound, type RoundApi } from '../coach/useRound'
import { DIRECTORY_KEY, readDirectory, wipePrefix } from '../coach/profiles'
import type { Identity } from '../coach/types'
import { aiHelp, draftFor, organize, type OrganizeResult } from '../lib/mockAI'
import { dayOf, daysFromToday, fromIso, todayKey } from '../lib/dates'
import { firstStepOf, planLabel } from '../lib/plan'
import { focusPrimary } from '../lib/hooks'
import { bindActivityPageHide, flushActivityNow, forgetActivityQueue, record, replaceDemoHistory, resumeOutbox, stamp, track } from '../lib/activity'
import { activitiesFor } from './activityRules'
import { artifactById, inboxItems, reducer, taskById, uid, withFocusSteps, type Action, type WorkVia } from './reducer'
import { askNotifyPermission, systemNotify, useReminders, type RemindersApi } from './useReminders'
import { useCoachAi, type CoachAiApi } from '../coach/useCoachAi'

// 选择器、reducer 都在 reducer.ts（纯函数，可以在 Node 里测），这里接着导出，页面照旧从 store 引
export * from './reducer'

const now = () => new Date().toISOString()

function readLS(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function writeLS(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

/**
 * 距离这个账号上次打开过了几天。第一次用到时算一次并记下（登录之后才知道是哪个账号，所以不能在模块加载时算）；
 * 之后一直返回同一个数，开发模式下组件重复渲染也不会算错
 */
let visitGap: number | null = null
export function visitGapDays() {
  if (visitGap !== null) return visitGap
  const key = storageKey('last-visit')
  const prev = readLS(key)
  const today = todayKey()
  writeLS(key, today)
  visitGap = prev ? Math.max(0, Math.round((fromIso(today).getTime() - fromIso(prev).getTime()) / 86400000)) : 0
  return visitGap
}


/* ---------------- Context：数据 + 界面状态 ---------------- */

export type DrawerTarget = { type: 'task'; id: string; editSteps?: boolean } | { type: 'artifact'; id: string; cursor?: number }

interface Toast {
  id: number
  text: string
  undo?: () => void
}

type RestDecision = 'stop' | 'continue' | null

const STEP_LABELS: Record<string, string[]> = {
  project: ['读取示例材料', '整理与岗位相关的经历', '生成草稿'],
  skills: ['读取当前技能栏', '对照岗位要求排序', '生成草稿'],
  intro: ['读取已有材料', '组织三段结构', '生成草稿'],
}
export const stepsFor = (t?: Task) => {
  if (t?.aiKind && STEP_LABELS[t.aiKind]) return STEP_LABELS[t.aiKind]
  const help = t ? aiHelp(t) : null
  if (help === 'message') return ['读取事项', '想好要说的话', '写出消息草稿']
  if (help === 'judge') return ['读取岗位信息', '对照你的材料', '写出判断']
  return ['读取事项', '拆成可执行的小步', '生成草稿']
}

/** 撤销时不需要清掉快照的动作（只是对话、界面提示，或只记一下“开始做了”） */
const UNDO_SAFE = new Set<Action['type']>(['chat', 'dismiss_completed', 'feedback', 'start_work'])

interface AppContextValue {
  state: AppState
  dispatch: (a: Action) => void
  page: Page
  go: (p: Page) => void
  drawer: DrawerTarget | null
  /** 打开事项详情；editSteps 为 true 时直接进入“改步骤” */
  openTask: (id: string, opts?: { editSteps?: boolean }) => void
  openArtifact: (id: string, cursor?: number) => void
  closeDrawer: () => void
  assistantOpen: boolean
  setAssistantOpen: (v: boolean) => void
  wide: boolean
  processing: { taskId: string; step: number } | null
  runAI: (taskId: string) => void
  organizingAll: boolean
  runOrganize: () => void
  /** home 是首页；self 是原版“我来做”（不计时）；round 是本轮面板（五种起步方式、五分钟观察，P2） */
  nowView: NowView
  setNowView: (v: NowView) => void
  focusMode: boolean
  setFocusMode: (v: boolean) => void
  stuckFor: string | null
  setStuckFor: (id: string | null) => void
  /** 正在为哪件事“约个时间”（首页卡片里展开时间选项） */
  planFor: string | null
  setPlanFor: (id: string | null) => void
  /** 约定开始时间：记到进展，可撤销。从助手里约时不移动焦点（refocus: false） */
  bookPlan: (taskId: string, at: Date, opts?: { refocus?: boolean }) => boolean
  /** 不按约定来了：start 是现在就做，cancel 是撤回约定 */
  cancelPlan: (taskId: string, reason: 'start' | 'cancel') => void
  /** 到点提醒（P5，E01、E04、E05）：每件事的约定各自提醒，同一版约定最多一次 */
  reminders: RemindersApi
  /** 陪跑里的 AI 建议（P5，F06–F10）：模型服务状态、本人的发送许可、正在等的请求 */
  coachAi: CoachAiApi
  /** 新手引导卡片：first 是第一次打开时自动出现在首页 */
  onboarding: false | 'first'
  setOnboarding: (v: false | 'first') => void
  /** 新手导览：压暗背景、照亮按钮、小手指着点哪里（lib/tour.ts） */
  startTour: () => void
  toast: Toast | null
  showToast: (text: string, undo?: () => void) => void
  hideToast: () => void
  /** 只给读屏软件听的提示（例如“完成了：……”） */
  announcement: string
  announce: (text: string) => void
  say: (text: string, action?: ChatAction) => void
  loadScenario: (s: Scenario) => void
  resetDemo: () => void
  /** 完成类操作：派发后保留一份快照，横幅里可以“撤销” */
  completeWithUndo: (a: Action, taskId: string) => void
  canUndo: (taskId: string) => boolean
  undoComplete: () => void
  restDecision: RestDecision
  decideRest: (d: RestDecision) => void
  registerBack: (fn: () => void) => () => void
  /** 数据存在哪：db 是 PostgreSQL；local 是这次没连上数据库，只存在本机；device 是本机档案（不登录） */
  storage: Storage
  /** 现在登录的账号（本机档案时是一个 local: true 的占位，名字是档案名） */
  user: User
  /** 现在的身份：账号、演示账号或本机档案 */
  identity: Identity
  /** 先把没存的改动存进去，再退出登录（本机档案是离开档案），回到登录页 */
  signOut: () => Promise<void>
  /** 陪跑记录（每一轮的事件、分类、同步设置） */
  coach: CoachApi
  /** 冲突时另存下来的那份数据（没有就是 null） */
  conflictCopy: ConflictCopy | null
  /** 用冲突副本换掉现在的数据（会照常存进去） */
  restoreConflictCopy: () => void
  discardConflictCopy: () => void
  /**
   * 清空当前档案（L13）。local：这台设备上的；account：账号里的任务和同步过的陪跑记录（只有账号）。
   * 本机档案只有 local。完成后页面重新加载
   */
  clearProfile: (scope: { local: boolean; account: boolean }) => Promise<void>
  /** “我已经动手了”：给这件事正在进行的这一轮记一条自报 */
  reportStarted: (taskId: string) => boolean
  /** 本轮面板、稍后做队列、随手写草稿（只在这台设备上，P2） */
  round: RoundApi
}

export type NowView = 'home' | 'self' | 'round'
const NOW_VIEWS: NowView[] = ['self', 'round']

const Ctx = createContext<AppContextValue | null>(null)

const pageFromHash = (): Page => {
  const h = location.hash.replace('#', '')
  return (['now', 'plan', 'inbox', 'progress', 'done', 'all', 'ai', 'data', 'lab'] as Page[]).includes(h as Page) ? (h as Page) : 'now'
}

// 本机存储的键都带账号（lib/account.ts）：登录之后才知道，所以写成函数，用到时再取
const viewKey = () => storageKey('view')
const onboardKey = () => storageKey('onboarded')
let reloadCleaned = false
/** “今天到这里”的有效期：到第二天早上 5 点为止（和行为记录的“属于哪一天”同一个规则） */
const restKey = () => storageKey(`rest-${dayOf()}`)

/** 这次打开页面记过“打开了”没有：开发模式下 StrictMode 会把 effect 跑两遍，只记一次 */
let openedLogged = false

export function AppProvider({ boot, children }: { boot: Boot; children: ReactNode }) {
  const [state, setState] = useState(() => withFocusSteps(boot.state))
  const [page, setPage] = useState<Page>(pageFromHash)
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null)
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1280px)').matches)
  const [assistantOpen, setAssistantOpenRaw] = useState<boolean>(() => {
    // 窄屏上助手是浮层，进入时默认收起
    if (window.innerWidth < 1280) return false
    const v = readLS(storageKey('assistant'))
    if (v !== null) return v === '1'
    return window.innerWidth >= 1360
  })
  const [processing, setProcessing] = useState<{ taskId: string; step: number } | null>(null)
  const [organizingAll, setOrganizingAll] = useState(false)
  const [nowView, setNowViewRaw] = useState<NowView>(() => {
    const v = readLS(viewKey())
    return NOW_VIEWS.includes(v as NowView) ? (v as NowView) : 'home'
  })
  const [focusMode, setFocusMode] = useState(false)
  const [stuckFor, setStuckForRaw] = useState<string | null>(null)
  const [planFor, setPlanFor] = useState<string | null>(null)
  const [onboarding, setOnboardingRaw] = useState<false | 'first'>(() => (readLS(onboardKey()) === '1' ? false : 'first'))
  const [toast, setToast] = useState<Toast | null>(null)
  const [restDecision, setRestDecision] = useState<RestDecision>(() => readLS(restKey()) as RestDecision)
  const timers = useRef<number[]>([])
  /** 最新的状态：派发时同步更新（不等 React 重新渲染），连着派发几个操作时，后一个基于前一个的结果 */
  const stateRef = useRef(state)
  const undoRef = useRef<{ snap: AppState; taskId: string } | null>(null)

  /* -------- 陪跑记录（coach/）：每一轮单独记，默认只在这台设备上 -------- */
  const coach = useCoach({
    onWriteFail: () => setToast({ id: Date.now(), text: '这台设备的存储空间不够，刚才的陪跑记录没存上。清理一下浏览器空间后会自动补存' }),
  })
  const coachRef = useRef(coach)
  coachRef.current = coach
  const coachAi = useCoachAi({
    scope: coach.identity.scope,
    off: !!coach.settings.aiOff,
    setOff: (off) => coachRef.current.setSettings({ aiOff: off }),
  })
  /** 已经提示过“另一个窗口正在陪跑”的事：同一件事只提示一次 */
  const blockedShown = useRef(new Set<string>())
  const roundRef = useRef<RoundApi | null>(null)

  /**
   * 执行一个操作：算出新状态，同时按“操作前 → 操作后”记下行为记录（state/activityRules.ts）。
   * 自己算新状态、而不是交给 useReducer：这样 reducer 只跑一次（StrictMode 下 useReducer 会跑两遍，
   * 两遍生成的 id、时间不一样），记下的行为和真正存下的状态对得上
   */
  const rawDispatch = useCallback((a: Action) => {
    const prev = stateRef.current
    const next = reducer(prev, a)
    stateRef.current = next
    if (next !== prev) setState(next)
    const list = activitiesFor(prev, a, next)
    if (list.length) record(list.map((x) => stamp(x)))
    const blocked = coachRef.current.onAction(prev, a, next)
    roundRef.current?.onAction(prev, a, next)
    if (blocked && !blockedShown.current.has(blocked)) {
      blockedShown.current.add(blocked)
      setToast({ id: Date.now(), text: '这件事正在另一个窗口里进行，这里的操作照常保存，但不另算一轮陪跑' })
    }
  }, [])

  useEffect(() => {
    const m = window.matchMedia('(min-width: 1280px)')
    const h = () => setWide(m.matches)
    m.addEventListener('change', h)
    return () => m.removeEventListener('change', h)
  }, [])

  /** 任何会改数据的操作都会让“撤销完成”失效，避免撤销时连带丢掉之后的改动 */
  const dispatch = useCallback((a: Action) => {
    if (undoRef.current && !UNDO_SAFE.has(a.type)) undoRef.current = null
    rawDispatch(a)
  }, [])

  /** 开始做某件事（AI 帮做、我来做、卡住了）时，为它约的时间就用不上了（不管到没到点）；同时记下“开始了” */
  const startNow = useCallback(
    (taskId: string | null | undefined, via: WorkVia) => {
      const t = taskById(stateRef.current, taskId)
      if (!t) return
      if (t.planAt) dispatch({ type: 'set_plan', taskId: t.id, reason: 'start' })
      dispatch({ type: 'start_work', taskId: t.id, via })
    },
    [dispatch],
  )

  const setNowView = useCallback(
    (v: NowView) => {
      if (v === 'self') startNow(stateRef.current.focusTaskId, 'self')
      setNowViewRaw(v)
      writeLS(viewKey(), v === 'home' ? null : v)
    },
    [startNow],
  )

  /* -------- 本轮面板（coach/useRound.ts）：只在这台设备上，刷新、换窗口都能接着做 -------- */
  const round = useRound({
    recorder: coach.recorder,
    getState: () => stateRef.current,
    dispatch,
    startNow: (taskId) => startNow(taskId, 'round'),
    setNowView,
    // 默认方式是自适应、但已经关掉了（没看说明或者本人关了）：退回“给我一步”
    defaultMode: () => {
      const st = coachRef.current.settings
      const m = st.mode ?? 'direct'
      return m === 'auto' && !st.autoOk ? 'direct' : m
    },
    autoSettings: () => {
      const st = coachRef.current.settings
      return { cap: st.cap ?? 5, explore: !!st.explore, classifier: st.classifier, policy: st.policy ?? 'main', cohort: coachRef.current.cohort }
    },
    toast: (text) => setToast({ id: Date.now(), text }),
  })
  roundRef.current = round

  const setStuckFor = useCallback(
    (id: string | null) => {
      if (id) {
        startNow(id, 'stuck')
        setPlanFor(null)
      }
      setStuckForRaw(id)
    },
    [startNow],
  )

  const setOnboarding = useCallback((v: false | 'first') => {
    setOnboardingRaw(v)
    writeLS(onboardKey(), v ? null : '1')
  }, [])

  /* -------- 浏览器返回键：先关掉浮层，再在页面之间后退 -------- */

  const backStack = useRef<(() => void)[]>([])
  const [overlayCount, setOverlayCount] = useState(0)
  const overlayEntry = useRef(false)
  const ignorePop = useRef(false)

  const registerBack = useCallback((fn: () => void) => {
    backStack.current.push(fn)
    setOverlayCount((c) => c + 1)
    return () => {
      const i = backStack.current.lastIndexOf(fn)
      if (i >= 0) backStack.current.splice(i, 1)
      setOverlayCount((c) => c - 1)
    }
  }, [])

  useEffect(() => {
    // 刷新时可能停在一个“浮层”历史记录上：退回上一条（同一页），避免返回键空按一次
    if (history.state?.nsOverlay && !reloadCleaned) {
      reloadCleaned = true
      ignorePop.current = true
      history.back()
    }
  }, [])

  useEffect(() => {
    const open = overlayCount > 0
    if (open && !overlayEntry.current) {
      history.pushState({ nsOverlay: true }, '')
      overlayEntry.current = true
    } else if (!open && overlayEntry.current) {
      overlayEntry.current = false
      if (history.state?.nsOverlay) {
        ignorePop.current = true
        history.back()
      }
    }
  }, [overlayCount])

  useEffect(() => {
    const onPop = () => {
      if (ignorePop.current) {
        ignorePop.current = false
        return
      }
      if (backStack.current.length) {
        overlayEntry.current = false
        backStack.current[backStack.current.length - 1]()
        return
      }
      setPage(pageFromHash())
      setNowViewRaw('home')
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const go = useCallback((p: Page) => {
    setPage(p)
    if (history.state?.nsOverlay) {
      overlayEntry.current = false
      if (location.hash === `#${p}` || (!location.hash && p === 'now')) {
        // 跳到的就是当前页：把浮层那条记录退掉
        ignorePop.current = true
        history.back()
      } else {
        // 跳到别的页：用新页替换浮层那条记录
        history.replaceState(null, '', `#${p}`)
      }
    } else if (location.hash !== `#${p}`) {
      history.pushState(null, '', `#${p}`)
    }
    setNowViewRaw('home')
    writeLS(viewKey(), null)
    window.scrollTo({ top: 0 })
  }, [])

  const setAssistantOpen = useCallback((v: boolean) => {
    setAssistantOpenRaw(v)
    writeLS(storageKey('assistant'), v ? '1' : '0')
  }, [])

  const say = useCallback((text: string, action?: ChatAction) => {
    rawDispatch({ type: 'chat', messages: [{ id: uid('m'), role: 'assistant', text, at: now(), action }] })
  }, [])

  const showToast = useCallback((text: string, undo?: () => void) => {
    setToast({ id: Date.now(), text, undo })
  }, [])
  const hideToast = useCallback(() => setToast(null), [])

  /* -------- 到点提醒（P5）：页面里提示；页面在后台、取得了通知权限时另发系统通知 -------- */
  const reminders = useReminders({
    getTasks: () => stateRef.current.tasks,
    session: round.session,
    focusMode,
    restStop: restDecision === 'stop',
    onTell: (list, channels) => {
      const first = list[0]
      setToast({ id: Date.now(), text: `约好的时间到了：${first.title}${list.length > 1 ? `，另外还有 ${list.length - 1} 件` : ''}。在首页可以开始` })
      if (channels.includes('system')) systemNotify(list)
    },
  })

  /* -------- 存数据：本机副本 + PostgreSQL（见 lib/sync.ts） -------- */

  /** 最近一份已经和数据库一致的状态：是它就不用再存 */
  const syncedRef = useRef<AppState>(boot.state)
  const syncRef = useRef<ReturnType<typeof createSync> | null>(null)
  const [conflictCopy, setConflictCopy] = useState<ConflictCopy | null>(() => readConflictCopy())
  syncRef.current ??= createSync(boot, {
    onConflict: (latest, copied) => {
      syncedRef.current = latest
      dispatch({ type: 'load', state: latest })
      setConflictCopy(readConflictCopy())
      const where = boot.storage === 'device' ? '这个档案在别的窗口里改过，已换成那边的最新版本' : '这份数据在别的窗口里改过，已换成数据库里的最新版本'
      showToast(copied ? `${where}。这里没存上的改动另存了一份，可以在“档案与数据”里找回` : where)
    },
    onDeviceFail: () => showToast('这台设备的存储空间不够，刚才的改动没存上。清理一下浏览器空间再试'),
    onFail: () => showToast('暂时没存进数据库，改动先留在本机，会自动重试'),
    onRecover: () => showToast('数据库连上了，改动都已存好'),
    onAuthLost: () => {
      // 改动已经在本机副本里记着“没存进去”，重新登录同一个账号后会补存
      showToast('登录已过期，请重新登录。刚才的改动留在本机，登录后会补存')
      window.setTimeout(() => location.reload(), 2500)
    },
  })

  useEffect(() => {
    if (state === syncedRef.current) return
    syncedRef.current = state
    syncRef.current!.save(state)
  }, [state])

  useEffect(() => {
    const sync = syncRef.current!
    const unbind = sync.bindPageHide()
    return () => {
      unbind()
      sync.dispose()
    }
  }, [])

  useEffect(() => {
    if (boot.storage === 'local') showToast('没连上数据库，这次的改动先存在本机')
    else if (boot.conflictCopied) showToast('上次在这台设备上没存进去的改动和数据库里的版本冲突了，已用数据库的版本，本机那份另存在“档案与数据”里')
  }, [boot.storage, boot.conflictCopied, showToast])

  // 本机档案：别的窗口存了新版本就换成它（各窗口不互相覆盖）；别的窗口清空了这个档案就重新加载
  useEffect(() => {
    if (boot.storage !== 'device') return
    const stateKey = storageKey()
    const epochKey = storageKey('coach-epoch')
    const onStorage = (e: StorageEvent) => {
      if (e.key === epochKey || (e.key === stateKey && e.newValue === null)) {
        location.reload()
        return
      }
      // P7：另一个窗口把这个档案覆盖成了备份（或退回了旧副本）：目录里已经没有这个编号，重新打开现在的档案
      if (e.key === DIRECTORY_KEY && !readDirectory(localStorage).people.some((p) => p.id === currentIdentity().profile)) {
        location.reload()
        return
      }
      if (e.key !== stateKey) return
      const latest = syncRef.current!.adoptExternal()
      if (!latest) return
      syncedRef.current = latest
      rawDispatch({ type: 'load', state: latest })
      showToast('这个档案在别的窗口里改过，已换成最新的')
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [boot.storage, rawDispatch, showToast])

  /* -------- 行为记录（lib/activity.ts）：上次没发出去的先补发；记一次“打开了” -------- */
  useEffect(() => {
    resumeOutbox()
    if (!openedLogged) {
      openedLogged = true
      const s = stateRef.current
      track({ type: 'app_opened', data: { gapDays: visitGapDays(), storage: boot.storage, energy: s.energy, focusTaskId: s.focusTaskId ?? undefined } })
    }
    return bindActivityPageHide()
  }, [boot.storage])
  const [announcement, setAnnouncement] = useState('')
  const announce = useCallback((text: string) => {
    setAnnouncement('')
    window.setTimeout(() => setAnnouncement(text), 60)
  }, [])

  const completeWithUndo = useCallback(
    (a: Action, taskId: string) => {
      const snap = stateRef.current
      rawDispatch(a)
      undoRef.current = { snap, taskId }
      const t = taskById(snap, taskId)
      if (t) announce(`完成了：${t.title}。已记到进展，可以撤销。`)
      // 走完一次主流程，就不需要新手引导了
      setOnboarding(false)
    },
    [announce, setOnboarding],
  )

  const canUndo = useCallback((taskId: string) => undoRef.current?.taskId === taskId, [])

  const undoComplete = useCallback(() => {
    const u = undoRef.current
    if (!u) return
    undoRef.current = null
    setDrawer(null)
    rawDispatch({ type: 'load', state: { ...u.snap, justCompleted: null } })
    // 状态回到完成之前，但“完成过、又撤销了”这件事留在行为记录里；陪跑记录里也追加一条更正
    track({ type: 'undo', taskId: u.taskId, data: { what: 'complete' } })
    coachRef.current.recorder.undoComplete(u.taskId)
    showToast('已撤销，回到完成之前的状态')
  }, [showToast, rawDispatch])

  const decideRest = useCallback((d: RestDecision) => {
    setRestDecision(d)
    writeLS(restKey(), d)
    if (d) track({ type: 'rest_decision', taskId: stateRef.current.focusTaskId ?? undefined, data: { decision: d } })
  }, [])

  const bookPlan = useCallback(
    (taskId: string, at: Date, opts: { refocus?: boolean } = {}) => {
      const refocus = opts.refocus ?? true
      const cur = stateRef.current
      const task = taskById(cur, taskId)
      if (!task) return false
      const label = planLabel(at)
      // 选项是打开面板时算的，隔了很久才点，时间可能已经过了
      if (at.getTime() <= Date.now() + 60_000) {
        showToast('这个时间已经过了，换一个吧')
        return false
      }
      const prevAt = task.planAt && new Date(task.planAt).getTime() > Date.now() ? task.planAt : undefined
      setPlanFor(null)
      setStuckForRaw(null)
      if (prevAt && new Date(prevAt).getTime() === at.getTime()) {
        showToast(`时间没变，还是${label}`)
        if (refocus) focusPrimary()
        return true
      }
      const eventId = uid('e')
      dispatch({ type: 'set_plan', taskId, at: at.toISOString(), eventId })
      reminders.noteBooked(taskId, eventId, at.toISOString())
      askNotifyPermission(() => showToast('没有开启通知，到点时只在页面里提示'))
      showToast(`${prevAt ? '改到了' : '约好了'}：${label}`, () => {
        rawDispatch({ type: 'undo_plan', taskId, prevAt, eventId })
        showToast(prevAt ? '已撤销，恢复原来约的时间' : '已撤销，没有约时间')
        focusPrimary()
      })
      const where = cur.resume?.taskId === taskId ? cur.resume.where : undefined
      say(`好，${prevAt ? '改到' : '约在'}${label}。到时候先做这一步：${firstStepOf(task, where)}。页面开着时到点会提醒你；应用可能关着的话，加到日历更稳妥。`)
      if (refocus) focusPrimary()
      return true
    },
    [dispatch, showToast, say, reminders],
  )

  const cancelPlan = useCallback(
    (taskId: string, reason: 'start' | 'cancel') => {
      const task = taskById(stateRef.current, taskId)
      dispatch({ type: 'set_plan', taskId, reason })
      if (task?.planCal) showToast('约定取消了。日历里那条提醒需要你自己删掉')
      else if (reason === 'cancel') showToast('已取消约好的时间')
      focusPrimary()
    },
    [dispatch, showToast],
  )

  const runAI = useCallback(
    (taskId: string) => {
      if (processing) return
      const task = taskById(stateRef.current, taskId)
      if (!task) return
      // 只有示例里的主线成果支持“补完”；消息、判断这类草稿已经写好了，直接打开，不覆盖你改过的内容
      const existingDraft = artifactById(stateRef.current, task.artifactId)
      if (existingDraft?.status === 'draft' && !task.aiKind) {
        setDrawer({ type: 'artifact', id: existingDraft.id })
        say('草稿在这里，你改过的内容都在。')
        return
      }
      setStuckFor(null)
      setPlanFor(null)
      startNow(taskId, 'ai')
      if (stateRef.current.justCompleted) rawDispatch({ type: 'dismiss_completed' })
      setProcessing({ taskId, step: 0 })
      const t1 = window.setTimeout(() => setProcessing({ taskId, step: 1 }), 380)
      const t2 = window.setTimeout(() => setProcessing({ taskId, step: 2 }), 760)
      const t3 = window.setTimeout(() => {
        const cur = stateRef.current
        const t = taskById(cur, taskId)!
        const existing = artifactById(cur, t.artifactId)
        const reworking = existing?.status === 'draft'
        const draft = draftFor(t, reworking ? existing : undefined)
        const artifactId = existing?.id ?? uid('a')
        dispatch({ type: 'draft_ready', taskId, artifactId, draft })
        setProcessing(null)
        setDrawer({ type: 'artifact', id: artifactId })
        if (reworking) {
          showToast('按内置模板补完了草稿，你改过的部分都保留了', () => {
            rawDispatch({ type: 'load', state: cur })
            track({ type: 'undo', taskId, data: { what: 'rework', artifactId } })
            showToast('已撤销，草稿回到补完之前')
          })
        }
        say(
          reworking
            ? `“${t.title}”的草稿补完了，你改过的部分都保留了。采用之后才算完成。`
            : draft.use === 'step'
              ? `消息草稿写好了。改好后点“复制并用这版”，自己发出去，发完回来点“完成了”。`
              : draft.use === 'steps'
                ? `“${t.title}”拆好了几步，改好后点“用这几步”。`
                : `“${t.title}”的草稿准备好了。你可以直接改，采用之后才算完成。`,
        )
      }, 1150)
      timers.current.push(t1, t2, t3)
    },
    [processing, dispatch, say, showToast, setStuckFor, startNow],
  )

  const runOrganize = useCallback(() => {
    const items = inboxItems(stateRef.current).filter((t) => !t.suggestion)
    if (!items.length) {
      showToast('待整理里的事都已经有建议了')
      return
    }
    setOrganizingAll(true)
    dispatch({ type: 'organizing', ids: items.map((t) => t.id) })
    const timer = window.setTimeout(() => {
      const results: Record<string, OrganizeResult> = {}
      for (const t of items) results[t.id] = organize(t.title, t.due)
      dispatch({ type: 'organized', results })
      setOrganizingAll(false)
      const toPlan = Object.values(results).filter((r) => r.bucket === 'plan').length
      const dated = Object.values(results).filter((r) => r.due && daysFromToday(r.due) <= 7).length
      const rest = items.length - toPlan
      const parts = [
        toPlan ? `${toPlan} 件和找工作直接相关，建议加入规划` : '',
        dated ? `${dated} 件有近期期限，首页“有期限的事”里能看到` : '',
        rest ? `${toPlan ? '其余 ' : ''}${rest} 件建议放进维持安排、稍后考虑或归档` : '',
      ].filter(Boolean)
      showToast(`整理好了：${items.length} 件都有了建议，确认后才会移动`)
      say(`看完了 ${items.length} 件事：${parts.join('；')}。每条都附了理由，你确认后才会移动。`, {
        label: '查看整理结果',
        kind: 'page',
        target: 'inbox',
      })
    }, 950)
    timers.current.push(timer)
  }, [showToast, dispatch, say])

  const clearTransient = useCallback(() => {
    timers.current.forEach((t) => clearTimeout(t))
    timers.current = []
    undoRef.current = null
    setProcessing(null)
    setOrganizingAll(false)
    setDrawer(null)
    setStuckFor(null)
    setPlanFor(null)
    setFocusMode(false)
    setNowView('home')
    setRestDecision(null)
    writeLS(restKey(), null)
  }, [setNowView, setStuckFor])

  const user = currentUser()

  const loadScenario = useCallback(
    (s: Scenario) => {
      clearTransient()
      rawDispatch({ type: 'load', state: buildScenario(s) })
      // 演示账号的统计历史跟着演示数据一起换；演示的陪跑记录也清掉（反正不参与训练）
      if (user.isDemo) {
        void replaceDemoHistory(demoHistory(s))
        coachRef.current.clearLocal()
        roundRef.current?.clear()
      }
      go('now')
      const label = { normal: '普通启动', low: '低精力', resume: '中断后回来' }[s]
      showToast(`已切换到演示场景：${label}`)
    },
    [clearTransient, go, showToast, rawDispatch, user.isDemo],
  )

  const resetDemo = useCallback(() => {
    clearTransient()
    writeLS(storageKey(), null)
    // 恢复成第一次打开的样子，引导也回来
    setOnboarding('first')
    rawDispatch({ type: 'load', state: buildScenario('normal') })
    if (user.isDemo) {
      void replaceDemoHistory(demoHistory('normal'))
      coachRef.current.clearLocal()
      roundRef.current?.clear()
    }
    go('now')
    showToast('演示已重置为初始示例')
  }, [clearTransient, go, showToast, setOnboarding, rawDispatch, user.isDemo])

  /** 导览从“现在”页开始：只收起挡住页面的浮层，不动数据，也不取消正在进行的事（AI 生成、撤销、“今天到这里”） */
  const startTour = useCallback(() => {
    setDrawer(null)
    setStuckFor(null)
    setPlanFor(null)
    setFocusMode(false)
    setNowView('home')
    if (!wide) setAssistantOpen(false)
    setOnboarding(false)
    go('now')
    // driver.js 只有开始导览时才需要：按需加载，不占首屏的包
    void import('../lib/tour').then((m) => m.runTour(go))
  }, [setStuckFor, setNowView, wide, setAssistantOpen, setOnboarding, go])

  const signOut = useCallback(async () => {
    // 先结束这个页面里的陪跑轮次（按中断记），再离开：之后整页重新加载，还在路上的请求也一起丢掉
    coachRef.current.closePage()
    if (isLocalProfile()) {
      // 本机档案没有登录状态：只是不再默认打开它，数据留在这台设备上
      forgetLocalProfile()
      location.replace(location.pathname)
      return
    }
    await Promise.all([syncRef.current!.flushNow(), flushActivityNow(), coachRef.current.flushUpload()])
    dropLocalCopy()
    coachRef.current.dropIfSynced()
    await logout()
    // 整页重新加载：内存里这个账号的状态全部丢掉，回到登录页
    location.replace(location.pathname)
  }, [])

  const restoreConflictCopy = useCallback(() => {
    const c = readConflictCopy()
    if (!c) return
    clearTransient()
    // 当作一次普通的修改：照常存进去（基于数据库现在的版本），之前的版本不受影响地留在历史里
    rawDispatch({ type: 'load', state: c.state })
    dropConflictCopy()
    setConflictCopy(null)
    showToast('已换成冲突时另存的那份')
  }, [clearTransient, rawDispatch, showToast])

  const discardConflictCopy = useCallback(() => {
    dropConflictCopy()
    setConflictCopy(null)
    showToast('另存的那份已丢掉')
  }, [showToast])

  const clearProfile = useCallback(
    async (scope: { local: boolean; account: boolean }) => {
      const id = currentIdentity()
      const c = coachRef.current
      if (id.scope === 'demo') {
        resetDemo()
        return
      }
      if (scope.account && id.scope === 'account') {
        // 先删账号里的陪跑记录，再把任务换成空白（照常带版本号存进去）。行为记录（activity）只增不减，留作核对
        await c.clearRemote()
        clearTransient()
        const blank = initialState(false)
        rawDispatch({ type: 'load', state: blank })
        // 直接交给同步存进去，不等页面重新渲染（之后马上要重新加载页面）
        syncedRef.current = blank
        syncRef.current!.save(blank)
        await syncRef.current!.flushNow()
      }
      if (scope.local) {
        c.closePage()
        if (id.scope === 'local') {
          // 本机档案：这个档案的全部本机存储（任务、草稿、陪跑记录、设置、行为记录），名字留着
          wipePrefix(localStorage, storageKey())
        } else {
          // 账号：这台设备上这个账号的陪跑记录、本轮草稿和稍后做、冲突副本（任务数据在服务器上，不在这里删）
          dropConflictCopy()
          localStorage.removeItem(storageKey('coach-settings'))
          // P6：群体包、档案码、研究记录也只在这台设备上，一起清掉
          for (const k of ['cohort', 'cohort-donor', 'research']) localStorage.removeItem(storageKey(k))
        }
        c.clearLocal()
        roundRef.current?.clear()
        forgetActivityQueue()
      }
      location.replace(location.pathname)
    },
    [clearTransient, rawDispatch, resetDemo],
  )

  const reportStarted = useCallback((taskId: string) => coachRef.current.report(taskId), [])

  const value = useMemo<AppContextValue>(
    () => ({
      state,
      dispatch,
      page,
      go,
      drawer,
      openTask: (id, opts) => setDrawer({ type: 'task', id, editSteps: opts?.editSteps }),
      openArtifact: (id, cursor) => setDrawer({ type: 'artifact', id, cursor }),
      closeDrawer: () => setDrawer(null),
      assistantOpen,
      setAssistantOpen,
      wide,
      processing,
      runAI,
      organizingAll,
      runOrganize,
      nowView,
      setNowView,
      focusMode,
      setFocusMode,
      stuckFor,
      setStuckFor,
      planFor,
      setPlanFor,
      bookPlan,
      cancelPlan,
      reminders,
      coachAi,
      onboarding,
      setOnboarding,
      startTour,
      toast,
      showToast,
      hideToast,
      announcement,
      announce,
      say,
      loadScenario,
      resetDemo,
      completeWithUndo,
      canUndo,
      undoComplete,
      restDecision,
      decideRest,
      registerBack,
      storage: boot.storage,
      user,
      identity: coach.identity,
      signOut,
      coach,
      conflictCopy,
      restoreConflictCopy,
      discardConflictCopy,
      clearProfile,
      reportStarted,
      round,
    }),
    [state, dispatch, page, go, drawer, assistantOpen, setAssistantOpen, wide, processing, runAI, organizingAll, runOrganize, nowView, setNowView, focusMode, stuckFor, setStuckFor, planFor, bookPlan, cancelPlan, reminders, coachAi, onboarding, setOnboarding, startTour, toast, showToast, hideToast, announcement, announce, say, loadScenario, resetDemo, completeWithUndo, canUndo, undoComplete, restDecision, decideRest, registerBack, boot.storage, user, signOut, coach, conflictCopy, restoreConflictCopy, discardConflictCopy, clearProfile, reportStarted, round],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApp() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp must be used inside AppProvider')
  return v
}

/** 浮层打开时登记一个“返回键处理”：手机上按返回，先关掉这个浮层 */
export function useBackHandler(open: boolean, onBack: () => void) {
  const { registerBack } = useApp()
  const ref = useRef(onBack)
  ref.current = onBack
  useEffect(() => {
    if (!open) return
    return registerBack(() => ref.current())
  }, [open, registerBack])
}
