/*
 * AI 模型设置页用到的接口（服务器那边是 server/ai/routes.ts）。
 * 浏览器只会把用户刚输入的 Key 发给服务器保存；服务器回来的永远只有掩码（••••末尾 4 位）。
 */

export type ProviderKind = 'anthropic' | 'openai' | 'deepseek' | 'gemini' | 'openai_compatible'

export interface KindInfo {
  kind: ProviderKind
  label: string
  baseUrl: string
  keyUrl: string
  keyHint: string
}

export interface Preset {
  id: string
  label: string
  baseUrl: string
  keyUrl?: string
  keyOptional?: boolean
  note?: string
}

export interface Providers {
  kinds: KindInfo[]
  presets: Preset[]
  masterKey: { ok: boolean; problem: string | null }
}

export interface LastCheck {
  ok: boolean
  at: string
  ms: number
  count?: number
  code?: string
  message?: string
}

export interface Connection {
  id: string
  kind: ProviderKind
  preset: string | null
  provider: string
  name: string
  baseUrl: string
  hasKey: boolean
  keyMask: string | null
  keyUnreadable: boolean
  enabled: boolean
  isDefault: boolean
  defaultModel: string | null
  modelCount: number | null
  modelsAt: string | null
  lastCheck: LastCheck | null
  createdAt: string
  updatedAt: string
}

export interface ModelInfo {
  id: string
  name?: string
  contextWindow?: number
  maxOutput?: number
  createdAt?: string
}

export interface ChatReply {
  text: string
  model: string
  stopReason: 'end' | 'max_tokens' | 'refusal' | 'other'
  usage?: { input?: number; output?: number }
  ms: number
  connection: { id: string; name: string; provider: string }
}

/** 接口返回的错误：一句中文 + 错误码 + 厂商原文（已脱敏） */
export class ApiError extends Error {
  code: string
  detail?: string
  /** 测试连接失败时，服务器顺带返回最新的连接状态 */
  connection?: Connection

  constructor(message: string, code: string, detail?: string, connection?: Connection) {
    super(message)
    this.code = code
    this.detail = detail
    this.connection = connection
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api/ai${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('连不上服务器，检查一下网络或服务有没有启动', 'offline')
  }
  if (r.status === 204) return undefined as T
  const data = await r.json().catch(() => null)
  if (!r.ok) {
    throw new ApiError(data?.error ?? `服务器返回了错误（${r.status}）`, data?.code ?? 'unknown', data?.detail, data?.connection ?? undefined)
  }
  return data as T
}

export const aiApi = {
  providers: () => request<Providers>('GET', '/providers'),
  list: () => request<{ connections: Connection[] }>('GET', '/connections').then((r) => r.connections),
  create: (body: { kind: ProviderKind; preset?: string; name?: string; baseUrl?: string; apiKey?: string }) =>
    request<{ connection: Connection }>('POST', '/connections', body).then((r) => r.connection),
  update: (id: string, body: Partial<{ name: string; baseUrl: string; apiKey: string | null; enabled: boolean; defaultModel: string | null; isDefault: true }>) =>
    request<{ connection: Connection }>('PATCH', `/connections/${id}`, body).then((r) => r.connection),
  remove: (id: string) => request<void>('DELETE', `/connections/${id}`),
  test: (id: string) => request<{ ok: true; ms: number; count: number; connection: Connection }>('POST', `/connections/${id}/test`),
  models: (id: string) => request<{ models: ModelInfo[]; modelsAt: string | null }>('GET', `/connections/${id}/models`),
  chat: (body: { connectionId?: string; model?: string; system?: string; messages: { role: 'user' | 'assistant'; content: string }[] }) =>
    request<ChatReply>('POST', '/chat', body),
}
