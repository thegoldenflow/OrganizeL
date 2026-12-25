/*
 * 整合 P1：身份与事件（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md：
 *   B09 任务分类、G01 接触与动手证据、L01/L04 身份隔离与本机档案、L02 演示排除、
 *   L05 保存与同步范围、L06 多窗口写入、L07 只用可核实的轮次、L13 清空当前档案。
 * 数据库那一侧（账号对不上拒收、按编号去重、旧版本页面存快照碰不到陪跑事件、管理命令不改归属）在 server/coach.test.ts。
 * 全部是虚构数据。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

/* ---------- 浏览器环境的替身 ---------- */

class MemoryStorage {
  map = new Map<string, string>()
  /** 设了以后，写入超过这么多字就抛空间不足 */
  quota = Infinity
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null
  }
  setItem(k: string, v: string) {
    const size = [...this.map].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0) + String(v).length
    if (size > this.quota) {
      const e = new Error('quota')
      e.name = 'QuotaExceededError'
      throw e
    }
    this.map.set(k, String(v))
  }
  removeItem(k: string) {
    this.map.delete(k)
  }
  clear() {
    this.map.clear()
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null
  }
  get length() {
    return this.map.size
  }
}
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
;(globalThis as { window?: unknown }).window ??= globalThis

const { classify, familyFromTitle } = await import('../src/coach/category.ts')
const { newTracker, trackInput } = await import('../src/coach/evidence.ts')
const { planForAction, planInput, planReport, planEnd, primeInput, STALE_MS } = await import('../src/coach/actions.ts')
const { projectRounds, eligibility, byFamily, taskOverride, dedupe } = await import('../src/coach/rounds.ts')
const { CoachLog } = await import('../src/coach/log.ts')
const { CoachRecorder } = await import('../src/coach/recorder.ts')
const { CoachUploader } = await import('../src/coach/upload.ts')
const { createProfile, renameProfile, readDirectory, wipePrefix, nameProblem } = await import('../src/coach/profiles.ts')
const { setCurrentUser, setLocalProfile, storageKey, isLocalProfile } = await import('../src/lib/account.ts')
const { loadState, saveState, emptyState } = await import('../src/data/seed.ts')
const { createSync, bootDevice, readConflictCopy } = await import('../src/lib/sync.ts')
const { record, flushActivityNow, forgetActivityQueue, stamp } = await import('../src/lib/activity.ts')
const { reducer } = await import('../src/state/reducer.ts')

type State = ReturnType<typeof emptyState>
type Task = State['tasks'][number]
type CoachEvent = import('../src/coach/types.ts').CoachEvent
type Ctx = import('../src/coach/actions.ts').Ctx
type OpenRound = import('../src/coach/actions.ts').OpenRound

const sample = (name: string) => JSON.parse(readFileSync(new URL(`./baseline/samples/${name}.json`, import.meta.url), 'utf8'))

const T0 = Date.parse('2026-12-20T02:00:00.000Z') // 北京时间 10:00

function task(id: string, title: string, category: Task['category'], extra: Partial<Task> = {}): Task {
  return { id, title, category, bucket: 'plan', stageId: 's1', status: 'todo', order: 0, createdAt: new Date(T0 - 86400000).toISOString(), ...extra } as Task
}

function stateWith(tasks: Task[], focus?: string): State {
  const stage = { id: 's1', title: '当前阶段', outcome: '做完这几件', status: 'current' as const }
  return { ...emptyState(), stages: [stage], tasks, focusTaskId: focus ?? tasks[0]?.id ?? null }
}

/** 测试用的上下文：时间、页面、轮次编号都可控 */
function ctxAt(ms: number, over: Partial<Ctx> = {}): Ctx {
  let n = 0
  return {
    now: new Date(ms),
    page: 'pA',
    mono: ms - T0,
    source: 'app',
    tz: 'Asia/Shanghai',
    newRoundId: () => `r${ms}-${n++}`,
    override: () => null,
    classifier: true,
    sync: false,
    busyElsewhere: () => false,
    ...over,
  }
}

/** 依次跑一串 V1 操作，收集陪跑事件 */
function run(state: State, steps: { at: number; action: Parameters<typeof reducer>[1]; ctx?: Partial<Ctx> }[], open: OpenRound[] = []) {
  const events: CoachEvent[] = []
  let s = state
  for (const st of steps) {
    const next = reducer(s, st.action)
    const p = planForAction(open, s, st.action, next, ctxAt(st.at, st.ctx))
    open = p.open
    events.push(...p.events)
    s = next
  }
  return { events, open, state: s }
}

/* ======================================================================== */

