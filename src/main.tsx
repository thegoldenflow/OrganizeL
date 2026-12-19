import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { boot } from './lib/sync'

// 先从数据库取数据（连不上就用本机副本），取到再渲染，页面不会先闪一下旧数据
const initial = await boot()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App boot={initial} />
  </StrictMode>,
)
