// ============================================
// TimelineReportAxis — 报告页的纵向时间轴
// ============================================
//
// 顶端是现在,越往下越早;滚动查看更早的报告,Ctrl/⌘+滚轮缩放。
// 卡片高度按真实时长换算,过短保留最小可读高度以保证能点中。

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpIcon } from 'lucide-react'
import { Chip } from './ui'
import { cn } from '../utils/cn'
import { interactive } from '../utils/interaction'
import {
  buildMarks,
  formatSpan,
  reportDensity,
  HISTORY_MS,
  pixelsPerHour,
  placeReportsByLevel,
  scaleStops,
  zoomFor,
} from '../features/workStatus/reportTimeline'
import { formatClockSeconds } from '../features/workStatus/timelineFormat'
import type { TimelineReport } from '../api/timeline'

export interface TimelineReportAxisProps {
  reports: readonly TimelineReport[]
  /** 轴锚点(通常是最后一个报告结束或当前时刻) */
  anchor: number
  scale: number
  onScaleChange: (scale: number) => void
  onOpenReport: (id: string) => void
}

const AXIS_WIDTH = 52
const MIN_ZOOM = 0
const MAX_ZOOM = 6

export const TimelineReportAxis = memo(function TimelineReportAxis({
  reports,
  anchor,
  scale,
  onScaleChange,
  onOpenReport,
}: TimelineReportAxisProps) {
  const { t } = useTranslation('chat')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(560)
  const [scrolled, setScrolled] = useState(false)

  const backToNow = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  useEffect(() => {
    const node = scrollRef.current
    if (!node || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(entries => {
      const entry = entries[0]
      if (entry) setHeight(entry.contentRect.height)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const stops = useMemo(() => scaleStops(height), [height])
  const pxPerHour = pixelsPerHour(scale, stops)
  const columns = useMemo(() => placeReportsByLevel(reports, anchor, pxPerHour), [reports, anchor, pxPerHour])
  const placed = useMemo(() => columns.flatMap(column => column.items), [columns])
  const marks = useMemo(() => buildMarks(anchor, pxPerHour, anchor - HISTORY_MS), [anchor, pxPerHour])
  const contentHeight = useMemo(() => {
    const last = placed.at(-1)
    return Math.max(height, (last ? last.top + last.height : 0) + 48)
  }, [placed, height])

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return undefined
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const current = pixelsPerHour(scale, stops)
      const nextPx = current * (event.deltaY > 0 ? 0.92 : 1.08)
      onScaleChange(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomFor(nextPx, stops))))
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [scale, stops, onScaleChange])

  return (
    <div data-timeline-axis className="relative flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5 pt-2 text-ui-xs text-text-500">
        <span className="min-w-0 truncate">{t('workStatus.timeline.axisHint')}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onScaleChange(Math.max(MIN_ZOOM, scale - 1))}
            disabled={scale <= MIN_ZOOM}
            aria-label={t('workStatus.timeline.zoomOut')}
            className={cn('h-5 w-5 rounded text-text-500', interactive.subtle, 'disabled:opacity-40')}
          >
            −
          </button>
          <span data-timeline-zoom className="min-w-[52px] text-center tabular-nums">{Math.round(pxPerHour)}px/h</span>
          <button
            type="button"
            onClick={() => onScaleChange(Math.min(MAX_ZOOM, scale + 1))}
            disabled={scale >= MAX_ZOOM}
            aria-label={t('workStatus.timeline.zoomIn')}
            className={cn('h-5 w-5 rounded text-text-500', interactive.subtle, 'disabled:opacity-40')}
          >
            +
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={event => setScrolled(event.currentTarget.scrollTop > 120)}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar"
      >
        <div className="relative flex" style={{ height: contentHeight }}>
          <div className="relative shrink-0 border-r border-border-200/40" style={{ width: AXIS_WIDTH }}>
            {/* 不 sticky:往下滚三屏后,顶部那个「现在」就不再是屏幕里的现在,
                而是整条轴的原点。让它随内容滚走,位置才可信。 */}
            <div className="absolute inset-x-0 top-0 z-10 px-2 py-1 text-ui-xs font-medium text-accent-main-100">
              {t('workStatus.timeline.now')}
            </div>
            {marks.map(mark => (
              <div
                key={mark.at}
                data-timeline-tick
                data-major={mark.major || undefined}
                className={cn(
                  'absolute right-0 -translate-y-1/2 pr-2 text-ui-xs tabular-nums',
                  mark.major ? 'font-medium text-text-300' : 'text-text-500/60',
                )}
                style={{ top: mark.px }}
              >
                {mark.label}
              </div>
            ))}
          </div>

          <div className="relative flex min-w-0 flex-1 gap-1.5 pr-3">
            {/* 现在这条参考线贯穿右栏,给卡片列表一个明确的起点。 */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 z-[1] border-t border-accent-main-100/60"
              aria-hidden="true"
            />
            {marks.map(mark => (
              <div
                key={mark.at}
                className={cn(
                  'pointer-events-none absolute inset-x-0 border-t',
                  mark.major ? 'border-border-200/40' : 'border-border-200/20',
                )}
                style={{ top: mark.px }}
              />
            ))}

            {/* 按报告层级分列(对齐 DSH 的 Schedule):不同层级的粒度差得远,
                15 分钟的汇总和 30 秒的明细塞进同一列时,短报告会被挤成一坨。
                分列后每列各自推挤,互不遮挡。 */}
            {columns.map(column => (
              <div key={column.level} data-report-column={column.level} className="relative min-w-0 flex-1">
                {column.items.map(({ report, top, height: cardHeight }) => {
                  const density = reportDensity(cardHeight)
                  return (
                    <button
                      key={report.id}
                      type="button"
                      data-density={density}
                      onClick={() => onOpenReport(report.id)}
                      aria-label={t('workStatus.timeline.openReport', {
                        range: `${formatClockSeconds(report.start)} - ${formatClockSeconds(report.end)}`,
                        summary: report.summary,
                      })}
                      style={{ top, height: cardHeight }}
                      className={cn(
                        'absolute inset-x-0 overflow-hidden rounded-md text-left transition-colors duration-150 hover:bg-hover',
                        'border border-border-200/60 border-l-2 bg-bg-200/40',
                        report.level <= 0 ? 'border-l-info-100/70' : 'border-l-border-200',
                      )}
                    >
                      {/* 内容区吸顶(对齐 DSH 的 .timeline-block-content):
                          卡片比视口还高时,滚到中段仍能看到时长与摘要。 */}
                      <span
                        className={cn(
                          'sticky top-0 flex flex-col gap-1 bg-bg-200',
                          density === 'bar' ? 'px-2 py-1' : 'px-2.5 py-1.5',
                        )}
                      >
                        {density !== 'bar' && (
                          <span className="flex shrink-0 items-center gap-1.5 text-ui-xs tabular-nums text-text-500">
                            <span className="text-text-400">{formatSpan(report.end - report.start)}</span>
                            {report.source === 'no-activity' && (
                              <Chip tone="neutral" size="xs">
                                {t('workStatus.timeline.noActivity')}
                              </Chip>
                            )}
                          </span>
                        )}
                        <span
                          className={cn(
                            'text-ui-sm text-text-200',
                            density === 'bar' || density === 'compact' ? 'truncate' : 'line-clamp-3',
                          )}
                        >
                          {report.summary}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}

            {columns.length === 0 && (
              <div className="flex flex-1 items-center justify-center px-6 text-center text-ui-caption text-text-500">
                {t('workStatus.timeline.noReports')}
              </div>
            )}
          </div>
        </div>
      </div>

      {scrolled && (
        <button
          type="button"
          onClick={backToNow}
          aria-label={t('workStatus.timeline.backToNow')}
          className={cn(
            'absolute bottom-3 right-3 flex items-center gap-1 rounded-md border border-border-200/60 bg-bg-200 px-2.5 py-1 text-ui-xs text-text-300 shadow-sm',
            interactive.subtle,
          )}
        >
          <ArrowUpIcon size={12} />
          {t('workStatus.timeline.now')}
        </button>
      )}
    </div>
  )
})
