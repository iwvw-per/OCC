import { describe, expect, it } from 'vitest'
import { extractMediaPath, isImagePath, isMediaPath, isVideoPath, mediaMime } from './mediaResult'
import type { ToolPart } from '../../../../types/message'

function part(over: Partial<ToolPart> & { state?: unknown }): ToolPart {
  return {
    id: 'p1',
    sessionID: 'ses_1',
    messageID: 'msg_1',
    type: 'tool',
    callID: 'call_1',
    tool: 'generate_image',
    state: { status: 'completed', input: {}, output: '' },
    ...over,
  } as unknown as ToolPart
}

describe('extractMediaPath', () => {
  it('prefers the input path', () => {
    expect(extractMediaPath(part({ state: { status: 'completed', input: { path: '/a/b.png' }, output: '' } }))).toBe(
      '/a/b.png',
    )
  })

  it('parses the path from the output text', () => {
    const p = part({
      state: { status: 'completed', input: {}, output: 'Image request finished. Saved image: /tmp/x/cat.png (ref)' },
    })
    expect(extractMediaPath(p)).toBe('/tmp/x/cat.png')
  })

  it('handles windows paths', () => {
    const p = part({ state: { status: 'completed', input: {}, output: 'saved as C:\\work\\img\\a.webp' } })
    expect(extractMediaPath(p)).toBe('C:\\work\\img\\a.webp')
  })

  it('returns undefined when no media path exists', () => {
    expect(extractMediaPath(part({ state: { status: 'completed', input: {}, output: 'done' } }))).toBeUndefined()
  })
})

describe('path helpers', () => {
  it('detects image and video extensions', () => {
    expect(isImagePath('/a/b.PNG')).toBe(true)
    expect(isVideoPath('/a/b.mp4')).toBe(true)
    expect(isMediaPath('/a/b.webm')).toBe(true)
    expect(isMediaPath('/a/b.txt')).toBe(false)
  })

  it('maps extensions to mime types', () => {
    expect(mediaMime('/a/b.png')).toBe('image/png')
    expect(mediaMime('/a/b.jpeg')).toBe('image/jpeg')
    expect(mediaMime('/a/b.mp4')).toBe('video/mp4')
    expect(mediaMime('/a/b.bin')).toBe('application/octet-stream')
  })
})