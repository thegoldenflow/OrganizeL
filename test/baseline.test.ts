/*
 * P0 基线（不连数据库）：旧数据样例在前端的行为，和整合方案里记下的原版对照事实。
 *
 *   npm test
 *
 * 样例在 test/baseline/samples/（虚构数据，P0 时冻结）。数据库那一侧的写入、读回和恢复演练在 server/baseline.test.ts。
 *
 * “原版行为”这一组固定的是整合前的事实，不是整合后的验收结果：
 * 以后某一批有意改变其中一条（比如 P5 的 E01 不再因为切换焦点取消预约），就在那一批里改这条测试，
 * 并在提交里写明编号。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'

process.env.TZ = 'Asia/Shanghai'

/* ---------- 浏览器环境的替身：localStorage 和 fetch ---------- */

class MemoryStorage {
  map = new Map<string, string>()
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v))
  }
  removeItem(k: string) {
    this.map.delete(k)
  }
  clear() {
    this.map.clear()
  }
}
const storage = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })

const { boot } = await import('../src/lib/sync.ts')
const { setCurrentUser, storageKey } = await import('../src/lib/account.ts')
const { loadState, upgradeState, STATE_VERSION } = await import('../src/data/seed.ts')
const { reducer, taskById, RECURRING_DONE } = await import('../src/state/reducer.ts')
const { activitiesFor } = await import('../src/state/activityRules.ts')
const { dayOf } = await import('../src/lib/dates.ts')

type State = ReturnType<typeof upgradeState>
const load = (name: string) => JSON.parse(readFileSync(new URL(`./baseline/samples/${name}.json`, import.meta.url), 'utf8'))

/** 假的 /api/state：GET 返回 remote，PUT 记下请求体、版本号加 1 */
function fakeServer(remote: { state: State; revision: number }) {
  const puts: { baseRevision: number | null; state: State }[] = []
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') return new Response(JSON.stringify(remote), { status: 200 })
    const body = JSON.parse(String(init.body))
    puts.push(body)
    if (body.baseRevision !== remote.revision) return new Response(JSON.stringify(remote), { status: 409 })
    remote = { state: body.state, revision: remote.revision + 1 }
    return new Response(JSON.stringify({ revision: remote.revision }), { status: 200 })
  }) as typeof fetch
  return puts
}

const user = { id: 12, username: 'sample-offline', isDemo: false }

describe('P0 样例：断网未提交', () => {
  const s = load('v1-offline-dirty')

  test('本机副本基于数据库的同一版：打开时把本机多记的那件补存进去', async () => {
    storage.clear()
    setCurrentUser(user)
    storage.setItem(storageKey(), JSON.stringify(s.local))
    storage.setItem(storageKey('db'), JSON.stringify(s.meta))
    storage.setItem(storageKey('activity-outbox'), JSON.stringify(s.outbox))
    const puts = fakeServer({ state: s.server, revision: s.revision })

    const b = await boot(user)
    assert.equal(b.storage, 'db')
    assert.equal(b.revision, s.revision + 1)
    assert.equal(puts.length, 1)
    assert.equal(puts[0].baseRevision, s.revision)
    assert.deepEqual(puts[0].state.tasks.map((t: { id: string }) => t.id), ['t-off-1', 't-off-2'])
    assert.deepEqual(JSON.parse(storage.getItem(storageKey('db'))!), { revision: s.revision + 1, dirty: false })
    // 待发的行为记录不归 boot 管，原样留在本机队列里等着发
    assert.equal(JSON.parse(storage.getItem(storageKey('activity-outbox'))!).length, s.outbox.length)
  })

  // P0 时这里固定的原版事实是“直接换成数据库的版本，本机多记的那件没有留副本”。
  // P1（L05）有意改成：仍然换成数据库的版本，但先把本机那份另存为冲突副本
  test('断网期间别的窗口先存了新版本：打开时换成数据库的版本，本机多记的那件另存为冲突副本（P1 L05，原版不留副本）', async () => {
    storage.clear()
    setCurrentUser(user)
    storage.setItem(storageKey(), JSON.stringify(s.local))
    storage.setItem(storageKey('db'), JSON.stringify(s.meta))
    const puts = fakeServer({ state: s.server, revision: s.revision + 1 })

    const b = await boot(user)
    assert.equal(puts.length, 0)
    assert.deepEqual(b.state.tasks.map((t: { id: string }) => t.id), ['t-off-1'])
    assert.deepEqual(JSON.parse(storage.getItem(storageKey())!).tasks.map((t: { id: string }) => t.id), ['t-off-1'])
    assert.equal(b.conflictCopied, true)
    const copy = JSON.parse(storage.getItem(storageKey('conflict'))!)
    assert.equal(copy.reason, 'boot')
    assert.deepEqual(copy.state.tasks.map((t: { id: string }) => t.id), ['t-off-1', 't-off-2'])
  })

  test('本机副本按账号分开：换一个账号读不到上一个账号的副本', () => {
    storage.clear()
    setCurrentUser(user)
    storage.setItem(storageKey(), JSON.stringify(s.local))
    assert.equal(loadState()!.tasks.length, 2)
    setCurrentUser({ id: 13, username: 'someone-else', isDemo: false })
    assert.equal(loadState(), null)
    assert.notEqual(storageKey(), `nextstep-u12-v1`)
  })
})

