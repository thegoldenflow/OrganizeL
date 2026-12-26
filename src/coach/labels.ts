import { eligibility } from './rounds'
import type { Exclusion, FamilyOrUnknown, Identity, OutcomeAnswer, Round, StartMode } from './types'

/*
 * 每一轮的三项标签（P3，纯函数，每次都从全部轮次重新算）：
 *
 *   本轮启动 success    五分钟内（含第 300 秒）动手，而且动手前没有追加求助（G04、G06）
 *   提示前启动 independent  动手早于任何实际显示的提示和求助（G07 的“本轮”指标）
 *   下次自主 delayed    这一轮结束后七天内（含整七天），紧挨着的下一轮同类事在前 20 秒（不含 20 秒）、求助前动手（G07 的“下次”指标）
 *   提示负担 tooMuch    结束时评价“有点多”（没评价是 null，不当成满意，G05）
 *
 * 规则对照 V2 的 policy.js outcome() / learn()，让 P4 能用同一批虚构轨迹比对新旧两边的记录：
 *   - 没检测到动手、也没有明确回答的，是未知（null），不是失败。明确回答“没有”才是 0。
 *   - 结束时“是的，我已动手”没有动手时刻：算启动，但分不出和求助谁先谁后，有求助就不算独立；也给不出前 20 秒的判断。
 *   - 短时间离开、没有求助、也没显示过提示的，没有证据，不算失败。
 *   - 中断、续做、稍后继续、撤回、观察中途暂停或切走、演示、分类未知、钟表倒退、冲突的轮次都没有标签，而且会切断“下次自主”的关联：
 *     不会跳过中间那一轮，把前一轮接到后一轮上（G09）。
 *   - 计划提示（hint_planned）不算曝光，只有实际显示（hint_shown）算（G06）。
 *
 * 研究里的静默复测（第三个自主指标）在 P6 的实验里单独计分，不在这里。
 */

export const WINDOW_MS = 300_000
export const LEAD_MS = 20_000
export const NEXT_MS = 7 * 86_400_000

export type Bit = 0 | 1 | null

/** 没有标签的原因：可用于学习的排除原因，加上观察本身的问题 */
export type NoLabel = Exclusion | 'parked' | 'broken' | 'unsure' | 'no_evidence' | 'short'

export const NO_LABEL_TEXT: Record<NoLabel, string> = {
  demo: '演示数据',
  open: '还没结束',
  interrupted: '中途看不到（页面关了或刷新了）',
  unknown_category: '分类未知',
  clock_back: '钟表倒退过',
  conflict: '两个窗口写了不同的内容',
  resumed: '续做，不算新的一次开始',
  away: '开始动手前切走过',
  withdrawn: '你撤回了这一轮',
  parked: '稍后继续的轮次只留回顾',
  broken: '开始动手前暂停或切走过，观察中断',
  unsure: '你选了“不确定”',
  no_evidence: '没检测到动手，也没有确认',
  short: '很快就离开了，没有证据',
}

export interface RoundOutcome {
  round: string
  task: string
  family: FamilyOrUnknown
  mode?: StartMode
  startedAt: string
  endedAt?: string
  /** 有没有三项里的“本轮”标签 */
  labeled: boolean
  noLabel?: NoLabel
  /** 五分钟内动手（不管有没有求助） */
  any: Bit
  success: Bit
  independent: Bit
  /** 这一轮作为“下一次机会”时的表现：前 20 秒、求助前动手 */
  early: Bit
  /** 从紧挨着的下一轮同类事接过来的“下次自主” */
  delayed: Bit
  /** 五分钟内有追加求助，而且在动手之前（或分不出先后） */
  rescue: boolean
  /** 这一轮实际显示过提示（计划的不算） */
  shown: boolean
  tooMuch: boolean | null
  more: boolean
  answer: OutcomeAnswer | null
}

const ms = (iso?: string) => (iso ? Date.parse(iso) : Infinity)

