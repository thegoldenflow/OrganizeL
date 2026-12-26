/*
 * 整合 P3：结果与回顾（不连数据库）。
 *
 *   npm test
 *
 * 编号对应 docs/integration/acceptance-133.md 的 G02–G09、J01–J09；重点项 G04、G06、G07、G09、J01 的 EDGE、BACKOUT 都在这里。
 * 轮次事件用固定的毫秒时间手写，边界值（299.999 秒、300 秒、20 秒、整七天）才能测准。全部是虚构数据。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

const { projectRounds, eligibility } = await import('../src/coach/rounds.ts')
const { outcomes, outcomeOf, familyStats, overall, finalStarted, naturalDay, weekBoard, WINDOW_MS, LEAD_MS, NEXT_MS } = await import('../src/coach/labels.ts')
const { newTracker, trackInput } = await import('../src/coach/evidence.ts')
const { planBegin } = await import('../src/coach/actions.ts')
const { reducer } = await import('../src/state/reducer.ts')
const { emptyState } = await import('../src/data/seed.ts')
const { doneItems, doneCounts, COUNTED, matchOpenTasks } = await import('../src/state/done.ts')
const { dayOf } = await import('../src/lib/dates.ts')
const { checkCoachEvent } = await import('../server/coachCheck.ts')

type CoachEvent = import('../src/coach/types.ts').CoachEvent
type State = ReturnType<typeof emptyState>
type Task = State['tasks'][number]

const T0 = Date.parse('2026-12-21T02:00:00.000Z') // 北京时间周一 10:00
const ACC = { scope: 'account' as const }

/** 手写一条陪跑事件：t 是绝对毫秒 */
function ev(round: string, seq: number, type: CoachEvent['type'], t: number, data?: CoachEvent['data'], extra: Partial<CoachEvent> = {}): CoachEvent {
  return { id: `${round}:${type}:${seq}`, round, seq, type, at: new Date(t).toISOString(), offsetMin: 480, page: 'pA', mono: t - T0, source: 'app', ...(data ? { data } : {}), ...extra }
}

interface Spec {
  id: string
  at: number
  family?: string
  task?: string
  mode?: string
  /** 动手（有效编辑）在开始后第几毫秒 */
  edit?: number
  report?: number
  help?: number
  hint?: number
  planned?: number
  pause?: number
  away?: { at: number; ms: number }
  /** 结束在开始后第几毫秒；status 默认 ended */
  end?: number
  status?: string
  parent?: string
  burden?: string
  extra?: CoachEvent[]
}

/** 按描述造一轮的事件 */
function round(s: Spec): CoachEvent[] {
  const r = s.id
  const out: CoachEvent[] = [
    ev(r, 0, 'round_start', s.at, {
      task: s.task ?? `t-${r}`,
      entry: 'round',
      planning: '其他',
      family: s.family ?? 'writing',
      catSource: 'rule',
      catVersion: 'family.1',
      sync: false,
      mode: s.mode ?? 'quiet',
      ...(s.parent ? { parent: s.parent, resume: true } : {}),
    }),
  ]
  let seq = 1
  const add = (type: CoachEvent['type'], off: number, data?: CoachEvent['data']) => out.push(ev(r, seq++, type, s.at + off, data))
  const steps: [number, () => void][] = []
  if (s.planned !== undefined) steps.push([0, () => add('hint_planned', 0, { kind: 'direct', ms: s.planned })])
  if (s.hint !== undefined) steps.push([s.hint, () => add('hint_shown', s.hint!, { kind: 'direct' })])
  if (s.help !== undefined) steps.push([s.help, () => add('help_request', s.help!, { via: 'round' })])
  if (s.pause !== undefined) steps.push([s.pause, () => add('pause', s.pause!)])
  if (s.away) steps.push([s.away.at, () => add('away', s.away!.at, { ms: s.away!.ms })])
  if (s.edit !== undefined) steps.push([s.edit, () => add('edit', s.edit!, { target: 'pad', input: 'typed' })])
  if (s.report !== undefined) steps.push([s.report, () => add('self_report', s.report!, { via: 'button' })])
  steps.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f())
  if (s.end !== undefined) add('round_end', s.end, { status: s.status ?? 'ended', why: 'end', ...(s.burden ? { burden: s.burden } : {}) })
  return [...out, ...(s.extra ?? [])]
}

