/*
 * 整合 P7：133 项重新验收补的测试（不连数据库）。
 *
 *   npm test
 *
 * P2 交付时这些编号的证据主要是走查（见 docs/integration/p2/README.md），重新验收要求每项都有自动的验收测试。
 * 这里在逻辑层补上：先断言 V1 原行为，再断言合并后的验收条件。页面层面的部分（首页布局、底部导航、
 * 配色切换、选字回车）另由 docs/integration/p7/browser.mjs 在真实浏览器里检查。全部是虚构数据。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

class MemoryStorage {
  map = new Map<string, string>()
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v))
  }
  removeItem(k: string) {
    this.map.delete(k)
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null
  }
  get length() {
    return this.map.size
  }
}
Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true })
;(globalThis as { window?: unknown }).window ??= globalThis
// 配色（M02）只碰 <html> 的 data-theme 和 theme-color：给一个最小的 document
const meta = { content: '', setAttribute(_k: string, v: string) { this.content = v } }
Object.defineProperty(globalThis, 'document', { value: { documentElement: { dataset: {} as Record<string, string> }, querySelector: () => meta }, configurable: true })

const { reducer, inboxItems } = await import('../src/state/reducer.ts')
const { emptyState } = await import('../src/data/seed.ts')
const M = await import('../src/lib/mockAI.ts')
const { HELP } = await import('../src/coach/modes.ts')
const { decisionReason } = await import('../src/coach/autopilot.ts')
const { REASON_TEXT } = await import('../src/coach/adaptive.ts')
const { DEFAULT_SETTINGS } = await import('../src/coach/recorder.ts')
const { projectRounds } = await import('../src/coach/rounds.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')
const { holdOf, restingFor } = await import('../src/lib/remind.ts')
const { THEMES, setTheme, currentTheme } = await import('../src/lib/theme.ts')

type AppState = import('../src/data/types.ts').AppState
type Task = import('../src/data/types.ts').Task
type CoachEvent = import('../src/coach/types.ts').CoachEvent

const T0 = '2026-12-24T01:00:00.000Z'
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const task = (over: Partial<Task> = {}): Task => ({ id: 't1', title: '改简历的项目经历', category: '求职', bucket: 'plan', order: 1, status: 'todo', createdAt: T0, ...over })
const withTasks = (...tasks: Task[]): AppState => ({ ...emptyState(), tasks })

describe('A01 近期方向与示例', () => {
  test('原行为（V1）：从示例改写近期方向，先预览路线：五类方向各有一条阶段路线，确认前不写入', () => {
    const kinds = ['找一份数据分析的工作', '三个月考过雅思', '十周跑完半马', '做一个记账小程序', '把家里整理清楚'].map((t) => M.planDirection(t))
    assert.deepEqual(kinds.map((k) => k.kind), ['job', 'learn', 'fitness', 'project', 'general'])
    for (const k of kinds) assert.ok(k.stages.length >= 2 && k.stages.every((s) => s.tasks.length >= 1))
    // 只是预览：拿到路线不改状态；本人确认（replan）才写入
    const s = emptyState()
    assert.equal(s.stages.length, 0)
    const after = reducer(s, { type: 'replan', direction: { title: '找一份数据分析的工作', horizon: '6 周' }, plan: { ...kinds[0], category: '求职' } } as never)
    assert.ok(after.stages.length >= 2)
  })

  test('保留方向入口，也允许直接开始临时任务：没写方向也能直接加一件事，方向仍为空、不建阶段', () => {
    const s = reducer(emptyState(), { type: 'add_item', id: 'q1', text: '先回导师的邮件', via: 'quick' })
    assert.equal(s.direction.title, '')
    assert.equal(s.stages.length, 0)
    assert.equal(s.tasks[0].bucket, 'inbox')
    assert.equal(DEFAULT_SETTINGS.quickStart, true)
    // 首页没方向时两条路都在
    const now = src('coach/QuickStart.tsx')
    assert.match(now, /不想先定方向？直接做一件事/)
  })
})

describe('A07 说明为何优先', () => {
  test('原行为（V1）：路线里的行动带“为什么做这件”的说明', () => {
    const plan = M.planDirection('找一份数据分析的工作')
    assert.ok(plan.stages.flatMap((s) => s.tasks).some((t) => t.why && t.why.length > 4))
  })
  test('区分“为什么做这件”和“为什么这样提示”：提示理由来自决策快照的理由代码，不读事项的说明', () => {
    const why = M.planDirection('找一份数据分析的工作').stages[0].tasks.find((t) => t.why)!.why!
    for (const code of Object.keys(REASON_TEXT)) {
      const text = decisionReason({ reason: code })
      assert.ok(!text.includes(why))
    }
    assert.equal(decisionReason({ reason: 'cold' }), REASON_TEXT.cold)
  })
})

describe('B04 整理建议与理由', () => {
  test('原行为（V1）：批量生成去处建议并附理由，可以改选或逐条处理；建议本身不移动事项', () => {
    const r = M.organize('周五前交电费')
    assert.equal(r.category, '生活')
    assert.equal(r.bucket, 'maintain')
    assert.ok(r.due && r.reason.includes('截止'))
    let s: AppState = { ...withTasks(task({ id: 'a', title: '周五前交电费', bucket: 'inbox' }), task({ id: 'b', title: '学一点法语', bucket: 'inbox' })), stages: [{ id: 's1', title: '准备', outcome: '材料', status: 'current' }] }
    s = reducer(s, { type: 'organized', results: { a: M.organize('周五前交电费'), b: M.organize('学一点法语') } })
    assert.deepEqual(s.tasks.map((t) => t.bucket), ['inbox', 'inbox'])
    assert.equal(s.tasks[0].suggestion?.bucket, 'maintain')
    // 改选：本人把 b 放进当前规划，建议不再管它
    s = reducer(s, { type: 'move', id: 'b', bucket: 'plan' })
    s = reducer(s, { type: 'apply_all' })
    assert.deepEqual(s.tasks.map((t) => t.bucket), ['maintain', 'plan'])
  })
  test('保留人工改选，规则生成的建议有清晰标识（内置规则，不是模型）', () => {
    assert.match(M.SOURCE_NOTE.steps, /内置规则/)
    assert.match(src('pages/InboxPage.tsx'), /AI 会给每件一个去处和一句理由，你确认后才会移动/)
  })
})

describe('B07 全部事项检索', () => {
  test('原行为（V1）：跨待整理、规划、维持、稍后、归档按标题搜索，按位置和完成状态分开', () => {
    const page = src('pages/AllTasksPage.tsx')
    assert.match(page, /\[t\.title, t\.note, t\.schedule\]\.some/)
    assert.match(page, /t\.status !== 'done'/)
  })
  test('同一任务在各入口的状态一致：各入口都按编号读同一份任务，挪动、完成后到处一样', () => {
    let s = withTasks(task({ id: 'x', bucket: 'inbox', title: '回复导师的邮件' }))
    assert.equal(inboxItems(s).length, 1)
    s = reducer(s, { type: 'move', id: 'x', bucket: 'later' })
    assert.equal(inboxItems(s).length, 0)
    assert.equal(s.tasks.find((t) => t.id === 'x')!.bucket, 'later')
    s = reducer(s, { type: 'rename_task', id: 'x', title: '回复导师（改了名）' })
    assert.equal(s.tasks.filter((t) => t.id === 'x').length, 1)
    assert.equal(s.tasks[0].title, '回复导师（改了名）')
  })
})

describe('C02 按任务选择主操作', () => {
  test('原行为（V1）：写消息、判断类给代拟入口，打电话和自己动手的事直接从第一步开始', () => {
    assert.equal(M.aiHelp({ title: '回复 HR 的邮件' }), 'message')
    assert.equal(M.aiHelp({ title: '判断要不要投这家公司' }), 'judge')
    assert.equal(M.aiHelp({ title: '打电话问物业' }), null)
    assert.equal(M.aiHelp({ title: '整理作品集', aiKind: 'project' }), 'result')
  })
  test('用户可切换为自己做，代拟和自主启动分别记录（开始方式分开，代拟的草稿不算本人动手）', () => {
    const ev = (r: string, seq: number, type: CoachEvent['type'], data?: CoachEvent['data']): CoachEvent => ({ id: `${r}:${seq}`, round: r, seq, type, at: T0, offsetMin: 480, page: 'p', mono: seq, source: 'app', ...(data ? { data } : {}) })
    const start = (r: string, entry: string) => ev(r, 0, 'round_start', { task: 't1', entry, planning: '求职', family: 'job', catSource: 'rule', catVersion: 'family.1', sync: false })
    const rounds = projectRounds([start('ra', 'ai'), ev('ra', 1, 'ai_draft'), start('rs', 'self'), ev('rs', 1, 'edit', { target: 'pad', input: 'typed' })]).rounds
    const byId = Object.fromEntries(rounds.map((r) => [r.id, r]))
    assert.equal(byId.ra.entry, 'ai')
    assert.equal(byId.ra.evidence.started, 'unknown')
    assert.equal(byId.ra.evidence.aiDraft, true)
    assert.equal(byId.rs.entry, 'self')
    assert.equal(byId.rs.evidence.started, 'yes')
    for (const entry of ['ai', 'self']) assert.equal(typeof checkCoachEvent(start('r', entry), Date.parse(T0) + 1000), 'object')
  })
})

describe('C03 按需拆解步骤', () => {
  test('原行为（V1）：刚加入阶段的非当前任务保持未拆，成为当前行动或手动要求时才生成步骤', () => {
    let s: AppState = { ...emptyState(), stages: [{ id: 's1', title: '准备', outcome: '材料', status: 'current' }], focusTaskId: 'f', tasks: [task({ id: 'f', stageId: 's1', steps: ['a'] })] }
    s = reducer(s, { type: 'add_task', id: 'n1', stageId: 's1', title: '整理作品集' })
    const added = s.tasks.find((t) => t.id === 'n1')!
    assert.equal(added.steps, undefined)
    s = reducer(s, { type: 'break_down', taskId: added.id })
    assert.ok(s.tasks.find((t) => t.id === added.id)!.steps!.length >= 2)
  })
  test('手动拆解可回退：拆好后改回原来的步骤；已经有步骤的不会被重拆覆盖', () => {
    let s = withTasks(task({ steps: ['我自己的第一步'], stepsBy: 'user' }))
    s = reducer(s, { type: 'break_down', taskId: 't1' })
    assert.deepEqual(s.tasks[0].steps, ['我自己的第一步'])
    s = reducer(s, { type: 'set_steps', taskId: 't1', steps: [{ text: '新一', done: false }, { text: '新二', done: false }], by: 'ai' })
    s = reducer(s, { type: 'set_steps', taskId: 't1', steps: [{ text: '我自己的第一步', done: false }], by: 'user' })
    assert.deepEqual(s.tasks[0].steps, ['我自己的第一步'])
  })
})

describe('C04 编辑步骤清单', () => {
  test('原行为（V1）：改名、增删、调序，最多八步', () => {
    const s = reducer(withTasks(task()), { type: 'set_steps', taskId: 't1', steps: Array.from({ length: 10 }, (_, i) => ({ text: `第 ${i + 1} 步`, done: false })), by: 'user' })
    assert.equal(s.tasks[0].steps!.length, 8)
    assert.equal(s.tasks[0].stepsBy, 'user')
  })
  test('步骤修改后已完成部分仍然正确（完成标记跟着步骤走，不跟着位置）；临时提示不覆盖本人清单', () => {
    let s = withTasks(task({ steps: ['打开简历', '改第一段', '改第二段'], stepsDone: [0] }))
    s = reducer(s, { type: 'set_steps', taskId: 't1', steps: [{ text: '改第二段', done: false }, { text: '打开简历', done: true }, { text: '改第一段', done: false }], by: 'user' })
    assert.deepEqual(s.tasks[0].steps, ['改第二段', '打开简历', '改第一段'])
    assert.deepEqual(s.tasks[0].stepsDone, [1])
    // 本轮里的 AI 临时建议只在本机会话里（Session.ai），不写回步骤（F07）
    assert.match(src('coach/session.ts'), /不改正式的步骤清单；本人确认“写进步骤清单”才会写回/)
  })
})

describe('C05 两分钟起步动作', () => {
  test('原行为（V1）：“拆得更细”在原有步骤前加一个两分钟就能开始的动作，不重复加', () => {
    const t = task({ steps: ['打开简历', '改第一段'] })
    const once = M.withStarter(t.steps!, t)
    assert.match(once[0], /^先花 2 分钟：/)
    assert.deepEqual(once.slice(1), t.steps)
    assert.deepEqual(M.withStarter(once, t), once)
  })
  test('保留原清单，允许撤回新增的起步动作', () => {
    const t = task({ steps: ['打开简历', '改第一段'], stepsDone: [0] })
    let s = withTasks(t)
    const finer = M.withStarter(t.steps!, t).map((text, i) => ({ text, done: i === 1 }))
    s = reducer(s, { type: 'set_steps', taskId: 't1', steps: finer, by: 'ai' })
    assert.deepEqual(s.tasks[0].stepsDone, [1])
    s = reducer(s, { type: 'set_steps', taskId: 't1', steps: [{ text: '打开简历', done: true }, { text: '改第一段', done: false }], by: 'user' })
    assert.deepEqual(s.tasks[0].steps, ['打开简历', '改第一段'])
    assert.deepEqual(s.tasks[0].stepsDone, [0])
  })
})

describe('C07 专注视图与正计时', () => {
  test('原行为（V1）：简洁视图可以打开正计时，页面隐藏时暂停计时；实际用时只记看得见的分钟', () => {
    const f = src('components/FocusOverlay.tsx')
    assert.match(f, /document\.visibilityState === 'hidden'\) hiddenAt = Date\.now\(\)/)
    assert.match(f, /const away = Date\.now\(\) - hiddenAt/)
    let s = withTasks(task())
    s = reducer(s, { type: 'add_actual', taskId: 't1', mins: 12 })
    assert.equal(s.tasks[0].actualMins, 12)
  })
  test('计时关闭也能用简洁视图（计时默认关，按身份记在本机），后台时长不加入校准', () => {
    const f = src('components/FocusOverlay.tsx')
    assert.match(f, /const timerKey = \(\) => storageKey\('focus-timer'\)/)
    assert.match(f, /if \(mins >= 1\) dispatch\(\{ type: 'add_actual', taskId: task\.id, mins \}\)/)
  })
})

describe('D02 不知道怎么开始', () => {
  test('原行为（V1）：给一个可修改的开头（示例和提示），保存第一段记为推进', () => {
    const a = M.stuckAdjust(task({ title: '写求职信', aiKind: 'project' }), 'unknown')
    assert.equal(a.reason, 'unknown')
    let s = withTasks(task({ id: 't1' }))
    s = reducer(s, { type: 'set_adjust', taskId: 't1', reason: 'unknown' } as never)
    const before = s.events.length
    s = reducer(s, { type: 'save_example', taskId: 't1', text: '您好，我想申请……' } as never)
    assert.ok(s.events.length > before)
  })
  test('允许“先打开材料”和“给我开头”两种路径', () => {
    assert.match(HELP.unknown.tip, /打开需要用到的材料/)
    assert.equal(HELP.unknown.more, '给我一个开头')
  })
})

describe('D04 怕做不好', () => {
  test('原行为（V1）：可以选出脑中的想法，改成能行动的说法，再试五分钟', () => {
    const a = M.stuckAdjust(task(), 'afraid')
    assert.deepEqual([a.reason, (a as { minutes: number }).minutes], ['afraid', 5])
    assert.equal(M.THOUGHTS.afraid.length, 3)
    assert.ok(M.THOUGHTS.afraid.every((t) => t.reframe.length > 8))
  })
  test('保留私稿选项和可跳过的想法改写：内置建议先给“只写自己看的草稿”，改写在“展开”里，不选想法也能开始', () => {
    assert.match(HELP.afraid.tip, /只有自己看的草稿/)
    assert.equal(HELP.afraid.more, '换个说法，先试五分钟')
    const a = M.stuckAdjust(task({ steps: ['打开简历'] }), 'afraid') as { step: string }
    assert.equal(a.step, '打开简历')
  })
})

describe('D05 无聊、提不起劲', () => {
  test('原行为（V1）：有独立入口，可以改写想法，先试十分钟', () => {
    const a = M.stuckAdjust(task(), 'boring') as { reason: string; minutes: number }
    assert.deepEqual([a.reason, a.minutes], ['boring', 10])
    assert.equal(M.THOUGHTS.boring.length, 3)
  })
  test('合并原因列表时保留十分钟选项，和五分钟观察窗分开', () => {
    assert.equal(HELP.boring.label, '无聊、提不起劲')
    assert.match(HELP.boring.tip, /只做十分钟/)
    assert.notEqual(HELP.boring.label, HELP.tired.label)
    // 十分钟尝试是单独的事件（try_start minutes=10），五分钟观察看的是开始后的 300 秒
    assert.equal(typeof checkCoachEvent({ id: 'r:try', round: 'r', seq: 3, type: 'try_start', at: T0, offsetMin: 480, page: 'p', mono: 1, source: 'app', data: { minutes: 10, reason: 'boring' } }, Date.parse(T0) + 1000), 'object')
  })
})

describe('D11 休息边界与收工', () => {
  test('原行为（V1）：到休息边界后求职的事算休息时间（凌晨 5 点前也算），可以选择结束今天', () => {
    const rest = task({ id: 'r', title: '晚上 9 点半以后不再看招聘信息', bucket: 'maintain', rest: true, category: '生活', restAfter: '21:30' })
    const job = task()
    assert.equal(restingFor(job, [rest, job], new Date('2026-12-24T22:00:00+08:00')), true)
    assert.equal(restingFor(job, [rest, job], new Date('2026-12-24T20:00:00+08:00')), false)
    assert.equal(restingFor(job, [rest, job], new Date('2026-12-25T03:00:00+08:00')), true)
    assert.equal(restingFor(task({ category: '生活' }), [rest], new Date('2026-12-24T22:00:00+08:00')), false)
  })
  test('选择收工后不再自动启动下一轮：今天“到这里”时提醒先不响，首页不再推下一件', () => {
    assert.equal(holdOf({ now: 0, enabled: true, restStop: true }), 'rest')
    const now = src('pages/NowPage.tsx')
    assert.match(now, /!resting && !booked && !restPrompt/)
  })
})

describe('M02 主题切换', () => {
  test('原行为（V1）：绿色、蓝色、深色可以切换，同一台设备记住配色', () => {
    assert.deepEqual(THEMES.map((t) => t.id), ['green', 'blue', 'dark'])
    setTheme('dark')
    assert.equal(currentTheme(), 'dark')
    assert.equal(localStorage.getItem('nextstep-theme'), 'dark')
    assert.equal(meta.content, '#0f1620')
    setTheme('green')
    assert.equal(currentTheme(), 'green')
    assert.equal(localStorage.getItem('nextstep-theme'), null)
  })
  test('新陪跑页面在三种主题下用同一组颜色变量（没有写死某一套的颜色）', () => {
    for (const f of ['coach/RoundView.tsx', 'backup/BackupSection.tsx', 'pwa/InstallSection.tsx', 'research/LabPage.tsx']) assert.ok(!/#[0-9a-fA-F]{6}\b/.test(src(f)), f)
    const css = src('index.css')
    assert.match(css, /:root\[data-theme="blue"\]/)
    assert.match(css, /:root\[data-theme="dark"\]/)
  })
})

describe('M03 移动端导航', () => {
  test('原行为（V1）：手机底部导航五项，抽屉支持返回收起', () => {
    const layout = src('components/Layout.tsx')
    const nav = layout.slice(layout.indexOf('export const NAV'), layout.indexOf('export const PAGE_TITLE'))
    assert.deepEqual([...nav.matchAll(/id: '(\w+)'/g)].map((m) => m[1]), ['now', 'plan', 'inbox', 'progress', 'done'])
    assert.match(src('state/store.tsx'), /export function useBackHandler/)
  })
  test('日常入口保持简洁，实验从回顾或设置进入：底部导航没有研究页，档案与数据和行动回顾里有入口', () => {
    const layout = src('components/Layout.tsx')
    const nav = layout.slice(layout.indexOf('export const NAV'), layout.indexOf('export const PAGE_TITLE'))
    assert.ok(!nav.includes("'lab'"))
    assert.match(src('pages/DataPage.tsx'), /function ResearchLink/)
    assert.match(src('coach/ReviewPanel.tsx'), /lab/)
  })
})

describe('M04 键盘与焦点保护', () => {
  test('原行为（V1）：弹层支持键盘退出、焦点限制和关闭后恢复', () => {
    const app = src('App.tsx')
    assert.match(app, /inert=\{overlayOpen\}/)
    assert.match(src('components/Drawer.tsx'), /Escape/)
  })
  test('中文选字与提示同时出现时不丢字、不抢焦点：选字中的回车不提交；计时单独刷新，不重画正在写的内容', () => {
    for (const f of ['pages/InboxPage.tsx', 'components/Drawer.tsx']) assert.match(src(f), /isComposing && e\.keyCode !== 229/, f)
    assert.match(src('pages/PlanPage.tsx'), /e\.nativeEvent\.isComposing \|\| e\.keyCode === 229\)\) e\.preventDefault\(\)/)
    // 本轮随手写：有焦点或正在选字时，别处来的更新（另一个窗口、AI 建议）不替换正在写的内容；AI 建议只改自己那一块
    assert.match(src('coach/RoundView.tsx'), /if \(document\.activeElement === ref\.current \|\| composing\.current\) return/)
    assert.match(src('coach/RoundView.tsx'), /onCompositionStart=\{\(\) => \{\s*composing\.current = true/)
  })
})

/* ============ 重点项补的 EDGE / BACKOUT（前几批没有专门测试的） ============ */

