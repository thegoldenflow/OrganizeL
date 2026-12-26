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

/**
 * 这一轮是从哪里开始的（对应 V1 的 WorkVia）。
 * round 是 P2 的“本轮”面板（五种起步方式、五分钟观察），quick 是首页“直接开始一件事”新建的临时事项
 */
export type RoundEntry = 'self' | 'stuck' | 'ai' | 'focus' | 'round' | 'quick'

/** P2 的五种固定起步方式（C11），加上 P4 的自适应陪跑（auto：由个人模型在十个方案里选，H02） */
export type StartMode = 'quiet' | 'nudge' | 'direct' | 'self' | 'guide' | 'auto'

/** 本轮结束时对提示量的评价（和完成后的难度反馈分开，D10） */
export type Burden = 'ok' | 'many' | 'few'

/** 自适应陪跑的决策快照（P4，H11）：开始时写下，之后不随模型更新而改 */
export interface Decision {
  arm: number
  best: number
  cap: number
  /** 当时同类有效记录几轮（启动、下次自主、提示负担三项各自的训练次数） */
  n: number
  nNext: number
  nBurden: number
  reason: string
  period: string
  effort: string
  /** 当时对选中方案的三项预测和不确定度 */
  pStart: number
  pNext: number
  pBurden: number
  unc: number
  epsilon: number
  draw?: number
  explored: boolean
  policy: string
  model: string
  version: string
  /** P6：理由前面加的一句（pool_wait 暂停群体参考、mismatch 群体预测和近期表现不符）和暂停还剩几次 */
  prefix?: string
  poolWait?: number
  /** P6：选中方案的估计里混进了群体参考（I07）。下面是三项各自的群体权重、贡献人数、各专家占比（键是专家偏好的方案） */
  pooled?: boolean
  poolW?: number
  poolWN?: number
  poolWB?: number
  people?: number
  experts?: { arm: number; share: number }[]
  /** P6：做决定时导入着的群体包指纹（没有群体包就没有） */
  pkg?: string
  /** P6：扩展策略做决定时正在进行的复核（H12）：原方案、核对通过的新方案、复核了几轮、临时估计的权重、候选和它之后的新结果 */
  change?: { from: number; to: number | null; age: number; weight: number; cand?: number; need?: number; got?: [number, number] }
}

/** “前五分钟动手了吗”的更正（G04）：按记录判断 / 明确是 / 明确否 / 不确定（不用于学习） */
export type OutcomeAnswer = 'detected' | 'yes' | 'no' | 'unsure'

export interface OutcomeFix {
  id: string
  answer: OutcomeAnswer
  at: string
  /** 被更正的上一版（第一次更正没有） */
  corrects?: string
  /** 后来被撤销了 */
  undone: boolean
}

/**
 * 一轮怎么结束的：
 *   completed    在这一轮里点了“完成了”
 *   ended        本人点了“结束本轮”：事情没做完也可以结束，任务状态不变（P2，C17）
 *   parked       本人点了“稍后继续”：放进稍后做，下次接着做是一轮带父轮的续做（P2，C16）
 *   left         离开了：换了当前行动、把事情挪走、超过 30 分钟没有动静，或隔了很久又重新开始
 *   interrupted  页面关掉、刷新，之后的情况看不到
 * 结束事件里另有 why 说明具体原因（complete、end、park、switch、move、idle、restart、load、page、swept、handoff）。
 */
