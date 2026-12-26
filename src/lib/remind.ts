/**
 * 到点提醒（整合 P5，E01、E04、E05）。
 *
 * 约好的时间仍然记在每件事自己的 Task.planAt 上（原版字段，随任务快照同步，旧版本页面也认识）。
 * 一件事一个约定，互不影响：换当前行动不再取消别的事的约定（原版会取消，见 P0 基线测试）。
 *
 * 这里只管“提醒过没有”，存在这台设备上按身份分开的键里（不进任务快照）：
 *   - 修订号：每次约好、改约，planEventId 都会换一个新的。提醒按“任务 + 这次约定的编号”记，
 *     同一版约定最多提醒一次；改约之后是新的一版，旧的那版即使有迟到的定时器也对不上，不会再提醒。
 *   - 约定时的时区和时差：planAt 是一个确定的瞬间，显示时按现在所在地的钟点；换了时区可以看出原来是按哪里约的。
 *   - 避让：本轮面板的前五分钟（没暂停时）、简洁视图、实验期间、休息时间先不提醒，结束后对仍然有效的约定提醒一次。
 *
 * 纯函数，时间和环境都作为参数传进来，方便测试。
 */
import type { Task } from '../data/types'
import { minutesOf, restTimeFromText } from './dates'

/** 到点后多久内还提醒（和首页“约好的时间到了”一致）：过了很久就不再提，不做“逾期”式提醒 */
export const DUE_WINDOW_MS = 6 * 3600_000
/** 本轮面板开始后的这段时间里不打断（和五分钟启动观察一致） */
export const SETTLE_MS = 5 * 60_000

/** 一次约定的修订号：同一件事改约后换一个 */
export const revisionOf = (t: Pick<Task, 'id' | 'planAt' | 'planEventId'>) => `${t.id}:${t.planEventId ?? t.planAt ?? ''}`

export interface BookNote {
  /** 约定的编号（planEventId） */
  id: string
  at: string
  /** 约定时所在的时区和当时与 UTC 差几分钟（东八区 480） */
  tz: string
  offsetMin: number
  /** 这台设备上这件事第几次约（改约加 1） */
  rev: number
}

export interface RemindLedger {
  v: 1
  /** 修订号 → 提醒的时刻（毫秒） */
  told: Record<string, number>
  /** 任务编号 → 最近一次在这台设备上约的情况 */
  booked: Record<string, BookNote>
  /** 关掉了到点提醒（E01 的回退：调度器停下，约定照旧都在） */
  off?: boolean
}

export const emptyLedger = (): RemindLedger => ({ v: 1, told: {}, booked: {} })

export function readLedger(raw: string | null): RemindLedger {
  try {
    const x = JSON.parse(raw ?? 'null') as RemindLedger | null
    if (x && x.v === 1 && x.told && typeof x.told === 'object' && x.booked && typeof x.booked === 'object') return x
  } catch {
    /* 坏了就当没有：最多多提醒一次 */
  }
  return emptyLedger()
}

/** 两周前提醒过的记录可以丢掉了（那些约定早就过了提醒窗口） */
export function pruneLedger(l: RemindLedger, now: number): RemindLedger {
  const told = Object.fromEntries(Object.entries(l.told).filter(([, at]) => now - at < 14 * 86_400_000))
  return { ...l, told }
}

/** 约好、改约时记下时区和修订次数 */
export function noteBooking(l: RemindLedger, taskId: string, id: string, at: string, env: { tz: string; offsetMin: number }): RemindLedger {
  const prev = l.booked[taskId]
  return { ...l, booked: { ...l.booked, [taskId]: { id, at, tz: env.tz, offsetMin: env.offsetMin, rev: (prev?.rev ?? 0) + 1 } } }
}

/** 现在为什么先不提醒（null：可以提醒） */
export type Hold = 'round' | 'focus' | 'experiment' | 'rest' | 'off' | null

export interface HoldCtx {
  now: number
  /** 到点提醒开关（E01 的回退：关掉后调度器停下，约定照旧都在） */
  enabled: boolean
  /** 本轮面板：开始时刻、累计专注毫秒（不算暂停）、是否暂停中 */
  round?: { activeMs: number; paused: boolean } | null
  /** 简洁视图开着 */
  focus?: boolean
  /** 正在进行的实验（配对练习、独立启动验证，P6 接入） */
  experiment?: boolean
  /** 今天选了“到这里”（首页的休息决定） */
  restStop?: boolean
}

export function holdOf(c: HoldCtx): Hold {
  if (!c.enabled) return 'off'
  if (c.experiment) return 'experiment'
  if (c.round && !c.round.paused && c.round.activeMs < SETTLE_MS) return 'round'
  if (c.focus) return 'focus'
  if (c.restStop) return 'rest'
  return null
}

/** 这件事现在是不是在用户定的休息时间里（休息时间只管求职的事，和首页休息提醒一致） */
export function restingFor(task: Task, tasks: Task[], now: Date) {
  if (task.category !== '求职') return false
  for (const t of tasks) {
    if (t.bucket !== 'maintain' || !t.rest) continue
    const r = restTimeFromText(t.title) ?? t.restAfter
    if (!r) continue
    const mins = now.getHours() * 60 + now.getMinutes()
    return mins >= minutesOf(r) || now.getHours() < 5
  }
  return false
}

