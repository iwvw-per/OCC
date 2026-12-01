// ============================================
// MediaResultRenderer — 图片/视频生成结果预览
// ============================================
//
// generate_image / generate_video 把结果写到工作目录并在输出里给出路径。
// 这里按路径从服务端回读字节转成 data URL 展示,避免依赖 file:// 访问。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolPart } from '../../../../types/message'
import { getFileContent } from '../../../../api/file'
import { isAbsoluteDirectory } from '../../../../utils/directoryUtils'
import { useSessionNavigation } from '../../../../contexts/SessionNavigationContext'
import type { ExtractedToolData } from '../types'
import { extractMediaPath, isImagePath, isVideoPath, mediaMime } from './mediaResult'

export function MediaResultRenderer({ part, data }: { part: ToolPart; data: ExtractedToolData }) {
  const { t } = useTranslation(['components'])
  const path = extractMediaPath(part)
  // 工具 part 不带 server/directory,用当前会话导航上下文回读字节
  const { currentDirectory } = useSessionNavigation()
  const directory = isAbsoluteDirectory(currentDirectory) ? currentDirectory : undefined

  // 用「路径 + 目录」作为加载键:键变化才重新拉取,避免在 effect 里同步 setState
  const loadKey = path ? `${directory ?? ''}::${path}` : null
  const [loaded, setLoaded] = useState<{ key: string; url?: string; error?: string } | null>(null)

  useEffect(() => {
    if (!path || !loadKey) return
    let cancelled = false
    void (async () => {
      try {
        const file = await getFileContent(path, directory)
        if (cancelled) return
        const content = (file as { content?: string }).content
        if (!content) {
          setLoaded({ key: loadKey, error: t('media.noContent', { defaultValue: '无法读取文件内容' }) })
          return
        }
        setLoaded({ key: loadKey, url: `data:${mediaMime(path)};base64,${content}` })
      } catch (e) {
        if (!cancelled) setLoaded({ key: loadKey, error: e instanceof Error ? e.message : String(e) })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loadKey, path, directory, t])

  if (!path) return <p className="text-ui-xs text-text-500">{data.output ?? ''}</p>

  const ready = loaded?.key === loadKey ? loaded : null
  const isImage = isImagePath(path)
  const isVideo = isVideoPath(path)

  return (
    <div className="flex flex-col gap-2">
      {ready?.url && isImage ? (
        <img src={ready.url} alt={path} className="max-h-80 max-w-full rounded border border-border-200 object-contain" />
      ) : ready?.url && isVideo ? (
        <video src={ready.url} controls className="max-h-80 max-w-full rounded border border-border-200" />
      ) : isImage || isVideo ? (
        <p className="text-ui-xs text-text-500">{t('media.loading', { defaultValue: '加载中…' })}</p>
      ) : null}
      {ready?.error ? <p className="text-ui-xs text-danger-100">{ready.error}</p> : null}
      <p className="truncate text-ui-xs text-text-500">{path}</p>
    </div>
  )
}