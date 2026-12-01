// ============================================
// OpenCodeCapabilities — OpenCode v2 能力中心
// ============================================
//
// 集中展示/操作 OCC 之前没有入口的 v2 端:
// 用量、功能开关、后台任务、产物、联网搜索、已保存权限、插件更新、推送、
// 语音模型、多机、引用目录、迁移状态、会话导入导出、会话指令条目。
//
// 说明:这些端点多为 experimental,字段可能变化;这里用防御性渲染,
// 详情统一以 JSON 形式展示,避免服务端字段一变就白屏。

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../../components/ui/Button'
import { Input, Textarea } from '../../../components/ui/Input'
import { RetryIcon, TrashIcon } from '../../../components/Icons'
import { useCurrentDirectory } from '../../../hooks'
import { useCurrentSessionId } from '../../../store'
import { serverStore } from '../../../store/serverStore'
import { saveData } from '../../../utils/downloadUtils'
import {
  cancelBackgroundJob,
  checkPluginUpdates,
  deleteArtifact,
  deleteInstructionEntry,
  deleteSavedPermission,
  exportSession,
  getFeatureFlags,
  getMigrationStatus,
  getPushInfo,
  getUsageLimits,
  importSession,
  isFeatureDisabled,
  listArtifactProviders,
  listArtifacts,
  listBackgroundJobs,
  listInstructionEntries,
  listMachines,
  listReferences,
  listSavedPermissions,
  listSearchProviders,
  listVoiceModels,
  putInstructionEntry,
  setPushPaused,
  updatePlugins,
  updatablePluginTargets,
  webSearch,
  type BackgroundJob,
  type InstructionEntry,
  type PluginInfo,
  type PushInfo,
  type ReferenceInfo,
  type SavedPermission,
  type SearchProvider,
  type UsageLimits,
  type WebSearchResponse,
} from '../../../api/opencodeFeatures'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function JsonBlock({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="text-ui-xs text-text-500">-</span>
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-bg-200/40 p-2 text-ui-xs text-text-300">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function useLoader<T>(key: string, loader: () => Promise<T>) {
  const loaderRef = useRef(loader)
  loaderRef.current = loader
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [disabled, setDisabled] = useState(false)
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    setLoading(true)
    setError(null)
    setDisabled(false)
    try {
      setData(await loaderRef.current())
    } catch (e) {
      if (isFeatureDisabled(e)) setDisabled(true)
      else setError(errorText(e))
    } finally {
      setLoading(false)
    }
    // key 变化需要重建 refetch,让 useLoader 的调用方在切换会话/目录后重新拉取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    void refetch()
  }, [refetch])

  return { data, error, disabled, loading, refetch }
}

function Section({
  title,
  description,
  loading,
  error,
  disabled,
  onRefresh,
  children,
  refreshLabel,
  disabledLabel,
}: {
  title: string
  description?: string
  loading: boolean
  error: string | null
  disabled?: boolean
  onRefresh: () => void
  children: ReactNode
  refreshLabel: string
  disabledLabel: string
}) {
  return (
    <section className="rounded-lg border border-border-200 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-ui-caption font-medium text-text-100">{title}</h3>
          {description ? <p className="mt-0.5 text-ui-xs text-text-500">{description}</p> : null}
        </div>
        <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}>
          <RetryIcon size={14} />
          <span className="ml-1">{refreshLabel}</span>
        </Button>
      </div>
      {disabled ? (
        <p className="mt-2 text-ui-xs text-text-500">{disabledLabel}</p>
      ) : (
        <>
          {error ? <p className="mt-2 text-ui-xs text-danger-100">{error}</p> : null}
          <div className="mt-2">{loading ? <p className="text-ui-xs text-text-500">…</p> : children}</div>
        </>
      )}
    </section>
  )
}

