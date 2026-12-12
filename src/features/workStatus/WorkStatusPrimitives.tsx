// ============================================
// WorkStatusPrimitives — 面板的行 / 板块词汇表
// ============================================
//
// 每条读数都是一个带标签的行：图标、名称、右侧数值。扫一眼就知道
// 这个数字是什么，不需要悬停。板块有标题，彼此用细线分隔；面板本身
// 没有额外装饰，因为它是对话里的一个对象，不是停靠的窗格。

import { type ReactNode, useState, useSyncExternalStore } from 'react'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { ChevronDownIcon } from '../../components/Icons'
import { workStatusStore } from '../../store/workStatusStore'

/**
 * 板块是面板的直接兄弟节点,靠**间距**分组,不画分隔线。
 *
 * 此前每个板块(除第一个)顶部都有一条通栏伪元素细线。面板一共六七个板块,
 * 于是右侧一屏就有五六条同权重横线 —— 线本应表达「结构边界」,这里却在
 * 逐条切分条目关系,视觉上碎而不稳。间距已足够说明分组,线反而在抢注意力。
 */
const SECTION_CLASS = 'flex flex-col px-2.5 py-2'

const HEADING_CLASS = 'text-[12px] font-normal tracking-[0.01em] text-text-200'

const SUMMARY_BADGE_CLASS =
  'inline-flex h-[17px] min-w-[18px] max-w-[60%] shrink-0 items-center justify-center truncate rounded-full bg-text-100/[0.055] px-1.5 text-[11px] font-mono leading-none tabular-nums text-text-400'

export function WorkStatusSection({
  title,
  icon,
  summary,
  children,
}: {
  title: string
  icon?: ReactNode
  /** 整个板块的聚合值；属于标题行，不属于某一行 */
  summary?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={SECTION_CLASS}>
      <div data-work-status-heading className="flex h-6 items-center gap-1.5 px-1">
        {icon != null && (
          <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-400">{icon}</span>
        )}
        <h3 className={cn(HEADING_CLASS, 'min-w-0 truncate')}>{title}</h3>
        {summary !== undefined && summary !== null ? (
          <span className={SUMMARY_BADGE_CLASS}>{summary}</span>
        ) : null}
        <span className="flex-1" />
      </div>
      <div className="flex flex-col pt-0.5">{children}</div>
    </section>
  )
}

/**
 * 可折叠板块。chevron 的展开/收起与消息流里的工具块一致，
 * 让两个可折叠控件看起来是同一个东西而不是两套约定。
 *
 * 展开态由本组件自己订阅 store，而不是从父级接收：
 * 父级用 useMemo 持有这些板块元素，props 引用不会随展开态变化，
 * 若展开态走 props，memo 会直接跳过重渲，点了标题行没反应。
 * 订阅放在这里，store 一变本组件就重渲。
 */
