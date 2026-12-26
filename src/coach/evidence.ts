/*
 * 什么样的输入算“有效编辑”（G01 的动手证据之一）。
 *
 * 只认自己敲出来的字：键盘输入和输入法选字。粘贴、拖进来、程序填进去的（AI 草稿、示例）都不算，
 * 删字、换行也不算。连续几次输入里新增的字母、数字或汉字累计到 4 个、而且至少 3 种不同的字，才算一次有效编辑：
 * 防止随手敲一两个键、按住一个键不放被当成动手。
 *
 * 每次比较的是“上一次输入后的内容”和“这一次的内容”中间改了哪一段，而不是和最初的内容比：
 * 一段长文字两头各敲一个字，中间没动过的字不会被算进去。
 */

export type InputKind = 'typed' | 'ime' | 'paste' | 'other'

/** 浏览器 input 事件的 inputType → 我们关心的几类 */
export function inputKindOf(inputType: string | undefined): InputKind {
  if (inputType === 'insertText') return 'typed'
  if (inputType === 'insertCompositionText' || inputType === 'insertFromComposition') return 'ime'
  if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop' || inputType === 'insertFromPasteAsQuotation') return 'paste'
  return 'other'
}

export interface EditTracker {
  /** 上一次输入之后的内容 */
  last: string
  /** 最近敲进去的字（最多留 32 个） */
  typed: string[]
}

export const newTracker = (initial = ''): EditTracker => ({ last: initial, typed: [] })

/** 只留字母、数字和汉字，全角半角统一 */
const letters = (s: string) => Array.from(s.normalize('NFKC')).filter((c) => /[\p{L}\p{N}]/u.test(c))

/** 这次和上次相比，中间新出现的那一段字 */
function inserted(before: string, after: string) {
  const a = letters(before)
  const b = letters(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return b.slice(head, b.length - tail)
}

/**
 * 记下一次输入，返回这一次之后是否已经够得上有效编辑。
 * 粘贴和其他非键盘输入会清掉累计（之后要重新敲够），并把基准换成现在的内容。
 */
export function trackInput(t: EditTracker, kind: InputKind, value: string): boolean {
  if (kind !== 'typed' && kind !== 'ime') {
    t.typed = []
    t.last = value
    return false
  }
  t.typed = [...t.typed, ...inserted(t.last, value)].slice(-32)
  t.last = value
  return t.typed.length >= 4 && new Set(t.typed).size >= 3
}
