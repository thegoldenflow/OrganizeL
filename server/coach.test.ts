/*
 * 整合 P1：陪跑事件同步到账号（server/coach.ts）。
 *
 *   npm run test:db
 *
 * 用本机 Docker 数据库里一个单独的库 nextstep_coach_test（每次开始时删掉重建），可以用环境变量
 * COACH_TEST_DATABASE_URL 换，名字里必须带 test。全部是虚构数据。
 *
 * 编号：L01 账号之间看不到对方的轮次；L02 演示账号不收；L03 管理命令不改归属；
 *       L05 默认不收、账号对不上拒收、按编号去重、正文进不来；L06 重试和两个窗口不多存；
 *       L07 旧版本页面整份存快照碰不到陪跑事件；L13 清空只删自己的。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import pg from 'pg'

const url = process.env.COACH_TEST_DATABASE_URL ?? 'postgres://postgres:nextstep-dev@localhost:5440/nextstep_coach_test'
if (!/test/.test(new URL(url).pathname)) throw new Error('测试只能连名字里带 test 的数据库：开始时会把它删掉重建')
process.env.DATABASE_URL = url

const logs: string[] = []
for (const level of ['log', 'warn', 'info'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
    if (process.env.AI_TEST_VERBOSE) orig(...args)
  }
}

const dbName = decodeURIComponent(new URL(url).pathname.slice(1))
{
  const adminUrl = new URL(url)
  adminUrl.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: adminUrl.toString() })
  await admin.connect()
  await admin.query(`drop database if exists ${admin.escapeIdentifier(dbName)} with (force)`)
  await admin.query(`create database ${admin.escapeIdentifier(dbName)}`)
  await admin.end()
}

const express = (await import('express')).default
const { pool } = await import('./db.ts')
const { prepareDatabase } = await import('./migrate.ts')
const { checkState, readState, writeState } = await import('./stateRepo.ts')
const { coachRouter } = await import('./coach.ts')
const { checkCoachEvent } = await import('./coachCheck.ts')
const { requireUser } = await import('./auth.ts')
const { createSession } = await import('./accounts.ts')

let api: string
let server: ReturnType<ReturnType<typeof express>['listen']>
const ids: Record<'alice' | 'bob' | 'guest', number> = { alice: 0, bob: 0, guest: 0 }
const cookies: Record<'alice' | 'bob' | 'guest', string> = { alice: '', bob: '', guest: '' }

async function call(method: string, path: string, cookie: string | null, body?: unknown) {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  return { status: r.status, json: text ? JSON.parse(text) : null }
}
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pool.query<T>(sql, params)).rows
const count = async (userId: number) => Number((await q<{ n: string }>('select count(*) as n from coach_events where user_id = $1', [userId]))[0].n)

const ev = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  round: 'r1',
  seq: 0,
  type: 'help_request',
  at: '2026-12-20T02:00:00.000Z',
  offsetMin: 480,
  tz: 'Asia/Shanghai',
  page: 'pA',
  mono: 12.5,
  source: 'app',
  data: { via: 'stuck' },
  ...extra,
})
const start = (round: string) =>
  ev(`${round}:start`, { round, type: 'round_start', data: { task: 't-cv', entry: 'self', planning: '个人项目', family: 'code', catSource: 'manual', catVersion: 'family.1', sync: true } })

before(async () => {
  await prepareDatabase()
  const ins = async (name: string) => (await q<{ id: string }>('insert into users (username) values ($1) returning id', [name]))[0].id
  ids.alice = Number(await ins('alice'))
  ids.bob = Number(await ins('bob'))
  // 演示账号由 prepareDatabase 建好（只有一个）
  ids.guest = Number((await q<{ id: string }>('select id from users where is_demo'))[0].id)
  cookies.alice = `ns_session=${await createSession(ids.alice)}`
  cookies.bob = `ns_session=${await createSession(ids.bob)}`
  cookies.guest = `ns_session=${await createSession(ids.guest, true)}`
  const app = express()
  app.use(express.json({ limit: '5mb' }))
  app.use('/api/coach', requireUser, coachRouter)
  // 和 server/index.ts 一样的快照接口：用来证明旧版本页面整份存快照碰不到陪跑事件
  app.put('/api/state', requireUser, async (req, res) => {
    const { baseRevision, state } = req.body ?? {}
    const problem = checkState(state)
    if (problem) {
      res.status(400).json({ error: problem })
      return
    }
    const r = await writeState(req.user!.id, state, baseRevision)
    if (!r.ok) {
      res.status(409).json(r.current)
      return
    }
    res.json({ revision: r.revision })
  })
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
})

after(async () => {
  server?.close()
  await pool.end()
})

describe('L05 默认不收，本人打开后才收', () => {
  test('没打开同步：POST 403，库里没有；打开后收下', async () => {
    assert.deepEqual((await call('GET', '/coach/prefs', cookies.alice)).json, { sync: false, allowed: true })
    const r = await call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items: [start('r1')] })
    assert.equal(r.status, 403)
    assert.equal(r.json.code, 'consent')
    assert.equal(await count(ids.alice), 0)
    assert.equal((await call('PUT', '/coach/prefs', cookies.alice, { sync: true })).status, 200)
    const ok = await call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items: [start('r1'), ev('r1:1', { seq: 1 })] })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.json.accepted, ['r1:start', 'r1:1'])
    assert.equal(await count(ids.alice), 2)
  })

  test('没登录 401；PUT /prefs 的值不对 400', async () => {
    assert.equal((await call('GET', '/coach/prefs', null)).status, 401)
    assert.equal((await call('PUT', '/coach/prefs', cookies.bob, { sync: 'yes' })).status, 400)
  })
})

describe('L05 EDGE 账号对不上拒收', () => {
  test('甲记下的事件（owner = 甲）在乙登录时发来：409，甲、乙的库里都没有多出来', async () => {
    await call('PUT', '/coach/prefs', cookies.bob, { sync: true })
    const before = [await count(ids.alice), await count(ids.bob)]
    const r = await call('POST', '/coach/events', cookies.bob, { owner: ids.alice, items: [start('r-alice-offline')] })
    assert.equal(r.status, 409)
    assert.equal(r.json.code, 'owner')
    assert.deepEqual([await count(ids.alice), await count(ids.bob)], before)
    // owner 不写也不行
    assert.equal((await call('POST', '/coach/events', cookies.bob, { items: [start('r-x')] })).status, 409)
  })
})

describe('L06 重试和两个窗口不多存', () => {
  test('同一批发两次（服务端存了但回复丢了）：第二次全是重复，行数不变', async () => {
    const items = [start('r2'), ev('r2:1', { round: 'r2', seq: 1 }), ev('r2:end', { round: 'r2', seq: 2, type: 'round_end', data: { status: 'left', why: 'switch' } })]
    const a = await call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items })
    const n = await count(ids.alice)
    const b = await call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items })
    assert.equal(a.json.accepted.length, 3)
    assert.deepEqual(b.json.accepted, [])
    assert.deepEqual(b.json.duplicate, ['r2:start', 'r2:1', 'r2:end'])
    assert.equal(await count(ids.alice), n)
  })

  test('两个窗口同时发同一轮的结束：只存一条；内容不一样的报告出来，以先存的为准', async () => {
    const endA = ev('r3:end', { round: 'r3', seq: 5, type: 'round_end', data: { status: 'interrupted', why: 'swept' } })
    const endB = { ...endA, page: 'pB', mono: 99 }
    const [a, b] = await Promise.all([
      call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items: [start('r3'), endA] }),
      call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items: [start('r3'), endB] }),
    ])
    assert.equal(a.json.accepted.length + b.json.accepted.length, 2)
    assert.equal((await q("select count(*)::int as n from coach_events where user_id = $1 and round_id = 'r3'", [ids.alice]))[0].n, 2)
    // 同一个编号、不同内容
    const other = await call('POST', '/coach/events', cookies.alice, { owner: ids.alice, items: [{ ...endA, data: { status: 'completed', why: 'complete' } }] })
    assert.deepEqual(other.json.differing, ['r3:end'])
    const [row] = await q<{ data: { status: string } }>("select data from coach_events where user_id = $1 and id = 'r3:end'", [ids.alice])
    assert.equal(row.data.status, 'interrupted')
  })
})

describe('L05 正文进不来，格式不对的单条拒收', () => {
  test('data 里带标题、草稿这类自由文字的拒收；不认识的类型、演示来源也拒收；其余照存', async () => {
    const r = await call('POST', '/coach/events', cookies.alice, {
      owner: ids.alice,
      items: [
        ev('bad-1', { data: { via: 'stuck', title: '改简历的项目经历' } }),
        ev('bad-2', { data: { reason: '我觉得这件事太难了，因为……' }, type: 'help_reason' }),
        ev('bad-3', { type: 'note_text' }),
        ev('bad-4', { source: 'demo' }),
        ev('good-1', { seq: 7 }),
      ],
    })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.rejected.map((x: { id: string }) => x.id),
      ['bad-1', 'bad-2', 'bad-3', 'bad-4'],
    )
    assert.deepEqual(r.json.accepted, ['good-1'])
    assert.equal(typeof checkCoachEvent(ev('x', { data: { task: 't-1', family: 'code', scope: 'history' }, type: 'category_fix' })), 'object')
  })
})

describe('P2 本轮面板的事件（暂停、换方式、结束本轮）', () => {
  test('存进账号再读回来，数字和真假原样；留话的文字、带文字的自拟第一步拒收', async () => {
    const r = await call('POST', '/coach/events', cookies.alice, {
      owner: ids.alice,
      items: [
        ev('p2r:start', { round: 'p2r', type: 'round_start', data: { task: 't-9', entry: 'quick', mode: 'direct', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: true, effort: 'hard' } }),
        ev('p2r:1', { round: 'p2r', seq: 1, type: 'pause', data: undefined }),
        ev('p2r:2', { round: 'p2r', seq: 2, type: 'mode_set', data: { mode: 'guide' } }),
        ev('p2r:3', { round: 'p2r', seq: 3, type: 'try_start', data: { minutes: 0.5, reason: 'tired' } }),
        ev('p2r:end', { round: 'p2r', seq: 4, type: 'round_end', data: { status: 'parked', why: 'park', activeMs: 61000, burden: 'many', note: true, queued: true } }),
        ev('p2bad:1', { round: 'p2bad', type: 'round_end', data: { status: 'ended', note: '下次先写结论' } }),
        ev('p2bad:2', { round: 'p2bad', seq: 1, type: 'self_step', data: { text: '我先打开文档' } }),
      ],
    })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.rejected.map((x: { id: string }) => x.id),
      ['p2bad:1', 'p2bad:2'],
    )
    const back = await call('GET', '/coach/events', cookies.alice)
    const end = back.json.items.find((e: { id: string }) => e.id === 'p2r:end')
    assert.deepEqual(end.data, { status: 'parked', why: 'park', activeMs: 61000, burden: 'many', note: true, queued: true })
    assert.equal(back.json.items.find((e: { id: string }) => e.id === 'p2r:3').data.minutes, 0.5)
  })
})

describe('P3 回顾里的更正（前五分钟动手了吗、撤回、提示量）', () => {
  test('更正追加存进去，原来的事件不动；取值不在白名单里的（包括十几个字的短句）拒收', async () => {
    const r = await call('POST', '/coach/events', cookies.alice, {
      owner: ids.alice,
      items: [
        ev('p2r:fix-1', { round: 'p2r', seq: 2000000, type: 'outcome_fix', data: { answer: 'unsure' } }),
        ev('p2r:undo-1', { round: 'p2r', seq: 2000000, type: 'fix_undo', data: undefined, corrects: 'p2r:fix-1' }),
        ev('p2r:learn-1', { round: 'p2r', seq: 2000000, type: 'learn_set', data: { use: false } }),
        ev('p2r:bf-1', { round: 'p2r', seq: 2000000, type: 'burden_fix', data: { burden: 'none' } }),
        ev('p3bad:1', { round: 'p3bad', seq: 2000000, type: 'outcome_fix', data: { answer: '我其实十分钟后才开始写' } }),
        ev('p3bad:2', { round: 'p3bad', seq: 2000000, type: 'learn_set', data: { use: 'no' } }),
      ],
    })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.rejected.map((x: { id: string }) => x.id),
      ['p3bad:1', 'p3bad:2'],
    )
    const back = await call('GET', '/coach/events', cookies.alice)
    const undo = back.json.items.find((e: { id: string }) => e.id === 'p2r:undo-1')
    assert.equal(undo.corrects, 'p2r:fix-1')
    // 原来的结束事件原样还在
    assert.equal(back.json.items.find((e: { id: string }) => e.id === 'p2r:end').data.status, 'parked')
  })
})

describe('P4 自适应陪跑的决策快照', () => {
  test('快照存进账号再读回来，三项预测的小数一位不差；理由只收代码', async () => {
    const data = { arm: 8, best: 3, cap: 5, n: 7, nNext: 4, nBurden: 2, reason: 'explore', period: 'evening', effort: 'unknown', pStart: 0.6180339887498949, pNext: 0.41421356237309503, pBurden: 0.123456789012345, unc: 0.0123, eps: 0.15, draw: 0.0731, explored: true, policy: 'contextual.2', model: 'logit.1', version: 'coach.2' }
    const r = await call('POST', '/coach/events', cookies.alice, {
      owner: ids.alice,
      items: [
        ev('p4r:start', { round: 'p4r', type: 'round_start', data: { task: 't-p4', entry: 'quick', mode: 'auto', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: true } }),
        ev('p4r:decision', { round: 'p4r', seq: 1, type: 'decision', data }),
        ev('p4r:planned', { round: 'p4r', seq: 2, type: 'hint_planned', data: { kind: 'guide', ms: 45000 } }),
        ev('p4bad:decision', { round: 'p4bad', seq: 1, type: 'decision', data: { ...data, reason: '你最近写得很顺，所以少提示' } }),
      ],
    })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.rejected.map((x: { id: string }) => x.id),
      ['p4bad:decision'],
    )
    const back = await call('GET', '/coach/events', cookies.alice)
    assert.deepEqual(back.json.items.find((e: { id: string }) => e.id === 'p4r:decision').data, data)
  })
})

describe('P6 决策快照里的群体参考和复核', () => {
  test('群体权重、专家占比、群体包指纹、理由前缀和复核字段存进账号再读回来，小数一位不差；文字、坏指纹、负数拒收', async () => {
    const data = {
      arm: 1, best: 1, cap: 5, n: 2, nNext: 1, nBurden: 0, reason: 'pool_experts', period: 'morning', effort: 'normal', pStart: 0.7123456789012345, pNext: 0.5, pBurden: 0.25,
      unc: 0.01, eps: 0, explored: false, policy: 'contextual.8', model: 'logit.1', version: 'coach.2', prefix: 'pool_wait', poolWait: 4, pooled: true,
      poolW: 0.5555555555555556, poolWN: 0.4166666666666667, poolWB: 0, people: 42, exp1: 0.6180339887498949, exp3: 0.2, pkg: 'c2-0a1b2c3d',
      chFrom: 3, chTo: 4, chAge: 2, chW: 0.74375, chCand: 4, chNeed: 2, chGotW: 1, chGotN: 1,
    }
    const r = await call('POST', '/coach/events', cookies.alice, {
      owner: ids.alice,
      items: [
        ev('p6r:start', { round: 'p6r', type: 'round_start', data: { task: 't-p6', entry: 'round', mode: 'auto', family: 'writing', catSource: 'rule', catVersion: 'family.1', sync: true } }),
        ev('p6r:decision', { round: 'p6r', seq: 1, type: 'decision', data }),
        ev('p6bad1:decision', { round: 'p6bad1', seq: 1, type: 'decision', data: { ...data, prefix: '群体不准，先听你自己的' } }),
        ev('p6bad2:decision', { round: 'p6bad2', seq: 1, type: 'decision', data: { ...data, pkg: '某某研究组的包' } }),
        ev('p6bad3:decision', { round: 'p6bad3', seq: 1, type: 'decision', data: { ...data, chTo: -1 } }),
        ev('p6bad4:decision', { round: 'p6bad4', seq: 1, type: 'decision', data: { ...data, exp10: 0.1 } }),
      ],
    })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.rejected.map((x: { id: string }) => x.id),
      ['p6bad1:decision', 'p6bad2:decision', 'p6bad3:decision', 'p6bad4:decision'],
    )
    const back = await call('GET', '/coach/events', cookies.alice)
    assert.deepEqual(back.json.items.find((e: { id: string }) => e.id === 'p6r:decision').data, data)
  })
})

describe('L02 演示账号不收', () => {
  test('演示账号不能打开同步，POST 也拒收，GET 是空的', async () => {
    assert.deepEqual((await call('GET', '/coach/prefs', cookies.guest)).json, { sync: false, allowed: false })
    assert.equal((await call('PUT', '/coach/prefs', cookies.guest, { sync: true })).status, 403)
    assert.equal((await call('POST', '/coach/events', cookies.guest, { owner: ids.guest, items: [start('r-demo')] })).status, 403)
    assert.deepEqual((await call('GET', '/coach/events', cookies.guest)).json, { items: [] })
    assert.equal(await count(ids.guest), 0)
  })
})

describe('L01 账号之间看不到对方的轮次', () => {
  test('GET 只返回自己的；乙用同样的轮次编号也是另一份', async () => {
    await call('POST', '/coach/events', cookies.bob, { owner: ids.bob, items: [start('r1')] })
    const a = (await call('GET', '/coach/events', cookies.alice)).json.items as { id: string; round: string; data?: Record<string, unknown> }[]
    const b = (await call('GET', '/coach/events', cookies.bob)).json.items as { id: string }[]
    assert.ok(a.length > 0)
    assert.deepEqual(
      b.map((e) => e.id),
      ['r1:start'],
    )
    assert.equal(await count(ids.alice), a.length)
    // 读回来的格式和前端写的一样（data 原样，mono 是数字）
    const s = a.find((e) => e.id === 'r1:start')!
    assert.equal(s.round, 'r1')
    assert.equal(s.data?.family, 'code')
  })
})

describe('L07 旧版本页面整份存快照碰不到陪跑事件（迁移试跑）', () => {
  test('新版本存快照、旧版本页面（版本 5、没有新字段）再整份存：陪跑事件一条不少', async () => {
    const n = await count(ids.alice)
    const v8 = {
      version: 8,
      scenario: 'normal',
      energy: 'normal',
      direction: { title: '做个人网站', horizon: '一个月' },
      adjustCondition: '',
      stages: [{ id: 's1', title: '开始', outcome: '上线首页', status: 'current' }],
      focusTaskId: 't-cv',
      tasks: [{ id: 't-cv', title: '做个人网站', category: '个人项目', bucket: 'plan', stageId: 's1', order: 1, status: 'todo', createdAt: '2026-12-01T01:00:00.000Z', startedAt: '2026-12-20T02:00:00.000Z' }],
      artifacts: [],
      events: [],
      outcomes: [],
      wins: [],
      messages: [],
      resume: null,
      justCompleted: null,
    }
    const w1 = await call('PUT', '/state', cookies.alice, { baseRevision: null, state: v8 })
    assert.equal(w1.status, 200)
    const { wins: _w, ...rest } = v8
    const old = { ...rest, version: 5, tasks: rest.tasks.map(({ startedAt: _s, ...t }) => t) }
    const w2 = await call('PUT', '/state', cookies.alice, { baseRevision: w1.json.revision, state: old })
    assert.equal(w2.status, 200)
    assert.equal(await count(ids.alice), n)
    assert.equal((await readState(ids.alice))!.state.tasks.length, 1)
  })
})

describe('L03 管理命令不改任务和陪跑记录的归属', () => {
  test('改用户名、重设密码之后：还是同一个账号编号，快照和陪跑事件都在原账号下', async () => {
    const before = { events: await count(ids.alice), state: (await readState(ids.alice))!.revision }
    const env = { ...process.env, DATABASE_URL: url }
    const r1 = spawnSync(process.execPath, ['server/admin.ts', 'rename', 'alice', 'alice-renamed'], { env, encoding: 'utf8' })
    assert.equal(r1.status, 0, r1.stderr)
    const r2 = spawnSync(process.execPath, ['server/admin.ts', 'set-password', 'alice-renamed'], { env, encoding: 'utf8', input: 'a-test-password-only\n' })
    assert.equal(r2.status, 0, r2.stderr)
    const [u] = await q<{ id: string; username: string }>('select id, username from users where id = $1', [ids.alice])
    assert.equal(u.username, 'alice-renamed')
    assert.equal(await count(ids.alice), before.events)
    assert.equal((await readState(ids.alice))!.revision, before.state)
    assert.equal((await q("select count(*)::int as n from coach_events e join users u on u.id = e.user_id where u.username = 'alice-renamed'"))[0].n, before.events)
    // 原版行为：重设密码会让之前的登录全部失效。重新登录（新的登录状态）后，看到的还是原来那个账号的设置和记录
    assert.equal((await call('GET', '/coach/prefs', cookies.alice)).status, 401)
    cookies.alice = `ns_session=${await createSession(ids.alice)}`
    assert.equal((await call('GET', '/coach/prefs', cookies.alice)).json.sync, true)
    assert.equal((await call('GET', '/coach/events', cookies.alice)).json.items.length, before.events)
  })
})

describe('L13 清空只删自己的', () => {
  test('owner 不对拒绝；对了只删这个账号的陪跑事件，别的账号、快照、行为记录不动', async () => {
    const bobBefore = await count(ids.bob)
    assert.equal((await call('DELETE', '/coach/events', cookies.alice, { owner: ids.bob })).status, 409)
    const r = await call('DELETE', '/coach/events', cookies.alice, { owner: ids.alice })
    assert.equal(r.status, 200)
    assert.ok(r.json.deleted > 0)
    assert.equal(await count(ids.alice), 0)
    assert.equal(await count(ids.bob), bobBefore)
    assert.ok(await readState(ids.alice))
  })
})
