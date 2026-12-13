// ============================================
// MentionMenu Component
// 文件/文件夹/Agent 选择菜单
// ============================================

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useImperativeHandle,
  forwardRef,
  useMemo,
} from 'react'
import { useTranslation } from 'react-i18next'
import { searchFiles, listDirectory, type ApiAgent } from '../../api/client'
import { fileErrorHandler } from '../../utils'
import { scrollItemIntoView } from '../../utils/scrollUtils'
import { NativeTooltip } from '../../components/ui/Tooltip'
import { MenuHintBar } from '../chat/input/MenuHintBar'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useIsMobile } from '../../hooks/useIsMobile'
import type { MentionType, MentionItem } from './types'
import { getFileName, toAbsolutePath, normalizePath } from './utils'

// ============================================
// Types
// ============================================

interface MentionMenuProps {
  isOpen: boolean
  query: string // 从 InputBox 传入的搜索词（@ 之后的文本）
  agents: ApiAgent[]
  rootPath?: string
  excludeValues?: Set<string> // 需要排除的项（已选择的）
  onSelect: (item: MentionItem) => void
  onNavigate?: (folderPath: string) => void // 点击文件夹时导航（移动端用）
  onClose: () => void
}

// 暴露给父组件的方法
export interface MentionMenuHandle {
  moveUp: () => void
  moveDown: () => void
  selectCurrent: () => void
  enterFolder: () => void
  goBack: () => void
  getSelectedItem: () => MentionItem | null
  setRestoreFolder: (name: string) => void
}

// ============================================
// MentionMenu Component
// ============================================

