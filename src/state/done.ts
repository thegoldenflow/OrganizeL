import type { AppState, Task } from '../data/types'
import { addDays, dayOf, fromIso, weekdayLabel } from '../lib/dates'
import { BUCKET_LABEL, RECURRING_DONE } from './reducer'

/*
 * “做到了”页的数据：做完的事从几处凑到一起，按天排好。纯函数，能在 Node 里测（npm test）。
 *
 * 从哪儿来：
 * - task       做完的事项（规划、待整理、维持安排里的一次性事项……）：status = done，按 doneAt 算哪天
 * - recurring  维持安排里的周期事项做了一次：事项本身不结束，进展里记一条“标题（这次已做）”
 * - stage      走完的阶段
 * - good_news  外部结果收到了积极回应
 * - win        计划外做成的事：用户自己在“做到了”页记的（AppState.wins）
 *
 * “几件”只数 task、recurring、win 这三种自己做成的事；阶段和好消息照样列出来，不算件数。
 */

export type DoneKind = 'task' | 'recurring' | 'stage' | 'good_news' | 'win'

export interface DoneItem {
  /** 列表里的唯一键 */
  key: string
  kind: DoneKind
  title: string
  /** 补充一句（好消息的回复内容） */
  detail?: string
  /** 属于哪一天（本地日期 yyyy-mm-dd，凌晨 5 点换天） */
  day: string
  /** 同一天里排先后用（ISO） */
  at: string
  /** 从哪儿来，给人看的：“规划 · 准备材料”“维持安排”“随手记下的”“计划外” */
  from: string
  taskId?: string
  winId?: string
}

/** 自己做成的事（算件数）：计划内的和计划外的 */
export const COUNTED: ReadonlySet<DoneKind> = new Set<DoneKind>(['task', 'recurring', 'win'])
/** 计划内的：之前就记下了（规划、待整理、维持安排里本来就有） */
export const PLANNED: ReadonlySet<DoneKind> = new Set<DoneKind>(['task', 'recurring'])

function taskFrom(s: AppState, t: Task) {
  const stage = t.stageId ? s.stages.find((x) => x.id === t.stageId) : undefined
  if (t.bucket === 'plan' && stage) return `规划 · ${stage.title}`
  if (t.captured && (t.bucket === 'inbox' || t.bucket === 'archived')) return '随手记下的'
  return BUCKET_LABEL[t.bucket]
}

/** 做完的全部，新的在前 */
export function doneItems(s: AppState): DoneItem[] {
  const out: DoneItem[] = []
  const taskOf = new Map(s.tasks.map((t) => [t.id, t]))

  for (const t of s.tasks) {
    // 没有完成时间的（很早以前的数据）不知道算哪天，不编一个
    if (t.status !== 'done' || !t.doneAt) continue
    out.push({ key: `t:${t.id}`, kind: 'task', title: t.title, day: dayOf(new Date(t.doneAt)), at: t.doneAt, from: taskFrom(s, t), taskId: t.id })
  }

  for (const e of s.events) {
    if (e.kind !== 'progress' || !e.taskId || !e.title.endsWith(RECURRING_DONE)) continue
    // 事项还在就用它现在的名字（可能改过名），删掉了就用记录里的
    const title = taskOf.get(e.taskId)?.title ?? e.title.slice(0, -RECURRING_DONE.length)
    out.push({ key: `e:${e.id}`, kind: 'recurring', title, day: dayOf(new Date(e.at)), at: e.at, from: '维持安排', taskId: e.taskId })
  }

  for (const st of s.stages) {
    if (st.status !== 'done' || !st.doneAt) continue
    out.push({ key: `s:${st.id}`, kind: 'stage', title: st.title, day: dayOf(new Date(st.doneAt)), at: st.doneAt, from: '走完一个阶段' })
  }

  for (const o of s.outcomes) {
    if (o.status !== 'positive') continue
    out.push({ key: `o:${o.id}`, kind: 'good_news', title: o.title, detail: o.result, day: dayOf(new Date(o.at)), at: o.at, from: '好消息' })
  }

  for (const w of s.wins ?? []) {
    out.push({ key: `w:${w.id}`, kind: 'win', title: w.title, day: w.day, at: w.createdAt, from: '计划外', winId: w.id })
  }

  // 天新的在前；同一天里后做的在前。补记的（记的是昨天）按它属于的那天排
  return out.sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** 顶上那句话用的数：今天、最近 7 天（含今天）、一共做成了几件 */
export function doneCounts(items: DoneItem[], now = new Date()) {
  const today = dayOf(now)
  const weekStart = dayOf(addDays(now, -6))
  let todayN = 0
  let week = 0
  let total = 0
  let unplanned = 0
  for (const x of items) {
    if (!COUNTED.has(x.kind)) continue
    total++
    if (x.kind === 'win') unplanned++
    if (x.day === today) todayN++
    if (x.day >= weekStart && x.day <= today) week++
  }
  return { today: todayN, week, total, unplanned }
}

/** 分组标题：今天、昨天、12月20日 周日 */
export function dayLabel(day: string, now = new Date()) {
  const today = dayOf(now)
  if (day === today) return '今天'
  if (day === dayOf(addDays(now, -1))) return '昨天'
  const d = fromIso(day)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${weekdayLabel(d)}`
}

/** 按天分组（输入已经按天排好） */
export function groupByDay(items: DoneItem[]) {
  const groups: { day: string; items: DoneItem[] }[] = []
  for (const x of items) {
    const last = groups[groups.length - 1]
    if (last?.day === x.day) last.items.push(x)
    else groups.push({ day: x.day, items: [x] })
  }
  return groups
}

/* ---------------- 记一件时：是不是之前就记下了？ ---------------- */

/** 去掉空格和标点，只留字和数字 */
const plain = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')

/** 相邻两个字的组合：“改简历” → 改简、简历。中文不分词，用它来比两句话像不像 */
function pairs(text: string) {
  const p = plain(text)
  const out = new Set<string>()
  for (let i = 0; i < p.length - 1; i++) out.add(p.slice(i, i + 2))
  return out
}

/** 还没做完、可以勾掉的事：不含已归档的、休息规则 */
const openTask = (t: Task) => t.status !== 'done' && t.bucket !== 'archived' && !t.rest

/**
 * 输入的这句话像不像之前记下、还没做完的某件事：像的话页面上问一句“是这件吗？勾掉它”，免得同一件事记两遍。
 * 规则：输入里相邻两字的组合，至少一半出现在事项标题里（“改简历”和“改写简历里的项目经历”有“简历”，算像）；
 * 或者一句完整包含另一句。最多给 3 件，最像的在前
 */
export function matchOpenTasks(s: AppState, text: string, limit = 3): Task[] {
  const q = plain(text)
  if (q.length < 2) return []
  const qp = pairs(text)
  const scored: { t: Task; score: number }[] = []
  for (const t of s.tasks) {
    if (!openTask(t)) continue
    const title = plain(t.title)
    let score = 0
    if (title.includes(q) || (title.length >= 2 && q.includes(title))) score = 1
    else {
      let hit = 0
      for (const p of qp) if (title.includes(p)) hit++
      score = qp.size ? hit / qp.size : 0
    }
    if (score >= 0.5) scored.push({ t, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.t)
}