describe('B09 训练分类和规划分类分开', () => {
  test('按标题的规则、按规划分类对应、本人选的、未知', () => {
    assert.deepEqual(classify('改简历的项目经历', '求职', null), { family: 'job', source: 'rule', version: 'family.1' })
    assert.equal(classify('修复登录接口的 bug', '个人项目', null).family, 'code')
    assert.equal(classify('写一篇周报', '其他', null).family, 'writing')
    assert.deepEqual(classify('第三章', '学习', null), { family: 'study', source: 'planning', version: 'family.1' })
    // 个人项目没有可靠对应：未知，不硬猜成“其他”
    assert.deepEqual(classify('做个人网站', '个人项目', null), { family: 'unknown', source: 'none', version: 'family.1' })
    assert.deepEqual(classify('做个人网站', '个人项目', 'code'), { family: 'code', source: 'manual', version: 'family.1' })
    assert.equal(familyFromTitle('随便想想'), null)
  })

  test('回退：关掉分类器只用本人选的，规划分类照旧保存在轮次里', () => {
    assert.equal(classify('改简历', '求职', null, false).family, 'unknown')
    assert.equal(classify('改简历', '求职', 'writing', false).family, 'writing')
    const t = task('t1', '改简历', '求职')
    const { events } = run(stateWith([t]), [{ at: T0, action: { type: 'start_work', taskId: 't1', via: 'self' }, ctx: { classifier: false } }])
    const r = projectRounds(events).rounds[0]
    assert.equal(r.category.family, 'unknown')
    assert.equal(r.planning, '求职')
    assert.deepEqual(eligibility(r, { scope: 'account' }).reasons.includes('unknown_category'), true)
  })

  test('EDGE：同一个“个人项目”一轮编程一轮写作，分属两段训练历史，规划只算一件；改名不重分旧轮；明确更正历史时两边一起重算', () => {
    const t = task('t-site', '做个人网站', '个人项目')
    const s0 = stateWith([t])
    // 第一轮：本人选了编程
    const a = run(s0, [
      { at: T0, action: { type: 'start_work', taskId: 't-site', via: 'self' }, ctx: { override: () => 'code' } },
      { at: T0 + 60_000, action: { type: 'complete_task', taskId: 't-site' } },
    ])
    // 撤销完成（回到没做完），之后改名、换成写作再做一轮
    const s1 = reducer(stateWith([{ ...t, title: '给个人网站写介绍' }]), { type: 'set_focus', taskId: 't-site' })
    const b = run(s1, [{ at: T0 + 3_600_000, action: { type: 'start_work', taskId: 't-site', via: 'self' }, ctx: { override: () => 'writing' } }])
    const events = [...a.events, ...b.events]
    const { rounds } = projectRounds(events)
    assert.equal(rounds.length, 2)
    const fam = byFamily(rounds)
    assert.equal(fam.get('code')?.length, 1)
    assert.equal(fam.get('writing')?.length, 1)
    // 规划里还是一件事
    assert.equal(new Set(rounds.map((r) => r.task)).size, 1)
    assert.equal(s1.tasks.length, 1)
    // 改名不重分：第一轮仍是开始时的编程
    assert.equal(rounds[0].category.family, 'code')

    // 明确更正历史：第一轮其实也是写作
    const fix: CoachEvent = { id: 'cat-x', round: rounds[0].id, seq: 0, type: 'category_fix', at: new Date(T0 + 7_200_000).toISOString(), offsetMin: 480, page: 'pA', mono: 1, source: 'app', data: { task: 't-site', family: 'writing', scope: 'history' } }
    const after = projectRounds([...events, fix]).rounds
    const fam2 = byFamily(after)
    assert.equal(fam2.get('code'), undefined)
    assert.equal(fam2.get('writing')?.length, 2)
    assert.equal(after[0].category.source, 'manual')
  })

  test('本人对这件事的选择（current）只影响之后开始的轮次', () => {
    const evts: CoachEvent[] = [
      { id: 'c1', round: 'task-t1', seq: 0, type: 'category_fix', at: '2026-12-20T02:00:00.000Z', offsetMin: 480, page: 'pA', mono: 0, source: 'app', data: { task: 't1', family: 'code', scope: 'current' } },
      { id: 'c2', round: 'task-t1', seq: 0, type: 'category_fix', at: '2026-12-20T03:00:00.000Z', offsetMin: 480, page: 'pA', mono: 0, source: 'app', data: { task: 't1', family: 'writing', scope: 'current' } },
    ]
    assert.equal(taskOverride(evts, 't1'), 'writing')
    assert.equal(taskOverride(evts, 't2'), null)
  })
})

