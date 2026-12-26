import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express'
import { activityRouter } from './activity.ts'
import { coachRouter } from './coach.ts'
import { coachAiRouter } from './coachAi.ts'
import { mountAi, prepareAi } from './ai/index.ts'
import { auth, requireUser } from './auth.ts'
import { pool } from './db.ts'
import { prepareDatabase } from './migrate.ts'
import { checkState, readState, writeState } from './stateRepo.ts'

const PORT = Number(process.env.PORT ?? 8787)

const app = express()
// 线上前面是 Caddy（经 Docker 端口转发过来，来源是本机或 Docker 内网地址）：
// 信任它带来的 X-Forwarded-Proto / X-Forwarded-For，这样 req.secure、req.ip 才是浏览器那一端的
app.set('trust proxy', 'loopback, linklocal, uniquelocal')
app.use(express.json({ limit: '5mb' }))

/** 健康检查：服务在、数据库也连得上 */
app.get('/api/health', async (_req, res) => {
  await pool.query('select 1')
  res.json({ ok: true })
})

/** 登录、注册、演示账号、退出（server/auth.ts） */
app.use('/api/auth', auth)

/** 读当前账号的整份状态。还没存过数据时返回 204，前端会给它一份初始数据（新账号是空白，演示账号是演示数据） */
app.get('/api/state', requireUser, async (req, res) => {
  const snap = await readState(req.user!.id)
  if (!snap) {
    res.status(204).end()
    return
  }
  res.json(snap)
})

/**
 * 存当前账号的整份状态。body: { baseRevision: number | null, state: AppState }
 * 200 { revision }：存好了，返回新版本号
 * 409 { state, revision }：数据库里已经是更新的版本，没有覆盖，返回最新的那份
 */
app.put('/api/state', requireUser, async (req, res) => {
  const { baseRevision, state } = req.body ?? {}
  const problem = checkState(state) ?? (baseRevision === null || Number.isInteger(baseRevision) ? null : 'baseRevision 必须是整数或 null')
  if (problem) {
    res.status(400).json({ error: problem })
    return
  }
  const result = await writeState(req.user!.id, state, baseRevision)
  if (!result.ok) {
    res.status(409).json(result.current)
    return
  }
  res.json({ revision: result.revision })
})

/** 行为记录（统计用）：只增不减，和整份状态分开存（server/activity.ts） */
app.use('/api/activity', requireUser, activityRouter)

/** 陪跑事件：默认只在浏览器里，本人打开同步后才存到账号（server/coach.ts） */
app.use('/api/coach', requireUser, coachRouter)

/**
 * AI 模型连接：API Key 管理和统一的对话入口（server/ai/）。连接全站共用。
 * 要登录；演示账号免密就能进，不让它用和管理（不然谁都能删 Key、花额度）
 */
const noDemo: RequestHandler = (req, res, next) => {
  if (req.user?.isDemo) {
    res.status(403).json({ error: '演示账号不能使用 AI 模型连接，请用自己的账号登录', code: 'permission' })
    return
  }
  next()
}
mountAi(app, requireUser, noDemo)

/** 陪跑里的 AI 建议和每个账号的发送许可（server/coachAi.ts，整合 P5）。同样要登录、演示账号不能用 */
app.use('/api/coach-ai', requireUser, noDemo, coachAiRouter)

app.use('/api', (_req, res) => {
  res.status(404).json({ error: '没有这个接口' })
})

// npm run build 之后，同一个服务也提供前端页面（npm start 一个命令就能用）
const dist = path.resolve(import.meta.dirname, '../dist')
if (existsSync(dist)) {
  app.use(express.static(dist))
  app.get('/{*path}', (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}

// Express 5 会把 async 路由里抛出的错误交到这里
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[api]', err)
  res.status(500).json({ error: err.message })
})

try {
  await prepareDatabase()
  await prepareAi()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  console.error('[api] 数据库没准备好，API 没有启动。页面照常能用，数据会先存在浏览器里。')
  process.exit(1)
}

app.listen(PORT, () => {
  console.log(`[api] http://localhost:${PORT}`)
})
