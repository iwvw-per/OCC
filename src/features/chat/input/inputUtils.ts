import { extToMime } from '../../../utils/tauri'
import type { FileCapabilities } from '../../../api'

// ============================================
// 文本样式常量
// ============================================

export const TEXT_STYLE: React.CSSProperties = {
  fontFamily: 'var(--font-ui-sans)',
  fontSize: 'var(--text-ui-base)',
  fontWeight: 400,
  lineHeight: '1.43',
  letterSpacing: 'normal',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  overflowWrap: 'break-word',
}

// ============================================
// detectSlashTrigger - 检测斜杠命令触发
// 只在文本最开头触发
// ============================================

export function detectSlashTrigger(text: string, cursorPos: number): { query: string; startIndex: number } | null {
  // 斜杠命令只能在文本最开头
  if (!text.startsWith('/')) return null

  // 提取 / 之后到光标的文本作为 query
  const query = text.slice(1, cursorPos)

  // 如果 query 中包含空格或换行，说明命令已经输入完毕
  if (query.includes(' ') || query.includes('\n')) {
    return null
  }

  return { query, startIndex: 0 }
}

// ============================================
// File helpers
// ============================================

/** 检查文件 MIME 类型是否被当前模型能力支持 */
export function isFileSupported(mime: string, caps: FileCapabilities): boolean {
  if (mime.startsWith('image/')) return caps.image
  if (mime === 'application/pdf') return caps.pdf
  if (mime.startsWith('audio/')) return caps.audio
  if (mime.startsWith('video/')) return caps.video
  // 文本类附件：不依赖模型的多模态能力（服务端内联成文本），缺省可用。
  // 这条分支修的是「大段文本→作为附件」永远被拒的问题：该路径生成的是
  // text/plain 文件，此前落到最后的 return false。
  if (isTextLikeMime(mime)) return caps.text !== false
  return false
}

/**
 * 是否为「文本类」附件 MIME。
 *
 * 除 `text/*` 外，还包含浏览器/系统常见的、实际是文本的 application 类型
 * 与无 MIME 时的兜底（`application/octet-stream`，配合扩展名判断）。
 * 这类内容不需要模型支持图片/PDF，服务端直接内联为文本。
 */
export function isTextLikeMime(mime: string): boolean {
  if (mime.startsWith('text/')) return true
  if (mime === 'application/json') return true
  if (mime === 'application/xml' || mime === 'application/x-yaml') return true
  if (mime === 'application/javascript') return true
  if (mime === 'application/octet-stream') return true
  return false
}

export function ensureFileMime(file: File): File {
  if (file.type) return file

  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  const mime = extToMime(ext)
  if (!mime || mime === 'application/octet-stream') return file

  return new File([file], file.name, {
    type: mime,
    lastModified: file.lastModified,
  })
}

export function getMimeFromPath(path: string): string {
  const fileName = path.split(/[/\\]/).pop() || path
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  return extToMime(ext)
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const chunkSize = 0x8000
  let binary = ''

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }

  return `data:${mime};base64,${btoa(binary)}`
}

/** 读取文件为 data URL */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = e => resolve(e.target?.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// ============================================
// 图片压缩
//
// 直接把原图读成 data URL 会让附件体积膨胀约 1.33 倍，大图还会在每次
// 输入框 state 更新时参与 diff。这里在入图前统一做一次缩放 + 转码：
// - 最长边限制到 MAX_IMAGE_EDGE
// - 统一输出 WebP（体积显著小于 PNG/JPEG）
// - 使用 createImageBitmap + OffscreenCanvas，解码/编码都在主线程之外
//
// 只处理静态位图；GIF（动图）、SVG（矢量）以及非图片一律原样返回。
// 任何一步失败都回退原图，不阻塞入图。
// ============================================

/**
 * 触发压缩的最小字节数：小图不值得付出重编码开销。
 *
 * 取 128KB：截图类图片（PNG）通常 300KB–2MB，而它们几乎都能压到 1/10 以下。
 * 实测一张 2000×1078、1018KB 的截图，WebP 质量 82 后只有 115KB（缩到 1600px
 * 为 79KB）——省 89%~92%。原阈值 512KB 太大，会把「刚好在阈值附近」的截图
 * 原样放行，随后 base64 再膨胀 33%，整条消息因此多传 1MB 以上。
 */
const IMAGE_COMPRESS_THRESHOLD_BYTES = 128 * 1024
/**
 * 压缩后最长边上限。
 *
 * 1600px 对截图/界面图已经远超实际显示需要（聊天气泡通常 < 800px 宽），
 * 而 2048 与 1600 的差别在体积上很明显（79KB vs 115KB）。
 */
const MAX_IMAGE_EDGE = 1600
/** WebP 编码质量 */
const IMAGE_WEBP_QUALITY = 0.82

/** 不适合重编码的图片类型（动图 / 矢量） */
function isCompressibleImageType(mime: string): boolean {
  return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp' || mime === 'image/bmp'
}

async function canvasToBlob(canvas: OffscreenCanvas, type: string, quality: number): Promise<Blob | null> {
  return canvas.convertToBlob({ type, quality })
}

/**
 * 压缩图片文件。返回 data URL 与最终 MIME。
 * 条件不满足或处理失败时返回原始 data URL。
 */
export async function compressImageFile(file: File): Promise<{ dataUrl: string; mime: string }> {
  const original = { dataUrl: await readFileAsDataUrl(file), mime: file.type }

  if (!isCompressibleImageType(file.type)) return original
  if (typeof createImageBitmap !== 'function') return original
  if (file.size < IMAGE_COMPRESS_THRESHOLD_BYTES) return original

  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file)

    const longestEdge = Math.max(bitmap.width, bitmap.height)
    const scale = longestEdge > MAX_IMAGE_EDGE ? MAX_IMAGE_EDGE / longestEdge : 1
    const targetWidth = Math.max(1, Math.round(bitmap.width * scale))
    const targetHeight = Math.max(1, Math.round(bitmap.height * scale))

    // ⚠️ 不要因为「无需缩放」就跳过重编码。
    //
    // 原实现有一条 `scale === 1 && file.size < threshold*2 → return original` 的
    // 捷径，本意是「图和阈值差不多大，重编码可能反而变大」。但 PNG 截图恰恰是
    // 最容易吃亏的一类：实测一张 2000×1078、1018KB 的 PNG 未超 2048 上限所以
    // scale=1，文件又刚好小于 1024KB，于是被原样放行 —— 而它转 WebP 后只有
    // 115KB（省 89%）。只差 6KB 就白白多传 1MB。
    //
    // 现在改为：只要通过上面的阈值筛（≥128KB），就一律尝试重编码；
    // 最终由下面的 `blob.size >= file.size` 兜底 —— 真的变大就保留原图。

    const canvas = new OffscreenCanvas(targetWidth, targetHeight)
    const ctx = canvas.getContext('2d')
    if (!ctx) return original
    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight)

    const blob = await canvasToBlob(canvas, 'image/webp', IMAGE_WEBP_QUALITY)
    if (!blob) return original
    // 压缩结果没有变小就保留原图
    if (blob.size >= file.size) return original

    const compressedUrl = bytesToDataUrl(new Uint8Array(await blob.arrayBuffer()), 'image/webp')
    return { dataUrl: compressedUrl, mime: 'image/webp' }
  } catch {
    return original
  } finally {
    bitmap?.close()
  }
}

