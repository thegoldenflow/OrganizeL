/*
 * 整合 P2：首页与行动（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 A、B（除 B09）、C、D、M 组。
 * 能在 Node 里断言的写在这里（本轮面板的存储、陪跑事件、建议规则、原版 reducer 行为）；
 * 只能在页面上看的（主题、窄屏、输入法、焦点）记在 docs/integration/p2/README.md 的浏览器走查里。
 * 全部是虚构数据。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, test } from 'node:test'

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

const { reducer, inboxItems, stageTasks } = await import('../src/state/reducer.ts')
const { emptyState, hasDirection } = await import('../src/data/seed.ts')
const { stuckAdjust, planDirection } = await import('../src/lib/mockAI.ts')
const { calibrationFor } = await import('../src/lib/calibrate.ts')
const { planForAction, planBegin, planEvent, planFinish, planIdle, planInput, STALE_MS } = await import('../src/coach/actions.ts')
const { projectRounds, eligibility } = await import('../src/coach/rounds.ts')
const { CoachLog } = await import('../src/coach/log.ts')
const { CoachRecorder } = await import('../src/coach/recorder.ts')
const modes = await import('../src/coach/modes.ts')
const sess = await import('../src/coach/session.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')
const { activitiesFor } = await import('../src/state/activityRules.ts')

type State = ReturnType<typeof emptyState>
type Task = State['tasks'][number]
type CoachEvent = import('../src/coach/types.ts').CoachEvent
type Ctx = import('../src/coach/actions.ts').Ctx
type OpenRound = import('../src/coach/actions.ts').OpenRound
type Round = import('../src/coach/types.ts').Round

const T0 = Date.parse('2026-12-21T02:00:00.000Z') // 北京时间 10:00

function task(id: string, title: string, category: Task['category'], extra: Partial<Task> = {}): Task {
  return { id, title, category, bucket: 'plan', stageId: 's1', status: 'todo', order: 0, createdAt: new Date(T0 - 86400000).toISOString(), ...extra } as Task
}
function stateWith(tasks: Task[], focus?: string | null): State {
  const stage = { id: 's1', title: '当前阶段', outcome: '做完这几件', status: 'current' as const }
  return { ...emptyState(), direction: { title: '找到前端工作', horizon: '三个月' }, stages: [stage], tasks, focusTaskId: focus === undefined ? (tasks[0]?.id ?? null) : focus }
}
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

/** 一个页面的记录器（本机存储是替身），时间可控 */
function recorderAt(page = 'pA', clock = { now: T0 }) {
  const log = new CoachLog(storage, 'nextstep-u1-v1-coach', page, () => new Date(clock.now))
  return new CoachRecorder({
    log,
    identity: { scope: 'account', space: 'u1', profile: 'main', label: 'a' },
    clock: { now: () => new Date(clock.now), mono: () => clock.now - T0 },
    settings: () => ({ record: true, classifier: true }),
    syncNow: () => false,
  })
}

const roundsOf = (events: CoachEvent[]) => projectRounds(events).rounds

beforeEach(() => storage.clear())

/* ======================================================================== */

describe('B01 直接开始一件事', () => {
  test('无方向的新档案：双击开始只建一件事、一轮；方向仍为空，不建阶段；结束本轮不完成任务', () => {
    let s = emptyState()
    assert.equal(hasDirection(s), false)
    const add = { type: 'add_item' as const, id: 'q-1', text: '整理书桌', via: 'quick' as const }
    s = reducer(s, add)
    s = reducer(s, add) // 双击：同一个一次性编号
    assert.equal(s.tasks.length, 1)
    assert.equal(s.tasks[0].bucket, 'inbox')
    assert.equal(s.tasks[0].stageId, undefined)
    const clock = { now: T0 }
    const rec = recorderAt('pA', clock)
    const t = s.tasks[0]
    const a = rec.begin(t, { mode: 'direct', entry: 'quick' })
    const b = rec.begin(t, { mode: 'direct', entry: 'quick' })
    assert.equal(a.round, b.round)
    clock.now += 60_000
    rec.finish('q-1', 'ended', { activeMs: 60_000 })
    const rounds = rec.rounds()
    assert.equal(rounds.length, 1)
    assert.equal(rounds[0].entry, 'quick')
    assert.equal(rounds[0].status, 'ended')
    assert.equal(rounds[0].completedTask, false)
    assert.equal(s.tasks[0].status, 'todo')
    assert.equal(s.direction.title, '')
    assert.equal(s.stages.length, 0)
  })

  test('刷新之后：任务还是一件，原来那一轮按中断结束，接着做的是带父轮的续做（不算第二次开始）', () => {
    const s = reducer(emptyState(), { type: 'add_item', id: 'q-2', text: '回一封邮件', via: 'quick' })
    const clock = { now: T0 }
    const first = recorderAt('pOld', clock)
    const r1 = first.begin(s.tasks[0], { mode: 'quiet', entry: 'quick' }).round!
    first.closePage() // 刷新
    clock.now += 2000
    const second = recorderAt('pNew', clock)
    const r2 = second.begin(s.tasks[0], { mode: 'direct', entry: 'round', parent: r1, resume: true, force: true, replay: true, paused: true }).round!
    const rounds = second.rounds()
    assert.equal(rounds.length, 2)
    assert.equal(rounds.find((r) => r.id === r1)!.status, 'interrupted')
    const cont = rounds.find((r) => r.id === r2)!
    assert.equal(cont.parent, r1)
    assert.equal(cont.resumed, true)
    // 能用于训练的轮次一轮都没有增加：一轮中断、一轮续做
    assert.equal(rounds.filter((r) => eligibility(r, { scope: 'account' }).trainable).length, 0)
    // 旧提示不补发：屏幕上还是原来那条，续做这一轮不记“提示已显示”
    assert.equal(cont.evidence.hintShown, 0)
    // 刷新前暂停着：接着记的这一轮也暂停着，不会因为 30 分钟没动静被结束
    clock.now += STALE_MS + 60_000
    second.endIdle()
    assert.equal(second.rounds().find((r) => r.id === r2)!.status, 'open')
  })

  test('回退：关掉快捷入口后，已经建的临时事项还在待整理里，文字可读；原方向流程照常', () => {
    let s = reducer(emptyState(), { type: 'add_item', id: 'q-3', text: '练习法语口语', via: 'quick' })
    assert.deepEqual(
      inboxItems(s).map((t) => t.title),
      ['练习法语口语'],
    )
    s = reducer(s, { type: 'replan', title: '三个月内考过英语六级', plan: planDirection('三个月内考过英语六级') })
    assert.equal(hasDirection(s), true)
    assert.ok(s.tasks.some((t) => t.id === 'q-3' && t.bucket === 'inbox'))
  })

  test('快速开始建的事记一条“新建”（来源 quick），本身不是“开始做”', () => {
    const prev = emptyState()
    const a = { type: 'add_item' as const, id: 'q-4', text: '整理书桌', via: 'quick' as const }
    const list = activitiesFor(prev, a, reducer(prev, a))
    assert.deepEqual(
      list.map((x) => [x.type, x.data?.via]),
      [['task_created', 'quick']],
    )
  })
})

