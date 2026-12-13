// ============================================
// OpenCodeCapabilities — OpenCode v2 能力中心
// ============================================
//
// 按「常用管理 / 服务端状态与实验能力」分组，使用与其余设置页一致的
// SettingsSection + SettingRow + ExpandableSection 折叠布局。
// 各能力改为按需展开时才发起请求，避免打开页签时并发 14 个实验端点。

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ExpandableSection, Input, Textarea } from '../../../components/ui'
import { ChevronDownIcon, RetryIcon, TrashIcon } from '../../../components/Icons'
import { useCurrentDirectory } from '../../../hooks'
import { useCurrentSessionId } from '../../../store'
import { serverStore } from '../../../store/serverStore'
import { cn } from '../../../utils/cn'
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
import { SettingRow, SettingsSection } from './SettingsUI'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function JsonBlock({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="text-ui-xs text-text-500">-</span>
  return (
    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-bg-200/40 p-2.5 font-mono text-ui-xs text-text-300">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function useLazyLoader<T>(key: string, enabled: boolean, loader: () => Promise<T>) {
  const loaderRef = useRef(loader)
  loaderRef.current = loader
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [disabled, setDisabled] = useState(false)
  const [loading, setLoading] = useState(false)
  const loadedKeyRef = useRef<string | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    setError(null)
    setDisabled(false)
    try {
      setData(await loaderRef.current())
      loadedKeyRef.current = key
    } catch (e) {
      if (isFeatureDisabled(e)) setDisabled(true)
      else setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [key])

  useEffect(() => {
    if (!enabled) return
    if (loadedKeyRef.current === key) return
    void refetch()
  }, [enabled, key, refetch])

  return { data, error, disabled, loading, refetch }
}

interface CapabilityRowProps {
  title: string
  description: string
  open: boolean
  onToggle: () => void
  loading?: boolean
  error?: string | null
  disabled?: boolean
  onRefresh?: () => void
  refreshLabel: string
  disabledLabel: string
  badge?: ReactNode
  children: ReactNode
}

function CapabilityRow({
  title,
  description,
  open,
  onToggle,
  loading = false,
  error = null,
  disabled = false,
  onRefresh,
  refreshLabel,
  disabledLabel,
  badge,
  children,
}: CapabilityRowProps) {
  return (
    <>
      <SettingRow label={title} description={description} onClick={onToggle}>
        <div className="flex items-center gap-2">
          {badge}
          <ChevronDownIcon
            size={14}
            className={cn('text-text-400 transition-transform duration-150', open ? '' : '-rotate-90')}
          />
        </div>
      </SettingRow>

      <ExpandableSection show={open}>
        <div className="border-t border-edge-muted/60 bg-bg-200/20 px-4 py-3">
          {onRefresh && (
            <div className="mb-2 flex justify-end">
              <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}>
                <RetryIcon size={13} />
                <span className="ml-1">{refreshLabel}</span>
              </Button>
            </div>
          )}
          {disabled ? (
            <p className="text-ui-xs text-text-400">{disabledLabel}</p>
          ) : (
            <>
              {error ? <p className="mb-2 text-ui-xs text-danger-100">{error}</p> : null}
              {loading ? <p className="text-ui-xs text-text-400">…</p> : children}
            </>
          )}
        </div>
      </ExpandableSection>
    </>
  )
}

type CapabilityKey =
  | 'sessionIo'
  | 'savedPermissions'
  | 'plugins'
  | 'jobs'
  | 'artifacts'
  | 'webSearch'
  | 'instructions'
  | 'usage'
  | 'flags'
  | 'push'
  | 'references'
  | 'voice'
  | 'machines'
  | 'migration'

export function OpenCodeCapabilities() {
  const { i18n } = useTranslation('settings')
  const zh = i18n.language.startsWith('zh')
  const L = (zhText: string, enText: string) => (zh ? zhText : enText)
  const directory = useCurrentDirectory()
  const serverId = serverStore.getActiveServerId()
  const sessionId = useCurrentSessionId()

  const [openMap, setOpenMap] = useState<Partial<Record<CapabilityKey, boolean>>>({ sessionIo: true })
  const isOpen = (key: CapabilityKey) => Boolean(openMap[key])
  const toggle = (key: CapabilityKey) => setOpenMap(prev => ({ ...prev, [key]: !prev[key] }))

  const savedPermissions = useLazyLoader<SavedPermission[]>(
    `savedperm:${serverId}`,
    isOpen('savedPermissions'),
    () => listSavedPermissions(serverId),
  )
  const plugins = useLazyLoader<PluginInfo[]>(
    `plugins:${serverId}:${directory}`,
    isOpen('plugins'),
    () => checkPluginUpdates(directory, serverId),
  )
  const jobs = useLazyLoader(`jobs:${serverId}`, isOpen('jobs'), () => listBackgroundJobs(serverId))
  const artifacts = useLazyLoader(`artifacts:${serverId}:${directory}`, isOpen('artifacts'), () =>
    listArtifacts(directory, serverId),
  )
  const providers = useLazyLoader(`artproviders:${serverId}:${directory}`, isOpen('artifacts'), () =>
    listArtifactProviders(directory, serverId),
  )
  const searchProviders = useLazyLoader<SearchProvider[]>(
    `searchproviders:${serverId}:${directory}`,
    isOpen('webSearch'),
    () => listSearchProviders(directory, serverId),
  )
  const instructions = useLazyLoader<InstructionEntry[]>(
    `instructions:${serverId}:${sessionId ?? ''}`,
    isOpen('instructions') && Boolean(sessionId),
    () => (sessionId ? listInstructionEntries(sessionId, serverId) : Promise.resolve([])),
  )

  const usage = useLazyLoader<UsageLimits | null>(`usage:${serverId}:${directory}`, isOpen('usage'), () =>
    getUsageLimits(directory, serverId),
  )
  const flags = useLazyLoader(`flags:${serverId}:${directory}`, isOpen('flags'), () =>
    getFeatureFlags(directory, serverId),
  )
  const push = useLazyLoader<PushInfo>(`push:${serverId}`, isOpen('push'), () => getPushInfo(serverId))
  const references = useLazyLoader<ReferenceInfo[]>(
    `references:${serverId}:${directory}`,
    isOpen('references'),
    () => listReferences(directory, serverId),
  )
  const voice = useLazyLoader(`voice:${serverId}`, isOpen('voice'), () => listVoiceModels(serverId))
  const machines = useLazyLoader(`machines:${serverId}`, isOpen('machines'), () => listMachines(serverId))
  const migration = useLazyLoader(`migration:${serverId}`, isOpen('migration'), () => getMigrationStatus(serverId))

  const [actionError, setActionError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchProvider, setSearchProvider] = useState('')
  const [searchResult, setSearchResult] = useState<WebSearchResponse | null>(null)
  const [instrKey, setInstrKey] = useState('')
  const [instrValue, setInstrValue] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [importSuccess, setImportSuccess] = useState(false)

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
    setImportSuccess(false)
    try {
      const parsed: unknown = JSON.parse(await file.text())
      await importSession(parsed, serverId)
      setImportSuccess(true)
    } catch (e) {
      setImportError(errorText(e))
    }
  }

  const refreshLabel = L('刷新', 'Refresh')
  const disabledLabel = L('当前服务端未启用该能力', 'Not enabled on this server')
  const jobList = (jobs.data as BackgroundJob[] | null) ?? []
  const pluginTargets = updatablePluginTargets((plugins.data ?? []) as PluginInfo[])
  const artifactList = (artifacts.data as { id: string; title: string; entry: string; url: string }[] | null) ?? []

  return (
    <div>
      {actionError ? (
        <div className="mb-4 rounded-lg border border-danger-100/30 bg-danger-bg px-3 py-2 text-ui-xs text-danger-100">
          {actionError}
        </div>
      ) : null}

      {/* 1. 常用管理 */}
      <SettingsSection
        title={L('常用管理', 'Management')}
        description={L('会话导入导出、权限规则、插件与任务（展开后加载）', 'Session I/O, permissions, plugins & tasks (loads on expand)')}
      >
        <CapabilityRow
          title={L('会话导入 / 导出', 'Session import / export')}
          description={L('导出当前会话 JSON，或导入历史会话', 'Export current session or import from JSON')}
          open={isOpen('sessionIo')}
          onToggle={() => toggle('sessionIo')}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" disabled={!sessionId} onClick={() => void handleExport()}>
              {L('导出当前会话', 'Export current session')}
            </Button>
            <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-edge bg-card px-3 text-ui-caption font-medium text-text-200 transition-colors hover:bg-hover hover:text-text-100">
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
          {!sessionId && (
            <p className="mt-2 text-ui-xs text-text-400">{L('请先打开一个会话再导出', 'Open a session to export')}</p>
          )}
          {importSuccess ? (
            <p className="mt-2 text-ui-xs text-success-100">{L('导入成功', 'Imported successfully')}</p>
          ) : null}
          {importError ? <p className="mt-2 text-ui-xs text-danger-100">{importError}</p> : null}
        </CapabilityRow>

        <CapabilityRow
          title={L('已保存权限', 'Saved permissions')}
          description={L('查看或删除服务端持久化的放行规则', 'View or remove server-side allow rules')}
          open={isOpen('savedPermissions')}
          onToggle={() => toggle('savedPermissions')}
          loading={savedPermissions.loading}
          error={savedPermissions.error}
          disabled={savedPermissions.disabled}
          onRefresh={() => void savedPermissions.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {(savedPermissions.data ?? []).length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('没有已保存权限', 'No saved permissions')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {(savedPermissions.data ?? []).map(item => (
                <div key={item.id} className="flex items-center gap-2 rounded-lg border border-edge bg-card px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-text-200">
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
        </CapabilityRow>

        <CapabilityRow
          title={L('插件更新', 'Plugin updates')}
          description={L('检查并更新服务端包插件', 'Check and update server package plugins')}
          open={isOpen('plugins')}
          onToggle={() => toggle('plugins')}
          loading={plugins.loading}
          error={plugins.error}
          disabled={plugins.disabled}
          onRefresh={() => void plugins.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {pluginTargets.length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('没有可更新的包插件', 'No package plugins to update')}</p>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                {pluginTargets.map(target => (
                  <div key={target} className="rounded-lg border border-edge bg-card px-2.5 py-1.5 font-mono text-ui-xs text-text-200">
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
        </CapabilityRow>

        <CapabilityRow
          title={L('后台任务', 'Background jobs')}
          description={L('查看或取消运行中的后台任务', 'View or cancel running background jobs')}
          open={isOpen('jobs')}
          onToggle={() => toggle('jobs')}
          loading={jobs.loading}
          error={jobs.error}
          disabled={jobs.disabled}
          onRefresh={() => void jobs.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {jobList.length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('没有后台任务', 'No background jobs')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {jobList.map((job, index) => {
                const id = String(job.id ?? `job-${index}`)
                return (
                  <div key={id} className="flex items-center gap-2 rounded-lg border border-edge bg-card px-2.5 py-1.5">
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
        </CapabilityRow>

        <CapabilityRow
          title={L('产物', 'Artifacts')}
          description={L('管理模型生成的产物文件', 'Manage model-generated artifacts')}
          open={isOpen('artifacts')}
          onToggle={() => toggle('artifacts')}
          loading={artifacts.loading}
          error={artifacts.error}
          disabled={artifacts.disabled}
          onRefresh={() => void artifacts.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {artifactList.length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('没有产物', 'No artifacts')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {artifactList.map(item => (
                <div key={item.id} className="flex items-center gap-2 rounded-lg border border-edge bg-card px-2.5 py-1.5">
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
          <p className="mt-2 text-ui-xs text-text-400">
            {L('产物提供方', 'Providers')}:{' '}
            {(providers.data as { id: string; name: string; default?: boolean }[] | null)
              ?.map(p => `${p.name}${p.default ? '*' : ''}`)
              .join(', ') || '-'}
          </p>
        </CapabilityRow>

        <CapabilityRow
          title={L('联网搜索', 'Web search')}
          description={L('查看搜索提供方并测试搜索', 'Inspect search providers and run a test query')}
          open={isOpen('webSearch')}
          onToggle={() => toggle('webSearch')}
          loading={searchProviders.loading}
          error={searchProviders.error}
          disabled={searchProviders.disabled}
          onRefresh={() => void searchProviders.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {(searchProviders.data ?? []).length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('未配置搜索提供方', 'No search providers configured')}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {(searchProviders.data ?? []).map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSearchProvider(searchProvider === p.id ? '' : p.id)}
                  className={cn(
                    'rounded-md border px-2 py-0.5 text-ui-xs transition-colors',
                    searchProvider === p.id
                      ? 'border-accent-main-100 bg-accent-main-100/10 text-text-100'
                      : 'border-edge bg-card text-text-400 hover:bg-hover',
                  )}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex gap-2">
            <Input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={L('输入搜索词...', 'Search query...')}
              onKeyDown={e => {
                if (e.key === 'Enter') void doSearch()
              }}
            />
            <Button variant="primary" size="sm" onClick={() => void doSearch()}>
              {L('搜索', 'Search')}
            </Button>
          </div>
          {searchResult ? (
            <div className="mt-2">
              <JsonBlock value={searchResult} />
            </div>
          ) : null}
        </CapabilityRow>

        <CapabilityRow
          title={L('会话指令条目', 'Session instructions')}
          description={L('查看或写入当前会话的指令键值', 'Inspect or put instruction entries for current session')}
          open={isOpen('instructions')}
          onToggle={() => toggle('instructions')}
          loading={instructions.loading}
          error={instructions.error}
          disabled={instructions.disabled}
          onRefresh={sessionId ? () => void instructions.refetch() : undefined}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {!sessionId ? (
            <p className="text-ui-xs text-text-400">{L('请先打开一个会话', 'Open a session first')}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {(instructions.data ?? []).length === 0 ? (
                <p className="text-ui-xs text-text-400">{L('没有条目', 'No entries')}</p>
              ) : (
                (instructions.data ?? []).map(entry => (
                  <div key={entry.key} className="flex items-start gap-2 rounded-lg border border-edge bg-card px-2.5 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-ui-xs text-text-200">{entry.key}</div>
                      <div className="truncate font-mono text-ui-xs text-text-400">{JSON.stringify(entry.value)}</div>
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
              <div className="flex flex-col gap-2 pt-1">
                <Input value={instrKey} onChange={e => setInstrKey(e.target.value)} placeholder={L('键名', 'Key')} />
                <Textarea
                  value={instrValue}
                  rows={2}
                  onChange={e => setInstrValue(e.target.value)}
                  placeholder={L('值（支持 JSON 或纯文本）', 'Value (JSON or plain text)')}
                />
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" disabled={!instrKey.trim()} onClick={() => void addInstruction()}>
                    {L('写入', 'Save')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CapabilityRow>
      </SettingsSection>

      {/* 2. 服务端状态与实验能力 */}
      <SettingsSection
        title={L('服务端状态与实验能力', 'Server status & experimental')}
        description={L('按需查看服务端实验接口与诊断信息', 'Inspect server experimental endpoints on demand')}
      >
        <CapabilityRow
          title={L('用量与配额', 'Usage & limits')}
          description={L('当前工作区的用量与预算', 'Workspace usage and budgets')}
          open={isOpen('usage')}
          onToggle={() => toggle('usage')}
          loading={usage.loading}
          error={usage.error}
          disabled={usage.disabled}
          onRefresh={() => void usage.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <JsonBlock value={usage.data} />
        </CapabilityRow>

        <CapabilityRow
          title={L('功能开关', 'Feature flags')}
          description={L('服务端启用的实验特性标记', 'Server-side feature flags')}
          open={isOpen('flags')}
          onToggle={() => toggle('flags')}
          loading={flags.loading}
          error={flags.error}
          disabled={flags.disabled}
          onRefresh={() => void flags.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {flags.data && Object.keys(flags.data).length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(flags.data).map(([key, on]) => (
                <span
                  key={key}
                  className={cn(
                    'rounded-md border px-2 py-0.5 font-mono text-ui-xs',
                    on ? 'border-success-100/40 text-success-100' : 'border-edge text-text-400',
                  )}
                >
                  {key}: {String(on)}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-ui-xs text-text-400">{L('没有开关', 'No flags')}</p>
          )}
        </CapabilityRow>

        <CapabilityRow
          title={L('推送通知', 'Push notifications')}
          description={L('服务端推送状态与暂停控制', 'Server push status and pause toggle')}
          open={isOpen('push')}
          onToggle={() => toggle('push')}
          loading={push.loading}
          error={push.error}
          disabled={push.disabled}
          onRefresh={() => void push.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <JsonBlock value={push.data} />
          <div className="mt-2 flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void run(() => setPushPaused(Boolean(push.data?.settings?.paused) === false, serverId), push.refetch)
              }
            >
              {push.data?.settings?.paused ? L('恢复推送', 'Resume push') : L('暂停推送', 'Pause push')}
            </Button>
          </div>
        </CapabilityRow>

        <CapabilityRow
          title={L('引用目录', 'References')}
          description={L('服务端可见的外部引用目录', 'External references visible to server')}
          open={isOpen('references')}
          onToggle={() => toggle('references')}
          loading={references.loading}
          error={references.error}
          disabled={references.disabled}
          onRefresh={() => void references.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          {(references.data ?? []).length === 0 ? (
            <p className="text-ui-xs text-text-400">{L('没有引用目录', 'No references')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {(references.data ?? []).map(ref => (
                <div key={`${ref.name}:${ref.path}`} className="rounded-lg border border-edge bg-card px-2.5 py-1.5">
                  <div className="text-ui-xs font-medium text-text-200">{ref.name}</div>
                  <div className="truncate font-mono text-ui-xs text-text-400">{ref.path}</div>
                </div>
              ))}
            </div>
          )}
        </CapabilityRow>

        <CapabilityRow
          title={L('语音模型', 'Voice models')}
          description={L('服务端可用的语音模型列表', 'Available server voice models')}
          open={isOpen('voice')}
          onToggle={() => toggle('voice')}
          loading={voice.loading}
          error={voice.error}
          disabled={voice.disabled}
          onRefresh={() => void voice.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <JsonBlock value={voice.data} />
        </CapabilityRow>

        <CapabilityRow
          title={L('多机', 'Machines')}
          description={L('已连接的远程主机信息', 'Connected remote machines')}
          open={isOpen('machines')}
          onToggle={() => toggle('machines')}
          loading={machines.loading}
          error={machines.error}
          disabled={machines.disabled}
          onRefresh={() => void machines.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <JsonBlock value={machines.data} />
        </CapabilityRow>

        <CapabilityRow
          title={L('V1 迁移状态', 'V1 migration')}
          description={L('服务端从 V1 迁移的状态', 'Server-side V1 migration status')}
          open={isOpen('migration')}
          onToggle={() => toggle('migration')}
          loading={migration.loading}
          error={migration.error}
          disabled={migration.disabled}
          onRefresh={() => void migration.refetch()}
          refreshLabel={refreshLabel}
          disabledLabel={disabledLabel}
        >
          <JsonBlock value={migration.data} />
        </CapabilityRow>
      </SettingsSection>
    </div>
  )
}
