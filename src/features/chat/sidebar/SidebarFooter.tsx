import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { NativeTooltip, BottomSheet } from '../../../components/ui'
import { ContextDetailsDialog } from './ContextDetailsDialog'
import { ArchivedSessionsDialog } from './ArchivedSessionsDialog'
import { CogIcon, SunIcon, MoonIcon, SystemIcon, ArchiveIcon } from '../../../components/Icons'
import { CircularProgress } from '../../../components/CircularProgress'
import { SegmentedControl } from '../../settings/components/SettingsUI'
import { formatTokens, formatCost, useTheme, useSessionStats, useIsMobile } from '../../../hooks'
import { useCompactionConfig } from '../../../api/compactionConfig'
import { paneLayoutStore } from '../../../store/paneLayoutStore'
import { sessionKeyToServerId } from '../../../utils/sessionKey'
import { compactRatio, compactionThresholdPercent, resolveCompactionThreshold, resolveMcodeCompactionThreshold } from '../../../utils/contextWindow'
import { getHarnessId } from '../../../api/harness/registry'
import { getMcodeRuntimeConfig } from '../../../api/mcodeAdmin'
import { interactive } from '../../../utils/interaction'

// 状态指示器 - 上下文占用圆环
function StatusIndicator({ percent, ratio, size = 20 }: { percent: number; ratio: number | null; size?: number }) {
  const clampedPercent = Math.min(Math.max(percent, 0), 100)

  // 进度颜色：常态使用中性灰，接近或越过压缩触发线时提示语义色
  const progressColor =
    clampedPercent === 0
      ? 'text-text-400'
      : ratio !== null && ratio >= 1
        ? 'text-danger-100'
        : ratio !== null && ratio >= 0.85
          ? 'text-warning-100'
          : 'text-text-200'

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <CircularProgress
        progress={clampedPercent / 100}
        size={size}
        strokeWidth={3}
        trackClassName="text-text-100/10"
        progressClassName={progressColor}
      />
    </div>
  )
}

export interface SidebarFooterProps {
  showLabels: boolean
  contextLimit?: number
  onOpenSettings?: () => void
}

