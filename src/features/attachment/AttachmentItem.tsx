import { useState, useCallback, useRef, useEffect, memo } from 'react'
import { logger } from '../../utils/logger'
import { useTranslation } from 'react-i18next'
import { CloseIcon, ChevronDownIcon, CopyIcon, CheckIcon, DownloadIcon, ExpandIcon } from '../../components/Icons'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import { getAttachmentIcon, hasExpandableContent } from './utils'
import { getMaterialIconUrl } from '../../utils/materialIcons'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useCompositorExpand } from '../../hooks/useCompositorExpand'
import { AttachmentDetailModal } from './AttachmentDetailModal'
import { clipboardErrorHandler, copyTextToClipboard } from '../../utils'
import { saveData } from '../../utils/downloadUtils'
import type { Attachment } from './types'

interface AttachmentItemProps {
  attachment: Attachment
  onRemove?: (id: string) => void
  size?: 'sm' | 'md'
  expandable?: boolean
  className?: string
}

function AttachmentItemComponent({
  attachment,
  onRemove,
  size = 'md',
  expandable = false,
  className,
}: AttachmentItemProps) {
  const { t } = useTranslation(['commands', 'common'])
  const [isExpanded, setIsExpanded] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const shouldRenderBody = useDelayedRender(isExpanded)
  // Android expand: 展开用 max-height 假高度，避免 WebView 在 grid-rows 动画中画空白。
  const {
    contentRef: expandContentRef,
    layoutOpen: expandLayoutOpen,
    panelClassName: expandPanelClassName,
  } = useCompositorExpand(isExpanded)

  const { Icon, colorClass } = getAttachmentIcon(attachment)
  const canExpand = expandable && hasExpandableContent(attachment)

  const isImage = attachment.mime?.startsWith('image/') === true
  const showImagePreview = isImage && !!attachment.url && !imageError
  const showImageTile = showImagePreview && !expandable

  // file/folder 使用 material icon，其他类型用通用 SVG 图标
  const useMaterialIcon = attachment.type === 'file' || attachment.type === 'folder'
  const materialIconUrl = useMaterialIcon
    ? getMaterialIconUrl(
        attachment.relativePath || attachment.displayName,
        attachment.type === 'folder' ? 'directory' : 'file',
      )
    : null

  // 宽度模型：学习 ReasoningPartView 的做法
  // 收起时固定宽度，展开时用百分比+max限制（可被 CSS 过渡）
  // 不用 w-auto（无法过渡），用 w-full（百分比 → 计算像素 → 可过渡）
  const collapsedWidth = className ? '' : 'w-[140px]'
  const expandedWidth = 'w-full min-w-[140px] max-w-[440px]'

  // 输入框附件里的图片：隐藏文件名，显示更大缩略图；点击图片打开大图预览，
  // 删除按钮悬浮在右上角。加载失败时回退到普通文件 chip。
  if (showImageTile) {
    return (
      <div className="relative shrink-0 snap-start">
        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          aria-label={attachment.displayName}
          title={attachment.displayName}
          className="block size-16 overflow-hidden rounded-lg border border-edge bg-bg-300/50 transition-shadow duration-150 hover:shadow-[0_2px_8px_hsl(var(--always-black)/0.25)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-main-100/60"
        >
          <img
            src={attachment.url}
            alt={attachment.displayName}
            className="h-full w-full object-cover"
            loading="lazy"
            decoding="async"
            onError={() => setImageError(true)}
            data-attachment-thumbnail
          />
        </button>
        {onRemove && (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation()
              onRemove(attachment.id)
            }}
            className={cn(
              'absolute right-1 top-1 z-10 grid size-5 place-items-center rounded-full',
              'bg-bg-000/85 text-text-100 shadow-[0_1px_3px_hsl(var(--always-black)/0.35)] backdrop-blur-sm',
              'transition-colors duration-150 hover:bg-danger-100/90 active:bg-danger-100/80',
            )}
            aria-label={t('attachment.removeAttachment')}
            title={t('attachment.removeAttachment')}
          >
            <CloseIcon size={10} />
          </button>
        )}
        <AttachmentDetailModal attachment={attachment} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
      </div>
    )
  }

  return (
    <div
      className={`relative group flex min-w-0 max-w-full flex-col overflow-hidden transition-all duration-300 ease-out ${
        className || ''
      } ${isExpanded ? expandedWidth : collapsedWidth}`}
    >
      {/* 标签头部 */}
      <div
        className={cn(
          'group/chip flex items-center gap-1.5 w-full',
          'px-2 py-1 rounded-lg',
          // 用 inset 细描边 + 顶部高光代替实线边框：输入框内的 chip 与浅色底同层，
          // 实线 border 会和托盘描边抢视觉重量，看起来像第二个输入框。
          'bg-bg-000/70 shadow-[inset_0_0_0_1px_hsl(var(--border-200)/0.45),inset_0_1px_0_hsl(var(--always-white)/0.045)]',
          // 悬停时才浮现底部投影，让 chip 有轻微「抬起」的实体感；
          // 常态不投影，避免密集多个附件时底下一排阴影互相叠加。
          'transition-[background-color,box-shadow] duration-150',
          canExpand &&
            'hover:bg-bg-000/90 hover:shadow-[inset_0_0_0_1px_hsl(var(--border-300)/0.6),inset_0_1px_0_hsl(var(--always-white)/0.06),0_1px_2px_hsl(var(--always-black)/0.18)]',
          size === 'sm' ? 'text-ui-caption' : 'text-ui-base',
          canExpand && interactive.subtle,
        )}
        onClick={canExpand ? () => setIsExpanded(!isExpanded) : undefined}
        data-haptic={canExpand ? 'light' : undefined}
      >
        {showImagePreview ? (
          <img
            src={attachment.url}
            alt={attachment.displayName}
            width={28}
            height={28}
            className="size-7 shrink-0 rounded-md bg-bg-300/50 object-cover"
            loading="lazy"
            decoding="async"
            onError={() => setImageError(true)}
            data-attachment-thumbnail
          />
        ) : materialIconUrl ? (
          <img
            src={materialIconUrl}
            alt=""
            width={14}
            height={14}
            className="shrink-0"
            loading="lazy"
            decoding="async"
            onError={e => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : (
          <span
            className={`${colorClass} flex items-center justify-center w-4 h-4 shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5`}
          >
            <Icon />
          </span>
        )}
        <span className="text-text-200 flex-1 min-w-0 truncate text-left leading-5">{attachment.displayName}</span>
        {canExpand && (
          <span
            className={`text-text-400 transition-transform duration-300 ${isExpanded ? '' : '-rotate-90'}`}
            aria-hidden="true"
          >
            <ChevronDownIcon size={10} />
          </span>
        )}
        {onRemove && (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation()
              onRemove(attachment.id)
            }}
            className={cn(
              'ml-0.5 -mr-0.5 grid size-5 shrink-0 place-items-center rounded-sm text-text-400',
              // 移除按钮是 chip 里唯一的操作点，悬停时给一个明确的可点区域，
              // 而不是让整条 chip 的底色变化去暗示「这里能关」。
              'transition-colors duration-150 hover:bg-danger-100/12 hover:text-danger-100',
              'active:bg-danger-100/20',
            )}
            aria-label={t('attachment.removeAttachment')}
          >
            <CloseIcon size={11} />
          </button>
        )}
      </div>

      {/* 展开的详情面板 - grid-rows 动画（和 think tag 同源）；Android 用 max-height 假高度 */}
      {canExpand && (
        <div className={`grid ${expandPanelClassName} ${expandLayoutOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
          <div className="min-w-0 overflow-hidden" ref={expandContentRef}>
            {shouldRenderBody && (
              <ExpandedContent
                attachment={attachment}
                imageError={imageError}
                onImageError={() => setImageError(true)}
                onOpenDetail={() => setIsModalOpen(true)}
              />
            )}
          </div>
        </div>
      )}

      {/* 附件详情弹窗 */}
      <AttachmentDetailModal attachment={attachment} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </div>
  )
}

interface ExpandedContentProps {
  attachment: Attachment
  imageError: boolean
  onImageError: () => void
  onOpenDetail: () => void
}

function MetaRow({
  label,
  value,
  copyable,
  className = '',
}: {
  label: string
  value?: string
  copyable?: boolean
  className?: string
}) {
  if (!value) return null
  return (
    <div className="flex min-w-0 gap-2">
      <span className="text-text-400 shrink-0 select-none">{label}:</span>
      <span className={`min-w-0 font-mono break-all text-text-200 ${copyable ? 'select-all' : ''} ${className}`}>
        {value}
      </span>
    </div>
  )
}

function ExpandedContent({ attachment, imageError, onImageError, onOpenDetail }: ExpandedContentProps) {
  const { t } = useTranslation(['commands', 'common'])
  const { type, url, content, relativePath, mime, agentName, agentDescription } = attachment
  const isImage = mime?.startsWith('image/')
  const hasContent = !!content
  const hasDownloadable = hasContent || (!!isImage && !!url)

  // Content Area
  let contentNode = null

  if (isImage && url && !imageError) {
    contentNode = (
      <div className="p-2">
        <img
          src={url}
          alt={attachment.displayName}
          onError={onImageError}
          loading="lazy"
          className="max-h-64 w-full rounded-lg object-contain bg-bg-300/50"
        />
      </div>
    )
  } else if (content) {
    contentNode = (
      <div className="max-h-64 overflow-auto custom-scrollbar">
        <pre className="p-2 text-ui-caption font-mono text-text-300 whitespace-pre-wrap break-all">
          {content.length > 5000 ? content.slice(0, 5000) + '\n\n' + t('common:truncated') : content}
        </pre>
      </div>
    )
  }

  return (
    <div className="mt-1 min-w-0 max-w-full rounded-md bg-bg-200 border border-edge-strong overflow-hidden w-full">
      {contentNode}

      {/* 操作按钮栏 */}
      <ActionBar
        attachment={attachment}
        hasContent={hasContent}
        hasDownloadable={hasDownloadable}
        onOpenDetail={onOpenDetail}
        showBorderTop={!!contentNode}
      />

      {/* 元信息 */}
      <div
        className={`p-2 text-ui-caption space-y-1 text-text-300 bg-bg-100/50 ${contentNode || hasContent || hasDownloadable ? 'border-t border-edge-strong' : ''}`}
      >
        {type === 'text' && <MetaRow label={t('attachment.category')} value={t('attachment.context')} />}

        {/* Full Path / URL */}
        <MetaRow
          label={t('attachment.source')}
          value={
            url && !(url.startsWith('data:') && isImage && !imageError)
              ? url.startsWith('file:///')
                ? decodeURIComponent(url.replace(/^file:\/\/\/?/, ''))
                : url
              : undefined
          }
          copyable
          className={url?.startsWith('data:') ? 'line-clamp-4' : ''}
        />

        <MetaRow label={t('attachment.refPath')} value={relativePath} />
        <MetaRow label={t('attachment.type')} value={type === 'folder' ? t('attachment.directory') : mime} />

        {attachment.originalSource && typeof attachment.originalSource === 'object' && (
          <>
            {attachment.originalSource.type === 'symbol' && (
              <>
                <MetaRow label={t('attachment.symbol')} value={attachment.originalSource.name} />
                <MetaRow label={t('attachment.kind')} value={String(attachment.originalSource.kind)} />
                <MetaRow
                  label={t('attachment.range')}
                  value={
                    attachment.originalSource.range
                      ? `L${attachment.originalSource.range.start.line}:${attachment.originalSource.range.start.character}`
                      : undefined
                  }
                />
              </>
            )}
            {attachment.originalSource.type === 'resource' && (
              <>
                <MetaRow label={t('attachment.resource')} value={attachment.originalSource.uri} copyable />
                <MetaRow label={t('attachment.client')} value={attachment.originalSource.clientName} />
              </>
            )}
            {(attachment.originalSource.value ||
              (attachment.originalSource.text && attachment.originalSource.text?.value)) && (
              <MetaRow
                label={t('attachment.mentionLabel')}
                value={attachment.originalSource.value || attachment.originalSource.text?.value}
              />
            )}
          </>
        )}

        <MetaRow label={t('attachment.agentLabel')} value={agentName} />
        <MetaRow label={t('attachment.desc')} value={agentDescription} className="line-clamp-2" />
      </div>
    </div>
  )
}

// ============================================
// ActionBar - 操作按钮栏（查看详情、复制、下载）
// ============================================

interface ActionBarProps {
  attachment: Attachment
  hasContent: boolean
  hasDownloadable: boolean
  onOpenDetail: () => void
  showBorderTop: boolean
}

function ActionBar({ attachment, hasContent, hasDownloadable, onOpenDetail, showBorderTop }: ActionBarProps) {
  const { t } = useTranslation(['commands', 'common'])
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
    }
  }, [])

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!attachment.content) return
      try {
        await copyTextToClipboard(attachment.content)
        setCopied(true)
        if (timeoutRef.current) clearTimeout(timeoutRef.current)
        timeoutRef.current = setTimeout(() => setCopied(false), 2000)
      } catch (err) {
        clipboardErrorHandler('copy', err)
      }
    },
    [attachment.content],
  )

  const handleDownload = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      const isImage = attachment.mime?.startsWith('image/')
      const fileName = attachment.displayName || (isImage ? 'image' : 'attachment.txt')

      if (isImage && attachment.url) {
        // 图片：从 data URI 或 URL fetch 后保存
        fetch(attachment.url)
          .then(res => res.arrayBuffer())
          .then(buf => saveData(new Uint8Array(buf), fileName, attachment.mime || 'image/png'))
          .catch(err => logger.warn('[AttachmentItem] save image failed:', err))
      } else if (attachment.content) {
        saveData(new TextEncoder().encode(attachment.content), fileName, 'text/plain;charset=utf-8')
      }
    },
    [attachment],
  )

  const handleOpenDetail = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onOpenDetail()
    },
    [onOpenDetail],
  )

  if (!hasContent && !hasDownloadable) return null

  const btnBase = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-ui-xs transition-colors duration-150'

  return (
    <div
      className={`flex flex-wrap items-center gap-1 px-2 py-1 bg-bg-100/30 ${showBorderTop ? 'border-t border-edge-strong' : ''}`}
    >
      <button
        type="button"
        onClick={handleOpenDetail}
        className={cn(btnBase, 'text-text-400', interactive.subtle)}
      >
        <ExpandIcon size={11} />
        <span>{t('common:detail')}</span>
      </button>

      {hasContent && (
        <button
          type="button"
          onClick={handleCopy}
          className={cn(btnBase, copied ? 'text-success-100' : cn('text-text-400', interactive.subtle))}
        >
          {copied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
          <span>{copied ? t('common:copied') : t('common:copy')}</span>
        </button>
      )}

      {hasDownloadable && (
        <button
          type="button"
          onClick={handleDownload}
          className={cn(btnBase, 'text-text-400', interactive.subtle)}
        >
          <DownloadIcon size={11} />
          <span>{t('common:save')}</span>
        </button>
      )}
    </div>
  )
}

// ============================================
// Export with memo for performance optimization
// ============================================

export const AttachmentItem = memo(AttachmentItemComponent)
