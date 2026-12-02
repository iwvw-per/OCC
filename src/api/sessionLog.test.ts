import { describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn()

vi.mock('../store/serverStore', () => ({
  getUnifiedFetch: () => Promise.resolve(fetchMock),
  serverStore: {
    getActiveServerId: () => 'local',
    getServerBaseUrl: () => 'http://127.0.0.1:4096',
  },
}))

vi.mock('./sdk', () => ({
  buildHeaders: () => ({ Authorization: 'Basic x' }),
}))

const { readSessionLog } = await import('./sessionLog')

/** 把若干 SSE 帧拼成一个可读流 */
function sseStream(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(`data: ${frame}\n\n`))
      controller.close()
    },
  })
}

function respond(body: ReadableStream<Uint8Array>, ok = true, status = 200) {
  fetchMock.mockResolvedValueOnce({ ok, status, body })
}

describe('readSessionLog', () => {
  it('parses durable events and the log.synced watermark', async () => {
    respond(
      sseStream([
        JSON.stringify({ type: 'turn/start', seq: 1, created: 100, data: { sessionID: 'ses_1' } }),
        JSON.stringify({ type: 'message.updated', seq: 2, created: 200, data: { sessionID: 'ses_1' } }),
        JSON.stringify({ type: 'log.synced', aggregateID: 'ses_1', seq: 2 }),
      ]),
    )

    const result = await readSessionLog('ses_1', '/w', 'local')
    expect(result.events.map(e => e.type)).toEqual(['turn/start', 'message.updated'])
    expect(result.events[0].seq).toBe(1)
    expect(result.syncedSeq).toBe(2)
    expect(result.truncated).toBe(false)
  })

  it('skips malformed frames instead of failing the whole read', async () => {
    respond(
      sseStream([
        'not-json',
        JSON.stringify({ type: 'turn/start', seq: 1, data: {} }),
        JSON.stringify({ seq: 9 }), // 无 type
      ]),
    )

    const result = await readSessionLog('ses_1')
    expect(result.events.map(e => e.type)).toEqual(['turn/start'])
  })

  it('truncates at the limit and reports it', async () => {
    respond(
      sseStream([
        JSON.stringify({ type: 'a', seq: 1, data: {} }),
        JSON.stringify({ type: 'b', seq: 2, data: {} }),
        JSON.stringify({ type: 'c', seq: 3, data: {} }),
      ]),
    )

    const result = await readSessionLog('ses_1', undefined, undefined, { limit: 2 })
    expect(result.events.map(e => e.type)).toEqual(['a', 'b'])
    expect(result.truncated).toBe(true)
  })

  it('streams batches through onEvents', async () => {
    respond(sseStream([JSON.stringify({ type: 'a', seq: 1, data: {} })]))
    const batches: string[][] = []
    await readSessionLog('ses_1', undefined, undefined, { onEvents: evts => batches.push(evts.map(e => e.type)) })
    expect(batches).toEqual([['a']])
  })

  it('throws on a non-OK response', async () => {
    respond(new ReadableStream(), false, 404)
    await expect(readSessionLog('ses_missing')).rejects.toThrow(/HTTP 404/)
  })

  it('passes after/limit/directory as query parameters', async () => {
    respond(sseStream([]))
    await readSessionLog('ses_1', '/w x', 'local', { after: 7 })
    const url = String(fetchMock.mock.calls.at(-1)?.[0])
    expect(url).toContain('follow=false')
    expect(url).toContain('after=7')
    // URLSearchParams 把空格编码成 '+'（与其它查询串构造一致）
    expect(url).toContain('location%5Bdirectory%5D=%2Fw+x')
  })
})
