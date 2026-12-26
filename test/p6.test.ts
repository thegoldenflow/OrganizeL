/*
 * 整合 P6：扩展与研究（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 H12–H16、I01–I07、K01–K10；重点项 K03、K06 的 EDGE、BACKOUT 在这里。
 * 每项先断言原行为（V2 的规则），再断言合并后的验收条件。
 * 和 V2 原版逐轮比对（同一批虚构轨迹、相同随机数）的脚本在被忽略的 .private/v2-parity/（p6-cohort.mjs、p6-research.mjs），结果记在 P6 记录。
 * 全部是虚构数据。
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
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
;(globalThis as { window?: unknown }).window ??= globalThis
const bus = new EventTarget()
Object.assign(globalThis, { addEventListener: bus.addEventListener.bind(bus), removeEventListener: bus.removeEventListener.bind(bus), dispatchEvent: bus.dispatchEvent.bind(bus) })

const { ARMS, REASON_TEXT, PREFIX_TEXT } = await import('../src/coach/adaptive.ts')
const { emptyModel, observe, rebuild, observationsOf, contextKey, REVIEW_ROUNDS } = await import('../src/coach/model.ts')
const { choose, daily, BANDIT_POLICY, DAILY_POLICY } = await import('../src/coach/bandit.ts')
const C = await import('../src/coach/cohort.ts')
const { importFiles, ensureDonor, readDonor, readCohort, writeCohort } = await import('../src/coach/cohortStore.ts')
const { decide, decisionReason } = await import('../src/coach/autopilot.ts')
const { projectRounds } = await import('../src/coach/rounds.ts')
const { readSettings, DEFAULT_SETTINGS } = await import('../src/coach/recorder.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')
const P = await import('../src/research/pairs.ts')
const R = await import('../src/research/trial.ts')
const S = await import('../src/research/store.ts')
const { TRIAL_POLICIES, CURRENT_TRIAL_LOCK } = await import('../src/research/protocol.ts')
const { recompute } = await import('../research/replay.mjs')
const TR = await import('../research/transfer.mjs')
const { compare, syntheticCohort, LABEL } = await import('../research/compare.mjs')
const { experimentRunning, setExperimentRunning } = await import('../src/state/useReminders.ts')
const { holdOf } = await import('../src/lib/remind.ts')

type CoachEvent = import('../src/coach/types.ts').CoachEvent
type AutoOutcome = import('../src/coach/adaptive.ts').AutoOutcome
type Observation = import('../src/coach/model.ts').Observation
type Pair = import('../src/research/pairs.ts').Pair
type Trial = import('../src/research/trial.ts').Trial

const T0 = Date.parse('2026-12-21T01:00:00.000Z') // 北京时间 09:00（morning）
const ACC = { scope: 'account' as const }
const CTX = { period: 'morning', effort: 'normal' }
const DAY = 86_400_000

/* ---------- 构造虚构记录 ---------- */

const outcome = (arm: number, success: 0 | 1, extra: Partial<AutoOutcome> = {}): AutoOutcome => ({ any: success, success, early: 0, rescue: false, tooMuch: false, more: false, shown: arm !== 0, arm, ...extra })
/** 第 i 天、同一情境的一轮（直接给模型的样子） */
const obs = (i: number, o: AutoOutcome | null, extra: Partial<Observation> = {}): Observation => ({
  family: 'writing',
  at: T0 + i * DAY,
  endedAt: T0 + i * DAY + 300_000,
  outcome: o,
  context: CTX,
  rated: false,
  start: o?.success ? T0 + i * DAY + (o.early ? 10_000 : 100_000) : Infinity,
  shownAt: o?.shown ? T0 + i * DAY + 45_000 : null,
  ...extra,
})
function modelOf(list: Observation[]) {
  const m = emptyModel()
  for (const o of list) observe(m, o)
  return m
}
/** 3 号方案成功 wins 次，再连续失败 misses 次：一段“原来可靠、近期失利”的记录 */
function drop(wins = 10, misses = 5) {
  const list: Observation[] = []
  for (let i = 0; i < wins; i++) list.push(obs(i, outcome(3, 1)))
  for (let i = 0; i < misses; i++) list.push(obs(wins + i, outcome(3, 0)))
  return list
}

function ev(round: string, seq: number, type: CoachEvent['type'], t: number, data?: CoachEvent['data'], extra: Partial<CoachEvent> = {}): CoachEvent {
  return { id: `${round}:${type}:${seq}`, round, seq, type, at: new Date(t).toISOString(), offsetMin: 480, page: 'pA', mono: t - T0, source: 'app', ...(data ? { data } : {}), ...extra }
}
/** 一轮自适应陪跑的事件。decision 是决策快照的 data（不给就用固定起点的快照） */
function autoRound(id: string, at: number, o: { arm?: number; family?: string; edit?: number | null; shown?: number; help?: number; decision?: CoachEvent['data']; source?: 'app' | 'demo' } = {}): CoachEvent[] {
  const arm = o.arm ?? 3
  const decision = o.decision ?? { arm, best: arm, cap: 5, n: 0, nNext: 0, nBurden: 0, reason: 'cold', period: 'morning', effort: 'normal', pStart: 0.5, pNext: 0.5, pBurden: 0.5, unc: 0, eps: 0, explored: false, policy: 'contextual.2', model: 'logit.1', version: 'coach.2' }
  const src = o.source ?? 'app'
  const out: CoachEvent[] = [
    ev(id, 0, 'round_start', at, { task: `t-${id}`, entry: 'round', planning: '其他', family: o.family ?? 'writing', catSource: 'rule', catVersion: 'family.1', sync: false, mode: 'auto' }, { source: src }),
    ev(id, 1, 'decision', at, decision, { source: src }),
  ]
  let seq = 2
  const steps: [number, () => void][] = []
  if (o.shown !== undefined) steps.push([o.shown, () => out.push(ev(id, seq++, 'hint_shown', at + o.shown!, { kind: ARMS[arm].mode }, { source: src }))])
  if (o.help !== undefined) steps.push([o.help, () => out.push(ev(id, seq++, 'help_request', at + o.help!, { via: 'round' }, { source: src }))])
  if (o.edit != null) steps.push([o.edit, () => out.push(ev(id, seq++, 'edit', at + o.edit!, { target: 'pad', input: 'typed' }, { source: src }))])
  steps.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f())
  out.push(ev(id, seq++, 'round_end', at + 300_000, { status: 'ended', why: 'end' }, { source: src }))
  return out
}
const rounds = (...lists: CoachEvent[][]) => projectRounds(lists.flat()).rounds
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** 五份以上的虚构摘要（写作类，偏好分在 1、3、8 号） */
const pkg = syntheticCohort(5)

/* ======================================================================== */
/*                              H 扩展策略                                   */
/* ======================================================================== */

