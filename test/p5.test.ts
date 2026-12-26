/*
 * 整合 P5：预约与模型（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 E01–E05、F01–F10；重点项 E01、F04、F09 的 EDGE、BACKOUT 在这里
 * （F09 另有连数据库和模拟模型服务的部分在 server/coachAi.test.ts，npm run test:ai）。
 * 每项先断言原版行为（V1 / V2），再断言合并后的验收条件。全部是虚构数据，不调用真实模型。
 */
import assert from 'node:assert/strict'
import { after, beforeEach, describe, test } from 'node:test'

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

const { reducer, taskById } = await import('../src/state/reducer.ts')
const { emptyState, upgradeState } = await import('../src/data/seed.ts')
const plan = await import('../src/lib/plan.ts')
const remind = await import('../src/lib/remind.ts')
const mock = await import('../src/lib/mockAI.ts')
const { compareDraft } = await import('../src/lib/diff.ts')
const { adoptUndo } = await import('../src/lib/adopt.ts')
const { needsReplaceConfirm } = await import('../src/state/reducer.ts')
const ai = await import('../src/coach/ai.ts')
const sess = await import('../src/coach/session.ts')
const modes = await import('../src/coach/modes.ts')
const { planForAction } = await import('../src/coach/actions.ts')
const { projectRounds } = await import('../src/coach/rounds.ts')
const { autoDue, ARMS } = await import('../src/coach/adaptive.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')

type State = ReturnType<typeof emptyState>
type Task = State['tasks'][number]

const DAY = 86_400_000
const H = 3_600_000

function task(id: string, title: string, category: Task['category'], extra: Partial<Task> = {}): Task {
  return { id, title, category, bucket: 'plan', stageId: 's1', status: 'todo', order: 0, createdAt: new Date(Date.now() - DAY).toISOString(), ...extra } as Task
}
function stateWith(tasks: Task[], focus?: string | null): State {
  const stage = { id: 's1', title: '当前阶段', outcome: '做完这几件', status: 'current' as const }
  return { ...emptyState(), direction: { title: '找到前端工作', horizon: '三个月' }, stages: [stage], tasks, focusTaskId: focus === undefined ? (tasks[0]?.id ?? null) : focus }
}
/** 一个未来的整点（本地时间），避免和“现在”太近 */
const future = (days: number, hour: number) => {
  const d = new Date(Date.now() + days * DAY)
  d.setHours(hour, 0, 0, 0)
  return d
}
const book = (s: State, id: string, at: Date, eventId?: string) => reducer(s, { type: 'set_plan', taskId: id, at: at.toISOString(), eventId })

beforeEach(() => storage.clear())

/* ======================================================================== */

