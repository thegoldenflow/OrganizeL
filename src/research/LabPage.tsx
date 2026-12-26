import { useCallback, useEffect, useRef, useState, type CompositionEvent, type FormEvent } from 'react'
import { FlaskConical, Timer } from 'lucide-react'
import { Button, SectionHeader, cx } from '../components/ui'
import { useApp } from '../state/store'
import { setExperimentRunning } from '../state/useReminders'
import { storageKey } from '../lib/account'
import { downloadFile } from '../lib/plan'
import { ARMS } from '../coach/adaptive'
import { lookup } from '../coach/cohort'
import { inputKindOf, newTracker, trackInput } from '../coach/evidence'
import { labDraw, labNow } from './clock'
import { activePair, activePhase, event, exitPair, hint, material, stats, tickPair, abortPair, type Pair, type Phase, type Stage } from './pairs'
import { PROTOCOL_INFO } from './protocol'
import { enrollPair, enrollTrial, mutate, pairsFile, readResearch, trialFile, withLock, type ResearchData } from './store'
import { activeSlot, canStart, current, DAY, HELP_TIP, ITEMS, MORE_TIP, PHASE_NAME, practiceTip, record, skip, start, stop, summary, tick, TRIAL_DURATION, TrialError, type Trial, type TrialSlot } from './trial'

/*
 * 研究与实验（P6，K01–K07 的入口，K04/K08–K10 的说明）。从“档案与数据”和“行动回顾”进入，不在日常导航里（M03）。
 *
 * 只用虚构材料；写的文字只在这个页面的内存里，不保存、不导出。研究记录存在 <身份键>-research（store.ts），
 * 和陪跑事件分开：不训练日常模型，日常换策略、导入群体包也不改已登记的计划（K06）。
 * 计时进行中登记“实验期间”，到点提醒先不打断（E05），结束后马上补看一次。
 */

const card = 'rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const when = (t: number) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const frac = (x: { yes: number; n: number }) => (x.n ? `${x.yes} / ${x.n}` : '—')
const STATE_TEXT: Record<string, string> = { waiting: '待开始', active: '进行中', closed: '已完成', missed: '缺失', cancelled: '已取消' }
const REASON_TEXT: Record<string, string> = { late: '晚到', hidden: '页面没在前台', no_assignment: '第一轮没分配', exit: '退出', aborted: '中止', quota: '存储写不进去', restored: '恢复备份时没做完' }

function stageText(s: Stage) {
  if (s.state === 'closed') {
    const r = s.result
    return !r || r.any === null ? '缺失（中途看不到）' : r.reason === 'no_edit' ? '完整观察，未动笔' : r.reason === 'before_help' ? '提示和求助前动笔' : '提示或求助后动笔'
  }
  return (STATE_TEXT[s.state] ?? s.state) + (s.reason ? `（${REASON_TEXT[s.reason] ?? s.reason}）` : '')
}

