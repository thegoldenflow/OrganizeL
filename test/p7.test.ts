/*
 * 整合 P7：迁移与交付（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 L08–L12；重点项 L10 的 EDGE、BACKOUT 在这里，
 * 另有 L04、L05 在备份恢复下不被破坏的回归。每项先断言原行为（V2 的规则），再断言合并后的验收条件。
 * 全部是虚构数据。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

class MemoryStorage {
  map = new Map<string, string>()
  /** 模拟存储空间：超过这么多字符就抛 QuotaExceededError */
  limit = Infinity
  /** 模拟写到一半失败：第几次 setItem 抛错（从 1 数） */
  failAt = 0
  writes = 0
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null
  }
  setItem(k: string, v: string) {
    this.writes++
    if (this.failAt && this.writes === this.failAt) throw Object.assign(new Error('模拟写入失败'), { name: 'UnknownError' })
    const size = [...this.map].reduce((n, [a, b]) => n + (a === k ? 0 : a.length + b.length), k.length + String(v).length)
    if (size > this.limit) throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' })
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
  snapshot() {
    return JSON.stringify([...this.map].sort(([a], [b]) => (a < b ? -1 : 1)))
  }
}
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
;(globalThis as { window?: unknown }).window ??= globalThis

const F = await import('../src/backup/format.ts')
const A = await import('../src/backup/apply.ts')
const { BackupError } = await import('../src/backup/fields.ts')
const { emptyState, STATE_VERSION } = await import('../src/data/seed.ts')
const { createProfile, readDirectory, DIRECTORY_KEY } = await import('../src/coach/profiles.ts')
const { localKeyBase } = await import('../src/lib/account.ts')
const { projectRounds, eligibility } = await import('../src/coach/rounds.ts')
const { observationsOf, rebuild } = await import('../src/coach/model.ts')
const { CoachLog } = await import('../src/coach/log.ts')
const { readSettings } = await import('../src/coach/recorder.ts')
const { aiUsable } = await import('../src/coach/ai.ts')
const C = await import('../src/coach/cohort.ts')
const { importFiles } = await import('../src/coach/cohortStore.ts')
const P = await import('../src/research/pairs.ts')
const R = await import('../src/research/trial.ts')
const S = await import('../src/research/store.ts')
const { dueToTell, revisionOf, readLedger } = await import('../src/lib/remind.ts')

type AppState = import('../src/data/types.ts').AppState
type CoachEvent = import('../src/coach/types.ts').CoachEvent
type ProfileData = import('../src/backup/format.ts').ProfileData