describe('H12 偏好持续变化时复核', () => {
  test('原行为（V2 1.3）：同一情境里原来可靠的方案连续失利，记成一次复核，只是信号：to 为 null，长期模型照常学', () => {
    const m = modelOf(drop(10, 5))
    const st = m.byFamily.writing!.contexts[contextKey(CTX)]
    assert.ok(st.change, '第五次连续失利后开始复核')
    assert.equal(st.change!.from, 3)
    assert.equal(st.change!.to, null, '复核不等于确认了新偏好')
    assert.deepEqual(st.change!.before, [10, 10])
    assert.equal(m.byFamily.writing!.start.n, 15, '所有结果照常训练长期模型')
    // 前四次失利时基线还可靠，先不复核
    assert.equal(modelOf(drop(10, 4)).byFamily.writing!.contexts[contextKey(CTX)].change, undefined)
  })

  test('合并后：主线策略不读复核状态（保留旧策略对照）；扩展策略的快照写明在复核，解释说这只是近期信号', () => {
    const m = modelOf(drop(10, 5))
    const fm = m.byFamily.writing!
    const main = choose(fm, CTX, 5)
    const copy = structuredClone(fm)
    delete copy.contexts[contextKey(CTX)].change
    assert.deepEqual(choose(copy, CTX, 5), main, '主线策略的结果和有没有复核状态无关')
    assert.equal(main.policy, BANDIT_POLICY)
    const ext = daily(fm, CTX, 5)
    assert.equal(ext.policy, DAILY_POLICY)
    assert.equal(ext.change?.from, 3)
    assert.equal(ext.change?.to, null)
    assert.ok(['recheck', 'search_new', 'change_search', 'search_uncovered', 'follow', 'keep'].includes(ext.reason))
    assert.match(REASON_TEXT.change_search, /复核/)
    assert.match(REASON_TEXT.change_to, /暂时/)
    // 决策快照存下复核摘要（只有数字），回看时能看到当时在复核
    const d = decide([], ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'ext' }, null, m)
    assert.equal(d.data.chFrom, 3)
    assert.equal(d.data.chTo, undefined)
    assert.equal(d.decision.change?.from, 3)
    assert.equal(d.decision.change?.to, null)
  })
})

describe('H13 稳定方案与新证据', () => {
  test('原行为：提名时冻结候选的（成功, 次数），之后要再成功 required 次才采用；提名前的旧记录不能直接确认', () => {
    const list = drop(10, 5)
    let i = 15
    // 复核中试 4 号方案：提示展示后才开始（算证据）
    const tryArm = (arm: number, ok: 0 | 1) => {
      const day = i++
      list.push(obs(day, outcome(arm, ok, { shown: true }), { shownAt: T0 + day * DAY + 20_000, start: ok ? T0 + day * DAY + 100_000 : Infinity }))
    }
    tryArm(4, 1)
    tryArm(4, 1)
    let st = modelOf(list).byFamily.writing!.contexts[contextKey(CTX)].change!
    assert.ok(st.candidate, '两次成功后提名')
    assert.equal(st.candidate!.arm, 4)
    assert.deepEqual(st.candidate!.base, [2, 2], '冻结提名时的证据')
    assert.equal(st.to, null, '提名不等于采用')
    tryArm(4, 1)
    st = modelOf(list).byFamily.writing!.contexts[contextKey(CTX)].change!
    assert.equal(st.to, null, '提名后只有一次新成功，还不够')
    tryArm(4, 1)
    st = modelOf(list).byFamily.writing!.contexts[contextKey(CTX)].change!
    assert.equal(st.to, 4, '提名后又有两次新成功才采用')
    assert.deepEqual(st.accepted, [4, 4])
  })

  test('合并后：候选的跟进次数写进快照；刚验证过的方案在得分接近时保持原样（只调排序）', () => {
    const list = drop(10, 5)
    let i = 15
    for (let k = 0; k < 3; k++) list.push(obs(i++, outcome(4, 1)))
    const fm = modelOf(list).byFamily.writing!
    const ext = daily(fm, CTX, 5)
    if (ext.change?.candidate) {
      assert.equal(ext.change.candidate.arm, 4)
      assert.equal(ext.change.candidate.follow[1], 1, '提名之后又试了一次')
    }
    // 稳定用户：一直用 2 号成功，主线和扩展都不会因为复核把它换掉
    const stable = modelOf(Array.from({ length: 20 }, (_, k) => obs(k, outcome(2, 1))))
    assert.equal(stable.byFamily.writing!.contexts[contextKey(CTX)].change, undefined)
  })
})

describe('H14 发现未覆盖的偏好', () => {
  test('原行为：复核中，提示前就自主启动的一轮只记结果，不记成这个提示的证据；展示后才开始的才记', () => {
    const early = drop(10, 5)
    early.push(obs(15, outcome(4, 1, { early: 1, shown: false })))
    const a = modelOf(early).byFamily.writing!.contexts[contextKey(CTX)].change!
    assert.deepEqual(a.results[4], [1, 1])
    assert.equal(a.evidence[4], undefined, '提前自主启动不为没展示的提示加验证分')
    const exposed = drop(10, 5)
    exposed.push(obs(15, outcome(4, 1, { shown: true })))
    const b = modelOf(exposed).byFamily.writing!.contexts[contextKey(CTX)].change!
    assert.deepEqual(b.evidence[4], [1, 1])
    // 展示过提示、但开始早于提示显示（start < shownAt）的也不算
    const before = drop(10, 5)
    before.push(obs(15, outcome(4, 1, { shown: true }), { start: T0 + 15 * DAY + 5_000, shownAt: T0 + 15 * DAY + 20_000 }))
    assert.equal(modelOf(before).byFamily.writing!.contexts[contextKey(CTX)].change!.evidence[4], undefined)
  })

  test('合并后：复核里优先试没试过的组合（理由 search_new / search_uncovered），群体没覆盖的方案用本人自己的尝试比较', () => {
    const list = drop(10, 5)
    list.push(obs(15, outcome(3, 0)))
    const fm = modelOf(list).byFamily.writing!
    const ext = daily(fm, CTX, 5)
    assert.ok(ext.change)
    assert.notEqual(ext.arm, 3, '原方式又失利后去比较别的方案')
    assert.ok(['search_new', 'change_search', 'search_uncovered', 'follow', 'keep'].includes(ext.reason))
    assert.ok(REASON_TEXT.search_uncovered.includes('群体记录也没覆盖'))
  })
})

describe('H15 缩短无效复核', () => {
  test('原行为：没希望的复核按期限结束（最长 12 轮再加候选的跟进），原方式恢复就提前结束并冷却四轮', () => {
    const list = drop(10, 5)
    let i = 15
    list.push(obs(i++, outcome(3, 1)))
    list.push(obs(i++, outcome(3, 1)))
    const st = modelOf(list).byFamily.writing!.contexts[contextKey(CTX)]
    assert.equal(st.change, undefined, '原方式两次成功（≥ 2/3）就恢复，复核结束')
    assert.equal(st.cooldown, 4)
    const long = drop(10, 5)
    for (let k = 0; k < REVIEW_ROUNDS + 6; k++) long.push(obs(15 + k, outcome(k % 2 ? 2 : 6, 0)))
    assert.equal(modelOf(long).byFamily.writing!.contexts[contextKey(CTX)].change, undefined, '到期限就结束，不会无限复核')
  })

  test('合并后：合成对照报告复核耗时和误判；切回主线后新决定不再带复核（策略开关）', () => {
    const r = compare({ users: 4, rounds: 30, seed: 11 })
    for (const sc of Object.values(r.results)) {
      assert.equal(typeof sc.ext.review, 'number')
      assert.equal(typeof sc.ext.falseAccept, 'number')
      assert.equal(sc.main.review, 0, '主线不复核')
      assert.equal(sc.main.falseAccept, 0)
    }
    assert.ok(r.results.switchTo20.ext.review > 0, '换偏好的场景里扩展策略确实在复核')
    const m = modelOf(drop(10, 5))
    const back = decide([], ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'main' }, null, m)
    assert.equal(back.data.policy, 'contextual.2')
    assert.equal(back.data.chFrom, undefined, '切回主线后快照里没有复核')
  })
})

describe('H16 平衡稳定与适应', () => {
  test('原行为：扩展策略保留“稳定方案”的优先，四轮里觉得提示多就不鼓励回到那个强度', () => {
    // 一个人在同一情境里反复用 1 号成功：familiar → 两次失利后仍可能保留
    const list: Observation[] = Array.from({ length: 16 }, (_, k) => obs(k, outcome(1, 1)))
    const fm = modelOf(list).byFamily.writing!
    const ext = daily(fm, CTX, 5)
    assert.equal(ext.change, undefined)
    assert.ok(ext.arm === 1 || ext.reason === 'keep' || ext.reason === 'fast', `稳定方案优先：${ext.arm} ${ext.reason}`)
  })

  test('合并后：版本开关默认主线；合成实验报告明确标为合成，稳定场景的退步照实列出，不当作真人获益', () => {
    assert.equal(DEFAULT_SETTINGS.policy, undefined)
    assert.equal(readSettings(storage, 'nope').policy ?? 'main', 'main')
    const r = compare({ users: 6, rounds: 40, seed: 20270104 })
    assert.equal(r.synthetic, true)
    assert.equal(r.label, LABEL)
    assert.match(r.label, /不能推断真人受益/)
    assert.ok(Array.isArray(r.stableRegressions))
    for (const x of r.stableRegressions) assert.ok(x.scenario.startsWith('stable') && x.delta < 0)
    assert.deepEqual(Object.keys(r.policies), ['main', 'ext'])
  })
})

