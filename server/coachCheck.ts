/*
 * 检查前端发来的一条陪跑事件（src/coach/types.ts 的 CoachEvent）。不合格返回原因，合格返回要存的一行。
 *
 * data 里只允许列出来的键，值只能是短的枚举值、数字或真假：不收任务标题、草稿正文这类自由文字
 * （正文不进行为记录，L05）。
 */

export interface CoachRow {
  id: string
  round: string
  seq: number
  type: string
  at: string
  offsetMin: number
  tz: string | null
  page: string
  mono: number
  source: 'app'
  corrects: string | null
  data: Record<string, string | number | boolean | null> | null
}

export const MAX_COACH_ITEMS = 500

const ID_RE = /^[A-Za-z0-9:_-]{1,120}$/
const PAGE_RE = /^[A-Za-z0-9_-]{1,40}$/
const ENUM_RE = /^[\p{L}\p{N}._-]{1,24}$/u

/** P6：专家占比按“exp + 专家偏好的方案编号（0–9）”存 */
const EXPERT_KEYS = Array.from({ length: 10 }, (_, i) => `exp${i}`)

/** 每种事件允许的 data 键 */
const DATA_KEYS: Record<string, string[]> = {
  round_start: ['task', 'entry', 'planning', 'family', 'catSource', 'catVersion', 'sync', 'parent', 'mode', 'resume', 'effort'],
  help_request: ['via'],
  help_reason: ['reason'],
  hint_shown: ['kind'],
  edit: ['target', 'input'],
  paste: ['target'],
  self_report: ['via'],
  ai_draft: [],
  task_complete: [],
  complete_undo: [],
  // activeMs：不算暂停和切走的专注毫秒数；burden：提示量评价；note：有没有给下次留话（不收文字）
  round_end: ['status', 'why', 'activeMs', 'burden', 'note', 'queued'],
  category_fix: ['task', 'family', 'scope'],
  // P2 本轮面板
  mode_set: ['mode'],
  pause: [],
  unpause: [],
  self_step: [],
  try_start: ['minutes', 'reason'],
  quiet_set: ['on'],
  away: ['ms'],
  // P3 回顾里的更正
  outcome_fix: ['answer'],
  fix_undo: [],
  burden_fix: ['burden'],
  learn_set: ['use'],
  hint_planned: ['kind', 'ms'],
  // P4 自适应陪跑的决策快照：只有数字、枚举和真假，理由是代码不是文字
  decision: [
    'arm', 'best', 'cap', 'n', 'nNext', 'nBurden', 'reason', 'period', 'effort', 'pStart', 'pNext', 'pBurden', 'unc', 'eps', 'draw', 'explored', 'policy', 'model', 'version',
    // P6：群体参考（是否混入、三项权重、贡献人数、各专家占比、群体包指纹）、理由前缀、扩展策略的复核
    'prefix', 'poolWait', 'pooled', 'poolW', 'poolWN', 'poolWB', 'people', ...EXPERT_KEYS, 'pkg',
    'chFrom', 'chTo', 'chAge', 'chW', 'chCand', 'chNeed', 'chGotW', 'chGotN',
  ],
  plan_cancel: [],
  // P5：请过一次 AI 建议。只有种类和结果，不收标题、建议原文
  ai_suggest: ['ask', 'result'],
}
/** 这些键的值是前端生成的编号（任务、轮次），不是枚举 */
const ID_KEYS = new Set(['task', 'parent'])
/** 这些键只能是真假、只能是数字：防止把短文字（例如给下次的留话）塞进来 */
const BOOL_KEYS = new Set(['sync', 'resume', 'note', 'queued', 'on', 'use', 'explored', 'pooled'])
const NUM_KEYS = new Set([
  'activeMs', 'minutes', 'ms', 'arm', 'best', 'cap', 'n', 'nNext', 'nBurden', 'pStart', 'pNext', 'pBurden', 'unc', 'eps', 'draw',
  'poolWait', 'poolW', 'poolWN', 'poolWB', 'people', ...EXPERT_KEYS, 'chFrom', 'chTo', 'chAge', 'chW', 'chCand', 'chNeed', 'chGotW', 'chGotN',
])
/** 取值有固定格式、但列不全的键：按格式收 */
const PATTERN_KEYS: Record<string, RegExp> = { pkg: /^c[12]-[0-9a-f]{8}$/ }
/**
 * 取值固定的键只收这些值。其余短字符串只看格式（ENUM_RE），而格式挡不住十几个汉字的短句，
 * 所以凡是取值能列全的都列出来（P3 起）
 */