const rounds = (...lists: CoachEvent[][]) => projectRounds(lists.flat()).rounds
const one = (s: Spec) => outcomeOf(rounds(round(s))[0], ACC)

/** 回顾里的更正事件 */
const fix = (r: string, n: number, t: number, answer: string, corrects?: string) => ev(r, 2_000_000, 'outcome_fix', t, { answer }, { id: `${r}:fix${n}`, ...(corrects ? { corrects } : {}) })
const undo = (r: string, n: number, t: number, target: string) => ev(r, 2_000_000, 'fix_undo', t, undefined, { id: `${r}:undo${n}`, corrects: target })
const learn = (r: string, n: number, t: number, use: boolean) => ev(r, 2_000_000, 'learn_set', t, { use }, { id: `${r}:learn${n}` })

/* ======================================================================== */

describe('G02 文字动笔判定', () => {
  test('连续敲够 4 个、至少 3 种字才算；粘贴、替换会清掉累计；程序填入的草稿是基准，不算本人敲的', () => {
    const t = newTracker('')
    assert.equal(trackInput(t, 'typed', '写'), false)
    assert.equal(trackInput(t, 'typed', '写周报'), false)
    assert.equal(trackInput(t, 'typed', '写周报吧'), true)
    // 粘贴之后要重新敲够
    const p = newTracker('')
    trackInput(p, 'typed', '写周')
    trackInput(p, 'paste', '写周一份模板内容')
    assert.equal(trackInput(p, 'typed', '写周一份模板内容啊'), false)
    assert.equal(trackInput(p, 'other', '写周一份模板'), false)
    // AI 草稿填进来当基准：只敲两个字不够
    const ai = newTracker('AI 写好的一整段草稿内容')
    assert.equal(trackInput(ai, 'typed', 'AI 写好的一整段草稿内容改改'), false)
    // 按住一个键不放（同一个字）不算
    const same = newTracker('')
    assert.equal(trackInput(same, 'typed', '啊啊啊啊啊'), false)
  })
})

describe('G03 线下行动手动确认', () => {
  test('自报留着来源（按钮），系统不声称核验过；结束后才说“是”的另记成没有时刻的确认', () => {
    const r = rounds(round({ id: 'a', at: T0, report: 30_000, end: 60_000 }))[0]
    assert.equal(r.evidence.started, 'yes')
    assert.equal(r.evidence.startSource, 'self_report')
    const y = rounds(round({ id: 'b', at: T0, end: 60_000, extra: [fix('b', 1, T0 + 61_000, 'yes')] }))[0]
    assert.equal(y.evidence.started, 'unknown') // 原记录不改
    assert.equal(y.answer, 'yes')
    assert.equal(finalStarted(y), true)
  })
})