describe('E01 预约、改约、取消（重点）', () => {
  test('V1 原行为：约好记一条“约好”，改约记“改约到”，取消删掉那条记录，开始做时清掉约定', () => {
    let s = stateWith([task('a', '改简历的项目经历', '求职')])
    s = book(s, 'a', future(1, 9), 'e1')
    assert.equal(taskById(s, 'a')!.planEventId, 'e1')
    assert.match(s.events.at(-1)!.title, /^约好 /)
    s = book(s, 'a', future(1, 20), 'e2')
    assert.equal(taskById(s, 'a')!.planEventId, 'e2')
    assert.match(s.events.at(-1)!.title, /^改约到 /)
    const cancelled = reducer(s, { type: 'set_plan', taskId: 'a', reason: 'cancel' })
    assert.equal(taskById(cancelled, 'a')!.planAt, undefined)
    assert.equal(cancelled.events.some((e) => e.id === 'e2'), false)
    const started = reducer(s, { type: 'set_plan', taskId: 'a', reason: 'start' })
    assert.equal(taskById(started, 'a')!.planAt, undefined)
    assert.match(started.events.find((e) => e.id === 'e2')!.detail!, /后来提前开始了/)
  })

  test('V1 原行为：完成一件事时清掉它的约定（“该项完成”才处理该项约定）', () => {
    let s = stateWith([task('a', '投一份简历', '求职'), task('b', '整理书桌', '生活', { order: 1 })])
    s = book(s, 'a', future(1, 9))
    s = book(s, 'b', future(1, 20))
    s = reducer(s, { type: 'complete_task', taskId: 'a' })
    assert.equal(taskById(s, 'a')!.planAt, undefined)
    assert.ok(taskById(s, 'b')!.planAt, '另一件的约定不受影响')
  })

  test('EXT：同时约两件，来回切换当前行动，两件的约定都还在；到点各提醒一次', () => {
    let s = stateWith([task('a', '改简历的项目经历', '求职'), task('b', '回复导师的邮件', '学习', { order: 1 })], 'a')
    const atA = future(1, 9)
    const atB = future(1, 10)
    s = book(s, 'a', atA, 'eA')
    s = book(s, 'b', atB, 'eB')
    s = reducer(s, { type: 'set_focus', taskId: 'b' })
    s = reducer(s, { type: 'set_focus', taskId: 'a' })
    s = reducer(s, { type: 'set_focus', taskId: 'b' })
    assert.equal(taskById(s, 'a')!.planAt, atA.toISOString())
    assert.equal(taskById(s, 'b')!.planAt, atB.toISOString())
    assert.deepEqual(remind.upcoming(s.tasks, Date.now()).map((t) => t.id), ['a', 'b'])
    let l = remind.emptyLedger()
    const tellAt = (ms: number) => {
      const due = remind.dueToTell(s.tasks, l, ms)
      l = remind.markTold(l, due, ms)
      return due.map((t) => t.id)
    }
    assert.deepEqual(tellAt(atA.getTime() + 1000), ['a'])
    assert.deepEqual(tellAt(atA.getTime() + 20_000), [])
    assert.deepEqual(tellAt(atB.getTime() + 1000), ['b'])
    assert.deepEqual(tellAt(atB.getTime() + 60_000), [])
  })

  test('EDGE：甲乙分别预约、交换焦点、求助、改约甲、取消乙；旧回调和重复投递不提醒；避让期间不打断，恢复后只提醒仍有效的一次', () => {
    let s = stateWith([task('a', '甲：写周报提纲', '个人项目'), task('b', '乙：交电费', '生活', { order: 1 }), task('c', '丙：读一章书', '学习', { order: 2 })], 'a')
    const a1 = future(2, 9)
    const b1 = future(2, 10)
    s = book(s, 'a', a1, 'eA1')
    s = book(s, 'b', b1, 'eB1')
    const oldA = { ...taskById(s, 'a')! }
    s = reducer(s, { type: 'set_focus', taskId: 'b' })
    s = reducer(s, { type: 'set_focus', taskId: 'a' })
    // 在丙上点“卡住了”：只算丙的接触，不动甲乙的约定
    s = reducer(s, { type: 'start_work', taskId: 'c', via: 'stuck' })
    assert.equal(taskById(s, 'a')!.planAt, a1.toISOString())
    assert.equal(taskById(s, 'b')!.planAt, b1.toISOString())
    // 改约甲（新的一版）、取消乙
    const a2 = future(2, 15)
    s = book(s, 'a', a2, 'eA2')
    s = reducer(s, { type: 'set_plan', taskId: 'b', reason: 'cancel' })
    assert.notEqual(remind.revisionOf(oldA), remind.revisionOf(taskById(s, 'a')!))

    let l = remind.emptyLedger()
    // 旧回调：到了甲原来的时间、乙原来的时间，都没有可提醒的（甲改约了，乙取消了）
    assert.deepEqual(remind.dueToTell(s.tasks, l, a1.getTime() + 1000), [])
    assert.deepEqual(remind.dueToTell(s.tasks, l, b1.getTime() + 1000), [])
    // 旧版本的约定即使被记成提醒过，也不影响新的一版
    l = remind.markTold(l, [oldA], a1.getTime())
    // 甲的新时间到了，但正在本轮前五分钟：先不打断
    const t = a2.getTime() + 1000
    assert.equal(remind.holdOf({ now: t, enabled: true, round: { activeMs: 90_000, paused: false } }), 'round')
    assert.equal(remind.holdOf({ now: t, enabled: true, experiment: true }), 'experiment')
    assert.equal(remind.holdOf({ now: t, enabled: true, restStop: true }), 'rest')
    // 避让结束：只提醒甲一次
    assert.equal(remind.holdOf({ now: t + 300_000, enabled: true, round: { activeMs: 300_000, paused: false } }), null)
    const due = remind.dueToTell(s.tasks, l, t + 300_000)
    assert.deepEqual(due.map((x) => x.id), ['a'])
    l = remind.markTold(l, due, t + 300_000)
    // 重复投递（另一个窗口、下一次定时器）：读到的是同一份记录，不再提醒
    const again = remind.readLedger(JSON.stringify(l))
    assert.deepEqual(remind.dueToTell(s.tasks, again, t + 315_000), [])
  })

  test('EDGE：跨夏令时显示当地钟点（纽约 2027-03-14 凌晨换夏令时，约的“明早 9 点”仍显示 9 点）', () => {
    const was = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const now = new Date(2027, 2, 13, 21, 0) // 3 月 13 日晚 9 点（还是冬令时）
      const at = new Date(2027, 2, 14, 9, 0) // 3 月 14 日 9 点（已经是夏令时）
      assert.equal(at.getTime() - now.getTime(), 11 * H, '中间少了一个小时')
      assert.equal(plan.planLabel(at, now), '明早 9 点')
      assert.equal(new Date(at.toISOString()).getHours(), 9, '存成瞬间再读回来仍是当地 9 点')
      const note = remind.noteBooking(remind.emptyLedger(), 'a', 'e1', at.toISOString(), remind.envNow(now))
      assert.equal(note.booked.a.tz, 'America/New_York')
      assert.equal(note.booked.a.offsetMin, -300)
    } finally {
      process.env.TZ = was
    }
  })

  test('BACKOUT：关掉到点提醒，调度器停下（不提醒），每件事的约定照旧可读；再打开按修订号去重，提醒过的不重复', () => {
    let s = stateWith([task('a', '改简历', '求职'), task('b', '交电费', '生活', { order: 1 })])
    const atA = future(1, 9)
    const atB = future(1, 11)
    s = book(s, 'a', atA, 'eA')
    s = book(s, 'b', atB, 'eB')
    let l = remind.emptyLedger()
    const t1 = atA.getTime() + 1000
    l = remind.markTold(l, remind.dueToTell(s.tasks, l, t1), t1)
    l = { ...l, off: true }
    assert.equal(remind.holdOf({ now: atB.getTime() + 1000, enabled: !l.off }), 'off')
    // 约定都还在，列表可读
    assert.deepEqual(remind.upcoming(s.tasks, atA.getTime() - 1000).map((t) => t.id), ['a', 'b'])
    assert.deepEqual(remind.dueNow(s.tasks, atB.getTime() + 1000).map((t) => t.id), ['a', 'b'])
    // 再打开：甲提醒过了，只剩乙
    l = remind.readLedger(JSON.stringify({ ...l, off: undefined }))
    assert.equal(remind.holdOf({ now: atB.getTime() + 1000, enabled: !l.off }), null)
    assert.deepEqual(remind.dueToTell(s.tasks, l, atB.getTime() + 1000).map((t) => t.id), ['b'])
  })

  test('BACKOUT：旧版本数据（快照版本 7）升级后，非当前行动的约定照旧保留（约定在原版字段 planAt 上，旧页面也认识）', () => {
    const atA = future(1, 9).toISOString()
    const atB = future(1, 11).toISOString()
    const old = { ...stateWith([task('a', '甲', '求职', { planAt: atA, planEventId: 'eA' }), task('b', '乙', '生活', { planAt: atB, planEventId: 'eB', order: 1 })]), version: 7 }
    const up = upgradeState(old as never)
    assert.equal(taskById(up, 'a')!.planAt, atA)
    assert.equal(taskById(up, 'b')!.planAt, atB)
  })

  test('重新规划会取消约定：预览里能列出受影响的约定（挪到稍后考虑的每一件）', async () => {
    let s = stateWith([task('a', '甲', '求职'), task('b', '乙', '求职', { order: 1 })])
    s = book(s, 'a', future(1, 9))
    s = book(s, 'b', future(1, 10))
    // 规划页预览用的就是这个筛选：确认前列出来
    const affected = s.tasks.filter((t) => t.bucket === 'plan' && t.status !== 'done' && t.planAt && Date.parse(t.planAt) > Date.now())
    assert.deepEqual(affected.map((t) => t.id), ['a', 'b'])
    const { planDirection } = await import('../src/lib/mockAI.ts')
    const next = reducer(s, { type: 'replan', title: '学会做饭', plan: planDirection('学会做饭') })
    for (const id of ['a', 'b']) {
      assert.equal(taskById(next, id)!.bucket, 'later')
      assert.equal(taskById(next, id)!.planAt, undefined)
    }
  })

  test('挪出规划时说明约定去向：放到稍后考虑会取消约定，提示里写明', () => {
    let s = stateWith([task('a', '甲', '求职')])
    s = book(s, 'a', future(1, 9))
    const before = taskById(s, 'a')!
    assert.match(remind.movePlanNote(before, 'later'), /约好的时间一并取消了/)
    assert.equal(remind.movePlanNote(before, 'plan'), '')
    const moved = reducer(s, { type: 'move', id: 'a', bucket: 'later' })
    assert.equal(taskById(moved, 'a')!.planAt, undefined)
  })
})

