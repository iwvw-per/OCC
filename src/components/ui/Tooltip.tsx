import {
  cloneElement,
  isValidElement,
  forwardRef,
  createContext,
  useContext,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '../../utils/cn'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { LAYER_TOOLTIP } from '../../constants/layers'

/**
 * 触摸端不展示自绘提示。
 *
 * Radix 的气泡在 Trigger 聚焦时就会打开,而触摸设备「一戳即 focus」——提示
 * 既不是用户主动触发、又容易停在屏幕上不消失。触摸端(preferTouchUi)因此
 * 直接渲染 children,不建立任何 Tooltip 结构。
 *
 * 判定与全局一致:能 hover 的设备(含带鼠标的触屏笔记本)照常显示。
 */
function useTooltipsDisabledOnTouch(): boolean {
  return useInputCapabilities().preferTouchUi
}

/**
 * Tooltip - 悬浮提示
 *
 * 基于 Radix Tooltip:自带延迟、碰撞避让与 aria-describedby。
 * 应用根需包一层 TooltipProvider(App 已接入,见 TooltipProvider 导出);
 * 若没有外层 Provider(单测直接渲染组件时),组件会自补一个,避免 Radix 报错。
 *
 * 气泡用实色面(bg-tooltip / text-tooltip-foreground,不走 .glass 毛玻璃),
 * 保证叠在任意内容上都清晰;快捷键徽标用 bg-tooltip-tag。
 */
const TooltipProviderPresence = createContext(false)

export function TooltipProvider({ children, ...props }: ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderPresence.Provider value={true}>
      <TooltipPrimitive.Provider {...props}>{children}</TooltipPrimitive.Provider>
    </TooltipProviderPresence.Provider>
  )
}

/**
 * 检测外层是否已有 TooltipProvider:有则直连(共享同一 Provider,不为每个提示重复创建上下文),
 * 没有则自补一个,保证组件可独立渲染。
 */
function TooltipRootScoped({ delayDuration, children }: { delayDuration?: number; children: ReactNode }) {
  const provided = useContext(TooltipProviderPresence)
  if (provided) return <>{children}</>
  return (
    <TooltipProviderPresence.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={delayDuration} disableHoverableContent>{children}</TooltipPrimitive.Provider>
    </TooltipProviderPresence.Provider>
  )
}

export const TooltipRoot = TooltipPrimitive.Root
export const TooltipTrigger = TooltipPrimitive.Trigger

export const TooltipContent = forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 6, style, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      collisionPadding={8}
      style={{ zIndex: LAYER_TOOLTIP, ...style }}
      className={cn(
        // 圆角取 --radius-lg(8px)→ 提到 10px 观感更现代；内边距比原来宽松一档，
        // 单行提示不再显得「字贴边」，多行说明也有呼吸空间。
        'max-w-[min(320px,80vw)] rounded-capsule border border-popover-border/90 px-2.5 py-1.5',
        // 长路径/URL 没有空格时也要在气泡内折行，避免撑破 max-width 溢出容器。
        'break-words [overflow-wrap:anywhere]',
        // 底色用比内容面高一层的 bg-000 + 极细顶部高光：
        // 纯 flat 底在深色主题下与背景几乎同色，气泡边界全靠边框，
        // 加一道 1px 内高光后能明确读出「这是一层浮起来的表面」。
        'bg-tooltip shadow-inset-highlight',
        'text-ui-sm leading-relaxed text-tooltip-foreground',
        // 开合动画由 index.css 的 .overlay-tooltip 驱动(位移淡入,不缩放)。
        'overlay-tooltip',
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
))
TooltipContent.displayName = 'TooltipContent'

export interface ShortcutBadgeProps {
  children: ReactNode
  className?: string
}

