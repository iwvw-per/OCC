import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { PaneInputDock } from './PaneInputDock'

// InputBox 较重(网络、store、大量子组件),这里只保留 topAccessory 渲染,
// 让测试聚焦「欢迎层可见性」这一条接线。
vi.mock('./InputBox', () => ({
  InputBox: ({ topAccessory }: { topAccessory?: ReactNode }) => (
    <div data-testid="input-box">{topAccessory}</div>
  ),
}))

vi.mock('../../contexts/useDirectory', () => ({
  useDirectory: () => ({
    currentDirectory: '',
    savedDirectories: [{ path: '/repo', name: 'Repo', addedAt: 1 }],
    addDirectory: vi.fn(),
    registerDirectory: vi.fn(),
    removeDirectory: vi.fn(),
    reorderDirectories: vi.fn(),
    setCurrentDirectory: vi.fn(),
    pathInfo: null,
    sidebarExpanded: false,
    setSidebarExpanded: vi.fn(),
    recentProjects: {},
  }),
}))

function renderDock(overrides: { showWelcome: boolean; welcomeHeroActive?: boolean; topAccessory?: ReactNode }) {
  const { container } = render(
    <PaneInputDock
      inputBoxWrapperRef={{ current: null }}
      hostSlideSwitching={false}
      showCompactShell={false}
      showWelcome={overrides.showWelcome}
      welcomeHeroActive={overrides.welcomeHeroActive}
      chatContentHeight={800}
      inputBoxHeight={120}
      showCancelHint={false}
      fullAutoHint={null}
      isSubtaskPane={false}
      welcomeDirectory="/repo"
      onWelcomeSelectProject={vi.fn()}
      onWelcomeClearProject={vi.fn()}
      onWelcomeAddProject={vi.fn()}
      topAccessory={overrides.topAccessory}
      inputBoxProps={{ paneId: 'pane-test', onSend: vi.fn() }}
    />,
  )
  return container
}

describe('PaneInputDock 欢迎层可见性', () => {
  it('welcomeHeroActive 缺省时跟随 showWelcome(显示欢迎语与项目 pill)', () => {
    const container = renderDock({ showWelcome: true })
    expect(container.querySelector('[data-welcome-layer] h1')).not.toBeNull()
    expect(container.textContent).toContain('Repo')
  })

  it('输入框浮层打开(welcomeHeroActive=false)时欢迎层与项目 pill 一并退场', () => {
    const container = renderDock({ showWelcome: true, welcomeHeroActive: false })
    expect(container.querySelector('[data-welcome-layer] h1')).toBeNull()
    expect(container.textContent).not.toContain('Repo')
  })

  it('存在 topAccessory 时欢迎态仍显示项目 pill', () => {
    const container = renderDock({
      showWelcome: true,
      topAccessory: <div data-testid="extra-accessory">extra</div>,
    })
    expect(container.querySelector('[data-testid="extra-accessory"]')).not.toBeNull()
    expect(container.textContent).toContain('extra')
    expect(container.textContent).toContain('Repo')
  })
})