/** 一轮自己的标签（不含“下次自主”，那个要看下一轮） */
export function outcomeOf(r: Round, identity: Pick<Identity, 'scope'>): RoundOutcome {
  const base: RoundOutcome = {
    round: r.id,
    task: r.task,
    family: r.category.family,
    mode: r.mode,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    labeled: false,
    any: null,
    success: null,
    independent: null,
    early: null,
    delayed: null,
    rescue: false,
    shown: false,
    tooMuch: r.burden ? r.burden === 'many' : null,
    more: r.burden === 'few',
    answer: r.answer,
  }
  const none = (why: NoLabel): RoundOutcome => ({ ...base, noLabel: why })
  const ex = eligibility(r, identity).reasons
  if (ex.length) return none(ex[0])
  if (r.status === 'parked') return none('parked')

  const at = ms(r.startedAt)
  const start = ms(r.evidence.firstActionAt)
  const request = ms(r.evidence.firstHelpAt)
  const hint = ms(r.firstHintAt)
  const end = ms(r.endedAt)
  // 第一次动手之前、五分钟之内暂停或切走：这段看不到，不能当成没动手（G08）
  if (r.firstBreakAt && ms(r.firstBreakAt) < Math.min(start, at + WINDOW_MS)) return none('broken')

  const answer = r.answer ?? 'detected'
  if (answer === 'unsure') return none('unsure')
  const any: Bit = answer === 'no' ? 0 : answer === 'yes' ? 1 : start === Infinity ? null : start <= at + WINDOW_MS ? 1 : 0
  if (any === null) return none('no_evidence')
  // 求助在五分钟内，而且在动手之前、同一刻，或者动手时刻不知道（结束时才说“是”）
  const rescue = request <= at + WINDOW_MS && (answer === 'yes' || request <= start)
  const shown = hint !== Infinity
  if (!any && !rescue && !shown && end < at + WINDOW_MS) return none('short')
  const success: Bit = any === 1 && !rescue ? 1 : 0
  // 提示前启动：动手严格早于任何提示和求助。结束时才说“是”的，分不出先后：有提示或求助就是未知
  const independent: Bit =
    any === 0 ? 0 : answer === 'yes' ? (hint === Infinity && request === Infinity ? 1 : null) : start < hint && start < request ? 1 : 0
  const early: Bit = answer === 'yes' ? null : any && start < at + LEAD_MS && start < request ? 1 : request < at + LEAD_MS || end >= at + LEAD_MS ? 0 : null
  return { ...base, labeled: true, any, success, independent, early, rescue, shown }
}

/**
 * 全部轮次的标签。“下次自主”只接紧挨着的下一轮同类事（不管那一轮有没有标签）：下一轮没有标签，或者隔了七天以上，就是缺失。
 * 按开始时间排；同类指训练分类相同（未分类的不成序列）。
 */
export function outcomes(rounds: Round[], identity: Pick<Identity, 'scope'>): RoundOutcome[] {
  const list = rounds.map((r) => outcomeOf(r, identity))
  const byFamily = new Map<FamilyOrUnknown, RoundOutcome[]>()
  for (const o of list) {
    if (o.family === 'unknown') continue
    const l = byFamily.get(o.family)
    if (l) l.push(o)
    else byFamily.set(o.family, [o])
  }
  for (const seq of byFamily.values()) {
    seq.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.round.localeCompare(b.round))
    for (let i = 0; i < seq.length - 1; i++) {
      const cur = seq[i]
      const next = seq[i + 1]
      if (!cur.labeled || !cur.endedAt) continue
      const gap = ms(next.startedAt) - ms(cur.endedAt)
      cur.delayed = gap >= 0 && gap <= NEXT_MS && next.labeled ? next.early : null
    }
  }
  return list
}

export interface Rate {
  yes: number
  /** 有效分母：有这一项标签的轮次（缺失不算失败） */
  n: number
}

const rate = (vals: Bit[]): Rate => ({ yes: vals.filter((v) => v === 1).length, n: vals.filter((v) => v !== null).length })

export interface FamilyStats {
  family: FamilyOrUnknown
  /** 三项标签各自的分母（J09：可以不同） */
  start: Rate
  next: Rate
  burden: Rate
  independent: Rate
  /** 最近 40 轮用过的方式：几轮、几轮有本轮启动 */
  modes: Partial<Record<StartMode | 'other', { n: number; success: number }>>
  rounds: number
  labeled: number
}

