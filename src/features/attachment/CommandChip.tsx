import { memo } from 'react'
import { cn } from '../../utils/cn'
import { interactive } from '../../utils/interaction'
import type { Attachment } from './types'

interface CommandChipProps {
  attachment: Attachment
  className?: string
}

/**
 * CommandChip — 斜杠命令的轻量胶囊。
 *
 * 命令此前复用通用 AttachmentItem，因此长得和文件附件一样：
 * 终端图标、140px 定宽卡片、带 × 的移除按钮。但命令既不是文件也没有可展开内容，
 * 这套视觉会让人误以为「拖进来了一个东西」，而且正文里本来就有 `/goal` 文本，
 * 胶囊再占一整张卡片显得重复。
 *
 * 这里单独渲染成一行小胶囊：
 *   - 只有 `/` 字形 + 命令名，宽度贴合内容；
 *   - 不用 `×`：命令就是正文里那段 `/goal`，删掉文本即可，多一个删除按钮反而歧义；
 *   - 圆角与文字行高按行内元素处理，视觉上是「正文的补充说明」而不是独立卡片。
 */
export const CommandChip = memo(function CommandChip({ attachment, className }: CommandChipProps) {
  const name = attachment.commandName || attachment.displayName

  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-md px-2',
        'bg-text-100/[0.055] text-ui-caption text-text-200',
        'shadow-[inset_0_0_0_1px_hsl(var(--border-200)/0.35)]',
        'transition-colors duration-150',
        interactive.subtle,
        className,
      )}
      title={`/${name}`}
      // 用命令原文做无障碍名，不额外引 i18n key：
      // 命令名本身就是标识符（/goal），翻译它反而会让读屏念出一串无意义文字。
      aria-label={`/${name}`}
      data-command-chip={name}
    >
      <span aria-hidden="true" className="shrink-0 font-mono text-ui-xs leading-none text-text-400">
        /
      </span>
      <span className="min-w-0 truncate font-medium leading-5">{name}</span>
    </span>
  )
})
