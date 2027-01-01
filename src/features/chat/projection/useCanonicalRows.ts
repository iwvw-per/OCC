// ============================================
// Canonical 投影 React 接线（阶段 2）
// ============================================
// 从 messageStore 读取按需派生的 Canonical 快照，经 TurnAssembler/StepProjector
// 投影为 RowModel[]；供新的行级视图使用，旧 UI 路径不受影响。

import { useMemo, useRef, useSyncExternalStore } from 'react'
import type { ConversationSnapshot } from '../../../api/conversation/canonical'
import { messageStore } from '../../../store/messageStore'
import type { StepDetail } from '../../message/stepDetail'
import { DEFAULT_STEP_DETAIL } from '../../message/stepDetail'
import { projectSnapshotRows } from './stepProjector'
import type { RowModel } from './rowModel'
import { reuseRowModels } from './rowReuse'

export function useCanonicalSnapshot(
  sessionKey: string | null,
  enabled = true,
): ConversationSnapshot | null {
  return useSyncExternalStore(
    listener => messageStore.subscribe(listener),
    () => (enabled && sessionKey ? messageStore.getCanonicalSnapshot(sessionKey) : null),
    () => null,
  )
}

export interface UseCanonicalRowsOptions {
  stepDetail?: StepDetail
  excludeFinalText?: boolean
  isLatestTurn?: boolean
  enabled?: boolean
}

export function useCanonicalRows(sessionKey: string | null, options: UseCanonicalRowsOptions = {}): RowModel[] {
  const { stepDetail = DEFAULT_STEP_DETAIL, excludeFinalText, isLatestTurn, enabled = true } = options
  const snapshot = useCanonicalSnapshot(sessionKey)
  const previousRowsRef = useRef<RowModel[] | undefined>(undefined)
  return useMemo(() => {
    if (!enabled || !snapshot) return []
    const next = projectSnapshotRows(snapshot, {
      stepDetail,
      ...(excludeFinalText != null ? { excludeFinalText } : {}),
      ...(isLatestTurn != null ? { isLatestTurn } : {}),
    })
    // eslint-disable-next-line react-hooks/refs -- 上一帧行列表用于按 key 复用未变化行对象
    const reused = reuseRowModels(previousRowsRef.current, next)
    // eslint-disable-next-line react-hooks/refs -- 缓存本帧结果供下一帧复用
    previousRowsRef.current = reused
    return reused
  }, [enabled, snapshot, stepDetail, excludeFinalText, isLatestTurn])
}
