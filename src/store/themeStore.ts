/**
 * 主题状态管理 Store
 *
 * 管理：
 * - 主题风格选择（内置预设）
 * - 日夜模式（system / light / dark）
 * - 自定义 CSS 覆盖（可用于覆盖字体等）
 * - CSS 变量注入
 */

import { getThemePreset, themeColorsToCSSVars, builtinThemes, DEFAULT_THEME_ID } from '../themes'
import type { ThemePreset, ThemeColors } from '../themes'
import {
  DEFAULT_CODE_BLOCK_THEME_DARK,
  DEFAULT_CODE_BLOCK_THEME_LIGHT,
  normalizeCodeBlockTheme,
} from '../lib/codeBlockThemes'
import {
  cloneStepDetail,
  DEFAULT_STEP_DETAIL,
  normalizeStepDetail,
  serializeStepDetailKey,
  STEP_DETAIL_PRESETS,
  type StepDetail,
  type StepDetailPresetId,
} from '../features/message/stepDetail'
import { resetUiDisclosureByPrefixes } from '../utils/uiDisclosureState'

// ============================================
// Color Conversion Utility
// ============================================

/**
 * 将浏览器 getComputedStyle 返回的任意格式颜色字符串转为 #RRGGBB 十六进制
 *
 * 现代 Chromium WebView 可能返回多种格式：
 * - rgb(29, 36, 50)   — 逗号分隔
 * - rgb(29 36 50)     — 空格分隔 (CSS Color Level 4)
 * - color(srgb 0.11 0.14 0.20) — sRGB 函数
 * - oklch(...)        — OKLab 色彩空间
 *
 * 利用 Canvas 2D 做万能转换，让浏览器自己解析任何合法 CSS 颜色
 */
function computedColorToHex(cssColor: string): string | null {
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = cssColor
    // ctx.fillStyle 会被浏览器标准化为 #rrggbb 或 rgba(...) 格式
    const normalized = ctx.fillStyle
    if (normalized.startsWith('#')) return normalized
    // 如果返回 rgba/rgb 格式，提取数值转 hex
    const match = normalized.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
    if (match) {
      const r = parseInt(match[1], 10)
      const g = parseInt(match[2], 10)
      const b = parseInt(match[3], 10)
      return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
    }
    return null
  } catch {
    return null
  }
}

// ============================================
// Types
// ============================================

export type ColorMode = 'system' | 'light' | 'dark'
/** 界面对比度模式：default = 默认，high = 强烈（增强文字、边框与面板层次对比） */
export type ContrastMode = 'default' | 'high'

export interface CustomCSSSnippet {
  id: string
  name: string
  css: string
  createdAt: number
  updatedAt: number
}

/** step-finish 信息栏各项显示开关 */
export interface StepFinishDisplay {
  /** 仅在用户回合末尾的最新 step 显示完成信息；中间 assistant / step 不显示 */
  latestOnly: boolean
  tokens: boolean
  cache: boolean
  cost: boolean
  duration: boolean
  turnDuration: boolean
  agent: boolean
  model: boolean
  completedAt: boolean
}

export type CompletedAtFormat = 'time' | 'dateTime'

export type ReasoningDisplayMode = 'capsule' | 'italic' | 'markdown' | 'ticker' | 'block'

const REASONING_DISPLAY_MODES: readonly ReasoningDisplayMode[] = ['capsule', 'italic', 'markdown', 'ticker', 'block']

function normalizeReasoningDisplayMode(value: string | null | undefined): ReasoningDisplayMode {
  return REASONING_DISPLAY_MODES.includes(value as ReasoningDisplayMode)
    ? (value as ReasoningDisplayMode)
    : DEFAULT_REASONING_DISPLAY_MODE
}

export type ExternalFileDropMode = 'upload-first' | 'mention'

/**
 * 字号偏移范围：-2 ~ +4（相对于基准值的 px 偏移）
 * 0 = 基准值（index.css 中定义的默认值）
 */
export const FONT_SCALE_MIN = -2
export const FONT_SCALE_MAX = 4

function clampFontScale(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(Math.max(FONT_SCALE_MIN, Math.min(FONT_SCALE_MAX, n)))
}

/** Diff 行标记风格：markers = 传统 +/- 符号, changeBars = 行号左侧彩色竖条 */
export type DiffStyle = 'markers' | 'changeBars'

const DEFAULT_STEP_FINISH_DISPLAY: StepFinishDisplay = {
  latestOnly: true,
  tokens: true,
  cache: true,
  cost: true,
  duration: true,
  turnDuration: true,
  agent: false,
  model: false,
  completedAt: false,
}

const DEFAULT_COMPLETED_AT_FORMAT: CompletedAtFormat = 'time'

const DEFAULT_REASONING_DISPLAY_MODE: ReasoningDisplayMode = 'markdown'
const DEFAULT_RENDER_USER_MARKDOWN = false
const DEFAULT_DIFF_STYLE: DiffStyle = 'markers'
const DEFAULT_DESCRIPTIVE_TOOL_STEPS = true
const DEFAULT_INLINE_TOOL_REQUESTS = true
const DEFAULT_CODE_WORD_WRAP = false
const DEFAULT_UI_FONT_SCALE = 0
const DEFAULT_CODE_FONT_SCALE = 0

/** 工具输出渲染风格：classic = 经典（input+output 分离），compact = 精简（只展示 output，header 更矮） */
export type ToolCardStyle = 'classic' | 'compact'
const DEFAULT_TOOL_CARD_STYLE: ToolCardStyle = 'compact'
const DEFAULT_IMMERSIVE_MODE = true
const DEFAULT_COMPACT_INLINE_PERMISSION = true
const DEFAULT_GLASS_EFFECT = true
const DEFAULT_CONTRAST_MODE: ContrastMode = 'default'
const DEFAULT_REDUCED_MOTION = false
const DEFAULT_MANUAL_TERMINAL_TITLES = false
const DEFAULT_EXTERNAL_FILE_DROP_MODE: ExternalFileDropMode = 'upload-first'
const DEFAULT_OUTLINE_CURRENT_HIGHLIGHT = true
/** 连续助手消息时，仅在回合末尾显示分叉/复制按钮 */
const DEFAULT_ACTIONS_ON_LATEST_ASSISTANT_ONLY = true
/** 输入框上滚是否收起为胶囊（移动端与桌面端共用同一开关） */
const DEFAULT_COLLAPSED_INPUT_DOCK = true
/** 输入框下方信息栏（自动放行 / 会话统计 / 任务进度）默认隐藏 */
const DEFAULT_SHOW_INPUT_STATUS_BAR = false

/** 会话统计指标项（模型用时、工具用时、TTFT、TPS、缓存命中率、输出 token） */
export interface SessionStatsDisplayFields {
  /** 模型用时 */
  modelTime: boolean
  /** 工具调用用时 */
  toolTime: boolean
  /** 首 token 平均（TTFT） */
  ttft: boolean
  /** 输出速度（TPS） */
  tps: boolean
  /** 缓存命中率 */
  cacheHit: boolean
  /** 输出 token */
  outputTokens: boolean
}

export const DEFAULT_SESSION_STATS_FIELDS_DESKTOP: SessionStatsDisplayFields = {
  modelTime: false,
  toolTime: false,
  ttft: false,
  tps: true,
  cacheHit: false,
  outputTokens: false,
}

export const DEFAULT_SESSION_STATS_FIELDS_MOBILE: SessionStatsDisplayFields = {
  modelTime: false,
  toolTime: false,
  ttft: false,
  tps: true,
  cacheHit: false,
  outputTokens: false,
}

function parseSessionStatsDisplayFields(raw: unknown, fallback: SessionStatsDisplayFields): SessionStatsDisplayFields {
  if (!raw || typeof raw !== 'object') return { ...fallback }
  const parsed = raw as Partial<SessionStatsDisplayFields>
  return {
    modelTime: typeof parsed.modelTime === 'boolean' ? parsed.modelTime : fallback.modelTime,
    toolTime: typeof parsed.toolTime === 'boolean' ? parsed.toolTime : fallback.toolTime,
    ttft: typeof parsed.ttft === 'boolean' ? parsed.ttft : fallback.ttft,
    tps: typeof parsed.tps === 'boolean' ? parsed.tps : fallback.tps,
    cacheHit: typeof parsed.cacheHit === 'boolean' ? parsed.cacheHit : fallback.cacheHit,
    outputTokens: typeof parsed.outputTokens === 'boolean' ? parsed.outputTokens : fallback.outputTokens,
  }
}

function readSessionStatsFields(key: string, fallback: SessionStatsDisplayFields): SessionStatsDisplayFields {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { ...fallback }
    return parseSessionStatsDisplayFields(JSON.parse(raw), fallback)
  } catch {
    return { ...fallback }
  }
}

