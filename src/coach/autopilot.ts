import { ARMS, level, limitOf, PREFIX_TEXT, REASON_TEXT, type Cap } from './adaptive'
import { choose, daily, type Choice, type PolicyName } from './bandit'
import { fingerprint, lookup, match, type CohortModel } from './cohort'
import { rebuild, type AutoContext, type Model } from './model'
import { extraOf } from './rounds'
import type { Decision, EventValue, FamilyOrUnknown, Identity, Round } from './types'

/*
 * 自适应陪跑开始时做决定（P4）：从全部轮次重新训练模型，再按帮助上限和探索设置选方案，写成决策快照。
 *
 * 模型算不出来（数据坏了、版本对不上等）时不中断：这一轮用固定起点（上限内的“45 秒 · 给一个动作”），
 * 快照的版本记成 fallback，这一轮不用于学习（G09 的回退：暂停个人化，切回固定方式）。
 */

export interface AutoSettings {
  cap: Cap
  explore: boolean
  /** P6：日常策略版本（默认主线；扩展是 V2 1.3，H12–H16） */
  policy?: PolicyName
  /** P6：本人导入的群体包（没有就只用个人模型，I03） */
  cohort?: CohortModel | null
}

export interface Decided {
  decision: Decision
  /** 写进 decision 事件的 data（只有数字、枚举和真假） */
  data: Record<string, EventValue>
  /** 计划在第几毫秒提示（全程安静、上限为 0 时没有） */
  plannedMs: number | null
  fallback: boolean
}

function toData(c: Choice, pkg: string | null): Record<string, EventValue> {
  const pool = c.predicted.pool
  const ch = c.change
  return {
    arm: c.arm,
    best: c.best,
    cap: c.cap,
    n: c.samples[0],
    nNext: c.samples[1],
    nBurden: c.samples[2],
    reason: c.reason,
    period: c.context.period,
    effort: c.context.effort,
    pStart: c.predicted.start,
    pNext: c.predicted.next,
    pBurden: c.predicted.burden,
    unc: c.predicted.uncertainty,
    eps: c.epsilon,
    ...(c.draw !== null ? { draw: c.draw } : {}),
    explored: c.explored,
    policy: c.policy,
    model: c.model,
    version: c.version,
    ...(c.prefix ? { prefix: c.prefix } : {}),
    ...(c.poolWait !== undefined ? { poolWait: c.poolWait } : {}),
    // 群体参考（I07）：只有数字。专家占比按“exp + 专家偏好的方案编号”存
    ...(pool
      ? {
          pooled: true,
          poolW: pool.weights.start,
          poolWN: pool.weights.next,
          poolWB: pool.weights.burden,
          people: pool.people,
          ...Object.fromEntries((pool.experts ?? []).map((e) => [`exp${e.arm}`, e.share])),
        }
      : {}),
    ...(pkg ? { pkg } : {}),
    // 扩展策略的复核（H12）：原方案、新方案（核对通过才有）、轮数、临时权重、候选、候选之后的新结果
    ...(ch
      ? {
          chFrom: ch.from,
          ...(ch.to !== null ? { chTo: ch.to } : {}),
          chAge: ch.age,
          chW: ch.weight,
          ...(ch.candidate ? { chCand: ch.candidate.arm, chNeed: ch.candidate.required, chGotW: ch.candidate.follow[0], chGotN: ch.candidate.follow[1] } : {}),
        }
      : {}),
  }
}

/** 决策快照的 data → Decision（rounds.ts 读事件时也用它） */
export function toDecision(data: Record<string, EventValue>): Decision {
  return {
    arm: data.arm as number,
    best: data.best as number,
    cap: data.cap as number,
    n: data.n as number,
    nNext: data.nNext as number,
    nBurden: data.nBurden as number,
    reason: data.reason as string,
    period: data.period as string,
    effort: data.effort as string,
    pStart: data.pStart as number,
    pNext: data.pNext as number,
    pBurden: data.pBurden as number,
    unc: data.unc as number,
    epsilon: data.eps as number,
    ...(typeof data.draw === 'number' ? { draw: data.draw } : {}),
    explored: data.explored as boolean,
    policy: data.policy as string,
    model: data.model as string,
    version: data.version as string,
    ...extraOf(data),
  }
}



/** 做决定。model 可以事先算好传进来（同一页面里几处要用），不传就从 rounds 重新训练 */
export function decide(
  rounds: Round[],
  identity: Pick<Identity, 'scope'>,
  family: FamilyOrUnknown,
  ctx: AutoContext,
  s: AutoSettings,
  draw: number | null,
  model?: Model,
): Decided {
  let data: Record<string, EventValue>
  let fallback = false
  try {
    const m = model ?? rebuild(rounds, identity)
    const fm = family === 'unknown' ? undefined : m.byFamily[family]
    const ext = s.policy === 'ext'
    // 群体参考：主线只用总体统计（V2 主线），扩展按近期表现匹配专家（V2 0.8 起）。未分类的轮次不用群体
    const prior = s.cohort && family !== 'unknown' ? (ext ? match(s.cohort, family, fm) : lookup(s.cohort, family)) : null
    const c = ext ? daily(fm, ctx, s.cap, draw, s.explore, prior) : choose(fm, ctx, s.cap, draw, s.explore, prior)
    data = toData(c, s.cohort ? fingerprint(s.cohort) : null)
  } catch {
    // 个人模型算不出来：固定起点，不学习
    fallback = true
    const limit = limitOf(s.cap)
    const arm = limit === 0 ? 0 : ARMS.findIndex((a, i) => level(i) === Math.min(limit, 2) && a.seconds === 45)
    data = {
      arm,
      best: arm,
      cap: s.cap,
      n: 0,
      nNext: 0,
      nBurden: 0,
      reason: 'fallback',
      period: ctx.period,
      effort: ctx.effort,
      pStart: 0.5,
      pNext: 0.5,
      pBurden: 0.5,
      unc: 0,
      eps: 0,
      explored: false,
      policy: 'fallback',
      model: 'none',
      version: 'fallback',
    }
  }
  const d = toDecision(data)
  const seconds = ARMS[d.arm]?.seconds ?? null
  return { decision: d, data, plannedMs: seconds === null ? null : seconds * 1000, fallback }
}

export const reasonText = (code: string) => REASON_TEXT[code] ?? '按当时的规则选择。'

/** 决策快照的完整理由：前面那一句（暂停群体参考、群体预测不符）加上理由本身 */
export function decisionReason(d: Pick<Decision, 'reason' | 'prefix' | 'poolWait'>) {
  const head = d.prefix === 'pool_wait' ? PREFIX_TEXT.pool_wait.replace('{n}', String(d.poolWait ?? 0)) : d.prefix ? (PREFIX_TEXT[d.prefix] ?? '') : ''
  return head + reasonText(d.reason)
}

/** 预测显示：样本满 5 个才给百分比，不然写“积累中”（V2 modelForecast） */
export function forecast(d: Decision) {
  const show = (p: number, n: number) => (n >= 5 ? `${Math.round(100 * p)}%` : '积累中')
  return [
    { label: '无需追加求助启动', value: show(d.pStart, d.n) },
    { label: '下次自主启动', value: show(d.pNext, d.nNext) },
    { label: '觉得提示太多', value: show(d.pBurden, d.nBurden) },
  ]
}