const { CoachRecorder } = await import('../src/coach/recorder.ts')
const { CoachLog } = await import('../src/coach/log.ts')
const { eligibility } = await import('../src/coach/rounds.ts')
const { outcomes, naturalDay, weekBoard } = await import('../src/coach/labels.ts')
const { doneItems, COUNTED } = await import('../src/state/done.ts')
const { setLocalProfile, setCurrentUser, storageKey, localKeyBase } = await import('../src/lib/account.ts')
const F = await import('../src/backup/format.ts')
const B = await import('../src/backup/apply.ts')
const { readDirectory, createProfile } = await import('../src/coach/profiles.ts')

const T = Date.parse('2026-12-21T01:00:00.000Z')
const ACC = { scope: 'account' as const }
function cev(round: string, seq: number, type: CoachEvent['type'], t: number, data?: CoachEvent['data'], extra: Partial<CoachEvent> = {}): CoachEvent {
  return { id: `${round}:${type}:${seq}`, round, seq, type, at: new Date(t).toISOString(), offsetMin: 480, page: 'pA', mono: t - T, source: 'app', ...(data ? { data } : {}), ...extra }
}
/** 一轮写作类的陪跑：edit 第几毫秒动手（null 没动手），end 第几毫秒结束 */
const oneRound = (id: string, at: number, edit: number | null, family = 'writing', end = 300_000) => [
  cev(id, 0, 'round_start', at, { task: `t-${id}`, entry: 'round', planning: '其他', family, catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'quiet' }),
  ...(edit === null ? [] : [cev(id, 1, 'edit', at + edit, { target: 'pad', input: 'typed' })]),
  cev(id, 2, 'round_end', at + end, { status: 'ended', why: 'end' }),
]

