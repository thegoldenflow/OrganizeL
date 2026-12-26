import { ARMS } from './adaptive'
import type { FamilyModel, Observation } from './model'
import type { Family } from './types'

/*
 * 群体参考（P6，I01–I07）。逐行移植自 V2 的 web/cohort.js：主线（contribution、train、validate、lookup、blend）
 * 和 1.3 分支里 0.8 加上的多专家（train 的 experts、validate 的专家校验、fit、match，blend 乘匹配度）。
 *
 * 只有本人主动导出的摘要能进群体：摘要只有随机档案码、任务类别、方案编号和三项结果的次数，
 * 没有标题、正文、名字和时间。摘要仍可能透露个人习惯，按敏感数据处理：只在本人点“导出”时生成、只下载到本机。
 *
 * 群体包只存在这台设备的这个身份下（useCohort.ts），默认没有；不上传、不进任务快照、不随陪跑记录同步。
 * 导入群体包不改个人的原始记录：个人模型照旧从陪跑事件重建，群体只在做决定时按权重混进三项估计（bandit.ts）。
 */

export const FAMILIES: readonly Family[] = ['job', 'study', 'code', 'writing', 'home', 'other']
export const HEADS = ['start', 'next', 'burden'] as const
export type HeadName = (typeof HEADS)[number]
/** 每个统计单元至少五份不同档案的贡献才填（I02） */
export const MINIMUM = 5

export type Pair = [number, number]
/** 一个单元（类别/方案）的三项：摘要里是（成功次数、次数），群体包里是（平滑后的比例、贡献人数） */
export type Cell = Partial<Record<HeadName, Pair>>
export type Cells = Record<string, Cell>

export interface Contribution {
  schema: 'contribution.1'
  id: string
  cells: Cells
}
export interface CohortModel {
  schema: 'cohort.1' | 'cohort.2'
  donors: string[]
  cells: Cells
  /** cohort.2：按行为分的专家（键是“类别/偏好的方案”），旧的 cohort.1 没有 */
  experts?: Record<string, Cells>
}

export interface ExpertShare {
  arm: number
  share: number
}
/** 交给策略的一个方案的群体参考：lookup 给的是群体包里的原样单元；match 另带匹配度（trust）和各专家占比 */
export interface PriorCell extends Cell {
  trust?: Partial<Record<HeadName, number>>
  experts?: ExpertShare[]
}
/** 十个方案各自的群体参考（没有的是 null） */
export type Prior = (PriorCell | null)[]

export class CohortError extends Error {}

const check = (x: unknown, msg = '群体文件格式不对') => {
  if (!x) throw new CohortError(msg)
}
const ID_RE = /^[0-9a-f-]{36}$/
const unique = (ids: unknown) =>
  check(Array.isArray(ids) && ids.length <= 5000 && ids.every((id) => typeof id === 'string' && ID_RE.test(id)) && new Set(ids).size === ids.length, '档案码重复或者格式不对')
export const cellKey = (family: string, arm: number) => family + '/' + arm

/**
 * 本人的贡献摘要（I01）。observations 是 model.ts 的 observationsOf：按结束先后排好的、能交给模型的轮次。
 * 和个人模型同样的规则：没有结果的轮次切断“下次自主”的关联
 */
export function contribution(observations: Observation[], id: string): Contribution {
  unique([id])
  const cells: Cells = {}
  const pending: Partial<Record<string, { k: string; end: number }>> = {}
  const add = (k: string, h: HeadName, y: number | boolean) => {
    const cell = (cells[k] ??= {})
    const t = (cell[h] ??= [0, 0])
    t[0] += Number(y)
    t[1]++
  }
  for (const s of observations) {
    if (!FAMILIES.includes(s.family as Family)) continue
    const o = s.outcome
    const prior = pending[s.family]
    delete pending[s.family]
    if (!o) continue
    if (prior && o.early != null && s.at >= prior.end && s.at - prior.end <= 7 * 86400000) add(prior.k, 'next', o.early)
    const k = cellKey(s.family, o.arm)
    add(k, 'start', o.success)
    if (s.rated) add(k, 'burden', o.tooMuch)
    pending[s.family] = { k, end: s.endedAt }
  }
  check(Object.keys(cells).length, '还没有可以贡献的自适应陪跑记录')
  return { schema: 'contribution.1', id, cells }
}

function validateCells(cells: unknown, model = false, size = 0) {
  check(cells && typeof cells === 'object' && !Array.isArray(cells) && Object.keys(cells).length)
  for (const [k, cell] of Object.entries(cells as Record<string, Cell>)) {
    check(FAMILIES.some((f) => ARMS.some((_, i) => cellKey(f, i) === k)) && cell && cell.start)
    for (const [h, pair] of Object.entries(cell)) {
      check((HEADS as readonly string[]).includes(h) && Array.isArray(pair) && pair.length === 2)
      const [y, n] = pair as Pair
      check(Number.isSafeInteger(n) && n >= 1 && Number.isFinite(y) && y >= 0 && n <= cell.start![1])
      if (model) check(y <= 1 && n >= MINIMUM && n <= size)
      else check(Number.isInteger(y) && y <= n && n <= 1000000)
    }
  }
}

