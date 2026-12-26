export type Category = '求职' | '学习' | '个人项目' | '生活' | '其他'

/** 事项所在的位置：待整理 / 当前规划 / 维持安排 / 稍后考虑 / 已归档 */
export type Bucket = 'inbox' | 'plan' | 'maintain' | 'later' | 'archived'

export type TaskStatus = 'todo' | 'draft' | 'done'

/**
 * 卡住的原因。前三个处理“行为”问题；后三个来自成人 ADHD-CBT 手册的拖延触发因素：
 * afraid（担心做不好）和 boring（无聊、回报太晚）先换个想法、再只承诺开始几分钟；tired 切到低精力模式。
 * missing（缺少材料，v2 整合 P2）：写下缺什么，先做不依赖它的部分；不并进 unknown（不知道怎么做）。
 */
export type StuckReason = 'unknown' | 'too_big' | 'distracted' | 'afraid' | 'boring' | 'tired' | 'missing'

/** 走“换个说法”这条路的两种原因 */
export type ReframeReason = 'afraid' | 'boring'

export type Adjust =
  | { reason: 'unknown'; example: string; hint: string }
  | {
      reason: 'too_big'
      smallTitle: string
      /** 缩小后的这一步对应原来的第几步：确认后把那一步勾掉 */
      stepIndex?: number
      source?: string
      checks: { id: string; label: string; value: string }[]
    }
  | { reason: 'distracted' }
  /** 换个说法，再只承诺开始 minutes 分钟（Pychyl：只承诺开始；CBT：认知重构） */
  | { reason: ReframeReason; minutes: number; step: string }
  /** 缺少材料：缺的东西写成一个问题（ask），先做不依赖它的那一步（step） */
  | { reason: 'missing'; ask: string; step: string }

export interface Suggestion {
  bucket: Exclude<Bucket, 'inbox'>
  reason: string
}

export interface Task {
  id: string
  title: string
  category: Category
  bucket: Bucket
  prevBucket?: Bucket
  stageId?: string
  order: number
  status: TaskStatus
  why?: string
  criteria?: string
  steps?: string[]
  stepsDone?: number[]
  /** 步骤是谁定的：ai 是系统拆的建议（页面上会标出来，可以改）；user 是用户改过或确认过的 */
  stepsBy?: 'ai' | 'user'
  reasons?: { label: string; text: string }[]
  /** 预计投入，给人看的文字，如“约 20 分钟”“分 2–3 次完成” */
  estimate?: string
  /**
   * 整件事预计要几分钟（数字，统计“预估和实际差多少”用）。从 estimate 里读得出确定的分钟数才有，
   * 读不出（“分 2–3 次完成”）就没有。完成后反馈“有点吃力”只改给人看的 estimate，不改这个数
   */
  estimateMins?: number
  /** ISO 日期（yyyy-mm-dd） */
  due?: string
  /** 维持安排的时间说明，如“每周三、六 晚饭后” */
  schedule?: string
  rest?: boolean
  /** 休息边界：这个时间（HH:MM）以后不再推进主线，例如 '21:30' */
  restAfter?: string
  aiKind?: string
  artifactId?: string
  suggestion?: Suggestion
  organizing?: boolean
  adjust?: Adjust
  progress?: string[]
  note?: string
  /** 打开计时时，在简洁视图里实际专注的分钟数（累计）；用来按同类事的实际用时校准预计时间 */
  actualMins?: number
  /** 来自“待整理”的随手记录 */
  captured?: boolean
  /** 约好的开始时间（ISO）：用户说“现在不方便”时定下的 */
  planAt?: string
  /** 这次约定在进展里的那条记录（取消时删掉它） */
  planEventId?: string
  /** 生成日历文件时约的是哪个时间：之后改约或取消，提醒用户日历里还有旧的那条 */
  planCal?: string
  createdAt: string
  /** 第一次开始做的时间（ISO）：AI 先帮我做、我来做、简洁视图、卡住了，哪个先算哪个。之后再开始不改它 */
  startedAt?: string
  /** 放进现在这个分组（bucket）的时间：移动、归档、恢复时更新 */
  bucketAt?: string
  doneAt?: string
}

export interface Stage {
  id: string
  title: string
  outcome: string
  status: 'done' | 'current' | 'upcoming'
  summary?: string
  /** 成为当前阶段的时间 */
  startedAt?: string
  /** 阶段完成的时间 */
  doneAt?: string
}

export interface Artifact {
  id: string
  taskId: string
  title: string
  kind: 'rewrite' | 'text' | 'list'
  context?: string
  before?: string
  after: string
  note: string
  /**
   * 采用之后算什么：
   * - result（默认）：成果本身就是要交付的东西，采用 = 这件事完成了
   * - steps：拆解建议，采用 = 写进这件事的步骤，事情还没做
   * - step：完成了其中一步（比如写好了消息，还要自己发出去）
   */
  use?: 'result' | 'steps' | 'step'
  status: 'draft' | 'adopted'
  createdAt: string
  updatedAt: string
}

export type EventKind = 'action' | 'artifact' | 'outcome' | 'adjust' | 'progress'

export interface TimelineEvent {
  id: string
  at: string
  kind: EventKind
  title: string
  detail?: string
  taskId?: string
  artifactId?: string
  outcomeId?: string
}

