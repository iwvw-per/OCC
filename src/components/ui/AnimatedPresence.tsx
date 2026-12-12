import { useEffect, useState } from 'react'
import { useDelayedRender } from '../../hooks/useDelayedRender'

export function AnimatedPresence({
  show,
  children,
  className,
}: {
  show: boolean
  children: React.ReactNode
  className?: string
}) {
  const [isVisible, setIsVisible] = useState(false)
  const shouldRender = useDelayedRender(show, 200)

  useEffect(() => {
    let frameId: number | null = null

    if (shouldRender && show) {
      frameId = requestAnimationFrame(() => {
        requestAnimationFrame(() => setIsVisible(true))
      })
    } else {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
      })
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [show, shouldRender])

  if (!shouldRender) return null

  return (
    <div
      className={className}
      style={{
        transition: 'opacity 200ms ease-out, transform 200ms cubic-bezier(0.34, 1.15, 0.64, 1)',
        opacity: isVisible ? 1 : 0,
        transform: isVisible ? 'scale(1)' : 'scale(0.9)',
      }}
    >
      {children}
    </div>
  )
}

/**
 * ExpandableSection - 平滑高度展开动画
 *
 * 只过渡 `grid-template-rows`（不叠加 `opacity` / `margin`）：
 * 1. `opacity: 0 → 1` 会在动画结束瞬间销毁 GPU 合成层，导致文字在次像素/灰度抗锯齿之间切换产生抖动；
 * 2. 外层 `margin` 过渡会让内容区在展开过程中产生小数像素纵向位移。
 */
export function ExpandableSection({
  show,
  children,
  className = '',
}: {
  show: boolean
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        show ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
      } ${className}`}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  )
}
