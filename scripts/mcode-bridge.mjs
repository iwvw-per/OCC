#!/usr/bin/env node
// ============================================
// mcode-bridge — 把 MiniMax Code app-server 的 stdio JSON-RPC 暴露成本机 HTTP/SSE
// ============================================
//
// MiniMax Code 的 `mcode app-server --stdio` 用 JSON-RPC 2.0 通信，桌面端数据面
// 通过 `desktopService/transport` 帧转发 HTTP 路由。它的 stdio 无法被浏览器或
// API Monitor 主机 Agent 的 TCP 隧道直接访问，因此这里起一个只监听本机的 HTTP
// 转发桥：
//
//   客户端 / AM Agent 网关 ──HTTP/SSE──> 本进程 ──JSON-RPC──> mcode app-server
//
// - `/minimax-desktop/api/v1/...` 原样映射到 app-server 的 DesktopService 路由；
// - `/api/info` 提供 OCC 健康检查需要的 `{ version }`；
// - 流式响应（SSE / 消息流）逐块写出，支持 `stream-credit` 流控与客户端断连 abort。
//
// 用法：
//   MCODE_BIN=/path/to/mcode node scripts/mcode-bridge.mjs --port 4097 \
//     --data-dir /path/to/data --workspace /path/to/repo

import http from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  patchMcodeRuntimeConfigYaml,
  readMcodeRuntimeConfigYaml,
  resolveEffectiveSubagentLimit,
  resolveMcodeConfigPath,
} from './lib/mcode-runtime-config.mjs'
import {
  PROJECTION_VERSION,
  buildTurnProjection,
  findMcodeTurn,
  getPartDetail,
  getTurnBlockDetail,
} from './lib/mcode-projection.mjs'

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
const HOST = cli.host || process.env.MCODE_BRIDGE_HOST || '127.0.0.1'
const PORT = Number(cli.port || process.env.MCODE_BRIDGE_PORT || 4097)
const BIN = cli.bin || process.env.MCODE_BIN || 'mcode'
const DATA_DIR = cli['data-dir'] || process.env.MINIMAX_DATA_DIR || ''
const WORKSPACE = cli.workspace || process.env.MCODE_WORKSPACE || process.cwd()
const PROFILE = cli.profile || process.env.MINIMAX_PROFILE || ''
const BRIDGE_TOKEN = cli.token || process.env.MCODE_BRIDGE_TOKEN || ''

const MAX_BODY_BYTES = 8 * 1024 * 1024
const STREAM_WINDOW = 16

/** @type {Map<string, {res: http.ServerResponse, headersSent: boolean, closed: boolean}>} */
const pending = new Map()
let rpc = null
let rpcReady = null
let appVersion = ''
let nextRpcId = 1
let restartTimer = null
let shuttingDown = false

function log(...args) {
  process.stderr.write(`[mcode-bridge] ${args.join(' ')}\n`)
}

function sendRpc(message) {
  if (!rpc || !rpc.stdin?.writable) throw new Error('mcode app-server is not running')
  rpc.stdin.write(`${JSON.stringify(message)}\n`)
}

function sendDesktopFrame(frame) {
  sendRpc({
    jsonrpc: '2.0',
    method: 'desktopService/transport',
    params: { frame },
  })
}

function decodeChunkPayload(payload) {
  if (typeof payload === 'string') return Buffer.from(payload)
  if (payload && typeof payload === 'object' && typeof payload.data === 'string') {
    if (payload.encoding === 'base64') return Buffer.from(payload.data, 'base64')
    return Buffer.from(payload.data)
  }
  return Buffer.alloc(0)
}

function startAppServer() {
  rpcReady = new Promise((resolve, reject) => {
    // npm 在 Windows 上生成的是 mcode.cmd shim；Node 不能可靠地直接
    // spawn .cmd，因此允许 MCODE_BIN 指向真实 JS 入口（cli.js），用当前
    // node 解释器执行。Linux 上指向可执行 symlink/二进制仍走原路径。
    const binIsScript = /\.(?:[cm]?js)$/i.test(BIN)
    const command = binIsScript ? process.execPath : BIN
    const args = [...(binIsScript ? [BIN] : []), 'app-server', '--stdio', '--workspace', WORKSPACE]
    if (DATA_DIR) args.push('--data-dir', DATA_DIR)
    const child = spawn(command, args, {
      cwd: WORKSPACE,
      env: {
        ...process.env,
        MCODE_OFFLINE: process.env.MCODE_OFFLINE || '1',
        MCODE_DISABLE_TELEMETRY: process.env.MCODE_DISABLE_TELEMETRY || '1',
        ...(PROFILE ? { MINIMAX_PROFILE: PROFILE } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    rpc = child
    let buffer = ''
    let initialized = false
    let initError = null

    const handleLine = line => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        log('non-json stdout:', trimmed.slice(0, 200))
        return
      }
      if (msg.id === 1 && !msg.method) {
        if (msg.error) {
          initError = new Error(msg.error.message || 'mcode initialize failed')
          reject(initError)
          return
        }
        initialized = true
        appVersion = msg.result?.serverInfo?.version || msg.result?.hostIdentity?.version || '0.0.0'
        try {
          sendRpc({ jsonrpc: '2.0', method: 'initialized', params: {} })
        } catch (err) {
          initError = err
          reject(err)
          return
        }
        resolve(msg.result)
        return
      }
      if (msg.method === 'desktopService/transport' && msg.params?.frame) {
        handleFrame(msg.params.frame)
        return
      }
      if (msg.method === 'account/updated' || msg.method === 'account/login/completed') {
        log(`account notification: ${msg.method}`)
      }
    }

    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        handleLine(line)
      }
    })
    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8')
      if (!text.includes('readiness') && !text.includes('auth-lease')) {
        process.stderr.write(`[mcode] ${text}`)
      }
    })
    child.on('error', err => {
      initError = err
      reject(err)
      failAllPending(`mcode spawn failed: ${err.message}`)
      scheduleRestart()
    })
    child.on('exit', (code, signal) => {
      log(`app-server exited code=${code} signal=${signal}`)
      if (rpc === child) rpc = null
      failAllPending(`mcode app-server exited (code=${code ?? 'null'})`)
      if (!initialized && !initError) reject(new Error('mcode app-server exited before initialize'))
      if (!shuttingDown) scheduleRestart()
    })

    // 发送 initialize 握手：协议版本与桌面端一致（app-server protocol 1, transport 2）
    const init = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientInfo: { name: 'occ-mcode-bridge', version: '1.0.0' },
        capabilities: {
          desktopService: {
            transportProtocolVersion: 2,
            binaryPayloadEncodings: ['base64'],
          },
        },
      },
    }
    child.stdin.write(`${JSON.stringify(init)}\n`)
  })
  return rpcReady
}

function scheduleRestart() {
  if (shuttingDown || restartTimer) return
  restartTimer = setTimeout(() => {
    restartTimer = null
    log('restarting app-server...')
    startAppServer().catch(err => {
      log('restart failed:', err.message)
      scheduleRestart()
    })
  }, 1000)
}

function failAllPending(message) {
  for (const [id, entry] of pending) {
    pending.delete(id)
    clearSseKeepalive(entry)
    if (!entry.headersSent) {
      writeJson(entry.res, 502, { error: 'mcode_unavailable', message })
    } else {
      entry.res.end()
    }
  }
}

