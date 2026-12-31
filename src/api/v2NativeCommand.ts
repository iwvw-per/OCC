// ============================================
// 兼容层：Command / Skill 访问委托给 harness 适配器
// ============================================

import { getHarness } from './harness/registry'
import type { SkillList } from '../types/domain/skill'

export interface DomainCommandItem {
  name: string
  description?: string
}

export async function nativeListCommands(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<DomainCommandItem[]> {
  return getHarness(serverId).command.listCommands(serverId, input)
}

export async function nativeListSkills(
  serverId: string | undefined,
  input: { directory?: string },
): Promise<SkillList> {
  return getHarness(serverId).command.listSkills(serverId, input)
}
