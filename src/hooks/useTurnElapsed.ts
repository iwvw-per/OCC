import { serverStore } from '../store/serverStore'
import { useNow } from './useNow'

/**
 * 运行中轮次的实时耗时（ms）；非运行中或缺起点时返回 null。
 *
 * `startedAt` 来自服务端（用户消息 `time.created`），必须与同基准的「服务端校准钟」
 * 求差。若直接用本机 `Date.now()`，两端系统时钟不一致（服务端偏快）时
 * `now - startedAt` 会长期为负、被 clamp 成 0，界面就永远停在「处理中 0ms」。
 * 工具耗时早已改用校准钟（见 ToolPartView），轮次计时此前漏了这一步。
 * 校准钟不可用时退回本机钟，保持与旧行为一致。
 */
export function computeTurnElapsedMs(
  startedAt: number | undefined,
  isActive: boolean,
  localNow: number,
  calibratedNow: number | undefined,
): number | null {
  if (!isActive || startedAt == null) return null
  return Math.max(0, (calibratedNow ?? localNow) - startedAt)
}

export function useTurnElapsedMs(
  startedAt: number | undefined,
  isActive: boolean,
  serverId?: string | null,
): number | null {
  const now = useNow(1000, isActive && startedAt != null)
  const calibratedNow = serverId ? serverStore.getCalibratedNow(serverId) : serverStore.getActiveCalibratedNow()
  return computeTurnElapsedMs(startedAt, isActive, now, calibratedNow)
}
