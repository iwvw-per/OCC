import { describe, expect, it } from 'vitest'
import { getToolColorClass, getToolConfig } from './registry'
import { getToolSummaryCategory } from '../toolStepsSummary'

describe('插件工具名分类', () => {
  it('timeline_plan 不被误判成提问工具', () => {
    const config = getToolConfig('timeline_plan')
    expect(config?.renderer).toBeUndefined()
    expect(config?.colorClass).toBe('tool-color-plan')
  })

  it('timeline_tree 归入任务树配色', () => {
    expect(getToolColorClass('timeline_tree')).toBe('tool-color-plan')
  })

  it('MCP 前缀的 timeline 工具仍归入任务树', () => {
    expect(getToolColorClass('mcp__occ-timeline__timeline_plan')).toBe('tool-color-plan')
    expect(getToolSummaryCategory('mcp__occ-timeline__timeline_plan')).toBe('plan')
  })

  it('名字里带 ask 子串的工具不会被误判成提问工具', () => {
    expect(getToolColorClass('acme_asker')).toBe('tool-color-default')
    expect(getToolColorClass('task_output')).toBe('tool-color-task')
    expect(getToolConfig('task_output')?.renderer).toBeUndefined()
    expect(getToolSummaryCategory('task_output')).toBe('background')
    expect(getToolSummaryCategory('task_stop')).toBe('background')
    expect(getToolColorClass('timeline_ask')).toBe('tool-color-plan')
  })

  it('真正的 question 工具仍走提问渲染', () => {
    expect(getToolConfig('question')?.renderer).toBeDefined()
    expect(getToolColorClass('question')).toBe('tool-color-question')
    expect(getToolConfig('ask_user')?.renderer).toBeDefined()
    expect(getToolSummaryCategory('ask_user')).toBe('question')
    expect(getToolSummaryCategory('task')).toBe('task')
  })

  it('摘要类别区分 plan 与 todo', () => {
    expect(getToolSummaryCategory('timeline_plan')).toBe('plan')
    expect(getToolSummaryCategory('timeline_tree')).toBe('plan')
    expect(getToolSummaryCategory('todowrite')).toBe('todo')
  })

  it('摘要类别不让 task 抢走 timeline', () => {
    expect(getToolSummaryCategory('task')).toBe('task')
    expect(getToolSummaryCategory('timeline_plan')).toBe('plan')
  })
})
