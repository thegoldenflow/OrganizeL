import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BatteryLow,
  BatteryMedium,
  Bot,
  Check,
  ChevronDown,
  CircleHelp,
  Database,
  Footprints,
  HardDrive,
  Inbox,
  ListTodo,
  LogOut,
  MessageCircle,
  Palette,
  PanelRightClose,
  RotateCcw,
  Route,
  Sprout,
  Trophy,
  UserRound,
  X,
} from 'lucide-react'
import type { Page, Scenario } from '../data/types'
import { inboxItems, useApp } from '../state/store'
import { todayLabel } from '../lib/dates'
import { useMenu } from '../lib/hooks'
import { THEMES, setTheme, useTheme } from '../lib/theme'
import { cx, menuItem, menuPanel } from './ui'
import { rememberLocalProfile } from '../lib/account'
import { readDirectory } from '../coach/profiles'

export const NAV: { id: Page; label: string; icon: ReactNode; iconSm: ReactNode }[] = [
  { id: 'now', label: '现在', icon: <Footprints size={18} aria-hidden />, iconSm: <Footprints size={22} aria-hidden /> },
  { id: 'plan', label: '规划', icon: <Route size={18} aria-hidden />, iconSm: <Route size={22} aria-hidden /> },
  { id: 'inbox', label: '待整理', icon: <Inbox size={18} aria-hidden />, iconSm: <Inbox size={22} aria-hidden /> },
  { id: 'progress', label: '进展', icon: <Sprout size={18} aria-hidden />, iconSm: <Sprout size={22} aria-hidden /> },
  { id: 'done', label: '做到了', icon: <Trophy size={18} aria-hidden />, iconSm: <Trophy size={22} aria-hidden /> },
]

export const PAGE_TITLE: Record<Page, string> = { now: '现在', plan: '规划', inbox: '待整理', progress: '进展', done: '做到了', all: '全部事项', ai: 'AI 模型', data: '档案与数据', lab: '研究与实验' }

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      {/* 标志跟着配色走：绿色那套是绿，蓝色那套是蓝 */}
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden className="shrink-0">
        <rect width="32" height="32" rx="9" className="fill-accent" />
        <path d="M10 21.5 16 10.5l6 11" fill="none" className="stroke-canvas" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="16" cy="22" r="2" className="fill-canvas" />
      </svg>
      {/* 手机顶栏（compact）要放精力、菜单、配色三个按钮：窄屏上只留图标，字给读屏软件 */}
      <div className={cx('leading-tight', compact ? 'max-[419px]:sr-only' : 'max-[359px]:sr-only')}>
        <div className="text-[15px] font-semibold tracking-tight text-ink">NextStep</div>
        {!compact && <div className="text-[12px] text-muted">下一步 · 生活整理助手</div>}
      </div>
    </div>
  )
}

/** 键盘用户：第一下 Tab 就能跳过导航，直达主要内容 */
export function SkipLink() {
  return (
    <button
      type="button"
      onClick={() => document.getElementById('main')?.focus()}
      className="sr-only-focusable fixed left-3 top-3 z-[95] rounded-lg bg-ink px-3 py-2 text-[13px] font-medium text-canvas"
    >
      跳到主要内容
    </button>
  )
}

/** 数据存在哪：侧栏底部、菜单里都用这一句 */
function storageLine(storage: string) {
  if (storage === 'device') return '只存在这台设备上（本机档案）'
  return storage === 'db' ? '数据存在 PostgreSQL' : '没连上数据库，这次只存在本机'
}

