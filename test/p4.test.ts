/*
 * 整合 P4：个人学习（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 H01–H11；重点项 H08 的 EDGE、BACKOUT 在这里。
 * 和 V2 原版逐轮比对（同一批虚构轨迹、相同随机数）的脚本在被忽略的 .private/v2-parity/ 里，结果记在 P4 记录。
 * 全部是虚构数据。
 */
import assert from 'node:assert/strict'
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
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
;(globalThis as { window?: unknown }).window ??= globalThis

const { ARMS, autoOutcome, autoDue, level, limitOf, HORIZON_MS } = await import('../src/coach/adaptive.ts')
const { emptyModel, observe, rebuild, observationOf, contextOf, features } = await import('../src/coach/model.ts')
const { choose } = await import('../src/coach/bandit.ts')
const { decide, forecast } = await import('../src/coach/autopilot.ts')
const { projectRounds } = await import('../src/coach/rounds.ts')
const { planBegin } = await import('../src/coach/actions.ts')
const { CoachLog } = await import('../src/coach/log.ts')
const { CoachRecorder } = await import('../src/coach/recorder.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')

type CoachEvent = import('../src/coach/types.ts').CoachEvent
type Round = import('../src/coach/types.ts').Round
type Model = import('../src/coach/model.ts').Model

const T0 = Date.parse('2026-12-21T01:00:00.000Z') // 北京时间 09:00（morning）
const ACC = { scope: 'account' as const }
const CTX = { period: 'morning', effort: 'normal' }

function ev(round: string, seq: number, type: CoachEvent['type'], t: number, data?: CoachEvent['data'], extra: Partial<CoachEvent> = {}): CoachEvent {
  return { id: `${round}:${type}:${seq}`, round, seq, type, at: new Date(t).toISOString(), offsetMin: 480, page: 'pA', mono: t - T0, source: 'app', ...(data ? { data } : {}), ...extra }
}

/** 一轮自适应陪跑的事件：arm 方案、edit 第几毫秒动手（null 没动手）、answer 结束时的回答、burden 提示量 */
function autoRound(id: string, at: number, o: { arm?: number; family?: string; edit?: number | null; help?: number; shown?: number; answer?: string; burden?: string; quiet?: boolean; pause?: number; end?: number; effort?: string; status?: string } = {}): CoachEvent[] {
  const arm = o.arm ?? 3
  const out: CoachEvent[] = [
    ev(id, 0, 'round_start', at, { task: `t-${id}`, entry: 'round', planning: '其他', family: o.family ?? 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'auto' }),
    ev(id, 1, 'decision', at, { arm, best: arm, cap: 5, n: 0, nNext: 0, nBurden: 0, reason: 'cold', period: 'morning', effort: o.effort ?? 'normal', pStart: 0.5, pNext: 0.5, pBurden: 0.5, unc: 0, eps: 0, explored: false, policy: 'contextual.2', model: 'logit.1', version: 'coach.2' }),
  ]
  let seq = 2
  const add = (type: CoachEvent['type'], off: number, data?: CoachEvent['data']) => out.push(ev(id, seq++, type, at + off, data))
  const steps: [number, () => void][] = []
  if (o.shown !== undefined) steps.push([o.shown, () => add('hint_shown', o.shown!, { kind: ARMS[arm].mode })])
  if (o.help !== undefined) steps.push([o.help, () => add('help_request', o.help!, { via: 'round' })])
  if (o.pause !== undefined) steps.push([o.pause, () => add('pause', o.pause!)])
  if (o.quiet) steps.push([1000, () => add('quiet_set', 1000, { on: true })])
  if (o.edit != null) steps.push([o.edit, () => add('edit', o.edit!, { target: 'pad', input: 'typed' })])
  steps.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f())
  add('round_end', o.end ?? 300_000, { status: o.status ?? 'ended', why: 'end', ...(o.burden ? { burden: o.burden } : {}) })
  if (o.answer) out.push(ev(id, 2_000_000, 'outcome_fix', at + (o.end ?? 300_000) + 1, { answer: o.answer }, { id: `${id}:fix` }))
  return out
}
const rounds = (...lists: CoachEvent[][]) => projectRounds(lists.flat()).rounds
const at = (i: number) => T0 + i * 600_000

/** 逐轮训练：每轮结束就 observe，按结束先后 */
function incremental(rs: Round[]): Model {
  const m = emptyModel()
  for (const r of [...rs].sort((a, b) => Date.parse(a.endedAt!) - Date.parse(b.endedAt!))) {
    const o = observationOf(r, ACC)
    if (o && o.family !== 'unknown') observe(m, o)
  }
  return m
}

