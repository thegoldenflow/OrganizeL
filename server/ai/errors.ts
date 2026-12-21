/*
 * 各家的错误 → 统一的错误码 + 一句能照着做的中文。
 *
 * 只按 HTTP 状态码和各家文档里稳定的错误码（error.code / error.type / details.reason）判断，
 * 不去匹配英文报错原文（原文随时会改）。厂商的原文经过脱敏后放在 detail 里，给想深究的人看。
 */

export type AiErrorCode =
  | 'auth' // Key 无效
  | 'permission' // Key 有效但没权限
  | 'quota' // 余额 / 额度用完
  | 'rate_limit' // 请求太频繁
  | 'not_found' // 模型或接口不存在
  | 'bad_request' // 参数不对
  | 'timeout' // 超时
  | 'network' // 连不上
  | 'overloaded' // 对方过载
  | 'server' // 对方服务器出错
  | 'refused' // 模型拒绝回答
  | 'master_key' // 主密钥问题，Key 解不开
  | 'unknown'

export class AiError extends Error {
  code: AiErrorCode
  /** 厂商返回的 HTTP 状态码（有的话） */
  status?: number
  /** 厂商的原始说明，已脱敏、截断 */
  detail?: string
  /**
   * 我们自己的接口该回什么 HTTP 状态码。本地就能判断的问题（没有这个连接、没选模型……）给 4xx；
   * 不填 = 是厂商那边出的问题，回 502。
   */
  http?: number

  constructor(code: AiErrorCode, message: string, opts: { status?: number; detail?: string; http?: number } = {}) {
    super(message)
    this.name = 'AiError'
    this.code = code
    this.status = opts.status
    this.detail = opts.detail
    this.http = opts.http
  }

  toJSON() {
    return { code: this.code, error: this.message, status: this.status, detail: this.detail }
  }
}

/**
 * 去掉文本里可能出现的 Key：先去掉本次用到的 Key 原文，再兜底去掉长得像 Key 的串
 * （sk-...、AIza...、Bearer ...）。OpenAI 的 401 原文就会带上 Key 的头尾几位。
 */
export function scrub(text: string, secrets: (string | undefined)[] = []) {
  let out = text
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('***')
  out = out
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_\-*.]{3,}/g, '***')
    .replace(/\bAIza[0-9A-Za-z_\-]{8,}/g, '***')
    .replace(/(Bearer|x-api-key:?|x-goog-api-key:?)\s+\S+/gi, '$1 ***')
    .replace(/([?&]key=)[^&\s"]+/g, '$1***')
  return out.length > 300 ? `${out.slice(0, 300)}…` : out
}

/** 这些错误码表示“钱/额度用完了”，等多久都不会好，和普通限流分开提示 */
const QUOTA_CODES = new Set([
  'insufficient_quota',
  'billing_error',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'enforced_spend_limit_reached',
  'quota_exceeded',
  'payment_required',
])

/** 从各家 SDK 的错误对象里尽量拿到响应体里的 error 字段 */
function bodyOf(e: Record<string, unknown>): Record<string, unknown> {
  const candidates: unknown[] = [e.error, e.body]
  // @google/genai 的 models.list 把整段 JSON 放在 message 里
  if (typeof e.message === 'string' && e.message.startsWith('{')) candidates.push(e.message)
  for (let c of candidates) {
    if (typeof c === 'string') {
      try {
        c = JSON.parse(c)
      } catch {
        continue
      }
    }
    if (c && typeof c === 'object') {
      const obj = c as Record<string, unknown>
      // { error: {...} } 和直接就是 {...} 两种都有
      const inner = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : obj
      return inner
    }
  }
  return {}
}

function str(v: unknown) {
  return typeof v === 'string' ? v : undefined
}

export interface ErrorContext {
  /** 厂商的显示名，例如“DeepSeek” */
  label: string
  /** 请求的主机名，网络错误时提示用 */
  host: string
  /** 本次用到的 Key，用来脱敏 */
  key?: string
  timeoutMs: number
  /** 这次请求是超时被我们自己取消的 */
  timedOut: boolean
  /** 正在做什么：列模型 / 对话 */
  op: 'list' | 'chat'
}

/** 网络层错误的底层原因（ECONNREFUSED、ENOTFOUND……），沿着 cause 链找 */
function netCode(e: unknown): string | undefined {
  let cur: unknown = e
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
    const code = (cur as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z_]+$/.test(code)) return code
    cur = (cur as { cause?: unknown }).cause
  }
  return undefined
}