/** 按训练分类汇总（J09、G07）。只看有标签的；最近 40 轮的方式分布 */
export function familyStats(list: RoundOutcome[]): FamilyStats[] {
  const fams = new Map<FamilyOrUnknown, RoundOutcome[]>()
  for (const o of list) {
    const l = fams.get(o.family)
    if (l) l.push(o)
    else fams.set(o.family, [o])
  }
  const out: FamilyStats[] = []
  for (const [family, all] of fams) {
    if (family === 'unknown') continue
    const recent = [...all].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 40)
    const modes: FamilyStats['modes'] = {}
    for (const o of recent) {
      if (!o.labeled) continue
      const k = o.mode ?? 'other'
      const m = (modes[k] ??= { n: 0, success: 0 })
      m.n++
      if (o.success === 1) m.success++
    }
    out.push({
      family,
      start: rate(all.map((o) => o.success)),
      next: rate(all.map((o) => o.delayed)),
      // 提示负担和 V2 一样只在这一轮有标签时才算（没评价的不算满意）
      burden: rate(all.map((o) => (!o.labeled || o.tooMuch === null ? null : o.tooMuch ? 1 : 0))),
      independent: rate(all.map((o) => o.independent)),
      modes,
      rounds: all.length,
      labeled: all.filter((o) => o.labeled).length,
    })
  }
  return out.sort((a, b) => b.rounds - a.rounds)
}

/** 全部类别合起来的本轮、下次两个自主指标（G07：分开展示，分母各自算） */
export function overall(list: RoundOutcome[]) {
  const known = list.filter((o) => o.family !== 'unknown')
  return { independent: rate(known.map((o) => o.independent)), delayed: rate(known.map((o) => o.delayed)), start: rate(known.map((o) => o.success)) }
}

/**
 * 这一轮最后算不算“启动过”（七天回顾、轮次列表用）：明确说是 → 是；明确说没有 → 五分钟内的检测作废（之后的动手照算）；
 * 其余按记录（有效编辑或自报，不管在不在五分钟内）
 */
export function finalStarted(r: Round): boolean {
  if (r.answer === 'yes') return true
  if (r.evidence.started !== 'yes') return false
  if (r.answer === 'no') return ms(r.evidence.firstActionAt) > ms(r.startedAt) + WINDOW_MS
  return true
}

/* ---------------- 七天回顾的两种日界（J01） ---------------- */

/** 当时所在时区的自然日（零点换天）。没有偏移量时返回 null：不拿现在的时区去猜 */
export function naturalDay(iso: string, offsetMin: number | undefined | null): string | null {
  if (typeof offsetMin !== 'number' || !Number.isFinite(offsetMin)) return null
  const d = new Date(Date.parse(iso) + offsetMin * 60_000)
  return d.toISOString().slice(0, 10)
}

export interface WeekBoard {
  /** 七天（最早的在前）：列名用自然日的日期 */
  days: string[]
  /** 每天完成几件：按任务日（凌晨 5 点前算前一天），按事项 / 周期事项的这一次 / 计划外补记去重 */
  done: number[]
  /** 每天启动几轮：按轮次开始时所在时区的自然日（零点换天），按轮次去重，续做不另算 */
  starts: number[]
  /** 七天里没有时区信息、没法归到哪天的轮次（不猜成现在的时区） */
  unknownTz: number
}

/** 七天回顾（J01）：任务完成和启动轮次并列，各用各的日界 */
export function weekBoard(items: { kind: string; day: string; key: string }[], rounds: Round[], today: string, counted: ReadonlySet<string>): WeekBoard {
  const days: string[] = []
  const base = Date.parse(`${today}T00:00:00Z`)
  for (let i = 6; i >= 0; i--) days.push(new Date(base - i * 86_400_000).toISOString().slice(0, 10))
  const index = new Map(days.map((d, i) => [d, i]))
  const done = days.map(() => 0)
  const seen = new Set<string>()
  for (const x of items) {
    if (!counted.has(x.kind) || seen.has(x.key)) continue
    seen.add(x.key)
    const i = index.get(x.day)
    if (i !== undefined) done[i]++
  }
  const starts = days.map(() => 0)
  let unknownTz = 0
  for (const r of rounds) {
    if (r.resumed || !finalStarted(r)) continue
    const d = naturalDay(r.startedAt, r.offsetMin)
    if (d === null) {
      // 只数落在这七天附近的（按 UTC 粗看），免得把很久以前的也算进“没法归日”
      const utc = r.startedAt.slice(0, 10)
      if (utc >= days[0] && utc <= today) unknownTz++
      continue
    }
    const i = index.get(d)
    if (i !== undefined) starts[i]++
  }
  return { days, done, starts, unknownTz }
}
