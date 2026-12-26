import { useApp } from '../state/store'
import { Button } from '../components/ui'
import { ARMS, CAP_LABEL, isCap } from './adaptive'
import { forecast, reasonText } from './autopilot'
import type { Decision } from './types'

/*
 * 自适应陪跑（P4）的两块共用界面：
 *   AutoExplain  启用前的说明（V2 explainAuto）：看完才能“本次使用”或“设为默认”
 *   AutoWhy      为什么这样提示（H11）：读开始时写下的决策快照，不拿最新的模型预测冒充当时的
 */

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
      <p className="mt-0.5">{reasonText(d.reason)}</p>
      <p className="mt-1 text-muted">
        当时：{period[d.period] ?? d.period} · {effort[d.effort] ?? d.effort} · 帮助上限“{isCap(d.cap) ? CAP_LABEL[d.cap] : d.cap}” · 同类有效记录 {d.n} 轮
        {d.explored ? ' · 这次是探索' : ''}
      </p>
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