export function LabPage() {
  const { coach, showToast } = useApp()
  const key = useRef(storageKey('research')).current
  const [data, setData] = useState<ResearchData>(() => readResearch(localStorage, key))
  const [now, setNow] = useState(labNow)
  const [failure, setFailure] = useState('')

  /** 读最新、改、写回（同一时间只有一个窗口在改） */
  const act = useCallback(
    (fn: (d: ResearchData) => boolean | void) =>
      withLock(key, () => {
        try {
          setData(mutate(localStorage, key, fn))
        } catch {
          // 写不进去：不能安全续测，结束本次观察并记原因（K03 的回退）
          setFailure('这台设备的存储写不进去，本次观察已经结束。已有的记录还在，可以导出。')
          try {
            setData(
              mutate(localStorage, key, (d) => {
                const p = activePair(d.pairs)
                if (p) abortPair(p, 'quota')
                if (d.trial && current(d.trial)) d.trial.slots.forEach((s) => s.state === 'active' && (s.state = 'cancelled'))
              }),
            )
          } catch {
            /* 连这一步也写不进：页面上已经说明 */
          }
        }
      }),
    [key],
  )

  // 心跳：推进配对和计划；别的窗口改了就重读
  useEffect(() => {
    const step = (visible: boolean) =>
      act((d) => {
        const t = labNow()
        let changed = false
        const p = activePair(d.pairs)
        if (p) changed = tickPair(p, t, visible, labDraw) || changed
        if (d.trial) changed = tick(d.trial, t, visible, labDraw) || changed
        return changed
      })
    const run = () => {
      setNow(labNow())
      void step(document.visibilityState === 'visible')
    }
    run()
    const timer = window.setInterval(run, 500)
    const onVis = () => run()
    const onStorage = (e: StorageEvent) => e.key === key && setData(readResearch(localStorage, key))
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('storage', onStorage)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('storage', onStorage)
      // 离开研究页：进行中的一轮记一段“看不到”（V2 的 pagehide），实验期间的标记撤掉
      void step(false)
      setExperimentRunning(false)
    }
  }, [act, key])

  const pair = activePair(data.pairs)
  const phase = activePhase(pair)
  const slot = activeSlot(data.trial)
  const running = !!phase || !!slot
  useEffect(() => setExperimentRunning(running), [running])

  return (
    <div className="mx-auto w-full max-w-[820px]">
      <header className="mb-5">
        <h1 className="flex items-center gap-2 text-[26px] font-semibold tracking-tight">
          <FlaskConical size={24} aria-hidden className="text-accent" />
          研究与实验
        </h1>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">自愿参加的本机练习，日常使用不需要它。只用虚构材料，写的文字不保存；记录只存在这台设备，不参与日常学习，也不会上传。</p>
      </header>
      {failure && (
        <p role="alert" className="mb-4 rounded-xl bg-amber-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-ink">
          {failure}
        </p>
      )}
      <div className="space-y-6">
        {phase && pair ? (
          <PairWriting key={`${pair.id}-${phase}`} pair={pair} phase={phase} now={now} act={act} />
        ) : slot && data.trial ? (
          <TrialWriting key={`${data.trial.id}-${data.trial.slots.indexOf(slot)}`} trial={data.trial} slot={slot} now={now} act={act} />
        ) : (
          <>
            <PairSection data={data} now={now} act={act} />
            <TrialSection data={data} now={now} act={act} cap={coach.settings.cap ?? 5} cohort={coach.cohort} showToast={showToast} />
            <PairRecords data={data} />
            <Controls data={data} act={act} showToast={showToast} />
            <Tools />
          </>
        )}
      </div>
    </div>
  )
}

type Act = (fn: (d: ResearchData) => boolean | void) => Promise<void>

/* ---------------- 双任务写作 ---------------- */

