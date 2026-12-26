import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AppState } from '../data/types'
import { currentIdentity, currentUser, storageKey } from '../lib/account'
import { timeZone } from '../lib/dates'
import type { Action } from '../state/reducer'
import type { InputKind } from './evidence'
import { CoachLog, type KV } from './log'
import { CoachRecorder, readSettings, writeSettings, type CoachSettings } from './recorder'
import { CoachUploader, deleteRemoteEvents, fetchPrefs, savePrefs, type CoachPrefs, type UploadStatus } from './upload'
import type { CoachEvent, FamilyOrUnknown, Identity, Round } from './types'
import type { CohortModel } from './cohort'
import { readCohort, writeCohort } from './cohortStore'

/*
 * 把陪跑记录接进页面（store.tsx 里调用一次）：建这个页面的记录器、心跳、关页面时收尾、
 * 别的窗口写了就刷新，账号打开同步时上传。
 */

const HEARTBEAT_MS = 20_000
const UPLOAD_DEBOUNCE_MS = 2000

const randomPage = () => {
  const b = new Uint8Array(6)
  crypto.getRandomValues(b)
  return `p${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`
}

export interface CoachApi {
  identity: Identity
  recorder: CoachRecorder
  /** 记录变了就加 1：用它的组件会跟着重新渲染 */
  version: number
  rounds: Round[]
  events: CoachEvent[]
  settings: CoachSettings
  setSettings: (s: Partial<CoachSettings>) => void
  /** P6：本人导入的群体包（默认没有）。null 表示只用个人模型 */
  cohort: CohortModel | null
  /** P6：保存群体包；传 null 是“停用并移除”：之后的新决定没有群体贡献，个人记录和已有的决策快照都不动（I04） */
  setCohort: (m: CohortModel | null) => void
  /** 账号的同步设置（本机档案、演示账号是 null） */
  prefs: CoachPrefs | null
  upload: UploadStatus | null
  /** 打开或关掉同步到账号；includeEarlier：打开同步之前就在这台设备上的轮次也上传 */
  setSync: (on: boolean, includeEarlier?: boolean) => Promise<void>
  /** 这些事件允许上传吗（打开同步之后的轮次；或者本人选了也上传以前的） */
  uploadable: (e: CoachEvent) => boolean
  input: (taskId: string, target: string, kind: InputKind, value: string) => void
  prime: (taskId: string, target: string, value: string) => void
  report: (taskId: string) => boolean
  fixCategory: (taskId: string, family: FamilyOrUnknown, history?: string[]) => void
  /** 回顾里的更正（P3）：返回写下的那条事件的编号 */
  review: CoachRecorder['review']
  /** 派发一个操作后调用：返回被另一个窗口占着、这里没开轮的那件事 */
  onAction: (prev: AppState, a: Action, next: AppState) => string | undefined
  /** 清空这个身份在这台设备上的陪跑记录 */
  clearLocal: () => void
  /** 删掉账号里同步过的陪跑记录（只有账号） */
  clearRemote: () => Promise<number>
  /** 页面要离开（退出登录、切换档案）：结束这个页面里的轮次 */
  closePage: () => void
  /** 退出登录前：能同步的先发上去 */
  flushUpload: () => Promise<void>
  /**
   * 退出登录时：这台设备上的陪跑记录都已经存进账号的话，从本机删掉（公用电脑上不留下这个账号的记录）；
   * 还有没同步的（包括没打开同步的）就留着，下次登录同一个账号时还在。返回删了没有
   */
  dropIfSynced: () => boolean
}

