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

  it('名字里带 ask 的插件工具不会被 question 抢走', () => {
    expect(getToolColorClass('acme_asker')).toBe('tool-color-question')
    expect(getToolColorClass('timeline_ask')).toBe('tool-color-plan')
  })

  it('真正的 question 工具仍走提问渲染', () => {
    expect(getToolConfig('question')?.renderer).toBeDefined()
    expect(getToolColorClass('question')).toBe('tool-color-question')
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
