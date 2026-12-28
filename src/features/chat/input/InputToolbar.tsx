import { useRef, useCallback, useMemo } from 'react'
import { logger } from '../../../utils/logger'
import { useTranslation } from 'react-i18next'
import { PaperclipIcon } from '../../../components/Icons'
import { IconButton, AnimatedPresence } from '../../../components/ui'
import { ModelSelector, type ModelSelectorHandle } from '../ModelSelector'
import { ContextUsageRing } from '../ContextUsageRing'
import { useChatViewport } from '../chatViewport'
import { isTauri, isTauriMobile, extToMime } from '../../../utils/tauri'
import type { ModelInfo, FileCapabilities } from '../../../api'

interface InputToolbarProps {
  variants?: string[]
  selectedVariant?: string
  onVariantChange?: (variant: string | undefined) => void

  fileCapabilities?: FileCapabilities
  onFilesSelected: (files: File[]) => void

  /** 发送中：禁用选择器与附件，避免中途改模型/添附件 */
  isSending?: boolean

  // Model selection（移动端显示在工具栏）
  models?: ModelInfo[]
  selectedModelKey?: string | null
  onModelChange?: (modelKey: string, model: ModelInfo) => void
  modelsLoading?: boolean
  modelsError?: string | null
  allModelsHidden?: boolean
  onShowAllModels?: () => void
  // 输入框容器 ref，用于约束菜单边界
  inputContainerRef?: React.RefObject<HTMLDivElement | null>
  modelSelectorRef?: React.RefObject<ModelSelectorHandle | null>
  /** 模型菜单开合:菜单打开时抑制输入框滚动收起 */
  onModelMenuOpenChange?: (open: boolean) => void
  /** 菜单打开且无可用模型时补拉一次 */
  onRequestModels?: () => void | Promise<unknown>
  /** 是否显示上下文占用圆环（会话态显示，欢迎页隐藏） */
  showContextRing?: boolean
  /** 当前模型上下文窗口上限 */
  contextLimit?: number
  /** 当前 pane 绑定的服务器 id（压缩阈值按服务器读写配置） */
  serverId?: string
  /** 触发会话上下文压缩（/compact） */
  onCompact?: () => void
  /** 压缩按钮禁用态（流式生成/禁用输入时） */
  compactDisabled?: boolean
}

export function InputToolbar({
  variants = [],
  selectedVariant,
  onVariantChange,
  fileCapabilities,
  onFilesSelected,
  isSending = false,
  models = [],
  selectedModelKey = null,
  onModelChange,
  modelsLoading = false,
  modelsError = null,
  allModelsHidden = false,
  onShowAllModels,
  inputContainerRef,
  modelSelectorRef,
  onModelMenuOpenChange,
  onRequestModels,
  showContextRing = false,
  contextLimit = 0,
  serverId,
  onCompact,
  compactDisabled = false,
}: InputToolbarProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { presentation } = useChatViewport()
  const isCompact = presentation.isCompact
  const useBrowserFileInput = !isTauri() || isTauriMobile()

  // 根据模型能力计算支持的文件类型
  //
  // text 缺省为 true：文本类附件不依赖模型的多模态能力（服务端内联成文本），
  // 且「大段文本→作为附件」依赖它。旧调用方不传时行为与现在一致。
  const caps = fileCapabilities ?? { image: false, pdf: false, audio: false, video: false, text: true }
  const supportsAnyFile = caps.image || caps.pdf || caps.audio || caps.video || caps.text === true
  const controlsDisabled = isSending

  // 动态构建 HTML accept 和 Tauri filter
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
      // 文本类：浏览器 accept 用 text/* + 常见 application 文本类型；
      // Tauri 原生选择框只能按扩展名，这里列常用的一组。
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
  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileClick = useCallback(async () => {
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
      logger.warn('[InputToolbar] File picker error:', err)
    }
  }, [onFilesSelected, tauriFilters, useBrowserFileInput])

  return (
    // 右侧留出 ChatFab 的位置（FAB 绝对定位在输入框右下角）。用 .input-toolbar
    // 计算留白：right + FAB 尺寸 + 8px 间隙，触屏下 FAB 放大也自动跟随。
    <div className="input-toolbar flex items-center justify-between pl-2 pb-2 relative">
      {/* Left side: model + thinking level (merged into one menu) */}
      <div className={`flex items-center min-w-0 ${isCompact ? 'gap-1' : 'gap-2'}`}>
        {/* Model Selector — 工具栏第一个入口（桌面 + 移动端）
            宽度内容自适应:按模型名长度撑开,过长由控件内部截断,
            不再占满整行,右侧操作区保持独立 */}
        {onModelChange && (
          <div className="min-w-0">
            <ModelSelector
              ref={modelSelectorRef}
              models={models}
              selectedModelKey={selectedModelKey}
              onSelect={onModelChange}
              isLoading={modelsLoading}
              position="top"
              trigger="toolbar"
              constrainToRef={inputContainerRef}
              variants={variants}
              selectedVariant={selectedVariant}
              onVariantChange={onVariantChange}
              onMenuOpenChange={onModelMenuOpenChange}
              onRequestModels={onRequestModels}
              error={modelsError}
              allModelsHidden={allModelsHidden}
              onShowAllModels={onShowAllModels}
                    />
          </div>
        )}
      </div>

      {/* Action Buttons — 发送 / 停止已移出，由右下角的 ChatFab 承担（同一图标形变）。
          这里放置上下文圆环与附件按钮，同为 28px 控件，圆角取 rounded-composer-control(13px)，
          与展开态输入框(22px)按「22 − 9px 间距」同心。 */}
      <div className="flex items-center gap-1 shrink-0">
        {showContextRing && (
          <ContextUsageRing
            contextLimit={contextLimit}
            serverId={serverId}
            onCompact={onCompact}
            compactDisabled={compactDisabled}
          />
        )}
        <AnimatedPresence show={supportsAnyFile}>
          <>
            {/* 浏览器模式下的隐藏文件输入 */}
            {useBrowserFileInput && (
              <input
                ref={fileInputRef}
                type="file"
                accept={acceptString}
                multiple
                className="hidden"
                onChange={e => {
                  onFilesSelected(Array.from(e.target.files ?? []))
                  e.currentTarget.value = ''
                }}
              />
            )}
            <IconButton
              aria-label={t('inputToolbar.attachFile')}
              disabled={controlsDisabled}
              onClick={handleFileClick}
              className="h-7 w-7 rounded-composer-control text-text-400 hover:text-text-100"
            >
              <PaperclipIcon size={15} />
            </IconButton>
          </>
        </AnimatedPresence>
      </div>
    </div>
  )
}
