import { useState } from 'react'
import { Shapes } from 'lucide-react'
import type { Task } from '../data/types'
import { useApp } from '../state/store'
import { classify, FAMILIES, FAMILY_LABEL, SOURCE_LABEL } from './category'
import { taskOverride } from './rounds'
import type { FamilyOrUnknown } from './types'

/**
 * 事项详情里的“陪跑分类”（B09）：规划分类（求职、个人项目……）照旧决定规划页的分组，
 * 这里是陪跑按哪类事分开记历史。改了默认只影响这件事现在和以后的轮次；以前的轮次要本人勾选才一起改。
 */
export function CoachCategoryRow({ task }: { task: Task }) {
  const { coach, showToast } = useApp()
  const [editing, setEditing] = useState(false)
  const override = taskOverride(coach.events, task.id)
  const cat = classify(task.title, task.category, override, coach.settings.classifier)
  const [pick, setPick] = useState<FamilyOrUnknown>(cat.family)
  const [alsoPast, setAlsoPast] = useState(false)
  const rounds = coach.rounds.filter((r) => r.task === task.id)
  const past = rounds.filter((r) => r.status !== 'open' && r.category.family !== pick)

  const save = () => {
    coach.fixCategory(task.id, pick, alsoPast ? past.map((r) => r.id) : [])
    setEditing(false)
    setAlsoPast(false)
    showToast(alsoPast && past.length ? `改成了“${FAMILY_LABEL[pick]}”，以前的 ${past.length} 轮也一起改了` : `改成了“${FAMILY_LABEL[pick]}”，从这一轮开始按它记`)
  }

  return (
    <div className="flex items-start gap-3">
      <dt className="flex min-h-6 w-[84px] shrink-0 items-center gap-1.5 text-muted">
        <Shapes size={15} aria-hidden />
        陪跑分类
      </dt>
      <dd className="min-h-6 min-w-0 text-ink">
        {!editing ? (
          <span className="flex flex-wrap items-center gap-x-3">
            <span>
              {FAMILY_LABEL[cat.family]}
              <span className="ml-1.5 text-[13px] text-muted">
                {SOURCE_LABEL[cat.source]}
                {rounds.length > 0 && ` · 陪跑 ${rounds.length} 轮`}
              </span>
            </span>
            <button
              onClick={() => {
                setPick(cat.family)
                setEditing(true)
              }}
              className="hit text-[13px] text-accent hover:underline"
            >
              改
            </button>
          </span>
        ) : (
          <span className="flex flex-col gap-2">
            <span className="flex flex-wrap items-center gap-2">
              <select
                autoFocus
                value={pick}
                onChange={(e) => setPick(e.target.value as FamilyOrUnknown)}
                aria-label="陪跑分类"
                className="h-9 rounded-lg border border-line-strong bg-surface px-2 text-[14px] outline-none focus:border-accent/60 touch:h-11"
              >
                {[...FAMILIES, 'unknown' as const].map((f) => (
                  <option key={f} value={f}>
                    {FAMILY_LABEL[f]}
                  </option>
                ))}
              </select>
              <button onClick={save} className="hit text-[13px] font-medium text-accent">
                好了
              </button>
              <button onClick={() => setEditing(false)} className="hit text-[13px] text-muted hover:text-ink">
                取消
              </button>
            </span>
            {past.length > 0 && (
              <label className="flex items-start gap-2 text-[13px] text-ink-2">
                <input type="checkbox" checked={alsoPast} onChange={(e) => setAlsoPast(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
                以前的 {past.length} 轮也改成“{FAMILY_LABEL[pick]}”（不勾就只影响这一轮和以后）
              </label>
            )}
            <span className="text-[12px] text-muted">只影响陪跑记录怎么分开记，不改规划里的分类“{task.category}”。</span>
          </span>
        )}
      </dd>
    </div>
  )
}