export function useCoach(opts: { onWriteFail: () => void }): CoachApi {
  const identity = useMemo(() => currentIdentity(), [])
  const settingsKey = useMemo(() => storageKey('coach-settings'), [])
  const kv = localStorage as KV
  const [settings, setSettingsState] = useState<CoachSettings>(() => readSettings(kv, settingsKey))
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const cohortKey = useMemo(() => storageKey('cohort'), [])
  const [cohort, setCohortState] = useState<CohortModel | null>(() => readCohort(kv, cohortKey))
  const setCohort = useCallback(
    (m: CohortModel | null) => {
      if (m) writeCohort(kv, cohortKey, m)
      else kv.removeItem(cohortKey)
      setCohortState(m)
    },
    [kv, cohortKey],
  )
  const [prefs, setPrefs] = useState<CoachPrefs | null>(null)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const failRef = useRef(opts.onWriteFail)
  failRef.current = opts.onWriteFail

  const recorderRef = useRef<CoachRecorder | null>(null)
  recorderRef.current ??= new CoachRecorder({
    log: new CoachLog(kv, storageKey('coach'), randomPage()),
    identity,
    clock: { now: () => new Date(), mono: () => performance.now() },
    settings: () => settingsRef.current,
    // 账号打开了同步、这台设备也知道了（syncFrom 有值）：现在开始的轮次可以上传
    syncNow: () => identity.scope === 'account' && !!prefsRef.current?.sync && !!settingsRef.current.syncFrom,
    tz: timeZone(),
    onWriteFail: () => failRef.current(),
  })
  const recorder = recorderRef.current
  const version = useSyncExternalStore(recorder.subscribe, recorder.getVersion)

  const setSettings = useCallback(
    (patch: Partial<CoachSettings>) => {
      const next = { ...settingsRef.current, ...patch }
      settingsRef.current = next
      writeSettings(kv, settingsKey, next)
      setSettingsState(next)
    },
    [kv, settingsKey],
  )

  const uploadable = useCallback(
    (e: CoachEvent) => {
      const s = settingsRef.current
      if (!s.syncFrom) return false
      if (s.includeEarlier) return true
      if (e.type === 'category_fix') return e.at >= s.syncFrom
      return recorder.rounds().find((r) => r.id === e.round)?.sync === true
    },
    [recorder],
  )

  const uploaderRef = useRef<CoachUploader | null>(null)
  if (identity.scope === 'account' && !uploaderRef.current) {
    uploaderRef.current = new CoachUploader(recorder.log, currentUser().id, uploadable)
  }
  const [upload, setUpload] = useState<UploadStatus | null>(null)
  const uploadTimer = useRef<number | undefined>(undefined)

  const flushUpload = useCallback(async () => {
    const u = uploaderRef.current
    if (!u || !prefsRef.current?.sync) return
    setUpload(await u.flush())
    recorder.touch()
  }, [recorder])

  const scheduleUpload = useCallback(() => {
    window.clearTimeout(uploadTimer.current)
    uploadTimer.current = window.setTimeout(() => void flushUpload(), UPLOAD_DEBOUNCE_MS)
  }, [flushUpload])

  // 账号：打开时问一下同步设置；已经打开同步的话，取回别的设备同步上来的，再把这台设备的发上去
  useEffect(() => {
    if (identity.scope !== 'account') return
    let cancelled = false
    void fetchPrefs().then(async (p) => {
      if (cancelled || !p) return
      prefsRef.current = p
      setPrefs(p)
      if (p.sync) {
        // 别的设备打开过同步：这台设备从现在开始的轮次也同步；之前的仍然只在本机，要本人另外选
        if (!settingsRef.current.syncFrom) setSettings({ syncFrom: new Date().toISOString() })
        if ((await uploaderRef.current?.pull()) ?? 0) recorder.touch()
        void flushUpload()
      }
    })
    const onOnline = () => void flushUpload()
    window.addEventListener('online', onOnline)
    return () => {
      cancelled = true
      window.removeEventListener('online', onOnline)
    }
  }, [identity.scope, recorder, setSettings, flushUpload])

  // 心跳、接手已经关掉的页面留下的记录、结束很久没动静的轮次；别的窗口写了就刷新；关页面时收尾
  useEffect(() => {
    const log = recorder.log
    log.heartbeat()
    log.compact()
    recorder.sweep()
    const timer = window.setInterval(() => {
      if (recorder.isClosed) return
      log.heartbeat()
      recorder.endIdle()
      log.compact()
      recorder.sweep()
    }, HEARTBEAT_MS)
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith(`${log.base}-`)) recorder.touch()
    }
    const onHide = () => recorder.closePage()
    const onShow = (e: PageTransitionEvent) => {
      // 从浏览器缓存里回到这一页：这一页的轮次关页面时已经结束了，重新报到
      if (!e.persisted) return
      recorder.reopen()
      log.heartbeat()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('pageshow', onShow)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('pageshow', onShow)
    }
  }, [recorder])

  const afterWrite = useCallback(() => {
    if (prefsRef.current?.sync) scheduleUpload()
  }, [scheduleUpload])

  const setSync = useCallback(
    async (on: boolean, includeEarlier = false) => {
      const p = await savePrefs(on)
      prefsRef.current = p
      setPrefs(p)
      if (on) {
        setSettings({ syncFrom: settingsRef.current.syncFrom ?? new Date().toISOString(), includeEarlier: includeEarlier || settingsRef.current.includeEarlier })
        await flushUpload()
      }
    },
    [setSettings, flushUpload],
  )

  const rounds = useMemo(() => recorder.rounds(), [recorder, version])
  const events = useMemo(() => recorder.events(), [recorder, version])

  return useMemo<CoachApi>(
    () => ({
    identity,
    recorder,
    version,
    rounds,
    events,
    settings,
    setSettings,
    cohort,
    setCohort,
    prefs,
    upload,
    setSync,
    uploadable,
    input: (taskId, target, kind, value) => {
      recorder.input(taskId, target, kind, value)
      afterWrite()
    },
    prime: (taskId, target, value) => recorder.prime(taskId, target, value),
    report: (taskId) => {
      const ok = recorder.report(taskId)
      afterWrite()
      return ok
    },
    fixCategory: (taskId, family, history) => {
      recorder.fixCategory(taskId, family, history)
      afterWrite()
    },
    review: (round, type, data, corrects) => {
      const id = recorder.review(round, type, data, corrects)
      afterWrite()
      return id
    },
    onAction: (prev, a, next) => {
      const blocked = recorder.onAction(prev, a, next)
      afterWrite()
      return blocked
    },
    clearLocal: () => {
      recorder.log.clear()
      recorder.reset()
    },
    clearRemote: async () => {
      if (identity.scope !== 'account') return 0
      const n = await deleteRemoteEvents(currentUser().id)
      recorder.touch()
      return n
    },
    closePage: () => recorder.closePage(),
    flushUpload,
    dropIfSynced: () => {
      const acked = recorder.log.acked()
      const all = recorder.log.all()
      if (!all.every((e) => acked.has(e.id))) return false
      recorder.log.clear()
      return true
    },
    }),
    [identity, recorder, version, rounds, events, settings, setSettings, cohort, setCohort, prefs, upload, setSync, uploadable, afterWrite, flushUpload],
  )
}