describe('G04 前五分钟结果纠正', () => {
  test('EDGE：299.999 秒、300 秒在窗内，300.001 秒在窗外', () => {
    assert.equal(one({ id: 'a', at: T0, edit: 299_999, end: 400_000 }).any, 1)
    assert.equal(one({ id: 'b', at: T0, edit: WINDOW_MS, end: 400_000 }).any, 1)
    assert.equal(one({ id: 'c', at: T0, edit: 300_001, end: 400_000 }).any, 0)
  })

  test('EDGE：检测到动手后改成不确定：原证据还在，训练分母减一；短时间离开、没证据的不算失败', () => {
    const base = round({ id: 'a', at: T0, edit: 60_000, end: 120_000 })
    const before = familyStats(outcomes(rounds(base), ACC))[0]
    assert.deepEqual(before.start, { yes: 1, n: 1 })
    const after = rounds(base, [fix('a', 1, T0 + 200_000, 'unsure')])
    assert.equal(after[0].evidence.started, 'yes')
    const o = outcomes(after, ACC)[0]
    assert.equal(o.labeled, false)
    assert.equal(o.noLabel, 'unsure')
    assert.equal(familyStats(outcomes(after, ACC))[0].start.n, 0)
    // 提示负担也只算有标签的轮次（和 V2 一样）
    const rated = rounds(round({ id: 'r', at: T0, edit: 60_000, end: 120_000, burden: 'many' }), [fix('r', 1, T0 + 200_000, 'unsure')])
    assert.equal(familyStats(outcomes(rated, ACC))[0].burden.n, 0)
    // 十秒就走了、没求助、没提示、没动手：没有证据，不是失败
    assert.equal(one({ id: 's', at: T0, end: 10_000 }).noLabel, 'no_evidence')
    // 明确说“没有”，但很快离开、也没提示过：照 V2 的规则，同样没有证据
    assert.equal(outcomes(rounds(round({ id: 'n', at: T0, end: 10_000 }), [fix('n', 1, T0 + 11_000, 'no')]), ACC)[0].noLabel, 'short')
  })

  test('明确说“没有”只影响这个五分钟：窗内的检测作废，窗外的动手照算启动', () => {
    const inWin = rounds(round({ id: 'a', at: T0, edit: 120_000, end: 400_000 }), [fix('a', 1, T0 + 401_000, 'no')])[0]
    assert.equal(outcomeOf(inWin, ACC).any, 0)
    assert.equal(finalStarted(inWin), false)
    const late = rounds(round({ id: 'b', at: T0, edit: 420_000, end: 500_000 }), [fix('b', 1, T0 + 501_000, 'no')])[0]
    assert.equal(outcomeOf(late, ACC).any, 0)
    assert.equal(finalStarted(late), true)
  })

  test('BACKOUT：撤销更正回到上一个有效版本；同一组更正重放两次结果一样', () => {
    const base = round({ id: 'a', at: T0, edit: 60_000, end: 120_000 })
    const f1 = fix('a', 1, T0 + 130_000, 'no')
    const f2 = fix('a', 2, T0 + 140_000, 'unsure', 'a:fix1')
    let r = rounds(base, [f1, f2])[0]
    assert.equal(r.answer, 'unsure')
    assert.equal(r.fixes[1].corrects, 'a:fix1')
    r = rounds(base, [f1, f2, undo('a', 1, T0 + 150_000, 'a:fix2')])[0]
    assert.equal(r.answer, 'no')
    r = rounds(base, [f1, f2, undo('a', 1, T0 + 150_000, 'a:fix2'), undo('a', 2, T0 + 160_000, 'a:fix1')])[0]
    assert.equal(r.answer, null)
    assert.equal(outcomeOf(r, ACC).any, 1)
    // 重放：顺序打乱、重复写入，结果完全一样
    const events = [...base, f1, f2, undo('a', 1, T0 + 150_000, 'a:fix2')]
    const x = JSON.stringify(outcomes(projectRounds(events).rounds, ACC))
    const y = JSON.stringify(outcomes(projectRounds([...events].reverse().concat(events)).rounds, ACC))
    assert.equal(x, y)
  })
})

describe('G05 提示量反馈', () => {
  test('没评价是空，不当成满意；回顾里可以改，也可以改回未评价', () => {
    const plain = one({ id: 'a', at: T0, edit: 30_000, end: 60_000 })
    assert.equal(plain.tooMuch, null)
    const many = rounds(round({ id: 'b', at: T0, edit: 30_000, end: 60_000, burden: 'ok' }), [ev('b', 2_000_000, 'burden_fix', T0 + 70_000, { burden: 'many' }, { id: 'b:bf1' })])[0]
    assert.equal(many.burden, 'many')
    const cleared = rounds(round({ id: 'c', at: T0, edit: 30_000, end: 60_000, burden: 'ok' }), [ev('c', 2_000_000, 'burden_fix', T0 + 70_000, { burden: 'none' }, { id: 'c:bf1' })])[0]
    assert.equal(cleared.burden, undefined)
    const stats = familyStats(outcomes(rounds(round({ id: 'd', at: T0, edit: 30_000, end: 60_000 }), round({ id: 'e', at: T0 + 100_000, edit: 130_000, end: 160_000, burden: 'many' })), ACC))[0]
    assert.deepEqual(stats.burden, { yes: 1, n: 1 })
  })
})

