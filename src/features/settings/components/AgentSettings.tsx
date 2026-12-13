import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { autoApproveStore } from '../../../store'
import type { AlwaysAllowMode, QuestionAutoSelectTimeout } from '../../../store/autoApproveStore'
import { useTheme } from '../../../hooks/useTheme'
import { themeStore, type ReasoningDisplayMode, type ToolCardStyle } from '../../../store/themeStore'
import { ExpandableSection } from '../../../components/ui'
import { ChevronDownIcon } from '../../../components/Icons'
import { cn } from '../../../utils/cn'
import { Toggle, SegmentedControl, SettingRow, SettingsSection } from './SettingsUI'
import { StepDetailControl } from './StepDetailControl'

export function AgentSettings() {
  const { t } = useTranslation(['settings'])
  const [alwaysAllowMode, setAlwaysAllowMode] = useState<AlwaysAllowMode>(autoApproveStore.alwaysAllowMode)
  const [approvePendingOnFullAuto, setApprovePendingOnFullAuto] = useState(autoApproveStore.approvePendingOnFullAuto)
  const [questionAutoSelectTimeout, setQuestionAutoSelectTimeoutState] = useState<QuestionAutoSelectTimeout>(
    autoApproveStore.questionAutoSelectTimeout,
  )
  const { stepDetail, setStepDetail, processCollapseEnabled, setProcessCollapseEnabled } = useTheme()
  const [inlineToolRequests, setInlineToolRequests] = useState(themeStore.inlineToolRequests)
  const [reasoningDisplayMode, setReasoningDisplayMode] = useState<ReasoningDisplayMode>(
    themeStore.reasoningDisplayMode,
  )
  const [toolCardStyle, setToolCardStyle] = useState(themeStore.toolCardStyle)
  const [compactInlinePermission, setCompactInlinePermission] = useState(themeStore.compactInlinePermission)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const handleAlwaysAllowModeChange = (mode: AlwaysAllowMode) => {
    const hasFrontendRules = autoApproveStore.getDebugInfo().sessions.some(session => session.rules.length > 0)
    if (mode === 'backend' && hasFrontendRules && !window.confirm(t('agent.clearFrontendRulesConfirm'))) return false
    setAlwaysAllowMode(mode)
    autoApproveStore.setAlwaysAllowMode(mode)
    if (mode === 'backend') autoApproveStore.clearAllRules()
    return true
  }

  const toggleApprovePending = () => {
    const next = !approvePendingOnFullAuto
    setApprovePendingOnFullAuto(next)
    autoApproveStore.setApprovePendingOnFullAuto(next)
  }

  const handleQuestionAutoSelectTimeoutChange = (value: string) => {
    const seconds = Number(value) as QuestionAutoSelectTimeout
    setQuestionAutoSelectTimeoutState(seconds)
    autoApproveStore.setQuestionAutoSelectTimeout(seconds)
  }

  const handleRequestPlacementChange = (value: string) => {
    const next = value === 'inline'
    setInlineToolRequests(next)
    themeStore.setInlineToolRequests(next)
  }

  const toggleProcessCollapse = () => {
    setProcessCollapseEnabled(!processCollapseEnabled)
  }

  const toggleCompactInlinePermission = () => {
    const next = !compactInlinePermission
    setCompactInlinePermission(next)
    themeStore.setCompactInlinePermission(next)
  }

  const handleToolCardStyleChange = (style: ToolCardStyle) => {
    setToolCardStyle(style)
    themeStore.setToolCardStyle(style)
  }

  return (
    <div>
      <SettingsSection title={t('agent.behavior')} description={t('agent.behaviorDesc')}>
        <SettingRow label={t('chat.alwaysAllowMode')} description={t('chat.alwaysAllowModeDesc')}>
          <SegmentedControl
            value={alwaysAllowMode}
            options={[
              { value: 'backend', label: t('chat.alwaysAllowBackend') },
              { value: 'frontend', label: t('chat.alwaysAllowFrontend') },
            ]}
            onChange={v => handleAlwaysAllowModeChange(v as AlwaysAllowMode)}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.approvePendingOnFullAuto')}
          description={t('chat.approvePendingOnFullAutoDesc')}
          onClick={toggleApprovePending}
        >
          <Toggle enabled={approvePendingOnFullAuto} onChange={toggleApprovePending} />
        </SettingRow>

        <SettingRow label={t('chat.questionAutoSelect')} description={t('chat.questionAutoSelectDesc')}>
          <SegmentedControl
            value={String(questionAutoSelectTimeout)}
            options={[
              { value: '0', label: t('chat.questionAutoSelectOff') },
              { value: '60', label: t('chat.questionAutoSelect1m') },
              { value: '120', label: t('chat.questionAutoSelect2m') },
            ]}
            onChange={handleQuestionAutoSelectTimeoutChange}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={t('agent.toolInteraction')} description={t('agent.toolInteractionDesc')}>
        <SettingRow label={t('chat.inlineToolRequests')} description={t('chat.inlineToolRequestsDesc')}>
          <SegmentedControl
            value={inlineToolRequests ? 'inline' : 'composer'}
            options={[
              { value: 'inline', label: t('chat.requestPlacementInline') },
              { value: 'composer', label: t('chat.requestPlacementComposer') },
            ]}
            onChange={handleRequestPlacementChange}
          />
        </SettingRow>

        <SettingRow
          label={t('chat.processCollapse')}
          description={t('chat.processCollapseDesc')}
          onClick={toggleProcessCollapse}
        >
          <Toggle enabled={processCollapseEnabled} onChange={toggleProcessCollapse} />
        </SettingRow>

        {/* 对话步骤展示分级预设与按类别微调 */}
        <StepDetailControl value={stepDetail} onChange={setStepDetail} />

        <SettingRow label={t('chat.thinkingDisplay')} description={t('chat.thinkingDisplayDesc')}>
          <SegmentedControl
            value={reasoningDisplayMode}
            options={[
              { value: 'capsule', label: t('chat.capsule') },
              { value: 'italic', label: t('chat.italic') },
              { value: 'markdown', label: t('chat.markdown') },
              { value: 'ticker', label: t('chat.ticker') },
              { value: 'block', label: t('chat.block') },
            ]}
            onChange={v => {
              const next = v as ReasoningDisplayMode
              setReasoningDisplayMode(next)
              themeStore.setReasoningDisplayMode(next)
            }}
          />
        </SettingRow>

        <SettingRow
          label={t('agent.toolAdvanced')}
          description={t('agent.toolAdvancedDesc')}
          onClick={() => setAdvancedOpen(v => !v)}
        >
          <ChevronDownIcon
            size={14}
            className={cn('text-text-400 transition-transform duration-150', advancedOpen ? '' : '-rotate-90')}
          />
        </SettingRow>

        <ExpandableSection show={advancedOpen}>
          <div className="ml-4 flex flex-col border-l border-edge pl-3">
            <SettingRow
              label={t('chat.compactInlinePermission')}
              description={t('chat.compactInlinePermissionDesc')}
              onClick={toggleCompactInlinePermission}
            >
              <Toggle enabled={compactInlinePermission} onChange={toggleCompactInlinePermission} />
            </SettingRow>

            <SettingRow label={t('chat.toolCardStyle')} description={t('chat.toolCardStyleDesc')}>
              <SegmentedControl
                value={toolCardStyle}
                options={[
                  { value: 'classic', label: t('chat.toolCardClassic') },
                  { value: 'compact', label: t('chat.toolCardCompact') },
                ]}
                onChange={v => handleToolCardStyleChange(v as ToolCardStyle)}
              />
            </SettingRow>
          </div>
        </ExpandableSection>
      </SettingsSection>
    </div>
  )
}
