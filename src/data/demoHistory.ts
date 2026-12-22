import type { Activity, ActivityType, Category, Scenario } from './types'
import { addDays, dayOf, isoDate, pastAt, startOfDay, timeZone } from '../lib/dates'

/*
 * 演示账号的模拟历史（统计用）：过去 3 周的行为记录，存进服务器的 activity 表（source = demo）。
 * 演示账号换成新的演示数据（第一次打开、切场景、重置演示、升级格式）时整份换掉。
 *
 * 用固定的随机种子，每次生成的规律一样，只是日期跟着今天走。故意放进去的规律，方便以后演示统计：
 *   - 完成节奏：工作日每天 2–3 件，周六少一点，周日基本不安排（对应“周日不安排任务”）
 *   - 预估 vs 实际：求职、学习、个人项目总是低估（实际约是预计的 1.4–1.5 倍），生活类偏差小（约 1.2 倍）
 *   - 时段规律：上午效率最高，下午最容易卡住、用时最长，晚上 9 点半以后基本不做
 *   - 卡住：最常见的是“这一步太大”，其次“担心做不好”“提不起劲”；精力低的那几天是“太累了”；
 *           卡住的事大约七成后来做完了
 *   - 精力：每周有一天精力偏低，第二天早上恢复
 *   - 约时间：约好第二天早上做，实际开始常常晚一些
 * 最近 6 天和演示数据（seed.ts）里的故事一一对应：同样的事项 id、同样的完成时间。
 */

/** 可复现的随机数（mulberry32） */
function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface PoolTask {
  title: string
  category: Category
  est: number
  /** 实际 / 预估 的大致倍数 */
  bias: number
}

const POOL: PoolTask[] = [
  { title: '整理过去做过的项目清单', category: '求职', est: 30, bias: 1.5 },
  { title: '更新领英上的个人简介', category: '求职', est: 20, bias: 1.4 },
  { title: '看 3 篇面经，记下常问的问题', category: '求职', est: 30, bias: 1.6 },
  { title: '列出想投的公司名单', category: '求职', est: 25, bias: 1.5 },
  { title: '给简历换一个更清楚的模板', category: '求职', est: 40, bias: 1.7 },
  { title: '整理 GitHub 置顶的仓库', category: '求职', est: 30, bias: 1.4 },
  { title: '给二手书项目补一份 README', category: '求职', est: 25, bias: 1.6 },
  { title: '看《数据密集型应用系统设计》第 3 章', category: '学习', est: 40, bias: 1.2 },
  { title: '看《数据密集型应用系统设计》第 4 章', category: '学习', est: 40, bias: 1.25 },
  { title: '刷 2 道 LeetCode 中等题', category: '学习', est: 45, bias: 1.2 },
  { title: '复习 SQL 窗口函数', category: '学习', est: 30, bias: 1.1 },
  { title: '看一节 Python 并发的课', category: '学习', est: 25, bias: 1.15 },
  { title: '交这个月的水费', category: '生活', est: 10, bias: 0.9 },
  { title: '去快递站取件', category: '生活', est: 15, bias: 1 },
  { title: '洗衣服、晾好', category: '生活', est: 20, bias: 0.9 },
  { title: '给妈妈打个电话', category: '生活', est: 15, bias: 1.2 },
  { title: '预约下个月洗牙', category: '生活', est: 10, bias: 0.8 },
  { title: '整理衣柜', category: '生活', est: 30, bias: 1 },
  { title: '给记账小程序修一个导入的 bug', category: '个人项目', est: 30, bias: 1.8 },
  { title: '把博客的评论功能关掉', category: '个人项目', est: 20, bias: 1.6 },
]

/** 精力偏低的那几天（几天前） */
const LOW_DAYS = new Set([17, 12, 8])

type Slot = 'morning' | 'afternoon' | 'evening'
/** 每个时段：从几点开始、用时倍数、卡住的概率 */
const SLOT: Record<Slot, { start: [number, number]; slow: number; stuck: number }> = {
  morning: { start: [9 * 60, 10 * 60 + 30], slow: 0.9, stuck: 0.12 },
  afternoon: { start: [14 * 60, 16 * 60], slow: 1.25, stuck: 0.5 },
  evening: { start: [20 * 60, 21 * 60], slow: 1.1, stuck: 0.25 },
}

