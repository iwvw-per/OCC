import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, CheckIcon, CloseIcon, FolderIcon, GlobeIcon, PlusIcon, SearchIcon } from '../../../components/Icons'
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui'
import { useDelayedRender } from '../../../hooks'
import { useInputCapabilities } from '../../../hooks/useInputCapabilities'
import { useDirectory } from '../../../contexts/useDirectory'
import type { SavedDirectory } from '../../../contexts/DirectoryContext.shared'
import { getDirectoryName, isSameDirectory } from '../../../utils/directoryUtils'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import { greetingSlotForHour, pickGreeting } from './welcomeGreetings'

interface WelcomeHeroProps {
  active: boolean
  /** 切换主机等场景下临时关闭自身过渡，避免与工作区平移动画打架 */
  disableTransition?: boolean
}

// 退场动画 300ms，延迟卸载多留 60ms 余量，避免淡出未完成就被移除。
const EXIT_DURATION_MS = 360


/**
 * 欢迎问候语：由调用方放在一整层居中的容器里（不再依附输入框位置）。
 * 项目角标不在这里——它作为 InputBox 的 topAccessory 与输入框同一 DOM 子树渲染，
 * 保证两者视觉上是一个整体、层级也一致。
 */
export function WelcomeHero({ active, disableTransition = false }: WelcomeHeroProps) {
  const { t } = useTranslation('chat')
  const shouldRender = useDelayedRender(active, EXIT_DURATION_MS)

  const slot = greetingSlotForHour(new Date().getHours())
  const pool = useMemo(() => {
    const raw = t(`emptyState.greetings.${slot}`, { returnObjects: true })
    return Array.isArray(raw) ? (raw as string[]) : []
    // t 的标识随语言切换而变化，足以驱动问候语池重建
  }, [t, slot])

  // 每次进入欢迎页随机挑一句，避免永远固定显示第一句
  const [seed] = useState(() => Math.random())
  const greeting = useMemo(() => pickGreeting(pool, () => seed), [pool, seed])

  if (!shouldRender) return null

  return (
    <div
      data-welcome-layer
      className={`pointer-events-none w-full ${
        disableTransition ? '' : 'transition-[opacity,transform] duration-300 ease-out'
      }`}
      style={{
        opacity: active ? 1 : 0,
        transform: active ? 'translateY(0)' : 'translateY(-20px)',
      }}
      aria-hidden={!active}
    >
      <h1 className="px-4 text-center text-ui-xl font-medium leading-snug text-balance text-text-100 sm:text-ui-settings-title">
        {greeting}
      </h1>
    </div>
  )
}

interface WelcomeProjectPillProps {
  active: boolean
  directory: string
  onSelectProject: (path: string) => void
  onClearProject: () => void
  onAddProject: () => void
}

const PILL_EXIT_MS = 200

/**
 * 项目选择角标：挂在输入框顶边（由调用方定位），与输入框同一个渲染子树。
 * active 翻 false 后延迟卸载，做淡出收尾。
 */
