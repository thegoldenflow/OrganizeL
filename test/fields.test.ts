/*
 * 统计用字段和行为记录的测试（v0.4.0）。不连数据库，直接在 Node 里跑前端的纯函数：
 *
 *   npm test
 *
 * 覆盖：凌晨 5 点换天、预计分钟数怎么读、每个操作记下的字段和行为记录、旧快照升级、演示历史。
 * 服务器端（建表、迁移、接口）的测试在 server/activity.test.ts（npm run test:db）。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

// 按东八区算“属于哪一天”。要在用到 Date 之前设好，所以下面的模块都用动态 import
process.env.TZ = 'Asia/Shanghai'

const { dayOf, estimateMinutes, timeZone } = await import('../src/lib/dates.ts')
const { reducer, taskById } = await import('../src/state/reducer.ts')
const { activitiesFor } = await import('../src/state/activityRules.ts')
const { stamp } = await import('../src/lib/activity.ts')
const { buildScenario, upgradeState, STATE_VERSION } = await import('../src/data/seed.ts')
const { demoHistory } = await import('../src/data/demoHistory.ts')
const { checkActivity, MAX_ITEMS } = await import('../server/activityCheck.ts')

type State = ReturnType<typeof buildScenario>
type Action = Parameters<typeof reducer>[1]

/** 执行一个操作，同时拿到它产生的行为记录 */
function run(s: State, a: Action) {
  const next = reducer(s, a)
  return { next, acts: activitiesFor(s, a, next) }
}
const types = (acts: { type: string }[]) => acts.map((x) => x.type)
const one = <T extends { type: string }>(acts: T[], type: string) => {
  const found = acts.filter((x) => x.type === type)
  assert.equal(found.length, 1, `应该有 1 条 ${type}，实际是 ${JSON.stringify(types(acts))}`)
  return found[0]
}

describe('属于哪一天、时区、预计分钟数', () => {
  test('凌晨 5 点前算前一天', () => {
    assert.equal(dayOf(new Date('2026-12-21T04:59:00+08:00')), '2026-12-20')
    assert.equal(dayOf(new Date('2026-12-21T05:00:00+08:00')), '2026-12-21')
    assert.equal(dayOf(new Date('2026-12-21T23:59:00+08:00')), '2026-12-21')
    // UTC 下午 4 点是北京时间半夜 0 点：按 UTC 分天会错，按本地 + 5 点换天还是前一天
    assert.equal(dayOf(new Date('2026-12-20T16:30:00Z')), '2026-12-20')
  })

  test('时区取浏览器（这里是进程）的', () => {
    assert.equal(timeZone(), 'Asia/Shanghai')
  })

  test('只读确定的分钟数', () => {
    assert.equal(estimateMinutes('约 20 分钟'), 20)
    assert.equal(estimateMinutes('约 15 分钟（不含等待）'), 15)
    assert.equal(estimateMinutes('约 1 小时'), 60)
    assert.equal(estimateMinutes('约 1.5 小时'), 90)
    assert.equal(estimateMinutes('半小时'), 30)
    assert.equal(estimateMinutes('15–20 分钟'), 18)
    assert.equal(estimateMinutes('分 2–3 次完成'), undefined)
    assert.equal(estimateMinutes('先做前两步也行，约 10 分钟'), undefined)
    assert.equal(estimateMinutes(undefined), undefined)
  })
})

describe('行为记录：盖时间戳', () => {
  test('stamp 补上 id、时区、偏移、属于哪一天，去掉空字段', () => {
    const a = stamp({ type: 'stuck', at: '2026-12-20T20:30:00.000Z', taskId: 't1', data: { reason: 'too_big', stepIndex: undefined } })
    assert.match(a.id, /^v-/)
    assert.equal(a.tz, 'Asia/Shanghai')
    assert.equal(a.offsetMin, 480)
    // 北京时间 12-21 04:30，凌晨 5 点前，算 12-20
    assert.equal(a.day, '2026-12-20')
    assert.deepEqual(a.data, { reason: 'too_big' })
    assert.equal(a.source, 'app')
    assert.notEqual(stamp({ type: 'app_opened' }).id, stamp({ type: 'app_opened' }).id)
  })
})

