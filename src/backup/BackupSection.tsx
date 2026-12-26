import { useRef, useState } from 'react'
import { Archive } from 'lucide-react'
import { Button, SectionHeader } from '../components/ui'
import { useApp } from '../state/store'
import { localKeyBase, rememberLocalProfile, storageKey } from '../lib/account'
import { relativeTime } from '../lib/dates'
import { downloadFile } from '../lib/plan'
import { readDirectory } from '../coach/profiles'
import type { KV } from '../coach/log'
import { saveState } from '../data/seed'
import { backupName, BackupError, CONTAINS, EXCLUDES, MAX_CHARS, packFile, unpack, type BackupProfile, type Incoming } from './format'
import { collect, DuplicateRestore, dropRetired, overwriteCurrent, restoreAsNew, restoredBefore, retiredFor, undoOverwrite } from './apply'
import { fileMode } from '../lib/runtime'

/*
 * 档案与数据里的“备份与恢复”（P7，L09–L11）。
 *   - 备份当前档案（账号、本机档案都可以；演示账号不行）；本机档案有两个以上时可以备份全部本机档案
 *   - 从备份恢复：先校验、预览数量和会改掉的东西，默认恢复成新档案；本机档案、单档案的备份可以明确覆盖当前档案，
 *     覆盖前的内容留作旧副本，可以退回
 *   - 恢复只写这台设备的本机档案，不连服务器；密钥、发送许可、通知权限都不会带过来
 */

const card = 'rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const kv = () => localStorage as KV

function when(iso: string | null) {
  return iso ? relativeTime(iso) : ''
}

