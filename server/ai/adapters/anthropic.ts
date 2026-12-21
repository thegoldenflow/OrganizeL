import type { Adapter, ChatResult, ModelInfo, Target } from './types.ts'
import { SDK_RETRIES, SDK_TIMEOUT_MS } from './types.ts'

/*
 * Anthropic（Claude）：官方 SDK @anthropic-ai/sdk。
 *   列模型 GET /v1/models（SDK 自动翻页）；对话 POST /v1/messages。
 *   鉴权头 x-api-key，SDK 负责。错误由 errors.ts 按状态码和 error.type 统一翻译。
 *
 * SDK 用到时才加载：没人配 Anthropic 的话不占内存。
 */

async function client(t: Target) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  // 显式传 apiKey 和 baseURL：不让 SDK 去读服务器上的 ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL 等环境变量
  return new Anthropic({ apiKey: t.apiKey, baseURL: t.baseUrl, timeout: SDK_TIMEOUT_MS, maxRetries: SDK_RETRIES })
}

export const anthropicAdapter: Adapter = {
  async listModels(t, signal) {
    const c = await client(t)
    const out: ModelInfo[] = []
    for await (const m of c.models.list({ limit: 100 }, { signal })) {
      out.push({
        id: m.id,
        name: m.display_name,
        contextWindow: m.max_input_tokens ?? undefined,
        maxOutput: m.max_tokens ?? undefined,
        createdAt: m.created_at,
      })
    }
    return out
  },

  async chat(t, req) {
    const c = await client(t)
    const r = await c.messages.create(
      {
        model: req.model,
        max_tokens: req.maxTokens,
        ...(req.system ? { system: req.system } : {}),
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      },
      { signal: req.signal },
    )
    const text = r.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
    const stop: ChatResult['stopReason'] =
      r.stop_reason === 'end_turn' || r.stop_reason === 'stop_sequence'
        ? 'end'
        : r.stop_reason === 'max_tokens'
          ? 'max_tokens'
          : r.stop_reason === 'refusal'
            ? 'refusal'
            : 'other'
    return { text, model: r.model, stopReason: stop, usage: { input: r.usage.input_tokens, output: r.usage.output_tokens } }
  },
}