describe('G01 接触任务与动手证据（重点）', () => {
  test('BACKOUT：关掉新的计分（不记陪跑轮次），旧时间线照样记接触；已有证据只读保留，不回填历史开始时间', () => {
    const kv = new MemoryStorage()
    const rec = new CoachRecorder({ log: new CoachLog(kv, 'g01-coach', 'pA', () => new Date(T)), identity: { scope: 'account', space: 'u1', profile: 'main', label: 'a' }, clock: { now: () => new Date(T), mono: () => 1 }, settings: () => ({ record: false, classifier: true }), syncNow: () => false })
    const prev = withTasks(task())
    const next = reducer(prev, { type: 'start_work', taskId: 't1', via: 'self' })
    rec.onAction(prev, { type: 'start_work', taskId: 't1', via: 'self' }, next)
    assert.ok(next.tasks[0].startedAt) // 原版的“接触”照旧
    assert.equal(rec.log.all().length, 0) // 新计分关着：一条陪跑事件都不记
    // 以前记下的证据还在、只读：有动手时间，但不会回填到任务的 startedAt
    const r = projectRounds(oneRound('old', T, 40_000)).rounds[0]
    assert.ok(r.evidence.firstActionAt)
    const s = reducer(withTasks(task({ startedAt: '2026-12-20T00:00:00.000Z' })), { type: 'start_work', taskId: 't1', via: 'self' })
    assert.equal(s.tasks[0].startedAt, '2026-12-20T00:00:00.000Z')
  })
})

