import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { LoginPage } from './pages/LoginPage'
import { AuthLost, boot, bootDevice } from './lib/sync'
import { fetchMe, lastLocalProfile, setCurrentUser, setLocalProfile, type User } from './lib/account'
import { findProfile, readDirectory, type LocalProfile } from './coach/profiles'
import { fileMoved, serverless } from './lib/runtime'
import { registerOffline } from './pwa/register'

// iOS Safari 默认不给触摸加 :active 状态，挂一个空的 touchstart 监听它才会加（按下的回应见 index.css）
document.addEventListener('touchstart', () => {}, { passive: true })

// index.html 里先放了一个“正在打开”的画面，React 第一次渲染时会把它换掉
const root = createRoot(document.getElementById('root')!)

/** 登录之后：先从数据库取这个账号的数据（连不上就用本机副本），取到再渲染，页面不会先闪一下旧数据 */
async function start(user: User, offline = false) {
  setCurrentUser(user)
  try {
    const initial = await boot(user, offline)
    root.render(
      <StrictMode>
        <App boot={initial} />
      </StrictMode>,
    )
  } catch (e) {
    if (!(e instanceof AuthLost)) throw e
    showLogin()
  }
}

/** 打开一个本机档案（不登录）：只读这个浏览器里的数据，不连服务器 */
function startLocal(p: LocalProfile) {
  setLocalProfile(p, readDirectory(localStorage).device)
  root.render(
    <StrictMode>
      <App boot={bootDevice()} />
    </StrictMode>,
  )
}

function showLogin(notice?: string) {
  root.render(
    <StrictMode>
      <LoginPage notice={notice} onSignedIn={(u) => void start(u)} onLocal={startLocal} serverless={serverless()} />
    </StrictMode>,
  )
}

// 离线副本（P7，L12）：生产构建、通过网址打开时才注册；单文件和直接打开的文件没有
registerOffline()

// 上次用的是本机档案：直接打开它，不先问服务器（本机档案不走账号同步）
const local = findProfile(localStorage, lastLocalProfile())
// 单文件、直接打开的文件（P7，L08）：没有服务器，只用本机档案。文件换了位置时先停在档案列表，说明一下
const moved = serverless() ? fileMoved(localStorage, decodeURI(location.pathname)) : null
const me = local || serverless() ? null : await fetchMe()
if (serverless()) {
  if (local && !moved) startLocal(local)
  else
    showLogin(
      moved
        ? `这个文件的位置变了（原来在 ${moved}）。档案都在就没关系；如果原来的档案不见了，回到原来的位置打开，或者新建一个档案后从备份恢复。`
        : undefined,
    )
} else if (local) startLocal(local)
else if (!me) showLogin()
else if (me.kind === 'user') await start(me.user)
// 连不上服务器：上次在这台设备上登录过的话，先用那个账号的本机副本，改动留在本机，连上后补存
else if (me.kind === 'offline' && me.user) await start(me.user, true)
else showLogin(me.kind === 'offline' ? '连不上服务器，暂时没法登录。过一会儿刷新再试试' : undefined)
