import type { Category } from '../data/types'
import { FAMILIES } from './category'
import { isStartMode } from './modes'
import type { Burden, CategorySnap, CoachEvent, CoachEventType, Decision, Exclusion, FamilyOrUnknown, Identity, OutcomeAnswer, Round, RoundEndStatus, RoundEntry } from './types'

/*
 * 从陪跑事件推出轮次（纯函数，可以反复算）：
 *   - 按操作编号去重：同一条写了两遍、发了两遍，只算一次；同一个编号两份内容不一样，留最早的一份并标出冲突。
 *   - 动手证据只来自这一轮里的有效编辑和明确的自报。只点“卡住了”、生成草稿、程序填入，都只有接触，动手是“未知”。
 *   - 训练只用能核实的轮次（eligibility）。V1 原有的行为记录（activity）不是这里的输入，旧的“开始接触”不会变成训练样本。
 */

const TYPES = new Set<CoachEventType>([
  'round_start',
  'help_request',
  'help_reason',
  'hint_shown',
  'edit',
  'paste',
  'self_report',
  'ai_draft',
  'task_complete',
  'complete_undo',
  'round_end',
  'category_fix',
  'mode_set',
  'pause',
  'unpause',
  'self_step',
  'try_start',
  'quiet_set',
  'away',
  'outcome_fix',
  'fix_undo',
  'burden_fix',
  'learn_set',
  'hint_planned',
  'decision',
  'plan_cancel',
  'ai_suggest',
])
/** 回顾里的更正：这一轮结束之后才写，照样算进这一轮 */
const REVIEW = new Set<CoachEventType>(['outcome_fix', 'fix_undo', 'burden_fix', 'learn_set'])
const ANSWERS = new Set<OutcomeAnswer>(['detected', 'yes', 'no', 'unsure'])
const ENTRIES = new Set<RoundEntry>(['self', 'stuck', 'ai', 'focus', 'round', 'quick'])
const END = new Set<RoundEndStatus>(['completed', 'ended', 'parked', 'left', 'interrupted'])
const BURDEN = new Set<Burden>(['ok', 'many', 'few'])
const EFFORT = new Set(['easy', 'normal', 'hard'])
const FAMILY_SET = new Set<string>([...FAMILIES, 'unknown'])

/** 形状对不上的（例如把 V1 的 activity 记录塞进来）直接丢掉 */
export function isCoachEvent(x: unknown): x is CoachEvent {
  if (!x || typeof x !== 'object') return false
  const e = x as Partial<CoachEvent>
  return (
    typeof e.id === 'string' &&
    typeof e.round === 'string' &&
    typeof e.seq === 'number' &&
    typeof e.type === 'string' &&
    TYPES.has(e.type as CoachEventType) &&
    typeof e.at === 'string' &&
    !Number.isNaN(Date.parse(e.at)) &&
    typeof e.page === 'string' &&
    typeof e.mono === 'number' &&
    (e.source === 'app' || e.source === 'demo')
  )
}

