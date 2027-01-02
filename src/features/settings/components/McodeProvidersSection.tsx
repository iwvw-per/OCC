import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton, Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '../../../components/ui'
import { CloseIcon, PlusIcon, RetryIcon } from '../../../components/Icons'
import {
  createMcodeProvider,
  deleteMcodeProvider,
  getMcodeMiniMaxApiKeyStatus,
  listMcodeModelProviders,
  testMcodeProvider,
  updateMcodeProvider,
  type McodeModelProvider,
} from '../../../api/modelProviders'
import { refreshModels } from '../../../hooks/useModels'
import { settingsFieldClass, SettingsCardRow, SettingsSection } from './SettingsUI'

interface McodeProvidersSectionProps {
  serverId?: string
}

/**
 * mcode 模型提供商管理（仅 mcode 服务器渲染）。支持查看提供商、测试连通性、
 * 增删自定义提供商以及启用/停用；配置写入后刷新列表，不依赖 OpenCode JSON。
 */
export function McodeProvidersSection({ serverId }: McodeProvidersSectionProps) {
  const { t } = useTranslation('settings')
  const [providers, setProviders] = useState<McodeModelProvider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [minimaxKeyValid, setMinimaxKeyValid] = useState<boolean | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({ name: '', baseURL: '', apiKey: '', apiFormat: 'openai-completions' })

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [next, keyStatus] = await Promise.all([
        listMcodeModelProviders(serverId),
        getMcodeMiniMaxApiKeyStatus(serverId).catch(() => ({ valid: false })),
      ])
      setProviders(next)
      setMinimaxKeyValid(keyStatus.valid)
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
    async (id: string, action: () => Promise<unknown>, successMessage?: string) => {
      setBusyId(id)
      setError(null)
      setMessage(null)
      try {
        await action()
        if (successMessage) setMessage(successMessage)
        await reload()
        void refreshModels(serverId)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [reload, serverId],
  )

  const handleTest = useCallback(
    async (providerID: string) => {
      setBusyId(providerID)
      setError(null)
      setMessage(null)
      try {
        const res = await testMcodeProvider(providerID, undefined, serverId)
        if (res.ok === false || res.success === false) {
          const reason =
            (typeof res.error === 'string' && res.error) ||
            (typeof res.message === 'string' && res.message) ||
            t('mcodeProviders.testFailed')
          setError(reason)
        } else {
          setMessage(t('mcodeProviders.testOk'))
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyId(null)
      }
    },
    [serverId, t],
  )

  const handleCreate = useCallback(async () => {
    if (!form.baseURL.trim() || !form.apiKey.trim()) return
    setBusyId('__create__')
    setError(null)
    setMessage(null)
    try {
      await createMcodeProvider(
        {
          name: form.name.trim() || undefined,
          baseURL: form.baseURL.trim(),
          apiKey: form.apiKey.trim(),
          apiFormat: form.apiFormat,
          saveAndUse: true,
        },
        serverId,
      )
      setForm({ name: '', baseURL: '', apiKey: '', apiFormat: 'openai-completions' })
      setShowAdd(false)
      setMessage(t('mcodeProviders.created'))
      await reload()
      void refreshModels(serverId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }, [form, reload, serverId, t])

  return (
    <SettingsSection
      title={t('mcodeProviders.title')}
      description={t('mcodeProviders.description')}
      actions={
        <>
          <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
            <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
          </IconButton>
          <Button size="sm" variant="secondary" onClick={() => setShowAdd(prev => !prev)} aria-expanded={showAdd}>
            <PlusIcon size={12} />
            {t('mcodeProviders.add')}
          </Button>
        </>
      }
    >
      <SettingsCardRow className="flex items-center gap-2 text-ui-caption text-text-400">
        <span>{t('mcodeProviders.count', { count: providers.length })}</span>
        {minimaxKeyValid !== null ? (
          <span className={minimaxKeyValid ? 'text-success-100' : 'text-text-400'}>
            {minimaxKeyValid ? t('mcodeProviders.keyConfigured') : t('mcodeProviders.keyMissing')}
          </span>
        ) : null}
      </SettingsCardRow>

      {showAdd ? (
        <SettingsCardRow>
          <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-ui-caption text-text-300">
            {t('mcodeProviders.name')}
            <input
              className={settingsFieldClass}
              value={form.name}
              onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))}
              placeholder={t('mcodeProviders.namePlaceholder')}
            />
          </label>
          <label className="flex flex-col gap-1 text-ui-caption text-text-300">
            {t('mcodeProviders.apiFormat')}
            <Select value={form.apiFormat} onValueChange={value => setForm(prev => ({ ...prev, apiFormat: value }))}>
              <SelectTrigger className={settingsFieldClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai-completions">openai-completions</SelectItem>
                <SelectItem value="anthropic-messages">anthropic-messages</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-ui-caption text-text-300 sm:col-span-2">
            {t('mcodeProviders.baseURL')}
            <input
              className={settingsFieldClass}
              value={form.baseURL}
              onChange={e => setForm(prev => ({ ...prev, baseURL: e.target.value }))}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <label className="flex flex-col gap-1 text-ui-caption text-text-300 sm:col-span-2">
            {t('mcodeProviders.apiKey')}
            <input
              type="password"
              className={settingsFieldClass}
              value={form.apiKey}
              onChange={e => setForm(prev => ({ ...prev, apiKey: e.target.value }))}
              placeholder="sk-..."
            />
          </label>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
              {t('mcodeProviders.cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => void handleCreate()}
              disabled={busyId === '__create__' || !form.baseURL.trim() || !form.apiKey.trim()}
            >
              {t('mcodeProviders.save')}
            </Button>
          </div>
          </div>
        </SettingsCardRow>
      ) : null}

      {message ? <SettingsCardRow className="text-ui-caption text-success-100">{message}</SettingsCardRow> : null}
      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}

      {loading && providers.length === 0 ? (
        <SettingsCardRow className="py-8 text-center text-ui-caption text-text-400">{t('mcodeProviders.loading')}</SettingsCardRow>
      ) : providers.length === 0 ? (
        <SettingsCardRow className="py-8 text-center text-ui-caption text-text-400">{t('mcodeProviders.empty')}</SettingsCardRow>
      ) : (
        <>
          {providers.map(provider => {
            const isCustom = provider.source === 'custom_provider' || provider.kind === 'custom'
            const busy = busyId === provider.providerID
            const enabled = provider.enabled !== false
            return (
              <SettingsCardRow
                key={provider.providerID}
                data-testid={`mcode-provider-${provider.providerID}`}
                className="flex flex-wrap items-center gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-ui-base font-semibold text-text-100">{provider.name}</span>
                    {!enabled ? (
                      <span className="rounded bg-bg-200 px-1.5 py-0.5 text-ui-xs text-text-400">
                        {t('mcodeProviders.disabled')}
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate text-ui-xs font-mono text-text-400">
                    {provider.providerID}
                    {provider.baseURL ? ` · ${provider.baseURL}` : ''}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-ui-xs text-text-400">
                    <span>{t('mcodeProviders.models', { count: provider.models.length })}</span>
                    {provider.maskedApiKey ? <span>{provider.maskedApiKey}</span> : null}
                    {provider.apiFormat ? <span>{provider.apiFormat}</span> : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleTest(provider.providerID)}
                  >
                    {busy ? t('mcodeProviders.testing') : t('mcodeProviders.test')}
                  </Button>
                  {isCustom ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          void runAction(provider.providerID, () =>
                            updateMcodeProvider({ providerID: provider.providerID, enabled: !enabled }, serverId),
                          )
                        }
                      >
                        {enabled ? t('mcodeProviders.disable') : t('mcodeProviders.enable')}
                      </Button>
                      <IconButton
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        aria-label={t('mcodeProviders.delete')}
                        title={t('mcodeProviders.delete')}
                        onClick={() =>
                          void runAction(
                            provider.providerID,
                            () => deleteMcodeProvider(provider.providerID, serverId),
                            t('mcodeProviders.deleted'),
                          )
                        }
                      >
                        <CloseIcon size={12} />
                      </IconButton>
                    </>
                  ) : null}
                </div>
              </SettingsCardRow>
            )
          })}
        </>
      )}
    </SettingsSection>
  )
}
