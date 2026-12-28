import { memo, useState, useCallback, useRef, useLayoutEffect, useEffect } from 'react'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { useOverlayDialogA11y } from '../../hooks/useOverlayDialogA11y'
import { isInsideHorizontalScroller } from '../../hooks/useMainSwipe'
import { LAYER_PANEL } from '../../constants/layers'

const ANIMATION_EASE = 'ease-[cubic-bezier(0.22,1,0.36,1)]'
const ANIMATION_DURATION = 'duration-[220ms]'
/** 右侧 overlay 面板右滑关闭：轴锁定 / 横向偏置 / 触发阈值（与左侧栏手势一致） */
const OVERLAY_SWIPE_LOCK_PX = 10
const OVERLAY_SWIPE_HORIZONTAL_BIAS = 1.25
/** 底部 overlay 面板下滑关闭:拖到低于最小高度这么多即视为关闭意图 */
const OVERLAY_SWIPE_CLOSE_PX = 80

interface ResizablePanelProps {
  position: 'right' | 'bottom'
  isOpen: boolean
  overlay?: boolean
  overlayBackdrop?: boolean
  size: number
  minSize?: number
  maxSize?: number
  onSizeChange: (size: number) => void
  onClose: () => void
  /** 桌面端内嵌工作台卡片模式：作为独立圆角嵌板浮在 bg-sidebar 底托里 */
  inset?: boolean
  children: React.ReactNode
  className?: string
}