/** 读取信息栏字段配置；损坏或缺失时回落默认（三项全开） */
function readInputStatusBarFields(): InputStatusBarFields {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_INPUT_STATUS_BAR_FIELDS)
    if (!raw) return { ...DEFAULT_INPUT_STATUS_BAR_FIELDS }
    const parsed = JSON.parse(raw) as Partial<InputStatusBarFields> | null
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_INPUT_STATUS_BAR_FIELDS }
    return {
      autoApprove: typeof parsed.autoApprove === 'boolean' ? parsed.autoApprove : true,
      sessionStats: typeof parsed.sessionStats === 'boolean' ? parsed.sessionStats : true,
      taskProgress: typeof parsed.taskProgress === 'boolean' ? parsed.taskProgress : true,
    }
  } catch {
    return { ...DEFAULT_INPUT_STATUS_BAR_FIELDS }
  }
}

/**
 * 输入框信息栏展示哪些内容。
 *
 * 三项各自独立：用户可能只想看 TPS、不想看任务进度（或反之）。
 * 默认与旧行为一致（三项全开），避免升级后信息栏突然变空。
 */
export interface InputStatusBarFields {
  /** 自动放行（Full Auto）三态按钮 */
  autoApprove: boolean
  /** 会话统计：TPS 角标 + 点击弹出的累计指标 */
  sessionStats: boolean
  /** 任务进度：待办圆环 + 当前任务名（移动端只显示圆环与计数） */
  taskProgress: boolean
}

const DEFAULT_INPUT_STATUS_BAR_FIELDS: InputStatusBarFields = {
  autoApprove: true,
  sessionStats: true,
  taskProgress: true,
}
/**
 * 过程折叠：按用户消息把中间过程收成计时折叠块。
 *
 * 默认开启：思考与工具调用默认收进「已处理」折叠块，只留正文，避免长会话被
 * 中间过程淹没。用户可在设置里关掉（关掉后思考/工具平铺）。
 */
const DEFAULT_PROCESS_COLLAPSE_ENABLED = true

export interface ThemeState {
  /** 当前选中的主题风格 ID */
  presetId: string
  /** 日夜模式 */
  colorMode: ColorMode
  /** 用户自定义 CSS（覆盖 CSS 变量） */
  customCSS: string
  /** 已保存的自定义 CSS 方案 */
  customCSSSnippets: CustomCSSSnippet[]
  /** 当前选中的已保存方案 ID；仅用于切换/保存，不直接决定渲染 */
  activeCustomCSSSnippetId: string | null
  /** 是否自动折叠长用户消息 */
  collapseUserMessages: boolean
  /** 是否将用户消息渲染为 Markdown */
  renderUserMarkdown: boolean
  /** step-finish 信息栏显示开关 */
  stepFinishDisplay: StepFinishDisplay
  /** 完成时刻显示格式 */
  completedAtFormat: CompletedAtFormat
  /** 思考内容展示样式 */
  reasoningDisplayMode: ReasoningDisplayMode
  /** 对话内容列宽度偏好（px）；null 表示按列宽自适应 */
  chatContentWidth: number | null
  /** Diff 行标记风格 */
  diffStyle: DiffStyle
  /** 是否启用带工具描述的 steps 摘要 */
  descriptiveToolSteps: boolean
  /** 是否在工具下方内嵌权限/提问请求 */
  inlineToolRequests: boolean
  /** 代码块/diff 自动换行 */
  codeWordWrap: boolean
  /** UI 字号偏移 (px)，0 = 基准 */
  uiFontScale: number
  /** 代码 / diff / 终端字号偏移 (px)，0 = 基准 */
  codeFontScale: number
  /** 工具输出渲染风格 */
  toolCardStyle: ToolCardStyle
  /** 沉浸模式 */
  immersiveMode: boolean
  /** 内嵌权限精简模式：ToolBody 有内容时只显示操作按钮 */
  compactInlinePermission: boolean
  /** 毛玻璃效果开关（backdrop-filter blur） */
  glassEffect: boolean
  /** 界面对比度模式（default / high） */
  contrastMode: ContrastMode
  /** 减少动态效果：关闭界面动画与过渡 */
  reducedMotion: boolean
  /** 终端标签是否改为手动命名模式 */
  manualTerminalTitles: boolean
  /** 外部文件拖入输入框时的处理方式 */
  externalFileDropMode: ExternalFileDropMode
  /** 是否在对话历史导航中高亮当前对话位置 */
  outlineCurrentHighlight: boolean
  /** 连续助手消息时，仅在回合末尾显示分叉/复制按钮 */
  actionsOnLatestAssistantOnly: boolean
  /** 是否启用输入框上滚收起为胶囊（移动端与桌面端共用） */
  collapsedInputDock: boolean
  /** 是否显示输入框下方的信息栏（自动放行 / 会话统计 / 任务进度） */
  showInputStatusBar: boolean
  /** 信息栏里具体展示哪几项（三项独立开关） */
  inputStatusBarFields: InputStatusBarFields
  /** 桌面端底部会话统计展示哪些指标项 */
  sessionStatsFieldsDesktop: SessionStatsDisplayFields
  /** 移动端底部会话统计展示哪些指标项 */
  sessionStatsFieldsMobile: SessionStatsDisplayFields
  /** 过程折叠：用户发送后显示 Working 计时，结束后收成折叠块，最终回答留在外面 */
  processCollapseEnabled: boolean
  /** 对话步骤展示分级配置（预设或按类别自定义） */
  stepDetail: StepDetail
  /** 代码块语法高亮主题（亮色模式），Shiki theme id */
  codeBlockThemeLight: string
  /** 代码块语法高亮主题（暗色模式），Shiki theme id */
  codeBlockThemeDark: string
}

export type ThemeBackup = ThemeState

// ============================================
// Storage Keys
// ============================================

const STORAGE_KEY_PRESET = 'theme-preset'
const STORAGE_KEY_THEME_MIGRATED = 'theme-default-migrated'
const LEGACY_STORAGE_KEY_THEME_MIGRATED = 'theme-zai-migrated'
const STORAGE_KEY_COLOR_MODE = 'theme-mode'
const STORAGE_KEY_CUSTOM_CSS = 'theme-custom-css'
const STORAGE_KEY_CUSTOM_CSS_SNIPPETS = 'theme-custom-css-snippets'
const STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID = 'theme-active-custom-css-snippet-id'
const STORAGE_KEY_COLLAPSE_USER_MESSAGES = 'collapse-user-messages'
const STORAGE_KEY_RENDER_USER_MARKDOWN = 'render-user-markdown'
const STORAGE_KEY_STEP_FINISH_DISPLAY = 'step-finish-display'
const STORAGE_KEY_COMPLETED_AT_FORMAT = 'completed-at-format'
const STORAGE_KEY_REASONING_DISPLAY_MODE = 'reasoning-display-mode'
const STORAGE_KEY_CHAT_CONTENT_WIDTH = 'chat-content-width'
const STORAGE_KEY_DIFF_STYLE = 'diff-style'
const STORAGE_KEY_DESCRIPTIVE_TOOL_STEPS = 'descriptive-tool-steps'
const STORAGE_KEY_INLINE_TOOL_REQUESTS = 'inline-tool-requests'
const STORAGE_KEY_CODE_WORD_WRAP = 'code-word-wrap'
const STORAGE_KEY_FONT_SCALE = 'font-scale'
const STORAGE_KEY_CODE_FONT_SCALE = 'code-font-scale'
const STORAGE_KEY_TOOL_CARD_STYLE = 'tool-card-style'
const STORAGE_KEY_IMMERSIVE_MODE = 'immersive-mode'
const STORAGE_KEY_COMPACT_INLINE_PERMISSION = 'compact-inline-permission'
const STORAGE_KEY_GLASS_EFFECT = 'glass-effect'
const STORAGE_KEY_CONTRAST_MODE = 'contrast-mode'
const STORAGE_KEY_REDUCED_MOTION = 'reduced-motion'
const STORAGE_KEY_MANUAL_TERMINAL_TITLES = 'manual-terminal-titles'
const STORAGE_KEY_EXTERNAL_FILE_DROP_MODE = 'external-file-drop-mode'
const STORAGE_KEY_OUTLINE_CURRENT_HIGHLIGHT = 'outline-current-highlight'
const STORAGE_KEY_ACTIONS_ON_LATEST_ASSISTANT_ONLY = 'actions-on-latest-assistant-only'
// 键名保留历史的 'desktop-collapsed-input-dock' 字符串：它同时被 preferencesSync
// 的同步白名单和本地持久化引用，改名会让已保存的偏好与云同步失联。
const STORAGE_KEY_COLLAPSED_INPUT_DOCK = 'desktop-collapsed-input-dock'
const STORAGE_KEY_SHOW_INPUT_STATUS_BAR = 'show-input-status-bar'
const STORAGE_KEY_INPUT_STATUS_BAR_FIELDS = 'input-status-bar-fields'
const STORAGE_KEY_SESSION_STATS_FIELDS_DESKTOP = 'session-stats-fields-desktop'
const STORAGE_KEY_SESSION_STATS_FIELDS_MOBILE = 'session-stats-fields-mobile'
const STORAGE_KEY_PROCESS_COLLAPSE_ENABLED = 'process-collapse-enabled'
const STORAGE_KEY_STEP_DETAIL = 'opencode-step-detail'
const STORAGE_KEY_CODE_BLOCK_THEME_LIGHT = 'code-block-theme-light'
const STORAGE_KEY_CODE_BLOCK_THEME_DARK = 'code-block-theme-dark'

