import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { CopyButton } from '../../components/ui'
import type { Message } from '../../types/message'

/**
 * 触发型消息视图（目标模式续跑 / 自动化任务 / Agent 代发指令 / 后台任务回执）。
 *
 * 这类消息不是人类输入，但会开启新的处理块：
 * - placement = 'user'：显示在用户侧气泡位，带来源徽章（如「目标模式」），
 *   让用户看清是 Agent 以系统/用户身份发给自己的指令；
 * - placement = 'notice'：显示为系统通知条，不占用户气泡，也不提供编辑/撤回/分叉。
 */
export const TriggerMessageView = memo(function TriggerMessageView({ message }: { message: Message }) {
  const { t } = useTranslation('message')
  const { info, content } = message
  const placement = info.triggerPlacement ?? 'notice'
  const isUserSide = placement === 'user'
  const label = info.triggerLabel ?? t('trigger.defaultLabel', { defaultValue: '系统触发' })

  const rawText = content
    .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('')
    .trim()
  const title = info.triggerTitle?.trim() || rawText.split(/\r?\n/).find(Boolean) || label
  const detail = rawText && rawText !== title ? rawText : ''

  if (isUserSide) {
    return (
      <div
        data-message-root
        data-message-id={info.id}
        data-trigger-kind={info.triggerKind}
        data-trigger-placement="user"
        className="flex flex-col items-end group w-full"
      >
        <div className="flex flex-col gap-1 items-end max-w-full">
          <span className="inline-flex items-center gap-1 rounded-md border border-edge-muted bg-surface px-2 py-0.5 text-ui-caption text-text-500">
            {label}
          </span>
          <div className="max-w-full rounded-2xl border border-dashed border-edge-muted bg-card px-4 py-2.5 shadow-inset-raised">
            <div className="m-0 break-words text-ui-base text-text-100 leading-relaxed whitespace-pre-wrap">
              {title}
            </div>
            {detail && (
              <details className="mt-1.5">
                <summary className="cursor-pointer select-none text-ui-caption text-text-400 hover:text-text-300">
                  {t('trigger.showInstruction', { defaultValue: '查看完整指令' })}
                </summary>
                <div className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-edge-muted/60 pt-1.5 text-ui-caption leading-relaxed text-text-400">
                  {detail}
                </div>
              </details>
            )}
            {detail && (
              <div className="mt-1 flex justify-end">
                <CopyButton text={detail} position="static" />
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      data-message-root
      data-message-id={info.id}
      data-trigger-kind={info.triggerKind}
      data-trigger-placement="notice"
      className="flex justify-start w-full group"
    >
      <div className="flex min-w-0 max-w-full items-start gap-2 rounded-xl border border-edge-muted bg-surface px-3 py-2 text-ui-caption text-text-400">
        <span className="mt-0.5 inline-flex shrink-0 items-center rounded-md border border-edge-muted bg-card px-1.5 py-0.5 text-text-500">
          {label}
        </span>
        <div className="min-w-0">
          <div className="break-words leading-relaxed text-text-200 whitespace-pre-wrap">{title}</div>
          {detail && (
            <details className="mt-1">
              <summary className="cursor-pointer select-none text-text-500 hover:text-text-400">
                {t('trigger.showReceipt', { defaultValue: '查看详情' })}
              </summary>
              <div className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-edge-muted/60 pt-1 text-text-400">
                {detail}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  )
})