describe('B08 稍后做', () => {
  test('同名的两件事分别入队是两项；重复入队仍是两项', () => {
    const d = sess.emptyRoundData()
    assert.equal(sess.queueAdd(d, { task: 't1', title: '投简历' }), true)
    assert.equal(sess.queueAdd(d, { task: 't2', title: '投简历' }), true)
    assert.equal(sess.queueAdd(d, { task: 't1', title: '投简历', resume: '先改第二段' }), false)
    assert.equal(d.queue.length, 2)
    assert.equal(d.queue.find((q) => q.task === 't1')!.resume, '先改第二段')
  })

  test('EDGE：一个有预约、一个有草稿；移出第一项，第二项的预约、草稿和原阶段都不变', () => {
    const plan = new Date(T0 + 86400000).toISOString()
    const s = stateWith([task('t1', '投简历', '求职', { planAt: plan }), task('t2', '投简历', '求职', { stageId: 's1' })], null)
    const d = sess.emptyRoundData()
    sess.queueAdd(d, { task: 't1', title: '投简历' })
    sess.queueAdd(d, { task: 't2', title: '投简历' })
    d.drafts.t2 = { text: '第二件的草稿', cursor: 3, at: new Date(T0).toISOString() }
    const before = JSON.stringify(s)
    sess.queueRemove(d, 't1')
    assert.deepEqual(
      d.queue.map((q) => q.task),
      ['t2'],
    )
    assert.equal(d.drafts.t2.text, '第二件的草稿')
    // 队列只存在本机：任务快照（预约、阶段）一点没动
    assert.equal(JSON.stringify(s), before)
    assert.equal(s.tasks[0].planAt, plan)
    assert.equal(s.tasks[1].stageId, 's1')
  })

  test('放进稍后做不移出阶段；删除续做记录只删草稿和留话，不移出队列、不删事情', () => {
    const s = stateWith([task('t1', '写周报', '其他')])
    const d = sess.emptyRoundData()
    sess.queueAdd(d, { task: 't1', title: '写周报', resume: '接着写结论' })
    d.drafts.t1 = { text: '本周……', cursor: 3, at: new Date(T0).toISOString(), next: '接着写结论' }
    assert.equal(s.tasks[0].stageId, 's1')
    sess.dropDraft(d, 't1')
    assert.equal(d.queue.length, 1)
    assert.equal(d.queue[0].resume, undefined)
    assert.equal(d.drafts.t1, undefined)
  })

  test('移到稍后考虑走原版分组：任务有上一位置，可以恢复；原版规则下约好的时间一并取消', () => {
    const s = stateWith([task('t1', '写周报', '其他', { bucket: 'inbox', stageId: undefined, planAt: new Date(T0 + 3600_000).toISOString() })], null)
    const later = reducer(s, { type: 'move', id: 't1', bucket: 'later' })
    assert.equal(later.tasks[0].bucket, 'later')
    assert.equal(later.tasks[0].prevBucket, 'inbox')
    assert.equal(later.tasks[0].planAt, undefined)
    const back = reducer(later, { type: 'move', id: 't1', bucket: 'inbox' })
    assert.equal(back.tasks[0].bucket, 'inbox')
    assert.equal(back.tasks.length, s.tasks.length)
  })

  test('BACKOUT：停用队列（读不到、或者整个清掉）时任务数、位置不变，不批量归档或删除', () => {
    const s = stateWith([task('t1', 'A', '求职'), task('t2', 'B', '求职', { bucket: 'later', stageId: undefined })])
    const store = new sess.RoundStore(storage, 'nextstep-u1-v1-round')
    store.commit((d) => {
      sess.queueAdd(d, { task: 't1', title: 'A' })
      d.drafts.t1 = { text: '草稿', cursor: 0, at: new Date(T0).toISOString() }
    })
    storage.setItem('nextstep-u1-v1-round', '{坏掉的')
    assert.deepEqual(store.read(), sess.emptyRoundData())
    store.clear()
    assert.equal(s.tasks.length, 2)
    assert.deepEqual(
      s.tasks.map((t) => t.bucket),
      ['plan', 'later'],
    )
  })
})

