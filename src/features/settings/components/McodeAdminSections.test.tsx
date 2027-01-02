import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { McodeAgentsSection } from './McodeAgentsSection'
import { McodeSkillEvolveSection } from './McodeSkillEvolveSection'
import { McodeHooksSection } from './McodeHooksSection'
import { McodeProjectsSection } from './McodeProjectsSection'
import { McodePreferencesSection } from './McodePreferencesSection'

const api = vi.hoisted(() => ({
  listMcodeAgents: vi.fn(),
  createMcodeAgent: vi.fn(),
  deleteMcodeAgent: vi.fn(),
  listMcodeSkillEvolveProposals: vi.fn(),
  getMcodeSkillEvolveUsage: vi.fn(),
  cancelMcodeSkillEvolveProposal: vi.fn(),
  markMcodeSkillEvolveProposalActed: vi.fn(),
  listMcodeHooks: vi.fn(),
  createMcodeHook: vi.fn(),
  deleteMcodeHook: vi.fn(),
  setMcodeHookEnabled: vi.fn(),
  queryMcodeProjectSidebar: vi.fn(),
  moveMcodeProjectSidebar: vi.fn(),
  setMcodeProjectFlag: vi.fn(),
  getMcodeRuntimeConfig: vi.fn(),
  setMcodeRuntimeConfig: vi.fn(),
}))

vi.mock('../../../api/mcodeAdmin', () => api)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('McodeAgentsSection', () => {
  beforeEach(() => {
    api.listMcodeAgents.mockReset().mockResolvedValue([
      { name: 'mavis', displayName: 'Mavis', description: 'default' },
    ])
    api.createMcodeAgent.mockReset().mockResolvedValue({})
    api.deleteMcodeAgent.mockReset().mockResolvedValue({})
  })

  it('lists agents and creates/deletes through mcodeAdmin API', async () => {
    render(<McodeAgentsSection serverId="mcode-server" />)
    expect(await screen.findByText('Mavis')).toBeTruthy()

    fireEvent.click(screen.getByText('mcodeAgents.add'))
    fireEvent.change(screen.getByPlaceholderText('coder'), { target: { value: 'reviewer' } })
    fireEvent.click(screen.getByText('mcodeAgents.save'))
    await waitFor(() =>
      expect(api.createMcodeAgent).toHaveBeenCalledWith(
        { name: 'reviewer', displayName: undefined, systemPrompt: undefined },
        'mcode-server',
      ),
    )

    const row = screen.getByTestId('mcode-agent-mavis')
    const deleteBtn = Array.from(row.querySelectorAll('button')).find(
      el => el.getAttribute('aria-label') === 'mcodeAgents.delete',
    )!
    fireEvent.click(deleteBtn)
    await waitFor(() => expect(api.deleteMcodeAgent).toHaveBeenCalledWith('mavis', 'mcode-server'))
  })
})

describe('McodeSkillEvolveSection', () => {
  beforeEach(() => {
    api.listMcodeSkillEvolveProposals.mockReset().mockResolvedValue({
      proposals: [{ proposal_id: 'p1', title: '改进测试技能', status: 'pending', skill_ref: 's1' }],
    })
    api.getMcodeSkillEvolveUsage.mockReset().mockResolvedValue({ usage: { a: 1 } })
    api.cancelMcodeSkillEvolveProposal.mockReset().mockResolvedValue({})
    api.markMcodeSkillEvolveProposalActed.mockReset().mockResolvedValue({})
  })

  it('lists proposals and supports mark acted / cancel', async () => {
    render(<McodeSkillEvolveSection serverId="mcode-server" />)
    expect(await screen.findByText('改进测试技能')).toBeTruthy()

    fireEvent.click(screen.getByText('mcodeSkillEvolve.markActed'))
    await waitFor(() =>
      expect(api.markMcodeSkillEvolveProposalActed).toHaveBeenCalledWith(
        { proposalID: 'p1', skillRef: 's1' },
        'mcode-server',
      ),
    )

    fireEvent.click(screen.getByText('mcodeSkillEvolve.cancel'))
    await waitFor(() =>
      expect(api.cancelMcodeSkillEvolveProposal).toHaveBeenCalledWith(
        { proposalID: 'p1' },
        'mcode-server',
      ),
    )
  })
})