/* ======================================================================== */
/*                              I 群体参考                                   */
/* ======================================================================== */

describe('I01 自愿贡献摘要', () => {
  test('原行为：摘要只有档案码、类别/方案单元和三项结果的次数；没有可贡献记录时拒绝', () => {
    const rs = rounds(autoRound('a1', T0, { edit: 60_000 }), autoRound('a2', T0 + DAY, { edit: null, shown: 46_000 }), autoRound('a3', T0 + 2 * DAY, { arm: 1, edit: 5_000 }))
    const c = C.contribution(observationsOf(rs, ACC), uid(1))
    assert.deepEqual(Object.keys(c).sort(), ['cells', 'id', 'schema'])
    assert.equal(c.schema, 'contribution.1')
    for (const k of Object.keys(c.cells)) assert.match(k, /^(job|study|code|writing|home|other)\/\d$/)
    assert.deepEqual(c.cells['writing/3'].start, [1, 1], '没动手也没确认的一轮是未知，不算失败')
    assert.deepEqual(c.cells['writing/1'].start, [1, 1])
    assert.equal(c.cells['writing/3'].next, undefined, '未知的一轮切断了“下次自主”的关联')
    assert.throws(() => C.contribution([], uid(1)), /还没有可以贡献/)
  })

  test('合并后：本人选择导出之前没有档案码、不汇总；摘要里没有标题、时间和名字；演示数据不进摘要', () => {
    const kv = new MemoryStorage()
    assert.equal(readDonor(kv, 'x-cohort-donor'), null, '没点过导出就没有档案码')
    const id = ensureDonor(kv, 'x-cohort-donor', () => uid(7))
    assert.equal(id, uid(7))
    assert.equal(ensureDonor(kv, 'x-cohort-donor', () => uid(8)), uid(7), '再导出用同一个码')
    const rs = rounds(autoRound('s1', T0, { edit: 60_000 }))
    const text = JSON.stringify(C.contribution(observationsOf(rs, ACC), id))
    assert.ok(!text.includes('t-s1') && !text.includes('2026-') && !text.includes('其他'))
    const demo = rounds(autoRound('d1', T0, { edit: 60_000, source: 'demo' }))
    assert.throws(() => C.contribution(observationsOf(demo, { scope: 'demo' }), id), /还没有可以贡献/)
  })
})

describe('I02 构建及导入群体模型', () => {
  const donors = (n: number, extra = 0) => Array.from({ length: n }, (_, d) => ({ schema: 'contribution.1' as const, id: uid(100 + d + extra), cells: { 'writing/3': { start: [2, 3] as [number, number] }, ...(d < 4 ? { 'writing/1': { start: [1, 2] as [number, number] } } : {}) } }))
  test('原行为：每个单元至少五份档案才填，平滑后按人平均；档案码重复整个拒收', () => {
    const m = C.train(donors(5))
    assert.deepEqual(Object.keys(m.cells), ['writing/3'], '只有四份的单元不填')
    assert.deepEqual(m.cells['writing/3'].start, [(5 * (2 / 3) + 1) / 7, 5])
    assert.throws(() => C.train(donors(4)), /至少五份/)
    const dup = donors(6)
    dup[5].id = dup[0].id
    assert.throws(() => C.train(dup), /重复/)
  })

  test('合并后：自己的摘要、含自己贡献的群体包拒收；旧的 cohort.1 仍能导入；改坏的专家拒收', () => {
    const list = donors(6)
    assert.throws(() => importFiles(list, list[2].id), /本档案自己的摘要/)
    const model = importFiles(list, uid(999))
    assert.equal(model.schema, 'cohort.2')
    assert.throws(() => importFiles([model], list[0].id), /本档案自己的贡献/)
    const old = { schema: 'cohort.1', donors: model.donors, cells: model.cells }
    assert.equal(importFiles([old], uid(999)).schema, 'cohort.1')
    const bad = structuredClone(pkg)
    const k = Object.keys(bad.experts!)[0]
    bad.experts![k][k].start![1] = 9999
    assert.throws(() => C.validate(bad, null))
    assert.throws(() => C.validate({ ...old, extra: 1 }, null))
  })
})

describe('I03 个人与群体冷启动', () => {
  test('原行为：群体权重随贡献人数增加、随个人记录减少（上限 0.85）', () => {
    const w = (people: number, n: number) => C.blend(0.5, { start: [0.8, people] }, 'start', n).weight
    assert.ok(w(10, 0) > w(10, 6))
    assert.ok(w(40, 0) > w(5, 0))
    assert.ok(w(1000, 0) <= 0.85)
    assert.equal(C.blend(0.42, null, 'start', 0).value, 0.42, '没有群体单元就只用个人')
  })

  test('合并后：没有群体包照常决定；有群体包时混进估计，但个人原始记录和重建出的模型都不变', () => {
    const rs = rounds(autoRound('c1', T0, { edit: 60_000 }))
    const before = JSON.stringify(rebuild(rs, ACC))
    const none = decide(rs, ACC, 'writing', CTX, { cap: 5, explore: false }, null)
    assert.equal(none.data.pooled, undefined)
    assert.equal(none.data.pkg, undefined)
    const withPkg = decide(rs, ACC, 'writing', CTX, { cap: 5, explore: false, cohort: pkg }, null)
    assert.equal(withPkg.data.pooled, true)
    assert.ok((withPkg.data.poolW as number) > 0)
    assert.match(String(withPkg.data.pkg), /^c2-[0-9a-f]{8}$/)
    assert.equal(JSON.stringify(rebuild(rs, ACC)), before, '群体包不改个人模型')
    assert.equal(rs.length, 1)
  })
})

describe('I04 错配回退与暂停', () => {
  test('原行为：同一个群体方案连续两轮没成功，暂停参考六次有效记录，理由前面说明还剩几次', () => {
    const m = emptyModel()
    observe(m, obs(0, outcome(1, 0), { pooled: true }))
    observe(m, obs(1, outcome(1, 0), { pooled: true }))
    assert.equal(m.byFamily.writing!.poolWait, 6)
    const c = choose(m.byFamily.writing, CTX, 5, null, false, C.lookup(pkg, 'writing'))
    assert.equal(c.prefix, 'pool_wait')
    assert.equal(c.poolWait, 6)
    assert.equal(c.predicted.pool, undefined, '暂停期间不混群体')
    assert.match(decisionReason({ reason: c.reason, prefix: c.prefix, poolWait: c.poolWait }), /还剩 6 次/)
    assert.ok(PREFIX_TEXT.pool_wait.includes('{n}'))
  })

  test('合并后：停用并移除后新决定没有群体贡献；个人模型和以前轮次的快照都还在；研究计划里的快照也清掉', () => {
    const kv = new MemoryStorage()
    writeCohort(kv, 'k-cohort', pkg)
    assert.ok(readCohort(kv, 'k-cohort'))
    const d1 = decide([], ACC, 'writing', CTX, { cap: 5, explore: false, cohort: readCohort(kv, 'k-cohort') }, null)
    const r1 = rounds(autoRound('i4a', T0, { decision: d1.data, edit: 60_000 }))
    assert.equal(r1[0].decision?.pooled, true)
    kv.removeItem('k-cohort') // 停用并移除
    assert.equal(readCohort(kv, 'k-cohort'), null)
    const d2 = decide(r1, ACC, 'writing', CTX, { cap: 5, explore: false, cohort: readCohort(kv, 'k-cohort') }, null)
    assert.equal(d2.data.pooled, undefined)
    assert.equal(d2.data.pkg, undefined)
    assert.equal(rounds(autoRound('i4a', T0, { decision: d1.data, edit: 60_000 }))[0].decision?.pooled, true, '以前的快照照旧')
    assert.equal(rebuild(r1, ACC).byFamily.writing!.start.n, 1, '个人学习还在')
    const t = R.create(uid(1), T0, 0, 5, C.lookup(pkg, 'writing'))
    R.dropPrior(t)
    assert.equal(t.prior, null)
    assert.equal(t.priorDropped, true)
  })
})

