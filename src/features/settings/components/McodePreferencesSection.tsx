import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../../components/ui'
import { RetryIcon } from '../../../components/Icons'
import { getMcodeRuntimeConfig, setMcodeRuntimeConfig } from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { SettingsCardRow, settingsFieldClass } from './SettingsUI'
import {
  formatCompactionTriggerInput,
  parseCompactionTriggerInput,
  parseSubagentLimitInput,
} from './mcodeRuntimeConfigForm'

interface McodePreferencesSectionProps {
  serverId?: string
}

export function McodePreferencesSection({ serverId }: McodePreferencesSectionProps) {
  const { t } = useTranslation('settings')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [subagentLimit, setSubagentLimit] = useState('')
  const [compactionTrigger, setCompactionTrigger] = useState('')
  const [effectiveLimit, setEffectiveLimit] = useState<number | null>(null)
  const [configPath, setConfigPath] = useState<string | null>(null)

  const applyResult = useCallback((res: Awaited<ReturnType<typeof getMcodeRuntimeConfig>>) => {
    setSubagentLimit(
      res.subagentMaxConcurrentPerSession === null || res.subagentMaxConcurrentPerSession === undefined
        ? ''
        : String(res.subagentMaxConcurrentPerSession),
    )
    setCompactionTrigger(formatCompactionTriggerInput(res.compactionTriggerAt))
    setEffectiveLimit(res.effectiveSubagentMaxConcurrentPerSession ?? null)
    setConfigPath(res.configPath ?? null)
  }, [])

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    setSaved(false)
    try {
      applyResult(await getMcodeRuntimeConfig(serverId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [applyResult, serverId])

  useEffect(() => {
    void reload()
  }, [reload])

  const handleSave = useCallback(async () => {
    setError(null)
    setSaved(false)
    let nextLimit: number | null
    let nextTrigger: number | null
    try {
      nextLimit = parseSubagentLimitInput(subagentLimit)
      nextTrigger = parseCompactionTriggerInput(compactionTrigger)
    } catch (err) {
      const code = err instanceof Error ? err.message : ''
      setError(
        code === 'subagentLimitInvalid'
          ? t('mcodePreferences.subagentLimitInvalid')
          : t('mcodePreferences.compactionTriggerInvalid'),
      )
      return
    }
    setSaving(true)
    try {
      const res = await setMcodeRuntimeConfig(
        {
          subagentMaxConcurrentPerSession: nextLimit,
          compactionTriggerAt: nextTrigger,
        },
        serverId,
      )
      applyResult(res)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [applyResult, compactionTrigger, serverId, subagentLimit, t])

  return (
    <McodeSectionShell
      title={t('mcodePreferences.title')}
      description={t('mcodePreferences.description')}
      headerRight={
        <IconButton
          size="sm"
          onClick={() => void reload()}
          disabled={loading}
          aria-label={t('common:refresh')}
          title={t('common:refresh')}
        >
          <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      }
    >
      {error ? (
        <SettingsCardRow data-testid="mcode-preferences-error" className="text-ui-caption text-danger-100">
          {error}
        </SettingsCardRow>
      ) : null}
      {saved ? (
        <SettingsCardRow data-testid="mcode-preferences-saved" className="text-ui-caption text-success-100">
          {t('mcodePreferences.saved')}
        </SettingsCardRow>
      ) : null}
      <SettingsCardRow>
        <div className="grid gap-3">
          <label className="flex flex-col gap-1 text-ui-caption text-text-300">
            {t('mcodePreferences.subagentLimit')}
            <input
              className={settingsFieldClass}
              inputMode="numeric"
              value={subagentLimit}
              disabled={loading || saving}
              placeholder={String(effectiveLimit ?? 4)}
              onChange={e => {
                setSubagentLimit(e.target.value)
                setSaved(false)
              }}
              data-testid="mcode-preferences-subagent-limit"
            />
            <span className="text-ui-caption text-text-400">
              {t('mcodePreferences.subagentLimitHint', { count: effectiveLimit ?? 4 })}
            </span>
          </label>
          <label className="flex flex-col gap-1 text-ui-caption text-text-300">
            {t('mcodePreferences.compactionTrigger')}
            <input
              className={settingsFieldClass}
              value={compactionTrigger}
              disabled={loading || saving}
              placeholder={t('mcodePreferences.compactionTriggerPlaceholder')}
              onChange={e => {
                setCompactionTrigger(e.target.value)
                setSaved(false)
              }}
              data-testid="mcode-preferences-compaction-trigger"
            />
            <span className="text-ui-caption text-text-400">{t('mcodePreferences.compactionTriggerHint')}</span>
          </label>
          {configPath ? (
            <div className="text-ui-caption text-text-400 break-all" data-testid="mcode-preferences-path">
              {t('mcodePreferences.configPath', { path: configPath })}
            </div>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={loading || saving}
              onClick={() => void reload()}
            >
              {t('mcodePreferences.reload')}
            </Button>
            <Button
              size="sm"
              disabled={loading || saving}
              onClick={() => void handleSave()}
              data-testid="mcode-preferences-save"
            >
              {saving ? t('mcodePreferences.saving') : t('mcodePreferences.save')}
            </Button>
          </div>
        </div>
      </SettingsCardRow>
    </McodeSectionShell>
  )
}
