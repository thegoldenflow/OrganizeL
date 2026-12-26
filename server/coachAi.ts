import { Router, type Request, type Response } from 'express'
import { pool } from './db.ts'
import { AiError, chat, getDefaultConnection } from './ai/index.ts'
import { masterKeyProblem } from './ai/crypto.ts'
import { presetInfo } from './ai/catalog.ts'

/*
 * 陪跑里的 AI 建议（整合 P5，F05–F10）：按这件事“给一步”“想三小步”“针对卡点换个办法”。
 *
 * 模型连接仍是全站共用的（server/ai/，F05），这里只多管一件事：每个账号对“把哪些内容发到哪里”的许可（F09）。
 *   - 连接可用不等于本人同意。许可按账号、用途记，绑定当时的连接编号、实际地址（协议 + 主机 + 端口）、允许的字段和说明版本；
 *     连接换了、地址改了、说明版本升了，旧许可就对不上，要重新问（409 consent_stale）。
 *   - 默认每次都问：没有持续许可时，只有本人这一次点了“这次发送”（once）才发。
 *   - 只收三样：任务标题、卡住的原因、页面上已经给出的建议（用来避免重复）。请求里多一个键就拒收（400），
 *     随手写、自拟的第一步、给下次的留话、草稿正文、令牌、实验内容都进不来。
 *   - 演示账号不能用（和 /api/ai 一样）；本机档案不连服务器，只用内置建议。
 *   - 失败、超时、输出不合格都回错误码，前端保留已经显示的内置建议和用户写的内容。日志不记标题和建议。
 *
 * 自适应陪跑的自动提示、研究流程不调用这里（F10）：前端只在本人选了固定方式“给我一步”“逐步引导”、或主动求助时才请求。
 */

export const coachAiRouter = Router()

/** 允许发送的字段（和前端 src/coach/ai.ts 一致） */
export const FIELDS = ['title', 'reason', 'current'] as const
/** 许可说明的版本：说明里写的发送范围变了就加 1，旧许可作废 */
export const CONSENT_VERSION = 1
const PURPOSE = 'coach'
const KINDS = new Set(['step', 'steps', 'stuck'])
/** 七种卡点（和 src/coach/modes.ts 的 HELP 一致），发给模型时用中文说法 */
const REASONS: Record<string, string> = {
  too_big: '太大了',
  unknown: '不知道怎么开始',
  distracted: '分心了',
  afraid: '怕做不好',
  boring: '无聊、提不起劲',
  tired: '没力气或没睡好',
  missing: '缺少材料',
}
const BODY_KEYS = new Set(['kind', 'title', 'reason', 'current', 'conn', 'dest', 'once'])
const timeoutMs = () => Number(process.env.COACH_AI_TIMEOUT_MS) || 12_000

/** 连接的实际地址：协议 + 主机 + 端口（改了接口地址就不一样） */
const destOf = (baseUrl: string) => {
  try {
    return new URL(baseUrl).origin
  } catch {
    return baseUrl
  }
}

/** 现在能不能用、用的是哪个连接 */
async function current() {
  const row = await getDefaultConnection()
  if (!row) return { ready: false as const, why: 'no_connection' as const, row: null }
  if (!row.enabled) return { ready: false as const, why: 'disabled' as const, row }
  if (!row.default_model) return { ready: false as const, why: 'no_model' as const, row }
  const keyless = row.kind === 'openai_compatible' && presetInfo(row.preset)?.keyOptional
  if (!row.key_cipher && !keyless) return { ready: false as const, why: 'no_key' as const, row }
  if (row.key_cipher && masterKeyProblem()) return { ready: false as const, why: 'master_key' as const, row }
  return { ready: true as const, why: null, row }
}

interface ConsentRow {
  conn_id: string
  dest: string
  fields: string
  version: number
  granted_at: Date
}

