import type { Activity, AppState } from '../data/types'
import { STATE_VERSION, upgradeState } from '../data/seed'
import type { CoachEvent } from '../coach/types'
import { checkCoachEvent, sameCoachContent } from '../../server/coachCheck'
import { checkActivity } from '../../server/activityCheck'
import { projectRounds } from '../coach/rounds'
import { DEFAULT_SETTINGS, type CoachSettings } from '../coach/recorder'
import { emptyRoundData, type QueueItem, type RoundData, type TaskDraft } from '../coach/session'
import { ARMS, CAPS } from '../coach/adaptive'
import { CohortError, validate as validateCohort, type CohortModel, type Prior, type PriorCell } from '../coach/cohort'
import type { StoredCohort } from '../coach/cohortStore'
import { DEMO_DURATION, DEMO_GAP, PAIR_DURATION, PAIR_GAP, PAIR_PROTOCOL, score, type Pair, type Stage, type StageEvent } from '../research/pairs'
import { create as createTrial, TRIAL_DURATION, type Trial, type TrialPlan, type TrialSlot } from '../research/trial'
import { TRIAL_POLICIES, TRIAL_SCHEMA } from '../research/protocol'
import type { ResearchData } from '../research/store'
import { emptyLedger, revisionOf, type BookNote, type RemindLedger } from '../lib/remind'
import { arr, bad, BackupError, bool, day, id, int, isObj, LISTS, NOTHING, num, obj, oneOf, record, req, safeKey, SINGLE, str, ts } from './fields'

/*
 * 备份文件（P7，L09–L11）。纯函数：打包、校验、重建，不碰存储（写进存储见 ./apply.ts）。
 *
 * 一份备份可以有一个或几个档案。每个档案带：任务快照（任务、步骤、成果草稿、进展、计划外做成的事、助手对话）、
 * 陪跑记录（事件）、本轮草稿和稍后做、陪跑设置、约定提醒记录、群体包和档案码、研究记录、本机行为记录。
 *
 * 不带的（L10、L11：密钥、发送许可和通知权限一律不继承）：
 *   - 登录密码、AI 连接和 Key（都在服务器上，本来就不在这台设备）、模型发送许可（服务器上按账号存）、
 *     浏览器的通知权限、同步到账号的设置（syncFrom、includeEarlier）、哪些事件已存进账号（acked）
 *   - 个人模型：从来不存，恢复后照常从陪跑事件重建（模型来源只能是事件）
 *
 * 恢复时（unpack）：
 *   - 每条记录按白名单重拼（fields.ts），文字只是文字，进不了页面结构；时间、编号、取值不对就整份拒收，一条也不写
 *   - 进行中的陪跑：这一轮补一条“中断”结束（不用于学习），写的内容转成这件事的草稿
 *   - 研究：结束的轮次按事件重新计分（不信文件里的结果）；没做完的配对取消、十六天计划停止（一份计划不能在两处各做一次）；
 *     已有的分配原样保留，不重新抽签；计划自己的练习模型清空
 *   - 约定提醒：带上已提醒过的记录，恢复时已经到点的约定也记成提醒过，换设备不会再提醒一次
 */

export const BACKUP_APP = 'nextstep'
export const BACKUP_KIND = 'backup'
export const BACKUP_SCHEMA = 1
/** 一份备份最多这么大（字符数）。浏览器本机存储本来也就几 MB */
export const MAX_CHARS = 10 * 1024 * 1024
export const MAX_PROFILES = 50

/** 文件里写给人看的说明：明确包含什么、不包含什么（L09） */
export const CONTAINS = ['任务和步骤', '成果草稿', '进展记录', '计划外做成的事', '助手对话', '陪跑记录', '本轮草稿和稍后做', '陪跑设置', '约定提醒记录', '群体包和档案码', '研究记录', '本机行为记录'] as const
export const EXCLUDES = ['登录密码', 'AI 连接和 Key', '模型发送许可', '通知权限', '同步到账号的设置', '个人模型（恢复后从陪跑记录重建）'] as const
export const FILE_NOTE = '这是 NextStep 的完整备份，没有加密，含任务、草稿等个人内容。请当敏感数据保管，不要当研究摘要或群体摘要发给别人。'

export type SourceScope = 'account' | 'local'

export interface ProfileData {
  /** 任务快照；null 表示这个档案还没存过任务（打开时是空白的） */
  state: AppState | null
  coach: CoachEvent[]
  round: RoundData
  settings: CoachSettings
  cohort: StoredCohort | null
  donor: string | null
  research: ResearchData | null
  remind: RemindLedger | null
  activity: Activity[]
}

