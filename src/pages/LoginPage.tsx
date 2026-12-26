import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Eye, EyeOff, HardDrive, Sparkles } from 'lucide-react'
import { ApiError, enterDemo, login, register, type User } from '../lib/account'
import { createProfile, nameProblem, readDirectory, type LocalProfile } from '../coach/profiles'
import { Logo } from '../components/Layout'
import { Button, Spinner, cx } from '../components/ui'

/*
 * 登录页。三条路：
 *   - 登录：用户名 + 密码
 *   - 注册：凭邀请码（服务器上 node server/admin.ts invite 生成），注册完直接进入，新账号是空白的
 *   - 看看演示：免密进入演示账号（也可以用用户名 guest、密码 guest 登录），里面是虚构的示例数据，大家共用一份
 *   - 只在这台设备上用：不注册，建一个本机档案（L04）。数据只存在这个浏览器里，没有密码，不连服务器
 */

type Mode = 'login' | 'register'

export function LoginPage({ notice, onSignedIn, onLocal, serverless }: { notice?: string; onSignedIn: (u: User) => void; onLocal: (p: LocalProfile) => void; serverless?: boolean }) {
  if (serverless) return <ServerlessEntry notice={notice} onLocal={onLocal} />
  return <AccountLogin notice={notice} onSignedIn={onSignedIn} onLocal={onLocal} />
}

/**
 * 单文件版本、直接打开的文件（P7，L08）：没有服务器，不能登录账号、不能用演示，只用本机档案。
 * 换文件位置前先备份：有的浏览器按文件位置分开存数据，换了位置可能看不到原来的档案
 */
function ServerlessEntry({ notice, onLocal }: { notice?: string; onLocal: (p: LocalProfile) => void }) {
  useEffect(() => {
    document.title = '本机使用 · NextStep 下一步'
  }, [])
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>
        <section aria-labelledby="single-title" className="card p-6 sm:p-7">
          <h1 id="single-title" className="text-[20px] font-semibold tracking-tight text-ink">
            在这台设备上直接用
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            这是从本机打开的版本，不连服务器：不用注册，数据只存在这个浏览器里。账号登录、同步和 AI 建议要用网页版。
          </p>
          {notice && (
            <p role="status" className="mt-4 rounded-lg bg-amber-soft px-3 py-2 text-[13px] leading-relaxed text-amber-ink">
              {notice}
            </p>
          )}
          <p className="mt-4 rounded-lg bg-canvas px-3 py-2 text-[13px] leading-relaxed text-ink-2">
            移动、改名这个文件，或者换浏览器之前，先到“档案与数据 → 备份与恢复”存一份备份：有的浏览器按文件位置分开存数据，换了位置可能看不到原来的档案。
          </p>
        </section>
        <LocalEntry onLocal={onLocal} disabled={false} startOpen />
      </div>
    </main>
  )
}