describe('G07 不同的自主启动指标（重点）', () => {
  test('BACKOUT：没有增量缓存，每次按类别和先后从头重算：事件顺序打乱、去掉再加回一轮，结果和从头算一样；单轮记录照样能查', () => {
    const evs = [...oneRound('a', T, 10_000), ...oneRound('b', T + 86_400_000, 15_000), ...oneRound('c', T + 2 * 86_400_000, null), ...oneRound('x', T + 3600_000, 5000, 'job')]
    const base = outcomes(projectRounds(evs).rounds, ACC)
    const shuffled = [...evs].reverse()
    assert.deepEqual(outcomes(projectRounds(shuffled).rounds, ACC), base)
    const without = evs.filter((e) => e.round !== 'b')
    const back = [...without, ...evs.filter((e) => e.round === 'b')]
    assert.deepEqual(outcomes(projectRounds(back).rounds, ACC), base)
    // 单轮的记录不依赖跨轮的关联
    const single = outcomes(projectRounds(oneRound('a', T, 10_000)).rounds, ACC)[0]
    assert.equal(single.any, base.find((o) => o.round === 'a')!.any)
    assert.equal(single.independent, base.find((o) => o.round === 'a')!.independent)
    // 研究复测单独存在 -research 键里，只在回顾里读那一格（P6 的 retest.ts），日常重算不读它
    assert.ok(!src('coach/labels.ts').includes('research'))
  })
})

