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
import { AutomationIcon, CloseIcon, TerminalIcon } from '../../components/Icons'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/Select'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useCaptureEscape } from '../../hooks/useCaptureEscape'
import { useServerStore } from '../../hooks/useServerStore'
import { serverStore } from '../../store/serverStore'
import type { SurfaceId } from '../../store/surfaceStore'
import { openSurface } from '../../store/surfaceStore'
import { AutomationsSurface } from './AutomationsSurface'
import { BackgroundTasksSurface } from './BackgroundTasksSurface'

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
  { id: 'automations', icon: <AutomationIcon size={16} />, labelKey: 'surface.automations' },
  { id: 'backgroundJobs', icon: <TerminalIcon size={16} />, labelKey: 'surface.backgroundJobs' },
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

  // Esc 关闭承载页(实现见 useCaptureEscape:必须挂 window 捕获阶段,
  // 否则会被全局快捷键层在 document 捕获阶段吞掉)。
  useCaptureEscape(active !== null, onClose)

  if (!active) return null

  const current = SURFACES.find(surface => surface.id === active) ?? SURFACES[0]
  const visibleServers = servers.filter(server => server.enabled !== false)

  const renderItem = (surface: SurfaceDescriptor, compact: boolean) => {
    const selected = surface.id === active
    return (
      <button
        key={surface.id}
        type="button"
        aria-current={selected ? 'page' : undefined}
        onClick={() => {
          if (surface.id !== active) openSurface(surface.id)
        }}
        className={`flex items-center gap-2 rounded-lg transition-colors text-ui-base ${
          compact ? 'shrink-0 px-3 py-1.5' : 'w-full px-2.5 py-2'
        } ${
          selected
            ? 'bg-bg-300/60 text-text-100'
            : 'text-text-400 hover:bg-hover hover:text-text-200'
        }`}
      >
        <span className="shrink-0">{surface.icon}</span>
        <span className="truncate">{t(surface.labelKey)}</span>
      </button>
    )
  }

  return (
    <div
      className="absolute inset-0 z-20 flex bg-bg-100"
      role="region"
      aria-label={t('surface.title')}
    >
      {!isMobile ? (
        <nav className="w-[184px] shrink-0 flex flex-col border-r border-edge bg-bg-000/40">
          <div className="h-11 shrink-0 flex items-center px-4 border-b border-edge text-ui-sm font-semibold text-text-300">
            {t('surface.title')}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2 flex flex-col gap-1">
            {SURFACES.map(surface => renderItem(surface, false))}
          </div>
        </nav>
      ) : null}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-11 shrink-0 flex items-center gap-3 px-4 border-b border-edge">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="shrink-0 text-text-300">{current.icon}</span>
            <h2 className="truncate text-ui-base font-semibold text-text-100">{t(current.labelKey)}</h2>
          </div>

          {/* 主机选择:任务按主机隔离,这里始终显示当前主机,可切换 */}
          {visibleServers.length > 1 ? (
            <Select value={serverId} onValueChange={value => setActiveServer(value)}>
              <SelectTrigger className="w-[180px] max-w-[40vw]">
                <SelectValue />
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

          <button
            type="button"
            onClick={onClose}
            aria-label={t('surface.close')}
            title={t('surface.close')}
            className="shrink-0 p-1.5 rounded-lg text-text-400 hover:text-text-100 hover:bg-hover transition-colors"
          >
            <CloseIcon size={16} />
          </button>
        </header>

        {isMobile ? (
          <div className="shrink-0 flex gap-1 px-2 py-1.5 border-b border-edge overflow-x-auto scrollbar-none">
            {SURFACES.map(surface => renderItem(surface, true))}
          </div>
        ) : null}

        <div className="flex-1 min-h-0 overflow-hidden" key={serverId}>
          {active === 'automations' ? (
            <AutomationsSurface
              serverId={serverId}
              defaultDirectory={automationsDirectory}
              defaultSessionId={automationsSessionId}
            />
          ) : (
            <BackgroundTasksSurface serverId={serverId} />
          )}
        </div>
      </div>
    </div>
  )
}