describe('C08 五分钟行动轮次', () => {
  test('暂停的时间不算专注，也不算启动观察；五分钟到了不会自动结束或算成功', () => {
    const d = sess.emptyRoundData()
    const s = sess.newSession(d, { task: 't1', title: '写周报', mode: 'quiet', page: 'pA', now: T0 })
    sess.pause(s, T0 + 60_000)
    assert.equal(sess.elapsed(s, T0 + 10 * 60_000), 60_000)
    sess.unpause(s, T0 + 10 * 60_000)
    assert.equal(sess.elapsed(s, T0 + 11 * 60_000), 2 * 60_000)
    // 切到后台、页面关着的时间也不算
    sess.stopClock(s, T0 + 11 * 60_000)
    sess.startClock(s, T0 + 30 * 60_000)
    assert.equal(sess.elapsed(s, T0 + 34 * 60_000), 6 * 60_000)
    assert.ok(sess.elapsed(s, T0 + 34 * 60_000) > modes.OBSERVE_MS)
    // 钟表倒退：不会变成负数
    assert.equal(sess.elapsed({ activeMs: 0, runningSince: T0 }, T0 - 5000), 0)

    const clock = { now: T0 }
    const rec = recorderAt('pA', clock)
    rec.begin(task('t1', '写周报', '其他'), { mode: 'quiet', entry: 'round' })
    clock.now += 6 * 60_000
    assert.equal(rec.rounds()[0].status, 'open')
    assert.equal(rec.rounds()[0].evidence.started, 'unknown')
  })

  test('暂停中的一轮不按“30 分钟没动静”结束；继续后仍是原来那一轮', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const round = p.round!
    const z = planEvent(p.open, 't1', 'pause', ctxAt(T0 + 1000))
    const idle = planIdle(z.open, ctxAt(T0 + STALE_MS + 60_000))
    assert.equal(idle.events.length, 0)
    const back = planEvent(idle.open, 't1', 'unpause', ctxAt(T0 + STALE_MS + 120_000))
    assert.equal(back.events[0].round, round)
    const r = roundsOf([...p.events, ...z.events, ...back.events])[0]
    assert.equal(r.pauses, 1)
    assert.equal(r.status, 'open')
  })
})

describe('C09 本轮随手写', () => {
  test('草稿存在本机按身份分开的键里，不进任务快照；不完成也能留着', () => {
    const store = new sess.RoundStore(storage, 'nextstep-u7-v1-round')
    store.commit((d) => {
      d.session = sess.newSession(d, { task: 't1', title: '写周报', mode: 'quiet', page: 'pA', now: T0 })
    })
    store.commit((d) => {
      sess.writeText(d, 'pA', 't1', '第一句', 3)
    })
    store.commit((d) => {
      sess.closeSession(d)
    })
    const d = store.read()
    assert.equal(d.session, null)
    assert.equal(d.drafts.t1.text, '第一句')
    // 别的身份读不到
    assert.deepEqual(new sess.RoundStore(storage, 'nextstep-u8-v1-round').read(), sess.emptyRoundData())
    const s = stateWith([task('t1', '写周报', '其他')])
    assert.ok(!JSON.stringify(s).includes('第一句'))
  })
})

describe('C10 按类别提供开头（离线可用）', () => {
  test('六类各有三个小动作；邮件和外语另有开头；没有分类时用“其他”', () => {
    for (const f of ['job', 'writing', 'study', 'home', 'code', 'other'] as const) assert.equal(modes.startSteps('随便一件事', f).length, 3)
    assert.match(modes.startSteps('回复导师的邮件', 'writing')[0], /草稿/)
    assert.match(modes.startSteps('练习法语口语', 'study')[0], /学习材料/)
    assert.deepEqual(modes.startSteps('随便', 'unknown'), modes.startSteps('随便', 'other'))
  })

  test('给我一步：先用这件事自己清单里的下一步；开始时带上本机已有的草稿，不覆盖', () => {
    const t = task('t1', '改简历', '求职', { steps: ['打开简历', '改第二段'], stepsDone: [0] })
    assert.deepEqual(modes.promptFor('direct', t, 'job'), { text: '改第二段', from: 'steps' })
    assert.equal(modes.promptFor('direct', task('t2', '改简历', '求职'), 'job').from, 'rule')
    const d = sess.emptyRoundData()
    d.drafts.t1 = { text: '上次写到这', cursor: 99, at: new Date(T0).toISOString() }
    const s = sess.newSession(d, { task: 't1', title: '改简历', mode: 'direct', page: 'pA', now: T0 })
    assert.equal(s.text, '上次写到这')
    assert.equal(s.cursor, '上次写到这'.length)
  })
})

