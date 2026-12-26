// ============================================
// LayoutStore - 全局 UI 布局状态
// ============================================

// 直接引文件而非 '../utils' barrel：barrel 会连带 settingsBackup → store，形成循环依赖
import {
  DEFAULT_PROJECT_SORT_FIELD,
  DEFAULT_PROJECT_SORT_DESC,
  isSessionSortField,
  type SessionSortField,
} from '../utils/sessionSort'
import { notifyPerServerStorageChanged } from '../utils/perServerStorage'
import { migrateProjectExpandKeys } from '../utils/projectExpandKeys'
import { serverStore } from './serverStore'
import i18n from '../i18n'

// 面板位置
export type PanelPosition = 'bottom' | 'right'

/** 子会话在侧栏的显示策略 */
export type ChildSessionsDisplayMode = 'off' | 'active' | 'all'

const CHILD_SESSIONS_MODES: ChildSessionsDisplayMode[] = ['off', 'active', 'all']

export function isChildSessionsDisplayMode(value: unknown): value is ChildSessionsDisplayMode {
  return typeof value === 'string' && (CHILD_SESSIONS_MODES as string[]).includes(value)
}

// 面板内容类型
export type PanelTabType =
  | 'terminal'
  | 'files'
  | 'file'
  | 'changes'
  | 'mcp'
  | 'skill'
  | 'worktree'
  | 'stats'
  | 'sidechat'
  | 'timeline'
type PersistedPanelTabType = Exclude<PanelTabType, 'terminal' | 'file' | 'sidechat'>

// 统一的面板标签
export interface PanelTab {
  id: string
  type: PanelTabType
  position: PanelPosition
  previewFile?: PreviewFile | null
  previewFiles?: PreviewFile[]
  /**
   * changes tab 的瞬时定位目标：从消息里的文件变更 chip 点进来时，
   * 记录要展开哪个文件的 diff。消费后由面板清空，不参与持久化。
   */
  revealFile?: string | null
  // Terminal 特有属性
  ptyId?: string
  /** 终端所属服务器（PTY 创建时记录；连接/恢复时用该服务器，而不是当前焦点服务器） */
  serverId?: string
  /** Sidechat 特有属性 */
  sidechatSessionId?: string
  sidechatParentSessionId?: string
  sidechatDirectory?: string
  /** 创建侧边对话时继承的消息条数，用于渲染「以上为继承历史」分割线 */
  sidechatAnchorMessageCount?: number
  title?: string
  shellTitle?: string
  customTitle?: string
  buffer?: string
  scrollY?: number
  cursor?: number
  rows?: number
  cols?: number
  status?: 'connecting' | 'connected' | 'disconnected' | 'exited'
}

// 文件预览的文件信息
export interface PreviewFile {
  path: string
  name: string
  targetLine?: number
  targetKey?: string
  targetRanges?: Array<{ from: number; to: number }>
}

const MAX_RIGHT_PANEL_WIDTH = 1280

// 兼容旧的 TerminalTab 类型
export interface TerminalTab {
  id: string // PTY session ID
  title: string // 显示标题
  status: 'connecting' | 'connected' | 'disconnected' | 'exited'
  /** 所属服务器（PTY 创建时记录；缺省用当前焦点/活动服务器） */
  serverId?: string
  shellTitle?: string
  customTitle?: string
  buffer?: string
  scrollY?: number
  cursor?: number
  rows?: number
  cols?: number
}

function getResolvedTerminalTitle(tab: Pick<PanelTab, 'title' | 'shellTitle' | 'customTitle'>): string {
  return tab.customTitle ?? tab.title ?? tab.shellTitle ?? i18n.t('components:terminal.terminal')
}

function buildTerminalPanelTab(
  tab: TerminalTab,
  position: PanelPosition,
  existing?: PanelTab,
): PanelTab & { type: 'terminal'; ptyId: string } {
  return {
    id: tab.id,
    type: 'terminal',
    position,
    ptyId: tab.id,
    serverId: tab.serverId,
    title: existing?.title ?? tab.title,
    shellTitle: existing?.shellTitle ?? tab.shellTitle ?? tab.title,
    customTitle: existing?.customTitle ?? tab.customTitle,
    buffer: existing?.buffer ?? tab.buffer,
    scrollY: existing?.scrollY ?? tab.scrollY,
    cursor: existing?.cursor ?? tab.cursor,
    rows: existing?.rows ?? tab.rows,
    cols: existing?.cols ?? tab.cols,
    status: tab.status,
  }
}

// 旧的 RightPanelView 类型 - 兼容
export type RightPanelView = 'files' | 'changes'

interface LayoutState {
  // 统一的面板标签系统
  panelTabs: PanelTab[]
  activeTabId: {
    bottom: string | null
    right: string | null
  }

  // 侧边栏
  sidebarExpanded: boolean
  sidebarFolderRecents: boolean
  sidebarFolderRecentsShowDiff: boolean
  /**
   * 子会话在侧栏的显示策略：
   * - off：不显示（仅选中某个子会话时露出它所属的分支）
   * - active：只显示活跃（busy）+ 正在查看的子会话
   * - all：始终在父会话下列出全部子会话
   */
  sidebarChildSessions: ChildSessionsDisplayMode
  /**
   * 项目文件夹排序字段：
   * - updated：按最后一次对话时间排序（默认）
   * - created：按项目保存时间排序
   *
   * 会话列表固定「最新对话置顶」，不再提供排序选项，此偏好只作用于项目列表。
   */
  sidebarProjectSortField: SessionSortField
  /** 项目排序方向：true = 倒序（新→旧），false = 正序（旧→新） */
  sidebarProjectSortDesc: boolean
  /**
   * 侧栏展开的项目（按项目名记录，而非 id）。
   *
   * id 通常是 worktree 绝对路径（含盘符），跨设备不可比；项目名两端一致，
   * 用它做 key 才能让「哪几个项目是展开的」在多端对齐。
   */
  sidebarExpandedProjects: string[]
  /** 发送消息快捷键：Enter（默认 true）或 Shift+Enter（false） */
  sendOnEnter: boolean
  /** 运行中发送跟进消息的默认方式：true = 排队等待（queue），false = 立即发送（中断当前轮次，默认） */
  queueFollowupMessages: boolean
  /** 输入历史范围：session = 当前会话，all = 全部项目 */
  inputHistoryScope: 'session' | 'all'
  /** 输入历史条数上限 */
  inputHistoryLimit: number
  /** 是否仅在输入框为空时允许按 ↑ 调出历史 */
  inputHistoryEmptyOnly: boolean
  /** 是否跨会话持久化未发送草稿 */
  promptStashEnabled: boolean

  // 右侧栏
  rightPanelOpen: boolean
  rightPanelWidth: number
  rightPanelSessionKey: string | null
  rightPanelSessions: Record<string, PersistedRightPanelSessionState>

  // 底部面板
  bottomPanelOpen: boolean
  bottomPanelHeight: number

  // 屏幕常亮
  wakeLock: boolean

  // 终端交互
  terminalCopyOnSelect: boolean
  terminalRightClickPaste: boolean
}

type Subscriber = () => void

const STORAGE_KEY_WAKE_LOCK = 'opencode-wake-lock'
const STORAGE_KEY_SIDEBAR = 'opencode-sidebar-expanded'
const STORAGE_KEY_SIDEBAR_FOLDER_RECENTS = 'opencode-sidebar-folder-recents'
const STORAGE_KEY_SIDEBAR_FOLDER_RECENTS_SHOW_DIFF = 'opencode-sidebar-folder-recents-show-diff'
const STORAGE_KEY_SIDEBAR_SHOW_CHILD_SESSIONS = 'opencode-sidebar-show-child-sessions'
const STORAGE_KEY_SIDEBAR_PROJECT_SORT = 'opencode-sidebar-project-sort'
const STORAGE_KEY_SIDEBAR_EXPANDED_PROJECTS = 'opencode-sidebar-expanded-projects'
/**
 * 本机主动收起的项目名（不参与同步）。
 *
 * 与同步层的 LOCAL_COLLAPSED_KEY 必须是同一个键：写入侧在这里维护，
 * 拉取侧读它来决定「服务端独有的项要不要并回本地」。
 */
const STORAGE_KEY_SIDEBAR_COLLAPSED_PROJECTS = 'opencode-sidebar-collapsed-projects'