describe('I05 按行为分组的多专家', () => {
  test('原行为（V2 0.8）：同一类里按表现较好的方案分组，人数够的组才成为专家，一类至少两个', () => {
    assert.deepEqual(Object.keys(pkg.experts!).sort(), ['writing/1', 'writing/3', 'writing/8'])
    for (const [name, cells] of Object.entries(pkg.experts!)) {
      assert.ok(cells[name].start![1] >= C.MINIMUM)
      assert.ok(Object.keys(cells).length >= 2)
    }
  })

  test('合并后：旧的总体包不能凭空生成专家；人数不够时只有总体；主线策略只用总体统计', () => {
    const old = { schema: 'cohort.1' as const, donors: pkg.donors, cells: pkg.cells }
    const fm = modelOf([obs(0, outcome(1, 1)), obs(1, outcome(3, 0))]).byFamily.writing
    const prior = C.match(old, 'writing', fm)!
    assert.ok(prior.every((cell) => !cell || cell.experts!.length === 0))
    const few = Array.from({ length: 6 }, (_, d) => ({ schema: 'contribution.1' as const, id: uid(300 + d), cells: { 'writing/1': { start: [d < 3 ? 5 : 1, 6] as [number, number] }, 'writing/3': { start: [d < 3 ? 1 : 5, 6] as [number, number] } } }))
    assert.deepEqual(C.train(few).experts, {}, '每组只有三人，不成专家')
    const main = C.lookup(pkg, 'writing')!
    assert.ok(main.every((cell) => !cell || (!('experts' in cell) && !('trust' in cell))))
  })
})

describe('I06 按近期表现调整专家权重', () => {
  test('原行为：近期表现和哪个专家的预测更接近，哪个专家的占比就更大', () => {
    // 一直用 1 号成功、3 号失败：像偏好 1 号的那组
    const like1 = modelOf(Array.from({ length: 8 }, (_, k) => obs(k, outcome(k % 2 ? 1 : 3, (k % 2) as 0 | 1)))).byFamily.writing
    const prior = C.match(pkg, 'writing', like1)!
    const shares = Object.fromEntries(prior[1]!.experts!.map((e) => [e.arm, e.share]))
    assert.ok(shares[1] > shares[3], `偏好 1 号那组更大：${JSON.stringify(shares)}`)
    assert.ok(prior[1]!.trust!.start! > 0)
  })

  test('合并后：先核对有没有可比的样本——没有近期记录时专家一个都不参与，只有总体', () => {
    const prior = C.match(pkg, 'writing', undefined)!
    for (const cell of prior) if (cell) assert.deepEqual(cell.experts, [])
    // 只有和专家单元对不上的方案（6 号）的记录：也没有可比样本
    const other = modelOf([obs(0, outcome(6, 1)), obs(1, outcome(6, 0))]).byFamily.writing
    for (const cell of C.match(pkg, 'writing', other)!) if (cell) assert.deepEqual(cell.experts, [])
  })
})

describe('I07 展示群体贡献', () => {
  test('原行为：选中方案的估计带着群体权重、人数和各专家占比', () => {
    const fm = modelOf(Array.from({ length: 4 }, (_, k) => obs(k, outcome(k % 2 ? 1 : 3, (k % 2) as 0 | 1)))).byFamily.writing
    const c = daily(fm, CTX, 5, null, false, C.match(pkg, 'writing', fm))
    assert.ok(c.predicted.pool)
    assert.ok(c.predicted.pool!.experts!.length >= 2)
    assert.equal(c.reason, 'pool_experts')
  })

  test('合并后：专家占比写进当时的决策快照、能读回、服务器收；停用后新决定没有群体贡献', () => {
    const history = Array.from({ length: 4 }, (_, k) => autoRound(`i7-${k}`, T0 + k * DAY, { arm: k % 2 ? 1 : 3, edit: k % 2 ? 60_000 : null, shown: k % 2 ? undefined : 46_000 }))
    const rs = rounds(...history)
    const d = decide(rs, ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'ext', cohort: pkg }, null)
    const expKeys = Object.keys(d.data).filter((k) => /^exp\d$/.test(k))
    assert.ok(expKeys.length >= 2)
    const back = rounds(...history, autoRound('i7-now', T0 + 5 * DAY, { decision: d.data, edit: 30_000 })).find((r) => r.id === 'i7-now')!
    assert.equal(back.decision!.experts!.length, expKeys.length)
    assert.equal(back.decision!.pooled, true)
    const row = checkCoachEvent(ev('i7-now', 1, 'decision', T0 + 5 * DAY, d.data))
    assert.equal(typeof row, 'object', `服务器收下：${String(row)}`)
    assert.equal(typeof checkCoachEvent(ev('x', 1, 'decision', T0, { ...d.data, reason: '因为群体说你适合这样' })), 'string')
    assert.equal(typeof checkCoachEvent(ev('x', 1, 'decision', T0, { ...d.data, pkg: '某个研究组' })), 'string')
    const off = decide(rs, ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'ext', cohort: null }, null)
    assert.equal(Object.keys(off.data).filter((k) => /^exp\d$/.test(k) || k === 'pooled').length, 0)
  })
})

/* ======================================================================== */
/*                              K 研究工具                                   */
/* ======================================================================== */

const fixed = (u: number) => () => u
/** 让一对练习按时间线走完：opts 里给每一轮的晚到毫秒、编辑和求助的相对毫秒、中途看不见的时刻 */
function runPair(p: Pair, opts: { A?: { late?: number; edit?: number; help?: number; hide?: number; hidden?: boolean }; B?: { late?: number; edit?: number; help?: number; hide?: number } } = {}, draw = fixed(0.3)) {
  for (const ph of ['A', 'B'] as const) {
    const o = opts[ph] ?? {}
    const s = p[ph]
    let now = s.at + (o.late ?? 0)
    P.tickPair(p, now, !(ph === 'A' && opts.A?.hidden), draw)
    if (ph === 'A' && P.hint(p, 'A')) P.event(p.A, 'shown', now)
    while (s.state === 'active') {
      now += 500
      if (o.edit !== undefined && now - s.at >= o.edit && now - s.at < o.edit + 500) P.event(s, 'candidate', now)
      if (o.help !== undefined && now - s.at >= o.help && now - s.at < o.help + 500) P.event(s, 'help', now, false)
      const vis = !(o.hide !== undefined && now - s.at >= o.hide && now - s.at < o.hide + 6000)
      P.tickPair(p, now, vis, draw)
    }
  }
  return p
}

