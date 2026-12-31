import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { McodeModelAccessSection } from './McodeModelAccessSection'

const api = vi.hoisted(() => ({
  listMcodeModelAccess: vi.fn(),
  probeMcodeDomain: vi.fn(),
}))
vi.mock('../../../api/mcodeAdmin', () => api)
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))

describe('McodeModelAccessSection', () => {
  beforeEach(() => {
    api.listMcodeModelAccess.mockReset().mockResolvedValue({ providers: [{}, {}], packages: [{}] })
    api.probeMcodeDomain.mockReset()
      .mockResolvedValueOnce({ domain: 'channel', available: false, status: 404, reason: 'RUNTIME_UNSUPPORTED' })
      .mockResolvedValueOnce({ domain: 'drive', available: false, status: 502, reason: 'AUTH_REQUIRED' })
      .mockResolvedValueOnce({ domain: 'bunny', available: true })
  })

  it('renders access summary and domain degradation labels', async () => {
    render(<McodeModelAccessSection serverId="mcode-server" />)
    expect(await screen.findByText('mcodeModelAccess.summary')).toBeTruthy()
    expect(screen.getByText('mcodeModelAccess.runtimeUnsupported')).toBeTruthy()
    expect(screen.getByText('mcodeModelAccess.authRequired')).toBeTruthy()
  })

  it('shows unavailable state when model access reports an error payload', async () => {
    api.listMcodeModelAccess.mockResolvedValue({ error: 'MODEL_ACCESS_UNSUPPORTED_ON_LEGACY_HOST' })
    api.probeMcodeDomain.mockResolvedValue({ domain: 'channel', available: false, reason: 'RUNTIME_UNSUPPORTED' })
    render(<McodeModelAccessSection serverId="mcode-server" />)
    expect(await screen.findByText('mcodeModelAccess.unavailable')).toBeTruthy()
  })
})
