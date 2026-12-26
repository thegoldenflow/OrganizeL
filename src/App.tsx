import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppProvider, useApp } from './state/store'
import type { Boot } from './lib/sync'
import type { Page } from './data/types'
import { cx } from './components/ui'
import { AssistantFab, MobileTabBar, PAGE_TITLE, Sidebar, SkipLink, ToastHost, TopBar } from './components/Layout'
import { AssistantOverlay, AssistantPanel } from './components/AssistantPanel'
import { Drawer } from './components/Drawer'
import { FocusOverlay } from './components/FocusOverlay'
import { TourHand } from './components/TourHand'
import { NowPage } from './pages/NowPage'
import { PlanPage } from './pages/PlanPage'
import { InboxPage } from './pages/InboxPage'
import { ProgressPage } from './pages/ProgressPage'
import { DonePage } from './pages/DonePage'
import { AllTasksPage } from './pages/AllTasksPage'

// AI 模型设置不常用，单独打包，打开这一页时才加载
const AiSettingsPage = lazy(() => import('./ai/AiSettingsPage').then((m) => ({ default: m.AiSettingsPage })))
// 档案与数据也不常用，同样按需加载
const DataPage = lazy(() => import('./pages/DataPage').then((m) => ({ default: m.DataPage })))
// 研究与实验（P6）：自愿参加，不在日常导航里，同样按需加载
const LabPage = lazy(() => import('./research/LabPage').then((m) => ({ default: m.LabPage })))

/** 页面在导航里的先后：往后的页从右边滑进来，往前的页从左边 */
const PAGE_ORDER: Record<Page, number> = { now: 0, plan: 1, inbox: 2, progress: 3, done: 4, all: 5, ai: 6, data: 7, lab: 8 }

function Shell() {
  const { page, assistantOpen, wide, drawer, focusMode } = useApp()
  // 浮层打开时，背后的页面对键盘和读屏软件“不可用”，焦点不会跑到遮罩后面
  const overlayOpen = !!drawer || focusMode || (assistantOpen && !wide)

  // 切页的方向：在渲染时就算好（上一页记在 state 里），新页面第一帧就带着方向
  const [nav, setNav] = useState<{ page: Page; dir: 'none' | 'next' | 'prev' }>({ page, dir: 'none' })
  if (nav.page !== page) setNav({ page, dir: PAGE_ORDER[page] > PAGE_ORDER[nav.page] ? 'next' : 'prev' })

  useEffect(() => {
    document.title = `${PAGE_TITLE[page]} · NextStep 下一步`
  }, [page])

  // 切页时只让整页动一次：页面里各张卡片自带的入场动画直接跳到结束（画出来之前就处理，不会闪）。
  // 之后才出现的卡片（例如点了“卡住了”展开的面板）照常有自己的入场
  useLayoutEffect(() => {
    const main = document.getElementById('main')
    if (!main) return
    for (const a of main.getAnimations({ subtree: true })) {
      if ((a.effect as KeyframeEffect | null)?.target === main) continue
      if (a.effect?.getComputedTiming().endTime === Infinity) continue // 转圈、闪烁的光标这类循环动画不动
      try {
        a.finish()
      } catch {
        // 已经结束或无法结束的，不管它
      }
    }
  }, [page])

  // 切换页面后，把焦点放到主要内容开头（读屏软件会从新页面开始读）；首次打开不动焦点
  const prevPage = useRef(page)
  useEffect(() => {
    if (prevPage.current === page) return
    prevPage.current = page
    document.getElementById('main')?.focus({ preventScroll: true })
  }, [page])

  return (
    <>
      <div id="app-shell" className="min-h-screen" inert={overlayOpen}>
        <SkipLink />
        <Sidebar />
        <div className="flex min-h-screen lg:pl-[232px]">
          {/* overflow-x-clip：切页时新页面从旁边滑进来那一小段，不会撑出横向滚动条 */}
          <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
            <TopBar />
            <main
              id="main"
              tabIndex={-1}
              key={page}
              aria-label={PAGE_TITLE[page]}
              className={cx('flex-1 px-4 pb-36 pt-6 outline-none sm:px-6 lg:px-10 lg:pb-16 lg:pt-8', `page-in-${nav.page === page ? nav.dir : 'none'}`)}
            >
              {page === 'now' && <NowPage />}
              {page === 'plan' && <PlanPage />}
              {page === 'inbox' && <InboxPage />}
              {page === 'progress' && <ProgressPage />}
              {page === 'done' && <DonePage />}
              {page === 'all' && <AllTasksPage />}
              {page === 'ai' && (
                <Suspense fallback={<p className="text-[14px] text-muted">正在打开…</p>}>
                  <AiSettingsPage />
                </Suspense>
              )}
              {page === 'data' && (
                <Suspense fallback={<p className="text-[14px] text-muted">正在打开…</p>}>
                  <DataPage />
                </Suspense>
              )}
              {page === 'lab' && (
                <Suspense fallback={<p className="text-[14px] text-muted">正在打开…</p>}>
                  <LabPage />
                </Suspense>
              )}
            </main>
          </div>
          {wide && assistantOpen && <AssistantPanel variant="column" />}
        </div>
        <MobileTabBar />
        <AssistantFab />
      </div>
      {!wide && <AssistantOverlay />}
      <Drawer />
      <FocusOverlay />
      <ToastHost />
      <TourHand />
    </>
  )
}

export default function App({ boot }: { boot: Boot }) {
  return (
    <AppProvider boot={boot}>
      <Shell />
    </AppProvider>
  )
}
