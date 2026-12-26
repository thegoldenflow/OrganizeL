import type { KV } from './log'

/*
 * 本机档案（L04）：不登录也能用，数据只存在这个浏览器里。同一台设备上可以建几份，各存各的。
 *
 * - 档案靠编号区分，名字只用来显示：改名不换编号，不会按名字合并两份数据。
 * - 同一个浏览器里名字不能重复（和 V2 一样），免得切换时认错。
 * - 没有密码：同一台设备上的人都能打开。档案编号只用来区分本机存储，从不发给服务器，也不能当登录凭据。
 */

export const DIRECTORY_KEY = 'nextstep-local-profiles'

export interface LocalProfile {
  id: string
  name: string
  createdAt: string
}

export interface Directory {
  v: 1
  /** 这台设备（这个浏览器）的随机编号 */
  device: string
  people: LocalProfile[]
}

export const randomId = (n = 12) => {
  const bytes = new Uint8Array(n / 2)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function readDirectory(kv: KV): Directory {
  try {
    const d = JSON.parse(kv.getItem(DIRECTORY_KEY) ?? 'null') as Directory | null
    if (d && d.v === 1 && typeof d.device === 'string' && Array.isArray(d.people)) {
      return { v: 1, device: d.device, people: d.people.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string') }
    }
  } catch {
    /* 坏了就当没有 */
  }
  return { v: 1, device: randomId(), people: [] }
}

function save(kv: KV, d: Directory) {
  kv.setItem(DIRECTORY_KEY, JSON.stringify(d))
}

/** 名字有什么问题（没问题是 null）。exceptId：改名时不和自己比 */
export function nameProblem(name: string, people: LocalProfile[], exceptId?: string): string | null {
  const n = name.trim()
  if (!n || [...n].length > 16) return '名字请写 1 到 16 个字'
  if (people.some((p) => p.id !== exceptId && p.name === n)) return '这台设备上已经有同名的档案了，换个名字吧'
  return null
}

export function createProfile(kv: KV, name: string, now = new Date()): LocalProfile {
  const d = readDirectory(kv)
  const problem = nameProblem(name, d.people)
  if (problem) throw new Error(problem)
  const p: LocalProfile = { id: randomId(), name: name.trim(), createdAt: now.toISOString() }
  save(kv, { ...d, people: [...d.people, p] })
  return p
}

export function renameProfile(kv: KV, id: string, name: string): LocalProfile {
  const d = readDirectory(kv)
  const p = d.people.find((x) => x.id === id)
  if (!p) throw new Error('找不到这个档案')
  const problem = nameProblem(name, d.people, id)
  if (problem) throw new Error(problem)
  const next = { ...p, name: name.trim() }
  save(kv, { ...d, people: d.people.map((x) => (x.id === id ? next : x)) })
  return next
}

export function findProfile(kv: KV, id: string | null): LocalProfile | undefined {
  return id ? readDirectory(kv).people.find((p) => p.id === id) : undefined
}

/**
 * 删掉一个前缀下的全部本机存储（base 本身和 base-xxx），返回删了几个键。
 * 清空当前档案时用：只动这一个档案（或这一个账号）的键。
 */
export function wipePrefix(kv: KV, base: string): number {
  const keys: string[] = []
  for (let i = 0; i < kv.length; i++) {
    const k = kv.key(i)
    if (k === base || k?.startsWith(`${base}-`)) keys.push(k)
  }
  for (const k of keys) kv.removeItem(k)
  return keys.length
}
