import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../../components/ui'
import { CloseIcon, PlusIcon, RetryIcon } from '../../../components/Icons'
import {
  createMcodeHook,
  deleteMcodeHook,
  listMcodeHooks,
  setMcodeHookEnabled,
} from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { SegmentedControl, settingsFieldClass, SettingsCardRow } from './SettingsUI'

interface McodeHooksSectionProps {
  serverId?: string
}

interface HookRow {
  hookID: string
  name: string
  event: string
  command: string
  enabled: boolean
}

interface HooksState {
  revision: string
  hooks: HookRow[]
}

function normalizeHooks(res: Record<string, unknown>): HooksState {
  const config = (res.config && typeof res.config === 'object' ? res.config : {}) as Record<string, unknown>
  const revision = typeof config.revision === 'string' ? config.revision : ''
  const rawHooks = Array.isArray(res.hooks) ? res.hooks : []
  const hooks: HookRow[] = rawHooks.flatMap(raw => {
    if (!raw || typeof raw !== 'object') return []
    const item = raw as Record<string, unknown>
    const hookID = String(item.hook_id ?? item.hookId ?? '')
    if (!hookID) return []
    const def = (item.definition && typeof item.definition === 'object' ? item.definition : {}) as Record<
      string,
      unknown
    >
    return [
      {
        hookID,
        name: typeof def.name === 'string' ? def.name : hookID,
        event: typeof def.event === 'string' ? def.event : '',
        command: typeof def.command === 'string' ? def.command : '',
        enabled: item.enabled !== false,
      },
    ]
  })
  return { revision, hooks }
}

