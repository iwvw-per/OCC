import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '../../../components/ui'
import { RetryIcon } from '../../../components/Icons'
import { listMcodeModelAccess, probeMcodeDomain } from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { SettingsCardRow } from './SettingsUI'

interface McodeModelAccessSectionProps {
  serverId?: string
}

interface AccessSummary {
  available: boolean
  message?: string
  providers: number
  packages: number
}

function summarize(res: Record<string, unknown>): AccessSummary {
  if (typeof res.error === 'string' && res.error) {
    return { available: false, message: res.error, providers: 0, packages: 0 }
  }
  const providers = Array.isArray(res.providers) ? res.providers.length : 0
  const packages = Array.isArray(res.packages) ? res.packages.length : 0
  return { available: true, providers, packages }
}

/** mcode model-access 管理入口：展示可用状态与提供商/包数量，运行时不可用时明确降级。 */
export function McodeModelAccessSection({ serverId }: McodeModelAccessSectionProps) {
  const { t } = useTranslation('settings')
  const [summary, setSummary] = useState<AccessSummary | null>(null)
  const [domainProbes, setDomainProbes] = useState<Array<{ domain: string; label: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await listMcodeModelAccess(serverId)
      setSummary(summarize(res))
      const probes = await Promise.all([
        probeMcodeDomain('channel', '', {}, serverId),
        probeMcodeDomain('drive', '/websites', { offset: 0, limit: 1 }, serverId),
        probeMcodeDomain('bunny', '/state', {}, serverId),
      ])
      setDomainProbes(
        probes.map(probe => ({
          domain: probe.domain,
          label: probe.available
            ? t('mcodeModelAccess.available')
            : probe.reason === 'AUTH_REQUIRED'
              ? t('mcodeModelAccess.authRequired')
              : probe.reason === 'RUNTIME_UNSUPPORTED'
                ? t('mcodeModelAccess.runtimeUnsupported')
                : t('mcodeModelAccess.error'),
        })),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [serverId, t])

  useEffect(() => {
    void reload()
  }, [reload])

  return (
    <McodeSectionShell
      title={t('mcodeModelAccess.title')}
      description={t('mcodeModelAccess.description')}
      headerRight={
        <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
          <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      }
    >
      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}
      {loading && !summary ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeModelAccess.loading')}</SettingsCardRow>
      ) : summary ? (
        <>
          <SettingsCardRow data-testid="mcode-model-access-status" className="text-ui-caption text-text-300">
            {summary.available
              ? t('mcodeModelAccess.summary', { providers: summary.providers, packages: summary.packages })
              : t('mcodeModelAccess.unavailable', { message: summary.message ?? '' })}
          </SettingsCardRow>
          {domainProbes.map(probe => (
            <SettingsCardRow key={probe.domain} className="flex items-center justify-between text-ui-caption">
              <span className="font-mono text-text-300">{probe.domain}</span>
              <span className="text-text-400">{probe.label}</span>
            </SettingsCardRow>
          ))}
        </>
      ) : null}
    </McodeSectionShell>
  )
}
