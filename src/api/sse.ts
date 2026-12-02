export interface SseTextParser {
  push(chunk: string): string[]
  /**
   * 流结束时取出缓冲区里最后一帧。
   *
   * SSE 约定每帧以空行结束,但服务端断开时最后一帧可能没有结尾空行;
   * 不 flush 就会丢掉它(例如 `log.synced` 水位或最后一条事件)。
   */
  flush(): string[]
}

function parseBlocks(blocks: string[]): string[] {
  const events: string[] = []

  for (const block of blocks) {
    const dataLines: string[] = []

    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue
      dataLines.push(line[5] === ' ' ? line.slice(6) : line.slice(5))
    }

    if (dataLines.length > 0) {
      events.push(dataLines.join('\n'))
    }
  }

  return events
}

export function createSseTextParser(): SseTextParser {
  let buffer = ''

  return {
    push(chunk: string) {
      if (!chunk) return []

      buffer += chunk
      buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''

      return parseBlocks(blocks)
    },

    flush() {
      const rest = buffer
      buffer = ''
      if (!rest.trim()) return []
      return parseBlocks([rest])
    },
  }
}