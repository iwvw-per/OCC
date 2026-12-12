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
  // 2× 坐标空间 + 四周留 1.5 单位抗锯齿余量；
  // 用 SVG 内部 transform="rotate(-90 ...)" 替代外层 CSS `-rotate-90`，
  // 避免 Chromium 在 1x/1.25x/1.5x 屏上把小圆环先光栅化再做 CSS 旋转重采样导致锯齿。
  const vb = size * 2
  const half = vb / 2
  const sw = strokeWidth * 2
  const r = Math.max(1, half - sw / 2 - 1.5)
  const c = 2 * Math.PI * r
  const clamped = Math.min(Math.max(progress, 0), 1)
  const offset = c * (1 - clamped)

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${vb} ${vb}`}
      overflow="visible"
      className={className}
      aria-hidden="true"
    >
      <circle
        cx={half}
        cy={half}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={sw}
        className={trackClassName}
      />
      {clamped > 0 && (
        <circle
          cx={half}
          cy={half}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${half} ${half})`}
          className={`transition-[stroke-dashoffset,color] duration-300 ease-out ${progressClassName}`}
        />
      )}
    </svg>
  )
}
