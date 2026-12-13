import { forwardRef, useId } from 'react'
import { LoaderCircle } from 'lucide-react'
import { cn } from '../../utils/cn'

export type SpinnerSize = 'xs' | 'sm' | 'md' | 'lg'
export type SpinnerTone = 'muted' | 'accent' | 'current'
export type SpinnerVariant = 'ring' | 'spark'

const sizeMap: Record<SpinnerSize, number> = {
  xs: 10,
  sm: 12,
  md: 14,
  lg: 20,
}

/** spark 矢量加载器与消息流/侧栏文字行对齐的像素尺寸 */
const sparkSizeBySize: Record<SpinnerSize, number> = {
  xs: 16,
  sm: 18,
  md: 20,
  lg: 28,
}

const toneStyles: Record<SpinnerTone, string> = {
  muted: 'text-text-400',
  accent: 'text-accent-main-100',
  current: '',
}

interface SpinnerProps extends Omit<React.SVGProps<SVGSVGElement>, 'children'> {
  size?: SpinnerSize
  tone?: SpinnerTone
  /** ring（默认圆环）/ spark（矢量旋转弧 + 星芒） */
  variant?: SpinnerVariant
  className?: string
}

export const Spinner = forwardRef<SVGSVGElement, SpinnerProps>(
  ({ size = 'md', tone = 'muted', variant = 'ring', className, ...props }, ref) => {
    if (variant === 'ring') {
      return (
        <LoaderCircle
          ref={ref}
          size={sizeMap[size]}
          aria-hidden="true"
          className={cn('animate-spin shrink-0', toneStyles[tone], className)}
          {...(props as React.ComponentProps<typeof LoaderCircle>)}
        />
      )
    }

    return (
      <span
        aria-hidden="true"
        data-loader-variant={variant}
        className={cn('inline-flex shrink-0 items-center justify-center', toneStyles[tone], className)}
      >
        <SparkSpinner size={sparkSizeBySize[size]} />
      </span>
    )
  },
)
Spinner.displayName = 'Spinner'

/** 围绕 (12, 12) 半径 9.5 的 3 段 120° 对称 72° 拖尾弧（尾端 → 前端，顺时针） */
const SPARK_TRIPLE_ARCS = [
  { x1: 14.94, y1: 2.96, x2: 21.5, y2: 12 },
  { x1: 18.36, y1: 19.06, x2: 7.25, y2: 20.23 },
  { x1: 2.71, y1: 13.98, x2: 7.25, y2: 3.77 },
] as const

function SparkSpinner({ size }: { size: number }) {
  const id = useId()
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="block shrink-0">
      <defs>
        {SPARK_TRIPLE_ARCS.map((arc, index) => (
          <linearGradient
            key={index}
            id={`${id}-${index}`}
            x1={arc.x1}
            y1={arc.y1}
            x2={arc.x2}
            y2={arc.y2}
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="currentColor" stopOpacity="0" />
            <stop offset="45%" stopColor="currentColor" stopOpacity="0.45" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
          </linearGradient>
        ))}
      </defs>
      <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1.6" />
      <g className="loader-spark-arc">
        {SPARK_TRIPLE_ARCS.map((arc, index) => (
          <path
            key={index}
            d={`M${arc.x1} ${arc.y1}A9.5 9.5 0 0 1 ${arc.x2} ${arc.y2}`}
            stroke={`url(#${id}-${index})`}
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        ))}
      </g>
      <path
        d="M12 6.8L13.35 10.65L17.2 12L13.35 13.35L12 17.2L10.65 13.35L6.8 12L10.65 10.65Z"
        fill="currentColor"
        className="loader-spark-core"
      />
    </svg>
  )
}
