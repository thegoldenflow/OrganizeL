import type { Adjust, AppState, Artifact, Bucket, ChatMessage, Feedback, Outcome, ResumeInfo, Stage, Task, TimelineEvent } from '../data/types'
import { breakdownFor, organize, type draftFor, type OrganizeResult, type PlanTemplate } from '../lib/mockAI'
import { estimateMinutes, parseDue, restTimeFromText } from '../lib/dates'
import { firstStepOf, planAbsolute } from '../lib/plan'
import { uid } from '../lib/id'

/*
 * 数据怎么变：选择器 + reducer。纯函数，不碰浏览器（localStorage、DOM），所以能在 Node 里直接测（npm test）。
 * React 那一层（AppProvider、界面状态、存数据）在 store.tsx。
 */

export { uid }
const now = () => new Date().toISOString()

/** 分组名称：全应用只用这一套叫法 */
export const BUCKET_LABEL: Record<Bucket, string> = {
  inbox: '待整理',
  plan: '当前规划',
  maintain: '维持安排',
  later: '稍后考虑',
  archived: '已归档',
}

/** 维持安排里的周期事项做了一次：进展里记成“标题（这次已做）”，“做到了”页按这个认出来 */
export const RECURRING_DONE = '（这次已做）'

/** 把事项放进某个分组时的动作说法 */
export const MOVE_VERB: Record<Exclude<Bucket, 'inbox'>, string> = {
  plan: '加入当前规划',
  maintain: '放进维持安排',
  later: '放到稍后考虑',
  archived: '归档',
}

/* ---------------- 选择器 ---------------- */

export const currentStage = (s: AppState) => s.stages.find((x) => x.status === 'current') ?? s.stages[s.stages.length - 1]
export const taskById = (s: AppState, id?: string | null) => (id ? s.tasks.find((t) => t.id === id) : undefined)
export const artifactById = (s: AppState, id?: string | null) => (id ? s.artifacts.find((a) => a.id === id) : undefined)
export const focusTask = (s: AppState) => taskById(s, s.focusTaskId)
export const stageTasks = (s: AppState, stageId: string) =>
  s.tasks.filter((t) => t.bucket === 'plan' && t.stageId === stageId).sort((a, b) => a.order - b.order)

/** 待整理里还没处理的事（做完的不再出现） */
export const inboxItems = (s: AppState) => s.tasks.filter((t) => t.bucket === 'inbox' && t.status !== 'done')

/** 首页“有期限的事”：有期限、未完成、未归档，按期限排序 */
export const attentionItems = (s: AppState) =>
  s.tasks
    .filter((t) => t.due && t.status !== 'done' && t.bucket !== 'archived' && t.id !== s.focusTaskId)
    .sort((a, b) => (a.due! < b.due! ? -1 : 1))

export const nextTaskAfterFocus = (s: AppState) => {
  const f = focusTask(s)
  if (!f?.stageId) return undefined
  return stageTasks(s, f.stageId).find((t) => t.status !== 'done' && t.id !== f.id)
}

/** 用户自己定的休息边界（维持安排里带时间的休息规则） */
export const restRule = (s: AppState) => {
  for (const t of s.tasks) {
    if (t.bucket !== 'maintain' || !t.rest) continue
    const at = restTimeFromText(t.title) ?? t.restAfter
    if (at) return { task: t, at }
  }
  return undefined
}

/* ---------------- Reducer ---------------- */

