import { describe, expect, it } from 'vitest'
import { backgroundJobStore } from '../../../store/backgroundJobStore'
import {
  adaptMcodeBackgroundTask,
  lookupMcodeBackgroundTaskSession,
  mapMcodeBackgroundTaskStatus,
  mcodeBackgroundTaskToGlobalEvent,
  parseMcodeBackgroundTaskUpdate,
  rememberMcodeBackgroundTaskSession,
} from './backgroundTasks'
import { mcodeGlobalEventToGlobalEvent } from './events'
import { EventTypes } from '../../../types/api/event'

describe('mcode background task mapping', () => {
  it('remembers task ownership for direct cancellation', () => {
    rememberMcodeBackgroundTaskSession('srv', 'mvs_owner', 'bg_9')
    expect(lookupMcodeBackgroundTaskSession('srv', 'bg_9')).toBe('mvs_owner')
    expect(lookupMcodeBackgroundTaskSession('other', 'bg_9')).toBeNull()
  })

  it('maps all mcode task statuses', () => {
    expect(mapMcodeBackgroundTaskStatus('queued')).toBe('running')
    expect(mapMcodeBackgroundTaskStatus('running')).toBe('running')
    expect(mapMcodeBackgroundTaskStatus('stopping')).toBe('running')
    expect(mapMcodeBackgroundTaskStatus('succeeded')).toBe('completed')
    expect(mapMcodeBackgroundTaskStatus('failed')).toBe('error')
    expect(mapMcodeBackgroundTaskStatus('canceled')).toBe('cancelled')
    expect(mapMcodeBackgroundTaskStatus('lost')).toBe('error')
  })

  it('adapts succeeded task as completed with readable title', () => {
    const job = adaptMcodeBackgroundTask({
      task_id: 'bg_1',
      owner_session_id: 'mvs_1',
      display_name: '',
      command: 'npm test',
      status: 'succeeded',
      created_at: 100,
      started_at: 120,
      ended_at: 200,
    })
    expect(job).toMatchObject({
      id: 'bg_1',
      sessionID: 'mvs_1',
      status: 'completed',
      title: 'npm test',
      time: { started: 120, completed: 200 },
    })
  })

  it('skips deleted tasks and unknown statuses', () => {
    expect(adaptMcodeBackgroundTask({ task_id: 'bg_x', status: 'succeeded', is_deleted: true })).toBeNull()
    expect(adaptMcodeBackgroundTask({ task_id: 'bg_x', status: '' })).toBeNull()
  })

  it('parses minimal background_task.updated payload into session/task ids', () => {
    const update = parseMcodeBackgroundTaskUpdate({
      kind: 'event',
      type: 'background_task.updated',
      payload: { sessionId: 'mvs_1', taskId: 'bg_1' },
    })
    expect(update).toEqual({ sessionID: 'mvs_1', taskID: 'bg_1' })
    // 纯更新事件不再直接伪造轻量任务（旧行为会把事件写成永久 running）
    expect(
      mcodeGlobalEventToGlobalEvent({
        kind: 'event',
        type: 'background_task.updated',
        payload: { sessionId: 'mvs_1', taskId: 'bg_1' },
      }),
    ).toBeNull()
  })

  it('produces JOB_UPDATED event with actual status and applies to store', () => {
    const evt = mcodeBackgroundTaskToGlobalEvent(
      {
        task_id: 'bg_2',
        owner_session_id: 'mvs_1',
        display_name: 'build',
        status: 'succeeded',
        created_at: 100,
        started_at: 110,
        ended_at: 150,
      },
      'mvs_1',
    )
    const props = (evt?.payload as unknown as { type: string; properties: Record<string, unknown> }).properties
    expect((evt?.payload as { type: string }).type).toBe(EventTypes.JOB_UPDATED)
    expect(props).toMatchObject({ id: 'bg_2', status: 'completed', title: 'build' })
    backgroundJobStore.clearAll()
    backgroundJobStore.applyAuthoritativeJob('local::mvs_1', {
      id: String(props.id),
      status: String(props.status) as never,
      at: 150,
      title: String(props.title),
    })
    expect(backgroundJobStore.getSnapshot('local::mvs_1').get('bg_2')?.status).toBe('completed')
  })

  it('accepts an already adapted background job from nativeGetMcodeBackgroundTask', () => {
    const adapted = adaptMcodeBackgroundTask({
      task_id: 'bg_3',
      owner_session_id: 'mvs_1',
      display_name: 'poll',
      status: 1,
      created_at: 100,
      started_at: 110,
    })
    expect(adapted).not.toBeNull()
    const evt = mcodeBackgroundTaskToGlobalEvent(adapted, 'mvs_1')
    const props = (evt?.payload as unknown as { type: string; properties: Record<string, unknown> }).properties
    expect((evt?.payload as { type: string }).type).toBe(EventTypes.JOB_UPDATED)
    expect(props).toMatchObject({ id: 'bg_3', status: 'running', title: 'poll' })
  })
})
