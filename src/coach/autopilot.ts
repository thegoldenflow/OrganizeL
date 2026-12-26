import { ARMS, level, limitOf, REASON_TEXT, type Cap } from './adaptive'
import { choose, type Choice } from './bandit'
import { rebuild, type AutoContext, type Model } from './model'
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
}

export interface Decided {
  decision: Decision
  /** 写进 decision 事件的 data（只有数字、枚举和真假） */
  data: Record<string, EventValue>
  /** 计划在第几毫秒提示（全程安静、上限为 0 时没有） */
  plannedMs: number | null
  fallback: boolean
}

function toData(c: Choice): Record<string, EventValue> {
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
  }
}

function toDecision(data: Record<string, EventValue>): Decision {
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
    data = toData(choose(family === 'unknown' ? undefined : m.byFamily[family], ctx, s.cap, draw, s.explore))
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

/** 预测显示：样本满 5 个才给百分比，不然写“积累中”（V2 modelForecast） */
export function forecast(d: Decision) {
  const show = (p: number, n: number) => (n >= 5 ? `${Math.round(100 * p)}%` : '积累中')
  return [
    { label: '无需追加求助启动', value: show(d.pStart, d.n) },
    { label: '下次自主启动', value: show(d.pNext, d.nNext) },
    { label: '觉得提示太多', value: show(d.pBurden, d.nBurden) },
  ]
}
