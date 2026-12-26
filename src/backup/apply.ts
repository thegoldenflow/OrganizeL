import type { Activity, AppState } from '../data/types'
import { CoachLog, type KV } from '../coach/log'
import { readSettings } from '../coach/recorder'
import { readRoundData } from '../coach/session'
import { readDonor, type StoredCohort } from '../coach/cohortStore'
import { DIRECTORY_KEY, randomId, readDirectory, wipePrefix, type Directory, type LocalProfile } from '../coach/profiles'
import { readResearch } from '../research/store'
import { readLedger } from '../lib/remind'
import { localKeyBase } from '../lib/account'
import { BackupError, digest, type Incoming, type ProfileData, type SourceScope } from './format'
import { NOTHING } from './fields'

/*
 * 备份写进、读出这台设备的存储（P7，L09–L11）。只动本机档案：恢复从来不写账号、不连服务器。
 *
 * 恢复成新档案（默认）：每份数据换一个新的档案编号，名字重了就加序号；先把全部记录写进去、读回来核对，
 * 最后才写一次档案目录（那一次写入就是“生效”）。中途任何一步失败，已经写进去的键全部删掉，现有档案一个都不碰。
 *
 * 覆盖当前档案（只在本机档案、备份里只有一个档案时，并且本人明确选了覆盖）：
 *   1. 新内容写到一个新编号下（临时空间），读回来核对
 *   2. 记下旧副本（旧编号的数据原封不动留着，可以退回）
 *   3. 写一次档案目录，把当前档案换成新编号（原子切换：要么还是旧的，要么全是新的）
 *   4. 再核对一次；不对就写回旧目录、删掉新编号的键，并复核原档的摘要和待发记录没变
 *
 * 导入批次记在 nextstep-local-restores（不放进档案目录：旧版本页面重写目录时会丢掉不认识的字段）：
 * 来源档案、原编号 → 新编号，同一份备份恢复过、目标档案还在就不再恢复一次。
 */

export const RESTORES_KEY = 'nextstep-local-restores'

export interface ImportRecord {
  batch: string
  /** 备份文件里的编号 */
  file: string
  at: string
  mode: 'new' | 'overwrite'
  profiles: { from: string; scope: SourceScope; to: string; name: string }[]
}
/** 覆盖时留下的旧副本：数据还在旧编号下，可以退回 */
export interface Retired {
  id: string
  name: string
  at: string
  batch: string
  /** 换成了哪个编号 */
  by: string
}
export interface RestoreLog {
  v: 1
  imports: ImportRecord[]
  retired: Retired[]
}

export function readRestores(kv: Pick<KV, 'getItem'>): RestoreLog {
  try {
    const v = JSON.parse(kv.getItem(RESTORES_KEY) ?? 'null') as RestoreLog | null
    if (v && v.v === 1 && Array.isArray(v.imports) && Array.isArray(v.retired)) return v
  } catch {
    /* 坏了当没有 */
  }
  return { v: 1, imports: [], retired: [] }
}
const writeRestores = (kv: Pick<KV, 'setItem'>, l: RestoreLog) => kv.setItem(RESTORES_KEY, JSON.stringify(l))
/** 退回时把批次记录恢复成原样（原来没有这个键就删掉） */
function putBack(kv: KV, key: string, raw: string | null) {
  try {
    if (raw === null) kv.removeItem(key)
    else kv.setItem(key, raw)
  } catch {
    /* 写不回去：目录没改，多出来的记录指向不在目录里的档案，不影响 */
  }
}

function isQuota(e: unknown) {
  const err = e as { name?: string; code?: number; message?: string }
  return err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err?.code === 22 || err?.code === 1014 || /quota/i.test(err?.message ?? '')
}

/* ---------------- 读出一个档案（备份用） ---------------- */

const parse = <T>(raw: string | null): T | null => {
  try {
    return JSON.parse(raw ?? 'null') as T | null
  } catch {
    return null
  }
}

/**
 * 读一个身份在这台设备上的全部数据。base 是这个身份的存储键前缀（nextstep-p<编号>-v1 或 nextstep-u<id>-v1）。
 * 当前打开的档案传 live：用页面内存里最新的任务和陪跑记录（存储里可能还差最后一次防抖保存）
 */
