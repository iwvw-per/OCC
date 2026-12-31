// ============================================
// Command API - 命令列表和执行
// ============================================

import { getHarness, getHarnessId } from './harness/registry'
import { nativeListCommands } from './v2NativeCommand'
import { getSkills } from './skill'
import { resolveSessionTarget } from '../utils/sessionKey'
import { directoryCacheKey } from '../utils/directoryUtils'
import { serverStore } from '../store/serverStore'
import i18n from '../i18n'

export interface Command {
  name: string
  description?: string
  keybind?: string
  /**
   * - `api`:服务端 command 注册表(/api/command),走 session.command;
   * - `skill`:v2 技能(/api/skill),走 prompt 的 skills 附件;
   * - `frontend`:纯前端命令(new / compact)。
   */
  source: 'frontend' | 'api' | 'skill'
  /** skill 专用:激活技能用的稳定 id(session.skill / prompt.skills 都按它查找) */
  skillId?: string
}

// Frontend-added slash commands that do not come from GET /command.
// These are executed locally or via dedicated session actions.
function getFrontendCommands(): Command[] {
  return [
    { name: 'new', description: i18n.t('commands:slashCommand.newSessionDesc'), source: 'frontend' },
    { name: 'compact', description: i18n.t('commands:slashCommand.compactDesc'), source: 'frontend' },
  ]
}

// 命令与技能列表来自服务端的静态注册表，内容几乎不变，只在用户新装 skill 或改配置时变化。
// 10 秒的 TTL 等于「几乎必然重新请求」，面板因此经常闪「加载中」。
// 提到 5 分钟：命中缓存时面板瞬间打开（配合 getCachedCommands 同步读），
// 过期后也是先渲染旧数据再后台刷新，用户感知不到等待。
const COMMAND_CACHE_TTL_MS = 5 * 60 * 1000

const commandCache = new Map<string, { data: Command[]; expiresAt: number }>()
const commandInflight = new Map<string, Promise<Command[]>>()

function getCommandCacheKey(directory?: string, serverId?: string): string {
  const sid = serverId ?? serverStore.getActiveServerId()
  // 用与传输格式无关的目录键：pathMode 在 auto 检测期间可能切换，
  // 直接拼 formatPathForApi 会让同一目录算出两个 key，缓存与在途合并同时失效。
  // 同时带上 harness：同一主机上 OpenCode / mcode 可能共享目录甚至 serverId，
  // 命令列表按 harness 各自独立，不能互相覆盖或复用。
  return `${sid}::${getHarnessId(sid)}::${i18n.resolvedLanguage || i18n.language}::${directoryCacheKey(directory)}`
}

async function fetchCommands(directory?: string, serverId?: string): Promise<Command[]> {
  const apiCommands = await fetchApiCommands(directory, serverId)
  const frontendCommands = getFrontendCommands()
  const apiNames = new Set(apiCommands.map(c => c.name))
  return [...apiCommands, ...frontendCommands.filter(c => !apiNames.has(c.name))]
}

async function fetchApiCommands(directory?: string, serverId?: string): Promise<Command[]> {
  // 命令与技能互不依赖，此前是串行两次往返（/api/command 再 /api/skill），
  // 慢网络下叠加成数百毫秒。并行发出，总耗时取两者较大值。
  const [commandsResult, skillsResult] = await Promise.allSettled([
    nativeListCommands(serverId, { directory }),
    getSkills(directory, serverId),
  ])

  let apiCommands: Command[] = []
  if (commandsResult.status === 'fulfilled') {
    apiCommands = commandsResult.value.map(command => ({ ...command, source: 'api' as const }))
  }
  // 命令请求失败时后端可能不可达，前端命令仍然可用（由 fetchCommands 合并）

  // v2 把 command 与 skill 拆开(/api/command 只返回纯命令)。这里额外合并
  // skill,使 slash 面板能继续通过 / 调出 skill。
  //
  // ⚠️ 必须用 skill.id 而不是 name:
  //   - name 是展示名,可能含空格(例如 "Deep Search"),而斜杠 token 不能含空格:
  //     用 name 拼出的 `/Deep Search` 会被解析成 command="Deep" + args="Search",
  //     session.command 必然 404;
  //   - id 才是 v2 激活技能的稳定标识(session.skill / prompt.skills 都按 id 查找)。
  const existingNames = new Set(apiCommands.map(c => c.name))
  const skillCommands: Command[] = []
  if (skillsResult.status === 'fulfilled') {
    for (const skill of skillsResult.value) {
      if (!skill || typeof skill !== 'object') continue
      const id = (skill as { id?: string }).id
      // 没有 id 的技能无法被激活:宁可不显示,也不要给用户一个点了没反应的条目。
      if (!id || existingNames.has(id)) continue
      skillCommands.push({
        name: id,
        description: (skill as { description?: string }).description,
        source: 'skill',
        skillId: id,
      })
      existingNames.add(id)
    }
  }
  // 技能拉取失败不阻塞命令面板，纯命令仍可用

  return [...apiCommands, ...skillCommands]
}

