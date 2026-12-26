import type { Task } from '../data/types'
import { classify } from './category'
import type { Burden, Family, FamilyOrUnknown, Round, StartMode } from './types'

/*
 * “本轮”面板用到的内置规则（P2，纯函数，离线可用）：五种固定起步方式、按类别的开头、七种卡点的即时帮助、
 * 近期同类任务的建议。
 *
 * 不调用模型：断网、没有授权时照样能给出可以动手的一步（C10）。模型给的建议在 P5 接进来，失败时退回这里。
 */

/** 五种固定方式。自适应陪跑（auto）另算：要先看说明、本人选了才用（P4） */
export const MODES: StartMode[] = ['quiet', 'nudge', 'direct', 'self', 'guide']

export const MODE_LABEL: Record<StartMode, string> = {
  quiet: '安静开始',
  nudge: '轻声提醒',
  direct: '给我一步',
  self: '我来想一步',
  guide: '逐步引导',
  auto: '自适应陪跑',
}

/** 为什么这样提示（A07：和“为什么做这件事”分开说） */
export const MODE_NOTE: Record<StartMode, string> = {
  quiet: '保持安静，不主动给步骤。需要时可以随时求助。',
  nudge: '只提醒你开始，具体做什么由你决定。',
  direct: '根据任务给出一个具体动作，做完再决定要不要继续。',
  self: '自己选出最容易下手的一步，写下来或直接去做。',
  guide: '依次看三个小动作，按自己的节奏推进。',
  auto: '先留时间让你自己开始；还没动手时，按同类记录决定要不要提示、等多久、给几步。每轮最多主动提示一次。',
}

/** 这几种方式一开始就给了具体动作：之后的动手不算“提示前”（G06 在 P3 用） */
export const ASSIST_MODES = new Set<StartMode>(['direct', 'guide'])

export const isStartMode = (v: unknown): v is StartMode => typeof v === 'string' && (v === 'auto' || (MODES as string[]).includes(v))

/** 每类事三个小动作（“逐步引导”依次给；“给我一步”给第一个） */
const PLANS: Record<Family, [string, string, string]> = {
  job: ['打开职位描述，圈出一条最重要的要求。', '从过去的项目里，选一个相关的例子。', '先写一句你实际做了什么，暂时不用润色。'],
  writing: ['先写一句你最想让读者知道的事。', '在下一行补充一个事实或例子。', '读一遍，删掉一个不必要的词。'],
  study: ['打开材料，找到今天要看的第一小节。', '先看一小段，记下一个关键词。', '合上材料，用自己的话说出一个要点。'],
  home: ['走到要处理的地方，只选一件看得见的东西。', '花一分钟处理这件东西。', '把接下来要用的东西放到手边。'],
  code: ['打开项目，找到这次要改动的一个文件。', '写下一条能观察到的预期行为。', '只运行一个相关测试，看看结果。'],
  other: ['写下做完这件事后，你能看到的一个变化。', '找出完成这个变化需要的一样东西。', '只试着做最小的一步，随时可以停。'],
}

/** 按标题和类别给三个小动作。邮件、外语练习另有起步建议 */
export function startSteps(title: string, family: FamilyOrUnknown): [string, string, string] {
  if (/邮件|回复|email/i.test(title)) return ['打开一封空白草稿，先写称呼。', '写下希望对方知道的一件事。', '补上你希望对方做的下一步，发送前再检查。']
  if (/法语|英语|日语|单词|口语/i.test(title)) return ['打开上次的学习材料，读出第一个短句。', '从里面挑一个词，写下它的意思。', '用这个词说一句自己的话。']
  return PLANS[family === 'unknown' ? 'other' : family]
}

/** 这件事现在算哪一类（给开头用；和轮次里存的训练分类同一套规则） */
export function familyOf(task: Pick<Task, 'title' | 'category'>, manual: FamilyOrUnknown | null = null, classifier = true): FamilyOrUnknown {
  return classify(task.title, task.category, manual, classifier).family
}

/**
 * 本轮面板上的起步提示。direct 优先用这件事自己清单里的下一步（用户的清单），没有清单才用类别开头；
 * guide 用类别的三个小动作，按“下一步”依次显示，不勾掉、不改动正式的步骤清单（C13）
 */
