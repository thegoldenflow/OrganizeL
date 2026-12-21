import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { LoginPage } from './pages/LoginPage'
import { AuthLost, boot } from './lib/sync'
import { fetchMe, setCurrentUser, type User } from './lib/account'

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

function showLogin(notice?: string) {
  root.render(
    <StrictMode>
      <LoginPage notice={notice} onSignedIn={(u) => void start(u)} />
    </StrictMode>,
  )
}

const me = await fetchMe()
if (me.kind === 'user') await start(me.user)
// 连不上服务器：上次在这台设备上登录过的话，先用那个账号的本机副本，改动留在本机，连上后补存
else if (me.kind === 'offline' && me.user) await start(me.user, true)
else showLogin(me.kind === 'offline' ? '连不上服务器，暂时没法登录。过一会儿刷新再试试' : undefined)
