import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpIcon, ClockIcon, CloseIcon } from '../../components/Icons'
import { NativeTooltip } from '../../components/ui'
import { InputDockCard } from './input/InputDockCard'
import type { QueuedInboxItem } from '../../store/messageStoreTypes'

interface QueuedInboxBarProps {
  items: QueuedInboxItem[]
  onCancel: (inboxId: string) => void
  onPromote?: (inboxId: string) => void
}

/**
 * 「排队中」消息条(v2 `session.inbox.enqueued` → `.delivered`)。
 *
 * 为什么需要:排队中的用户消息在消息流里和已发送的长得一样,用户不知道它其实
 * 还没被 runner 取走;此前唯一能中止它的办法是**中止整个会话**。
 *
 * 挂在输入框上方(`InputBox` 的 `topAccessory` 插槽,绝对定位在框体上方),
 * 不参与消息流虚拟列表 —— 避免给高频渲染路径增加负担。
 *
 * 外壳复用 InputDockCard，与「目标」条保持同款。
 */
export const QueuedInboxBar = memo(function QueuedInboxBar({ items, onCancel, onPromote }: QueuedInboxBarProps) {
  const { t } = useTranslation('chat')
  if (items.length === 0) return null

  return (
    <InputDockCard
      rootAttrs={{ 'data-queued-inbox': '' }}
      icon={<ClockIcon size={12} />}
      label={<span className="font-medium text-text-300">{t('queuedInbox.title', { count: items.length })}</span>}
      meta={<span className="text-ui-xs text-text-500">{items.length}</span>}
    >
      <ul className="max-h-32 overflow-y-auto custom-scrollbar">
        {items.map(item => (
          <li key={item.id} className="group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-hover">
            {/* 正文不挂 tooltip：文字已完整显示，hover 再弹同样的内容属于重复信息 */}
            <span className="min-w-0 flex-1 truncate text-ui-base text-text-200">
              {item.text || t('queuedInbox.attachmentOnly')}
            </span>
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
          </li>
        ))}
      </ul>
    </InputDockCard>
  )
})