/** 一份档案在一类事里最多属于一个专家：要有重复比较，小样本向 1/2 收缩后领先明显 */
function preferred(cells: Cells, family: string) {
  const ranked: { id: number; p: number }[] = []
  for (const i of ARMS.keys()) {
    const pair = cells[cellKey(family, i)]?.start
    if (pair && pair[1] >= 2) ranked.push({ id: i, p: (1 + pair[0]) / (2 + pair[1]) })
  }
  ranked.sort((a, b) => b.p - a.p)
  if (ranked.length >= 2 && ranked[0].p - ranked[1].p >= 0.15) return ranked[0].id
  return undefined
}

function aggregate(donations: Contribution[], family?: string) {
  const totals: Record<string, Partial<Record<HeadName, Pair>>> = {}
  const cells: Cells = {}
  for (const d of donations) {
    for (const [k, cell] of Object.entries(d.cells)) {
      if (family && !k.startsWith(family + '/')) continue
      const target = (totals[k] ??= {})
      for (const [h, [wins, n]] of Object.entries(cell) as [HeadName, Pair][]) {
        const pair = (target[h] ??= [0, 0])
        pair[0] += wins / n
        pair[1]++
      }
    }
  }
  for (const [k, cell] of Object.entries(totals)) {
    for (const [h, [sum, n]] of Object.entries(cell) as [HeadName, Pair][])
      if (n >= MINIMUM) {
        const target = (cells[k] ??= {})
        target[h] = [(sum + 1) / (n + 2), n]
      }
  }
  return cells
}

/**
 * 把多份摘要汇总成群体包（I02、I05）。每个单元至少五份不同档案；档案码重复整个拒收。
 * 同一类事里按“表现较好的方案”分组，人数够的组生成专家；不暴露总体减去专家后剩下的一到四份档案
 */
export function train(donations: Contribution[]): CohortModel {
  const donors = donations.map((d) => d.id)
  unique(donors)
  for (const d of donations) {
    check(d?.schema === 'contribution.1')
    validateCells(d.cells)
  }
  const cells = aggregate(donations)
  const experts: Record<string, Cells> = {}
  check(Object.keys(cells).length, '同一类任务和方案需要至少五份不同档案的贡献')
  for (const family of FAMILIES) {
    const groups: Contribution[][] = ARMS.map(() => [])
    for (const d of donations) {
      const arm = preferred(d.cells, family)
      if (arm != null) groups[arm].push(d)
    }
    const candidates: Cells[] = groups.map((group) => (group.length >= MINIMUM ? aggregate(group, family) : {}))
    // 不能用总体减去专家的办法暴露剩下的一到四份档案：把发布的最小一组也去掉
    for (const [k, cell] of Object.entries(cells)) {
      if (!k.startsWith(family + '/')) continue
      for (const h of HEADS) {
        if (!cell[h]) continue
        const parts = candidates.filter((c) => c[k]?.[h]).sort((a, b) => a[k][h]![1] - b[k][h]![1])
        const left = cell[h]![1] - parts.reduce((n, c) => n + c[k][h]![1], 0)
        if (left > 0 && left < MINIMUM) {
          if (h === 'start') delete parts[0][k]
          else delete parts[0][k][h]
        }
      }
    }
    const usable = candidates.map((c, i) => [cellKey(family, i), c] as const).filter(([k, c]) => c[k] && Object.keys(c).length >= 2)
    if (usable.length >= 2) Object.assign(experts, Object.fromEntries(usable))
  }
  return { schema: 'cohort.2', donors: donors.sort(), cells, experts }
}

/**
 * 校验导入的群体包（I02、I05）。认 cohort.1（只有总体）和 cohort.2（带专家）；
 * 含有本档案自己贡献的包拒收（不能把自己的数据回灌进来当成别人的经验）
 */
export function validate(data: unknown, own: string | null): CohortModel {
  const d = data as CohortModel
  const modern = d?.schema === 'cohort.2'
  check((modern || d?.schema === 'cohort.1') && Object.keys(d).every((k) => ['schema', 'donors', 'cells'].includes(k) || (modern && k === 'experts')))
  unique(d.donors)
  check(!own || !d.donors.includes(own), '这个群体包里有本档案自己的贡献，请排除后重新汇总')
  validateCells(d.cells, true, d.donors.length)
  if (modern) {
    check(d.experts && typeof d.experts === 'object' && !Array.isArray(d.experts))
    const used: Record<string, Partial<Record<string, number>>> = {}
    const sizes: Record<string, number> = {}
    const counts: Record<string, number> = {}
    for (const [name, cells] of Object.entries(d.experts!)) {
      validateCells(cells, true, d.donors.length)
      check(Object.hasOwn(cells, name) && Object.keys(cells).length >= 2)
      const family = name.split('/')[0]
      const size = cells[name].start![1]
      counts[family] = (counts[family] ?? 0) + 1
      sizes[family] = (sizes[family] ?? 0) + size
      check(sizes[family] <= d.donors.length)
      for (const [k, cell] of Object.entries(cells)) {
        check(k.startsWith(family + '/') && cell.start![1] <= size)
        for (const [h, [, n]] of Object.entries(cell) as [HeadName, Pair][]) {
          const total = (used[k] ??= {})
          total[h] = (total[h] ?? 0) + n
          check(total[h]! <= (d.cells[k]?.[h]?.[1] ?? -Infinity))
        }
      }
    }
    check(Object.values(counts).every((n) => n >= 2))
    for (const [k, cell] of Object.entries(used))
      for (const [h, n] of Object.entries(cell)) {
        const left = d.cells[k][h as HeadName]![1] - n!
        check(!left || left >= MINIMUM)
      }
  }
  return d
}