/* ======================================================================== */

describe('H01 任务难度与时段', () => {
  test('没填启动难度就是未知，不填成“一般”；未知不进特征；时段按开始时的本地钟点', () => {
    assert.equal(contextOf(T0).effort, 'unknown')
    assert.equal(contextOf(T0, '').effort, 'unknown')
    assert.equal(contextOf(T0).period, 'morning')
    assert.equal(contextOf(Date.parse('2026-12-21T19:00:00Z')).period, 'night') // 北京时间 03:00
    assert.equal(contextOf(Date.parse('2026-12-21T12:00:00Z')).period, 'evening') // 20:00
    const x = features({ period: 'morning', effort: 'unknown' }, 3)
    assert.ok(!Object.keys(x).some((k) => k.startsWith('effort.')))
    assert.ok(Object.keys(features(CTX, 3)).includes('effort.normal'))
  })
})

describe('H02 自适应陪跑：十个方案', () => {
  test('安静加三档时间（20、45、90 秒）乘三种方式，共十个，编号固定；固定方式的“轻声提醒”不在里面', () => {
    assert.equal(ARMS.length, 10)
    assert.deepEqual(ARMS[0], { seconds: null, mode: 'quiet', label: '全程安静' })
    const combos = ARMS.slice(1).map((a) => `${a.seconds}/${a.mode}`)
    assert.equal(new Set(combos).size, 9)
    for (const s of [20, 45, 90]) for (const m of ['self', 'direct', 'guide']) assert.ok(combos.includes(`${s}/${m}`))
    assert.ok(!ARMS.some((a) => (a.mode as string) === 'nudge'))
    // 第一次（没有记录）：固定起点 45 秒 · 给一个动作
    const c = choose(undefined, CTX)
    assert.equal(c.arm, 3)
    assert.equal(c.reason, 'cold')
  })
})

describe('H03 个人在线模型', () => {
  test('每个身份各训练各的：甲在写作上的反馈不改乙的模型', () => {
    const clock = { now: T0 }
    const rec = (base: string) =>
      new CoachRecorder({ log: new CoachLog(storage, base, 'pA', () => new Date(clock.now)), identity: { scope: 'account', space: base, profile: 'main', label: base }, clock: { now: () => new Date(clock.now), mono: () => 1 }, settings: () => ({ record: true, classifier: true }), syncNow: () => false })
    const a = rec('nextstep-u1-v1-coach')
    const b = rec('nextstep-u2-v1-coach')
    const events = [...autoRound('a1', at(0), { edit: 30_000, burden: 'many' }), ...autoRound('a2', at(1), { edit: 10_000 })]
    a.log.append(events)
    a.touch()
    assert.equal(rebuild(a.rounds(), ACC).byFamily.writing?.start.n, 2)
    assert.equal(rebuild(b.rounds(), ACC).byFamily.writing, undefined)
    // 一类的反馈不进另一类
    assert.equal(rebuild(a.rounds(), ACC).byFamily.code, undefined)
  })
})

describe('H04 逐轮更新和重建', () => {
  const rs = rounds(
    autoRound('a', at(0), { edit: 30_000, burden: 'ok' }),
    autoRound('b', at(1), { edit: 10_000, arm: 4 }),
    autoRound('c', at(2), { help: 20_000, edit: 40_000, arm: 5, burden: 'many' }),
    autoRound('d', at(3), { edit: null, answer: 'no', arm: 2, shown: 45_000 }),
    autoRound('e', at(4), { edit: 15_000, arm: 1, quiet: true }),
  )
  test('用相同的历史重建，和逐轮训练的参数完全一样；重放两次、事件顺序打乱也一样', () => {
    const inc = incremental(rs)
    const re = rebuild(rs, ACC)
    assert.deepEqual(re, inc)
    assert.deepEqual(rebuild(rs, ACC), re)
    const shuffled = projectRounds(rs.length ? [...autoRound('e', at(4), { edit: 15_000, arm: 1, quiet: true }), ...autoRound('a', at(0), { edit: 30_000, burden: 'ok' }), ...autoRound('c', at(2), { help: 20_000, edit: 40_000, arm: 5, burden: 'many' }), ...autoRound('b', at(1), { edit: 10_000, arm: 4 }), ...autoRound('d', at(3), { edit: null, answer: 'no', arm: 2, shown: 45_000 })] : []).rounds
    assert.deepEqual(rebuild(shuffled, ACC), re)
    assert.equal(re.byFamily.writing!.start.n, 5)
  })
  test('缺失不补零：没检测到动手、也没回答的轮次不训练', () => {
    const m = rebuild(rounds(autoRound('x', at(0), { edit: null, end: 400_000 })), ACC)
    assert.equal(m.byFamily.writing, undefined)
  })
})

