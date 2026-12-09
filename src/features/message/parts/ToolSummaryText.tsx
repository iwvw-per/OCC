import { LightbulbIcon } from '../../../components/Icons'
import { getToolColorClass, getToolIcon } from '../tools'
import { SUMMARY_CATEGORY_TOOL, type SummarySegment } from '../toolStepsSummary'
import { cn } from '../../../utils/cn'

interface ToolSummaryTextProps {
  segments: SummarySegment[]
  /**
   * 移动端：把每个操作类别的图标内联到对应文字旁，替代右侧独立的 ToolIconStrip
   * （窄屏放不下整条图标条）。
   */
  inlineIcons?: boolean
}

const PURE_SEPARATOR_RE = /^\s*[·•]\s*$/
const TRAILING_SEPARATOR_RE = /\s*[·•]\s*$/

export function ToolSummaryText({ segments, inlineIcons = false }: ToolSummaryTextProps) {
  const sepClass = 'mx-1 sm:mx-1.5 shrink-0 select-none text-text-500/50'

  return (
    <span className="inline-flex min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap text-ui-caption leading-5">
      {segments.map((seg, i) => {
        if (PURE_SEPARATOR_RE.test(seg.text)) {
          return (
            <span key={i} aria-hidden="true" className={sepClass}>
              ·
            </span>
          )
        }

        const hasTrailingSep = TRAILING_SEPARATOR_RE.test(seg.text)
        const displayText = hasTrailingSep ? seg.text.replace(TRAILING_SEPARATOR_RE, '').trimEnd() : seg.text

        const tone =
          seg.type === 'error'
            ? 'text-danger-100'
            : seg.type === 'active'
              ? 'reasoning-shimmer-text'
              : 'text-text-300'

        // 外层与每段均走 inline-flex items-center：图标、文字、middot 与右侧 diff 严格共享同一几何中轴。
        return (
          <span key={i} className="inline-flex shrink-0 items-center">
            <span className={cn('inline-flex items-center gap-0.5 sm:gap-1 whitespace-nowrap leading-5', tone)}>
              {inlineIcons && seg.category && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex shrink-0 items-center [-webkit-text-fill-color:currentColor] [&>svg]:h-3 [&>svg]:w-3',
                    seg.type === 'normal'
                      ? getToolColorClass(SUMMARY_CATEGORY_TOOL[seg.category])
                      : seg.type === 'active'
                        ? 'text-accent-main-100'
                        : 'text-danger-100',
                  )}
                >
                  {seg.category === 'think' ? <LightbulbIcon /> : getToolIcon(SUMMARY_CATEGORY_TOOL[seg.category])}
                </span>
              )}
              <span>{displayText}</span>
            </span>
            {hasTrailingSep && (
              <span aria-hidden="true" className={sepClass}>
                ·
              </span>
            )}
          </span>
        )
      })}
    </span>
  )
}
