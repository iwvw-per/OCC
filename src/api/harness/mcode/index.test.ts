import { describe, expect, it } from 'vitest'
import { mcodeHarness } from './index'

describe('mcode command list', () => {
  it('exposes built-in /goal in the slash command panel', async () => {
    const commands = await mcodeHarness.command.listCommands('srv', { directory: '/w' })
    expect(commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'goal',
          description: expect.stringContaining('/goal'),
        }),
      ]),
    )
  })
})