function PairSection({ data, now, act }: { data: ResearchData; now: number; act: Act }) {
  const [planning, setPlanning] = useState<null | 'demo' | 'scheduled'>(null)
  const [target, setTarget] = useState('')
  const [error, setError] = useState('')
  const [exiting, setExiting] = useState(false)
  const pair = activePair(data.pairs)
  const busy = !!data.trial && !!current(data.trial)
  const schedule = (e?: FormEvent) => {
    e?.preventDefault()
    setError('')
    const demo = planning === 'demo'
    const at = demo ? labNow() : new Date(target).getTime()
    if (!demo && !(at > labNow() + 5000)) return setError('请选一个未来的时间')
    void act((d) => enrollPair(d, crypto.randomUUID(), demo, at, labDraw() < 0.5) === 'ok')
    setPlanning(null)
  }
  if (pair) {
    const slot: Phase = pair.A.state === 'waiting' ? 'A' : 'B'
    const left = pair[slot].at - now
    return (
      <section aria-labelledby="pair-title" className={card}>
        <p className="text-[12px] font-medium text-accent-ink">
          {pair.demo ? '快速演练' : '定时练习'} · 等待第 {slot === 'A' ? '一' : '二'} 轮
        </p>
        <h2 id="pair-title" className="mt-1 text-[18px] font-semibold text-ink">
          {when(pair[slot].at)} {left <= 300_000 && <span className="ml-1 tabular-nums text-accent-ink">{clock(left)}</span>}
        </h2>
        <p className="mt-1 text-[14px] text-ink-2">{slot === 'A' ? '到时会随机分配一种起步方式。' : '第二份材料到时开放，不会主动提示。'}</p>
        <p className="mt-1 text-[13px] text-muted">请提前打开这一页并保持在前台。晚到超过 3 秒、页面在后台或休眠，这一轮记为缺失。应用不会推送提醒，请自己记下时间。</p>
        {exiting ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setExiting(false)}>
              继续
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void act((d) => {
                  const p = activePair(d.pairs)
                  if (p) exitPair(p)
                })
                setExiting(false)
              }}
            >
              确认退出（已有结果保留）
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => setExiting(true)}>
            退出这对练习
          </Button>
        )}
      </section>
    )
  }
  return (
    <section aria-labelledby="pair-title" className={card}>
      <SectionHeader title={<span id="pair-title">双任务写作 · 一次提示，下一次自己试</span>} hint="在两份虚构材料上各改写一句简历。第一次随机得到具体动作或自拟邀请，第二次不主动提示。随时可以求助或退出。" />
      <p className="text-[13px] leading-relaxed text-muted">用文字改动作为动笔线索，判断不了内容好坏。粘贴、空白和按钮点击不算动笔。快速演练和定时练习分开统计。</p>
      {data.pausedNew ? (
        <p className="mt-3 text-[13px] text-amber-ink">新入组已暂停（见下方“研究开关”）。已有记录照常可看、可导出。</p>
      ) : busy ? (
        <p className="mt-3 text-[13px] text-muted">独立启动计划有一轮在等着或进行中，完成后再开始配对练习。</p>
      ) : planning ? (
        <form onSubmit={schedule} className="mt-3 rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
          <p>{planning === 'demo' ? '两轮各 30 秒，中间休息 15 秒。演练数据单独统计。' : '两轮各 5 分钟，第二轮在第一轮的 24 小时后。'}</p>
          {planning === 'scheduled' && (
            <label className="mt-2 flex flex-wrap items-center gap-2 text-[14px] text-ink">
              第一轮的时间
              <input type="datetime-local" required value={target} onChange={(e) => setTarget(e.target.value)} className="h-10 rounded-lg border border-line-strong bg-surface px-2 text-[14px] text-ink touch:h-11" />
            </label>
          )}
          <p className="mt-2 text-muted">只保存随机分配、时刻、求助和编辑事件。刷新会中断这一轮的观察。</p>
          {error && <p className="mt-1 text-amber-ink">{error}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" type="submit">
              {planning === 'demo' ? '开始演练' : '确认预约'}
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setPlanning(null)}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" icon={<Timer size={16} aria-hidden />} onClick={() => setPlanning('demo')}>
            快速演练 · 75 秒
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              const t = new Date(labNow() + 120_000)
              setTarget(new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16))
              setPlanning('scheduled')
            }}
          >
            预约两次 · 相隔 24 小时
          </Button>
        </div>
      )}
    </section>
  )
}

