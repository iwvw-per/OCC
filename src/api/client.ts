// ============================================
// API Client for OpenCode Backend
// 基于 @opencode-ai/sdk: /config, /project, /provider 相关接口
// ============================================

import { getHarness } from './harness/registry'
import { nativeGetProviders } from './v2NativeConfig'
import { nativeGetCurrentProject, nativeListProjects, nativeInitGit } from './v2NativeProject'
import { directoryCacheKey } from '../utils/directoryUtils'
import { serverStore } from '../store/serverStore'
import { ttlCacheGet, ttlCacheSet } from '../utils/ttlCache'
import { microCache, invalidateMicroCache } from '../utils/microCache'
import { singleFlight } from '../utils/singleFlight'
import { isRecord } from '../utils/typeGuards'
import type { ModelInfo, ApiProject, ApiPath } from './types'

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (isRecord(value)) return value
  throw new Error(message)
}

function requireArray<T = unknown>(value: unknown, message: string): T[] {
  if (Array.isArray(value)) return value as T[]
  throw new Error(message)
}

// Re-export all types
export * from './types'

// Re-export from Attachment feature
export { fromFilePart, fromAgentPart } from '../features/attachment'

// Re-export from sub-modules
export * from './session'
export * from './message'
export * from './permission'
export * from './file'
export * from './agent'
export * from './skill'
export * from './events'
export * from './config'
export * from './vcs'
export * from './mcp'
export * from './plugin'
export * from './location'
export * from './pty'
export * from './worktree'
export * from './command'
export * from './global'

// ============================================
// Model API Functions
// 基于 SDK: config.providers()
// ============================================

export async function getActiveModels(
  directory?: string,
  serverId?: string,
  options?: { force?: boolean },
): Promise<ModelInfo[]> {
  const sid = serverId ?? serverStore.getActiveServerId()
  const cacheKey = `providers-models:${sid}:${directoryCacheKey(directory ?? '')}`
  if (options?.force) {
    invalidateMicroCache(cacheKey)
  }
  const data = requireRecord(
    /**
     * 用 microCache 合并「模块级预取 + 组件挂载」两次拉取(每次是两个请求:
     * provider.list + model.list,经隧道各约 1.1s)。这里只读该对象、另建
     * models 数组,所以共享缓存引用是安全的。
     */
    await microCache(cacheKey, () => nativeGetProviders(sid, { directory }), { ttlMs: 1500 }),
    'Invalid OpenCode providers response',
  )
  const providers = requireArray<Record<string, unknown>>(data.providers, 'Invalid OpenCode providers response')
  const models: ModelInfo[] = []

  for (const provider of providers) {
    const providerModels = isRecord(provider.models) ? provider.models : {}
    for (const [, rawModel] of Object.entries(providerModels)) {
      if (!isRecord(rawModel)) continue
      const model = rawModel
      if (model.enabled !== false && model.status !== 'deprecated') {
        const limit = isRecord(model.limit) ? model.limit : {}
        const capabilities = isRecord(model.capabilities) ? model.capabilities : {}
        const inputCapabilities = isRecord(capabilities.input) ? capabilities.input : {}
        const variants = isRecord(model.variants) ? Object.keys(model.variants) : []
        const modelId = typeof model.id === 'string' ? model.id : ''
        if (!modelId) continue

        models.push({
          id: modelId,
          name: typeof model.name === 'string' ? model.name : modelId,
          providerId:
            typeof provider.id === 'string' && provider.id
              ? provider.id
              : typeof model.providerID === 'string'
                ? model.providerID
                : '',
          providerName:
            typeof provider.name === 'string'
              ? provider.name
              : typeof provider.id === 'string' && provider.id
                ? provider.id
                : typeof model.providerID === 'string'
                  ? model.providerID
                  : '',
          family: typeof model.family === 'string' ? model.family : '',
          contextLimit: typeof limit.context === 'number' ? limit.context : 0,
          inputLimit: typeof limit.input === 'number' ? limit.input : 0,
          outputLimit: typeof limit.output === 'number' ? limit.output : 0,
          supportsReasoning: capabilities.reasoning === true,
          supportsImages: inputCapabilities.image === true,
          supportsPdf: inputCapabilities.pdf === true,
          supportsAudio: inputCapabilities.audio === true,
          supportsVideo: inputCapabilities.video === true,
          supportsToolcall: capabilities.toolcall === true,
          variants,
        })
      }
    }
  }

  if (models.length === 0) {
    // 服务端刚启动/瞬态异常时不应把空列表缓存 1.5s，立即失效以便重试直达后端
    invalidateMicroCache(cacheKey)
  }

  return models
}

// ============================================
// Project API Functions
// 基于 SDK: project.*
// ============================================

/**
 * 获取当前项目
 *
 * 首屏多个组件各自调用；合并同 key 在途请求。
 */
export async function getCurrentProject(directory?: string, serverId?: string): Promise<ApiProject> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return singleFlight(`project-current:${sid}:${directoryCacheKey(directory)}`, async () => {
    return nativeGetCurrentProject(sid, { directory }) as unknown as ApiProject
  })
}

/**
 * 获取项目列表
 *
 * 首屏 useProject 与侧栏项目分组会各拉一次；合并同 key 在途请求。
 */
export async function getProjects(directory?: string, serverId?: string): Promise<ApiProject[]> {
  const sid = serverId ?? serverStore.getActiveServerId()
  return singleFlight(`project-list:${sid}:${directoryCacheKey(directory)}`, async () => {
    return nativeListProjects(sid, { directory }) as unknown as ApiProject[]
  })
}

/**
 * 初始化 Git 仓库
 */
export async function initGitProject(_directory?: string, serverId?: string): Promise<ApiProject> {
  // v2 的 initGit 以服务器当前 project 为作用域，不接受 directory 参数；
  // 保留形参是为了不打断调用方签名。
  const sid = serverId ?? serverStore.getActiveServerId()
  return nativeInitGit(sid) as unknown as ApiProject
}

// ============================================
// Path API Functions
// ============================================

/** /path 在服务器运行期基本不变，用短 TTL 合并同一服务器的重复调用 */
const PATH_CACHE_TTL_MS = 60_000
const PATH_CACHE_PREFIX = 'server-path:'

export async function getPath(serverId?: string): Promise<ApiPath> {
  const cacheServerId = serverId ?? serverStore.getActiveServerId()
  const cacheKey = `${PATH_CACHE_PREFIX}${cacheServerId}`
  const cached = ttlCacheGet<ApiPath>(cacheKey, PATH_CACHE_TTL_MS)
  if (cached) return cached

  const sid = cacheServerId
  // 合并并发调用：DirectoryContext 两个 effect + ProjectDialog 会在同一帧各调一次
  // location.get，经隧道每次约 1s；不合并就会重复 3 次。
  return singleFlight(cacheKey, async () => {
    const info = await getHarness(sid).project.getLocation(sid)
    const project = info.project as { directory?: string; canonical?: string } | undefined
    const directory = project?.canonical ?? project?.directory ?? (typeof info.directory === 'string' ? info.directory : '')
    const path = {
      home: '',
      state: '',
      config: '',
      worktree: directory,
      directory,
    } satisfies ApiPath
    ttlCacheSet(cacheKey, path, PATH_CACHE_TTL_MS)
    return path
  })
}
