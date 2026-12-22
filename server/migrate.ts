import { readFile } from 'node:fs/promises'
import type { PoolClient } from 'pg'
import { DEMO_USERNAME, ensureDemoUser, usernameProblem } from './accounts.ts'
import { ensureDatabase, pool } from './db.ts'

/*
 * 启动时准备数据库：建表，必要时把单用户版本的数据迁移成多账号，再确保有演示账号。
 *
 * 单用户版本（v0.1.x）：app_state 只有 id = 1 一行，另外 6 张表没有 user_id，主键只是 id。
 * 多账号版本：7 张表都带 user_id，主键 (user_id, id)。
 *
 * 迁移的做法（全部在一个事务里，任何一步出错整个回滚，库保持原样，旧版本镜像照样能用）：
 *   1. 旧的 7 张表改名为 legacy_*（索引也一起改名，免得和新表的索引重名）
 *   2. 按 schema.sql 建新表
 *   3. 旧数据有内容的话，新建一个账号（用户名取环境变量 LEGACY_OWNER，默认 owner，没有密码），
 *      把旧数据原样复制进去，逐表核对行数
 *   4. legacy_* 表留着不删，作为迁移前的原样备份；确认没问题后可以手动删（见 deploy/README.md）
 *
 * 判断“是不是旧版本”只看 app_state 有没有 id 列：迁移完 app_state 是新表（没有 id 列），
 * 所以重启不会再迁一次。
 *
 * v0.4.0 加了行为记录表 activity（统计用）。表和新列由 schema.sql 补上（只加不改）；
 * 另外做一次数据迁移 importHistory：把已有的进展记录、事项的创建和完成时间导入 activity，
 * 标成 source = 'import'。做过了记在 schema_migrations 里，之后不再做。
 */

const DATA_TABLES = ['app_state', 'stages', 'tasks', 'artifacts', 'events', 'outcomes', 'messages'] as const

/** 迁移时持有的锁：两个进程同时启动（比如滚动更新），只有一个在迁移，另一个等它做完 */
const MIGRATION_LOCK = 0x4e53_0001

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

async function exists(db: PoolClient, table: string) {
  const { rows } = await db.query<{ ok: boolean }>('select to_regclass($1) is not null as ok', [table])
  return rows[0].ok
}