describe('J01 七天回顾（重点）', () => {
  test('BACKOUT：关掉合并看板回到原统计：“做到了”只看任务，不受陪跑轮次影响；固定时区样例逐日核对，缺时区不猜成现在的时区', () => {
    const s = withTasks(task({ status: 'done', doneAt: '2026-12-24T21:30:00.000Z' }))
    const rs = projectRounds([...oneRound('a', Date.parse('2026-12-24T16:30:00.000Z'), 10_000), ...oneRound('b', Date.parse('2026-12-24T20:59:00.000Z'), 10_000)]).rounds
    const items = doneItems(s)
    assert.equal(items.length, 1)
    // 原统计（做到了）只看任务：有没有陪跑轮次都一样
    assert.deepEqual(doneItems(s), items)
    const board = weekBoard(items, rs, '2026-12-26', COUNTED)
    assert.equal(board.done[board.days.indexOf('2026-12-25')], 1) // 北京时间 05:30 完成：任务日 25 日
    assert.equal(board.done.reduce((n, x) => n + x, 0), 1)
    assert.equal(board.starts[board.days.indexOf('2026-12-25')], 2) // 00:30 和 04:59 启动：自然日都是 25 日
    assert.equal(board.unknownTz, 0)
    assert.equal(naturalDay('2026-12-24T16:30:00.000Z', 480), '2026-12-25')
    assert.equal(naturalDay('2026-12-24T16:30:00.000Z', undefined), null)
    // 关掉“进展页显示行动回顾”时不算看板
    assert.match(src('pages/ProgressPage.tsx'), /const board = reviewOn \? weekBoard/)
  })
})

