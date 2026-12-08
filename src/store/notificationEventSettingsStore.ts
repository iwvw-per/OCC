import { useSyncExternalStore } from 'react'
import type { NotificationType } from './notificationStore'
import { writeStorageJson } from '../utils/storageUtils'

export interface NotificationEventConfig {
  systemEnabled: boolean
}

export interface NotificationEventSettings {
  events: Record<NotificationType, NotificationEventConfig>
  /** Android 16 实况通知（ColorOS 流体云）开关 */
  liveUpdateEnabled: boolean
}

export interface NotificationEventSettingsBackup {
  events: Record<NotificationType, NotificationEventConfig>
  liveUpdateEnabled?: boolean
}

type Subscriber = () => void

const STORAGE_KEY = 'opencode:notification-event-settings'

function createDefaultSettings(): NotificationEventSettings {
  return {
    events: {
      completed: { systemEnabled: true },
      permission: { systemEnabled: true },
      question: { systemEnabled: true },
      error: { systemEnabled: true },
    },
    liveUpdateEnabled: true,
  }
}

function loadSettings(): NotificationEventSettings {
  const defaults = createDefaultSettings()

  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaults

    const parsed = JSON.parse(raw)
    return {
      events: {
        completed: {
          systemEnabled:
            typeof parsed?.events?.completed?.systemEnabled === 'boolean'
              ? parsed.events.completed.systemEnabled
              : defaults.events.completed.systemEnabled,
        },
        permission: {
          systemEnabled:
            typeof parsed?.events?.permission?.systemEnabled === 'boolean'
              ? parsed.events.permission.systemEnabled
              : defaults.events.permission.systemEnabled,
        },
        question: {
          systemEnabled:
            typeof parsed?.events?.question?.systemEnabled === 'boolean'
              ? parsed.events.question.systemEnabled
              : defaults.events.question.systemEnabled,
        },
        error: {
          systemEnabled:
            typeof parsed?.events?.error?.systemEnabled === 'boolean'
              ? parsed.events.error.systemEnabled
              : defaults.events.error.systemEnabled,
        },
      },
      liveUpdateEnabled:
        typeof parsed?.liveUpdateEnabled === 'boolean' ? parsed.liveUpdateEnabled : defaults.liveUpdateEnabled,
    }
  } catch {
    return defaults
  }
}

function normalizeSettings(raw: unknown): NotificationEventSettings {
  const defaults = createDefaultSettings()
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined

  return {
    events: {
      completed: {
        systemEnabled:
          typeof parsed?.events === 'object' &&
          parsed.events &&
          typeof (parsed.events as Record<string, unknown>).completed === 'object' &&
          typeof ((parsed.events as Record<string, unknown>).completed as Record<string, unknown>).systemEnabled ===
            'boolean'
            ? (((parsed.events as Record<string, unknown>).completed as Record<string, unknown>)
                .systemEnabled as boolean)
            : defaults.events.completed.systemEnabled,
      },
      permission: {
        systemEnabled:
          typeof parsed?.events === 'object' &&
          parsed.events &&
          typeof (parsed.events as Record<string, unknown>).permission === 'object' &&
          typeof ((parsed.events as Record<string, unknown>).permission as Record<string, unknown>).systemEnabled ===
            'boolean'
            ? (((parsed.events as Record<string, unknown>).permission as Record<string, unknown>)
                .systemEnabled as boolean)
            : defaults.events.permission.systemEnabled,
      },
      question: {
        systemEnabled:
          typeof parsed?.events === 'object' &&
          parsed.events &&
          typeof (parsed.events as Record<string, unknown>).question === 'object' &&
          typeof ((parsed.events as Record<string, unknown>).question as Record<string, unknown>).systemEnabled ===
            'boolean'
            ? (((parsed.events as Record<string, unknown>).question as Record<string, unknown>)
                .systemEnabled as boolean)
            : defaults.events.question.systemEnabled,
      },
      error: {
        systemEnabled:
          typeof parsed?.events === 'object' &&
          parsed.events &&
          typeof (parsed.events as Record<string, unknown>).error === 'object' &&
          typeof ((parsed.events as Record<string, unknown>).error as Record<string, unknown>).systemEnabled ===
            'boolean'
            ? (((parsed.events as Record<string, unknown>).error as Record<string, unknown>).systemEnabled as boolean)
            : defaults.events.error.systemEnabled,
      },
    },
    liveUpdateEnabled:
      typeof parsed?.liveUpdateEnabled === 'boolean' ? parsed.liveUpdateEnabled : defaults.liveUpdateEnabled,
  }
}

class NotificationEventSettingsStore {
  private state: NotificationEventSettings = loadSettings()
  private subscribers = new Set<Subscriber>()

  subscribe = (callback: Subscriber): (() => void) => {
    this.subscribers.add(callback)
    return () => this.subscribers.delete(callback)
  }

  getSnapshot = (): NotificationEventSettings => this.state

  private notify() {
    this.subscribers.forEach(cb => cb())
  }

  private persist() {
    writeStorageJson(STORAGE_KEY, this.state)
  }

  isSystemEnabled(type: NotificationType): boolean {
    return this.state.events[type]?.systemEnabled !== false
  }

  setSystemEnabled(type: NotificationType, systemEnabled: boolean) {
    this.state = {
      ...this.state,
      events: {
        ...this.state.events,
        [type]: { systemEnabled },
      },
    }
    this.persist()
    this.notify()
  }

  isLiveUpdateEnabled(): boolean {
    return this.state.liveUpdateEnabled !== false
  }

  setLiveUpdateEnabled(liveUpdateEnabled: boolean) {
    this.state = { ...this.state, liveUpdateEnabled }
    this.persist()
    this.notify()
  }

  replaceSettings(settings: NotificationEventSettings) {
    this.state = settings
    this.persist()
    this.notify()
  }
}

export const notificationEventSettingsStore = new NotificationEventSettingsStore()

export function exportNotificationEventSettingsBackup(): NotificationEventSettingsBackup {
  return normalizeSettings(notificationEventSettingsStore.getSnapshot())
}

export function importNotificationEventSettingsBackup(raw: unknown): void {
  // 只写 localStorage 会让 UI 与后续导出继续用旧内存值（导入的配置反被覆盖）
  notificationEventSettingsStore.replaceSettings(normalizeSettings(raw))
}

export function useNotificationEventSettings(): NotificationEventSettings {
  return useSyncExternalStore(notificationEventSettingsStore.subscribe, notificationEventSettingsStore.getSnapshot)
}
