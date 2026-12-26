/*
 * 整合 P5：陪跑里的 AI 建议和每个账号的发送许可（server/coachAi.ts）。
 *
 *   npm run test:ai
 *
 * 用模拟的模型服务（server/ai/dev/fakeProviders.ts），不连真实厂商、不用真 Key；测试库和 ai.test.ts 共用
 * （默认 nextstep_aitest，可以用 AI_TEST_DATABASE_URL 换，名字里必须带 test）。全部是虚构数据。
 *
 * 编号：F05 连接共用、许可按人；F06 真实模型给一步、超时和故障；F07 三小步；F08 针对卡点；
 *       F09 按档案和模型服务授权（EDGE：换账号、换连接、改地址、撤回后重新确认前请求数为零，字段白名单；
 *       BACKOUT：撤回后不会自己恢复）。
 */
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, test } from 'node:test'

process.env.DATABASE_URL = process.env.AI_TEST_DATABASE_URL ?? 'postgres://postgres:nextstep-dev@localhost:5440/nextstep_aitest'
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('测试只能连名字里带 test 的数据库')
process.env.AI_MASTER_KEY = 'test-master-key-0123456789-abcdefghijklmnop'
process.env.COACH_AI_TIMEOUT_MS = '1500'

const logs: string[] = []
for (const level of ['log', 'warn', 'error', 'info'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    if (process.env.AI_TEST_VERBOSE) orig(...args)
  }
}

const express = (await import('express')).default
const { pool } = await import('./db.ts')
const { prepareDatabase } = await import('./migrate.ts')
const { mountAi, prepareAi } = await import('./ai/index.ts')
const { startFakeProviders } = await import('./ai/dev/fakeProviders.ts')
const { coachAiRouter, parseSuggestion, FIELDS, CONSENT_VERSION } = await import('./coachAi.ts')
const { requireUser } = await import('./auth.ts')
const { createSession } = await import('./accounts.ts')

let fake: Awaited<ReturnType<typeof startFakeProviders>>
let api: string
let server: ReturnType<ReturnType<typeof express>['listen']>
const cookie: Record<'alice' | 'bob' | 'guest', string> = { alice: '', bob: '', guest: '' }

async function call(method: string, path: string, who: keyof typeof cookie | null, body?: unknown) {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who ? { cookie: cookie[who] } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  return { status: r.status, json: text ? JSON.parse(text) : null }
}
/** 模拟服务收到的对话请求数（列模型不算） */
const chats = () => fake.received.filter((r) => r.method === 'POST').length

const TITLE = '回复导师的邮件'

before(async () => {
  await prepareDatabase()
  await prepareAi()
  await pool.query('delete from coach_ai_consent')
  await pool.query('delete from ai_connections')
  fake = await startFakeProviders()
  const tag = Math.random().toString(36).slice(2, 8)
  const ins = async (name: string) => Number((await pool.query<{ id: string }>('insert into users (username) values ($1) returning id', [`${name}-${tag}`])).rows[0].id)
  cookie.alice = `ns_session=${await createSession(await ins('p5-alice'))}`
  cookie.bob = `ns_session=${await createSession(await ins('p5-bob'))}`
  const guest = Number((await pool.query<{ id: string }>('select id from users where is_demo')).rows[0].id)
  cookie.guest = `ns_session=${await createSession(guest, true)}`
  const app = express()
  app.use(express.json())
  const noDemo: import('express').RequestHandler = (req, res, next) => (req.user?.isDemo ? void res.status(403).json({ code: 'permission' }) : next())
  mountAi(app, requireUser, noDemo)
  app.use('/api/coach-ai', requireUser, noDemo, coachAiRouter)
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
})

after(async () => {
  server?.close()
  await fake?.close()
  await pool.end()
})

/** 建一个模拟的兼容接口连接并设成默认、选好模型 */
async function connect(name: string, opts: { key?: string; model?: string; base?: string } = {}) {
  const r = await call('POST', '/ai/connections', 'alice', { kind: 'openai_compatible', preset: 'custom', name, baseUrl: opts.base ?? fake.baseUrl.compat, apiKey: opts.key ?? 'good-coach-sk-0000WXYZ' })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const id = r.json.connection.id as string
  const p = await call('PATCH', `/ai/connections/${id}`, 'alice', { defaultModel: opts.model ?? 'coach-fake', isDefault: true })
  assert.equal(p.status, 200, JSON.stringify(p.json))
  return id
}
const status = async (who: keyof typeof cookie) => (await call('GET', '/coach-ai/status', who)).json
const grant = async (who: keyof typeof cookie) => {
  const s = await status(who)
  return call('PUT', '/coach-ai/consent', who, { conn: s.conn.id, dest: s.conn.dest, fields: s.fields, version: s.version })
}
const ask = async (who: keyof typeof cookie, body: Record<string, unknown> = {}, s?: { conn: { id: string; dest: string } }) => {
  const st = s ?? (await status(who))
  return call('POST', '/coach-ai/suggest', who, { kind: 'step', title: TITLE, conn: st.conn.id, dest: st.conn.dest, ...body })
}

