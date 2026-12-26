import type { Cap } from '../coach/adaptive'
import { choose } from '../coach/bandit'
import type { Prior } from '../coach/cohort'
import type { AutoContext, FamilyModel } from '../coach/model'

/*
 * 研究协议的版本登记（P6，K03、K06）。研究流程只按这里登记的版本运行，不读日常设置里的策略版本：
 *
 *   - 配对实验 paired-writing.v1：时长、间隔、晚到容忍、可见性心跳都固定在 pairs.ts
 *   - 独立启动验证 transfer.1：登记时把练习策略（contextual.2，V2 主线的 choose，不是日常可切换的 daily）、
 *     模型版本（logit.1）、帮助上限和当时的群体参考快照写进计划。之后日常换成扩展策略、导入新的群体包，
 *     已登记的计划照旧按原方案（K06）。计划里记的策略在这里找不到（例如以后删了某个版本），就保留事件、停止自动干预
 *
 * 练习模型是计划自己的（trial.ts 的 t.model），只从这个计划的练习轮次学；日常模型从陪跑事件重建，两边互不混入。
 * 主线 choose 的行为由 test/p6.test.ts 里的固定样例锁住：改了就要登记一个新版本，而不是悄悄改掉旧协议。
 */

export const TRIAL_SCHEMA = 'transfer.1'

export type TrialPolicy = (m: FamilyModel | undefined, ctx: AutoContext, cap: Cap, prior: Prior | null) => { arm: number; reason: string; policy: string; version: string; pooled: boolean; prefix?: string }

/** 研究能用的练习策略。键是写进计划的版本号 */
export const TRIAL_POLICIES: Record<string, TrialPolicy> = {
  'contextual.2': (m, ctx, cap, prior) => {
    const c = choose(m, ctx, cap, null, false, prior)
    return { arm: c.arm, reason: c.reason, policy: c.policy, version: c.version, pooled: !!c.predicted.pool, ...(c.prefix ? { prefix: c.prefix } : {}) }
  },
}

/** 新登记的计划锁定的版本 */
export const CURRENT_TRIAL_LOCK = { policy: 'contextual.2', model: 'logit.1' } as const

export const PROTOCOL_INFO = [
  { id: 'paired-writing.v1', name: '双任务写作', note: '快速演练 2 × 30 秒（间隔 15 秒）；定时练习 2 × 5 分钟（间隔 24 小时）。A 到点、页面可见、晚到 ≤ 3 秒才分配一次。' },
  { id: 'transfer.1', name: '十六天独立启动验证', note: '第 0 天两轮初测，第 1–6 天每天一轮练习，第 8、15 天各两轮无提示复测。练习策略锁定 contextual.2 / logit.1。' },
] as const
