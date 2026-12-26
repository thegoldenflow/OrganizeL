// 十六天独立启动验证的多人离线分析（P6，K08）。
//
//   node research/transfer.mjs --enroll transfer-*.json             用每个人分组后的导出锁定名单（只看初测和分组，忽略之后的事件）
//   node research/transfer.mjs --roster 名单.json transfer-*.json   按名单分析：名单上没交最终导出的人仍留在随机分母里，按缺失处理
//   node research/transfer.mjs transfer-*.json                      没有名单：只描述，结论固定是“需要名单”
//
// 每份导出是页面“导出验证记录”下载的文件（也认只有计划本身、没有外层 {schema, exportedAt, trial} 的旧格式）。
// 只用 Node 自带的模块，不连网络。真实参与者的数据要另外取得授权，不要放进仓库。
//
// 结论的口径（和 V2 研究工具同一套计算，这里另写一份）：
//   - 主要结果是第 15 天两轮相对初测两轮的变化；第 8 天是次要结果
//   - 缺失的复测不当作失败：用“全部算没做到 / 全部算做到”两种极端给出范围，再加同时 95% 的界
//   - 只有自适应组本身有提升、而且比固定组好的下界都大于 0，才说“支持”；其余都是“不能下结论”
//   - 一个人的变化、或者只有一组的人，不会得出群体结论
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SCHEMA = 'transfer.1'
const DAY = 86_400_000
const DURATION = 300_000
const DAYS = [0, 0, 1, 2, 3, 4, 5, 6, 8, 8, 15, 15]
const phaseOf = (i) => (i < 2 ? 'base' : i < 8 ? 'practice' : i < 10 ? 'post' : 'retain')
const itemOf = (i, rotation) => (phaseOf(i) === 'practice' ? 4 + i : 2 * ((rotation + (i < 2 ? 0 : i < 10 ? 1 : 2)) % 3) + (i % 2))
// 十个方案的强度和等待秒数（编号跨版本固定）
const LEVEL = [0, 1, 1, 2, 2, 3, 2, 3, 3, 1]
const WAIT = [Infinity, 90, 45, 45, 20, 20, 90, 90, 45, 20]
const KINDS = ['open', 'help', 'shown', 'candidate', 'gap', 'covered']

const check = (ok, msg = '验证记录不合格') => {
  if (!ok) throw Error(msg)
}

/** 一轮的结果（和页面同一口径）：中间看不到、没观察满是缺失；求助和提示之前有有效编辑才算自主 */
function score(slot) {
  const first = (k) => slot.events.find((e) => e.kind === k)?.ms ?? Infinity
  if (slot.state !== 'closed' || first('gap') !== Infinity || first('covered') === Infinity || first('covered') < DURATION) return { any: null, independent: null }
  const edit = first('candidate')
  const any = +(edit <= DURATION)
  return { any, independent: +(any && edit < Math.min(first('help'), first('shown'))) }
}

function phaseSummary(t, k) {
  const slots = t.slots.filter((s) => s.phase === k)
  const values = slots.map((s) => score(s).independent).filter((x) => x != null)
  const yes = values.reduce((a, b) => a + b, 0)
  return { yes, n: values.length, rate: values.length === slots.length ? yes / slots.length : null }
}

const unwrap = (file) => (file && file.trial && file.schema === 1 ? file.trial : file)

/** 核对一份导出是否符合协议，返回这个人的初测、复测和练习次数 */
export function replay(input) {
  const t = unwrap(input)
  check(t?.schema === SCHEMA && typeof t.id === 'string' && /^[a-f0-9-]{36}$/.test(t.id), '不是十六天验证的导出，或编号格式不对')
  const a = t.assignment
  check(a && a.p === 0.5 && Number.isFinite(a.u) && a.u >= 0 && a.u < 1 && a.group === (a.u < 0.5 ? 'adaptive' : 'fixed'), '没有分组或分组不对')
  check([0, 1, 2].includes(t.rotation) && [4, 5].includes(t.cap), '材料轮换或帮助上限不对')
  check(Array.isArray(t.slots) && t.slots.length === DAYS.length, '轮数不对')
  let end = 0
  for (const [i, s] of t.slots.entries()) {
    check(s.phase === phaseOf(i) && s.day === DAYS[i] && s.item === itemOf(i, t.rotation), `第 ${i + 1} 轮的安排和协议不符`)
    check(['missed', 'cancelled', 'closed'].includes(s.state), '还有没结束的轮次')
    check(Array.isArray(s.events))
    if (!s.events.length) {
      check(s.state !== 'closed' && s.offset === null && s.arm === null && i >= 2)
      continue
    }
    check(s.state !== 'missed' && Number.isSafeInteger(s.offset) && s.offset >= Math.max(end, s.day * DAY) && s.offset + DURATION <= (s.day + 1) * DAY, `第 ${i + 1} 轮的开始时间不在当天窗口里`)
    if (s.phase !== 'practice') check(s.arm === null, '初测或复测里不该有提示方案')
    else check(Number.isInteger(s.arm) && s.arm >= 0 && s.arm < 10 && LEVEL[s.arm] <= (t.cap === 4 ? 2 : 3) && (a.group !== 'fixed' || s.arm === 3), '练习方案超出协议')
    const seen = new Set()
    let ms = 0
    for (const e of s.events) {
      check(KINDS.includes(e.kind) && !seen.has(e.kind))
      check(Number.isSafeInteger(e.ms) && e.ms >= 0)
      if (e.kind !== 'gap') check(e.ms >= ms)
      if (e.kind === 'shown') check(s.phase === 'practice' && e.ms >= WAIT[s.arm] * 1000 && !seen.has('help') && !seen.has('candidate'), '提示出现得不符合协议')
      if (e.kind === 'open') check(e.ms === 0)
      if (e.kind === 'covered') check(e.ms >= DURATION && e.ms <= DURATION + 4000)
      else if (e.kind !== 'gap') check(e.ms <= DURATION)
      seen.add(e.kind)
      ms = e.ms
    }
    check(s.events[0].kind === 'open')
    if (s.state === 'closed') {
      check(seen.has('covered') !== seen.has('gap'))
      check(s.events.at(-1).kind === (seen.has('covered') ? 'covered' : 'gap'))
    } else check(t.stopped && !seen.has('gap') && !seen.has('covered'))
    end = s.offset + ms
  }
  const base = phaseSummary(t, 'base').rate
  check(base != null, '初测不完整')
  return {
    id: t.id,
    group: a.group,
    base,
    post: phaseSummary(t, 'post'),
    retain: phaseSummary(t, 'retain'),
    training: t.slots.filter((s) => s.phase === 'practice' && score(s).any !== null).length,
  }
}

