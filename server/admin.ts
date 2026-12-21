import { createInterface } from 'node:readline'
import { hashPassword, newInviteCode, normalizeInvite, passwordProblem, sha256, usernameProblem } from './accounts.ts'
import { pool } from './db.ts'
import { prepareDatabase } from './migrate.ts'

/*
 * 管理账号的命令行。在服务器上：
 *   docker exec -it nextstep_app node server/admin.ts <命令>
 * 本机开发（读 .env 里的 DATABASE_URL）：
 *   npm run admin -- <命令>
 */

const HELP = `用法：node server/admin.ts <命令>

  invite [备注] [--days 天数]     生成一个邀请码（只显示这一次）。默认 14 天内有效，--days 0 表示不过期
  invites                         列出邀请码（看不到码本身，只看备注和用没用过）
  users                           列出账号
  set-password <用户名>           设置或重置密码（交互输入，不显示在屏幕上）
  rename <用户名> <新用户名>      改用户名
`

/** 读密码：在终端里不回显；从管道读（echo ... | node admin.ts set-password x）时读第一行 */
async function readPassword(prompt: string): Promise<string> {
  const input = process.stdin
  if (!input.isTTY) {
    const rl = createInterface({ input })
    for await (const line of rl) {
      rl.close()
      return line
    }
    return ''
  }
  process.stdout.write(prompt)
  input.setRawMode(true)
  input.resume()
  input.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let pw = ''
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          input.setRawMode(false)
          input.pause()
          input.off('data', onData)
          process.stdout.write('\n')
          resolve(pw)
          return
        }
        if (c === '\u0003') {
          input.setRawMode(false)
          reject(new Error('已取消'))
          return
        }
        if (c === '\u007f' || c === '\b') pw = pw.slice(0, -1)
        else pw += c
      }
    }
    input.on('data', onData)
  })
}

async function invite(args: string[]) {
  let days = 14
  const note: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days') days = Number(args[++i])
    else note.push(args[i])
  }
  if (!Number.isFinite(days) || days < 0) throw new Error('--days 要写一个不小于 0 的数字')
  const code = newInviteCode()
  await pool.query(
    `insert into invites (code_hash, note, expires_at)
     values ($1, $2, case when $3::int > 0 then now() + make_interval(days => $3::int) end)`,
    [sha256(normalizeInvite(code)), note.join(' ') || null, days],
  )
  console.log(`邀请码：${code}`)
  console.log(days > 0 ? `${days} 天内有效，只能用一次。这个码只显示这一次。` : '不过期，只能用一次。这个码只显示这一次。')
}

async function invites() {
  const { rows } = await pool.query(
    `select i.note, i.created_at, i.expires_at, i.used_at, u.username
       from invites i left join users u on u.id = i.used_by
      order by i.created_at`,
  )
  if (!rows.length) return console.log('还没有邀请码')
  for (const r of rows) {
    const state = r.used_at
      ? `已被 ${r.username ?? '（已删除的账号）'} 使用 ${fmt(r.used_at)}`
      : r.expires_at && r.expires_at < new Date()
        ? '已过期'
        : r.expires_at
          ? `未使用，${fmt(r.expires_at)} 前有效`
          : '未使用，不过期'
    console.log(`${fmt(r.created_at)}  ${r.note ?? '（无备注）'}  ${state}`)
  }
}

async function users() {
  const { rows } = await pool.query(
    `select u.id, u.username, u.is_demo, u.password_hash is not null as has_pw, u.created_at, u.last_login_at, s.revision
       from users u left join app_state s on s.user_id = u.id
      order by u.id`,
  )
  for (const r of rows) {
    const tags = [r.is_demo ? '演示账号' : r.has_pw ? '' : '还没设密码'].filter(Boolean)
    console.log(
      `#${r.id}  ${r.username}${tags.length ? `（${tags.join('，')}）` : ''}  建于 ${fmt(r.created_at)}` +
        `  最近登录 ${r.last_login_at ? fmt(r.last_login_at) : '从未'}  数据已存 ${r.revision ?? 0} 次`,
    )
  }
}

async function setPassword(args: string[]) {
  const name = args[0]
  if (!name) throw new Error('要写用户名：set-password <用户名>')
  const { rows } = await pool.query('select id, username, is_demo from users where lower(username) = lower($1)', [name])
  const u = rows[0]
  if (!u) throw new Error(`没有账号 ${name}`)
  if (u.is_demo) throw new Error('演示账号的密码固定是 guest（公开的），不能改')
  const pw = await readPassword(`给 ${u.username} 设新密码：`)
  const problem = passwordProblem(pw)
  if (problem) throw new Error(problem)
  if (process.stdin.isTTY && (await readPassword('再输一遍：')) !== pw) throw new Error('两次输入的不一样，没有修改')
  await pool.query('update users set password_hash = $1 where id = $2', [await hashPassword(pw), u.id])
  // 改了密码，之前在别处的登录全部失效
  const out = await pool.query('delete from sessions where user_id = $1', [u.id])
  console.log(`已设置 ${u.username} 的密码${out.rowCount ? `，并退出了之前的 ${out.rowCount} 处登录` : ''}`)
}

async function rename(args: string[]) {
  const [from, to] = args
  if (!from || !to) throw new Error('要写两个用户名：rename <用户名> <新用户名>')
  const problem = usernameProblem(to)
  if (problem) throw new Error(problem)
  try {
    const r = await pool.query('update users set username = $1 where lower(username) = lower($2) and not is_demo', [to.trim(), from])
    if (!r.rowCount) throw new Error(`没有账号 ${from}（演示账号不能改名）`)
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new Error(`用户名 ${to} 已经有人用了`)
    throw e
  }
  console.log(`已把 ${from} 改名为 ${to.trim()}`)
}

const fmt = (d: Date) => d.toLocaleString('zh-CN', { hour12: false })

const [cmd, ...args] = process.argv.slice(2)
const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  invite,
  invites,
  users,
  'set-password': setPassword,
  rename,
}

if (!cmd || !COMMANDS[cmd]) {
  console.log(HELP)
  process.exit(cmd ? 1 : 0)
}

// 建表和迁移和服务启动时一样（都是幂等的），保证在新库上也能直接用
try {
  await prepareDatabase()
  await COMMANDS[cmd](args)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await pool.end()
}