export function WorkStatusCollapsibleSection({
  id,
  title,
  icon,
  summary,
  /** 独立的标题行操作，例如刷新本板块数据 */
  action,
  /** 兼容保留参数 */
  actionPlacement: _actionPlacement = 'end',
  /** 折叠时仍显示在标题下方的预览 */
  collapsedContent,
  children,
}: {
  /** 持久化展开态的稳定 key */
  id: string
  title: string
  icon?: ReactNode
  summary?: ReactNode
  action?: ReactNode
  actionPlacement?: 'end' | 'beforeSummary'
  collapsedContent?: ReactNode
  children: ReactNode
}) {
  const expanded = useSyncExternalStore(
    workStatusStore.subscribe,
    () => workStatusStore.isSectionExpanded(id),
    () => workStatusStore.isSectionExpanded(id),
  )
  const onToggle = () => workStatusStore.setSectionExpanded(id, !expanded)
  const summaryNode =
    summary !== undefined && summary !== null ? (
      <span className={SUMMARY_BADGE_CLASS}>{summary}</span>
    ) : null
  return (
    <section className={SECTION_CLASS}>
      <div data-work-status-heading className="flex h-6 items-center gap-1.5 pr-1">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className={cn(
            'group/section flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-1 pr-1 text-left',
            'transition-colors hover:text-text-100',
          )}
        >
          {icon != null && (
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-400 group-hover/section:text-text-200 transition-colors">
              {icon}
            </span>
          )}
          <span className={cn(HEADING_CLASS, 'min-w-0 truncate group-hover/section:text-text-100 transition-colors')}>
            {title}
          </span>
          {summaryNode}
          <span
            aria-hidden="true"
            className={cn(
              'inline-flex size-3.5 shrink-0 items-center justify-center text-text-400/80 opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100 transition-[opacity,transform,rotate] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              expanded ? 'rotate-0' : '-rotate-90',
            )}
          >
            <ChevronDownIcon size={12} />
          </span>
          <span className="flex-1" />
        </button>
        {action ? <div className="flex shrink-0 items-center gap-1.5">{action}</div> : null}
      </div>
      {/* 折叠态预览：只在收起时显示，与正文互斥，不参与高度动画 */}
      {!expanded && collapsedContent ? <div className="pt-1">{collapsedContent}</div> : null}

      {/* 展开/收起用 grid-rows 过渡：0fr ↔ 1fr 能对「内容实际高度」做平滑动画，
          不需要预先测量。动画的是本板块自身，不影响相邻板块。
          收起时保持挂载（高度 0），板块的数据订阅因此不会因折叠而中断；
          inert 阻止 Tab 落进不可见的控件。 */}
      <div
        className={cn(
          'grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
        )}
        inert={!expanded}
      >
        <div className="overflow-hidden">
          <div className="pt-0.5">{children}</div>
        </div>
      </div>
    </section>
  )
}

interface RowProps {
  icon?: ReactNode
  leading?: ReactNode
  label: ReactNode
  value?: ReactNode
  muted?: boolean
  /** 把整行变成按钮；由调用方决定点开什么 */
  onClick?: () => void
  ariaLabel?: string
  className?: string
}

/** 单条读数。value 靠最右，label 在它之前截断，长分支名不会挤掉后面的计数 */
export function WorkStatusRow({ icon, leading, label, value, muted, onClick, ariaLabel, className }: RowProps) {
  const body = (
    <>
      {leading ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center">{leading}</span>
      ) : (
        icon != null && <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-400">{icon}</span>
      )}
      <span className={cn('min-w-0 flex-1 truncate text-[12.5px] leading-snug', muted ? 'text-text-400' : 'text-text-200')}>
        {label}
      </span>
      {value !== undefined && value !== null ? (
        <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] font-mono tabular-nums text-text-300">
          {value}
        </span>
      ) : null}
    </>
  )

  const shared = cn(
    'flex h-6 w-full items-center gap-2 rounded-md px-1 text-left transition-colors duration-150',
    className,
  )

  if (!onClick) return <div className={shared}>{body}</div>

  return (
    <button type="button" onClick={onClick} aria-label={ariaLabel} className={cn(shared, interactive.subtle)}>
      {body}
    </button>
  )
}

/**
 * 板块内的行容器。行与行之间不加线，分隔只发生在板块之间。
 */
