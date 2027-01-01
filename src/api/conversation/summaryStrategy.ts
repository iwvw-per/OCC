// ============================================
// 摘要来源能力协商（阶段 3 / 设计文档 §1.5）
// ============================================
// 冷启动没有本地摘要时必须显式协商来源，禁止假设摘要「凭空存在」。
// 协商顺序：BFF/router 缓存摘要 → OpenCode skeleton(+outline) → mcode bridge
// occ_summary → 客户端反序小页渐进兜底。本模块只做纯决策，不发起请求。

export type SummarySource =
  | 'bff-router'
  | 'opencode-skeleton+outline'
  | 'opencode-skeleton'
  | 'mcode-bridge-summary'
  | 'client-fallback'

export interface SummaryCapabilities {
  /** 网关/router BFF 是否提供摘要缓存与附件拆离 */
  bffSummary?: boolean
  /** 主机 Agent 返回 X-Lightweight: skeleton */
  opencodeSkeleton?: boolean
  /** 主机 Agent 返回 outline 能力（X-Lightweight-Capabilities: outline） */
  opencodeOutline?: boolean
  /** mcode-bridge 是否提供 occ_summary=1 */
  mcodeBridgeSummary?: boolean
  /** bridge 当前可达性（明确 false 时回退） */
  bridgeAvailable?: boolean
}

export interface SummaryStrategy {
  source: SummarySource
  /** 是否支持一次拿到全量轮次大纲 */
  outlineReady: boolean
  /** 是否需要客户端后台渐进补齐全量轮次索引 */
  progressiveIndex: boolean
  /** 无服务端摘要时首屏先保证的最近轮次数（不承诺一次给全量） */
  firstScreenTurnLimit?: number
  /** 是否建议把重型解析放到 Web Worker（PWA/移动端/大聚合） */
  preferWorker: boolean
  /** 附件 base64 是否由服务端拆离（摘要不含大 base64） */
  attachmentsDetached: boolean
  /** 摘要来源说明（调试/诊断用） */
  reason: string
}

export function resolveSummaryStrategy(caps: SummaryCapabilities): SummaryStrategy {
  if (caps.bffSummary) {
    return {
      source: 'bff-router',
      outlineReady: true,
      progressiveIndex: false,
      preferWorker: false,
      attachmentsDetached: true,
      reason: 'BFF supplies TurnSummary[] and detaches inline attachments',
    }
  }
  if (caps.opencodeSkeleton) {
    if (caps.opencodeOutline) {
      return {
        source: 'opencode-skeleton+outline',
        outlineReady: true,
        progressiveIndex: false,
        preferWorker: false,
        attachmentsDetached: false,
        reason: 'OpenCode skeleton summary + meta/outline available',
      }
    }
    return {
      source: 'opencode-skeleton',
      outlineReady: false,
      progressiveIndex: true,
      preferWorker: false,
      attachmentsDetached: false,
      reason: 'OpenCode skeleton summary available; outline needs progressive loading',
    }
  }
  if (caps.mcodeBridgeSummary && caps.bridgeAvailable !== false) {
    return {
      source: 'mcode-bridge-summary',
      outlineReady: false,
      progressiveIndex: true,
      preferWorker: false,
      attachmentsDetached: false,
      reason: 'mcode bridge occ_summary available; progressive outline enrichment',
    }
  }
  return {
    source: 'client-fallback',
    outlineReady: false,
    progressiveIndex: true,
    firstScreenTurnLimit: 5,
    preferWorker: true,
    attachmentsDetached: false,
    reason: 'No server summary capability; reverse small pages + progressive local index',
  }
}

interface HeaderReader {
  get(name: string): string | null
}

function headerGet(headers: Headers | HeaderReader | Record<string, string>, name: string): string | null {
  if (typeof (headers as HeaderReader).get === 'function') {
    return (headers as HeaderReader).get(name)
  }
  const record = headers as Record<string, string>
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === target) return typeof value === 'string' ? value : null
  }
  return null
}

/** 从主机 Agent 响应头解析 lightweight / outline 能力。 */
export function parseLightweightCapabilities(headers: Headers | HeaderReader | Record<string, string>): {
  lightweight: boolean
  outline: boolean
  capabilities: string[]
} {
  const lightweightHeader = (headerGet(headers, 'X-Lightweight') ?? '').trim().toLowerCase()
  const capabilityHeader = (headerGet(headers, 'X-Lightweight-Capabilities') ?? '').trim()
  const capabilities = capabilityHeader
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
  return {
    lightweight: lightweightHeader === 'skeleton' || lightweightHeader === 'turn' || lightweightHeader === 'true',
    outline: capabilities.includes('outline'),
    capabilities,
  }
}

export interface StrategyInput {
  harness: string
  headers?: Headers | HeaderReader | Record<string, string>
  bffSummary?: boolean
  mcodeBridgeSummary?: boolean
  bridgeAvailable?: boolean
}

/** 按 harness + 响应头 + 代理能力解析摘要策略。 */
export function resolveSummaryStrategyForHarness(input: StrategyInput): SummaryStrategy {
  const parsed = input.headers ? parseLightweightCapabilities(input.headers) : { lightweight: false, outline: false, capabilities: [] }
  return resolveSummaryStrategy({
    bffSummary: input.bffSummary,
    opencodeSkeleton: input.harness === 'opencode' ? parsed.lightweight : false,
    opencodeOutline: input.harness === 'opencode' ? parsed.outline : false,
    mcodeBridgeSummary: input.mcodeBridgeSummary,
    bridgeAvailable: input.bridgeAvailable,
  })
}

/**
 * 是否应放弃当前缓存并重新协商（会话 updatedAt / revision 变化或探测失败）。
 * TTL 之外的过期由 conversationCache 自身按 updatedAt/TTL 处理。
 */
export function shouldInvalidateSummaryCache(params: {
  cachedRevision?: number
  currentRevision?: number
  cachedUpdatedAt?: number
  currentUpdatedAt?: number
}): boolean {
  if (params.cachedRevision != null && params.currentRevision != null && params.cachedRevision !== params.currentRevision) {
    return true
  }
  if (params.cachedUpdatedAt != null && params.currentUpdatedAt != null && params.currentUpdatedAt > params.cachedUpdatedAt) {
    return true
  }
  return false
}
