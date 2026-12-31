// ============================================
// SurfacePage — 覆盖聊天主区的「承载页」
// ============================================
//
// 一层盖在聊天主区之上的大页面:左侧(移动端为顶部)一条功能栏,右侧是
// 当前功能的完整页面。定位是「多个大块头功能的承载页」——自动化任务、
// 后台任务先落地,后续功能只需往 SURFACES 里加一项 + 加一个分支。
//
// 为什么不做成弹窗:
//   - 这些功能需要宽度(任务表格 + 编辑表单),620px 的 Dialog 太挤;
//   - 弹窗会盖住整屏、打断对话;承载页只盖聊天主区,侧栏/标题栏/右侧
//     面板都还在,随时能切回去看会话。
//
// 主机维度:任务都落在某一台 OpenCode 主机上,不同主机互不可见。承载页
// 顶部固定显示/切换当前主机,页面内容按该主机隔离;切换主机后功能视图
// 重新挂载(见下方 key),避免上一台主机的选择状态残留到新主机。
//
// 只负责「壳」:功能内部的数据与状态各自归属自己的 store。

import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AutomationIcon, CloseIcon, ServerIcon, StatsIcon, TerminalIcon } from '../../components/Icons'
import { IconButton, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useCaptureEscape } from '../../hooks/useCaptureEscape'
import { useBackClose } from '../../hooks/useBackClose'
import { useServerStore } from '../../hooks/useServerStore'
import { getHarnessCapabilities } from '../../api/harness/registry'
import { serverStore } from '../../store/serverStore'
import type { SurfaceId } from '../../store/surfaceStore'
import { openSurface } from '../../store/surfaceStore'
import { AutomationsSurface } from './AutomationsSurface'
import { BackgroundTasksSurface } from './BackgroundTasksSurface'
import { UsageStatsSurface } from './UsageStatsSurface'

interface SurfacePageProps {
  active: SurfaceId | null
  onClose: () => void
  /** 自动化任务新建时的缺省运行目录/目标会话(通常是当前焦点会话) */
  automationsDirectory: string
  automationsSessionId?: string | null
}

interface SurfaceDescriptor {
  id: SurfaceId
  icon: ReactNode
  labelKey: string
}

const SURFACES: SurfaceDescriptor[] = [
  { id: 'automations', icon: <AutomationIcon size={15} />, labelKey: 'surface.automations' },
  { id: 'backgroundJobs', icon: <TerminalIcon size={15} />, labelKey: 'surface.backgroundJobs' },
  { id: 'usage', icon: <StatsIcon size={15} />, labelKey: 'surface.usage.title' },
]

