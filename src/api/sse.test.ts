import { describe, expect, it } from 'vitest'
import { createSseTextParser } from './sse'

describe('createSseTextParser', () => {
  it('keeps multiline event data across chunk boundaries', () => {
    const parser = createSseTextParser()

    expect(parser.push('data: {"text":"中')).toEqual([])
    expect(parser.push('文"}\n')).toEqual([])
    expect(parser.push('data: 第二行\n\n')).toEqual(['{"text":"中文"}\n第二行'])
  })

  it('normalizes CRLF-delimited SSE blocks', () => {
    const parser = createSseTextParser()

    expect(parser.push('data: 你好\r\n')).toEqual([])
    expect(parser.push('data: 世界\r\n\r\n')).toEqual(['你好\n世界'])
  })

  it('flush emits a trailing frame that has no terminating blank line', () => {
    // 服务端断开时最后一帧可能没有结尾空行;不 flush 会丢掉它
    // (session.log 会因此丢掉末尾的 log.synced 水位 / 最后一条事件)。
    const parser = createSseTextParser()
    expect(parser.push('data: {"type":"a"}\n\n')).toEqual(['{"type":"a"}'])
    expect(parser.push('data: log.synced')).toEqual([])
    expect(parser.flush()).toEqual(['log.synced'])
    // 再 flush 不重复吐
    expect(parser.flush()).toEqual([])
  })

  it('flush is a no-op when everything was already framed', () => {
    const parser = createSseTextParser()
    expect(parser.push('data: x\n\n')).toEqual(['x'])
    expect(parser.flush()).toEqual([])
  })
})
