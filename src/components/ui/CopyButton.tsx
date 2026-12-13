import { useState, useCallback, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { CopyIcon, CheckIcon } from '../Icons'
import { clsx } from 'clsx'
import { clipboardErrorHandler, copyTextToClipboard } from '../../utils'
import { hapticTap } from '../../utils/haptics'
import { NativeTooltip } from './Tooltip'

interface CopyButtonProps {
  text: string
  className?: string
  position?: 'absolute' | 'static'
  /** 用于指定 group 名称，默认响应任意父级 group */
  groupName?: string
}

export function CopyButton({ text, className, position = 'absolute', groupName }: CopyButtonProps) {
  const { t } = useTranslation('common')
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 清理 timeout，防止内存泄漏
  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
      }
    }
  }, [])

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation() // Prevent triggering parent clicks
      try {
        await copyTextToClipboard(text)
        setCopied(true)
        // 复制成功给一记"回执"震动：与普通点击的轻触区分开。
        // 按钮同时标 data-haptic="none"，避免全局点击监听再补一记 light 造成双振。
        hapticTap('success')
        // 清理之前的 timeout
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current)
        }
        timeoutRef.current = setTimeout(() => setCopied(false), 2000)
      } catch (err) {
        clipboardErrorHandler('copy', err)
      }
    },
    [text],
  )

  // 根据 groupName 决定 hover 触发的 class
  const hoverClass = groupName ? `group-hover/${groupName}:opacity-100` : 'group-hover:opacity-100'

  return (
    <NativeTooltip>
      <button
        onClick={handleCopy}
        data-haptic="none"
        className={clsx(
          'inline-flex items-center justify-center',
          'size-7 rounded-md',
          'transition-colors duration-150',
          // State styles
          copied
            ? 'text-success-100 hover:bg-hover active:bg-selected'
            : 'text-text-400 hover:bg-hover hover:text-text-100 active:bg-selected',
          // Position variant
          position === 'absolute' && `absolute top-2 right-2 z-10 opacity-0 ${hoverClass}`,
          className,
        )}
        title={copied ? t('copied') : t('copy')}
        aria-label={copied ? t('copied') : t('copyToClipboard')}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
      </button>
    </NativeTooltip>
  )
}
