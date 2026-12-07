import { memo } from 'react'
import { ModelIcon } from '@lobehub/icons'
import { PackageIcon } from '../../components/Icons'
import { cn } from '../../utils/cn'

interface ModelBrandIconProps {
  /** 模型 ID 或名称（如 deepseek-v4.1-flash、claude-sonnet-4、gemini-2.5-pro） */
  model?: string | null
  /** 兜底提供商 ID（当模型名为自定义别名时尝试匹配提供商） */
  providerId?: string | null
  size?: number
  className?: string
}

/**
 * 渲染 AI 模型对应的品牌图标（基于 @lobehub/icons ModelIcon）。
 * 未选中模型或为空时回退到中性 PackageIcon。
 */
export const ModelBrandIcon = memo(function ModelBrandIcon({
  model,
  providerId,
  size = 14,
  className,
}: ModelBrandIconProps) {
  const key = model?.trim() || providerId?.trim()
  if (!key) {
    return <PackageIcon size={size} className={cn('shrink-0 text-text-400', className)} />
  }
  return (
    <span aria-hidden="true" className={cn('inline-flex shrink-0 items-center justify-center', className)}>
      <ModelIcon model={key} size={size} type="color" />
    </span>
  )
})
