import { Pause, Timer } from 'lucide-react'
import { taskById, useApp } from '../state/store'
import { useNow } from '../lib/hooks'
import { Button } from '../components/ui'
import { MODE_LABEL } from './modes'
import { elapsed } from './session'

/**
 * 首页上方的一行：还有一轮没结束（回到首页、刷新、换了窗口都不会丢）。
 * 只是提醒，不会自己开始新的一轮；在另一个窗口里进行的，可以在这里接着做（C16）
 */
export function RoundBanner() {
  const { state, round, setNowView } = useApp()
  const now = useNow(30_000).getTime()
  const s = round.session
  if (!s) return null
  const task = taskById(state, s.task)
  const mins = Math.floor(elapsed(s, now) / 60_000)
  return (
    <section aria-label="还没结束的一轮" className="mb-4 flex flex-col gap-3 rounded-2xl border border-accent/25 bg-accent-softer p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[12px] font-medium text-accent-ink-2">
          {s.pausedAt !== null ? <Pause size={13} aria-hidden /> : <Timer size={13} aria-hidden />}
          {round.elsewhere ? '在另一个窗口里进行' : s.pausedAt !== null ? '暂停中' : mins < 1 ? '刚开始' : `已专注 ${mins} 分钟`} · {MODE_LABEL[s.mode]}
        </p>
        <p className="wrap-anywhere mt-0.5 text-[15px] font-medium leading-snug text-ink">{task?.title ?? s.title}</p>
      </div>
      {round.elsewhere ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            round.takeOver()
            setNowView('round')
          }}
        >
          在这里接着做
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setNowView('round')}>
          回到本轮
        </Button>
      )}
    </section>
  )
}
