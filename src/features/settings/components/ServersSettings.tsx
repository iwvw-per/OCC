import { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  IconButton,
  Switch,
  NativeTooltip,
  ConfirmDialog,
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from '../../../components/ui'
import {
  TrashIcon,
  WifiIcon,
  WifiOffIcon,
  SpinnerIcon,
  KeyIcon,
  PencilIcon,
  RetryIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  GripVerticalIcon,
} from '../../../components/Icons'
import { useServerStore, useRouter } from '../../../hooks'
import { messageStore } from '../../../store'
import { settingsFieldClass, SettingsSection } from './SettingsUI'
import { cn } from '../../../utils/cn'
import { interactive } from '../../../utils/interaction'
import { serverStore, LOCAL_SERVER_ID, type ServerConfig, type ServerHealth } from '../../../store/serverStore'
import { AiAgentAccountSettings, PreferencesSyncSettings } from './AiAgentAccountSettings'
import { HarnessIcon } from '../../../components/HarnessIcon'
import { harnessFromProvider, harnessLabel } from '../../../components/harnessBrand'

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/
/** 显示名长度上限，避免列表项把右侧操作按钮挤穿 */
const SERVER_NAME_MAX_LENGTH = 40

function isHttpsIpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
    return parsed.protocol === 'https:' && (IPV4_PATTERN.test(hostname) || hostname.includes(':'))
  } catch {
    return false
  }
}

// ============================================
// Server Item
// ============================================