export interface BackupProfile {
  name: string
  /** 来源：账号（u+编号）或本机档案（档案编号）。恢复时记进导入批次，用来对应新旧编号 */
  source: { scope: SourceScope; id: string }
  data: ProfileData
}

export interface BackupFile {
  app: typeof BACKUP_APP
  kind: typeof BACKUP_KIND
  schema: number
  /** 这份备份的编号：同一份备份恢复过、目标档案还在，就不再恢复一次（重导不翻倍） */
  id: string
  exportedAt: string
  stateVersion: number
  note: string
  contains: readonly string[]
  excludes: readonly string[]
  profiles: BackupProfile[]
}

/** 恢复时会改掉的东西，预览里先说明 */
export interface RestoreNotes {
  /** 没结束的陪跑轮次（补“中断”结束，不用于学习） */
  interrupted: number
  /** 进行中的那一轮（写的内容转成草稿） */
  session: boolean
  /** 没做完、恢复后取消的配对练习 */
  pairsCancelled: number
  /** 没做完、恢复后停止的十六天计划 */
  trialHalted: boolean
  /** 计划锁定的策略在这个版本里找不到：保留事件，停止自动干预（K06 的回退） */
  trialHeld: boolean
  /** 恢复时已经到点、记成提醒过的约定 */
  remindersSettled: number
  /** 找不到对应事项的陪跑轮次、草稿、稍后做（保留，不按标题去合并） */
  orphans: number
}

export interface Counts {
  tasks: number
  /** 成果草稿 + 本轮草稿 */
  drafts: number
  /** 还没完成的约定 */
  bookings: number
  /** 配对练习 + 十六天计划 */
  experiments: number
  /** 陪跑轮次 */
  rounds: number
  /** 恢复时标为中断的：没结束的轮次 + 取消的配对 + 停止的计划 */
  interrupted: number
  cohort: boolean
}

export interface IncomingProfile extends BackupProfile {
  notes: RestoreNotes
  counts: Counts
}
export interface Incoming {
  id: string
  exportedAt: string
  profiles: IncomingProfile[]
}

/* ---------------- 打包 ---------------- */

/** 同步到账号的设置不进备份（发送许可不继承） */
export function portableSettings(s: CoachSettings): CoachSettings {
  const { syncFrom: _from, includeEarlier: _earlier, ...rest } = s
  void _from
  void _earlier
  return rest
}

export function packFile(profiles: BackupProfile[], now: Date, fileId: string): BackupFile {
  return {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    schema: BACKUP_SCHEMA,
    id: fileId,
    exportedAt: now.toISOString(),
    stateVersion: STATE_VERSION,
    note: FILE_NOTE,
    contains: CONTAINS,
    excludes: EXCLUDES,
    profiles: profiles.map((p) => ({ ...p, data: { ...p.data, settings: portableSettings(p.data.settings) } })),
  }
}

