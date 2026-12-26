import { useApp } from '../state/store'
import { Button } from '../components/ui'
import { ARMS, CAP_LABEL, isCap } from './adaptive'
import { decisionReason, forecast } from './autopilot'
import type { Decision } from './types'

/*
 * 自适应陪跑（P4）的两块共用界面：
 *   AutoExplain  启用前的说明（V2 explainAuto）：看完才能“本次使用”或“设为默认”
 *   AutoWhy      为什么这样提示（H11）：读开始时写下的决策快照，不拿最新的模型预测冒充当时的
 *                P6 加上：群体参考的贡献和各专家占比（I07）、扩展策略正在做的复核（H12）。都读快照，停用群体后新决定自然没有
 */

const pct = (x: number) => `${Math.round(100 * x)}%`
const POLICY_TEXT: Record<string, string> = {
  'contextual.2': '主线策略',
  'contextual.3': '主线策略（群体按表现匹配）',
  'contextual.8': '扩展策略 1.3',
  fallback: '固定起点（模型没算出来）',
}

export function AutoExplain({
  onAccept,
  onCancel,
  once = true,
  onceLabel = '这次用',
}: {
  onAccept: (asDefault: boolean) => void
  onCancel: () => void
  once?: boolean
  onceLabel?: string
}) {
  return (
    <section aria-labelledby="auto-explain-title" className="mt-3 animate-rise rounded-xl border border-accent/25 bg-accent-softer p-4 text-[13px] leading-relaxed text-ink-2">
      <h3 id="auto-explain-title" className="text-[14px] font-semibold text-ink">
        自适应陪跑是怎么陪你的
      </h3>
      <p className="mt-1">先留时间让你自己开始。还没动手时，按你同类事的记录决定要不要提示、等多久（20、45 或 90 秒）、给几步。动手了就不再提醒。</p>
      <p className="mt-1">个人模型只用这个档案的记录，在这台设备上算。前几次一般等 45 秒，之后会比较安静和不同时间、强度的提示。每轮最多主动提示一次；你随时可以求助、点“本轮安静”，或者改用固定方式。</p>
      <p className="mt-1 text-muted">结束时可以确认“前五分钟动手了吗”。可以在“档案与数据”里设帮助上限、允许偶尔试更轻或更晚的提示。下一次同类事的前 20 秒也会算进回顾。</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {once && (
          <Button size="sm" variant="primary" onClick={() => onAccept(false)}>
            {onceLabel}
          </Button>
        )}
        <Button size="sm" variant={once ? 'secondary' : 'primary'} onClick={() => onAccept(true)}>
          设为默认
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          先不用
        </Button>
      </div>
    </section>
  )
}

export function AutoWhy({ d }: { d: Decision }) {
  const arm = ARMS[d.arm]
  const period: Record<string, string> = { night: '夜里', morning: '上午', afternoon: '下午', evening: '晚上', unknown: '时段未知' }
  const effort: Record<string, string> = { easy: '很容易', normal: '一般', hard: '有点难', unknown: '难度没填' }
  return (
    <div className="mt-2 rounded-xl bg-canvas px-3.5 py-3 text-[13px] leading-relaxed text-ink-2">
      <p className="font-medium text-ink">{arm?.label ?? `方案 ${d.arm}`}</p>
      <p className="mt-0.5">{decisionReason(d)}</p>
      <p className="mt-1 text-muted">
        当时：{period[d.period] ?? d.period} · {effort[d.effort] ?? d.effort} · 帮助上限“{isCap(d.cap) ? CAP_LABEL[d.cap] : d.cap}” · 同类有效记录 {d.n} 轮
        {d.explored ? ' · 这次是探索' : ''} · {POLICY_TEXT[d.policy] ?? d.policy}
      </p>
      {d.pooled ? (
        <div className="mt-2">
          <p className="text-[12px] font-medium text-ink-2">群体参考的贡献</p>
          <p className="mt-0.5">
            本轮启动的估计里群体占 {pct(d.poolW ?? 0)}（{d.people ?? 0} 份贡献）
            {(d.poolWN ?? 0) > 0 || (d.poolWB ?? 0) > 0 ? `，下次自主 ${pct(d.poolWN ?? 0)}、提示负担 ${pct(d.poolWB ?? 0)}` : ''}；其余来自你自己的记录。
          </p>
          {d.experts?.length ? (
            <p className="mt-0.5 text-muted">
              群体里各组的占比：{d.experts.map((e) => `偏好“${ARMS[e.arm]?.label ?? e.arm}”的一组 ${pct(e.share)}`).join('，')}，总体 {pct(Math.max(0, 1 - d.experts.reduce((a, e) => a + e.share, 0)))}。
            </p>
          ) : null}
        </div>
      ) : d.pkg ? (
        <p className="mt-1 text-[12px] text-muted">导入着群体包，但这一轮选中的方案没有用到群体估计。</p>
      ) : null}
      {d.change ? (
        <div className="mt-2">
          <p className="text-[12px] font-medium text-ink-2">正在复核</p>
          <p className="mt-0.5">
            原来常用的“{ARMS[d.change.from]?.label ?? d.change.from}”最近几次不太顺，已复核 {d.change.age} 轮
            {d.change.to !== null ? `；“${ARMS[d.change.to]?.label ?? d.change.to}”在复核中多次成功，暂时多参考它` : ''}
            {d.change.cand !== undefined ? `；候选“${ARMS[d.change.cand]?.label ?? d.change.cand}”提名后又成功 ${d.change.got?.[0] ?? 0} / ${d.change.got?.[1] ?? 0} 次，需要 ${d.change.need ?? 0} 次` : ''}。
          </p>
          <p className="mt-0.5 text-[12px] text-muted">这只是近期记录的信号，不等于你的偏好已经变了；复核结束后回到长期记录。</p>
        </div>
      ) : null}
      <p className="mt-2 text-[12px] font-medium text-ink-2">本轮开始前的模型预测</p>
      <ul className="mt-0.5 space-y-0.5">
        {forecast(d).map((f) => (
          <li key={f.label} className="flex justify-between gap-3">
            <span>{f.label}</span>
            <span className="tabular-nums text-ink">{f.value}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[12px] text-muted">各项累计 5 个标签后才显示百分比，只作参考。这是当时的预测，之后的记录不会改它。</p>
    </div>
  )
}

/** 选“自适应陪跑”：没看过说明就先看说明 */
export function useAutoAccept() {
  const { coach, showToast } = useApp()
  return (asDefault: boolean) => {
    coach.setSettings(asDefault ? { autoOk: true, mode: 'auto' } : { autoOk: true })
    showToast(asDefault ? '默认改成了自适应陪跑，下次开始时生效' : '已启用自适应陪跑，默认方式不变')
  }
}
