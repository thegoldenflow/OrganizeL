import { ARMS, isCap, level, limitOf, POLICY_VERSION, type Cap } from './adaptive'
import { blend, HEADS, type Prior } from './cohort'
import { ADAPT_ROUNDS, borderline, contextKey, directSearch, estimates, MODEL_VERSION, type AutoContext, type Change, type ContextState, type FamilyModel } from './model'

/*
 * 带约束的情境 ε-贪心策略。
 *
 * P4（H06、H07、H09、H10）逐行移植自 V2 的 web/bandit.js（主线 policy contextual.2）：
 *   - 综合三项预测打分：本轮启动 0.65、下次自主 0.25、提示负担 −0.30，再扣一点强度和提早打扰的分（H06）
 *   - 不越过本人设的帮助上限（H07）；上次觉得提示多、或同一情境连续两次前 20 秒自主启动就减量，明确想多些才在上限内加量（H09）
 *   - 随机探索默认关；打开后符合条件时有 15% 机会试更晚或更轻的方案，不会提高强度或提前打扰（H10）
 *   - 同类有效记录不足三轮时先用固定起点（45 秒 · 给一个动作，受上限约束）
 *
 * P6 在同一个函数里接上 V2 后续版本（逐行移植自 V2 的 1.3 分支 bandit.js，它包含了 0.8 到 1.3 的全部改动）：
 *   - 群体参考（I03、I04）：传 prior 时把群体的三项估计按人数和个人记录数混进来，个人记录越多群体影响越小；
 *     同一群体方案连续两次没成功就暂停参考六次有效记录（model.ts 的 poolWait）。prior 来自 cohort.ts：
 *     主线用 lookup（只有总体统计，V2 主线 0.6/0.7 的行为），扩展用 match（带专家和匹配度，V2 0.8 起）
 *   - 扩展策略 daily（H12–H16，V2 1.3，策略版本 contextual.8）：持续失利时复核、稳定方案优先保留、
 *     发现未覆盖的方案、缩短无效复核、平衡稳定与适应。只有 daily 会读 model.ts 记下的复核状态（change）
 *
 * 不传 prior、不走 daily 时，结果和 P4 逐位相同（P4 的私有对照脚本照旧要求一致）。
 * 理由只返回代码（adaptive.ts 的 REASON_TEXT 翻译），决策快照里不存文字。
 */

export const BANDIT_POLICY = 'contextual.2'
/** 主线策略拿到带匹配度的群体参考（扩展的 match）时的版本号（V2 0.8） */
export const POOL_POLICY = 'contextual.3'
/** 扩展策略（V2 1.3 的 daily） */
export const DAILY_POLICY = 'contextual.8'

const wait = (i: number) => ARMS[i].seconds ?? Infinity
const find = (strength: number, seconds: number) => (strength === 0 ? 0 : ARMS.findIndex((a, i) => level(i) === strength && a.seconds === seconds))

export interface PoolInfo {
  weights: { start: number; next: number; burden: number }
  people: number
  experts?: { arm: number; share: number }[]
}

export interface ArmStat {
  id: number
  start: number
  next: number
  burden: number
  uncertainty: number
  n: number
  score: number
  /** 这个方案的估计里混进了群体参考（三项各自的群体权重、贡献人数、各专家占比） */
  pool?: PoolInfo
}

/** 扩展策略做决定时正在进行的复核（只读的摘要，写进决策快照，H12 的解释用） */
export interface ChangeInfo {
  from: number
  to: number | null
  age: number
  before: [number, number]
  recent: [number, number]
  weight: number
  accepted?: [number, number]
  candidate?: { arm: number; required: number; base: [number, number]; follow: [number, number] }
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
  /** 理由前面加的一句（V2 拼在理由前面）：pool_wait 暂停群体参考（还剩 poolWait 次）、mismatch 群体预测和近期表现不符 */
  prefix?: 'pool_wait' | 'mismatch'
  poolWait?: number
  context: AutoContext
  probabilities: number[]
  draw: number | null
  epsilon: number
  explored: boolean
  predicted: ArmStat
  samples: [number, number, number]
  /** 十个方案各自的得分（V2 不返回，这里多给出来方便核对 H06：三项预测都进了分数） */
  scores: number[]
  /** 扩展策略：做决定时正在进行的复核 */
  change?: ChangeInfo
}

/* ---------- 扩展策略（V2 1.3）用到的辅助函数 ---------- */

