// ============================================
// ACP / PI Harness 契约骨架
// ============================================
//
// PI（earendil-works/pi）本身是 TypeScript agent harness，提供 SDK
// （@earendil-works/pi-coding-agent）与 CLI 的 RPC / JSON 输出模式；社区通过
// ACP（Agent Client Protocol）适配器（如 pi-acp）把它暴露给编辑器/客户端。
//
// ACP 标准覆盖会话、消息流、工具调用与权限；**不覆盖**工作区文件、Git、
// 配置、扩展（skill/plugin/MCP）管理，PI 本身也没有权限系统。因此 ACP/PI
// 适配器的能力表必须显式把这些项标成 false 或由独立扩展接口补齐，不能假设
// OpenCode 的 API 形状存在。
//
// 这里只定义可复用的装配骨架，等接入具体 ACP 传输（stdio JSON-RPC）时
// 再实现各能力方法并注册进 registry。

import type { HarnessAdapter, HarnessCapabilities } from '../types'
import { HarnessCapabilityError } from '../types'

export const acpCapabilities: HarnessCapabilities = {
  sessions: false,
  messages: false,
  permissions: false,
  questions: false,
  models: false,
  agents: false,
  files: false,
  fileWrite: false,
  search: false,
  vcs: false,
  gitWrite: false,
  projects: false,
  worktrees: false,
  config: false,
  configWrite: false,
  commands: false,
  skills: false,
  mcp: false,
  plugins: false,
  pty: false,
  forms: false,
  revert: false,
  fork: false,
  compact: false,
  queue: false,
  goals: false,
  backgroundJobs: false,
  usageStats: false,
  automations: false,
  timeline: false,
  lightweightProjection: false,
  turnSummaries: false,
}

export interface AcpTransport {
  request(method: string, params?: unknown): Promise<unknown>
  notify?(method: string, params?: unknown): Promise<void>
  close?(): Promise<void>
}

export interface AcpHarnessOptions {
  /** ACP 或 PI 原生传输。 */
  transport: AcpTransport
  /** PI 的官方 SDK/CLI 适配器可声明额外能力（如 steer/followUp）。 */
  capabilities?: Partial<HarnessCapabilities>
  /** 能力未覆盖时的兜底钩子，便于 PI 扩展（文件/配置）按需补齐。 */
  extension?: Partial<Pick<HarnessAdapter, 'file' | 'vcs' | 'config' | 'command' | 'mcp' | 'plugin'>>
}

function unsupported(harness: 'acp', capability: keyof HarnessCapabilities): never {
  throw new HarnessCapabilityError(harness, capability)
}

/**
 * 创建 ACP 适配器。默认实现仅声明协议能力边界；具体协议方法待接入时实现。
 */
export function createAcpHarness(options: AcpHarnessOptions): HarnessAdapter {
  const capabilities: HarnessCapabilities = { ...acpCapabilities, ...(options.capabilities ?? {}) }
  void options
  const reject = <T>(capability: keyof HarnessCapabilities): Promise<T> => {
    try {
      return Promise.reject(unsupported('acp', capability)) as Promise<T>
    } catch (error) {
      return Promise.reject(error)
    }
  }
  return {
    id: 'acp',
    label: 'ACP / PI',
    capabilities,
    session: {
      list: () => reject('sessions'),
      get: () => reject('sessions'),
      create: () => reject('sessions'),
      update: () => reject('sessions'),
      remove: () => reject('sessions'),
      interrupt: () => reject('sessions'),
      wait: () => reject('sessions'),
      background: () => reject('sessions'),
      revertMessage: () => reject('revert'),
      unrevert: () => reject('revert'),
      fork: () => reject('fork'),
      compact: () => reject('compact'),
      listChildren: () => reject('sessions'),
      replyForm: () => reject('forms'),
      cancelForm: () => reject('forms'),
      view: () => reject('sessions'),
      listInbox: () => reject('sessions'),
      cancelInbox: () => reject('sessions'),
      context: () => reject('sessions'),
      generateSessionText: () => reject('sessions'),
      generateText: () => reject('sessions'),
      active: () => reject('sessions'),
    },
    message: {
      prompt: () => reject('messages'),
      list: () => reject('messages'),
    },
    agent: {
      listAgents: () => reject('agents'),
      listPermissions: () => reject('permissions'),
      replyPermission: () => reject('permissions'),
    },
    config: {
      getConfig: () => reject('config'),
      getConfigWithSources: () => reject('config'),
      getConfigEntries: () => reject('config'),
      writeFile: () => reject('configWrite'),
      reloadLocations: () => reject('config'),
      getProviders: () => reject('models'),
    },
    command: {
      listCommands: () => reject('commands'),
      listSkills: () => reject('skills'),
    },
    file: {
      listDirectory: () => reject('files'),
      readFile: () => reject('files'),
      findFiles: () => reject('search'),
    },
    vcs: {
      getInfo: () => reject('vcs'),
      getDiff: () => reject('vcs'),
      getStatus: () => reject('vcs'),
    },
    project: {
      getLocation: () => reject('projects'),
      getCurrentProject: () => reject('projects'),
      listProjects: () => reject('projects'),
      initGit: () => reject('gitWrite'),
    },
    worktree: {
      listEntries: () => reject('worktrees'),
      list: () => reject('worktrees'),
      remove: () => reject('worktrees'),
      refresh: () => reject('worktrees'),
      create: () => reject('worktrees'),
    },
    mcp: {
      getStatus: () => reject('mcp'),
      add: () => reject('mcp'),
      connect: () => reject('mcp'),
      disconnect: () => reject('mcp'),
      startAuth: () => reject('mcp'),
      authenticate: () => reject('mcp'),
    },
    plugin: {
      getStatus: () => reject('plugins'),
    },
    pty: {
      list: () => reject('pty'),
      create: () => reject('pty'),
      get: () => reject('pty'),
      update: () => reject('pty'),
      remove: () => reject('pty'),
    },
    question: {
      listPending: () => reject('questions'),
      reply: () => reject('questions'),
      reject: () => reject('questions'),
    },
    events: { transport: 'acp' },
    ...(options.extension ?? {}),
  }
}
