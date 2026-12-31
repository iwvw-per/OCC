#!/usr/bin/env node

/**
 * install-mcode-timeline.mjs - 把 OCC timeline 能力安装到本机 mcode 运行时
 *
 * 动作：
 *   1. 复制 mcode-bridge.mjs 与共享核心到 bridge 部署目录（默认 /opt/mcode-bridge）
 *   2. 在 mcode dataDir 的 hooks.json 合并写入 UserPromptSubmit / PostToolUse hook
 *      （保留已有条目与未知字段，写有效 JSON 与 600 权限）
 *   3. 安装 timeline Skill 到 ${DATA_DIR}/skills/occ-timeline/SKILL.md
 *   4. 通过 bridge 的 app-server 代理注册 occ-timeline MCP server（stdio）
 *   5. 可选（--restart-bridge）：杀掉旧 bridge 进程，由 API Monitor agent 自动拉起
 *
 * 用法：
 *   node scripts/install-mcode-timeline.mjs [--data-dir /var/lib/mcode]
 *        [--bridge-dir /opt/mcode-bridge] [--dry-run] [--restart-bridge]
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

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
const DATA_DIR = resolve(cli['data-dir'] || process.env.MINIMAX_DATA_DIR || '/var/lib/mcode')
const BRIDGE_DIR = resolve(cli['bridge-dir'] || '/opt/mcode-bridge')
const DRY_RUN = cli['dry-run'] === 'true'
const RESTART_BRIDGE = cli['restart-bridge'] === 'true'
const MCP_SERVER_NAME = 'occ-timeline'

function log(...args) {
  console.log('[install-mcode-timeline]', ...args)
}

function writeAtomic(file, content, mode) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, content, { encoding: 'utf8', mode })
  renameSync(tmp, file)
  try {
    chmodSync(file, mode)
  } catch {
    // ignore
  }
}

// ============================================
// 1. 复制 bridge 与共享核心
// ============================================

function shipmentCoreFiles() {
  const source = join(root, 'plugins/timeline')
  const skip = new Set(['index.ts', 'rpc.ts', 'vitest.config.ts'])
  return readdirSync(source)
    .filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && !skip.has(name))
    .filter(name => statSync(join(source, name)).isFile())
}

function installBridge() {
  const bridgeSource = join(root, 'scripts/mcode-bridge.mjs')
  const bridgeTarget = join(BRIDGE_DIR, 'mcode-bridge.mjs')
  const files = shipmentCoreFiles()
  log(`bridge: ${bridgeSource} -> ${bridgeTarget}`)
  log(`core: ${files.length} files -> ${join(BRIDGE_DIR, 'plugins/timeline')}`)
  if (DRY_RUN) return
  mkdirSync(BRIDGE_DIR, { recursive: true })
  writeAtomic(bridgeTarget, readFileSync(bridgeSource, 'utf8'), 0o755)
  const coreTarget = join(BRIDGE_DIR, 'plugins/timeline')
  mkdirSync(coreTarget, { recursive: true })
  const packageJson = join(root, 'plugins/timeline/package.json')
  if (existsSync(packageJson)) {
    writeAtomic(join(coreTarget, 'package.json'), readFileSync(packageJson, 'utf8'), 0o644)
  }
  for (const name of files) {
    cpSync(join(root, 'plugins/timeline', name), join(coreTarget, name))
  }
}

// ============================================
// 2. hooks.json（保留已有条目）
// ============================================

function hookCommand(event) {
  const script = join(__dirname, 'mcode-timeline-hook.mjs')
  return `node "${script}" --data-dir "${DATA_DIR}" --event ${event}`
}

function hookHandlers() {
  return {
    UserPromptSubmit: {
      name: 'OCC Timeline planning context',
      type: 'command',
      command: hookCommand('UserPromptSubmit'),
      timeout: 5,
    },
    PostToolUse: {
      name: 'OCC Timeline update reminder',
      type: 'command',
      command: hookCommand('PostToolUse'),
      timeout: 5,
    },
  }
}

function installHooks() {
  const file = join(DATA_DIR, 'hooks.json')
  let doc = { enabled: true, hooks: {} }
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed
    } catch {
      throw new Error(`existing hooks.json is not valid JSON: ${file}`)
    }
  }
  if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) doc.hooks = {}
  doc.enabled = true

  const marker = 'mcode-timeline-hook.mjs'
  for (const [event, handler] of Object.entries(hookHandlers())) {
    const groups = Array.isArray(doc.hooks[event]) ? doc.hooks[event] : []
    let replaced = false
    for (const group of groups) {
      if (!group || !Array.isArray(group.hooks)) continue
      for (let index = 0; index < group.hooks.length; index += 1) {
        const current = group.hooks[index]
        if (current && typeof current.command === 'string' && current.command.includes(marker)) {
          if (current.name === handler.name || current.name === undefined) {
            group.hooks[index] = { ...current, ...handler }
            replaced = true
          }
        }
      }
    }
    if (!replaced) {
      const existingOther = groups.find(
        group =>
          group &&
          !group.matcher &&
          Array.isArray(group.hooks) &&
          group.hooks.some(item => !(typeof item?.command === 'string' && item.command.includes(marker))),
      )
      if (existingOther) {
        existingOther.hooks.push(handler)
      } else {
        groups.push({ hooks: [handler] })
      }
    }
    doc.hooks[event] = groups
  }

  log(`hooks: ${file}`)
  if (DRY_RUN) return
  writeAtomic(file, `${JSON.stringify(doc, null, 2)}\n`, 0o600)
}

// ============================================
// 3. Skill
// ============================================

function installSkill() {
  const source = join(__dirname, 'mcode-timeline-skill.md')
  const targetDir = join(DATA_DIR, 'skills', 'occ-timeline')
  const target = join(targetDir, 'SKILL.md')
  log(`skill: ${target}`)
  if (DRY_RUN) return
  mkdirSync(targetDir, { recursive: true })
  writeAtomic(target, readFileSync(source, 'utf8'), 0o644)
}

// ============================================
// 4. MCP server 注册（合并写 mcp.json，保留已有条目）
// ============================================

function registerMcpServer() {
  const file = join(DATA_DIR, 'mcp.json')
  const mcpScript = join(__dirname, 'mcode-timeline-mcp.mjs')
  let doc = {}
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed
    } catch {
      throw new Error(`existing mcp.json is not valid JSON: ${file}`)
    }
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers)) {
    doc.mcpServers = {}
  }
  const entry = {
    type: 'stdio',
    enabled: true,
    configured: true,
    builtin: false,
    description: 'OCC Timeline task tree tools (timeline_tree / timeline_plan / timeline_report)',
    command: 'node',
    args: [mcpScript, '--data-dir', DATA_DIR],
  }
  const existing = doc.mcpServers[MCP_SERVER_NAME]
  if (existing && JSON.stringify(existing) === JSON.stringify(entry)) {
    log(`mcp: ${MCP_SERVER_NAME} already up to date in ${file}`)
    return
  }
  doc.mcpServers[MCP_SERVER_NAME] = {
    ...(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}),
    ...entry,
  }
  log(`mcp: ${MCP_SERVER_NAME} -> ${file}`)
  if (DRY_RUN) return
  writeAtomic(file, `${JSON.stringify(doc, null, 2)}\n`, 0o600)
}

// ============================================
// 5. 重启 bridge（可选）
// ============================================

function isBridgeProcess(pid) {
  try {
    const parts = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    if (parts.length < 2) return false
    const executable = parts[0]
    if (!/(^|\/)node(\.exe)?$/.test(executable)) return false
    return parts.slice(1).some(arg => arg.endsWith('/mcode-bridge.mjs') || arg === 'mcode-bridge.mjs')
  } catch {
    return false
  }
}

function restartBridge() {
  if (!existsSync('/proc')) {
    log('restart bridge: /proc unavailable; skip')
    return
  }
  let killed = 0
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    if (Number(entry) === process.pid || Number(entry) === process.ppid) continue
    if (!isBridgeProcess(entry)) continue
    try {
      process.kill(Number(entry), 'SIGTERM')
      killed += 1
    } catch {
      // 进程已退出或无权限
    }
  }
  log(`restart bridge: sent SIGTERM to ${killed} process(es); API Monitor agent will restart it`)
}

try {
  installBridge()
  installHooks()
  installSkill()
  registerMcpServer()
  if (RESTART_BRIDGE) restartBridge()
  log('done')
} catch (error) {
  console.error('[install-mcode-timeline] failed:', error instanceof Error ? error.message : String(error))
  process.exit(1)
}