describe('McodeHooksSection', () => {
  beforeEach(() => {
    api.listMcodeHooks.mockReset().mockResolvedValue({
      config: { revision: 'r1' },
      hooks: [
        {
          hook_id: 'h1',
          enabled: true,
          definition: { name: 'Timeline', event: 'UserPromptSubmit', command: 'node hook.mjs' },
        },
      ],
    })
    api.createMcodeHook.mockReset().mockResolvedValue({})
    api.deleteMcodeHook.mockReset().mockResolvedValue({})
    api.setMcodeHookEnabled.mockReset().mockResolvedValue({})
  })

  it('lists hooks and toggles/deletes/creates with revision', async () => {
    render(<McodeHooksSection serverId="mcode-server" />)
    expect(await screen.findByText('Timeline')).toBeTruthy()

    fireEvent.click(screen.getByText('mcodeHooks.disable'))
    await waitFor(() =>
      expect(api.setMcodeHookEnabled).toHaveBeenCalledWith(
        { hookID: 'h1', scope: '1', projectDir: undefined, enabled: false, expectedRevision: 'r1' },
        'mcode-server',
      ),
    )

    const row = screen.getByTestId('mcode-hook-h1')
    const deleteBtn = Array.from(row.querySelectorAll('button')).find(
      el => el.getAttribute('aria-label') === 'mcodeHooks.delete',
    )!
    fireEvent.click(deleteBtn)
    await waitFor(() =>
      expect(api.deleteMcodeHook).toHaveBeenCalledWith(
        { hookID: 'h1', scope: '1', projectDir: undefined, expectedRevision: 'r1' },
        'mcode-server',
      ),
    )

    fireEvent.click(screen.getByText('mcodeHooks.add'))
    fireEvent.change(screen.getByPlaceholderText('node /path/to/hook.mjs'), {
      target: { value: 'node new.mjs' },
    })
    fireEvent.click(screen.getByText('mcodeHooks.save'))
    await waitFor(() =>
      expect(api.createMcodeHook).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: '1',
          expectedRevision: 'r1',
          definition: expect.objectContaining({ event: 'UserPromptSubmit', command: 'node new.mjs' }),
        }),
        'mcode-server',
      ),
    )
  })
})


describe('McodeProjectsSection', () => {
  beforeEach(() => {
    api.queryMcodeProjectSidebar.mockReset().mockResolvedValue({
      projects: [{ id: 'p1', name: 'OCC', worktree: '/opt/code/OCC' }],
      fallback: true,
    })
  })

  it('normalizes sidebar groups response', async () => {
    api.queryMcodeProjectSidebar.mockResolvedValue({
      groups: [{ project: { key: 'default', display_name: 'No project selected', workspace_dir: '' }, entries: [] }],
    })
    render(<McodeProjectsSection serverId="mcode-server" />)
    expect(await screen.findByText('No project selected')).toBeTruthy()
    expect(screen.queryByTestId('mcode-projects-fallback')).toBeNull()
  })

  it('renders fallback projects and warning badge', async () => {
    render(<McodeProjectsSection serverId="mcode-server" />)
    expect(await screen.findByText('OCC')).toBeTruthy()
    expect(screen.getByTestId('mcode-projects-fallback')).toBeTruthy()
    expect(screen.getByText('/opt/code/OCC')).toBeTruthy()
  })
})


