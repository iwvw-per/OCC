import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, NativeTooltip, Select, SelectContent, SelectItem, SelectTrigger } from '../../components/ui'
import {
  PaletteIcon,
  ServerIcon,
  BotIcon,
  PackageIcon,
  KeyboardIcon,
  CloseIcon,
  BellIcon,
  PlugIcon,
  MessageSquareIcon,
  FoldersIcon,
  QuestionIcon,
  Settings2Icon,
} from '../../components/Icons'
import { useIsMobile } from '../../hooks'
import { useServerStore } from '../../hooks/useServerStore'
import { getHarnessId, getHarnessCapabilities } from '../../api/harness/registry'
import { useCaptureEscape } from '../../hooks/useCaptureEscape'
import { useBackClose } from '../../hooks/useBackClose'
import { isTauri } from '../../utils/tauri'
import { KeybindingsSection } from './KeybindingsSection'
import { AgentSettings } from './components/AgentSettings'
import { AppearanceSettings } from './components/AppearanceSettings'
import { AboutSettings } from './components/AboutSettings'
import { ChatSettings } from './components/ChatSettings'
import { ModelsSettings } from './components/ModelsSettings'
import { NotificationSettings } from './components/NotificationSettings'
import { ServiceSettings } from './components/ServiceSettings'
import { ServersSettings } from './components/ServersSettings'
import { WorkspaceSettings } from './components/WorkspaceSettings'
import { ConfigSettings } from './components/ConfigSettings'
import { McodeSettings } from './components/McodeSettings'
import { HarnessIcon } from '../../components/HarnessIcon'
import { harnessLabel, resolveHarnessBrand } from '../../components/harnessBrand'
import { SettingsSearch } from './SettingsSearch'
import { SETTINGS_SEARCH_DEFINITIONS, type SettingsSearchItem } from './settingsSearchCatalog'

// ============================================
// Types
// ============================================

export type SettingsTab =
  | 'agent'
  | 'appearance'
  | 'chat'
  | 'models'
  | 'notifications'
  | 'service'
  | 'config'
  | 'mcode'
  | 'servers'
  | 'keybindings'
  | 'workspace'
  | 'about'

interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
  initialTab?: SettingsTab | 'general'
}

// ============================================
// Nav Tabs
// ============================================

const TAB_ICONS: Record<SettingsTab, React.ReactNode> = {
  servers: <ServerIcon size={15} />,
  agent: <BotIcon size={15} />,
  chat: <MessageSquareIcon size={15} />,
  models: <PackageIcon size={15} />,
  appearance: <PaletteIcon size={15} />,
  workspace: <FoldersIcon size={15} />,
  notifications: <BellIcon size={15} />,
  service: <PlugIcon size={15} />,
  config: <Settings2Icon size={15} />,
  mcode: <BotIcon size={15} />,
  keybindings: <KeyboardIcon size={15} />,
  about: <QuestionIcon size={15} />,
}

const TAB_IDS: SettingsTab[] = [
  'servers',
  'models',
  'agent',
  'chat',
  'workspace',
  'appearance',
  'notifications',
  'service',
  'config',
  'mcode',
  'keybindings',
  'about',
]

const TAB_LABEL_KEYS: Record<SettingsTab, string> = {
  servers: 'tabs.servers',
  agent: 'tabs.agent',
  chat: 'tabs.chat',
  models: 'tabs.models',
  appearance: 'tabs.appearance',
  workspace: 'tabs.workspace',
  notifications: 'tabs.notifications',
  service: 'tabs.service',
  config: 'tabs.config',
  mcode: 'tabs.mcode',
  keybindings: 'tabs.shortcuts',
  about: 'tabs.about',
}

const GROUP_DEFS: { key: 'app' | 'harness'; labelKey: string; tabs: SettingsTab[] }[] = [
  {
    // OCC 程序本身的偏好：所有 harness 共用，与后端能力无关。
    key: 'app',
    labelKey: 'groups.app',
    tabs: ['servers', 'chat', 'agent', 'workspace', 'appearance', 'notifications', 'keybindings', 'about'],
  },
  {
    // 智能体（当前连接 harness）专属配置：页签随 harness 能力动态变化。
    key: 'harness',
    labelKey: 'groups.harness',
    tabs: ['models', 'mcode', 'config', 'service'],
  },
]