/** 复核期间临时短期估计的权重：原方案该再看一次、或明显不值得再试时为 0 */
function shortWeight(c: Change) {
  if (c.to !== null) return 0.85 * (1 - c.age / ADAPT_ROUNDS)
  const [wins, n] = c.results[c.from] ?? [0, 0]
  const checked = directSearch(c)
  if ((!n && !checked) || (wins === 1 && n < 3)) return 0
  // 擦边的下降早点复查；有希望的替代方案可以继续，直到它的成功率掉到一半以下
  const retry = checked ? !n && c.age >= (borderline(c) ? 1 : 3) : c.recent[1] === 4 && n === 1 && c.age >= 3
  if (retry && !Object.entries(c.results).some(([id, [w, k]]) => Number(id) !== c.from && w && 2 * w >= k)) return 0
  return 0.85
}

/** 最近两条以外，这个方案在同一情境里反复成功过（H13：稳定方案） */
function familiar(local: ContextState, id: number) {
  const recent = local.trail?.slice(2, 18).filter(([arm]) => arm === id) ?? []
  return recent.length >= 5 && recent.reduce((sum, [, y]) => sum + y, 0) >= recent.length * 0.6
}

/** 刚验证过的方案在成功后得分接近时保持原样（只调排序，不越过任何资格规则，H13） */
function retain(ranked: ArmStat[], local: ContextState | undefined, change: Change | null | undefined) {
  const top = ranked[0].score
  if (!change) {
    if (!local) return undefined
    const prev = local.recent[0]
    if (prev?.success && !prev.tooMuch) return ranked.find((x) => x.id === prev.arm && top - x.score <= 0.1)
    return ranked.find((x) => top - x.score <= 0.18 && familiar(local, x.id))
  }
  const previous = local!.recent[0]
  if (previous?.success && previous.arm === change.to) {
    const margin = 0.1 * (1 - change.age / ADAPT_ROUNDS)
    return ranked.find((x) => x.id === change.to && top - x.score <= margin)
  }
  return undefined
}

/** 复核里给还没试过的组合加一点分（只改排序，不改预测和核对计数，H14、H15） */
function discoveryBonus(c: Change, id: number, anchor: number, coverage: Prior | null, local: ContextState) {
  if (id === c.from || c.results[id]) return 0
  const tried = Object.keys(c.results).map(Number)
  if (!c.results[c.from]) tried.push(c.from)
  const sameTime = tried.filter((i) => wait(i) === wait(id)).length
  const sameMode = tried.filter((i) => level(i) === level(id)).length
  const expert = coverage?.[id]?.experts?.length
  const excessive = local.recent.some((o) => o.tooMuch && level(id) >= level(o.arm))
  const lighter = level(id) < level(c.from) || tried.filter((i) => level(i) > level(id)).length >= 2
  const contrast = tried.length === 2 && level(id) === level(anchor) && !c.recent[0]
  // 以前的失利单独计、不算原方案，而且封顶：旧习惯不能一票否决碰巧同方式或同等待时间的新组合
  const trail = local.trail ?? []
  const past = trail.slice(c.age).filter(([i, y]) => i !== c.from && !y)
  const timeCount = past.filter(([i]) => wait(i) === wait(id)).length
  const modeCount = past.filter(([i]) => level(i) === level(id)).length
  const historyPenalty = 0.05 * Math.min(2, timeCount) + 0.04 * Math.min(2, modeCount)
  const gentler = id && level(id) < level(c.from) && wait(id) !== wait(c.from)
  return (
    0.25 -
    historyPenalty +
    (id === anchor ? 0.1 : 0) +
    (expert ? 0.05 : 0) +
    0.02 * level(id) -
    0.045 * sameTime -
    0.025 * sameMode +
    (wait(id) === 20 ? 0.005 : 0) +
    (contrast ? 0.06 : 0) -
    (excessive ? 0.2 : 0) +
    (lighter && id ? 0.04 : 0) +
    (gentler ? 0.06 : 0) +
    (expert && tried.length >= 2 ? 0.01 : 0)
  )
}

/** 还没有哪个方案站稳之前，连续两次失利后给久没试的方案一点机会（不改预测） */
function coverageBonus(local: ContextState, id: number, support: number, known: boolean) {
  const trail = local.trail ?? []
  const gap = trail.findIndex(([arm]) => id === arm)
  const age = gap === -1 ? trail.length : gap
  return (known ? 0.18 / Math.sqrt(1 + support) : 0) + 0.035 * Math.min(10, Math.max(0, age - 4))
}

/** 复核中有成功记录的候选再观察一次（H13：要新的成功才算） */
function followUp(c: Change, ranked: ArmStat[]) {
  if (c.candidate) return ranked.find((x) => x.id === c.candidate!.arm)
  return ranked.find((x) => {
    const [wins, n] = c.results[x.id] ?? [0, 0]
    // 只有一次没核实的成功，只能留住同样轻或更轻的方案；要继续跟进需要观察到的成功
    const supported = (c.evidence[x.id]?.[0] ?? 0) > 0 || (n === 1 && level(x.id) <= level(c.from))
    return x.id !== c.from && wins > 0 && wins * 2 >= n && supported
  })
}