describe('G01 接触和动手证据', () => {
  test('有效编辑：自己敲够 4 个字、至少 3 种；粘贴、删字、按住一个键都不算', () => {
    const t = newTracker('')
    assert.equal(trackInput(t, 'typed', 'a'), false)
    assert.equal(trackInput(t, 'typed', 'ab'), false)
    assert.equal(trackInput(t, 'typed', 'abc'), false)
    assert.equal(trackInput(t, 'typed', 'abcd'), true)

    const same = newTracker('')
    for (const v of ['a', 'aa', 'aaa', 'aaaa', 'aaaaa']) trackInput(same, 'typed', v)
    assert.equal(trackInput(same, 'typed', 'aaaaaa'), false)

    const paste = newTracker('')
    assert.equal(trackInput(paste, 'paste', '一大段粘贴进来的文字'), false)
    assert.equal(trackInput(paste, 'other', '一大段粘贴进来的文'), false) // 删字
    assert.equal(paste.typed.length, 0)

    // 输入法选字：一次上屏几个汉字
    const ime = newTracker('')
    assert.equal(trackInput(ime, 'ime', '我先写'), false)
    assert.equal(trackInput(ime, 'ime', '我先写一句'), true)

    // 长句两头各敲一个字：中间没动过的字不算
    const long = newTracker('这是一段已经写好的很长的句子内容')
    assert.equal(trackInput(long, 'typed', '甲这是一段已经写好的很长的句子内容'), false)
    assert.equal(trackInput(long, 'typed', '甲这是一段已经写好的很长的句子内容乙'), false)
    assert.deepEqual(long.typed, ['甲', '乙'])
  })

  test('EDGE：只点卡住、生成草稿、程序填入后结束：接触有，动手未知；之后明确说动手了才多一条自报', () => {
    const t = task('t-call', '给房东打电话', '生活', { steps: ['找到号码', '打过去'] })
    const s = stateWith([t])
    const a = run(s, [
      { at: T0, action: { type: 'start_work', taskId: 't-call', via: 'stuck' } },
      { at: T0 + 1000, action: { type: 'set_energy', energy: 'low', via: 'stuck', taskId: 't-call' } },
    ])
    let open = a.open
    // 系统填入示例（程序写入，没有 input 事件）：只在输入框拿到焦点时记下基准
    open = primeInput(open, 't-call', 'example', '你好，我想问一下……')
    // 进入简洁视图：再开始一次也不另开一轮
    const b = run(a.state, [{ at: T0 + 2000, action: { type: 'start_work', taskId: 't-call', via: 'self' } }], open)
    open = b.open
    let events = [...a.events, ...b.events]
    let r = projectRounds(events).rounds
    assert.equal(r.length, 1)
    assert.equal(r[0].evidence.contact, true)
    assert.equal(r[0].evidence.started, 'unknown')
    assert.equal(r[0].evidence.helpCount, 1)
    assert.deepEqual(r[0].evidence.helpReasons, ['tired'])

    // 明确说“我已经动手了”
    const rep = planReport(open, 't-call', ctxAt(T0 + 120_000))
    events = [...events, ...rep.events]
    // 再说一次不重复记
    assert.equal(planReport(rep.open, 't-call', ctxAt(T0 + 130_000)).events.length, 0)
    r = projectRounds(events).rounds
    assert.equal(r[0].evidence.started, 'yes')
    assert.equal(r[0].evidence.startSource, 'self_report')
    assert.equal(r[0].evidence.firstActionAt, new Date(T0 + 120_000).toISOString())
  })

  test('AI 草稿打开后：粘贴只留痕，自己敲够字才算有效编辑；没先记下基准的第一次输入只当基准', () => {
    const t = task('t-cv', '改简历', '求职')
    const a = run(stateWith([t]), [
      { at: T0, action: { type: 'start_work', taskId: 't-cv', via: 'ai' } },
      { at: T0 + 1000, action: { type: 'draft_ready', taskId: 't-cv', artifactId: 'a1', draft: { title: '简历', kind: 'doc', note: '', after: 'AI 写好的一大段草稿' } as never } },
    ])
    let open = primeInput(a.open, 't-cv', 'artifact', 'AI 写好的一大段草稿')
    const evs: CoachEvent[] = [...a.events]
    const step = (kind: 'typed' | 'paste' | 'ime', value: string, at: number) => {
      const p = planInput(open, 't-cv', 'artifact', kind, value, ctxAt(at))
      open = p.open
      evs.push(...p.events)
    }
    step('paste', 'AI 写好的一大段草稿粘贴的内容', T0 + 2000)
    assert.equal(projectRounds(evs).rounds[0].evidence.started, 'unknown')
    assert.equal(projectRounds(evs).rounds[0].evidence.pasted, true)
    step('typed', 'AI 写好的一大段草稿粘贴的内容我', T0 + 3000)
    step('typed', 'AI 写好的一大段草稿粘贴的内容我负', T0 + 4000)
    step('typed', 'AI 写好的一大段草稿粘贴的内容我负责', T0 + 5000)
    assert.equal(projectRounds(evs).rounds[0].evidence.started, 'unknown')
    step('typed', 'AI 写好的一大段草稿粘贴的内容我负责过', T0 + 6000)
    const r = projectRounds(evs).rounds[0]
    assert.equal(r.evidence.started, 'yes')
    assert.equal(r.evidence.startSource, 'edit')
    assert.equal(r.evidence.aiDraft, true)
    assert.equal(evs.filter((e) => e.type === 'edit').length, 1)

    // 没先记下基准：第一次输入只当基准
    const fresh = run(stateWith([t]), [{ at: T0, action: { type: 'start_work', taskId: 't-cv', via: 'self' } }])
    const p = planInput(fresh.open, 't-cv', 'note', 'typed', '一段已经在框里的很长的内容加一个字', ctxAt(T0 + 1000))
    assert.equal(p.events.length, 0)
  })

  test('勾掉一步、确认小步都算明确自报（只记第一次）', () => {
    const t = task('t-s', '整理衣柜', '生活', { steps: ['拿出冬衣', '叠好', '放回去'] })
    const { events } = run(stateWith([t]), [
      { at: T0, action: { type: 'start_work', taskId: 't-s', via: 'self' } },
      { at: T0 + 30_000, action: { type: 'toggle_step', taskId: 't-s', index: 0 } },
      { at: T0 + 60_000, action: { type: 'toggle_step', taskId: 't-s', index: 1 } },
    ])
    assert.equal(events.filter((e) => e.type === 'self_report').length, 1)
    const r = projectRounds(events).rounds[0]
    assert.equal(r.evidence.started, 'yes')
    assert.equal(r.evidence.startSource, 'self_report')
  })

  test('旧的接触日志（V1 activity，包括第一次点“卡住了”记的 work_started）不会变成轮次或训练样本', () => {
    const existing = sample('v1-existing')
    const activity = existing.activity as unknown[]
    assert.ok(activity.some((a) => (a as { type: string; data?: { via?: string } }).type === 'work_started' && (a as { data?: { via?: string } }).data?.via === 'stuck'))
    const { rounds } = projectRounds(activity)
    assert.equal(rounds.length, 0)
    assert.equal(dedupe(activity).events.length, 0)
  })
})