export type Action =
  | { type: 'load'; state: AppState }
  | { type: 'set_direction'; title: string }
  /** 方向先存着，以后再拆成路线：现在的方向和路线都不动 */
  | { type: 'save_direction'; title: string }
  /** 存着的方向不要了 */
  | { type: 'drop_saved_direction' }
  /** via：从哪里调的（统计用）；卡住时选“太累了”会带上 taskId */
  | { type: 'set_energy'; energy: AppState['energy']; via?: 'menu' | 'assistant' | 'stuck'; taskId?: string }
  | { type: 'draft_ready'; taskId: string; artifactId: string; draft: ReturnType<typeof draftFor> }
  | { type: 'update_artifact'; id: string; after: string }
  /**
   * 采用草稿。replaceSteps：拆解建议要替换本人改过的步骤时，本人已经确认过（F04：步骤建议不能覆盖没确认的手改）
   */
  | { type: 'adopt'; artifactId: string; replaceSteps?: boolean }
  | { type: 'complete_task'; taskId: string; note?: string }
  | { type: 'set_adjust'; taskId: string; adjust?: Adjust }
  | { type: 'update_check'; taskId: string; checkId: string; value: string }
  | { type: 'confirm_small'; taskId: string }
  | { type: 'save_example'; taskId: string; text: string }
  | { type: 'toggle_step'; taskId: string; index: number }
  | { type: 'log_progress'; taskId?: string; title: string; detail?: string }
  /** 简洁视图里实际专注的分钟数（只在打开计时时记），累加到任务上，用来校准预计时间 */
  | { type: 'add_actual'; taskId: string; mins: number }
  /** via: 'focus' 是在简洁视图里走神时随手记下的；quick 是首页“直接开始一件事”建的；round 是本轮面板里记下的念头或缺的材料（v2 整合 P2） */
  | { type: 'add_item'; id: string; text: string; via?: 'focus' | 'quick' | 'round' }
  /** 开始做某件事（AI 先帮我做、我来做、简洁视图、卡住了）：第一次开始时记下 startedAt */
  | { type: 'start_work'; taskId: string; via: WorkVia }
  /** 在规划页某个阶段里直接加一件（不经过待整理）。先存着不拆，用到时或点“拆解”时再拆 */
  | { type: 'add_task'; id: string; title: string; stageId: string }
  /** 点“拆解”：还没拆的事，由系统拆成几步（标成“AI 拆的”，可以改） */
  | { type: 'break_down'; taskId: string }
  | { type: 'rename_task'; id: string; title: string }
  | { type: 'set_due'; id: string; due?: string }
  | { type: 'organizing'; ids: string[] }
  | { type: 'organized'; results: Record<string, OrganizeResult> }
  | { type: 'move'; id: string; bucket: Bucket }
  | { type: 'apply_all' }
  | { type: 'unarchive'; id: string }
  | { type: 'restore'; task: Task; focusTaskId: string | null }
  | { type: 'set_focus'; taskId: string }
  | { type: 'reorder'; taskId: string; dir: -1 | 1 }
  | { type: 'add_outcome'; title: string; status: Outcome['status']; result?: string }
  | { type: 'update_outcome'; id: string; status: Outcome['status']; result?: string }
  | { type: 'chat'; messages: ChatMessage[] }
  | { type: 'set_resume'; resume: ResumeInfo | null }
  | { type: 'dismiss_completed' }
  | { type: 'dismiss_resume' }
  | { type: 'feedback'; level: Feedback }
  /** 约个时间：带 at 是约定（或改约）；不带 at 是取消（cancel：撤回这个约定，删掉记录；start：提前开始做了） */
  | { type: 'set_plan'; taskId: string; at?: string; eventId?: string; reason?: 'cancel' | 'start' }
  /** 记下：这个约定已经生成过日历文件 */
  | { type: 'plan_cal'; taskId: string }
  /** 用户改步骤（改名、删、加、调顺序），或者确认了 AI 重新拆的步骤 */
  | { type: 'set_steps'; taskId: string; steps: { text: string; done: boolean }[]; by: 'ai' | 'user' }
  /** 换了近期方向，按系统拟的新路线重新规划阶段。fromSaved：拆的是之前存着的方向（拆完它就不再“存着”） */
  | { type: 'replan'; title: string; plan: PlanTemplate; fromSaved?: boolean }
  /** 撤销刚才的约定：恢复原来的时间，并删掉那条记录 */
  | { type: 'undo_plan'; taskId: string; prevAt?: string; eventId: string }
  /** 记下一件计划外做成的事（“做到了”页）。day：属于哪一天（今天，或补记昨天的） */
  | { type: 'add_win'; id: string; title: string; day: string }
  /** 删掉一件记错的计划外的事 */
  | { type: 'remove_win'; id: string }

/** 从哪里开始做的 */
/** round：P2 的本轮面板（五种起步方式、五分钟观察） */
export type WorkVia = 'ai' | 'self' | 'focus' | 'stuck' | 'round'

function ev(kind: TimelineEvent['kind'], title: string, extra: Partial<TimelineEvent> = {}): TimelineEvent {
  return { id: uid('e'), at: now(), kind, title, ...extra }
}

function patchTask(s: AppState, id: string, patch: Partial<Task> | ((t: Task) => Partial<Task>)): AppState {
  return {
    ...s,
    tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t)),
  }
}

/** 完成当前行动后，找到下一个行动；本阶段做完则推进到下一阶段 */
function advanceFocus(s: AppState): AppState {
  const stage = currentStage(s)
  const pending = stageTasks(s, stage.id).filter((t) => t.status !== 'done')
  if (pending.length) return { ...s, focusTaskId: pending[0].id }

  const idx = s.stages.findIndex((x) => x.id === stage.id)
  const next = s.stages[idx + 1]
  if (!next) return { ...s, focusTaskId: null }
  const at = now()
  const stages = s.stages.map((x) =>
    x.id === stage.id ? { ...x, status: 'done' as const, doneAt: at } : x.id === next.id ? { ...x, status: 'current' as const, startedAt: at } : x,
  )
  const first = stageTasks({ ...s, stages }, next.id).find((t) => t.status !== 'done')
  return {
    ...s,
    stages,
    focusTaskId: first?.id ?? null,
    events: [...s.events, ev('adjust', `阶段推进：${stage.title} → ${next.title}`, { detail: `阶段成果已完成：${stage.outcome}` })],
  }
}

