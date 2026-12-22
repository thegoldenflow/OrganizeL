/*
 * 检查前端发来的一条行为记录（server/activity.ts 用）。单独放一个文件、不连数据库，
 * 这样前端的测试也能拿演示历史来过一遍这里的检查（test/fields.test.ts）。
 */

export const MAX_ITEMS = 500
const MAX_DATA_CHARS = 4000
export const ID_RE = /^[\w.:-]{1,100}$/
export const TYPE_RE = /^[a-z][a-z_]{1,39}$/
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
/** 只有服务器自己生成的类型（升级时导入的旧进展记录），前端不能发 */
const SERVER_ONLY_TYPES = new Set(['timeline'])

export interface Row {
  id: string
  at: string
  tz: string | null
  offsetMin: number | null
  day: string
  type: string
  taskId: string | null
  stageId: string | null
  data: string | null
  source: 'app' | 'demo'
}

const tzOk = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const optText = (v: unknown, max: number) => (v === undefined || v === null ? null : typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined)

/** 检查一条记录，返回要存的行或出错原因 */
export function checkActivity(x: unknown, isDemo: boolean): Row | string {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return '不是对象'
  const a = x as Record<string, unknown>
  if (typeof a.id !== 'string' || !ID_RE.test(a.id)) return 'id 不对'
  if (typeof a.type !== 'string' || !TYPE_RE.test(a.type) || SERVER_ONLY_TYPES.has(a.type)) return 'type 不对'

  const t = typeof a.at === 'string' ? Date.parse(a.at) : NaN
  if (!Number.isFinite(t)) return 'at 不是时间'
  // 允许设备时钟快一点；离谱的未来时间多半是时钟坏了
  if (t > Date.now() + 36 * 3600_000 || t < Date.parse('2024-01-01')) return 'at 超出范围'

  if (typeof a.day !== 'string' || !DAY_RE.test(a.day) || !Number.isFinite(Date.parse(a.day))) return 'day 不对'
  // 本地日期和 UTC 日期最多差一天多（时区 + 凌晨 5 点换天）
  if (Math.abs(Date.parse(a.day) - t) > 3 * 86400_000) return 'day 和 at 对不上'

  const tz = optText(a.tz, 64)
  if (tz === undefined || (tz && !tzOk(tz))) return 'tz 不对'
  const off = a.offsetMin
  if (off !== undefined && off !== null && !(Number.isInteger(off) && Math.abs(off as number) <= 18 * 60)) return 'offsetMin 不对'

  const taskId = optText(a.taskId, 100)
  const stageId = optText(a.stageId, 100)
  if (taskId === undefined || stageId === undefined) return 'taskId / stageId 不对'

  let data: string | null = null
  if (a.data !== undefined && a.data !== null) {
    if (typeof a.data !== 'object' || Array.isArray(a.data)) return 'data 必须是对象'
    data = JSON.stringify(a.data)
    if (data.length > MAX_DATA_CHARS) return 'data 太大'
  }

  // 只有演示账号的模拟历史能标成 demo；import 只能由服务器自己生成
  const source = a.source === 'demo' && isDemo ? 'demo' : 'app'
  return { id: a.id, at: new Date(t).toISOString(), tz, offsetMin: (off as number | null | undefined) ?? null, day: a.day, type: a.type, taskId, stageId, data, source }
}
