import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpIcon, ClockIcon, CloseIcon, GripVerticalIcon, PencilIcon } from '../../components/Icons'
import { NativeTooltip } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import type { QueuedInboxItem } from '../../store/messageStoreTypes'

interface QueuedInboxBarProps {
  items: QueuedInboxItem[]
  onCancel: (inboxId: string) => void
  onPromote?: (inboxId: string) => void
  onEdit?: (item: QueuedInboxItem) => void
  onReorder?: (fromId: string, toId: string) => void
}

export const QueuedInboxBar = memo(function QueuedInboxBar({
  items,
  onCancel,
  onPromote,
  onEdit,
  onReorder,
}: QueuedInboxBarProps) {
  const { t } = useTranslation('chat')
  const [dragId, setDragId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  if (items.length === 0) return null

  const renderItemActions = (item: QueuedInboxItem) => (
    <>
      {onEdit && item.text ? (
        <NativeTooltip>
          <button
            type="button"
            onClick={() => onEdit(item)}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
            title={t('queuedInbox.edit')}
            aria-label={t('queuedInbox.edit')}
          >
            <PencilIcon size={13} />
          </button>
        </NativeTooltip>
      ) : null}
      {onPromote && item.text ? (
        <NativeTooltip>
          <button
            type="button"
            onClick={() => onPromote(item.id)}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
            title={t('queuedInbox.sendNow')}
            aria-label={t('queuedInbox.sendNow')}
          >
            <ArrowUpIcon size={14} />
          </button>
        </NativeTooltip>
      ) : null}
      <NativeTooltip>
        <button
          type="button"
          onClick={() => onCancel(item.id)}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
          title={t('queuedInbox.cancel')}
          aria-label={t('queuedInbox.cancel')}
        >
          <CloseIcon size={14} />
        </button>
      </NativeTooltip>
    </>
  )

  return (
    <InputDockCard
      rootAttrs={{ 'data-queued-inbox': '' }}
      icon={<ClockIcon size={12} />}
      iconTone="queue"
      collapsible
      expanded={expanded}
      onToggle={() => setExpanded(prev => !prev)}
      expandLabel={t('queuedInbox.expand', { defaultValue: '展开排队消息' })}
      collapseLabel={t('queuedInbox.collapse', { defaultValue: '折叠排队消息' })}
      label={
        <span className="inline-flex min-w-0 items-center gap-1">
          <span className="shrink-0">{t('queuedInbox.title', { count: items.length })}</span>
          {!expanded && items[0]?.text && (
            <span className="min-w-0 truncate font-normal text-text-400">{items[0].text}</span>
          )}
        </span>
      }
      headerActions={!expanded && items[0] ? renderItemActions(items[0]) : undefined}
    >
      <ul className="max-h-32 overflow-y-auto custom-scrollbar">
        {items.map(item => (
          <li
            key={item.id}
            draggable={Boolean(onReorder) && items.length > 1}
            onDragStart={event => {
              if (!onReorder) return
              setDragId(item.id)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', item.id)
            }}
            onDragOver={event => {
              if (!onReorder || !dragId || dragId === item.id) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
            }}
            onDrop={event => {
              if (!onReorder || !dragId || dragId === item.id) return
              event.preventDefault()
              onReorder(dragId, item.id)
              setDragId(null)
            }}
            onDragEnd={() => setDragId(null)}
            className={`group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-hover ${dragId === item.id ? 'opacity-50' : ''}`}
          >
            {onReorder && items.length > 1 ? (
              <NativeTooltip>
                <span
                  className="inline-flex shrink-0 cursor-grab items-center text-text-500 active:cursor-grabbing"
                  aria-label={t('queuedInbox.reorder')}
                  title={t('queuedInbox.reorder')}
                >
                  <GripVerticalIcon size={13} />
                </span>
              </NativeTooltip>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-ui-base text-text-200">
              {item.text || t('queuedInbox.attachmentOnly')}
            </span>
            {renderItemActions(item)}
          </li>
        ))}
      </ul>
    </InputDockCard>
  )
})