function ServerItem({
  server,
  health,
  isActive,
  canReorder,
  canMoveUp,
  canMoveDown,
  isDragging,
  isDragOver,
  onSelect,
  onDelete,
  onEdit,
  onCheckHealth,
  onToggleEnabled,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  server: ServerConfig
  health: ServerHealth | null
  isActive: boolean
  canReorder: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  isDragging: boolean
  isDragOver: boolean
  onSelect: () => void
  onDelete: () => void
  onEdit: (updates: { name: string; url: string; username?: string; password?: string; backend?: 'opencode' | 'mcode' }) => void
  onCheckHealth: () => void
  onToggleEnabled: (enabled: boolean) => void
  onMoveUp: () => void
  onMoveDown: () => void
  onDragStart: () => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const statusIcon = () => {
    if (!health || health.status === 'checking') return <SpinnerIcon size={12} className="animate-spin text-text-400" />
    if (health.status === 'online') return <WifiIcon size={12} className="text-success-100" />
    if (health.status === 'unauthorized') return <KeyIcon size={12} className="text-warning-100" />
    return <WifiOffIcon size={12} className="text-danger-100" />
  }

  const statusTitle = () => {
    if (!health) return t('servers.checkHealth')
    switch (health.status) {
      case 'checking':
        return t('servers.checking')
      case 'online':
        return `${t('servers.onlineLatency', { latency: health.latency })}${health.version ? ` · ${server.backend === 'mcode' ? 'MiniMax Code v' : 'OpenCode v'}${health.version}` : ''}`
      case 'unauthorized':
        return t('servers.invalidCredentials')
      case 'offline':
        return health.error || t('common:offline')
      case 'error':
        return health.error || t('common:error')
      default:
        return t('common:unknown')
    }
  }

  if (editing) {
    return (
      <EditServerForm
        server={server}
        onSave={updates => {
          onEdit(updates)
          setEditing(false)
        }}
        onCancel={() => setEditing(false)}
      />
    )
  }

  return (
    <>
      <div
        onClick={onSelect}
        draggable={canReorder}
        onDragStart={canReorder ? onDragStart : undefined}
        onDragOver={canReorder ? onDragOver : undefined}
        onDrop={canReorder ? onDrop : undefined}
        onDragEnd={canReorder ? onDragEnd : undefined}
        data-haptic="light"
        className={`group flex items-center gap-1.5 p-2.5 rounded-lg border transition-colors min-w-0
          ${
            isDragOver
              ? 'border-accent-main-100 bg-accent-main-100/10'
              : isActive
                ? 'border-edge-strong bg-selected'
                : 'border-edge hover:border-edge-strong hover:bg-hover active:bg-selected'
          }
          ${isDragging ? 'opacity-50' : ''}`}
      >
        {canReorder && (
          <div className="shrink-0 flex items-center gap-0.5" onClick={e => e.stopPropagation()}>
            <span
              className="hidden sm:inline-flex items-center text-text-500/80 cursor-grab active:cursor-grabbing"
              aria-hidden="true"
            >
              <GripVerticalIcon size={13} />
            </span>
            <div className="flex flex-col">
              <button
                type="button"
                data-compact=""
                disabled={!canMoveUp}
                onClick={e => {
                  e.stopPropagation()
                  onMoveUp()
                }}
                title={t('servers.moveUp', { name: server.name })}
                aria-label={t('servers.moveUp', { name: server.name })}
                className="inline-flex h-4 w-5 items-center justify-center rounded text-text-400 hover:bg-hover hover:text-text-100 disabled:opacity-30 disabled:pointer-events-none"
              >
                <ChevronUpIcon size={12} />
              </button>
              <button
                type="button"
                data-compact=""
                disabled={!canMoveDown}
                onClick={e => {
                  e.stopPropagation()
                  onMoveDown()
                }}
                title={t('servers.moveDown', { name: server.name })}
                aria-label={t('servers.moveDown', { name: server.name })}
                className="inline-flex h-4 w-5 items-center justify-center rounded text-text-400 hover:bg-hover hover:text-text-100 disabled:opacity-30 disabled:pointer-events-none"
              >
                <ChevronDownIcon size={12} />
              </button>
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={e => {
            e.stopPropagation()
            onSelect()
          }}
          aria-current={isActive ? 'true' : undefined}
          className="min-w-0 flex-1 overflow-hidden bg-transparent border-none p-0 text-left"
        >
          <div className="min-w-0">
            <NativeTooltip>
              <div className="flex min-w-0 items-center gap-1.5 text-ui-base font-medium text-text-100">
                <span className="truncate" title={server.name}>
                  {server.name}
                </span>
                <HarnessIcon harness={server.aiagent?.provider ?? server.backend ?? 'opencode'} size={16} />
              </div>
            </NativeTooltip>
            <div className="text-ui-sm text-text-400 truncate font-mono flex items-center gap-1 mt-0.5 min-w-0">
              <NativeTooltip>
                <span className="truncate min-w-0" title={server.url}>
                  {server.url}
                </span>
              </NativeTooltip>
              {server.auth?.password && <KeyIcon size={10} className="shrink-0 text-text-400" />}
            </div>
          </div>
        </button>
        <div className="shrink-0 flex items-center gap-1.5">
          <IconButton
            size="sm"
            onClick={e => {
              e.stopPropagation()
              onCheckHealth()
            }}
            title={statusTitle()}
            aria-label={statusTitle()}
          >
            {statusIcon()}
          </IconButton>
          {/* Local（默认服务器）也允许编辑：它是本机 opencode serve 的连接信息，
              桌面端会从 URL 里解析端口固定监听，用户可据此自定义端口。
              但默认服务器不可删除，故删除按钮仍对 Local 隐藏。 */}
          <IconButton
            size="sm"
            className={cn('hover:text-accent-main-100', interactive.accent)}
            onClick={e => {
              e.stopPropagation()
              setEditing(true)
            }}
            title={t('servers.editServer')}
            aria-label={t('servers.editServer')}
          >
            <PencilIcon size={13} />
          </IconButton>
          {!server.isDefault && (
            <IconButton
              size="sm"
              variant="danger"
              onClick={e => {
                e.stopPropagation()
                setConfirmDelete(true)
              }}
              title={t('common:remove')}
              aria-label={t('common:remove')}
            >
              <TrashIcon size={13} />
            </IconButton>
          )}
          {/* 启用/停用放最后：它是"这台主机要不要用"的总开关，
              与其他行内操作（检测/编辑/删除）性质不同，独立在末尾更清楚。
              停用后不建连接、不参与事件订阅、不出现会话分组，但保留配置。
              Local 也可停用；若停用的正是当前活动服务器，store 会自动切到
              另一台已启用的（没有可切目标时拒绝停用）。 */}
          <Switch
            checked={server.enabled !== false}
            onCheckedChange={next => onToggleEnabled(next)}
            onClick={e => e.stopPropagation()}
            aria-label={t('servers.enableServer', { name: server.name })}
          />
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false)
          onDelete()
        }}
        title={t('servers.deleteServer')}
        description={t('servers.deleteServerConfirm', { name: server.name })}
        confirmText={t('common:delete')}
        cancelText={t('common:cancel')}
        variant="danger"
      />
    </>
  )
}