function finishTask(s: AppState, taskId: string, artifactId?: string): AppState {
  const task = taskById(s, taskId)
  if (!task) return s
  let out = patchTask(s, taskId, { status: 'done', doneAt: now(), adjust: undefined, planAt: undefined, planEventId: undefined, planCal: undefined })
  out.events = [...out.events, ev('action', task.title, { taskId, artifactId })]
  out.resume = out.resume?.taskId === taskId ? null : out.resume
  if (s.focusTaskId === taskId) {
    out = advanceFocus(out)
    out.justCompleted = { taskId, artifactId }
  }
  return out
}

/** 系统拆的步骤：标成“AI 拆的”，用户随时可以改；完成标准和投入时间没有的话一并补上 */
function aiStepsPatch(t: Task): Partial<Task> {
  const b = breakdownFor(t)
  const estimate = t.estimate ?? b.estimate
  return {
    steps: b.steps,
    stepsDone: [],
    stepsBy: 'ai',
    estimate,
    estimateMins: t.estimateMins ?? estimateMinutes(estimate),
    criteria: t.criteria ?? b.criteria,
  }
}

/** 加入当前规划时的提示：没有步骤的事先存着不拆（提示里说出来，用户知道去哪儿拆） */
export const planAddNote = (t: Task) => (t.steps?.length ? '' : '，先存着没拆，要拆时在规划页点“拆解”')

/** 规划里还没拆成步骤的事：没做完、没有步骤。用到时（成了当前行动）会自动拆 */
/** 采用拆解建议会不会覆盖本人改过的步骤（F04）：有本人定过的步骤、而且和建议不一样 */
export const needsReplaceConfirm = (t: Task, steps: string[]) =>
  t.stepsBy === 'user' && !!t.steps?.length && (t.steps.length !== steps.length || t.steps.some((x, i) => x !== steps[i]))

export const needsBreakdown = (t: Task) => t.bucket === 'plan' && t.status !== 'done' && !t.steps?.length

/** 拆一个之前存着的方向时，replan 要不要清掉它：明说是从存着的拆的，或者就是同一句话 */
const clearsSaved = (s: AppState, a: { title: string; fromSaved?: boolean }) =>
  !!s.savedDirection && (!!a.fromSaved || s.savedDirection.title.trim() === a.title.trim())

/** 把“1. xxx”“· xxx”这类一行一步的文字读成步骤 */
export function parseSteps(text: string) {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*(?:\d+\s*[.、)）]|[（(]\d+[)）]|[·•\-*])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 8)
}

/** 用到时再拆：哪件事成了“当前行动”却还没有步骤，就先由系统拆好 */
export function withFocusSteps(s: AppState): AppState {
  const f = focusTask(s)
  if (!f || f.status === 'done' || f.steps?.length) return s
  return patchTask(s, f.id, aiStepsPatch(f))
}

export function reducer(s: AppState, a: Action): AppState {
  return withFocusSteps(baseReducer(s, a))
}

