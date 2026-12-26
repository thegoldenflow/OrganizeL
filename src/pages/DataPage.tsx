import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { CloudUpload, Copy, FlaskConical, HardDrive, Sparkles, Trash2, UserRound, Users } from 'lucide-react'
import { Button, SectionHeader, cx } from '../components/ui'
import { useApp } from '../state/store'
import { rememberLocalProfile } from '../lib/account'
import { relativeTime } from '../lib/dates'
import { downloadFile, planAbsolute } from '../lib/plan'
import { notifyNote, upcoming } from '../lib/remind'
import { createProfile, nameProblem, readDirectory, renameProfile } from '../coach/profiles'
import { eligibility, EXCLUSION_LABEL } from '../coach/rounds'
import { MODE_LABEL, MODE_NOTE, MODES } from '../coach/modes'
import { ARMS, CAP_LABEL, CAPS, type Cap } from '../coach/adaptive'
import { choose, daily, type PolicyName } from '../coach/bandit'
import { contextOf, observationsOf, rebuild } from '../coach/model'
import { decisionReason } from '../coach/autopilot'
import { CohortError, lookup, match, summary as cohortSummary } from '../coach/cohort'
import { ensureDonor, exportContribution, importFiles, importedAt, readDonor } from '../coach/cohortStore'
import { storageKey } from '../lib/account'
import { mutate } from '../research/store'
import { dropPrior } from '../research/trial'
import { FAMILY_LABEL } from '../coach/category'
import { AutoExplain, useAutoAccept } from '../coach/AutoPanels'
import type { Exclusion } from '../coach/types'
import { BackupSection } from '../backup/BackupSection'
import { InstallSection } from '../pwa/InstallSection'

/*
 * 档案与数据：现在是谁、数据存在哪、陪跑记录怎么记、要不要同步到账号、冲突副本、清空当前档案。
 *   L04 本机档案的新建、改名、切换        L05 同步范围（默认只在本机）
 *   L06 冲突副本                         L07 / L02 哪些轮次能用于个人学习
 *   L13 清空当前档案（写明清除范围）
 *   C14 默认起步方式（本轮面板里单次切换不改它）  B01 首页“直接开始一件事”的开关
 *   H02/H07/H10 自适应陪跑：看过说明才能启用、帮助上限、随机探索，以及先只试算、不提示的预览
 *   P6：H12–H16 日常策略版本（默认主线，扩展是 V2 1.3）；I01–I04 群体参考（导出摘要、导入群体包、停用并移除）；
 *       研究与实验的入口（M03：日常入口保持简洁，实验从这里和行动回顾进入）
 *   P7：L09–L11 备份与恢复（backup/BackupSection.tsx）；L12 安装与离线（pwa/InstallSection.tsx）
 */

const card = 'rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const inputCls =
  'h-10 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10 touch:h-11'

export function DataPage() {
  const { identity, storage } = useApp()
  const kind = identity.scope === 'local' ? '本机档案' : identity.scope === 'demo' ? '演示账号' : '账号'
  const where =
    storage === 'device'
      ? '只存在这台设备的这个浏览器里，不上传。同一台设备上的人都能打开，没有密码。'
      : identity.scope === 'demo'
        ? '大家共用的虚构示例，随时可以重置。'
        : storage === 'db'
          ? '任务存在服务器上，换设备登录也在。'
          : '这次没连上服务器，改动先存在本机，连上后补存。'
  return (
    <div className="mx-auto w-full max-w-[820px]">
      <header className="mb-5">
        <h1 className="text-[26px] font-semibold tracking-tight">档案与数据</h1>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">现在用的是哪个档案、数据存在哪里，以及陪跑记录怎么记、要不要同步。</p>
      </header>
      <div className="space-y-6">
        <section aria-labelledby="who-title" className={card}>
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-ink">
              {identity.scope === 'local' ? <HardDrive size={18} aria-hidden /> : identity.scope === 'demo' ? <Sparkles size={18} aria-hidden /> : <UserRound size={18} aria-hidden />}
            </span>
            <div className="min-w-0">
              <h2 id="who-title" className="text-[15px] font-semibold text-ink">
                {kind}：<span className="break-all">{identity.label}</span>
              </h2>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{where}</p>
            </div>
          </div>
        </section>
        {identity.scope === 'local' && <LocalProfiles />}
        <StartPrefs />
        <AutoSection />
        <CohortSection />
        <RemindSection />
        <AiSection />
        <CoachRecords />
        <ResearchLink />
        <SyncSection />
        <ConflictSection />
        <BackupSection />
        <InstallSection />
        <ClearSection />
      </div>
    </div>
  )
}