// ============================================
// Tab Content Router
// ============================================

function TabContent({
  tab,
  serverId,
  searchTargetLabel,
}: {
  tab: SettingsTab
  serverId?: string
  searchTargetLabel?: string | null
}) {
  switch (tab) {
    case 'agent':
      return <AgentSettings />
    case 'appearance':
      return <AppearanceSettings />
    case 'chat':
      return <ChatSettings />
    case 'models':
      return <ModelsSettings serverId={serverId} />
    case 'mcode':
      return <McodeSettings serverId={serverId} searchTargetLabel={searchTargetLabel} />
    case 'notifications':
      return <NotificationSettings />
    case 'service':
      return <ServiceSettings />
    case 'config':
      return <ConfigSettings serverId={serverId} />
    case 'servers':
      return <ServersSettings />
    case 'keybindings':
      return <KeybindingsSection />
    case 'workspace':
      return <WorkspaceSettings />
    case 'about':
      return <AboutSettings />
    default:
      return null
  }
}

function HarnessPicker({
  activeId,
  onSelect,
}: {
  activeId?: string
  onSelect: (id: string) => void
}) {
  const { t } = useTranslation('settings')
  const { servers, activeServer } = useServerStore()
  const candidates = servers.filter(server => server.enabled !== false)
  if (candidates.length === 0) return null
  const fallback = activeId ? servers.find(server => server.id === activeId) : activeServer
  const active = fallback ?? candidates[0]!
  const options = candidates.some(server => server.id === active.id) ? candidates : [active, ...candidates]
  const activeBrand = resolveHarnessBrand(active.aiagent?.provider ?? active.backend ?? 'opencode')
  return (
    <div className="px-0.5 pb-2" data-testid="settings-harness-picker">
      <Select value={active.id} onValueChange={onSelect}>
        <SelectTrigger
          aria-label={t('groups.harness')}
          className="h-10 w-full rounded-lg border-edge-muted/70 bg-bg-000/40 px-2.5"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
            <HarnessIcon harness={activeBrand} size={14} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-ui-caption font-medium leading-tight text-text-100">{active.name}</span>
              <span className="truncate text-ui-xs leading-tight text-text-400">{harnessLabel(activeBrand)}</span>
            </span>
          </span>
        </SelectTrigger>
        <SelectContent>
          {options.map(server => {
            const brand = resolveHarnessBrand(server.aiagent?.provider ?? server.backend ?? 'opencode')
            return (
              <SelectItem key={server.id} value={server.id}>
                <span className="flex min-w-0 items-center gap-2">
                  <HarnessIcon harness={brand} size={13} />
                  <span className="min-w-0 truncate">{server.name}</span>
                  <span className="ml-auto shrink-0 text-ui-xs text-text-400">{harnessLabel(brand)}</span>
                </span>
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
    </div>
  )
}

// ============================================
// SettingsView — 设置主体(导航 + 内容)
//
// 同一份逻辑复用到两种外壳:
//   - SettingsDialog:移动端/弹窗,包在 Dialog 里;
//   - SettingsSurface:桌面端承载页,盖在聊天主区上(见文件末尾)。
// ============================================

function SettingsView({
  isOpen,
  onClose,
  initialTab = 'servers',
  isMobile,
  inSurface = false,
}: SettingsDialogProps & { isMobile: boolean; inSurface?: boolean }) {
  const { t } = useTranslation(['settings', 'commands'])
  const isTauriDesktop = isTauri() && !isMobile
  const scrollRef = useRef<HTMLDivElement>(null)
  const highlightFrameRef = useRef<number | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const normalizeTab = useCallback((next: SettingsDialogProps['initialTab']): SettingsTab => {
    if (!next || next === 'general') return 'servers'
    return next
  }, [])
  const [tab, setTab] = useState<SettingsTab>(normalizeTab(initialTab))
  const [searchTargetLabel, setSearchTargetLabel] = useState<string | null>(null)
  const { servers, activeServer } = useServerStore()
  // 设置页切换 harness 只改变设置上下文，不切换全局活动服务器 / 主机。
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null)
  const selectedServer = useMemo(() => {
    const candidate = selectedServerId ? servers.find(server => server.id === selectedServerId) : null
    if (candidate && candidate.enabled !== false) return candidate
    return activeServer
  }, [servers, selectedServerId, activeServer])
  const selectedServerIdResolved = selectedServer?.id
  const harnessId = getHarnessId(selectedServerIdResolved)
  const capabilities = getHarnessCapabilities(selectedServerIdResolved)

  const visibleTabIds = useMemo(
    () =>
      TAB_IDS.filter(id => {
        // OCC 通用页签对所有 harness 可见；智能体页签按当前连接能力裁剪。
        if (id === 'mcode' && harnessId !== 'mcode') return false
        if (id === 'service' && !isTauriDesktop) return false
        if (id === 'service' && harnessId !== 'opencode') return false
        if (id === 'config' && (!capabilities.config || harnessId !== 'opencode')) return false
        if (id === 'models' && !capabilities.models) return false
        return true
      }),
    [isTauriDesktop, harnessId, capabilities],
  )

  const visibleTabs = useMemo(
    () =>
      visibleTabIds.map(id => ({
        id,
        label: t(TAB_LABEL_KEYS[id]),
        icon: TAB_ICONS[id],
      })),
    [visibleTabIds, t],
  )

  const groupedTabs = useMemo(
    () =>
      GROUP_DEFS.map(group => ({
        key: group.key,
        label: t(group.labelKey),
        tabs: group.tabs
          .map(id => visibleTabs.find(visibleTab => visibleTab.id === id))
          .filter((visibleTab): visibleTab is (typeof visibleTabs)[number] => visibleTab != null),
      })).filter(group => group.tabs.length > 0),
    [t, visibleTabs],
  )

  const searchItems = useMemo<SettingsSearchItem[]>(() => {
    const tabsById = new Map(visibleTabs.map(visibleTab => [visibleTab.id, visibleTab]))
    return SETTINGS_SEARCH_DEFINITIONS.flatMap(definition => {
      const visibleTab = tabsById.get(definition.tab)
      if (!visibleTab) return []
      return [
        {
          id: `${definition.tab}:${definition.labelKey}:${definition.contextKey ?? ''}`,
          tab: definition.tab,
          label: t(definition.labelKey),
          tabLabel: definition.contextKey ? `${visibleTab.label} · ${t(definition.contextKey)}` : visibleTab.label,
          targetLabel: t(definition.targetKey ?? definition.labelKey),
          fallbackLabel: definition.fallbackKey ? t(definition.fallbackKey) : undefined,
          targetContext: definition.contextKey ? t(definition.contextKey) : undefined,
        },
      ]
    })
  }, [t, visibleTabs])

  useEffect(() => {
    if (!isOpen) return

    const frameId = requestAnimationFrame(() => {
      const next = normalizeTab(initialTab)
      setTab(next)
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, initialTab, normalizeTab])

  useEffect(() => {
    if (visibleTabs.some(t => t.id === tab)) return

    const frameId = requestAnimationFrame(() => {
      const preferred =
        harnessId === 'mcode' && visibleTabs.some(t => t.id === 'mcode')
          ? 'mcode'
          : harnessId === 'opencode' && visibleTabs.some(t => t.id === 'config')
            ? 'config'
            : visibleTabs[0]?.id || 'servers'
      setTab(preferred)
    })

    return () => cancelAnimationFrame(frameId)
  }, [tab, visibleTabs, harnessId])

  useEffect(() => {
    if (!isOpen) return
    const frameId = requestAnimationFrame(() => {
      document.getElementById(`settings-tab-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frameId)
  }, [isOpen, tab])

  useEffect(
    () => () => {
      if (highlightFrameRef.current !== null) cancelAnimationFrame(highlightFrameRef.current)
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    if (isOpen) return
    if (highlightFrameRef.current !== null) {
      cancelAnimationFrame(highlightFrameRef.current)
      highlightFrameRef.current = null
    }
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    scrollRef.current?.querySelector('.settings-search-highlight')?.classList.remove('settings-search-highlight')
  }, [isOpen])

  // 切换 tab 时重置滚动位置
  const switchTab = useCallback((nextTab: SettingsTab) => {
    setTab(nextTab)
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: 0 })
    })
  }, [])

  const selectSearchItem = useCallback(
    (item: SettingsSearchItem) => {
      setSearchTargetLabel(item.targetLabel)
      switchTab(item.tab)
      if (highlightFrameRef.current !== null) cancelAnimationFrame(highlightFrameRef.current)
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)

      const collectCandidates = () =>
        Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-setting-label]') ?? [])

      /**
       * 目标是否落在默认收起的分区里（如「高级交互选项」）。
       *
       * `ExpandableSection` 收起时用 `grid-rows-[0fr]` + `overflow-hidden` 把内容压成 0 高度，
       * 元素仍在 DOM、但不可见。此时 `scrollIntoView` / 高亮都落在看不见的行上，
       * 用户点搜索结果像「没反应」。改为沿祖先链找收起中的分区。
       */
      const isInCollapsedSection = (el: HTMLElement): boolean => {
        for (let node = el.parentElement; node; node = node.parentElement) {
          if (node.classList.contains('grid-rows-[0fr]')) return true
        }
        return false
      }

      const matchesFor = (candidates: HTMLElement[]) =>
        candidates.filter(
          candidate =>
            candidate.dataset.settingLabel === item.targetLabel &&
            (!item.targetContext || candidate.dataset.settingContext === item.targetContext),
        )

      const reveal = (target: HTMLElement) => {
        scrollRef.current?.querySelector('.settings-search-highlight')?.classList.remove('settings-search-highlight')
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        target.classList.add('settings-search-highlight')
        const focusTarget = Array.from(
          target.querySelectorAll<HTMLElement>(
            'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([type="hidden"]):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled):not([tabindex="-1"])',
          ),
        ).find(candidate => !candidate.closest('[hidden], .hidden, [aria-hidden="true"]'))
        if (focusTarget) {
          focusTarget.focus({ preventScroll: true })
        } else {
          target.tabIndex = -1
          target.focus({ preventScroll: true })
          target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
        }
        highlightTimerRef.current = setTimeout(() => {
          target.classList.remove('settings-search-highlight')
          highlightTimerRef.current = null
        }, 1800)
      }

      highlightFrameRef.current = requestAnimationFrame(() => {
        highlightFrameRef.current = requestAnimationFrame(() => {
          highlightFrameRef.current = null
          const candidates = collectCandidates()
          const matches = matchesFor(candidates)
          const visibleMatch = matches.find(candidate => !isInCollapsedSection(candidate))
          if (visibleMatch) {
            reveal(visibleMatch)
            return
          }

          const fallback = candidates.find(candidate => candidate.dataset.settingLabel === item.fallbackLabel)
          if (matches.length > 0 && fallback) {
            // 命中项在收起分区里：先点开分区（标题本身可点），等展开后再定位真实目标
            fallback.click()
            requestAnimationFrame(() => {
              const revealed = matchesFor(collectCandidates()).find(candidate => !isInCollapsedSection(candidate))
              reveal(revealed ?? fallback)
            })
            return
          }

          const target = matches[0] ?? fallback
          if (target) reveal(target)
        })
      })
    },
    [switchTab],
  )

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
        const ids = visibleTabs.map(t => t.id)
        if (ids.length === 0) return
        const next = (ids.indexOf(tab) + dir + ids.length) % ids.length
        switchTab(ids[next])
        requestAnimationFrame(() => {
          document.getElementById(`settings-tab-${ids[next]}`)?.focus()
        })
      }
    },
    [tab, visibleTabs, switchTab],
  )

  const activePanelId = `settings-panel-${tab}`
  const search = (
    <SettingsSearch
      items={searchItems}
      placeholder={t('search.placeholder')}
      clearLabel={t('search.clear')}
      noResultsLabel={t('search.noResults')}
      onSelect={selectSearchItem}
    />
  )

  // 移动端：全屏体验，顶部 sticky tab
  if (isMobile) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
          {/* Header:标题 + 关闭(右上,与桌面端/承载页一致) */}
          <div className="shrink-0 flex items-center gap-3 px-4 pt-3 pb-2">
            <h2 className="min-w-0 flex-1 truncate text-ui-base font-semibold text-text-100">{t('title')}</h2>
            <button
              type="button"
              data-compact
              onClick={onClose}
              aria-label={t('closeSettings')}
              title={t('closeSettings')}
              className="shrink-0 flex size-8 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors"
            >
              <CloseIcon size={16} />
            </button>
          </div>

          {/* 搜索：移动端此前完全缺失，只能横向滚动 12 个 tab 找设置。 */}
          <div className="shrink-0 px-4 pb-2.5">{search}</div>

          <div className="shrink-0 px-4">
            <HarnessPicker activeId={selectedServer?.id} onSelect={setSelectedServerId} />
          </div>
          {/* Sticky Tabs — 紧凑质感胶囊，底部微描边与内容区清晰分离 */}
          <div className="shrink-0 border-b border-edge-muted">
            <div
              role="tablist"
              aria-label={t('title')}
              onKeyDown={handleTabKeyDown}
              className="flex items-center gap-1.5 px-4 pb-2.5 overflow-x-auto scrollbar-none"
            >
              {visibleTabs.map(vt => {
                const active = vt.id === tab
                return (
                  <button
                    key={vt.id}
                    id={`settings-tab-${vt.id}`}
                    type="button"
                    role="tab"
                    data-testid={`settings-tab-${vt.id}`}
                    data-compact
                    aria-selected={active}
                    aria-controls={`settings-panel-${vt.id}`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => switchTab(vt.id)}
                    className={`flex h-8 items-center gap-1.5 px-3 rounded-md text-ui-sm font-medium transition-[background-color,color,box-shadow] duration-150 whitespace-nowrap shrink-0 cursor-default-ui ${
                      active
                        ? 'bg-selected text-text-100 shadow-raised'
                        : 'bg-tint text-text-300 hover:bg-hover active:bg-selected'
                    }`}
                  >
                    <span className={active ? 'text-accent-brand' : 'text-text-400'}>{vt.icon}</span>
                    {vt.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Content */}
          <div
            id={activePanelId}
            role="tabpanel"
            aria-labelledby={`settings-tab-${tab}`}
            ref={scrollRef}
            className="flex-1 min-h-0 bg-bg-100 py-4 px-4 pb-[calc(1.25rem+var(--safe-area-inset-bottom,0px))] overflow-y-auto custom-scrollbar overscroll-contain"
          >
            <TabContent tab={tab} serverId={selectedServer?.id} searchTargetLabel={searchTargetLabel} />
          </div>
      </div>
    )
  }

  const activeTabMeta = visibleTabs.find(vt => vt.id === tab) ?? visibleTabs[0]

  // 桌面端：双栏一体化弹窗（左侧独立导航栏 + 右侧带当前分组标题栏的内容面）
  return (
    <div className={`flex w-full overflow-hidden ${inSurface ? 'h-full' : 'h-[min(86vh,760px)]'}`}>
      {/* Left Nav — 独立下沉侧栏表面，与右侧内容面清晰分层 */}
      <nav
        aria-label={t('title')}
        className="w-[216px] xl:w-[232px] shrink-0 flex flex-col min-h-0 bg-sidebar/85 border-r border-edge-muted/80"
      >
        <div className="shrink-0 px-3.5 pt-4 pb-3 space-y-2.5">
          <h2 className="px-1 text-ui-base font-semibold tracking-tight text-text-100">{t('title')}</h2>
          <div className="min-w-0">{search}</div>
        </div>
        <div
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('title')}
          onKeyDown={handleTabKeyDown}
          data-testid="settings-tab-side"
          className="flex-1 min-h-0 overflow-y-auto scrollbar-none px-2.5 space-y-4 pb-3"
        >
          {groupedTabs.map(group => (
            <div key={group.label}>
              <div className="mb-1.5 px-2 text-ui-xs font-semibold uppercase tracking-wider text-text-400/80">
                {group.label}
              </div>
              {group.key === 'harness' && (
                <HarnessPicker activeId={selectedServer?.id} onSelect={setSelectedServerId} />
              )}
              <div className="space-y-0.5">
                {group.tabs.map(vt => {
                  const active = vt.id === tab
                  return (
                    <button
                      key={vt.id}
                      id={`settings-tab-${vt.id}`}
                      type="button"
                      role="tab"
                      data-compact
                      data-testid={`settings-tab-${vt.id}`}
                      aria-selected={active}
                      aria-controls={`settings-panel-${vt.id}`}
                      onClick={() => switchTab(vt.id)}
                      tabIndex={active ? 0 : -1}
                      className={`w-full h-8 flex items-center gap-2.5 px-2.5 rounded-md text-ui-sm font-medium cursor-default-ui transition-colors duration-150 ${
                        active
                          ? 'bg-selected text-text-100 shadow-selected-inset'
                          : 'text-text-300 hover:bg-hover active:bg-selected'
                      }`}
                    >
                      <span className={active ? 'text-accent-brand' : 'text-text-400'}>{vt.icon}</span>
                      <span className="truncate">{vt.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        {/* 底部版本信息，弱化为辅助元信息 */}
        <div className="shrink-0 border-t border-edge-muted/55 px-4 py-2.5">
          <NativeTooltip>
            <div
              className="font-mono text-ui-xs tabular-nums text-text-400/80 leading-snug truncate"
              title={t('version', { version: __APP_VERSION__ })}
            >
              v{__APP_VERSION__}
            </div>
          </NativeTooltip>
        </div>
      </nav>

      {/* Right Content — 独立内容面，顶部柔和标题栏 + 最佳阅读宽度 */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col bg-bg-100">
        <header className="h-[52px] shrink-0 flex items-center justify-between gap-3 px-6 border-b border-edge-muted/65 bg-bg-100/95">
          <div className="flex min-w-0 items-center gap-2.5">
            {activeTabMeta && (
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-edge-muted/70 bg-tint text-accent-brand">
                {activeTabMeta.icon}
              </span>
            )}
            <span className="truncate text-ui-lg font-semibold tracking-tight text-text-100">
              {activeTabMeta?.label ?? t('title')}
            </span>
          </div>
          <NativeTooltip>
            <button
              type="button"
              data-compact
              onClick={onClose}
              className="shrink-0 flex size-7 items-center justify-center rounded-md text-text-400 hover:text-text-100 hover:bg-hover active:bg-selected transition-colors cursor-default-ui"
              aria-label={t('closeSettings')}
              title={t('closeSettings')}
            >
              <CloseIcon size={15} />
            </button>
          </NativeTooltip>
        </header>
        <div
          id={activePanelId}
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
          ref={scrollRef}
          className="flex-1 min-w-0 min-h-0 overflow-y-auto custom-scrollbar px-6 py-5"
        >
          <div className="max-w-[680px]">
            <TabContent tab={tab} serverId={selectedServer?.id} searchTargetLabel={searchTargetLabel} />
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================
// SettingsDialog — 桌面端居中弹窗 / 移动端全屏弹窗
// ============================================

export function SettingsDialog({ isOpen, onClose, initialTab = 'servers' }: SettingsDialogProps) {
  const isMobile = useIsMobile()
  const { t } = useTranslation('settings')
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title=""
      ariaLabel={t('title')}
      width={isMobile ? '100%' : 'min(92vw, 960px)'}
      className={isMobile ? 'h-full' : undefined}
      showCloseButton={false}
      fullscreenOnMobile={isMobile}
      rawContent
    >
      <SettingsView isOpen={isOpen} onClose={onClose} initialTab={initialTab} isMobile={isMobile} />
    </Dialog>
  )
}

// ============================================
// SettingsSurface — 桌面端承载页(盖住聊天主区)
// ============================================

export function SettingsSurface({ isOpen, onClose, initialTab = 'servers' }: SettingsDialogProps) {
  const { t } = useTranslation('settings')

  // Esc 关闭(实现见 useCaptureEscape:必须挂 window 捕获阶段,否则会被
  // 全局快捷键层在 document 捕获阶段吞掉)。
  useCaptureEscape(isOpen, onClose)

  // 移动端返回手势/系统返回键关闭设置(与 SurfacePage 同理:没有守卫历史项时,
  // Android 返回键会直接退出应用)。
  useBackClose(isOpen, onClose)

  if (!isOpen) return null

  return (
    <div className="absolute inset-0 z-30 flex bg-bg-100" role="region" aria-label={t('title')}>
      <SettingsView isOpen onClose={onClose} initialTab={initialTab} isMobile={false} inSurface />
    </div>
  )
}
