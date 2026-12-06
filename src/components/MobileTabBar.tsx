import { memo, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { MessageSquareIcon, SidebarIcon, AppWindowIcon, SettingsIcon } from './Icons'
import { cn } from '../utils/cn'

// ============================================
// MobileTabBar — 手机端底部主导航
//
// 参考 ChatGPT / Claude 移动端：底部 Tab 恒久可见、一指可达，取代
// 「全靠全屏抽屉 + 手势」的隐藏式导航。这里作为应用外壳的一个 flex 行
// 参与布局（而非悬浮层），因此不会和底部输入框抢位置；键盘弹起时由
// [data-keyboard-open] 隐藏，把空间让给输入框。
//
// 保留侧栏抽屉：点「会话」Tab 仍是从左侧滑出会话列表（不是切换内容页）。
// ============================================

export type MobileTab = 'chat' | 'sessions' | 'workspace' | 'settings'

interface TabDef {
  id: MobileTab
  labelKey: string
  Icon: ComponentType<{ size?: number }>
}

const TABS: TabDef[] = [
  { id: 'chat', labelKey: 'tabbar.chat', Icon: MessageSquareIcon },
  { id: 'sessions', labelKey: 'tabbar.sessions', Icon: SidebarIcon },
  { id: 'workspace', labelKey: 'tabbar.workspace', Icon: AppWindowIcon },
  { id: 'settings', labelKey: 'tabbar.settings', Icon: SettingsIcon },
]

interface MobileTabBarProps {
  active: MobileTab | null
  onSelect: (tab: MobileTab) => void
}

export const MobileTabBar = memo(function MobileTabBar({ active, onSelect }: MobileTabBarProps) {
  const { t } = useTranslation(['chat', 'common'])

  return (
    <nav
      data-mobile-tabbar
      aria-label={t('tabbar.ariaLabel')}
      className="shrink-0 flex items-stretch border-t border-edge bg-bg-000/95 supports-[backdrop-filter]:bg-bg-000/80 supports-[backdrop-filter]:backdrop-blur-sm"
      style={{ paddingBottom: 'var(--safe-area-inset-bottom, 0px)' }}
    >
      {TABS.map(({ id, labelKey, Icon }) => {
        const isActive = active === id
        return (
          <button
            key={id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelect(id)}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 min-h-[3.25rem] text-ui-xs font-medium',
              'transition-colors',
              isActive ? 'text-accent-main-100' : 'text-text-400 hover:text-text-100',
            )}
          >
            <Icon size={20} />
            <span className="whitespace-nowrap">{t(labelKey)}</span>
          </button>
        )
      })}
    </nav>
  )
})
