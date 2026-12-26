import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

/*
 * 本地假服务器：模拟四种协议，测试用，不连任何真实厂商、不需要真 Key。
 *
 * 按路径结尾区分协议（base URL 前面可以加任意前缀）：
 *   GET  …/models              列模型（四家都有，按前缀决定返回格式）
 *   POST …/v1/messages         Anthropic Messages
 *   POST …/responses           OpenAI Responses
 *   POST …/chat/completions    OpenAI 兼容 Chat Completions（DeepSeek、通义、Ollama……）
 *   POST …/interactions        Gemini Interactions
 *
 * base URL 第一段决定“扮演”哪家：/anthropic、/openai/v1、/deepseek、/gemini、/compat。
 * 行为由 Key 的前缀决定：
 *   good-    正常
 *   bad-     Key 无效（各家各自的错误格式；OpenAI 那家会把 Key 原样写进报错，用来测脱敏）
 *   quota-   额度用完         rate-    限流
 *   down-    过载（503）      slow-    一直不回（测超时）
 *   refuse-  模型拒答（只有 Anthropic 有这个停止原因）
 *   没有 Key  只有 /compat（扮演本机 Ollama）接受
 *
 * 单独运行：node server/ai/dev/fakeProviders.ts [端口]，打印出各家的 base URL。
 */

export type Flavor = 'anthropic' | 'openai' | 'deepseek' | 'gemini' | 'compat'

export interface Received {
  flavor: Flavor
  method: string
  path: string
  key: string | null
  body: Record<string, unknown> | null
}

function keyOf(req: http.IncomingMessage, url: URL) {
  const h = req.headers
  if (typeof h['x-api-key'] === 'string') return h['x-api-key']
  if (typeof h['x-goog-api-key'] === 'string') return h['x-goog-api-key']
  const auth = h.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7)
  return url.searchParams.get('key')
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  // 让 SDK 的重试立刻发生，测试不用干等退避时间
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '0', 'retry-after': '0' })
  res.end(JSON.stringify(body))
}

function sendPair(res: http.ServerResponse, [status, body]: readonly [number, unknown]) {
  send(res, status, body)
}

/** 各家“Key 无效”的样子（格式照各家文档） */
function authError(flavor: Flavor, key: string) {
  switch (flavor) {
    case 'anthropic':
      return [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }] as const
    case 'openai':
      return [401, { error: { message: `Incorrect API key provided: ${key}. You can find your API key at https://platform.openai.com/account/api-keys.`, type: 'invalid_request_error', param: null, code: 'invalid_api_key' } }] as const
    case 'gemini':
      // Gemini 旧格式：Key 无效回 400 + reason API_KEY_INVALID
      return [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } }] as const
    default:
      return [401, { error: { message: `Authentication Fails, Your api key: ****${key.slice(-4)} is invalid`, type: 'authentication_error', code: 'invalid_request_error' } }] as const
  }
}

function quotaError(flavor: Flavor) {
  switch (flavor) {
    case 'openai':
      return [429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } }] as const
    case 'gemini':
      return [429, { error: { code: 'quota_exceeded', message: 'Daily quota exceeded.' } }] as const
    case 'anthropic':
      return [402, { type: 'error', error: { type: 'billing_error', message: 'Your credit balance is too low.' } }] as const
    default:
      return [402, { error: { message: 'Insufficient Balance', type: 'unknown_error', code: 'invalid_request_error' } }] as const
  }
}

const MODELS: Record<Flavor, unknown> = {
  anthropic: { data: [{ type: 'model', id: 'claude-fake-1', display_name: 'Claude Fake 1', created_at: '2026-10-01T00:00:00Z', max_input_tokens: 200000, max_tokens: 64000 }], has_more: false, first_id: 'claude-fake-1', last_id: 'claude-fake-1' },
  openai: { object: 'list', data: [{ id: 'gpt-fake', object: 'model', created: 1790000000, owned_by: 'openai' }, { id: 'text-embedding-fake', object: 'model', created: 1790000000, owned_by: 'openai' }] },
  deepseek: { object: 'list', data: [{ id: 'deepseek-fake', object: 'model', owned_by: 'deepseek', name: 'DeepSeek Fake', context_window: 128000, max_output_tokens: 8192 }] },
  gemini: { models: [{ name: 'models/gemini-fake', displayName: 'Gemini Fake', supportedGenerationMethods: ['generateContent', 'countTokens'], inputTokenLimit: 1000000, outputTokenLimit: 65536 }, { name: 'models/embedding-fake', supportedGenerationMethods: ['embedContent'] }] },
  compat: { object: 'list', data: [{ id: 'llama-fake', object: 'model', created: 1790000000, owned_by: 'library' }] },
}

function lastUserText(flavor: Flavor, body: Record<string, unknown>) {
  if (flavor === 'gemini') {
    const steps = (Array.isArray(body.input) ? body.input : []) as { type: string; content: { text: string }[] }[]
    return steps.filter((s) => s.type === 'user_input').at(-1)?.content?.[0]?.text ?? ''
  }
  const list = (flavor === 'openai' ? body.input : body.messages) as { role: string; content: unknown }[]
  const last = list.filter((m) => m.role === 'user').at(-1)?.content
  return typeof last === 'string' ? last : ''
}

