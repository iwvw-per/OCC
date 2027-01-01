#!/usr/bin/env node
// ============================================
// mcode-timeline-mcp — 给 mcode 模型暴露 timeline_* 工具的 MCP stdio server
// ============================================
//
// mcode 没有通用 JS 插件运行时，模型只能通过 MCP 调用外部工具。本进程实现
// `timeline_tree` / `timeline_plan` / `timeline_report`，读写与 bridge 相同的
// `${DATA_DIR}/timeline/` 文件存储，业务逻辑复用 `plugins/timeline/*.ts`。
//
// 会话归属：
//   1. 工具参数里显式传入的 session_id / sessionID（hook 会把当前会话 id 注入上下文）；
//   2. 否则读 `${DATA_DIR}/timeline/active-session.json`（UserPromptSubmit hook 写入）；
//   3. 都没有时直接报错，绝不猜测或写到其他会话。
//
// 用法（由 mcode mcp.json stdio 配置启动）：
//   node scripts/mcode-timeline-mcp.mjs --data-dir /var/lib/mcode

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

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

function log(...args) {
  process.stderr.write(`[mcode-timeline-mcp] ${args.join(' ')}\n`)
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
      const storage = fileStorage.fileStorageForDataDir(DATA_DIR)
      const repository = {
        storage,
        notify: async () => {},
        config: () => core.readConfig(storage),
      }
      return { core, storage, repository, root: fileStorage.timelineRoot(DATA_DIR) }
    })()
  }
  return modulesPromise
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

async function resolveSessionID(args, meta, root) {
  const explicit =
    (typeof args.session_id === 'string' && args.session_id) ||
    (typeof args.sessionID === 'string' && args.sessionID) ||
    (typeof meta?.session_id === 'string' && meta.session_id) ||
    (typeof meta?.sessionId === 'string' && meta.sessionId) ||
    (typeof process.env.MINIMAX_SESSION_ID === 'string' && process.env.MINIMAX_SESSION_ID) ||
    (typeof process.env.MCODE_SESSION_ID === 'string' && process.env.MCODE_SESSION_ID) ||
    ''
  if (explicit) {
    if (!SESSION_ID_PATTERN.test(explicit)) throw new Error('invalid session_id')
    return explicit
  }
  // 不再回退 active-session.json：多会话并发时该指针会被其它会话的 UserPromptSubmit 覆盖，
  // 曾导致任务树写进别的会话、面板数据错乱。session_id 现在由 schema 要求显式传入。
  void root
  throw new Error(
    'session_id is required: pass the current mcode session_id injected in the timeline context ' +
      '(the [timeline] current mcode session_id line) to every timeline_* call',
  )
}

function toolDefinitions() {
  return [
    {
      name: 'timeline_tree',
      description:
        'Create, select or list task trees for the current session. A tree is the plan the user watches: ' +
        'break work into checkable tasks with timeline_plan after starting one. ' +
        'session_id is REQUIRED: always pass the mcode session id from the [timeline] current mcode session_id line.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'select', 'list'] },
          tree: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          session_id: { type: 'string' },
        },
        required: ['action', 'session_id'],
        additionalProperties: false,
      },
    },
    {
      name: 'timeline_plan',
      description:
        'Patch tasks in one tree. Send parents and children in the same batch when adding a branch. ' +
        'Groups derive their status and progress from their leaves. The batch is atomic: if one entry is ' +
        'invalid, nothing changes. Any status, done, parent, timeShare or remaining change needs a note. ' +
        'session_id is REQUIRED: always pass the mcode session id from the [timeline] current mcode session_id line.',
      inputSchema: {
        type: 'object',
        properties: {
          tree: { type: 'string' },
          session_id: { type: 'string' },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                parent: { type: ['string', 'null'] },
                title: { type: 'string' },
                description: { type: 'string' },
                status: {
                  type: 'string',
                  enum: ['pending', 'active', 'paused', 'blocked', 'done', 'retired'],
                },
                done: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                timeShare: { type: 'number' },
                remaining: { type: ['number', 'null'] },
                mode: { type: 'string', enum: ['serial', 'parallel'] },
                note: { type: 'string' },
                details: { type: 'string' },
                priority: { type: ['string', 'null'], enum: ['P0', 'P1', 'P2', 'P3', null] },
                subtree: { type: 'boolean' },
              },
              required: ['id'],
            },
          },
        },
        required: ['tasks', 'session_id'],
        additionalProperties: false,
      },
    },
    {
      name: 'timeline_report',
      description:
        'Save a short interval report so the timeline panel has a readable history. ' +
        'One or two sentences per report: what got done, what is next, and any blocker. ' +
        'Group related work into one report instead of writing one per step. ' +
        'session_id is REQUIRED: always pass the mcode session id from the [timeline] current mcode session_id line.',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          start: { type: 'number' },
          end: { type: 'number' },
          level: { type: 'number' },
          session_id: { type: 'string' },
        },
        required: ['summary', 'session_id'],
        additionalProperties: false,
      },
    },
  ]
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

