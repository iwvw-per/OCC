import { describe, expect, it } from 'vitest'

import {
  buildAction,
  buildTrigger,
  canEdit,
  draftFromInfo,
  parseEvery,
  targetSessionOf,
  validateDraft,
} from './automationDraft'
import type { AutomationInfo } from '../../types/domain/automation'

function info(over: Partial<AutomationInfo> = {}): AutomationInfo {
  return {
    id: 'aut_1',
    name: 'task',
    projectID: 'proj_1',
    sessionID: 'ses_creator',
    directory: '/opt/code/OCC',
    trigger: { type: 'every', every: '1 hours' },
    tz: 'UTC',
    action: { type: 'prompt', prompt: 'hello', to: { session: 'ses_target' } },
    status: 'active',
    runCount: 0,
    time: { created: 0, updated: 0 },
    ...over,
  }
}

describe('parseEvery', () => {
  it('parses amount and pluralized unit', () => {
    expect(parseEvery('90 seconds')).toEqual({ amount: '90', unit: 'seconds' })
    expect(parseEvery('1 hours')).toEqual({ amount: '1', unit: 'hours' })
    expect(parseEvery('2 days')).toEqual({ amount: '2', unit: 'days' })
  })

  it('rejects unknown shapes', () => {
    expect(parseEvery('every hour')).toBeNull()
    expect(parseEvery('5 fortnights')).toBeNull()
  })
})

describe('draftFromInfo round-trip', () => {
  it('restores every + shell', () => {
    const draft = draftFromInfo(
      info({ trigger: { type: 'every', every: '90 seconds' }, action: { type: 'shell', command: 'npm run build' } }),
    )
    expect(draft).not.toBeNull()
    expect(draft).toMatchObject({ editId: 'aut_1', triggerType: 'every', everyAmount: '90', everyUnit: 'seconds', actionType: 'shell', command: 'npm run build' })
    expect(buildTrigger(draft!)).toEqual({ type: 'every', every: '90 seconds' })
    expect(buildAction(draft!)).toEqual({ type: 'shell', command: 'npm run build' })
  })

  it('restores cron + prompt and keeps the target session', () => {
    const item = info({ trigger: { type: 'cron', cron: '0 9 * * 1-5' }, action: { type: 'prompt', prompt: 'ping', to: { session: 'ses_target' } } })
    const draft = draftFromInfo(item)
    expect(draft).toMatchObject({ triggerType: 'cron', cron: '0 9 * * 1-5', actionType: 'prompt', prompt: 'ping' })
    expect(buildTrigger(draft!)).toEqual({ type: 'cron', cron: '0 9 * * 1-5' })
    expect(targetSessionOf(item)).toBe('ses_target')
  })

  it('restores at-trigger to the same instant (minute precision)', () => {
    const iso = '2026-12-01T11:10:00.000Z'
    const draft = draftFromInfo(info({ trigger: { type: 'at', at: iso }, action: { type: 'code', code: 'return 1' } }))
    expect(draft).toMatchObject({ triggerType: 'at', actionType: 'code', code: 'return 1' })
    const rebuilt = buildTrigger(draft!)
    expect(rebuilt.type).toBe('at')
    if (rebuilt.type === 'at') {
      expect(Math.abs(new Date(rebuilt.at).getTime() - new Date(iso).getTime())).toBeLessThan(60_000)
    }
  })
})

describe('editable exclusions', () => {
  it('cannot edit event-triggered automations', () => {
    const item = info({ trigger: { type: 'event', server: 'mcp', event: 'push' } })
    expect(draftFromInfo(item)).toBeNull()
    expect(canEdit(item)).toBe(false)
  })

  it('cannot edit prompt automations targeting a subagent', () => {
    const item = info({ action: { type: 'prompt', prompt: 'go', to: { subagent: 'build' } } })
    expect(draftFromInfo(item)).toBeNull()
    expect(canEdit(item)).toBe(false)
  })

  it('can edit a normal automation', () => {
    expect(canEdit(info())).toBe(true)
  })
})

describe('validateDraft', () => {
  const base = {
    name: 'task',
    triggerType: 'every' as const,
    at: '',
    everyAmount: '1',
    everyUnit: 'hours' as const,
    cron: '',
    actionType: 'shell' as const,
    prompt: '',
    command: 'echo hi',
    code: '',
    editId: null,
  }

  it('requires name, action and a session', () => {
    expect(validateDraft({ ...base, name: '' }, 'ses')).toMatch(/名称/)
    expect(validateDraft({ ...base, command: '' }, 'ses')).toMatch(/动作/)
    expect(validateDraft(base, '')).toMatch(/目标会话/)
  })

  it('enforces the minimum interval per action type', () => {
    expect(validateDraft({ ...base, everyAmount: '30', everyUnit: 'seconds' }, 'ses')).toMatch(/至少 1 分钟/)
    expect(validateDraft({ ...base, actionType: 'code', code: 'return 1', command: '', everyAmount: '10', everyUnit: 'seconds' }, 'ses')).toMatch(/至少 15 秒/)
  })

  it('accepts a valid draft', () => {
    expect(validateDraft(base, 'ses')).toBeNull()
  })
})