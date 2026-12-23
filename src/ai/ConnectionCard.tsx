import { useDeferredValue, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CircleAlert, CircleCheck, KeyRound, ListTree, MessageSquareText, Pencil, PlugZap, Search, Send, Star, Trash2 } from 'lucide-react'
import { Button, Pill, Spinner, cx } from '../components/ui'
import { relativeTime } from '../lib/dates'
import { useApp } from '../state/store'
import { ApiError, aiApi, type ChatReply, type Connection, type ModelInfo, type Providers } from './api'
import { ErrorNote, Field, KeyInput, Switch, inputCls } from './fields'

/*
 * 一个连接的卡片：状态一目了然，下面的操作一次只展开一个面板（模型 / 试一试 / 编辑 / 删除）。
 */

type Panel = 'models' | 'try' | 'edit' | 'delete' | null

export function ConnectionCard({
  conn,
  providers,
  onChange,
  onRemoved,
  onReload,
}: {
  conn: Connection
  providers: Providers
  onChange: (c: Connection) => void
  onRemoved: (id: string) => void
  /** 改了“默认连接”这类影响别的卡片的设置后，整个列表重新拿一次 */
  onReload: () => void
}) {
  const { showToast, announce } = useApp()
  const [panel, setPanel] = useState<Panel>(null)
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState<ApiError | null>(null)
  const panelId = useId()
  const official = providers.kinds.find((k) => k.kind === conn.kind)?.baseUrl
  const customUrl = conn.kind === 'openai_compatible' || conn.baseUrl !== official

  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p))

  const test = async () => {
    setTesting(true)
    setTestError(null)
    try {
      const r = await aiApi.test(conn.id)
      onChange(r.connection)
      announce(`${conn.name}：连接正常，拿到 ${r.count} 个模型`)
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError('测试失败', 'unknown')
      if (e.connection) onChange(e.connection)
      setTestError(e)
    } finally {
      setTesting(false)
    }
  }

  const setEnabled = async (enabled: boolean) => {
    try {
      onChange(await aiApi.update(conn.id, { enabled }))
      announce(`${conn.name} 已${enabled ? '启用' : '停用'}`)
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '没改成功，稍后再试')
    }
  }

  const check = conn.lastCheck
  return (
    <article aria-labelledby={`${panelId}-title`} className={cx('card p-4 transition-opacity sm:p-5', !conn.enabled && 'bg-canvas/60')}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cx('mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', conn.enabled ? 'bg-accent-soft text-accent' : 'bg-sunken text-muted')}>
          <KeyRound size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`${panelId}-title`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-semibold leading-snug">
            <span className="wrap-anywhere">{conn.name}</span>
            {conn.isDefault && (
              <Pill tone="accent" icon={<Star size={11} aria-hidden />}>
                默认
              </Pill>
            )}
            {!conn.enabled && <Pill tone="neutral">已停用</Pill>}
          </h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
            <span>{conn.provider}</span>
            <span aria-hidden>·</span>
            <span className="font-mono text-[12px]">{conn.keyMask ? <span aria-label={`Key 末尾 ${conn.keyMask.slice(-4)}`}>{conn.keyMask}</span> : '未填 Key'}</span>
            {customUrl && (
              <>
                <span aria-hidden>·</span>
                <span className="wrap-anywhere font-mono text-[12px]">{conn.baseUrl}</span>
              </>
            )}
          </p>
        </div>
        <Switch checked={conn.enabled} onChange={setEnabled} label={`启用 ${conn.name}`} />
      </div>

      {/* 状态：测试结果、默认模型 */}
      <div className="mt-3 space-y-1.5 text-[13px] sm:pl-12" aria-live="polite">
        {conn.keyUnreadable ? (
          <StatusLine tone="warn" icon={<CircleAlert size={15} aria-hidden />}>
            {providers.masterKey.ok
              ? '服务器的主密钥换过了，这个 Key 解不开，请在“编辑”里重新填写'
              : '服务器现在没有主密钥，这个 Key 暂时解不开。设置好主密钥后就能用'}
          </StatusLine>
        ) : testing ? (
          <StatusLine tone="muted" icon={<Spinner size={14} />}>
            正在测试连接…
          </StatusLine>
        ) : check ? (
          check.ok ? (
            <StatusLine tone="ok" icon={<CircleCheck size={15} aria-hidden />}>
              连接正常 · {check.count} 个模型 · 用时 {(check.ms / 1000).toFixed(1)} 秒 · {relativeTime(check.at)}测试
            </StatusLine>
          ) : (
            <StatusLine tone="warn" icon={<CircleAlert size={15} aria-hidden />}>
              {check.message} <span className="text-muted">（{relativeTime(check.at)}测试）</span>
            </StatusLine>
          )
        ) : (
          <StatusLine tone="muted" icon={<PlugZap size={15} aria-hidden />}>
            还没测试过
          </StatusLine>
        )}
        {testError?.detail && (
          <details className="text-[12px] text-amber-ink">
            <summary className="cursor-pointer font-medium">对方返回的原文</summary>
            <p className="wrap-anywhere mt-1 font-mono">{testError.detail}</p>
          </details>
        )}
        <p className="text-muted">
          默认模型：
          {conn.defaultModel ? <span className="font-mono text-[12px] text-ink-2">{conn.defaultModel}</span> : <span>还没选（在“模型”里选一个）</span>}
        </p>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5 sm:pl-12">
        <Button size="sm" onClick={test} disabled={testing} icon={testing ? <Spinner /> : <PlugZap size={14} aria-hidden />}>
          测试连接
        </Button>
        <PanelButton panel="models" current={panel} onClick={toggle} controls={panelId} icon={<ListTree size={14} aria-hidden />}>
          模型{conn.modelCount ? ` ${conn.modelCount}` : ''}
        </PanelButton>
        <PanelButton panel="try" current={panel} onClick={toggle} controls={panelId} icon={<MessageSquareText size={14} aria-hidden />}>
          试一试
        </PanelButton>
        <PanelButton panel="edit" current={panel} onClick={toggle} controls={panelId} icon={<Pencil size={14} aria-hidden />}>
          编辑
        </PanelButton>
        <PanelButton panel="delete" current={panel} onClick={toggle} controls={panelId} icon={<Trash2 size={14} aria-hidden />}>
          删除
        </PanelButton>
      </div>

      {panel && (
        <div id={panelId} className="mt-4 animate-fade-in border-t border-line pt-4 sm:ml-12">
          {panel === 'models' && <ModelsPanel conn={conn} onChange={onChange} onTest={test} testing={testing} />}
          {panel === 'try' && <TryPanel conn={conn} />}
          {panel === 'edit' && (
            <EditPanel
              conn={conn}
              official={official}
              onSaved={(c, defaultChanged) => {
                setPanel(null)
                if (defaultChanged) onReload()
                else onChange(c)
                showToast('已保存')
              }}
              onCancel={() => setPanel(null)}
            />
          )}
          {panel === 'delete' && (
            <DeletePanel
              conn={conn}
              onDeleted={() => {
                onRemoved(conn.id)
                showToast(`已删除“${conn.name}”`)
              }}
              onCancel={() => setPanel(null)}
            />
          )}
        </div>
      )}
    </article>
  )
}

