import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../../components/ui'
import { RetryIcon } from '../../../components/Icons'
import { moveMcodeProjectSidebar, queryMcodeProjectSidebar, setMcodeProjectFlag } from '../../../api/mcodeAdmin'
import { McodeSectionShell } from './McodeSectionShell'
import { SettingsCardRow } from './SettingsUI'

interface McodeProjectsSectionProps {
  serverId?: string
}

interface ProjectRow {
  id: string
  name: string
  worktree: string
  pinned: boolean
  hidden: boolean
}

function normalizeProjects(res: Record<string, unknown>): { rows: ProjectRow[]; fallback: boolean } {
  const raw = Array.isArray(res.projects)
    ? res.projects
    : Array.isArray(res.groups)
      ? (res.groups as Array<Record<string, unknown>>).map(group => group?.project ?? group)
      : []
  const rows: ProjectRow[] = raw.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const rec = item as Record<string, unknown>
    const project = (rec.project && typeof rec.project === 'object' ? rec.project : rec) as Record<string, unknown>
    const id = String(project.key ?? project.project_key ?? project.projectKey ?? project.id ?? '')
    const worktree = String(project.workspace_dir ?? project.workspaceDir ?? project.worktree ?? '')
    if (!id && !worktree) return []
    return [
      {
        id: id || worktree,
        name: String(project.display_name ?? project.displayName ?? project.name ?? worktree.split('/').pop() ?? id),
        worktree,
        pinned: project.pinned === true,
        hidden: project.hidden === true,
      },
    ]
  })
  return { rows, fallback: res.fallback === true }
}

export function McodeProjectsSection({ serverId }: McodeProjectsSectionProps) {
  const { t } = useTranslation('settings')
  const [rows, setRows] = useState<ProjectRow[]>([])
  const [fallback, setFallback] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await queryMcodeProjectSidebar({ limit: 50 }, serverId)
      const next = normalizeProjects(res)
      setRows(next.rows)
      setFallback(next.fallback)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [serverId])

  const refFor = (row: ProjectRow) => ({ key: row.id, workspace_dir: row.worktree })
  const run = useCallback(async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id)
    setError(null)
    try {
      await fn()
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }, [reload])

  useEffect(() => {
    void reload()
  }, [reload])

  return (
    <McodeSectionShell
      title={t('mcodeProjects.title')}
      description={t('mcodeProjects.description')}
      headerRight={
        <IconButton size="sm" onClick={() => void reload()} disabled={loading} aria-label={t('common:refresh')} title={t('common:refresh')}>
          <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      }
    >
      {fallback ? (
        <SettingsCardRow data-testid="mcode-projects-fallback" className="text-ui-caption text-warning-100">
          {t('mcodeProjects.fallback')}
        </SettingsCardRow>
      ) : null}
      {error ? <SettingsCardRow className="text-ui-caption text-danger-100">{error}</SettingsCardRow> : null}
      {loading && rows.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeProjects.loading')}</SettingsCardRow>
      ) : rows.length === 0 ? (
        <SettingsCardRow className="py-6 text-center text-ui-caption text-text-400">{t('mcodeProjects.empty')}</SettingsCardRow>
      ) : (
        <>
          {rows.map((row, idx) => {
            const isWorkspace = (item: ProjectRow) => item.id.startsWith('workspace:') || Boolean(item.worktree)
            const currentWorkspace = isWorkspace(row)
            const canMoveUp =
              idx > 0 && currentWorkspace && isWorkspace(rows[idx - 1]) && !fallback && rows.length > 1
            const canMoveDown =
              idx < rows.length - 1 &&
              currentWorkspace &&
              isWorkspace(rows[idx + 1]) &&
              !fallback &&
              rows.length > 1
            const showSort = !fallback && rows.length > 1
            return (
            <SettingsCardRow
              key={row.id}
              data-testid={`mcode-project-${row.id}`}
              className="flex items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-base text-text-100">{row.name}</div>
                <div className="truncate text-ui-xs font-mono text-text-400">{row.worktree}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={fallback || busy === `${row.id}:pin`}
                  onClick={() =>
                    void run(`${row.id}:pin`, () =>
                      setMcodeProjectFlag({ project: refFor(row), flag: 'pin', value: !row.pinned }, serverId),
                    )
                  }
                >
                  {t('mcodeProjects.pin')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={fallback || busy === `${row.id}:hide`}
                  onClick={() =>
                    void run(`${row.id}:hide`, () =>
                      setMcodeProjectFlag({ project: refFor(row), flag: 'hide', value: true }, serverId),
                    )
                  }
                >
                  {t('mcodeProjects.hide')}
                </Button>
                {showSort ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === `${row.id}:up` || !canMoveUp}
                      onClick={() => {
                        if (!canMoveUp) return
                        void run(`${row.id}:up`, () =>
                          moveMcodeProjectSidebar(
                            { project: refFor(row), ...(idx >= 2 ? { after: refFor(rows[idx - 2]) } : {}) },
                            serverId,
                          ),
                        )
                      }}
                    >
                      ↑
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === `${row.id}:down` || !canMoveDown}
                      onClick={() => {
                        if (!canMoveDown) return
                        void run(`${row.id}:down`, () =>
                          moveMcodeProjectSidebar({ project: refFor(row), after: refFor(rows[idx + 1]) }, serverId),
                        )
                      }}
                    >
                      ↓
                    </Button>
                  </>
                ) : null}
              </div>
            </SettingsCardRow>
          )})}
        </>
      )}
    </McodeSectionShell>
  )
}