describe('一轮的开始和结束（V1 操作 → 陪跑事件）', () => {
  const t1 = task('t1', '写求职信', '求职')
  const t2 = task('t2', '复习第三章', '学习')

  test('同一件事再开始不另开一轮；隔了 30 分钟以上再开始，旧的一轮按离开结束', () => {
    const s = stateWith([t1])
    const a = run(s, [
      { at: T0, action: { type: 'start_work', taskId: 't1', via: 'self' } },
      { at: T0 + 60_000, action: { type: 'start_work', taskId: 't1', via: 'focus' } },
    ])
    assert.equal(a.events.filter((e) => e.type === 'round_start').length, 1)
    const b = run(a.state, [{ at: T0 + 60_000 + STALE_MS + 1, action: { type: 'start_work', taskId: 't1', via: 'self' } }], a.open)
    const rounds = projectRounds([...a.events, ...b.events]).rounds
    assert.equal(rounds.length, 2)
    assert.equal(rounds[0].status, 'left')
    assert.equal(b.events.find((e) => e.type === 'round_end')?.data?.why, 'restart')
  })

  test('完成任务结束这一轮；撤销完成追加一条更正，原来那条留着', () => {
    const { events } = run(stateWith([t1]), [
      { at: T0, action: { type: 'start_work', taskId: 't1', via: 'self' } },
      { at: T0 + 60_000, action: { type: 'complete_task', taskId: 't1' } },
    ])
    let r = projectRounds(events).rounds[0]
    assert.equal(r.status, 'completed')
    assert.equal(r.completedTask, true)
    const done = events.find((e) => e.type === 'task_complete')!
    const undo: CoachEvent = { ...done, id: `${r.id}:undo`, seq: 99, type: 'complete_undo', corrects: done.id, data: undefined }
    r = projectRounds([...events, undo]).rounds[0]
    assert.equal(r.completedTask, false)
    assert.equal(r.status, 'completed')
  })

  test('换了当前行动、把事情挪到稍后：原来那件的这一轮按离开结束', () => {
    const s = stateWith([t1, t2], 't1')
    const { events } = run(s, [
      { at: T0, action: { type: 'start_work', taskId: 't1', via: 'self' } },
      { at: T0 + 1000, action: { type: 'set_focus', taskId: 't2' } },
      { at: T0 + 2000, action: { type: 'start_work', taskId: 't2', via: 'self' } },
      { at: T0 + 3000, action: { type: 'move', id: 't2', bucket: 'later' } },
    ])
    const rounds = projectRounds(events).rounds
    assert.deepEqual(
      rounds.map((r) => [r.task, r.status]),
      [
        ['t1', 'left'],
        ['t2', 'left'],
      ],
    )
  })

  test('L06：另一个还开着的窗口正在陪跑这件事时，这里不另开一轮', () => {
    const { events, open } = run(stateWith([t1]), [{ at: T0, action: { type: 'start_work', taskId: 't1', via: 'stuck' }, ctx: { busyElsewhere: () => true } }])
    assert.equal(events.length, 0)
    assert.equal(open.length, 0)
    const p = planForAction([], stateWith([t1]), { type: 'start_work', taskId: 't1', via: 'self' }, stateWith([t1]), ctxAt(T0, { busyElsewhere: () => true }))
    assert.equal(p.blocked, 't1')
  })

  test('关页面：30 分钟内还有动静的按中断结束，早就没动静的按离开结束', () => {
    const a = run(stateWith([t1, t2]), [
      { at: T0, action: { type: 'start_work', taskId: 't1', via: 'self' } },
      { at: T0 + STALE_MS, action: { type: 'start_work', taskId: 't2', via: 'self' } },
    ])
    const end = planEnd(a.open, null, 'interrupted', 'page', ctxAt(T0 + STALE_MS + 60_000))
    const rounds = projectRounds([...a.events, ...end.events]).rounds
    assert.deepEqual(
      rounds.map((r) => [r.task, r.status]),
      [
        ['t1', 'left'],
        ['t2', 'interrupted'],
      ],
    )
  })
})

