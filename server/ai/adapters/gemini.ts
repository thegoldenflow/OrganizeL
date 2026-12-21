import type { Adapter, ChatResult, ModelInfo, Target } from './types.ts'
import { SDK_RETRIES, SDK_TIMEOUT_MS } from './types.ts'

/*
 * Google Gemini：官方 SDK @google/genai。
 *   列模型：models.list（SDK 自动翻页），只留能生成文本的（supportedActions 里有 generateContent）。
 *   对话：Interactions API（interactions.create）。Google 现在推荐它，generateContent 被标成了旧接口。
 *        store: false，不让 Google 保存这次对话；多轮对话用“步骤”数组客户端自己带历史。
 *   鉴权头 x-goog-api-key，SDK 负责。
 */

async function client(t: Target) {
  const { GoogleGenAI } = await import('@google/genai')
  // vertexai: false + 显式 apiKey：不让 SDK 去读 GOOGLE_GENAI_USE_VERTEXAI / GOOGLE_API_KEY 等环境变量
  // 重试次数和其他几家对齐：只重试 1 次（models.list 默认不重试；interactions 默认重试 4 次、最多等 30 秒，
  // 而且不看 Retry-After，限流时用户要干等。见 docs/debugging-casebook.md 案例 5）
  return new GoogleGenAI({
    vertexai: false,
    apiKey: t.apiKey,
    httpOptions: { baseUrl: t.baseUrl, timeout: SDK_TIMEOUT_MS, retryOptions: { attempts: 1 + SDK_RETRIES, initialDelay: 0.5, maxDelay: 2 } },
  })
}

/** Interactions API 用的是另一套请求客户端，重试要单独设 */
const INTERACTION_RETRIES = {
  strategy: 'attempt-count-backoff' as const,
  maxRetries: SDK_RETRIES,
  backoff: { initialInterval: 500, maxInterval: 2000, exponent: 2, maxElapsedTime: 10_000 },
  retryConnectionErrors: false,
}

export const geminiAdapter: Adapter = {
  async listModels(t, signal) {
    const ai = await client(t)
    const out: ModelInfo[] = []
    for await (const m of await ai.models.list({ config: { abortSignal: signal } })) {
      if (m.supportedActions && !m.supportedActions.includes('generateContent')) continue
      if (!m.name) continue
      out.push({
        id: m.name.replace(/^models\//, ''),
        name: m.displayName,
        contextWindow: m.inputTokenLimit,
        maxOutput: m.outputTokenLimit,
      })
    }
    return out
  },

  async chat(t, req) {
    const ai = await client(t)
    const r = await ai.interactions.create(
      {
        model: req.model,
        input: req.messages.map((m) =>
          m.role === 'user'
            ? { type: 'user_input' as const, content: [{ type: 'text' as const, text: m.content }] }
            : { type: 'model_output' as const, content: [{ type: 'text' as const, text: m.content }] },
        ),
        ...(req.system ? { system_instruction: req.system } : {}),
        generation_config: { max_output_tokens: req.maxTokens },
        store: false,
      },
      { signal: req.signal, retries: INTERACTION_RETRIES },
    )
    const stop: ChatResult['stopReason'] =
      r.status === 'completed' ? 'end' : r.status === 'incomplete' || r.status === 'budget_exceeded' ? 'max_tokens' : 'other'
    return {
      text: r.output_text ?? '',
      model: typeof r.model === 'string' ? r.model : req.model,
      stopReason: stop,
      usage: { input: r.usage?.total_input_tokens, output: r.usage?.total_output_tokens },
    }
  },
}