describe('G06 求助与自动提示归因', () => {
  test('EDGE：计划第 45 秒提示，第 12 秒主动求助，第 18 秒动手：已启动、有求助、没有曝光、不算自主', () => {
    const r = rounds(round({ id: 'a', at: T0, planned: 45_000, help: 12_000, edit: 18_000, end: 120_000 }))[0]
    assert.equal(r.plannedHintAt, new Date(T0 + 45_000).toISOString())
    const o = outcomeOf(r, ACC)
    assert.equal(o.any, 1)
    assert.equal(o.rescue, true)
    assert.equal(o.shown, false)
    assert.equal(o.success, 0)
    assert.equal(o.independent, 0)
  })

  test('EDGE 对照：第 10 秒没求助就动手：提示前启动，同样没有曝光；求助和动手同一刻按不独立', () => {
    const o = one({ id: 'b', at: T0, planned: 45_000, edit: 10_000, end: 120_000 })
    assert.deepEqual([o.any, o.success, o.independent, o.early, o.shown], [1, 1, 1, 1, false])
    const same = one({ id: 'c', at: T0, help: 15_000, edit: 15_000, end: 120_000 })
    assert.equal(same.rescue, true)
    assert.equal(same.independent, 0)
  })

  test('一开始就给了动作（给我一步）：之后的动手不算提示前；结束后才说“是”、又有求助：分不出先后，自主未知', () => {
    const d = one({ id: 'd', at: T0, mode: 'direct', hint: 0, edit: 30_000, end: 120_000 })
    assert.equal(d.success, 1)
    assert.equal(d.independent, 0)
    const y = outcomes(rounds(round({ id: 'e', at: T0, help: 40_000, end: 200_000 }), [fix('e', 1, T0 + 201_000, 'yes')]), ACC)[0]
    assert.equal(y.any, 1)
    assert.equal(y.rescue, true)
    assert.equal(y.independent, null)
    assert.equal(y.early, null)
  })

  test('BACKOUT：顺序不可靠（钟表倒退）时不给归因标签，已知的事实照样能看', () => {
    const events = round({ id: 'f', at: T0, help: 20_000, edit: 30_000, end: 120_000 })
    events[2] = { ...events[2], at: new Date(T0 - 5000).toISOString() } // 求助的钟表时间早于开始
    const r = projectRounds(events).rounds[0]
    assert.ok(r.anomalies.includes('clock_back'))
    const o = outcomeOf(r, ACC)
    assert.equal(o.labeled, false)
    assert.equal(r.evidence.helpCount, 1)
    assert.equal(r.evidence.started, 'yes')
  })
})

describe('G07 不同的自主启动指标', () => {
  test('EDGE：19.999 秒算前 20 秒，20 秒不算', () => {
    assert.equal(one({ id: 'a', at: T0, edit: LEAD_MS - 1, end: 60_000 }).early, 1)
    assert.equal(one({ id: 'b', at: T0, edit: LEAD_MS, end: 60_000 }).early, 0)
  })

  test('EDGE：间隔整七天接得上，多一毫秒就是缺失', () => {
    const a = round({ id: 'a', at: T0, edit: 10_000, end: 60_000 })
    const ok = round({ id: 'b', at: T0 + 60_000 + NEXT_MS, edit: 5_000, end: 60_000 })
    const late = round({ id: 'c', at: T0 + 60_000 + NEXT_MS + 1, edit: 5_000, end: 60_000 })
    assert.equal(outcomes(rounds(a, ok), ACC).find((o) => o.round === 'a')!.delayed, 1)
    assert.equal(outcomes(rounds(a, late), ACC).find((o) => o.round === 'a')!.delayed, null)
  })

  test('EDGE：中间插入一轮看不到的同类事，不跳过它接到后一轮；三个指标分母各算各的', () => {
    const a = round({ id: 'a', at: T0, edit: 10_000, end: 60_000 })
    const hidden = round({ id: 'b', at: T0 + 3600_000, edit: 5_000, end: 60_000, status: 'interrupted' })
    const c = round({ id: 'c', at: T0 + 7200_000, edit: 5_000, end: 60_000 })
    const list = outcomes(rounds(a, hidden, c), ACC)
    assert.equal(list.find((o) => o.round === 'a')!.delayed, null)
    const all = overall(list)
    assert.deepEqual(all.independent, { yes: 2, n: 2 })
    assert.deepEqual(all.delayed, { yes: 0, n: 0 })
    // 别的类别不在这个序列里
    const code = round({ id: 'x', at: T0 + 1800_000, family: 'code', edit: 5_000, end: 60_000 })
    const list2 = outcomes(rounds(a, code, c), ACC)
    assert.equal(list2.find((o) => o.round === 'a')!.delayed, 1)
  })
})