export type RoundEndStatus = 'completed' | 'ended' | 'parked' | 'left' | 'interrupted'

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
  /** P2：开着的这一轮换了起步方式（例如先点了“卡住了”，再打开本轮面板） */
  | 'mode_set'
  /** P2：暂停、继续。暂停的时间不算专注时长，也不算启动观察时间 */
  | 'pause'
  | 'unpause'
  /** P2：写下了自拟的第一步（不记文字）。和真正动手分开算（C12） */
  | 'self_step'
  /** P2：开始一段限时尝试（十分钟、三十秒……），和五分钟观察、专注计时分开记（D05、D06） */
  | 'try_start'
  /** P2：本轮安静（不再显示起步提示） */
  | 'quiet_set'
  /** P2：页面切到后台又回来，中间这段看不到 */
  | 'away'
  /** P3：更正“前五分钟动手了吗”（detected 按记录 / yes / no / unsure 不确定）。不改原事件，corrects 指向被更正的上一版 */
  | 'outcome_fix'
  /** P3：撤销某一次更正（corrects 指向那一次），回到上一个有效版本 */
  | 'fix_undo'
  /** P3：回顾里改提示量评价（none 是改回未评价） */
  | 'burden_fix'
  /** P3：这一轮用不用于学习（G09 撤回误判、重新纳入） */
  | 'learn_set'
  /** P3：计划在第几毫秒自动提示（P4 的自适应才会产生）。计划不等于展示，只有 hint_shown 算曝光 */
  | 'hint_planned'
  /** P4：自适应陪跑开始时的决策快照（方案、上限、理由代码、当时的情境和三项预测）。之后只读，回看“为什么”用它 */
  | 'decision'
  /** P4：这一轮的自动提示计划作废（关掉自适应、换成固定方式），之后不再补发 */
  | 'plan_cancel'
  /**
   * P5：请过一次 AI 建议（ask：step 一步 / steps 三小步 / stuck 针对卡点；result：ok 或失败原因）。不记文字。
   * 和有效编辑、粘贴、自拟第一步分开记账（F04）：AI 填进来的建议不是用户动笔，也不算一次新的提示曝光
   */
  | 'ai_suggest'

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
  /** 续做（从稍后做接着做、刷新后接着做）：不是一次新的启动，不进训练 */
  resumed: boolean
  /** 起步方式（最后一次选的） */
  mode?: StartMode
  /** 开始时自评的启动难度（选填，和精力分开记，D08） */
  effort?: 'easy' | 'normal' | 'hard'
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
  /** 结束时记下的：不算暂停和切到后台的专注时长（毫秒） */
  activeMs?: number
  /** 结束时对提示量的评价 */
  burden?: Burden
  /** 结束时给下次留了话（只记有没有，不记文字） */
  note?: boolean
  /** 暂停了几次 */
  pauses: number
  /** 写过自拟的第一步 */
  selfStep: boolean
  /** 开始过的限时尝试（分钟数） */
  tries: number[]
  quiet: boolean
  /** 第一次动手之前切到后台过（那段时间看不到） */
  awayBeforeStart: boolean
  /** 开始时和 UTC 差几分钟（七天回顾按当时的自然日归属，J01） */
  offsetMin?: number
  /** P3：第一次实际显示提示（任何 hint_shown）的时间；计划提示的时间单独存 */
  firstHintAt?: string
  plannedHintAt?: string
  /** P3：第一次暂停或切走的时间 */
  firstBreakAt?: string
  /** P3：现在有效的“前五分钟动手了吗”（没更正过是 null，按记录判断） */
  answer: OutcomeAnswer | null
  /** P3：全部更正，按时间先后（撤销过的也留着） */
  fixes: OutcomeFix[]
  /** P3：本人明确设过用不用于学习（没设过是 null） */
  learn: boolean | null
  /** P4：自适应陪跑的决策快照（固定方式的轮次没有） */
  decision?: Decision
  /** P4：第一次暂停或切走的时间（不管有没有动手）：自适应按 V2 的规则，前五分钟里中断过就不学习 */
  firstAnyBreakAt?: string
  /** P4：自动提示计划作废了 */
  planCancelled: boolean
  /** P5：这一轮拿到过几次 AI 建议（只计数，不是动手证据，F04） */
  aiSuggest?: number
}

/** 为什么这一轮不能用来训练 */
export type Exclusion = 'demo' | 'open' | 'interrupted' | 'unknown_category' | 'clock_back' | 'conflict' | 'resumed' | 'away' | 'withdrawn'