export function Sidebar() {
  const { page, go, state, storage, user } = useApp()
  const inboxCount = inboxItems(state).length
  const openCount = state.tasks.filter((t) => t.status !== 'done').length
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] flex-col border-r border-line bg-canvas px-4 py-5 lg:flex">
      <div className="px-2">
        <Logo />
      </div>
      <nav className="mt-8 flex flex-col gap-1" aria-label="主导航">
        {NAV.map((n) => {
          const active = page === n.id
          return (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              aria-current={active ? 'page' : undefined}
              aria-label={n.id === 'inbox' && inboxCount ? `${n.label}，${inboxCount} 件` : undefined}
              className={cx(
                'group flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors',
                active ? 'bg-surface font-semibold text-ink shadow-[var(--shadow-card)] ring-1 ring-line' : 'text-ink-2 hover:bg-sunken hover:text-ink',
              )}
            >
              <span className={cx(active ? 'text-accent' : 'text-muted group-hover:text-ink-2')}>{n.icon}</span>
              <span className="flex-1 text-left">{n.label}</span>
              {n.id === 'inbox' && inboxCount > 0 && (
                <span className="min-w-5 rounded-full bg-sunken px-1.5 text-center text-[12px] font-medium tabular-nums text-ink-2">{inboxCount}</span>
              )}
            </button>
          )
        })}
        {/* 次要入口：想找一件事、看看一共有哪些时才用，不和上面五页抢注意力 */}
        <div aria-hidden className="mx-3 my-2 h-px bg-line" />
        <button
          onClick={() => go('all')}
          aria-current={page === 'all' ? 'page' : undefined}
          className={cx(
            'group flex h-9 items-center gap-3 rounded-xl px-3 text-[13px] transition-colors',
            page === 'all' ? 'bg-surface font-semibold text-ink shadow-[var(--shadow-card)] ring-1 ring-line' : 'text-muted hover:bg-sunken hover:text-ink',
          )}
        >
          <ListTodo size={16} aria-hidden className={page === 'all' ? 'text-accent' : undefined} />
          <span className="flex-1 text-left">全部事项</span>
          <span className="text-[12px] tabular-nums">{openCount}</span>
        </button>
        {/* 演示账号免密就能进，服务器不让它用 AI 连接，入口也不显示；本机档案不连服务器，也没有 */}
        {!user.isDemo && !user.local && (
          <button
            onClick={() => go('ai')}
            aria-current={page === 'ai' ? 'page' : undefined}
            className={cx(
              'group flex h-9 items-center gap-3 rounded-xl px-3 text-[13px] transition-colors',
              page === 'ai' ? 'bg-surface font-semibold text-ink shadow-[var(--shadow-card)] ring-1 ring-line' : 'text-muted hover:bg-sunken hover:text-ink',
            )}
          >
            <Bot size={16} aria-hidden className={page === 'ai' ? 'text-accent' : undefined} />
            <span className="flex-1 text-left">AI 模型</span>
          </button>
        )}
        <button
          onClick={() => go('data')}
          aria-current={page === 'data' ? 'page' : undefined}
          className={cx(
            'group flex h-9 items-center gap-3 rounded-xl px-3 text-[13px] transition-colors',
            page === 'data' ? 'bg-surface font-semibold text-ink shadow-[var(--shadow-card)] ring-1 ring-line' : 'text-muted hover:bg-sunken hover:text-ink',
          )}
        >
          <Database size={16} aria-hidden className={page === 'data' ? 'text-accent' : undefined} />
          <span className="flex-1 text-left">档案与数据</span>
        </button>
      </nav>

      <p className="mt-auto px-2 text-[12px] leading-relaxed text-muted">
        {user.isDemo ? '演示账号 · 虚构示例' : <span className="break-all">{user.local ? '本机档案' : '账号'}：{user.username}</span>}
        <br />
        {storageLine(storage)}
      </p>
    </aside>
  )
}