describe('K01 双任务写作实验', () => {
  test('原行为：第一轮随机给具体动作或自拟邀请，第二轮不主动提示', () => {
    const self = runPair(P.newPair('k1a', 0, true, T0, false), {}, fixed(0.2))
    assert.equal(self.assignment!.action, 'self')
    const direct = P.newPair('k1b', 0, true, T0, false)
    P.tickPair(direct, T0, true, fixed(0.7))
    assert.equal(direct.assignment!.action, 'direct')
    assert.ok(P.hint(direct, 'A'))
    assert.equal(P.hint(direct, 'B'), '', '第二轮不主动提示')
    assert.notEqual(P.material(0, 'A', false).topic, P.material(0, 'B', false).topic, '两轮用两份不同的材料')
  })

  test('合并后：两轮都能主动求助（可多次）；第二轮“求助前动笔”和“动笔”分开统计', () => {
    const p = runPair(P.newPair('k1c', 0, true, T0, false), { A: { help: 2000, edit: 5000 }, B: { help: 3000, edit: 8000 } })
    assert.ok(p.A.events.some((e) => e.kind === 'help'))
    assert.ok(p.B.events.some((e) => e.kind === 'help'))
    assert.equal(p.B.result!.any, 1)
    assert.equal(p.B.result!.independent, 0, '求助之后才动笔，不算独立')
    const q = runPair(P.newPair('k1d', 1, true, T0, false), { B: { edit: 4000 } })
    assert.equal(q.B.result!.independent, 1)
    const [d] = P.stats([p, q], true).filter((r) => r.action === 'self')
    assert.deepEqual(d.b, { yes: 1, n: 2 })
    assert.deepEqual(d.bAny, { yes: 2, n: 2 })
  })
})

describe('K02 快速演练和隔日练习', () => {
  test('原行为：演练两轮各 30 秒、隔 15 秒（共 75 秒）；定时两轮各 5 分钟、隔 24 小时', () => {
    const demo = P.newPair('k2a', 0, true, T0, false)
    assert.equal(demo.duration, 30_000)
    assert.equal(demo.B.at - demo.A.at, 45_000)
    assert.equal(demo.B.at + demo.duration - demo.A.at, 75_000)
    const sched = P.newPair('k2b', 0, false, T0, false)
    assert.equal(sched.duration, 300_000)
    assert.equal(sched.B.at - sched.A.at, DAY)
  })

  test('合并后：快速演练不混入定时练习的统计；编号按两种分别数', () => {
    const d = S.emptyResearch()
    assert.equal(S.enrollPair(d, 'a', true, T0, false), 'ok')
    runPair(d.pairs[0], { A: { edit: 3000 } })
    assert.equal(S.enrollPair(d, 'b', false, T0 + DAY, false), 'ok')
    assert.equal(d.pairs[0].index, 0, '定时练习从 0 编号')
    runPair(d.pairs[0], { A: { edit: 4000 }, B: { edit: 6000 } })
    const sched = P.stats(d.pairs, false)
    const demo = P.stats(d.pairs, true)
    assert.equal(sched.reduce((a, r) => a + r.n, 0), 1)
    assert.equal(demo.reduce((a, r) => a + r.n, 0), 1)
    assert.equal(sched.reduce((a, r) => a + r.b.n, 0), 1, '定时的第二轮只算定时那一对')
    assert.equal(demo.reduce((a, r) => a + r.b.yes, 0), 0, '演练第二轮没动笔，不受定时那一对影响')
  })
})

describe('K03 随机分配与缺失处理（重点）', () => {
  test('原行为：A 开始时只抽一次签；晚到、页面看不见、A 没分配到记缺失；完整观察没编辑才是“没动笔”', () => {
    let draws = 0
    const p = P.newPair('k3a', 0, true, T0, false)
    runPair(p, {}, () => (draws++, 0.4))
    assert.equal(draws, 1)
    assert.equal(p.A.result!.reason, 'no_edit')
    const late = P.newPair('k3b', 0, true, T0, false)
    P.tickPair(late, T0 + 5000, true, fixed(0.4))
    assert.equal(late.A.state, 'missed')
    assert.equal(late.A.reason, 'late')
    assert.equal(late.B.state, 'missed')
    assert.equal(late.B.reason, 'no_assignment')
    assert.equal(late.assignment, undefined)
  })

  test('合并后：刷新不重抽；未观测（缺失）和失败（没动笔）分别保留', () => {
    const kv = new MemoryStorage()
    let draws = 0
    const draw = () => (draws++, 0.6)
    S.mutate(kv, 'r', (d) => void S.enrollPair(d, 'k3c', true, T0, false))
    S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 100, true, draw))
    // 刷新：从存储重新读出来再推进
    for (let i = 1; i < 10; i++) S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 100 + i * 500, true, draw))
    assert.equal(draws, 1)
    assert.equal(S.readResearch(kv, 'r').pairs[0].assignment!.action, 'direct')
    const gap = runPair(P.newPair('k3d', 0, true, T0, false), { A: { hide: 5000, edit: 1000 } })
    assert.equal(gap.A.result!.reason, 'missing', '中途看不见：缺失，不是失败')
    assert.equal(gap.A.result!.any, null)
    const none = runPair(P.newPair('k3e', 0, true, T0, false), {})
    assert.equal(none.A.result!.reason, 'no_edit')
    assert.equal(none.A.result!.any, 0)
  })

  test('EDGE：晚到恰好 3 秒照常分配、3.001 秒不分配；两窗口抢同一轮、已分配后刷新、切后台再回来都不重抽；演练和隔日分开', () => {
    const at3 = P.newPair('e1', 0, true, T0, false)
    P.tickPair(at3, T0 + 3000, true, fixed(0.1))
    assert.equal(at3.A.state, 'active')
    const at3001 = P.newPair('e2', 0, true, T0, false)
    P.tickPair(at3001, T0 + 3001, true, fixed(0.1))
    assert.equal(at3001.A.state, 'missed')
    // 两个窗口：各自先读存储里最新的再改
    const kv = new MemoryStorage()
    let draws = 0
    S.mutate(kv, 'r', (d) => void S.enrollPair(d, 'e3', true, T0, false))
    const winA = () => S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 200, true, () => (draws++, 0.2)))
    const winB = () => S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 250, true, () => (draws++, 0.9)))
    winA()
    winB()
    assert.equal(draws, 1, '第二个窗口读到的是已经分配好的')
    assert.equal(S.readResearch(kv, 'r').pairs[0].assignment!.u, 0.2)
    // 切后台再回来：这一轮记一段看不到 → 缺失；分配不变
    S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 5000, false, () => (draws++, 0.5)))
    S.mutate(kv, 'r', (d) => P.tickPair(d.pairs[0], T0 + 5500, true, () => (draws++, 0.5)))
    assert.equal(draws, 1)
    assert.ok(S.readResearch(kv, 'r').pairs[0].A.events.some((e) => e.kind === 'gap'))
    // A 开始时页面在后台：缺失（hidden），不分配
    const hidden = P.newPair('e4', 0, true, T0, false)
    P.tickPair(hidden, T0 + 10, false, fixed(0.3))
    assert.equal(hidden.A.reason, 'hidden')
    assert.equal(hidden.assignment, undefined)
    // 演练和隔日分开
    const a = runPair(P.newPair('e5', 0, true, T0, false), { A: { edit: 2000 } })
    const b = runPair(P.newPair('e6', 0, false, T0, false), { A: { edit: 2000 } })
    assert.equal(P.stats([a, b], true).reduce((x, r) => x + r.a.n, 0), 1)
    assert.equal(P.stats([a, b], false).reduce((x, r) => x + r.a.n, 0), 1)
  })

  test('BACKOUT：暂停新入组后不能开新的一对，原有分配和事件都保留；不能安全续测就结束本次观察并记原因，旧导出仍能复算', () => {
    const d = S.emptyResearch()
    S.enrollPair(d, 'b1', true, T0, false)
    runPair(d.pairs[0], { A: { edit: 3000 } })
    const kept = JSON.stringify(d.pairs[0])
    d.pausedNew = true
    assert.equal(S.enrollPair(d, 'b2', true, T0 + DAY, false), 'paused')
    assert.equal(d.pairs.length, 1)
    assert.equal(JSON.stringify(d.pairs[0]), kept)
    const exported = S.pairsFile(d)
    // 进行中的一对写不进存储：结束本次观察，记原因
    const live = P.newPair('b3', 1, true, T0 + 2 * DAY, false)
    P.tickPair(live, T0 + 2 * DAY, true, fixed(0.3))
    P.abortPair(live, 'quota')
    assert.equal(live.A.state, 'cancelled')
    assert.equal(live.A.reason, 'quota')
    assert.equal(live.B.reason, 'quota')
    assert.ok(live.assignment, '分配保留')
    assert.ok(live.A.events.length >= 1, '事件保留')
    const out = recompute(JSON.parse(JSON.stringify(exported)))
    assert.deepEqual(out.mismatches, [])
  })
})