const T0 = Date.parse('2026-12-24T01:00:00.000Z') // 北京时间 09:00
const NOW = Date.parse('2026-12-26T02:00:00.000Z')
const iso = (t: number) => new Date(t).toISOString()
const uuid = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`.slice(-36)

function ev(round: string, seq: number, type: CoachEvent['type'], t: number, data?: CoachEvent['data']): CoachEvent {
  return { id: `${round}:${type}:${seq}`, round, seq, type, at: iso(t), offsetMin: 480, page: 'pA', mono: t - T0, source: 'app', ...(data ? { data } : {}) }
}
const start = (round: string, task: string, t: number, mode = 'direct') =>
  ev(round, 0, 'round_start', t, { task, entry: 'round', planning: '求职', family: 'job', catSource: 'rule', catVersion: 'family.1', sync: false, mode })

/** 一个虚构的本机档案：任务（一件有将来的约定、一件约定已经到点、一件做完有成果、一件有成果草稿）、
 *  一轮结束的陪跑、一轮还开着的陪跑、本轮草稿和稍后做、设置、群体包、研究记录、提醒记录、行为记录 */
function sampleState(): AppState {
  const s = emptyState()
  s.direction = { title: '找一份数据分析的工作（虚构）', horizon: '未来 6 周' }
  s.stages = [{ id: 's1', title: '准备材料', outcome: '简历和作品集', status: 'current', startedAt: iso(T0) }]
  s.tasks = [
    { id: 't1', title: '改简历的项目经历', category: '求职', bucket: 'plan', stageId: 's1', order: 1, status: 'todo', createdAt: iso(T0), planAt: iso(NOW + 3 * 3600_000), planEventId: 'e-plan1', steps: ['打开简历', '改第一段'], stepsDone: [0] },
    { id: 't2', title: '回复导师的邮件', category: '学习', bucket: 'inbox', order: 2, status: 'todo', createdAt: iso(T0), planAt: iso(NOW - 3600_000), planEventId: 'e-plan2' },
    { id: 't3', title: '写求职信', category: '求职', bucket: 'plan', stageId: 's1', order: 3, status: 'done', createdAt: iso(T0), doneAt: iso(T0 + 3600_000), artifactId: 'a1' },
    { id: 't4', title: '整理作品集', category: '个人项目', bucket: 'plan', stageId: 's1', order: 4, status: 'draft', createdAt: iso(T0), artifactId: 'a2' },
    // 换过路线后归档的旧事项还挂着旧阶段：原来就有的情况
    { id: 't5', title: '旧路线的一件事', category: '其他', bucket: 'archived', stageId: 's-old', order: 5, status: 'todo', createdAt: iso(T0) },
  ]
  s.artifacts = [
    { id: 'a1', taskId: 't3', title: '求职信', kind: 'text', after: '您好，我是……（虚构）', note: '', status: 'adopted', createdAt: iso(T0), updatedAt: iso(T0) },
    { id: 'a2', taskId: 't4', title: '作品集说明', kind: 'text', after: '项目一：……（虚构）', note: '', status: 'draft', createdAt: iso(T0), updatedAt: iso(T0) },
  ]
  s.events = [{ id: 'e-plan1', at: iso(T0), kind: 'action', title: '约好时间开始“改简历的项目经历”', taskId: 't1' }]
  s.focusTaskId = 't1'
  return s
}
function sampleCoach(): CoachEvent[] {
  return [
    start('r1', 't1', T0),
    ev('r1', 1, 'edit', T0 + 40_000, { target: 'pad', input: 'typed' }),
    ev('r1', 2, 'round_end', T0 + 300_000, { status: 'ended', why: 'end' }),
    start('r2', 't4', T0 + 3600_000),
    ev('r2', 1, 'edit', T0 + 3600_000 + 20_000, { target: 'pad', input: 'typed' }),
  ]
}
function sampleCohort() {
  const donors = [1, 2, 3, 4, 5].map((n) => ({ schema: 'contribution.1' as const, id: uuid(n), cells: { 'writing/3': { start: [1, 2] as [number, number], next: [1, 1] as [number, number], burden: [0, 1] as [number, number] } } }))
  return C.train(donors)
}
function finishedPair(id: string, at: number) {
  const p = P.newPair(id, 0, true, at, false)
  for (const ph of ['A', 'B'] as const) {
    p[ph].state = 'closed'
    p[ph].events = [{ kind: 'open', ms: 0 }, { kind: 'candidate', ms: 5000 }, { kind: 'covered', ms: P.DEMO_DURATION }]
    p[ph].result = P.score(p[ph], P.DEMO_DURATION)
  }
  p.assignment = { pSelf: 0.5, u: 0.2, action: 'self', assignedAt: at }
  return p
}
function sampleResearch() {
  const done = finishedPair('11111111-1111-4111-8111-111111111111', T0)
  const waiting = P.newPair('22222222-2222-4222-8222-222222222222', 1, true, NOW + 60_000, false)
  const trial = R.create('33333333-3333-4333-8333-333333333333', T0, 1, 5, null)
  for (const s of trial.slots.slice(0, 2)) {
    s.state = 'closed'
    s.at = T0
    s.events = [{ kind: 'open', ms: 0 }, { kind: 'candidate', ms: 9000 }, { kind: 'covered', ms: R.TRIAL_DURATION }]
    s.result = P.score(s as never, R.TRIAL_DURATION)
  }
  trial.assignment = { u: 0.7, p: 0.5, group: 'fixed' }
  return { v: 1 as const, pairs: [waiting, done], trial }
}
function sampleData(): ProfileData {
  const state = sampleState()
  return {
    state,
    coach: sampleCoach(),
    round: {
      v: 1,
      rev: 7,
      session: { task: 't4', title: '整理作品集', mode: 'direct', round: 'r2', rounds: ['r2'], resumed: false, page: 'pA', at: T0 + 3600_000, activeMs: 0, runningSince: null, pausedAt: null, guide: 0, myStep: '', text: '项目一写到一半', cursor: 7, help: 0, quiet: false },
      queue: [{ task: 't2', title: '回复导师的邮件', at: iso(T0) }],
      drafts: { t1: { text: '负责过数据清洗', cursor: 3, at: iso(T0), next: '补上结果' } },
    },
    settings: { record: true, classifier: true, mode: 'guide', quickStart: true, autoOk: true, cap: 4, aiOff: true, policy: 'ext', syncFrom: iso(T0), includeEarlier: true },
    cohort: { v: 1, importedAt: iso(T0), model: sampleCohort() },
    donor: uuid(9),
    research: sampleResearch(),
    remind: { v: 1, told: { 'tX:old': T0 }, booked: { t1: { id: 'e-plan1', at: iso(NOW + 3 * 3600_000), tz: 'Asia/Shanghai', offsetMin: 480, rev: 1 } } },
    activity: [{ id: 'v-1', at: iso(T0), day: '2026-12-24', type: 'task_created', taskId: 't1', data: { bucket: 'plan' }, source: 'app' }],
  }
}
const profile = (name = '阿青', data = sampleData(), source = { scope: 'local' as const, id: 'p-source-1' }) => ({ name, source, data })
const fileOf = (profiles = [profile()], id = 'bk-00000001') => JSON.stringify(F.packFile(profiles, new Date(NOW), id))

/** 在这台“设备”上建一个本机档案，并把数据写进它的键 */
function seedLocal(kv: InstanceType<typeof MemoryStorage>, name: string, data: ProfileData) {
  const p = createProfile(kv, name, new Date(T0))
  A.writeProfile(kv, p.id, data, new Date(T0), [])
  return p
}
const fresh = () => {
  const kv = new MemoryStorage()
  return kv
}

/* ======================================================================== */

describe('L09 当前或全部档案备份', () => {
  test('原行为（V2）：备份含任务、草稿、偏好、回顾、群体模型和实验记录；文件没有加密，写明这一点', () => {
    const file = F.packFile([profile()], new Date(NOW), 'bk-00000001')
    assert.equal(file.app, 'nextstep')
    assert.equal(file.kind, 'backup')
    assert.equal(file.schema, 1)
    assert.equal(file.stateVersion, STATE_VERSION)
    const d = file.profiles[0].data
    assert.equal(d.state!.tasks.length, 5)
    assert.equal(d.coach.length, 5)
    assert.ok(d.round.drafts.t1)
    assert.ok(d.cohort)
    assert.equal(d.research!.pairs.length, 2)
    assert.ok(file.note.includes('没有加密'))
    for (const x of ['任务和步骤', '陪跑记录', '群体包和档案码', '研究记录']) assert.ok(file.contains.includes(x))
  })

  test('明确包含什么、不包含什么：同步许可（syncFrom、includeEarlier）、密码、Key、发送许可、通知权限都不在文件里', () => {
    const text = fileOf()
    const file = JSON.parse(text)
    assert.equal(file.profiles[0].data.settings.syncFrom, undefined)
    assert.equal(file.profiles[0].data.settings.includeEarlier, undefined)
    for (const word of ['password', 'apiKey', 'consent', 'Notification', 'acked', 'AI_MASTER_KEY']) assert.ok(!text.includes(word), word)
    for (const x of ['登录密码', 'AI 连接和 Key', '模型发送许可', '通知权限']) assert.ok(file.excludes.includes(x))
  })

  test('不能把全量备份当研究摘要发送：研究导出的白名单、群体参考的导入都拒收备份文件；反过来备份恢复也拒收研究导出和群体文件', () => {
    const file = JSON.parse(fileOf())
    assert.throws(() => S.checkExport(file), /不能有|不是对象|版本/)
    assert.throws(() => importFiles([file], null), C.CohortError)
    const pairsExport = S.pairsFile(sampleResearch() as never, new Date(NOW))
    assert.throws(() => F.unpack(JSON.stringify(pairsExport)), /研究导出.*没有恢复任何数据/)
    assert.throws(() => F.unpack(JSON.stringify(sampleCohort())), /群体参考文件/)
  })

  test('备份全部本机档案：每个档案从各自的键读出，互不混；正在打开的档案用页面内存里最新的任务', () => {
    const kv = fresh()
    const a = seedLocal(kv, '阿青', sampleData())
    const other = sampleData()
    other.state!.tasks = other.state!.tasks.slice(0, 1)
    other.state!.focusTaskId = 't1'
    other.state!.artifacts = []
    const b = seedLocal(kv, '小林', { ...other, coach: [], round: { v: 1, rev: 0, session: null, queue: [], drafts: {} }, research: null, cohort: null })
    const live = sampleState()
    live.tasks[0] = { ...live.tasks[0], title: '内存里刚改的标题' }
    const list = readDirectory(kv).people.map((p) => ({
      name: p.name,
      source: { scope: 'local' as const, id: p.id },
      data: A.collect(kv, localKeyBase(p.id), { local: true, live: p.id === a.id ? { state: live } : undefined }),
    }))
    const back = F.unpack(JSON.stringify(F.packFile(list, new Date(NOW), 'bk-all00001')), NOW)
    assert.deepEqual(back.profiles.map((p) => p.name), ['阿青', '小林'])
    assert.equal(back.profiles[0].data.state!.tasks[0].title, '内存里刚改的标题')
    assert.equal(back.profiles[1].data.state!.tasks.length, 1)
    assert.equal(back.profiles[1].data.coach.length, 0)
    assert.equal(back.profiles[0].counts.rounds, 2)
    void b
  })

  test('P0 的旧数据样例（版本 5、7、8，空白）打包再读回：任务、成果、进展、计划外的事一条不少，旧版本升到当前版本', () => {
    for (const f of ['v1-existing', 'v1-old-v5', 'v1-old-v7', 'v1-blank-saved']) {
      const sample = JSON.parse(readFileSync(new URL(`./baseline/samples/${f}.json`, import.meta.url), 'utf8'))
      const data: ProfileData = { ...sampleData(), state: sample.state, coach: [], research: null, cohort: null, donor: null, remind: null, round: { v: 1, rev: 0, session: null, queue: [], drafts: {} }, activity: sample.activity.filter((a: { source?: string }) => a.source !== 'import') }
      const back = F.unpack(fileOf([profile(f, data)]), NOW).profiles[0].data
      for (const k of ['tasks', 'stages', 'artifacts', 'events', 'outcomes', 'messages'] as const) assert.equal(back.state![k].length, sample.state[k].length, `${f} ${k}`)
      assert.equal(back.state!.wins.length, sample.state.wins?.length ?? 0, f)
      assert.equal(back.state!.version, STATE_VERSION, f)
      assert.deepEqual(back.state!.tasks.map((t) => t.id), sample.state.tasks.map((t: { id: string }) => t.id), f)
    }
  })

  test('演示账号的数据不能打包成个人档案的备份（来源是 demo 的文件、带演示记录的文件都拒收）', () => {
    assert.throws(() => F.unpack(fileOf([{ ...profile(), source: { scope: 'demo', id: 'u1' } as never }])), /演示/)
    const d = sampleData()
    d.coach = [{ ...d.coach[0], source: 'demo' }]
    assert.throws(() => F.unpack(fileOf([profile('甲', d)])), /演示记录不能恢复成个人档案/)
  })
})

describe('L10 校验及恢复备份（重点）', () => {
  test('原行为（V2）：导入前校验并预览；默认恢复成新档案，现有档案不变；单档案可以明确覆盖', () => {
    const kv = fresh()
    const mine = seedLocal(kv, '我的档案', sampleData())
    const before = A.originalState(kv, mine.id)
    const inc = F.unpack(fileOf([profile('阿青')]), NOW)
    assert.equal(inc.profiles.length, 1)
    const ids = A.restoreAsNew(kv, inc, { now: new Date(NOW) })
    assert.equal(readDirectory(kv).people.length, 2)
    assert.deepEqual(A.originalState(kv, mine.id), before)
    assert.equal(readDirectory(kv).people.find((p) => p.id === ids[0])!.name, '阿青')
    // 单档案的备份可以明确覆盖当前档案
    const r = A.overwriteCurrent(kv, mine.id, F.unpack(fileOf([profile('阿青')], 'bk-00000002'), NOW), { now: new Date(NOW) })
    assert.ok(readDirectory(kv).people.some((p) => p.id === r.id && p.name === '我的档案'))
  })

  test('预览先给数量：档案、任务、草稿、预约、实验和中断', () => {
    const p = F.unpack(fileOf(), NOW).profiles[0]
    assert.deepEqual(p.counts, { tasks: 5, drafts: 3, bookings: 2, experiments: 3, rounds: 2, interrupted: 3, cohort: true })
    assert.equal(p.notes.interrupted, 1)
    assert.equal(p.notes.session, true)
    assert.equal(p.notes.pairsCancelled, 1)
    assert.equal(p.notes.trialHalted, true)
    assert.equal(p.notes.remindersSettled, 1)
    assert.equal(p.notes.orphans, 1) // t5 挂着换路线前的旧阶段
  })

  test('校验文件大小、格式版本、字段白名单、时间与编号、引用完整性、重复记录、模型来源', () => {
    const tooBig = 'x'.repeat(F.MAX_CHARS + 1)
    assert.throws(() => F.unpack(tooBig), /文件太大/)
    assert.throws(() => F.unpack('not json'), /不是有效的备份文件/)
    assert.throws(() => F.unpack('null'), /不是 NextStep 的备份/)
    const file = JSON.parse(fileOf())
    assert.throws(() => F.unpack(JSON.stringify({ ...file, schema: 2 })), /更新的版本/)
    assert.throws(() => F.unpack(JSON.stringify({ ...file, stateVersion: STATE_VERSION + 1 })), /更新的版本/)
    const mutate = (f: (d: ProfileData & { state: AppState }) => void) => {
      const x = JSON.parse(fileOf())
      f(x.profiles[0].data)
      return JSON.stringify(x)
    }
    const cases: [string, (d: ProfileData & { state: AppState }) => void, RegExp][] = [
      ['任务快照版本更新', (d) => (d.state.version = STATE_VERSION + 1), /更新的版本/],
      ['事项分组取值不对', (d) => ((d.state.tasks[0] as { bucket: string }).bucket = 'trash'), /取值不对/],
      ['标题不是文字', (d) => ((d.state.tasks[0] as { title: unknown }).title = { x: 1 }), /不是文字/],
      ['时间读不出', (d) => (d.state.tasks[0].createdAt = '昨天'), /不是合理的时间/],
      ['编号带空格', (d) => (d.state.tasks[0].id = 't 1'), /编号格式不对/],
      ['重复的事项编号', (d) => d.state.tasks.push({ ...d.state.tasks[0] }), /重复的编号/],
      ['成果找不到事项', (d) => (d.state.artifacts[0].taskId = 't-none'), /找不到所属的事项/],
      ['当前行动不存在', (d) => (d.state.focusTaskId = 't-none'), /当前行动/],
      ['陪跑事件类型不认识', (d) => ((d.coach[0] as { type: string }).type = 'model_update'), /不认识的事件类型/],
      ['陪跑事件带了正文', (d) => (d.coach[1].data = { target: 'pad', input: 'typed', text: '正文' } as never), /不能有 text/],
      ['同一编号两份内容', (d) => d.coach.push({ ...d.coach[1], data: { target: 'other', input: 'typed' } }), /两份不同的内容/],
      ['稍后做重复', (d) => d.round.queue.push({ ...d.round.queue[0] }), /出现了两次/],
      ['草稿的键改原型', (d) => ((d.round as { drafts: unknown }).drafts = JSON.parse('{"__proto__":{"text":"x","cursor":0,"at":"2026-12-24T01:00:00.000Z"}}')), /键不合法/],
      ['配对的分配和随机数对不上', (d) => (d.research!.pairs[1].assignment!.action = 'direct'), /分配和随机数对不上/],
      ['配对时长被改', (d) => (d.research!.pairs[1].duration = 1), /时长/],
      ['计划的分组和随机数对不上', (d) => (d.research!.trial!.assignment!.group = 'adaptive'), /分组和随机数对不上/],
      ['计划的轮次被删', (d) => d.research!.trial!.slots.pop(), /轮数不对/],
      ['群体包少于五人', (d) => (d.cohort!.model.donors = d.cohort!.model.donors.slice(0, 3)), /群体包/],
      ['群体包里有自己的贡献', (d) => (d.donor = d.cohort!.model.donors[0]), /群体包/],
      ['行为记录时间不对', (d) => (d.activity[0].at = '2001-01-01T00:00:00.000Z'), /行为记录/],
    ]
    for (const [name, f, re] of cases) assert.throws(() => F.unpack(mutate(f), NOW), re, name)
    // 多余的键（包括想塞进页面的标签）丢掉，不进存储
    const extra = JSON.parse(fileOf())
    extra.profiles[0].data.state.tasks[0].surprise = '<img src=x onerror=alert(1)>'
    extra.profiles[0].data.surprise = '<img src=x onerror=alert(1)>'
    const back = F.unpack(JSON.stringify(extra), NOW)
    assert.equal(JSON.stringify(back).includes('onerror'), false)
    // 模型来源：文件里塞一份“训练好的模型”不会被读；计划自己的练习模型也清空，恢复后只从事件重建
    const forged = JSON.parse(fileOf())
    forged.profiles[0].data.model = { byFamily: { job: { n: 999 } } }
    forged.profiles[0].data.research.trial.model = { byFamily: { writing: { n: 999 } } }
    const clean = F.unpack(JSON.stringify(forged), NOW).profiles[0].data
    assert.equal((clean as unknown as { model?: unknown }).model, undefined)
    assert.equal(JSON.stringify(clean.research!.trial!.model).includes('999'), false)
  })

  test('重名处理不能覆盖其他人：同名档案已经在，新的叫“阿青 2”，原来那份一个字节不变', () => {
    const kv = fresh()
    const a = seedLocal(kv, '阿青', sampleData())
    const before = A.originalState(kv, a.id)
    const [id] = A.restoreAsNew(kv, F.unpack(fileOf([profile('阿青')]), NOW), { now: new Date(NOW) })
    const people = readDirectory(kv).people
    assert.deepEqual(people.map((p) => p.name), ['阿青', '阿青 2'])
    assert.notEqual(id, a.id)
    assert.deepEqual(A.originalState(kv, a.id), before)
    // 一份备份里两个同名档案：各自成为新档案，名字依次加序号；超长名字截到 16 个字
    const kv2 = fresh()
    A.restoreAsNew(kv2, F.unpack(fileOf([profile('同名'), profile('同名'), profile('一个超过十六个字符的很长很长的档案名称')], 'bk-00000003'), NOW), { now: new Date(NOW) })
    const names = readDirectory(kv2).people.map((p) => p.name)
    assert.deepEqual(names.slice(0, 2), ['同名', '同名 2'])
    assert.ok(names.every((n) => [...n].length <= 16))
  })

  test('EDGE：损坏文件、过新版本、重复编号、同名档案和写入一半失败都不得破坏原档', () => {
    const kv = fresh()
    const mine = seedLocal(kv, '阿青', sampleData())
    seedLocal(kv, '小林', sampleData())
    const snap = kv.snapshot()
    const good = fileOf([profile('阿青')], 'bk-edge0001')
    const bad = [
      good.slice(0, good.length / 2), // 截断
      good.replace('"schema":1', '"schema":3'), // 过新版本
      (() => {
        const x = JSON.parse(good)
        x.profiles[0].data.coach.push({ ...x.profiles[0].data.coach[0], data: { ...x.profiles[0].data.coach[0].data, task: 't2' } })
        return JSON.stringify(x)
      })(), // 重复编号
    ]
    for (const raw of bad) {
      assert.throws(() => A.restoreAsNew(kv, F.unpack(raw, NOW), { now: new Date(NOW) }), BackupError)
      assert.equal(kv.snapshot(), snap)
    }
    // 写入一半失败：第三次写入时出错，已经写进去的键全部删掉，目录不变
    for (const failAt of [1, 3, 6, 12]) {
      kv.writes = 0
      kv.failAt = failAt
      assert.throws(() => A.restoreAsNew(kv, F.unpack(good, NOW), { now: new Date(NOW) }), /没有恢复任何数据/)
      kv.failAt = 0
      assert.equal(kv.snapshot(), snap, `failAt ${failAt}`)
    }
    // 空间不足：一个档案都不留
    kv.limit = kv.snapshot().length + 2000
    assert.throws(() => A.restoreAsNew(kv, F.unpack(good, NOW), { now: new Date(NOW) }), /存储空间不足.*没有恢复任何数据/)
    kv.limit = Infinity
    assert.equal(kv.snapshot(), snap)
    // 覆盖时写到一半失败：原档不变
    kv.writes = 0
    kv.failAt = 4
    assert.throws(() => A.overwriteCurrent(kv, mine.id, F.unpack(good, NOW), { now: new Date(NOW) }), /原来的档案没有改动/)
    kv.failAt = 0
    assert.equal(kv.snapshot(), snap)
  })

  test('EDGE：合法旧备份恢复后比对记录数和引用；进行中的陪跑标为中断，未完成实验副本退出，不重复随机或学习', () => {
    const kv = fresh()
    const src = sampleData()
    const [id] = A.restoreAsNew(kv, F.unpack(fileOf([profile('阿青', src)]), NOW), { now: new Date(NOW) })
    const back = A.readBack(kv, id)
    // 记录数
    assert.equal(back.state!.tasks.length, src.state!.tasks.length)
    assert.equal(back.state!.artifacts.length, src.state!.artifacts.length)
    assert.equal(back.coach.length, src.coach.length + 1) // 补了一条“中断”结束
    // 引用：成果对得上事项，当前行动还在
    const tasks = new Set(back.state!.tasks.map((t) => t.id))
    assert.ok(back.state!.artifacts.every((a) => tasks.has(a.taskId)))
    assert.ok(tasks.has(back.state!.focusTaskId!))
    // 进行中的陪跑：轮次中断、不用于学习；写的内容在这件事的草稿里，原来的草稿留作另一份
    const rounds = projectRounds(back.coach).rounds
    const r2 = rounds.find((r) => r.id === 'r2')!
    assert.equal(r2.status, 'interrupted')
    assert.equal(eligibility(r2, { scope: 'local' }).trainable, false)
    assert.equal(back.round.session, null)
    assert.equal(back.round.drafts.t4.text, '项目一写到一半')
    assert.equal(back.round.drafts.t4.lastRound, 'r2')
    // 未完成的配对：取消，原因 restored；分配原样（没分配的不会再抽）
    const [waiting, done] = back.research!.pairs
    assert.deepEqual([waiting.A.state, waiting.B.state], ['cancelled', 'cancelled'])
    assert.equal(waiting.A.reason, 'restored')
    assert.equal(waiting.assignment, undefined)
    let draws = 0
    assert.equal(P.advance(waiting, NOW + 120_000, true, () => (draws++, 0.1)), false)
    assert.equal(draws, 0)
    // 这份副本里没有进行中的实验了：以后可以在这里重新报名一对新的（新的一对，新的分配）
    assert.equal(S.enrollPair(structuredClone(back.research!), 'x', true, NOW, false), 'ok')
    // 做完的配对按事件重新计分（文件里的结果不作数），分配不变
    assert.deepEqual(done.assignment, src.research!.pairs[1].assignment)
    assert.deepEqual(done.A.result, P.score(done.A, P.DEMO_DURATION))
    // 十六天计划：停止，分组不变，余下取消，练习模型清空
    const t = back.research!.trial!
    assert.equal(t.stopped, true)
    assert.equal(t.restored, true)
    assert.deepEqual(t.assignment, src.research!.trial!.assignment)
    assert.equal(R.current(t), undefined)
    assert.equal(t.slots.filter((s) => s.state === 'closed').length, 2)
    // 不重复学习：恢复后的模型和原来的事件重建出来的一样（中断的轮次本来就不用）
    const m1 = rebuild(projectRounds(src.coach).rounds, { scope: 'local' })
    const m2 = rebuild(rounds, { scope: 'local' })
    assert.ok(observationsOf(rounds, { scope: 'local' }).length >= 1)
    assert.deepEqual(m2, m1)
  })

  test('伪造的结果不作数：文件里把没动笔写成“求助前动笔”，恢复后按事件重新算', () => {
    const d = sampleData()
    const forged = structuredClone(d.research!.pairs[1])
    forged.B.events = forged.B.events.filter((e) => e.kind !== 'candidate')
    forged.B.result = { any: 1, independent: 1, reason: 'before_help' }
    d.research!.pairs[1] = forged
    const back = F.unpack(fileOf([profile('甲', d)]), NOW).profiles[0].data
    assert.deepEqual(back.research!.pairs[1].B.result, { any: 0, independent: 0, reason: 'no_edit' })
  })

  test('BACKOUT：模拟切换后校验失败，退回旧索引并复核原档摘要和待发队列', () => {
    const kv = fresh()
    const mine = seedLocal(kv, '阿青', sampleData())
    const other = seedLocal(kv, '小林', sampleData())
    const dirBefore = kv.getItem(DIRECTORY_KEY)
    const before = A.originalState(kv, mine.id)
    const otherBefore = A.originalState(kv, other.id)
    const snap = kv.snapshot()
    assert.ok(before.queue.length > 0) // 有待发（本机）的行为记录
    assert.throws(
      () => A.overwriteCurrent(kv, mine.id, F.unpack(fileOf([profile('备份里的')], 'bk-back0001'), NOW), { now: new Date(NOW), verify: () => false }),
      /切换后核对没通过，已经退回原来的档案.*原来的档案和待发记录都核对过，没有变化/,
    )
    assert.equal(kv.getItem(DIRECTORY_KEY), dirBefore)
    assert.deepEqual(A.originalState(kv, mine.id), before)
    assert.deepEqual(A.originalState(kv, other.id), otherBefore)
    assert.equal(kv.snapshot(), snap)
    assert.deepEqual(A.readRestores(kv), { v: 1, imports: [], retired: [] })
  })

  test('BACKOUT：新档失败不覆盖其他档案；原设备进行中的实验仍由原设备负责', () => {
    const kv = fresh()
    const a = seedLocal(kv, '阿青', sampleData())
    const b = seedLocal(kv, '小林', sampleData())
    const snap = kv.snapshot()
    kv.limit = kv.snapshot().length + 500
    assert.throws(() => A.restoreAsNew(kv, F.unpack(fileOf([profile('阿青'), profile('小林')], 'bk-back0002'), NOW), { now: new Date(NOW) }), /存储空间不足/)
    kv.limit = Infinity
    assert.equal(kv.snapshot(), snap)
    // 原设备：恢复只读文件，原来那份的实验照旧（还在等的那一对到点仍会开始并抽签一次）
    const deviceA = fresh()
    const origin = seedLocal(deviceA, '阿青', sampleData())
    const raw = F.packFile([{ name: '阿青', source: { scope: 'local', id: origin.id }, data: A.collect(deviceA, localKeyBase(origin.id)) }], new Date(NOW), 'bk-move0001')
    const deviceB = fresh()
    A.restoreAsNew(deviceB, F.unpack(JSON.stringify(raw), NOW), { now: new Date(NOW) })
    const originResearch = S.readResearch(deviceA, `${localKeyBase(origin.id)}-research`)
    const pair = P.activePair(originResearch.pairs)!
    let draws = 0
    assert.equal(P.advance(pair, NOW + 60_000, true, () => (draws++, 0.3)), true)
    assert.equal(draws, 1)
    assert.equal(pair.A.state, 'active')
    assert.ok(!R.current(originResearch.trial) || R.current(originResearch.trial)!.state === 'waiting')
    void a
    void b
  })

  test('明确覆盖：旧数据留在旧编号下作为能核对的旧副本，可以退回；退回后再删旧副本只删那个编号的键', () => {
    const kv = fresh()
    const mine = seedLocal(kv, '阿青', sampleData())
    const before = A.originalState(kv, mine.id)
    const r = A.overwriteCurrent(kv, mine.id, F.unpack(fileOf([profile('别的名字')], 'bk-over0001'), NOW), { now: new Date(NOW) })
    // 目录里只剩新编号、名字还是当前档案的；旧编号的数据原封不动
    assert.deepEqual(readDirectory(kv).people.map((p) => [p.id, p.name]), [[r.id, '阿青']])
    assert.deepEqual(A.originalState(kv, mine.id), before)
    assert.deepEqual(A.retiredFor(kv, r.id).map((x) => x.id), [mine.id])
    // 退回
    const back = A.undoOverwrite(kv, mine.id, new Date(NOW + 1000))
    assert.equal(back, mine.id)
    assert.deepEqual(readDirectory(kv).people.map((p) => p.id), [mine.id])
    assert.deepEqual(A.originalState(kv, mine.id), before)
    assert.deepEqual(A.retiredFor(kv, mine.id).map((x) => x.id), [r.id])
    // 删掉覆盖后的那份旧副本：只删它的键
    const n = A.dropRetired(kv, r.id)
    assert.ok(n > 0)
    assert.deepEqual(A.originalState(kv, mine.id), before)
    assert.ok(![...kv.map.keys()].some((k) => k.startsWith(localKeyBase(r.id))))
    // 不是旧副本的（正在用的档案）不会被当成旧副本删
    const snap = kv.snapshot()
    assert.equal(A.dropRetired(kv, mine.id), 0)
    assert.equal(kv.snapshot(), snap)
  })

  test('导入批次：记下来源档案、原编号和新编号；同一份备份重导不翻倍（目标档案还在就拒绝，并说明在哪个档案）', () => {
    const kv = fresh()
    const text = fileOf([profile('阿青', sampleData(), { scope: 'local', id: 'p-origin-7' })], 'bk-dup00001')
    const [id] = A.restoreAsNew(kv, F.unpack(text, NOW), { now: new Date(NOW) })
    const log = A.readRestores(kv)
    assert.equal(log.imports.length, 1)
    assert.deepEqual(log.imports[0].profiles, [{ from: 'p-origin-7', scope: 'local', to: id, name: '阿青' }])
    assert.equal(log.imports[0].file, 'bk-dup00001')
    const snap = kv.snapshot()
    assert.throws(() => A.restoreAsNew(kv, F.unpack(text, NOW), { now: new Date(NOW) }), (e: unknown) => e instanceof A.DuplicateRestore && e.ids[0] === id)
    assert.equal(kv.snapshot(), snap)
    assert.equal(readDirectory(kv).people.length, 1)
  })

  test('恢复出来的档案打开后：陪跑记录并进页面自己的一段，读得出全部事件；设置、群体包、研究、提醒都在各自的键', () => {
    const kv = fresh()
    const [id] = A.restoreAsNew(kv, F.unpack(fileOf(), NOW), { now: new Date(NOW) })
    const base = localKeyBase(id)
    const log = new CoachLog(kv, `${base}-coach`, 'pNew')
    assert.equal(log.all().length, 6)
    assert.equal(log.compact(), 1)
    assert.equal(log.all().length, 6)
    assert.equal(readSettings(kv, `${base}-coach-settings`).policy, 'ext')
    assert.ok(kv.getItem(`${base}-cohort`))
    assert.equal(kv.getItem(`${base}-cohort-donor`), uuid(9))
    assert.equal(S.readResearch(kv, `${base}-research`).pairs.length, 2)
    assert.ok(readLedger(kv.getItem(`${base}-plan-remind`)).booked.t1)
    assert.equal(kv.getItem(`${base}-onboarded`), '1')
  })
})

describe('L11 恢复中断保护', () => {
  test('原行为（V2）：复制中的实验不能在两处继续；恢复后未完成的实验标退出，进行中的轮次不训练', () => {
    const back = F.unpack(fileOf(), NOW).profiles[0].data
    assert.equal(P.activePair(back.research!.pairs), undefined)
    assert.equal(R.current(back.research!.trial), undefined)
    const open = projectRounds(back.coach).rounds.filter((r) => r.status === 'open')
    assert.equal(open.length, 0)
  })

  test('跨设备恢复后不重复抽签：分配原样带过去，取消的那一对到点也不会抽；十六天计划不能再开始练习', () => {
    const back = F.unpack(fileOf(), NOW).profiles[0].data
    const t = back.research!.trial!
    assert.equal(R.canStart(t, T0 + 2 * R.DAY, 5), 'none')
    let draws = 0
    for (const p of back.research!.pairs) P.advance(p, NOW + 10 * 86_400_000, true, () => (draws++, 0.5))
    R.tick(t, T0 + 2 * R.DAY, true, () => (draws++, 0.5))
    assert.equal(draws, 0)
  })

  test('跨设备恢复后不重复学习：同一份备份不能恢复两次；同一个档案里事件按编号去重，重放不会多一条样本', () => {
    const kv = fresh()
    const text = fileOf()
    const [id] = A.restoreAsNew(kv, F.unpack(text, NOW), { now: new Date(NOW) })
    assert.throws(() => A.restoreAsNew(kv, F.unpack(text, NOW), { now: new Date(NOW) }), A.DuplicateRestore)
    const log = new CoachLog(kv, `${localKeyBase(id)}-coach`, 'pNew')
    const n1 = observationsOf(projectRounds(log.all()).rounds, { scope: 'local' }).length
    log.append(F.unpack(text, NOW + 5000).profiles[0].data.coach.slice(0, 5)) // 同样的事件再写一遍
    const n2 = observationsOf(projectRounds(log.all()).rounds, { scope: 'local' }).length
    assert.equal(n2, n1)
  })

  test('发送许可不继承：同步到账号的许可不进文件；恢复成本机档案，本机档案不能调用模型；“关掉 AI 建议”这类收紧照旧', () => {
    const back = F.unpack(fileOf(), NOW).profiles[0].data
    assert.equal(back.settings.syncFrom, undefined)
    assert.equal(back.settings.includeEarlier, undefined)
    assert.equal(back.settings.aiOff, true)
    assert.equal(aiUsable({ scope: 'local', status: { ready: true, conn: { id: 'c1' } } as never, off: false }), false)
  })

  test('约定提醒不重复：恢复时已经到点的约定记成提醒过，不再提醒；将来的约定到点提醒一次', () => {
    const back = F.unpack(fileOf(), NOW).profiles[0].data
    const ledger = back.remind!
    const t2 = back.state!.tasks.find((t) => t.id === 't2')!
    assert.ok(revisionOf(t2) in ledger.told)
    assert.deepEqual(dueToTell(back.state!.tasks, ledger, NOW + 60_000), [])
    const later = NOW + 3 * 3600_000 + 1000
    assert.deepEqual(dueToTell(back.state!.tasks, ledger, later).map((t) => t.id), ['t1'])
    // 关掉了到点提醒的，恢复后仍是关的（收紧照旧）
    const d = sampleData()
    d.remind!.off = true
    assert.equal(F.unpack(fileOf([profile('甲', d)]), NOW).profiles[0].data.remind!.off, true)
  })

  test('锁定的策略在这个版本里找不到：保留事件和已有结果，停止自动干预（K06 的回退在恢复里照样成立）', () => {
    const d = sampleData()
    d.research!.pairs = []
    d.research!.trial!.lock = { policy: 'contextual.99', model: 'logit.1' }
    for (const s of d.research!.trial!.slots.slice(2)) s.state = 'missed'
    const back = F.unpack(fileOf([profile('甲', d)]), NOW).profiles[0]
    assert.equal(back.notes.trialHeld, true)
    assert.equal(back.data.research!.trial!.stopped, true)
    assert.equal(back.data.research!.trial!.slots.filter((s) => s.state === 'closed').length, 2)
  })
})

describe('L04、L05 在备份恢复下不被破坏', () => {
  test('L04：两份同名来源、两个账号轮流恢复，不按名字合并；账号的键、其他档案的键都不动', () => {
    const kv = fresh()
    kv.setItem('nextstep-u7-v1', JSON.stringify(sampleState()))
    kv.setItem('nextstep-u7-v1-coach-settings', JSON.stringify({ syncFrom: iso(T0) }))
    const accountSnap = [...kv.map].filter(([k]) => k.startsWith('nextstep-u7')).toString()
    const a = F.unpack(fileOf([profile('同名', sampleData(), { scope: 'local', id: 'p-a' })], 'bk-l04a0001'), NOW)
    const b = F.unpack(fileOf([profile('同名', sampleData(), { scope: 'account', id: 'u9' })], 'bk-l04b0001'), NOW)
    const [ia] = A.restoreAsNew(kv, a, { now: new Date(NOW) })
    const [ib] = A.restoreAsNew(kv, b, { now: new Date(NOW) })
    assert.notEqual(ia, ib)
    assert.deepEqual(readDirectory(kv).people.map((p) => p.name), ['同名', '同名 2'])
    assert.equal([...kv.map].filter(([k]) => k.startsWith('nextstep-u7')).toString(), accountSnap)
  })

  test('L05：恢复不连服务器、不上传；恢复出的本机档案没有同步许可', async () => {
    const kv = fresh()
    let calls = 0
    const old = globalThis.fetch
    globalThis.fetch = (async () => {
      calls++
      throw new Error('不应该联网')
    }) as typeof fetch
    try {
      const [id] = A.restoreAsNew(kv, F.unpack(fileOf(), NOW), { now: new Date(NOW) })
      assert.equal(readSettings(kv, `${localKeyBase(id)}-coach-settings`).syncFrom, undefined)
    } finally {
      globalThis.fetch = old
    }
    assert.equal(calls, 0)
  })
})

/* ======================================================================== */

const { inlineHtml, escapeScript } = await import('../src/build/singleFile.ts')
const { fileMoved, FILE_PATH_KEY } = await import('../src/lib/runtime.ts')
const { serviceWorkerSource, versionOf, CACHE_PREFIX } = await import('../src/pwa/swSource.ts')
const { offlineSupport } = await import('../src/pwa/register.ts')
const { existsSync, readdirSync } = await import('node:fs')
const vm = await import('node:vm')

describe('L08 本机打开与单文件打包', () => {
  const html = `<!doctype html><html><head>
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <!-- 安装到桌面和离线副本（P7，L12）。单文件版本打包时去掉这两行（vite.config.ts） -->
    <link rel="manifest" href="./manifest.webmanifest" />
    <link rel="apple-touch-icon" href="./icon-192.png" />
    <script type="module" crossorigin src="./assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/ui-def.js">
    <link rel="stylesheet" crossorigin href="./assets/index-xyz.css">
  </head><body><div id="root"></div></body></html>`

  test('原行为（V2）：单文件打包把脚本和样式内联、图标换成 data: 地址，去掉只有本机服务才用得上的清单和桌面图标', () => {
    const out = inlineHtml(html, { 'assets/index-abc.js': 'console.log("a</script>b")', 'assets/ui-def.js': '', 'assets/index-xyz.css': 'body{color:red}' }, '<svg/>')
    assert.ok(out.includes('<script type="module">'))
    assert.ok(out.includes('<style>\nbody{color:red}\n</style>'))
    assert.ok(out.includes('href="data:image/svg+xml;base64,'))
    assert.ok(!out.includes('manifest'))
    assert.ok(!out.includes('apple-touch-icon'))
    assert.ok(!out.includes('modulepreload'))
    assert.ok(!/(src|href)="\.?\/?assets\//.test(out))
    // 脚本里的 </script 换成等价写法，不会提前结束标签
    assert.equal((out.match(/<\/script>/g) ?? []).length, 1)
    assert.equal(escapeScript('"</SCRIPT>"'), '"<\\/SCRIPT>"')
  })

  test('Vite 的占位符（__VITE_PRELOAD__）没替换就让构建失败：否则打开后按需加载的页面报错（调试案例 26）', () => {
    const assets = { 'assets/index-abc.js': 'const p = __VITE_PRELOAD__', 'assets/ui-def.js': '', 'assets/index-xyz.css': '' }
    assert.throws(() => inlineHtml(html, assets, '<svg/>'), /没替换的占位符 __VITE_PRELOAD__/)
  })

  test('还有没内联的外部文件就让构建失败，不交一个打不开的文件', () => {
    assert.throws(() => inlineHtml(html, { 'assets/index-abc.js': '' }, '<svg/>'), /找不到/)
    assert.throws(() => inlineHtml(html.replace('</head>', '<img src="./assets/x.png"></head>'), { 'assets/index-abc.js': '', 'assets/ui-def.js': '', 'assets/index-xyz.css': '' }, '<svg/>'), /外部引用/)
  })

  test('换文件位置前提供备份提示：第一次打开、同一位置不提示；换了位置返回原来的位置，再打开就记新位置', () => {
    const kv = fresh()
    assert.equal(fileMoved(kv, '/D:/apps/NextStep.html'), null)
    assert.equal(fileMoved(kv, '/D:/apps/NextStep.html'), null)
    assert.equal(fileMoved(kv, '/E:/备份/NextStep.html'), '/D:/apps/NextStep.html')
    assert.equal(kv.getItem(FILE_PATH_KEY), '/E:/备份/NextStep.html')
    assert.equal(fileMoved(kv, '/E:/备份/NextStep.html'), null)
  })

  test('保留无需注册的本地使用方式：单文件启动不问服务器，只给本机档案入口，写明换位置前先备份', () => {
    const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
    assert.match(main, /const me = local \|\| serverless\(\) \? null : await fetchMe\(\)/)
    const login = readFileSync(new URL('../src/pages/LoginPage.tsx', import.meta.url), 'utf8')
    assert.match(login, /if \(serverless\) return <ServerlessEntry/)
    assert.match(login, /移动、改名这个文件，或者换浏览器之前，先到“档案与数据 → 备份与恢复”存一份备份/)
  })

  const single = new URL('../dist-single/NextStep.html', import.meta.url)
  test('构建出来的单文件（npm run build:single）不引用任何外部文件、不带离线清单，按需加载的页面也在里面', { skip: !existsSync(single) && '还没有 npm run build:single' }, () => {
    const out = readFileSync(single, 'utf8')
    assert.ok(!/(src|href)="\.?\/?assets\//.test(out))
    assert.ok(!out.includes('rel="manifest"'))
    assert.equal((out.match(/<script type="module">/g) ?? []).length, 1)
    for (const text of ['备份与恢复', '研究与实验', '在这台设备上直接用']) assert.ok(out.includes(text), text)
    assert.ok(!/__VITE_[A-Z_]+__/.test(out))
  })
})

/** 在模拟的 Service Worker 环境里跑生成的 sw.js：network 是模拟的服务器（抛错表示断网） */
function swEnv(code: string, network: { handler: (url: string) => Response | Promise<Response> }) {
  const stores = new Map<string, Map<string, Response>>()
  const fetchMock = async (req: { url: string } | string) => network.handler(typeof req === 'string' ? req : req.url)
  const cacheOf = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const m = stores.get(name)!
    return {
      addAll: async (files: string[]) => {
        for (const f of files) {
          const r = await fetchMock(`https://app.test${f}`)
          if (!r.ok) throw new Error(`addAll ${f} ${r.status}`)
          m.set(f, r)
        }
      },
      put: async (k: string, r: Response) => void m.set(k, r),
      match: async (k: string) => m.get(k)?.clone(),
    }
  }
  const caches = { open: async (n: string) => cacheOf(n), keys: async () => [...stores.keys()], delete: async (n: string) => stores.delete(n) }
  const listeners: Record<string, (e: unknown) => void> = {}
  let claimed = 0
  const self = { addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f), skipWaiting: () => {}, clients: { claim: async () => void claimed++ }, location: new URL('https://app.test/sw.js') }
  vm.runInNewContext(code, { self, caches, fetch: fetchMock, URL, Response, console })
  const run = async (type: string, extra: object = {}) => {
    let wait: Promise<unknown> | undefined
    let respond: Promise<Response> | undefined
    listeners[type]({ ...extra, waitUntil: (p: Promise<unknown>) => (wait = p), respondWith: (p: Promise<Response>) => (respond = p) })
    await wait
    return respond
  }
  return { stores, run, claimed: () => claimed, req: (path: string, o: { mode?: string; method?: string } = {}) => run('fetch', { request: { url: `https://app.test${path}`, method: o.method ?? 'GET', mode: o.mode ?? 'cors' } }) }
}