function baseReducer(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'load':
      return a.state

    case 'set_direction':
      return {
        ...s,
        direction: { ...s.direction, title: a.title },
        events: [...s.events, ev('adjust', `近期方向更新为“${a.title}”`)],
      }

    case 'save_direction': {
      const title = a.title.trim()
      // 和现在的方向一样、和已经存着的一样：没什么要存的
      if (!title || title === s.direction.title.trim() || title === s.savedDirection?.title) return s
      return {
        ...s,
        savedDirection: { title, savedAt: now() },
        events: [...s.events, ev('adjust', `存下一个方向：${title}`, { detail: '还没拆成路线，想好了再拆' })],
      }
    }

    case 'drop_saved_direction':
      return s.savedDirection ? { ...s, savedDirection: undefined } : s

    case 'set_energy':
      // 精力没变（比如已经是偏低，又选了“太累了”）就不改切换时间
      return a.energy === s.energy ? s : { ...s, energy: a.energy, energyAt: now() }

    case 'draft_ready': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      const existing = artifactById(s, task.artifactId)
      if (existing) {
        const artifacts = s.artifacts.map((x) =>
          x.id === existing.id ? { ...x, ...a.draft, status: 'draft' as const, updatedAt: now() } : x,
        )
        return { ...patchTask(s, a.taskId, { status: 'draft' }), artifacts, resume: s.resume?.taskId === a.taskId ? null : s.resume }
      }
      const art: Artifact = { id: a.artifactId, taskId: a.taskId, status: 'draft', createdAt: now(), updatedAt: now(), ...a.draft }
      const out = patchTask(s, a.taskId, { status: 'draft', artifactId: art.id, adjust: undefined })
      return {
        ...out,
        artifacts: [...s.artifacts, art],
        events: [...s.events, ev('artifact', art.title, { detail: '草稿已准备', artifactId: art.id, taskId: a.taskId })],
      }
    }

    case 'update_artifact':
      return { ...s, artifacts: s.artifacts.map((x) => (x.id === a.id ? { ...x, after: a.after, updatedAt: now() } : x)) }

    case 'adopt': {
      const art = artifactById(s, a.artifactId)
      // 已经采用过的不再重复记（比如连点了两下）
      if (!art || art.status === 'adopted') return s
      const task = taskById(s, art.taskId)
      const artifacts = s.artifacts.map((x) => (x.id === art.id ? { ...x, status: 'adopted' as const, updatedAt: now() } : x))
      // 以前存下来的“拆解”草稿没有 use 字段，按标题认出来
      const use = art.use ?? (art.title.startsWith('拆解：') ? 'steps' : 'result')
      if (use === 'steps' && task) {
        // 采用拆解 = 把这几步写进这件事；事情本身还没做，不算完成
        const steps = parseSteps(art.after)
        if (!steps.length) return s
        // 整合 P5（F04）：本人改过的步骤，没确认就不替换（界面上先问一句）
        if (needsReplaceConfirm(task, steps) && !a.replaceSteps) return s
        const out = patchTask({ ...s, artifacts }, task.id, { steps, stepsDone: [], stepsBy: 'user', status: task.status === 'draft' ? 'todo' : task.status })
        return {
          ...out,
          events: [...out.events, ev('adjust', `把“${task.title}”拆成了 ${steps.length} 步`, { taskId: task.id, artifactId: art.id, detail: `第一步：${steps[0]}` })],
        }
      }
      if (use === 'step' && task) {
        // 写好消息只是其中一步：勾掉“写消息”那一步，发出去之后才算完成
        const idx = (task.steps ?? []).findIndex((x) => /写|起草|草稿/.test(x))
        const done = new Set(task.stepsDone ?? [])
        if (idx >= 0) done.add(idx)
        const out = patchTask({ ...s, artifacts }, task.id, {
          stepsDone: [...done].sort((x, y) => x - y),
          status: task.status === 'draft' ? 'todo' : task.status,
        })
        return {
          ...out,
          events: [...out.events, ev('progress', `${task.title}：消息写好了`, { taskId: task.id, artifactId: art.id, detail: '还需要你自己发出去' })],
        }
      }
      const out: AppState = {
        ...s,
        artifacts,
        events: [...s.events, ev('artifact', art.title, { detail: '已采用', artifactId: art.id, taskId: art.taskId })],
      }
      // 行动已由用户自己完成时，只记录成果被采用
      if (taskById(s, art.taskId)?.status === 'done') return out
      return finishTask(out, art.taskId, art.id)
    }

    case 'complete_task': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      // 维持安排里的周期事项：只记一次，不标记结束
      if (task.bucket === 'maintain' && task.schedule) {
        return { ...s, events: [...s.events, ev('progress', `${task.title}${RECURRING_DONE}`, { taskId: task.id })] }
      }
      let out = s
      let artifactId: string | undefined
      if (a.note?.trim()) {
        const art: Artifact = {
          id: uid('a'),
          taskId: task.id,
          title: `${task.title}（你写的版本）`,
          kind: 'text',
          after: a.note.trim(),
          note: '由你本人完成并保存。',
          status: 'adopted',
          createdAt: now(),
          updatedAt: now(),
        }
        artifactId = art.id
        out = {
          ...out,
          artifacts: [...out.artifacts, art],
          events: [...out.events, ev('artifact', art.title, { detail: '已保存', artifactId: art.id, taskId: task.id })],
        }
        out = patchTask(out, task.id, { artifactId: art.id })
      }
      return finishTask(out, task.id, artifactId)
    }

    case 'set_adjust': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      // 卡住了也是“现在在做”：之前约的时间作废
      const out = patchTask(s, a.taskId, a.adjust ? { adjust: a.adjust, planAt: undefined, planEventId: undefined, planCal: undefined } : { adjust: undefined })
      if (!a.adjust || a.adjust.reason === 'distracted') return out
      const adj = a.adjust
      const title =
        adj.reason === 'too_big'
          ? `当前行动缩小为：${adj.smallTitle}`
          : adj.reason === 'unknown'
            ? `为“${task.title}”给出第一段示例`
            : adj.reason === 'missing'
              ? `缺少材料，先做不依赖它的部分：${adj.step}`
              : `换个说法，先开始 ${adj.minutes} 分钟：${adj.step}`
      const detail =
        adj.reason === 'too_big'
          ? '原因：这一步太大'
          : adj.reason === 'unknown'
            ? '原因：不知道怎么做'
            : adj.reason === 'missing'
              ? '原因：缺少材料'
              : adj.reason === 'afraid'
                ? '原因：担心做不好'
                : '原因：无聊、回报太晚'
      return { ...out, events: [...out.events, ev('adjust', title, { taskId: task.id, detail })] }
    }

    case 'update_check':
      return patchTask(s, a.taskId, (t) =>
        t.adjust?.reason === 'too_big'
          ? { adjust: { ...t.adjust, checks: t.adjust.checks.map((c) => (c.id === a.checkId ? { ...c, value: a.value } : c)) } }
          : {},
      )

    case 'confirm_small': {
      const task = taskById(s, a.taskId)
      if (!task || task.adjust?.reason !== 'too_big') return s
      const adj = task.adjust
      const label = task.aiKind === 'project' ? '已确认项目基本信息' : `已完成：${adj.smallTitle.replace(/^先(只做：)?/, '')}`
      // 缩小后的这一步就是原来的某一步：直接把那一步勾掉（进度条和“下一步”跟着走），不再另加一个标签
      const out = patchTask(s, a.taskId, (t) =>
        adj.stepIndex !== undefined
          ? { adjust: undefined, stepsDone: [...new Set([...(t.stepsDone ?? []), adj.stepIndex])].sort((x, y) => x - y) }
          : { adjust: undefined, progress: [...(t.progress ?? []), label] },
      )
      return {
        ...out,
        events: [
          ...out.events,
          ev('progress', `完成一小步：${adj.smallTitle.replace(/^先/, '')}`, {
            taskId: task.id,
            detail: adj.checks.map((c) => `${c.label}：${c.value}`).join(' · '),
          }),
        ],
      }
    }

    case 'save_example': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      const label = task.aiKind === 'project' ? '第 1 条已写好' : '开头已写好'
      const out = patchTask(s, a.taskId, (t) => ({ adjust: undefined, note: a.text, progress: [...(t.progress ?? []), label] }))
      return {
        ...out,
        events: [...out.events, ev('progress', `${task.title}：${label}`, { taskId: task.id, detail: a.text.slice(0, 60) })],
      }
    }

    case 'toggle_step':
      return patchTask(s, a.taskId, (t) => {
        const done = new Set(t.stepsDone ?? [])
        if (done.has(a.index)) done.delete(a.index)
        else done.add(a.index)
        return { stepsDone: [...done].sort() }
      })

    case 'log_progress':
      return { ...s, events: [...s.events, ev('progress', a.title, { taskId: a.taskId, detail: a.detail })] }

    case 'add_actual':
      return a.mins >= 1 ? patchTask(s, a.taskId, (t) => ({ actualMins: (t.actualMins ?? 0) + Math.round(a.mins) })) : s

    case 'add_item': {
      // 编号是前端一次性生成的：双击、重试再派发一次也只建一件（B01）
      if (s.tasks.some((t) => t.id === a.id)) return s
      const at = now()
      const task: Task = {
        id: a.id,
        title: a.text.trim(),
        category: '其他',
        bucket: 'inbox',
        order: 0,
        status: 'todo',
        due: parseDue(a.text),
        captured: true,
        createdAt: at,
        bucketAt: at,
      }
      return { ...s, tasks: [...s.tasks, task] }
    }

    case 'add_task': {
      const stage = s.stages.find((x) => x.id === a.stageId)
      const title = a.title.trim()
      if (!stage || !title || stage.status === 'done') return s
      const siblings = stageTasks(s, stage.id)
      const at = now()
      // 先存着、不拆：要拆时点“拆解”；成了当前行动会自动拆（见 withFocusSteps）
      const task: Task = {
        id: a.id,
        title,
        // 同一阶段的事一般是同一类（求职路线里都是求职）；阶段还空着，就按标题猜
        category: siblings[0]?.category ?? organize(title).category,
        bucket: 'plan',
        stageId: stage.id,
        order: Math.max(0, ...siblings.map((t) => t.order)) + 1,
        status: 'todo',
        due: parseDue(title),
        createdAt: at,
        bucketAt: at,
      }
      return {
        ...s,
        tasks: [...s.tasks, task],
        // 首页正空着（行动都做完了），加在当前阶段的这件就是下一件
        focusTaskId: s.focusTaskId ?? (stage.status === 'current' ? task.id : null),
        events: [...s.events, ev('adjust', `在“${stage.title}”加了一件：${title}`, { taskId: task.id })],
      }
    }

    case 'break_down': {
      const t = taskById(s, a.taskId)
      // 已经有步骤的不重拆（要重拆在“改步骤”里点“AI 重新拆”）；做完的不拆
      if (!t || t.status === 'done' || t.steps?.length) return s
      const out = patchTask(s, t.id, aiStepsPatch(t))
      const steps = taskById(out, t.id)!.steps!
      return {
        ...out,
        events: [...out.events, ev('adjust', `把“${t.title}”拆成了 ${steps.length} 步`, { taskId: t.id, detail: `第一步：${steps[0]}` })],
      }
    }

    case 'rename_task':
      return a.title.trim()
        ? patchTask(s, a.id, (t) => ({ title: a.title.trim(), restAfter: t.restAfter ? restTimeFromText(a.title) : t.restAfter }))
        : s

    case 'set_due':
      return patchTask(s, a.id, { due: a.due || undefined })

    case 'organizing':
      return { ...s, tasks: s.tasks.map((t) => (a.ids.includes(t.id) ? { ...t, organizing: true } : t)) }

    case 'organized':
      return {
        ...s,
        tasks: s.tasks.map((t) => {
          const r = a.results[t.id]
          if (!r) return t
          return { ...t, organizing: false, category: r.category, due: r.due ?? t.due, suggestion: { bucket: r.bucket, reason: r.reason } }
        }),
      }

    case 'move':
      return moveTask(s, a.id, a.bucket, true)

    case 'apply_all': {
      const pending = s.tasks.filter((t) => t.bucket === 'inbox' && t.suggestion && t.status !== 'done')
      if (!pending.length) return s
      let out = s
      const count: Partial<Record<Bucket, number>> = {}
      for (const t of pending) {
        out = moveTask(out, t.id, t.suggestion!.bucket, false)
        count[t.suggestion!.bucket] = (count[t.suggestion!.bucket] ?? 0) + 1
      }
      const parts = (['plan', 'maintain', 'later', 'archived'] as const)
        .filter((b) => count[b])
        .map((b) => `${count[b]} 件${MOVE_VERB[b]}`)
      return { ...out, events: [...out.events, ev('adjust', `整理了 ${pending.length} 件待整理事项`, { detail: parts.join('，') })] }
    }

    case 'unarchive': {
      const t = taskById(s, a.id)
      if (!t) return s
      return patchTask(s, a.id, { bucket: t.prevBucket && t.prevBucket !== 'archived' ? t.prevBucket : 'inbox', bucketAt: now() })
    }

    case 'restore':
      return { ...s, tasks: s.tasks.map((t) => (t.id === a.task.id ? a.task : t)), focusTaskId: a.focusTaskId }

    case 'set_focus': {
      let out = s
      const t = taskById(s, a.taskId)
      if (!t || t.status === 'done') return s
      if (t.bucket !== 'plan') {
        // 主线以外的事（生活、学习等）可以临时设为当前行动，但不塞进求职的阶段里
        out =
          t.category === '求职'
            ? moveTask(out, t.id, 'plan', false)
            : patchTask(out, t.id, { bucket: 'plan', prevBucket: t.bucket, bucketAt: now(), stageId: undefined, suggestion: undefined, organizing: false })
      }
      // 整合 P5（E01）：约定按任务各自保留。换当前行动只是换首页上放哪一件，不取消任何一件事的约定；
      // 原版这里会取消原来那件和新设的这件的约定（P0 基线测试记下过）。改约、明确取消、真正开始或完成才处理那一件的约定
      return {
        ...out,
        focusTaskId: t.id,
        justCompleted: null,
        events: [...out.events, ev('adjust', `把“${t.title}”设为当前行动`, { taskId: t.id })],
      }
    }

    case 'reorder': {
      const t = taskById(s, a.taskId)
      if (!t?.stageId) return s
      const list = stageTasks(s, t.stageId).filter((x) => x.status !== 'done')
      const i = list.findIndex((x) => x.id === t.id)
      const j = i + a.dir
      if (j < 0 || j >= list.length) return s
      const other = list[j]
      let out = patchTask(s, t.id, { order: other.order })
      out = patchTask(out, other.id, { order: t.order })
      const f = focusTask(out)
      // 当前行动已经约好了时间，就不因为调顺序把它换掉
      const booked = !!f?.planAt && new Date(f.planAt).getTime() > Date.now()
      if (f && !booked && f.stageId === t.stageId && f.status === 'todo') {
        const first = stageTasks(out, t.stageId).find((x) => x.status !== 'done')
        if (first && first.id !== f.id) out = { ...out, focusTaskId: first.id }
      }
      return {
        ...out,
        events: [...out.events, ev('adjust', `调整顺序：“${t.title}”${a.dir < 0 ? '提前' : '推后'}`, { taskId: t.id })],
      }
    }

    case 'add_outcome': {
      const at = now()
      const o: Outcome = { id: uid('o'), title: a.title, status: a.status, result: a.result, at, createdAt: at }
      return {
        ...s,
        outcomes: [...s.outcomes, o],
        events: [...s.events, ev('outcome', a.title, { outcomeId: o.id, detail: a.result ?? (a.status === 'waiting' ? '等待回复' : undefined) })],
      }
    }

    case 'update_outcome': {
      const o = s.outcomes.find((x) => x.id === a.id)
      if (!o) return s
      return {
        ...s,
        outcomes: s.outcomes.map((x) => (x.id === a.id ? { ...x, status: a.status, result: a.result, at: now() } : x)),
        events: [...s.events, ev('outcome', `${o.title}：收到回复`, { outcomeId: o.id, detail: a.result })],
      }
    }

    case 'add_win': {
      const title = a.title.trim()
      const wins = s.wins ?? []
      if (!title || wins.some((w) => w.id === a.id)) return s
      return { ...s, wins: [...wins, { id: a.id, title, day: a.day, createdAt: now() }] }
    }

    case 'remove_win': {
      const wins = s.wins ?? []
      return wins.some((w) => w.id === a.id) ? { ...s, wins: wins.filter((w) => w.id !== a.id) } : s
    }

    case 'chat':
      return { ...s, messages: [...s.messages, ...a.messages] }

    case 'set_resume':
      return { ...s, resume: a.resume }

    case 'dismiss_completed':
      return { ...s, justCompleted: null }

    case 'dismiss_resume':
      return { ...s, resume: null }

    case 'feedback': {
      if (!s.justCompleted) return s
      const out: AppState = { ...s, justCompleted: { ...s.justCompleted, feedback: a.level } }
      if (a.level !== 'hard') return out
      const f = focusTask(s)
      if (!f) return out
      // 不删步骤（完成标准依赖它们），只把“今天先做到哪”说清楚
      const patched = patchTask(out, f.id, { estimate: '先做前两步也行，约 10 分钟' })
      return {
        ...patched,
        events: [...patched.events, ev('adjust', `根据反馈，“${f.title}”今天先做前两步`, { taskId: f.id, detail: '上一件感觉有点吃力' })],
      }
    }

    case 'set_plan': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      if (!a.at) {
        const out = patchTask(s, a.taskId, { planAt: undefined, planEventId: undefined, planCal: undefined })
        const eid = task.planEventId
        if (!eid || !a.reason) return out
        // 撤回约定：那条记录也删掉。没到点就开始了：保留记录，补一句“提前开始了”；到点后开始的，记录本身就对
        if (a.reason === 'cancel') return { ...out, events: out.events.filter((e) => e.id !== eid) }
        const early = !!task.planAt && new Date(task.planAt).getTime() > Date.now()
        if (!early) return out
        return {
          ...out,
          events: out.events.map((e) => (e.id === eid ? { ...e, detail: `${e.detail ? `${e.detail} · ` : ''}后来提前开始了` } : e)),
        }
      }
      const rebook = !!task.planAt && new Date(task.planAt).getTime() > Date.now()
      const when = planAbsolute(new Date(a.at))
      const id = a.eventId ?? uid('e')
      const where = s.resume?.taskId === task.id ? s.resume.where : undefined
      const out = patchTask(s, a.taskId, { planAt: a.at, planEventId: id })
      return {
        ...out,
        events: [
          ...out.events,
          ev('adjust', rebook ? `改约到 ${when} 做“${task.title}”` : `约好 ${when} 做“${task.title}”`, {
            id,
            taskId: task.id,
            detail: `到时候先做：${firstStepOf(task, where)}`,
          }),
        ],
      }
    }

    case 'set_steps': {
      const task = taskById(s, a.taskId)
      if (!task) return s
      const list = a.steps.map((x) => ({ ...x, text: x.text.trim() })).filter((x) => x.text).slice(0, 8)
      if (!list.length) return s
      const out = patchTask(s, a.taskId, {
        steps: list.map((x) => x.text),
        stepsDone: list.flatMap((x, i) => (x.done ? [i] : [])),
        stepsBy: a.by,
      })
      return {
        ...out,
        events: [...out.events, ev('adjust', `调整了“${task.title}”的步骤`, { taskId: task.id, detail: `现在是 ${list.length} 步，第一步：${list[0].text}` })],
      }
    }

    case 'replan': {
      // 新路线：第一阶段是当前阶段。行动先只有标题，哪件成了当前行动再拆步骤（用到时再拆）
      const at = now()
      const stages: Stage[] = a.plan.stages.map((st, i) =>
        i === 0
          ? { id: uid('s'), title: st.title, outcome: st.outcome, status: 'current', startedAt: at }
          : { id: uid('s'), title: st.title, outcome: st.outcome, status: 'upcoming' },
      )
      const pending = new Set(s.tasks.filter((t) => t.bucket === 'plan' && t.status !== 'done').map((t) => t.id))
      const tasks = s.tasks.map((t): Task => {
        // 原来没做完的放到“稍后考虑”，随时能拿回来
        if (pending.has(t.id))
          return { ...t, bucket: 'later', prevBucket: 'plan', bucketAt: at, stageId: undefined, planAt: undefined, planEventId: undefined, planCal: undefined }
        // 做完的记录都留着，只是不再挂在新路线的阶段下
        if (t.bucket === 'plan' && t.stageId) return { ...t, stageId: undefined }
        return t
      })
      const fresh: Task[] = a.plan.stages.flatMap((st, i) =>
        st.tasks.map((x, j) => ({
          id: uid('t'),
          title: x.title,
          category: a.plan.category,
          bucket: 'plan' as const,
          stageId: stages[i].id,
          order: j + 1,
          status: 'todo' as const,
          why: x.why,
          estimate: x.estimate,
          estimateMins: estimateMinutes(x.estimate),
          criteria: x.criteria,
          aiKind: x.aiKind,
          createdAt: at,
          bucketAt: at,
        })),
      )
      return {
        ...s,
        direction: { title: a.title, horizon: a.plan.horizon },
        savedDirection: clearsSaved(s, a) ? undefined : s.savedDirection,
        adjustCondition: a.plan.adjustCondition,
        planKind: a.plan.kind,
        stages,
        tasks: [...tasks, ...fresh],
        focusTaskId: fresh[0]?.id ?? null,
        resume: null,
        justCompleted: null,
        events: [
          ...s.events,
          // 新账号第一次写方向时，进展里记“定下近期方向”，而不是“重新规划”
          ev('adjust', s.direction.title.trim() ? `按新方向重新规划：${a.title}` : `定下近期方向：${a.title}`, {
            detail: `${stages.length} 个阶段${pending.size ? `；原来没做完的 ${pending.size} 件放到了稍后考虑` : ''}`,
          }),
        ],
      }
    }

    case 'start_work': {
      const t = taskById(s, a.taskId)
      // 第一次开始才记；做完的事不再改
      if (!t || t.startedAt || t.status === 'done') return s
      return patchTask(s, a.taskId, { startedAt: now() })
    }

    case 'plan_cal':
      return patchTask(s, a.taskId, (t) => ({ planCal: t.planAt }))

    case 'undo_plan': {
      // 恢复原来的时间；原来那条约定的记录还在，找回它的 id
      const prevEvent = a.prevAt ? [...s.events].reverse().find((e) => e.taskId === a.taskId && e.id !== a.eventId && /^(约好|改约到) /.test(e.title)) : undefined
      return {
        ...patchTask(s, a.taskId, { planAt: a.prevAt, planEventId: prevEvent?.id }),
        events: s.events.filter((e) => e.id !== a.eventId),
      }
    }
  }
}