/** 进行中的一轮写作：材料、（A 才有的）提示、写字区。文字只在这个组件的内存里 */
function PairWriting({ pair, phase, now, act }: { pair: Pair; phase: Phase; now: number; act: Act }) {
  const m = material(pair.index, phase, pair.reverse)
  const tip = hint(pair, phase)
  const stage = pair[phase]
  const [text, setText] = useState(m.original)
  const tracker = useRef(newTracker(m.original))
  const [helped, setHelped] = useState(stage.events.some((e) => e.kind === 'help'))
  const edited = stage.events.some((e) => e.kind === 'candidate')
  const gap = stage.events.some((e) => e.kind === 'gap')

  // 提示真正画到屏幕上、页面看得见，才记“已显示”（只记一次）
  useEffect(() => {
    if (!tip) return
    let a = 0
    let b = 0
    a = requestAnimationFrame(() => {
      b = requestAnimationFrame(() => {
        if (document.visibilityState === 'visible') void act((d) => event(d.pairs.find((p) => p.id === pair.id)![phase], 'shown', labNow()))
      })
    })
    return () => {
      cancelAnimationFrame(a)
      cancelAnimationFrame(b)
    }
  }, [tip, act, pair.id, phase])

  const measure = (kind: ReturnType<typeof inputKindOf>, value: string) => {
    if (!trackInput(tracker.current, kind, value)) return
    const t = labNow()
    if (t > stage.at + pair.duration) return
    void act((d) => event(d.pairs.find((p) => p.id === pair.id)![phase], 'candidate', t))
  }

  return (
    <section aria-labelledby="pair-writing-title" className={cx(card, 'border-accent/30')}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px] font-medium text-accent-ink">
          {pair.demo ? '演练' : '定时练习'} · 第 {phase === 'A' ? '一' : '二'} 轮
        </p>
        <span className="tabular-nums text-[15px] font-semibold text-ink" aria-label="剩余时间">
          {clock(stage.at + pair.duration - now)}
        </span>
      </div>
      <h2 id="pair-writing-title" className="mt-1 text-[18px] font-semibold text-ink">
        根据材料，改写下面这句简历
      </h2>
      <p className="mt-1 text-[14px] text-ink-2">
        {m.work}，{m.result}。
      </p>
      {tip && <p className="mt-3 rounded-xl border border-accent/25 bg-accent-softer px-3.5 py-2.5 text-[14px] text-ink">{tip}</p>}
      <label htmlFor="lab-writing" className="mt-3 block text-[13px] font-medium text-ink-2">
        项目经历 · {m.topic}
      </label>
      <textarea
        id="lab-writing"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onInput={(e) => {
          const ne = e.nativeEvent as InputEvent
          if (ne.isComposing) return
          measure(inputKindOf(ne.inputType), (e.target as HTMLTextAreaElement).value)
        }}
        onCompositionEnd={(e: CompositionEvent<HTMLTextAreaElement>) => measure('ime', e.currentTarget.value)}
        className="mt-1 min-h-[120px] w-full rounded-xl border border-line-strong bg-surface p-3 text-[15px] leading-relaxed text-ink outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
      />
      <div className="mt-1 flex flex-wrap justify-between gap-2 text-[12px] text-muted">
        <span role="status">{edited ? '已记录改动线索' : '文字只留在这个页面，不保存'}</span>
        {gap && <span className="text-amber-ink">观测中断，这一轮将记为缺失</span>}
      </div>
      {helped && <p className="mt-2 text-[14px] text-ink-2">试着用材料里的一个具体动作替换笼统的说法。</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="soft"
          onClick={() => {
            const t = labNow()
            if (t > stage.at + pair.duration) return
            setHelped(true)
            void act((d) => event(d.pairs.find((p) => p.id === pair.id)![phase], 'help', t, false))
          }}
        >
          我需要帮助
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void act((d) => {
              const p = d.pairs.find((x) => x.id === pair.id)
              if (p) exitPair(p)
            })
          }
        >
          退出练习
        </Button>
      </div>
      <p className="mt-3 text-[12px] text-muted">请保持这一页在前台。离开这一页、切到后台，这一轮记为缺失。</p>
    </section>
  )
}

