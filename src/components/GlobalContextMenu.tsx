import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ContextMenu, ContextMenuItem } from './ui'
import { CopyIcon, CutIcon, LinkIcon, MessageSquareIcon, PasteIcon, SearchIcon, SelectAllIcon, CheckIcon } from './Icons'
import { copyTextToClipboard, readTextFromClipboard } from '../utils/clipboard'
import {
  copySelectionInTerminal,
  cutSelectionInEditable,
  pasteTextIntoEditable,
  pasteTextIntoTerminal,
  selectAllInEditable,
} from '../utils/editableActions'
import { captureTextSelection, type TextSelectionSnapshot } from '../utils/textSelection'
import { getContextMenuAvailability } from '../utils/contextMenuAvailability'
import { resolveUrlAtPoint } from '../utils/urlAtPoint'
import { textSelectionStore } from '../store/textSelectionStore'
import { isTauri, isTauriMobile } from '../utils/tauri'
import { OPEN_CHAT_SEARCH_EVENT } from '../features/chat/search/chatSearch'

interface MenuState {
  x: number
  y: number
  snapshot: TextSelectionSnapshot
  linkHref: string | null
  targetElement: Element | null
}

function resolveCopyableLink(target: Element | null): string | null {
  const anchor = target?.closest<HTMLAnchorElement>('a[href]')
  if (!anchor) return null
  const href = anchor.href
  if (!href || href.startsWith('javascript:')) return null
  return href
}

