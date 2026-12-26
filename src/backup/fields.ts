import type { AppState, Artifact, ChatMessage, Outcome, Stage, Task, TimelineEvent, Win } from '../data/types'

/*
 * 备份里任务快照的字段白名单（P7，L10）。
 *
 * 选中的备份文件是不可信的输入：每一条记录都按这里列出的字段重新拼一份，没列的键丢掉，类型或取值不对就整份拒收。
 * Fields<T> 要求类型里的每个字段都在表里：以后 data/types.ts 给 Task 加了字段却忘了加到这里，会直接编译报错，
 * 而不是恢复时悄悄丢掉（和 server/stateRepo.ts 的 Columns<T> 同一个办法）。
 */

export class BackupError extends Error {}

/** 所有拒收都用这一句开头：坏文件不会改动任何现有数据 */
export const NOTHING = '没有恢复任何数据。'
export const bad = (why: string): never => {
  throw new BackupError(`备份内容不完整或已损坏（${why}），${NOTHING}`)
}

/** 一个字段的检查：返回干净的值；undefined 表示没有这个字段（可选字段可以没有） */
type Check<V> = (v: unknown, where: string) => V | undefined
export type Fields<T> = { [K in keyof T]-?: Check<T[K]> | { req: Check<T[K]> } }

/** 不能当对象键的名字：恢复时用它们当键会改到原型上 */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
export const safeKey = (k: string, where: string) => (UNSAFE.has(k) ? bad(`${where} 的键不合法`) : k)

export const ID_RE = /^[\w.:-]{1,120}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const HM_RE = /^\d{2}:\d{2}$/
/** 合理的时间范围：2000 年以后、2100 年以前（约定、截止日期可以在将来） */
const MIN_T = Date.UTC(2000, 0, 1)
const MAX_T = Date.UTC(2100, 0, 1)

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const obj = (v: unknown, where: string) => (isObj(v) ? v : bad(`${where} 不是对象`))
export const arr = (v: unknown, where: string, max = 100_000) => (Array.isArray(v) && v.length <= max ? v : bad(`${where} 不是列表`))

/** 字符串（可选），最多 max 个字符 */
export const str =
  (max = 20_000): Check<string> =>
  (v, where) =>
    v === undefined || v === null ? undefined : typeof v === 'string' && v.length <= max ? v : bad(`${where} 不是文字或太长`)
export const id: Check<string> = (v, where) => (v === undefined || v === null ? undefined : typeof v === 'string' && ID_RE.test(v) ? v : bad(`${where} 的编号格式不对`))
export const bool: Check<boolean> = (v, where) => (v === undefined || v === null ? undefined : typeof v === 'boolean' ? v : bad(`${where} 不是真假`))
export const int =
  (min = 0, max = 1e9): Check<number> =>
  (v, where) =>
    v === undefined || v === null ? undefined : Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : bad(`${where} 不是合理的整数`)
export const num =
  (min = -1e15, max = 1e15): Check<number> =>
  (v, where) =>
    v === undefined || v === null ? undefined : typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : bad(`${where} 不是合理的数字`)
/** ISO 时间（可选）：读得出、在合理范围里。原样保留写法 */
export const ts: Check<string> = (v, where) => {
  if (v === undefined || v === null) return undefined
  const t = typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN
  return Number.isFinite(t) && t >= MIN_T && t < MAX_T ? (v as string) : bad(`${where} 不是合理的时间`)
}
export const day: Check<string> = (v, where) =>
  v === undefined || v === null ? undefined : typeof v === 'string' && DAY_RE.test(v) && Number.isFinite(Date.parse(v)) ? v : bad(`${where} 不是日期`)
export const oneOf =
  <T extends string | number>(list: readonly T[]): Check<T> =>
  (v, where) =>
    v === undefined || v === null ? undefined : list.includes(v as T) ? (v as T) : bad(`${where} 的取值不对`)
export const listOf =
  <T>(each: Check<T>, max = 1000): Check<T[]> =>
  (v, where) => {
    if (v === undefined || v === null) return undefined
    return arr(v, where, max).map((x, i) => {
      const out = each(x, `${where}[${i}]`)
      return out === undefined ? bad(`${where}[${i}] 是空的`) : out
    })
  }
