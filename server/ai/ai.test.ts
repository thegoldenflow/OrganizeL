/*
 * AI 模型连接模块的测试：本地假厂商（dev/fakeProviders.ts）+ 一个单独的测试数据库，不碰真实厂商、不用真 Key。
 *
 *   npm run test:ai
 *
 * 测试库默认是本机 Docker 数据库里的 nextstep_aitest（不存在会自动建），
 * 可以用环境变量 AI_TEST_DATABASE_URL 换。测试开始时会清空这个库里的 ai_connections 表。
 */
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'

process.env.DATABASE_URL = process.env.AI_TEST_DATABASE_URL ?? 'postgres://postgres:nextstep-dev@localhost:5440/nextstep_aitest'
if (!/aitest|test/.test(process.env.DATABASE_URL)) throw new Error('测试只能连名字里带 test 的数据库，免得清掉真数据')
process.env.AI_MASTER_KEY = 'test-master-key-0123456789-abcdefghijklmnop'

// ---- 收集测试期间所有日志，最后检查里面没有任何 Key ----
const logs: string[] = []
for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    logs.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    if (process.env.AI_TEST_VERBOSE) orig(...args)
  }
}

const express = (await import('express')).default
const { pool } = await import('../db.ts')
const { prepareDatabase } = await import('../migrate.ts')
const { mountAi, prepareAi, chat, testConnection } = await import('./index.ts')
const { startFakeProviders } = await import('./dev/fakeProviders.ts')

/** 测试里用过的所有 Key（都是假的），最后在日志、响应、数据库里找它们 */
const KEYS = new Set<string>()
const key = (prefix: string, flavor: string) => {
  const k = `${prefix}-${flavor}-sk-${Math.random().toString(36).slice(2, 14)}WXYZ`
  KEYS.add(k)
  return k
}
/** 所有接口响应的原文 */
const responses: string[] = []

let fake: Awaited<ReturnType<typeof startFakeProviders>>
let api: string
let server: ReturnType<ReturnType<typeof express>['listen']>

async function call(method: string, path: string, body?: unknown, rawBody?: string) {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: body !== undefined || rawBody ? { 'content-type': 'application/json' } : undefined,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
  const text = await r.text()
  responses.push(text)
  return { status: r.status, json: text ? JSON.parse(text) : null }
}