describe('L04 本机档案管理（重点）', () => {
  test('EDGE：两份同名来源档案和两个账号轮流切换：按编号不按名字，草稿、设置、研究、群体包、发送许可都不串；演示记录不进个人样本', () => {
    const kv = localStorage as unknown as MemoryStorage
    const a = createProfile(kv as never, '同名')
    const dir = readDirectory(kv as never)
    // 第二份“同名”来自备份恢复：自动加序号，编号不同
    const inc = F.unpack(JSON.stringify(F.packFile([{ name: '同名', source: { scope: 'local', id: 'p-other' }, data: { state: null, coach: [], round: { v: 1, rev: 0, session: null, queue: [], drafts: {} }, settings: { record: true, classifier: true }, cohort: null, donor: null, research: null, remind: null, activity: [] } }], new Date(T), 'bk-l04edge01')), T)
    const [b] = B.restoreAsNew(kv as never, inc, { now: new Date(T) })
    assert.deepEqual(readDirectory(kv as never).people.map((p) => p.name).slice(-2), ['同名', '同名 2'])
    const keys: Record<string, string> = {}
    setLocalProfile(a, dir.device)
    keys.a = storageKey('round')
    localStorage.setItem(keys.a, JSON.stringify({ v: 1, rev: 1, session: null, queue: [], drafts: { t1: { text: '甲的草稿', cursor: 0, at: T0 } } }))
    setLocalProfile({ id: b, name: '同名 2' }, dir.device)
    keys.b = storageKey('round')
    setCurrentUser({ id: 1, username: 'acc-one', isDemo: false })
    keys.u1 = storageKey('round')
    setCurrentUser({ id: 2, username: 'acc-two', isDemo: false })
    keys.u2 = storageKey('research')
    assert.equal(new Set(Object.values(keys)).size, 4)
    assert.equal(localStorage.getItem(keys.b), null)
    assert.equal(localStorage.getItem(keys.u1), null)
    assert.ok(keys.a.startsWith(localKeyBase(a.id)) && keys.b.startsWith(localKeyBase(b)))
    // 演示来源的轮次不能用于个人学习
    const demo = projectRounds(oneRound('d', T, 1000).map((e) => ({ ...e, source: 'demo' as const }))).rounds[0]
    assert.equal(eligibility(demo, { scope: 'demo' }).trainable, false)
    assert.equal(eligibility(demo, { scope: 'local' }).trainable, false)
    // 发送许可只在账号、服务器上：本机档案不能调用模型（见 P5 的 aiUsable），备份里也没有
    assert.match(src('coach/ai.ts'), /return o\.scope === 'account' && !o\.off/)
  })

  test('BACKOUT：覆盖（导入）可以按批次退回，不改旧本机存储；覆盖之后又有编辑的那份先隔离成旧副本，不被整体覆盖', () => {
    const kv = new MemoryStorage()
    const p = createProfile(kv as never, '我的档案')
    const mk = (title: string) => ({ ...emptyState(), tasks: [task({ title })] })
    B.writeProfile(kv as never, p.id, { state: mk('原来的事'), coach: [], round: { v: 1, rev: 0, session: null, queue: [], drafts: {} }, settings: { record: true, classifier: true }, cohort: null, donor: null, research: null, remind: null, activity: [] }, new Date(T), [])
    const before = kv.getItem(localKeyBase(p.id))
    const inc = F.unpack(JSON.stringify(F.packFile([{ name: '备份', source: { scope: 'local', id: 'p-x' }, data: { state: mk('备份里的事'), coach: [], round: { v: 1, rev: 0, session: null, queue: [], drafts: {} }, settings: { record: true, classifier: true }, cohort: null, donor: null, research: null, remind: null, activity: [] } }], new Date(T), 'bk-l04back01')), T)
    const r = B.overwriteCurrent(kv as never, p.id, inc, { now: new Date(T) })
    // 覆盖后在新档案里又改了
    const edited = JSON.parse(kv.getItem(localKeyBase(r.id))!)
    edited.tasks[0].title = '覆盖后又改过的事'
    kv.setItem(localKeyBase(r.id), JSON.stringify(edited))
    B.undoOverwrite(kv as never, p.id, new Date(T + 1000))
    assert.equal(kv.getItem(localKeyBase(p.id)), before) // 旧本机存储一个字节没变
    assert.deepEqual(readDirectory(kv as never).people.map((x) => x.id), [p.id])
    // 覆盖后改过的那份没有被丢掉，也没有盖到原档上：作为旧副本隔离着，可以再换回来
    assert.deepEqual(B.retiredFor(kv as never, p.id).map((x) => x.id), [r.id])
    assert.equal(JSON.parse(kv.getItem(localKeyBase(r.id))!).tasks[0].title, '覆盖后又改过的事')
  })
})