export function SurfacePage({
  active,
  onClose,
  automationsDirectory,
  automationsSessionId,
}: SurfacePageProps) {
  const { t } = useTranslation('settings')
  const isMobile = useIsMobile()
  const { servers, activeServer, setActiveServer } = useServerStore()
  const serverId = activeServer?.id ?? serverStore.getActiveServerId()
  const capabilities = getHarnessCapabilities(serverId)
  const visibleSurfaces = SURFACES.filter(surface => {
    if (surface.id === 'automations') return capabilities.automations
    if (surface.id === 'backgroundJobs') return capabilities.backgroundJobs
    if (surface.id === 'usage') return capabilities.usageStats
    return true
  })

  // Esc 关闭承载页(实现见 useCaptureEscape:必须挂 window 捕获阶段,
  // 否则会被全局快捷键层在 document 捕获阶段吞掉)。
  useCaptureEscape(active !== null, onClose)

  // 移动端返回手势/系统返回键关闭承载页:Android 侧 Tauri 的返回键是
  // 「WebView 能回退就 goBack,否则退出应用」,所以必须压入一个守卫历史项,
  // 否则返回会直接把 App 退掉(见 useBackClose)。
  useBackClose(active !== null, onClose)

  if (!active) return null

  const effectiveActive = visibleSurfaces.some(surface => surface.id === active)
    ? active
    : visibleSurfaces[0]?.id ?? active
  const current = visibleSurfaces.find(surface => surface.id === effectiveActive) ?? visibleSurfaces[0] ?? SURFACES[0]
  const visibleServers = servers.filter(server => server.enabled !== false)

  const renderItem = (surface: SurfaceDescriptor, compact: boolean) => {
    const selected = surface.id === effectiveActive
    return (
      <button
        key={surface.id}
        type="button"
        data-compact
        aria-current={selected ? 'page' : undefined}
        onClick={() => {
          if (surface.id !== effectiveActive) openSurface(surface.id)
        }}
        className={cn(
          'flex items-center rounded-lg text-ui-sm font-medium cursor-default-ui transition-[background-color,color,box-shadow] duration-150',
          interactive.focusRingCompact,
          compact ? 'h-8 shrink-0 px-3 gap-1.5 whitespace-nowrap' : 'w-full h-8 px-2.5 gap-2.5',
          selected
            ? 'bg-selected text-text-100 shadow-selected-inset'
            : compact
              ? 'bg-tint text-text-300 hover:bg-hover active:bg-selected'
              : 'text-text-300 hover:bg-hover active:bg-selected',
        )}
      >
        <span className={cn('shrink-0', selected ? 'text-accent-brand' : 'text-text-400')}>{surface.icon}</span>
        <span className="truncate">{t(surface.labelKey)}</span>
      </button>
    )
  }

  return (
    <div
      data-surface-page=""
      className="absolute inset-0 z-20 flex bg-bg-100"
      style={isMobile ? { paddingTop: 'var(--app-safe-top, 0px)' } : undefined}
      role="region"
      aria-label={t('surface.title')}
    >
      {!isMobile ? (
        <nav className="w-[196px] shrink-0 flex flex-col border-r border-edge-muted bg-sidebar/65">
          <div className="h-11 shrink-0 flex items-center px-3.5 border-b border-edge-muted text-ui-xs font-semibold uppercase tracking-wider text-text-400/85">
            {t('surface.title')}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2.5 flex flex-col gap-0.5">
            {visibleSurfaces.map(surface => renderItem(surface, false))}
          </div>
        </nav>
      ) : null}

      <div className="flex-1 min-w-0 flex flex-col">
        <header data-surface-header="" className="h-11 shrink-0 flex items-center gap-2.5 px-4 border-b border-edge-muted bg-bg-100">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="shrink-0 text-text-400">{current.icon}</span>
            <h2 className="truncate text-ui-sm font-semibold text-text-100">{t(current.labelKey)}</h2>
          </div>

          {/* 主机选择:任务按主机隔离,这里始终显示当前主机,可切换 */}
          {visibleServers.length > 1 ? (
            <Select value={serverId} onValueChange={value => setActiveServer(value)}>
              <SelectTrigger className="h-7 w-[176px] max-w-[42vw] px-2.5 text-ui-xs">
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <ServerIcon size={13} className="shrink-0 text-text-400" />
                  <SelectValue />
                </span>
              </SelectTrigger>
              <SelectContent position="popper">
                {visibleServers.map(server => (
                  <SelectItem key={server.id} value={server.id}>
                    {server.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <IconButton
            size="md"
            data-compact
            onClick={onClose}
            aria-label={t('surface.close')}
            title={t('surface.close')}
            className="size-7 rounded-lg text-text-400 hover:text-text-100"
          >
            <CloseIcon size={15} />
          </IconButton>
        </header>

        {isMobile ? (
          <div className="shrink-0 flex items-center gap-1.5 px-3 py-2 border-b border-edge-muted overflow-x-auto scrollbar-none">
            {visibleSurfaces.map(surface => renderItem(surface, true))}
          </div>
        ) : null}

        <div className="flex-1 min-h-0 overflow-hidden" key={serverId}>
          {effectiveActive === 'automations' ? (
            <AutomationsSurface
              serverId={serverId}
              defaultDirectory={automationsDirectory}
              defaultSessionId={automationsSessionId}
            />
          ) : effectiveActive === 'usage' ? (
            <UsageStatsSurface serverId={serverId} />
          ) : (
            <BackgroundTasksSurface serverId={serverId} />
          )}
        </div>
      </div>
    </div>
  )
}
