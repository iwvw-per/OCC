import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, SearchIcon } from '../../../components/Icons'
import { getMessageText, type Message } from '../../../types/message'
import type { ChatAreaHandle } from '../ChatArea'
import { countOccurrencesBefore, findChatMatches, normalizeChatSearchQuery, OPEN_CHAT_SEARCH_EVENT } from './chatSearch'
import {
  applyChatSearchHighlights,
  clearChatSearchHighlights,
  isChatSearchHighlightSupported,
} from './chatSearchHighlight'

interface ChatSearchBarProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  messages: readonly Message[]
  chatAreaRef: RefObject<ChatAreaHandle | null>
  isActivePane: boolean
  sessionId?: string | null
}

export function ChatSearchBar({
  open,
  onOpenChange,
  messages,
  chatAreaRef,
  isActivePane,
  sessionId,
}: ChatSearchBarProps) {
  const { t } = useTranslation('chat')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [focusToken, setFocusToken] = useState(0)
  const barRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const lastScrolledKeyRef = useRef('')

  const sources = useMemo(
    () => messages.map(message => ({ messageId: message.info.id, text: getMessageText(message) })),
    [messages],
  )
  const matches = useMemo(() => findChatMatches(sources, query), [sources, query])
  const resolvedActiveIndex =
    matches.length === 0 ? -1 : activeIndex < 0 ? 0 : Math.min(activeIndex, matches.length - 1)
  const activeMatch = resolvedActiveIndex >= 0 ? matches[resolvedActiveIndex] : undefined
  const activeOccurrence = useMemo(
    () => countOccurrencesBefore(matches, resolvedActiveIndex),
    [matches, resolvedActiveIndex],
  )
  const matchedMessageIds = useMemo(() => new Set(matches.map(match => match.messageId)), [matches])
  const normalizedQuery = normalizeChatSearchQuery(query)
  const activeMessageId = activeMatch?.messageId ?? null

  const handleClose = useCallback(() => {
    clearChatSearchHighlights()
    onOpenChange(false)
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [open, focusToken])

  useEffect(() => {
    if (!isActivePane || !sessionId) return
    const focusInput = () => {
      const input = inputRef.current
      if (input) {
        input.focus()
        input.select()
      }
    }
    const openSearch = () => {
      if (open) {
        focusInput()
        return
      }
      onOpenChange(true)
      setFocusToken(token => token + 1)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'f') return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('[role="dialog"]')) return
      event.preventDefault()
      if (open) {
        handleClose()
        return
      }
      openSearch()
    }
    const handleOpenEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ query?: string }>).detail
      const nextQuery = typeof detail?.query === 'string' ? detail.query : ''
      if (nextQuery) {
        setQuery(nextQuery)
        setActiveIndex(0)
      }
      openSearch()
      setFocusToken(token => token + 1)
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(OPEN_CHAT_SEARCH_EVENT, handleOpenEvent)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(OPEN_CHAT_SEARCH_EVENT, handleOpenEvent)
    }
  }, [isActivePane, sessionId, open, onOpenChange, handleClose])

  useEffect(() => {
    if (!open) return
    const handleEscapeCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('[role="dialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      handleClose()
    }
    window.addEventListener('keydown', handleEscapeCapture, true)
    return () => window.removeEventListener('keydown', handleEscapeCapture, true)
  }, [open, handleClose])

  useEffect(() => {
    if (!open || !activeMatch || !normalizedQuery) {
      lastScrolledKeyRef.current = ''
      return
    }
    const key = `${activeMatch.messageId}:${activeMatch.start}:${activeMatch.end}:${activeOccurrence}:${normalizedQuery}`
    if (lastScrolledKeyRef.current === key) return
    lastScrolledKeyRef.current = key
    chatAreaRef.current?.scrollToSearchMatch(activeMatch.messageId, query, activeOccurrence)
  }, [open, activeMatch, activeOccurrence, normalizedQuery, query, chatAreaRef])

  useEffect(() => {
    if (!open || !normalizedQuery) {
      clearChatSearchHighlights()
      return
    }
    const getScrollRoot = () => {
      const paneRoot = barRef.current?.closest<HTMLElement>('[data-chat-pane-root="true"]')
      return paneRoot?.querySelector<HTMLElement>('[data-chat-scroll-root="true"]') ?? null
    }
    const refresh = () => {
      const scrollRoot = getScrollRoot()
      if (!scrollRoot) {
        clearChatSearchHighlights()
        return
      }
      applyChatSearchHighlights(scrollRoot, query, matchedMessageIds, activeMessageId, activeOccurrence)
    }
    refresh()
    if (!isChatSearchHighlightSupported()) {
      return () => {
        clearChatSearchHighlights()
      }
    }
    let frameId: number | null = null
    let observer: MutationObserver | null = null
    const scrollRoot = getScrollRoot()
    if (scrollRoot) {
      observer = new MutationObserver(() => {
        if (frameId !== null) return
        frameId = requestAnimationFrame(() => {
          frameId = null
          refresh()
        })
      })
      observer.observe(scrollRoot, { childList: true, subtree: true, characterData: true })
    }
    return () => {
      observer?.disconnect()
      if (frameId !== null) cancelAnimationFrame(frameId)
      clearChatSearchHighlights()
    }
  }, [open, normalizedQuery, query, matchedMessageIds, activeMessageId, activeOccurrence])

  const goNext = useCallback(() => {
    if (matches.length === 0) return
    setActiveIndex((resolvedActiveIndex + 1) % matches.length)
  }, [matches.length, resolvedActiveIndex])

  const goPrev = useCallback(() => {
    if (matches.length === 0) return
    setActiveIndex(resolvedActiveIndex <= 0 ? matches.length - 1 : resolvedActiveIndex - 1)
  }, [matches.length, resolvedActiveIndex])

  const handleQueryChange = useCallback((value: string) => {
    setQuery(value)
    setActiveIndex(value.trim() ? 0 : -1)
  }, [])

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) {
          goPrev()
        } else {
          goNext()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        handleClose()
        return
      }
      if (!(event.ctrlKey || event.metaKey)) {
        event.stopPropagation()
      }
    },
    [goNext, goPrev, handleClose],
  )

  if (!open) return null

  const counterText = !normalizedQuery
    ? ''
    : matches.length === 0
      ? t('search.noMatches')
      : `${resolvedActiveIndex + 1}/${matches.length}`

  return (
    <div
      ref={barRef}
      role="search"
      data-chat-search-bar="true"
      className="pointer-events-auto absolute right-3 z-30 flex items-center gap-1.5 rounded-xl border border-popover-border bg-menu px-2.5 py-1.5 shadow-floating"
      style={{ top: 'calc(var(--chat-header-height, 2.75rem) + 0.5rem)' }}
      onClick={event => event.stopPropagation()}
    >
      <div className="flex items-center gap-1.5 text-text-400">
        <SearchIcon size={14} />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={event => handleQueryChange(event.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          autoComplete="off"
          spellCheck={false}
          className="w-44 bg-transparent text-ui-sm text-text-100 outline-none placeholder:text-text-400"
        />
      </div>
      <span
        className="min-w-[3.25rem] text-right text-ui-xs tabular-nums text-text-400"
        aria-live="polite"
      >
        {counterText}
      </span>
      <button
        type="button"
        aria-label={t('search.previous')}
        title={t('search.previous')}
        disabled={matches.length === 0}
        onClick={goPrev}
        className="flex h-6 w-6 items-center justify-center rounded-md text-text-300 transition-colors hover:bg-hover hover:text-text-100 disabled:pointer-events-none disabled:opacity-40"
      >
        <ArrowUpIcon size={14} />
      </button>
      <button
        type="button"
        aria-label={t('search.next')}
        title={t('search.next')}
        disabled={matches.length === 0}
        onClick={goNext}
        className="flex h-6 w-6 items-center justify-center rounded-md text-text-300 transition-colors hover:bg-hover hover:text-text-100 disabled:pointer-events-none disabled:opacity-40"
      >
        <ArrowDownIcon size={14} />
      </button>
      <button
        type="button"
        aria-label={t('search.close')}
        title={t('search.close')}
        onClick={handleClose}
        className="flex h-6 w-6 items-center justify-center rounded-md text-text-300 transition-colors hover:bg-hover hover:text-text-100"
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
