/*
 * P7 重新验收：页面层面的检查，在真实浏览器里跑（无头 Edge 或 Chrome，独立的临时用户目录，跑完删掉）。
 *
 *   npm run build && npm start                       # 先在本机起一个服务（或者用已经起着的）
 *   node docs/integration/p7/browser.mjs --url http://localhost:8787 [--out 结果.jsonl]
 *
 * 浏览器路径：环境变量 BROWSER，或者 Windows 上默认的 Edge / Chrome 位置。只用本机档案和公开的演示账号（guest），
 * 不输入任何真实账号。每项一行 JSON（和 reporter.mjs 同样的格式，另带 observed：实际看到的值），release.mjs 收进发布报告。
 *
 * 检查的编号：A01（空白档案首页两条路）、C01（单任务首页）、B10（精力低时期限和生活提示收起，快捷启动仍可见）、
 * D12（断档三天回来的提示不等于开始了一轮）、M02（三套配色、刷新后保留）、M03（手机底部导航、研究入口不在日常导航）、
 * M04（中文选字时的回车不提交）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const { values: args } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:8787' }, out: { type: 'string' } } })
const BASE = args.url.replace(/\/$/, '')
const CANDIDATES = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean)
const EXE = CANDIDATES.find((p) => existsSync(p))
if (!EXE) {
  console.error('找不到 Edge 或 Chrome：设置环境变量 BROWSER 指向浏览器程序')
  process.exit(2)
}

const FILE = 'docs/integration/p7/browser.mjs'
const lines = []
function record(id, name, ok, observed, ms) {
  const line = { file: FILE, suites: [id], name, status: ok ? 'passed' : 'failed', ms, observed }
  lines.push(line)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} ${name}\n     ${JSON.stringify(observed)}`)
}

/** 开一个独立的浏览器（新的临时用户目录），跑完关掉、删目录 */
async function withBrowser(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'nextstep-p7-'))
  const port = 9300 + Math.floor(Math.random() * 500)
  const proc = spawn(EXE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' })
  let ws
  const pending = new Map()
  let n = 0
  try {
    for (let i = 0; i < 100 && !ws; i++) {
      await sleep(250)
      try {
        const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page')
        if (page) {
          const sock = new WebSocket(page.webSocketDebuggerUrl)
          await new Promise((r, j) => ((sock.onopen = r), (sock.onerror = j)))
          ws = sock
        }
      } catch {
        /* 还没起来 */
      }
    }
    if (!ws) throw new Error('浏览器没有启动')
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg)
        pending.delete(msg.id)
      }
    }
    const send = (method, params = {}) =>
      new Promise((r) => {
        const id = ++n
        pending.set(id, r)
        ws.send(JSON.stringify({ id, method, params }))
      })
    await send('Page.enable')
    await send('Runtime.enable')
    // 手机宽度（375×812）
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
    const ev = async (body) => {
      const res = await send('Runtime.evaluate', { expression: `(async () => { ${HELPERS} ${body} })()`, awaitPromise: true, returnByValue: true })
      if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text)
      return res.result?.result?.value
    }
    const go = async (path, wait = 2500) => {
      await send('Page.navigate', { url: BASE + path })
      await sleep(wait)
    }
    const reload = async () => {
      await send('Page.reload')
      await sleep(2500)
    }
    await fn({ ev, go, reload })
  } finally {
    try {
      ws?.close()
    } catch {}
    const exited = new Promise((r) => proc.once('exit', r))
    proc.kill()
    await Promise.race([exited, sleep(5000)])
    await sleep(500)
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

const HELPERS = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = () => document.body.innerText;
  const button = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t));
  const typeInto = (el, v) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
  const sections = () => [...document.querySelectorAll('main section')].map((x) => x.getAttribute('aria-labelledby') || x.getAttribute('aria-label') || '?');
  const coachEvents = () => Object.keys(localStorage).filter((k) => k.includes('-coach-seg-')).flatMap((k) => JSON.parse(localStorage.getItem(k)).events);
