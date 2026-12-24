/*
 * “做到了”页的测试（v0.6.0）：做完的事从哪几处凑出来、怎么排、怎么数件数，
 * 记一件计划外的事、删掉它，记下的行为记录，以及“像不像规划里的某件事”。
 *
 *   npm test
 *
 * 时间都写死（东八区），不跟着跑测试的时刻变：凌晨跑和白天跑结果一样。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

const { reducer, RECURRING_DONE } = await import('../src/state/reducer.ts')
const { activitiesFor } = await import('../src/state/activityRules.ts')
const { stamp } = await import('../src/lib/activity.ts')
const { buildScenario, emptyState, upgradeState, STATE_VERSION } = await import('../src/data/seed.ts')
const { doneItems, doneCounts, dayLabel, groupByDay, matchOpenTasks } = await import('../src/state/done.ts')
const { checkActivity } = await import('../server/activityCheck.ts')
const { dayOf } = await import('../src/lib/dates.ts')

type State = ReturnType<typeof buildScenario>
type Task = State['tasks'][number]

/** “现在”：2026-12-24（周四）上午 10 点 */
const NOW = new Date('2026-12-24T10:00:00+08:00')
const at = (local: string) => new Date(`${local}+08:00`).toISOString()

const task = (x: Partial<Task> & Pick<Task, 'id' | 'title'>): Task => ({ category: '其他', bucket: 'plan', order: 0, status: 'todo', createdAt: at('2026-12-01T09:00:00'), ...x })

/** 一份写死时间的状态：每种来源都有，外加几种不该出现的 */
function fixture(): State {
  const s = emptyState()
  s.stages = [
    { id: 's1', title: '澄清目标', outcome: '', status: 'done', startedAt: at('2026-12-15T09:00:00'), doneAt: at('2026-12-20T21:00:00') },
    { id: 's2', title: '准备材料', outcome: '', status: 'current', startedAt: at('2026-12-20T21:00:00') },
  ]
  s.tasks = [
    task({ id: 't-a', title: '改简历', stageId: 's2', status: 'done', doneAt: at('2026-12-24T09:30:00') }),
    // 凌晨 2 点做完：算前一天（12-23）
    task({ id: 't-b', title: '写自我介绍', stageId: 's2', status: 'done', doneAt: at('2026-12-24T02:00:00') }),
    task({ id: 't-c', title: '交电费', bucket: 'inbox', captured: true, status: 'done', doneAt: at('2026-12-18T20:00:00') }),
    // 很早以前做完、没有完成时间：不知道算哪天，不列
    task({ id: 't-old', title: '很早的事', status: 'done' }),
    task({ id: 't-open', title: '整理 GitHub 主页', stageId: 's2' }),
    task({ id: 'm-run', title: '晚饭后跑步', bucket: 'maintain', schedule: '每周三、六' }),
  ]
  s.events = [
    { id: 'e1', at: at('2026-12-23T19:00:00'), kind: 'progress', title: `跑步${RECURRING_DONE}`, taskId: 'm-run' },
    // 事项后来删掉了：用记录里的名字，去掉“（这次已做）”
    { id: 'e2', at: at('2026-12-22T19:00:00'), kind: 'progress', title: `游泳${RECURRING_DONE}`, taskId: 'm-gone' },
    // 普通的小步推进、做完的行动：不是“做到了”的来源（做完的事项本身已经算了）
    { id: 'e3', at: at('2026-12-23T10:00:00'), kind: 'progress', title: '完成一小步：打开文档', taskId: 't-open' },
    { id: 'e4', at: at('2026-12-24T09:30:00'), kind: 'action', title: '改简历', taskId: 't-a' },
  ]
  s.outcomes = [
    { id: 'o1', title: '投了星河科技', status: 'positive', result: '约了周五面试', at: at('2026-12-23T15:00:00'), createdAt: at('2026-12-19T10:00:00') },
    { id: 'o2', title: '投了蓝海', status: 'waiting', at: at('2026-12-22T10:00:00'), createdAt: at('2026-12-22T10:00:00') },
  ]
  s.wins = [
    { id: 'w1', title: '帮朋友看了简历', day: '2026-12-24', createdAt: at('2026-12-24T08:00:00') },
    // 今天早上补记的昨天的事
    { id: 'w2', title: '把衣服洗完了', day: '2026-12-23', createdAt: at('2026-12-24T08:10:00') },
  ]
  return s
}