before(async () => {
  await prepareDatabase()
  await prepareAi()
  await pool.query('delete from ai_connections')
  fake = await startFakeProviders()
  const app = express()
  app.use(express.json())
  mountAi(app)
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`
})

after(async () => {
  server?.close()
  await fake?.close()
  await pool.end()
})

const FLAVORS = [
  { flavor: 'anthropic', kind: 'anthropic', model: 'claude-fake-1' },
  { flavor: 'openai', kind: 'openai', model: 'gpt-fake' },
  { flavor: 'deepseek', kind: 'deepseek', model: 'deepseek-fake' },
  { flavor: 'gemini', kind: 'gemini', model: 'gemini-fake' },
] as const

async function create(kind: string, baseUrl: string, apiKey?: string, extra: Record<string, unknown> = {}) {
  const r = await call('POST', '/connections', { kind, baseUrl, apiKey, ...extra })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json.connection
}

describe('厂商清单', () => {
  test('四家 + 兼容接口，主密钥就绪', async () => {
    const r = await call('GET', '/providers')
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.json.kinds.map((k: { kind: string }) => k.kind),
      ['anthropic', 'openai', 'deepseek', 'gemini', 'openai_compatible'],
    )
    assert.ok(r.json.presets.some((p: { id: string }) => p.id === 'ollama'))
    assert.equal(r.json.masterKey.ok, true)
  })
})

describe('各家都能连通、列模型、对话', () => {
  for (const f of FLAVORS) {
    test(f.kind, async () => {
      const k = key('good', f.flavor)
      const conn = await create(f.kind, fake.baseUrl[f.flavor], k)
      assert.equal(conn.keyMask, '••••WXYZ')
      assert.equal(conn.hasKey, true)

      const t = await call('POST', `/connections/${conn.id}/test`)
      assert.equal(t.status, 200, JSON.stringify(t.json))
      assert.equal(t.json.ok, true)
      assert.equal(t.json.connection.lastCheck.ok, true)
      const models = await call('GET', `/connections/${conn.id}/models`)
      const ids = models.json.models.map((m: { id: string }) => m.id)
      assert.ok(ids.includes(f.model), `模型列表里应该有 ${f.model}：${ids}`)
      // 不能对话的模型（向量模型）被藏起来了
      assert.ok(!ids.some((id: string) => id.includes('embedding')), `向量模型应该被过滤：${ids}`)

      const p = await call('PATCH', `/connections/${conn.id}`, { defaultModel: f.model })
      assert.equal(p.json.connection.defaultModel, f.model)

      const c = await call('POST', '/chat', { connectionId: conn.id, system: '你是测试助手', messages: [{ role: 'user', content: '你好' }] })
      assert.equal(c.status, 200, JSON.stringify(c.json))
      assert.equal(c.json.text, '收到：你好')
      assert.equal(c.json.stopReason, 'end')
      assert.equal(c.json.usage.input, 5)

      // 假服务器收到的请求：Key 放在正确的头里，系统提示带上了，OpenAI / Gemini 不让厂商保存对话
      const sent = fake.received.filter((x) => x.key === k)
      assert.ok(sent.length >= 2)
      const chatReq = sent.at(-1)!.body!
      if (f.flavor === 'anthropic') assert.equal(chatReq.system, '你是测试助手')
      if (f.flavor === 'openai') assert.equal(chatReq.instructions, '你是测试助手')
      if (f.flavor === 'openai') assert.equal(chatReq.store, false)
      if (f.flavor === 'gemini') assert.equal(chatReq.system_instruction, '你是测试助手')
      if (f.flavor === 'gemini') assert.equal(chatReq.store, false)
      if (f.flavor === 'deepseek') assert.deepEqual((chatReq.messages as unknown[])[0], { role: 'system', content: '你是测试助手' })
    })
  }

  test('OpenAI 兼容接口：本机 Ollama 不需要 Key', async () => {
    const conn = await create('openai_compatible', fake.baseUrl.compat, undefined, { preset: 'ollama' })
    assert.equal(conn.hasKey, false)
    assert.equal(conn.provider, 'Ollama')
    const t = await call('POST', `/connections/${conn.id}/test`)
    assert.equal(t.status, 200, JSON.stringify(t.json))
    const c = await call('POST', '/chat', { connectionId: conn.id, model: 'llama-fake', messages: [{ role: 'user', content: '在吗' }] })
    assert.equal(c.json.text, '收到：在吗')
  })

  test('兼容接口的其他预置厂商必须填 Key', async () => {
    const r = await call('POST', '/connections', { kind: 'openai_compatible', preset: 'kimi', baseUrl: fake.baseUrl.compat })
    assert.equal(r.status, 400)
    assert.match(r.json.error, /API Key/)
  })

  test('多轮对话：历史按顺序带给厂商', async () => {
    const k = key('good', 'anthropic')
    const conn = await create('anthropic', fake.baseUrl.anthropic, k)
    const c = await call('POST', '/chat', {
      connectionId: conn.id,
      model: 'claude-fake-1',
      messages: [
        { role: 'user', content: '第一句' },
        { role: 'assistant', content: '收到：第一句' },
        { role: 'user', content: '第二句' },
      ],
    })
    assert.equal(c.json.text, '收到：第二句')
    assert.equal((fake.received.at(-1)!.body!.messages as unknown[]).length, 3)
  })
})

describe('错误翻译成中文', () => {
  const cases = [
    { prefix: 'bad', code: 'auth', http: 502, text: /Key 无效/ },
    { prefix: 'quota', code: 'quota', http: 502, text: /额度用完/ },
    { prefix: 'rate', code: 'rate_limit', http: 502, text: /限流/ },
    { prefix: 'down', code: 'overloaded', http: 502, text: /太忙/ },
  ]
  for (const f of FLAVORS) {
    for (const c of cases) {
      test(`${f.kind} · ${c.prefix} → ${c.code}`, async () => {
        const conn = await create(f.kind, fake.baseUrl[f.flavor], key(c.prefix, f.flavor))
        const t = await call('POST', `/connections/${conn.id}/test`)
        assert.equal(t.status, c.http, JSON.stringify(t.json))
        assert.equal(t.json.code, c.code, JSON.stringify(t.json))
        assert.match(t.json.error, c.text)
        assert.equal(t.json.connection.lastCheck.ok, false)
        assert.equal(t.json.connection.lastCheck.code, c.code)
        // 对话也一样
        const r = await call('POST', '/chat', { connectionId: conn.id, model: f.model, messages: [{ role: 'user', content: 'hi' }] })
        assert.equal(r.json.code, c.code, JSON.stringify(r.json))
      })
    }
  }

  test('OpenAI 把 Key 写进报错原文：返回前已脱敏', async () => {
    const k = key('bad', 'openai')
    const conn = await create('openai', fake.baseUrl.openai, k)
    const t = await call('POST', `/connections/${conn.id}/test`)
    assert.equal(t.json.code, 'auth')
    assert.ok(t.json.detail.includes('Incorrect API key provided'), t.json.detail)
    assert.ok(!t.json.detail.includes(k), '原文里的 Key 应该被去掉')
  })

  test('模型不存在 → not_found', async () => {
    const conn = await create('deepseek', fake.baseUrl.deepseek, key('good', 'deepseek'))
    const r = await call('POST', '/chat', { connectionId: conn.id, model: 'missing-model', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(r.status, 502)
    assert.equal(r.json.code, 'not_found')
    assert.match(r.json.error, /找不到这个模型/)
  })

  test('模型拒答 → refused', async () => {
    const conn = await create('anthropic', fake.baseUrl.anthropic, key('refuse', 'anthropic'))
    const r = await call('POST', '/chat', { connectionId: conn.id, model: 'claude-fake-1', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(r.json.code, 'refused')
  })

  for (const f of FLAVORS) {
    test(`${f.kind} · 超时 → timeout（到点主动取消）`, async () => {
      const conn = await create(f.kind, fake.baseUrl[f.flavor], key('slow', f.flavor))
      const started = Date.now()
      await assert.rejects(
        chat({ connectionId: conn.id, model: f.model, messages: [{ role: 'user', content: 'hi' }], timeoutMs: 800 }),
        (e: { code: string; message: string }) => e.code === 'timeout' && /等了 1 秒/.test(e.message),
      )
      assert.ok(Date.now() - started < 5000, '应该在截止时间附近就返回')
      await assert.rejects(testConnection(conn.id, 800), (e: { code: string }) => e.code === 'timeout')
    })
  }

  test('连不上 → network', async () => {
    // 1 号端口没人监听：连接被拒
    const conn = await create('deepseek', 'http://127.0.0.1:1', key('good', 'deepseek'))
    const t = await call('POST', `/connections/${conn.id}/test`)
    assert.equal(t.json.code, 'network', JSON.stringify(t.json))
    assert.match(t.json.error, /连不上 127\.0\.0\.1:1/)
  })

  test('域名解析失败 → network', async () => {
    const conn = await create('openai', 'https://no-such-host.invalid/v1', key('good', 'openai'))
    const t = await call('POST', `/connections/${conn.id}/test`)
    assert.equal(t.json.code, 'network', JSON.stringify(t.json))
    assert.match(t.json.error, /域名解析失败/)
  })
})

describe('连接管理', () => {
  test('停用后不能对话，启用后恢复', async () => {
    const conn = await create('gemini', fake.baseUrl.gemini, key('good', 'gemini'))
    await call('PATCH', `/connections/${conn.id}`, { enabled: false, defaultModel: 'gemini-fake' })
    const r = await call('POST', '/chat', { connectionId: conn.id, messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(r.status, 409)
    assert.match(r.json.error, /已停用/)
    await call('PATCH', `/connections/${conn.id}`, { enabled: true })
    const ok = await call('POST', '/chat', { connectionId: conn.id, messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(ok.status, 200)
  })

  test('不指定连接时用默认连接', async () => {
    const conn = await create('deepseek', fake.baseUrl.deepseek, key('good', 'deepseek'))
    await call('PATCH', `/connections/${conn.id}`, { isDefault: true, defaultModel: 'deepseek-fake' })
    const list = await call('GET', '/connections')
    assert.equal(list.json.connections.filter((c: { isDefault: boolean }) => c.isDefault).length, 1, '只能有一个默认连接')
    const r = await call('POST', '/chat', { messages: [{ role: 'user', content: '默认的' }] })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.connection.id, conn.id)
  })

  test('没选模型时提示先选模型', async () => {
    const conn = await create('deepseek', fake.baseUrl.deepseek, key('good', 'deepseek'))
    const r = await call('POST', '/chat', { connectionId: conn.id, messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(r.status, 400)
    assert.match(r.json.error, /还没选模型/)
  })

  test('换接口地址必须同时重填 Key（防止 Key 被发到新地址）', async () => {
    const conn = await create('openai', fake.baseUrl.openai, key('good', 'openai'))
    const r = await call('PATCH', `/connections/${conn.id}`, { baseUrl: 'https://evil.example.com/v1' })
    assert.equal(r.status, 400)
    assert.match(r.json.error, /重新填写 API Key/)
    const unchanged = await call('GET', '/connections')
    assert.equal(unchanged.json.connections.find((c: { id: string }) => c.id === conn.id).baseUrl, fake.baseUrl.openai)
    const k2 = key('good', 'openai')
    const ok = await call('PATCH', `/connections/${conn.id}`, { baseUrl: `${fake.baseUrl.openai}/`, apiKey: k2 })
    // 末尾的 / 会被去掉，等于没换地址；Key 换成了新的
    assert.equal(ok.status, 200)
    assert.equal(ok.json.connection.baseUrl, fake.baseUrl.openai)
  })

  test('参数检查', async () => {
    const bad = [
      [{ kind: 'nope', apiKey: 'x' }, /不支持/],
      [{ kind: 'openai', baseUrl: 'ftp://x', apiKey: 'x' }, /https/],
      [{ kind: 'openai', baseUrl: 'https://u:p@x.com', apiKey: 'x' }, /用户名/],
      [{ kind: 'openai', apiKey: 'sk-abc def' }, /空格/],
      [{ kind: 'openai_compatible', preset: 'custom', apiKey: 'x' }, /接口地址/],
    ] as const
    for (const [body, msg] of bad) {
      const r = await call('POST', '/connections', body)
      assert.equal(r.status, 400, JSON.stringify(body))
      assert.match(r.json.error, msg)
    }
    const r = await call('POST', '/chat', { messages: [{ role: 'assistant', content: 'x' }] })
    assert.equal(r.status, 400)
    const r404 = await call('POST', '/connections/00000000-0000-0000-0000-000000000000/test')
    assert.equal(r404.status, 404)
  })

  test('删除默认连接后，另一个连接接班', async () => {
    const list = await call('GET', '/connections')
    const def = list.json.connections.find((c: { isDefault: boolean }) => c.isDefault)
    const d = await call('DELETE', `/connections/${def.id}`)
    assert.equal(d.status, 204)
    const after = await call('GET', '/connections')
    assert.equal(after.json.connections.filter((c: { isDefault: boolean }) => c.isDefault).length, 1)
  })
})

describe('Key 的保护', () => {
  test('请求体 JSON 写坏时，不把请求体（含 Key）打进日志', async () => {
    const k = key('good', 'leak')
    const r = await call('POST', '/connections', undefined, `{"kind":"openai","apiKey":"${k}"`)
    assert.equal(r.status, 400)
    assert.equal(r.json.code, 'bad_input')
  })

  test('数据库里只有密文', async () => {
    const { rows } = await pool.query<{ key_cipher: string | null }>('select key_cipher from ai_connections')
    assert.ok(rows.length > 10)
    const all = JSON.stringify(rows)
    for (const k of KEYS) assert.ok(!all.includes(k), '数据库里出现了明文 Key')
    assert.ok(rows.filter((r) => r.key_cipher).every((r) => r.key_cipher!.startsWith('v1.')))
  })

  test('换了主密钥：标记为解不开，测试时提示重新填写', async () => {
    const conn = await create('deepseek', fake.baseUrl.deepseek, key('good', 'deepseek'))
    const old = process.env.AI_MASTER_KEY
    process.env.AI_MASTER_KEY = 'another-master-key-9876543210-zyxwvutsrqponm'
    try {
      const list = await call('GET', '/connections')
      assert.equal(list.json.connections.find((c: { id: string }) => c.id === conn.id).keyUnreadable, true)
      const t = await call('POST', `/connections/${conn.id}/test`)
      assert.equal(t.status, 409)
      assert.equal(t.json.code, 'master_key')
      // 重新填 Key 后恢复
      const fixed = await call('PATCH', `/connections/${conn.id}`, { apiKey: key('good', 'deepseek') })
      assert.equal(fixed.json.connection.keyUnreadable, false)
      const ok = await call('POST', `/connections/${conn.id}/test`)
      assert.equal(ok.status, 200)
    } finally {
      process.env.AI_MASTER_KEY = old
    }
  })

  test('没有主密钥时不能保存 Key', async () => {
    const old = process.env.AI_MASTER_KEY
    delete process.env.AI_MASTER_KEY
    try {
      const r = await call('POST', '/connections', { kind: 'openai', apiKey: key('good', 'openai') })
      assert.equal(r.status, 409)
      assert.equal(r.json.code, 'master_key')
      const p = await call('GET', '/providers')
      assert.equal(p.json.masterKey.ok, false)
    } finally {
      process.env.AI_MASTER_KEY = old
    }
  })

  test('所有接口响应、所有日志里都没有任何 Key', () => {
    assert.ok(KEYS.size > 20)
    assert.ok(responses.length > 50)
    const resp = responses.join('\n')
    const log = logs.join('\n')
    for (const k of KEYS) {
      assert.ok(!resp.includes(k), `接口响应里出现了 Key：${k.slice(0, 10)}…`)
      assert.ok(!log.includes(k), `日志里出现了 Key：${k.slice(0, 10)}…`)
    }
    // 日志确实记了东西（不是因为什么都没记才“干净”）
    assert.ok(logs.some((l) => l.includes('[ai] test')))
  })
})
