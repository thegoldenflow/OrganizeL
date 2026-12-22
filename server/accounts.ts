import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import type { PoolClient } from 'pg'
import { pool } from './db.ts'

/*
 * 账号、密码、登录状态、邀请码。
 *
 * - 密码用 scrypt 加盐哈希后存（node:crypto 自带，不用装别的包），库里没有明文。
 * - 登录状态：登录成功时生成一个随机 token 放进 cookie，库里只存它的 sha256。
 *   数据库泄露了也拿不到能直接用的 token。
 * - 邀请码同理只存 sha256，生成时显示一次。
 */

export interface User {
  id: number
  username: string
  isDemo: boolean
}

/**
 * 演示账号：启动时自动建。用户名和密码都是 guest，是公开的（登录页上写着）；
 * 登录页点“看看演示”也能免密进入。只有它有演示数据，大家共用一份。
 */
export const DEMO_USERNAME = 'guest'
export const DEMO_PASSWORD = 'guest'
/** v0.2.0 时演示账号叫 demo（启动时会改名为 guest）。这两个名字都不让别人注册，免得被当成演示账号 */
const RESERVED = [DEMO_USERNAME, 'demo']

/** 登录状态保持多久。每天第一次用到时顺延，常用的话不会掉线 */
export const SESSION_DAYS = 30

export function usernameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return '请填写用户名'
  const n = name.trim()
  if (n.length < 2 || n.length > 32) return '用户名要 2 到 32 个字'
  // 字母（含中文）、数字、下划线、点、短横线
  if (!/^[\p{L}\p{N}_.-]+$/u.test(n)) return '用户名只能用字母、汉字、数字和 _ . -'
  if (RESERVED.includes(n.toLowerCase())) return '这个用户名留给演示账号了，换一个吧'
  return null
}

export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || !pw) return '请填写密码'
  if (pw.length < 8) return '密码至少 8 位'
  if (pw.length > 200) return '密码太长了'
  return null
}

/* ---------------- 密码 ---------------- */

// N = 2^14：每次计算约 16 MB 内存、几十毫秒，是 Node 文档里的默认强度
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const KEYLEN = 64

function scrypt(pw: string, salt: Buffer, keylen: number, opts: ScryptOptions) {
  return new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))))
}

/** 存储格式：scrypt$N$r$p$盐$哈希（盐和哈希是 base64）。以后要调强度，旧密码照样能验 */
export async function hashPassword(pw: string) {
  const salt = randomBytes(16)
  const key = await scrypt(pw.normalize('NFC'), salt, KEYLEN, SCRYPT)
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$')
}

/** 没有这个账号时也算一遍，让“账号不存在”和“密码不对”花的时间差不多，不能靠计时试出哪些用户名存在 */
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'))

export async function verifyPassword(pw: string, stored: string | null | undefined) {
  const parts = (stored ?? DUMMY_HASH).split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, N, r, p, salt, hash] = parts
  const expected = Buffer.from(hash, 'base64')
  const key = await scrypt(pw.normalize('NFC'), Buffer.from(salt, 'base64'), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  })
  return !!stored && timingSafeEqual(key, expected)
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/* ---------------- 账号 ---------------- */

type UserRow = { id: number; username: string; is_demo: boolean }
const toUser = (r: UserRow): User => ({ id: r.id, username: r.username, isDemo: r.is_demo })

export async function findUser(username: string) {
  const { rows } = await pool.query<UserRow & { password_hash: string | null }>(
    'select id, username, is_demo, password_hash from users where lower(username) = lower($1)',
    [username.trim()],
  )
  return rows[0] ? { ...toUser(rows[0]), passwordHash: rows[0].password_hash } : null
}

/** 演示账号（启动时已经建好，见 migrate.ts） */
export async function demoUser(): Promise<User> {
  const { rows } = await pool.query<UserRow>('select id, username, is_demo from users where is_demo')
  if (!rows[0]) throw new Error('没有演示账号：服务启动时应该已经建好')
  return toUser(rows[0])
}

/** 建演示账号（已经有了就不动；不用 on conflict，免得每次启动都白白用掉一个 id） */
export async function ensureDemoUser(db: PoolClient) {
  await db.query(`insert into users (username, is_demo) select $1, true where not exists (select 1 from users where is_demo)`, [DEMO_USERNAME])
  // v0.2.0 的演示账号叫 demo：改名为 guest（万一已经有普通账号叫 guest，就不动，免得撞名启动失败）
  await db.query(
    `update users set username = $1
      where is_demo and username <> $1
        and not exists (select 1 from users where lower(username) = lower($1) and not is_demo)`,
    [DEMO_USERNAME],
  )
}

