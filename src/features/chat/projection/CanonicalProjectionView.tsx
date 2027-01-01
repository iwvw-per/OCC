// Canonical 投影预览视图：把当前会话的 Canonical 快照投影为行级 RowModel 并渲染。
// 供 feature flag / 对比回滚与浏览器联调使用；不替换旧 ChatArea 主路径。

import { memo } from 'react'
import type { StepDetail } from '../../message/stepDetail'
import { DEFAULT_STEP_DETAIL } from '../../message/stepDetail'
import { ProjectedRowsView } from './RowViews'
import { ProjectedRowsVirtualList } from './ProjectedRowsVirtualList'
import { useCanonicalRows } from './useCanonicalRows'

export const CanonicalProjectionView = memo(function CanonicalProjectionView({
  sessionKey,
  stepDetail = DEFAULT_STEP_DETAIL,
  className,
  virtualized = false,
}: {
  sessionKey: string | null
  stepDetail?: StepDetail
  className?: string
  /** 启用行级虚拟化（chat 预览路径使用；测试默认 false 便于断言全部行） */
  virtualized?: boolean
}) {
  const rows = useCanonicalRows(sessionKey, { stepDetail })
  return (
    <div className={className} data-testid="canonical-projection-view">
      {virtualized ? (
        <ProjectedRowsVirtualList rows={rows} className="h-full" />
      ) : (
        <ProjectedRowsView rows={rows} />
      )}
    </div>
  )
})