export function McodeHooksSection({ serverId }: McodeHooksSectionProps) {
  const { t } = useTranslation('settings')
  const [state, setState] = useState<HooksState>({ revision: '', hooks: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [scope, setScope] = useState<'1' | '2'>('1')
  const [projectDir, setProjectDir] = useState('')
  const [form, setForm] = useState({
    name: '',
    event: 'UserPromptSubmit',
    command: '',
    timeoutSeconds: '5',
  })
  const requestIdRef = useRef(0)

  const reload = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await listMcodeHooks({ scope, projectDir: scope === '2' ? projectDir.trim() : undefined }, serverId)
      if (requestId !== requestIdRef.current) return
      setState(normalizeHooks(res))
    } catch (err) {
      if (requestId !== requestIdRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [serverId, scope, projectDir])

  useEffect(() => {
    if (scope === '2' && !projectDir.trim()) {
      requestIdRef.current += 1
      setState({ revision: '', hooks: [] })
      setLoading(false)
      return
    }
    const timer = setTimeout(() => {
      void reload()
    }, 300)
    return () => clearTimeout(timer)
  }, [reload, scope, projectDir])

  const handleCreate = useCallback(async () => {
    if (!form.event.trim() || !form.command.trim()) return
    setBusy('__create__')
    setError(null)
    try {
      const timeout = Number(form.timeoutSeconds)
      await createMcodeHook(
        {
          scope,
          projectDir: scope === '2' ? projectDir.trim() : undefined,
          expectedRevision: state.revision,
          definition: {
            event: form.event.trim(),
            command: form.command.trim(),
            ...(form.name.trim() ? { name: form.name.trim() } : {}),
            ...(Number.isFinite(timeout) && timeout > 0 ? { timeout_seconds: timeout } : {}),
          },
        },
        serverId,
      )
      setForm({ name: '', event: 'UserPromptSubmit', command: '', timeoutSeconds: '5' })
      setShowAdd(false)
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [form, reload, scope, projectDir, serverId, state.revision])

  const handleDelete = useCallback(
    async (hookID: string) => {
      setBusy(hookID)
      setError(null)
      try {
        await deleteMcodeHook(
          { hookID, scope, projectDir: scope === '2' ? projectDir.trim() : undefined, expectedRevision: state.revision },
          serverId,
        )
        await reload()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [reload, scope, projectDir, serverId, state.revision],
  )

  const handleToggle = useCallback(
    async (hook: HookRow) => {
      setBusy(hook.hookID)
      setError(null)
      try {
        await setMcodeHookEnabled(
          {
            hookID: hook.hookID,
            scope,
            projectDir: scope === '2' ? projectDir.trim() : undefined,
            enabled: !hook.enabled,
            expectedRevision: state.revision,
          },
          serverId,
        )
        await reload()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [reload, scope, projectDir, serverId, state.revision],
  )

  return (
    <McodeSectionShell
      title={t('mcodeHooks.title')}
      description={t('mcodeHooks.description')}
      headerRight={
        <>
          <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
            <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
          </IconButton>
          <Button size="sm" variant="secondary" onClick={() => setShowAdd(prev => !prev)} aria-expanded={showAdd}>
            <PlusIcon size={12} />
            {t('mcodeHooks.add')}
          </Button>
        </>
      }
    >
      <SettingsCardRow className="flex flex-wrap items-center gap-2.5">
        <SegmentedControl
          value={scope}
          size="sm"
          options={[
            { value: '1', label: t('mcodeHooks.scopeUser') },
            { value: '2', label: t('mcodeHooks.scopeProject') },
          ]}
          onChange={value => setScope(value as '1' | '2')}
        />
        {scope === '2' ? (
          <input className={`${settingsFieldClass} max-w-64`} value={projectDir} onChange={e => setProjectDir(e.target.value)} placeholder={t('mcodeHooks.projectDirPlaceholder')} />
        ) : null}
      </SettingsCardRow>
      {showAdd ? (
        <SettingsCardRow>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeHooks.name')}
              <input
                className={settingsFieldClass}
                value={form.name}
                onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeHooks.event')}
              <input
                className={settingsFieldClass}
                value={form.event}
                onChange={e => setForm(prev => ({ ...prev, event: e.target.value }))}
                placeholder="UserPromptSubmit"
              />
            </label>
            <label className="flex flex-col gap-1 text-ui-caption text-text-300 sm:col-span-2">
              {t('mcodeHooks.command')}
              <input
                className={settingsFieldClass}
                value={form.command}
                onChange={e => setForm(prev => ({ ...prev, command: e.target.value }))}
                placeholder="node /path/to/hook.mjs"
              />
            </label>
            <label className="flex flex-col gap-1 text-ui-caption text-text-300">
              {t('mcodeHooks.timeout')}
              <input
                className={settingsFieldClass}
                value={form.timeoutSeconds}
                onChange={e => setForm(prev => ({ ...prev, timeoutSeconds: e.target.value }))}
              />
            </label>
            <div className="flex items-end justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
                {t('mcodeHooks.cancel')}
              </Button>
              <Button
                size="sm"
                disabled={busy === '__create__' || !form.event.trim() || !form.command.trim()}
                onClick={() => void handleCreate()}
              >
                {t('mcodeHooks.save')}
              </Button>
            </div>
          </div>
        </SettingsCardRow>
      ) : null}

      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}
      {loading && state.hooks.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeHooks.loading')}</SettingsCardRow>
      ) : state.hooks.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeHooks.empty')}</SettingsCardRow>
      ) : (
        <>
          {state.hooks.map(hook => (
            <SettingsCardRow
              key={hook.hookID}
              data-testid={`mcode-hook-${hook.hookID}`}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-base font-semibold text-text-100">{hook.name}</div>
                <div className="truncate text-ui-xs text-text-400">
                  {hook.event} · {hook.command}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="ghost" disabled={busy === hook.hookID} onClick={() => void handleToggle(hook)}>
                  {hook.enabled ? t('mcodeHooks.disable') : t('mcodeHooks.enable')}
                </Button>
                <IconButton
                  size="sm"
                  variant="danger"
                  disabled={busy === hook.hookID}
                  aria-label={t('mcodeHooks.delete')}
                  title={t('mcodeHooks.delete')}
                  onClick={() => void handleDelete(hook.hookID)}
                >
                  <CloseIcon size={12} />
                </IconButton>
              </div>
            </SettingsCardRow>
          ))}
        </>
      )}
    </McodeSectionShell>
  )
}
