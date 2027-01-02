import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PathAutoIcon, PathUnixIcon, PathWindowsIcon } from '../../../components/Icons'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui'
import { useIsMobile, useModels, usePathMode, useTheme } from '../../../hooks'
import { themeStore, type CompletedAtFormat } from '../../../store/themeStore'
import { useLayoutSelector, layoutStore } from '../../../store/layoutStore'
import { useHiddenModelKeys, aiRenameModelStore, useAiRenameModelKey } from '../../../store'
import {
  largeTextPasteStore,
  useLargeTextPasteSettings,
  type LargeTextPasteBehavior,
} from '../../../store/largeTextPasteStore'
import { getModelKey } from '../../../utils/modelUtils'
import { isTauri } from '../../../utils/tauri'
import { Toggle, SegmentedControl, SettingRow, SettingsSection, SettingsCardRow } from './SettingsUI'
import type { PathMode } from '../../../utils/directoryUtils'

/** 回复页脚实际生效的 3 个字段（旧版 step 级 agent/model/tokens/cache/cost/duration 已废弃） */
const REPLY_FOOTER_FIELDS = [
  { key: 'latestOnly', label: 'chat.latestOnly', desc: 'chat.showLatestOnly' },
  { key: 'turnDuration', label: 'chat.totalDuration', desc: 'chat.showTurnElapsed' },
  { key: 'completedAt', label: 'chat.completedAt', desc: 'chat.showCompletedAt' },
] as const

const INPUT_STATUS_BAR_FIELDS = [
  { key: 'autoApprove', label: 'chat.statusBarAutoApprove', desc: 'chat.statusBarAutoApproveDesc' },
  { key: 'sessionStats', label: 'chat.statusBarSessionStats', desc: 'chat.statusBarSessionStatsDesc' },
  { key: 'taskProgress', label: 'chat.statusBarTaskProgress', desc: 'chat.statusBarTaskProgressDesc' },
] as const

const SESSION_STATS_METRIC_FIELDS = [
  { key: 'tps', label: 'chat.sessionStatsTps', desc: 'chat.sessionStatsTpsDesc' },
  { key: 'modelTime', label: 'chat.sessionStatsModelTime', desc: 'chat.sessionStatsModelTimeDesc' },
  { key: 'toolTime', label: 'chat.sessionStatsToolTime', desc: 'chat.sessionStatsToolTimeDesc' },
  { key: 'ttft', label: 'chat.sessionStatsTtft', desc: 'chat.sessionStatsTtftDesc' },
  { key: 'cacheHit', label: 'chat.sessionStatsCacheHit', desc: 'chat.sessionStatsCacheHitDesc' },
  { key: 'outputTokens', label: 'chat.sessionStatsOutputTokens', desc: 'chat.sessionStatsOutputTokensDesc' },
] as const

