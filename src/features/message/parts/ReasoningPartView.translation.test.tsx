import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReasoningPartView } from './ReasoningPartView'
import { reasoningTranslationStore } from '../../../store/reasoningTranslationStore'
import { clearTranslationCache } from '../../../utils/reasoningTranslator'
import type { ReasoningPart } from '../../../types/message'

let mockReasoningDisplayMode: 'italic' | 'markdown' | 'capsule' | 'ticker' | 'block' = 'markdown'

vi.mock('../../../hooks', () => ({
  useDelayedRender: (show: boolean) => show,
  useDisclosureScrollLock: () => ({
    rootRef: () => undefined,
    headerRef: () => undefined,
    withScrollLock: (action: () => void) => action(),
  }),
  useCompositorExpand: (open: boolean) => ({
    contentRef: () => undefined,
    layoutOpen: open,
    keepMounted: open,
    panelClassName: '',
  }),
}))

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ reasoningDisplayMode: mockReasoningDisplayMode }),
}))

vi.mock('../../../components/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown-content">{content}</div>,
}))

function makePart(id: string, text: string): ReasoningPart {
  return {
    id,
    sessionID: 'session-1',
    messageID: 'message-1',
    type: 'reasoning',
    text,
    time: { start: 1, end: 100 },
  } as unknown as ReasoningPart
}

describe('ReasoningPartView machine translation', () => {
  beforeEach(() => {
    localStorage.clear()
    clearTranslationCache()
    reasoningTranslationStore.reloadFromStorage()
    mockReasoningDisplayMode = 'markdown'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not translate or render toolbar when disabled', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    render(
      <ReasoningPartView
        part={makePart('r-disabled', 'Line 1\n\nLine 2')}
        isStreaming={false}
        defaultExpanded={true}
      />,
    )

    expect(screen.queryByRole('button', { name: 'View original' })).not.toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not translate while collapsed, and translates once expanded with original/translation toggle', async () => {
    reasoningTranslationStore.setEnabled(true)
    reasoningTranslationStore.setProvider('bing')
    reasoningTranslationStore.setTargetLanguage('zh')

    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const [source] = JSON.parse(String(init?.body)) as [string]
      return new Response(JSON.stringify([{ translations: [{ text: `译文:${source}` }] }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchSpy)

    render(
      <ReasoningPartView
        part={makePart('r-toggle', 'Check auth.ts\n\nCheck timeout.')}
        isStreaming={false}
        defaultExpanded={false}
      />,
    )

    expect(fetchSpy).not.toHaveBeenCalled()

    // Expand reasoning
    fireEvent.click(screen.getByRole('button', { expanded: false }))

    await waitFor(() => {
      expect(screen.getByTestId('markdown-content')).toHaveTextContent('译文:Check auth.ts 译文:Check timeout.')
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    // Toggle to original
    fireEvent.click(screen.getByRole('button', { name: 'View original' }))
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Check auth.ts Check timeout.')
    expect(screen.getByRole('button', { name: 'View translation' })).toBeInTheDocument()

    // Toggle back to translation
    fireEvent.click(screen.getByRole('button', { name: 'View translation' }))
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('译文:Check auth.ts 译文:Check timeout.')
  })

  it('shows original with retry button on failure and recovers on retry', async () => {
    reasoningTranslationStore.setEnabled(true)
    reasoningTranslationStore.setProvider('google')
    reasoningTranslationStore.setTargetLanguage('zh')

    let calls = 0
    const fetchSpy = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return new Response('rate limit', { status: 429 })
      }
      return new Response(JSON.stringify([[['检查超时设置', 'Check timeout']]]), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    render(
      <ReasoningPartView
        part={makePart('r-retry', 'Check timeout\nSecond line')}
        isStreaming={false}
        defaultExpanded={true}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('Translation failed. Showing the original.')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'View translation' })).toBeDisabled()
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Check timeout Second line')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(screen.getByTestId('markdown-content')).toHaveTextContent('检查超时设置')
    })
    expect(screen.queryByText('Translation failed. Showing the original.')).not.toBeInTheDocument()
  })
})