// ============================================
// DOM Style Element IDs
// ============================================

const STYLE_ID_THEME = 'opencode-theme-vars'
const STYLE_ID_FONT_SCALE = 'opencode-font-scale'
const STYLE_ID_CUSTOM = 'opencode-custom-css'

function parseCustomCSSSnippets(raw: string | null): CustomCSSSnippet[] {
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed.filter(
      (item): item is CustomCSSSnippet =>
        item &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.css === 'string' &&
        typeof item.createdAt === 'number' &&
        typeof item.updatedAt === 'number',
    )
  } catch {
    return []
  }
}

// ============================================
// Store Implementation
// ============================================

class ThemeStore {
  private state: ThemeState
  private listeners = new Set<() => void>()

  constructor() {
    this.state = this.readStateFromStorage()
  }

  /**
   * 从 localStorage 读取全部可持久化偏好,组装出完整状态。
   *
   * 构造与「偏好同步拉取后的重读」共用同一段逻辑,保证两条路径口径一致。
   */
  private readStateFromStorage(): ThemeState {
    // 一次性迁移:旧默认 eucalyptus → 新默认 default；同时把旧 id 'zai' 归一为 'default'。
    // 只影响「没存过主题」或「仍停在旧默认」的用户;主动选过其它主题的保持不变。
    let savedPreset = localStorage.getItem(STORAGE_KEY_PRESET) || DEFAULT_THEME_ID
    const hasMigratedBefore =
      !!localStorage.getItem(STORAGE_KEY_THEME_MIGRATED) || !!localStorage.getItem(LEGACY_STORAGE_KEY_THEME_MIGRATED)
    if (!hasMigratedBefore) {
      if (!localStorage.getItem(STORAGE_KEY_PRESET) || savedPreset === 'eucalyptus') {
        savedPreset = DEFAULT_THEME_ID
        localStorage.setItem(STORAGE_KEY_PRESET, savedPreset)
      }
      localStorage.setItem(STORAGE_KEY_THEME_MIGRATED, '1')
    }
    if (savedPreset === 'zai') {
      savedPreset = DEFAULT_THEME_ID
      localStorage.setItem(STORAGE_KEY_PRESET, DEFAULT_THEME_ID)
    }
    const normalizedPreset = getThemePreset(savedPreset)?.id ?? DEFAULT_THEME_ID
    const savedMode = (localStorage.getItem(STORAGE_KEY_COLOR_MODE) as ColorMode) || 'system'
    const savedCSS = localStorage.getItem(STORAGE_KEY_CUSTOM_CSS) || ''
    const customCSSSnippets = parseCustomCSSSnippets(localStorage.getItem(STORAGE_KEY_CUSTOM_CSS_SNIPPETS))
    const savedActiveCustomCSSSnippetId = localStorage.getItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID)
    const activeCustomCSSSnippetId = customCSSSnippets.some(item => item.id === savedActiveCustomCSSSnippetId)
      ? savedActiveCustomCSSSnippetId
      : null
    const savedCollapse = localStorage.getItem(STORAGE_KEY_COLLAPSE_USER_MESSAGES)
    const collapseUserMessages = savedCollapse === null ? true : savedCollapse === 'true'
    const savedRenderUserMarkdown = localStorage.getItem(STORAGE_KEY_RENDER_USER_MARKDOWN)
    const renderUserMarkdown =
      savedRenderUserMarkdown === null ? DEFAULT_RENDER_USER_MARKDOWN : savedRenderUserMarkdown === 'true'
    const savedReasoningDisplay = localStorage.getItem(STORAGE_KEY_REASONING_DISPLAY_MODE)
    const reasoningDisplayMode: ReasoningDisplayMode = normalizeReasoningDisplayMode(savedReasoningDisplay)

    let stepFinishDisplay = DEFAULT_STEP_FINISH_DISPLAY
    try {
      const saved = localStorage.getItem(STORAGE_KEY_STEP_FINISH_DISPLAY)
      if (saved) stepFinishDisplay = { ...DEFAULT_STEP_FINISH_DISPLAY, ...JSON.parse(saved) }
    } catch {
      /* ignore */
    }

    const savedCompletedAtFormat = localStorage.getItem(STORAGE_KEY_COMPLETED_AT_FORMAT)
    const completedAtFormat: CompletedAtFormat =
      savedCompletedAtFormat === 'dateTime' ? 'dateTime' : DEFAULT_COMPLETED_AT_FORMAT

    const savedChatContentWidthRaw = localStorage.getItem(STORAGE_KEY_CHAT_CONTENT_WIDTH)
    const savedChatContentWidthValue = savedChatContentWidthRaw === null ? NaN : Number(savedChatContentWidthRaw)
    const chatContentWidth =
      Number.isFinite(savedChatContentWidthValue) && savedChatContentWidthValue > 0 ? savedChatContentWidthValue : null
    const savedDiffStyle = localStorage.getItem(STORAGE_KEY_DIFF_STYLE) as DiffStyle | null
    const diffStyle: DiffStyle = savedDiffStyle === 'changeBars' ? 'changeBars' : DEFAULT_DIFF_STYLE

    const savedDescriptiveToolSteps = localStorage.getItem(STORAGE_KEY_DESCRIPTIVE_TOOL_STEPS)
    const descriptiveToolSteps =
      savedDescriptiveToolSteps === null ? DEFAULT_DESCRIPTIVE_TOOL_STEPS : savedDescriptiveToolSteps === 'true'

    const savedInlineToolRequests = localStorage.getItem(STORAGE_KEY_INLINE_TOOL_REQUESTS)
    const inlineToolRequests =
      savedInlineToolRequests === null ? DEFAULT_INLINE_TOOL_REQUESTS : savedInlineToolRequests === 'true'

    const savedCodeWordWrap = localStorage.getItem(STORAGE_KEY_CODE_WORD_WRAP)
    const codeWordWrap = savedCodeWordWrap === 'true' ? true : DEFAULT_CODE_WORD_WRAP

    const savedFontScale = localStorage.getItem(STORAGE_KEY_FONT_SCALE)
    const uiFontScale = savedFontScale !== null ? clampFontScale(Number(savedFontScale)) : DEFAULT_UI_FONT_SCALE

    const savedCodeFontScale = localStorage.getItem(STORAGE_KEY_CODE_FONT_SCALE)
    const codeFontScale =
      savedCodeFontScale !== null ? clampFontScale(Number(savedCodeFontScale)) : DEFAULT_CODE_FONT_SCALE

    const savedToolCardStyle = localStorage.getItem(STORAGE_KEY_TOOL_CARD_STYLE) as ToolCardStyle | null
    const toolCardStyle: ToolCardStyle =
      savedToolCardStyle === 'classic' || savedToolCardStyle === 'compact'
        ? savedToolCardStyle
        : DEFAULT_TOOL_CARD_STYLE

    const savedImmersiveMode = localStorage.getItem(STORAGE_KEY_IMMERSIVE_MODE)
    const immersiveMode = savedImmersiveMode === null ? DEFAULT_IMMERSIVE_MODE : savedImmersiveMode === 'true'

    const savedCompactInlinePermission = localStorage.getItem(STORAGE_KEY_COMPACT_INLINE_PERMISSION)
    const compactInlinePermission =
      savedCompactInlinePermission === null
        ? DEFAULT_COMPACT_INLINE_PERMISSION
        : savedCompactInlinePermission === 'true'

    const savedGlassEffect = localStorage.getItem(STORAGE_KEY_GLASS_EFFECT)
    const glassEffect = savedGlassEffect === null ? DEFAULT_GLASS_EFFECT : savedGlassEffect === 'true'

    const savedContrastMode = localStorage.getItem(STORAGE_KEY_CONTRAST_MODE)
    const contrastMode: ContrastMode = savedContrastMode === 'high' ? 'high' : DEFAULT_CONTRAST_MODE

    const savedReducedMotion = localStorage.getItem(STORAGE_KEY_REDUCED_MOTION)
    const reducedMotion =
      savedReducedMotion === null ? DEFAULT_REDUCED_MOTION : savedReducedMotion === 'true'

