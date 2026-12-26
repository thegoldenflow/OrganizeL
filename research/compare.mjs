// 合成策略对照（P6，K09；H15、H16 的对比依据）。
//
//   node --import ./test/hooks.mjs research/compare.mjs                 默认：每个场景 60 个合成用户 × 40 轮
//   node --import ./test/hooks.mjs research/compare.mjs --users 20 --seed 7
//
// 全部是合成数据：用固定种子的随机数造“用户”，每个用户对十个方案有隐藏的偏好（偏好的方案成功率 0.8，其余 0.25），
// 有的中途换偏好。逐轮用整合版的策略（src/coach/bandit.ts）选方案、按偏好抽结果、交给模型（src/coach/model.ts）学习。
// 不读任何档案、不写任何存储；输出顶上标明 synthetic: true。
//
// 比较四种组合：主线 / 扩展 1.3 × 不用群体 / 用合成群体包。指标：
//   start       本轮启动率（越高越好）
//   hitLast10   最后 10 轮选中隐藏偏好的比例
//   roundsToHit 换偏好之后第一次连续两轮选中新偏好用了几轮（没换偏好的场景是从头算；40 轮内没做到记 40）
//   review      扩展策略处在复核状态的轮数（复核耗时，H15）
//   falseAccept 扩展策略把复核结果采用成“不是隐藏偏好”的方案的次数（误判，H15）
//   tooMuch     觉得提示太多的比例
// 合成结果只能说明策略在这些设定下怎么表现，不能推断真人受益（H16）；它也不进任何人的个人统计。
import { pathToFileURL } from 'node:url'
import { ARMS, level } from '../src/coach/adaptive.ts'
import { choose, daily } from '../src/coach/bandit.ts'
import { contextKey, emptyModel, observe } from '../src/coach/model.ts'
import { lookup, match, train } from '../src/coach/cohort.ts'

export const LABEL = '合成数据：只说明策略在这些设定下的表现，不能推断真人受益；不进任何人的个人统计。'
const CTX = { period: 'morning', effort: 'normal' }
const FAMILY = 'writing'

