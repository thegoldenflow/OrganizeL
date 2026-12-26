import type { HelpReason } from './modes'
import { HELP } from './modes'
import type { Session } from './session'
import type { StartMode } from './types'

/*
 * 陪跑里的 AI 建议（整合 P5，F06–F10），前端这一半。服务器那一半在 server/coachAi.ts。
 *
 *   - 先给内置建议，AI 的建议回来了才替换那一块（M04 扩展：只换提示区域，不重画随手写，光标和输入法不受影响）。
 *   - 发送许可按账号、连接和实际地址记在服务器上（F09）。默认每次问；本人选“以后都直接发送”才自动请求。
 *   - 只发三样：标题、卡住的原因、页面上已经给出的建议。请求体由 requestOf 拼出来，只拿这三样（加上连接信息），
 *     随手写、自拟的第一步、留话、草稿都不在里面；服务器那边多一个键也会拒收。
 *   - 失败、超时、离线、许可过期都退回内置建议，已经写的内容不动。迟到的结果（这一轮已经结束、换了一件事、
 *     关掉了 AI 建议）直接丢掉。
 *   - 自适应陪跑的自动提示、研究流程不请求模型（F10），只有本人选的固定方式“给我一步”“逐步引导”和主动求助才会。
 */

export const AI_FIELDS = ['title', 'reason', 'current'] as const
export const CONSENT_VERSION = 1

export type AiKind = 'step' | 'steps' | 'stuck'

export interface AiStatus {
  ready: boolean
  why: 'no_connection' | 'disabled' | 'no_model' | 'no_key' | 'master_key' | null
  conn: { id: string; name: string; dest: string; model: string | null } | null
  consent: { conn: string; dest: string; at: string } | null
  stale: boolean
  fields: readonly string[]
  version: number
}

/** 为什么这次没拿到 AI 建议（都退回内置建议） */
export type AiFail = 'offline' | 'timeout' | 'down' | 'stale' | 'required' | 'bad' | 'not_ready' | 'off' | 'cancelled'

export type AiResult = { ok: true; step?: string; steps?: string[]; by: string } | { ok: false; why: AiFail; status?: AiStatus }

export const FAIL_TEXT: Record<AiFail, string> = {
  offline: '现在离线，先用页面上已有的建议',
  timeout: '模型太久没回，先用页面上已有的建议',
  down: '模型暂时不可用，先用页面上已有的建议',
  stale: '模型服务换过了，需要重新确认',
  required: '需要先确认发送范围',
  bad: '模型给的建议不合用，先用页面上已有的建议',
  not_ready: '模型服务现在不可用，先用页面上已有的建议',
  off: '已关掉 AI 建议',
  cancelled: '已取消',
}

/** 发给服务器的请求体：只拿允许的三样和连接信息（F09 的字段白名单，前端这一道） */
export function requestOf(kind: AiKind, o: { title: string; reason?: HelpReason; current?: string; conn: string; dest: string; once?: boolean }) {
  const body: Record<string, unknown> = { kind, title: o.title.slice(0, 120), conn: o.conn, dest: o.dest }
  if (kind === 'stuck' && o.reason) body.reason = o.reason
  if (o.current) body.current = o.current.slice(0, 200)
  if (o.once) body.once = true
  return body
}

/** 能不能用：账号（不是演示、不是本机档案）、服务可用、本人没关掉 */
export function aiUsable(o: { scope: 'account' | 'local' | 'demo'; status: AiStatus | null; off: boolean }) {
  return o.scope === 'account' && !o.off && !!o.status?.ready && !!o.status.conn
}

/** 现在是不是已经允许直接发送（对得上现在的连接和地址） */
export const trusted = (s: AiStatus | null) => !!s?.ready && !!s.conn && !!s.consent && s.consent.conn === s.conn.id && s.consent.dest === s.conn.dest

/**
 * 开始一轮时要不要自动请 AI 想（只在已经允许直接发送时）：本人选的固定方式“给我一步”“逐步引导”才会；
 * 自适应陪跑（auto）的提示一律用固定文案（F10）；续做有上次留下的一步，不另请
 */
export function autoAsk(mode: StartMode, o: { usable: boolean; trusted: boolean; resumed: boolean; quiet: boolean }): AiKind | null {
  if (!o.usable || !o.trusted || o.resumed || o.quiet) return null
  if (mode === 'direct') return 'step'
  if (mode === 'guide') return 'steps'
  return null
}

/** 卡住时的建议：先给内置的（立刻，不等任何计时），AI 换过的办法对得上这个原因才用（F08） */
export function tipOf(s: Pick<Session, 'reason' | 'ai'>): { text: string; by: 'ai' | 'local'; from?: string } | null {
  if (!s.reason) return null
  if (s.ai?.tip && s.ai.tipFor === s.reason) return { text: s.ai.tip, by: 'ai', from: s.ai.by }
  return { text: HELP[s.reason].tip, by: 'local' }
}

