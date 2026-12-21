import { describe, expect, it } from 'vitest'
import { adaptMessage } from './message'
import type { ToolPart } from '../../types'

const REAL_TODOWRITE_PART = {
  type: 'tool',
  id: 'chatcmpl-tool-897a325ecdc777a5',
  name: 'todowrite',
  executed: false,
  state: {
    status: 'completed',
    input: {
      todos: [
        { content: '第一项', status: 'completed' },
        { content: '第二项', status: 'in_progress' },
        { content: '第三项', status: 'pending' },
      ],
    },
    content: [
      {
        type: 'text',
        text: 'Todos updated: 1/3 completed, 1 in progress, 1 pending. In progress: "第二项"',
      },
    ],
    metadata: {
      todos: [
        { content: '第一项', status: 'completed' },
        { content: '第二项', status: 'in_progress' },
        { content: '第三项', status: 'pending' },
      ],
    },
  },
  time: {
    created: 1797779457758,
    ran: 1797779459162,
    completed: 1797779459177,
  },
}

function realAssistantMessage(content: unknown[]) {
  return {
    id: 'msg_294017c1e00164wqx0YeE7IgvF',
    sessionID: 'ses_d6c338680ffeQec2MXvZ7owNsX',
    type: 'assistant',
    agent: 'build',
    model: { id: 'deepseek-v4.1-flash', providerID: 'dsukhub' },
    time: {
      created: 1797779455030,
      firstToken: 1797779457752,
      streamed: 1797779459184,
      completed: 1797779459268,
    },
    content,
  }
}

function toolPartsOf(rawMessage: unknown): ToolPart[] {
  const adapted = adaptMessage(rawMessage)
  expect(adapted).not.toBeNull()
  return (adapted?.parts ?? []).filter((part): part is ToolPart => part.type === 'tool')
}

describe('todowrite 真实数据结构', () => {
  it('时间落在 part 级 time.created/ran/completed，而不是 state.time', () => {
    const [part] = toolPartsOf(realAssistantMessage([REAL_TODOWRITE_PART]))

    expect(part.tool).toBe('todowrite')
    const completed = part.state as Extract<ToolPart['state'], { status: 'completed' }>
    expect(completed.time).toEqual({ start: 1797779457758, end: 1797779459177 })
    expect(completed.time).not.toHaveProperty('created')
  })

  it('工具名与输入完整保留，todos 只含 content 与 status', () => {
    const [part] = toolPartsOf(realAssistantMessage([REAL_TODOWRITE_PART]))

    expect(part.tool).toBe('todowrite')
    expect(part.state.status).toBe('completed')
    const input = part.state.input as { todos: Array<Record<string, unknown>> }
    expect(input.todos).toHaveLength(3)
    expect(Object.keys(input.todos[0]).sort()).toEqual(['content', 'status'])
  })

  it('真实数据没有 state.time，只有 part.time', () => {
    expect(REAL_TODOWRITE_PART).not.toHaveProperty('state.time')
    expect(REAL_TODOWRITE_PART.time.created).toBeGreaterThan(0)
  })
})