export const ResizablePanel = memo(function ResizablePanel({
  position,
  isOpen,
  overlay = false,
  overlayBackdrop = true,
  size,
  minSize = 300,
  maxSize = 800,
  onSizeChange,
  onClose,
  inset = false,
  children,
  className = '',
}: ResizablePanelProps) {
  const { preferTouchUi, hasCoarsePointer, hasTouch } = useInputCapabilities()
  const touchCapable = preferTouchUi || hasCoarsePointer || hasTouch
  const [isResizing, setIsResizing] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number>(0)
  const currentSizeRef = useRef(size)
  const isResizingRef = useRef(isResizing)

  useOverlayDialogA11y({ isOpen: overlay && isOpen, onClose, containerRef: panelRef })
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  const effectiveMaxSize =
    position === 'bottom' ? Math.min(maxSize, Math.floor(viewportHeight * (touchCapable ? 0.62 : 0.56))) : maxSize
  const effectiveSize = Math.min(Math.max(size, minSize), effectiveMaxSize)

  const pointerHandlersRef = useRef<{
    move: ((e: PointerEvent) => void) | null
    up: (() => void) | null
  }>({ move: null, up: null })
  const touchHandlersRef = useRef<{
    move: ((e: TouchEvent) => void) | null
    end: (() => void) | null
  }>({ move: null, end: null })

  // 右侧 overlay 面板右滑关闭手势
  const overlaySwipeStartX = useRef(0)
  const overlaySwipeStartY = useRef(0)
  const overlaySwipeDeltaX = useRef(0)
  const overlaySwipeAxis = useRef<'pending' | 'horizontal' | 'vertical'>('pending')
  const overlaySwiping = useRef(false)

  useEffect(() => {
    isResizingRef.current = isResizing
  }, [isResizing])

  useLayoutEffect(() => {
    if (overlay || !panelRef.current) return
    if (isResizingRef.current) return

    if (position === 'right') {
      panelRef.current.style.width = isOpen ? `${effectiveSize}px` : '0px'
    } else {
      panelRef.current.style.height = isOpen ? `${effectiveSize}px` : '0px'
    }
    currentSizeRef.current = effectiveSize
  }, [effectiveSize, overlay, isOpen, position])

  const startResizing = useCallback(
    (e: React.PointerEvent) => {
      if (!e.isPrimary) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      e.preventDefault()

      const panel = panelRef.current
      const content = contentRef.current
      if (!panel || !content) return

      setIsResizing(true)
      document.body.style.cursor = position === 'right' ? 'col-resize' : 'row-resize'
      document.body.style.userSelect = 'none'

      window.dispatchEvent(new CustomEvent('panel-resize-start'))

      const startX = e.clientX
      const startY = e.clientY
      const startSize = currentSizeRef.current

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)

        rafRef.current = requestAnimationFrame(() => {
          const delta = position === 'right' ? startX - moveEvent.clientX : startY - moveEvent.clientY
          const nextSize = Math.min(Math.max(startSize + delta, minSize), effectiveMaxSize)

          if (position === 'right') {
            panel.style.width = `${nextSize}px`
          } else {
            panel.style.height = `${nextSize}px`
          }
          currentSizeRef.current = nextSize
        })
      }

      const handlePointerUp = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)

        if (content) {
          window.dispatchEvent(new CustomEvent('panel-resize-end'))
        }

        setIsResizing(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        document.removeEventListener('pointermove', handlePointerMove)
        document.removeEventListener('pointerup', handlePointerUp)
        document.removeEventListener('pointercancel', handlePointerUp)
        pointerHandlersRef.current = { move: null, up: null }

        onSizeChange(currentSizeRef.current)
      }

      pointerHandlersRef.current = { move: handlePointerMove, up: handlePointerUp }

      document.addEventListener('pointermove', handlePointerMove)
      document.addEventListener('pointerup', handlePointerUp)
      document.addEventListener('pointercancel', handlePointerUp)
    },
    [position, minSize, effectiveMaxSize, onSizeChange],
  )

  const handleTouchResizeStart = useCallback(
    (e: React.TouchEvent) => {
      if (position !== 'bottom') return
      const panel = panelRef.current
      if (!panel) return

      setIsResizing(true)
      const startY = e.touches[0].clientY
      const startHeight = panel.getBoundingClientRect().height
      let rawHeight = startHeight

      const handleTouchMove = (moveEvent: TouchEvent) => {
        const touchY = moveEvent.touches[0].clientY
        const deltaY = startY - touchY
        rawHeight = startHeight + deltaY
        const nextHeight = Math.min(Math.max(rawHeight, minSize), Math.max(minSize, effectiveMaxSize))
        panel.style.height = `${nextHeight}px`
        currentSizeRef.current = nextHeight
      }

      const handleTouchEnd = () => {
        setIsResizing(false)
        window.dispatchEvent(new CustomEvent('panel-resize-end'))
        document.removeEventListener('touchmove', handleTouchMove)
        document.removeEventListener('touchend', handleTouchEnd)
        touchHandlersRef.current = { move: null, end: null }

        if (overlay && rawHeight < minSize - OVERLAY_SWIPE_CLOSE_PX) {
          panel.style.height = `${effectiveSize}px`
          onClose()
          return
        }
        onSizeChange(currentSizeRef.current)
      }

      touchHandlersRef.current = { move: handleTouchMove, end: handleTouchEnd }

      document.addEventListener('touchmove', handleTouchMove, { passive: false })
      document.addEventListener('touchend', handleTouchEnd)
    },
    [position, minSize, effectiveMaxSize, effectiveSize, onSizeChange, overlay, onClose],
  )

  useEffect(() => {
    return () => {
      const { move: pointerMove, up: pointerUp } = pointerHandlersRef.current
      if (pointerMove) document.removeEventListener('pointermove', pointerMove)
      if (pointerUp) {
        document.removeEventListener('pointerup', pointerUp)
        document.removeEventListener('pointercancel', pointerUp)
      }

      const { move: touchMove, end: touchEnd } = touchHandlersRef.current
      if (touchMove) document.removeEventListener('touchmove', touchMove)
      if (touchEnd) document.removeEventListener('touchend', touchEnd)

      if (rafRef.current) cancelAnimationFrame(rafRef.current)

      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [])

  const containerClass = `flex flex-col bg-bg-100 overflow-hidden min-w-0 ${className}`

  // 右侧 overlay 面板：右滑关闭。仅接管横向意图明显的手势，纵向滚动放行。
  const handleOverlaySwipeStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length !== 1) return
    // 起点落在可横向滚动的容器内（tab 条、diff、终端内容）→ 把手势让给容器，
    // 否则在其中右滑会误把整个面板关掉。与 useMainSwipe 的守卫保持一致。
    if (isInsideHorizontalScroller(e.target)) {
      overlaySwipeAxis.current = 'vertical'
      return
    }
    overlaySwipeStartX.current = e.touches[0].clientX
    overlaySwipeStartY.current = e.touches[0].clientY
    overlaySwipeDeltaX.current = 0
    overlaySwipeAxis.current = 'pending'
    overlaySwiping.current = false
  }, [])

  const handleOverlaySwipeMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length !== 1) return
    const deltaX = e.touches[0].clientX - overlaySwipeStartX.current
    const deltaY = e.touches[0].clientY - overlaySwipeStartY.current
    const absX = Math.abs(deltaX)
    const absY = Math.abs(deltaY)

    if (overlaySwipeAxis.current === 'pending') {
      if (Math.max(absX, absY) < OVERLAY_SWIPE_LOCK_PX) return
      overlaySwipeAxis.current = absX > absY * OVERLAY_SWIPE_HORIZONTAL_BIAS ? 'horizontal' : 'vertical'
      if (overlaySwipeAxis.current === 'vertical') {
        overlaySwipeDeltaX.current = 0
        return
      }
    }

    if (overlaySwipeAxis.current !== 'horizontal') return
    // 只认向右拖（关闭方向）；向左回弹不接管，交给内部横向滚动
    overlaySwipeDeltaX.current = Math.max(0, deltaX)
    overlaySwiping.current = overlaySwipeDeltaX.current > 0
  }, [])

  const handleOverlaySwipeEnd = useCallback(() => {
    if (overlaySwipeAxis.current === 'horizontal' && overlaySwiping.current && overlaySwipeDeltaX.current >= OVERLAY_SWIPE_CLOSE_PX) {
      onClose()
    }
    overlaySwipeAxis.current = 'pending'
    overlaySwiping.current = false
    overlaySwipeDeltaX.current = 0
  }, [onClose])

  if (overlay) {
    const transformClass =
      position === 'right'
        ? isOpen
          ? 'translate-x-0'
          : 'translate-x-full'
        : isOpen
          ? 'translate-y-0'
          : 'translate-y-full'

    const mobileBaseClass =
      position === 'right'
        ? 'fixed left-0 right-0 w-full bg-bg-100'
        : 'fixed bottom-0 left-0 right-0 rounded-t-2xl border-t border-popover-border bg-bg-100 shadow-floating overflow-hidden'

    const mobilePanelStyle =
      position === 'right'
        ? ({
            zIndex: LAYER_PANEL,
            top: 'calc(var(--overlay-safe-top, 0px) + var(--desktop-titlebar-height, 0px))',
            height: 'calc(100% - var(--overlay-safe-top, 0px) - var(--desktop-titlebar-height, 0px))',
          } as React.CSSProperties)
        : ({
            zIndex: LAYER_PANEL,
            height: `${effectiveSize}px`,
            // 键盘弹起时抬到底部 inset 之上：面板是 position:fixed，不会随
            // #root 的 padding 收缩，终端输入框与顶部行否则会被键盘盖住。
            bottom: 'var(--keyboard-inset-bottom, 0px)',
          } as React.CSSProperties)

    return (
      <>
        {overlayBackdrop && (
          <div
            className={`
              fixed left-0 right-0 bg-[hsl(var(--always-black)/0.4)] backdrop-blur-[2px] z-[99]
              transition-opacity duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)]
              ${isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}
            `}
            style={{
              top: 'calc(var(--overlay-safe-top, 0px) + var(--desktop-titlebar-height, 0px))',
              left: 0,
              right: 0,
              bottom: 0,
            }}
            onClick={onClose}
          />
        )}

        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          className={`
            ${containerClass} ${mobileBaseClass}
            transition-transform duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)]
            ${transformClass}
          `}
          style={mobilePanelStyle}
          onTouchStart={position === 'right' ? handleOverlaySwipeStart : undefined}
          onTouchMove={position === 'right' ? handleOverlaySwipeMove : undefined}
          onTouchEnd={position === 'right' ? handleOverlaySwipeEnd : undefined}
          onTouchCancel={position === 'right' ? handleOverlaySwipeEnd : undefined}
        >
          {position === 'bottom' && (
            <div
              className="w-full flex items-center justify-center pt-2 pb-1 cursor-ns-resize touch-none bg-bg-100 shrink-0"
              onTouchStart={handleTouchResizeStart}
            >
              <div className="w-10 h-1 rounded-full bg-border-300 opacity-50" />
            </div>
          )}

          <div ref={contentRef} className="flex-1 flex flex-col min-h-0 min-w-0 w-full h-full relative bg-bg-100 pb-[var(--safe-area-inset-bottom)]">
            {children}
          </div>
        </div>
      </>
    )
  }

  const transitionProp = position === 'right' ? 'transition-[width]' : 'transition-[height]'
  const transitionClass = isResizing ? 'transition-none' : `${transitionProp} ${ANIMATION_DURATION} ${ANIMATION_EASE}`
  const desktopOverflowClass = isOpen && !inset ? 'overflow-visible' : 'overflow-hidden'
  const desktopLayoutClass =
    position === 'right'
      ? `relative h-full min-w-0 ${desktopOverflowClass} ${
          isOpen
            ? inset
              ? 'ml-2 rounded-xl border border-edge-muted bg-bg-100 shadow-raised'
              : 'border-l border-edge-muted'
            : ''
        }`
      : `relative w-full ${desktopOverflowClass} ${isOpen ? 'border-t border-edge-muted' : ''}`
  const activeSizeStyle =
    position === 'right' ? { width: isOpen ? `${effectiveSize}px` : 0 } : { height: isOpen ? `${effectiveSize}px` : 0 }

  return (
    <div
      ref={panelRef}
      data-panel-shell
      style={activeSizeStyle}
      className={`flex flex-col bg-bg-100 min-w-0 ${className} ${desktopLayoutClass} ${transitionClass}`}
    >
      {isOpen &&
        (position === 'right' ? (
          <div
            className={`group/resize absolute ${
              inset
                ? `left-0 top-3 bottom-3 ${touchCapable ? 'w-4 touch-none' : 'w-2'}`
                : `${touchCapable ? '-left-[9px] w-[17px] touch-none' : '-left-[5px] w-[9px]'} top-0 bottom-0`
            } cursor-col-resize z-50 bg-transparent`}
            onPointerDown={startResizing}
          >
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-0 bottom-0 w-[2px] rounded-full transition-[opacity,background-color] duration-200 ease-out ${
                inset ? 'left-0' : 'left-1/2 -translate-x-1/2'
              } ${
                isResizing
                  ? 'opacity-100 bg-accent-brand/70'
                  : 'opacity-0 bg-text-100/28 group-hover/resize:opacity-100'
              }`}
            />
          </div>
        ) : (
          <div
            className={`group/resize absolute ${
              touchCapable ? '-top-[9px] h-[17px] touch-none' : '-top-[5px] h-[9px]'
            } left-0 right-0 cursor-row-resize z-50 bg-transparent`}
            onPointerDown={startResizing}
          >
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute left-0 right-0 h-[2px] rounded-full top-1/2 -translate-y-1/2 transition-[opacity,background-color] duration-200 ease-out ${
                isResizing
                  ? 'opacity-100 bg-accent-brand/70'
                  : 'opacity-0 bg-text-100/28 group-hover/resize:opacity-100'
              }`}
            />
          </div>
        ))}

      {isResizing && <div className="absolute inset-0 z-40 bg-transparent pointer-events-auto" />}

      <div ref={contentRef} className="absolute inset-0 flex flex-col min-h-0 min-w-0 w-full h-full overflow-hidden pb-[var(--safe-area-inset-bottom)]">
        {children}
      </div>
    </div>
  )
})
