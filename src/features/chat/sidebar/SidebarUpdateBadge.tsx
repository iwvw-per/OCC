// ============================================
// SidebarUpdateBadge - 侧栏顶部的统一更新状态徽标
//
// 统一呈现完整的更新生命周期，贴在侧栏顶栏右侧（与左侧 DesktopNavControls
// 同高 h-7、同圆角 rounded-md，保持中性克制的站点壳层风格）：
//   1. available   — 检测到新版本且用户未忽略（桌面端 + Web 端均可见）
//   2. downloading — 桌面端后台下载中（带柔和底层进度填充）
//   3. installing  — 桌面端安装中
//   4. ready       — 桌面端安装完成，待重启生效
//   5. error       — 桌面端下载/安装失败，点击可查看原因并重试
//
// 点击统一跳转「关于」页，同时收起同版本的浮动 UpdateToast，避免重复打扰。
// ============================================

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../../utils/cn'
import { Button, NativeTooltip, Spinner } from '../../../components/ui'
import { AlertCircleIcon, ArrowUpIcon, CheckIcon, DownloadIcon } from '../../../components/Icons'
import { desktopUpdater, isDesktopUpdaterAvailable, type UpdaterProgress } from '../../../utils/desktopUpdater'
import {
  getReleaseManifestUrl,
  hasUpdateAvailable,
  updateStore,
  useUpdateStore,
  type UpdateState,
} from '../../../store/updateStore'

function useUpdaterProgress(): UpdaterProgress {
  return useSyncExternalStore(desktopUpdater.subscribe, desktopUpdater.getSnapshot, desktopUpdater.getSnapshot)
}

/** 下载进度百分比；服务端未给 Content-Length 时为 null（显示不定态） */
function readPercent(progress: UpdaterProgress): number | null {
  if (!progress.totalBytes || progress.totalBytes <= 0) return null
  const raw = Math.floor((progress.downloadedBytes / progress.totalBytes) * 100)
  return Math.max(0, Math.min(100, raw))
}

type UpdateBadgeView =
  | { kind: 'available'; version: string }
  | { kind: 'downloading'; percent: number | null }
  | { kind: 'installing' }
  | { kind: 'ready' }
  | { kind: 'error'; error: string | null }

/**
 * 综合桌面端 updater 进度与跨平台 updateStore 状态，解析徽标当前应展示的状态。
 * 桌面端活跃阶段（downloading / installing / ready / error）优先级高于静态的「有更新」。
 */
function resolveUpdateBadgeView(
  progress: UpdaterProgress,
  updateState: UpdateState,
  desktopAvailable: boolean,
): UpdateBadgeView | null {
  if (desktopAvailable) {
    if (progress.phase === 'ready') return { kind: 'ready' }
    if (progress.phase === 'installing') return { kind: 'installing' }
    if (progress.phase === 'downloading') return { kind: 'downloading', percent: readPercent(progress) }
    if (progress.phase === 'error') return { kind: 'error', error: progress.error }
  }

  if (hasUpdateAvailable(updateState) && updateState.latestRelease) {
    const latest = updateState.latestRelease
    if (updateState.dismissedVersion !== latest.version) {
      return {
        kind: 'available',
        version: latest.tagName || `v${latest.version}`,
      }
    }
  }

  return null
}

type DevMockPreset = UpdateBadgeView | null

const DEV_MOCK_CYCLE: DevMockPreset[] = [
  { kind: 'available', version: 'v2.2.54' },
  { kind: 'downloading', percent: 64 },
  { kind: 'downloading', percent: null },
  { kind: 'installing' },
  { kind: 'ready' },
  { kind: 'error', error: 'network timeout' },
  null,
]

/**
 * 仅本地开发（非测试）启用：默认展示第一个 mock 态，方便直接在顶栏观察样式；
 * 右键徽标循环切换全部 6 种状态（含关闭 mock 回到真实态），也可在控制台调用
 * `window.__setUpdateBadgeMock(...)` 指定任意态。生产构建会被完全 tree-shake。
 */
const IS_DEV_PREVIEW = Boolean(import.meta.env.DEV && !import.meta.env.VITEST)

function useDevBadgeMock(): {
  mockView: DevMockPreset
  cycleMock: () => void
} {
  const [index, setIndex] = useState<number>(0)
  const [override, setOverride] = useState<DevMockPreset | undefined>(undefined)

  useEffect(() => {
    if (!IS_DEV_PREVIEW || typeof window === 'undefined') return
    const win = window as Window & { __setUpdateBadgeMock?: (next: DevMockPreset) => void }
    win.__setUpdateBadgeMock = (next: DevMockPreset) => {
      setOverride(next)
    }
    return () => {
      delete win.__setUpdateBadgeMock
    }
  }, [])

  const cycleMock = useCallback(() => {
    if (!IS_DEV_PREVIEW) return
    setOverride(undefined)
    setIndex(prev => (prev + 1) % DEV_MOCK_CYCLE.length)
  }, [])

  if (!IS_DEV_PREVIEW) {
    return { mockView: null, cycleMock }
  }
  return {
    mockView: override !== undefined ? override : DEV_MOCK_CYCLE[index],
    cycleMock,
  }
}

