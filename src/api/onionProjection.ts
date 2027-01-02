// ============================================
// 洋葱分层投影 API（mcode bridge onion-v1）
// ============================================
//
// 对应设计文档 §17 与 scripts/lib/mcode-projection.mjs：
//   L1 GET /session/:id/projection?turn=&layer=turn
//   L2 GET /session/:id/projection?turn=&layer=block&node=
//   L3 GET /session/:id/projection/part?message=&part=&turn=
// 仅返回当前一层；不支持该路由的旧 bridge 会抛出 OnionProjectionUnsupportedError，
// 调用方据此回退旧的整轮 hydrate 路径。

import { McodeHttpError, mcodeApi, mcodeRequest } from './mcodeClient'
import { resolveSessionTarget } from '../utils/sessionKey'

export interface ProjectionStats {
  stepCount?: number
  toolCount?: number
  reasoningCount?: number
  commentaryCount?: number
  toolKinds?: Record<string, number>
  filePaths?: string[]
  durationMs?: number
  category?: string
  callId?: string
}

export interface ProjectionNodeSummary {
  title: string
  preview?: string
  resultPreview?: string
  status?: 'pending' | 'running' | 'completed' | 'error' | 'interrupted' | string
  startedAt?: number
  durationMs?: number
  filePath?: string
  stats?: ProjectionStats
}

export interface ProjectionPage {
  total: number
  hasMore: boolean
  cursor?: string
}

export interface ProjectionNode {
  id: string
  parentId?: string
  depth: number
  kind: string
  summary: ProjectionNodeSummary
  childCount: number
  expand?: { nodeId: string; layer: 'turn' | 'block' | 'part'; estimatedBytes?: number }
  size?: { estimatedBytes?: number; rawBytes?: number }
}

export interface TurnProjectionData {
  projectionVersion: number
  revision: string
  turn: { id: string; turnId?: string; userMessageId?: string; synthetic?: boolean; source?: string }
  node: ProjectionNode
  children: ProjectionNode[]
  page: ProjectionPage
}

export interface BlockProjectionData {
  projectionVersion: number
  revision: string
  node: ProjectionNode
  children: ProjectionNode[]
  page: ProjectionPage
}

export interface ProjectionFieldChunk {
  value: string
  totalChars: number
  truncated: boolean
  nextOffset: number | null
}

export interface PartProjectionDetail {
  messageId: string
  partId: string
  kind: 'tool' | 'reasoning' | 'text'
  toolName?: string
  category?: string
  status?: string
  filePath?: string
  input?: ProjectionFieldChunk
  output?: ProjectionFieldChunk
  thinking?: ProjectionFieldChunk
  text?: ProjectionFieldChunk
  hasMore: boolean
  nextOffset: number | null
}

export interface PartProjectionData {
  projectionVersion: number
  revision: string
  node: ProjectionNode
  detail: PartProjectionDetail
}

interface ProjectionEnvelope<T> {
  data?: T
  cursor?: { next?: string }
}

export class OnionProjectionUnsupportedError extends Error {
  constructor(message = 'onion projection is not supported by this bridge') {
    super(message)
    this.name = 'OnionProjectionUnsupportedError'
  }
}

const supportCache = new Map<string, boolean>()

export function isOnionProjectionEnabled(): boolean {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('occ:onion-projection') === '0') return false
  } catch {
    // ignore storage errors
  }
  return true
}

export function peekOnionProjectionSupport(serverId?: string): boolean | undefined {
  return supportCache.get(serverId ?? '')
}

export function setOnionProjectionSupport(serverId: string | undefined, supported: boolean): void {
  supportCache.set(serverId ?? '', supported)
}

export function resetOnionProjectionSupportCacheForTest(): void {
  supportCache.clear()
}

function isUnsupportedStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501
}

function isUnsupportedError(error: unknown): boolean {
  if (error instanceof McodeHttpError) {
    const body = error.body && typeof error.body === 'object' ? (error.body as { error?: unknown }) : null
    const bodyError = typeof body?.error === 'string' ? body.error : ''
    // 新 bridge 已识别 onion 路由，只是目标轮/块/部件不存在：属于可重试错误，不能钉死能力
    if (bodyError === 'turn_not_found' || bodyError === 'block_not_found' || bodyError === 'part_not_found') {
      return false
    }
    if (isUnsupportedStatus(error.status)) return true
    const text = `${error.message} ${JSON.stringify(error.body ?? '')}`.toLowerCase()
    return text.includes('route not found') || text.includes('not implemented') || text.includes('unknown route')
  }
  return false
}

