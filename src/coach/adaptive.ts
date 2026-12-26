import { LEAD_MS, outcomeOf, WINDOW_MS, type Bit } from './labels'
import type { Identity, Round } from './types'

/*
 * 自适应陪跑（P4）：十个方案、一轮的结果、什么时候主动提示。
 *
 * 逐条移植自 V2 的 web/policy.js（策略版本 coach.2）。方案编号跨版本固定（0–5 是旧版就有的），
 * 不是强度排序。P4 的对照脚本（.private/）用同一批虚构轨迹分别跑 V2 原版和这里，结果要一致。
 *
 * 固定方式里的“轻声提醒”不在这十个方案里（H02）：它是本人自选的固定方式，不归模型管。
 */

export const POLICY_VERSION = 'coach.2'
export const HORIZON_MS = WINDOW_MS
export { LEAD_MS }

export type ArmMode = 'quiet' | 'self' | 'direct' | 'guide'

export interface Arm {
  seconds: number | null
  mode: ArmMode
  label: string
}

export const ARMS: readonly Arm[] = [
  { seconds: null, mode: 'quiet', label: '全程安静' },
  { seconds: 90, mode: 'self', label: '90 秒后 · 自己选一步' },
  { seconds: 45, mode: 'self', label: '45 秒后 · 自己选一步' },
  { seconds: 45, mode: 'direct', label: '45 秒后 · 给一个动作' },
  { seconds: 20, mode: 'direct', label: '20 秒后 · 给一个动作' },
  { seconds: 20, mode: 'guide', label: '20 秒后 · 分步引导' },
  { seconds: 90, mode: 'direct', label: '90 秒后 · 给一个动作' },
  { seconds: 90, mode: 'guide', label: '90 秒后 · 分步引导' },
  { seconds: 45, mode: 'guide', label: '45 秒后 · 分步引导' },
  { seconds: 20, mode: 'self', label: '20 秒后 · 自己选一步' },
]

/** 主动帮助的上限（H07）：不主动提示 / 只邀请自己想一步 / 最多给一个动作 / 可以逐步引导 */
export type Cap = 0 | 2 | 4 | 5
export const CAPS: Cap[] = [0, 2, 4, 5]
export const CAP_LABEL: Record<Cap, string> = { 0: '不主动提示', 2: '只邀请我自己想一步', 4: '最多给一个具体动作', 5: '可以逐步引导' }
export const isCap = (v: unknown): v is Cap => v === 0 || v === 2 || v === 4 || v === 5

const INTENSITY: Record<ArmMode, number> = { quiet: 0, self: 1, direct: 2, guide: 3 }
const LIMITS: Record<Cap, number> = { 0: 0, 2: 1, 4: 2, 5: 3 }
export const level = (i: number) => INTENSITY[ARMS[i].mode]
export const limitOf = (cap: Cap) => LIMITS[cap]

/** 一轮的结果（V2 outcome() 的返回值）。null 表示这一轮不用于学习 */
export interface AutoOutcome {
  any: 0 | 1
  success: 0 | 1
  early: Bit
  rescue: boolean
  tooMuch: boolean
  more: boolean
  shown: boolean
  arm: number
}

/**
 * 自适应轮次的结果：P3 的标签规则（labels.ts，本身就照 V2 写的）加上 V2 对自适应轮次额外的两条：
 *   - 必须是自适应开始、有决策快照的轮次
 *   - 前五分钟里暂停或切走过（不管动没动手）就中止观察，不学习
 * “本轮安静”（quiet_set）在自适应轮次里就是 V2 的 dismissed：算“提示太多”
 */
export function autoOutcome(r: Round, identity: Pick<Identity, 'scope'>): AutoOutcome | null {
  const d = r.decision
  if (!d || !ARMS[d.arm] || ![POLICY_VERSION, 'coach.1'].includes(d.version)) return null
  if (r.firstAnyBreakAt && Date.parse(r.firstAnyBreakAt) < Date.parse(r.startedAt) + HORIZON_MS) return null
  const o = outcomeOf(r, identity)
  if (!o.labeled || o.any === null || o.success === null) return null
  return {
    any: o.any,
    success: o.success,
    early: o.early,
    rescue: o.rescue,
    tooMuch: r.quiet || r.burden === 'many',
    more: r.burden === 'few',
    shown: o.shown,
    arm: d.arm,
  }
}

