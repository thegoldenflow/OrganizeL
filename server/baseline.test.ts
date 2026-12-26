/*
 * P0 基线：旧数据样例写进隔离库、原样读出、备份后能恢复（整合方案 docs/integration/README.md 第 3、4 节）。
 *
 *   npm run test:db     （和 activity.test.ts 一起跑）
 *
 * 样例在 test/baseline/samples/（全部是虚构数据，P0 时用基线版本的代码生成后冻结，之后不再重新生成）。
 * 每个样例存进一个账号，算出“逻辑摘要”：读回来的整份状态和行为记录的数量与 sha256。
 * 摘要和 test/baseline/digests.json 比：以后每一批改动都要让这些旧数据读出来一模一样。
 * 只有在有意改动基线时才用 BASELINE_UPDATE=1 重写 digests.json，并在提交里写明原因。
 *
 * 恢复演练和线上备份同一种做法（deploy/README.md）：pg_dump 出纯 SQL，psql 导进一个新库，再逐表比对。
 * 默认用 Docker 容器 nextstep-db 里的 pg_dump / psql，可以用 BASELINE_PG_CONTAINER 换容器名。
 *
 * 用一个单独的库（每次开始时删掉重建），默认 nextstep_baseline_test，可以用 BASELINE_TEST_DATABASE_URL 换；
 * 库名里必须带 test。恢复演练另建 <库名>_restore。
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { after, before, describe, test } from 'node:test'
import { promisify } from 'node:util'
import pg from 'pg'
import type { Activity, AppState } from '../src/data/types.ts'

const url = process.env.BASELINE_TEST_DATABASE_URL ?? 'postgres://postgres:nextstep-dev@localhost:5440/nextstep_baseline_test'
const dbName = decodeURIComponent(new URL(url).pathname.slice(1))
if (!/test/.test(dbName)) throw new Error('测试只能连名字里带 test 的数据库：开始时会把它删掉重建')
const restoreName = `${dbName}_restore`
const restoreUrl = (() => {
  const u = new URL(url)
  u.pathname = `/${restoreName}`
  return u.toString()
})()
const container = process.env.BASELINE_PG_CONTAINER ?? 'nextstep-db'
process.env.DATABASE_URL = url

for (const level of ['log', 'warn', 'info'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    if (process.env.AI_TEST_VERBOSE) orig(...args)
  }
}

const adminUrl = (() => {
  const u = new URL(url)
  u.pathname = '/postgres'
  return u.toString()
})()
async function recreate(name: string) {
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  await admin.query(`drop database if exists ${admin.escapeIdentifier(name)} with (force)`)
  await admin.query(`create database ${admin.escapeIdentifier(name)}`)
  await admin.end()
}
await recreate(dbName)

const { pool } = await import('./db.ts')
const { prepareDatabase } = await import('./migrate.ts')
const { readState, writeState } = await import('./stateRepo.ts')
const { appendActivity } = await import('./activity.ts')
const { checkActivity } = await import('./activityCheck.ts')
const { createSession, sha256 } = await import('./accounts.ts')
const { appendCoachEvents } = await import('./coach.ts')

/* ---------------- 样例 ---------------- */

const SAMPLES = new URL('../test/baseline/samples/', import.meta.url)
const DIGESTS = new URL('../test/baseline/digests.json', import.meta.url)
interface Sample {
  note: string
  state: AppState
  activity: Activity[]
}
const sample = async (name: string) => JSON.parse(await readFile(new URL(`${name}.json`, SAMPLES), 'utf8')) as Sample

/** 账号 → 样例。blank-unsaved 是注册了、一次都没存过（app_state 没有这一行） */
const ACCOUNTS = [
  { username: 'sample-existing', sample: 'v1-existing' },
  { username: 'sample-blank-unsaved', sample: null },
  { username: 'sample-blank-saved', sample: 'v1-blank-saved' },
  { username: 'sample-old-v5', sample: 'v1-old-v5' },
  { username: 'sample-old-v7', sample: 'v1-old-v7' },
  { username: 'guest', sample: 'v1-demo' }, // 演示账号由 prepareDatabase 建好
] as const

/* ---------------- 摘要 ---------------- */

