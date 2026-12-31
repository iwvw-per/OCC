import { describe, expect, it } from 'vitest'
import { aggregateMcodeUsageStats } from './usageStats'

const projects = {
  projects: [
    { project: { key: 'workspace:/repo', workspace_dir: '/repo', workspace_roots: ['/repo'] } },
    { project: { key: 'default' } },
  ],
}

const sessions = [
  { session_id: 's1', workspace_dir: '/repo', created_at: 100, updated_at: 5000 },
  { session_id: 's2', workspace_dir: '/repo/sub', parent_session_id: 's1', created_at: 100, updated_at: 5000 },
  { session_id: 's3', workspace_dir: '/var/lib/mcode/sessions/x/workspace', created_at: 100, updated_at: 5000 },
]

const usageBySession = new Map<string, unknown>([
  [
    's1',
    {
      rows: [
        {
          ts: 1000,
          model: 'provider-a/model-1',
          input_tokens: 10,
          output_tokens: 5,
          reasoning_tokens: 2,
          cache_read_tokens: 100,
          cache_write_tokens: 1,
          cost_usd: 0.5,
          turn_id: 't1',
        },
        {
          ts: 2000,
          model: 'provider-a/model-1',
          input_tokens: 20,
          output_tokens: 10,
          cache_read_tokens: 200,
          cost_usd: 1,
          turn_id: 't1',
        },
        {
          ts: 9000,
          model: 'provider-b/model-2',
          input_tokens: 999,
          output_tokens: 999,
          turn_id: 't-other',
        },
      ],
    },
  ],
  [
    's2',
    {
      rows: [
        {
          ts: 3000,
          model: 'provider-b/model-2',
          input_tokens: 7,
          output_tokens: 3,
          cost_usd: 0.25,
          turn_id: 't2',
        },
      ],
    },
  ],
])

describe('aggregateMcodeUsageStats', () => {
  it('aggregates tokens, models, turns, activity and projects within range', () => {
    const stats = aggregateMcodeUsageStats(
      { sessions, projects, usageBySession },
      { from: 0, to: 5000, project: 'workspace:/repo', timezone: 'UTC', tools: 'none' },
    )
    expect(stats.sessions).toBe(1)
    expect(stats.subagents).toBe(1)
    expect(stats.steps).toBe(3)
    expect(stats.prompts).toBe(2)
    expect(stats.tokens).toEqual({ input: 37, output: 18, reasoning: 2, cache: { read: 300, write: 1 } })
    expect(stats.cost).toBeCloseTo(1.75)
    expect(stats.activeDays).toBe(1)
    expect(stats.activity).toEqual([{ date: '1970-01-01', steps: 3 }])
    expect(stats.models[0]).toMatchObject({
      model: { providerID: 'provider-a', id: 'model-1' },
      steps: 2,
      cost: 1.5,
    })
    expect(stats.models[1]).toMatchObject({
      model: { providerID: 'provider-b', id: 'model-2' },
      steps: 1,
      cost: 0.25,
    })
    expect(stats.tools).toEqual({ mode: 'none' })
  })

  it('filters by default project and keeps sessions without project mapping together', () => {
    const stats = aggregateMcodeUsageStats(
      { sessions, projects, usageBySession },
      { from: 0, to: 5000, project: 'default', timezone: 'UTC' },
    )
    // s2 位于 /repo/sub，仍然归属 workspace:/repo；s3 无 usage 行，故默认项目为空
    expect(stats.sessions).toBe(0)
  })

  it('collects tool usage totals and detail when requested', () => {
    const messagesBySession = new Map<string, unknown[]>([
      [
        's1',
        [
          {
            timestamp: 1000,
            tool_calls: [
              { tool_name: 'bash', tool_call_status: 2, tool_call_duration_ms: 100 },
              { tool_name: 'bash', tool_call_status: 3, tool_call_duration_ms: 300 },
              { tool_name: 'read', tool_call_status: 1 },
            ],
          },
          {
            timestamp: 9000,
            tool_calls: [{ tool_name: 'edit', tool_call_status: 2 }],
          },
        ],
      ],
    ])
    const stats = aggregateMcodeUsageStats(
      { sessions, projects, usageBySession, messagesBySession },
      { from: 0, to: 5000, project: 'workspace:/repo', timezone: 'UTC', tools: 'detail' },
    )
    expect(stats.tools.mode).toBe('detail')
    if (stats.tools.mode !== 'detail') return
    expect(stats.tools.totals).toEqual({ calls: 3, succeeded: 1, failed: 1, unfinished: 1 })
    expect(stats.tools.usage[0]).toMatchObject({
      name: 'bash',
      calls: 2,
      succeeded: 1,
      failed: 1,
      unfinished: 0,
      durationP50: 100,
    })
  })

  it('filters projects using workspace roots', () => {
    const nestedSessions = [
      { session_id: 's4', workspace_dir: '/repo/sub', created_at: 100, updated_at: 5000 },
    ]
    const nestedUsage = new Map<string, unknown>([
      ['s4', { rows: [{ ts: 1000, model: 'p/m', input_tokens: 1, turn_id: 't' }] }],
    ])
    const stats = aggregateMcodeUsageStats(
      { sessions: nestedSessions, projects, usageBySession: nestedUsage },
      { from: 0, to: 5000, project: 'workspace:/repo', timezone: 'UTC' },
    )
    expect(stats.sessions).toBe(1)
    expect(stats.steps).toBe(1)
  })
})