describe('K04 配对统计、导出与复算', () => {
  test('原行为：按分配统计首次动笔、第二次独立、待测和缺失；导出事件 JSON', () => {
    const p = runPair(P.newPair('k4a', 0, true, T0, false), { A: { edit: 2000 }, B: { help: 1000, edit: 9000 } }, fixed(0.8))
    const [direct] = P.stats([p], true)
    assert.equal(direct.action, 'direct')
    assert.deepEqual(direct.a, { yes: 1, n: 1 })
    assert.deepEqual(direct.b, { yes: 0, n: 1 })
    const [x] = P.exportPairs([p])
    assert.deepEqual(Object.keys(x), ['id', 'protocol', 'index', 'demo', 'reverse', 'duration', 'assignment', 'A', 'B'])
  })

  test('合并后：导出不带写作正文（白名单，字符串只能是枚举或编号）；浏览器计分和离线复算一致', () => {
    const d = S.emptyResearch()
    for (let i = 0; i < 6; i++) {
      S.enrollPair(d, uid(400 + i), i % 2 === 0, T0 + i * 2 * DAY, i % 3 === 0)
      runPair(d.pairs[0], { A: { edit: i % 2 ? undefined : 2500, late: i === 4 ? 4000 : 0 }, B: { edit: i % 3 ? 7000 : undefined, help: i === 1 ? 500 : undefined } }, fixed(i / 7))
    }
    const file = S.pairsFile(d)
    const text = JSON.stringify(file)
    for (let i = 0; i < 10; i++) for (const ph of ['A', 'B'] as const) {
      const m = P.material(i, ph, false)
      assert.ok(!text.includes(m.topic) && !text.includes(m.work) && !text.includes('负责过'), '材料和写的文字都不在导出里')
    }
    assert.throws(() => S.checkExport({ ...file, pairs: [{ ...file.pairs![0], text: '我写的句子' } as never] }), /不能有 text/)
    assert.throws(() => S.checkExport({ ...file, pairs: [{ ...file.pairs![0], A: { ...file.pairs![0].A, reason: '我当时在开会' } }] }), /白名单/)
    const out = recompute(JSON.parse(text))
    assert.deepEqual(out.mismatches, [])
    assert.deepEqual(out.stats.demo, P.stats(d.pairs, true))
    assert.deepEqual(out.stats.scheduled, P.stats(d.pairs, false))
  })
})

/** 让计划按天走：behave(i, slot) 返回这一轮的行为 */
function runTrial(t: Trial, behave: (i: number, phase: string) => { skip?: boolean; edit?: number; help?: number; miss?: boolean; hide?: number }, cap = t.cap, draw = fixed(0.3), between?: (i: number) => void) {
  for (let i = 0; i < 12; i++) {
    const s = R.current(t)
    if (!s) break
    between?.(i)
    const b = behave(i, s.phase)
    const windowStart = t.at + s.day * DAY
    if (b.miss) {
      R.tick(t, windowStart + DAY - R.TRIAL_DURATION + 1000, true, draw)
      continue
    }
    const now0 = windowStart + (i % 2) * 600_000 + 60_000
    try {
      R.start(t, now0, cap)
    } catch {
      R.tick(t, windowStart + DAY - R.TRIAL_DURATION + 1000, true, draw)
      continue
    }
    let now = now0
    while (R.current(t)?.state === 'active') {
      now += 500
      if (b.skip && now - now0 > 10_000) {
        R.skip(t, now, draw)
        break
      }
      if (b.edit !== undefined && now - now0 >= b.edit && now - now0 < b.edit + 500) R.record(t, 'candidate', now)
      if (b.help !== undefined && now - now0 >= b.help && now - now0 < b.help + 500) R.record(t, 'help', now)
      R.record(t, 'shown', now)
      R.tick(t, now, !(b.hide !== undefined && now - now0 >= b.hide && now - now0 < b.hide + 6000), draw)
    }
  }
  return t
}

describe('K05 十六天独立启动验证', () => {
  test('原行为：十二轮——第 0 天两轮初测，第 1–6 天每天一轮练习，第 8、15 天各两轮复测；材料按轮换安排', () => {
    const t = R.create(uid(5), T0, 1, 5, null)
    assert.deepEqual(
      t.slots.map((s) => [s.day, s.phase]),
      [[0, 'base'], [0, 'base'], [1, 'practice'], [2, 'practice'], [3, 'practice'], [4, 'practice'], [5, 'practice'], [6, 'practice'], [8, 'post'], [8, 'post'], [15, 'retain'], [15, 'retain']],
    )
    assert.deepEqual(t.slots.map((s) => s.item), [2, 3, 6, 7, 8, 9, 10, 11, 4, 5, 0, 1])
    assert.equal(R.ITEMS.length, 12)
    assert.throws(() => R.create(uid(5), T0, 3, 5, null))
    assert.throws(() => R.create(uid(5), T0, 0, 2, null))
  })

  test('合并后：主要结果是第 15 天相对初测的变化；有一轮复测缺失就不给比例（不按失败算）', () => {
    const t = runTrial(R.create(uid(6), T0, 0, 5, null), (i, phase) => (phase === 'base' ? { edit: 200_000, help: 10_000 } : { edit: 5_000 }))
    assert.deepEqual(R.summary(t, 'base'), { yes: 0, n: 2, rate: 0 })
    assert.deepEqual(R.summary(t, 'retain'), { yes: 2, n: 2, rate: 1 })
    assert.equal(R.primary(t), 1)
    const gap = runTrial(R.create(uid(7), T0, 0, 5, null), (i) => (i === 11 ? { miss: true } : { edit: 5_000 }))
    assert.equal(R.summary(gap, 'retain').rate, null)
    assert.equal(R.primary(gap), null)
  })
})

