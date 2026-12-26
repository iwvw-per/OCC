import { useCallback, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { THEME_SWITCH_DISABLE_MS } from '../constants'
import { themeStore, type ColorMode } from '../store/themeStore'
import type { StepFinishDisplay, CustomCSSSnippet } from '../store/themeStore'
import type { StepDetail, StepDetailPresetId } from '../features/message/stepDetail'
import type {
  ReasoningDisplayMode,
  DiffStyle,
  ToolCardStyle,
  CompletedAtFormat,
  ExternalFileDropMode,
} from '../store/themeStore'

// 保持向后兼容的类型别名
export type ThemeMode = ColorMode

export function useTheme() {
  // 订阅 themeStore 变化
  const state = useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot)

  const resolvedTheme = themeStore.getResolvedMode()

  // ---- Color Mode (日夜模式) ----

  const setTheme = useCallback((newMode: ThemeMode) => {
    themeStore.setColorMode(newMode)
  }, [])

  const toggleTheme = useCallback(() => {
    const current = themeStore.colorMode
    if (current === 'system') themeStore.setColorMode('dark')
    else if (current === 'dark') themeStore.setColorMode('light')
    else themeStore.setColorMode('system')
  }, [])

  const setThemeWithAnimation = useCallback((newMode: ThemeMode, event?: React.MouseEvent) => {
    if (!document.startViewTransition || !event || themeStore.reducedMotion) {
      themeStore.setColorMode(newMode)
      return
    }

    const x = event.clientX
    const y = event.clientY
    const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))

    const root = document.documentElement
    root.setAttribute('data-theme-transition', 'off')

    const transition = document.startViewTransition(() => {
      flushSync(() => {
        themeStore.setColorMode(newMode)
      })
    })

    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`],
          },
          {
            duration: 380,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        )
      })
      .finally(() => {
        setTimeout(() => {
          root.removeAttribute('data-theme-transition')
        }, THEME_SWITCH_DISABLE_MS)
      })
  }, [])

  // ---- Theme Preset (主题风格) ----

  const setPreset = useCallback((presetId: string) => {
    themeStore.setPreset(presetId)
  }, [])

  const setPresetWithAnimation = useCallback((presetId: string, event?: React.MouseEvent) => {
    if (!document.startViewTransition || !event) {
      themeStore.setPreset(presetId)
      return
    }

    const x = event.clientX
    const y = event.clientY
    const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))

    const root = document.documentElement
    root.setAttribute('data-theme-transition', 'off')

    const transition = document.startViewTransition(() => {
      flushSync(() => {
        themeStore.setPreset(presetId)
      })
    })

    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`],
          },
          {
            duration: 380,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        )
      })
      .finally(() => {
        setTimeout(() => {
          root.removeAttribute('data-theme-transition')
        }, THEME_SWITCH_DISABLE_MS)
      })
  }, [])

  // ---- Custom CSS ----

  const setCustomCSS = useCallback((css: string) => {
    themeStore.setCustomCSS(css)
  }, [])

  const saveCustomCSSSnippet = useCallback((name: string, css: string) => {
    return themeStore.saveCustomCSSSnippet(name, css)
  }, [])

  const updateCustomCSSSnippet = useCallback((id: string, updates: Partial<Pick<CustomCSSSnippet, 'name' | 'css'>>) => {
    themeStore.updateCustomCSSSnippet(id, updates)
  }, [])

  const deleteCustomCSSSnippet = useCallback((id: string) => {
    themeStore.deleteCustomCSSSnippet(id)
  }, [])

  const applyCustomCSSSnippet = useCallback((id: string) => {
    themeStore.applyCustomCSSSnippet(id)
  }, [])

  const clearActiveCustomCSSSnippet = useCallback(() => {
    themeStore.clearActiveCustomCSSSnippet()
  }, [])

  // ---- Collapse User Messages ----

  const setCollapseUserMessages = useCallback((enabled: boolean) => {
    themeStore.setCollapseUserMessages(enabled)
  }, [])

  const setRenderUserMarkdown = useCallback((enabled: boolean) => {
    themeStore.setRenderUserMarkdown(enabled)
  }, [])

  // ---- Step Finish Display ----

  const setStepFinishDisplay = useCallback((display: Partial<StepFinishDisplay>) => {
    themeStore.setStepFinishDisplay(display)
  }, [])

  const setCompletedAtFormat = useCallback((format: CompletedAtFormat) => {
    themeStore.setCompletedAtFormat(format)
  }, [])

  // ---- Reasoning Display Mode ----

  const setReasoningDisplayMode = useCallback((mode: ReasoningDisplayMode) => {
    themeStore.setReasoningDisplayMode(mode)
  }, [])

  // ---- Diff Style ----

  const setDiffStyle = useCallback((style: DiffStyle) => {
    themeStore.setDiffStyle(style)
  }, [])

  // ---- Descriptive Tool Steps ----

  const setDescriptiveToolSteps = useCallback((enabled: boolean) => {
    themeStore.setDescriptiveToolSteps(enabled)
  }, [])

  // ---- Inline Tool Requests ----

  const setInlineToolRequests = useCallback((enabled: boolean) => {
    themeStore.setInlineToolRequests(enabled)
  }, [])

  // ---- Code Word Wrap ----

  const setCodeWordWrap = useCallback((enabled: boolean) => {
    themeStore.setCodeWordWrap(enabled)
  }, [])

  // ---- Font Scale ----

  const setUIFontScale = useCallback((scale: number) => {
    themeStore.setUIFontScale(scale)
  }, [])

  const setCodeFontScale = useCallback((scale: number) => {
    themeStore.setCodeFontScale(scale)
  }, [])

  // ---- Tool Card Style ----

  const setToolCardStyle = useCallback((style: ToolCardStyle) => {
    themeStore.setToolCardStyle(style)
  }, [])

  // ---- Immersive Mode ----

  const setImmersiveMode = useCallback((enabled: boolean) => {
    themeStore.setImmersiveMode(enabled)
  }, [])

  const setManualTerminalTitles = useCallback((enabled: boolean) => {
    themeStore.setManualTerminalTitles(enabled)
  }, [])

  const setExternalFileDropMode = useCallback((mode: ExternalFileDropMode) => {
    themeStore.setExternalFileDropMode(mode)
  }, [])

  const setOutlineCurrentHighlight = useCallback((enabled: boolean) => {
    themeStore.setOutlineCurrentHighlight(enabled)
  }, [])

  const setActionsOnLatestAssistantOnly = useCallback((enabled: boolean) => {
    themeStore.setActionsOnLatestAssistantOnly(enabled)
  }, [])

  const setCollapsedInputDock = useCallback((enabled: boolean) => {
    themeStore.setCollapsedInputDock(enabled)
  }, [])

  const setShowInputStatusBar = useCallback((enabled: boolean) => {
    themeStore.setShowInputStatusBar(enabled)
  }, [])

  const setProcessCollapseEnabled = useCallback((enabled: boolean) => {
    themeStore.setProcessCollapseEnabled(enabled)
  }, [])

  const setStepDetail = useCallback((detail: StepDetail) => {
    themeStore.setStepDetail(detail)
  }, [])

  const setStepDetailPreset = useCallback((presetId: StepDetailPresetId) => {
    themeStore.setStepDetailPreset(presetId)
  }, [])

  const setCodeBlockThemeLight = useCallback((id: string) => {
    themeStore.setCodeBlockThemeLight(id)
  }, [])

  const setCodeBlockThemeDark = useCallback((id: string) => {
    themeStore.setCodeBlockThemeDark(id)
  }, [])

  return {
    // 日夜模式（向后兼容）
    mode: state.colorMode,
    resolvedTheme,
    isDark: resolvedTheme === 'dark',
    setTheme,
    toggleTheme,
    setThemeWithAnimation,

    // 主题风格
    presetId: state.presetId,
    setPreset,
    setPresetWithAnimation,
    availablePresets: themeStore.getAvailablePresets(),

    // 自定义 CSS
    customCSS: state.customCSS,
    setCustomCSS,
    customCSSSnippets: state.customCSSSnippets,
    activeCustomCSSSnippetId: state.activeCustomCSSSnippetId,
    saveCustomCSSSnippet,
    updateCustomCSSSnippet,
    deleteCustomCSSSnippet,
    applyCustomCSSSnippet,
    clearActiveCustomCSSSnippet,

    // 折叠长用户消息
    collapseUserMessages: state.collapseUserMessages,
    setCollapseUserMessages,
    renderUserMarkdown: state.renderUserMarkdown,
    setRenderUserMarkdown,

    // step-finish 信息栏显示
    stepFinishDisplay: state.stepFinishDisplay,
    setStepFinishDisplay,
    completedAtFormat: state.completedAtFormat,
    setCompletedAtFormat,

    // 思考内容显示样式
    reasoningDisplayMode: state.reasoningDisplayMode,
    setReasoningDisplayMode,

    // 对话内容列宽度偏好（null = 自适应）
    chatContentWidth: state.chatContentWidth,
    setChatContentWidth: themeStore.setChatContentWidth.bind(themeStore),
    resetChatContentWidth: themeStore.resetChatContentWidth.bind(themeStore),

    // Diff 行标记风格
    diffStyle: state.diffStyle,
    setDiffStyle,

    // 带工具描述的 steps 摘要
    descriptiveToolSteps: state.descriptiveToolSteps,
    setDescriptiveToolSteps,

    // 工具内嵌权限/提问
    inlineToolRequests: state.inlineToolRequests,
    setInlineToolRequests,

    // 代码块 / diff 自动换行
    codeWordWrap: state.codeWordWrap,
    setCodeWordWrap,

    // 界面字号偏移
    uiFontScale: state.uiFontScale,
    setUIFontScale,

    // 代码 / diff / 终端字号偏移
    codeFontScale: state.codeFontScale,
    setCodeFontScale,

    // 工具输出渲染风格
    toolCardStyle: state.toolCardStyle,
    setToolCardStyle,

    // 沉浸模式
    immersiveMode: state.immersiveMode,
    setImmersiveMode,

    // 内嵌权限精简模式
    compactInlinePermission: state.compactInlinePermission,
    setCompactInlinePermission: useCallback((enabled: boolean) => {
      themeStore.setCompactInlinePermission(enabled)
    }, []),

    // 毛玻璃效果
    glassEffect: state.glassEffect,
    setGlassEffect: useCallback((enabled: boolean) => {
      themeStore.setGlassEffect(enabled)
    }, []),

    // 界面对比度
    contrastMode: state.contrastMode,
    setContrastMode: useCallback((mode: 'default' | 'high') => {
      themeStore.setContrastMode(mode)
    }, []),

    // 减少动态效果
    reducedMotion: state.reducedMotion,
    setReducedMotion: useCallback((enabled: boolean) => {
      themeStore.setReducedMotion(enabled)
    }, []),

    // 终端标签标题模式
    manualTerminalTitles: state.manualTerminalTitles,
    setManualTerminalTitles,

    // 外部文件拖拽模式
    externalFileDropMode: state.externalFileDropMode,
    setExternalFileDropMode,

    // 对话历史导航当前位置高亮
    outlineCurrentHighlight: state.outlineCurrentHighlight,
    setOutlineCurrentHighlight,

    // 连续助手消息仅在末尾显示分叉/复制
    actionsOnLatestAssistantOnly: state.actionsOnLatestAssistantOnly,
    setActionsOnLatestAssistantOnly,

    // 输入框上滚收起为胶囊（移动端与桌面端共用）
    collapsedInputDock: state.collapsedInputDock,
    setCollapsedInputDock,

    // 输入框下方信息栏
    showInputStatusBar: state.showInputStatusBar,
    setShowInputStatusBar,
    inputStatusBarFields: state.inputStatusBarFields,
    setInputStatusBarFields: themeStore.setInputStatusBarFields.bind(themeStore),
    sessionStatsFieldsDesktop: state.sessionStatsFieldsDesktop,
    setSessionStatsFieldsDesktop: themeStore.setSessionStatsFieldsDesktop.bind(themeStore),
    sessionStatsFieldsMobile: state.sessionStatsFieldsMobile,
    setSessionStatsFieldsMobile: themeStore.setSessionStatsFieldsMobile.bind(themeStore),

    // 过程折叠 & 步骤展示分级
    processCollapseEnabled: state.processCollapseEnabled,
    setProcessCollapseEnabled,
    stepDetail: state.stepDetail,
    setStepDetail,
    setStepDetailPreset,

    // 代码块主题（Shiki）
    codeBlockThemeLight: state.codeBlockThemeLight,
    codeBlockThemeDark: state.codeBlockThemeDark,
    setCodeBlockThemeLight,
    setCodeBlockThemeDark,
  }
}
