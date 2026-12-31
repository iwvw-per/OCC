// ============================================
// mcode 会话流事件总线（nativePrompt → events.ts 广播）
// ============================================
//
// mcode 的流式回复不在全局 `/events` 流里，而是跟随 POST `/session/:id/message`
// 的 SSE 响应返回（`data: { cursor, data_json }`）。native.ts 在后台读完这条响应
// 后把帧交给本总线，由 events.ts 注册的监听器转换成 GlobalEvent 并广播给订阅者。

import type { McodeSessionStreamFrame } from './events'

export type McodeSessionStreamListener = (
  serverId: string,
  sessionID: string,
  frames: McodeSessionStreamFrame[],
  directory?: string,
) => void

const listeners = new Set<McodeSessionStreamListener>()

export function onMcodeSessionStream(listener: McodeSessionStreamListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitMcodeSessionStream(
  serverId: string,
  sessionID: string,
  frames: McodeSessionStreamFrame[],
  directory?: string,
): void {
  if (frames.length === 0) return
  for (const listener of listeners) {
    try {
      listener(serverId, sessionID, frames, directory)
    } catch {
      // 观察者异常不能打断流
    }
  }
}