function readLocalCollapsedExpandedProjects(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SIDEBAR_COLLAPSED_PROJECTS)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function writeLocalCollapsedExpandedProjects(names: string[]): void {
  try {
    if (names.length === 0) localStorage.removeItem(STORAGE_KEY_SIDEBAR_COLLAPSED_PROJECTS)
    else localStorage.setItem(STORAGE_KEY_SIDEBAR_COLLAPSED_PROJECTS, JSON.stringify(names))
  } catch {
    /* ignore */
  }
}
const STORAGE_KEY_SEND_ON_ENTER = 'opencode-send-on-enter'
const STORAGE_KEY_QUEUE_FOLLOWUP = 'opencode-queue-followup'
const STORAGE_KEY_INPUT_HISTORY_SCOPE = 'opencode-input-history-scope'
const STORAGE_KEY_INPUT_HISTORY_LIMIT = 'opencode-input-history-limit'
const STORAGE_KEY_INPUT_HISTORY_EMPTY_ONLY = 'opencode-input-history-empty-only'
const STORAGE_KEY_PROMPT_STASH = 'opencode-prompt-stash-enabled'
const STORAGE_KEY_PANEL_LAYOUT = 'opencode-panel-layout'
const STORAGE_KEY_TERMINAL_LAYOUT = 'opencode-terminal-layout'
const STORAGE_KEY_RIGHT_PANEL_WIDTH = 'opencode-right-panel-width'
const STORAGE_KEY_BOTTOM_PANEL_HEIGHT = 'opencode-bottom-panel-height'
const STORAGE_KEY_VIEWPORT_SIDEBAR_WIDTH = 'sidebar-width'
const STORAGE_KEY_TERMINAL_COPY_ON_SELECT = 'opencode-terminal-copy-on-select'
const STORAGE_KEY_TERMINAL_RIGHT_CLICK_PASTE = 'opencode-terminal-right-click-paste'

interface PersistedPanelTab {
  id: string
  type: PersistedPanelTabType
  position: PanelPosition
  title?: string
}

export interface PersistedRightPanelSessionState {
  open: boolean
  activeTabId: string | null
}

export interface PersistedPanelLayout {
  version: 1
  panelTabs: PersistedPanelTab[]
  activeTabId: LayoutState['activeTabId']
  rightPanelOpen: boolean
  bottomPanelOpen: boolean
  rightPanelSessions: Record<string, PersistedRightPanelSessionState>
}

export interface PersistedTerminalDirectoryLayout {
  order: Record<PanelPosition, string[]>
  activeTabId: LayoutState['activeTabId']
  sessions?: Record<string, PersistedTerminalSessionState>
}

interface PersistedTerminalSessionState {
  title?: string
  shellTitle?: string
  customTitle?: string
  buffer?: string
  scrollY?: number
  cursor?: number
  rows?: number
  cols?: number
}

export interface PersistedTerminalLayoutMap {
  version: 1
  directories: Record<string, PersistedTerminalDirectoryLayout>
}

/**
 * 比较「当前终端目录」的落盘载荷是否与上次一致。
 *
 * notify() 会被大量与终端无关的布局变化触发(侧栏、面板尺寸等),每次都对整份
 * terminal layout(含所有目录的 scrollback buffer)做 JSON.parse + stringify + 写盘
 * 是纯浪费。这里做结构比较,一致就跳过这条昂贵路径 —— 注意不会改变「变化时同步写」的
 * 既有语义(测试依赖同步落盘)。
 */
function isSamePersistedTerminalDirectoryLayout(
  a: PersistedTerminalDirectoryLayout | null,
  b: PersistedTerminalDirectoryLayout,
): boolean {
  if (!a) return false
  if (a.order.bottom.length !== b.order.bottom.length || a.order.right.length !== b.order.right.length) return false
  for (let i = 0; i < a.order.bottom.length; i++) if (a.order.bottom[i] !== b.order.bottom[i]) return false
  for (let i = 0; i < a.order.right.length; i++) if (a.order.right[i] !== b.order.right[i]) return false
  if (a.activeTabId.bottom !== b.activeTabId.bottom || a.activeTabId.right !== b.activeTabId.right) return false

  const aSessions = a.sessions ?? {}
  const bSessions = b.sessions ?? {}
  const bKeys = Object.keys(bSessions)
  if (Object.keys(aSessions).length !== bKeys.length) return false
  for (const key of bKeys) {
    const x = aSessions[key]
    const y = bSessions[key]
    if (!x || !y) return false
    if (
      x.title !== y.title ||
      x.shellTitle !== y.shellTitle ||
      x.customTitle !== y.customTitle ||
      x.buffer !== y.buffer ||
      x.scrollY !== y.scrollY ||
      x.cursor !== y.cursor ||
      x.rows !== y.rows ||
      x.cols !== y.cols
    )
      return false
  }
  return true
}

const PANEL_POSITIONS: PanelPosition[] = ['bottom', 'right']
const PERSISTED_PANEL_TAB_TYPES: PersistedPanelTabType[] = [
  'files',
  'changes',
  'mcp',
  'skill',
  'worktree',
  'stats',
  'timeline',
]

function isPanelPosition(value: unknown): value is PanelPosition {
  return typeof value === 'string' && PANEL_POSITIONS.includes(value as PanelPosition)
}

function isPersistedPanelTabType(value: unknown): value is PersistedPanelTabType {
  return typeof value === 'string' && PERSISTED_PANEL_TAB_TYPES.includes(value as PersistedPanelTabType)
}

function normalizePersistedPanelTab(tab: PersistedPanelTab): PanelTab {
  if (tab.type === 'files') {
    return {
      id: tab.id,
      type: 'files',
      position: tab.position,
      title: tab.title,
      previewFile: null,
      previewFiles: [],
    }
  }

  return {
    id: tab.id,
    type: tab.type,
    position: tab.position,
    title: tab.title,
  }
}

function sanitizePersistedPanelLayout(raw: unknown): PersistedPanelLayout | null {
  if (!raw || typeof raw !== 'object') return null

  const data = raw as Partial<PersistedPanelLayout>
  if (
    data.version !== 1 ||
    !Array.isArray(data.panelTabs) ||
    !data.activeTabId ||
    typeof data.activeTabId !== 'object'
  ) {
    return null
  }

  const seenIds = new Set<string>()
  const panelTabs: PersistedPanelTab[] = []
  for (const item of data.panelTabs) {
    if (!item || typeof item !== 'object') continue
    const tab = item as Partial<PersistedPanelTab>
    if (typeof tab.id !== 'string' || !tab.id || seenIds.has(tab.id)) continue
    if (!isPersistedPanelTabType(tab.type) || !isPanelPosition(tab.position)) continue
    if (tab.title !== undefined && typeof tab.title !== 'string') continue
    seenIds.add(tab.id)
    panelTabs.push({ id: tab.id, type: tab.type, position: tab.position, title: tab.title })
  }

  return {
    version: 1,
    panelTabs,
    activeTabId: {
      bottom: typeof data.activeTabId.bottom === 'string' ? data.activeTabId.bottom : null,
      right: typeof data.activeTabId.right === 'string' ? data.activeTabId.right : null,
    },
    rightPanelOpen: data.rightPanelOpen === true,
    bottomPanelOpen: data.bottomPanelOpen === true,
    rightPanelSessions: sanitizeRightPanelSessions(data.rightPanelSessions),
  }
}

function sanitizeRightPanelSessions(raw: unknown): Record<string, PersistedRightPanelSessionState> {
  if (!raw || typeof raw !== 'object') return {}
  const sessions: Record<string, PersistedRightPanelSessionState> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const entry = value as Partial<PersistedRightPanelSessionState>
    sessions[key] = {
      open: entry.open === true,
      activeTabId: typeof entry.activeTabId === 'string' && entry.activeTabId ? entry.activeTabId : null,
    }
  }
  return sessions
}

function sanitizePersistedTerminalLayoutMap(raw: unknown): PersistedTerminalLayoutMap {
  if (!raw || typeof raw !== 'object') {
    return { version: 1, directories: {} }
  }

  const data = raw as Partial<PersistedTerminalLayoutMap>
  if (data.version !== 1 || !data.directories || typeof data.directories !== 'object') {
    return { version: 1, directories: {} }
  }

  const directories: Record<string, PersistedTerminalDirectoryLayout> = {}

  for (const [directory, value] of Object.entries(data.directories)) {
    if (!directory || !value || typeof value !== 'object') continue
    const entry = value as Partial<PersistedTerminalDirectoryLayout>
    const rawOrder = entry.order
    const rawActiveTabId = entry.activeTabId
    if (!rawOrder || typeof rawOrder !== 'object' || !rawActiveTabId || typeof rawActiveTabId !== 'object') continue

    const order = {
      bottom: Array.isArray(rawOrder.bottom)
        ? rawOrder.bottom.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [],
      right: Array.isArray(rawOrder.right)
        ? rawOrder.right.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [],
    }

    const sessions: Record<string, PersistedTerminalSessionState> = {}
    const rawSessions = entry.sessions
    if (rawSessions && typeof rawSessions === 'object') {
      for (const [id, session] of Object.entries(rawSessions)) {
        if (!id || !session || typeof session !== 'object') continue
        const data = session as Partial<PersistedTerminalSessionState>
        sessions[id] = {
          title: typeof data.title === 'string' ? data.title : undefined,
          shellTitle: typeof data.shellTitle === 'string' ? data.shellTitle : undefined,
          customTitle: typeof data.customTitle === 'string' ? data.customTitle : undefined,
          buffer: typeof data.buffer === 'string' ? data.buffer : undefined,
          scrollY: typeof data.scrollY === 'number' ? data.scrollY : undefined,
          cursor: typeof data.cursor === 'number' ? data.cursor : undefined,
          rows: typeof data.rows === 'number' ? data.rows : undefined,
          cols: typeof data.cols === 'number' ? data.cols : undefined,
        }
      }
    }

    directories[directory] = {
      order,
      activeTabId: {
        bottom: typeof rawActiveTabId.bottom === 'string' ? rawActiveTabId.bottom : null,
        right: typeof rawActiveTabId.right === 'string' ? rawActiveTabId.right : null,
      },
      sessions,
    }
  }

  return { version: 1, directories }
}