function adjust(start: number, c: Change | null | undefined, id: number, weight: number) {
  if (!weight) return start
  let [wins, n] = c!.results[id] ?? [0, 0]
  if (id === c!.from) {
    wins += c!.recent[0]
    n += c!.recent[1]
  }
  const short = (1 + wins) / (2 + n)
  return start + weight * (short - start)
}

/**
 * 选一个方案。m 是这个身份、这一类的模型（可以没有）；draw 是 [0,1) 里的随机数（只在探索时用，可以不给）；
 * prior 是群体参考（cohort.ts 的 lookup 或 match，没有就是 null）；dailyMode 只给扩展策略 daily 用
 */
export function choose(m: FamilyModel | undefined, ctx: AutoContext, cap: Cap = 5, draw: number | null = null, explore = false, prior: Prior | null = null, dailyMode = false): Choice {
  if (!isCap(cap) || (draw !== null && !(draw >= 0 && draw < 1))) throw Error('Invalid policy input')
  const limit = limitOf(cap)
  const last = m?.recent[0]
  const n = m?.start.n ?? 0
  const local = m?.contexts[contextKey(ctx)]
  const change = dailyMode ? local?.change : null
  const previous = local?.recent[0]
  const stuck = (local?.recent.length ?? 0) >= 2 && local!.recent.slice(0, 2).every((o) => !o.success)
  const anchor = find(Math.min(limit, 2), 45)
  const supported = prior?.filter((cell, i) => cell?.start && level(i) <= limit).length ?? 0
  const available = !!(limit && supported >= 2 && prior![anchor]?.start)
  const dynamic = !!prior?.[anchor]?.trust
  const mismatch = available && (prior![anchor]!.trust?.start ?? Infinity) < 0.25
  const pooled = available && !m?.poolWait && !mismatch
  const weight = change ? shortWeight(change) : 0
  const checking = !!change && weight === 0
  const searching = weight > 0 && change!.to === null
  const uncertain = dailyMode && !change && stuck && !Object.values(local!.evidence).some((d) => d.wins >= 2.5)
  const stats: ArmStat[] = ARMS.map((a, i) => {
    const e: Omit<ArmStat, 'id' | 'score'> = estimates(m, ctx, i)
    const cell = pooled ? prior![i] : null
    if (cell) {
      const weights = { start: 0, next: 0, burden: 0 }
      for (const name of HEADS) {
        const mixed = blend(e[name], cell, name, m?.[name].n ?? 0)
        e[name] = mixed.value
        weights[name] = mixed.weight
      }
      e.pool = { weights, people: cell.start![1] }
      if (cell.experts?.length) e.pool.experts = cell.experts
    }
    // 下次自主、提示负担还没有数据时贡献中性常数
    const q = Math.max(e.pool?.weights.next ?? 0, (m?.next.n ?? 0) / ((m?.next.n ?? 0) + 5))
    const b = Math.max(e.pool?.weights.burden ?? 0, (m?.burden.n ?? 0) / ((m?.burden.n ?? 0) + 5))
    const direct = local?.evidence[i]
    const support = direct?.count ?? 0
    const blended = adjust((3 * e.start + (direct?.wins ?? 0)) / (3 + support), change, i, weight)
    const score = 0.65 * blended + 0.25 * q * (e.next - 0.5) - 0.3 * b * (e.burden - 0.5) - 0.025 * level(i) - 0.015 * (a.seconds === 20 ? 2 : a.seconds === 45 ? 1 : 0)
    const missed = local?.recent.filter((o) => o.arm === i && !o.success).length ?? 0
    const bonus = stuck && !weight ? 0.1 / Math.sqrt(1 + (local!.counts[i] ?? 0)) : 0
    const warm = uncertain ? coverageBonus(local!, i, support, !!(pooled && prior![i]?.start)) : 0
    // 最近一次明确的请求在下面优先处理；四轮窗口里其余时候不鼓励回到那个强度
    const excess = dailyMode && !change && local?.recent.some((o) => o.tooMuch && level(i) >= level(o.arm)) ? 0.1 : 0
    const fallback = searching ? discoveryBonus(change!, i, anchor, pooled ? prior : null, local!) : 0
    return { ...e, id: i, start: blended, score: score + bonus + warm + fallback - excess - (0.075 * missed) / (1 + support / 3) }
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
  } else if (dynamic && available && (mismatch || m?.poolWait) && n < 6 && (m!.counts[anchor] ?? 0) < 3 && (!previous?.success || level(anchor) <= level(previous.arm))) {
    // 不合适的群体方案不应耗掉整个个人起步期：重试窗口有上限，上限变了也一样
    best = anchor
    reason = 'pool_retry'
  } else if (pooled && n === 1 && last!.pooled && !last!.success && old !== anchor) {
    best = anchor
    reason = 'pool_miss'
  } else if (pooled && n === 2 && last!.success && old === anchor && m!.recent[1].pooled && !m!.recent[1].success) {
    best = anchor
    reason = 'pool_back'
  } else if (n < 3 && !pooled) {
    best = find(Math.min(limit, 2), 45)
    reason = 'cold'
  } else {
    // 成功之后不加强度；探索时不升级。没试过的时机和强度组合靠共享特征估计。
    // 扩展策略里，两次失利不一定取消以前有效的“全程安静”，尤其是本人要过少一点帮助时
    const allowQuiet = !stuck || (dailyMode && !change && familiar(local!, 0)) || (searching && local!.recent.some((o) => o.tooMuch))
    const eligible = allowed.filter((x) => (n >= 3 || prior?.[x.id]?.start) && (allowQuiet || x.id !== 0) && (!previous?.success || level(x.id) <= Math.max(1, level(previous.arm))))
    const ranked = eligible.sort((a, b) => b.score - a.score || a.id - b.id)
    if (!ranked.length) ranked.push(stats[anchor])
    best = ranked[0].id
    reason = 'ranked'
    if (pooled && stats[best].pool) reason = stats[best].pool!.experts ? 'pool_experts' : 'pooled'
    const keeper = dailyMode ? retain(ranked, local, change) : undefined
    const follow = searching ? followUp(change!, ranked) : undefined
    if (follow) {
      best = follow.id
      reason = 'follow'
    } else if (keeper && keeper.id !== best) {
      best = keeper.id
      reason = 'keep'
    } else if (checking) {
      if (ranked.some((x) => x.id === change!.from)) {
        best = change!.from
        reason = 'recheck'
      }
    } else if (searching && best !== change!.from && !change!.results[best]) {
      reason = pooled && !prior![best]?.start ? 'search_uncovered' : 'search_new'
    } else if (change) {
      reason = change.to === null ? 'change_search' : 'change_to'
    }
    // 已经排第一的成功方案仍允许本人打开的探索；真正的保留或核对保持确定
    if (explore && n >= 3 && !checking && !follow && ranked[0].id === best && (!keeper || (!change && previous?.success))) {
      pool = ranked.slice(1).filter((x) => level(x.id) <= level(best) && wait(x.id) >= wait(best) && x.start >= ranked[0].start - 0.12)
    }
  }
  let prefix: Choice['prefix']
  if (prior && m?.poolWait) prefix = 'pool_wait'
  else if (limit && mismatch) prefix = 'mismatch'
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
    // V2 在这里整句换掉理由（连同前面那一句）
    reason = 'explore'
    prefix = undefined
  }
  return {
    version: POLICY_VERSION,
    policy: dynamic ? POOL_POLICY : BANDIT_POLICY,
    model: MODEL_VERSION,
    arm,
    best,
    cap,
    n,
    reason,
    ...(prefix ? { prefix } : {}),
    ...(prefix === 'pool_wait' ? { poolWait: m!.poolWait } : {}),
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

/**
 * 扩展策略（V2 1.3 的 daily，contextual.8）：日常陪跑专用。研究流程不调用它（K06：已登记的实验按协议锁定的主线版本运行）
 */
export function daily(m: FamilyModel | undefined, ctx: AutoContext, cap: Cap = 5, draw: number | null = null, explore = false, prior: Prior | null = null): Choice {
  const change = m?.contexts[contextKey(ctx)]?.change
  const plan = choose(m, ctx, cap, draw, explore, prior, true)
  plan.policy = DAILY_POLICY
  if (change) {
    const { from, to, age, before, recent } = change
    plan.change = {
      from,
      to,
      age,
      before: [before[0], before[1]],
      recent: [recent[0], recent[1]],
      weight: shortWeight(change),
      ...(to === null ? {} : { accepted: [change.accepted![0], change.accepted![1]] as [number, number] }),
    }
    if (change.candidate) {
      const { arm, base, required } = change.candidate
      const [wins, n] = change.evidence[arm]
      plan.change.candidate = { arm, required, base: [base[0], base[1]], follow: [wins - base[0], n - base[1]] }
    }
  }
  return plan
}

/** 两种日常策略：主线（默认）和扩展（V2 1.3）。研究流程不在这里选，见 src/research/protocol.ts */
export type PolicyName = 'main' | 'ext'
export const isPolicyName = (v: unknown): v is PolicyName => v === 'main' || v === 'ext'