export function translate(raw: unknown, ctx: ErrorContext): AiError {
  if (raw instanceof AiError) return raw
  const secs = Math.round(ctx.timeoutMs / 1000)
  if (ctx.timedOut) return new AiError('timeout', `等了 ${secs} 秒，${ctx.label} 没有回应。可能网络慢或模型太忙，稍后再试`)

  const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined
  const body = bodyOf(e)
  const codes = [str(e.code), str(e.type), str(e.errorCode), str(body.code), str(body.type), str(body.status)].filter(Boolean) as string[]
  const details = Array.isArray(body.details) ? (body.details as Record<string, unknown>[]) : []
  const reasons = details.map((d) => str(d?.reason)).filter(Boolean) as string[]
  const providerMsg = str(body.message) ?? (typeof e.message === 'string' && !e.message.startsWith('{') ? e.message : undefined)
  const detail = providerMsg ? scrub(providerMsg, [ctx.key]) : undefined
  const opts = { status, detail }
  const has = (...xs: string[]) => xs.some((x) => codes.includes(x) || reasons.includes(x))

  if (status === undefined) {
    // 没拿到 HTTP 响应：连接被拒、域名解析失败、证书错误……
    const nc = netCode(raw)
    const why =
      nc === 'ENOTFOUND' || nc === 'EAI_AGAIN'
        ? '域名解析失败，检查接口地址或网络'
        : nc === 'ECONNREFUSED'
          ? '对方拒绝连接，检查接口地址和端口，或服务有没有启动'
          : nc === 'ECONNRESET' || nc === 'UND_ERR_SOCKET'
            ? '连接被中途断开，可能需要代理'
            : nc === 'ETIMEDOUT' || nc === 'UND_ERR_CONNECT_TIMEOUT'
              ? '连接超时，可能需要代理'
              : nc?.includes('CERT') || nc?.includes('SSL') || nc?.includes('TLS')
                ? 'HTTPS 证书有问题'
                : '检查网络、代理，或接口地址是否填对'
    return new AiError('network', `连不上 ${ctx.host}：${why}`, { detail: nc ?? detail })
  }

  if (status === 401 || has('authentication', 'authentication_error', 'invalid_api_key', 'API_KEY_INVALID'))
    return new AiError('auth', `Key 无效：可能填错了、被删除或已过期。去 ${ctx.label} 控制台核对一下`, opts)
  if (status === 402 || has(...QUOTA_CODES))
    return new AiError('quota', `${ctx.label} 的额度用完了：账户余额不足或到了消费上限，充值或调高上限后再试`, opts)
  if (status === 403)
    return new AiError('permission', `这个 Key 没有权限：可能还没开通这项服务、需要验证账号，或所在地区不支持`, opts)
  if (status === 404) {
    return ctx.op === 'list'
      ? new AiError('not_found', '这个接口地址没有提供模型列表。检查地址，或者直接手动填写模型名', opts)
      : new AiError('not_found', '找不到这个模型，或这个 Key 用不了它。刷新模型列表换一个试试', opts)
  }
  if (status === 408 || status === 504) return new AiError('timeout', `${ctx.label} 处理超时了，稍后再试`, opts)
  if (status === 429) return new AiError('rate_limit', '请求太频繁，被限流了。等一会儿再试', opts)
  if (status === 413) return new AiError('bad_request', '发送的内容太长了，删短一些再试', opts)
  if (status === 400 || status === 422) return new AiError('bad_request', '请求被拒绝：参数不对。看下面的原文说明', opts)
  if (status === 503 || status === 529) return new AiError('overloaded', `${ctx.label} 现在太忙（过载），稍后再试`, opts)
  if (status >= 500) return new AiError('server', `${ctx.label} 的服务器出错了（${status}），稍后再试`, opts)
  return new AiError('unknown', `${ctx.label} 返回了意外的错误（${status}）`, opts)
}
