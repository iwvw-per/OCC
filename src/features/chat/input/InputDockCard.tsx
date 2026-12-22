import type { ReactNode } from 'react'
import { cn } from '../../../utils/cn'

interface InputDockCardProps {
  /** 左上角图标（12px 量级） */
  icon: ReactNode
  /** 头部主标签 */
  label: ReactNode
  /** 状态徽标（进行中 / 已暂停 / 已完成等），自带配色 */
  badge?: ReactNode
  /** 头部右侧的次要信息（轮次、数量等），等宽数字 */
  meta?: ReactNode
  /** 主体内容 */
  children?: ReactNode
  /** 右下角操作区 */
  actions?: ReactNode
  /** 底部补充说明（如暂停原因） */
  footer?: ReactNode
  /** 底部整宽进度条等附加内容 */
  progress?: ReactNode
  /** 状态标识，供测试与按状态着色 */
  status?: string
  className?: string
  /** 额外透传到根节点的 data-* 属性（保持既有测试锚点可用） */
  rootAttrs?: Record<string, string | undefined>
  'data-testid'?: string
}

/**
 * InputDockCard — 挂在输入框上方托盘内的功能条外壳。
 *
 * 目标条（GoalBar）与排队消息条（QueuedInboxBar）此前各自手写了一份完全相同的
 * 外壳：`w-[min(92vw,42rem)] rounded-xl border border-edge glass px-2 py-1.5 shadow-lg`，
 * 内部头部行的字号、间距、图标尺寸也逐字重复。两条并排出现时任何一处微调都会
 * 让它们错位，因此收敛到这一个组件。
 *
 * 视觉约定：
 *   - 宽度跟输入框正文列（42rem）对齐，移动端留 8% 边距；
 *   - 圆角 12px 与外层托盘 26px 同心（26 - 内边距 4 = 22，卡内再缩到 12）；
 *   - 头部 12px 字号、正文 14px，两级层次靠字号与颜色而非分割线区分。
 */
export function InputDockCard({
  icon,
  label,
  badge,
  meta,
  children,
  actions,
  footer,
  progress,
  status,
  className,
  rootAttrs,
  'data-testid': testId,
}: InputDockCardProps) {
  return (
    <div
      className={cn(
        // 宽度跟随输入框：占满父容器（topAccessory 槽）即可，不再写死 42rem。
        // 输入框宽度由 --chat-content-width 轴控制，写死宽度会导致两者在大屏/分屏下错位。
        'pointer-events-auto w-full min-w-0',
        // 圆角取 --radius-composer(22px)，与命令面板 / @ 面板内层、输入框卡片同一档，
        // 三者叠在一起时圆心一致，不会出现 12px 与 22px 两种曲率并排的违和感。
        'rounded-composer border border-edge-muted/90 px-2.5 py-1.5',
        // 内嵌式微光而非浮层投影：功能条是托盘内部的一个区块，不是浮在页面上的弹层。
        // 用 shadow-lg 会让它在托盘里「凸起」，与下方输入卡片抢层级；
        // 顶部 1px 高光 + 底部 1px 暗边足以表达「这是个独立区块」。
        'bg-bg-000/70 shadow-inset-raised',
        className,
      )}
      data-input-dock-card
      data-dock-status={status}
      data-testid={testId}
      {...rootAttrs}
    >
      <div className="flex items-center gap-1.5 px-1 pb-0.5 text-ui-caption text-text-400">
        <span className="shrink-0" aria-hidden="true">
          {icon}
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {badge}
        {meta && <span className="ml-auto shrink-0 tabular-nums">{meta}</span>}
      </div>

      {/* 主体行不再加 pb：卡片本身已有 py-1.5，行内再加会在底部叠出双倍留白，
          看起来「上紧下松」。只有存在 footer 时才需要和主体之间留一点缝。 */}
      {(children || actions) && (
        <div className="flex items-center gap-2 px-1">
          {children && <div className="min-w-0 flex-1">{children}</div>}
          {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
        </div>
      )}

      {footer && <div className="px-1 pt-0.5 text-ui-caption text-text-400">{footer}</div>}
      {progress && <div className="px-1 pt-1.5">{progress}</div>}
    </div>
  )
}
