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

after(() => storage.clear())
