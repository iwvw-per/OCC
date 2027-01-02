// ============================================
// mcode 洋葱分层投影（Onion Projection）纯函数
// ============================================
//
// 设计见 docs/design/对话数据模型与分层投影设计.md §17。
// 输入：mcode 原始消息数组（app-server /message 返回的 raw message）。
// 输出：按折叠层级裁剪的 ProjectionNode 树：
//   - L1 buildTurnProjection：顶层过程块摘要（不含工具输出/参数全文/思考正文）
//   - L2 getTurnBlockDetail：某个块的直接子行摘要（预览 + 字节数 + 句柄）
//   - L3 getPartDetail：单个工具/思考/文本的完整明细（超长字段分块）
//
// 约束：本模块不发起 IO、不读数据库，只做纯投影，便于 bridge 与单测复用。

export const PROJECTION_VERSION = 1

const PREVIEW_MAX = 120
const RESULT_PREVIEW_MAX = 96

function rec(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function str(value) {
  return typeof value === 'string' ? value : ''
}

function pickStr(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseJsonSafe(raw) {
  if (typeof raw !== 'string') return raw
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function byteLength(value) {
  if (value == null) return 0
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text ? Buffer.byteLength(text) : 0
}

function previewText(text, max = PREVIEW_MAX) {
  const raw = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return ''
  return raw.length > max ? `${raw.slice(0, max)}…` : raw
}

function firstLinePreview(text, max = PREVIEW_MAX) {
  const line =
    String(text || '')
      .split(/\r?\n/)
      .find(item => item.trim()) || ''
  return previewText(line, max)
}

export function isCompactionMessage(raw) {
  if (!rec(raw)) return false
  if (raw.kind === 'compaction') return true
  const id = str(raw.msg_id)
  return id.startsWith('compaction-')
}

export function normalizeFinish(raw) {
  const value = str(raw).trim().toLowerCase()
  if (!value) return ''
  if (
    value === 'stop' ||
    value === 'length' ||
    value === 'end_turn' ||
    value === 'endturn' ||
    value === 'completed' ||
    value === 'complete' ||
    value === 'stop_sequence' ||
    value === 'stopsequence' ||
    value === 'eos' ||
    value === 'max_tokens' ||
    value === 'max_output_tokens'
  ) {
    return value === 'length' || value === 'max_tokens' || value === 'max_output_tokens' ? 'length' : 'stop'
  }
  if (
    value === 'tooluse' ||
    value === 'tool_use' ||
    value === 'toolcalls' ||
    value === 'tool_calls' ||
    value === 'tool-calls' ||
    value === 'tool-call' ||
    value === 'function_call' ||
    value === 'functioncall'
  ) {
    return 'tool-calls'
  }
  if (
    value === 'aborted' ||
    value === 'abort' ||
    value === 'interrupted' ||
    value === 'cancelled' ||
    value === 'canceled'
  ) {
    return 'aborted'
  }
  if (value === 'error' || value === 'failed') return 'error'
  return value
}

function isTerminalFinish(finish) {
  return finish === 'stop' || finish === 'length' || finish === 'error' || finish === 'aborted'
}

export function mapToolStatus(raw) {
  if (typeof raw === 'number') {
    if (raw === 0 || raw === 4 || raw === 5) return 'pending'
    if (raw === 1) return 'running'
    if (raw === 3) return 'error'
    return 'completed'
  }
  const value = str(raw).toLowerCase()
  if (!value) return 'completed'
  if (value.includes('pending')) return 'pending'
  if (value.includes('running') || value.includes('started') || value.includes('progress')) return 'running'
  if (value.includes('error') || value.includes('fail')) return 'error'
  return 'completed'
}

export function classifyToolCategory(toolName) {
  const lower = str(toolName).toLowerCase()
  if (!lower) return 'tool'
  if (lower === 'task' || lower === 'subagent' || lower.startsWith('task_') || lower.includes('subagent')) {
    return 'subagent'
  }
  if (lower === 'read' || lower === 'read_file' || lower === 'readfile') return 'read'
  if (
    lower === 'grep' ||
    lower === 'glob' ||
    lower === 'search' ||
    lower.includes('search') ||
    lower.includes('find')
  ) {
    return 'search'
  }
  if (
    lower === 'execute' ||
    lower === 'sh' ||
    lower === 'bash' ||
    lower === 'shell' ||
    lower.includes('bash') ||
    lower.includes('shell') ||
    lower.includes('terminal') ||
    lower.includes('cmd')
  ) {
    return 'shell'
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('patch') ||
    lower.includes('replace') ||
    lower.includes('save') ||
    lower === 'create'
  ) {
    return 'edit'
  }
  if (lower === 'run_code' || lower === 'code' || lower.includes('execute_code')) return 'code'
  return 'tool'
}

function toolCallArgsObject(call) {
  const raw = call.tool_call_args ?? call.toolCallArgs ?? call.args
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  const parsed = parseJsonSafe(raw)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

function toolFilePath(call) {
  const args = toolCallArgsObject(call)
  const candidate =
    str(args.file_path) ||
    str(args.filePath) ||
    str(args.path) ||
    str(args.file) ||
    str(args.target_file) ||
    str(args.targetFile)
  return candidate.replace(/\\/g, '/').trim()
}

function toolInputPreview(call) {
  const raw = call.tool_call_args ?? call.toolCallArgs ?? call.args
  const args = toolCallArgsObject(call)
  const preferred =
    str(args.description) ||
    str(args.title) ||
    str(args.command) ||
    str(args.file_path) ||
    str(args.filePath) ||
    str(args.path) ||
    str(args.pattern) ||
    str(args.query) ||
    str(args.url) ||
    str(args.code) ||
    (typeof raw === 'string' ? raw : '')
  return firstLinePreview(preferred, PREVIEW_MAX)
}

function extractResultText(call) {
  const raw = call.tool_call_result_data ?? call.toolCallResultData ?? call.result
  if (typeof raw !== 'string') return typeof raw === 'undefined' ? '' : JSON.stringify(raw)
  const parsed = parseJsonSafe(raw)
  const obj = rec(parsed)
  const content = Array.isArray(obj.content) ? obj.content : undefined
  if (content) {
    const text = content
      .map(item => (rec(item).type === 'text' ? str(rec(item).text) : ''))
      .filter(Boolean)
      .join('\n')
    if (text) return text
  }
  return raw
}

function toolOutputPreview(call) {
  return previewText(extractResultText(call), RESULT_PREVIEW_MAX)
}

function toolDurationMs(call) {
  const duration = num(call.tool_call_duration_ms) ?? num(call.toolCallDurationMs)
  return duration != null && duration >= 0 ? duration : undefined
}

function messageTurnId(raw) {
  return pickStr(raw.turn_id, raw.turnId)
}

function messageId(raw) {
  return pickStr(raw.msg_id, raw.msgId)
}

function isBackgroundTaskSource(source) {
  return source === 'background-task'
}

/**
 * 按与 bridge buildMcodeTurnEntries 相同的口径分组物理轮次。
 * 返回 [{ id, anchorId, turnId, user, messages, synthetic, source }]。
 */
export function groupMcodeTurns(rawMessages) {
  const msgs = Array.isArray(rawMessages) ? rawMessages : []
  const turns = []
  let current = null
  let pendingBackgroundContinuation = false

  for (let order = 0; order < msgs.length; order += 1) {
    const raw = msgs[order]
    if (!rec(raw) || isCompactionMessage(raw)) continue
    const role = raw.role
    const turnId = messageTurnId(raw)
    const source = str(raw.source)

    if (role === 'user') {
      if (isBackgroundTaskSource(source)) {
        pendingBackgroundContinuation = true
        continue
      }
      current = {
        id: messageId(raw),
        anchorId: messageId(raw),
        turnId,
        user: raw,
        messages: [raw],
        synthetic: false,
        source,
        order,
      }
      turns.push(current)
      pendingBackgroundContinuation = false
      continue
    }

    if (role === 'assistant') {
      const isBackgroundContinuation = pendingBackgroundContinuation || isBackgroundTaskSource(source)
      if (!current || (turnId && current.turnId && turnId !== current.turnId && !isBackgroundContinuation)) {
        current = {
          id: `${messageId(raw)}-continuation`,
          anchorId: messageId(raw),
          turnId,
          user: null,
          messages: [raw],
          synthetic: true,
          source,
          order,
        }
        turns.push(current)
        pendingBackgroundContinuation = false
      } else {
        current.messages.push(raw)
        if (isBackgroundContinuation) pendingBackgroundContinuation = false
        if (turnId && (!current.turnId || isBackgroundContinuation)) current.turnId = turnId
      }
      continue
    }

    // 其它系统消息：挂在当前轮（无当前轮则忽略）
    if (current) current.messages.push(raw)
  }
  return turns
}

export function findMcodeTurn(rawMessages, turnKey) {
  if (!turnKey) return null
  const turns = groupMcodeTurns(rawMessages)
  return (
    turns.find(
      turn =>
        turn.id === turnKey ||
        turn.anchorId === turnKey ||
        (turn.turnId && turn.turnId === turnKey) ||
        (turn.user && messageId(turn.user) === turnKey),
    ) ?? null
  )
}

function messageBytes(raw) {
  return byteLength(raw)
}

function buildReasoningItem(raw, msgId, index) {
  const text = pickStr(raw.thinking_content, raw.thinkingContent)
  if (!text) return null
  const durationMs = num(raw.thinking_duration_ms) ?? num(raw.thinkingDurationMs)
  return {
    id: `part:${msgId}:reasoning:${index}`,
    kind: 'reasoning',
    messageId: msgId,
    timestamp: num(raw.timestamp),
    text,
    preview: previewText(text, 80),
    ...(durationMs != null ? { durationMs } : {}),
    rawBytes: byteLength(text),
  }
}

function buildTextItem(raw, msgId, finish, hasToolCalls) {
  const text = pickStr(raw.msg_content, raw.msgContent)
  if (!text.trim()) return null
  const final = isTerminalFinish(finish) && !hasToolCalls
  if (final) return null // 最终回复在 L0 轮摘要里，不进入过程块
  return {
    id: `part:${msgId}:text:0`,
    kind: 'commentary',
    messageId: msgId,
    timestamp: num(raw.timestamp),
    text,
    preview: previewText(text, PREVIEW_MAX),
    rawBytes: byteLength(text),
  }
}

function buildToolItem(raw, msgId, call, index) {
  const callId = pickStr(call.tool_call_id, call.toolCallId, call.id) || `tool-${index}`
  const toolName = pickStr(call.tool_name, call.toolName, call.name)
  const category = classifyToolCategory(toolName)
  const status = mapToolStatus(call.tool_call_status ?? call.toolCallStatus)
  const argsRaw = call.tool_call_args ?? call.toolCallArgs ?? call.args
  const resultRaw = call.tool_call_result_data ?? call.toolCallResultData ?? call.result
  const inputPreview = toolInputPreview(call)
  const outputPreview = toolOutputPreview(call)
  const durationMs = toolDurationMs(call)
  const filePath = category === 'edit' ? toolFilePath(call) : ''
  const rawBytes =
    byteLength(typeof argsRaw === 'string' ? argsRaw : argsRaw == null ? '' : JSON.stringify(argsRaw)) +
    byteLength(typeof resultRaw === 'string' ? resultRaw : resultRaw == null ? '' : JSON.stringify(resultRaw))
  return {
    id: `part:${msgId}:${callId}`,
    kind: 'tool',
    category,
    messageId: msgId,
    callId,
    toolName,
    status,
    timestamp: num(raw.timestamp),
    inputPreview,
    outputPreview,
    ...(durationMs != null ? { durationMs } : {}),
    ...(filePath ? { filePath } : {}),
    rawBytes,
  }
}

function collectTurnItems(turn) {
  const items = []
  const assistantMessages = []
  for (const raw of turn.messages) {
    if (!rec(raw)) continue
    if (raw.role !== 'assistant') continue
    assistantMessages.push(raw)
    const msgId = messageId(raw)
    const finish = normalizeFinish(raw.finish_reason ?? raw.finishReason)
    const toolCalls = Array.isArray(raw.tool_calls) ? raw.tool_calls : Array.isArray(raw.toolCalls) ? raw.toolCalls : []
    let reasoningIndex = 0
    const reasoning = buildReasoningItem(raw, msgId, reasoningIndex)
    if (reasoning) {
      items.push(reasoning)
      reasoningIndex += 1
    }
    const textItem = buildTextItem(raw, msgId, finish, toolCalls.length > 0)
    if (textItem) items.push(textItem)
    toolCalls.forEach((call, index) => {
      if (!rec(call)) return
      items.push(buildToolItem(raw, msgId, call, index))
    })
  }
  return { items, assistantMessages }
}

function blockKindForItem(item) {
  if (item.kind === 'reasoning') return 'context-group'
  if (item.kind === 'commentary') return 'commentary'
  if (item.kind === 'tool') {
    switch (item.category) {
      case 'read':
        return 'read-group'
      case 'search':
        return 'search-group'
      case 'shell':
        return 'shell-group'
      case 'edit':
        return 'file-group'
      case 'subagent':
        return 'subagent'
      case 'code':
        return 'code-group'
      default:
        return 'tool-group'
    }
  }
  return 'tool-group'
}

function blockMergeKey(kind, item) {
  if (kind === 'subagent') return `subagent:${item.id}`
  if (kind === 'file-group') return `file:${item.filePath || ''}`
  return kind
}

function blockTitle(kind, items, stats) {
  const count = items.length
  if (kind === 'context-group') return `思考 × ${stats.reasoningCount}`
  if (kind === 'commentary') return `过程说明 × ${count}`
  if (kind === 'read-group') return `读取 × ${count}`
  if (kind === 'search-group') return `搜索 × ${count}`
  if (kind === 'shell-group') return `命令 × ${count}`
  if (kind === 'file-group') return `修改 ${stats.filePaths.length ? stats.filePaths[0] : ''} × ${count}`.trim()
  if (kind === 'code-group') return `代码执行 × ${count}`
  if (kind === 'subagent') return `子代理 ${items[0]?.toolName || ''}`.trim()
  return `工具 × ${count}`
}

function blockStatus(items) {
  if (items.some(item => item.status === 'running' || item.status === 'pending')) return 'running'
  if (items.some(item => item.status === 'error')) return 'error'
  return 'completed'
}

function buildBlocks(turn) {
  const { items, assistantMessages } = collectTurnItems(turn)
  const blocks = []
  for (const item of items) {
    const kind = blockKindForItem(item)
    const mergeKey = blockMergeKey(kind, item)
    const last = blocks[blocks.length - 1]
    if (last && last.kind === kind && last.mergeKey === mergeKey && kind !== 'subagent') {
      last.items.push(item)
      continue
    }
    blocks.push({
      kind,
      mergeKey,
      firstItemId: item.id,
      items: [item],
    })
  }
  const turnKey = turn.id
  const mapped = blocks.map(block => {
    const items = block.items
    const toolItems = items.filter(item => item.kind === 'tool')
    const toolKinds = {}
    const filePaths = []
    for (const item of toolItems) {
      if (item.toolName) toolKinds[item.toolName] = (toolKinds[item.toolName] || 0) + 1
      if (item.filePath && !filePaths.includes(item.filePath)) filePaths.push(item.filePath)
    }
    const reasoningCount = items.filter(item => item.kind === 'reasoning').length
    const commentaryCount = items.filter(item => item.kind === 'commentary').length
    const durationMs = items.reduce((sum, item) => sum + (item.durationMs || 0), 0)
    const stats = {
      stepCount: items.length,
      toolCount: toolItems.length,
      reasoningCount,
      commentaryCount,
      toolKinds,
      ...(filePaths.length ? { filePaths } : {}),
      ...(durationMs > 0 ? { durationMs } : {}),
    }
    const status = blockStatus(items)
    const rawBytes = items.reduce((sum, item) => sum + (item.rawBytes || 0), 0)
    const summary = {
      title: blockTitle(block.kind, items, { ...stats, filePaths }),
      preview: items[0]?.preview || items[0]?.inputPreview || '',
      status,
      ...(items[0]?.timestamp != null ? { startedAt: items[0].timestamp } : {}),
      ...(durationMs > 0 ? { durationMs } : {}),
      stats,
    }
    const id = `block:${turnKey}:${block.kind}:${block.firstItemId}`
    return {
      id,
      parentId: `turn:${turnKey}`,
      depth: 1,
      kind: block.kind,
      summary,
      childCount: items.length,
      expand: { nodeId: id, layer: 'block', estimatedBytes: rawBytes },
      size: { estimatedBytes: 0, rawBytes },
      items,
    }
  })
  for (const block of mapped) {
    const { items: _items, mergeKey: _mergeKey, ...shell } = block
    block.size.estimatedBytes = byteLength(shell)
  }
  return {
    blocks: mapped,
    assistantMessages,
    rawBytes: turn.messages.reduce((sum, raw) => sum + messageBytes(raw), 0),
  }
}

function publicBlock(block) {
  const { items: _items, mergeKey: _mergeKey, ...rest } = block
  return rest
}

export function projectionRevision(turnMessages) {
  const msgs = Array.isArray(turnMessages) ? turnMessages : []
  const last = msgs[msgs.length - 1]
  return `${msgs.length}:${last ? messageId(last) : ''}`
}

function pageSlice(items, cursor, limit) {
  const start = clampInt(cursor, 0, 0, Number.MAX_SAFE_INTEGER)
  const size = clampInt(limit, 20, 1, 200)
  const slice = items.slice(start, start + size)
  const next = start + slice.length
  return {
    slice,
    page: {
      total: items.length,
      hasMore: next < items.length,
      ...(next < items.length ? { cursor: String(next) } : {}),
    },
  }
}

/**
 * L1：一轮的过程块摘要（不含工具输出/参数全文/思考正文）。
 */
export function buildTurnProjection(turn, options = {}) {
  const { blocks, assistantMessages, rawBytes } = buildBlocks(turn)
  const allToolItems = blocks.flatMap(block => block.items).filter(item => item.kind === 'tool')
  const toolKinds = {}
  for (const item of allToolItems) {
    if (item.toolName) toolKinds[item.toolName] = (toolKinds[item.toolName] || 0) + 1
  }
  const reasoningCount = blocks.reduce(
    (sum, block) => sum + block.items.filter(item => item.kind === 'reasoning').length,
    0,
  )
  const commentaryCount = blocks.reduce(
    (sum, block) => sum + block.items.filter(item => item.kind === 'commentary').length,
    0,
  )
  const stats = {
    stepCount: assistantMessages.length,
    toolCount: allToolItems.length,
    reasoningCount,
    commentaryCount,
    toolKinds,
  }
  const publicBlocks = blocks.map(publicBlock)
  const { slice, page } = pageSlice(publicBlocks, options.cursor, options.limit ?? 20)
  const turnId = `turn:${turn.id}`
  const firstTimestamp = turn.messages.map(raw => num(raw.timestamp)).find(value => value != null)
  const lastTimestamp = [...turn.messages]
    .reverse()
    .map(raw => num(raw.timestamp))
    .find(value => value != null)
  const node = {
    id: turnId,
    depth: 0,
    kind: 'turn',
    summary: {
      title: turn.user ? firstLinePreview(str(turn.user.msg_content), 80) || 'turn' : 'continuation',
      ...(firstTimestamp != null ? { startedAt: firstTimestamp } : {}),
      ...(firstTimestamp != null && lastTimestamp != null && lastTimestamp >= firstTimestamp
        ? { durationMs: lastTimestamp - firstTimestamp }
        : {}),
      status: blockStatus(allToolItems),
      stats,
    },
    childCount: publicBlocks.length,
    expand: { nodeId: turnId, layer: 'turn', estimatedBytes: rawBytes },
    size: { estimatedBytes: 0, rawBytes },
  }
  node.size.estimatedBytes = byteLength({ node, children: slice, page })
  return {
    projectionVersion: PROJECTION_VERSION,
    revision: projectionRevision(turn.messages),
    turn: {
      id: turn.id,
      turnId: turn.turnId,
      userMessageId: turn.user ? messageId(turn.user) : '',
      synthetic: turn.synthetic,
      source: turn.source || '',
    },
    node,
    children: slice,
    page,
  }
}

function rowFromItem(item) {
  if (item.kind === 'reasoning') {
    return {
      id: item.id,
      parentId: undefined,
      depth: 2,
      kind: 'reasoning',
      summary: {
        title: 'thinking',
        preview: item.preview,
        status: 'completed',
        ...(item.timestamp != null ? { startedAt: item.timestamp } : {}),
        ...(item.durationMs != null ? { durationMs: item.durationMs } : {}),
      },
      childCount: 0,
      expand: { nodeId: item.id, layer: 'part', estimatedBytes: item.rawBytes },
      size: { estimatedBytes: byteLength(item.preview), rawBytes: item.rawBytes },
    }
  }
  if (item.kind === 'commentary') {
    return {
      id: item.id,
      depth: 2,
      kind: 'commentary',
      summary: {
        title: 'commentary',
        preview: item.preview,
        status: 'completed',
        ...(item.timestamp != null ? { startedAt: item.timestamp } : {}),
      },
      childCount: 0,
      expand: { nodeId: item.id, layer: 'part', estimatedBytes: item.rawBytes },
      size: { estimatedBytes: byteLength(item.preview), rawBytes: item.rawBytes },
    }
  }
  return {
    id: item.id,
    depth: 2,
    kind: item.category === 'subagent' ? 'subagent' : 'tool',
    summary: {
      title: item.toolName || 'tool',
      preview: item.inputPreview,
      resultPreview: item.outputPreview,
      status: item.status,
      ...(item.timestamp != null ? { startedAt: item.timestamp } : {}),
      ...(item.durationMs != null ? { durationMs: item.durationMs } : {}),
      ...(item.filePath ? { filePath: item.filePath } : {}),
      stats: { category: item.category, callId: item.callId },
    },
    childCount: 0,
    expand: { nodeId: item.id, layer: 'part', estimatedBytes: item.rawBytes },
    size: {
      estimatedBytes: byteLength({ title: item.toolName, input: item.inputPreview, output: item.outputPreview }),
      rawBytes: item.rawBytes,
    },
  }
}

/**
 * L2：某个过程块的直接子行摘要（只有预览，不含完整 args/result/thinking）。
 */
export function getTurnBlockDetail(turn, blockId, options = {}) {
  const { blocks } = buildBlocks(turn)
  const block = blocks.find(item => item.id === blockId)
  if (!block) return null
  const { slice, page } = pageSlice(block.items, options.cursor, options.limit ?? 50)
  const rows = slice.map(rowFromItem)
  const publicNode = publicBlock(block)
  return {
    projectionVersion: PROJECTION_VERSION,
    revision: projectionRevision(turn.messages),
    node: publicNode,
    children: rows,
    page,
  }
}

function parsePartId(partId) {
  // part:{msgId}:{callId | reasoning:N | text:0}
  const raw = str(partId)
  const withoutPrefix = raw.startsWith('part:') ? raw.slice(5) : raw
  const firstColon = withoutPrefix.indexOf(':')
  if (firstColon < 0) return null
  const messageIdValue = withoutPrefix.slice(0, firstColon)
  const rest = withoutPrefix.slice(firstColon + 1)
  if (!messageIdValue || !rest) return null
  return { messageId: messageIdValue, partKey: rest }
}

function fieldChunk(text, offset, limit) {
  const value = String(text ?? '')
  const totalChars = value.length
  if (totalChars === 0) return { value: '', totalChars: 0, truncated: false, nextOffset: null }
  const start = clampInt(offset, 0, 0, Math.max(0, totalChars))
  const size = clampInt(limit, 131072, 1024, 524288)
  const end = Math.min(totalChars, start + size)
  return {
    value: value.slice(start, end),
    totalChars,
    truncated: end < totalChars || start > 0,
    nextOffset: end < totalChars ? end : null,
  }
}

/**
 * L3：单个工具/思考/文本的完整明细；超长字段按 offset/limit 分块。
 */
export function getPartDetail(turn, partId, options = {}) {
  const parsed = parsePartId(partId)
  if (!parsed) return null
  const message = turn.messages.find(raw => messageId(raw) === parsed.messageId)
  if (!message) return null
  const offset = clampInt(options.offset, 0, 0, Number.MAX_SAFE_INTEGER)
  const limit = clampInt(options.limit, 131072, 1024, 524288)
  const msgId = parsed.messageId
  const nodeId = `part:${msgId}:${parsed.partKey}`

  if (parsed.partKey.startsWith('reasoning')) {
    const text = pickStr(message.thinking_content, message.thinkingContent)
    const durationMs = num(message.thinking_duration_ms) ?? num(message.thinkingDurationMs)
    const chunk = fieldChunk(text, offset, limit)
    return {
      projectionVersion: PROJECTION_VERSION,
      revision: projectionRevision(turn.messages),
      node: {
        id: nodeId,
        depth: 3,
        kind: 'reasoning',
        summary: {
          title: 'thinking',
          preview: previewText(text, 80),
          status: 'completed',
          ...(durationMs != null ? { durationMs } : {}),
        },
        childCount: 0,
        expand: { nodeId, layer: 'part' },
        size: { estimatedBytes: chunk.value.length, rawBytes: byteLength(text) },
      },
      detail: {
        messageId: msgId,
        partId: nodeId,
        kind: 'reasoning',
        thinking: chunk,
        hasMore: chunk.nextOffset != null,
        nextOffset: chunk.nextOffset,
      },
    }
  }

  if (parsed.partKey.startsWith('text')) {
    const text = pickStr(message.msg_content, message.msgContent)
    const chunk = fieldChunk(text, offset, limit)
    return {
      projectionVersion: PROJECTION_VERSION,
      revision: projectionRevision(turn.messages),
      node: {
        id: nodeId,
        depth: 3,
        kind: 'text',
        summary: { title: 'text', preview: previewText(text, 80), status: 'completed' },
        childCount: 0,
        expand: { nodeId, layer: 'part' },
        size: { estimatedBytes: chunk.value.length, rawBytes: byteLength(text) },
      },
      detail: {
        messageId: msgId,
        partId: nodeId,
        kind: 'text',
        text: chunk,
        hasMore: chunk.nextOffset != null,
        nextOffset: chunk.nextOffset,
      },
    }
  }

  const callId = parsed.partKey
  const toolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls
    : Array.isArray(message.toolCalls)
      ? message.toolCalls
      : []
  const call = toolCalls.find(item => {
    const id = pickStr(rec(item).tool_call_id, rec(item).toolCallId, rec(item).id)
    return id === callId
  })
  if (!call) return null
  const toolName = pickStr(call.tool_name, call.toolName, call.name)
  const category = classifyToolCategory(toolName)
  const status = mapToolStatus(call.tool_call_status ?? call.toolCallStatus)
  const argsRaw = call.tool_call_args ?? call.toolCallArgs ?? call.args
  const resultRaw = call.tool_call_result_data ?? call.toolCallResultData ?? call.result
  const inputText = typeof argsRaw === 'string' ? argsRaw : argsRaw == null ? '' : JSON.stringify(argsRaw)
  const outputText = typeof resultRaw === 'string' ? resultRaw : resultRaw == null ? '' : JSON.stringify(resultRaw)
  const input = fieldChunk(inputText, offset, limit)
  const output = fieldChunk(outputText, offset, limit)
  const hasMore = input.nextOffset != null || output.nextOffset != null
  const nextOffset =
    input.nextOffset != null || output.nextOffset != null
      ? Math.min(...[input.nextOffset, output.nextOffset].filter(value => value != null))
      : null
  const durationMs = toolDurationMs(call)
  const filePath = category === 'edit' ? toolFilePath(call) : ''
  const rawBytes = byteLength(inputText) + byteLength(outputText)
  return {
    projectionVersion: PROJECTION_VERSION,
    revision: projectionRevision(turn.messages),
    node: {
      id: nodeId,
      depth: 3,
      kind: category === 'subagent' ? 'subagent' : 'tool',
      summary: {
        title: toolName || 'tool',
        preview: toolInputPreview(call),
        resultPreview: toolOutputPreview(call),
        status,
        ...(durationMs != null ? { durationMs } : {}),
        ...(filePath ? { filePath } : {}),
      },
      childCount: 0,
      expand: { nodeId, layer: 'part' },
      size: { estimatedBytes: byteLength({ input: input.value, output: output.value }), rawBytes },
    },
    detail: {
      messageId: msgId,
      partId: nodeId,
      kind: 'tool',
      toolName,
      category,
      status,
      ...(filePath ? { filePath } : {}),
      input,
      output,
      hasMore,
      nextOffset,
    },
  }
}
