import type { KV } from '../coach/log'
import type { Prior } from '../coach/cohort'
import { activePair, exportPairs, newPair, type ExportPair, type Pair } from './pairs'
import { create, current, output, type Trial, type TrialExport } from './trial'

/*
 * 研究记录在这台设备上的存法（P6）。键是 <身份键>-research，和陪跑事件（<身份键>-coach-seg-…）分开：
 *   - 不进陪跑事件，日常模型重建时根本读不到（实验和日常学习隔离）
 *   - 不上传、不进任务快照；清空当前档案时一起删掉
 *
 * 每次改动都先重新读存储里最新的一份再改（mutate）：两个窗口同时开着，后一个读到的是前一个已经写进去的分配，
 * 不会各抽一次（K03）。浏览器里另用 Web Locks 把读、改、写包成一段，别的窗口要等这一段做完。
 */

export interface ResearchData {
  v: 1
  pairs: Pair[]
  trial: Trial | null
  /** K03/K06 的回退：暂停新入组。已有的分配和事件照旧保留、可导出复算 */
  pausedNew?: boolean
}

export const emptyResearch = (): ResearchData => ({ v: 1, pairs: [], trial: null })

export function readResearch(kv: Pick<KV, 'getItem'>, key: string): ResearchData {
  try {
    const d = JSON.parse(kv.getItem(key) ?? 'null') as ResearchData | null
    if (d && d.v === 1 && Array.isArray(d.pairs)) return { v: 1, pairs: d.pairs, trial: d.trial ?? null, ...(d.pausedNew ? { pausedNew: true } : {}) }
  } catch {
    /* 坏了就当没有，不覆盖：下面 mutate 写之前会先读 */
  }
  return emptyResearch()
}

export type WriteFail = 'quota' | 'unavailable'

/** 读最新的一份 → fn 改 → 改了才写回。fn 返回 false 表示没改。写不进去时抛出，调用方结束本次观察并记原因 */
export function mutate(kv: Pick<KV, 'getItem' | 'setItem'>, key: string, fn: (d: ResearchData) => boolean | void): ResearchData {
  const d = readResearch(kv, key)
  const changed = fn(d)
  if (changed !== false) kv.setItem(key, JSON.stringify(d))
  return d
}

/** 浏览器里：同一个键的读改写排队（别的窗口等这一段做完）。没有 Web Locks 时直接做（单个 JS 线程内本来就是一段） */
export async function withLock<T>(name: string, fn: () => T): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks
  if (!locks?.request) return fn()
  return locks.request(name, () => fn())
}

/* ---------- 入组（暂停新入组时一律拒绝，K03/K06 的回退） ---------- */

export type EnrollResult = 'ok' | 'paused' | 'busy'

/** 新开一对配对练习：暂停新入组、已有一对没结束、独立启动计划有一轮在等或进行中，都不开 */
export function enrollPair(d: ResearchData, id: string, demo: boolean, at: number, reverse: boolean): EnrollResult {
  if (d.pausedNew) return 'paused'
  if (activePair(d.pairs) || (d.trial && current(d.trial))) return 'busy'
  const n = d.pairs.filter((r) => r.demo === demo).length
  d.pairs.unshift(newPair(id, n, demo, at, reverse))
  return 'ok'
}

/** 登记十六天计划：暂停新入组、已经登记过、配对练习没结束，都不登记。cap 是本人现在的帮助上限（至少 4 才能参加） */
export function enrollTrial(d: ResearchData, id: string, at: number, rotation: number, cap: number, prior: Prior | null): EnrollResult | 'cap' {
  if (d.pausedNew) return 'paused'
  if (d.trial || activePair(d.pairs)) return 'busy'
  if (cap < 4) return 'cap'
  d.trial = create(id, at, rotation, cap >= 5 ? 5 : 4, prior)
  return 'ok'
}

/* ---------- 研究导出的白名单（K04、K07） ---------- */

