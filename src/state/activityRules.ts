import type { AppState, Task } from '../data/types'
import type { ActivityInput } from '../lib/activity'
import { dayOf } from '../lib/dates'
import { taskById, type Action } from './reducer'

/*
 * 每个操作该记哪些行为记录（统计用，见 docs/data-fields.md）。
 *
 * 输入是操作前的状态、操作本身、操作后的状态，输出是要追加的记录（还没盖时间戳和 id，由 lib/activity.ts 的 stamp 补上）。
 * 纯函数：不读时钟以外的任何东西，方便测试。
 *
 * 两类规则：
 * - 通用的：比较前后两份状态。新出现的事 → task_created；分组变了 → task_moved；变成做完 → task_done；
 *   阶段变成当前 / 做完 → stage_started / stage_done；勾掉或取消某一步 → step_toggled。
 *   这样不管是哪个操作引起的（比如完成一件后自动推进阶段），都不会漏。
 * - 按操作的：卡住、精力、约时间、反馈这类只看状态比不出来，或者需要“为什么”的。
 *
 * 整份换掉的 load（撤销、换成数据库里的新版本、切演示场景）不是用户的一个操作，这里不记；撤销由调用方另记一条 undo。
 */

const minsBetween = (from?: string, to?: string) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 60_000) : undefined)

/** 事项的基本信息：标题会改、事项可能被删，记录里留一份当时的，统计时不用再回头查 */
const info = (t: Task) => ({ title: t.title, category: t.category, bucket: t.bucket })

/** 现在做到第几步 */
function stepPos(t: Task) {
  const steps = t.steps ?? []
  const done = new Set(t.stepsDone ?? [])
  const i = steps.findIndex((_, k) => !done.has(k))
  return { stepIndex: i >= 0 ? i : undefined, stepsTotal: steps.length, stepsDone: done.size }
}

const sameSteps = (a: Task, b: Task) => {
  const x = a.steps ?? []
  const y = b.steps ?? []
  return x.length === y.length && x.every((s, i) => s === y[i])
}

function createdVia(a: Action) {
  if (a.type === 'add_item') return a.via ?? 'inbox'
  if (a.type === 'add_task') return 'plan'
  return a.type
}

function movedVia(a: Action) {
  if (a.type === 'move') return 'manual'
  if (a.type === 'set_focus') return 'focus'
  return a.type
}

function doneRecord(t: Task, a: Action, extra: Record<string, unknown> = {}): ActivityInput {
  return {
    type: 'task_done',
    at: t.doneAt,
    taskId: t.id,
    stageId: t.stageId,
    data: {
      ...info(t),
      via: a.type === 'adopt' ? 'adopt' : 'complete',
      estimateMins: t.estimateMins,
      // 打开“计时”时累计的专注分钟数（界面上用来校准的那个数）；不管开没开计时的专注时长看 focus_end
      timerMins: t.actualMins,
      createdAt: t.createdAt,
      startedAt: t.startedAt,
      // 从记下到做完、从开始到做完，各隔了多少分钟
      leadMins: minsBetween(t.createdAt, t.doneAt),
      workMins: minsBetween(t.startedAt, t.doneAt),
      steps: t.steps?.length ?? 0,
      stepsDone: t.stepsDone?.length ?? 0,
      artifactId: t.artifactId,
      ...extra,
    },
  }
}

