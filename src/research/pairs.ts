/*
 * 双任务写作实验（P6，K01–K04）。分配、计分、统计和导出逐行移植自 V2 的 web/engine.js
 * （newPair、event、score、advance、stats、exportPairs、material 的选取规则）；材料和提示语是这里另写的虚构内容。
 *
 * 一对练习 = 两轮写作（A、B），各在约定的时刻开始：
 *   - 快速演练：两轮各 30 秒，中间隔 15 秒（一共 75 秒）；定时练习：两轮各 5 分钟，B 在 A 的 24 小时后
 *   - A 到点、页面看得见、晚到不超过 3 秒（恰好 3 秒也算）时才随机分配一次：直接给一个动作，或者邀请自己选一处改
 *     分配写进存储后才显示提示（store.ts 的 mutate），刷新、两个窗口、切后台回来都读到同一个分配，不会重抽（K03）
 *   - B 不主动提示；两轮都能主动求助。B 在求助前有没有动笔单独统计（K01）
 *   - 迟到、页面看不见、A 没分配到 → 这一轮记缺失（missed，带原因）；中途看不见 → 结果是缺失；
 *     完整观察到、没有有效编辑 → 才是“未动笔”（no_edit）。缺失和未动笔分开（K03）
 *   - 快速演练和定时练习分开统计（K02）
 *
 * 只记分配、时刻和事件（open、help、shown、candidate、gap、covered）的相对毫秒；写的文字不保存、不导出（K04）。
 * 纯函数：时间和随机数都从参数传入，测试和私有对照脚本用固定的值。
 */

export const PAIR_PROTOCOL = 'paired-writing.v1'
export const PAIR_DURATION = 300_000
export const DEMO_DURATION = 30_000
export const PAIR_GAP = 86_400_000
export const DEMO_GAP = 45_000
/** 到点后最多晚这么久还能开始（含） */
export const LATE_MS = 3000
/** 两次心跳之间超过这么久，算中间有一段看不到 */
export const SEEN_MS = 4000

export type StageState = 'waiting' | 'active' | 'closed' | 'missed' | 'cancelled'
export type EventKind = 'open' | 'help' | 'shown' | 'candidate' | 'gap' | 'covered'
export interface StageEvent {
  kind: EventKind
  ms: number
}
export interface StageResult {
  any: 0 | 1 | null
  independent: 0 | 1 | null
  reason: 'missing' | 'no_edit' | 'before_help' | 'with_help'
}
export interface Stage {
  at: number
  events: StageEvent[]
  state: StageState
  /** 最近一次确认页面还看得见的时刻（只在进行中有意义） */
  seen?: number
  result?: StageResult
  /** 缺失或取消的原因：late 晚到、hidden 页面看不见、no_assignment A 没分配、exit 本人退出、aborted 不能安全续测、restored 恢复备份时没做完（P7） */
  reason?: string
}
export type Action = 'self' | 'direct'
export interface Assignment {
  pSelf: 0.5
  u: number
  action: Action
  assignedAt: number
}
export interface Pair {
  id: string
  index: number
  protocol: typeof PAIR_PROTOCOL
  demo: boolean
  reverse: boolean
  duration: number
  createdAt: number
  A: Stage
  B: Stage
  assignment?: Assignment
}
export type Phase = 'A' | 'B'

/** 十组平行的虚构材料：同一类工作、不同事实。每组 [A 的主题、做了什么、结果, B 的主题、做了什么、结果] */
const BANK: readonly (readonly string[])[] = [
  ['客服回访', '整理了 110 条回访记录', '归纳出 4 类退款原因', '门店巡检', '汇总了 75 份巡检表', '找出 6 类陈列问题'],
  ['档案数字化', '扫描了 300 页旧档案', '补全了 12 条缺失编号', '样品登记', '录入了 140 件样品', '更正了 9 条错误标签'],
  ['考勤统计', '做了一个汇总表格', '核对时间从 40 分钟缩短到 15 分钟', '库存对账', '做了一个对账模板', '月底对账从 2 小时缩短到 50 分钟'],
  ['义卖活动', '招募了 15 名志愿者', '排好了 4 个摊位班次', '亲子讲座', '邀请了 6 位讲者', '排定了 3 场讲座'],
  ['问卷清洗', '复查了 200 份问卷', '剔除了 18 份无效答卷', '合同归档', '抽查了 45 份合同', '补齐了 6 处签字'],
  ['小程序测试', '写了 25 条测试用例', '发现 4 个闪退问题', '官网改版', '检查了 40 个页面', '改正了 7 处错别字'],
  ['入职培训', '准备了 5 份练习材料', '供 30 名新人使用', '安全演练', '录了 6 段讲解视频', '供 50 名员工观看'],
  ['节水改造', '换了 12 个节水龙头', '每月少用 9 吨水', '办公耗材', '改了领用流程', '每月少用 3 箱打印纸'],
  ['读书会', '组织了 6 次线上讨论', '累计 80 人次参加', '技能分享', '办了 3 次午间分享', '累计 54 人次参加'],
  ['知识库', '更新了 16 篇帮助文档', '覆盖 5 项新功能', '设备说明', '编写了 8 张操作卡片', '覆盖 4 种常用设备'],
]