/** 键排序后的 JSON：同样的内容不管键的先后，摘要都一样 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}
const sha = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex')

async function activityOf(db: pg.Pool | pg.Client, userId: number) {
  const { rows } = await db.query(
    `select id, at, tz, utc_offset_min, to_char(local_day, 'YYYY-MM-DD') as day, type, task_id, stage_id, data, source
       from activity where user_id = $1 order by at, id`,
    [userId],
  )
  return rows.map((r) => ({ ...r, at: (r.at as Date).toISOString() }))
}

/** 一个账号的逻辑摘要：读回来的状态 + 行为记录。只用读接口，以后加的空列不影响旧数据的摘要 */
async function digest(userId: number) {
  const snap = await readState(userId)
  const acts = await activityOf(pool, userId)
  const bySource: Record<string, number> = {}
  for (const a of acts) bySource[a.source] = (bySource[a.source] ?? 0) + 1
  if (!snap) return { saved: false, activity: { count: acts.length, bySource, sha: sha(acts) } }
  const s = snap.state
  return {
    saved: true,
    revision: snap.revision,
    version: s.version,
    counts: {
      stages: s.stages.length,
      tasks: s.tasks.length,
      steps: s.tasks.reduce((n, t) => n + (t.steps?.length ?? 0), 0),
      stepsDone: s.tasks.reduce((n, t) => n + (t.stepsDone?.length ?? 0), 0),
      done: s.tasks.filter((t) => t.status === 'done').length,
      planned: s.tasks.filter((t) => t.planAt).length,
      artifacts: s.artifacts.length,
      drafts: s.artifacts.filter((a) => a.status === 'draft').length,
      events: s.events.length,
      outcomes: s.outcomes.length,
      messages: s.messages.length,
      wins: s.wins.length,
    },
    stateSha: sha(s),
    activity: { count: acts.length, bySource, sha: sha(acts) },
  }
}

/* ---------------- 准备 ---------------- */

const ids: Record<string, number> = {}
const digests: Record<string, Awaited<ReturnType<typeof digest>>> = {}

before(async () => {
  await prepareDatabase()
  for (const a of ACCOUNTS) {
    if (a.username === 'guest') {
      const { rows } = await pool.query<{ id: number }>(`select id from users where is_demo`)
      ids[a.username] = rows[0].id
    } else {
      const { rows } = await pool.query<{ id: number }>(`insert into users (username, password_hash) values ($1, null) returning id`, [a.username])
      ids[a.username] = rows[0].id
    }
    if (!a.sample) continue
    const s = await sample(a.sample)
    const r = await writeState(ids[a.username], s.state, null)
    assert.ok(r.ok, `${a.sample} 写入失败`)
    const isDemo = a.username === 'guest'
    const rows = s.activity.map((x) => checkActivity(x, isDemo))
    const bad = rows.filter((x) => typeof x === 'string')
    assert.deepEqual(bad, [], `${a.sample} 的行为记录有格式不对的`)
    await appendActivity(ids[a.username], rows as Exclude<(typeof rows)[number], string>[])
  }
  for (const a of ACCOUNTS) digests[a.username] = await digest(ids[a.username])
  // 登录状态和一张没用过的邀请码，恢复演练时一起核对
  await createSession(ids['sample-existing'])
  await pool.query(`insert into invites (code_hash, note) values ($1, '样例邀请码（虚构）')`, [sha256('SAMPLE-INVITE')])
  // P1 起：同步到账号的陪跑事件和同步设置也在备份里，恢复后要一模一样（虚构的一轮）
  const base = { seq: 0, offsetMin: 480, tz: 'Asia/Shanghai', page: 'p-sample', mono: 0, source: 'app' as const, corrects: null }
  await pool.query('insert into coach_prefs (user_id, sync) values ($1, true)', [ids['sample-existing']])
  await appendCoachEvents(ids['sample-existing'], [
    { ...base, id: 'r-sample:start', round: 'r-sample', type: 'round_start', at: '2026-12-10T12:00:00.000Z', data: { task: 't-project', entry: 'stuck', planning: '求职', family: 'job', catSource: 'rule', catVersion: 'family.1', sync: true } },
    { ...base, id: 'r-sample:1', round: 'r-sample', seq: 1, type: 'help_request', at: '2026-12-10T12:00:01.000Z', mono: 1000, data: { via: 'stuck' } },
    { ...base, id: 'r-sample:end', round: 'r-sample', seq: 2, type: 'round_end', at: '2026-12-10T12:06:00.000Z', mono: 360000, data: { status: 'left', why: 'switch' } },
  ])
})

after(async () => {
  await pool.end()
})

/* ---------------- 测试 ---------------- */

describe('P0 旧数据样例：写进去、原样读出来', () => {
  for (const a of ACCOUNTS.filter((x) => x.sample)) {
    test(`${a.sample}：读回来和样例一模一样（旧页面没有的 wins 读回来是空列表）`, async () => {
      const s = await sample(a.sample!)
      const snap = await readState(ids[a.username])
      assert.ok(snap)
      assert.deepEqual(snap.state, { ...s.state, wins: s.state.wins ?? [] })
      assert.equal(digests[a.username].activity.count, s.activity.length)
    })
  }

  test('注册了没存过的账号：读出来是“没有数据”，没有行为记录', () => {
    assert.deepEqual(digests['sample-blank-unsaved'], { saved: false, activity: { count: 0, bySource: {}, sha: sha([]) } })
  })

  test('演示账号的模拟历史标成 demo，其余账号的行为记录都是 app', () => {
    for (const a of ACCOUNTS) {
      const src = Object.keys(digests[a.username].activity.bySource)
      if (a.username === 'guest') assert.deepEqual(src, ['demo'])
      else assert.ok(src.every((x) => x === 'app'), a.username)
    }
  })

  test('逻辑摘要和 P0 冻结的 test/baseline/digests.json 一致', async () => {
    const named = Object.fromEntries(ACCOUNTS.map((a) => [a.sample ?? 'blank-unsaved', digests[a.username]]))
    if (process.env.BASELINE_UPDATE === '1') {
      await writeFile(DIGESTS, `${JSON.stringify(named, null, 2)}\n`)
      return
    }
    const frozen = JSON.parse(await readFile(DIGESTS, 'utf8'))
    assert.deepEqual(named, frozen)
  })
})

