import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pool } from '../db.ts'
import { labelOf, type ProviderKind } from './catalog.ts'
import { currentKid, encryptKey, maskOf } from './crypto.ts'
import type { ModelInfo } from './adapters/index.ts'

/** 建表。服务启动时调用 */
export async function prepareAiSchema() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await pool.query(sql)
}

export interface LastCheck {
  ok: boolean
  at: string
  ms: number
  /** 成功时：拿到几个模型 */
  count?: number
  /** 失败时：错误码和中文说明 */
  code?: string
  message?: string
}

/** 库里的一行。key_cipher 只在服务器内部用，永远不要原样返回给前端 */
export interface ConnectionRow {
  id: string
  kind: ProviderKind
  preset: string | null
  name: string
  base_url: string
  key_cipher: string | null
  key_kid: string | null
  key_last4: string | null
  enabled: boolean
  is_default: boolean
  default_model: string | null
  models: ModelInfo[] | null
  models_at: Date | null
  last_check: LastCheck | null
  created_at: Date
  updated_at: Date
}

/** 给前端看的样子：没有密文，Key 只有掩码 */
export function toPublic(r: ConnectionRow) {
  const kid = currentKid()
  return {
    id: r.id,
    kind: r.kind,
    preset: r.preset,
    provider: labelOf(r.kind, r.preset),
    name: r.name,
    baseUrl: r.base_url,
    hasKey: !!r.key_cipher,
    keyMask: r.key_cipher ? maskOf(r.key_last4) : null,
    /** 主密钥换过了（或还没设置），这个 Key 解不开，要重新填 */
    keyUnreadable: !!r.key_cipher && (!kid || r.key_kid !== kid),
    enabled: r.enabled,
    isDefault: r.is_default,
    defaultModel: r.default_model,
    modelCount: r.models?.length ?? null,
    modelsAt: r.models_at?.toISOString() ?? null,
    lastCheck: r.last_check,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }
}
export type PublicConnection = ReturnType<typeof toPublic>

// 全站共用：owner_id 先一律是 null。账号功能合并后，在这些查询里加 owner_id 条件即可。
const COLS = 'id, kind, preset, name, base_url, key_cipher, key_kid, key_last4, enabled, is_default, default_model, models, models_at, last_check, created_at, updated_at'

export async function listConnections(): Promise<ConnectionRow[]> {
  const { rows } = await pool.query<ConnectionRow>(`select ${COLS} from ai_connections where owner_id is null order by created_at, id`)
  return rows
}

export async function getConnection(id: string): Promise<ConnectionRow | null> {
  const { rows } = await pool.query<ConnectionRow>(`select ${COLS} from ai_connections where id = $1 and owner_id is null`, [id])
  return rows[0] ?? null
}

export async function getDefaultConnection(): Promise<ConnectionRow | null> {
  const { rows } = await pool.query<ConnectionRow>(`select ${COLS} from ai_connections where owner_id is null and is_default limit 1`)
  return rows[0] ?? null
}

function keyColumns(apiKey: string | null, id: string) {
  if (!apiKey) return { cipher: null, kid: null, last4: null }
  const { cipher, kid } = encryptKey(apiKey, id)
  return { cipher, kid, last4: apiKey.slice(-4) }
}

export async function createConnection(input: { kind: ProviderKind; preset: string | null; name: string; baseUrl: string; apiKey: string | null }) {
  const id = randomUUID()
  const k = keyColumns(input.apiKey, id)
  const client = await pool.connect()
  try {
    await client.query('begin')
    // 第一个连接自动成为默认连接
    const { rows: hasDefault } = await client.query('select 1 from ai_connections where owner_id is null and is_default limit 1')
    const { rows } = await client.query<ConnectionRow>(
      `insert into ai_connections (id, kind, preset, name, base_url, key_cipher, key_kid, key_last4, is_default)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${COLS}`,
      [id, input.kind, input.preset, input.name, input.baseUrl, k.cipher, k.kid, k.last4, hasDefault.length === 0],
    )
    await client.query('commit')
    return rows[0]
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

export interface ConnectionPatch {
  name?: string
  baseUrl?: string
  /** string：换新 Key；null：清掉 Key；undefined：不动 */
  apiKey?: string | null
  enabled?: boolean
  defaultModel?: string | null
  isDefault?: true
}

export async function updateConnection(id: string, p: ConnectionPatch): Promise<ConnectionRow | null> {
  const sets: string[] = []
  const vals: unknown[] = []
  const set = (col: string, v: unknown) => {
    vals.push(v)
    sets.push(`${col} = $${vals.length}`)
  }
  if (p.name !== undefined) set('name', p.name)
  if (p.baseUrl !== undefined) {
    set('base_url', p.baseUrl)
    // 换了地址，旧的模型列表和测试结果就不作数了
    set('models', null)
    set('models_at', null)
    set('last_check', null)
  }
  if (p.apiKey !== undefined) {
    const k = keyColumns(p.apiKey, id)
    set('key_cipher', k.cipher)
    set('key_kid', k.kid)
    set('key_last4', k.last4)
    if (p.baseUrl === undefined) set('last_check', null)
  }
  if (p.enabled !== undefined) set('enabled', p.enabled)
  if (p.defaultModel !== undefined) set('default_model', p.defaultModel)

  const client = await pool.connect()
  try {
    await client.query('begin')
    if (p.isDefault) {
      await client.query('update ai_connections set is_default = false where owner_id is null and is_default and id <> $1', [id])
      set('is_default', true)
    }
    vals.push(id)
    const { rows } = await client.query<ConnectionRow>(
      `update ai_connections set ${[...sets, 'updated_at = now()'].join(', ')} where id = $${vals.length} and owner_id is null returning ${COLS}`,
      vals,
    )
    await client.query('commit')
    return rows[0] ?? null
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

export async function deleteConnection(id: string) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const { rows } = await client.query<{ is_default: boolean }>('delete from ai_connections where id = $1 and owner_id is null returning is_default', [id])
    // 删掉的是默认连接：让最早建的那个启用中的连接接班
    if (rows[0]?.is_default) {
      await client.query(
        `update ai_connections set is_default = true
         where id = (select id from ai_connections where owner_id is null and enabled order by created_at, id limit 1)`,
      )
    }
    await client.query('commit')
    return rows.length > 0
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

/** 记下测试结果；成功时连模型列表一起存 */
export async function saveCheck(id: string, check: LastCheck, models?: ModelInfo[]) {
  if (models) {
    // 默认模型不动：就算它不在新列表里，也让用户自己决定换不换（界面上会提示）
    await pool.query('update ai_connections set last_check = $2, models = $3, models_at = now() where id = $1', [
      id,
      JSON.stringify(check),
      JSON.stringify(models),
    ])
  } else {
    await pool.query('update ai_connections set last_check = $2 where id = $1', [id, JSON.stringify(check)])
  }
}