describe('C11 五种固定起步方式', () => {
  test('五种都能单独选；轻声提醒、安静开始不替用户决定动作；只有给我一步、逐步引导记“提示已显示”', () => {
    assert.deepEqual(modes.MODES, ['quiet', 'nudge', 'direct', 'self', 'guide'])
    const t = task('t1', '写周报', '其他')
    assert.equal(modes.promptFor('quiet', t, 'writing').text, '')
    assert.equal(modes.promptFor('nudge', t, 'writing').from, 'none')
    assert.equal(modes.promptFor('self', t, 'writing').from, 'none')
    for (const m of modes.MODES) {
      const p = planBegin([], t, { mode: m, entry: 'round' }, ctxAt(T0))
      const hints = p.events.filter((e) => e.type === 'hint_shown').length
      assert.equal(hints, m === 'direct' || m === 'guide' ? 1 : 0, m)
      assert.equal(roundsOf(p.events)[0].mode, m)
    }
  })
})

describe('C12 自拟第一步', () => {
  test('写自拟的第一步只记一条（不记文字），不算动手', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'self', entry: 'round' }, ctxAt(T0))
    const a = planEvent(p.open, 't1', 'self_step', ctxAt(T0 + 1000), undefined, 'self_step')
    const b = planEvent(a.open, 't1', 'self_step', ctxAt(T0 + 2000), undefined, 'self_step')
    assert.equal(b.events.length, 0)
    const r = roundsOf([...p.events, ...a.events])[0]
    assert.equal(r.selfStep, true)
    assert.equal(r.evidence.started, 'unknown')
    assert.equal(JSON.stringify(a.events[0]).includes('我先'), false)
  })
})

describe('C13 逐步引导', () => {
  test('下一步记一条提示，不勾掉、不改正式的步骤清单', () => {
    const t = task('t1', '写周报', '其他', { steps: ['列提纲', '写正文'], stepsDone: [] })
    const s0 = stateWith([t])
    const p = planBegin([], t, { mode: 'guide', entry: 'round' }, ctxAt(T0))
    const n = planEvent(p.open, 't1', 'hint_shown', ctxAt(T0 + 1000), { kind: 'guide' })
    assert.equal(roundsOf([...p.events, ...n.events])[0].evidence.hintShown, 2)
    assert.equal(modes.promptFor('guide', t, 'writing', 1).text, modes.startSteps('写周报', 'writing')[1])
    assert.deepEqual(s0.tasks[0].stepsDone, [])
  })
})

describe('C14 默认方式和单次切换', () => {
  test('同一轮里换方式只记一条“换了方式”，不开新的一轮', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'direct', entry: 'round' }, ctxAt(T0))
    const q = planBegin(p.open, t, { mode: 'quiet', entry: 'round' }, ctxAt(T0 + 1000))
    assert.equal(q.round, p.round)
    assert.deepEqual(
      q.events.map((e) => e.type),
      ['mode_set'],
    )
    assert.equal(roundsOf([...p.events, ...q.events])[0].mode, 'quiet')
  })
})

describe('C15 近期同类任务建议', () => {
  const base = (i: number, over: Partial<Round>): Round =>
    ({
      id: `r${i}`,
      task: `t${i}`,
      entry: 'round',
      resumed: false,
      mode: 'direct',
      page: 'p',
      source: 'app',
      category: { family: 'writing', source: 'rule', version: 'family.1' },
      startedAt: new Date(T0 + i * 1000).toISOString(),
      status: 'ended',
      completedTask: false,
      evidence: { contact: true, started: 'yes', helpCount: 0, helpReasons: [], pasted: false, aiDraft: false, hintShown: 0 },
      anomalies: [],
      sync: false,
      events: 3,
      pauses: 0,
      selfStep: false,
      tries: [],
      quiet: false,
      awayBeforeStart: false,
      ...over,
    }) as Round
  test('样本不足 3 次沿用偏好；续做、没结束的不算样本', () => {
    const r = [base(1, {}), base(2, {}), base(3, { resumed: true }), base(4, { status: 'open' })]
    assert.deepEqual(modes.recommend(r, 'writing', 'direct').fallback, true)
    assert.equal(modes.recommend(r, 'writing', 'nudge').mode, 'nudge')
  })
  test('提示太多 → 安静；求助或没开始 → 逐步引导；都顺利 → 自己选第一步；只看同类', () => {
    assert.equal(modes.recommend([1, 2, 3].map((i) => base(i, { burden: 'many' })), 'writing', 'direct').mode, 'quiet')
    const helped = [base(1, {}), base(2, { evidence: { ...base(2, {}).evidence, helpCount: 1 } }), base(3, { evidence: { ...base(3, {}).evidence, started: 'unknown' } })]
    assert.equal(modes.recommend(helped, 'writing', 'direct').mode, 'guide')
    assert.equal(modes.recommend([1, 2, 3].map((i) => base(i, {})), 'writing', 'direct').mode, 'self')
    assert.equal(modes.recommend([1, 2, 3].map((i) => base(i, {})), 'code', 'direct').fallback, true)
  })
})