interface SidebarUpdateBadgeProps {
  /** 点击后跳到「关于」页 */
  onOpenAbout: () => void
  className?: string
}

export function SidebarUpdateBadge({ onOpenAbout, className }: SidebarUpdateBadgeProps) {
  const { t } = useTranslation('settings')
  const progress = useUpdaterProgress()
  const updateState = useUpdateStore()
  const desktopAvailable = isDesktopUpdaterAvailable()
  const { mockView, cycleMock } = useDevBadgeMock()
  const realView = resolveUpdateBadgeView(progress, updateState, desktopAvailable)
  const view = realView ?? mockView
  const isMocked = realView === null && mockView !== null

  const handleClick = useCallback(() => {
    updateStore.hideToastForCurrentVersion()
    // Dev 样式预览态不触发真实的下载或重启，点击跳「关于」页即可
    if (isMocked) {
      onOpenAbout()
      return
    }
    if (desktopAvailable && view?.kind === 'available') {
      const latest = updateState.latestRelease
      void desktopUpdater.installLatest(latest ? getReleaseManifestUrl(latest) : undefined)
      return
    }
    if (desktopAvailable && view?.kind === 'ready') {
      void desktopUpdater.relaunchApp().catch(() => {
        onOpenAbout()
      })
      return
    }
    onOpenAbout()
  }, [desktopAvailable, isMocked, onOpenAbout, updateState.latestRelease, view?.kind])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!IS_DEV_PREVIEW) return
      e.preventDefault()
      cycleMock()
    },
    [cycleMock],
  )

  if (!view) return null

  const label =
    view.kind === 'ready'
      ? t('about.badgeReady')
      : view.kind === 'installing'
        ? t('about.badgeInstalling')
        : view.kind === 'downloading'
          ? view.percent === null
            ? t('about.badgeDownloadingUnknown')
            : t('about.badgeDownloading', { percent: view.percent })
          : view.kind === 'error'
            ? t('about.badgeError')
            : t('about.badgeAvailable')

  const hint =
    view.kind === 'ready'
      ? t('about.badgeReadyHint')
      : view.kind === 'installing'
        ? t('about.badgeInstallingHint')
        : view.kind === 'downloading'
          ? t('about.badgeDownloadingHint')
          : view.kind === 'error'
            ? view.error
              ? t('about.badgeErrorHint', { error: view.error })
              : t('about.badgeErrorHintUnknown')
            : desktopAvailable
              ? t('about.badgeAvailableDesktopHint', { version: view.version })
              : t('about.badgeAvailableHint', { version: view.version })

  const buttonVariant =
    view.kind === 'error'
      ? 'danger'
      : view.kind === 'available' || view.kind === 'ready'
        ? 'primary'
        : 'secondary'

  const stateClass =
    view.kind === 'ready'
      ? 'bg-success-100 text-oncolor-100 hover:bg-success-100/90 active:bg-success-100/80'
      : view.kind === 'downloading' || view.kind === 'installing'
        ? 'border-edge text-text-100'
        : undefined

  const percent = view.kind === 'downloading' ? view.percent : null

  return (
    <NativeTooltip>
      <Button
        variant={buttonVariant}
        size="sm"
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        title={hint}
        aria-label={hint}
        data-update-badge={view.kind}
        className={cn(
          'relative h-7 shrink-0 overflow-hidden rounded-lg px-2.5 text-ui-xs tabular-nums',
          stateClass,
          className,
        )}
      >
        {percent !== null && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 bg-accent-main-100/22 transition-[width] duration-200"
            style={{ width: `${percent}%` }}
          />
        )}
        <span className="relative z-10 inline-flex items-center gap-1.5">
          {view.kind === 'ready' ? (
            <CheckIcon size={12} className="shrink-0" />
          ) : view.kind === 'error' ? (
            <AlertCircleIcon size={12} className="shrink-0" />
          ) : view.kind === 'available' ? (
            <ArrowUpIcon size={12} className="shrink-0" />
          ) : view.kind === 'downloading' ? (
            percent === null ? (
              <Spinner size="xs" tone="accent" className="shrink-0" />
            ) : (
              <DownloadIcon size={12} className="shrink-0 text-accent-main-100" />
            )
          ) : (
            <Spinner size="xs" tone="accent" className="shrink-0" />
          )}
          <span className="shrink-0 whitespace-nowrap">{label}</span>
        </span>
      </Button>
    </NativeTooltip>
  )
}