export async function touchLogin(userId: number) {
  await pool.query('update users set last_login_at = now() where id = $1', [userId])
}

export type RegisterResult = { ok: true; user: User } | { ok: false; status: number; error: string }

/**
 * 用邀请码注册：在一个事务里检查邀请码、建账号、把邀请码标成用过。
 * 邀请码用 for update 锁住，两个人同时拿同一个码注册，只有一个能成功。
 */
export async function register(username: string, password: string, invite: string): Promise<RegisterResult> {
  const hash = await hashPassword(password)
  const db = await pool.connect()
  try {
    await db.query('begin')
    const inv = await db.query(
      `select code_hash from invites
        where code_hash = $1 and used_at is null and (expires_at is null or expires_at > now())
        for update`,
      [sha256(normalizeInvite(invite))],
    )
    if (!inv.rows[0]) {
      await db.query('rollback')
      return { ok: false, status: 400, error: '邀请码不对，或者已经用过、过期了' }
    }
    let row: UserRow
    try {
      const r = await db.query<UserRow>('insert into users (username, password_hash, last_login_at) values ($1, $2, now()) returning id, username, is_demo', [
        username.trim(),
        hash,
      ])
      row = r.rows[0]
    } catch (e) {
      await db.query('rollback')
      if ((e as { code?: string }).code === '23505') return { ok: false, status: 409, error: '这个用户名已经有人用了，换一个吧' }
      throw e
    }
    await db.query('update invites set used_by = $1, used_at = now() where code_hash = $2', [row.id, inv.rows[0].code_hash])
    await db.query('commit')
    return { ok: true, user: toUser(row) }
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}

/* ---------------- 登录状态 ---------------- */

/**
 * 演示账号最多同时留多少个登录状态。它免密就能进，谁都能不停地新建；
 * 超出时，最久没用的先退出（有效期每天顺延，最近用过的到期最晚），再点一次“看看演示”就又进来了。
 */
export const DEMO_SESSIONS_MAX = 1000

export async function createSession(userId: number, isDemo = false) {
  const token = randomBytes(32).toString('base64url')
  await pool.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3::int))`, [
    sha256(token),
    userId,
    SESSION_DAYS,
  ])
  // 顺手清掉过期的，表不会越积越多
  await pool.query('delete from sessions where expires_at < now()')
  if (isDemo) {
    await pool.query(
      `delete from sessions where user_id = $1 and token_hash in (
         select token_hash from sessions where user_id = $1 order by expires_at desc, created_at desc offset $2)`,
      [userId, DEMO_SESSIONS_MAX],
    )
  }
  return token
}

/**
 * token 对应的账号；过期或不存在返回 null。
 * renewed：这次顺延了有效期（距上次顺延超过一天），调用方要把 cookie 也重新发一次。
 */
export async function userForToken(token: string): Promise<{ user: User; renewed: boolean } | null> {
  const { rows } = await pool.query<UserRow & { renew: boolean }>(
    `select u.id, u.username, u.is_demo,
            s.expires_at < now() + make_interval(days => $2::int - 1) as renew
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [sha256(token), SESSION_DAYS],
  )
  const r = rows[0]
  if (!r) return null
  if (r.renew) await pool.query('update sessions set expires_at = now() + make_interval(days => $2::int) where token_hash = $1', [sha256(token), SESSION_DAYS])
  return { user: toUser(r), renewed: r.renew }
}

export async function deleteSession(token: string) {
  await pool.query('delete from sessions where token_hash = $1', [sha256(token)])
}

/* ---------------- 邀请码 ---------------- */

// 去掉了容易看混的 0 O 1 I L
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

/** 形如 NS-7KQ4-M2XD-9PTA：12 位随机字符，约 59 位熵，在线猜不出来 */
export function newInviteCode() {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
  return `NS-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`
}

/** 用户输入的邀请码：不分大小写，空格和短横线随便 */
export function normalizeInvite(code: string) {
  const s = code.toUpperCase().replace(/[^0-9A-Z]/g, '')
  // 前缀 NS 可写可不写
  return s.length === 14 && s.startsWith('NS') ? s.slice(2) : s
}