describe('H05 延迟反馈归属', () => {
  test('两轮之间插一轮无效记录，不越过空档把前一轮接到后一轮', () => {
    const a = autoRound('a', at(0), { edit: 30_000 })
    const c = autoRound('c', at(2), { edit: 5_000 })
    assert.equal(rebuild(rounds(a, c), ACC).byFamily.writing!.next.n, 1)
    const broken = autoRound('b', at(1), { edit: 10_000, pause: 60_000 }) // 前五分钟里暂停：中止观察
    assert.equal(rebuild(rounds(a, broken, c), ACC).byFamily.writing!.next.n, 0)
    // 中间是一轮固定方式（没有决策）：同样切断
    const fixed = [ev('f', 0, 'round_start', at(1), { task: 't-f', entry: 'round', planning: '其他', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'quiet' }), ev('f', 1, 'edit', at(1) + 5000, { target: 'pad', input: 'typed' }), ev('f', 2, 'round_end', at(1) + 60_000, { status: 'ended', why: 'end' })]
    assert.equal(rebuild(rounds(a, fixed, c), ACC).byFamily.writing!.next.n, 0)
  })
})

describe('H06 结合三项预测选方案', () => {
  const history = (rated: boolean, early: boolean) =>
    rounds(...[0, 1, 2, 3, 4].map((i) => autoRound(`r${i}`, at(i), { arm: 4, edit: early ? 8_000 : 30_000, ...(rated ? { burden: i < 4 ? 'many' : 'ok' } : {}) })))
  test('本轮启动一样好：觉得提示多会拉低分数，下次能自主起步会抬高分数', () => {
    const plain = choose(rebuild(history(false, false), ACC).byFamily.writing, CTX)
    const burdened = choose(rebuild(history(true, false), ACC).byFamily.writing, CTX)
    assert.ok(burdened.scores[4] < plain.scores[4], `${burdened.scores[4]} < ${plain.scores[4]}`)
    const autonomous = choose(rebuild(history(false, true), ACC).byFamily.writing, CTX)
    assert.ok(autonomous.samples[1] > 0)
    assert.notEqual(autonomous.scores[4], plain.scores[4])
  })
})

describe('H07 主动帮助上限', () => {
  test('自动建议不越过上限：上限“只邀请自己想一步”时只会选安静或自己想一步；“不主动提示”时全程安静', () => {
    const m = rebuild(rounds(...[0, 1, 2, 3].map((i) => autoRound(`r${i}`, at(i), { arm: 5, edit: 30_000, burden: 'few' }))), ACC).byFamily.writing
    const c2 = choose(m, CTX, 2)
    assert.ok(level(c2.arm) <= limitOf(2))
    const c0 = choose(m, CTX, 0)
    assert.equal(c0.arm, 0)
    assert.equal(c0.reason, 'cap0')
    assert.throws(() => choose(m, CTX, 3 as never), /Invalid/)
  })
})