async function columnsOf(db: PoolClient, table: string) {
  const { rows } = await db.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = current_schema() and table_name = $1 order by ordinal_position`,
    [table],
  )
  return rows.map((r) => r.column_name)
}

/** 单用户版本的库：app_state 有 id 列 */
async function isLegacy(db: PoolClient) {
  return (await columnsOf(db, 'app_state')).includes('id')
}

/** 第 1 步：旧表连同索引改名为 legacy_* */
async function moveAside(db: PoolClient) {
  for (const t of DATA_TABLES) {
    if (!(await exists(db, t))) continue
    if (await exists(db, `legacy_${t}`)) throw new Error(`[db] 要把旧表 ${t} 改名为 legacy_${t}，但这个名字已经有表了。请先手动处理再启动`)
    await db.query(`alter table ${ident(t)} rename to ${ident(`legacy_${t}`)}`)
    const { rows } = await db.query<{ indexname: string }>(
      'select indexname from pg_indexes where schemaname = current_schema() and tablename = $1',
      [`legacy_${t}`],
    )
    for (const r of rows) await db.query(`alter index ${ident(r.indexname)} rename to ${ident(`legacy_${r.indexname}`)}`)
  }
}

/** 第 3 步：旧数据复制到一个新账号里。旧库是空的（从没存过数据）就不建账号，返回 null */
async function copyLegacy(db: PoolClient) {
  const { rows } = await db.query<{ revision: number }>('select revision from legacy_app_state where id = 1')
  if (!rows[0] || rows[0].revision === 0) return null

  const owner = (process.env.LEGACY_OWNER ?? 'owner').trim()
  const problem = usernameProblem(owner)
  if (problem) throw new Error(`[db] 环境变量 LEGACY_OWNER 的用户名不能用：${problem}`)

  const user = await db.query<{ id: number }>('insert into users (username) values ($1) returning id', [owner])
  const userId = user.rows[0].id

  const counts: Record<string, number> = {}
  for (const t of DATA_TABLES) {
    if (!(await exists(db, `legacy_${t}`))) continue
    // 新旧两边都有的列（旧 app_state 的 id 列新表没有，自然跳过）
    const target = new Set(await columnsOf(db, t))
    const cols = (await columnsOf(db, `legacy_${t}`)).filter((c) => c !== 'user_id' && target.has(c)).map(ident)
    const res = await db.query(`insert into ${ident(t)} (user_id, ${cols.join(', ')}) select $1, ${cols.join(', ')} from ${ident(`legacy_${t}`)}`, [userId])
    const before = await db.query<{ n: number }>(`select count(*)::int as n from ${ident(`legacy_${t}`)}`)
    if (res.rowCount !== before.rows[0].n) throw new Error(`[db] 迁移 ${t} 时行数对不上：旧表 ${before.rows[0].n} 行，只复制了 ${res.rowCount} 行`)
    counts[t] = before.rows[0].n
  }
  return { owner, userId, counts }
}

/** 一次性数据迁移的名字（记在 schema_migrations 里） */
const IMPORT_HISTORY = 'v0.4.0-import-history'

/**
 * 把升级前已有的历史导入 activity（只导入确定的事实，不推算）：
 *   - 每条进展记录（events）→ type = 'timeline'，原样带上 kind、标题、说明
 *   - 每件事的创建时间 → task_created；做完的事的完成时间 → task_done
 * 旧数据没有记时区：tz 留空，“属于哪一天”按环境变量 IMPORT_TZ（默认 UTC，即“不知道”）、凌晨 5 点换天来算。
 * 统计时遇到 source = 'import'、tz 为空的记录，应该按用户现在的时区从 at 重新算日期和钟点，不要直接信 local_day。
 * id 是固定的（import-…），即使重复执行也不会多出来。
 */
async function importHistory(db: PoolClient) {
  const done = await db.query('select 1 from schema_migrations where name = $1', [IMPORT_HISTORY])
  if (done.rowCount) return null
  const tz = (process.env.IMPORT_TZ || 'UTC').trim()
  await db.query('select now() at time zone $1', [tz]).catch(() => {
    throw new Error(`[db] 环境变量 IMPORT_TZ 不是有效的时区：${tz}`)
  })
  const day = (col: string) => `((${col} at time zone $1) - interval '5 hours')::date`
  const cols = 'user_id, id, at, tz, utc_offset_min, local_day, type, task_id, stage_id, data, source'
  const timeline = await db.query(
    `insert into activity (${cols})
     select user_id, 'import-e-' || id, at, null, null, ${day('at')}, 'timeline', task_id, null,
            jsonb_strip_nulls(jsonb_build_object('kind', kind, 'title', title, 'detail', detail, 'artifactId', artifact_id, 'outcomeId', outcome_id)),
            'import'
       from events
     on conflict (user_id, id) do nothing`,
    [tz],
  )
  const created = await db.query(
    `insert into activity (${cols})
     select user_id, 'import-tc-' || id, created_at, null, null, ${day('created_at')}, 'task_created', id, stage_id,
            jsonb_strip_nulls(jsonb_build_object('title', title, 'category', category, 'bucket', bucket, 'via', 'import', 'estimate', estimate)),
            'import'
       from tasks
     on conflict (user_id, id) do nothing`,
    [tz],
  )
  const finished = await db.query(
    `insert into activity (${cols})
     select user_id, 'import-td-' || id, done_at, null, null, ${day('done_at')}, 'task_done', id, stage_id,
            jsonb_strip_nulls(jsonb_build_object(
              'title', title, 'category', category, 'bucket', bucket, 'via', 'import', 'estimate', estimate,
              'timerMins', actual_mins, 'createdAt', created_at,
              'leadMins', round(extract(epoch from done_at - created_at) / 60))),
            'import'
       from tasks
      where status = 'done' and done_at is not null
     on conflict (user_id, id) do nothing`,
    [tz],
  )
  await db.query('insert into schema_migrations (name) values ($1)', [IMPORT_HISTORY])
  return { tz, timeline: timeline.rowCount ?? 0, created: created.rowCount ?? 0, done: finished.rowCount ?? 0 }
}

const LABEL: Record<string, string> = {
  stages: '阶段',
  tasks: '事项',
  artifacts: '草稿和成果',
  events: '进展记录',
  outcomes: '外部反馈',
  messages: '对话',
}

/** 启动时调用：库不存在就建库，然后建表、迁移、建演示账号 */
export async function prepareDatabase() {
  const target = await ensureDatabase()
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  const db = await pool.connect()
  try {
    await db.query('begin')
    await db.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    const legacy = await isLegacy(db)
    if (legacy) await moveAside(db)
    await db.query(schema)
    const moved = legacy ? await copyLegacy(db) : null
    const imported = await importHistory(db)
    await ensureDemoUser(db)
    await db.query('commit')

    if (imported && imported.timeline + imported.created + imported.done > 0) {
      console.log(
        `[db] 已把升级前的历史导入行为记录表（activity，source = import，按 ${imported.tz} 分天）：` +
          `进展记录 ${imported.timeline} 条、事项创建 ${imported.created} 条、完成 ${imported.done} 条`,
      )
    }

    if (legacy && moved) {
      const detail = Object.entries(moved.counts)
        .filter(([t]) => t !== 'app_state')
        .map(([t, n]) => `${LABEL[t]} ${n}`)
        .join('、')
      console.log(`[db] 已把单用户版本的数据迁移到账号 ${moved.owner}（id ${moved.userId}）：${detail}`)
      console.log(`[db] 这个账号还没有密码，先设一个：node server/admin.ts set-password ${moved.owner}`)
      console.log('[db] 迁移前的旧表改名为 legacy_*，原样留着；确认没问题后可以手动删掉')
    } else if (legacy) {
      console.log('[db] 单用户版本的库里没有数据，只建了新表；旧表改名为 legacy_*')
    }
    console.log(`[db] 已连接 ${target}，表已就绪（演示账号：${DEMO_USERNAME}）`)
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}
