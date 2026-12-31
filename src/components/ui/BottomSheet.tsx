import { forwardRef, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { LAYER_POPUP } from '../../constants/layers'
import { cn } from '../../utils/cn'
import { IOS_SHEET_EASE, useSheetDragDismiss } from './useSheetDragDismiss'

const SHEET_EXIT_MS = 200

/** 移动端底部抽屉统一的顶部拖拽把手（供 BottomSheet / Dialog / Popover 共用） */
export const SheetGrabHandle = forwardRef<HTMLDivElement, { className?: string }>(({ className }, ref) => (
  <div
    ref={ref}
    data-sheet-handle
    aria-hidden="true"
    className={cn(
      'flex shrink-0 cursor-grab items-center justify-center pt-2.5 pb-1.5 touch-none active:cursor-grabbing',
      className,
    )}
  >
    <div className="h-1 w-9 rounded-full bg-text-400/35" />
  </div>
))
SheetGrabHandle.displayName = 'SheetGrabHandle'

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
 * - 从屏幕底部滑入，支持顶部拖拽条与内容区到顶下滑关闭（基于 useSheetDragDismiss）；
 * - 带柔和半透明遮罩与安全区底部留白；
 * - 供 DropdownMenu / ContextMenu / SidebarFooter 在移动端自动降级使用。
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
  const internalSheetRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)

  const setMergedSheetRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalSheetRef.current = node
      if (sheetRef) sheetRef.current = node
    },
    [sheetRef],
  )

  const { dragY, isDragging, reset, handlers } = useSheetDragDismiss({
    enabled: isOpen,
    onClose,
    containerRef: internalSheetRef,
    handleRef,
  })

  useEffect(() => {
    let frameId: number | null = null
    if (shouldRender && isOpen) {
      frameId = requestAnimationFrame(() => {
        reset()
        setIsVisible(true)
      })
    } else if (!shouldRender) {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
        reset()
      })
    } else {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
      })
    }
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [shouldRender, isOpen, reset])

  if (!shouldRender) return null

  const shown = isOpen && isVisible
  const translateY = shown ? `${dragY}px` : '100%'

  return createPortal(
    <div
      className="fixed inset-0 flex flex-col justify-end"
      style={{ zIndex, pointerEvents: isOpen ? 'auto' : 'none' }}
    >
      {/* Backdrop */}
      <div
        aria-hidden="true"
        data-sheet-backdrop="true"
        onClick={onClose}
        // 阻止 document 级 outside/mousedown 监听在 pointerdown 就卸载遮罩，
        // 避免 pointerup 落到背后的主界面按钮上造成穿透误触。
        onPointerDown={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onTouchStart={event => event.stopPropagation()}
        className="absolute inset-0 sheet-backdrop"
        style={{
          opacity: shown ? Math.max(0.18, 1 - Math.max(0, dragY) / 280) : 0,
          transition: isDragging
            ? 'none'
            : shown
              ? `opacity 260ms ${IOS_SHEET_EASE}`
              : `opacity ${SHEET_EXIT_MS}ms ${IOS_SHEET_EASE}`,
        }}
      />

      {/* Sheet */}
      <div
        ref={setMergedSheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-bottom-sheet="true"
        data-overlay-state={shown ? 'open' : isOpen ? 'opening' : 'closed'}
        {...handlers}
        style={{
          transform: `translateY(${translateY})`,
          transition: isDragging
            ? 'none'
            : shown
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
        <SheetGrabHandle ref={handleRef} />

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto custom-scrollbar overscroll-contain">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  )
}
