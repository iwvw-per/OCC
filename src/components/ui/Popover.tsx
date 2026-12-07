import { forwardRef } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '../../utils/cn'
import { LAYER_POPUP } from '../../constants/layers'
import { useIsMobile } from '../../hooks/useIsMobile'

/**
 * Popover - 锚定浮层
 *
 * 基于 Radix Popover：点击外部关闭、焦点管理、碰撞避让由原语负责。
 * 适合承载表单、详情等需要交互的内容；纯菜单场景请用 DropdownMenu。
 * 移动端（< 768px）自动降级为底部贴边 Bottom Sheet，避免窄屏悬空浮层错位或难操作。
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
>(({ className, align = 'center', sideOffset = 8, style, mobileSheet = true, children, ...props }, ref) => {
  const isMobile = useIsMobile()
  const useSheet = isMobile && mobileSheet

  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={useSheet ? 0 : sideOffset}
        style={{ zIndex: LAYER_POPUP, ...style }}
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
      >
        {useSheet && (
          <div aria-hidden="true" className="flex shrink-0 items-center justify-center pt-2 pb-1">
            <div className="h-1 w-9 rounded-full bg-text-400/35" />
          </div>
        )}
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  )
})
PopoverContent.displayName = 'PopoverContent'
