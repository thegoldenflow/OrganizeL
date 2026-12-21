import { Router, type NextFunction, type Request, type Response } from 'express'
import type { ChatMessage } from './adapters/index.ts'
import { KINDS, PRESETS, kindInfo, labelOf, presetInfo, type ProviderKind } from './catalog.ts'
import { masterKeyProblem } from './crypto.ts'
import { AiError, scrub } from './errors.ts'
import { createConnection, deleteConnection, getConnection, listConnections, toPublic, updateConnection, type ConnectionPatch } from './repo.ts'
import { chat, testConnection } from './service.ts'

/*
 * /api/ai 下的接口。所有响应都只带 Key 的掩码（末尾 4 位），不带明文和密文。
 *
 *   GET    /providers                支持的厂商、兼容接口预置、主密钥是否就绪
 *   GET    /connections              全部连接
 *   POST   /connections              新建 { kind, preset?, name?, baseUrl?, apiKey? }
 *   PATCH  /connections/:id          修改 { name?, baseUrl?, apiKey?, enabled?, defaultModel?, isDefault? }
 *   DELETE /connections/:id
 *   POST   /connections/:id/test     测试连接（拉一次模型列表）
 *   GET    /connections/:id/models   上次拉到的模型列表
 *   POST   /chat                     统一的对话入口 { connectionId?, model?, system?, messages, maxTokens? }
 *
 * 出错时都是 { error: 中文说明, code, detail? }。厂商那边的问题回 502，我们这边能判断的回 4xx。
 */

export const aiRouter = Router()

/** 参数不对：回 400，带一句中文 */
class BadInput extends Error {}

const ID = /^[0-9a-f-]{36}$/

function text(v: unknown, field: string, max: number, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new BadInput(`请填写${field}`)
    return undefined
  }
  if (typeof v !== 'string') throw new BadInput(`${field}必须是文字`)
  const s = v.trim()
  if (required && !s) throw new BadInput(`请填写${field}`)
  if (s.length > max) throw new BadInput(`${field}太长了（最多 ${max} 个字）`)
  return s || undefined
}

/** API Key：去掉首尾空白；中间有空格或换行多半是复制时带进来的，直接提示 */
function apiKeyOf(v: unknown) {
  const s = text(v, ' API Key', 1000)
  if (s === undefined) return undefined
  if (/\s/.test(s)) throw new BadInput('API Key 里有空格或换行，可能复制时多带了内容，检查一下')
  return s
}