export interface AttachmentTextRangeLike {
  textRange?: { start: number; end: number; value: string }
}

/**
 * 同步修正附件的 `textRange` 坐标并移除已被破坏/删除的 @mention 附件。
 *
 * 当用户在已有 `@mention` 之前插入/删除字符或移除前一个附件时，直接用旧的
 * `[start, end]` 切片会误判后续仍然完整的 `@mention` 已失效。此处优先匹配原位置，
 * 否则在 `newText` 中查找距离原 `start` 最近的未占用同名片段并平移其坐标。
 */
export function reconcileAttachmentTextRanges<T extends AttachmentTextRangeLike>(prev: T[], newText: string): T[] {
  if (prev.length === 0) return prev
  let changed = false
  const claimed: Array<[number, number]> = []
  const isOverlapping = (s: number, e: number) => claimed.some(([cs, ce]) => s < ce && e > cs)

  /**
   * 匹配顺序：长 value 优先。
   *
   * 附件里的 mention 文本可能互相「包含」——例如 `@foo` 与 `@foo.ts`，
   * 短的那个在 `newText` 里会命中长 mention 的内部子串，先处理它就会把
   * 这段区间占掉，导致真正属于它的长 mention 找不到位置而被丢弃
   * （表现为：用户什么都没删，长文件名的附件却消失了）。
   *
   * 按 value 长度降序分配区间，长 mention 先落位，短的只能落在剩余空隙里，
   * 归属更贴近原意。同长度时保持原顺序，避免无谓的重排。
   */
  const indexed = prev.map((item, index) => ({ item, index }))
  const ordered = indexed
    .slice()
    .sort((a, b) => (b.item.textRange?.value.length ?? 0) - (a.item.textRange?.value.length ?? 0) || a.index - b.index)

  const resolved = new Map<number, T>()
  for (const { item, index } of ordered) {
    const range = item.textRange
    if (!range) {
      resolved.set(index, item)
      continue
    }
    const { start, end, value } = range
    if (!value) {
      changed = true
      continue
    }
    if (start >= 0 && end <= newText.length && newText.slice(start, end) === value && !isOverlapping(start, end)) {
      claimed.push([start, end])
      resolved.set(index, item)
      continue
    }

    // 原坐标不再匹配：搜索所有未占用的 value 出现位置，取离原 start 最近的一个
    let bestStart = -1
    let bestDist = Infinity
    let searchFrom = 0
    while (searchFrom <= newText.length - value.length) {
      const idx = newText.indexOf(value, searchFrom)
      if (idx === -1) break
      const candidateEnd = idx + value.length
      if (!isOverlapping(idx, candidateEnd)) {
        const dist = Math.abs(idx - start)
        if (dist < bestDist) {
          bestDist = dist
          bestStart = idx
        }
      }
      searchFrom = idx + 1
    }

    if (bestStart !== -1) {
      const bestEnd = bestStart + value.length
      claimed.push([bestStart, bestEnd])
      changed = true
      resolved.set(index, { ...item, textRange: { start: bestStart, end: bestEnd, value } })
    } else {
      changed = true
    }
  }

  if (!changed) return prev

  // 按原始顺序还原，保证输出的附件顺序与调用方传入时一致
  const next: T[] = []
  for (let index = 0; index < prev.length; index++) {
    const item = resolved.get(index)
    if (item) next.push(item)
  }
  return next
}