// SSE 长连接在工具等待期间可能几十秒没有任何帧；反向代理按读超时会把它
// 当成僵尸连接切断，前端就会停在旧快照。定期发注释帧保活（EventSource /
// 前端解析都会忽略 `:` 开头的行）。
const SSE_KEEPALIVE_MS = 15000

function isEventStreamHeaders(headers) {
  for (const [name, value] of Object.entries(headers || {})) {
    if (name.toLowerCase() === 'content-type' && String(value).toLowerCase().includes('text/event-stream')) {
      return true
    }
  }
  return false
}

function ensureSseKeepalive(entry, headers) {
  if (entry.sseKeepaliveTimer || !isEventStreamHeaders(headers)) return
  entry.sseKeepaliveTimer = setInterval(() => {
    if (entry.closed || entry.res.writableEnded) {
      clearSseKeepalive(entry)
      return
    }
    try {
      entry.res.write(': keepalive\n\n')
    } catch {
      clearSseKeepalive(entry)
    }
  }, SSE_KEEPALIVE_MS)
  entry.sseKeepaliveTimer.unref?.()
}

function clearSseKeepalive(entry) {
  if (entry.sseKeepaliveTimer) {
    clearInterval(entry.sseKeepaliveTimer)
    entry.sseKeepaliveTimer = null
  }
}

function handleFrame(frame) {
  const entry = pending.get(frame.id)
  if (!entry || entry.closed) {
    // 客户端已断开：对仍在推送的流回 abort 帧，让上游释放资源
    if (frame.type === 'response-start' || frame.type === 'stream-chunk') {
      try {
        sendDesktopFrame({ type: 'abort', id: frame.id, reason: 'client_closed' })
      } catch {
        // ignore
      }
    }
    return
  }
  if (frame.type === 'response-start') {
    if (!entry.headersSent) {
      const headers = { ...(frame.headers || {}) }
      delete headers['content-length']
      delete headers['transfer-encoding']
      delete headers.connection
      const status = frame.status || 200
      try {
        entry.res.writeHead(status, { ...corsHeaders(), ...headers })
        entry.res.flushHeaders?.()
        entry.headersSent = true
        ensureSseKeepalive(entry, headers)
      } catch (err) {
        entry.closed = true
        pending.delete(frame.id)
        clearSseKeepalive(entry)
      }
    }
  } else if (frame.type === 'stream-chunk') {
    if (!entry.headersSent) {
      entry.res.writeHead(200, { ...corsHeaders(), 'content-type': 'application/octet-stream' })
      entry.res.flushHeaders?.()
      entry.headersSent = true
    }
    const data = decodeChunkPayload(frame.payload)
    if (data.length > 0) entry.res.write(data)
    // 流控：每消费一帧补一个 credit，避免超过默认窗口 16 后上游停发
    try {
      sendDesktopFrame({ type: 'stream-credit', id: frame.id, credits: 1 })
    } catch {
      // ignore
    }
  } else if (frame.type === 'stream-done') {
    entry.closed = true
    pending.delete(frame.id)
    clearSseKeepalive(entry)
    if (!entry.headersSent) {
      entry.res.writeHead(200, corsHeaders())
    }
    entry.res.end()
  } else if (frame.type === 'stream-error') {
    entry.closed = true
    pending.delete(frame.id)
    clearSseKeepalive(entry)
    if (!entry.headersSent) {
      writeJson(entry.res, 502, {
        error: frame.code || 'mcode_stream_error',
        message: frame.message || 'mcode stream failed',
      })
    } else {
      entry.res.end()
    }
  }
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, accept, x-requested-with, x-lightweight',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'cache-control': 'no-cache',
  }
}

