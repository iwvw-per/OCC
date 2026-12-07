import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export const IOS_SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'
export const SHEET_CLOSE_THRESHOLD_PX = 72
export const SHEET_VELOCITY_THRESHOLD = 0.45
const UPWARD_RUBBER_BAND_FACTOR = 0.14
const UPWARD_RUBBER_BAND_MAX_PX = 18
const DRAG_LOCK_SLOP_PX = 6

/** 检查触摸起点到容器边界之间是否存在已向下滚动的容器（含边界自身） */
export function hasScrolledAncestor(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let node = target instanceof HTMLElement ? target : null
  while (node && node !== boundary) {
    if (node.scrollTop > 0) return true
    node = node.parentElement
  }
  return Boolean(boundary && boundary.scrollTop > 0)
}

export interface UseSheetDragDismissOptions {
  /** 是否启用移动端下滑关闭手势 */
  enabled: boolean
  /** 达到关闭阈值时触发 */
  onClose?: () => void
  /** 整个 sheet 面板容器（用于判定内嵌滚动区域是否已到顶） */
  containerRef: RefObject<HTMLElement | null>
  /** 顶部把手区域（从把手开始拖动始终立即接管） */
  handleRef?: RefObject<HTMLElement | null>
  /** 下拉超过该像素松手即关闭（默认 72） */
  closeThresholdPx?: number
  /** 快速轻甩关闭的速度阈值 px/ms（默认 0.45） */
  velocityThreshold?: number
  /** 可选透传原触摸回调 */
  onTouchStart?: (e: React.TouchEvent<HTMLDivElement>) => void
  onTouchMove?: (e: React.TouchEvent<HTMLDivElement>) => void
  onTouchEnd?: (e: React.TouchEvent<HTMLDivElement>) => void
  onTouchCancel?: (e: React.TouchEvent<HTMLDivElement>) => void
}

/**
 * 移动端底部弹窗（BottomSheet / Dialog / Popover）统一的下滑关闭手势状态机：
 * - 从顶部把手拖：立即跟手位移（支持向上轻拉阻尼回弹）；
 * - 从内容区拖：所有内嵌滚动容器都处于顶部（scrollTop === 0）且向下滑动时无缝接管，
 *   向上滚动或列表未到顶时放权给原生滚动；
 * - 松手时满足距离阈值或轻甩速度阈值即触发 onClose，否则平滑回弹；
 * - 统一处理 touchcancel 防止拖拽态残留。
 */
export function useSheetDragDismiss({
  enabled,
  onClose,
  containerRef,
  handleRef,
  closeThresholdPx = SHEET_CLOSE_THRESHOLD_PX,
  velocityThreshold = SHEET_VELOCITY_THRESHOLD,
  onTouchStart: externalTouchStart,
  onTouchMove: externalTouchMove,
  onTouchEnd: externalTouchEnd,
  onTouchCancel: externalTouchCancel,
}: UseSheetDragDismissOptions) {
  const startYRef = useRef<number | null>(null)
  const startXRef = useRef<number | null>(null)
  const lastYRef = useRef(0)
  const lastTimeRef = useRef(0)
  const velocityYRef = useRef(0)
  const dragYRef = useRef(0)
  const fromHandleRef = useRef(false)
  const draggingRef = useRef(false)
  const dismissResetTimerRef = useRef<number | null>(null)

  const [dragY, setDragY] = useState(0)
  const [isDragging, setIsDragging] = useState(false)

  const clearDismissResetTimer = useCallback(() => {
    if (dismissResetTimerRef.current !== null) {
      window.clearTimeout(dismissResetTimerRef.current)
      dismissResetTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      clearDismissResetTimer()
    }
    return clearDismissResetTimer
  }, [enabled, clearDismissResetTimer])

  const reset = useCallback(() => {
    clearDismissResetTimer()
    startYRef.current = null
    startXRef.current = null
    dragYRef.current = 0
    velocityYRef.current = 0
    fromHandleRef.current = false
    draggingRef.current = false
    setIsDragging(false)
    setDragY(0)
  }, [clearDismissResetTimer])

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      externalTouchStart?.(e)
      if (!enabled || e.touches.length !== 1) return
      const handle = handleRef?.current
      const fromHandle = Boolean(handle && handle.contains(e.target as Node))
      if (!fromHandle && hasScrolledAncestor(e.target, containerRef.current)) return

      clearDismissResetTimer()
      const y = e.touches[0].clientY
      startYRef.current = y
      startXRef.current = e.touches[0].clientX ?? 0
      lastYRef.current = y
      lastTimeRef.current = performance.now()
      velocityYRef.current = 0
      if (dragYRef.current !== 0) {
        dragYRef.current = 0
        setDragY(0)
      }
      fromHandleRef.current = fromHandle
      draggingRef.current = false
      setIsDragging(false)
    },
    [enabled, handleRef, containerRef, externalTouchStart, clearDismissResetTimer],
  )

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      externalTouchMove?.(e)
      if (!enabled || startYRef.current === null || startXRef.current === null || e.touches.length !== 1) return

      const y = e.touches[0].clientY
      const deltaY = y - startYRef.current
      const deltaX = Math.abs((e.touches[0].clientX ?? 0) - startXRef.current)

      if (!fromHandleRef.current && !draggingRef.current) {
        if (deltaY <= 0 || hasScrolledAncestor(e.target, containerRef.current)) {
          startYRef.current = null
          startXRef.current = null
          return
        }
      }

      const now = performance.now()
      const dt = now - lastTimeRef.current
      if (dt > 0) velocityYRef.current = (y - lastYRef.current) / dt
      lastYRef.current = y
      lastTimeRef.current = now

      if (draggingRef.current || (Math.abs(deltaY) > DRAG_LOCK_SLOP_PX && Math.abs(deltaY) > deltaX)) {
        if (!fromHandleRef.current && deltaY < 0) return
        draggingRef.current = true
        setIsDragging(true)
        const damped =
          deltaY >= 0 ? deltaY : Math.max(-UPWARD_RUBBER_BAND_MAX_PX, deltaY * UPWARD_RUBBER_BAND_FACTOR)
        dragYRef.current = damped
        setDragY(damped)
      }
    },
    [enabled, containerRef, externalTouchMove],
  )

  const finishDrag = useCallback(() => {
    if (startYRef.current === null) return
    const shouldClose =
      draggingRef.current &&
      (dragYRef.current >= closeThresholdPx ||
        (dragYRef.current >= 24 && velocityYRef.current >= velocityThreshold))
    if (shouldClose) {
      // Preserve dragY at release so closing slides smoothly from the current
      // offset instead of snapping back toward 0 first; fallback resets if a
      // guarded close keeps the sheet open.
      startYRef.current = null
      startXRef.current = null
      velocityYRef.current = 0
      fromHandleRef.current = false
      draggingRef.current = false
      setIsDragging(false)
      clearDismissResetTimer()
      dismissResetTimerRef.current = window.setTimeout(() => {
        dismissResetTimerRef.current = null
        dragYRef.current = 0
        setDragY(0)
      }, 120)
      onClose?.()
      return
    }
    reset()
  }, [closeThresholdPx, velocityThreshold, clearDismissResetTimer, onClose, reset])

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      externalTouchEnd?.(e)
      finishDrag()
    },
    [externalTouchEnd, finishDrag],
  )

  const handleTouchCancel = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      externalTouchCancel?.(e)
      reset()
    },
    [externalTouchCancel, reset],
  )

  return {
    dragY,
    isDragging,
    reset,
    handlers: {
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchCancel,
    },
  }
}