describe('每个操作记下的字段和行为记录', () => {
  test('随手记下：createdAt = bucketAt，记 task_created；简洁视图里记下的标成 focus', () => {
    const s = buildScenario('normal')
    const { next, acts } = run(s, { type: 'add_item', id: 'i-new', text: '明天给房东打电话' })
    const t = taskById(next, 'i-new')!
    assert.ok(t.createdAt)
    assert.equal(t.bucketAt, t.createdAt)
    const c = one(acts, 'task_created')
    assert.equal(c.at, t.createdAt)
    assert.equal(c.data?.via, 'inbox')
    assert.equal(c.data?.due, t.due)

    const f = run(s, { type: 'add_item', id: 'i-f', text: '回小王消息', via: 'focus' })
    assert.equal(one(f.acts, 'task_created').data?.via, 'focus')
  })

  test('加入当前规划：更新 bucketAt，系统拆步骤时带上预计分钟数，记 task_moved 和 steps_set', () => {
    const s = buildScenario('normal')
    const { next, acts } = run(s, { type: 'move', id: 'i-ddia', bucket: 'plan' })
    const t = taskById(next, 'i-ddia')!
    assert.equal(t.bucket, 'plan')
    assert.ok(t.bucketAt && t.bucketAt > t.createdAt)
    assert.equal(t.estimateMins, estimateMinutes(t.estimate))
    assert.ok(typeof t.estimateMins === 'number')
    const m = one(acts, 'task_moved')
    assert.deepEqual([m.data?.from, m.data?.to, m.data?.via], ['inbox', 'plan', 'manual'])
    assert.equal(m.at, t.bucketAt)
    assert.equal(one(acts, 'steps_set').data?.by, 'ai')
  })

  test('开始做：只记第一次的 startedAt，每次开始都记 work_started', () => {
    const s = buildScenario('normal')
    const a = run(s, { type: 'start_work', taskId: 't-project', via: 'self' })
    const first = taskById(a.next, 't-project')!.startedAt
    assert.ok(first)
    const w = one(a.acts, 'work_started')
    assert.deepEqual([w.data?.via, w.data?.first, w.data?.estimateMins, w.data?.stepIndex], ['self', true, 20, 0])

    const b = run(a.next, { type: 'start_work', taskId: 't-project', via: 'focus' })
    assert.equal(taskById(b.next, 't-project')!.startedAt, first)
    assert.equal(one(b.acts, 'work_started').data?.first, false)

    // 点开“卡住了”：第一次接触这件事时算开始；已经开始过就不再记（卡住本身另记 stuck）
    assert.deepEqual(types(run(a.next, { type: 'start_work', taskId: 't-project', via: 'stuck' }).acts), [])
    const st = run(s, { type: 'start_work', taskId: 't-project', via: 'stuck' })
    assert.equal(one(st.acts, 'work_started').data?.first, true)
  })

  test('卡住：记原因和卡在第几步；“太累了”只调精力，也记一次卡住', () => {
    const s = buildScenario('normal')
    const st = run(s, { type: 'set_adjust', taskId: 't-project', adjust: { reason: 'distracted' } })
    const k = one(st.acts, 'stuck')
    assert.deepEqual([k.taskId, k.data?.reason, k.data?.stepIndex, k.data?.stepsTotal, k.data?.energy], ['t-project', 'distracted', 0, 3, 'normal'])

    const tired = run(s, { type: 'set_energy', energy: 'low', via: 'stuck', taskId: 't-project' })
    assert.equal(tired.next.energy, 'low')
    assert.ok(tired.next.energyAt)
    assert.deepEqual(types(tired.acts).sort(), ['energy_set', 'stuck'])
    assert.equal(one(tired.acts, 'stuck').data?.reason, 'tired')
    assert.deepEqual(one(tired.acts, 'energy_set').data, { from: 'normal', to: 'low', via: 'stuck' })

    // 已经是低精力，再选“太累了”：精力没变，切换时间不动，不记 energy_set，但卡住照记
    const again = run(tired.next, { type: 'set_energy', energy: 'low', via: 'stuck', taskId: 't-project' })
    assert.equal(again.next.energyAt, tired.next.energyAt)
    assert.deepEqual(types(again.acts), ['stuck'])
  })

  test('缩小一步、做完那一步：记 unstuck 和 step_toggled', () => {
    const s = buildScenario('normal')
    const adjust = { reason: 'too_big' as const, smallTitle: '先只做：打开简历', stepIndex: 0, checks: [] }
    const a = run(s, { type: 'set_adjust', taskId: 't-project', adjust })
    const b = run(a.next, { type: 'confirm_small', taskId: 't-project' })
    assert.equal(one(b.acts, 'unstuck').data?.how, 'small_step')
    const st = one(b.acts, 'step_toggled')
    assert.deepEqual([st.data?.index, st.data?.done, st.data?.doneCount, st.data?.total], [0, true, 1, 3])

    const c = run(b.next, { type: 'toggle_step', taskId: 't-project', index: 0 })
    assert.equal(one(c.acts, 'step_toggled').data?.done, false)
  })

  test('完成：记 doneAt，task_done 带预计、开始时间和间隔；阶段做完时记阶段的起止', () => {
    let s = buildScenario('normal')
    s = reducer(s, { type: 'start_work', taskId: 't-project', via: 'focus' })
    s = reducer(s, { type: 'add_actual', taskId: 't-project', mins: 27 })
    const a = run(s, { type: 'complete_task', taskId: 't-project' })
    const t = taskById(a.next, 't-project')!
    assert.equal(t.status, 'done')
    const d = one(a.acts, 'task_done')
    assert.equal(d.at, t.doneAt)
    assert.equal(d.stageId, 's2')
    assert.deepEqual([d.data?.estimateMins, d.data?.timerMins, d.data?.startedAt, d.data?.via], [20, 27, t.startedAt, 'complete'])
    assert.equal(d.data?.leadMins, Math.round((Date.parse(t.doneAt!) - Date.parse(t.createdAt)) / 60000))
    assert.equal(d.data?.workMins, 0)

    // 把 s2 剩下的两件也做完：s2 完成、s3 成为当前阶段
    let s2 = a.next
    s2 = reducer(s2, { type: 'complete_task', taskId: 't-skills' })
    const last = run(s2, { type: 'complete_task', taskId: 't-intro' })
    const stages = Object.fromEntries(last.next.stages.map((x) => [x.id, x]))
    assert.equal(stages.s2.status, 'done')
    assert.ok(stages.s2.doneAt)
    assert.equal(stages.s3.startedAt, stages.s2.doneAt)
    const sd = one(last.acts, 'stage_done')
    assert.equal(sd.stageId, 's2')
    assert.ok((sd.data?.stageMins as number) > 0)
    assert.equal(one(last.acts, 'stage_started').stageId, 's3')
  })

  test('反馈“有点吃力”：改给人看的预计文字，不改预计分钟数；记 feedback', () => {
    let s = buildScenario('normal')
    s = reducer(s, { type: 'complete_task', taskId: 't-project' })
    const next = s.focusTaskId!
    const before = taskById(s, next)!
    const a = run(s, { type: 'feedback', level: 'hard' })
    const after = taskById(a.next, next)!
    assert.notEqual(after.estimate, before.estimate)
    assert.equal(after.estimateMins, before.estimateMins)
    const f = one(a.acts, 'feedback')
    assert.deepEqual([f.taskId, f.data?.level], ['t-project', 'hard'])
  })

  test('维持安排里的周期事项：状态不变，记一条 recurring 的 task_done', () => {
    const s = buildScenario('normal')
    const a = run(s, { type: 'complete_task', taskId: 'm-walk' })
    assert.equal(taskById(a.next, 'm-walk')!.status, 'todo')
    const d = one(a.acts, 'task_done')
    assert.equal(d.data?.recurring, true)
    assert.equal(d.data?.bucket, 'maintain')
  })

  test('约时间、提前开始、取消、撤销', () => {
    const s = buildScenario('normal')
    const at = new Date(Date.now() + 3 * 3600_000).toISOString()
    const a = run(s, { type: 'set_plan', taskId: 't-project', at, eventId: 'e-plan' })
    const p = one(a.acts, 'plan_set')
    assert.deepEqual([p.data?.planAt, p.data?.rebook], [at, false])
    assert.ok(Math.abs((p.data?.leadMins as number) - 180) <= 1)

    const started = run(a.next, { type: 'set_plan', taskId: 't-project', reason: 'start' })
    assert.ok((one(started.acts, 'plan_started').data?.lateMins as number) <= -179)

    assert.equal(one(run(a.next, { type: 'set_plan', taskId: 't-project', reason: 'cancel' }).acts, 'plan_cancelled').data?.planAt, at)
    assert.equal(one(run(a.next, { type: 'undo_plan', taskId: 't-project', eventId: 'e-plan' }).acts, 'undo').data?.what, 'plan')
  })

  test('外部反馈：createdAt 记下就不变，at 跟着更新；收到回复时记等了多久', () => {
    const s = buildScenario('normal')
    const a = run(s, { type: 'add_outcome', title: '投了示例岗位 A', status: 'waiting' })
    const o = a.next.outcomes.at(-1)!
    assert.equal(o.createdAt, o.at)
    assert.equal(one(a.acts, 'outcome_added').at, o.createdAt)

    const b = run(s, { type: 'update_outcome', id: 'o2', status: 'positive', result: '有人回复了' })
    const o2 = b.next.outcomes.find((x) => x.id === 'o2')!
    assert.equal(o2.createdAt, s.outcomes.find((x) => x.id === 'o2')!.createdAt)
    assert.notEqual(o2.at, o2.createdAt)
    const u = one(b.acts, 'outcome_updated')
    assert.deepEqual([u.data?.from, u.data?.to], ['waiting', 'positive'])
    assert.ok((u.data?.waitedMins as number) > 60)
  })

  test('按新方向重新规划：新阶段和新事项带时间；没做完的放到稍后，记 task_moved', () => {
    const s = buildScenario('normal')
    const plan = {
      kind: 'learn' as const,
      category: '学习' as const,
      horizon: '未来 4 周',
      adjustCondition: '两周后看看进度',
      stages: [
        { title: '打基础', outcome: '看完前 3 章', tasks: [{ title: '看第 1 章', estimate: '约 40 分钟' }, { title: '做第 1 章的笔记', estimate: '分 2–3 次完成' }] },
        { title: '练习', outcome: '做完 10 道题', tasks: [{ title: '做 5 道题', estimate: '约 30 分钟' }] },
      ],
    }
    const a = run(s, { type: 'replan', title: '把数据系统的基础打牢', plan } as Action)
    const [first, second] = a.next.stages
    assert.ok(first.startedAt)
    assert.equal(second.startedAt, undefined)
    const fresh = a.next.tasks.filter((t) => t.stageId === first.id)
    assert.deepEqual(
      fresh.map((t) => t.estimateMins),
      [40, undefined],
    )
    assert.ok(fresh.every((t) => t.bucketAt === t.createdAt))
    const later = a.next.tasks.find((t) => t.id === 't-skills')!
    assert.equal(later.bucket, 'later')
    assert.ok(later.bucketAt)
    const moved = a.acts.filter((x) => x.type === 'task_moved')
    assert.ok(moved.length >= 3 && moved.every((x) => x.data?.via === 'replan' && x.data?.to === 'later'))
    assert.equal(one(a.acts, 'direction_set').data?.replan, true)
    assert.equal(a.acts.filter((x) => x.type === 'stage_started').length, 1)
    assert.equal(a.acts.filter((x) => x.type === 'task_created').length, 3)
  })

  test('草稿：生成、暂停（同一位置只记一次）、采用', () => {
    let s = buildScenario('normal')
    const draft = { title: '项目经历改写', kind: 'rewrite' as const, after: '……', note: '' }
    const a = run(s, { type: 'draft_ready', taskId: 't-project', artifactId: 'a-x', draft } as Action)
    assert.equal(one(a.acts, 'artifact_drafted').data?.reworking, false)
    s = a.next
    const resume = { taskId: 't-project', artifactId: 'a-x', at: new Date().toISOString(), where: '第 1 条', cursor: 3 }
    const p1 = run(s, { type: 'set_resume', resume })
    assert.equal(one(p1.acts, 'paused').data?.where, '第 1 条')
    assert.deepEqual(types(run(p1.next, { type: 'set_resume', resume: { ...resume, cursor: 5 } }).acts), [])
    const ad = run(p1.next, { type: 'adopt', artifactId: 'a-x' })
    assert.equal(one(ad.acts, 'artifact_adopted').data?.use, 'result')
    assert.equal(one(ad.acts, 'task_done').data?.via, 'adopt')
  })

  test('换整份状态（撤销、换成数据库里的新版本）不产生记录', () => {
    const s = buildScenario('normal')
    const done = reducer(s, { type: 'complete_task', taskId: 't-project' })
    assert.deepEqual(activitiesFor(done, { type: 'load', state: s }, s), [])
  })
})