/** 给我一步、逐步引导的提示文字：AI 的建议（这一轮里临时的）优先，没有就用内置的 */
export function leadOf(mode: StartMode, s: Pick<Session, 'guide' | 'ai'>, local: string): { text: string; by: 'ai' | 'local'; from?: string } {
  if (mode === 'guide' && s.ai?.steps?.length === 3) return { text: s.ai.steps[Math.min(2, s.guide)], by: 'ai', from: s.ai.by }
  if (mode === 'direct' && s.ai?.step) return { text: s.ai.step, by: 'ai', from: s.ai.by }
  return { text: local, by: 'local' }
}

/**
 * 把一次 AI 建议的结果放进这一轮（只在本机）：只改 session.ai（逐步引导拿到新的三小步时回到第一步），
 * 不碰随手写的文字、光标、自拟的第一步，也不碰任务本身的步骤清单（F06、F07）。
 * 请求发出时是哪件事（task）和现在这一轮对不上（换了一件事、这一轮结束了），迟到的结果丢掉（F09 的回退）
 */
export function applyAi(s: Session | null, task: string, ask: AiKind, result: AiResult, reason?: HelpReason): boolean {
  if (!s || s.task !== task || !result.ok) return false
  const ai = { ...(s.ai ?? {}) }
  if (ask === 'steps' && result.steps?.length === 3) {
    ai.steps = result.steps
    s.guide = 0
  } else if (ask === 'step' && result.step) ai.step = result.step
  else if (ask === 'stuck' && result.step && reason) {
    ai.tip = result.step
    ai.tipFor = reason
  } else return false
  ai.by = result.by
  s.ai = ai
  return true
}

/* ---------------- 和服务器说话 ---------------- */

const BASE = '/api/coach-ai'

async function json(r: Response) {
  const t = await r.text()
  try {
    return t ? JSON.parse(t) : null
  } catch {
    return null
  }
}

export async function fetchStatus(fetchFn: typeof fetch = fetch): Promise<AiStatus | null> {
  try {
    const r = await fetchFn(`${BASE}/status`, { credentials: 'same-origin' })
    return r.ok ? ((await json(r)) as AiStatus) : null
  } catch {
    return null
  }
}

/** 以后都直接发送（只对本人现在看到的这个连接和地址） */
export async function grantConsent(s: AiStatus, fetchFn: typeof fetch = fetch): Promise<AiStatus | null> {
  if (!s.conn) return null
  try {
    const r = await fetchFn(`${BASE}/consent`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conn: s.conn.id, dest: s.conn.dest, fields: s.fields, version: s.version }),
    })
    const j = await json(r)
    return (r.ok ? j : j?.status) ?? null
  } catch {
    return null
  }
}

export async function revokeConsent(fetchFn: typeof fetch = fetch) {
  try {
    const r = await fetchFn(`${BASE}/consent`, { method: 'DELETE', credentials: 'same-origin' })
    return r.ok
  } catch {
    return false
  }
}

/** 请一次建议。离线时不发；超时由前端自己的截止时间控制（服务器另有截止时间） */
export async function suggest(body: Record<string, unknown>, o: { signal?: AbortSignal; timeoutMs?: number; online?: boolean; fetchFn?: typeof fetch } = {}): Promise<AiResult> {
  if (o.online === false) return { ok: false, why: 'offline' }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort('timeout'), o.timeoutMs ?? 15_000)
  const onAbort = () => ctl.abort('cancelled')
  o.signal?.addEventListener('abort', onAbort)
  try {
    const r = await (o.fetchFn ?? fetch)(`${BASE}/suggest`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    })
    const j = await json(r)
    if (r.ok && (typeof j?.step === 'string' || (Array.isArray(j?.steps) && j.steps.length === 3))) return { ok: true, step: j.step, steps: j.steps, by: j.by?.name ?? '模型' }
    const code = j?.code as string | undefined
    if (code === 'consent_stale') return { ok: false, why: 'stale', status: j?.status }
    if (code === 'consent_required') return { ok: false, why: 'required' }
    if (code === 'not_ready') return { ok: false, why: 'not_ready' }
    if (code === 'bad_output') return { ok: false, why: 'bad' }
    if (code === 'timeout') return { ok: false, why: 'timeout' }
    return { ok: false, why: 'down' }
  } catch {
    if (o.signal?.aborted) return { ok: false, why: 'cancelled' }
    if (ctl.signal.aborted) return { ok: false, why: 'timeout' }
    return { ok: false, why: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'down' }
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort', onAbort)
  }
}
