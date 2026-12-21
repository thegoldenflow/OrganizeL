/*
 * 账号：现在登录的是谁、登录/注册/演示/退出的接口，以及按账号区分的本机存储键。
 *
 * 浏览器本机存的东西（数据副本、首页视图、引导看没看过……）都按账号分开放：
 * 同一个浏览器里换账号登录，不会看到上一个账号的数据，也不会把它存进新账号。
 */

export interface User {
  id: number
  username: string
  isDemo: boolean
}

let current: User | null = null

/** 最近一次登录的账号：连不上服务器时，用它的本机副本先用着 */
const LAST_USER_KEY = 'nextstep-last-user'

export function setCurrentUser(u: User) {
  current = u
  try {
    localStorage.setItem(LAST_USER_KEY, JSON.stringify(u))
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

export function currentUser(): User {
  if (!current) throw new Error('还没有登录')
  return current
}

function lastUser(): User | null {
  try {
    const u = JSON.parse(localStorage.getItem(LAST_USER_KEY) ?? 'null') as User | null
    if (u && typeof u.id === 'number' && typeof u.username === 'string') return u
  } catch {
    /* 读不到就当没有 */
  }
  return null
}

/** 当前账号在本机存储里的键：nextstep-u12-v1，以及 nextstep-u12-v1-view 这类附属键 */
export function storageKey(suffix?: string) {
  const base = `nextstep-u${currentUser().id}-v1`
  return suffix ? `${base}-${suffix}` : base
}

/** 接口返回的错误：message 是能直接给用户看的话 */
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function post(path: string, body: unknown = {}) {
  let res: Response
  try {
    res = await fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new ApiError(0, '连不上服务器，检查一下网络再试')
  }
  if (res.status === 204) return null
  const data = (await res.json().catch(() => ({}))) as { user?: User; error?: string }
  if (!res.ok) throw new ApiError(res.status, data.error ?? `出错了（HTTP ${res.status}）`)
  return data.user ?? null
}

export type Me = { kind: 'user'; user: User } | { kind: 'signed-out' } | { kind: 'offline'; user: User | null }

/** 打开页面时：问服务器现在登录的是谁。连不上的话，退回最近一次登录的账号（只用本机副本） */
export async function fetchMe(): Promise<Me> {
  try {
    const res = await fetch('/api/auth/me', { signal: AbortSignal.timeout(4000) })
    if (res.ok) {
      const { user } = (await res.json()) as { user: User | null }
      return user ? { kind: 'user', user } : { kind: 'signed-out' }
    }
  } catch {
    /* 连不上 */
  }
  return { kind: 'offline', user: lastUser() }
}

export const login = (username: string, password: string) => post('login', { username, password }) as Promise<User>
export const register = (username: string, password: string, invite: string) => post('register', { username, password, invite }) as Promise<User>
export const enterDemo = () => post('demo') as Promise<User>

export async function logout() {
  try {
    localStorage.removeItem(LAST_USER_KEY)
  } catch {
    /* 忽略 */
  }
  await post('logout').catch(() => {})
}
