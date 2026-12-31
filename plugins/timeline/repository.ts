import { readConfig } from './storage.ts'
import type { StorageLike } from './storage.ts'
import type { TimelineRepository } from './tools.ts'
import type { SessionTimeline } from './types.ts'

/**
 * 构造非 OpenCode 宿主使用的 repository。
 *
 * `notify` 缺省为空实现：mcode 侧没有插件事件通道，刷新由 OCC 在工具完成 /
 * 会话轮次结束后回拉，以及写接口直接返回最新 view。
 */
export function createTimelineRepository(
  storage: StorageLike,
  notify?: (sessionID: string, timeline: SessionTimeline) => Promise<void>,
): TimelineRepository {
  return {
    storage,
    notify: notify ?? (async () => {}),
    config: () => readConfig(storage),
  }
}
