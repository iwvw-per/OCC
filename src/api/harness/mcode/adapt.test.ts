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

  it('maps real mcode attachment shape (meta/local file_path + asset_id) to file part', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_att',
        role: 'user',
        timestamp: 10,
        msg_content: '看看截图',
        attachments: [
          {
            meta: { attachment_type: 1, file_name: 'shot.png', mime_type: 'image/png', size_bytes: 1234 },
            local: { asset_id: 'asset_1', file_path: 'C:\\tmp\\shot.png' },
            cloud: {},
          },
        ],
      },
      'mvs_1',
    )
    expect(msg).not.toBeNull()
    const file = msg!.parts.find(part => part.type === 'file') as unknown as {
      id: string
      filename: string
      mime: string
      url: string
      source?: { path?: string }
    }
    expect(file).toMatchObject({
      id: 'asset_1',
      filename: 'shot.png',
      mime: 'image/png',
      url: 'C:\\tmp\\shot.png',
      source: { path: 'C:\\tmp\\shot.png' },
    })
  })

  it('preserves source_message_id, actions and context_usage.components', () => {
    const assistant = adaptMcodeMessage(
      {
        msg_id: 'msg_meta',
        role: 'assistant',
        msg_type: 2,
        timestamp: 1234,
        msg_content: '完成',
        finish_reason: 'stop',
        source_message_id: 'queue_abc',
        actions: { fork: true, rewind: false },
        usage: { input_tokens: 10, output_tokens: 20 },
        raw_json: JSON.stringify({
          context_usage: {
            context_window_tokens: 200000,
            components: [
              { name: 'system', tokens: 1200 },
              { name: 'messages', tokens: 800 },
            ],
          },
        }),
      },
      'mvs_1',
    )
    expect(assistant?.info).toMatchObject({
      sourceMessageId: 'queue_abc',
      mcodeActions: { fork: true, rewind: false },
      contextWindow: 200000,
      mcodeContextUsage: {
        contextWindowTokens: 200000,
        components: [
          { name: 'system', tokens: 1200 },
          { name: 'messages', tokens: 800 },
        ],
      },
    })

    const user = adaptMcodeMessage(
      {
        msg_id: 'msg_queue',
        role: 'user',
        msg_type: 1,
        timestamp: 10,
        msg_content: '排队消息',
        source: 'api',
        source_message_id: 'queue_1',
        actions: { fork: false, rewind: true },
      },
      'mvs_1',
    )
    expect(user?.info).toMatchObject({
      sourceMessageId: 'queue_1',
      mcodeActions: { fork: false, rewind: true },
    })
  })

  it('falls back to data_url and cloud/att url when file_path is absent', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_fallback',
        role: 'user',
        timestamp: 10,
        msg_content: '附件',
        attachments: [
          {
            meta: { file_name: 'inline.png', mime_type: 'image/png' },
            local: { asset_id: 'asset_inline', data_url: 'data:image/png;base64,AAAA' },
          },
          {
            meta: { file_name: 'cloud.png', mime_type: 'image/png' },
            local: { asset_id: 'asset_cloud' },
            cloud: { url: 'https://example.com/cloud.png' },
          },
          {
            name: 'legacy.png',
            mime: 'image/png',
            url: 'https://example.com/legacy.png',
          },
        ],
      },
      'mvs_1',
    )
    const files = msg!.parts.filter(part => part.type === 'file') as unknown as Array<{
      id: string
      url: string
    }>
    expect(files.map(file => file.url)).toEqual([
      'data:image/png;base64,AAAA',
      'https://example.com/cloud.png',
      'https://example.com/legacy.png',
    ])
  })

  it('turns msg_type=3 events into hidden synthetic carrier messages', () => {
    const runtime = adaptMcodeMessage(
      {
        msg_id: 'evt_turn_1_runtime_warning_1',
        msg_type: 3,
        timestamp: 1500,
        msg_content: JSON.stringify({ eventType: 'runtime.warning', message: '上下文接近上限' }),
      },
      'mvs_1',
    )
    expect(runtime?.info).toMatchObject({
      id: 'evt_turn_1_runtime_warning_1',
      role: 'assistant',
      syntheticSource: 'mcode.runtime-warning',
      syntheticMeta: { eventType: 'runtime.warning', message: '上下文接近上限' },
    })
    expect(runtime?.parts).toEqual([
      expect.objectContaining({ type: 'text', synthetic: true, text: '上下文接近上限' }),
    ])

    const subagent = adaptMcodeMessage(
      {
        msg_id: 'evt_turn_1_subagent_lifecycle_1',
        msg_type: 3,
        timestamp: 1600,
        msg_content: JSON.stringify({
          eventType: 'subagent.lifecycle',
          message: '子代理已完成',
          task_id: 'bg_1',
          child_session_id: 'sub_1',
        }),
      },
      'mvs_1',
    )
    expect(subagent?.info).toMatchObject({
      syntheticSource: 'mcode.subagent-lifecycle',
      syntheticMeta: { taskId: 'bg_1', childSessionId: 'sub_1' },
    })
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

  it('normalizes Windows backslash/trailing-slash nested file tree paths without duplicating parent', () => {
    const workspaceRelative = adaptMcodeFileEntries(
      [
        { name: 'components', path: 'src\\components\\', type: 'directory' },
        { name: 'button.tsx', path: 'src\\components\\button.tsx', type: 'file' },
      ],
      'E:\\Code\\OCC\\',
      'src\\',
    )
    expect(workspaceRelative.map(node => node.path)).toEqual([
      'src/components',
      'src/components/button.tsx',
    ])
    expect(workspaceRelative[0]).toMatchObject({
      name: 'components',
      path: 'src/components',
      absolute: 'E:\\Code\\OCC\\src\\components',
      type: 'directory',
    })

    const childRelative = adaptMcodeFileEntries(
      [{ name: 'ui', path: 'ui\\', type: 'directory' }],
      'E:\\Code\\OCC',
      'src/components',
    )
    expect(childRelative[0]).toMatchObject({
      path: 'src/components/ui',
      absolute: 'E:\\Code\\OCC\\src\\components\\ui',
      type: 'directory',
    })
  })
})

