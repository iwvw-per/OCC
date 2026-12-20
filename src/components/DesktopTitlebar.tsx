import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { DESKTOP_MACOS_TRAFFIC_LIGHTS_WIDTH, DESKTOP_TITLEBAR_HEIGHT, DESKTOP_TITLEBAR_Z_INDEX } from '../constants'
import { useTranslation } from 'react-i18next'
import { useTheme } from '../hooks/useTheme'
import { getDesktopPlatform, usesCustomDesktopTitlebar } from '../utils/tauri'
import { useUpdateStore, hasUpdateAvailable } from '../store/updateStore'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Header } from '../features/chat/Header'
import { DesktopNavControls } from './DesktopNavControls'
import { NativeTooltip } from './ui'

/* 右上角窗口控制按钮专属样式：
   - 外层 <button> 保持 h-full 满高（关闭按钮额外吃掉右侧 pr-2 边距），满足 Windows
     最大化时鼠标甩到屏幕最右上角 (x=max, y=0) 一键关闭的费茨定律判定区；
   - 视觉外框画在内层 <span> 上（28×32px rounded-md），与左侧工具栏同高、与下方卡片右缘对齐。 */
export const DESKTOP_TITLEBAR_BUTTON =
  'group inline-flex h-full items-center justify-center px-0.5 text-text-200'

const DESKTOP_TITLEBAR_PILL_BASE =
  'inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-100'

const DESKTOP_TITLEBAR_PILL = `${DESKTOP_TITLEBAR_PILL_BASE} group-hover:bg-hover group-hover:text-text-100 group-active:bg-selected`

/* 关闭键的红色来自 `--color-window-close`(Windows 11 Fluent 系统语义,不随主题),
   文字是 `--color-window-close-foreground`(永远白,压在任何 Windows 红上都可读)。 */
const DESKTOP_TITLEBAR_CLOSE_PILL = `${DESKTOP_TITLEBAR_PILL_BASE} group-hover:bg-window-close group-hover:text-window-close-foreground group-active:bg-window-close-active group-active:text-window-close-foreground`

/* Windows 11 Fluent 风格自绘三键：2× 坐标空间 + geometricPrecision + 微圆角，
   在 100% / 125% / 150% / 200% Windows 缩放下边缘均匀顺滑、无锯齿。 */
function WinMinimizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 20 20" fill="none" shapeRendering="geometricPrecision" aria-hidden="true">
      <line x1="2" y1="10" x2="18" y2="10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

function WinMaximizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 20 20" fill="none" shapeRendering="geometricPrecision" aria-hidden="true">
      <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="2.4" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  )
}

function WinRestoreGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 20 20" fill="none" shapeRendering="geometricPrecision" aria-hidden="true">
      <path
        d="M6 5.5V4.25A2 2 0 0 1 8 2.25h7.75a2 2 0 0 1 2 2V12a2 2 0 0 1-2 2H14.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <rect x="2.25" y="5.75" width="12" height="12" rx="2.1" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  )
}

function WinCloseGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 20 20" fill="none" shapeRendering="geometricPrecision" aria-hidden="true">
      <path
        d="M3 3L17 17M17 3L3 17"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  )
}

const WindowsControls = memo(function WindowsControls() {
  const { t } = useTranslation('components')
  const [maximized, setMaximized] = useState(false)
  const snapHoverTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (snapHoverTimerRef.current !== null) {
        window.clearTimeout(snapHoverTimerRef.current)
      }
    }
  }, [])

  const triggerSnapOverlay = useCallback(() => {
    void invoke('plugin:decorum|show_snap_overlay').catch(() => {})
  }, [])

  const handleMaximizeMouseEnter = useCallback(() => {
    if (snapHoverTimerRef.current !== null) {
      window.clearTimeout(snapHoverTimerRef.current)
    }
    snapHoverTimerRef.current = window.setTimeout(() => {
      snapHoverTimerRef.current = null
      triggerSnapOverlay()
    }, 350)
  }, [triggerSnapOverlay])

  const handleMaximizeMouseLeave = useCallback(() => {
    if (snapHoverTimerRef.current !== null) {
      window.clearTimeout(snapHoverTimerRef.current)
      snapHoverTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let unlistenResize: (() => void) | undefined

    const win = getCurrentWindow()
    win
      .isMaximized()
      .then(m => {
        if (!cancelled) setMaximized(m)
      })
      .catch(() => {})

    win
      .onResized(() => {
        void win
          .isMaximized()
          .then(m => {
            if (!cancelled) setMaximized(m)
          })
          .catch(() => {})
      })
      .then(fn => {
        if (cancelled) fn()
        else unlistenResize = fn
      })
      .catch(() => {})

    return () => {
      cancelled = true
      unlistenResize?.()
    }
  }, [])

  const handleMinimize = useCallback(() => {
    getCurrentWindow().minimize()
  }, [])

  const handleToggleMaximize = useCallback(() => {
    getCurrentWindow().toggleMaximize()
  }, [])

  const handleClose = useCallback(() => {
    getCurrentWindow().close()
  }, [])

  return (
    <div className="flex h-full shrink-0 items-stretch">
      <NativeTooltip>
        <button
          type="button"
          onClick={handleMinimize}
          className={DESKTOP_TITLEBAR_BUTTON}
          title={t('desktopTitlebar.minimize')}
          aria-label={t('desktopTitlebar.minimize')}
        >
          <span className={DESKTOP_TITLEBAR_PILL}>
            <WinMinimizeGlyph />
          </span>
        </button>
      </NativeTooltip>
      <NativeTooltip>
        <button
          type="button"
          onClick={handleToggleMaximize}
          onMouseEnter={handleMaximizeMouseEnter}
          onMouseLeave={handleMaximizeMouseLeave}
          onContextMenu={e => {
            e.preventDefault()
            triggerSnapOverlay()
          }}
          className={DESKTOP_TITLEBAR_BUTTON}
          title={maximized ? t('desktopTitlebar.restore') : t('desktopTitlebar.maximize')}
          aria-label={maximized ? t('desktopTitlebar.restore') : t('desktopTitlebar.maximize')}
        >
          <span className={DESKTOP_TITLEBAR_PILL}>
            {maximized ? <WinRestoreGlyph /> : <WinMaximizeGlyph />}
          </span>
        </button>
      </NativeTooltip>
      <NativeTooltip>
        <button
          type="button"
          onClick={handleClose}
          className={`${DESKTOP_TITLEBAR_BUTTON} pr-2`}
          title={t('desktopTitlebar.close')}
          aria-label={t('desktopTitlebar.close')}
        >
          <span className={DESKTOP_TITLEBAR_CLOSE_PILL}>
            <WinCloseGlyph />
          </span>
        </button>
      </NativeTooltip>
    </div>
  )
})