describe('L02、L07 只用可核实的轮次', () => {
  const base = (over: Partial<CoachEvent> = {}): CoachEvent[] => [
    { id: 'r1:start', round: 'r1', seq: 0, type: 'round_start', at: '2026-12-20T02:00:00.000Z', offsetMin: 480, page: 'pA', mono: 0, source: 'app', data: { task: 't1', entry: 'self', planning: '求职', family: 'job', catSource: 'rule', catVersion: 'family.1', sync: false }, ...over },
    { id: 'r1:report', round: 'r1', seq: 1, type: 'self_report', at: '2026-12-20T02:01:00.000Z', offsetMin: 480, page: 'pA', mono: 60000, source: over.source ?? 'app', data: { via: 'button' } },
    { id: 'r1:end', round: 'r1', seq: 2, type: 'round_end', at: '2026-12-20T02:05:00.000Z', offsetMin: 480, page: 'pA', mono: 300000, source: over.source ?? 'app', data: { status: 'left', why: 'switch' } },
  ]

  test('结束了、分类已知、来自应用的轮次可以用；演示账号、演示来源都不能用', () => {
    const r = projectRounds(base()).rounds[0]
    assert.deepEqual(eligibility(r, { scope: 'account' }), { trainable: true, reasons: [] })
    assert.deepEqual(eligibility(r, { scope: 'local' }), { trainable: true, reasons: [] })
    assert.deepEqual(eligibility(r, { scope: 'demo' }).reasons, ['demo'])
    const demo = projectRounds(base({ source: 'demo' })).rounds[0]
    assert.deepEqual(eligibility(demo, { scope: 'account' }).reasons, ['demo'])
  })

  test('没结束、中途看不到、钟表倒退、两份内容冲突的都不能用', () => {
    const evs = base()
    assert.deepEqual(eligibility(projectRounds(evs.slice(0, 2)).rounds[0], { scope: 'account' }).reasons, ['open'])
    const cut = [...evs.slice(0, 2), { ...evs[2], data: { status: 'interrupted', why: 'page' } }]
    assert.deepEqual(eligibility(projectRounds(cut).rounds[0], { scope: 'account' }).reasons, ['interrupted'])
    const back = [evs[0], { ...evs[1], at: '2026-12-20T01:59:00.000Z' }, evs[2]]
    assert.ok(eligibility(projectRounds(back).rounds[0], { scope: 'account' }).reasons.includes('clock_back'))
    const twice = [...evs, { ...evs[2], page: 'pB', data: { status: 'completed', why: 'complete' } }]
    const p = projectRounds(twice)
    assert.deepEqual(p.conflicts, ['r1:end'])
    assert.ok(eligibility(p.rounds[0], { scope: 'account' }).reasons.includes('conflict'))
  })

  test('同一条写两遍、键的先后不同（数据库读回来会重排）都只算一条，不算冲突', () => {
    const evs = base()
    const reordered = { ...evs[0], page: 'pB', mono: 5, data: Object.fromEntries(Object.entries(evs[0].data!).reverse()) }
    const p = projectRounds([...evs, reordered])
    assert.deepEqual(p.conflicts, [])
    assert.equal(p.rounds[0].events, 3)
  })
})

describe('L06 本机记录：几个窗口一起写不互相覆盖', () => {
  beforeEach(() => {
    storage.clear()
    storage.quota = Infinity
  })
  const ev = (id: string, round = 'r1', at = '2026-12-20T02:00:00.000Z'): CoachEvent => ({ id, round, seq: 0, type: 'help_request', at, offsetMin: 480, page: 'x', mono: 0, source: 'app' })

  test('两个页面交替写同一个档案：两边的事件都在', () => {
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB')
    a.append([ev('a1')])
    b.append([ev('b1')])
    a.append([ev('a2')])
    b.append([ev('b2')])
    assert.deepEqual(a.all().map((e) => e.id).sort(), ['a1', 'a2', 'b1', 'b2'])
    assert.deepEqual(b.all().map((e) => e.id).sort(), ['a1', 'a2', 'b1', 'b2'])
    // 重试同一条不多出来
    a.append([ev('a1')])
    assert.equal(a.all().length, 4)
  })

  test('关掉的页面那一段被并走、原来的键删掉，内容不变', () => {
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB')
    a.append([ev('a1'), ev('a2')])
    b.append([ev('b1')])
    a.close()
    assert.equal(b.compact(), 1)
    assert.equal(storage.getItem('nextstep-u1-v1-coach-seg-pA'), null)
    assert.deepEqual(b.all().map((e) => e.id).sort(), ['a1', 'a2', 'b1'])
    // 两个页面同时并同一段也不丢：各留一份，读的时候去重
    const c = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pC')
    c.append([ev('c1')])
    c.close()
    const d = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pD')
    const e = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pE')
    d.append([])
    e.append([])
    const segC = storage.getItem('nextstep-u1-v1-coach-seg-pC')!
    d.compact()
    storage.setItem('nextstep-u1-v1-coach-seg-pC', segC) // e 读到的还是并之前的样子
    e.compact()
    assert.deepEqual(d.all().map((x) => x.id).sort(), ['a1', 'a2', 'b1', 'c1'])
  })

  test('心跳超过 3 分钟没更新的页面算不在了', () => {
    let now = T0
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA', () => new Date(now))
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB', () => new Date(now))
    a.heartbeat()
    b.heartbeat()
    assert.ok(b.alivePages().has('pA'))
    now += 2 * 60_000
    b.heartbeat()
    assert.ok(b.alivePages().has('pA'))
    now += 2 * 60_000
    assert.ok(!b.alivePages().has('pA'))
    assert.ok(b.deadPages().has('pA'))
  })

  test('空间不足：写失败有结果可查，事件留在内存里，空间够了下次一起写进去', () => {
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    a.append([ev('a1')])
    storage.quota = storage.getItem('nextstep-u1-v1-coach-seg-pA')!.length + 10
    const r = a.append([ev('a2'), ev('a3')])
    assert.deepEqual(r, { ok: false, error: 'quota' })
    assert.equal(a.pendingWrites, 2)
    storage.quota = Infinity
    assert.deepEqual(a.append([]), { ok: true })
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB')
    assert.deepEqual(b.all().map((e) => e.id).sort(), ['a1', 'a2', 'a3'])
  })

  test('另一个页面补写同一轮的结束：固定的编号只算一条', () => {
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB')
    const end = { ...ev('r9:end', 'r9'), type: 'round_end' as const, data: { status: 'interrupted', why: 'swept' } }
    a.append([end])
    b.append([{ ...end, page: 'pB', mono: 7 }])
    assert.equal(a.all().filter((e) => e.id === 'r9:end').length, 1)
  })
})