`

async function check(id, name, fn) {
  const t = Date.now()
  try {
    const { ok, observed } = await fn()
    record(id, name, ok, observed, Date.now() - t)
  } catch (e) {
    record(id, name, false, { error: String(e).slice(0, 300) }, Date.now() - t)
  }
}

// 1. 空白的本机档案
await withBrowser(async ({ ev, go }) => {
  await go('/')
  await ev(`button('只在这台设备上用').click(); await sleep(300); typeInto(document.getElementById('local-name'), '验收档案'); await sleep(100); button('新建并打开').click(); await sleep(1800); return 1`)
  await check('A01', '空白档案的首页同时有“直接做一件事”和“写下近期方向”，两条路都能走', async () => {
    const o = await ev(`return { quick: text().includes('不想先定方向？直接做一件事'), direction: !!document.querySelector('[aria-labelledby=first-route-title]') || text().includes('近期方向'), tasks: JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^nextstep-p\\w+-v1$/.test(k))) ?? '{"tasks":[]}').tasks.length }`)
    return { ok: o.quick && o.direction && o.tasks === 0, observed: o }
  })
  await check('M04', '中文选字时按回车不提交（待整理的输入框），选完字再回车才记下', async () => {
    await ev(`location.hash = '#inbox'; await sleep(1200); return 1`)
    const o = await ev(`
      const box = document.querySelector('main form textarea');
      typeInto(box, '选字中的一句话');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true, keyCode: 229 }));
      await sleep(500);
      const during = document.querySelector('main').innerText.includes('还没放好的 1');
      const kept = box.value;
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await sleep(800);
      return { submittedWhileComposing: during, keptText: kept, afterEnter: document.querySelector('main').innerText.includes('选字中的一句话'), focusStillInBox: document.activeElement === box || document.activeElement?.tagName === 'TEXTAREA' };
    `)
    return { ok: !o.submittedWhileComposing && o.keptText === '选字中的一句话' && o.afterEnter, observed: o }
  })
})

// 2. 演示账号（公开的 guest，虚构数据）
await withBrowser(async ({ ev, go, reload }) => {
  await go('/')
  await ev(`button('看看演示').click(); await sleep(3000); return 1`)
  await check('C01', '单任务首页：一张当前行动卡，同一页另有“临时做一件事”', async () => {
    const o = await ev(`location.hash = '#now'; await sleep(1200); const main = ['action-title', 'booked-title', 'rest-title', 'tomorrow-title'].filter((x) => document.querySelector('[aria-labelledby=' + x + ']')); return { mainCards: main, sections: sections(), quick: !!button('临时做一件事') }`)
    return { ok: o.mainCards.length === 1 && o.quick, observed: o }
  })
  // 原版：精力低、休息时间、收工时把有期限的事收起来（P2 记录）。这里主动把今天的精力调低制造这个状态，不依赖现在几点，看完调回原来的
  await check('B10', '首页另列有期限的事和生活提示；精力低时收起，快捷启动仍然可见，展开还能看到', async () => {
    const o = await ev(`
      const energyButton = () => [...document.querySelectorAll('button[aria-label^="今天的精力："]')].find(visible);
      const pick = async (id) => { energyButton().click(); await sleep(400); const item = [...document.querySelectorAll('[role=menuitemradio]')].find((b) => visible(b) && b.textContent.includes(id)); item.click(); await sleep(800) };
      const was = energyButton().getAttribute('aria-label').includes('偏低') ? '精力偏低' : '精力正常';
      if (was === '精力偏低') await pick('精力正常');
      const normal = { side: !!document.querySelector('[aria-label="顺便留意"]'), due: text().includes('有期限的事'), quick: !!button('临时做一件事') };
      await pick('精力偏低');
      const collapsedRow = [...document.querySelectorAll('main button')].find((b) => b.textContent.includes('有期限的事先收着'));
      const low = { collapsed: !!collapsedRow, quick: !!button('临时做一件事') || !!document.querySelector('main form input') };
      collapsedRow?.click(); await sleep(500);
      low.expanded = text().includes('有期限的事') && ![...document.querySelectorAll('main button')].some((b) => b.textContent.includes('有期限的事先收着'));
      await pick(was);
      return { normal, low, restored: energyButton().getAttribute('aria-label') };
    `)
    return { ok: o.normal.due && o.low.collapsed && o.low.quick && o.low.expanded, observed: o }
  })
  await check('M02', '绿色、蓝色、深色可以切换，同一台设备刷新后保留配色', async () => {
    const seen = []
    for (const label of ['蓝色', '深色', '绿色']) {
      seen.push(await ev(`
        const open = () => [...document.querySelectorAll('button[aria-label^="配色："]')].find(visible);
        const item = () => [...document.querySelectorAll('[role=menuitemradio]')].find((b) => visible(b) && b.textContent.includes(${JSON.stringify(label)}));
        if (!item()) { open()?.click(); await sleep(400) }
        if (!item()) return 'no menu: ' + [...document.querySelectorAll('button[aria-label^="配色："]')].map((b) => visible(b)).join('/');
        item().click(); await sleep(300);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return document.documentElement.dataset.theme ?? 'green'`))
      if (label === '深色') {
        await reload()
        seen.push(await ev(`return 'after reload: ' + (document.documentElement.dataset.theme ?? 'green') + '/' + localStorage.getItem('nextstep-theme')`))
      }
    }
    return { ok: seen.join(',') === 'blue,dark,after reload: dark/dark,green', observed: seen }
  })
  // 演示账号没有陪跑记录时，行动回顾是空状态（不带研究入口）；验收条件是“可从回顾或设置找到实验”
  await check('M03', '手机底部导航五项，没有研究页；研究可以从“档案与数据”或“行动回顾”进入', async () => {
    const o = await ev(`
      const navs = [...document.querySelectorAll('nav')].filter(visible);
      const items = navs.flatMap((n) => [...n.querySelectorAll('button')].map((b) => b.innerText.trim().split('\\n')[0])).filter(Boolean);
      location.hash = '#data'; await sleep(1500);
      const fromData = !!button('打开研究与实验');
      location.hash = '#progress'; await sleep(1500);
      [...document.querySelectorAll('main button, main [role=tab]')].find((b) => b.textContent.trim() === '行动回顾')?.click(); await sleep(1000);
      const fromReview = !!button('研究与实验');
      return { items, fromData, fromReview };
    `)
    const five = ['现在', '规划', '待整理', '进展', '做到了']
    return { ok: five.every((x) => o.items.some((i) => i.startsWith(x))) && !o.items.some((i) => /研究|实验/.test(i)) && (o.fromData || o.fromReview), observed: o }
  })
})


// 3. 一份写好的虚构本机档案：有路线和当前行动，上次打开是五天前
await withBrowser(async ({ ev, go, reload }) => {
  await go('/')
  await ev(`
    const id = 'p7check0001', now = new Date().toISOString();
    const d = new Date(Date.now() - 5 * 86400000), day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    localStorage.setItem('nextstep-local-profiles', JSON.stringify({ v: 1, device: 'p7device01', people: [{ id, name: '断档回来（虚构）', createdAt: now }] }));
    localStorage.setItem('nextstep-last-identity', JSON.stringify({ scope: 'local', profile: id }));
    localStorage.setItem('nextstep-p' + id + '-v1', JSON.stringify({ version: 8, scenario: 'normal', energy: 'normal', direction: { title: '准备一场读书会分享（虚构）', horizon: '两周' }, adjustCondition: '', stages: [{ id: 's1', title: '读完和整理', outcome: '一页提纲', status: 'current', startedAt: now }], focusTaskId: 't1', tasks: [{ id: 't1', title: '读完第三章并记三条要点', category: '学习', bucket: 'plan', stageId: 's1', order: 1, status: 'todo', steps: ['打开书到第三章', '读十页'], createdAt: now }, { id: 't2', title: '买一本笔记本', category: '生活', bucket: 'inbox', order: 2, status: 'todo', createdAt: now }], artifacts: [], events: [], outcomes: [], wins: [], messages: [], resume: null, justCompleted: null }));
    localStorage.setItem('nextstep-p' + id + '-v1-onboarded', '1');
    localStorage.setItem('nextstep-p' + id + '-v1-last-visit', day);
    return 1`)
  await reload()
  await check('D12', '隔了三天以上回来：首页先给“回来就好”的三件事，可以收起；这个提示本身不开始一轮', async () => {
    const before = 0
    const o = await ev(`await sleep(800); const card = document.querySelector('[aria-labelledby=recovery-title]'); return { sections: sections(), card: !!card, title: card?.querySelector('h2')?.textContent.trim() ?? null, closeButton: !!card?.querySelector('button[aria-label="收起"]'), roundStarts: coachEvents().filter((e) => e.type === 'round_start').length }`)
    return { ok: o.card && o.closeButton && o.roundStarts === before, observed: { ...o, roundStartsBefore: before } }
  })
})

if (args.out) writeFileSync(args.out, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
const failed = lines.filter((l) => l.status !== 'passed').length
console.log(`${lines.length - failed}/${lines.length} passed`)
process.exitCode = failed ? 1 : 0