describe('P0 样例：旧快照在前端升级', () => {
  test('版本 5：补上能确定的预计分钟数和空的 wins，开始和移动时间不编造', () => {
    const v5 = load('v1-old-v5').state
    const up = upgradeState(v5)
    assert.equal(up.version, STATE_VERSION)
    assert.deepEqual(up.wins, [])
    assert.ok(up.tasks.filter((t: { estimateMins?: number }) => t.estimateMins !== undefined).length > 0)
    assert.equal(up.tasks.filter((t: { startedAt?: string; bucketAt?: string }) => t.startedAt || t.bucketAt).length, 0)
    assert.equal(up.tasks.length, v5.tasks.length)
  })

  test('版本 7：快照里没有 wins，升级后是空列表，先存着的方向原样保留', () => {
    const v7 = load('v1-old-v7').state
    const up = upgradeState(v7)
    assert.deepEqual(up.wins, [])
    assert.deepEqual(up.savedDirection, v7.savedDirection)
  })
})

describe('P0 样例：已有账号里的特殊事项', () => {
  const s: State = load('v1-existing').state

  test('重名事项是两件：一件在当前规划、约了凌晨的时间，另一件在稍后考虑、有草稿和续做位置', () => {
    const same = s.tasks.filter((t) => t.title === '整理作品集')
    assert.equal(same.length, 2)
    const [a, b] = [same.find((t) => t.planAt)!, same.find((t) => !t.planAt)!]
    assert.equal(a.bucket, 'plan')
    assert.equal(b.bucket, 'later')
    assert.ok(s.artifacts.some((x) => x.taskId === b.id && x.status === 'draft'))
    assert.equal(s.resume?.taskId, b.id)
    // 跨日预约：北京时间 12-11 凌晨 04:30，凌晨 5 点前，按任务日算 12-10
    assert.equal(dayOf(new Date(a.planAt!)), '2026-12-10')
  })

  test('周期事项做了两次：进展里两条“这次已做”，事项本身没有结束', () => {
    const walk = taskById(s, 'm-walk')!
    assert.equal(walk.status, 'todo')
    assert.equal(s.events.filter((e) => e.taskId === 'm-walk' && e.title.endsWith(RECURRING_DONE)).length, 2)
  })
})

describe('P0 原版行为（整合方案第 5 节记下的对照事实）', () => {
  const s: State = load('v1-existing').state

  // 原版事实：切换当前行动会取消原来那件（以及新设的这件）的预约。
  // P5 的 E01 有意改掉了：约定按任务各自保留，换当前行动不取消任何一件（整合 P5，编号 E01）
  test('E01（P5 改）：切换当前行动不再取消原来那件的预约，新设的这件原有的预约也保留', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString()
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString()
    let x = reducer(s, { type: 'set_plan', taskId: s.focusTaskId!, at: future })
    assert.equal(taskById(x, s.focusTaskId!)!.planAt, future)
    const other = s.tasks.find((t) => t.bucket === 'plan' && t.status !== 'done' && t.id !== s.focusTaskId && !t.planAt)!
    x = reducer(x, { type: 'set_plan', taskId: other.id, at: later })
    x = reducer(x, { type: 'set_focus', taskId: other.id })
    assert.equal(x.focusTaskId, other.id)
    assert.equal(taskById(x, s.focusTaskId!)!.planAt, future)
    assert.equal(taskById(x, other.id)!.planAt, later)
  })

  test('第一次点“卡住了”就会记 work_started（P1 的 G01 把它当作“接触”，不当作“动手”）', () => {
    const fresh = s.tasks.find((t) => t.status === 'todo' && !t.startedAt && t.bucket === 'plan')!
    const a = { type: 'start_work' as const, taskId: fresh.id, via: 'stuck' as const }
    const next = reducer(s, a)
    const acts = activitiesFor(s, a, next)
    assert.deepEqual(
      acts.map((x) => [x.type, x.data?.via, x.data?.first]),
      [['work_started', 'stuck', true]],
    )
    assert.ok(taskById(next, fresh.id)!.startedAt)
    // 第二次点“卡住了”不再记
    assert.deepEqual(activitiesFor(next, a, reducer(next, a)), [])
    // 样例里也是这样：t-project 的第一次接触来自“卡住了”
    const log = load('v1-existing').activity as { type: string; taskId?: string; data?: { via?: string } }[]
    assert.equal(log.find((x) => x.type === 'work_started' && x.taskId === 't-project')?.data?.via, 'stuck')
  })

  test('当地 04:59 属于前一个任务日，05:00 换天', () => {
    assert.equal(dayOf(new Date('2026-12-10T20:59:00Z')), '2026-12-10')
    assert.equal(dayOf(new Date('2026-12-10T21:00:00Z')), '2026-12-11')
  })
})