export function WorkStatusRows({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col', className)}>{children}</div>
}

/**
 * 板块内**嵌套分组**用的滚动行容器。
 *
 * ⚠️ 必须显式写 `overflow-x-hidden`。只写 `overflow-y-auto` 时,按 CSS 规则另一轴
 * 会被算成 `auto`;而嵌套板块的分隔线用的是 `before:inset-x-[-0.625rem]`(为了在
 * 面板里做通栏而外扩的横向负边距),会横向溢出 —— 表现就是「这些分组能左右滚动」。
 * 面板本体有 overflow-x-hidden 兜底,但嵌套在行容器里的分组没有。
 */
export const WORK_STATUS_SCROLL_ROWS = 'max-h-56 overflow-y-auto overflow-x-hidden custom-scrollbar'

const DEFAULT_EXPANDABLE_LIMIT = 4

/**
 * 条目过多时的受控平铺列表：
 * - 不再拆「已完成 / 已结束」二级子分组，直接按优先级平铺展示；
 * - 默认展示前 `defaultLimit` 条（若有更多进行中条目则保证全部露出）；
 * - 超出时底部提供克制的「展开其余 N 项 / 收起」按钮，展开后限高滚动不撑爆面板。
 */
export function WorkStatusExpandableList<T>({
  items,
  renderItem,
  defaultLimit = DEFAULT_EXPANDABLE_LIMIT,
  minVisible = 0,
}: {
  items: readonly T[]
  renderItem: (item: T) => ReactNode
  defaultLimit?: number
  /** 最少直接展示条数（例如运行中条目数），保证活跃条目永不被折叠 */
  minVisible?: number
}) {
  const [showAll, setShowAll] = useState(false)
  const visibleLimit = Math.max(defaultLimit, minVisible)
  const hasOverflow = items.length > visibleLimit
  const visibleItems = showAll || !hasOverflow ? items : items.slice(0, visibleLimit)
  const hiddenCount = items.length - visibleLimit

  return (
    <div className="flex flex-col gap-0.5">
      <WorkStatusRows className={cn('gap-0.5', showAll && hasOverflow && WORK_STATUS_SCROLL_ROWS)}>
        {visibleItems.map(renderItem)}
      </WorkStatusRows>
      {hasOverflow && (
        <button
          type="button"
          onClick={() => setShowAll(prev => !prev)}
          aria-expanded={showAll}
          className="mt-0.5 flex h-6 w-full items-center justify-center gap-1 rounded-md bg-text-100/[0.03] px-2 text-[11px] font-medium text-text-400 transition-colors hover:bg-hover hover:text-text-200 active:bg-selected"
        >
          <span>{showAll ? '收起' : `展开其余 ${hiddenCount} 项`}</span>
          <ChevronDownIcon
            size={11}
            className={cn('transition-transform duration-150', showAll && 'rotate-180')}
          />
        </button>
      )}
    </div>
  )
}

export type WorkStatusTone = 'default' | 'muted' | 'success' | 'error' | 'warning' | 'info'

const TONE_CLASS: Record<Exclude<WorkStatusTone, 'default' | 'muted'>, string> = {
  success: 'text-success-100',
  error: 'text-danger-100',
  warning: 'text-warning-100',
  info: 'text-info-100',
}

export function WorkStatusValue({ children, tone = 'default' }: { children: ReactNode; tone?: WorkStatusTone }) {
  return (
    <span className={tone === 'muted' ? 'text-text-500' : tone === 'default' ? undefined : TONE_CLASS[tone]}>
      {children}
    </span>
  )
}

/**
 * 尾部控件，形状像一枚徽标：状态本身就是可点的东西。
 * 用在「状态即操作」的场景——需要登录的 MCP 服务器、等待恢复的目标。
 */
export function WorkStatusRowAction({
  children,
  onClick,
  tone = 'default',
  disabled,
  ariaLabel,
}: {
  children: ReactNode
  onClick: () => void
  tone?: 'default' | 'warning' | 'error' | 'info'
  disabled?: boolean
  ariaLabel?: string
}) {
  // 语义色只放文字,hover 反馈交给交互词汇表(底色),避免看起来像状态标签。
  const toneText =
    tone === 'warning'
      ? 'text-warning-100'
      : tone === 'error'
        ? 'text-danger-100'
        : tone === 'info'
          ? 'text-info-100'
          : 'text-text-400'
  const toneHover =
    tone === 'warning'
      ? interactive.warning
      : tone === 'error'
        ? interactive.danger
        : tone === 'info'
          ? interactive.accent
          : interactive.subtle
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={event => {
        // 下面的整行常常是另一个按钮，目的地不同
        event.stopPropagation()
        onClick()
      }}
      className={cn(
        'shrink-0 rounded-md border border-edge-muted/80 bg-bg-000/60 px-2 py-0.5 text-[11px] font-medium leading-4',
        'transition-colors hover:border-edge',
        'focus-visible:outline-none',
        toneText,
        toneHover,
        interactive.disabled,
      )}
    >
      {children}
    </button>
  )
}

/** 上下文窗口占用：与行左右内边距精确对齐 */
export function WorkStatusMeter({ percent, color }: { percent: number; color: string }) {
  return (
    <div className="mx-1 mt-0.5 mb-0.5 h-1.5 overflow-hidden rounded-full bg-text-100/[0.08]">
      <div
        className="h-full rounded-full transition-[width] duration-500 ease-out"
        style={{ width: `${Math.max(0, Math.min(100, percent))}%`, backgroundColor: color }}
      />
    </div>
  )
}