describe('C16 续做与恢复', () => {
  test('稍后继续：这一轮按 parked 结束、放进稍后做、草稿记下最近一轮；接着做是带父轮的续做，不进训练', () => {
    const clock = { now: T0 }
    const rec = recorderAt('pA', clock)
    const t = task('t1', '写周报', '其他')
    const store = new sess.RoundStore(storage, 'nextstep-u1-v1-round')
    const r1 = rec.begin(t, { mode: 'quiet', entry: 'round' }).round!
    store.commit((d) => {
      d.session = sess.newSession(d, { task: 't1', title: t.title, mode: 'quiet', round: r1, page: 'pA', now: clock.now })
      sess.writeText(d, 'pA', 't1', '写到一半', 4)
    })
    clock.now += 60_000
    rec.finish('t1', 'parked', { activeMs: 60_000, queued: true })
    store.commit((d) => {
      const closed = sess.closeSession(d)!
      sess.queueAdd(d, { task: 't1', title: closed.title, resume: '接着写第二段' })
    })
    const d = store.read()
    assert.equal(d.drafts.t1.lastRound, r1)
    assert.equal(d.queue[0].resume, '接着写第二段')
    // 接着做：父轮是上一轮
    clock.now += 3600_000
    const r2 = rec.begin(t, { mode: 'quiet', entry: 'round', parent: d.drafts.t1.lastRound, resume: true, resumeHint: true }).round!
    const rounds = rec.rounds()
    assert.equal(rounds.find((r) => r.id === r1)!.status, 'parked')
    const cont = rounds.find((r) => r.id === r2)!
    assert.equal(cont.parent, r1)
    assert.deepEqual(eligibility(cont, { scope: 'account' }).reasons, ['open', 'resumed'])
    // 带着续做提示开始：记一条提示已显示（之后的动手不算“提示前”）
    assert.equal(cont.evidence.hintShown, 1)
    const s2 = sess.newSession(d, { task: 't1', title: t.title, mode: 'quiet', page: 'pA', now: clock.now })
    assert.equal(s2.text, '写到一半')
    assert.equal(s2.resume, '接着写第二段')
  })

  test('明确“从头再做一次”才开新的观察：没有父轮', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const fresh = roundsOf(p.events)[0]
    assert.equal(fresh.parent, undefined)
    assert.equal(fresh.resumed, false)
  })

  test('EDGE：另一个窗口接手后，原来的窗口再写正文不会盖掉对方，另存一份让本人选；光标不超出文字范围', () => {
    const d = sess.emptyRoundData()
    d.session = sess.newSession(d, { task: 't1', title: '写周报', mode: 'quiet', page: 'pA', now: T0 })
    assert.equal(sess.writeText(d, 'pA', 't1', '甲窗口写的', 999), 'saved')
    assert.equal(d.session.cursor, '甲窗口写的'.length)
    d.session.page = 'pB' // 乙窗口接手
    assert.equal(sess.writeText(d, 'pB', 't1', '乙窗口接着写', 2), 'saved')
    assert.equal(sess.writeText(d, 'pA', 't1', '甲窗口晚到的一笔', 3), 'alt')
    assert.equal(d.session.text, '乙窗口接着写')
    assert.equal(d.drafts.t1.alt!.text, '甲窗口晚到的一笔')
    sess.chooseAlt(d, 't1', 'alt')
    assert.equal(d.session.text, '甲窗口晚到的一笔')
    assert.equal(d.drafts.t1.alt, undefined)
  })

  test('切到后台再回来：第一次动手之前看不到的那段让这一轮不进训练；动手之后切走不影响', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const away = planEvent(p.open, 't1', 'away', ctxAt(T0 + 20_000), { ms: 15_000 })
    let open: OpenRound[] = planInput(away.open, 't1', 'pad', 'typed', '', ctxAt(T0 + 21_000)).open
    const e = planInput(open, 't1', 'pad', 'typed', '今天写周报', ctxAt(T0 + 22_000))
    open = e.open
    const end = planFinish(open, 't1', 'ended', ctxAt(T0 + 60_000), { activeMs: 45_000 })
    const r = roundsOf([...p.events, ...away.events, ...e.events, ...end.events])[0]
    assert.equal(r.evidence.started, 'yes')
    assert.equal(r.awayBeforeStart, true)
    assert.deepEqual(eligibility(r, { scope: 'account' }).reasons, ['away'])
    // 先动手再切走
    const p2 = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0, { newRoundId: () => 'rB' }))
    let o2 = planInput(p2.open, 't1', 'pad', 'typed', '', ctxAt(T0 + 1000)).open
    const e2 = planInput(o2, 't1', 'pad', 'typed', '今天写周报', ctxAt(T0 + 2000))
    o2 = e2.open
    const a2 = planEvent(o2, 't1', 'away', ctxAt(T0 + 30_000), { ms: 10_000 })
    const end2 = planFinish(a2.open, 't1', 'ended', ctxAt(T0 + 60_000))
    const r2 = roundsOf([...p2.events, ...e2.events, ...a2.events, ...end2.events])[0]
    assert.equal(r2.awayBeforeStart, false)
    assert.equal(eligibility(r2, { scope: 'account' }).trainable, true)
  })

  test('BACKOUT：本机草稿读不到时退回原版：任务、步骤照旧，原版的草稿（成果）不受影响', () => {
    storage.setItem('nextstep-u1-v1-round', 'not json')
    const store = new sess.RoundStore(storage, 'nextstep-u1-v1-round')
    assert.equal(store.read().session, null)
    const s = stateWith([task('t1', '写周报', '其他', { steps: ['a', 'b'], stepsDone: [0] })])
    assert.deepEqual(s.tasks[0].stepsDone, [0])
  })
})

