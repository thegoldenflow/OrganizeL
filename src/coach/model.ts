import { ARMS, autoOutcome, burdenRated, type AutoOutcome } from './adaptive'
import type { FamilyOrUnknown, Identity, Round } from './types'

/*
 * 个人在线模型（P4，H03–H05）：每个身份、每个训练分类一个学习器，三个头分别估计
 * 本轮启动（start）、下次自主（next）、觉得提示太多（burden）。不含任务文字。
 *
 * 逐行移植自 V2 的 web/model.js（模型版本 logit.1）：带对角曲率近似的逐条逻辑回归，信息量按 0.98 折扣以适应行为变化。
 * 浮点运算的先后（特征的插入顺序、求和顺序、表达式结合方式）和 V2 保持一致，P4 的对照脚本要求预测差不超过 1e-6。
 *
 * 模型不存：每次从陪跑事件推出的轮次重新训练（rebuild），撤回、更正、晚到的同步都自然生效（G09、H04）。
 */

export const MODEL_VERSION = 'logit.1'
const WEEK = 7 * 86400000
/** P6 复核的轮数上限（V2 1.3 的 reviewRounds、validationRounds、adaptRounds、extraRounds） */
export const REVIEW_ROUNDS = 12
export const VALIDATION_ROUNDS = 3
export const ADAPT_ROUNDS = 16
export const EXTRA_ROUNDS = 4
const PRIOR = 2
const DECAY = 0.98

export interface Weight {
  mean: number
  precision: number
}
export interface Head {
  n: number
  parameters: Record<string, Weight>
  loss: number
  /** P6：最近八条训练标签（方案、结果），群体专家匹配（cohort.ts 的 match）用它核对近期表现 */
  observations?: [number, number][]
}
export interface AutoContext {
  period: string
  effort: string
}
export interface ContextState {
  recent: AutoOutcome[]
  counts: Record<number, number>
  evidence: Record<number, { count: number; wins: number }>
  /** P6：同一情境最近 24 轮的（方案、本轮启动），新的在前。扩展策略（1.3）用来发现持续失利 */
  trail?: [number, 0 | 1][]
  /** P6：正在复核的偏好变化（扩展策略才会读，主线策略不看它） */
  change?: Change
  /** P6：一次复核结束后，再过几轮才允许开始下一次复核 */
  cooldown?: number
}

/**
 * 一次偏好变化复核（P6，H12–H16；移植自 V2 的 1.3 分支 model.js）。
 * 只是“可能变了、需要核对”的信号，不等于已经确认本人偏好变了：
 *   from 原来常用、近期失利的方案；to 核对通过的新方案（还没通过是 null）
 *   before 失利之前这个方案的（成功次数、次数）；recent 近期的（成功次数、次数）
 *   results 复核期间每个方案的结果；evidence 只算真正展示过提示、没被“提前自主启动”抢先的结果（H14）
 *   candidate 提名的候选：提名时冻结 base，之后要有新的成功才算数（H13）
 */
export interface Change {
  from: number
  to: number | null
  age: number
  before: [number, number]
  recent: [number, number]
  results: Record<number, [number, number]>
  evidence: Record<number, [number, number]>
  candidate?: { arm: number; base: [number, number]; at: number; required: number }
  accepted?: [number, number]
}
export interface FamilyModel {
  start: Head
  next: Head
  burden: Head
  counts: Record<number, number>
  contexts: Record<string, ContextState>
  pending: { end: number; arm: number; context: AutoContext | null } | null
  recent: (AutoOutcome & { pooled: boolean })[]
  poolWait?: number
}
export interface Model {
  version: string
  byFamily: Partial<Record<FamilyOrUnknown, FamilyModel>>
}

const head = (): Head => ({ n: 0, parameters: {}, loss: 0 })
export const emptyModel = (): Model => ({ version: MODEL_VERSION, byFamily: {} })
const fresh = (): FamilyModel => ({ start: head(), next: head(), burden: head(), counts: {}, contexts: {}, pending: null, recent: [] })

/** 时段（按开始时的本地钟点，每 6 小时一段）和自评启动难度。没填难度就是 unknown，不填成“一般”（H01） */
export function contextOf(at: number, effort: string = 'unknown'): AutoContext {
  return { period: ['night', 'morning', 'afternoon', 'evening'][Math.floor(new Date(at).getHours() / 6)], effort: effort || 'unknown' }
}
export const contextKey = (c: AutoContext | null | undefined) => (c?.period || 'unknown') + '/' + (c?.effort || 'unknown')

