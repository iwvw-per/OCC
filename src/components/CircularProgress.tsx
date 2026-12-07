// ============================================
// CircularProgress - 环形进度指示器
// ============================================

interface CircularProgressProps {
  /** 进度值 0-1 */
  progress: number
  /** 整体尺寸 (px) */
  size: number
  /** 描边宽度，默认 3 */
  strokeWidth?: number
  /** 轨道 className（通过 text-xxx 控制颜色） */
  trackClassName?: string
  /** 进度弧 className */
  progressClassName?: string
  /** SVG 外层 className */
  className?: string
}

export function CircularProgress({
  progress,
  size,
  strokeWidth = 3,
  trackClassName = 'text-text-500/30',
  progressClassName = 'text-accent-main-100',
  className = '',
}: CircularProgressProps) {
  // 2× 坐标空间 + 四周留 1 单位（0.5px）抗锯齿余量 + geometricPrecision，
  // 避免 16px 小圆环的上下左右切点被 viewBox 裁平产生锯齿。
  const vb = size * 2
  const sw = strokeWidth * 2
  const r = (vb - sw) / 2 - 1
  const c = 2 * Math.PI * r
  const clamped = Math.min(Math.max(progress, 0), 1)
  const offset = c * (1 - clamped)

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${vb} ${vb}`}
      shapeRendering="geometricPrecision"
      className={`-rotate-90 ${className}`}
      aria-hidden="true"
    >
      <circle
        cx={vb / 2}
        cy={vb / 2}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={sw}
        className={trackClassName}
      />
      {clamped > 0 && (
        <circle
          cx={vb / 2}
          cy={vb / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          className={`transition-all duration-500 ease-out ${progressClassName}`}
        />
      )}
    </svg>
  )
}
