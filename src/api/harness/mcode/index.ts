// ============================================
// mcode Harness 适配器
// ============================================

import type {
  HarnessAdapter,
  HarnessCapabilities,
  HarnessPermissionPolicy,
  HarnessPermissionRule,
  HarnessPermissionRuleInput,
} from '../types'
import { HarnessCapabilityError } from '../types'
import * as native from './native'
import { mcodeTimeline } from './timeline'
import { mcodeRequest, mcodeApi } from '../../mcodeClient'
import {
  lookupMcodeBackgroundTaskSession,
  nativeListMcodeBackgroundTasks,
  rememberMcodeBackgroundTaskSession,
} from './backgroundTasks'

const capabilities: HarnessCapabilities = {
  sessions: true,
  messages: true,
  permissions: true,
  questions: true,
  models: true,
  agents: true,
  files: true,
  fileWrite: true,
  search: true,
  vcs: true,
  gitWrite: false,
  projects: true,
  worktrees: true,
  config: false,
  configWrite: false,
  commands: true,
  skills: true,
  mcp: true,
  plugins: true,
  pty: false,
  forms: false,
  revert: true,
  revertRedo: false,
  editMessage: true,
  fork: true,
  compact: true,
  queue: true,
  goals: true,
  backgroundJobs: true,
  usageStats: true,
  automations: true,
  timeline: true,
  lightweightProjection: false,
  turnSummaries: true,
}

// `commands` 能力位：mcode 没有插件命令注册表，但 OCC 在 executeCommand 里本地
// 实现了内置 /goal（创建/查看/edit/pause/resume/clear），listCommands 也返回它们，
// 所以命令面板可以展示这些内置命令。

