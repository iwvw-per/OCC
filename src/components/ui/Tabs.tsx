import { createContext, forwardRef, useContext } from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cn } from '../../utils/cn'

/**
 * Tabs - 分段控件/标签切换
 *
 * 基于 Radix Tabs：键盘方向键切换、ARIA role 与焦点管理由原语负责，
 * 样式走项目设计令牌。三种视觉风格：
 *   - segmented（默认）：胶囊分段控件，浅底 + 主文字色
 *   - slider：胶囊分段 + 滑块位移动画（用于设置项等需要更强反馈的场景）
 *   - underline：下划线式，用于内容区顶部导航
 */
export type TabsVariant = 'segmented' | 'slider' | 'underline'
export type TabsSize = 'sm' | 'md' | 'lg'

const listBase: Record<TabsVariant, string> = {
  segmented:
    'inline-flex items-center gap-0.5 border border-[var(--tabs-track-border)] bg-[var(--tabs-track-bg)] p-0.5',
  slider:
    'relative isolate inline-flex items-center gap-0 border border-[var(--tabs-track-border)] bg-[var(--tabs-track-bg)] p-[3px]',
  underline: 'flex items-center gap-4 border-b border-edge-muted/75',
}

/**
 * 容器圆角按尺寸取值。
 *
 * 三段刻度定义在 `src/index.css` 的 `@theme`（`--radius-tabs-*`）：
 * 紧凑控件的圆角占高度比例比大控件更高，sm/md/lg 各收一档，
 * 且内层严格满足「内层 = 外层 − p-[3px]」的同心关系。
 *
 * 之前这里写的是 `rounded-[7px]` 一类任意值 —— 值本身是对的（规范正文也
 * 逐档列过），但它们绕过了 @theme，全局微调圆角时改不到。补成 token 后
 * 与其余刻度同一套机制。
 */
const listRadius: Record<TabsSize, string> = {
  sm: 'rounded-tabs-sm',
  md: 'rounded-tabs-md',
  lg: 'rounded-tabs-lg',
}

/** 内层 trigger 的圆角，与外层保持同心（外层值 − padding 3px） */
const triggerRadius: Record<TabsSize, string> = {
  sm: 'rounded-tabs-sm-inner',
  md: 'rounded-tabs-md-inner',
  lg: 'rounded-tabs-lg-inner',
}

// 键盘焦点环由 index.css 的全局 :focus-visible 规则统一绘制（role=tab 在名单内）。
const triggerBase =
  'inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed'

/**
 * trigger 的静态样式。激活态样式统一放 `triggerActive`（用 data-state 前缀表达），
 * 这里只留 base 与「未激活项」的交互反馈。
 *
 * 为什么 hover 底色要加 `data-[state=inactive]:` 前缀：inactive 片段对所有 trigger
 * 生效；不加限定时，悬停**已激活**的那一项会把它的 thumb 底色（segmented）或滑块
 * 指示层（slider）盖成 hover 色，表现为"鼠标一碰选中项就掉色"。
 */
const triggerVariant: Record<TabsVariant, { base: string; inactive: string }> = {
  segmented: {
    // 圆角按尺寸取值，见 triggerRadius
    base: 'font-medium border border-transparent cursor-default-ui',
    inactive: 'text-text-400 data-[state=inactive]:hover:bg-hover data-[state=inactive]:active:bg-selected',
  },
  slider: {
    // 激活态由 TabsList 的滑动指示层呈现，trigger 自身只负责文字色。
    // 在 grid 布局下需要自己居中内容。
    base: 'relative z-10 justify-center font-medium cursor-default-ui',
    inactive: 'text-text-400 data-[state=inactive]:hover:bg-hover data-[state=inactive]:active:bg-selected',
  },
  underline: {
    base: 'rounded-none border-b-2 -mb-px font-medium cursor-default-ui',
    inactive:
      'border-transparent text-text-400 data-[state=inactive]:hover:bg-hover data-[state=inactive]:active:bg-selected',
  },
}

const triggerSize: Record<TabsSize, string> = {
  sm: 'px-2 py-1 text-ui-xs',
  md: 'px-3 py-1.5 text-ui-sm',
  lg: 'px-3 py-1.5 text-ui-caption',
}

interface TabsProps extends React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root> {
  variant?: TabsVariant
  size?: TabsSize
}

/**
 * 由 Tabs 下发尺寸与变体，TabsList / TabsTrigger 自动继承。
 *
 * 此前三处需各自传 size/variant，漏传会导致外层与内层圆角不匹配
 * （例如 TabsList 用默认 sm 而 TabsTrigger 传 md，内层圆角反而大于外层）。
 */