describe('做完的事从哪几处来', () => {
  test('五种来源都在；没有完成时间的、等回复的、普通小步不列', () => {
    const items = doneItems(fixture())
    const keys = items.map((x) => x.key)
    assert.deepEqual(keys, [
      // 12-24：后做的在前
      't:t-a', // 09:30
      'w:w1', // 08:00
      // 12-23：补记的 w2 按它属于的那天排（记下的时间是 12-24 08:10，比这天别的都晚）
      'w:w2',
      't:t-b', // 12-24 02:00，凌晨 5 点前，算 12-23 的最后一件
      'e:e1', // 19:00
      'o:o1', // 15:00
      // 12-22
      'e:e2',
      // 12-20
      's:s1',
      // 12-18
      't:t-c',
    ])
    const by = Object.fromEntries(items.map((x) => [x.key, x]))
    assert.deepEqual([by['t:t-a'].kind, by['t:t-a'].from, by['t:t-a'].day, by['t:t-a'].taskId], ['task', '规划 · 准备材料', '2026-12-24', 't-a'])
    assert.equal(by['t:t-b'].day, '2026-12-23')
    assert.equal(by['t:t-c'].from, '随手记下的')
    assert.deepEqual([by['e:e1'].kind, by['e:e1'].title, by['e:e1'].from], ['recurring', '晚饭后跑步', '维持安排'])
    assert.equal(by['e:e2'].title, '游泳')
    assert.deepEqual([by['s:s1'].kind, by['s:s1'].title], ['stage', '澄清目标'])
    assert.deepEqual([by['o:o1'].kind, by['o:o1'].detail], ['good_news', '约了周五面试'])
    assert.deepEqual([by['w:w2'].kind, by['w:w2'].from, by['w:w2'].winId], ['win', '计划外', 'w2'])
  })

  test('件数只数自己做成的（事项、周期事项、计划外），阶段和好消息不算', () => {
    const c = doneCounts(doneItems(fixture()), NOW)
    // 今天：t-a、w1
    assert.equal(c.today, 2)
    // 最近 7 天（12-18 ~ 12-24）：t-a、w1、w2、e1、t-b、e2、t-c
    assert.equal(c.week, 7)
    assert.equal(c.total, 7)
    assert.equal(c.unplanned, 2)
    // 一周以后：12-18 那件不在最近 7 天里了
    assert.equal(doneCounts(doneItems(fixture()), new Date('2026-12-25T10:00:00+08:00')).week, 6)
  })

  test('凌晨 5 点前还算前一天：今天的数不会半夜清零', () => {
    const c = doneCounts(doneItems(fixture()), new Date('2026-12-25T03:00:00+08:00'))
    assert.equal(c.today, 2)
  })

  test('分组标题和按天分组', () => {
    assert.equal(dayLabel('2026-12-24', NOW), '今天')
    assert.equal(dayLabel('2026-12-23', NOW), '昨天')
    assert.equal(dayLabel('2026-12-20', NOW), '12月20日 周日')
    const groups = groupByDay(doneItems(fixture()))
    assert.deepEqual(
      groups.map((g) => [g.day, g.items.length]),
      [
        ['2026-12-24', 2],
        ['2026-12-23', 4],
        ['2026-12-22', 1],
        ['2026-12-20', 1],
        ['2026-12-18', 1],
      ],
    )
  })

  test('新账号：什么都没有', () => {
    const s = emptyState()
    assert.deepEqual(doneItems(s), [])
    assert.deepEqual(doneCounts([], NOW), { today: 0, week: 0, total: 0, unplanned: 0 })
  })

  test('演示数据里有做完的事项、走完的阶段、好消息和两件计划外的', () => {
    const items = doneItems(buildScenario('normal'))
    const kinds = new Set(items.map((x) => x.kind))
    assert.deepEqual([...kinds].sort(), ['good_news', 'stage', 'task', 'win'])
    assert.equal(items.filter((x) => x.kind === 'win').length, 2)
  })
})