async function listMcodeWorktreeDirectories(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<string[]> {
  const rows = await native.nativeGetGitWorktrees(serverId, input)
  return rows.flatMap(item => {
    const r = (item ?? {}) as Record<string, unknown>
    const directory = [r.path, r.directory, r.worktree_dir, r.worktreeDir].find(
      (value): value is string => typeof value === 'string' && value.length > 0,
    )
    return directory ? [directory] : []
  })
}

export const mcodeHarness: HarnessAdapter = {
  id: 'mcode',
  label: 'MiniMax Code',
  capabilities,
  session: {
    list: (serverId, input) => native.nativeListSessions(serverId, input),
    get: (serverId, sessionID) => native.nativeGetSession(serverId, sessionID),
    create: (serverId, input) => native.nativeCreateSession(serverId, input),
    update: (serverId, input) => native.nativeUpdateSession(serverId, input),
    remove: (serverId, sessionID) => native.nativeRemoveSession(serverId, sessionID),
    interrupt: (serverId, sessionID) => native.nativeInterruptSession(serverId, sessionID),
    wait: (serverId, sessionID) => native.nativeWaitSession(serverId, sessionID),
    background: (serverId, sessionID) => native.nativeBackgroundSession(serverId, sessionID),
    revertMessage: (serverId, input) => native.nativeRevertMessage(serverId, input),
    unrevert: (serverId, sessionID) => native.nativeUnrevertSession(serverId, sessionID),
    fork: (serverId, input) => native.nativeForkSession(serverId, input),
    forkOptions: (serverId, input) => native.nativeGetSessionForkOptions(serverId, input) as unknown as Promise<Record<string, unknown>>,
    compact: (serverId, sessionID) => native.nativeCompactSession(serverId, sessionID),
    listChildren: (serverId, parentID) => native.nativeListChildSessions(serverId, parentID),
    replyForm: (serverId, input) => native.nativeReplyForm(serverId, input),
    cancelForm: (serverId, input) => native.nativeCancelForm(serverId, input),
    view: (serverId, input) => native.nativeViewSession(serverId, input),
    listInbox: (serverId, sessionID) => native.nativeListInbox(serverId, sessionID),
    cancelInbox: (serverId, sessionID, inboxID) => native.nativeCancelInbox(serverId, sessionID, inboxID),
    context: (serverId, sessionID) => native.nativeGetSessionContext(serverId, sessionID),
    generateSessionText: (serverId, input) => native.nativeGenerateSessionText(serverId, input),
    generateText: (serverId, input) => native.nativeGenerateText(serverId, input),
    active: (serverId) => native.nativeActiveSessions(serverId),
    activity: (serverId, sessionID) => native.nativeGetSessionActivity(serverId, sessionID),
    diff: (serverId, input) => native.nativeSessionDiff(serverId, input),
    turnDiff: (serverId, input) => native.nativeTurnDiff(serverId, input),
    queue: (serverId, input) => native.nativeSessionQueue(serverId, input),
    inputSummaries: (serverId, input) => native.nativeListSessionInputSummaries(serverId, input),
    peekContext: (serverId, sessionID) => native.nativeGetSessionPeekContext(serverId, sessionID),
    sources: (serverId, input) => native.nativeListSessionSources(serverId, input),
    sourceDetail: (serverId, input) => native.nativeGetSessionSourceDetail(serverId, input),
    files: (serverId, input) => native.nativeListSessionFiles(serverId, input),
    rewindPreview: (serverId, input) => native.nativePreviewSessionRewind(serverId, input),
    revertTurnDiff: (serverId, input) => native.nativeRevertTurnDiff(serverId, input),
    reapplyTurnDiff: (serverId, input) => native.nativeReapplyTurnDiff(serverId, input),
    updateQueueItem: (serverId, input) => native.nativeUpdateMcodeQueueItem(serverId, input),
    promptSuggestion: (serverId, input) => native.nativeGetPromptSuggestion(serverId, input),
    cancelPromptSuggestion: (serverId, input) => native.nativeCancelPromptSuggestion(serverId, input),
    taskSuggestions: (serverId, sessionID) => native.nativeListTaskSuggestions(serverId, sessionID),
    updateTaskSuggestion: (serverId, input) => native.nativeUpdateTaskSuggestion(serverId, input),
  },
  message: {
    prompt: (serverId, input) => native.nativePrompt(serverId, input),
    list: (serverId, input) => native.nativeListMessages(serverId, input) as never,
    edit: (serverId, input) => native.nativeEditSessionMessage(serverId, input),
  },
  agent: {
    listAgents: (serverId) => native.nativeListAgents(serverId),
    listPermissions: (serverId) => native.nativeGetPermissionRequests(serverId) as never,
    replyPermission: (serverId, input) => {
      const reply = input.reply === 'once' ? 'allowOnce' : input.reply === 'always' ? 'allowAlways' : 'deny'
      return native.nativeReplyPermissionRequest(serverId, {
        requestId: input.requestId,
        reply,
        message: input.message,
        sessionID: input.sessionID,
      })
    },
    batchReplyPermissions: (serverId, input) => {
      const reply = input.reply === 'once' ? 'allowOnce' : input.reply === 'always' ? 'allowAlways' : 'deny'
      return native.nativeBatchReplyPermissions(serverId, { requestIds: input.requestIds, reply })
    },
    dismissPermission: (serverId, requestId) => native.nativeDismissPermission(serverId, requestId),
    getPermissionMode: (serverId) => native.nativeGetPermissionMode(serverId),
    setPermissionMode: (serverId, mode) => native.nativeSetPermissionMode(serverId, mode),
    getPermissionPolicy: (serverId): Promise<HarnessPermissionPolicy> => native.nativeGetPermissionPolicy(serverId),
    setPermissionPolicyMode: (serverId, mode) => native.nativeSetPermissionPolicyMode(serverId, mode),
    addPermissionRule: (serverId, input: HarnessPermissionRuleInput) =>
      native.nativeAddPermissionRule(serverId, input),
    removePermissionRule: (serverId, rule: HarnessPermissionRule) =>
      native.nativeRemovePermissionRule(serverId, rule),
  },
  config: {
    getConfig: async (serverId) => native.nativeGetConfigBundle(serverId),
    getConfigWithSources: async (serverId) => ({
      config: await native.nativeGetConfigBundle(serverId),
      sources: [],
    }),
    getConfigEntries: async () => [],
    writeFile: (serverId, input) => native.nativeSaveWorkspaceFile(serverId, input),
    reloadLocations: async () => {},
    getProviders: async (serverId) => native.nativeGetProviders(serverId),
  },
  command: {
    /**
     * mcode 的 app-server 没有命令注册表接口（`extension/list` 在未配置扩展宿主时
     * 返回 503，`/extension/command/run` 同理），所以命令面板此前完全看不到 mcode
     * 的内置命令（如 `/goal`）。这里列出 OCC 已知可直接执行的 mcode 内置命令；
     * 它们由 `executeCommand` 走 mcode 原生端点在本地实现，不依赖扩展宿主。
     */
    listCommands: async () => [
      {
        name: 'goal',
        description:
          '持久目标模式：/goal <objective> 创建目标，/goal 查看，/goal edit <objective> 修改，/goal pause|resume|clear 控制',
      },
    ],
    listSkills: async (serverId) => native.nativeGetSkills(serverId) as never,
    executeCommand: async (serverId, input) => {
      if (input.command === 'goal') {
        const rawArgs = (input.args ?? '').trim()
        const goalPath = mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/goal`)
        const [head, ...rest] = rawArgs.split(/\s+/)
        const action = (head ?? '').toLowerCase()
        if (action === 'pause') {
          return mcodeRequest(serverId, goalPath, { method: 'PATCH', body: { status: 'paused' } })
        }
        if (action === 'resume') {
          return mcodeRequest(serverId, goalPath, { method: 'PATCH', body: { status: 'active' } })
        }
        if (action === 'clear') {
          return mcodeRequest(serverId, goalPath, { method: 'DELETE' })
        }
        if (action === 'edit') {
          const objective = rest.join(' ').trim()
          if (!objective) return mcodeRequest(serverId, goalPath)
          return mcodeRequest(serverId, goalPath, { method: 'PATCH', body: { objective } })
        }
        // 无子命令：查看当前目标
        if (!rawArgs) return mcodeRequest(serverId, goalPath)
        // 其它文本视为新目标（mcode CreateGoalReq 的 objective 字段）
        return mcodeRequest(serverId, goalPath, {
          method: 'POST',
          body: { objective: rawArgs },
        })
      }
      // 非内置命令：mcode 的扩展命令由宿主插件注册；未配置扩展宿主时服务端返回
      // 503 EXTENSION_NOT_CONFIGURED。透传错误让上层给出明确反馈，而不是静默失败。
      return mcodeRequest(serverId, mcodeApi('/extension/command/run'), {
        method: 'POST',
        body: { session_id: input.sessionID, command: input.command, args: input.args ?? '' },
      })
    },
    executeSkill: async (serverId, input) => {
      await native.nativePrompt(serverId, {
        sessionID: input.sessionID,
        parts: [{ type: 'text', text: `/${input.skillId}${input.text ? ` ${input.text}` : ''}` }],
      })
    },
  },
  file: {
    listDirectory: async (serverId, input) =>
      native.nativeListWorkspaceFiles(serverId, input) as never,
    readFile: (serverId, input) => native.nativeReadWorkspaceFile(serverId, input),
    findFiles: (serverId, input) => native.nativeSearchWorkspaceFiles(serverId, input),
    saveFile: (serverId, input) => native.nativeSaveWorkspaceFile(serverId, input),
    getStatus: (serverId, input) => native.nativeGetWorkspaceFileStatus(serverId, input),
    getDiffs: (serverId, input) => native.nativeGetWorkspaceFileDiffs(serverId, input),
    getMetadata: (serverId, input) => native.nativeGetWorkspaceFileMetadata(serverId, input),
    previewFile: (serverId, path) => native.nativePreviewWorkspaceFile(serverId, path),
    beginUpload: (serverId, input) => native.nativeBeginWorkspaceFileUpload(serverId, input),
    appendUpload: (serverId, input) => native.nativeAppendWorkspaceFileUpload(serverId, input),
    commitUpload: (serverId, uploadID) => native.nativeCommitWorkspaceFileUpload(serverId, uploadID),
    abortUpload: (serverId, uploadID) => native.nativeAbortWorkspaceFileUpload(serverId, uploadID),
    listIdeApps: (serverId) => native.nativeListIdeApps(serverId),
    openInIde: (serverId, input) => native.nativeOpenWorkspaceFileInIde(serverId, input),
    revealFile: (serverId, input) => native.nativeRevealWorkspaceFile(serverId, input),
    openFile: (serverId, input) => native.nativeOpenWorkspaceFile(serverId, input),
  },
  vcs: {
    getInfo: (serverId, input) => native.nativeGetGitInfo(serverId, input),
    getDiff: async (serverId, input) => native.nativeGetGitDiff(serverId, input),
    getStatus: (serverId, input) => native.nativeGetWorkspaceFileStatus(serverId, input),
    branches: (serverId, input) => native.nativeGetGitBranches(serverId, input),
    worktrees: (serverId, input) => native.nativeGetGitWorktrees(serverId, input),
    graph: (serverId, input) => native.nativeGetGitGraph(serverId, input),
  },
  project: {
    getLocation: async (serverId, directory) => {
      const project = await native.nativeResolveMcodeProject(serverId, directory)
      return {
        id: project.id,
        directory: project.directory,
        canonical: project.directory,
        project: { id: project.id, directory: project.directory, canonical: project.directory },
      }
    },
    getCurrentProject: async (serverId, input) => {
      const project = await native.nativeResolveMcodeProject(serverId, input.directory)
      let vcs: 'git' | undefined
      try {
        const info = await native.nativeGetGitInfo(serverId, { directory: project.directory || input.directory })
        if (info.provider === 'git') vcs = 'git'
      } catch {
        // ignore
      }
      return { id: project.id, worktree: project.directory, name: project.name, vcs }
    },
    listProjects: (serverId, input) => native.nativeGetProjectsList(serverId, input) as never,
    initGit: async (_serverId) => {
      throw new HarnessCapabilityError('mcode', 'gitWrite', 'mcode app-server does not expose git init')
    },
    listRecents: (serverId) => native.nativeGetRecentProjects(serverId),
    listSessions: (serverId, input) => native.nativeGetProjectSessions(serverId, input) as never,
  },
  worktree: {
    listEntries: async (serverId, input) =>
      (await listMcodeWorktreeDirectories(serverId, input)).map(directory => ({ directory })),
    list: (serverId, input) => listMcodeWorktreeDirectories(serverId, input),
    remove: async (serverId, input) => {
      const res = await mcodeRequest<Record<string, unknown>>(
        serverId,
        mcodeApi('/file/git/worktrees/remove'),
        {
          method: 'POST',
          body: {
            workspace: input.directory ?? '',
            worktree_dir: input.worktreeDirectory,
          },
        },
      )
      if (res.success === false) throw new Error(String(res.error ?? res.reason ?? 'remove worktree failed'))
      return true
    },
    refresh: async (serverId, input) => {
      await native.nativeInvalidateWorkspaceGitSnapshots(serverId, { directory: input.directory })
      return true
    },
    create: (serverId, input) => native.nativeCreateWorktree(serverId, input),
  },
  mcp: {
    getStatus: (serverId) => native.nativeGetMcpStatus(serverId),
    add: (serverId, input) => native.nativeCreateMcpServer(serverId, input),
    connect: (serverId, input) => native.nativeSetMcpServerEnabled(serverId, { name: input.name, enabled: true }),
    disconnect: (serverId, input) => native.nativeSetMcpServerEnabled(serverId, { name: input.name, enabled: false }),
    startAuth: (serverId, input) => native.nativeStartMcpAuth(serverId, input.name),
    authenticate: (serverId, input) => native.nativeAuthenticateMcp(serverId, input.name),
    listServers: async (serverId, input) => {
      const { servers } = await native.nativeGetMcpServers(serverId)
      void input
      return servers
    },
    runtimeServers: async (serverId, input) => {
      const { runtime } = await native.nativeGetMcpServers(serverId)
      void input
      return runtime
    },
    syncRuntime: (serverId) => native.nativeSyncMcpRuntimeServers(serverId),
    runtimeSyncStatus: (serverId) => native.nativeGetMcpRuntimeSyncStatus(serverId),
    testServer: (serverId, name) => native.nativeTestMcpServer(serverId, name),
    callTool: (serverId, input) => native.nativeCallMcpRuntimeTool(serverId, input),
    inspectProject: (serverId, input) => native.nativeInspectProjectMcp(serverId, input),
    approveProjectServer: (serverId, input) => native.nativeApproveProjectMcpServer(serverId, input),
    revokeProjectServer: (serverId, input) => native.nativeRevokeProjectMcpServer(serverId, input),
    runtimeAuthStatus: (serverId) => native.nativeGetMcpRuntimeAuthStatus(serverId),
  },
  plugin: {
    getStatus: async (serverId) => native.nativeGetPluginStatus(serverId) as never,
    listInstalled: async (serverId) => (await native.nativeGetPlugins(serverId)).installed,
    listEnabled: async (serverId) => (await native.nativeGetPlugins(serverId)).enabled,
    setEnabled: (serverId, input) => native.nativeSetPluginEnabled(serverId, input),
    refresh: (serverId) => native.nativeRefreshPlugins(serverId),
  },
  pty: {
    list: async () => [],
    create: async () => {
      throw new HarnessCapabilityError('mcode', 'pty', 'mcode app-server does not expose PTY routes')
    },
    get: async () => {
      throw new HarnessCapabilityError('mcode', 'pty', 'mcode app-server does not expose PTY routes')
    },
    update: async () => {
      throw new HarnessCapabilityError('mcode', 'pty', 'mcode app-server does not expose PTY routes')
    },
    remove: async () => {
      throw new HarnessCapabilityError('mcode', 'pty', 'mcode app-server does not expose PTY routes')
    },
    listShells: async () => [],
  },
  question: {
    listPending: async (serverId) => (await native.nativeListQuestionnaires(serverId)) as never,
    reply: (serverId, input) =>
      native.nativeReplyQuestionnaire(serverId, {
        requestId: input.requestId,
        sessionID: input.sessionID,
        answers: input.answers,
        fields: input.fields ?? [],
      }),
    reject: (serverId, input) => native.nativeDismissQuestionnaire(serverId, input),
  },
  events: { transport: 'mcode' },
  jobs: {
    list: async (serverId, input) => {
      if (!input.sessionID) return []
      return (await nativeListMcodeBackgroundTasks(serverId, input.sessionID)) as unknown as Record<string, unknown>[]
    },
    cancel: async (serverId, taskId) => {
      const knownSessionID = lookupMcodeBackgroundTaskSession(serverId, taskId)
      if (knownSessionID) {
        try {
          await mcodeRequest(
            serverId,
            mcodeApi(
              `/session/${encodeURIComponent(knownSessionID)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
            ),
            { method: 'POST', body: {} },
          )
          return
        } catch {
          // 记忆的会话可能已失效，回退扫描
        }
      }
      const sessions = await native.nativeListSessions(serverId, { limit: 200, rootsOnly: false })
      let lastError: unknown
      for (const session of sessions.sessions) {
        try {
          await mcodeRequest(
            serverId,
            mcodeApi(`/session/${encodeURIComponent(session.id)}/background-tasks/${encodeURIComponent(taskId)}/stop`),
            { method: 'POST', body: {} },
          )
          rememberMcodeBackgroundTaskSession(serverId, session.id, taskId)
          return
        } catch (error) {
          lastError = error
        }
      }
      const detail = lastError instanceof Error ? ` (${lastError.message})` : ''
      throw new Error(`mcode background task not found: ${taskId}${detail}`)
    },
    delete: (serverId, input) =>
      native.nativeDeleteMcodeBackgroundTask(serverId, input.sessionID, input.taskID),
  },
  goal: {
    get: async (serverId, input) => {
      const res = await mcodeRequest<Record<string, unknown>>(
        serverId,
        mcodeApi(`/session/${encodeURIComponent(input.sessionID)}/goal`),
      )
      const goal = res.goal
      if (!goal || typeof goal !== 'object') return null
      const g = goal as Record<string, unknown>
      const statusRaw = String(g.status ?? '').toLowerCase()
      return {
        id: String(g.goalId ?? g.goal_id ?? g.id ?? ''),
        objective: String(g.objective ?? ''),
        status:
          statusRaw === 'complete' || statusRaw === 'completed'
            ? 'complete'
            : statusRaw === 'active'
              ? 'active'
              : 'paused',
        reason: g.statusReason ?? g.status_reason,
        rounds: Number(g.turnsUsed ?? g.turns_used ?? 0),
        maxRounds: Number(g.requestLimit ?? g.request_limit ?? 0),
        boot: '',
        updatedAt: Number(g.updatedAt ?? g.updated_at ?? Date.now()),
      }
    },
  },
  timeline: mcodeTimeline,
}