/** 配色的三个选项。点了菜单不关：整页马上换色，可以来回点着比一比 */
function ThemeOptions() {
  const theme = useTheme()
  return (
    <div role="group" aria-label="配色">
      <div className="px-3 pb-1 pt-1.5 text-[12px] font-medium text-muted">配色</div>
      {THEMES.map((t) => {
        const active = theme === t.id
        return (
          <button key={t.id} role="menuitemradio" aria-checked={active} onClick={() => setTheme(t.id)} className={cx(menuItem, 'items-center')}>
            <span className={cx('flex h-4 w-4 shrink-0 items-center justify-center', active ? 'text-accent' : 'text-transparent')}>
              <Check size={15} strokeWidth={2.5} aria-hidden />
            </span>
            {/* 色块：主按钮的颜色 + 页面底色 */}
            <span aria-hidden className="flex shrink-0 -space-x-1">
              <span className="h-4 w-4 rounded-full ring-1 ring-line-strong" style={{ background: t.swatch[1] }} />
              <span className="h-4 w-4 rounded-full ring-1 ring-line-strong" style={{ background: t.swatch[0] }} />
            </span>
            <span className="font-medium text-ink">{t.label}</span>
            <span className="ml-auto text-[12px] text-muted">{t.hint}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * 右上角的配色按钮：绿色 / 蓝色 / 深色，像白天 / 夜晚模式那样随手就能换（lib/theme.ts）。
 * 只是一个图标，不占首页的位置；点开是三个选项
 */
function ThemeMenu({ align = 'right' }: { align?: 'right' }) {
  const theme = useTheme()
  const m = useMenu()
  const label = THEMES.find((t) => t.id === theme)!.label
  return (
    <div className={cx('relative', m.open && 'z-40')} ref={m.rootRef}>
      <button
        {...m.triggerProps}
        aria-label={`配色：${label}，点开可以切换`}
        title="配色"
        className={cx(
          'inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors touch:h-11 touch:w-11',
          m.open ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
        )}
      >
        <Palette size={18} aria-hidden />
      </button>
      {m.open && (
        <div
          {...m.listProps}
          aria-label="配色"
          className={cx(menuPanel, 'top-[calc(100%+6px)] w-[min(260px,calc(100vw-24px))]', align === 'right' && 'right-0 origin-top-right')}
        >
          <ThemeOptions />
        </div>
      )}
    </div>
  )
}

const SCENARIOS: { id: Scenario; label: string; hint: string }[] = [
  { id: 'normal', label: '普通启动', hint: '让 AI 先写草稿 → 编辑 → 采用' },
  { id: 'low', label: '低精力／卡住', hint: '精力偏低，卡住后把行动缩小' },
  { id: 'resume', label: '中断后回来', hint: '接上次没改完的草稿' },
]

/** 顶部低调标识“演示数据”，同时也是切换演示场景的菜单 */
function DemoMenu() {
  const { state, loadScenario, resetDemo, startTour, storage, signOut, go } = useApp()
  const m = useMenu()
  const [leaving, setLeaving] = useState(false)
  return (
    <div className={cx('relative', m.open && 'z-40')} ref={m.rootRef}>
      <button
        {...m.triggerProps}
        data-tour="demo-menu"
        title="界面中的岗位、事项和对话均为虚构示例。点开可切换演示场景"
        className={cx(
          'inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-dashed px-2.5 text-[12px] font-medium transition-colors touch:h-11',
          m.open ? 'border-ink-2/40 bg-sunken text-ink' : 'border-line-strong text-muted hover:border-ink-2/40 hover:text-ink',
        )}
      >
        演示数据
        <ChevronDown size={14} aria-hidden className={cx('transition-transform', m.open && 'rotate-180')} />
      </button>
      {m.open && (
        <div {...m.listProps} aria-label="演示场景" className={cx(menuPanel, 'right-0 top-[calc(100%+6px)] w-[min(300px,calc(100vw-24px))] origin-top-right')}>
          <div className="px-3 pb-1.5 pt-2 text-[12px] font-medium text-muted">界面里都是虚构示例 · 切换演示场景</div>
          <div className="px-3 pb-1.5 text-[12px] text-muted">
            {storageLine(storage)}
          </div>
          {SCENARIOS.map((s) => {
            const active = state.scenario === s.id
            return (
              <button
                key={s.id}
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  m.close(false)
                  loadScenario(s.id)
                }}
                className={menuItem}
              >
                <span className={cx('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center', active ? 'text-accent' : 'text-transparent')}>
                  <Check size={15} strokeWidth={2.5} aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block font-medium text-ink">{s.label}</span>
                  <span className="block text-[12px] text-muted">{s.hint}</span>
                </span>
              </button>
            )
          })}
          <div className="my-1.5 h-px bg-line" />
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              resetDemo()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <RotateCcw size={15} className="text-muted" aria-hidden />
            重置演示
            <span className="ml-auto text-[12px] text-muted">恢复初始示例</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              go('data')
            }}
            className={cx(menuItem, 'items-center')}
          >
            <Database size={15} className="text-muted" aria-hidden />
            档案与数据
            <span className="ml-auto text-[12px] text-muted">陪跑记录</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              startTour()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <CircleHelp size={15} className="text-muted" aria-hidden />
            新手引导
            <span className="ml-auto text-[12px] text-muted">带我走一遍</span>
          </button>
          {/* 演示账号不单独放账号菜单（手机顶栏放不下），退出放在这里 */}
          <div className="my-1.5 h-px bg-line" />
          <button
            role="menuitem"
            disabled={leaving}
            onClick={() => {
              setLeaving(true)
              void signOut()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <LogOut size={15} className="text-muted" aria-hidden />
            退出演示
            <span className="ml-auto text-[12px] text-muted">回到登录页</span>
          </button>
        </div>
      )}
    </div>
  )
}

/** 账号菜单：现在是谁、新手引导、退出登录。只给普通账号；演示账号的这些都在“演示数据”菜单里 */
function AccountMenu({ compact = false }: { compact?: boolean }) {
  const { user, startTour, signOut, storage, go } = useApp()
  const m = useMenu()
  const [leaving, setLeaving] = useState(false)
  const name = user.username
  return (
    <div className={cx('relative', m.open && 'z-40')} ref={m.rootRef}>
      <button
        {...m.triggerProps}
        data-tour="account"
        aria-label={`账号：${name}，点开可以退出登录`}
        className={cx(
          'inline-flex h-8 max-w-[160px] items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors touch:h-11',
          m.open ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
        )}
      >
        <UserRound size={16} aria-hidden className="shrink-0" />
        {!compact && <span className="truncate">{name}</span>}
      </button>
      {m.open && (
        <div {...m.listProps} aria-label="账号" className={cx(menuPanel, 'right-0 top-[calc(100%+6px)] w-[min(260px,calc(100vw-24px))] origin-top-right')}>
          <div className="px-3 pb-1.5 pt-2">
            <div className="truncate text-[14px] font-medium text-ink">{name}</div>
            <div className="text-[12px] text-muted">{storage === 'db' ? '数据存在服务器上，换设备登录也在' : '没连上服务器，这次只存在本机'}</div>
          </div>
          <div className="my-1.5 h-px bg-line" />
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              go('ai')
            }}
            className={cx(menuItem, 'items-center lg:hidden')}
          >
            <Bot size={15} className="text-muted" aria-hidden />
            AI 模型设置
            <span className="ml-auto text-[12px] text-muted">连接模型的 Key</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              go('data')
            }}
            className={cx(menuItem, 'items-center')}
          >
            <Database size={15} className="text-muted" aria-hidden />
            档案与数据
            <span className="ml-auto text-[12px] text-muted">同步、清空</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              startTour()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <CircleHelp size={15} className="text-muted" aria-hidden />
            新手引导
          </button>
          <button
            role="menuitem"
            disabled={leaving}
            onClick={() => {
              setLeaving(true)
              void signOut()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <LogOut size={15} className="text-muted" aria-hidden />
            退出登录
          </button>
        </div>
      )}
    </div>
  )
}

/** 本机档案的菜单：现在是哪个档案、切换到别的档案、档案与数据、离开档案 */
function ProfileMenu({ compact = false }: { compact?: boolean }) {
  const { user, identity, startTour, signOut, go, coach } = useApp()
  const m = useMenu()
  const others = readDirectory(localStorage).people.filter((p) => p.id !== identity.profile)
  const name = user.username
  return (
    <div className={cx('relative', m.open && 'z-40')} ref={m.rootRef}>
      <button
        {...m.triggerProps}
        data-tour="account"
        aria-label={`本机档案：${name}，点开可以切换档案`}
        className={cx(
          'inline-flex h-8 max-w-[160px] items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors touch:h-11',
          m.open ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
        )}
      >
        <HardDrive size={16} aria-hidden className="shrink-0" />
        {!compact && <span className="truncate">{name}</span>}
      </button>
      {m.open && (
        <div {...m.listProps} aria-label="本机档案" className={cx(menuPanel, 'right-0 top-[calc(100%+6px)] w-[min(280px,calc(100vw-24px))] origin-top-right')}>
          <div className="px-3 pb-1.5 pt-2">
            <div className="truncate text-[14px] font-medium text-ink">{name}</div>
            <div className="text-[12px] text-muted">本机档案 · 只存在这台设备上，没有密码</div>
          </div>
          {others.length > 0 && (
            <>
              <div className="my-1.5 h-px bg-line" />
              <div className="px-3 pb-1 text-[12px] font-medium text-muted">切换到</div>
              {others.map((p) => (
                <button
                  key={p.id}
                  role="menuitem"
                  onClick={() => {
                    m.close(false)
                    coach.closePage()
                    rememberLocalProfile(p.id)
                    location.reload()
                  }}
                  className={cx(menuItem, 'items-center')}
                >
                  <HardDrive size={15} className="text-muted" aria-hidden />
                  <span className="truncate">{p.name}</span>
                </button>
              ))}
            </>
          )}
          <div className="my-1.5 h-px bg-line" />
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              go('data')
            }}
            className={cx(menuItem, 'items-center')}
          >
            <Database size={15} className="text-muted" aria-hidden />
            档案与数据
            <span className="ml-auto text-[12px] text-muted">新建、改名、清空</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              startTour()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <CircleHelp size={15} className="text-muted" aria-hidden />
            新手引导
          </button>
          <button
            role="menuitem"
            onClick={() => {
              m.close(false)
              void signOut()
            }}
            className={cx(menuItem, 'items-center')}
          >
            <LogOut size={15} className="text-muted" aria-hidden />
            离开本机档案
            <span className="ml-auto text-[12px] text-muted">回到登录页</span>
          </button>
        </div>
      )}
    </div>
  )
}

