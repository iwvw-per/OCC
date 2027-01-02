import { useState, useRef, useEffect, useCallback, useMemo, useSyncExternalStore, useLayoutEffect, memo } from 'react'
import { logger } from '../../utils/logger'
import { hapticTap } from '../../utils/haptics'
import { useTranslation } from 'react-i18next'
import { AttachmentPreview, type Attachment } from '../attachment'
import {
  MentionMenu,
  detectMentionTrigger,
  getFileName,
  normalizePath,
  toFileUrl,
  type MentionMenuHandle,
  type MentionItem,
} from '../mention'
import { SlashCommandMenu, type SlashCommandMenuHandle } from '../slash-command'
import { InputToolbar } from './input/InputToolbar'
import type { ModelSelectorHandle } from './ModelSelector'
import { InputFooter } from './input/InputFooter'
import { FloatingActions } from './input/InputActions'
import { ChatFab, type ChatFabMode } from './input/ChatFab'
import { ArrowUpIcon, CheckIcon, CloseIcon, MessageSquareIcon } from '../../components/Icons'
import { Spinner } from '../../components/ui'
import { useInputCapabilities } from '../../hooks/useInputCapabilities'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useDelayedRender } from '../../hooks/useDelayedRender'
import { useMobileCollapse } from './input/useMobileCollapse'
import { useAttachmentRail } from './input/useAttachmentRail'
import { useMentionTrigger } from './input/useMentionTrigger'
import { useSlashTrigger } from './input/useSlashTrigger'
import { useFileAttachmentPicker } from './input/useFileAttachmentPicker'
import { useInputHistory } from './input/useInputHistory'
import { LargeTextPasteDialog } from './input/LargeTextPasteDialog'
import {
  appendQuoteText,
  buildQuoteInsertion,
  pruneQuoteSources,
  quotePreview,
  removeQuoteText,
  type QuoteRole,
  type QuoteSourceItem,
} from './input/quoteDraft'
import {
  TEXT_STYLE,
  bytesToDataUrl,
  detectSlashTrigger,
  ensureFileMime,
  getMimeFromPath,
  isFileSupported,
  readFileAsDataUrl,
  reconcileAttachmentTextRanges,
  compressImageFile,
} from './input/inputUtils'
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_LABEL,
  formatRequestBytes,
  estimateUtf8Bytes,
  estimatePromptBody,
  REQUEST_BODY_MAX_BYTES,
} from '../../constants/requestLimits'
import { keybindingStore, matchesKeybinding } from '../../store/keybindingStore'
import { useEditTransaction } from '../../store/editTransactionStore'
import { inputDraftStore } from '../../store/inputDraftStore'
import { themeStore } from '../../store/themeStore'
import { notificationStore } from '../../store/notificationStore'
import { largeTextPasteStore, useLargeTextPasteSettings } from '../../store/largeTextPasteStore'
import { layoutStore, useLayoutSelector } from '../../store/layoutStore'
import { promptSuggestionStore, usePromptSuggestion } from '../../store/promptSuggestionStore'
import { useChatViewport } from './chatViewport'
import { setChatMorphing } from './chatMorph'
import { chatContentMaxWidthStyle, getContentPaddingClass } from './contentWidth'
import type { ApiAgent } from '../../api/client'
import type { ModelInfo, FileCapabilities } from '../../api'
import type { Command } from '../../api/command'
import {
  getDroppedPathsInfo,
  isTauriDropPointInsideElement,
  subscribeTauriDragDrop,
  type DroppedPathInfo,
  type TauriDragDropEvent,
} from '../../lib/tauriDragDrop'
import {
  getInternalDragSnapshot,
  isPointInsideElement as isInternalPointInsideElement,
  subscribeInternalDrag,
  subscribeInternalDrop,
} from '../../lib/internalDragCore'
import { uiErrorHandler } from '../../utils/errorHandling'

// ============================================
// Types
// ============================================

interface HistoryEntry {
  text: string
  attachments: Attachment[]
}

interface DraggedFileInfo {
  type: 'file' | 'folder'
  path: string
  absolute: string
  name: string
}

import {
  TEXTAREA_MIN_HEIGHT,
  TEXTAREA_VERTICAL_CHROME,
  INPUT_TOOLBAR_FALLBACK_HEIGHT,
  INPUT_FOOTER_FALLBACK_HEIGHT,
  COLLAPSED_BOX_HEIGHT,
  COLLAPSED_BOX_WIDTH,
  COLLAPSED_BOX_RADIUS,
  MORPH_FALLBACK_MS,
  getComposerPaneHeight,
  getComposerMaxHeight,
} from './input/inputMetrics'

// 大文本粘贴阈值：超过此字符数时按偏好询问/自动处理
const LARGE_PASTE_CHAR_THRESHOLD = 2000
const LARGE_PASTE_LINE_THRESHOLD = 25

function getMentionPathForDroppedPath(absolutePath: string, rootPath: string): string {
  const normalizedPath = normalizePath(absolutePath)
  const normalizedRoot = normalizePath(rootPath).replace(/\/+$/, '')
  if (!normalizedRoot) return normalizedPath

  const caseInsensitive = /^[a-zA-Z]:/.test(normalizedPath) || /^[a-zA-Z]:/.test(normalizedRoot)
  const comparablePath = caseInsensitive ? normalizedPath.toLowerCase() : normalizedPath
  const comparableRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot

  if (comparablePath === comparableRoot) {
    return getFileName(normalizedPath)
  }

  if (comparablePath.startsWith(`${comparableRoot}/`)) {
    return normalizedPath.slice(normalizedRoot.length + 1)
  }

  return normalizedPath
}

export interface CollapsedDialogInfo {
  label: string
  queueLength: number
  onExpand: () => void
}

export interface InputBoxProps {
  paneId: string
  onSend: (
    text: string,
    attachments: Attachment[],
    options?: { agent?: string; variant?: string; deliveryMode?: 'queue' | 'immediate'; clientIntent?: string },
  ) => Promise<boolean> | boolean
  hasQueuedMessages?: boolean
  onPromoteQueued?: () => void | Promise<unknown>
  onAbort?: () => void
  onCommand?: (command: string) => Promise<boolean> | boolean // 斜杠命令回调，接收完整命令字符串如 "/help"
  disabled?: boolean
  isStreaming?: boolean
  agents?: ApiAgent[]
  selectedAgent?: string
  variants?: string[]
  selectedVariant?: string
  onVariantChange?: (variant: string | undefined) => void
  fileCapabilities?: FileCapabilities
  // Model（移动端 InputToolbar 用）
  models?: ModelInfo[]
  selectedModelKey?: string | null
  onModelChange?: (modelKey: string, model: ModelInfo) => void
  modelsLoading?: boolean
  modelsError?: string | null
  allModelsHidden?: boolean
  onShowAllModels?: () => void
  modelSelectorRef?: React.RefObject<ModelSelectorHandle | null>
  /** 模型列表为空时，打开模型菜单会调用它补拉一次 */
  onRefreshModels?: () => void | Promise<unknown>
  rootPath?: string
  sessionId?: string | null
  /** 当前模型上下文窗口上限（用于输入框底栏上下文圆环） */
  contextLimit?: number
  /** 当前模型最大输出 token 数（mcode 压缩触发线按它预留） */
  modelOutputLimit?: number
  /** 计划模式开关（mcode） */
  showPlanMode?: boolean
  planMode?: boolean
  planModeArmed?: boolean
  onTogglePlanMode?: () => void
  /** 当前 pane 绑定的服务器 id（压缩阈值按服务器读写配置） */
  serverId?: string
  /** 新建对话时可选的主机 harness 列表 */
  harnessOptions?: Array<{ serverId: string; harness: string; label: string }>
  onHarnessChange?: (serverId: string) => void
  /** 权限管理器（输入框工具栏入口 + 顶部停靠卡片） */
  showPermissionManager?: boolean
  permissionManagerOpen?: boolean
  permissionMode?: string
  onTogglePermissionManager?: () => void
  // Undo/Redo
  revertedText?: string
  /** 撤销目标消息的稳定 id:用于判断「撤销目标是否换了」,避免同一次撤销被重复填充 */
  revertedMessageId?: string
  revertedAttachments?: Attachment[]
  canRedo?: boolean
  revertSteps?: number
  onRedo?: () => void
  onRedoAll?: () => void
  onClearRevert?: () => void
  onRetryUndo?: () => void
  onCancelUndo?: () => void
  // Animation
  registerInputBox?: (element: HTMLElement | null) => void
  isAtBottom?: boolean
  onScrollToBottom?: () => void
  onScrollToMessage?: (messageId: string) => void
  // Collapsed dialog capsules
  collapsedPermission?: CollapsedDialogInfo
  collapsedQuestion?: CollapsedDialogInfo
  /** 上下文过重提示（见 heavyContent.ts：解释「只发两个字也 413」） */
  heavyContent?: { label: string; onDismiss?: () => void }
  // 欢迎态（home 空态）隐藏底部 token/统计栏
  hideFooter?: boolean
  // 附加在输入框顶边的角标（如欢迎页项目选择按钮 / GoalBar / 排队条）。
  // 作为输入框容器的子节点渲染，跟随输入框几何与层级，避免被输入框盖住或错位。
  topAccessory?: React.ReactNode
  // 向上无缝拼接的停靠浮层（如 QuestionDialog / PermissionDialog），
  // 复用 SlashCommandMenu 的 bottom-full 定位，绝不挤占 composerMaxHeight。
  dockOverlay?: React.ReactNode
  dockOverlayOpen?: boolean
  /**
   * 回前台补拉的实时状态（仅在从后台返回并检测到数据过期时出现）。
   *
   * - `refreshing`：正在全量补拉，显示「正在更新...」；
   * - `updated`：补拉完成且带来了新内容，短暂显示「已更新到最新」。
   *
   * 渲染策略：输入框为空（placeholder 本就会显示）时替换 placeholder 文字；
   * 输入框非空时在第一行右侧以淡色文字显示。两者都不影响输入内容与光标。
   */
  resumeStatus?: 'idle' | 'refreshing' | 'updated'
  /**
   * 输入框内浮层(斜杠命令 / @ 提及)开合变化回调。
   *
   * 这两个菜单是半透明毛玻璃且从输入框顶边向上展开,在欢迎页会与居中的
   * 欢迎语叠在一起。欢迎层无法感知菜单状态,这里上报出去让它按需退场。
   *
   * ⚠️ 请传入稳定引用(如 setState 函数),实现里会在卸载时用它复位。
   */
  onInputPopupOpenChange?: (open: boolean) => void
}

// ============================================
// InputBox Component
// ============================================