// ============================================
// Edit Server Form (inline)
// ============================================


function BackendSelect({
  value,
  onChange,
}: {
  value: 'opencode' | 'mcode'
  onChange: (value: 'opencode' | 'mcode') => void
}) {
  const { t } = useTranslation(['settings'])
  return (
    <div>
      <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.backend')}</label>
      <Select value={value} onValueChange={next => onChange(next === 'mcode' ? 'mcode' : 'opencode')}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="opencode">
            <span className="inline-flex items-center gap-2">
              <HarnessIcon harness="opencode" size={14} />
              {t('servers.backendOpenCode')}
            </span>
          </SelectItem>
          <SelectItem value="mcode">
            <span className="inline-flex items-center gap-2">
              <HarnessIcon harness="mcode" size={14} />
              {t('servers.backendMcode')}
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

function EditServerForm({
  server,
  onSave,
  onCancel,
}: {
  server: ServerConfig
  onSave: (updates: { name: string; url: string; username?: string; password?: string; backend?: 'opencode' | 'mcode' }) => void
  onCancel: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [backend, setBackend] = useState<'opencode' | 'mcode'>(server.backend === 'mcode' ? 'mcode' : 'opencode')
  const [name, setName] = useState(server.name)
  const [url, setUrl] = useState(server.url)
  const [username, setUsername] = useState(server.auth?.username || '')
  const [password, setPassword] = useState(server.auth?.password || '')
  const [showAuth, setShowAuth] = useState(!!server.auth?.password)
  const [error, setError] = useState('')
  const showHttpsIpWarning = isHttpsIpUrl(url)
  const handleBackendChange = (next: 'opencode' | 'mcode') => {
    setBackend(next)
    if (!username || username === 'opencode' || username === 'mcode') {
      setUsername(next === 'mcode' ? 'mcode' : 'opencode')
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim().slice(0, SERVER_NAME_MAX_LENGTH)
    if (!trimmedName) {
      setError(t('servers.nameRequired'))
      return
    }
    if (!url.trim()) {
      setError(t('servers.urlRequired'))
      return
    }
    try {
      new URL(url)
    } catch {
      setError(t('servers.invalidUrl'))
      return
    }
    onSave({
      name: trimmedName,
      url: url.trim(),
      username: password.trim() ? username.trim() || (backend === 'mcode' ? 'mcode' : 'opencode') : undefined,
      password: password.trim() || undefined,
      backend,
    })
  }

  const inputCls = settingsFieldClass

  return (
    <form
      onSubmit={handleSubmit}
      className="p-3 rounded-xl border border-card-border bg-card/85 shadow-raised space-y-2.5"
    >
      <div>
        <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.name')}</label>
        <input
          type="text"
          value={name}
          maxLength={SERVER_NAME_MAX_LENGTH}
          onChange={e => {
            setName(e.target.value.slice(0, SERVER_NAME_MAX_LENGTH))
            setError('')
          }}
          placeholder={t('servers.namePlaceholder')}
          className={inputCls}
          autoFocus
        />
      </div>
      <BackendSelect value={backend} onChange={handleBackendChange} />
      <div>
        <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.url')}</label>
        <input
          type="text"
          value={url}
          onChange={e => {
            setUrl(e.target.value)
            setError('')
          }}
          placeholder={t('servers.urlPlaceholder')}
          className={`${inputCls} font-mono`}
        />
      </div>

      <button
        type="button"
        onClick={() => setShowAuth(!showAuth)}
        className="flex items-center gap-1.5 text-ui-sm text-accent-main-100 transition-colors hover:bg-hover"
      >
        <KeyIcon size={10} />
        {showAuth ? t('servers.hideAuth') : t('servers.addAuth')}
      </button>

      {showAuth && (
        <>
          <div>
            <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.username')}</label>
            <input
              type="text"
              value={username}
              onChange={e => {
                setUsername(e.target.value)
                setError('')
              }}
              placeholder={backend === 'mcode' ? 'mcode' : t('servers.usernamePlaceholder')}
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.password')}</label>
            <input
              type="password"
              value={password}
              onChange={e => {
                setPassword(e.target.value)
                setError('')
              }}
              placeholder={t('servers.passwordPlaceholder')}
              className={inputCls}
            />
          </div>
        </>
      )}

      {showHttpsIpWarning && (
        <div className="text-ui-sm text-warning-100 bg-warning-bg border border-warning-100/20 rounded-md px-2.5 py-2 leading-relaxed">
          {t('servers.httpsIpWarning')}
        </div>
      )}

      {error && <p className="text-ui-sm text-danger-100">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('common:cancel')}
        </Button>
        <Button type="submit" size="sm">
          {t('common:save')}
        </Button>
      </div>
    </form>
  )
}

// ============================================
// Add Server Form
// ============================================

function AddServerForm({
  onAdd,
  onCancel,
}: {
  onAdd: (name: string, url: string, username?: string, password?: string, backend?: 'opencode' | 'mcode') => void
  onCancel: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [backend, setBackend] = useState<'opencode' | 'mcode'>('opencode')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showAuth, setShowAuth] = useState(false)
  const [error, setError] = useState('')
  const handleBackendChange = (next: 'opencode' | 'mcode') => {
    setBackend(next)
    if (!username || username === 'opencode' || username === 'mcode') {
      setUsername(next === 'mcode' ? 'mcode' : 'opencode')
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim().slice(0, SERVER_NAME_MAX_LENGTH)
    if (!trimmedName) {
      setError(t('servers.nameRequired'))
      return
    }
    if (!url.trim()) {
      setError(t('servers.urlRequired'))
      return
    }
    try {
      new URL(url)
    } catch {
      setError(t('servers.invalidUrl'))
      return
    }

    onAdd(
      trimmedName,
      url.trim(),
      password.trim() ? username.trim() || (backend === 'mcode' ? 'mcode' : 'opencode') : undefined,
      password.trim() || undefined,
      backend,
    )
  }

  const isCrossOrigin = (() => {
    if (!url.trim()) return false
    try {
      const serverUrl = new URL(url)
      return serverUrl.origin !== window.location.origin
    } catch {
      return false
    }
  })()
  const showHttpsIpWarning = isHttpsIpUrl(url)

  const inputCls = settingsFieldClass

  return (
    <form onSubmit={handleSubmit} className="p-3 rounded-xl border border-card-border bg-card/85 shadow-raised space-y-2.5">
      <div>
        <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.name')}</label>
        <input
          type="text"
          value={name}
          maxLength={SERVER_NAME_MAX_LENGTH}
          onChange={e => {
            setName(e.target.value.slice(0, SERVER_NAME_MAX_LENGTH))
            setError('')
          }}
          placeholder={t('servers.namePlaceholder')}
          className={inputCls}
          autoFocus
        />
      </div>
      <BackendSelect value={backend} onChange={handleBackendChange} />
      <div>
        <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.url')}</label>
        <input
          type="text"
          value={url}
          onChange={e => {
            setUrl(e.target.value)
            setError('')
          }}
          placeholder={t('servers.urlPlaceholder')}
          className={`${inputCls} font-mono`}
        />
      </div>

      <button
        type="button"
        onClick={() => setShowAuth(!showAuth)}
        className="flex items-center gap-1.5 text-ui-sm text-accent-main-100 transition-colors hover:bg-hover"
      >
        <KeyIcon size={10} />
        {showAuth ? t('servers.hideAuth') : t('servers.addAuth')}
      </button>

      {showAuth && (
        <>
          <div>
            <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.username')}</label>
            <input
              type="text"
              value={username}
              onChange={e => {
                setUsername(e.target.value)
                setError('')
              }}
              placeholder={backend === 'mcode' ? 'mcode' : t('servers.usernamePlaceholder')}
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-ui-sm font-medium text-text-300 mb-1">{t('servers.password')}</label>
            <input
              type="password"
              value={password}
              onChange={e => {
                setPassword(e.target.value)
                setError('')
              }}
              placeholder={t('servers.passwordPlaceholder')}
              className={inputCls}
            />
          </div>

          {isCrossOrigin && password.trim() && (
            <div className="text-ui-sm text-warning-100 bg-warning-bg border border-warning-100/20 rounded-md px-2.5 py-2 leading-relaxed">
              {t('servers.crossOriginWarning')}{' '}
              <a
                href="https://github.com/anomalyco/opencode/issues/10047"
                target="_blank"
                rel="noopener"
                className="underline hover:no-underline"
              >
                #10047
              </a>
            </div>
          )}

          <div data-setting-desc className="text-ui-sm text-text-400 leading-relaxed">
            {t('servers.credentialsStorage')}
          </div>
        </>
      )}

      {showHttpsIpWarning && (
        <div className="text-ui-sm text-warning-100 bg-warning-bg border border-warning-100/20 rounded-md px-2.5 py-2 leading-relaxed">
          {t('servers.httpsIpWarning')}
        </div>
      )}

      {error && <p className="text-ui-sm text-danger-100">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('common:cancel')}
        </Button>
        <Button type="submit" size="sm">
          {t('common:add')}
        </Button>
      </div>
    </form>
  )
}

type ConnectionGroup =
  | { type: 'server'; key: string; server: ServerConfig }
  | { type: 'aiagent'; key: string; hostKey: string; hostName: string; servers: ServerConfig[] }

function AiAgentHostItem({
  hostName,
  servers,
  activeServerId,
  getHealth,
  onSelect,
  onCheckHealth,
  onToggleEnabled,
  canReorder,
  canMoveUp,
  canMoveDown,
  isDragging,
  isDragOver,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  hostName: string
  servers: ServerConfig[]
  activeServerId?: string
  getHealth: (serverId: string) => ServerHealth | null | undefined
  onSelect: (serverId: string) => void
  onCheckHealth: (serverId: string) => void
  onToggleEnabled: (serverId: string, enabled: boolean) => void
  canReorder: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  isDragging: boolean
  isDragOver: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onDragStart: () => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const preferredServerId = servers[0] ? serverStore.getPreferredServerForHost(servers[0].id) : undefined
  const active =
    servers.find(server => server.id === activeServerId) ??
    servers.find(server => server.id === preferredServerId) ??
    servers[0]
  if (!active) return null
  const health =
    servers.map(server => getHealth(server.id)).find(item => item?.status === 'online') ??
    getHealth(active.id) ??
    null
  const statusIcon = () => {
    if (!health || health.status === 'checking') return <SpinnerIcon size={12} className="animate-spin text-text-400" />
    if (health.status === 'online') return <WifiIcon size={12} className="text-success-100" />
    if (health.status === 'unauthorized') return <KeyIcon size={12} className="text-warning-100" />
    return <WifiOffIcon size={12} className="text-danger-100" />
  }
  const statusTitle = () => {
    if (!health) return t('servers.checkHealth')
    switch (health.status) {
      case 'checking':
        return t('servers.checking')
      case 'online':
        return `${t('servers.onlineLatency', { latency: health.latency })}${health.version ? ` · ${health.version}` : ''}`
      case 'unauthorized':
        return t('servers.invalidCredentials')
      case 'offline':
        return health.error || t('common:offline')
      case 'error':
        return health.error || t('common:error')
      default:
        return t('common:unknown')
    }
  }

  // 同一主机上已登记的 harness 各显示一个图标（相同品牌只保留一个入口）
  const harnessEntries: Array<{ server: ServerConfig; harness: string; label: string }> = []
  const seenBrands = new Set<string>()
  for (const server of servers) {
    const provider = server.aiagent?.provider ?? server.backend ?? 'opencode'
    const brand = harnessFromProvider(provider)
    if (seenBrands.has(brand)) continue
    seenBrands.add(brand)
    harnessEntries.push({
      server,
      harness: provider,
      label: server.aiagent?.providerLabel || harnessLabel(brand),
    })
  }

  return (
    <div
      data-host-group
      onClick={() => onSelect(active.id)}
      draggable={canReorder}
      onDragStart={canReorder ? onDragStart : undefined}
      onDragOver={canReorder ? onDragOver : undefined}
      onDrop={canReorder ? onDrop : undefined}
      onDragEnd={canReorder ? onDragEnd : undefined}
      data-haptic="light"
      className={`group flex items-center gap-1.5 p-2.5 rounded-lg border transition-colors min-w-0
        ${
          isDragOver
            ? 'border-accent-main-100 bg-accent-main-100/10'
            : servers.some(server => server.id === activeServerId)
              ? 'border-edge-strong bg-selected'
              : 'border-edge hover:border-edge-strong hover:bg-hover active:bg-selected'
        }
        ${isDragging ? 'opacity-50' : ''}`}
    >
      {canReorder && (
        <div className="shrink-0 flex items-center gap-0.5" onClick={e => e.stopPropagation()}>
          <span
            className="hidden sm:inline-flex items-center text-text-500/80 cursor-grab active:cursor-grabbing"
            aria-hidden="true"
          >
            <GripVerticalIcon size={13} />
          </span>
          <div className="flex flex-col">
            <button
              type="button"
              data-compact=""
              disabled={!canMoveUp}
              onClick={e => {
                e.stopPropagation()
                onMoveUp()
              }}
              title={t('servers.moveUp', { name: hostName })}
              aria-label={t('servers.moveUp', { name: hostName })}
              className="inline-flex h-4 w-5 items-center justify-center rounded text-text-400 hover:bg-hover hover:text-text-100 disabled:opacity-30 disabled:pointer-events-none"
            >
              <ChevronUpIcon size={12} />
            </button>
            <button
              type="button"
              data-compact=""
              disabled={!canMoveDown}
              onClick={e => {
                e.stopPropagation()
                onMoveDown()
              }}
              title={t('servers.moveDown', { name: hostName })}
              aria-label={t('servers.moveDown', { name: hostName })}
              className="inline-flex h-4 w-5 items-center justify-center rounded text-text-400 hover:bg-hover hover:text-text-100 disabled:opacity-30 disabled:pointer-events-none"
            >
              <ChevronDownIcon size={12} />
            </button>
          </div>
        </div>
      )}
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-ui-base font-medium text-text-100" title={hostName}>
            {hostName}
          </span>
          <span className="flex shrink-0 items-center gap-1" aria-label={harnessEntries.map(entry => entry.label).join(', ')}>
            {harnessEntries.map(entry => (
              <HarnessIcon
                key={entry.server.id}
                harness={entry.harness}
                size={16}
                className="opacity-75"
              />
            ))}
          </span>
        </div>
      </div>
      <div className="shrink-0 flex items-center gap-1.5">
        <IconButton
          size="sm"
          onClick={e => {
            e.stopPropagation()
            for (const server of servers) onCheckHealth(server.id)
          }}
          title={statusTitle()}
          aria-label={statusTitle()}
        >
          {statusIcon()}
        </IconButton>
        <Switch
          checked={active.enabled !== false}
          onCheckedChange={next => {
            for (const server of servers) onToggleEnabled(server.id, next)
          }}
          onClick={e => e.stopPropagation()}
          aria-label={t('servers.enableServer', { name: hostName })}
        />
      </div>
    </div>
  )
}

// ============================================
// Tab: Servers
// ============================================

export function ServersSettings() {
  const { t } = useTranslation(['settings', 'common'])
  const [addingServer, setAddingServer] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const {
    servers,
    activeServer,
    addServer,
    removeServer,
    updateServer,
    setActiveServer,
    checkHealth,
    checkAllHealth,
    getHealth,
    setServerEnabled,
    reorderServers,
    moveServer,
  } = useServerStore()
  const { restoreWorkspace, sessionId: routeSessionId, directory } = useRouter()

  const groupedConnections = useMemo<ConnectionGroup[]>(() => {
    const groups: ConnectionGroup[] = []
    const groupIndex = new Map<string, number>()
    for (const server of servers) {
      // 只展示 AI Agent 接入的主机，隐藏内置 Local 回退服务器
      if (server.id === 'local') continue
      const meta = server.aiagent
      if (!meta) {
        groups.push({ type: 'server', key: `server:${server.id}`, server })
        continue
      }
      const hostKey = meta.hostId || meta.hostName || meta.label || server.id
      const existing = groupIndex.get(hostKey)
      if (existing !== undefined) {
        const group = groups[existing]
        if (group.type === 'aiagent') group.servers.push(server)
        continue
      }
      groupIndex.set(hostKey, groups.length)
      groups.push({
        type: 'aiagent',
        key: `aiagent:${hostKey}`,
        hostKey,
        hostName: meta.hostName || meta.label || server.name,
        servers: [server],
      })
    }
    return groups
  }, [servers])

  const flattenGroupServerIds = useCallback(
    (groups: ConnectionGroup[]) => {
      const visibleIds = groups.flatMap(group =>
        group.type === 'server' ? [group.server.id] : group.servers.map(server => server.id),
      )
      // 隐藏的内置 local 不在分组列表里；按原位置插回，避免 reorderServers 把它顺延到末尾。
      const result: string[] = []
      let cursor = 0
      for (const server of servers) {
        if (server.id === LOCAL_SERVER_ID) result.push(server.id)
        else if (cursor < visibleIds.length) result.push(visibleIds[cursor++])
      }
      while (cursor < visibleIds.length) result.push(visibleIds[cursor++])
      return result
    },
    [servers],
  )

  const handleDropOnGroup = useCallback(
    (targetKey: string) => {
      if (!draggingId || draggingId === targetKey) {
        setDraggingId(null)
        setDragOverId(null)
        return
      }
      const fromIdx = groupedConnections.findIndex(group => group.key === draggingId)
      const toIdx = groupedConnections.findIndex(group => group.key === targetKey)
      if (fromIdx !== -1 && toIdx !== -1) {
        const nextGroups = [...groupedConnections]
        const [moved] = nextGroups.splice(fromIdx, 1)
        nextGroups.splice(toIdx, 0, moved)
        reorderServers(flattenGroupServerIds(nextGroups))
      }
      setDraggingId(null)
      setDragOverId(null)
    },
    [draggingId, groupedConnections, flattenGroupServerIds, reorderServers],
  )

  const handleMoveGroup = useCallback(
    (groupKey: string, direction: 'up' | 'down') => {
      const fromIdx = groupedConnections.findIndex(group => group.key === groupKey)
      const toIdx = direction === 'up' ? fromIdx - 1 : fromIdx + 1
      if (fromIdx === -1 || toIdx < 0 || toIdx >= groupedConnections.length) return
      const nextGroups = [...groupedConnections]
      const [moved] = nextGroups.splice(fromIdx, 1)
      nextGroups.splice(toIdx, 0, moved)
      reorderServers(flattenGroupServerIds(nextGroups))
    },
    [groupedConnections, flattenGroupServerIds, reorderServers],
  )

  useEffect(() => {
    checkAllHealth()
  }, [checkAllHealth])

  // 切换服务器：设置 active + 清理当前 session + 把路由落到新服务器首页。
  // 用 restoreWorkspace（replaceState）而不是 navigateHome（hash 导航）——
  // hash 变更会被 Dialog 的 useBackClose 当作「返回」触发 popstate，把设置面板
  // 弹掉；replaceState 不产生新历史项、不触发 popstate，切换主机时设置保持打开。
  const handleSelectServer = useCallback(
    (id: string) => {
      if (activeServer?.id === id) return // 没变，不做事

      // 清理当前 session 的 store 状态
      if (routeSessionId) {
        messageStore.clearSession(routeSessionId)
      }

      setActiveServer(id) // 内部触发 serverChangeListeners → reconnectSSE()
      restoreWorkspace(id, null, directory)
      void checkHealth(id)
    },
    [activeServer?.id, checkHealth, routeSessionId, setActiveServer, restoreWorkspace, directory],
  )


  return (
    <>
      <SettingsSection
        plain
        title={t('servers.aiAgentConnectionsTitle')}
        description={t('servers.aiAgentConnectionsDesc')}
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void checkAllHealth()}
              title={t('common:refresh')}
              aria-label={t('common:refresh')}
            >
              <RetryIcon size={12} />
              {t('common:refresh')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setAddingServer(true)} disabled={addingServer}>
              {t('common:add')}
            </Button>
          </div>
        }
      >
        <div className="space-y-2.5">
          <AiAgentAccountSettings />
          <div className="space-y-1.5">
            {groupedConnections.map((group, groupIdx) => {
              const canReorder = groupedConnections.length > 1
              const canMoveUp = groupIdx > 0
              const canMoveDown = groupIdx < groupedConnections.length - 1
              const isDragging = draggingId === group.key
              const isDragOver = dragOverId === group.key && draggingId !== group.key
              const supportsGroupMove = groupedConnections.some(item => item.type === 'aiagent')
              const dragProps = {
                canReorder,
                canMoveUp,
                canMoveDown,
                isDragging,
                isDragOver,
                onDragStart: () => setDraggingId(group.key),
                onDragOver: (e: React.DragEvent) => {
                  e.preventDefault()
                  if (dragOverId !== group.key) setDragOverId(group.key)
                },
                onDrop: (e: React.DragEvent) => {
                  e.preventDefault()
                  handleDropOnGroup(group.key)
                },
                onDragEnd: () => {
                  setDraggingId(null)
                  setDragOverId(null)
                },
              }
              if (group.type === 'aiagent') {
                return (
                  <AiAgentHostItem
                    key={group.key}
                    hostName={group.hostName}
                    servers={group.servers}
                    activeServerId={activeServer?.id}
                    getHealth={getHealth}
                    onSelect={handleSelectServer}
                    onCheckHealth={id => void checkHealth(id)}
                    onToggleEnabled={(id, next) => setServerEnabled(id, next)}
                    {...dragProps}
                    onMoveUp={() => handleMoveGroup(group.key, 'up')}
                    onMoveDown={() => handleMoveGroup(group.key, 'down')}
                  />
                )
              }
              const s = group.server
              return (
                <ServerItem
                  key={group.key}
                  server={s}
                  health={getHealth(s.id)}
                  isActive={activeServer?.id === s.id}
                  canReorder={canReorder}
                  canMoveUp={canMoveUp}
                  canMoveDown={canMoveDown}
                  isDragging={isDragging}
                  isDragOver={isDragOver}
                  onSelect={() => handleSelectServer(s.id)}
                  onDelete={() => removeServer(s.id)}
                  onEdit={updates => {
                    updateServer(s.id, {
                      name: updates.name,
                      url: updates.url,
                      backend: updates.backend === 'mcode' ? 'mcode' : undefined,
                      ...(updates.password
                        ? { auth: { username: updates.username || 'opencode', password: updates.password } }
                        : {}),
                    })
                    void checkHealth(s.id)
                  }}
                  onCheckHealth={() => void checkHealth(s.id)}
                  onToggleEnabled={next => setServerEnabled(s.id, next)}
                  onMoveUp={() =>
                    supportsGroupMove ? handleMoveGroup(group.key, 'up') : moveServer(s.id, 'up')
                  }
                  onMoveDown={() =>
                    supportsGroupMove ? handleMoveGroup(group.key, 'down') : moveServer(s.id, 'down')
                  }
                  onDragStart={dragProps.onDragStart}
                  onDragOver={dragProps.onDragOver}
                  onDrop={dragProps.onDrop}
                  onDragEnd={dragProps.onDragEnd}
                />
              )
            })}

            {addingServer && (
              <AddServerForm
                onAdd={(n, u, user, pass, backend) => {
                  const auth = pass ? { username: user || 'opencode', password: pass } : undefined
                  const s = addServer({ name: n, url: u, auth, backend: backend === 'mcode' ? 'mcode' : undefined })
                  setAddingServer(false)
                  void checkHealth(s.id)
                }}
                onCancel={() => setAddingServer(false)}
              />
            )}

            {groupedConnections.length === 0 && !addingServer && (
              <div className="text-ui-base text-text-400 text-center py-8">{t('servers.noServersConfigured')}</div>
            )}
          </div>
        </div>
      </SettingsSection>

      {/* 设置同步与服务器无关，独立成区块放在末尾 */}
      <PreferencesSyncSettings />
    </>
  )
}