export function WelcomeProjectPill({
  active,
  directory,
  onSelectProject,
  onClearProject,
  onAddProject,
}: WelcomeProjectPillProps) {
  const { t } = useTranslation('chat')
  const { savedDirectories } = useDirectory()
  const { preferTouchUi } = useInputCapabilities()
  const shouldRender = useDelayedRender(active, PILL_EXIT_MS)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  // 退场时强制收起弹窗，无需 effect：open 直接与 active 相与。
  const effectiveOpen = open && active

  const current = useMemo(() => {
    if (!directory) return null
    return savedDirectories.find(project => isSameDirectory(project.path, directory)) ?? null
  }, [directory, savedDirectories])

  const displayName = current?.name || (directory ? getDirectoryName(directory) : '') || t('emptyState.noProject')

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return savedDirectories
    return savedDirectories.filter(project => {
      const name = project.name || getDirectoryName(project.path)
      return name.toLowerCase().includes(keyword)
    })
  }, [savedDirectories, query])

  if (!shouldRender) return null

  const close = () => {
    setOpen(false)
    setQuery('')
  }

  return (
    <Popover open={effectiveOpen} onOpenChange={next => (next ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={effectiveOpen}
          aria-label={`${t('emptyState.switchProject')}: ${displayName}`}
          className={cn(
            // 嵌在输入框外层托盘顶部的轻触发按钮（rounded-full 同心适配外圈 26px 托盘）
            'pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-ui-caption font-medium text-text-300 transition-[opacity,background-color,color] duration-150 hover:bg-hover hover:text-text-100',
            interactive.focusRingCompact,
            !active && 'opacity-0 pointer-events-none',
          )}
        >
          <FolderIcon className="size-3 shrink-0" />
          <span className="max-w-[180px] truncate">{displayName}</span>
          <ChevronDownIcon className={cn('size-3 shrink-0 opacity-70 transition-transform', effectiveOpen && 'rotate-180')} />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="top"
        className="w-64 p-0 rounded-xl border border-popover-border bg-menu shadow-floating"
        /**
         * 触摸端不让 Radix 自动把焦点交给内容里的第一个可聚焦元素。
         *
         * Radix Popover 默认会 focus 容器内首个可聚焦节点（这里就是搜索框），
         * 单靠 input 的 `autoFocus={false}` 拦不住它 —— 实测仍会聚焦并弹起软键盘，
         * 把项目列表整块遮住。直接取消这次自动聚焦，焦点留在触发按钮上。
         */
        onOpenAutoFocus={event => {
          if (preferTouchUi) event.preventDefault()
        }}
      >
        <div className="flex items-center gap-2 border-b border-edge-muted px-3 py-2">
          <SearchIcon className="size-3.5 shrink-0 text-text-400" />
          <input
            /**
             * 触摸端不自动聚焦。
             *
             * 移动端聚焦会立刻弹出软键盘，把项目列表整个遮住 —— 用户点这里是想
             * 切项目，不是想打字。桌面端保持「打开即可输入筛选」。
             */
            autoFocus={!preferTouchUi}
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('emptyState.searchProjects')}
            className="min-w-0 flex-1 bg-transparent text-ui-caption text-text-200 outline-none placeholder:text-text-400"
          />
          {query && (
            <button
              type="button"
              aria-label={t('sidebar.clearSearch')}
              onClick={() => setQuery('')}
              className={cn('shrink-0 text-text-400 hover:text-text-100', interactive.focusRingCompact)}
            >
              <CloseIcon className="size-3.5" />
            </button>
          )}
        </div>

        <div className="max-h-52 overflow-y-auto custom-scrollbar p-1.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-5 text-center text-ui-caption text-text-400">
              {t('emptyState.noMatchingProjects')}
            </div>
          ) : (
            filtered.map((project: SavedDirectory) => {
              const isCurrent = isSameDirectory(project.path, directory)
              return (
                <button
                  key={project.path}
                  type="button"
                  onClick={() => {
                    onSelectProject(project.path)
                    close()
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left',
                    interactive.row,
                  )}
                >
                  <FolderIcon className={cn('size-3.5 shrink-0', isCurrent ? 'text-accent-main-100' : 'text-text-400')} />
                  <span className="min-w-0 flex-1 truncate text-ui-caption text-text-200">
                    {project.name || getDirectoryName(project.path)}
                  </span>
                  {isCurrent && <CheckIcon className="size-3.5 shrink-0 text-success-100" />}
                </button>
              )
            })
          )}
        </div>

        <div className="border-t border-edge-muted p-1.5">
          <button
            type="button"
            onClick={() => {
              onAddProject()
              close()
            }}
            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-text-300', interactive.row)}
          >
            <PlusIcon className="size-3.5 shrink-0" />
            <span className="text-ui-caption">{t('emptyState.newProject')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClearProject()
              close()
            }}
            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-text-300', interactive.row)}
          >
            <GlobeIcon className="size-3.5 shrink-0" />
            <span className="text-ui-caption">{t('emptyState.workOutsideProject')}</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
