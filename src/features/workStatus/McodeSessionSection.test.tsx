import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkStatusMcodeSessionSection } from './WorkStatusSections'

const sessionApi = vi.hoisted(() => ({
  getSessionPeekContext: vi.fn(),
  listSessionInputSummaries: vi.fn(),
  listSessionSources: vi.fn(),
}))
const harness = vi.hoisted(() => ({
  getHarnessId: vi.fn(() => 'mcode'),
}))

vi.mock('../../api/session', () => sessionApi)
vi.mock('../../api/harness/registry', () => harness)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('WorkStatusMcodeSessionSection', () => {
  beforeEach(() => {
    harness.getHarnessId.mockReturnValue('mcode')
    sessionApi.getSessionPeekContext.mockReset().mockResolvedValue({ context: 'current context summary' })
    sessionApi.listSessionInputSummaries.mockReset().mockResolvedValue({
      summaries: [{ user_input: '请检查测试', assistant_response: '已修复' }],
    })
    sessionApi.listSessionSources.mockReset().mockResolvedValue({
      source_count: 2,
      sourced_turn_count: 1,
    })
  })

  it('loads and renders peek context, input summaries and source counts for mcode', async () => {
    render(
      <WorkStatusMcodeSessionSection
        sessionId="local::ses_1"
        serverId="local"
        contextLimit={0}
        onScrollToMessage={() => {}}
      />,
    )
    expect(await screen.findByText('请检查测试')).toBeTruthy()
    expect(screen.getByText('current context summary')).toBeTruthy()
    expect(screen.getByText('1')).toBeTruthy()
    await waitFor(() =>
      expect(sessionApi.listSessionInputSummaries).toHaveBeenCalledWith('local::ses_1', { limit: 5 }, 'local'),
    )
  })

  it('renders nothing for non-mcode servers', () => {
    harness.getHarnessId.mockReturnValue('opencode')
    const { container } = render(
      <WorkStatusMcodeSessionSection
        sessionId="local::ses_1"
        serverId="local"
        contextLimit={0}
        onScrollToMessage={() => {}}
      />,
    )
    expect(container.textContent).toBe('')
    expect(sessionApi.getSessionPeekContext).not.toHaveBeenCalled()
  })
})
