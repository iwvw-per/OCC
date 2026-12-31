// ============================================
// mcode 模型提供商管理 API
// ============================================
//
// mcode 的模型提供商配置不在 OpenCode JSON 配置文件里，而是由桌面服务的
// /model-providers/* 端点维护。这里把 native 封装暴露成与其它 API 模块一致的
// 入口，供设置页按活动服务器调用。

import { getHarnessId } from './harness/registry'
import { McodeHttpError } from './mcodeClient'
import {
  nativeListModelProviders,
  nativeListUserModelProviders,
  nativeListModelProviderPresets,
  nativeGetMiniMaxApiKeyStatus,
  nativeUpsertMiniMaxApiKey,
  nativeGetMinimaxModelSource,
  nativeSetMinimaxModelSource,
  nativeRevealModelProviderApiKey,
  nativeCreateUserModelProvider,
  nativeUpdateUserModelProvider,
  nativeDeleteUserModelProvider,
  nativeDuplicateUserModelProvider,
  nativeTestUserModelProvider,
  nativeTestUserModel,
  nativeDiscoverUserModels,
  nativeUpdateUserModelParameters,
  nativeUpdateMinimaxModelContext,
  nativeUnrestUserModelApiKey,
} from './harness/mcode/native'

function assertMcode(serverId?: string): void {
  if (getHarnessId(serverId) !== 'mcode') {
    throw new Error('model provider management is only available for mcode servers')
  }
}

export interface McodeModelProvider {
  providerID: string
  name: string
  source?: string
  kind?: string
  enabled?: boolean
  baseURL?: string
  apiFormat?: string
  hasApiKey?: boolean
  maskedApiKey?: string
  models: Array<Record<string, unknown>>
}

function normalizeProvider(raw: unknown): McodeModelProvider | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const providerID = String(rec.provider_id ?? rec.providerId ?? '')
  if (!providerID) return null
  const models = Array.isArray(rec.models) ? (rec.models as Array<Record<string, unknown>>) : []
  return {
    providerID,
    name: String(rec.name ?? providerID),
    source: typeof rec.source === 'string' ? rec.source : undefined,
    kind: typeof rec.kind === 'string' ? rec.kind : undefined,
    enabled: typeof rec.enabled === 'boolean' ? rec.enabled : undefined,
    baseURL: typeof rec.base_url === 'string' ? rec.base_url : typeof rec.baseUrl === 'string' ? rec.baseUrl : undefined,
    apiFormat:
      typeof rec.api_format === 'string'
        ? rec.api_format
        : typeof rec.apiFormat === 'string'
          ? rec.apiFormat
          : undefined,
    hasApiKey: typeof rec.has_api_key === 'boolean' ? rec.has_api_key : undefined,
    maskedApiKey:
      typeof rec.masked_api_key === 'string'
        ? rec.masked_api_key
        : typeof rec.maskedApiKey === 'string'
          ? rec.maskedApiKey
          : undefined,
    models,
  }
}

export async function listMcodeModelProviders(serverId?: string): Promise<McodeModelProvider[]> {
  assertMcode(serverId)
  const [builtin, user] = await Promise.all([
    nativeListModelProviders(serverId),
    nativeListUserModelProviders(serverId).catch((error: unknown) => {
      if (error instanceof McodeHttpError && error.status === 404) return { providers: [] }
      throw error
    }),
  ])
  const seen = new Set<string>()
  const out: McodeModelProvider[] = []
  for (const raw of [
    ...((builtin.providers as unknown[]) ?? []),
    ...((user.providers as unknown[]) ?? []),
  ]) {
    const provider = normalizeProvider(raw)
    if (!provider || seen.has(provider.providerID)) continue
    seen.add(provider.providerID)
    out.push(provider)
  }
  return out
}

export async function listMcodeProviderPresets(serverId?: string): Promise<Array<Record<string, unknown>>> {
  assertMcode(serverId)
  const res = await nativeListModelProviderPresets(serverId)
  return Array.isArray(res.presets) ? (res.presets as Array<Record<string, unknown>>) : []
}

export async function getMcodeMiniMaxApiKeyStatus(serverId?: string): Promise<{ valid: boolean; masked?: string }> {
  assertMcode(serverId)
  const res = await nativeGetMiniMaxApiKeyStatus(serverId)
  return {
    valid: res.valid === true,
    masked: typeof res.masked_api_key === 'string' ? res.masked_api_key : undefined,
  }
}

export async function upsertMcodeMiniMaxApiKey(
  apiKey: string,
  saveAndUse = true,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeUpsertMiniMaxApiKey(serverId, { apiKey, saveAndUse })
}

export async function getMcodeMiniMaxSource(serverId?: string): Promise<string> {
  assertMcode(serverId)
  const res = await nativeGetMinimaxModelSource(serverId)
  return typeof res.active_source === 'string'
    ? res.active_source
    : typeof res.activeSource === 'string'
      ? res.activeSource
      : ''
}

export async function setMcodeMiniMaxSource(source: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeSetMinimaxModelSource(serverId, source)
}

export async function revealMcodeProviderApiKey(
  providerID: string,
  keyID?: string,
  serverId?: string,
): Promise<string> {
  assertMcode(serverId)
  const res = await nativeRevealModelProviderApiKey(serverId, { providerID, keyID })
  return typeof res.api_key === 'string' ? res.api_key : typeof res.apiKey === 'string' ? res.apiKey : ''
}

export async function createMcodeProvider(
  input: {
    name?: string
    baseURL: string
    apiKey: string
    apiFormat?: string
    models?: unknown[]
    saveAndUse?: boolean
    headers?: Record<string, string>
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeCreateUserModelProvider(serverId, input)
}

export async function updateMcodeProvider(
  input: {
    providerID: string
    name?: string
    baseURL?: string
    apiKey?: string
    apiFormat?: string
    enabled?: boolean
    models?: unknown[]
    saveAndUse?: boolean
    headers?: Record<string, string>
    removeHeaders?: string[]
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeUpdateUserModelProvider(serverId, input)
}

export async function deleteMcodeProvider(providerID: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeDeleteUserModelProvider(serverId, providerID)
}

export async function duplicateMcodeProvider(
  providerID: string,
  name?: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeDuplicateUserModelProvider(serverId, { providerID, name })
}

export async function testMcodeProvider(providerID: string, apiKey?: string, serverId?: string): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeTestUserModelProvider(serverId, { providerID, apiKey })
}

export async function testMcodeModel(
  providerID: string,
  modelID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeTestUserModel(serverId, { providerID, modelID })
}

export async function discoverMcodeProviderModels(providerID: string, serverId?: string): Promise<unknown[]> {
  assertMcode(serverId)
  const res = await nativeDiscoverUserModels(serverId, providerID)
  return Array.isArray(res.models) ? res.models : []
}

export async function updateMcodeModelParameters(
  input: {
    providerID: string
    modelID: string
    contextLimit: number
    maxOutputTokens: number
    expectedContextLimit: number
    expectedMaxOutputTokens: number
  },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeUpdateUserModelParameters(serverId, input)
}

export async function updateMcodeMiniMaxModelContext(
  input: { modelID: string; contextLimit: number; expectedContextLimit: number },
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeUpdateMinimaxModelContext(serverId, input)
}

export async function unrestMcodeProviderApiKey(
  providerID: string,
  keyID: string,
  serverId?: string,
): Promise<Record<string, unknown>> {
  assertMcode(serverId)
  return nativeUnrestUserModelApiKey(serverId, { providerID, keyID })
}
