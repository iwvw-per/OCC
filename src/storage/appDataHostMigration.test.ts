import { beforeEach, describe, expect, it, vi } from 'vitest'

const LOCAL_SAVED = 'srv:local:opencode-saved-directories'
const MCODE_SAVED = 'srv:mcode:opencode-saved-directories'

function seedTwoHarnessesOnSameHost() {
  localStorage.setItem(
    'opencode-servers',
    JSON.stringify([
      { id: 'local', name: 'OC', url: 'http://127.0.0.1:4096', isDefault: true },
      { id: 'mcode', name: 'mcode', url: 'http://127.0.0.1:4097', backend: 'mcode' },
    ]),
  )
  localStorage.setItem('opencode-active-server', 'mcode')
  sessionStorage.setItem('opencode-active-server', 'mcode')
}

describe('host project storage migration', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('merges project directories from sibling harness buckets on first bind', async () => {
    seedTwoHarnessesOnSameHost()
    localStorage.setItem(
      LOCAL_SAVED,
      JSON.stringify([
        { path: '/opt/api-monitor-agent', name: 'api-monitor-agent', addedAt: 10 },
        { path: '/common', name: 'common', addedAt: 20 },
      ]),
    )
    localStorage.setItem(
      MCODE_SAVED,
      JSON.stringify([
        { path: '/common', name: 'common', addedAt: 5 },
        { path: '/only-mcode', name: 'only-mcode', addedAt: 30 },
      ]),
    )
    localStorage.setItem(
      'srv:local:opencode-hidden-projects',
      JSON.stringify(['/hidden-local']),
    )
    localStorage.setItem(
      'srv:mcode:opencode-hidden-projects',
      JSON.stringify(['/hidden-mcode']),
    )
    localStorage.setItem(
      'srv:local:opencode-recent-projects',
      JSON.stringify({ '/common': 100 }),
    )
    localStorage.setItem(
      'srv:mcode:opencode-recent-projects',
      JSON.stringify({ '/common': 200, '/only-mcode': 150 }),
    )

    const { savedDirectoriesStore, hiddenProjectsStore, recentProjectsStore } = await import('./appData')

    expect(savedDirectoriesStore.get().map(item => item.path)).toEqual([
      '/opt/api-monitor-agent',
      '/common',
      '/only-mcode',
    ])
    expect(savedDirectoriesStore.get().find(item => item.path === '/common')?.addedAt).toBe(5)
    expect(hiddenProjectsStore.get()).toEqual(['/hidden-local', '/hidden-mcode'])
    expect(recentProjectsStore.get()).toEqual({ '/common': 200, '/only-mcode': 150 })
    expect(JSON.parse(localStorage.getItem(LOCAL_SAVED) ?? '[]')).toHaveLength(3)
  })

  it('does not resurrect a removed project from the old sibling bucket', async () => {
    seedTwoHarnessesOnSameHost()
    localStorage.setItem(LOCAL_SAVED, JSON.stringify([{ path: '/a', name: 'a', addedAt: 1 }]))
    localStorage.setItem(MCODE_SAVED, JSON.stringify([{ path: '/b', name: 'b', addedAt: 2 }]))

    const appData = await import('./appData')
    expect(appData.savedDirectoriesStore.get().map(item => item.path)).toEqual(['/a', '/b'])

    appData.savedDirectoriesStore.commit(list => list.filter(item => item.path !== '/b'))
    appData.rebindAppData('mcode')

    expect(appData.savedDirectoriesStore.get().map(item => item.path)).toEqual(['/a'])
  })
})