describe('旧快照升级', () => {
  /** 一份 v0.3.1（STATE_VERSION 5）时存下的快照：没有任何新字段 */
  function v5(): State {
    const s = structuredClone(buildScenario('normal'))
    s.version = 5
    delete s.energyAt
    for (const t of s.tasks) {
      delete t.estimateMins
      delete t.startedAt
      delete t.bucketAt
    }
    for (const st of s.stages) {
      delete st.startedAt
      delete st.doneAt
    }
    for (const o of s.outcomes) delete o.createdAt
    const t = s.tasks.find((x) => x.id === 't-skills')!
    t.estimate = '先做前两步也行，约 10 分钟'
    return s
  }

  test('5 → 6：读得出的预计分钟数补上，其他时间不编造，原对象不改', () => {
    const old = v5()
    const frozen = JSON.stringify(old)
    const up = upgradeState(old)
    assert.equal(JSON.stringify(old), frozen)
    assert.equal(up.version, STATE_VERSION)
    const by = Object.fromEntries(up.tasks.map((t) => [t.id, t]))
    assert.equal(by['t-project'].estimateMins, 20)
    assert.equal(by['t-apply'].estimateMins, undefined) // 分 2–3 次完成
    assert.equal(by['t-skills'].estimateMins, undefined) // 反馈改过的“今天先做前两步”
    assert.ok(up.tasks.every((t) => t.startedAt === undefined && t.bucketAt === undefined))
    assert.ok(up.stages.every((x) => x.startedAt === undefined))
    // 升级后照常能用
    const after = reducer(up, { type: 'complete_task', taskId: 't-project' })
    assert.equal(taskById(after, 't-project')!.status, 'done')
  })

  test('已经是新格式的原样返回；更新的版本只改版本号', () => {
    const s = buildScenario('normal')
    assert.equal(upgradeState(s), s)
    const newer = upgradeState({ ...s, version: STATE_VERSION + 1 })
    assert.equal(newer.version, STATE_VERSION)
    assert.equal(newer.tasks, s.tasks)
  })
})