export function demoHistory(scenario: Scenario = 'normal'): Activity[] {
  const r = rng(20261221)
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  const tz = timeZone()
  const out: Activity[] = []
  let n = 0
  /** daysAgo 天前、当天第 minute 分钟（可以超过 60，会自动进位） */
  const T = (daysAgo: number, minute: number) => pastAt(daysAgo, 0, minute)
  const add = (type: ActivityType, at: string, x: { taskId?: string; stageId?: string; data?: Record<string, unknown> } = {}) => {
    const d = new Date(at)
    const a: Activity = { id: `demo-${(n++).toString(36)}`, at, tz, offsetMin: -d.getTimezoneOffset(), day: dayOf(d), type, source: 'demo' }
    if (x.taskId) a.taskId = x.taskId
    if (x.stageId) a.stageId = x.stageId
    if (x.data) a.data = Object.fromEntries(Object.entries(x.data).filter(([, v]) => v !== undefined))
    out.push(a)
  }
  const mins = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 60_000)

  /* ---------- 前两周：整理求职材料（模拟的事项，不在演示数据里，记录里带着标题） ---------- */

  add('direction_set', T(21, 9 * 60), { data: { title: '先把求职材料整理好，想清楚方向', kind: 'job', stages: 1, replan: false } })
  add('stage_started', T(21, 9 * 60), { stageId: 'h-s0', data: { title: '整理已有材料' } })

  let taskNo = 0
  let plannedFor: { daysAgo: number; planAt: string } | null = null
  for (let d = 21; d >= 1; d--) {
    const date = new Date(T(d, 12 * 60))
    const weekday = date.getDay()
    const low = LOW_DAYS.has(d)
    const story = d <= 6 // 最近 6 天：演示数据里的故事，下面单独写
    add('app_opened', T(d, between(8 * 60 + 30, 9 * 60 + 40)), { data: { gapDays: 1, energy: low ? 'normal' : LOW_DAYS.has(d + 1) ? 'low' : 'normal' } })
    if (LOW_DAYS.has(d + 1)) add('energy_set', T(d, 9 * 60 + 45), { data: { from: 'low', to: 'normal', via: 'menu' } })
    if (low) add('energy_set', T(d, 9 * 60 + 50), { data: { from: 'normal', to: 'low', via: pick(['menu', 'assistant'] as const) } })

    // 维持安排：周三、周六晚饭后散步；周四顺路去超市
    if (weekday === 3 || weekday === 6) {
      add('task_done', T(d, 19 * 60 + between(20, 50)), { taskId: 'm-walk', data: { title: '晚饭后散步 30 分钟', category: '生活', bucket: 'maintain', via: 'complete', recurring: true } })
    }
    if (weekday === 4) {
      add('task_done', T(d, 18 * 60 + between(40, 70)), { taskId: 'm-grocery', data: { title: '去超市补一次货', category: '生活', bucket: 'maintain', via: 'complete', recurring: true } })
    }

    // 这一天做几件：周日基本不安排；周六少；精力低的那天只做一件。
    // 最近 6 天的主线是演示数据里的故事（下面单独写），这里只在下午加一件生活或学习的事
    const count = story ? (weekday === 0 ? 0 : between(0, 1)) : weekday === 0 ? (r() < 0.3 ? 1 : 0) : low ? 1 : weekday === 6 ? between(1, 2) : between(2, 3)
    // 精力低的那天上午没做成，下午才勉强做一件
    const slots: Slot[] = low || story ? (['afternoon'] as Slot[]).slice(0, count) : (['morning', 'afternoon', 'evening'] as Slot[]).slice(0, count)
    if (count) add('app_opened', T(d, 19 * 60 + between(50, 70)), { data: { gapDays: 0, energy: low ? 'low' : 'normal' } })

    for (const slot of slots) {
      const p = weekday === 0 || low ? pick(POOL.filter((x) => x.category === '生活')) : story ? pick(POOL.filter((x) => x.category === '生活' || x.category === '学习')) : pick(POOL)
      const id = `h-t${++taskNo}`
      const s = SLOT[slot]
      let start = between(s.start[0], s.start[1])
      // 前一天晚上约好了今天早上做：开始时间常常比约的晚一点
      if (slot === 'morning' && plannedFor?.daysAgo === d) {
        start = 9 * 60 + 30 + between(-5, 40)
        add('plan_started', T(d, start), { taskId: id, data: { planAt: plannedFor.planAt, lateMins: start - (9 * 60 + 30) } })
      }
      const createdDaysAgo = Math.min(21, d + between(0, 4))
      const createdAt = T(createdDaysAgo, createdDaysAgo === d ? Math.min(start - 30, 8 * 60 + between(0, 50)) : between(20 * 60, 22 * 60))
      const life = p.category === '生活'
      add('task_created', createdAt, {
        taskId: id,
        stageId: life || story ? undefined : 'h-s0',
        data: { title: p.title, category: p.category, bucket: life ? 'inbox' : 'plan', via: life ? 'inbox' : 'plan', estimateMins: p.est },
      })
      const startedAt = T(d, start)
      const via = life ? 'self' : pick(['ai', 'self', 'focus', 'focus'] as const)
      add('work_started', startedAt, { taskId: id, data: { via, first: true, title: p.title, category: p.category, estimateMins: p.est, stepIndex: 0, stepsTotal: 3, stepsDone: 0 } })

      let t = start
      // 卡住：精力低的那天就是因为“太累了”
      const stuck = low || r() < s.stuck
      let gaveUp = false
      if (stuck) {
        t += between(3, 12)
        const reason = low ? 'tired' : pick(['too_big', 'too_big', 'too_big', 'afraid', 'afraid', 'boring', 'boring', 'distracted', 'unknown'] as const)
        add('stuck', T(d, t), { taskId: id, data: { reason, title: p.title, category: p.category, bucket: life ? 'inbox' : 'plan', stepIndex: between(0, 1), stepsTotal: 3, stepsDone: 0, energy: low ? 'low' : 'normal' } })
        if (reason === 'too_big') add('unstuck', T(d, t + between(4, 9)), { taskId: id, data: { how: 'small_step', stepIndex: 0 } })
        gaveUp = r() < 0.3
      }

      // 实际用时：预估 × 这类事的偏差 × 这个时段的快慢，再加一点随机
      const actual = Math.max(5, Math.round(p.est * p.bias * s.slow * (0.8 + r() * 0.4) * (low ? 1.2 : 1)))
      const focused = gaveUp ? Math.round(actual * (0.3 + r() * 0.3)) : actual
      let timerShown = false
      // 求职、学习、项目都在简洁视图里做；生活类的一半在简洁视图里做（有专注时长），另一半在“我来做”里勾完就算
      if (!life || r() < 0.5) {
        timerShown = r() < 0.4
        const away = between(0, 6)
        add('focus_start', T(d, t + 1), { taskId: id, data: { session: `${id}-f`, timerShown } })
        add('focus_end', T(d, t + 1 + focused + away), {
          taskId: id,
          data: {
            session: `${id}-f`,
            secs: focused * 60,
            mins: focused,
            wallSecs: (focused + away) * 60,
            timerShown,
            endedBy: gaveUp ? 'exit' : 'done',
            stepsDone: gaveUp ? 1 : 3,
            captured: r() < 0.3 ? 1 : 0,
          },
        })
        t += 1 + focused + away
      } else t += focused

      const endAt = T(d, t)
      if (gaveUp) {
        add('task_moved', T(d, t + 2), { taskId: id, data: { title: p.title, category: p.category, from: life ? 'inbox' : 'plan', to: 'later', via: 'manual' } })
        continue
      }
      add('task_done', endAt, {
        taskId: id,
        stageId: life || story ? undefined : 'h-s0',
        data: {
          title: p.title,
          category: p.category,
          bucket: life ? 'inbox' : 'plan',
          via: via === 'ai' ? 'adopt' : 'complete',
          estimateMins: p.est,
          timerMins: timerShown ? focused : undefined,
          createdAt,
          startedAt,
          leadMins: mins(createdAt, endAt),
          workMins: mins(startedAt, endAt),
          steps: 3,
          stepsDone: 3,
        },
      })
      if (!life && r() < 0.4) add('feedback', T(d, t + 1), { taskId: id, data: { level: actual > p.est * 1.5 ? 'hard' : pick(['ok', 'ok', 'more'] as const) } })
    }

    // 晚上：有时约好明天早上做（明天是工作日、精力正常、还在前两周里）；有几晚到点提醒后选了“今天到这里”。
    // 日期跟着今天走，星期几每天不同：到第 9 天还没约过就约一次，保证历史里一定有“约了时间”的例子
    const nextWeekday = (weekday + 1) % 7
    const canPlan = count > 0 && nextWeekday >= 1 && nextWeekday <= 5 && !LOW_DAYS.has(d - 1) && d - 1 > 6
    if (canPlan && (r() < 0.5 || (!plannedFor && d <= 9))) {
      const planAt = T(d - 1, 9 * 60 + 30)
      add('plan_set', T(d, 21 * 60 + between(0, 20)), { taskId: `h-t${taskNo + 1}`, data: { planAt, rebook: false, leadMins: mins(T(d, 21 * 60 + 10), planAt) } })
      plannedFor = { daysAgo: d - 1, planAt }
    }
    if (count && r() < 0.3) add('rest_decision', T(d, 21 * 60 + between(30, 45)), { data: { decision: r() < 0.8 ? 'stop' : 'continue' } })
  }
  add('stage_done', T(7, 21 * 60), { stageId: 'h-s0', data: { title: '整理已有材料', startedAt: T(21, 9 * 60), stageMins: mins(T(21, 9 * 60), T(7, 21 * 60)) } })

  /* ---------- 最近 6 天：和 seed.ts 的演示数据一一对应 ---------- */

  const created = T(6, 9 * 60)
  add('direction_set', created, { data: { title: '找到合适的软件／AI 工程师岗位', kind: 'job', stages: 3, movedToLater: 0, replan: true } })
  add('stage_started', created, { stageId: 's1', data: { title: '澄清目标岗位' } })
  const planTasks: [string, string, string, number | undefined][] = [
    ['t-browse', '浏览 10 个岗位描述，标出共同要求', 's1', 30],
    ['t-roles', '选出 3 个示例岗位作为参照', 's1', 20],
    ['t-project', '为示例岗位改写一段项目经历', 's2', 20],
    ['t-skills', '调整技能栏的顺序和措辞', 's2', 15],
    ['t-intro', '准备一段 1 分钟自我介绍', 's2', 25],
    ['t-pick', '挑出第一轮要投的 5 个岗位', 's3', 30],
    ['t-apply', '完成第一轮针对性投递', 's3', undefined],
    ['t-review', '两周后回看回复情况，决定是否调整', 's3', 20],
  ]
  for (const [id, title, stageId, est] of planTasks) {
    add('task_created', created, { taskId: id, stageId, data: { title, category: '求职', bucket: 'plan', via: 'replan', estimateMins: est } })
  }

  // t-browse：第 5 天上午在简洁视图里做完，开着计时，41 分钟（预计 30）
  add('work_started', T(5, 9 * 60 + 35), { taskId: 't-browse', stageId: 's1', data: { via: 'focus', first: true, title: '浏览 10 个岗位描述，标出共同要求', category: '求职', estimateMins: 30 } })
  add('focus_start', T(5, 9 * 60 + 35), { taskId: 't-browse', data: { session: 'demo-f1', timerShown: true } })
  add('focus_end', T(5, 10 * 60 + 18), { taskId: 't-browse', data: { session: 'demo-f1', secs: 41 * 60, mins: 41, wallSecs: 43 * 60, timerShown: true, endedBy: 'done', stepsDone: 3, captured: 1 } })
  add('task_done', T(5, 10 * 60 + 20), {
    taskId: 't-browse',
    stageId: 's1',
    data: { title: '浏览 10 个岗位描述，标出共同要求', category: '求职', bucket: 'plan', via: 'complete', estimateMins: 30, timerMins: 41, createdAt: created, startedAt: T(5, 9 * 60 + 35), leadMins: mins(created, T(5, 10 * 60 + 20)), workMins: 45, steps: 0, stepsDone: 0 },
  })

  // t-roles：第 4 天晚上 AI 先写了草稿，改完采用
  add('app_opened', T(4, 12 * 60 + 25), { data: { gapDays: 0, energy: 'normal' } })
  add('outcome_added', T(4, 12 * 60 + 30), { data: { outcomeId: 'o1', title: '向学长请教简历方向', status: 'waiting' } })
  add('work_started', T(4, 20 * 60 + 38), { taskId: 't-roles', stageId: 's1', data: { via: 'ai', first: true, title: '选出 3 个示例岗位作为参照', category: '求职', estimateMins: 20 } })
  add('artifact_drafted', T(4, 20 * 60 + 40), { taskId: 't-roles', data: { artifactId: 'a-roles', reworking: false, kind: 'list' } })
  add('focus_start', T(4, 20 * 60 + 41), { taskId: 't-roles', data: { session: 'demo-f2', timerShown: true } })
  add('focus_end', T(4, 21 * 60 + 4), { taskId: 't-roles', data: { session: 'demo-f2', secs: 23 * 60, mins: 23, wallSecs: 23 * 60, timerShown: true, endedBy: 'exit', stepsDone: 0, captured: 0 } })
  add('artifact_adopted', T(4, 21 * 60 + 5), { taskId: 't-roles', data: { artifactId: 'a-roles', title: '目标岗位对比（3 个示例岗位）', use: 'result' } })
  add('task_done', T(4, 21 * 60 + 5), {
    taskId: 't-roles',
    stageId: 's1',
    data: { title: '选出 3 个示例岗位作为参照', category: '求职', bucket: 'plan', via: 'adopt', estimateMins: 20, timerMins: 24, createdAt: created, startedAt: T(4, 20 * 60 + 38), leadMins: mins(created, T(4, 21 * 60 + 5)), workMins: 27, steps: 0, stepsDone: 0, artifactId: 'a-roles' },
  })
  add('feedback', T(4, 21 * 60 + 6), { taskId: 't-roles', data: { level: 'ok' } })
  add('stage_done', T(4, 21 * 60 + 10), { stageId: 's1', data: { title: '澄清目标岗位', startedAt: created, stageMins: mins(created, T(4, 21 * 60 + 10)) } })
  add('stage_started', T(4, 21 * 60 + 10), { stageId: 's2', data: { title: '准备与岗位对应的材料' } })

  add('outcome_updated', T(3, 19 * 60 + 40), { data: { outcomeId: 'o1', title: '向学长请教简历方向', from: 'waiting', to: 'positive', waitedMins: mins(T(4, 12 * 60 + 30), T(3, 19 * 60 + 40)) } })
  add('outcome_added', T(2, 18 * 60), { data: { outcomeId: 'o2', title: '在技术社区提问：AI 应用岗更看重什么', status: 'waiting' } })
  add('task_moved', T(2, 20 * 60 + 15), { taskId: 'l-blog', data: { title: '给个人博客换一个主题', category: '个人项目', from: 'inbox', to: 'later', via: 'manual' } })

  // 第 1 天晚上：随手记下 5 件事
  const captures: [string, string, number][] = [
    ['i-lin', '问一下小林，他们组最近还招不招人', 22 * 60 + 14],
    ['i-bike', '自行车后胎又没气了，要么自己补，要么拿去车行', 22 * 60 + 16],
    ['i-french', '学法语', 22 * 60 + 17],
    ['i-ddia', '看完《数据密集型应用系统设计》第 5 章', 22 * 60 + 19],
    ['i-app', '给记账小程序加导出 Excel 的功能，之前答应过朋友', 22 * 60 + 21],
  ]
  add('app_opened', T(1, 22 * 60 + 12), { data: { gapDays: 0, energy: 'normal' } })
  // 在“准备材料”阶段加了一件，先存着没拆（steps: 0）
  add('task_created', T(1, 22 * 60 + 13), {
    taskId: 't-github',
    stageId: 's2',
    data: { title: '整理 GitHub 主页，置顶两个和岗位相关的项目', category: '求职', bucket: 'plan', via: 'plan', steps: 0 },
  })
  for (const [id, title, m] of captures) add('task_created', T(1, m), { taskId: id, data: { title, category: '其他', bucket: 'inbox', via: 'inbox' } })
  // 记账小程序：先存成一个方向，还没拆成路线
  add('direction_saved', T(1, 22 * 60 + 25), { data: { title: '把记账小程序做到能上线', hasRoute: true } })

  // 今天早上
  add('app_opened', T(0, 8 * 60 + 38), { data: { gapDays: 1, energy: 'normal', focusTaskId: 't-project' } })
  const inDays = (k: number) => isoDate(addDays(startOfDay(), k))
  for (const [id, title, m, due] of [
    ['i-roleb', '示例岗位 B 的内推快截止了，还没想好要不要投', 8 * 60 + 40, inDays(6)],
    ['i-bill', '交这个月的电费', 8 * 60 + 42, inDays(3)],
    ['i-desk', '整理一下电脑桌面', 8 * 60 + 45, undefined],
  ] as const) {
    add('task_created', T(0, m), { taskId: id, data: { title, category: '其他', bucket: 'inbox', via: 'inbox', due } })
  }

  if (scenario === 'resume') {
    add('work_started', T(3, 21 * 60 + 5), { taskId: 't-project', stageId: 's2', data: { via: 'ai', first: true, title: '为示例岗位改写一段项目经历', category: '求职', estimateMins: 20 } })
    add('artifact_drafted', T(3, 21 * 60 + 5), { taskId: 't-project', data: { artifactId: 'a-project', reworking: false, kind: 'rewrite' } })
    add('paused', T(3, 21 * 60 + 40), { taskId: 't-project', data: { artifactId: 'a-project', where: '第 2 条：推荐功能的落地过程' } })
  }
  if (scenario === 'low') add('energy_set', T(0, 9 * 60 + 12), { data: { from: 'normal', to: 'low', via: 'assistant' } })

  // 还没到的时间不记（比如现在才早上 7 点，今天 8 点多的记录就先不要）
  const nowMs = Date.now()
  return out.filter((a) => Date.parse(a.at) <= nowMs).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}
