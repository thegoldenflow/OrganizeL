import { Router, type NextFunction, type Request, type Response } from 'express'
import {
  DEMO_PASSWORD,
  createSession,
  deleteSession,
  demoUser,
  findUser,
  passwordProblem,
  register,
  SESSION_DAYS,
  touchLogin,
  userForToken,
  usernameProblem,
  verifyPassword,
  type User,
} from './accounts.ts'

/*
 * 登录相关的接口，都在 /api/auth 下：
 *   GET  /me        现在登录的是谁：{ user }，没登录时 user 是 null
 *   POST /login     { username, password }
 *   POST /register  { username, password, invite }：凭邀请码注册，注册完直接登录
 *   POST /demo      免密进入演示账号（也可以走 /login：用户名 guest、密码 guest）
 *   POST /logout
 *
 * 登录状态放在 cookie 里（HttpOnly：页面脚本读不到；SameSite=Lax：别的网站发来的请求不带它）。
 */

const COOKIE = 'ns_session'

declare module 'express-serve-static-core' {
  interface Request {
    user?: User
  }
}

function tokenOf(req: Request) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

function setCookie(req: Request, res: Response, token: string) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    // 经 Caddy 的 https 访问时加 Secure；本机开发是 http，不加（否则浏览器不存）
    secure: req.secure,
    path: '/',
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
  })
}

function clearCookie(req: Request, res: Response) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' })
}

/** 需要登录的接口用它：没登录或登录过期，401 */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = tokenOf(req)
  const found = token ? await userForToken(token) : null
  if (!found) {
    res.status(401).json({ error: '请先登录' })
    return
  }
  if (found.renewed) setCookie(req, res, token!)
  req.user = found.user
  next()
}

/* ---------------- 失败次数限制 ---------------- */

/*
 * 同一个用户名、或同一个来源 15 分钟内失败太多次，先拒绝一阵子，挡住在线猜密码、猜邀请码。
 * 记在内存里：只有一个进程，重启清零也无所谓。
 * 来源地址：经 Cloudflare 时取 CF-Connecting-IP，否则取 Caddy 转过来的 X-Forwarded-For（见 index.ts 的 trust proxy）。
 */
const WINDOW_MS = 15 * 60 * 1000
const LIMITS = { user: 10, ip: 30 }
const failures = new Map<string, { n: number; until: number }>()

const ipOf = (req: Request) => req.get('cf-connecting-ip') ?? req.ip ?? 'unknown'

function blocked(keys: [string, number][]) {
  const now = Date.now()
  return keys.some(([k, max]) => {
    const f = failures.get(k)
    return !!f && f.until > now && f.n >= max
  })
}

function fail(keys: string[]) {
  const now = Date.now()
  if (failures.size > 5000) for (const [k, f] of failures) if (f.until <= now) failures.delete(k)
  for (const k of keys) {
    const f = failures.get(k)
    failures.set(k, f && f.until > now ? { n: f.n + 1, until: f.until } : { n: 1, until: now + WINDOW_MS })
  }
}

const TOO_MANY = '试错次数太多了，过 15 分钟再试'

/* ---------------- 接口 ---------------- */

export const auth = Router()

// 这些接口只收 JSON：别的网站用表单偷偷提交过来的请求（text/plain、form）直接拒绝
auth.use((req, res, next) => {
  if (req.method === 'POST' && !req.is('application/json')) {
    res.status(415).json({ error: '请求格式不对' })
    return
  }
  next()
})

// 没登录不算出错（打开页面时总要先问一下），所以返回 200 + null，不是 401
auth.get('/me', async (req, res) => {
  const token = tokenOf(req)
  const found = token ? await userForToken(token) : null
  if (found?.renewed) setCookie(req, res, token!)
  res.json({ user: found?.user ?? null })
})

async function signIn(req: Request, res: Response, user: User) {
  const token = await createSession(user.id, user.isDemo)
  setCookie(req, res, token)
  await touchLogin(user.id)
  res.json({ user })
}

auth.post('/login', async (req, res) => {
  const { username, password } = req.body ?? {}
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    res.status(400).json({ error: '请填写用户名和密码' })
    return
  }
  const found = await findUser(username)
  // 演示账号的密码是公开的（guest），不存在“猜密码”，所以不计失败次数，也不会被别人试错连累到登不进去
  if (found?.isDemo) {
    if (password !== DEMO_PASSWORD) {
      res.status(401).json({ error: `演示账号的密码是 ${DEMO_PASSWORD}` })
      return
    }
    await signIn(req, res, { id: found.id, username: found.username, isDemo: true })
    return
  }
  const keys: [string, number][] = [
    [`u:${username.trim().toLowerCase()}`, LIMITS.user],
    [`ip:${ipOf(req)}`, LIMITS.ip],
  ]
  if (blocked(keys)) {
    res.status(429).json({ error: TOO_MANY })
    return
  }
  const ok = await verifyPassword(password, found?.passwordHash)
  if (!found || !ok) {
    fail(keys.map(([k]) => k))
    res.status(401).json({ error: '用户名或密码不对' })
    return
  }
  await signIn(req, res, { id: found.id, username: found.username, isDemo: found.isDemo })
})

auth.post('/register', async (req, res) => {
  const { username, password, invite } = req.body ?? {}
  const problem = usernameProblem(username) ?? passwordProblem(password) ?? (typeof invite === 'string' && invite.trim() ? null : '请填写邀请码')
  if (problem) {
    res.status(400).json({ error: problem })
    return
  }
  const keys: [string, number][] = [[`ip:${ipOf(req)}`, LIMITS.ip]]
  if (blocked(keys)) {
    res.status(429).json({ error: TOO_MANY })
    return
  }
  const r = await register(username, password, invite)
  if (!r.ok) {
    // 只有邀请码不对才算一次失败（用户名被占用不算）
    if (r.status === 400) fail(keys.map(([k]) => k))
    res.status(r.status).json({ error: r.error })
    return
  }
  await signIn(req, res, r.user)
})

auth.post('/demo', async (req, res) => {
  await signIn(req, res, await demoUser())
})

auth.post('/logout', async (req, res) => {
  const token = tokenOf(req)
  if (token) await deleteSession(token)
  clearCookie(req, res)
  res.status(204).end()
})
