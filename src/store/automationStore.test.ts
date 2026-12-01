import { beforeEach, describe, expect, it, vi } from 'vitest'

// ============================================
// automationStore — 缓存、状态迁移与写操作
// ============================================

const { MockAutomationRequestError } = vi.hoisted(() => {
  class MockAutomationRequestError extends Error {
    readonly status: number
    readonly unsupported: boolean
    constructor(message: string, status: number) {
      super(message)
      this.name = 'AutomationRequestError'
      this.status = status
      this.unsupported = status === 403 || status === 404 || status === 405
    }
  }
  return { MockAutomationRequestError }
})

vi.mock('../api/automation', () => ({
  AutomationRequestError: MockAutomationRequestError,
  listAutomations: vi.fn(),
  createAutomation: vi.fn(),
  pauseAutomation: vi.fn(),
  resumeAutomation: vi.fn(),
  deleteAutomation: vi.fn(),
}))

import { automationStore } from './automationStore'
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  pauseAutomation,
} from '../api/automation'
import type { AutomationInfo } from '../types/domain/automation'

const info = (over: Partial<AutomationInfo> = {}): AutomationInfo => ({
  id: 'aut_1',
  name: 'nightly',
  projectID: 'p1',
  directory: '/repo',
  trigger: { type: 'every', every: '1 hour' },
  tz: 'UTC',
  action: { type: 'prompt', prompt: 'go', to: { session: 'ses_1' } },
  status: 'active',
  runCount: 0,
  time: { created: 0, updated: 0 },
  ...over,
})

const listMock = vi.mocked(listAutomations)
const createMock = vi.mocked(createAutomation)
const pauseMock = vi.mocked(pauseAutomation)
const deleteMock = vi.mocked(deleteAutomation)

beforeEach(() => {
  vi.clearAllMocks()
  automationStore.reset()
})

describe('refresh', () => {
  it('loads items and marks ready', async () => {
    listMock.mockResolvedValue([info()])
    await automationStore.refresh('local')
    const state = automationStore.get('local')
    expect(state.status).toBe('ready')
    expect(state.items).toHaveLength(1)
  })

  it('degrades to unsupported on 403 without dropping cached items', async () => {
    listMock.mockResolvedValue([info()])
    await automationStore.refresh('local')
    listMock.mockRejectedValue(new MockAutomationRequestError('disabled', 403))
    await automationStore.refresh('local')
    const state = automationStore.get('local')
    expect(state.status).toBe('unsupported')
    expect(state.items).toHaveLength(1)
  })

  it('records a normal error otherwise', async () => {
    listMock.mockRejectedValue(new Error('boom'))
    await automationStore.refresh('local')
    expect(automationStore.get('local').status).toBe('error')
    expect(automationStore.get('local').error).toBe('boom')
  })

  it('dedupes concurrent refreshes for one server', async () => {
    listMock.mockResolvedValue([])
    await Promise.all([automationStore.refresh('local'), automationStore.refresh('local')])
    expect(listMock).toHaveBeenCalledTimes(1)
  })

  it('keeps servers isolated', async () => {
    listMock.mockResolvedValue([])
    await automationStore.refresh('local')
    expect(automationStore.get('remote').status).toBe('idle')
  })
})

describe('write operations', () => {
  it('create inserts the returned automation', async () => {
    createMock.mockResolvedValue(info({ id: 'aut_new', name: 'new' }))
    await automationStore.create('local', {
      name: 'new',
      trigger: { type: 'every', every: '1 hour' },
      action: { type: 'shell', command: 'echo hi' },
    })
    expect(automationStore.get('local').items.map(i => i.id)).toEqual(['aut_new'])
  })

  it('pause updates the matching automation in place', async () => {
    listMock.mockResolvedValue([info()])
    await automationStore.refresh('local')
    pauseMock.mockResolvedValue(info({ status: 'paused' }))
    await automationStore.pause('local', 'aut_1')
    expect(automationStore.get('local').items[0].status).toBe('paused')
  })

  it('remove drops the automation', async () => {
    listMock.mockResolvedValue([info()])
    await automationStore.refresh('local')
    deleteMock.mockResolvedValue(undefined)
    await automationStore.remove('local', 'aut_1')
    expect(automationStore.get('local').items).toEqual([])
  })
})