/** 只用总体统计（V2 主线；0.7 的研究流程也锁定用这个）：十个方案各自的单元 */
export function lookup(model: Pick<CohortModel, 'cells'> | null | undefined, family: string): Prior | null {
  if (!model) return null
  return ARMS.map((_, i) => model.cells[cellKey(family, i)] ?? null)
}

/** 相对“什么都不知道”的 Brier 增益取指数。缺结果的不进观察，缺预测的不得分（I06） */
function fit(cells: Prior, head: HeadName, m: FamilyModel | undefined) {
  let gain = 0
  let overlap = 0
  for (const [i, [arm, y]] of (m?.[head]?.observations ?? []).entries()) {
    const p = cells[arm]?.[head]?.[0]
    if (p == null) continue
    gain += 0.85 ** i * (0.25 - (p - y) ** 2)
    overlap++
  }
  return { support: Math.exp(4 * gain), overlap }
}

/**
 * 按近期表现给总体和各专家分权重（I05、I06，V2 0.8 起）。
 * 专家要和本人近期的记录有可比的样本（overlap）才参与，不按用户自己选的标签硬分组。
 * 旧的 cohort.1 没有专家，只有总体一路，匹配度仍按近期表现算
 */
export function match(model: CohortModel | null | undefined, family: string, m: FamilyModel | undefined): Prior | null {
  const global = lookup(model, family)
  if (!global) return null
  type Source = { arm: number | null; cells: Prior; fit?: Record<HeadName, { support: number; overlap: number }> }
  const sources: Source[] = [{ arm: null, cells: global }]
  for (const arm of ARMS.keys()) {
    const cells = model!.experts?.[cellKey(family, arm)]
    if (cells) sources.push({ arm, cells: lookup({ cells }, family)! })
  }
  for (const source of sources) {
    source.fit = Object.fromEntries(HEADS.map((h) => [h, fit(source.cells, h, m)])) as Source['fit']
  }
  return global.map((cell, i) => {
    if (!cell) return null
    const result: PriorCell = { trust: {}, experts: [] }
    for (const h of HEADS) {
      if (!cell[h]) continue
      const eligible = sources.filter((s) => s.arm === null || (s.cells[i]?.[h] && s.fit!.start.overlap))
      // 总体和各专家平分先验；启动结果决定三项的路由，另两项再各自核对匹配，缺的标签不补
      let total = 0
      let sum = 0
      let base = 0
      const weights = eligible.map((s) => {
        const prior = s.arm === null ? 1 : 1 / (eligible.length - 1)
        const route = prior * s.fit!.start.support
        const w = h === 'start' ? route : route * s.fit![h].support
        base += h === 'start' ? prior : route
        total += w
        sum += w * s.cells[i]![h]![0]
        return w
      })
      result[h] = [sum / total, cell[h]![1]]
      result.trust![h] = Math.min(1, total / base)
      if (h === 'start') result.experts = eligible.slice(1).map((s, j) => ({ arm: s.arm!, share: weights[j + 1] / total }))
    }
    return result
  })
}

/** 个人估计和群体估计按权重混合（I03）：贡献人数越多权重越大、个人记录越多越小，有匹配度时再乘匹配度 */
export function blend(personal: number, cell: PriorCell | null | undefined, head: HeadName, n: number) {
  if (!cell?.[head]) return { value: personal, weight: 0 }
  const [p, people] = cell[head]!
  const weight = ((Math.min(0.85, people / (people + 2)) * 6) / (6 + n)) * (cell.trust?.[head] ?? 1)
  return { value: personal * (1 - weight) + p * weight, weight }
}

/** 群体包的短指纹（写进决策快照：回看时知道当时用的是哪一个包，I07） */
export function fingerprint(model: CohortModel) {
  const text = JSON.stringify([model.schema, model.donors])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${model.schema === 'cohort.2' ? 'c2' : 'c1'}-${h.toString(16).padStart(8, '0')}`
}

/** 群体包的概况（设置页显示用） */
export function summary(model: CohortModel) {
  return { donors: model.donors.length, cells: Object.keys(model.cells).length, experts: Object.keys(model.experts ?? {}).length, schema: model.schema }
}
