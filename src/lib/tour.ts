import { driver, type DriveStep } from 'driver.js'
import 'driver.js/dist/driver.css'
import type { Page } from '../data/types'
import { focusPrimary } from './hooks'
import { currentUser } from './account'
import { setHand, type HandAt } from './tourHand'

/*
 * 新手导览（driver.js，MIT）：背景压暗，只把要点的地方照亮，旁边一句说明，再用一只小手指着“点这里”。
 *
 * - 只看不点：被照亮的按钮在导览里点不动（disableActiveInteraction），走一遍不会改动任何数据。
 * - 目标用 data-tour 标记。精力、演示菜单这类控件手机和桌面各渲染一份（另一份隐藏），取看得见的那份。
 * - 当前状态下不存在的目标（这件事没有“AI 先帮我做”、行动都做完了……），开始前就去掉，进度“2 / 5”才是准的。
 * - 跨页的一步（待整理的输入框）：点“下一步”时先切页，driver 会等目标渲染出来再照亮（waitForElement）。
 */

type TourStep = { target: string; page: Page; title: string; text: string; hand?: HandAt }

/** 按钮：指在偏右下，不挡住按钮上的字 */
const BUTTON: HandAt = { x: 0.72, y: 0.68 }

const STEPS: TourStep[] = [
  {
    target: 'task-card',
    page: 'now',
    title: '首页只放一件事',
    text: '今天先推进这一件。完整的路线在“规划”页，不用每天自己排。',
  },
  {
    target: 'ai-help',
    page: 'now',
    title: '不想从零开始，就让 AI 先做',
    text: 'AI 先写一份草稿，你来改；用不用，由你决定。',
    hand: BUTTON,
  },
  {
    target: 'self-start',
    page: 'now',
    title: '自己来，一步一步做',
    text: '进入专注模式，每次只看一步，做完勾掉就好。',
    hand: BUTTON,
  },
  {
    target: 'stuck',
    page: 'now',
    title: '做不动，就点“卡住了”',
    text: '选个原因：这一步会变小，或者先给你一个开头。',
    hand: BUTTON,
  },
  {
    target: 'energy',
    page: 'now',
    title: '精力不够时，调成“偏低”',
    text: '首页会收起其他内容，只留最小的一步。',
    hand: BUTTON,
  },
  {
    target: 'capture',
    page: 'inbox',
    title: '想到别的事，随手记在这里',
    text: '不用分类，也不用填日期。写了“明天”“周五前”，会自动识别期限。',
    hand: { x: 0.16, y: 0.5 },
  },
]

/** 最后一步：告诉用户从哪里重看导览。演示账号是“演示数据”菜单，普通账号是账号菜单 */
const LAST_STEP: Record<'demo' | 'account' | 'local', TourStep> = {
  demo: {
    target: 'demo-menu',
    page: 'inbox',
    title: '想再看一遍，从这里打开',
    text: '“演示数据”菜单里可以重看这段导览，也可以切换演示场景。',
    hand: BUTTON,
  },
  account: {
    target: 'account',
    page: 'inbox',
    title: '想再看一遍，从这里打开',
    text: '账号菜单里可以重看这段导览，也可以退出登录。',
    hand: BUTTON,
  },
  local: {
    target: 'account',
    page: 'inbox',
    title: '想再看一遍，从这里打开',
    text: '档案菜单里可以重看这段导览，也可以切换或离开本机档案。',
    hand: BUTTON,
  },
}

/** 同名的 data-tour 可能有两份（手机版、桌面版），取当前看得见的那份 */
function find(target: string): Element | undefined {
  return [...document.querySelectorAll(`[data-tour="${target}"]`)].find((el) => el.getClientRects().length > 0)
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

/* -------- 开始导览（小手的位置交给 lib/tourHand.ts，画在 components/TourHand.tsx） -------- */

let destroyActive: (() => void) | null = null

/**
 * 从“现在”页开始走一遍。调用前，调用方已经切到“现在”、收起了挡住页面的浮层。
 * go 用来在需要时切页；导览结束（走完、按 Esc、点 ×）后回到“现在”。
 */
export async function runTour(go: (p: Page) => void) {
  destroyActive?.()
  // 等切页、收浮层这些状态更新真正画到屏幕上，再去找目标
  await nextFrame()
  await nextFrame()

  const steps = [...STEPS, LAST_STEP[currentUser().isDemo ? 'demo' : currentUser().local ? 'local' : 'account']].filter((s) => s.page !== 'now' || find(s.target))
  let page: Page = 'now'
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const move = (dir: 1 | -1) => {
    const i = tour.getActiveIndex() ?? 0
    const to = steps[i + dir]
    if (to && to.page !== page) {
      page = to.page
      go(page)
    }
    if (dir === 1) tour.moveNext()
    else tour.movePrevious()
  }

  const tour = driver({
    steps: steps.map(
      (s): DriveStep => ({
        element: () => find(s.target) as Element,
        popover: { title: s.title, description: s.text },
        data: s,
      }),
    ),
    animate: !reduce,
    smoothScroll: !reduce,
    overlayColor: '#1d2321',
    overlayOpacity: 0.6,
    stagePadding: 6,
    stageRadius: 14,
    // 气泡离目标远一点：小手抬起时会往右下多出 10px，不要被气泡盖住
    popoverOffset: 24,
    popoverClass: 'nextstep-tour',
    showProgress: true,
    progressText: '{{current}} / {{total}}',
    nextBtnText: '下一步',
    prevBtnText: '上一步',
    doneBtnText: '知道了',
    closeBtnLabel: '退出导览',
    disableActiveInteraction: true,
    waitForElement: 1500,
    onNextClick: () => move(1),
    onPrevClick: () => move(-1),
    onDoneClick: () => tour.destroy(),
    onHighlighted: (el, step) => {
      const s = step.data as TourStep | undefined
      setHand(el && s?.hand ? { el, at: s.hand } : null)
    },
    onDeselected: () => setHand(null),
    onDestroyed: () => {
      setHand(null)
      destroyActive = null
      if (page !== 'now') go('now')
      // 打开导览的菜单项已经不在了，焦点会掉到 body：交给首页的主按钮，键盘和读屏用户从“这一件事”接着用
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) focusPrimary()
      })
    },
  })

  destroyActive = () => tour.destroy()
  tour.drive()
}