describe('E02 避开休息时间', () => {
  const rest = task('m-rest', '晚上 9 点半以后，不再处理求职的事', '生活', { bucket: 'maintain', rest: true, stageId: undefined })
  const off = task('m-off', '周日不安排任务', '生活', { bucket: 'maintain', rest: true, stageId: undefined, order: 1 })

  test('V1 原行为：从维持安排读出休息日和休息时间；三个常用时间都绕开它们', () => {
    const job = task('a', '改简历', '求职')
    const rules = plan.planRulesFor([rest, off, job], job)
    assert.deepEqual(rules.offDays.map((o) => o.day), [0])
    assert.equal(rules.restAt?.at, '21:30')
    const now = new Date(2026, 11, 25, 20, 0) // 周五晚 8 点
    for (const o of plan.planOptions(now, rules)) assert.equal(plan.ruleConflict(o.at, rules), null)
  })

  test('合并后：多件事预约各按自己的规矩检查（休息时间只管求职的事，休息日都管）；冲突先提示、要再确认', () => {
    const job = task('a', '改简历', '求职')
    const life = task('b', '交电费', '生活', { order: 1 })
    const tasks = [rest, off, job, life]
    const now = new Date(2026, 11, 25, 12, 0).getTime() // 周五中午
    const friNight = new Date(2026, 11, 25, 22, 0)
    const sunday = new Date(2026, 11, 27, 10, 0)
    const checkFor = (t: Task, at: Date) => remind.planCheck(at, { now, conflictWith: (d) => plan.ruleConflict(d, plan.planRulesFor(tasks, t)), tasks, taskId: t.id })
    const a = checkFor(job, friNight)
    assert.ok(a.ok && a.needsConfirm && /9 点半/.test(a.conflict!))
    const b = checkFor(life, friNight)
    assert.ok(b.ok && !b.needsConfirm)
    const c = checkFor(life, sunday)
    assert.ok(c.ok && c.needsConfirm && /周日/.test(c.conflict!))
    const past = checkFor(life, new Date(now - 60_000))
    assert.equal(past.ok, false)
  })

  test('合并后：和另一件约在前后 15 分钟内，只提一句，不拦', () => {
    const at = future(1, 9)
    const tasks = [task('a', '甲', '求职', { planAt: at.toISOString() }), task('b', '乙', '生活', { order: 1 })]
    const r = remind.planCheck(new Date(at.getTime() + 10 * 60_000), { now: Date.now(), conflictWith: () => null, tasks, taskId: 'b' })
    assert.ok(r.ok && r.overlap === '甲' && !r.needsConfirm)
  })

  test('合并后：休息时间到了，求职的事先不提醒；别的事照常', () => {
    const job = task('a', '改简历', '求职')
    const life = task('b', '交电费', '生活', { order: 1 })
    const late = new Date(2026, 11, 25, 22, 0)
    assert.equal(remind.restingFor(job, [rest, job, life], late), true)
    assert.equal(remind.restingFor(life, [rest, job, life], late), false)
  })
})