export function promptFor(mode: StartMode, task: Pick<Task, 'title' | 'category' | 'steps' | 'stepsDone'>, family: FamilyOrUnknown, guideStep = 0): { text: string; from: 'steps' | 'rule' | 'none' } {
  // 自适应的提示由决策和计时决定（RoundView），这里不给固定的开头
  if (mode === 'quiet' || mode === 'auto') return { text: '', from: 'none' }
  if (mode === 'nudge') return { text: '时间留给你了，准备好就开始。', from: 'none' }
  if (mode === 'self') return { text: '你最想先动手做哪一小处？', from: 'none' }
  const plan = startSteps(task.title, family)
  if (mode === 'guide') return { text: plan[Math.max(0, Math.min(2, guideStep))], from: 'rule' }
  const done = new Set(task.stepsDone ?? [])
  const next = (task.steps ?? []).find((_, i) => !done.has(i))
  return next ? { text: next, from: 'steps' } : { text: plan[0], from: 'rule' }
}

/* ---------------- 七种卡点（D01–D07） ---------------- */

/**
 * 显示用的七种原因。前六个沿用 V1 已有的原因值（StuckReason），旧记录里的值照旧能读；
 * missing（缺少材料）是 V2 的独立原因，不并进“不知道怎么开始”（D07）
 */
export type HelpReason = 'too_big' | 'unknown' | 'distracted' | 'afraid' | 'boring' | 'tired' | 'missing'

export const HELP_REASONS: HelpReason[] = ['too_big', 'unknown', 'distracted', 'afraid', 'boring', 'tired', 'missing']

export const HELP: Record<HelpReason, { label: string; tip: string; more?: string }> = {
  too_big: { label: '太大了', tip: '把范围缩到一行、一个物品或一个问题。先只碰这一小块。', more: '展开小步核对' },
  unknown: { label: '不知道怎么开始', tip: '打开需要用到的材料，先找到一个可以动手的地方。', more: '给我一个开头' },
  distracted: { label: '分心了', tip: '把无关页面暂时放到一边，回到上次停下的那一行。冒出来的念头可以先记下。' },
  afraid: { label: '怕做不好', tip: '试着写一版只有自己看的草稿，先留着不修改。', more: '换个说法，先试五分钟' },
  boring: { label: '无聊、提不起劲', tip: '挑一个最快能看到结果的小部分，只做十分钟，到了可以停。', more: '换个说法，先试十分钟' },
  tired: { label: '没力气或没睡好', tip: '可以先休息。想继续时，只试 30 秒，再决定要不要停。' },
  missing: { label: '缺少材料', tip: '先把缺的东西写成一个问题，做不依赖它的部分。' },
}

/* ---------------- 近期同类任务的建议（C15） ---------------- */

export interface Recommendation {
  mode: StartMode
  why: string
  /** 样本不足或表现不稳定：沿用偏好 */
  fallback: boolean
}

/**
 * 参考最近 3 次同类、固定方式、不是续做的轮次，只给建议，是否切换由本人决定（拒绝建议不影响开始）。
 * 样本不足 3 次时沿用偏好
 */
export function recommend(rounds: Round[], family: FamilyOrUnknown, fallback: StartMode): Recommendation {
  const sample = rounds
    // 和 V2 一样只看固定方式的轮次：自适应轮次由个人模型学，不混进这个建议
    .filter((r) => r.category.family === family && r.mode && r.mode !== 'auto' && !r.resumed && r.status !== 'open' && r.status !== 'interrupted')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  if (sample.length < 3) return { mode: fallback, why: '先用你偏好的方式。同类的事做过几次之后，再给你建议。', fallback: true }
  const last = sample.slice(0, 3)
  const burden = (b: Burden) => last.filter((r) => r.burden === b).length
  if (burden('many') >= 2) return { mode: 'quiet', why: '最近 3 次同类的事里，至少 2 次觉得提示太多，可以试试安静开始。', fallback: false }
  if (last.filter((r) => r.evidence.helpCount > 0 || r.evidence.started !== 'yes').length >= 2)
    return { mode: 'guide', why: '最近 3 次同类的事里，至少 2 次求助或没看到开始，可以试试逐步引导。', fallback: false }
  if (last.every((r) => r.evidence.started === 'yes' && r.evidence.helpCount === 0 && r.burden !== 'few'))
    return { mode: 'self', why: '最近 3 次同类的事都顺利起步，可以试试自己选第一步。', fallback: false }
  return { mode: fallback, why: '同类的事表现还不稳定，先用你偏好的方式。', fallback: true }
}

/** 五分钟观察窗（启动观察时间，和专注时长分开，C08） */
export const OBSERVE_MS = 5 * 60_000
