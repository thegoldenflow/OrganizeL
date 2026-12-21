import type { ProviderKind } from '../catalog.ts'

/** 统一的对话消息。system 单独传，不放在这里 */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  model: string
  system?: string
  messages: ChatMessage[]
  maxTokens: number
  signal: AbortSignal
}

export interface ChatResult {
  text: string
  /** 实际回答的模型（有的厂商会把别名换成具体版本） */
  model: string
  /** end：正常说完；max_tokens：到了长度上限被截断；refusal：模型拒答 */
  stopReason: 'end' | 'max_tokens' | 'refusal' | 'other'
  usage?: { input?: number; output?: number }
}

export interface ModelInfo {
  id: string
  name?: string
  contextWindow?: number
  maxOutput?: number
  createdAt?: string
}

/** 调用一次需要的全部信息。apiKey 是解密后的明文，只在内存里、只在这一次调用里存在 */
export interface Target {
  kind: ProviderKind
  /** 显示名，错误提示用 */
  label: string
  baseUrl: string
  apiKey: string
}

export interface Adapter {
  listModels(t: Target, signal: AbortSignal): Promise<ModelInfo[]>
  chat(t: Target, req: ChatRequest): Promise<ChatResult>
}

/**
 * SDK 自带的超时和重试。我们外面另有一个总的截止时间（AbortSignal），
 * 这里的超时只是兜底，所以设得比截止时间长一点；重试 1 次应付偶发的 5xx。
 */
export const SDK_TIMEOUT_MS = 180_000
export const SDK_RETRIES = 1
