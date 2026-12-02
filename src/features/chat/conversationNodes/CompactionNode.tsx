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
import { Spinner } from '../../../components/ui/Spinner'
import type { CompactionRow } from '../../../types/api/message'

/** 兜底单条「历史已压缩」分隔条(会话没有逐条压缩记录时使用)。 */
export const CompactionDivider = memo(function CompactionDivider() {
  const { t } = useTranslation('message')
  return (
    <div className="flex items-center gap-3 py-2 text-ui-sm text-text-400" data-compaction-divider>
      <span className="flex-1 h-px bg-border-200/70" />
      <span className="shrink-0 leading-none">{t('system.contextCompacted')}</span>
      <span className="flex-1 h-px bg-border-200/70" />
    </div>
  )
})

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
}: {
  status: CompactionRow['status']
  error?: string
  delta?: string
}) {
  const { t } = useTranslation('message')
  return (
    <div className="w-full" data-compaction-row={status}>
      <div className="flex items-center gap-3 py-2 text-ui-sm text-text-400" data-compaction-divider>
        <span className="flex-1 h-px bg-border-200/70" />
        <span className="shrink-0 leading-none flex items-center gap-1.5">
          {status === 'running' ? <Spinner size="xs" /> : null}
          {status === 'failed'
            ? t('system.compactionFailed')
            : status === 'running'
              ? t('system.compacting')
              : t('system.contextCompacted')}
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
          className="mb-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-ui-sm text-text-200"
          data-compaction-error
        >
          {error}
        </div>
      ) : null}
    </div>
  )
})