describe('L12 安装与离线启动', () => {
  const FILES = ['/', '/assets/index-a1.js', '/assets/index-b2.css', '/favicon.svg', '/manifest.webmanifest', '/icon-192.png']
  const page = (v: string) => new Response(`<html>${v}</html>`, { status: 200, headers: { 'content-type': 'text/html' } })
  const online = (v = 'v1') => (url: string) => (new URL(url).pathname === '/' ? page(v) : new Response(`file ${new URL(url).pathname} ${v}`, { status: 200 }))
  const offline = () => {
    throw new TypeError('Failed to fetch')
  }

  test('原行为（V2）：通过服务访问时缓存离线副本，能连上就用新的、连不上用上次的；接口（/api）从不缓存', async () => {
    const net = { handler: online('v1') as (u: string) => Response }
    const sw = swEnv(serviceWorkerSource(FILES, 'aaaa1111'), net)
    await sw.run('install')
    const store = sw.stores.get(`${CACHE_PREFIX}aaaa1111`)!
    assert.deepEqual([...store.keys()].sort(), [...FILES].sort())
    await sw.run('activate')
    assert.equal(sw.claimed(), 1)
    // 在线：拿新的，顺手更新缓存
    net.handler = online('v2')
    assert.equal(await (await sw.req('/', { mode: 'navigate' }))!.text(), '<html>v2</html>')
    // 断网：用上次的页面；页面里的地址（/data 之类）也是同一个页面
    net.handler = offline
    assert.equal(await (await sw.req('/', { mode: 'navigate' }))!.text(), '<html>v2</html>')
    assert.equal(await (await sw.req('/data?x=1', { mode: 'navigate' }))!.text(), '<html>v2</html>')
    assert.equal(await (await sw.req('/assets/index-a1.js'))!.text(), 'file /assets/index-a1.js v1')
    // 接口、写操作、别的网站、sw.js 自己：不接管
    for (const [path, o] of [['/api/auth/me', {}], ['/api/coach-ai', { method: 'POST' }], ['/api', {}], ['/sw.js', {}]] as const) assert.equal(await sw.req(path, o), undefined, path)
    assert.equal(await sw.run('fetch', { request: { url: 'https://other.test/x.js', method: 'GET', mode: 'cors' } }), undefined)
    assert.equal(await sw.req('/', { method: 'POST', mode: 'navigate' }), undefined)
  })

  test('访问过一次后断网重开：服务器出错（反向代理回 502）也用缓存的页面；没缓存过的文件照实失败，不编内容', async () => {
    const net = { handler: online('v1') as (u: string) => Response }
    const sw = swEnv(serviceWorkerSource(FILES, 'bbbb2222'), net)
    await sw.run('install')
    net.handler = () => new Response('Bad Gateway', { status: 502 })
    assert.equal(await (await sw.req('/', { mode: 'navigate' }))!.text(), '<html>v1</html>')
    net.handler = offline
    const miss = await sw.req('/not-cached.png')
    assert.equal(miss!.type, 'error')
  })

  test('新版本生效时删掉旧版本的缓存；带哈希的脚本先用缓存（内容不会变）', async () => {
    const net = { handler: online('v1') as (u: string) => Response }
    const old = swEnv(serviceWorkerSource(FILES, 'old00000'), net)
    await old.run('install')
    const next = swEnv(serviceWorkerSource([...FILES, '/assets/index-c3.js'], 'new00000'), net)
    // 两个版本共用同一份缓存存储（同一个浏览器）
    for (const [k, v] of old.stores) next.stores.set(k, v)
    await next.run('install')
    await next.run('activate')
    assert.deepEqual([...next.stores.keys()], [`${CACHE_PREFIX}new00000`])
    let calls = 0
    net.handler = (u) => (calls++, online('v9')(u))
    assert.equal(await (await next.req('/assets/index-a1.js'))!.text(), 'file /assets/index-a1.js v1')
    assert.equal(calls, 0)
  })

  test('版本号随文件清单和页面内容变；同样的输入同样的版本', () => {
    assert.equal(versionOf(['a', 'b']), versionOf(['a', 'b']))
    assert.notEqual(versionOf(['a', 'b']), versionOf(['a', 'c']))
    assert.match(versionOf(['x']), /^[0-9a-f]{8}$/)
  })

  test('可以安装：清单有名字、起始地址、独立窗口和 192/512 的 PNG 图标；页面引用了清单', () => {
    const m = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'))
    assert.equal(m.start_url, '/')
    assert.equal(m.display, 'standalone')
    assert.ok(m.name && m.short_name)
    for (const icon of m.icons) {
      const buf = readFileSync(new URL(`../public${icon.src}`, import.meta.url))
      assert.equal(buf.subarray(1, 4).toString('ascii'), 'PNG')
      const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)]
      assert.equal(`${w}x${h}`, icon.sizes)
    }
    assert.ok(m.icons.some((i: { purpose?: string }) => i.purpose === 'maskable'))
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest" \/>/)
  })

  test('开发环境、直接打开的文件不注册离线副本（只在正式构建、通过网址打开时）', () => {
    assert.equal(offlineSupport(), 'dev')
    const reg = readFileSync(new URL('../src/pwa/register.ts', import.meta.url), 'utf8')
    assert.match(reg, /if \(offlineSupport\(\) !== 'ok'\) return/)
  })

  const built = new URL('../dist/sw.js', import.meta.url)
  test('构建出来的 sw.js 列出了这次构建的全部文件（npm run build）', { skip: !existsSync(built) && '还没有 npm run build' }, () => {
    const code = readFileSync(built, 'utf8')
    const files = JSON.parse(code.match(/const FILES = (\[.*\])/)![1]) as string[]
    for (const f of readdirSync(new URL('../dist/assets/', import.meta.url))) assert.ok(files.includes(`/assets/${f}`), f)
    assert.ok(files.includes('/'))
    assert.ok(files.includes('/manifest.webmanifest'))
    assert.ok(!files.some((f) => f.startsWith('/api')))
  })

  test('模型调用仍需服务：断网时退回内置建议（P5 的 F05 测试覆盖），这里只确认离线副本不碰 /api/coach-ai', async () => {
    const sw = swEnv(serviceWorkerSource(FILES, 'cccc3333'), { handler: online() })
    await sw.run('install')
    assert.equal(await sw.req('/api/coach-ai', { method: 'POST' }), undefined)
    assert.equal(await sw.req('/api/coach-ai/status'), undefined)
  })
})
