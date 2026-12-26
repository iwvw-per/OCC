import {
  annotate,
  completeTask,
  readView,
  replyAnnotation,
  requestControl,
  saveReport,
  setPriority,
  toView,
} from './writes.ts'
import {
  PLANNING_PROMPT,
  hasStartedWork,
  pendingWrapUpTasks,
  renderContextSummary,
  renderIdleNudge,
  renderReminder,
} from './prompts.ts'
import { DEFAULT_CONFIG, normalizeConfig, validateConfig } from './config.ts'
import type { TimelineConfig } from './config.ts'
import {
  clearNudge,
  readConfig,
  readNudge,
  readTimeline,
  removeTimeline,
  withSessionLock,
  writeConfig,
  writeNudge,
} from './storage.ts'
import { RPC_ID, TIMELINE_EVENT } from './rpc.ts'
import { listTrees, patchTree, selectTree, startTree } from './tools.ts'
import type { TimelineRepository, ToolResult } from './tools.ts'
import type { SessionTimeline } from './types.ts'

console.log('[timeline] index evaluated')

interface ToolEditor {
  add(tool: Record<string, unknown>): void
  update(id: string, update: (tool: Record<string, unknown>) => void): void
  list(): readonly Record<string, unknown>[]
}

interface PluginContext {
  tool: {
    transform(editor: ToolEditor | ((editor: ToolEditor) => void | Promise<void>)): Promise<unknown>
  }
  rpc: {
    register(
      definition: Record<string, unknown>,
      handlers: Record<string, (input: never) => Promise<unknown>>,
    ): Promise<{ events: { emit(name: string, data: Record<string, unknown>): Promise<void> } }>
  }
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
  }
  session: {
    hook(name: string, handler: (event: never) => unknown): Promise<unknown>
    synthetic?(input: {
      sessionID: string
      text: string
      description?: string
      metadata?: Record<string, unknown>
    }): Promise<unknown>
  }
  event: { subscribe(input: { types: string[] }): unknown; [key: string]: unknown }
  permission: { assert(input: unknown): Promise<void> }
}

const sessionInputSchema = {
  type: 'object',
  properties: { sessionID: { type: 'string' } },
  required: ['sessionID'],
  additionalProperties: false,
} as const

type EmitRef = { current: ((sessionID: string, timeline: SessionTimeline) => Promise<void>) | null }
/** 配置变更后让钩子侧的缓存失效,避免继续用旧提示词与旧提醒间隔。 */
type ConfigRef = { current: (() => void) | null }

const viewSchema = {
  type: 'object',
  properties: {
    trees: { type: 'array', items: { type: 'object' } },
    selected: { type: ['string', 'null'] },
    annotations: { type: 'array', items: { type: 'object' } },
    reports: { type: 'array', items: { type: 'object' } },
  },
  required: ['trees', 'selected', 'annotations', 'reports'],
} as const

/** 配置的形状:configGet 的 output 与 configSet 的 input/output 共用一份。 */
const configSchema = {
  type: 'object',
  properties: {
    language: { type: 'string', enum: ['ui', 'en', 'zh'] },
    progressDecimals: { type: 'number', enum: [0, 1, 2] },
    segmentedProgress: { type: 'boolean' },
    autoOpenSidebar: { type: 'boolean' },
    reminderIterations: { type: 'number' },
    taskPrompt: { type: 'string' },
    reportsEnabled: { type: 'boolean' },
    reportPeriods: { type: 'array', items: { type: 'number' } },
    levelPrompts: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'language',
    'progressDecimals',
    'segmentedProgress',
    'autoOpenSidebar',
    'reminderIterations',
    'taskPrompt',
    'reportsEnabled',
    'reportPeriods',
    'levelPrompts',
  ],
} as const

/** 写方法统一返回 `{ output, view }`:省掉一次回读,前端拿到即渲染。 */
const writeOutputSchema = {
  type: 'object',
  properties: { output: { type: 'string' }, view: viewSchema },
  required: ['output', 'view'],
} as const

const treeSelector = {
  sessionID: { type: 'string' },
  tree: { type: 'string' },
} as const

