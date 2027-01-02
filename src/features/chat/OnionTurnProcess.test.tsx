import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchTurnProjection: vi.fn(),
  fetchBlockProjection: vi.fn(),
  fetchPartProjection: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../../api/onionProjection', () => ({
  fetchTurnProjection: (...args: unknown[]) => mocks.fetchTurnProjection(...args),
  fetchBlockProjection: (...args: unknown[]) => mocks.fetchBlockProjection(...args),
  fetchPartProjection: (...args: unknown[]) => mocks.fetchPartProjection(...args),
}))

import { OnionTurnProcess } from './OnionTurnProcess'
import { resetOnionProjectionStoreForTest } from '../../store/onionProjectionStore'

const block1 = {
  id: 'block:u1:read-group:part:a1:call_1',
  depth: 1,
  kind: 'read-group',
  summary: { title: '读取 × 2', preview: 'src/a.ts', status: 'completed', stats: { toolCount: 2 } },
  childCount: 2,
  expand: { nodeId: 'block:u1:read-group:part:a1:call_1', layer: 'block' },
}
const block2 = {
  id: 'block:u1:shell-group:part:a1:call_2',
  depth: 1,
  kind: 'shell-group',
  summary: { title: '命令 × 1', preview: 'npm test', status: 'completed' },
  childCount: 1,
  expand: { nodeId: 'block:u1:shell-group:part:a1:call_2', layer: 'block' },
}
const row1 = {
  id: 'part:a1:call_1',
  depth: 2,
  kind: 'tool',
  summary: { title: 'read', preview: 'src/a.ts', resultPreview: 'output text', status: 'completed' },
  childCount: 0,
  expand: { nodeId: 'part:a1:call_1', layer: 'part' },
}
const row2 = {
  id: 'part:a1:call_2',
  depth: 2,
  kind: 'tool',
  summary: { title: 'read', preview: 'src/b.ts', status: 'completed' },
  childCount: 0,
  expand: { nodeId: 'part:a1:call_2', layer: 'part' },
}

function turnPage(children: unknown[], cursor?: string) {
  return {
    projectionVersion: 1,
    revision: '2:a1',
    turn: { id: 'u1', turnId: 't1', userMessageId: 'u1' },
    node: { id: 'turn:u1', depth: 0, kind: 'turn', summary: { title: 'q' }, childCount: 2 },
    children,
    page: { total: 2, hasMore: Boolean(cursor), ...(cursor ? { cursor } : {}) },
  }
}

describe('OnionTurnProcess', () => {
  beforeEach(() => {
    resetOnionProjectionStoreForTest()
    localStorage.clear()
    mocks.fetchTurnProjection.mockReset()
    mocks.fetchBlockProjection.mockReset()
    mocks.fetchPartProjection.mockReset()
  })

  it('loads blocks lazily and only fetches block/part detail on expand', async () => {
    mocks.fetchTurnProjection.mockResolvedValueOnce(turnPage([block1], '1')).mockResolvedValueOnce(turnPage([block2]))
    mocks.fetchBlockProjection.mockResolvedValueOnce({
      projectionVersion: 1,
      revision: '2:a1',
      node: block1,
      children: [row1, row2],
      page: { total: 2, hasMore: false },
    })
    mocks.fetchPartProjection.mockResolvedValueOnce({
      projectionVersion: 1,
      revision: '2:a1',
      node: { id: 'part:a1:call_1', depth: 3, kind: 'tool', summary: { title: 'read' }, childCount: 0 },
      detail: {
        messageId: 'a1',
        partId: 'part:a1:call_1',
        kind: 'tool',
        toolName: 'read',
        input: { value: '{"file_path":"src/a.ts"}', totalChars: 25, truncated: false, nextOffset: null },
        output: { value: 'output text', totalChars: 11, truncated: false, nextOffset: null },
        hasMore: false,
        nextOffset: null,
      },
    })

    render(<OnionTurnProcess sessionId="srv::ses_1" serverId="srv" turnKey="u1" />)

    const blockRow = await screen.findByTestId('onion-block-row')
    expect(within(blockRow).getByText('读取 × 2')).toBeInTheDocument()
    expect(mocks.fetchBlockProjection).not.toHaveBeenCalled()
    expect(mocks.fetchPartProjection).not.toHaveBeenCalled()

    // L1 load more
    fireEvent.click(screen.getByText('onion.loadMore'))
    await waitFor(() =>
      expect(mocks.fetchTurnProjection).toHaveBeenLastCalledWith('srv::ses_1', 'u1', {
        serverId: 'srv',
        cursor: '1',
      }),
    )
    await waitFor(() => expect(screen.getAllByTestId('onion-block-row')).toHaveLength(2))

    // Expand block -> L2
    const firstBlock = screen.getAllByTestId('onion-block-row')[0]
    fireEvent.click(within(firstBlock).getByRole('button'))
    await waitFor(() =>
      expect(mocks.fetchBlockProjection).toHaveBeenCalledWith('srv::ses_1', 'u1', block1.id, { serverId: 'srv' }),
    )
    const partRows = await screen.findAllByTestId('onion-part-row')
    const partRow = partRows[0]
    expect(within(partRow).getByText('read')).toBeInTheDocument()
    expect(mocks.fetchPartProjection).not.toHaveBeenCalled()

    // Expand tool -> L3
    fireEvent.click(within(partRow).getByRole('button'))
    await waitFor(() =>
      expect(mocks.fetchPartProjection).toHaveBeenCalledWith('srv::ses_1', 'part:a1:call_1', {
        serverId: 'srv',
        turnKey: 'u1',
      }),
    )
    await waitFor(() => expect(screen.getByText('output text', { selector: 'pre' })).toBeInTheDocument())
  })
})