const avg = (rows, f) => (rows.length ? rows.reduce((total, x) => total + f(x), 0) / rows.length : null)
function group(rows, k) {
  const complete = rows.filter((r) => r[k].rate != null)
  return {
    people: rows.length,
    complete: complete.length,
    unknownProbes: rows.reduce((a, r) => a + 2 - r[k].n, 0),
    baseline: avg(rows, (r) => r.base),
    meanPractice: avg(
      rows.filter((r) => r.training != null),
      (r) => r.training,
    ),
    observedChange: avg(complete, (r) => r[k].rate - r.base),
    // 缺失的复测全部算“没做到”和全部算“做到”两种极端
    low: avg(rows, (r) => r[k].yes / 2 - r.base),
    high: avg(rows, (r) => (r[k].yes + 2 - r[k].n) / 2 - r.base),
  }
}

/** 用分组后的导出锁定名单：之后的事件一律忽略 */
export function roster(files) {
  const ids = new Set()
  return files.map((file) => {
    const t = structuredClone(unwrap(file))
    for (const s of t.slots.slice(2)) Object.assign(s, { state: 'cancelled', offset: null, arm: null, events: [] })
    t.stopped = true
    const { id, base, group: g } = replay(t)
    check(!ids.has(id), '同一个人登记了两次')
    ids.add(id)
    return { id, base, group: g }
  })
}

export function analyze(files, list = null) {
  const people = files.map(replay)
  let absent = 0
  check(new Set(people.map((p) => p.id)).size === people.length, '同一个人的导出交了两份')
  if (list) {
    check(Array.isArray(list) && list.length && new Set(list.map((p) => p.id)).size === list.length, '名单不对')
    const ids = new Map(list.map((p) => [p.id, p]))
    for (const p of people) {
      const entry = ids.get(p.id)
      check(entry && p.base === entry.base && p.group === entry.group, '导出和名单登记的初测或分组对不上')
      ids.delete(p.id)
    }
    absent = ids.size
    for (const p of ids.values()) {
      check(typeof p.id === 'string' && [0, 0.5, 1].includes(p.base) && ['adaptive', 'fixed'].includes(p.group), '名单里有不合格的行')
      const missing = { yes: 0, n: 0, rate: null }
      people.push({ id: p.id, base: p.base, group: p.group, post: missing, retain: missing, training: null })
    }
  }
  function endpoint(k) {
    const a = group(
      people.filter((p) => p.group === 'adaptive'),
      k,
    )
    const b = group(
      people.filter((p) => p.group === 'fixed'),
      k,
    )
    const groups = { adaptive: a, fixed: b }
    if (!a.people || !b.people) return { ...groups, decision: 'both_groups_required' }
    // 变化在 [-1, 1]：两个结果 × 两个对比 × 双侧，按并集取界
    const width = Math.sqrt(2 * (1 / a.people + 1 / b.people) * Math.log(8 / 0.05))
    const gainWidth = Math.sqrt((2 / a.people) * Math.log(8 / 0.05))
    const gain = [Math.max(-1, a.low - gainWidth), Math.min(1, a.high + gainWidth)]
    const low = a.low - b.high
    const high = a.high - b.low
    const lo = Math.max(-2, low - width)
    const hi = Math.min(2, high + width)
    return {
      ...groups,
      observedDifference: a.complete && b.complete ? a.observedChange - b.observedChange : null,
      missingBounds: [low, high],
      simultaneous95: [lo, hi],
      adaptiveGain95: gain,
      improvedAndSuperior: gain[0] > 0 && lo > 0,
      decision: lo > 0 ? 'positive_contrast' : hi < 0 ? 'negative_contrast' : 'inconclusive',
    }
  }
  const primary = endpoint('retain')
  return {
    participants: people.length,
    rosterChecked: !!list,
    absent,
    conclusion: !list ? 'roster_required' : primary.improvedAndSuperior ? 'retained_writing_gain_supported' : 'inconclusive',
    primary,
    secondary: endpoint('post'),
    caveat: '前提是参与者彼此独立、随机名单完整、协议执行无误；只衡量写作类任务的独立启动相对变化。一个人的变化、缺失的样本都不是已验证的群体效果。',
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const paths = process.argv.slice(2)
  const load = (p) => JSON.parse(readFileSync(p, 'utf8'))
  const mode = paths[0]?.startsWith('--') ? paths.shift() : null
  check([null, '--enroll', '--roster'].includes(mode), '不认识的选项')
  const list = mode === '--roster' ? load(paths.shift()) : null
  check(paths.length > 0, '用法：node research/transfer.mjs [--enroll | --roster 名单.json] transfer-*.json')
  const records = paths.map(load)
  console.log(JSON.stringify(mode === '--enroll' ? roster(records) : analyze(records, list), null, 2))
}
