import { describe, expect, it, vi } from 'vitest'
import { promptSuggestionStore } from './promptSuggestionStore'

describe('promptSuggestionStore', () => {
  it('stores and clears suggestions per session with listener notifications', () => {
    promptSuggestionStore.clearAll()
    const listener = vi.fn()
    const unsubscribe = promptSuggestionStore.subscribe(listener)

    promptSuggestionStore.set('local::ses_1', {
      sessionID: 'ses_1',
      turnID: 'turn_1',
      messageID: 'msg_1',
      suggestion: '继续检查测试',
    })
    expect(promptSuggestionStore.get('local::ses_1')?.suggestion).toBe('继续检查测试')
    expect(promptSuggestionStore.get('local::ses_2')).toBeNull()
    expect(listener).toHaveBeenCalledTimes(1)

    // 相同内容重复写入不触发通知
    promptSuggestionStore.set('local::ses_1', {
      sessionID: 'ses_1',
      turnID: 'turn_1',
      messageID: 'msg_1',
      suggestion: '继续检查测试',
    })
    expect(listener).toHaveBeenCalledTimes(1)

    promptSuggestionStore.clear('local::ses_1')
    expect(promptSuggestionStore.get('local::ses_1')).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('ignores empty suggestions', () => {
    promptSuggestionStore.clearAll()
    promptSuggestionStore.set('local::ses_1', {
      sessionID: 'ses_1',
      turnID: 't',
      messageID: 'm',
      suggestion: '   ',
    })
    expect(promptSuggestionStore.get('local::ses_1')).toBeNull()
  })
})