describe('E03 日历文件', () => {
  const t = task('t-cal', '回复导师的邮件，确认下周见面的时间', '学习', { steps: ['打开导师的邮件', '写一句称呼'], criteria: '邮件发出' })

  test('V1 原行为：.ics 有一条带提醒的事件，写明到时候先做哪一步，每行不超过 75 个字节', () => {
    const ics = plan.planIcs(t, future(1, 9))
    assert.equal(ics.match(/BEGIN:VEVENT/g)!.length, 1)
    assert.match(ics, /BEGIN:VALARM/)
    assert.match(ics.replace(/\r\n /g, ''), /到了就先做这一步：打开导师的邮件/)
    for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75)
  })

  test('合并后：同一个约定导出两次是同一个 UID（日历里只会有一条）；两件事是两个 UID；改约后仍是同一个 UID，日历按 SEQUENCE 更新', () => {
    const uid = (ics: string) => ics.match(/^UID:(.+)$/m)![1]
    const seq = (ics: string) => Number(ics.match(/^SEQUENCE:(\d+)$/m)![1])
    const at = future(1, 9)
    const first = plan.planIcs(t, at)
    const second = plan.planIcs(t, at)
    assert.equal(uid(first), uid(second))
    assert.notEqual(uid(first), uid(plan.planIcs(task('t-2', '交电费', '生活'), at)))
    const moved = plan.planIcs(t, future(1, 20))
    assert.equal(uid(moved), uid(first))
    assert.ok(seq(moved) >= seq(first))
  })

  test('合并后：说明写明导出后改约不会自动同步，生成过之后再改约会提示旧的那条还在', () => {
    const at = future(1, 9).toISOString()
    assert.match(remind.calNote({ planAt: at }).text, /不会自动跟着改/)
    assert.match(remind.calNote({ planAt: at, planCal: at }).text, /不会自动跟着改/)
    const stale = remind.calNote({ planAt: future(1, 20).toISOString(), planCal: at })
    assert.equal(stale.stale, true)
    assert.match(stale.text, /原来那个时间/)
  })
})

describe('E04 后台系统通知', () => {
  test('EXT 原行为：页面在后台、取得了通知权限时另发系统通知；页面在前台只在页面里提示', () => {
    assert.deepEqual(remind.channelsFor({ permission: 'granted', hidden: true }), ['page', 'system'])
    assert.deepEqual(remind.channelsFor({ permission: 'granted', hidden: false }), ['page'])
  })

  test('合并后：拒绝通知或浏览器不支持时仍有页面里的提示；说明里保留“加到日历”的办法', () => {
    assert.deepEqual(remind.channelsFor({ permission: 'denied', hidden: true }), ['page'])
    assert.deepEqual(remind.channelsFor({ permission: 'unsupported', hidden: true }), ['page'])
    for (const p of ['denied', 'unsupported', 'default', 'granted'] as const) assert.match(remind.notifyNote(p), /日历/)
    assert.match(remind.notifyNote('denied'), /只在页面里提示/)
  })

  test('合并后：只在本人点了约好之后、权限还没问过时才问一次；拒绝后给一句页面提示', async () => {
    const { askNotifyPermission } = await import('../src/state/useReminders.ts')
    let asked = 0
    let denied = 0
    const fake = { permission: 'default', requestPermission: async () => (asked++, 'denied') }
    Object.defineProperty(globalThis, 'Notification', { value: fake, configurable: true })
    askNotifyPermission(() => denied++)
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(asked, 1)
    assert.equal(denied, 1)
    fake.permission = 'denied'
    askNotifyPermission(() => denied++)
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(asked, 1, '已经拒绝过就不再问')
    delete (globalThis as { Notification?: unknown }).Notification
  })
})

describe('E05 避让专注与实验', () => {
  test('EXT 原行为：本轮前五分钟（没暂停）不提醒；暂停时、过了五分钟可以提醒', () => {
    assert.equal(remind.holdOf({ now: 0, enabled: true, round: { activeMs: 299_000, paused: false } }), 'round')
    assert.equal(remind.holdOf({ now: 0, enabled: true, round: { activeMs: 10_000, paused: true } }), null)
    assert.equal(remind.holdOf({ now: 0, enabled: true, round: { activeMs: 300_000, paused: false } }), null)
    assert.equal(remind.holdOf({ now: 0, enabled: true, focus: true }), 'focus')
  })

  test('合并后：预约设在实验期间，实验结束后才提醒，而且只提醒一次', () => {
    const at = future(1, 9)
    const s = stateWith([task('a', '甲', '学习', { planAt: at.toISOString(), planEventId: 'eA' })])
    let l = remind.emptyLedger()
    const during = at.getTime() + 60_000
    const tick = (now: number, experiment: boolean) => {
      if (remind.holdOf({ now, enabled: true, experiment })) return []
      const due = remind.dueToTell(s.tasks, l, now)
      l = remind.markTold(l, due, now)
      return due.map((t) => t.id)
    }
    assert.deepEqual(tick(during, true), [])
    assert.deepEqual(tick(during + 600_000, true), [])
    assert.deepEqual(tick(during + 900_000, false), ['a'])
    assert.deepEqual(tick(during + 915_000, false), [])
  })

  test('合并后：过了六小时还没提醒到的约定不再提醒（不做逾期式提醒），首页也不再列为“到点了”', () => {
    const at = future(1, 9)
    const s = stateWith([task('a', '甲', '学习', { planAt: at.toISOString(), planEventId: 'eA' })])
    assert.deepEqual(remind.dueToTell(s.tasks, remind.emptyLedger(), at.getTime() + 6 * H + 1), [])
    assert.deepEqual(remind.dueNow(s.tasks, at.getTime() + 6 * H + 1), [])
  })
})


/* ======================================================================== */
/* F 组：助手与模型设置 */

type Artifact = State['artifacts'][number]
type Session = import('../src/coach/session.ts').Session
type AiStatus = import('../src/coach/ai.ts').AiStatus
type CoachEvent = import('../src/coach/types.ts').CoachEvent

