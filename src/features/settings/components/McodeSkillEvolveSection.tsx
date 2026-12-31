import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../../components/ui'
import { RetryIcon } from '../../../components/Icons'
import {
  cancelMcodeSkillEvolveProposal,
  getMcodeSkillEvolveUsage,
  listMcodeSkillEvolveProposals,
  markMcodeSkillEvolveProposalActed,
} from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { SettingsCardRow } from './SettingsUI'

interface McodeSkillEvolveSectionProps {
  serverId?: string
}

interface ProposalRow {
  id: string
  title: string
  status: string
  skillRef?: string
}

function normalizeProposals(res: Record<string, unknown>): ProposalRow[] {
  const raw = Array.isArray(res.proposals)
    ? res.proposals
    : Array.isArray(res.items)
      ? res.items
      : []
  return raw.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const rec = item as Record<string, unknown>
    const id = String(rec.proposal_id ?? rec.id ?? '')
    if (!id) return []
    return [
      {
        id,
        title: String(rec.title ?? rec.summary ?? rec.name ?? id),
        status: String(rec.status ?? rec.verdict ?? 'pending'),
        skillRef:
          typeof rec.skill_ref === 'string'
            ? rec.skill_ref
            : typeof rec.skillRef === 'string'
              ? rec.skillRef
              : undefined,
      },
    ]
  })
}

export function McodeSkillEvolveSection({ serverId }: McodeSkillEvolveSectionProps) {
  const { t } = useTranslation('settings')
  const [proposals, setProposals] = useState<ProposalRow[]>([])
  const [usageSummary, setUsageSummary] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [proposalRes, usageRes] = await Promise.all([
        listMcodeSkillEvolveProposals({ limit: 20 }, serverId),
        getMcodeSkillEvolveUsage(serverId).catch(() => ({})),
      ])
      setProposals(normalizeProposals(proposalRes))
      const usage = usageRes as Record<string, unknown>
      const inner = usage && typeof usage === 'object' && !Array.isArray(usage) ? usage.usage : undefined
      const count =
        inner && typeof inner === 'object' && !Array.isArray(inner)
          ? Object.keys(inner as Record<string, unknown>).length
          : Array.isArray(inner)
            ? inner.length
            : null
      setUsageSummary(count != null && count > 0 ? String(count) : '')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [serverId])

  useEffect(() => {
    void reload()
  }, [reload])

  const runAction = useCallback(
    async (id: string, action: () => Promise<unknown>) => {
      setBusyId(id)
      setError(null)
      try {
        await action()
        await reload()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [reload],
  )

  return (
    <McodeSectionShell
      title={t('mcodeSkillEvolve.title')}
      description={t('mcodeSkillEvolve.description')}
      headerRight={
        <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
          <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      }
    >
      {usageSummary ? (
        <SettingsCardRow className="text-ui-caption text-text-400">
          {t('mcodeSkillEvolve.usageCount', { count: usageSummary })}
        </SettingsCardRow>
      ) : null}
      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}
      {loading && proposals.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeSkillEvolve.loading')}</SettingsCardRow>
      ) : proposals.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeSkillEvolve.empty')}</SettingsCardRow>
      ) : (
        <>
          {proposals.map(proposal => {
            const status = proposal.status.toLowerCase()
            const terminal = ['acted', 'cancelled', 'canceled', 'applied', 'archived', 'rejected', 'completed', 'done', 'expired'].includes(status)
            return (
            <SettingsCardRow
              key={proposal.id}
              data-testid={`mcode-proposal-${proposal.id}`}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-base text-text-100">{proposal.title}</div>
                <div className="truncate text-ui-xs font-mono text-text-400">
                  {proposal.id} · {proposal.status}
                  {proposal.skillRef ? ` · ${proposal.skillRef}` : ''}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={terminal || busyId === proposal.id}
                  onClick={() =>
                    void runAction(proposal.id, () =>
                      markMcodeSkillEvolveProposalActed(
                        { proposalID: proposal.id, skillRef: proposal.skillRef },
                        serverId,
                      ),
                    )
                  }
                >
                  {t('mcodeSkillEvolve.markActed')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={terminal || busyId === proposal.id}
                  onClick={() =>
                    void runAction(proposal.id, () =>
                      cancelMcodeSkillEvolveProposal({ proposalID: proposal.id }, serverId),
                    )
                  }
                >
                  {t('mcodeSkillEvolve.cancel')}
                </Button>
              </div>
            </SettingsCardRow>
            )
          })}
        </>
      )}
    </McodeSectionShell>
  )
}
