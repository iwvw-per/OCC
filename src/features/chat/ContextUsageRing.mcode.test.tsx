import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import i18n from '../../i18n'

const mcodeApi = vi.hoisted(() => ({
  getMcodeRuntimeConfig: vi.fn(),
  setMcodeRuntimeConfig: vi.fn(),
}))
const harness = vi.hoisted(() => ({
  getHarnessCapabilities: vi.fn(() => ({ configWrite: false })),
  getHarnessId: vi.fn(() => 'mcode'),
}))

vi.mock('../../api/mcodeAdmin', () => mcodeApi)
vi.mock('../../api/harness/registry', () => harness)
vi.mock('../../api/compactionConfig', () => ({
  loadCompactionConfig: vi.fn(),
  saveCompactionBuffer: vi.fn(),
  useCompactionConfig: () => ({
    buffer: undefined,
    auto: true,
    background: true,
    keepTokens: undefined,
    loaded: true,
    saving: false,
    error: null,
  }),
}))
vi.mock('../../hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../hooks')>()
  return {
    ...actual,
    useSessionStats: () => ({
      contextUsed: 100_000,
      contextLimit: 200_000,
      contextPercent: 50,
      contextEstimated: false,
      totalCost: 0,
      totalTokens: 100_000,
      inputTokens: 100_000,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      toolCalls: 0,
      messageCount: 1,
      turnCount: 1,
      durationMs: 0,
      avgTps: 0,
    }),
  }
})

const { ContextUsageRing } = await import('./ContextUsageRing')

describe('ContextUsageRing mcode threshold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    harness.getHarnessId.mockReturnValue('mcode')
    mcodeApi.getMcodeRuntimeConfig.mockResolvedValue({
      subagentMaxConcurrentPerSession: null,
      effectiveSubagentMaxConcurrentPerSession: 4,
      compactionTriggerAt: null,
    })
    mcodeApi.setMcodeRuntimeConfig.mockResolvedValue({
      subagentMaxConcurrentPerSession: null,
      effectiveSubagentMaxConcurrentPerSession: 4,
      compactionTriggerAt: 0.64,
    })
  })

  it('uses the mcode built-in trigger formula and saves edits through the bridge config route', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ContextUsageRing contextLimit={200_000} modelOutputLimit={32_000} serverId="mcode-server" onCompact={() => {}} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /上下文用量|Context Usage/ }))
    expect(await screen.findByText('159.6k (79.8%)')).toBeInTheDocument()
    expect(mcodeApi.getMcodeRuntimeConfig).toHaveBeenCalledWith('mcode-server')

    fireEvent.click(screen.getByRole('button', { name: '128.0k' }))
    await waitFor(() =>
      expect(mcodeApi.setMcodeRuntimeConfig).toHaveBeenCalledWith({ compactionTriggerAt: 0.64 }, 'mcode-server'),
    )
  })
})
