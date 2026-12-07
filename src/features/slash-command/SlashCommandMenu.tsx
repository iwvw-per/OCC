// ============================================
// SlashCommandMenu Component
// 斜杠命令选择菜单
// ============================================

import { useState, useEffect, useLayoutEffect, useRef, useImperativeHandle, forwardRef, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { getCommands, type Command } from '../../api/command'
import { apiErrorHandler } from '../../utils'
import { scrollItemIntoView } from '../../utils/scrollUtils'
import { NativeTooltip } from '../../components/ui/Tooltip'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useIsMobile } from '../../hooks/useIsMobile'

// ============================================
// Types
// ============================================

interface SlashCommandMenuProps {
  isOpen: boolean
  query: string // "/" 之后的文本
  rootPath?: string // 用于 API 调用
  onSelect: (command: Command) => void
  onClose: () => void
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
  { isOpen, query, rootPath, onSelect, onClose },
  ref,
) {
  const { t } = useTranslation(['commands', 'common'])
  const isMobile = useIsMobile()
  const [commands, setCommands] = useState<Command[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [loading, setLoading] = useState(false)

  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [dynamicMaxHeight, setDynamicMaxHeight] = useState<number | undefined>(undefined)
  const [isVisible, setIsVisible] = useState(false)
  const shouldRender = useDelayedRender(isOpen, 140)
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
  const filteredCommands = useMemo(() => {
    if (!isOpen) return []

    const lowerQuery = query.toLowerCase()
    return commands.filter(
      cmd => cmd.name.toLowerCase().includes(lowerQuery) || cmd.description?.toLowerCase().includes(lowerQuery),
    )
  }, [commands, isOpen, query])
  /**
   * 命令名列宽：按**当前过滤结果**里最长的命令自适应，不再截断。
   *
   * 旧实现有两个问题：
   *   1. 上限写死 18ch（`Math.min(..., 18)`），而 `/open-code-review` 加前导 `/`
   *      需要 18ch 以上，于是被截成 `/open-code-revie...` —— 用户根本分不清
   *      是哪一条；
   *   2. 用全量 `commands` 计算，过滤后列表变短时列宽也不会收窄。
   *
   * 这里改成按过滤后的列表计算，并设一个上限防止极端长名把描述挤没
   * （超过上限才截断，正常命令都放得下）。
   */
  const commandColumnWidth = useMemo(() => {
    const longest = filteredCommands.reduce((max, cmd) => Math.max(max, cmd.name.length + 1), 0)
    return `${Math.min(Math.max(longest + 1, 8), 28)}ch`
  }, [filteredCommands])
  const activeIndex = filteredCommands.length === 0 ? 0 : Math.min(selectedIndex, filteredCommands.length - 1)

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

    const frameId = requestAnimationFrame(() => {
      const requestId = ++requestIdRef.current
      setLoading(true)

      getCommands(rootPath)
        .then(cmds => {
          if (requestId !== requestIdRef.current) return
          setCommands(cmds)
          setSelectedIndex(0)
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          apiErrorHandler('load commands', err)
          setCommands([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, rootPath])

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
    if (!listRef.current) return
    const selectedEl = listRef.current.children[activeIndex] as HTMLElement
    if (selectedEl) {
      scrollItemIntoView(listRef.current, selectedEl)
    }
  }, [activeIndex])

  // 暴露方法给父组件
  useImperativeHandle(
    ref,
    () => ({
      moveUp: () => {
        setSelectedIndex(prev => (prev <= 0 ? filteredCommands.length - 1 : prev - 1))
      },
      moveDown: () => {
        setSelectedIndex(prev => (prev >= filteredCommands.length - 1 ? 0 : prev + 1))
      },
      selectCurrent: () => {
        const selected = filteredCommands[activeIndex]
        if (selected) {
          onSelect(selected)
        }
      },
      getSelectedCommand: () => filteredCommands[activeIndex] || null,
    }),
    [filteredCommands, activeIndex, onSelect],
  )

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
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
    <div
      ref={menuRef}
      data-dropdown-open={isOpen || undefined}
      /**
       * 桌面端与移动端统一依附在双层托盘输入框顶部向上无缝展开（共享 bg-sidebar 外壳与 rounded-[26px]）。
       * 移动端内部列表项保持上下双行排布，避免窄屏把描述挤短。
       */
      className="absolute z-50 flex flex-col bg-sidebar border border-edge-muted border-b-0 rounded-t-[26px] rounded-b-none p-1 pb-0.5 overflow-hidden origin-bottom"
      style={{
        bottom: '100%',
        left: -1,
        right: -1,
        opacity: isVisible ? 1 : 0,
        transform: isVisible ? 'translateY(0) scaleY(1)' : 'translateY(6px) scaleY(0.98)',
        pointerEvents: isOpen ? 'auto' : 'none',
        transition: isVisible
          ? 'opacity 180ms cubic-bezier(0.16, 1, 0.3, 1), transform 180ms cubic-bezier(0.16, 1, 0.3, 1)'
          : 'opacity 120ms cubic-bezier(0.4, 0, 1, 1), transform 120ms cubic-bezier(0.4, 0, 1, 1)',
        maxHeight: dynamicMaxHeight ? `${dynamicMaxHeight}px` : isMobile ? 'min(360px, 52dvh)' : 'min(520px, calc(100dvh - 10rem))',
      }}
    >
      <div className="flex-1 min-h-0 flex flex-col bg-input border border-input-border/80 rounded-[22px] overflow-hidden">
      {/* Items List */}
      <div ref={listRef} className="flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 p-1.5">
        {loading && <div className="px-2 py-4 text-center text-ui-base text-text-400">{t('common:loading')}</div>}

        {!loading && filteredCommands.length === 0 && (
          <div className="px-2 py-4 text-center text-ui-base text-text-400">
            {query ? t('slashCommand.noMatchingCommands') : t('slashCommand.noCommandsAvailable')}
          </div>
        )}

        {filteredCommands.map((cmd, index) => (
          <NativeTooltip key={cmd.name}>
            <button
              title={cmd.description}
              className={
                isMobile
                  ? `w-full min-h-11 px-3 py-2 flex flex-col items-start justify-center gap-0.5 text-left rounded-xl transition-colors ${
                      index === activeIndex ? 'bg-selected text-text-100' : 'text-text-200 active:bg-selected'
                    }`
                  : `w-full px-3 py-1.5 flex items-center gap-3 text-left rounded-[16px] transition-colors ${
                      index === activeIndex ? 'bg-selected text-text-100' : 'text-text-200 hover:bg-hover'
                    }`
              }
              onClick={() => onSelect(cmd)}
              onPointerEnter={() => setSelectedIndex(index)}
            >
              <span
                className={`text-ui-base font-medium flex-shrink-0 leading-5 whitespace-nowrap truncate ${
                  isMobile ? 'max-w-full' : ''
                } ${index === activeIndex ? 'text-accent-main-000' : 'text-text-100'}`}
                style={isMobile ? undefined : { width: commandColumnWidth }}
              >
                /{cmd.name}
              </span>
              <div className={isMobile ? 'w-full min-w-0' : 'flex-1 min-w-0'}>
                {cmd.description && <div className="text-ui-caption text-text-400 truncate">{cmd.description}</div>}
              </div>
              {!isMobile && cmd.keybind && (
                <span className="text-ui-caption text-text-500 font-mono flex-shrink-0">{cmd.keybind}</span>
              )}
            </button>
          </NativeTooltip>
        ))}
      </div>

      {/* Footer Hints - 只在桌面端显示 */}
      <div className="hidden md:flex px-3 py-1.5 text-ui-sm text-text-500/70 gap-3 border-t border-edge-muted/60">
        <span>{t('common:upDownSelect')}</span>
        <span>{t('common:enterRun')}</span>
        <span>{t('common:escCancel')}</span>
      </div>
      </div>
    </div>
  )
})
