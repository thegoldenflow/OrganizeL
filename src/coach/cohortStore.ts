import { CohortError, contribution, train, validate, type CohortModel, type Contribution } from './cohort'
import type { KV } from './log'
import type { Observation } from './model'

/*
 * 群体包和档案码在这台设备上的存法（P6，I01–I04）。都在当前身份的键下（lib/account.ts 的 storageKey）：
 *   <身份键>-cohort        导入的群体包（默认没有；“停用并移除”删掉这个键）
 *   <身份键>-cohort-donor  本档案的随机档案码（第一次导出摘要时生成，只用于去重和防回灌，和账号、名字无关）
 *
 * 不上传、不进任务快照、不随陪跑记录同步；清空当前档案时一起删掉。
 */

export interface StoredCohort {
  v: 1
  importedAt: string
  model: CohortModel
}

export function readCohort(kv: Pick<KV, 'getItem'>, key: string): CohortModel | null {
  try {
    const raw = JSON.parse(kv.getItem(key) ?? 'null') as StoredCohort | null
    if (!raw || raw.v !== 1) return null
    // 读出来再校验一次：存储被改坏、或者后来本档案的码出现在里面，都当没有
    return validate(raw.model, readDonor(kv, `${key}-donor`))
  } catch {
    return null
  }
}

export function writeCohort(kv: Pick<KV, 'setItem'>, key: string, model: CohortModel, now = new Date()) {
  const v: StoredCohort = { v: 1, importedAt: now.toISOString(), model }
  kv.setItem(key, JSON.stringify(v))
}

export function importedAt(kv: Pick<KV, 'getItem'>, key: string): string | null {
  try {
    return (JSON.parse(kv.getItem(key) ?? 'null') as StoredCohort | null)?.importedAt ?? null
  } catch {
    return null
  }
}

const DONOR_RE = /^[0-9a-f-]{36}$/
export function readDonor(kv: Pick<KV, 'getItem'>, key: string): string | null {
  const v = kv.getItem(key)
  return v && DONOR_RE.test(v) ? v : null
}

/** 本档案的档案码：没有就生成一个（只在本人选择导出摘要时调用） */
export function ensureDonor(kv: Pick<KV, 'getItem' | 'setItem'>, key: string, uuid: () => string = () => crypto.randomUUID()): string {
  const had = readDonor(kv, key)
  if (had) return had
  const id = uuid()
  kv.setItem(key, id)
  return id
}

/** 导出本人的训练摘要（I01）：只有档案码、类别、方案编号和三项结果的次数 */
export function exportContribution(observations: Observation[], donor: string): Contribution {
  return contribution(observations, donor)
}

/**
 * 导入的文件 → 群体包（I02）：一个文件可以是现成的群体包，也可以选好几份摘要当场汇总（每个单元至少五份不同档案）。
 * 本档案自己的摘要、含本档案贡献的群体包都拒收
 */
export function importFiles(files: unknown[], own: string | null): CohortModel {
  if (!files.length) throw new CohortError('没有选文件')
  if (files.length === 1 && (files[0] as { schema?: string })?.schema !== 'contribution.1') return validate(files[0], own)
  const list = files as Contribution[]
  if (own && list.some((d) => d?.id === own)) throw new CohortError('这里面有本档案自己的摘要，请去掉后再汇总')
  return validate(train(list), own)
}