export class LayoutStore {
  private state: LayoutState = {
    panelTabs: [
      // 默认 tabs: files 和 changes 在右侧面板
      { id: 'files', type: 'files', position: 'right', previewFile: null, previewFiles: [] },
      { id: 'changes', type: 'changes', position: 'right' },
    ],
    activeTabId: {
      bottom: null,
      right: 'files',
    },
    sidebarExpanded: true,
    sidebarFolderRecents: false,
    sidebarFolderRecentsShowDiff: true,
    sidebarChildSessions: 'active',
    sidebarProjectSortField: DEFAULT_PROJECT_SORT_FIELD,
    sidebarProjectSortDesc: DEFAULT_PROJECT_SORT_DESC,
    sidebarExpandedProjects: [],
    sendOnEnter: true,
    queueFollowupMessages: false,
    inputHistoryScope: 'session',
    inputHistoryLimit: 100,
    inputHistoryEmptyOnly: true,
    promptStashEnabled: true,
    rightPanelOpen: false,
    rightPanelWidth: 450,
    rightPanelSessionKey: null,
    rightPanelSessions: {},
    bottomPanelOpen: false,
    bottomPanelHeight: 250,
    wakeLock: false,
    terminalCopyOnSelect: false,
    terminalRightClickPaste: false,
  }
  private subscribers = new Set<Subscriber>()
  private currentTerminalDirectory: string | null = null
  private lastTerminalPersistDirectory: string | null = null
  private lastTerminalPersistPayload: PersistedTerminalDirectoryLayout | null = null

  private lastPanelPersistPayload: string | null = null

  private persistPanelLayout() {
    try {
      const persisted: PersistedPanelLayout = {
        version: 1,
        panelTabs: this.state.panelTabs
          .filter((tab): tab is PanelTab & { type: PersistedPanelTabType } => isPersistedPanelTabType(tab.type))
          .map(tab => ({
            id: tab.id,
            type: tab.type,
            position: tab.position,
            title: tab.title,
          })),
        activeTabId: { ...this.state.activeTabId },
        rightPanelOpen: this.state.rightPanelOpen,
        bottomPanelOpen: this.state.bottomPanelOpen,
        rightPanelSessions: this.state.rightPanelSessions,
      }
      const serialized = JSON.stringify(persisted)
      if (serialized === this.lastPanelPersistPayload) return
      localStorage.setItem(STORAGE_KEY_PANEL_LAYOUT, serialized)
      this.lastPanelPersistPayload = serialized
    } catch {
      // ignore
    }
  }

  private readTerminalLayoutMap(): PersistedTerminalLayoutMap {
    try {
      return sanitizePersistedTerminalLayoutMap(JSON.parse(localStorage.getItem(STORAGE_KEY_TERMINAL_LAYOUT) ?? 'null'))
    } catch {
      return { version: 1, directories: {} }
    }
  }

  private buildTerminalDirectoryLayout(): PersistedTerminalDirectoryLayout {
    return {
      order: {
        bottom: this.getTabsForPosition('bottom').map(tab => tab.id),
        right: this.getTabsForPosition('right').map(tab => tab.id),
      },
      activeTabId: { ...this.state.activeTabId },
      sessions: Object.fromEntries(
        this.state.panelTabs
          .filter((tab): tab is PanelTab & { type: 'terminal' } => tab.type === 'terminal')
          .map(tab => [
            tab.id,
            {
              title: tab.title,
              shellTitle: tab.shellTitle,
              customTitle: tab.customTitle,
              buffer: tab.buffer,
              scrollY: tab.scrollY,
              cursor: tab.cursor,
              rows: tab.rows,
              cols: tab.cols,
            },
          ]),
      ),
    }
  }

  private persistTerminalLayout() {
    if (!this.currentTerminalDirectory) return
    const directory = this.currentTerminalDirectory
    const payload = this.buildTerminalDirectoryLayout()

    // 该目录的终端载荷未变 → 跳过整份 map 的 parse / stringify / 写盘。
    // notify() 会被大量与终端无关的布局变化触发,这里是主要收益点。
    if (
      this.lastTerminalPersistDirectory === directory &&
      isSamePersistedTerminalDirectoryLayout(this.lastTerminalPersistPayload, payload)
    ) {
      return
    }

    try {
      const layoutMap = this.readTerminalLayoutMap()
      layoutMap.directories[directory] = payload
      localStorage.setItem(STORAGE_KEY_TERMINAL_LAYOUT, JSON.stringify(layoutMap))
      this.lastTerminalPersistDirectory = directory
      this.lastTerminalPersistPayload = payload
    } catch {
      // ignore
    }
  }

  constructor() {
    this.restoreFromStorage()
  }

  /**
   * 从 localStorage 重新读取受同步管理的偏好。
   *
   * 偏好同步引擎在拉取到别的端的改动后直接写 localStorage，本 store 只在构造时
   * 读过一次，不重读就会停在旧值 —— 表现为「另一台改了排序/开关，这边切换主机
   * 才生效」。由同步层在拉取后调用本方法即可保持一致。
   */
  reloadFromStorage(): void {
    const before = JSON.stringify(this.state)
    this.restoreFromStorage()
    if (JSON.stringify(this.state) !== before) this.subscribers.forEach(fn => fn())
  }

  /**
   * 侧栏是否处于「移动端 overlay」形态。
   *
   * 移动端的侧栏是覆盖层 + 手势翻页的临时状态，与桌面端 docked 侧栏的「用户偏好」
   * 语义不同：同步拉取读到的持久化值不应改写它，否则手机会在每次同步时被弹开
   * （用户报的「关掉后随同步重复出现」）。由 App 在进入移动端布局时置位。
   */
  private sidebarExpandedIsTransient = false

  setSidebarExpandedTransientMode(transient: boolean): void {
    this.sidebarExpandedIsTransient = transient
  }

  /** 从 localStorage 恢复状态（构造与 reloadFromStorage 共用）。 */
  private restoreFromStorage(): void {
    this.lastPanelPersistPayload = null
    try {
      // 侧边栏：移动端 overlay 形态下跳过，避免同步值覆盖临时交互状态
      if (!this.sidebarExpandedIsTransient) {
        const savedSidebar = localStorage.getItem(STORAGE_KEY_SIDEBAR)
        if (savedSidebar !== null) {
          this.state.sidebarExpanded = savedSidebar !== 'false'
        }
      }

      const savedFolderRecents = localStorage.getItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS)
      if (savedFolderRecents !== null) {
        this.state.sidebarFolderRecents = savedFolderRecents === 'true'
      }

      const savedFolderRecentsShowDiff = localStorage.getItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS_SHOW_DIFF)
      if (savedFolderRecentsShowDiff !== null) {
        this.state.sidebarFolderRecentsShowDiff = savedFolderRecentsShowDiff !== 'false'
      }

      // 兼容旧值：旧开关 true = 始终显示（all），false = 仅活跃（active）
      const savedShowChildSessions = localStorage.getItem(STORAGE_KEY_SIDEBAR_SHOW_CHILD_SESSIONS)
      if (savedShowChildSessions !== null) {
        if (savedShowChildSessions === 'true') this.state.sidebarChildSessions = 'all'
        else if (savedShowChildSessions === 'false') this.state.sidebarChildSessions = 'active'
        else if (isChildSessionsDisplayMode(savedShowChildSessions)) {
          this.state.sidebarChildSessions = savedShowChildSessions
        }
      }

      // 项目排序偏好存成 JSON（沿用旧键以兼容历史设置）；解析失败/字段非法时
      // 保持默认（updated + 倒序）
      try {
        const rawSort = localStorage.getItem(STORAGE_KEY_SIDEBAR_PROJECT_SORT)
        if (rawSort !== null) {
          const parsed = JSON.parse(rawSort) as { field?: unknown; desc?: unknown }
          if (isSessionSortField(parsed?.field)) {
            this.state.sidebarProjectSortField = parsed.field
          }
          if (typeof parsed?.desc === 'boolean') {
            this.state.sidebarProjectSortDesc = parsed.desc
          }
        }
      } catch {
        // ignore malformed preference
      }

      // 展开的项目键（`主机::项目名`，见 utils/projectExpandKeys）。
      // 旧版本只存裸项目名，升级时归给当前活动主机：跨主机同名项目共用状态的
      // 问题正是裸名导致的，不迁移会让已有展开状态全部失效（看起来像"状态丢了"）。
      try {
        const rawExpanded = localStorage.getItem(STORAGE_KEY_SIDEBAR_EXPANDED_PROJECTS)
        if (rawExpanded !== null) {
          const parsed = JSON.parse(rawExpanded) as unknown
          if (Array.isArray(parsed)) {
            const raw = parsed.filter((item): item is string => typeof item === 'string')
            const migrated = migrateProjectExpandKeys(raw, serverStore.getActiveServerId())
            this.state.sidebarExpandedProjects = migrated.values
            if (migrated.changed) {
              localStorage.setItem(STORAGE_KEY_SIDEBAR_EXPANDED_PROJECTS, JSON.stringify(migrated.values))
            }
          }
        }
      } catch {
        // ignore malformed preference
      }

