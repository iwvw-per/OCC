import { describe, expect, it } from 'vitest'
import { normalizeMcpAuthStatuses, normalizeProjectMcpPreview } from './mcpProjectPreview'

describe('project MCP preview normalization', () => {
  it('normalizes server rows, approval and env vars', () => {
    expect(
      normalizeProjectMcpPreview({
        root: '/repo',
        path: '/repo/.mcp.json',
        digest: 'd1',
        servers: [
          {
            name: 'research',
            transport: 'http',
            target: 'https://mcp.example.com/mcp',
            status: 'pending_approval',
            approved: false,
            entry_digest: 'entry-1',
            referenced_env_vars: ['RESEARCH_KEY'],
          },
        ],
      }),
    ).toMatchObject({
      root: '/repo',
      path: '/repo/.mcp.json',
      digest: 'd1',
      servers: [
        {
          name: 'research',
          transport: 'http',
          target: 'https://mcp.example.com/mcp',
          status: 'pending_approval',
          approved: false,
          entryDigest: 'entry-1',
          referencedEnvVars: ['RESEARCH_KEY'],
        },
      ],
    })
  })

  it('normalizes auth statuses from array or wrapper', () => {
    expect(
      normalizeMcpAuthStatuses({ statuses: [{ name: 'github', status: 'authenticated' }] }),
    ).toEqual({ github: 'authenticated' })
    expect(normalizeMcpAuthStatuses([{ server_name: 'gitlab', auth_status: 'needs_auth' }])).toEqual({
      gitlab: 'needs_auth',
    })
  })
})