/** 本机档案：切换、新建、改名（名字只用来显示，档案之间按编号分开存） */
function LocalProfiles() {
  const { identity, signOut, coach } = useApp()
  const [people, setPeople] = useState(() => readDirectory(localStorage).people)
  const [name, setName] = useState('')
  const [rename, setRename] = useState(identity.label)
  const [error, setError] = useState<{ where: 'new' | 'rename'; text: string } | null>(null)

  const switchTo = (id: string) => {
    // 先结束这个页面里的陪跑轮次，再整页换成另一个档案：内存里这个档案的东西全部丢掉
    coach.closePage()
    rememberLocalProfile(id)
    location.reload()
  }
  const create = (e: FormEvent) => {
    e.preventDefault()
    const problem = nameProblem(name, people)
    if (problem) return setError({ where: 'new', text: problem })
    try {
      const p = createProfile(localStorage, name)
      setPeople(readDirectory(localStorage).people)
      setName('')
      switchTo(p.id)
    } catch (err) {
      setError({ where: 'new', text: err instanceof Error ? err.message : '没建成' })
    }
  }
  const doRename = (e: FormEvent) => {
    e.preventDefault()
    try {
      renameProfile(localStorage, identity.profile, rename)
      // 名字只是显示用的，重新加载后各处都换成新名字；数据不动
      location.reload()
    } catch (err) {
      setError({ where: 'rename', text: err instanceof Error ? err.message : '没改成' })
    }
  }

  return (
    <section aria-labelledby="profiles-title" className={card}>
      <SectionHeader title={<span id="profiles-title">这台设备上的本机档案</span>} hint="每个档案的任务、草稿、陪跑记录和设置分开存。切换时不会合并，也不会按名字认人。" />
      <ul className="space-y-2">
        {people.map((p) => {
          const current = p.id === identity.profile
          return (
            <li key={p.id} className={cx('flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5', current ? 'border-accent/40 bg-accent-soft/40' : 'border-line')}>
              <span className="min-w-0 truncate text-[14px] font-medium text-ink">
                {p.name}
                {current && <span className="ml-2 text-[12px] font-normal text-muted">正在用</span>}
              </span>
              {!current && (
                <Button size="sm" variant="soft" onClick={() => switchTo(p.id)}>
                  切换到这个
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <form onSubmit={doRename} className="mt-4" noValidate>
        <label htmlFor="rename-profile" className="text-[13px] font-medium text-ink-2">
          给现在这个档案改名
        </label>
        <div className="mt-1.5 flex gap-2">
          <input id="rename-profile" value={rename} maxLength={16} onChange={(e) => setRename(e.target.value)} className={inputCls} autoComplete="off" />
          <Button type="submit" variant="secondary" disabled={rename.trim() === identity.label}>
            改名
          </Button>
        </div>
        {error?.where === 'rename' && (
          <p role="alert" className="mt-2 text-[13px] text-amber-ink">
            {error.text}
          </p>
        )}
      </form>
      <form onSubmit={create} className="mt-4" noValidate>
        <label htmlFor="new-profile" className="text-[13px] font-medium text-ink-2">
          新建一个档案（建好后切换过去）
        </label>
        <div className="mt-1.5 flex gap-2">
          <input id="new-profile" value={name} maxLength={16} placeholder="例如：阿青" onChange={(e) => setName(e.target.value)} className={inputCls} autoComplete="off" />
          <Button type="submit" variant="secondary">
            新建
          </Button>
        </div>
        {error?.where === 'new' && (
          <p role="alert" className="mt-2 text-[13px] text-amber-ink">
            {error.text}
          </p>
        )}
      </form>
      <div className="mt-4 border-t border-line pt-4">
        <Button variant="ghost" onClick={() => void signOut()}>
          离开本机档案，回到登录页
        </Button>
      </div>
    </section>
  )
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl bg-canvas px-3 py-2.5">
      <div className="text-[20px] font-semibold tabular-nums text-ink">{value}</div>
      <div className="text-[12px] text-muted">{label}</div>
      {hint && <div className="mt-0.5 text-[12px] text-muted">{hint}</div>}
    </div>
  )
}

function Toggle({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label htmlFor={id} className={cx('flex items-start gap-3 py-2', disabled && 'opacity-60')}>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-accent" />
      <span className="min-w-0">
        <span className="block text-[14px] font-medium text-ink">{label}</span>
        <span className="block text-[13px] leading-relaxed text-muted">{hint}</span>
      </span>
    </label>
  )
}

/**
 * 陪跑里的 AI 建议（P5，F05、F09）：模型连接是全站共用的（侧栏“AI 模型”里管理），
 * 这里只管本人的发送许可：默认每次问；可以“以后都直接发送”，随时改回；也可以整个关掉，只用内置建议
 */
function AiSection() {
  const { identity, coachAi, showToast } = useApp()
  const [busy, setBusy] = useState(false)
  const s = coachAi.status
  // 打开设置时重新问一次：连接可能刚在“AI 模型”里换过
  useEffect(() => {
    void coachAi.refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const why: Record<string, string> = {
    no_connection: '还没有添加模型连接，在侧栏“AI 模型”里添加。',
    disabled: '默认的模型连接停用了。',
    no_model: '默认的模型连接还没选模型。',
    no_key: '默认的模型连接还没填 Key。',
    master_key: '服务器的主密钥有问题，Key 解不开。',
  }
  return (
    <section aria-labelledby="ai-title" className={card}>
      <SectionHeader
        title={<span id="ai-title">陪跑里的 AI 建议</span>}
        hint="“给我一步”“逐步引导”和“我卡住了”可以请 AI 按这件事来想。先给内置建议，AI 的建议回来了再替换；失败、超时、离线都退回内置建议，写的内容不动。自适应陪跑的自动提示始终用固定文案。"
      />
      {identity.scope !== 'account' ? (
        <p className="text-[13px] leading-relaxed text-muted">{identity.scope === 'demo' ? '演示账号' : '本机档案'}不连模型，只用内置建议，不会发送任何内容。</p>
      ) : (
        <>
          <Toggle
            id="ai-on"
            label="在陪跑里提供 AI 建议"
            hint="关掉后只用内置建议，正在等的请求会取消。关掉不会撤回或恢复发送许可。"
            checked={!coachAi.off}
            onChange={(v) => coachAi.setOff(!v)}
          />
          <div className="mt-2 rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
            {!s ? (
              <p>还没拿到模型服务的状态（可能离线）。</p>
            ) : !s.ready || !s.conn ? (
              <p>{why[s.why ?? ''] ?? '模型服务现在不可用。'}现在只用内置建议。</p>
            ) : (
              <>
                <p>
                  模型服务：<span className="font-medium text-ink">{s.conn.name}</span>（{s.conn.dest}）
                </p>
                <p className="mt-1">只会发送：任务标题、卡住的原因、页面上已经给出的建议。随手写、自己写的第一步、给下次的留话、草稿和实验内容都不发送。</p>
                <p className="mt-1">
                  {coachAi.trusted
                    ? '已允许直接发送到这个服务。'
                    : s.stale
                      ? '模型服务或地址换过了，之前的许可不再有效，下次会先问你。'
                      : '每次发送前都会先问你。'}
                </p>
                <div className="mt-2">
                  {coachAi.trusted ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true)
                        const ok = await coachAi.revoke()
                        setBusy(false)
                        showToast(ok ? '已改回每次先问你' : '没改成，请再试一次')
                      }}
                    >
                      改回每次询问
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || coachAi.off}
                      onClick={async () => {
                        setBusy(true)
                        const ok = await coachAi.grant()
                        setBusy(false)
                        showToast(ok ? `以后直接发送到 ${s.conn!.dest}` : '没保存成，模型服务可能刚换过，请看清再确认')
                      }}
                    >
                      以后都直接发送
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">许可只属于这个账号、这个模型服务和地址：换账号、换模型服务、改地址都会重新问；备份里不带许可。</p>
        </>
      )}
    </section>
  )
}

/**
 * 群体参考（P6，I01–I04）：默认不用。本人主动导出训练摘要（只下载到本机）、导入群体包或几份摘要当场汇总、
 * 随时“停用并移除”。停用后个人学习和历史都在，新决定不再有群体贡献；已有轮次的“为什么”照旧读当时的快照
 */
function CohortSection() {
  const { coach, identity, showToast } = useApp()
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const pkg = coach.cohort
  const info = pkg ? cohortSummary(pkg) : null
  const at = pkg ? importedAt(localStorage, storageKey('cohort')) : null
  const demo = identity.scope === 'demo'
  const doExport = () => {
    setConfirm(false)
    setError('')
    try {
      const donor = ensureDonor(localStorage, storageKey('cohort-donor'))
      const c = exportContribution(observationsOf(coach.rounds, coach.identity), donor)
      downloadFile(`contribution-${Date.now()}.json`, JSON.stringify(c, null, 2), 'application/json')
      showToast('摘要已下载到这台设备。要不要交给别人由你决定')
    } catch (e) {
      setError(e instanceof CohortError ? e.message : '没导出成')
    }
  }
  const doImport = async (list: FileList | null) => {
    setError('')
    if (!list?.length) return
    try {
      const files = await Promise.all([...list].map(async (f) => JSON.parse(await f.text()) as unknown))
      const model = importFiles(files, readDonor(localStorage, storageKey('cohort-donor')))
      coach.setCohort(model)
      const sum = cohortSummary(model)
      showToast(`群体参考已启用：${sum.donors} 份贡献${sum.experts ? `，${sum.experts} 个行为分组` : ''}，下一轮生效`)
    } catch (e) {
      setError(e instanceof CohortError ? e.message : '文件读不出来，或者不是群体文件')
    }
  }
  return (
    <section aria-labelledby="cohort-title" className={card}>
      <SectionHeader
        title={
          <span id="cohort-title" className="flex items-center gap-2">
            <Users size={16} aria-hidden className="text-accent" />
            群体参考
          </span>
        }
        hint="默认不用，只靠你自己的记录。导入别人自愿提供的群体文件后，记录还少时会参考同类任务的群体经验；你的记录越多，群体影响越小。"
      />
      {demo ? (
        <p className="text-[13px] leading-relaxed text-muted">演示账号的记录不参与个人学习，也不能导出或导入群体文件。</p>
      ) : (
        <>
          <div className="rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
            {pkg && info ? (
              <>
                <p>
                  已启用 · <span className="font-medium text-ink">{info.donors}</span> 份贡献，覆盖 {info.cells} 种任务和方案组合
                  {at ? `（${relativeTime(at)}导入）` : ''}。
                </p>
                <p className="mt-1">
                  {info.experts
                    ? `含 ${info.experts} 个按行为分的组。用扩展策略时，会按你最近的同类表现调整各组权重；用主线策略时只用总体统计。`
                    : '只有总体统计（旧格式或人数不够分组），不会凭空分组。'}
                  群体预测和你的记录对不上、或同一个群体方案连续两次没成功时，会减少或暂停参考。
                </p>
              </>
            ) : (
              <p>现在只用你自己的记录。没有别人授权给你的群体文件时，不需要设置。</p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-sunken focus-within:ring-4 focus-within:ring-accent/15 touch:h-11">
              导入群体文件
              <input
                type="file"
                accept=".json,application/json"
                multiple
                className="sr-only"
                onChange={(e) => {
                  void doImport(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
            <Button size="sm" variant="soft" onClick={() => setConfirm(true)}>
              导出我的训练摘要
            </Button>
            {pkg && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  coach.setCohort(null)
                  // 已登记的独立启动计划里的群体快照也清掉：收紧权限优先于研究计划（V2 同样处理）
                  mutate(localStorage, storageKey('research'), (d) => (d.trial?.prior ? dropPrior(d.trial) : false))
                  showToast('群体参考已停用并移除：下一轮起只用你自己的记录，以前的记录和“为什么”都在')
                }}
              >
                停用并移除
              </Button>
            )}
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">导入可以选一个群体包，也可以一次选几份别人的摘要当场汇总：同一类任务和方案至少要有五份不同档案，档案码重复、或含有你自己贡献的文件都会被拒收。</p>
          {confirm && (
            <div role="dialog" aria-labelledby="donate-title" className="mt-3 animate-rise rounded-xl border border-accent/25 bg-accent-softer p-4 text-[13px] leading-relaxed text-ink-2">
              <h3 id="donate-title" className="text-[14px] font-semibold text-ink">
                导出训练摘要？
              </h3>
              <p className="mt-1">包含一个随机档案码、任务类别、提示方案和三项结果的次数。不含标题、正文、名字或时间。</p>
              <p className="mt-1">摘要仍可能透露你的习惯，请当作敏感信息。只下载到这台设备，交不交给研究者由你决定。</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={doExport}>
                  导出摘要
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                  取消
                </Button>
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="mt-2 rounded-xl bg-amber-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-ink">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  )
}

/** 研究与实验的入口（P6，K01–K10）：自愿参加，日常不要求 */
function ResearchLink() {
  const { go } = useApp()
  return (
    <section aria-labelledby="research-title" className={card}>
      <SectionHeader
        title={
          <span id="research-title" className="flex items-center gap-2">
            <FlaskConical size={16} aria-hidden className="text-accent" />
            研究与实验
          </span>
        }
        hint="自愿的本机练习：双任务写作和十六天独立启动验证。只用虚构材料，记录只存在这台设备，不参与日常学习。"
      />
      <Button size="sm" variant="secondary" onClick={() => go('lab')}>
        打开研究与实验
      </Button>
    </section>
  )
}

/** 到点提醒（P5，E01、E04）：关掉后定时器撤掉，每件事的约定照旧都在 */
function RemindSection() {
  const { state, reminders } = useApp()
  const now = Date.now()
  const list = upcoming(state.tasks, now)
  const permission = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  return (
    <section aria-labelledby="remind-title" className={card}>
      <SectionHeader
        title={<span id="remind-title">约好的时间</span>}
        hint="每件事的约定各自保留，换当前行动不会取消。页面开着时到点会提醒一次；改约之后按新的时间再提醒一次。"
      />
      <Toggle
        id="remind-on"
        label="到点提醒"
        hint={`${notifyNote(permission)}正在做的这一轮前五分钟、简洁视图里、实验期间和选了“今天到这里”时先不打断，结束后再提醒。`}
        checked={reminders.enabled}
        onChange={(v) => reminders.setEnabled(v)}
      />
      <h3 className="mt-2 text-[13px] font-medium text-ink-2">还没到点的约定（{list.length}）</h3>
      {list.length ? (
        <ul className="mt-1 space-y-1 text-[13px] text-ink-2">
          {list.map((t) => (
            <li key={t.id} className="flex justify-between gap-3">
              <span className="wrap-anywhere min-w-0">{t.title}</span>
              <span className="shrink-0 tabular-nums text-muted">{planAbsolute(new Date(t.planAt!))}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-muted">现在没有约好的事。</p>
      )}
    </section>
  )
}

/** 默认起步方式（C14）、首页的“直接开始一件事”入口；随手写和稍后做只在本机 */
function StartPrefs() {
  const { coach, round, showToast } = useApp()
  const current = coach.settings.mode === 'auto' && !coach.settings.autoOk ? 'direct' : (coach.settings.mode ?? 'direct')
  const drafts = Object.keys(round.data.drafts).length
  const [explain, setExplain] = useState(false)
  const accept = useAutoAccept()
  return (
    <section aria-labelledby="start-title" className={card}>
      <SectionHeader title={<span id="start-title">起步方式</span>} hint="点“先做五分钟”时默认用哪种方式开始。每一轮里还能单次换，单次换不改这里。" />
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="默认起步方式">
        {[...MODES, 'auto' as const].map((m) => (
          <button
            key={m}
            role="radio"
            aria-checked={current === m}
            onClick={() => {
              if (m === 'auto' && !coach.settings.autoOk) return setExplain(true)
              coach.setSettings({ mode: m })
              showToast(`默认起步方式改成了「${MODE_LABEL[m]}」，下次开始时生效`)
            }}
            className={cx(
              'min-h-9 rounded-full border px-3.5 text-[14px] transition-colors touch:min-h-11',
              current === m ? 'border-accent bg-accent-softer text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-accent/50',
            )}
          >
            {MODE_LABEL[m]}
          </button>
        ))}
      </div>
      {explain && (
        <AutoExplain
          once={false}
          onAccept={() => {
            accept(true)
            setExplain(false)
          }}
          onCancel={() => setExplain(false)}
        />
      )}
      <p className="mt-2 text-[13px] leading-relaxed text-muted">{MODE_NOTE[current]} 同类的事做过几次之后，开始时会给一条建议，换不换由你决定。</p>
      <div className="mt-3 border-t border-line pt-2">
        <Toggle
          id="quick-start"
          label="首页显示“直接开始一件事”"
          hint="关掉后首页收起这个入口；已经建的临时事项照旧在待整理里，正在进行的一轮和稍后做都不受影响。"
          checked={coach.settings.quickStart !== false}
          onChange={(v) => coach.setSettings({ quickStart: v })}
        />
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
        本轮的随手写、给下次的留话、稍后做队列只存在这台设备上，不上传、不进行为记录
        {drafts || round.data.queue.length ? `（现在有 ${drafts} 份草稿、稍后做 ${round.data.queue.length} 件）` : ''}。换设备看不到；清空当前档案时一起清掉。
      </p>
    </section>
  )
}

/**
 * 自适应陪跑（P4）：帮助上限（H07）、随机探索（H10）；先只试算、不提示（按现有记录现在会选什么）；关掉后只剩固定方式（H08 的回退）
 */
function AutoSection() {
  const { coach, round, showToast } = useApp()
  const on = !!coach.settings.autoOk
  const cap = (coach.settings.cap ?? 5) as Cap
  const [explain, setExplain] = useState(false)
  const accept = useAutoAccept()
  const model = rebuild(coach.rounds, coach.identity)
  const fams = [...new Set(coach.rounds.map((r) => r.category.family))].filter((f) => f !== 'unknown')
  const ctx = contextOf(Date.now())
  const policy: PolicyName = coach.settings.policy ?? 'main'
  return (
    <section aria-labelledby="auto-title" className={card}>
      <SectionHeader
        title={<span id="auto-title">自适应陪跑</span>}
        hint="每个档案单独学习，只用这个档案的记录，在这台设备上算。主动求助一直可用。"
      />
      <p className="text-[14px] text-ink-2">{on ? '已启用：选“自适应陪跑”开始的轮次，由个人模型决定要不要提示、等多久、给几步。' : '还没启用：现在只做试算（下面），不会在陪跑时提示你。'}</p>
      {fams.length > 0 && (
        <div className="mt-3 rounded-xl bg-canvas px-3.5 py-3 text-[13px] text-ink-2">
          <p className="font-medium text-ink">试算：按现有记录，现在开始会选</p>
          <ul className="mt-1 space-y-1">
            {fams.map((f) => {
              const m = model.byFamily[f]
              const c = policy === 'ext' ? daily(m, ctx, cap, null, false, match(coach.cohort, f, m)) : choose(m, ctx, cap, null, false, lookup(coach.cohort, f))
              return (
                <li key={f}>
                  {FAMILY_LABEL[f]}：{ARMS[c.arm].label}
                  <span className="text-muted">
                    {' '}
                    · {decisionReason(c)} 已训练：启动 {m?.start.n ?? 0} 次、下次自主 {m?.next.n ?? 0} 次、提示负担 {m?.burden.n ?? 0} 次
                  </span>
                </li>
              )
            })}
          </ul>
          <p className="mt-1 text-[12px] text-muted">只有用“自适应陪跑”开始的轮次才会训练模型；固定方式的轮次会切断“下次自主”的关联。</p>
        </div>
      )}
      <label className="mt-3 flex flex-wrap items-center gap-2 text-[14px] text-ink">
        自动帮助的上限
        <select
          value={cap}
          onChange={(e) => {
            coach.setSettings({ cap: Number(e.target.value) as Cap })
            showToast('上限已保存，下一轮生效；正在进行的一轮也不会超过它')
          }}
          className="h-9 rounded-lg border border-line bg-surface px-2 text-[14px] text-ink-2 touch:h-11"
        >
          {CAPS.map((c) => (
            <option key={c} value={c}>
              {CAP_LABEL[c]}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="mt-3 border-t border-line pt-3">
        <legend className="text-[14px] font-medium text-ink">策略版本</legend>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">下一轮生效。扩展策略会在同类事持续不顺时复核、比较没试过的方式，并要求新方式连续成功才采用。它只在合成数据上比较过，部分稳定场景反而变差，不能说明对真人更好。可以随时切回主线，记录和模型都不动。</p>
        <div className="mt-2 flex flex-col gap-1.5">
          {(['main', 'ext'] as const).map((p) => (
            <label key={p} className="flex items-start gap-2 text-[14px] text-ink">
              <input
                type="radio"
                name="auto-policy"
                value={p}
                checked={policy === p}
                onChange={() => {
                  coach.setSettings({ policy: p })
                  showToast(p === 'ext' ? '下一轮起用扩展策略 1.3；随时可以切回主线' : '下一轮起用主线策略')
                }}
                className="mt-1 h-4 w-4 accent-accent"
              />
              <span>
                {p === 'main' ? '主线（contextual.2）' : '扩展 1.3（contextual.8，实验性）'}
                <span className="block text-[12px] text-muted">{p === 'main' ? '默认。三项预测加权，不越过帮助上限。' : '在主线基础上加：持续失利时复核、稳定方式优先保留、比较没覆盖的方式、缩短无效复核。'}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-1 border-t border-line pt-2">
        <Toggle
          id="auto-explore"
          label="偶尔试试其他帮助方式"
          hint="符合条件时有 15% 机会试得更晚或更轻，不会提高强度、不会提前打扰。关掉后个人模型仍会从反馈中学习。"
          checked={!!coach.settings.explore}
          onChange={(v) => coach.setSettings({ explore: v })}
        />
      </div>
      <div className="mt-2">
        {on ? (
          <Button
            variant="secondary"
            onClick={() => {
              coach.setSettings({ autoOk: false, ...(coach.settings.mode === 'auto' ? { mode: 'direct' as const } : {}) })
              // 正在进行的自适应轮次：计划作废，之后重新打开也不补发（H08 的回退）
              round.cancelAuto()
              showToast('自适应陪跑关掉了：只剩五种固定方式，记录和模型都留着')
            }}
          >
            关掉自适应陪跑
          </Button>
        ) : explain ? (
          <AutoExplain
            onceLabel="启用，默认方式不变"
            onAccept={(asDefault) => {
              accept(asDefault)
              setExplain(false)
            }}
            onCancel={() => setExplain(false)}
          />
        ) : (
          <Button variant="soft" onClick={() => setExplain(true)}>
            看看说明，再决定要不要用
          </Button>
        )}
      </div>
    </section>
  )
}

/** 陪跑记录：记了几轮、几轮有动手证据、几轮能用于个人学习，不能用的为什么 */
function CoachRecords() {
  const { coach, identity } = useApp()
  const rounds = coach.rounds
  const started = rounds.filter((r) => r.evidence.started === 'yes')
  const byEdit = started.filter((r) => r.evidence.startSource === 'edit').length
  const checks = rounds.map((r) => eligibility(r, identity))
  const trainable = checks.filter((c) => c.trainable).length
  const reasons = new Map<Exclusion, number>()
  for (const c of checks) for (const r of c.reasons) reasons.set(r, (reasons.get(r) ?? 0) + 1)

  return (
    <section aria-labelledby="coach-title" className={card}>
      <SectionHeader
        title={<span id="coach-title">陪跑记录</span>}
        hint="每次从“我来做”“先做五分钟”“卡住了”“AI 先帮我做”或专注模式开始做一件事，记为一轮。只记发生了什么和时间，不记你写的内容。"
      />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="一共几轮" value={rounds.length} />
        <Stat label="有动手证据" value={started.length} hint={started.length ? `编辑 ${byEdit} · 自报 ${started.length - byEdit}` : undefined} />
        <Stat label="动手情况未知" value={rounds.length - started.length} />
        <Stat label="能用于个人学习" value={trainable} />
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-ink-2">
        只点了“卡住了”、让 AI 写了草稿、粘贴了内容，都只算接触，动手情况记为未知，不会被当成“没动手”。只有能核实的轮次才会用于个人学习；原来的操作记录（开始接触、卡住、完成……）只留着核对，不参与。
      </p>
      {reasons.size > 0 && (
        <div className="mt-3">
          <h3 className="text-[13px] font-medium text-ink-2">不能用于个人学习的轮次</h3>
          <ul className="mt-1 space-y-0.5 text-[13px] text-muted">
            {[...reasons].map(([r, n]) => (
              <li key={r}>
                {EXCLUSION_LABEL[r]}：{n} 轮
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-3 border-t border-line pt-2">
        <Toggle
          id="coach-record"
          label="记录陪跑轮次"
          hint="关掉后不再记新的轮次，已经记下的保留、只读。原来的功能都不受影响。"
          checked={coach.settings.record}
          onChange={(v) => coach.setSettings({ record: v })}
        />
        <Toggle
          id="coach-review"
          label="进展页显示行动回顾"
          hint="逐轮记录、三种自己起步的统计、七天里的启动轮次。关掉后进展页回到原来的样子，记录照旧保留。"
          checked={coach.settings.review !== false}
          onChange={(v) => coach.setSettings({ review: v })}
        />
        <Toggle
          id="coach-classifier"
          label="按标题推断陪跑分类"
          hint="关掉后只用你在事项详情里选的分类，没选的记为未分类（未分类的轮次不用于个人学习）。"
          checked={coach.settings.classifier}
          onChange={(v) => coach.setSettings({ classifier: v })}
        />
      </div>
      {identity.scope === 'demo' && <p className="mt-2 text-[13px] text-muted">演示账号的陪跑记录只留在这台设备上，不参与任何训练；切换演示场景或重置时清空。</p>}
    </section>
  )
}

const STOP_TEXT: Record<string, string> = {
  auth: '登录过期了，重新登录后会接着同步。',
  consent: '账号的同步已经关掉，没有再发。',
  owner: '这些记录属于另一个账号，已停止同步。请用原来的账号登录。',
  offline: '暂时连不上服务器，过一会儿自动再试。',
  server: '服务器暂时出错，过一会儿再试。',
}

/** 同步到账号（只有普通账号）：默认关；打开时说明会上传什么 */
function SyncSection() {
  const { coach, identity, showToast } = useApp()
  const [confirming, setConfirming] = useState(false)
  const [includeEarlier, setIncludeEarlier] = useState(false)
  const [busy, setBusy] = useState(false)
  if (identity.scope === 'local') {
    return (
      <section aria-labelledby="sync-title" className={card}>
        <SectionHeader title={<span id="sync-title">同步</span>} hint="本机档案不连服务器：任务、草稿和陪跑记录都只在这台设备上，不会上传。" />
      </section>
    )
  }
  if (identity.scope === 'demo') return null
  const prefs = coach.prefs
  const on = !!prefs?.sync
  const earlier = coach.rounds.filter((r) => !r.sync && r.source === 'app').length
  const pending = coach.events.filter((e) => coach.uploadable(e) && !coach.recorder.log.acked().has(e.id)).length
  const up = coach.upload

  const enable = async () => {
    setBusy(true)
    try {
      await coach.setSync(true, includeEarlier)
      setConfirming(false)
      showToast('陪跑记录会同步到这个账号了')
    } catch (e) {
      showToast(`没打开：${e instanceof Error ? e.message : '请再试一次'}`)
    } finally {
      setBusy(false)
    }
  }
  const disable = async () => {
    setBusy(true)
    try {
      await coach.setSync(false)
      showToast('同步已关掉，以后的陪跑记录只留在这台设备上')
    } catch (e) {
      showToast(`没关掉：${e instanceof Error ? e.message : '请再试一次'}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="sync-title" className={card}>
      <SectionHeader
        title={<span id="sync-title">陪跑记录同步到账号</span>}
        hint="任务、步骤和成果一直跟着账号存在服务器上。陪跑记录默认只在这台设备上；打开同步后，换设备也能看到。"
      />
      {!prefs ? (
        <p className="text-[13px] text-muted">暂时连不上服务器，同步设置读不到。</p>
      ) : on ? (
        <div className="space-y-2 text-[13px] leading-relaxed text-ink-2">
          <p className="flex items-center gap-2 font-medium text-ink">
            <CloudUpload size={16} aria-hidden className="text-accent" /> 已打开：同步到账号“{identity.label}”
          </p>
          <p>
            {pending ? `还有 ${pending} 条没传上去。` : '这台设备上能同步的都已经传上去了。'}
            {up?.lastOkAt && ` 上次同步：${relativeTime(up.lastOkAt)}。`}
          </p>
          {up?.reason && <p className="text-amber-ink">{STOP_TEXT[up.reason]}</p>}
          {!coach.settings.includeEarlier && earlier > 0 && (
            <p>
              这台设备上还有 {earlier} 轮是打开同步之前记的，只留在本机。
              <button
                className="ml-1 font-medium text-accent hover:underline"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void coach
                    .setSync(true, true)
                    .then(() => showToast(`以前的 ${earlier} 轮也开始上传了`))
                    .finally(() => setBusy(false))
                }}
              >
                也上传这 {earlier} 轮
              </button>
            </p>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void disable()}>
            关掉同步
          </Button>
        </div>
      ) : confirming ? (
        <div className="space-y-3 rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
          <p>
            打开后，从现在开始的陪跑记录（每一轮的开始、求助、动手、结束的时间和分类）会存到账号“{identity.label}”。不包含你写的草稿和内容。随时可以关掉，也可以在下面清空。
          </p>
          {earlier > 0 && (
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={includeEarlier} onChange={(e) => setIncludeEarlier(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
              这台设备上之前记的 {earlier} 轮也一起上传（不勾就只留在本机）
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => void enable()}>
              打开同步
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              先不了
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2 text-[13px] text-ink-2">
          <p>没有打开：陪跑记录只在这台设备上。</p>
          <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
            打开同步…
          </Button>
        </div>
      )}
    </section>
  )
}

/** 冲突副本：别的窗口、别的设备先存了，这边没存进去的那份 */
function ConflictSection() {
  const { conflictCopy, restoreConflictCopy, discardConflictCopy } = useApp()
  const [sure, setSure] = useState(false)
  if (!conflictCopy) return null
  const s = conflictCopy.state
  const open = s.tasks.filter((t) => t.status !== 'done' && t.bucket !== 'archived').length
  return (
    <section aria-labelledby="conflict-title" className={cx(card, 'border-amber-soft')}>
      <SectionHeader
        title={
          <span id="conflict-title" className="flex items-center gap-2">
            <Copy size={16} aria-hidden className="text-amber-ink" /> 冲突时另存的一份
          </span>
        }
        hint={`${relativeTime(conflictCopy.at)}另存：当时别的窗口或设备先存了新版本，这边没存进去的改动放在这里。`}
      />
      <p className="text-[13px] text-ink-2">
        这一份里有 {s.tasks.length} 件事（没做完的 {open} 件）、{s.artifacts.length} 份草稿和成果，方向是“{s.direction.title || '还没写'}”。
      </p>
      {sure ? (
        <div className="mt-3 rounded-xl bg-canvas p-3 text-[13px] text-ink-2">
          <p>用这一份换掉现在的数据？现在的数据会被这一份盖掉（之后会照常存进去）。</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" size="sm" onClick={restoreConflictCopy}>
              确认换掉
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSure(false)}>
              不换了
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => setSure(true)}>
            用这一份…
          </Button>
          <Button variant="ghost" size="sm" onClick={discardConflictCopy}>
            丢掉这一份
          </Button>
        </div>
      )}
    </section>
  )
}

/** 清空当前档案（L13）：写清楚清的是哪里、不动哪里 */
function ClearSection() {
  const { identity, clearProfile, coach } = useApp()
  const [open, setOpen] = useState(false)
  const [local, setLocal] = useState(true)
  const [account, setAccount] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      await clearProfile({ local: identity.scope === 'local' || local, account: identity.scope === 'account' && account })
    } catch (e) {
      setError(e instanceof Error ? e.message : '没清空，请再试一次')
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="clear-title" className={card}>
      <SectionHeader title={<span id="clear-title">清空当前档案</span>} hint="只清现在这个档案，其他档案、其他账号都不受影响。" />
      {!open ? (
        <Button variant="ghost" icon={<Trash2 size={15} aria-hidden />} onClick={() => setOpen(true)}>
          {identity.scope === 'demo' ? '重置演示…' : '清空…'}
        </Button>
      ) : (
        <div className="space-y-3 rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
          {identity.scope === 'local' && (
            <p>
              会删除本机档案“{identity.label}”里的全部任务、草稿和成果、陪跑记录（{coach.rounds.length} 轮）、偏好设置和操作记录，删除后找不回来。档案的名字留着，变成空白档案。这台设备上的其他档案和任何账号都不受影响。
            </p>
          )}
          {identity.scope === 'demo' && <p>演示恢复成最初的示例，演示的陪跑记录一起清空。大家共用这一份。</p>}
          {identity.scope === 'account' && (
            <>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={local} onChange={(e) => setLocal(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
                <span>
                  <span className="font-medium text-ink">这台设备上的</span>：这个账号在这台设备上的陪跑记录（{coach.rounds.length} 轮）、冲突副本和陪跑设置。
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={account} onChange={(e) => setAccount(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
                <span>
                  <span className="font-medium text-ink">账号里的</span>：账号“{identity.label}”的全部任务、草稿和成果、方向，以及同步到账号的陪跑记录。所有设备上都会变成空白，删除后找不回来。
                </span>
              </label>
              <p className="text-muted">原来的操作记录（统计用的行为记录）只增不减，留作核对，不会删除。其他账号、这台设备上的本机档案不受影响。</p>
            </>
          )}
          {error && (
            <p role="alert" className="text-amber-ink">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || (identity.scope === 'account' && !local && !account)}
              onClick={() => void run()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-danger px-4 text-[14px] font-medium text-white hover:bg-danger-hover disabled:opacity-45 touch:h-11"
            >
              {identity.scope === 'demo' ? '确认重置' : '确认清空'}
            </button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              保留数据
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
