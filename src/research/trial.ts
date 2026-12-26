import { ARMS, LEAD_MS, type Cap } from '../coach/adaptive'
import type { Prior } from '../coach/cohort'
import { contextOf, emptyModel, observe, type AutoContext, type Model } from '../coach/model'
import type { AutoOutcome } from '../coach/adaptive'
import { event, score, SEEN_MS, type Stage, type StageEvent, type StageResult } from './pairs'
import { CURRENT_TRIAL_LOCK, TRIAL_POLICIES, TRIAL_SCHEMA, type TrialPolicy } from './protocol'

/*
 * 十六天独立启动验证（P6，K05–K07）。逐行移植自 V2 的 web/trial.js（create、current、expire、start、record、close、
 * tick、stop、summary、output）；通知材料和提示语是这里另写的虚构内容。
 *
 *   - 十二轮：第 0 天两轮初测，第 1–6 天每天一轮练习，第 8 天两轮复测，第 15 天两轮延迟复测（K05）。
 *     每一天是从登记时刻起算的 24 小时；一轮要在当天结束前 5 分钟开始，否则记缺失
 *   - 两轮有效初测之后才按 1:1 随机分组（固定组 / 自适应组），分组只抽一次、之后不能重抽（K06）。
 *     初测有一轮缺失就取消后续安排，可以重新安排初测
 *   - 练习：固定组按原时点给一步（45 秒 · 给一个动作）；自适应组用计划自己的练习模型和登记时锁定的策略（protocol.ts）。
 *     初测和复测不主动提示，主动求助一直可用。本人把帮助上限调到协议不允许的范围（低于“最多给一个动作”）时不开始练习（K06）
 *   - 跳过本轮记缺失；退出整个计划后已观测的结果保留，余下的记取消（按缺失处理）（K07）
 *   - 主要结果：第 15 天两轮相对初测两轮的变化（summary 的 retain − base）
 *
 * 研究记录单独存（store.ts），不进陪跑事件，不训练日常模型；导出只有相对时刻和事件，没有文字、名字、绝对时间和模型（output）。
 */

export const DAY = 86_400_000
export const TRIAL_DURATION = 300_000
export const DAYS = [0, 0, 1, 2, 3, 4, 5, 6, 8, 8, 15, 15] as const
export type TrialPhase = 'base' | 'practice' | 'post' | 'retain'
export const PHASE_NAME: Record<TrialPhase, string> = { base: '初测', practice: '练习', post: '复测', retain: '延迟复测' }
const phaseOf = (i: number): TrialPhase => (i < 2 ? 'base' : i < 8 ? 'practice' : i < 10 ? 'post' : 'retain')

/** 十二条虚构通知（前六条用于初测和复测，后六条用于练习），每条两件事 */
export const ITEMS = [
  '图书馆周二闭馆，周三照常开放',
  '晨会改到三楼会议室，时间不变，仍是九点半',
  '健身房周四保养，周五恢复开放',
  '下午的培训挪到西侧报告厅，时间还是两点',
  '食堂周一整修，周二恢复供餐',
  '周末音乐会改到小剧场，七点半开始不变',
  '东门道路维修，请从南门进出',
  '座谈会从周二改到周四，原来的报名仍有效',
  '新到一批期刊，可以在线借阅',
  '下个月起延长开放，每晚九点闭馆',
  '篮球场今天关闭，活动改到室内馆',
  '志愿者报名周日截止，还剩八个名额',
] as const

