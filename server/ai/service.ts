import { ADAPTERS, type ChatMessage, type ChatResult, type Target } from './adapters/index.ts'
import { labelOf } from './catalog.ts'
import { decryptKey } from './crypto.ts'
import { AiError, scrub, translate } from './errors.ts'
import { getConnection, getDefaultConnection, saveCheck, type ConnectionRow } from './repo.ts'

/*
 * 服务层：取连接 → 解密 Key → 交给适配器 → 把错误翻译成中文。
 * 这里导出的 chat() 就是统一的“发消息拿回复”入口，路由和以后服务器里别的功能都调它。
 */

export const TEST_TIMEOUT_MS = 20_000
export const CHAT_TIMEOUT_MS = 60_000

function hostOf(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** 解密出这一次调用要用的目标。明文 Key 只在返回的对象里，用完就随它被回收 */
function targetOf(row: ConnectionRow): Target {
  return {
    kind: row.kind,
    label: labelOf(row.kind, row.preset),
    baseUrl: row.base_url,
    apiKey: row.key_cipher ? decryptKey(row.key_cipher, row.id) : '',
  }
}

/** 带截止时间地跑一次调用：到点就取消请求，错误统一翻译 */
async function run<T>(t: Target, op: 'list' | 'chat', timeoutMs: number, fn: (signal: AbortSignal) => Promise<T>) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    return await fn(ctl.signal)
  } catch (e) {
    throw translate(e, { label: t.label, host: hostOf(t.baseUrl), key: t.apiKey, timeoutMs, timedOut: ctl.signal.aborted, op })
  } finally {
    clearTimeout(timer)
  }
}

/** 记一行不含 Key 的日志：哪个连接、做什么、结果 */
function log(row: ConnectionRow, op: string, ms: number, err?: AiError) {
  const head = `[ai] ${op} ${row.kind}${row.preset ? `/${row.preset}` : ''} ${row.id.slice(0, 8)} ${ms}ms`
  if (err) console.warn(`${head} 失败 ${err.code}${err.status ? ` (${err.status})` : ''}${err.detail ? `：${scrub(err.detail)}` : ''}`)
  else console.log(`${head} ok`)
}

/** 测试连接：拉一次模型列表。成功说明地址通、Key 有效；结果和模型列表都存起来 */
export async function testConnection(id: string, timeoutMs = TEST_TIMEOUT_MS) {
  const row = await getConnection(id)
  if (!row) throw new AiError('not_found', '没有这个连接', { http: 404 })
  const started = Date.now()
  try {
    const t = targetOf(row)
    const models = await run(t, 'list', timeoutMs, (signal) => ADAPTERS[row.kind].listModels(t, signal))
    models.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id))
    const ms = Date.now() - started
    await saveCheck(id, { ok: true, at: new Date().toISOString(), ms, count: models.length }, models)
    log(row, 'test', ms)
    return { ok: true as const, ms, models }
  } catch (e) {
    const err = e instanceof AiError ? e : translate(e, { label: row.name, host: hostOf(row.base_url), timeoutMs, timedOut: false, op: 'list' })
    const ms = Date.now() - started
    await saveCheck(id, { ok: false, at: new Date().toISOString(), ms, code: err.code, message: err.message })
    log(row, 'test', ms, err)
    throw err
  }
}

export interface ChatInput {
  /** 不填就用默认连接 */
  connectionId?: string
  /** 不填就用连接上设的默认模型 */
  model?: string
  system?: string
  messages: ChatMessage[]
  maxTokens?: number
  timeoutMs?: number
}

export interface ChatOutput extends ChatResult {
  ms: number
  connection: { id: string; name: string; provider: string }
}

/** 统一的“发消息拿回复” */
export async function chat(input: ChatInput): Promise<ChatOutput> {
  const row = input.connectionId ? await getConnection(input.connectionId) : await getDefaultConnection()
  if (!row) throw new AiError('not_found', input.connectionId ? '没有这个连接' : '还没有默认的 AI 连接，先在“AI 模型”设置里添加一个', { http: 404 })
  if (!row.enabled) throw new AiError('bad_request', `连接“${row.name}”已停用，先启用再用`, { http: 409 })
  const model = input.model?.trim() || row.default_model
  if (!model) throw new AiError('bad_request', `连接“${row.name}”还没选模型：测试连接后在模型列表里选一个`, { http: 400 })

  const timeoutMs = input.timeoutMs ?? CHAT_TIMEOUT_MS
  const started = Date.now()
  try {
    const t = targetOf(row)
    const r = await run(t, 'chat', timeoutMs, (signal) =>
      ADAPTERS[row.kind].chat(t, { model, system: input.system, messages: input.messages, maxTokens: input.maxTokens ?? 4096, signal }),
    )
    const ms = Date.now() - started
    log(row, 'chat', ms)
    if (r.stopReason === 'refusal' && !r.text.trim()) throw new AiError('refused', '模型拒绝回答这个请求，换个说法再试')
    return { ...r, ms, connection: { id: row.id, name: row.name, provider: labelOf(row.kind, row.preset) } }
  } catch (e) {
    const err = e instanceof AiError ? e : translate(e, { label: row.name, host: hostOf(row.base_url), timeoutMs, timedOut: false, op: 'chat' })
    log(row, 'chat', Date.now() - started, err)
    throw err
  }
}