function writeJson(res, status, body) {
  if (res.writableEnded) return
  res.writeHead(status, { ...corsHeaders(), 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// ============================================
// mcode permission.json 全局规则读写
// ============================================
//
// mcode app-server 只暴露了 /permission/mode 与待处理审批路由，没有开放全局规则
// 的读写；但 mcode 运行时每次检查权限都会重新读取 dataDir/permission.json，
// 因此在这里补齐与 mcode 本地运行时一致的 GET /permission/rules 与
// POST /permission/update，供 OCC 的权限管理器按 harness 统一管理规则。

const PERMISSION_BEHAVIORS = ['allow', 'deny', 'ask']
const PATH_ACTIONS = ['read', 'write', 'delete', 'execute', 'network']

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function permissionStorePath() {
  return DATA_DIR ? path.join(DATA_DIR, 'permission.json') : ''
}

function inferMatcher(pattern) {
  if (!pattern) return { kind: 'tool' }
  const isPath = /^(\/|~\/|\.\/|\.\.\/|[A-Za-z]:[\\/]|\\\\)/.test(pattern)
  return isPath ? { kind: 'path', pattern, actions: [...PATH_ACTIONS] } : { kind: 'command', pattern }
}

function normalizeRuleObject(rule) {
  const r = isRecord(rule) ? rule : {}
  const tool = typeof r.tool_name === 'string' ? r.tool_name : typeof r.toolName === 'string' ? r.toolName : ''
  if (!tool) throw new Error('Permission rule requires tool_name')
  const matcher = r.matcher
  if (isRecord(matcher)) {
    if (matcher.kind === 'tool') return { ...r, tool_name: tool, matcher: { ...matcher, kind: 'tool' } }
    if (matcher.kind === 'command') {
      return {
        ...r,
        tool_name: tool,
        matcher: { ...matcher, kind: 'command', pattern: String(matcher.pattern ?? '') },
      }
    }
    if (matcher.kind === 'path') {
      const actions =
        Array.isArray(matcher.actions) && matcher.actions.length > 0
          ? matcher.actions.filter(action => typeof action === 'string')
          : [...PATH_ACTIONS]
      return {
        ...r,
        tool_name: tool,
        matcher: {
          ...matcher,
          kind: 'path',
          pattern: String(matcher.pattern ?? ''),
          actions,
        },
      }
    }
  }
  const content =
    typeof r.rule_content === 'string' ? r.rule_content : typeof r.ruleContent === 'string' ? r.ruleContent : ''
  return { ...r, tool_name: tool, matcher: inferMatcher(content) }
}

function legacyRuleToV2(entry) {
  if (typeof entry !== 'string') return normalizeRuleObject(entry)
  const open = entry.indexOf('(')
  const close = entry.lastIndexOf(')')
  if (open <= 0 || close <= open) {
    return { tool_name: entry, matcher: { kind: 'tool' } }
  }
  const tool = entry.slice(0, open)
  const pattern = entry.slice(open + 1, close)
  return { tool_name: tool, matcher: inferMatcher(pattern) }
}

async function readPermissionStore() {
  const file = permissionStorePath()
  if (!file) throw new Error('permission store unavailable (missing --data-dir)')
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return { version: 2, allow: [], deny: [], ask: [] }
    throw err
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('permission.json is not valid JSON')
  }
  if (!isRecord(parsed)) throw new Error('permission.json must be an object')
  // 保留 mcode 自己写入的其他顶层字段，只规范化 allow/deny/ask 三类规则。
  const store = { ...parsed, version: 2, allow: [], deny: [], ask: [] }
  for (const behavior of PERMISSION_BEHAVIORS) {
    const rows = Array.isArray(parsed[behavior]) ? parsed[behavior] : []
    store[behavior] = rows.map(legacyRuleToV2)
  }
  return store
}

async function writePermissionStore(store) {
  const file = permissionStorePath()
  if (!file) throw new Error('permission store unavailable (missing --data-dir)')
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(tmp, file)
}

function permissionRuleKey(behavior, rule) {
  return JSON.stringify({ behavior, tool: rule.tool_name, matcher: rule.matcher })
}

function permissionRuleToResponse(behavior, rule) {
  const matcher = rule.matcher
  const pattern = matcher && matcher.kind !== 'tool' ? matcher.pattern : undefined
  return {
    source: 'global',
    destination: 'global',
    behavior,
    ruleBehavior: behavior,
    toolName: rule.tool_name,
    tool_name: rule.tool_name,
    ...(pattern ? { ruleContent: pattern } : {}),
    matcher,
  }
}

// ============================================
// OCC 扩展：mcode 运行时配置读写（config.yaml 兜底）
// ============================================
//
// app-server 0.9.4 未暴露 subagent.maxConcurrentPerSession /
// contextManagement.compactionTriggerAt 路由；这两个值由 mcode 进程内动态读取，
// 且 getConfig() 会按文件签名热加载，所以 bridge 直接原子修改 config.yaml 即可生效。

const RUNTIME_CONFIG_ROUTE = '/minimax-desktop/api/v1/occ/runtime-config'

function runtimeConfigPath() {
  return resolveMcodeConfigPath({ dataDir: DATA_DIR, profile: PROFILE })
}

async function readRuntimeConfigText(file) {
  try {
    return { exists: true, text: await readFile(file, 'utf8') }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, text: '' }
    throw err
  }
}

function buildRuntimeConfigResponse(file, exists, text) {
  const values = readMcodeRuntimeConfigYaml(text)
  return {
    configPath: file,
    exists,
    subagentMaxConcurrentPerSession: values.subagentMaxConcurrentPerSession,
    effectiveSubagentMaxConcurrentPerSession: resolveEffectiveSubagentLimit(values),
    compactionTriggerAt: values.compactionTriggerAt,
  }
}

async function handleRuntimeConfigRoute(req, res, pathname) {
  if (pathname !== RUNTIME_CONFIG_ROUTE) return false
  const method = req.method || 'GET'
  const file = runtimeConfigPath()
  try {
    if (method === 'GET') {
      const { exists, text } = await readRuntimeConfigText(file)
      writeJson(res, 200, buildRuntimeConfigResponse(file, exists, text))
      return true
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody(req)
      const patch = {}
      if (Object.prototype.hasOwnProperty.call(body, 'subagentMaxConcurrentPerSession')) {
        patch.subagentMaxConcurrentPerSession = body.subagentMaxConcurrentPerSession
      }
      if (Object.prototype.hasOwnProperty.call(body, 'compactionTriggerAt')) {
        patch.compactionTriggerAt = body.compactionTriggerAt
      }
      if (Object.keys(patch).length === 0) {
        writeJson(res, 400, { error: 'no supported config fields in request body' })
        return true
      }
      const { text } = await readRuntimeConfigText(file)
      const next = patchMcodeRuntimeConfigYaml(text, patch)
      if (next.changed) {
        await mkdir(path.dirname(file), { recursive: true })
        const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
        await writeFile(tmp, next.text, { encoding: 'utf8', mode: 0o600 })
        await rename(tmp, file)
      }
      writeJson(res, 200, buildRuntimeConfigResponse(file, true, next.text))
      return true
    }
    writeJson(res, 405, { error: 'method_not_allowed' })
    return true
  } catch (err) {
    writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
    return true
  }
}

async function handlePermissionStoreRoute(req, res, pathname) {
  if (pathname === '/minimax-desktop/api/v1/permission/rules' && req.method === 'GET') {
    try {
      const store = await readPermissionStore()
      const rules = PERMISSION_BEHAVIORS.flatMap(behavior =>
        store[behavior].map(rule => permissionRuleToResponse(behavior, rule)),
      )
      writeJson(res, 200, { rules })
    } catch (err) {
      writeJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }

  if (pathname === '/minimax-desktop/api/v1/permission/update' && req.method === 'POST') {
    try {
      const raw = await readBody(req)
      const body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {}
      const type = body?.type
      if (type !== 'addRules' && type !== 'removeRules' && type !== 'replaceRules') {
        throw new Error('Invalid permission update type')
      }
      if (body?.source !== 'global' || body?.destination !== 'global') {
        throw new Error('Only global permission rules can be updated')
      }
      const behavior = body?.behavior
      if (!PERMISSION_BEHAVIORS.includes(behavior)) throw new Error('Invalid permission behavior')
      const rows = Array.isArray(body?.rules) ? body.rules : []
      if (rows.length === 0) throw new Error('Permission update requires at least one rule')
      const normalized = rows.map(normalizeRuleObject)
      const store = await readPermissionStore()
      const keyOf = rule => permissionRuleKey(behavior, rule)
      if (type === 'replaceRules') {
        store[behavior] = normalized
      } else if (type === 'addRules') {
        const keys = new Set(store[behavior].map(keyOf))
        for (const rule of normalized) {
          const key = keyOf(rule)
          if (keys.has(key)) continue
          keys.add(key)
          store[behavior].push(rule)
        }
      } else {
        const removeKeys = new Set(normalized.map(keyOf))
        store[behavior] = store[behavior].filter(rule => !removeKeys.has(keyOf(rule)))
      }
      await writePermissionStore(store)
      writeJson(res, 200, { success: true })
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }

  return false
}

function waitReady() {
  if (!rpcReady) rpcReady = startAppServer()
  return rpcReady
}

// ============================================
// timeline 路由（共享核心 + mcode dataDir 文件存储）
// ============================================
//
// mcode app-server 没有自定义 RPC / 插件存储，因此由 bridge 直接承载
// timeline 的读写：核心逻辑复用 `plugins/timeline/*.ts`（与 OpenCode 插件
// 同一份校验 / 进度 / 提示词），数据落在 `${DATA_DIR}/timeline/`。
//
// 部署时 bridge 与 `plugins/timeline/` 同级复制到 `/opt/mcode-bridge/`；
// 仓库内直接从 `scripts/` 上一级解析。

const TIMELINE_PREFIX = '/minimax-desktop/api/v1/timeline'

function resolveTimelineCoreDir() {
  const local = new URL('./plugins/timeline/', import.meta.url)
  if (existsSync(new URL('core.ts', local))) return local
  const parent = new URL('../plugins/timeline/', import.meta.url)
  if (existsSync(new URL('core.ts', parent))) return parent
  return null
}

let timelineModulesPromise = null

function loadTimelineModules() {
  if (!timelineModulesPromise) {
    timelineModulesPromise = (async () => {
      if (!DATA_DIR) throw new Error('timeline store unavailable (missing --data-dir)')
      const dir = resolveTimelineCoreDir()
      if (!dir) throw new Error('timeline core not found next to bridge')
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
      return { core, storage, repository }
    })().catch(err => {
      // 首次加载失败（安装中途、临时缺文件等）时允许后续请求重试
      timelineModulesPromise = null
      throw err
    })
  }
  return timelineModulesPromise
}

async function readJsonBody(req) {
  const raw = await readBody(req)
  if (raw.length === 0) return {}
  const parsed = JSON.parse(raw.toString('utf8'))
  if (!isRecord(parsed)) throw new Error('request body must be a JSON object')
  return parsed
}

function timelineSessionID(body) {
  const value = body?.sessionID ?? body?.session_id
  return typeof value === 'string' ? value : ''
}

function isTimelineValidationError(error) {
  return error instanceof Error && error.name === 'TreeError'
}

async function handleTimelineRoute(req, res, url) {
  const pathname = url.pathname
  if (pathname !== TIMELINE_PREFIX && !pathname.startsWith(`${TIMELINE_PREFIX}/`)) return false
  const action = pathname.slice(TIMELINE_PREFIX.length).replace(/^\/+/, '')
  const method = req.method || 'GET'

  try {
    const { core, storage, repository } = await loadTimelineModules()

    if (action === 'get' && method === 'GET') {
      const sessionID = url.searchParams.get('session_id') || url.searchParams.get('sessionID') || ''
      if (!sessionID) {
        writeJson(res, 400, { error: 'session_id is required' })
        return true
      }
      const view = await core.readView(repository, sessionID)
      const empty = view.trees.length === 0 && view.reports.length === 0 && view.annotations.length === 0
      writeJson(res, 200, empty ? null : view)
      return true
    }

    if (action === 'list' && method === 'GET') {
      const sessionID = url.searchParams.get('session_id') || url.searchParams.get('sessionID') || ''
      if (!sessionID) {
        writeJson(res, 400, { error: 'session_id is required' })
        return true
      }
      writeJson(res, 200, await core.readView(repository, sessionID))
      return true
    }

    if (action === 'config' && method === 'GET') {
      writeJson(res, 200, await core.readConfig(storage))
      return true
    }

    if (action === 'config' && (method === 'PUT' || method === 'POST')) {
      const body = await readJsonBody(req)
      const next = core.normalizeConfig(body)
      const invalid = core.validateConfig(next)
      if (invalid !== null) {
        writeJson(res, 409, { error: invalid })
        return true
      }
      await core.writeConfig(storage, next)
      writeJson(res, 200, next)
      return true
    }

    if (action === 'control' && method === 'POST') {
      const body = await readJsonBody(req)
      const sessionID = timelineSessionID(body)
      const result = await core.requestControl(repository, {
        sessionID,
        ...(typeof body.tree === 'string' ? { tree: body.tree } : {}),
        ...(typeof body.task === 'string' ? { task: body.task } : {}),
        action: body.action === 'resume' ? 'resume' : 'pause',
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'priority' && method === 'POST') {
      const body = await readJsonBody(req)
      const priority =
        body.priority === null || body.priority === undefined
          ? null
          : core.isPriority(body.priority)
            ? body.priority
            : '__invalid__'
      if (priority === '__invalid__') {
        writeJson(res, 409, { error: 'priority must be P0, P1, P2, P3 or null' })
        return true
      }
      const result = await core.setPriority(repository, {
        sessionID: timelineSessionID(body),
        ...(typeof body.tree === 'string' ? { tree: body.tree } : {}),
        task: typeof body.task === 'string' ? body.task : '',
        priority,
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'complete' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await core.completeTask(repository, {
        sessionID: timelineSessionID(body),
        ...(typeof body.tree === 'string' ? { tree: body.tree } : {}),
        task: typeof body.task === 'string' ? body.task : '',
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'annotate' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await core.annotate(repository, {
        sessionID: timelineSessionID(body),
        ...(typeof body.tree === 'string' ? { tree: body.tree } : {}),
        ...(typeof body.task === 'string' ? { task: body.task } : {}),
        ...(typeof body.report === 'string' ? { report: body.report } : {}),
        text: typeof body.text === 'string' ? body.text : '',
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'reply' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await core.replyAnnotation(repository, {
        sessionID: timelineSessionID(body),
        annotation: typeof body.annotation === 'string' ? body.annotation : '',
        text: typeof body.text === 'string' ? body.text : '',
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'report' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await core.saveReport(repository, {
        sessionID: timelineSessionID(body),
        level: Number(body.level) || 0,
        start: Number(body.start),
        end: Number(body.end),
        summary: typeof body.summary === 'string' ? body.summary : '',
        ...(body.source === 'no-activity' ? { source: 'no-activity' } : {}),
        ...(typeof body.toolCount === 'number' ? { toolCount: body.toolCount } : {}),
        ...(typeof body.covered === 'number' ? { covered: body.covered } : {}),
        ...(Array.isArray(body.children) ? { children: body.children.filter(item => typeof item === 'string') } : {}),
      })
      writeJson(res, 200, result)
      return true
    }

    if (action === 'cleanup' && (method === 'POST' || method === 'DELETE')) {
      const body = method === 'DELETE' ? {} : await readJsonBody(req)
      const sessionID =
        (method === 'DELETE' ? url.searchParams.get('session_id') || url.searchParams.get('sessionID') : '') ||
        timelineSessionID(body)
      if (!sessionID) {
        writeJson(res, 400, { error: 'session_id is required' })
        return true
      }
      await core.removeTimeline(storage, sessionID)
      writeJson(res, 200, { success: true })
      return true
    }

    writeJson(res, 404, { error: 'timeline_route_not_found' })
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (isTimelineValidationError(error)) {
      writeJson(res, 409, { error: message })
      return true
    }
    if (error instanceof SyntaxError) {
      writeJson(res, 400, { error: 'invalid JSON body' })
      return true
    }
    log('timeline route failed:', message)
    writeJson(res, 500, { error: message })
    return true
  }
}

async function callDesktopJson(method, requestPath) {
  return await new Promise((resolve, reject) => {
    const id = randomUUID()
    let status = 200
    const chunks = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      pending.delete(id)
      try {
        sendDesktopFrame({ type: 'abort', id, reason: 'timeout' })
      } catch {
        // ignore
      }
      reject(new Error('mcode desktop request timed out'))
    }, 30000)
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, buf: Buffer.concat(chunks) })
    }
    const fakeRes = {
      writableEnded: false,
      writeHead(code) {
        status = code
      },
      flushHeaders() {},
      write(data) {
        chunks.push(Buffer.from(data))
      },
      end() {
        this.writableEnded = true
        finish()
      },
    }
    pending.set(id, { res: fakeRes, headersSent: false, closed: false })
    try {
      sendDesktopFrame({
        type: 'request',
        id,
        method,
        url: requestPath,
        headers: { accept: 'application/json' },
        streamWindow: STREAM_WINDOW,
      })
    } catch (err) {
      settled = true
      clearTimeout(timer)
      pending.delete(id)
      reject(err)
    }
  })
}

/**
 * mcode 轮次摘要投影（给 OCC 的首层读取）。
 *
 * 只从本机 app-server 读消息并聚合出「用户提问 + 最终回复 + 过程计数」，
 * 过程正文与工具输出不经过桥传给浏览器。返回形状与主机 Agent 的 summary
 * 投影一致（data 为 turn DTO 列表），OCC 复用同一套骨架适配器。
 *
 * 分组规则与 OCC 前端 `buildTurnSummariesFromMessages` 对齐：
 * - `role === 'user'` 开启新轮；
 * - assistant 的 `turn_id` 与当前轮不同（goal / 自动化续跑没有可见 user 消息）
 *   时合成一个触发型 user DTO 开启新轮；
 * - compaction 记录独立成 `{type:'compaction'}` 条目并按时间归并。
 */
const MCODE_TRIGGER_META = {
  'thread-goal': { kind: 'goal', placement: 'user', label: '目标模式' },
  goal: { kind: 'goal', placement: 'user', label: '目标模式' },
  'background-task': { kind: 'background-task', placement: 'notice', label: '后台任务' },
  shell: { kind: 'background-task', placement: 'notice', label: '后台任务' },
  subagent: { kind: 'background-task', placement: 'notice', label: '子代理' },
  cron: { kind: 'automation', placement: 'user', label: '自动化任务' },
  automation: { kind: 'automation', placement: 'user', label: '自动化任务' },
  task: { kind: 'automation', placement: 'user', label: '后台任务' },
  team: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  'team-engine': { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  questionnaire: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  communication: { kind: 'agent', placement: 'user', label: 'Agent 代发' },
  'turn-continuation': { kind: 'agent', placement: 'user', label: '续跑' },
  'conversation-mutation': { kind: 'agent', placement: 'user', label: 'Agent 代发' },
}

function mcodeTriggerMeta(source) {
  const raw = typeof source === 'string' ? source.trim() : ''
  if (!raw) return null
  const key = raw.toLowerCase()
  const direct = MCODE_TRIGGER_META[key]
  if (direct) return { ...direct }
  if (key.startsWith('team')) return { kind: 'agent', placement: 'user', label: 'Agent 代发' }
  return null
}

/** compaction 消息（`kind:'compaction'` 或 `compaction-…` id）不是普通助手消息。 */
function isCompactionMessage(raw) {
  if (!isRecord(raw)) return false
  if (raw.kind === 'compaction') return true
  const id = typeof raw.msg_id === 'string' ? raw.msg_id : ''
  return id.startsWith('compaction-')
}

function mcodeShortText(text, max = 120) {
  const first =
    String(text || '')
      .trim()
      .split(/\r?\n/)
      .find(Boolean) || ''
  return first.length > max ? `${first.slice(0, max)}…` : first
}

/** 最终回复的 token 用量与真实时间，供骨架首屏直接还原轮次统计/TPS。 */
function mcodeReplyUsage(raw) {
  const usage = isRecord(raw.usage) ? raw.usage : {}
  let rawJson = {}
  if (isRecord(raw.raw_json)) rawJson = raw.raw_json
  else if (typeof raw.raw_json === 'string' && raw.raw_json.trim()) {
    try {
      const parsed = JSON.parse(raw.raw_json)
      if (isRecord(parsed)) rawJson = parsed
    } catch {
      // ignore malformed raw_json
    }
  }
  const rawUsage = isRecord(rawJson.usage) ? rawJson.usage : {}
  const numOf = (...values) => {
    for (const value of values) {
      const n = Number(value)
      if (Number.isFinite(n)) return n
    }
    return 0
  }
  const tokens = {
    input: numOf(usage.input_tokens, usage.inputTokens, rawUsage.input_tokens, rawUsage.inputTokens),
    output: numOf(usage.output_tokens, usage.outputTokens, rawUsage.output_tokens, rawUsage.outputTokens),
    reasoning: numOf(
      usage.reasoning_tokens,
      usage.reasoningTokens,
      rawUsage.reasoning_tokens,
      rawUsage.reasoningTokens,
    ),
    cache: {
      read: numOf(
        usage.cache_read,
        usage.cache_read_tokens,
        usage.cacheReadTokens,
        rawUsage.cache_read,
        rawUsage.cacheRead,
      ),
      write: numOf(
        usage.cache_write,
        usage.cache_write_tokens,
        usage.cacheWriteTokens,
        rawUsage.cache_write,
        rawUsage.cacheWrite,
      ),
    },
  }
  const cost = numOf(usage.cost_usd, usage.cost, rawUsage.cost_usd, rawUsage.cost)
  const timestamp = Number(raw.timestamp) || 0
  const requestDuration = Number(rawUsage.request_duration_ms ?? rawUsage.requestDurationMs)
  const decodeDuration = Number(rawUsage.decode_duration_ms ?? rawUsage.decodeDurationMs)
  const total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
  if (!timestamp && total <= 0 && cost <= 0) return null
  let time
  if (timestamp > 0) {
    if (Number.isFinite(requestDuration) && requestDuration > 0) {
      const created = Math.max(0, timestamp - requestDuration)
      const completed = timestamp
      if (Number.isFinite(decodeDuration) && decodeDuration >= 0) {
        time = { created, firstToken: Math.max(created, completed - decodeDuration), streamed: completed, completed }
      } else {
        time = { created, streamed: completed, completed }
      }
    } else {
      time = { created: timestamp, completed: timestamp }
    }
  }
  return { tokens, cost, ...(time ? { time } : {}) }
}

function mcodeUserTriggerFields(meta, source, text, continuation) {
  if (!meta) return {}
  let triggerTitle = meta.label
  if (meta.kind === 'goal') {
    if (continuation) triggerTitle = '目标模式续跑'
    else {
      const match = String(text || '').match(/<untrusted_objective>\s*([\s\S]*?)\s*<\/untrusted_objective>/i)
      const objective = match && match[1] ? mcodeShortText(match[1]) : mcodeShortText(text)
      triggerTitle = objective || '目标模式'
    }
  }
  return {
    triggerKind: meta.kind,
    triggerLabel: meta.label,
    triggerPlacement: meta.placement,
    triggerTitle,
    ...(source ? { mcodeSource: source } : {}),
  }
}

/** 按 user 消息与 turn_id 变化统计轮数（与 buildMcodeTurnEntries 分组同口径）。 */
function countMcodeTurns(rawMessages) {
  const msgs = Array.isArray(rawMessages) ? rawMessages : []
  let count = 0
  let currentTurnId = ''
  let hasGroup = false
  let pendingBackgroundContinuation = false
  for (const raw of msgs) {
    if (!isRecord(raw) || isCompactionMessage(raw)) continue
    const role = raw.role
    const turnId = typeof raw.turn_id === 'string' ? raw.turn_id : ''
    const source = typeof raw.source === 'string' ? raw.source : ''
    if (role === 'user') {
      if (source === 'background-task') {
        pendingBackgroundContinuation = true
        continue
      }
      count += 1
      currentTurnId = turnId
      hasGroup = true
      pendingBackgroundContinuation = false
    } else if (role === 'assistant') {
      const isBackgroundContinuation = pendingBackgroundContinuation || source === 'background-task'
      if (!hasGroup || (turnId && currentTurnId && turnId !== currentTurnId && !isBackgroundContinuation)) {
        count += 1
        currentTurnId = turnId
        hasGroup = true
      } else {
        if (isBackgroundContinuation) pendingBackgroundContinuation = false
        if (turnId && (!currentTurnId || isBackgroundContinuation)) currentTurnId = turnId
      }
    }
  }
  return count
}

function buildMcodeTurnEntries(rawMessages, targetTurns) {
  const msgs = Array.isArray(rawMessages) ? rawMessages : []
  const groups = []
  const compactionEntries = []
  let current = null
  let pendingBackgroundContinuation = false
  for (let order = 0; order < msgs.length; order += 1) {
    const raw = msgs[order]
    if (!isRecord(raw)) continue
    if (isCompactionMessage(raw)) {
      const id = typeof raw.msg_id === 'string' ? raw.msg_id : ''
      const created = Number(raw.timestamp) || 0
      if (id) {
        compactionEntries.push({
          order,
          entry: {
            type: 'compaction',
            id,
            time: { created },
            status: 'completed',
            summaryChars: 0,
          },
        })
      }
      continue
    }
    const role = raw.role
    const turnId = typeof raw.turn_id === 'string' ? raw.turn_id : ''
    const source = typeof raw.source === 'string' ? raw.source : ''
    if (role === 'user') {
      // 后台任务完成回执不单独成轮、也不显示在前台；它唤醒的后续 assistant
      // 仍归入当前处理过程。
      if (source === 'background-task') {
        pendingBackgroundContinuation = true
        continue
      }
      current = {
        user: raw,
        synthetic: false,
        assistants: [],
        anchorId: typeof raw.msg_id === 'string' ? raw.msg_id : '',
        turnId,
        source,
        order,
      }
      groups.push(current)
      pendingBackgroundContinuation = false
    } else if (role === 'assistant') {
      const isBackgroundContinuation = pendingBackgroundContinuation || source === 'background-task'
      if (!current || (turnId && current.turnId && turnId !== current.turnId && !isBackgroundContinuation)) {
        current = {
          user: null,
          synthetic: true,
          assistants: [raw],
          anchorId: typeof raw.msg_id === 'string' ? raw.msg_id : '',
          turnId,
          source,
          order,
        }
        groups.push(current)
      } else {
        if (isBackgroundContinuation) pendingBackgroundContinuation = false
        if (turnId && (!current.turnId || isBackgroundContinuation)) current.turnId = turnId
        current.assistants.push(raw)
      }
    }
  }

  const items = []
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]
    const firstAssistant = group.assistants[0]
    const user = group.user
    let userId
    let userSource
    let userText
    let files = []
    let created
    let anchorId
    if (group.synthetic) {
      const firstId = firstAssistant && typeof firstAssistant.msg_id === 'string' ? firstAssistant.msg_id : ''
      userId = firstId ? `${firstId}-continuation` : `continuation-${index}`
      userSource = group.source
      userText = ''
      created = firstAssistant ? Number(firstAssistant.timestamp) || 0 : 0
      anchorId = firstId || group.anchorId
    } else {
      if (!user) continue
      userId = typeof user.msg_id === 'string' ? user.msg_id : ''
      if (!userId) continue
      userSource = typeof user.source === 'string' ? user.source : ''
      userText = typeof user.msg_content === 'string' ? user.msg_content : ''
      created = Number(user.timestamp) || 0
      anchorId = userId
      files = (Array.isArray(user.attachments) ? user.attachments : [])
        .map(att => {
          if (!isRecord(att)) return null
          const meta = isRecord(att.meta) ? att.meta : {}
          const name =
            typeof meta.file_name === 'string'
              ? meta.file_name
              : typeof att.file_name === 'string'
                ? att.file_name
                : undefined
          const mime = typeof meta.mime_type === 'string' ? meta.mime_type : undefined
          if (!name && !mime) return null
          return { ...(mime ? { mime } : {}), ...(name ? { name } : {}), source: { type: 'inline' } }
        })
        .filter(Boolean)
    }

    let reasoningCount = 0
    let stepCount = 0
    let completed = 0
    const assistants = group.assistants
    for (const a of assistants) {
      if (typeof a.thinking_content === 'string' && a.thinking_content.trim()) reasoningCount += 1
      stepCount += Array.isArray(a.tool_calls) ? a.tool_calls.length : 0
      const ts = Number(a.timestamp) || 0
      if (ts > completed) completed = ts
    }
    const finishOf = a =>
      String(a.finish_reason || '')
        .trim()
        .toLowerCase()
    const visibleTextOf = a => (typeof a.msg_content === 'string' ? a.msg_content : '')
    const hasVisibleText = a => visibleTextOf(a).trim().length > 0
    // 与 adaptMcodeMessage 的 parts 顺序一致：正文后面还会追加 tool part，
    // 所以带工具调用的消息不算「以正文收尾」。
    const endsWithVisibleText = a => hasVisibleText(a) && (!Array.isArray(a.tool_calls) || a.tool_calls.length === 0)
    const finishes = assistants.filter(a => {
      const f = finishOf(a)
      return f === 'stop' || f === 'length'
    })
    const interrupted = assistants.some(a => {
      const f = finishOf(a)
      return f === 'aborted' || f === 'abort' || f === 'interrupted' || f === 'cancelled' || f === 'canceled'
    })
    let candidates
    if (finishes.length > 0) {
      candidates = finishes
    } else if (interrupted) {
      let lastTextIndex = -1
      for (let ai = assistants.length - 1; ai >= 0; ai -= 1) {
        if (endsWithVisibleText(assistants[ai])) {
          lastTextIndex = ai
          break
        }
      }
      candidates = lastTextIndex >= 0 ? [assistants[lastTextIndex]] : []
    } else {
      const noFinish = assistants.filter(a => !finishOf(a) && endsWithVisibleText(a))
      candidates =
        noFinish.length > 0
          ? noFinish
          : assistants.filter(a => {
              const f = finishOf(a)
              if (f && f !== 'stop' && f !== 'length') return false
              return endsWithVisibleText(a)
            })
    }
    const lastAssistant = assistants[assistants.length - 1]
    const lastFinish = lastAssistant ? finishOf(lastAssistant) : ''
    const isLastGroup = index === groups.length - 1
    const settled =
      !isLastGroup ||
      Boolean(lastFinish && lastFinish !== 'tooluse' && lastFinish !== 'tool_calls' && lastFinish !== 'tool-calls')
    const replies = candidates
      .map(a => {
        const usage = mcodeReplyUsage(a)
        return {
          text: visibleTextOf(a),
          messageID: String(a.msg_id || ''),
          ordinal: 0,
          ...(usage ? { usage } : {}),
        }
      })
      .filter(r => r.text.trim().length > 0)

    const meta =
      mcodeTriggerMeta(userSource) ?? (group.synthetic ? { kind: 'system', placement: 'notice', label: '续跑' } : null)
    const triggerFields = meta ? mcodeUserTriggerFields(meta, userSource, userText, group.synthetic) : {}
    const entry = {
      type: 'turn',
      id: userId,
      time: { created },
      user: {
        text: userText,
        files,
        ...triggerFields,
        ...(group.turnId ? { turnId: group.turnId } : {}),
      },
      replies,
      stats: { reasoningCount, stepCount },
      ...(completed > created ? { durationMs: completed - created } : {}),
      settled,
      ...(interrupted ? { interrupted: true } : {}),
    }
    items.push({ order: group.order, isTurn: true, anchorId, entry })
  }
  for (const compaction of compactionEntries) {
    items.push({ order: compaction.order, isTurn: false, anchorId: '', entry: compaction.entry })
  }
  items.sort((a, b) => {
    const ta = Number(a.entry.time && a.entry.time.created) || 0
    const tb = Number(b.entry.time && b.entry.time.created) || 0
    return ta - tb || a.order - b.order
  })

  const limit = Math.max(1, Number(targetTurns) || 1)
  const turnItems = items.filter(item => item.isTurn)
  const droppedOlder = turnItems.length > limit
  const keptTurns = droppedOlder ? turnItems.slice(turnItems.length - limit) : turnItems
  const oldestKeptTurn = keptTurns[0]
  let keptItems = items
  if (droppedOlder && oldestKeptTurn) {
    const startIndex = items.indexOf(oldestKeptTurn)
    if (startIndex > 0) keptItems = items.slice(startIndex)
  }
  return {
    entries: keptItems.map(item => item.entry),
    droppedOlder,
    oldestAnchor: oldestKeptTurn ? oldestKeptTurn.anchorId : '',
  }
}

async function handleOcSummaryRoute(req, res, url, pathname) {
  if (req.method !== 'GET' || url.searchParams.get('occ_summary') !== '1') return false
  const match = pathname.match(/^\/minimax-desktop\/api\/v1\/session\/([^/]+)\/message$/)
  if (!match) return false
  try {
    await waitReady()
    const targetTurns = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 3, 200))
    let cursor = url.searchParams.get('before') || ''
    let collected = []
    let serverNext = ''
    const MAX_PAGES = 20
    for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
      const query = new URLSearchParams({ limit: '200' })
      if (cursor) query.set('before', cursor)
      const result = await callDesktopJson('GET', `${pathname}?${query.toString()}`)
      if (result.status < 200 || result.status >= 300) {
        writeJson(res, result.status || 502, { error: 'mcode_summary_upstream_failed' })
        return true
      }
      let payload
      try {
        payload = JSON.parse(result.buf.toString('utf8'))
      } catch {
        writeJson(res, 502, { error: 'mcode_summary_decode_failed' })
        return true
      }
      const page = Array.isArray(payload.messages) ? payload.messages : []
      collected = [...page, ...collected]
      serverNext = typeof payload.next_cursor === 'string' ? payload.next_cursor : ''
      // 多取一轮以覆盖可能被页边界切开的旧轮次；取够后丢弃不完整/多余的旧轮。
      if (countMcodeTurns(collected) >= targetTurns + 1 || !serverNext || page.length === 0) break
      cursor = serverNext
    }
    const { entries, droppedOlder, oldestAnchor } = buildMcodeTurnEntries(collected, targetTurns)
    const oldestKeptId = oldestAnchor || ''
    const firstCollectedId =
      isRecord(collected[0]) && typeof collected[0].msg_id === 'string' ? collected[0].msg_id : ''
    const hasOlder =
      droppedOlder || Boolean(serverNext) || (Boolean(firstCollectedId) && firstCollectedId !== oldestKeptId)
    const nextCursor = hasOlder && oldestKeptId ? oldestKeptId : undefined
    res.writeHead(200, {
      ...corsHeaders(),
      'content-type': 'application/json; charset=utf-8',
      'x-occ-projection': 'summary',
    })
    res.end(JSON.stringify({ data: entries, cursor: nextCursor ? { next: nextCursor } : {} }))
  } catch (err) {
    if (!res.headersSent) writeJson(res, 502, { error: err instanceof Error ? err.message : String(err) })
    else if (!res.writableEnded) res.end()
  }
  return true
}

// ============================================
// 洋葱分层投影路由（onion-v1 / 设计文档 §17）
// ============================================
//
// 每个折叠层级只返回一层摘要，内层数据不离开主机：
//   GET /session/:id/projection?turn=<turnKey|userMsgId>&layer=turn|block&node=<blockId>
//   GET /session/:id/projection/part?message=<msgId>&part=<partId>&offset=&limit=&turn=<turnKey>
// 底层原始消息来自 app-server /message 分页，本层做短 TTL 页缓存，避免 L1/L2/L3 反复拉原始页。

const PROJECTION_PAGE_TTL_MS = 15_000
const PROJECTION_MAX_PAGES = 25
const projectionPageCache = new Map()

function projectionCacheSet(key, value) {
  projectionPageCache.set(key, value)
  while (projectionPageCache.size > 200) {
    const oldest = projectionPageCache.keys().next().value
    if (oldest === undefined) break
    projectionPageCache.delete(oldest)
  }
}

async function fetchProjectionMessagePage(messagePath, cursor) {
  const cacheKey = `${messagePath}|${cursor || ''}`
  const cached = projectionPageCache.get(cacheKey)
  if (cached && Date.now() - cached.at < PROJECTION_PAGE_TTL_MS) {
    projectionPageCache.delete(cacheKey)
    projectionPageCache.set(cacheKey, cached)
    return cached.page
  }
  const query = new URLSearchParams({ limit: '200' })
  if (cursor) query.set('before', cursor)
  const result = await callDesktopJson('GET', `${messagePath}?${query.toString()}`)
  if (result.status < 200 || result.status >= 300) {
    const error = new Error(`mcode_projection_upstream_failed:${result.status}`)
    error.upstreamStatus = result.status
    throw error
  }
  let payload
  try {
    payload = JSON.parse(result.buf.toString('utf8'))
  } catch {
    throw new Error('mcode_projection_decode_failed')
  }
  const page = {
    messages: Array.isArray(payload.messages) ? payload.messages : [],
    nextCursor: typeof payload.next_cursor === 'string' ? payload.next_cursor : '',
  }
  projectionCacheSet(cacheKey, { at: Date.now(), page })
  return page
}

async function collectProjectionTurn(messagePath, turnKey) {
  let cursor = ''
  let collected = []
  let serverNext = ''
  for (let pageIndex = 0; pageIndex < PROJECTION_MAX_PAGES; pageIndex += 1) {
    const page = await fetchProjectionMessagePage(messagePath, cursor)
    collected = [...page.messages, ...collected]
    serverNext = page.nextCursor
    const turn = findMcodeTurn(collected, turnKey)
    if (turn) {
      if (turn.user) return turn
      // 合成续跑轮没有 user 边界：只有当已收集区间最老一条已不属于该轮（或没有更早页）时才算完整
      const oldest = collected.find(isRecord)
      const oldestTurnId = oldest ? (oldest.turn_id ?? oldest.turnId ?? '') : ''
      const stillInsideTurn = Boolean(turn.turnId) && oldestTurnId === turn.turnId
      if (!serverNext || !stillInsideTurn || page.messages.length === 0) return turn
    }
    if (!serverNext || page.messages.length === 0) break
    if (page.nextCursor === cursor) break
    cursor = serverNext
  }
  return findMcodeTurn(collected, turnKey)
}

async function findProjectionMessage(messagePath, messageId) {
  let cursor = ''
  for (let pageIndex = 0; pageIndex < PROJECTION_MAX_PAGES; pageIndex += 1) {
    const page = await fetchProjectionMessagePage(messagePath, cursor)
    const found = page.messages.find(item => isRecord(item) && (item.msg_id === messageId || item.msgId === messageId))
    if (found) return { messages: [found] }
    if (!page.nextCursor || page.messages.length === 0) break
    if (page.nextCursor === cursor) break
    cursor = page.nextCursor
  }
  return null
}

function writeProjectionJson(res, status, body) {
  if (res.writableEnded) return
  res.writeHead(status, {
    ...corsHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'x-occ-projection': 'onion-v1',
    'x-occ-projection-version': String(PROJECTION_VERSION),
  })
  res.end(JSON.stringify(body))
}

async function handleOcProjectionRoute(req, res, url, pathname) {
  if (req.method !== 'GET') return false
  const partMatch = pathname.match(/^\/minimax-desktop\/api\/v1\/session\/([^/]+)\/projection\/part$/)
  const layerMatch = partMatch ? null : pathname.match(/^\/minimax-desktop\/api\/v1\/session\/([^/]+)\/projection$/)
  const match = partMatch ?? layerMatch
  if (!match) return false
  const encodedSessionId = match[1]
  const messagePath = `/minimax-desktop/api/v1/session/${encodedSessionId}/message`
  try {
    await waitReady()
    if (partMatch) {
      const messageId = url.searchParams.get('message') || ''
      const partId = url.searchParams.get('part') || ''
      if (!messageId || !partId) {
        writeProjectionJson(res, 400, { error: 'message and part are required' })
        return true
      }
      const turnKey = url.searchParams.get('turn') || ''
      let turn = turnKey ? await collectProjectionTurn(messagePath, turnKey) : null
      if (!turn) turn = await findProjectionMessage(messagePath, messageId)
      if (!turn) {
        writeProjectionJson(res, 404, { error: 'part_not_found' })
        return true
      }
      const result = getPartDetail(turn, partId, {
        offset: url.searchParams.get('offset') || 0,
        limit: url.searchParams.get('limit') || undefined,
      })
      if (!result) {
        writeProjectionJson(res, 404, { error: 'part_not_found' })
        return true
      }
      writeProjectionJson(res, 200, { data: result })
      return true
    }

    const layer = url.searchParams.get('layer') || 'turn'
    const turnKey = url.searchParams.get('turn') || ''
    if (!turnKey) {
      writeProjectionJson(res, 400, { error: 'turn is required' })
      return true
    }
    const turn = await collectProjectionTurn(messagePath, turnKey)
    if (!turn) {
      writeProjectionJson(res, 404, { error: 'turn_not_found' })
      return true
    }
    if (layer === 'block') {
      const nodeId = url.searchParams.get('node') || ''
      if (!nodeId) {
        writeProjectionJson(res, 400, { error: 'node is required for layer=block' })
        return true
      }
      const result = getTurnBlockDetail(turn, nodeId, {
        cursor: url.searchParams.get('cursor') || 0,
        limit: url.searchParams.get('limit') || undefined,
      })
      if (!result) {
        writeProjectionJson(res, 404, { error: 'block_not_found' })
        return true
      }
      writeProjectionJson(res, 200, {
        data: result,
        cursor: result.page.cursor ? { next: result.page.cursor } : {},
      })
      return true
    }
    if (layer !== 'turn') {
      writeProjectionJson(res, 400, { error: 'unsupported projection layer' })
      return true
    }
    const result = buildTurnProjection(turn, {
      cursor: url.searchParams.get('cursor') || 0,
      limit: url.searchParams.get('limit') || undefined,
    })
    writeProjectionJson(res, 200, {
      data: result,
      cursor: result.page.cursor ? { next: result.page.cursor } : {},
    })
    return true
  } catch (err) {
    const status = typeof err?.upstreamStatus === 'number' ? err.upstreamStatus : 502
    writeProjectionJson(res, status, { error: err instanceof Error ? err.message : String(err) })
    return true
  }
}

async function handleHttp(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders())
    res.end()
    return
  }
  if (BRIDGE_TOKEN) {
    // SSE（EventSource）不能自定义请求头，OCC 或网关可能以 ?token= 透传
    const tokenQuery = url.searchParams.get('token') || url.searchParams.get('bridge_token') || ''
    const auth = String(req.headers.authorization || '')
    let authorized = auth === `Bearer ${BRIDGE_TOKEN}` || tokenQuery === BRIDGE_TOKEN
    // OCC 服务器设置只暴露用户名/密码（Basic），允许把 BRIDGE_TOKEN 填到密码栏
    if (!authorized && auth.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8')
        const password = decoded.slice(decoded.indexOf(':') + 1)
        if (password === BRIDGE_TOKEN) authorized = true
      } catch {
        // ignore malformed basic auth
      }
    }
    if (!authorized) {
      writeJson(res, 401, { error: 'unauthorized' })
      return
    }
  }

  const pathname = url.pathname

  if (pathname === '/healthz' || pathname === '/api/info') {
    try {
      await waitReady()
    } catch (err) {
      writeJson(res, 503, { error: err instanceof Error ? err.message : String(err) })
      return
    }
    writeJson(res, 200, {
      version: appVersion,
      backend: 'mcode',
      app: 'mcode',
      workspaceDir: WORKSPACE,
      status: 'ok',
    })
    return
  }

  if (await handleRuntimeConfigRoute(req, res, pathname)) return
  if (await handlePermissionStoreRoute(req, res, pathname)) return
  if (await handleOcSummaryRoute(req, res, url, pathname)) return
  if (await handleOcProjectionRoute(req, res, url, pathname)) return
  if (await handleTimelineRoute(req, res, url)) return

  if (!pathname.startsWith('/minimax-desktop/') && !pathname.startsWith('/api/')) {
    writeJson(res, 404, { error: 'not_found' })
    return
  }

  let bodyBuffer
  try {
    bodyBuffer = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req)
  } catch (err) {
    writeJson(res, 413, { error: err instanceof Error ? err.message : String(err) })
    return
  }

  try {
    await waitReady()
  } catch (err) {
    writeJson(res, 503, {
      error: 'mcode_unavailable',
      message: err instanceof Error ? err.message : String(err),
    })
    return
  }

  const headers = {}
  for (const name of ['accept', 'content-type']) {
    const value = req.headers[name]
    if (typeof value === 'string' && value) headers[name] = value
  }
  if (!headers.accept) headers.accept = 'application/json, text/event-stream'

  const frame = {
    type: 'request',
    id: randomUUID(),
    method: req.method || 'GET',
    url: `${pathname}${url.search}`,
    headers,
    streamWindow: STREAM_WINDOW,
  }
  if (bodyBuffer && bodyBuffer.length > 0) {
    const contentType = String(req.headers['content-type'] || '')
    if (contentType.includes('application/json')) {
      frame.body = bodyBuffer.toString('utf8')
    } else {
      frame.body = { encoding: 'base64', data: bodyBuffer.toString('base64') }
    }
  }

  const entry = { res, headersSent: false, closed: false }
  pending.set(frame.id, entry)

  const cleanup = () => {
    if (entry.closed) return
    entry.closed = true
    pending.delete(frame.id)
    clearSseKeepalive(entry)
    try {
      sendDesktopFrame({ type: 'abort', id: frame.id, reason: 'client_closed' })
    } catch {
      // ignore
    }
  }
  res.on('close', cleanup)
  res.on('error', cleanup)

  try {
    sendDesktopFrame(frame)
  } catch (err) {
    pending.delete(frame.id)
    writeJson(res, 502, { error: 'mcode_unavailable', message: err instanceof Error ? err.message : String(err) })
  }
}

