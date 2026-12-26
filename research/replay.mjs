// 双任务写作实验的离线复算（P6，K04）。
//
//   node research/replay.mjs pairs-导出.json            打印每一轮的复算结果（CSV）和两张统计表，并核对和页面上的计分是否一致
//   node research/replay.mjs pairs-导出.json --json     输出 JSON
//
// 这是和页面（src/research/pairs.ts）分开写的一份实现：只读导出文件里的事件（kind、ms），自己重新判断每一轮的结果，
// 再和导出里页面当时算的 result 逐轮比较。只用 Node 自带的模块，不连网络，不读任何档案。
// 导出文件只有分配、时刻和事件，没有写的文字；请把个人导出放在仓库之外。
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const KINDS = new Set(['open', 'help', 'shown', 'candidate', 'gap', 'covered'])

/** 一轮的结果：中间看不到、没观察满都是缺失；有效编辑在时长内算动笔；早于求助和提示算求助前动笔 */
export function stageScore(stage, duration) {
  const at = (kind) => {
    for (const e of stage.events) if (e.kind === kind) return e.ms
    return Infinity
  }
  const gap = at('gap')
  const covered = at('covered')
  if (stage.state !== 'closed' || gap !== Infinity || covered === Infinity || covered < duration) return { any: null, independent: null, reason: 'missing' }
  const edit = at('candidate')
  const firstSupport = Math.min(at('help'), at('shown'))
  const any = edit <= duration ? 1 : 0
  const independent = any === 1 && edit < firstSupport ? 1 : 0
  return { any, independent, reason: any === 0 ? 'no_edit' : independent === 1 ? 'before_help' : 'with_help' }
}

function check(file) {
  if (!file || file.schema !== 1 || !Array.isArray(file.pairs)) throw Error('不是配对实验的导出文件（需要 schema 1 和 pairs）')
  for (const p of file.pairs) {
    if (p.protocol !== 'paired-writing.v1') throw Error(`不认识的协议：${p.protocol}`)
    for (const ph of ['A', 'B']) for (const e of p[ph].events) if (!KINDS.has(e.kind) || !Number.isFinite(e.ms) || e.ms < 0) throw Error(`事件不对：${JSON.stringify(e)}`)
  }
}

/** 按分配统计（和页面的统计表同一口径）：A 的动笔、B 的求助前动笔、B 的动笔、待测、缺失 */
function table(pairs) {
  return ['direct', 'self'].map((action) => {
    const subset = pairs.filter((p) => p.assignment?.action === action)
    const count = (phase, field) => {
      let yes = 0
      let n = 0
      for (const p of subset) {
        const v = p[phase].recomputed[field]
        if (v === 0 || v === 1) {
          yes += v
          n++
        }
      }
      return { yes, n }
    }
    return {
      action,
      n: subset.length,
      a: count('A', 'any'),
      b: count('B', 'independent'),
      bAny: count('B', 'any'),
      pending: subset.filter((p) => p.B.state === 'waiting' || p.B.state === 'active').length,
      missing: subset.filter((p) => ['missed', 'closed', 'cancelled'].includes(p.B.state) && (p.B.recomputed.independent === null || p.B.recomputed.independent === undefined)).length,
    }
  })
}

export function recompute(file) {
  check(file)
  const mismatches = []
  const rows = []
  const pairs = file.pairs.map((p) => {
    const out = { ...p }
    for (const ph of ['A', 'B']) {
      const s = p[ph]
      // 只有页面算过结果的轮次（已结束）才有 result 可比；没结束的复算结果按缺失处理
      const recomputed = s.state === 'closed' ? stageScore(s, p.duration) : { any: null, independent: null, reason: 'missing' }
      if (s.result && JSON.stringify(s.result) !== JSON.stringify(recomputed)) mismatches.push({ id: p.id, phase: ph, page: s.result, offline: recomputed })
      if (!s.result && s.state === 'closed') mismatches.push({ id: p.id, phase: ph, page: null, offline: recomputed })
      out[ph] = { ...s, recomputed }
      rows.push({ id: p.id, demo: p.demo, action: p.assignment?.action ?? '', phase: ph, state: s.state, reason: s.reason ?? '', any: recomputed.any, independent: recomputed.independent, result: recomputed.reason })
    }
    return out
  })
  const withAssignment = (demo) => pairs.filter((p) => p.demo === demo && p.assignment)
  return {
    stages: rows.length,
    mismatches,
    rows,
    stats: { scheduled: table(withAssignment(false)), demo: table(withAssignment(true)) },
    note: '描述性统计：分母是能观察到的轮次，缺失不算失败。一个人的几对练习证明不了练习有效。',
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [path, flag] = process.argv.slice(2)
  if (!path) {
    console.error('用法：node research/replay.mjs pairs-导出.json [--json]')
    process.exit(2)
  }
  const out = recompute(JSON.parse(readFileSync(path, 'utf8')))
  if (flag === '--json') console.log(JSON.stringify(out, null, 2))
  else {
    console.log('id,demo,action,phase,state,reason,any,independent,result')
    for (const r of out.rows) console.log([r.id, r.demo, r.action, r.phase, r.state, r.reason, r.any ?? '', r.independent ?? '', r.result].join(','))
    for (const [k, rows] of Object.entries(out.stats)) {
      console.log(`\n# ${k === 'demo' ? '快速演练' : '定时练习'}`)
      for (const r of rows) console.log(`${r.action === 'self' ? '自拟邀请' : '直接动作'}: 次数 ${r.n}, 首次动笔 ${r.a.yes}/${r.a.n}, 第二次求助前 ${r.b.yes}/${r.b.n}, 待测 ${r.pending}, 缺失 ${r.missing}`)
    }
    console.log(`\n${out.note}`)
    console.log(out.mismatches.length ? `和页面计分不一致：${out.mismatches.length} 轮` : '和页面计分一致')
  }
  process.exit(out.mismatches.length ? 1 : 0)
}