describe('H08 安静与随时求助', () => {
  const base = (extra: CoachEvent[] = []) => rounds([...autoRound('a', at(0), { arm: 3 }).filter((e) => e.type !== 'round_end' && e.type !== 'edit'), ...extra])[0]
  const input = (now: number, over: Partial<Parameters<typeof autoDue>[1]> = {}) => ({ now, paused: false, visible: true, composing: false, cap: 5 as const, ...over })
  test('到点（45 秒）才提示；已动手、求助、暂停、输入法选字、页面看不见、上限调低、五分钟过了都不提示', () => {
    const r = base()
    assert.equal(r.status, 'open')
    assert.equal(autoDue(r, input(at(0) + 44_999)), false)
    assert.equal(autoDue(r, input(at(0) + 45_000)), true)
    assert.equal(autoDue(r, input(at(0) + 45_000, { lastInputAt: at(0) + 41_000 })), false) // 正在输入
    assert.equal(autoDue(r, input(at(0) + 45_000, { composing: true })), false)
    assert.equal(autoDue(r, input(at(0) + 45_000, { visible: false })), false)
    assert.equal(autoDue(r, input(at(0) + 45_000, { paused: true })), false)
    assert.equal(autoDue(r, input(at(0) + 45_000, { cap: 2 })), false) // “给一个动作”超过了新上限
    assert.equal(autoDue(r, input(at(0) + HORIZON_MS)), false)
    assert.equal(autoDue(base([ev('a', 5, 'edit', at(0) + 10_000, { target: 'pad', input: 'typed' })]), input(at(0) + 45_000)), false)
    // 每轮最多一次
    assert.equal(autoDue(base([ev('a', 5, 'hint_shown', at(0) + 45_000, { kind: 'direct' })]), input(at(0) + 60_000)), false)
  })

  test('EDGE：到点前一刻开了本轮安静，再主动求助：得到一次手动帮助，自动提示一次都没有', () => {
    const r = base([ev('a', 5, 'quiet_set', at(0) + 44_999, { on: true }), ev('a', 6, 'help_request', at(0) + 50_000, { via: 'round' }), ev('a', 7, 'help_reason', at(0) + 50_000, { reason: 'unknown' })])
    for (let t = 45_000; t < HORIZON_MS; t += 5_000) assert.equal(autoDue(r, input(at(0) + t)), false)
    assert.equal(r.evidence.hintShown, 0)
    assert.equal(r.evidence.helpCount, 1)
    // 关掉探索、上限 0、全程安静的方案，求助照样记得下（求助不经过 autoDue）
    const quietArm = rounds(autoRound('q', at(1), { arm: 0, help: 10_000, edit: 20_000 }))[0]
    assert.equal(quietArm.evidence.helpCount, 1)
  })

  test('BACKOUT：关掉自适应时计划作废，重新打开也不补发旧提示；固定方式照常', () => {
    const r = base([ev('a', 5, 'plan_cancel', at(0) + 30_000)])
    assert.equal(r.planCancelled, true)
    assert.equal(autoDue(r, input(at(0) + 45_000)), false)
    assert.equal(autoDue(r, input(at(0) + 120_000)), false)
    // 固定方式开始的轮次没有决策，自适应不管它
    const p = planBegin([], { id: 't1', title: '写周报', category: '其他', bucket: 'inbox', status: 'todo', order: 0, createdAt: '2026-12-01T00:00:00Z' } as never, { mode: 'guide', entry: 'round' }, { now: new Date(at(2)), page: 'pA', mono: 1, source: 'app', newRoundId: () => 'g', override: () => null, classifier: true, sync: false, busyElsewhere: () => false })
    const g = projectRounds(p.events).rounds[0]
    assert.equal(g.decision, undefined)
    assert.equal(autoDue(g, input(at(2) + 45_000)), false)
  })
})

describe('H09 反馈后增减帮助', () => {
  test('想多些才加量，而且不越过（调低后的）上限；觉得多就减量', () => {
    const more = rebuild(rounds(autoRound('a', at(0), { arm: 4, edit: 30_000, burden: 'few' })), ACC).byFamily.writing
    const up = choose(more, CTX, 5)
    assert.equal(up.reason, 'more')
    assert.equal(level(up.arm), 3)
    const capped = choose(more, CTX, 4)
    assert.ok(level(capped.arm) <= limitOf(4))
    const lowered = choose(more, CTX, 2)
    assert.ok(level(lowered.arm) <= limitOf(2))
    const less = choose(rebuild(rounds(autoRound('b', at(0), { arm: 4, edit: 30_000, burden: 'many' })), ACC).byFamily.writing, CTX, 5)
    assert.equal(less.reason, 'too_much')
    assert.ok(level(less.arm) < level(4))
  })
})

describe('H10 可关闭的轻量探索', () => {
  // 这组虚构历史（45 秒给动作、90 秒给动作、90 秒自己想……都顺利起步）下，首选是 90 秒给动作，探索候选里有更轻的 90 秒自己想一步
  const m = () => rebuild(rounds(...[0, 1, 2, 3, 4].map((i) => autoRound(`r${i}`, at(i), { arm: [3, 6, 1, 3, 6][i], edit: 30_000 }))), ACC).byFamily.writing
  test('关着：只选模型首选，随机数不起作用；打开：符合条件时最多 15% 试更晚或更轻的', () => {
    const off = choose(m(), CTX, 5, 0.01, false)
    assert.equal(off.epsilon, 0)
    assert.equal(off.probabilities.filter((p) => p > 0).length, 1)
    assert.equal(off.arm, off.best)
    const on = choose(m(), CTX, 5, 0.01, true)
    assert.equal(on.epsilon, 0.15)
    assert.equal(on.best, 6)
    assert.equal(on.arm, 1)
    assert.ok(Math.abs(on.probabilities.reduce((a, b) => a + b, 0) - 1) < 1e-9)
    assert.ok(level(on.arm) <= level(on.best))
    assert.ok((ARMS[on.arm].seconds ?? Infinity) >= (ARMS[on.best].seconds ?? Infinity))
    assert.equal(on.reason, 'explore')
    assert.equal(on.explored, true)
    const far = choose(m(), CTX, 5, 0.9, true)
    assert.equal(far.arm, far.best)
  })
  test('关掉探索后模型照样从实际反馈学习', () => {
    assert.equal(m()!.start.n, 5)
  })
})