function EnergyToggle({ align = 'left' }: { align?: 'left' | 'right' }) {
  const { state, dispatch, say, showToast } = useApp()
  const m = useMenu()
  const low = state.energy === 'low'
  const set = (e: 'normal' | 'low') => {
    m.close()
    if (e === state.energy) return
    dispatch({ type: 'set_energy', energy: e, via: 'menu' })
    const text = e === 'low' ? '好，今天只推进一小步，首页先收起了其他内容' : '状态回来了，首页恢复正常内容'
    showToast(text)
    say(e === 'low' ? '好，今天只推进一小步。首页先收起了其他内容。' : '状态回来了。首页恢复正常内容。')
  }
  return (
    <div className={cx('relative', m.open && 'z-40')} ref={m.rootRef}>
      <button
        {...m.triggerProps}
        data-tour="energy"
        aria-label={`今天的精力：${low ? '偏低' : '正常'}，点开可以调整`}
        className={cx(
          'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12px] font-medium transition-colors touch:h-11 touch:px-3',
          low ? 'border-amber-soft bg-amber-soft text-amber-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong',
        )}
      >
        {low ? <BatteryLow size={15} aria-hidden /> : <BatteryMedium size={15} aria-hidden />}
        {low ? '精力偏低' : '精力正常'}
        <ChevronDown size={13} aria-hidden className={cx('transition-transform', m.open && 'rotate-180')} />
      </button>
      {m.open && (
        <div
          {...m.listProps}
          aria-label="今天的精力"
          className={cx(menuPanel, 'top-[calc(100%+6px)] w-[240px]', align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left')}
        >
          {(
            [
              ['normal', '精力正常', '按计划推进当前行动'],
              ['low', '精力偏低', '首页只留一件事，行动可以更小'],
            ] as const
          ).map(([id, label, hint]) => (
            <button key={id} role="menuitemradio" aria-checked={state.energy === id} onClick={() => set(id)} className={menuItem}>
              <span className={cx('mt-0.5 shrink-0', state.energy === id ? 'text-accent' : 'text-transparent')}>
                <Check size={14} strokeWidth={2.5} aria-hidden />
              </span>
              <span>
                <span className="block font-medium text-ink">{label}</span>
                <span className="block text-[12px] text-muted">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function TopBar() {
  const { assistantOpen, setAssistantOpen, user } = useApp()
  return (
    <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/90 backdrop-blur-md">
      {/* 手机与平板：一行放下，省出纵向空间 */}
      <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:hidden">
        <Logo compact />
        <div className="ml-auto flex items-center gap-2">
          <EnergyToggle align="right" />
          {user.isDemo ? <DemoMenu /> : user.local ? <ProfileMenu compact /> : <AccountMenu compact />}
          <ThemeMenu />
        </div>
      </div>

      <div className="hidden h-14 items-center gap-3 px-8 lg:flex">
        <span className="text-[13px] tabular-nums text-muted">{todayLabel()}</span>
        <EnergyToggle />
        <div className="ml-auto flex items-center gap-2">
          {/* 演示数据和场景切换只属于演示账号（退出也在那个菜单里）；普通账号是账号菜单 */}
          {user.isDemo ? <DemoMenu /> : user.local ? <ProfileMenu /> : <AccountMenu />}
          <button
            onClick={() => setAssistantOpen(!assistantOpen)}
            aria-pressed={assistantOpen}
            className={cx(
              'inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors',
              assistantOpen ? 'bg-accent-soft text-accent-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
            )}
          >
            {assistantOpen ? <PanelRightClose size={16} aria-hidden /> : <MessageCircle size={16} aria-hidden />}
            <span>{assistantOpen ? '收起助手' : '助手'}</span>
          </button>
          <ThemeMenu />
        </div>
      </div>
    </header>
  )
}

export function MobileTabBar() {
  const { page, go, state } = useApp()
  const inboxCount = inboxItems(state).length
  const index = NAV.findIndex((n) => n.id === page)
  return (
    <nav aria-label="主导航" className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur-md lg:hidden">
      <div className="relative mx-auto grid h-16 max-w-[560px] grid-cols-5">
        {/*
          选中的那一格下面垫一块浅绿：切页时它从原来的格子滑过去，而不是这边消失、那边出现，
          眼睛跟着它走就知道到了哪一页。“全部事项”“AI 模型”不在底栏里，这时它淡出
        */}
        <span
          aria-hidden
          className={cx(
            'pointer-events-none absolute left-0 top-2 flex w-1/5 justify-center transition-[transform,opacity] duration-300 ease-[var(--ease-out-expo)]',
            index < 0 && 'opacity-0',
          )}
          style={{ transform: `translateX(${Math.max(index, 0) * 100}%)` }}
        >
          <span className="h-7 w-12 rounded-full bg-accent-soft" />
        </span>
        {NAV.map((n) => {
          const active = page === n.id
          return (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              aria-current={active ? 'page' : undefined}
              aria-label={n.id === 'inbox' && inboxCount ? `${n.label}，${inboxCount} 件` : undefined}
              // 按下的回应在图标上（缩一下），不给整格盖一块灰
              data-no-press
              className={cx(
                'group relative flex flex-col items-center justify-start gap-0.5 pt-2 text-[12px] leading-4 transition-colors',
                active ? 'font-semibold text-accent' : 'text-muted active:text-ink',
              )}
            >
              <span className="flex h-7 w-12 items-center justify-center rounded-full transition-transform duration-150 group-active:scale-90">{n.iconSm}</span>
              {n.label}
              {n.id === 'inbox' && inboxCount > 0 && (
                <span
                  aria-hidden
                  className="absolute left-1/2 top-1.5 ml-3 min-w-[18px] rounded-full bg-surface px-1 text-center text-[11px] font-semibold leading-[18px] tabular-nums text-ink-2 ring-1 ring-line-strong"
                >
                  {inboxCount}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

/** 手机上的助手入口：放在拇指最容易够到的右下角，也可以随手记一件事 */
export function AssistantFab() {
  const { setAssistantOpen, nowView, page, toast } = useApp()
  if (page === 'now' && nowView === 'self') return null
  return (
    <button
      onClick={() => setAssistantOpen(true)}
      aria-label="打开助手（也可以随手记一件事）"
      className={cx(
        'fixed bottom-[calc(80px+env(safe-area-inset-bottom))] right-4 z-30 flex h-13 w-13 items-center justify-center rounded-full border border-line bg-surface text-accent shadow-[var(--shadow-fab)] transition-[transform] duration-300 ease-[var(--ease-out-expo)] active:scale-95 lg:hidden',
        toast && '-translate-y-16',
      )}
    >
      <MessageCircle size={22} aria-hidden />
    </button>
  )
}

export function ToastHost() {
  const { toast, hideToast, announcement } = useApp()
  const timer = useRef<number | undefined>(undefined)
  const start = () => {
    window.clearTimeout(timer.current)
    if (toast) timer.current = window.setTimeout(hideToast, toast.undo ? 8000 : 3200)
  }
  // 鼠标停在提示上、或键盘焦点在“撤销”上时，提示不会自己消失
  const pause = () => window.clearTimeout(timer.current)
  useEffect(() => {
    start()
    return pause
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast])

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(80px+env(safe-area-inset-bottom))] z-[70] flex justify-center px-4 lg:bottom-6"
    >
      <span className="sr-only">{announcement}</span>
      {toast && (
        <div
          key={toast.id}
          onPointerEnter={pause}
          onPointerLeave={start}
          onFocus={pause}
          onBlur={start}
          className="pointer-events-auto flex min-h-12 w-full max-w-[460px] animate-rise items-center gap-2 rounded-xl bg-ink py-1.5 pl-4 pr-1.5 text-[14px] text-canvas shadow-[var(--shadow-raised)] lg:w-auto lg:text-[13px]"
        >
          <span className="wrap-anywhere min-w-0 flex-1 py-1">{toast.text}</span>
          {toast.undo && (
            <button
              onClick={() => {
                const undo = toast.undo
                hideToast()
                undo?.()
              }}
              data-no-press
              className="hit shrink-0 rounded-md px-2.5 py-1.5 font-semibold text-on-ink-accent hover:bg-canvas/10 active:bg-canvas/20"
            >
              撤销
            </button>
          )}
          <button onClick={hideToast} aria-label="关闭提示" data-no-press className="hit shrink-0 rounded-md p-1.5 text-canvas/70 hover:text-canvas active:bg-canvas/20">
            <X size={15} aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}