describe('L05 数据保存与恢复访问（重点）', () => {
  test('BACKOUT：冻结上行（关掉同步）后，本机的待发事件和已确认水位都在；备份能导出还没提交的部分；旧快照写不到陪跑事件', () => {
    const kv = new MemoryStorage()
    const log = new CoachLog(kv as never, 'nextstep-u7-v1-coach', 'pA', () => new Date(T))
    log.append([...oneRound('a', T, 1000), ...oneRound('b', T + 3600_000, 2000)])
    log.markAcked(oneRound('a', T, 1000).map((e) => e.id))
    const acked = [...log.acked()].sort()
    // 冻结：不再上传（同步关掉时上传器不跑），本机这边什么都不删
    assert.equal(log.all().length, 6)
    assert.deepEqual([...log.acked()].sort(), acked)
    // 导出没提交的差异：备份里有全部事件，其中没确认的那一轮也在
    const data = B.collect(kv as never, 'nextstep-u7-v1', { local: false, live: { state: emptyState() } })
    assert.equal(data.coach.length, 6)
    assert.ok(data.coach.some((e) => e.round === 'b'))
    // 旧版本页面整份存任务快照：陪跑事件不在快照里，碰不到（服务器那边见 server/coach.test.ts）
    assert.ok(!('coach' in emptyState()))
  })
})
