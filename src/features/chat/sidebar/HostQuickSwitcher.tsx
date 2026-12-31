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

import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { useServerStore } from '../../../hooks/useServerStore'
import { serverStore, LOCAL_SERVER_ID } from '../../../store/serverStore'
import { NativeTooltip } from '../../../components/ui'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import { statusDotClass, useServerConnectionState } from './hostStatus'
import {
  getHostMetricsCollapsed,
  subscribeHostMetricsCollapsed,
  toggleHostMetricsCollapsed,
} from './hostMetricsUi'

export function HostQuickSwitcher({ topSlot }: { topSlot?: ReactNode } = {}) {
  const { servers, activeServer, setActiveServer } = useServerStore()
  const activeId = activeServer?.id ?? null
  const activeHostKey = activeId ? serverStore.getHostKey(activeId) : null
  const hostGroups = useMemo(() => {
    const groups: Array<{ key: string; serverId: string; name: string }> = []
    const seen = new Set<string>()
    for (const server of servers) {
      if (server.enabled === false) continue
      const key = serverStore.getHostKey(server.id)
      if (seen.has(key)) continue
      seen.add(key)
      const sameHost = key === activeHostKey
      const serverId = sameHost && activeId ? activeId : serverStore.getPreferredServerForHost(server.id)
      groups.push({
        key,
        serverId,
        name: serverStore.getHostDisplayName(serverId || LOCAL_SERVER_ID),
      })
    }
    return groups
    // activeId/servers 变化时需要重新选择当前主机对应的 harness 实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servers, activeId, activeHostKey])
  const collapsed = useSyncExternalStore(
    subscribeHostMetricsCollapsed,
    getHostMetricsCollapsed,
    getHostMetricsCollapsed,
  )

  const handleSelect = useCallback(
    (id: string) => {
      const targetHostKey = serverStore.getHostKey(id)
      const currentHostKey = activeId ? serverStore.getHostKey(activeId) : null
      if (targetHostKey !== currentHostKey) {
        // 切到别的主机：只切主机，尊重用户当前的折叠/展开偏好，不强行弹出资源监控
        setActiveServer(id)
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
  if (hostGroups.length === 0) return null

  return (
    <div className="shrink-0 px-2 py-1.5">
      <div
        data-host-switcher-card
        className="overflow-hidden rounded-capsule border border-edge/85 bg-bg-000/95 shadow-inset-raised"
      >
        {topSlot}
        <div
          role="group"
          aria-label="主机切换"
          className="no-scrollbar flex min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto bg-tint p-1"
        >
          {hostGroups.map(group => (
            <HostQuickHostRow
              key={group.key}
              serverId={group.serverId}
              name={group.name}
              isActive={group.key === activeHostKey}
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
  const hostServers = serverStore.getHostServers(serverId)
  const health =
    hostServers.map(server => getHealth(server.id)).find(item => item?.status === 'online') ?? getHealth(serverId)
  return (
    <NativeTooltip>
      <button
        type="button"
        data-compact
        data-active={isActive || undefined}
        onClick={() => onSelect(serverId)}
        // 当前主机的按钮兼作「资源监控」折叠开关，用 aria-expanded 把这一语义暴露出来
        {...(isActive ? { 'aria-expanded': metricsExpanded, 'aria-controls': 'host-metrics-panel' } : {})}
        title={isActive ? `${name} · ${metricsExpanded ? '点击收起资源监控' : '点击展开资源监控'}` : name}
        className={cn(
          'flex h-7 md:h-6 min-w-[46px] flex-1 basis-0 items-center justify-center gap-1 rounded-md px-1.5 text-ui-xs leading-none transition-[background-color,color,box-shadow] duration-150',
          isActive
            ? 'bg-bg-000 text-text-100 font-medium shadow-inset-raised ring-1 ring-inset ring-edge/80'
            : 'text-text-300 hover:bg-hover active:bg-selected',
          interactive.focusRingCompact,
        )}
      >
        <span className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(health, state), !isActive && 'opacity-80')} />
        <span className="truncate">{name}</span>
      </button>
    </NativeTooltip>
  )
}
