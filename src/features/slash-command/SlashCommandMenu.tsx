// ============================================
// SlashCommandMenu Component
// 斜杠命令选择菜单
// ============================================

import { useState, useEffect, useLayoutEffect, useRef, useImperativeHandle, forwardRef, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { getCommands, getCachedCommands, type Command } from '../../api/command'
import { apiErrorHandler } from '../../utils'
import { scrollItemIntoView } from '../../utils/scrollUtils'
import { NativeTooltip } from '../../components/ui/Tooltip'
import { MenuHintBar } from '../chat/input/MenuHintBar'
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
  /** 列表是否已向上滚动（决定顶部渐隐遮罩是否显示） */
  const [scrolled, setScrolled] = useState(false)

  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [dynamicMaxHeight, setDynamicMaxHeight] = useState<number | undefined>(undefined)
  const [isVisible, setIsVisible] = useState(false)
  // 卸载延迟必须覆盖收起动画（grid 260ms + 内容 140ms），否则收起会被硬切断。
  const shouldRender = useDelayedRender(isOpen, 320)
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

    // 先用缓存同步渲染：命中缓存时面板瞬间出现，不再闪「加载中」。
    // 缓存里的旧数据可能缺刚装的 skill，随后静默刷新补上。
    const cached = getCachedCommands(rootPath)
    if (cached) {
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

      getCommands(rootPath)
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
    // 外层：负责高度展开动画。用 grid-template-rows 0fr → 1fr，
    // 子元素在过渡中保持自然高度、不会被压扁（scaleY 会把文字一起压缩）。
    // 这是项目里折叠面板（EXPAND_MOTION.gridTransition）的同一套手法。
    <div
      className="absolute inset-x-0 bottom-full z-50 grid origin-bottom transition-[grid-template-rows] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
      style={{
        gridTemplateRows: isVisible ? '1fr' : '0fr',
        pointerEvents: isOpen ? 'auto' : 'none',
      }}
    >
      {/* 内容锚定底部（justify-end）是关键：
          grid 高度从 0fr 长起来时，若内容锚定顶部，短高度下先露出的是内容顶边
          （含上方圆角），看起来像一张独立卡片贴在输入框上。
          锚定底部后，内容的底边始终贴着输入框接缝，顶边随高度增长被逐渐「拉」出来，
          圆角在最后才完整显现 —— 这才是从输入框向上自然延伸的观感。 */}
      <div className="flex min-h-0 flex-col justify-end overflow-hidden">
        <div
          ref={menuRef}
          data-dropdown-open={isOpen || undefined}
          className="flex shrink-0 flex-col bg-sidebar border border-edge-muted border-b-0 rounded-t-[26px] rounded-b-none p-1 pb-0.5 overflow-hidden"
          style={{
            // 只做淡入，不再 translateY 上浮：
            // 内容已锚定底部，向上位移会让底边离开输入框接缝、露出缝隙，
            // 反而破坏「从框里长出来」的连续性。高度动画本身已经提供了方向感。
            opacity: isVisible ? 1 : 0,
            transition: isVisible
              ? 'opacity 200ms cubic-bezier(0.16, 1, 0.3, 1) 30ms'
              : 'opacity 110ms cubic-bezier(0.4, 0, 1, 1)',
            maxHeight: dynamicMaxHeight ? `${dynamicMaxHeight}px` : isMobile ? 'min(360px, 52dvh)' : 'min(520px, calc(100dvh - 10rem))',
          }}
        >
      <div className="flex-1 min-h-0 flex flex-col bg-input border border-input-border/80 rounded-[22px] overflow-hidden relative">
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
                      // 选中态只用中性底 + 提亮文字，不再染强调色：
                      // 命令名本身已用 text-text-100，选中时再上色会让「当前高亮」
                      // 和「可执行动作」两种语义混在一起，视觉上过重。
                      index === activeIndex
                        ? 'bg-selected text-text-100 shadow-[inset_0_0_0_1px_hsl(var(--text-100)/0.07)]'
                        : 'text-text-200 hover:bg-hover'
                    }`
              }
              onClick={() => onSelect(cmd)}
              onPointerEnter={() => setSelectedIndex(index)}
            >
              <span
                className={`text-ui-base font-medium flex-shrink-0 leading-5 whitespace-nowrap truncate ${
                  isMobile ? 'max-w-full' : ''
                } text-text-100`}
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

      {/* 键盘提示：叠在列表底部的浮层，不再独占一行（原实现吃掉 31px 高度） */}
      <MenuHintBar confirmLabel="enterRun" />
        </div>
        </div>
      </div>
    </div>
  )
})