/** 提示量评价过、或者点过本轮安静：才训练提示负担那一项 */
export const burdenRated = (r: Round) => !!r.burden || r.quiet

export interface DueInput {
  now: number
  paused: boolean
  /** 页面看得见 */
  visible: boolean
  /** 输入法正在选字 */
  composing: boolean
  /** 最近一次在随手写里输入的时刻（没有就是开始时刻） */
  lastInputAt?: number
  /** 现在的帮助上限（显示前重新核对，H08） */
  cap: Cap
}

/**
 * 现在该不该显示这一轮的自动提示（V2 due()，加上 H08 要求的显示前核对）。
 * 每轮最多主动提示一次；已经动手、主动求助、本轮安静、暂停、切走过、五分钟过了、续做、计划作废、上限调低了，都不再提示；
 * 正在输入（6 秒内有输入）或输入法选字时推迟
 */
export function autoDue(r: Round, x: DueInput): boolean {
  const d = r.decision
  if (!d || r.status !== 'open' || r.resumed || r.planCancelled) return false
  const arm = ARMS[d.arm]
  if (!arm || arm.seconds === null) return false
  if (r.firstHintAt || r.quiet || r.evidence.firstHelpAt || r.evidence.started === 'yes') return false
  const at = Date.parse(r.startedAt)
  if (x.now >= at + HORIZON_MS) return false
  if (r.firstAnyBreakAt && Date.parse(r.firstAnyBreakAt) < at + HORIZON_MS) return false
  if (x.paused || !x.visible || x.composing) return false
  if (level(d.arm) > limitOf(x.cap)) return false
  return x.now >= at + arm.seconds * 1000 && x.now - (x.lastInputAt ?? at) >= 6000
}

/** 决策理由代码 → 给人看的话（快照里只存代码，回看时翻译，不存模型生成的文字） */
export const REASON_TEXT: Record<string, string> = {
  cap0: '你选择了不主动提示。',
  too_much: '上次觉得提示偏多，降低支持。',
  fast: '同一时段和难度下，最近两次都在前 20 秒自主启动，减少帮助。',
  more: '按上次的反馈，在支持上限内多给一点帮助。',
  cold: '同类任务不足三轮，先试一个固定起点。',
  ranked: '根据同类记录和当前情境，综合启动、下次自主和打扰程度选择。',
  explore: '在你允许的范围内试一次更晚或更轻的帮助。',
  fallback: '个人模型暂时算不出来，这一轮先用固定起点，不学习。',
  // P6 群体参考（I03、I04、I06）
  pooled: '结合同类任务的群体经验和你自己的记录选择；你的记录越多，群体的影响越小。',
  pool_experts: '结合你的记录和表现相近的几组人的经验选择；最近的结果会改变各组的权重。',
  pool_miss: '第一次按群体建议没有顺利启动，先试一次固定起点。',
  pool_back: '上次改回固定起点后顺利启动了，再观察一轮。',
  pool_retry: '固定起点的记录还少，先按个人起点再试一次。',
  // P6 扩展策略（H12–H16）：复核只是近期信号，不等于已经确认你的偏好变了
  follow: '这个方式在复核里有新的成功记录，再观察一次，看能不能稳定启动。',
  keep: '这个方式在同样的情境下奏效过，几个方案得分接近，先保持原来的节奏。',
  recheck: '再看一次原来的方式有没有恢复，避免因为一时的波动频繁换方式。',
  search_uncovered: '原来的方式最近不太顺，群体记录也没覆盖这个方式，先按你自己的尝试来比较。',
  search_new: '复核里还没试过这个方式，换个等待时间或提示方式看看。',
  change_search: '原来的方式最近几次没能顺利启动，先复核：参考近期表现重新比较几个方案。',
  change_to: '另一个方式在复核中多次顺利启动，暂时多参考近期记录，复核期满后回到长期记录。',
}

/** 理由前面加的一句（P6）。{n} 换成还剩几次 */
export const PREFIX_TEXT: Record<string, string> = {
  pool_wait: '同一个群体方案连续两轮没能顺利启动，暂停参考群体，还剩 {n} 次有效记录。',
  mismatch: '群体的预测和你最近的表现对不上，这一轮只参考你自己的记录。',
}

export const REASONS = Object.keys(REASON_TEXT)