describe('打开页面时补写已经关掉的页面没结束的轮次', () => {
  test('两个新页面同时补写：只多一条“中断”结束', () => {
    storage.clear()
    let now = T0
    const log = (page: string) => new CoachLog(storage, 'nextstep-u1-v1-coach', page, () => new Date(now))
    const rec = (page: string) =>
      new CoachRecorder({ log: log(page), identity: { scope: 'account', space: 'u1', profile: 'main', label: 'a' }, clock: { now: () => new Date(now), mono: () => 1 }, settings: () => ({ record: true, classifier: true }), syncNow: () => false })
    const old = rec('pOld')
    const t = task('t1', '写求职信', '求职')
    old.onAction(stateWith([t]), { type: 'start_work', taskId: 't1', via: 'self' }, stateWith([t]))
    old.log.heartbeat()
    // 这个页面没来得及收尾就没了（崩溃）：4 分钟后另外两个页面打开
    now += 4 * 60_000
    const a = rec('pA')
    const b = rec('pB')
    a.log.heartbeat()
    b.log.heartbeat()
    // 两个页面几乎同时打开：b 读记录时还没看到 a 补写的那条
    assert.equal(b.rounds().filter((r) => r.status === 'open').length, 1)
    assert.equal(a.sweep(), 1)
    assert.equal(b.sweep(), 1)
    const all = a.log.all()
    assert.equal(all.filter((e) => e.type === 'round_end').length, 1)
    assert.equal(projectRounds(all).rounds[0].status, 'interrupted')
  })
})

describe('L04、L01 身份：本机档案和账号互相隔离', () => {
  beforeEach(() => storage.clear())

  test('本机档案按编号区分：名字不能重复、改名不换编号；存储键和账号的不会重名', () => {
    const a = createProfile(storage, '阿青')
    assert.throws(() => createProfile(storage, '阿青'), /同名/)
    assert.equal(nameProblem('', []), '名字请写 1 到 16 个字')
    assert.equal(nameProblem('一二三四五六七八九十一二三四五六七', []), '名字请写 1 到 16 个字')
    const b = createProfile(storage, '小林')
    const renamed = renameProfile(storage, a.id, '阿青2')
    assert.equal(renamed.id, a.id)
    // 名字换来换去，数据始终跟着编号
    renameProfile(storage, b.id, '阿青')
    assert.deepEqual(readDirectory(storage).people.map((p) => [p.id, p.name]), [
      [a.id, '阿青2'],
      [b.id, '阿青'],
    ])
    const dir = readDirectory(storage)
    setLocalProfile(a, dir.device)
    assert.equal(storageKey(), `nextstep-p${a.id}-v1`)
    assert.equal(isLocalProfile(), true)
    saveState({ ...emptyState(), tasks: [task('ta', '甲的事', '生活')] })
    setLocalProfile(b, dir.device)
    assert.equal(loadState(), null)
    setCurrentUser({ id: 12, username: 'acct', isDemo: false })
    assert.equal(storageKey(), 'nextstep-u12-v1')
    assert.equal(isLocalProfile(), false)
    assert.equal(loadState(), null)
    setLocalProfile(a, dir.device)
    assert.equal(loadState()!.tasks[0].id, 'ta')
  })

  test('切换身份后陪跑记录各看各的', () => {
    setCurrentUser({ id: 1, username: '甲', isDemo: false })
    const la = new CoachLog(storage, storageKey('coach'), 'pA')
    la.append([{ id: 'x:start', round: 'x', seq: 0, type: 'round_start', at: '2026-12-20T02:00:00.000Z', offsetMin: 480, page: 'pA', mono: 0, source: 'app', data: { task: 't', family: 'job' } }])
    setCurrentUser({ id: 2, username: '乙', isDemo: false })
    assert.equal(new CoachLog(storage, storageKey('coach'), 'pB').all().length, 0)
    const p = createProfile(storage, '本机')
    setLocalProfile(p, readDirectory(storage).device)
    assert.equal(new CoachLog(storage, storageKey('coach'), 'pC').all().length, 0)
  })
})

describe('L13 清空当前档案只动这一个', () => {
  test('清空本机档案：这个档案的全部键删掉，其他档案和账号的都在；还开着的别的窗口不会把旧记录写回来', () => {
    storage.clear()
    const a = createProfile(storage, '甲')
    const b = createProfile(storage, '乙')
    const dir = readDirectory(storage)
    setCurrentUser({ id: 7, username: 'acct', isDemo: false })
    saveState(emptyState())
    const acctKeys = [...storage.map.keys()]
    setLocalProfile(b, dir.device)
    saveState(emptyState())
    setLocalProfile(a, dir.device)
    saveState({ ...emptyState(), tasks: [task('ta', '甲的事', '生活')] })
    const ev = (id: string): CoachEvent => ({ id, round: 'r', seq: 0, type: 'help_request', at: '2026-12-20T02:00:00.000Z', offsetMin: 480, page: 'p', mono: 0, source: 'app' })
    const w1 = new CoachLog(storage, storageKey('coach'), 'w1')
    const w2 = new CoachLog(storage, storageKey('coach'), 'w2')
    w1.append([ev('e1')])
    w2.append([ev('e2')])

    // 在 w1 里清空
    const removed = wipePrefix(storage, storageKey())
    assert.ok(removed >= 3)
    w1.clear()
    assert.equal(loadState(), null)
    // 另一个窗口 w2 下次写入：发现清空过，丢掉内存里的旧事件
    w2.append([ev('e3')])
    assert.deepEqual(w1.all().map((e) => e.id), ['e3'])

    setLocalProfile(b, dir.device)
    assert.ok(loadState())
    for (const k of acctKeys) assert.ok(storage.getItem(k) !== null, `账号的键 ${k} 还在`)
  })
})

