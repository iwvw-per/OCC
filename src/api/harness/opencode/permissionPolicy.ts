// ============================================
// OpenCode 权限管理器适配
// ============================================
//
// OpenCode 的全局权限规则保存在全局配置文档的 `permission` 字段（v1 形状：
// `{ tool: 'allow' | { pattern: 'ask' } }`，也允许直接用字符串表示全局动作）。
// 这里按 harness 读写该字段，使同一服务器下所有会话共享同一套规则。

import { nativeGetConfigEntries, nativeReloadLocations, nativeWriteFile } from './config'
import type {
  HarnessPermissionAction,
  HarnessPermissionPolicy,
  HarnessPermissionRule,
  HarnessPermissionRuleInput,
} from '../types'

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asAction(value: unknown): HarnessPermissionAction | undefined {
  return value === 'allow' || value === 'deny' || value === 'ask' ? value : undefined
}

function ruleId(action: string, tool: string, pattern?: string): string {
  return JSON.stringify({ action, tool, pattern: pattern ?? '' })
}

function adaptPermissionConfig(permission: unknown): HarnessPermissionRule[] {
  if (typeof permission === 'string') {
    const action = asAction(permission)
    return action ? [{ id: ruleId(action, '*'), action, tool: '*', matcherKind: 'tool' }] : []
  }
  if (!isRecord(permission)) return []
  const rules: HarnessPermissionRule[] = []
  for (const [tool, value] of Object.entries(permission)) {
    if (typeof value === 'string') {
      const action = asAction(value)
      if (action) rules.push({ id: ruleId(action, tool), action, tool, matcherKind: 'tool' })
      continue
    }
    if (!isRecord(value)) continue
    for (const [pattern, rawAction] of Object.entries(value)) {
      const action = asAction(rawAction)
      if (!action) continue
      rules.push({
        id: ruleId(action, tool, pattern),
        action,
        tool,
        pattern,
        matcherKind: 'pattern',
      })
    }
  }
  return rules
}

function normalizePermissionObject(permission: unknown): JsonRecord {
  if (typeof permission === 'string') {
    const action = asAction(permission)
    return action ? { '*': action } : {}
  }
  if (!isRecord(permission)) return {}
  return { ...permission }
}

async function readGlobalPermission(serverId: string | undefined): Promise<{
  path: string
  info: JsonRecord
  permission: JsonRecord
} | null> {
  const entries = await nativeGetConfigEntries(serverId, {})
  const documents = entries.filter(entry => entry.type === 'document' && entry.path)
  const target = documents.at(-1)
  if (!target?.path) return null
  const info = { ...target.info }
  return {
    path: target.path,
    info,
    permission: normalizePermissionObject(info.permission),
  }
}

async function writeGlobalPermission(
  serverId: string | undefined,
  path: string,
  info: JsonRecord,
  permission: JsonRecord,
): Promise<void> {
  // 替换而不是深合并 permission：删除的 key 必须真正从文档里消失。
  const next = { ...info, permission }
  await nativeWriteFile(serverId, { path, content: `${JSON.stringify(next, null, 2)}\n` })
  await nativeReloadLocations(serverId)
}

export async function opencodeGetPermissionPolicy(
  serverId: string | undefined,
): Promise<HarnessPermissionPolicy> {
  const doc = await readGlobalPermission(serverId)
  if (!doc) return { modeEditable: false, rules: [] }
  return {
    modeEditable: false,
    rules: adaptPermissionConfig(doc.info.permission),
  }
}

export async function opencodeAddPermissionRule(
  serverId: string | undefined,
  input: HarnessPermissionRuleInput,
): Promise<void> {
  const tool = input.tool.trim()
  if (!tool) throw new Error('Permission rule requires a tool name')
  const doc = await readGlobalPermission(serverId)
  if (!doc) throw new Error('No writable config document found')
  const { path, info, permission } = doc
  const pattern = input.pattern?.trim() ?? ''
  if (!pattern) {
    const existing = permission[tool]
    if (isRecord(existing)) {
      permission[tool] = { ...existing, '*': input.action }
    } else {
      permission[tool] = input.action
    }
  } else {
    const existing = permission[tool]
    const map: Record<string, unknown> =
      typeof existing === 'string' ? { '*': existing } : isRecord(existing) ? { ...existing } : {}
    map[pattern] = input.action
    permission[tool] = map
  }
  await writeGlobalPermission(serverId, path, info, permission)
}

export async function opencodeRemovePermissionRule(
  serverId: string | undefined,
  rule: HarnessPermissionRule,
): Promise<void> {
  const doc = await readGlobalPermission(serverId)
  if (!doc) throw new Error('No writable config document found')
  const { path, info, permission } = doc
  const pattern = rule.pattern?.trim() ?? ''
  if (!pattern || rule.matcherKind === 'tool') {
    const existing = permission[rule.tool]
    if (isRecord(existing)) {
      delete existing['*']
      const keys = Object.keys(existing)
      if (keys.length === 0) delete permission[rule.tool]
      else if (keys.length === 1 && keys[0] === '*') {
        const only = asAction(existing['*'])
        if (only) permission[rule.tool] = only
      }
    } else {
      delete permission[rule.tool]
    }
  } else {
    const existing = permission[rule.tool]
    if (isRecord(existing)) {
      delete existing[pattern]
      const keys = Object.keys(existing)
      if (keys.length === 0) delete permission[rule.tool]
      else if (keys.length === 1 && keys[0] === '*') {
        const only = asAction(existing['*'])
        if (only) permission[rule.tool] = only
      }
    }
  }
  await writeGlobalPermission(serverId, path, info, permission)
}