export interface Outcome {
  id: string
  title: string
  status: 'waiting' | 'positive' | 'neutral' | 'negative'
  result?: string
  /** 最近一次变化的时间（收到回复时会更新） */
  at: string
  /** 第一次记下（发出去）的时间，之后不变：和 at 一起算等了多久 */
  createdAt?: string
}

/**
 * 计划外做成的事（v0.6.0）：没写进规划、待整理，做完了才想起来记一笔，比如“帮朋友看了简历”“把积了一周的衣服洗完了”。
 * 和做完的事项一起列在“做到了”页。只是一条记录，没有步骤、分组、状态
 */
export interface Win {
  id: string
  title: string
  /** 属于哪一天（本地日期 yyyy-mm-dd，凌晨 5 点换天）：默认今天，也可以补记昨天的 */
  day: string
  /** 记下的时间（ISO） */
  createdAt: string
}

export interface ChatAction {
  label: string
  kind: 'artifact' | 'page' | 'task'
  target: string
}

export interface ChatMessage {
  id: string
  role: 'assistant' | 'user'
  text: string
  at: string
  action?: ChatAction
}

export interface ResumeInfo {
  taskId: string
  artifactId: string
  at: string
  where: string
  /** 草稿中上次停下的位置（字符索引） */
  cursor: number
}

export type Scenario = 'normal' | 'low' | 'resume'

export interface AppState {
  version: number
  scenario: Scenario
  energy: 'normal' | 'low'
  /** 精力最近一次切换的时间 */
  energyAt?: string
  direction: { title: string; horizon: string }
  /**
   * 先存着、还没拆成路线的方向（v0.5.0）：写下方向时点了“先存着，以后再拆”。
   * 现在的方向和路线不受影响；以后点“拆解”、确认路线后，它才成为近期方向，这里清空。同一时间只存一个
   */
  savedDirection?: { title: string; savedAt: string }
  adjustCondition: string
  /** 现在这条阶段路线是按哪一类方向排的（求职 / 学习 / 运动 / 项目 / 其他）；没有就是示例里的求职路线 */
  planKind?: 'job' | 'learn' | 'fitness' | 'project' | 'general'
  stages: Stage[]
  focusTaskId: string | null
  tasks: Task[]
  artifacts: Artifact[]
  events: TimelineEvent[]
  outcomes: Outcome[]
  /** 计划外做成的事（v0.6.0） */
  wins: Win[]
  messages: ChatMessage[]
  resume: ResumeInfo | null
  justCompleted: { taskId: string; artifactId?: string; feedback?: Feedback } | null
}

/**
 * done 是“做到了”：做完的事都列在这里，计划外做成的也能记上。
 * all 是“全部事项”：不在主导航里（侧栏下方、规划页和待整理页有入口），日常只看首页那一件
 */
export type Page = 'now' | 'plan' | 'inbox' | 'progress' | 'done' | 'all' | 'ai' | 'data' | 'lab'

/** 完成一件事后，用户对难度的反馈 */
export type Feedback = 'ok' | 'hard' | 'more'

/*
 * ---------------- 行为记录（统计用） ----------------
 *
 * 和上面的 AppState 分开存：AppState 是“现在是什么样”，会被撤销、换快照整份替换；
 * 行为记录是“发生过什么”，存在服务器的 activity 表里，只增不减，撤销也只是再追加一条 undo。
 * 每种记录的 data 里有什么、对应以后哪类统计，见 docs/data-fields.md。
 */
export type ActivityType =
  | 'app_opened'
  | 'direction_set'
  /** 方向先存着、还没拆成路线 */
  | 'direction_saved'
  /** 存着的方向不要了 */
  | 'direction_dropped'
  | 'stage_started'
  | 'stage_done'
  | 'task_created'
  | 'task_moved'
  | 'focus_set'
  | 'due_set'
  | 'work_started'
  | 'focus_start'
  | 'focus_end'
  | 'paused'
  | 'step_toggled'
  | 'steps_set'
  | 'stuck'
  | 'unstuck'
  | 'energy_set'
  | 'artifact_drafted'
  | 'artifact_adopted'
  | 'task_done'
  | 'feedback'
  | 'undo'
  | 'plan_set'
  | 'plan_cancelled'
  | 'plan_started'
  | 'outcome_added'
  | 'outcome_updated'
  | 'rest_decision'
  /** 记下一件计划外做成的事 */
  | 'win_added'
  /** 删掉一件记错的 */
  | 'win_removed'
  /** 升级时从旧的进展记录导入的（只在服务器端生成） */
  | 'timeline'

export interface Activity {
  /** 前端生成，服务器按 (账号, id) 去重：同一条发两次只存一次 */
  id: string
  /** 发生的时间（ISO，UTC） */
  at: string
  /** 当时浏览器的时区，如 Asia/Shanghai */
  tz?: string
  /** 当时和 UTC 差几分钟（东八区是 480） */
  offsetMin?: number
  /** 属于哪一天（本地日期 yyyy-mm-dd）：凌晨 5 点前算前一天，见 lib/dates.ts 的 dayOf */
  day: string
  type: ActivityType
  taskId?: string
  stageId?: string
  data?: Record<string, unknown>
  /** app：用户操作产生的；demo：演示账号的模拟历史；import：升级时从旧数据导入的 */
  source?: 'app' | 'demo' | 'import'
}
