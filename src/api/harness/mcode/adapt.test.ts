import { describe, expect, it } from 'vitest'
import {
  adaptMcodeMessage,
  adaptMcodeToolState,
  adaptMcodeModels,
  adaptMcodeProviders,
  adaptMcodeSession,
  adaptMcodeFileEntries,
  adaptMcodeDiffs,
  adaptMcodePermissionRequests,
  adaptMcodeQuestionRequests,
  adaptMcodeSkills,
  adaptMcodePlugins,
  adaptMcodeMcpStatus,
  adaptMcodeProjects,
  adaptMcodeProjectSessions,
} from './adapt'

describe('adaptMcodeSession', () => {
  it('maps snake_case mcode session fields into ApiSession', () => {
    const session = adaptMcodeSession({
      session_id: 'mvs_1',
      agent_name: 'mavis',
      title: 'probe',
      workspace_dir: '/tmp/repo',
      created_at: 1000,
      updated_at: 2000,
      status: { status_type: 0 },
      model: { provider_id: 'minimax', model_id: 'MiniMax-M3' },
    })
    expect(session.id).toBe('mvs_1')
    expect(session.title).toBe('probe')
    expect(session.directory).toBe('/tmp/repo')
    expect(session.agent).toBe('mavis')
    expect(session.time.created).toBe(1000)
    expect(session.time.updated).toBe(2000)
    expect((session.metadata as { mcode?: { agentName?: string } }).mcode?.agentName).toBe('mavis')
  })

  it('marks archived sessions with time.archived', () => {
    const session = adaptMcodeSession({ session_id: 'mvs_2', archived: true, created_at: 1, updated_at: 5 })
    expect(session.time.archived).toBe(5)
  })
})

describe('adaptMcodeMessage', () => {
  it('adapts assistant content, reasoning and tool calls', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_1',
        role: 'assistant',
        timestamp: 1234,
        msg_content: 'Hello from mock',
        thinking_content: 'think',
        thinking_duration_ms: 4,
        finish_reason: 'stop',
        usage: { input_tokens: 10, output_tokens: 20 },
        tool_calls: [
          {
            tool_name: 'bash',
            tool_call_id: 'call_1',
            tool_call_status: 2,
            tool_call_args: '{"cmd":"ls"}',
            tool_call_result_data: '{"ok":true}',
          },
        ],
      },
      'mvs_1',
    )
    expect(msg).not.toBeNull()
    expect(msg!.info.id).toBe('msg_1')
    expect(msg!.info.role).toBe('assistant')
    const types = msg!.parts.map(p => p.type)
    expect(types).toEqual(['reasoning', 'text', 'tool'])
    const tool = msg!.parts[2] as { state: { status: string; output?: string } }
    expect(tool.state.status).toBe('completed')
    expect(tool.state.output).toContain('ok')
  })

  it('normalizes mcode finish reasons so aborted replies are not hidden', () => {
    const aborted = adaptMcodeMessage(
      {
        msg_id: 'msg_aborted',
        role: 'assistant',
        timestamp: 1234,
        msg_content: '已经写出的部分回答',
        finish_reason: 'aborted',
      },
      'mvs_1',
    )
    expect(aborted?.info).toMatchObject({
      finish: 'error',
      error: { name: 'MessageAbortedError' },
    })

    const toolUse = adaptMcodeMessage(
      { msg_id: 'msg_tool', role: 'assistant', timestamp: 1234, msg_content: '', finish_reason: 'toolUse' },
      'mvs_1',
    )
    expect(toolUse?.info).toMatchObject({ finish: 'tool-calls' })
  })

  it('adapts user message text and attachments', () => {
    const msg = adaptMcodeMessage(
      { msg_id: 'msg_u', role: 'user', timestamp: 10, msg_content: 'hi', attachments: [] },
      'mvs_1',
    )
    expect(msg!.parts).toHaveLength(1)
    expect((msg!.parts[0] as { text: string }).text).toBe('hi')
  })

  it('returns null for unknown roles', () => {
    expect(adaptMcodeMessage({ msg_id: 'x', role: 'system' }, 's')).toBeNull()
  })
})