/** 接口地址：只接受 http(s)，不许带用户名密码，去掉末尾的 / */
function baseUrlOf(v: unknown) {
  const s = text(v, '接口地址', 500)
  if (s === undefined) return undefined
  let u: URL
  try {
    u = new URL(s)
  } catch {
    throw new BadInput('接口地址不是合法的网址，例如 https://api.example.com/v1')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new BadInput('接口地址要以 https:// 或 http:// 开头')
  if (u.username || u.password) throw new BadInput('接口地址里不要带用户名和密码，Key 单独填')
  if (u.search || u.hash) throw new BadInput('接口地址里不要带 ? 或 # 后面的部分')
  return u.toString().replace(/\/+$/, '')
}

function needsKey(kind: ProviderKind, preset: string | null) {
  return !(kind === 'openai_compatible' && presetInfo(preset)?.keyOptional)
}

function requireMasterKey() {
  const problem = masterKeyProblem()
  if (problem) throw new AiError('master_key', `${problem}。在服务器的 .env 里设置后重启服务`, { http: 409 })
}

function sendError(res: Response, e: unknown) {
  if (e instanceof BadInput) {
    res.status(400).json({ error: e.message, code: 'bad_input' })
    return
  }
  if (e instanceof AiError) {
    res.status(e.http ?? 502).json(e.toJSON())
    return
  }
  throw e
}

async function loadRow(req: Request, res: Response) {
  const id = String(req.params.id)
  const row = ID.test(id) ? await getConnection(id) : null
  if (!row) res.status(404).json({ error: '没有这个连接', code: 'not_found' })
  return row
}

aiRouter.get('/providers', (_req, res) => {
  const problem = masterKeyProblem()
  res.json({ kinds: KINDS, presets: PRESETS, masterKey: { ok: !problem, problem } })
})

aiRouter.get('/connections', async (_req, res) => {
  const rows = await listConnections()
  res.json({ connections: rows.map(toPublic) })
})

aiRouter.post('/connections', async (req, res) => {
  try {
    const b = req.body ?? {}
    const kind = b.kind as ProviderKind
    const info = kindInfo(kind)
    if (!info) throw new BadInput('不支持这个厂商')
    let preset: string | null = null
    if (kind === 'openai_compatible') {
      preset = text(b.preset, '预置厂商', 40) ?? 'custom'
      if (!presetInfo(preset)) throw new BadInput('不认识这个预置厂商')
    }
    const baseUrl = baseUrlOf(b.baseUrl) ?? (presetInfo(preset)?.baseUrl || info.baseUrl || undefined)
    if (!baseUrl) throw new BadInput('请填写接口地址')
    const apiKey = apiKeyOf(b.apiKey)
    if (!apiKey && needsKey(kind, preset)) throw new BadInput('请填写 API Key')
    if (apiKey) requireMasterKey()
    const name = text(b.name, '名称', 60) ?? labelOf(kind, preset)
    const row = await createConnection({ kind, preset, name, baseUrl, apiKey: apiKey ?? null })
    res.status(201).json({ connection: toPublic(row) })
  } catch (e) {
    sendError(res, e)
  }
})

aiRouter.patch('/connections/:id', async (req, res) => {
  try {
    const row = await loadRow(req, res)
    if (!row) return
    const b = req.body ?? {}
    const p: ConnectionPatch = {}
    if (b.name !== undefined) p.name = text(b.name, '名称', 60, { required: true })
    if (b.baseUrl !== undefined) {
      // 填空 = 恢复官方地址（兼容接口没有官方地址，必须填）
      const url = baseUrlOf(b.baseUrl) ?? (kindInfo(row.kind)?.baseUrl || undefined)
      if (!url) throw new BadInput('请填写接口地址')
      if (url !== row.base_url) p.baseUrl = url
    }
    if (b.apiKey !== undefined) {
      const k = apiKeyOf(b.apiKey)
      if (k) {
        requireMasterKey()
        p.apiKey = k
      } else if (b.apiKey === null && !needsKey(row.kind, row.preset)) {
        p.apiKey = null
      }
    }
    // 换了地址却没重新填 Key：旧 Key 会被发到新地址去。为了安全，要求重新填
    if (p.baseUrl && row.key_cipher && p.apiKey === undefined)
      throw new BadInput('换了接口地址，为了安全请重新填写 API Key（不然原来的 Key 会被发到新地址）')
    if (b.enabled !== undefined) {
      if (typeof b.enabled !== 'boolean') throw new BadInput('enabled 必须是 true 或 false')
      p.enabled = b.enabled
    }
    if (b.defaultModel !== undefined) p.defaultModel = b.defaultModel === null ? null : (text(b.defaultModel, '模型名', 200) ?? null)
    if (b.isDefault === true) p.isDefault = true
    const updated = await updateConnection(row.id, p)
    if (!updated) {
      res.status(404).json({ error: '没有这个连接', code: 'not_found' })
      return
    }
    res.json({ connection: toPublic(updated) })
  } catch (e) {
    sendError(res, e)
  }
})

aiRouter.delete('/connections/:id', async (req, res) => {
  const row = await loadRow(req, res)
  if (!row) return
  await deleteConnection(row.id)
  res.status(204).end()
})

aiRouter.post('/connections/:id/test', async (req, res) => {
  const row = await loadRow(req, res)
  if (!row) return
  try {
    const r = await testConnection(row.id)
    const fresh = await getConnection(row.id)
    res.json({ ok: true, ms: r.ms, count: r.models.length, connection: fresh && toPublic(fresh) })
  } catch (e) {
    const fresh = await getConnection(row.id)
    if (e instanceof AiError) {
      res.status(e.http ?? 502).json({ ...e.toJSON(), connection: fresh && toPublic(fresh) })
      return
    }
    throw e
  }
})

aiRouter.get('/connections/:id/models', async (req, res) => {
  const row = await loadRow(req, res)
  if (!row) return
  res.json({ models: row.models ?? [], modelsAt: row.models_at?.toISOString() ?? null })
})

function messagesOf(v: unknown): ChatMessage[] {
  if (!Array.isArray(v) || v.length === 0) throw new BadInput('messages 至少要有一条')
  if (v.length > 100) throw new BadInput('messages 太多了（最多 100 条）')
  const out = v.map((m, i) => {
    if (!m || typeof m !== 'object') throw new BadInput(`第 ${i + 1} 条消息格式不对`)
    const { role, content } = m as { role?: unknown; content?: unknown }
    if (role !== 'user' && role !== 'assistant') throw new BadInput(`第 ${i + 1} 条消息的 role 只能是 user 或 assistant`)
    if (typeof content !== 'string' || !content.trim()) throw new BadInput(`第 ${i + 1} 条消息是空的`)
    if (content.length > 50_000) throw new BadInput(`第 ${i + 1} 条消息太长了`)
    return { role, content } as ChatMessage
  })
  if (out[0].role !== 'user') throw new BadInput('第一条消息要是 user')
  if (out[out.length - 1].role !== 'user') throw new BadInput('最后一条消息要是 user')
  return out
}

aiRouter.post('/chat', async (req, res) => {
  try {
    const b = req.body ?? {}
    const connectionId = text(b.connectionId, '连接', 60)
    if (connectionId && !ID.test(connectionId)) throw new BadInput('没有这个连接')
    const maxTokens = b.maxTokens === undefined ? undefined : Number(b.maxTokens)
    if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 64_000))
      throw new BadInput('maxTokens 要是 1 到 64000 之间的整数')
    const r = await chat({
      connectionId,
      model: text(b.model, '模型名', 200),
      system: text(b.system, '系统提示', 50_000),
      messages: messagesOf(b.messages),
      maxTokens,
    })
    res.json(r)
  } catch (e) {
    sendError(res, e)
  }
})

/**
 * /api/ai 专用的错误处理，注册在全局错误处理之前。
 * 请求体 JSON 写坏时，body-parser 的错误对象里带着原始请求体（可能有 Key），
 * 全局处理会把整个错误对象打进日志；这里只记错误类型，不记内容。
 */
export function aiErrorHandler(err: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    res.status(err.status ?? 400).json({ error: err.type === 'entity.too.large' ? '请求内容太大了' : '请求体不是合法的 JSON', code: 'bad_input' })
    return
  }
  console.error(`[ai] ${err.name}: ${scrub(String(err.message))}`)
  res.status(500).json({ error: '服务器出错了，稍后再试', code: 'unknown' })
}
