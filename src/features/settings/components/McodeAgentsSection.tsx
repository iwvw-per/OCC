import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../../components/ui'
import { CloseIcon, PlusIcon, RetryIcon } from '../../../components/Icons'
import {
  createMcodeAgent,
  deleteMcodeAgent,
  listMcodeAgents,
  type McodeAgentSummary,
} from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { settingsFieldClass as mcodeFieldClass, SettingsCardRow } from './SettingsUI'

interface McodeAgentsSectionProps {
  serverId?: string
}

export function McodeAgentsSection({ serverId }: McodeAgentsSectionProps) {
  const { t } = useTranslation('settings')
  const [agents, setAgents] = useState<McodeAgentSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({ name: '', displayName: '', systemPrompt: '' })

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setAgents(await listMcodeAgents(serverId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [serverId])

  useEffect(() => {
    void reload()
  }, [reload])

  const handleCreate = useCallback(async () => {
    if (!form.name.trim()) return
    setBusy('__create__')
    setError(null)
    try {
      await createMcodeAgent(
        {
          name: form.name.trim(),
          displayName: form.displayName.trim() || undefined,
          systemPrompt: form.systemPrompt.trim() || undefined,
        },
        serverId,
      )
      setForm({ name: '', displayName: '', systemPrompt: '' })
      setShowAdd(false)
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [form, reload, serverId])

  const handleDelete = useCallback(
    async (name: string) => {
      setBusy(name)
      setError(null)
      try {
        await deleteMcodeAgent(name, serverId)
        await reload()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [reload, serverId],
  )

  return (
    <McodeSectionShell
      title={t('mcodeAgents.title')}
      description={t('mcodeAgents.description')}
      headerRight={
        <>
          <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
            <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
          </IconButton>
          <Button size="sm" variant="secondary" onClick={() => setShowAdd(prev => !prev)} aria-expanded={showAdd}>
            <PlusIcon size={12} />
            {t('mcodeAgents.add')}
          </Button>
        </>
      }
    >
      {showAdd ? (
        <SettingsCardRow>
          <div className="grid gap-2.5">
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeAgents.name')}
              <input
                className={mcodeFieldClass}
                value={form.name}
                onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))}
                placeholder="coder"
              />
            </label>
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeAgents.displayName')}
              <input
                className={mcodeFieldClass}
                value={form.displayName}
                onChange={e => setForm(prev => ({ ...prev, displayName: e.target.value }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeAgents.systemPrompt')}
              <textarea
                className={`${mcodeFieldClass} min-h-16 py-1.5`}
                value={form.systemPrompt}
                onChange={e => setForm(prev => ({ ...prev, systemPrompt: e.target.value }))}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
                {t('mcodeAgents.cancel')}
              </Button>
              <Button size="sm" disabled={busy === '__create__' || !form.name.trim()} onClick={() => void handleCreate()}>
                {t('mcodeAgents.save')}
              </Button>
            </div>
          </div>
        </SettingsCardRow>
      ) : null}

      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}
      {loading && agents.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeAgents.loading')}</SettingsCardRow>
      ) : agents.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeAgents.empty')}</SettingsCardRow>
      ) : (
        <>
          {agents.map(agent => (
            <SettingsCardRow
              key={agent.name}
              data-testid={`mcode-agent-${agent.name}`}
              className="flex items-center gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-base font-semibold text-text-100">
                  {agent.displayName || agent.name}
                </div>
                <div className="truncate text-ui-xs font-mono text-text-400">{agent.name}</div>
                {agent.description ? (
                  <div className="mt-0.5 truncate text-ui-xs text-text-400">{agent.description}</div>
                ) : null}
              </div>
              <IconButton
                size="sm"
                variant="danger"
                disabled={busy === agent.name}
                aria-label={t('mcodeAgents.delete')}
                title={t('mcodeAgents.delete')}
                onClick={() => void handleDelete(agent.name)}
              >
                <CloseIcon size={12} />
              </IconButton>
            </SettingsCardRow>
          ))}
        </>
      )}
    </McodeSectionShell>
  )
}
