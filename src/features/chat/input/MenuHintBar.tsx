import { useTranslation } from 'react-i18next'
import { useInputCapabilities } from '../../../hooks/useInputCapabilities'
import { cn } from '../../../utils/cn'

interface MenuHintBarProps {
  /** 「确认」与「执行」两种文案二选一 */
  confirmLabel?: 'enterRun' | 'enterConfirmShort'
  /** 额外的右侧提示（可选） */
  trailing?: string
  className?: string
}

/**
 * MenuHintBar — 斜杠命令菜单 / @ 提及菜单共用的键盘提示条。
 *
 * 从「独立一行」改成「叠在列表底部的浮层」：
 *   - 原来是一条 `py-1.5 + border-t` 的独立行，实测吃掉 31px 高度，
 *     而它只是三个不会变的快捷键说明，占比过高；
 *   - 现在绝对定位在列表底部，不参与流内布局，菜单总高直接省掉 31px，
 *     同一屏能多显示约一条选项；
 *   - 列表底部补 `pb` 预留空间，最后一项不会被提示条压住；
 *   - 底部渐隐遮罩让提示条与列表内容自然过渡，不会出现硬边。
 *
 * 触摸端没有物理键盘，提示无意义，继续在 `md` 以下隐藏。
 */
export function MenuHintBar({ confirmLabel = 'enterRun', trailing, className }: MenuHintBarProps) {
  const { t } = useTranslation('common')
  const { preferTouchUi } = useInputCapabilities()
  // 触摸端（含横屏/平板等宽屏触摸设备）没有物理键盘，不显示 ↑↓/Enter/Esc 提示。
  if (preferTouchUi) return null

  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 hidden md:flex flex-col',
        className,
      )}
    >
      {/* 上方的短渐变负责柔化边界：让滚动到这里的列表项逐渐「沉」进底色，
          而不是被一条实线切断。只有 12px 高，不承担文字底衬。 */}
      <div className="h-3 bg-gradient-to-t from-input to-transparent" />
      {/* 文字行用实色底：此前整条都是渐变（中段 95% 透明、顶部全透明），
          最后一项的标题会从透明处透出来，和提示文字叠成一团。
          实色底让提示始终清晰可读，视觉上也更像菜单的「页脚」。 */}
      <div className="flex items-center gap-2.5 bg-input px-3 pb-1.5 pt-0.5 text-ui-xs text-text-500">
        <span className="whitespace-nowrap">{t('upDownSelect')}</span>
        <span className="whitespace-nowrap">{t(confirmLabel)}</span>
        <span className="whitespace-nowrap">{t('escCancel')}</span>
        {trailing && <span className="ml-auto truncate">{trailing}</span>}
      </div>
    </div>
  )
}
