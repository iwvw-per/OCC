/**
 * CommandPalette - VS Code 风格的命令面板
 * 纯键盘操作的核心入口
 */

import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { SearchIcon } from './Icons'
import { formatKeybinding, parseKeybinding } from '../store/keybindingStore'
import { useDelayedRender } from '../hooks/useDelayedRender'
import { scrollItemIntoView } from '../utils/scrollUtils'
import { LAYER_DIALOG } from '../constants/layers'
import { acquireAppInert } from './ui/appInert'

// ============================================
// Types
// ============================================

export interface CommandItem {
  id: string
  label: string
  description?: string
  shortcut?: string // 快捷键显示文本
  category?: string
  icon?: React.ReactNode
  action: () => void
  when?: () => boolean // 条件可见
  kind?: 'command' | 'session' | 'project' | 'archived'
  meta?: string
  searchText?: string
}

interface CommandPaletteProps {
  isOpen: boolean
  onClose: () => void
  commands: CommandItem[]
}

// ============================================
// Kbd Component - 单个按键显示
// ============================================

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-edge bg-bg-100 px-1.5
                    font-mono text-ui-xs font-medium leading-none text-text-300 shadow-inset-raised"
    >
      {children}
    </kbd>
  )
}

function ShortcutDisplay({ shortcut }: { shortcut: string }) {
  const parsed = parseKeybinding(shortcut)
  const formatted = formatKeybinding(parsed)
  const parts = formatted.split(' + ')

  return (
    <div className="flex items-center gap-0.5">
      {parts.map((part, i) => (
        <Kbd key={i}>{part}</Kbd>
      ))}
    </div>
  )
}

// ============================================
// CommandPalette Component
// ============================================