const server = http.createServer((req, res) => {
  handleHttp(req, res).catch(err => {
    log('request failed:', err instanceof Error ? err.stack || err.message : String(err))
    if (!res.headersSent) writeJson(res, 500, { error: 'internal_error', message: String(err) })
    else if (!res.writableEnded) res.end()
  })
})

function shutdown() {
  shuttingDown = true
  if (restartTimer) clearTimeout(restartTimer)
  server.close()
  if (rpc) {
    try {
      rpc.kill('SIGTERM')
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        rpc?.kill('SIGKILL')
      } catch {
        // ignore
      }
      process.exit(0)
    }, 2000).unref()
  } else {
    process.exit(0)
  }
}

if (process.env.MCODE_BRIDGE_NO_SERVE !== '1') {
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  waitReady()
    .then(() => {
      server.listen(PORT, HOST, () => {
        log(`listening on http://${HOST}:${PORT} (mcode ${appVersion})`)
      })
    })
    .catch(err => {
      log('initial app-server start failed:', err instanceof Error ? err.message : String(err))
      // 仍然监听端口：后续请求返回 503，并等待自动重启恢复
      if (!restartTimer) scheduleRestart()
      server.listen(PORT, HOST, () => {
        log(`listening on http://${HOST}:${PORT} (app-server unavailable, retrying)`)
      })
    })
}

export { buildMcodeTurnEntries, countMcodeTurns, isCompactionMessage, mcodeTriggerMeta }