    const savedManualTerminalTitles = localStorage.getItem(STORAGE_KEY_MANUAL_TERMINAL_TITLES)
    const manualTerminalTitles =
      savedManualTerminalTitles === null ? DEFAULT_MANUAL_TERMINAL_TITLES : savedManualTerminalTitles === 'true'

    const savedExternalFileDropMode = localStorage.getItem(STORAGE_KEY_EXTERNAL_FILE_DROP_MODE)
    const externalFileDropMode: ExternalFileDropMode =
      savedExternalFileDropMode === 'mention' ? 'mention' : DEFAULT_EXTERNAL_FILE_DROP_MODE

    const savedOutlineCurrentHighlight = localStorage.getItem(STORAGE_KEY_OUTLINE_CURRENT_HIGHLIGHT)
    const outlineCurrentHighlight =
      savedOutlineCurrentHighlight === null
        ? DEFAULT_OUTLINE_CURRENT_HIGHLIGHT
        : savedOutlineCurrentHighlight === 'true'

    const savedActionsOnLatestAssistantOnly = localStorage.getItem(STORAGE_KEY_ACTIONS_ON_LATEST_ASSISTANT_ONLY)
    const actionsOnLatestAssistantOnly =
      savedActionsOnLatestAssistantOnly === null
        ? DEFAULT_ACTIONS_ON_LATEST_ASSISTANT_ONLY
        : savedActionsOnLatestAssistantOnly === 'true'

    const savedCollapsedInputDock = localStorage.getItem(STORAGE_KEY_COLLAPSED_INPUT_DOCK)
    const collapsedInputDock =
      savedCollapsedInputDock === null ? DEFAULT_COLLAPSED_INPUT_DOCK : savedCollapsedInputDock === 'true'

    const savedShowInputStatusBar = localStorage.getItem(STORAGE_KEY_SHOW_INPUT_STATUS_BAR)
    const showInputStatusBar =
      savedShowInputStatusBar === null ? DEFAULT_SHOW_INPUT_STATUS_BAR : savedShowInputStatusBar === 'true'

    const inputStatusBarFields = readInputStatusBarFields()
    const sessionStatsFieldsDesktop = readSessionStatsFields(
      STORAGE_KEY_SESSION_STATS_FIELDS_DESKTOP,
      DEFAULT_SESSION_STATS_FIELDS_DESKTOP,
    )
    const sessionStatsFieldsMobile = readSessionStatsFields(
      STORAGE_KEY_SESSION_STATS_FIELDS_MOBILE,
      DEFAULT_SESSION_STATS_FIELDS_MOBILE,
    )

    const savedProcessCollapseEnabled = localStorage.getItem(STORAGE_KEY_PROCESS_COLLAPSE_ENABLED)
    const processCollapseEnabled =
      savedProcessCollapseEnabled === null ? DEFAULT_PROCESS_COLLAPSE_ENABLED : savedProcessCollapseEnabled === 'true'

    let stepDetail = cloneStepDetail(DEFAULT_STEP_DETAIL)
    const savedStepDetailRaw = localStorage.getItem(STORAGE_KEY_STEP_DETAIL)
    if (savedStepDetailRaw) {
      try {
        stepDetail = normalizeStepDetail(JSON.parse(savedStepDetailRaw))
      } catch {
        // 外部持久化损坏时回落默认
      }
    }

    const codeBlockThemeLight = normalizeCodeBlockTheme(
      localStorage.getItem(STORAGE_KEY_CODE_BLOCK_THEME_LIGHT) || DEFAULT_CODE_BLOCK_THEME_LIGHT,
      DEFAULT_CODE_BLOCK_THEME_LIGHT,
    )
    const codeBlockThemeDark = normalizeCodeBlockTheme(
      localStorage.getItem(STORAGE_KEY_CODE_BLOCK_THEME_DARK) || DEFAULT_CODE_BLOCK_THEME_DARK,
      DEFAULT_CODE_BLOCK_THEME_DARK,
    )