function StatusLine({ tone, icon, children }: { tone: 'ok' | 'warn' | 'muted'; icon: ReactNode; children: ReactNode }) {
  return (
    <p className={cx('flex items-start gap-1.5', tone === 'ok' ? 'text-accent-ink' : tone === 'warn' ? 'text-amber-ink' : 'text-muted')}>
      <span className="mt-[3px] shrink-0">{icon}</span>
      <span className="min-w-0">{children}</span>
    </p>
  )
}

function PanelButton({
  panel,
  current,
  onClick,
  controls,
  icon,
  children,
}: {
  panel: Exclude<Panel, null>
  current: Panel
  onClick: (p: Panel) => void
  controls: string
  icon: ReactNode
  children: ReactNode
}) {
  const open = current === panel
  return (
    <Button
      size="sm"
      variant={open ? 'soft' : 'ghost'}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={() => onClick(panel)}
      icon={icon}
    >
      {children}
    </Button>
  )
}

function fmtTokens(n?: number) {
  if (!n) return null
  return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)
}

/** 模型列表：选默认模型；没有列表接口的厂商可以手动填 */
function ModelsPanel({ conn, onChange, onTest, testing }: { conn: Connection; onChange: (c: Connection) => void; onTest: () => void; testing: boolean }) {
  const { announce, showToast } = useApp()
  const [models, setModels] = useState<ModelInfo[] | null>(null)
  const [query, setQuery] = useState('')
  const [manual, setManual] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  const q = useDeferredValue(query.trim().toLowerCase())
  const groupName = useId()

  useEffect(() => {
    let alive = true
    aiApi
      .models(conn.id)
      .then((r) => alive && setModels(r.models))
      .catch(() => alive && setModels([]))
    return () => {
      alive = false
    }
  }, [conn.id, conn.modelsAt])

  const choose = async (id: string) => {
    setSaving(id)
    try {
      onChange(await aiApi.update(conn.id, { defaultModel: id }))
      announce(`默认模型改成了 ${id}`)
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '没改成功，稍后再试')
    } finally {
      setSaving(null)
    }
  }

  const submitManual = (e: FormEvent) => {
    e.preventDefault()
    if (manual.trim()) void choose(manual.trim())
  }

  if (!models) return <p className="text-[13px] text-muted">正在读取模型列表…</p>

  const shown = models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.name?.toLowerCase().includes(q))
  const LIMIT = 150
  const missing = conn.defaultModel && models.length > 0 && !models.some((m) => m.id === conn.defaultModel)

  return (
    <div className="space-y-3">
      {models.length === 0 ? (
        <div className="rounded-xl bg-canvas px-3.5 py-3 text-[13px] text-ink-2">
          <p>还没有模型列表。先测试连接，会顺便拉取这个 Key 能用的模型。</p>
          <Button size="sm" className="mt-2" onClick={onTest} disabled={testing} icon={testing ? <Spinner /> : undefined}>
            测试连接并拉取模型
          </Button>
        </div>
      ) : (
        <>
          {missing && (
            <p className="text-[13px] text-amber-ink">
              当前的默认模型 <span className="font-mono">{conn.defaultModel}</span> 不在最新的列表里，可能已经下线，换一个吧。
            </p>
          )}
          {models.length > 8 && (
            <div className="flex items-center gap-2 rounded-lg border border-line-strong bg-surface pl-3 focus-within:border-accent/60 focus-within:ring-4 focus-within:ring-accent/10">
              <Search size={15} aria-hidden className="shrink-0 text-muted" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={`在 ${models.length} 个模型里搜索`}
                placeholder={`在 ${models.length} 个模型里搜索`}
                className="h-10 min-w-0 flex-1 bg-transparent pr-2 text-[14px] outline-none touch:h-11"
              />
            </div>
          )}
          <p className="sr-only" aria-live="polite">
            {q ? `找到 ${shown.length} 个模型` : ''}
          </p>
          <fieldset>
            <legend className="mb-1.5 text-[13px] font-medium text-ink-2">选一个默认模型（“试一试”和统一对话接口默认用它）</legend>
            <ul className="scroll-thin max-h-[320px] space-y-0.5 overflow-y-auto rounded-xl border border-line p-1">
              {shown.slice(0, LIMIT).map((m) => (
                <li key={m.id}>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-canvas has-[:focus-visible]:bg-canvas touch:min-h-12">
                    <input
                      type="radio"
                      name={groupName}
                      checked={conn.defaultModel === m.id}
                      onChange={() => choose(m.id)}
                      disabled={!!saving}
                      className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="wrap-anywhere block font-mono text-[13px] text-ink">{m.id}</span>
                      {(m.name && m.name !== m.id) || m.contextWindow ? (
                        <span className="block text-[12px] text-muted">
                          {[m.name !== m.id && m.name, m.contextWindow && `上下文 ${fmtTokens(m.contextWindow)}`, m.maxOutput && `最多输出 ${fmtTokens(m.maxOutput)}`]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      ) : null}
                    </span>
                    {saving === m.id && <Spinner />}
                  </label>
                </li>
              ))}
              {shown.length === 0 && <li className="px-2.5 py-2 text-[13px] text-muted">没有匹配的模型</li>}
            </ul>
            {shown.length > LIMIT && <p className="mt-1.5 text-[12px] text-muted">还有 {shown.length - LIMIT} 个没显示，搜索一下缩小范围</p>}
          </fieldset>
        </>
      )}
      <form onSubmit={submitManual}>
        <label htmlFor={`${groupName}-manual`} className="mb-1.5 block text-[13px] font-medium text-ink-2">
          或者手动填写模型名
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={`${groupName}-manual`}
            aria-describedby={`${groupName}-manual-hint`}
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            spellCheck={false}
            placeholder="例如 qwen-plus"
            className={cx(inputCls, 'min-w-[200px] flex-1 font-mono text-[13px]')}
          />
          <Button type="submit" size="sm" disabled={!manual.trim() || !!saving}>
            设为默认模型
          </Button>
        </div>
        <p id={`${groupName}-manual-hint`} className="mt-1.5 text-[12px] text-muted">
          厂商没有模型列表接口、或列表里没有你要的模型时用
        </p>
      </form>
    </div>
  )
}

