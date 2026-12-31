import { describe, expect, it, vi } from 'vitest'

vi.mock('../../store', () => ({
  childSessionStore: {
    isChildOf: () => false,
  },
}))

import { findUnmatchedPermissions, findUnmatchedQuestions } from './InlineToolRequestContext'
import type { ApiQuestionRequest } from '../../api'

function question(id: string, callID?: string, sessionID = 'session-1'): ApiQuestionRequest {
  return {
    id,
    sessionID,
    questions: [{ question: 'Q', header: 'H', options: [{ label: 'A', description: '' }] }],
    tool: callID ? { messageID: 'm-1', callID } : undefined,
  } as ApiQuestionRequest
}

function toolPart(
  callID: string,
  tool = 'question',
  sessionID = 'session-1',
): { type: string; sessionID: string; callID: string; tool: string; state: object } {
  return { type: 'tool', sessionID, callID, tool, state: {} }
}

describe('findUnmatchedPermissions', () => {
  function permission(id: string, callID?: string, sessionID = 'session-1') {
    return {
      id,
      sessionID,
      permission: 'bash',
      patterns: ['ls'],
      metadata: {},
      always: [],
      tool: callID ? { messageID: 'm-1', callID } : undefined,
    } as unknown as import('../../api').ApiPermissionRequest
  }

  it('keeps callID-less permission requests unmatched so inline mode renders a fallback card', () => {
    const pending = [permission('p-1')]
    const messages = [{ content: [toolPart('call-1', 'bash')] }]
    expect(findUnmatchedPermissions(pending, messages).map(p => p.id)).toEqual(['p-1'])
  })

  it('does not duplicate a permission matched by callID', () => {
    const pending = [permission('p-1', 'call-1')]
    const messages = [{ content: [toolPart('call-1', 'bash')] }]
    expect(findUnmatchedPermissions(pending, messages)).toEqual([])
  })
})

describe('findUnmatchedQuestions', () => {
  it('returns nothing when every pending question matches a rendered tool part', () => {
    const pending = [question('q-1', 'call-1')]
    const messages = [{ content: [toolPart('call-1')] }]
    expect(findUnmatchedQuestions(pending, messages)).toEqual([])
  })

  it('returns questions whose callID is not rendered', () => {
    const pending = [question('q-1', 'call-1'), question('q-2', 'call-2')]
    const messages = [{ content: [toolPart('call-1')] }]
    expect(findUnmatchedQuestions(pending, messages).map(q => q.id)).toEqual(['q-2'])
  })

  it('returns all questions when no tool parts are rendered', () => {
    const pending = [question('q-1', 'call-1')]
    expect(findUnmatchedQuestions(pending, [{ content: [] }]).map(q => q.id)).toEqual(['q-1'])
  })

  it('ignores non-tool parts', () => {
    const pending = [question('q-1', 'call-1')]
    const messages = [{ content: [{ type: 'text' }, { type: 'reasoning' }] }]
    expect(findUnmatchedQuestions(pending, messages).map(q => q.id)).toEqual(['q-1'])
  })

  it('returns an empty list for no pending questions', () => {
    expect(findUnmatchedQuestions([], [{ content: [toolPart('call-1')] }])).toEqual([])
  })

  it('keeps a v2 form (no tool callID) unmatched so it renders in the message-flow inline slot', () => {
    const pending = [question('q-form')]
    const messages = [{ content: [toolPart('call-old', 'bash'), toolPart('call-new', 'bash')] }]
    expect(findUnmatchedQuestions(pending, messages).map(q => q.id)).toEqual(['q-form'])
  })

  it('never matches a callID-linked question via any fallback (no duplicates)', () => {
    const pending = [question('q-1', 'call-1')]
    const messages = [{ content: [toolPart('call-1'), toolPart('call-last', 'bash')] }]
    expect(findUnmatchedQuestions(pending, messages)).toEqual([])
  })
})