      const savedSendOnEnter = localStorage.getItem(STORAGE_KEY_SEND_ON_ENTER)
      if (savedSendOnEnter !== null) {
        this.state.sendOnEnter = savedSendOnEnter !== 'false'
      }

      const savedQueueFollowup = localStorage.getItem(STORAGE_KEY_QUEUE_FOLLOWUP)
      if (savedQueueFollowup !== null) {
        this.state.queueFollowupMessages = savedQueueFollowup === 'true'
      }

      const savedHistoryScope = localStorage.getItem(STORAGE_KEY_INPUT_HISTORY_SCOPE)
      if (savedHistoryScope === 'all' || savedHistoryScope === 'session') {
        this.state.inputHistoryScope = savedHistoryScope
      }

      const savedHistoryLimit = Number.parseInt(localStorage.getItem(STORAGE_KEY_INPUT_HISTORY_LIMIT) ?? '', 10)
      if (Number.isFinite(savedHistoryLimit) && savedHistoryLimit >= 10 && savedHistoryLimit <= 500) {
        this.state.inputHistoryLimit = savedHistoryLimit
      }

      const savedHistoryEmptyOnly = localStorage.getItem(STORAGE_KEY_INPUT_HISTORY_EMPTY_ONLY)
      if (savedHistoryEmptyOnly !== null) {
        this.state.inputHistoryEmptyOnly = savedHistoryEmptyOnly !== 'false'
      }

      const savedPromptStash = localStorage.getItem(STORAGE_KEY_PROMPT_STASH)
      if (savedPromptStash !== null) {
        this.state.promptStashEnabled = savedPromptStash !== 'false'
      }

      const savedWakeLock = localStorage.getItem(STORAGE_KEY_WAKE_LOCK)
      if (savedWakeLock !== null) {
        this.state.wakeLock = savedWakeLock === 'true'
      }

      const savedTerminalCopyOnSelect = localStorage.getItem(STORAGE_KEY_TERMINAL_COPY_ON_SELECT)
      if (savedTerminalCopyOnSelect !== null) {
        this.state.terminalCopyOnSelect = savedTerminalCopyOnSelect === 'true'
      }

      const savedTerminalRightClickPaste = localStorage.getItem(STORAGE_KEY_TERMINAL_RIGHT_CLICK_PASTE)
      if (savedTerminalRightClickPaste !== null) {
        this.state.terminalRightClickPaste = savedTerminalRightClickPaste === 'true'
      }

      // 右侧面板宽度
      const savedWidth = localStorage.getItem(STORAGE_KEY_RIGHT_PANEL_WIDTH)
      if (savedWidth) {
        const width = parseInt(savedWidth)
        if (!isNaN(width) && width >= 160 && width <= MAX_RIGHT_PANEL_WIDTH) {
          this.state.rightPanelWidth = width
        }
      }

      // 底部面板高度
      const savedBottomHeight = localStorage.getItem(STORAGE_KEY_BOTTOM_PANEL_HEIGHT)
      if (savedBottomHeight) {
        const height = parseInt(savedBottomHeight)
        if (!isNaN(height) && height >= 100 && height <= 500) {
          this.state.bottomPanelHeight = height
        }
      }

