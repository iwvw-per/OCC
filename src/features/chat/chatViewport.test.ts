// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { CHAT_SURFACE_MIN_WIDTH, useChatViewportController } from './chatViewport'
import { DESKTOP_SIDEBAR_MIN_WIDTH } from '../../constants/desktopWindow'
import { themeStore } from '../../store/themeStore'

/**
 * 侧栏宽度必须是「常量」，不随视口 / 设备类型变化。
 *
 * 用户报的是：网页端侧栏比桌面端窄。根因是默认宽度按视口比例算
 * （窄屏 30%~34%，触摸设备 34%~46%），同一个浏览器窗口在不同设备上宽度不同。
 */

const SIDEBAR_DEFAULT = 288
const SIDEBAR_MAX = 480

function stubDevice({ touch }: { touch: boolean }) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: touch ? /coarse|touch/.test(query) : /hover/.test(query) && !/coarse|touch/.test(query),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

function renderAt(width: number, options: { touch?: boolean; height?: number } = {}) {
  stubDevice({ touch: options.touch ?? false })
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: options.height ?? 768 })
  return renderHook(() =>
    useChatViewportController({
      sidebarExpanded: true,
      rightPanelOpen: false,
      requestedRightPanelWidth: 450,
      // App 现在对网页端与桌面端传同一组常量
      sidebarRailWidth: 48,
      sidebarHardMinWidth: DESKTOP_SIDEBAR_MIN_WIDTH,
    }),
  )
}

afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1024 })
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 768 })
})

describe('sidebar default width', () => {
  it.each([900, 1024, 1099, 1100, 1440, 2560])('is 288px at a %ipx viewport', width => {
    // 以前 1100 以下按比例收缩；现在所有宽度一致
    expect(renderAt(width).result.current.value.layout.sidebar.requestedWidth).toBe(SIDEBAR_DEFAULT)
  })

  it('is the same on touch devices', () => {
    // 以前触摸设备用 0.34 而不是 0.30，手机/平板与桌面不一致
    expect(renderAt(1024, { touch: true }).result.current.value.layout.sidebar.requestedWidth).toBe(SIDEBAR_DEFAULT)
  })

  it('is unaffected by re-rendering at a different viewport', () => {
    const { result, rerender } = renderAt(1440)
    expect(result.current.value.layout.sidebar.requestedWidth).toBe(SIDEBAR_DEFAULT)

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 960 })
    rerender()
    expect(result.current.value.layout.sidebar.requestedWidth).toBe(SIDEBAR_DEFAULT)
  })
})

describe('sidebar maximum width', () => {
  it('does not scale with the viewport', () => {
    // 以前窄屏上限是 viewportWidth × 40%（960 → 384），现在恒为 480
    expect(renderAt(960).result.current.value.layout.sidebar.maxWidth).toBe(SIDEBAR_MAX)
    expect(renderAt(2560).result.current.value.layout.sidebar.maxWidth).toBe(SIDEBAR_MAX)
  })

  it('uses the same lower bound as the desktop toolbar needs', () => {
    // 两端顶栏是同一排 6 个按钮：下限必须容纳它们，否则网页端能拖到 160
    // 而桌面端是 228，同样的按钮在一端被挤压。
    const { result } = renderAt(1440)
    expect(result.current.value.layout.sidebar.hardMinWidth).toBe(DESKTOP_SIDEBAR_MIN_WIDTH)
    expect(result.current.value.layout.sidebar.hardMinWidth).toBe(228)
  })
})

describe('narrow windows', () => {
  it('keeps the chat surface at least its minimum width', () => {
    // 侧栏不再按比例让位；只有聊天区不足 380 时才收缩侧栏
    const { result } = renderAt(600)
    expect(result.current.value.layout.sidebar.openWidth).toBeGreaterThanOrEqual(288)
    expect(result.current.value.layout.surfaceWidth).toBeGreaterThanOrEqual(CHAT_SURFACE_MIN_WIDTH)
  })

  it('keeps the default width when there is enough room', () => {
    const { result } = renderAt(1200)
    expect(result.current.value.layout.sidebar.openWidth).toBe(SIDEBAR_DEFAULT)
  })
})

describe('mobile overlay layout', () => {
  it('keeps overlay on a landscape touch phone whose width exceeds the breakpoint', () => {
    // 844x390:宽度已过 768,但短边仍是手机尺寸 —— 不能退化成 docked 桌面布局
    const { result } = renderAt(844, { touch: true, height: 390 })
    expect(result.current.value.interaction.sidebarBehavior).toBe('overlay')
  })

  it('does not switch a narrow desktop window to overlay', () => {
    // 非触摸的桌面窄窗仍按宽度判定:844 >= 768 → docked
    const { result } = renderAt(844, { touch: false, height: 390 })
    expect(result.current.value.interaction.sidebarBehavior).toBe('docked')
  })

  it('keeps a touch tablet in docked layout', () => {
    // 1024x768 触摸:短边 768 不小于断点 → docked
    const { result } = renderAt(1024, { touch: true, height: 768 })
    expect(result.current.value.interaction.sidebarBehavior).toBe('docked')
  })

  it('keeps a touchscreen laptop (canHover + maxTouchPoints > 0) docked when window height < 768', () => {
    // 带触摸屏的 Windows 笔记本：有 hover 精细指针（preferTouchUi=false），
    // 只是 maxTouchPoints > 0。窗口拉矮（如 1200x640）时绝不能误切成手机全屏抽屉。
    const origMaxTouchPoints = navigator.maxTouchPoints
    Object.defineProperty(navigator, 'maxTouchPoints', { writable: true, configurable: true, value: 10 })
    try {
      const { result } = renderAt(1200, { touch: false, height: 640 })
      expect(result.current.value.interaction.touchCapable).toBe(true)
      expect(result.current.value.interaction.sidebarBehavior).toBe('docked')
    } finally {
      Object.defineProperty(navigator, 'maxTouchPoints', {
        writable: true,
        configurable: true,
        value: origMaxTouchPoints,
      })
    }
  })
})

describe('collapsed input dock follows the shared setting', () => {
  afterEach(() => themeStore.setCollapsedInputDock(true))

  it('is on by default on a mobile overlay', () => {
    const { result } = renderAt(420, { touch: true, height: 900 })
    // 先确认确实落到移动端 overlay 形态
    expect(result.current.value.interaction.sidebarBehavior).toBe('overlay')
    expect(result.current.value.interaction.enableCollapsedInputDock).toBe(true)
  })

  it('can be turned off on mobile (no forced capsule)', () => {
    themeStore.setCollapsedInputDock(false)
    const { result } = renderAt(420, { touch: true, height: 900 })
    expect(result.current.value.interaction.enableCollapsedInputDock).toBe(false)
  })

  it('follows the same setting on desktop', () => {
    themeStore.setCollapsedInputDock(false)
    expect(renderAt(1440).result.current.value.interaction.enableCollapsedInputDock).toBe(false)

    themeStore.setCollapsedInputDock(true)
    expect(renderAt(1440).result.current.value.interaction.enableCollapsedInputDock).toBe(true)
  })
})
