import type { CompositionEvent, FocusEvent, FormEvent } from 'react'
import { useApp } from '../state/store'
import { inputKindOf } from './evidence'

type Field = HTMLTextAreaElement | HTMLInputElement

/**
 * 给一个输入框加上“有效编辑”的记录（G01）：只认自己敲的字和输入法选字，粘贴、程序填入不算。
 * 输入框拿到焦点时先记下里面已有的内容（比如 AI 写好的草稿），之后只数新敲进去的字。
 * 这件事没有正在进行的陪跑轮次时什么都不记。
 */
export function useEditEvidence(taskId: string | null | undefined, target: string) {
  const { coach } = useApp()
  return {
    onFocus: (e: FocusEvent<Field>) => {
      if (taskId) coach.prime(taskId, target, e.currentTarget.value)
    },
    onInput: (e: FormEvent<Field>) => {
      const n = e.nativeEvent as InputEvent
      // 输入法还在选字：等选完（compositionend）再算
      if (!taskId || n.isComposing) return
      coach.input(taskId, target, inputKindOf(n.inputType), e.currentTarget.value)
    },
    onCompositionEnd: (e: CompositionEvent<Field>) => {
      if (taskId) coach.input(taskId, target, 'ime', e.currentTarget.value)
    },
  }
}
