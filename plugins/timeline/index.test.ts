import { describe, expect, it } from 'vitest'
import plugin from './index.ts'

type Hook = (event: unknown) => unknown
type Tool = { name: string; execute: (input: unknown, context: { sessionID: string }) => Promise<unknown> }
type TimelineStore = Record<string, unknown>

function makeContext(store: TimelineStore) {
  const hooks = new Map<string, Hook>()
  const tools = new Map<string, Tool>()
  const ctx = {
    tool: {
      transform: async (callback: unknown) => {
        const editor = {
          add: (tool: Tool) => tools.set(tool.name, tool),
          update: () => {},
          list: () => [],
        }
        await (callback as (editor: typeof editor) => Promise<void>)(editor)
      },
    },
    rpc: {
      register: async () => ({ events: { emit: async () => {} } }),
    },
    storage: {
      get: async (key: string) => store[key],
      set: async (key: string, value: unknown) => {
        store[key] = value
      },
      remove: async (key: string) => {
        delete store[key]
      },
    },
    session: {
      hook: async (name: string, handler: Hook) => {
        hooks.set(name, handler)
      },
    },
    event: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
      }),
    },
    permission: { assert: async () => {} },
  }
  return { ctx, hooks, tools }
}

async function setupTimeline() {
  const store: TimelineStore = {}
  const { ctx, hooks, tools } = makeContext(store)
  await plugin.setup(ctx as never)
  return { store, hooks, tools }
}

const SESSION_ID = 'ses_test'

function session() {
  return { sessionID: SESSION_ID }
}

async function callTool(tools: Map<string, Tool>, name: string, input: unknown) {
  return tools.get(name)!.execute(input, session())
}

describe('opencode.timeline hooks', () => {
  it('keeps the system prompt static and injects the task summary as a trailing message', async () => {
    const { store, hooks, tools } = await setupTimeline()
    await callTool(tools, 'timeline_tree', { action: 'start', title: 'Plan' })
    await callTool(tools, 'timeline_plan', {
      tasks: [{ id: 'a', parent: null, title: 'Task A', status: 'active', done: [0, 1] }],
    })

    const system: Array<{ type: 'text'; text: string }> = []
    await hooks.get('context')!({ sessionID: SESSION_ID, system })
    expect(system).toHaveLength(1)
    expect(system[0].text).toContain('## Task planning with Timeline')
    expect(system.some(part => part.text.startsWith('## Current task trees'))).toBe(false)

    const firstMessages: Array<{ text: string; metadata?: Record<string, unknown> }> = []
    await hooks.get('experimental.step')!({ sessionID: SESSION_ID, messages: firstMessages })
    const summary = firstMessages.find(item => item.metadata?.source === 'opencode.timeline')
    expect(summary?.text).toContain('## Current task trees')
    expect(summary?.text).toContain('[a] Task A')
    expect(summary?.metadata?.summary).toBe(true)

    const secondMessages: Array<{ text: string; metadata?: Record<string, unknown> }> = []
    await hooks.get('experimental.step')!({ sessionID: SESSION_ID, messages: secondMessages })
    expect(secondMessages.some(item => item.metadata?.source === 'opencode.timeline')).toBe(false)

    await callTool(tools, 'timeline_plan', { tasks: [{ id: 'a', status: 'done', done: [1, 1], note: 'done' }] })
    const thirdMessages: Array<{ text: string; metadata?: Record<string, unknown> }> = []
    await hooks.get('experimental.step')!({ sessionID: SESSION_ID, messages: thirdMessages })
    const updated = thirdMessages.find(item => item.metadata?.summary === true)
    expect(updated?.text).toContain('100.0%')
    expect(store['timeline/session:ses_test']).toBeDefined()
  })
})