export interface Material {
  topic: string
  work: string
  result: string
  /** 要改写的那句笼统的简历 */
  original: string
}

/** 第 index 对的某一轮用哪份材料：reverse 决定 A 用前一半还是后一半（V2 material 的规则） */
export function material(index: number, phase: Phase, reverse: boolean): Material {
  const start = (phase === 'B') !== Boolean(reverse) ? 3 : 0
  const [topic, work, result] = BANK[index % BANK.length].slice(start, start + 3)
  return { topic, work, result, original: `负责过${topic}方面的工作，效果还可以。` }
}

export function newPair(id: string, index: number, demo: boolean, start: number, reverse: boolean): Pair {
  const duration = demo ? DEMO_DURATION : PAIR_DURATION
  return {
    id,
    index,
    protocol: PAIR_PROTOCOL,
    demo,
    reverse,
    duration,
    createdAt: start,
    A: { at: start, events: [], state: 'waiting' },
    B: { at: start + (demo ? DEMO_GAP : PAIR_GAP), events: [], state: 'waiting' },
  }
}

/** 记一条事件（默认同一种只记第一次）。只在进行中的一轮里记 */
export function event(s: Stage, kind: EventKind, now: number, once = true) {
  if (s.state !== 'active' || (once && s.events.some((e) => e.kind === kind))) return false
  s.events.push({ kind, ms: Math.max(0, now - s.at) })
  return true
}

/**
 * 一轮的结果。中间看不到（gap）、没观察满（covered 早于时长）都是缺失；
 * any：时长内有有效编辑；independent：有效编辑早于求助和提示
 */
export function score(s: Stage, duration: number): StageResult {
  const first = (kind: EventKind) => s.events.find((e) => e.kind === kind)?.ms ?? Infinity
  if (s.state !== 'closed' || first('gap') !== Infinity || first('covered') === Infinity || first('covered') < duration) return { any: null, independent: null, reason: 'missing' }
  const edit = first('candidate')
  const cutoff = Math.min(first('help'), first('shown'))
  const any = +(edit <= duration) as 0 | 1
  const independent = +(any && edit < cutoff) as 0 | 1
  return { any, independent, reason: !any ? 'no_edit' : independent ? 'before_help' : 'with_help' }
}

/**
 * 推进一对练习（定时调用、打开页面、切回前台时都调用）。到点才开始，打开页面不会重置目标时刻；
 * 第一轮开始时分配一次。draw 只在真正分配时才调用
 */
export function advance(pair: Pair, now: number, visible: boolean, draw: () => number): boolean {
  let changed = false
  for (const phase of ['A', 'B'] as const) {
    const s = pair[phase]
    const end = s.at + pair.duration
    if (s.state === 'waiting' && now >= s.at) {
      changed = true
      if (!visible || now - s.at > LATE_MS || (phase === 'B' && !pair.assignment)) {
        s.state = 'missed'
        s.reason = !pair.assignment && phase === 'B' ? 'no_assignment' : !visible ? 'hidden' : 'late'
        continue
      }
      if (phase === 'A' && !pair.assignment) {
        const u = draw()
        if (!(u >= 0 && u < 1)) throw Error('无效的随机数')
        pair.assignment = { pSelf: 0.5, u, action: u < 0.5 ? 'self' : 'direct', assignedAt: now }
      }
      s.state = 'active'
      s.seen = now
      event(s, 'open', now)
    }
    if (s.state !== 'active') continue
    if (!visible || now - s.seen! > SEEN_MS || now < s.seen!) {
      changed = event(s, 'gap', now) || changed
    }
    if (now >= end) {
      if (!s.events.some((e) => e.kind === 'gap')) event(s, 'covered', now)
      s.state = 'closed'
      s.result = score(s, pair.duration)
      changed = true
    } else if (now - s.seen! >= 1000) {
      s.seen = now
      changed = true
    }
  }
  return changed
}

