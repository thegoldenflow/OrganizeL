import { Router } from 'express'
import type { PoolClient } from 'pg'
import type { Activity } from '../src/data/types.ts'
import { checkActivity, DAY_RE, MAX_ITEMS, TYPE_RE, type Row } from './activityCheck.ts'
import { pool } from './db.ts'

/*
 * 行为记录（统计用）的接口，挂在 /api/activity 下，要登录（index.ts 里套了 requireUser）：
 *
 *   POST /   { items: Activity[], reset?: boolean }
 *            追加记录。同一个账号里 id 重复的忽略（前端没确认收到会重发）。
 *            格式不对的单条跳过，其余照存，返回 { inserted, rejected: [{ index, error }] }。
 *            reset 只有演示账号能用：先清掉这个账号的全部记录，再存这一批（换成新的演示历史）。
 *   GET  /?from=yyyy-mm-dd&to=yyyy-mm-dd&type=task_done&limit=1000
 *            按“属于哪一天”读出记录，给以后的统计页用。
 *
 * 只增不减：没有改和删的接口（演示账号的 reset 除外）。表结构见 schema.sql 的 activity。
 * 例外：演示账号谁都能免密进、能写，只留最近收到的 DEMO_ACTIVITY_MAX 条，免得有人不停地写把磁盘写满。
 */

/** 演示账号最多留多少条行为记录（3 周的模拟历史约 300 条，留足余量） */
export const DEMO_ACTIVITY_MAX = 3000

const COLS = ['user_id', 'id', 'at', 'tz', 'utc_offset_min', 'local_day', 'type', 'task_id', 'stage_id', 'data', 'source'] as const
const CASTS = ['bigint', 'text', 'timestamptz', 'text', 'smallint', 'date', 'text', 'text', 'text', 'jsonb', 'text']
const CHUNK = 500

/** 存进去，重复的 id 忽略；返回实际新增的条数 */
async function insertRows(db: PoolClient, userId: number, rows: Row[]) {
  let inserted = 0
  for (let start = 0; start < rows.length; start += CHUNK) {
    const params: unknown[] = []
    const tuples = rows.slice(start, start + CHUNK).map((r) => {
      const values = [userId, r.id, r.at, r.tz, r.offsetMin, r.day, r.type, r.taskId, r.stageId, r.data, r.source]
      return `(${values.map((v, j) => (params.push(v), `$${params.length}::${CASTS[j]}`)).join(', ')})`
    })
    const res = await db.query(`insert into activity (${COLS.join(', ')}) values ${tuples.join(',\n')} on conflict (user_id, id) do nothing`, params)
    inserted += res.rowCount ?? 0
  }
  return inserted
}

/**
 * keep：存完以后这个账号最多留多少条，按收到的先后，最早的先删（只给演示账号用）。
 * 同一次存进来的收到时间相同，再按 id 排。
 */
export async function appendActivity(userId: number, rows: Row[], opts: { reset?: boolean; keep?: number } = {}) {
  const db = await pool.connect()
  try {
    await db.query('begin')
    if (opts.reset) await db.query('delete from activity where user_id = $1', [userId])
    const inserted = await insertRows(db, userId, rows)
    if (opts.keep !== undefined) {
      await db.query(
        `delete from activity where user_id = $1 and id in (
           select id from activity where user_id = $1 order by received_at desc, id desc offset $2)`,
        [userId, opts.keep],
      )
    }
    await db.query('commit')
    return inserted
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}

export async function listActivity(userId: number, q: { from?: string; to?: string; type?: string; limit?: number }): Promise<Activity[]> {
  const where = ['user_id = $1']
  const params: unknown[] = [userId]
  if (q.from) where.push(`local_day >= $${params.push(q.from)}::date`)
  if (q.to) where.push(`local_day <= $${params.push(q.to)}::date`)
  if (q.type) where.push(`type = $${params.push(q.type)}`)
  const limit = Math.min(Math.max(q.limit ?? 1000, 1), 5000)
  const { rows } = await pool.query(
    `select id, at, tz, utc_offset_min, to_char(local_day, 'YYYY-MM-DD') as day, type, task_id, stage_id, data, source
       from activity where ${where.join(' and ')} order by at, id limit ${limit}`,
    params,
  )
  return rows.map((r) => {
    const a: Activity = { id: r.id, at: (r.at as Date).toISOString(), day: r.day, type: r.type, source: r.source }
    if (r.tz) a.tz = r.tz
    if (r.utc_offset_min !== null) a.offsetMin = r.utc_offset_min
    if (r.task_id) a.taskId = r.task_id
    if (r.stage_id) a.stageId = r.stage_id
    if (r.data) a.data = r.data
    return a
  })
}

export const activityRouter = Router()

activityRouter.post('/', async (req, res) => {
  const { items, reset } = req.body ?? {}
  if (!Array.isArray(items)) {
    res.status(400).json({ error: 'items 必须是数组' })
    return
  }
  if (items.length > MAX_ITEMS) {
    res.status(400).json({ error: `一次最多 ${MAX_ITEMS} 条` })
    return
  }
  const user = req.user!
  if (reset && !user.isDemo) {
    res.status(403).json({ error: '只有演示账号能清空行为记录' })
    return
  }
  const rows: Row[] = []
  const rejected: { index: number; error: string }[] = []
  const seen = new Set<string>()
  items.forEach((x, index) => {
    const r = checkActivity(x, user.isDemo)
    if (typeof r === 'string') rejected.push({ index, error: r })
    else if (!seen.has(r.id)) {
      seen.add(r.id)
      rows.push(r)
    }
  })
  if (rejected.length) console.warn(`[activity] 账号 ${user.id} 有 ${rejected.length} 条记录格式不对，已跳过：${rejected[0].error}`)
  const inserted = await appendActivity(user.id, rows, { reset: !!reset, keep: user.isDemo ? DEMO_ACTIVITY_MAX : undefined })
  res.json({ inserted, rejected: rejected.slice(0, 20) })
})

activityRouter.get('/', async (req, res) => {
  const day = (v: unknown) => (typeof v === 'string' && DAY_RE.test(v) ? v : undefined)
  const q = req.query
  if ((q.from !== undefined && !day(q.from)) || (q.to !== undefined && !day(q.to))) {
    res.status(400).json({ error: 'from、to 要写成 yyyy-mm-dd' })
    return
  }
  const type = typeof q.type === 'string' && TYPE_RE.test(q.type) ? q.type : undefined
  const limit = Number(q.limit) || undefined
  res.json({ items: await listActivity(req.user!.id, { from: day(q.from), to: day(q.to), type, limit }) })
})
