/*
 * node --test 的报告器（P7 重新验收用）：每个测试一行 JSON（文件、所在分组、名字、结果、用时、诊断信息）。
 *
 *   node --import ./test/hooks.mjs --test --test-reporter=./docs/integration/p7/reporter.mjs "test/**\/*.test.ts" > results.jsonl
 *
 * 只收叶子测试（分组本身不算）。release.mjs 用它的输出生成发布报告。
 */
export default async function* reporter(source) {
  const stack = []
  const diag = new Map()
  for await (const event of source) {
    const d = event.data ?? {}
    if (event.type === 'test:start') {
      stack[d.nesting] = d.name
      stack.length = d.nesting + 1
    } else if (event.type === 'test:diagnostic' && d.file) {
      const key = `${d.file}|${d.nesting}`
      diag.set(key, [...(diag.get(key) ?? []), d.message])
    } else if (event.type === 'test:pass' || event.type === 'test:fail') {
      if (d.details?.type === 'suite') continue
      const suites = stack.slice(0, d.nesting)
      yield JSON.stringify({
        file: (d.file ?? '').replace(/\\/g, '/').replace(/^.*?\/(test|server|docs|research)\//, '$1/'),
        suites,
        name: d.name,
        status: event.type === 'test:pass' ? (d.skip ? 'skipped' : d.todo ? 'todo' : 'passed') : 'failed',
        ms: Math.round(d.details?.duration_ms ?? 0),
        ...(d.skip ? { skip: String(d.skip) } : {}),
        ...(event.type === 'test:fail' ? { error: String(d.details?.error?.message ?? d.details?.error ?? '').slice(0, 300) } : {}),
      }) + '\n'
    }
  }
}
