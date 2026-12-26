// 学习资料（docs/learning/）的动手练习（P6，K10）。
//
//   node --import ./test/hooks.mjs research/exercises.mjs
//
// 每题打印：题目、手算的答案、真实代码算出来的结果。标着“改这里”的地方可以改，先自己算再跑。
// 全部是虚构数据，不读任何档案、不连网络。有一题对不上就以非零状态退出（npm test 里也会跑一遍）。
import { choose } from '../src/coach/bandit.ts'
import { blend, train } from '../src/coach/cohort.ts'
import { contextKey, emptyModel, observe } from '../src/coach/model.ts'
import { stageScore } from './replay.mjs'

const results = []
function exercise(no, title, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  results.push(ok)
  console.log(`\n第 ${no} 题　${title}\n  手算答案：${JSON.stringify(expected)}\n  代码结果：${JSON.stringify(actual)}  ${ok ? '✓' : '✗ 对不上'}`)
}
const CTX = { period: 'morning', effort: 'normal' }
const T0 = Date.parse('2027-01-04T01:30:00Z')
const outcome = (arm, success, extra = {}) => ({ any: success, success, early: 0, rescue: false, tooMuch: false, more: false, shown: arm !== 0, arm, ...extra })
const obs = (i, o, extra = {}) => ({ family: 'writing', at: T0 + i * 86400000, endedAt: T0 + i * 86400000 + 300000, outcome: o, context: CTX, rated: false, start: o?.success ? T0 + i * 86400000 + 100000 : Infinity, shownAt: o?.shown ? T0 + i * 86400000 + 45000 : null, ...extra })

// 第 1 题（第 1 课）：没有记录时，上限决定固定起点
{
  const caps = [0, 2, 4, 5] // 改这里
  const expected = caps.map((cap) => (cap === 0 ? [0, 'cap0'] : cap === 2 ? [2, 'cold'] : [3, 'cold']))
  exercise(1, '空模型在不同帮助上限下选哪个方案、理由代码是什么', expected, caps.map((cap) => [choose(undefined, CTX, cap).arm, choose(undefined, CTX, cap).reason]))
}

// 第 2 题（第 2 课）：中间缺一轮就断开“下次自主”的关联
{
  const middleBroken = true // 改这里
  const m = emptyModel()
  observe(m, obs(0, outcome(3, 1, { early: 0 })))
  observe(m, obs(1, middleBroken ? null : outcome(3, 1, { early: 1 })))
  observe(m, obs(2, outcome(3, 1, { early: 1 })))
  // 缺一轮：第 1 轮的 pending 被清掉，第 3 轮也接不上 → 0 次；不缺：1→2、2→3 各一次 → 2 次
  exercise(2, '三轮同类事，问 next 头训练了几次', middleBroken ? 0 : 2, m.byFamily.writing.next.n)
}

// 第 3 题（第 3 课）：群体权重 = min(0.85, 人数/(人数+2)) × 6/(6+个人样本数)
{
  const people = 10 // 改这里
  const ns = [0, 3, 6]
  const hand = ns.map((n) => Math.round(Math.min(0.85, people / (people + 2)) * (6 / (6 + n)) * 1e4) / 1e4)
  const code = ns.map((n) => Math.round(blend(0.5, { start: [0.7, people] }, 'start', n).weight * 1e4) / 1e4)
  exercise(3, `贡献人数 ${people}、个人样本 0 / 3 / 6 时的群体权重`, hand, code)
}

// 第 4 题（第 3 课）：每个单元至少五份不同档案才填
{
  const id = (d) => `00000000-0000-4000-8000-${String(d).padStart(12, '0')}`
  const donors = Array.from({ length: 5 }, (_, d) => ({ schema: 'contribution.1', id: id(d), cells: { 'writing/3': { start: [2, 3] }, ...(d < 4 ? { 'writing/1': { start: [1, 2] } } : {}) } }))
  exercise(4, '五份档案都有 writing/3、只有四份有 writing/1，问群体包填了哪些单元', ['writing/3'], Object.keys(train(donors).cells))
}

// 第 5 题（第 4 课）：同一情境里 3 号方案成功十次，再连续失败，第几次失败开始复核？开始时短期权重是多少？
{
  const wins = 10 // 改这里
  const m = emptyModel()
  let i = 0
  for (; i < wins; i++) observe(m, obs(i, outcome(3, 1)))
  let failures = 0
  const state = () => m.byFamily.writing.contexts[contextKey(CTX)]
  while (!state().change && failures < 12) {
    observe(m, obs(i++, outcome(3, 0)))
    failures++
  }
  // 手算：前四次失利时基线还“可靠”（≥9 次成功、成功率 ≥ 75%），先等第五次；第五次连续失利直接进入比较（短期权重 0.85）
  const { daily } = await import('../src/coach/bandit.ts')
  exercise(5, `成功 ${wins} 次后连续失利：第几次开始复核、开始时的短期权重`, [5, 0.85], [failures, daily(m.byFamily.writing, CTX, 5).change?.weight ?? null])
}

// 第 6 题（第 4 课）：复核中，候选在提示前就自己开始了——证据计数加不加？
{
  const m = emptyModel()
  let i = 0
  for (; i < 10; i++) observe(m, obs(i, outcome(3, 1)))
  for (let k = 0; k < 5; k++) observe(m, obs(i++, outcome(3, 0)))
  const early = true // 改这里：false 表示等提示出来之后才开始
  observe(m, obs(i++, outcome(4, 1, { early: early ? 1 : 0, shown: !early })))
  const c = m.byFamily.writing.contexts[contextKey(CTX)].change
  // 手算：提前开始说明不了这次计划的提示有没有用 → results 加一次，evidence 不加
  exercise(6, '提前自主启动的候选：results 和 evidence 各记了几次', early ? [1, 0] : [1, 1], [c.results[4]?.[1] ?? 0, c.evidence[4]?.[1] ?? 0])
}

// 第 7 题（第 5 课）：一轮写作的结果
{
  const D = 300000
  const stages = {
    中途看不到: { state: 'closed', events: [{ kind: 'open', ms: 0 }, { kind: 'gap', ms: 90000 }] },
    完整没动笔: { state: 'closed', events: [{ kind: 'open', ms: 0 }, { kind: 'covered', ms: D }] },
    先动笔后求助: { state: 'closed', events: [{ kind: 'open', ms: 0 }, { kind: 'candidate', ms: 30000 }, { kind: 'help', ms: 60000 }, { kind: 'covered', ms: D }] },
    先求助后动笔: { state: 'closed', events: [{ kind: 'open', ms: 0 }, { kind: 'help', ms: 20000 }, { kind: 'candidate', ms: 50000 }, { kind: 'covered', ms: D }] },
  }
  exercise(7, '四种情况各自的结果', ['missing', 'no_edit', 'before_help', 'with_help'], Object.values(stages).map((s) => stageScore(s, D).reason))
}

const failed = results.filter((x) => !x).length
console.log(`\n${results.length} 题，${failed ? `${failed} 题对不上` : '全部对上'}`)
process.exitCode = failed ? 1 : 0
