/*
 * 生成版本验收报告（P7，133 项重新验收）：在干净的候选提交上跑全部测试和浏览器检查，
 * 按 cases.json 把 201 条用例对到具体的测试，写出 check-coverage.mjs --release 要的报告，再用它核对一遍。
 *
 *   FIELDS_TEST_DATABASE_URL=… BASELINE_TEST_DATABASE_URL=… COACH_TEST_DATABASE_URL=… AI_TEST_DATABASE_URL=… \
 *   node docs/integration/p7/release.mjs --v2 <V2 的 OrganizeL-V2-Features.md> --browser-url http://localhost:8787 [--out .private/release]
 *
 * - 四个测试库的名字都必须带 test（测试会清空它们）。浏览器检查要一个已经起好的服务（npm run build && npm start）。
 * - 报告写到 --out（默认 .private/release/，被 git 忽略）：report.json 和 results/<组>.json，revision 是当前 HEAD。
 *   报告不提交进仓库：提交就换了 HEAD。复核时在同一个提交上重新生成。
 * - 一条用例可以对应几条测试（原行为、合并后的条件各一条），全部通过才算通过。observed 是浏览器检查实际看到的值，
 *   或者单元测试的“通过 + 用时”。脚本只证明对应关系和这次运行的结果，测试本身写得对不对要人看。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { audit, inputs, verify } from '../check-coverage.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const { values: args } = parseArgs({ options: { v2: { type: 'string' }, 'browser-url': { type: 'string' }, out: { type: 'string', default: join(root, '.private/release') }, 'allow-dirty': { type: 'boolean' } } })
const fail = (msg) => {
  console.error(msg)
  process.exit(1)
}
if (!args.v2) fail('需要 --v2：V2 仓库里的 docs/integration/OrganizeL-V2-Features.md')
if (!args['browser-url']) fail('需要 --browser-url：一个已经起好的服务（页面层面的检查要用）')
for (const k of ['FIELDS_TEST_DATABASE_URL', 'BASELINE_TEST_DATABASE_URL', 'COACH_TEST_DATABASE_URL', 'AI_TEST_DATABASE_URL']) {
  if (!/test/.test(new URL(process.env[k] ?? 'x://none/none').pathname)) fail(`${k} 没设置，或者库名里没有 test`)
}

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim()
const head = git('rev-parse', 'HEAD')
if (git('status', '--porcelain') && !args['allow-dirty']) fail('工作区不干净：报告要在干净的候选提交上生成')

const reporter = './docs/integration/p7/reporter.mjs'
mkdirSync(args.out, { recursive: true })
function run(label, cmd, cmdArgs) {
  process.stdout.write(`运行 ${label} … `)
  const r = spawnSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: false, env: process.env })
  // 原始结果（含失败原因）和标准错误留在报告目录里，失败时好查
  writeFileSync(join(args.out, `raw-${label}.jsonl`), r.stdout)
  writeFileSync(join(args.out, `raw-${label}.stderr.txt`), r.stderr ?? '')
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
  const failed = lines.filter((l) => l.status === 'failed').length
  console.log(`${lines.length} 条，失败 ${failed}`)
  return lines
}
const node = process.execPath
const results = [
  ...run('前端测试', node, ['--import', './test/hooks.mjs', '--test', `--test-reporter=${reporter}`, 'test/**/*.test.ts']),
  ...run('数据库测试', node, ['--test', '--test-concurrency=1', `--test-reporter=${reporter}`, 'server/activity.test.ts', 'server/baseline.test.ts', 'server/coach.test.ts']),
  ...run('AI 测试', node, ['--test', '--test-concurrency=1', `--test-reporter=${reporter}`, 'server/ai/ai.test.ts', 'server/coachAi.test.ts']),
]
const browserOut = join(args.out, 'browser.jsonl')
mkdirSync(args.out, { recursive: true })
process.stdout.write('运行 浏览器检查 … ')
spawnSync(node, ['docs/integration/p7/browser.mjs', '--url', args['browser-url'], '--out', browserOut], { cwd: root, encoding: 'utf8' })
const browser = readFileSync(browserOut, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
console.log(`${browser.length} 条，失败 ${browser.filter((l) => l.status !== 'passed').length}`)
results.push(...browser)

const key = (file, name) => `${file}|${name}`
const index = new Map(results.map((r) => [key(r.file, [...r.suites, r.name].join(' › ')), r]))
const mapping = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const cases = audit(inputs(args.v2))
const groups = {}
const report = { schema: 1, revision: head, cases: [] }
const problems = []
for (const id of cases) {
  const list = mapping[id]
  if (!list?.length) {
    problems.push(`${id} 没有对应的测试`)
    continue
  }
  const found = list.map(([file, name]) => ({ file, name, r: index.get(key(file, name)) }))
  const ok = found.every((x) => x.r?.status === 'passed')
  for (const x of found) if (x.r?.status !== 'passed') problems.push(`${id}：${x.file} › ${x.name} ${x.r ? x.r.status : '没有运行'}`)
  const test = found.map((x) => `${x.file} › ${x.name}`).join(' + ')
  const observed = found
    .map((x) => (!x.r ? '没有运行' : x.r.observed !== undefined ? `看到 ${JSON.stringify(x.r.observed)}` : `${x.r.status === 'passed' ? '通过' : x.r.status}（${x.r.ms} ms）`))
    .join('；')
  const file = `results/${id[0]}.json`
  ;(groups[file] ??= []).push({ id, test, status: ok ? 'passed' : 'failed', observed })
  report.cases.push({ id, status: ok ? 'passed' : 'failed', test, file })
}
mkdirSync(join(args.out, 'results'), { recursive: true })
for (const [file, list] of Object.entries(groups)) writeFileSync(join(args.out, file), JSON.stringify({ revision: head, results: list }, null, 1))
writeFileSync(join(args.out, 'report.json'), JSON.stringify(report, null, 1))
const passed = report.cases.filter((c) => c.status === 'passed').length
console.log(`\n${passed}/${cases.length} 条用例通过，报告在 ${args.out}`)
if (problems.length) {
  console.log(problems.join('\n'))
  process.exit(1)
}
// 用覆盖检查脚本的同一套规则核对（和 check-coverage.mjs --release 一样）
verify(cases, report, head, (file) => JSON.parse(readFileSync(join(args.out, file), 'utf8')))
console.log(`Receipts OK: ${cases.length}/${cases.length} for ${head}`)