describe('L05 本机档案不连服务器；账号的陪跑记录默认不上传', () => {
  test('本机档案的行为记录只留在这个浏览器里，不发请求', async () => {
    storage.clear()
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    const p = createProfile(storage, '本机')
    setLocalProfile(p, readDirectory(storage).device)
    forgetActivityQueue()
    record([stamp({ type: 'app_opened' })])
    await flushActivityNow()
    await new Promise((r) => setTimeout(r, 1700))
    assert.equal(calls, 0)
    assert.equal(JSON.parse(storage.getItem(storageKey('activity-local'))!).length, 1)
    assert.equal(storage.getItem(storageKey('activity-outbox')), null)
    forgetActivityQueue()
  })
})

/* ---------- 假的 /api/coach：按登录账号存、按编号去重、核对 owner 和同步许可 ---------- */

function fakeCoachServer(opts: { session: () => number | null; consent: (u: number) => boolean; loseResponseOnce?: boolean }) {
  const rows = new Map<string, CoachEvent>() // key: user:id
  let lose = !!opts.loseResponseOnce
  let posts = 0
  const f = (async (_url: string, init?: RequestInit) => {
    const user = opts.session()
    if (user === null) return new Response('{}', { status: 401 })
    if (init?.method === 'POST') {
      posts++
      const body = JSON.parse(String(init.body)) as { owner: number; items: CoachEvent[] }
      if (body.owner !== user) return new Response(JSON.stringify({ code: 'owner' }), { status: 409 })
      if (!opts.consent(user)) return new Response(JSON.stringify({ code: 'consent' }), { status: 403 })
      const accepted: string[] = []
      const duplicate: string[] = []
      for (const e of body.items) {
        const k = `${user}:${e.id}`
        if (rows.has(k)) duplicate.push(e.id)
        else {
          rows.set(k, e)
          accepted.push(e.id)
        }
      }
      if (lose) {
        lose = false
        throw new TypeError('网络断了（服务端其实已经存好）')
      }
      return new Response(JSON.stringify({ accepted, duplicate, differing: [], rejected: [] }), { status: 200 })
    }
    return new Response(JSON.stringify({ items: [...rows].filter(([k]) => k.startsWith(`${user}:`)).map(([, e]) => e) }), { status: 200 })
  }) as typeof fetch
  return { f, rows, posts: () => posts }
}

describe('L05 同步到账号', () => {
  const ev = (id: string, round = 'r1'): CoachEvent => ({ id, round, seq: 0, type: 'help_request', at: '2026-12-20T02:00:00.000Z', offsetMin: 480, page: 'pA', mono: 0, source: 'app' })

  test('EDGE：甲断网时记下的，换成乙登录以后不会发到乙那里；甲再登录才发', async () => {
    storage.clear()
    let session: number | null = 2 // 乙登录着
    const server = fakeCoachServer({ session: () => session, consent: () => true })
    const logA = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    logA.append([ev('a1'), ev('a2')])
    const up = new CoachUploader(logA, 1, () => true, server.f)
    const s1 = await up.flush()
    assert.equal(s1.state, 'stopped')
    assert.equal(s1.reason, 'owner')
    assert.equal(server.rows.size, 0)
    assert.equal(logA.acked().size, 0)
    session = 1
    const s2 = await up.flush()
    assert.equal(s2.state, 'idle')
    assert.deepEqual([...server.rows.keys()].sort(), ['1:a1', '1:a2'])
  })

  test('服务端存了但回复丢了、两个窗口一起发：都只存一份', async () => {
    storage.clear()
    const server = fakeCoachServer({ session: () => 1, consent: () => true, loseResponseOnce: true })
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    const b = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pB')
    a.append([ev('e1'), ev('e2')])
    b.append([ev('e3')])
    const upA = new CoachUploader(a, 1, () => true, server.f)
    const upB = new CoachUploader(b, 1, () => true, server.f)
    assert.equal((await upA.flush()).reason, 'offline')
    await Promise.all([upA.flush(), upB.flush()])
    assert.equal(server.rows.size, 3)
    assert.equal(a.acked().size, 3)
  })

  test('没打开同步（403）、登录过期（401）都停下，事件留在本机', async () => {
    storage.clear()
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    a.append([ev('e1')])
    const off = fakeCoachServer({ session: () => 1, consent: () => false })
    assert.equal((await new CoachUploader(a, 1, () => true, off.f).flush()).reason, 'consent')
    const gone = fakeCoachServer({ session: () => null, consent: () => true })
    assert.equal((await new CoachUploader(a, 1, () => true, gone.f).flush()).reason, 'auth')
    assert.equal(a.acked().size, 0)
  })

  test('只发允许的：打开同步之前的轮次不发；演示来源的不发', async () => {
    storage.clear()
    const server = fakeCoachServer({ session: () => 1, consent: () => true })
    const a = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    a.append([ev('old', 'r-old'), ev('new', 'r-new'), { ...ev('demo', 'r-new'), source: 'demo' }])
    await new CoachUploader(a, 1, (e) => e.round === 'r-new', server.f).flush()
    assert.deepEqual([...server.rows.keys()], ['1:new'])
  })

  test('取回别的设备同步上来的事件，并进本机记录，不重复', async () => {
    storage.clear()
    const server = fakeCoachServer({ session: () => 1, consent: () => true })
    const other = new CoachLog(storage, 'nextstep-u1-v1-coach-other-device', 'pX')
    other.append([ev('x1', 'rx'), ev('x2', 'rx')])
    await new CoachUploader(other, 1, () => true, server.f).flush()
    const mine = new CoachLog(storage, 'nextstep-u1-v1-coach', 'pA')
    const up = new CoachUploader(mine, 1, () => true, server.f)
    assert.equal(await up.pull(), 2)
    assert.equal(await up.pull(), 0)
    assert.equal(mine.all().length, 2)
    assert.equal((await up.flush()).pending, 0)
  })
})