describe('G08 中断与恢复保护', () => {
  test('动手前切到后台、暂停：这段看不到，不记成没动手（没有标签）；动手之后再切走不影响', () => {
    const away = one({ id: 'a', at: T0, away: { at: 40_000, ms: 20_000 }, end: 400_000 })
    assert.equal(away.labeled, false)
    assert.equal(away.any, null)
    const paused = one({ id: 'b', at: T0, pause: 30_000, edit: 200_000, end: 400_000 })
    assert.equal(paused.noLabel, 'broken')
    const after = one({ id: 'c', at: T0, edit: 10_000, pause: 30_000, end: 400_000 })
    assert.equal(after.labeled, true)
    assert.equal(after.any, 1)
    // 续做不是新的一次开始
    assert.equal(one({ id: 'd', at: T0, parent: 'a', edit: 10_000, end: 60_000 }).noLabel, 'resumed')
  })
})

describe('G09 撤回误判与重算', () => {
  const A = round({ id: 'a', at: T0, edit: 10_000, end: 60_000 })
  const B = round({ id: 'b', at: T0 + 3600_000, edit: 5_000, end: 60_000 })
  const C = round({ id: 'c', at: T0 + 7200_000, edit: 30_000, end: 60_000 })
  const X = round({ id: 'x', at: T0 + 1800_000, family: 'code', edit: 5_000, end: 60_000 })
  test('EDGE：甲乙丙连续三轮，撤回乙不能把甲接到丙；重复撤回不再扣；恢复乙后和从头算一样；别的类别不受影响', () => {
    const original = JSON.stringify(outcomes(rounds(A, B, C, X), ACC))
    const without = outcomes(rounds(A, B, C, X, [learn('b', 1, T0 + 9000_000, false)]), ACC)
    const a = without.find((o) => o.round === 'a')!
    assert.equal(a.delayed, null) // 不接到丙
    assert.equal(without.find((o) => o.round === 'b')!.noLabel, 'withdrawn')
    const twice = outcomes(rounds(A, B, C, X, [learn('b', 1, T0 + 9000_000, false), learn('b', 2, T0 + 9100_000, false)]), ACC)
    assert.deepEqual(familyStats(twice), familyStats(without))
    const back = outcomes(rounds(A, B, C, X, [learn('b', 1, T0 + 9000_000, false), learn('b', 2, T0 + 9200_000, true)]), ACC)
    assert.equal(JSON.stringify(back), original)
    assert.deepEqual(
      without.find((o) => o.round === 'x'),
      JSON.parse(original).find((o: { round: string }) => o.round === 'x'),
    )
  })

  test('撤回的轮次在可用于学习里写明原因；重新纳入后原因消失', () => {
    const r = rounds(A, [learn('a', 1, T0 + 100_000, false)])[0]
    assert.deepEqual(eligibility(r, ACC).reasons, ['withdrawn'])
    const back = rounds(A, [learn('a', 1, T0 + 100_000, false), learn('a', 2, T0 + 200_000, true)])[0]
    assert.deepEqual(eligibility(back, ACC).reasons, [])
  })
})

/* ---------------- J 组 ---------------- */

const day = (iso: string) => new Date(iso)
function task(id: string, title: string, extra: Partial<Task> = {}): Task {
  return { id, title, category: '其他', bucket: 'inbox', status: 'todo', order: 0, createdAt: '2026-12-01T00:00:00.000Z', ...extra } as Task
}

