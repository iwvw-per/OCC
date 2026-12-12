// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { acquireAppInert, __resetAppInertForTest } from './appInert'

describe('appInert', () => {
  afterEach(() => {
    __resetAppInertForTest()
    document.body.innerHTML = ''
  })

  it('keeps the app root inert until the last holder releases', () => {
    document.body.innerHTML = '<div id="root"></div>'
    const root = document.getElementById('root') as HTMLElement

    const releaseFirst = acquireAppInert()
    const releaseSecond = acquireAppInert()

    expect(root.hasAttribute('inert')).toBe(true)
    expect(root.getAttribute('aria-hidden')).toBe('true')

    releaseFirst()
    // 仍有一层模态打开：不能过早解除
    expect(root.hasAttribute('inert')).toBe(true)

    releaseSecond()
    expect(root.hasAttribute('inert')).toBe(false)
    expect(root.hasAttribute('aria-hidden')).toBe(false)
  })

  it('is idempotent and safe without a root', () => {
    const noop = acquireAppInert()
    noop()
    expect(() => noop()).not.toThrow()

    document.body.innerHTML = '<div id="root"></div>'
    const root = document.getElementById('root') as HTMLElement
    const release = acquireAppInert()
    release()
    release()
    expect(root.hasAttribute('inert')).toBe(false)
  })
})
