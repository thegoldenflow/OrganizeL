import type { Category } from '../data/types'
import type { CategorySnap, Family, FamilyOrUnknown } from './types'

/*
 * 训练分类（B09）。规划分类 Task.category 仍然决定规划页的分组，这里另算一份“这一轮属于哪类事”，
 * 只用来分开各类事的陪跑历史：同一个“个人项目”可能这一轮在写代码，下一轮在写文章。
 *
 * 顺序：本人选过的 > 标题里明确的词 > 规划分类能直接对应的（求职、学习、生活）> 未知。
 * 没有可靠对应时就是未知，不硬猜成“其他”。
 */

export const FAMILY_LABEL: Record<FamilyOrUnknown, string> = {
  job: '求职',
  writing: '写作',
  study: '学习',
  home: '生活',
  code: '编程',
  other: '其他',
  unknown: '未分类',
}

export const FAMILIES: Family[] = ['job', 'writing', 'study', 'home', 'code', 'other']

/** 规则改了就换版本号：旧轮次里存着当时的版本 */
export const RULE_VERSION = 'family.1'

/** 标题里的词 → 分类。先判断更具体的（求职、编程），再判断宽泛的（写作、学习、生活） */
const RULES: [Family, RegExp][] = [
  ['job', /简历|投递|职位|岗位|求职|面试|招聘|offer|resume|interview|\bjob\b/i],
  ['code', /代码|编程|程序|调试|bug|接口|单元测试|部署|debug|\bcode\b|coding/i],
  ['writing', /写|邮件|报告|论文|文档|文章|回复|稿|email|write|essay/i],
  ['study', /学|练习|复习|课程|背单词|读书|阅读|英语|法语|study|course|read/i],
  ['home', /洗|收拾|清理|打扫|房间|家务|做饭|买菜|clean|laundry/i],
]

const FROM_PLANNING: Partial<Record<Category, Family>> = { 求职: 'job', 学习: 'study', 生活: 'home' }

export function familyFromTitle(title: string): Family | null {
  for (const [family, re] of RULES) if (re.test(title)) return family
  return null
}

/**
 * 开始一轮时算分类。
 * manual：本人对这件事选过的分类（coach/rounds.ts 的 taskOverride）。
 * classifier：按标题、按规划分类推断是否打开。关掉时只用本人选的，其余都是未知（B09 的回退）。
 */
export function classify(title: string, planning: Category | undefined, manual: FamilyOrUnknown | null, classifier = true): CategorySnap {
  if (manual) return { family: manual, source: 'manual', version: RULE_VERSION }
  if (classifier) {
    const byTitle = familyFromTitle(title)
    if (byTitle) return { family: byTitle, source: 'rule', version: RULE_VERSION }
    const byPlanning = planning ? FROM_PLANNING[planning] : undefined
    if (byPlanning) return { family: byPlanning, source: 'planning', version: RULE_VERSION }
  }
  return { family: 'unknown', source: 'none', version: RULE_VERSION }
}

export const SOURCE_LABEL: Record<CategorySnap['source'], string> = {
  rule: '按标题推断',
  planning: '按规划分类',
  manual: '你选的',
  none: '没有可靠的对应',
}
