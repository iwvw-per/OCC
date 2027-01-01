// ============================================
// LiveTurnView — 活动轮次无损实时视图（阶段 4）
// ============================================
// 消费 liveTurnStore 的 Canonical 实时状态，经 TurnAssembler/StepProjector 投影为 RowModel。
// 约束（§8.1）：活动轮不判最终回复、不生成 TurnSummary、当前步骤展开；settle 后由历史
// 投影原子替换。

import { memo, useMemo } from 'react'
import type { StepDetail } from '../../message/stepDetail'
import { DEFAULT_STEP_DETAIL } from '../../message/stepDetail'
import { ProjectedRowsView } from '../projection/RowViews'
import { projectSnapshotRows } from '../projection/stepProjector'
import { useLiveTurn } from './liveTurnStore'

export interface LiveTurnViewProps {
  sessionKey: string | null
  stepDetail?: StepDetail
  className?: string
}

export const LiveTurnView = memo(function LiveTurnView({
  sessionKey,
  stepDetail = DEFAULT_STEP_DETAIL,
  className,
}: LiveTurnViewProps) {
  const state = useLiveTurn(sessionKey)
  const rows = useMemo(() => {
    if (!state) return []
    return projectSnapshotRows(state.snapshot, {
      stepDetail,
      // 活动轮：不判最终回复权重，文本按过程/当前输出渲染
      excludeFinalText: true,
      isLatestTurn: true,
    })
  }, [state, stepDetail])

  return (
    <div className={className} data-testid="live-turn-view" data-needs-resync={state?.needsResync ? 'true' : undefined}>
      {state?.connection === 'disconnected' && (
        <div className="mb-2 rounded-md border border-edge-muted bg-surface px-2 py-1 text-ui-caption text-text-400">
          连接中断，重连中…
        </div>
      )}
      <ProjectedRowsView rows={rows} />
    </div>
  )
})