const TabsConfigContext = createContext<{ variant: TabsVariant; size: TabsSize }>({
  variant: 'slider',
  size: 'sm',
})

export const Tabs = forwardRef<React.ElementRef<typeof TabsPrimitive.Root>, TabsProps>(
  ({ className, variant = 'slider', size = 'sm', ...props }, ref) => (
    <TabsConfigContext.Provider value={{ variant, size }}>
      <TabsPrimitive.Root
        ref={ref}
        className={cn('flex flex-col', className)}
        data-variant={variant}
        data-size={size}
        {...props}
      />
    </TabsConfigContext.Provider>
  ),
)
Tabs.displayName = 'Tabs'

type TabsListProps = React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
  variant?: TabsVariant
  size?: TabsSize
  /** slider 变体专用：激活项索引与总项数，用于定位滑动指示层。 */
  activeIndex?: number
  itemCount?: number
}

export const TabsList = forwardRef<React.ElementRef<typeof TabsPrimitive.List>, TabsListProps>(
  ({ className, variant, size, activeIndex, itemCount, children, style, ...props }, ref) => {
    const inherited = useContext(TabsConfigContext)
    const resolvedVariant = variant ?? inherited.variant
    const resolvedSize = size ?? inherited.size
    const isSliderGrid = resolvedVariant === 'slider' && typeof itemCount === 'number' && itemCount > 0
    const showSlider =
      isSliderGrid && typeof activeIndex === 'number' && activeIndex >= 0 && activeIndex < itemCount
    return (
      <TabsPrimitive.List
        ref={ref}
        className={cn(
          listBase[resolvedVariant],
          resolvedVariant === 'underline' ? undefined : listRadius[resolvedSize],
          isSliderGrid && 'grid',
          className,
        )}
        style={isSliderGrid ? { gridTemplateColumns: `repeat(${itemCount}, minmax(0, 1fr))`, ...style } : style}
        {...props}
      >
        {showSlider && (
          <div
            aria-hidden
            data-slider-indicator
            className={cn(
              'absolute top-[3px] bottom-[3px] left-[3px] -z-10 bg-[var(--tabs-thumb-bg)] ring-1 ring-inset ring-[var(--tabs-thumb-ring)] shadow-[var(--tabs-thumb-shadow)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              // 指示层与 trigger 同层，取相同同心圆角保持视觉一致
              triggerRadius[resolvedSize],
            )}
            style={{
              width: `calc((100% - 6px) / ${itemCount})`,
              transform: `translateX(${activeIndex * 100}%)`,
            }}
          />
        )}
        {children}
      </TabsPrimitive.List>
    )
  },
)
TabsList.displayName = 'TabsList'

type TabsTriggerProps = React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger> & {
  variant?: TabsVariant
  size?: TabsSize
}

const triggerActive: Record<TabsVariant, string> = {
  segmented:
    'data-[state=active]:bg-card data-[state=active]:text-text-100 data-[state=active]:border-edge data-[state=active]:shadow-button',
  // 悬浮只提亮文字,不铺背景:trigger 在滑块上层(z-10),
  // 铺 hover 背景会盖住下面的白色滑块。
  slider: 'data-[state=active]:text-text-100',
  underline: 'data-[state=active]:border-accent-main-100 data-[state=active]:text-text-100',
}

export const TabsTrigger = forwardRef<React.ElementRef<typeof TabsPrimitive.Trigger>, TabsTriggerProps>(
  ({ className, variant, size, ...props }, ref) => {
    const inherited = useContext(TabsConfigContext)
    const resolvedVariant = variant ?? inherited.variant
    const resolvedSize = size ?? inherited.size
    return (
      <TabsPrimitive.Trigger
        ref={ref}
        className={cn(
          triggerBase,
          triggerVariant[resolvedVariant].base,
          resolvedVariant === 'underline' ? undefined : triggerRadius[resolvedSize],
          triggerSize[resolvedSize],
          triggerVariant[resolvedVariant].inactive,
          // Radix 用 data-state 标记激活态，无需在调用方重复传递状态。
          triggerActive[resolvedVariant],
          className,
        )}
        {...props}
      />
    )
  },
)
TabsTrigger.displayName = 'TabsTrigger'

export const TabsContent = forwardRef<React.ElementRef<typeof TabsPrimitive.Content>, React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>>(
  ({ className, ...props }, ref) => (
    <TabsPrimitive.Content ref={ref} className={cn('focus-visible:outline-none', className)} {...props} />
  ),
)
TabsContent.displayName = 'TabsContent'
