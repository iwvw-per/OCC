import { useState, type ReactNode } from 'react'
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
const NUMBER_SPLIT_RE = /(\d+)/g

/**
 * 单个数字位：inline-grid 里叠放「旧数字 / 新数字」两个 glyph，容器裁切纵向溢出。
 * 参考 opencode 桌面端的 RollingNumber：不在外层套固定高度盒子，让 inline-grid
 * 的基线（首行 glyph 的文字基线）直接参与周围文本的行内排版。
 */
function RollingDigit({ digit }: { digit: string }) {
  const [roll, setRoll] = useState<{ current: string; previous: string | null; seq: number }>({
    current: digit,
    previous: null,
    seq: 0,
  })
  if (roll.current !== digit) {
    setRoll({ current: digit, previous: roll.current, seq: roll.seq + 1 })
  }
  return (
    <span data-rolling-digit="" className="inline-grid overflow-hidden tabular-nums">
      {roll.previous !== null && (
        <span
          key={`out-${roll.seq}`}
          aria-hidden="true"
          data-rolling-glyph="out"
          className="rolling-number-out pointer-events-none [grid-area:1/1]"
          onAnimationEnd={() => {
            setRoll(prev => (prev.seq === roll.seq ? { ...prev, previous: null } : prev))
          }}
        >
          {roll.previous}
        </span>
      )}
      <span
        key={`in-${roll.seq}`}
        data-rolling-glyph="in"
        className={cn('[grid-area:1/1]', roll.seq > 0 && 'rolling-number-in')}
      >
        {roll.current}
      </span>
    </span>
  )
}

/**
 * 摘要里的计数：高亮 + 数字变化时纵向滚动切换。
 *
 * 采用 opencode 桌面端同款结构：外层 inline-flex、逐位 inline-grid 裁切，
 * 不设固定高度/行高，继承周围文本的字体与行高，按文字基线自然对齐；
 * 等宽数字（tabular-nums）保证滚动时宽度不抖动。
 */
export function RollingNumber({ value, className }: { value: string; className?: string }) {
  const chars = [...value]
  const digits = chars.map((digit, index) => ({ digit, place: chars.length - 1 - index }))
  return (
    <span
      data-rolling-number=""
      className={cn(
        'inline-flex font-semibold tabular-nums [direction:ltr] [unicode-bidi:isolate]',
        '[-webkit-text-fill-color:currentColor]',
        className,
      )}
    >
      {digits.map(({ digit, place }) => (
        <RollingDigit key={`p-${place}`} digit={digit} />
      ))}
    </span>
  )
}

function renderSegmentText(text: string, segment: SummarySegment): ReactNode {
  if (segment.count === undefined) return text
  // 数字只做中性高亮（加粗 + 主文本色），不套用工具类别色，避免整行五颜六色
  const countClass = segment.type === 'error' ? 'text-danger-100' : 'text-text-100'
  const parts = text.split(NUMBER_SPLIT_RE)
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <RollingNumber key={`n-${index}`} value={part} className={countClass} />
    ) : (
      part
    ),
  )
}

export function ToolSummaryText({ segments, inlineIcons = false }: ToolSummaryTextProps) {
  const sepClass = 'mx-1 sm:mx-1.5 shrink-0 select-none text-text-500/50'

  return (
    <span
      data-tool-summary=""
      className="inline-flex min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap text-ui-caption leading-5"
    >
      {segments.map((seg, i) => {
        if (PURE_SEPARATOR_RE.test(seg.text)) {
          return (
            <span
              key={i}
              aria-hidden="true"
              data-summary-sep=""
              className={cn(sepClass, 'inline-flex h-5 items-center justify-center leading-5')}
            >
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

        // 图标与文字行盒都用 items-center 几何居中；数字保持行内基线流式排版，
        // 不再单独套 h-5 的 flex 盒，避免与中文文本/图标出现上下错位。
        return (
          <span key={i} data-summary-segment="" className="inline-flex h-5 shrink-0 items-center gap-1">
            {inlineIcons && seg.category && (
              <span
                aria-hidden="true"
                data-summary-icon=""
                className={cn(
                  'inline-flex h-5 w-3.5 shrink-0 items-center justify-center [-webkit-text-fill-color:currentColor] [&>svg]:h-3.5 [&>svg]:w-3.5',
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
            <span
              data-summary-label=""
              className={cn('inline-block whitespace-pre leading-5', tone)}
            >
              {renderSegmentText(displayText, seg)}
            </span>
            {hasTrailingSep && (
              <span
                aria-hidden="true"
                data-summary-sep=""
                className={cn(sepClass, 'inline-flex h-5 items-center justify-center leading-5')}
              >
                ·
              </span>
            )}
          </span>
        )
      })}
    </span>
  )
}
