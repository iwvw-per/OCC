import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { LAYER_POPUP } from '../../constants/layers'
import { cn } from '../../utils/cn'

const SHEET_EXIT_MS = 200
const SWIPE_CLOSE_THRESHOLD_PX = 72
const SWIPE_VELOCITY_THRESHOLD = 0.45
const UPWARD_RUBBER_BAND_FACTOR = 0.14
const UPWARD_RUBBER_BAND_MAX_PX = 18
const IOS_SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'

export interface BottomSheetProps {
  isOpen: boolean
  onClose?: () => void
  zIndex?: number
  className?: string
  /** 面板容器 ref（供调用方做点击外部判定） */
  sheetRef?: React.RefObject<HTMLDivElement | null>
  ariaLabel?: string
  children: ReactNode
}

/**
 * 移动端原生感底部抽屉（Bottom Sheet）：
 * - 从屏幕底部滑入，支持顶部拖拽条下滑关闭；
 * - 带柔和半透明遮罩与安全区底部留白；
 * - 供 DropdownMenu / Popover 在移动端自动降级使用，替代桌面端悬空浮层。
 */
export function BottomSheet({
  isOpen,
  onClose,
  zIndex = LAYER_POPUP,
  className,
  sheetRef,
  ariaLabel,
  children,
}: BottomSheetProps) {
  const shouldRender = useDelayedRender(isOpen, SHEET_EXIT_MS)
  const [isVisible, setIsVisible] = useState(false)
  const [dragY, setDragY] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const startYRef = useRef<number | null>(null)
  const lastYRef = useRef(0)
  const lastTimeRef = useRef(0)
  const velocityYRef = useRef(0)
  const dragYRef = useRef(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragFromBodyRef = useRef(false)

  useEffect(() => {
    let frameId: number | null = null
    if (shouldRender && isOpen) {
      frameId = requestAnimationFrame(() => setIsVisible(true))
    } else {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
        setDragY(0)
        setIsDragging(false)
      })
    }
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [shouldRender, isOpen])

  const beginDrag = useCallback((clientY: number, fromBody: boolean) => {
    startYRef.current = clientY
    lastYRef.current = clientY
    lastTimeRef.current = performance.now()
    velocityYRef.current = 0
    dragYRef.current = 0
    dragFromBodyRef.current = fromBody
    if (!fromBody) setIsDragging(true)
  }, [])

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      beginDrag(e.touches[0].clientY, false)
    },
    [beginDrag],
  )

  const handleBodyTouchStart = useCallback(
    (e: React.TouchEvent) => {
      const body = bodyRef.current
      if (!body || body.scrollTop > 0) return
      beginDrag(e.touches[0].clientY, true)
    },
    [beginDrag],
  )

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (startYRef.current === null) return
    const clientY = e.touches[0].clientY
    const rawDelta = clientY - startYRef.current

    if (dragFromBodyRef.current) {
      const body = bodyRef.current
      if (rawDelta <= 0 || (body && body.scrollTop > 0)) {
        // 向上滚动内容时放权给原生滚动
        if (dragYRef.current === 0) {
          startYRef.current = null
          dragFromBodyRef.current = false
          return
        }
      }
      if (!isDragging && rawDelta < 8) return
      if (!isDragging) setIsDragging(true)
    }

    const now = performance.now()
    const dt = now - lastTimeRef.current
    if (dt > 0) {
      velocityYRef.current = (clientY - lastYRef.current) / dt
    }
    lastYRef.current = clientY
    lastTimeRef.current = now

    const nextDragY =
      rawDelta >= 0
        ? rawDelta
        : Math.max(-UPWARD_RUBBER_BAND_MAX_PX, rawDelta * UPWARD_RUBBER_BAND_FACTOR)
    dragYRef.current = nextDragY
    setDragY(nextDragY)
  }, [isDragging])

  const handleTouchEnd = useCallback(() => {
    if (startYRef.current === null) return
    const shouldClose =
      dragYRef.current >= SWIPE_CLOSE_THRESHOLD_PX ||
      (dragYRef.current >= 24 && velocityYRef.current >= SWIPE_VELOCITY_THRESHOLD)
    startYRef.current = null
    dragFromBodyRef.current = false
    dragYRef.current = 0
    velocityYRef.current = 0
    setIsDragging(false)
    setDragY(0)
    if (shouldClose) onClose?.()
  }, [onClose])

  if (!shouldRender) return null

  const translateY = isVisible ? `${dragY}px` : '100%'

  return createPortal(
    <div
      className="fixed inset-0 flex flex-col justify-end"
      style={{ zIndex, pointerEvents: isOpen ? 'auto' : 'none' }}
    >
      {/* Backdrop */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-[hsl(var(--always-black)/0.38)] backdrop-blur-[2px]"
        style={{
          opacity: isVisible ? Math.max(0.18, 1 - Math.max(0, dragY) / 280) : 0,
          transition: isDragging
            ? 'none'
            : isVisible
              ? `opacity 260ms ${IOS_SHEET_EASE}`
              : `opacity ${SHEET_EXIT_MS}ms ${IOS_SHEET_EASE}`,
        }}
      />

      {/* Sheet */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-bottom-sheet="true"
        data-overlay-state={isVisible ? 'open' : isOpen ? 'opening' : 'closed'}
        style={{
          transform: `translateY(${translateY})`,
          transition: isDragging
            ? 'none'
            : isVisible
              ? `transform 260ms ${IOS_SHEET_EASE}`
              : `transform ${SHEET_EXIT_MS}ms ${IOS_SHEET_EASE}`,
        }}
        className={cn(
          'relative z-10 flex max-h-[82dvh] w-full flex-col overflow-hidden',
          'rounded-t-2xl border-t border-popover-border bg-menu shadow-floating',
          'pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          className,
        )}
      >
        {/* Grabber handle */}
        <div
          data-sheet-handle
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          className="flex shrink-0 cursor-grab items-center justify-center pt-2.5 pb-1.5 touch-none active:cursor-grabbing"
        >
          <div className="h-1 w-9 rounded-full bg-text-400/35" />
        </div>

        <div
          ref={bodyRef}
          onTouchStart={handleBodyTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto custom-scrollbar overscroll-contain"
        >
          {children}
        </div>
      </div>
    </div>,
    document.body,
  )
}