export function BackupSection() {
  const { state, identity, coach, showToast } = useApp()
  const demo = identity.scope === 'demo'
  const local = identity.scope === 'local'
  const [error, setError] = useState('')
  const [warn, setWarn] = useState('')
  const [incoming, setIncoming] = useState<Incoming | null>(null)
  const [dup, setDup] = useState<{ names: string[]; ids: string[] } | null>(null)
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const [done, setDone] = useState<{ ids: string[]; names: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [dropAsk, setDropAsk] = useState<string | null>(null)
  const [, setTick] = useState(0)
  const picker = useRef<HTMLInputElement>(null)
  const people = local ? readDirectory(kv()).people : []
  const lastAt = localStorage.getItem(storageKey('backup-at'))
  const retired = local ? retiredFor(kv(), identity.profile) : []

  const reset = () => {
    setIncoming(null)
    setDup(null)
    setConfirmOverwrite(false)
    setError('')
  }

  /** 正在打开的档案：用页面内存里最新的任务和陪跑记录 */
  const currentProfile = (): BackupProfile => ({
    name: identity.label,
    source: local ? { scope: 'local', id: identity.profile } : { scope: 'account', id: identity.space },
    data: collect(kv(), storageKey(), { local, live: { state, coach: coach.events } }),
  })

  const doBackup = (all: boolean) => {
    setError('')
    setWarn('')
    reset()
    const now = new Date()
    const list: BackupProfile[] = all
      ? readDirectory(kv()).people.map((p) =>
          p.id === identity.profile ? currentProfile() : { name: p.name, source: { scope: 'local', id: p.id }, data: collect(kv(), localKeyBase(p.id), { local: true }) },
        )
      : [currentProfile()]
    const text = JSON.stringify(packFile(list, now, crypto.randomUUID()))
    // 自检：用恢复时的同一套校验读一遍。读不过也照样给文件（这是本人的数据），但先说明
    try {
      unpack(text, now.getTime())
    } catch (e) {
      setWarn(`这份备份自检没通过：${e instanceof Error ? e.message : String(e)} 文件照样下载了，但恢复时可能被拒收。`)
    }
    downloadFile(backupName(all ? '全部本机档案' : identity.label, now), text, 'application/json')
    try {
      const at = now.toISOString()
      if (all) for (const p of list) localStorage.setItem(`${p.source.scope === 'local' ? localKeyBase(p.source.id) : storageKey()}-backup-at`, at)
      else localStorage.setItem(storageKey('backup-at'), at)
    } catch {
      /* 记不下“上次备份”的时间也不影响备份本身 */
    }
    setTick((n) => n + 1)
    showToast(all ? `已备份 ${list.length} 个本机档案，文件交给浏览器下载了` : '备份已交给浏览器下载')
  }

  const pick = async (file: File | undefined) => {
    reset()
    setDone(null)
    if (!file) return
    try {
      if (file.size > MAX_CHARS * 2) throw new BackupError('文件太大，不像是 NextStep 的备份，没有恢复任何数据。')
      const inc = unpack(await file.text(), Date.now())
      setDup(restoredBefore(kv(), inc.id))
      setIncoming(inc)
    } catch (e) {
      setError(e instanceof BackupError ? e.message : '文件读不出来，没有恢复任何数据。')
    }
  }

  const open = (id: string) => {
    coach.closePage()
    rememberLocalProfile(id)
    location.reload()
  }

  const asNew = () => {
    if (!incoming) return
    setBusy(true)
    try {
      const ids = restoreAsNew(kv(), incoming)
      const roster = readDirectory(kv()).people
      setDone({ ids, names: ids.map((id) => roster.find((p) => p.id === id)?.name ?? '') })
      setIncoming(null)
      setError('')
    } catch (e) {
      if (e instanceof DuplicateRestore) setDup({ names: e.names, ids: e.ids })
      setError(e instanceof Error ? e.message : '没有恢复任何数据。')
    } finally {
      setBusy(false)
    }
  }

  const overwrite = () => {
    if (!incoming || !local) return
    setBusy(true)
    try {
      // 先把页面内存里最新的任务存进当前档案的键：旧副本是完整的
      saveState(state)
      const r = overwriteCurrent(kv(), identity.profile, incoming)
      showToast('已覆盖当前档案，正在重新打开；覆盖前的内容留作旧副本')
      open(r.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '没有恢复任何数据。')
      setBusy(false)
    }
  }

  const exportedAgo = incoming ? when(incoming.exportedAt) : ''
  const single = incoming?.profiles.length === 1

  return (
    <section aria-labelledby="backup-title" className={card}>
      <SectionHeader
        title={
          <span id="backup-title" className="flex items-center gap-2">
            <Archive size={16} aria-hidden className="text-accent" />
            备份与恢复
          </span>
        }
        hint="清除浏览器数据、换浏览器或换电脑之前，先存一份备份。恢复只写这台设备上的本机档案，不连服务器。"
      />
      {demo ? (
        <p className="text-[13px] leading-relaxed text-muted">演示账号是大家共用的虚构示例，不能备份，也不能把备份恢复进来。</p>
      ) : (
        <>
          <div className="rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
            <p>
              文件里有：{CONTAINS.join('、')}。
            </p>
            <p className="mt-1">不带：{EXCLUDES.join('、')}。恢复后要重新确认发送许可、重新允许通知。</p>
            <p className="mt-1 font-medium text-ink">文件没有加密，含任务和草稿原文，请当敏感数据保管。它不是研究摘要或群体摘要，不要发给研究者或汇总的人。</p>
            {fileMode() && <p className="mt-1">你是直接打开的本地文件：有的浏览器按文件位置分开存数据，移动、改名这个文件或换浏览器之前，先备份。</p>}
            <p className="mt-1 text-muted">{lastAt ? `当前档案上次备份：${when(lastAt)}` : '当前档案还没有备份过。'}</p>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="soft" onClick={() => doBackup(false)}>
              备份当前档案
            </Button>
            {local && people.length > 1 && (
              <Button size="sm" variant="secondary" onClick={() => doBackup(true)}>
                备份全部本机档案（{people.length} 个）
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => picker.current?.click()}>
              从备份恢复
            </Button>
            <input
              ref={picker}
              type="file"
              accept=".json,application/json"
              aria-label="选择备份文件"
              className="sr-only"
              tabIndex={-1}
              onChange={(e) => {
                void pick(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
          {warn && <p className="mt-2 text-[13px] leading-relaxed text-danger">{warn}</p>}
          {error && (
            <p role="alert" className="mt-3 rounded-xl border border-danger/30 bg-danger/5 p-3 text-[13px] leading-relaxed text-danger">
              {error}
            </p>
          )}
          {dup && (
            <div className="mt-3 rounded-xl border border-line p-3 text-[13px] leading-relaxed text-ink-2">
              <p>这份备份以前恢复过，是档案“{dup.names.join('”“')}”。同一份备份不再恢复第二次，免得记录翻倍。</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {dup.ids[0] !== identity.profile && (
                  <Button size="sm" variant="soft" onClick={() => open(dup.ids[0])}>
                    打开“{dup.names[0]}”
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={reset}>
                  知道了
                </Button>
              </div>
            </div>
          )}
          {incoming && !dup && (
            <div role="dialog" aria-labelledby="restore-title" className="mt-3 animate-rise rounded-xl border border-accent/25 bg-accent-softer p-4 text-[13px] leading-relaxed text-ink-2">
              <h3 id="restore-title" className="text-[14px] font-semibold text-ink">
                从备份恢复
              </h3>
              <p className="mt-1 text-muted">导出于 {exportedAgo}，共 {incoming.profiles.length} 个档案。还没有写入任何东西。</p>
              <ul className="mt-2 space-y-2">
                {incoming.profiles.map((p, i) => (
                  <li key={i} className="rounded-lg bg-surface px-3 py-2">
                    <p className="font-medium text-ink">
                      {p.name}
                      <span className="ml-2 text-[12px] font-normal text-muted">{p.source.scope === 'local' ? '来自本机档案' : '来自账号在一台设备上的副本'}</span>
                    </p>
                    <p className="mt-0.5">
                      任务 {p.counts.tasks} · 草稿 {p.counts.drafts} · 预约 {p.counts.bookings} · 实验 {p.counts.experiments} · 陪跑 {p.counts.rounds} 轮 · 恢复时标为中断 {p.counts.interrupted}
                      {p.counts.cohort ? ' · 有群体包' : ''}
                    </p>
                    {p.notes.session && <p className="mt-0.5 text-muted">一件正在做的事会标为中断，写的内容留在这件事的草稿里。</p>}
                    {p.notes.interrupted > 0 && <p className="mt-0.5 text-muted">{p.notes.interrupted} 轮没结束的陪跑标为中断，不用于个人学习。</p>}
                    {p.notes.pairsCancelled > 0 && <p className="mt-0.5 text-muted">{p.notes.pairsCancelled} 组没做完的配对练习标为退出，不会重新分组；原来那台设备上的照旧由它负责。</p>}
                    {p.notes.trialHalted && <p className="mt-0.5 text-muted">十六天计划还没做完，这份副本里会停止。要继续，请回到原来的浏览器。</p>}
                    {p.notes.trialHeld && <p className="mt-0.5 text-muted">十六天计划锁定的策略这个版本里没有：已有记录保留，不再自动干预。</p>}
                    {p.notes.remindersSettled > 0 && <p className="mt-0.5 text-muted">{p.notes.remindersSettled} 个已经到点的约定不再提醒（首页照常显示）。</p>}
                    {p.notes.orphans > 0 && <p className="mt-0.5 text-muted">{p.notes.orphans} 条记录找不到对应的事项或阶段，原样保留，不按标题去合并。</p>}
                  </li>
                ))}
              </ul>
              <p className="mt-2">
                {incoming.profiles.length > 1 ? '每份都会成为新的本机档案，' : '会成为一个新的本机档案，'}
                名字重了自动加序号，现有档案和账号都不变。
              </p>
              {confirmOverwrite ? (
                <div className="mt-3 rounded-lg border border-danger/30 bg-surface p-3">
                  <p className="text-ink">覆盖后，“{identity.label}”会换成备份里的内容。现在的内容留作旧副本，可以在这里退回。</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={overwrite}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-danger px-3 text-[13px] font-medium text-white hover:bg-danger-hover disabled:opacity-45 touch:h-11"
                    >
                      确认覆盖
                    </button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmOverwrite(false)}>
                      不覆盖了
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" disabled={busy} onClick={asNew}>
                    恢复成新档案
                  </Button>
                  {local && single && (
                    <Button size="sm" variant="secondary" onClick={() => setConfirmOverwrite(true)}>
                      覆盖当前档案…
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={reset}>
                    取消
                  </Button>
                </div>
              )}
            </div>
          )}
          {done && (
            <div role="status" className="mt-3 rounded-xl border border-line p-3 text-[13px] leading-relaxed text-ink-2">
              <p>已恢复成本机档案“{done.names.join('”“')}”。只在这台设备的这个浏览器里，没有密码。</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="soft" onClick={() => open(done.ids[0])}>
                  打开“{done.names[0]}”
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDone(null)}>
                  留在这里
                </Button>
              </div>
            </div>
          )}
          {retired.length > 0 && (
            <div className="mt-3 rounded-xl border border-line p-3 text-[13px] leading-relaxed text-ink-2">
              <h3 className="text-[14px] font-semibold text-ink">覆盖前的旧副本</h3>
              <ul className="mt-1 space-y-2">
                {retired.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1">“{r.name}” · {when(r.at)}被覆盖</span>
                    <Button
                      size="sm"
                      variant="soft"
                      onClick={() => {
                        saveState(state)
                        const id = undoOverwrite(kv(), r.id)
                        showToast('已退回覆盖前的内容，正在重新打开')
                        open(id)
                      }}
                    >
                      退回到这份
                    </Button>
                    {dropAsk === r.id ? (
                      <>
                        <span className="text-danger">删掉后不能再退回。</span>
                        <button
                          type="button"
                          onClick={() => {
                            dropRetired(kv(), r.id)
                            setDropAsk(null)
                            setTick((n) => n + 1)
                            showToast('旧副本已删除')
                          }}
                          className="inline-flex h-9 items-center rounded-lg bg-danger px-3 text-[13px] font-medium text-white hover:bg-danger-hover touch:h-11"
                        >
                          确认删除
                        </button>
                        <Button size="sm" variant="ghost" onClick={() => setDropAsk(null)}>
                          不删了
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setDropAsk(r.id)}>
                        删除旧副本
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  )
}