export function collect(kv: KV, base: string, o: { local: boolean; live?: { state: AppState; coach?: ProfileData['coach'] } } = { local: true }): ProfileData {
  const research = readResearch(kv, `${base}-research`)
  const remindRaw = kv.getItem(`${base}-plan-remind`)
  const cohortRaw = parse<StoredCohort>(kv.getItem(`${base}-cohort`))
  const activity = o.local ? parse<Activity[]>(kv.getItem(`${base}-activity-local`)) : null
  return {
    state: o.live?.state ?? parse<AppState>(kv.getItem(base)),
    coach: o.live?.coach ?? new CoachLog(kv, `${base}-coach`, 'backup').all(),
    round: { ...readRoundData(kv, `${base}-round`), rev: 0 },
    settings: readSettings(kv, `${base}-coach-settings`),
    cohort: cohortRaw && cohortRaw.v === 1 ? cohortRaw : null,
    donor: readDonor(kv, `${base}-cohort-donor`),
    research: research.pairs.length || research.trial || research.pausedNew ? research : null,
    remind: remindRaw === null ? null : readLedger(remindRaw),
    activity: Array.isArray(activity) ? activity : [],
  }
}

/* ---------------- 写进一个新编号 ---------------- */

/** 把一个档案的数据写到 nextstep-p<id>-v1 下，返回写了哪些键（失败时调用方按这个删） */
export function writeProfile(kv: KV, id: string, d: ProfileData, now: Date, written: string[]) {
  const base = localKeyBase(id)
  const put = (key: string, value: string) => {
    written.push(key)
    kv.setItem(key, value)
  }
  if (d.state) put(base, JSON.stringify(d.state))
  // 陪跑记录放进一段“已关闭”的段：打开这个档案的页面会把它并进自己那一段（coach/log.ts）
  if (d.coach.length) put(`${base}-coach-seg-restore`, JSON.stringify({ v: 1, page: 'restore', epoch: '0', hb: now.toISOString(), closed: true, events: d.coach }))
  if (d.round.queue.length || Object.keys(d.round.drafts).length) put(`${base}-round`, JSON.stringify(d.round))
  put(`${base}-coach-settings`, JSON.stringify(d.settings))
  if (d.cohort) put(`${base}-cohort`, JSON.stringify(d.cohort))
  if (d.donor) put(`${base}-cohort-donor`, d.donor)
  if (d.research && (d.research.pairs.length || d.research.trial || d.research.pausedNew)) put(`${base}-research`, JSON.stringify(d.research))
  if (d.remind) put(`${base}-plan-remind`, JSON.stringify(d.remind))
  if (d.activity.length) put(`${base}-activity-local`, JSON.stringify(d.activity))
  // 恢复来的档案不是第一次用：不再弹新手引导
  if (d.state?.tasks.length) put(`${base}-onboarded`, '1')
}

/** 读回刚写进去的（本机档案），用来核对 */
export function readBack(kv: KV, id: string): ProfileData {
  return collect(kv, localKeyBase(id), { local: true })
}

/** 核对用的摘要：只比恢复写进去的那几项（读回时设置会补上默认值，两边都走同一套读法） */
export function summaryOf(kv: KV, id: string) {
  return digest(readBack(kv, id))
}

function rollback(kv: KV, keys: string[]) {
  for (const k of keys) {
    try {
      kv.removeItem(k)
    } catch {
      /* 删不掉的留着：不在目录里，页面看不到 */
    }
  }
}

/** 同一台设备上不重名：重了加“ 2”“ 3”。名字最多 16 个字 */
export function freeName(name: string, taken: string[]) {
  const base = [...name.trim()].slice(0, 16).join('') || '恢复的档案'
  let label = base
  for (let n = 2; taken.includes(label); n++) label = `${[...base].slice(0, 12).join('')} ${n}`
  return label
}

export class DuplicateRestore extends BackupError {
  names: string[]
  ids: string[]
  constructor(names: string[], ids: string[]) {
    super(`这份备份已经恢复过（档案“${names.join('”“')}”），没有再恢复一次。`)
    this.names = names
    this.ids = ids
  }
}

/** 这份备份以前恢复过、恢复出来的档案还在吗 */
export function restoredBefore(kv: KV, fileId: string): { names: string[]; ids: string[] } | null {
  const people = readDirectory(kv).people
  const hits = readRestores(kv)
    .imports.filter((r) => r.file === fileId)
    .flatMap((r) => r.profiles.map((p) => p.to))
    .map((to) => people.find((p) => p.id === to))
    .filter((p): p is LocalProfile => !!p)
  return hits.length ? { names: hits.map((p) => p.name), ids: hits.map((p) => p.id) } : null
}

export interface RestoreOpts {
  now?: Date
  /** 测试用：生成编号 */
  newId?: () => string
}