function requireData<T>(envelope: ProjectionEnvelope<T> | null | undefined): T {
  if (!envelope || typeof envelope !== 'object' || !envelope.data || typeof envelope.data !== 'object') {
    throw new OnionProjectionUnsupportedError('invalid onion projection response')
  }
  return envelope.data
}

async function requestProjection<T>(
  serverId: string | undefined,
  path: string,
  validate: (data: T) => boolean,
): Promise<T> {
  const key = serverId ?? ''
  try {
    const envelope = await mcodeRequest<ProjectionEnvelope<T>>(serverId, path)
    const data = requireData(envelope)
    if (!validate(data)) throw new OnionProjectionUnsupportedError('unexpected onion projection shape')
    supportCache.set(key, true)
    return data
  } catch (error) {
    if (error instanceof OnionProjectionUnsupportedError) {
      supportCache.set(key, false)
      throw error
    }
    if (isUnsupportedError(error)) {
      supportCache.set(key, false)
      throw new OnionProjectionUnsupportedError(error instanceof Error ? error.message : String(error))
    }
    throw error
  }
}

function projectionBase(sessionId: string, serverId?: string): { serverId: string; rawSessionId: string } {
  const target = resolveSessionTarget(sessionId, serverId)
  return { serverId: target.serverId, rawSessionId: target.sessionId }
}

function validateLayer(data: TurnProjectionData | BlockProjectionData): boolean {
  return (
    Boolean(data) &&
    typeof data.projectionVersion === 'number' &&
    Boolean(data.node) &&
    typeof data.node.id === 'string' &&
    Array.isArray(data.children) &&
    Boolean(data.page) &&
    typeof data.page.total === 'number'
  )
}

export async function fetchTurnProjection(
  sessionId: string,
  turnKey: string,
  options: { serverId?: string; cursor?: string; limit?: number } = {},
): Promise<TurnProjectionData> {
  const { serverId, rawSessionId } = projectionBase(sessionId, options.serverId)
  const query = new URLSearchParams({ turn: turnKey, layer: 'turn' })
  if (options.cursor) query.set('cursor', options.cursor)
  if (options.limit != null) query.set('limit', String(options.limit))
  const path = mcodeApi(`/session/${encodeURIComponent(rawSessionId)}/projection?${query.toString()}`)
  return requestProjection<TurnProjectionData>(serverId, path, validateLayer)
}

export async function fetchBlockProjection(
  sessionId: string,
  turnKey: string,
  blockId: string,
  options: { serverId?: string; cursor?: string; limit?: number } = {},
): Promise<BlockProjectionData> {
  const { serverId, rawSessionId } = projectionBase(sessionId, options.serverId)
  const query = new URLSearchParams({ turn: turnKey, layer: 'block', node: blockId })
  if (options.cursor) query.set('cursor', options.cursor)
  if (options.limit != null) query.set('limit', String(options.limit))
  const path = mcodeApi(`/session/${encodeURIComponent(rawSessionId)}/projection?${query.toString()}`)
  return requestProjection<BlockProjectionData>(serverId, path, validateLayer)
}

export function messageIdFromPartNodeId(nodeId: string): string {
  const withoutPrefix = nodeId.startsWith('part:') ? nodeId.slice(5) : nodeId
  const idx = withoutPrefix.indexOf(':')
  return idx > 0 ? withoutPrefix.slice(0, idx) : ''
}

export async function fetchPartProjection(
  sessionId: string,
  nodeId: string,
  options: { serverId?: string; turnKey?: string; offset?: number; limit?: number } = {},
): Promise<PartProjectionData> {
  const { serverId, rawSessionId } = projectionBase(sessionId, options.serverId)
  const messageId = messageIdFromPartNodeId(nodeId)
  if (!messageId) throw new Error('invalid projection part id')
  const query = new URLSearchParams({ message: messageId, part: nodeId })
  if (options.turnKey) query.set('turn', options.turnKey)
  if (options.offset != null) query.set('offset', String(options.offset))
  if (options.limit != null) query.set('limit', String(options.limit))
  const path = mcodeApi(`/session/${encodeURIComponent(rawSessionId)}/projection/part?${query.toString()}`)
  return requestProjection<PartProjectionData>(serverId, path, data => {
    return (
      Boolean(data) &&
      typeof data.projectionVersion === 'number' &&
      Boolean(data.node) &&
      typeof data.node.id === 'string' &&
      Boolean(data.detail) &&
      typeof data.detail.partId === 'string'
    )
  })
}
