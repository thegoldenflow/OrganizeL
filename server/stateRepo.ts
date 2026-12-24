import type { PoolClient } from 'pg'
import type { AppState, Artifact, ChatMessage, Outcome, Stage, Task, TimelineEvent, Win } from '../src/data/types.ts'
import { pool } from './db.ts'

/*
 * AppState ⇄ 数据表。
 *
 * 前端只认一整份 AppState；这里负责把它拆进各张表（写），再拼回原样（读）。
 * 列表类数据（事项、阶段、草稿……）用同一套通用代码处理：每张表一份“字段 → 列”的对照表。
 */

/** 列的类型：决定写进去时怎么转换、读出来时怎么还原 */
type Kind = 'text' | 'int' | 'bool' | 'json' | 'ts' | 'date'

/** 一个字段对应的列：只写类型时，列名就是字段名转成下划线写法（stageId → stage_id） */
type Spec = Kind | [Kind, string]

/**
 * 某个类型的每个字段都必须出现在对照表里（-? 把可选字段也变成必填）。
 * 以后 types.ts 里给 Task 加了字段却忘了加列，这里会直接编译报错，而不是悄悄丢数据。
 */
type Columns<T> = { [K in keyof T]-?: Spec }

const STAGE_COLS: Columns<Stage> = {
  id: 'text',
  title: 'text',
  outcome: 'text',
  status: 'text',
  summary: 'text',
  startedAt: 'ts',
  doneAt: 'ts',
}

const TASK_COLS: Columns<Task> = {
  id: 'text',
  title: 'text',
  category: 'text',
  bucket: 'text',
  prevBucket: 'text',
  stageId: 'text',
  order: ['int', 'sort_order'], // order 是 SQL 关键字，换个列名
  status: 'text',
  why: 'text',
  criteria: 'text',
  steps: 'json',
  stepsDone: 'json',
  stepsBy: 'text',
  reasons: 'json',
  estimate: 'text',
  estimateMins: 'int',
  due: 'date',
  schedule: 'text',
  rest: 'bool',
  restAfter: 'text',
  aiKind: 'text',
  artifactId: 'text',
  suggestion: 'json',
  organizing: 'bool',
  adjust: 'json',
  progress: 'json',
  note: 'text',
  actualMins: 'int',
  captured: 'bool',
  planAt: 'ts',
  planEventId: 'text',
  planCal: 'ts',
  createdAt: 'ts',
  startedAt: 'ts',
  bucketAt: 'ts',
  doneAt: 'ts',
}

const ARTIFACT_COLS: Columns<Artifact> = {
  id: 'text',
  taskId: 'text',
  title: 'text',
  kind: 'text',
  context: 'text',
  before: ['text', 'content_before'],
  after: ['text', 'content_after'],
  note: 'text',
  use: ['text', 'use_as'],
  status: 'text',
  createdAt: 'ts',
  updatedAt: 'ts',
}

const EVENT_COLS: Columns<TimelineEvent> = {
  id: 'text',
  at: 'ts',
  kind: 'text',
  title: 'text',
  detail: 'text',
  taskId: 'text',
  artifactId: 'text',
  outcomeId: 'text',
}

const OUTCOME_COLS: Columns<Outcome> = {
  id: 'text',
  title: 'text',
  status: 'text',
  result: 'text',
  at: 'ts',
  createdAt: 'ts',
}

const WIN_COLS: Columns<Win> = {
  id: 'text',
  title: 'text',
  day: 'date',
  createdAt: 'ts',
}

const MESSAGE_COLS: Columns<ChatMessage> = {
  id: 'text',
  role: 'text',
  text: ['text', 'body'],
  at: 'ts',
  action: 'json',
}

interface Col {
  key: string
  col: string
  kind: Kind
}
interface Table {
  name: string
  cols: Col[]
}

const snake = (k: string) => k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)

function table(name: string, spec: Record<string, Spec>): Table {
  return {
    name,
    cols: Object.entries(spec).map(([key, s]) => (Array.isArray(s) ? { key, kind: s[0], col: s[1] } : { key, kind: s, col: snake(key) })),
  }
}

/** AppState 里的列表字段 → 表。顺序就是写入顺序 */
const LISTS = [
  ['stages', table('stages', STAGE_COLS)],
  ['tasks', table('tasks', TASK_COLS)],
  ['artifacts', table('artifacts', ARTIFACT_COLS)],
  ['events', table('events', EVENT_COLS)],
  ['outcomes', table('outcomes', OUTCOME_COLS)],
  ['messages', table('messages', MESSAGE_COLS)],
  ['wins', table('wins', WIN_COLS)],
] as const satisfies readonly (readonly [keyof AppState, Table])[]