/**
 * 恢复成新档案（默认）。返回新档案的编号（和备份里的顺序一样）。
 * 失败时一个键都不留，现有档案（包括同名的）都不动
 */
export function restoreAsNew(kv: KV, incoming: Incoming, o: RestoreOpts = {}): string[] {
  const now = o.now ?? new Date()
  const newId = o.newId ?? (() => randomId())
  const before = restoredBefore(kv, incoming.id)
  if (before) throw new DuplicateRestore(before.names, before.ids)
  const dir = readDirectory(kv)
  const roster = [...dir.people]
  const written: string[] = []
  const added: LocalProfile[] = []
  const log = readRestores(kv)
  const logRaw = kv.getItem(RESTORES_KEY)
  const batch = `b-${now.getTime().toString(36)}-${randomId(6)}`
  try {
    for (const p of incoming.profiles) {
      const id = newId()
      writeProfile(kv, id, p.data, now, written)
      // 读回来核对：内容和校验后的一致才算写好了
      if (summaryOf(kv, id) !== expectedDigest(p.data, now)) throw new BackupError(`写进去的内容和备份对不上，${NOTHING}`)
      const profile: LocalProfile = { id, name: freeName(p.name, roster.map((x) => x.name)), createdAt: now.toISOString() }
      roster.push(profile)
      added.push(profile)
    }
    const record: ImportRecord = {
      batch,
      file: incoming.id,
      at: now.toISOString(),
      mode: 'new',
      profiles: incoming.profiles.map((p, i) => ({ from: p.source.id, scope: p.source.scope, to: added[i].id, name: added[i].name })),
    }
    written.push(RESTORES_KEY)
    writeRestores(kv, { ...log, imports: [...log.imports, record] })
    // 生效：写一次目录
    kv.setItem(DIRECTORY_KEY, JSON.stringify({ ...dir, people: roster } satisfies Directory))
  } catch (e) {
    rollback(kv, written.filter((k) => k !== RESTORES_KEY))
    if (written.includes(RESTORES_KEY)) putBack(kv, RESTORES_KEY, logRaw)
    if (e instanceof BackupError) throw e
    throw new BackupError(isQuota(e) ? `浏览器存储空间不足，${NOTHING}可以先清理别的档案或浏览器数据再试。` : `写入失败（${(e as Error)?.message ?? e}），${NOTHING}`)
  }
  return added.map((p) => p.id)
}

/** 写进存储再读回来时，数据会经过同样的读法：按同样的读法算一份期望的摘要 */
function expectedDigest(d: ProfileData, now: Date) {
  const mem = new Map<string, string>()
  const kv: KV = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, v),
    removeItem: (k) => void mem.delete(k),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size
    },
  }
  writeProfile(kv, 'check', d, now, [])
  return digest(collect(kv, localKeyBase('check'), { local: true }))
}

export interface OverwriteResult {
  /** 换上的新编号（页面要重新打开它） */
  id: string
  /** 旧副本的编号（可以退回） */
  retired: string
}

export interface SwitchCheck {
  /** 测试用：切换之后的核对（返回 false 模拟核对失败） */
  verify?: (kv: KV, id: string) => boolean
}

/** 原档的摘要和待发记录：覆盖失败退回后要和覆盖前一模一样 */
export function originalState(kv: KV, id: string) {
  const base = localKeyBase(id)
  return { digest: digest(collect(kv, base, { local: true })), queue: kv.getItem(`${base}-activity-local`) ?? '' }
}

/**
 * 明确覆盖当前档案（本机档案、备份里只有一个档案）。旧数据留在旧编号下作为能核对的旧副本，可以退回。
 * 核对失败时退回旧目录，抛出 BackupError（原档、待发记录都不变）
 */
