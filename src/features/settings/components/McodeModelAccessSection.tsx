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

interface DomainProbeState {
  domain: string
  available: boolean
  reason?: string
}

function summarize(res: Record<string, unknown>): AccessSummary {
  if (typeof res.error === 'string' && res.error) {
    return { available: false, message: res.error, providers: 0, packages: 0 }
  }
  const providers = Array.isArray(res.providers) ? res.providers.length : 0
  const packages = Array.isArray(res.packages) ? res.packages.length : 0
  return { available: true, providers, packages }
}

interface ModelAccessLoadResult {
  summary: AccessSummary | null
  error: string | null
  domainProbes: DomainProbeState[]
}

async function loadModelAccess(serverId?: string): Promise<ModelAccessLoadResult> {
  const [summaryResult, probeResult] = await Promise.allSettled([
    listMcodeModelAccess(serverId),
    Promise.all([
      probeMcodeDomain('channel', '', {}, serverId),
      probeMcodeDomain('drive', '/websites', { offset: 0, limit: 1 }, serverId),
      probeMcodeDomain('bunny', '/state', {}, serverId),
    ]),
  ])
  let summary: AccessSummary | null = null
  let error: string | null = null
  if (summaryResult.status === 'fulfilled') {
    summary = summarize(summaryResult.value)
  } else {
    const err = summaryResult.reason
    error = err instanceof Error ? err.message : String(err)
  }
  const domainProbes =
    probeResult.status === 'fulfilled'
      ? probeResult.value
          .filter((probe): probe is NonNullable<typeof probe> => Boolean(probe))
          .map(probe => ({
            domain: probe.domain,
            available: probe.available,
            ...(probe.reason ? { reason: probe.reason } : {}),
          }))
      : []
  return { summary, error, domainProbes }
}

/** mcode model-access 管理入口：展示可用状态与提供商/包数量，运行时不可用时明确降级。 */
export function McodeModelAccessSection({ serverId }: McodeModelAccessSectionProps) {
  const { t } = useTranslation('settings')
  const [summary, setSummary] = useState<AccessSummary | null>(null)
  const [domainProbes, setDomainProbes] = useState<DomainProbeState[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    const result = await loadModelAccess(serverId)
    setSummary(result.summary)
    setError(result.error)
    setDomainProbes(result.domainProbes)
    setLoading(false)
  }, [serverId])

  useEffect(() => {
    let cancelled = false
    void loadModelAccess(serverId).then(result => {
      if (cancelled) return
      setSummary(result.summary)
      setError(result.error)
      setDomainProbes(result.domainProbes)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [serverId])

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
      {loading && !summary && domainProbes.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeModelAccess.loading')}</SettingsCardRow>
      ) : (
        <>
          {summary ? (
            <SettingsCardRow data-testid="mcode-model-access-status" className="text-ui-caption text-text-300">
              {summary.available
                ? t('mcodeModelAccess.summary', { providers: summary.providers, packages: summary.packages })
                : t('mcodeModelAccess.unavailable', { message: summary.message ?? '' })}
            </SettingsCardRow>
          ) : null}
          {domainProbes.map(probe => (
            <SettingsCardRow key={probe.domain} className="flex items-center justify-between text-ui-caption">
              <span className="font-mono text-text-300">{probe.domain}</span>
              <span className="text-text-400">
                {probe.available
                  ? t('mcodeModelAccess.available')
                  : probe.reason === 'AUTH_REQUIRED'
                    ? t('mcodeModelAccess.authRequired')
                    : probe.reason === 'RUNTIME_UNSUPPORTED'
                      ? t('mcodeModelAccess.runtimeUnsupported')
                      : t('mcodeModelAccess.error')}
              </span>
            </SettingsCardRow>
          ))}
        </>
      )}
    </McodeSectionShell>
  )
}
