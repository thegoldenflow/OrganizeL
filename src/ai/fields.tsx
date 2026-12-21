import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { IconButton, cx } from '../components/ui'

/** 设置页里输入框的统一外观（和应用里其他输入框一致） */
export const inputCls =
  'h-10 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 text-[14px] outline-none transition-[border-color,box-shadow] focus:border-accent/60 focus:ring-4 focus:ring-accent/10 disabled:bg-sunken disabled:text-muted touch:h-11'

/** 带标签和说明的一项。说明通过 aria-describedby 读给读屏软件 */
export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  children: (ids: { id: string; hintId?: string }) => ReactNode
}) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium text-ink-2">
        {label}
      </label>
      {children({ id, hintId })}
      {hint && (
        <p id={hintId} className="mt-1.5 text-[12px] leading-relaxed text-muted">
          {hint}
        </p>
      )}
    </div>
  )
}

/**
 * API Key 输入框：默认显示成圆点，可以切换成明文核对。
 * autoComplete="off"：不让浏览器把它当成网站密码记住、也不自动填进来。
 */
export function KeyInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <input
        {...rest}
        type={shown ? 'text' : 'password'}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        className={cx(inputCls, 'pr-11 font-mono text-[13px]', className)}
      />
      <IconButton
        label={shown ? '隐藏 Key' : '显示 Key'}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
        className="absolute right-0.5 top-1/2 -translate-y-1/2"
      >
        {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
      </IconButton>
    </div>
  )
}

/** 开关：读屏软件读作“开关，已打开 / 已关闭” */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-1.5 text-[13px] text-ink-2 disabled:opacity-45 touch:h-11"
    >
      <span
        aria-hidden
        className={cx(
          'relative inline-flex h-[22px] w-[38px] items-center rounded-full transition-colors',
          checked ? 'bg-accent' : 'bg-control/50 group-hover:bg-control/70',
        )}
      >
        <span className={cx('absolute h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
      </span>
      <span aria-hidden>{checked ? '启用' : '停用'}</span>
    </button>
  )
}

/** 错误提示：一句中文，厂商原文收在“详细信息”里 */
export function ErrorNote({ message, detail, className }: { message: string; detail?: string; className?: string }) {
  return (
    <div role="alert" className={cx('rounded-xl bg-amber-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-ink', className)}>
      <p>{message}</p>
      {detail && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[12px] font-medium">对方返回的原文</summary>
          <p className="wrap-anywhere mt-1 font-mono text-[12px]">{detail}</p>
        </details>
      )}
    </div>
  )
}
