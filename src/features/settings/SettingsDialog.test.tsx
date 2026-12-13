import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { SettingsDialog } from './SettingsDialog'

const notificationTargets = vi.hoisted(() => ({ mode: 'both' as 'both' | 'system' | 'sound' }))

vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ isOpen, children, ariaLabel }: { isOpen: boolean; children: React.ReactNode; ariaLabel: string }) =>
    isOpen ? <div role="dialog" aria-label={ariaLabel}>{children}</div> : null,
}))
vi.mock('../../hooks', () => ({ useIsMobile: () => false }))
vi.mock('../../utils/tauri', () => ({ isTauri: () => true }))
vi.mock('./KeybindingsSection', () => ({ KeybindingsSection: () => <div>Shortcuts content</div> }))
vi.mock('./components/AgentSettings', () => ({
  AgentSettings: () => (
    <div>
      <div
        data-setting-label="Advanced Interaction"
        onClick={event => {
          const section = (event.currentTarget as HTMLElement).nextElementSibling as HTMLElement | null
          section?.classList.toggle('grid-rows-[0fr]')
          section?.classList.toggle('grid-rows-[1fr]')
        }}
      >
        <button type="button">Advanced Interaction</button>
      </div>
      <div className="grid grid-rows-[0fr]">
        <div className="overflow-hidden">
          <div data-setting-label="Compact Inline Permission">
            <button type="button">Compact Inline Permission</button>
          </div>
        </div>
      </div>
    </div>
  ),
}))
vi.mock('./components/AppearanceSettings', () => ({
  AppearanceSettings: () => (
    <div data-setting-label="Color Mode">
      <button type="button" className="hidden">Hidden color control</button>
      <button type="button">Color control</button>
    </div>
  ),
}))
vi.mock('./components/AboutSettings', () => ({ AboutSettings: () => <div>About content</div> }))
vi.mock('./components/ChatSettings', () => ({ ChatSettings: () => <div>Chat content</div> }))
vi.mock('./components/ModelsSettings', () => ({ ModelsSettings: () => <div>Models content</div> }))
vi.mock('./components/NotificationSettings', () => ({
  NotificationSettings: () => (
    <div>
      <div data-setting-label="System Notifications"><button type="button">System settings</button></div>
      {notificationTargets.mode !== 'sound' && (
        <div data-setting-label="Session Completed" data-setting-context="Notification Types"><button type="button">System event control</button></div>
      )}
      {notificationTargets.mode !== 'system' && (
        <div data-setting-label="Session Completed" data-setting-context="Event Sounds"><button type="button">Sound event control</button></div>
      )}
      <div data-setting-label="Sound Settings"><button type="button">Sound settings</button></div>
    </div>
  ),
}))
vi.mock('./components/ServiceSettings', () => ({ ServiceSettings: () => <div>Service content</div> }))
vi.mock('./components/ServersSettings', () => ({ ServersSettings: () => <div>Servers content</div> }))
vi.mock('./components/WorkspaceSettings', () => ({ WorkspaceSettings: () => <div>Workspace content</div> }))
vi.mock('./components/ConfigSettings', () => ({ ConfigSettings: () => <div>Config content</div> }))
vi.mock('./components/OpenCodeCapabilities', () => ({ OpenCodeCapabilities: () => <div>Capabilities content</div> }))

describe('SettingsDialog search', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    notificationTargets.mode = 'both'
    vi.stubGlobal('__APP_VERSION__', 'test')
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => window.setTimeout(() => callback(0), 0))
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => clearTimeout(id))
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.scrollTo = vi.fn()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('restores categories and jumps to a highlighted search result', async () => {
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    expect(screen.getByText('Core')).toBeInTheDocument()
    expect(screen.getByText('Advanced')).toBeInTheDocument()

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Color Mode' } })
    fireEvent.click(screen.getByRole('option', { name: /Color Mode/ }))
    await act(async () => vi.advanceTimersByTime(1))

    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Color control').parentElement).toHaveClass('settings-search-highlight')
    expect(screen.getByRole('button', { name: 'Color control' })).toHaveFocus()
  })

  it('distinguishes duplicate setting labels by their subgroup', async () => {
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Session Completed' } })
    fireEvent.click(screen.getByRole('option', { name: /Session Completed.*Event Sounds/ }))
    await act(async () => vi.advanceTimersByTime(1))

    expect(screen.getByText('Sound event control').parentElement).toHaveClass('settings-search-highlight')
    expect(screen.getByRole('button', { name: 'Sound event control' })).toHaveFocus()
  })

  it.each([
    { mode: 'sound' as const, context: 'Notification Types', fallback: 'System settings' },
    { mode: 'system' as const, context: 'Event Sounds', fallback: 'Sound settings' },
  ])('uses the $context fallback when its conditional target is absent', async ({ mode, context, fallback }) => {
    notificationTargets.mode = mode
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Session Completed' } })
    fireEvent.click(screen.getByRole('option', { name: new RegExp(`Session Completed.*${context}`) }))
    await act(async () => vi.advanceTimersByTime(1))

    expect(screen.getByText(fallback).parentElement).toHaveClass('settings-search-highlight')
    expect(screen.getByRole('button', { name: fallback })).toHaveFocus()
  })

  it('exposes and opens the Capabilities tab', async () => {
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    // 回归:能力中心页签必须真的出现在导航里(曾因漏加 TAB_IDS 而不可见)
    const tab = screen.getByRole('tab', { name: 'Capabilities' })
    expect(tab).toBeInTheDocument()

    fireEvent.click(tab)
    await act(async () => vi.advanceTimersByTime(1))
    expect(screen.getByText('Capabilities content')).toBeInTheDocument()
  })

  it('finds the Capabilities tab through search', async () => {
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Capabilities' } })
    fireEvent.click(screen.getByRole('option', { name: /Capabilities/ }))
    await act(async () => vi.advanceTimersByTime(1))

    expect(screen.getByRole('tab', { name: 'Capabilities' })).toHaveAttribute('aria-selected', 'true')
  })

  it('cancels a pending highlight when the dialog closes', async () => {
    const { rerender } = render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView)
    scrollIntoView.mockClear()

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Color Mode' } })
    fireEvent.click(screen.getByRole('option', { name: /Color Mode/ }))
    rerender(<SettingsDialog isOpen={false} onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(10))

    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('expands a collapsed section before highlighting a search result inside it', async () => {
    render(<SettingsDialog isOpen onClose={vi.fn()} />)
    await act(async () => vi.advanceTimersByTime(1))

    const input = screen.getByRole('combobox', { name: 'Search settings' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Compact Inline Permission' } })
    fireEvent.click(screen.getByRole('option', { name: /Compact Inline Permission/ }))
    await act(async () => vi.advanceTimersByTime(60))

    const row = document.querySelector<HTMLElement>('[data-setting-label="Compact Inline Permission"]')
    expect(row).not.toBeNull()

    // 目标在默认收起的「高级交互」分区里：跳转必须先把它展开，否则高亮落在 0 高度行上
    let collapsed = false
    for (let node = row!.parentElement; node; node = node.parentElement) {
      if (node.classList.contains('grid-rows-[0fr]')) {
        collapsed = true
        break
      }
    }
    expect(collapsed).toBe(false)
    expect(row).toHaveClass('settings-search-highlight')
  })
})