/** 在这段代码里任何网络请求都算错：证明内置规则不连模型 */
async function offline<T>(fn: () => T | Promise<T>) {
  const was = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    throw new Error('不应该发网络请求')
  }) as typeof fetch
  try {
    const r = await fn()
    return { r, calls }
  } finally {
    globalThis.fetch = was
  }
}

const STATUS: AiStatus = {
  ready: true,
  why: null,
  conn: { id: 'c1', name: '模拟服务甲', dest: 'http://127.0.0.1:9', model: 'coach-fake' },
  consent: null,
  stale: false,
  fields: ai.AI_FIELDS,
  version: ai.CONSENT_VERSION,
}
const session = (mode: Session['mode'], extra: Partial<Session> = {}): Session => ({
  ...sess.newSession(sess.emptyRoundData(), { task: 't1', title: '回复导师的邮件', mode, round: 'r1', page: 'pA', now: Date.now() }),
  ...extra,
})


/** 一轮开着的自适应陪跑（45 秒后给一个动作），用来看自动提示到没到点 */
function openAutoRound(startedAgoMs: number) {
  const arm = ARMS.findIndex((a) => a.seconds === 45 && a.mode === 'direct')
  return {
    id: 'r1',
    status: 'open',
    resumed: false,
    planCancelled: false,
    quiet: false,
    startedAt: new Date(Date.now() - startedAgoMs).toISOString(),
    decision: { arm },
    evidence: { started: 'unknown' },
  } as never
}

describe('F01 规则助手与快捷操作', () => {
  test('V1 原行为：继续、卡住、整理、约时间、查进展都能识别，其他内容记进待整理', () => {
    assert.equal(mock.matchIntent('继续').kind, 'continue')
    assert.deepEqual(mock.matchIntent('这一步太大了'), { kind: 'stuck', reason: 'too_big' })
    assert.equal(mock.matchIntent('帮我整理').kind, 'organize')
    assert.deepEqual(mock.matchIntent('明晚再做'), { kind: 'schedule', when: 'tomorrow-night' })
    assert.deepEqual(mock.matchIntent('看看进展'), { kind: 'goto', page: 'progress' })
    assert.deepEqual(mock.matchIntent('交电费明天再说吧'), { kind: 'capture', text: '交电费明天再说吧' })
  })

  test('合并后：本地规则离线照样能用（一个网络请求都不发）；规则回复和模型建议分开标注', async () => {
    const { calls } = await offline(() => {
      mock.matchIntent('卡住了')
      mock.organize('周五前交房租')
      mock.planDirection('三个月内找到前端工作')
      mock.stuckAdjust(task('a', '写周报', '个人项目'), 'too_big')
    })
    assert.equal(calls, 0)
    assert.match(mock.SOURCE_NOTE.assistant, /内置规则.*不调用模型/)
    assert.deepEqual(ai.leadOf('direct', { guide: 0 }, '打开一封空白草稿'), { text: '打开一封空白草稿', by: 'local' })
    const fromModel = ai.leadOf('direct', { guide: 0, ai: { step: '先写称呼', by: '模拟服务甲' } }, '打开一封空白草稿')
    assert.deepEqual(fromModel, { text: '先写称呼', by: 'ai', from: '模拟服务甲' })
  })
})

describe('F02 简历、消息与判断草稿', () => {
  test('V1 原行为：按事情类型生成改写、消息或判断草稿，采用后的用途各不相同', () => {
    const cv = mock.draftFor(task('a', '改简历的项目经历', '求职', { aiKind: 'project' }))
    assert.equal(cv.kind, 'rewrite')
    assert.ok(cv.before && cv.after)
    assert.equal(mock.aiHelp({ title: '给 HR 写一封跟进邮件', aiKind: undefined }) !== undefined, true)
  })

  test('合并后：草稿都是内置模板生成的，离线可用，页面上标明“没有调用模型”', async () => {
    const { r, calls } = await offline(() => mock.draftFor(task('a', '改简历的项目经历', '求职', { aiKind: 'project' })))
    assert.equal(calls, 0)
    assert.ok(r.after.length > 0)
    assert.match(mock.SOURCE_NOTE.draft, /内置模板/)
    assert.match(mock.SOURCE_NOTE.draft, /没有调用模型/)
    assert.doesNotMatch(mock.SOURCE_NOTE.steps, /AI/)
  })
})

describe('F03 草稿编辑、复制与对比', () => {
  test('V1 原行为：对比改写前后，标出新增和删除的片段', () => {
    const c = compareDraft('负责后端接口', '负责后端接口和数据模型')
    assert.equal(c.mode, 'inline')
    assert.ok(c.mode === 'inline' && c.ops.some((o) => o.op === 1 && o.text.includes('数据模型')))
    assert.ok(c.mode === 'inline' && c.ops.some((o) => o.op === 0 && o.text.includes('负责后端接口')))
  })

  test('合并后：改写里新出现、原文没有的数字会被挑出来，采用前核对', () => {
    const before = mock.PROJECT_BEFORE
    const after = `${before}\n· 把搜索响应时间从 800ms 降到 120ms，日活提升 35%。`
    const c = compareDraft(before, after)
    assert.ok(c.numbers.includes('120ms') || c.numbers.some((n) => n.includes('120')))
    assert.ok(c.numbers.some((n) => n.includes('35')))
    assert.equal(compareDraft(before, before).numbers.length, 0)
  })
})