describe('H11 为什么这样提示', () => {
  test('回看用的是开始时的决策快照，之后的训练不改它；最新预测和当时的不一样', () => {
    const history = rounds(...[0, 1, 2].map((i) => autoRound(`r${i}`, at(i), { arm: 3, edit: 30_000 })))
    const d = decide(history, ACC, 'writing', CTX, { cap: 5, explore: false }, null)
    const snap = rounds(...[0, 1, 2].map((i) => autoRound(`r${i}`, at(i), { arm: 3, edit: 30_000 })), [
      ev('now', 0, 'round_start', at(3), { task: 't-now', entry: 'round', planning: '其他', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'auto' }),
      ev('now', 1, 'decision', at(3), d.data),
    ]).find((r) => r.id === 'now')!
    assert.deepEqual(snap.decision, d.decision)
    // 再多训练几轮：最新预测变了，快照不变
    const more = rounds(...[0, 1, 2, 4, 5, 6].map((i) => autoRound(`r${i}`, at(i), { arm: 3, edit: i > 3 ? null : 30_000, answer: i > 3 ? 'no' : undefined })))
    const later = choose(rebuild(more, ACC).byFamily.writing, CTX)
    assert.notEqual(later.predicted.start, snap.decision!.pStart)
    assert.equal(forecast(snap.decision!)[0].value, '积累中') // 样本不足 5 不给百分比
  })

  test('G09 回退：模型算不出来时这一轮用固定起点，快照记成 fallback，不用于学习', () => {
    const broken = { version: 'logit.1', byFamily: { writing: {} as never } }
    const d = decide([], ACC, 'writing', CTX, { cap: 5, explore: false }, null, broken)
    assert.equal(d.fallback, true)
    assert.equal(d.decision.arm, 3)
    assert.equal(d.decision.version, 'fallback')
    const r = rounds([ev('fb', 0, 'round_start', at(0), { task: 't', entry: 'round', planning: '其他', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'auto' }), ev('fb', 1, 'decision', at(0), d.data), ev('fb', 2, 'edit', at(0) + 5000, { target: 'pad', input: 'typed' }), ev('fb', 3, 'round_end', at(0) + 60_000, { status: 'ended', why: 'end' })])[0]
    assert.equal(autoOutcome(r, ACC), null)
    // 上限 0 时固定起点也是全程安静
    assert.equal(decide([], ACC, 'writing', CTX, { cap: 0, explore: false }, null, broken).decision.arm, 0)
  })
})

describe('决策快照写进陪跑事件', () => {
  test('开始时写一次快照和计划提示（固定编号）；刷新后接着记不再写；服务器只收数字、枚举和真假', () => {
    const task = { id: 't1', title: '写周报', category: '其他', bucket: 'inbox', status: 'todo', order: 0, createdAt: '2026-12-01T00:00:00Z' } as never
    const ctx = { now: new Date(at(0)), page: 'pA', mono: 1, source: 'app' as const, newRoundId: () => 'rA', override: () => null, classifier: true, sync: false, busyElsewhere: () => false }
    const d = decide([], ACC, 'writing', CTX, { cap: 5, explore: false }, null)
    const p = planBegin([], task, { mode: 'auto', entry: 'round', decision: d.data, plannedMs: d.plannedMs, plannedKind: 'direct' }, ctx)
    assert.deepEqual(
      p.events.map((e) => e.id),
      ['rA:start', 'rA:decision', 'rA:planned'],
    )
    const r = projectRounds(p.events).rounds[0]
    assert.equal(r.plannedHintAt, new Date(at(0) + 45_000).toISOString())
    assert.equal(r.evidence.hintShown, 0) // 计划不算曝光
    const again = planBegin(p.open, task, { mode: 'auto', entry: 'round', decision: d.data, plannedMs: d.plannedMs }, ctx)
    assert.equal(again.events.length, 0)
    for (const e of p.events) assert.equal(typeof checkCoachEvent({ ...e, at: new Date().toISOString() }), 'object', e.type)
    const bad = { ...p.events[1], at: new Date().toISOString(), data: { ...p.events[1].data, reason: '因为你最近都写得很顺' } }
    assert.match(String(checkCoachEvent(bad)), /reason/)
  })
})
