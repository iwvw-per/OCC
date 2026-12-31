// ============================================
// SlashCommandMenu Component
// 斜杠命令选择菜单
// ============================================

import { useState, useEffect, useLayoutEffect, useRef, useImperativeHandle, forwardRef, useMemo } from 'react'
import type { ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { getCommands, getCachedCommands, type Command } from '../../api/command'
import {
  AlertCircleIcon,
  AppWindowIcon,
  ArchiveIcon,
  AutomationIcon,
  BotIcon,
  CodeIcon,
  EyeIcon,
  GitDiffIcon,
  GlobeIcon,
  HandIcon,
  LightbulbIcon,
  NewChatIcon,
  PaperclipIcon,
  SearchIcon,
  SkillsIcon,
  StatsIcon,
  TargetIcon,
  TerminalIcon,
} from '../../components/Icons'
import { apiErrorHandler } from '../../utils'
import { scrollItemIntoView } from '../../utils/scrollUtils'
import { NativeTooltip } from '../../components/ui'
import { MenuHintBar } from '../chat/input/MenuHintBar'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'

// ============================================
// Types
// ============================================

interface CommandIconMeta {
  Icon: ComponentType<{ size?: number; className?: string }>
  tone: string
}

const COMMAND_ICON_MAP: Record<string, CommandIconMeta> = {
  init: { Icon: LightbulbIcon, tone: 'text-info-100' },
  review: { Icon: GitDiffIcon, tone: 'text-tool-plan' },
  goal: { Icon: TargetIcon, tone: 'text-warning-100' },
  automation: { Icon: AutomationIcon, tone: 'text-accent-main-100' },
  opencode: { Icon: BotIcon, tone: 'text-accent-main-100' },
  report: { Icon: AlertCircleIcon, tone: 'text-danger-100' },
  browser: { Icon: GlobeIcon, tone: 'text-info-100' },
  'open-code-review': { Icon: CodeIcon, tone: 'text-tool-write' },
  anysearch: { Icon: SearchIcon, tone: 'text-tool-search' },
  caveman: { Icon: HandIcon, tone: 'text-warning-100' },
  'cua-driver': { Icon: AppWindowIcon, tone: 'text-tool-network' },
  diagnose: { Icon: StatsIcon, tone: 'text-tool-task' },
  'ego-browser': { Icon: EyeIcon, tone: 'text-success-100' },
  'find-skills': { Icon: SkillsIcon, tone: 'text-tool-question' },
  new: { Icon: NewChatIcon, tone: 'text-success-100' },
  compact: { Icon: ArchiveIcon, tone: 'text-tool-default' },
}

const FALLBACK_COMMAND_TONES = [
  'text-info-100',
  'text-success-100',
  'text-warning-100',
  'text-danger-100',
  'text-tool-plan',
  'text-tool-search',
  'text-tool-write',
  'text-tool-task',
  'text-tool-question',
]

function resolveCommandIconMeta(command: Command): CommandIconMeta {
  const mapped = COMMAND_ICON_MAP[command.name.toLowerCase()]
  if (mapped) return mapped
  let hash = 0
  for (const char of command.name) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }
  const tone = FALLBACK_COMMAND_TONES[hash % FALLBACK_COMMAND_TONES.length] ?? 'text-tool-default'
  return {
    Icon: command.source === 'skill' ? SkillsIcon : TerminalIcon,
    tone,
  }
}

interface SlashCommandMenuProps {
  isOpen: boolean
  query: string // "/" 之后的文本
  rootPath?: string // 用于 API 调用
  serverId?: string // 当前会话所在服务器（多 harness 下命令列表按服务器隔离）
  onSelect: (command: Command) => void
  onClose: () => void
  /** 是否在列表首项显示「上传附件」入口 */
  showUploadAttachment?: boolean
  onUploadAttachment?: () => void
}

// 暴露给父组件的方法
export interface SlashCommandMenuHandle {
  moveUp: () => void
  moveDown: () => void
  selectCurrent: () => void
  getSelectedCommand: () => Command | null
}

// ============================================
// SlashCommandMenu Component
// ============================================