export const req =
  <T>(c: Check<T>) =>
  (v: unknown, where: string): T => {
    const out = c(v, where)
    return out === undefined ? bad(`缺少 ${where}`) : out
  }

/** 按白名单重拼一条记录：没列出的键丢掉 */
export function record<T>(raw: unknown, fields: Fields<T>, where: string): T {
  const o = obj(raw, where)
  const out: Record<string, unknown> = {}
  for (const [k, f] of Object.entries(fields) as [string, Check<unknown> | { req: Check<unknown> }][]) {
    const check = typeof f === 'function' ? f : req(f.req)
    const v = check(o[k], `${where}.${k}`)
    if (v !== undefined) out[k] = v
  }
  return out as T
}
const nested =
  <T>(fields: Fields<T>): Check<T> =>
  (v, where) =>
    v === undefined || v === null ? undefined : record(v, fields, where)

/* ---------------- 任务快照里的各类记录 ---------------- */

const CATEGORIES = ['求职', '学习', '个人项目', '生活', '其他'] as const
const BUCKETS = ['inbox', 'plan', 'maintain', 'later', 'archived'] as const
const REASONS = ['unknown', 'too_big', 'distracted', 'afraid', 'boring', 'tired', 'missing'] as const

const hm: Check<string> = (v, where) => (v === undefined || v === null ? undefined : typeof v === 'string' && HM_RE.test(v) ? v : bad(`${where} 不是时刻`))

/** 卡住时的调整（Task.adjust）：按原因分开核对 */
const adjust: Check<Task['adjust']> = (v, where) => {
  if (v === undefined || v === null) return undefined
  const o = obj(v, where)
  const reason = req(oneOf(REASONS))(o.reason, `${where}.reason`)
  switch (reason) {
    case 'unknown':
      return { reason, example: req(str())(o.example, `${where}.example`), hint: req(str())(o.hint, `${where}.hint`) }
    case 'too_big': {
      const checks = req(listOf(nested<{ id: string; label: string; value: string }>({ id: { req: id }, label: { req: str() }, value: { req: str() } }), 50))(o.checks, `${where}.checks`)
      return {
        reason,
        smallTitle: req(str())(o.smallTitle, `${where}.smallTitle`),
        ...(o.stepIndex === undefined ? {} : { stepIndex: req(int(0, 1000))(o.stepIndex, `${where}.stepIndex`) }),
        ...(o.source === undefined ? {} : { source: req(str())(o.source, `${where}.source`) }),
        checks,
      }
    }
    case 'distracted':
      return { reason }
    case 'afraid':
    case 'boring':
      return { reason, minutes: req(int(0, 600))(o.minutes, `${where}.minutes`), step: req(str())(o.step, `${where}.step`) }
    case 'missing':
      return { reason, ask: req(str())(o.ask, `${where}.ask`), step: req(str())(o.step, `${where}.step`) }
  }
  return bad(`${where}.reason 的取值不对`)
}

export const TASK: Fields<Task> = {
  id: { req: id },
  title: { req: str(2000) },
  category: { req: oneOf(CATEGORIES) },
  bucket: { req: oneOf(BUCKETS) },
  prevBucket: oneOf(BUCKETS),
  stageId: id,
  order: { req: num() },
  status: { req: oneOf(['todo', 'draft', 'done'] as const) },
  why: str(),
  criteria: str(),
  steps: listOf(str(2000), 200),
  stepsDone: listOf(int(0, 1000), 200),
  stepsBy: oneOf(['ai', 'user'] as const),
  reasons: listOf(nested<{ label: string; text: string }>({ label: { req: str(200) }, text: { req: str() } }), 50),
  estimate: str(200),
  estimateMins: int(0, 1e6),
  due: day,
  schedule: str(500),
  rest: bool,
  restAfter: hm,
  aiKind: str(60),
  artifactId: id,
  suggestion: nested<NonNullable<Task['suggestion']>>({ bucket: { req: oneOf(['plan', 'maintain', 'later', 'archived'] as const) }, reason: { req: str() } }),
  organizing: bool,
  adjust,
  progress: listOf(str(), 500),
  note: str(),
  actualMins: int(0, 1e6),
  captured: bool,
  planAt: ts,
  planEventId: id,
  planCal: ts,
  createdAt: { req: ts },
  startedAt: ts,
  bucketAt: ts,
  doneAt: ts,
}