describe('adaptMcodeModels / providers', () => {
  const raw = {
    models: [
      {
        provider_id: 'minimax',
        model_id: 'MiniMax-M3',
        display_name: 'MiniMax-M3',
        provider_name: 'MiniMax',
        context_limit: 512000,
        max_output_tokens: 128000,
        thinking_config: { mode: 'switchable', default_value: 'true' },
        supported_variants: ['', 'thinking'],
        modalities: { input: ['text', 'image', 'video'], output: ['text'] },
        effort_options: ['low', 'high'],
      },
    ],
  }

  it('maps model list fields', () => {
    const models = adaptMcodeModels(raw)
    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('MiniMax-M3')
    expect(models[0].contextLimit).toBe(512000)
    expect(models[0].supportsImages).toBe(true)
    expect(models[0].variants).toEqual(['low', 'high', 'none'])
  })

  it('groups models into provider entries', () => {
    const providers = adaptMcodeProviders(raw)
    expect(providers.providers).toHaveLength(1)
    const provider = providers.providers[0] as { id: string; models: Record<string, unknown> }
    expect(provider.id).toBe('minimax')
    expect(Object.keys(provider.models)).toEqual(['MiniMax-M3'])
  })
})


describe('mcode extended adapters', () => {
  it('adapts workspace file entries to absolute FileNode paths', () => {
    const nodes = adaptMcodeFileEntries(
      { entries: [{ name: 'src', path: 'src', type: 'directory' }, { name: 'README.md', path: 'README.md', type: 'file' }] },
      '/repo/',
      'docs',
    )
    expect(nodes[0]).toMatchObject({ path: 'docs/src', absolute: '/repo/docs/src', type: 'directory' })
    expect(nodes[1].absolute).toBe('/repo/docs/README.md')
  })

  it('adapts diff responses from session and git routes', () => {
    const diffs = adaptMcodeDiffs({
      file_changes: [{ file: 'a.ts', patch: '@@ -1 +1 @@\n-old\n+new\n+more', status: 'modified' }],
    })
    expect(diffs[0]).toMatchObject({ file: 'a.ts', additions: 2, deletions: 1, status: 'modified' })
  })

  it('maps permission requests and questionnaire steps', () => {
    const permissions = adaptMcodePermissionRequests({
      requests: [
        {
          requestId: 'p1',
          sessionId: 's1',
          toolName: 'bash',
          ruleContents: ['rm'],
          toolInput: JSON.stringify({ command: 'rm -rf build', description: '清理构建产物' }),
          toolDescription: '清理构建产物',
        },
      ],
    })
    expect(permissions[0]).toMatchObject({
      id: 'p1',
      sessionID: 's1',
      permission: 'bash',
      patterns: ['rm'],
      metadata: { command: 'rm -rf build', description: '清理构建产物' },
    })

    const questions = adaptMcodeQuestionRequests({
      requests: [
        {
          id: 'q1',
          requester: { sessionId: 's1', toolCallId: 'call_1' },
          tool: { message_id: 'msg_1', call_id: 'call_1' },
          title: 'Pick',
          schemaVersion: 2,
          steps: [
            {
              id: 'env',
              header: 'Env',
              question: 'Which env?',
              selectionMode: 'multiple',
              allowOther: true,
              options: [
                { id: 'opt_prod', label: 'prod', description: 'production' },
                { id: 'opt_dev', label: 'dev' },
              ],
            },
          ],
        },
      ],
    })
    expect(questions[0].id).toBe('q1')
    expect(questions[0].sessionID).toBe('s1')
    expect((questions[0] as Record<string, unknown>).tool).toEqual({ messageID: 'msg_1', callID: 'call_1' })
    expect(questions[0].questions[0]).toMatchObject({
      fieldKey: 'env',
      fieldType: 'multiselect',
      multiple: true,
    })
  })

  it('uses mcode auto-generated command description as tool title', () => {
    const state = adaptMcodeToolState(
      {
        tool_name: 'bash',
        tool_call_status: 2,
        tool_call_args: JSON.stringify({
          command: 'git status --short',
          description: '查看未提交的改动',
        }),
        tool_call_result_data: JSON.stringify({ content: [{ type: 'text', text: ' M a.ts' }] }),
      },
      { created: 1000, completed: 1339 },
    )
    expect(state).toMatchObject({ title: '查看未提交的改动', status: 'completed' })
    expect((state as { output?: string }).output).toBe(' M a.ts')
  })

  it('normalizes mcode ask_user tool input and answers into the OCC question shape', () => {
    const state = adaptMcodeToolState(
      {
        tool_name: 'ask_user',
        tool_call_status: 2,
        tool_call_args: JSON.stringify({
          title: 'Pick',
          steps: [
            {
              id: 'env',
              header: 'Env',
              question: 'Which env?',
              selectionMode: 'multiple',
              options: [
                { id: 'opt_prod', label: 'prod', description: 'production' },
                { id: 'opt_dev', label: 'dev' },
              ],
            },
          ],
        }),
        tool_call_result_data: JSON.stringify({
          content: [{ type: 'text', text: 'done' }],
          details: {
            answers: [{ stepId: 'env', selectedOptionIds: ['opt_dev', 'opt_prod'], selectedOther: false }],
          },
        }),
      },
      { created: 1000 },
    )
    expect((state.input as Record<string, unknown>).questions).toEqual([
      {
        question: 'Which env?',
        header: 'Env',
        options: [
          { label: 'prod', description: 'production' },
          { label: 'dev', description: '' },
        ],
        multiple: true,
      },
    ])
    const stateRecord = state as unknown as { metadata?: Record<string, unknown> }
    expect((stateRecord.metadata?.answers)).toEqual([['dev', 'prod']])
  })

  it('adapts skills, plugins, mcp status and projects', () => {
    const skills = adaptMcodeSkills({ skills: [{ name: 's1', description: 'd', location_uri: 'files:///x' }] })
    expect(skills[0]).toMatchObject({ id: 's1', name: 's1', location: 'files:///x' })

    const plugins = adaptMcodePlugins(
      { plugins: [{ name: 'p1', version: '1.0.0', enabled: true }] },
      { plugins: [] },
    )
    expect(plugins[0]).toMatchObject({ id: 'p1', state: { status: 'active' } })

    const mcp = adaptMcodeMcpStatus({ servers: [{ name: 'm1', enabled: true }] }, { servers: [] })
    expect(mcp).toEqual({ m1: { status: 'connected' } })

    const projects = adaptMcodeProjects({ projects: [{ project: { key: 'ws:/repo', workspace_dir: '/repo', display_name: 'repo' } }] })
    expect(projects[0]).toMatchObject({ id: 'ws:/repo', worktree: '/repo', name: 'repo' })

    const sessions = adaptMcodeProjectSessions({
      projects: [{ sessions: [{ session: { session_id: 's1', title: 't', workspace_dir: '/repo' } }] }],
    })
    expect(sessions[0].id).toBe('s1')
  })
})