export interface TrialPlan {
  arm: number
  context: AutoContext
  policy?: string
  reason?: string
  version?: string
  pooled?: boolean
  prefix?: string
  /** 停止自动干预：policy 计划记的策略版本找不到 */
  held?: 'policy'
}
export interface TrialSlot extends Omit<Stage, 'at' | 'reason'> {
  day: number
  phase: TrialPhase
  item: number
  at?: number
  plan?: TrialPlan
}
export interface TrialAssignment {
  u: number
  p: 0.5
  group: 'adaptive' | 'fixed'
}
export interface Trial {
  schema: typeof TRIAL_SCHEMA
  id: string
  at: number
  rotation: 0 | 1 | 2
  cap: 4 | 5
  /** 登记时锁定的群体参考快照（写作类；没有就是 null）。本人停用群体参考时清掉（收紧权限优先） */
  prior: Prior | null
  /** 登记时锁定的练习策略和模型版本（K06） */
  lock: { policy: string; model: string }
  /** 计划自己的练习模型：只从这个计划的自适应练习学 */
  model: Model
  assignment: TrialAssignment | null
  slots: TrialSlot[]
  /** 本人把上限从“可以逐步引导”调到“最多给一个动作”：之后的练习按 4 算 */
  reduced?: boolean
  stopped?: boolean
  /** 本人停用了群体参考，计划里的群体快照随之清掉 */
  priorDropped?: boolean
  /** P7：从备份恢复时还没做完，在这份副本里停止（一份计划不能在两处各做一次，原设备上的照常由原设备负责） */
  restored?: boolean
}

export class TrialError extends Error {}

export function create(id: string, at: number, rotation: number, cap: number, prior: Prior | null): Trial {
  if (![0, 1, 2].includes(rotation) || ![4, 5].includes(cap)) throw new TrialError('无效的练习设置')
  return {
    schema: TRIAL_SCHEMA,
    id,
    at,
    rotation: rotation as 0 | 1 | 2,
    cap: cap as 4 | 5,
    prior,
    lock: { ...CURRENT_TRIAL_LOCK },
    model: emptyModel(),
    assignment: null,
    slots: DAYS.map((d, i) => ({
      day: d,
      phase: phaseOf(i),
      item: phaseOf(i) === 'practice' ? 4 + i : 2 * ((rotation + (i < 2 ? 0 : i < 10 ? 1 : 2)) % 3) + (i % 2),
      state: 'waiting',
      events: [],
    })),
  }
}

export const current = (t: Trial | null | undefined) => t?.slots.find((s) => s.state === 'active' || s.state === 'waiting')
/** 正在写的那一轮 */
export const activeSlot = (t: Trial | null | undefined) => {
  const s = current(t)
  return s?.state === 'active' ? s : undefined
}

/** 过了当天能开始的时间还没开始的轮次记缺失；初测缺了、还没分组的，取消后续安排 */
export function expire(t: Trial, now: number) {
  let changed = false
  for (const s of t.slots) {
    if (s.state === 'waiting' && now > t.at + (s.day + 1) * DAY - TRIAL_DURATION) {
      s.state = 'missed'
      changed = true
      // 漏掉的练习切断“下次自主”的关联
      if (s.phase === 'practice' && t.model.byFamily.writing) t.model.byFamily.writing.pending = null
    }
  }
  if (!t.assignment && t.slots.slice(0, 2).some((s) => s.state === 'missed')) {
    for (const s of t.slots) if (s.state === 'waiting') s.state = 'cancelled'
  }
  return changed
}

/** 这一轮现在能不能开始（不改状态）：返回不能开始的原因 */
export function canStart(t: Trial, now: number, userCap: number): 'ok' | 'not_yet' | 'cap' | 'none' {
  const copy = structuredClone(t)
  expire(copy, now)
  const s = current(copy)
  if (!s || s.state !== 'waiting') return 'none'
  if (now < copy.at + s.day * DAY || (!copy.assignment && s.phase !== 'base')) return 'not_yet'
  if (s.phase === 'practice' && userCap < 4) return 'cap'
  return 'ok'
}

/**
 * 开始当前这一轮。userCap 是本人现在的帮助上限：练习时低于 4（最多给一个动作）就不开始（K06：收紧权限优先于研究计划）；
 * 从 5 调到 4 时之后的练习都按 4
 */