export function CommandPalette({ isOpen, onClose, commands }: CommandPaletteProps) {
  const { t } = useTranslation(['components', 'common'])
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [activeTab, setActiveTab] = useState<'all' | 'commands' | 'sessions' | 'projects' | 'archived'>('all')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [isVisible, setIsVisible] = useState(false)
  const shouldRender = useDelayedRender(isOpen, 150)

  // Animation mount/unmount
  useEffect(() => {
    let frameId: number | null = null

    if (isOpen) {
      frameId = requestAnimationFrame(() => {
        setQuery('')
        setSelectedIndex(0)
        setActiveTab('all')
      })
    }

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [isOpen])

  useEffect(() => {
    let frameId: number | null = null

    if (shouldRender && isOpen) {
      frameId = requestAnimationFrame(() => {
        setIsVisible(true)
        inputRef.current?.focus()
      })
    } else {
      frameId = requestAnimationFrame(() => {
        setIsVisible(false)
      })
    }

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [shouldRender, isOpen])

  const hasSearchKinds = useMemo(
    () => commands.some(cmd => cmd.kind && cmd.kind !== 'command'),
    [commands],
  )

  // Filter commands
  const filteredCommands = useMemo(() => {
    const visible = commands.filter(cmd => !cmd.when || cmd.when())
    const kindOf = (cmd: CommandItem) => cmd.kind ?? 'command'
    const tabbed = visible.filter(cmd => {
      if (activeTab === 'all') return true
      if (activeTab === 'commands') return kindOf(cmd) === 'command'
      return kindOf(cmd) === activeTab
    })

    if (!query.trim()) {
      if (activeTab !== 'all') return tabbed
      const commandsOnly = tabbed.filter(cmd => kindOf(cmd) === 'command')
      const others = tabbed.filter(cmd => kindOf(cmd) !== 'command')
      return [...commandsOnly, ...others]
    }

    const q = query.trim().toLowerCase()
    const score = (cmd: CommandItem): number => {
      const label = cmd.label.toLowerCase()
      const description = cmd.description?.toLowerCase() ?? ''
      const category = cmd.category?.toLowerCase() ?? ''
      const searchText = cmd.searchText?.toLowerCase() ?? ''
      const id = cmd.id.toLowerCase()
      if (label.startsWith(q)) return 120
      if (label.includes(q)) return 100
      if (searchText.includes(q)) return 80
      if (description.includes(q) || category.includes(q)) return 50
      if (id.includes(q)) return 30
      return 0
    }

    return tabbed
      .map(cmd => ({ cmd, score: score(cmd) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(entry => entry.cmd)
  }, [commands, query, activeTab])

  const tabs: Array<{ key: typeof activeTab; label: string }> = hasSearchKinds
    ? [
        { key: 'all', label: t('components:commandPalette.tabAll') },
        { key: 'commands', label: t('components:commandPalette.tabCommands') },
        { key: 'sessions', label: t('components:commandPalette.tabSessions') },
        { key: 'projects', label: t('components:commandPalette.tabProjects') },
        { key: 'archived', label: t('components:commandPalette.tabArchived') },
      ]
    : []

  const activeIndex = filteredCommands.length === 0 ? 0 : Math.min(selectedIndex, filteredCommands.length - 1)

  // Execute command
  const executeCommand = useCallback(
    (cmd: CommandItem) => {
      onClose()
      // 延迟执行，让面板关闭动画先完成
      requestAnimationFrame(() => cmd.action())
    },
    [onClose],
  )

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault()
          setSelectedIndex(prev => (prev < filteredCommands.length - 1 ? prev + 1 : 0))
          break
        case 'ArrowUp':
          e.preventDefault()
          setSelectedIndex(prev => (prev > 0 ? prev - 1 : filteredCommands.length - 1))
          break
        case 'Enter':
          e.preventDefault()
          if (filteredCommands[activeIndex]) {
            executeCommand(filteredCommands[activeIndex])
          }
          break
        case 'Escape':
          e.preventDefault()
          e.stopPropagation()
          onClose()
          break
      }
    }

    document.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => document.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [isOpen, filteredCommands, activeIndex, executeCommand, onClose])

  // 与 Dialog 一致：打开时把应用根节点移出无障碍树/焦点顺序。
  useEffect(() => {
    if (!isOpen) return
    return acquireAppInert()
  }, [isOpen])

  // Scroll selected item into view
  useLayoutEffect(() => {
    if (!listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
    if (el) {
      scrollItemIntoView(listRef.current, el)
    }
  }, [activeIndex])

  if (!shouldRender) return null

  return createPortal(
    <div
      data-modal-backdrop=""
      data-shown={isVisible ? 'true' : 'false'}
      className="command-palette-safe-top fixed inset-0 flex items-start justify-center px-3"
      style={{
        zIndex: LAYER_DIALOG,
        backgroundColor: isVisible ? 'hsl(var(--always-black) / 0.22)' : 'hsl(var(--always-black) / 0)',
        transition: isVisible
          ? 'background-color var(--motion-popup-duration) var(--motion-popup-easing)'
          : 'background-color var(--motion-popup-exit-duration) var(--motion-popup-exit-easing)',
      }}
      onPointerDown={(e: React.PointerEvent) => {
        // 触摸设备不走背景关闭
        if (e.pointerType === 'touch') return
        if (e.target === e.currentTarget) {
          ;(e.currentTarget as HTMLElement).dataset.backdropDown = '1'
        }
      }}
      onClick={e => {
        if (e.target === e.currentTarget && (e.currentTarget as HTMLElement).dataset.backdropDown === '1') {
          onClose()
        }
        delete (e.currentTarget as HTMLElement).dataset.backdropDown
      }}
    >
      <div
        className="w-full max-w-[min(760px,calc(100vw-24px))] sm:max-w-[min(720px,calc(100vw-32px))] lg:max-w-[760px] bg-menu border border-popover-border rounded-xl shadow-floating overflow-hidden flex flex-col"
        style={{
          maxHeight: '60vh',
          opacity: isVisible ? 1 : 0,
          transform: isVisible ? 'scale(1) translateY(0)' : 'scale(0.97) translateY(-6px)',
          transition: isVisible
            ? 'opacity var(--motion-popup-duration) var(--motion-popup-easing), transform var(--motion-popup-duration) var(--motion-popup-easing)'
            : 'opacity var(--motion-popup-exit-duration) var(--motion-popup-exit-easing), transform var(--motion-popup-exit-duration) var(--motion-popup-exit-easing)',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="relative flex items-center gap-3 px-4">
          <SearchIcon size={16} className="text-text-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setSelectedIndex(0)
            }}
            placeholder={t('commandPalette.placeholder')}
            className="flex-1 py-3.5 text-ui-base bg-transparent text-text-100 placeholder:text-text-400 
                       outline-none border-none"
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              data-compact
              onClick={() => {
                setQuery('')
                setSelectedIndex(0)
              }}
              className="text-text-400 hover:bg-hover rounded-md px-2 py-0.5 text-ui-xs transition-colors cursor-default-ui"
            >
              {t('common:clear')}
            </button>
          )}
          <div className="pointer-events-none absolute inset-x-3 bottom-0 h-px bg-edge-muted/80" />
        </div>

        {tabs.length > 0 && (
          <div className="flex items-center gap-1 overflow-x-auto px-3 py-1.5 border-b border-edge-muted/60">
            {tabs.map(tab => (
              <button
                key={tab.key}
                type="button"
                data-compact
                onClick={() => {
                  setActiveTab(tab.key)
                  setSelectedIndex(0)
                }}
                className={`shrink-0 rounded-md px-2.5 py-1 text-ui-xs transition-colors cursor-default-ui ${
                  activeTab === tab.key
                    ? 'bg-selected text-text-100 shadow-selected-inset'
                    : 'text-text-400 hover:bg-hover hover:text-text-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Command List */}
        <div ref={listRef} className="overflow-y-auto custom-scrollbar flex-1 flex flex-col gap-0.5 p-1.5">
          {filteredCommands.length === 0 ? (
            <div className="px-4 py-8 text-center text-text-400 text-ui-base">{t('commandPalette.noCommandsFound')}</div>
          ) : (
            filteredCommands.map((cmd, index) => (
              <button
                key={cmd.id}
                type="button"
                data-compact
                data-index={index}
                onClick={() => executeCommand(cmd)}
                onMouseEnter={() => setSelectedIndex(index)}
                className={`
                  w-full flex items-center justify-between rounded-lg px-2.5 py-2 text-left cursor-default-ui
                  transition-[background-color,color,box-shadow] duration-150
                  ${
                    index === activeIndex
                      ? 'bg-selected text-text-100 shadow-selected-inset'
                      : 'text-text-300 hover:bg-hover'
                  }
                `}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {cmd.icon && <span className={index === activeIndex ? 'text-accent-brand shrink-0' : 'text-text-400 shrink-0'}>{cmd.icon}</span>}
                  <div className="min-w-0">
                    <div className="text-ui-sm font-medium truncate">{cmd.label}</div>
                    {cmd.description && <div className="text-ui-xs text-text-400 truncate">{cmd.description}</div>}
                  </div>
                </div>
                {cmd.shortcut && (
                  <div className="shrink-0 ml-4">
                    <ShortcutDisplay shortcut={cmd.shortcut} />
                  </div>
                )}
              </button>
            ))
          )}
        </div>

        {/* Footer（仅桌面端显示键盘操作提示） */}
        <div className="relative hidden sm:flex items-center gap-4 px-4 py-2 text-ui-xs text-text-400">
          <div className="pointer-events-none absolute inset-x-3 top-0 h-px bg-edge-muted/80" />
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> {t('common:navigate')}
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd> {t('common:run')}
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Esc</Kbd> {t('common:close')}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