beforeEach(async () => {
  await pool.query('delete from coach_ai_consent')
})

describe('F05 多模型连接管理', () => {
  test('V1 原行为：连接全站共用，普通账号都能看到同一份连接列表；演示账号不能用', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    const a = await call('GET', '/ai/connections', 'alice')
    const b = await call('GET', '/ai/connections', 'bob')
    assert.deepEqual(a.json.connections.map((c: { id: string }) => c.id), b.json.connections.map((c: { id: string }) => c.id))
    assert.equal((await call('GET', '/ai/connections', 'guest')).status, 403)
    assert.equal((await call('GET', '/coach-ai/status', 'guest')).status, 403)
  })

  test('合并后：复用同一个连接，但发送许可按人：甲允许了，乙仍要自己确认（乙不带“这次发送”的请求被拒，模拟服务没收到）', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    assert.equal((await grant('alice')).status, 200)
    assert.ok((await status('alice')).consent)
    assert.equal((await status('bob')).consent, null)
    const before = chats()
    const r = await ask('bob')
    assert.equal(r.status, 403)
    assert.equal(r.json.code, 'consent_required')
    assert.equal(chats(), before)
  })
})

describe('F06 真实模型给一步', () => {
  test('V2 原行为：本人确认这一次（once）后发送当前标题，拿回一个动作，标明来自哪个服务', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    const r = await ask('alice', { once: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.step, '先打开要用的文件，写下第一句。')
    assert.equal(r.json.by.name, '模拟服务甲')
  })

  test('合并后：没有可用的模型时回“不可用”，超时回 timeout，故障回各自的错误码；都不会让前端丢掉内置建议', async () => {
    await pool.query('delete from ai_connections')
    const none = await call('GET', '/coach-ai/status', 'alice')
    assert.equal(none.json.ready, false)
    assert.equal(none.json.why, 'no_connection')
    await connect('会超时的服务', { key: 'slow-coach-sk-0000WXYZ' })
    const t0 = Date.now()
    const slow = await ask('alice', { once: true })
    assert.equal(slow.status, 502)
    assert.equal(slow.json.code, 'timeout')
    assert.ok(Date.now() - t0 < 6000, '按陪跑自己的截止时间放弃，不等 60 秒')
    await pool.query('delete from ai_connections')
    await connect('过载的服务', { key: 'down-coach-sk-0000WXYZ' })
    const down = await ask('alice', { once: true })
    assert.equal(down.status, 502)
    assert.equal(down.json.code, 'overloaded')
    await pool.query('delete from ai_connections')
    await connect('乱回的服务', { model: 'coach-bad' })
    const bad = await ask('alice', { once: true })
    assert.equal(bad.status, 502)
    assert.equal(bad.json.code, 'bad_output')
  })
})