const PAIR_KEYS = ['id', 'protocol', 'index', 'demo', 'reverse', 'duration', 'assignment', 'A', 'B']
const STAGE_KEYS = ['at', 'state', 'events', 'result', 'reason']
const EVENT_KEYS = ['kind', 'ms']
const RESULT_KEYS = ['any', 'independent', 'reason']
const ASSIGN_KEYS = ['pSelf', 'u', 'action', 'assignedAt']
const TRIAL_KEYS = ['schema', 'id', 'rotation', 'cap', 'assignment', 'stopped', 'pooled', 'lock', 'slots']
const TRIAL_ASSIGN_KEYS = ['u', 'p', 'group']
const SLOT_KEYS = ['phase', 'day', 'item', 'state', 'arm', 'offset', 'events']
const LOCK_KEYS = ['policy', 'model']
/** 字符串只能是这些取值或编号：没有任何自由文字 */
const STRINGS = new Set([
  'paired-writing.v1', 'transfer.1', 'waiting', 'active', 'closed', 'missed', 'cancelled', 'open', 'help', 'shown', 'candidate', 'gap', 'covered',
  'missing', 'no_edit', 'before_help', 'with_help', 'late', 'hidden', 'no_assignment', 'exit', 'aborted', 'quota', 'restored', 'self', 'direct', 'adaptive', 'fixed',
  'base', 'practice', 'post', 'retain', 'contextual.2', 'logit.1',
])
const ID_RE = /^[A-Za-z0-9-]{1,64}$/

function keysOnly(o: unknown, keys: string[], where: string) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error(`${where} 不是对象`)
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw Error(`${where} 里不能有 ${k}`)
}
function values(o: unknown, where: string): void {
  if (o === null || typeof o === 'number' || typeof o === 'boolean') return
  if (typeof o === 'string') {
    if (!STRINGS.has(o) && !(where.endsWith('.id') && ID_RE.test(o))) throw Error(`${where} 的值不在白名单里`)
    return
  }
  if (Array.isArray(o)) return o.forEach((x, i) => values(x, `${where}[${i}]`))
  if (typeof o === 'object') for (const [k, v] of Object.entries(o)) values(v, `${where}.${k}`)
}

/** 检查一份研究导出：只有白名单里的键，字符串只能是枚举或编号。不合格就抛出，不下载 */
export function checkExport(file: { schema: number; exportedAt: string; pairs?: ExportPair[]; trial?: TrialExport | null }) {
  keysOnly(file, ['schema', 'exportedAt', 'pairs', 'trial'], '导出')
  if (file.schema !== 1 || Number.isNaN(Date.parse(file.exportedAt))) throw Error('导出的版本或时间不对')
  for (const [i, p] of (file.pairs ?? []).entries()) {
    keysOnly(p, PAIR_KEYS, `pairs[${i}]`)
    if (p.assignment) keysOnly(p.assignment, ASSIGN_KEYS, `pairs[${i}].assignment`)
    for (const ph of ['A', 'B'] as const) {
      keysOnly(p[ph], STAGE_KEYS, `pairs[${i}].${ph}`)
      if (p[ph].result) keysOnly(p[ph].result, RESULT_KEYS, `pairs[${i}].${ph}.result`)
      p[ph].events.forEach((e, j) => keysOnly(e, EVENT_KEYS, `pairs[${i}].${ph}.events[${j}]`))
    }
    values(p, `pairs[${i}]`)
  }
  if (file.trial) {
    const t = file.trial
    keysOnly(t, TRIAL_KEYS, 'trial')
    if (t.assignment) keysOnly(t.assignment, TRIAL_ASSIGN_KEYS, 'trial.assignment')
    keysOnly(t.lock, LOCK_KEYS, 'trial.lock')
    t.slots.forEach((s, i) => {
      keysOnly(s, SLOT_KEYS, `trial.slots[${i}]`)
      s.events.forEach((e, j) => keysOnly(e, EVENT_KEYS, `trial.slots[${i}].events[${j}]`))
    })
    values({ ...t, id: undefined }, 'trial')
    if (!ID_RE.test(t.id)) throw Error('trial.id 格式不对')
  }
  return file
}

/** 配对实验的导出文件 */
export function pairsFile(d: ResearchData, now = new Date()) {
  return checkExport({ schema: 1, exportedAt: now.toISOString(), pairs: exportPairs(d.pairs) })
}
/** 独立启动验证的导出文件 */
export function trialFile(d: ResearchData, now = new Date()) {
  if (!d.trial) throw Error('还没有登记计划')
  return checkExport({ schema: 1, exportedAt: now.toISOString(), trial: output(d.trial) })
}
