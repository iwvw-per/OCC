// ============================================
// mediaResult — 从工具调用中解析生成的媒体文件路径
// ============================================

import type { ToolPart } from '../../../../types/message'

const MEDIA_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|mkv)$/i

/** 从工具输入/输出里找出媒体文件路径 */
export function extractMediaPath(part: ToolPart): string | undefined {
  const input = part.state.input as Record<string, unknown> | undefined
  const direct = typeof input?.path === 'string' ? input.path : undefined
  if (direct) return direct
  const output = typeof part.state.output === 'string' ? part.state.output : ''
  const match = output.match(
    /([A-Za-z]:[\\/][^\s"'`]+?\.(?:png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|mkv)|\/[^\s"'`]+?\.(?:png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|mkv))/i,
  )
  return match?.[1]
}

export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(path)
}

export function isVideoPath(path: string): boolean {
  return /\.(mp4|webm|mov|mkv)$/i.test(path)
}

/** 路径是否是媒体文件(图片/视频) */
export function isMediaPath(path: string): boolean {
  return MEDIA_EXT.test(path)
}

export function mediaMime(path: string): string {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.avif':
      return 'image/avif'
    case '.bmp':
      return 'image/bmp'
    case '.mp4':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.mov':
      return 'video/quicktime'
    case '.mkv':
      return 'video/x-matroska'
    default:
      return 'application/octet-stream'
  }
}