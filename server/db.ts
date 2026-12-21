import { readFile } from 'node:fs/promises'
import pg from 'pg'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('[db] 没有设置 DATABASE_URL。把 .env.example 复制成 .env，填上 PostgreSQL 的连接串再启动。')
  process.exit(1)
}

// date 列（tasks.due）原样返回 'yyyy-mm-dd' 字符串，不转成 JS Date，避免时区把日期挪一天
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

export const pool = new pg.Pool({ connectionString: url, max: 5 })

// 数据库重启或断网时，池子里闲着的连接会收到错误，pg 把它作为 'error' 事件抛到 pool 上。
// 没人监听的 'error' 事件会让整个 Node 进程崩掉；监听之后，pg 会丢掉这条坏连接，下次查询时重新连。
pool.on('error', (err) => {
  console.warn(`[db] 一条空闲连接断开了（${err.message}），下次查询会重新连接`)
})

/** 连接串里的库名，日志里用（不打印密码） */
const target = (() => {
  const u = new URL(url)
  return `${u.hostname}:${u.port || 5432}${u.pathname}`
})()

/** 启动时调用：库不存在就建库，然后建表 */
export async function prepareDatabase() {
  try {
    await pool.query('select 1')
  } catch (e) {
    if (codeOf(e) !== '3D000') throw explain(e)
    await createDatabase()
  }
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await pool.query(schema)
  console.log(`[db] 已连接 ${target}，表已就绪`)
}

/** 3D000 = 库不存在：连到同一台服务器的 postgres 库，替你建一个 */
async function createDatabase() {
  const u = new URL(url!)
  const name = decodeURIComponent(u.pathname.slice(1))
  u.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: u.toString() })
  await admin.connect().catch((e) => {
    throw explain(e)
  })
  try {
    await admin.query(`create database ${admin.escapeIdentifier(name)}`)
    console.log(`[db] 数据库 ${name} 不存在，已新建`)
  } finally {
    await admin.end()
  }
}

function codeOf(e: unknown) {
  return (e as { code?: string })?.code
}

/** 把最常见的几种连接错误翻译成能照着做的话 */
function explain(e: unknown) {
  const code = codeOf(e)
  const hint =
    code === 'ECONNREFUSED'
      ? `连不上 ${target}：PostgreSQL 服务没有启动，或者端口不对`
      : code === '28P01'
        ? '用户名或密码不对：检查 .env 里 DATABASE_URL 的密码'
        : code === '28000'
          ? '这个用户不允许登录：检查 DATABASE_URL 里的用户名'
          : code === '42501'
            ? '这个用户没有建库权限：请先手动建库（createdb），或者换一个有权限的用户'
            : undefined
  return hint ? new Error(`[db] ${hint}（${code}）`, { cause: e }) : e
}
