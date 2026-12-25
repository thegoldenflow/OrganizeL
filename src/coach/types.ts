import type { Category } from '../data/types'

/*
 * 陪跑（行动教练）的数据结构。和整份任务快照（AppState）分开存：
 *   - 任务、步骤、成果仍然走原来的快照和 /api/state；
 *   - 每一轮陪跑是一串只增不减的事件（CoachEvent），轮次（Round）由事件推出来（coach/rounds.ts），不单独存。
 *
 * 一件任务可以有很多轮，一轮只属于一个身份（Identity）。轮次事件默认只存在这台设备上（coach/log.ts），
 * 登录账号的人可以另外选择同步到账号（coach/upload.ts）。
 */

/** 身份的种类：登录的账号、只在这台设备上的本机档案、大家共用的演示账号 */
export type Scope = 'account' | 'local' | 'demo'

/**
 * 一个身份由“种类 + 空间 + 档案编号”确定。label 只用来显示：改名不换身份，同名也不会被当成同一个人。
 *   account / demo：space 是 u{账号 id}，profile 固定为 main
 *   local：space 是 d{这台设备的随机编号}，profile 是档案编号
 */
export interface Identity {
  scope: Scope
  space: string
  profile: string
  label: string
}

/** 训练用的分类（和规划分类 Task.category 分开）：同一个“个人项目”可能这一轮是编程，下一轮是写作 */
export type Family = 'job' | 'writing' | 'study' | 'home' | 'code' | 'other'
export type FamilyOrUnknown = Family | 'unknown'

/** 分类从哪来：按标题的规则、按规划分类对应、本人选的，或者没有可靠来源 */
export type CategorySource = 'rule' | 'planning' | 'manual' | 'none'

export interface CategorySnap {
  family: FamilyOrUnknown
  source: CategorySource
  /** 规则的版本：以后改规则，旧轮次仍能看出当时是按哪一版分的 */
  version: string
}

/** 这一轮是从哪里开始的（对应 V1 的 WorkVia） */
export type RoundEntry = 'self' | 'stuck' | 'ai' | 'focus'

/**
 * 一轮怎么结束的：
 *   completed    在这一轮里点了“完成了”
 *   left         离开了：换了当前行动、把事情挪走、超过 30 分钟没有动静，或隔了很久又重新开始
 *   interrupted  页面关掉、刷新，之后的情况看不到
 * 结束事件里另有 why 说明具体原因（switch、move、idle、restart、load、page、swept）。
 */
export type RoundEndStatus = 'completed' | 'left' | 'interrupted'

export type CoachEventType =
  | 'round_start'
  | 'help_request'
  | 'help_reason'
  | 'hint_shown'
  | 'edit'
  | 'paste'
  | 'self_report'
  | 'ai_draft'
  | 'task_complete'
  | 'complete_undo'
  | 'round_end'
  | 'category_fix'

export type EventValue = string | number | boolean | null

/**
 * 一条陪跑事件。id 是操作编号：同一身份里唯一，重复写、重复发都只算一次。
 * 只发生一次的事件（开始、结束、第一次有效编辑……）用固定写法的 id（轮次 id + 后缀），
 * 两个窗口、两次重试写的是同一条。
 */
export interface CoachEvent {
  id: string
  round: string
  /** 这一轮里的先后 */
  seq: number
  type: CoachEventType
  /** 发生的时间（钟表时间） */
  at: string
  /** 当时和 UTC 差几分钟（东八区 480） */
  offsetMin: number
  tz?: string
  /** 哪个页面写的（每次打开页面一个新编号）：同一页面里才能用 mono 比先后 */
  page: string
  /** 页面打开后经过的毫秒（单调时钟，不受改系统时间影响） */
  mono: number
  /** demo：演示账号产生的，不参与训练 */
  source: 'app' | 'demo'
  /** 更正的是哪一条（例如撤销完成） */
  corrects?: string
  data?: Record<string, EventValue>
}

/** 一轮的动手证据：接触（进入这一轮）一定有；动手要么有证据，要么未知，不会被推断成“没动手” */
export interface Evidence {
  contact: true
  started: 'yes' | 'unknown'
  startSource?: 'edit' | 'self_report'
  firstActionAt?: string
  helpCount: number
  firstHelpAt?: string
  helpReasons: string[]
  pasted: boolean
  aiDraft: boolean
  hintShown: number
}

export interface Round {
  id: string
  task: string
  entry: RoundEntry
  parent?: string
  page: string
  source: 'app' | 'demo'
  /** 开始时的规划分类（快照）：之后改了规划也不影响这一轮 */
  planning?: Category
  /** 训练分类：开始时的快照，加上明确更正历史后的结果 */
  category: CategorySnap
  startedAt: string
  endedAt?: string
  status: 'open' | RoundEndStatus
  completedTask: boolean
  evidence: Evidence
  /** clock_back：钟表倒退过；conflict：同一个操作编号写进了两份不同的内容 */
  anomalies: string[]
  /** 开始时是否允许同步到账号（只对账号有意义） */
  sync: boolean
  events: number
}

/** 为什么这一轮不能用来训练 */
export type Exclusion = 'demo' | 'open' | 'interrupted' | 'unknown_category' | 'clock_back' | 'conflict'