/** 两条事件内容是否一样（不比较写入它的页面和单调时钟：两个窗口补写同一条“中断”是同一件事） */
export function sameContent(a: CoachEvent, b: CoachEvent) {
  // 键的先后不算（数据库 jsonb 读回来会重新排序）
  const norm = (d: CoachEvent['data']) => JSON.stringify(Object.entries(d ?? {}).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
  return a.round === b.round && a.type === b.type && (a.corrects ?? null) === (b.corrects ?? null) && norm(a.data) === norm(b.data)
}

/** 去重：同一编号留最早的一条；内容不一样的编号另外列出来 */
export function dedupe(events: unknown[]): { events: CoachEvent[]; conflicts: string[] } {
  const byId = new Map<string, CoachEvent>()
  const conflicts = new Set<string>()
  for (const x of events) {
    if (!isCoachEvent(x)) continue
    const had = byId.get(x.id)
    if (!had) {
      byId.set(x.id, x)
      continue
    }
    if (!sameContent(had, x)) conflicts.add(x.id)
    if (x.at < had.at || (x.at === had.at && x.page < had.page)) byId.set(x.id, x)
  }
  return { events: [...byId.values()], conflicts: [...conflicts] }
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** P6 加的可选字段（群体参考、复核）。旧快照没有这些键，读出来也没有 */
export function extraOf(d: NonNullable<CoachEvent['data']>): Partial<Decision> {
  const out: Partial<Decision> = {}
  if (typeof d.prefix === 'string') out.prefix = d.prefix
  if (num(d.poolWait) !== undefined) out.poolWait = num(d.poolWait)
  if (d.pooled === true) {
    out.pooled = true
    out.poolW = num(d.poolW) ?? 0
    out.poolWN = num(d.poolWN) ?? 0
    out.poolWB = num(d.poolWB) ?? 0
    out.people = num(d.people) ?? 0
    const experts = Object.entries(d)
      .filter(([k, v]) => /^exp\d$/.test(k) && num(v) !== undefined)
      .map(([k, v]) => ({ arm: Number(k.slice(3)), share: v as number }))
    if (experts.length) out.experts = experts
  }
  if (typeof d.pkg === 'string') out.pkg = d.pkg
  if (num(d.chFrom) !== undefined) {
    out.change = { from: num(d.chFrom)!, to: num(d.chTo) ?? null, age: num(d.chAge) ?? 0, weight: num(d.chW) ?? 0 }
    if (num(d.chCand) !== undefined) {
      out.change.cand = num(d.chCand)
      out.change.need = num(d.chNeed)
      out.change.got = [num(d.chGotW) ?? 0, num(d.chGotN) ?? 0]
    }
  }
  return out
}

/** 决策快照（P4）：缺了必需的字段就当没有 */
function decisionOf(d: CoachEvent['data']): Decision | undefined {
  if (!d) return undefined
  const arm = num(d.arm)
  if (arm === undefined || !Number.isInteger(arm)) return undefined
  return {
    arm,
    best: num(d.best) ?? arm,
    cap: num(d.cap) ?? 5,
    n: num(d.n) ?? 0,
    nNext: num(d.nNext) ?? 0,
    nBurden: num(d.nBurden) ?? 0,
    reason: str(d.reason) ?? '',
    period: str(d.period) ?? 'unknown',
    effort: str(d.effort) ?? 'unknown',
    pStart: num(d.pStart) ?? 0.5,
    pNext: num(d.pNext) ?? 0.5,
    pBurden: num(d.pBurden) ?? 0.5,
    unc: num(d.unc) ?? 0,
    epsilon: num(d.eps) ?? 0,
    ...(num(d.draw) !== undefined ? { draw: num(d.draw) } : {}),
    explored: d.explored === true,
    policy: str(d.policy) ?? '',
    model: str(d.model) ?? '',
    version: str(d.version) ?? '',
    ...extraOf(d),
  }
}

/** 本人对某件事选的分类（最近的一次），影响之后开始的轮次 */
export function taskOverride(events: CoachEvent[], taskId: string): FamilyOrUnknown | null {
  let best: CoachEvent | null = null
  for (const e of events) {
    if (e.type !== 'category_fix' || e.data?.task !== taskId) continue
    if (!best || e.at > best.at || (e.at === best.at && e.id > best.id)) best = e
  }
  const f = str(best?.data?.family)
  return f && FAMILY_SET.has(f) ? (f as FamilyOrUnknown) : null
}

export function projectRounds(input: unknown[]): { rounds: Round[]; conflicts: string[] } {
  const { events, conflicts } = dedupe(input)
  const conflictSet = new Set(conflicts)
  const byRound = new Map<string, CoachEvent[]>()
  for (const e of events) {
    if (e.type === 'category_fix') continue
    const list = byRound.get(e.round)
    if (list) list.push(e)
    else byRound.set(e.round, [e])
  }
  // 明确更正历史的分类：scope = history 时改掉指定轮次（current 只改当前和以后）
  const historyFix = new Map<string, CoachEvent>()
  for (const e of events) {
    if (e.type !== 'category_fix' || e.data?.scope !== 'history') continue
    const had = historyFix.get(e.round)
    if (!had || e.at > had.at) historyFix.set(e.round, e)
  }

  const rounds: Round[] = []
  for (const [id, list] of byRound) {
    list.sort((a, b) => a.seq - b.seq || a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    const start = list.find((e) => e.type === 'round_start')
    if (!start) continue // 只有零散事件、没有开始的，不算一轮
    const d = start.data ?? {}
    const entry = str(d.entry)
    const family = str(d.family)
    let category: CategorySnap = {
      family: family && FAMILY_SET.has(family) ? (family as FamilyOrUnknown) : 'unknown',
      source: (['rule', 'planning', 'manual', 'none'] as const).find((s) => s === d.catSource) ?? 'none',
      version: str(d.catVersion) ?? '',
    }
    const fix = historyFix.get(id)
    if (fix) {
      const f = str(fix.data?.family)
      if (f && FAMILY_SET.has(f)) category = { family: f as FamilyOrUnknown, source: 'manual', version: category.version }
    }
    const round: Round = {
      id,
      task: str(d.task) ?? '',
      entry: entry && ENTRIES.has(entry as RoundEntry) ? (entry as RoundEntry) : 'self',
      parent: str(d.parent),
      resumed: d.resume === true || !!str(d.parent),
      mode: isStartMode(d.mode) ? d.mode : undefined,
      effort: EFFORT.has(str(d.effort) ?? '') ? (d.effort as Round['effort']) : undefined,
      page: start.page,
      source: start.source,
      planning: str(d.planning) as Category | undefined,
      category,
      startedAt: start.at,
      offsetMin: typeof start.offsetMin === 'number' ? start.offsetMin : undefined,
      status: 'open',
      completedTask: false,
      evidence: { contact: true, started: 'unknown', helpCount: 0, helpReasons: [], pasted: false, aiDraft: false, hintShown: 0 },
      anomalies: [],
      sync: d.sync === true,
      events: list.length,
      pauses: 0,
      selfStep: false,
      tries: [],
      quiet: false,
      awayBeforeStart: false,
      answer: null,
      fixes: [],
      learn: null,
      planCancelled: false,
    }
    const undone = new Set(list.filter((e) => e.type === 'complete_undo' && e.corrects).map((e) => e.corrects!))
    let lastAt = ''
    const action = (e: CoachEvent, source: 'edit' | 'self_report') => {
      if (round.evidence.started === 'yes') return
      round.evidence.started = 'yes'
      round.evidence.startSource = source
      round.evidence.firstActionAt = e.at
    }
    for (const e of list) {
      if (lastAt && e.at < lastAt && round.status === 'open') round.anomalies.push('clock_back')
      if (e.at > lastAt) lastAt = e.at
      if (conflictSet.has(e.id)) round.anomalies.push('conflict')
      if (round.status !== 'open' && e.type !== 'complete_undo' && !REVIEW.has(e.type)) continue // 结束之后的事件不再计入这一轮（更正除外）
      switch (e.type) {
        case 'help_request':
          round.evidence.helpCount++
          round.evidence.firstHelpAt ??= e.at
          break
        case 'help_reason': {
          const r = str(e.data?.reason)
          if (r && !round.evidence.helpReasons.includes(r)) round.evidence.helpReasons.push(r)
          break
        }
        case 'hint_shown':
          round.evidence.hintShown++
          round.firstHintAt ??= e.at
          break
        case 'hint_planned': {
          // 计划在开始后第 ms 毫秒提示：存计划的时刻（不是写下计划的时刻）
          const delay = typeof e.data?.ms === 'number' ? e.data.ms : 0
          round.plannedHintAt ??= new Date(Date.parse(round.startedAt) + delay).toISOString()
          break
        }
        case 'outcome_fix': {
          const a = str(e.data?.answer)
          if (a && ANSWERS.has(a as OutcomeAnswer)) round.fixes.push({ id: e.id, answer: a as OutcomeAnswer, at: e.at, corrects: e.corrects, undone: false })
          break
        }
        case 'fix_undo': {
          const f = round.fixes.find((x) => x.id === e.corrects)
          if (f) f.undone = true
          break
        }
        case 'burden_fix': {
          const b = str(e.data?.burden)
          if (b === 'none') delete round.burden
          else if (b && BURDEN.has(b as Burden)) round.burden = b as Burden
          break
        }
        case 'learn_set':
          if (typeof e.data?.use === 'boolean') round.learn = e.data.use
          break
        case 'edit':
          action(e, 'edit')
          break
        case 'self_report':
          action(e, 'self_report')
          break
        case 'paste':
          round.evidence.pasted = true
          break
        case 'ai_draft':
          round.evidence.aiDraft = true
          break
        case 'task_complete':
          if (!undone.has(e.id)) round.completedTask = true
          break
        case 'mode_set':
          if (isStartMode(e.data?.mode)) round.mode = e.data.mode
          break
        case 'pause':
          round.pauses++
          if (round.evidence.started !== 'yes') round.firstBreakAt ??= e.at
          round.firstAnyBreakAt ??= e.at
          break
        case 'decision':
          round.decision ??= decisionOf(e.data)
          break
        case 'plan_cancel':
          round.planCancelled = true
          break
        case 'ai_suggest':
          // P5：AI 建议只记“拿到过几次”，不是动手证据，也不算提示曝光（F04、F10）
          if (e.data?.result === 'ok') round.aiSuggest = (round.aiSuggest ?? 0) + 1
          break
        case 'self_step':
          round.selfStep = true
          break
        case 'try_start':
          if (typeof e.data?.minutes === 'number') round.tries.push(e.data.minutes)
          break
        case 'quiet_set':
          round.quiet = e.data?.on !== false
          break
        case 'away': {
          const back = typeof e.data?.ms === 'number' ? e.data.ms : 0
          const left = new Date(Date.parse(e.at) - back).toISOString()
          if (!round.firstAnyBreakAt || left < round.firstAnyBreakAt) round.firstAnyBreakAt = left
        }
          if (round.evidence.started !== 'yes') {
            round.awayBeforeStart = true
            // 切走的那段从回来时往前推 ms 毫秒开始
            const ms = typeof e.data?.ms === 'number' ? e.data.ms : 0
            const from = new Date(Date.parse(e.at) - ms).toISOString()
            if (!round.firstBreakAt || from < round.firstBreakAt) round.firstBreakAt = from
          }
          break
        case 'round_end': {
          const s = str(e.data?.status)
          round.status = s && END.has(s as RoundEndStatus) ? (s as RoundEndStatus) : 'left'
          round.endedAt = e.at
          const ms = e.data?.activeMs
          if (typeof ms === 'number' && ms >= 0) round.activeMs = ms
          const b = str(e.data?.burden)
          if (b && BURDEN.has(b as Burden)) round.burden = b as Burden
          if (e.data?.note === true) round.note = true
          break
        }
      }
    }
    round.anomalies = [...new Set(round.anomalies)]
    // 现在有效的更正：没被撤销的最后一次（同一时刻按编号）
    const live = round.fixes.filter((f) => !f.undone)
    round.answer = live.length ? live[live.length - 1].answer : null
    rounds.push(round)
  }
  rounds.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
  return { rounds, conflicts }
}

/**
 * 这一轮能不能用来训练个人模型，不能的话为什么（L02、L07）。
 * 只看陪跑事件推出的轮次：演示账号、模拟历史、没结束的、中途看不到的、分类未知的、钟表倒退的都不用。
 */
export function eligibility(round: Round, identity: Pick<Identity, 'scope'>): { trainable: boolean; reasons: Exclusion[] } {
  const reasons: Exclusion[] = []
  if (identity.scope === 'demo' || round.source === 'demo') reasons.push('demo')
  if (round.status === 'open') reasons.push('open')
  if (round.status === 'interrupted') reasons.push('interrupted')
  if (round.category.family === 'unknown') reasons.push('unknown_category')
  if (round.anomalies.includes('clock_back')) reasons.push('clock_back')
  if (round.anomalies.includes('conflict')) reasons.push('conflict')
  // 续做不是一次新的启动（C16）；第一次动手之前切到后台过，那段时间看不到
  if (round.resumed) reasons.push('resumed')
  if (round.awayBeforeStart) reasons.push('away')
  // 本人在回顾里撤回了这一轮（G09）
  if (round.learn === false) reasons.push('withdrawn')
  return { trainable: reasons.length === 0, reasons }
}

export const EXCLUSION_LABEL: Record<Exclusion, string> = {
  demo: '演示数据',
  open: '还没结束',
  interrupted: '中途看不到（页面关了或刷新了）',
  unknown_category: '分类未知',
  clock_back: '钟表倒退过',
  conflict: '两个窗口写了不同的内容',
  resumed: '续做（接着上次做，不算新的一次开始）',
  away: '开始动手前切走过，那段时间看不到',
  withdrawn: '你在回顾里撤回了，不用于学习',
}

/** 按训练分类分组：同一件任务的不同轮可以落在不同分类里 */
export function byFamily(rounds: Round[]) {
  const out = new Map<FamilyOrUnknown, Round[]>()
  for (const r of rounds) {
    const list = out.get(r.category.family)
    if (list) list.push(r)
    else out.set(r.category.family, [r])
  }
  return out
}
