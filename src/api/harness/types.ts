// ============================================
// Harness 契约
// ============================================
//
// OCC 的所有业务 API 都通过 harness 注册表按 serverId 的 backend 分派到具体
// 适配器（OpenCode v2 / mcode / 未来的 ACP/PI）。适配器只负责把原生协议翻译成
// 这里的统一能力接口，UI 与 store 不再出现后端名判断。

import type {
  ApiAgent,
  ApiMessageWithParts,
  ApiQuestionRequest,
  ApiSession,
  FileNode,
  PermissionReply,
  PermissionRequest,
  QuestionAnswer,
} from '../types'
import type { FileDiff } from '../../types/api/file'
import type { ProvidersResponse } from '../../types/api/model'
import type { SkillList } from '../../types/domain/skill'
import type { CompactionMarker, CompactionRow, IdleMarker, SessionConfigMarkers } from '../v2/message'
import type { PluginStatus } from '../../types/api/plugin'
import type { McpServerConfig } from '../../types/api/mcp'
import type { Pty, PtyCreateParams } from '../../types/domain/pty'
import type { TimelinePriority, TimelineState, TimelineWriteResult } from '../timeline'

export type HarnessId = 'opencode' | 'mcode' | 'acp'

export interface HarnessCapabilities {
  sessions: boolean
  messages: boolean
  permissions: boolean
  questions: boolean
  models: boolean
  agents: boolean
  files: boolean
  fileWrite: boolean
  search: boolean
  vcs: boolean
  gitWrite: boolean
  projects: boolean
  worktrees: boolean
  config: boolean
  configWrite: boolean
  commands: boolean
  skills: boolean
  mcp: boolean
  plugins: boolean
  pty: boolean
  forms: boolean
  revert: boolean
  /** 撤销后是否支持恢复（mcode rewind 物理删除消息，无法 redo） */
  revertRedo?: boolean
  /** 是否支持原生「编辑并重发」端点（mcode /message/edit） */
  editMessage?: boolean
  fork: boolean
  compact: boolean
  queue: boolean
  goals: boolean
  backgroundJobs: boolean
  usageStats: boolean
  automations: boolean
  timeline: boolean
  /** OpenCode 主机 Agent 的轻量消息投影响应（X-Lightweight）；mcode 不支持。 */
  lightweightProjection: boolean
  /** 适配器能产出分层轮次摘要（首屏只含用户消息、最终回复与过程统计）。 */
  turnSummaries: boolean
}

export interface HarnessSessionInput {
  directory?: string
  title?: string
  parentID?: string
}