export function SidebarFooter({ showLabels, contextLimit = 0, onOpenSettings }: SidebarFooterProps) {
  const { t } = useTranslation(['chat', 'common'])
  const isMobile = useIsMobile()
  const { mode: themeMode, setThemeWithAnimation: onThemeChange } = useTheme()
  // 统计留在 footer：流式时不让整个 SidePanel 跟着 messages 重渲
  const focusedSessionId = useSyncExternalStore(
    cb => paneLayoutStore.subscribe(cb),
    () => paneLayoutStore.getFocusedSessionId(),
    () => paneLayoutStore.getFocusedSessionId(),
  )
  const focusedServerId = focusedSessionId ? sessionKeyToServerId(focusedSessionId) : undefined
  const stats = useSessionStats(contextLimit)
  const compactionConfig = useCompactionConfig(focusedServerId)
  const isMcode = getHarnessId(focusedServerId) === 'mcode'
  const [mcodeTriggerState, setMcodeTriggerState] = useState<{ key?: string; value: number | null }>({
    value: null,
  })

  useEffect(() => {
    if (!isMcode) return undefined
    let cancelled = false
    const key = focusedServerId
    void getMcodeRuntimeConfig(focusedServerId)
      .then(res => {
        if (!cancelled) {
          setMcodeTriggerState({
            key,
            value: typeof res.compactionTriggerAt === 'number' ? res.compactionTriggerAt : null,
          })
        }
      })
      .catch(() => {
        if (!cancelled) setMcodeTriggerState({ key, value: null })
      })
    return () => {
      cancelled = true
    }
  }, [focusedServerId, isMcode])
  const mcodeTriggerAt = isMcode && mcodeTriggerState.key === focusedServerId ? mcodeTriggerState.value : null
  const [isOpen, setIsOpen] = useState(false)
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, width: 260, fromBottom: false })
  const [contextDialogOpen, setContextDialogOpen] = useState(false)
  const [archivedDialogOpen, setArchivedDialogOpen] = useState(false)
  const [isVisible, setIsVisible] = useState(false)
  const prevShowLabelsRef = useRef(showLabels)
  const containerRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeTimeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * 窗口(分母)是否已知 —— 与「占用是否已知」是两回事。
   *
   * 压缩刚完成、下一轮还没跑时,服务端没有任何压缩后的实测用量,占用是未知的;
   * 但模型的上下文窗口仍然知道。旧实现把两者混成一个 `contextKnown`,于是
   * 压缩后底栏会显示成「— / 窗口未知」,看起来像模型窗口丢了。
   */
  const windowKnown = stats.contextLimit > 0
  /** 占用是否已知:决定百分比与进度条能否画(见 contextPercent 为 null 的约定) */
  const contextKnown = stats.contextPercent !== null
  const effectiveThreshold = isMcode
    ? resolveMcodeCompactionThreshold(stats.contextLimit, 0, mcodeTriggerAt)
    : resolveCompactionThreshold(stats.contextLimit, compactionConfig.buffer)
  const ratio = isMcode
    ? effectiveThreshold && effectiveThreshold.ceiling > 0
      ? (stats.contextUsed ?? 0) / effectiveThreshold.ceiling
      : null
    : compactRatio(stats.contextUsed ?? 0, stats.contextLimit, compactionConfig.buffer)
  const thresholdPercent = compactionThresholdPercent(effectiveThreshold)
  const statsColor = !contextKnown
    ? 'bg-text-400/40'
    : ratio !== null && ratio >= 1
      ? 'bg-danger-100'
      : ratio !== null && ratio >= 0.85
        ? 'bg-warning-100'
        : 'bg-text-200'

  // 打开菜单
  const openMenu = useCallback(() => {
    if (!buttonRef.current || !containerRef.current) return

    const buttonRect = buttonRef.current.getBoundingClientRect()
    const containerRect = containerRef.current.getBoundingClientRect()
    const menuWidth = showLabels ? containerRect.width : 260

    if (showLabels) {
      // 展开模式：菜单底部在容器上方，留点间隙
      setMenuPos({
        top: containerRect.top - 8,
        left: containerRect.left,
        width: menuWidth,
        fromBottom: true,
      })
    } else {
      // 收起模式：菜单在按钮右侧，底部对齐按钮底部
      setMenuPos({
        top: buttonRect.bottom, // 用作 bottom 计算的参考点
        left: buttonRect.right + 16, // 间距增加到 16px
        width: 260,
        fromBottom: true, // 也用 bottom 定位
      })
    }

    setIsOpen(true)
    requestAnimationFrame(() => setIsVisible(true))
  }, [showLabels])

  // 关闭菜单
  const closeMenu = useCallback(() => {
    setIsVisible(false)
    // 使用 ref 追踪 timeout 以便清理
    const closeTimeoutId = setTimeout(() => setIsOpen(false), 150)
    // 保存到 ref 以便清理
    closeTimeoutIdRef.current = closeTimeoutId
  }, [])

  // 切换菜单
  const toggleMenu = useCallback(() => {
    if (isOpen) closeMenu()
    else openMenu()
  }, [isOpen, openMenu, closeMenu])

  // 点击外部关闭
  useEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (buttonRef.current?.contains(target)) return
      if (menuRef.current?.contains(target)) return
      closeMenu()
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen, closeMenu])

  // ESC 关闭
  useEffect(() => {
    if (!isOpen) return
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [isOpen, closeMenu])

  // 侧边栏状态变化时关闭
  useEffect(() => {
    const showLabelsChanged = prevShowLabelsRef.current !== showLabels
    prevShowLabelsRef.current = showLabels

    let frameId: number | null = null

    if (showLabelsChanged && isOpen) {
      frameId = requestAnimationFrame(() => closeMenu())
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [showLabels, isOpen, closeMenu])

  // 清理 closeTimeout 防止内存泄漏
  useEffect(() => {
    return () => {
      if (closeTimeoutIdRef.current) {
        clearTimeout(closeTimeoutIdRef.current)
        closeTimeoutIdRef.current = null
      }
    }
  }, [])

  const menuContent = (
    <>
      {/* Context Stats */}
      <div className="relative p-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-ui-caption font-medium text-text-100">{t('sidebar.contextUsage')}</span>
          <div className="flex items-center gap-1.5">
            <span className="text-ui-caption font-mono text-text-400 tabular-nums">
              {contextKnown ? `${Math.round(stats.contextPercent!)}%` : '--'}
            </span>
            <button
              type="button"
              onClick={() => {
                closeMenu()
                setContextDialogOpen(true)
              }}
              className="inline-flex h-6 shrink-0 items-center rounded-md px-2 text-ui-xs font-medium text-text-300 transition-colors hover:bg-hover active:bg-selected"
            >
              {t('sidebar.viewDetails')}
            </button>
          </div>
        </div>
        <div className="w-full h-1.5 bg-track rounded-full overflow-hidden relative mb-2">
          <div
            className={`absolute inset-0 ${statsColor} transition-transform duration-500 ease-out origin-left`}
            style={{
              transform: `scaleX(${contextKnown && thresholdPercent > 0 ? Math.min(100, ((stats.contextPercent ?? 0) / thresholdPercent) * 100) / 100 : 0})`,
            }}
          />
          {windowKnown && thresholdPercent > 0 && thresholdPercent < 100 && (
            <div
              className="absolute top-0 h-full w-[2px] -translate-x-1/2 rounded-full bg-text-100/40"
              style={{ left: `${thresholdPercent}%` }}
            />
          )}
        </div>
        <div className="flex justify-between text-ui-xs text-text-400 tabular-nums">
          <span>
            {stats.contextUsed === null ? '\u2014' : formatTokens(stats.contextUsed)} /{' '}
            {windowKnown ? formatTokens(stats.contextLimit) : t('sidebar.contextLimitUnknown')}
          </span>
          <span>{formatCost(stats.totalCost)}</span>
        </div>
      </div>

      {/* Theme Selector */}
      <div className="px-2.5 pb-1.5">
        <SegmentedControl
          value={themeMode}
          size="md"
          fullWidth
          options={[
            { value: 'system' as const, label: t('sidebar.themeAuto'), icon: <SystemIcon size={13} /> },
            { value: 'light' as const, label: t('sidebar.themeLight'), icon: <SunIcon size={13} /> },
            { value: 'dark' as const, label: t('sidebar.themeDark'), icon: <MoonIcon size={13} /> },
          ]}
          onChange={(mode, e) => onThemeChange(mode, e)}
        />
      </div>

      {/* Menu Items */}
      <div className="flex flex-col gap-0.5 p-1.5">
        <button
          type="button"
          onClick={() => {
            closeMenu()
            setArchivedDialogOpen(true)
          }}
          className="w-full flex h-10 md:h-8 items-center gap-2 px-2 rounded-md text-ui-caption text-text-300 hover:bg-hover active:bg-selected transition-colors text-left"
        >
          <ArchiveIcon size={14} />
          <span>{t('sidebar.archivedChats')}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            closeMenu()
            onOpenSettings?.()
          }}
          className="w-full flex h-10 md:h-8 items-center gap-2 px-2 rounded-md text-ui-caption text-text-300 hover:bg-hover active:bg-selected transition-colors text-left"
        >
          <CogIcon size={14} />
          <span>{t('sidebar.settings')}</span>
        </button>
      </div>
    </>
  )

  // 浮动菜单：移动端走原生感 BottomSheet，桌面端走锚定浮层
  const floatingMenu = isMobile ? (
    <BottomSheet isOpen={isOpen} onClose={closeMenu} zIndex={9999} sheetRef={menuRef}>
      {menuContent}
    </BottomSheet>
  ) : isOpen ? (
    createPortal(
      <div
        ref={menuRef}
        className={`
        fixed z-[9999] rounded-xl border border-popover-border bg-menu shadow-floating overflow-hidden
        transition-[opacity,transform] duration-150 ease-[var(--motion-popup-easing)]
        ${isVisible ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-[0.97] translate-y-1'}
      `}
        style={{
          bottom: window.innerHeight - menuPos.top,
          left: menuPos.left,
          width: menuPos.width,
          transformOrigin: 'bottom left',
        }}
      >
        {menuContent}
      </div>,
      document.body,
    )
  ) : null

  return (
    <div className="shrink-0 pb-[var(--safe-area-inset-bottom)]">
      <div ref={containerRef} className="flex flex-col gap-0.5 mx-2 py-2">
        {/* 状态/设置触发按钮 */}
        <NativeTooltip>
          <button
            ref={buttonRef}
            onClick={toggleMenu}
            className={`
            h-8 flex items-center rounded-md transition-[width,background-color,color] duration-200 group overflow-hidden
            ${isOpen ? interactive.toggleActiveNeutral : 'text-text-300 hover:bg-hover'}
          `}
            style={{
              width: showLabels ? '100%' : 32,
              // 本按钮带 1px 边框（hover/open 态需要），上方导航按钮无边框。
              // 收起时圆环中心要对齐到按钮中线 16px：border(1) + padding(5) + 圆环半宽(10) = 16，
              // 所以 paddingLeft 取 5；取 6 会让圆环右偏 1px。
              paddingLeft: showLabels ? 6 : 5,
              paddingRight: showLabels ? 8 : 4,
            }}
            title={`Context: ${stats.contextUsed === null ? '\u2014' : formatTokens(stats.contextUsed)} / ${windowKnown ? formatTokens(stats.contextLimit) : t('sidebar.contextLimitUnknown')} tokens • ${contextKnown ? `${Math.round(stats.contextPercent!)}%` : '\u2014'} • ${formatCost(stats.totalCost)}`}
          >
            {/* 状态指示器 */}
            <StatusIndicator percent={stats.contextPercent ?? 0} ratio={ratio} size={20} />

            {/* 展开时显示详细信息 */}
            <span
              className="ml-2 flex-1 flex items-center justify-between min-w-0 transition-opacity duration-300"
              style={{ opacity: showLabels ? 1 : 0 }}
            >
              <span className="text-ui-caption tabular-nums text-text-300 truncate">
                {stats.contextUsed === null ? '\u2014' : formatTokens(stats.contextUsed)} /{' '}
                {windowKnown ? formatTokens(stats.contextLimit) : t('sidebar.contextLimitUnknown')}
              </span>
              <span
                className={`text-ui-caption font-medium ml-2 ${
                  !contextKnown
                    ? 'text-text-400'
                    : ratio !== null && ratio >= 1
                      ? 'text-danger-100'
                      : ratio !== null && ratio >= 0.85
                        ? 'text-warning-100'
                        : 'text-text-400'
                }`}
              >
                {contextKnown ? `${Math.round(stats.contextPercent!)}%` : '--'}
              </span>
            </span>
          </button>
        </NativeTooltip>
      </div>

      {floatingMenu}
      <ArchivedSessionsDialog isOpen={archivedDialogOpen} onClose={() => setArchivedDialogOpen(false)} />
      <ContextDetailsDialog
        isOpen={contextDialogOpen}
        onClose={() => setContextDialogOpen(false)}
        contextLimit={stats.contextLimit}
        buffer={compactionConfig.buffer}
        autoCompactAt={isMcode ? effectiveThreshold?.ceiling : undefined}
        sessionId={focusedSessionId}
        serverId={focusedServerId}
      />
    </div>
  )
}