describe('McodeProjectsSection sorting guards', () => {
  beforeEach(() => {
    api.moveMcodeProjectSidebar.mockReset().mockResolvedValue({})
    api.setMcodeProjectFlag.mockReset().mockResolvedValue({})
  })

  it('disables move when adjacent project is default non-workspace', async () => {
    api.queryMcodeProjectSidebar.mockReset().mockResolvedValue({
      groups: [
        { project: { key: 'default', display_name: 'Default', workspace_dir: '' } },
        { project: { key: 'workspace:/tmp/a', display_name: 'A', workspace_dir: '/tmp/a' } },
      ],
    })
    render(<McodeProjectsSection serverId="mcode-server" />)
    expect(await screen.findByText('A')).toBeTruthy()
    const upButtons = screen.getAllByRole('button', { name: '↑' })
    const downButtons = screen.getAllByRole('button', { name: '↓' })
    expect(upButtons[0]).toBeDisabled()
    expect(downButtons[0]).toBeDisabled()
    expect(upButtons[1]).toBeDisabled()
    expect(downButtons[1]).toBeDisabled()
  })

  it('enables move when both adjacent projects are workspace projects', async () => {
    api.queryMcodeProjectSidebar.mockReset().mockResolvedValue({
      groups: [
        { project: { key: 'workspace:/tmp/a', display_name: 'A', workspace_dir: '/tmp/a' } },
        { project: { key: 'workspace:/tmp/b', display_name: 'B', workspace_dir: '/tmp/b' } },
      ],
    })
    render(<McodeProjectsSection serverId="mcode-server" />)
    expect(await screen.findByText('B')).toBeTruthy()
    const downButtons = screen.getAllByRole('button', { name: '↓' })
    fireEvent.click(downButtons[0])
    await waitFor(() =>
      expect(api.moveMcodeProjectSidebar).toHaveBeenCalledWith(
        {
          project: { key: 'workspace:/tmp/a', workspace_dir: '/tmp/a' },
          after: { key: 'workspace:/tmp/b', workspace_dir: '/tmp/b' },
        },
        'mcode-server',
      ),
    )
  })
})

describe('McodePreferencesSection', () => {
  beforeEach(() => {
    api.getMcodeRuntimeConfig.mockReset().mockResolvedValue({
      configPath: '/data/config.yaml',
      exists: true,
      subagentMaxConcurrentPerSession: null,
      effectiveSubagentMaxConcurrentPerSession: 4,
      compactionTriggerAt: 0.8,
    })
    api.setMcodeRuntimeConfig.mockReset().mockResolvedValue({
      configPath: '/data/config.yaml',
      exists: true,
      subagentMaxConcurrentPerSession: 8,
      effectiveSubagentMaxConcurrentPerSession: 8,
      compactionTriggerAt: 0.75,
    })
  })

  it('loads runtime config and saves subagent limit / compaction trigger', async () => {
    render(<McodePreferencesSection serverId="mcode-server" />)
    const limitInput = await screen.findByTestId('mcode-preferences-subagent-limit')
    expect((limitInput as HTMLInputElement).value).toBe('')
    const triggerInput = screen.getByTestId('mcode-preferences-compaction-trigger') as HTMLInputElement
    expect(triggerInput.value).toBe('80%')
    expect(screen.getByTestId('mcode-preferences-path')).toBeTruthy()

    fireEvent.change(limitInput, { target: { value: '8' } })
    fireEvent.change(triggerInput, { target: { value: '75%' } })
    fireEvent.click(screen.getByTestId('mcode-preferences-save'))
    await waitFor(() =>
      expect(api.setMcodeRuntimeConfig).toHaveBeenCalledWith(
        { subagentMaxConcurrentPerSession: 8, compactionTriggerAt: 0.75 },
        'mcode-server',
      ),
    )
    expect(await screen.findByTestId('mcode-preferences-saved')).toBeTruthy()
  })

  it('shows validation errors without calling the API', async () => {
    render(<McodePreferencesSection serverId="mcode-server" />)
    const limitInput = await screen.findByTestId('mcode-preferences-subagent-limit')
    fireEvent.change(limitInput, { target: { value: '0' } })
    fireEvent.click(screen.getByTestId('mcode-preferences-save'))
    expect(await screen.findByText('mcodePreferences.subagentLimitInvalid')).toBeTruthy()
    expect(api.setMcodeRuntimeConfig).not.toHaveBeenCalled()
  })
})