/** 约好的、还没完成的事里，哪些到点了还没提醒过（按到点先后） */
export function dueToTell(tasks: Task[], ledger: RemindLedger, now: number) {
  return tasks
    .filter((t) => t.planAt && t.status !== 'done' && t.bucket !== 'archived')
    .filter((t) => {
      const at = Date.parse(t.planAt!)
      return Number.isFinite(at) && at <= now && now - at < DUE_WINDOW_MS && !(revisionOf(t) in ledger.told)
    })
    .sort((a, b) => Date.parse(a.planAt!) - Date.parse(b.planAt!))
}

/** 到点了、还在提醒窗口里的事（不管提醒过没有）：首页“约好的时间到了”用 */
export function dueNow(tasks: Task[], now: number) {
  return tasks
    .filter((t) => t.planAt && t.status !== 'done' && t.bucket !== 'archived')
    .filter((t) => {
      const at = Date.parse(t.planAt!)
      return Number.isFinite(at) && at <= now && now - at < DUE_WINDOW_MS
    })
    .sort((a, b) => Date.parse(a.planAt!) - Date.parse(b.planAt!))
}

/** 还没到点的约定（按时间先后） */
export function upcoming(tasks: Task[], now: number) {
  return tasks
    .filter((t) => t.planAt && t.status !== 'done' && t.bucket !== 'archived' && Date.parse(t.planAt) > now)
    .sort((a, b) => Date.parse(a.planAt!) - Date.parse(b.planAt!))
}

/** 记下这些已经提醒过 */
export function markTold(l: RemindLedger, list: Pick<Task, 'id' | 'planAt' | 'planEventId'>[], now: number): RemindLedger {
  const told = { ...l.told }
  for (const t of list) told[revisionOf(t)] = now
  return { ...l, told }
}

/** 怎么提醒：页面里一定提示；取得通知权限、页面在后台时另发系统通知（关掉应用后不保证送达，要靠日历） */
export function channelsFor(o: { permission: NotificationPermission | 'unsupported'; hidden: boolean }): ('page' | 'system')[] {
  return o.permission === 'granted' && o.hidden ? ['page', 'system'] : ['page']
}

/** 约时间面板里关于通知的一句话 */
export function notifyNote(permission: NotificationPermission | 'unsupported') {
  return permission === 'granted'
    ? '到点时页面要开着，放在后台也可以，系统通知里会显示事项名称。关掉应用后不保证提醒，请加到日历。'
    : permission === 'denied' || permission === 'unsupported'
      ? '这个浏览器没有允许通知，到点时只在页面里提示。应用可能关着时，请加到日历。'
      : '到点时页面要开着才会提示。约好后会问一次要不要允许通知；应用可能关着时，请加到日历。'
}

/** 和另一件事约在差不多同一时间（前后 15 分钟内）：只提醒一句，仍然可以约 */
export function overlapWith(tasks: Task[], taskId: string, at: Date) {
  return tasks.find(
    (t) => t.id !== taskId && t.planAt && t.status !== 'done' && t.bucket !== 'archived' && Math.abs(Date.parse(t.planAt) - at.getTime()) < 15 * 60_000,
  )
}

/** 现在所在的时区和时差 */
export function envNow(d = new Date()) {
  let tz = 'UTC'
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    /* 老浏览器 */
  }
  return { tz, offsetMin: -d.getTimezoneOffset() }
}

/** 挪出规划（放到稍后考虑、维持安排、归档）时，原版会一并取消约定：在提示里说出来（E01 的“约定去向”） */
export function movePlanNote(task: Pick<Task, 'planAt' | 'planCal'>, bucket: string, now = Date.now()) {
  if (bucket === 'plan' || !task.planAt || Date.parse(task.planAt) <= now) return ''
  return task.planCal ? '，约好的时间一并取消了（日历里那条需要你自己删掉）' : '，约好的时间一并取消了'
}

/**
 * 约之前的检查（E02）：已经过去的时间不能约；和用户定的规矩（休息日、求职的休息时间）冲突时先提示，
 * 本人再确认一次才约；和另一件事约在差不多同一时间只提一句。规矩按这件事读（planRulesFor），多件事各用各的
 */
export function planCheck(at: Date, o: { now: number; conflictWith: (d: Date) => string | null; tasks: Task[]; taskId: string }) {
  if (Number.isNaN(at.getTime())) return { ok: false as const, why: 'invalid' as const }
  if (at.getTime() <= o.now) return { ok: false as const, why: 'past' as const }
  const conflict = o.conflictWith(at)
  const overlap = overlapWith(o.tasks, o.taskId, at)
  return { ok: true as const, conflict, overlap: overlap?.title ?? null, needsConfirm: !!conflict }
}

/** 日历的说明（E03）：同一个约定在日历里只有一条（同一个 UID，再加一次是更新它）；导出后改约，日历不会自动跟着改 */
export function calNote(task: Pick<Task, 'planAt' | 'planCal'>) {
  const stale = !!task.planCal && task.planCal !== task.planAt
  const text = stale
    ? '日历里还是原来那个时间的提醒：再加一次会更新它，或者把旧的那条删掉。'
    : task.planCal
      ? '已经生成过日历文件。之后在这里改了时间，日历不会自动跟着改，记得再加一次。'
      : '页面开着时到点会提醒你。日历文件只在你的设备上生成，应用关着时由日历提醒；之后改约，日历不会自动跟着改。'
  return { stale, text }
}
