import type { Express, RequestHandler } from 'express'
import { masterKeyProblem } from './crypto.ts'
import { prepareAiSchema } from './repo.ts'
import { aiErrorHandler, aiRouter } from './routes.ts'

/*
 * AI 模型连接模块的入口。说明见同目录的 README.md。
 *
 *   await prepareAi()   启动时建表（在数据库准备好之后）
 *   mountAi(app, ...守卫) 挂上 /api/ai 接口（在 /api 的 404 处理之前）。
 *                        守卫是普通的 Express 中间件（例如“要登录”），按顺序先跑；模块本身不认识账号
 *
 * 服务器里别的功能要用模型：import { chat } from './ai/index.ts'
 */

export async function prepareAi() {
  await prepareAiSchema()
  const problem = masterKeyProblem()
  if (problem) console.warn(`[ai] ${problem}。AI 模型设置页可以打开，但保存 Key 前要先设置它（见 .env.example）`)
}

export function mountAi(app: Express, ...guards: RequestHandler[]) {
  app.use('/api/ai', ...guards, aiRouter)
  app.use('/api/ai', aiErrorHandler)
}

export { chat, testConnection, type ChatInput, type ChatOutput } from './service.ts'
export { AiError, type AiErrorCode } from './errors.ts'
/** 默认连接（只读）：别的功能要知道“现在会发到哪里”时用，例如陪跑的发送许可（server/coachAi.ts） */
export { getDefaultConnection, type ConnectionRow } from './repo.ts'