export function rng(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 场景：from 一开始偏好的方案，to 第 switchAt 轮起偏好的方案（null 表示没偏好） */
export const SCENARIOS = {
  stableDirect45: { from: 3, to: 3, switchAt: null },
  stableQuiet: { from: 0, to: 0, switchAt: null },
  stableGuide20: { from: 5, to: 5, switchAt: null },
  switchTo20: { from: 3, to: 4, switchAt: 20 },
  switchToSelf90: { from: 3, to: 1, switchAt: 20 },
  switchUncovered: { from: 3, to: 7, switchAt: 20 },
  noPreference: { from: null, to: null, switchAt: null },
}

/** 合成群体包：72 份合成摘要，偏好分在 1、3、8 号方案 */
export function syntheticCohort(seed) {
  const r = rng(seed)
  const donors = []
  for (let d = 0; d < 72; d++) {
    const favorite = d < 42 ? 1 : d < 60 ? 3 : 8
    const cells = {}
    for (const arm of [1, 3, 8]) {
      let wins = 0
      const n = 6
      for (let j = 0; j < n; j++) wins += r() < (arm === favorite ? 0.8 : 0.25) ? 1 : 0
      cells[`${FAMILY}/${arm}`] = { start: [wins, n] }
    }
    const hex = d.toString(16).padStart(12, '0')
    donors.push({ schema: 'contribution.1', id: `00000000-0000-4000-8000-${hex}`, cells })
  }
  return train(donors)
}

function simulateUser(policy, pkg, scenario, r, rounds) {
  const model = emptyModel()
  let at = Date.parse('2027-01-04T01:30:00Z')
  const out = { start: 0, hits: 0, hitLast10: 0, roundsToHit: rounds, review: 0, falseAccept: 0, tooMuch: 0, rated: 0 }
  let streak = 0
  let accepted = null
  for (let i = 0; i < rounds; i++) {
    const preferred = scenario.switchAt !== null && i >= scenario.switchAt ? scenario.to : scenario.from
    const m = model.byFamily[FAMILY]
    const prior = pkg ? (policy === 'ext' ? match(pkg, FAMILY, m) : lookup(pkg, FAMILY)) : null
    const c = policy === 'ext' ? daily(m, CTX, 5, r(), false, prior) : choose(m, CTX, 5, r(), false, prior)
    if (policy === 'ext' && m?.contexts[contextKey(CTX)]?.change) out.review++
    const p = preferred === null ? 0.5 : c.arm === preferred ? 0.8 : 0.25
    const u = r()
    const ok = u < p ? 1 : 0
    const early = ok && u < 0.08 ? 1 : 0
    const excess = preferred !== null && level(c.arm) > level(preferred)
    const rated = r() < 0.5
    const tooMuch = rated && r() < (excess ? 0.25 : 0.04)
    const shown = !!ARMS[c.arm].seconds && !early
    observe(model, {
      family: FAMILY,
      at,
      endedAt: at + 300000,
      outcome: { any: ok, success: ok, early, rescue: false, tooMuch, more: false, shown, arm: c.arm },
      context: CTX,
      rated,
      pooled: !!c.predicted.pool,
      start: ok ? at + (early ? 10000 : 120000) : Infinity,
      shownAt: shown ? at + (ARMS[c.arm].seconds ?? 0) * 1000 : null,
    })
    const change = model.byFamily[FAMILY]?.contexts[contextKey(CTX)]?.change
    // 复核只有扩展策略会用；主线的模型也记复核状态，但不按它做决定，不算误判
    if (policy === 'ext' && change?.to != null && change.to !== accepted) {
      accepted = change.to
      if (change.to !== preferred) out.falseAccept++
    }
    if (!change) accepted = null
    out.start += ok
    out.tooMuch += tooMuch ? 1 : 0
    out.rated += rated ? 1 : 0
    const hit = preferred !== null && c.arm === preferred
    out.hits += hit ? 1 : 0
    if (i >= rounds - 10 && hit) out.hitLast10++
    const from = scenario.switchAt ?? 0
    if (i >= from && out.roundsToHit === rounds) {
      streak = hit ? streak + 1 : 0
      if (streak >= 2) out.roundsToHit = i - from - 1
    }
    at += 86400000
  }
  return out
}

export function compare({ users = 60, rounds = 40, seed = 20270104 } = {}) {
  const pkg = syntheticCohort(seed)
  const results = {}
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    results[name] = {}
    for (const policy of ['main', 'ext'])
      for (const pooled of [false, true]) {
        // 同一场景里四种组合共用同一批随机数（按场景和用户编号定种子），差别只来自策略
        const key = `${policy}${pooled ? '+cohort' : ''}`
        const sum = { start: 0, hitLast10: 0, roundsToHit: 0, review: 0, falseAccept: 0, tooMuch: 0, worstRoundsToHit: 0 }
        let rated = 0
        for (let u = 0; u < users; u++) {
          const r = rng(seed + u * 7919 + Object.keys(SCENARIOS).indexOf(name) * 104729)
          const o = simulateUser(policy, pooled ? pkg : null, scenario, r, rounds)
          sum.start += o.start / rounds
          sum.hitLast10 += o.hitLast10 / 10
          sum.roundsToHit += o.roundsToHit
          sum.worstRoundsToHit = Math.max(sum.worstRoundsToHit, o.roundsToHit)
          sum.review += o.review
          sum.falseAccept += o.falseAccept
          sum.tooMuch += o.tooMuch
          rated += o.rated
        }
        const round6 = (x) => Math.round(x * 1e6) / 1e6
        results[name][key] = {
          start: round6(sum.start / users),
          hitLast10: round6(sum.hitLast10 / users),
          roundsToHit: round6(sum.roundsToHit / users),
          worstRoundsToHit: sum.worstRoundsToHit,
          review: round6(sum.review / users),
          falseAccept: round6(sum.falseAccept / users),
          tooMuch: rated ? round6(sum.tooMuch / rated) : null,
        }
      }
  }
  // 扩展相对主线的启动率差（不用群体、用群体各比一次）。稳定场景里出现负数就是“退步”，照实列出来
  const diff = (a, b) => Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Math.round((v[a].start - v[b].start) * 1e6) / 1e6]))
  const extMinusMain = { personal: diff('ext', 'main'), cohort: diff('ext+cohort', 'main+cohort') }
  const stableRegressions = Object.entries(extMinusMain).flatMap(([which, d]) =>
    Object.entries(d)
      .filter(([k, x]) => k.startsWith('stable') && x < 0)
      .map(([k, x]) => ({ scenario: k, with: which, delta: x })),
  )
  return { synthetic: true, label: LABEL, seed, users, rounds, policies: { main: 'contextual.2', ext: 'contextual.8' }, scenarios: SCENARIOS, results, extMinusMain, stableRegressions }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = (name, def) => {
    const i = process.argv.indexOf(name)
    return i > 0 ? Number(process.argv[i + 1]) : def
  }
  console.log(JSON.stringify(compare({ users: arg('--users', 60), rounds: arg('--rounds', 40), seed: arg('--seed', 20270104) }), null, 2))
}