const ENUM_VALUES: Record<string, ReadonlySet<string>> = {
  answer: new Set(['detected', 'yes', 'no', 'unsure']),
  burden: new Set(['ok', 'many', 'few', 'none']),
  mode: new Set(['quiet', 'nudge', 'direct', 'self', 'guide', 'auto']),
  reason: new Set([
    'unknown', 'too_big', 'distracted', 'afraid', 'boring', 'tired', 'missing', 'cap0', 'too_much', 'fast', 'more', 'cold', 'ranked', 'explore', 'fallback',
    // P6
    'pooled', 'pool_experts', 'pool_miss', 'pool_back', 'pool_retry', 'follow', 'keep', 'recheck', 'search_uncovered', 'search_new', 'change_search', 'change_to',
  ]),
  prefix: new Set(['pool_wait', 'mismatch']),
  period: new Set(['night', 'morning', 'afternoon', 'evening', 'unknown']),
  policy: new Set(['contextual.2', 'contextual.3', 'contextual.8', 'fallback']),
  model: new Set(['logit.1', 'none']),
  version: new Set(['coach.2', 'coach.1', 'fallback']),
  effort: new Set(['easy', 'normal', 'hard', 'unknown']),
  status: new Set(['completed', 'ended', 'parked', 'left', 'interrupted']),
  entry: new Set(['self', 'stuck', 'ai', 'focus', 'round', 'quick']),
  scope: new Set(['current', 'history']),
  ask: new Set(['step', 'steps', 'stuck']),
  result: new Set(['ok', 'offline', 'timeout', 'down', 'stale', 'required', 'bad', 'not_ready', 'off', 'cancelled']),
}

export function checkCoachEvent(x: unknown, now = Date.now()): CoachRow | string {
  if (!x || typeof x !== 'object') return '不是对象'
  const e = x as Record<string, unknown>
  if (typeof e.id !== 'string' || !ID_RE.test(e.id)) return 'id 格式不对'
  if (typeof e.round !== 'string' || !ID_RE.test(e.round)) return 'round 格式不对'
  if (typeof e.type !== 'string' || !(e.type in DATA_KEYS)) return `不认识的事件类型：${String(e.type)}`
  if (!Number.isInteger(e.seq) || (e.seq as number) < 0 || (e.seq as number) > 10_000_000) return 'seq 必须是非负整数'
  const t = typeof e.at === 'string' ? Date.parse(e.at) : NaN
  if (Number.isNaN(t) || t < Date.UTC(2020, 0, 1) || t > now + 86_400_000) return 'at 不是合理的时间'
  if (!Number.isInteger(e.offsetMin) || Math.abs(e.offsetMin as number) > 14 * 60) return 'offsetMin 不对'
  if (e.tz !== undefined && (typeof e.tz !== 'string' || e.tz.length > 64)) return 'tz 不对'
  if (typeof e.page !== 'string' || !PAGE_RE.test(e.page)) return 'page 格式不对'
  if (typeof e.mono !== 'number' || !Number.isFinite(e.mono) || e.mono < 0) return 'mono 不对'
  if (e.source !== 'app') return '只收应用里记下的事件'
  if (e.corrects !== undefined && (typeof e.corrects !== 'string' || !ID_RE.test(e.corrects))) return 'corrects 格式不对'
  let data: CoachRow['data'] = null
  if (e.data !== undefined) {
    if (!e.data || typeof e.data !== 'object' || Array.isArray(e.data)) return 'data 必须是对象'
    const allowed = DATA_KEYS[e.type]
    data = {}
    for (const [k, v] of Object.entries(e.data as Record<string, unknown>)) {
      if (!allowed.includes(k)) return `data 里不能有 ${k}`
      if (BOOL_KEYS.has(k) && typeof v !== 'boolean') return `data.${k} 只能是 true 或 false`
      if (NUM_KEYS.has(k) && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) return `data.${k} 只能是不小于 0 的数字`
      if (ENUM_VALUES[k] && !(typeof v === 'string' && ENUM_VALUES[k].has(v))) return `data.${k} 的值不对`
      if (PATTERN_KEYS[k] && !(typeof v === 'string' && PATTERN_KEYS[k].test(v))) return `data.${k} 的值不对`
      if (v === null || typeof v === 'boolean') data[k] = v
      else if (typeof v === 'number' && Number.isFinite(v)) data[k] = v
      else if (typeof v === 'string' && (ID_KEYS.has(k) ? ID_RE.test(v) : ENUM_RE.test(v))) data[k] = v
      else return `data.${k} 的值不对`
    }
  }
  return {
    id: e.id,
    round: e.round,
    seq: e.seq as number,
    type: e.type,
    at: new Date(t).toISOString(),
    offsetMin: e.offsetMin as number,
    tz: (e.tz as string | undefined) ?? null,
    page: e.page,
    mono: e.mono,
    source: 'app',
    corrects: (e.corrects as string | undefined) ?? null,
    data,
  }
}

/** 同一个编号的两份内容是否一样（不比较哪个页面写的、单调时钟：同一件事可能由两个窗口各补写一次） */
export function sameCoachContent(a: Pick<CoachRow, 'round' | 'type' | 'corrects' | 'data'>, b: Pick<CoachRow, 'round' | 'type' | 'corrects' | 'data'>) {
  const norm = (d: CoachRow['data']) => JSON.stringify(Object.fromEntries(Object.entries(d ?? {}).sort(([x], [y]) => x.localeCompare(y))))
  return a.round === b.round && a.type === b.type && (a.corrects ?? null) === (b.corrects ?? null) && norm(a.data) === norm(b.data)
}
