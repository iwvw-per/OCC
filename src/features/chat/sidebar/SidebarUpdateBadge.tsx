// ============================================
// SidebarUpdateBadge - 侧栏顶部的更新进度徽标
//
// 桌面端自动更新在后台静默下载，过程中用户看不到任何反馈：设置页要点进去
// 才知道进度。这个徽标把「正在下载 / 正在安装 / 就绪待重启」三个阶段直接
// 挂在侧栏顶栏，随时可见且不占额外行高。
//
// 只读桌面端 updater 的进度，不自己发起任何请求：
//   - 数据源是 desktopUpdater 的 progress（downloading/installing/ready）
//   - 点击跳「关于」页，那里才有重装 / 重启等完整操作
//
// 网页端与移动端不渲染：前者没有自更新，后者走 APK 安装包流程。
// ============================================

import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import { Spinner } from '../../../components/ui/Spinner'
import { CheckIcon, DownloadIcon } from '../../../components/Icons'
import { desktopUpdater, isDesktopUpdaterAvailable, type UpdaterProgress } from '../../../utils/desktopUpdater'

function useUpdaterProgress(): UpdaterProgress {
  return useSyncExternalStore(desktopUpdater.subscribe, desktopUpdater.getSnapshot, desktopUpdater.getSnapshot)
}

/** 下载进度百分比；服务端未给 Content-Length 时为 null（显示不定态） */
function readPercent(progress: UpdaterProgress): number | null {
  if (!progress.totalBytes || progress.totalBytes <= 0) return null
  const raw = Math.floor((progress.downloadedBytes / progress.totalBytes) * 100)
  return Math.max(0, Math.min(100, raw))
}

interface SidebarUpdateBadgeProps {
  /** 点击后跳到「关于」页 */
  onOpenAbout: () => void
  className?: string
}

export function SidebarUpdateBadge({ onOpenAbout, className }: SidebarUpdateBadgeProps) {
  const { t } = useTranslation('settings')
  const progress = useUpdaterProgress()

  if (!isDesktopUpdaterAvailable()) return null
  if (progress.phase === 'idle' || progress.phase === 'checking' || progress.phase === 'error') return null

  const percent = readPercent(progress)
  const downloading = progress.phase === 'downloading'
  const ready = progress.phase === 'ready'

  const label = ready
    ? t('about.badgeReady')
    : downloading
      ? percent === null
        ? t('about.badgeDownloadingUnknown')
        : t('about.badgeDownloading', { percent })
      : t('about.badgeInstalling')

  const title = ready
    ? t('about.badgeReadyHint')
    : downloading
      ? t('about.badgeDownloadingHint')
      : t('about.badgeInstallingHint')

  return (
    <button
      type="button"
      onClick={onOpenAbout}
      title={title}
      aria-label={title}
      data-update-badge
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2',
        'text-ui-xs font-medium tabular-nums',
        'transition-colors duration-150',
        ready
          ? 'border-success-100/35 bg-success-bg text-success-100'
          : 'border-accent-main-100/30 bg-accent-main-100/10 text-accent-main-100',
        interactive.subtle,
        className,
      )}
    >
      {ready ? (
        <CheckIcon size={11} className="shrink-0" />
      ) : downloading ? (
        percent === null ? (
          <Spinner size="xs" tone="current" className="shrink-0" />
        ) : (
          <DownloadIcon size={11} className="shrink-0" />
        )
      ) : (
        <Spinner size="xs" tone="current" className="shrink-0" />
      )}
      <span className="shrink-0 whitespace-nowrap">{label}</span>
    </button>
  )
}
