import { ARMS, isCap, level, limitOf, POLICY_VERSION, type Cap } from './adaptive'
import { contextKey, estimates, MODEL_VERSION, type AutoContext, type FamilyModel } from './model'

/*
 * 带约束的情境 ε-贪心策略（P4，H06、H07、H09、H10）。逐行移植自 V2 的 web/bandit.js（policy contextual.2）。
 *
 *   - 综合三项预测打分：本轮启动 0.65、下次自主 0.25、提示负担 −0.30，再扣一点强度和提早打扰的分（H06）
 *   - 不越过本人设的帮助上限（H07）；上次觉得提示多、或同一情境连续两次前 20 秒自主启动就减量，明确想多些才在上限内加量（H09）
 *   - 随机探索默认关；打开后符合条件时有 15% 机会试更晚或更轻的方案，不会提高强度或提前打扰（H10）
 *   - 同类有效记录不足三轮时先用固定起点（45 秒 · 给一个动作，受上限约束）
 *
 * 群体参考（V2 cohort.js 的 prior）在 P6 才接进来，这里没有 pooled 分支；不传 prior 时 V2 原版也走同样的路。
 * 理由只返回代码（adaptive.ts 的 REASON_TEXT 翻译），决策快照里不存文字。
 */

export const BANDIT_POLICY = 'contextual.2'

const wait = (i: number) => ARMS[i].seconds ?? Infinity
const find = (strength: number, seconds: number) => (strength === 0 ? 0 : ARMS.findIndex((a, i) => level(i) === strength && a.seconds === seconds))

export interface ArmStat {
  id: number
  start: number
  next: number
  burden: number
  uncertainty: number
  n: number
  score: number
}

export interface Choice {
  version: string
  policy: string
  model: string
  arm: number
  best: number
  cap: Cap
  n: number
  reason: string
  context: AutoContext
  probabilities: number[]
  draw: number | null
  epsilon: number
  explored: boolean
  predicted: ArmStat
  samples: [number, number, number]
  /** 十个方案各自的得分（V2 不返回，这里多给出来方便核对 H06：三项预测都进了分数） */
  scores: number[]
}

/**
 * 选一个方案。m 是这个身份、这一类的模型（可以没有）；draw 是 [0,1) 里的随机数（只在探索时用，可以不给）
 */
export function choose(m: FamilyModel | undefined, ctx: AutoContext, cap: Cap = 5, draw: number | null = null, explore = false): Choice {
  if (!isCap(cap) || (draw !== null && !(draw >= 0 && draw < 1))) throw Error('Invalid policy input')
  const limit = limitOf(cap)
  const last = m?.recent[0]
  const n = m?.start.n ?? 0
  const local = m?.contexts[contextKey(ctx)]
  const previous = local?.recent[0]
  const stuck = (local?.recent.length ?? 0) >= 2 && local!.recent.slice(0, 2).every((o) => !o.success)
  const anchor = find(Math.min(limit, 2), 45)
  const stats: ArmStat[] = ARMS.map((a, i) => {
    const e = estimates(m, ctx, i)
    // 下次自主、提示负担还没有数据时贡献中性常数
    const q = Math.max(0, (m?.next.n ?? 0) / ((m?.next.n ?? 0) + 5))
    const b = Math.max(0, (m?.burden.n ?? 0) / ((m?.burden.n ?? 0) + 5))
    const direct = local?.evidence[i]
    const support = direct?.count ?? 0
    const blended = (3 * e.start + (direct?.wins ?? 0)) / (3 + support)
    const score = 0.65 * blended + 0.25 * q * (e.next - 0.5) - 0.3 * b * (e.burden - 0.5) - 0.025 * level(i) - 0.015 * (a.seconds === 20 ? 2 : a.seconds === 45 ? 1 : 0)
    const missed = local?.recent.filter((o) => o.arm === i && !o.success).length ?? 0
    const bonus = stuck ? 0.1 / Math.sqrt(1 + (local!.counts[i] ?? 0)) : 0
    return { ...e, id: i, start: blended, score: score + bonus - (0.075 * missed) / (1 + support / 3) }
  })
  const allowed = stats.filter((x) => level(x.id) <= limit)
  let best: number
  let reason: string
  let pool: ArmStat[] = []
  const old = last?.arm ?? 3
  const fast = (local?.recent.length ?? 0) >= 2 && local!.recent.slice(0, 2).every((o) => o.early === 1 && !o.more)
  if (!limit) {
    best = 0
    reason = 'cap0'
  } else if (last?.tooMuch || (fast && !last?.more)) {
    const ref = last!.tooMuch ? old : previous!.arm
    best = find(Math.min(limit, Math.max(0, level(ref) - 1)), wait(ref))
    reason = last!.tooMuch ? 'too_much' : 'fast'
  } else if (last?.more) {
    best = find(Math.min(limit, level(old) + 1), old === 0 ? 45 : wait(old))
    reason = 'more'
  } else if (n < 3) {
    best = find(Math.min(limit, 2), 45)
    reason = 'cold'
  } else {
    // 成功之后不加强度；探索时不升级。没试过的时机和强度组合靠共享特征估计
    const eligible = allowed.filter((x) => n >= 3 && (!stuck || x.id !== 0) && (!previous?.success || level(x.id) <= Math.max(1, level(previous.arm))))
    const ranked = eligible.sort((a, b) => b.score - a.score || a.id - b.id)
    if (!ranked.length) ranked.push(stats[anchor])
    best = ranked[0].id
    reason = 'ranked'
    if (explore && n >= 3) {
      pool = ranked.slice(1).filter((x) => level(x.id) <= level(best) && wait(x.id) >= wait(best) && x.start >= ranked[0].start - 0.12)
    }
  }
  const eps = pool.length ? 0.15 : 0
  const probabilities = stats.map((x) => (x.id === best ? 1 - eps : 0))
  if (eps) {
    const total = pool.reduce((sum, x) => sum + x.uncertainty, 0)
    for (const x of pool) probabilities[x.id] = (eps * x.uncertainty) / total
  }
  let arm = best
  if (eps && draw !== null && draw < eps) {
    let t = 0
    arm = (pool.find((x) => (t += probabilities[x.id]) > draw) ?? pool.at(-1)!).id
    reason = 'explore'
  }
  return {
    version: POLICY_VERSION,
    policy: BANDIT_POLICY,
    model: MODEL_VERSION,
    arm,
    best,
    cap,
    n,
    reason,
    context: ctx,
    probabilities,
    draw: eps ? draw : null,
    epsilon: eps,
    explored: arm !== best,
    predicted: stats[arm],
    samples: [n, m?.next.n ?? 0, m?.burden.n ?? 0],
    scores: stats.map((x) => x.score),
  }
}