async function registerRpc(
  ctx: PluginContext,
  emitRef: EmitRef,
  repository: TimelineRepository,
  configRef: ConfigRef,
) {
  const rpc = await ctx.rpc.register(
    {
      id: RPC_ID,
      methods: {
        get: {
          input: sessionInputSchema,
          output: { type: ['object', 'null'], properties: viewSchema.properties, required: viewSchema.required },
        },
        list: { input: sessionInputSchema, output: viewSchema },
        control: {
          input: {
            type: 'object',
            properties: {
              ...treeSelector,
              task: { type: 'string' },
              action: { type: 'string', enum: ['pause', 'resume'] },
              note: { type: 'string' },
            },
            required: ['sessionID', 'action'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        priority: {
          input: {
            type: 'object',
            properties: {
              ...treeSelector,
              task: { type: 'string' },
              priority: { type: ['string', 'null'], enum: ['P0', 'P1', 'P2', 'P3', null] },
            },
            required: ['sessionID', 'task', 'priority'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        complete: {
          input: {
            type: 'object',
            properties: { ...treeSelector, task: { type: 'string' } },
            required: ['sessionID', 'task'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        annotate: {
          input: {
            type: 'object',
            properties: {
              ...treeSelector,
              task: { type: 'string' },
              report: { type: 'string' },
              text: { type: 'string' },
            },
            required: ['sessionID', 'text'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        reply: {
          input: {
            type: 'object',
            properties: { sessionID: { type: 'string' }, annotation: { type: 'string' }, text: { type: 'string' } },
            required: ['sessionID', 'annotation', 'text'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        report: {
          input: {
            type: 'object',
            properties: {
              sessionID: { type: 'string' },
              level: { type: 'integer' },
              start: { type: 'number' },
              end: { type: 'number' },
              summary: { type: 'string' },
              source: { type: 'string', enum: ['model', 'no-activity'] },
              toolCount: { type: 'number' },
              covered: { type: 'number' },
              children: { type: 'array', items: { type: 'string' } },
            },
            required: ['sessionID', 'level', 'start', 'end', 'summary'],
            additionalProperties: false,
          },
          output: writeOutputSchema,
        },
        configGet: { input: { type: 'object', properties: {}, additionalProperties: false }, output: configSchema },
        configSet: {
          input: { ...configSchema, additionalProperties: false },
          output: configSchema,
        },
      },
      events: {
        [TIMELINE_EVENT]: {
          schema: {
            type: 'object',
            properties: {
              sessionID: { type: 'string' },
              ...viewSchema.properties,
            },
            required: ['sessionID', ...viewSchema.required],
          },
        },
      },
    },
    {
      get: async (input: { sessionID: string }) => {
        const view = await readView(repository, input.sessionID)
        // 判空必须覆盖全部内容,而不只是树:只有报告或只有讨论的会话
        // 若在这里返回 null,前端会把它当成「插件没有能力」。
        const empty = view.trees.length === 0 && view.reports.length === 0 && view.annotations.length === 0
        return empty ? null : view
      },
      list: async (input: { sessionID: string }) => readView(repository, input.sessionID),
      control: async (input: Parameters<typeof requestControl>[1]) => requestControl(repository, input),
      priority: async (input: Parameters<typeof setPriority>[1]) => setPriority(repository, input),
      complete: async (input: Parameters<typeof completeTask>[1]) => completeTask(repository, input),
      annotate: async (input: Parameters<typeof annotate>[1]) => annotate(repository, input),
      reply: async (input: Parameters<typeof replyAnnotation>[1]) => replyAnnotation(repository, input),
      report: async (input: Parameters<typeof saveReport>[1]) => saveReport(repository, input),
      configGet: async () => readConfig(ctx.storage),
      configSet: async (input: TimelineConfig) => {
        const next = normalizeConfig(input)
        const invalid = validateConfig(next)
        if (invalid !== null) throw new Error(invalid)
        await writeConfig(ctx.storage, next)
        configRef.current?.()
        return next
      },
    } as never,
  )
  console.log('[timeline] rpc registered')

  emitRef.current = async (sessionID, timeline) => {
    try {
      const view = toView(timeline)
      await rpc.events.emit(TIMELINE_EVENT, { sessionID, ...view })
    } catch (error) {
      console.warn('[timeline] failed to emit change:', String(error))
    }
  }
}

export default {
  id: 'opencode.timeline',
  setup: async (ctx: PluginContext) => {
    console.log('[timeline] setup start')
    try {
      const { Schema } = await import('effect')
      console.log('[timeline] effect loaded')

      const emitRef: { current: ((sessionID: string, timeline: SessionTimeline) => Promise<void>) | null } = {
        current: null,
      }
      const configRef: ConfigRef = { current: null }
      const repository: TimelineRepository = {
        storage: ctx.storage,
        notify: async (sessionID, timeline) => {
          await emitRef.current?.(sessionID, timeline)
        },
        config: () => loadConfig(),
      }

      try {
        await registerRpc(ctx, emitRef, repository, configRef)
      } catch (error) {
        console.error('[timeline] rpc registration failed:', String(error))
      }

      const permissionCheck = async (sessionID: string, action: string) => {
        try {
          await ctx.permission.assert({ action, sessionID, resources: ['*'], save: ['*'] })
        } catch {
          console.warn('[timeline] permission check failed for', action)
        }
      }
      const wrap = (result: ToolResult) => ({
        output: { output: result.output },
        content: result.output,
        metadata: result.metadata,
      })

      const guard =
        (name: string, run: (input: never, context: { sessionID: string }) => Promise<unknown>) =>
        async (input: never, context: { sessionID: string }) => {
          try {
            return await run(input, context)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.warn(`[timeline] ${name} failed:`, message)
            return wrap({ title: 'Timeline error', output: `timeline error: ${message}` })
          }
        }

      try {
        await ctx.tool.transform(async editor => {
          editor.add({
            name: 'timeline_tree',
            options: { codemode: false },
            description:
              'Create, select or list task trees for the current session. A tree is the plan the user watches: ' +
              'break work into checkable tasks with timeline_plan after starting one.',
            input: Schema.Struct({
              action: Schema.Literals(['start', 'select', 'list']),
              tree: Schema.optionalKey(Schema.String),
              title: Schema.optionalKey(Schema.String),
              description: Schema.optionalKey(Schema.String),
            }),
            output: Schema.Struct({ output: Schema.String }),
            execute: guard(
              'timeline_tree',
              async (
                input: { action: string; tree?: string; title?: string; description?: string },
                context: { sessionID: string },
              ) => {
                await permissionCheck(context.sessionID, 'timeline_tree')
                if (input.action === 'start') {
                  if (!input.title?.trim()) throw new Error('title is required for action=start')
                  return wrap(
                    await startTree(repository, {
                      sessionID: context.sessionID,
                      title: input.title,
                      description: input.description,
                    }),
                  )
                }
                if (input.action === 'select') {
                  if (!input.tree) throw new Error('tree is required for action=select')
                  return wrap(await selectTree(repository, { sessionID: context.sessionID, tree: input.tree }))
                }
                return wrap(await listTrees(repository, { sessionID: context.sessionID }))
              },
            ),
          })

          editor.add({
            name: 'timeline_plan',
            options: { codemode: false },
            description:
              'Patch tasks in one tree. Send parents and children in the same batch when adding a branch. ' +
              'Groups derive their status and progress from their leaves. The batch is atomic: if one entry is ' +
              'invalid, nothing changes. Any status, done, parent, timeShare or remaining change needs a note.',
            input: Schema.Struct({
              tree: Schema.optionalKey(Schema.String),
              tasks: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  parent: Schema.optionalKey(Schema.NullOr(Schema.String)),
                  title: Schema.optionalKey(Schema.String),
                  description: Schema.optionalKey(Schema.String),
                  status: Schema.optionalKey(
                    Schema.Literals(['pending', 'active', 'paused', 'blocked', 'done', 'retired']),
                  ),
                  done: Schema.optionalKey(Schema.Tuple([Schema.Number, Schema.Number])),
                  timeShare: Schema.optionalKey(Schema.Number),
                  remaining: Schema.optionalKey(Schema.NullOr(Schema.Number)),
                  mode: Schema.optionalKey(Schema.Literals(['serial', 'parallel'])),
                  note: Schema.optionalKey(Schema.String),
                  details: Schema.optionalKey(Schema.String),
                  priority: Schema.optionalKey(Schema.NullOr(Schema.Literals(['P0', 'P1', 'P2', 'P3']))),
                  subtree: Schema.optionalKey(Schema.Boolean),
                }),
              ),
            }),
            output: Schema.Struct({ output: Schema.String }),
            execute: guard('timeline_plan', async (input: { tree?: string; tasks: unknown[] }, context) => {
              await permissionCheck(context.sessionID, 'timeline_plan')
              return wrap(
                await patchTree(repository, {
                  sessionID: context.sessionID,
                  tree: input.tree,
                  tasks: input.tasks as never,
                }),
              )
            }),
          })
          editor.add({
            name: 'timeline_report',
            options: { codemode: false },
            description:
              'Save a short interval report so the timeline panel has a readable history. ' +
              'One or two sentences per report: what got done, what is next, and any blocker. ' +
              'Group related work into one report instead of writing one per step.',
            input: Schema.Struct({
              summary: Schema.String,
              start: Schema.optionalKey(Schema.Number),
              end: Schema.optionalKey(Schema.Number),
              level: Schema.optionalKey(Schema.Number),
            }),
            output: Schema.Struct({ output: Schema.String }),
            execute: guard('timeline_report', async (input: { summary: string; start?: number; end?: number; level?: number }, context) => {
              await permissionCheck(context.sessionID, 'timeline_report')
              const end = input.end ?? Date.now()
              const start = input.start ?? end - 15 * 60_000
              const result = await saveReport(repository, {
                sessionID: context.sessionID,
                level: input.level ?? 0,
                start,
                end,
                summary: input.summary,
              })
              return wrap({ title: 'Report saved', output: result.output })
            }),
          })
        })
        console.log('[timeline] tools registered')
      } catch (error) {
        console.error('[timeline] tool registration failed:', String(error))
      }

      const contextCache = new Map<string, { prompt: string; summary: string }>()
      const stepCounters = new Map<string, number>()
      const lastOutcome = new Map<string, 'running' | 'succeeded' | 'interrupted' | 'failed'>()
      /** 配置缓存:每步都读 storage 太贵,变更时由 RPC 主动失效。 */
      let configCache: TimelineConfig | null = null
      const loadConfig = async (): Promise<TimelineConfig> => {
        if (configCache !== null) return configCache
        configCache = await readConfig(ctx.storage)
        return configCache
      }
      const invalidateConfig = () => {
        configCache = null
      }
      // RPC 改动配置后由这里失效缓存,钩子下一拍就会读到新值。
      configRef.current = invalidateConfig

      const resolvePrompt = (config: TimelineConfig): string =>
        config.taskPrompt.trim() || PLANNING_PROMPT

      const refreshCache = async (sessionID: string) => {
        try {
          const [timeline, config] = await Promise.all([readTimeline(ctx.storage, sessionID), loadConfig()])
          contextCache.set(sessionID, {
            prompt: resolvePrompt(config),
            summary: renderContextSummary(timeline.trees),
          })
        } catch (error) {
          console.warn('[timeline] cache refresh failed:', String(error))
        }
      }

      try {
        await ctx.session.hook('context', ((event: unknown) => {
          try {
            const candidate = event as { sessionID?: string; system?: Array<{ type: 'text'; text: string }> }
            const sessionID = candidate.sessionID
            const parts = candidate.system
            if (!sessionID || !Array.isArray(parts)) return
            if (parts.some(part => typeof part?.text === 'string' && part.text.startsWith('## Task planning with Timeline'))) {
              return
            }
            const cached = contextCache.get(sessionID)
            parts.push({ type: 'text', text: cached?.prompt ?? PLANNING_PROMPT })
            if (cached?.summary) parts.push({ type: 'text', text: cached.summary })
            void refreshCache(sessionID)
          } catch (error) {
            console.warn('[timeline] context hook failed:', String(error))
          }
        }) as never)
        console.log('[timeline] context hook installed')

        await ctx.session.hook('experimental.step', ((event: unknown) => {
          try {
            const candidate = event as {
              sessionID?: string
              messages?: Array<{ text: string; metadata?: Record<string, unknown> }>
            }
            const sessionID = candidate.sessionID
            const messages = candidate.messages
            if (!sessionID || !Array.isArray(messages)) return
            const interval = (configCache ?? DEFAULT_CONFIG).reminderIterations
            // 0 表示关闭提醒:计数器仍要推进,否则重新开启后节奏会错乱。
            const steps = (stepCounters.get(sessionID) ?? 0) + 1
            stepCounters.set(sessionID, steps)
            if (interval <= 0 || steps % interval !== 0) return
            if (messages.some(item => item.text.includes('<system-reminder>') && item.text.includes('task tree'))) return
            messages.push({
              text: renderReminder(interval),
              metadata: { source: 'opencode.timeline', reminder: true },
            })
            console.log('[timeline] reminder injected at step', steps)
          } catch (error) {
            console.warn('[timeline] step hook failed:', String(error))
          }
        }) as never)
        console.log('[timeline] reminder hook installed')
      } catch (error) {
        console.error('[timeline] context hook registration failed:', String(error))
      }

      try {
        await ctx.session.hook('prompt', (async (event: unknown) => {
          try {
            const sessionID = (event as { sessionID?: string }).sessionID
            if (!sessionID) return
            await clearNudge(ctx.storage, sessionID)
            lastOutcome.delete(sessionID)
          } catch (error) {
            console.warn('[timeline] prompt hook failed:', String(error))
          }
        }) as never)
      } catch (error) {
        console.error('[timeline] prompt hook registration failed:', String(error))
      }

      try {
        await ctx.session.hook('experimental.idle', (async (event: unknown) => {
          try {
            const candidate = event as { sessionID?: string; background?: unknown[] }
            const sessionID = candidate.sessionID
            if (!sessionID) return
            if (Array.isArray(candidate.background) && candidate.background.length > 0) return
            const outcome = lastOutcome.get(sessionID)
            if (outcome === 'interrupted' || outcome === 'failed') return
            const config = await loadConfig()
            if (config.reminderIterations <= 0) return
            const timeline = await readTimeline(ctx.storage, sessionID)
            const selected = timeline.selected
              ? timeline.trees.find(tree => tree.id === timeline.selected)
              : timeline.trees.find(tree => pendingWrapUpTasks(tree.tasks).length > 0)
            if (!selected) {
              await clearNudge(ctx.storage, sessionID)
              return
            }
            const tasks = pendingWrapUpTasks(selected.tasks)
            if (tasks.length === 0 || !hasStartedWork(selected.tasks)) {
              await clearNudge(ctx.storage, sessionID)
              return
            }
            const signature = `${selected.id}:${tasks
              .map(task => `${task.id}:${task.status}:${task.done[0]}/${task.done[1]}`)
              .join('|')}`
            if ((await readNudge(ctx.storage, sessionID)) === signature) return
            const synthetic = ctx.session.synthetic
            if (typeof synthetic !== 'function') return
            await writeNudge(ctx.storage, sessionID, signature)
            try {
              await synthetic({
                sessionID,
                text: renderIdleNudge(selected, tasks),
                description: 'Task tree wrap-up check',
                metadata: { source: 'opencode.timeline', reminder: true },
              })
            } catch (error) {
              await clearNudge(ctx.storage, sessionID)
              throw error
            }
            console.log('[timeline] idle wrap-up nudge sent', sessionID)
          } catch (error) {
            console.warn('[timeline] idle hook failed:', String(error))
          }
        }) as never)
        console.log('[timeline] idle hook installed')
      } catch (error) {
        console.error('[timeline] idle hook registration failed:', String(error))
      }

      try {
        const stream = ctx.event.subscribe({
          types: [
            'session.deleted',
            'session.execution.started',
            'session.execution.succeeded',
            'session.execution.failed',
            'session.execution.interrupted',
          ],
        }) as AsyncIterable<{
          type?: string
          sessionID?: string
          data?: { sessionID?: string }
          properties?: { sessionID?: string; info?: { id?: string } }
        }>
        void (async () => {
          try {
            for await (const event of stream) {
              const sessionID =
                event.sessionID ?? event.data?.sessionID ?? event.properties?.sessionID ?? event.properties?.info?.id
              if (!sessionID) continue
              if (event.type === 'session.deleted') {
                contextCache.delete(sessionID)
                stepCounters.delete(sessionID)
                lastOutcome.delete(sessionID)
                await clearNudge(ctx.storage, sessionID)
                await withSessionLock(sessionID, () => removeTimeline(ctx.storage, sessionID))
                console.log('[timeline] cleaned up session', sessionID)
              } else if (event.type === 'session.execution.started') {
                lastOutcome.set(sessionID, 'running')
              } else if (event.type === 'session.execution.succeeded') {
                lastOutcome.set(sessionID, 'succeeded')
              } else if (event.type === 'session.execution.failed') {
                lastOutcome.set(sessionID, 'failed')
              } else if (event.type === 'session.execution.interrupted') {
                lastOutcome.set(sessionID, 'interrupted')
              }
            }
          } catch (error) {
            console.warn('[timeline] event stream ended:', String(error))
          }
        })()
        console.log('[timeline] session cleanup subscribed')
      } catch (error) {
        console.error('[timeline] session cleanup subscription failed:', String(error))
      }
    } catch (error) {
      console.error('[timeline] setup failed:', String(error), (error as Error)?.stack)
    }
  },
}