describe('P0 原版行为（对照事实，后续批次按编号处理）', () => {
  test('旧页面存整份快照：它不认识的 wins 表不动，但 tasks 里它不认识的列会被清空（新数据要单独存的原因）', async () => {
    const { rows } = await pool.query<{ id: number }>(`insert into users (username, password_hash) values ('sample-mixed', null) returning id`)
    const uid = rows[0].id
    const v8 = (await sample('v1-existing')).state
    const w1 = await writeState(uid, v8, null)
    assert.ok(w1.ok)
    // 同一份数据被一个版本 5 的旧页面读到又存回去：它的快照里没有 wins，事项里也没有 estimateMins / startedAt / bucketAt
    const { wins: _w, ...rest } = structuredClone(v8)
    const old = { ...rest, version: 5, tasks: rest.tasks.map(({ estimateMins: _a, startedAt: _b, bucketAt: _c, ...t }) => t) } as unknown as AppState
    const w2 = await writeState(uid, old, w1.revision)
    assert.ok(w2.ok)
    const back = (await readState(uid))!.state
    assert.equal(back.wins.length, v8.wins.length, 'wins 是后加的列表（ADDED_LATER），旧页面存快照时不动它')
    assert.ok(v8.tasks.some((t) => t.bucketAt) && v8.tasks.some((t) => t.startedAt))
    assert.equal(back.tasks.filter((t) => t.bucketAt || t.startedAt || t.estimateMins !== undefined).length, 0, '事项的列被旧页面清空了')
  })

  test('两个窗口：基于旧版本的保存被拒绝，并拿到数据库里的最新版本', async () => {
    const uid = ids['sample-existing']
    const cur = (await readState(uid))!
    const stale = await writeState(uid, cur.state, cur.revision - 1)
    assert.equal(stale.ok, false)
    if (!stale.ok) assert.equal(stale.current.revision, cur.revision)
  })
})

/* ---------------- 恢复演练 ---------------- */

const run = promisify(execFile)

/** 逐表读出全部行（包括 updated_at 这类会变的列）：备份恢复后应该一字不差 */
async function dumpTables(db: pg.Client) {
  const { rows: tables } = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  )
  const out: Record<string, { count: number; sha: string }> = {}
  for (const { table_name: t } of tables) {
    const { rows } = await db.query(`select * from ${db.escapeIdentifier(t)}`)
    const lines = rows.map((r) => canonical(r)).sort()
    out[t] = { count: rows.length, sha: createHash('sha256').update(lines.join('\n')).digest('hex') }
  }
  return out
}

describe('P0 恢复演练：pg_dump 纯 SQL → psql 导入新库', () => {
  test('逐表行数和内容一致；导入的库里账号 id 能接着往下发，登录状态和邀请码也在', async () => {
    const { stdout: sql } = await run('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '--no-owner', dbName], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' })
    assert.match(sql, /CREATE TABLE public\.tasks/)
    await recreate(restoreName)
    await new Promise<void>((resolve, reject) => {
      const p = execFile('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', restoreName, '-v', 'ON_ERROR_STOP=1', '-q'], { maxBuffer: 64 * 1024 * 1024 }, (e) =>
        e ? reject(e) : resolve(),
      )
      p.stdin!.end(sql)
    })

    const src = new pg.Client({ connectionString: url })
    const dst = new pg.Client({ connectionString: restoreUrl })
    await src.connect()
    await dst.connect()
    try {
      const a = await dumpTables(src)
      const b = await dumpTables(dst)
      assert.ok(a.tasks.count > 0 && a.activity.count > 0 && a.sessions.count > 0 && a.invites.count > 0)
      assert.ok(a.coach_events.count === 3 && a.coach_prefs.count === 1)
      assert.deepEqual(b, a)
      // identity 序列也恢复了：新账号不会撞上已有的 id
      const max = (await dst.query<{ m: string }>('select max(id)::text as m from users')).rows[0].m
      const next = (await dst.query<{ id: string }>(`insert into users (username) values ('after-restore') returning id::text as id`)).rows[0].id
      assert.ok(Number(next) > Number(max))
    } finally {
      await src.end()
      await dst.end()
    }
  })
})
