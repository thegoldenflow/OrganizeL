import type { Adapter, ChatResult, ModelInfo, Target } from './types.ts'
import { SDK_RETRIES, SDK_TIMEOUT_MS } from './types.ts'

/*
 * OpenAI 官方 SDK（openai）。三种连接共用：
 *
 * - OpenAI 本家：对话用 Responses API（POST /v1/responses），这是 OpenAI 现在推荐的接口；
 *   store: false，不让 OpenAI 保存这次对话。
 * - DeepSeek 和其他 OpenAI 兼容接口（通义、Kimi、Ollama……）：对话用 Chat Completions
 *   （POST {baseUrl}/chat/completions），这是各家兼容得最好的接口。
 * - 列模型都是 GET {baseUrl}/models，鉴权头 Authorization: Bearer <Key>。
 */

async function client(t: Target) {
  const { default: OpenAI } = await import('openai')
  return new OpenAI({
    // 本机 Ollama 不需要 Key，但 SDK 要求非空（空的话它会去读 OPENAI_API_KEY 环境变量）
    apiKey: t.apiKey || 'not-needed',
    baseURL: t.baseUrl,
    // 不带服务器环境变量里的 OpenAI 组织 / 项目头，免得发给别家
    organization: null,
    project: null,
    timeout: SDK_TIMEOUT_MS,
    maxRetries: SDK_RETRIES,
  })
}

/** OpenAI 本家的模型列表里有很多不能对话的（向量、语音、画图……），这些先藏起来 */
const NOT_CHAT = /(embedding|tts|whisper|dall-e|moderation|transcribe|realtime|audio|image|sora|davinci|babbage)/i

async function listModels(t: Target, signal: AbortSignal): Promise<ModelInfo[]> {
  const c = await client(t)
  const out: ModelInfo[] = []
  for await (const m of c.models.list({ signal })) {
    if (t.kind === 'openai' && NOT_CHAT.test(m.id)) continue
    // 兼容接口常带一些额外字段（OpenRouter: name / context_length；DeepSeek: name / context_window / max_output_tokens）
    const extra = m as unknown as Record<string, unknown>
    const num = (v: unknown) => (typeof v === 'number' && v > 0 ? v : undefined)
    out.push({
      id: m.id,
      name: typeof extra.name === 'string' ? extra.name : undefined,
      contextWindow: num(extra.context_window) ?? num(extra.context_length),
      maxOutput: num(extra.max_output_tokens),
      createdAt: typeof m.created === 'number' && m.created > 0 ? new Date(m.created * 1000).toISOString() : undefined,
    })
  }
  return out
}

export const openaiAdapter: Adapter = {
  listModels,

  async chat(t, req) {
    const c = await client(t)
    const r = await c.responses.create(
      {
        model: req.model,
        ...(req.system ? { instructions: req.system } : {}),
        input: req.messages.map((m) => ({ role: m.role, content: m.content })),
        max_output_tokens: req.maxTokens,
        store: false,
      },
      { signal: req.signal },
    )
    const refused = r.output.some((o) => o.type === 'message' && o.content.some((p) => p.type === 'refusal'))
    const stop: ChatResult['stopReason'] = refused
      ? 'refusal'
      : r.status === 'completed'
        ? 'end'
        : r.incomplete_details?.reason === 'max_output_tokens'
          ? 'max_tokens'
          : r.incomplete_details?.reason === 'content_filter'
            ? 'refusal'
            : 'other'
    return { text: r.output_text, model: r.model, stopReason: stop, usage: { input: r.usage?.input_tokens, output: r.usage?.output_tokens } }
  },
}

export const chatCompletionsAdapter: Adapter = {
  listModels,

  async chat(t, req) {
    const c = await client(t)
    const r = await c.chat.completions.create(
      {
        model: req.model,
        messages: [
          ...(req.system ? [{ role: 'system' as const, content: req.system }] : []),
          ...req.messages.map((m) => ({ role: m.role, content: m.content })),
        ],
        // 兼容接口普遍认 max_tokens；OpenAI 本家新改名的 max_completion_tokens 很多家不认
        max_tokens: req.maxTokens,
      },
      { signal: req.signal },
    )
    const choice = r.choices?.[0]
    const finish = choice?.finish_reason
    const stop: ChatResult['stopReason'] =
      finish === 'stop' ? 'end' : finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'other'
    return {
      text: choice?.message?.content ?? '',
      model: r.model ?? req.model,
      stopReason: stop,
      usage: { input: r.usage?.prompt_tokens, output: r.usage?.completion_tokens },
    }
  },
}