describe('F07 AI 生成一步或三步', () => {
  test('EXT：要三小步时正好回三步；不是三步的输出不收', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    const r = await ask('alice', { kind: 'steps', once: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual(r.json.steps, ['打开要用的文件', '写下第一句', '存一下'])
    assert.equal(parseSuggestion('steps', '1. 甲\n2. 乙'), null)
    assert.deepEqual(parseSuggestion('steps', '1. 打开文件\n2. 写一句\n3. 保存'), { steps: ['打开文件', '写一句', '保存'] })
    assert.deepEqual(parseSuggestion('step', '“先写一句称呼”'), { step: '先写一句称呼' })
    assert.equal(parseSuggestion('step', '第一行\n第二行'), null)
  })
})

describe('F08 AI 针对卡点换办法', () => {
  test('EXT：带上卡住的原因和已给的建议；原因不在七种里就拒收', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    const n = fake.received.length
    const r = await ask('alice', { kind: 'stuck', reason: 'afraid', current: '只写一版给自己看的草稿', once: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    const sent = JSON.stringify(fake.received.slice(n).at(-1)!.body)
    assert.match(sent, /怕做不好/)
    assert.match(sent, /只写一版给自己看的草稿/)
    assert.equal((await ask('alice', { kind: 'stuck', reason: 'lazy', once: true })).status, 400)
    assert.equal((await ask('alice', { kind: 'stuck', once: true })).status, 400)
  })
})

describe('F09 按档案和模型服务授权（重点）', () => {
  test('EXT：默认每次问；选“以后都直接发送”后不带 once 也能发；改回每次询问后又要确认', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    assert.equal((await ask('alice')).status, 403)
    assert.equal((await grant('alice')).status, 200)
    assert.equal((await ask('alice')).status, 200)
    assert.equal((await call('DELETE', '/coach-ai/consent', 'alice')).status, 204)
    assert.equal((await ask('alice')).status, 403)
  })

  test('EDGE：先允许甲，再换账号、换默认连接、改服务地址、撤回：每一步在重新确认前，模拟服务收到的对话请求都是零', async () => {
    await pool.query('delete from ai_connections')
    const c1 = await connect('模拟服务甲')
    assert.equal((await grant('alice')).status, 200)
    assert.equal((await ask('alice')).status, 200)
    let n = chats()

    // 换账号：乙没有许可
    assert.equal((await ask('bob')).status, 403)
    assert.equal(chats(), n)

    // 换默认连接：甲原来的许可对不上新连接
    const old = await status('alice')
    const c2 = await connect('模拟服务乙')
    assert.notEqual(c2, c1)
    const s2 = await status('alice')
    assert.equal(s2.consent, null)
    assert.equal(s2.stale, true)
    // 拿着旧连接的信息发：409，要重新确认；拿着新连接、不带 once：403
    assert.equal((await ask('alice', {}, old)).json.code, 'consent_stale')
    assert.equal((await ask('alice', {}, s2)).status, 403)
    assert.equal(chats(), n)
    assert.equal((await grant('alice')).status, 200)
    assert.equal((await ask('alice')).status, 200)
    n = chats()

    // 改服务地址（换地址要重填 Key）：许可绑定的是旧地址
    const before = await status('alice')
    const moved = fake.baseUrl.compat.replace('127.0.0.1', 'localhost')
    const p = await call('PATCH', `/ai/connections/${c2}`, 'alice', { baseUrl: moved, apiKey: 'good-coach-sk-1111WXYZ' })
    assert.equal(p.status, 200, JSON.stringify(p.json))
    const after = await status('alice')
    assert.notEqual(after.conn.dest, before.conn.dest)
    assert.equal(after.consent, null)
    assert.equal((await ask('alice', {}, before)).json.code, 'consent_stale')
    assert.equal((await ask('alice', {}, after)).status, 403)
    assert.equal(chats(), n)

    // 拿着过期的连接信息来申请许可也不行：必须是本人看到的现在这个
    assert.equal((await call('PUT', '/coach-ai/consent', 'alice', { conn: before.conn.id, dest: before.conn.dest, fields: FIELDS, version: CONSENT_VERSION })).json.code, 'consent_stale')
    assert.equal((await call('PUT', '/coach-ai/consent', 'alice', { conn: after.conn.id, dest: after.conn.dest, fields: [...FIELDS, 'text'], version: CONSENT_VERSION })).json.code, 'consent_stale')

    // 重新确认之后才发
    assert.equal((await grant('alice')).status, 200)
    assert.equal((await ask('alice')).status, 200)
    n = chats()

    // 撤回
    assert.equal((await call('DELETE', '/coach-ai/consent', 'alice')).status, 204)
    assert.equal((await ask('alice')).status, 403)
    assert.equal(chats(), n)
  })

  test('EDGE：字段白名单：带随手写、自拟的第一步、留话、草稿、令牌的请求整个拒收，模拟服务一条都没收到；发出去的只有标题、原因、已给的建议', async () => {
    await pool.query('delete from ai_connections')
    await connect('模拟服务甲')
    await grant('alice')
    const n = chats()
    for (const extra of [{ text: '随手写的正文' }, { myStep: '我先打开邮箱' }, { note: '给下次的留话' }, { draft: '草稿' }, { token: 'x' }, { experiment: 'pair-1' }]) {
      const r = await ask('alice', extra)
      assert.equal(r.status, 400, JSON.stringify(extra))
    }
    assert.equal(chats(), n)
    const m = fake.received.length
    assert.equal((await ask('alice', { current: '打开一封空白草稿，先写称呼' })).status, 200)
    const body = fake.received.slice(m).at(-1)!.body as { messages: { role: string; content: string }[] }
    const user = JSON.parse(body.messages.filter((x) => x.role === 'user').at(-1)!.content)
    assert.deepEqual(Object.keys(user).sort(), ['current', 'title'])
  })

  test('BACKOUT：撤回之后，重新打开模型连接、再测试连接，许可都不会自己回来', async () => {
    await pool.query('delete from ai_connections')
    const c = await connect('模拟服务甲')
    await grant('alice')
    await call('DELETE', '/coach-ai/consent', 'alice')
    await call('PATCH', `/ai/connections/${c}`, 'alice', { enabled: false })
    assert.equal((await status('alice')).ready, false)
    await call('PATCH', `/ai/connections/${c}`, 'alice', { enabled: true })
    await call('POST', `/ai/connections/${c}/test`, 'alice')
    const s = await status('alice')
    assert.equal(s.ready, true)
    assert.equal(s.consent, null)
    assert.equal((await ask('alice')).status, 403)
  })

  test('连接停用时不发：回 not_ready，前端用内置建议', async () => {
    await pool.query('delete from ai_connections')
    const c = await connect('模拟服务甲')
    await call('PATCH', `/ai/connections/${c}`, 'alice', { enabled: false })
    const n = chats()
    const s = await status('alice')
    assert.equal(s.why, 'disabled')
    const r = await call('POST', '/coach-ai/suggest', 'alice', { kind: 'step', title: TITLE, conn: c, dest: s.conn.dest, once: true })
    assert.equal(r.json.code, 'not_ready')
    assert.equal(chats(), n)
  })

  test('日志里没有标题和建议原文', () => {
    const all = logs.join('\n')
    assert.equal(all.includes(TITLE), false)
    assert.equal(all.includes('先打开要用的文件'), false)
  })
})