export function features(ctx: AutoContext | null | undefined, id: number): Record<string, number> {
  const { mode, seconds } = ARMS[id]
  const x: Record<string, number> = { bias: 0.55, ['arm.' + id]: 1, ['mode.' + mode]: 0.75, ['time.' + seconds]: 0.7 }
  for (const field of ['period', 'effort'] as const) {
    const value = ctx?.[field]
    if (!value || value === 'unknown') continue
    const k = field + '.' + value
    x[k] = 0.5
    x[k + '.mode.' + mode] = 0.7
    x[k + '.time.' + seconds] = 0.7
    x[k + '.arm.' + id] = 0.55
  }
  return x
}

export function predict(h: Head | undefined, x: Record<string, number>) {
  let logit = 0
  let variance = 0
  for (const [key, v] of Object.entries(x)) {
    const w = h?.parameters[key]
    logit += v * (w?.mean ?? 0)
    variance += (v * v) / (w?.precision ?? PRIOR)
  }
  const p = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, logit))))
  return { p, uncertainty: p * (1 - p) * Math.sqrt(variance) }
}

export function update(h: Head, x: Record<string, number>, y: number, arm = -1) {
  if (y !== 0 && y !== 1) throw Error('Invalid training target')
  const { p } = predict(h, x)
  h.n++
  h.loss += (y - p) ** 2
  // P6：最近八条标签（导入群体包之前的也在里面）。重建和撤回走的是同一条路
  h.observations = [[arm, y], ...(h.observations ?? []).slice(0, 7)]
  for (const w of Object.values(h.parameters)) {
    const precision = PRIOR + DECAY * (w.precision - PRIOR)
    w.mean *= (DECAY * w.precision) / precision
    w.precision = precision
  }
  for (const [key, v] of Object.entries(x)) {
    const w = (h.parameters[key] ??= { mean: 0, precision: PRIOR })
    w.precision += p * (1 - p) * v * v
    w.mean += ((y - p) * v) / w.precision
  }
}


/*
 * P6：偏好变化复核（H12–H16）。逐行移植自 V2 的 1.3 分支 model.js（trackChange 及其辅助函数）。
 * 每一轮都记，但只有扩展策略（bandit.ts 的 daily）会读；主线策略和三项预测都不受影响。
 */

/** 先前稳定、近期变差：同一情境、同一方案，早先和近期的记录不重叠 */
export function declineScore(before: [number, number], n: number) {
  return n >= 5 && before[0] >= 8 && before[0] / before[1] >= 0.75 ? 3 : 4
}
/** 基线小时要求更高的成功率才值得复核 */
export const baselineRate = ([wins]: [number, number]) => (wins < 8 ? 0.8 : 2 / 3)
export const reliable = ([wins, n]: [number, number]) => wins >= 9 && wins / n >= 0.75
export const prolonged = (c: Change) => c.recent[1] === 5 && c.recent[0] === 0
export const directSearch = (c: Change) => c.recent[1] >= 5

function decline(trail: [number, 0 | 1][], arm: number): Pick<Change, 'from' | 'before' | 'recent'> | null {
  const recent = trail.slice(0, 8).filter(([id]) => id === arm).length
  if (recent < 4) return null
  const ys = trail.filter(([id]) => id === arm).map(([, y]) => y)
  const total = ys.reduce((a: number, b) => a + b, 0)
  // 习惯很稳时，让常规决定再补一条（第五条）；第五次失利已经能说明持续，只算一次
  if (ys.slice(0, 4).every((y) => !y)) {
    const before: [number, number] = [total, ys.length - 5]
    if (recent >= 5 && !ys[4] && reliable(before)) return { from: arm, before, recent: [0, 5] }
    if (reliable([total, ys.length - 4])) return null
  }
  let wins = 0
  for (let n = 1; n <= recent && ys.length - n >= 6; n++) {
    wins += ys[n - 1]
    const before: [number, number] = [total - wins, ys.length - n]
    if (before[0] < 6 || before[0] / before[1] < baselineRate(before)) continue
    // 差距只有三分时要求反复下降（成功、失败、失败收尾）；一阵连着三次失利先等它恢复或到四分
    const delta = n - 2 * wins
    if (delta >= declineScore(before, n) && (delta >= 4 || (!ys[1] && ys[2]))) return { from: arm, before, recent: [wins, n] }
  }
  return null
}

export const strongBaseline = ([wins, n]: [number, number]) => wins >= 10 && wins / n >= 0.8
export const earlyCandidate = (c: { base: [number, number] }) => c.base[0] === 2
export function thresholds([wins, n]: [number, number], efficient = true) {
  return wins >= (efficient ? 8 : 7) && wins / n >= 0.7 ? { minimum: 3, nominate: 0.6, accept: 0.7, required: 2 } : { minimum: 4, nominate: 0.75, accept: 0.85, required: 3 }
}
export const borderline = (c: Change) => c.recent[1] - 2 * c.recent[0] === 3