async function callTool(name, args, meta) {
  const { core, repository, root } = await loadModules()
  const sessionID = await resolveSessionID(args, meta, root)

  if (name === 'timeline_tree') {
    const action = args.action
    if (action === 'start') {
      if (typeof args.title !== 'string' || !args.title.trim()) throw new Error('title is required for action=start')
      const result = await core.startTree(repository, {
        sessionID,
        title: args.title,
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
      })
      return textResult(result.output)
    }
    if (action === 'select') {
      if (typeof args.tree !== 'string' || !args.tree) throw new Error('tree is required for action=select')
      const result = await core.selectTree(repository, { sessionID, tree: args.tree })
      return textResult(result.output)
    }
    if (action === 'list') {
      const result = await core.listTrees(repository, { sessionID })
      return textResult(result.output)
    }
    throw new Error('action must be start, select or list')
  }

  if (name === 'timeline_plan') {
    if (!Array.isArray(args.tasks)) throw new Error('tasks must be an array')
    const result = await core.patchTree(repository, {
      sessionID,
      ...(typeof args.tree === 'string' ? { tree: args.tree } : {}),
      tasks: args.tasks,
    })
    return textResult(result.output)
  }

  if (name === 'timeline_report') {
    if (typeof args.summary !== 'string' || !args.summary.trim()) throw new Error('summary is required')
    const end = typeof args.end === 'number' ? args.end : Date.now()
    const start = typeof args.start === 'number' ? args.start : end - 15 * 60_000
    const result = await core.saveReport(repository, {
      sessionID,
      level: typeof args.level === 'number' ? args.level : 0,
      start,
      end,
      summary: args.summary,
    })
    return textResult(result.output)
  }

  throw new Error(`unknown tool: ${name}`)
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

async function handleMessage(message) {
  if (!message || typeof message !== 'object') return
  const { id, method, params } = message
  // notifications（无 id）不需要响应
  const isNotification = id === undefined || id === null
  try {
    if (method === 'initialize') {
      const protocolVersion =
        params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05'
      if (!isNotification) {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'occ-timeline', version: '1.0.0' },
          },
        })
      }
      return
    }
    if (method === 'notifications/initialized' || method === 'initialized') return
    if (method === 'ping') {
      if (!isNotification) send({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'tools/list') {
      if (!isNotification) send({ jsonrpc: '2.0', id, result: { tools: toolDefinitions() } })
      return
    }
    if (method === 'tools/call') {
      const name = params && typeof params.name === 'string' ? params.name : ''
      const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      const meta = params && typeof params._meta === 'object' ? params._meta : undefined
      try {
        const result = await callTool(name, args, meta)
        if (!isNotification) send({ jsonrpc: '2.0', id, result })
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error)
        log(`${name} failed: ${messageText}`)
        if (!isNotification) send({ jsonrpc: '2.0', id, result: textResult(`timeline error: ${messageText}`, true) })
      }
      return
    }
    if (!isNotification) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
    }
  } catch (error) {
    log('message handling failed:', error instanceof Error ? error.message : String(error))
    if (!isNotification) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      })
    }
  }
}

let buffer = ''
let queue = Promise.resolve()
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    // 串行处理并等待完成：stdin 关闭时若异步工具调用还没跑完，
    // 直接 exit 会把写入截断（客户端看到的是一次空响应）。
    queue = queue.then(() => {
      try {
        return handleMessage(JSON.parse(line))
      } catch (error) {
        log('invalid JSON from client:', error instanceof Error ? error.message : String(error))
        return undefined
      }
    })
  }
})
process.stdin.on('end', () => {
  void queue.finally(() => process.exit(0))
})
log(`started (dataDir=${DATA_DIR})`)
