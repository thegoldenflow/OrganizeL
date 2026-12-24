/*
 * 服务器端的测试（v0.4.0 起）：从 v0.3.1 的库升级（只加列和表、旧历史导入一次）、新字段存取、行为记录接口；
 * v0.5.0 存着的方向、v0.6.0 计划外做成的事（wins 表）也在这里。
 *
 *   npm run test:db
 *
 * 用本机 Docker 数据库里一个单独的库 nextstep_datafields_test（每次开始时删掉重建），
 * 可以用环境变量 FIELDS_TEST_DATABASE_URL 换。先用 v0.3.1 的表结构（fixtures/schema-v0.3.1.sql）
 * 建一个旧库、放进旧格式的数据，再跑新版本的 prepareDatabase。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import pg from 'pg'

const url = process.env.FIELDS_TEST_DATABASE_URL ?? 'postgres://postgres:nextstep-dev@localhost:5440/nextstep_datafields_test'
if (!/test/.test(new URL(url).pathname)) throw new Error('测试只能连名字里带 test 的数据库：开始时会把它删掉重建')
process.env.DATABASE_URL = url
process.env.IMPORT_TZ = 'Asia/Shanghai'

// 日志收起来，失败时再看（AI_TEST_VERBOSE=1 直接打印）
const logs: string[] = []
for (const level of ['log', 'warn', 'info'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
    if (process.env.AI_TEST_VERBOSE) orig(...args)
  }
}

/* ---------- 建一个 v0.3.1 的旧库 ---------- */

const dbName = decodeURIComponent(new URL(url).pathname.slice(1))
{
  const adminUrl = new URL(url)
  adminUrl.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: adminUrl.toString() })
  await admin.connect()
  await admin.query(`drop database if exists ${admin.escapeIdentifier(dbName)} with (force)`)
  await admin.query(`create database ${admin.escapeIdentifier(dbName)}`)
  await admin.end()

  const old = new pg.Client({ connectionString: url })
  await old.connect()
  await old.query(await readFile(new URL('./fixtures/schema-v0.3.1.sql', import.meta.url), 'utf8'))
  await old.query(`insert into users (username, password_hash) values ('owner', null)`)
  await old.query(`insert into users (username, is_demo) values ('guest', true)`)
  await old.query(
    `insert into app_state (user_id, revision, version, scenario, energy, direction_title, direction_horizon, adjust_condition, focus_task_id)
     values (1, 3, 5, 'normal', 'normal', '找工作', '6 周', '投完一轮再看', 't2')`,
  )
  await old.query(`insert into stages (user_id, id, position, title, outcome, status) values (1, 's1', 0, '准备材料', '简历', 'current')`)
  // t1：北京时间 12-01 09:00 记下，12-02 凌晨 04:30 做完（凌晨 5 点前，算 12-01）
  await old.query(
    `insert into tasks (user_id, id, position, title, category, bucket, stage_id, sort_order, status, estimate, actual_mins, created_at, done_at) values
     (1, 't1', 0, '改简历', '求职', 'plan', 's1', 1, 'done', '约 20 分钟', 25, '2026-12-01T01:00:00Z', '2026-12-01T20:30:00Z'),
     (1, 't2', 1, '投递', '求职', 'plan', 's1', 2, 'todo', '分 2–3 次完成', null, '2026-12-01T01:00:00Z', null)`,
  )
  await old.query(
    `insert into events (user_id, id, position, at, kind, title, detail, task_id) values
     (1, 'e1', 0, '2026-12-01T20:30:00Z', 'action', '改简历', null, 't1'),
     (1, 'e2', 1, '2026-12-02T02:00:00Z', 'adjust', '把“投递”加入当前规划', '原因：临近节点', 't2')`,
  )
  await old.query(`insert into outcomes (user_id, id, position, title, status, at) values (1, 'o1', 0, '问学长', 'waiting', '2026-12-02T03:00:00Z')`)
  await old.end()
}

const express = (await import('express')).default
const { pool } = await import('./db.ts')
const { prepareDatabase } = await import('./migrate.ts')
const { checkState, readState, writeState } = await import('./stateRepo.ts')
const { activityRouter, DEMO_ACTIVITY_MAX } = await import('./activity.ts')
const { requireUser } = await import('./auth.ts')
const { createSession, DEMO_SESSIONS_MAX, userForToken } = await import('./accounts.ts')

