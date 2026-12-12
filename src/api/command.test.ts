// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeSkill, findSkillId, getCommands } from './command'

const { listMock, promptMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  promptMock: vi.fn(),
}))

let skillList: unknown[] = []

vi.mock('../store/serverStore', () => ({
  serverStore: {
    getActiveServerId: () => 'test-server',
  },
}))

vi.mock('./skill', () => ({
  getSkills: async () => skillList,
}))

vi.mock('./sdkV2', () => ({
  getV2Client: () => ({
    session: {
      prompt: promptMock,
      command: vi.fn(),
    },
  }),
}))

vi.mock('./v2NativeCommand', () => ({
  nativeListCommands: async () => {
    const r = await listMock()
    return Array.isArray(r) ? r : (r?.data ?? [])
  },
}))

describe('getCommands', () => {
  beforeEach(() => {
    listMock.mockReset()
    promptMock.mockReset()
    skillList = []
  })

  it('marks frontend and api commands with stable sources', async () => {
    listMock.mockResolvedValue({ data: [{ name: 'review', description: 'Run project review' }] })

    const commands = await getCommands('/workspace/project')

    expect(commands).toEqual([
      { name: 'review', description: 'Run project review', source: 'api' },
      { name: 'new', description: 'Create a new chat session', source: 'frontend' },
      { name: 'compact', description: 'Compact session by summarizing conversation history', source: 'frontend' },
    ])
  })

  it('keeps API commands as api commands even if names overlap frontend commands', async () => {
    listMock.mockResolvedValue({ data: [{ name: 'compact', description: 'Native compact command' }] })

    const commands = await getCommands('/workspace/project-overlap')

    expect(commands).toEqual([
      { name: 'compact', description: 'Native compact command', source: 'api' },
      { name: 'new', description: 'Create a new chat session', source: 'frontend' },
    ])
  })

  it('用 skill.id(而不是含空格的 name)合并 slash skill', async () => {
    listMock.mockResolvedValue({ data: [{ name: 'init', description: 'Init project' }] })
    skillList = [
      // name 含空格;v2 里 id 才是可激活的 token
      { id: 'deepsearch', name: 'Deep Search', description: 'Deep research' },
      { id: 'prototype', name: 'Prototype', description: 'Build a throwaway prototype' },
      { id: 'init', name: 'init', description: 'clash with api command name' },
    ]

    const commands = await getCommands('/workspace/v2-project')

    expect(commands).toContainEqual({
      name: 'deepsearch',
      description: 'Deep research',
      source: 'skill',
      skillId: 'deepsearch',
    })
    expect(commands).toContainEqual({
      name: 'prototype',
      description: 'Build a throwaway prototype',
      source: 'skill',
      skillId: 'prototype',
    })
    // 与 command 重名的 skill(id === 'init')被去重,命令仍归 api
    expect(commands.filter(c => c.name === 'init')).toHaveLength(1)
    expect(commands.find(c => c.name === 'init')?.source).toBe('api')
    // 不应再把含空格的展示名当 token
    expect(commands.some(c => c.name === 'Deep Search')).toBe(false)
  })

  it('丢弃没有 id 的 skill,避免显示点了没反应的条目', async () => {
    listMock.mockResolvedValue({ data: [] })
    skillList = [{ name: 'no-id-skill', description: 'cannot be activated' }]

    const commands = await getCommands('/workspace/no-id')

    expect(commands.some(c => c.name === 'no-id-skill')).toBe(false)
  })
})

describe('findSkillId', () => {
  beforeEach(() => {
    listMock.mockReset()
    skillList = []
  })

  it('按 id 命中技能', async () => {
    skillList = [{ id: 'deepsearch', name: 'Deep Search' }]
    await expect(findSkillId('deepsearch', '/skill-test-a')).resolves.toBe('deepsearch')
  })

  it('不会把展示名当成 id', async () => {
    skillList = [{ id: 'deepsearch', name: 'Deep Search' }]
    await expect(findSkillId('Deep Search', '/skill-test-b')).resolves.toBeNull()
  })

  it('不存在时返回 null', async () => {
    skillList = [{ id: 'prototype', name: 'Prototype' }]
    await expect(findSkillId('review', '/skill-test-c')).resolves.toBeNull()
  })
})

describe('executeSkill', () => {
  beforeEach(() => {
    promptMock.mockReset()
  })

  it('通过 prompt 的 skills 附件激活技能,而不是 session.command', async () => {
    await executeSkill('session-1', 'deepsearch', '/deepsearch 量子计算')

    expect(promptMock).toHaveBeenCalledWith({
      sessionID: 'session-1',
      text: '/deepsearch 量子计算',
      skills: [{ id: 'deepsearch' }],
    })
  })
})