export const MentionMenu = forwardRef<MentionMenuHandle, MentionMenuProps>(function MentionMenu(
  { isOpen, query, agents, rootPath = '', excludeValues, onSelect, onNavigate, onClose },
  ref,
) {
  const { t } = useTranslation(['commands', 'common'])
  const isMobile = useIsMobile()
  const [items, setItems] = useState<MentionItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [loading, setLoading] = useState(false)
  /** 列表是否已向上滚动（决定顶部渐隐遮罩是否显示） */
  const [scrolled, setScrolled] = useState(false)
  /** 与 SlashCommandMenu 同一套进出场：延迟卸载 + 淡入淡出，切换 @ / 时不闪 */
  // 卸载延迟必须覆盖收起动画（grid 260ms + 内容 140ms），否则收起会被硬切断。
  const shouldRender = useDelayedRender(isOpen, 320)
  const [isVisible, setIsVisible] = useState(false)

  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const requestIdRef = useRef(0)
  // 记住返回上级时应该定位到哪个文件夹
  const restoreFolderRef = useRef<string | null>(null)
  const [dynamicMaxHeight, setDynamicMaxHeight] = useState<number | undefined>(undefined)
  const currentPath = useMemo(() => {
    const lastSlashIndex = query.lastIndexOf('/')
    return lastSlashIndex >= 0 ? query.slice(0, lastSlashIndex) || '.' : '.'
  }, [query])

  // 进场/退场：先渲染再下一帧切可见，保证 opacity/transform 过渡真的跑起来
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
      // 可用空间 = 父容器顶部 - 阴影底边 - marginBottom(8px)
      const available = parentRect.top - ceiling - 8
      // 与 SlashCommandMenu 同口径：默认上限 520，放不下时才压高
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

    // 监听 resize（键盘弹出/收起时触发）
    window.addEventListener('resize', onResize)
    // 也监听 visualViewport 的变化（移动端键盘弹出更可靠）
    window.visualViewport?.addEventListener('resize', onResize)
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      window.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('resize', onResize)
    }
  }, [isOpen])

  // 滚动选中项到可见区域
  useLayoutEffect(() => {
    if (!listRef.current) return
    const selectedEl = listRef.current.children[selectedIndex] as HTMLElement
    if (selectedEl) {
      scrollItemIntoView(listRef.current, selectedEl)
    }
  }, [selectedIndex])

  /**
   * 顶部渐隐遮罩的显隐：只有列表真的滚上去之后才显示。
   * 静止在顶部时加遮罩会白白压暗第一项；1px 阈值避免亚像素抖动导致闪烁。
   */
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const sync = () => setScrolled(el.scrollTop > 1)
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    return () => el.removeEventListener('scroll', sync)
  }, [isOpen, items.length])

  // 创建 MentionItem
  const createItem = useCallback(
    (type: MentionType, name: string, path: string, _description?: string): MentionItem => {
      const absolutePath = type !== 'agent' && rootPath ? toAbsolutePath(path, rootPath) : path

      return {
        type,
        value: absolutePath,
        displayName: name,
        relativePath: path,
      }
    },
    [rootPath],
  )

  // 加载目录内容
  const loadDirectory = useCallback(
    (path: string, filter: string = '') => {
      const requestId = ++requestIdRef.current
      setLoading(true)
      // 确保 path 不带尾斜杠
      const cleanPath = path.replace(/\/+$/, '') || '.'

      // 传入 rootPath 作为工作目录
      listDirectory(cleanPath, rootPath)
        .then(nodes => {
          if (requestId !== requestIdRef.current) return

          const folders: MentionItem[] = []
          const files: MentionItem[] = []
          const lowerFilter = filter.toLowerCase()

          nodes.forEach(n => {
            // 过滤
            if (lowerFilter && !n.name.toLowerCase().includes(lowerFilter)) {
              return
            }
            const fullPath = cleanPath === '.' ? n.name : `${cleanPath}/${n.name}`
            if (n.type === 'directory') {
              folders.push(createItem('folder', n.name, fullPath))
            } else {
              files.push(createItem('file', n.name, fullPath))
            }
          })

          // Agent 列表（只在根目录且无过滤时显示，或过滤匹配时显示）
          const agentItems: MentionItem[] =
            path === '.'
              ? agentsRef.current
                  .filter(a => !a.hidden && a.mode === 'subagent')
                  .filter(a => !lowerFilter || a.name.toLowerCase().includes(lowerFilter))
                  .map(a => createItem('agent', a.name, a.name, a.description))
              : []

          const allItems = [...agentItems, ...folders, ...files].filter(
            item => !excludeValuesRef.current?.has(item.value),
          )

          setItems(allItems)

          // 如果有记住的文件夹名（从子目录返回时），定位到那个文件夹
          const restoreFolder = restoreFolderRef.current
          if (restoreFolder) {
            const idx = allItems.findIndex(item => item.type === 'folder' && item.displayName === restoreFolder)
            setSelectedIndex(idx >= 0 ? idx : 0)
            restoreFolderRef.current = null
          } else {
            setSelectedIndex(0)
          }
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          fileErrorHandler('list directory', err)
          setItems([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    },
    [createItem, rootPath],
  )

  // 搜索逻辑 - 基于 query prop
  // 依赖里故意排除 agents/excludeValues：流式输出期间这些引用可能变化，
  // 但它们只影响过滤结果（在 setItems 时已处理），不应触发重新搜索和重置 selectedIndex。
  const agentsRef = useRef(agents)
  const excludeValuesRef = useRef(excludeValues)
  // eslint-disable-next-line react-hooks/immutability -- 保持最新过滤入参，避免流式输出期间重启搜索
  agentsRef.current = agents
  // eslint-disable-next-line react-hooks/immutability -- 同上
  excludeValuesRef.current = excludeValues

  useEffect(() => {
    if (!isOpen) return

    const frameId = requestAnimationFrame(() => {
      const lastSlashIndex = query.lastIndexOf('/')

      if (lastSlashIndex >= 0) {
        const dirPath = query.slice(0, lastSlashIndex) || '.'
        const filter = query.slice(lastSlashIndex + 1)
        loadDirectory(dirPath, filter)
        return
      }

      if (query === '') {
        loadDirectory('.', '')
        return
      }

      const requestId = ++requestIdRef.current
      setLoading(true)

      searchFiles(query, { limit: 20, directory: rootPath })
        .then(paths => {
          if (requestId !== requestIdRef.current) return

          const folders: MentionItem[] = []
          const fileItems: MentionItem[] = []

          paths.forEach(path => {
            const normalized = normalizePath(path)
            const name = getFileName(normalized)
            const isDir = !name.includes('.') || path.endsWith('/')

            if (isDir) {
              folders.push(createItem('folder', name, normalized))
            } else {
              fileItems.push(createItem('file', name, normalized))
            }
          })

          const lowerQuery = query.toLowerCase()
          const agentItems = agentsRef.current
            .filter(a => !a.hidden && a.mode === 'subagent')
            .filter(a => a.name.toLowerCase().includes(lowerQuery))
            .map(a => createItem('agent', a.name, a.name, a.description))

          const allItems = [...agentItems, ...folders, ...fileItems].filter(
            item => !excludeValuesRef.current?.has(item.value),
          )

          setItems(allItems)
          setSelectedIndex(0)
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          fileErrorHandler('file search', err)
          setItems([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, query, loadDirectory, createItem, rootPath])

  // 暴露方法给父组件
  useImperativeHandle(
    ref,
    () => ({
      moveUp: () => {
        setSelectedIndex(prev => (prev <= 0 ? items.length - 1 : prev - 1))
      },
      moveDown: () => {
        setSelectedIndex(prev => (prev >= items.length - 1 ? 0 : prev + 1))
      },
      selectCurrent: () => {
        const selectedItem = items[selectedIndex]
        if (selectedItem) {
          onSelect(selectedItem)
        }
      },
      enterFolder: () => {
        const selectedItem = items[selectedIndex]
        if (selectedItem?.type === 'folder') {
          // 返回文件夹路径，让父组件更新 query
          onSelect({ ...selectedItem, _enterFolder: true } as MentionItem & { _enterFolder: boolean })
        }
      },
      goBack: () => {
        if (currentPath !== '.' && onNavigate) {
          const parts = normalizePath(currentPath).split('/')
          parts.pop()
          const parent = parts.length === 0 ? '.' : parts.join('/')
          onNavigate(parent === '.' ? '' : `${parent}/`)
        }
      },
      getSelectedItem: () => items[selectedIndex] || null,
      setRestoreFolder: (name: string) => {
        restoreFolderRef.current = name
      },
    }),
    [items, selectedIndex, currentPath, onNavigate, onSelect],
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
    // 与斜杠菜单同一套动画：外层 grid 负责高度展开（子元素不被压扁），
    // 内容层错开 40ms 做淡入上浮，形成层次感。
    <div
      className="absolute inset-x-0 bottom-full z-50 grid origin-bottom transition-[grid-template-rows] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
      style={{
        gridTemplateRows: isVisible ? '1fr' : '0fr',
        pointerEvents: isOpen ? 'auto' : 'none',
      }}
    >
      {/* 内容锚定底部：grid 高度从 0fr 长起时，内容底边始终贴着输入框接缝，
          顶边与圆角随高度增长被逐渐拉出，形成「从输入框向上延伸」的观感。
          若锚定顶部，短高度下会先露出内容顶边，看起来像独立卡片贴在输入框上。 */}
      <div className="flex min-h-0 flex-col justify-end overflow-hidden">
        <div
          ref={menuRef}
          data-dropdown-open={isOpen || undefined}
          className="flex shrink-0 flex-col bg-sidebar border border-edge-muted border-b-0 rounded-t-[26px] rounded-b-none p-1 pb-0.5 overflow-hidden"
          style={{
            // 只做淡入，不再 translateY 上浮：内容已锚定底部，
            // 向上位移会让底边离开输入框接缝、露出缝隙。
            opacity: isVisible ? 1 : 0,
            transition: isVisible
              ? 'opacity 200ms cubic-bezier(0.16, 1, 0.3, 1) 30ms'
              : 'opacity 110ms cubic-bezier(0.4, 0, 1, 1)',
            maxHeight: dynamicMaxHeight ? `${dynamicMaxHeight}px` : isMobile ? 'min(360px, 52dvh)' : 'min(520px, calc(100dvh - 10rem))',
          }}
        >
      <div className="flex-1 min-h-0 flex flex-col bg-input border border-input-border/80 rounded-[22px] overflow-hidden relative">
      {/* 顶部渐隐：与斜杠菜单同一手法，列表上滚后淡出上边缘 */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-input to-transparent transition-opacity duration-150 ${
          scrolled ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {/* Items List — 底部留出提示条高度，最后一项不被浮层压住 */}
      <div ref={listRef} className="flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 p-1.5 pb-9">
        {loading && items.length === 0 && (
          <div className="px-2 py-4 text-center text-ui-base text-text-400">{t('common:loading')}</div>
        )}

        {!loading && items.length === 0 && (
          <div className="px-2 py-4 text-center text-ui-base text-text-400">
            {query ? t('common:noResults') : t('common:emptyFolder')}
          </div>
        )}

        {/* 返回上级 - 作为列表第一项 */}
        {currentPath !== '.' && (
          <NativeTooltip>
            <button
              className="w-full px-3 py-2 md:py-1.5 flex items-center gap-2 text-left rounded-[16px] transition-colors text-text-300 hover:bg-hover mb-0.5"
              onClick={() => {
                if (onNavigate) {
                  const pathParts = normalizePath(currentPath).split('/')
                  restoreFolderRef.current = pathParts[pathParts.length - 1] || null
                  const parentParts = pathParts.slice(0, -1)
                  const parentPath = parentParts.length > 0 ? parentParts.join('/') + '/' : ''
                  onNavigate(parentPath)
                }
              }}
              title={t('mention.goBack')}
              aria-label={t('mention.goBack')}
            >
              <span className="text-ui-base">←</span>
              <span className="text-ui-caption text-text-400 truncate">{normalizePath(currentPath)}</span>
            </button>
          </NativeTooltip>
        )}

        {items.map((item, index) => {
          // 列表项样式与 SlashCommandMenu 逐项对齐：
          // 桌面单行紧凑（py-1.5 / rounded-[16px] / bg-selected 选中），
          // 移动端放大到 min-h-11 并允许两行，避免窄屏描述被挤没。
          const isActive = index === selectedIndex
          return (
            <button
              key={`${item.type}-${item.value}`}
              className={
                isMobile
                  ? `w-full min-h-11 px-3 py-2 flex flex-col items-start justify-center gap-0.5 text-left rounded-xl transition-colors ${
                      isActive ? 'bg-selected text-text-100' : 'text-text-200 active:bg-selected'
                    }`
                  : `w-full px-3 py-1.5 flex items-center gap-3 text-left rounded-[16px] transition-colors ${
                      // 与斜杠菜单同一选中态：中性底 + 细内描边，不用强调色
                      isActive
                        ? 'bg-selected text-text-100 shadow-[inset_0_0_0_1px_hsl(var(--text-100)/0.07)]'
                        : 'text-text-200 hover:bg-hover'
                    }`
              }
              onClick={() => {
                // 文件夹：点击进入目录浏览，而不是选中
                if (item.type === 'folder' && onNavigate) {
                  const basePath = (item.relativePath || item.displayName).replace(/\/+$/, '')
                  onNavigate(basePath + '/')
                } else {
                  onSelect(item)
                }
              }}
              onPointerEnter={() => setSelectedIndex(index)}
            >
              <div className="flex-1 min-w-0">
                <div className="text-ui-base truncate leading-5">
                  <TypeBadge type={item.type} />
                  <span className="ml-1.5">{item.displayName}</span>
                </div>
                {/*
                  副标题只在「路径确实提供了额外信息」时显示。
                  根目录下的文件 relativePath 就等于文件名本身，直接渲染会出现
                  「文件: package.json / package.json」两行完全重复。目录越深
                  路径才越有意义（如 src/components/Button.tsx）。
                */}
                {item.relativePath && item.type !== 'agent' && !isMobile && item.relativePath !== item.displayName && (
                  <div className="text-ui-caption text-text-400 truncate ml-[calc(2ch+0.375rem)]">
                    {item.relativePath}
                  </div>
                )}
              </div>
              {item.type === 'folder' && (
                <span className="text-text-400 text-ui-caption flex-shrink-0" aria-hidden="true">
                  →
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* 键盘提示：与斜杠菜单同一浮层排版，不再独占一行 */}
      <MenuHintBar confirmLabel="enterConfirmShort" />
        </div>
        </div>
      </div>
    </div>
  )
})

// ============================================
// TypeBadge - 类型小标签
// ============================================

function TypeBadge({ type }: { type: MentionType }) {
  const { t } = useTranslation(['commands'])
  const colors = {
    agent: 'text-accent-main-100',
    file: 'text-info-100',
    folder: 'text-success-100',
  }

  const labels = {
    agent: t('mention.agent'),
    file: t('mention.file'),
    folder: t('mention.folder'),
  }

  return <span className={`text-ui-caption font-medium ${colors[type]}`}>{labels[type]}:</span>
}
