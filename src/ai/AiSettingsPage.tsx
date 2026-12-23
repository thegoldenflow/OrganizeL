import { useCallback, useEffect, useState } from 'react'
import { Bot, Plus, RefreshCcw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { Button, Empty } from '../components/ui'
import { useApp } from '../state/store'
import { ApiError, aiApi, type Connection, type Providers } from './api'
import { ConnectionCard } from './ConnectionCard'
import { ConnectionForm, type Created } from './ConnectionForm'
import { ErrorNote } from './fields'

/*
 * AI 模型设置：管理连接各家模型的 API Key。
 * 可以同时连多家、多个 Key；每个连接单独启用/停用、测试、看模型列表、试一试。
 * Key 只在服务器上（加密保存），浏览器拿到的只有末尾 4 位。
 */

export function AiSettingsPage() {
  const { showToast, announce } = useApp()
  const [providers, setProviders] = useState<Providers | null>(null)
  const [conns, setConns] = useState<Connection[] | null>(null)
  const [loadError, setLoadError] = useState<ApiError | null>(null)
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const [p, list] = await Promise.all([aiApi.providers(), aiApi.list()])
      setProviders(p)
      setConns(list)
    } catch (err) {
      setLoadError(err instanceof ApiError ? err : new ApiError('读取失败', 'unknown'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const replace = (c: Connection) => setConns((list) => list?.map((x) => (x.id === c.id ? c : x)) ?? null)

  const created = ({ connection, test }: Created) => {
    setAdding(false)
    setConns((list) => [...(list ?? []).filter((x) => x.id !== connection.id), connection])
    const text = test.ok ? `已添加“${connection.name}”，连接正常，拿到 ${test.count} 个模型` : `已添加“${connection.name}”，但测试没通过：${test.message}`
    showToast(test.ok ? `已添加“${connection.name}”，连接正常` : `已添加“${connection.name}”，测试没通过`)
    announce(text)
    // 焦点放到新卡片上，键盘用户接着就能选模型、试一试
    requestAnimationFrame(() => document.getElementById(`conn-${connection.id}`)?.focus())
  }

  const enabledCount = conns?.filter((c) => c.enabled).length ?? 0

  return (
    <div className="mx-auto w-full max-w-[820px]">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-[26px] font-semibold tracking-tight">AI 模型</h1>
          <p className="mt-1 text-[14px] leading-relaxed text-muted">连接各家模型的 API Key。可以同时连好几家，每个连接单独启用、测试、选模型。</p>
        </div>
        {/* 一个连接都没有时，下面的空状态里已经有“添加第一个连接”：这里不再放第二个 */}
        {providers && conns && conns.length > 0 && !adding && (
          <Button size="sm" variant="soft" icon={<Plus size={15} aria-hidden />} onClick={() => setAdding(true)}>
            添加连接
          </Button>
        )}
      </header>

      {loadError &&
        (loadError.code === 'permission' ? (
          // 演示账号：服务器不让用，重试也没用
          <ErrorNote message={loadError.message} />
        ) : (
          <div className="space-y-3">
            <ErrorNote message={`读取 AI 设置失败：${loadError.message}`} />
            <Button size="sm" icon={<RefreshCcw size={14} aria-hidden />} onClick={load}>
              重试
            </Button>
          </div>
        ))}

      {!loadError && (!providers || !conns) && (
        <div className="space-y-3" aria-busy="true" aria-label="正在读取">
          <div className="skeleton-line h-24 w-full" />
          <div className="skeleton-line h-24 w-full" />
        </div>
      )}

      {providers && conns && (
        <div className="space-y-4">
          {!providers.masterKey.ok && (
            <div role="status" className="flex gap-3 rounded-2xl border border-amber-soft bg-amber-soft/60 p-4 text-[13px] leading-relaxed text-amber-ink">
              <TriangleAlert size={18} aria-hidden className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="font-medium">{providers.masterKey.problem}</p>
                <p className="mt-1">
                  在服务器的 <code className="font-mono">.env</code> 里加一行 <code className="wrap-anywhere font-mono">AI_MASTER_KEY=至少 32 位的随机字符</code>
                  ，可以用 <code className="font-mono">openssl rand -base64 32</code> 生成。重启服务后刷新本页。主密钥用来加密保存的 Key，丢了就要把 Key 全部重填。
                </p>
              </div>
            </div>
          )}

          {adding && <ConnectionForm providers={providers} onDone={created} onCancel={() => setAdding(false)} />}

          {conns.length === 0 && !adding && (
            <Empty
              icon={<Bot size={24} />}
              title="还没有连接任何模型"
              hint="支持 Anthropic（Claude）、OpenAI、DeepSeek、Gemini，以及通义千问、Kimi、智谱、OpenRouter、本机 Ollama 等 OpenAI 兼容接口。"
              action={
                <Button size="sm" variant="primary" icon={<Plus size={15} aria-hidden />} onClick={() => setAdding(true)}>
                  添加第一个连接
                </Button>
              }
            />
          )}

          {conns.length > 0 && (
            <section aria-label={`已有的连接，${conns.length} 个，启用 ${enabledCount} 个`} className="space-y-3">
              {conns.map((c) => (
                <div key={c.id} id={`conn-${c.id}`} tabIndex={-1} className="rounded-[var(--radius-card)] outline-none focus-visible:ring-4 focus-visible:ring-accent/15">
                  <ConnectionCard
                    conn={c}
                    providers={providers}
                    onChange={replace}
                    onRemoved={(id) => {
                      setConns((list) => list?.filter((x) => x.id !== id) ?? null)
                      // 删掉的可能是默认连接，接班的那个要显示“默认”
                      void load()
                    }}
                    onReload={load}
                  />
                </div>
              ))}
            </section>
          )}

          <p className="flex items-start gap-2 px-1 pt-1 text-[12px] leading-relaxed text-muted">
            <ShieldCheck size={15} aria-hidden className="mt-0.5 shrink-0" />
            <span>
              Key 只保存在服务器上，用主密钥加密（AES-256-GCM）；调用模型也在服务器上完成，浏览器里拿不到 Key，页面上只显示末尾 4 位。
              这些连接全站共用：登录的普通账号都能用、都能管理；演示账号用不了。
            </span>
          </p>
        </div>
      )}
    </div>
  )
}
