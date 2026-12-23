import { describe, expect, it } from 'vitest'
import type { ModelInfo } from '../../api'
import { resolveSelectableModels } from './chatPaneModels'

function model(providerName: string, providerId: string, id: string): ModelInfo {
  return { id, name: id, providerId, providerName } as ModelInfo
}

const A = model('OpenAI', 'openai', 'gpt-5')
const B = model('Anthropic', 'anthropic', 'claude-4')

describe('resolveSelectableModels', () => {
  it('没有隐藏时原样返回全部模型', () => {
    const result = resolveSelectableModels([A, B], [], [])
    expect(result.selectableModels).toEqual([A, B])
  })

  it('部分模型被隐藏时只返回可见列表', () => {
    const result = resolveSelectableModels([A, B], [], ['anthropic:claude-4'])
    expect(result.selectableModels).toEqual([A])
  })

  it('全部模型被隐藏时保持空列表，不回退显示已关闭渠道', () => {
    const result = resolveSelectableModels([A, B], ['OpenAI', 'Anthropic'], [])
    expect(result.selectableModels).toEqual([])
  })

  it('真正没有拉到模型时保持空列表', () => {
    const result = resolveSelectableModels([], [], [])
    expect(result.selectableModels).toEqual([])
  })
})
