import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, ExternalLink } from 'lucide-react'
import { Button, Spinner, cx } from '../components/ui'
import { ApiError, aiApi, type Connection, type ProviderKind, type Providers } from './api'
import { ErrorNote, Field, KeyInput, inputCls } from './fields'

/*
 * 添加一个连接：选厂商 → （兼容接口选预置厂商 / 填地址）→ 填 Key → 保存并测试。
 * 保存成功后表单关掉，测试结果显示在新的连接卡片上。
 */

export interface Created {
  connection: Connection
  /** 测试结果：ok 或者失败的提示 */
  test: { ok: true; count: number } | { ok: false; message: string }
}

export function ConnectionForm({ providers, onDone, onCancel }: { providers: Providers; onDone: (r: Created) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<ProviderKind>('anthropic')
  const [preset, setPreset] = useState('qwen')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [name, setName] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const firstRadio = useRef<HTMLInputElement>(null)
  const legendId = useId()

  useEffect(() => {
    firstRadio.current?.focus()
  }, [])

  const info = providers.kinds.find((k) => k.kind === kind)!
  const compat = kind === 'openai_compatible'
  const p = compat ? providers.presets.find((x) => x.id === preset) : undefined
  const keyOptional = !!p?.keyOptional
  const keyUrl = compat ? p?.keyUrl : info.keyUrl
  const providerName = compat ? (p?.label ?? '兼容接口') : info.label
  const masterMissing = !providers.masterKey.ok

  const pickKind = (k: ProviderKind) => {
    setKind(k)
    setError(null)
    if (k === 'openai_compatible') setBaseUrl(providers.presets.find((x) => x.id === preset)?.baseUrl ?? '')
    else {
      setBaseUrl('')
      setAdvanced(false)
    }
  }
  const pickPreset = (id: string) => {
    setPreset(id)
    setBaseUrl(providers.presets.find((x) => x.id === id)?.baseUrl ?? '')
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError(null)
    setBusy('save')
    let conn: Connection
    try {
      conn = await aiApi.create({
        kind,
        preset: compat ? preset : undefined,
        name: name.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
      })
    } catch (err) {
      setBusy(null)
      setError(err instanceof ApiError ? err : new ApiError('保存失败，稍后再试', 'unknown'))
      return
    }
    // 保存成功后表单里的 Key 立刻清掉，不在页面上多留
    setApiKey('')
    setBusy('test')
    try {
      const t = await aiApi.test(conn.id)
      onDone({ connection: t.connection, test: { ok: true, count: t.count } })
    } catch (err) {
      const e2 = err instanceof ApiError ? err : new ApiError('测试失败', 'unknown')
      onDone({ connection: e2.connection ?? conn, test: { ok: false, message: e2.message } })
    }
  }

  return (
    <form onSubmit={submit} className="card animate-rise p-4 sm:p-5" aria-label="添加 AI 连接">
      <h2 className="text-[15px] font-semibold">添加连接</h2>

      <fieldset className="mt-3" aria-labelledby={legendId}>
        <legend id={legendId} className="mb-2 text-[13px] font-medium text-ink-2">
          厂商
        </legend>
        <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 sm:grid-cols-3">
          {providers.kinds.map((k, i) => (
            <label
              key={k.kind}
              className={cx(
                'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-[14px] transition-colors has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/15',
                kind === k.kind ? 'border-accent/40 bg-accent-softer font-medium text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong',
              )}
            >
              <input
                ref={i === 0 ? firstRadio : undefined}
                type="radio"
                name="ai-kind"
                value={k.kind}
                checked={kind === k.kind}
                onChange={() => pickKind(k.kind)}
                className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
              />
              {k.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {compat && (
          <Field label="预置厂商" hint={p?.note}>
            {({ id, hintId }) => (
              <select id={id} aria-describedby={hintId} value={preset} onChange={(e) => pickPreset(e.target.value)} className={cx(inputCls, 'pr-8')}>
                {providers.presets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {compat && (
          <Field label="接口地址（base URL）" hint="填到 /v1 这一级，不要带 /chat/completions">
            {({ id, hintId }) => (
              <input
                id={id}
                aria-describedby={hintId}
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                inputMode="url"
                spellCheck={false}
                className={cx(inputCls, 'font-mono text-[13px]')}
              />
            )}
          </Field>
        )}

        <Field
          label={keyOptional ? 'API Key（可不填）' : 'API Key'}
          hint={
            <>
              加密后存在服务器上，之后页面上只显示末尾 4 位。
              {keyUrl && (
                <>
                  {' '}
                  <a href={keyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                    去 {providerName} 创建 Key
                    <ExternalLink size={11} aria-hidden />
                    <span className="sr-only">（在新窗口打开）</span>
                  </a>
                </>
              )}
            </>
          }
        >
          {({ id, hintId }) => (
            <KeyInput
              id={id}
              aria-describedby={hintId}
              required={!keyOptional}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={info.keyHint}
              disabled={masterMissing && !keyOptional}
            />
          )}
        </Field>

        <Field label="名称（可不填）" hint="同一家有多个 Key 时，用名称区分">
          {({ id, hintId }) => (
            <input id={id} aria-describedby={hintId} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={providerName.replace(/（.*）$/, '')} className={inputCls} />
          )}
        </Field>
      </div>

      {!compat && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setAdvanced((v) => !v)}
            aria-expanded={advanced}
            aria-controls="ai-advanced"
            className="inline-flex min-h-9 items-center gap-1 rounded-lg text-[13px] font-medium text-ink-2 hover:text-ink touch:min-h-11"
          >
            <ChevronDown size={15} aria-hidden className={cx('transition-transform', advanced && 'rotate-180')} />
            使用中转地址（高级）
          </button>
          {advanced && (
            <div id="ai-advanced" className="mt-2 max-w-[460px]">
              <Field label="接口地址" hint={`留空就用官方地址 ${info.baseUrl}。只填你信任的地址：Key 会发给它`}>
                {({ id, hintId }) => (
                  <input
                    id={id}
                    aria-describedby={hintId}
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={info.baseUrl}
                    inputMode="url"
                    spellCheck={false}
                    className={cx(inputCls, 'font-mono text-[13px]')}
                  />
                )}
              </Field>
            </div>
          )}
        </div>
      )}

      {error && <ErrorNote message={error.message} detail={error.detail} className="mt-4" />}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={!!busy || (masterMissing && !keyOptional)} icon={busy ? <Spinner /> : undefined}>
          {busy === 'save' ? '正在保存…' : busy === 'test' ? '正在测试连接…' : '保存并测试'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={!!busy}>
          取消
        </Button>
      </div>
    </form>
  )
}
