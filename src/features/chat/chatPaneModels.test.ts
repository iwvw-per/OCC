import { describe, expect, it } from 'vitest'
import type { ModelInfo } from '../../api'
import { resolveSelectableModels } from './chatPaneModels'

function model(providerName: string, providerId: string, id: string): ModelInfo {
  return { id, name: id, providerId, providerName } as ModelInfo
}

const A = model('OpenAI', 'openai', 'gpt-5')
const B = model('Anthropic', 'anthropic', 'claude-4')

describe('resolveSelectableModels', () => {
  it('没有隐藏时原样返回全部模型且不提示隐藏', () => {
    const result = resolveSelectableModels([A, B], [], [])
    expect(result.selectableModels).toEqual([A, B])
    expect(result.allModelsHidden).toBe(false)
    expect(result.someModelsHidden).toBe(false)
  })

  it('部分模型被隐藏时返回过滤后的列表并提示部分隐藏', () => {
    const result = resolveSelectableModels([A, B], [], ['anthropic:claude-4'])
    expect(result.selectableModels).toEqual([A])
    expect(result.allModelsHidden).toBe(false)
    expect(result.someModelsHidden).toBe(true)
  })

  it('全部模型被隐藏时回退到完整列表，避免显示成「未找到模型」', () => {
    const result = resolveSelectableModels([A, B], ['OpenAI', 'Anthropic'], [])
    expect(result.selectableModels).toEqual([A, B])
    expect(result.allModelsHidden).toBe(true)
    expect(result.someModelsHidden).toBe(false)
  })

  it('真正没有拉到模型时保持空列表', () => {
    const result = resolveSelectableModels([], [], [])
    expect(result.selectableModels).toEqual([])
    expect(result.allModelsHidden).toBe(false)
    expect(result.someModelsHidden).toBe(false)
  })
})
