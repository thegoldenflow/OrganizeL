import type { ProviderKind } from '../catalog.ts'
import { anthropicAdapter } from './anthropic.ts'
import { geminiAdapter } from './gemini.ts'
import { chatCompletionsAdapter, openaiAdapter } from './openai.ts'
import type { Adapter } from './types.ts'

/** 每种连接用哪个适配器。加一家协议不同的厂商：写一个适配器，在这里登记 */
export const ADAPTERS: Record<ProviderKind, Adapter> = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
  deepseek: chatCompletionsAdapter,
  gemini: geminiAdapter,
  openai_compatible: chatCompletionsAdapter,
}

export type { Adapter, ChatMessage, ChatRequest, ChatResult, ModelInfo, Target } from './types.ts'