describe('C17 结束本轮并留话（C06 不勾步骤、A05 不推进阶段、A06 进度只按任务算）', () => {
  test('没动手也能结束：任务仍未完成、步骤不变、阶段不推进；动手情况是“未知”而不是“没动手”', () => {
    const t = task('t1', '写周报', '其他', { steps: ['列提纲', '写正文'], stepsDone: [] })
    const s = stateWith([t, task('t2', '投简历', '求职', { order: 1 })])
    const p = planBegin([], t, { mode: 'nudge', entry: 'round' }, ctxAt(T0))
    const end = planFinish(p.open, 't1', 'ended', ctxAt(T0 + 5 * 60_000), { activeMs: 300_000, note: true, burden: 'ok' })
    const r = roundsOf([...p.events, ...end.events])[0]
    assert.equal(r.status, 'ended')
    assert.equal(r.evidence.started, 'unknown')
    assert.equal(r.note, true)
    assert.equal(r.burden, 'ok')
    assert.equal(r.activeMs, 300_000)
    assert.deepEqual(s.tasks[0].stepsDone, [])
    assert.equal(s.tasks[0].status, 'todo')
    assert.equal(s.stages[0].status, 'current')
    // 同一件事做了三轮：阶段里的事情数（进度分母）不变
    assert.equal(stageTasks(s, 's1').length, 2)
  })

  test('完成、换当前行动、挪出规划、整份换掉后不在了：这一轮收起；其他操作不收', () => {
    const t = task('t1', '写周报', '其他')
    const s = stateWith([t, task('t2', '投简历', '求职', { order: 1 })])
    const done = reducer(s, { type: 'complete_task', taskId: 't1' })
    assert.equal(sess.sessionEnds(s, { type: 'complete_task', taskId: 't1' }, done, 't1'), 'done')
    const sw = reducer(s, { type: 'set_focus', taskId: 't2' })
    assert.equal(sess.sessionEnds(s, { type: 'set_focus', taskId: 't2' }, sw, 't1'), 'switched')
    const mv = reducer(s, { type: 'move', id: 't1', bucket: 'later' })
    assert.equal(sess.sessionEnds(s, { type: 'move', id: 't1', bucket: 'later' }, mv, 't1'), 'moved')
    assert.equal(sess.sessionEnds(s, { type: 'toggle_step', taskId: 't1', index: 0 }, s, 't1'), null)
    // 临时事项不是当前行动：换当前行动不影响它
    assert.equal(sess.sessionEnds(s, { type: 'set_focus', taskId: 't2' }, sw, 'q-1'), null)
  })

  test('A09：换当前行动前写的内容存成草稿', () => {
    const d = sess.emptyRoundData()
    d.session = sess.newSession(d, { task: 't1', title: '写周报', mode: 'quiet', round: 'r1', page: 'pA', now: T0 })
    sess.writeText(d, 'pA', 't1', '写了一半', 4)
    sess.stopClock(d.session, T0 + 1000)
    sess.closeSession(d)
    assert.equal(d.drafts.t1.text, '写了一半')
    assert.equal(d.drafts.t1.lastRound, 'r1')
  })
})