export function ChatSettings() {
  const { t } = useTranslation(['settings'])
  const isMobile = useIsMobile()
  const showDesktopDropSetting = isTauri() && !isMobile
  const { pathMode, setPathMode, effectiveStyle, detectedStyle, isAutoMode } = usePathMode()
  const {
    externalFileDropMode,
    setExternalFileDropMode,
    outlineCurrentHighlight,
    setOutlineCurrentHighlight,
    actionsOnLatestAssistantOnly,
    setActionsOnLatestAssistantOnly,
    collapsedInputDock,
    setCollapsedInputDock,
    showInputStatusBar,
    setShowInputStatusBar,
    inputStatusBarFields,
    setInputStatusBarFields,
    sessionStatsFieldsDesktop,
    setSessionStatsFieldsDesktop,
    sessionStatsFieldsMobile,
    setSessionStatsFieldsMobile,
    renderUserMarkdown,
    setRenderUserMarkdown,
  } = useTheme()
  const sendOnEnter = useLayoutSelector(s => s.sendOnEnter)
  const queueFollowupMessages = useLayoutSelector(s => s.queueFollowupMessages)
  const inputHistoryScope = useLayoutSelector(s => s.inputHistoryScope)
  const inputHistoryLimit = useLayoutSelector(s => s.inputHistoryLimit)
  const inputHistoryEmptyOnly = useLayoutSelector(s => s.inputHistoryEmptyOnly)
  const promptStashEnabled = useLayoutSelector(s => s.promptStashEnabled)
  const { behavior: largePasteBehavior } = useLargeTextPasteSettings()
  const { models, isLoading: modelsLoading } = useModels()
  const hiddenModelKeys = useHiddenModelKeys()
  const aiRenameModelKey = useAiRenameModelKey()
  const [collapseUserMessages, setCollapseUserMessages] = useState(themeStore.collapseUserMessages)
  const [stepFinishDisplay, setStepFinishDisplay] = useState(themeStore.stepFinishDisplay)
  const [completedAtFormat, setCompletedAtFormat] = useState(themeStore.completedAtFormat)
  const [sessionStatsDeviceTab, setSessionStatsDeviceTab] = useState<'desktop' | 'mobile'>('desktop')

  const externalDropAlwaysMention = externalFileDropMode === 'mention'

  const toggleCollapse = () => {
    const v = !collapseUserMessages
    setCollapseUserMessages(v)
    themeStore.setCollapseUserMessages(v)
  }

  const toggleFooterField = (key: (typeof REPLY_FOOTER_FIELDS)[number]['key']) => {
    const next = { [key]: !stepFinishDisplay[key] }
    setStepFinishDisplay(prev => ({ ...prev, ...next }))
    themeStore.setStepFinishDisplay(next)
  }

  return (
    <div>
      {/* 1. 输入与发送 */}
      <SettingsSection title={t('chat.inputAndSend')} description={t('chat.inputAndSendDesc')}>
        <SettingRow label={t('chat.sendMode')} description={t('chat.sendModeDesc')}>
          <SegmentedControl
            value={sendOnEnter ? 'enter' : 'shiftEnter'}
            options={[
              { value: 'enter', label: t('chat.sendModeEnter') },
              { value: 'shiftEnter', label: t('chat.sendModeShiftEnter') },
            ]}
            onChange={v => layoutStore.setSendOnEnter(v === 'enter')}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.queueFollowupMessages')}
          description={t('chat.queueFollowupMessagesDesc')}
        >
          <SegmentedControl
            value={queueFollowupMessages ? 'queue' : 'immediate'}
            options={[
              { value: 'immediate', label: t('chat.followupImmediate') },
              { value: 'queue', label: t('chat.followupQueue') },
            ]}
            onChange={v => layoutStore.setQueueFollowupMessages(v === 'queue')}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.inputHistoryScope')}
          description={t('chat.inputHistoryScopeDesc')}
        >
          <SegmentedControl
            value={inputHistoryScope}
            options={[
              { value: 'session', label: t('chat.inputHistoryScopeSession') },
              { value: 'all', label: t('chat.inputHistoryScopeAll') },
            ]}
            onChange={v => layoutStore.setInputHistoryScope(v === 'all' ? 'all' : 'session')}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.inputHistoryLimit')}
          description={t('chat.inputHistoryLimitDesc')}
        >
          <SegmentedControl
            value={String(inputHistoryLimit)}
            options={[
              { value: '50', label: '50' },
              { value: '100', label: '100' },
              { value: '200', label: '200' },
            ]}
            onChange={v => layoutStore.setInputHistoryLimit(Number(v))}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.inputHistoryEmptyOnly')}
          description={t('chat.inputHistoryEmptyOnlyDesc')}
          onClick={() => layoutStore.setInputHistoryEmptyOnly(!inputHistoryEmptyOnly)}
        >
          <Toggle
            enabled={inputHistoryEmptyOnly}
            onChange={() => layoutStore.setInputHistoryEmptyOnly(!inputHistoryEmptyOnly)}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.promptStash')}
          description={t('chat.promptStashDesc')}
          onClick={() => layoutStore.setPromptStashEnabled(!promptStashEnabled)}
        >
          <Toggle
            enabled={promptStashEnabled}
            onChange={() => layoutStore.setPromptStashEnabled(!promptStashEnabled)}
          />
        </SettingRow>

        <SettingRow label={t('chat.largePaste')} description={t('chat.largePasteDesc')}>
          <SegmentedControl
            value={largePasteBehavior}
            options={[
              { value: 'ask', label: t('chat.largePasteAsk') },
              { value: 'attach', label: t('chat.largePasteAttach') },
              { value: 'inline', label: t('chat.largePasteInline') },
            ]}
            onChange={v => largeTextPasteStore.setBehavior(v as LargeTextPasteBehavior)}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.collapsedInputDock')}
          description={t('chat.collapsedInputDockDesc')}
          onClick={() => setCollapsedInputDock(!collapsedInputDock)}
        >
          <Toggle enabled={collapsedInputDock} onChange={() => setCollapsedInputDock(!collapsedInputDock)} />
        </SettingRow>

        {showDesktopDropSetting && (
          <SettingRow
            label={t('chat.externalDropMentionMode')}
            description={t('chat.externalDropMentionModeDesc')}
            onClick={() => setExternalFileDropMode(externalDropAlwaysMention ? 'upload-first' : 'mention')}
          >
            <Toggle
              enabled={externalDropAlwaysMention}
              onChange={() => setExternalFileDropMode(externalDropAlwaysMention ? 'upload-first' : 'mention')}
            />
          </SettingRow>
        )}
      </SettingsSection>

      {/* 2. 对话体验 */}
      <SettingsSection title={t('chat.conversationExperience')} description={t('chat.conversationExperienceDesc')}>
        <SettingRow
          label={t('chat.collapseLongMessages')}
          description={t('chat.collapseLongMessagesDesc')}
          onClick={toggleCollapse}
        >
          <Toggle enabled={collapseUserMessages} onChange={toggleCollapse} />
        </SettingRow>

        <SettingRow
          label={t('chat.renderUserMarkdown')}
          description={t('chat.renderUserMarkdownDesc')}
          onClick={() => setRenderUserMarkdown(!renderUserMarkdown)}
        >
          <Toggle enabled={renderUserMarkdown} onChange={() => setRenderUserMarkdown(!renderUserMarkdown)} />
        </SettingRow>

        <SettingRow
          label={t('chat.outlineCurrentHighlight')}
          description={t('chat.outlineCurrentHighlightDesc')}
          onClick={() => setOutlineCurrentHighlight(!outlineCurrentHighlight)}
        >
          <Toggle
            enabled={outlineCurrentHighlight}
            onChange={() => setOutlineCurrentHighlight(!outlineCurrentHighlight)}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.actionsOnLatestAssistantOnly')}
          description={t('chat.actionsOnLatestAssistantOnlyDesc')}
          onClick={() => setActionsOnLatestAssistantOnly(!actionsOnLatestAssistantOnly)}
        >
          <Toggle
            enabled={actionsOnLatestAssistantOnly}
            onChange={() => setActionsOnLatestAssistantOnly(!actionsOnLatestAssistantOnly)}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.aiRenameModel')}
          description={t('chat.aiRenameModelPickDesc')}
        >
          <Select
            value={aiRenameModelKey ?? 'auto'}
            onValueChange={value => aiRenameModelStore.set(value === 'auto' ? null : value)}
          >
            <SelectTrigger className="w-56">
              <SelectValue placeholder={t('chat.aiRenameAuto')} />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="auto">{t('chat.aiRenameAuto')}</SelectItem>
              {models
                .filter(model => !hiddenModelKeys.includes(getModelKey(model)))
                .map(model => (
                  <SelectItem key={getModelKey(model)} value={getModelKey(model)}>
                    {model.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </SettingRow>
        {modelsLoading && (
          <SettingsCardRow>
            <p className="text-ui-sm text-text-400">{t('models.loading')}</p>
          </SettingsCardRow>
        )}
      </SettingsSection>

      {/* 3. 回复页脚信息 */}
      <SettingsSection title={t('chat.stepFinishInfo')}>
        {REPLY_FOOTER_FIELDS.map(({ key, label, desc }) => (
          <SettingRow key={key} label={t(label)} description={t(desc)} onClick={() => toggleFooterField(key)}>
            <Toggle enabled={stepFinishDisplay[key]} onChange={() => toggleFooterField(key)} />
          </SettingRow>
        ))}

        {stepFinishDisplay.completedAt && (
          <SettingRow label={t('chat.completedAtFormat')} description={t('chat.completedAtFormatDesc')}>
            <SegmentedControl
              value={completedAtFormat}
              options={[
                { value: 'time', label: t('chat.completedAtTimeOnly') },
                { value: 'dateTime', label: t('chat.completedAtDateTime') },
              ]}
              onChange={v => {
                const next = v as CompletedAtFormat
                setCompletedAtFormat(next)
                themeStore.setCompletedAtFormat(next)
              }}
            />
          </SettingRow>
        )}
      </SettingsSection>

      {/* 4. 底部信息栏 */}
      <SettingsSection title={t('chat.inputStatusBarSection')} description={t('chat.showInputStatusBarDesc')}>
        <SettingRow
          label={t('chat.showInputStatusBar')}
          description={t('chat.showInputStatusBarDesc')}
          onClick={() => setShowInputStatusBar(!showInputStatusBar)}
        >
          <Toggle enabled={showInputStatusBar} onChange={() => setShowInputStatusBar(!showInputStatusBar)} />
        </SettingRow>

        {showInputStatusBar &&
          INPUT_STATUS_BAR_FIELDS.map(({ key, label, desc }) => (
            <div key={key} className="border-t border-edge-muted/75 first:border-t-0">
              <SettingRow
                label={t(label)}
                description={t(desc)}
                onClick={() => setInputStatusBarFields({ [key]: !inputStatusBarFields[key] })}
              >
                <Toggle
                  enabled={inputStatusBarFields[key]}
                  onChange={() => setInputStatusBarFields({ [key]: !inputStatusBarFields[key] })}
                />
              </SettingRow>

              {key === 'sessionStats' && inputStatusBarFields.sessionStats && (
                <div className="border-t border-edge-muted/75">
                  <div className="ml-4 flex flex-col border-l border-edge pl-3">
                    <SettingRow label={t('chat.sessionStatsDevice')}>
                      <SegmentedControl
                        value={sessionStatsDeviceTab}
                        options={[
                          { value: 'desktop', label: t('chat.sessionStatsDeviceDesktop') },
                          { value: 'mobile', label: t('chat.sessionStatsDeviceMobile') },
                        ]}
                        onChange={v => setSessionStatsDeviceTab(v as 'desktop' | 'mobile')}
                      />
                    </SettingRow>

                    {SESSION_STATS_METRIC_FIELDS.map(({ key: metricKey, label: metricLabel, desc: metricDesc }) => {
                      const isDesktop = sessionStatsDeviceTab === 'desktop'
                      const currentFields = isDesktop ? sessionStatsFieldsDesktop : sessionStatsFieldsMobile
                      const setFields = isDesktop ? setSessionStatsFieldsDesktop : setSessionStatsFieldsMobile
                      const enabled = currentFields[metricKey]

                      return (
                        <SettingRow
                          key={metricKey}
                          label={t(metricLabel)}
                          description={t(metricDesc)}
                          onClick={() => setFields({ [metricKey]: !enabled })}
                        >
                          <Toggle enabled={enabled} onChange={() => setFields({ [metricKey]: !enabled })} />
                        </SettingRow>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          ))}
      </SettingsSection>

      {/* 5. 路径格式 */}
      <SettingsSection title={t('chat.pathsFormatting')} description={t('chat.pathsFormattingDesc')}>
        <SettingsCardRow>
          <div className="w-full max-w-[320px]">
            <SegmentedControl
              value={pathMode}
              options={[
                { value: 'auto', label: t('chat.auto'), icon: <PathAutoIcon size={14} /> },
                { value: 'unix', label: t('chat.unixSlash'), icon: <PathUnixIcon size={14} /> },
                { value: 'windows', label: t('chat.winBackslash'), icon: <PathWindowsIcon size={14} /> },
              ]}
              onChange={v => setPathMode(v as PathMode)}
            />
          </div>
          {isAutoMode && (
            <p data-setting-desc className="text-ui-sm text-text-400 mt-2">
              {t('chat.usingStyle', { style: effectiveStyle === 'windows' ? '\\' : '/' })}
              {detectedStyle &&
                ` · ${t('chat.detectedStyle', {
                  style: detectedStyle === 'windows' ? t('chat.windows') : t('chat.unix'),
                })}`}
            </p>
          )}
        </SettingsCardRow>
      </SettingsSection>
    </div>
  )
}