function AccountLogin({ notice, onSignedIn, onLocal }: { notice?: string; onSignedIn: (u: User) => void; onLocal: (p: LocalProfile) => void }) {
  const [mode, setMode] = useState<Mode>(() => (location.hash === '#register' ? 'register' : 'login'))
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [busy, setBusy] = useState<null | 'form' | 'demo'>(null)
  const [error, setError] = useState<string | null>(null)
  const firstRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = `${mode === 'login' ? '登录' : '注册'} · NextStep 下一步`
  }, [mode])

  const switchMode = (m: Mode) => {
    setMode(m)
    setError(null)
    requestAnimationFrame(() => firstRef.current?.focus())
  }

  const run = async (kind: 'form' | 'demo', fn: () => Promise<User>) => {
    setBusy(kind)
    setError(null)
    try {
      const user = await fn()
      // 注册页是从 #register 打开的话，进去以后回到首页
      if (location.hash === '#register') history.replaceState(null, '', location.pathname)
      onSignedIn(user)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '出错了，请再试一次')
      setBusy(null)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!username.trim() || !password) return setError('请填写用户名和密码')
    if (mode === 'register') {
      if (!invite.trim()) return setError('请填写邀请码')
      if (password.length < 8) return setError('密码至少 8 位')
      void run('form', () => register(username.trim(), password, invite))
    } else {
      void run('form', () => login(username.trim(), password))
    }
  }

  const reg = mode === 'register'

  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>

        <section aria-labelledby="auth-title" className="card p-6 sm:p-7">
          <h1 id="auth-title" className="text-[20px] font-semibold tracking-tight text-ink">
            {reg ? '用邀请码注册' : '登录'}
          </h1>
          <p className="mt-1 text-[13px] text-muted">{reg ? '新账号是空白的，从写下一个近期方向开始。' : '登录后看到的是你自己的方向和事项。'}</p>

          {notice && (
            <p role="status" className="mt-4 rounded-lg bg-amber-soft px-3 py-2 text-[13px] text-amber-ink">
              {notice}
            </p>
          )}

          <form onSubmit={submit} noValidate className="mt-5 space-y-4">
            <Field id="auth-username" label="用户名" hint={reg ? '2–32 个字，可以用中文' : undefined}>
              <input
                id="auth-username"
                ref={firstRef}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={32}
                autoFocus
                className={inputCls}
              />
            </Field>
            <Field id="auth-password" label="密码" hint={reg ? '至少 8 位' : undefined}>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={reg ? 'new-password' : 'current-password'}
                  maxLength={200}
                  className={cx(inputCls, 'pr-11')}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPw}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:text-ink touch:h-11 touch:w-11"
                >
                  {showPw ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
                </button>
              </div>
            </Field>
            {reg && (
              <Field id="auth-invite" label="邀请码" hint="形如 NS-XXXX-XXXX-XXXX，大小写都行">
                <input
                  id="auth-invite"
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={40}
                  className={cx(inputCls, 'font-mono tracking-wide')}
                />
              </Field>
            )}

            {error && (
              <p role="alert" className="rounded-lg bg-amber-soft px-3 py-2 text-[13px] text-amber-ink">
                {error}
              </p>
            )}

            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!!busy}>
              {busy === 'form' && <Spinner />}
              {reg ? '注册并进入' : '登录'}
            </Button>
          </form>

          <p className="mt-4 text-center text-[13px] text-muted">
            {reg ? '已经有账号了？' : '收到了邀请码？'}
            <button type="button" onClick={() => switchMode(reg ? 'login' : 'register')} className="ml-1 font-medium text-accent hover:underline">
              {reg ? '去登录' : '注册一个账号'}
            </button>
          </p>
        </section>

        <section aria-labelledby="demo-title" className="mt-4 rounded-2xl border border-dashed border-line-strong p-5 text-center">
          <h2 id="demo-title" className="text-[14px] font-semibold text-ink">
            先看看怎么用？
          </h2>
          <p className="mt-1 text-[13px] text-muted">
            演示账号里是虚构的求职示例，不用注册：点下面的按钮，或者用用户名 <span className="font-medium text-ink-2">guest</span>、密码{' '}
            <span className="font-medium text-ink-2">guest</span> 登录。大家共用这一份，可以随便点，随时能重置。
          </p>
          <Button
            variant="soft"
            className="mt-3"
            icon={busy === 'demo' ? <Spinner /> : <Sparkles size={16} aria-hidden />}
            disabled={!!busy}
            onClick={() => void run('demo', enterDemo)}
          >
            看看演示
          </Button>
        </section>
        <LocalEntry onLocal={onLocal} disabled={!!busy} />
      </div>
    </main>
  )
}

/** 不注册、只在这台设备上用：选一个已有的本机档案，或者新建一个 */
function LocalEntry({ onLocal, disabled, startOpen = false }: { onLocal: (p: LocalProfile) => void; disabled: boolean; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const people = readDirectory(localStorage).people
  const create = (e: FormEvent) => {
    e.preventDefault()
    const n = name.trim() || (people.length ? '' : '我的档案')
    const problem = nameProblem(n, people)
    if (problem) return setError(problem)
    try {
      onLocal(createProfile(localStorage, n))
    } catch (err) {
      setError(err instanceof Error ? err.message : '没建成，请再试一次')
    }
  }
  return (
    <section aria-labelledby="local-title" className="mt-4 rounded-2xl border border-dashed border-line-strong p-5 text-center">
      <h2 id="local-title" className="text-[14px] font-semibold text-ink">
        不想注册？
      </h2>
      <p className="mt-1 text-[13px] text-muted">
        可以只在这台设备上用：数据存在这个浏览器里，不上传，不需要密码。同一台设备上的人都能打开，换设备或清除浏览器数据就没有了。
      </p>
      {!open ? (
        <Button variant="soft" className="mt-3" icon={<HardDrive size={16} aria-hidden />} disabled={disabled} onClick={() => setOpen(true)}>
          只在这台设备上用
        </Button>
      ) : (
        <div className="mt-4 space-y-3 text-left">
          {people.length > 0 && (
            <div role="group" aria-label="这台设备上的本机档案" className="space-y-2">
              {people.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onLocal(p)}
                  className="flex h-11 w-full items-center justify-between rounded-xl border border-line bg-surface px-3 text-[14px] text-ink transition-colors hover:border-line-strong"
                >
                  <span className="truncate font-medium">{p.name}</span>
                  <span className="text-[12px] text-muted">打开</span>
                </button>
              ))}
            </div>
          )}
          <form onSubmit={create} noValidate className="space-y-2">
            <Field id="local-name" label={people.length ? '新建一个档案' : '给档案起个名字'} hint="1–16 个字，只用来区分">
              <input
                id="local-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setError(null)
                }}
                maxLength={16}
                placeholder={people.length ? '例如：阿青' : '我的档案'}
                autoComplete="off"
                className={inputCls}
              />
            </Field>
            {error && (
              <p role="alert" className="rounded-lg bg-amber-soft px-3 py-2 text-[13px] text-amber-ink">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" className="w-full" disabled={disabled}>
              新建并打开
            </Button>
          </form>
        </div>
      )}
    </section>
  )
}

const inputCls =
  'h-11 w-full rounded-xl border border-line bg-surface px-3 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10'

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[13px] font-medium text-ink-2">
          {label}
        </label>
        {hint && <span className="text-[12px] text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  )
}