describe('J01 七天回顾', () => {
  test('EDGE：同一件事当地 00:30 和 04:59 各启动一次、05:00 完成：自然日两次启动，任务日一件完成；完成改到 04:59 只改完成所属日', () => {
    // 北京时间 12-26 00:30、04:59 启动；05:00 完成（UTC 前一天 16:30、20:59、21:00）
    const r1 = round({ id: 'a', at: Date.parse('2026-12-25T16:30:00Z'), task: 't1', edit: 30_000, end: 60_000 })
    const r2 = round({ id: 'b', at: Date.parse('2026-12-25T20:59:00Z'), task: 't1', edit: 30_000, end: 60_000 })
    const rs = rounds(r1, r2)
    const s = { ...emptyState(), tasks: [task('t1', '写周报', { status: 'done', doneAt: '2026-12-25T21:00:00.000Z' })] }
    const b = weekBoard(doneItems(s), rs, '2026-12-26', COUNTED)
    assert.equal(b.days[6], '2026-12-26')
    assert.equal(b.starts[6], 2)
    assert.equal(b.done[6], 1)
    const s2 = { ...emptyState(), tasks: [task('t1', '写周报', { status: 'done', doneAt: '2026-12-25T20:59:00.000Z' })] }
    const b2 = weekBoard(doneItems(s2), rs, '2026-12-26', COUNTED)
    assert.equal(b2.done[6], 0)
    assert.equal(b2.done[5], 1)
    assert.equal(b2.starts[6], 2)
  })

  test('启动按当时的时区算：在东京（+9）的 23:30 是东京那天，不按现在的时区改；没时区的不猜', () => {
    assert.equal(naturalDay('2026-12-25T14:30:00.000Z', 540), '2026-12-25')
    assert.equal(naturalDay('2026-12-25T14:30:00.000Z', 600), '2026-12-26')
    assert.equal(naturalDay('2026-12-25T14:30:00.000Z', undefined), null)
    const e = round({ id: 'z', at: Date.parse('2026-12-25T14:30:00Z'), edit: 10_000, end: 60_000 })
    delete e[0].offsetMin
    const b = weekBoard([], rounds(e), '2026-12-26', COUNTED)
    assert.equal(b.starts.reduce((x, y) => x + y, 0), 0)
    assert.equal(b.unknownTz, 1)
  })

  test('续做不另算启动；没动手、明确说没有的不算；撤销完成后完成数回去', () => {
    const a = round({ id: 'a', at: Date.parse('2026-12-26T01:00:00Z'), edit: 30_000, end: 60_000 })
    const cont = round({ id: 'b', at: Date.parse('2026-12-26T02:00:00Z'), parent: 'a', edit: 30_000, end: 60_000 })
    const none = round({ id: 'c', at: Date.parse('2026-12-26T03:00:00Z'), end: 60_000 })
    const no = round({ id: 'd', at: Date.parse('2026-12-26T04:00:00Z'), edit: 30_000, end: 60_000 })
    const b = weekBoard([], rounds(a, cont, none, no, [fix('d', 1, Date.parse('2026-12-26T04:02:00Z'), 'no')]), '2026-12-26', COUNTED)
    assert.equal(b.starts[6], 1)
    let s = { ...emptyState(), tasks: [task('t1', '写周报')] }
    const snap = s
    s = reducer(s, { type: 'complete_task', taskId: 't1' })
    assert.equal(doneCounts(doneItems(s)).total, 1)
    assert.equal(doneCounts(doneItems(reducer(s, { type: 'load', state: snap }))).total, 0)
  })
})

describe('J02–J07 原版进展、成果、做到了照旧', () => {
  test('J02/J05：同一件事试了三轮，完成仍只算一件；周期事项每做一次算一次，不被轮次放大', () => {
    const rs = rounds(
      round({ id: 'a', at: T0, task: 't1', edit: 10_000, end: 60_000 }),
      round({ id: 'b', at: T0 + 3600_000, task: 't1', edit: 10_000, end: 60_000 }),
      round({ id: 'c', at: T0 + 7200_000, task: 't1', edit: 10_000, end: 60_000 }),
    )
    assert.equal(rs.length, 3)
    let s = { ...emptyState(), tasks: [task('t1', '写周报'), task('m1', '晚上拉伸 10 分钟', { bucket: 'maintain', schedule: '每天' })] }
    s = reducer(s, { type: 'complete_task', taskId: 't1' })
    s = reducer(s, { type: 'complete_task', taskId: 'm1' })
    s = reducer(s, { type: 'complete_task', taskId: 'm1' })
    const items = doneItems(s)
    assert.equal(items.filter((x) => x.kind === 'task').length, 1)
    assert.equal(items.filter((x) => x.kind === 'recurring').length, 2)
    assert.equal(s.tasks.find((t) => t.id === 'm1')!.status, 'todo')
  })

  test('J03/J04：完成任务不会把随手写变成成果，也不会自动产生外部好消息', () => {
    let s = { ...emptyState(), tasks: [task('t1', '写周报')] }
    s = reducer(s, { type: 'complete_task', taskId: 't1' })
    assert.equal(s.artifacts.length, 0)
    assert.equal(s.outcomes.length, 0)
    assert.equal(doneItems(s).filter((x) => x.kind === 'good_news').length, 0)
  })

  test('J06：补记的事像还没做完的某件事，先找出来让本人确认', () => {
    const s = { ...emptyState(), tasks: [task('t1', '给房东回邮件'), task('t2', '买菜')] }
    assert.deepEqual(
      matchOpenTasks(s, '给房东回了邮件').map((t) => t.id),
      ['t1'],
    )
  })

  test('J07：凌晨五点换日：04:59 做完的算前一天，05:00 算当天', () => {
    assert.equal(dayOf(day('2026-12-25T20:59:00.000Z')), '2026-12-25')
    assert.equal(dayOf(day('2026-12-25T21:00:00.000Z')), '2026-12-26')
  })
})