describe('记一件计划外做成的事、删掉它', () => {
  test('记上：去掉首尾空格，带上属于哪天；记 win_added，补记的标 late', () => {
    const s = fixture()
    const today = dayOf()
    const a = reducer(s, { type: 'add_win', id: 'w-new', title: '  回了拖了一周的邮件 ', day: today })
    const w = a.wins.find((x) => x.id === 'w-new')!
    assert.deepEqual([w.title, w.day], ['回了拖了一周的邮件', today])
    assert.ok(Date.parse(w.createdAt) <= Date.now())
    const acts = activitiesFor(s, { type: 'add_win', id: 'w-new', title: '回了拖了一周的邮件', day: today }, a)
    assert.equal(acts.length, 1)
    assert.equal(acts[0].type, 'win_added')
    assert.deepEqual(acts[0].data, { winId: 'w-new', title: '回了拖了一周的邮件', day: today, late: false })
    // 服务器的检查能过
    const row = checkActivity(stamp(acts[0]), false)
    assert.notEqual(typeof row, 'string', String(row))

    const y = reducer(s, { type: 'add_win', id: 'w-y', title: '出门走了一圈', day: '2020-01-01' })
    const ya = activitiesFor(s, { type: 'add_win', id: 'w-y', title: '出门走了一圈', day: '2020-01-01' }, y)
    assert.equal(ya[0].data?.late, true)
  })

  test('空的、id 重复的不记', () => {
    const s = fixture()
    assert.equal(reducer(s, { type: 'add_win', id: 'w-x', title: '   ', day: '2026-12-24' }), s)
    assert.equal(reducer(s, { type: 'add_win', id: 'w1', title: '又一件', day: '2026-12-24' }), s)
  })

  test('删掉：只删那一条，记 win_removed；不存在的什么都不做', () => {
    const s = fixture()
    const r = reducer(s, { type: 'remove_win', id: 'w1' })
    assert.deepEqual(
      r.wins.map((x) => x.id),
      ['w2'],
    )
    const acts = activitiesFor(s, { type: 'remove_win', id: 'w1' }, r)
    assert.deepEqual(
      acts.map((x) => [x.type, x.data?.winId, x.data?.day]),
      [['win_removed', 'w1', '2026-12-24']],
    )
    assert.equal(reducer(s, { type: 'remove_win', id: 'w-none' }), s)
    assert.deepEqual(activitiesFor(s, { type: 'remove_win', id: 'w-none' }, s), [])
  })

  test('旧数据没有 wins 也能记', () => {
    const s = fixture()
    delete (s as Partial<State>).wins
    const a = reducer(s, { type: 'add_win', id: 'w-new', title: '洗了碗', day: '2026-12-24' })
    assert.deepEqual(
      a.wins.map((x) => x.id),
      ['w-new'],
    )
    assert.deepEqual(doneItems(s).filter((x) => x.kind === 'win'), [])
  })
})

describe('记的这句话像不像规划里还没做完的事', () => {
  const s = buildScenario('normal')
  const ids = (text: string) => matchOpenTasks(s, text).map((t) => t.id)

  test('有一半的“相邻两个字”出现在标题里就算像；完整包含也算', () => {
    assert.deepEqual(ids('补自行车胎'), ['i-bike'])
    assert.deepEqual(ids('交电费'), ['i-bill'])
    assert.deepEqual(ids('github 主页'), ['t-github'])
    // 维持安排里的周期事项也能对上（页面上是“记一次”）
    assert.deepEqual(ids('去超市补货'), ['m-grocery'])
  })

  test('做完的、休息规则、太短的、不像的：都不算', () => {
    assert.deepEqual(ids('浏览 10 个岗位描述'), []) // t-browse 已经做完
    assert.deepEqual(ids('散步'), []) // m-walk 是休息规则
    assert.deepEqual(ids('电'), [])
    assert.deepEqual(ids('给猫剪指甲'), [])
  })

  test('最多 3 件，最像的在前', () => {
    const many = emptyState()
    many.tasks = ['写周报', '写周报和月报', '周报发给老板', '把周报存档', '看周报模板'].map((title, i) => task({ id: `t${i}`, title, order: i }))
    const got = matchOpenTasks(many, '写周报')
    assert.equal(got.length, 3)
    assert.equal(got[0].id, 't0')
  })
})

describe('旧快照升级到 8', () => {
  test('7 → 8：补上空的 wins，别的不动', () => {
    const old = structuredClone(buildScenario('normal'))
    old.version = 7
    delete (old as Partial<State>).wins
    const up = upgradeState(old)
    assert.equal(up.version, STATE_VERSION)
    assert.equal(STATE_VERSION, 8)
    assert.deepEqual(up.wins, [])
    assert.deepEqual(up.tasks, old.tasks)
  })

  test('旧版本页面读回新数据又存的（版本 7、带着 wins）：wins 原样保留', () => {
    const old = structuredClone(buildScenario('normal'))
    old.version = 7
    const up = upgradeState(old)
    assert.deepEqual(
      up.wins.map((x) => x.id),
      ['w1', 'w2'],
    )
  })
})
