import { useState } from 'react'
import { useNow } from '../../hooks/useNow'
import { Spinner, type SpinnerSize, type SpinnerVariant } from './Spinner'
import { cn } from '../../utils/cn'

interface LoadingStateProps {
  label?: string
  /** 起始时间戳（ms）。不传则从本组件挂载时刻起算 */
  startedAt?: number
  /** 是否显示已耗时 */
  showElapsed?: boolean
  size?: SpinnerSize
  /** 加载指示器变体，默认 pixel */
  variant?: SpinnerVariant
  /** 竖向排列（大块加载）/ 横向排列（行内加载） */
  layout?: 'row' | 'column'
  className?: string
}

function formatElapsed(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 1000)}s`
}

export function LoadingState({
  label,
  startedAt,
  showElapsed = true,
  size = 'lg',
  variant = 'spark',
  layout = 'column',
  className,
}: LoadingStateProps) {
  // 挂载时刻只取一次；与 useNow 的惰性初始化同源，避免在渲染期直接读时钟
  const [mountAt] = useState(() => Date.now())
  const origin = startedAt ?? mountAt

  const now = useNow(200, showElapsed)
  const elapsed = showElapsed ? formatElapsed(Math.max(0, now - origin)) : null
  const isColumn = layout === 'column'

  return (
    <div
      aria-busy="true"
      className={cn(
        'flex items-center text-text-400',
        isColumn ? 'flex-col gap-3' : 'flex-row gap-2',
        className,
      )}
    >
      <Spinner size={size} tone="accent" variant={variant} />
      {(label || elapsed) && (
        <span
          className={cn(
            'flex items-baseline',
            isColumn ? 'flex-col items-center gap-1' : 'gap-2 text-ui-xs text-text-300',
          )}
        >
          {label && (
            <span className={cn(isColumn && 'text-ui-sm font-medium tracking-tight text-text-200')}>
              {label}
            </span>
          )}
          {elapsed && (
            <span className="font-mono tabular-nums text-[11px] leading-none text-text-400">{elapsed}</span>
          )}
        </span>
      )}
    </div>
  )
}