describe('F04 按用途采用草稿（重点）', () => {
  const TEXT = '1. 打开岗位页面\n2. 抄下三条要求\n3. 对照简历标出缺口'
  const withArt = (use: Artifact['use'], extra: Partial<Task> = {}) => {
    const t = task('t1', '准备投递材料', '求职', { artifactId: 'a1', status: 'draft', steps: ['写消息草稿', '发出去'], stepsDone: [], ...extra })
    const art: Artifact = { id: 'a1', taskId: 't1', title: use === 'steps' ? '拆解：准备投递材料' : '投递材料', kind: 'text', after: TEXT, note: '示例', use, status: 'draft', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    return { ...stateWith([t]), artifacts: [art] }
  }

  test('V1 原行为：成果采用即完成；拆解采用只写进步骤；消息采用只勾掉“写消息”这一步，提示还要自己发', () => {
    const r = reducer(withArt('result'), { type: 'adopt', artifactId: 'a1' })
    assert.equal(taskById(r, 't1')!.status, 'done')
    const st = reducer(withArt('steps', { stepsBy: 'ai' }), { type: 'adopt', artifactId: 'a1' })
    assert.deepEqual(taskById(st, 't1')!.steps, ['打开岗位页面', '抄下三条要求', '对照简历标出缺口'])
    assert.notEqual(taskById(st, 't1')!.status, 'done')
    const m = reducer(withArt('step'), { type: 'adopt', artifactId: 'a1' })
    assert.notEqual(taskById(m, 't1')!.status, 'done')
    assert.deepEqual(taskById(m, 't1')!.stepsDone, [0])
    assert.match(m.events.at(-1)!.detail!, /还需要你自己发出去/)
  })

  test('合并后：AI 生成的草稿和采用都不算本人动笔；采用消息不等于发出去', () => {
    const s0 = withArt('step')
    const T = Date.parse('2026-12-21T02:00:00.000Z')
    let n = 0
    const ctx = { now: new Date(T), page: 'pA', mono: 0, source: 'app' as const, tz: 'Asia/Shanghai', newRoundId: () => `r${n++}`, override: () => null, classifier: true, sync: false, busyElsewhere: () => false }
    const start = { type: 'start_work' as const, taskId: 't1', via: 'ai' as const }
    const s1 = reducer(s0, start)
    const p1 = planForAction([], s0, start, s1, ctx)
    const draft = { type: 'draft_ready' as const, taskId: 't1', artifactId: 'a1', draft: mock.draftFor(taskById(s1, 't1')!) }
    const s2 = reducer(s1, draft)
    const p2 = planForAction(p1.open, s1, draft, s2, { ...ctx, now: new Date(T + 1000) })
    const adopt = { type: 'adopt' as const, artifactId: 'a1' }
    const s3 = reducer(s2, adopt)
    const p3 = planForAction(p2.open, s2, adopt, s3, { ...ctx, now: new Date(T + 2000) })
    const events = [...p1.events, ...p2.events, ...p3.events]
    assert.ok(events.some((e) => e.type === 'ai_draft'))
    assert.equal(events.some((e) => e.type === 'edit' || e.type === 'self_report'), false)
    const round = projectRounds(events).rounds[0]
    assert.equal(round.evidence.started, 'unknown')
    assert.equal(round.evidence.aiDraft, true)
    assert.equal(s3.events.some((e) => /发出|已发送/.test(e.title)), false)
  })

  test('EDGE：同一段文字走三种用途各得其所；采用消息、复制、关闭都不代发；再点一次采用只算一次；拆解建议不覆盖没确认的手改', () => {
    const outcomes = (['result', 'steps', 'step'] as const).map((use) => {
      const s = withArt(use, use === 'steps' ? { stepsBy: 'ai' } : {})
      const once = reducer(s, { type: 'adopt', artifactId: 'a1' })
      const twice = reducer(once, { type: 'adopt', artifactId: 'a1' })
      assert.equal(twice, once, `${use}：第二次采用什么都不改`)
      return taskById(once, 't1')!
    })
    assert.equal(outcomes[0].status, 'done')
    assert.equal(outcomes[1].steps!.length, 3)
    assert.notEqual(outcomes[1].status, 'done')
    assert.notEqual(outcomes[2].status, 'done')
    // 本人改过步骤：拆解建议没确认就不替换
    const mine = withArt('steps', { steps: ['先看岗位要求', '列出缺的技能'], stepsBy: 'user' })
    assert.equal(needsReplaceConfirm(taskById(mine, 't1')!, ['打开岗位页面', '抄下三条要求', '对照简历标出缺口']), true)
    const blocked = reducer(mine, { type: 'adopt', artifactId: 'a1' })
    assert.equal(blocked, mine)
    assert.deepEqual(taskById(blocked, 't1')!.steps, ['先看岗位要求', '列出缺的技能'])
    const replaced = reducer(mine, { type: 'adopt', artifactId: 'a1', replaceSteps: true })
    assert.equal(taskById(replaced, 't1')!.steps!.length, 3)
  })

  test('BACKOUT：撤销采用回到采用前（步骤、任务、成果状态），撤销这件事另记一条；已经发出去的消息撤不回，照实说', () => {
    for (const use of ['result', 'steps', 'step'] as const) {
      const snap = withArt(use, use === 'steps' ? { stepsBy: 'ai' } : {})
      const adopted = reducer(snap, { type: 'adopt', artifactId: 'a1' })
      assert.notDeepEqual(adopted, snap)
      const back = reducer(adopted, { type: 'load', state: snap })
      assert.deepEqual(taskById(back, 't1'), taskById(snap, 't1'))
      assert.equal(back.artifacts[0].status, 'draft')
      const u = adoptUndo(snap.artifacts[0])
      assert.deepEqual(u.activity, { type: 'undo', taskId: 't1', data: { what: 'adopt', use, artifactId: 'a1' } })
      if (use === 'step') assert.match(u.toast, /撤不回/)
    }
  })
})

describe('F05 多模型连接管理', () => {
  test('合并后：本机档案和演示账号不连模型；账号也要服务可用、本人没关掉才用', () => {
    assert.equal(ai.aiUsable({ scope: 'local', status: STATUS, off: false }), false)
    assert.equal(ai.aiUsable({ scope: 'demo', status: STATUS, off: false }), false)
    assert.equal(ai.aiUsable({ scope: 'account', status: STATUS, off: true }), false)
    assert.equal(ai.aiUsable({ scope: 'account', status: { ...STATUS, ready: false, why: 'disabled' }, off: false }), false)
    assert.equal(ai.aiUsable({ scope: 'account', status: STATUS, off: false }), true)
  })
})

describe('F06 真实模型给一步', () => {
  const okFetch = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

  test('V2 原行为：本人确认后发送当前标题拿一步；失败时退回本地建议', async () => {
    const r = await ai.suggest({ kind: 'step' }, { fetchFn: okFetch({ step: '先写称呼', by: { name: '模拟服务甲' } }) })
    assert.deepEqual(r, { ok: true, step: '先写称呼', steps: undefined, by: '模拟服务甲' })
    const down = await ai.suggest({ kind: 'step' }, { fetchFn: okFetch({ code: 'overloaded' }, 502) })
    assert.deepEqual(down, { ok: false, why: 'down' })
  })

  test('合并后：离线不发请求；超时按自己的截止时间放弃；拿到或失败都不碰已写的随手写', async () => {
    let called = 0
    const r1 = await ai.suggest({ kind: 'step' }, { online: false, fetchFn: (async () => (called++, new Response('{}'))) as unknown as typeof fetch })
    assert.deepEqual(r1, { ok: false, why: 'offline' })
    assert.equal(called, 0)
    const hang = ((_: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    const t0 = Date.now()
    const r2 = await ai.suggest({ kind: 'step' }, { fetchFn: hang, timeoutMs: 50 })
    assert.deepEqual(r2, { ok: false, why: 'timeout' })
    assert.ok(Date.now() - t0 < 2000)
    const s = session('direct', { text: '老师您好，', cursor: 5, myStep: '先打开邮箱' })
    assert.equal(ai.applyAi(s, 't1', 'step', { ok: false, why: 'timeout' }), false)
    assert.equal(ai.applyAi(s, 't1', 'step', { ok: true, step: '先写称呼', by: '模拟服务甲' }), true)
    assert.equal(s.ai!.step, '先写称呼')
    assert.equal(s.text, '老师您好，')
    assert.equal(s.cursor, 5)
    assert.equal(s.myStep, '先打开邮箱')
  })
})

describe('F07 AI 生成一步或三步', () => {
  test('EXT：逐步引导拿到 AI 的三小步，从第一步开始；“换一组”再换', () => {
    const s = session('guide', { guide: 2 })
    ai.applyAi(s, 't1', 'steps', { ok: true, steps: ['打开邮件', '写称呼', '写一句正文'], by: '模拟服务甲' })
    assert.equal(s.guide, 0)
    assert.equal(ai.leadOf('guide', s, '内置的第一步').text, '打开邮件')
    s.guide = 1
    assert.equal(ai.leadOf('guide', s, '内置的第二步').text, '写称呼')
    ai.applyAi(s, 't1', 'steps', { ok: true, steps: ['甲', '乙', '丙'], by: '模拟服务甲' })
    assert.equal(ai.leadOf('guide', s, 'x').text, '甲')
  })

  test('合并后：AI 的建议只是这一轮的临时建议，不改正式的步骤清单；本人确认“写进步骤清单”才写回', () => {
    const t = task('t1', '回复导师的邮件', '学习', { steps: ['打开邮箱', '回复'], stepsDone: [0] })
    let st = stateWith([t])
    const s = session('guide')
    ai.applyAi(s, 't1', 'steps', { ok: true, steps: ['打开邮件', '写称呼', '写一句正文'], by: '模拟服务甲' })
    assert.deepEqual(taskById(st, 't1')!.steps, ['打开邮箱', '回复'])
    st = reducer(st, { type: 'set_steps', taskId: 't1', steps: s.ai!.steps!.map((text) => ({ text, done: false })), by: 'user' })
    assert.deepEqual(taskById(st, 't1')!.steps, ['打开邮件', '写称呼', '写一句正文'])
    assert.deepEqual(taskById(st, 't1')!.stepsDone, [])
  })
})

describe('F08 AI 针对卡点换办法', () => {
  test('EXT：先给内置的办法；AI 换过的办法只对同一个原因生效；请求带上原因和已给的建议', () => {
    const s = session('direct', { reason: 'afraid', help: 1 })
    assert.deepEqual(ai.tipOf(s), { text: modes.HELP.afraid.tip, by: 'local' })
    ai.applyAi(s, 't1', 'stuck', { ok: true, step: '只写一句给自己看的', by: '模拟服务甲' }, 'afraid')
    assert.equal(ai.tipOf(s)!.by, 'ai')
    s.reason = 'tired'
    assert.equal(ai.tipOf(s)!.by, 'local', '换了原因就回到内置办法')
    const body = ai.requestOf('stuck', { title: '写周报', reason: 'afraid', current: modes.HELP.afraid.tip, conn: 'c1', dest: 'd' })
    assert.deepEqual(Object.keys(body).sort(), ['conn', 'current', 'dest', 'kind', 'reason', 'title'])
  })

  test('合并后：自适应陪跑还没到提示时间时主动求助，内置办法立刻就有，不等自动提示', () => {
    const s = session('auto', { auto: { arm: 3, reason: 'cold', shown: false }, reason: 'too_big', help: 1 })
    const round = openAutoRound(2000)
    assert.equal(autoDue(round, { now: Date.now(), paused: false, visible: true, composing: false, cap: 5 }), false, '自动提示还没到点')
    assert.equal(autoDue(openAutoRound(50_000), { now: Date.now(), paused: false, visible: true, composing: false, cap: 5 }), true, '对照：过了 45 秒才到点')
    assert.deepEqual(ai.tipOf(s), { text: modes.HELP.too_big.tip, by: 'local' })
  })
})

describe('F09 按档案和模型服务授权（重点，前端部分）', () => {
  test('EXT：只有对得上现在的连接和地址的许可才算“已允许直接发送”', () => {
    assert.equal(ai.trusted(STATUS), false)
    assert.equal(ai.trusted({ ...STATUS, consent: { conn: 'c1', dest: 'http://127.0.0.1:9', at: '' } }), true)
    assert.equal(ai.trusted({ ...STATUS, consent: { conn: 'c0', dest: 'http://127.0.0.1:9', at: '' } }), false)
    assert.equal(ai.trusted({ ...STATUS, consent: { conn: 'c1', dest: 'http://other:9', at: '' } }), false)
  })

  test('EDGE：请求体只有标题、原因、已给的建议和连接信息；随手写、自拟第一步、留话都拼不进去', () => {
    const s = session('direct', { text: '随手写的正文', myStep: '先打开邮箱', reason: 'afraid' })
    const body = ai.requestOf('step', { title: s.title, current: '打开一封空白草稿', conn: 'c1', dest: 'd', ...({ text: s.text, myStep: s.myStep, note: '下次留话' } as object) })
    assert.deepEqual(Object.keys(body).sort(), ['conn', 'current', 'dest', 'kind', 'title'])
    assert.equal(JSON.stringify(body).includes('随手写'), false)
  })

  test('EDGE：许可不在任务快照里（备份、恢复、换账号都不会带上它）；本机档案存的键里也没有', () => {
    const json = JSON.stringify(upgradeState({ ...stateWith([task('t1', '甲', '求职')]), version: 8 } as never))
    assert.equal(/consent|aiOK|trusted/i.test(json), false)
  })

  test('EDGE：自适应的自动提示不请求模型；只在本人选的“给我一步”“逐步引导”、已允许直接发送时自动请', () => {
    const base = { usable: true, trusted: true, resumed: false, quiet: false }
    assert.equal(ai.autoAsk('auto', base), null)
    assert.equal(ai.autoAsk('quiet', base), null)
    assert.equal(ai.autoAsk('nudge', base), null)
    assert.equal(ai.autoAsk('self', base), null)
    assert.equal(ai.autoAsk('direct', base), 'step')
    assert.equal(ai.autoAsk('guide', base), 'steps')
    assert.equal(ai.autoAsk('direct', { ...base, trusted: false }), null, '没允许直接发送就要本人点')
    assert.equal(ai.autoAsk('direct', { ...base, resumed: true }), null)
  })

  test('BACKOUT：关掉 AI 建议时取消正在等的请求；迟到的结果（换了一件事、这一轮结束了）丢掉', async () => {
    const ctl = new AbortController()
    const hang = ((_: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    const pending = ai.suggest({ kind: 'step' }, { fetchFn: hang, signal: ctl.signal, timeoutMs: 10_000 })
    ctl.abort()
    assert.deepEqual(await pending, { ok: false, why: 'cancelled' })
    const late = { ok: true as const, step: '迟到的建议', by: '模拟服务甲' }
    assert.equal(ai.applyAi(null, 't1', 'step', late), false)
    const other = session('direct', { task: 't2' })
    assert.equal(ai.applyAi(other, 't1', 'step', late), false)
    assert.equal(other.ai, undefined)
  })
})

describe('F10 自动提示与实验隔离', () => {
  test('V2 原行为：自适应的自动提示按计划时间出现，用固定文案，完全不依赖模型服务', async () => {
    // 模型服务不可用（这里任何网络请求都会失败）：自动提示照样按时到点
    const { r, calls } = await offline(() => autoDue(openAutoRound(50_000), { now: Date.now(), paused: false, visible: true, composing: false, cap: 5 }))
    assert.equal(calls, 0)
    assert.equal(r, true)
    assert.ok(ARMS.every((a) => !('model' in a)), '方案里只有时间和方式，提示文字来自固定文案')
  })

  test('合并后：AI 建议的记录不算提示曝光、不算动手证据；服务器只收种类和结果', () => {
    const T = Date.parse('2026-12-21T02:00:00.000Z')
    const ev = (id: string, type: CoachEvent['type'], t: number, data?: CoachEvent['data']): CoachEvent => ({ id, round: 'r1', seq: t, type, at: new Date(T + t).toISOString(), offsetMin: 480, page: 'pA', mono: t, source: 'app', ...(data ? { data } : {}) })
    const events = [
      ev('r1:start', 'round_start', 0, { task: 't1', entry: 'round', planning: '学习', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'direct' }),
      ev('r1:ai1', 'ai_suggest', 1000, { ask: 'step', result: 'ok' }),
      ev('r1:ai2', 'ai_suggest', 2000, { ask: 'stuck', result: 'timeout' }),
    ]
    const r = projectRounds(events).rounds[0]
    assert.equal(r.evidence.hintShown, 0)
    assert.equal(r.evidence.started, 'unknown')
    assert.equal(r.aiSuggest, 1)
    assert.equal(typeof checkCoachEvent(events[1]), 'object')
    assert.match(String(checkCoachEvent({ ...events[1], data: { ask: 'step', result: 'ok', text: '先写称呼' } })), /不能有 text/)
    assert.match(String(checkCoachEvent({ ...events[1], data: { ask: 'step', result: '先写称呼' } })), /值不对/)
  })
})

after(() => storage.clear())