describe('mcode project/status/path normalization', () => {
  it('uses explicit projectKey, then derives workspace project key from directory', () => {
    const explicit = adaptMcodeSession(
      { session_id: 's1', workspace_dir: 'E:/Code/OCC', status: { status_type: 0 } },
      'workspace:E:\\Code\\OCC',
    )
    expect(explicit.projectID).toBe('workspace:E:\\Code\\OCC')

    const derived = adaptMcodeSession({ session_id: 's2', workspace_dir: 'E:/Code/参考', status: { status_type: 0 } })
    expect(derived.projectID).toBe('workspace:E:\\Code\\参考')

    const empty = adaptMcodeSession({ session_id: 's3', workspace_dir: '' })
    expect(empty.projectID).toBe('mcode-workspace')
  })

  it('normalizes string and object session status forms', () => {
    expect(adaptMcodeSession({ session_id: 's1', status: 'error', updated_at: 2, created_at: 1 }).outcome).toBe('failed')
    expect(adaptMcodeSession({ session_id: 's2', status: 'aborted', updated_at: 2, created_at: 1 }).outcome).toBe('interrupted')
    expect(adaptMcodeSession({ session_id: 's3', status: { type: 'running' }, updated_at: 2, created_at: 1 }).time.idle).toBeUndefined()
    expect(adaptMcodeSession({ session_id: 's4', status: 'idle', updated_at: 2, created_at: 1 }).outcome).toBe('succeeded')
  })

  it('joins Windows file tree absolute paths with backslashes', () => {
    const entries = adaptMcodeFileEntries(
      [{ name: '.github', path: '.github', type: 'directory' }, { name: 'README.md', path: 'docs/README.md', type: 'file' }],
      'E:\\Code\\OCC/',
    )
    expect(entries[0]?.absolute).toBe('E:\\Code\\OCC\\.github')
    expect(entries[1]?.absolute).toBe('E:\\Code\\OCC\\docs\\README.md')
    expect(entries[1]?.name).toBe('README.md')
  })
})