export const STAGE: Fields<Stage> = {
  id: { req: id },
  title: { req: str(2000) },
  outcome: { req: str() },
  status: { req: oneOf(['done', 'current', 'upcoming'] as const) },
  summary: str(),
  startedAt: ts,
  doneAt: ts,
}

export const ARTIFACT: Fields<Artifact> = {
  id: { req: id },
  taskId: { req: id },
  title: { req: str(2000) },
  kind: { req: oneOf(['rewrite', 'text', 'list'] as const) },
  context: str(100_000),
  before: str(100_000),
  after: { req: str(100_000) },
  note: { req: str() },
  use: oneOf(['result', 'steps', 'step'] as const),
  status: { req: oneOf(['draft', 'adopted'] as const) },
  createdAt: { req: ts },
  updatedAt: { req: ts },
}

export const TIMELINE: Fields<TimelineEvent> = {
  id: { req: id },
  at: { req: ts },
  kind: { req: oneOf(['action', 'artifact', 'outcome', 'adjust', 'progress'] as const) },
  title: { req: str(2000) },
  detail: str(),
  taskId: id,
  artifactId: id,
  outcomeId: id,
}

export const OUTCOME: Fields<Outcome> = {
  id: { req: id },
  title: { req: str(2000) },
  status: { req: oneOf(['waiting', 'positive', 'neutral', 'negative'] as const) },
  result: str(),
  at: { req: ts },
  createdAt: ts,
}

export const WIN: Fields<Win> = {
  id: { req: id },
  title: { req: str(2000) },
  day: { req: day },
  createdAt: { req: ts },
}

export const MESSAGE: Fields<ChatMessage> = {
  id: { req: id },
  role: { req: oneOf(['assistant', 'user'] as const) },
  text: { req: str(100_000) },
  at: { req: ts },
  action: nested<NonNullable<ChatMessage['action']>>({ label: { req: str(200) }, kind: { req: oneOf(['artifact', 'page', 'task'] as const) }, target: { req: str(200) } }),
}

/** 列表字段 → 记录的白名单 */
export const LISTS: {
  stages: Fields<Stage>
  tasks: Fields<Task>
  artifacts: Fields<Artifact>
  events: Fields<TimelineEvent>
  outcomes: Fields<Outcome>
  wins: Fields<Win>
  messages: Fields<ChatMessage>
} = {
  stages: STAGE,
  tasks: TASK,
  artifacts: ARTIFACT,
  events: TIMELINE,
  outcomes: OUTCOME,
  wins: WIN,
  messages: MESSAGE,
}

type SingleKeys = Exclude<keyof AppState, keyof typeof LISTS>
export const SINGLE: Fields<Pick<AppState, SingleKeys>> = {
  version: { req: int(5, 1000) },
  scenario: { req: oneOf(['normal', 'low', 'resume'] as const) },
  energy: { req: oneOf(['normal', 'low'] as const) },
  energyAt: ts,
  direction: { req: nested<AppState['direction']>({ title: { req: str(2000) }, horizon: { req: str(200) } }) },
  savedDirection: nested<NonNullable<AppState['savedDirection']>>({ title: { req: str(2000) }, savedAt: { req: ts } }),
  adjustCondition: { req: str() },
  planKind: oneOf(['job', 'learn', 'fitness', 'project', 'general'] as const),
  focusTaskId: (v, w) => (v === null ? null : id(v, w)),
  resume: (v, w) =>
    v === null
      ? null
      : nested<NonNullable<AppState['resume']>>({ taskId: { req: id }, artifactId: { req: id }, at: { req: ts }, where: { req: str(500) }, cursor: { req: int(0, 1e7) } })(v, w),
  justCompleted: (v, w) =>
    v === null
      ? null
      : nested<NonNullable<AppState['justCompleted']>>({ taskId: { req: id }, artifactId: id, feedback: oneOf(['ok', 'hard', 'more'] as const) })(v, w),
}
