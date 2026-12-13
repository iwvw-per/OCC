// ============================================
// memoryTrim — 页面进入后台后的冷缓存温和回收
// ============================================
//
// 当窗口/标签页切入后台并持续超过延迟阈值时，主动收缩可按需重建的
// 渲染缓存（语法高亮 LRU、Mermaid SVG、远程附件图片 Data URL），
// 配合 Windows 侧 WebView2 SetMemoryUsageTargetLevel(LOW) 让 V8 堆更快回落。

import { highlightHtmlCache, highlightTokensCache } from './codeCache'
import { clearMermaidRenderCache } from '../components/mermaidRenderCache'
import { clearRemoteAttachmentImageCache } from '../hooks/useRemoteAttachmentImage'

/** 后台停留多久后触发冷缓存回收：避开短暂切屏/Alt-Tab。 */
export const BACKGROUND_TRIM_DELAY_MS = 30_000
/** 后台回收后保留的热门语法高亮条目数（切回前台时当前屏仍可秒命中）。 */
export const BACKGROUND_TRIM_HTML_KEEP = 40
export const BACKGROUND_TRIM_TOKENS_KEEP = 24

/** 立即收缩可按需重建的渲染冷缓存。 */
export function trimBackgroundCaches(): void {
  highlightHtmlCache.trimTo(BACKGROUND_TRIM_HTML_KEEP)
  highlightTokensCache.trimTo(BACKGROUND_TRIM_TOKENS_KEEP)
  clearMermaidRenderCache()
  clearRemoteAttachmentImageCache()
}

/**
 * 监听页面可见性变化：进入后台持续 BACKGROUND_TRIM_DELAY_MS 后执行冷缓存回收。
 * 返回清理函数，供 App 顶层 useEffect 使用。
 */
export function initBackgroundMemoryTrim(delayMs = BACKGROUND_TRIM_DELAY_MS): () => void {
  if (typeof document === 'undefined') return () => {}

  let timer: ReturnType<typeof setTimeout> | null = null

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const handleVisibilityChange = () => {
    cancel()
    if (!document.hidden) return
    timer = setTimeout(() => {
      timer = null
      if (document.hidden) {
        trimBackgroundCaches()
      }
    }, delayMs)
  }

  document.addEventListener('visibilitychange', handleVisibilityChange)
  return () => {
    cancel()
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
}
