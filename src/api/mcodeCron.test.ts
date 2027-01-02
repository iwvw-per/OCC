import { describe, expect, it } from 'vitest'
import {
  adaptMcodeCronDefinition,
  buildMcodeCronCreateBody,
  everyToCronExpression,
} from './mcodeCron'

describe('mcodeCron mapping', () => {
  it('converts simple intervals to cron expressions', () => {
    expect(everyToCronExpression('15 minutes')).toBe('*/15 * * * *')
    expect(everyToCronExpression('2 hours')).toBe('0 */2 * * *')
    expect(everyToCronExpression('3 days')).toBe('0 0 */3 * *')
    expect(everyToCronExpression('30 seconds')).toBeNull()
    expect(everyToCronExpression('1.5 hours')).toBeNull()
  })

  it('builds cron definition bodies from OCC automation input', () => {
    expect(
      buildMcodeCronCreateBody({
        name: 'daily review',
        sessionID: 'srv::ses_1',
        directory: '/repo',
        trigger: { type: 'cron', cron: '0 9 * * 1-5', tz: 'Asia/Shanghai' },
        action: { type: 'prompt', prompt: 'review changes' },
      }),
    ).toEqual({
      name: 'daily review',
      agent_name: 'mavis',
      schedule: { kind: 'recurring', expression: '0 9 * * 1-5', timezone: 'Asia/Shanghai' },
      prompt: 'review changes',
      enabled: true,
      session_target: { mode: 'sessionId', session_id: 'ses_1' },
      project: '/repo',
    })
    expect(() =>
      buildMcodeCronCreateBody({
        name: 'bad',
        trigger: { type: 'cron', cron: '* * * * *' },
        action: { type: 'shell', command: 'ls' },
      }),
    ).toThrow('prompt actions only')
  })

  it('adapts cron definitions to OCC AutomationInfo', () => {
    expect(
      adaptMcodeCronDefinition({
        cron_id: 'c1',
        name: 'daily',
        agent_name: 'mavis',
        schedule: { kind: 'recurring', expression: '0 9 * * *', timezone: 'Asia/Shanghai' },
        enabled: false,
        prompt: 'check inbox',
        session_target: { mode: 'sessionId', session_id: 'ses_9' },
        project: '/repo',
        next_run_at_ms: 123456,
        created_at_ms: 100,
        updated_at_ms: 200,
      }),
    ).toMatchObject({
      id: 'c1',
      name: 'daily',
      sessionID: 'ses_9',
      directory: '/repo',
      trigger: { type: 'cron', cron: '0 9 * * *', tz: 'Asia/Shanghai' },
      action: { type: 'prompt', prompt: 'check inbox', to: { session: 'ses_9' } },
      status: 'paused',
      nextDueAt: 123456,
      time: { created: 100, updated: 200 },
    })
    const once = adaptMcodeCronDefinition({
      cronId: 'c2',
      name: 'once',
      schedule: { kind: 'once', runAtMs: 1_700_000_000_000 },
      sessionTarget: { mode: 'new' },
      prompt: 'run',
    })
    expect(once?.trigger).toMatchObject({ type: 'at' })
    expect(once?.action).toMatchObject({ type: 'prompt', to: { subagent: 'mavis' } })
  })
})