/** 备份文件名：NextStep备份-<档案名或“全部本机档案”>-yyyymmdd-hhmm.json（文件名里不能用的字符换成空格） */
export function backupName(label: string, now: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`
  return `NextStep备份-${label.replace(/[\\/:*?"<>|]/g, ' ').trim() || '档案'}-${stamp}.json`
}

/* ---------------- 校验和重建 ---------------- */

const newer = (): never => {
  throw new BackupError(`这份备份来自更新的版本，当前版本读不全，${NOTHING}请先更新应用再恢复。`)
}

function cleanState(raw: unknown): { state: AppState; orphans: number } {
  const o = obj(raw, 'state')
  if (typeof o.version === 'number' && o.version > STATE_VERSION) newer()
  const single = record(o, SINGLE, 'state')
  const lists: Record<string, { id: string }[]> = {}
  for (const [key, fields] of Object.entries(LISTS)) {
    // 计划外做成的事（wins）是版本 8 才有的：旧备份里没有就当空的
    if (o[key] === undefined && (key === 'wins' || key === 'messages')) {
      lists[key] = []
      continue
    }
    const list = arr(o[key], `state.${key}`).map((x, i) => record(x, fields as never, `state.${key}[${i}]`) as { id: string })
    const seen = new Set<string>()
    for (const x of list) {
      if (seen.has(x.id)) bad(`state.${key} 里有重复的编号`)
      seen.add(x.id)
    }
    lists[key] = list
  }
  const state = { ...single, ...lists } as unknown as AppState
  // 引用：事项从来不删、成果也不删，所以这些必须对得上；对不上说明文件被改过或拼错了
  const tasks = new Set(state.tasks.map((t) => t.id))
  const artifacts = new Set(state.artifacts.map((a) => a.id))
  for (const a of state.artifacts) if (!tasks.has(a.taskId)) bad('有成果找不到所属的事项')
  for (const t of state.tasks) if (t.artifactId && !artifacts.has(t.artifactId)) bad('有事项指向不存在的成果')
  if (state.focusTaskId && !tasks.has(state.focusTaskId)) bad('当前行动指向不存在的事项')
  if (state.resume && (!tasks.has(state.resume.taskId) || !artifacts.has(state.resume.artifactId))) bad('续写位置指向不存在的事项')
  if (state.justCompleted && (!tasks.has(state.justCompleted.taskId) || (state.justCompleted.artifactId && !artifacts.has(state.justCompleted.artifactId))))
    bad('刚完成的记录指向不存在的事项')
  // 阶段换过路线后，归档的旧事项可能还挂着旧阶段：这是原来就有的情况，只计数、不拒收
  const stages = new Set(state.stages.map((s) => s.id))
  const orphans = state.tasks.filter((t) => t.stageId && !stages.has(t.stageId)).length
  return { state: upgradeState(state), orphans }
}

function cleanCoach(raw: unknown, now: number, nowIso: string, offsetMin: number): { events: CoachEvent[]; interrupted: number } {
  if (raw === undefined || raw === null) return { events: [], interrupted: 0 }
  const byId = new Map<string, CoachEvent>()
  for (const [i, x] of arr(raw, 'coach', 500_000).entries()) {
    if (isObj(x) && x.source === 'demo') throw new BackupError(`这份备份里有演示账号的记录，演示记录不能恢复成个人档案，${NOTHING}`)
    const row = checkCoachEvent(x, now)
    if (typeof row === 'string') bad(`陪跑记录第 ${i + 1} 条：${row}`)
    const r = row as Exclude<typeof row, string>
    const e: CoachEvent = {
      id: r.id,
      round: r.round,
      seq: r.seq,
      type: r.type as CoachEvent['type'],
      at: r.at,
      offsetMin: r.offsetMin,
      page: r.page,
      mono: r.mono,
      source: 'app',
      ...(r.tz ? { tz: r.tz } : {}),
      ...(r.corrects ? { corrects: r.corrects } : {}),
      ...(r.data ? { data: r.data } : {}),
    }
    const had = byId.get(e.id)
    if (had) {
      if (!sameCoachContent(had as never, e as never)) bad('陪跑记录里同一个编号有两份不同的内容')
      continue
    }
    byId.set(e.id, e)
  }
  const events = [...byId.values()]
  // 没结束的轮次：这里补一条“中断”结束（和关页面后补写的一样，编号固定），观察窗口不能跨设备接着算
  const open = projectRounds(events).rounds.filter((r) => r.status === 'open')
  for (const r of open)
    events.push({
      id: `${r.id}:end`,
      round: r.id,
      seq: 1_000_000,
      type: 'round_end',
      at: nowIso,
      offsetMin,
      page: 'restore',
      mono: 0,
      source: 'app',
      data: { status: 'interrupted', why: 'restore' },
    })
  return { events, interrupted: open.length }
}

const draftOf = (v: unknown, where: string): TaskDraft => {
  const o = obj(v, where)
  const out: TaskDraft = { text: req(str(100_000))(o.text, `${where}.text`), cursor: req(int(0, 1e7))(o.cursor, `${where}.cursor`), at: req(ts)(o.at, `${where}.at`) }
  const next = str(2000)(o.next, `${where}.next`)
  if (next !== undefined) out.next = next
  const last = id(o.lastRound, `${where}.lastRound`)
  if (last) out.lastRound = last
  if (o.alt != null) {
    const a = obj(o.alt, `${where}.alt`)
    out.alt = { text: req(str(100_000))(a.text, `${where}.alt.text`), at: req(ts)(a.at, `${where}.alt.at`) }
  }
  return out
}

function cleanRound(raw: unknown, tasks: Set<string> | null, nowIso: string): { round: RoundData; session: boolean; orphans: number } {
  if (raw === undefined || raw === null) return { round: emptyRoundData(), session: false, orphans: 0 }
  const o = obj(raw, 'round')
  if (o.v !== 1) bad('本轮记录的版本不对')
  const queue: QueueItem[] = arr(o.queue ?? [], 'round.queue', 2000).map((x, i) => {
    const q = obj(x, `round.queue[${i}]`)
    const item: QueueItem = { task: req(id)(q.task, `round.queue[${i}].task`), title: req(str(2000))(q.title, `round.queue[${i}].title`), at: req(ts)(q.at, `round.queue[${i}].at`) }
    const resume = str(2000)(q.resume, `round.queue[${i}].resume`)
    if (resume !== undefined) item.resume = resume
    return item
  })
  if (new Set(queue.map((q) => q.task)).size !== queue.length) bad('稍后做里同一件事出现了两次')
  const drafts: Record<string, TaskDraft> = {}
  for (const [k, v] of Object.entries(obj(o.drafts ?? {}, 'round.drafts'))) {
    safeKey(k, 'round.drafts')
    req(id)(k, 'round.drafts 的键')
    drafts[k] = draftOf(v, `round.drafts.${k}`)
  }
  let session = false
  if (o.session != null) {
    // 进行中的那一轮不搬过去：写的内容转成这件事的草稿（原来就有草稿、内容又不一样的，原来那份留作另一份）
    const s = obj(o.session, 'round.session')
    const task = req(id)(s.task, 'round.session.task')
    safeKey(task, 'round.session.task')
    const text = str(100_000)(s.text, 'round.session.text') ?? ''
    const cursor = int(0, 1e7)(s.cursor, 'round.session.cursor') ?? text.length
    const round = id(s.round, 'round.session.round')
    const had = drafts[task]
    if (text.trim() || !had)
      drafts[task] = {
        text,
        cursor,
        at: nowIso,
        ...(had?.next ? { next: had.next } : {}),
        ...(round ? { lastRound: round } : had?.lastRound ? { lastRound: had.lastRound } : {}),
        ...(had && had.text !== text && had.text.trim() ? { alt: { text: had.text, at: had.at } } : had?.alt ? { alt: had.alt } : {}),
      }
    session = true
  }
  const orphans = tasks ? queue.filter((q) => !tasks.has(q.task)).length + Object.keys(drafts).filter((k) => !tasks.has(k)).length : 0
  return { round: { v: 1, rev: 0, session: null, queue, drafts }, session, orphans }
}

const MODES_ALL = ['quiet', 'nudge', 'direct', 'self', 'guide', 'auto'] as const
function cleanSettings(raw: unknown): CoachSettings {
  const out: CoachSettings = { ...DEFAULT_SETTINGS }
  if (raw === undefined || raw === null) return out
  const o = obj(raw, 'settings')
  const flags = ['record', 'classifier', 'quickStart', 'review', 'autoOk', 'explore', 'aiOff'] as const
  for (const k of flags) {
    const v = bool(o[k], `settings.${k}`)
    if (v !== undefined) out[k] = v
  }
  const mode = oneOf(MODES_ALL)(o.mode, 'settings.mode')
  if (mode) out.mode = mode
  const cap = oneOf(CAPS)(o.cap, 'settings.cap')
  if (cap !== undefined) out.cap = cap
  const policy = oneOf(['main', 'ext'] as const)(o.policy, 'settings.policy')
  if (policy) out.policy = policy
  // syncFrom、includeEarlier 不读：同步到账号的许可不继承
  return out
}

const DONOR_RE = /^[0-9a-f-]{36}$/
function cleanCohort(raw: unknown, donor: string | null): StoredCohort | null {
  if (raw === undefined || raw === null) return null
  const o = obj(raw, 'cohort')
  if (o.v !== 1) bad('群体包的版本不对')
  const importedAt = req(ts)(o.importedAt, 'cohort.importedAt')
  let model: CohortModel
  try {
    model = validateCohort(JSON.parse(JSON.stringify(o.model ?? null)), donor)
  } catch (e) {
    return bad(e instanceof CohortError ? `群体包：${e.message}` : '群体包格式不对')
  }
  return { v: 1, importedAt, model }
}

const RESEARCH_ID = /^[A-Za-z0-9-]{1,64}$/
const STATES = ['waiting', 'active', 'closed', 'missed', 'cancelled'] as const
const KINDS = ['open', 'help', 'shown', 'candidate', 'gap', 'covered'] as const
const REASONS = ['late', 'hidden', 'no_assignment', 'exit', 'aborted', 'quota', 'restored'] as const
const moment = (v: unknown, where: string): StageEvent => {
  const o = obj(v, where)
  return { kind: req(oneOf(KINDS))(o.kind, `${where}.kind`), ms: req(int(0, 8.64e15))(o.ms, `${where}.ms`) }
}
const events = (v: unknown, where: string) => arr(v ?? [], where, 10_000).map((x, i) => moment(x, `${where}[${i}]`))

function cleanStage(raw: unknown, where: string, at: number | null, duration: number): { stage: Stage; cancelled: boolean } {
  const o = obj(raw, where)
  const stageAt = req(num(0, 8.64e15))(o.at, `${where}.at`)
  if (at !== null && stageAt !== at) bad(`${where} 的时间和协议对不上`)
  const state = req(oneOf(STATES))(o.state, `${where}.state`)
  const base: Stage = { at: stageAt, events: events(o.events, `${where}.events`), state }
  const seen = num(0, 8.64e15)(o.seen, `${where}.seen`)
  if (seen !== undefined) base.seen = seen
  const reason = oneOf(REASONS)(o.reason, `${where}.reason`)
  // 一份计划的两份副本都能接着做：只有做完的窗口带过去
  if (state === 'waiting' || state === 'active') return { stage: { ...base, state: 'cancelled', reason: 'restored' }, cancelled: true }
  if (reason) base.reason = reason
  if (state === 'closed') base.result = score(base, duration)
  return { stage: base, cancelled: false }
}

function cleanPair(raw: unknown, where: string): { pair: Pair; cancelled: boolean } {
  const o = obj(raw, where)
  const pid = req(str(64))(o.id, `${where}.id`)
  if (!RESEARCH_ID.test(pid)) bad(`${where}.id 格式不对`)
  if (o.protocol !== PAIR_PROTOCOL) bad(`${where} 的协议不对`)
  const demo = req(bool)(o.demo, `${where}.demo`)
  const duration = demo ? DEMO_DURATION : PAIR_DURATION
  if (o.duration !== duration) bad(`${where} 的时长和协议对不上`)
  const A = cleanStage(o.A, `${where}.A`, null, duration)
  const B = cleanStage(o.B, `${where}.B`, A.stage.at + (demo ? DEMO_GAP : PAIR_GAP), duration)
  const pair: Pair = {
    id: pid,
    index: req(int(0, 1e6))(o.index, `${where}.index`),
    protocol: PAIR_PROTOCOL,
    demo,
    reverse: o.reverse === true,
    duration,
    createdAt: num(0, 8.64e15)(o.createdAt, `${where}.createdAt`) ?? A.stage.at,
    A: A.stage,
    B: B.stage,
  }
  if (o.assignment != null) {
    const a = obj(o.assignment, `${where}.assignment`)
    const u = req(num(0, 1))(a.u, `${where}.assignment.u`)
    if (a.pSelf !== 0.5 || u >= 1 || a.action !== (u < 0.5 ? 'self' : 'direct')) bad(`${where} 的分配和随机数对不上`)
    pair.assignment = { pSelf: 0.5, u, action: a.action as 'self' | 'direct', assignedAt: req(num(0, 8.64e15))(a.assignedAt, `${where}.assignment.assignedAt`) }
  }
  return { pair, cancelled: A.cancelled || B.cancelled }
}

const share = num(0, 1)
function priorCell(v: unknown, where: string): PriorCell | null {
  if (v === null) return null
  const o = obj(v, where)
  const cell: PriorCell = {}
  for (const h of ['start', 'next', 'burden'] as const) {
    if (o[h] === undefined) continue
    const p = arr(o[h], `${where}.${h}`, 2)
    if (p.length !== 2) bad(`${where}.${h} 格式不对`)
    cell[h] = [req(share)(p[0], `${where}.${h}[0]`), req(int(0, 5000))(p[1], `${where}.${h}[1]`)]
  }
  return cell
}

function cleanPlan(v: unknown, where: string): TrialPlan | undefined {
  if (v === undefined || v === null) return undefined
  const o = obj(v, where)
  const c = obj(o.context, `${where}.context`)
  const plan: TrialPlan = {
    arm: req(int(0, ARMS.length - 1))(o.arm, `${where}.arm`),
    context: { period: req(str(24))(c.period, `${where}.context.period`), effort: req(str(24))(c.effort, `${where}.context.effort`) },
  }
  for (const k of ['policy', 'reason', 'version', 'prefix'] as const) {
    const s = str(40)(o[k], `${where}.${k}`)
    if (s !== undefined) plan[k] = s
  }
  if (o.pooled === true) plan.pooled = true
  if (o.held === 'policy') plan.held = 'policy'
  return plan
}

function cleanTrial(raw: unknown): { trial: Trial; halted: boolean; held: boolean } {
  const o = obj(raw, 'research.trial')
  if (o.schema !== TRIAL_SCHEMA) bad('十六天计划的协议版本不对')
  const tid = req(str(64))(o.id, 'research.trial.id')
  if (!RESEARCH_ID.test(tid)) bad('十六天计划的编号格式不对')
  const at = req(num(0, 8.64e15))(o.at, 'research.trial.at')
  const rotation = req(oneOf([0, 1, 2] as const))(o.rotation, 'research.trial.rotation')
  const cap = req(oneOf([4, 5] as const))(o.cap, 'research.trial.cap')
  let prior: Prior | null = null
  if (o.prior != null) {
    const list = arr(o.prior, 'research.trial.prior', ARMS.length)
    if (list.length !== ARMS.length) bad('十六天计划的群体快照格式不对')
    prior = list.map((c, i) => priorCell(c, `research.trial.prior[${i}]`))
  }
  const copy = createTrial(tid, at, rotation, cap, prior)
  const slots = arr(o.slots, 'research.trial.slots', 100)
  if (slots.length !== copy.slots.length) bad('十六天计划的轮数不对')
  let halted = false
  copy.slots = copy.slots.map((known, i): TrialSlot => {
    const where = `research.trial.slots[${i}]`
    const s = obj(slots[i], where)
    if (s.phase !== known.phase || s.day !== known.day || s.item !== known.item) bad(`${where} 和协议的安排对不上`)
    const state = req(oneOf(STATES))(s.state, `${where}.state`)
    const slot: TrialSlot = { ...known, state, events: events(s.events, `${where}.events`) }
    const sAt = num(0, 8.64e15)(s.at, `${where}.at`)
    if (sAt !== undefined) slot.at = sAt
    const seen = num(0, 8.64e15)(s.seen, `${where}.seen`)
    if (seen !== undefined) slot.seen = seen
    const plan = cleanPlan(s.plan, `${where}.plan`)
    if (plan) slot.plan = plan
    if (state === 'closed') return { ...slot, result: score(slot as Stage, TRIAL_DURATION) }
    if (state === 'waiting' || state === 'active') {
      halted = true
      return { ...slot, state: 'cancelled' }
    }
    return slot
  })
  if (o.assignment != null) {
    const a = obj(o.assignment, 'research.trial.assignment')
    const u = req(num(0, 1))(a.u, 'research.trial.assignment.u')
    if (a.p !== 0.5 || u >= 1 || a.group !== (u < 0.5 ? 'adaptive' : 'fixed')) bad('十六天计划的分组和随机数对不上')
    copy.assignment = { u, p: 0.5, group: a.group as 'adaptive' | 'fixed' }
  }
  const lock = obj(o.lock, 'research.trial.lock')
  copy.lock = { policy: req(str(40))(lock.policy, 'research.trial.lock.policy'), model: req(str(40))(lock.model, 'research.trial.lock.model') }
  // 登记时锁定的策略这个版本里没有：保留事件和已有结果，停止自动干预（K06 的回退）
  const held = !(copy.lock.policy in TRIAL_POLICIES)
  if (o.reduced === true) copy.reduced = true
  if (o.priorDropped === true) copy.priorDropped = true
  if (o.stopped === true || halted || held) copy.stopped = true
  if (halted) copy.restored = true
  return { trial: copy, halted, held }
}

function cleanResearch(raw: unknown): { data: ResearchData | null; cancelled: number; halted: boolean; held: boolean } {
  if (raw === undefined || raw === null) return { data: null, cancelled: 0, halted: false, held: false }
  const o = obj(raw, 'research')
  if (o.v !== 1) bad('研究记录的版本不对')
  let cancelled = 0
  const pairs = arr(o.pairs ?? [], 'research.pairs', 10_000).map((p, i) => {
    const r = cleanPair(p, `research.pairs[${i}]`)
    if (r.cancelled) cancelled++
    return r.pair
  })
  if (new Set(pairs.map((p) => p.id)).size !== pairs.length) bad('研究记录里有重复的配对编号')
  const t = o.trial == null ? null : cleanTrial(o.trial)
  const data: ResearchData = { v: 1, pairs, trial: t?.trial ?? null }
  if (o.pausedNew === true) data.pausedNew = true
  return { data, cancelled, halted: !!t?.halted, held: !!t?.held }
}

function cleanRemind(raw: unknown, state: AppState | null, now: number): { ledger: RemindLedger | null; settled: number } {
  let ledger: RemindLedger | null = null
  if (raw !== undefined && raw !== null) {
    const o = obj(raw, 'remind')
    if (o.v !== 1) bad('提醒记录的版本不对')
    const told: Record<string, number> = {}
    for (const [k, v] of Object.entries(obj(o.told ?? {}, 'remind.told'))) {
      safeKey(k, 'remind.told')
      if (k.length > 300) bad('提醒记录的键太长')
      told[k] = req(num(0, 8.64e15))(v, `remind.told.${k}`)
    }
    const booked: Record<string, BookNote> = {}
    for (const [k, v] of Object.entries(obj(o.booked ?? {}, 'remind.booked'))) {
      safeKey(k, 'remind.booked')
      req(id)(k, 'remind.booked 的键')
      const b = obj(v, `remind.booked.${k}`)
      booked[k] = {
        id: req(str(120))(b.id, `remind.booked.${k}.id`),
        at: req(ts)(b.at, `remind.booked.${k}.at`),
        tz: req(str(64))(b.tz, `remind.booked.${k}.tz`),
        offsetMin: req(int(-18 * 60, 18 * 60))(b.offsetMin, `remind.booked.${k}.offsetMin`),
        rev: req(int(0, 1e6))(b.rev, `remind.booked.${k}.rev`),
      }
    }
    ledger = { v: 1, told, booked, ...(o.off === true ? { off: true } : {}) }
  }
  // 恢复时已经到点的约定：在原来的设备上可能已经提醒过，这里记成提醒过（首页的“约好的时间到了”照常显示）
  let settled = 0
  if (state) {
    for (const t of state.tasks) {
      if (!t.planAt || t.status === 'done' || t.bucket === 'archived') continue
      const at = Date.parse(t.planAt)
      if (!Number.isFinite(at) || at > now) continue
      ledger ??= emptyLedger()
      const rev = revisionOf(t)
      if (rev in ledger.told) continue
      ledger.told[rev] = now
      settled++
    }
  }
  return { ledger, settled }
}

function cleanActivity(raw: unknown): Activity[] {
  if (raw === undefined || raw === null) return []
  const seen = new Set<string>()
  const out: Activity[] = []
  for (const [i, x] of arr(raw, 'activity', 5000).entries()) {
    const row = checkActivity(x, false)
    if (typeof row === 'string') bad(`行为记录第 ${i + 1} 条：${row}`)
    const r = row as Exclude<typeof row, string>
    if (seen.has(r.id)) continue
    seen.add(r.id)
    out.push({
      id: r.id,
      at: r.at,
      day: r.day,
      type: r.type as Activity['type'],
      ...(r.tz ? { tz: r.tz } : {}),
      ...(r.offsetMin !== null ? { offsetMin: r.offsetMin } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}),
      ...(r.stageId ? { stageId: r.stageId } : {}),
      ...(r.data ? { data: JSON.parse(r.data) as Record<string, unknown> } : {}),
      source: 'app',
    })
  }
  return out
}

/** 一个档案的数据：逐项校验、重建，并算出恢复时会改掉什么 */
export function cleanProfile(raw: unknown, now: number, offsetMin = -new Date(now).getTimezoneOffset()): { data: ProfileData; notes: RestoreNotes } {
  const o = obj(raw, 'data')
  const nowIso = new Date(now).toISOString()
  const s = o.state === null || o.state === undefined ? null : cleanState(o.state)
  const taskIds = s ? new Set(s.state.tasks.map((t) => t.id)) : null
  const coach = cleanCoach(o.coach, now, nowIso, offsetMin)
  const round = cleanRound(o.round, taskIds, nowIso)
  const donorRaw = o.donor === undefined || o.donor === null ? null : o.donor
  if (donorRaw !== null && !(typeof donorRaw === 'string' && DONOR_RE.test(donorRaw))) bad('档案码格式不对')
  const donor = donorRaw as string | null
  const research = cleanResearch(o.research)
  const remind = cleanRemind(o.remind, s?.state ?? null, now)
  // 找不到对应事项的陪跑轮次（只计数：轮次照常留在回顾里，不按标题去合并）
  const roundTasks = coach.events.filter((e) => e.type === 'round_start' && typeof e.data?.task === 'string').map((e) => e.data!.task as string)
  const orphanRounds = taskIds ? roundTasks.filter((t) => !taskIds.has(t)).length : 0
  return {
    data: {
      state: s?.state ?? null,
      coach: coach.events,
      round: round.round,
      settings: cleanSettings(o.settings),
      cohort: cleanCohort(o.cohort, donor),
      donor,
      research: research.data,
      remind: remind.ledger,
      activity: cleanActivity(o.activity),
    },
    notes: {
      interrupted: coach.interrupted,
      session: round.session,
      pairsCancelled: research.cancelled,
      trialHalted: research.halted,
      trialHeld: research.held,
      remindersSettled: remind.settled,
      orphans: (s?.orphans ?? 0) + round.orphans + orphanRounds,
    },
  }
}

export function countsOf(d: ProfileData, notes: RestoreNotes): Counts {
  const tasks = d.state?.tasks ?? []
  return {
    tasks: tasks.length,
    drafts: (d.state?.artifacts.filter((a) => a.status === 'draft').length ?? 0) + Object.keys(d.round.drafts).length,
    bookings: tasks.filter((t) => t.planAt && t.status !== 'done' && t.bucket !== 'archived').length,
    experiments: (d.research?.pairs.length ?? 0) + (d.research?.trial ? 1 : 0),
    rounds: d.coach.filter((e) => e.type === 'round_start').length,
    interrupted: notes.interrupted + notes.pairsCancelled + (notes.trialHalted ? 1 : 0),
    cohort: !!d.cohort,
  }
}

const FILE_ID = /^[A-Za-z0-9-]{8,64}$/
const SOURCE_ID = /^[\w-]{1,64}$/

/**
 * 读一份选中的备份文件：格式、版本、每条记录都对才返回，任何一处不对都抛出 BackupError（什么都没写）。
 * now：恢复的时刻（进行中的轮次在这个时刻补“中断”，到点的约定按这个时刻算）
 */
export function unpack(raw: string, now = Date.now()): Incoming {
  if (raw.length > MAX_CHARS) throw new BackupError(`文件太大，不像是 NextStep 的备份，${NOTHING}`)
  let file: unknown
  try {
    file = JSON.parse(raw)
  } catch {
    throw new BackupError(`这不是有效的备份文件（读不出 JSON），${NOTHING}`)
  }
  if (!isObj(file) || file.app !== BACKUP_APP || file.kind !== BACKUP_KIND) {
    const f = isObj(file) ? file : {}
    if (Array.isArray(f.pairs) || isObj(f.trial)) throw new BackupError(`这是研究导出，只有实验事件，不含任务和草稿，不能用来恢复。${NOTHING}`)
    if (f.schema === 'contribution.1' || f.schema === 'cohort.1' || f.schema === 'cohort.2')
      throw new BackupError(`这是群体参考文件，请到“群体参考”里导入，不能用来恢复档案。${NOTHING}`)
    throw new BackupError(`这不是 NextStep 的备份文件。${NOTHING}`)
  }
  if (typeof file.schema !== 'number' || !Number.isInteger(file.schema) || file.schema < 1) bad('备份格式的版本不对')
  if ((file.schema as number) > BACKUP_SCHEMA) newer()
  if (typeof file.stateVersion === 'number' && file.stateVersion > STATE_VERSION) newer()
  const fileId = typeof file.id === 'string' && FILE_ID.test(file.id) ? file.id : bad('备份编号不对')
  const exportedAt = req(ts)(file.exportedAt, 'exportedAt')
  const list = arr(file.profiles, 'profiles', MAX_PROFILES)
  if (!list.length) bad('里面没有档案')
  const profiles = list.map((p, i): IncomingProfile => {
    const o = obj(p, `profiles[${i}]`)
    const name = req(str(200))(o.name, `profiles[${i}].name`).trim()
    if (!name) bad(`profiles[${i}] 没有名字`)
    const src = obj(o.source, `profiles[${i}].source`)
    if (src.scope === 'demo') throw new BackupError(`这份备份来自演示账号，演示数据不能恢复成个人档案。${NOTHING}`)
    const scope = req(oneOf(['account', 'local'] as const))(src.scope, `profiles[${i}].source.scope`)
    const sid = typeof src.id === 'string' && SOURCE_ID.test(src.id) ? src.id : bad(`profiles[${i}].source.id 格式不对`)
    const { data, notes } = cleanProfile(o.data, now)
    return { name, source: { scope, id: sid }, data, notes, counts: countsOf(data, notes) }
  })
  return { id: fileId, exportedAt, profiles }
}

/** 档案里有没有东西（空的才能直接恢复到这里；其余默认恢复成新档案） */
export function isBlank(d: Pick<ProfileData, 'state' | 'coach' | 'round' | 'research' | 'cohort'>, blankState?: (s: AppState) => boolean) {
  const stateBlank = !d.state || (blankState ? blankState(d.state) : d.state.tasks.length === 0 && !d.state.direction.title.trim())
  return stateBlank && !d.coach.length && !d.round.queue.length && !Object.keys(d.round.drafts).length && !d.research?.pairs.length && !d.research?.trial && !d.cohort
}

/** 两份数据的摘要（数量和内容指纹）：写进去之后读回来比对，覆盖前后核对原档也用它 */
export function digest(d: ProfileData | null) {
  if (!d) return 'none'
  const text = JSON.stringify([d.state, d.coach.map((e) => e.id).sort(), d.round, d.settings, d.cohort, d.donor, d.research, d.remind, d.activity.map((a) => a.id)])
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0
  }
  return `${text.length}-${h1.toString(16)}${h2.toString(16)}`
}

export { BackupError }
export const __test = { cleanState, cleanCoach, cleanRound, cleanResearch, cleanRemind, cleanSettings, newer, day }