function moveTask(s: AppState, id: string, bucket: Bucket, log: boolean): AppState {
  const t = taskById(s, id)
  if (!t || t.bucket === bucket) return s
  const stage = currentStage(s)
  const patch: Partial<Task> = { bucket, prevBucket: t.bucket, bucketAt: now(), suggestion: undefined, organizing: false }
  // 放到稍后、维持安排或归档，就不再是要去做的事，约好的时间一并取消
  if (bucket !== 'plan') Object.assign(patch, { planAt: undefined, planEventId: undefined, planCal: undefined })
  if (bucket === 'plan') {
    patch.stageId = stage.id
    patch.order = Math.max(0, ...stageTasks(s, stage.id).map((x) => x.order)) + 1
    // 新事加入规划：先存着不拆，要拆时点“拆解”；成了当前行动会自动拆
  } else {
    patch.stageId = t.bucket === 'plan' ? undefined : t.stageId
  }
  let out = patchTask(s, id, patch)
  if (s.focusTaskId === id && bucket !== 'plan') out = advanceFocus(out)
  if (log && !(t.bucket === 'inbox' && bucket !== 'plan')) {
    const verb = bucket === 'inbox' ? '移回待整理' : MOVE_VERB[bucket]
    out = { ...out, events: [...out.events, ev('adjust', `把“${t.title}”${verb}`, { taskId: id })] }
  }
  return out
}