function InputBoxComponent({
  paneId,
  onSend,
  onAbort,
  onCommand,
  disabled,
  isStreaming,
  agents = [],
  selectedAgent,
  variants = [],
  selectedVariant,
  onVariantChange,
  fileCapabilities: fileCapabilitiesProp,
  models = [],
  selectedModelKey = null,
  onModelChange,
  modelsLoading = false,
  modelsError = null,
  allModelsHidden = false,
  onShowAllModels,
  modelSelectorRef,
  onRefreshModels,
  rootPath = '',
  sessionId,
  contextLimit = 0,
  modelOutputLimit = 0,
  showPlanMode = false,
  planMode = false,
  planModeArmed = false,
  onTogglePlanMode,
  serverId,
  harnessOptions,
  onHarnessChange,
  showPermissionManager = false,
  permissionManagerOpen = false,
  permissionMode,
  onTogglePermissionManager,
  revertedText,
  revertedMessageId,
  revertedAttachments,
  canRedo = false,
  revertSteps = 0,
  onRedo,
  onRedoAll,
  onClearRevert,
  onRetryUndo,
  onCancelUndo,
  registerInputBox,
  isAtBottom = true,
  onScrollToBottom,
  onScrollToMessage,
  collapsedPermission,
  collapsedQuestion,
  heavyContent,
  hideFooter = false,
  topAccessory,
  dockOverlay,
  dockOverlayOpen = false,
  resumeStatus = 'idle',
  onInputPopupOpenChange,
  hasQueuedMessages = false,
  onPromoteQueued,
}: InputBoxProps) {
  const { t } = useTranslation('chat')
  // 撤回/编辑事务未结束（aborting/pending/syncing/failed）时，不因 revertedText 短暂
  // 变 undefined 清空输入框草稿（§8.8 规则 7：draft 与 revert 生命周期解耦）。
  const editTransaction = useEditTransaction(sessionId ?? null)
  const preserveDraftForTransaction = editTransaction != null && editTransaction.phase !== 'idle'
  const sendOnEnter = useLayoutSelector(s => s.sendOnEnter)
  const queueFollowupMessages = useLayoutSelector(s => s.queueFollowupMessages)
  const { preferTouchUi } = useInputCapabilities()
  const isMobile = useIsMobile()
  // 触摸端没有键盘导航；禁止加号菜单主动聚焦输入框，避免点击附件入口直接弹出软键盘。
  const touchUi = preferTouchUi || isMobile
  // 触屏设备没有 Shift 键，若沿用「Enter 发送」，用户将无法输入多行文本。
  // 因此触摸端强制走「Enter 换行、点发送按钮发送」——与微信/Telegram 等消息应用
  // 一致；可 hover 的设备（含触屏电脑）仍遵循 sendOnEnter 设置，桌面行为不变。
  const enterSends = sendOnEnter && !preferTouchUi
  // 合并文件能力：优先用 fileCapabilities，回退到 supportsImages。
  //
  // ⚠️ 能力「未知」不等于「不支持」。模型列表尚未加载完（或加载失败）时
  // fileCapabilities 为 undefined，若这里退化成全 false，supportsAnyFile 就是 false，
  // handleFilesSelected 会在第一行直接 return —— 用户粘贴/选择图片后毫无反应，
  // 也没有任何提示。这正是「仅图片发送没有反应」的一个来源。
  //
  // 因此未知时按「允许选择」处理，把最终裁决交给服务端：多带一个附件远好于
  // 静默丢掉用户的图片。真正不被支持时，下面的 handleFilesSelected 会给出提示。
  //
  // text 恒为 true：文本附件不依赖模型的多模态能力（服务端内联成文本），
  // 且「大段文本→作为附件」依赖它，缺了就会永远被拒。
  const fileCaps: FileCapabilities = useMemo(
    () => ({
      image: fileCapabilitiesProp?.image ?? true,
      pdf: fileCapabilitiesProp?.pdf ?? false,
      audio: fileCapabilitiesProp?.audio ?? false,
      video: fileCapabilitiesProp?.video ?? false,
      text: fileCapabilitiesProp?.text ?? true,
    }),
    [fileCapabilitiesProp],
  )
  const {
    externalFileDropMode,
    showInputStatusBar,
    inputStatusBarFields,
    sessionStatsFieldsDesktop,
    sessionStatsFieldsMobile,
  } = useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot)

  // 是否有任何文件附件能力
  const supportsAnyFile = fileCaps.image || fileCaps.pdf || fileCaps.audio || fileCaps.video || fileCaps.text === true

  // 文本状态
  const [text, setText] = useState('')
  const promptSuggestion = usePromptSuggestion(sessionId)
  // 附件状态（图片、文件、文件夹、agent）
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [quoteSources, setQuoteSources] = useState<QuoteSourceItem[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  // 大文本粘贴：待处理的文本与弹窗开关
  const [pendingLargePaste, setPendingLargePaste] = useState<string | null>(null)
  const { behavior: largePasteBehavior } = useLargeTextPasteSettings()

  // 拖拽状态
  const [isDragging, setIsDragging] = useState(false)
  const [isInternalFileDragging, setIsInternalFileDragging] = useState(false)
  const dragCounterRef = useRef(0)
  const lastTauriDropAtRef = useRef(0)

  const { presentation, interaction } = useChatViewport()
  const isCompact = presentation.isCompact

  // Refs
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const inputContainerRef = useRef<HTMLDivElement>(null)
  const attachmentRailRef = useRef<HTMLDivElement>(null)
  const attachmentSectionRef = useRef<HTMLDivElement>(null)
  const quoteSectionRef = useRef<HTMLDivElement>(null)
  const quoteSeqRef = useRef(0)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const mentionMenuRef = useRef<MentionMenuHandle>(null)
  const slashMenuRef = useRef<SlashCommandMenuHandle>(null)
  /**
   * 已回填过的「撤销目标」标识(`messageId + 文本`)。
   *
   * 撤销态每次按服务端快照重建时,`history` 会重新映射、`attachments` 变成新的
   * 数组引用;旧实现只看依赖变化就回填,于是用户改到一半的输入会被重置回原消息
   * (报障:「重编辑时修改的内容总是被撤销」)。这里用「目标消息 id + 文本」做稳定
   * 标识,只有撤销目标真的换了才回填。
   */
  const appliedRevertKeyRef = useRef<string | null>(null)
  const latestDraftRef = useRef<HistoryEntry>({ text: '', attachments: [] })
  const contentWrapRef = useRef<HTMLDivElement>(null)
  const topAccessoryRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)
  const isComposingRef = useRef(false)
  const compositionEndTimerRef = useRef<number | null>(null)
  const [composerPaneHeight, setComposerPaneHeight] = useState(0)
  const [composerMaxHeight, setComposerMaxHeight] = useState(280)
  const [inputContainerMaxHeight, setInputContainerMaxHeight] = useState(240)
  const [textareaMaxHeight, setTextareaMaxHeight] = useState(180)

  // 附件横向轨道
  const {
    overflowing: attachmentsOverflowing,
    showLeftFade: showAttachmentLeftFade,
    showRightFade: showAttachmentRightFade,
    handleScroll: syncAttachmentRailState,
    handleWheel: handleAttachmentRailWheel,
  } = useAttachmentRail({ attachmentCount: attachments.length, railRef: attachmentRailRef })

  // ============================================
  // 历史消息导航（类终端体验，逻辑在 useInputHistory hook 中）
  // ============================================
  const { handleHistoryKeyDown, handleHistoryChange, resetHistoryIndex } = useInputHistory({ textareaRef, sessionId })

  // ============================================
  // Mobile Input Dock: 滚动收起/展开（逻辑在 useMobileCollapse hook 中）
  // ============================================
  const hasContent = text.trim().length > 0 || attachments.length > 0
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const { isCollapsed, expandedHeightRef, handleExpandInput, handleFocus, handleBlur, handleContainerPointerDown } =
    useMobileCollapse({
      enabled: interaction.enableCollapsedInputDock,
      hasContent,
      isAtBottom,
      textareaRef,
      inputContainerRef,
      contentWrapRef,
      excludeHeightRef: topAccessoryRef,
      footerRef,
      registerInputBox,
      collapsedPermission,
      collapsedQuestion,
      suppressCollapse: modelMenuOpen,
    })

  const isDockOverlayActive = Boolean(dockOverlay) && dockOverlayOpen && !isCollapsed
  const shouldRenderDockOverlay = useDelayedRender(isDockOverlayActive, 180)
  const [dockOverlayVisible, setDockOverlayVisible] = useState(false)

  useEffect(() => {
    let frameId: number | null = null
    if (shouldRenderDockOverlay && isDockOverlayActive) {
      frameId = requestAnimationFrame(() => setDockOverlayVisible(true))
    } else {
      frameId = requestAnimationFrame(() => setDockOverlayVisible(false))
    }
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [shouldRenderDockOverlay, isDockOverlayActive])

  // 处理 revert 恢复
  useEffect(() => {
    latestDraftRef.current = { text, attachments }
  }, [text, attachments])

  // 撤销目标切换：记录「该目标是否已经完成过回填」。撤销态重建（快照重拉、
  // redo 切换）时若目标未变，不能覆盖用户正在编辑的输入。
  useEffect(() => {
    let frameId: number | null = null
    // 用「目标消息 id + 文本」作为撤销目标标识。只有目标真的换了才回填:
    // 同一目标下的重渲染(attachments 数组引用变化、流式刷新)不得覆盖用户编辑。
    const revertKey = revertedText === undefined ? null : `${revertedMessageId ?? ''}\u0000${revertedText}`
    // 事务未结束时不把「revertedText=undefined」记为已应用，也不清空草稿；
    // 事务取消/结束后 effect 重跑再按原逻辑清掉。
    if (revertKey === null && preserveDraftForTransaction) return

    if (revertKey !== appliedRevertKeyRef.current) {
      appliedRevertKeyRef.current = revertKey
      if (revertedText !== undefined) {
        const restoreText = revertedText
        frameId = requestAnimationFrame(() => {
          setText(restoreText)
          setAttachments(revertedAttachments || [])
          setQuoteSources([])
          // 聚焦并移动光标到末尾
          if (textareaRef.current) {
            textareaRef.current.focus()
            textareaRef.current.setSelectionRange(restoreText.length, restoreText.length)
          }
        })
      } else if (!isSubmitting) {
        frameId = requestAnimationFrame(() => {
          setText('')
          setAttachments([])
          setQuoteSources([])
        })
      }
    }

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [revertedText, revertedAttachments, revertedMessageId, isSubmitting, preserveDraftForTransaction])

  // 会话切换：草稿按会话分桶，互不串台。
  // - 切走：把当前输入保存到旧会话的桶
  // - 切回：恢复该会话自己的草稿（新会话没有桶 → 空输入，不会被上一个会话带过去）
  // 与 revert/undo 的 text 同步错开：revert 恢复的是「已发送消息」，草稿桶存的是「未发送预输入」。
  const draftSessionIdRef = useRef<string | null>(null)
  useEffect(() => {
    const current = sessionId ?? null
    const prev = draftSessionIdRef.current
    draftSessionIdRef.current = current
    if (prev === current) return

    // 切走时保存旧会话草稿（总是覆盖桶：手动清空后切回也保持空）
    if (prev !== null) {
      inputDraftStore.save(prev, {
        text: latestDraftRef.current.text,
        attachments: latestDraftRef.current.attachments,
      })
      if (layoutStore.getState().promptStashEnabled && latestDraftRef.current.text.trim()) {
        inputDraftStore.saveStash(prev, latestDraftRef.current.text)
      }
    }
    // 恢复新会话草稿（无桶则回退到跨会话暂存，再没有则为空输入）
    const draft =
      current !== null
        ? (inputDraftStore.load(current) ??
          (layoutStore.getState().promptStashEnabled && inputDraftStore.loadStash(current)
            ? { text: inputDraftStore.loadStash(current)!.text, attachments: [] as Attachment[] }
            : undefined))
        : undefined
    latestDraftRef.current = draft ?? { text: '', attachments: [] }
    setText(draft?.text ?? '')
    setAttachments(draft?.attachments ?? [])
    setQuoteSources([])
    resetHistoryIndex()
  }, [sessionId, resetHistoryIndex])

  useEffect(
    () => () => {
      if (compositionEndTimerRef.current !== null) {
        clearTimeout(compositionEndTimerRef.current)
      }
    },
    [],
  )

  const updateComposerHeightBudget = useCallback(() => {
    const paneHeight = getComposerPaneHeight(inputContainerRef.current ?? contentWrapRef.current)
    const nextComposerMaxHeight = getComposerMaxHeight(paneHeight, isCompact)
    setComposerPaneHeight(prev => (Math.abs(prev - paneHeight) < 1 ? prev : paneHeight))
    const attachmentHeight = attachments.length > 0 ? (attachmentSectionRef.current?.offsetHeight ?? 0) : 0
    const quoteHeight = quoteSources.length > 0 ? (quoteSectionRef.current?.offsetHeight ?? 0) : 0
    const toolbarHeight = toolbarRef.current?.offsetHeight || INPUT_TOOLBAR_FALLBACK_HEIGHT
    // footer 的布局高度恒为 h-8（2rem），与信息栏内容是否渲染无关：
    // 它是底部缓冲不变量的一半，不能随 showInputStatusBar 变化，否则收起/展开总高不等。
    const footerHeight = isCollapsed ? 0 : footerRef.current?.offsetHeight || INPUT_FOOTER_FALLBACK_HEIGHT
    const inputContainerChrome = attachmentHeight + quoteHeight + toolbarHeight + TEXTAREA_VERTICAL_CHROME
    const nextInputContainerMaxHeight = Math.max(
      TEXTAREA_MIN_HEIGHT + TEXTAREA_VERTICAL_CHROME + toolbarHeight,
      nextComposerMaxHeight - footerHeight,
    )
    const nextTextareaMaxHeight = Math.max(TEXTAREA_MIN_HEIGHT, nextInputContainerMaxHeight - inputContainerChrome)

    setComposerMaxHeight(prev => (Math.abs(prev - nextComposerMaxHeight) < 1 ? prev : nextComposerMaxHeight))
    setInputContainerMaxHeight(prev =>
      Math.abs(prev - nextInputContainerMaxHeight) < 1 ? prev : nextInputContainerMaxHeight,
    )
    setTextareaMaxHeight(prev => (Math.abs(prev - nextTextareaMaxHeight) < 1 ? prev : nextTextareaMaxHeight))
  }, [attachments.length, quoteSources.length, isCollapsed, isCompact])

  useLayoutEffect(() => {
    updateComposerHeightBudget()
  }, [updateComposerHeightBudget, text])

  useEffect(() => {
    updateComposerHeightBudget()

    const observed = [
      inputContainerRef.current?.closest<HTMLElement>('[data-chat-pane-root]'),
      inputContainerRef.current,
      attachmentSectionRef.current,
      quoteSectionRef.current,
      toolbarRef.current,
      footerRef.current,
    ].filter((element): element is HTMLElement => !!element)

    // 同帧多次 RO/resize 合并为一次高度预算计算，避免布局连环读
    let budgetRaf: number | null = null
    const scheduleBudgetUpdate = () => {
      if (budgetRaf !== null) return
      budgetRaf = requestAnimationFrame(() => {
        budgetRaf = null
        updateComposerHeightBudget()
      })
    }

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleBudgetUpdate) : null
    observed.forEach(element => observer?.observe(element))
    window.addEventListener('resize', scheduleBudgetUpdate)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', scheduleBudgetUpdate)
      if (budgetRaf !== null) cancelAnimationFrame(budgetRaf)
    }
  }, [updateComposerHeightBudget])

  // 自动调整 textarea 高度
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return

    // 只有真正空字符串时才重置高度；保留仅空格/空行时的换行高度
    if (text.length === 0) {
      textarea.style.height = `${TEXTAREA_MIN_HEIGHT}px`
      return
    }

    textarea.style.height = 'auto'
    const scrollHeight = textarea.scrollHeight
    textarea.style.height = Math.max(TEXTAREA_MIN_HEIGHT, Math.min(scrollHeight, textareaMaxHeight)) + 'px'
  }, [text, textareaMaxHeight])

  // 计算
  const inputDisabled = !!disabled
  const canSend = (text.trim().length > 0 || attachments.length > 0) && !inputDisabled

  /**
   * 回前台补拉状态文案。
   *
   * 输入框为空时直接顶替 placeholder（placeholder 本来就会显示），非空时改为
   * 在第一行右侧以淡色文字显示，见下方 textarea 渲染。
   */
  const resumeLabel =
    resumeStatus === 'refreshing' ? t('resumeRefreshing') : resumeStatus === 'updated' ? t('resumeUpdated') : null
  const basePlaceholder = isCompact ? t('inputBox.replyToAgentMobile') : t('inputBox.replyToAgent')
  const hasInput = text.trim().length > 0
  const showResumeOverlay = resumeLabel !== null && hasInput

  // ============================================
  // Handlers
  // ============================================

  const resetDraft = useCallback(() => {
    latestDraftRef.current = { text: '', attachments: [] }
    setText('')
    setAttachments([])
    setQuoteSources([])
    resetHistoryIndex()
  }, [resetHistoryIndex])

  const restoreDraft = useCallback(
    (draft: HistoryEntry) => {
      latestDraftRef.current = draft
      setText(draft.text)
      setAttachments(draft.attachments)
      setQuoteSources([])
      resetHistoryIndex()

      requestAnimationFrame(() => {
        if (!textareaRef.current) return
        const cursorPos = draft.text.length
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(cursorPos, cursorPos)
      })
    },
    [resetHistoryIndex],
  )

  const submitCommandOptimistically = useCallback(
    (commandStr: string) => {
      if (!onCommand) return

      const draftSnapshot: HistoryEntry = {
        text,
        attachments: [...attachments],
      }

      resetDraft()
      requestAnimationFrame(() => {
        if (!textareaRef.current) return
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(0, 0)
      })

      void (async () => {
        let result: boolean | void
        try {
          result = await onCommand(commandStr)
        } catch (err) {
          // 与 handleSend 一致：命令执行失败不能静默，否则用户只看到草稿被恢复
          uiErrorHandler('execute slash command', err)
          result = false
        }

        if (result !== false) {
          onClearRevert?.()
          return
        }

        const currentDraft = latestDraftRef.current
        if (currentDraft.text.length === 0 && currentDraft.attachments.length === 0) {
          restoreDraft(draftSnapshot)
        }
      })()
    },
    [attachments, onClearRevert, onCommand, resetDraft, restoreDraft, text],
  )

  // @ 提及与 / 命令的触发态（见 input/useMentionTrigger、input/useSlashTrigger）
  const mention = useMentionTrigger({ text, setText, textareaRef })
  const slash = useSlashTrigger({
    text,
    setText,
    setAttachments,
    textareaRef,
    autoFocusInput: !touchUi,
    onCommand,
    submitCommandOptimistically,
  })
  const { open: mentionOpen, query: mentionQuery } = mention
  const setMentionOpen = mention.setOpen
  const updateMentionQuery = mention.updateQuery
  const { open: slashOpen, query: slashQuery } = slash
  const setSlashOpen = slash.setOpen
  const handleToggleSlashMenu = useCallback(() => {
    if (slashOpen) {
      slash.close()
      return
    }
    setMentionOpen(false)
    slash.openMenu()
  }, [slash, slashOpen, setMentionOpen])

  // mcode 推荐回复：输入框为空时作为候选文字（ghost text）内联显示，按 Tab 填入。
  // 触摸端没有 Tab 且引导层不可点击，不展示无法接受的 ghost text；菜单展开时也不展示。
  const suggestionText = promptSuggestion?.suggestion.trim() ?? ''
  const showPromptSuggestion =
    !!suggestionText &&
    !preferTouchUi &&
    !inputDisabled &&
    !isStreaming &&
    !hasInput &&
    resumeLabel === null &&
    !slashOpen &&
    !mentionOpen
  const placeholder = resumeLabel !== null && !hasInput ? resumeLabel : showPromptSuggestion ? '' : basePlaceholder

  const acceptPromptSuggestion = useCallback(() => {
    if (!showPromptSuggestion) return
    setText(suggestionText)
    if (sessionId) promptSuggestionStore.clear(sessionId)
    requestAnimationFrame(() => {
      const textarea = textareaRef.current
      if (!textarea) return
      textarea.focus()
      textarea.setSelectionRange(suggestionText.length, suggestionText.length)
    })
  }, [sessionId, showPromptSuggestion, suggestionText])

  /**
   * 上报输入框浮层开合状态给外部(欢迎层据此退场)。
   *
   * 用 ref 持有最新回调:卸载复位 effect 只挂载一次,依赖回调引用会因父级
   * 每次渲染传入新函数而反复触发 cleanup(把状态错误地置回 false)。
   */
  const onInputPopupOpenChangeRef = useRef(onInputPopupOpenChange)
  onInputPopupOpenChangeRef.current = onInputPopupOpenChange
  useEffect(() => {
    onInputPopupOpenChange?.(slashOpen || mentionOpen)
  }, [slashOpen, mentionOpen, onInputPopupOpenChange])
  useEffect(() => () => onInputPopupOpenChangeRef.current?.(false), [])

  const runSubmit = useCallback(
    async (
      submit: () => Promise<boolean | void> | boolean | void,
      onSuccess?: () => void,
      onFailure?: () => void,
      options?: {
        /**
         * 提交后立即释放 isSubmitting（不等 submit 返回）。
         *
         * 用于普通发消息：消息一上屏、草稿一清空，输入区就该恢复可用。若等到整条
         * 发送链路（远程主机下 create/switch/prompt 串行可达数秒）结束才释放，
         * 用户会盯着变灰的发送按钮，以为没发出去而重复点。
         */
        releaseImmediately?: boolean
      },
    ) => {
      if (isSubmitting) return false

      setIsSubmitting(true)
      let released = false
      const release = () => {
        if (released) return
        released = true
        setIsSubmitting(false)
      }
      try {
        const pending = submit()
        if (options?.releaseImmediately) release()
        const result = await pending
        if (result === false) {
          onFailure?.()
          return false
        }

        onSuccess?.()
        return true
      } catch (err) {
        uiErrorHandler('send message', err)
        onFailure?.()
        return false
      } finally {
        release()
      }
    },
    [isSubmitting],
  )

  const handleSend = useCallback(
    (origin?: 'keyboard', deliveryMode?: 'queue' | 'immediate') => {
      if (!canSend || isSubmitting) return

      // 键盘发送（Enter / Shift+Enter / 自定义发送键）没有一次真实点击，
      // 全局点击监听收不到；这里补一记 medium，与点发送按钮的触感一致。
      // 点击按钮的路径不传 origin：按钮自身的 data-haptic 会触发，避免双振。
      if (origin === 'keyboard') hapticTap('medium')

      // 检测 command attachment
      const commandAttachment = attachments.find(a => a.type === 'command')
      if (commandAttachment && commandAttachment.commandName) {
        if (!onCommand) return

        // 提取命令后的参数文本
        const textRange = commandAttachment.textRange
        const afterCommand = textRange ? text.slice(textRange.end).trim() : ''
        const commandStr = `/${commandAttachment.commandName}${afterCommand ? ' ' + afterCommand : ''}`
        submitCommandOptimistically(commandStr)
        return
      }

      // 发送前体积预检：网关对 prompt 请求体的硬上限是 8MiB（2026-11-02 实测，
      // 见 constants/requestLimits.ts）。超限时服务端返回 413，而 SDK 把它当
      // 「未声明的状态码」抛出，界面上什么都看不到 —— 用户只会觉得「点了没反应」。
      //
      // 因此这里必须**在清空草稿之前**拦下：超限就提示 + 保留内容，
      // 让用户自己删减或改用更小的附件。预检只统计前端能确定的部分
      // （正文 + 附件 URL），服务端上下文导致的超限仍由 413 兜底。
      const bodyEstimate = estimatePromptBody(
        text,
        attachments.map(a => a.url),
      )
      if (bodyEstimate.exceedsLimit) {
        notificationStore.push(
          'error',
          t('inputBox.sendTooLarge'),
          t('inputBox.sendTooLargeBody', {
            size: formatRequestBytes(bodyEstimate.totalBytes),
            limit: formatRequestBytes(REQUEST_BODY_MAX_BYTES),
          }),
          sessionId ?? '',
        )
        return
      }

      // 从 attachments 中找 agent mention
      const agentAttachment = attachments.find(a => a.type === 'agent')
      const mentionedAgent = agentAttachment?.agentName

      // 乐观清空：与 submitCommandOptimistically 一致，先把输入框清掉让点击立即有反馈，
      // 网络往返在后台进行；失败时若用户没有重新输入则恢复草稿。
      // 否则后端繁忙时点击发送要等整个 prompt 请求返回才看到输入框变化。
      const draftSnapshot: HistoryEntry = { text, attachments: [...attachments] }
      resetDraft()
      if (sessionId) promptSuggestionStore.clear(sessionId)

      void runSubmit(
        () =>
          onSend(text, attachments, {
            agent: mentionedAgent || selectedAgent,
            variant: selectedVariant,
            ...(deliveryMode ? { deliveryMode } : {}),
          }),
        () => {
          onClearRevert?.()
          // 发送成功：清掉该会话的草稿桶，切回来不会显示已发送的旧预输入
          if (sessionId) {
            inputDraftStore.clear(sessionId)
            inputDraftStore.removeStash(sessionId)
            inputDraftStore.recordSentPrompt(sessionId, text)
          } else {
            inputDraftStore.recordSentPrompt('', text)
          }
        },
        () => {
          const currentDraft = latestDraftRef.current
          if (currentDraft.text.length === 0 && currentDraft.attachments.length === 0) {
            restoreDraft(draftSnapshot)
          }
        },
        // 普通发消息：输入区立即恢复可用（详见 runSubmit 的 releaseImmediately）
        { releaseImmediately: true },
      )
    },
    [
      attachments,
      canSend,
      isSubmitting,
      onCommand,
      onClearRevert,
      onSend,
      resetDraft,
      restoreDraft,
      runSubmit,
      selectedAgent,
      selectedVariant,
      sessionId,
      submitCommandOptimistically,
      t,
      text,
    ],
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = e.nativeEvent
      const isImeComposing = isComposingRef.current || nativeEvent.isComposing || nativeEvent.keyCode === 229

      if (isImeComposing && (e.key === 'Enter' || e.key === 'Tab')) return

      // Slash Command 菜单打开时，拦截导航键
      if (slashOpen && slashMenuRef.current) {
        switch (e.key) {
          case 'ArrowUp':
            e.preventDefault()
            slashMenuRef.current.moveUp()
            return
          case 'ArrowDown':
            e.preventDefault()
            slashMenuRef.current.moveDown()
            return
          case 'Enter':
          case 'Tab':
            e.preventDefault()
            slashMenuRef.current.selectCurrent()
            return
          case 'Escape':
            e.preventDefault()
            setSlashOpen(false)
            return
        }
      }

      // Mention 菜单打开时，拦截导航键
      if (mentionOpen && mentionMenuRef.current) {
        switch (e.key) {
          case 'ArrowUp':
            e.preventDefault()
            mentionMenuRef.current.moveUp()
            return
          case 'ArrowDown':
            e.preventDefault()
            mentionMenuRef.current.moveDown()
            return
          case 'ArrowRight': {
            // 进入文件夹
            const selected = mentionMenuRef.current.getSelectedItem()
            if (selected?.type === 'folder') {
              e.preventDefault()
              const basePath = (selected.relativePath || selected.displayName).replace(/\/+$/, '')
              const folderPath = basePath + '/'
              updateMentionQuery(folderPath)
            }
            return
          }
          case 'ArrowLeft': {
            // 返回上一级
            if (mentionQuery.includes('/')) {
              e.preventDefault()
              const parts = mentionQuery.replace(/\/$/, '').split('/')
              // 记住当前目录名，返回后定位到它
              const folderName = parts[parts.length - 1]
              if (folderName) {
                mentionMenuRef.current.setRestoreFolder(folderName)
              }
              parts.pop()
              const parentPath = parts.length > 0 ? parts.join('/') + '/' : ''
              updateMentionQuery(parentPath)
            }
            return
          }
          case 'Enter':
          case 'Tab':
            e.preventDefault()
            mentionMenuRef.current.selectCurrent()
            return
          case 'Escape':
            e.preventDefault()
            setMentionOpen(false)
            return
        }
      }

      // Tab 键：有内联推荐候选时填入输入框，否则维持原行为（阻止跳到工具栏）
      if (e.key === 'Tab' && showPromptSuggestion && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        acceptPromptSuggestion()
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        return
      }

      // 历史消息导航（类终端体验）
      const historyResult = handleHistoryKeyDown(e, text, attachments)
      if (historyResult) {
        setText(historyResult.text)
        setAttachments(historyResult.attachments)
        requestAnimationFrame(() => {
          if (!textareaRef.current) return
          const cursorPos = historyResult.cursor === 'start' ? 0 : historyResult.text.length
          textareaRef.current.focus()
          textareaRef.current.setSelectionRange(cursorPos, cursorPos)
        })
        return
      }

      // Alt+Enter：
      // - 输入框为空且存在排队消息时，立即发送队列中的下一条；
      // - 输入框有内容时，按当前「排队消息」设置的反向动作投递（排队↔立即发送）。
      const isAltEnter = e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
      if (isAltEnter && !isImeComposing) {
        e.preventDefault()
        if (!canSend && hasQueuedMessages && onPromoteQueued) {
          hapticTap('medium')
          void onPromoteQueued()
        } else if (canSend) {
          handleSend('keyboard', queueFollowupMessages ? 'immediate' : 'queue')
        }
        return
      }

      // 发送消息：发送方式设置决定 Enter / Shift+Enter 哪个是发送键；
      // 另一个键保留默认换行。自定义 sendMessage（立即发送）与 queueMessage（入队）键始终可用。
      const sendKey = keybindingStore.getKey('sendMessage')
      const queueKey = keybindingStore.getKey('queueMessage')
      const isPlainEnter = e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey

      if (!enterSends) {
        // Shift+Enter 发送：裸 Enter 只换行，Shift+Enter 直接发送
        if (e.key === 'Enter' && e.shiftKey && !isImeComposing) {
          e.preventDefault()
          handleSend('keyboard')
        } else if (sendKey && !isImeComposing && !isPlainEnter && matchesKeybinding(nativeEvent, sendKey)) {
          e.preventDefault()
          handleSend('keyboard', 'immediate')
        } else if (queueKey && !isImeComposing && matchesKeybinding(nativeEvent, queueKey)) {
          e.preventDefault()
          handleSend('keyboard', 'queue')
        }
        return
      }

      // Enter 发送（默认）：裸 Enter 直接发送
      if (isPlainEnter && !isImeComposing) {
        e.preventDefault()
        handleSend('keyboard')
      } else if (sendKey && !isImeComposing && !isPlainEnter && matchesKeybinding(nativeEvent, sendKey)) {
        e.preventDefault()
        handleSend('keyboard', 'immediate')
      } else if (queueKey && !isImeComposing && matchesKeybinding(nativeEvent, queueKey)) {
        e.preventDefault()
        handleSend('keyboard', 'queue')
      }
    },
    [
      mentionOpen,
      slashOpen,
      mentionQuery,
      updateMentionQuery,
      setMentionOpen,
      setSlashOpen,
      handleSend,
      text,
      attachments,
      handleHistoryKeyDown,
      acceptPromptSuggestion,
      showPromptSuggestion,
      enterSends,
      canSend,
      hasQueuedMessages,
      onPromoteQueued,
      queueFollowupMessages,
    ],
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const newText = e.target.value
      setText(newText)
      setQuoteSources(prev => pruneQuoteSources(prev, newText))

      // 移动端 IME 兜底：全选删除时 compositionend 可能不触发（已知的
      // 移动端输入法行为），isComposingRef 会永久卡在 true——之后回车
      // 发送永远被 isImeComposing 拦截。文本被清空说明 composition 已
      // 被中断，强制复位。
      if (isComposingRef.current && newText.length === 0) {
        isComposingRef.current = false
        if (compositionEndTimerRef.current !== null) {
          clearTimeout(compositionEndTimerRef.current)
          compositionEndTimerRef.current = null
        }
      }

      // 用户修改了内容，检查是否应退出历史模式
      handleHistoryChange(newText)

      // 同步检测 mention 是否被破坏/删除，并在前置编辑时平移后续 mention 的 textRange
      setAttachments(prev => reconcileAttachmentTextRanges(prev, newText))

      // 检测 @ 触发
      const cursorPos = e.target.selectionStart || 0
      const trigger = detectMentionTrigger(newText, cursorPos, '@')

      if (trigger) {
        mention.updateQuery(trigger.query, trigger.startIndex)
        setMentionOpen(true)
        setSlashOpen(false) // 关闭斜杠菜单
      } else {
        setMentionOpen(false)

        // 检测 / 触发（只在行首或空白后）
        const slashTrigger = detectSlashTrigger(newText, cursorPos)
        if (slashTrigger) {
          slash.updateQuery(slashTrigger.query, slashTrigger.startIndex)
          setSlashOpen(true)
        } else {
          setSlashOpen(false)
        }
      }
    },
    [handleHistoryChange, mention, slash, setMentionOpen, setSlashOpen],
  )

  const handleCompositionStart = useCallback(() => {
    if (compositionEndTimerRef.current !== null) {
      clearTimeout(compositionEndTimerRef.current)
      compositionEndTimerRef.current = null
    }
    isComposingRef.current = true
  }, [])

  const handleCompositionEnd = useCallback(() => {
    if (compositionEndTimerRef.current !== null) {
      clearTimeout(compositionEndTimerRef.current)
    }

    compositionEndTimerRef.current = window.setTimeout(() => {
      isComposingRef.current = false
      compositionEndTimerRef.current = null
    }, 0)
  }, [])

  // @ Mention 选择处理
  const handleMentionSelect = useCallback(
    (item: MentionItem & { _enterFolder?: boolean }) => {
      mention.selectItem(item)
    },
    [mention],
  )

  const handleMentionClose = mention.close

  const handleSlashSelect = useCallback(
    (command: Command) => {
      slash.select(command)
    },
    [slash],
  )

  const handleSlashClose = slash.close

  // 通用文件上传 — 根据模型能力判断是否接受
  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      if (files.length === 0 || isSubmitting) return

      const nextAttachments: Attachment[] = []
      const rejected: { name: string; type: 'size' | 'type' }[] = []

      for (const rawFile of files) {
        const file = ensureFileMime(rawFile)

        // 按 MIME 类型检查模型能力（纯文本模型同样进入 rejected，弹出明确不支持提示）
        if (!supportsAnyFile || !isFileSupported(file.type, fileCaps)) {
          rejected.push({ name: file.name, type: 'type' })
          continue
        }

        // 大小上限：此前只有 Tauri 外拖路径校验，选择器/粘贴/浏览器拖拽可塞入任意大文件
        if (file.size > MAX_ATTACHMENT_BYTES) {
          rejected.push({ name: file.name, type: 'size' })
          continue
        }

        try {
          // 图片走压缩链（缩放 + WebP），其它文件直接读为 data URL
          const { dataUrl, mime } = file.type.startsWith('image/')
            ? await compressImageFile(file)
            : { dataUrl: await readFileAsDataUrl(file), mime: file.type }

          nextAttachments.push({
            id: crypto.randomUUID(),
            type: 'file',
            displayName: file.name,
            url: dataUrl,
            mime,
          })
        } catch (err) {
          logger.warn('[InputBox] Failed to process file:', err)
        }
      }

      if (rejected.length > 0) {
        const tooLarge = rejected.filter(item => item.type === 'size')
        if (tooLarge.length > 0) {
          notificationStore.push(
            'error',
            t('inputBox.fileTooLarge'),
            t('inputBox.fileTooLargeBody', { name: tooLarge[0].name, size: MAX_ATTACHMENT_LABEL }),
            sessionId ?? '',
          )
        }
        // 类型不被当前模型支持：必须明确告知。
        // 此前这条分支只处理「文件太大」，类型不支持时完全静默 —— 用户粘贴/选择图片
        // 后什么都没发生（没有附件、没有报错），看起来就是「发图片没反应」。
        const unsupported = rejected.filter(item => item.type === 'type')
        if (unsupported.length > 0) {
          notificationStore.push(
            'error',
            t('inputBox.fileTypeUnsupported'),
            t('inputBox.fileTypeUnsupportedBody', { name: unsupported[0].name }),
            sessionId ?? '',
          )
        }
      }

      if (nextAttachments.length > 0) {
        setAttachments(prev => [...prev, ...nextAttachments])
      }
    },
    [supportsAnyFile, fileCaps, isSubmitting, sessionId, t],
  )

  const { fileInputRef, pickFiles, acceptString, useBrowserFileInput } = useFileAttachmentPicker({
    fileCapabilities: fileCaps,
    supportsAnyFile,
    disabled: isSubmitting,
    onFilesSelected: handleFilesSelected,
  })

  const handleUploadAttachment = useCallback(() => {
    slash.close()
    void pickFiles()
  }, [pickFiles, slash])

  // 删除附件
  const handleRemoveAttachment = useCallback(
    (id: string) => {
      if (isSubmitting) return

      const attachment = attachments.find(a => a.id === id)
      if (!attachment) return

      // 如果有 textRange，优先按精确区间从文本中删除 @mention（及其紧跟的一个空格），并同步重对齐剩余附件坐标
      let nextText = text
      if (attachment.textRange) {
        const { start, end, value } = attachment.textRange
        if (start >= 0 && end <= text.length && text.slice(start, end) === value) {
          const removeEnd = text[end] === ' ' ? end + 1 : end
          nextText = text.slice(0, start) + text.slice(removeEnd)
        } else {
          nextText = text.replace(value + ' ', '').replace(value, '')
        }
        setText(nextText)
      }

      setAttachments(prev => {
        const remaining = prev.filter(a => a.id !== id)
        return attachment.textRange ? reconcileAttachmentTextRanges(remaining, nextText) : remaining
      })
    },
    [attachments, isSubmitting, text],
  )

  // 判断粘贴文本是否达到「大文本」阈值（字符数或行数任一超限）
  const isLargePaste = useCallback((value: string): boolean => {
    if (value.length >= LARGE_PASTE_CHAR_THRESHOLD) return true
    let lines = 1
    for (let i = 0; i < value.length; i++) {
      if (value.charCodeAt(i) === 10) {
        lines += 1
        if (lines >= LARGE_PASTE_LINE_THRESHOLD) return true
      }
    }
    return false
  }, [])

  // 在光标处插入文本（未聚焦时追加到末尾，避免 selectionStart 为 0 导致插到开头）
  const insertInlineText = useCallback(
    (value: string) => {
      const textarea = textareaRef.current
      if (!textarea) {
        setText(prev => prev + value)
        return
      }
      const focused = document.activeElement === textarea
      const start = focused ? (textarea.selectionStart ?? text.length) : text.length
      const end = focused ? (textarea.selectionEnd ?? text.length) : text.length
      setText(prev => prev.slice(0, start) + value + prev.slice(end))
      requestAnimationFrame(() => {
        const pos = start + value.length
        textarea.focus()
        textarea.setSelectionRange(pos, pos)
      })
    },
    [text.length],
  )

  // 响应侧边对话「插入到主对话」事件，立即把引用插入当前主会话输入框
  useEffect(() => {
    if (!sessionId) return
    const onInsertDraft = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; text?: string }>).detail
      if (!detail || detail.sessionId !== sessionId || !detail.text) return
      insertInlineText(detail.text)
    }
    window.addEventListener('occ:insert-draft', onInsertDraft)
    return () => window.removeEventListener('occ:insert-draft', onInsertDraft)
  }, [insertInlineText, sessionId])

  const quoteRoleLabel = useCallback(
    (role: QuoteRole | null) =>
      role === 'user'
        ? t('quoteSource.roleUser')
        : role === 'assistant'
          ? t('quoteSource.roleAssistant')
          : t('quoteSource.roleMessage'),
    [t],
  )

  const insertQuoteBlock = useCallback((insertedText: string) => {
    setText(prev => appendQuoteText(prev, insertedText))
    requestAnimationFrame(() => {
      const textarea = textareaRef.current
      if (!textarea) return
      textarea.focus()
      const pos = textarea.value.length
      textarea.setSelectionRange(pos, pos)
    })
  }, [])

  const removeQuoteSource = useCallback(
    (id: string) => {
      const target = quoteSources.find(item => item.id === id)
      if (!target) return
      setQuoteSources(prev => prev.filter(item => item.id !== id))
      setText(current => removeQuoteText(current, target.insertedText))
    },
    [quoteSources],
  )

  useEffect(() => {
    const onQuoteSelection = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          paneId?: string | null
          text?: string
          prompt?: string
          messageId?: string | null
          role?: QuoteRole | null
        }>
      ).detail
      if (!detail?.text) return
      if (detail.paneId && detail.paneId !== paneId) return
      const role: QuoteRole | null = detail.role === 'user' || detail.role === 'assistant' ? detail.role : null
      const messageId = detail.messageId || null
      const { insertedText } = buildQuoteInsertion(detail.text, detail.prompt)
      insertQuoteBlock(insertedText)
      if (!messageId) return
      quoteSeqRef.current += 1
      const item: QuoteSourceItem = {
        id: `quote-${quoteSeqRef.current}`,
        messageId,
        role,
        preview: quotePreview(detail.text),
        insertedText,
      }
      setQuoteSources(prev => {
        const existingIndex = prev.findIndex(
          entry => entry.messageId === item.messageId && entry.preview === item.preview,
        )
        if (existingIndex < 0) return [...prev, item]
        const next = prev.slice()
        next[existingIndex] = item
        return next
      })
    }
    window.addEventListener('occ:quote-selection', onQuoteSelection)
    return () => window.removeEventListener('occ:quote-selection', onQuoteSelection)
  }, [insertQuoteBlock, paneId, quoteRoleLabel, t])

  // 把大文本作为 .txt 附件加入
  const applyLargePasteAsAttachment = useCallback(
    async (value: string) => {
      const blob = new Blob([value], { type: 'text/plain' })
      const file = new File([blob], `pasted-${Date.now()}.txt`, { type: 'text/plain' })
      await handleFilesSelected([file])
    },
    [handleFilesSelected],
  )

  // 粘贴处理 — 所有剪贴板文件统一交给 handleFilesSelected 校验，确保不支持类型也有明确提示
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items
      const files: File[] = []

      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind === 'file') {
            const file = items[i].getAsFile()
            if (file) files.push(file)
          }
        }
      }

      if (files.length > 0) {
        e.preventDefault()
        void handleFilesSelected(files)
        return
      }

      // 大文本粘贴：超过阈值时按偏好询问/自动处理，避免长内容撑爆输入框
      const pasted = e.clipboardData?.getData('text/plain') ?? ''
      if (isLargePaste(pasted)) {
        e.preventDefault()
        const pastedBytes = estimateUtf8Bytes(pasted)
        const inlineEstimate = estimatePromptBody(pasted)
        if (largePasteBehavior === 'attach') {
          void applyLargePasteAsAttachment(pasted)
        } else if (largePasteBehavior === 'inline') {
          if (inlineEstimate.exceedsLimit) {
            // 「总是内联」是一条粘性偏好，用户很可能忘了它有体积代价：
            // 超过上限时不要让粘贴静默失败，直接说明并改走附件。
            notificationStore.push(
              'error',
              t('inputBox.sendTooLarge'),
              t('inputBox.sendTooLargeBody', {
                size: formatRequestBytes(inlineEstimate.totalBytes),
                limit: formatRequestBytes(REQUEST_BODY_MAX_BYTES),
              }),
              sessionId ?? '',
            )
            return
          }
          if (pastedBytes > MAX_ATTACHMENT_BYTES) {
            notificationStore.push(
              'error',
              t('inputBox.fileTooLarge'),
              t('inputBox.fileTooLargeBody', { name: 'text', size: MAX_ATTACHMENT_LABEL }),
              sessionId ?? '',
            )
            return
          }
          insertInlineText(pasted)
        } else {
          setPendingLargePaste(pasted)
        }
        return
      }

      // 普通文本粘贴：让 textarea 默认处理（天然支持换行和 undo）
    },
    [
      handleFilesSelected,
      largePasteBehavior,
      applyLargePasteAsAttachment,
      insertInlineText,
      isLargePaste,
      sessionId,
      t,
    ],
  )

  // 拖拽文件到输入框
  const handleDragEnter = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounterRef.current++
      if (supportsAnyFile && e.dataTransfer.types.includes('Files')) {
        setIsDragging(true)
      }
    },
    [supportsAnyFile],
  )

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current--
    if (dragCounterRef.current === 0) {
      setIsDragging(false)
    }
  }, [])

  // 将拖入的文件信息插入为 @mention 附件
  const insertDraggedFiles = useCallback(
    (fileInfos: DraggedFileInfo[]) => {
      if (fileInfos.length === 0) return

      const currentText = textareaRef.current?.value ?? text
      const cursorPos = textareaRef.current?.selectionStart ?? currentText.length
      const beforeCursor = currentText.slice(0, cursorPos)
      const afterCursor = currentText.slice(cursorPos)
      const needSpaceBefore = beforeCursor.length > 0 && !beforeCursor.endsWith(' ') && !beforeCursor.endsWith('\n')
      const prefix = needSpaceBefore ? ' ' : ''
      const mentions = fileInfos.map(fileInfo => {
        const relativePath = normalizePath(fileInfo.path)
        return {
          fileInfo,
          relativePath,
          mentionText: `@${relativePath}`,
        }
      })
      const insertedText = `${prefix}${mentions.map(item => item.mentionText).join(' ')} `
      const newText = beforeCursor + insertedText + afterCursor
      let mentionStart = cursorPos + prefix.length

      const nextAttachments: Attachment[] = mentions.map(({ fileInfo, relativePath, mentionText }) => {
        const start = mentionStart
        mentionStart += mentionText.length + 1

        return {
          id: crypto.randomUUID(),
          type: fileInfo.type,
          displayName: fileInfo.name,
          relativePath,
          url: toFileUrl(fileInfo.absolute),
          mime: fileInfo.type === 'file' ? 'text/plain' : undefined,
          textRange: {
            value: mentionText,
            start,
            end: start + mentionText.length,
          },
        }
      })

      setText(newText)
      setAttachments(prev => [...prev, ...nextAttachments])

      requestAnimationFrame(() => {
        if (!textareaRef.current) return
        const newCursorPos = cursorPos + insertedText.length
        textareaRef.current.setSelectionRange(newCursorPos, newCursorPos)
        textareaRef.current.focus()
      })
    },
    [text],
  )

  const insertDraggedFile = useCallback(
    (fileInfo: DraggedFileInfo) => insertDraggedFiles([fileInfo]),
    [insertDraggedFiles],
  )

  useEffect(() => {
    const updateInternalFileDragState = () => {
      const active = getInternalDragSnapshot().active
      if (!active || active.payload.kind !== 'file-mention') {
        setIsInternalFileDragging(false)
        return
      }
      setIsInternalFileDragging(isInternalPointInsideElement(active.current, inputContainerRef.current))
    }

    updateInternalFileDragState()
    return subscribeInternalDrag(updateInternalFileDragState)
  }, [])

  useEffect(() => {
    return subscribeInternalDrop(event => {
      if (event.payload.kind !== 'file-mention') return
      if (!isInternalPointInsideElement(event.point, inputContainerRef.current)) return
      insertDraggedFile(event.payload.file)
    })
  }, [insertDraggedFile])

  const buildDraggedFileInfo = useCallback(
    (fileInfo: DroppedPathInfo): DraggedFileInfo => ({
      type: fileInfo.type,
      path: getMentionPathForDroppedPath(fileInfo.path, rootPath),
      absolute: fileInfo.path,
      name: fileInfo.name || getFileName(fileInfo.path),
    }),
    [rootPath],
  )

  const createUploadAttachmentFromDroppedPath = useCallback(
    async (fileInfo: DroppedPathInfo): Promise<Attachment | null> => {
      if (fileInfo.type !== 'file') return null

      const mime = getMimeFromPath(fileInfo.path)
      if (!isFileSupported(mime, fileCaps)) return null

      const displayName = fileInfo.name || getFileName(fileInfo.path)

      try {
        const { readFile, stat } = await import('@tauri-apps/plugin-fs')

        // 先读取元数据判断大小，避免先把整个文件读进内存再转 base64（膨胀约 1.33 倍）
        const fileStat = await stat(fileInfo.path)
        if (fileStat.size > MAX_ATTACHMENT_BYTES) {
          notificationStore.push(
            'error',
            t('inputBox.fileTooLarge'),
            t('inputBox.fileTooLargeBody', { name: displayName, size: MAX_ATTACHMENT_LABEL }),
            sessionId ?? '',
          )
          return null
        }

        const bytes = await readFile(fileInfo.path)
        return {
          id: crypto.randomUUID(),
          type: 'file',
          displayName,
          url: bytesToDataUrl(bytes, mime),
          mime,
        }
      } catch (err) {
        logger.warn('[InputBox] Failed to read dropped file for upload:', err)
        return null
      }
    },
    [fileCaps, sessionId, t],
  )

  const handleTauriExternalDrop = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0 || isSubmitting) return

      try {
        const droppedPaths = await getDroppedPathsInfo(paths)
        const uploadAttachments: Attachment[] = []
        const mentionFiles: DraggedFileInfo[] = []

        for (const droppedPath of droppedPaths) {
          if (externalFileDropMode === 'mention') {
            mentionFiles.push(buildDraggedFileInfo(droppedPath))
            continue
          }

          const uploadAttachment = await createUploadAttachmentFromDroppedPath(droppedPath)
          if (uploadAttachment) {
            uploadAttachments.push(uploadAttachment)
          } else {
            mentionFiles.push(buildDraggedFileInfo(droppedPath))
          }
        }

        if (uploadAttachments.length > 0) {
          setAttachments(prev => [...prev, ...uploadAttachments])
        }

        insertDraggedFiles(mentionFiles)
      } catch (err) {
        logger.warn('[InputBox] Failed to process Tauri dropped paths:', err)
      }
    },
    [
      buildDraggedFileInfo,
      createUploadAttachmentFromDroppedPath,
      externalFileDropMode,
      insertDraggedFiles,
      isSubmitting,
    ],
  )

  const handleTauriDragDropEvent = useCallback(
    (event: TauriDragDropEvent) => {
      if (event.type === 'leave') {
        dragCounterRef.current = 0
        setIsDragging(false)
        return
      }

      const insideInput = isTauriDropPointInsideElement(event.position, inputContainerRef.current)

      if (event.type === 'enter' || event.type === 'over') {
        setIsDragging(insideInput)
        return
      }

      dragCounterRef.current = 0
      setIsDragging(false)
      if (insideInput) {
        lastTauriDropAtRef.current = Date.now()
        void handleTauriExternalDrop(event.paths)
      }
    },
    [handleTauriExternalDrop],
  )

  useEffect(() => subscribeTauriDragDrop(handleTauriDragDropEvent), [handleTauriDragDropEvent])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounterRef.current = 0
      setIsDragging(false)

      // 原生文件拖拽（从操作系统拖入）
      if (e.dataTransfer.files.length > 0) {
        if (Date.now() - lastTauriDropAtRef.current < 750) return
        void handleFilesSelected(Array.from(e.dataTransfer.files))
      }
    },
    [handleFilesSelected],
  )

  // 滚动同步（备用，overlay 内部也监听了 scroll）
  const handleScroll = useCallback(() => {
    // overlay 通过 useEffect 自动同步，这里留空
  }, [])

  // ============================================
  // Render
  // ============================================

  // 计算已选择的 items (用于过滤菜单)
  const excludeValues = useMemo(() => {
    const set = new Set<string>()
    attachments.forEach(a => {
      if (a.url) set.add(a.url)
      if (a.agentName) set.add(a.agentName)
    })
    return set
  }, [attachments])

  // 底部缓冲基准值：
  // - 信息栏可见：底部那条 h-8(2rem) 信息栏本身就撑出了呼吸空间，基准 = 2rem；
  // - 信息栏隐藏（默认）：没有信息栏托底，若不留缓冲输入框会直接贴底，
  //   所以把基准改为 0.75rem(12px)，用 padding 补出与信息栏相当的呼吸空间。
  // 底部 padding 计算：
  // 核心约束：收起/展开态的总底部缓冲必须相等，否则折叠时 inputBoxHeight 变化
  // → bottomPadding 变化 → virtualizer paddingEnd 变化（virtual-core 不补偿 paddingEnd）
  // → dist 平移 → isCollapsed 翻转回 → 振荡闪烁。
  //
  // Footer 的布局高度恒为 h-8=2rem（信息栏内容是否渲染都一样），所以：
  //   展开态总缓冲 = Footer(2rem) + padding = 2rem + max(0, env-2rem) = max(2rem, env)
  //   收起态总缓冲 = 0(无 Footer) + padding → padding 必须 = max(2rem, env)
  //
  // - env ≥ 2rem（iPhone home indicator）：收起 = env，胶囊贴 safe-area 顶，无多截
  // - env < 2rem（PC / 部分 Android）：收起 = 2rem，胶囊与展开态 Footer 位置对齐
  //
  // 但 2rem(32px) 对胶囊来说视觉上离底部太远，下方用 translateY 把收起态内容
  // 整体下移补偿——transform 不影响布局高度，inputBoxHeight 不变，不破坏上述约束。
  const bottomDockPadding = isCollapsed
    ? 'max(2rem, var(--safe-area-inset-bottom, 0px))'
    : 'max(0px, calc(var(--safe-area-inset-bottom, 0px) - 2rem))'
  // 收起态视觉下移：把 2rem 撑出的多余缓冲吃掉，只留 0.75rem(12px) 呼吸空间
  const collapsedVisualOffset = isCollapsed ? 'translateY(calc(2rem - 0.75rem))' : 'none'

  // ---- FAB 模式：收起态回到底部，展开态发送 / 停止（与工具栏共用同一套判定） ----
  // 运行中（isStreaming）且输入框为空即进入停止态，不再排除 isSubmitting：
  // prompt 请求往返期间 isSubmitting 仍为 true，若据此回退到 send 分支，按钮会被
  // disabled 变灰，用户看到「正在运行却点不了停止」。
  const fabMode: ChatFabMode = isCollapsed ? 'scroll' : !canSend && isStreaming ? 'stop' : 'send'
  const fabDisabled = fabMode === 'send' && (!canSend || isSubmitting)
  const handleFabClick = useCallback(() => {
    if (fabMode === 'scroll') {
      // 收起态点击回到底部；没有回底回调时退化为展开输入框。
      if (onScrollToBottom) onScrollToBottom()
      else handleExpandInput()
      return
    }
    if (fabMode === 'stop') {
      onAbort?.()
      return
    }
    handleSend()
  }, [fabMode, handleExpandInput, handleSend, onAbort, onScrollToBottom])

  // ---- 单元素几何变形：输入框本体从圆角矩形「长」成药丸 ----
  //
  // 纯 CSS 过渡驱动 width / height / border-radius（同一条缓动），边框与背景全程
  // 依附在同一个元素上，不存在淡出再出现的切换。
  // 高度是内容驱动的 auto，CSS 无法在 auto 之间插值，所以把展开态高度也钉成
  // 「内容自然高度的像素值」，height 两端就都是确定值、可被 CSS 插值。
  //
  // 关键约束：外层 contentWrap 在收起态用 minHeight 钉住展开高度，composer 只在
  // 里面变形——这样 ChatPane 量到的输入区总高不变，virtualizer 的 bottomPadding
  // 不动，消息列表不会随每一帧的高度变化重排（那是卡顿的主要来源）。
  //
  // 几何过渡只在「收起/展开翻转」期间打开（data-morphing）：平时输入增高需要即时
  // 响应，不能被 480ms 过渡拖住。
  const expandedContentRef = useRef<HTMLDivElement>(null)
  const prevCollapsedRef = useRef(isCollapsed)
  const morphTimerRef = useRef<number | null>(null)
  // 展开态内容的真实宽度，每个展开 commit 记录一次。收起那一帧 DOM 已切到
  // absolute（会收缩到内容宽），当场量不准，所以必须用上一次展开态记下的值。
  const expandedWidthRef = useRef(0)
  // 翻转期间保持 true：外层 contentWrap 用 minHeight 钉住展开高度，composer 只在
  // 里面变形，ChatPane 量到的输入区总高恒定 → virtualizer bottomPadding 不动，
  // 消息列表不会随每一帧的高度变化重排。
  const [isMorphing, setIsMorphing] = useState(false)
  // 收起变形期间把展开内容冻在展开宽度上，避免逐帧收窄导致工具栏 reflow。
  const [morphContentWidth, setMorphContentWidth] = useState(0)
  // 本组件当前是否持有 chatMorph 的降载占用（引用计数），卸载时据此释放。
  const morphClaimRef = useRef(false)
  // 变形世代：每次翻转 +1。收尾信号（transitionend / 兜底定时器）入队时带上
  // 世代号，回来时与 ref 比对，不符即丢弃——防止「收起刚结束就立刻展开」时，
  // 旧过渡入队的 rAF 或旧定时器在新动画刚启动时摘掉 data-morphing（几何瞬跳）。
  // state 镜像用于让过渡监听器随世代重建，closure 不持有过期世代。
  const morphGenerationRef = useRef(0)
  const [morphGeneration, setMorphGeneration] = useState(0)

  useEffect(
    () => () => {
      if (morphTimerRef.current !== null) window.clearTimeout(morphTimerRef.current)
      if (morphClaimRef.current) {
        morphClaimRef.current = false
        setChatMorphing(false)
      }
    },
    [],
  )

  const syncBoxHeight = useCallback(() => {
    const el = inputContainerRef.current
    if (!el) return
    let target: number
    if (isCollapsed) {
      target = COLLAPSED_BOX_HEIGHT
    } else {
      const natural = expandedContentRef.current?.offsetHeight ?? 0
      if (natural <= 0) return
      target = natural + 2 // 上下各 1px 边框
    }
    if (Math.abs(el.offsetHeight - target) > 0.5) el.style.height = `${target}px`
  }, [isCollapsed, inputContainerRef])

  // 变形收尾：摘掉 data-morphing 会把 width/height/border-radius 从 transition
  // 列表里移除。若在几何过渡真正跑完之前摘，正在进行的过渡会被取消、几何直接
  // 瞬跳到终点——表现就是「收起动画没走完」。所以收尾以 transitionend 为准，
  // 定时器只作兜底（几何值没变、没有过渡事件时用）。
  // expectedGeneration 见 morphGenerationRef：只接受当前世代的收尾请求。
  // 收尾时顺带补一次 syncBoxHeight：翻转那一帧若量不到展开内容高度（元素刚切回
  // 文档流），高度会停在上一个态；这里在动画结束后自愈，避免输入框被 overflow
  // 裁成半截。
  const finishMorph = useCallback(
    (expectedGeneration: number) => {
      if (expectedGeneration !== morphGenerationRef.current) return
      if (morphTimerRef.current !== null) {
        window.clearTimeout(morphTimerRef.current)
        morphTimerRef.current = null
      }
      inputContainerRef.current?.removeAttribute('data-morphing')
      setIsMorphing(false)
      if (morphClaimRef.current) {
        morphClaimRef.current = false
        setChatMorphing(false)
      }
      syncBoxHeight()
    },
    [inputContainerRef, syncBoxHeight],
  )

  // 几何过渡结束信号：只听目标元素自身、且只认几何属性，避免 border-color /
  // background-color（360ms）或 transform（480ms）先结束时提前收尾。
  // 三个几何属性共享同一时长与缓动、通常在同一帧结束，用 rAF 合并成一次收尾，
  // 避免只等其中一个（先到者摘掉 data-morphing，其余属性被瞬跳）。
  useEffect(() => {
    if (!isMorphing) return
    const el = inputContainerRef.current
    if (!el) return
    // closure 绑定当前世代：监听器随 morphGeneration 重建，不会拿着过期世代
    // 去处理新过渡的事件（陈旧入队信号直接被 finishMorph 丢弃）。
    const generation = morphGeneration
    let finishFrame: number | null = null
    const scheduleFinish = () => {
      if (finishFrame !== null) cancelAnimationFrame(finishFrame)
      finishFrame = requestAnimationFrame(() => {
        finishFrame = null
        finishMorph(generation)
      })
    }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== el) return
      if (event.propertyName === 'width' || event.propertyName === 'height' || event.propertyName === 'border-radius') {
        scheduleFinish()
      }
    }
    el.addEventListener('transitionend', onTransitionEnd)
    return () => {
      if (finishFrame !== null) cancelAnimationFrame(finishFrame)
      el.removeEventListener('transitionend', onTransitionEnd)
    }
  }, [isMorphing, morphGeneration, finishMorph, inputContainerRef])

  useLayoutEffect(() => {
    const el = inputContainerRef.current
    const toggled = prevCollapsedRef.current !== isCollapsed
    prevCollapsedRef.current = isCollapsed

    // 展开态每个 commit 同步刷新一次内容宽度：收起那一帧 DOM 已切到 absolute，
    // 当场量不准，必须用展开态记下的值；ResizeObserver 是本帧之后才触发的，
    // 首次收起会拿不到，所以这里同步记一次兜底。
    if (!isCollapsed) {
      const inner = expandedContentRef.current
      if (inner && inner.offsetWidth > 0) expandedWidthRef.current = inner.offsetWidth
    }

    if (el && toggled) {
      // 收起方向：用展开态记下的内容宽度把内容冻住，否则容器逐帧收窄会把
      // 工具栏/textarea 一路 reflow，看起来就是不丝滑。
      if (isCollapsed) setMorphContentWidth(expandedWidthRef.current)
      // 新世代：上一世代的收尾信号（transitionend / 兜底定时器 / 已入队的 rAF）
      // 到此全部失效，防止它们在新过渡刚启动时提前摘掉 data-morphing。
      // ref 供 finishMorph 校验，state 驱动监听器重建（closure 不持过期世代）。
      morphGenerationRef.current += 1
      const generation = morphGenerationRef.current
      setMorphGeneration(generation)
      el.setAttribute('data-morphing', '')
      setIsMorphing(true)
      // 变形期间降载：通知虚拟列表降低 overscan，把主线程让给几何动画，
      // 减少快速滚动时的掉帧（毛玻璃由 [data-input-box][data-morphing] 就地关闭）。
      if (!morphClaimRef.current) {
        morphClaimRef.current = true
        setChatMorphing(true)
      }
      if (morphTimerRef.current !== null) window.clearTimeout(morphTimerRef.current)
      // 兜底：万一没有产生 transitionend（几何值恰好没变、或环境不派发过渡事件），
      // 也必须收尾，否则 data-morphing 永久挂着。时长取得比过渡明显长，
      // 保证正常情况下是 transitionend 先到、不会在动画中途被定时器截断。
      morphTimerRef.current = window.setTimeout(() => {
        morphTimerRef.current = null
        finishMorph(generation)
      }, MORPH_FALLBACK_MS)
    }

    // 收起态几何（宽度 / 圆角）与 data-morphing 在同一帧写入：保证宽度过渡先
    // armed 再改值。若交给 CSS [data-collapsed]，属性在 render 阶段就挂上、而
    // data-morphing 到 layout effect 才挂，中间任何一次布局读取触发样式重算时，
    // 宽度会在过渡尚未打开时被定型，表现为横向瞬间收窄、纵向才走动画。展开态清掉
    // 内联值，回到 CSS 的 width:100%。
    if (el) {
      if (isCollapsed) {
        el.style.width = `${COLLAPSED_BOX_WIDTH}px`
        el.style.borderRadius = `${COLLAPSED_BOX_RADIUS}px`
      } else {
        el.style.width = ''
        el.style.borderRadius = ''
      }
    }

    syncBoxHeight()
  }, [isCollapsed, syncBoxHeight, finishMorph, text, attachments.length, inputContainerMaxHeight])

  // 展开态内容变化（增高、变宽、附件、工具栏）时同步容器高度，并记录内容宽度，
  // 供收起时把内容冻住。
  useEffect(() => {
    const inner = expandedContentRef.current
    if (!inner || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (prevCollapsedRef.current) return
      if (inner.offsetWidth > 0) expandedWidthRef.current = inner.offsetWidth
      syncBoxHeight()
    })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [syncBoxHeight])

  const contentMaxHeight =
    topAccessory && composerPaneHeight > 0 ? Math.max(composerMaxHeight, composerPaneHeight - 96) : composerMaxHeight
  const collapsedHeight = Math.min(expandedHeightRef.current, composerMaxHeight)

  return (
    <div className="w-full">
      <div
        className={`mx-auto chat-content-width-transition ${getContentPaddingClass(isCompact)} ${
          isCollapsed ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
        style={{ ...chatContentMaxWidthStyle, paddingBottom: bottomDockPadding }}
      >
        <div
          ref={contentWrapRef}
          data-input-surface
          onPointerDown={handleContainerPointerDown}
          className="relative flex flex-col justify-end gap-2"
          style={{
            // 翻转全程（isMorphing）用固定 height 钉住展开高度：composer 在里面变形、
            // FloatingActions 进出文档流都不会改变外层盒子高度 → ChatPane 量到的
            // inputBoxHeight 恒定 → virtualizer bottomPadding 不动 → 消息列表不重排
            // （卡顿根因）。用 height 而非 minHeight，是因为收起瞬间 FA 回到文档流会把
            // 内容撑高，minHeight 挡不住。超出部分向上溢出，正好让 FA 浮在药丸上方。
            ...(isMorphing && collapsedHeight > 0
              ? { height: collapsedHeight }
              : isCollapsed && collapsedHeight > 0
                ? { minHeight: collapsedHeight }
                : {}),
            maxHeight: contentMaxHeight,
            // 收起态视觉下移；transform 与几何用同一条缓动，展开时平滑归零。
            transform: isCollapsed ? collapsedVisualOffset : 'none',
            transition: 'transform 480ms var(--motion-popup-easing)',
          }}
        >
          {/* 输入框底部不透明遮罩 + 顶部柔和渐隐：
              不透明底从顶部 26px 圆角切点以下开始铺设，顶部渐隐向下覆盖圆角弧度并向上延伸（共 56px），
              让滚过的消息在圆角处平滑消融，不再在左右上圆角切线处出现生硬横线。 */}
          {!hideFooter && (
            <>
              <div
                aria-hidden
                data-input-backdrop
                className={`pointer-events-none absolute inset-x-0 top-[26px] bottom-0 z-0 bg-background ${
                  isCollapsed ? 'opacity-0' : 'opacity-100'
                }`}
                style={{ transition: 'opacity 480ms var(--motion-popup-easing)' }}
              />
              <div
                aria-hidden
                data-input-fade
                className={`pointer-events-none absolute inset-x-0 -top-[30px] h-[56px] z-0 bg-gradient-to-t from-background via-background/85 to-transparent ${
                  isCollapsed ? 'opacity-0' : 'opacity-100'
                }`}
                style={{ transition: 'opacity 480ms var(--motion-popup-easing)' }}
              />
            </>
          )}
          {/* FloatingActions —
              展开态：absolute 定位在内容区上方，不占文档流，避免显隐变化影响高度导致滚动抖动
              收起态：正常文档流，紧贴变形后的药丸上方
              始终同一 DOM 节点，切换时 FloatingActions 不 remount，避免入场动画闪烁。 */}
          <div
            data-floating-actions
            className={
              isCollapsed
                ? 'relative z-20 flex justify-center pb-2'
                : 'absolute bottom-full left-0 right-0 z-20 flex justify-center pb-2 pointer-events-none'
            }
          >
            <div className={isCollapsed ? undefined : 'pointer-events-auto'}>
              <FloatingActions
                canRedo={canRedo}
                revertSteps={revertSteps}
                onRedo={onRedo}
                onRedoAll={onRedoAll}
                editTransactionPhase={editTransaction?.phase}
                editTransactionError={editTransaction?.lastError}
                onRetryUndo={onRetryUndo}
                onCancelUndo={onCancelUndo}
                collapsedPermission={collapsedPermission}
                collapsedQuestion={collapsedQuestion}
                showScrollToBottom={!isAtBottom && !isCollapsed && !isDockOverlayActive && !mentionOpen && !slashOpen}
                onScrollToBottom={onScrollToBottom}
                heavyContent={heavyContent}
              />
            </div>
          </div>

          {/* Wrapper — 菜单与输入卡片是兄弟节点（不在其内部），避免父级 backdrop-filter
              成为子级 backdrop-filter 的包含块而让模糊采样错位。
              收起态只做视觉隐藏，不能卸载输入区，否则移动端虚拟键盘会随焦点元素销毁而关闭。
              变形主体是容器本身（见下方 [data-input-box]），这里只负责菜单定位。 */}
          <div className="relative z-30 flex min-h-0 flex-col">
            {/* @ Mention Menu 与 / Slash Command Menu 同处托盘内部，见下方 */}
            {/* 大文本粘贴处理选择 */}
            <LargeTextPasteDialog
              isOpen={pendingLargePaste !== null}
              charCount={pendingLargePaste?.length ?? 0}
              onClose={() => setPendingLargePaste(null)}
              onAttach={remember => {
                const value = pendingLargePaste
                setPendingLargePaste(null)
                if (remember) largeTextPasteStore.setBehavior('attach')
                if (value !== null) void applyLargePasteAsAttachment(value)
              }}
              onInline={remember => {
                const value = pendingLargePaste
                setPendingLargePaste(null)
                if (remember) largeTextPasteStore.setBehavior('inline')
                if (value !== null) insertInlineText(value)
              }}
            />

            {/* Input Container + FAB：FAB 锚点宽度跟随输入框（132 ↔ 整列），
                FAB 是锚点的子节点，因此 right 相对输入框右缘解析——
                收起时挂在药丸右侧，展开时滑到输入框右下角。 */}
            {/* 菜单与托盘是兄弟节点，共享同一父容器宽度：
                此前菜单嵌在托盘内部、用 `left/right: -1` 去凑托盘外框，
                但绝对定位与文档流元素对小数宽度的舍入方式不同（实测差 0.4px），
                靠调像素永远对不齐。现在两者都由父容器的同一套布局算出宽度，
                不再需要任何偏移量。 */}
            <div className="relative">
              {/* / Slash Command Menu */}
              <SlashCommandMenu
                ref={slashMenuRef}
                isOpen={slashOpen}
                query={slashQuery}
                rootPath={rootPath}
                serverId={serverId}
                onSelect={handleSlashSelect}
                onClose={handleSlashClose}
                showUploadAttachment={supportsAnyFile}
                onUploadAttachment={handleUploadAttachment}
              />
              {useBrowserFileInput && supportsAnyFile && (
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={acceptString}
                  multiple
                  className="hidden"
                  onChange={e => {
                    void handleFilesSelected(Array.from(e.target.files ?? []))
                    e.currentTarget.value = ''
                  }}
                />
              )}

              {/* @ Mention Menu */}
              <MentionMenu
                ref={mentionMenuRef}
                isOpen={mentionOpen}
                query={mentionQuery}
                agents={agents}
                rootPath={rootPath}
                excludeValues={excludeValues}
                onSelect={handleMentionSelect}
                onNavigate={updateMentionQuery}
                onClose={handleMentionClose}
              />

              {/* 停靠浮层（提问框 / 权限框）：与 SlashCommandMenu / MentionMenu 完全同构的进出场与圆角融合动画，
                  从输入框顶边向上无缝延伸，绝不挤占 composerMaxHeight。 */}
              {shouldRenderDockOverlay && dockOverlay && !slashOpen && !mentionOpen && (
                <div
                  className={`absolute inset-x-0 bottom-full -mb-px z-40 rounded-t-composer-tray border border-b-0 border-edge-muted bg-sidebar p-1 pb-0.5 overflow-hidden ${
                    dockOverlayVisible ? 'rounded-b-none' : 'rounded-b-composer-tray'
                  }`}
                  style={{
                    opacity: dockOverlayVisible ? 1 : 0,
                    transform: dockOverlayVisible ? 'translateY(0px)' : 'translateY(8px)',
                    pointerEvents: isDockOverlayActive ? 'auto' : 'none',
                    transition: dockOverlayVisible
                      ? 'opacity 180ms var(--motion-popup-easing), transform 180ms var(--motion-popup-easing), border-radius 180ms var(--motion-popup-easing)'
                      : 'opacity 120ms cubic-bezier(0.4, 0, 1, 1), transform 120ms cubic-bezier(0.4, 0, 1, 1), border-radius 120ms cubic-bezier(0.4, 0, 1, 1)',
                  }}
                >
                  {dockOverlay}
                </div>
              )}

              {/* 双层嵌套托盘式输入框（桌面端与移动端统一）：
                  外层柔和托盘（rounded-composer-tray, p-1, bg-sidebar）包裹顶部上下文槽位与内层输入卡片（rounded-composer 22px）。
                  交界融合时用 border-t-transparent 替代 border-t-0（避免 1px 高度跳动），
                  并让顶部圆角 26px ↔ 0px 与浮层进出场同步 180ms 过渡，消除瞬间切直角的突兀感。 */}
              <div
                data-input-tray=""
                data-tray-hidden={isCollapsed || isMorphing ? '' : undefined}
                className={`relative flex min-h-0 flex-col p-1 border transition-[border-radius,border-color,background-color] duration-[180ms] ease-[var(--motion-popup-easing)] ${
                  isCollapsed || isMorphing
                    ? 'rounded-composer-tray border-transparent bg-transparent'
                    : `bg-sidebar border-edge-muted ${
                        slashOpen || mentionOpen || isDockOverlayActive
                          ? 'rounded-t-none rounded-b-composer-tray border-t-transparent'
                          : 'rounded-composer-tray'
                      }`
                }`}
              >
                {/* 托盘顶部上下文槽位（欢迎页项目选择 / 排队中提示 / 收起态提问与权限条）：
                  使用 grid-template-rows 0fr ↔ 1fr 平滑展开收起，避免显隐瞬间托盘高度硬跳。 */}
                <div
                  ref={topAccessoryRef}
                  data-top-accessory-slot=""
                  className="grid min-h-0 transition-[grid-template-rows,opacity] duration-[220ms] ease-[var(--motion-popup-easing)]"
                  style={{
                    gridTemplateRows:
                      topAccessory && !isCollapsed && !slashOpen && !mentionOpen && !isDockOverlayActive
                        ? '1fr'
                        : '0fr',
                    opacity: topAccessory && !isCollapsed && !slashOpen && !mentionOpen && !isDockOverlayActive ? 1 : 0,
                    pointerEvents:
                      topAccessory && !isCollapsed && !slashOpen && !mentionOpen && !isDockOverlayActive
                        ? 'auto'
                        : 'none',
                  }}
                >
                  <div
                    data-top-accessory=""
                    className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain custom-scrollbar"
                  >
                    {topAccessory && (
                      <div className="empty:hidden flex flex-col items-start gap-1.5 pb-1.5">{topAccessory}</div>
                    )}
                  </div>
                </div>

                <div className="relative shrink-0">
                  <div className="chat-fab-anchor" data-collapsed={isCollapsed}>
                    <ChatFab
                      collapsed={isCollapsed}
                      mode={fabMode}
                      sending={isSubmitting}
                      disabled={fabDisabled}
                      onClick={handleFabClick}
                    />
                  </div>
                  <div
                    ref={inputContainerRef}
                    data-input-box
                    data-collapsed={isCollapsed ? '' : undefined}
                    data-pane-id={paneId}
                    onClick={isCollapsed ? handleExpandInput : undefined}
                    data-haptic={isCollapsed ? 'light' : undefined}
                    onPointerDown={handleContainerPointerDown}
                    onDragEnter={handleDragEnter}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    className={`bg-input rounded-composer relative overflow-hidden focus-within:outline-none transition-[border-color,box-shadow,background-color] duration-150 ${
                      isCollapsed ? 'pointer-events-auto active:bg-selected shadow-raised' : 'shadow-inset-highlight'
                    } ${
                      isDragging || isInternalFileDragging
                        ? 'border border-accent-brand ring-2 ring-accent-brand/25'
                        : isStreaming
                          ? 'border border-accent-brand/45 shadow-accent-inset'
                          : 'border border-input-border/90 hover:border-input-border-hover focus-within:border-input-border-hover focus-within:shadow-raised'
                    }`}
                    style={{ maxHeight: isCollapsed ? undefined : inputContainerMaxHeight }}
                  >
                    {/* Drop overlay */}
                    {(isDragging || isInternalFileDragging) && (
                      <div className="absolute inset-0 z-50 rounded-composer bg-accent-main-100/5 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
                        <span className="text-ui-base text-accent-main-100 font-medium">
                          {t('inputBox.dropFilesHere')}
                        </span>
                      </div>
                    )}

                    {/* 收起态内容层：固定尺寸 + 居中，绝对定位不参与尺寸变化，只切 opacity。
                  收起时立即淡入（与展开层的淡出交叉），展开时快速淡出。 */}
                    <div
                      aria-hidden={!isCollapsed || undefined}
                      className={`absolute inset-0 flex items-center justify-center gap-1.5 text-text-300 pointer-events-none transition-opacity ${
                        isCollapsed ? 'opacity-100 duration-200' : 'opacity-0 duration-[120ms]'
                      }`}
                    >
                      <ArrowUpIcon size={14} />
                      <span className="text-ui-sm whitespace-nowrap">{t('inputActions.reply')}</span>
                    </div>

                    {/* 展开态内容层：收起时绝对定位 + 冻结展开宽度 + 居中，容器收缩时由
                  overflow-hidden 把文字裁掉，同时淡出——不参与尺寸变化，因此不会逐帧
                  重排，也不会突然消失。展开时等容器长完（delay）再浮现。 */}
                    <div
                      ref={expandedContentRef}
                      aria-hidden={isCollapsed || undefined}
                      inert={isCollapsed || undefined}
                      className={`transition-opacity ${
                        isCollapsed
                          ? 'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-0 pointer-events-none duration-[180ms]'
                          : 'relative opacity-100 delay-[220ms] duration-200'
                      }`}
                      style={
                        isMorphing && isCollapsed && morphContentWidth > 0
                          ? { width: `${morphContentWidth}px`, contain: 'layout style' }
                          : undefined
                      }
                    >
                      <div className="overflow-hidden">
                        {/* Attachments Preview - 显示在输入框上方 */}
                        <div
                          ref={attachmentSectionRef}
                          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
                            attachments.length > 0 ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                          }`}
                        >
                          <div className="overflow-hidden">
                            <div
                              className={
                                attachments.length > 0
                                  ? isCompact
                                    ? 'px-3.5 pt-3 pb-2.5 border-b border-edge-muted/70'
                                    : 'px-4 pt-3 pb-2.5 border-b border-edge-muted/70'
                                  : isCompact
                                    ? 'px-3.5'
                                    : 'px-4'
                              }
                            >
                              <div className="relative">
                                <div
                                  ref={attachmentRailRef}
                                  onScroll={syncAttachmentRailState}
                                  onWheel={handleAttachmentRailWheel}
                                  className="overflow-x-auto overflow-y-hidden overscroll-x-contain no-scrollbar touch-pan-x"
                                  style={{ WebkitOverflowScrolling: 'touch' }}
                                >
                                  <AttachmentPreview
                                    attachments={attachments}
                                    onRemove={handleRemoveAttachment}
                                    variant="rail"
                                    className={isSubmitting ? 'pr-4 pointer-events-none opacity-70' : 'pr-4'}
                                  />
                                </div>

                                {attachmentsOverflowing && showAttachmentLeftFade && (
                                  <div className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-input to-transparent" />
                                )}

                                {attachmentsOverflowing && showAttachmentRightFade && (
                                  <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-input to-transparent" />
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {quoteSources.length > 0 && (
                          <div
                            ref={quoteSectionRef}
                            className={`${isCompact ? 'px-3.5' : 'px-4'} pt-3`}
                            data-quote-sources=""
                          >
                            <div className="flex max-h-28 flex-col gap-1 overflow-y-auto custom-scrollbar">
                              {quoteSources.map(item => (
                                <div
                                  key={item.id}
                                  className="flex items-center gap-1 rounded-lg border border-edge-muted/70 bg-bg-000/50 py-1 pl-2 pr-1"
                                >
                                  <button
                                    type="button"
                                    onClick={() => onScrollToMessage?.(item.messageId)}
                                    title={t('quoteSource.jump')}
                                    aria-label={t('quoteSource.jump')}
                                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-text-400 transition-colors hover:text-text-200"
                                  >
                                    <MessageSquareIcon size={12} className="shrink-0 text-text-400" />
                                    <span className="shrink-0 text-ui-xs font-medium text-text-300">
                                      {t('quoteSource.fromLabel').replace('{{role}}', quoteRoleLabel(item.role))}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-ui-xs text-text-500">
                                      {item.preview}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    data-compact
                                    onClick={() => removeQuoteSource(item.id)}
                                    title={t('quoteSource.remove')}
                                    aria-label={t('quoteSource.remove')}
                                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-hover hover:text-text-100 active:bg-selected"
                                  >
                                    <CloseIcon size={12} />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Text Input - 简单的 textarea，直接显示文本 */}
                        <div className="relative pt-3 pb-1.5">
                          <textarea
                            ref={textareaRef}
                            data-testid="composer-input"
                            value={text}
                            onChange={handleChange}
                            onKeyDown={handleKeyDown}
                            onCompositionStart={handleCompositionStart}
                            onCompositionEnd={handleCompositionEnd}
                            onPaste={handlePaste}
                            onScroll={handleScroll}
                            onFocus={handleFocus}
                            onBlur={handleBlur}
                            disabled={inputDisabled}
                            enterKeyHint={enterSends ? 'send' : 'enter'}
                            autoCapitalize="sentences"
                            placeholder={placeholder}
                            className={`w-full resize-none focus:outline-none focus:ring-0 bg-transparent text-text-100 placeholder:text-text-400 custom-scrollbar ${isCompact ? 'px-3.5' : 'px-4'}`}
                            style={{
                              ...TEXT_STYLE,
                              minHeight: '24px',
                              maxHeight: textareaMaxHeight,
                            }}
                            rows={1}
                          />
                          {showPromptSuggestion && (
                            <div
                              data-testid="composer-prompt-suggestion"
                              aria-hidden="true"
                              title={suggestionText}
                              className={`pointer-events-none absolute inset-x-0 top-3 flex items-center gap-2 ${
                                isCompact ? 'px-3.5' : 'px-4'
                              }`}
                            >
                              <span
                                className="min-w-0 flex-1 truncate text-text-400/80"
                                style={{ ...TEXT_STYLE, whiteSpace: 'nowrap' }}
                              >
                                {suggestionText}
                              </span>
                              {!preferTouchUi && (
                                <kbd className="inline-flex h-5 shrink-0 items-center rounded border border-edge-muted/80 bg-bg-000/50 px-1.5 text-ui-xs text-text-400">
                                  Tab
                                </kbd>
                              )}
                            </div>
                          )}
                          {showResumeOverlay && (
                            <span
                              className={`pointer-events-none absolute top-3 flex items-center gap-1 text-text-400 ${
                                isCompact ? 'right-3.5' : 'right-4'
                              }`}
                              style={TEXT_STYLE}
                              role="status"
                              aria-live="polite"
                            >
                              {resumeStatus === 'refreshing' ? (
                                <Spinner size="xs" tone="current" variant="ring" />
                              ) : (
                                <CheckIcon size={11} className="text-success-100" />
                              )}
                              <span>{resumeLabel}</span>
                            </span>
                          )}
                        </div>

                        {/* Bottom Bar -> InputToolbar */}
                        <div ref={toolbarRef}>
                          <InputToolbar
                            variants={variants}
                            selectedVariant={selectedVariant}
                            onVariantChange={onVariantChange}
                            isSending={isSubmitting}
                            models={models}
                            selectedModelKey={selectedModelKey}
                            onModelChange={onModelChange}
                            modelsLoading={modelsLoading}
                            modelsError={modelsError}
                            allModelsHidden={allModelsHidden}
                            onShowAllModels={onShowAllModels}
                            onModelMenuOpenChange={setModelMenuOpen}
                            onRequestModels={onRefreshModels}
                            inputContainerRef={inputContainerRef}
                            modelSelectorRef={modelSelectorRef}
                            showContextRing={!!sessionId && !hideFooter}
                            contextLimit={contextLimit}
                            modelOutputLimit={modelOutputLimit}
                            showPlanMode={showPlanMode}
                            planMode={planMode}
                            planModeArmed={planModeArmed}
                            onTogglePlanMode={onTogglePlanMode}
                            serverId={serverId}
                            harnessOptions={harnessOptions}
                            onHarnessChange={onHarnessChange}
                            slashMenuOpen={slashOpen}
                            onToggleSlashMenu={handleToggleSlashMenu}
                            onCompact={onCommand ? () => void onCommand('/compact') : undefined}
                            compactDisabled={inputDisabled || isStreaming}
                            showPermissionManager={showPermissionManager}
                            permissionManagerOpen={permissionManagerOpen}
                            permissionMode={permissionMode}
                            onTogglePermissionManager={onTogglePermissionManager}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer: 常驻 DOM，收起用 hidden。避免 isCollapsed 抖一下时卸载整行（自动放行/免责声明闪烁）。
            布局高度恒为 h-8（不随信息栏显隐变化）——它是底部缓冲不变量的一半，
            收起/展开总高必须相等，否则 inputBoxHeight 跳变、消息区跟着跳。
            信息栏内容本身按设置/欢迎态条件渲染：
            - 欢迎态（hideFooter）：空会话没有 token/任务统计；
            - 设置项 showInputStatusBar 关闭（默认）：用户不想看这条信息栏。 */}
        <div
          ref={footerRef}
          data-input-footer
          onPointerDown={handleContainerPointerDown}
          className={`h-8 ${isCollapsed ? 'hidden' : 'flex items-center justify-center'} bg-background`}
          aria-hidden={isCollapsed || undefined}
        >
          {!hideFooter && showInputStatusBar && (
            <InputFooter
              paneId={paneId}
              sessionId={sessionId}
              inputContainerRef={inputContainerRef}
              fields={inputStatusBarFields}
              sessionStatsFieldsDesktop={sessionStatsFieldsDesktop}
              sessionStatsFieldsMobile={sessionStatsFieldsMobile}
            />
          )}
        </div>
      </div>
    </div>
  )
}

// ============================================
// Export with memo for performance optimization
// ============================================

export const InputBox = memo(InputBoxComponent)