function normalizeSearchQuery(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function GlobalContextMenu({
  enabled = isTauri() && !isTauriMobile(),
}: {
  enabled?: boolean
}) {
  const { t } = useTranslation('common')
  const [menu, setMenu] = useState<MenuState | null>(null)

  useEffect(() => {
    if (!enabled) return
    const detachSelection = textSelectionStore.attach()
    const handleContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      const targetElement = event.target instanceof Element ? event.target : null
      const snapshot = captureTextSelection(event.target)
      const linkHref =
        resolveCopyableLink(targetElement) ??
        (event.clientX || event.clientY ? resolveUrlAtPoint(event.clientX, event.clientY) : null)
      const availability = getContextMenuAvailability(snapshot, linkHref)
      if (!availability.hasAny) {
        setMenu(null)
        return
      }
      setMenu({ x: event.clientX, y: event.clientY, snapshot, linkHref, targetElement })
    }
    document.addEventListener('contextmenu', handleContextMenu)
    return () => {
      document.removeEventListener('contextmenu', handleContextMenu)
      detachSelection()
    }
  }, [enabled])

  const closeMenu = useCallback(() => setMenu(null), [])

  const handleCopy = useCallback(() => {
    if (!menu) return
    const { snapshot, targetElement } = menu
    setMenu(null)
    if (snapshot.isTerminal) {
      copySelectionInTerminal(targetElement)
      return
    }
    if (snapshot.hasSelection && snapshot.text) {
      void copyTextToClipboard(snapshot.text).catch(() => {})
    }
  }, [menu])

  const handleCut = useCallback(() => {
    if (!menu?.snapshot.editableElement) return
    const el = menu.snapshot.editableElement
    const range = menu.snapshot.range
    setMenu(null)
    void cutSelectionInEditable(el, range).catch(() => {})
  }, [menu])

  const handlePaste = useCallback(() => {
    if (!menu) return
    const { snapshot, targetElement } = menu
    setMenu(null)
    void readTextFromClipboard()
      .then(text => {
        if (!text) return
        if (snapshot.isTerminal) {
          pasteTextIntoTerminal(targetElement, text)
          return
        }
        if (snapshot.editableElement) {
          pasteTextIntoEditable(snapshot.editableElement, text, snapshot.range)
        }
      })
      .catch(() => {})
  }, [menu])

  const handleSelectAll = useCallback(() => {
    const el = menu?.snapshot.editableElement
    setMenu(null)
    if (el) selectAllInEditable(el)
  }, [menu])

  const handleSearchInChat = useCallback(() => {
    if (!menu) return
    const query = normalizeSearchQuery(menu.snapshot.text)
    setMenu(null)
    if (!query) return
    window.dispatchEvent(new CustomEvent(OPEN_CHAT_SEARCH_EVENT, { detail: { query } }))
  }, [menu])

  const handleCopyLink = useCallback(() => {
    if (!menu?.linkHref) return
    const href = menu.linkHref
    setMenu(null)
    void copyTextToClipboard(href).catch(() => {})
  }, [menu])

  const handleQuoteSelection = useCallback(
    (prompt?: string) => {
      if (!menu) return
      const text = menu.snapshot.text
      if (!text.trim()) return
      const target = menu.targetElement
      const rangeNode =
        menu.snapshot.range?.commonAncestorContainer instanceof Element
          ? menu.snapshot.range.commonAncestorContainer
          : menu.snapshot.range?.commonAncestorContainer.parentElement ?? null
      const paneId =
        target?.closest<HTMLElement>('[data-pane-id]')?.dataset.paneId ??
        rangeNode?.closest<HTMLElement>('[data-pane-id]')?.dataset.paneId ??
        null
      const quoteText = text
      setMenu(null)
      window.dispatchEvent(
        new CustomEvent('occ:quote-selection', {
          detail: { text: quoteText, prompt: prompt ?? '', paneId },
        }),
      )
    },
    [menu],
  )

  if (!enabled || !menu) return null

  const availability = getContextMenuAvailability(menu.snapshot, menu.linkHref)
  const hasEditGroup = availability.cut || availability.copy || availability.paste || availability.selectAll
  const hasExtraGroup =
    availability.searchInChat || availability.quoteSelection || availability.copyLink
  const quickReplies = [
    { key: 'agree', prompt: t('contextMenu.quickReplyAgree') },
    { key: 'explain', prompt: t('contextMenu.quickReplyExplain') },
    { key: 'shorter', prompt: t('contextMenu.quickReplyShorter') },
  ]

  return (
    <ContextMenu
      position={{ x: menu.x, y: menu.y }}
      onClose={closeMenu}
      aria-label={t('contextMenu.label')}
      minWidth={190}
    >
      {availability.cut && (
        <ContextMenuItem icon={<CutIcon size={14} />} onClick={handleCut}>
          {t('contextMenu.cut')}
        </ContextMenuItem>
      )}
      {availability.copy && (
        <ContextMenuItem icon={<CopyIcon size={14} />} onClick={handleCopy}>
          {t('contextMenu.copy')}
        </ContextMenuItem>
      )}
      {availability.paste && (
        <ContextMenuItem icon={<PasteIcon size={14} />} onClick={handlePaste}>
          {t('contextMenu.paste')}
        </ContextMenuItem>
      )}
      {availability.selectAll && (
        <ContextMenuItem icon={<SelectAllIcon size={14} />} onClick={handleSelectAll}>
          {t('contextMenu.selectAll')}
        </ContextMenuItem>
      )}
      {hasEditGroup && hasExtraGroup && <div className="my-1 h-px bg-edge-muted/60" role="separator" />}
      {availability.searchInChat && (
        <ContextMenuItem icon={<SearchIcon size={14} />} onClick={handleSearchInChat}>
          {t('contextMenu.searchInChat')}
        </ContextMenuItem>
      )}
      {availability.quoteSelection && (
        <ContextMenuItem icon={<MessageSquareIcon size={14} />} onClick={() => handleQuoteSelection()}>
          {t('contextMenu.quoteInInput')}
        </ContextMenuItem>
      )}
      {availability.quoteSelection &&
        quickReplies.map(reply => (
          <ContextMenuItem
            key={reply.key}
            icon={<CheckIcon size={14} />}
            onClick={() => handleQuoteSelection(reply.prompt)}
          >
            {t(`contextMenu.quickReplyLabel`, { label: reply.prompt })}
          </ContextMenuItem>
        ))}
      {availability.copyLink && (
        <ContextMenuItem icon={<LinkIcon size={14} />} onClick={handleCopyLink}>
          {t('contextMenu.copyLink')}
        </ContextMenuItem>
      )}
    </ContextMenu>
  )
}
