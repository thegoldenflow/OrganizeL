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
}
export interface AutoContext {
  period: string
  effort: string
}
export interface ContextState {
  recent: AutoOutcome[]
  counts: Record<number, number>
  evidence: Record<number, { count: number; wins: number }>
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

export function update(h: Head, x: Record<string, number>, y: number) {
  if (y !== 0 && y !== 1) throw Error('Invalid training target')
  const { p } = predict(h, x)
  h.n++
  h.loss += (y - p) ** 2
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
  pooled?: boolean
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
    update(m.next, features(prev.context, prev.arm), o.early)
  }
  const c = s.context ?? null
  const x = features(c, o.arm)
  update(m.start, x, o.success)
  if (s.rated) update(m.burden, x, Number(o.tooMuch))
  m.counts[o.arm] = (m.counts[o.arm] || 0) + 1
  m.pending = { end: s.endedAt, arm: o.arm, context: c }
  const key = contextKey(c)
  const state = (m.contexts[key] ??= { recent: [], counts: {}, evidence: {} })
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
  }
}

/**
 * 从全部轮次重新训练（V2 rebuild()）：按结束时间从早到晚（V2 的历史按结束先后排），同一时刻按编号。
 * 未分类的轮次不进任何学习器。和逐轮训练的结果一致（H04）
 */
export function rebuild(rounds: Round[], identity: Pick<Identity, 'scope'>): Model {
  const model = emptyModel()
  const list = rounds
    .map((r) => ({ r, o: observationOf(r, identity) }))
    .filter((x): x is { r: Round; o: Observation } => !!x.o && x.o.family !== 'unknown')
    .sort((a, b) => a.o.endedAt - b.o.endedAt || a.r.id.localeCompare(b.r.id))
  for (const { o } of list) observe(model, o)
  return model
}

export function estimates(m: FamilyModel | undefined, ctx: AutoContext | null | undefined, id: number) {
  const x = features(ctx, id)
  const p = predict(m?.start, x)
  const q = predict(m?.next, x)
  const b = predict(m?.burden, x)
  return { start: p.p, next: q.p, burden: b.p, uncertainty: p.uncertainty, n: m?.counts[id] ?? 0 }
}
