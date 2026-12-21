import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { AiError } from './errors.ts'

/*
 * API Key 的加密：AES-256-GCM。
 *
 * - 主密钥来自环境变量 AI_MASTER_KEY（至少 32 个字符），不进数据库、不进 git。
 *   用 HKDF 从它派生出真正的 32 字节加密密钥，所以主密钥写成任意长字符串都行。
 * - 每个 Key 单独一个随机 12 字节 IV；GCM 的认证标签能发现密文被改过或主密钥不对。
 * - 附加数据（AAD）绑定连接的 id：把 A 连接的密文抄到 B 连接上也解不开。
 * - 存的格式：v1.<iv>.<tag>.<密文>，都是 base64url。
 */

const ENV = 'AI_MASTER_KEY'
const MIN_LENGTH = 32

let cached: { secret: string; key: Buffer; kid: string } | null = null

function derive() {
  const secret = process.env[ENV] ?? ''
  if (cached?.secret === secret) return cached
  if (secret.length < MIN_LENGTH) return null
  const key = Buffer.from(hkdfSync('sha256', secret, 'nextstep-ai-keys', 'aes-256-gcm v1', 32))
  // 主密钥的“指纹”：存在每条记录上，换了主密钥时不用解密就能知道哪些 Key 要重填
  const kid = createHash('sha256').update(key).digest('hex').slice(0, 12)
  cached = { secret, key, kid }
  return cached
}

/** 主密钥是否可用。没设置或太短时返回原因，界面上照着提示做 */
export function masterKeyProblem(): string | null {
  const v = process.env[ENV]
  if (!v) return `服务器还没有设置主密钥 ${ENV}，暂时不能保存 Key`
  if (v.length < MIN_LENGTH) return `主密钥 ${ENV} 太短（至少 ${MIN_LENGTH} 个字符）`
  return null
}

/** 当前主密钥的指纹；主密钥不可用时为 null */
export function currentKid() {
  return derive()?.kid ?? null
}

export function encryptKey(plain: string, connectionId: string) {
  const d = derive()
  if (!d) throw new AiError('master_key', masterKeyProblem() ?? '主密钥不可用', { http: 409 })
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', d.key, iv)
  cipher.setAAD(Buffer.from(connectionId))
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return { cipher: ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.'), kid: d.kid }
}

export function decryptKey(stored: string, connectionId: string) {
  const d = derive()
  if (!d) throw new AiError('master_key', masterKeyProblem() ?? '主密钥不可用', { http: 409 })
  const [v, iv, tag, ct] = stored.split('.')
  if (v !== 'v1' || !iv || !tag || !ct) throw new AiError('master_key', '保存的 Key 格式不对，请重新填写这个 Key', { http: 409 })
  try {
    const decipher = createDecipheriv('aes-256-gcm', d.key, Buffer.from(iv, 'base64url'))
    decipher.setAAD(Buffer.from(connectionId))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    // GCM 认证失败：主密钥换过了，或者密文被改过。不把底层错误往外带
    throw new AiError('master_key', '解不开保存的 Key：服务器的主密钥（AI_MASTER_KEY）换过了。请重新填写这个 Key', { http: 409 })
  }
}

/** 界面上显示的掩码：只露末尾 4 位 */
export function maskOf(last4: string | null) {
  return last4 ? `••••${last4}` : null
}