let api: string
let server: ReturnType<ReturnType<typeof express>['listen']>
let ownerCookie: string
let demoCookie: string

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
const item = (id: string, at: string, day: string, extra: Record<string, unknown> = {}) => ({ id, at, day, type: 'task_done', tz: 'Asia/Shanghai', offsetMin: 480, ...extra })

before(async () => {
  await prepareDatabase()
  ownerCookie = `ns_session=${await createSession(1)}`
  demoCookie = `ns_session=${await createSession(2)}`
  const app = express()
  app.use(express.json())
  app.use('/api/activity', requireUser, activityRouter)
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/activity`
})

after(async () => {
  server?.close()
  await pool.end()
})

describe('从 v0.3.1 的库升级', () => {
  test('只加列和表：旧数据一行不少、一个值不变，新列是空的', async () => {
    const cols = await q<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = current_schema() and column_name in ('estimate_mins', 'started_at', 'bucket_at', 'done_at', 'energy_at', 'created_at')
          and table_name in ('tasks', 'stages', 'app_state', 'outcomes')`,
    )
    const has = (t: string, c: string) => cols.some((x) => x.table_name === t && x.column_name === c)
    for (const [t, c] of [
      ['tasks', 'estimate_mins'],
      ['tasks', 'started_at'],
      ['tasks', 'bucket_at'],
      ['stages', 'started_at'],
      ['stages', 'done_at'],
      ['app_state', 'energy_at'],
      ['outcomes', 'created_at'],
    ]) {
      assert.ok(has(t, c), `${t}.${c} 没有加上`)
    }
    const tasks = await q('select id, estimate, actual_mins, estimate_mins, started_at, bucket_at, done_at from tasks order by id')
    assert.equal(tasks.length, 2)
    assert.deepEqual(
      tasks.map((t) => [t.id, t.estimate, t.actual_mins, t.estimate_mins, t.started_at, t.bucket_at]),
      [
        ['t1', '约 20 分钟', 25, null, null, null],
        ['t2', '分 2–3 次完成', null, null, null, null],
      ],
    )
    const [st] = await q('select revision, version from app_state where user_id = 1')
    assert.deepEqual([st.revision, st.version], [3, 5])
  })

  test('旧历史导入 activity 一次：进展记录、事项创建和完成，按北京时间凌晨 5 点分天', async () => {
    const rows = await q<{ id: string; type: string; day: string; tz: string | null; source: string; data: Record<string, unknown> }>(
      `select id, type, to_char(local_day, 'YYYY-MM-DD') as day, tz, source, data from activity where user_id = 1 order by id`,
    )
    assert.deepEqual(
      rows.map((r) => [r.id, r.type, r.day]),
      [
        ['import-e-e1', 'timeline', '2026-12-01'], // 北京时间 12-02 04:30，算 12-01
        ['import-e-e2', 'timeline', '2026-12-02'], // 北京时间 12-02 10:00
        ['import-tc-t1', 'task_created', '2026-12-01'],
        ['import-tc-t2', 'task_created', '2026-12-01'],
        ['import-td-t1', 'task_done', '2026-12-01'],
      ],
    )
    assert.ok(rows.every((r) => r.source === 'import' && r.tz === null))
    assert.deepEqual(rows[1].data, { kind: 'adjust', title: '把“投递”加入当前规划', detail: '原因：临近节点' })
    const done = rows.find((r) => r.id === 'import-td-t1')!
    assert.equal(done.data.timerMins, 25)
    assert.equal(done.data.leadMins, 1170)
    assert.ok(logs.some((l) => l.includes('进展记录 2 条、事项创建 2 条、完成 1 条')))

    // 再启动一次：不会再导入
    await prepareDatabase()
    const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from activity where source = 'import'`)
    assert.equal(n, 5)
    assert.equal((await q(`select 1 from schema_migrations where name = 'v0.4.0-import-history'`)).length, 1)
  })

  test('旧数据照常读出（版本 5，没有新字段）；新字段存进去能原样读回', async () => {
    const snap = (await readState(1))!
    assert.equal(snap.state.version, 5)
    const t1 = snap.state.tasks.find((t) => t.id === 't1')!
    assert.equal('estimateMins' in t1, false)
    assert.equal(t1.estimate, '约 20 分钟')
    assert.equal(snap.state.energyAt, undefined)

    const s = structuredClone(snap.state)
    s.version = 6
    s.energy = 'low'
    s.energyAt = '2026-12-02T01:10:00.000Z'
    Object.assign(s.tasks[0], { estimateMins: 20, startedAt: '2026-12-01T20:00:00.000Z', bucketAt: '2026-12-01T01:00:00.000Z' })
    Object.assign(s.stages[0], { startedAt: '2026-12-01T01:00:00.000Z' })
    Object.assign(s.outcomes[0], { createdAt: '2026-12-02T03:00:00.000Z' })
    const w = await writeState(1, s, snap.revision)
    assert.ok(w.ok)
    const back = (await readState(1))!
    assert.deepEqual(back.state, s)
  })

  test('v0.5.0：先存着的方向只加两列；存进去原样读回，清掉后读回来没有这个字段；格式不对的拒绝', async () => {
    const cols = await q<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = current_schema() and table_name = 'app_state' and column_name like 'saved_direction%' order by 1`,
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['saved_direction_at', 'saved_direction_title'],
    )
    const snap = (await readState(1))!
    assert.equal('savedDirection' in snap.state, false)

    const s = structuredClone(snap.state)
    s.version = 7
    s.savedDirection = { title: '把记账小程序做到能上线', savedAt: '2026-12-21T14:25:00.000Z' }
    assert.ok((await writeState(1, s, snap.revision)).ok)
    const back = (await readState(1))!
    assert.deepEqual(back.state, s)
    const [row] = await q('select saved_direction_title, saved_direction_at from app_state where user_id = 1')
    assert.equal(row.saved_direction_title, '把记账小程序做到能上线')
    assert.equal((row.saved_direction_at as Date).toISOString(), '2026-12-21T14:25:00.000Z')

    // 拆了（或不要了）：两列回到 null，读回来没有这个字段
    const cleared = structuredClone(back.state)
    delete cleared.savedDirection
    assert.ok((await writeState(1, cleared, back.revision)).ok)
    const again = (await readState(1))!
    assert.equal('savedDirection' in again.state, false)
    assert.deepEqual(again.state, cleared)

    assert.equal(checkState({ ...cleared, savedDirection: { title: ' ', savedAt: '2026-12-21T14:25:00.000Z' } }), 'state.savedDirection 格式不对')
    assert.equal(checkState({ ...cleared, savedDirection: { title: '学法语', savedAt: '不是时间' } }), 'state.savedDirection 格式不对')
    assert.equal(checkState({ ...cleared, savedDirection: null }), null)
  })

  test('v0.6.0：计划外的事只加一张表，存进去原样读回；旧页面存的快照里没有 wins，不删已经记下的', async () => {
    const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from information_schema.tables where table_schema = current_schema() and table_name = 'wins'`)
    assert.equal(n, 1)
    const snap = (await readState(1))!
    assert.deepEqual(snap.state.wins, [])

    const s = structuredClone(snap.state)
    s.version = 8
    s.wins = [
      // 北京时间 12-24 08:10 补记的昨天的事
      { id: 'w1', title: '帮朋友看了简历', day: '2026-12-23', createdAt: '2026-12-24T00:10:00.000Z' },
      { id: 'w2', title: '把衣服洗完了', day: '2026-12-24', createdAt: '2026-12-24T02:00:00.000Z' },
    ]
    assert.ok((await writeState(1, s, snap.revision)).ok)
    const back = (await readState(1))!
    assert.deepEqual(back.state, s)

    // 部署后还开着的旧页面：快照是版本 7、没有 wins。照常存，表里记下的不动
    const old: Partial<typeof s> = structuredClone(back.state)
    delete old.wins
    old.version = 7
    assert.equal(checkState(old), null)
    assert.ok((await writeState(1, old as typeof s, back.revision)).ok)
    const kept = (await readState(1))!
    assert.equal(kept.state.version, 7)
    assert.deepEqual(kept.state.wins, s.wins)

    // 新页面删掉一条：照常同步
    const fewer = { ...kept.state, version: 8, wins: [s.wins[1]] }
    assert.ok((await writeState(1, fewer, kept.revision)).ok)
    assert.deepEqual((await readState(1))!.state.wins, [s.wins[1]])

    assert.equal(checkState({ ...fewer, wins: 'x' }), 'state.wins 必须是数组')
    assert.equal(checkState({ ...fewer, wins: [s.wins[1], s.wins[1]] }), 'state.wins 里的 id 重复：w2')
  })

  test('存快照时少了进展记录（比如撤销）：activity 不受影响', async () => {
    const before = await q<{ n: number }>('select count(*)::int as n from activity where user_id = 1')
    const snap = (await readState(1))!
    const s = { ...snap.state, events: [] }
    assert.ok((await writeState(1, s, snap.revision)).ok)
    assert.equal((await q<{ n: number }>('select count(*)::int as n from events where user_id = 1'))[0].n, 0)
    const after = await q<{ n: number }>('select count(*)::int as n from activity where user_id = 1')
    assert.equal(after[0].n, before[0].n)
  })
})

describe('行为记录接口', () => {
  test('没登录：401', async () => {
    assert.equal((await call('POST', '/', null, { items: [] })).status, 401)
  })

  test('存进去；一批里和两次之间重复的 id 只存一次；格式不对的跳过', async () => {
    const items = [
      item('v-a', '2026-12-20T01:00:00.000Z', '2026-12-20', { taskId: 't1', data: { estimateMins: 20 } }),
      item('v-b', '2026-12-20T20:30:00.000Z', '2026-12-20', { type: 'stuck', data: { reason: 'too_big' } }), // 北京时间 12-21 04:30
      item('v-c', '2026-12-21T02:00:00.000Z', '2026-12-21', { type: 'focus_end', source: 'demo' }), // 普通账号不能标 demo
      item('v-a', '2026-12-20T01:00:00.000Z', '2026-12-20'),
      item('v-bad-type', '2026-12-20T01:00:00.000Z', '2026-12-20', { type: 'timeline' }),
      item('v-bad-day', '2026-12-20T01:00:00.000Z', '2026-11-01'),
      item('v-bad-tz', '2026-12-20T01:00:00.000Z', '2026-12-20', { tz: 'Mars/Olympus' }),
    ]
    const r = await call('POST', '/', ownerCookie, { items })
    assert.equal(r.status, 200)
    assert.equal(r.json.inserted, 3)
    assert.deepEqual(
      r.json.rejected.map((x: { index: number }) => x.index),
      [4, 5, 6],
    )
    const again = await call('POST', '/', ownerCookie, { items: items.slice(0, 3) })
    assert.equal(again.json.inserted, 0)

    const rows = await q(`select id, type, source, tz, utc_offset_min, to_char(local_day, 'YYYY-MM-DD') as day, data from activity where user_id = 1 and source <> 'import' order by id`)
    assert.deepEqual(
      rows.map((x) => [x.id, x.type, x.source, x.tz, x.utc_offset_min, x.day]),
      [
        ['v-a', 'task_done', 'app', 'Asia/Shanghai', 480, '2026-12-20'],
        ['v-b', 'stuck', 'app', 'Asia/Shanghai', 480, '2026-12-20'],
        ['v-c', 'focus_end', 'app', 'Asia/Shanghai', 480, '2026-12-21'],
      ],
    )
    assert.deepEqual(rows[0].data, { estimateMins: 20 })
  })

  test('一次最多 500 条；items 不是数组 400', async () => {
    const many = Array.from({ length: 501 }, (_, i) => item(`v-m${i}`, '2026-12-20T01:00:00.000Z', '2026-12-20'))
    assert.equal((await call('POST', '/', ownerCookie, { items: many })).status, 400)
    assert.equal((await call('POST', '/', ownerCookie, { items: 'x' })).status, 400)
  })

  test('GET 按“属于哪一天”读', async () => {
    const r = await call('GET', '/?from=2026-12-20&to=2026-12-20', ownerCookie)
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.items.map((x: { id: string }) => x.id),
      ['v-a', 'v-b'],
    )
    assert.deepEqual(r.json.items[0], {
      id: 'v-a',
      at: '2026-12-20T01:00:00.000Z',
      day: '2026-12-20',
      type: 'task_done',
      source: 'app',
      tz: 'Asia/Shanghai',
      offsetMin: 480,
      taskId: 't1',
      data: { estimateMins: 20 },
    })
    const imported = await call('GET', '/?type=timeline', ownerCookie)
    assert.equal(imported.json.items.length, 2)
    assert.equal((await call('GET', '/?from=12-20', ownerCookie)).status, 400)
  })

  test('只有演示账号能 reset：换掉它自己的全部记录，别的账号不受影响', async () => {
    assert.equal((await call('POST', '/', ownerCookie, { items: [], reset: true })).status, 403)

    const first = await call('POST', '/', demoCookie, { items: [item('d-1', '2026-12-20T01:00:00.000Z', '2026-12-20', { source: 'demo' }), item('d-2', '2026-12-20T02:00:00.000Z', '2026-12-20')] })
    assert.equal(first.json.inserted, 2)
    const ownerBefore = await q<{ n: number }>('select count(*)::int as n from activity where user_id = 1')

    const reset = await call('POST', '/', demoCookie, { items: [item('d-3', '2026-12-21T01:00:00.000Z', '2026-12-21', { source: 'demo' })], reset: true })
    assert.equal(reset.json.inserted, 1)
    const demo = await q('select id, source from activity where user_id = 2 order by id')
    assert.deepEqual(
      demo.map((x) => [x.id, x.source]),
      [['d-3', 'demo']],
    )
    assert.deepEqual(await q<{ n: number }>('select count(*)::int as n from activity where user_id = 1'), ownerBefore)
  })
})

describe('演示账号谁都能写：总量有上限', () => {
  // 一批 500 条，id 补零，字典序就是先后
  const batch = (prefix: string, from: number, n: number) =>
    Array.from({ length: n }, (_, i) => item(`${prefix}-${String(from + i).padStart(5, '0')}`, '2026-12-21T01:00:00.000Z', '2026-12-21'))
  const count = async (userId: number) => (await q<{ n: number }>('select count(*)::int as n from activity where user_id = $1', [userId]))[0].n

  test(`演示账号只留最近收到的 ${DEMO_ACTIVITY_MAX} 条，最早的先删；别的账号不受影响`, async () => {
    const total = DEMO_ACTIVITY_MAX + 600
    const ownerBefore = await count(1)
    for (let from = 0; from < total; from += 500) {
      const r = await call('POST', '/', demoCookie, { items: batch('cap', from, Math.min(500, total - from)), reset: from === 0 })
      assert.equal(r.status, 200)
    }
    assert.equal(await count(2), DEMO_ACTIVITY_MAX)
    const [range] = await q<{ lo: string; hi: string }>('select min(id) as lo, max(id) as hi from activity where user_id = 2')
    // 第一批（0–499）整批删掉；第二批里 id 最小的 100 条（500–599）也删掉
    assert.deepEqual(range, { lo: 'cap-00600', hi: `cap-${String(total - 1).padStart(5, '0')}` })
    assert.equal(await count(1), ownerBefore)
  })

  test('普通账号不设上限', async () => {
    const before = await count(1)
    const total = DEMO_ACTIVITY_MAX + 100
    for (let from = 0; from < total; from += 500) {
      const r = await call('POST', '/', ownerCookie, { items: batch('own', from, Math.min(500, total - from)) })
      assert.equal(r.status, 200)
    }
    assert.equal(await count(1), before + total)
  })

  test(`演示账号最多留 ${DEMO_SESSIONS_MAX} 个登录状态，最久没用的先退出；普通账号不受影响`, async () => {
    const ownerSessions = (await q<{ n: number }>('select count(*)::int as n from sessions where user_id = 1'))[0].n
    let last = ''
    for (let i = 0; i < DEMO_SESSIONS_MAX + 5; i++) last = await createSession(2, true)
    assert.equal((await q<{ n: number }>('select count(*)::int as n from sessions where user_id = 2'))[0].n, DEMO_SESSIONS_MAX)
    assert.equal((await userForToken(last))?.user.id, 2)
    // 最早的那个（before 里建的 demoCookie）已经退出
    assert.equal((await call('GET', '/', demoCookie)).status, 401)
    assert.equal((await q<{ n: number }>('select count(*)::int as n from sessions where user_id = 1'))[0].n, ownerSessions)
    assert.equal((await call('GET', '/', ownerCookie)).status, 200)
  })
})
