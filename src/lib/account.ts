/*
 * 账号：现在登录的是谁、登录/注册/演示/退出的接口，以及按身份区分的本机存储键。
 *
 * 浏览器本机存的东西（数据副本、首页视图、引导看没看过……）都按身份分开放：
 * 同一个浏览器里换账号登录、换本机档案，不会看到上一个身份的数据，也不会把它存进新身份。
 *
 * 身份有三种（coach/types.ts 的 Identity）：登录的账号、演示账号、不登录的本机档案（L04）。
 * 本机档案没有密码，也不是服务器上的账号：它的编号只用来区分本机存储，从不发给服务器。
 */

import type { Identity } from '../coach/types'

export interface User {
  id: number
  username: string
  isDemo: boolean
  /** 本机档案（不登录）：不是服务器上的账号，id 固定为 0 */
  local?: boolean
}

let current: User | null = null
let identity: Identity | null = null

/** 最近一次登录的账号：连不上服务器时，用它的本机副本先用着 */
const LAST_USER_KEY = 'nextstep-last-user'
/** 上次打开的是哪种身份：本机档案的话，下次打开直接进这个档案，不先问服务器 */
export const LAST_IDENTITY_KEY = 'nextstep-last-identity'

function writeKey(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

export function setCurrentUser(u: User) {
  current = u
  identity = { scope: u.isDemo ? 'demo' : 'account', space: `u${u.id}`, profile: 'main', label: u.username }
  writeKey(LAST_USER_KEY, JSON.stringify(u))
  writeKey(LAST_IDENTITY_KEY, JSON.stringify({ scope: 'account' }))
}

/** 进入一个本机档案（不登录）：之后的本机存储都用这个档案自己的键 */
export function setLocalProfile(p: { id: string; name: string }, device: string) {
  current = { id: 0, username: p.name, isDemo: false, local: true }
  identity = { scope: 'local', space: `d${device}`, profile: p.id, label: p.name }
  writeKey(LAST_IDENTITY_KEY, JSON.stringify({ scope: 'local', profile: p.id }))
}

/** 上次打开的本机档案编号（上次用的是账号就是 null） */
export function lastLocalProfile(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_IDENTITY_KEY) ?? 'null') as { scope?: string; profile?: string } | null
    return v?.scope === 'local' && typeof v.profile === 'string' ? v.profile : null
  } catch {
    return null
  }
}

/** 切换到另一个本机档案：记下它，重新加载页面后打开 */
export function rememberLocalProfile(id: string) {
  writeKey(LAST_IDENTITY_KEY, JSON.stringify({ scope: 'local', profile: id }))
}

/** 离开本机档案、回到登录页：下次打开不再直接进档案 */
export function forgetLocalProfile() {
  writeKey(LAST_IDENTITY_KEY, null)
}

export function currentUser(): User {
  if (!current) throw new Error('还没有登录')
  return current
}

export function currentIdentity(): Identity {
  if (!identity) throw new Error('还没有登录')
  return identity
}

/** 现在是不是本机档案（不登录、不连服务器） */
export const isLocalProfile = () => identity?.scope === 'local'

function lastUser(): User | null {
  try {
    const u = JSON.parse(localStorage.getItem(LAST_USER_KEY) ?? 'null') as User | null
    if (u && typeof u.id === 'number' && typeof u.username === 'string') return u
  } catch {
    /* 读不到就当没有 */
  }
  return null
}

/** 本机档案的存储键前缀：nextstep-p<档案编号>-v1。和账号的 nextstep-u<id>-v1 不会重名 */
export const localKeyBase = (profileId: string) => `nextstep-p${profileId}-v1`

/**
 * 当前身份在本机存储里的键：账号是 nextstep-u12-v1，本机档案是 nextstep-p<编号>-v1，
 * 以及 nextstep-u12-v1-view 这类附属键
 */
export function storageKey(suffix?: string) {
  const id = currentIdentity()
  const base = id.scope === 'local' ? localKeyBase(id.profile) : `nextstep-${id.space}-v1`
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
  writeKey(LAST_USER_KEY, null)
  writeKey(LAST_IDENTITY_KEY, null)
  await post('logout').catch(() => {})
}
