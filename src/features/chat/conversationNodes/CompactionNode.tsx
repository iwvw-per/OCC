/**
 * 压缩相关的时间线节点渲染。
 *
 * 从 `ChatArea` 抽出的原因:这里是近期反复出问题的地方(分隔条位置、失败提示、
 * 「正在压缩...」重复),单独成文件后可以独立加回归测试,也不必每次改它都翻
 * `ChatArea` 那 1600 行。
 *
 * - `CompactionDivider`:没有完整压缩记录时的兜底单条「历史已压缩」分隔条。
 * - `CompactionNode`:有压缩记录时按状态渲染(running/completed/failed)。
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Spinner } from '../../../components/ui'
import type { CompactionRow } from '../../../types/api/message'

/** 兜底单条「历史已压缩」分隔条(会话没有逐条压缩记录时使用)。 */
export const CompactionDivider = memo(function CompactionDivider() {
  const { t } = useTranslation('message')
  return <CompletedCompactionLine label={t('system.contextCompacted')} />
})

function CompletedCompactionLine({ label, count }: { label: string; count?: number }) {
  return (
    <div className="flex items-center justify-center py-1.5 text-ui-sm text-text-400" data-compaction-divider>
      <span className="inline-flex items-center gap-1.5 rounded-xl border border-border-200/50 bg-bg-200/40 px-2.5 py-1 leading-none">
        <span>{label}</span>
        {count !== undefined && count > 1 ? (
          <span className="text-text-500 tabular-nums" data-compaction-count>
            ×{count}
          </span>
        ) : null}
      </span>
    </div>
  )
}

/**
 * 压缩时间线行(对齐 opencode GUI):
 * - running:转圈 + 「正在压缩...」,下方跟压缩摘要的流式尾部;
 * - completed:与兜底分隔条同款的「历史已压缩」;
 * - failed:红色错误卡片,常驻(不是一闪而过的 toast)。
 */
export const CompactionNode = memo(function CompactionNode({
  status,
  error,
  delta,
  count,
}: {
  status: CompactionRow['status']
  error?: string
  delta?: string
  count?: number
}) {
  const { t } = useTranslation('message')
  if (status === 'completed') {
    return (
      <div className="w-full" data-compaction-row="completed">
        <CompletedCompactionLine label={t('system.contextCompacted')} count={count} />
      </div>
    )
  }
  return (
    <div className="w-full" data-compaction-row={status}>
      <div className="flex items-center gap-3 py-2 text-ui-sm text-text-400" data-compaction-divider>
        <span className="flex-1 h-px bg-border-200/70" />
        <span className="shrink-0 leading-none flex items-center gap-1.5">
          {status === 'running' ? <Spinner size="xs" /> : null}
          {status === 'failed' ? t('system.compactionFailed') : t('system.compacting')}
        </span>
        <span className="flex-1 h-px bg-border-200/70" />
      </div>
      {status === 'running' && delta ? (
        <div
          className="mx-auto mb-2 max-h-16 overflow-hidden whitespace-pre-wrap break-words rounded-lg bg-bg-200/60 px-3 py-2 text-ui-sm text-text-300"
          data-compaction-delta
        >
          {delta}
        </div>
      ) : null}
      {status === 'failed' && error ? (
        <div
          className="mb-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-danger-100/25 bg-danger-bg/60 px-3 py-2 text-ui-sm text-text-200"
          data-compaction-error
        >
          {error}
        </div>
      ) : null}
    </div>
  )
})
