// ============================================
// surfaceStore — 覆盖主对话区的「承载页」当前功能
// ============================================
//
// 承载页(SurfacePage)是一层盖在聊天主区之上的大页面,用来把多个
// 「大块头」功能(自动化任务、后台任务…)收在一处,而不是各自弹一个小窗。
//
// 这里只保存「当前打开的是哪个功能」这一个状态:
//   - 单值而非集合:同一时刻只显示一个功能,切换即替换;
//   - 外部 store + useSyncExternalStore:App、侧栏、命令面板与承载页
//     本身不在同一子树,用它打通,避免层层透传。
//
// 数据真相仍归各功能自己的 store(automationStore / backgroundJobStore),
// 本 store 不缓存任何业务数据。

import { useSyncExternalStore } from 'react'

export type SurfaceId = 'automations' | 'backgroundJobs' | 'usage'

const listeners = new Set<() => void>()
let active: SurfaceId | null = null

function emit() {
  listeners.forEach(listener => listener())
}

/** 打开承载页并切到指定功能。已打开同一功能时不重复通知。 */
export function openSurface(id: SurfaceId): void {
  if (active === id) return
  active = id
  emit()
}

/** 关闭承载页(没有打开时不通知)。 */
export function closeSurface(): void {
  if (active === null) return
  active = null
  emit()
}

/** 同一功能再次触发 = 关闭,否则切到该功能。 */
export function toggleSurface(id: SurfaceId): void {
  if (active === id) closeSurface()
  else openSurface(id)
}

/** 测试用:清空到初始态。 */
export function resetSurface(): void {
  if (active === null) return
  active = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): SurfaceId | null {
  return active
}

/** 非 hook 读取:测试与命令式调用用。 */
export function getActiveSurface(): SurfaceId | null {
  return active
}

export function useActiveSurface(): SurfaceId | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
