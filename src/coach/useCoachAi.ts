import { useCallback, useEffect, useRef, useState } from 'react'
import type { Scope } from './types'
import type { HelpReason } from './modes'
import { aiUsable, fetchStatus, grantConsent, requestOf, revokeConsent, suggest, trusted, type AiKind, type AiResult, type AiStatus } from './ai'

/*
 * 陪跑里的 AI 建议在页面上的状态（整合 P5）：模型服务的状态、本人的发送许可、正在等的请求。
 *
 *   - 只有登录的普通账号会去问服务器；本机档案、演示账号一律用内置建议，不发任何请求。
 *   - 本人可以在“档案与数据”里关掉 AI 建议（F09 的回退）：关掉时取消正在等的请求，之后迟到的结果丢掉；
 *     关掉不撤回、也不恢复许可，许可只有本人点“以后都直接发送”才有。
 */

export interface CoachAiApi {
  status: AiStatus | null
  /** 能用（账号、服务可用、没关掉） */
  usable: boolean
  /** 已经允许直接发送（对得上现在的连接和地址） */
  trusted: boolean
  off: boolean
  setOff: (off: boolean) => void
  refresh: () => Promise<AiStatus | null>
  grant: () => Promise<boolean>
  revoke: () => Promise<boolean>
  /** 请一次建议。once：本人这一次点了“这次发送” */
  ask: (kind: AiKind, input: { task: string; title: string; reason?: HelpReason; current?: string }, once: boolean) => Promise<AiResult>
  /** 正在等哪件事的哪一种建议（`任务:种类`） */
  pending: string | null
  cancelAll: () => void
}

export function useCoachAi(o: { scope: Scope; off: boolean; setOff: (off: boolean) => void }): CoachAiApi {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const controllers = useRef(new Set<AbortController>())
  const offRef = useRef(o.off)
  offRef.current = o.off

  const refresh = useCallback(async () => {
    if (o.scope !== 'account') return null
    const s = await fetchStatus()
    setStatus(s)
    return s
  }, [o.scope])

  // 打开页面时问一次；窗口回到前台时再问（最多 30 秒一次）：连接可能刚在“AI 模型”里加了、换了、停用了
  const lastAt = useRef(0)
  useEffect(() => {
    void refresh()
    lastAt.current = Date.now()
    const onFocus = () => {
      if (Date.now() - lastAt.current < 30_000) return
      lastAt.current = Date.now()
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const cancelAll = useCallback(() => {
    for (const c of controllers.current) c.abort()
    controllers.current.clear()
    setPending(null)
  }, [])

  // 关掉 AI 建议：正在等的请求一并取消
  useEffect(() => {
    if (o.off) cancelAll()
  }, [o.off, cancelAll])

  const ask = useCallback<CoachAiApi['ask']>(
    async (kind, input, once) => {
      const s = status
      if (offRef.current) return { ok: false, why: 'off' }
      if (!aiUsable({ scope: o.scope, status: s, off: false }) || !s?.conn) return { ok: false, why: 'not_ready' }
      const ctl = new AbortController()
      controllers.current.add(ctl)
      const key = `${input.task}:${kind}`
      setPending(key)
      const body = requestOf(kind, { title: input.title, reason: input.reason, current: input.current, conn: s.conn.id, dest: s.conn.dest, once })
      const r = await suggest(body, { signal: ctl.signal, online: typeof navigator === 'undefined' ? true : navigator.onLine })
      controllers.current.delete(ctl)
      setPending((p) => (p === key ? null : p))
      // 关掉之后才回来的结果不用
      if (offRef.current) return { ok: false, why: 'off' }
      if (!r.ok && (r.why === 'stale' || r.why === 'required')) setStatus(r.status ?? (await fetchStatus()))
      return r
    },
    [status, o.scope],
  )

  const grant = useCallback(async () => {
    if (!status) return false
    const next = await grantConsent(status)
    if (next) setStatus(next)
    return trusted(next)
  }, [status])

  const revoke = useCallback(async () => {
    const ok = await revokeConsent()
    await refresh()
    return ok
  }, [refresh])

  return {
    status,
    usable: aiUsable({ scope: o.scope, status, off: o.off }),
    trusted: trusted(status),
    off: o.off,
    setOff: o.setOff,
    refresh,
    grant,
    revoke,
    ask,
    pending,
    cancelAll,
  }
}
