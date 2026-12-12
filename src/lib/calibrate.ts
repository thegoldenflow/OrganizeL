import type { Category, Task } from '../data/types'

/** 至少要有这么多件同类事的实际用时，才拿出来对照，少了说明不了什么 */
export const MIN_SAMPLES = 5

export type Calibration = { median: number; count: number }

const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b)
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2)
}

/**
 * 按同类事的“实际用时中位数”校准预计时间（成人 ADHD-CBT 手册：用真实数据做计划，不靠感觉）。
 * 只用做完、并且在简洁视图里打开计时记过时间的事；不评价快慢，只给一个参考数。
 */
export function calibrationFor(tasks: Task[], category: Category, exceptId?: string): Calibration | null {
  const mins = tasks
    .filter((t) => t.id !== exceptId && t.category === category && t.status === 'done' && (t.actualMins ?? 0) > 0)
    .map((t) => t.actualMins as number)
  if (mins.length < MIN_SAMPLES) return null
  return { median: median(mins), count: mins.length }
}