    return {
      presetId: normalizedPreset,
      colorMode: savedMode,
      customCSS: savedCSS,
      customCSSSnippets,
      activeCustomCSSSnippetId,
      collapseUserMessages,
      renderUserMarkdown,
      stepFinishDisplay,
      completedAtFormat,
      reasoningDisplayMode,
      chatContentWidth,
      diffStyle,
      descriptiveToolSteps,
      inlineToolRequests,
      codeWordWrap,
      uiFontScale,
      codeFontScale,
      toolCardStyle,
      immersiveMode,
      compactInlinePermission,
      glassEffect,
      contrastMode,
      reducedMotion,
      manualTerminalTitles,
      externalFileDropMode,
      outlineCurrentHighlight,
      actionsOnLatestAssistantOnly,
      collapsedInputDock,
      showInputStatusBar,
      inputStatusBarFields,
      sessionStatsFieldsDesktop,
      sessionStatsFieldsMobile,
      processCollapseEnabled,
      stepDetail,
      codeBlockThemeLight,
      codeBlockThemeDark,
    }
  }

  /**
   * 从 localStorage 重新读取受同步管理的偏好并重新应用。
   *
   * 偏好同步引擎在拉取到别的端的改动后直接写 localStorage(不经本 store),
   * 若不重读,UI 会停在旧快照上,表现为「同步了但没生效」。
   */
  reloadFromStorage() {
    this.state = this.readStateFromStorage()
    this.applyTheme()
    this.applyFontScale()
    this.applyGlassClass()
    this.applyContrastAttr()
    this.applyReducedMotionAttr()
    this.emit()
  }

  // ---- Getters ----

  getState(): ThemeState {
    return this.state
  }

  get presetId() {
    return this.state.presetId
  }
  get colorMode() {
    return this.state.colorMode
  }
  get customCSS() {
    return this.state.customCSS
  }
  get customCSSSnippets() {
    return this.state.customCSSSnippets
  }
  get activeCustomCSSSnippetId() {
    return this.state.activeCustomCSSSnippetId
  }
  get collapseUserMessages() {
    return this.state.collapseUserMessages
  }
  get renderUserMarkdown() {
    return this.state.renderUserMarkdown
  }
  get stepFinishDisplay() {
    return this.state.stepFinishDisplay
  }
  get completedAtFormat() {
    return this.state.completedAtFormat
  }
  get reasoningDisplayMode() {
    return this.state.reasoningDisplayMode
  }
  get chatContentWidth() {
    return this.state.chatContentWidth
  }
  get diffStyle() {
    return this.state.diffStyle
  }
  get descriptiveToolSteps() {
    return this.state.descriptiveToolSteps
  }
  get inlineToolRequests() {
    return this.state.inlineToolRequests
  }
  get codeWordWrap() {
    return this.state.codeWordWrap
  }
  get uiFontScale() {
    return this.state.uiFontScale
  }
  get codeFontScale() {
    return this.state.codeFontScale
  }
  get toolCardStyle() {
    return this.state.toolCardStyle
  }
  get immersiveMode() {
    return this.state.immersiveMode
  }
  get compactInlinePermission() {
    return this.state.compactInlinePermission
  }
  get glassEffect() {
    return this.state.glassEffect
  }

  get contrastMode(): ContrastMode {
    return this.state.contrastMode
  }
  get reducedMotion() {
    return this.state.reducedMotion
  }
  get manualTerminalTitles() {
    return this.state.manualTerminalTitles
  }
  get externalFileDropMode() {
    return this.state.externalFileDropMode
  }
  get outlineCurrentHighlight() {
    return this.state.outlineCurrentHighlight
  }

  get actionsOnLatestAssistantOnly() {
    return this.state.actionsOnLatestAssistantOnly
  }

  get collapsedInputDock() {
    return this.state.collapsedInputDock
  }

  get showInputStatusBar() {
    return this.state.showInputStatusBar
  }

  get inputStatusBarFields() {
    return this.state.inputStatusBarFields
  }

  /** 更新信息栏字段（部分更新）；全关时自动收起整条信息栏，避免留一条空白 */
  setInputStatusBarFields(fields: Partial<InputStatusBarFields>) {
    const next: InputStatusBarFields = { ...this.state.inputStatusBarFields, ...fields }
    const same =
      next.autoApprove === this.state.inputStatusBarFields.autoApprove &&
      next.sessionStats === this.state.inputStatusBarFields.sessionStats &&
      next.taskProgress === this.state.inputStatusBarFields.taskProgress
    if (same) return
    this.state = { ...this.state, inputStatusBarFields: next }
    localStorage.setItem(STORAGE_KEY_INPUT_STATUS_BAR_FIELDS, JSON.stringify(next))
    this.emit()
  }

  get sessionStatsFieldsDesktop() {
    return this.state.sessionStatsFieldsDesktop
  }

  get sessionStatsFieldsMobile() {
    return this.state.sessionStatsFieldsMobile
  }

  /** 更新桌面端底部会话统计指标展示项 */
  setSessionStatsFieldsDesktop(fields: Partial<SessionStatsDisplayFields>) {
    const next: SessionStatsDisplayFields = { ...this.state.sessionStatsFieldsDesktop, ...fields }
    const prev = this.state.sessionStatsFieldsDesktop
    const same =
      next.modelTime === prev.modelTime &&
      next.toolTime === prev.toolTime &&
      next.ttft === prev.ttft &&
      next.tps === prev.tps &&
      next.cacheHit === prev.cacheHit &&
      next.outputTokens === prev.outputTokens
    if (same) return
    this.state = { ...this.state, sessionStatsFieldsDesktop: next }
    localStorage.setItem(STORAGE_KEY_SESSION_STATS_FIELDS_DESKTOP, JSON.stringify(next))
    this.emit()
  }

  /** 更新移动端底部会话统计指标展示项 */
  setSessionStatsFieldsMobile(fields: Partial<SessionStatsDisplayFields>) {
    const next: SessionStatsDisplayFields = { ...this.state.sessionStatsFieldsMobile, ...fields }
    const prev = this.state.sessionStatsFieldsMobile
    const same =
      next.modelTime === prev.modelTime &&
      next.toolTime === prev.toolTime &&
      next.ttft === prev.ttft &&
      next.tps === prev.tps &&
      next.cacheHit === prev.cacheHit &&
      next.outputTokens === prev.outputTokens
    if (same) return
    this.state = { ...this.state, sessionStatsFieldsMobile: next }
    localStorage.setItem(STORAGE_KEY_SESSION_STATS_FIELDS_MOBILE, JSON.stringify(next))
    this.emit()
  }

  get processCollapseEnabled() {
    return this.state.processCollapseEnabled
  }

  get stepDetail() {
    return this.state.stepDetail
  }

  get codeBlockThemeLight() {
    return this.state.codeBlockThemeLight
  }

  get codeBlockThemeDark() {
    return this.state.codeBlockThemeDark
  }

  /** 获取当前主题预设（内置主题返回对象，自定义返回 undefined） */
  getPreset(): ThemePreset | undefined {
    return getThemePreset(this.state.presetId)
  }

  /** 获取所有可用主题列表 */
  getAvailablePresets(): { id: string; name: string; description: string }[] {
    return builtinThemes.map(t => ({
      id: t.id,
      name: t.name,
      description: t.description,
    }))
  }

  /** 解析实际生效的暗/亮模式 */
  getResolvedMode(): 'light' | 'dark' {
    if (this.state.colorMode === 'system') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    return this.state.colorMode
  }

  get isDark(): boolean {
    return this.getResolvedMode() === 'dark'
  }

  // ---- Mutations ----

  setPreset(id: string) {
    const canonicalId = getThemePreset(id)?.id ?? id
    if (this.state.presetId === canonicalId) return
    this.state = { ...this.state, presetId: canonicalId }
    localStorage.setItem(STORAGE_KEY_PRESET, canonicalId)
    this.applyTheme()
    this.emit()
  }

  setColorMode(mode: ColorMode) {
    if (this.state.colorMode === mode) return
    this.state = { ...this.state, colorMode: mode }
    localStorage.setItem(STORAGE_KEY_COLOR_MODE, mode)
    this.applyTheme()
    this.emit()
  }

  setCustomCSS(css: string) {
    this.state = { ...this.state, customCSS: css }
    localStorage.setItem(STORAGE_KEY_CUSTOM_CSS, css)
    this.applyCustomCSS()
    this.emit()
  }

  saveCustomCSSSnippet(name: string, css: string): CustomCSSSnippet {
    const now = Date.now()
    const snippet: CustomCSSSnippet = {
      id: `css-${now}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      css,
      createdAt: now,
      updatedAt: now,
    }

    const customCSSSnippets = [...this.state.customCSSSnippets, snippet]
    this.state = { ...this.state, customCSSSnippets, activeCustomCSSSnippetId: snippet.id }
    this.persistCustomCSSSnippets(customCSSSnippets)
    localStorage.setItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID, snippet.id)
    this.emit()
    return snippet
  }

  updateCustomCSSSnippet(id: string, updates: Partial<Pick<CustomCSSSnippet, 'name' | 'css'>>) {
    const customCSSSnippets = this.state.customCSSSnippets.map(item =>
      item.id === id ? { ...item, ...updates, updatedAt: Date.now() } : item,
    )

    this.state = { ...this.state, customCSSSnippets }
    this.persistCustomCSSSnippets(customCSSSnippets)
    this.emit()
  }

  deleteCustomCSSSnippet(id: string) {
    const customCSSSnippets = this.state.customCSSSnippets.filter(item => item.id !== id)
    const activeCustomCSSSnippetId =
      this.state.activeCustomCSSSnippetId === id ? null : this.state.activeCustomCSSSnippetId

    this.state = { ...this.state, customCSSSnippets, activeCustomCSSSnippetId }
    this.persistCustomCSSSnippets(customCSSSnippets)

    if (activeCustomCSSSnippetId) {
      localStorage.setItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID, activeCustomCSSSnippetId)
    } else {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID)
    }

    this.emit()
  }

  applyCustomCSSSnippet(id: string) {
    const snippet = this.state.customCSSSnippets.find(item => item.id === id)
    if (!snippet) return

    this.state = {
      ...this.state,
      customCSS: snippet.css,
      activeCustomCSSSnippetId: id,
    }

    localStorage.setItem(STORAGE_KEY_CUSTOM_CSS, snippet.css)
    localStorage.setItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID, id)
    this.applyCustomCSS()
    this.emit()
  }

  clearActiveCustomCSSSnippet() {
    if (this.state.activeCustomCSSSnippetId === null) return
    this.state = { ...this.state, activeCustomCSSSnippetId: null }
    localStorage.removeItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID)
    this.emit()
  }

  setCollapseUserMessages(enabled: boolean) {
    if (this.state.collapseUserMessages === enabled) return
    this.state = { ...this.state, collapseUserMessages: enabled }
    localStorage.setItem(STORAGE_KEY_COLLAPSE_USER_MESSAGES, String(enabled))
    this.emit()
  }

  setRenderUserMarkdown(enabled: boolean) {
    if (this.state.renderUserMarkdown === enabled) return
    this.state = { ...this.state, renderUserMarkdown: enabled }
    localStorage.setItem(STORAGE_KEY_RENDER_USER_MARKDOWN, String(enabled))
    this.emit()
  }

  setStepFinishDisplay(display: Partial<StepFinishDisplay>) {
    const next = { ...this.state.stepFinishDisplay, ...display }
    this.state = { ...this.state, stepFinishDisplay: next }
    localStorage.setItem(STORAGE_KEY_STEP_FINISH_DISPLAY, JSON.stringify(next))
    this.emit()
  }

  setCompletedAtFormat(format: CompletedAtFormat) {
    if (this.state.completedAtFormat === format) return
    this.state = { ...this.state, completedAtFormat: format }
    localStorage.setItem(STORAGE_KEY_COMPLETED_AT_FORMAT, format)
    this.emit()
  }

  setReasoningDisplayMode(mode: ReasoningDisplayMode) {
    if (this.state.reasoningDisplayMode === mode) return
    this.state = { ...this.state, reasoningDisplayMode: mode }
    localStorage.setItem(STORAGE_KEY_REASONING_DISPLAY_MODE, mode)
    this.emit()
  }

  setChatContentWidth(width: number | null) {
    if (this.state.chatContentWidth === width) return
    this.state = { ...this.state, chatContentWidth: width }
    if (width === null) {
      localStorage.removeItem(STORAGE_KEY_CHAT_CONTENT_WIDTH)
    } else {
      localStorage.setItem(STORAGE_KEY_CHAT_CONTENT_WIDTH, String(width))
    }
    this.emit()
  }

  resetChatContentWidth() {
    this.setChatContentWidth(null)
  }

  setDiffStyle(style: DiffStyle) {
    if (this.state.diffStyle === style) return
    this.state = { ...this.state, diffStyle: style }
    localStorage.setItem(STORAGE_KEY_DIFF_STYLE, style)
    this.emit()
  }

  setDescriptiveToolSteps(enabled: boolean) {
    if (this.state.descriptiveToolSteps === enabled) return
    this.state = { ...this.state, descriptiveToolSteps: enabled }
    localStorage.setItem(STORAGE_KEY_DESCRIPTIVE_TOOL_STEPS, String(enabled))
    this.emit()
  }

  setInlineToolRequests(enabled: boolean) {
    if (this.state.inlineToolRequests === enabled) return
    this.state = { ...this.state, inlineToolRequests: enabled }
    localStorage.setItem(STORAGE_KEY_INLINE_TOOL_REQUESTS, String(enabled))
    this.emit()
  }

  setCodeWordWrap(enabled: boolean) {
    if (this.state.codeWordWrap === enabled) return
    this.state = { ...this.state, codeWordWrap: enabled }
    localStorage.setItem(STORAGE_KEY_CODE_WORD_WRAP, String(enabled))
    this.emit()
  }

  setUIFontScale(scale: number) {
    const clamped = clampFontScale(scale)
    if (this.state.uiFontScale === clamped) return
    this.state = { ...this.state, uiFontScale: clamped }
    localStorage.setItem(STORAGE_KEY_FONT_SCALE, String(clamped))
    this.applyFontScale()
    this.emit()
  }

  setCodeFontScale(scale: number) {
    const clamped = clampFontScale(scale)
    if (this.state.codeFontScale === clamped) return
    this.state = { ...this.state, codeFontScale: clamped }
    localStorage.setItem(STORAGE_KEY_CODE_FONT_SCALE, String(clamped))
    this.applyFontScale()
    this.emit()
  }

  setToolCardStyle(style: ToolCardStyle) {
    if (this.state.toolCardStyle === style) return
    this.state = { ...this.state, toolCardStyle: style }
    localStorage.setItem(STORAGE_KEY_TOOL_CARD_STYLE, style)
    this.emit()
  }

  setImmersiveMode(enabled: boolean) {
    if (this.state.immersiveMode === enabled) return
    this.state = {
      ...this.state,
      immersiveMode: enabled,
      // 联动四个子功能
      inlineToolRequests: enabled,
      descriptiveToolSteps: enabled,
      toolCardStyle: enabled ? 'compact' : 'classic',
      compactInlinePermission: enabled,
    }
    localStorage.setItem(STORAGE_KEY_IMMERSIVE_MODE, String(enabled))
    localStorage.setItem(STORAGE_KEY_INLINE_TOOL_REQUESTS, String(enabled))
    localStorage.setItem(STORAGE_KEY_DESCRIPTIVE_TOOL_STEPS, String(enabled))
    localStorage.setItem(STORAGE_KEY_TOOL_CARD_STYLE, enabled ? 'compact' : 'classic')
    localStorage.setItem(STORAGE_KEY_COMPACT_INLINE_PERMISSION, String(enabled))
    this.emit()
  }

  setCompactInlinePermission(enabled: boolean) {
    if (this.state.compactInlinePermission === enabled) return
    this.state = { ...this.state, compactInlinePermission: enabled }
    localStorage.setItem(STORAGE_KEY_COMPACT_INLINE_PERMISSION, String(enabled))
    this.emit()
  }

  setGlassEffect(enabled: boolean) {
    if (this.state.glassEffect === enabled) return
    this.state = { ...this.state, glassEffect: enabled }
    localStorage.setItem(STORAGE_KEY_GLASS_EFFECT, String(enabled))
    this.applyGlassClass()
    this.emit()
  }

  setContrastMode(mode: ContrastMode) {
    if (this.state.contrastMode === mode) return
    this.state = { ...this.state, contrastMode: mode }
    localStorage.setItem(STORAGE_KEY_CONTRAST_MODE, mode)
    this.applyContrastAttr()
    this.emit()
  }

  setReducedMotion(enabled: boolean) {
    if (this.state.reducedMotion === enabled) return
    this.state = { ...this.state, reducedMotion: enabled }
    localStorage.setItem(STORAGE_KEY_REDUCED_MOTION, String(enabled))
    this.applyReducedMotionAttr()
    this.emit()
  }

  setManualTerminalTitles(enabled: boolean) {
    if (this.state.manualTerminalTitles === enabled) return
    this.state = { ...this.state, manualTerminalTitles: enabled }
    localStorage.setItem(STORAGE_KEY_MANUAL_TERMINAL_TITLES, String(enabled))
    this.emit()
  }

  setExternalFileDropMode(mode: ExternalFileDropMode) {
    if (this.state.externalFileDropMode === mode) return
    this.state = { ...this.state, externalFileDropMode: mode }
    localStorage.setItem(STORAGE_KEY_EXTERNAL_FILE_DROP_MODE, mode)
    this.emit()
  }

  setOutlineCurrentHighlight(enabled: boolean) {
    if (this.state.outlineCurrentHighlight === enabled) return
    this.state = { ...this.state, outlineCurrentHighlight: enabled }
    localStorage.setItem(STORAGE_KEY_OUTLINE_CURRENT_HIGHLIGHT, String(enabled))
    this.emit()
  }

  setActionsOnLatestAssistantOnly(enabled: boolean) {
    if (this.state.actionsOnLatestAssistantOnly === enabled) return
    this.state = { ...this.state, actionsOnLatestAssistantOnly: enabled }
    localStorage.setItem(STORAGE_KEY_ACTIONS_ON_LATEST_ASSISTANT_ONLY, String(enabled))
    this.emit()
  }

  setCollapsedInputDock(enabled: boolean) {
    if (this.state.collapsedInputDock === enabled) return
    this.state = { ...this.state, collapsedInputDock: enabled }
    localStorage.setItem(STORAGE_KEY_COLLAPSED_INPUT_DOCK, String(enabled))
    this.emit()
  }

  setShowInputStatusBar(enabled: boolean) {
    if (this.state.showInputStatusBar === enabled) return
    this.state = { ...this.state, showInputStatusBar: enabled }
    localStorage.setItem(STORAGE_KEY_SHOW_INPUT_STATUS_BAR, String(enabled))
    this.emit()
  }

  setProcessCollapseEnabled(enabled: boolean) {
    if (this.state.processCollapseEnabled === enabled) return
    this.state = { ...this.state, processCollapseEnabled: enabled }
    localStorage.setItem(STORAGE_KEY_PROCESS_COLLAPSE_ENABLED, String(enabled))
    this.emit()
  }

  setStepDetail(detail: StepDetail) {
    const next = normalizeStepDetail(detail)
    if (serializeStepDetailKey(next) === serializeStepDetailKey(this.state.stepDetail)) return
    this.state = { ...this.state, stepDetail: next }
    localStorage.setItem(STORAGE_KEY_STEP_DETAIL, JSON.stringify(next))
    resetUiDisclosureByPrefixes(['message:', 'file-group:', 'context-group:', 'read-group:'])
    this.emit()
  }

  setStepDetailPreset(presetId: StepDetailPresetId) {
    const preset = STEP_DETAIL_PRESETS.find(p => p.id === presetId)
    if (!preset) return
    this.setStepDetail(cloneStepDetail(preset.value))
  }

  setCodeBlockThemeLight(id: string) {
    const next = normalizeCodeBlockTheme(id, DEFAULT_CODE_BLOCK_THEME_LIGHT)
    if (this.state.codeBlockThemeLight === next) return
    this.state = { ...this.state, codeBlockThemeLight: next }
    localStorage.setItem(STORAGE_KEY_CODE_BLOCK_THEME_LIGHT, next)
    this.emit()
  }

  setCodeBlockThemeDark(id: string) {
    const next = normalizeCodeBlockTheme(id, DEFAULT_CODE_BLOCK_THEME_DARK)
    if (this.state.codeBlockThemeDark === next) return
    this.state = { ...this.state, codeBlockThemeDark: next }
    localStorage.setItem(STORAGE_KEY_CODE_BLOCK_THEME_DARK, next)
    this.emit()
  }

  // ---- Theme Application ----

  /** 初始化：应用当前主题到 DOM */
  init() {
    this.applyTheme()
    this.applyFontScale()
    this.applyGlassClass()
    this.applyContrastAttr()
    this.applyReducedMotionAttr()

    // 监听系统主题变化
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaQuery.addEventListener('change', () => {
      if (this.state.colorMode === 'system') {
        this.applyTheme()
        this.emit()
      }
    })
  }

  /** 将主题 CSS 变量注入到 DOM */
  applyTheme() {
    const root = document.documentElement
    const resolvedMode = this.getResolvedMode()

    // 1. 设置 data-mode（驱动 CSS 中日/夜模式相关的非颜色规则，以及 Terminal、Shiki 等联动）
    if (this.state.colorMode === 'system') {
      root.removeAttribute('data-mode')
    } else {
      root.setAttribute('data-mode', this.state.colorMode)
    }

    // 2. 注入主题颜色变量
    const preset = this.getPreset()
    if (preset) {
      const colors: ThemeColors = resolvedMode === 'dark' ? preset.dark : preset.light
      this.injectThemeStyle(colors)
    }

    // 3. 应用自定义 CSS 与高对比度属性（高对比度需要同步 resolvedMode，覆盖 system 跟随）
    this.applyCustomCSS()
    this.applyContrastAttr()
    this.applyReducedMotionAttr()

    // 4. 更新 meta theme-color
    requestAnimationFrame(() => {
      const bg = getComputedStyle(root).getPropertyValue('--color-bg-100').trim()
      if (!bg) return

      // 将计算后的颜色统一转为 HEX 格式，避免不同浏览器/WebView 返回
      // 不同格式（rgb, oklch, color(srgb ...)）导致 Android 原生端解析失败或色差
      const hex = computedColorToHex(bg)
      if (!hex) return

      const meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', hex)

      const androidBridge = (
        window as unknown as { __opencode_android?: { setSystemBars?: (mode: string, bg: string) => void } }
      ).__opencode_android
      if (androidBridge?.setSystemBars) {
        androidBridge.setSystemBars(resolvedMode, hex)
      }
    })
  }

  private injectThemeStyle(colors: ThemeColors) {
    let el = document.getElementById(STYLE_ID_THEME) as HTMLStyleElement | null
    if (!el) {
      el = document.createElement('style')
      el.id = STYLE_ID_THEME
      document.head.appendChild(el)
    }

    // 用高优先级选择器覆盖 :root 中的默认值
    // 使用 :root:root 提升特异性，确保覆盖 index.css 中的所有定义
    el.textContent = `:root:root {\n  ${themeColorsToCSSVars(colors)}\n}`
  }

  /**
   * 字号偏移覆盖。
   * 两个维度均为 0 时不注入覆盖,直接用 index.css 里的默认值。
   * 非零时通过 :root:root 高优先级覆盖字号变量。
   *
   * 基准值(偏移 0):
   *   UI:   --ui-font-size=14(text-ui-* 全部由它派生)
   *   Code: code=13  code-line-height=24  terminal=13  terminal-line-height=1.4
   */
  private applyFontScale() {
    const { uiFontScale: ui, codeFontScale: code } = this.state
    let el = document.getElementById(STYLE_ID_FONT_SCALE) as HTMLStyleElement | null

    if (ui === 0 && code === 0) {
      if (el) el.remove()
      return
    }

    if (!el) {
      el = document.createElement('style')
      el.id = STYLE_ID_FONT_SCALE
      document.head.appendChild(el)
    }

    const vars: string[] = []

    if (ui !== 0) {
      vars.push(`--ui-font-size: ${14 + ui}px`)
    }

    if (code !== 0) {
      const codePx = 13 + code
      // 行高 = 基准 24 + 偏移 * 2（每 1px 字号对应 2px 行高增量）
      const lineH = 24 + code * 2
      const termPx = 13 + code
      const termLH = Math.round((1.4 + code * 0.05) * 100) / 100
      vars.push(
        `--fs-code: ${codePx}px`,
        `--fs-code-line-height: ${lineH}px`,
        `--fs-terminal: ${termPx}px`,
        `--fs-terminal-line-height: ${termLH}`,
      )
    }

    el.textContent = `:root:root {\n  ${vars.join(';\n  ')};\n}`
  }

  private applyCustomCSS() {
    const css = this.state.customCSS.trim()
    let el = document.getElementById(STYLE_ID_CUSTOM) as HTMLStyleElement | null

    if (!css) {
      if (el) el.remove()
      return
    }

    if (!el) {
      el = document.createElement('style')
      el.id = STYLE_ID_CUSTOM
      document.head.appendChild(el)
    }
    el.textContent = css
  }

  /** 毛玻璃开关：data-glass 属性驱动 CSS */
  private applyGlassClass() {
    const root = document.documentElement
    if (this.state.glassEffect) {
      root.setAttribute('data-glass', '')
    } else {
      root.removeAttribute('data-glass')
    }
  }

  /** 高对比度开关：按当前解析后的日/夜模式写入 data-contrast="high-light" | "high-dark" */
  private applyContrastAttr() {
    const root = document.documentElement
    if (this.state.contrastMode === 'high') {
      const resolvedMode = this.getResolvedMode()
      root.setAttribute('data-contrast', resolvedMode === 'dark' ? 'high-dark' : 'high-light')
    } else {
      root.removeAttribute('data-contrast')
    }
  }

  /** 减少动态效果开关：data-reduced-motion 属性驱动 CSS 全局降级 */
  private applyReducedMotionAttr() {
    const root = document.documentElement
    if (this.state.reducedMotion) {
      root.setAttribute('data-reduced-motion', 'true')
    } else {
      root.removeAttribute('data-reduced-motion')
    }
  }

  private persistCustomCSSSnippets(customCSSSnippets: CustomCSSSnippet[]) {
    localStorage.setItem(STORAGE_KEY_CUSTOM_CSS_SNIPPETS, JSON.stringify(customCSSSnippets))
  }

  // ---- Subscription (useSyncExternalStore compatible) ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): ThemeState => {
    return this.state
  }

  private emit() {
    this.listeners.forEach(fn => fn())
  }
}

// Singleton
export const themeStore = new ThemeStore()

function normalizeThemeBackup(raw: unknown): ThemeBackup {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
  const customCSSSnippets = parseCustomCSSSnippets(
    JSON.stringify(Array.isArray(parsed?.customCSSSnippets) ? parsed.customCSSSnippets : []),
  )
  const activeCustomCSSSnippetId =
    typeof parsed?.activeCustomCSSSnippetId === 'string' &&
    customCSSSnippets.some(item => item.id === parsed.activeCustomCSSSnippetId)
      ? parsed.activeCustomCSSSnippetId
      : null

  return {
    presetId:
      (typeof parsed?.presetId === 'string' ? getThemePreset(parsed.presetId)?.id : undefined) ?? DEFAULT_THEME_ID,
    colorMode: parsed?.colorMode === 'light' || parsed?.colorMode === 'dark' ? parsed.colorMode : 'system',
    customCSS: typeof parsed?.customCSS === 'string' ? parsed.customCSS : '',
    customCSSSnippets,
    activeCustomCSSSnippetId,
    collapseUserMessages: typeof parsed?.collapseUserMessages === 'boolean' ? parsed.collapseUserMessages : true,
    renderUserMarkdown:
      typeof parsed?.renderUserMarkdown === 'boolean' ? parsed.renderUserMarkdown : DEFAULT_RENDER_USER_MARKDOWN,
    stepFinishDisplay:
      parsed?.stepFinishDisplay && typeof parsed.stepFinishDisplay === 'object'
        ? { ...DEFAULT_STEP_FINISH_DISPLAY, ...(parsed.stepFinishDisplay as Partial<StepFinishDisplay>) }
        : DEFAULT_STEP_FINISH_DISPLAY,
    completedAtFormat: parsed?.completedAtFormat === 'dateTime' ? 'dateTime' : DEFAULT_COMPLETED_AT_FORMAT,
    reasoningDisplayMode: normalizeReasoningDisplayMode(
      typeof parsed?.reasoningDisplayMode === 'string' ? parsed.reasoningDisplayMode : undefined,
    ),
    chatContentWidth:
      typeof parsed?.chatContentWidth === 'number' &&
      Number.isFinite(parsed.chatContentWidth) &&
      parsed.chatContentWidth > 0
        ? parsed.chatContentWidth
        : null,
    diffStyle: parsed?.diffStyle === 'changeBars' ? 'changeBars' : DEFAULT_DIFF_STYLE,
    descriptiveToolSteps:
      typeof parsed?.descriptiveToolSteps === 'boolean' ? parsed.descriptiveToolSteps : DEFAULT_DESCRIPTIVE_TOOL_STEPS,
    inlineToolRequests:
      typeof parsed?.inlineToolRequests === 'boolean' ? parsed.inlineToolRequests : DEFAULT_INLINE_TOOL_REQUESTS,
    codeWordWrap: typeof parsed?.codeWordWrap === 'boolean' ? parsed.codeWordWrap : DEFAULT_CODE_WORD_WRAP,
    uiFontScale: clampFontScale(typeof parsed?.uiFontScale === 'number' ? parsed.uiFontScale : DEFAULT_UI_FONT_SCALE),
    codeFontScale: clampFontScale(
      typeof parsed?.codeFontScale === 'number' ? parsed.codeFontScale : DEFAULT_CODE_FONT_SCALE,
    ),
    toolCardStyle:
      parsed?.toolCardStyle === 'classic' || parsed?.toolCardStyle === 'compact'
        ? parsed.toolCardStyle
        : DEFAULT_TOOL_CARD_STYLE,
    immersiveMode: typeof parsed?.immersiveMode === 'boolean' ? parsed.immersiveMode : DEFAULT_IMMERSIVE_MODE,
    compactInlinePermission:
      typeof parsed?.compactInlinePermission === 'boolean'
        ? parsed.compactInlinePermission
        : DEFAULT_COMPACT_INLINE_PERMISSION,
    glassEffect: typeof parsed?.glassEffect === 'boolean' ? parsed.glassEffect : DEFAULT_GLASS_EFFECT,
    contrastMode: parsed?.contrastMode === 'high' ? 'high' : DEFAULT_CONTRAST_MODE,
    reducedMotion: typeof parsed?.reducedMotion === 'boolean' ? parsed.reducedMotion : DEFAULT_REDUCED_MOTION,
    manualTerminalTitles:
      typeof parsed?.manualTerminalTitles === 'boolean' ? parsed.manualTerminalTitles : DEFAULT_MANUAL_TERMINAL_TITLES,
    externalFileDropMode: parsed?.externalFileDropMode === 'mention' ? 'mention' : DEFAULT_EXTERNAL_FILE_DROP_MODE,
    outlineCurrentHighlight:
      typeof parsed?.outlineCurrentHighlight === 'boolean'
        ? parsed.outlineCurrentHighlight
        : DEFAULT_OUTLINE_CURRENT_HIGHLIGHT,
    actionsOnLatestAssistantOnly:
      typeof parsed?.actionsOnLatestAssistantOnly === 'boolean'
        ? parsed.actionsOnLatestAssistantOnly
        : DEFAULT_ACTIONS_ON_LATEST_ASSISTANT_ONLY,
    // 兼容旧备份里的 desktopCollapsedInputDock 字段名
    collapsedInputDock:
      typeof parsed?.collapsedInputDock === 'boolean'
        ? parsed.collapsedInputDock
        : typeof parsed?.desktopCollapsedInputDock === 'boolean'
          ? parsed.desktopCollapsedInputDock
          : DEFAULT_COLLAPSED_INPUT_DOCK,
    showInputStatusBar:
      typeof parsed?.showInputStatusBar === 'boolean' ? parsed.showInputStatusBar : DEFAULT_SHOW_INPUT_STATUS_BAR,
    inputStatusBarFields: (() => {
      const raw = parsed?.inputStatusBarFields
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_INPUT_STATUS_BAR_FIELDS }
      const fields = raw as Partial<InputStatusBarFields>
      return {
        autoApprove: typeof fields.autoApprove === 'boolean' ? fields.autoApprove : true,
        sessionStats: typeof fields.sessionStats === 'boolean' ? fields.sessionStats : true,
        taskProgress: typeof fields.taskProgress === 'boolean' ? fields.taskProgress : true,
      }
    })(),
    sessionStatsFieldsDesktop: parseSessionStatsDisplayFields(
      parsed?.sessionStatsFieldsDesktop,
      DEFAULT_SESSION_STATS_FIELDS_DESKTOP,
    ),
    sessionStatsFieldsMobile: parseSessionStatsDisplayFields(
      parsed?.sessionStatsFieldsMobile,
      DEFAULT_SESSION_STATS_FIELDS_MOBILE,
    ),
    processCollapseEnabled:
      typeof parsed?.processCollapseEnabled === 'boolean'
        ? parsed.processCollapseEnabled
        : DEFAULT_PROCESS_COLLAPSE_ENABLED,
    stepDetail: normalizeStepDetail(parsed?.stepDetail),
    codeBlockThemeLight: normalizeCodeBlockTheme(
      typeof parsed?.codeBlockThemeLight === 'string' ? parsed.codeBlockThemeLight : DEFAULT_CODE_BLOCK_THEME_LIGHT,
      DEFAULT_CODE_BLOCK_THEME_LIGHT,
    ),
    codeBlockThemeDark: normalizeCodeBlockTheme(
      typeof parsed?.codeBlockThemeDark === 'string' ? parsed.codeBlockThemeDark : DEFAULT_CODE_BLOCK_THEME_DARK,
      DEFAULT_CODE_BLOCK_THEME_DARK,
    ),
  }
}

export function exportThemeBackup(): ThemeBackup {
  const state = themeStore.getState()
  return {
    ...state,
    customCSSSnippets: state.customCSSSnippets.map(item => ({ ...item })),
    stepFinishDisplay: { ...state.stepFinishDisplay },
    stepDetail: cloneStepDetail(state.stepDetail),
  }
}

export function importThemeBackup(raw: unknown): void {
  const backup = normalizeThemeBackup(raw)
  localStorage.setItem(STORAGE_KEY_PRESET, backup.presetId)
  localStorage.setItem(STORAGE_KEY_COLOR_MODE, backup.colorMode)
  localStorage.setItem(STORAGE_KEY_CUSTOM_CSS, backup.customCSS)
  localStorage.setItem(STORAGE_KEY_CUSTOM_CSS_SNIPPETS, JSON.stringify(backup.customCSSSnippets))
  if (backup.activeCustomCSSSnippetId) {
    localStorage.setItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID, backup.activeCustomCSSSnippetId)
  } else {
    localStorage.removeItem(STORAGE_KEY_ACTIVE_CUSTOM_CSS_SNIPPET_ID)
  }
  localStorage.setItem(STORAGE_KEY_COLLAPSE_USER_MESSAGES, String(backup.collapseUserMessages))
  localStorage.setItem(STORAGE_KEY_RENDER_USER_MARKDOWN, String(backup.renderUserMarkdown))
  localStorage.setItem(STORAGE_KEY_STEP_FINISH_DISPLAY, JSON.stringify(backup.stepFinishDisplay))
  localStorage.setItem(STORAGE_KEY_COMPLETED_AT_FORMAT, backup.completedAtFormat)
  localStorage.setItem(STORAGE_KEY_REASONING_DISPLAY_MODE, backup.reasoningDisplayMode)
  if (backup.chatContentWidth === null) {
    localStorage.removeItem(STORAGE_KEY_CHAT_CONTENT_WIDTH)
  } else {
    localStorage.setItem(STORAGE_KEY_CHAT_CONTENT_WIDTH, String(backup.chatContentWidth))
  }
  localStorage.setItem(STORAGE_KEY_DIFF_STYLE, backup.diffStyle)
  localStorage.setItem(STORAGE_KEY_DESCRIPTIVE_TOOL_STEPS, String(backup.descriptiveToolSteps))
  localStorage.setItem(STORAGE_KEY_INLINE_TOOL_REQUESTS, String(backup.inlineToolRequests))
  localStorage.setItem(STORAGE_KEY_CODE_WORD_WRAP, String(backup.codeWordWrap))
  localStorage.setItem(STORAGE_KEY_FONT_SCALE, String(backup.uiFontScale))
  localStorage.setItem(STORAGE_KEY_CODE_FONT_SCALE, String(backup.codeFontScale))
  localStorage.setItem(STORAGE_KEY_TOOL_CARD_STYLE, backup.toolCardStyle)
  localStorage.setItem(STORAGE_KEY_IMMERSIVE_MODE, String(backup.immersiveMode))
  localStorage.setItem(STORAGE_KEY_COMPACT_INLINE_PERMISSION, String(backup.compactInlinePermission))
  localStorage.setItem(STORAGE_KEY_GLASS_EFFECT, String(backup.glassEffect))
  localStorage.setItem(STORAGE_KEY_CONTRAST_MODE, backup.contrastMode)
  localStorage.setItem(STORAGE_KEY_REDUCED_MOTION, String(backup.reducedMotion))
  localStorage.setItem(STORAGE_KEY_MANUAL_TERMINAL_TITLES, String(backup.manualTerminalTitles))
  localStorage.setItem(STORAGE_KEY_EXTERNAL_FILE_DROP_MODE, backup.externalFileDropMode)
  localStorage.setItem(STORAGE_KEY_OUTLINE_CURRENT_HIGHLIGHT, String(backup.outlineCurrentHighlight))
  localStorage.setItem(STORAGE_KEY_ACTIONS_ON_LATEST_ASSISTANT_ONLY, String(backup.actionsOnLatestAssistantOnly))
  localStorage.setItem(STORAGE_KEY_COLLAPSED_INPUT_DOCK, String(backup.collapsedInputDock))
  localStorage.setItem(STORAGE_KEY_SHOW_INPUT_STATUS_BAR, String(backup.showInputStatusBar))
  localStorage.setItem(STORAGE_KEY_INPUT_STATUS_BAR_FIELDS, JSON.stringify(backup.inputStatusBarFields))
  localStorage.setItem(STORAGE_KEY_SESSION_STATS_FIELDS_DESKTOP, JSON.stringify(backup.sessionStatsFieldsDesktop))
  localStorage.setItem(STORAGE_KEY_SESSION_STATS_FIELDS_MOBILE, JSON.stringify(backup.sessionStatsFieldsMobile))
  localStorage.setItem(STORAGE_KEY_PROCESS_COLLAPSE_ENABLED, String(backup.processCollapseEnabled))
  localStorage.setItem(STORAGE_KEY_STEP_DETAIL, JSON.stringify(backup.stepDetail))
  localStorage.setItem(STORAGE_KEY_CODE_BLOCK_THEME_LIGHT, backup.codeBlockThemeLight)
  localStorage.setItem(STORAGE_KEY_CODE_BLOCK_THEME_DARK, backup.codeBlockThemeDark)
}
