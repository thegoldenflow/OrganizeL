import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Pointer } from 'lucide-react'
import { tourHand, type HandTarget } from '../lib/tourHand'

const SIZE = 34
// lucide 的 Pointer 图标在 24×24 网格里，食指指尖大约在 (8, 2)：把指尖对准落点
const TIP_X = (8 / 24) * SIZE
const TIP_Y = (2 / 24) * SIZE

/**
 * 导览里那只“一下一下点”的小手：指尖对准被照亮的目标，滚动、窗口变化时每帧跟着对齐。
 * 只是示意，不挡点击（pointer-events: none），读屏软件也不读（说明在导览的气泡里）。
 */
export function TourHand() {
  const target = useSyncExternalStore(tourHand.subscribe, tourHand.get)
  const [pt, setPt] = useState<{ for: HandTarget; x: number; y: number } | null>(null)

  useEffect(() => {
    if (!target) return
    let raf = 0
    const tick = () => {
      const r = target.el.getBoundingClientRect()
      const x = Math.round(r.left + r.width * target.at.x)
      const y = Math.round(r.top + r.height * target.at.y)
      setPt((p) => (p && p.for === target && p.x === x && p.y === y ? p : { for: target, x, y }))
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [target])

  if (!target || pt?.for !== target) return null
  return createPortal(
    <div aria-hidden className="tour-hand" style={{ left: pt.x, top: pt.y }}>
      <span className="tour-hand-ripple" />
      <Pointer size={SIZE} strokeWidth={1.6} className="tour-hand-icon" style={{ marginLeft: -TIP_X, marginTop: -TIP_Y }} />
    </div>,
    document.body,
  )
}