export function start(t: Trial, now: number, userCap: number = t.cap) {
  if (current(t)?.phase === 'practice' && userCap < 4) throw new TrialError('帮助上限已经调低，不会开始自动练习。可以等复测，或者退出计划。')
  if (t.cap === 5 && userCap === 4) t.reduced = true
  expire(t, now)
  const s = current(t)
  if (!s || s.state !== 'waiting' || now < t.at + s.day * DAY || (!t.assignment && s.phase !== 'base')) throw new TrialError('还没到这一轮的时间')
  if (s.phase === 'practice') {
    const ctx = contextOf(now, 'normal')
    if (t.assignment!.group === 'adaptive') {
      const run: TrialPolicy | null = Object.hasOwn(TRIAL_POLICIES, t.lock.policy) ? TRIAL_POLICIES[t.lock.policy] : null
      const cap = (t.reduced ? 4 : t.cap) as Cap
      // 计划记的策略找不到：保留事件，停止自动干预（这一轮不提示、不学习）
      s.plan = run ? { ...run(t.model.byFamily.writing, ctx, cap, t.prior), context: ctx } : { arm: 0, context: ctx, held: 'policy' }
    } else s.plan = { arm: 3, context: ctx }
  }
  s.at = now
  s.seen = now
  s.state = 'active'
  event(s as Stage, 'open', now)
}

/** 记一次求助、有效编辑或提示显示。提示只在练习、方案到点、还没求助和动笔时才算 */
export function record(t: Trial, kind: 'help' | 'candidate' | 'shown', now: number) {
  const s = current(t)
  if (!s || s.state !== 'active' || !['help', 'candidate', 'shown'].includes(kind) || now < s.at! || now > s.at! + TRIAL_DURATION || now < s.seen! || now - s.seen! > SEEN_MS) return false
  if (kind === 'shown' && (!s.plan?.arm || s.events.some((e) => e.kind === 'help' || e.kind === 'candidate') || now - s.at! < (ARMS[s.plan.arm].seconds ?? Infinity) * 1000)) return false
  return event(s as Stage, kind, now)
}

/** 练习轮次交给练习模型的结果（V2 policy.js outcome() 用在研究记录上的那一支） */
function practiceOutcome(s: TrialSlot, endedAt: number, result: StageResult): AutoOutcome | null {
  const stamp = (k: StageEvent['kind']) => {
    const e = s.events.find((x) => x.kind === k)
    return e ? s.at! + e.ms : null
  }
  if (result.any === null) return null
  const at = s.at!
  const start = stamp('candidate') || Infinity
  const request = stamp('help') ?? Infinity
  const shownAt = stamp('shown')
  const r: 0 | 1 = result.any ? (start <= at + TRIAL_DURATION ? 1 : 0) : 0
  const rescue = request <= at + TRIAL_DURATION && request <= start
  const success = Number(r === 1 && !rescue) as 0 | 1
  const early = r && start < at + LEAD_MS && start < request ? 1 : request < at + LEAD_MS || endedAt >= at + LEAD_MS ? 0 : null
  if (!r && !rescue && !shownAt && endedAt < at + TRIAL_DURATION) return null
  return { any: r, success, early, rescue, tooMuch: false, more: false, shown: !!shownAt, arm: s.plan!.arm }
}

function close(t: Trial, s: TrialSlot, now: number, draw: () => number) {
  s.state = 'closed'
  s.result = score(s as Stage, TRIAL_DURATION)
  if (s.phase === 'base') {
    if (s.result.independent === null) {
      for (const other of t.slots) if (other.state === 'waiting') other.state = 'cancelled'
    } else if (s === t.slots[1] && !t.assignment) {
      const u = draw()
      if (!(u >= 0 && u < 1)) throw new TrialError('无效分配')
      t.assignment = { u, p: 0.5, group: u < 0.5 ? 'adaptive' : 'fixed' }
    }
  }
  if (s.phase === 'practice' && t.assignment!.group === 'adaptive' && !s.plan?.held) {
    const stamp = (k: StageEvent['kind']) => {
      const e = s.events.find((x) => x.kind === k)
      return e ? s.at! + e.ms : null
    }
    observe(t.model, {
      family: 'writing',
      at: s.at!,
      endedAt: now,
      outcome: practiceOutcome(s, now, s.result),
      context: s.plan!.context,
      rated: false,
      pooled: !!s.plan!.pooled,
      start: stamp('candidate') ?? Infinity,
      shownAt: stamp('shown'),
    })
  }
}

