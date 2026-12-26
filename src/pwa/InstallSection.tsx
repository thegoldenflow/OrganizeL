import { useEffect, useState } from 'react'
import { MonitorDown } from 'lucide-react'
import { Button, SectionHeader } from '../components/ui'
import { useApp } from '../state/store'
import { enableOffline, installPrompt, justInstalled, offlineSupport, onInstallChange, removeOffline } from './register'

/*
 * 档案与数据里的“安装与离线”（P7，L12）：
 *   - 安装到桌面（浏览器给了安装提示时有按钮，否则说明怎么装）
 *   - 离线副本的状态：访问过一次后断网也能打开，基本流程能用；AI 建议、同步、登录要连上服务
 *   - 删除离线副本（回退）：注销、删缓存、之后不再注册；可以再打开
 */

const card = 'rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-card)]'

export function InstallSection() {
  const { showToast } = useApp()
  const [, setTick] = useState(0)
  const [ready, setReady] = useState<boolean | null>(null)
  const support = offlineSupport()
  const standalone = typeof matchMedia !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true)
  const prompt = installPrompt()

  useEffect(() => onInstallChange(() => setTick((n) => n + 1)), [])
  useEffect(() => {
    if (support !== 'ok') return
    let live = true
    const check = () =>
      void navigator.serviceWorker
        .getRegistration()
        .then((r) => live && setReady(!!r?.active && !!navigator.serviceWorker.controller))
        .catch(() => live && setReady(false))
    check()
    navigator.serviceWorker.addEventListener('controllerchange', check)
    return () => {
      live = false
      navigator.serviceWorker.removeEventListener('controllerchange', check)
    }
  }, [support])

  const status =
    support === 'file'
      ? '这是直接从本机打开的文件，本来就不需要网络，也不能安装。要安装和离线副本，请用网页版打开。'
      : support === 'dev'
        ? '开发环境不缓存离线副本（只在正式构建里有）。'
        : support === 'unsupported'
          ? '这个浏览器不支持离线副本。'
          : support === 'off'
            ? '离线副本已删除：打开页面要连上服务器。'
            : ready
              ? '已存好离线副本：访问过一次后，断网或服务器连不上时也能打开，本机档案和这台设备上的账号副本照常能用，改动连上后补存。'
              : '离线副本正在准备，下次打开时生效。'

  return (
    <section aria-labelledby="install-title" className={card}>
      <SectionHeader
        title={
          <span id="install-title" className="flex items-center gap-2">
            <MonitorDown size={16} aria-hidden className="text-accent" />
            安装与离线
          </span>
        }
        hint="装到桌面后有单独的窗口和图标。离线副本只存应用本身，任务和记录照旧在这个浏览器里。"
      />
      <div className="rounded-xl bg-canvas p-4 text-[13px] leading-relaxed text-ink-2">
        <p>{standalone ? '已经作为应用打开。' : justInstalled() ? '已经装好了，可以从桌面或开始菜单打开。' : support === 'file' ? '直接打开的文件不能安装。' : prompt ? '可以装到桌面。' : 'Chrome 或 Edge：点地址栏右侧的安装图标；手机浏览器：在菜单里选“添加到主屏幕”。'}</p>
        <p className="mt-1">{status}</p>
        <p className="mt-1 text-muted">断网时：登录、同步到账号、AI 建议、群体参考的导入导出照常需要服务或文件；卡住时先给内置建议。</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {prompt && !standalone && (
          <Button
            size="sm"
            variant="soft"
            onClick={() => {
              void prompt.prompt().finally(() => setTick((n) => n + 1))
            }}
          >
            安装到桌面
          </Button>
        )}
        {support === 'ok' && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void removeOffline().then(() => {
                setReady(false)
                setTick((n) => n + 1)
                showToast('离线副本已删除：之后打开要连上服务器')
              })
            }}
          >
            删除离线副本
          </Button>
        )}
        {support === 'off' && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              enableOffline()
              setTick((n) => n + 1)
              showToast('离线副本已重新打开，下次打开时生效')
            }}
          >
            重新打开离线副本
          </Button>
        )}
      </div>
    </section>
  )
}