/**
 * 同步读取缓存（不论是否过期）。
 *
 * 面板打开时先调它拿旧数据立刻渲染，再在后台调 `getCommands` 刷新：
 * 这样面板永远瞬间打开，用户感知不到「加载中」，同时新装的 skill
 * 也能在下一次刷新后出现。返回 null 表示从未成功加载过。
 */
export function getCachedCommands(directory?: string, serverId?: string): Command[] | null {
  return commandCache.get(getCommandCacheKey(directory, serverId))?.data ?? null
}

export async function getCommands(directory?: string, serverId?: string): Promise<Command[]> {
  const key = getCommandCacheKey(directory, serverId)
  const now = Date.now()
  const cached = commandCache.get(key)
  if (cached && cached.expiresAt > now) {
    return cached.data
  }

  const inflight = commandInflight.get(key)
  if (inflight) {
    return inflight
  }

  const request = fetchCommands(directory, serverId)
    .then(data => {
      commandCache.set(key, { data, expiresAt: Date.now() + COMMAND_CACHE_TTL_MS })
      return data
    })
    .finally(() => {
      commandInflight.delete(key)
    })

  commandInflight.set(key, request)
  return request
}

export async function prefetchCommands(directory?: string, serverId?: string): Promise<void> {
  await getCommands(directory, serverId)
}

export async function executeCommand(
  sessionId: string,
  command: string,
  args: string = '',
  _directory?: string,
  serverId?: string,
): Promise<unknown> {
  const target = resolveSessionTarget(sessionId, serverId)
  const adapter = getHarness(target.serverId)
  if (!adapter.command.executeCommand) return undefined
  return adapter.command.executeCommand(target.serverId, {
    sessionID: target.sessionId,
    command,
    args,
    directory: _directory,
  })
}

/**
 * 按 id 查是否存在同名 skill,返回可执行的技能 id(不存在返回 null)。
 *
 * v2 的 session.command 只会从 command 注册表解析名字,技能名/技能 id 传给它
 * 一律返回 CommandNotFoundError(实测 404)。所以技能必须单独识别并走 executeSkill。
 *
 * 用 `getCommands`(已合并 command + skill 且按 id 去重)而不是直接查技能表:
 * 这样与 command 重名的 skill 不会被误判成技能,复用同一份缓存。
 */
export async function findSkillId(
  name: string,
  directory?: string,
  serverId?: string,
): Promise<string | null> {
  if (!name) return null
  try {
    const commands = await getCommands(directory, serverId)
    const match = commands.find(command => command.source === 'skill' && command.name === name)
    return match?.skillId ?? null
  } catch {
    // 命令列表拿不到时按「不是技能」处理,命令路径照常尝试
  }
  return null
}

/**
 * 激活技能(v2)。
 *
 * v2 没有「技能即命令」这回事:`session.command` 只认命令注册表。技能是通过
 * `session.prompt` 的 `skills` 附件注入的(实测 `{skills:[{id}]}` 会被展开成
 * user 消息 + `<skill_content>`)。`text` 原样保留用户输入,便于对话流回显。
 */
export async function executeSkill(
  sessionId: string,
  skillId: string,
  text: string = '',
  _directory?: string,
  serverId?: string,
): Promise<void> {
  const target = resolveSessionTarget(sessionId, serverId)
  const adapter = getHarness(target.serverId)
  if (!adapter.command.executeSkill) return
  await adapter.command.executeSkill(target.serverId, {
    sessionID: target.sessionId,
    skillId,
    text,
    directory: _directory,
  })
}