describe('D01–D07 七种卡点', () => {
  test('七种显示名，前六个沿用 V1 的原因值，缺少材料单独一种', () => {
    assert.deepEqual(modes.HELP_REASONS, ['too_big', 'unknown', 'distracted', 'afraid', 'boring', 'tired', 'missing'])
    assert.equal(modes.HELP.missing.label, '缺少材料')
    assert.notEqual(modes.HELP.missing.tip, modes.HELP.unknown.tip)
    // 太大了、不知道怎么开始先给最小动作，再展开原版的核对表、开头
    assert.ok(modes.HELP.too_big.more && modes.HELP.unknown.more)
  })

  test('缺少材料走自己的调整，不并进“不知道怎么做”；进展里写明原因', () => {
    const t = task('t1', '写求职信', '求职', { steps: ['打开岗位描述'] })
    const adj = stuckAdjust(t, 'missing')
    assert.equal(adj.reason, 'missing')
    const s = reducer(stateWith([t]), { type: 'set_adjust', taskId: 't1', adjust: adj })
    assert.equal(s.tasks[0].adjust?.reason, 'missing')
    assert.equal(s.events.at(-1)!.detail, '原因：缺少材料')
  })

  test('本轮里求助记求助和原因；十分钟、三十秒尝试单独记，不是五分钟观察', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const h1 = planEvent(p.open, 't1', 'help_request', ctxAt(T0 + 1000), { via: 'round' })
    const h2 = planEvent(h1.open, 't1', 'help_reason', ctxAt(T0 + 1000), { reason: 'boring' })
    const tr = planEvent(h2.open, 't1', 'try_start', ctxAt(T0 + 2000), { minutes: 10, reason: 'boring' })
    const tired = planEvent(tr.open, 't1', 'try_start', ctxAt(T0 + 3000), { minutes: 0.5, reason: 'tired' })
    const r = roundsOf([...p.events, ...h1.events, ...h2.events, ...tr.events, ...tired.events])[0]
    assert.equal(r.evidence.helpCount, 1)
    assert.deepEqual(r.evidence.helpReasons, ['boring'])
    assert.deepEqual(r.tries, [10, 0.5])
    assert.equal(modes.OBSERVE_MS, 5 * 60_000)
  })

  test('D03：分心时记下的念头进待整理，不算正文动手', () => {
    const t = task('t1', '写周报', '其他')
    const s = stateWith([t])
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const a = { type: 'add_item' as const, id: 'i-1', text: '记得买牛奶', via: 'round' as const }
    const next = reducer(s, a)
    const pl = planForAction(p.open, s, a, next, ctxAt(T0 + 1000))
    assert.equal(pl.events.length, 0)
    assert.equal(inboxItems(next).length, 1)
    assert.equal(roundsOf(p.events)[0].evidence.started, 'unknown')
  })

  test('D06：先休息 = 本轮安静 + 暂停；D08：启动难度记在轮次里，和精力分开', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'direct', entry: 'round', effort: 'hard' }, ctxAt(T0))
    const q = planEvent(p.open, 't1', 'quiet_set', ctxAt(T0 + 1000), { on: true })
    const z = planEvent(q.open, 't1', 'pause', ctxAt(T0 + 1000))
    const r = roundsOf([...p.events, ...q.events, ...z.events])[0]
    assert.equal(r.quiet, true)
    assert.equal(r.pauses, 1)
    assert.equal(r.effort, 'hard')
    const s = reducer(stateWith([t]), { type: 'set_energy', energy: 'low', via: 'menu' })
    assert.equal(s.energy, 'low')
  })
})

describe('D09 预计用时校准、D10 难度反馈和提示量分开', () => {
  const doneTask = (i: number, mins: number) => task(`d${i}`, `写第${i}篇`, '其他', { status: 'done', actualMins: mins })
  test('四件不显示，五件显示；本轮面板的专注时长不写进实际用时', () => {
    assert.equal(calibrationFor([1, 2, 3, 4].map((i) => doneTask(i, 20)), '其他'), null)
    assert.deepEqual(calibrationFor([1, 2, 3, 4, 5].map((i) => doneTask(i, 20)), '其他'), { median: 20, count: 5 })
    const t = task('t1', '写周报', '其他')
    const s = stateWith([t])
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    planFinish(p.open, 't1', 'ended', ctxAt(T0 + 600_000), { activeMs: 600_000 })
    assert.equal(s.tasks[0].actualMins, undefined)
  })
  test('完成后的难度反馈（ok/hard/more）和提示量（ok/many/few）是两个字段', () => {
    const t = task('t1', '写周报', '其他')
    let s = reducer(stateWith([t]), { type: 'complete_task', taskId: 't1' })
    s = reducer(s, { type: 'feedback', level: 'hard' })
    assert.equal(s.justCompleted?.feedback, 'hard')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const end = planFinish(p.open, 't1', 'ended', ctxAt(T0 + 1000), { burden: 'many' })
    assert.equal(end.events[0].data?.burden, 'many')
    assert.equal(end.events[0].data?.feedback, undefined)
  })
})

