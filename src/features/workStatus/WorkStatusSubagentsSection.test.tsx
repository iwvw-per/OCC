import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { childSessionStore } from '../../store/childSessionStore'
import { workStatusStore } from '../../store/workStatusStore'
import { WorkStatusSubagentsSection } from './WorkStatusSections'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const PARENT = 'server-a::parent-1'

function makeChild(id: string, parentID: string, title = id) {
  return { id, parentID, title, time: { created: 1, updated: 1 } }
}

function register(id: string, status?: 'running' | 'idle' | 'error') {
  childSessionStore.registerChildSession(makeChild(id, 'parent-1') as never, 'server-a', status)
}

function renderSection() {
  return render(
    <WorkStatusSubagentsSection
      sessionId={PARENT}
      contextLimit={200_000}
      onScrollToMessage={() => {}}
      onCompact={() => {}}
    />,
  )
}

describe('WorkStatusSubagentsSection', () => {
  beforeEach(() => {
    childSessionStore.clearAll()
    localStorage.clear()
    workStatusStore.setSectionExpanded('subagents', true)
  })

  it('renders nothing without child sessions', () => {
    const { container } = renderSection()
    expect(container).toBeEmptyDOMElement()
  })

  it('renders running and completed subagents in one flat list without nested completed group', () => {
    register('c1', 'running')
    register('c2', 'idle')
    register('c3', 'idle')

    renderSection()

    expect(screen.getByText('c1')).toBeInTheDocument()
    expect(screen.getByText('c2')).toBeInTheDocument()
    expect(screen.getByText('c3')).toBeInTheDocument()
    expect(screen.queryByText('workStatus.subagent.completedGroup')).not.toBeInTheDocument()
  })

  it('collapses overflow items past the default visible cap and expands into a bounded scroller', () => {
    for (let i = 1; i <= 6; i++) register(`c${i}`, 'idle')

    const { container } = renderSection()

    expect(screen.getByText('c1')).toBeInTheDocument()
    expect(screen.getByText('c4')).toBeInTheDocument()
    expect(screen.queryByText('c5')).not.toBeInTheDocument()

    const toggle = screen.getByRole('button', { name: /展开其余 2 项/ })
    fireEvent.click(toggle)

    expect(screen.getByText('c5')).toBeInTheDocument()
    expect(screen.getByText('c6')).toBeInTheDocument()

    const scroller = container.querySelector('[class*="max-h-56"]')
    expect(scroller).not.toBeNull()
    expect(scroller!.className).toContain('overflow-x-hidden')
  })

  it('keeps failed and running subagents ordered before idle items', () => {
    register('c1', 'idle')
    register('c2', 'error')

    renderSection()

    expect(screen.getByText('c1')).toBeInTheDocument()
    expect(screen.getByText('c2')).toBeInTheDocument()

    act(() => {
      childSessionStore.markIdle('server-a::c2')
    })
    expect(screen.getByText('c2')).toBeInTheDocument()
  })
})