export const SlashCommandMenu = forwardRef<SlashCommandMenuHandle, SlashCommandMenuProps>(function SlashCommandMenu(
  { isOpen, query, rootPath, serverId, onSelect, onClose, showUploadAttachment = false, onUploadAttachment },
  ref,
) {
  const { t } = useTranslation(['commands', 'common'])
  const isMobile = useIsMobile()
  const { preferTouchUi } = useInputCapabilities()
  // 触摸设备优先于屏幕宽度：横屏手机 / 平板没有键盘，也要走触摸布局并隐藏键盘态。
  const touchUi = isMobile || preferTouchUi
  const [commands, setCommands] = useState<Command[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [loading, setLoading] = useState(false)
  /** 列表是否已向上滚动（决定顶部渐隐遮罩是否显示） */
  const [scrolled, setScrolled] = useState(false)

  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const keyboardNavRef = useRef(false)
  const [dynamicMaxHeight, setDynamicMaxHeight] = useState<number | undefined>(undefined)
  const [isVisible, setIsVisible] = useState(false)
  // 卸载延迟必须覆盖收起动画（grid 260ms + 内容 140ms），否则收起会被硬切断。
  const shouldRender = useDelayedRender(isOpen, 180)
  const requestIdRef = useRef(0)

  useEffect(() => {
    let frameId: number | null = null
    if (shouldRender && isOpen) {
      frameId = requestAnimationFrame(() => setIsVisible(true))
    } else {
      frameId = requestAnimationFrame(() => setIsVisible(false))
    }
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [shouldRender, isOpen])
  const uploadLabel = t('slashCommand.uploadAttachment')
  const uploadDescription = t('slashCommand.uploadAttachmentDesc')
  const showUpload = useMemo(() => {
    if (!isOpen || !showUploadAttachment || !onUploadAttachment) return false
    const lowerQuery = query.toLowerCase()
    if (lowerQuery === '') return true
    return (
      uploadLabel.toLowerCase().includes(lowerQuery) ||
      uploadDescription.toLowerCase().includes(lowerQuery)
    )
  }, [isOpen, showUploadAttachment, onUploadAttachment, query, uploadLabel, uploadDescription])

  const filteredCommands = useMemo(() => {
    if (!isOpen) return []

    const lowerQuery = query.toLowerCase()
    const matched = commands.filter(
      cmd => cmd.name.toLowerCase().includes(lowerQuery) || cmd.description?.toLowerCase().includes(lowerQuery),
    )
    return [
      ...matched.filter(cmd => cmd.source !== 'skill'),
      ...matched.filter(cmd => cmd.source === 'skill'),
    ]
  }, [commands, isOpen, query])
  const groupedCommands = useMemo(() => {
    const groups = [
      {
        key: 'commands' as const,
        labelKey: 'slashCommand.commands',
        items: filteredCommands.filter(cmd => cmd.source !== 'skill'),
      },
      {
        key: 'skills' as const,
        labelKey: 'slashCommand.skills',
        items: filteredCommands.filter(cmd => cmd.source === 'skill'),
      },
    ].filter(group => group.items.length > 0)
    let offset = showUpload ? 1 : 0
    return groups.map(group => {
      const startIndex = offset
      offset += group.items.length
      return { ...group, startIndex }
    })
  }, [filteredCommands, showUpload])
  const entryCount = filteredCommands.length + (showUpload ? 1 : 0)
  const activeIndex = entryCount === 0 ? 0 : Math.min(selectedIndex, entryCount - 1)

  // 动态计算菜单最大高度，防止在小屏幕上被 header 遮挡
  useLayoutEffect(() => {
    let frameId: number | null = null
    let resizeRaf = 0
    // 阴影元素缓存：菜单开期内 header/阴影不变，避免每次 resize 都 querySelector。
    // undefined=未查询, null=查询过但未找到, HTMLElement=已找到
    let shadowEl: HTMLElement | null | undefined = undefined

    const calculate = () => {
      const el = menuRef.current
      if (!el) {
        setDynamicMaxHeight(undefined)
        return
      }
      const parent = el.offsetParent as HTMLElement | null
      if (!parent) {
        setDynamicMaxHeight(undefined)
        return
      }
      if (shadowEl === undefined) {
        shadowEl =
          parent
            .closest<HTMLElement>('[data-chat-pane-root]')
            ?.querySelector<HTMLElement>('[data-chat-header-shadow]') ?? null
      }
      const parentRect = parent.getBoundingClientRect()
      // 阴影底边 = 菜单顶部不可越过的线（header + 渐变阴影）。
      // 直接测量阴影元素，不硬编码高度，兼容 --app-safe-top 与未来调整。
      const ceiling = shadowEl ? shadowEl.getBoundingClientRect().bottom : 0
      // 可用空间 = 父容器顶部 - 阴影底边 - 顶部留白(8px)
      const available = parentRect.top - ceiling - 8
      /**
       * 只有真的「放不下」时才压高度。
       *
       * 旧阈值 360：可用空间 ≥360 就交回给 CSS 的默认上限（当时是 320），
       * 等于无论如何都封在 320 左右。现在默认上限提到 520，阈值同步提到 520，
       * 否则可用空间 400~520 之间会被错误地压到 400 出头。
       */
      if (available > 0 && available < 520) {
        setDynamicMaxHeight(available)
      } else {
        setDynamicMaxHeight(undefined)
      }
    }

    // rAF 合并同帧多次 resize（移动端键盘弹出/收起会高频触发）
    const onResize = () => {
      if (resizeRaf) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0
        calculate()
      })
    }

    if (isOpen) {
      frameId = requestAnimationFrame(calculate)
    } else {
      frameId = requestAnimationFrame(() => setDynamicMaxHeight(undefined))
    }

    window.addEventListener('resize', onResize)
    window.visualViewport?.addEventListener('resize', onResize)
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      window.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('resize', onResize)
    }
  }, [isOpen])

  // 加载命令列表
  useEffect(() => {
    if (!isOpen) return

    // 先用缓存同步渲染：命中缓存时面板瞬间出现，不再闪「加载中」。
    // 缓存里的旧数据可能缺刚装的 skill，随后静默刷新补上。
    const cached = getCachedCommands(rootPath, serverId)
    if (cached) {
      // 缓存同步渲染是刻意选择：命中缓存时面板瞬间出现，不闪「加载中」。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCommands(cached)
      setSelectedIndex(0)
      setLoading(false)
    } else {
      // 无缓存（首次打开 / 切到新目录）：清掉上一次的列表，
      // 否则会短暂显示上一个目录的命令，看起来像串台。
      setCommands([])
    }

    const frameId = requestAnimationFrame(() => {
      const requestId = ++requestIdRef.current
      // 已有缓存时不显示 loading：这是后台刷新，不该让用户看到加载态
      if (!cached) setLoading(true)

      getCommands(rootPath, serverId)
        .then(cmds => {
          if (requestId !== requestIdRef.current) return
          setCommands(cmds)
          setSelectedIndex(0)
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          apiErrorHandler('load commands', err)
          // 刷新失败时保留已有缓存，不要清空列表（否则面板会从有内容变成空）
          if (!cached) setCommands([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, rootPath, serverId])

  // query 变化时重置选中项
  useEffect(() => {
    if (!isOpen) return

    const frameId = requestAnimationFrame(() => {
      setSelectedIndex(0)
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, query])

  // 滚动选中项到可见区域
  useLayoutEffect(() => {
    if (!keyboardNavRef.current) return
    keyboardNavRef.current = false
    if (!listRef.current) return
    const selectedEl = listRef.current.querySelector<HTMLElement>(`[data-slash-index="${activeIndex}"]`)
    if (selectedEl) {
      scrollItemIntoView(listRef.current, selectedEl)
    }
  }, [activeIndex])

  /**
   * 顶部渐隐遮罩的显隐：只有列表真的滚上去之后才显示。
   *
   * 静止在顶部时加遮罩会白白压暗第一项；滚动后才有「上面还有内容」的提示意义。
   * 用 1px 阈值而不是 0：某些设备/缩放下 scrollTop 会有 0.5 级的抖动，
   * 严格等于 0 判定会让遮罩在静止时闪烁。
   */
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const sync = () => setScrolled(el.scrollTop > 1)
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    return () => el.removeEventListener('scroll', sync)
  }, [isOpen, filteredCommands.length])

  // 暴露方法给父组件
  useImperativeHandle(
    ref,
    () => ({
      moveUp: () => {
        keyboardNavRef.current = true
        setSelectedIndex(prev => (prev <= 0 ? Math.max(0, entryCount - 1) : prev - 1))
      },
      moveDown: () => {
        keyboardNavRef.current = true
        setSelectedIndex(prev => (prev >= entryCount - 1 ? 0 : prev + 1))
      },
      selectCurrent: () => {
        if (showUpload && activeIndex === 0) {
          onUploadAttachment?.()
          return
        }
        const commandOffset = showUpload ? 1 : 0
        const selected = filteredCommands[activeIndex - commandOffset]
        if (selected) {
          onSelect(selected)
        }
      },
      getSelectedCommand: () => {
        if (showUpload && activeIndex === 0) return null
        return filteredCommands[activeIndex - (showUpload ? 1 : 0)] || null
      },
    }),
    [filteredCommands, activeIndex, entryCount, onSelect, onUploadAttachment, showUpload],
  )

  // 点击外部关闭。
  // 加号按钮是菜单的开关，pointerdown 若先于 click 触发关闭，React 重渲染后
  // click 看到的就是关闭态并立刻重新打开，表现为「怎么点都关不掉」。
  // 因此跳过开关自身的 pointerdown，把开合完全交给它的 click 处理。
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (target instanceof Element && target.closest('[data-slash-command-trigger]')) return
      if (menuRef.current && !menuRef.current.contains(target)) {
        onClose()
      }
    }
    if (isOpen) {
      document.addEventListener('pointerdown', handleClickOutside)
      return () => document.removeEventListener('pointerdown', handleClickOutside)
    }
  }, [isOpen, onClose])

  if (!shouldRender) return null

  return (
    // 与 QuestionDialog / PermissionDialog 保持同一套进出场：纯 GPU 合成 opacity + translateY(8px → 0px)，
    // 避免 grid-template-rows 布局动画在收起/展开时引发圆角裁切与重排抖动。
    <div
      ref={menuRef}
      data-dropdown-open={isOpen || undefined}
      className={`absolute inset-x-0 bottom-full -mb-px z-50 flex flex-col bg-sidebar border border-edge-muted border-b-0 rounded-t-composer-tray p-1 pb-0.5 overflow-hidden ${
        isVisible ? 'rounded-b-none' : 'rounded-b-composer-tray'
      }`}
      style={{
        opacity: isVisible ? 1 : 0,
        transform: isVisible ? 'translateY(0px)' : 'translateY(8px)',
        pointerEvents: isOpen ? 'auto' : 'none',
        transition: isVisible
          ? 'opacity 180ms var(--motion-popup-easing), transform 180ms var(--motion-popup-easing), border-radius 180ms var(--motion-popup-easing)'
          : 'opacity 120ms cubic-bezier(0.4, 0, 1, 1), transform 120ms cubic-bezier(0.4, 0, 1, 1), border-radius 120ms cubic-bezier(0.4, 0, 1, 1)',
        maxHeight: dynamicMaxHeight
          ? `${dynamicMaxHeight}px`
          : touchUi
            ? 'min(360px, 52dvh)'
            : 'min(520px, calc(100dvh - 10rem))',
      }}
    >
      <div className="flex-1 min-h-0 flex flex-col bg-input border border-input-border/80 rounded-composer overflow-hidden relative">
        {/* 顶部渐隐：列表向上滚动后淡出上边缘，暗示「上面还有内容」。
          与底部提示条的渐隐同一手法（from-input 到透明），保持上下呼应。
          放在列表外层而非滚动容器内，避免随内容一起滚动。 */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-input to-transparent transition-opacity duration-150 ${
            scrolled ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {/* Items List — 底部留出提示条高度，最后一项不被浮层压住 */}
        <div ref={listRef} className="flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 p-1.5 pb-9">
          {showUpload && (
            <NativeTooltip>
              <button
                type="button"
                data-slash-index={0}
                title={uploadDescription}
                className={
                  touchUi
                    ? `w-full shrink-0 min-h-11 px-3 py-2 flex flex-col items-start justify-center gap-0.5 text-left rounded-xl transition-colors text-text-200 active:bg-selected`
                    : `w-full shrink-0 px-3 py-1.5 flex items-center gap-2 text-left rounded-2xl transition-colors ${
                        activeIndex === 0
                          ? 'bg-selected text-text-100 shadow-inset-edge'
                          : 'text-text-200 hover:bg-hover'
                      }`
                }
                onClick={() => onUploadAttachment?.()}
                onPointerEnter={() => {
                  keyboardNavRef.current = false
                  setSelectedIndex(0)
                }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="flex size-6 shrink-0 items-center justify-center text-tool-read"
                    aria-hidden="true"
                  >
                    <PaperclipIcon size={15} />
                  </span>
                  <span className="text-ui-base font-medium flex-shrink-0 leading-5 whitespace-nowrap text-text-100">
                    {uploadLabel}
                  </span>
                </span>
                <div className={touchUi ? 'w-full min-w-0' : 'flex-1 min-w-0'}>
                  <div className="text-ui-caption text-text-400 truncate">{uploadDescription}</div>
                </div>
              </button>
            </NativeTooltip>
          )}

          {loading && <div className="px-2 py-4 text-center text-ui-base text-text-400">{t('common:loading')}</div>}

          {!loading && entryCount === 0 && (
            <div className="px-2 py-4 text-center text-ui-base text-text-400">
              {query ? t('slashCommand.noMatchingCommands') : t('slashCommand.noCommandsAvailable')}
            </div>
          )}

          {groupedCommands.map(group => (
            <div
              key={group.key}
              role="group"
              aria-label={t(group.labelKey)}
              className="mt-1 flex shrink-0 flex-col gap-0.5 first:mt-0"
            >
              <div className="px-3 pb-0.5 pt-1 text-ui-xs font-medium tracking-wide text-text-500">
                {t(group.labelKey)}
              </div>
              {group.items.map((cmd, itemIndex) => {
                const index = group.startIndex + itemIndex
                const { Icon, tone } = resolveCommandIconMeta(cmd)
                const iconTile = (
                  <span
                    className={`flex size-6 shrink-0 items-center justify-center ${tone}`}
                    aria-hidden="true"
                  >
                    <Icon size={15} />
                  </span>
                )
                return (
                  <NativeTooltip key={cmd.name}>
                    <button
                      type="button"
                      data-slash-index={index}
                      title={cmd.description}
                      className={
                        touchUi
                          ? `w-full shrink-0 min-h-11 px-3 py-2 flex flex-col items-start justify-center gap-0.5 text-left rounded-xl transition-colors ${
                              index === activeIndex
                                ? 'bg-selected text-text-100'
                                : 'text-text-200 active:bg-selected'
                            }`
                          : `w-full shrink-0 px-3 py-1.5 flex items-center gap-2 text-left rounded-2xl transition-colors ${
                              // 选中态只用中性底 + 提亮文字，不再染强调色：
                              // 命令名本身已用 text-text-100，选中时再上色会让「当前高亮」
                              // 和「可执行动作」两种语义混在一起，视觉上过重。
                              index === activeIndex
                                ? 'bg-selected text-text-100 shadow-inset-edge'
                                : 'text-text-200 hover:bg-hover'
                            }`
                      }
                      onClick={() => onSelect(cmd)}
                      onPointerEnter={() => {
                        keyboardNavRef.current = false
                        setSelectedIndex(index)
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {iconTile}
                        <span className="text-ui-base font-medium flex-shrink-0 leading-5 whitespace-nowrap text-text-100">
                          {cmd.name}
                        </span>
                      </span>
                      <div className={touchUi ? 'w-full min-w-0' : 'flex-1 min-w-0'}>
                        {cmd.description && (
                          <div className="text-ui-caption text-text-400 truncate">{cmd.description}</div>
                        )}
                      </div>
                      {!touchUi && cmd.keybind && (
                        <span className="text-ui-caption text-text-500 font-mono flex-shrink-0">{cmd.keybind}</span>
                      )}
                    </button>
                  </NativeTooltip>
                )
              })}
            </div>
          ))}
        </div>

        {/* 键盘提示：叠在列表底部的浮层，不再独占一行（原实现吃掉 31px 高度） */}
        <MenuHintBar confirmLabel="enterRun" />
      </div>
    </div>
  )
})