      const savedPanelLayout = localStorage.getItem(STORAGE_KEY_PANEL_LAYOUT)
      if (savedPanelLayout) {
        const restored = sanitizePersistedPanelLayout(JSON.parse(savedPanelLayout))
        if (restored) {
          this.state.panelTabs = restored.panelTabs.map(normalizePersistedPanelTab)
          this.state.activeTabId = { ...restored.activeTabId }
          this.state.rightPanelOpen = restored.rightPanelOpen
          this.state.bottomPanelOpen = restored.bottomPanelOpen
          this.state.rightPanelSessions = restored.rightPanelSessions
        }
      }
    } catch {
      // ignore
    }
  }

  // ============================================
  // Subscription
  // ============================================

  subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }

  private notify() {
    this.rememberRightPanelSessionState()
    this.persistPanelLayout()
    this.persistTerminalLayout()
    this.subscribers.forEach(fn => fn())
  }

  private rememberRightPanelSessionState() {
    const key = this.state.rightPanelSessionKey
    if (key === null) return
    const activeTabId = this.state.activeTabId.right
    const current = this.state.rightPanelSessions[key]
    if (current && current.open === this.state.rightPanelOpen && current.activeTabId === activeTabId) return
    this.state.rightPanelSessions = {
      ...this.state.rightPanelSessions,
      [key]: { open: this.state.rightPanelOpen, activeTabId },
    }
  }

  private pickDefaultRightTabId(): string | null {
    const rightTabs = this.getTabsForPosition('right')
    const preferred = rightTabs.find(tab => tab.type === 'files') ?? rightTabs.find(tab => tab.type === 'changes')
    if (preferred) return preferred.id
    const nonTimeline = rightTabs.find(tab => tab.type !== 'timeline')
    return (nonTimeline ?? rightTabs[0])?.id ?? null
  }

  syncRightPanelSession(sessionKey: string | null) {
    const nextKey = sessionKey ?? ''
    if (this.state.rightPanelSessionKey === nextKey) return
    this.rememberRightPanelSessionState()
    const previousKey = this.state.rightPanelSessionKey
    const hasSaved = Object.prototype.hasOwnProperty.call(this.state.rightPanelSessions, nextKey)
    this.state.rightPanelSessionKey = nextKey
    if (hasSaved) {
      const saved = this.state.rightPanelSessions[nextKey]
      this.state.rightPanelOpen = saved.open
      const savedTab = saved.activeTabId
        ? this.state.panelTabs.find(tab => tab.id === saved.activeTabId && tab.position === 'right')
        : undefined
      this.state.activeTabId.right = savedTab ? savedTab.id : this.pickDefaultRightTabId()
    } else if (previousKey === null && Object.keys(this.state.rightPanelSessions).length === 0) {
      this.state.rightPanelSessions = {
        ...this.state.rightPanelSessions,
        [nextKey]: { open: this.state.rightPanelOpen, activeTabId: this.state.activeTabId.right },
      }
    } else {
      this.state.rightPanelOpen = false
      this.state.activeTabId.right = this.pickDefaultRightTabId()
    }
    this.notify()
  }

  // ============================================
  // Sidebar
  // ============================================

  getSidebarExpanded(): boolean {
    return this.state.sidebarExpanded
  }

  setSidebarExpanded(expanded: boolean) {
    // 移动端 overlay 形态下，任何调用方都不该写同步键：委托给 transient，
    // 避免「别处调用持久化 setter」把移动端拖回同步语义。
    if (this.sidebarExpandedIsTransient) {
      this.setSidebarExpandedTransient(expanded)
      return
    }
    if (this.state.sidebarExpanded === expanded) return
    this.state.sidebarExpanded = expanded
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR, String(expanded))
    } catch {
      // ignore
    }
    this.notify()
  }

  /**
   * 只改内存、不落盘、不参与同步地设置侧栏展开。
   *
   * 移动端的侧栏是手势翻页的临时状态：它由 overlay 覆盖显示，开合属于浏览动作，
   * 不是用户偏好。若走 setSidebarExpanded 会写入同步键，手机每次关侧栏都会把
   * 桌面端的侧栏一起关掉；反过来同步拉取又会把手机侧栏弹开（表现为「关掉后随
   * 同步反复出现」）。桌面端的 docked 侧栏才是真正的偏好，仍走持久化那条路。
   */
  setSidebarExpandedTransient(expanded: boolean) {
    this.sidebarExpandedIsTransient = true
    if (this.state.sidebarExpanded === expanded) return
    this.state.sidebarExpanded = expanded
    this.notify()
  }

  setSidebarFolderRecents(enabled: boolean) {
    if (this.state.sidebarFolderRecents === enabled) return
    this.state.sidebarFolderRecents = enabled
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS, String(enabled))
    } catch {
      // ignore
    }
    this.notify()
  }

  setSidebarFolderRecentsShowDiff(enabled: boolean) {
    if (this.state.sidebarFolderRecentsShowDiff === enabled) return
    this.state.sidebarFolderRecentsShowDiff = enabled
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS_SHOW_DIFF, String(enabled))
    } catch {
      // ignore
    }
    this.notify()
  }

  setSidebarChildSessions(mode: ChildSessionsDisplayMode) {
    if (this.state.sidebarChildSessions === mode) return
    this.state.sidebarChildSessions = mode
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_SHOW_CHILD_SESSIONS, mode)
      notifyPerServerStorageChanged()
    } catch {
      /* ignore */
    }
    this.notify()
  }

  /** 设置项目文件夹排序字段与方向（会话列表固定置顶，不受此偏好影响）。 */
  setSidebarProjectSort(field: SessionSortField, desc: boolean) {
    if (this.state.sidebarProjectSortField === field && this.state.sidebarProjectSortDesc === desc) return
    this.state.sidebarProjectSortField = field
    this.state.sidebarProjectSortDesc = desc
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_PROJECT_SORT, JSON.stringify({ field, desc }))
      notifyPerServerStorageChanged()
    } catch {
      /* ignore */
    }
    this.notify()
  }

  /** 设置侧栏展开的项目名列表（项目行的展开/收起）。 */
  setSidebarExpandedProjects(names: string[]) {
    if (
      this.state.sidebarExpandedProjects.length === names.length &&
      this.state.sidebarExpandedProjects.every((name, index) => name === names[index])
    ) {
      return
    }

    /**
     * 记录「用户主动收起的项」。
     *
     * 收起状态不同步：同步层只做上行合并（展开会传出去），但拉取时无法仅凭
     * 数组区分「服务端独有（另一端新展开）」与「本端刚收起、服务端还留着」。
     * 这份本地记录消除了歧义 —— 它存的是用户明确的收起意图，不参与同步。
     * 展开回某项时从记录里移除，避免永久挡住之后再被同步展开。
     */
    const previous = new Set(this.state.sidebarExpandedProjects)
    const nextSet = new Set(names)
    const removed = [...previous].filter(name => !nextSet.has(name))
    if (removed.length > 0) {
      const existing = readLocalCollapsedExpandedProjects()
      const merged = Array.from(new Set([...existing.filter(name => !nextSet.has(name)), ...removed]))
      writeLocalCollapsedExpandedProjects(merged)
    } else if (names.length > 0) {
      // 重新展开：清掉对应的收起记录
      const existing = readLocalCollapsedExpandedProjects()
      if (existing.length > 0) {
        const kept = existing.filter(name => !nextSet.has(name))
        if (kept.length !== existing.length) writeLocalCollapsedExpandedProjects(kept)
      }
    }

    this.state.sidebarExpandedProjects = [...names]
    try {
      localStorage.setItem(STORAGE_KEY_SIDEBAR_EXPANDED_PROJECTS, JSON.stringify(this.state.sidebarExpandedProjects))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setSendOnEnter(enabled: boolean) {
    if (this.state.sendOnEnter === enabled) return
    this.state.sendOnEnter = enabled
    try {
      localStorage.setItem(STORAGE_KEY_SEND_ON_ENTER, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setQueueFollowupMessages(enabled: boolean) {
    if (this.state.queueFollowupMessages === enabled) return
    this.state.queueFollowupMessages = enabled
    try {
      localStorage.setItem(STORAGE_KEY_QUEUE_FOLLOWUP, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setInputHistoryScope(scope: 'session' | 'all') {
    if (this.state.inputHistoryScope === scope) return
    this.state.inputHistoryScope = scope
    try {
      localStorage.setItem(STORAGE_KEY_INPUT_HISTORY_SCOPE, scope)
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setInputHistoryLimit(limit: number) {
    const next = Math.min(Math.max(Math.round(limit), 10), 500)
    if (this.state.inputHistoryLimit === next) return
    this.state.inputHistoryLimit = next
    try {
      localStorage.setItem(STORAGE_KEY_INPUT_HISTORY_LIMIT, String(next))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setInputHistoryEmptyOnly(enabled: boolean) {
    if (this.state.inputHistoryEmptyOnly === enabled) return
    this.state.inputHistoryEmptyOnly = enabled
    try {
      localStorage.setItem(STORAGE_KEY_INPUT_HISTORY_EMPTY_ONLY, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setPromptStashEnabled(enabled: boolean) {
    if (this.state.promptStashEnabled === enabled) return
    this.state.promptStashEnabled = enabled
    try {
      localStorage.setItem(STORAGE_KEY_PROMPT_STASH, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setWakeLock(enabled: boolean) {
    if (this.state.wakeLock === enabled) return
    this.state.wakeLock = enabled
    try {
      localStorage.setItem(STORAGE_KEY_WAKE_LOCK, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setTerminalCopyOnSelect(enabled: boolean) {
    if (this.state.terminalCopyOnSelect === enabled) return
    this.state.terminalCopyOnSelect = enabled
    try {
      localStorage.setItem(STORAGE_KEY_TERMINAL_COPY_ON_SELECT, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  setTerminalRightClickPaste(enabled: boolean) {
    if (this.state.terminalRightClickPaste === enabled) return
    this.state.terminalRightClickPaste = enabled
    try {
      localStorage.setItem(STORAGE_KEY_TERMINAL_RIGHT_CLICK_PASTE, String(enabled))
    } catch {
      /* ignore */
    }
    this.notify()
  }

  toggleSidebar() {
    this.setSidebarExpanded(!this.state.sidebarExpanded)
  }

  // ============================================
  // 辅助方法
  // ============================================

  /** 设置指定位置面板的开关状态 */
  private setPanelOpen(position: PanelPosition, open: boolean) {
    if (position === 'bottom') {
      this.state.bottomPanelOpen = open
    } else {
      this.state.rightPanelOpen = open
    }
  }

  // ============================================
  // 新的统一 Panel Tab API
  // ============================================

  // 获取指定位置的所有 tabs
  getTabsForPosition(position: PanelPosition): PanelTab[] {
    return this.state.panelTabs.filter(t => t.position === position)
  }

  // 获取指定位置的活动 tab
  getActiveTab(position: PanelPosition): PanelTab | null {
    const activeId = this.state.activeTabId[position]
    if (!activeId) return null
    return this.state.panelTabs.find(t => t.id === activeId && t.position === position) ?? null
  }

  // 设置活动 tab
  setActiveTab(position: PanelPosition, tabId: string) {
    const tab = this.state.panelTabs.find(t => t.id === tabId && t.position === position)
    if (tab) {
      this.state.activeTabId[position] = tabId
      this.notify()
    }
  }

  // 添加新 tab
  addTab(tab: Omit<PanelTab, 'id'> & { id?: string }, openPanel = true) {
    const id = tab.id ?? `${tab.type}-${Date.now()}`
    const newTab: PanelTab = { ...tab, id }
    this.state.panelTabs.push(newTab)
    this.state.activeTabId[tab.position] = id

    if (openPanel) {
      this.setPanelOpen(tab.position, true)
    }
    this.notify()
    return id
  }

  /**
   * 添加单例 tab（同一位置同类型只允许一个）
   * 如果已存在则激活，否则创建新的
   */
  private addSingletonTab(type: PanelTab['type'], position: PanelPosition, fixedId?: string): string {
    const existing = this.state.panelTabs.find(t => t.type === type && t.position === position)
    if (existing) {
      this.setActiveTab(position, existing.id)
      this.setPanelOpen(position, true)
      this.notify()
      return existing.id
    }
    return this.addTab({ type, position, ...(fixedId && { id: fixedId }) })
  }

  // 添加 Files 标签
  addFilesTab(position: PanelPosition) {
    return this.addTab({ type: 'files', position, previewFile: null, previewFiles: [] })
  }

  // 添加 Changes 标签
  addChangesTab(position: PanelPosition) {
    return this.addTab({ type: 'changes', position })
  }

  // 添加 MCP 标签
  addMcpTab(position: PanelPosition) {
    return this.addSingletonTab('mcp', position, 'mcp')
  }

  // 添加 Skill 标签
  addSkillTab(position: PanelPosition) {
    return this.addSingletonTab('skill', position, 'skill')
  }

  // 添加 Worktree 标签
  addWorktreeTab(position: PanelPosition) {
    return this.addSingletonTab('worktree', position, 'worktree')
  }

  // 添加步级统计标签
  addStatsTab(position: PanelPosition = 'right') {
    return this.addSingletonTab('stats', position, 'stats')
  }

  // 添加时间线（任务树）标签
  addTimelineTab(position: PanelPosition = 'right') {
    return this.addSingletonTab('timeline', position, 'timeline')
  }

  // 打开或聚焦侧边对话标签
  openSidechatTab(params: {
    sessionId: string
    parentSessionId?: string
    title?: string
    directory?: string
    serverId?: string
    anchorMessageCount?: number
    position?: PanelPosition
  }) {
    const position = params.position ?? 'right'
    const existing = this.state.panelTabs.find(t => t.type === 'sidechat' && t.sidechatSessionId === params.sessionId)
    if (existing) {
      if (params.title) existing.title = params.title
      if (params.directory) existing.sidechatDirectory = params.directory
      if (params.serverId) existing.serverId = params.serverId
      this.state.activeTabId[existing.position] = existing.id
      this.setPanelOpen(existing.position, true)
      this.notify()
      return existing.id
    }
    return this.addTab({
      id: `sidechat-${params.sessionId}`,
      type: 'sidechat',
      position,
      sidechatSessionId: params.sessionId,
      sidechatParentSessionId: params.parentSessionId,
      sidechatDirectory: params.directory,
      sidechatAnchorMessageCount: params.anchorMessageCount,
      title: params.title,
      serverId: params.serverId,
    })
  }

  // 移除 tab
  removeTab(tabId: string) {
    const index = this.state.panelTabs.findIndex(t => t.id === tabId)
    if (index === -1) return

    const tab = this.state.panelTabs[index]
    const position = tab.position
    this.state.panelTabs.splice(index, 1)

    // 如果关闭的是当前活动 tab，切换到同位置的相邻 tab
    if (this.state.activeTabId[position] === tabId) {
      const remainingTabs = this.getTabsForPosition(position)
      const newIndex = Math.min(index, remainingTabs.length - 1)
      this.state.activeTabId[position] = remainingTabs[newIndex]?.id ?? null
    }

    // 如果该位置没有 tab 了，关闭面板
    if (this.getTabsForPosition(position).length === 0) {
      this.setPanelOpen(position, false)
    }

    this.notify()
  }

  // 更新 tab 属性
  updateTab(tabId: string, updates: Partial<Omit<PanelTab, 'id' | 'type'>>) {
    const tab = this.state.panelTabs.find(t => t.id === tabId)
    if (tab) {
      Object.assign(tab, updates)
      this.notify()
    }
  }

  // 移动 tab 到另一个位置
  moveTab(tabId: string, toPosition: PanelPosition) {
    const tab = this.state.panelTabs.find(t => t.id === tabId)
    if (!tab || tab.position === toPosition) return

    const fromPosition = tab.position

    // 更新位置
    tab.position = toPosition

    // 更新活动状态
    // 如果原位置的 activeTab 是这个 tab，切换到其他 tab
    if (this.state.activeTabId[fromPosition] === tabId) {
      const remainingTabs = this.getTabsForPosition(fromPosition)
      this.state.activeTabId[fromPosition] = remainingTabs[0]?.id ?? null
    }

    // 新位置设为活动
    this.state.activeTabId[toPosition] = tabId

    // 打开目标面板
    if (toPosition === 'bottom') {
      this.state.bottomPanelOpen = true
    } else {
      this.state.rightPanelOpen = true
    }

    // 如果原位置空了，关闭面板
    if (this.getTabsForPosition(fromPosition).length === 0) {
      if (fromPosition === 'bottom') {
        this.state.bottomPanelOpen = false
      } else {
        this.state.rightPanelOpen = false
      }
    }

    this.notify()
  }

  // 重新排序同位置的 tabs
  reorderTabs(position: PanelPosition, draggedId: string, targetId: string) {
    const tabs = this.state.panelTabs
    const draggedIndex = tabs.findIndex(t => t.id === draggedId && t.position === position)
    const targetIndex = tabs.findIndex(t => t.id === targetId && t.position === position)

    if (draggedIndex === -1 || targetIndex === -1 || draggedIndex === targetIndex) {
      return
    }

    const [draggedTab] = tabs.splice(draggedIndex, 1)
    tabs.splice(targetIndex, 0, draggedTab)

    this.notify()
  }

  // ============================================
  // 兼容旧 API - Right Panel
  // ============================================

  // 获取当前 rightPanelView (兼容)
  get rightPanelView(): RightPanelView {
    const activeTab = this.getActiveTab('right')
    if (activeTab?.type === 'files' || activeTab?.type === 'changes') {
      return activeTab.type
    }
    return 'files'
  }

  toggleRightPanel(view?: RightPanelView) {
    if (view) {
      const currentView = this.rightPanelView
      if (view !== currentView) {
        this.setRightPanelView(view)
        this.state.rightPanelOpen = true
      } else if (this.state.rightPanelOpen) {
        this.state.rightPanelOpen = false
      } else {
        this.state.rightPanelOpen = true
      }
    } else {
      this.state.rightPanelOpen = !this.state.rightPanelOpen
    }
    this.notify()
  }

  openRightPanel(view?: RightPanelView) {
    this.state.rightPanelOpen = true
    if (view) {
      this.setRightPanelView(view)
    } else {
      this.notify()
    }
  }

  closeRightPanel() {
    this.state.rightPanelOpen = false
    this.notify()
  }

  setRightPanelView(view: RightPanelView) {
    // 找到该 view 对应的 tab 并激活；若用户此前关闭了该 tab，自动新建并激活，避免右侧面板打开为空
    const tab = this.state.panelTabs.find(t => t.type === view && t.position === 'right')
    if (tab) {
      this.state.activeTabId.right = tab.id
      this.notify()
      return
    }
    if (view === 'files') {
      this.addFilesTab('right')
      return
    }
    if (view === 'changes') {
      this.addChangesTab('right')
      return
    }
    this.notify()
  }

  setRightPanelWidth(width: number) {
    this.state.rightPanelWidth = Math.min(Math.max(width, 160), MAX_RIGHT_PANEL_WIDTH)
    try {
      localStorage.setItem(STORAGE_KEY_RIGHT_PANEL_WIDTH, this.state.rightPanelWidth.toString())
    } catch {
      // ignore
    }
    this.notify()
  }

  // ============================================
  // File Preview Actions
  // ============================================

  openFilePreview(file: PreviewFile, position?: PanelPosition) {
    const targetPosition: PanelPosition =
      position ??
      (['right', 'bottom'] as const).find(pos => {
        const active = this.state.panelTabs.find(t => t.id === this.state.activeTabId[pos] && t.position === pos)
        return active?.type === 'files' || active?.type === 'file'
      }) ??
      'right'

    const existing = this.state.panelTabs.find(
      t => t.position === targetPosition && t.type === 'file' && t.previewFile?.path === file.path,
    )
    if (existing) {
      existing.previewFile = file
      existing.title = file.name
      this.state.activeTabId[targetPosition] = existing.id
      this.setPanelOpen(targetPosition, true)
      this.notify()
      return
    }

    const id = `file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const newTab: PanelTab = {
      id,
      type: 'file',
      position: targetPosition,
      title: file.name,
      previewFile: file,
    }
    this.state.panelTabs = [...this.state.panelTabs, newTab]
    this.state.activeTabId[targetPosition] = id
    this.setPanelOpen(targetPosition, true)
    this.notify()
  }

  /**
   * 在 Changes 面板定位到某个文件的 diff。
   *
   * 消息里的文件变更 chip 点击后调用：打开右侧（或指定位置）的 changes tab，
   * 并把要展开的文件写进 `revealFile`，由面板消费后选中并滚动到该文件。
   * 与 openFilePreview 的区别是落到 diff 视图而非文件内容预览。
   */
  revealChangesFile(filePath: string, position: PanelPosition = 'right'): void {
    if (!filePath) return
    const targetTab = this.getTargetChangesTab(position)
    if (!targetTab) return

    targetTab.revealFile = filePath
    this.state.activeTabId[targetTab.position] = targetTab.id
    this.setPanelOpen(targetTab.position, true)
    this.notify()
  }

  /** 面板消费定位请求后调用，清掉瞬时字段，避免重复定位。 */
  consumeRevealFile(tabId: string): void {
    const tab = this.state.panelTabs.find(item => item.id === tabId && item.type === 'changes')
    if (!tab || !tab.revealFile) return
    tab.revealFile = null
    this.notify()
  }

  private getTargetChangesTab(position?: PanelPosition): PanelTab | null {
    if (position) {
      const activeId = this.state.activeTabId[position]
      const activeChangesTab = this.state.panelTabs.find(
        t => t.id === activeId && t.type === 'changes' && t.position === position,
      )
      if (activeChangesTab) return activeChangesTab

      const changesTab = this.state.panelTabs.find(t => t.type === 'changes' && t.position === position)
      if (changesTab) return changesTab

      const id = this.addChangesTab(position)
      return this.state.panelTabs.find(t => t.id === id) ?? null
    }

    const preferred = (['right', 'bottom'] as const)
      .map(pos =>
        this.state.panelTabs.find(
          t => t.id === this.state.activeTabId[pos] && t.type === 'changes' && t.position === pos,
        ),
      )
      .find(Boolean)
    if (preferred) return preferred

    return this.state.panelTabs.find(t => t.type === 'changes') ?? null
  }

  activateFilePreview(tabId: string, path: string) {
    const tab = this.state.panelTabs.find(item => item.id === tabId && item.type === 'files')
    const file = tab?.previewFiles?.find(item => item.path === path)
    if (!tab || !file) return
    tab.previewFile = file
    this.notify()
  }

  closeFilePreview(tabId: string, path?: string) {
    const tab = this.state.panelTabs.find(item => item.id === tabId && item.type === 'files')
    const previewFiles = tab?.previewFiles
    const targetPath = path ?? tab?.previewFile?.path
    if (!tab || !previewFiles || !targetPath) return

    const index = previewFiles.findIndex(item => item.path === targetPath)
    if (index === -1) return

    const isActive = tab.previewFile?.path === targetPath
    const nextPreviewFiles = previewFiles.filter(item => item.path !== targetPath)

    tab.previewFiles = nextPreviewFiles

    if (nextPreviewFiles.length === 0) {
      tab.previewFile = null
    } else if (isActive) {
      const nextIndex = Math.min(index, nextPreviewFiles.length - 1)
      tab.previewFile = nextPreviewFiles[nextIndex] ?? null
    }

    this.notify()
  }

  closeAllFilePreviews(tabId: string) {
    const tab = this.state.panelTabs.find(item => item.id === tabId && item.type === 'files')
    if (!tab) return
    tab.previewFile = null
    tab.previewFiles = []
    this.notify()
  }

  reorderFilePreviews(tabId: string, draggedPath: string, targetPath: string) {
    const tab = this.state.panelTabs.find(item => item.id === tabId && item.type === 'files')
    const previewFiles = tab?.previewFiles
    if (!tab || !previewFiles) return

    const draggedIndex = previewFiles.findIndex(item => item.path === draggedPath)
    const targetIndex = previewFiles.findIndex(item => item.path === targetPath)

    if (draggedIndex === -1 || targetIndex === -1 || draggedIndex === targetIndex) return

    const nextPreviewFiles = [...previewFiles]
    const [dragged] = nextPreviewFiles.splice(draggedIndex, 1)
    nextPreviewFiles.splice(targetIndex, 0, dragged)
    tab.previewFiles = nextPreviewFiles
    this.notify()
  }

  // ============================================
  // 兼容旧 API - Bottom Panel
  // ============================================

  toggleBottomPanel() {
    this.state.bottomPanelOpen = !this.state.bottomPanelOpen
    this.notify()
  }

  openBottomPanel() {
    this.state.bottomPanelOpen = true
    this.notify()
  }

  closeBottomPanel() {
    this.state.bottomPanelOpen = false
    this.notify()
  }

  setBottomPanelHeight(height: number) {
    this.state.bottomPanelHeight = height
    try {
      localStorage.setItem('opencode-bottom-panel-height', height.toString())
    } catch {
      // ignore
    }
    this.notify()
  }

  // ============================================
  // 兼容旧 API - Terminal Tabs
  // ============================================

  setCurrentTerminalDirectory(directory?: string) {
    this.currentTerminalDirectory = directory || null
  }

  syncTerminalSessions(directory: string | undefined, sessions: TerminalTab[]) {
    this.currentTerminalDirectory = directory || null

    const layoutMap = this.readTerminalLayoutMap()
    const savedLayout = directory ? layoutMap.directories[directory] : undefined
    const existingTerminalById = new Map(
      this.state.panelTabs.filter(tab => tab.type === 'terminal').map(tab => [tab.id, tab]),
    )
    const sessionById = new Map(
      sessions.map(session => [
        session.id,
        buildTerminalPanelTab(
          {
            ...session,
            ...savedLayout?.sessions?.[session.id],
          },
          'bottom',
          existingTerminalById.get(session.id),
        ),
      ]),
    )

    const nonTerminalTabs = this.state.panelTabs.filter(tab => tab.type !== 'terminal')
    const nonTerminalById = new Map(nonTerminalTabs.map(tab => [tab.id, tab]))

    const orderByPosition: Record<PanelPosition, string[]> = {
      bottom: savedLayout?.order.bottom ? [...savedLayout.order.bottom] : [],
      right: savedLayout?.order.right ? [...savedLayout.order.right] : [],
    }

    for (const position of PANEL_POSITIONS) {
      const currentIds = nonTerminalTabs.filter(tab => tab.position === position).map(tab => tab.id)
      for (const id of currentIds) {
        if (!orderByPosition[position].includes(id)) {
          orderByPosition[position].push(id)
        }
      }
    }

    const assignedTerminalIds = new Set<string>()
    const tabsByPosition: Record<PanelPosition, PanelTab[]> = {
      bottom: [],
      right: [],
    }

    for (const position of PANEL_POSITIONS) {
      for (const id of orderByPosition[position]) {
        const nonTerminalTab = nonTerminalById.get(id)
        if (nonTerminalTab && nonTerminalTab.position === position) {
          tabsByPosition[position].push(nonTerminalTab)
          continue
        }

        const terminalTab = sessionById.get(id)
        if (terminalTab && !assignedTerminalIds.has(id)) {
          tabsByPosition[position].push({ ...terminalTab, position })
          assignedTerminalIds.add(id)
        }
      }
    }

    for (const session of sessions) {
      if (assignedTerminalIds.has(session.id)) continue
      tabsByPosition.bottom.push(
        buildTerminalPanelTab(
          {
            ...session,
            ...savedLayout?.sessions?.[session.id],
          },
          'bottom',
          existingTerminalById.get(session.id),
        ),
      )
    }

    this.state.panelTabs = [...tabsByPosition.right, ...tabsByPosition.bottom]

    for (const position of PANEL_POSITIONS) {
      const currentActiveId = this.state.activeTabId[position]
      const hasCurrentActive = currentActiveId
        ? this.state.panelTabs.some(tab => tab.id === currentActiveId && tab.position === position)
        : false

      if (hasCurrentActive) {
        continue
      }

      const savedActiveId = savedLayout?.activeTabId[position]
      const hasSavedActive = savedActiveId
        ? this.state.panelTabs.some(tab => tab.id === savedActiveId && tab.position === position)
        : false

      this.state.activeTabId[position] = hasSavedActive
        ? (savedActiveId ?? null)
        : (this.getTabsForPosition(position)[0]?.id ?? null)
    }

    this.notify()
  }

  addTerminalTab(tab: TerminalTab, openPanel = true, position: PanelPosition = 'bottom') {
    const existing = this.state.panelTabs.find(t => t.id === tab.id && t.position === position)
    if (existing) {
      existing.shellTitle = existing.shellTitle ?? tab.shellTitle ?? tab.title
      if (!existing.customTitle) {
        existing.title = tab.title
      }
      existing.status = tab.status
      existing.ptyId = tab.id
      this.state.activeTabId[position] = tab.id
      if (openPanel) {
        this.setPanelOpen(position, true)
      }
      this.notify()
      return
    }

    this.addTab(buildTerminalPanelTab(tab, position), openPanel)
  }

  removeTerminalTab(id: string) {
    this.removeTab(id)
  }

  setActiveTerminal(id: string) {
    this.setActiveTab('bottom', id)
  }

  updateTerminalTab(id: string, updates: Partial<Omit<TerminalTab, 'id'>>) {
    this.updateTab(id, updates)
  }

  updateTerminalShellTitle(id: string, shellTitle: string, manualMode: boolean) {
    const tab = this.state.panelTabs.find(item => item.id === id && item.type === 'terminal')
    if (!tab) return
    tab.shellTitle = shellTitle
    if (!manualMode) {
      tab.title = shellTitle
    }
    this.notify()
  }

  updateTerminalCustomTitle(id: string, customTitle: string) {
    const tab = this.state.panelTabs.find(item => item.id === id && item.type === 'terminal')
    if (!tab) return
    tab.customTitle = customTitle
    tab.title = customTitle
    this.notify()
  }

  updateTerminalSnapshot(id: string, snapshot: Pick<PanelTab, 'buffer' | 'scrollY' | 'cursor' | 'rows' | 'cols'>) {
    const tab = this.state.panelTabs.find(item => item.id === id && item.type === 'terminal')
    if (!tab) return
    if (
      tab.buffer === snapshot.buffer &&
      tab.scrollY === snapshot.scrollY &&
      tab.cursor === snapshot.cursor &&
      tab.rows === snapshot.rows &&
      tab.cols === snapshot.cols
    ) {
      return
    }
    tab.buffer = snapshot.buffer
    tab.scrollY = snapshot.scrollY
    tab.cursor = snapshot.cursor
    tab.rows = snapshot.rows
    tab.cols = snapshot.cols
    this.notify()
  }

  syncTerminalTitleMode(manualMode: boolean) {
    let changed = false
    for (const tab of this.state.panelTabs) {
      if (tab.type !== 'terminal') continue
      const nextTitle = manualMode
        ? getResolvedTerminalTitle(tab)
        : (tab.shellTitle ?? tab.title ?? i18n.t('components:terminal.terminal'))
      if (tab.title !== nextTitle) {
        tab.title = nextTitle
        changed = true
      }
    }
    if (changed) {
      this.notify()
    }
  }

  reorderTerminalTabs(draggedId: string, targetId: string) {
    this.reorderTabs('bottom', draggedId, targetId)
  }

  getTerminalTabs(position: PanelPosition = 'bottom'): TerminalTab[] {
    return this.getTabsForPosition(position)
      .filter(t => t.type === 'terminal')
      .map(t => ({
        id: t.id,
        title: t.title ?? i18n.t('components:terminal.terminal'),
        status: t.status ?? 'connecting',
      }))
  }

  // 获取当前活动的终端 ID
  get activeTerminalId(): string | null {
    const activeTab = this.getActiveTab('bottom')
    if (activeTab?.type === 'terminal') {
      return activeTab.id
    }
    return null
  }

  getState() {
    return this.state
  }

  /** 导入备份：整体替换内存状态并通知订阅者（只写 localStorage 会让 UI 与再次导出继续用旧值） */
  replaceState(next: LayoutState) {
    this.state = next
    this.notify()
  }
}

export const layoutStore = new LayoutStore()

export interface LayoutBackup {
  sidebarExpanded: boolean
  sidebarFolderRecents: boolean
  sidebarFolderRecentsShowDiff: boolean
  sidebarChildSessions: ChildSessionsDisplayMode
  sidebarProjectSortField: SessionSortField
  sidebarProjectSortDesc: boolean
  sendOnEnter: boolean
  queueFollowupMessages?: boolean
  wakeLock: boolean
  rightPanelWidth: number
  bottomPanelHeight: number
  panelLayout: PersistedPanelLayout
  terminalLayout: PersistedTerminalLayoutMap
  sidebarWidth: number | null
}

function buildPersistedPanelLayout(state: LayoutState): PersistedPanelLayout {
  return {
    version: 1,
    panelTabs: state.panelTabs
      .filter((tab): tab is PanelTab & { type: PersistedPanelTabType } => isPersistedPanelTabType(tab.type))
      .map(tab => ({
        id: tab.id,
        type: tab.type,
        position: tab.position,
        title: tab.title,
      })),
    activeTabId: { ...state.activeTabId },
    rightPanelOpen: state.rightPanelOpen,
    bottomPanelOpen: state.bottomPanelOpen,
    rightPanelSessions: state.rightPanelSessions,
  }
}

export function exportLayoutBackup(): LayoutBackup {
  const state = layoutStore.getState()
  const rawSidebarWidth = localStorage.getItem(STORAGE_KEY_VIEWPORT_SIDEBAR_WIDTH)
  const sidebarWidth = rawSidebarWidth !== null ? Number.parseInt(rawSidebarWidth, 10) : null
  let terminalLayout: PersistedTerminalLayoutMap

  try {
    terminalLayout = sanitizePersistedTerminalLayoutMap(
      JSON.parse(localStorage.getItem(STORAGE_KEY_TERMINAL_LAYOUT) ?? 'null'),
    )
  } catch {
    terminalLayout = { version: 1, directories: {} }
  }

  return {
    sidebarExpanded: state.sidebarExpanded,
    sidebarFolderRecents: state.sidebarFolderRecents,
    sidebarFolderRecentsShowDiff: state.sidebarFolderRecentsShowDiff,
    sidebarChildSessions: state.sidebarChildSessions,
    sidebarProjectSortField: state.sidebarProjectSortField,
    sidebarProjectSortDesc: state.sidebarProjectSortDesc,
    sendOnEnter: state.sendOnEnter,
    queueFollowupMessages: state.queueFollowupMessages,
    wakeLock: state.wakeLock,
    rightPanelWidth: state.rightPanelWidth,
    bottomPanelHeight: state.bottomPanelHeight,
    panelLayout: buildPersistedPanelLayout(state),
    terminalLayout,
    sidebarWidth: Number.isFinite(sidebarWidth) ? sidebarWidth : null,
  }
}

export function importLayoutBackup(raw: unknown): void {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
  const panelLayout =
    sanitizePersistedPanelLayout(parsed?.panelLayout) ?? buildPersistedPanelLayout(layoutStore.getState())
  const terminalLayout = sanitizePersistedTerminalLayoutMap(parsed?.terminalLayout)
  const rightPanelWidth =
    typeof parsed?.rightPanelWidth === 'number'
      ? Math.min(Math.max(Math.round(parsed.rightPanelWidth), 160), MAX_RIGHT_PANEL_WIDTH)
      : 450
  const bottomPanelHeight =
    typeof parsed?.bottomPanelHeight === 'number'
      ? Math.min(Math.max(Math.round(parsed.bottomPanelHeight), 100), 500)
      : 250
  const sidebarWidth =
    typeof parsed?.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth) && parsed.sidebarWidth > 0
      ? Math.round(parsed.sidebarWidth)
      : null

  // 恢复面板布局：终端 tab 跟随运行时，导入时只替换持久化的非终端 tab，保留当前已打开的终端
  const currentState = layoutStore.getState()
  const panelLayoutTabs = panelLayout.panelTabs.map(normalizePersistedPanelTab)
  const currentTerminalTabs = currentState.panelTabs.filter(tab => tab.type === 'terminal')
  const nextPanelTabs = [...panelLayoutTabs, ...currentTerminalTabs]
  const validTabIds = new Set(nextPanelTabs.map(tab => tab.id))
  const pickActiveTabId = (position: PanelPosition) => {
    const id = panelLayout.activeTabId[position]
    return id && validTabIds.has(id) ? id : null
  }
  const nextState: LayoutState = {
    ...currentState,
    panelTabs: nextPanelTabs,
    activeTabId: {
      bottom: pickActiveTabId('bottom'),
      right: pickActiveTabId('right'),
    },
    rightPanelOpen: panelLayout.rightPanelOpen,
    bottomPanelOpen: panelLayout.bottomPanelOpen,
    rightPanelSessions: panelLayout.rightPanelSessions,
    sidebarExpanded: parsed?.sidebarExpanded === true,
    sidebarFolderRecents: parsed?.sidebarFolderRecents === true,
    sidebarFolderRecentsShowDiff: parsed?.sidebarFolderRecentsShowDiff !== false,
    sidebarChildSessions: isChildSessionsDisplayMode(parsed?.sidebarChildSessions)
      ? parsed.sidebarChildSessions
      : // 兼容旧备份：布尔 true = 始终显示，false = 仅活跃
        parsed?.sidebarShowChildSessions === true
        ? 'all'
        : 'active',
    sidebarProjectSortField: isSessionSortField(parsed?.sidebarProjectSortField)
      ? parsed.sidebarProjectSortField
      : DEFAULT_PROJECT_SORT_FIELD,
    sidebarProjectSortDesc:
      typeof parsed?.sidebarProjectSortDesc === 'boolean' ? parsed.sidebarProjectSortDesc : DEFAULT_PROJECT_SORT_DESC,
    sendOnEnter: parsed?.sendOnEnter !== false,
    queueFollowupMessages: parsed?.queueFollowupMessages === true,
    wakeLock: parsed?.wakeLock === true,
    rightPanelWidth,
    bottomPanelHeight,
  }

  // 复用 store 的 persist + notify：整体替换内存状态（notify 会写回面板/终端布局并清空 snapshot 缓存）
  layoutStore.replaceState(nextState)

  // 非面板类偏好由各自的 setter 持久化；这里导入后统一补写，保证刷新后仍生效
  localStorage.setItem(STORAGE_KEY_SIDEBAR, String(nextState.sidebarExpanded))
  localStorage.setItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS, String(nextState.sidebarFolderRecents))
  localStorage.setItem(STORAGE_KEY_SIDEBAR_FOLDER_RECENTS_SHOW_DIFF, String(nextState.sidebarFolderRecentsShowDiff))
  localStorage.setItem(STORAGE_KEY_SIDEBAR_SHOW_CHILD_SESSIONS, nextState.sidebarChildSessions)
  localStorage.setItem(
    STORAGE_KEY_SIDEBAR_PROJECT_SORT,
    JSON.stringify({ field: nextState.sidebarProjectSortField, desc: nextState.sidebarProjectSortDesc }),
  )
  localStorage.setItem(STORAGE_KEY_SEND_ON_ENTER, String(nextState.sendOnEnter))
  localStorage.setItem(STORAGE_KEY_QUEUE_FOLLOWUP, String(nextState.queueFollowupMessages === true))
  localStorage.setItem(STORAGE_KEY_WAKE_LOCK, String(nextState.wakeLock))
  localStorage.setItem(STORAGE_KEY_RIGHT_PANEL_WIDTH, String(rightPanelWidth))
  localStorage.setItem(STORAGE_KEY_BOTTOM_PANEL_HEIGHT, String(bottomPanelHeight))
  localStorage.setItem(STORAGE_KEY_TERMINAL_LAYOUT, JSON.stringify(terminalLayout))

  if (sidebarWidth !== null) {
    localStorage.setItem(STORAGE_KEY_VIEWPORT_SIDEBAR_WIDTH, String(sidebarWidth))
  } else {
    localStorage.removeItem(STORAGE_KEY_VIEWPORT_SIDEBAR_WIDTH)
  }
}

// ============================================
// React Hook
// ============================================

import { useSyncExternalStore } from 'react'

// 兼容的 snapshot 类型，包含派生属性
interface LayoutSnapshot extends LayoutState {
  // 派生属性 - 兼容旧组件
  rightPanelView: RightPanelView
  terminalTabs: TerminalTab[]
  activeTerminalId: string | null
}

let cachedSnapshot: LayoutSnapshot | null = null

function getSnapshot(): LayoutSnapshot {
  if (!cachedSnapshot) {
    const state = layoutStore.getState()
    cachedSnapshot = {
      ...state,
      // 派生属性
      rightPanelView: layoutStore.rightPanelView,
      terminalTabs: layoutStore.getTerminalTabs(),
      activeTerminalId: layoutStore.activeTerminalId,
    }
  }
  return cachedSnapshot
}

// 订阅更新时清除缓存
layoutStore.subscribe(() => {
  cachedSnapshot = null
})

export function useLayoutStore() {
  return useSyncExternalStore(cb => layoutStore.subscribe(cb), getSnapshot, getSnapshot)
}

/**
 * 只订阅 layout snapshot 的某一「标量或稳定引用」切片。
 *
 * `useLayoutStore()` 订阅整个 store:任一布局/终端状态变化都会通知所有消费组件重渲染。
 * 这里用 selector + `useSyncExternalStore` 的 `Object.is` 判定,仅当所选切片真正变化时
 * 才重渲染调用方。
 *
 * 注意:selector 必须返回原始值或稳定引用;若每次返回新对象,比较恒不等会造成无限重渲染。
 */
export function useLayoutSelector<T>(selector: (snapshot: LayoutSnapshot) => T): T {
  return useSyncExternalStore(
    cb => layoutStore.subscribe(cb),
    () => selector(getSnapshot()),
    () => selector(getSnapshot()),
  )
}
