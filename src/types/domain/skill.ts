import type { AppSkillsResponse } from '@opencode-ai/sdk/v2/client'

/**
 * 技能条目。
 *
 * `id` 是 v2 里**真正可以用来激活技能**的标识(见 `POST
 * /api/experimental/session/{sessionID}/skill` 的 `Skill.ID`),而 `name`
 * 只是展示名(可能含空格,例如 "Deep Search")。v1 形状的 AppSkillsResponse
 * 没有 id,这里补成可选字段;`adaptSkill` 会把服务端的 id 带过来。
 */
export type Skill = AppSkillsResponse[number] & { id?: string }

export type SkillList = Skill[]