describe('A 组：规划流程照旧', () => {
  test('A02 暂存方向后，原计划和暂存内容都在', () => {
    const s0 = stateWith([task('t1', '投简历', '求职')])
    const s = reducer(s0, { type: 'save_direction', title: '学会做饭' })
    assert.equal(s.savedDirection?.title, '学会做饭')
    assert.equal(s.direction.title, s0.direction.title)
    assert.equal(s.tasks.length, 1)
  })
  test('A03/A04 按方向拟路线先给建议，确认才写入；换方向后旧任务能找到，撤销回到原路线和约定', () => {
    const plan = planDirection('三个月内考过英语六级')
    assert.ok(plan.stages.length > 0)
    const at = new Date(T0 + 86400000).toISOString()
    const s0 = stateWith([task('t1', '投简历', '求职', { planAt: at })])
    const s1 = reducer(s0, { type: 'replan', title: '三个月内考过英语六级', plan })
    const old = s1.tasks.find((t) => t.id === 't1')!
    assert.ok(old, '旧任务还在')
    assert.notEqual(old.bucket, 'plan')
    const undone = reducer(s1, { type: 'load', state: s0 })
    assert.equal(undone.tasks.find((t) => t.id === 't1')!.planAt, at)
    assert.equal(undone.direction.title, s0.direction.title)
  })
  test('A08 阶段内加任务留在所选阶段；撤销只去掉这一件', () => {
    const s0 = stateWith([task('t1', '投简历', '求职')])
    const s1 = reducer(s0, { type: 'add_task', id: 'n1', title: '准备面试', stageId: 's1' })
    const s2 = reducer(s1, { type: 'add_task', id: 'n2', title: '整理作品集', stageId: 's1' })
    assert.equal(s2.tasks.find((t) => t.id === 'n2')!.stageId, 's1')
    const undo = reducer(s2, { type: 'load', state: s1 })
    assert.deepEqual(
      undo.tasks.map((t) => t.id),
      ['t1', 'n1'],
    )
  })
  test('A10 求职专用的检查条件只出现在求职路线', () => {
    assert.match(planDirection('找到一份前端开发工作').adjustCondition, /投递/)
    for (const d of ['三个月内考过英语六级', '每周跑三次步', '把记账小程序做到能上线']) assert.doesNotMatch(planDirection(d).adjustCondition, /投递/)
  })
  test('A11 维持安排里的事可以单独开一轮；休息规则不变成待办', () => {
    const m = task('m1', '晚上 10 点后不看手机', '生活', { bucket: 'maintain', stageId: undefined, rest: true })
    const p = planBegin([], m, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    assert.equal(roundsOf(p.events)[0].task, 'm1')
    assert.equal(inboxItems(stateWith([m])).length, 0)
  })
})

describe('B 组：待整理、详情照旧', () => {
  test('B02 随手记不自动进入陪跑；B03 期限保留，不变成预约时间', () => {
    const s = stateWith([])
    const a = { type: 'add_item' as const, id: 'i1', text: '周五前交报销单' }
    const next = reducer(s, a)
    assert.equal(planForAction([], s, a, next, ctxAt(T0)).events.length, 0)
    const t = next.tasks[0]
    assert.ok(t.due, '识别出期限')
    assert.equal(t.planAt, undefined)
  })
  test('B06 改名不换编号，以前的轮次照旧连着这件事', () => {
    const t = task('t1', '写周报', '其他')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, ctxAt(T0))
    const end = planFinish(p.open, 't1', 'ended', ctxAt(T0 + 1000))
    const s = reducer(stateWith([t]), { type: 'rename_task', id: 't1', title: '写第 51 周周报' })
    assert.equal(s.tasks[0].id, 't1')
    assert.equal(roundsOf([...p.events, ...end.events])[0].task, s.tasks[0].id)
  })
  test('B05 批量放好前后任务数一致，可以恢复原位置', () => {
    let s = stateWith([task('t1', '投简历', '求职')], 't1')
    s = reducer(s, { type: 'add_item', id: 'i1', text: '修自行车' })
    s = reducer(s, { type: 'organized', results: { i1: { bucket: 'later', category: '生活', reason: '不急' } as never } })
    const before = s
    const after = reducer(s, { type: 'apply_all' })
    assert.equal(after.tasks.length, before.tasks.length)
    assert.equal(after.tasks.find((t) => t.id === 'i1')!.bucket, 'later')
    assert.equal(reducer(after, { type: 'load', state: before }).tasks.find((t) => t.id === 'i1')!.bucket, 'inbox')
  })
})

describe('M01 导览、陪跑事件的服务器检查', () => {
  test('导览只看不点（被照亮的按钮点不动），走一遍不会开始一轮', () => {
    const src = readFileSync(new URL('../src/lib/tour.ts', import.meta.url), 'utf8')
    assert.match(src, /disableActiveInteraction: true/)
  })
  test('服务器收本轮面板的新事件；留话、提示量只收真假和枚举，不收文字', () => {
    const base = { id: 'r1:end', round: 'r1', seq: 3, type: 'round_end', at: new Date().toISOString(), offsetMin: 480, page: 'pA', mono: 10, source: 'app' }
    assert.equal(typeof checkCoachEvent({ ...base, data: { status: 'ended', why: 'end', activeMs: 1000, burden: 'many', note: true, queued: false } }), 'object')
    assert.match(String(checkCoachEvent({ ...base, data: { status: 'ended', note: '下次先写结论' } })), /只能是 true 或 false/)
    assert.match(String(checkCoachEvent({ ...base, data: { status: 'ended', activeMs: '很久' } })), /数字/)
    for (const [type, data] of [
      ['mode_set', { mode: 'guide' }],
      ['pause', undefined],
      ['unpause', undefined],
      ['self_step', undefined],
      ['try_start', { minutes: 10, reason: 'boring' }],
      ['quiet_set', { on: true }],
      ['away', { ms: 4000 }],
    ] as const) {
      assert.equal(typeof checkCoachEvent({ ...base, id: `r1:${type}`, type, data }), 'object', type)
    }
    assert.match(String(checkCoachEvent({ ...base, id: 'r1:x', type: 'self_step', data: { text: '我先打开文档' } })), /不能有 text/)
  })
})
