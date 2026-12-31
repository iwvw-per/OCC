// ============================================
// OpenCode v2 Harness 适配器
// ============================================

import type { HarnessAdapter, HarnessCapabilities } from '../types'
import * as session from './session'
import * as message from './message'
import * as agent from './agent'
import * as config from './config'
import * as permissionPolicy from './permissionPolicy'
import * as command from './command'
import * as file from './file'
import * as project from './project'
import * as pty from './pty'
import * as worktree from './worktree'
import { opencodeTimeline } from './timeline'
import { getV2Client } from '../../sdkV2'
import { adaptPluginList } from '../../v2/plugin'
import { adaptFormToQuestionRequest } from '../../v2/form'
import { formatPathForApi } from '../../../utils/directoryUtils'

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
  gitWrite: true,
  projects: true,
  worktrees: true,
  config: true,
  configWrite: true,
  commands: true,
  skills: true,
  mcp: true,
  plugins: true,
  pty: true,
  forms: true,
  revert: true,
  fork: true,
  compact: true,
  queue: true,
  goals: true,
  backgroundJobs: true,
  usageStats: true,
  automations: true,
  timeline: true,
  lightweightProjection: true,
  turnSummaries: false,
}

export const opencodeHarness: HarnessAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  capabilities,
  session: {
    list: (serverId, input) => session.nativeListSessions(serverId, input),
    get: (serverId, sessionID) => session.nativeGetSession(serverId, sessionID),
    create: (serverId, input) => session.nativeCreateSession(serverId, input),
    update: (serverId, input) => session.nativeUpdateSession(serverId, input),
    remove: (serverId, sessionID) => session.nativeRemoveSession(serverId, sessionID),
    interrupt: (serverId, sessionID) => session.nativeInterruptSession(serverId, sessionID),
    wait: (serverId, sessionID) => session.nativeWaitSession(serverId, sessionID),
    background: (serverId, sessionID) => session.nativeBackgroundSession(serverId, sessionID),
    revertMessage: (serverId, input) => session.nativeRevertMessage(serverId, input),
    unrevert: (serverId, sessionID) => session.nativeUnrevertSession(serverId, sessionID),
    fork: (serverId, input) => session.nativeForkSession(serverId, input),
    compact: (serverId, sessionID) => session.nativeCompactSession(serverId, sessionID),
    listChildren: (serverId, parentID) => session.nativeListChildSessions(serverId, parentID),
    replyForm: (serverId, input) => session.nativeReplyForm(serverId, input),
    cancelForm: (serverId, input) => session.nativeCancelForm(serverId, input),
    view: (serverId, input) => session.nativeViewSession(serverId, input),
    listInbox: (serverId, sessionID) => session.nativeListInbox(serverId, sessionID),
    cancelInbox: (serverId, sessionID, inboxID) => session.nativeCancelInbox(serverId, sessionID, inboxID),
    context: (serverId, sessionID) => session.nativeGetSessionContext(serverId, sessionID),
    generateSessionText: (serverId, input) => session.nativeGenerateSessionText(serverId, input),
    generateText: (serverId, input) => session.nativeGenerateText(serverId, input),
    active: (serverId) => session.nativeActiveSessions(serverId),
    diff: async (serverId, input) => {
      const client = getV2Client(serverId)
      const res = await client.session.diff({ sessionID: input.sessionID })
      return Array.isArray(res) ? (res as never[]) : []
    },
  },
  message: {
    prompt: (serverId, input) => message.nativePrompt(serverId, input),
    list: (serverId, input) => message.nativeListMessages(serverId, input) as never,
  },
  agent: {
    listAgents: (serverId, input) => agent.nativeListAgents(serverId, input),
    listPermissions: (serverId) => agent.nativeListPermissions(serverId),
    replyPermission: async (serverId, input) => {
      if (!input.sessionID) return false
      await getV2Client(serverId).permission.reply({
        sessionID: input.sessionID,
        requestID: input.requestId,
        decision: input.reply as never,
        message: input.message,
      })
      return true
    },
    getPermissionPolicy: (serverId) => permissionPolicy.opencodeGetPermissionPolicy(serverId),
    addPermissionRule: (serverId, input) => permissionPolicy.opencodeAddPermissionRule(serverId, input),
    removePermissionRule: (serverId, rule) => permissionPolicy.opencodeRemovePermissionRule(serverId, rule),
  },
  config: {
    getConfig: (serverId, input) => config.nativeGetConfig(serverId, input),
    getConfigWithSources: (serverId, input) => config.nativeGetConfigWithSources(serverId, input),
    getConfigEntries: (serverId, input) => config.nativeGetConfigEntries(serverId, input),
    writeFile: (serverId, input) => config.nativeWriteFile(serverId, input),
    reloadLocations: (serverId) => config.nativeReloadLocations(serverId),
    getProviders: (serverId, input) => config.nativeGetProviders(serverId, input),
    updateShell: async (serverId, shell) => {
      await getV2Client(serverId).config.update({ shell: shell as string | null })
    },
  },
  command: {
    listCommands: (serverId, input) => command.nativeListCommands(serverId, input),
    listSkills: (serverId, input) => command.nativeListSkills(serverId, input),
    executeCommand: async (serverId, input) => {
      await getV2Client(serverId).session.command({
        sessionID: input.sessionID,
        name: input.command,
        text: input.args ?? '',
      })
      return undefined
    },
    executeSkill: async (serverId, input) => {
      await getV2Client(serverId).session.prompt({
        sessionID: input.sessionID,
        text: input.text ?? '',
        skills: [{ id: input.skillId }],
      })
    },
  },
  file: {
    listDirectory: (serverId, input) => file.nativeListDirectory(serverId, input),
    readFile: (serverId, input) => file.nativeReadFile(serverId, input),
    findFiles: (serverId, input) => file.nativeFindFiles(serverId, input),
  },
  vcs: {
    getInfo: (serverId, input) => agent.nativeGetVcsInfo(serverId, input),
    getDiff: (serverId, input) => agent.nativeGetVcsDiff(serverId, input),
    getStatus: (serverId, input) => agent.nativeGetVcsStatus(serverId, input),
  },
  project: {
    getLocation: (serverId, directory) => project.nativeGetLocation(serverId, directory),
    getCurrentProject: (serverId, input) => project.nativeGetCurrentProject(serverId, input),
    listProjects: (serverId, input) => project.nativeListProjects(serverId, input),
    initGit: (serverId) => project.nativeInitGit(serverId),
  },
  worktree: {
    listEntries: (serverId, input) => worktree.nativeListWorktreeEntries(serverId, input),
    list: (serverId, input) => worktree.nativeListWorktrees(serverId, input),
    remove: (serverId, input) => worktree.nativeRemoveWorktree(serverId, input),
    refresh: (serverId, input) => worktree.nativeRefreshWorktrees(serverId, input),
    create: (serverId, input) => worktree.nativeCreateWorktree(serverId, input),
  },
  mcp: {
    getStatus: (serverId) => agent.nativeGetMcpStatus(serverId),
    add: async (serverId, input) => {
      await getV2Client(serverId).mcp.add({
        server: input.name,
        config: input.config as never,
        location: input.directory ? { directory: input.directory } : undefined,
      })
    },
    connect: async (serverId, input) => {
      await getV2Client(serverId).mcp.connect({
        server: input.name,
        location: input.directory ? { directory: input.directory } : undefined,
      })
    },
    disconnect: async (serverId, input) => {
      await getV2Client(serverId).mcp.disconnect({
        server: input.name,
        location: input.directory ? { directory: input.directory } : undefined,
      })
    },
    startAuth: async () => ({ url: '' }),
    authenticate: async () => {},
  },
  plugin: {
    getStatus: async (serverId, input) => {
      const client = getV2Client(serverId)
      const res = await client.plugin.list({
        location: input.directory ? { directory: input.directory } : undefined,
      })
      return adaptPluginList((res as { data?: unknown } | null | undefined)?.data)
    },
  },
  pty: {
    list: (serverId, input) => pty.nativeListPtySessions(serverId, input),
    create: (serverId, input) => pty.nativeCreatePtySession(serverId, input),
    get: (serverId, input) => pty.nativeGetPtySession(serverId, input),
    update: (serverId, input) => pty.nativeUpdatePtySession(serverId, input),
    remove: (serverId, ptyID) => pty.nativeRemovePtySession(serverId, ptyID),
    listShells: async (serverId) => {
      const res = await getV2Client(serverId).config.shells()
      return res as never
    },
  },
  question: {
    listPending: async (serverId, input) => {
      const res = await getV2Client(serverId).form.list({
        location: { directory: formatPathForApi(input.directory, serverId) },
      })
      const data = (res as { data?: unknown } | undefined)?.data
      return Array.isArray(data) ? (data.map(adaptFormToQuestionRequest) as never) : []
    },
    reply: async (serverId, input) => {
      if (!input.fields || input.fields.length === 0) return false
      const answer: Record<string, string | number | boolean | string[]> = {}
      input.fields.forEach((field, idx) => {
        const values = input.answers[idx] ?? []
        switch (field.type) {
          case 'boolean':
            answer[field.key] = values[0] === 'true'
            break
          case 'number':
          case 'integer':
            answer[field.key] = values[0] !== undefined ? Number(values[0]) : ''
            break
          default:
            answer[field.key] = field.type === 'multiselect' ? values : values[0] ?? ''
        }
      })
      await session.nativeReplyForm(serverId, {
        sessionID: input.sessionID,
        formID: input.requestId,
        answer,
      })
      return true
    },
    reject: async (serverId, input) => {
      if (!input.fields || input.fields.length === 0) return false
      await session.nativeCancelForm(serverId, {
        sessionID: input.sessionID,
        formID: input.requestId,
      })
      return true
    },
  },
  events: { transport: 'v2' },
  timeline: opencodeTimeline,
}