describe('阶段0：mcode Normalizer 快速修复', () => {
  const runCodeParent = {
    tool_name: 'run_code',
    tool_call_id: 'call_parent',
    tool_call_status: 2,
    tool_call_args: '{"code":"const r = await tools.read({ path: \\"a.ts\\" })"}',
    tool_call_result_data:
      '{"content":[{"type":"text","text":"{\\"ok\\":true}"}],"details":{"ptc":{"version":1,"child_calls":[{"child_tool_call_id":"call_child","parent_tool_call_id":"call_parent","tool_name":"read","status":"completed"}]}}}',
  }

  it('drops successful run_code wrapper but keeps its real inner tool call', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_ptc',
        role: 'assistant',
        timestamp: 1000,
        finish_reason: 'toolUse',
        tool_calls: [
          runCodeParent,
          {
            tool_name: 'read',
            tool_call_id: 'call_child',
            tool_call_status: 2,
            tool_call_args: '{"path":"a.ts"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"1→const a = 1"}],"details":{"textFile":{"path":"/repo/a.ts","numLines":1}}}',
          },
        ],
      },
      'mvs_1',
    )
    const toolParts = msg!.parts.filter(p => p.type === 'tool') as Array<{ id: string; tool: string; state: { status: string; metadata?: Record<string, unknown> } }>
    expect(toolParts.map(t => t.id)).toEqual(['call_child'])
    expect(toolParts.map(t => t.tool)).toEqual(['read'])
    expect(toolParts[0].state.metadata?.filepath).toBe('/repo/a.ts')
  })

  it('keeps a failed run_code wrapper with no inner calls (pure calculation/error)', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_ptc_fail',
        role: 'assistant',
        timestamp: 1000,
        finish_reason: 'toolUse',
        tool_calls: [
          {
            tool_name: 'run_code',
            tool_call_id: 'call_fail',
            tool_call_status: 3,
            tool_call_args: '{"code":"return 1"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"<ptc_error code=\\"invalid_code\\">bad</ptc_error>"}],"details":{"ptc":{"child_calls":[]},"is_error":true}}',
          },
        ],
      },
      'mvs_1',
    )
    const toolParts = msg!.parts.filter(p => p.type === 'tool') as Array<{ id: string; state: { status: string; error?: string } }>
    expect(toolParts.map(t => t.id)).toEqual(['call_fail'])
    expect(toolParts[0].state.status).toBe('error')
  })

  it('flattens mcode details into state.metadata (diff, exit, sub_session_id, timing)', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_details',
        role: 'assistant',
        timestamp: 1000,
        finish_reason: 'toolUse',
        tool_calls: [
          {
            tool_name: 'edit',
            tool_call_id: 'call_edit',
            tool_call_status: 2,
            tool_call_args: '{"file_path":"a.ts","old_string":"a","new_string":"b"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"Successfully replaced 1 block(s) in a.ts."}],"details":{"diff":"@@ -1 +1 @@\\n-a\\n+b","timing":{"commandTimerStartedAt":900}}}',
          },
          {
            tool_name: 'bash',
            tool_call_id: 'call_bash',
            tool_call_status: 2,
            tool_call_args: '{"command":"ls","description":"list"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"a.ts"}],"details":{"execution":{"status":"succeeded","exitCode":0},"timing":{"commandTimerStartedAt":950}}}',
          },
          {
            tool_name: 'task',
            tool_call_id: 'call_task',
            tool_call_status: 2,
            tool_call_args: '{"agent_name":"explore","description":"check"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"<task_background task_id=\\"bg_1\\" session_id=\\"mvs_child\\">started</task_background>"}],"details":{"status":"started","task_id":"bg_1","sub_session_id":"mvs_child"}}',
          },
        ],
      },
      'mvs_1',
    )
    const tools = msg!.parts.filter(p => p.type === 'tool') as Array<{ id: string; state: { metadata?: Record<string, unknown>; time?: { start?: number } } }>
    const byId = Object.fromEntries(tools.map(t => [t.id, t.state]))
    expect(byId.call_edit.metadata?.diff).toContain('-a')
    expect(byId.call_bash.metadata?.exit).toBe(0)
    expect(byId.call_task.metadata?.sessionId).toBe('mvs_child')
    expect(byId.call_task.metadata?.taskId).toBe('bg_1')
    expect(byId.call_task.metadata?.background).toBe(true)
    expect(byId.call_edit.time?.start).toBe(900)
    expect(byId.call_bash.time?.start).toBe(950)
  })

  it('strips injected hook blocks from tool output without touching literal source text in a separate block', () => {
    const msg = adaptMcodeMessage(
      {
        msg_id: 'msg_hook',
        role: 'assistant',
        timestamp: 1000,
        finish_reason: 'toolUse',
        tool_calls: [
          {
            tool_name: 'write',
            tool_call_id: 'call_write',
            tool_call_status: 2,
            tool_call_args: '{"path":"a.ts","content":"x"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"Successfully wrote 1 bytes to a.ts"},{"type":"text","text":"<plugin-hook-context>\\n<system-reminder>x</system-reminder>\\n</plugin-hook-context>"}],"details":{}}',
          },
          {
            tool_name: 'read',
            tool_call_id: 'call_read',
            tool_call_status: 2,
            tool_call_args: '{"path":"doc.md"}',
            tool_call_result_data:
              '{"content":[{"type":"text","text":"file mentions <system-reminder> literally"}],"details":{}}',
          },
        ],
      },
      'mvs_1',
    )
    const tools = msg!.parts.filter(p => p.type === 'tool') as Array<{ id: string; state: { output?: string } }>
    const byId = Object.fromEntries(tools.map(t => [t.id, t.state.output ?? '']))
    expect(byId.call_write).toBe('Successfully wrote 1 bytes to a.ts')
    expect(byId.call_write).not.toContain('plugin-hook-context')
    // 真实文件内容（块内并非以注入标签开头）必须原样保留
    expect(byId.call_read).toContain('literally')
  })

  it('marks mcode background-task role=user receipt with mcodeSource/mcodeOrigin and does not treat it as human input', () => {
    const raw = {
      msg_id: 'msg-user-v1-bg',
      role: 'user',
      msg_type: 1,
      timestamp: 1000,
      msg_content: 'Background task “x”: succeeded.',
      source: 'background-task',
      origin_json: JSON.stringify({
        kind: 'background-task-terminal',
        taskIds: ['bg_1'],
        tasks: [{ taskId: 'bg_1', name: 'x', status: 'succeeded' }],
        continuedFromTurnId: 'turn_prev',
        observedTerminalCount: 1,
      }),
    }
    const msg = adaptMcodeMessage(raw, 'mvs_1')
    const info = msg!.info as { mcodeSource?: string; mcodeOrigin?: Record<string, unknown> }
    expect(info.mcodeSource).toBe('background-task')
    expect(info.mcodeOrigin?.continuedFromTurnId).toBe('turn_prev')
    expect((info.mcodeOrigin?.tasks as Array<{ status: string }>)[0]?.status).toBe('succeeded')
    // 人类用户消息不带 mcodeSource=background-task
    const human = adaptMcodeMessage({ msg_id: 'msg-user-v1-ok', role: 'user', msg_content: 'hi', source: 'api' }, 'mvs_1')
    expect((human!.info as { mcodeSource?: string }).mcodeSource).toBe('api')
  })
  it('preserves turn_id and thread-goal trigger metadata so multi-turn replies split', () => {
    const goal = adaptMcodeMessage(
      {
        msg_id: 'msg-goal-user',
        role: 'user',
        msg_type: 1,
        timestamp: 1000,
        msg_content: '完成所有任务',
        source: 'thread-goal',
        turn_id: 'turn_1',
      },
      'mvs_1',
    )
    const goalInfo = goal!.info as {
      triggerKind?: string
      triggerPlacement?: string
      turnId?: string
      mcodeSource?: string
    }
    expect(goalInfo.triggerKind).toBe('goal')
    expect(goalInfo.triggerPlacement).toBe('user')
    expect(goalInfo.turnId).toBe('turn_1')
    expect(goalInfo.mcodeSource).toBe('thread-goal')

    const reply = adaptMcodeMessage(
      {
        msg_id: 'msg-goal-reply',
        role: 'assistant',
        msg_type: 2,
        timestamp: 2000,
        msg_content: '已完成',
        source: 'thread-goal',
        turn_id: 'turn_2',
        finish_reason: 'stop',
      },
      'mvs_1',
    )
    const replyInfo = reply!.info as { turnId?: string; mcodeSource?: string; triggerKind?: string }
    expect(replyInfo.turnId).toBe('turn_2')
    expect(replyInfo.mcodeSource).toBe('thread-goal')
    // 助手回复自身不应被标成触发消息（否则会被当成用户侧指令渲染）
    expect(replyInfo.triggerKind).toBeUndefined()
  })

})