export function OpenCodeCapabilities() {
  const { i18n } = useTranslation('settings')
  const zh = i18n.language.startsWith('zh')
  const L = (zhText: string, enText: string) => (zh ? zhText : enText)
  const directory = useCurrentDirectory()
  const serverId = serverStore.getActiveServerId()
  const sessionId = useCurrentSessionId()

  const usage = useLoader<UsageLimits | null>(`usage:${serverId}:${directory}`, () =>
    getUsageLimits(directory, serverId),
  )
  const flags = useLoader(`flags:${serverId}:${directory}`, () => getFeatureFlags(directory, serverId))
  const jobs = useLoader(`jobs:${serverId}`, () => listBackgroundJobs(serverId))
  const artifacts = useLoader(`artifacts:${serverId}:${directory}`, () => listArtifacts(directory, serverId))
  const providers = useLoader(`artproviders:${serverId}:${directory}`, () =>
    listArtifactProviders(directory, serverId),
  )
  const searchProviders = useLoader<SearchProvider[]>(`searchproviders:${serverId}:${directory}`, () =>
    listSearchProviders(directory, serverId),
  )
  const savedPermissions = useLoader<SavedPermission[]>(`savedperm:${serverId}`, () => listSavedPermissions(serverId))
  const plugins = useLoader<PluginInfo[]>(`plugins:${serverId}:${directory}`, () => checkPluginUpdates(directory, serverId))
  const push = useLoader<PushInfo>(`push:${serverId}`, () => getPushInfo(serverId))
  const voice = useLoader(`voice:${serverId}`, () => listVoiceModels(serverId))
  const machines = useLoader(`machines:${serverId}`, () => listMachines(serverId))
  const references = useLoader<ReferenceInfo[]>(`references:${serverId}:${directory}`, () =>
    listReferences(directory, serverId),
  )
  const migration = useLoader(`migration:${serverId}`, () => getMigrationStatus(serverId))
  const instructions = useLoader<InstructionEntry[]>(
    `instructions:${serverId}:${sessionId ?? ''}`,
    () => (sessionId ? listInstructionEntries(sessionId, serverId) : Promise.resolve([])),
  )

  const [actionError, setActionError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchProvider, setSearchProvider] = useState('')
  const [searchResult, setSearchResult] = useState<WebSearchResponse | null>(null)
  const [instrKey, setInstrKey] = useState('')
  const [instrValue, setInstrValue] = useState('')
  const [importError, setImportError] = useState<string | null>(null)

  const run = async (action: () => Promise<unknown>, after?: () => Promise<unknown>) => {
    setActionError(null)
    try {
      await action()
      if (after) await after()
    } catch (e) {
      setActionError(errorText(e))
    }
  }

  const doSearch = async () => {
    if (!searchQuery.trim()) return
    setActionError(null)
    try {
      setSearchResult(await webSearch(searchQuery.trim(), searchProvider || undefined, directory, serverId))
    } catch (e) {
      setActionError(errorText(e))
    }
  }

  const addInstruction = async () => {
    if (!sessionId || !instrKey.trim()) return
    let value: unknown = instrValue
    try {
      value = JSON.parse(instrValue)
    } catch {
      // 非 JSON 就按字符串存
    }
    await run(
      () => putInstructionEntry(sessionId, instrKey.trim(), value, serverId),
      instructions.refetch,
    )
    setInstrKey('')
    setInstrValue('')
  }

  const handleExport = async () => {
    if (!sessionId) return
    setActionError(null)
    try {
      const data = await exportSession(sessionId, false, serverId)
      saveData(new TextEncoder().encode(JSON.stringify(data, null, 2)), `${sessionId}.json`, 'application/json')
    } catch (e) {
      setActionError(errorText(e))
    }
  }

  const handleImport = async (file: File) => {
    setImportError(null)
    try {
      const parsed: unknown = JSON.parse(await file.text())
      await importSession(parsed, serverId)
    } catch (e) {
      setImportError(errorText(e))
    }
  }

  const refreshLabel = L('刷新', 'Refresh')
  const jobList = (jobs.data as BackgroundJob[] | null) ?? []
  const pluginTargets = updatablePluginTargets((plugins.data ?? []) as PluginInfo[])
  const artifactList = (artifacts.data as { id: string; title: string; entry: string; url: string }[] | null) ?? []

  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui-sm text-text-400">
        {L(
          '这里是 OCC 对 OpenCode v2 实验性/管理型能力的集中入口。标注 experimental 的接口可能随版本变化。',
          'A single place for OpenCode v2 experimental and administrative capabilities. Experimental APIs may change.',
        )}
      </p>
      {actionError ? <p className="text-ui-xs text-danger-100">{actionError}</p> : null}

      <Section
        title={L('用量与配额', 'Usage & limits')}
        description={L('当前工作区的用量与预算(experimental/usage/limits)。', 'Workspace usage and budgets.')}
        loading={usage.loading}
        error={usage.error}
        disabled={usage.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={usage.refetch}
        refreshLabel={refreshLabel}
      >
        <JsonBlock value={usage.data} />
      </Section>

      <Section
        title={L('功能开关', 'Feature flags')}
        description={L('服务端 Feature Flags(experimental/flag)。', 'Server feature flags.')}
        loading={flags.loading}
        error={flags.error}
        disabled={flags.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={flags.refetch}
        refreshLabel={refreshLabel}
      >
        {flags.data && Object.keys(flags.data).length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(flags.data).map(([key, on]) => (
              <span
                key={key}
                className={`rounded-md border px-2 py-0.5 text-ui-xs ${
                  on ? 'border-success-100/40 text-success-100' : 'border-border-200 text-text-500'
                }`}
              >
                {key}: {String(on)}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-ui-xs text-text-500">{L('没有开关', 'No flags')}</p>
        )}
      </Section>

      <Section
        title={L('后台任务', 'Background jobs')}
        description={L('图片/视频/子代理/Code Mode 等后台任务,可取消。', 'Image/video/subagent/Code Mode jobs; cancellable.')}
        loading={jobs.loading}
        error={jobs.error}
        disabled={jobs.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={jobs.refetch}
        refreshLabel={refreshLabel}
      >
        {jobList.length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有后台任务', 'No background jobs')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {jobList.map((job, index) => {
              const id = String(job.id ?? `job-${index}`)
              return (
                <div key={id} className="flex items-center gap-2 rounded border border-border-200 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-ui-xs text-text-200">
                    {String(job.kind ?? 'job')} · {String(job.status ?? '')} · {String(job.title ?? id)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void run(() => cancelBackgroundJob(id, serverId), jobs.refetch)}
                  >
                    {L('取消', 'Cancel')}
                  </Button>
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <Section
        title={L('产物', 'Artifacts')}
        description={L('模型创建的产物(experimental/artifacts)。', 'Artifacts created by the model.')}
        loading={artifacts.loading}
        error={artifacts.error}
        disabled={artifacts.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={artifacts.refetch}
        refreshLabel={refreshLabel}
      >
        {artifactList.length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有产物', 'No artifacts')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {artifactList.map(item => (
              <div key={item.id} className="flex items-center gap-2 rounded border border-border-200 px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-ui-xs text-text-200">
                  {item.title} · {item.entry}
                </span>
                {item.url ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-ui-xs text-accent-main-100 hover:underline"
                  >
                    {L('打开', 'Open')}
                  </a>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void run(() => deleteArtifact(item.id, directory, serverId), artifacts.refetch)}
                >
                  <TrashIcon size={14} />
                </Button>
              </div>
            ))}
          </div>
        )}
        <p className="mt-1 text-ui-xs text-text-500">
          {L('产物 Provider', 'Artifact providers')}:{' '}
          {(providers.data as { id: string; name: string; default?: boolean }[] | null)
            ?.map(p => `${p.name}${p.default ? '*' : ''}`)
            .join(', ') || '-'}
        </p>
      </Section>

      <Section
        title={L('联网搜索', 'Web search')}
        description={L('列出 provider 并直接发起一次搜索。', 'List providers and run a search.')}
        loading={searchProviders.loading}
        error={searchProviders.error}
        disabled={searchProviders.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={searchProviders.refetch}
        refreshLabel={refreshLabel}
      >
        {(searchProviders.data ?? []).length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有可用的搜索 provider(需在服务端配置)', 'No search providers configured')}</p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {(searchProviders.data ?? []).map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSearchProvider(searchProvider === p.id ? '' : p.id)}
              className={`rounded-md border px-2 py-0.5 text-ui-xs ${
                searchProvider === p.id ? 'border-accent-main-100 text-text-100' : 'border-border-200 text-text-400'
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <Input value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="query" />
          <Button variant="primary" size="sm" onClick={() => void doSearch()}>
            {L('搜索', 'Search')}
          </Button>
        </div>
        {searchResult ? <JsonBlock value={searchResult} /> : null}
      </Section>

      <Section
        title={L('已保存权限', 'Saved permissions')}
        description={L('服务端记住的 allow 规则。', 'Server-side saved allow rules.')}
        loading={savedPermissions.loading}
        error={savedPermissions.error}
        disabled={savedPermissions.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={savedPermissions.refetch}
        refreshLabel={refreshLabel}
      >
        {(savedPermissions.data ?? []).length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有已保存权限', 'No saved permissions')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {(savedPermissions.data ?? []).map(item => (
              <div key={item.id} className="flex items-center gap-2 rounded border border-border-200 px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-ui-xs text-text-200">
                  {item.action}: {item.resource}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void run(() => deleteSavedPermission(item.id, serverId), savedPermissions.refetch)}
                >
                  <TrashIcon size={14} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title={L('插件更新', 'Plugin updates')}
        description={L('检查包插件更新并一键更新。', 'Check package plugins for updates and update them.')}
        loading={plugins.loading}
        error={plugins.error}
        disabled={plugins.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={plugins.refetch}
        refreshLabel={refreshLabel}
      >
        {pluginTargets.length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有可更新的包插件', 'No package plugins to update')}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              {pluginTargets.map(target => (
                <div key={target} className="rounded border border-border-200 px-2 py-1.5 text-ui-xs text-text-200">
                  {target}
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-end">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void run(() => updatePlugins(pluginTargets, directory, serverId), plugins.refetch)}
              >
                {L('全部更新', 'Update all')}
              </Button>
            </div>
          </>
        )}
      </Section>

      <Section
        title={L('推送通知', 'Push notifications')}
        description={L('服务端推送设置与设备。', 'Server push settings and devices.')}
        loading={push.loading}
        error={push.error}
        disabled={push.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={push.refetch}
        refreshLabel={refreshLabel}
      >
        <JsonBlock value={push.data} />
        <div className="mt-2 flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void run(() => setPushPaused(Boolean(push.data?.settings?.paused) === false, serverId), push.refetch)
            }
          >
            {push.data?.settings?.paused ? L('恢复推送', 'Resume push') : L('暂停推送', 'Pause push')}
          </Button>
        </div>
      </Section>

      <Section
        title={L('语音模型', 'Voice models')}
        description={L('可用语音模型(experimental/voice/models)。', 'Available voice models.')}
        loading={voice.loading}
        error={voice.error}
        disabled={voice.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={voice.refetch}
        refreshLabel={refreshLabel}
      >
        <JsonBlock value={voice.data} />
      </Section>

      <Section
        title={L('多机', 'Machines')}
        description={L('已连接的多机(experimental/machine)。', 'Connected machines.')}
        loading={machines.loading}
        error={machines.error}
        disabled={machines.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={machines.refetch}
        refreshLabel={refreshLabel}
      >
        <JsonBlock value={machines.data} />
      </Section>

      <Section
        title={L('引用目录', 'References')}
        description={L('服务端可见的引用目录。', 'References visible to the server.')}
        loading={references.loading}
        error={references.error}
        disabled={references.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={references.refetch}
        refreshLabel={refreshLabel}
      >
        {(references.data ?? []).length === 0 ? (
          <p className="text-ui-xs text-text-500">{L('没有引用目录', 'No references')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {(references.data ?? []).map(ref => (
              <div key={`${ref.name}:${ref.path}`} className="rounded border border-border-200 px-2 py-1.5">
                <div className="text-ui-xs text-text-200">{ref.name}</div>
                <div className="truncate text-ui-xs text-text-500">{ref.path}</div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title={L('V1 迁移状态', 'V1 migration')}
        description={L('服务端从 V1 迁移的状态。', 'Server-side V1 migration status.')}
        loading={migration.loading}
        error={migration.error}
        disabled={migration.disabled}
        disabledLabel={L('该能力在当前服务端未启用', 'Not enabled on this server')}
        onRefresh={migration.refetch}
        refreshLabel={refreshLabel}
      >
        <JsonBlock value={migration.data} />
      </Section>

      <section className="rounded-lg border border-border-200 p-3">
        <h3 className="text-ui-caption font-medium text-text-100">{L('会话导入 / 导出', 'Session import / export')}</h3>
        <p className="mt-0.5 text-ui-xs text-text-500">
          {L('导出当前会话的完整 JSON,或从 JSON 导入。', 'Export the current session as JSON, or import one.')}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" disabled={!sessionId} onClick={() => void handleExport()}>
            {L('导出当前会话', 'Export current session')}
          </Button>
          <label className="cursor-pointer rounded-md border border-border-200 px-2 py-1 text-ui-xs text-text-300">
            {L('导入 JSON', 'Import JSON')}
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={e => {
                const file = e.target.files?.[0]
                if (file) void handleImport(file)
                e.target.value = ''
              }}
            />
          </label>
        </div>
        {importError ? <p className="mt-2 text-ui-xs text-danger-100">{importError}</p> : null}
      </section>

      <section className="rounded-lg border border-border-200 p-3">
        <h3 className="text-ui-caption font-medium text-text-100">{L('会话指令条目', 'Instruction entries')}</h3>
        <p className="mt-0.5 text-ui-xs text-text-500">
          {L('当前会话的 instructions entries。', 'Instruction entries for the current session.')}
        </p>
        {!sessionId ? (
          <p className="mt-2 text-ui-xs text-text-500">{L('请先打开一个会话', 'Open a session first')}</p>
        ) : (
          <div className="mt-2 flex flex-col gap-2">
            {(instructions.data ?? []).length === 0 ? (
              <p className="text-ui-xs text-text-500">{L('没有条目', 'No entries')}</p>
            ) : (
              (instructions.data ?? []).map(entry => (
                <div key={entry.key} className="flex items-start gap-2 rounded border border-border-200 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-ui-xs text-text-200">{entry.key}</div>
                    <div className="truncate text-ui-xs text-text-500">{JSON.stringify(entry.value)}</div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void run(() => deleteInstructionEntry(sessionId, entry.key, serverId), instructions.refetch)
                    }
                  >
                    <TrashIcon size={14} />
                  </Button>
                </div>
              ))
            )}
            <div className="flex flex-col gap-2">
              <Input value={instrKey} onChange={e => setInstrKey(e.target.value)} placeholder="key" />
              <Textarea
                value={instrValue}
                rows={2}
                onChange={e => setInstrValue(e.target.value)}
                placeholder='value (JSON 或纯文本)'
              />
              <div className="flex justify-end">
                <Button variant="primary" size="sm" disabled={!instrKey.trim()} onClick={() => void addInstruction()}>
                  {L('写入', 'Put')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}