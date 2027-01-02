// LLM 上下文检查器响应归一（mcode /debug/llm-context）

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export interface LlmContextCaptureState {
  enabled: boolean
  available: boolean
}

export interface LlmContextCallRow {
  callId: string
  turnId?: string
  startedAtMs?: number
  durationMs?: number
  providerId?: string
  modelId?: string
  apiId?: string
  requestState?: string
  responseState?: string
  outcome?: string
  toolCount: number
}

export interface LlmContextOverview {
  revision?: string
  unchanged: boolean
  calls: LlmContextCallRow[]
}

export interface LlmContextCallDetail {
  callId: string
  requestJson?: string
  responseJson?: string
  requestState?: string
  responseState?: string
  requestByteLength?: number
  responseByteLength?: number
}

export function normalizeLlmContextCapture(raw: unknown): LlmContextCaptureState {
  const root = rec(raw)
  const capture = rec(root.capture)
  return {
    enabled: root.enabled === true || capture.enabled === true,
    available: root.available !== false && root.captureAvailable !== false,
  }
}

export function normalizeLlmContextOverview(raw: unknown): LlmContextOverview {
  const root = rec(raw)
  const overview = rec(root.overview ?? root)
  const turns = Array.isArray(overview.turns)
    ? overview.turns
    : Array.isArray(root.turns)
      ? root.turns
      : []
  const calls: LlmContextCallRow[] = []
  for (const turnRaw of turns) {
    const turn = rec(turnRaw)
    const turnId = str(turn.turnId) ?? str(turn.turn_id)
    const rows = Array.isArray(turn.calls) ? turn.calls : []
    for (const callRaw of rows) {
      const call = rec(callRaw)
      const callId = str(call.callId) ?? str(call.call_id) ?? ''
      if (!callId) continue
      calls.push({
        callId,
        ...(turnId ? { turnId } : {}),
        ...(num(call.startedAtMs) ?? num(call.started_at_ms)
          ? { startedAtMs: num(call.startedAtMs) ?? num(call.started_at_ms) }
          : {}),
        ...(num(call.durationMs) !== undefined ? { durationMs: num(call.durationMs) } : {}),
        ...(str(call.providerId) ?? str(call.provider_id)
          ? { providerId: str(call.providerId) ?? str(call.provider_id) }
          : {}),
        ...(str(call.modelId) ?? str(call.model_id)
          ? { modelId: str(call.modelId) ?? str(call.model_id) }
          : {}),
        ...(str(call.apiId) ?? str(call.api_id) ? { apiId: str(call.apiId) ?? str(call.api_id) } : {}),
        ...(str(call.requestState) ?? str(call.request_state)
          ? { requestState: str(call.requestState) ?? str(call.request_state) }
          : {}),
        ...(str(call.responseState) ?? str(call.response_state)
          ? { responseState: str(call.responseState) ?? str(call.response_state) }
          : {}),
        ...(str(call.outcome) ? { outcome: str(call.outcome) } : {}),
        toolCount: Array.isArray(call.tools) ? call.tools.length : 0,
      })
    }
  }
  return {
    ...(str(root.revision) ? { revision: str(root.revision) } : {}),
    unchanged: root.unchanged === true,
    calls,
  }
}

export function normalizeLlmContextCallDetail(raw: unknown): LlmContextCallDetail | null {
  if (!raw || typeof raw !== 'object') return null
  const root = rec(raw)
  const callId = str(root.callId) ?? str(root.call_id) ?? ''
  if (!callId) return null
  const request = rec(root.request)
  const response = rec(root.response)
  const requestJson = str(root.requestJson) ?? str(root.request_json) ?? str(request.json)
  const responseJson = str(root.responseJson) ?? str(root.response_json) ?? str(response.json)
  return {
    callId,
    ...(requestJson ? { requestJson } : {}),
    ...(responseJson ? { responseJson } : {}),
    ...(str(root.requestState) ?? str(root.request_state) ?? str(request.state)
      ? { requestState: str(root.requestState) ?? str(root.request_state) ?? str(request.state) }
      : {}),
    ...(str(root.responseState) ?? str(root.response_state) ?? str(response.state)
      ? { responseState: str(root.responseState) ?? str(root.response_state) ?? str(response.state) }
      : {}),
    ...(num(root.requestByteLength) ?? num(root.request_byte_length) ?? num(request.byteLength)
      ? {
          requestByteLength:
            num(root.requestByteLength) ?? num(root.request_byte_length) ?? num(request.byteLength),
        }
      : {}),
    ...(num(root.responseByteLength) ?? num(root.response_byte_length) ?? num(response.byteLength)
      ? {
          responseByteLength:
            num(root.responseByteLength) ?? num(root.response_byte_length) ?? num(response.byteLength),
        }
      : {}),
  }
}

export function prettyJsonForDisplay(raw: string | undefined): string {
  if (!raw) return ''
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}