export function overwriteCurrent(kv: KV, currentId: string, incoming: Incoming, o: RestoreOpts & SwitchCheck = {}): OverwriteResult {
  if (incoming.profiles.length !== 1) throw new BackupError(`这份备份有 ${incoming.profiles.length} 个档案，只能恢复成新档案。${NOTHING}`)
  const now = o.now ?? new Date()
  const dir = readDirectory(kv)
  const current = dir.people.find((p) => p.id === currentId)
  if (!current) throw new BackupError(`只能覆盖这台设备上的本机档案。${NOTHING}`)
  const p = incoming.profiles[0]
  const id = (o.newId ?? (() => randomId()))()
  const written: string[] = []
  const log = readRestores(kv)
  const logRaw = kv.getItem(RESTORES_KEY)
  const dirRaw = kv.getItem(DIRECTORY_KEY)
  const before = originalState(kv, currentId)
  const batch = `b-${now.getTime().toString(36)}-${randomId(6)}`
  // 1. 先在新编号下（临时空间）写好、读回核对
  try {
    writeProfile(kv, id, p.data, now, written)
    if (summaryOf(kv, id) !== expectedDigest(p.data, now)) throw new BackupError(`写进去的内容和备份对不上，${NOTHING}`)
  } catch (e) {
    rollback(kv, written)
    if (e instanceof BackupError) throw e
    throw new BackupError(isQuota(e) ? `浏览器存储空间不足，${NOTHING}原来的档案没有改动。` : `写入失败，${NOTHING}原来的档案没有改动。`)
  }
  // 2. 记下旧副本和导入批次，3. 写一次目录切换
  const nextLog: RestoreLog = {
    v: 1,
    imports: [...log.imports, { batch, file: incoming.id, at: now.toISOString(), mode: 'overwrite', profiles: [{ from: p.source.id, scope: p.source.scope, to: id, name: current.name }] }],
    retired: [...log.retired, { id: currentId, name: current.name, at: now.toISOString(), batch, by: id }],
  }
  const nextDir: Directory = { ...dir, people: dir.people.map((x) => (x.id === currentId ? { id, name: current.name, createdAt: now.toISOString() } : x)) }
  let switched = false
  try {
    writeRestores(kv, nextLog)
    kv.setItem(DIRECTORY_KEY, JSON.stringify(nextDir))
    switched = true
    // 4. 切换后再核对：目录里是新编号、新编号的内容和备份一致
    const after = readDirectory(kv)
    const ok =
      after.people.some((x) => x.id === id) &&
      !after.people.some((x) => x.id === currentId) &&
      summaryOf(kv, id) === expectedDigest(p.data, now) &&
      (o.verify ? o.verify(kv, id) : true)
    if (!ok) throw new BackupError('切换后核对没通过')
  } catch (e) {
    // 退回旧索引：旧目录、旧批次记录，删掉新编号的键；旧编号的数据从头到尾没动过
    putBack(kv, DIRECTORY_KEY, dirRaw)
    putBack(kv, RESTORES_KEY, logRaw)
    rollback(kv, written)
    const back = originalState(kv, currentId)
    const intact = back.digest === before.digest && back.queue === before.queue
    throw new BackupError(
      `${switched ? '切换后核对没通过，已经退回原来的档案' : isQuota(e) ? '浏览器存储空间不足' : '切换没有完成'}，${NOTHING}${intact ? '原来的档案和待发记录都核对过，没有变化。' : '请到“备份与恢复”里查看旧副本。'}`,
    )
  }
  return { id, retired: currentId }
}

/** 退回覆盖前的旧副本：目录里换回旧编号；覆盖后的那份也留作旧副本（可以再换回来） */
export function undoOverwrite(kv: KV, retiredId: string, now = new Date()): string {
  const log = readRestores(kv)
  const r = log.retired.find((x) => x.id === retiredId)
  if (!r) throw new BackupError('找不到这个旧副本')
  const dir = readDirectory(kv)
  const live = dir.people.find((p) => p.id === r.by)
  if (!live) throw new BackupError('覆盖后的档案已经不在了，不能退回')
  const nextLog: RestoreLog = {
    ...log,
    retired: [...log.retired.filter((x) => x.id !== retiredId), { id: live.id, name: live.name, at: now.toISOString(), batch: r.batch, by: r.id }],
  }
  writeRestores(kv, nextLog)
  kv.setItem(DIRECTORY_KEY, JSON.stringify({ ...dir, people: dir.people.map((p) => (p.id === live.id ? { id: r.id, name: live.name, createdAt: now.toISOString() } : p)) }))
  return r.id
}

/** 删掉一个旧副本（本人确认后）：只删这个旧编号的键 */
export function dropRetired(kv: KV, retiredId: string) {
  const log = readRestores(kv)
  if (!log.retired.some((x) => x.id === retiredId)) return 0
  if (readDirectory(kv).people.some((p) => p.id === retiredId)) throw new BackupError('这个档案正在用，不能当旧副本删掉')
  const n = wipePrefix(kv, localKeyBase(retiredId))
  writeRestores(kv, { ...log, retired: log.retired.filter((x) => x.id !== retiredId) })
  return n
}

/** 当前档案有没有覆盖前留下的旧副本（设置页显示“退回”用） */
export const retiredFor = (kv: KV, liveId: string) => readRestores(kv).retired.filter((r) => r.by === liveId)