/** 提名候选时先冻结基数和要求：基线弱或部分反弹时要更强的证据（H13） */
function nominate(change: Change, arm: number, pair: [number, number], rule: ReturnType<typeof thresholds>) {
  const recovered = (change.results[change.from]?.[0] ?? 0) > 0
  const early = strongBaseline(change.before) && !recovered && pair[0] === 2 && pair[1] === 2
  if (early || (pair[0] >= rule.minimum && pair[0] / pair[1] >= rule.nominate)) {
    const rebound = recovered && borderline(change)
    change.candidate = { arm, base: [pair[0], pair[1]], at: change.age, required: rebound ? 3 : rule.required }
  }
}

function validateAlternative(change: Change, arm: number, pair: [number, number]) {
  const rule = thresholds(change.before)
  const c = change.candidate
  if (!c) return nominate(change, arm, pair, rule)
  if (c.arm !== arm) return
  const wins = pair[0] - c.base[0]
  const n = pair[1] - c.base[1]
  // 一次失利就作废 2/2 的捷径；3/4 的记录可以重新按普通规则提名，但只在复核期限内
  if (earlyCandidate(c) && wins < n) {
    delete change.candidate
    if (change.age <= REVIEW_ROUNDS + EXTRA_ROUNDS) nominate(change, arm, pair, rule)
  } else if (wins >= c.required && pair[0] / pair[1] >= rule.accept) {
    change.to = arm
    change.accepted = [pair[0], pair[1]]
    change.age = 0
    delete change.candidate
  } else if (n >= c.required + 1 || n - wins >= 2) delete change.candidate
}

function deadline(c: Change) {
  if (c.to !== null) return ADAPT_ROUNDS
  if (c.candidate) {
    const extra = earlyCandidate(c.candidate) ? 2 : c.candidate.required + 1
    return Math.max(c.candidate.at, REVIEW_ROUNDS) + extra
  }
  const proof = Object.values(c.evidence)
  if (!proof.some(([wins, n]) => wins && 2 * wins >= n)) return 10
  const promising = proof.some(([wins, n]) => wins >= 2 && wins * 2 > n)
  return REVIEW_ROUNDS + (promising ? EXTRA_ROUNDS : 0)
}

/**
 * 记一轮到复核里。exposed：这一轮的结果能不能当作“这个方案的提示有没有用”的证据——
 * 全程安静的方案算；有提示的方案要真正展示过、没有在提示前自主启动（H14：提前启动不为没展示的提示加分）
 */
function trackChange(state: ContextState, o: AutoOutcome, exposed: boolean) {
  const { arm, success } = o
  state.trail = [[arm, success], ...(state.trail ?? []).slice(0, 23)]
  const change = state.change
  if (change) {
    const pair = (change.results[arm] ??= [0, 0])
    pair[0] += success
    pair[1]++
    change.age++
    const old = change.results[change.from]
    // 连续五次失利后，提名可以先于原方案的再次使用；原方案马上恢复的话，停止核对那个提名
    if (change.candidate && arm === change.from && pair[0] === pair[1]) delete change.candidate
    // 提前启动也是成功，但不是这次计划提示的证据：核对次数和预测分开记
    if (change.to === null && arm !== change.from && exposed && !o.tooMuch && !o.more) {
      const proof = (change.evidence[arm] ??= [0, 0])
      proof[0] += success
      proof[1]++
      if (old ? old[0] < old[1] : directSearch(change)) validateAlternative(change, arm, proof)
    }
    // 原方案恢复或到期就撤掉临时估计；所有结果照常训练长期模型
    const recovered = arm === change.from && pair[0] >= 2 && pair[0] / pair[1] >= 2 / 3
    if (recovered || change.age >= deadline(change)) {
      delete state.change
      state.cooldown = 4
      return
    }
    if (change.to === null || arm !== change.to) return
  }
  if (state.cooldown) {
    state.cooldown--
    return
  }
  if (success) return
  const drop = decline(state.trail, arm)
  if (drop) state.change = { ...drop, to: null, age: 0, results: {}, evidence: {} }
}

/** 一轮（已经结束）交给模型的样子 */
export interface Observation {
  family: FamilyOrUnknown
  /** 开始、结束的钟表毫秒 */
  at: number
  endedAt: number
  outcome: AutoOutcome | null
  context: AutoContext | null
  /** 评价过提示量，或点过本轮安静 */
  rated: boolean
  /** 这一轮做决定时用了群体参考（P6，I04 的错配回退看它） */
  pooled?: boolean
  /** P6：第一次动手的时刻（有效编辑或自己确认，没有是 Infinity）、第一次显示提示的时刻（没有是 null）。扩展策略判断提示是否真正展示过 */
  start?: number
  shownAt?: number | null
}