type ListKey = (typeof LISTS)[number][0]

/**
 * 后来才加的列表（wins 是 v0.6.0 加的）。部署新版本时，还开着的旧页面不知道有这个字段，存的快照里就没有它：
 * 这时不动这张表，而不是当成空列表、把新页面记下的都删掉。新页面存的快照里总有它，照常同步
 */
const ADDED_LATER = new Set<ListKey>(['wins'])

/** app_state 那一行管的字段：AppState 去掉列表字段后剩下的。加了新字段没处理，这里也会编译报错 */
type SingleFields = Omit<AppState, ListKey>
const SINGLE_FIELDS: Record<keyof SingleFields, true> = {
  version: true,
  scenario: true,
  energy: true,
  energyAt: true,
  direction: true,
  savedDirection: true,
  adjustCondition: true,
  planKind: true,
  focusTaskId: true,
  resume: true,
  justCompleted: true,
}
void SINGLE_FIELDS

const CAST: Record<Kind, string> = { text: 'text', int: 'integer', bool: 'boolean', json: 'jsonb', ts: 'timestamptz', date: 'date' }

/** JS 值 → SQL 参数 */
function toDb(kind: Kind, v: unknown) {
  if (v === undefined || v === null) return null
  // 数组和对象要自己转成 JSON 字符串：pg 会把 JS 数组当成 PostgreSQL 数组（text[]），不是 jsonb
  if (kind === 'json') return JSON.stringify(v)
  return v
}

/** SQL 结果 → JS 值。时间统一还原成 toISOString() 的格式，和前端存进来时一模一样 */
function fromDb(kind: Kind, v: unknown) {
  if (kind === 'ts') return (v as Date).toISOString()
  return v
}

/** 一条 SQL 的参数个数有上限（65535），行多时分批写 */
const CHUNK = 500

/**
 * 把一个账号的一个列表同步进表：有的更新、没有的插入，这个账号在表里多出来的删掉。
 * where ... is distinct from ...：内容没变的行不重写，省得每存一次就把所有行都改一遍。
 */
async function syncTable(db: PoolClient, userId: number, t: Table, rows: readonly object[]) {
  const names = ['user_id', 'position', ...t.cols.map((c) => c.col)]
  const kinds: Kind[] = ['int', 'int', ...t.cols.map((c) => c.kind)]
  const updates = names.filter((n) => n !== 'id' && n !== 'user_id').map((n) => `${n} = excluded.${n}`)

  for (let start = 0; start < rows.length; start += CHUNK) {
    const params: unknown[] = []
    const tuples = rows.slice(start, start + CHUNK).map((row, i) => {
      const r = row as Record<string, unknown>
      const values = [userId, start + i, ...t.cols.map((c) => toDb(c.kind, r[c.key]))]
      const slots = values.map((v, j) => {
        params.push(v)
        return `$${params.length}::${CAST[kinds[j]]}`
      })
      return `(${slots.join(', ')})`
    })
    await db.query(
      `insert into ${t.name} as cur (${names.join(', ')}) values ${tuples.join(',\n')}
       on conflict (user_id, id) do update set ${updates.join(', ')}
       where cur is distinct from excluded`,
      params,
    )
  }

  const ids = rows.map((r) => (r as { id: string }).id)
  await db.query(`delete from ${t.name} where user_id = $1 and id <> all($2::text[])`, [userId, ids])
}

async function readTable(db: PoolClient, userId: number, t: Table) {
  const { rows } = await db.query(`select * from ${t.name} where user_id = $1 order by position`, [userId])
  return rows.map((row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {}
    for (const c of t.cols) {
      const v = row[c.col]
      // 数据库里的 null = 前端没有这个字段（可选字段是 undefined，不是 null）
      if (v !== null && v !== undefined) out[c.key] = fromDb(c.kind, v)
    }
    return out
  })
}

export interface Snapshot {
  state: AppState
  revision: number
}

/** 在同一个连接里读出一个账号的整份状态；没存过数据时返回 null */
async function readWith(db: PoolClient, userId: number): Promise<Snapshot | null> {
  const { rows } = await db.query('select * from app_state where user_id = $1', [userId])
  const a = rows[0]
  if (!a || a.revision === 0) return null

  const lists: Record<string, unknown[]> = {}
  for (const [key, t] of LISTS) lists[key] = await readTable(db, userId, t)

  const state = {
    version: a.version,
    scenario: a.scenario,
    energy: a.energy,
    ...(a.energy_at ? { energyAt: (a.energy_at as Date).toISOString() } : {}),
    direction: { title: a.direction_title, horizon: a.direction_horizon },
    ...(a.saved_direction_title ? { savedDirection: { title: a.saved_direction_title, savedAt: (a.saved_direction_at as Date).toISOString() } } : {}),
    adjustCondition: a.adjust_condition,
    ...(a.plan_kind ? { planKind: a.plan_kind } : {}),
    focusTaskId: a.focus_task_id,
    resume: a.resume,
    justCompleted: a.just_completed,
    ...lists,
  } as AppState
  return { state, revision: a.revision }
}

