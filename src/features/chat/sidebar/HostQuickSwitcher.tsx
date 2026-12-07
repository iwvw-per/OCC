// ============================================
// HostQuickSwitcher - 侧栏对话区底部的主机快速切换条
//
// 只显示已启用主机的「简称」（server.name），点击即切换活动主机。
// 比「主机」tab 更轻：常驻在对话列表下方，无需切 tab。
//
// 切换不重载所有会话：
// - messageStore 按 serverId 分片，切服（server-switch）不失效任何消息缓存
// - 会话列表有 30s TTL 缓存兜底（切回最近访问过的主机秒出）
// ============================================

import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { useServerStore } from '../../../hooks/useServerStore'
import { NativeTooltip } from '../../../components/ui/Tooltip'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import { statusDotClass, useServerConnectionState } from './hostStatus'
import {
  getHostMetricsCollapsed,
  setHostMetricsCollapsed,
  subscribeHostMetricsCollapsed,
  toggleHostMetricsCollapsed,
} from './hostMetricsUi'

export function HostQuickSwitcher({ topSlot }: { topSlot?: ReactNode } = {}) {
  const { servers, activeServer, setActiveServer } = useServerStore()
  const activeId = activeServer?.id ?? null
  const visibleServers = servers.filter(server => server.enabled !== false)
  const collapsed = useSyncExternalStore(
    subscribeHostMetricsCollapsed,
    getHostMetricsCollapsed,
    getHostMetricsCollapsed,
  )

  const handleSelect = useCallback(
    (id: string) => {
      if (id !== activeId) {
        // 切到别的主机：资源监控跟随新主机，并确保它是展开的
        setActiveServer(id)
        setHostMetricsCollapsed(false)
        return
      }
      /**
       * 重复点击当前主机：收起 / 展开资源监控。
       *
       * 复用这排已有的主机按钮而不是再放一个「主机资源」标题行 —— 侧栏底部
       * 本来就有一排主机切换按钮，再加一行标题既重复又占高度。
       */
      toggleHostMetricsCollapsed()
    },
    [activeId, setActiveServer],
  )

  // 当前主机按钮同时承担资源监控的折叠开关，因此只要有一台主机就显示这一行
  // （此前是「多于一台才显示」，只有单机时按钮不出现，就没法折叠了）。
  if (visibleServers.length === 0) return null

  return (
    <div className="shrink-0 px-2 py-1.5">
      <div className="overflow-hidden rounded-[10px] border border-edge-muted/65 bg-text-100/[0.03] shadow-[inset_0_1px_0_hsl(var(--always-white)/0.04)]">
        {topSlot}
        <div
          role="group"
          aria-label="主机切换"
          className="flex min-w-0 flex-wrap items-center gap-0.5 p-1"
        >
          {visibleServers.map(server => (
            <HostQuickHostRow
              key={server.id}
              serverId={server.id}
              name={server.name}
              isActive={server.id === activeId}
              metricsExpanded={!collapsed}
              onSelect={handleSelect}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

function HostQuickHostRow({
  serverId,
  name,
  isActive,
  metricsExpanded,
  onSelect,
}: {
  serverId: string
  name: string
  isActive: boolean
  /** 当前主机才有意义：资源监控是否展开。用于 title 与 aria-expanded */
  metricsExpanded: boolean
  onSelect: (id: string) => void
}) {
  const state = useServerConnectionState(serverId)
  const { getHealth } = useServerStore()
  const health = getHealth(serverId)
  return (
    <NativeTooltip>
      <button
        type="button"
        data-compact
        onClick={() => onSelect(serverId)}
        // 当前主机的按钮兼作「资源监控」折叠开关，用 aria-expanded 把这一语义暴露出来
        {...(isActive ? { 'aria-expanded': metricsExpanded, 'aria-controls': 'host-metrics-panel' } : {})}
        title={isActive ? `${name} · ${metricsExpanded ? '点击收起资源监控' : '点击展开资源监控'}` : name}
        className={cn(
          'flex h-7 md:h-6 min-w-[56px] flex-1 items-center justify-center gap-1.5 rounded-[6px] px-2 text-ui-xs leading-none transition-[background-color,color,box-shadow] duration-150',
          isActive
            ? 'bg-bg-100 text-text-100 font-medium shadow-[0_1px_2px_hsl(var(--always-black)/0.2),inset_0_1px_0_hsl(var(--always-white)/0.06)] ring-1 ring-inset ring-text-100/[0.08]'
            : 'text-text-400 hover:bg-hover hover:text-text-200 active:bg-selected',
          interactive.focusRingCompact,
        )}
      >
        <span className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(health, state), !isActive && 'opacity-80')} />
        <span className="truncate">{name}</span>
      </button>
    </NativeTooltip>
  )
}