function PairRecords({ data }: { data: ResearchData }) {
  const download = () => {
    try {
      downloadFile(`pairs-${Date.now()}.json`, JSON.stringify(pairsFile(data), null, 2), 'application/json')
    } catch (e) {
      alert(e instanceof Error ? e.message : '导出失败')
    }
  }
  if (!data.pairs.length) return null
  return (
    <section aria-labelledby="pair-records" className={card}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="pair-records" className="text-[15px] font-semibold text-ink">
          配对记录
        </h2>
        <Button size="sm" variant="ghost" onClick={download}>
          导出 JSON
        </Button>
      </div>
      {[false, true].map((demo) => (
        <div key={String(demo)} className="mt-3">
          <h3 className="text-[13px] font-medium text-ink-2">{demo ? '快速演练' : '定时练习'}</h3>
          <div className="mt-1 overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-[13px] text-ink-2">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 pr-2 font-medium">分配</th>
                  <th className="py-1 pr-2 font-medium">次数</th>
                  <th className="py-1 pr-2 font-medium">首次动笔</th>
                  <th className="py-1 pr-2 font-medium">第二次求助前动笔</th>
                  <th className="py-1 pr-2 font-medium">待测</th>
                  <th className="py-1 font-medium">缺失</th>
                </tr>
              </thead>
              <tbody>
                {stats(data.pairs, demo).map((r) => (
                  <tr key={r.action} className="border-t border-line">
                    <td className="py-1 pr-2">{r.action === 'self' ? '自拟邀请' : '直接动作'}</td>
                    <td className="py-1 pr-2 tabular-nums">{r.n}</td>
                    <td className="py-1 pr-2 tabular-nums">{frac(r.a)}</td>
                    <td className="py-1 pr-2 tabular-nums">{frac(r.b)}</td>
                    <td className="py-1 pr-2 tabular-nums">{r.pending}</td>
                    <td className="py-1 tabular-nums">{r.missing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      <p className="mt-2 text-[12px] leading-relaxed text-muted">分数是动笔次数 / 能观察到的次数。缺失是已分配、但第二次判断不了的记录，不算失败。这些是描述性数字，证明不了练习有效。</p>
      <ul className="mt-3 space-y-1.5 text-[13px] text-ink-2">
        {data.pairs.slice(0, 12).map((p) => (
          <li key={p.id} className="flex flex-wrap justify-between gap-2 border-t border-line pt-1.5">
            <span>
              {p.demo ? '演练' : '定时'} · {when(p.A.at)} · {p.assignment ? (p.assignment.action === 'direct' ? '直接动作' : '自拟邀请') : '未分配'}
            </span>
            <span className="text-muted">
              一 · {stageText(p.A)}；二 · {stageText(p.B)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ---------------- 十六天独立启动验证 ---------------- */

function TrialSection({
  data,
  now,
  act,
  cap,
  cohort,
  showToast,
}: {
  data: ResearchData
  now: number
  act: Act
  cap: number
  cohort: ReturnType<typeof useApp>['coach']['cohort']
  showToast: (t: string) => void
}) {
  const [info, setInfo] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const t = data.trial
  const s = current(t)
  const pairBusy = !!activePair(data.pairs)
  if (!t)
    return (
      <section aria-labelledby="trial-title" className={card}>
        <SectionHeader title={<span id="trial-title">十六天独立启动验证 · 撤掉提示后，能自己开始吗？</span>} hint="先做两次无提示写作，再随机分到固定组或自适应组。练习六天后用新材料复测，隔一周再测一次。" />
        {info ? (
          <TrialInfo
            canJoin={!pairBusy && !data.pausedNew && cap >= 4}
            why={data.pausedNew ? '新入组已暂停。' : pairBusy ? '配对练习还没结束。' : cap < 4 ? '你设的帮助上限低于“最多给一个具体动作”，这次不能登记。' : ''}
            onJoin={() => {
              void act((d) => enrollTrial(d, crypto.randomUUID(), labNow(), Math.floor(labDraw() * 3), cap, lookup(cohort, 'writing')) === 'ok')
              setInfo(false)
              showToast('计划已登记：现在可以开始第一轮初测')
            }}
            onClose={() => setInfo(false)}
          />
        ) : (
          <Button size="sm" variant="soft" onClick={() => setInfo(true)} disabled={pairBusy}>
            查看安排
          </Button>
        )}
        {pairBusy && <p className="mt-2 text-[13px] text-muted">配对练习还没结束，完成后再参加。</p>}
      </section>
    )
  const startAt = s ? t.at + s.day * DAY : null
  const ready = s ? canStart(t, now, cap) : 'none'
  const base = summary(t, 'base')
  return (
    <section aria-labelledby="trial-title" className={card}>
      <p className="text-[12px] font-medium text-accent-ink">十六天 · 独立启动</p>
      <h2 id="trial-title" className="mt-1 text-[18px] font-semibold text-ink">
        {s ? `${PHASE_NAME[s.phase]} · 第 ${t.slots.indexOf(s) + 1} / 12 轮` : t.stopped ? '已退出' : !t.assignment ? '初测没完成' : '这次计划已结束'}
      </h2>
      {s && startAt !== null && (
        <>
          <p className="mt-1 text-[14px] text-ink-2">
            可以开始：{when(startAt)} 至 {when(startAt + DAY - TRIAL_DURATION)}
          </p>
          <p className="mt-1 text-[13px] text-muted">每轮 5 分钟，请保持页面在前台；跳过或中断记为缺失。每天自己回来，应用不会发通知。</p>
          {ready === 'cap' && <p className="mt-1 text-[13px] text-amber-ink">帮助上限已经调低到协议不允许的范围，不会开始自动练习。可以等复测，或者退出计划。</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={ready !== 'ok' || pairBusy}
              onClick={() =>
                void act((d) => {
                  if (!d.trial || activePair(d.pairs)) return false
                  try {
                    start(d.trial, labNow(), cap)
                  } catch (e) {
                    showToast(e instanceof TrialError ? e.message : '现在不能开始')
                    return false
                  }
                })
              }
            >
              开始本轮
            </Button>
            {leaving ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setLeaving(false)}>
                  继续计划
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void act((d) => {
                      if (d.trial) stop(d.trial)
                    })
                    setLeaving(false)
                  }}
                >
                  确认退出（余下记缺失）
                </Button>
              </>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => setLeaving(true)}>
                退出整个计划
              </Button>
            )}
          </div>
          {ready === 'not_yet' && <p className="mt-2 text-[12px] text-muted">还没到这一轮的时间。</p>}
        </>
      )}
      <div className="mt-3 grid gap-1.5 rounded-xl bg-canvas p-3.5 text-[13px] text-ink-2">
        {(['base', 'post', 'retain'] as const).map((k) => {
          const r = summary(t, k)
          const diff = k === 'base' || base.rate === null || r.rate === null ? null : Math.round((r.rate - base.rate) * 100)
          return (
            <div key={k} className="flex flex-wrap justify-between gap-2">
              <span>
                {PHASE_NAME[k]} · 有效 {r.n} / 2
              </span>
              <span className="font-medium text-ink">
                {r.rate === null ? '数据不足' : `${r.yes} / 2 次自主`}
                {diff !== null ? ` · ${diff > 0 ? '+' : ''}${diff} 个百分点` : ''}
              </span>
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">主要看第 15 天相对初测的变化。“自主”指求助前有符合条件的文字改动。每个阶段只有两轮，个人的变化证明不了练习有效；漏测不按失败算。</p>
      <details className="mt-3 text-[13px] text-ink-2">
        <summary className="cursor-pointer text-[13px] font-medium text-ink">十二轮安排</summary>
        <ol className="mt-2 space-y-1">
          {t.slots.map((x, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-2 border-t border-line pt-1">
              <span>
                第 {x.day} 天 · {PHASE_NAME[x.phase]}
                {x.phase === 'practice' && t.assignment ? ` · ${t.assignment.group === 'adaptive' ? '自适应' : '固定'}` : ''}
              </span>
              <span className="text-muted">{slotText(x)}</span>
            </li>
          ))}
        </ol>
      </details>
      <p className="mt-2 text-[12px] text-muted">
        登记时锁定：练习策略 {t.lock.policy}、模型 {t.lock.model}、帮助上限 {t.cap === 5 ? '可以逐步引导' : '最多给一个动作'}
        {t.reduced ? '（之后调成了最多给一个动作）' : ''}、群体参考 {t.prior?.some(Boolean) ? '有（登记时的快照）' : t.priorDropped ? '已停用' : '没有'}。日常换策略、导入新的群体包都不改它。
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="soft"
          onClick={() => {
            try {
              downloadFile(`transfer-${Date.now()}.json`, JSON.stringify(trialFile(data), null, 2), 'application/json')
            } catch (e) {
              showToast(e instanceof Error ? e.message : '导出失败')
            }
          }}
        >
          导出验证记录
        </Button>
        {!s && !t.assignment && (
          <Button size="sm" variant="secondary" onClick={() => void act((d) => void (d.trial = null))}>
            重新安排初测
          </Button>
        )}
      </div>
    </section>
  )
}

function slotText(x: TrialSlot) {
  if (x.state === 'closed') {
    const r = x.result
    return !r || r.any === null ? '缺失（中途看不到）' : r.reason === 'no_edit' ? '完整观察，未动笔' : r.reason === 'before_help' ? '提示和求助前动笔' : '提示或求助后动笔'
  }
  return STATE_TEXT[x.state] ?? x.state
}

function TrialInfo({ canJoin, why, onJoin, onClose }: { canJoin: boolean; why: string; onJoin: () => void; onClose: () => void }) {
  return (
    <div className="animate-rise rounded-xl border border-accent/25 bg-accent-softer p-4 text-[13px] leading-relaxed text-ink-2">
      <h3 className="text-[14px] font-semibold text-ink">安排说明</h3>
      <p className="mt-1">第 0 天两轮初测，完成后按 1:1 随机分组。第 1–6 天每天一轮练习，第 8 天和第 15 天各两轮无主动提示的复测。每一天是从登记时刻起算的 24 小时。</p>
      <p className="mt-1">固定组在 45 秒时给一步，自适应组由这个计划自己的练习模型选择（不用、也不改你日常的模型）。两组都可以主动求助。帮助上限至少允许“给一个具体动作”才能参加；只在登记时使用已导入的写作类群体参考。随时可以退出。</p>
      <p className="mt-1 text-muted">只记相对时序、分组和编辑、提示、求助事件，导出不含正文。切到后台会中断这一轮；初测中断可以在分组前重新安排。只想体验的话，用上面的快速演练。</p>
      {why && <p className="mt-1 text-amber-ink">{why}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={!canJoin} onClick={onJoin}>
          同意并登记计划
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  )
}

/** 进行中的一轮验证写作 */
function TrialWriting({ trial, slot, now, act }: { trial: Trial; slot: TrialSlot; now: number; act: Act }) {
  const [text, setText] = useState('')
  const tracker = useRef(newTracker(''))
  const lastInput = useRef(0)
  const composing = useRef(false)
  const [tip, setTip] = useState('')
  const [leaving, setLeaving] = useState(false)
  const shown = slot.events.some((e) => e.kind === 'shown')
  const edited = slot.events.some((e) => e.kind === 'candidate')
  const mode = slot.plan ? ARMS[slot.plan.arm]?.mode : undefined

  // 练习：方案到点、6 秒内没输入、输入法没在选字，才显示一次提示（record 里再核对没求助、没动笔）
  useEffect(() => {
    if (shown || !slot.plan?.arm || composing.current || now - lastInput.current < 6000) return
    if (now - slot.at! < (ARMS[slot.plan.arm].seconds ?? Infinity) * 1000) return
    void act((d) => {
      if (!d.trial || !record(d.trial, 'shown', labNow())) return false
      setTip(practiceTip(ARMS[slot.plan!.arm].mode))
    })
  }, [now, shown, slot, act])

  const measure = (kind: ReturnType<typeof inputKindOf>, value: string) => {
    lastInput.current = labNow()
    if (!trackInput(tracker.current, kind, value)) return
    void act((d) => (d.trial ? record(d.trial, 'candidate', labNow()) : false))
  }

  return (
    <section aria-labelledby="trial-writing-title" className={cx(card, 'border-accent/30')}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px] font-medium text-accent-ink">{PHASE_NAME[slot.phase]} · 独立启动计划</p>
        <span className="tabular-nums text-[15px] font-semibold text-ink" aria-label="剩余时间">
          {clock(slot.at! + TRIAL_DURATION - now)}
        </span>
      </div>
      <h2 id="trial-writing-title" className="mt-1 text-[18px] font-semibold text-ink">
        用一句话通知读者，保留两件事
      </h2>
      <p className="mt-1 text-[14px] text-ink-2">{ITEMS[slot.item]}。</p>
      <div role="status" className="mt-2">
        {tip && (
          <p className="rounded-xl border border-accent/25 bg-accent-softer px-3.5 py-2.5 text-[14px] text-ink">
            {tip}
            {mode === 'guide' && tip !== MORE_TIP && (
              <button type="button" className="ml-2 text-[13px] font-medium text-accent-ink underline underline-offset-2" onClick={() => setTip(MORE_TIP)}>
                下一步
              </button>
            )}
          </p>
        )}
      </div>
      <label htmlFor="trial-pad" className="mt-3 block text-[13px] font-medium text-ink-2">
        写通知
      </label>
      <textarea
        id="trial-pad"
        spellCheck={false}
        autoComplete="off"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onInput={(e) => {
          const ne = e.nativeEvent as InputEvent
          if (ne.isComposing) return
          measure(inputKindOf(ne.inputType), (e.target as HTMLTextAreaElement).value)
        }}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={(e) => {
          composing.current = false
          measure('ime', e.currentTarget.value)
        }}
        className="mt-1 min-h-[120px] w-full rounded-xl border border-line-strong bg-surface p-3 text-[15px] leading-relaxed text-ink outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
      />
      <p role="status" className="mt-1 text-[12px] text-muted">
        {edited ? '已记录改动线索' : '文字只留在这个页面。请保持本页在前台，计时结束自动收好。'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="soft"
          onClick={() =>
            void act((d) => {
              if (!d.trial || !record(d.trial, 'help', labNow())) return false
              setTip(HELP_TIP)
            })
          }
        >
          我需要帮助
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void act((d) => (d.trial ? skip(d.trial, labNow(), labDraw) : false))}>
          跳过本轮
        </Button>
        {leaving ? (
          <Button size="sm" variant="ghost" onClick={() => void act((d) => {
                      if (d.trial) stop(d.trial)
                    })}>
            确认退出整个计划
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setLeaving(true)}>
            退出整个计划
          </Button>
        )}
      </div>
      <p className="mt-3 text-[12px] text-muted">
        {trial.assignment && slot.phase === 'practice' ? '这是练习轮。' : '这一轮不会主动提示。'}主动求助一直可用。
      </p>
    </section>
  )
}

/* ---------------- 研究开关与工具 ---------------- */

function Controls({ data, act, showToast }: { data: ResearchData; act: Act; showToast: (t: string) => void }) {
  return (
    <section aria-labelledby="research-switch" className={card}>
      <SectionHeader title={<span id="research-switch">研究开关与版本</span>} hint="出了问题时先暂停新入组：已有的分配和事件都保留，旧的导出仍能复算。" />
      <label htmlFor="research-paused" className="flex items-start gap-3 py-1">
        <input
          id="research-paused"
          type="checkbox"
          role="switch"
          checked={!!data.pausedNew}
          onChange={(e) => {
            const on = e.target.checked
            void act((d) => {
              d.pausedNew = on || undefined
            })
            showToast(on ? '新入组已暂停：已有记录照旧保留' : '已恢复新入组')
          }}
          className="mt-1 h-4 w-4 shrink-0 accent-accent"
        />
        <span>
          <span className="block text-[14px] font-medium text-ink">暂停新入组</span>
          <span className="block text-[13px] leading-relaxed text-muted">不能再开始新的配对练习或登记新计划。</span>
        </span>
      </label>
      <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-ink-2">
        {PROTOCOL_INFO.map((p) => (
          <li key={p.id}>
            <span className="font-medium text-ink">{p.name}</span>（{p.id}）：{p.note}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Tools() {
  return (
    <section aria-labelledby="research-tools" className={card}>
      <SectionHeader title={<span id="research-tools">离线复算、合成对照和学习资料</span>} hint="这些是开发和研究用的命令行工具，在仓库根目录运行，只读你给它的文件，不连网络。" />
      <ul className="space-y-2 text-[13px] leading-relaxed text-ink-2">
        <li>
          <span className="font-medium text-ink">配对复算</span>：把上面导出的 JSON 交给 <code className="rounded bg-sunken px-1">node research/replay.mjs 文件.json</code>，独立重算每一轮的结果和统计，并核对和页面上的一致。
        </li>
        <li>
          <span className="font-medium text-ink">多人分析</span>：<code className="rounded bg-sunken px-1">node research/transfer.mjs [--roster 名单.json] transfer-*.json</code>。需要另外取得每个人的授权；一个人的变化或缺失的样本不能当作群体效果。
        </li>
        <li>
          <span className="font-medium text-ink">合成策略对照</span>：<code className="rounded bg-sunken px-1">node --import ./test/hooks.mjs research/compare.mjs</code>。全是合成数据，报告标明“合成”，不读任何档案。
        </li>
        <li>
          <span className="font-medium text-ink">学习资料</span>：仓库里的 <code className="rounded bg-sunken px-1">docs/learning/</code>，讲决策策略、延迟反馈、群体参考和偏好复核，带可运行的练习。
        </li>
      </ul>
    </section>
  )
}