describe('L05、L06 任务快照的冲突副本', () => {
  test('本机档案：别的窗口先存过，这个窗口不盖掉它，自己的另存为冲突副本', () => {
    storage.clear()
    const p = createProfile(storage, '本机')
    setLocalProfile(p, readDirectory(storage).device)
    const conflicts: boolean[] = []
    const hooks = { onConflict: (_s: State, copied: boolean) => conflicts.push(copied), onFail() {}, onRecover() {}, onAuthLost() {} }
    const w1 = createSync(bootDevice(), hooks)
    const w2 = createSync(bootDevice(), hooks)
    w1.save({ ...emptyState(), tasks: [task('t-a', '窗口一记的', '生活')] })
    w2.save({ ...emptyState(), tasks: [task('t-b', '窗口二记的', '生活')] })
    assert.deepEqual(loadState()!.tasks.map((t) => t.id), ['t-a'])
    assert.deepEqual(conflicts, [true])
    const copy = readConflictCopy()!
    assert.equal(copy.reason, 'device')
    assert.deepEqual(copy.state.tasks.map((t) => t.id), ['t-b'])
    // 换成最新的之后再改，正常存进去
    w2.save({ ...emptyState(), tasks: [task('t-a', '窗口一记的', '生活'), task('t-c', '窗口二后来记的', '生活')] })
    assert.deepEqual(loadState()!.tasks.map((t) => t.id), ['t-a', 't-c'])
  })

  test('本机档案：另一个窗口按浏览器的先后收到“数据变了”就换成新版本，之后自己再存不会被当成冲突（调试案例 15）', () => {
    storage.clear()
    const p = createProfile(storage, '本机')
    setLocalProfile(p, readDirectory(storage).device)
    const stateKey = storageKey()
    const hooks = { onConflict: () => assert.fail('不该冲突'), onFail() {}, onRecover() {}, onAuthLost() {} }
    const w1 = createSync(bootDevice(), hooks)
    const w2 = createSync(bootDevice(), hooks)
    // 浏览器里：w1 每写一个键，w2 按顺序收到一条 storage 事件；收到数据那一条时，排在它后面的写入 w2 还看不到。
    // 这里在 w1 写数据键的那一刻让 w2 去换新版本（看到的正是这一刻的存储）
    const realSet = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => {
      realSet(k, v)
      if (k === stateKey) w2.adoptExternal()
    }
    try {
      w1.save({ ...emptyState(), tasks: [task('t-a', '窗口一记的', '生活')] })
    } finally {
      storage.setItem = realSet
    }
    w2.save({ ...emptyState(), tasks: [task('t-a', '窗口一记的', '生活'), task('t-b', '窗口二接着记的', '生活')] })
    assert.deepEqual(loadState()!.tasks.map((t) => t.id), ['t-a', 't-b'])
    assert.equal(readConflictCopy(), null)
  })

  test('账号：保存被拒（409）时先另存冲突副本，再换成数据库的版本', async () => {
    storage.clear()
    const user = { id: 31, username: 'sample-conflict', isDemo: false }
    setCurrentUser(user)
    let remote = { state: { ...emptyState(), tasks: [task('t-srv', '别的窗口记的', '生活')] }, revision: 5 }
    globalThis.fetch = (async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body))
      if (body.baseRevision !== remote.revision) return new Response(JSON.stringify(remote), { status: 409 })
      remote = { state: body.state, revision: remote.revision + 1 }
      return new Response(JSON.stringify({ revision: remote.revision }), { status: 200 })
    }) as typeof fetch
    const got: { state: State; copied: boolean }[] = []
    const sync = createSync({ state: emptyState(), storage: 'db', revision: 4 }, { onConflict: (state, copied) => got.push({ state, copied }), onFail() {}, onRecover() {}, onAuthLost() {} })
    sync.save({ ...emptyState(), tasks: [task('t-mine', '这个窗口记的', '生活')] })
    await sync.flushNow()
    sync.dispose()
    assert.equal(got.length, 1)
    assert.equal(got[0].copied, true)
    assert.deepEqual(got[0].state.tasks.map((t) => t.id), ['t-srv'])
    assert.deepEqual(readConflictCopy()!.state.tasks.map((t) => t.id), ['t-mine'])
    assert.equal(readConflictCopy()!.reason, 'save')
  })
})
