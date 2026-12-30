import { useSyncExternalStore } from 'react'
import type { ModelInfo } from '../types/ui'
import { serverStorage } from '../utils/perServerStorage'
import { getModelKey } from '../utils/modelUtils'
import { serverStore } from './serverStore'

type Listener = () => void

const STORAGE_KEY_HIDDEN_MODELS = 'hidden-model-keys'
const STORAGE_KEY_KNOWN_MODELS = 'known-model-keys'
const STORAGE_KEY_HIDDEN_PROVIDERS = 'hidden-provider-names'

function loadStringList(key: string, serverId: string): string[] {
  const stored = serverStorage.getJSON<unknown>(key, serverId)
  if (!Array.isArray(stored)) return []
  return stored.filter((item): item is string => typeof item === 'string')
}

interface ServerVisibilityState {
  hiddenModelKeys: Set<string>
  knownModelKeys: Set<string>
  hiddenProviders: Set<string>
  snapshot: string[]
  providerSnapshot: string[]
}

class ModelVisibilityStore {
  private states = new Map<string, ServerVisibilityState>()
  private listeners = new Set<Listener>()

  constructor() {
    this.getState(serverStore.getActiveServerId())
    serverStore.onServerChange(serverId => {
      this.reload(serverId)
      this.emit()
    })
  }

  private createState(serverId: string): ServerVisibilityState {
    const hiddenModelKeys = new Set(loadStringList(STORAGE_KEY_HIDDEN_MODELS, serverId))
    const knownModelKeys = new Set(loadStringList(STORAGE_KEY_KNOWN_MODELS, serverId))
    const hiddenProviders = new Set(loadStringList(STORAGE_KEY_HIDDEN_PROVIDERS, serverId))
    return {
      hiddenModelKeys,
      knownModelKeys,
      hiddenProviders,
      snapshot: Array.from(hiddenModelKeys).sort(),
      providerSnapshot: Array.from(hiddenProviders).sort(),
    }
  }

  private getState(serverId: string): ServerVisibilityState {
    const existing = this.states.get(serverId)
    if (existing) return existing
    const created = this.createState(serverId)
    this.states.set(serverId, created)
    return created
  }

  private emit() {
    this.listeners.forEach(listener => listener())
  }

  private commit(serverId: string) {
    const state = this.getState(serverId)
    state.snapshot = Array.from(state.hiddenModelKeys).sort()
    serverStorage.setJSON(STORAGE_KEY_HIDDEN_MODELS, state.snapshot, serverId)
    this.emit()
  }

  private commitProviders(serverId: string) {
    const state = this.getState(serverId)
    state.providerSnapshot = Array.from(state.hiddenProviders).sort()
    serverStorage.setJSON(STORAGE_KEY_HIDDEN_PROVIDERS, state.providerSnapshot, serverId)
    this.emit()
  }

  private reload(serverId: string) {
    this.states.set(serverId, this.createState(serverId))
  }

  private persistKnown(serverId: string) {
    const state = this.getState(serverId)
    serverStorage.setJSON(STORAGE_KEY_KNOWN_MODELS, Array.from(state.knownModelKeys).sort(), serverId)
  }

  /** 当前服务器是否已经有历史已知模型基线（用于区分全新安装与老用户）。 */
  hasKnownModels(serverId: string = serverStore.getActiveServerId()): boolean {
    return this.getState(serverId).knownModelKeys.size > 0
  }

