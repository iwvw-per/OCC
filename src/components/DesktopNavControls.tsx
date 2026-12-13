import { memo, useCallback } from 'react'
import { SettingsIcon, SidebarCloseIcon, SidebarOpenIcon } from './Icons'
import { IconButton } from './ui'
import { useTranslation } from 'react-i18next'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'

/**
 * 桌面端导航控件组：侧栏开关 + 设置。
 *
 * 按钮统一使用项目的标准 IconButton（md、ghost 圆角），与对话顶栏面板按钮
 * （窗口控制按钮左侧那一排）完全一致：同尺寸、同图标大小、同 hover 交互、同间距。
 *
 * 在 Windows 全高侧栏布局中放在侧边栏顶部工具栏；在其他桌面模式下放在标题栏左侧。
 */
interface DesktopNavControlsProps {
  /** 侧栏开关：传入时显示为带展开态高亮的开关按钮 */
  sidebarOpen?: boolean
  onToggleSidebar?: () => void
  /** 设置按钮的 accent（更新可用）样式 */
  accent?: boolean
  /** 收起态：只渲染侧栏开关，其余导航按钮隐藏（空间不足时） */
  showExtra?: boolean
}

export const DesktopNavControls = memo(function DesktopNavControls({
  sidebarOpen,
  onToggleSidebar,
  accent = false,
  showExtra = true,
}: DesktopNavControlsProps) {
  const { t } = useTranslation('components')

  const handleOpenSettings = useCallback(() => {
    window.dispatchEvent(new CustomEvent('titlebar:open-settings'))
  }, [])

  // 与 36px 桌面顶栏匹配：28px 高、15px 图标、低存在感默认色（hover 再点亮）。
  // 侧栏开关复用 Header 面板按钮同款 interactive.toggleActive 切换态，展开/收起图标随态切换。
  const btnClass = cn('h-7 w-7 text-text-200 hover:text-text-100', interactive.subtle)
  const toggleBtnClass = cn(
    'h-7 w-8',
    interactive.subtle,
    sidebarOpen ? interactive.toggleActive : 'text-text-200 hover:text-text-100',
  )

  return (
    <>
      {onToggleSidebar && (
        <IconButton
          aria-label={t(sidebarOpen ? 'desktopTitlebar.collapseSidebar' : 'desktopTitlebar.expandSidebar')}
          title={t(sidebarOpen ? 'desktopTitlebar.collapseSidebar' : 'desktopTitlebar.expandSidebar')}
          onClick={onToggleSidebar}
          aria-pressed={sidebarOpen}
          className={toggleBtnClass}
        >
          {sidebarOpen ? <SidebarCloseIcon size={15} /> : <SidebarOpenIcon size={15} />}
        </IconButton>
      )}

      {showExtra && (
        <IconButton
          aria-label={t('desktopTitlebar.openSettings')}
          title={t('desktopTitlebar.openSettings')}
          onClick={handleOpenSettings}
          className={cn(btnClass, accent ? 'text-accent-main-100' : undefined)}
        >
          <SettingsIcon size={15} />
        </IconButton>
      )}
    </>
  )
})