async function consentOf(userId: number) {
  const { rows } = await pool.query<ConsentRow>('select conn_id, dest, fields, version, granted_at from coach_ai_consent where user_id = $1 and purpose = $2', [userId, PURPOSE])
  return rows[0] ?? null
}

const fieldsText = FIELDS.join(',')
/** 持续许可是否还对得上现在的连接、地址、字段和版本 */
const matches = (c: ConsentRow | null, connId: string, dest: string) => !!c && c.conn_id === connId && c.dest === dest && c.fields === fieldsText && c.version === CONSENT_VERSION

async function status(userId: number) {
  const cur = await current()
  const c = await consentOf(userId)
  const conn = cur.row ? { id: cur.row.id, name: cur.row.name, dest: destOf(cur.row.base_url), model: cur.row.default_model } : null
  return {
    ready: cur.ready,
    why: cur.why,
    conn,
    // 只报“现在还有效的持续许可”：连接或地址变了，旧许可就当没有
    consent: conn && matches(c, conn.id, conn.dest) ? { conn: c!.conn_id, dest: c!.dest, at: c!.granted_at.toISOString() } : null,
    stale: !!c && !!conn && !matches(c, conn.id, conn.dest),
    fields: FIELDS,
    version: CONSENT_VERSION,
  }
}

const userOf = (req: Request) => req.user!.id

coachAiRouter.get('/status', async (req, res) => {
  res.json(await status(userOf(req)))
})

/** 以后都直接发送：只对现在这个连接和地址有效 */
coachAiRouter.put('/consent', async (req, res) => {
  const b = req.body ?? {}
  const cur = await current()
  if (!cur.ready || !cur.row) return void res.status(409).json({ error: '模型服务现在不可用', code: 'not_ready', status: await status(userOf(req)) })
  const dest = destOf(cur.row.base_url)
  if (b.conn !== cur.row.id || b.dest !== dest || b.version !== CONSENT_VERSION || JSON.stringify(b.fields) !== JSON.stringify(FIELDS))
    return void res.status(409).json({ error: '模型服务换过了，请看清新的发送范围再确认', code: 'consent_stale', status: await status(userOf(req)) })
  await pool.query(
    `insert into coach_ai_consent (user_id, purpose, conn_id, dest, fields, version) values ($1, $2, $3, $4, $5, $6)
     on conflict (user_id, purpose) do update set conn_id = excluded.conn_id, dest = excluded.dest, fields = excluded.fields, version = excluded.version, granted_at = now()`,
    [userOf(req), PURPOSE, cur.row.id, dest, fieldsText, CONSENT_VERSION],
  )
  res.json(await status(userOf(req)))
})

/** 改回每次询问（撤回持续许可）。撤回后不会因为别的操作自己恢复 */
coachAiRouter.delete('/consent', async (req, res) => {
  await pool.query('delete from coach_ai_consent where user_id = $1', [userOf(req)])
  res.status(204).end()
})

const SYSTEM: Record<string, string> = {
  step: `你帮人开始做一件事。用户会给出事情的标题（title），可能还有页面上已经给过的建议（current）。
只回一行中文：一个具体、半分钟内能开始的动作，不超过 40 个字，不加编号、引号或解释。
给过 current 时，换一个不同的做法。不要评判这件事，也不要追问。`,
  steps: `你帮人开始做一件事。用户会给出事情的标题（title），可能还有页面上已经给过的建议（current）。
回三小步，一行一步，共三行，每步不超过 30 个字，按先后排，第一步半分钟内就能开始。不加解释。
给过 current 时，换一组不同的做法。`,
  stuck: `你帮卡住的人重新开始。用户会给出事情的标题（title）、卡住的原因（reason）和页面上已经给过的建议（current）。
只回一行中文：一个针对这个原因、比 current 更容易的动作，不超过 40 个字，不加编号或解释。
原因是没力气时，可以建议先休息。`,
}