describe('J08 逐轮回顾与再做一次、J09 三项分母', () => {
  test('J08：同一件事多轮都留着；再做一次是一轮新的观察（没有父轮），以前的轮次原样不变', () => {
    const old = round({ id: 'a', at: T0, task: 't1', edit: 10_000, end: 60_000 })
    const before = JSON.stringify(projectRounds(old).rounds[0])
    const t = task('t1', '写周报')
    const p = planBegin([], t, { mode: 'quiet', entry: 'round' }, { now: new Date(T0 + 86400_000), page: 'pA', mono: 1, source: 'app', newRoundId: () => 'fresh', override: () => null, classifier: true, sync: false, busyElsewhere: () => false })
    const all = projectRounds([...old, ...p.events]).rounds
    assert.equal(all.length, 2)
    assert.equal(all.find((r) => r.id === 'fresh')!.parent, undefined)
    assert.equal(JSON.stringify(all.find((r) => r.id === 'a')), before)
  })

  test('J09：三项标签的分母可以不同；缺失的不算失败', () => {
    const list = outcomes(
      rounds(
        round({ id: 'a', at: T0, edit: 10_000, end: 60_000, burden: 'ok' }),
        round({ id: 'b', at: T0 + 3600_000, end: 10_000 }), // 没证据：缺失
        round({ id: 'c', at: T0 + 7200_000, edit: 400_000, end: 500_000 }), // 窗外动手：本轮 0
      ),
      ACC,
    )
    const f = familyStats(list)[0]
    assert.deepEqual(f.start, { yes: 1, n: 2 })
    assert.deepEqual(f.next, { yes: 0, n: 0 }) // a 的下一轮 b 没标签，b 自己也没标签
    assert.deepEqual(f.burden, { yes: 0, n: 1 })
    assert.equal(f.labeled, 2)
    assert.equal(f.rounds, 3)
  })
})

describe('服务器检查回顾里的更正', () => {
  test('收更正、撤销、撤回；use 只收真假，answer 只收枚举', () => {
    const base = { round: 'r1', seq: 2_000_000, at: new Date().toISOString(), offsetMin: 480, page: 'pA', mono: 1, source: 'app' }
    assert.equal(typeof checkCoachEvent({ ...base, id: 'r1:f', type: 'outcome_fix', data: { answer: 'unsure' }, corrects: 'r1:f0' }), 'object')
    assert.equal(typeof checkCoachEvent({ ...base, id: 'r1:u', type: 'fix_undo', corrects: 'r1:f' }), 'object')
    assert.equal(typeof checkCoachEvent({ ...base, id: 'r1:l', type: 'learn_set', data: { use: false } }), 'object')
    assert.match(String(checkCoachEvent({ ...base, id: 'r1:l2', type: 'learn_set', data: { use: 'no' } })), /true 或 false/)
    assert.match(String(checkCoachEvent({ ...base, id: 'r1:f2', type: 'outcome_fix', data: { answer: '我其实十分钟后才开始写' } })), /不对/)
    assert.equal(typeof checkCoachEvent({ ...base, id: 'r1:p', type: 'hint_planned', data: { kind: 'direct', ms: 45000 } }), 'object')
  })
})