/**
 * 模型名带 coach 的：扮演陪跑建议（server/coachAi.ts 的测试用）。系统提示要“三小步”就回三行，否则回一个动作；
 * 模型名带 coach-bad 的回一段不合格的长文字，测输出检查
 */
function coachText(body: Record<string, unknown>) {
  if (String(body.model).includes('coach-bad')) return '这是一段很长很长的说明，不是一个具体的动作，'.repeat(4)
  return JSON.stringify(body).includes('三小步') ? '1. 打开要用的文件\n2. 写下第一句\n3. 存一下' : '先打开要用的文件，写下第一句。'
}

function reply(flavor: Flavor, body: Record<string, unknown>, refuse: boolean) {
  const text = String(body.model).includes('coach') ? coachText(body) : `收到：${lastUserText(flavor, body)}`
  const model = String(body.model)
  switch (flavor) {
    case 'anthropic':
      return refuse
        ? { id: 'msg_fake', type: 'message', role: 'assistant', model, content: [], stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: null, explanation: null }, usage: { input_tokens: 5, output_tokens: 0 } }
        : { id: 'msg_fake', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 3 } }
    case 'openai':
      return {
        id: 'resp_fake', object: 'response', created_at: 1790000000, status: 'completed', model: `${model}-2026-12-01`,
        output: [{ type: 'message', id: 'msg_fake', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
      }
    case 'gemini':
      return { id: 'int_fake', status: 'completed', model, steps: [{ type: 'model_output', content: [{ type: 'text', text }] }], usage: { total_input_tokens: 5, total_output_tokens: 3 } }
    default:
      return { id: 'chatcmpl_fake', object: 'chat.completion', created: 1790000000, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }
  }
}

export async function startFakeProviders(port = 0) {
  const received: Received[] = []
  const hanging = new Set<http.ServerResponse>()
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://fake')
      const flavor = url.pathname.split('/')[1] as Flavor
      if (!(flavor in MODELS)) return send(res, 404, { error: { message: 'unknown fake flavor' } })
      let body: Record<string, unknown> | null = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        return send(res, 400, { error: { message: 'bad json' } })
      }
      const key = keyOf(req, url)
      received.push({ flavor, method: req.method ?? '', path: url.pathname, key, body })

      if (!key && flavor !== 'compat') return sendPair(res, authError(flavor, ''))
      const k = key ?? 'good-'
      if (k.startsWith('slow-')) {
        hanging.add(res)
        res.on('close', () => hanging.delete(res))
        return
      }
      if (k.startsWith('bad-')) return sendPair(res, authError(flavor, k))
      if (k.startsWith('quota-')) return sendPair(res, quotaError(flavor))
      if (k.startsWith('rate-')) return send(res, 429, { error: { message: 'Rate limit reached', type: 'rate_limit_error', code: 'rate_limit_exceeded' } })
      if (k.startsWith('down-')) return send(res, 503, { error: { message: 'Server overloaded', type: 'overloaded_error' } })

      const p = url.pathname
      if (req.method === 'GET' && p.endsWith('/models')) return send(res, 200, MODELS[flavor])
      const isChat =
        (flavor === 'anthropic' && p.endsWith('/v1/messages')) ||
        (flavor === 'openai' && p.endsWith('/responses')) ||
        (flavor === 'gemini' && p.endsWith('/interactions')) ||
        ((flavor === 'deepseek' || flavor === 'compat') && p.endsWith('/chat/completions'))
      if (req.method === 'POST' && isChat && body) {
        if (String(body.model).includes('missing')) return send(res, 404, { error: { message: `The model ${body.model} does not exist`, type: 'not_found_error', code: 'model_not_found' } })
        return send(res, 200, reply(flavor, body, k.startsWith('refuse-')))
      }
      send(res, 404, { error: { message: `no route ${req.method} ${p}` } })
    })
  })
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    origin,
    received,
    /** 各家在假服务器上的 base URL */
    baseUrl: {
      anthropic: `${origin}/anthropic`,
      openai: `${origin}/openai/v1`,
      deepseek: `${origin}/deepseek`,
      gemini: `${origin}/gemini`,
      compat: `${origin}/compat/v1`,
    } satisfies Record<Flavor, string>,
    async close() {
      for (const r of hanging) r.destroy()
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    },
  }
}

// 直接运行时：常驻，打印地址，方便在界面上手动试
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const f = await startFakeProviders(Number(process.argv[2] ?? 0))
  console.log('[fake] 假厂商已启动。Key 用 good-xxxx 正常、bad-xxxx 无效、quota-/rate-/down-/slow-/refuse- 模拟各种错误')
  for (const [k, v] of Object.entries(f.baseUrl)) console.log(`  ${k.padEnd(10)} ${v}`)
}