/** 检查模型的输出：一行一个动作，或者正好三步；不合格就当失败，前端保留内置建议 */
export function parseSuggestion(kind: string, text: string): { step: string } | { steps: string[] } | null {
  const lines = text
    .split(/\r?\n/)
    .map((x) => x.replace(/^\s*(?:\d+\s*[.、．)）]|第[一二三]步[:：]?|[-•*])\s*/, '').replace(/^["“”']+|["“”']+$/g, '').trim())
    .filter(Boolean)
  const ok = (s: string, max: number) => s.length >= 2 && s.length <= max
  if (kind === 'steps') return lines.length === 3 && lines.every((s) => ok(s, 40)) ? { steps: lines } : null
  return lines.length === 1 && ok(lines[0], 60) ? { step: lines[0] } : null
}

class Bad extends Error {}

function input(b: unknown) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Bad('请求格式不对')
  const x = b as Record<string, unknown>
  for (const k of Object.keys(x)) if (!BODY_KEYS.has(k)) throw new Bad(`不能发送 ${k}：只允许标题、卡住的原因和页面上已有的建议`)
  if (typeof x.kind !== 'string' || !KINDS.has(x.kind)) throw new Bad('kind 不对')
  if (typeof x.title !== 'string' || !x.title.trim() || x.title.length > 120) throw new Bad('标题要有，最多 120 个字')
  if ((x.kind === 'stuck') !== (typeof x.reason === 'string' && x.reason in REASONS)) throw new Bad('卡住的原因不对')
  if (x.current !== undefined && (typeof x.current !== 'string' || x.current.length > 200)) throw new Bad('已有的建议太长了')
  if (typeof x.conn !== 'string' || typeof x.dest !== 'string') throw new Bad('缺少连接信息')
  if (x.once !== undefined && typeof x.once !== 'boolean') throw new Bad('once 只能是真假')
  return { kind: x.kind, title: x.title.trim(), reason: x.reason as string | undefined, current: (x.current as string | undefined)?.trim() || undefined, conn: x.conn, dest: x.dest, once: x.once === true }
}

coachAiRouter.post('/suggest', async (req: Request, res: Response) => {
  let q: ReturnType<typeof input>
  try {
    q = input(req.body)
  } catch (e) {
    if (e instanceof Bad) return void res.status(400).json({ error: e.message, code: 'bad_input' })
    throw e
  }
  const cur = await current()
  if (!cur.ready || !cur.row) return void res.status(409).json({ error: '模型服务现在不可用，先用内置建议', code: 'not_ready' })
  const dest = destOf(cur.row.base_url)
  // 前端确认时看到的连接和地址，和现在的对不上：不发，让本人重新看一眼
  if (q.conn !== cur.row.id || q.dest !== dest) return void res.status(409).json({ error: '模型服务换过了，需要重新确认', code: 'consent_stale', status: await status(userOf(req)) })
  if (!q.once && !matches(await consentOf(userOf(req)), cur.row.id, dest))
    return void res.status(403).json({ error: '还没有允许直接发送，需要先确认', code: 'consent_required' })
  try {
    const out = await chat({
      connectionId: cur.row.id,
      system: SYSTEM[q.kind],
      messages: [{ role: 'user', content: JSON.stringify({ title: q.title, ...(q.reason ? { reason: REASONS[q.reason] } : {}), ...(q.current ? { current: q.current } : {}) }) }],
      maxTokens: 400,
      timeoutMs: timeoutMs(),
    })
    const parsed = out.stopReason === 'end' || out.stopReason === 'max_tokens' ? parseSuggestion(q.kind, out.text) : null
    if (!parsed) return void res.status(502).json({ error: '模型给的建议格式不对，先用内置建议', code: 'bad_output' })
    res.json({ ...parsed, by: { name: cur.row.name, dest } })
  } catch (e) {
    if (e instanceof AiError) return void res.status(e.http ?? 502).json({ error: e.message, code: e.code })
    throw e
  }
})