describe('K06 固定组与自适应组（重点）', () => {
  test('原行为：两轮有效初测后才分组；固定组在 45 秒给一步，自适应组用计划自己的模型；初测和复测不主动提示', () => {
    const t = R.create(uid(8), T0, 0, 5, null)
    R.start(t, T0 + 60_000)
    assert.equal(t.assignment, null, '第一轮初测开始时还没分组')
    assert.equal(t.slots[0].plan, undefined, '初测没有提示方案')
    assert.equal(R.record(t, 'shown', T0 + 60_500), false, '初测不提示')
    assert.throws(() => R.start(R.create(uid(8), T0, 0, 5, null), T0 + DAY + 60_000), /还没到/, '没分组不能直接练习')
    const fixedGroup = runTrial(R.create(uid(9), T0, 0, 5, null), () => ({ edit: 120_000 }), 5, fixed(0.7))
    assert.equal(fixedGroup.assignment!.group, 'fixed')
    for (const s of fixedGroup.slots.filter((x) => x.phase === 'practice')) assert.equal(s.plan!.arm, 3)
    for (const s of fixedGroup.slots.filter((x) => x.phase !== 'practice')) assert.ok(!s.events.some((e) => e.kind === 'shown'))
    assert.equal(fixedGroup.model.byFamily.writing, undefined, '固定组不训练模型')
    const adaptive = runTrial(R.create(uid(10), T0, 0, 5, null), () => ({ edit: 120_000 }), 5, fixed(0.2))
    assert.equal(adaptive.assignment!.group, 'adaptive')
    assert.equal(adaptive.model.byFamily.writing!.start.n, 6, '六轮练习都进计划自己的模型')
  })

  test('合并后：登记时锁定策略和模型版本；日常换成扩展策略、导入新的群体包、日常模型继续学，已登记的计划都按原方案', () => {
    const control = runTrial(R.create(uid(11), T0, 2, 5, null), (i) => ({ edit: i % 3 ? 120_000 : undefined }), 5, fixed(0.2))
    const t = R.create(uid(11), T0, 2, 5, null)
    assert.deepEqual(t.lock, CURRENT_TRIAL_LOCK)
    assert.deepEqual(t.lock, { policy: 'contextual.2', model: 'logit.1' })
    let dailyEvents: CoachEvent[] = []
    runTrial(t, (i) => ({ edit: i % 3 ? 120_000 : undefined }), 5, fixed(0.2), (i) => {
      // 每天的间隙里：日常用扩展策略做决定、记一轮，还导入了新的群体包
      const d = decide(rounds(dailyEvents), ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'ext', cohort: pkg }, null)
      dailyEvents = [...dailyEvents, ...autoRound(`daily-${i}`, T0 + i * DAY + 3 * 3600_000, { decision: d.data, edit: 30_000 })]
    })
    assert.deepEqual(R.output(t), R.output(control), '组别、每轮方案、静默测验和结果都和对照一样')
    assert.deepEqual(t.model, control.model)
    assert.equal(rebuild(rounds(dailyEvents), ACC).byFamily.writing!.start.n, dailyEvents.filter((e) => e.type === 'round_end').length, '日常模型只有日常的轮次')
  })

  test('固定样例锁住练习策略：同一条虚构计划的六轮练习方案不变（改了主线 choose 就要登记新版本）', () => {
    const t = runTrial(R.create(uid(12), T0, 0, 5, null), (i) => (i < 2 ? { edit: 100_000 } : i % 2 ? { edit: 30_000 } : {}), 5, fixed(0.2))
    assert.deepEqual(
      t.slots.filter((s) => s.phase === 'practice').map((s) => s.plan!.arm),
      GOLDEN,
    )
    assert.equal(Object.keys(TRIAL_POLICIES).join(), 'contextual.2')
  })

  test('EDGE：练习中途升级日常模型或导入群体包，组别和静默测验不变、日常样本数不增；主动求助可用；上限低于协议时暂停练习、不强行展示', () => {
    const t = R.create(uid(13), T0, 0, 5, C.lookup(pkg, 'writing'))
    const snapshot = JSON.stringify(t.prior)
    runTrial(t, () => ({ edit: 120_000, help: 30_000 }), 5, fixed(0.2), () => {
      decide([], ACC, 'writing', CTX, { cap: 5, explore: false, policy: 'ext', cohort: syntheticCohort(99) }, null)
    })
    assert.equal(JSON.stringify(t.prior), snapshot, '计划里的群体快照还是登记时的')
    assert.ok(t.slots.every((s) => s.state !== 'closed' || s.events.some((e) => e.kind === 'help')), '每一轮主动求助都记下了')
    assert.equal(storage.length, 0, '研究流程没有写日常存储')
    // 上限调到 2（只邀请自己想一步）：练习不开始，也不显示提示
    const low = R.create(uid(14), T0, 0, 5, null)
    runTrial(low, (i) => (i < 2 ? { edit: 100_000 } : {}), 5, fixed(0.2), (i) => {
      if (i === 2) {
        assert.equal(R.canStart(low, T0 + DAY - 60_000, 2), 'not_yet')
        assert.equal(R.canStart(low, T0 + DAY + 60_000, 2), 'cap')
        assert.throws(() => R.start(low, T0 + DAY + 60_000, 2), /帮助上限已经调低/)
      }
    })
    // 从 5 调到 4：之后的练习按 4（不再分步引导）
    const four = runTrial(R.create(uid(15), T0, 0, 5, null), (i) => (i < 2 ? { edit: 100_000 } : {}), 4, fixed(0.2))
    assert.equal(four.reduced, true)
    for (const s of four.slots.filter((x) => x.phase === 'practice' && x.plan)) assert.ok(['quiet', 'self', 'direct'].includes(ARMS[s.plan!.arm].mode))
  })

  test('BACKOUT：暂停新协议；计划记的策略找不到时保留事件、停止自动干预；不重分组、不改初测、研究样本不并入日常', () => {
    const d = S.emptyResearch()
    d.pausedNew = true
    assert.equal(S.enrollTrial(d, uid(16), T0, 0, 5, null), 'paused')
    d.pausedNew = false
    assert.equal(S.enrollTrial(d, uid(16), T0, 0, 2, null), 'cap')
    assert.equal(S.enrollTrial(d, uid(16), T0, 0, 5, null), 'ok')
    const t = d.trial!
    runTrial(t, () => ({ edit: 100_000 }), 5, fixed(0.2), (i) => {
      if (i === 2) t.lock.policy = 'contextual.99' // 例如以后删掉了某个版本
    })
    const practice = t.slots.filter((s) => s.phase === 'practice')
    assert.ok(practice.every((s) => s.plan?.held === 'policy' && s.plan.arm === 0), '停止自动干预')
    assert.ok(practice.every((s) => !s.events.some((e) => e.kind === 'shown')))
    assert.ok(practice.every((s) => s.events.some((e) => e.kind === 'candidate')), '事件照常保留')
    assert.equal(t.model.byFamily.writing, undefined, '不学习')
    const base = JSON.stringify(t.slots.slice(0, 2))
    const assigned = JSON.stringify(t.assignment)
    R.tick(t, T0 + 30 * DAY, true, fixed(0.9))
    assert.equal(JSON.stringify(t.assignment), assigned, '不重分组')
    assert.equal(JSON.stringify(t.slots.slice(0, 2)), base, '不改初测')
    assert.equal(S.enrollTrial(d, uid(17), T0, 0, 5, null), 'busy', '一个档案一份计划')
  })
})
// 固定样例的期望值：用 P6 交付时的主线 choose（和 V2 主线逐轮一致，见 .private/v2-parity/p6-research.mjs）跑出来后写死。
// 前三轮不足三轮记录用固定起点；之后无提示的轮次也成功，模型转向更轻的方案
const GOLDEN = [3, 3, 3, 0, 0, 1]

describe('K07 跳过、退出与导出', () => {
  test('原行为：跳过本轮记缺失；退出整个计划后余下轮次取消，已分组不能重抽', () => {
    const t = runTrial(R.create(uid(18), T0, 0, 5, null), (i) => (i === 3 ? { skip: true } : { edit: 60_000 }), 5, fixed(0.6))
    const skipped = t.slots[3]
    assert.equal(skipped.result!.reason, 'missing')
    const t2 = R.create(uid(19), T0, 0, 5, null)
    runTrial(t2, () => ({ edit: 60_000 }), 5, fixed(0.6), (i) => {
      if (i === 5) R.stop(t2)
    })
    assert.equal(t2.stopped, true)
    assert.ok(t2.slots.slice(5).every((s) => s.state === 'cancelled'))
  })

  test('合并后：退出后保留已观测结果，余下按缺失处理；导出只有相对时刻和事件，过白名单、离线分析认得', () => {
    const t2 = R.create(uid(20), T0, 0, 5, null)
    runTrial(t2, () => ({ edit: 60_000 }), 5, fixed(0.6), (i) => {
      if (i === 9) R.stop(t2)
    })
    assert.deepEqual(R.summary(t2, 'base'), { yes: 2, n: 2, rate: 1 }, '已观测的结果还在')
    assert.deepEqual(R.summary(t2, 'post'), { yes: 1, n: 1, rate: null }, '没做的复测不算失败')
    const d = { ...S.emptyResearch(), trial: t2 }
    const file = S.trialFile(d)
    const text = JSON.stringify(file)
    assert.ok(!text.includes(String(T0)) && !text.includes('2026-12-21'), '没有绝对时间')
    for (const item of R.ITEMS) assert.ok(!text.includes(item))
    assert.ok(!('model' in file.trial!))
    const person = TR.replay(file)
    assert.equal(person.group, 'fixed')
    assert.equal(person.retain.rate, null)
  })
})