/**
 * 读出一个账号的整份状态。
 * 8 张表分 8 条 SQL 读，放进一个 repeatable read 的只读事务里：
 * 这样读到的是同一时刻的快照，不会读到一半时别人刚好存了新版本、拼出一份前后不一致的数据。
 */
export async function readState(userId: number): Promise<Snapshot | null> {
  const db = await pool.connect()
  try {
    await db.query('begin isolation level repeatable read read only')
    const snap = await readWith(db, userId)
    await db.query('commit')
    return snap
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}

export type WriteResult = { ok: true; revision: number } | { ok: false; current: Snapshot }

/**
 * 存一个账号的一整份状态，整个过程是一个事务：要么全部存进去，要么一条都不改。
 *
 * baseRevision 是前端手里这份数据所基于的版本号（乐观锁）：
 * 如果数据库里已经是更新的版本（比如另一个标签页先存了），就不覆盖，把最新版本返回去让前端换上。
 */
export async function writeState(userId: number, state: AppState, baseRevision: number | null): Promise<WriteResult> {
  const db = await pool.connect()
  try {
    await db.query('begin')
    // 这个账号第一次存的时候这一行还不存在：先补上，再用 for update 锁住它。
    // 之后同一个账号同时到达的保存会在这里排队，一个存完下一个才能继续（不同账号互不影响）
    await db.query('insert into app_state (user_id) values ($1) on conflict (user_id) do nothing', [userId])
    const { rows } = await db.query<{ revision: number }>('select revision from app_state where user_id = $1 for update', [userId])
    const current = rows[0].revision
    if (current !== 0 && baseRevision !== current) {
      const snap = await readWith(db, userId)
      await db.query('rollback')
      return { ok: false, current: snap! }
    }

    const res = await db.query<{ revision: number }>(
      `update app_state set
         revision = revision + 1,
         version = $1, scenario = $2, energy = $3,
         direction_title = $4, direction_horizon = $5,
         adjust_condition = $6, plan_kind = $7, focus_task_id = $8,
         resume = $9::jsonb, just_completed = $10::jsonb,
         energy_at = $12::timestamptz,
         saved_direction_title = $13, saved_direction_at = $14::timestamptz,
         updated_at = now()
       where user_id = $11
       returning revision`,
      [
        state.version,
        state.scenario,
        state.energy,
        state.direction.title,
        state.direction.horizon,
        state.adjustCondition,
        state.planKind ?? null,
        state.focusTaskId,
        toDb('json', state.resume),
        toDb('json', state.justCompleted),
        userId,
        state.energyAt ?? null,
        state.savedDirection?.title ?? null,
        state.savedDirection?.savedAt ?? null,
      ],
    )
    for (const [key, t] of LISTS) {
      const rows = state[key] as readonly object[] | undefined
      if (rows === undefined && ADDED_LATER.has(key)) continue
      await syncTable(db, userId, t, rows!)
    }
    await db.query('commit')
    return { ok: true, revision: res.rows[0].revision }
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}

/** 粗查一下收到的是不是一份 AppState：结构不对、id 重复的直接拒绝，免得写进一半才报错 */
export function checkState(s: unknown): string | null {
  if (!s || typeof s !== 'object') return '缺少 state'
  const st = s as Record<string, unknown>
  if (typeof st.version !== 'number') return 'state.version 必须是数字'
  const d = st.direction as Record<string, unknown> | undefined
  if (!d || typeof d.title !== 'string' || typeof d.horizon !== 'string') return 'state.direction 格式不对'
  const sd = st.savedDirection as Record<string, unknown> | undefined | null
  if (sd != null && (typeof sd.title !== 'string' || !sd.title.trim() || typeof sd.savedAt !== 'string' || !Number.isFinite(Date.parse(sd.savedAt))))
    return 'state.savedDirection 格式不对'
  for (const [key] of LISTS) {
    const list = st[key]
    if (list === undefined && ADDED_LATER.has(key)) continue
    if (!Array.isArray(list)) return `state.${key} 必须是数组`
    const seen = new Set<string>()
    for (const item of list) {
      const id = (item as { id?: unknown })?.id
      if (typeof id !== 'string') return `state.${key} 里有一项没有 id`
      if (seen.has(id)) return `state.${key} 里的 id 重复：${id}`
      seen.add(id)
    }
  }
  return null
}
