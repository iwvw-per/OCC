import { describe, expect, it } from 'vitest'
import { v2EventToGlobalEvent } from './events'
import { EventTypes } from '../../types/api/event'

function payloadOf(raw: unknown): { type: string; properties: Record<string, unknown> } | null {
  const g = v2EventToGlobalEvent(raw)
  return g ? (g.payload as { type: string; properties: Record<string, unknown> }) : null
}

describe('v2 event → GlobalEvent', () => {
  it('maps server.connected', () => {
    const p = payloadOf({ type: 'server.connected', data: {}, location: { directory: '/w' } })
    expect(p?.type).toBe(EventTypes.SERVER_CONNECTED)
  })

  it('maps session.created to v1 SESSION_CREATED with info', () => {
    const p = payloadOf({
      type: 'session.created',
      data: { sessionID: 'ses_1', title: 't' },
      location: { directory: '/w', subpath: '' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_CREATED)
    const info = p?.properties.info as { id: string; title: string; directory: string }
    expect(info.id).toBe('ses_1')
  })

  it('adapts session.created v2 shape: sessionID/location.directory → id/directory, event created → time', () => {
    const p = payloadOf({
      id: 'evt_1',
      created: 1792032110104,
      type: 'session.created',
      location: { directory: '/tmp/o/w' },
      data: { sessionID: 'ses_v2', slug: 'happy-panda', projectID: 'p', location: { directory: '/tmp/o/w' }, subpath: '' },
    })!
    const info = p.properties.info as {
      id: string
      directory: string
      parentID?: string
      version?: string
      time?: { created?: number; updated?: number }
    }
    expect(info.id).toBe('ses_v2')
    expect(info.directory).toBe('/tmp/o/w')
    expect(info.time?.created).toBe(1792032110104)
    expect(info.time?.updated).toBe(1792032110104)
  })

  it('adapts session.moved to SESSION_UPDATED using data.location; falls back to event location for metadata.updated', () => {
    const moved = payloadOf({
      id: 'evt_m',
      created: 1000,
      type: 'session.moved',
      location: { directory: '/a' },
      data: { sessionID: 's', location: { directory: '/b' } },
    })!
    expect(moved.type).toBe(EventTypes.SESSION_UPDATED)
    expect((moved.properties.info as { directory: string }).directory).toBe('/b')

    const meta = payloadOf({
      id: 'evt_meta',
      created: 2000,
      type: 'session.metadata.updated',
      location: { directory: '/a' },
      data: { sessionID: 's', metadata: { starred: true } },
    })!
    expect(meta.type).toBe(EventTypes.SESSION_UPDATED)
    expect((meta.properties.info as { id: string; directory: string }).id).toBe('s')
    expect((meta.properties.info as { directory: string }).directory).toBe('/a')
  })

  it('maps text.delta to MESSAGE_PART_DELTA (assistantMessageID + ordinal)', () => {
    const p = payloadOf({
      type: 'session.text.delta',
      data: { sessionID: 's', assistantMessageID: 'm', ordinal: 2, delta: 'hi' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_PART_DELTA)
    expect(p?.properties).toMatchObject({ sessionID: 's', messageID: 'm', partID: 'm-text-2', field: 'text', delta: 'hi' })
  })

  it('maps step.started to MESSAGE_UPDATED assistant skeleton', () => {
    const p = payloadOf({
      type: 'session.step.started',
      data: { sessionID: 's', assistantMessageID: 'm', agent: 'build' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_UPDATED)
    const info = p?.properties.info as { id: string; role: string; agent: string }
    expect(info?.id).toBe('m')
    expect(info?.role).toBe('assistant')
    expect(info?.agent).toBe('build')
  })

  it('step.started 用 data.started 作为 created（不是事件级 created）', () => {
    /**
     * 实测（本机 4096，4 份真实事件流）：`event.created - data.started` 稳定在
     * 1.3~2.7 秒，是事件入队/编码开销，不是模型开始时间。若用它当 created，
     * TTFT 与耗时会被系统性算小，且刷新后（快照路径读 part 级 time.created）
     * 同一条消息的数字会跳变。
     */
    const p = payloadOf({
      type: 'session.step.started',
      created: 1792863274494, // 事件入队时刻（偏晚 ~2s）
      data: { sessionID: 's', assistantMessageID: 'm', started: 1792863272000 },
      location: { directory: '/w' },
    })
    const info = p?.properties.info as { time: { created: number } }
    expect(info?.time.created).toBe(1792863272000)
  })

  it('step.started 缺 started 时回落到事件 created（老服务端兼容）', () => {
    const p = payloadOf({
      type: 'session.step.started',
      created: 1792863274494,
      data: { sessionID: 's', assistantMessageID: 'm' },
      location: { directory: '/w' },
    })
    const info = p?.properties.info as { time: { created: number } }
    expect(info?.time.created).toBe(1792863274494)
  })

  it('maps step.streamed to MESSAGE_UPDATED carrying time.streamed', () => {
    /**
     * 官方 tok/s 的分母是 `streamed - created`（opencode TUI 的
     * turnTokensPerSecond）。这个事件若不映射，前端永远拿不到 streamed，
     * 只能退回整条消息时长，速度会被 TTFT 与工具等待摊薄。
     */
    const p = payloadOf({
      type: 'session.step.streamed',
      created: 1792863274494,
      data: { sessionID: 's', assistantMessageID: 'm' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_UPDATED)
    const info = p?.properties.info as { id: string; role: string; time: { streamed?: number } }
    expect(info?.id).toBe('m')
    expect(info?.role).toBe('assistant')
    expect(info?.time.streamed).toBe(1792863274494)
    // 只带变更字段：不能把 created / completed / model 一起覆盖掉
    expect(info?.time as Record<string, unknown>).not.toHaveProperty('created')
    expect(info?.time as Record<string, unknown>).not.toHaveProperty('completed')
  })

  it('drops step.streamed without assistantMessageID', () => {
    const p = payloadOf({
      type: 'session.step.streamed',
      created: 1,
      data: { sessionID: 's' },
      location: { directory: '/w' },
    })
    expect(p).toBeNull()
  })

  it('maps session.renamed to SESSION_RENAMED with sessionID + title (not full session)', () => {
    const p = payloadOf({
      type: 'session.renamed',
      data: { sessionID: 'ses_1', title: '递归定义与示例' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_RENAMED)
    expect(p?.properties).toEqual({ sessionID: 'ses_1', title: '递归定义与示例' })
  })

  it('maps session.retry.scheduled to SESSION_RETRY_SCHEDULED with attempt/at/error', () => {
    /**
     * 回归：重试信息必须带全。
     *
     * 上游限流时实测有 24 秒完全没有任何内容事件（只有 retry.scheduled 与
     * step.started）。若前端只拿到 assistantMessageID，界面就无法说明「正在第
     * N 次重试、为什么」，用户看到的只是「卡住了、不流式」。
     */
    const p = payloadOf({
      type: 'session.retry.scheduled',
      data: { sessionID: 'ses_1', assistantMessageID: 'msg_old', attempt: 2, at: 1, error: { type: 'rate_limit', message: 'x' } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_RETRY_SCHEDULED)
    expect(p?.properties).toMatchObject({
      sessionID: 'ses_1',
      assistantMessageID: 'msg_old',
      attempt: 2,
      at: 1,
      error: { message: 'x' },
    })
  })

  it('maps execution.succeeded to SESSION_IDLE with the server event time', () => {
    const p = payloadOf({
      type: 'session.execution.succeeded',
      created: 1_700_000_123_456,
      data: { sessionID: 's' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_IDLE)
    expect(p?.properties.sessionID).toBe('s')
    // 完成时间必须取服务端事件时间：两端处理事件的本地时刻不同，
    // 用它做通知时间戳才能让「已读水位」跨端比较一致。
    expect(p?.properties.timestamp).toBe(1_700_000_123_456)
  })

  it('maps session.idle to SESSION_IDLE with the server event time', () => {
    const p = payloadOf({
      type: 'session.idle',
      created: 1_700_000_222_000,
      data: { sessionID: 's' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_IDLE)
    expect(p?.properties.timestamp).toBe(1_700_000_222_000)
  })

  it('carries the server event time on session.status idle', () => {
    const p = payloadOf({
      type: 'session.status',
      created: 1_700_000_333_000,
      data: { sessionID: 's', status: { type: 'idle' } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_STATUS)
    expect(p?.properties.timestamp).toBe(1_700_000_333_000)
  })

  it('maps execution.started to SESSION_STATUS busy (drives sidebar activity)', () => {
    const p = payloadOf({
      type: 'session.execution.started',
      data: { sessionID: 's' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_STATUS)
    expect((p?.properties.status as { type: string }).type).toBe('busy')
  })

  it('carries the compaction sizes so the context ring can drop', () => {
    const p = payloadOf({
      type: 'session.compaction.ended',
      created: 1_700_000_000_000,
      data: {
        sessionID: 's',
        reason: 'manual',
        text: 's'.repeat(5442),
        recent: 'r'.repeat(92_322),
        // 压缩前用量：绝不能当作压缩后的上下文
        tokens: { input: 342_383, output: 2443, reasoning: 0, cache: { read: 577_024, write: 0 } },
        cost: 0,
      },
      location: { directory: '/w' },
    })

    expect(p?.type).toBe(EventTypes.SESSION_COMPACTED)
    expect(p?.properties.summaryChars).toBe(5442)
    expect(p?.properties.recentChars).toBe(92_322)
  })

  it('maps a compaction part to SESSION_COMPACTED with its boundary', () => {
    // v2 的实时压缩信号走 message.part.updated + part.type === "compaction"
    const started = payloadOf({
      type: 'message.part.updated',
      created: 1,
      data: { part: { id: 'prt_1', sessionID: 's', messageID: 'msg_1', type: 'compaction', auto: false } },
      location: { directory: '/w' },
    })
    expect(started?.type).toBe(EventTypes.SESSION_COMPACTED)
    expect(started?.properties.status).toBe('started')
    // 压缩 part 的 started 必须带上压缩消息 id,否则与 session.compaction.started
    // 各生成一条 running 行(界面出现两条「正在压缩...」)
    expect(started?.properties.inputID).toBe('msg_1')

    const ended = payloadOf({
      type: 'message.part.updated',
      created: 2,
      data: {
        part: {
          id: 'prt_1',
          sessionID: 's',
          messageID: 'msg_1',
          type: 'compaction',
          auto: false,
          tail_start_id: 'msg_tail',
        },
      },
      location: { directory: '/w' },
    })
    expect(ended?.properties.status).toBe('completed')
    expect(ended?.properties.tailStartID).toBe('msg_tail')
  })

  it('ignores non-compaction parts on message.part.updated', () => {
    const p = payloadOf({
      type: 'message.part.updated',
      data: { part: { id: 'prt_1', sessionID: 's', messageID: 'msg_1', type: 'text' } },
      location: { directory: '/w' },
    })
    expect(p).toBeNull()
  })

  it('maps text.started to MESSAGE_PART_UPDATED text part', () => {
    const p = payloadOf({
      type: 'session.text.started',
      data: { sessionID: 's', assistantMessageID: 'm', ordinal: 0 },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_PART_UPDATED)
    const part = p?.properties.part as { id: string; messageID: string; type: string; text: string }
    expect(part?.id).toBe('m-text-0')
    expect(part?.messageID).toBe('m')
    expect(part?.type).toBe('text')
    expect(part?.text).toBe('')
  })

  it('maps permission.asked to flat permission properties', () => {
    const p = payloadOf({
      type: 'permission.asked',
      data: { id: 'p1', sessionID: 's', permission: 'bash', patterns: ['ls'] },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.PERMISSION_ASKED)
    expect(p?.properties).toMatchObject({ id: 'p1', sessionID: 's', permission: 'bash' })
    expect(p?.properties.request).toBeUndefined()
  })

  it('maps question.asked to flat QUESTION_ASKED', () => {
    const p = payloadOf({
      type: 'question.asked',
      data: { id: 'q1', sessionID: 's', questions: [{ header: 'H' }] },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.QUESTION_ASKED)
    expect(p?.properties.id).toBe('q1')
    expect(p?.properties.request).toBeUndefined()
  })

  it('maps form.created to flat QUESTION_ASKED', () => {
    const p = payloadOf({ type: 'form.created', data: { form: { id: 'f1' } }, location: { directory: '/w' } })
    expect(p?.type).toBe(EventTypes.QUESTION_ASKED)
    expect(p?.properties.id).toBe('f1')
  })

  it('converts OMO form fields into questions so InlineQuestion never sees undefined questions', () => {
    const p = payloadOf({
      type: 'form.created',
      data: {
        form: {
          id: 'f1',
          sessionID: 's',
          title: 'Pick env',
          fields: [
            { key: 'env', type: 'string', title: 'Environment', options: [{ value: 'prod', label: 'Production' }] },
            { key: 'debug', type: 'boolean', title: 'Enable debug' },
            { key: 'tags', type: 'multiselect', title: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
            { key: 'port', type: 'integer', title: 'Port' },
          ],
        },
      },
      location: { directory: '/w' },
    })
    const questions = p?.properties.questions as Array<Record<string, unknown>>
    expect(Array.isArray(questions)).toBe(true)
    expect(questions).toHaveLength(4)
    // string 字段：选项直取 value，带 custom 输入兜底
    expect(questions[0]).toMatchObject({ fieldKey: 'env', fieldType: 'string', options: [{ label: 'prod' }] })
    // boolean 字段：true/false 二选一
    expect(questions[1]).toMatchObject({ fieldKey: 'debug', fieldType: 'boolean', options: [{ label: 'true' }, { label: 'false' }] })
    // multiselect：multiple
    expect(questions[2]).toMatchObject({ fieldKey: 'tags', fieldType: 'multiselect', multiple: true })
    // integer：走 custom 文本输入
    expect(questions[3]).toMatchObject({ fieldKey: 'port', fieldType: 'integer', multiple: false })
  })

  it('keeps questions array intact when question.asked already carries it', () => {
    const p = payloadOf({
      type: 'question.asked',
      data: { id: 'q1', sessionID: 's', questions: [{ header: 'H' }] },
      location: { directory: '/w' },
    })
    expect((p?.properties.questions as unknown[]).length).toBe(1)
  })

  it('maps v2 permission.asked to v1 shape with tool.callID derived from source', () => {
    const p = payloadOf({
      type: 'permission.asked',
      data: {
        id: 'perm-1',
        sessionID: 's',
        action: 'bash',
        resources: ['/x'],
        source: { type: 'tool', messageID: 'm-1', id: 'call-1' },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.PERMISSION_ASKED)
    const props = p?.properties as Record<string, unknown>
    expect(props.permission).toBe('bash')
    expect((props.patterns as string[])).toEqual(['/x'])
    expect((props.tool as { callID: string }).callID).toBe('call-1')
    expect((props.tool as { messageID: string }).messageID).toBe('m-1')
  })

  it('maps tool.input.started to a pending tool part carrying the tool name', () => {
    const p = payloadOf({
      type: 'session.tool.input.started',
      data: { sessionID: 's', assistantMessageID: 'm', id: 'call_1', name: 'read' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_PART_UPDATED)
    const part = p?.properties.part as { callID: string; tool: string; state: { status: string } }
    expect(part?.callID).toBe('call_1')
    expect(part?.tool).toBe('read')
    expect(part?.state.status).toBe('pending')
  })

  it('maps tool.called to a running tool part with input', () => {
    const p = payloadOf({
      type: 'session.tool.called',
      data: { sessionID: 's', assistantMessageID: 'm', id: 'call_1', input: { path: '/x' } },
      location: { directory: '/w' },
    })
    const part = p?.properties.part as { callID: string; state: { status: string; input: unknown } }
    expect(part?.callID).toBe('call_1')
    expect(part?.state.status).toBe('running')
    expect(part?.state.input).toEqual({ path: '/x' })
  })

  it('maps tool.success content[] text blocks to settled output', () => {
    const p = payloadOf({
      type: 'session.tool.success',
      data: { sessionID: 's', assistantMessageID: 'm', id: 'call_1', content: [{ type: 'text', text: 'line1' }, { type: 'text', text: 'line2' }] },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_NEXT_TOOL_SUCCESS)
    expect(p?.properties.callID).toBe('call_1')
    expect(p?.properties.output).toBe('line1\nline2')
  })

  it('maps execution.interrupted to SESSION_IDLE so the session stops spinning', () => {
    const p = payloadOf({
      type: 'session.execution.interrupted',
      data: { sessionID: 's', reason: 'user' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_IDLE)
    expect(p?.properties.sessionID).toBe('s')
  })

  it('keeps the interrupt reason so the UI can tell "user stopped" from "server restarted"', () => {
    // v2 的 reason 取值：user | shutdown | superseded | inactivity
    // 用户主动点停止，和服务端重启把轮次打断，是两件不同的事。
    for (const reason of ['user', 'shutdown', 'superseded', 'inactivity']) {
      const p = payloadOf({
        type: 'session.execution.interrupted',
        data: { sessionID: 's', reason },
        location: { directory: '/w' },
      })
      expect(p?.properties.outcome).toBe('interrupted')
      expect(p?.properties.interruptReason).toBe(reason)
    }
  })

  it('maps provider.quota error type to APIError (not generic UnknownError)', () => {
    const p = payloadOf({
      type: 'session.execution.failed',
      data: { sessionID: 's', error: { type: 'provider.quota', message: 'Rate limit', status: 429 } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_ERROR)
    expect(p?.properties.name).toBe('APIError')
    expect((p?.properties.data as { statusCode?: number }).statusCode).toBe(429)
  })

  it('drops the upstream 200 status from provider.transport errors', () => {
    const p = payloadOf({
      type: 'session.execution.failed',
      data: {
        sessionID: 's',
        error: {
          type: 'provider.transport',
          message: 'Connection lost while reading the response: ECONNRESET',
          status: 200,
        },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_ERROR)
    expect(p?.properties.name).toBe('APIError')
    expect((p?.properties.data as { statusCode?: number }).statusCode).toBeUndefined()
  })

  it('maps aborted step.failed to a MessageAbortedError so the turn can show「已中断」', () => {
    /**
     * 2026-11-01 语义修正：abort 不再被静默丢弃。
     *
     * 服务端真中断（`session.interrupt`，笔电主机 ses_e6c99dcdeffeMcaqrZebeKHF1R）
     * 发出的就是这条事件：
     *   session.step.failed { error: { type: 'aborted', message: 'Step interrupted' } }
     *   session.execution.interrupted { reason: 'user' }
     * 刷新后的最终形状是同一条 assistant 被打上 `error.type = 'aborted'`。
     *
     * 丢掉它，实时视图就只剩 `finish=tool-calls` 的过程正文，与「本来就没有
     * 回复的纯工具轮」无法区分 —— 用户看不到任何中断说明。
     *
     * 它不会变成红色错误气泡：可见性与时间线把它识别成中断标记，渲染成
     * 折叠块下方一行「本轮已被中断」（见 ProcessCollapseBlock 的 interrupted）。
     */
    const p = payloadOf({
      type: 'session.step.failed',
      data: { sessionID: 's', assistantMessageID: 'm', error: { type: 'aborted', message: 'Step interrupted' } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_UPDATED)
    const info = p?.properties.info as { id: string; error: { name: string } }
    expect(info.id).toBe('m')
    expect(info.error.name).toBe('MessageAbortedError')
  })

  it('maps step.ended to MESSAGE_UPDATED carrying tokens/cost (no model/agent fields to clobber)', () => {
    const p = payloadOf({
      type: 'session.step.ended',
      data: { sessionID: 's', assistantMessageID: 'm', finish: 'stop', cost: 1.5, tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 1, write: 0 } } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_UPDATED)
    const info = p?.properties.info as { id: string; tokens: { input: number }; cost: number }
    expect(info?.id).toBe('m')
    expect(info?.tokens.input).toBe(10)
    expect(info?.cost).toBe(1.5)
    // 不得携带空 modelID/agent 等会把已建立字段清空的键
    expect('modelID' in (info as object)).toBe(false)
    expect('agent' in (info as object)).toBe(false)
  })

  it('drops unmapped events', () => {
    expect(v2EventToGlobalEvent({ type: 'session.inbox.updated', data: {}, location: { directory: '/w' } })).toBeNull()
  })

  /**
   * v2 的实时流里没有 message.updated，用户消息唯一信号是 session.inbox.enqueued。
   * 不映射它 = 其他端看不到这条消息（用户报的「多端同时用会吞消息」）。
   */
  it('maps session.inbox.enqueued (user item) to SESSION_INBOX_ENQUEUED', () => {
    const p = payloadOf({
      id: 'evt_1',
      created: 1_700_000_000_000,
      type: 'session.inbox.enqueued',
      data: {
        inboxID: 'msg_abc',
        sessionID: 'ses_1',
        item: { type: 'user', payload: { text: 'hello' }, delivery: 'steer' },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_INBOX_ENQUEUED)
    expect(p?.properties).toMatchObject({
      sessionID: 'ses_1',
      inboxID: 'msg_abc',
      created: 1_700_000_000_000,
      text: 'hello',
      delivery: 'steer',
    })
  })

  it('保留 delivery=queue，供前端只放进「排队中」而不提前写聊天流', () => {
    const p = payloadOf({
      id: 'evt_q',
      created: 1_700_000_000_000,
      type: 'session.inbox.enqueued',
      data: {
        inboxID: 'msg_q',
        sessionID: 'ses_1',
        item: { type: 'user', payload: { text: 'queued' }, delivery: 'queue' },
      },
      location: { directory: '/w' },
    })
    expect(p?.properties).toMatchObject({ inboxID: 'msg_q', delivery: 'queue' })
  })

  // compaction / synthetic / move 等系统投递项不是用户消息，不能伪造成用户气泡
  it('ignores non-user inbox items', () => {
    const p = payloadOf({
      type: 'session.inbox.enqueued',
      data: { inboxID: 'msg_c', sessionID: 's', item: { type: 'compaction', payload: {} } },
      location: { directory: '/w' },
    })
    expect(p).toBeNull()
  })

  it('maps session.inbox.cancelled to MESSAGE_REMOVED', () => {
    const p = payloadOf({
      type: 'session.inbox.cancelled',
      data: { inboxID: 'msg_c', sessionID: 's' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_REMOVED)
    expect(p?.properties).toMatchObject({ sessionID: 's', messageID: 'msg_c' })
  })

  /**
   * reasoning.ended 缺失时：推理块永远算「进行中」，且 handlePartDelta 靠
   * time.end 丢弃迟到增量 —— 点了停止推理还会继续往里流。
   */
  it('maps session.reasoning.ended to a finalized reasoning part', () => {
    const p = payloadOf({
      created: 1_700_000_000_500,
      type: 'session.reasoning.ended',
      data: { sessionID: 's', assistantMessageID: 'm', ordinal: 1, text: 'done' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_PART_UPDATED)
    const part = p?.properties.part as { id: string; type: string; text: string; time?: { end?: number } }
    expect(part.id).toBe('m-reasoning-1')
    expect(part.type).toBe('reasoning')
    expect(part.text).toBe('done')
    expect(part.time?.end).toBe(1_700_000_000_500)
  })

  it('maps session.compaction.failed to SESSION_COMPACTED with error message', () => {
    const p = payloadOf({
      type: 'session.compaction.failed',
      data: {
        sessionID: 's',
        reason: 'manual',
        error: { type: 'compaction.unavailable', message: 'Nothing to compact yet' },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_COMPACTED)
    expect(p?.properties).toMatchObject({
      sessionID: 's',
      status: 'failed',
      reason: 'manual',
      error: 'Nothing to compact yet',
    })
  })

    it('maps session.compaction.ended to SESSION_COMPACTED completed', () => {
      const p = payloadOf({
        type: 'session.compaction.ended',
        data: { sessionID: 's', reason: 'manual', text: 'summary' },
        location: { directory: '/w' },
      })
      expect(p?.type).toBe(EventTypes.SESSION_COMPACTED)
      expect(p?.properties).toMatchObject({ sessionID: 's', status: 'completed', reason: 'manual' })
    })

    it('reads the retained boundary from the event-level metadata.keepID', () => {
      // 实测结构:{ type, metadata: { keepID }, data: { ... } } —— keepID 在顶层。
      const p = payloadOf({
        type: 'session.compaction.ended',
        metadata: { keepID: 'msg_retained_first' },
        data: { sessionID: 's', reason: 'manual', text: 'summary' },
        location: { directory: '/w' },
      })
      expect(p?.properties.keepID).toBe('msg_retained_first')
    })

    it('carries the post-compaction context tokens on completion', () => {
      // v2 在压缩结束时回报这次摘要请求的 tokens —— 压缩后的真实上下文占用。
      // 丢掉它，前端只能估算，用户在压缩后看不到圆环下降。
      const p = payloadOf({
        type: 'session.compaction.ended',
        data: {
          sessionID: 's',
          reason: 'auto',
          text: 'summary',
          cost: 0.5,
          tokens: { input: 900, output: 100, reasoning: 50, cache: { read: 30, write: 20 } },
        },
        location: { directory: '/w' },
        created: 1_700_000_000_000,
      })
      expect(p?.properties).toMatchObject({
        status: 'completed',
        tokens: { input: 900, output: 100, reasoning: 50, cache: { read: 30, write: 20 } },
        cost: 0.5,
        time: 1_700_000_000_000,
      })
    })

    it('maps session.usage.updated to SESSION_USAGE_UPDATED', () => {
      const p = payloadOf({
        type: 'session.usage.updated',
        data: {
          sessionID: 's',
          cost: 2,
          tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } },
        },
        location: { directory: '/w' },
      })
      expect(p?.type).toBe(EventTypes.SESSION_USAGE_UPDATED)
      expect(p?.properties).toMatchObject({
        sessionID: 's',
        cost: 2,
        tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } },
      })
    })

    it('drops a usage event whose tokens are all zero', () => {
      // 全零不是「0 token」，是「没测到」，不能覆盖已有的累计值
      const p = payloadOf({
        type: 'session.usage.updated',
        data: { sessionID: 's', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
        location: { directory: '/w' },
      })
      expect(p).toBeNull()
    })

    it('maps session.viewed to SESSION_VIEWED', () => {
      /**
       * 实测（本机 opencode v2.2.0）：`POST /api/session/{id}/view` 之后，
       * SSE 会推一条 durable 的 session.viewed。它是跨端已读的权威信号 ——
       * 不映射就意味着 A 端读了会话、B 端仍显示未读点。
       */
      const p = payloadOf({
        type: 'session.viewed',
        data: { sessionID: 's', idle: 1793069080769 },
        location: { directory: '/w' },
        durable: { aggregateID: 's', seq: 74, version: 1 },
      })
      expect(p?.type).toBe(EventTypes.SESSION_VIEWED)
      expect(p?.properties).toMatchObject({ sessionID: 's', idle: 1793069080769 })
    })

    it('drops session.viewed without a usable idle watermark', () => {
      // idle 是水位本身；缺了它这条事件无法参与 max 合并，直接丢弃
      expect(payloadOf({ type: 'session.viewed', data: { sessionID: 's' } })).toBeNull()
      expect(payloadOf({ type: 'session.viewed', data: { idle: 1 } })).toBeNull()
    })
  })

/**
 * 工具执行中的进度。
 *
 * 实测载荷（opencode v2.0.32，真实 bash 调用）：
 *   { type: "session.tool.progress",
 *     data: { sessionID, assistantMessageID, id: "call_x", metadata: { shellID: "sh_x" } } }
 *
 * 它是 ephemeral（不落库）、只在执行期间间歇发送。不映射它的后果很具体：
 * 一个跑 30 秒的命令，界面上只有「已调用」和「已完成」两个状态，中间 30 秒
 * 完全静止，用户会以为卡死。
 */
describe('session.tool.progress', () => {
  it('maps progress to a dedicated event carrying callID and metadata', () => {
    const p = payloadOf({
      type: 'session.tool.progress',
      data: {
        sessionID: 's',
        assistantMessageID: 'msg_1',
        id: 'call_1',
        metadata: { shellID: 'sh_1' },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_NEXT_TOOL_PROGRESS)
    expect(p?.properties).toEqual({ sessionID: 's', callID: 'call_1', metadata: { shellID: 'sh_1' } })
  })

  it('omits metadata when the tool reports none', () => {
    const p = payloadOf({
      type: 'session.tool.progress',
      data: { sessionID: 's', assistantMessageID: 'msg_1', id: 'call_1', metadata: {} },
      location: { directory: '/w' },
    })
    expect(p?.properties.metadata).toBeUndefined()
  })

  it('drops progress without a call id', () => {
    expect(
      payloadOf({
        type: 'session.tool.progress',
        data: { sessionID: 's', assistantMessageID: 'msg_1' },
        location: { directory: '/w' },
      }),
    ).toBeNull()
  })
})

describe('session.usage.recorded（压缩用量的耐久记录）', () => {
  it('source=compaction 时映射为独立的压缩用量事件，不混入累计消耗', () => {
    /**
     * 关键区分：`usage.recorded` 是「某次特定用途花了多少」，不是会话累计值。
     * 若映射成 SESSION_USAGE_UPDATED，侧栏累计 token/花费会被重复计入。
     */
    const p = payloadOf({
      type: 'session.usage.recorded',
      data: {
        sessionID: 's',
        source: 'compaction',
        cost: 0.5,
        tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 300, write: 0 } },
      },
      location: { directory: '/w' },
      created: 1700000000000,
      durable: { aggregateID: 's', seq: 9, version: 1 },
    })
    expect(p?.type).toBe(EventTypes.SESSION_COMPACTION_USAGE)
    expect(p?.properties).toMatchObject({ sessionID: 's', cost: 0.5, at: 1700000000000 })
  })

  it('source=title 被忽略（内部临时调用，用户不可见）', () => {
    const p = payloadOf({
      type: 'session.usage.recorded',
      data: {
        sessionID: 's',
        source: 'title',
        cost: 0.1,
        tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      location: { directory: '/w' },
    })
    expect(p).toBeNull()
  })

  it('全零 tokens 视为未测到，丢弃', () => {
    const p = payloadOf({
      type: 'session.usage.recorded',
      data: {
        sessionID: 's',
        source: 'compaction',
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      location: { directory: '/w' },
    })
    expect(p).toBeNull()
  })
})

describe('v2 事件载荷形状(与官方 schema 对齐)', () => {
  it('pty.created:info 就是 Pty 本体,不多套一层', () => {
    const p = payloadOf({
      type: 'pty.created',
      data: { info: { id: 'pty_1', command: 'bash', status: 'running' } },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.PTY_CREATED)
    expect(p?.properties.info).toEqual({ id: 'pty_1', command: 'bash', status: 'running' })
  })

  it('pty.exited:官方是 { id, exitCode },不是 info', () => {
    const p = payloadOf({
      type: 'pty.exited',
      data: { id: 'pty_1', exitCode: 0 },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.PTY_EXITED)
    expect(p?.properties).toEqual({ id: 'pty_1', exitCode: 0 })
  })

  it('execution.succeeded:官方 data 只有 sessionID,不臆造 outcome', () => {
    const p = payloadOf({
      type: 'session.execution.succeeded',
      data: { sessionID: 'ses_1' },
      created: 123,
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_IDLE)
    expect(p?.properties).toEqual({ sessionID: 'ses_1', timestamp: 123 })
    expect('outcome' in (p?.properties ?? {})).toBe(false)
  })

  it('compaction.started:透出 inputID(压缩边界)', () => {
    const p = payloadOf({
      type: 'session.compaction.started',
      data: { sessionID: 'ses_1', reason: 'manual', inputID: 'msg_c' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_COMPACTED)
    expect(p?.properties).toMatchObject({ sessionID: 'ses_1', status: 'started', reason: 'manual', inputID: 'msg_c' })
  })
})

describe('rpc.opencode.goal.changed → 持久目标', () => {
  it('maps the goal payload', () => {
    const p = payloadOf({
      type: 'rpc.opencode.goal.changed',
      data: {
        sessionID: 'ses_1',
        goal: { id: 'g1', objective: 'ship', status: 'paused', rounds: 2, maxRounds: 50, boot: 'b', updatedAt: 9 },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.GOAL_CHANGED)
    expect(p?.properties).toMatchObject({
      sessionID: 'ses_1',
      goal: { id: 'g1', status: 'paused', rounds: 2 },
    })
  })

  it('keeps a null goal (cleared)', () => {
    const p = payloadOf({
      type: 'rpc.opencode.goal.changed',
      data: { sessionID: 'ses_1', goal: null },
      location: { directory: '/w' },
    })
    expect(p?.properties).toMatchObject({ sessionID: 'ses_1', goal: null })
  })

  it('drops events without a session id', () => {
    expect(
      payloadOf({ type: 'rpc.opencode.goal.changed', data: { goal: null }, location: { directory: '/w' } }),
    ).toBeNull()
  })
})

describe('rpc.timeline.changed → 任务树', () => {
  it('maps the timeline payload', () => {
    const p = payloadOf({
      type: 'rpc.timeline.changed',
      data: {
        sessionID: 'ses_1',
        trees: [{ id: 't1', title: 'Plan', tasks: [{ id: 'a', title: 'A', status: 'active' }] }],
        selected: 't1',
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.TIMELINE_CHANGED)
    expect(p?.properties).toMatchObject({ sessionID: 'ses_1', selected: 't1' })
    expect((p?.properties as { trees: unknown[] }).trees).toHaveLength(1)
  })

  it('defaults a missing tree list to empty', () => {
    const p = payloadOf({
      type: 'rpc.timeline.changed',
      data: { sessionID: 'ses_1', selected: null },
      location: { directory: '/w' },
    })
    expect((p?.properties as { trees: unknown[] }).trees).toEqual([])
  })

  // 回归:事件只透传 trees/selected 时,消费端归一化会把讨论与报告兜底成
  // 空数组,于是模型一写任务树,用户留下的批注和区间报告就被这条事件冲掉。
  it('carries annotations and reports through the event', () => {
    const p = payloadOf({
      type: 'rpc.timeline.changed',
      data: {
        sessionID: 'ses_1',
        trees: [{ id: 't1', title: 'Plan', tasks: [] }],
        selected: 't1',
        annotations: [{ id: 'a1', text: '暂停' }],
        reports: [{ id: 'r1', summary: '第一段' }],
      },
      location: { directory: '/w' },
    })
    expect((p?.properties as { annotations: unknown[] }).annotations).toHaveLength(1)
    expect((p?.properties as { reports: unknown[] }).reports).toHaveLength(1)
  })

  it('defaults missing annotations and reports to empty arrays', () => {
    const p = payloadOf({
      type: 'rpc.timeline.changed',
      data: { sessionID: 'ses_1', selected: null, trees: [] },
      location: { directory: '/w' },
    })
    expect((p?.properties as { annotations: unknown[] }).annotations).toEqual([])
    expect((p?.properties as { reports: unknown[] }).reports).toEqual([])
  })

  it('drops events without a session id', () => {
    expect(payloadOf({ type: 'rpc.timeline.changed', data: { trees: [] }, location: { directory: '/w' } })).toBeNull()
  })
})

describe('experimental.job.updated → 后台任务权威状态', () => {
  it('maps a shell job with time and command', () => {
    const p = payloadOf({
      type: 'experimental.job.updated',
      data: {
        info: {
          kind: 'shell',
          id: 'job_1',
          sessionID: 'ses_1',
          status: 'running',
          title: 'build',
          time: { started: 1000 },
          shellID: 'sh_1',
          command: 'npm run build',
        },
      },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.JOB_UPDATED)
    expect(p?.properties).toMatchObject({
      kind: 'shell',
      id: 'job_1',
      sessionID: 'ses_1',
      status: 'running',
      title: 'build',
      time: { started: 1000 },
      shellID: 'sh_1',
      command: 'npm run build',
    })
  })

  it('keeps completed time for a finished subagent job', () => {
    const p = payloadOf({
      type: 'experimental.job.updated',
      data: {
        info: {
          kind: 'subagent',
          id: 'job_2',
          sessionID: 'ses_1',
          status: 'completed',
          time: { started: 1000, completed: 2000 },
          childSessionID: 'ses_child',
          agent: 'explore',
          description: 'Map the repo',
        },
      },
      location: { directory: '/w' },
    })
    expect(p?.properties).toMatchObject({
      kind: 'subagent',
      status: 'completed',
      time: { started: 1000, completed: 2000 },
      childSessionID: 'ses_child',
      agent: 'explore',
      description: 'Map the repo',
    })
  })

  it('drops malformed or unknown job payloads', () => {
    expect(
      payloadOf({
        type: 'experimental.job.updated',
        data: { info: { kind: 'mystery', id: 'j', sessionID: 's', status: 'running', time: { started: 1 } } },
        location: { directory: '/w' },
      }),
    ).toBeNull()
    expect(
      payloadOf({
        type: 'experimental.job.updated',
        data: { info: { kind: 'shell', id: 'j', sessionID: 's', status: 'weird', time: { started: 1 } } },
        location: { directory: '/w' },
      }),
    ).toBeNull()
    // 缺 time.started
    expect(
      payloadOf({
        type: 'experimental.job.updated',
        data: { info: { kind: 'shell', id: 'j', sessionID: 's', status: 'running', time: {} } },
        location: { directory: '/w' },
      }),
    ).toBeNull()
  })
})

describe('session.compaction.delta → 压缩摘要流式', () => {
  it('映射为 SESSION_COMPACTION_DELTA,带 sessionID + text', () => {
    const p = payloadOf({
      type: 'session.compaction.delta',
      data: { sessionID: 'ses_1', text: '## Objective' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_COMPACTION_DELTA)
    expect(p?.properties).toEqual({ sessionID: 'ses_1', text: '## Objective' })
  })

  it('空文本不上报(避免无意义的 store 通知)', () => {
    expect(
      payloadOf({ type: 'session.compaction.delta', data: { sessionID: 'ses_1', text: '' }, location: { directory: '/w' } }),
    ).toBeNull()
  })
})

describe('session.inbox.delivered → 排队状态收敛', () => {
  it('映射为 SESSION_INBOX_DELIVERED,带 sessionID + inboxID', () => {
    const p = payloadOf({
      type: 'session.inbox.delivered',
      data: { sessionID: 'ses_1', inboxID: 'msg_q' },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.SESSION_INBOX_DELIVERED)
    expect(p?.properties).toEqual({ sessionID: 'ses_1', inboxID: 'msg_q', materialize: true })
  })
})

describe('config.updated → 配置热重载', () => {
  it('映射为 CONFIG_UPDATED 事件', () => {
    const p = payloadOf({ type: 'config.updated', data: {}, location: { directory: '/w' } })
    expect(p?.type).toBe(EventTypes.CONFIG_UPDATED)
    expect(p?.properties).toEqual({})
  })
})

describe('session.step.first-token → 首 token 时刻（TTFT）', () => {
  it('映射为 MESSAGE_UPDATED 并写入 time.firstToken', () => {
    const p = payloadOf({
      type: 'session.step.first-token',
      created: 1_700_000_001_500,
      data: { sessionID: 'ses_1', assistantMessageID: 'msg_a1', at: 1_700_000_001_200 },
      location: { directory: '/w' },
    })
    expect(p?.type).toBe(EventTypes.MESSAGE_UPDATED)
    expect(p?.properties).toEqual({
      info: {
        id: 'msg_a1',
        sessionID: 'ses_1',
        role: 'assistant',
        time: { firstToken: 1_700_000_001_200 },
      },
    })
  })
})
