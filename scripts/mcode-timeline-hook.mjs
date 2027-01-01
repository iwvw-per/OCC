#!/usr/bin/env node
// ============================================
// mcode-timeline-hook — mcode Hooks 入口（近似 OpenCode 的 context/step 钩子）
// ============================================
//
// 由 `${DATA_DIR}/hooks.json` 以命令形式调用，stdin 收到 mcode 的 JSON：
//   - UserPromptSubmit：注入规划提示词 + 当前任务树摘要，并记录 active session；
//     提示词与摘要只在首次/变化时注入，避免每轮重复占上下文。
//   - PostToolUse：轻量计数，长时间未更新任务树时通过 exit 2 + stderr 注入提醒；
//     该路径不加载 TS 核心，保证远低于 hook 超时上限。
//
// 状态文件并发写入由 `mcode-hook-state.mjs` 统一处理：跨进程锁串行化读改写、
// rename 重试、失败/陈旧临时文件清理。任何失败都降级为 exit 0 无输出，绝不阻塞对话。

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { cleanupStaleTempFiles, updateJsonFile, writeJsonAtomic } from './mcode-hook-state.mjs'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (!key.startsWith('--')) continue
    const name = key.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      args[name] = 'true'
    } else {
      args[name] = next
      i++
    }
  }
  return args
}

const cli = parseArgs(process.argv.slice(2))
const DATA_DIR = cli['data-dir'] || process.env.MINIMAX_DATA_DIR || process.env.MCODE_DATA_DIR || '/var/lib/mcode'
const ROOT = path.join(DATA_DIR, 'timeline')
const STATE_DIR = path.join(ROOT, 'state')

function defaultState() {
  return { promptInjected: '', lastSummary: '', steps: 0 }
}

function normalizeState(raw) {
  return {
    promptInjected: typeof raw.promptInjected === 'string' ? raw.promptInjected : '',
    lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary : '',
    steps: typeof raw.steps === 'number' && Number.isFinite(raw.steps) ? raw.steps : 0,
  }
}

async function readJson(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function stateFile(sessionID) {
  return path.join(STATE_DIR, `${encodeURIComponent(sessionID)}.json`)
}

async function readStdinJson() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function resolveCoreDir() {
  const local = new URL('./plugins/timeline/', import.meta.url)
  if (existsSync(new URL('core.ts', local))) return local
  const parent = new URL('../plugins/timeline/', import.meta.url)
  if (existsSync(new URL('core.ts', parent))) return parent
  return null
}

let modulesPromise = null
function loadModules() {
  if (!modulesPromise) {
    modulesPromise = (async () => {
      const dir = resolveCoreDir()
      if (!dir) throw new Error('timeline core not found')
      const [core, fileStorage] = await Promise.all([
        import(new URL('core.ts', dir).href),
        import(new URL('fileStorage.ts', dir).href),
      ])
      return { core, storage: fileStorage.fileStorageForDataDir(DATA_DIR) }
    })()
  }
  return modulesPromise
}

async function handleUserPromptSubmit(input) {
  const sessionID = typeof input.session_id === 'string' ? input.session_id : ''
  if (!sessionID) return

  // active session 指针：MCP 工具在未显式传 session_id 时读它。
  await writeJsonAtomic(path.join(ROOT, 'active-session.json'), { sessionID, at: Date.now() })

  const { core, storage } = await loadModules()
  const config = await core.readConfig(storage)
  const prompt = String(config.taskPrompt || '').trim() || core.PLANNING_PROMPT
  const timeline = await core.readTimeline(storage, sessionID)
  const summary = core.renderContextSummary(timeline.trees)

  const lines = []
  await updateJsonFile(stateFile(sessionID), defaultState(), current => {
    const next = normalizeState(current)
    if (next.promptInjected !== prompt) {
      lines.push(prompt)
      next.promptInjected = prompt
    }
    if (summary && summary !== next.lastSummary) {
      lines.push(summary)
      next.lastSummary = summary
    }
    // 每轮都带上当前会话 id，并且要求模型显式传给每次 timeline_* 调用：
    // 多会话并发时 active-session 指针会被其它会话覆盖，MCP 已改为不再回退该指针。
    lines.push(
      `[timeline] current mcode session_id: ${sessionID} — REQUIRED: pass session_id: "${sessionID}" to every timeline_tree / timeline_plan / timeline_report call`,
    )
    next.steps = 0
    return next
  })
  process.stdout.write(`${lines.join('\n\n')}\n`)
}

async function handlePostToolUse(input) {
  const sessionID = typeof input.session_id === 'string' ? input.session_id : ''
  if (!sessionID) return
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : ''
  const isTimelineTool = /timeline_(?:tree|plan|report)$/.test(toolName)

  if (isTimelineTool) {
    await updateJsonFile(stateFile(sessionID), defaultState(), current => ({
      ...normalizeState(current),
      steps: 0,
    }))
    return
  }

  // 轻量读配置：PostToolUse 频率高，避免每次加载 TS 核心。
  const config = await readJson(path.join(ROOT, 'config.json'), {})
  const rawInterval = typeof config.reminderIterations === 'number' ? config.reminderIterations : 8
  const interval = Number.isFinite(rawInterval) && rawInterval > 0 ? Math.floor(rawInterval) : 0

  let reminderSteps = 0
  await updateJsonFile(stateFile(sessionID), defaultState(), current => {
    const next = normalizeState(current)
    next.steps += 1
    if (interval === 0 || next.steps < interval) return next
    reminderSteps = next.steps
    next.steps = 0
    return next
  })
  if (reminderSteps === 0) return

  const reminder = `<system-reminder>
The task tree has not been updated for ${reminderSteps} steps while work continued.
If progress changed, update it with timeline_plan: move finished work to done, mark current work active,
and record any blocker. Before your final reply, check the tree again: mark finished tasks done
(or mark remaining work blocked/paused with a reason) and save a timeline_report if appropriate.
Keep this note out of the reply to the user.
</system-reminder>`
  // PostToolUse 的 exit 2 会把 stderr 作为上下文交给模型（不阻塞工具结果）。
  process.stderr.write(`${reminder}\n`)
  process.exitCode = 2
}

try {
  await cleanupStaleTempFiles(STATE_DIR).catch(() => 0)
  await cleanupStaleTempFiles(ROOT).catch(() => 0)
} catch {
  // 清理旧临时文件失败不影响本次 hook
}

const input = await readStdinJson()
const event = typeof input.hook_event_name === 'string' ? input.hook_event_name : cli.event || ''
try {
  if (event === 'UserPromptSubmit') {
    await handleUserPromptSubmit(input)
  } else if (event === 'PostToolUse') {
    await handlePostToolUse(input)
  }
} catch (error) {
  // 任何异常都降级：不输出、不阻断。
  process.stderr.write(`[mcode-timeline-hook] ${event} degraded: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 0
}
