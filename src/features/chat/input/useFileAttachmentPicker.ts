// ============================================
// useFileAttachmentPicker — 输入框附件选择
//
// 从 InputToolbar 抽出：附件入口改为加号菜单里的「上传附件」，
// 文件选择器与 Tauri 原生选择逻辑统一由 InputBox 持有。
// ============================================

import { useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { logger } from '../../../utils/logger'
import { isTauri, isTauriMobile, extToMime } from '../../../utils/tauri'
import type { FileCapabilities } from '../../../api'

interface UseFileAttachmentPickerOptions {
  fileCapabilities: FileCapabilities
  supportsAnyFile: boolean
  disabled?: boolean
  onFilesSelected: (files: File[]) => void
}

export function useFileAttachmentPicker({
  fileCapabilities: caps,
  supportsAnyFile,
  disabled = false,
  onFilesSelected,
}: UseFileAttachmentPickerOptions) {
  const { t } = useTranslation(['chat', 'common'])
  const useBrowserFileInput = !isTauri() || isTauriMobile()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const { acceptString, tauriFilters } = useMemo(() => {
    const accept: string[] = []
    const extensions: string[] = []
    const filterNames: string[] = []

    if (caps.image) {
      accept.push('image/*')
      extensions.push('png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg')
      filterNames.push(t('inputToolbar.filterImages'))
    }
    if (caps.pdf) {
      accept.push('application/pdf')
      extensions.push('pdf')
      filterNames.push(t('inputToolbar.filterPdf'))
    }
    if (caps.audio) {
      accept.push('audio/*')
      extensions.push('mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a')
      filterNames.push(t('inputToolbar.filterAudio'))
    }
    if (caps.video) {
      accept.push('video/*')
      extensions.push('mp4', 'webm', 'mov', 'avi', 'mkv')
      filterNames.push(t('inputToolbar.filterVideo'))
    }
    if (caps.text !== false) {
      accept.push('text/*', 'application/json', 'application/xml', 'application/x-yaml')
      extensions.push(
        'txt',
        'md',
        'markdown',
        'csv',
        'json',
        'log',
        'yaml',
        'yml',
        'xml',
        'html',
        'css',
        'js',
        'ts',
        'py',
        'java',
        'go',
        'rs',
        'sh',
        'sql',
        'ini',
        'toml',
      )
      filterNames.push(t('inputToolbar.filterText'))
    }

    return {
      acceptString: accept.join(','),
      tauriFilters: extensions.length > 0 ? [{ name: filterNames.join(' / '), extensions }] : [],
    }
  }, [caps.image, caps.pdf, caps.audio, caps.video, caps.text, t])

  const pickFiles = useCallback(async () => {
    if (disabled || !supportsAnyFile) return

    if (useBrowserFileInput) {
      fileInputRef.current?.click()
      return
    }

    try {
      const [{ open }, { readFile }] = await Promise.all([
        import('@tauri-apps/plugin-dialog'),
        import('@tauri-apps/plugin-fs'),
      ])

      const selected = await open({
        multiple: true,
        filters: tauriFilters,
        fileAccessMode: 'copy',
      })

      if (!selected) return

      const paths = Array.isArray(selected) ? selected : [selected]
      if (paths.length === 0) return

      const files: File[] = []
      for (const path of paths) {
        const fileName = path.split(/[\\/]/).pop() || 'file'
        const ext = fileName.split('.').pop()?.toLowerCase() || ''
        const mime = extToMime(ext)

        const data = await readFile(path)
        const file = new File([data], fileName, { type: mime })
        files.push(file)
      }

      if (files.length > 0) {
        onFilesSelected(files)
      }
    } catch (err) {
      logger.warn('[InputBox] File picker error:', err)
    }
  }, [disabled, onFilesSelected, supportsAnyFile, tauriFilters, useBrowserFileInput])

  return { fileInputRef, pickFiles, acceptString, useBrowserFileInput }
}
