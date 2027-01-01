// ============================================
// ProjectedRowsVirtualList — RowModel 行级虚拟列表（阶段 2）
// ============================================
// 每行独立虚拟化：单轮数百步/大 diff 不再作为一个整行挂载。

import { memo, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { RowModel } from './rowModel'
import { estimateRowSize } from './rowEstimate'
import { ProjectedRowView } from './RowViews'

export interface ProjectedRowsVirtualListProps {
  rows: RowModel[]
  className?: string
  overscan?: number
  /** 测试/SSR 可注入初始视口尺寸，避免首帧 0 高度 */
  initialRect?: { width: number; height: number }
}

export const ProjectedRowsVirtualList = memo(function ProjectedRowsVirtualList({
  rows,
  className,
  overscan = 6,
  initialRect,
}: ProjectedRowsVirtualListProps) {
  const parentRef = useRef<HTMLDivElement>(null)
  const initialMeasurementsCache = useMemo(() => {
    let start = 0
    return rows.map((row, index) => {
      const size = estimateRowSize(row)
      const item = { index, key: row.key, start, size, end: start + size, lane: 0 }
      start += size
      return item
    })
  }, [rows])
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: index => estimateRowSize(rows[index]!),
    getItemKey: index => rows[index]?.key ?? `row-${index}`,
    initialMeasurementsCache,
    overscan,
    ...(initialRect ? { initialRect } : {}),
  })

  return (
    <div
      ref={parentRef}
      className={`h-full overflow-y-auto ${className ?? ''}`}
      data-testid="projected-rows-virtual"
    >
      <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
        {virtualizer.getVirtualItems().map(virtualItem => {
          const row = rows[virtualItem.index]
          if (!row) return null
          return (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={virtualItem.index}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualItem.start}px)`,
              }}
            >
              <div className="px-4 py-1.5">
                <ProjectedRowView row={row} />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
})