/**
 * 学一轮。没有结果的轮次（不学习）切断“下次自主”的关联：不会越过它，把前一轮接到后一轮（H05）
 */
export function observe(model: Model, s: Observation): boolean {
  const o = s.outcome
  if (!o) {
    const had = model.byFamily[s.family]
    if (had) had.pending = null
    return false
  }
  const m = (model.byFamily[s.family] ??= fresh())
  const prev = m.pending
  if (prev && o.early != null && s.at >= prev.end && s.at - prev.end <= WEEK) {
    update(m.next, features(prev.context, prev.arm), o.early, prev.arm)
  }
  const c = s.context ?? null
  const x = features(c, o.arm)
  update(m.start, x, o.success, o.arm)
  if (s.rated) update(m.burden, x, Number(o.tooMuch), o.arm)
  m.counts[o.arm] = (m.counts[o.arm] || 0) + 1
  m.pending = { end: s.endedAt, arm: o.arm, context: c }
  const key = contextKey(c)
  const state = (m.contexts[key] ??= { recent: [], counts: {}, evidence: {} })
  const start = s.start ?? Infinity
  const shownAt = s.shownAt ?? NaN
  const exposed = o.arm === 0 || (o.shown && !o.early && (!o.success || (Number.isFinite(start) && start >= shownAt)))
  trackChange(state, o, exposed)
  state.recent = [o, ...state.recent.slice(0, 3)]
  state.counts[o.arm] = (state.counts[o.arm] ?? 0) + 1
  // 同一情境下直接试过的方案保留直接证据，免得一串带噪声的结果一下子改动好几个共享系数
  for (const v of Object.values(state.evidence)) {
    v.count *= DECAY
    v.wins *= DECAY
  }
  const direct = (state.evidence[o.arm] ??= { count: 0, wins: 0 })
  direct.count++
  direct.wins += o.success
  const pooled = !!s.pooled
  const last = m.recent[0]
  m.poolWait = pooled && !o.success && last?.pooled && !last.success && last.arm === o.arm ? 6 : Math.max(0, (m.poolWait ?? 0) - 1)
  m.recent = [{ ...o, pooled }, ...m.recent.slice(0, 2)]
  return true
}

/** 一轮陪跑 → 交给模型的样子。没结束的不交 */
export function observationOf(r: Round, identity: Pick<Identity, 'scope'>): Observation | null {
  if (r.status === 'open' || !r.endedAt) return null
  const d = r.decision
  return {
    family: r.category.family,
    at: Date.parse(r.startedAt),
    endedAt: Date.parse(r.endedAt),
    outcome: autoOutcome(r, identity),
    context: d ? { period: d.period, effort: d.effort } : null,
    rated: burdenRated(r),
    pooled: !!d?.pooled,
    start: r.evidence.firstActionAt ? Date.parse(r.evidence.firstActionAt) : Infinity,
    shownAt: r.firstHintAt ? Date.parse(r.firstHintAt) : null,
  }
}

/** 能交给模型的轮次，按结束先后（同一时刻按编号）排好。rebuild 和群体摘要（cohort.ts）都按这个顺序 */
export function observationsOf(rounds: Round[], identity: Pick<Identity, 'scope'>): Observation[] {
  return rounds
    .map((r) => ({ r, o: observationOf(r, identity) }))
    .filter((x): x is { r: Round; o: Observation } => !!x.o && x.o.family !== 'unknown')
    .sort((a, b) => a.o.endedAt - b.o.endedAt || a.r.id.localeCompare(b.r.id))
    .map((x) => x.o)
}

/**
 * 从全部轮次重新训练（V2 rebuild()）：按结束时间从早到晚（V2 的历史按结束先后排），同一时刻按编号。
 * 未分类的轮次不进任何学习器。和逐轮训练的结果一致（H04）
 */
export function rebuild(rounds: Round[], identity: Pick<Identity, 'scope'>): Model {
  const model = emptyModel()
  for (const o of observationsOf(rounds, identity)) observe(model, o)
  return model
}

export function estimates(m: FamilyModel | undefined, ctx: AutoContext | null | undefined, id: number) {
  const x = features(ctx, id)
  const p = predict(m?.start, x)
  const q = predict(m?.next, x)
  const b = predict(m?.burden, x)
  return { start: p.p, next: q.p, burden: b.p, uncertainty: p.uncertainty, n: m?.counts[id] ?? 0 }
}