  /**
   * 记录已见过的模型;上游新增的模型默认关闭,避免端点自动更新后
   * 选择器里突然冒出一堆没验证过的模型。
   *
   * 首次运行(已知集合为空)时把当前模型全部视为已知、不隐藏任何模型,
   * 否则全新安装会一个可选模型都没有。
   */
  syncKnownModels(models: ModelInfo[], serverId: string = serverStore.getActiveServerId()) {
    const keys = models.map(getModelKey)
    if (keys.length === 0) return
    const state = this.getState(serverId)

    if (state.knownModelKeys.size === 0) {
      keys.forEach(key => state.knownModelKeys.add(key))
      this.persistKnown(serverId)
      return
    }

    const newKeys: string[] = []
    for (const key of keys) {
      if (state.knownModelKeys.has(key)) continue
      state.knownModelKeys.add(key)
      newKeys.push(key)
    }

    if (newKeys.length === 0) return
    this.persistKnown(serverId)

    // 整组模型都是新的(例如端点整体改名):按新装处理,全部保持可见,
    // 否则一次改名就会把用户原来启用的模型全关掉。
    if (newKeys.length === keys.length) return

    let hiddenChanged = false
    for (const key of newKeys) {
      if (!state.hiddenModelKeys.has(key)) {
        state.hiddenModelKeys.add(key)
        hiddenChanged = true
      }
    }
    if (!hiddenChanged) return

    // 兜底:若默认关闭后一个可见模型都不剩,保留第一个新模型
    if (keys.every(key => state.hiddenModelKeys.has(key))) {
      state.hiddenModelKeys.delete(newKeys[0])
    }
    this.commit(serverId)
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 从 localStorage 重读(供偏好同步拉取后调用)。 */
  reloadFromStorage() {
    this.states.clear()
    this.getState(serverStore.getActiveServerId())
    this.emit()
  }

  getSnapshot = (serverId?: string): string[] =>
    this.getState(serverId ?? serverStore.getActiveServerId()).snapshot

  getProviderSnapshot = (serverId?: string): string[] =>
    this.getState(serverId ?? serverStore.getActiveServerId()).providerSnapshot

  isVisible(model: ModelInfo | string, serverId: string = serverStore.getActiveServerId()): boolean {
    const key = typeof model === 'string' ? model : getModelKey(model)
    return !this.getState(serverId).hiddenModelKeys.has(key)
  }

  setVisible(model: ModelInfo | string, visible: boolean, serverId: string = serverStore.getActiveServerId()) {
    const key = typeof model === 'string' ? model : getModelKey(model)
    const state = this.getState(serverId)
    let changed = false
    if (visible) {
      changed = state.hiddenModelKeys.delete(key)
    } else if (!state.hiddenModelKeys.has(key)) {
      state.hiddenModelKeys.add(key)
      changed = true
    }
    if (!changed) return
    this.commit(serverId)
  }

  setManyVisible(models: ModelInfo[], visible: boolean, serverId: string = serverStore.getActiveServerId()) {
    const state = this.getState(serverId)
    let changed = false
    for (const model of models) {
      const key = getModelKey(model)
      if (visible) {
        changed = state.hiddenModelKeys.delete(key) || changed
      } else if (!state.hiddenModelKeys.has(key)) {
        state.hiddenModelKeys.add(key)
        changed = true
      }
    }
    if (!changed) return
    this.commit(serverId)
  }

  isProviderVisible(providerName: string, serverId: string = serverStore.getActiveServerId()): boolean {
    return !this.getState(serverId).hiddenProviders.has(providerName)
  }

  setProviderVisible(providerName: string, visible: boolean, serverId: string = serverStore.getActiveServerId()) {
    const state = this.getState(serverId)
    let changed = false
    if (visible) {
      changed = state.hiddenProviders.delete(providerName)
    } else if (!state.hiddenProviders.has(providerName)) {
      state.hiddenProviders.add(providerName)
      changed = true
    }
    if (!changed) return
    this.commitProviders(serverId)
  }
}

export const modelVisibilityStore = new ModelVisibilityStore()

export function useHiddenModelKeys(serverId?: string): string[] {
  return useSyncExternalStore(modelVisibilityStore.subscribe, () =>
    modelVisibilityStore.getSnapshot(serverId),
  )
}

export function useHiddenProviderNames(serverId?: string): string[] {
  return useSyncExternalStore(modelVisibilityStore.subscribe, () =>
    modelVisibilityStore.getProviderSnapshot(serverId),
  )
}