export function DesktopTitlebar({
  headerProps,
  showNav = true,
  renderInWeb = false,
}: {
  headerProps?: React.ComponentProps<typeof Header>
  /** 导航控件是否显示在标题栏。全高侧栏模式下导航移到侧边栏顶部工具栏，此处隐藏 */
  showNav?: boolean
  /** Web 宽屏同步采用同一套 36px 顶托栏（不渲染系统窗口控制按钮，不调用 Tauri 窗口 API） */
  renderInWeb?: boolean
}) {
  const { mode, resolvedTheme } = useTheme()
  const updateState = useUpdateStore()
  const hasUpdate = hasUpdateAvailable(updateState)
  const platform = useMemo(() => getDesktopPlatform(), [])
  const isDesktopChrome = useMemo(() => usesCustomDesktopTitlebar(), [])
  const shouldRender = isDesktopChrome || renderInWeb

  /* ---- 顶栏高度 CSS 变量同步 ---- */
  useEffect(() => {
    if (!shouldRender) return
    // 让 overlay 侧边栏与 Toast 知道顶栏高度
    document.documentElement.style.setProperty('--desktop-titlebar-height', `${DESKTOP_TITLEBAR_HEIGHT}px`)
    // 顶栏内容已并入标题栏：消息区/工作状态卡片不再需要为 Header 预留行高
    if (headerProps) {
      document.documentElement.style.setProperty('--chat-header-height', '0px')
    }
    return () => {
      document.documentElement.style.removeProperty('--desktop-titlebar-height')
      if (headerProps) {
        document.documentElement.style.removeProperty('--chat-header-height')
      }
    }
  }, [shouldRender, headerProps])

  useEffect(() => {
    if (!isDesktopChrome) return

    let cancelled = false
    const theme = mode === 'system' ? null : resolvedTheme

    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      if (cancelled) return
      try {
        await getCurrentWindow().setTheme(theme)
      } catch {
        // best effort
      }
    })

    return () => {
      cancelled = true
    }
  }, [isDesktopChrome, mode, resolvedTheme])

  /* ---- 窗口失焦态同步：原生应用失焦时标题栏与壳层控件柔和降对比度 ---- */
  useEffect(() => {
    if (!isDesktopChrome) return

    let cancelled = false
    let unlistenFocus: (() => void) | undefined
    const root = document.documentElement

    const setFocusedAttr = (focused: boolean) => {
      if (!cancelled) {
        root.dataset.windowFocused = focused ? 'true' : 'false'
      }
    }

    try {
      const win = getCurrentWindow()
      if (typeof win?.isFocused === 'function') {
        win
          .isFocused()
          .then(setFocusedAttr)
          .catch(() => {})
      }
      if (typeof win?.onFocusChanged === 'function') {
        win
          .onFocusChanged(({ payload }) => setFocusedAttr(Boolean(payload)))
          .then(fn => {
            if (cancelled) fn()
            else unlistenFocus = fn
          })
          .catch(() => {})
      }
    } catch {
      // best effort
    }

    return () => {
      cancelled = true
      unlistenFocus?.()
      delete root.dataset.windowFocused
    }
  }, [isDesktopChrome])

  /* ---- 导航（已移至 DesktopNavControls） ---- */
  if (!shouldRender) return null

  return (
    <header
      className="desktop-titlebar relative grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center bg-sidebar select-none"
      style={{ height: DESKTOP_TITLEBAR_HEIGHT, zIndex: DESKTOP_TITLEBAR_Z_INDEX }}
    >
      {/* ---- 左侧：平台占位 + 导航（非全高侧栏模式） ---- */}
      <div className="flex h-full shrink-0 items-center gap-1">
        {isDesktopChrome && platform === 'macos' ? (
          <div className="h-full shrink-0" style={{ width: DESKTOP_MACOS_TRAFFIC_LIGHTS_WIDTH }} />
        ) : (
          <div className="h-full shrink-0 w-1" />
        )}

        {showNav && <DesktopNavControls accent={hasUpdate} />}
      </div>

      {/* ---- 中间：拖拽区 / 嵌入的应用顶栏 ---- */}
      {headerProps ? (
        <div className="h-full min-w-0">
          <Header embedded {...headerProps} />
        </div>
      ) : (
        <div data-tauri-drag-region={isDesktopChrome || undefined} className="h-full min-w-0" />
      )}

      {/* ---- 右侧：Windows 控制按钮 / 留白 ---- */}
      {isDesktopChrome && platform === 'windows' ? (
        <WindowsControls />
      ) : (
        <div data-tauri-drag-region={isDesktopChrome || undefined} className="h-full w-2 shrink-0" />
      )}
    </header>
  )
}
