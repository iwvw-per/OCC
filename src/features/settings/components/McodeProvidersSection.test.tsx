import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { McodeProvidersSection } from './McodeProvidersSection'

const api = vi.hoisted(() => ({
  listMcodeModelProviders: vi.fn(),
  getMcodeMiniMaxApiKeyStatus: vi.fn(),
  testMcodeProvider: vi.fn(),
  updateMcodeProvider: vi.fn(),
  deleteMcodeProvider: vi.fn(),
  createMcodeProvider: vi.fn(),
}))

vi.mock('../../../api/modelProviders', () => api)
const refreshModelsMock = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../hooks/useModels', () => ({ refreshModels: refreshModelsMock }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const PROVIDERS = [
  {
    providerID: 'minimax',
    name: 'MiniMax',
    source: 'provider',
    kind: 'minimax-managed',
    enabled: true,
    baseURL: 'https://code.minimax.cn/v1',
    maskedApiKey: '****',
    models: [{ model_id: 'M4' }],
  },
  {
    providerID: 'custom:dsukhub',
    name: 'DsukHub',
    source: 'custom_provider',
    kind: 'custom',
    enabled: true,
    baseURL: 'https://dsukhub.com/v1',
    apiFormat: 'openai-completions',
    maskedApiKey: 'sk-a****C2re',
    models: [{ model_id: 'm1' }, { model_id: 'm2' }],
  },
]

describe('McodeProvidersSection', () => {
  beforeEach(() => {
    api.listMcodeModelProviders.mockReset().mockResolvedValue(PROVIDERS)
    api.getMcodeMiniMaxApiKeyStatus.mockReset().mockResolvedValue({ valid: true })
    api.testMcodeProvider.mockReset().mockResolvedValue({ ok: true })
    api.updateMcodeProvider.mockReset().mockResolvedValue({})
    api.deleteMcodeProvider.mockReset().mockResolvedValue({})
    api.createMcodeProvider.mockReset().mockResolvedValue({})
    refreshModelsMock.mockReset().mockResolvedValue(undefined)
  })

  it('lists providers and tests a provider on click', async () => {
    render(<McodeProvidersSection serverId="mcode-server" />)
    expect(await screen.findByText('DsukHub')).toBeTruthy()
    expect(screen.getAllByText(/minimax/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('mcodeProviders.keyConfigured').length).toBeGreaterThan(0)

    const customRow = screen.getByTestId('mcode-provider-custom:dsukhub')
    fireEvent.click(customRow.querySelector('button')!)
    await waitFor(() => expect(api.testMcodeProvider).toHaveBeenCalledWith('custom:dsukhub', undefined, 'mcode-server'))
  })

  it('deletes custom providers and creates a new provider from the form', async () => {
    render(<McodeProvidersSection serverId="mcode-server" />)
    const customRow = await screen.findByTestId('mcode-provider-custom:dsukhub')
    fireEvent.click(withinRow(customRow, 'mcodeProviders.delete'))
    await waitFor(() => expect(api.deleteMcodeProvider).toHaveBeenCalledWith('custom:dsukhub', 'mcode-server'))
    await waitFor(() => expect(refreshModelsMock).toHaveBeenCalledWith('mcode-server'))

    fireEvent.click(screen.getByText('mcodeProviders.add'))
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/v1'), {
      target: { value: 'https://api.example.com/v1' },
    })
    fireEvent.change(screen.getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(screen.getByText('mcodeProviders.save'))
    await waitFor(() =>
      expect(api.createMcodeProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          baseURL: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          apiFormat: 'openai-completions',
        }),
        'mcode-server',
      ),
    )
  })
})

function withinRow(row: HTMLElement, label: string): HTMLElement {
  const button = Array.from(row.querySelectorAll('button')).find(el => el.getAttribute('aria-label') === label)
  if (!button) throw new Error(`button ${label} not found`)
  return button
}
