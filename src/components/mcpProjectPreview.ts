// 项目级 MCP 预览 / 运行时认证状态归一（mcode）

export interface ProjectMcpServerRow {
  name: string
  transport?: string
  target?: string
  status?: string
  approved: boolean
  entryDigest?: string
  referencedEnvVars: string[]
  error?: string
}

export interface ProjectMcpPreview {
  root?: string
  path?: string
  digest?: string
  error?: string
  servers: ProjectMcpServerRow[]
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function normalizeProjectMcpPreview(raw: unknown): ProjectMcpPreview | null {
  if (!raw || typeof raw !== 'object') return null
  const root = rec(raw)
  const list = Array.isArray(root.servers) ? root.servers : Array.isArray(raw) ? raw : []
  const servers = list.flatMap(item => {
    const row = rec(item)
    const name = str(row.name) ?? str(row.server_name) ?? str(row.serverName) ?? ''
    if (!name) return []
    const env = Array.isArray(row.referencedEnvVars)
      ? row.referencedEnvVars.filter((value): value is string => typeof value === 'string')
      : Array.isArray(row.referenced_env_vars)
        ? row.referenced_env_vars.filter((value): value is string => typeof value === 'string')
        : []
    return [
      {
        name,
        ...(str(row.transport) ? { transport: str(row.transport) } : {}),
        ...(str(row.target) ? { target: str(row.target) } : {}),
        ...(str(row.status) ? { status: str(row.status) } : {}),
        approved: row.approved === true,
        ...(str(row.entryDigest) ?? str(row.entry_digest)
          ? { entryDigest: str(row.entryDigest) ?? str(row.entry_digest) }
          : {}),
        referencedEnvVars: env,
        ...(str(row.error) ? { error: str(row.error) } : {}),
      },
    ]
  })
  const preview: ProjectMcpPreview = {
    ...(str(root.root) ? { root: str(root.root) } : {}),
    ...(str(root.path) ? { path: str(root.path) } : {}),
    ...(str(root.digest) ? { digest: str(root.digest) } : {}),
    ...(str(root.error) ? { error: str(root.error) } : {}),
    servers,
  }
  return preview
}

export function normalizeMcpAuthStatuses(raw: unknown): Record<string, string> {
  const root = rec(raw)
  const list = Array.isArray(root.statuses)
    ? root.statuses
    : Array.isArray(root.servers)
      ? root.servers
      : Array.isArray(raw)
        ? raw
        : []
  const result: Record<string, string> = {}
  for (const item of list) {
    const row = rec(item)
    const name = str(row.name) ?? str(row.server_name) ?? str(row.serverName) ?? ''
    if (!name) continue
    const status = str(row.status) ?? str(row.authStatus) ?? str(row.auth_status) ?? ''
    if (status) result[name] = status
  }
  return result
}
