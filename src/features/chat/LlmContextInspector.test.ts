import { describe, expect, it } from 'vitest'
import {
  normalizeLlmContextCallDetail,
  normalizeLlmContextCapture,
  normalizeLlmContextOverview,
  prettyJsonForDisplay,
} from './LlmContextInspector'

describe('LlmContextInspector normalizers', () => {
  it('normalizes capture state from common shapes', () => {
    expect(normalizeLlmContextCapture({ enabled: true })).toEqual({ enabled: true, available: true })
    expect(normalizeLlmContextCapture({ capture: { enabled: true }, available: false })).toEqual({
      enabled: true,
      available: false,
    })
  })

  it('flattens turns into call rows with camelCase and snake_case fields', () => {
    expect(
      normalizeLlmContextOverview({
        revision: 'r1',
        overview: {
          turns: [
            {
              turnId: 't1',
              calls: [
                {
                  callId: 'c1',
                  started_at_ms: 10,
                  durationMs: 20,
                  provider_id: 'minimax',
                  model_id: 'M3',
                  requestState: 'AVAILABLE',
                  tools: [{ toolName: 'read' }],
                },
              ],
            },
          ],
        },
      }),
    ).toMatchObject({
      revision: 'r1',
      calls: [
        {
          callId: 'c1',
          turnId: 't1',
          startedAtMs: 10,
          durationMs: 20,
          providerId: 'minimax',
          modelId: 'M3',
          requestState: 'AVAILABLE',
          toolCount: 1,
        },
      ],
    })
  })

  it('normalizes call detail payloads and pretty prints JSON', () => {
    expect(
      normalizeLlmContextCallDetail({
        call_id: 'c1',
        request_json: '{"a":1}',
        response_state: 'AVAILABLE',
        request_byte_length: 7,
      }),
    ).toMatchObject({
      callId: 'c1',
      requestJson: '{"a":1}',
      responseState: 'AVAILABLE',
      requestByteLength: 7,
    })
    expect(prettyJsonForDisplay('{"a":1}')).toBe('{\n  "a": 1\n}')
    expect(prettyJsonForDisplay('not json')).toBe('not json')
  })
})