/**
 * 页面里每次心跳调用这个（V2 app.js 的 tick）：推进之后，A 已经缺失、B 还在等的，B 也直接记缺失（没有分配，不会再开始）
 */
export function tickPair(pair: Pair, now: number, visible: boolean, draw: () => number): boolean {
  let changed = advance(pair, now, visible, draw)
  if (pair.A.state === 'missed' && pair.B.state === 'waiting') {
    pair.B.state = 'missed'
    pair.B.reason = 'no_assignment'
    changed = true
  }
  return changed
}

/** A 进行中、已经分配了才有提示；B 不主动提示 */
export function hint(pair: Pair, phase: Phase) {
  if (phase !== 'A' || pair.A.state !== 'active' || !pair.assignment) return ''
  return pair.assignment.action === 'self' ? '自己挑一处最想改的地方，直接动笔。' : '先把“负责过……方面的工作”换成材料里具体做过的事。'
}

/** 本人退出这一对：已有结果保留，没结束的轮次记取消（之后算缺失） */
export function exitPair(pair: Pair) {
  for (const s of [pair.A, pair.B])
    if (s.state === 'active' || s.state === 'waiting') {
      s.state = 'cancelled'
      s.reason = 'exit'
    }
}

/** K03 的回退：不能安全续测时结束本次观察并记原因（已分配和已有事件都保留，旧导出仍能复算） */
export function abortPair(pair: Pair, reason: string) {
  for (const s of [pair.A, pair.B])
    if (s.state === 'active' || s.state === 'waiting') {
      s.state = 'cancelled'
      s.reason = reason
    }
}

export interface ActionStats {
  action: Action
  n: number
  a: { yes: number; n: number }
  b: { yes: number; n: number }
  bAny: { yes: number; n: number }
  pending: number
  missing: number
}

/** 按分配统计：A 的首次动笔、B 的求助前独立动笔、B 的动笔；待测和缺失单独数。demo 决定统计演练还是定时练习（K02） */
export function stats(pairs: Pair[], demo: boolean): ActionStats[] {
  const data = pairs.filter((p) => p.demo === demo && p.assignment)
  return (['direct', 'self'] as const).map((action) => {
    const subset = data.filter((p) => p.assignment!.action === action)
    const count = (phase: Phase, field: 'any' | 'independent') => {
      const vals = subset.map((p) => p[phase].result?.[field]).filter((v): v is 0 | 1 => Number.isInteger(v))
      return { yes: vals.reduce((a: number, b) => a + b, 0), n: vals.length }
    }
    return {
      action,
      n: subset.length,
      a: count('A', 'any'),
      b: count('B', 'independent'),
      bAny: count('B', 'any'),
      pending: subset.filter((p) => ['waiting', 'active'].includes(p.B.state)).length,
      missing: subset.filter((p) => ['missed', 'closed', 'cancelled'].includes(p.B.state) && p.B.result?.independent == null).length,
    }
  })
}

/** 导出的一轮：只有这些键（研究导出的白名单，K04） */
export interface ExportStage {
  at: number
  state: StageState
  events: StageEvent[]
  result: StageResult | null
  reason: string | null
}
export interface ExportPair {
  id: string
  protocol: string
  index: number
  demo: boolean
  reverse: boolean
  duration: number
  assignment: Assignment | null
  A: ExportStage
  B: ExportStage
}

export function exportPairs(pairs: Pair[]): ExportPair[] {
  const stage = (s: Stage): ExportStage => ({ at: s.at, state: s.state, events: s.events.map(({ kind, ms }) => ({ kind, ms })), result: s.result ?? null, reason: s.reason ?? null })
  return pairs.map((p) => ({
    id: p.id,
    protocol: p.protocol,
    index: p.index,
    demo: p.demo,
    reverse: p.reverse,
    duration: p.duration,
    assignment: p.assignment ? { pSelf: p.assignment.pSelf, u: p.assignment.u, action: p.assignment.action, assignedAt: p.assignment.assignedAt } : null,
    A: stage(p.A),
    B: stage(p.B),
  }))
}

/** 进行中或还在等的一对（同一时间只允许一对） */
export const activePair = (pairs: Pair[]) => pairs.find((p) => [p.A, p.B].some((s) => s.state === 'active' || s.state === 'waiting'))
/** 正在写的那一轮 */
export const activePhase = (p: Pair | undefined): Phase | null => (p?.A.state === 'active' ? 'A' : p?.B.state === 'active' ? 'B' : null)