/** 试一试：用这个连接发一句话，看回复、用时和用量 */
function TryPanel({ conn }: { conn: Connection }) {
  const [model, setModel] = useState(conn.defaultModel ?? '')
  const [text, setText] = useState('用一句话介绍一下你自己。')
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState<ChatReply | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const listId = useId()
  const textRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    aiApi
      .models(conn.id)
      .then((r) => setModels(r.models))
      .catch(() => {})
    textRef.current?.focus()
  }, [conn.id])

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || !text.trim()) return
    setBusy(true)
    setError(null)
    setReply(null)
    try {
      setReply(await aiApi.chat({ connectionId: conn.id, model: model.trim() || undefined, messages: [{ role: 'user', content: text.trim() }] }))
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('没有拿到回复', 'unknown'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={send} className="space-y-3">
      {!conn.enabled && <p className="text-[13px] text-amber-ink">这个连接已停用，先打开右上角的开关再试。</p>}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field label="模型" hint={conn.defaultModel ? '默认用上面选的模型，也可以临时换一个' : '先在“模型”里选一个，或者在这里填'}>
          {({ id, hintId }) => (
            <>
              <input
                id={id}
                aria-describedby={hintId}
                list={listId}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                spellCheck={false}
                placeholder="模型名"
                className={cx(inputCls, 'font-mono text-[13px]')}
              />
              <datalist id={listId}>
                {models.slice(0, 300).map((m) => (
                  <option key={m.id} value={m.id} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="说点什么">
          {({ id }) => (
            <textarea
              id={id}
              ref={textRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Ctrl/⌘ + Enter 直接发送
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(e)
              }}
              rows={2}
              maxLength={4000}
              className="w-full resize-y rounded-lg border border-line-strong bg-surface px-3 py-2 text-[14px] leading-relaxed outline-none focus:border-accent/60 focus:ring-4 focus:ring-accent/10"
            />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={busy || !text.trim() || !conn.enabled} icon={busy ? <Spinner /> : <Send size={14} aria-hidden />}>
          {busy ? '等待回复…' : '发送'}
        </Button>
        <span className="text-[12px] text-muted">Ctrl + Enter 也能发送。会真的调用一次模型，按对方的价格计费</span>
      </div>

      <div aria-live="polite">
        {reply && (
          <div className="animate-fade-in rounded-xl bg-canvas px-3.5 py-3">
            <p className="wrap-anywhere whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{reply.text || '（回复是空的）'}</p>
            <p className="mt-2 flex flex-wrap gap-x-3 text-[12px] text-muted">
              <span className="font-mono">{reply.model}</span>
              <span>用时 {(reply.ms / 1000).toFixed(1)} 秒</span>
              {reply.usage?.input !== undefined && (
                <span>
                  输入 {reply.usage.input} / 输出 {reply.usage.output ?? '?'} tokens
                </span>
              )}
            </p>
            {reply.stopReason === 'max_tokens' && <p className="mt-1 text-[12px] text-amber-ink">回答到了长度上限，被截断了。</p>}
          </div>
        )}
        {error && <ErrorNote message={error.message} detail={error.detail} />}
      </div>
    </form>
  )
}

function EditPanel({
  conn,
  official,
  onSaved,
  onCancel,
}: {
  conn: Connection
  official?: string
  onSaved: (c: Connection, defaultChanged: boolean) => void
  onCancel: () => void
}) {
  const compat = conn.kind === 'openai_compatible'
  const [name, setName] = useState(conn.name)
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(compat || conn.baseUrl !== official ? conn.baseUrl : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => nameRef.current?.focus(), [])

  const urlNow = baseUrl.trim().replace(/\/+$/, '') || official || ''
  const urlChanged = urlNow !== conn.baseUrl

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const body: Parameters<typeof aiApi.update>[1] = {}
      if (name.trim() !== conn.name) body.name = name.trim()
      if (apiKey.trim()) body.apiKey = apiKey.trim()
      if (urlChanged) body.baseUrl = baseUrl.trim()
      const c = Object.keys(body).length ? await aiApi.update(conn.id, body) : conn
      setApiKey('')
      onSaved(c, false)
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('没保存成功，稍后再试', 'unknown'))
    } finally {
      setBusy(false)
    }
  }

  const makeDefault = async () => {
    setBusy(true)
    try {
      onSaved(await aiApi.update(conn.id, { isDefault: true }), true)
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('没改成功，稍后再试', 'unknown'))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="名称">
          {({ id }) => <input id={id} ref={nameRef} required value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className={inputCls} />}
        </Field>
        <Field label="换一个 API Key" hint={conn.keyMask ? `现在是 ${conn.keyMask}。不换就留空` : '现在没有 Key'}>
          {({ id, hintId }) => (
            <KeyInput
              id={id}
              aria-describedby={hintId}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={urlChanged && conn.hasKey ? '换了地址，要重新填 Key' : '不换就留空'}
              required={urlChanged && conn.hasKey}
            />
          )}
        </Field>
        <Field
          label="接口地址"
          hint={urlChanged && conn.hasKey ? '换了地址就要同时重新填写 Key：不然原来的 Key 会被发到新地址' : compat ? undefined : `留空就用官方地址 ${official}`}
        >
          {({ id, hintId }) => (
            <input
              id={id}
              aria-describedby={hintId}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              required={compat}
              placeholder={official}
              inputMode="url"
              spellCheck={false}
              className={cx(inputCls, 'font-mono text-[13px]')}
            />
          )}
        </Field>
      </div>
      {error && <ErrorNote message={error.message} detail={error.detail} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={busy} icon={busy ? <Spinner /> : undefined}>
          保存
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          取消
        </Button>
        {!conn.isDefault && (
          <Button type="button" variant="quiet" size="sm" onClick={makeDefault} disabled={busy} icon={<Star size={14} aria-hidden />} className="ml-auto">
            设为默认连接
          </Button>
        )}
      </div>
    </form>
  )
}

function DeletePanel({ conn, onDeleted, onCancel }: { conn: Connection; onDeleted: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const cancelId = useId()
  // 默认把焦点放在“取消”上：误按回车不会删掉
  useEffect(() => document.getElementById(cancelId)?.focus(), [cancelId])

  const remove = async () => {
    setBusy(true)
    try {
      await aiApi.remove(conn.id)
      onDeleted()
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('没删成功，稍后再试', 'unknown'))
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3" role="group" aria-label={`删除 ${conn.name}`}>
      <p className="text-[14px] text-ink-2">
        删除“{conn.name}”？这个 Key 会从服务器上彻底删掉，不能恢复。
        {conn.isDefault && ' 它是默认连接，删掉后会由另一个启用中的连接接替。'}
      </p>
      {error && <ErrorNote message={error.message} />}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={remove}
          disabled={busy}
          className="inline-flex h-8 items-center gap-2 rounded-lg bg-danger px-3 text-[13px] font-medium text-white hover:bg-danger-hover disabled:opacity-45 touch:h-11 touch:px-4"
        >
          {busy ? <Spinner /> : <Trash2 size={14} aria-hidden />}
          删除
        </button>
        <Button id={cancelId} type="button" size="sm" onClick={onCancel} disabled={busy}>
          取消
        </Button>
      </div>
    </div>
  )
}
