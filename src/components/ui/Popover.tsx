import { forwardRef, useCallback, useRef } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '../../utils/cn'
import { LAYER_POPUP } from '../../constants/layers'
import { useIsMobile } from '../../hooks/useIsMobile'
import { SheetGrabHandle } from './BottomSheet'
import { IOS_SHEET_EASE, useSheetDragDismiss } from './useSheetDragDismiss'

/**
 * Popover - 锚定浮层
 *
 * 基于 Radix Popover：点击外部关闭、焦点管理、碰撞避让由原语负责。
 * 适合承载表单、详情等需要交互的内容；纯菜单场景请用 DropdownMenu。
 * 移动端（< 768px）自动降级为底部贴边 Bottom Sheet，复用 useSheetDragDismiss 支持下滑关闭。
 */
export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger
export const PopoverAnchor = PopoverPrimitive.Anchor
export const PopoverClose = PopoverPrimitive.Close

export const PopoverContent = forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    /** 移动端是否降级为底部抽屉（默认 true） */
    mobileSheet?: boolean
  }
>(
  (
    {
      className,
      align = 'center',
      sideOffset = 8,
      style,
      mobileSheet = true,
      children,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
      ...props
    },
    ref,
  ) => {
    const isMobile = useIsMobile()
    const useSheet = isMobile && mobileSheet

    const contentElRef = useRef<HTMLDivElement | null>(null)
    const handleRef = useRef<HTMLDivElement | null>(null)
    const closeTriggerRef = useRef<HTMLButtonElement | null>(null)

    const setMergedRef = useCallback(
      (node: HTMLDivElement | null) => {
        contentElRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      },
      [ref],
    )

    const { dragY, isDragging, handlers } = useSheetDragDismiss({
      enabled: useSheet,
      onClose: () => closeTriggerRef.current?.click(),
      containerRef: contentElRef,
      handleRef,
      closeThresholdPx: 64,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
    })

    const sheetDragStyle: React.CSSProperties = useSheet
      ? {
          transform: `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : `transform 220ms ${IOS_SHEET_EASE}`,
        }
      : {}

    const content = (
      <PopoverPrimitive.Content
        ref={setMergedRef}
        align={align}
        sideOffset={useSheet ? 0 : sideOffset}
        {...handlers}
        style={{ zIndex: LAYER_POPUP, ...style, ...sheetDragStyle }}
        className={cn(
          'rounded-xl border border-popover-border bg-popover p-3 shadow-floating outline-none',
          'text-ui-caption text-text-200',
          useSheet
            ? 'mobile-popover-sheet !w-full !max-w-none rounded-t-2xl rounded-b-none border-x-0 border-b-0 max-h-[80dvh] overflow-y-auto custom-scrollbar pb-[max(0.75rem,env(safe-area-inset-bottom))]'
            : // 开合动画由 index.css 的 .overlay-surface 驱动（与 Select/DropdownMenu 统一）。
              'overlay-surface',
          className,
        )}
        {...props}
        onPointerDownOutside={event => {
          // 遮罩的点击由遮罩自身在 click 时关闭：这里拦住 Radix 在 pointerdown
          // 就卸载抽屉，避免 pointerup 落到背后主界面造成穿透误触。
          const original = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent
          const target = original?.target
          if (target instanceof Element && target.closest('[data-sheet-backdrop]')) {
            event.preventDefault()
            return
          }
          props.onPointerDownOutside?.(event)
        }}
        onFocusOutside={event => {
          // 触摸端点遮罩时焦点会先落到 body；不要让它提前关掉抽屉。
          if (useSheet) {
            event.preventDefault()
            return
          }
          props.onFocusOutside?.(event)
        }}
      >
        {useSheet && (
          <>
            <PopoverPrimitive.Close ref={closeTriggerRef} className="hidden" tabIndex={-1} aria-hidden="true" />
            <SheetGrabHandle ref={handleRef} className="pt-1 pb-2" />
          </>
        )}
        {children}
      </PopoverPrimitive.Content>
    )

    return (
      <PopoverPrimitive.Portal>
        {useSheet ? (
          // Portal 内部要求单一子元素（asChild）；移动端把遮罩与抽屉包在同一层。
          <div data-popover-sheet-root="">
            <div
              aria-hidden="true"
              data-sheet-backdrop="true"
              className="fixed inset-0 sheet-backdrop sheet-backdrop-enter"
              style={{ zIndex: LAYER_POPUP }}
              // 阻止主界面/父组件的 document 级 outside 监听在 pointerdown 就关闭弹层，
              // 统一等 click 落在遮罩上再关，避免 pointerup 穿到背后控件造成误触。
              onPointerDown={event => event.stopPropagation()}
              onMouseDown={event => event.stopPropagation()}
              onTouchStart={event => event.stopPropagation()}
              onClick={() => closeTriggerRef.current?.click()}
            />
            {content}
          </div>
        ) : (
          content
        )}
      </PopoverPrimitive.Portal>
    )
  },
)
PopoverContent.displayName = 'PopoverContent'