describe('演示账号的模拟历史', () => {
  const all = (['normal', 'low', 'resume'] as const).map((sc) => [sc, demoHistory(sc)] as const)

  test('每条都能通过服务器的检查，id 不重复，按时间排好，一次发得完', () => {
    for (const [sc, list] of all) {
      assert.ok(list.length <= MAX_ITEMS, `${sc}：${list.length} 条，超过一次能发的 ${MAX_ITEMS}`)
      assert.equal(new Set(list.map((a) => a.id)).size, list.length)
      for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].at <= list[i].at)
      for (const a of list) {
        const r = checkActivity(a, true)
        assert.ok(typeof r !== 'string', `${sc} ${a.type} ${a.at}：${r}`)
        assert.equal(r.source, 'demo')
        assert.ok(Date.parse(a.at) <= Date.now())
      }
    }
  })

  test('和演示数据对得上：t-browse、t-roles 的完成时间一样', () => {
    const s = buildScenario('normal')
    const list = demoHistory('normal')
    for (const id of ['t-browse', 't-roles']) {
      const done = list.find((a) => a.type === 'task_done' && a.taskId === id)!
      assert.equal(done.at, taskById(s, id)!.doneAt)
    }
    assert.ok(demoHistory('resume').some((a) => a.type === 'paused' && a.taskId === 't-project'))
  })

  test('放进去的规律在：3 周里大多数天有完成、求职总是低估、下午最容易卡住', () => {
    const list = demoHistory('normal')
    const days = new Set(list.filter((a) => a.type === 'task_done' && !a.data?.recurring).map((a) => a.day))
    assert.ok(days.size >= 12, `有完成的天数只有 ${days.size}`)

    const ratios = list
      .filter((a) => a.type === 'focus_end' && a.data?.endedBy === 'done')
      .map((a) => {
        const created = list.find((x) => x.type === 'task_created' && x.taskId === a.taskId)
        return { category: created?.data?.category, ratio: (a.data!.mins as number) / ((created?.data?.estimateMins as number) ?? NaN) }
      })
      .filter((x) => x.category === '求职' && Number.isFinite(x.ratio))
      .map((x) => x.ratio)
      .sort((a, b) => a - b)
    assert.ok(ratios.length >= 5)
    assert.ok(ratios[Math.floor(ratios.length / 2)] > 1.2, `求职实际 / 预估的中位数是 ${ratios[Math.floor(ratios.length / 2)]}`)

    const hour = (iso: string) => new Date(iso).getHours()
    const stuck = list.filter((a) => a.type === 'stuck')
    const starts = list.filter((a) => a.type === 'work_started')
    const rate = (lo: number, hi: number) =>
      stuck.filter((a) => hour(a.at) >= lo && hour(a.at) < hi).length / Math.max(1, starts.filter((a) => hour(a.at) >= lo && hour(a.at) < hi).length)
    assert.ok(rate(13, 18) > rate(8, 12), `下午卡住率 ${rate(13, 18)}，上午 ${rate(8, 12)}`)
    assert.ok(stuck.some((a) => a.data?.reason === 'tired'))
    assert.ok(list.some((a) => a.type === 'energy_set' && a.data?.to === 'low'))
    assert.ok(list.some((a) => a.type === 'plan_started'))
  })
})
