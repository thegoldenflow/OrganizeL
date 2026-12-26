import { score, type Stage } from './pairs'

/*
 * 行动回顾里“独立复测”那一格（P6，K05）：只读研究记录里十六天计划第 15 天的两轮，算求助前动笔的次数。
 * 单独一个小文件，回顾页（主包）不用把整套研究模块一起加载；口径和 trial.ts 的 summary 一样。
 */
export function retestText(raw: string | null): string {
  try {
    const d = JSON.parse(raw ?? 'null') as { trial?: { slots?: ({ phase: string } & Stage)[] } } | null
    const slots = d?.trial?.slots?.filter((s) => s.phase === 'retain') ?? []
    if (slots.length !== 2) return '—'
    const values = slots.map((s) => score(s, 300_000).independent).filter((x) => x != null)
    if (values.length !== slots.length) return '—'
    return `${values.reduce((a: number, b) => a + (b ?? 0), 0)} / 2`
  } catch {
    return '—'
  }
}
