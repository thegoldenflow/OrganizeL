/*
 * 研究页用的钟（P6）。正式运行就是 Date.now()。
 *
 * 只在开发环境（vite 的 import.meta.env.DEV）里认 sessionStorage 的 lab-clock：{"offset": 毫秒, "speed": 倍数, "base": 毫秒}。
 * 走查十六天计划、隔日配对时把钟拨快或加速，不用真等（任务说明要求“实验的等待用快速演练和可控时钟”）：
 *   labNow = base + (Date.now() − base) × speed + offset
 * 页面每 500 毫秒心跳一次，可见性判断要求两次心跳间隔不超过 4 秒，所以 speed 最多用到 6。
 * 生产构建里这段判断恒为假，拨不动。
 */
export function labNow(): number {
  const now = Date.now()
  const env = (import.meta as { env?: { DEV?: boolean } }).env
  if (env?.DEV && typeof sessionStorage !== 'undefined') {
    try {
      const c = JSON.parse(sessionStorage.getItem('lab-clock') ?? 'null') as { offset?: number; speed?: number; base?: number } | null
      if (c) {
        const speed = Number.isFinite(c.speed) && c.speed! > 0 ? Math.min(6, c.speed!) : 1
        const base = Number.isFinite(c.base) ? c.base! : now
        const offset = Number.isFinite(c.offset) ? c.offset! : 0
        return base + (now - base) * speed + offset
      }
    } catch {
      /* 写坏了就用真实时间 */
    }
  }
  return now
}

/** [0,1) 的随机数（分配用） */
export const labDraw = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296
