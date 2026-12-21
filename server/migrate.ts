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
    await ensureDemoUser(db)
    await db.query('commit')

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
