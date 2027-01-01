import { describe, expect, it } from 'vitest'
import { classifyTriggerSource, deriveTriggerDisplayText, extractGoalObjective } from './trigger'
import { isHumanUserMessage, isTriggerMessage, isTurnBoundaryMessage } from '../../types/message'

describe('classifyTriggerSource', () => {
  it('classifies goal / automation / agent sources and placements', () => {
    expect(classifyTriggerSource('thread-goal')).toMatchObject({ kind: 'goal', placement: 'user', label: '目标模式' })
    expect(classifyTriggerSource('goal')).toMatchObject({ kind: 'goal', placement: 'user' })
    expect(classifyTriggerSource('cron')).toMatchObject({ kind: 'automation', placement: 'user' })
    expect(classifyTriggerSource('team')).toMatchObject({ kind: 'agent', placement: 'user' })
    expect(classifyTriggerSource('background-task')).toMatchObject({
      kind: 'background-task',
      placement: 'notice',
    })
    expect(classifyTriggerSource('shell')).toMatchObject({ kind: 'background-task', placement: 'notice' })
    expect(classifyTriggerSource('subagent')).toMatchObject({ kind: 'background-task', placement: 'notice' })
  })

  it('keeps timeline reminders / channel messages / unknown sources unclassified', () => {
    expect(classifyTriggerSource('opencode.timeline')).toBeNull()
    expect(classifyTriggerSource('channel:feishu')).toBeNull()
    expect(classifyTriggerSource('user')).toBeNull()
    expect(classifyTriggerSource('')).toBeNull()
    expect(classifyTriggerSource(undefined)).toBeNull()
  })
})

describe('extractGoalObjective / deriveTriggerDisplayText', () => {
  it('extracts and truncates the untrusted objective block', () => {
    const long = '完成所有任务'.repeat(40)
    expect(extractGoalObjective(`<untrusted_objective>  修好构建  </untrusted_objective> 其他`)).toBe('修好构建')
    expect(extractGoalObjective(`<untrusted_objective>${long}</untrusted_objective>`)?.endsWith('…')).toBe(true)
    expect(extractGoalObjective('没有目标块')).toBeUndefined()
  })

  it('prefers description, then derives goal continuation / background receipt titles', () => {
    expect(deriveTriggerDisplayText({ kind: 'goal', description: 'Goal: 跑完测试', text: 'x' })).toBe('Goal: 跑完测试')
    expect(
      deriveTriggerDisplayText({
        kind: 'goal',
        text: '<untrusted_objective>完成所有任务</untrusted_objective>\n继续',
      }),
    ).toBe('继续执行目标：完成所有任务')
    expect(deriveTriggerDisplayText({ kind: 'background-task', text: 'npm run build\n第二行' })).toBe('npm run build')
    expect(
      deriveTriggerDisplayText({
        kind: 'background-task',
        text: '<shell id="sh_1" state="completed" command="npm run build">ok</shell>',
      }),
    ).toBe('npm run build · completed')
    expect(
      deriveTriggerDisplayText({ kind: 'background-task', text: '<subagent sessionID="ses_1" state="completed">' }),
    ).toBe('子代理 · completed')
  })
})

describe('消息语义判定', () => {
  const userInfo = (mcodeSource?: string, triggerKind?: string) =>
    ({ role: 'user', id: 'm', sessionID: 's', ...(mcodeSource ? { mcodeSource } : {}), ...(triggerKind ? { triggerKind } : {}) }) as never

  it('channel user messages count as human; injected sources do not', () => {
    expect(isHumanUserMessage(userInfo())).toBe(true)
    expect(isHumanUserMessage(userInfo('user'))).toBe(true)
    expect(isHumanUserMessage(userInfo('api'))).toBe(true)
    expect(isHumanUserMessage(userInfo('channel:feishu'))).toBe(true)
    expect(isHumanUserMessage(userInfo('thread-goal'))).toBe(false)
    expect(isHumanUserMessage(userInfo('background-task'))).toBe(false)
  })

  it('trigger messages are turn boundaries even though not human', () => {
    const trigger = userInfo('thread-goal', 'goal')
    expect(isTriggerMessage(trigger)).toBe(true)
    expect(isTurnBoundaryMessage(trigger)).toBe(true)
    // 后台任务回执不切轮次，也不在前台显示
    const background = userInfo('background-task', 'background-task')
    expect(isTriggerMessage(background)).toBe(true)
    expect(isTurnBoundaryMessage(background)).toBe(false)
    expect(isTurnBoundaryMessage(userInfo('background-task'))).toBe(false)
  })
})
