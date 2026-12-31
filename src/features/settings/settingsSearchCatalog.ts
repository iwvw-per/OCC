import type { SettingsTab } from './SettingsDialog'

export interface SettingsSearchDefinition {
  tab: SettingsTab
  labelKey: string
  targetKey?: string
  fallbackKey?: string
  contextKey?: string
}

export interface SearchMenuItem {
  id: string
  label: string
  tabLabel: string
  description?: string
  searchText?: string
}

export interface SettingsSearchItem extends SearchMenuItem {
  tab: SettingsTab
  targetLabel: string
  fallbackLabel?: string
  targetContext?: string
}

const definitions = (tab: SettingsTab, labelKeys: string[]): SettingsSearchDefinition[] =>
  labelKeys.map(labelKey => ({ tab, labelKey }))

export const SETTINGS_SEARCH_DEFINITIONS: SettingsSearchDefinition[] = [
  ...definitions('servers', ['servers.connections']),
  ...definitions('models', ['models.visibility']),
  ...definitions('mcode', [
    'mcodeSettings.title',
    'mcodeProviders.title',
    'mcodeAgents.title',
    'mcodeHooks.title',
    'mcodeSkillEvolve.title',
    'mcodeModelAccess.title',
    'mcodeProjects.title',
  ]),
  ...definitions('agent', [
    'agent.behavior',
    'agent.toolInteraction',
    'chat.alwaysAllowMode',
    'chat.approvePendingOnFullAuto',
    'chat.questionAutoSelect',
    'chat.sessionAutoResume',
    'chat.inlineToolRequests',
    'chat.processCollapse',
    'chat.stepDetail.title',
    'chat.thinkingDisplay',
    'chat.reasoningTranslation',
    'agent.toolAdvanced',
  ]),
  ...['chat.reasoningTranslationProvider', 'chat.reasoningTranslationTargetLang'].map(labelKey => ({
    tab: 'agent' as const,
    labelKey,
    fallbackKey: 'chat.reasoningTranslation',
  })),
  ...['chat.compactInlinePermission', 'chat.toolCardStyle'].map(labelKey => ({
    tab: 'agent' as const,
    labelKey,
    fallbackKey: 'agent.toolAdvanced',
  })),
  ...definitions('chat', [
    'chat.inputAndSend',
    'chat.sendMode',
    'chat.queueFollowupMessages',
    'chat.largePaste',
    'chat.collapsedInputDock',
    'chat.conversationExperience',
    'chat.collapseLongMessages',
    'chat.renderUserMarkdown',
    'chat.outlineCurrentHighlight',
    'chat.actionsOnLatestAssistantOnly',
    'chat.aiRenameModel',
    'chat.stepFinishInfo',
    'chat.latestOnly',
    'chat.totalDuration',
    'chat.completedAt',
    'chat.inputStatusBarSection',
    'chat.showInputStatusBar',
    'chat.pathsFormatting',
  ]),
  {
    tab: 'chat',
    labelKey: 'chat.externalDropMentionMode',
    fallbackKey: 'chat.inputAndSend',
  },
  ...[
    'chat.statusBarAutoApprove',
    'chat.statusBarSessionStats',
    'chat.sessionStatsModelTime',
    'chat.sessionStatsToolTime',
    'chat.sessionStatsTtft',
    'chat.sessionStatsTps',
    'chat.sessionStatsCacheHit',
    'chat.sessionStatsOutputTokens',
    'chat.statusBarTaskProgress',
  ].map(labelKey => ({
    tab: 'chat' as const,
    labelKey,
    fallbackKey: 'chat.showInputStatusBar',
  })),
  {
    tab: 'chat',
    labelKey: 'chat.completedAtFormat',
    fallbackKey: 'chat.completedAt',
  },
  ...definitions('workspace', [
    'workspace.layout',
    'workspace.terminal',
    'workspace.sidebar',
    'appearance.resetChatWidth',
    'appearance.wakeLock',
    'appearance.codeWordWrap',
    'appearance.diffStyle',
    'workspace.manualTerminalTitles',
    'workspace.terminalCopyOnSelect',
    'workspace.terminalRightClickPaste',
    'appearance.folderStyleRecentsShowDiff',
    'appearance.showChildSessions',
  ]),
  ...definitions('appearance', [
    'appearance.themePresets',
    'appearance.customCss',
    'appearance.display',
    'appearance.savedOverrides',
    'appearance.colorMode',
    'appearance.contrastMode',
    'appearance.contrastDefault',
    'appearance.reducedMotion',
    'appearance.glassEffect',
    'appearance.uiFontScale',
    'appearance.codeFontScale',
    'appearance.language',
    'appearance.codeBlockThemes',
    'appearance.codeBlockThemeLight',
    'appearance.codeBlockThemeDark',
    'windowsNative.sectionTitle',
    'windowsNative.backdrop',
    'windowsNative.followAccentColor',
    'windowsNative.taskbarProgress',
    'windowsNative.closeToTray',
  ]),
  {
    tab: 'notifications',
    labelKey: 'notifications.notificationsLabel',
    fallbackKey: 'notifications.systemNotifications',
  },
  ...definitions('notifications', [
    'notifications.systemNotifications',
    'notifications.inAppAlerts',
    'notifications.toastNotifications',
    'notifications.liveUpdate',
    'notifications.soundSettings',
    'notifications.hapticSettings',
  ]),
  {
    tab: 'notifications',
    labelKey: 'notifications.liveUpdateLabel',
    contextKey: 'notifications.liveUpdate',
    fallbackKey: 'notifications.inAppAlerts',
  },
  {
    tab: 'notifications',
    labelKey: 'notifications.testNotification',
    fallbackKey: 'notifications.systemNotifications',
  },
  {
    tab: 'notifications',
    labelKey: 'notifications.notificationTypes',
    fallbackKey: 'notifications.systemNotifications',
  },
  ...['eventCompleted', 'eventPermission', 'eventQuestion', 'eventError'].flatMap(label => [
    {
      tab: 'notifications' as const,
      labelKey: `notifications.${label}`,
      contextKey: 'notifications.notificationTypes',
      fallbackKey: 'notifications.systemNotifications',
    },
    {
      tab: 'notifications' as const,
      labelKey: `notifications.${label}`,
      contextKey: 'notifications.eventSounds',
      fallbackKey: 'notifications.soundSettings',
    },
  ]),
  ...['soundEnabled', 'currentSessionSound', 'volume', 'eventSounds'].map(label => ({
    tab: 'notifications' as const,
    labelKey: `notifications.${label}`,
    fallbackKey: 'notifications.soundSettings',
  })),
  ...['hapticEnabled', 'hapticIntensity'].map(label => ({
    tab: 'notifications' as const,
    labelKey: `notifications.${label}`,
    fallbackKey: 'notifications.hapticSettings',
  })),
  ...definitions('service', [
    'service.localService',
    'service.binaryPath',
    'service.autoStart',
    'service.serviceStatus',
    'service.envVars',
  ]),
  ...definitions('config', ['config.sourceTitle']),
  ...definitions('keybindings', ['keybindings.title']),
  ...[
    'openSettings',
    'openProject',
    'commandPalette',
    'toggleSidebar',
    'toggleRightPanel',
    'focusInput',
    'newSession',
    'archiveSession',
    'previousSession',
    'nextSession',
    'focusNextPane',
    'focusPrevPane',
    'splitRight',
    'splitDown',
    'closePane',
    'togglePaneFullscreen',
    'toggleTerminal',
    'newTerminal',
    'terminalCopySelection',
    'terminalPaste',
    'selectModel',
    'toggleAgent',
    'sendMessage',
    'cancelMessage',
    'copyLastResponse',
    'toggleFullAuto',
  ].map(label => ({ tab: 'keybindings' as const, labelKey: `commands:${label}` })),
  ...definitions('about', ['about.versionCardTitle', 'about.updateChannel', 'about.backupCardTitle']),
]

function normalizeSearchText(value: string) {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

export function filterSettingsSearchItems<T extends SearchMenuItem>(items: T[], query: string): T[] {
  const normalizedQuery = normalizeSearchText(query)
  if (!normalizedQuery) return []

  return items
    .map((item, index) => {
      const label = normalizeSearchText(item.label)
      const tabLabel = normalizeSearchText(item.tabLabel)
      const description = normalizeSearchText(item.description ?? '')
      const extra = normalizeSearchText(item.searchText ?? '')
      const rank =
        label === normalizedQuery
          ? 0
          : label.startsWith(normalizedQuery)
            ? 1
            : label.includes(normalizedQuery)
              ? 2
              : tabLabel.includes(normalizedQuery)
                ? 3
                : description.includes(normalizedQuery)
                  ? 4
                  : extra.includes(normalizedQuery)
                    ? 5
                    : -1
      return { item, index, rank }
    })
    .filter(result => result.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(result => result.item)
}