/** 提示气泡内的快捷键徽标。 */
export function ShortcutBadge({ children, className }: ShortcutBadgeProps) {
  return (
    <kbd
      className={cn(
        // h-5 → h-[18px]：提示气泡内边距收紧后，20px 高的徽标会显得比文字块更重；
        // 18px 与 12px 文字 + 1px 上下留白刚好同高，视觉上更贴合。
        'inline-flex h-[18px] shrink-0 select-none items-center rounded-sm bg-tooltip-tag px-1.5 font-mono text-ui-xs text-tooltip-tag-foreground',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

export interface TooltipProps {
  /** 提示内容。为空时直接渲染 children,不创建 Tooltip 结构。 */
  content?: ReactNode
  children: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  delayDuration?: number
  className?: string
  /** 受控开合（例如点击打开的 Popover 需要临时压掉悬浮提示） */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * Tooltip - 组合式便捷封装:传 content 即用。
 * 这是日常使用的主要入口,避免每个调用点重复拼装 Trigger/Content。
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  delayDuration = 300,
  className,
  open,
  onOpenChange,
}: TooltipProps) {
  const touchDisabled = useTooltipsDisabledOnTouch()
  if (!content || touchDisabled) return <>{children}</>
  return (
    <TooltipRootScoped delayDuration={delayDuration}>
      <TooltipRoot open={open} onOpenChange={onOpenChange} delayDuration={delayDuration}>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} align={align} className={className}>
          {content}
        </TooltipContent>
      </TooltipRoot>
    </TooltipRootScoped>
  )
}

export interface HintTooltipProps {
  /** 主标题(必填)。 */
  title: ReactNode
  /** 可选的补充说明,存在时气泡转为纵向布局。 */
  description?: ReactNode
  /** 可选的快捷键,展示为右侧徽标(如 'Ctrl+T')。 */
  shortcut?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  delayDuration?: number
  className?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** 是否因聚焦而打开(键盘可达性需要,默认开)。
   *  关闭用于「打开即被程序化聚焦」的触发点,避免焦点一动就冒出提示。 */
  openOnFocus?: boolean
  children: ReactNode
}

/**
 * HintTooltip - 结构化提示(title / description / shortcut 三段式)。
 *
 * 与 Tooltip 的区别:统一了标题、说明、快捷键徽标的排版,
 * 调用点只描述内容,不重复拼装样式。
 */
export function HintTooltip({
  title,
  description,
  shortcut,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  delayDuration = 300,
  className,
  open,
  onOpenChange,
  openOnFocus = true,
  children,
}: HintTooltipProps) {
  const touchDisabled = useTooltipsDisabledOnTouch()
  const hasDescription = description !== undefined && description !== null && description !== ''
  if (touchDisabled) return <>{children}</>
  return (
    <TooltipRootScoped delayDuration={delayDuration}>
      <TooltipRoot open={open} onOpenChange={onOpenChange} delayDuration={delayDuration}>
        <TooltipTrigger asChild onFocus={openOnFocus ? undefined : event => event.preventDefault()}>
          {children}
        </TooltipTrigger>
        <TooltipContent
          side={side}
          align={align}
          sideOffset={sideOffset}
          className={cn(
            // 与 TooltipContent 的基础内边距保持一致（px-2.5 py-1.5），
            // 只在「带描述」时纵向加宽一档给两行文字留呼吸空间。
            hasDescription
              ? 'flex-col items-start gap-1.5 px-3 py-2 text-left'
              : 'flex items-center gap-2 px-2.5 py-1.5 text-left',
            className,
          )}
        >
          {hasDescription ? (
            <>
              <div className="flex w-full min-w-0 items-start justify-between gap-3">
                <span className="min-w-0 text-ui-sm font-medium leading-4 break-words [overflow-wrap:anywhere]">
                  {title}
                </span>
                {shortcut ? <ShortcutBadge>{shortcut}</ShortcutBadge> : null}
              </div>
              <span className="min-w-0 text-ui-sm leading-relaxed text-tooltip-foreground/80 break-words [overflow-wrap:anywhere]">
                {description}
              </span>
            </>
          ) : (
            <>
              <span className="min-w-0 text-ui-sm font-medium whitespace-pre-line break-words [overflow-wrap:anywhere]">
                {title}
              </span>
              {shortcut ? <ShortcutBadge>{shortcut}</ShortcutBadge> : null}
            </>
          )}
        </TooltipContent>
      </TooltipRoot>
    </TooltipRootScoped>
  )
}

type TooltipChildProps = { title?: string; children?: ReactNode }

/**
 * 递归收集节点内的可见文本,用来判断「这个元素是不是已经有文字」。
 * 图标组件(如 lucide)的 children 里没有字符串,会被判为「无文字」。
 */
export function collectVisibleText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectVisibleText).join('')
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode }
    return collectVisibleText(props.children)
  }
  return ''
}

export interface NativeTooltipProps {
  /** 单个可转发 ref 的元素(button / span 等),沿用其原生 title 作为提示标题。 */
  children: ReactElement<TooltipChildProps>
  description?: ReactNode
  shortcut?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  delayDuration?: number
  /** 透传给 HintTooltip;关闭后聚焦触发器不再自动弹出提示 */
  openOnFocus?: boolean
}

/**
 * NativeTooltip - 把子元素的原生 `title` 就地升级为自绘提示。
 *
 * 用于渐进式替换大量 `title=` 提示:包裹元素即可,不用改元素本身,
 * 也无需手动搬运 title 文案。title 为空时原样渲染子元素。
 */
export function NativeTooltip({ children, description, shortcut, side, align, delayDuration, openOnFocus }: NativeTooltipProps) {
  const touchDisabled = useTooltipsDisabledOnTouch()
  const title = children.props.title
  if (!title) return children

  // 只有「本来就没有文字(纯图标)」或「title 确实补充了更多信息」才弹提示。
  // 带文字的元素再弹一个重复文案的 tooltip 属于噪音,直接去掉原生 title。
  const titleText = typeof title === 'string' ? title.trim() : ''
  const visibleText = collectVisibleText(children.props.children).trim()
  const isIconOnly = visibleText.length === 0
  // 只有 title 与可见文字重复(相等,或可见文字本身就包含 title)时才算噪音;
  // 「显示相对路径、hover 看绝对路径」这类补充信息仍然保留。
  const redundantTitle = titleText.length > 0 && (titleText === visibleText || visibleText.includes(titleText))
  if (!isIconOnly && !description && !shortcut && redundantTitle) return cloneElement(children, { title: undefined })
  // 触摸端不建 Tooltip,但要保留「去掉原生 title」这一步:否则气泡没了,
  // 长按却弹出浏览器原生 title 提示,与自绘提示的意图不一致。
  // 同时：纯图标控件若原本只靠 title 提供可访问名,剥掉 title 后要补一个
  // aria-label,否则触摸端这些控件对读屏就变成无名按钮。
  if (touchDisabled) {
    const hasAriaLabel = Boolean((children.props as Record<string, unknown>)['aria-label'])
    return cloneElement(children, {
      title: undefined,
      ...(!hasAriaLabel && titleText ? { 'aria-label': titleText } : {}),
    })
  }
  return (
    <HintTooltip
      title={title}
      description={description}
      shortcut={shortcut}
      side={side}
      align={align}
      delayDuration={delayDuration}
      openOnFocus={openOnFocus}
    >
      {cloneElement(children, { title: undefined })}
    </HintTooltip>
  )
}