export function activitiesFor(prev: AppState, a: Action, next: AppState): ActivityInput[] {
  if (a.type === 'load') return []
  const out: ActivityInput[] = []
  const nowIso = new Date().toISOString()

  /* ---------- 通用：比较前后两份状态 ---------- */

  const before = new Map(prev.tasks.map((t) => [t.id, t]))
  for (const t of next.tasks) {
    const p = before.get(t.id)
    if (!p) {
      out.push({
        type: 'task_created',
        at: t.createdAt,
        taskId: t.id,
        stageId: t.stageId,
        // steps：加进来时拆了几步（0 是先存着、还没拆）
        data: { ...info(t), via: createdVia(a), estimateMins: t.estimateMins, due: t.due, steps: t.steps?.length ?? 0 },
      })
      continue
    }
    if (p.bucket !== t.bucket) {
      out.push({
        type: 'task_moved',
        at: t.bucketAt,
        taskId: t.id,
        data: { title: t.title, category: t.category, from: p.bucket, to: t.bucket, via: movedVia(a), ...(t.bucket === 'plan' ? { steps: t.steps?.length ?? 0 } : {}) },
      })
    }
    if (p.status !== 'done' && t.status === 'done') out.push(doneRecord(t, a))
    if (sameSteps(p, t)) {
      const was = new Set(p.stepsDone ?? [])
      const now = new Set(t.stepsDone ?? [])
      const total = t.steps?.length ?? 0
      for (let i = 0; i < total; i++) {
        if (was.has(i) === now.has(i)) continue
        out.push({ type: 'step_toggled', taskId: t.id, data: { index: i, done: now.has(i), doneCount: now.size, total, via: a.type } })
      }
    } else if (t.steps?.length) {
      // first：这件事第一次拆（之前存着没拆）。waitMins：从放进现在这个分组到拆，隔了多少分钟（先存后拆隔了多久）
      const first = !p.steps?.length
      out.push({
        type: 'steps_set',
        taskId: t.id,
        data: {
          title: t.title,
          count: t.steps.length,
          by: t.stepsBy,
          via: a.type,
          first,
          ...(first ? { waitMins: minsBetween(p.bucketAt ?? p.createdAt, nowIso) } : {}),
        },
      })
    }
  }

  const stagesBefore = new Map(prev.stages.map((x) => [x.id, x]))
  for (const st of next.stages) {
    const p = stagesBefore.get(st.id)
    if (st.status === 'current' && p?.status !== 'current') {
      out.push({ type: 'stage_started', at: st.startedAt, stageId: st.id, data: { title: st.title } })
    }
    if (st.status === 'done' && p?.status !== 'done') {
      const started = st.startedAt ?? p?.startedAt
      out.push({ type: 'stage_done', at: st.doneAt, stageId: st.id, data: { title: st.title, startedAt: started, stageMins: minsBetween(started, st.doneAt) } })
    }
  }

  /* ---------- 按操作 ---------- */

  const task = 'taskId' in a && typeof a.taskId === 'string' ? taskById(prev, a.taskId) : undefined

  switch (a.type) {
    case 'set_direction':
      out.push({ type: 'direction_set', data: { title: a.title, replan: false } })
      break

    case 'replan': {
      const moved = next.tasks.filter((t) => before.get(t.id)?.bucket === 'plan' && t.bucket === 'later').length
      // 拆的是之前存着的方向：记下存了多久才拆
      const saved = prev.savedDirection && !next.savedDirection ? prev.savedDirection : undefined
      out.push({
        type: 'direction_set',
        data: {
          title: a.title,
          kind: a.plan.kind,
          stages: a.plan.stages.length,
          movedToLater: moved,
          replan: !!prev.direction.title.trim(),
          ...(saved ? { fromSaved: true, savedAt: saved.savedAt, savedMins: minsBetween(saved.savedAt, nowIso) } : {}),
        },
      })
      break
    }

    case 'save_direction':
      if (next.savedDirection && next.savedDirection !== prev.savedDirection) {
        out.push({
          type: 'direction_saved',
          at: next.savedDirection.savedAt,
          data: {
            title: next.savedDirection.title,
            // 有没有正在走的路线（新账号第一次写方向就先存着：false）；换掉了之前存着的哪一个
            hasRoute: !!prev.direction.title.trim(),
            replaced: prev.savedDirection?.title,
          },
        })
      }
      break

    case 'drop_saved_direction':
      if (prev.savedDirection) {
        out.push({ type: 'direction_dropped', data: { title: prev.savedDirection.title, savedAt: prev.savedDirection.savedAt, savedMins: minsBetween(prev.savedDirection.savedAt, nowIso) } })
      }
      break

    case 'set_energy':
      if (prev.energy !== next.energy) out.push({ type: 'energy_set', data: { from: prev.energy, to: next.energy, via: a.via } })
      // 卡住时选“太累或没睡好”：不改这件事，只把精力调低；卡住本身也要记
      if (a.via === 'stuck' && a.taskId) {
        const t = taskById(prev, a.taskId)
        if (t) out.push({ type: 'stuck', taskId: t.id, stageId: t.stageId, data: { reason: 'tired', ...info(t), ...stepPos(t), energy: prev.energy } })
      }
      break

    case 'start_work':
      // 点开“卡住了”也算开始接触这件事，但只在第一次时记一条（之后每次点开不算一次开始，卡住本身另有 stuck）
      if (task && task.status !== 'done' && !(a.via === 'stuck' && task.startedAt)) {
        out.push({
          type: 'work_started',
          taskId: task.id,
          stageId: task.stageId,
          data: { via: a.via, first: !task.startedAt, ...info(task), estimateMins: task.estimateMins, planned: !!task.planAt, ...stepPos(task) },
        })
      }
      break

    case 'set_adjust':
      if (task && a.adjust) {
        out.push({ type: 'stuck', taskId: task.id, stageId: task.stageId, data: { reason: a.adjust.reason, ...info(task), ...stepPos(task), energy: prev.energy } })
      }
      break

    case 'confirm_small':
      if (task?.adjust?.reason === 'too_big') out.push({ type: 'unstuck', taskId: task.id, data: { how: 'small_step', stepIndex: task.adjust.stepIndex } })
      break

    case 'save_example':
      if (task) out.push({ type: 'unstuck', taskId: task.id, data: { how: 'example' } })
      break

    case 'draft_ready': {
      const art = next.artifacts.find((x) => x.id === a.artifactId)
      out.push({
        type: 'artifact_drafted',
        taskId: a.taskId,
        data: { artifactId: a.artifactId, reworking: prev.artifacts.some((x) => x.id === a.artifactId), kind: art?.kind, use: art?.use },
      })
      break
    }

    case 'adopt': {
      const was = prev.artifacts.find((x) => x.id === a.artifactId)
      if (was && was.status !== 'adopted') out.push({ type: 'artifact_adopted', taskId: was.taskId, data: { artifactId: was.id, title: was.title, use: was.use ?? 'result' } })
      break
    }

    case 'complete_task':
      // 维持安排里的周期事项：状态不变（下次还要做），只记“这次做了”
      if (task && task.bucket === 'maintain' && task.schedule) {
        out.push(doneRecord({ ...task, doneAt: nowIso }, a, { recurring: true, leadMins: undefined, workMins: undefined }))
      }
      break

    case 'set_focus':
      if (task && next.focusTaskId === a.taskId && prev.focusTaskId !== a.taskId) {
        out.push({ type: 'focus_set', taskId: a.taskId, data: { from: prev.focusTaskId, title: task.title, category: task.category } })
      }
      break

    case 'set_due': {
      const t = taskById(prev, a.id)
      const to = a.due || undefined
      if (t && t.due !== to) out.push({ type: 'due_set', taskId: a.id, data: { from: t.due, to } })
      break
    }

    case 'set_plan':
      if (!task) break
      if (a.at) {
        const rebook = !!task.planAt && Date.parse(task.planAt) > Date.now()
        out.push({ type: 'plan_set', taskId: task.id, data: { planAt: a.at, rebook, from: rebook ? task.planAt : undefined, leadMins: minsBetween(nowIso, a.at) } })
      } else if (task.planAt && a.reason === 'cancel') {
        out.push({ type: 'plan_cancelled', taskId: task.id, data: { planAt: task.planAt } })
      } else if (task.planAt && a.reason === 'start') {
        // lateMins：比约定晚了几分钟开始（负数是提前）
        out.push({ type: 'plan_started', taskId: task.id, data: { planAt: task.planAt, lateMins: minsBetween(task.planAt, nowIso) } })
      }
      break

    case 'undo_plan':
      out.push({ type: 'undo', taskId: a.taskId, data: { what: 'plan', restoredPlanAt: a.prevAt } })
      break

    case 'feedback':
      if (prev.justCompleted) out.push({ type: 'feedback', taskId: prev.justCompleted.taskId, data: { level: a.level } })
      break

    case 'add_outcome': {
      const o = next.outcomes.find((x) => !prev.outcomes.some((y) => y.id === x.id))
      if (o) out.push({ type: 'outcome_added', at: o.createdAt, data: { outcomeId: o.id, title: o.title, status: o.status } })
      break
    }

    case 'update_outcome': {
      const o = prev.outcomes.find((x) => x.id === a.id)
      if (o) {
        out.push({
          type: 'outcome_updated',
          data: { outcomeId: o.id, title: o.title, from: o.status, to: a.status, waitedMins: minsBetween(o.createdAt ?? o.at, nowIso) },
        })
      }
      break
    }

    case 'add_win': {
      const w = (next.wins ?? []).find((x) => x.id === a.id)
      if (w && !(prev.wins ?? []).some((x) => x.id === a.id)) {
        // late：补记的（记的是昨天做成的事）
        out.push({ type: 'win_added', at: w.createdAt, data: { winId: w.id, title: w.title, day: w.day, late: w.day !== dayOf(new Date(w.createdAt)) } })
      }
      break
    }

    case 'remove_win': {
      const w = (prev.wins ?? []).find((x) => x.id === a.id)
      if (w && !(next.wins ?? []).some((x) => x.id === a.id)) {
        out.push({ type: 'win_removed', data: { winId: w.id, title: w.title, day: w.day, keptMins: minsBetween(w.createdAt, nowIso) } })
      }
      break
    }

    case 'set_resume': {
      // 草稿改到一半离开：记一次“暂停”。同一个位置反复保存（切走、切回）只记第一次
      const r = a.resume
      const p = prev.resume
      if (r && !(p && p.artifactId === r.artifactId && p.where === r.where)) {
        out.push({ type: 'paused', taskId: r.taskId, data: { artifactId: r.artifactId, where: r.where } })
      }
      break
    }
  }
  return out
}
