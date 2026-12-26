import { Router } from 'express'
import { checkCoachEvent, MAX_COACH_ITEMS, sameCoachContent, type CoachRow } from './coachCheck.ts'
import { pool } from './db.ts'

/*
 * 陪跑事件同步到账号（L05），挂在 /api/coach 下，要登录（index.ts 里套了 requireUser）。
 * 默认不收：本人打开同步（PUT /prefs）之后才收。演示账号不能打开。
 *
 *   GET    /prefs                  { sync, allowed }
 *   PUT    /prefs   { sync }       打开或关掉同步
 *   POST   /events  { owner, items }
 *          追加事件。owner 必须是现在登录的账号（甲断网时记下的事件不会因为换成乙登录而存进乙的账号），
 *          不对是 409。没打开同步是 403。同一个账号里编号重复的不再存（重试、两个窗口一起发都只算一条），
 *          返回 { accepted, duplicate, differing, rejected }：differing 是编号重复但内容不一样的，以先存的为准。
 *   GET    /events                 这个账号的全部事件（给别的设备取回）
 *   DELETE /events  { owner }      删掉这个账号同步过的陪跑事件（清空当前档案时本人选了才调用）
 *
 * 和任务快照（/api/state）完全分开：旧版本页面整份存快照时碰不到这里的数据。
 */

export const coachRouter = Router()

async function syncOn(userId: number) {
  const { rows } = await pool.query<{ sync: boolean }>('select sync from coach_prefs where user_id = $1', [userId])
  return rows[0]?.sync ?? false
}

coachRouter.get('/prefs', async (req, res) => {
  const user = req.user!
  res.json({ sync: user.isDemo ? false : await syncOn(user.id), allowed: !user.isDemo })
})

coachRouter.put('/prefs', async (req, res) => {
  const user = req.user!
  if (user.isDemo) {
    res.status(403).json({ error: '演示账号不能把陪跑记录同步到账号', code: 'demo' })
    return
  }
  const { sync } = req.body ?? {}
  if (typeof sync !== 'boolean') {
    res.status(400).json({ error: 'sync 必须是 true 或 false' })
    return
  }
  await pool.query(
    `insert into coach_prefs (user_id, sync, updated_at) values ($1, $2, now())
     on conflict (user_id) do update set sync = excluded.sync, updated_at = now()`,
    [user.id, sync],
  )
  res.json({ sync, allowed: true })
})

/** 请求里的 owner 是不是现在登录的账号 */
function ownerProblem(owner: unknown, userId: number) {
  return Number.isInteger(owner) && owner === userId ? null : '这批记录属于另一个账号，没有存。请用原来的账号登录后再同步'
}

const COLS = ['user_id', 'id', 'round_id', 'seq', 'type', 'at', 'utc_offset_min', 'tz', 'page', 'mono_ms', 'source', 'corrects', 'data'] as const
const CASTS = ['bigint', 'text', 'text', 'integer', 'text', 'timestamptz', 'smallint', 'text', 'text', 'double precision', 'text', 'text', 'jsonb']

export async function appendCoachEvents(userId: number, rows: CoachRow[]) {
  const accepted: string[] = []
  const duplicate: string[] = []
  const differing: string[] = []
  if (!rows.length) return { accepted, duplicate, differing }
  const params: unknown[] = []
  const tuples = rows.map((r) => {
    const values = [userId, r.id, r.round, r.seq, r.type, r.at, r.offsetMin, r.tz, r.page, r.mono, r.source, r.corrects, r.data === null ? null : JSON.stringify(r.data)]
    return `(${values.map((v, j) => (params.push(v), `$${params.length}::${CASTS[j]}`)).join(', ')})`
  })
  const inserted = await pool.query<{ id: string }>(
    `insert into coach_events (${COLS.join(', ')}) values ${tuples.join(',\n')} on conflict (user_id, id) do nothing returning id`,
    params,
  )
  const got = new Set(inserted.rows.map((r) => r.id))
  const others = rows.filter((r) => !got.has(r.id))
  accepted.push(...rows.filter((r) => got.has(r.id)).map((r) => r.id))
  if (others.length) {
    const { rows: stored } = await pool.query<{ id: string; round_id: string; type: string; corrects: string | null; data: CoachRow['data'] }>(
      'select id, round_id, type, corrects, data from coach_events where user_id = $1 and id = any($2::text[])',
      [userId, others.map((r) => r.id)],
    )
    const byId = new Map(stored.map((s) => [s.id, s]))
    for (const r of others) {
      const s = byId.get(r.id)
      if (s && sameCoachContent(r, { round: s.round_id, type: s.type, corrects: s.corrects, data: s.data })) duplicate.push(r.id)
      else differing.push(r.id)
    }
  }
  return { accepted, duplicate, differing }
}

coachRouter.post('/events', async (req, res) => {
  const user = req.user!
  const { owner, items } = req.body ?? {}
  if (user.isDemo) {
    res.status(403).json({ error: '演示账号的陪跑记录只留在本机', code: 'demo' })
    return
  }
  const problem = ownerProblem(owner, user.id)
  if (problem) {
    res.status(409).json({ error: problem, code: 'owner' })
    return
  }
  if (!(await syncOn(user.id))) {
    res.status(403).json({ error: '这个账号没有打开陪跑记录同步', code: 'consent' })
    return
  }
  if (!Array.isArray(items) || items.length > MAX_COACH_ITEMS) {
    res.status(400).json({ error: `items 必须是数组，一次最多 ${MAX_COACH_ITEMS} 条` })
    return
  }
  const rows: CoachRow[] = []
  const rejected: { id: string; error: string }[] = []
  const seen = new Set<string>()
  for (const x of items) {
    const r = checkCoachEvent(x)
    if (typeof r === 'string') {
      const id = (x as { id?: unknown })?.id
      rejected.push({ id: typeof id === 'string' ? id.slice(0, 120) : '', error: r })
    } else if (!seen.has(r.id)) {
      seen.add(r.id)
      rows.push(r)
    }
  }
  const result = await appendCoachEvents(user.id, rows)
  res.json({ ...result, rejected })
})

export async function listCoachEvents(userId: number) {
  const { rows } = await pool.query(
    `select id, round_id, seq, type, at, utc_offset_min, tz, page, mono_ms, source, corrects, data
       from coach_events where user_id = $1 order by at, id limit 50000`,
    [userId],
  )
  return rows.map((r) => {
    const e: Record<string, unknown> = {
      id: r.id,
      round: r.round_id,
      seq: r.seq,
      type: r.type,
      at: (r.at as Date).toISOString(),
      offsetMin: r.utc_offset_min,
      page: r.page,
      mono: r.mono_ms,
      source: r.source,
    }
    if (r.tz) e.tz = r.tz
    if (r.corrects) e.corrects = r.corrects
    if (r.data) e.data = r.data
    return e
  })
}

coachRouter.get('/events', async (req, res) => {
  const user = req.user!
  res.json({ items: user.isDemo ? [] : await listCoachEvents(user.id) })
})

coachRouter.delete('/events', async (req, res) => {
  const user = req.user!
  const problem = ownerProblem(req.body?.owner, user.id)
  if (problem) {
    res.status(409).json({ error: problem, code: 'owner' })
    return
  }
  const r = await pool.query('delete from coach_events where user_id = $1', [user.id])
  res.json({ deleted: r.rowCount ?? 0 })
})
