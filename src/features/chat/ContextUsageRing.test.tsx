import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import i18n from '../../i18n'

const saveCompactionBuffer = vi.fn()
const loadCompactionConfig = vi.fn()
let compactionState: Record<string, unknown> = {
  buffer: undefined,
  auto: true,
  background: true,
  keepTokens: undefined,
  loaded: true,
  saving: false,
  error: null,
}

vi.mock('../../api/compactionConfig', () => ({
  loadCompactionConfig: (...args: unknown[]) => loadCompactionConfig(...args),
  saveCompactionBuffer: (...args: unknown[]) => saveCompactionBuffer(...args),
  useCompactionConfig: () => compactionState,
}))

vi.mock('../../hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../hooks')>()
  return {
    ...actual,
    useSessionStats: () => ({
      contextUsed: 100_000,
      contextLimit: 1_000_000,
      contextPercent: 10,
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

function renderRing() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ContextUsageRing contextLimit={1_000_000} serverId="local" onCompact={() => {}} />
    </I18nextProvider>,
  )
}

async function openRing() {
  fireEvent.click(screen.getByRole('button', { name: /上下文用量|Context Usage/ }))
  await screen.findByLabelText(/预留窗口比例|Reserved window share/)
}

function zh(key: string) {
  return i18n.getFixedT('zh-CN', 'chat')(key)
}

describe('ContextUsageRing 压缩阈值调节', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    compactionState = {
      buffer: undefined,
      auto: true,
      background: true,
      keepTokens: undefined,
      loaded: true,
      saving: false,
      error: null,
    }
    saveCompactionBuffer.mockResolvedValue(undefined)
  })

  it('打开弹层显示默认触发线与预设按钮', async () => {
    renderRing()
    await openRing()
    expect(screen.getByText('850.0k')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '128.0k' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '256.0k' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '512.0k' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '768.0k' })).toBeInTheDocument()
    expect(loadCompactionConfig).toHaveBeenCalledWith('local')
  })

  it('点击 256K 预设保存对应 buffer', async () => {
    renderRing()
    await openRing()
    fireEvent.click(screen.getByRole('button', { name: '256.0k' }))
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith(744_000, 'local'))
  })

  it('点击 512K 预设保存对应 buffer', async () => {
    renderRing()
    await openRing()
    fireEvent.click(screen.getByRole('button', { name: '512.0k' }))
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith(488_000, 'local'))
  })

  it('自定义触发线可应用，非法值禁用', async () => {
    renderRing()
    await openRing()
    const input = screen.getByLabelText(zh('contextThreshold.customLabel'))
    fireEvent.change(input, { target: { value: '300000' } })
    fireEvent.click(screen.getByRole('button', { name: zh('contextThreshold.apply') }))
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith(700_000, 'local'))

    fireEvent.change(input, { target: { value: '2000000' } })
    expect(screen.getByRole('button', { name: zh('contextThreshold.apply') })).toBeDisabled()
  })

  it('滑块松手后保存百分比 buffer', async () => {
    renderRing()
    await openRing()
    const slider = screen.getByLabelText(zh('contextThreshold.sliderLabel'))
    fireEvent.change(slider, { target: { value: '20' } })
    fireEvent.pointerUp(slider)
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith('20%', 'local'))
  })

  it('未拖动滑块直接松手不写配置', async () => {
    renderRing()
    await openRing()
    const slider = screen.getByLabelText(zh('contextThreshold.sliderLabel'))
    fireEvent.pointerUp(slider)
    expect(saveCompactionBuffer).not.toHaveBeenCalled()
  })

  it('保存失败时在弹层内显示错误', async () => {
    saveCompactionBuffer.mockRejectedValueOnce(new Error('No writable config document found'))
    renderRing()
    await openRing()
    fireEvent.click(screen.getByRole('button', { name: '256.0k' }))
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith(744_000, 'local'))
  })

  it('已配置 buffer 时按该 buffer 计算触发线并可恢复默认', async () => {
    compactionState = { ...compactionState, buffer: 256_000 }
    renderRing()
    await openRing()
    expect(screen.getByText('744.0k')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: zh('contextThreshold.reset') }))
    await waitFor(() => expect(saveCompactionBuffer).toHaveBeenCalledWith(undefined, 'local'))
  })
})