/** 心跳：看不见或中间断了就结束这一轮（结果是缺失）；满五分钟收好。没有进行中的轮次时只处理过期 */
export function tick(t: Trial, now: number, visible: boolean, draw: () => number) {
  const s = current(t)
  if (!s) return false
  if (s.state !== 'active') return expire(t, now)
  if (!visible || now < s.seen! || now - s.seen! > SEEN_MS) {
    event(s as Stage, 'gap', now)
    close(t, s, now, draw)
    return true
  }
  if (now >= s.at! + TRIAL_DURATION) {
    event(s as Stage, 'covered', now)
    close(t, s, now, draw)
    return true
  }
  if (now - s.seen! >= 1000) {
    s.seen = now
    return true
  }
  return false
}

/** 跳过本轮（K07）：当作中间看不到，结果是缺失 */
export const skip = (t: Trial, now: number, draw: () => number) => tick(t, now, false, draw)

/** 退出整个计划（K07）：已观测的保留，余下的记取消 */
export function stop(t: Trial) {
  for (const s of t.slots) if (s.state === 'waiting' || s.state === 'active') s.state = 'cancelled'
  t.stopped = true
}

/** 本人停用群体参考：计划里的群体快照也清掉（之后的练习不再有群体贡献；已有结果不动） */
export function dropPrior(t: Trial) {
  if (t.prior) {
    t.prior = null
    t.priorDropped = true
  }
}

/** 一个阶段的独立启动：yes / 可观测的轮数；只有每轮都观测到才给比例（漏测不按失败算） */
export function summary(t: Trial, k: TrialPhase) {
  const slots = t.slots.filter((s) => s.phase === k)
  const values = slots.map((s) => score(s as Stage, TRIAL_DURATION).independent).filter((x): x is 0 | 1 => x != null)
  const yes = values.reduce((a: number, b) => a + b, 0)
  return { yes, n: values.length, rate: values.length === slots.length ? yes / slots.length : null }
}

/** 主要结果：第 15 天相对初测的变化（两边都观测完整才有） */
export function primary(t: Trial) {
  const base = summary(t, 'base').rate
  const retain = summary(t, 'retain').rate
  return base === null || retain === null ? null : retain - base
}

export interface TrialExport {
  schema: string
  id: string
  rotation: number
  cap: number
  assignment: TrialAssignment | null
  stopped: boolean
  pooled: boolean
  lock: { policy: string; model: string }
  slots: { phase: TrialPhase; day: number; item: number; state: string; arm: number | null; offset: number | null; events: StageEvent[] }[]
}

/** 导出（研究导出的白名单，K07）：只有相对时刻和事件，没有写的文字、档案名、绝对时间和模型 */
export function output(t: Trial): TrialExport {
  return {
    schema: t.schema,
    id: t.id,
    rotation: t.rotation,
    cap: t.cap,
    assignment: t.assignment ? { u: t.assignment.u, p: t.assignment.p, group: t.assignment.group } : null,
    stopped: !!t.stopped,
    pooled: !!t.prior?.some(Boolean),
    lock: { policy: t.lock.policy, model: t.lock.model },
    slots: t.slots.map((s) => ({
      phase: s.phase,
      day: s.day,
      item: s.item,
      state: s.state,
      arm: s.plan?.arm ?? null,
      offset: s.at == null ? null : s.at - t.at,
      events: s.events.map(({ kind, ms }) => ({ kind, ms })),
    })),
  }
}

/** 练习里的提示语（另写）：按方案的方式给 */
export function practiceTip(mode: string) {
  return mode === 'self' ? '自己挑一条最好写的信息，先写出来。' : '先写出这条通知是给谁的、哪件事变了。'
}
export const HELP_TIP = '先写清楚哪件事有变化，再补上另一条信息。'
export const MORE_TIP = '把另一条信息也写进去，再读一遍。'