export interface HarnessMessageListInput {
  sessionID: string
  limit?: number
  cursor?: string
  order?: 'desc'
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface HarnessMessagePage {
  messages: ApiMessageWithParts[]
  nextCursor?: string
  prevCursor?: string
  compactedAt?: number
  compaction?: CompactionMarker
  compactions: CompactionRow[]
  idle?: IdleMarker
  config: SessionConfigMarkers
}

export interface HarnessPromptInput {
  sessionID: string
  text?: string
  parts?: unknown[]
  model?: { providerID: string; modelID: string; variant?: string }
  variant?: string
  agent?: string
  messageID?: string
  delivery?: 'steer' | 'queue'
  /** mcode 计划模式等客户端意图（plan-entry / plan-exit） */
  clientIntent?: string
  skipAgentSwitch?: boolean
  skipModelSwitch?: boolean
}

export interface HarnessSessionActivityItem {
  kind: number
  kindLabel: string
  sessionID?: string
  refID?: string
  status?: string
  detail?: string
  atMs?: number
}

export interface HarnessSessionActivity {
  state: 0 | 1 | 2 | 3
  stateLabel: 'idle' | 'running' | 'waiting_for_user' | 'scheduled'
  sessionCount: number
  items: HarnessSessionActivityItem[]
  truncated?: boolean
  checkedAtMs?: number
}

export interface HarnessSessionCapability {
  list(
    serverId: string | undefined,
    input: {
      directory?: string
      search?: string
      limit?: number
      cursor?: string
      rootsOnly?: boolean
      parentID?: string
    },
  ): Promise<{ sessions: ApiSession[]; nextCursor?: string; prevCursor?: string }>
  get(serverId: string | undefined, sessionID: string): Promise<ApiSession>
  create(serverId: string | undefined, input: HarnessSessionInput): Promise<ApiSession>
  update(
    serverId: string | undefined,
    input: { sessionID: string; title?: string; archived?: number },
  ): Promise<ApiSession>
  remove(serverId: string | undefined, sessionID: string): Promise<boolean>
  interrupt(serverId: string | undefined, sessionID: string): Promise<boolean>
  wait(serverId: string | undefined, sessionID: string): Promise<void>
  background(serverId: string | undefined, sessionID: string): Promise<void>
  revertMessage(
    serverId: string | undefined,
    input: { sessionID: string; messageID: string },
  ): Promise<ApiSession>
  unrevert(serverId: string | undefined, sessionID: string): Promise<ApiSession>
  fork(
    serverId: string | undefined,
    input: {
      sessionID: string
      messageID?: string
      title?: string
      useSuggestedTitle?: boolean
      createIsolatedWorktree?: boolean
    },
  ): Promise<ApiSession>
  forkOptions?(
    serverId: string | undefined,
    input: { sessionID: string; assistantMessageID?: string },
  ): Promise<Record<string, unknown>>
  compact(serverId: string | undefined, sessionID: string): Promise<boolean>
  listChildren(serverId: string | undefined, parentID: string): Promise<ApiSession[]>
  replyForm(
    serverId: string | undefined,
    input: { sessionID: string; formID: string; answer: Record<string, string | number | boolean | string[]> },
  ): Promise<void>
  cancelForm(serverId: string | undefined, input: { sessionID: string; formID: string }): Promise<void>
  view(serverId: string | undefined, input: { sessionID: string; idle: number }): Promise<boolean>
  listInbox(serverId: string | undefined, sessionID: string): Promise<unknown[]>
  cancelInbox(serverId: string | undefined, sessionID: string, inboxID: string): Promise<void>
  context(serverId: string | undefined, sessionID: string): Promise<unknown[]>
  generateSessionText(serverId: string | undefined, input: { sessionID: string; prompt: string }): Promise<string>
  generateText(
    serverId: string | undefined,
    input: { prompt: string; model?: { providerID: string; id: string } },
  ): Promise<string>
  active(serverId: string | undefined): Promise<Record<string, { type: 'busy' }>>
  /** 会话活动快照（mcode 原生 activity；用于细分运行/等待/定时任务状态） */
  activity?(serverId: string | undefined, sessionID: string): Promise<HarnessSessionActivity | null>
  /** 会话累计变更（OpenCode 有原生 diff；mcode 走 session/:id/diff） */
  diff?(serverId: string | undefined, input: { sessionID: string; directory?: string }): Promise<FileDiff[]>
  /** 最近一轮变更（mcode 走 turn-diff） */
  turnDiff?(serverId: string | undefined, input: { sessionID: string; directory?: string }): Promise<FileDiff[]>
  /** 压缩 / 任务控制等后端扩展操作 */
  queue?(
    serverId: string | undefined,
    input: { sessionID: string; action: 'list' | 'enqueue' | 'cancel' | 'reorder' | 'steer' },
  ): Promise<unknown>
  /** 会话扩展读取（mcode 原生接口） */
  inputSummaries?(
    serverId: string | undefined,
    input: { sessionID: string; limit?: number; before?: string },
  ): Promise<Record<string, unknown>>
  peekContext?(serverId: string | undefined, sessionID: string): Promise<Record<string, unknown>>
  sources?(
    serverId: string | undefined,
    input: { sessionID: string; limit?: number; before?: string },
  ): Promise<Record<string, unknown>>
  sourceDetail?(
    serverId: string | undefined,
    input: { sessionID: string; messageID: string; toolCallID: string },
  ): Promise<Record<string, unknown>>
  files?(
    serverId: string | undefined,
    input: { sessionID: string; limit?: number; cursor?: string },
  ): Promise<Record<string, unknown>>
  rewindPreview?(
    serverId: string | undefined,
    input: { sessionID: string; userMessageID: string },
  ): Promise<Record<string, unknown>>
  revertTurnDiff?(
    serverId: string | undefined,
    input: { sessionID: string; changeSetID?: string; assistantMessageID?: string },
  ): Promise<Record<string, unknown>>
  reapplyTurnDiff?(
    serverId: string | undefined,
    input: { sessionID: string; changeSetID?: string; assistantMessageID?: string; turnID?: string },
  ): Promise<Record<string, unknown>>
  updateQueueItem?(
    serverId: string | undefined,
    input: {
      sessionID: string
      itemID: string
      content?: string
      model?: Record<string, unknown>
      attachments?: unknown[]
      expiresAt?: number
    },
  ): Promise<Record<string, unknown>>
  promptSuggestion?(
    serverId: string | undefined,
    input: { sessionID: string; turnID: string },
  ): Promise<Record<string, unknown>>
  cancelPromptSuggestion?(
    serverId: string | undefined,
    input: { sessionID: string; turnID: string },
  ): Promise<boolean>
  taskSuggestions?(serverId: string | undefined, sessionID: string): Promise<unknown[]>
  updateTaskSuggestion?(
    serverId: string | undefined,
    input: {
      sessionID: string
      id: string
      revision: number
      action: string
      title?: string
      summary?: string
      context?: unknown
    },
  ): Promise<Record<string, unknown>>
}

export interface HarnessEditMessageInput {
  sessionID: string
  userMessageID: string
  parts?: unknown[]
  content?: string
  rewindTurnDiff?: boolean
}

export interface HarnessEditMessageResult {
  rewound: boolean
  turnId?: string
  userMessageId?: string
  deletedMessageIds: string[]
  displayRevision?: string
  historyRevision?: string
}

export interface HarnessMessageCapability {
  prompt(serverId: string | undefined, input: HarnessPromptInput): Promise<unknown>
  list(serverId: string | undefined, input: HarnessMessageListInput): Promise<HarnessMessagePage>
  /** 原生编辑并重发（mcode `POST /session/:id/message/edit`） */
  edit?(serverId: string | undefined, input: HarnessEditMessageInput): Promise<HarnessEditMessageResult>
}

export type HarnessPermissionAction = 'allow' | 'deny' | 'ask'

export interface HarnessPermissionRule {
  /** 稳定 id，由 action/tool/matcher 推导；删除时原样回传给适配器 */
  id: string
  action: HarnessPermissionAction
  tool: string
  pattern?: string
  matcherKind?: 'tool' | 'command' | 'path' | string
  actions?: string[]
  /** 规则作用域；缺省 global */
  scope?: 'global' | 'project'
}

export interface HarnessPermissionRuleInput {
  action: HarnessPermissionAction
  tool: string
  pattern?: string
  matcherKind?: 'tool' | 'command' | 'path'
  actions?: string[]
  scope?: 'global' | 'project'
}

export interface HarnessPermissionPolicy {
  /** 归一化后的当前权限模式；harness 不支持模式切换时省略 */
  mode?: string
  modeEditable?: boolean
  /** 当前 harness 支持切换的模式（缺省为全部规范模式） */
  modes?: string[]
  rules: HarnessPermissionRule[]
}

export interface HarnessAgentCapability {
  listAgents(serverId: string | undefined, input: { directory?: string }): Promise<ApiAgent[]>
  listPermissions(serverId: string | undefined): Promise<PermissionRequest[]>
  replyPermission(
    serverId: string | undefined,
    input: { requestId: string; reply: PermissionReply; message?: string; sessionID?: string },
  ): Promise<boolean>
  batchReplyPermissions?(
    serverId: string | undefined,
    input: { requestIds: string[]; reply: PermissionReply; message?: string },
  ): Promise<boolean>
  dismissPermission?(serverId: string | undefined, requestId: string): Promise<boolean>
  getPermissionMode?(serverId: string | undefined): Promise<unknown>
  setPermissionMode?(serverId: string | undefined, mode: unknown): Promise<unknown>
  /** harness 级权限管理器：全局规则与可选模式（mcode 跨会话共享同一份 permission.json） */
  getPermissionPolicy?(serverId: string | undefined): Promise<HarnessPermissionPolicy>
  setPermissionPolicyMode?(serverId: string | undefined, mode: string): Promise<void>
  addPermissionRule?(serverId: string | undefined, input: HarnessPermissionRuleInput): Promise<void>
  removePermissionRule?(serverId: string | undefined, rule: HarnessPermissionRule): Promise<void>
}

export interface HarnessConfigCapability {
  getConfig(serverId: string | undefined, input: { directory?: string }): Promise<unknown>
  getConfigWithSources(
    serverId: string | undefined,
    input: { directory?: string },
  ): Promise<{ config: Record<string, unknown>; sources: string[] }>
  getConfigEntries(
    serverId: string | undefined,
    input: { directory?: string },
  ): Promise<Array<{ type: 'document' | 'directory'; path?: string; info: Record<string, unknown> }>>
  writeFile(serverId: string | undefined, input: { path: string; content: string }): Promise<void>
  reloadLocations(serverId: string | undefined): Promise<void>
  getProviders(serverId: string | undefined, input: { directory?: string }): Promise<ProvidersResponse>
  updateShell?(serverId: string | undefined, shell: string | null): Promise<void>
}

export interface HarnessCommandCapability {
  listCommands(serverId: string | undefined, input: { directory?: string }): Promise<Array<{ name: string; description?: string }>>
  listSkills(serverId: string | undefined, input: { directory?: string }): Promise<SkillList>
  executeCommand?(
    serverId: string | undefined,
    input: { sessionID: string; command: string; args?: string; directory?: string },
  ): Promise<unknown>
  executeSkill?(
    serverId: string | undefined,
    input: { sessionID: string; skillId: string; text?: string; directory?: string },
  ): Promise<void>
}

export interface HarnessIdeApp {
  id: string
  name: string
  family?: string
  available?: boolean
}

export interface HarnessFileCapability {
  listDirectory(serverId: string | undefined, input: { directory?: string; path?: string }): Promise<FileNode[]>
  readFile(serverId: string | undefined, input: { directory?: string; path: string }): Promise<unknown>
  findFiles(
    serverId: string | undefined,
    input: { directory?: string; query: string; type?: string; limit?: number },
  ): Promise<string[]>
  saveFile?(serverId: string | undefined, input: { directory?: string; path: string; content: string }): Promise<void>
  getStatus?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  getDiffs?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  getMetadata?(
    serverId: string | undefined,
    input: { directory?: string; path: string },
  ): Promise<Record<string, unknown>>
  previewFile?(
    serverId: string | undefined,
    path: string,
  ): Promise<{ contentBase64?: string; mimeType?: string; sizeBytes?: number; url?: string; error?: string }>
  beginUpload?(
    serverId: string | undefined,
    input: { directory?: string; path: string; sizeBytes: number; expectedRevision?: string },
  ): Promise<Record<string, unknown>>
  appendUpload?(
    serverId: string | undefined,
    input: { uploadID: string; offset: number; contentBase64: string },
  ): Promise<Record<string, unknown>>
  commitUpload?(serverId: string | undefined, uploadID: string): Promise<Record<string, unknown>>
  abortUpload?(serverId: string | undefined, uploadID: string): Promise<void>
  /** 列出可用的本机 IDE（mcode /file/ide-apps） */
  listIdeApps?(serverId: string | undefined): Promise<HarnessIdeApp[]>
  /** 在指定 IDE 中打开文件或目录（mcode /file/open-in-ide） */
  openInIde?(
    serverId: string | undefined,
    input: { ideID: string; directory?: string; path?: string },
  ): Promise<void>
  /** 在服务器主机的系统文件管理器中定位文件（mcode /file/reveal） */
  revealFile?(serverId: string | undefined, input: { directory?: string; path: string }): Promise<void>
  /** 用主机默认应用打开文件（mcode /file/open） */
  openFile?(serverId: string | undefined, input: { directory?: string; path: string }): Promise<void>
}

export interface HarnessVcsCapability {
  getInfo(serverId: string | undefined, input: { directory?: string }): Promise<Record<string, unknown>>
  getDiff(
    serverId: string | undefined,
    input: { mode: string; directory?: string; base?: string; context?: number },
  ): Promise<unknown[]>
  getStatus(
    serverId: string | undefined,
    input: { directory?: string },
  ): Promise<Array<{ file: string; additions: number; deletions: number; status: 'added' | 'deleted' | 'modified' }>>
  branches?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  worktrees?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  graph?(serverId: string | undefined, input: { directory?: string }): Promise<unknown>
}

export interface HarnessProjectCapability {
  getLocation(serverId: string | undefined, directory?: string): Promise<Record<string, unknown>>
  getCurrentProject(
    serverId: string | undefined,
    input: { directory?: string },
  ): Promise<{ id: string; worktree: string; vcs?: 'git'; name?: string }>
  listProjects(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  initGit(serverId: string | undefined): Promise<unknown>
  listRecents?(serverId: string | undefined): Promise<unknown[]>
  listSessions?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
}

export interface HarnessWorktreeCapability {
  listEntries(
    serverId: string | undefined,
    input: { directory?: string },
  ): Promise<Array<{ directory: string; strategy?: string }>>
  list(serverId: string | undefined, input: { directory?: string }): Promise<string[]>
  remove(
    serverId: string | undefined,
    input: { directory?: string; worktreeDirectory: string; force?: boolean },
  ): Promise<boolean>
  refresh(serverId: string | undefined, input: { directory?: string }): Promise<boolean>
  create(
    serverId: string | undefined,
    input: { directory?: string; from?: string; branch?: string; directoryPath?: string; name?: string },
  ): Promise<Record<string, unknown> | null>
}

export interface HarnessMcpCapability {
  getStatus(serverId: string | undefined): Promise<Record<string, unknown>>
  add(serverId: string | undefined, input: { name: string; config: McpServerConfig; directory?: string }): Promise<void>
  connect(serverId: string | undefined, input: { name: string; directory?: string }): Promise<void>
  disconnect(serverId: string | undefined, input: { name: string; directory?: string }): Promise<void>
  startAuth(serverId: string | undefined, input: { name: string; directory?: string }): Promise<{ url: string }>
  authenticate(serverId: string | undefined, input: { name: string; directory?: string }): Promise<void>
  listServers?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  runtimeServers?(serverId: string | undefined, input: { directory?: string }): Promise<unknown[]>
  syncRuntime?(serverId: string | undefined): Promise<Record<string, unknown>>
  runtimeSyncStatus?(serverId: string | undefined): Promise<Record<string, unknown>>
  testServer?(serverId: string | undefined, name: string): Promise<Record<string, unknown>>
  callTool?(
    serverId: string | undefined,
    input: { server: string; tool: string; argumentsJSON?: string },
  ): Promise<Record<string, unknown>>
  /** 项目级 .mcp.json 预览与审批（mcode） */
  inspectProject?(serverId: string | undefined, input: { workspaceRoot: string; sessionId?: string }): Promise<Record<string, unknown>>
  approveProjectServer?(
    serverId: string | undefined,
    input: { workspaceRoot: string; serverName: string; sessionId?: string; expectedEntryDigest?: string },
  ): Promise<Record<string, unknown>>
  revokeProjectServer?(
    serverId: string | undefined,
    input: { workspaceRoot: string; serverName: string; sessionId?: string },
  ): Promise<Record<string, unknown>>
  runtimeAuthStatus?(serverId: string | undefined): Promise<Record<string, unknown>>
}

export interface HarnessPluginCapability {
  getStatus(serverId: string | undefined, input: { directory?: string }): Promise<PluginStatus[]>
  listInstalled?(serverId: string | undefined): Promise<unknown[]>
  listEnabled?(serverId: string | undefined): Promise<unknown[]>
  setEnabled?(serverId: string | undefined, input: { name: string; enabled: boolean }): Promise<void>
  refresh?(serverId: string | undefined): Promise<void>
}

export interface HarnessPtyCapability {
  list(serverId: string | undefined, input: { directory?: string }): Promise<Pty[]>
  create(serverId: string | undefined, input: { directory?: string } & PtyCreateParams): Promise<Pty>
  get(serverId: string | undefined, input: { directory?: string; ptyID: string }): Promise<Pty>
  update(
    serverId: string | undefined,
    input: { directory?: string; ptyID: string; title?: string; size?: { rows: number; cols: number } },
  ): Promise<Pty>
  remove(serverId: string | undefined, ptyID: string): Promise<boolean>
  listShells?(serverId: string | undefined, input: { directory?: string }): Promise<Array<{ path: string; name: string; acceptable: boolean }>>
}

export interface HarnessQuestionCapability {
  listPending(
    serverId: string | undefined,
    input: { directory?: string; sessionID?: string },
  ): Promise<ApiQuestionRequest[]>
  reply(
    serverId: string | undefined,
    input: { requestId: string; sessionID: string; answers: QuestionAnswer[]; fields?: Array<{ key: string; type: string }> },
  ): Promise<boolean>
  reject(
    serverId: string | undefined,
    input: { requestId: string; sessionID: string; fields?: Array<{ key: string; type: string }> },
  ): Promise<boolean>
}

export interface HarnessEventCapability {
  transport: 'v2' | 'mcode' | 'acp'
}

export interface HarnessJobCapability {
  list(serverId: string | undefined, input: { sessionID?: string }): Promise<Array<Record<string, unknown>>>
  cancel(serverId: string | undefined, taskId: string): Promise<void>
  delete?(serverId: string | undefined, input: { sessionID: string; taskID: string }): Promise<boolean>
}

export interface HarnessGoalCapability {
  get(serverId: string | undefined, input: { sessionID: string; directory?: string }): Promise<unknown | null>
}

export interface HarnessTimelineControlInput {
  sessionID: string
  tree?: string
  task?: string
  action: 'pause' | 'resume'
  note?: string
}

export interface HarnessTimelinePriorityInput {
  sessionID: string
  tree?: string
  task: string
  priority: TimelinePriority | null
}

export interface HarnessTimelineCompleteInput {
  sessionID: string
  tree?: string
  task: string
}

export interface HarnessTimelineAnnotateInput {
  sessionID: string
  tree?: string
  task?: string
  report?: string
  text: string
}

/** 任务树 / 报告 / 批注 / 配置能力；OpenCode 走插件 RPC，mcode 走 bridge HTTP。 */
export interface HarnessTimelineCapability {
  get(
    serverId: string | undefined,
    input: { sessionID: string; directory?: string },
  ): Promise<TimelineState | null>
  configGet(serverId: string | undefined): Promise<unknown>
  configSet(serverId: string | undefined, config: unknown): Promise<unknown>
  control(serverId: string | undefined, input: HarnessTimelineControlInput): Promise<TimelineWriteResult>
  priority(serverId: string | undefined, input: HarnessTimelinePriorityInput): Promise<TimelineWriteResult>
  complete(serverId: string | undefined, input: HarnessTimelineCompleteInput): Promise<TimelineWriteResult>
  annotate(serverId: string | undefined, input: HarnessTimelineAnnotateInput): Promise<TimelineWriteResult>
  /** 会话删除后清理该会话的时间线数据（可选；OpenCode 插件自行监听 session.deleted）。 */
  cleanup?(serverId: string | undefined, input: { sessionID: string }): Promise<void>
}

export interface HarnessAdapter {
  id: HarnessId
  label: string
  capabilities: HarnessCapabilities
  session: HarnessSessionCapability
  message: HarnessMessageCapability
  agent: HarnessAgentCapability
  config: HarnessConfigCapability
  command: HarnessCommandCapability
  file: HarnessFileCapability
  vcs: HarnessVcsCapability
  project: HarnessProjectCapability
  worktree: HarnessWorktreeCapability
  mcp: HarnessMcpCapability
  plugin: HarnessPluginCapability
  pty: HarnessPtyCapability
  question: HarnessQuestionCapability
  events: HarnessEventCapability
  jobs?: HarnessJobCapability
  goal?: HarnessGoalCapability
  timeline?: HarnessTimelineCapability
}

export class HarnessCapabilityError extends Error {
  readonly harness: HarnessId
  readonly capability: keyof HarnessCapabilities

  constructor(harness: HarnessId, capability: keyof HarnessCapabilities, message?: string) {
    super(message ?? `harness "${harness}" does not support capability "${String(capability)}"`)
    this.name = 'HarnessCapabilityError'
    this.harness = harness
    this.capability = capability
  }
}
