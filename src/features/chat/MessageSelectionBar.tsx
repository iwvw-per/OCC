import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DownloadIcon, ImageIcon, CloseIcon } from '../../components/Icons'
import { InputDockCard } from './input/InputDockCard'
import type { Message } from '../../types/message'
import { useMessageSelection, messageSelectionStore } from '../../store/messageSelectionStore'
import { saveSelectedMessagesMarkdown } from '../../utils/messageSelectionExport'
import { exportNodeAsImage } from '../../utils/imageExport'
import { notificationStore } from '../../store/notificationStore'

export function MessageSelectionBar({
  sessionId,
  messages,
}: {
  sessionId: string | null
  messages: Message[]
}) {
  const { t } = useTranslation('chat')
  const selection = useMessageSelection(sessionId)
  const [exportingImages, setExportingImages] = useState(false)
  const selectedCount = selection.selectedIds.length
  const selectedSet = useMemo(() => new Set(selection.selectedIds), [selection.selectedIds])

  if (!selection.active || selectedCount === 0) return null

  const handleExportMarkdown = () => {
    const selectedMessages = messages.filter(message => selectedSet.has(message.info.id))
    saveSelectedMessagesMarkdown(selectedMessages, selection.selectedIds, 'selected-messages')
  }

  const handleExportImages = async () => {
    if (exportingImages) return
    setExportingImages(true)
    let exported = 0
    try {
      for (const id of selection.selectedIds) {
        const node = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
        if (!node) continue
        await exportNodeAsImage(node, { fileName: `message-${id}` })
        exported++
      }
      if (exported === 0) {
        notificationStore.push('error', t('messageSelection.exportImagesFailed'), '', sessionId ?? '')
      }
    } catch {
      notificationStore.push('error', t('messageSelection.exportImagesFailed'), '', sessionId ?? '')
    } finally {
      setExportingImages(false)
    }
  }

  return (
    <InputDockCard
      rootAttrs={{ 'data-message-selection-bar': '' }}
      icon={<DownloadIcon size={12} />}
      label={
        <span className="font-medium text-text-300">
          {t('messageSelection.selectedCount', { count: selectedCount })}
        </span>
      }
      actions={
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-ui-xs text-text-300 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
          >
            <DownloadIcon size={12} />
            {t('messageSelection.exportMarkdown')}
          </button>
          <button
            type="button"
            onClick={() => void handleExportImages()}
            disabled={exportingImages}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-ui-xs text-text-300 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected disabled:opacity-50"
          >
            <ImageIcon size={12} />
            {t('messageSelection.exportImages')}
          </button>
          <button
            type="button"
            onClick={() => messageSelectionStore.clear()}
            className="inline-flex size-7 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
            title={t('messageSelection.clear')}
            aria-label={t('messageSelection.clear')}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      }
    />
  )
}