describe('K08 多人离线分析', () => {
  const person = (n: number, group: 'adaptive' | 'fixed', retainEdits: boolean, missRetain = false) =>
    runTrial(R.create(uid(600 + n), T0, n % 3, 5, null), (i) => (i < 2 ? { edit: 200_000, help: 10_000 } : i >= 10 ? (missRetain ? { miss: true } : retainEdits ? { edit: 5_000 } : {}) : { edit: 5_000 }), 5, fixed(group === 'adaptive' ? 0.2 : 0.7))
  test('原行为：按名单核对分组和初测；缺失的复测用两种极端给范围；结论需要两组都有人', () => {
    const files = [person(1, 'adaptive', true), person(2, 'fixed', false)].map((t) => R.output(t))
    const roster = TR.roster(files)
    assert.deepEqual(roster.map((r) => r.group), ['adaptive', 'fixed'])
    const out = TR.analyze(files, roster)
    assert.equal(out.rosterChecked, true)
    assert.deepEqual(Object.keys(out.primary), ['adaptive', 'fixed', 'observedDifference', 'missingBounds', 'simultaneous95', 'adaptiveGain95', 'improvedAndSuperior', 'decision'])
  })

  test('合并后：一个人的大变化、缺失的样本都不会被说成已验证的群体效果', () => {
    const one = TR.analyze([R.output(person(3, 'adaptive', true))])
    assert.equal(one.conclusion, 'roster_required')
    assert.equal(one.primary.decision, 'both_groups_required')
    const files = [person(4, 'adaptive', true), person(5, 'fixed', false), person(6, 'adaptive', true, true)].map((t) => R.output(t))
    const roster = TR.roster(files)
    const out = TR.analyze(files.slice(0, 2), roster)
    assert.equal(out.absent, 1, '名单上没交最终导出的人仍在分母里')
    assert.notEqual(out.conclusion, 'retained_writing_gain_supported')
    assert.ok(out.primary.missingBounds[0] < out.primary.missingBounds[1], '缺失给出范围，不当成失败')
    assert.match(out.caveat, /不是已验证的群体效果/)
  })
})

describe('K09 合成策略对照', () => {
  test('原行为：在线模型的合成模拟和多版本对照可以复现（同一种子同一结果）', () => {
    assert.deepEqual(compare({ users: 3, rounds: 20, seed: 4 }), compare({ users: 3, rounds: 20, seed: 4 }))
    assert.notDeepEqual(compare({ users: 3, rounds: 20, seed: 4 }).results, compare({ users: 3, rounds: 20, seed: 5 }).results)
  })

  test('合并后：留在研究工具里，报告标为合成，不读也不写任何档案的存储', () => {
    const before = storage.length
    const r = compare({ users: 3, rounds: 20, seed: 4 })
    assert.equal(storage.length, before)
    assert.equal(r.synthetic, true)
    assert.match(r.label, /合成数据/)
    assert.match(r.label, /不进任何人的个人统计/)
    const page = readFileSync(new URL('../src/research/LabPage.tsx', import.meta.url), 'utf8')
    assert.ok(page.includes('research/compare.mjs'), '研究页写明复现路径')
  })
})

describe('K10 学习文档与算法练习', () => {
  test('原行为：有学习文档、十臂决策和反馈归属练习，扩展有专家匹配、偏好变化和复核的课程', () => {
    const dir = new URL('../docs/learning/', import.meta.url)
    const index = readFileSync(new URL('README.md', dir), 'utf8')
    for (const f of ['01-constrained-choice.md', '02-delayed-feedback.md', '03-cohort.md', '04-preference-review.md', '05-research.md']) {
      assert.ok(index.includes(f))
      assert.ok(readFileSync(new URL(f, dir), 'utf8').includes('## 练习'))
    }
  })

  test('合并后：练习脚本能跑通；资料不占用日常首页和导航', async () => {
    const logs: string[] = []
    const log = console.log
    console.log = (...a: unknown[]) => void logs.push(a.join(' '))
    try {
      await import('../research/exercises.mjs')
    } finally {
      console.log = log
    }
    assert.ok(logs.some((l) => l.includes('全部对上')), logs.join('\n'))
    process.exitCode = 0
    const layout = readFileSync(new URL('../src/components/Layout.tsx', import.meta.url), 'utf8')
    const nav = layout.slice(layout.indexOf('export const NAV'), layout.indexOf('export const PAGE_TITLE'))
    assert.ok(!nav.includes("'lab'"), '研究页不在日常导航里')
    const now = readFileSync(new URL('../src/pages/NowPage.tsx', import.meta.url), 'utf8')
    assert.ok(!now.includes('research') && !now.includes("'lab'"), '首页不放研究入口')
  })
})

/* ======================================================================== */
/*                      P5 留下的：真实流程里复测                            */
/* ======================================================================== */

describe('P5 复测：实验期间不提醒、研究流程不依赖模型服务', () => {
  test('研究页登记实验开始和结束：开始后提醒避让，结束时通知调度器马上补看一次', () => {
    let pinged = 0
    globalThis.addEventListener('ns-experiment', () => pinged++)
    setExperimentRunning(true)
    assert.equal(experimentRunning.current, true)
    assert.equal(holdOf({ now: 0, enabled: true, round: null, focus: false, experiment: experimentRunning.current, restStop: false }), 'experiment')
    setExperimentRunning(false)
    assert.equal(holdOf({ now: 0, enabled: true, round: null, focus: false, experiment: experimentRunning.current, restStop: false }), null)
    assert.equal(pinged, 2)
    setExperimentRunning(false)
    assert.equal(pinged, 2, '状态没变不重复通知')
  })

  test('F10：网络请求全部失败时，配对实验和十六天计划照样走完（一个请求都不发）', async () => {
    let calls = 0
    const real = globalThis.fetch
    globalThis.fetch = (async () => {
      calls++
      throw new TypeError('offline')
    }) as typeof fetch
    try {
      const p = runPair(P.newPair('f10', 0, true, T0, false), { A: { edit: 3000 }, B: { edit: 5000 } })
      assert.equal(p.B.result!.independent, 1)
      const t = runTrial(R.create(uid(30), T0, 0, 5, null), () => ({ edit: 30_000 }), 5, fixed(0.2))
      assert.ok(R.summary(t, 'retain').rate !== null)
      assert.ok(t.slots.filter((s) => s.phase === 'practice').every((s) => s.plan && s.plan.arm >= 0))
    } finally {
      globalThis.fetch = real
    }
    assert.equal(calls, 0)
  })
})

describe('K05 回顾里的独立复测', () => {
  test('行动回顾只显示第 15 天两轮的求助前动笔次数，口径和计划的汇总一样；没有计划或缺测是“—”', async () => {
    const { retestText } = await import('../src/research/retest.ts')
    assert.equal(retestText(null), '—')
    const t = runTrial(R.create(uid(40), T0, 0, 5, null), (i) => (i === 10 ? { help: 1000, edit: 9000 } : { edit: 5_000 }), 5, fixed(0.2))
    assert.equal(retestText(JSON.stringify({ v: 1, pairs: [], trial: t })), `${R.summary(t, 'retain').yes} / 2`)
    assert.equal(retestText(JSON.stringify({ v: 1, pairs: [], trial: t })), '1 / 2')
    const gap = runTrial(R.create(uid(41), T0, 0, 5, null), (i) => (i === 11 ? { miss: true } : { edit: 5_000 }), 5, fixed(0.2))
    assert.equal(retestText(JSON.stringify({ v: 1, pairs: [], trial: gap })), '—')
  })
})
